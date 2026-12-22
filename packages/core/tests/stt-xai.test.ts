import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderError, type Fetch } from '../src/providers'
import { createXaiStreaming, parseXaiTranscription, xai, xaiKeyterms, xaiStreamUrl } from '../src/providers/stt/xai'
import type { RealtimeConnect, RealtimeSocketHandlers } from '../src/streaming/realtime'
import type { StreamOpenOptions, TranscriptStream } from '../src/streaming/types'

const SAMPLE_RATE = 16_000

function tone(ms: number): Int16Array {
  const out = new Int16Array(Math.round((SAMPLE_RATE * ms) / 1000))
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.sin(i / 8) * 8000)
  return out
}

describe('xAI file transcription', () => {
  it('posts model, language, key terms and then the file, with the key as a bearer token', async () => {
    let captured: { url: string; headers: Record<string, string>; body: string } | null = null
    const fetch: Fetch = async (url, init) => {
      captured = { url, headers: init.headers, body: new TextDecoder().decode(init.body as Uint8Array) }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ text: ' Hello Vocalis. ', language: 'en', duration: 1.2, words: [] }),
        text: async () => '',
      }
    }
    const result = await xai.transcribeFile({
      baseUrl: 'https://api.x.ai/v1',
      apiKey: 'xai-test',
      model: 'grok-voice-transcribe-2.0',
      wav: new Uint8Array([1, 2, 3]),
      language: 'en',
      vocabulary: ['Vocalis', ' vocalis ', 'x'.repeat(51), 'Grok'],
      fetch,
    })
    expect(result).toEqual({ text: 'Hello Vocalis.', language: 'en' })
    const request = captured as unknown as { url: string; headers: Record<string, string>; body: string }
    expect(request.url).toBe('https://api.x.ai/v1/stt')
    expect(request.headers.Authorization).toBe('Bearer xai-test')
    const names = [...request.body.matchAll(/\bname="([^"]+)"/g)].map((match) => match[1])
    expect(names).toEqual(['model', 'language', 'format', 'keyterm', 'keyterm', 'file'])
  })

  it('leaves out the language for auto and reads BCP-47 answers as the bare language', () => {
    expect(parseXaiTranscription({ text: 'Hola', language: 'es-ES' })).toEqual({ text: 'Hola', language: 'es' })
    expect(parseXaiTranscription({})).toEqual({ text: '', language: null })
  })

  it('names the xAI key when it is rejected', async () => {
    const fetch: Fetch = async () => ({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: async () => ({ error: 'Incorrect API key' }),
      text: async () => '',
    })
    const failure = xai.transcribeFile({
      baseUrl: 'https://api.x.ai/v1',
      apiKey: 'bad',
      model: 'grok-voice-transcribe-2.0',
      wav: new Uint8Array(),
      language: 'auto',
      vocabulary: [],
      fetch,
    })
    await expect(failure).rejects.toBeInstanceOf(ProviderError)
    await expect(failure).rejects.toThrow('xAI rejected the API key')
  })

  it('keeps at most 100 unique key terms of at most 50 characters', () => {
    const terms = xaiKeyterms(Array.from({ length: 150 }, (_, i) => `term ${i}`))
    expect(terms).toHaveLength(100)
    expect(xaiKeyterms(['a', 'A', ' ', 'y'.repeat(50)])).toEqual(['a', 'y'.repeat(50)])
  })
})

