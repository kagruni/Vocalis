import { encodeWav } from '@undertone/core/audio'
import { describeError, type LanguageModel } from '@undertone/core/providers'
import { formatTimestamp } from '@undertone/core/meetings'
import {
  LISTEN_CLIP_MS,
  applySuggestions,
  buildSpeakerSuggestionPrompt,
  nameVoices,
  parseSpeakerSuggestions,
  pickClipWindow,
  planRequestParts,
  speakerSpans,
  translationLanguages,
  type RememberedVoice,
  type SpeakerSeparator,
  type Span,
  type VoiceName,
} from '@undertone/core/speakers'
import type { MeetingSegment, MeetingSpeaker, SpeakerNameSource } from '@undertone/core/types'
import type { Database } from '../../store/database'
import type { MeetingAudioStore } from '../audioStore'

/**
 * Notes wait this long for the voices; after that they are written without names while
 * separation carries on, and the meeting offers to write them again once it is done. Separation
 * itself has no overall limit, only one per request (`DIARIZE_REQUEST_TIMEOUT_MS`).
 */
export const REFINE_TIMEOUT_MS = 5 * 60_000
const SUGGEST_TIMEOUT_MS = 60_000
/** Slack on the last part's length, which is worked out from the meeting's times. */
const END_SLACK_MS = 5_000

export type RefineOutcome = 'done' | 'failed' | 'unavailable' | 'skipped'

export interface SpeakerRefinerDeps {
  db: Pick<
    Database,
    | 'getMeeting'
    | 'updateMeeting'
    | 'listSegments'
    | 'listSpeakers'
    | 'listObservations'
    | 'replaceOthersTranscript'
    | 'savePerson'
  >
  audio: Pick<MeetingAudioStore, 'parts' | 'hasSpool' | 'readPcm' | 'removeSpools'>
  /** The separator to use now, or why there is none (switched off, no key, past the shutdown date…). */
  separator(): { separator: SpeakerSeparator } | { off: true } | { unavailable: string }
  /** Whether the cleanup model may suggest names from the transcript. */
  suggestNames(): boolean
  languageModel(): LanguageModel | null
  /** Remembered voices to recognise in this meeting; empty unless the user opted in. */
  references(attendees: readonly string[]): RememberedVoice[]
  /** Lines that replaced translated ones are translated again, into the same language. */
  translate?(meetingId: string, language: string, segments: MeetingSegment[]): Promise<void>
  onChanged(meetingId: string): void
}

/**
 * The step after a meeting that tells the other participants apart: the other side's recorded
 * audio goes through the separator, its lines replace the live ones (which came from short
 * pieces, so the full-context text is usually better), and each voice is named where possible.
 * Whatever goes wrong, the live transcript stays and the meeting says why.
 */
