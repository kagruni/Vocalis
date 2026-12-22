// xAI (Grok) speech-to-text: `POST /stt` for recordings, the `wss://…/stt` socket for live
// transcription. Docs: https://docs.grok.com/developers/rest-api-reference/inference/speech-to-text
// and https://docs.grok.com/developers/model-capabilities/audio/speech-to-text
//
// The socket has no notion of our turns. It takes raw PCM and answers with `transcript.partial`
// events: interim text, "chunk finals" (a locked piece of an utterance) and "utterance finals"
// (`speech_final`, the whole utterance stitched together), each with the audio window it covers.
// A `finalize` message forces the utterance in progress to end. So on `commit` we send
// `finalize`, and every piece of text is pinned to a turn by where its audio lies in what we
// have sent. A committed turn is complete once the service has finalized past its end, has moved
// on to later audio, has said `transcript.done`, or (when `finalize` had nothing left to end)
// has gone quiet about it for a moment.

import { SAMPLE_RATE } from '../../audio/wav'
import { REALTIME_TIMING, type RealtimeSocket, type RealtimeTiming } from '../../streaming/realtime'
import { TurnLedger, extendPartial, type FinalInfo, type Turn, type TurnSpan } from '../../streaming/turns'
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

const SERVICE = 'xAI'

/** `keyterm` is repeatable: at most 100 terms of at most 50 characters each. */
const MAX_KEYTERMS = 100
const MAX_KEYTERM_CHARS = 50

/** Languages `format=true` (numbers, currency and units written as such) works in; it also needs `language`. */
const FORMAT_LANGUAGES = new Set(['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'sv', 'vi', 'zh'])

/** Vocabulary as `keyterm` values: trimmed, unique, at most 100, and none over 50 characters (a cut term would mislead). */
export function xaiKeyterms(vocabulary: string[]): string[] {
  const seen = new Set<string>()
  const terms: string[] = []
  for (const raw of vocabulary) {
    const term = raw.replace(/\s+/g, ' ').trim()
    const key = term.toLowerCase()
    if (!term || term.length > MAX_KEYTERM_CHARS || seen.has(key)) continue
    seen.add(key)
    terms.push(term)
    if (terms.length === MAX_KEYTERMS) break
  }
  return terms
}

/** The options both endpoints share: model, language (and formatting where it is offered), key terms. */
function xaiOptions(model: string, language: string, vocabulary: string[]): [name: string, value: string][] {
  const options: [string, string][] = [['model', model]]
  const code = languageOrNull(language)
  if (code) {
    options.push(['language', code])
    if (FORMAT_LANGUAGES.has(code.toLowerCase())) options.push(['format', 'true'])
  }
  for (const term of xaiKeyterms(vocabulary)) options.push(['keyterm', term])
  return options
}

/** The form fields besides the audio. `encodeMultipart` puts the file after them, and xAI wants it last. */
export function xaiFileFields(request: Pick<FileTranscriptionRequest, 'model' | 'language' | 'vocabulary'>): [name: string, value: string][] {
  return xaiOptions(request.model, request.language, request.vocabulary)
}

async function transcribeFile(request: FileTranscriptionRequest): Promise<Transcription> {
  const { body, contentType } = encodeMultipart(xaiFileFields(request), { data: request.wav })
  const response = await providerRequest(
    { service: SERVICE, baseUrl: request.baseUrl, signal: request.signal, fetch: request.fetch },
    joinUrl(request.baseUrl, 'stt'),
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        ...(request.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
      },
      body,
    },
  )
  return parseXaiTranscription(await response.json())
}

/** Reads `{ text, language, duration, words }` from `POST /stt`. */
export function parseXaiTranscription(body: unknown): Transcription {
  const result = (typeof body === 'object' && body !== null ? body : {}) as { text?: unknown; language?: unknown }
  return {
    text: typeof result.text === 'string' ? result.text.trim() : '',
    language: languageCode(result.language),
  }
}

/** xAI answers with BCP-47 (`en`, `es-ES`); the app works with the bare language. */
function languageCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim().split(/[-_]/)[0]?.toLowerCase() ?? ''
  return code || null
}

