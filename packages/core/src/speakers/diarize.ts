import { bytesToBase64 } from '../audio/resample'
import { ProviderError, errorFromResponse } from '../providers/errors'
import { globalFetch, joinUrl, withTimeout, type Fetch, type HttpResponse } from '../providers/http'

// OpenAI's speaker-labelling transcription: `gpt-4o-transcribe-diarize` with
// `response_format=diarized_json`. One request per audio file; the answer is a list of segments,
// each with a speaker label, its times in seconds and its text. Read from OpenAI's speech-to-text
// guide (December 2026); the request is built here, so nothing about it comes from elsewhere.

export const DIARIZE_MODEL = 'gpt-4o-transcribe-diarize'
/**
 * OpenAI shuts the model down on this day (UTC) and has named no successor that labels
 * speakers. From then on separation reports itself unavailable and meetings keep Me and Others.
 */
export const DIARIZE_SHUTDOWN_AT = Date.UTC(2027, 1, 26)
/** Known speakers the model takes per request. */
export const MAX_KNOWN_SPEAKERS = 4
/** Reference clips must be this long; shorter or longer ones are refused. */
export const REFERENCE_MIN_MS = 2_000
export const REFERENCE_MAX_MS = 10_000
/** Upload limit of the transcription endpoint (documented in OpenAI's speech-to-text guide). */
export const MAX_DIARIZE_UPLOAD_BYTES = 25 * 1024 * 1024
/**
 * Longest audio sent in one request. OpenAI's guide documents no length limit, but its
 * `gpt-4o-transcribe` family refuses audio over 1500 s ("audio duration … is longer than 1500
 * seconds which is the maximum for this model"), and later reports say 1400 s. Twenty minutes
 * stays clear of both.
 */
export const MAX_DIARIZE_DURATION_MS = 20 * 60_000
/**
 * The most one request may take. Generous: a long part can take minutes to process, and nothing
 * waits on it but the meeting's speaker status (the notes stop waiting much earlier).
 */
export const DIARIZE_REQUEST_TIMEOUT_MS = 10 * 60_000

/** One stretch of speech as the model labelled it. Times are within the uploaded file. */
export interface DiarizedSegment {
  /** The model's label ("A", "B"…) or, for a voice it matched, the known speaker's name. */
  speaker: string
  startMs: number
  endMs: number
  text: string
}

/** A voice the model should recognise: the label to use for it, and a short clip of it. */
export interface KnownSpeaker {
  name: string
  /** A WAV clip of 2–10 s. */
  wav: Uint8Array
}

export interface DiarizeRequest {
  baseUrl: string
  apiKey: string | null
  audio: Uint8Array
  /** File name sent with the audio; its extension tells the service the format. */
  filename: string
  /** e.g. `audio/webm`. */
  mimeType: string
  known?: KnownSpeaker[]
  /** Ask for segments as they finish (server-sent events). The result is the same either way. */
  stream?: boolean
  /** Called with each segment as it arrives when streaming, and with all of them otherwise. */
  onSegment?(segment: DiarizedSegment): void
  signal?: AbortSignal
  fetch?: Fetch
  model?: string
  /** The most this request may take; `DIARIZE_REQUEST_TIMEOUT_MS` when not given. */
  timeoutMs?: number
}

/**
 * How long a WAV clip plays, from its header; `null` when it is not a WAV this can read. Used to
 * keep reference clips inside the 2–10 s the service accepts.
 */
export function wavDurationMs(wav: Uint8Array): number | null {
  if (wav.length < 12) return null
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...wav.subarray(offset, offset + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let byteRate = 0
  let offset = 12
  while (offset + 8 <= wav.length) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    if (id === 'fmt ' && size >= 16 && offset + 20 <= wav.length) byteRate = view.getUint32(offset + 16, true)
    else if (id === 'data') {
      if (byteRate <= 0) return null
      const bytes = Math.min(size, wav.length - offset - 8)
      return Math.round((bytes * 1000) / byteRate)
    }
    offset += 8 + size + (size % 2)
  }
  return null
}

