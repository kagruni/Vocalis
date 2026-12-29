import { countWords } from '@undertone/core/text'
import type {
  Answer,
  AppContext,
  DictationMode,
  DictationState,
  HistoryEntry,
  PreferenceScope,
  ScreenImage,
  ShortcutAction,
  SoundCue,
  StyleId,
  TranscriptionPath,
} from '@undertone/core/types'
import type { RecordedAudio } from '@undertone/core/audio'
import { notPastedMessage } from '../output/paster'

export interface Recorder {
  /** Resolves once audio is flowing. `onChunk` sees each piece of 16 kHz audio as it arrives. */
  start(onChunk?: (pcm: Int16Array) => void): Promise<void>
  /** Stops the microphone and returns everything captured. */
  stop(): Promise<RecordedAudio>
  cancel(): void
}

/** A transcription that runs while the user speaks; see `LiveDictation` in the core. */
export interface LiveTranscription {
  append(pcm: Int16Array): void
  /** Commits what is left and resolves with the whole transcript. */
  finish(): Promise<{ text: string; language: string | null }>
  /** Closes it without committing anything. */
  cancel(): void
}

export interface PipelineInput {
  audio: RecordedAudio
  /** The live transcription that ran during the recording, when streaming is on. */
  live?: LiveTranscription | null
  mode: DictationMode
  context: AppContext
  /** Text selected in the focused app; only captured in command mode. */
  selection: string
  /** What the screen showed when the key went down; only captured for a question about it. */
  screen: ScreenImage | null
  signal: AbortSignal
}

export interface PipelineResult {
  rawText: string
  text: string
  language: string | null
  warning: string | null
  /** Set when command mode heard a standing rule rather than a request for text. */
  rule?: { text: string; scope: PreferenceScope; unread?: string[] } | null
  /** The style read from the conversation, when style detection picked one. */
  detectedStyle?: StyleId | null
  /** Which transcription produced `rawText`. */
  transcribedBy?: TranscriptionPath | null
}

export interface ControllerDeps {
  recorder: Recorder
  captureContext(): Promise<AppContext>
  captureSelection(): Promise<string>
  captureScreen(): Promise<ScreenImage | null>
  /** Shows the answer to a question about the screen. */
  present(answer: Answer): void
  process(input: PipelineInput): Promise<PipelineResult>
  /** Starts a live transcription for a recording that is about to begin, or `null` when streaming is off. */
  openLive?(): LiveTranscription | null
  /** Types the text into the focused app. `failed` when it could not be typed; nothing is left on the clipboard. */
  deliver(text: string): Promise<'pasted' | 'failed'>
  record(entry: Omit<HistoryEntry, 'id'>): void
  /**
   * Keeps a recording whose transcription failed, when a retry could fix that (see
   * `PendingRecordings`). Returns the message for the pill, or `null` when it was not kept.
   */
  keepFailed?(failure: { audio: RecordedAudio; mode: DictationMode; context: AppContext; error: unknown }): string | null
  /** Saves a rule said in command mode. Returns the confirmation for the pill. */
  saveRule(rule: { text: string; scope: PreferenceScope; unread?: string[] }): string
  pasteLast(): void
  play(cue: SoundCue): void
  onState(state: DictationState): void
  /** `pasteLastLabel` is the Paste last transcript shortcut as shown to the user, or '' when it has none. */
  options(): { doubleTapHandsFree: boolean; pasteLastLabel: string }
  now?: () => number
}

export const TIMING = {
  /** A hold shorter than this counts as a tap rather than a dictation. */
  tapMs: 300,
  /** How long after a tap a second press still counts as a double-tap. */
  doubleTapWindowMs: 400,
  /** Another key pressed this soon after the chord means the user wanted a different shortcut. */
  foreignKeyWindowMs: 800,
  /** Recordings shorter than this cannot contain a word. */
  minSpeechMs: 350,
  /** Recordings that never got louder than this are silence, which speech models hallucinate on. */
  silenceLevel: 0.008,
  maxRecordingMs: 10 * 60_000,
  /** How long a hint or error stays on the pill. */
  messageMs: 3500,
  /** How long a saved rule's confirmation, and its Undo, stays on the pill. */
  ruleMessageMs: 6000,
  /** How long the pill says a failed recording was saved for a retry. */
  keptMessageMs: 6000,
} as const

