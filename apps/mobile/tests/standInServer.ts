import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Received {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: Buffer
}

/**
 * A local stand-in for the speech and language model services, so request shapes can be checked
 * without calling a real provider. Answers like OpenAI and Anthropic do.
 */
export async function startStandIn(options: { status?: number; transcript?: string; reply?: string } = {}): Promise<{
  url: string
  requests: Received[]
  close(): Promise<void>
}> {
  const requests: Received[] = []
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const received = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks) }
      requests.push(received)
      response.setHeader('content-type', 'application/json')
      if (options.status && options.status >= 400) {
        response.statusCode = options.status
        response.end(JSON.stringify({ error: { message: 'Stand-in refused this request.' } }))
        return
      }
      if (received.url.endsWith('/audio/transcriptions')) {
        response.end(JSON.stringify({ text: options.transcript ?? 'hello from the stand-in', language: 'en' }))
      } else if (received.url.includes('/v1/messages')) {
        response.end(JSON.stringify({ content: [{ type: 'text', text: options.reply ?? 'ready' }], stop_reason: 'end_turn' }))
      } else if (received.url.endsWith('/chat/completions')) {
        response.end(JSON.stringify({ choices: [{ message: { content: options.reply ?? 'ready' } }] }))
      } else {
        response.statusCode = 404
        response.end('{}')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}
