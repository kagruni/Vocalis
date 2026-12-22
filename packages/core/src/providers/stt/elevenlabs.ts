// ElevenLabs Scribe: `POST /v1/speech-to-text` for recordings, the realtime socket
// (`/v1/speech-to-text/realtime`) for live transcription.
//
// Docs: https://elevenlabs.io/docs/api-reference/speech-to-text/convert
//       https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
//       https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies
//
// Live transcription uses the manual commit strategy, so the service's segments end where our
// turns do. One commit message gets one `committed_transcript` back, in order. The service also
// commits by itself after about 36 s of audio without a commit, and a dictation turn may run longer
// than that. So a long turn is cut here first, at a quiet moment after 24 s (or at 32 s if there
// is none), and the turn's final text joins its pieces.

import { PAUSE_LEVEL, rms } from '../../audio/chunker'
import { pcm16ToBase64 } from '../../audio/resample'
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
import { joinUrl } from '../http'
import { encodeMultipart, languageOrNull, providerRequest, socketUrl, streamingTranscriber } from './shared'
import type { FileTranscriptionRequest, StreamingConfig, Transcription, TranscriptionProviderModule } from './types'

const SERVICE = 'ElevenLabs'

export const elevenlabs: TranscriptionProviderModule = {
  id: 'elevenlabs',
  label: 'ElevenLabs',
  baseUrl: 'https://api.elevenlabs.io/v1',
  envKey: 'ELEVENLABS_API_KEY',
  keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
  needsKey: true,
  fileModels: [
    { id: 'scribe_v3', label: 'Scribe v3', note: 'Most accurate', recommended: true },
    { id: 'scribe_v2', label: 'Scribe v2', note: 'Previous generation' },
    { id: 'scribe_v2_medical', label: 'Scribe v2 Medical', note: 'Clinical vocabulary' },
  ],
  defaultModel: 'scribe_v3',
  liveModels: [
    { id: 'scribe_v3_live', label: 'Scribe v3 Live', note: 'Most accurate', recommended: true },
    { id: 'scribe_v2_realtime', label: 'Scribe v2 Realtime', note: 'Previous generation' },
  ],
  defaultLiveModel: 'scribe_v3_live',
  transcribeFile: transcribeElevenLabs,
  createStreaming: (config) => createElevenLabsStreaming(config),
}

// Recordings

/** Sends a recording to `POST /speech-to-text`. */
export async function transcribeElevenLabs(request: FileTranscriptionRequest): Promise<Transcription> {
  const fields: [string, string][] = [
    ['model_id', request.model],
    // Dictation needs none of these, and they cost time.
    ['tag_audio_events', 'false'],
    ['diarize', 'false'],
    ['timestamps_granularity', 'none'],
  ]
  const language = languageOrNull(request.language)
  if (language) fields.push(['language_code', language])
  for (const term of elevenLabsKeyterms(request.vocabulary)) fields.push(['keyterms', term])
  // Raw PCM skips decoding on their side ("latency will be lower than with an encoded waveform").
  const pcm = wavPcmData(request.wav)
  if (pcm) fields.push(['file_format', 'pcm_s16le_16'])
  const { body, contentType } = encodeMultipart(
    fields,
    pcm ? { data: pcm, filename: 'audio.pcm', contentType: 'application/octet-stream' } : { data: request.wav },
  )
  const response = await providerRequest(
    { service: SERVICE, baseUrl: request.baseUrl, signal: request.signal, fetch: request.fetch },
    joinUrl(request.baseUrl, 'speech-to-text'),
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        ...(request.apiKey ? { 'xi-api-key': request.apiKey } : {}),
      },
      body,
    },
  )
  const result = parseElevenLabsTranscription(await response.json())
  return { text: result.text, language: result.language ?? language }
}