// Live transcription

export interface XaiTiming extends RealtimeTiming {
  /**
   * After `finalize`, how long a turn with nothing pending may go without news before it is
   * taken as complete. Covers a `finalize` that had nothing left to end and so gets no answer.
   */
  quietMs: number
}

export const XAI_TIMING: XaiTiming = { ...REALTIME_TIMING, quietMs: 1500 }

export interface XaiStreamingConfig extends Pick<StreamingConfig, 'baseUrl' | 'apiKey' | 'model' | 'connect'> {
  timing?: Partial<XaiTiming>
}

/** Turns shorter than this are left to join the next one. */
const MIN_COMMIT_SAMPLES = Math.round(SAMPLE_RATE * 0.1)
/** The docs ask for frames of about 100 ms. */
const FRAME_SAMPLES = Math.round(SAMPLE_RATE * 0.1)
/** Slack when comparing the service's timestamps with our sample counts. */
const COVER_TOLERANCE_SAMPLES = Math.round(SAMPLE_RATE * 0.3)

/** The socket URL: settings travel as query parameters; no setup message is sent. */
export function xaiStreamUrl(config: Pick<StreamingConfig, 'baseUrl' | 'model'>, options: Pick<StreamOpenOptions, 'language' | 'vocabulary'>): string {
  const params: [string, string][] = [
    ['sample_rate', String(SAMPLE_RATE)],
    ['encoding', 'pcm'],
    ['interim_results', 'true'],
    ...xaiOptions(config.model, options.language, options.vocabulary),
  ]
  const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')
  return `${socketUrl(config.baseUrl, 'stt')}?${query}`
}

export type XaiEvent =
  | { type: 'created' }
  | {
      type: 'partial'
      text: string
      isFinal: boolean
      speechFinal: boolean
      /** The audio window, in samples from the connection's start, when the event gives one. */
      window: { start: number; end: number } | null
      /** Where the words lie, else the window's middle. */
      at: number | null
      language: string | null
    }
  | { type: 'done' }
  | { type: 'error'; message: string }
  | { type: 'other' }

export function parseXaiEvent(data: string): XaiEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const event = raw as Record<string, unknown>
  switch (event.type) {
    case 'transcript.created':
      return { type: 'created' }
    case 'transcript.partial': {
      const start = typeof event.start === 'number' ? event.start : null
      const duration = typeof event.duration === 'number' ? event.duration : null
      const audioWindow = start !== null && duration !== null ? { start: toSamples(start), end: toSamples(start + duration) } : null
      const words = Array.isArray(event.words) ? (event.words as unknown[]).filter(isTimedWord) : []
      const first = words[0]
      const last = words.at(-1)
      const at = first && last ? toSamples((first.start + last.end) / 2) : audioWindow ? Math.round((audioWindow.start + audioWindow.end) / 2) : null
      return {
        type: 'partial',
        text: typeof event.text === 'string' ? event.text.trim() : '',
        isFinal: event.is_final === true,
        speechFinal: event.speech_final === true,
        window: audioWindow,
        at,
        language: languageCode(event.language),
      }
    }
    case 'transcript.done':
      return { type: 'done' }
    case 'error': {
      const error = event.error
      const message =
        typeof event.message === 'string'
          ? event.message
          : typeof error === 'string'
            ? error
            : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
              ? (error as { message: string }).message
              : 'unknown error'
      return { type: 'error', message }
    }
    default:
      return { type: 'other' }
  }
}

function isTimedWord(word: unknown): word is { start: number; end: number } {
  return typeof word === 'object' && word !== null && typeof (word as { start?: unknown }).start === 'number' && typeof (word as { end?: unknown }).end === 'number'
}