/** A WAV clip as the data URL the service takes for a known speaker's reference. */
export function wavDataUrl(wav: Uint8Array): string {
  return `data:audio/wav;base64,${bytesToBase64(wav)}`
}

/** The form fields besides the audio, in order. Known speakers' names and clips are paired by position. */
export function diarizeFields(request: Pick<DiarizeRequest, 'known' | 'stream' | 'model'>): [name: string, value: string][] {
  const fields: [string, string][] = [
    ['model', request.model ?? DIARIZE_MODEL],
    ['response_format', 'diarized_json'],
    // Required for audio longer than 30 seconds; harmless for shorter.
    ['chunking_strategy', 'auto'],
  ]
  if (request.stream) fields.push(['stream', 'true'])
  const known = (request.known ?? []).slice(0, MAX_KNOWN_SPEAKERS)
  for (const speaker of known) fields.push(['known_speaker_names[]', speaker.name])
  for (const speaker of known) fields.push(['known_speaker_references[]', wavDataUrl(speaker.wav)])
  return fields
}

/** Sends one file for speaker-labelled transcription and returns its segments in time order. */
export async function diarize(request: DiarizeRequest): Promise<DiarizedSegment[]> {
  request.signal?.throwIfAborted()
  if (request.audio.byteLength > MAX_DIARIZE_UPLOAD_BYTES) {
    throw new ProviderError('This part of the recording is larger than the 25 MB the speaker service accepts')
  }
  const { body, contentType } = multipart(diarizeFields(request), request.audio, request.filename, request.mimeType)
  let response: HttpResponse
  try {
    response = await (request.fetch ?? globalFetch)(joinUrl(request.baseUrl, 'audio/transcriptions'), {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        ...(request.stream ? { Accept: 'text/event-stream' } : {}),
        ...(request.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
      },
      body,
      signal: withTimeout(request.signal, request.timeoutMs ?? DIARIZE_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    if (request.signal?.aborted) throw error
    throw new ProviderError(`Could not reach the speaker service at ${request.baseUrl}`)
  }
  if (!response.ok) throw await errorFromResponse('The speaker service', response)

  const type = response.headers.get('content-type') ?? ''
  if (type.includes('text/event-stream')) {
    const parser = new DiarizeEventParser(request.onSegment)
    const stream = response.body
    if (stream) {
      const reader = stream.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) parser.pushBytes(value)
      }
    } else {
      parser.push(await response.text())
    }
    return parser.finish()
  }
  const segments = parseDiarizedJson(await response.json())
  for (const segment of segments) request.onSegment?.(segment)
  return segments
}

const seconds = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : null)

/** One segment from the service, or `null` when it is malformed or has nothing in it. */
function toSegment(value: unknown): DiarizedSegment | null {
  if (typeof value !== 'object' || value === null) return null
  const fields = value as Record<string, unknown>
  const startMs = seconds(fields.start)
  const endMs = seconds(fields.end)
  const text = typeof fields.text === 'string' ? fields.text.trim() : ''
  const speaker = typeof fields.speaker === 'string' && fields.speaker.trim() ? fields.speaker.trim() : null
  if (startMs === null || endMs === null || !text || !speaker) return null
  return { speaker, startMs, endMs: Math.max(startMs, endMs), text }
}

const byTime = (a: DiarizedSegment, b: DiarizedSegment): number => a.startMs - b.startMs || a.endMs - b.endMs

/** Reads a `diarized_json` response body. Malformed segments are dropped rather than failing the whole part. */
export function parseDiarizedJson(body: unknown): DiarizedSegment[] {
  if (typeof body !== 'object' || body === null) throw new ProviderError('The speaker service sent an answer that could not be read')
  const segments = (body as Record<string, unknown>).segments
  if (!Array.isArray(segments)) throw new ProviderError('The speaker service sent no segments')
  return segments.map(toSegment).filter((segment): segment is DiarizedSegment => segment !== null).sort(byTime)
}

/**
 * Reads the streamed form: server-sent events, each a JSON object. `transcript.text.segment`
 * carries one segment; `transcript.text.done` ends the stream; an `error` event fails it.
 * Text may arrive cut anywhere, so it is buffered up to each blank line.
 */
