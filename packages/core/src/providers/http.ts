/**
 * The slice of the web `fetch` API that the provider clients use. Each client takes an optional
 * `fetch` of this shape, so a host without a global `fetch`, or one that wants its own
 * networking, can supply it. By default the global `fetch` is used.
 */
export interface HttpRequestInit {
  method: string
  headers: Record<string, string>
  body?: string | Uint8Array<ArrayBuffer>
  signal?: AbortSignal
}

export interface HttpResponse {
  readonly ok: boolean
  readonly status: number
  readonly headers: { get(name: string): string | null }
  json(): Promise<unknown>
  text(): Promise<string>
  /**
   * The body as it arrives, where the host's `fetch` offers it (web streams). Only read by
   * clients that consume server-sent events; the others use `json()` or `text()`.
   */
  readonly body?: { getReader(): ByteStreamReader } | null
}

/** The part of a web `ReadableStreamDefaultReader` of bytes that streamed responses are read with. */
export interface ByteStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
  releaseLock?(): void
}

export type Fetch = (url: string, init: HttpRequestInit) => Promise<HttpResponse>

/** The host's global `fetch`, looked up at call time so it can be swapped after start-up. */
export const globalFetch: Fetch = (url, init) => fetch(url, init)

/**
 * A signal that aborts after `ms`. `AbortSignal.timeout` where the runtime has it, a timer
 * otherwise.
 */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  const controller = new AbortController()
  setTimeout(() => controller.abort(new Error('The operation timed out')), ms)
  return controller.signal
}

/** A signal that aborts as soon as any of `signals` does. */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals)
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

/** Joins a caller's cancellation signal with a deadline. */
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const deadline = timeoutSignal(ms)
  return signal ? anySignal([signal, deadline]) : deadline
}

export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}