function toSamples(seconds: number): number {
  return Math.round(seconds * SAMPLE_RATE)
}

/** What the service has said about one turn's audio. */
interface TurnText {
  /** Where the turn's audio lies on the current connection, in samples; `-1` until sent. */
  start: number
  end: number
  /** Ended utterances. */
  utterances: string[]
  /** Locked pieces of the utterance in progress. */
  chunks: string[]
  /** Interim text of the utterance in progress, which may still change. */
  interim: string
  language: string | null
  /** `finalize` has been sent for it. */
  finalized: boolean
  /** Dropped by `close()` before it was committed: anything heard of it is ignored. */
  discarded: boolean
  quietTimer: ReturnType<typeof setTimeout> | undefined
}

type Timer = ReturnType<typeof setTimeout>
type ConnectionState = 'connecting' | 'ready' | 'down' | 'failed'
type Outgoing = { kind: 'audio'; turn: Turn; pcm: Int16Array } | { kind: 'finalize'; turn: Turn } | { kind: 'done' }

export class XaiTranscriptStream implements TranscriptStream {
  readonly ready: Promise<void>
  private resolveReady: () => void = () => {}
  private rejectReady: (error: Error) => void = () => {}

  private readonly timing: XaiTiming
  private readonly ledger: TurnLedger
  private readonly texts = new Map<Turn, TurnText>()
  private readonly partialListeners: PartialListener[] = []
  private readonly finalListeners: FinalListener[] = []
  private readonly errorListeners: ErrorListener[] = []

  private state: ConnectionState = 'connecting'
  private socket: RealtimeSocket | null = null
  private generation = 0
  private outbox: Outgoing[] = []
  /** Audio held back until a frame of about 100 ms has built up. */
  private frame: Int16Array[] = []
  private frameSamples = 0
  /** Samples sent on the current connection. */
  private sent = 0
  /** How far the service has finalized, and how far its events have reached, in samples. */
  private finalizedTo = 0
  private reachedTo = 0
  /** Audio before this belongs to turns already released. */
  private releasedTo = 0
  /** The service's last `error`, which explains the close that usually follows. */
  private lastServerError: string | null = null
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
  private readonly shownPartials = new Map<string, string>()

  constructor(
    private readonly config: XaiStreamingConfig,
    private readonly options: StreamOpenOptions,
  ) {
    this.timing = { ...XAI_TIMING, ...config.timing }
    this.ledger = new TurnLedger(options.turnPrefix)
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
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
    this.textOf(turn)
    if (this.state === 'ready') this.sendAudio(turn, pcm16k)
    else if (this.state === 'connecting') this.outbox.push({ kind: 'audio', turn, pcm: pcm16k })
    // While down, the open turn's audio is held in the ledger and replayed on reconnecting.
  }

