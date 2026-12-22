import type { RealtimeConnect } from '@undertone/core/streaming'

/**
 * React Native's WebSocket, as far as the realtime client needs it. Its constructor takes a third,
 * non-standard argument, `{ headers }`, which the native side sends with the upgrade request (iOS:
 * `RCTWebSocketModule` puts them on the `NSURLRequest`; Android: `WebSocketModule` adds them to
 * the OkHttp request). That is how the `Authorization: Bearer …` header reaches OpenAI's realtime
 * endpoint: no subprotocol tricks and no ephemeral-token server are needed.
 */
export interface NativeSocket {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
  /** React Native sends an `ArrayBuffer` as a binary frame. */
  send(data: string | ArrayBuffer): void
  close(code?: number, reason?: string): void
}

export type NativeSocketConstructor = new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => NativeSocket

/** The bytes of a view as an `ArrayBuffer` of their own (a view may cover part of a larger buffer). */
function ownBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  return copy.buffer
}

/**
 * The upgrade's HTTP status, when the native error names one. OkHttp says "Expected HTTP 101
 * response but was '401 Unauthorized'"; SocketRocket says "Received bad response code from server:
 * 401". The client does not reconnect after a 401, 403 or 404.
 */
export function upgradeStatus(message: string): number | undefined {
  const match = /(?:but was '|response code from server:?\s*|\bHTTP\/\d(?:\.\d)?\s+)(\d{3})\b/i.exec(message)
  const status = match?.[1] ? Number(match[1]) : NaN
  return Number.isFinite(status) && status >= 300 ? status : undefined
}

const FAILED = 'The live transcription connection failed'
/** How long to wait for the `close` that carries an error's details. */
const CLOSE_AFTER_ERROR_MS = 1_000

/**
 * A `RealtimeConnect` on React Native's WebSocket (or `Socket`, for tests).
 *
 * A refused or failed connection comes as an `error` event with no message, followed at once by
 * a `close` with code 1006 whose `reason` is the native message (React Native 0.88,
 * `Libraries/WebSocket/WebSocket.js`, `websocketFailed`). So the failure is reported from that
 * `close`, where the HTTP status can be read, and only from the `error` if no `close` follows.
 */
export function nativeRealtimeConnect(Socket: NativeSocketConstructor = globalThis.WebSocket as unknown as NativeSocketConstructor): RealtimeConnect {
  return (request, handlers) => {
    const socket = new Socket(request.url, request.protocols?.length ? request.protocols : null, { headers: request.headers ?? {} })
    let closed = false
    /** Set once `error` has fired: the message it had, if any. */
    let errorMessage: string | null = null
    let waiting: ReturnType<typeof setTimeout> | null = null
    const fail = (message: string): void => {
      if (closed) return
      closed = true
      if (waiting) clearTimeout(waiting)
      const status = upgradeStatus(message)
      handlers.onError(status === undefined ? { message } : { message, status })
    }
    socket.onopen = () => handlers.onOpen()
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') handlers.onMessage(event.data)
    }
    socket.onerror = (event) => {
      if (closed || errorMessage !== null) return
      errorMessage = event.message ?? ''
      waiting = setTimeout(() => fail(errorMessage || FAILED), CLOSE_AFTER_ERROR_MS)
    }
    socket.onclose = (event) => {
      if (closed) return
      const reason = event.reason ?? ''
      const code = event.code ?? 1006
      if (errorMessage !== null || (code === 1006 && upgradeStatus(reason) !== undefined)) {
        // Whichever names the HTTP status, else whichever says anything.
        const candidates = [reason, errorMessage ?? ''].filter(Boolean)
        fail(candidates.find((message) => upgradeStatus(message) !== undefined) ?? candidates[0] ?? FAILED)
        return
      }
      closed = true
      handlers.onClose(code, reason)
    }
    return {
      send: (data) => socket.send(typeof data === 'string' ? data : ownBuffer(data)),
      close: () => {
        closed = true
        if (waiting) clearTimeout(waiting)
        try {
          socket.close()
        } catch {
          // Already closed.
        }
      },
    }
  }
}
