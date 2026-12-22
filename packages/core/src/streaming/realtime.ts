// A client for OpenAI's realtime transcription socket. The socket itself comes from the host
// (the `ws` package on desktop, React Native's WebSocket on mobile), so this file stays pure.

import { Upsampler16kTo24k } from '../audio/resample'
import { SAMPLE_RATE } from '../audio/wav'
import { ProviderError, describeError } from '../providers/errors'
import type { StreamingDelay } from '../types'
import { appendEvent, commitEvent, parseServerEvent, realtimeUrl, sessionUpdateEvent, type RealtimeServerEvent } from './protocol'
import { TurnLedger, type FinalInfo, type Turn, type TurnSpan } from './turns'
import type {
  ErrorListener,
  FinalListener,
  PartialListener,
  StreamOpenOptions,
  StreamingTranscriber,
  TranscriptStream,
} from './types'

export interface RealtimeSocketHandlers {
  onOpen(): void
  /** A text frame. Binary frames from the server are dropped by the host. */
  onMessage(data: string): void
  onClose(code: number, reason: string): void
  /** A connection-level failure. `status` is the HTTP status when the upgrade was refused. */
  onError(error: { message: string; status?: number }): void
}

export interface RealtimeSocket {
  /** A string goes as a text frame, bytes (raw PCM, say) as a binary frame. */
  send(data: string | Uint8Array): void
  close(): void
}

export interface RealtimeConnectRequest {
  url: string
  /** Sent with the upgrade request. Leave out for services that take the key in the URL or a first message. */
  headers?: Record<string, string>
  /** `Sec-WebSocket-Protocol` values, for services that want them. */
  protocols?: string[]
}

/** Opens a WebSocket (with custom headers, when given) and reports what happens to it. */
export type RealtimeConnect = (request: RealtimeConnectRequest, handlers: RealtimeSocketHandlers) => RealtimeSocket

export interface RealtimeTiming {
  /** From connecting to the session being configured. */
  connectTimeoutMs: number
  /** From a commit to its final; past this the turn's audio goes to the fallback. */
  turnTimeoutMs: number
  /** How long `close()` waits for outstanding finals before handing them to the fallback. */
  closeTimeoutMs: number
  /** Wait before the one reconnect. */
  reconnectDelayMs: number
  /** A connection that has been up this long earns another reconnect, for long meetings. */
  healthyAfterMs: number
}

export const REALTIME_TIMING: RealtimeTiming = {
  connectTimeoutMs: 8000,
  turnTimeoutMs: 15_000,
  closeTimeoutMs: 10_000,
  reconnectDelayMs: 500,
  healthyAfterMs: 60_000,
}

export interface RealtimeConfig {
  /** The REST base URL (`https://api.openai.com/v1`); the socket URL is derived from it. */
  baseUrl: string
  apiKey: string | null
  model: string
  delay?: StreamingDelay
  connect: RealtimeConnect
  timing?: Partial<RealtimeTiming>
}

/**
 * The service refuses a commit of less than 100 ms of audio, counted at 24 kHz (2400 samples).
 * The upsampler holds back the last sample of what it has been given until the next arrives, so
 * 100 ms at 16 kHz can reach the service as 2399 samples. 101 ms always makes at least 2400.
 */
const MIN_COMMIT_SAMPLES = Math.round(SAMPLE_RATE * 0.101)
/** Audio is sent in pieces of at most a second, well under the per-event size limit. */
const MAX_APPEND_SAMPLES = SAMPLE_RATE

export class RealtimeTranscriber implements StreamingTranscriber {
  constructor(private readonly config: RealtimeConfig) {}

  /** Starts a stream straight away; it connects in the background and buffers audio meanwhile. */
  start(options: StreamOpenOptions): RealtimeTranscriptStream {
    return new RealtimeTranscriptStream(this.config, options)
  }

  open(options: StreamOpenOptions): Promise<TranscriptStream> {
    return Promise.resolve(this.start(options))
  }
}

type Timer = ReturnType<typeof setTimeout>
type ConnectionState = 'connecting' | 'configuring' | 'ready' | 'down' | 'failed'
type Outgoing = { kind: 'audio'; pcm: Int16Array } | { kind: 'commit'; eventId: string }

export class RealtimeTranscriptStream implements TranscriptStream {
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
  private upsampler = new Upsampler16kTo24k()
  /** Waits here until the session is configured. */
  private outbox: Outgoing[] = []
  private reconnectsLeft = 1
  private connectTimer: Timer | undefined
  private reconnectTimer: Timer | undefined
  private healthyTimer: Timer | undefined
  private closeTimer: Timer | undefined
  private readonly turnTimers = new Map<Turn, Timer>()
  private readonly fallbacks = new Map<Turn, AbortController>()
  private closing = false
  private ended = false
  private onSettled: (() => void) | null = null
  /** The partial text last reported per turn, so a repeat is not reported again. */
  private readonly shownPartials = new Map<string, string>()

  constructor(
    private readonly config: RealtimeConfig,
    private readonly options: StreamOpenOptions,
  ) {
    this.timing = { ...REALTIME_TIMING, ...config.timing }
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
    else if (this.state === 'connecting' || this.state === 'configuring') this.outbox.push({ kind: 'audio', pcm: pcm16k })
  }

