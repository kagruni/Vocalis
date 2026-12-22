import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { PcmBuffer, encodeWav } from '../src/audio'
import {
  ChatEndpointModel,
  CHAT_PROVIDERS,
  ClaudeModel,
  ProviderError,
  claudeHttpTransport,
  providerInfo,
  transcribe,
  type ClaudeHttpOptions,
  type Fetch,
} from '../src/providers'

interface Captured {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: Buffer
}

let server: Server
let baseUrl: string
let requests: Captured[] = []
type Reply = { status: number; body: unknown; headers?: Record<string, string> }
let respond: (request: Captured) => Reply = () => ({ status: 200, body: {} })

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const captured: Captured = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      }
      requests.push(captured)
      const { status, body, headers } = respond(captured)
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      res.end(JSON.stringify(body))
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
  respond = () => ({ status: 200, body: {} })
})

describe('encodeWav', () => {
  it('writes a valid 16 kHz mono 16-bit header followed by the samples', () => {
    const bytes = encodeWav(Int16Array.from([0, 1000, -1000, 32767]))
    // A plain byte array, so it works where Node's Buffer does not exist.
    expect(Buffer.isBuffer(bytes)).toBe(false)
    const wav = Buffer.from(bytes)
    expect(wav.length).toBe(44 + 8)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + 8)
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ')
    expect(wav.readUInt16LE(20)).toBe(1) // PCM
    expect(wav.readUInt16LE(22)).toBe(1) // mono
    expect(wav.readUInt32LE(24)).toBe(16_000)
    expect(wav.readUInt32LE(28)).toBe(32_000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.toString('ascii', 36, 40)).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(8)
    expect(wav.readInt16LE(46)).toBe(1000)
    expect(wav.readInt16LE(48)).toBe(-1000)
    expect(wav.readInt16LE(50)).toBe(32767)
  })
})

describe('PcmBuffer', () => {
  it('concatenates chunks and measures duration and loudness', () => {
    const buffer = new PcmBuffer()
    buffer.append(new Int16Array(8000)) // half a second of silence
    buffer.append(new Int16Array(8000).fill(16384)) // half a second at half scale
    buffer.append(new Int16Array(0))
    const audio = buffer.finish()
    expect(audio.pcm.length).toBe(16_000)
    expect(audio.durationMs).toBe(1000)
    expect(audio.peakLevel).toBeCloseTo(0.5, 2)
    expect(audio.pcm[7999]).toBe(0)
    expect(audio.pcm[8000]).toBe(16384)
  })

  it('reports silence as silence', () => {
    const buffer = new PcmBuffer()
    buffer.append(new Int16Array(4000))
    expect(buffer.finish().peakLevel).toBe(0)
  })
})

