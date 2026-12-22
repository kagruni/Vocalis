import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { encodeWav, type RecordedAudio } from '@undertone/core/audio'
import { ProviderError, describeError } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import type { AppContext, DictationMode, HistoryEntry } from '@undertone/core/types'
import type { HistoryRetryResult } from '@shared/types'
import type { PipelineResult } from './controller'

/** The folder, inside the app's data folder, that failed recordings are kept in. */
export const PENDING_DIR = 'pending-dictations'
/** How long a failed recording waits for a retry before it is thrown away, entry and all. */
export const PENDING_RETENTION_MS = 7 * 24 * 60 * 60_000
/** After this many failed automatic retries an entry is only retried when the user asks. */
export const MAX_AUTO_FAILURES = 3
/** Settings and keys are often changed several at a time; wait for them to settle. */
export const AUTO_RETRY_DELAY_MS = 2000

const PATH_PATTERN = new RegExp(`^${PENDING_DIR}/[A-Za-z0-9-]{1,64}\\.wav$`)

/** Failures that settings, a key or the network coming back might fix. */
const RETRYABLE_STATUS = new Set([401, 403, 404, 408, 409, 425, 429])
/** Failures a `ProviderError` reports that no retry can fix. */
const LASTING_FAILURES = [/screen could not be captured/i, /declined to process/i, /too long for/i]
/** Node and undici codes for a connection that failed or timed out. */
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
])

/**
 * Whether a recording whose transcription failed is worth keeping for a retry: a missing or
 * rejected key, an unknown model or endpoint, no connection, a timeout, rate limiting or a server
 * error. Not a cancellation, and not a request the service turned down for what was in it.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof ProviderError) {
    const { status } = error
    if (status === null) return !LASTING_FAILURES.some((pattern) => pattern.test(error.message))
    return RETRYABLE_STATUS.has(status) || status >= 500
  }
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError') return true
  if (error.name === 'AbortError') return false
  const code = errorCode(error) ?? errorCode(error.cause)
  if (code && NETWORK_CODES.has(code)) return true
  return error instanceof TypeError && /fetch failed|network/i.test(error.message)
}

function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : null
}

/** The gist of a failure, short enough for the pill: no endpoint, no detail after a colon. */
export function shortReason(error: unknown, limit = 60): string {
  let text = describeError(error)
    .replace(/\s+at\s+\S+:\/\/\S+/i, '')
    .split(/:\s/)[0]!
    .replace(/[.!?\s]+$/, '')
    .trim()
  if (!text) text = 'unknown error'
  if (text.length > limit) text = `${text.slice(0, limit - 1).trimEnd()}…`
  // "The service rejected the key" reads better mid-sentence; "API …" keeps its capitals.
  return /^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text
}

export function keptMessage(error: unknown): string {
  return `Couldn't transcribe: ${shortReason(error)}. Saved — retry from Home.`
}

/** A recording whose transcription just failed. */
export interface FailedRecording {
  audio: RecordedAudio
  mode: DictationMode
  context: AppContext
  error: unknown
}

export type RetryOutcome = HistoryRetryResult

/** What a successful retry writes over a failed entry. */
export type RetriedPatch = Pick<HistoryEntry, 'rawText' | 'text' | 'wordCount' | 'language' | 'status' | 'warning' | 'detectedStyle' | 'transcribedBy'>

/** The history rows behind kept recordings; see `PendingHistory`. */
export interface PendingStore {
  add(entry: Omit<HistoryEntry, 'id'>): HistoryEntry
  get(id: string): HistoryEntry | null
  /** Oldest first. */
  pending(): HistoryEntry[]
  audioPaths(): Set<string>
  resolve(id: string, patch: RetriedPatch): void
  setReason(id: string, reason: string): void
  remove(id: string): void
}

/** The kept recordings, by path relative to the data folder. */
export interface PendingFiles {
  write(path: string, bytes: Uint8Array): void
  read(path: string): Uint8Array | null
  remove(path: string): void
  /** Every file in the folder. */
  list(): string[]
}

export interface PendingDeps {
  store: PendingStore
  files: PendingFiles
  /** Transcribes a kept recording again; see `redoDictation`. */
  redo(input: { audio: RecordedAudio; mode: DictationMode; context: AppContext; language: string | null; signal: AbortSignal }): Promise<PipelineResult>
  /** The language set right now, or `null` for automatic; kept with the recording. */
  language(): string | null
  historyEnabled(): boolean
  /** A row was added, changed or removed. */
  onChanged(): void
  /** Which entries are being retried right now. */
  onRetrying?(ids: string[]): void
  /** A retry produced text. It is never typed anywhere; Paste last transcript offers it. */
  onRecovered(text: string): void
  newId(): string
  now?: () => number
}

/**
 * Keeps dictations whose transcription failed for a reason a retry could fix, and transcribes
 * them again: when the user asks (Retry on Home), or by itself when the settings, the keys or the
 * network change. Results are written into the same history entry and never pasted.
 *
 * A failed recording is kept even with History switched off, as an entry like any other: it is
 * the only way to see and retry it. With History off it stays only until it is transcribed (then
 * the entry goes and the text is just offered to Paste last transcript) or expires.
 */
