import type { CalendarEvent, Meeting, MeetingSegment, MeetingState, Settings, Speaker } from '@undertone/core/types'
import type { MeetingCaptureCommand, MeetingCaptureEvent } from '@shared/types'
import { encodeWav, toInt16, ChannelChunker, SpeechGate, type AudioChunk, type GateEvent } from '@undertone/core/audio'
import { describeError, type LanguageModel, type Transcription } from '@undertone/core/providers'
import type { StreamOpenOptions, TranscriptStream } from '@undertone/core/streaming'
import type { Database } from '../store/database'
import { buildNotesPrompt, keepsAudio, parseNotesResponse } from '@undertone/core/meetings'
import { notesNamesOf } from '@undertone/core/speakers'
import type { MeetingAudioStore } from './audioStore'
import { REFINE_TIMEOUT_MS } from './speakers/refine'

export interface MeetingRecorderDeps {
  db: Pick<
    Database,
    | 'createMeeting'
    | 'getMeeting'
    | 'updateMeeting'
    | 'addSegment'
    | 'listSegments'
    | 'listSpeakers'
    | 'replaceMeetingTodos'
    | 'indexMeeting'
    | 'savePerson'
  >
  /** Delivers a command to the window that owns the audio devices. False if it is not there. */
  send(command: MeetingCaptureCommand): boolean
  settings(): Settings
  transcribe(request: { wav: Uint8Array; language: string; vocabulary: string[]; signal?: AbortSignal }): Promise<Transcription>
  /**
   * Opens a live transcription for one channel, or returns `null` when streaming is off or the
   * service has none; the transcript is then made from short recorded pieces instead.
   */
  openStream?(options: StreamOpenOptions): TranscriptStream | null
  /** Text heard so far in a turn still being transcribed. Empty text: the turn is final, drop it. */
  onPartial?(meetingId: string, speaker: Speaker, turnId: string, text: string): void
  /** `null` when no model is configured to write notes. */
  languageModel(): LanguageModel | null
  vocabulary(): string[]
  /** The calendar event taking place right now, if the calendar knows of one. */
  currentEvent(): CalendarEvent | null
  findEvent(id: string): CalendarEvent | null
  onState(state: MeetingState): void
  onSegment(meetingId: string, segment: MeetingSegment): void
  /** A meeting's stored details changed. */
  onChanged(meetingId: string): void
  onTodosChanged(): void
  /** Where recorded audio is kept; without one, no audio is saved. */
  audio?: Pick<MeetingAudioStore, 'appendPcm' | 'appendCompressed' | 'finish'>
  /** Live translation of finished lines; without it, `setTranslation` refuses. */
  translation?: MeetingTranslationHook
  /**
   * Telling the other participants apart once recording stops, before the notes are written.
   * Resolves when it is done or has failed; it has no overall time limit, so the notes wait for
   * it at most `speakerWaitMs` and then go ahead while it carries on.
   */
  speakers?: { refine(meetingId: string): Promise<unknown> }
  /** How long the notes wait for the voices; `REFINE_TIMEOUT_MS` (5 minutes) when not given. */
  speakerWaitMs?: number
  /** Names read live from the meeting app while recording (macOS). */
  liveNames?: MeetingLiveNamesHook
  now?: () => number
}

/** What the recorder tells the reader of live names (see `LiveSpeakerNames`). */
export interface MeetingLiveNamesHook {
  /** Recording began; watch the meeting app if one is known. */
  start(meetingId: string, startedAt: number): void
  /** A line from the other side was saved; it may be labelled with the name showing as it was said. */
  segment(meetingId: string, segment: MeetingSegment): MeetingSegment
  /** Recording ended. */
  stop(meetingId: string): void
}

/** What the recorder tells live translation (see `MeetingTranslation`). */
export interface MeetingTranslationHook {
  /** Turns translation on, switches its language, or turns it off (`null`). May refuse by throwing. */
  setLanguage(meetingId: string, language: string | null): void
  /** A finished line was saved. */
  segment(meetingId: string, segment: MeetingSegment): void
  /** Recording ended: translate what is still waiting, then stop. */
  finish(meetingId: string): Promise<void>
}

