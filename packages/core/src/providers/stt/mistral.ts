// Mistral (Voxtral) speech-to-text: `POST /v1/audio/transcriptions` for recordings, the realtime
// transcription socket for live text.
//
// Docs: https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-files
//       https://docs.mistral.ai/studio/audio/speech-to-text/bias-context-and-vocabulary
//       https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-in-realtime
//       https://docs.mistral.ai/studio/audio/migrate-from-voxtral-2 (model ids and aliases)
//
// The realtime socket has no documented way to end one turn and keep going: a session takes
// audio (`input_audio.append`), is ended (`input_audio.end`) and answers with the whole transcript
// (`transcription.done`). Deltas carry no item id or timestamp. So each of our turns gets its own
// session: the turn's audio goes to one socket, `commit` ends it, and its `transcription.done` is
// the turn's final. The next turn's session is opened at once, so it is usually ready before the
// speaker carries on.

import { pcm16ToBase64 } from '../../audio/resample'
import { SAMPLE_RATE } from '../../audio/wav'
import type { RealtimeSocket } from '../../streaming/realtime'
import { TurnLedger, type FinalInfo, type Turn, type TurnSpan } from '../../streaming/turns'
import type { ErrorListener, FinalListener, PartialListener, StreamOpenOptions, TranscriptStream } from '../../streaming/types'
import { ProviderError, describeError } from '../errors'
import { joinUrl } from '../http'
import { encodeMultipart, languageOrNull, providerRequest, socketUrl, streamingTranscriber } from './shared'
import type { FileTranscriptionRequest, StreamingConfig, Transcription, TranscriptionProviderModule } from './types'

const SERVICE = 'Mistral'
/** Voxtral 2 (26.02): deprecated 31 Oct 2026, retired 30 Apr 2027 (docs.mistral.ai models page). */
const SHUTDOWN = 'Shuts down 30 Apr 2027'
/** A long meeting recording takes a while to upload and transcribe. */
const FILE_TIMEOUT_MS = 180_000
/** Voxtral 2 took at most 100 context-bias entries; Voxtral 3 has no count limit, only the context window. */
const LEGACY_MAX_BIAS_TERMS = 100

export const mistral: TranscriptionProviderModule = {
  id: 'mistral',
  label: 'Mistral',
  baseUrl: 'https://api.mistral.ai/v1',
  envKey: 'MISTRAL_API_KEY',
  keyUrl: 'https://console.mistral.ai/api-keys',
  needsKey: true,
  fileModels: [
    { id: 'voxtral-mini-transcribe-3-0', label: 'Voxtral Mini Transcribe 3', note: 'Fast, cheapest', recommended: true },
    { id: 'voxtral-small-transcribe-3-0', label: 'Voxtral Small Transcribe 3', note: 'Most accurate' },
    { id: 'voxtral-small-transcribe-latest', label: 'Voxtral Small Transcribe (latest alias)', note: 'Tracks the current release' },
    { id: 'voxtral-mini-transcribe-3', label: 'Voxtral Mini Transcribe 3 (alias)', note: 'Provider alias' },
    { id: 'voxtral-mini-2602', label: 'Voxtral Mini Transcribe 2', deprecated: SHUTDOWN },
  ],
  defaultModel: 'voxtral-mini-transcribe-3-0',
  liveModels: [
    { id: 'voxtral-mini-transcribe-realtime-3-0', label: 'Voxtral Mini Transcribe Realtime 3', recommended: true },
    { id: 'voxtral-mini-transcribe-realtime-3', label: 'Voxtral Mini Transcribe Realtime 3 (alias)', note: 'Provider alias' },
    { id: 'voxtral-mini-transcribe-realtime-2602', label: 'Voxtral Mini Transcribe Realtime 2', deprecated: SHUTDOWN },
  ],
  defaultLiveModel: 'voxtral-mini-transcribe-realtime-3-0',
  transcribeFile,
  createStreaming: (config) => streamingTranscriber((options) => new MistralTranscriptStream(config, options)),
}

// Shared by both paths

/**
 * Voxtral 2 and older (`voxtral-mini-2602`, `voxtral-mini-transcribe-realtime-2602`, and the
 * `-latest` aliases that still point at them). They predate fields such as `return_language`.
 */
