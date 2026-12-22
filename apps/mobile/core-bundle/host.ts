// What the keyboard's Swift code provides to the bundle, as the global `UndertoneHost`, before
// evaluating it (targets/ios/keyboard/Core/CoreRuntime.swift). Networking, timers and logging
// stay native; the bundle holds the logic.

export interface HostRequest {
  url: string
  method: string
  headers: Record<string, string>
  /** UTF-8 text. Binary uploads (the audio) never pass through JavaScript. */
  body?: string
  timeoutMs: number
}

export type HostResponse =
  | { status: number; headers: Record<string, string>; body: string }
  | { error: string; offline?: boolean }

export interface UndertoneHost {
  /** Starts a request; `callback` gets a `HostResponse` as JSON. Returns an id for `cancel`. */
  fetch(requestJson: string, callback: (responseJson: string) => void): number
  cancelFetch(id: number): void
  setTimeout(callback: () => void, ms: number): number
  clearTimeout(id: number): void
  log(message: string): void
}

export function host(): UndertoneHost {
  const value = (globalThis as { UndertoneHost?: UndertoneHost }).UndertoneHost
  if (!value) throw new Error('UndertoneHost is missing: the keyboard must define it before loading the core bundle')
  return value
}
