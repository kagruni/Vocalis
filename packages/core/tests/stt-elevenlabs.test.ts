import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeWav } from '../src/audio'
import type { Fetch, HttpRequestInit } from '../src/providers/http'
import {
  ElevenLabsTranscriptStream,
  createElevenLabsStreaming,
  elevenLabsKeyterms,
  elevenLabsRealtimeUrl,
  elevenlabs,
  normalizeElevenLabsLanguage,
} from '../src/providers/stt/elevenlabs'
import type { RealtimeConnect, RealtimeSocketHandlers, StreamOpenOptions } from '../src/streaming'

const ms = (n: number): number => n * 16
const tone = (duration: number, level = 0.3): Int16Array => {
  const pcm = new Int16Array(ms(duration))
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 220 * i) / 16_000) * level * 32767)
  return pcm
}
const silence = (duration: number): Int16Array => new Int16Array(ms(duration))

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

/** The text parts of a multipart body, by field name (repeated fields in order). */
function multipartFields(body: Uint8Array): Record<string, string[]> {
  const text = new TextDecoder('latin1').decode(body)
  const fields: Record<string, string[]> = {}
  for (const match of text.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)) {
    const name = match[1] as string
    ;(fields[name] ??= []).push(match[2] as string)
  }
  return fields
}

describe('ElevenLabs recordings', () => {
  it('posts raw PCM with dictation settings and reads the answer', async () => {
    let seen: { url: string; init: HttpRequestInit } | null = null
    const fetch: Fetch = (url, init) => {
      seen = { url, init }
      return Promise.resolve(jsonResponse({ text: ' Hallo Welt ', language_code: 'deu', language_probability: 0.98, words: [] }))
    }
    const result = await elevenlabs.transcribeFile({
      baseUrl: 'https://api.elevenlabs.io/v1',
      apiKey: 'xi-test',
      model: 'scribe_v3',
      wav: encodeWav(tone(200)),
      language: 'auto',
      vocabulary: ['Vocalis', 'bad[term]', 'one two three four five six'],
      fetch,
    })
    expect(result).toEqual({ text: 'Hallo Welt', language: 'de' })
    const request = seen as unknown as { url: string; init: HttpRequestInit }
    expect(request.url).toBe('https://api.elevenlabs.io/v1/speech-to-text')
    expect(request.init.headers['xi-api-key']).toBe('xi-test')
    const fields = multipartFields(request.init.body as Uint8Array)
    expect(fields).toMatchObject({
      model_id: ['scribe_v3'],
      tag_audio_events: ['false'],
      diarize: ['false'],
      timestamps_granularity: ['none'],
      file_format: ['pcm_s16le_16'],
      keyterms: ['Vocalis', 'bad term'],
    })
    expect(fields.language_code).toBeUndefined()
    // The WAV header is gone: 200 ms of 16 kHz PCM is 6400 bytes.
    const raw = new TextDecoder('latin1').decode(request.init.body as Uint8Array)
    expect(raw).toContain('filename="audio.pcm"')
    expect(raw).not.toContain('RIFF')
  })

  it('sends a chosen language and reports it when the answer has none', async () => {
    let body: Uint8Array | null = null
    const fetch: Fetch = (_url, init) => {
      body = init.body as Uint8Array
      return Promise.resolve(jsonResponse({ text: 'hi' }))
    }
    const result = await elevenlabs.transcribeFile({
      baseUrl: 'https://api.elevenlabs.io/v1',
      apiKey: 'k',
      model: 'scribe_v3',
      wav: encodeWav(tone(200)),
      language: 'fr',
      vocabulary: [],
      fetch,
    })
    expect(result.language).toBe('fr')
    expect(multipartFields(body as unknown as Uint8Array).language_code).toEqual(['fr'])
  })

  it('turns an HTTP failure into a message for the user', async () => {
    const fetch: Fetch = () => Promise.resolve(jsonResponse({ detail: { message: 'Bad key' } }, 401))
    await expect(
      elevenlabs.transcribeFile({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'k', model: 'scribe_v3', wav: encodeWav(tone(200)), language: 'auto', vocabulary: [], fetch }),
    ).rejects.toThrow('ElevenLabs rejected the API key')
  })
})

describe('ElevenLabs helpers', () => {
  it('normalizes language codes to ISO 639-1', () => {
    expect(normalizeElevenLabsLanguage('eng')).toBe('en')
    expect(normalizeElevenLabsLanguage('en')).toBe('en')
    expect(normalizeElevenLabsLanguage('cmn')).toBe('zh')
    expect(normalizeElevenLabsLanguage('yue')).toBe('yue')
    expect(normalizeElevenLabsLanguage('')).toBeNull()
    expect(normalizeElevenLabsLanguage(undefined)).toBeNull()
  })

  it('cleans keyterms', () => {
    expect(elevenLabsKeyterms(['  a  b ', 'A B', '', 'x'.repeat(51), '{ok}'])).toEqual(['a b', 'ok'])
    expect(elevenLabsKeyterms(Array.from({ length: 150 }, (_, i) => `t${i}`))).toHaveLength(100)
  })

  it('puts the session settings in the socket URL', () => {
    expect(elevenLabsRealtimeUrl({ baseUrl: 'https://api.elevenlabs.io/v1', model: 'scribe_v3_live' }, { language: 'de', vocabulary: ['Café Müller'] })).toBe(
      'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&commit_strategy=manual&language_code=de&keyterms=Caf%C3%A9%20M%C3%BCller',
    )
    expect(elevenLabsRealtimeUrl({ baseUrl: 'https://api.elevenlabs.io/v1', model: 'scribe_v3_live' }, { language: 'auto', vocabulary: [] })).toContain(
      'include_language_detection=true',
    )
  })
})