export function isLegacyMistralModel(model: string): boolean {
  const id = model.trim().toLowerCase()
  return /-(?:2507|2602)$/.test(id) || /^voxtral-mini-(?:realtime-)?latest$/.test(id)
}

/** The service takes a two-letter ISO 639-1 code; anything else (a region suffix aside) means auto-detect. */
export function mistralLanguage(language: string): string | null {
  const code = languageOrNull(language)?.toLowerCase().split(/[-_]/)[0] ?? ''
  return /^[a-z]{2}$/.test(code) ? code : null
}

/**
 * Vocabulary as `context_bias` entries: one term or phrase each, trimmed, on one line, without
 * repeats. Voxtral 3 also takes free-form context, so a description of the recording can go in.
 */
export function contextBias(vocabulary: string[], model: string, prompt?: string): string[] {
  const legacy = isLegacyMistralModel(model)
  const seen = new Set<string>()
  const terms: string[] = []
  const entries = legacy || !prompt ? vocabulary : [...vocabulary, prompt]
  for (const entry of entries) {
    const term = entry.replace(/\s+/g, ' ').trim()
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    seen.add(key)
    terms.push(term)
  }
  return legacy ? terms.slice(0, LEGACY_MAX_BIAS_TERMS) : terms
}

// Recordings

/** Sends a recording to `/audio/transcriptions` (multipart, `context_bias` repeated per entry). */
async function transcribeFile(request: FileTranscriptionRequest): Promise<Transcription> {
  const model = request.model.trim()
  const language = mistralLanguage(request.language)
  const fields: [string, string][] = [['model', model]]
  if (language) fields.push(['language', language])
  // Without it the response's `language` is always null.
  else if (!isLegacyMistralModel(model)) fields.push(['return_language', 'true'])
  for (const term of contextBias(request.vocabulary, model)) fields.push(['context_bias', term])
  const { body, contentType } = encodeMultipart(fields, { data: request.wav })
  const response = await providerRequest(
    { service: SERVICE, baseUrl: request.baseUrl, signal: request.signal, fetch: request.fetch, timeoutMs: FILE_TIMEOUT_MS },
    joinUrl(request.baseUrl, 'audio/transcriptions'),
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        ...(request.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
      },
      body,
    },
  )
  return parseMistralTranscription(await response.json(), language)
}

/** Reads a transcription response (`{ text, language, segments, usage, … }`). `language` is null when it was pinned. */
export function parseMistralTranscription(body: unknown, pinned: string | null = null): Transcription {
  const result = (typeof body === 'object' && body !== null ? body : {}) as { text?: unknown; language?: unknown }
  const detected = typeof result.language === 'string' && result.language.trim() ? result.language.trim() : null
  return {
    text: typeof result.text === 'string' ? result.text.trim() : '',
    language: detected ?? pinned,
  }
}

// Live transcription

export interface MistralStreamingTiming {
  /** From opening a socket to its session being configured. */
  connectTimeoutMs: number
  /** From ending a turn's session to its `transcription.done`, on top of any backlog sent in a burst. */
  turnTimeoutMs: number
  /** How long `close()` waits for outstanding finals before handing them to the fallback. */
  closeTimeoutMs: number
  /** Wait before opening a replacement session for the turn in progress. */
  retryDelayMs: number
}

export const MISTRAL_STREAMING_TIMING: MistralStreamingTiming = {
  connectTimeoutMs: 8000,
  turnTimeoutMs: 15_000,
  closeTimeoutMs: 10_000,
  retryDelayMs: 500,
}

/** Sessions that fail in a row (none finishing in between) before live transcription gives up. */
const MAX_FAILURES_IN_A_ROW = 3
/** A turn shorter than this stays in the buffer and joins the next one. */
const MIN_COMMIT_SAMPLES = Math.round(SAMPLE_RATE * 0.1)
/** Audio goes in pieces of at most half a second (the docs send 100 ms chunks). */
const MAX_APPEND_SAMPLES = SAMPLE_RATE / 2
const END_EVENT = JSON.stringify({ type: 'input_audio.end' })

/** `https://api.mistral.ai/v1` → `wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=…`. */
export function mistralRealtimeUrl(baseUrl: string, model: string): string {
  return `${socketUrl(baseUrl, 'audio/transcriptions/realtime')}?model=${encodeURIComponent(model.trim())}`
}