export class PendingRecordings {
  private readonly inFlight = new Map<string, Promise<RetryOutcome>>()
  private readonly autoFailures = new Map<string, number>()
  private readonly abort = new AbortController()
  private autoRun: Promise<void> | null = null
  private runAgain = false
  private triggerTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number

  constructor(private readonly deps: PendingDeps) {
    this.now = deps.now ?? Date.now
  }

  /**
   * Saves a recording whose transcription failed, when a retry could fix that. Returns the
   * message for the pill, or `null` when it was not kept.
   */
  keep(failure: FailedRecording): string | null {
    if (!isRetryable(failure.error)) return null
    const path = `${PENDING_DIR}/${this.deps.newId()}.wav`
    try {
      this.deps.files.write(path, encodeWav(failure.audio.pcm))
      this.deps.store.add({
        createdAt: this.now(),
        mode: failure.mode,
        rawText: '',
        text: '',
        app: failure.context.app,
        bundleId: failure.context.bundleId,
        durationMs: failure.audio.durationMs,
        wordCount: 0,
        language: this.deps.language(),
        status: 'failed',
        warning: describeError(failure.error),
        audioPath: path,
      })
    } catch {
      // A full disk is no reason to hide the original error behind this one.
      this.deps.files.remove(path)
      return null
    }
    this.deps.onChanged()
    return keptMessage(failure.error)
  }

  hasPending(): boolean {
    return this.deps.store.pending().length > 0
  }

  retrying(): string[] {
    return [...this.inFlight.keys()]
  }

  /** Transcribes a kept recording again. Manual retries ignore how often automatic ones failed. */
  retry(id: string, trigger: 'manual' | 'auto' = 'manual'): Promise<RetryOutcome> {
    const running = this.inFlight.get(id)
    if (running) return running
    const attempt = this.attempt(id, trigger).finally(() => {
      this.inFlight.delete(id)
      this.deps.onRetrying?.(this.retrying())
    })
    this.inFlight.set(id, attempt)
    this.deps.onRetrying?.(this.retrying())
    return attempt
  }

  /** Asks for an automatic pass over everything pending, once things have settled. */
  trigger(delayMs: number = AUTO_RETRY_DELAY_MS): void {
    if (this.abort.signal.aborted) return
    if (this.triggerTimer) clearTimeout(this.triggerTimer)
    this.triggerTimer = setTimeout(() => {
      this.triggerTimer = null
      void this.retryAll()
    }, delayMs)
  }

  /**
   * One automatic attempt at each pending entry, oldest first and one at a time, skipping those
   * that already failed `MAX_AUTO_FAILURES` automatic attempts. A trigger that arrives meanwhile
   * gets a pass of its own afterwards.
   */
  retryAll(): Promise<void> {
    if (this.autoRun) {
      this.runAgain = true
      return this.autoRun
    }
    const run = async (): Promise<void> => {
      do {
        this.runAgain = false
        for (const entry of this.deps.store.pending()) {
          if (this.abort.signal.aborted) return
          if ((this.autoFailures.get(entry.id) ?? 0) >= MAX_AUTO_FAILURES) continue
          await this.retry(entry.id, 'auto')
        }
      } while (this.runAgain && !this.abort.signal.aborted)
    }
    this.autoRun = run().finally(() => {
      this.autoRun = null
    })
    return this.autoRun
  }

  /** Drops an entry's recording, for when the entry itself is deleted. */
  forget(entry: HistoryEntry | null): void {
    if (!entry?.audioPath) return
    this.deps.files.remove(entry.audioPath)
    this.autoFailures.delete(entry.id)
  }

  /** Every kept recording goes, for when all of History is deleted. */
  forgetAll(): void {
    for (const path of this.deps.files.list()) this.deps.files.remove(path)
    this.autoFailures.clear()
  }

  /**
   * Throws away recordings older than `PENDING_RETENTION_MS` together with their entries (an
   * entry without text or audio is of no use), entries whose recording has gone, and recordings
   * no entry points at any more (deleted, or pruned by History's own retention).
   */
  sweep(): void {
    const busy = new Set(this.retrying())
    const cutoff = this.now() - PENDING_RETENTION_MS
    const onDisk = new Set(this.deps.files.list())
    let changed = false
    for (const entry of this.deps.store.pending()) {
      if (busy.has(entry.id)) continue
      const path = entry.audioPath as string
      if (entry.createdAt >= cutoff && onDisk.has(path)) continue
      this.deps.store.remove(entry.id)
      this.forget(entry)
      changed = true
    }
    const referenced = this.deps.store.audioPaths()
    for (const path of this.deps.files.list()) {
      if (!referenced.has(path)) this.deps.files.remove(path)
    }
    if (changed) this.deps.onChanged()
  }

  /** Abandons retries in flight; nothing is retried after this. */
  stop(): void {
    if (this.triggerTimer) clearTimeout(this.triggerTimer)
    this.triggerTimer = null
    this.abort.abort()
  }

