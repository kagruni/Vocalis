import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MistralTranscriptStream,
  contextBias,
  mistral,
  mistralRealtimeUrl,
  mistralSessionUpdate,
  parseMistralEvent,
  parseMistralTranscription,
} from '../src/providers/stt/mistral'
import type { RealtimeConnect, RealtimeSocketHandlers } from '../src/streaming/realtime'
import type { StreamOpenOptions } from '../src/streaming/types'

const ms = (n: number): number => n * 16
const tone = (duration: number): Int16Array => new Int16Array(ms(duration)).fill(3000)

/** Reads the multipart body back into [name, value] pairs (the audio part excluded). */
function formFields(body: Uint8Array): [string, string][] {
  const text = new TextDecoder().decode(body)
  return [...text.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)].map((match) => [match[1] ?? '', match[2] ?? ''])
}

describe('Mistral file transcription', () => {
  it('posts multipart with repeated context_bias and asks for the detected language', async () => {
    let seen: { url: string; headers: Record<string, string>; body: Uint8Array } | null = null
    const result = await mistral.transcribeFile({
      baseUrl: mistral.baseUrl,
      apiKey: 'key',
      model: 'voxtral-mini-transcribe-3-0',
      wav: new Uint8Array([1, 2, 3]),
      language: 'auto',
      vocabulary: ['Vocalis', ' vocalis ', 'Alder Creek Design', ''],
      fetch: async (url, init) => {
        seen = { url, headers: init.headers, body: init.body as Uint8Array }
        return new Response(JSON.stringify({ text: ' Hello Vocalis. ', language: 'en' }), { status: 200 })
      },
    })
    expect(result).toEqual({ text: 'Hello Vocalis.', language: 'en' })
    const request = seen as unknown as { url: string; headers: Record<string, string>; body: Uint8Array }
    expect(request.url).toBe('https://api.mistral.ai/v1/audio/transcriptions')
    expect(request.headers.Authorization).toBe('Bearer key')
    expect(formFields(request.body)).toEqual([
      ['model', 'voxtral-mini-transcribe-3-0'],
      ['return_language', 'true'],
      ['context_bias', 'Vocalis'],
      ['context_bias', 'Alder Creek Design'],
    ])
  })

  it('pins a language and falls back to it when the response has none', async () => {
    let body: Uint8Array = new Uint8Array()
    const result = await mistral.transcribeFile({
      baseUrl: mistral.baseUrl,
      apiKey: 'key',
      model: 'voxtral-small-transcribe-3-0',
      wav: new Uint8Array([1]),
      language: 'de',
      vocabulary: [],
      fetch: async (_url, init) => {
        body = init.body as Uint8Array
        return new Response(JSON.stringify({ text: 'Hallo', language: null }), { status: 200 })
      },
    })
    expect(formFields(body)).toEqual([
      ['model', 'voxtral-small-transcribe-3-0'],
      ['language', 'de'],
    ])
    expect(result).toEqual({ text: 'Hallo', language: 'de' })
  })

  it('maps an HTTP error to a message for the user', async () => {
    await expect(
      mistral.transcribeFile({
        baseUrl: mistral.baseUrl,
        apiKey: 'bad',
        model: 'voxtral-mini-transcribe-3-0',
        wav: new Uint8Array([1]),
        language: 'auto',
        vocabulary: [],
        fetch: async () => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
      }),
    ).rejects.toThrow('Mistral rejected the API key')
  })

  it('reads odd bodies without throwing', () => {
    expect(parseMistralTranscription(null)).toEqual({ text: '', language: null })
  })

  it('caps and skips Voxtral 2 extras', () => {
    expect(contextBias(Array.from({ length: 150 }, (_, i) => `term${i}`), 'voxtral-mini-2602')).toHaveLength(100)
    expect(contextBias(['a'], 'voxtral-mini-2602', 'A call about invoices')).toEqual(['a'])
    expect(contextBias(['a'], 'voxtral-mini-transcribe-3-0', 'A call about invoices')).toEqual(['a', 'A call about invoices'])
  })
})

describe('Mistral realtime protocol', () => {
  it('builds the socket URL and session.update', () => {
    expect(mistralRealtimeUrl('https://api.mistral.ai/v1', 'voxtral-mini-transcribe-realtime-3-0')).toBe(
      'wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3-0',
    )
    expect(
      JSON.parse(mistralSessionUpdate({ model: 'voxtral-mini-transcribe-realtime-3-0', language: 'en-US', vocabulary: ['Vocalis'] })),
    ).toEqual({
      type: 'session.update',
      session: { audio_format: { encoding: 'pcm_s16le', sample_rate: 16000 }, language: 'en', context_bias: ['Vocalis'] },
    })
  })

  it('parses server events', () => {
    expect(parseMistralEvent('{"type":"transcription.text.delta","text":" for"}')).toEqual({ type: 'delta', text: ' for' })
    expect(parseMistralEvent('{"type":"transcription.done","text":"Hi","language":"en"}')).toEqual({ type: 'done', text: 'Hi', language: 'en' })
    expect(parseMistralEvent('{"type":"error","error":{"message":"bad","code":1}}')).toEqual({ type: 'error', message: 'bad' })
    expect(parseMistralEvent('{"type":"error","error":{"message":{"detail":"nested"}}}')).toEqual({ type: 'error', message: 'nested' })
    expect(parseMistralEvent('not json')).toBeNull()
  })
})