export class DiarizeEventParser {
  private buffer = ''
  /** Bytes of a character cut off at the end of the last piece. */
  private pending: number[] = []
  private readonly segments = new Map<string, DiarizedSegment>()
  private done = false
  private count = 0

  constructor(private readonly onSegment?: (segment: DiarizedSegment) => void) {}

  push(text: string): void {
    this.buffer += text.replace(/\r\n/g, '\n')
    for (;;) {
      const end = this.buffer.indexOf('\n\n')
      if (end === -1) break
      const block = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 2)
      this.event(block)
    }
  }

  /** Raw bytes as they arrive; a character split across two pieces is held back until whole. */
  pushBytes(bytes: Uint8Array): void {
    const all = this.pending.length > 0 ? Uint8Array.from([...this.pending, ...bytes]) : bytes
    let cut = all.length
    // Step back over a trailing, incomplete UTF-8 sequence.
    for (let back = 1; back <= 3 && back <= all.length; back++) {
      const byte = all[all.length - back]!
      if ((byte & 0xc0) === 0x80) continue
      const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
      if (need > back) cut = all.length - back
      break
    }
    this.pending = [...all.subarray(cut)]
    this.push(utf8Decode(all.subarray(0, cut)))
  }

  /** The segments received, in time order. Throws if the stream broke off before it was done. */
  finish(): DiarizedSegment[] {
    if (this.buffer.trim()) this.event(this.buffer)
    this.buffer = ''
    if (!this.done) throw new ProviderError('The speaker service stopped before it finished')
    return [...this.segments.values()].sort(byTime)
  }

  private event(block: string): void {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data || data === '[DONE]') {
      if (data === '[DONE]') this.done = true
      return
    }
    let event: Record<string, unknown>
    try {
      event = JSON.parse(data) as Record<string, unknown>
    } catch {
      return
    }
    switch (event.type) {
      case 'transcript.text.segment': {
        const segment = toSegment(event)
        if (!segment) return
        const id = typeof event.id === 'string' && event.id ? event.id : `#${this.count++}`
        if (!this.segments.has(id)) this.onSegment?.(segment)
        this.segments.set(id, segment)
        return
      }
      case 'transcript.text.done':
        this.done = true
        return
      case 'error': {
        const error = event.error as { message?: unknown } | undefined
        const message = typeof error?.message === 'string' ? error.message : typeof event.message === 'string' ? event.message : 'unknown error'
        throw new ProviderError(`The speaker service failed: ${message}`)
      }
    }
  }
}

/** Decodes UTF-8 without `TextDecoder`, which not every JavaScript engine the core runs in has. */
export function utf8Decode(bytes: Uint8Array): string {
  let out = ''
  for (let index = 0; index < bytes.length; ) {
    const byte = bytes[index]!
    const need = byte >= 0xf0 ? 3 : byte >= 0xe0 ? 2 : byte >= 0xc0 ? 1 : 0
    let code = need === 0 ? byte : byte & (0x3f >> need)
    // A stray continuation byte (10xxxxxx) cannot start a character.
    let valid = need > 0 || byte < 0x80
    for (let extra = 1; extra <= need; extra++) {
      const next = bytes[index + extra]
      if (next === undefined || (next & 0xc0) !== 0x80) {
        valid = false
        break
      }
      code = (code << 6) | (next & 0x3f)
    }
    if (!valid) {
      out += '\ufffd'
      index++
      continue
    }
    out += String.fromCodePoint(code)
    index += need + 1
  }
  return out
}

function multipart(
  fields: [name: string, value: string][],
  audio: Uint8Array,
  filename: string,
  mimeType: string,
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  let boundary = '----vocalis-speakers-'
  while (boundary.length < 48) boundary += Math.floor(Math.random() * 0x100000000).toString(16)
  const encoder = new TextEncoder()
  const safeName = filename.replace(/["\r\n]/g, '')
  const parts: Uint8Array[] = []
  for (const [name, value] of fields) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(
    encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mimeType}\r\n\r\n`),
    audio,
    encoder.encode(`\r\n--${boundary}--\r\n`),
  )
  const body = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.length
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}
