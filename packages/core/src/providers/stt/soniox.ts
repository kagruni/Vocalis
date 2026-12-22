// Soniox speech-to-text (docs.soniox.com). Recordings go through the async REST API: upload the
// WAV, create a transcription, poll it, read the transcript, then delete both. Live transcription
// uses the real-time WebSocket: a JSON config first, then raw PCM in binary frames; each of our
// commits sends `{"type":"finalize"}`, and the final tokens up to the `<fin>` marker it produces
// are that turn's text.

import { SAMPLE_RATE } from '../../audio/wav'
import { REALTIME_TIMING, type RealtimeSocket, type RealtimeTiming } from '../../streaming/realtime'
import { TurnLedger, type FinalInfo, type Turn, type TurnSpan } from '../../streaming/turns'
import type {
  ErrorListener,
  FinalListener,
  PartialListener,
  StreamOpenOptions,
  StreamingTranscriber,
  TranscriptStream,
} from '../../streaming/types'
import { ProviderError, describeError } from '../errors'
import { anySignal, joinUrl, timeoutSignal, type HttpRequestInit } from '../http'
import { transcriptionKeywords } from '../transcriptionModels'
import { encodeMultipart, languageOrNull, pcm16Bytes, providerRequest, sleep, streamingTranscriber } from './shared'
import type { FileTranscriptionRequest, StreamingConfig, Transcription, TranscriptionProviderModule } from './types'

const SERVICE = 'Soniox'

/** The real-time endpoint lives on its own host, not under the REST base URL. */
export const SONIOX_SOCKET_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'

/** Models retired on this date are routed to v6 by Soniox, with no API changes. */
const V5_RETIREMENT = 'Moves to v6 on 15 Dec 2026'

export const soniox: TranscriptionProviderModule = {
  id: 'soniox',
  label: 'Soniox',
  baseUrl: 'https://api.soniox.com/v1',
  envKey: 'SONIOX_API_KEY',
  keyUrl: 'https://console.soniox.com',
  needsKey: true,
  // From docs.soniox.com/stt/models (December 2026). Prices from soniox.com/pricing.
  fileModels: [
    { id: 'stt-async-v6', label: 'Soniox v6', note: 'About $0.10 an hour', recommended: true },
    { id: 'stt-async-v5', label: 'Soniox v5', deprecated: V5_RETIREMENT },
  ],
  defaultModel: 'stt-async-v6',
  liveModels: [
    { id: 'stt-rt-v6', label: 'Soniox v6 real-time', note: 'About $0.12 an hour', recommended: true },
    { id: 'stt-rt-v5', label: 'Soniox v5 real-time', deprecated: V5_RETIREMENT },
  ],
  defaultLiveModel: 'stt-rt-v6',
  transcribeFile: transcribeSoniox,
  createStreaming: (config) => sonioxStreaming(config),
}

// Shared request settings

/** Context is capped at 8,000 tokens (about 10,000 characters); stay well inside it. */
const MAX_TERMS_CHARS = 6000
const MAX_CONTEXT_TEXT_CHARS = 2000

interface SonioxSettings {
  language_hints?: string[]
  language_hints_strict?: boolean
  enable_language_identification: true
  context?: { terms?: string[]; text?: string }
}

/**
 * Language and vocabulary, the same for files and live audio. A chosen language becomes a strict
 * hint (Soniox's advice when the language is known); vocabulary becomes `context.terms`, and a
 * free-text prompt `context.text`. Language identification costs nothing extra and tags each
 * token with the language heard.
 */
export function sonioxSettings(options: { language: string; vocabulary: string[]; prompt?: string }): SonioxSettings {
  const settings: SonioxSettings = { enable_language_identification: true }
  const language = languageOrNull(options.language)
  if (language) {
    settings.language_hints = [language]
    settings.language_hints_strict = true
  }
  const terms: string[] = []
  let chars = 0
  for (const term of transcriptionKeywords(options.vocabulary)) {
    if (chars + term.length > MAX_TERMS_CHARS) break
    terms.push(term)
    chars += term.length
  }
  const text = options.prompt?.trim().slice(0, MAX_CONTEXT_TEXT_CHARS)
  if (terms.length > 0 || text) settings.context = { ...(terms.length > 0 ? { terms } : {}), ...(text ? { text } : {}) }
  return settings
}

interface SonioxToken {
  text: string
  isFinal: boolean
  language: string | null
}

