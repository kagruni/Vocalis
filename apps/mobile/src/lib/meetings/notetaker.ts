import { ChannelChunker, SAMPLE_RATE, SpeechGate, encodeWav, type AudioChunk, type GateEvent } from '@undertone/core/audio'
import { awaitingTranslation, buildRoomNotesPrompt, gapMarkerText, isGapMarker, parseNotesResponse, pcmSpoolKeptUntil, PCM_SPOOL_DAYS, type SegmentTranslation } from '@undertone/core/meetings'
import { describeError, type LanguageModel, type Transcription } from '@undertone/core/providers'
import { notesNamesOf } from '@undertone/core/speakers'
import type { StreamOpenOptions, TranscriptStream } from '@undertone/core/streaming'
import type { CalendarEvent, Meeting, MeetingSegment } from '@undertone/core/types'
import type { MeetingStore } from '../db/meetings'
import type { MeetingAudioFiles, UntranscribedSpan } from './audioParts'
import type { RefineOutcome, RoomSpeakers } from './speakers'
import { MeetingTimeline, type Gap } from './timeline'
import { MeetingTranslation } from './translation'

// The phone's Notetaker: records an in-person meeting through the
// microphone, keeps a live transcript, and writes the title, notes and action items when it
// stops. The desktop recorder (apps/desktop/src/main/meetings/recorder.ts) is the model; here
// there is one channel, the audio is on disk natively the whole time, recording pauses for calls,
// and a meeting a crash cut short can be finished from its files on the next launch.

/** What the native recorder reports. Audio arrives in order and without holes. */
export type CaptureEvent =
  /** `recordedMs`: the recording's length once this audio was written. */
  | { type: 'audio'; pcm: Int16Array; recordedMs?: number }
  | { type: 'level'; level: number; recordedMs: number }
  /** A call, Siri or another app took the microphone; nothing is recorded until `resumed`. */
  | { type: 'paused'; reason: string; recordedMs: number }
  /** Recording goes on; `gapMs` of the meeting went unrecorded. */
  | { type: 'resumed'; gapMs: number; recordedMs: number }
  /** The user tapped Stop in the Live Activity or the notification. */
  | { type: 'stopRequested' }
  /** Capture ended for good (the microphone went away); stop and keep what there is. */
  | { type: 'failed'; message: string }

export interface MeetingCapture {
  /** Opens the microphone, starts writing the meeting's folder and shows the recording indicator. */
  start(options: { meetingId: string; title: string; startedAt: number }): Promise<void>
  /** Stops, closes the files and removes the indicator. */
  stop(): Promise<{ recordedMs: number }>
  setTitle(title: string): void
  subscribe(listener: (event: CaptureEvent) => void): () => void
}

export type NotetakerStore = Pick<
  MeetingStore,
  | 'createMeeting'
  | 'getMeeting'
  | 'updateMeeting'
  | 'deleteMeeting'
  | 'addSegment'
  | 'listSegments'
  | 'clearSegments'
  | 'listSpeakers'
  | 'listMeetings'
  | 'replaceMeetingTodos'
  | 'savePerson'
  | 'setSegmentTranslation'
>

export interface NotetakerDeps {
  store: NotetakerStore
  capture: MeetingCapture
  audio: MeetingAudioFiles
  language(): string
  transcribe(request: { wav: Uint8Array; language: string; vocabulary: string[]; signal?: AbortSignal }): Promise<Transcription>
  /** A live transcription, or `null` when streaming is off or the service has none. */
  openStream?(options: StreamOpenOptions): TranscriptStream | null
  /** `null` when no model is set up to write notes. */
  languageModel(): LanguageModel | null
  vocabulary(): Promise<string[]>
  currentEvent(): Promise<CalendarEvent | null>
  findEvent(id: string): Promise<CalendarEvent | null>
  /** A meeting's stored details changed. */
  onChanged?(meetingId: string): void
  onTodosChanged?(): void
  /** Tells the voices apart once a meeting's notes are written; absent, lines stay unlabelled. */
  speakers?: Pick<RoomSpeakers, 'refine' | 'isRunning' | 'available' | 'cancel'>
  /** How long live translation collects lines before a call (the core's default suits a meeting). */
  translationWindowMs?: number
  now?(): number
}

export type NotetakerStatus = 'idle' | 'starting' | 'recording' | 'paused' | 'processing'

export interface NotetakerState {
  status: NotetakerStatus
  meetingId: string | null
  /** Epoch ms the meeting began. */
  startedAt: number | null
  recordedMs: number
  level: number
  /** Why recording is paused. */
  pausedReason: string | null
  /** The transcript so far, in order, for the live view. */
  segments: MeetingSegment[]
  /** Words heard in turns still being transcribed (live streaming only). */
  partial: string
  /** Whether the transcript is streamed (`true`) or made from recorded pieces. */
  streaming: boolean
  /** A problem worth showing. */
  message: string | null
  /** A meeting being finished from its recording, or having its notes written again. */
  finishing: string | null
  /** ISO 639-1 code finished lines are translated into while recording; `null` when off. */
  translateTo: string | null
  /** Why live translation paused itself after repeated failures; choosing a language again resumes. */
  translationPaused: string | null
  /** Lines waiting for their translation ("Translating…"). */
  awaiting: ReadonlySet<number>
  /** After recording: what is being done before the notes are written. */
  step: 'transcript' | 'notes' | null
}

export interface UnfinishedMeeting {
  meeting: Meeting
  /** Audio on disk, and how much of it the transcript already covers. */
  recordedMs: number
  transcribedMs: number
}

/** Audio that never gets louder than this is silence, which speech models invent words for. */
const SILENCE_LEVEL = 0.008
/**
 * A recording kept only because telling its voices apart failed goes this long after the meeting
 * (as desktop's raw audio does), whether or not it was tried again.
 */