const NO_CONTEXT: AppContext = { app: null, bundleId: null, textBeforeCursor: null }

/** The chords that drive dictation; every other chord is handled elsewhere. */
export type DictationAction = Extract<
  ShortcutAction,
  'pushToTalk' | 'handsFree' | 'commandMode' | 'lens' | 'pasteLast' | 'cancel'
>

type HoldAction = Extract<ShortcutAction, 'pushToTalk' | 'commandMode' | 'lens'>

interface Session {
  mode: DictationMode
  locked: boolean
  /** The chord whose release ends this recording, when it is being held rather than locked. */
  holdAction: HoldAction | null
  pressedAt: number
  listeningAt: number | null
  context: Promise<AppContext>
  screen: Promise<ScreenImage | null>
  abort: AbortController
  /** Audio streams here while the user speaks, when streaming is on. */
  live: LiveTranscription | null
  /** A tap happened and we are waiting to see whether a second one follows. */
  tapPending: boolean
  /** Stop was requested before the microphone had opened. */
  stopRequested: boolean
  finishing: boolean
  tapTimer: ReturnType<typeof setTimeout> | null
  maxTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Owns the dictation lifecycle: idle → initializing → listening → processing → idle.
 *
 * Input arrives as chord activations/releases from the shortcut engine (or explicit calls from
 * the UI); everything with a side effect goes through `ControllerDeps`.
 */
export class DictationController {
  private session: Session | null = null
  private phase: DictationState['phase'] = 'idle'
  private message: string | null = null
  private messageTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number

  constructor(private readonly deps: ControllerDeps) {
    this.now = deps.now ?? Date.now
  }

  getState(): DictationState {
    const session = this.session
    return {
      phase: this.phase,
      mode: session?.mode ?? 'dictation',
      locked: session?.locked ?? false,
      startedAt: session?.listeningAt ?? null,
      message: this.message,
    }
  }

  handleActivate(action: DictationAction): void {
    const session = this.session
    switch (action) {
      case 'cancel':
        if (session) this.cancel()
        return
      case 'pasteLast':
        if (!session) this.deps.pasteLast()
        return
      case 'pushToTalk':
        if (!session) void this.begin('dictation', 'pushToTalk', false)
        else if (session.finishing) return
        else if (session.tapPending) this.lock(session)
        else if (session.locked) void this.finish()
        return
      case 'handsFree':
        if (!session) void this.begin('dictation', null, true)
        else if (session.finishing) return
        else if (session.locked) void this.finish()
        else this.lock(session)
        return
      case 'commandMode':
      case 'lens': {
        const mode: DictationMode = action === 'lens' ? 'lens' : 'command'
        if (!session) void this.begin(mode, action, false)
        else if (!session.finishing && !session.locked && session.holdAction === 'pushToTalk') {
          // These chords extend the push-to-talk chord, so they arrive as an upgrade of a hold.
          session.mode = mode
          session.holdAction = action
          if (mode === 'lens') session.screen = this.captureScreen()
          this.clearTap(session)
          this.emit()
        }
        return
      }
    }
  }

  handleRelease(action: string): void {
    const session = this.session
    if (!session || session.locked || session.finishing || session.tapPending) return
    if (action !== session.holdAction) return

    const held = this.now() - session.pressedAt
    if (action === 'pushToTalk' && held < TIMING.tapMs) {
      if (!this.deps.options().doubleTapHandsFree) {
        this.cancel('Hold the key while you speak')
        return
      }
      session.tapPending = true
      session.tapTimer = setTimeout(() => {
        if (this.session === session && session.tapPending) {
          this.cancel('Hold the key while you speak, or double-tap for hands-free')
        }
      }, TIMING.doubleTapWindowMs)
      return
    }
    void this.finish()
  }

  /** A key unrelated to any chord went down: the user is typing or using another shortcut. */
  handleForeignKey(): void {
    const session = this.session
    if (!session || session.locked || session.finishing || session.tapPending || !session.holdAction) return
    if (this.now() - session.pressedAt < TIMING.foreignKeyWindowMs) this.cancel()
  }

