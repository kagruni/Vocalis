import { describe, expect, it } from 'vitest'
import type { HttpRequestInit, HttpResponse } from '../src/providers/http'
import { soniox, sonioxSettings, sonioxStreaming, SONIOX_SOCKET_URL } from '../src/providers/stt/soniox'
import type { RealtimeConnect, RealtimeSocketHandlers } from '../src/streaming'
import type { StreamOpenOptions, TranscriptStream } from '../src/streaming/types'

const ms = (n: number): number => n * 16
const tone = (duration: number): Int16Array => new Int16Array(ms(duration)).fill(1000)
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function json(status: number, body: unknown): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

describe('Soniox settings', () => {
  it('turns a chosen language into a strict hint and vocabulary into context terms', () => {
    expect(sonioxSettings({ language: 'de', vocabulary: ['Vocalis', 'vocalis', ' Kajik '] })).toEqual({
      enable_language_identification: true,
      language_hints: ['de'],
      language_hints_strict: true,
      context: { terms: ['Vocalis', 'Kajik'] },
    })
    expect(sonioxSettings({ language: 'auto', vocabulary: [] })).toEqual({ enable_language_identification: true })
  })
})

describe('Soniox file transcription', () => {
  it('uploads, creates a job, polls it, reads the transcript and cleans up', async () => {
    const calls: [string, string][] = []
    let polls = 0
    const fetch = (url: string, init: HttpRequestInit): Promise<HttpResponse> => {
      calls.push([init.method, url])
      if (init.method === 'DELETE') return Promise.resolve(json(204, {}))
      if (url.endsWith('/files')) return Promise.resolve(json(201, { id: 'file-1' }))
      if (url.endsWith('/transcriptions')) {
        expect(JSON.parse(String(init.body))).toMatchObject({ model: 'stt-async-v6', file_id: 'file-1', context: { terms: ['Vocalis'] } })
        return Promise.resolve(json(201, { id: 'job-1', status: 'queued' }))
      }
      if (url.endsWith('/transcript')) {
        return Promise.resolve(json(200, { id: 'job-1', text: ' Hallo Welt ', tokens: [{ text: 'Hallo', language: 'de' }, { text: ' Welt', language: 'de' }] }))
      }
      polls++
      return Promise.resolve(json(200, { id: 'job-1', status: polls > 1 ? 'completed' : 'processing' }))
    }
    const result = await soniox.transcribeFile({
      baseUrl: soniox.baseUrl,
      apiKey: 'key',
      model: 'stt-async-v6',
      wav: new Uint8Array(44 + 32_000),
      language: 'auto',
      vocabulary: ['Vocalis'],
      fetch,
    })
    expect(result).toEqual({ text: 'Hallo Welt', language: 'de' })
    await tick()
    expect(calls).toContainEqual(['DELETE', 'https://api.soniox.com/v1/transcriptions/job-1'])
    expect(calls).toContainEqual(['DELETE', 'https://api.soniox.com/v1/files/file-1'])
  })

  it('reports a failed job with its message', async () => {
    const fetch = (url: string, init: HttpRequestInit): Promise<HttpResponse> => {
      if (init.method === 'DELETE') return Promise.resolve(json(204, {}))
      if (url.endsWith('/files')) return Promise.resolve(json(201, { id: 'file-1' }))
      return Promise.resolve(json(201, { id: 'job-1', status: 'error', error_message: 'Audio is corrupt.' }))
    }
    await expect(
      soniox.transcribeFile({ baseUrl: soniox.baseUrl, apiKey: 'key', model: 'stt-async-v6', wav: new Uint8Array(100), language: 'en', vocabulary: [], fetch }),
    ).rejects.toThrow('Soniox could not transcribe the recording: Audio is corrupt.')
  })
})

class ScriptedSoniox {
  sockets: { url: string; handlers: RealtimeSocketHandlers; sent: (string | Uint8Array)[]; headers: Record<string, string>; closed: boolean }[] = []
  connect: RealtimeConnect = (request, handlers) => {
    const socket = { url: request.url, handlers, sent: [] as (string | Uint8Array)[], headers: request.headers ?? {}, closed: false }
    this.sockets.push(socket)
    return {
      send: (data) => socket.sent.push(data),
      close: () => {
        socket.closed = true
      },
    }
  }
  get socket() {
    const socket = this.sockets.at(-1)
    if (!socket) throw new Error('no connection')
    return socket
  }
  texts(): unknown[] {
    return this.socket.sent.filter((data): data is string => typeof data === 'string').map((data) => (data === '' ? '' : JSON.parse(data)))
  }
  respond(tokens: { text: string; is_final: boolean; language?: string }[], extra: Record<string, unknown> = {}): void {
    this.socket.handlers.onMessage(JSON.stringify({ tokens, ...extra }))
  }
}

