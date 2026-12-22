import { PcmBuffer, encodeWav } from '@undertone/core/audio'
import { cleanUpTranscript, glossary } from '@undertone/core/dictation'
import { describeError } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import type { AppCategory, DictionaryEntry, HistoryEntry, Snippet, StyleId } from '@undertone/core/types'
import type { Providers } from './providers'
import { cleanupSettings, type MobileSettings } from './settings'
import { runCommand, type SpokenRule } from './writing'

/** Long enough for any dictation, short enough to stay under the 25 MB upload limit most speech services have. */
export const MAX_RECORDING_MS = 12 * 60_000
/** When the countdown to the cap appears. */
export const CAP_WARNING_MS = MAX_RECORDING_MS - 30_000
/** Below this, a tap was probably a mis-tap rather than a dictation. */
export const MIN_RECORDING_MS = 300
/** Loudest 50 ms window below this RMS is silence or a muted microphone. */
export const SILENCE_LEVEL = 0.004

export interface CapturedAudio {
  /** Mono, 16-bit, 16 kHz. */
  pcm: Int16Array
  durationMs: number
  /** Why recording ended early, if it did. */
  interruption: string | null
}

/** The microphone, as the controller sees it. */
export interface Recorder {
  start(): Promise<void>
  stop(): Promise<CapturedAudio>
  cancel(): Promise<void>
  onLevel(listener: (level: number, durationMs: number) => void): () => void
  onInterrupted(listener: (reason: string) => void): () => void
}

/** Audio of failed dictations, kept so they can be retried from History. */
export interface AudioArchive {
  save(id: string, pcm: Int16Array): Promise<void>
  load(id: string): Promise<Int16Array | null>
  remove(id: string): Promise<void>
}

export interface DictationStore {
  addHistory(entry: Omit<HistoryEntry, 'id'>, id?: string): Promise<HistoryEntry>
  updateHistory(id: string, patch: Pick<HistoryEntry, 'rawText' | 'text' | 'wordCount' | 'language' | 'status' | 'warning'>): Promise<void>
  listDictionary(): Promise<DictionaryEntry[]>
  listSnippets(): Promise<Snippet[]>
}

export type Feedback = 'start' | 'stop' | 'success' | 'error' | 'cancel'

export interface DictationDeps {
  recorder: Recorder
  archive: AudioArchive
  store: DictationStore
  settings(): MobileSettings
  providers(): Providers
  copy(text: string): Promise<void>
  feedback?(kind: Feedback): void
  /** Saves a standing rule spoken in command mode ("from now on, never use exclamation marks"). */
  saveRule?(rule: SpokenRule): void
  newId(): string
  now?(): number
}

export type DictationPhase = 'idle' | 'starting' | 'listening' | 'processing' | 'done' | 'error'

export interface DictationState {
  phase: DictationPhase
  /** Live input level, 0..1, while listening. */
  level: number
  /** Recorded so far while listening; the length of the audio while processing. */
  elapsedMs: number
  /** The finished text, which is also on the clipboard. */
  result: { text: string; warning: string | null; historyId: string | null; wordCount: number } | null
  error: { message: string; canRetry: boolean } | null
  /** A short note that is not an error, e.g. that nothing was heard. */
  notice: string | null
}

const IDLE: DictationState = { phase: 'idle', level: 0, elapsedMs: 0, result: null, error: null, notice: null }

/**
 * Where the text is going, when the app knows better than its own setting: the iOS keyboard
 * hands this over when it asks the app to record for it (engine C).
 */
export interface DictationTarget {
  category?: AppCategory
  /** Overrides the style set for the category. */
  style?: StyleId
  textBeforeCursor?: string | null
  textAfterCursor?: string | null
  /**
   * Command mode: what was said is an instruction for [selection] ("make it shorter"), or, with
   * an empty selection, a request to write something. The answer is copied like a dictation.
   */
  command?: { selection: string }
  /** Write in this language (ISO 639-1) instead of the settings' choice: "Dictate and translate". */
  translateTo?: string | null
}

/**
 * In-app dictation: record, transcribe, clean up, copy, and remember it in History. One instance
 * lives as long as the app; screens subscribe to its state.
 */
export class DictationController {
  private state: DictationState = IDLE
  private readonly listeners = new Set<(state: DictationState) => void>()
  private abort: AbortController | null = null
  private unsubscribe: (() => void)[] = []
  /** The last failed recording, so Retry works even when History is off. */
  private failed: { pcm: Int16Array; durationMs: number; historyId: string | null } | null = null
  private stopping = false
  /** Bumped by every start and cancel, so work belonging to an abandoned run can tell. */
  private run = 0
  /** Let go of hold-to-talk before the microphone had opened: stop as soon as it has. */
  private stopRequested = false
  /** The recorder call (start or stop) the current run is waiting on. */
  private inFlight: Promise<unknown> | null = null
  /** A cancelled run still closing the microphone; the next start waits for it. */
  private releasing: Promise<void> | null = null
  private target: DictationTarget = {}

  constructor(private readonly deps: DictationDeps) {}

  getState(): DictationState {
    return this.state
  }

