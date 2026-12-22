// Helpers any provider module may use: multipart bodies, a request wrapper that turns failures
// into messages fit for the user, socket URLs and PCM bytes. Pure TypeScript (no `URL`, no
// `Buffer`): the iOS keyboard runs this in a bare JavaScriptCore context.

import type { StreamOpenOptions, StreamingTranscriber, TranscriptStream } from '../../streaming/types'
import { ProviderError, errorFromResponse } from '../errors'
import { globalFetch, withTimeout, type Fetch, type HttpRequestInit, type HttpResponse } from '../http'

/** One file in a multipart body. */
export interface MultipartFile {
  /** The form field. Defaults to `file`. */
  field?: string
  /** Defaults to `audio.wav`. */
  filename?: string
  /** Defaults to `audio/wav`. */
  contentType?: string
  data: Uint8Array
}

/**
 * Builds a multipart body as one buffer. `fetch` would stream a `FormData` body, and a streamed
 * upload that is cancelled part-way raises a stray error inside the HTTP client.
 */
export function encodeMultipart(
  fields: [name: string, value: string][],
  file: MultipartFile,
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `----vocalis${randomHex(32)}`
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  for (const [name, value] of fields) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? 'file'}"; filename="${file.filename ?? 'audio.wav'}"\r\nContent-Type: ${file.contentType ?? 'audio/wav'}\r\n\r\n`,
    ),
    file.data,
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

/** Only has to be unlikely to occur in the audio, not unguessable. */
function randomHex(length: number): string {
  let out = ''
  while (out.length < length) out += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0')
  return out.slice(0, length)
}

/**
 * Makes one HTTP request and returns the successful response. A network failure becomes
 * "Could not reach <service> at <baseUrl>", an HTTP error a `ProviderError` from
 * `errorFromResponse`; cancelling through `signal` rethrows the abort as it is.
 */
export async function providerRequest(
  options: { service: string; baseUrl: string; signal?: AbortSignal; fetch?: Fetch; timeoutMs?: number },
  url: string,
  init: Omit<HttpRequestInit, 'signal'>,
): Promise<HttpResponse> {
  options.signal?.throwIfAborted()
  let response: HttpResponse
  try {
    response = await (options.fetch ?? globalFetch)(url, { ...init, signal: withTimeout(options.signal, options.timeoutMs ?? 60_000) })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new ProviderError(`Could not reach ${options.service} at ${options.baseUrl}`)
  }
  if (!response.ok) throw await errorFromResponse(options.service, response)
  return response
}

/** `null` for `auto`, else the ISO 639-1 code. */
export function languageOrNull(language: string): string | null {
  return language === 'auto' || !language.trim() ? null : language.trim()
}

/**
 * A WebSocket URL from a REST base URL and a path: `https://api.x.ai/v1` + `realtime` →
 * `wss://api.x.ai/v1/realtime`. A path starting with `/` replaces the base URL's path.
 */
export function socketUrl(baseUrl: string, path: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  const socketBase = trimmed.replace(/^http(s?):\/\//i, (_match, secure: string) => (secure ? 'wss://' : 'ws://'))
  if (path.startsWith('/')) {
    const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(socketBase)?.[0] ?? socketBase
    return `${origin}${path}`
  }
  return `${socketBase}/${path}`
}

/** PCM16 samples as little-endian bytes, for services that take raw audio in binary frames. */
export function pcm16Bytes(pcm: Int16Array): Uint8Array {
  const bytes = new Uint8Array(pcm.length * 2)
  for (let i = 0; i < pcm.length; i++) {
    const sample = pcm[i] as number
    bytes[i * 2] = sample & 0xff
    bytes[i * 2 + 1] = (sample >> 8) & 0xff
  }
  return bytes
}

/** A `StreamingTranscriber` from a function that starts one stream. */
export function streamingTranscriber(start: (options: StreamOpenOptions) => TranscriptStream): StreamingTranscriber {
  return {
    start,
    open: (options) => Promise.resolve(start(options)),
  }
}

/** Waits `ms`, or rejects as soon as `signal` aborts (for polling a job). */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}
