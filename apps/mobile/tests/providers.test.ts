import { afterEach, describe, expect, it } from 'vitest'
import { encodeWav } from '@undertone/core/audio'
import { createProviders } from '../src/lib/providers'
import { applySettingsPatch, defaultMobileSettings, type MobileSettings } from '../src/lib/settings'
import { startStandIn } from './standInServer'

let server: Awaited<ReturnType<typeof startStandIn>> | null = null
afterEach(async () => {
  await server?.close()
  server = null
})

function settingsFor(url: string, patch: Parameters<typeof applySettingsPatch>[1] = {}): MobileSettings {
  return applySettingsPatch(
    applySettingsPatch(defaultMobileSettings(), {
      transcription: { provider: 'openai', baseUrl: `${url}/v1`, model: 'speech-model' },
      cleanup: { enabled: true, provider: 'openai-compatible', baseUrl: `${url}/v1`, model: 'chat-model' },
    }),
    patch,
  )
}

describe('providers', () => {
  it('uploads a WAV with the model, language and glossary, authorised with the speech key', async () => {
    server = await startStandIn({ transcript: 'it works' })
    const providers = createProviders(settingsFor(server.url), { transcription: 'sk-speech', cleanup: null })
    const result = await providers.transcribe({ wav: encodeWav(new Int16Array(1600)), language: 'de', vocabulary: ['Undertone', 'Siobhán'] })

    expect(result.text).toBe('it works')
    const request = server.requests[0]!
    expect(request.url).toBe('/v1/audio/transcriptions')
    expect(request.headers.authorization).toBe('Bearer sk-speech')
    expect(request.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
    const body = request.body.toString('latin1')
    expect(body).toContain('name="model"\r\n\r\nspeech-model')
    expect(body).toContain('name="language"\r\n\r\nde')
    expect(body).toContain('Undertone, Siob')
    expect(body).toContain('Content-Type: audio/wav')
    expect(request.body.includes(Buffer.from('RIFF'))).toBe(true)
  })

  it('refuses to call a hosted speech service without a key', async () => {
    const providers = createProviders(defaultMobileSettings(), { transcription: null, cleanup: null })
    await expect(providers.transcribe({ wav: new Uint8Array(44), language: 'auto', vocabulary: [] })).rejects.toThrow(/speech-to-text API key/)
  })

  it('lets a self-hosted speech server run without a key', async () => {
    server = await startStandIn()
    const providers = createProviders(settingsFor(server.url, { transcription: { provider: 'custom' } }), { transcription: null, cleanup: null })
    await providers.transcribe({ wav: encodeWav(new Int16Array(160)), language: 'auto', vocabulary: [] })
    expect(server.requests[0]?.headers.authorization).toBeUndefined()
  })

  it('reuses the speech key for a cleanup endpoint on the same service', async () => {
    server = await startStandIn({ reply: 'Tidy.' })
    const providers = createProviders(settingsFor(server.url), { transcription: 'sk-shared', cleanup: null })
    const text = await providers.languageModel()!.complete({ system: 'S', user: 'U' })
    expect(text).toBe('Tidy.')
    const request = server.requests[0]!
    expect(request.url).toBe('/v1/chat/completions')
    expect(request.headers.authorization).toBe('Bearer sk-shared')
    expect(JSON.parse(request.body.toString())).toMatchObject({
      model: 'chat-model',
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
      ],
    })
  })

  it('calls Claude with the Anthropic key and API version', async () => {
    server = await startStandIn({ reply: 'ready' })
    // The Claude client talks to api.anthropic.com; point it at the stand-in through the fetch.
    const settings = settingsFor(server.url, { cleanup: { provider: 'anthropic', model: 'claude-haiku-5-5' } })
    const target = server.url
    const redirect: typeof fetch = (input, init) => fetch(String(input).replace('https://api.anthropic.com', target), init)
    const providers = createProviders(settings, { transcription: 'sk-speech', cleanup: 'sk-ant' }, redirect as never)
    const check = await providers.testCleanup()

    expect(check).toEqual({ ok: true, detail: 'claude-haiku-5-5 is responding' })
    const request = server.requests[0]!
    expect(request.url).toBe('/v1/messages?beta=true')
    expect(request.headers['x-api-key']).toBe('sk-ant')
    expect(request.headers['anthropic-version']).toBe('2023-06-01')
    expect(JSON.parse(request.body.toString())).toMatchObject({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'Are you there?' }] })
  })

  it('explains a missing Claude key instead of calling the API', async () => {
    const providers = createProviders(defaultMobileSettings(), { transcription: 'sk', cleanup: null })
    const check = await providers.testCleanup()
    expect(check.ok).toBe(false)
    expect(check.detail).toMatch(/Claude API key/)
  })

  it('reports a rejected key in words a person can act on', async () => {
    server = await startStandIn({ status: 401 })
    const providers = createProviders(settingsFor(server.url), { transcription: 'bad', cleanup: null })
    const result = await providers.test()
    expect(result.transcription).toEqual({ ok: false, detail: 'The transcription service rejected the API key' })
    expect(result.cleanup.ok).toBe(false)
  })

  it('has no cleanup model when cleanup is off', () => {
    const providers = createProviders(applySettingsPatch(defaultMobileSettings(), { cleanup: { enabled: false } }), { transcription: 'sk', cleanup: 'sk' })
    expect(providers.languageModel()).toBeNull()
  })
})