function readTokens(value: unknown): SonioxToken[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((raw) => {
    if (typeof raw !== 'object' || raw === null) return []
    const token = raw as { text?: unknown; is_final?: unknown; language?: unknown }
    if (typeof token.text !== 'string') return []
    return [{ text: token.text, isFinal: token.is_final === true, language: typeof token.language === 'string' && token.language ? token.language : null }]
  })
}

/** Counts characters heard per language, to name the one most of a text was in. */
class LanguageTally {
  private readonly counts = new Map<string, number>()

  add(token: SonioxToken): void {
    const weight = token.text.trim().length
    if (!token.language || weight === 0) return
    this.counts.set(token.language, (this.counts.get(token.language) ?? 0) + weight)
  }

  get top(): string | null {
    let best: string | null = null
    let bestCount = 0
    for (const [language, count] of this.counts) {
      if (count > bestCount) {
        best = language
        bestCount = count
      }
    }
    return best
  }

  clear(): void {
    this.counts.clear()
  }
}

/** `<fin>` ends a manual finalization; `<end>` marks an endpoint (only with endpoint detection, which we leave off). */
const FIN_TOKEN = '<fin>'
const END_TOKEN = '<end>'

// Recordings: the async API

/** The job should finish well inside this for dictation-length audio. */
const FILE_TIMEOUT_MS = 60_000
/** Long recordings (meetings) get this much extra time per second of audio. */
const FILE_TIMEOUT_PER_AUDIO_SECOND_MS = 250
const FIRST_POLL_MS = 250
const MAX_POLL_MS = 2000
const CLEANUP_TIMEOUT_MS = 15_000
const CLEANUP_RETRY_MS = 10_000

/**
 * Transcribes a recording with Soniox's async API. Soniox has no synchronous endpoint, so this
 * uploads the file, starts a job, polls it until it completes (within a time limit scaled to the
 * audio), reads the transcript and deletes the job and the file afterwards, without waiting.
 */
export async function transcribeSoniox(request: FileTranscriptionRequest): Promise<Transcription> {
  const audioSeconds = Math.max(0, request.wav.length - 44) / (SAMPLE_RATE * 2)
  const deadline = timeoutSignal(FILE_TIMEOUT_MS + Math.round(audioSeconds * FILE_TIMEOUT_PER_AUDIO_SECOND_MS))
  const signal = request.signal ? anySignal([request.signal, deadline]) : deadline
  const headers = authHeaders(request.apiKey)
  const call = async (path: string, init: Omit<HttpRequestInit, 'signal'>): Promise<Record<string, unknown>> => {
    const response = await providerRequest(
      { service: SERVICE, baseUrl: request.baseUrl, signal, ...(request.fetch ? { fetch: request.fetch } : {}) },
      joinUrl(request.baseUrl, path),
      init,
    )
    const body = await response.json()
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  }

  let fileId: string | null = null
  let transcriptionId: string | null = null
  let settled = false
  try {
    const { body, contentType } = encodeMultipart([], { data: request.wav })
    const file = await call('files', { method: 'POST', headers: { ...headers, 'Content-Type': contentType }, body })
    fileId = requireId(file, 'upload')

    let job = await call('transcriptions', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: request.model, file_id: fileId, ...sonioxSettings(request) }),
    })
    transcriptionId = requireId(job, 'transcription')

    let wait = FIRST_POLL_MS
    while (job.status !== 'completed') {
      if (job.status === 'error') {
        settled = true
        const reason = typeof job.error_message === 'string' && job.error_message.trim() ? `: ${job.error_message.trim()}` : ''
        throw new ProviderError(`${SERVICE} could not transcribe the recording${reason}`)
      }
      await sleep(wait, signal)
      wait = Math.min(MAX_POLL_MS, Math.round(wait * 1.5))
      job = await call(`transcriptions/${transcriptionId}`, { method: 'GET', headers })
    }
    settled = true

    const transcript = await call(`transcriptions/${transcriptionId}/transcript`, { method: 'GET', headers })
    const tally = new LanguageTally()
    for (const token of readTokens(transcript.tokens)) tally.add(token)
    return {
      text: typeof transcript.text === 'string' ? transcript.text.trim() : '',
      language: tally.top ?? languageOrNull(request.language),
    }
  } catch (error) {
    if (deadline.aborted && !request.signal?.aborted) throw new ProviderError(`${SERVICE} did not finish the transcription in time`)
    throw error
  } finally {
    cleanUp(request, headers, fileId, transcriptionId, settled)
  }
}

