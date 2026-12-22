import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ClaudeModel, ProviderError } from '@undertone/core/providers'
import { claudeTransport } from '../src/main/providers/claudeSdk'

// The core's own tests cover the request and response handling; these check the desktop's
// choice of transport and that the SDK route reports failures in the same words.

interface Captured {
  url: string
  headers: IncomingHttpHeaders
  body: Record<string, unknown>
}

let server: Server
let baseUrl: string
let requests: Captured[] = []
let reply: { status: number; body: unknown } = { status: 200, body: {} }

const message = {
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text: 'Hello there.' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5 },
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      requests.push({ url: req.url ?? '', headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') })
      res.writeHead(reply.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

afterEach(() => {
  requests = []
  reply = { status: 200, body: {} }
})

/** The SDK reads its settings from the process environment, so set them there for the duration. */
async function withEnv<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  Object.assign(process.env, values)
  try {
    return await run()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('claudeTransport', () => {
  it('uses a saved key directly, honouring ANTHROPIC_BASE_URL', async () => {
    reply = { status: 200, body: message }
    const model = new ClaudeModel('claude-opus-5-5', claudeTransport('sk-saved', { ANTHROPIC_BASE_URL: baseUrl }))
    expect(await model.complete({ system: 'SYS', user: 'USER' })).toBe('Hello there.')
    expect(requests[0]?.headers['x-api-key']).toBe('sk-saved')
    expect(requests[0]?.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
  })

  it('without a saved key, lets the SDK find credentials and sends the same request', async () => {
    reply = { status: 200, body: message }
    const text = await withEnv({ ANTHROPIC_API_KEY: 'sk-from-env', ANTHROPIC_BASE_URL: baseUrl }, () =>
      new ClaudeModel('claude-opus-5-5', claudeTransport(null)).complete({ system: 'SYS', user: 'USER' }),
    )
    expect(text).toBe('Hello there.')
    const [request] = requests
    expect(request?.url).toMatch(/^\/v1\/messages/)
    expect(request?.headers['x-api-key']).toBe('sk-from-env')
    expect(request?.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(request?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      system: [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'USER' }],
    })
    expect(request?.body).not.toHaveProperty('betas')
  })

  it('names the environment variable when the server rejects a key taken from it', async () => {
    reply = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }
    const failure = withEnv({ ANTHROPIC_API_KEY: 'bad', ANTHROPIC_BASE_URL: baseUrl }, () =>
      new ClaudeModel('claude-opus-5-5', claudeTransport(null)).complete({ system: 's', user: 'u' }),
    )
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toThrow(
      'The server in ANTHROPIC_BASE_URL rejected the key from the ANTHROPIC_API_KEY environment variable; save a Claude key in Settings → Models & keys',
    )
  })

  it('reports other SDK failures in the same words as the fetch client', async () => {
    reply = { status: 404, body: { type: 'error', error: { type: 'not_found_error', message: 'model: nope' } } }
    const failure = new ClaudeModel('claude-opus-5-5', claudeTransport(null, { ANTHROPIC_API_KEY: 'sk', ANTHROPIC_BASE_URL: baseUrl })).complete({
      system: 's',
      user: 'u',
    })
    await expect(failure).rejects.toThrow('Anthropic did not recognise the model')
  })
})
