// The only host globals the core may touch: a few web-standard APIs that browsers, Node,
// Hermes and JavaScriptCore hosts all provide (or the app polyfills). Declared by hand, in the
// narrowest form the code needs, because the core compiles without DOM or Node typings.
//
// This file is part of the core's own type check only. Apps that import the core see their
// platform's full declarations instead, which these are compatible with.

interface AbortSignal {
  readonly aborted: boolean
  readonly reason: unknown
  throwIfAborted(): void
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

declare var AbortSignal: {
  prototype: AbortSignal
  /** Missing from some JavaScript engines; see `timeoutSignal`. */
  timeout?(milliseconds: number): AbortSignal
  /** Missing from some JavaScript engines; see `anySignal`. */
  any?(signals: AbortSignal[]): AbortSignal
}

interface AbortController {
  readonly signal: AbortSignal
  abort(reason?: unknown): void
}

declare var AbortController: {
  prototype: AbortController
  new (): AbortController
}

interface TextEncoder {
  encode(input?: string): Uint8Array
}

declare var TextEncoder: {
  prototype: TextEncoder
  new (): TextEncoder
}

declare function setTimeout(callback: () => void, ms?: number): unknown
declare function clearTimeout(handle: unknown): void

/** Used only through `globalFetch`; provider clients also accept a `fetch` of their own. */
declare function fetch(
  url: string,
  init: import('./providers/http').HttpRequestInit,
): Promise<import('./providers/http').HttpResponse>