function requireId(body: Record<string, unknown>, what: string): string {
  if (typeof body.id === 'string' && body.id) return body.id
  throw new ProviderError(`${SERVICE} returned an unexpected ${what} response`)
}

function authHeaders(apiKey: string | null): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
}

/**
 * Deletes the uploaded file and the job, in the background; failures are ignored. A job still
 * running cannot be deleted, but deleting its file makes it fail, so for an abandoned job the
 * file goes first and the job is tried again a little later.
 */
function cleanUp(
  request: Pick<FileTranscriptionRequest, 'baseUrl' | 'fetch'>,
  headers: Record<string, string>,
  fileId: string | null,
  transcriptionId: string | null,
  settled: boolean,
): void {
  const remove = (path: string): Promise<boolean> =>
    providerRequest(
      { service: SERVICE, baseUrl: request.baseUrl, timeoutMs: CLEANUP_TIMEOUT_MS, ...(request.fetch ? { fetch: request.fetch } : {}) },
      joinUrl(request.baseUrl, path),
      { method: 'DELETE', headers },
    ).then(
      () => true,
      () => false,
    )
  const removeJob = (): Promise<boolean> => (transcriptionId ? remove(`transcriptions/${transcriptionId}`) : Promise.resolve(true))
  const removeFile = (): Promise<boolean> => (fileId ? remove(`files/${fileId}`) : Promise.resolve(true))
  if (settled) {
    void removeJob()
    void removeFile()
    return
  }
  void removeFile()
    .then(removeJob)
    .then((removed) => {
      if (!removed) setTimeout(() => void removeJob(), CLEANUP_RETRY_MS)
    })
}

// Live audio: the real-time WebSocket

/** Live transcription through Soniox's real-time socket. `timing` is for tests. */
export function sonioxStreaming(config: StreamingConfig, timing?: Partial<RealtimeTiming>): StreamingTranscriber {
  return streamingTranscriber((options) => new SonioxTranscriptStream(config, options, timing))
}

/** Shorter turns are left in the buffer to join the next one. */
const MIN_COMMIT_SAMPLES = Math.round(SAMPLE_RATE * 0.1)
/** Audio goes in binary frames of at most a second (32 KB), far below the 2 MB frame limit. */
const MAX_FRAME_SAMPLES = SAMPLE_RATE
/** The server ends a stream after 20 s without a message; keep it alive through silences. */
const KEEPALIVE_MS = 10_000
/** Refusals that would only be repeated on a new connection. */
const FATAL_STATUSES = new Set([400, 401, 402, 403, 404, 413])

type Timer = ReturnType<typeof setTimeout>
type ConnectionState = 'connecting' | 'ready' | 'down' | 'failed'
type Outgoing = { kind: 'audio'; pcm: Int16Array } | { kind: 'finalize' } | { kind: 'end' }

export class SonioxTranscriptStream implements TranscriptStream {
  readonly ready: Promise<void>
  private resolveReady: () => void = () => {}
  private rejectReady: (error: Error) => void = () => {}

  private readonly timing: RealtimeTiming
  private readonly ledger: TurnLedger
  private readonly partialListeners: PartialListener[] = []
  private readonly finalListeners: FinalListener[] = []
  private readonly errorListeners: ErrorListener[] = []

  private state: ConnectionState = 'connecting'
  private socket: RealtimeSocket | null = null
  private generation = 0
  /** Waits here until the socket is open and configured. */
  private outbox: Outgoing[] = []
  private reconnectsLeft = 1
  private connectTimer: Timer | undefined
  private reconnectTimer: Timer | undefined
  private healthyTimer: Timer | undefined
  private closeTimer: Timer | undefined
  private keepaliveTimer: Timer | undefined
  private lastSentAt = 0
  private readonly turnTimers = new Map<Turn, Timer>()
  private readonly fallbacks = new Map<Turn, AbortController>()
  private closing = false
  private ended = false
  private onSettled: (() => void) | null = null
  private readonly shownPartials = new Map<string, string>()

  /** Final text heard since the last `<fin>`: the oldest turn awaiting finalization's, so far. */
  private finalText = ''
  private readonly finalLanguages = new LanguageTally()
  /** The latest non-final text; each response replaces it. */
  private pendingText = ''
  /** `<fin>` markers seen on this connection, to name each finalization for the ledger. */
  private fins = 0