class MistralServer {
  sockets: { url: string; handlers: RealtimeSocketHandlers; sent: Record<string, unknown>[]; closed: boolean; headers: Record<string, string> }[] = []
  connect: RealtimeConnect = (request, handlers) => {
    const socket = { url: request.url, handlers, sent: [] as Record<string, unknown>[], closed: false, headers: request.headers ?? {} }
    this.sockets.push(socket)
    return {
      send: (data) => socket.sent.push(JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)) as Record<string, unknown>),
      close: () => {
        socket.closed = true
      },
    }
  }
  at(index: number) {
    const socket = this.sockets[index]
    if (!socket) throw new Error(`no socket ${index}`)
    return socket
  }
  emit(index: number, event: Record<string, unknown>): void {
    this.at(index).handlers.onMessage(JSON.stringify(event))
  }
  handshake(index: number): void {
    this.emit(index, { type: 'session.created' })
    this.emit(index, { type: 'session.updated' })
  }
  types(index: number): string[] {
    return this.at(index).sent.map((event) => String(event.type))
  }
}

function openStream(server: MistralServer, options: Partial<StreamOpenOptions> = {}): MistralTranscriptStream {
  return new MistralTranscriptStream(
    { baseUrl: mistral.baseUrl, apiKey: 'key', model: 'voxtral-mini-transcribe-realtime-3-0', connect: server.connect },
    { language: 'auto', vocabulary: ['Vocalis'], ...options },
    { retryDelayMs: 100 },
  )
}

function record(stream: MistralTranscriptStream) {
  const events: (string | number)[][] = []
  stream.on('partial', (id, text) => events.push(['partial', id, text]))
  stream.on('final', (id, text, span, info) => events.push(['final', id, text, span.startMs, info.via]))
  stream.on('error', (error) => events.push(['error', error.message]))
  return events
}

describe('the Mistral realtime stream', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives each turn its own session and one final per commit, in order', async () => {
    const server = new MistralServer()
    const stream = openStream(server)
    const events = record(stream)
    expect(server.at(0).headers).toEqual({ Authorization: 'Bearer key' })
    stream.append(tone(300))
    expect(server.types(0)).toEqual([])
    server.handshake(0)
    await stream.ready
    expect(server.types(0)).toEqual(['session.update', 'input_audio.append'])
    server.emit(0, { type: 'transcription.text.delta', text: 'Hello' })
    expect(stream.commit({ startMs: 0, endMs: 300 })).toBe('turn-1')
    expect(server.types(0).at(-1)).toBe('input_audio.end')
    // The next turn's session opens straight away.
    expect(server.sockets).toHaveLength(2)
    server.handshake(1)
    stream.append(tone(200))
    expect(stream.commit({ startMs: 300, endMs: 500 })).toBe('turn-2')
    // The second answers first; finals still come out in commit order.
    server.emit(1, { type: 'transcription.done', text: 'Second.', language: 'en' })
    expect(events.filter((event) => event[0] === 'final')).toEqual([])
    server.emit(0, { type: 'transcription.done', text: 'Hello there.', language: 'en' })
    expect(events).toEqual([
      ['partial', 'turn-1', 'Hello'],
      ['final', 'turn-1', 'Hello there.', 0, 'stream'],
      ['final', 'turn-2', 'Second.', 300, 'stream'],
    ])
    expect(server.at(0).closed).toBe(true)
    expect(server.at(1).closed).toBe(true)
    await stream.close()
    expect(server.sockets.every((socket) => socket.closed)).toBe(true)
  })

  it('sends a turn committed before its session is ready once it is', () => {
    const server = new MistralServer()
    const stream = openStream(server)
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    server.handshake(0)
    expect(server.types(0)).toEqual(['session.update', 'input_audio.append', 'input_audio.end'])
    stream.cancel()
  })

  it('hands a turn to the fallback when its session drops', async () => {
    const server = new MistralServer()
    const fallback = vi.fn(async () => ({ text: 'from file', language: 'en' }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake(0)
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    server.at(0).handlers.onClose(1011, 'boom')
    await vi.waitFor(() => expect(events).toEqual([['final', 'turn-1', 'from file', 0, 'file']]))
    expect(fallback).toHaveBeenCalledOnce()
    stream.cancel()
  })

  it('replays the turn in progress on a new session after a drop', async () => {
    vi.useFakeTimers()
    const server = new MistralServer()
    const stream = openStream(server)
    server.handshake(0)
    stream.append(tone(300))
    server.at(0).handlers.onError({ message: 'reset' })
    stream.append(tone(100))
    await vi.advanceTimersByTimeAsync(100)
    expect(server.sockets).toHaveLength(2)
    server.handshake(1)
    const sentSamples = server
      .at(1)
      .sent.filter((event) => event.type === 'input_audio.append')
      .reduce((total, event) => total + atob(String(event.audio)).length / 2, 0)
    expect(sentSamples).toBe(ms(400))
    stream.cancel()
  })

  it('gives up on a refused key: ready rejects and later turns go to the fallback', async () => {
    const server = new MistralServer()
    const stream = openStream(server)
    const events = record(stream)
    server.at(0).handlers.onError({ message: 'Unauthorized', status: 401 })
    await expect(stream.ready).rejects.toThrow('Live transcription failed')
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    expect(events.at(-1)).toEqual(['final', 'turn-1', '', 0, 'failed'])
    stream.cancel()
  })

  it('does not count an unused spare session that expires', () => {
    const server = new MistralServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake(0)
    server.at(0).handlers.onClose(1000, 'idle')
    expect(events).toEqual([])
    stream.append(tone(100))
    expect(server.sockets).toHaveLength(2)
    stream.cancel()
  })
})
