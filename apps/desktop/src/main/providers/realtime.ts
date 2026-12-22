import WebSocket from 'ws'
import type { RealtimeConnect } from '@undertone/core/streaming'

/**
 * The socket for live transcription. The protocols live in `@undertone/core` (one per provider);
 * this is only the transport. `ws` rather than Node's own WebSocket, because services want their
 * key in a header. Strings go as text frames, bytes as binary frames.
 */
export const wsConnect: RealtimeConnect = ({ url, headers, protocols }, handlers) => {
  const socket = new WebSocket(url, protocols ?? [], { headers: headers ?? {}, handshakeTimeout: 10_000 })
  let failed = false
  socket.on('open', () => handlers.onOpen())
  socket.on('message', (data, isBinary) => {
    if (!isBinary) handlers.onMessage(data.toString())
  })
  socket.on('unexpected-response', (_request, response) => {
    failed = true
    const status = response.statusCode ?? 0
    handlers.onError({ message: upgradeRefused(status), status })
    response.resume()
    socket.terminate()
  })
  socket.on('error', (error) => {
    if (failed) return
    failed = true
    handlers.onError({ message: `Could not reach the live transcription service (${error.message})` })
  })
  socket.on('close', (code, reason) => {
    if (!failed) handlers.onClose(code, reason.toString())
  })
  return {
    send: (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
    },
    close: () => {
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
      else if (socket.readyState === WebSocket.OPEN) socket.close(1000)
    },
  }
}

function upgradeRefused(status: number): string {
  if (status === 401 || status === 403) return 'The live transcription service rejected the API key'
  if (status === 404) return 'The live transcription service is not available at this address'
  if (status === 429) return 'The live transcription service is rate limiting requests'
  return `The live transcription service refused the connection (${status})`
}