  private async attempt(id: string, trigger: 'manual' | 'auto'): Promise<RetryOutcome> {
    const { store, files } = this.deps
    const entry = store.get(id)
    if (!entry || entry.status !== 'failed' || !entry.audioPath) {
      return { ok: false, message: 'This dictation has already been transcribed or deleted' }
    }
    const bytes = files.read(entry.audioPath)
    const pcm = bytes ? decodeWav(bytes) : null
    if (!pcm) {
      store.remove(id)
      this.forget(entry)
      this.deps.onChanged()
      return { ok: false, message: 'The recording is no longer available' }
    }

    let result: PipelineResult
    try {
      result = await this.deps.redo({
        audio: { pcm, durationMs: entry.durationMs, peakLevel: 1 },
        mode: entry.mode,
        context: { app: entry.app, bundleId: entry.bundleId, textBeforeCursor: null },
        language: entry.language,
        signal: this.abort.signal,
      })
    } catch (error) {
      if (this.abort.signal.aborted) return { ok: false, message: 'Cancelled' }
      const message = describeError(error)
      if (trigger === 'auto' || !isRetryable(error)) {
        // Something no retry can fix is left for the user to retry or delete.
        const failures = isRetryable(error) ? (this.autoFailures.get(id) ?? 0) + 1 : MAX_AUTO_FAILURES
        this.autoFailures.set(id, failures)
      }
      if (store.get(id)) {
        store.setReason(id, message)
        this.deps.onChanged()
      }
      return { ok: false, message }
    }

    // Deleted while it was being transcribed: the user no longer wants it.
    if (!store.get(id)) return { ok: false, message: 'This dictation was deleted' }
    const text = result.text.trim()
    if (!text) {
      const message = 'Nothing was heard in this recording'
      this.autoFailures.set(id, MAX_AUTO_FAILURES)
      store.setReason(id, message)
      this.deps.onChanged()
      return { ok: false, message }
    }
    if (this.deps.historyEnabled()) {
      store.resolve(id, {
        rawText: result.rawText,
        text,
        wordCount: countWords(text),
        language: result.language,
        status: 'retried',
        warning: result.warning,
        detectedStyle: result.detectedStyle ?? null,
        transcribedBy: result.transcribedBy ?? 'file',
      })
    } else {
      store.remove(id)
    }
    this.forget(entry)
    this.deps.onRecovered(text)
    this.deps.onChanged()
    return { ok: true, text }
  }
}

/** The samples of a WAV file `encodeWav` wrote (16-bit mono PCM); `null` if it is not one. */
export function decodeWav(bytes: Uint8Array): Int16Array | null {
  if (bytes.byteLength < 44) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  // Walk the chunks rather than assume the 44-byte header, in case the file came from elsewhere.
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset + 4, true)
    if (tag(offset) === 'data') {
      const length = Math.floor(Math.min(size, bytes.byteLength - offset - 8) / 2)
      const pcm = new Int16Array(length)
      for (let i = 0; i < length; i++) pcm[i] = view.getInt16(offset + 8 + i * 2, true)
      return pcm
    }
    offset += 8 + size + (size % 2)
  }
  return null
}

/** Kept recordings as files under the data folder. No Electron, so it can be tested directly. */
export class PendingAudioFiles implements PendingFiles {
  constructor(private readonly root: string) {}

  private resolve(path: string): string {
    // Paths come from the database; never let one point outside the folder.
    if (!PATH_PATTERN.test(path)) throw new Error('Invalid recording path')
    return join(this.root, path)
  }

  write(path: string, bytes: Uint8Array): void {
    const full = this.resolve(path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, bytes)
  }

  read(path: string): Uint8Array | null {
    try {
      return new Uint8Array(readFileSync(this.resolve(path)))
    } catch {
      return null
    }
  }

  remove(path: string): void {
    try {
      rmSync(this.resolve(path), { force: true })
    } catch {
      // Not ours, or already gone.
    }
  }

  list(): string[] {
    try {
      return readdirSync(join(this.root, PENDING_DIR))
        .map((name) => `${PENDING_DIR}/${name}`)
        .filter((path) => PATH_PATTERN.test(path))
    } catch {
      return []
    }
  }
}

/**
 * Notices the network coming back while recordings wait for a retry. Electron's main process has
 * no "online" event, so it polls `isOnline` (every 30 seconds), and only while there is
 * something pending.
 */
export class ConnectivityWatch {
  private timer: ReturnType<typeof setInterval> | null = null
  /** The last reading; `null` when nothing was pending at the last poll. */
  private online: boolean | null = null

  constructor(
    private readonly deps: {
      isOnline(): boolean
      /** Whether anything is waiting for a retry. */
      active(): boolean
      onOnline(): void
      intervalMs?: number
    },
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.poll(), this.deps.intervalMs ?? 30_000)
  }

  poll(): void {
    if (!this.deps.active()) {
      this.online = null
      return
    }
    const online = this.deps.isOnline()
    if (online && this.online === false) this.deps.onOnline()
    this.online = online
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