  /**
   * Runs a job that needs no recording (rewriting existing text) with the same busy state,
   * cancellation and error display as a dictation. `task` returns a short note for the pill,
   * or `null`. Does nothing if something is already in progress.
   */
  async runTask(mode: DictationMode, task: (signal: AbortSignal) => Promise<string | null>): Promise<void> {
    if (this.session) return
    this.clearMessageTimer()
    const session: Session = {
      mode,
      locked: false,
      holdAction: null,
      pressedAt: this.now(),
      listeningAt: null,
      context: Promise.resolve(NO_CONTEXT),
      screen: Promise.resolve(null),
      abort: new AbortController(),
      live: null,
      tapPending: false,
      stopRequested: false,
      finishing: true,
      tapTimer: null,
      maxTimer: null,
    }
    this.session = session
    this.phase = 'processing'
    this.message = null
    this.emit()
    try {
      const note = await task(session.abort.signal)
      if (this.session === session) this.end(session, note)
    } catch (error) {
      if (this.session === session) this.fail(session, describe(error))
    }
  }

  /** Drops a hold that has only just begun, because the keys turned out to be another shortcut. */
  abandonHold(): void {
    const session = this.session
    if (session && !session.locked && !session.finishing && session.holdAction) this.cancel()
  }

  /** Shows a problem from outside dictation on the pill, unless a dictation is using it. */
  showError(error: unknown): void {
    if (!this.session) this.setError(describe(error), TIMING.messageMs)
  }

  /** Starts a hands-free recording from the UI. */
  start(mode: DictationMode): void {
    if (!this.session) void this.begin(mode, null, true)
  }

  stop(): void {
    void this.finish()
  }

  /** Abandons the current recording or in-flight request. `hint` is shown briefly on the pill. */
  cancel(hint: string | null = null): void {
    const session = this.session
    if (!session) {
      this.setIdle(null)
      return
    }
    const wasAudible = this.phase === 'listening' || this.phase === 'processing'
    this.dispose(session)
    session.abort.abort()
    this.deps.recorder.cancel()
    if (wasAudible && !hint) this.deps.play('cancel')
    this.setIdle(hint)
  }

  private async begin(mode: DictationMode, holdAction: HoldAction | null, locked: boolean): Promise<void> {
    this.clearMessageTimer()
    const session: Session = {
      mode,
      locked,
      holdAction,
      pressedAt: this.now(),
      listeningAt: null,
      context: this.deps.captureContext().catch(() => NO_CONTEXT),
      // Taken now, while the screen still shows what the question is about.
      screen: mode === 'lens' ? this.captureScreen() : Promise.resolve(null),
      abort: new AbortController(),
      // Opened now, so the connection is set up while the microphone warms up.
      live: this.openLive(),
      tapPending: false,
      stopRequested: false,
      finishing: false,
      tapTimer: null,
      maxTimer: null,
    }
    this.session = session
    this.phase = 'initializing'
    this.message = null
    this.emit()

    try {
      await this.deps.recorder.start((pcm) => {
        // Includes the last chunks, which arrive while the recorder stops.
        if (this.session === session) session.live?.append(pcm)
      })
    } catch (error) {
      if (this.session === session) this.fail(session, describe(error))
      return
    }
    if (this.session !== session) return // cancelled while the microphone was opening

    session.listeningAt = this.now()
    this.phase = 'listening'
    this.deps.play('start')
    session.maxTimer = setTimeout(() => void this.finish(), TIMING.maxRecordingMs)
    this.emit()
    if (session.stopRequested) void this.finish()
  }

  private openLive(): LiveTranscription | null {
    try {
      return this.deps.openLive?.() ?? null
    } catch {
      // Streaming is an optimisation; without it the recording is sent as a file.
      return null
    }
  }

  private captureScreen(): Promise<ScreenImage | null> {
    return this.deps.captureScreen().catch(() => null)
  }

  private lock(session: Session): void {
    this.clearTap(session)
    session.locked = true
    session.holdAction = null
    this.emit()
  }