  commit(span: TurnSpan): string | null {
    if (this.ended || this.closing) return null
    const open = this.ledger.current
    if (!open || open.samples < MIN_COMMIT_SAMPLES) return null
    const turn = this.ledger.commit(span) as Turn
    // xAI confirms nothing per commit, so the ledger's list of commits awaiting confirmation is not used.
    this.ledger.rejectCommit(turn.commitEventId as string)
    if (this.state === 'failed' || this.state === 'down') {
      this.lose(turn, 'Live transcription is unavailable')
      return turn.id
    }
    if (this.state === 'ready') this.sendFinalize(turn)
    else this.outbox.push({ kind: 'finalize', turn })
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
    const open = this.ledger.current
    if (open) {
      this.textOf(open).discarded = true
      this.outbox = this.outbox.filter((item) => item.kind !== 'audio' || item.turn !== open)
    }
    this.ledger.discardOpen()
    if (this.ledger.unresolved.length > 0) {
      // `audio.done` makes the service finish everything it has and answer with `transcript.done`.
      if (this.state === 'ready') this.sendDone()
      else if (this.state === 'connecting') this.outbox.push({ kind: 'done' })
      await new Promise<void>((resolve) => {
        this.onSettled = resolve
        this.closeTimer = setTimeout(() => {
          for (const turn of this.ledger.unresolved) this.lose(turn, 'The live transcript did not arrive in time')
        }, this.timing.closeTimeoutMs)
      })
    } else if (this.state === 'ready') {
      this.sendDone()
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
    this.frame = []
    this.frameSamples = 0
    this.sent = 0
    this.finalizedTo = 0
    this.reachedTo = 0
    this.releasedTo = 0
    this.lastServerError = null
    for (const text of this.texts.values()) text.start = text.end = -1
    this.connectTimer = setTimeout(
      () => this.drop(generation, { message: 'The live transcription service did not respond' }),
      this.timing.connectTimeoutMs,
    )
    const current = (): boolean => generation === this.generation && !this.ended
    try {
      this.socket = this.config.connect(
        {
          url: xaiStreamUrl(this.config, this.options),
          headers: this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
        },
        {
          onOpen: () => {},
          onMessage: (data) => {
            if (current()) this.handle(generation, parseXaiEvent(data))
          },
          onClose: (code, reason) => {
            if (current()) this.drop(generation, { message: this.lastServerError ?? (reason || `The connection closed (${code})`) })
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

  private handle(generation: number, event: XaiEvent | null): void {
    if (!event) return
    switch (event.type) {
      case 'created':
        if (this.state === 'connecting') this.becomeReady()
        return
      case 'partial':
        this.hear(event)
        return
      case 'done':
        // Everything sent has been transcribed: what each turn has now is all it will get.
        for (const turn of this.ledger.unresolved) {
          if (this.textOf(turn).start >= 0) this.complete(turn)
        }
        return
      case 'error':
        if (this.state !== 'ready') {
          // Refused during setup (a bad model or parameter); trying again would be refused too.
          this.drop(generation, { message: event.message, fatal: true })
          return
        }
        // Most errors close the connection, which `onClose` then handles; this explains why.
        this.lastServerError = event.message
        this.emitError(new ProviderError(`xAI live transcription: ${event.message}`))
        return
      case 'other':
        return
    }
  }

  /** A `transcript.partial`: pin its text on a turn, then see which committed turns are now complete. */
  private hear(event: Extract<XaiEvent, { type: 'partial' }>): void {
    const audioWindow = event['window']
    if (audioWindow) {
      this.reachedTo = Math.max(this.reachedTo, audioWindow.start)
      if (event.isFinal) this.finalizedTo = Math.max(this.finalizedTo, audioWindow.end)
    }
    const turn = this.turnFor(event.at)
    if (turn) {
      const text = this.textOf(turn)
      if (event.language) text.language = event.language
      if (event.speechFinal) {
        const utterance = event.text || text.chunks.join(' ')
        if (utterance) text.utterances.push(utterance)
        text.chunks = []
        text.interim = ''
      } else if (event.isFinal) {
        if (event.text) text.chunks.push(event.text)
        text.interim = ''
      } else {
        text.interim = event.text
      }
      const shown = this.shownText(text, true)
      if (shown) this.emitPartial(turn.id, shown)
      if (text.finalized) this.armQuiet(turn)
    }
    for (const committed of this.ledger.unresolved) {
      const text = this.textOf(committed)
      if (!text.finalized || text.start < 0) continue
      const pending = text.chunks.length > 0 || text.interim !== ''
      // Finalized up to its end with nothing left open, or already working on later audio.
      if ((!pending && this.finalizedTo >= text.end - COVER_TOLERANCE_SAMPLES) || this.reachedTo >= text.end) this.complete(committed)
    }
  }

  /** The turn whose audio holds `at` (samples on this connection), or `null` when that turn is no longer listening. */
  private turnFor(at: number | null): Turn | null {
    const live = (turn: Turn | undefined): Turn | null => {
      if (!turn) return null
      const text = this.texts.get(turn)
      if (!text || text.discarded || turn.result) return null
      return turn === this.ledger.current || this.ledger.unresolved.includes(turn) ? turn : null
    }
    if (at === null) {
      // No timestamps: the service works in order, so it is the oldest turn still waiting.
      return live(this.ledger.unresolved.find((turn) => !this.fallbacks.has(turn)) ?? this.ledger.current ?? undefined)
    }
    if (at < this.releasedTo) return null
    let newest: Turn | undefined
    for (const [turn, text] of this.texts) {
      if (text.start < 0) continue
      if (at < text.end) return live(turn)
      newest = turn
    }
    return live(newest)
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
      if (item.kind === 'audio') this.sendAudio(item.turn, item.pcm)
      else if (item.kind === 'finalize') this.sendFinalize(item.turn)
      else this.sendDone()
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
    this.outbox = []
    for (const turn of this.ledger.unresolved) this.lose(turn, `The live connection dropped: ${error.message}`)

    const refused = error.status === 401 || error.status === 403 || error.status === 404
    if (!error.fatal && !refused && !this.closing && this.reconnectsLeft > 0) {
      this.reconnectsLeft--
      this.reconnectTimer = setTimeout(() => {
        if (this.ended || this.closing) return
        this.connect()
        const open = this.ledger.current
        this.outbox = open ? open.audio.map((pcm): Outgoing => ({ kind: 'audio', turn: open, pcm })) : []
      }, this.timing.reconnectDelayMs)
      return
    }
    this.state = 'failed'
    const failure = socketFailure(error)
    this.rejectReady(failure)
    if (!this.closing) this.emitError(failure)
  }

  // Turns

  private textOf(turn: Turn): TurnText {
    let text = this.texts.get(turn)
    if (!text) {
      text = { start: -1, end: -1, utterances: [], chunks: [], interim: '', language: null, finalized: false, discarded: false, quietTimer: undefined }
      this.texts.set(turn, text)
    }
    return text
  }

  /** The text heard for a turn. `withInterim` adds the utterance in progress, revisions and all. */
  private shownText(text: TurnText, withInterim: boolean): string {
    const locked = text.chunks.join(' ')
    const inProgress = withInterim && text.interim ? extendPartial(locked ? `${locked} ` : '', text.interim) : locked
    return [...text.utterances, inProgress].filter((part) => part.trim()).join(' ').replace(/\s+/g, ' ').trim()
  }

  /** After `finalize`, a turn with nothing pending that hears nothing more for a moment is complete. */
  private armQuiet(turn: Turn): void {
    const text = this.textOf(turn)
    clearTimeout(text.quietTimer)
    text.quietTimer = setTimeout(() => {
      if (text.chunks.length === 0 && text.interim === '') this.complete(turn)
    }, this.timing.quietMs)
  }

  /** The stream has said all it will about a turn: its final is what was heard. */
  private complete(turn: Turn): void {
    const text = this.textOf(turn)
    const heard = this.shownText(text, true)
    // Already handed to the file model, and the stream has nothing for it: let the file model answer.
    if (!heard && this.fallbacks.has(turn)) return
    const language = text.language ?? languageOrNull(this.options.language)
    if (this.ledger.resolve(turn, heard, { via: 'stream', language })) this.settle(turn)
  }

  /** The stream will not deliver this turn: send its audio to the fallback, or give up on it. */
  private lose(turn: Turn, reason: string): void {
    if (turn.result || this.fallbacks.has(turn) || this.ended) return
    clearTimeout(this.turnTimers.get(turn))
    this.turnTimers.delete(turn)
    clearTimeout(this.texts.get(turn)?.quietTimer)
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
    clearTimeout(this.texts.get(turn)?.quietTimer)
    // The stream answered after all: the file model need not.
    this.fallbacks.get(turn)?.abort()
    this.fallbacks.delete(turn)
    for (const ready of this.ledger.takeFinals()) {
      const result = ready.result as { text: string; info: FinalInfo }
      const span = ready.span as TurnSpan
      const text = this.texts.get(ready)
      if (text && text.start >= 0) this.releasedTo = Math.max(this.releasedTo, text.end)
      this.texts.delete(ready)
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

  private sendAudio(turn: Turn, pcm16k: Int16Array): void {
    const text = this.textOf(turn)
    if (text.start < 0) text.start = this.sent
    this.sent += pcm16k.length
    text.end = this.sent
    this.frame.push(pcm16k)
    this.frameSamples += pcm16k.length
    if (this.frameSamples >= FRAME_SAMPLES) this.flushFrame()
  }

  /** Sends the held-back audio, in frames of about 100 ms. */
  private flushFrame(): void {
    if (this.frameSamples === 0) return
    const pcm = joinPcm(this.frame, this.frameSamples)
    this.frame = []
    this.frameSamples = 0
    for (let offset = 0; offset < pcm.length; offset += FRAME_SAMPLES) {
      this.send(pcmBytes(pcm.subarray(offset, offset + FRAME_SAMPLES)))
    }
  }

  private sendFinalize(turn: Turn): void {
    this.flushFrame()
    this.send(JSON.stringify({ type: 'finalize' }))
    this.textOf(turn).finalized = true
    this.armQuiet(turn)
  }

  private sendDone(): void {
    this.flushFrame()
    this.send(JSON.stringify({ type: 'audio.done' }))
  }

  private send(data: string | Uint8Array): void {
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
    for (const text of this.texts.values()) clearTimeout(text.quietTimer)
    this.turnTimers.clear()
    for (const controller of this.fallbacks.values()) controller.abort()
    this.fallbacks.clear()
    this.outbox = []
    this.frame = []
    this.frameSamples = 0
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

/** A message for a connection that failed for good, naming the key when that is the trouble. */
function socketFailure(error: { message: string; status?: number }): ProviderError {
  const status = error.status ?? null
  const keyTrouble = /api[ _-]?key|unauthori[sz]ed|unauthenticated|authenticat|forbidden|permission/i.test(error.message)
  const message =
    status === 401 || status === 403 || keyTrouble
      ? 'xAI rejected the API key. Check the xAI key in Settings'
      : status === 404
        ? 'xAI did not recognise the live transcription endpoint or model'
        : status === 429
          ? 'xAI is rate limiting live transcription'
          : `Live transcription with xAI failed: ${error.message}`
  return new ProviderError(message, status)
}

/** PCM16 as little-endian bytes (the socket's `encoding=pcm`). */
function pcmBytes(pcm: Int16Array): Uint8Array {
  const bytes = new Uint8Array(pcm.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i] as number, true)
  return bytes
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

export function createXaiStreaming(config: XaiStreamingConfig): StreamingTranscriber {
  return streamingTranscriber((options) => new XaiTranscriptStream(config, options))
}

export const xai: TranscriptionProviderModule = {
  id: 'xai',
  label: 'xAI',
  baseUrl: 'https://api.grok.com/v1',
  envKey: 'XAI_API_KEY',
  keyUrl: 'https://console.x.ai',
  needsKey: true,
  // grok-voice-transcribe-1.0 was retired on 2 Oct 2026; xAI now answers requests for it with 2.0.
  fileModels: [{ id: 'grok-voice-transcribe-2.0', label: 'Grok Voice Transcribe 2.0', note: '$0.10 per hour', recommended: true }],
  defaultModel: 'grok-voice-transcribe-2.0',
  liveModels: [{ id: 'grok-voice-transcribe-2.0', label: 'Grok Voice Transcribe 2.0', note: '$0.20 per hour', recommended: true }],
  defaultLiveModel: 'grok-voice-transcribe-2.0',
  transcribeFile,
  createStreaming: (config) =>
    createXaiStreaming({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, connect: config.connect }),
}