/** Reads a `/speech-to-text` answer: `{ text, language_code, language_probability, words }`. */
export function parseElevenLabsTranscription(body: unknown): Transcription {
  const result = (typeof body === 'object' && body !== null ? body : {}) as { text?: unknown; language_code?: unknown }
  return {
    text: typeof result.text === 'string' ? result.text.trim() : '',
    language: normalizeElevenLabsLanguage(result.language_code),
  }
}

/** Keyterms cost extra per request; past 100 a 20 s minimum is billed, so stay at or under it. */
const MAX_KEYTERMS = 100
const MAX_KEYTERM_CHARS = 50
const MAX_KEYTERM_WORDS = 5

/**
 * Dictionary terms as ElevenLabs keyterms: at most 50 characters and 5 words each, none of
 * `< > { } [ ] \`, no empty or duplicate entries, at most 100 of them.
 */
export function elevenLabsKeyterms(vocabulary: readonly string[]): string[] {
  const seen = new Set<string>()
  const terms: string[] = []
  for (const term of vocabulary) {
    const clean = term.replace(/[<>{}[\]\\]+/g, ' ').replace(/\s+/g, ' ').trim()
    const key = clean.toLowerCase()
    if (!clean || clean.length > MAX_KEYTERM_CHARS || clean.split(' ').length > MAX_KEYTERM_WORDS || seen.has(key)) continue
    seen.add(key)
    terms.push(clean)
    if (terms.length >= MAX_KEYTERMS) break
  }
  return terms
}

/**
 * The PCM samples of a 16 kHz mono 16-bit WAV, as bytes; `null` for anything else (then the
 * file is sent as it is).
 */
function wavPcmData(wav: Uint8Array): Uint8Array | null {
  const ascii = (offset: number): string => String.fromCharCode(...wav.subarray(offset, offset + 4))
  const u16 = (offset: number): number => (wav[offset] ?? 0) | ((wav[offset + 1] ?? 0) << 8)
  const u32 = (offset: number): number => (u16(offset) | (u16(offset + 2) << 16)) >>> 0
  if (wav.length < 12 || ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE') return null
  let pcmFormat = false
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = ascii(offset)
    const size = u32(offset + 4)
    const start = offset + 8
    if (id === 'fmt ') {
      pcmFormat = u16(start) === 1 && u16(start + 2) === 1 && u32(start + 4) === SAMPLE_RATE && u16(start + 14) === 16
    } else if (id === 'data') {
      return pcmFormat ? wav.subarray(start, Math.min(start + size, wav.length)) : null
    }
    offset = start + size + (size % 2)
  }
  return null
}

/**
 * ElevenLabs answers with ISO 639-3 codes (`eng`, `deu`); their examples also show `en`. Both
 * become ISO 639-1 where there is one; a language without one (Cantonese, `yue`) keeps its code.
 */
export function normalizeElevenLabsLanguage(code: unknown): string | null {
  if (typeof code !== 'string') return null
  const base = code.trim().toLowerCase().split(/[-_]/)[0] ?? ''
  if (!base) return null
  if (base.length === 2) return base
  return ISO_639_3_TO_1[base] ?? base
}