/** The one `session.update`, sent before any audio (settings lock once audio starts). */
export function mistralSessionUpdate(options: { model: string; language: string; vocabulary: string[]; prompt?: string }): string {
  const session: Record<string, unknown> = { audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE } }
  if (!isLegacyMistralModel(options.model)) {
    const language = mistralLanguage(options.language)
    if (language) session.language = language
    const bias = contextBias(options.vocabulary, options.model, options.prompt)
    if (bias.length > 0) session.context_bias = bias
  }
  return JSON.stringify({ type: 'session.update', session })
}

type MistralServerEvent =
  | { type: 'session.created' }
  | { type: 'session.updated' }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string | null; language: string | null }
  | { type: 'error'; message: string }
  | { type: 'other' }

export function parseMistralEvent(data: string): MistralServerEvent | null {
  let event: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(data)
    if (typeof parsed !== 'object' || parsed === null) return null
    event = parsed as Record<string, unknown>
  } catch {
    return null
  }
  switch (event.type) {
    case 'session.created':
      return { type: 'session.created' }
    case 'session.updated':
      return { type: 'session.updated' }
    case 'transcription.text.delta':
      return { type: 'delta', text: typeof event.text === 'string' ? event.text : '' }
    case 'transcription.done':
      return {
        type: 'done',
        text: typeof event.text === 'string' ? event.text : null,
        language: typeof event.language === 'string' && event.language.trim() ? event.language.trim() : null,
      }
    case 'error':
      return { type: 'error', message: errorMessage(event) }
    default:
      return { type: 'other' }
  }
}

/** `{ error: { message, code } }`, where `message` may itself be an object (`{ detail }`). */
function errorMessage(event: Record<string, unknown>): string {
  const error = event.error
  const nested = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : error
  for (const candidate of [nested, event.message]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
    if (typeof candidate === 'object' && candidate !== null) {
      const detail = (candidate as { detail?: unknown }).detail
      if (typeof detail === 'string' && detail.trim()) return detail.trim()
      try {
        return JSON.stringify(candidate)
      } catch {
        // Fall through to the generic message.
      }
    }
  }
  return 'The service reported an error'
}

type Timer = ReturnType<typeof setTimeout>

/** One socket, carrying one turn's audio. */
interface Session {
  socket: RealtimeSocket | null
  state: 'connecting' | 'ready' | 'ending' | 'done'
  /** The turn whose audio it carries; set when audio arrives. */
  turn: Turn | null
  /** Its turn was committed: `input_audio.end` is sent (or will be, once ready). */
  committed: boolean
  /** Audio waiting for the session to be configured. */
  outbox: Int16Array[]
  sentAudio: boolean
  /** Audio sent in one go when the session became ready, which the service has yet to catch up on. */
  backlogSamples: number
  /** The deltas so far (final as sent; never revised). */
  text: string
  connectTimer: Timer | undefined
  turnTimer: Timer | undefined
}

export class MistralTranscriptStream implements TranscriptStream {
  readonly ready: Promise<void>
  private resolveReady: () => void = () => {}
  private rejectReady: (error: Error) => void = () => {}

  private readonly timing: MistralStreamingTiming
  private readonly legacy: boolean
  private readonly ledger: TurnLedger
  private readonly partialListeners: PartialListener[] = []
  private readonly finalListeners: FinalListener[] = []
  private readonly errorListeners: ErrorListener[] = []

  /** The session taking audio for the turn in progress (or waiting for the next one). */
  private current: Session | null = null
  private readonly sessions = new Set<Session>()
  private failed = false
  /** Some session has been configured: the settings and key are good. */
  private everReady = false
  private failuresInARow = 0
  private retryTimer: Timer | undefined
  private closeTimer: Timer | undefined
  private readonly fallbacks = new Map<Turn, AbortController>()
  private closing = false
  private ended = false
  private onSettled: (() => void) | null = null
  /** The partial text last reported per turn, so a repeat is not reported again. */
  private readonly shownPartials = new Map<string, string>()