export class SpeakerRefiner {
  private readonly running = new Map<string, Promise<RefineOutcome>>()
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly deps: SpeakerRefinerDeps) {}

  isRunning(meetingId: string): boolean {
    return this.running.has(meetingId)
  }

  /** Whether "Retry" can work for a meeting, and if not, why. */
  canRetry(meetingId: string): { ok: true } | { ok: false; message: string } {
    const choice = this.deps.separator()
    if ('off' in choice) return { ok: false, message: 'Speaker identification is switched off in Settings.' }
    if ('unavailable' in choice) return { ok: false, message: choice.unavailable }
    if (this.deps.audio.parts(meetingId, 'others').length === 0) {
      return { ok: false, message: "The other side's audio is no longer kept for this meeting, so speakers can't be identified again." }
    }
    return { ok: true }
  }

  /**
   * Separates and names the voices of a finished meeting. Only one run per meeting at a time.
   * It takes as long as the requests take: whoever waits on it (the notes) sets its own limit.
   */
  refine(meetingId: string): Promise<RefineOutcome> {
    const current = this.running.get(meetingId)
    if (current) return current
    const controller = new AbortController()
    this.controllers.set(meetingId, controller)
    const run = this.run(meetingId, controller.signal).finally(() => {
      this.running.delete(meetingId)
      this.controllers.delete(meetingId)
    })
    this.running.set(meetingId, run)
    return run
  }

  /** Stops a run, e.g. because its meeting was deleted. */
  cancel(meetingId: string): void {
    this.controllers.get(meetingId)?.abort(new Error('cancelled'))
  }

  private async run(meetingId: string, signal: AbortSignal): Promise<RefineOutcome> {
    const { db } = this.deps
    const meeting = db.getMeeting(meetingId)
    if (!meeting || meeting.importSource) return 'skipped'
    const set = (status: 'running' | 'done' | 'failed' | 'unavailable' | null, message: string | null): void => {
      // The meeting may have been deleted while its voices were being separated.
      if (!db.getMeeting(meetingId)) return
      db.updateMeeting(meetingId, { speakerStatus: status, speakerMessage: message })
      this.deps.onChanged(meetingId)
    }
    const othersLines = db.listSegments(meetingId).filter((segment) => segment.speaker === 'others')
    const parts = this.deps.audio.parts(meetingId, 'others')

    const choice = this.deps.separator()
    if ('off' in choice) return 'skipped'
    if ('unavailable' in choice) {
      if (othersLines.length > 0) set('unavailable', choice.unavailable)
      return 'unavailable'
    }
    if (parts.length === 0) {
      // Nothing from the other side, or its audio was not kept.
      if (othersLines.length === 0) return 'skipped'
      set('unavailable', "The other side's audio was not kept, so speakers couldn't be identified.")
      return 'unavailable'
    }

    // Each part is sent as it is when the service takes it; a part too big or too long (from
    // before parts were 20 minutes) goes as pieces of the raw audio, or is left out without it.
    const meetingMs = meeting.endedAt !== null ? Math.max(0, meeting.endedAt - meeting.startedAt) : null
    const plan = planRequestParts({
      parts: parts.map((part) => ({
        file: part.file,
        offsetMs: part.offsetMs,
        durationMs: meetingMs === null ? part.partMs : Math.max(1_000, Math.min(part.partMs, meetingMs - part.offsetMs + END_SLACK_MS)),
        bytes: part.bytes,
      })),
      hasSpool: this.deps.audio.hasSpool(meetingId, 'others'),
    })
    if (plan.send.length === 0) {
      set('unavailable', "The other side's recording is too long to send in one piece, and its raw audio is no longer kept, so speakers couldn't be identified.")
      return 'unavailable'
    }
    // Live lines are only replaced inside the audio that was sent.
    const sentFiles = new Set(plan.send.map((part) => part.file))
    const sent: Span[] = parts.filter((part) => sentFiles.has(part.file)).map((part) => ({ startMs: part.offsetMs, endMs: part.offsetMs + part.partMs }))
    const leftOut =
      plan.skipped.length > 0
        ? `The audio from ${plan.skipped.map((part) => formatTimestamp(part.offsetMs)).join(', ')} was too long to send, so its lines keep their live labels.`
        : null

    set('running', null)
    try {
      const result = await choice.separator.separate({
        parts: plan.send,
        references: this.deps.references(meeting.participants),
        clip: (startMs, endMs) => {
          const pcm = this.deps.audio.readPcm(meetingId, 'others', startMs, endMs)
          return pcm && pcm.length > 0 ? encodeWav(pcm) : null
        },
        signal,
      })
      signal.throwIfAborted()
      if (result.segments.length === 0) {
        set('failed', "Speakers couldn't be identified: no speech was found in the other side's audio.")
        return 'failed'
      }

      const { observations, selfNames } = db.listObservations(meetingId)
      let names = nameVoices({ voices: result.voices, segments: result.segments, observations, selfNames })
      names = await this.suggest(meetingId, names, result.segments, signal)
      signal.throwIfAborted()
      if (!db.getMeeting(meetingId)) return 'skipped'

      const voices = names.map((voice) => ({ key: voice.key, ...this.person(voice) }))
      const before = db.listSegments(meetingId).filter((segment) => segment.speaker === 'others')
      const { segments } = db.replaceOthersTranscript(meetingId, { voices, segments: result.segments, sent })
      set('done', leftOut)
      await this.retranslate(meetingId, before, segments)
      // The raw audio was only kept for this; listening clips now come from the compressed files.
      await this.deps.audio.removeSpools(meetingId)
      return 'done'
    } catch (error) {
      if (signal.aborted) {
        set('failed', "Speakers couldn't be identified: it was stopped.")
        return 'failed'
      }
      set('failed', `Speakers couldn't be identified: ${describeError(error)}`)
      return 'failed'
    }
  }

  /**
   * Who a voice is, by how it was named. A suggestion stays a label until the user confirms it,
   * so a guess never adds anyone to People.
   */
  private person(voice: VoiceName): { label: string; personId: string | null; nameSource: SpeakerNameSource | null } {
    if (voice.personId) return { label: voice.label, personId: voice.personId, nameSource: voice.source }
    if (!voice.name) return { label: voice.label, personId: null, nameSource: null }
    if (voice.source === 'suggested') return { label: voice.name, personId: null, nameSource: 'suggested' }
    try {
      return { label: voice.label, personId: this.deps.db.savePerson({ name: voice.name }).id, nameSource: voice.source }
    } catch {
      return { label: voice.label, personId: null, nameSource: null }
    }
  }

  /** Asks the cleanup model to name voices still without a name. Any failure leaves them unnamed. */
  private async suggest(meetingId: string, names: VoiceName[], separated: { voice: string; startMs: number; text: string }[], signal: AbortSignal): Promise<VoiceName[]> {
    const unnamed = names.filter((voice) => !voice.name && !voice.personId)
    const model = this.deps.languageModel()
    if (unnamed.length === 0 || !model || !this.deps.suggestNames()) return names
    const meeting = this.deps.db.getMeeting(meetingId)
    const people = new Map(names.map((voice) => [voice.key, voice.name ?? voice.label]))
    const mine = this.deps.db
      .listSegments(meetingId)
      .filter((segment) => segment.speaker === 'me')
      .map((segment) => ({ speaker: 'Me', startMs: segment.startMs, text: segment.text }))
    const lines = [...mine, ...separated.map((line) => ({ speaker: people.get(line.voice) ?? 'Others', startMs: line.startMs, text: line.text }))].sort(
      (a, b) => a.startMs - b.startMs,
    )
    const known = names.map((voice) => voice.name).filter((name): name is string => !!name)
    try {
      const reply = await model.complete(
        buildSpeakerSuggestionPrompt({ lines, unnamed: unnamed.map((voice) => voice.label), attendees: meeting?.participants ?? [], known }),
        { effort: 'low', timeoutMs: SUGGEST_TIMEOUT_MS, signal },
      )
      return applySuggestions(names, parseSpeakerSuggestions(reply, unnamed.map((voice) => voice.label)), known)
    } catch {
      return names
    }
  }

  /** Lines replacing translated ones are translated again; a failure leaves them untranslated. */
  private async retranslate(meetingId: string, before: MeetingSegment[], after: MeetingSegment[]): Promise<void> {
    if (!this.deps.translate || !before.some((segment) => segment.translationLanguage)) return
    const languages = translationLanguages(before, after)
    const groups = new Map<string, MeetingSegment[]>()
    after.forEach((segment, index) => {
      const language = languages[index]
      if (language) groups.set(language, [...(groups.get(language) ?? []), segment])
    })
    for (const [language, segments] of groups) {
      try {
        await this.deps.translate(meetingId, language, segments)
      } catch {
        // Shown as said; the user still has the original text.
      }
    }
  }
}