export const SEPARATION_AUDIO_DAYS = PCM_SPOOL_DAYS
const NOTHING_AWAITED: ReadonlySet<number> = new Set()

/** A forgotten recording should not run forever (4 hours is about 460 MB of audio). */
export const MAX_MEETING_MS = 4 * 60 * 60 * 1000
const NOTES_TIMEOUT_MS = 180_000
/** Without streaming, the transcript is made from pieces of about 20 s, cut in pauses. */
const PIECES = { targetMs: 20_000, maxMs: 30_000, searchMs: 5_000 }
const RECORDED_ON = 'me' as const

/** Meetings a Notetaker in this JavaScript instance is recording. */
const recordingHere = new Set<string>()

/** The native recorder, as far as tidying up at launch needs it. */
export interface NativeRecordingStatus {
  status(): { recording: boolean; meetingId: string | null }
  stopAsync(): Promise<unknown>
}

/**
 * At launch, and whenever the Meetings provider mounts again: a recording the native side holds
 * that no Notetaker in this JavaScript instance owns belongs to one that is gone (a reload), so
 * it is ended and offered as unfinished. One that is owned is left alone: Android remounts the
 * React tree when its Activity is recreated while the JavaScript, and the meeting, go on.
 * Returns whether it stopped one.
 */
export async function endOrphanedRecording(native: NativeRecordingStatus): Promise<boolean> {
  const status = native.status()
  if (!status.recording || (status.meetingId !== null && recordingHere.has(status.meetingId))) return false
  await native.stopAsync()
  return true
}

const IDLE: NotetakerState = {
  status: 'idle',
  meetingId: null,
  startedAt: null,
  recordedMs: 0,
  level: 0,
  pausedReason: null,
  segments: [],
  partial: '',
  streaming: false,
  message: null,
  finishing: null,
  translateTo: null,
  translationPaused: null,
  awaiting: NOTHING_AWAITED,
  step: null,
}

interface Session {
  meetingId: string
  startedAt: number
  autoTitle: boolean
  timeline: MeetingTimeline
  chunker: ChannelChunker
  live: { gate: SpeechGate; stream: TranscriptStream } | null
  partials: Map<string, string>
  /** Pieces are transcribed one at a time, in order. */
  queue: Promise<void>
  vocabulary: string[]
  /** Audio whose transcription failed, as also written to the meeting's folder. */
  failed: UntranscribedSpan[]
  /** Writes of `failed` to the folder, one at a time. */
  saving: Promise<void>
  pausedAt: number | null
  /** The recording's length when the pause began. */
  pausedRecordedMs: number | null
  /** The recording's length after the last audio that arrived. */
  receivedMs: number
  /** Audio written before the pause is still on its way; the turn ends once it is in. */
  flushPending: boolean
  stopping: boolean
  unsubscribe: () => void
  maxTimer: ReturnType<typeof setTimeout> | null
}

export class Notetaker {
  private state: NotetakerState = IDLE
  private readonly listeners = new Set<(state: NotetakerState) => void>()
  private session: Session | null = null
  private readonly now: () => number
  private readonly translation: MeetingTranslation
  /** Meetings whose voices are being told apart, from marking the folder to letting the audio go. */
  private readonly separating = new Map<string, Promise<void>>()

  constructor(private readonly deps: NotetakerDeps) {
    this.now = deps.now ?? Date.now
    this.translation = new MeetingTranslation({
      store: deps.store,
      languageModel: () => deps.languageModel(),
      vocabulary: () => this.session?.vocabulary ?? [],
      windowMs: deps.translationWindowMs,
      onTranslated: (meetingId, result) => this.translated(meetingId, result),
      onPaused: (meetingId, message) => {
        if (this.state.meetingId === meetingId) this.set({ translationPaused: message, awaiting: awaitingTranslation(this.state.awaiting, { type: 'stopped' }) })
      },
    })
  }

  getState(): NotetakerState {
    return this.state
  }