function open(server: ScriptedSoniox, options: Partial<StreamOpenOptions> = {}): { stream: TranscriptStream; events: unknown[][] } {
  const transcriber = sonioxStreaming({ baseUrl: soniox.baseUrl, apiKey: 'key', model: 'stt-rt-v6', connect: server.connect }, { reconnectDelayMs: 10 })
  const stream = transcriber.start({ language: 'auto', vocabulary: ['Vocalis'], ...options })
  const events: unknown[][] = []
  stream.on('partial', (id, text) => events.push(['partial', id, text]))
  stream.on('final', (id, text, _span, info) => events.push(['final', id, text, info.via, info.language]))
  stream.on('error', (error) => events.push(['error', error.message]))
  return { stream, events }
}

describe('Soniox live transcription', () => {
  it('sends the config on open, then audio, and a finalize per commit', async () => {
    const server = new ScriptedSoniox()
    const { stream } = open(server)
    stream.append(tone(300))
    expect(server.socket.url).toBe(SONIOX_SOCKET_URL)
    expect(server.socket.headers).toEqual({ Authorization: 'Bearer key' })
    server.socket.handlers.onOpen()
    await stream.ready
    expect(server.texts()[0]).toMatchObject({ model: 'stt-rt-v6', audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1 })
    const audio = server.socket.sent.filter((data) => data instanceof Uint8Array)
    expect(audio.reduce((total, data) => total + data.length, 0)).toBe(ms(300) * 2)
    expect(stream.commit({ startMs: 0, endMs: 300 })).toBe('turn-1')
    expect(server.texts().at(-1)).toEqual({ type: 'finalize' })
    stream.cancel()
  })

  it('gives each commit the final tokens up to its <fin>, in order', async () => {
    const server = new ScriptedSoniox()
    const { stream, events } = open(server)
    server.socket.handlers.onOpen()
    await stream.ready
    stream.append(tone(500))
    stream.commit({ startMs: 0, endMs: 500 })
    stream.append(tone(500))
    stream.commit({ startMs: 500, endMs: 1000 })
    server.respond([{ text: 'Hel', is_final: false }])
    server.respond([
      { text: 'Hello', is_final: true, language: 'en' },
      { text: '<fin>', is_final: true },
      { text: ' Bonjour', is_final: true, language: 'fr' },
      { text: ' toi', is_final: false },
    ])
    server.respond([{ text: '<fin>', is_final: true }])
    expect(events).toEqual([
      ['partial', 'turn-1', 'Hel'],
      ['final', 'turn-1', 'Hello', 'stream', 'en'],
      ['partial', 'turn-2', 'Bonjour toi'],
      ['final', 'turn-2', 'Bonjour', 'stream', 'fr'],
    ])
    stream.cancel()
  })

  it('close() ends the stream with an empty frame and waits for outstanding finals', async () => {
    const server = new ScriptedSoniox()
    const { stream, events } = open(server)
    server.socket.handlers.onOpen()
    await stream.ready
    stream.append(tone(500))
    stream.commit({ startMs: 0, endMs: 500 })
    const closed = stream.close()
    expect(server.texts().at(-1)).toBe('')
    server.respond([{ text: 'Done', is_final: true }, { text: '<fin>', is_final: true }])
    server.respond([], { finished: true })
    await closed
    expect(events).toEqual([['final', 'turn-1', 'Done', 'stream', null]])
    expect(server.socket.closed).toBe(true)
  })

  it('treats a refused key as fatal and sends lost turns to the fallback', async () => {
    const server = new ScriptedSoniox()
    const { stream, events } = open(server, { fallback: () => Promise.resolve({ text: 'from file', language: 'en' }) })
    server.socket.handlers.onOpen()
    await stream.ready
    stream.append(tone(500))
    stream.commit({ startMs: 0, endMs: 500 })
    server.socket.handlers.onMessage(JSON.stringify({ error_code: 401, error_message: 'Invalid API key.' }))
    await tick()
    expect(events).toContainEqual(['error', 'Live transcription failed: Invalid API key.'])
    expect(events).toContainEqual(['final', 'turn-1', 'from file', 'file', 'en'])
    expect(server.sockets).toHaveLength(1)
  })
})