/** Audio that never gets louder than this is silence, which speech models invent words for. */
const SILENCE_LEVEL = 0.008
const START_TIMEOUT_MS = 12_000
const STOP_TIMEOUT_MS = 3_000
/** A forgotten recording should not run forever. */
const MAX_MEETING_MS = 4 * 60 * 60 * 1000
const NOTES_TIMEOUT_MS = 180_000
/** Without streaming, pieces this short keep the transcript close behind the conversation. */
const PIECES = { targetMs: 6_000, maxMs: 12_000, searchMs: 3_000 }

interface LiveChannel {
  gate: SpeechGate
  stream: TranscriptStream
}

interface Session {
  meetingId: string
  startedAt: number
  /** The title was made up here, so the generated one may replace it. */
  autoTitle: boolean
  chunkers: Record<Speaker, ChannelChunker>
  /** One live transcription per channel when streaming; `null` sends recorded pieces instead. */
  live: Record<Speaker, LiveChannel> | null
  /** Transcription runs one chunk at a time, in order. */
  queue: Promise<void>
  onStarted: (error?: Error) => void
  onStopped: (() => void) | null
  stopping: boolean
  systemAudio: boolean
  /** Whether this meeting's audio is being saved. */
  keepAudio: boolean
  transcribed: number
  lastError: string | null
  maxTimer: ReturnType<typeof setTimeout> | null
}

const IDLE: MeetingState = { status: 'idle', meetingId: null, startedAt: null, systemAudio: false, message: null }

/**
 * Runs a meeting recording end to end: two audio channels in (the microphone, and what the
 * computer plays), a transcript that grows while the meeting is going, and generated notes and
 * action items once it stops.
 */
export class MeetingRecorder {
  private session: Session | null = null
  private state: MeetingState = IDLE
  private readonly now: () => number

  constructor(private readonly deps: MeetingRecorderDeps) {
    this.now = deps.now ?? Date.now
  }

  getState(): MeetingState {
    return this.state
  }