  subscribe(listener: (state: NotetakerState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** True while a meeting is being recorded or written up; dictation waits until it is not. */
  get active(): boolean {
    return this.state.status !== 'idle'
  }

  private set(patch: Partial<NotetakerState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener(this.state)
  }

  // Recording

  /** Starts recording a meeting. If one is already recording, that one is returned. */
  async start(options: { title?: string; calendarEventId?: string } = {}): Promise<Meeting> {
    const { store } = this.deps
    if (this.session) {
      const current = await store.getMeeting(this.session.meetingId)
      if (current) return current
    }
    if (this.state.status !== 'idle') throw new Error('The last meeting is still being written up')
    if (this.state.finishing) throw new Error('Undertone is still finishing an earlier meeting')
    this.set({ ...IDLE, status: 'starting' })

    let meeting: Meeting | null = null
    try {
      const event = await (options.calendarEventId ? this.deps.findEvent(options.calendarEventId) : this.deps.currentEvent()).catch(() => null)
      const startedAt = this.now()
      const title = options.title?.trim() || event?.title || defaultTitle(startedAt)
      meeting = await store.createMeeting({ title, startedAt, calendarEventId: event?.id ?? null, participants: event?.attendees ?? [] })
      for (const person of event?.people ?? []) {
        // Whoever was invited is someone the user meets; remembered for naming speakers later.
        await store.savePerson(person).catch(() => {})
      }
      const vocabulary = await this.deps.vocabulary().catch(() => [])
      const session: Session = {
        meetingId: meeting.id,
        startedAt,
        autoTitle: !options.title?.trim() && !event,
        timeline: new MeetingTimeline(),
        chunker: new ChannelChunker(PIECES),
        live: null,
        partials: new Map(),
        queue: Promise.resolve(),
        vocabulary,
        failed: [],
        saving: Promise.resolve(),
        pausedAt: null,
        pausedRecordedMs: null,
        receivedMs: 0,
        flushPending: false,
        stopping: false,
        unsubscribe: () => {},
        maxTimer: null,
      }
      // Connect while the microphone opens.
      session.live = this.openLive(session)
      session.unsubscribe = this.deps.capture.subscribe((event) => this.handle(session, event))
      this.session = session
      recordingHere.add(session.meetingId)
      this.set({ meetingId: meeting.id, startedAt, streaming: session.live !== null })
      await this.deps.capture.start({ meetingId: meeting.id, title, startedAt })
      session.maxTimer = setTimeout(() => void this.stop().catch(() => {}), MAX_MEETING_MS)
      // A call already going on is reported while the start settles.
      this.set({ status: session.pausedAt !== null ? 'paused' : 'recording' })
      this.deps.onChanged?.(meeting.id)
      return meeting
    } catch (error) {
      const message = describeError(error)
      const session = this.session
      this.session = null
      if (session) {
        recordingHere.delete(session.meetingId)
        session.unsubscribe()
        session.live?.stream.cancel()
        this.translation.cancel(session.meetingId)
      }
      if (meeting) {
        // Nothing was recorded: leave no empty meeting behind.
        await store.deleteMeeting(meeting.id).catch(() => {})
        await this.deps.audio.remove(meeting.id).catch(() => {})
        this.deps.onChanged?.(meeting.id)
      }
      this.set({ ...IDLE, message })
      throw new Error(message)
    }
  }

  /** Stops recording, finishes the transcript and writes the notes. Resolves when all of that is done. */
  async stop(): Promise<void> {
    const session = this.session
    if (!session || session.stopping) return
    session.stopping = true
    if (session.maxTimer) clearTimeout(session.maxTimer)
    this.set({ status: 'processing', level: 0, step: 'transcript' })

    let finished = false
    try {
      // The audio is on disk whatever happens here, and every piece that reached us is handled.
      await this.deps.capture.stop().catch(() => {})
      session.unsubscribe()
      if (session.flushPending) this.flush(session)
      if (session.pausedAt !== null) await this.closeGap(session, session.pausedRecordedMs ?? this.state.recordedMs, this.now() - session.pausedAt, this.state.pausedReason)
      this.flush(session)
      if (session.live) await session.live.stream.close()
      await session.queue
      await session.saving

      const { store, audio } = this.deps
      await store.updateMeeting(session.meetingId, { status: 'processing', endedAt: this.now() })
      this.deps.onChanged?.(session.meetingId)
      // Pieces that failed get one more try, from the audio on disk.
      let failed = session.failed
      let lost: UntranscribedSpan[] = []
      if (failed.length > 0) {
        ;({ failed, lost } = await this.retry(session.meetingId, failed, {
          timeline: session.timeline,
          vocabulary: session.vocabulary,
          saved: (segment) => {
            if (this.session !== session) return
            this.set({ segments: insertInOrder(this.state.segments, segment) })
            this.translate(session, segment)
          },
          left: (spans) => audio.setUntranscribed(session.meetingId, spans),
        }))
      }
      // The last translations, before the notes (which keep the lines as said).
      await this.translation.finish(session.meetingId)
      this.set({ awaiting: awaitingTranslation(this.state.awaiting, { type: 'stopped' }) })
      this.set({ step: 'notes' })
      await this.writeNotes(session.meetingId, { autoTitle: session.autoTitle, transcriptionError: lastError(failed) ?? lastError(lost) })
      finished = true
      // The meeting is ready. The audio has one more job, telling the voices apart, which goes on
      // without holding anything up (the meeting offers to write the notes again with the names).
      // What could not be transcribed keeps it (listed in the folder), so the meeting can be
      // finished later.
      if (failed.length === 0) void this.separate(session.meetingId)
    } finally {
      this.session = null
      recordingHere.delete(session.meetingId)
      session.unsubscribe()
      if (!finished) {
        session.live?.stream.cancel()
        this.translation.cancel(session.meetingId)
      }
      this.set(IDLE)
    }
  }

  // Live translation

  /** Translates finished lines of the meeting being recorded into `language`, or stops (`null`). */
  setTranslation(language: string | null): void {
    const session = this.session
    if (!session || session.stopping) throw new Error('Translation is for a meeting that is being recorded')
    this.translation.setLanguage(session.meetingId, language)
    this.set({ translateTo: language, translationPaused: null, ...(language ? {} : { awaiting: awaitingTranslation(this.state.awaiting, { type: 'stopped' }) }) })
  }

  /** Translates finished lines after a meeting (separated lines that replaced translated ones). */
  translateLines(...args: Parameters<MeetingTranslation['translateLines']>): Promise<void> {
    return this.translation.translateLines(...args)
  }

  /** A saved line goes to the translator: translated when translation is on, context either way. */
  private translate(session: Session, segment: MeetingSegment): void {
    if (isGapMarker(segment.text)) return
    this.translation.segment(session.meetingId, segment)
    const translating = this.state.translateTo !== null && this.state.translationPaused === null
    this.set({ awaiting: awaitingTranslation(this.state.awaiting, { type: 'segment', segment, translating }) })
  }

  private translated(meetingId: string, result: SegmentTranslation): void {
    if (this.state.meetingId !== meetingId) return
    const { translation, translationLanguage, sourceLanguage } = result
    this.set({
      segments: this.state.segments.map((segment) => (segment.id === result.segmentId ? { ...segment, translation, translationLanguage, sourceLanguage } : segment)),
      awaiting: awaitingTranslation(this.state.awaiting, { type: 'translated', segmentId: result.segmentId }),
    })
  }

  // Speakers

  /**
   * Tells the voices apart from the recording, then lets the audio go unless it is still needed:
   * audio still to transcribe, or a separation that failed (kept for "Try again" until the user
   * deletes it, separation is switched off, or {@link SEPARATION_AUDIO_DAYS} pass). The folder is
   * marked meanwhile, so tidying up at launch keeps it, and a run the app closed during is offered
   * again. Never rejects.
   */
  private separate(meetingId: string): Promise<void> {
    const current = this.separating.get(meetingId)
    if (current) return current
    const run = this.runSeparation(meetingId).finally(() => this.separating.delete(meetingId))
    this.separating.set(meetingId, run)
    return run
  }

  private async runSeparation(meetingId: string): Promise<void> {
    const { audio } = this.deps
    const speakers = this.deps.speakers
    let outcome: RefineOutcome = 'skipped'
    try {
      if (speakers?.available()) await audio.setSpeakersPending(meetingId, true).catch(() => {})
      if (speakers) outcome = await speakers.refine(meetingId)
    } catch {
      outcome = 'failed'
    } finally {
      if (outcome !== 'failed') {
        await audio.setSpeakersPending(meetingId, false).catch(() => {})
        if ((await audio.untranscribed(meetingId).catch(() => [])).length === 0) await audio.remove(meetingId).catch(() => {})
      }
      this.deps.onChanged?.(meetingId)
    }
  }

  /** Whether the voices of a meeting are being told apart now. */
  isSeparating(meetingId: string): boolean {
    return this.separating.has(meetingId) || (this.deps.speakers?.isRunning(meetingId) ?? false)
  }

  /** Resolves once telling a meeting's voices apart (which follows its notes) is over, however it ended. */
  async separated(meetingId: string): Promise<void> {
    await this.separating.get(meetingId)
  }

  /** Tells the voices apart again (after a failure), from the recording still on the phone. */
  async identifySpeakers(meetingId: string): Promise<void> {
    if (this.session?.meetingId === meetingId) throw new Error('This meeting is still being recorded')
    if (this.state.finishing === meetingId) throw new Error('Undertone is still finishing this meeting')
    if (!this.deps.speakers) throw new Error('Speakers cannot be told apart in this build')
    if (this.isSeparating(meetingId)) return
    if ((await this.deps.audio.recordedMs(meetingId)) <= 0) throw new Error("The meeting's recording is no longer on this phone")
    await this.separate(meetingId)
  }

  /** Lets the recording kept for telling speakers apart go, without trying again. */
  async forgetRecording(meetingId: string): Promise<void> {
    if (this.session?.meetingId === meetingId || this.state.finishing === meetingId || this.isSeparating(meetingId)) {
      throw new Error('Undertone is still working on this meeting')
    }
    if ((await this.deps.audio.untranscribed(meetingId).catch(() => [])).length > 0) throw new Error('Part of this recording still has to be transcribed')
    await this.deps.audio.remove(meetingId)
    const meeting = await this.deps.store.getMeeting(meetingId)
    if (meeting?.speakerStatus === 'failed') {
      await this.deps.store.updateMeeting(meetingId, { speakerStatus: 'unavailable', speakerMessage: 'The recording was deleted, so speakers can no longer be told apart.' })
    }
    this.deps.onChanged?.(meetingId)
  }

  /**
   * Deletes a finished meeting: stops telling its voices apart, then removes it with its transcript,
   * speakers, action items and questions, and its recording.
   */
  async deleteMeeting(meetingId: string): Promise<void> {
    if (this.session?.meetingId === meetingId) throw new Error('Stop the recording before deleting this meeting')
    if (this.state.finishing === meetingId) throw new Error('Undertone is still finishing this meeting')
    this.deps.speakers?.cancel(meetingId)
    await this.deps.store.deleteMeeting(meetingId)
    await this.deps.audio.remove(meetingId).catch(() => {})
    this.deps.onChanged?.(meetingId)
    this.deps.onTodosChanged?.()
  }

  /** Call when the user renames the meeting, so the generated title does not replace theirs. */
  titleWasEdited(meetingId: string, title: string): void {
    if (this.session?.meetingId !== meetingId) return
    this.session.autoTitle = false
    this.deps.capture.setTitle(title)
  }

  private handle(session: Session, event: CaptureEvent): void {
    if (this.session !== session) return
    switch (event.type) {
      case 'audio': {
        // Audio still arriving while the recorder stops is part of the meeting; `stop` stops
        // listening once the recorder has stopped.
        if (session.pausedAt !== null) {
          // Android reads the microphone on a thread of its own, so audio written just before a
          // pause can arrive after it. It is on disk, so it belongs in the transcript; what the
          // recorder sends during the pause (not written) does not.
          const pausedAtMs = session.pausedRecordedMs
          if (event.recordedMs === undefined || pausedAtMs === null || event.recordedMs > pausedAtMs) return
          this.accept(session, event.pcm, event.recordedMs)
          if (session.flushPending && event.recordedMs >= pausedAtMs) {
            session.flushPending = false
            this.flush(session)
          }
          return
        }
        this.accept(session, event.pcm, event.recordedMs)
        return
      }
      case 'level':
        if (!session.stopping) this.set({ level: event.level, recordedMs: event.recordedMs })
        return
      case 'paused':
        if (session.pausedAt !== null || session.stopping) return
        session.pausedAt = this.now()
        session.pausedRecordedMs = event.recordedMs
        // What was said up to the interruption is a turn of its own; nothing spans the gap. If
        // audio from before the pause is still on its way, the turn ends when it arrives.
        if (session.receivedMs < event.recordedMs) session.flushPending = true
        else this.flush(session)
        this.set({ status: 'paused', pausedReason: event.reason, level: 0 })
        return
      case 'resumed': {
        if (session.pausedAt === null) return
        const gapMs = event.gapMs > 0 ? event.gapMs : this.now() - session.pausedAt
        const reason = this.state.pausedReason
        session.pausedAt = null
        if (session.flushPending) {
          session.flushPending = false
          this.flush(session)
        }
        this.set({ status: session.stopping ? 'processing' : 'recording', pausedReason: null })
        void this.closeGap(session, session.pausedRecordedMs ?? event.recordedMs, gapMs, reason)
        return
      }
      case 'stopRequested':
        void this.stop().catch(() => {})
        return
      case 'failed':
        this.set({ message: event.message })
        void this.stop().catch(() => {})
        return
    }
  }

  /** Records a finished pause: in the timeline, and as a line in the transcript. */
  private async closeGap(session: Session, recordedMs: number, gapMs: number, reason: string | null): Promise<void> {
    session.pausedAt = null
    session.pausedRecordedMs = null
    const gap: Gap = { atMs: recordedMs, gapMs, reason }
    const atMeetingMs = session.timeline.toMeetingMs(recordedMs, 'end')
    session.timeline.addGap(gap)
    // In the queue, so it lands after the pieces said before the pause.
    session.queue = session.queue.then(() =>
      this.saveSegment(session, { startMs: atMeetingMs, endMs: atMeetingMs + gapMs, text: gapMarkerText(gapMs, describeGap(reason)) }),
    )
    await session.queue
  }

  private accept(session: Session, pcm: Int16Array, recordedMs: number | undefined): void {
    if (recordedMs !== undefined) session.receivedMs = recordedMs
    if (session.live) {
      this.feed(session, session.live.gate.push(pcm))
      return
    }
    for (const chunk of session.chunker.append(pcm)) this.enqueue(session, chunk)
  }

  /** Notes audio whose transcription failed, in the session and in the meeting's folder. */
  private markFailed(session: Session, span: { startMs: number; endMs: number }, error: string): void {
    if (!(span.endMs > span.startMs)) return
    session.failed.push({ startMs: span.startMs, endMs: span.endMs, error })
    const spans = [...session.failed]
    session.saving = session.saving.then(() => this.deps.audio.setUntranscribed(session.meetingId, spans)).catch(() => {})
    if (this.session === session && !session.stopping) this.set({ message: `Some audio could not be transcribed: ${error}` })
  }

  /** Ends the turn or piece in progress, e.g. at a pause or the end. */
  private flush(session: Session): void {
    if (session.live) {
      this.feed(session, session.live.gate.flush())
      return
    }
    const rest = session.chunker.flush()
    if (rest) this.enqueue(session, rest)
  }

  private openLive(session: Session): Session['live'] {
    if (!this.deps.openStream) return null
    let stream: TranscriptStream | null
    try {
      stream = this.deps.openStream({
        language: this.deps.language(),
        vocabulary: session.vocabulary,
        // A turn the stream loses is sent as a file instead; its audio is still held.
        fallback: (pcm, signal) =>
          this.deps.transcribe({ wav: encodeWav(pcm), language: this.deps.language(), vocabulary: session.vocabulary, signal }),
      })
    } catch {
      return null
    }
    if (!stream) return null
    stream.on('partial', (turnId, text) => {
      if (this.session !== session) return
      session.partials.set(turnId, text)
      this.set({ partial: [...session.partials.values()].filter(Boolean).join(' ') })
    })
    stream.on('final', (turnId, text, turn, info) => {
      session.partials.delete(turnId)
      if (this.session === session) this.set({ partial: [...session.partials.values()].filter(Boolean).join(' ') })
      const recorded = { startMs: turn.startMs, endMs: turn.endMs }
      if (info.via === 'failed') {
        this.markFailed(session, recorded, info.error ?? 'the transcription service did not answer')
        return
      }
      const heard = text.trim()
      if (!heard) return
      const span = { startMs: session.timeline.toMeetingMs(turn.startMs), endMs: session.timeline.toMeetingMs(turn.endMs, 'end') }
      session.queue = session.queue.then(() => this.saveSegment(session, { ...span, text: heard }, recorded))
    })
    stream.on('error', (error) => {
      if (this.session === session && !session.stopping) this.set({ message: error.message })
    })
    return { gate: new SpeechGate(), stream }
  }

  private feed(session: Session, events: GateEvent[]): void {
    const live = session.live
    if (!live) return
    for (const event of events) {
      if (event.type === 'audio') live.stream.append(event.pcm)
      else live.stream.commit({ startMs: event.startMs, endMs: event.endMs })
    }
  }

  private enqueue(session: Session, chunk: AudioChunk): void {
    if (chunk.peakLevel < SILENCE_LEVEL) return
    const recorded = { startMs: chunk.startMs, endMs: chunk.endMs }
    const span = { startMs: session.timeline.toMeetingMs(chunk.startMs), endMs: session.timeline.toMeetingMs(chunk.endMs, 'end') }
    session.queue = session.queue.then(async () => {
      let text: string
      try {
        const heard = await this.deps.transcribe({ wav: encodeWav(chunk.pcm), language: this.deps.language(), vocabulary: session.vocabulary })
        text = heard.text.trim()
      } catch (error) {
        this.markFailed(session, recorded, describeError(error))
        return
      }
      if (text) await this.saveSegment(session, { ...span, text }, recorded)
    })
  }

  /** `recorded`: where the line's audio is in the recording, to try again if it cannot be saved. */
  private async saveSegment(session: Session, span: { startMs: number; endMs: number; text: string }, recorded?: { startMs: number; endMs: number }): Promise<void> {
    try {
      const segment = await this.deps.store.addSegment(session.meetingId, { speaker: RECORDED_ON, speakerId: null, ...span })
      if (this.session === session) {
        this.set({ segments: insertInOrder(this.state.segments, segment) })
        this.translate(session, segment)
      }
    } catch (error) {
      if (recorded) this.markFailed(session, recorded, describeError(error))
    }
  }

  /**
   * Transcribes stretches of recorded audio again, saving what is heard. Returns what still
   * failed, and what is `lost`: stretches whose audio is not on disk, which can never be
   * transcribed. `left` is told what remains after each stretch, so a crash part way loses nothing.
   */
  private async retry(
    meetingId: string,
    spans: readonly UntranscribedSpan[],
    context: { timeline: MeetingTimeline; vocabulary: string[]; saved?(segment: MeetingSegment): void; left?(spans: UntranscribedSpan[]): Promise<void> },
  ): Promise<{ failed: UntranscribedSpan[]; lost: UntranscribedSpan[] }> {
    const { store, audio } = this.deps
    // Lines saved by an attempt a crash interrupted are not transcribed twice.
    const saved = new Set((await store.listSegments(meetingId)).filter((segment) => !isGapMarker(segment.text)).map((segment) => segment.startMs))
    const pending = [...spans].sort((a, b) => a.startMs - b.startMs)
    const failed: UntranscribedSpan[] = []
    const lost: UntranscribedSpan[] = []
    while (pending.length > 0) {
      const span = pending.shift() as UntranscribedSpan
      const pcm = await audio.readSpan(meetingId, span.startMs, span.endMs).catch(() => new Int16Array(0))
      if (pcm.length === 0) lost.push(span)
      const chunker = new ChannelChunker(PIECES)
      const chunks = chunker.append(pcm)
      const tail = chunker.flush()
      if (tail) chunks.push(tail)
      for (const chunk of chunks) {
        if (chunk.peakLevel < SILENCE_LEVEL) continue
        const startMs = span.startMs + chunk.startMs
        const endMs = span.startMs + chunk.endMs
        const at = context.timeline.toMeetingMs(startMs)
        if (saved.has(at)) continue
        try {
          const heard = await this.deps.transcribe({ wav: encodeWav(chunk.pcm), language: this.deps.language(), vocabulary: context.vocabulary })
          const text = heard.text.trim()
          if (text) {
            const segment = await store.addSegment(meetingId, { speaker: RECORDED_ON, speakerId: null, startMs: at, endMs: context.timeline.toMeetingMs(endMs, 'end'), text })
            saved.add(at)
            context.saved?.(segment)
          }
        } catch (error) {
          failed.push({ startMs, endMs, error: describeError(error) })
        }
      }
      await context.left?.([...failed, ...pending]).catch(() => {})
    }
    return { failed, lost }
  }

  // Writing up

  /** Writes the notes again from the stored transcript, e.g. after the first attempt failed. */
  async regenerate(meetingId: string): Promise<void> {
    if (this.session?.meetingId === meetingId) throw new Error('This meeting is still being recorded')
    await this.exclusively(meetingId, async () => {
      await this.deps.store.updateMeeting(meetingId, { status: 'processing', error: null })
      this.deps.onChanged?.(meetingId)
      const untranscribed = await this.deps.audio.untranscribed(meetingId).catch(() => [])
      await this.writeNotes(meetingId, { autoTitle: false, transcriptionError: lastError(untranscribed) })
    })
  }

  private async writeNotes(meetingId: string, options: { autoTitle: boolean; transcriptionError: string | null }): Promise<void> {
    const { store } = this.deps
    const done = async (patch: Parameters<MeetingStore['updateMeeting']>[1]): Promise<void> => {
      await store.updateMeeting(meetingId, patch)
      this.deps.onChanged?.(meetingId)
    }
    const meeting = await store.getMeeting(meetingId)
    if (!meeting) return
    const segments = await store.listSegments(meetingId)
    if (!segments.some((segment) => !isGapMarker(segment.text))) {
      await done({
        status: 'failed',
        error: options.transcriptionError ? `Nothing could be transcribed: ${options.transcriptionError}` : 'No speech was captured in this meeting.',
      })
      return
    }
    const model = this.deps.languageModel()
    if (!model) {
      await done({ status: 'ready', error: 'Notes were not written because the cleanup model is switched off in Settings.' })
      return
    }
    try {
      const speakers = await store.listSpeakers(meetingId)
      const prompt = buildRoomNotesPrompt({
        meeting,
        segments,
        speakers,
        vocabulary: await this.deps.vocabulary().catch(() => []),
        titleIsFinal: !options.autoTitle,
      })
      const notes = parseNotesResponse(await model.complete(prompt, { effort: 'medium', timeoutMs: NOTES_TIMEOUT_MS }))
      await store.replaceMeetingTodos(meetingId, notes.actionItems)
      await done({
        status: 'ready',
        summary: notes.notes,
        ...(options.autoTitle && notes.title ? { title: notes.title } : {}),
        // The names the notes were written with, so renaming a speaker later can update them.
        notesNames: notesNamesOf(speakers),
        error: options.transcriptionError ? `Part of the audio could not be transcribed: ${options.transcriptionError}` : null,
      })
      this.deps.onTodosChanged?.()
    } catch (error) {
      await done({
        status: 'ready',
        error: `The notes could not be written (${describeError(error)}). The transcript is saved, so you can try again.`,
      })
    }
  }

  // Meetings a crash cut short

  /**
   * Meetings left recording or processing by a crash or a killed app, with how much of their
   * audio is on disk. The meeting being recorded now is not among them.
   */
  async unfinished(): Promise<UnfinishedMeeting[]> {
    const { store, audio } = this.deps
    const meetings = await store.listMeetings({ statuses: ['recording', 'processing'] })
    const found: UnfinishedMeeting[] = []
    for (const meeting of meetings) {
      if (meeting.id === this.session?.meetingId || meeting.id === this.state.finishing) continue
      const [recordedMs, segments, manifest] = await Promise.all([audio.recordedMs(meeting.id), store.listSegments(meeting.id), audio.manifest(meeting.id)])
      const timeline = new MeetingTimeline(manifest?.gaps ?? [])
      found.push({ meeting, recordedMs, transcribedMs: timeline.toRecordedMs(transcribedUntil(segments)) })
    }
    return found
  }

  /**
   * Finishes a meeting from its audio on disk: transcribes what the transcript does not cover
   * yet (or all of it, `fromStart`), then writes the notes. Also how a meeting whose audio
   * partly failed to transcribe is transcribed again.
   */
  async recover(meetingId: string, options: { fromStart?: boolean } = {}): Promise<void> {
    if (this.session?.meetingId === meetingId) throw new Error('This meeting is still being recorded')
    if (this.isSeparating(meetingId)) throw new Error('Undertone is still telling the speakers apart in this meeting')
    await this.exclusively(meetingId, async () => {
      const { store, audio } = this.deps
      const meeting = await store.getMeeting(meetingId)
      if (!meeting) return
      const manifest = await audio.manifest(meetingId)
      const recordedMs = await audio.recordedMs(meetingId)
      const timeline = new MeetingTimeline(manifest?.gaps ?? [])
      await store.updateMeeting(meetingId, { status: 'processing', error: null })
      this.deps.onChanged?.(meetingId)

      if (options.fromStart && recordedMs > 0) await store.clearSegments(meetingId)
      const segments = await store.listSegments(meetingId)
      const fromMs = options.fromStart ? 0 : timeline.toRecordedMs(transcribedUntil(segments))
      // Pauses the transcript does not show yet (the app stopped during or soon after one).
      const marked = new Set(segments.filter((segment) => isGapMarker(segment.text)).map((segment) => segment.startMs))
      for (const gap of timeline.all) {
        const at = timeline.toMeetingMs(gap.atMs, 'end')
        if (gap.atMs >= fromMs && !marked.has(at)) {
          await store.addSegment(meetingId, { speaker: RECORDED_ON, speakerId: null, startMs: at, endMs: at + gap.gapMs, text: gapMarkerText(gap.gapMs, describeGap(gap.reason ?? null)) })
        }
      }

      const vocabulary = await this.deps.vocabulary().catch(() => [])
      // What failed earlier: before `fromMs` it is transcribed again here; from `fromMs` on, the
      // pass below covers it. The list in the folder is kept current, so a crash loses nothing.
      const saved = options.fromStart ? [] : await audio.untranscribed(meetingId)
      let earlier = saved.filter((span) => span.startMs < fromMs).map((span) => ({ ...span, endMs: Math.min(span.endMs, fromMs) }))
      const later = saved.flatMap((span) => (span.endMs > fromMs ? [{ ...span, startMs: Math.max(span.startMs, fromMs) }] : []))
      const failures: UntranscribedSpan[] = []
      /** Recorded time the pass below has dealt with. */
      let doneUntil = fromMs
      const persist = (): Promise<void> =>
        audio.setUntranscribed(meetingId, [...earlier, ...later.filter((span) => span.endMs > doneUntil), ...failures]).catch(() => {})
      await persist()
      const retried = await this.retry(meetingId, earlier, {
        timeline,
        vocabulary,
        left: (spans) => {
          earlier = spans
          return persist()
        },
      })
      earlier = retried.failed

      /** `offset`: samples between `fromMs` and the start of the chunker that cut this chunk. */
      const transcribeChunk = async (chunk: AudioChunk, offset: number): Promise<void> => {
        const startMs = fromMs + samplesToMs(offset) + chunk.startMs
        const endMs = fromMs + samplesToMs(offset) + chunk.endMs
        const passed = later.some((span) => span.endMs > doneUntil && span.endMs <= endMs)
        doneUntil = Math.max(doneUntil, endMs)
        if (chunk.peakLevel < SILENCE_LEVEL) {
          if (passed) await persist()
          return
        }
        try {
          const heard = await this.deps.transcribe({ wav: encodeWav(chunk.pcm), language: this.deps.language(), vocabulary })
          const text = heard.text.trim()
          if (text) {
            await store.addSegment(meetingId, {
              speaker: RECORDED_ON,
              speakerId: null,
              startMs: timeline.toMeetingMs(startMs),
              endMs: timeline.toMeetingMs(endMs, 'end'),
              text,
            })
          }
          if (passed) await persist()
        } catch (failure) {
          failures.push({ startMs, endMs, error: describeError(failure) })
          await persist()
        }
      }
      // Cut at the pauses, so no piece spans a gap in the recording.
      const boundaries = timeline.all.map((gap) => msToSamples(gap.atMs - fromMs)).filter((at) => at > 0)
      let chunker = new ChannelChunker(PIECES)
      let chunkerStart = 0
      let position = 0
      for await (const pcm of audio.read(meetingId, fromMs)) {
        let rest = pcm
        while (rest.length > 0) {
          const boundary = boundaries.find((at) => at > position)
          const take = boundary === undefined ? rest : rest.subarray(0, Math.min(rest.length, boundary - position))
          for (const chunk of chunker.append(take)) await transcribeChunk(chunk, chunkerStart)
          position += take.length
          rest = rest.subarray(take.length)
          if (boundary !== undefined && position >= boundary) {
            const tail = chunker.flush()
            if (tail) await transcribeChunk(tail, chunkerStart)
            chunker = new ChannelChunker(PIECES)
            chunkerStart = position
          }
        }
      }
      const tail = chunker.flush()
      if (tail) await transcribeChunk(tail, chunkerStart)
      doneUntil = Number.POSITIVE_INFINITY
      await persist()

      const left = [...earlier, ...failures]
      const ended = meeting.endedAt ?? (manifest?.startedAt || meeting.startedAt) + timeline.toMeetingMs(recordedMs, 'end')
      await store.updateMeeting(meetingId, { endedAt: ended })
      await this.writeNotes(meetingId, { autoTitle: isDefaultTitle(meeting.title), transcriptionError: lastError(left) ?? lastError(retried.lost) })
      // Complete: the voices are told apart after the notes, as when a meeting stops (started
      // here, so tidying up never sees the meeting between the two).
      if (left.length === 0) void this.separate(meetingId)
    })
  }

  /** Gives up on an unfinished meeting: keeps whatever transcript it has, drops its audio. */
  async discard(meetingId: string): Promise<void> {
    const { store } = this.deps
    const segments = await store.listSegments(meetingId)
    const hasTranscript = segments.some((segment) => !isGapMarker(segment.text))
    await store.updateMeeting(meetingId, {
      status: hasTranscript ? 'ready' : 'failed',
      endedAt: (await store.getMeeting(meetingId))?.endedAt ?? this.now(),
      error: 'Undertone closed before this meeting was finished, and its recording was not processed.',
    })
    await this.deps.audio.remove(meetingId).catch(() => {})
    this.deps.onChanged?.(meetingId)
  }

  /**
   * Tidies the meeting folders, at launch, when the app comes back and when separation is switched
   * off: removes those whose meeting is gone or finished (left behind by deletions or old crashes),
   * and recordings kept only for telling voices apart once that can no longer happen or
   * {@link SEPARATION_AUDIO_DAYS} have passed. Audio with parts still to transcribe always stays.
   */
  async pruneAudio(): Promise<number> {
    const { store, audio } = this.deps
    let removed = 0
    for (const meetingId of await audio.list()) {
      if (meetingId === this.session?.meetingId || meetingId === this.state.finishing) continue
      const meeting = await store.getMeeting(meetingId)
      if (this.separating.has(meetingId) || this.deps.speakers?.isRunning(meetingId)) continue
      let speakersPending = meeting ? await audio.speakersPending(meetingId).catch(() => false) : false
      if (meeting && speakersPending) {
        if (meeting.speakerStatus === 'done' || meeting.speakerStatus === 'unavailable') {
          // Finished just before the app closed.
          await audio.setSpeakersPending(meetingId, false).catch(() => {})
          speakersPending = false
        } else if (meeting.speakerStatus !== 'failed') {
          // Telling the voices apart was cut short (the app closed): offered again from the meeting.
          meeting.speakerStatus = 'failed'
          meeting.speakerMessage = "Speakers couldn't be told apart: Undertone closed while it was working on them."
          await store.updateMeeting(meetingId, { speakerStatus: meeting.speakerStatus, speakerMessage: meeting.speakerMessage }).catch(() => {})
          this.deps.onChanged?.(meetingId)
        }
      }
      const untranscribed =
        meeting !== null && ((await audio.untranscribed(meetingId).catch(() => [])).length > 0 || /could not be transcribed/.test(meeting.error ?? ''))
      // A recording kept only to tell its voices apart, once that cannot happen or has waited long enough.
      if (meeting && speakersPending && !untranscribed && meeting.status !== 'recording' && meeting.status !== 'processing') {
        const why = !this.deps.speakers?.available()
          ? 'telling speakers apart is switched off or no longer available'
          : this.now() >= pcmSpoolKeptUntil(meeting, 'forever')
            ? `it was kept for ${SEPARATION_AUDIO_DAYS} days`
            : null
        if (why) {
          await audio.setSpeakersPending(meetingId, false).catch(() => {})
          speakersPending = false
          if (meeting.speakerStatus === 'failed') {
            await store
              .updateMeeting(meetingId, { speakerStatus: 'unavailable', speakerMessage: `The recording was deleted because ${why}, so speakers can no longer be told apart.` })
              .catch(() => {})
            this.deps.onChanged?.(meetingId)
          }
        }
      }
      // Kept: meetings still to be finished, ones with audio still to transcribe (listed in the
      // folder; folders from builds before that list are known by the meeting's error), and ones
      // whose voices are still to be told apart.
      const keep = meeting && (meeting.status === 'recording' || meeting.status === 'processing' || speakersPending || untranscribed)
      if (!keep) {
        await audio.remove(meetingId).catch(() => {})
        removed++
      }
    }
    return removed
  }

  /** When a recording kept for telling voices apart is deleted by itself; `null` when it is not kept for that. */
  async separationAudioKeptUntil(meetingId: string): Promise<number | null> {
    const meeting = await this.deps.store.getMeeting(meetingId)
    if (!meeting || !(await this.deps.audio.speakersPending(meetingId).catch(() => false))) return null
    return pcmSpoolKeptUntil(meeting, 'forever')
  }

  private async exclusively(meetingId: string, work: () => Promise<void>): Promise<void> {
    if (this.state.finishing) throw new Error('Undertone is already finishing another meeting')
    this.set({ finishing: meetingId })
    try {
      await work()
    } finally {
      this.set({ finishing: null })
    }
  }
}

/** The error to show for audio still untranscribed: the latest one. */
function lastError(spans: readonly UntranscribedSpan[]): string | null {
  return spans.length > 0 ? (spans[spans.length - 1]?.error ?? null) : null
}

/** Where the transcript ends: the end of its last spoken line, in meeting time. */
function transcribedUntil(segments: readonly MeetingSegment[]): number {
  return segments.filter((segment) => !isGapMarker(segment.text)).reduce((end, segment) => Math.max(end, segment.endMs), 0)
}

function insertInOrder(segments: readonly MeetingSegment[], segment: MeetingSegment): MeetingSegment[] {
  const index = segments.findIndex((existing) => existing.startMs > segment.startMs)
  return index === -1 ? [...segments, segment] : [...segments.slice(0, index), segment, ...segments.slice(index)]
}

const samplesToMs = (samples: number): number => Math.round((samples / SAMPLE_RATE) * 1000)
const msToSamples = (ms: number): number => Math.round((ms / 1000) * SAMPLE_RATE)

/** The pause reason the native side gives, as the transcript puts it. */
function describeGap(reason: string | null): string | null {
  if (!reason) return null
  if (/call/i.test(reason)) return 'phone call'
  if (/siri/i.test(reason)) return 'Siri'
  return reason.replace(/^Recording (?:paused|stopped) because /i, '').replace(/\.$/, '')
}

const DEFAULT_TITLE = /^Meeting on /

function isDefaultTitle(title: string): boolean {
  return DEFAULT_TITLE.test(title)
}

export function defaultTitle(time: number): string {
  const date = new Date(time)
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `Meeting on ${day}, ${clock}`
}