  constructor(
    private readonly config: StreamingConfig,
    private readonly options: StreamOpenOptions,
    timing: Partial<MistralStreamingTiming> = {},
  ) {
    this.timing = { ...MISTRAL_STREAMING_TIMING, ...timing }
    this.legacy = isLegacyMistralModel(config.model)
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
    this.openSession([])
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
    const turn = this.ledger.append(pcm16k)
    // Gave up, or a replacement session is on its way (it replays the turn from the ledger).
    if (this.failed || this.retryTimer !== undefined) return
    const session = this.current ?? this.openSession([])
    session.turn ??= turn
    if (session.state === 'ready') this.sendAudio(session, pcm16k)
    else session.outbox.push(pcm16k)
  }

  commit(span: TurnSpan): string | null {
    if (this.ended || this.closing) return null
    const open = this.ledger.current
    // Too little to commit; it stays in the buffer and joins the next turn.
    if (!open || open.samples < MIN_COMMIT_SAMPLES) return null
    const turn = this.ledger.commit(span) as Turn
    // The ledger waits for a server item per commit; sessions have none, so do not let it queue up.
    this.ledger.rejectCommit(turn.commitEventId as string)
    const session = this.current
    if (!this.failed && session && (session.turn === turn || session.turn === null)) {
      session.turn = turn
      session.committed = true
      this.current = null
      if (session.state === 'ready') this.sendEnd(session)
      // Otherwise `input_audio.end` follows the queued audio once the session is configured.
    } else {
      this.lose(turn, 'Live transcription is unavailable')
    }
    // Have the next turn's session ready before the speaker carries on.
    if (!this.failed && !this.current && this.retryTimer === undefined) this.openSession([])
    return turn.id
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.closing = true
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.ledger.discardOpen()
    // The session for the turn in progress (or the next) has nothing more to do.
    if (this.current) this.endSession(this.current)
    this.current = null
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

  // Sessions

  /** Opens a session for the turn in progress (or the next), replaying `replay` once it is configured. */
  private openSession(replay: Int16Array[]): Session {
    const session: Session = {
      socket: null,
      state: 'connecting',
      turn: this.ledger.current,
      committed: false,
      outbox: [...replay],
      sentAudio: false,
      backlogSamples: 0,
      text: '',
      connectTimer: undefined,
      turnTimer: undefined,
    }
    this.sessions.add(session)
    this.current = session
    session.connectTimer = setTimeout(
      () => this.fail(session, { message: 'The live transcription service did not respond' }),
      this.timing.connectTimeoutMs,
    )
    const live = (): boolean => session.state !== 'done' && !this.ended
    try {
      session.socket = this.config.connect(
        {
          url: mistralRealtimeUrl(this.config.baseUrl, this.config.model),
          headers: this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
        },
        {
          onOpen: () => {},
          onMessage: (data) => {
            if (live()) this.handle(session, parseMistralEvent(data))
          },
          onClose: (code, reason) => {
            if (live()) this.fail(session, { message: reason || `The connection closed (${code})` })
          },
          onError: (error) => {
            if (live()) this.fail(session, error)
          },
        },
      )
    } catch (error) {
      this.fail(session, { message: describeError(error) })
    }
    return session
  }

  private handle(session: Session, event: MistralServerEvent | null): void {
    if (!event) return
    switch (event.type) {
      case 'session.created':
        if (session.state !== 'connecting') return
        this.send(
          session,
          mistralSessionUpdate({
            model: this.config.model,
            language: this.options.language,
            vocabulary: this.options.vocabulary,
            ...(this.options.prompt ? { prompt: this.options.prompt } : {}),
          }),
        )
        // Voxtral 3 echoes the settings in `session.updated`; for Voxtral 2 the update is enough,
        // as the socket handles messages in order.
        if (this.legacy) this.becomeReady(session)
        return
      case 'session.updated':
        if (session.state === 'connecting') this.becomeReady(session)
        return
      case 'delta': {
        session.text += event.text
        const turn = session.turn
        const text = session.text.trim()
        if (turn && !turn.result && text) this.emitPartial(turn.id, text)
        return
      }
      case 'done': {
        const turn = session.turn
        if (!session.committed || !turn) {
          // The service ended a session we had not ended: treat it as a dropped connection.
          this.fail(session, { message: 'The service ended the session' })
          return
        }
        this.endSession(session)
        this.failuresInARow = 0
        const language = event.language ?? mistralLanguage(this.options.language)
        if (this.ledger.resolve(turn, event.text ?? session.text, { via: 'stream', language })) this.settle(turn)
        return
      }
      case 'error':
        // Refused during setup before any session got going (a bad model or setting): another
        // session would be refused too. Later, a refusal costs only this session's turn, which
        // goes to the fallback; `error` is only reported if live transcription gives up.
        this.fail(session, { message: event.message, fatal: session.state === 'connecting' && !this.everReady })
        return
      case 'other':
        return
    }
  }

  private becomeReady(session: Session): void {
    session.state = 'ready'
    clearTimeout(session.connectTimer)
    session.connectTimer = undefined
    this.everReady = true
    this.resolveReady()
    const queued = session.outbox
    session.outbox = []
    for (const pcm of queued) {
      session.backlogSamples += pcm.length
      this.sendAudio(session, pcm)
    }
    if (session.committed && session.state === 'ready') this.sendEnd(session)
  }

  private sendEnd(session: Session): void {
    this.send(session, END_EVENT)
    if (session.state !== 'ready') return
    session.state = 'ending'
    const backlogMs = (session.backlogSamples / SAMPLE_RATE) * 1000
    session.turnTimer = setTimeout(
      () => this.fail(session, { message: 'The live transcript did not arrive in time' }),
      this.timing.turnTimeoutMs + backlogMs,
    )
  }

  /**
   * A session is gone before its transcript. Its committed turn goes to the fallback; the turn in
   * progress is replayed on a new session. Too many failures in a row, or a refused key, and live
   * transcription gives up: later turns go to the fallback as they are committed.
   */
  private fail(session: Session, error: { message: string; status?: number; fatal?: boolean }): void {
    if (session.state === 'done' || this.ended) return
    const wasCurrent = this.current === session
    const idle = session.state === 'ready' && !session.sentAudio && !session.committed
    this.endSession(session)
    if (wasCurrent) this.current = null
    if (session.committed && session.turn) this.lose(session.turn, `The live connection dropped: ${error.message}`)
    if (this.failed || this.closing) return
    // A spare that was never used expired; open another when audio comes.
    if (idle && !error.fatal) return

    this.failuresInARow++
    const refused = error.status === 401 || error.status === 403 || error.status === 404
    if (error.fatal || refused || this.failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      this.giveUp(new ProviderError(`Live transcription failed: ${error.message}`, error.status ?? null))
      return
    }
    if (!wasCurrent || this.current) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (this.ended || this.closing || this.failed || this.current) return
      // Audio of the turn in progress is still ours; send it again on the new session.
      this.openSession(this.ledger.current ? [...this.ledger.current.audio] : [])
    }, this.timing.retryDelayMs)
  }

  private giveUp(failure: ProviderError): void {
    this.failed = true
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    if (this.current) this.endSession(this.current)
    this.current = null
    this.rejectReady(failure)
    this.emitError(failure)
  }

  /** Closes a session's socket and forgets it; anything it says afterwards is ignored. */
  private endSession(session: Session): void {
    session.state = 'done'
    clearTimeout(session.connectTimer)
    clearTimeout(session.turnTimer)
    session.outbox = []
    this.sessions.delete(session)
    const socket = session.socket
    session.socket = null
    try {
      socket?.close()
    } catch {
      // Already closed.
    }
  }

  // Turns

  /** The stream will not deliver this turn: send its audio to the fallback, or give up on it. */
  private lose(turn: Turn, reason: string): void {
    if (turn.result || this.fallbacks.has(turn) || this.ended) return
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

  private sendAudio(session: Session, pcm16k: Int16Array): void {
    for (let offset = 0; offset < pcm16k.length && session.state === 'ready'; offset += MAX_APPEND_SAMPLES) {
      const audio = pcm16ToBase64(pcm16k.subarray(offset, offset + MAX_APPEND_SAMPLES))
      this.send(session, JSON.stringify({ type: 'input_audio.append', audio }))
      session.sentAudio = true
    }
  }

  private send(session: Session, data: string): void {
    try {
      session.socket?.send(data)
    } catch (error) {
      this.fail(session, { message: describeError(error) })
    }
  }

  private shutDown(): void {
    this.ended = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.closeTimer)
    this.retryTimer = undefined
    for (const session of [...this.sessions]) this.endSession(session)
    this.current = null
    for (const controller of this.fallbacks.values()) controller.abort()
    this.fallbacks.clear()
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