/** The languages Scribe lists, plus the bibliographic variants of the same codes. */
const ISO_639_3_TO_1: Record<string, string> = {
  afr: 'af', amh: 'am', ara: 'ar', arb: 'ar', hye: 'hy', arm: 'hy', asm: 'as', aze: 'az', bel: 'be',
  ben: 'bn', bos: 'bs', bul: 'bg', mya: 'my', bur: 'my', cat: 'ca', nya: 'ny', hrv: 'hr', ces: 'cs',
  cze: 'cs', dan: 'da', nld: 'nl', dut: 'nl', eng: 'en', est: 'et', fin: 'fi', fra: 'fr', fre: 'fr',
  ful: 'ff', glg: 'gl', lug: 'lg', kat: 'ka', geo: 'ka', deu: 'de', ger: 'de', ell: 'el', gre: 'el',
  guj: 'gu', hau: 'ha', heb: 'he', hin: 'hi', hun: 'hu', isl: 'is', ice: 'is', ibo: 'ig', ind: 'id',
  gle: 'ga', ita: 'it', jpn: 'ja', jav: 'jv', kan: 'kn', kaz: 'kk', khm: 'km', kor: 'ko', kur: 'ku',
  kir: 'ky', lao: 'lo', lav: 'lv', lin: 'ln', lit: 'lt', ltz: 'lb', mkd: 'mk', mac: 'mk', msa: 'ms',
  may: 'ms', mal: 'ml', mlt: 'mt', zho: 'zh', chi: 'zh', cmn: 'zh', mri: 'mi', mao: 'mi', mar: 'mr',
  mon: 'mn', nep: 'ne', nor: 'no', nob: 'nb', nno: 'nn', oci: 'oc', ori: 'or', pus: 'ps', fas: 'fa',
  per: 'fa', pol: 'pl', por: 'pt', pan: 'pa', ron: 'ro', rum: 'ro', rus: 'ru', srp: 'sr', sna: 'sn',
  snd: 'sd', sin: 'si', slk: 'sk', slo: 'sk', slv: 'sl', som: 'so', spa: 'es', swa: 'sw', swe: 'sv',
  tam: 'ta', tgk: 'tg', tel: 'te', tha: 'th', tur: 'tr', ukr: 'uk', urd: 'ur', uzb: 'uz', vie: 'vi',
  cym: 'cy', wel: 'cy', wol: 'wo', xho: 'xh', zul: 'zu', yor: 'yo', tgl: 'tl', eus: 'eu', baq: 'eu',
  sqi: 'sq', alb: 'sq',
}

// Live transcription

/** The service's own commit comes after about 36 s; a turn is cut well before that. */
const CUT_WHEN_QUIET_SAMPLES = SAMPLE_RATE * 24
const CUT_ANYWAY_SAMPLES = SAMPLE_RATE * 32
/** Too little to be a turn of its own; it stays in the buffer and joins the next turn. */
const MIN_COMMIT_SAMPLES = Math.round(SAMPLE_RATE * 0.1)
/** Their guide asks for chunks of 0.1 to 1 s. */
const MAX_CHUNK_SAMPLES = SAMPLE_RATE / 2
/** The service hangs up after 15 s without a message from us; a tenth of a second of silence keeps it open. */
const KEEPALIVE_AFTER_MS = 8000
const KEEPALIVE_CHECK_MS = 2000
const KEEPALIVE_SILENCE = new Int16Array(SAMPLE_RATE / 10)
/** Refusals that another connection would get too. */
const FATAL_ERRORS = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request'])
const ERROR_TYPES = new Set([
  'error',
  'auth_error',
  'quota_exceeded',
  'commit_throttled',
  'unaccepted_terms',
  'rate_limited',
  'queue_overflow',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'input_error',
  'invalid_request',
  'chunk_size_exceeded',
  'insufficient_audio_activity',
  'transcriber_error',
])

/** Live transcription with ElevenLabs. `timing` is for tests. */
export function createElevenLabsStreaming(config: StreamingConfig, timing?: Partial<RealtimeTiming>): StreamingTranscriber {
  return streamingTranscriber((options) => new ElevenLabsTranscriptStream(config, options, timing))
}

/** The socket URL, with the session settings as query parameters. */
export function elevenLabsRealtimeUrl(config: Pick<StreamingConfig, 'baseUrl' | 'model'>, options: Pick<StreamOpenOptions, 'language' | 'vocabulary'>): string {
  const params: [string, string][] = [
    ['model_id', config.model],
    ['audio_format', `pcm_${SAMPLE_RATE}`],
    ['commit_strategy', 'manual'],
  ]
  const language = languageOrNull(options.language)
  if (language) params.push(['language_code', language])
  else params.push(['include_language_detection', 'true'])
  for (const term of elevenLabsKeyterms(options.vocabulary)) params.push(['keyterms', term])
  const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')
  return `${socketUrl(config.baseUrl, 'speech-to-text/realtime')}?${query}`
}