describe('transcribe', () => {
  const wav = encodeWav(new Int16Array(160))

  it('posts multipart audio with the model, language and glossary', async () => {
    respond = () => ({ status: 200, body: { text: 'hello world', language: 'english' } })
    const result = await transcribe({
      baseUrl: `${baseUrl}/v1/`,
      apiKey: 'sk-test',
      model: 'whisper-large-v3-turbo',
      wav,
      language: 'en',
      vocabulary: ['Kubernetes', 'kubectl'],
    })
    expect(result).toEqual({ text: 'hello world', language: 'english' })

    const [request] = requests
    expect(request?.method).toBe('POST')
    expect(request?.url).toBe('/v1/audio/transcriptions')
    expect(request?.headers.authorization).toBe('Bearer sk-test')
    expect(request?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
    const body = request!.body.toString('latin1')
    expect(body).toContain('name="file"; filename="audio.wav"')
    expect(body).toContain('Content-Type: audio/wav')
    expect(body).toContain('RIFF')
    expect(body).toMatch(/name="model"\r\n\r\nwhisper-large-v3-turbo/)
    expect(body).toMatch(/name="language"\r\n\r\nen/)
    expect(body).toMatch(/name="prompt"\r\n\r\nKubernetes, kubectl/)
    expect(body).toMatch(/name="response_format"\r\n\r\nverbose_json/)
  })

  it('omits the key, language and prompt when there are none', async () => {
    respond = () => ({ status: 200, body: { text: 'ok' } })
    const result = await transcribe({ baseUrl, apiKey: null, model: 'm', wav, language: 'auto', vocabulary: [] })
    expect(result).toEqual({ text: 'ok', language: null })
    expect(requests[0]?.headers.authorization).toBeUndefined()
    const body = requests[0]!.body.toString('latin1')
    expect(body).not.toContain('name="language"')
    expect(body).not.toContain('name="prompt"')
  })

  it('explains a rejected key', async () => {
    respond = () => ({ status: 401, body: { error: { message: 'Invalid API key' } } })
    const failure = transcribe({ baseUrl, apiKey: 'bad', model: 'm', wav, language: 'auto', vocabulary: [] })
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toThrow(/^The transcription service rejected the API key$/)
  })

  it('keeps a long-winded service error short', async () => {
    respond = () => ({
      status: 400,
      body: { error: { message: `Audio file is too short. ${'Please see the documentation for details. '.repeat(20)}` } },
    })
    await expect(
      transcribe({ baseUrl, apiKey: 'k', model: 'm', wav, language: 'auto', vocabulary: [] }),
    ).rejects.toThrow(/^The transcription service returned an error \(400\): Audio file is too short\.$/)
  })

  it('explains an unreachable server', async () => {
    await expect(
      transcribe({ baseUrl: 'http://127.0.0.1:1', apiKey: null, model: 'm', wav, language: 'auto', vocabulary: [] }),
    ).rejects.toThrow('Could not reach The transcription service at http://127.0.0.1:1')
  })

  it('propagates cancellation as-is', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(
      transcribe({ baseUrl, apiKey: null, model: 'm', wav, language: 'auto', vocabulary: [], signal: abort.signal }),
    ).rejects.not.toBeInstanceOf(ProviderError)
  })
})

describe('ChatEndpointModel', () => {
  it('sends the system and user prompts and returns the reply', async () => {
    respond = () => ({ status: 200, body: { choices: [{ message: { content: 'Cleaned.' } }] } })
    const model = new ChatEndpointModel(`${baseUrl}/v1`, 'llama-3.3-70b', 'key')
    expect(await model.complete({ system: 'SYS', user: 'USER' })).toBe('Cleaned.')

    const [request] = requests
    expect(request?.url).toBe('/v1/chat/completions')
    expect(request?.headers.authorization).toBe('Bearer key')
    expect(JSON.parse(request!.body.toString())).toEqual({
      model: 'llama-3.3-70b',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'USER' },
      ],
    })
  })

  it('sends a picture alongside the text when there is one', async () => {
    respond = () => ({ status: 200, body: { choices: [{ message: { content: 'A terminal.' } }] } })
    const model = new ChatEndpointModel(baseUrl, 'vision-model', null)
    await model.complete({ system: 'SYS', user: 'What is this?', image: { mediaType: 'image/jpeg', base64: 'AAAA' } })
    expect(JSON.parse(requests[0]!.body.toString()).messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
        { type: 'text', text: 'What is this?' },
      ],
    })
  })

  it('carries a conversation', async () => {
    respond = () => ({ status: 200, body: { choices: [{ message: { content: 'Thursday.' } }] } })
    const model = new ChatEndpointModel(baseUrl, 'm', null)
    const turns = [
      { role: 'user' as const, content: 'When?' },
      { role: 'assistant' as const, content: 'Soon.' },
      { role: 'user' as const, content: 'Which day?' },
    ]
    expect(await model.chat('SYS', turns)).toBe('Thursday.')
    expect(JSON.parse(requests[0]!.body.toString()).messages).toEqual([{ role: 'system', content: 'SYS' }, ...turns])
  })

  it('rejects a reply with no text and reports rate limits', async () => {
    const model = new ChatEndpointModel(baseUrl, 'm', null)
    respond = () => ({ status: 200, body: { choices: [] } })
    await expect(model.complete({ system: 's', user: 'u' })).rejects.toThrow('returned no text')
    respond = () => ({ status: 429, body: { error: 'slow down' } })
    await expect(model.complete({ system: 's', user: 'u' })).rejects.toThrow(
      'The cleanup model is rate limiting requests: slow down',
    )
  })

  it('reports a missing required hosted key before making a request', async () => {
    const model = new ChatEndpointModel(baseUrl, 'm', null, {
      service: 'OpenAI cleanup model',
      missingKeyMessage: 'Add an OpenAI API key in Settings',
    })
    await expect(model.complete({ system: 's', user: 'u' })).rejects.toThrow('Add an OpenAI API key in Settings')
    expect(requests).toHaveLength(0)
  })

  it('names the provider when a cleanup key is rejected', async () => {
    respond = () => ({ status: 401, body: { error: { message: 'Invalid API key' } } })
    const model = new ChatEndpointModel(baseUrl, 'm', 'bad', { service: 'OpenAI cleanup model' })
    await expect(model.complete({ system: 's', user: 'u' })).rejects.toThrow('OpenAI cleanup model rejected the API key')
  })
})