  constructor(
    private readonly config: StreamingConfig,
    private readonly options: StreamOpenOptions,
    timing?: Partial<RealtimeTiming>,
  ) {
    this.timing = { ...REALTIME_TIMING, ...timing }
    this.ledger = new TurnLedger(options.turnPrefix)
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    // Failure is also reported through `error`; an unobserved `ready` must not be an unhandled rejection.
    this.ready.catch(() => {})
    if (options.signal?.aborted) {
      this.cancel()
      return
    }
    options.signal?.addEventListener('abort', () => this.cancel(), { once: true })
    this.connect()
  }

  on(event: 'partial', listener: PartialListener): void
  on(event: 'final', listener: FinalListener): void
  on(event: 'error', listener: ErrorListener): void
  on(event: 'partial' | 'final' | 'error', listener: PartialListener | FinalListener | ErrorListener): void {
    if (event === 'partial') this.partialListeners.push(listener as PartialListener)
    else if (event === 'final') this.finalListeners.push(listener as FinalListener)
    else this.errorListeners.push(listener as ErrorListener)
  }

  append(pcm16k: Int16Array): void {
    if (this.ended || this.closing || pcm16k.length === 0) return
    this.ledger.append(pcm16k)
    if (this.state === 'ready') this.sendAudio(pcm16k)
    // While down, the open turn's audio is held in the ledger and replayed on reconnecting.
    else if (this.state === 'connecting') this.outbox.push({ kind: 'audio', pcm: pcm16k })
  }

  commit(span: TurnSpan): string | null {
    if (this.ended || this.closing) return null
    const open = this.ledger.current
    if (!open || open.samples < MIN_COMMIT_SAMPLES) return null
    const turn = this.ledger.commit(span) as Turn
    if (this.state === 'failed' || this.state === 'down') {
      this.lose(turn, 'Live transcription is unavailable')
      return turn.id
    }
    if (this.state === 'ready') this.sendJson({ type: 'finalize' })
    else this.outbox.push({ kind: 'finalize' })
    this.turnTimers.set(
      turn,
      setTimeout(() => this.lose(turn, 'The live transcript did not arrive in time'), this.timing.turnTimeoutMs),
    )
    return turn.id
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.closing = true
    clearTimeout(this.reconnectTimer)
    this.ledger.discardOpen()
    if (this.ledger.unresolved.length > 0) {
      // End of stream: the server finalizes what it has, sends the rest and says `finished`.
      if (this.state === 'ready') this.send('')
      else if (this.state === 'connecting') this.outbox.push({ kind: 'end' })
      await new Promise<void>((resolve) => {
        this.onSettled = resolve
        this.closeTimer = setTimeout(() => {
          for (const turn of this.ledger.unresolved) this.lose(turn, 'The live transcript did not arrive in time')
        }, this.timing.closeTimeoutMs)
      })
    }
    this.shutDown()
  }

  cancel(): void {
    if (this.ended) return
    this.shutDown()
    this.partialListeners.length = 0
    this.finalListeners.length = 0
    this.errorListeners.length = 0
  }

  // Connection

  private connect(): void {
    const generation = ++this.generation
    this.state = 'connecting'
    this.fins = 0
    this.finalText = ''
    this.pendingText = ''
    this.finalLanguages.clear()
    this.connectTimer = setTimeout(
      () => this.drop(generation, { message: `${SERVICE} did not respond` }),
      this.timing.connectTimeoutMs,
    )
    const current = (): boolean => generation === this.generation && !this.ended
    try {
      this.socket = this.config.connect(
        { url: SONIOX_SOCKET_URL, headers: authHeaders(this.config.apiKey) },
        {
          onOpen: () => {
            // A host may report the open before `connect` has returned the socket; wait a tick.
            void Promise.resolve().then(() => {
              if (current() && this.state === 'connecting') this.becomeReady()
            })
          },
          onMessage: (data) => {
            if (current()) this.handle(generation, data)
          },
          onClose: (code, reason) => {
            if (current()) this.drop(generation, { message: reason || `The connection closed (${code})` })
          },
          onError: (error) => {
            if (current()) this.drop(generation, error)
          },
        },
      )
    } catch (error) {
      this.drop(generation, { message: describeError(error) })
    }
  }

