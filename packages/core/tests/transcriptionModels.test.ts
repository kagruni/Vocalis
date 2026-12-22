import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { encodeWav } from '../src/audio'
import { defaultSettings, TRANSCRIPTION_PRESETS } from '../src/defaults'
import {
  MAX_TRANSCRIPTION_KEYWORDS,
  isRetiringTranscriptionModel,
  migrateTranscriptionModel,
  transcribe,
  transcriptionDialect,
  transcriptionKeywords,
} from '../src/providers'

// A stand-in for the transcription endpoint that decodes the multipart form it receives.
interface Captured {
  form: FormData
}
let server: Server
let baseUrl: string
let requests: Captured[] = []
let reply: unknown = { text: 'ok' }

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      void new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type'] ?? '' } })
        .formData()
        .then((form) => {
          requests.push({ form })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(reply))
        })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})
afterEach(() => {
  requests = []
  reply = { text: 'ok' }
})

const wav = encodeWav(new Int16Array(160))
const fieldNames = (form: FormData): string[] => [...new Set([...form.keys()])].sort()

describe('transcription models', () => {
  it('lists the models OpenAI is retiring', () => {
    for (const model of ['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe-diarize', ' GPT-4o-Transcribe ']) {
      expect(isRetiringTranscriptionModel(model)).toBe(true)
    }
    for (const model of ['gpt-transcribe', 'whisper-large-v3-turbo', 'distil-whisper']) {
      expect(isRetiringTranscriptionModel(model)).toBe(false)
    }
  })

  it('defaults new installs to gpt-transcribe', () => {
    expect(TRANSCRIPTION_PRESETS.openai.model).toBe('gpt-transcribe')
    expect(defaultSettings('darwin').transcription).toMatchObject({ provider: 'openai', model: 'gpt-transcribe', migratedFrom: null })
  })

  it('tells the gpt-transcribe family apart from the older request format', () => {
    expect(transcriptionDialect('gpt-transcribe')).toBe('keywords')
    expect(transcriptionDialect('gpt-transcribe-2027-01-15')).toBe('keywords')
    expect(transcriptionDialect('gpt-4o-transcribe')).toBe('prompt')
    expect(transcriptionDialect('whisper-1')).toBe('prompt')
    expect(transcriptionDialect('whisper-large-v3-turbo')).toBe('prompt')
    expect(transcriptionDialect('gpt-transcriber')).toBe('prompt')
  })

  it('cleans dictionary terms into keywords the API accepts', () => {
    expect(transcriptionKeywords(['Kubernetes', '<b>kubectl</b>', 'line\r\nbreak', '  ', 'kubernetes', 'Ada  Lovelace'])).toEqual([
      'Kubernetes',
      'b kubectl /b',
      'line break',
      'Ada Lovelace',
    ])
    const many = Array.from({ length: 300 }, (_, index) => `term${index}`)
    expect(transcriptionKeywords(many)).toHaveLength(MAX_TRANSCRIPTION_KEYWORDS)
    expect(transcriptionKeywords(['x'.repeat(500)])[0]).toHaveLength(100)
    for (const keyword of transcriptionKeywords(['a<b', 'c>d', 'e\nf', 'g\rh'])) expect(keyword).not.toMatch(/[<>\r\n]/)
  })

  it('migrates only OpenAI users on a retiring model', () => {
    expect(migrateTranscriptionModel({ provider: 'openai', model: 'gpt-4o-transcribe' })).toEqual({
      model: 'gpt-transcribe',
      replaced: 'gpt-4o-transcribe',
    })
    expect(migrateTranscriptionModel({ provider: 'openai', model: 'whisper-1' })?.model).toBe('gpt-transcribe')
    expect(migrateTranscriptionModel({ provider: 'openai', model: 'gpt-transcribe' })).toBeNull()
    // A self-hosted server is free to keep serving a model by that name.
    expect(migrateTranscriptionModel({ provider: 'custom', model: 'whisper-1' })).toBeNull()
    expect(migrateTranscriptionModel({ provider: 'groq', model: 'whisper-large-v3-turbo' })).toBeNull()
  })
})

describe('transcribe request shape per model', () => {
  it('sends gpt-transcribe languages[] and keywords[], never language or prompt', async () => {
    reply = { text: 'Hallo Ada', languages: ['de'] }
    const result = await transcribe({
      baseUrl,
      apiKey: 'sk',
      model: 'gpt-transcribe',
      wav,
      language: 'de',
      vocabulary: ['Ada Lovelace', 'Kubernetes', '<script>'],
    })
    expect(result).toEqual({ text: 'Hallo Ada', language: 'de' })
    const form = requests[0]!.form
    expect(fieldNames(form)).toEqual(['file', 'keywords[]', 'languages[]', 'model', 'response_format'])
    expect(form.get('model')).toBe('gpt-transcribe')
    expect(form.getAll('languages[]')).toEqual(['de'])
    expect(form.getAll('keywords[]')).toEqual(['Ada Lovelace', 'Kubernetes', 'script'])
    expect(form.get('language')).toBeNull()
    expect(form.get('prompt')).toBeNull()
  })

  it('leaves languages[] out when detecting automatically, and keywords[] out with no dictionary', async () => {
    await transcribe({ baseUrl, apiKey: null, model: 'gpt-transcribe', wav, language: 'auto', vocabulary: [] })
    expect(fieldNames(requests[0]!.form)).toEqual(['file', 'model', 'response_format'])
  })

  it('keeps language and prompt for older OpenAI models, Groq and self-hosted Whisper', async () => {
    for (const model of ['gpt-4o-transcribe', 'whisper-large-v3-turbo', 'whisper-1']) {
      await transcribe({ baseUrl, apiKey: null, model, wav, language: 'en', vocabulary: ['Kubernetes', 'kubectl'] })
    }
    for (const { form } of requests) {
      expect(fieldNames(form)).toEqual(['file', 'language', 'model', 'prompt', 'response_format'])
      expect(form.get('language')).toBe('en')
      expect(form.get('prompt')).toBe('Kubernetes, kubectl')
    }
  })

  it('reads the detected language from either response shape', async () => {
    reply = { text: 'x', language: 'english' }
    expect((await transcribe({ baseUrl, apiKey: null, model: 'whisper-1', wav, language: 'auto', vocabulary: [] })).language).toBe('english')
    reply = { text: 'x', languages: [] }
    expect((await transcribe({ baseUrl, apiKey: null, model: 'gpt-transcribe', wav, language: 'auto', vocabulary: [] })).language).toBeNull()
  })
})