class ScriptedServer {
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
  get socket() {
    const socket = this.sockets.at(-1)
    if (!socket) throw new Error('no connection')
    return socket
  }
  emit(message: Record<string, unknown>): void {
    this.socket.handlers.onMessage(JSON.stringify(message))
  }
  start(): void {
    this.emit({ message_type: 'session_started', session_id: 's1', config: {} })
  }
  commits(): number {
    return this.socket.sent.filter((message) => message.commit === true).length
  }
  audioSamples(): number {
    return this.socket.sent.reduce((total, message) => total + Buffer.from(String(message.audio_base_64), 'base64').length / 2, 0)
  }
}

function openStream(server: ScriptedServer, options: Partial<StreamOpenOptions> = {}): ElevenLabsTranscriptStream {
  const transcriber = createElevenLabsStreaming(
    { baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'xi-test', model: 'scribe_v3_live', connect: server.connect },
    { reconnectDelayMs: 100 },
  )
  return transcriber.start({ language: 'auto', vocabulary: [], ...options }) as ElevenLabsTranscriptStream
}

function record(stream: ElevenLabsTranscriptStream) {
  const events: (string | number | null)[][] = []
  stream.on('partial', (id, text) => events.push(['partial', id, text]))
  stream.on('final', (id, text, _span, info) => events.push(['final', id, text, info.via, info.language]))
  stream.on('error', (error) => events.push(['error', error.message]))
  return events
}

describe('the ElevenLabs live stream', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('buffers until the session starts, then streams and commits manually', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    stream.append(tone(300))
    expect(stream.commit({ startMs: 0, endMs: 300 })).toBe('turn-1')
    expect(server.socket.sent).toEqual([])
    expect(server.socket.headers).toEqual({ 'xi-api-key': 'xi-test' })
    server.start()
    expect(server.audioSamples()).toBe(ms(300))
    expect(server.socket.sent.at(-1)).toEqual({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 })
    server.emit({ message_type: 'partial_transcript', text: 'hello', language_code: 'en' })
    server.emit({ message_type: 'committed_transcript', text: 'Hello there.' })
    expect(events).toEqual([
      ['partial', 'turn-1', 'hello'],
      ['final', 'turn-1', 'Hello there.', 'stream', 'en'],
    ])
    stream.cancel()
  })

  it('cuts a long turn before the service would, and joins the pieces', () => {
    const server = new ScriptedServer()
    const stream = openStream(server, { language: 'en' })
    const events = record(stream)
    server.start()
    for (let i = 0; i < 25; i++) stream.append(tone(1000))
    expect(server.commits()).toBe(0)
    stream.append(silence(200))
    expect(server.commits()).toBe(1)
    stream.append(tone(1000))
    stream.commit({ startMs: 0, endMs: 26_200 })
    expect(server.commits()).toBe(2)
    server.emit({ message_type: 'committed_transcript', text: 'First part.' })
    expect(events).toEqual([['partial', 'turn-1', 'First part.']])
    server.emit({ message_type: 'committed_transcript', text: 'Second part.' })
    expect(events.at(-1)).toEqual(['final', 'turn-1', 'First part. Second part.', 'stream', 'en'])
    stream.cancel()
  })

  it('releases finals in commit order, one per turn', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.start()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    stream.append(tone(300))
    stream.commit({ startMs: 300, endMs: 600 })
    server.emit({ message_type: 'committed_transcript', text: 'one' })
    server.emit({ message_type: 'committed_transcript', text: '' })
    expect(events.filter((event) => event[0] === 'final').map((event) => [event[1], event[2]])).toEqual([
      ['turn-1', 'one'],
      ['turn-2', ''],
    ])
    stream.cancel()
  })

  it('sends turns to the fallback when the connection fails for good', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(() => Promise.resolve({ text: 'from file', language: 'en' }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.start()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    server.emit({ message_type: 'auth_error', error: 'Invalid API key' })
    await Promise.resolve()
    await Promise.resolve()
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(events).toContainEqual(['final', 'turn-1', 'from file', 'file', 'en'])
    expect(events).toContainEqual(['error', 'Live transcription failed: Invalid API key'])
    stream.cancel()
  })

  it('reconnects once after a drop and replays the open turn', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const stream = openStream(server)
    server.start()
    stream.append(tone(300))
    server.socket.handlers.onClose(1006, '')
    await vi.advanceTimersByTimeAsync(100)
    expect(server.sockets).toHaveLength(2)
    server.start()
    expect(server.audioSamples()).toBe(ms(300))
    stream.cancel()
  })

  it('keeps an idle connection open with a little silence', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const stream = openStream(server)
    server.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.audioSamples()).toBeGreaterThan(0)
    expect(server.commits()).toBe(0)
    stream.cancel()
  })

  it('waits for outstanding finals on close', async () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.start()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    const closed = stream.close()
    server.emit({ message_type: 'committed_transcript', text: 'done' })
    await closed
    expect(events).toContainEqual(['final', 'turn-1', 'done', 'stream', null])
    expect(server.socket.closed).toBe(true)
  })
})