  /** The socket is open: configure the stream, then send what has waited. Soniox does not acknowledge the config. */
  private becomeReady(): void {
    this.sendJson({
      model: this.config.model,
      audio_format: 'pcm_s16le',
      sample_rate: SAMPLE_RATE,
      num_channels: 1,
      ...sonioxSettings(this.options),
    })
    if (this.state !== 'connecting') return // the send failed and dropped the connection
    this.state = 'ready'
    clearTimeout(this.connectTimer)
    this.resolveReady()
    this.healthyTimer = setTimeout(() => {
      this.reconnectsLeft = 1
    }, this.timing.healthyAfterMs)
    this.scheduleKeepalive()
    const queued = this.outbox
    this.outbox = []
    for (const item of queued) {
      if (item.kind === 'audio') this.sendAudio(item.pcm)
      else if (item.kind === 'finalize') this.sendJson({ type: 'finalize' })
      else this.send('')
    }
  }

  /** Sends a keepalive whenever nothing else has gone out for a while (only `setTimeout`: the iOS keyboard has little else). */
  private scheduleKeepalive(): void {
    this.keepaliveTimer = setTimeout(() => {
      if (this.state !== 'ready' || this.ended) return
      if (Date.now() - this.lastSentAt >= KEEPALIVE_MS) this.sendJson({ type: 'keepalive' })
      if (this.state === 'ready') this.scheduleKeepalive()
    }, KEEPALIVE_MS / 2)
  }

  private handle(generation: number, data: string): void {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(data)
      if (typeof parsed !== 'object' || parsed === null) return
      message = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (message.error_code !== undefined && message.error_code !== null) {
      const status = typeof message.error_code === 'number' ? message.error_code : Number(message.error_code)
      const text = typeof message.error_message === 'string' && message.error_message.trim() ? message.error_message.trim() : `error ${String(message.error_code)}`
      this.drop(generation, { message: text, ...(Number.isFinite(status) ? { status } : {}), fatal: FATAL_STATUSES.has(status) })
      return
    }

    const tokens = readTokens(message.tokens)
    let pending = ''
    for (const token of tokens) {
      if (token.text === FIN_TOKEN) this.finalized(generation)
      else if (token.text === END_TOKEN) continue
      else if (token.isFinal) {
        this.finalText += token.text
        this.finalLanguages.add(token)
      } else pending += token.text
    }
    // Non-final tokens are restated in full in every response.
    this.pendingText = pending
    this.showPartial()

    if (message.finished === true) this.drop(generation, { message: 'The stream ended' })
  }

  /** A `<fin>`: everything sent before the matching `finalize` is final, so the oldest waiting turn is complete. */
  private finalized(generation: number): void {
    const item = `fin-${generation}-${++this.fins}`
    const text = this.finalText
    const language = this.finalLanguages.top ?? languageOrNull(this.options.language)
    this.finalText = ''
    this.finalLanguages.clear()
    const turn = this.ledger.committed(item)
    if (!turn) return
    // Already settled by the fallback: this finalization only keeps later ones in step.
    if (turn.result) {
      this.settle(turn)
      return
    }
    const resolved = this.ledger.completed(item, text, language)
    if (resolved) this.settle(resolved)
  }

  /** The connection is gone. In-flight turns go to the fallback; the open turn is replayed on a new connection. */
  private drop(generation: number, error: { message: string; status?: number; fatal?: boolean }): void {
    if (generation !== this.generation || this.ended || this.state === 'failed' || this.state === 'down') return
    clearTimeout(this.connectTimer)
    clearTimeout(this.healthyTimer)
    clearTimeout(this.keepaliveTimer)
    const socket = this.socket
    this.socket = null
    try {
      socket?.close()
    } catch {
      // Already closed.
    }
    this.state = 'down'
    this.ledger.resetServerState()
    this.outbox = []
    this.finalText = ''
    this.pendingText = ''
    this.finalLanguages.clear()
    for (const turn of this.ledger.unresolved) this.lose(turn, `The live connection dropped: ${error.message}`)

    const refused = error.status !== undefined && FATAL_STATUSES.has(error.status)
    if (!error.fatal && !refused && !this.closing && this.reconnectsLeft > 0) {
      this.reconnectsLeft--
      this.reconnectTimer = setTimeout(() => {
        if (this.ended || this.closing) return
        this.connect()
        // Audio of the turn in progress is still ours; send it again on the new connection.
        this.outbox = (this.ledger.current?.audio ?? []).map((pcm) => ({ kind: 'audio', pcm }))
      }, this.timing.reconnectDelayMs)
      return
    }
    this.state = 'failed'
    const failure = new ProviderError(`Live transcription failed: ${error.message}`, error.status ?? null)
    this.rejectReady(failure)
    if (!this.closing) this.emitError(failure)
  }