/**
 * The other side's voices the user named or confirmed. Separating again replaces every voice the
 * new answer covers, and names cannot be carried over safely: the new voices are drawn
 * differently, so a name matched by time could land on the wrong person without anyone noticing.
 */
export function userNamedVoices(speakers: readonly MeetingSpeaker[]): string[] {
  return [...new Set(speakers.filter((speaker) => speaker.channel === 'others' && speaker.nameSource === 'user').map((speaker) => speaker.displayName))]
}

/** A listening clip for a voice: where to cut it, from its own clean speech. */
export function listeningWindow(segments: readonly MeetingSegment[], speakerId: string): { startMs: number; endMs: number } | null {
  const own = speakerSpans(segments, speakerId)
  if (own.length === 0) return null
  const channel = segments.find((segment) => segment.speakerId === speakerId)?.speaker
  const others = segments.filter((segment) => segment.speakerId !== speakerId && segment.speaker === channel)
  const clean = pickClipWindow(own, others, { minMs: 1_000, maxMs: LISTEN_CLIP_MS })
  if (clean) return clean
  // Nothing clean: the longest line, trimmed.
  const longest = [...own].sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))[0]!
  return { startMs: longest.startMs, endMs: Math.min(longest.endMs, longest.startMs + LISTEN_CLIP_MS) }
}