type Timer = ReturnType<typeof setTimeout>
type ConnectionState = 'connecting' | 'ready' | 'down' | 'failed'
type Outgoing = { kind: 'audio'; pcm: Int16Array; turn: Turn } | { kind: 'commit'; turn: Turn }
/** One commit we sent; the service answers each with one `committed_transcript`, in order. */
interface Piece {
  turn: Turn
  /** The turn's own commit, rather than a cut inside it. */
  last: boolean
}

type ServerMessage =
  | { type: 'session_started' }
  | { type: 'partial'; text: string; language: string | null }
  | { type: 'committed'; text: string }
  | { type: 'error'; kind: string; message: string }
  | { type: 'other' }

function parseServerMessage(data: string): ServerMessage | null {
  let body: unknown
  try {
    body = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null) return null
  const message = body as { message_type?: unknown; text?: unknown; language_code?: unknown; error?: unknown }
  const kind = typeof message.message_type === 'string' ? message.message_type : ''
  const text = typeof message.text === 'string' ? message.text : ''
  if (kind === 'session_started') return { type: 'session_started' }
  if (kind === 'partial_transcript') return { type: 'partial', text, language: normalizeElevenLabsLanguage(message.language_code) }
  if (kind === 'committed_transcript') return { type: 'committed', text }
  if (ERROR_TYPES.has(kind)) {
    return { type: 'error', kind, message: typeof message.error === 'string' && message.error.trim() ? message.error.trim() : kind.replace(/_/g, ' ') }
  }
  return { type: 'other' }
}

export class ElevenLabsTranscriptStream implements TranscriptStream {
  readonly ready: Promise<void>
  private resolveReady: () => void = () => {}
  private rejectReady: (error: Error) => void = () => {}

  private readonly timing: RealtimeTiming
  private readonly ledger: TurnLedger
  private readonly language: string | null
  private readonly partialListeners: PartialListener[] = []
  private readonly finalListeners: FinalListener[] = []
  private readonly errorListeners: ErrorListener[] = []

  private state: ConnectionState = 'connecting'
  private socket: RealtimeSocket | null = null
  private generation = 0
  /** Waits here until the session has started. */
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

  // What this connection has been told and has answered.
  /** Commits sent and not yet answered, oldest first. */
  private pieces: Piece[] = []
  /** Samples sent since the last commit. */
  private sinceCommit = 0
  /** The language the partials of the current segment were heard in. */
  private segmentLanguage: string | null = null
  /** Text of turns cut into pieces, the answered pieces so far. */
  private readonly heard = new Map<Turn, { texts: string[]; language: string | null }>()