  private async finish(): Promise<void> {
    const session = this.session
    if (!session || session.finishing) return
    if (this.phase === 'initializing') {
      session.stopRequested = true
      return
    }
    session.finishing = true
    this.clearTimers(session)
    this.phase = 'processing'
    this.deps.play('stop')
    this.emit()

    try {
      const live = session.live
      const audio = await this.deps.recorder.stop()
      if (this.session !== session) return
      if (audio.durationMs < TIMING.minSpeechMs || audio.peakLevel < TIMING.silenceLevel) {
        this.end(session, 'No speech detected')
        return
      }
      const context = await session.context
      const selection = session.mode === 'command' ? await this.deps.captureSelection() : ''
      if (this.session !== session) return

      let result: PipelineResult
      try {
        result = await this.deps.process({
          audio,
          live,
          mode: session.mode,
          context,
          selection,
          screen: await session.screen,
          signal: session.abort.signal,
        })
      } catch (error) {
        // Cancelled meanwhile: the recording was abandoned on purpose.
        if (this.session !== session) return
        const kept = this.keepFailed({ audio, mode: session.mode, context, error })
        if (kept) this.fail(session, kept, TIMING.keptMessageMs)
        else this.fail(session, describe(error))
        return
      }
      if (this.session !== session) return
      if (result.rule) {
        const confirmation = this.deps.saveRule(result.rule)
        this.deps.record({
          createdAt: this.now(),
          mode: session.mode,
          rawText: result.rawText,
          text: result.rule.text,
          app: context.app,
          bundleId: context.bundleId,
          durationMs: audio.durationMs,
          wordCount: countWords(result.rule.text),
          language: result.language,
          status: 'shown',
          warning: null,
          transcribedBy: result.transcribedBy ?? null,
        })
        this.end(session, confirmation, TIMING.ruleMessageMs)
        return
      }
      if (!result.text.trim()) {
        this.end(session, "Didn't catch that")
        return
      }

      const isAnswer = session.mode === 'lens'
      if (isAnswer) this.deps.present({ question: result.rawText, answer: result.text.trim() })
      const delivery = isAnswer ? 'shown' : await this.deps.deliver(result.text)
      // Text that could not be typed is not on the clipboard either; Paste last transcript has it.
      const status = delivery === 'failed' ? 'error' : delivery
      this.deps.record({
        createdAt: this.now(),
        mode: session.mode,
        rawText: result.rawText,
        text: result.text.trim(),
        app: context.app,
        bundleId: context.bundleId,
        durationMs: audio.durationMs,
        wordCount: countWords(result.text),
        language: result.language,
        status,
        warning: result.warning,
        detectedStyle: result.detectedStyle ?? null,
        transcribedBy: result.transcribedBy ?? null,
      })
      this.end(session, delivery === 'failed' ? notPastedMessage(this.deps.options().pasteLastLabel) : result.warning)
    } catch (error) {
      if (this.session === session) this.fail(session, describe(error))
    }
  }

  private keepFailed(failure: { audio: RecordedAudio; mode: DictationMode; context: AppContext; error: unknown }): string | null {
    try {
      return this.deps.keepFailed?.(failure) ?? null
    } catch {
      return null
    }
  }

  private end(session: Session, message: string | null, messageMs: number = TIMING.messageMs): void {
    this.dispose(session)
    this.setIdle(message, messageMs)
  }

  private fail(session: Session, message: string, messageMs: number = TIMING.messageMs): void {
    this.dispose(session)
    this.deps.recorder.cancel()
    this.setError(message, messageMs)
  }

  private setError(message: string, messageMs: number): void {
    this.clearMessageTimer()
    this.phase = 'error'
    this.message = message
    this.deps.play('error')
    this.emit()
    this.messageTimer = setTimeout(() => this.setIdle(null), messageMs)
  }

  private dispose(session: Session): void {
    this.clearTimers(session)
    // Finished or abandoned: either way the connection is no longer needed.
    session.live?.cancel()
    session.live = null
    if (this.session === session) this.session = null
  }

  private setIdle(message: string | null, messageMs: number = TIMING.messageMs): void {
    this.clearMessageTimer()
    this.phase = 'idle'
    this.message = message
    this.emit()
    if (message) this.messageTimer = setTimeout(() => this.setIdle(null), messageMs)
  }

  private clearTap(session: Session): void {
    session.tapPending = false
    if (session.tapTimer) clearTimeout(session.tapTimer)
    session.tapTimer = null
  }

  private clearTimers(session: Session): void {
    this.clearTap(session)
    if (session.maxTimer) clearTimeout(session.maxTimer)
    session.maxTimer = null
  }

  private clearMessageTimer(): void {
    if (this.messageTimer) clearTimeout(this.messageTimer)
    this.messageTimer = null
  }

  private emit(): void {
    this.deps.onState(this.getState())
  }
}

function describe(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'Something went wrong'
}