  /** Starts recording. If a meeting is already being recorded, that one is returned. */
  async start(options: { title?: string; calendarEventId?: string } = {}): Promise<Meeting> {
    if (this.session) {
      const current = this.deps.db.getMeeting(this.session.meetingId)
      if (current) return current
    }
    if (this.state.status !== 'idle') throw new Error('The previous meeting is still being written up')

    const event = options.calendarEventId ? this.deps.findEvent(options.calendarEventId) : this.deps.currentEvent()
    const startedAt = this.now()
    const title = options.title?.trim() || event?.title || defaultTitle(startedAt)
    const meeting = this.deps.db.createMeeting({
      title,
      startedAt,
      calendarEventId: event?.id ?? null,
      participants: event?.attendees ?? [],
    })
    // Whoever was invited is someone the user meets; remember them for naming speakers later.
    for (const person of event?.people ?? []) {
      try {
        this.deps.db.savePerson(person)
      } catch {
        // A malformed attendee is not worth failing the meeting over.
      }
    }

    const keepAudio = this.deps.audio !== undefined && keepsAudio(this.deps.settings().meetings.audioRetentionDays)
    const started = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('The microphone did not start')), START_TIMEOUT_MS)
      const finish = (error?: Error): void => {
        clearTimeout(timer)
        session.onStarted = () => {}
        if (error) reject(error)
        else resolve()
      }
      const session: Session = {
        meetingId: meeting.id,
        startedAt,
        autoTitle: !options.title?.trim() && !event,
        chunkers: { me: new ChannelChunker(PIECES), others: new ChannelChunker(PIECES) },
        live: null,
        queue: Promise.resolve(),
        onStarted: finish,
        onStopped: null,
        stopping: false,
        systemAudio: false,
        keepAudio,
        transcribed: 0,
        lastError: null,
        maxTimer: null,
      }
      this.session = session
    })
    // Connect while the audio devices open.
    if (this.session) this.session.live = this.openLive(this.session)
    this.setState({ status: 'starting', meetingId: meeting.id, startedAt, systemAudio: false, message: null })

    const { audio, meetings } = this.deps.settings()
    const sent = this.deps.send({
      type: 'start',
      meetingId: meeting.id,
      micDeviceId: audio.deviceId,
      systemAudio: meetings.systemAudio,
      systemDeviceId: meetings.systemDeviceId,
      keepAudio,
    })
    if (!sent) this.session?.onStarted(new Error('The recorder is not ready yet'))

    try {
      await started
    } catch (error) {
      const message = describeError(error)
      for (const channel of Object.values(this.session?.live ?? {})) channel.stream.cancel()
      this.session = null
      void this.deps.translation?.finish(meeting.id)
      this.deps.send({ type: 'stop', meetingId: meeting.id })
      await this.deps.audio?.finish(meeting.id)
      this.deps.db.updateMeeting(meeting.id, { status: 'failed', endedAt: this.now(), error: message })
      this.deps.onChanged(meeting.id)
      this.setState({ ...IDLE, message })
      throw new Error(message)
    }

    const session = this.session
    if (session) {
      session.maxTimer = setTimeout(() => void this.stop(), MAX_MEETING_MS)
      this.setState({ ...this.state, status: 'recording', systemAudio: session.systemAudio })
      if (session.systemAudio) this.deps.liveNames?.start(meeting.id, startedAt)
    }
    this.deps.onChanged(meeting.id)
    return meeting
  }

  /** Stops recording, finishes the transcript and writes the notes. Resolves when all of that is done. */
  async stop(): Promise<void> {
    const session = this.session
    if (!session || session.stopping) return
    session.stopping = true
    if (session.maxTimer) clearTimeout(session.maxTimer)
    this.setState({ ...this.state, status: 'processing', ...(this.deps.speakers ? { step: 'transcript' as const } : {}) })

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_TIMEOUT_MS)
      session.onStopped = () => {
        clearTimeout(timer)
        resolve()
      }
      if (!this.deps.send({ type: 'stop', meetingId: session.meetingId })) session.onStopped()
    })
    // Anything arriving after the capture window said it stopped is too late to save.
    session.keepAudio = false
    await this.deps.audio?.finish(session.meetingId)

    if (session.live) {
      const live = session.live
      for (const speaker of ['me', 'others'] as const) this.feedStream(live[speaker], live[speaker].gate.flush())
      // Waits for the last finals; turns the service never answers go to the file model.
      await Promise.all([live.me.stream.close(), live.others.stream.close()])
    } else {
      for (const speaker of ['me', 'others'] as const) {
        const rest = session.chunkers[speaker].flush()
        if (rest) this.enqueue(session, speaker, rest)
      }
    }
    await session.queue
    this.deps.liveNames?.stop(session.meetingId)
    // The last lines' translations finish alongside the notes, which use the original text.
    const translated = this.deps.translation?.finish(session.meetingId)

    this.deps.db.updateMeeting(session.meetingId, { status: 'processing', endedAt: this.now() })
    this.deps.onChanged(session.meetingId)
    if (this.deps.speakers) {
      // Separated lines replace the live ones, so their translations must have landed first.
      await translated
      this.setState({ ...this.state, step: 'speakers' })
      // The meeting says what went wrong, if anything; the notes are written either way. When
      // separation outlasts the wait it carries on, and the meeting offers to write the notes
      // again once the voices are told apart.
      const refined = this.deps.speakers.refine(session.meetingId).catch(() => {})
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([refined, new Promise<void>((resolve) => (timer = setTimeout(resolve, this.deps.speakerWaitMs ?? REFINE_TIMEOUT_MS)))])
      clearTimeout(timer)
      this.setState({ ...this.state, step: 'notes' })
    }
    await this.writeNotes(session.meetingId, { autoTitle: session.autoTitle, transcriptionError: session.lastError })
    await translated

    this.session = null
    this.setState(IDLE)
  }

  /** Writes the notes again from the stored transcript, e.g. after the first attempt failed. */
  async regenerate(meetingId: string): Promise<void> {
    if (this.session?.meetingId === meetingId) throw new Error('This meeting is still being recorded')
    this.deps.db.updateMeeting(meetingId, { status: 'processing', error: null })
    this.deps.onChanged(meetingId)
    await this.writeNotes(meetingId, { autoTitle: false, transcriptionError: null })
  }

  /**
   * Translates the meeting being recorded into `language` (ISO 639-1) from now on, or stops
   * translating it (`null`). Only while recording, as lines are translated as they are said.
   */
  setTranslation(meetingId: string, language: string | null): MeetingState {
    const session = this.session
    if (!session || session.meetingId !== meetingId || session.stopping) throw new Error('Translation is only available while recording')
    if (!this.deps.translation) throw new Error('Translation is not available')
    this.deps.translation.setLanguage(meetingId, language)
    this.setState({ ...this.state, translateTo: language, translationPaused: null })
    return this.state
  }

  /** Live translation paused itself after repeated failures; the meeting bar says so until it is resumed. */
  translationPaused(meetingId: string, message: string): void {
    const session = this.session
    if (!session || session.meetingId !== meetingId || session.stopping || !this.state.translateTo) return
    this.setState({ ...this.state, translationPaused: message })
  }

  /** Call when the user renames a meeting, so that their title is not replaced by a generated one. */
  titleWasEdited(meetingId: string): void {
    if (this.session?.meetingId === meetingId) this.session.autoTitle = false
  }

  /** Feed every event the capture window reports. */
  handleEvent(event: MeetingCaptureEvent): void {
    const session = this.session
    if (!session || event.meetingId !== session.meetingId) return
    switch (event.type) {
      case 'started':
        session.systemAudio = event.systemAudio
        if (event.warning) this.setState({ ...this.state, message: event.warning })
        session.onStarted()
        return
      case 'chunk': {
        const pcm = toInt16(event.pcm)
        if (session.keepAudio) this.deps.audio?.appendPcm(session.meetingId, event.channel, pcm)
        const live = session.live?.[event.channel]
        if (live) {
          this.feedStream(live, live.gate.push(pcm))
          return
        }
        for (const chunk of session.chunkers[event.channel].append(pcm)) {
          this.enqueue(session, event.channel, chunk)
        }
        return
      }
      case 'audio':
        if (session.keepAudio) this.deps.audio?.appendCompressed(session.meetingId, event.channel, event.part, new Uint8Array(event.data))
        return
      case 'stopped':
        session.onStopped?.()
        return
      case 'error':
        session.onStarted(new Error(event.message))
        if (this.state.status === 'recording') {
          this.setState({ ...this.state, message: event.message })
          void this.stop()
        }
        return
    }
  }

  /** A live transcription per channel, or `null` to transcribe recorded pieces. */
  private openLive(session: Session): Record<Speaker, LiveChannel> | null {
    if (!this.deps.openStream) return null
    const open = (speaker: Speaker): LiveChannel | null => {
      const stream = this.deps.openStream?.({
        language: this.deps.settings().language,
        vocabulary: this.deps.vocabulary(),
        // The two channels' turns are shown side by side; their ids must not collide.
        turnPrefix: speaker,
        // A turn the stream loses is sent as a file instead; its audio is still held.
        fallback: (pcm, signal) =>
          this.deps.transcribe({
            wav: encodeWav(pcm),
            language: this.deps.settings().language,
            vocabulary: this.deps.vocabulary(),
            signal,
          }),
      })
      if (!stream) return null
      stream.on('partial', (turnId, text) => this.deps.onPartial?.(session.meetingId, speaker, turnId, text))
      stream.on('final', (turnId, text, turn, info) => {
        this.deps.onPartial?.(session.meetingId, speaker, turnId, '')
        if (info.via === 'failed') {
          session.lastError = info.error ?? 'the transcription service did not answer'
          return
        }
        if (!text.trim()) return
        const segment = this.deps.db.addSegment(session.meetingId, { speaker, startMs: turn.startMs, endMs: turn.endMs, text: text.trim() })
        this.saved(session, segment)
      })
      stream.on('error', (error) => {
        if (this.session === session && this.state.status === 'recording') {
          this.setState({ ...this.state, message: error.message })
        }
      })
      return { gate: new SpeechGate(), stream }
    }
    try {
      const me = open('me')
      if (!me) return null
      const others = open('others')
      if (!others) {
        me.stream.cancel()
        return null
      }
      return { me, others }
    } catch {
      return null
    }
  }

  private feedStream(live: LiveChannel, events: GateEvent[]): void {
    for (const event of events) {
      if (event.type === 'audio') live.stream.append(event.pcm)
      else live.stream.commit({ startMs: event.startMs, endMs: event.endMs })
    }
  }

  private saved(session: Session, saved: MeetingSegment): void {
    const segment = saved.speaker === 'others' && this.deps.liveNames ? this.deps.liveNames.segment(session.meetingId, saved) : saved
    session.transcribed++
    this.deps.onSegment(session.meetingId, segment)
    this.deps.translation?.segment(session.meetingId, segment)
  }

  private enqueue(session: Session, speaker: Speaker, chunk: AudioChunk): void {
    if (chunk.peakLevel < SILENCE_LEVEL) return
    session.queue = session.queue.then(async () => {
      try {
        const heard = await this.deps.transcribe({
          wav: encodeWav(chunk.pcm),
          language: this.deps.settings().language,
          vocabulary: this.deps.vocabulary(),
        })
        const text = heard.text.trim()
        if (!text) return
        const segment = this.deps.db.addSegment(session.meetingId, {
          speaker,
          startMs: chunk.startMs,
          endMs: chunk.endMs,
          text,
        })
        this.saved(session, segment)
      } catch (error) {
        session.lastError = describeError(error)
        if (this.session === session && this.state.status === 'recording') {
          this.setState({ ...this.state, message: `Some audio could not be transcribed: ${session.lastError}` })
        }
      }
    })
  }

  private async writeNotes(
    meetingId: string,
    options: { autoTitle: boolean; transcriptionError: string | null },
  ): Promise<void> {
    const { db } = this.deps
    const done = (patch: Parameters<Database['updateMeeting']>[1]): void => {
      db.updateMeeting(meetingId, patch)
      this.deps.onChanged(meetingId)
    }
    const meeting = db.getMeeting(meetingId)
    if (!meeting) return
    const segments = db.listSegments(meetingId)
    if (segments.length === 0) {
      done({
        status: 'failed',
        error: options.transcriptionError
          ? `Nothing could be transcribed: ${options.transcriptionError}`
          : 'No speech was captured in this meeting.',
      })
      return
    }

    const model = this.deps.languageModel()
    if (!model) {
      done({ status: 'ready', error: 'Notes were not written because the cleanup model is switched off for meetings in Settings.' })
      return
    }
    try {
      // Taken now: separation may still be running and swap the voices while the model writes.
      const speakers = db.listSpeakers(meetingId)
      const prompt = buildNotesPrompt({
        meeting,
        segments,
        speakers,
        vocabulary: this.deps.vocabulary(),
        titleIsFinal: !options.autoTitle,
      })
      const notes = parseNotesResponse(await model.complete(prompt, { effort: 'medium', timeoutMs: NOTES_TIMEOUT_MS }))
      db.replaceMeetingTodos(meetingId, notes.actionItems)
      done({
        status: 'ready',
        summary: notes.notes,
        // The names the notes were written with, so later renames can be carried into them.
        notesNames: notesNamesOf(speakers),
        ...(options.autoTitle && notes.title ? { title: notes.title } : {}),
        error: options.transcriptionError ? `Part of the audio could not be transcribed: ${options.transcriptionError}` : null,
      })
      this.deps.onTodosChanged()
    } catch (error) {
      done({
        status: 'ready',
        error: `The notes could not be written (${describeError(error)}). The transcript is saved, so you can try again.`,
      })
    }
  }

  private setState(state: MeetingState): void {
    this.state = state
    this.deps.onState(state)
  }
}

function defaultTitle(time: number): string {
  const date = new Date(time)
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `Meeting on ${day}, ${clock}`
}