  constructor(
    private readonly config: StreamingConfig,
    private readonly options: StreamOpenOptions,
    timing?: Partial<RealtimeTiming>,
  ) {
    this.timing = { ...REALTIME_TIMING, ...timing }
    this.ledger = new TurnLedger(options.turnPrefix)
    this.language = languageOrNull(options.language)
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
    const turn = this.ledger.append(pcm16k)
    if (this.state === 'ready') this.sendAudio(pcm16k, turn)
    // While down, the open turn's audio is held in the ledger and replayed on reconnecting.
    else if (this.state === 'connecting') this.outbox.push({ kind: 'audio', pcm: pcm16k, turn })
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
    if (this.state === 'ready') this.sendCommit(turn, true)
    else this.outbox.push({ kind: 'commit', turn })
    if (!turn.result) {
      this.turnTimers.set(
        turn,
        setTimeout(() => this.lose(turn, 'The live transcript did not arrive in time'), this.timing.turnTimeoutMs),
      )
    }
    return turn.id
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.closing = true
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
    this.pieces = []
    this.sinceCommit = 0
    this.segmentLanguage = null
    this.heard.clear()
    this.connectTimer = setTimeout(
      () => this.drop(generation, { message: 'The live transcription service did not respond' }),
      this.timing.connectTimeoutMs,
    )
    const current = (): boolean => generation === this.generation && !this.ended
    try {
      this.socket = this.config.connect(
        {
          url: elevenLabsRealtimeUrl(this.config, this.options),
          headers: this.config.apiKey ? { 'xi-api-key': this.config.apiKey } : {},
        },
        {
          onOpen: () => {},
          onMessage: (data) => {
            if (current()) this.handle(generation, parseServerMessage(data))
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

  private handle(generation: number, message: ServerMessage | null): void {
    if (!message) return
    switch (message.type) {
      case 'session_started':
        if (this.state === 'connecting') this.becomeReady()
        return
      case 'partial':
        this.onPartial(message.text, message.language)
        return
      case 'committed':
        this.onCommitted(message.text)
        return
      case 'error': {
        // The service closes the connection after any error.
        const fatal = this.state !== 'ready' || FATAL_ERRORS.has(message.kind)
        this.drop(generation, {
          message: message.message,
          fatal,
          ...(message.kind === 'auth_error' ? { status: 401 } : {}),
        })
        return
      }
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
    this.lastSentAt = Date.now()
    this.scheduleKeepalive(this.generation)
    const queued = this.outbox
    this.outbox = []
    for (const item of queued) {
      if (this.state !== 'ready') return
      if (item.kind === 'audio') this.sendAudio(item.pcm, item.turn)
      else this.sendCommit(item.turn, true)
    }
  }

  /** Sends a little silence whenever nothing else has gone out for a while, for as long as this connection is up. */
  private scheduleKeepalive(generation: number): void {
    this.keepaliveTimer = setTimeout(() => {
      if (generation !== this.generation || this.state !== 'ready') return
      if (Date.now() - this.lastSentAt >= KEEPALIVE_AFTER_MS) this.sendChunk(KEEPALIVE_SILENCE, false)
      this.scheduleKeepalive(generation)
    }, KEEPALIVE_CHECK_MS)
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
    this.pieces = []
    this.heard.clear()
    for (const turn of this.ledger.unresolved) this.lose(turn, `The live connection dropped: ${error.message}`)

    const refused = error.status === 401 || error.status === 403 || error.status === 404
    if (!error.fatal && !refused && !this.closing && this.reconnectsLeft > 0) {
      this.reconnectsLeft--
      this.reconnectTimer = setTimeout(() => {
        if (this.ended || this.closing) return
        this.connect()
        // Audio of the turn in progress is still ours; send it again on the new connection.
        const open = this.ledger.current
        this.outbox = open ? open.audio.map((pcm) => ({ kind: 'audio', pcm, turn: open })) : []
      }, this.timing.reconnectDelayMs)
      return
    }
    this.state = 'failed'
    const failure = new ProviderError(`Live transcription failed: ${error.message}`, error.status ?? null)
    this.rejectReady(failure)
    if (!this.closing) this.emitError(failure)
  }

  // Segments

  /** The turn the service is transcribing now: the oldest with a commit unanswered, else the open one. */
  private get speakingTurn(): Turn | null {
    return this.pieces[0]?.turn ?? this.ledger.current
  }

  private onPartial(text: string, language: string | null): void {
    if (language) this.segmentLanguage = language
    const turn = this.speakingTurn
    if (!turn || turn.result) return
    // Later partials replace earlier ones; earlier pieces of a cut turn come first.
    const full = joinPieces([...(this.heard.get(turn)?.texts ?? []), text.trim()])
    if (full) this.emitPartial(turn.id, full)
  }

  private onCommitted(text: string): void {
    // Unasked for (the service's own commit after ~36 s): it can only be audio of the open turn.
    const piece = this.pieces.shift() ?? null
    const turn = piece?.turn ?? this.ledger.current
    const language = this.segmentLanguage
    this.segmentLanguage = null
    if (!turn || turn.result) return
    const entry = this.heard.get(turn) ?? { texts: [], language: null }
    this.heard.set(turn, entry)
    if (text.trim()) entry.texts.push(text.trim())
    if (language) entry.language = language
    if (piece?.last) this.finish(turn)
    else if (entry.texts.length > 0) this.emitPartial(turn.id, joinPieces(entry.texts))
  }

  /** Every piece of a committed turn is in. */
  private finish(turn: Turn): void {
    const entry = this.heard.get(turn)
    this.heard.delete(turn)
    const info: FinalInfo = { via: 'stream', language: this.language ?? entry?.language ?? null }
    if (this.ledger.resolve(turn, joinPieces(entry?.texts ?? []), info)) this.settle(turn)
  }

  // Turns

  /** The stream will not deliver this turn: send its audio to the fallback, or give up on it. */
  private lose(turn: Turn, reason: string): void {
    if (turn.result || this.fallbacks.has(turn) || this.ended) return
    clearTimeout(this.turnTimers.get(turn))
    this.turnTimers.delete(turn)
    this.heard.delete(turn)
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
    this.fallbacks.get(turn)?.abort()
    this.fallbacks.delete(turn)
    for (const ready of this.ledger.takeFinals()) {
      // No `committed` event names our turns here; keep the ledger's waiting list from growing.
      if (ready.commitEventId) this.ledger.rejectCommit(ready.commitEventId)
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

  /** Sends a turn's audio, cutting the turn when it has run long since the last commit. */
  private sendAudio(pcm16k: Int16Array, turn: Turn): void {
    for (let offset = 0; offset < pcm16k.length; offset += MAX_CHUNK_SAMPLES) {
      const chunk = pcm16k.subarray(offset, offset + MAX_CHUNK_SAMPLES)
      this.sendChunk(chunk, false)
      if (this.state !== 'ready') return
      const quiet = this.sinceCommit >= CUT_WHEN_QUIET_SAMPLES && rms(chunk, 0, chunk.length) < PAUSE_LEVEL
      if (!turn.result && (quiet || this.sinceCommit >= CUT_ANYWAY_SAMPLES)) this.sendCommit(turn, false)
    }
  }

  /** Commits what has been sent: the end of `turn` (`last`) or a cut inside it. */
  private sendCommit(turn: Turn, last: boolean): void {
    if (last && this.sinceCommit < MIN_COMMIT_SAMPLES) {
      // A cut came just before the turn's end: let that cut end the turn.
      const previous = this.pieces.at(-1)
      if (previous?.turn === turn) {
        previous.last = true
        return
      }
      if (this.heard.has(turn)) {
        this.finish(turn)
        return
      }
    }
    this.pieces.push({ turn, last })
    this.sendChunk(new Int16Array(0), true)
  }

  private sendChunk(pcm16k: Int16Array, commit: boolean): void {
    this.sinceCommit = commit ? 0 : this.sinceCommit + pcm16k.length
    this.lastSentAt = Date.now()
    this.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: pcm16k.length > 0 ? pcm16ToBase64(pcm16k) : '',
        commit,
        sample_rate: SAMPLE_RATE,
      }),
    )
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
    clearTimeout(this.keepaliveTimer)
    this.turnTimers.clear()
    for (const controller of this.fallbacks.values()) controller.abort()
    this.fallbacks.clear()
    this.outbox = []
    this.pieces = []
    this.heard.clear()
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

/** Joins the pieces of a cut turn: with a space, except between Chinese or Japanese characters. */
function joinPieces(pieces: string[]): string {
  let out = ''
  for (const piece of pieces) {
    if (!piece) continue
    const tight = /[぀-ヿ㐀-鿿]$/.test(out) && /^[぀-ヿ㐀-鿿]/.test(piece)
    out = out && !tight ? `${out} ${piece}` : out + piece
  }
  return out.trim()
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