describe('hosted model catalogs', () => {
  it('only uses current chat defaults and keeps provider-specific choices', () => {
    expect(CHAT_PROVIDERS.openai.defaultModel).toBe('gpt-6.2-sol')
    expect(CHAT_PROVIDERS.openai.models.map((model) => model.id)).toEqual(
      expect.arrayContaining(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']),
    )
    expect(CHAT_PROVIDERS.groq.defaultModel).toBe('openai/gpt-oss-20b')
    expect(CHAT_PROVIDERS.groq.models.map((model) => model.id)).toEqual(
      expect.arrayContaining(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']),
    )
    expect(CHAT_PROVIDERS.xai.baseUrl).toBe('https://api.grok.com/v1')
    expect(providerInfo('mistral').fileModels.map((model) => model.id)).toEqual(
      expect.arrayContaining(['voxtral-mini-transcribe-3-0', 'voxtral-small-transcribe-latest']),
    )
    expect(providerInfo('openai').fileModels.map((model) => model.id)).toContain('gpt-4o-transcribe-diarize')
  })
})

describe('ClaudeModel', () => {
  const message = (overrides: Record<string, unknown> = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Hello there.' },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...overrides,
  })

  const claude = (model: string, options: ClaudeHttpOptions = {}): ClaudeModel =>
    new ClaudeModel(model, claudeHttpTransport({ apiKey: 'k', baseUrl, ...options }))

  it('asks for a shallow, cacheable completion with server-side refusal fallback', async () => {
    respond = () => ({ status: 200, body: message() })
    const text = await claude('claude-opus-5-5', { apiKey: 'sk-ant-test' }).complete({ system: 'SYS', user: 'USER' })
    expect(text).toBe('Hello there.')

    const [request] = requests
    expect(request?.url).toMatch(/^\/v1\/messages/)
    expect(request?.headers['x-api-key']).toBe('sk-ant-test')
    expect(request?.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    const body = JSON.parse(request!.body.toString())
    expect(body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      system: [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'USER' }],
    })
    expect(body).not.toHaveProperty('thinking')
    expect(body).not.toHaveProperty('betas')
  })

  it('sends a picture as an image block ahead of the question', async () => {
    respond = () => ({ status: 200, body: message() })
    await claude('claude-opus-5-5').complete(
      { system: 'SYS', user: 'What is this?', image: { mediaType: 'image/jpeg', base64: 'AAAA' } },
      { effort: 'medium' },
    )
    const body = JSON.parse(requests[0]!.body.toString())
    expect(body.output_config).toEqual({ effort: 'medium' })
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
          { type: 'text', text: 'What is this?' },
        ],
      },
    ])
  })

  it('carries a conversation with the system prompt cached', async () => {
    respond = () => ({ status: 200, body: message() })
    const turns = [
      { role: 'user' as const, content: 'When?' },
      { role: 'assistant' as const, content: 'Soon.' },
      { role: 'user' as const, content: 'Which day?' },
    ]
    await claude('claude-opus-5-5').chat('MEETING MATERIAL', turns)
    const body = JSON.parse(requests[0]!.body.toString())
    expect(body.messages).toEqual(turns)
    expect(body.system).toEqual([{ type: 'text', text: 'MEETING MATERIAL', cache_control: { type: 'ephemeral' } }])
  })

  it('leaves the fallback off for a model that has none', async () => {
    respond = () => ({ status: 200, body: message({ model: 'claude-haiku-5-5' }) })
    await claude('claude-haiku-5-5').complete({ system: 's', user: 'u' })
    expect(JSON.parse(requests[0]!.body.toString())).not.toHaveProperty('fallbacks')
    expect(requests[0]?.headers['anthropic-beta'] ?? '').not.toContain('server-side-fallback')
  })

  it('treats a refusal as a failure rather than as text', async () => {
    respond = () => ({
      status: 200,
      body: message({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null } }),
    })
    await expect(claude('claude-opus-5-5').complete({ system: 's', user: 'u' })).rejects.toThrow(
      'Claude declined to process this text',
    )
  })

  it('explains a rejected key', async () => {
    respond = () => ({
      status: 401,
      body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
    })
    const failure = claude('claude-opus-5-5', { apiKey: 'bad' }).complete({ system: 's', user: 'u' })
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toThrow('Anthropic rejected the API key')
  })

  it('sends the API version and, without a key, a bearer token', async () => {
    respond = () => ({ status: 200, body: message() })
    await claude('claude-haiku-5-5', { apiKey: null, authToken: 'tok' }).complete({ system: 's', user: 'u' })
    expect(requests[0]?.headers['anthropic-version']).toBe('2023-06-01')
    expect(requests[0]?.headers.authorization).toBe('Bearer tok')
    expect(requests[0]?.headers['x-api-key']).toBeUndefined()
  })

  it('retries an overloaded API once, as long as it asks', async () => {
    let calls = 0
    respond = () =>
      ++calls === 1
        ? { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, headers: { 'retry-after-ms': '5' } }
        : { status: 200, body: message() }
    expect(await claude('claude-opus-5-5').complete({ system: 's', user: 'u' })).toBe('Hello there.')
    expect(requests).toHaveLength(2)
  })

  it('does not retry a bad request, and words it like the SDK', async () => {
    respond = () => ({ status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } } })
    await expect(claude('claude-opus-5-5').complete({ system: 's', user: 'u' })).rejects.toThrow(
      'Anthropic returned an error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"bad"}}',
    )
    expect(requests).toHaveLength(1)
  })

  it('gives up after one retry and explains rate limits and unknown models', async () => {
    respond = () => ({ status: 429, body: {}, headers: { 'retry-after-ms': '5' } })
    await expect(claude('claude-opus-5-5').complete({ system: 's', user: 'u' })).rejects.toThrow(
      'Anthropic is rate limiting requests',
    )
    expect(requests).toHaveLength(2)
    respond = () => ({ status: 404, body: {} })
    await expect(claude('claude-nope').complete({ system: 's', user: 'u' })).rejects.toThrow(
      'Anthropic did not recognise the model',
    )
  })

  it('explains an unreachable API and a slow one', async () => {
    await expect(
      claude('claude-opus-5-5', { baseUrl: 'http://127.0.0.1:1', maxRetries: 0 }).complete({ system: 's', user: 'u' }),
    ).rejects.toThrow('Could not reach the Anthropic API')
    const never: Fetch = (_url, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
    await expect(
      claude('claude-opus-5-5', { fetch: never, maxRetries: 0 }).complete({ system: 's', user: 'u' }, { timeoutMs: 20 }),
    ).rejects.toThrow('Claude took too long to respond')
  })

  it('propagates cancellation as-is', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(
      claude('claude-opus-5-5').complete({ system: 's', user: 'u' }, { signal: abort.signal }),
    ).rejects.not.toBeInstanceOf(ProviderError)
    expect(requests).toHaveLength(0)
  })

  it('goes through a fetch the host supplies', async () => {
    const seen: string[] = []
    const hostFetch: Fetch = async (url, init) => {
      seen.push(url)
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => message(), text: async () => '' }
    }
    expect(await claude('claude-opus-5-5', { fetch: hostFetch, baseUrl: 'https://example.test/' }).complete({ system: 's', user: 'u' })).toBe('Hello there.')
    expect(seen).toEqual(['https://example.test/v1/messages?beta=true'])
    expect(requests).toHaveLength(0)
  })
})