  subscribe(listener: (state: DictationState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<DictationState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener(this.state)
  }

  get busy(): boolean {
    return this.state.phase === 'starting' || this.state.phase === 'listening' || this.state.phase === 'processing'
  }

  async start(target: DictationTarget = {}): Promise<void> {
    if (this.busy) return
    const run = ++this.run
    this.target = target
    this.failed = null
    this.stopping = false
    this.stopRequested = false
    this.set({ ...IDLE, phase: 'starting' })
    if (this.releasing) await this.releasing
    if (run !== this.run) return
    this.unsubscribe = [
      this.deps.recorder.onLevel((level, durationMs) => {
        if (this.state.phase !== 'listening') return
        this.set({ level, elapsedMs: durationMs })
        if (durationMs >= MAX_RECORDING_MS) void this.stop()
      }),
      this.deps.recorder.onInterrupted(() => {
        if (this.state.phase === 'listening') void this.stop()
      }),
    ]
    const opening = this.deps.recorder.start()
    this.inFlight = opening
    try {
      await opening
    } catch (error) {
      // Cancelled meanwhile: the state is already idle.
      if (run !== this.run) return
      this.inFlight = null
      this.detach()
      this.deps.feedback?.('error')
      this.set({ ...IDLE, phase: 'error', error: { message: describeError(error), canRetry: false } })
      return
    }
    // Cancelled while the microphone was opening; cancel() closes it now that it is open.
    if (run !== this.run) return
    this.inFlight = null
    this.deps.feedback?.('start')
    this.set({ phase: 'listening' })
    if (this.stopRequested) {
      this.stopRequested = false
      await this.stop()
    }
  }

  /**
   * Stops recording and processes what was said. While the microphone is still opening, the stop
   * waits until it has, so a quick hold-to-talk is not left recording.
   */
  async stop(reason: string | null = null): Promise<void> {
    if (this.state.phase === 'starting') {
      this.stopRequested = true
      return
    }
    if (this.state.phase !== 'listening' || this.stopping) return
    const run = this.run
    this.stopping = true
    this.detach()
    this.deps.feedback?.('stop')
    let audio: CapturedAudio
    const stopping = this.deps.recorder.stop()
    this.inFlight = stopping
    try {
      audio = await stopping
    } catch (error) {
      if (run !== this.run) return
      this.inFlight = null
      this.stopping = false
      this.set({ ...IDLE, phase: 'error', error: { message: describeError(error), canRetry: false } })
      return
    }
    // Cancelled while the recorder was finishing. It has already deleted its file; drop the audio.
    if (run !== this.run) return
    this.inFlight = null
    this.stopping = false
    await this.process(audio.pcm, audio.durationMs, null, audio.interruption ?? reason)
  }

  /** Throws away the recording, or abandons processing. */
  async cancel(): Promise<void> {
    const phase = this.state.phase
    this.run++
    this.detach()
    this.stopping = false
    this.stopRequested = false
    this.abort?.abort()
    this.abort = null
    if (phase !== 'idle') this.deps.feedback?.('cancel')
    this.set(IDLE)
    if (phase === 'listening' || phase === 'starting') {
      // A start or stop still under way has to finish before there is anything to close.
      const pending = this.inFlight
      this.inFlight = null
      const release = (pending ?? Promise.resolve())
        .catch(() => {})
        .then(() => this.deps.recorder.cancel())
        .catch(() => {})
      this.releasing = release
      await release
      if (this.releasing === release) this.releasing = null
    }
  }

  /** Clears a finished result, error or notice. */
  dismiss(): void {
    if (this.busy) return
    this.set(IDLE)
  }

  /** Tries the last failed dictation again. */
  async retryLast(): Promise<void> {
    if (this.busy || !this.failed) return
    const { pcm, durationMs, historyId } = this.failed
    await this.process(pcm, durationMs, historyId, null)
  }

  /** Tries a failed dictation from History again, from its saved audio. */
  async retryHistory(entry: HistoryEntry): Promise<boolean> {
    if (this.busy) return false
    const pcm = await this.deps.archive.load(entry.id)
    if (!pcm) {
      this.set({ ...IDLE, phase: 'error', error: { message: 'The audio for this dictation is no longer available', canRetry: false } })
      return false
    }
    this.target = {}
    await this.process(pcm, entry.durationMs, entry.id, null)
    return this.state.phase === 'done'
  }

  private detach(): void {
    for (const unsubscribe of this.unsubscribe) unsubscribe()
    this.unsubscribe = []
  }

  private async process(pcm: Int16Array, durationMs: number, historyId: string | null, interruption: string | null): Promise<void> {
    const buffer = new PcmBuffer()
    buffer.append(pcm)
    const { peakLevel } = buffer.finish()
    if (durationMs < MIN_RECORDING_MS || peakLevel < SILENCE_LEVEL) {
      this.set({
        ...IDLE,
        notice: durationMs < MIN_RECORDING_MS ? 'That was too short to transcribe.' : 'Nothing was heard. Check that the microphone is not muted.',
      })
      return
    }

    const abort = new AbortController()
    this.abort = abort
    this.set({ ...IDLE, phase: 'processing', elapsedMs: durationMs, notice: interruption })
    const settings = this.deps.settings()
    const providers = this.deps.providers()
    const now = this.deps.now?.() ?? Date.now()

    try {
      const [dictionary, snippets] = await Promise.all([this.deps.store.listDictionary(), this.deps.store.listSnippets()])
      const extraVocabulary = settings.userName.trim() ? [settings.userName.trim()] : []
      const heard = await providers.transcribe({
        wav: encodeWav(pcm),
        language: settings.language,
        vocabulary: glossary(dictionary, extraVocabulary),
        signal: abort.signal,
      })
      const rawText = heard.text.trim()
      if (!rawText) {
        if (this.abort !== abort) return
        this.abort = null
        await this.forgetFailure(historyId)
        this.set({ ...IDLE, notice: 'No speech was recognised in that recording.' })
        return
      }
      const category = this.target.category ?? settings.appDictationCategory
      const shared = cleanupSettings(settings)
      if (this.target.translateTo !== undefined) shared.translateTo = this.target.translateTo
      const command = this.target.command
      if (command) {
        const answer = await runCommand({
          instruction: rawText,
          selection: command.selection,
          model: providers.languageModel(),
          context: { app: null, bundleId: null, textBeforeCursor: null },
          category,
          preferences: settings.preferences,
          vocabulary: glossary(dictionary, extraVocabulary),
          signal: abort.signal,
        })
        if (this.abort !== abort) return
        this.abort = null
        this.failed = null
        if (answer.kind === 'rule') {
          this.deps.saveRule?.(answer.rule)
          this.deps.feedback?.('success')
          this.set({ ...IDLE, notice: answer.rule.message })
          return
        }
        await this.finish({ text: answer.text, rawText, warning: null, language: heard.language, durationMs, historyId, now, mode: 'command' })
        return
      }
      const { text, warning } = await cleanUpTranscript({
        rawText,
        model: providers.languageModel(),
        context: {
          app: null,
          bundleId: null,
          textBeforeCursor: this.target.textBeforeCursor ?? null,
          textAfterCursor: this.target.textAfterCursor ?? null,
        },
        category,
        settings: this.target.style ? { ...shared, styles: { ...shared.styles, [category]: this.target.style } } : shared,
        dictionary,
        snippets,
        extraVocabulary,
        signal: abort.signal,
      })
      if (this.abort !== abort) return
      this.abort = null
      await this.finish({ text, rawText, warning, language: heard.language, durationMs, historyId, now, mode: 'dictation' })
    } catch (error) {
      if (abort.signal.aborted || this.abort !== abort) return
      this.abort = null
      const message = describeError(error)
      let id = historyId
      // A failed command is offered for Retry here only: History's retry has no selection to apply it to.
      if (settings.history.enabled && !this.target.command) {
        try {
          if (id) {
            await this.deps.store.updateHistory(id, { rawText: '', text: '', wordCount: 0, language: null, status: 'error', warning: message })
          } else {
            id = this.deps.newId()
            await this.deps.archive.save(id, pcm)
            await this.deps.store.addHistory(
              { createdAt: now, mode: 'dictation', rawText: '', text: '', app: null, bundleId: null, durationMs, wordCount: 0, language: null, status: 'error', warning: message },
              id,
            )
          }
        } catch {
          // Losing the History entry is better than hiding the original error behind this one.
        }
      }
      this.failed = { pcm, durationMs, historyId: id }
      this.deps.feedback?.('error')
      this.set({ ...IDLE, phase: 'error', error: { message, canRetry: true } })
    }
  }

  /** Copies the finished text and records it in History. */
  private async finish(input: {
    text: string
    rawText: string
    warning: string | null
    language: string | null
    durationMs: number
    historyId: string | null
    now: number
    mode: 'dictation' | 'command'
  }): Promise<void> {
    const { text, rawText, warning } = input
    await this.deps.copy(text)
    const wordCount = countWords(text)
    const keep = this.deps.settings().history.enabled
    const saved = {
      rawText: keep ? rawText : '',
      text: keep ? text : '',
      wordCount,
      language: input.language,
      status: 'copied' as const,
      warning: keep ? warning : null,
    }
    let id = input.historyId
    if (id) {
      await this.deps.store.updateHistory(id, saved)
      await this.deps.archive.remove(id).catch(() => {})
    } else {
      id = (await this.deps.store.addHistory({ createdAt: input.now, mode: input.mode, app: null, bundleId: null, durationMs: input.durationMs, ...saved })).id
    }
    this.failed = null
    this.deps.feedback?.('success')
    this.set({ ...IDLE, phase: 'done', result: { text, warning, historyId: keep ? id : null, wordCount } })
  }

  private async forgetFailure(historyId: string | null): Promise<void> {
    this.failed = null
    if (!historyId) return
    await this.deps.store
      .updateHistory(historyId, { rawText: '', text: '', wordCount: 0, language: null, status: 'error', warning: 'No speech was recognised' })
      .catch(() => {})
    await this.deps.archive.remove(historyId).catch(() => {})
  }
}