  commit(span: TurnSpan): string | null {
    if (this.ended || this.closing) return null
    const open = this.ledger.current
    // Too little to commit; it stays in the buffer and joins the next turn.
    if (!open || open.samples < MIN_COMMIT_SAMPLES) return null
    const turn = this.ledger.commit(span) as Turn
    if (this.state === 'failed' || this.state === 'down') {
      this.lose(turn, 'Live transcription is unavailable')
      return turn.id
    }
    const eventId = turn.commitEventId as string
    if (this.state === 'ready') this.send(commitEvent(eventId))
    else this.outbox.push({ kind: 'commit', eventId })
    this.turnTimers.set(
      turn,
      setTimeout(() => this.lose(turn, 'The live transcript did not arrive in time'), this.timing.turnTimeoutMs),
    )
    return turn.id
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.closing = true
    // A reconnect still waiting would only open a socket to close it again.
    clearTimeout(this.reconnectTimer)
    this.ledger.discardOpen()
    if (this.ledger.unresolved.length > 0) {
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
    this.upsampler = new Upsampler16kTo24k()
    this.connectTimer = setTimeout(
      () => this.drop(generation, { message: 'The live transcription service did not respond' }),
      this.timing.connectTimeoutMs,
    )
    const current = (): boolean => generation === this.generation && !this.ended
    try {
      this.socket = this.config.connect(
        {
          url: realtimeUrl(this.config.baseUrl),
          headers: this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
        },
        {
          onOpen: () => {},
          onMessage: (data) => {
            if (current()) this.handle(generation, parseServerEvent(data))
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

  private handle(generation: number, event: RealtimeServerEvent | null): void {
    if (!event) return
    switch (event.type) {
      case 'session.created':
        if (this.state === 'connecting') {
          this.state = 'configuring'
          this.send(
            JSON.stringify(
              sessionUpdateEvent({
                model: this.config.model,
                language: this.options.language,
                vocabulary: this.options.vocabulary,
                ...(this.options.prompt ? { prompt: this.options.prompt } : {}),
                ...(this.config.delay ? { delay: this.config.delay } : {}),
              }),
            ),
          )
        }
        return
      case 'session.updated':
        if (this.state === 'configuring') this.becomeReady()
        return
      case 'committed': {
        const turn = this.ledger.committed(event.itemId)
        if (!turn) return
        if (turn.result) {
          this.settle(turn)
          return
        }
        const failure = this.ledger.takeEarlyFailure(turn)
        if (failure) {
          this.lose(turn, failure)
          return
        }
        const text = this.ledger.partialText(turn)
        if (text) this.emitPartial(turn.id, text)
        return
      }
      case 'delta': {
        const update = this.ledger.delta(event.itemId, event.contentIndex, event.delta)
        if (update) this.emitPartial(update.turn.id, update.text)
        return
      }
      case 'completed': {
        const turn = this.ledger.completed(event.itemId, event.transcript, event.language)
        if (turn) this.settle(turn)
        return
      }
      case 'failed': {
        const turn = this.ledger.failed(event.itemId, event.message)
        if (turn) this.lose(turn, event.message)
        return
      }
      case 'error':
        if (this.state !== 'ready') {
          // Refused during setup (a bad model or setting); trying again would be refused too.
          this.drop(generation, { message: event.message, fatal: true })
          return
        }
        this.emitError(new ProviderError(`Live transcription: ${event.message}`))
        {
          // Only a refused commit costs a turn, and only the one it names. Any other error (a bad
          // append, a rate limit) leaves the turns as they are; a turn whose final never comes
          // goes to the fallback when its timer runs out.
          const turn = event.eventId
            ? this.ledger.rejectCommit(event.eventId)
            : event.code?.startsWith('input_audio_buffer_commit')
              ? this.ledger.rejectOldestCommit()
              : null
          if (turn) this.lose(turn, event.message)
        }
        return
      case 'other':
        return
    }
  }

  private becomeReady(): void {
    this.state = 'ready'
    clearTimeout(this.connectTimer)
    this.resolveReady()
    this.healthyTimer = setTimeout(() => {
      this.reconnectsLeft = 1
    }, this.timing.healthyAfterMs)
    const queued = this.outbox
    this.outbox = []
    for (const item of queued) {
      if (item.kind === 'audio') this.sendAudio(item.pcm)
      else this.send(commitEvent(item.eventId))
    }
  }

  /** The connection is gone. In-flight turns go to the fallback; the open turn is replayed on a new connection. */
  private drop(generation: number, error: { message: string; status?: number; fatal?: boolean }): void {
    if (generation !== this.generation || this.ended || this.state === 'failed' || this.state === 'down') return
    clearTimeout(this.connectTimer)
    clearTimeout(this.healthyTimer)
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
    for (const turn of this.ledger.unresolved) this.lose(turn, `The live connection dropped: ${error.message}`)

    const refused = error.status === 401 || error.status === 403 || error.status === 404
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

  // Plumbing

  private sendAudio(pcm16k: Int16Array): void {
    for (let offset = 0; offset < pcm16k.length; offset += MAX_APPEND_SAMPLES) {
      const upsampled = this.upsampler.push(pcm16k.subarray(offset, offset + MAX_APPEND_SAMPLES))
      if (upsampled.length > 0) this.send(appendEvent(upsampled))
    }
  }

  private send(data: string): void {
    try {
      this.socket?.send(data)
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

  private emitPartial(turnId: string, text: string): void {
    if (this.shownPartials.get(turnId) === text) return
    this.shownPartials.set(turnId, text)
    for (const listener of [...this.partialListeners]) listener(turnId, text)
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