/** A stand-in for xAI's socket, driven from the test. */
class FakeXai {
  sockets: { url: string; headers: Record<string, string>; handlers: RealtimeSocketHandlers; frames: (string | Uint8Array)[]; closed: boolean }[] = []
  connect: RealtimeConnect = (request, handlers) => {
    const socket = { url: request.url, headers: request.headers ?? {}, handlers, frames: [] as (string | Uint8Array)[], closed: false }
    this.sockets.push(socket)
    return {
      send: (data) => socket.frames.push(data),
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
  emit(event: Record<string, unknown>): void {
    this.socket.handlers.onMessage(JSON.stringify(event))
  }
  messages(): string[] {
    return this.socket.frames.filter((frame): frame is string => typeof frame === 'string').map((frame) => String(JSON.parse(frame).type))
  }
  audioBytes(): number {
    return this.socket.frames.reduce((total, frame) => total + (typeof frame === 'string' ? 0 : frame.length), 0)
  }
  partial(text: string, start: number, duration: number, isFinal = false, speechFinal = false): void {
    this.emit({ type: 'transcript.partial', text, is_final: isFinal, speech_final: speechFinal, start, duration, words: [] })
  }
}

function open(server: FakeXai, options: Partial<StreamOpenOptions> = {}): TranscriptStream {
  return createXaiStreaming({ baseUrl: 'https://api.x.ai/v1', apiKey: 'xai-test', model: 'grok-voice-transcribe-2.0', connect: server.connect }).start({
    language: 'auto',
    vocabulary: ['Vocalis'],
    ...options,
  })
}

function record(stream: TranscriptStream) {
  const events: (string | number)[][] = []
  stream.on('partial', (id, text) => events.push(['partial', id, text]))
  stream.on('final', (id, text, _span, info) => events.push(['final', id, text, info.via]))
  stream.on('error', (error) => events.push(['error', error.message]))
  return events
}

describe('xAI live transcription', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('puts the settings in the URL', () => {
    const url = xaiStreamUrl({ baseUrl: 'https://api.x.ai/v1', model: 'grok-voice-transcribe-2.0' }, { language: 'de', vocabulary: ['Vocalis', 'C++'] })
    expect(url).toBe(
      'wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&model=grok-voice-transcribe-2.0&language=de&format=true&keyterm=Vocalis&keyterm=C%2B%2B',
    )
  })

  it('buffers audio until transcript.created, then sends raw PCM with a bearer header', async () => {
    const server = new FakeXai()
    const stream = open(server)
    stream.append(tone(300))
    expect(server.socket.frames).toEqual([])
    expect(server.socket.headers).toEqual({ Authorization: 'Bearer xai-test' })
    server.emit({ type: 'transcript.created' })
    await stream.ready
    expect(server.audioBytes()).toBe(300 * 32)
    stream.cancel()
  })

  it('sends finalize on commit and releases the forced utterance as the turn final', () => {
    const server = new FakeXai()
    const stream = open(server)
    const events = record(stream)
    server.emit({ type: 'transcript.created' })
    stream.append(tone(1000))
    server.partial('hello', 0, 0.5)
    const id = stream.commit({ startMs: 0, endMs: 1000 })
    expect(server.messages()).toEqual(['finalize'])
    server.partial('Hello world.', 0, 1, true, true)
    expect(events).toEqual([
      ['partial', id!, 'hello'],
      ['partial', id!, 'Hello world.'],
      ['final', id!, 'Hello world.', 'stream'],
    ])
    stream.cancel()
  })

  it('joins several utterances in one turn and pins later text on the next turn', () => {
    const server = new FakeXai()
    const stream = open(server)
    const events = record(stream)
    server.emit({ type: 'transcript.created' })
    stream.append(tone(2000))
    server.partial('First part.', 0, 1, true, true)
    const first = stream.commit({ startMs: 0, endMs: 2000 })
    stream.append(tone(1000))
    // The next turn's speech arrives before the service answers the finalize.
    server.partial('Second', 2.2, 0.5)
    expect(events.filter((event) => event[0] === 'final')).toEqual([['final', first!, 'First part.', 'stream']])
    const second = stream.commit({ startMs: 2000, endMs: 3000 })
    server.partial('Second turn.', 2, 1, true, true)
    expect(events.at(-1)).toEqual(['final', second!, 'Second turn.', 'stream'])
    stream.cancel()
  })

  it('completes a turn whose finalize gets no answer once it has been quiet', async () => {
    vi.useFakeTimers()
    const server = new FakeXai()
    const stream = open(server)
    const events = record(stream)
    server.emit({ type: 'transcript.created' })
    stream.append(tone(1000))
    server.partial('Done talking.', 0, 0.6, true, true)
    const id = stream.commit({ startMs: 0, endMs: 1000 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(events.at(-1)).toEqual(['final', id!, 'Done talking.', 'stream'])
    stream.cancel()
  })

  it('close() sends audio.done and resolves outstanding turns on transcript.done', async () => {
    const server = new FakeXai()
    const stream = open(server)
    const events = record(stream)
    server.emit({ type: 'transcript.created' })
    stream.append(tone(1000))
    const id = stream.commit({ startMs: 0, endMs: 1000 })
    server.partial('Almost', 0, 0.8, true, false)
    const closed = stream.close()
    expect(server.messages()).toEqual(['finalize', 'audio.done'])
    server.emit({ type: 'transcript.done', text: 'Almost', duration: 1 })
    await closed
    expect(events.at(-1)).toEqual(['final', id!, 'Almost', 'stream'])
    expect(server.socket.closed).toBe(true)
  })

  it('sends lost turns to the fallback when the connection drops', async () => {
    const server = new FakeXai()
    const fallback = vi.fn(async () => ({ text: 'from file', language: 'en' }))
    const stream = open(server, { fallback })
    const events = record(stream)
    server.emit({ type: 'transcript.created' })
    stream.append(tone(500))
    const id = stream.commit({ startMs: 0, endMs: 500 })
    server.socket.handlers.onClose(1011, 'internal error')
    await vi.waitFor(() => expect(events.at(-1)).toEqual(['final', id!, 'from file', 'file']))
    stream.cancel()
  })

  it('names the xAI key when the socket is refused', async () => {
    const server = new FakeXai()
    const stream = open(server)
    const events = record(stream)
    server.socket.handlers.onError({ message: 'Unexpected server response: 401', status: 401 })
    await expect(stream.ready).rejects.toThrow('xAI rejected the API key')
    expect(events).toEqual([['error', 'xAI rejected the API key. Check the xAI key in Settings']])
  })
})