  // Turns

  /** The stream will not deliver this turn: send its audio to the fallback, or give up on it. */
  private lose(turn: Turn, reason: string): void {
    if (turn.result || this.fallbacks.has(turn) || this.ended) return
    clearTimeout(this.turnTimers.get(turn))
    this.turnTimers.delete(turn)
    const fallback = this.options.fallback
    if (!fallback) {
      this.ledger.resolve(turn, '', { via: 'failed', language: null, error: reason })
      this.settle(turn)
      return
    }
    const controller = new AbortController()
    this.fallbacks.set(turn, controller)
    fallback(joinPcm(turn.audio, turn.samples), controller.signal).then(
      (heard) => {
        this.fallbacks.delete(turn)
        if (this.ledger.resolve(turn, heard.text, { via: 'file', language: heard.language })) this.settle(turn)
      },
      (error: unknown) => {
        this.fallbacks.delete(turn)
        if (controller.signal.aborted) return
        const message = describeError(error)
        if (this.ledger.resolve(turn, '', { via: 'failed', language: null, error: message })) {
          this.emitError(new ProviderError(`Some audio could not be transcribed: ${message}`))
          this.settle(turn)
        }
      },
    )
  }

  /** A turn has its final; release every final that is now in order. */
  private settle(turn: Turn): void {
    clearTimeout(this.turnTimers.get(turn))
    this.turnTimers.delete(turn)
    // The stream answered after all: the file model need not.
    this.fallbacks.get(turn)?.abort()
    this.fallbacks.delete(turn)
    for (const ready of this.ledger.takeFinals()) {
      const result = ready.result as { text: string; info: FinalInfo }
      const span = ready.span as TurnSpan
      this.shownPartials.delete(ready.id)
      for (const listener of [...this.finalListeners]) listener(ready.id, result.text, span, result.info)
    }
    if (this.onSettled && this.ledger.unresolved.length === 0) {
      const done = this.onSettled
      this.onSettled = null
      done()
    }
  }

  /**
   * Shows what has been heard of the oldest turn still waiting for its `<fin>` (or of the turn in
   * progress): its final text so far and the latest non-final text.
   */
  private showPartial(): void {
    const turn = this.ledger.uncommitted.find((waiting) => !waiting.result) ?? this.ledger.current
    if (!turn || turn.result) return
    const text = (this.finalText + this.pendingText).trim()
    if (!text || this.shownPartials.get(turn.id) === text) return
    this.shownPartials.set(turn.id, text)
    for (const listener of [...this.partialListeners]) listener(turn.id, text)
  }

  // Plumbing

  private sendAudio(pcm16k: Int16Array): void {
    for (let offset = 0; offset < pcm16k.length; offset += MAX_FRAME_SAMPLES) {
      this.send(pcm16Bytes(pcm16k.subarray(offset, offset + MAX_FRAME_SAMPLES)))
    }
  }

  private sendJson(message: Record<string, unknown>): void {
    this.send(JSON.stringify(message))
  }

  /** An empty string is Soniox's end-of-stream frame. */
  private send(data: string | Uint8Array): void {
    try {
      this.socket?.send(data)
      this.lastSentAt = Date.now()
    } catch (error) {
      this.drop(this.generation, { message: describeError(error) })
    }
  }

  private shutDown(): void {
    this.ended = true
    this.generation++
    for (const timer of [this.connectTimer, this.reconnectTimer, this.healthyTimer, this.closeTimer, ...this.turnTimers.values()]) {
      clearTimeout(timer)
    }
    clearTimeout(this.keepaliveTimer)
    this.turnTimers.clear()
    for (const controller of this.fallbacks.values()) controller.abort()
    this.fallbacks.clear()
    this.outbox = []
    try {
      this.socket?.close()
    } catch {
      // Already closed.
    }
    this.socket = null
    this.rejectReady(new ProviderError('Live transcription was closed'))
    const done = this.onSettled
    this.onSettled = null
    done?.()
  }

  private emitError(error: ProviderError): void {
    for (const listener of [...this.errorListeners]) listener(error)
  }
}

function joinPcm(parts: Int16Array[], samples: number): Int16Array {
  const out = new Int16Array(samples)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
