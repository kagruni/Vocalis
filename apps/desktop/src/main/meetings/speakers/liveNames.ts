import { callAppById, type CallService } from '@undertone/core/calls'
import { liveNameFor, watchRuleFor, type SpeakerObservation, type SpeakerReport, type SpeakerWatchRule } from '@undertone/core/speakers'
import type { MeetingSegment } from '@undertone/core/types'
import type { Database } from '../../store/database'
import type { MeetingLiveNamesHook } from '../recorder'

/** The part of the macOS helper that reads who is talking in a meeting app. */
export interface SpeakerWatchHelper {
  /** Starts reporting, every half second, who the app shows as talking. False if it cannot. */
  watchSpeakers(rule: SpeakerWatchRule, bundleIds: string[]): Promise<boolean>
  unwatchSpeakers(): void
}

export interface LiveSpeakerNamesDeps {
  db: Pick<Database, 'addObservation' | 'listSpeakers' | 'addSpeaker' | 'savePerson' | 'setSegmentSpeaker'>
  /** The call being recorded, as call detection linked it; `null` when it is not a detected call. */
  currentCall(): { appId: string; service: CallService | null } | null
  rules(): readonly SpeakerWatchRule[]
  /** The helper, when it is running (macOS only). */
  helper(): SpeakerWatchHelper | null
  /** A voice was added to a meeting. */
  onChanged(meetingId: string): void
  now?: () => number
}

/** Recent observations kept in memory for labelling lines as they are saved. */
const KEEP_MS = 5 * 60_000

/**
 * Names read live from the meeting app (phase 7d): while a detected call is recorded, the helper
 * reports who the app shows as talking. Each report is stored for naming voices after the
 * meeting, and a line from the other side is labelled with the name that showed while it was said.
 */
export class LiveSpeakerNames implements MeetingLiveNamesHook {
  private current: {
    meetingId: string
    startedAt: number
    observations: SpeakerObservation[]
    self: Set<string>
    lastHadNames: boolean
    helper: SpeakerWatchHelper
  } | null = null
  private readonly now: () => number

  constructor(private readonly deps: LiveSpeakerNamesDeps) {
    this.now = deps.now ?? Date.now
  }

  get watching(): string | null {
    return this.current?.meetingId ?? null
  }

  start(meetingId: string, startedAt: number): void {
    this.stop(this.current?.meetingId ?? meetingId)
    const call = this.deps.currentCall()
    const helper = this.deps.helper()
    if (!call || !helper) return
    const rule = watchRuleFor(call, this.deps.rules())
    const bundleIds = callAppById(call.appId)?.mac ?? []
    if (!rule || bundleIds.length === 0) return
    const current = { meetingId, startedAt, observations: [], self: new Set<string>(), lastHadNames: false, helper }
    this.current = current
    void helper.watchSpeakers(rule, bundleIds).then((ok) => {
      if (!ok && this.current === current) this.current = null
    })
  }

  /** A report from the helper. */
  report(report: SpeakerReport): void {
    const current = this.current
    if (!current) return
    const atMs = this.now() - current.startedAt
    if (report.self) current.self.add(report.self)
    const speaking = report.speaking.filter((name) => !current.self.has(name))
    // Silence is only worth a row when it ends someone's turn.
    if (speaking.length === 0 && !current.lastHadNames) return
    current.lastHadNames = speaking.length > 0
    const observation = { atMs, speaking }
    current.observations.push(observation)
    while (current.observations.length > 0 && current.observations[0]!.atMs < atMs - KEEP_MS) current.observations.shift()
    try {
      this.deps.db.addObservation(current.meetingId, { ...observation, self: report.self })
    } catch {
      // The meeting may have been deleted while recording.
    }
  }

  segment(meetingId: string, segment: MeetingSegment): MeetingSegment {
    const current = this.current
    if (!current || current.meetingId !== meetingId || segment.speaker !== 'others' || current.observations.length === 0) return segment
    const name = liveNameFor({ startMs: segment.startMs, endMs: segment.endMs }, current.observations, [...current.self])
    if (!name) return segment
    try {
      let speaker = this.deps.db
        .listSpeakers(meetingId)
        .find((candidate) => candidate.channel === 'others' && candidate.nameSource === 'live' && candidate.displayName === name)
      if (!speaker) {
        const person = this.deps.db.savePerson({ name })
        speaker = this.deps.db.addSpeaker(meetingId, { channel: 'others', label: name, personId: person.id, nameSource: 'live' })
        this.deps.onChanged(meetingId)
      }
      this.deps.db.setSegmentSpeaker(segment.id, speaker.id)
      return { ...segment, speakerId: speaker.id }
    } catch {
      return segment
    }
  }

  stop(meetingId: string): void {
    const current = this.current
    if (!current || current.meetingId !== meetingId) return
    this.current = null
    current.helper.unwatchSpeakers()
  }
}
