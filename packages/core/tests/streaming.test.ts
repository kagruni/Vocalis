import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PauseSplitter,
  SpeechGate,
  Upsampler16kTo24k,
  pcm16ToBase64,
  upsample16kTo24k,
  type GateEvent,
} from '../src/audio'
import { defaultSettings } from '../src/defaults'
import {
  LiveDictation,
  RealtimeTranscriber,
  TurnLedger,
  extendPartial,
  parseServerEvent,
  raceTranscription,
  realtimeUrl,
  sessionUpdateEvent,
  streamingEnabled,
  type RealtimeConnect,
  type RealtimeSocketHandlers,
  type RealtimeTranscriptStream,
  type StreamOpenOptions,
} from '../src/streaming'

// Audio helpers: 16 kHz, so 16 samples per millisecond.
const ms = (n: number): number => n * 16
const silence = (duration: number): Int16Array => new Int16Array(ms(duration))
const tone = (duration: number, level = 0.3): Int16Array => {
  const pcm = new Int16Array(ms(duration))
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 220 * i) / 16_000) * level * 32767)
  return pcm
}
const join = (...parts: Int16Array[]): Int16Array => {
  const out = new Int16Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

describe('upsampling 16 kHz to 24 kHz', () => {
  it('makes three samples of every two, interpolating in between', () => {
    const out = upsample16kTo24k(Int16Array.from([0, 300, 600, 900]))
    // Positions 0, 2/3, 4/3, 2, 8/3 (the last needs a sample that has not arrived yet).
    expect([...out]).toEqual([0, 200, 400, 600, 800])
  })

  it('gives the same output whether the audio arrives at once or in odd-sized pieces', () => {
    const input = new Int16Array(4801)
    for (let i = 0; i < input.length; i++) input[i] = Math.round(Math.sin(i / 7) * 20_000)
    const whole = upsample16kTo24k(input)
    const upsampler = new Upsampler16kTo24k()
    const pieces: Int16Array[] = []
    for (let offset = 0, size = 1; offset < input.length; offset += size, size = (size * 7) % 397 || 1) {
      pieces.push(upsampler.push(input.subarray(offset, offset + size)))
    }
    expect([...join(...pieces)]).toEqual([...whole])
    // One second in is a second and a half out.
    expect(upsample16kTo24k(new Int16Array(16_000)).length).toBeGreaterThanOrEqual(23_998)
  })

  it('keeps the signal: a 440 Hz tone stays a 440 Hz tone', () => {
    const input = new Int16Array(16_000)
    for (let i = 0; i < input.length; i++) input[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * 10_000)
    const out = upsample16kTo24k(input)
    let maxError = 0
    for (let k = 0; k < out.length; k++) {
      const expected = Math.sin((2 * Math.PI * 440 * k) / 24_000) * 10_000
      maxError = Math.max(maxError, Math.abs((out[k] ?? 0) - expected))
    }
    // Linear interpolation of a 440 Hz tone sampled at 16 kHz is off by under 2% of full scale.
    expect(maxError).toBeLessThan(200)
  })

  it('encodes little-endian PCM16 as base64', () => {
    const pcm = Int16Array.from([0, 1, -1, 32767, -32768, 258, 7])
    expect(pcm16ToBase64(pcm)).toBe(Buffer.from(pcm.buffer).toString('base64'))
    expect(pcm16ToBase64(new Int16Array(0))).toBe('')
  })
})

describe('the realtime protocol', () => {
  it('derives the socket URL from the REST base URL', () => {
    expect(realtimeUrl('https://api.openai.com/v1')).toBe('wss://api.openai.com/v1/realtime?intent=transcription')
    expect(realtimeUrl('http://127.0.0.1:9000/v1/')).toBe('ws://127.0.0.1:9000/v1/realtime?intent=transcription')
  })

  it('configures a transcription session with keywords, languages and delay for the live model', () => {
    const event = sessionUpdateEvent({
      model: 'gpt-live-transcribe',
      language: 'de',
      vocabulary: ['Vocalis', 'a<b>c', 'line\nbreak', 'vocalis'],
      delay: 'low',
    })
    expect(event).toEqual({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: {
              model: 'gpt-live-transcribe',
              languages: ['de'],
              keywords: ['Vocalis', 'a b c', 'line break'],
              delay: 'low',
            },
            turn_detection: null,
          },
        },
      },
    })
  })

  it('leaves out what is not set, and uses language and prompt for older models', () => {
    const live = sessionUpdateEvent({ model: 'gpt-transcribe', language: 'auto', vocabulary: [], delay: 'low' })
    expect((live.session as { audio: { input: { transcription: unknown } } }).audio.input.transcription).toEqual({ model: 'gpt-transcribe' })
    const old = sessionUpdateEvent({ model: 'gpt-4o-transcribe', language: 'fr', vocabulary: ['Kubernetes'] })
    expect((old.session as { audio: { input: { transcription: unknown } } }).audio.input.transcription).toEqual({
      model: 'gpt-4o-transcribe',
      language: 'fr',
      prompt: 'Kubernetes',
    })
  })

  it('reads the server events it acts on', () => {
    expect(parseServerEvent('{"type":"input_audio_buffer.committed","item_id":"i1"}')).toEqual({ type: 'committed', itemId: 'i1' })
    expect(
      parseServerEvent('{"type":"conversation.item.input_audio_transcription.delta","item_id":"i1","content_index":0,"delta":"he"}'),
    ).toEqual({ type: 'delta', itemId: 'i1', contentIndex: 0, delta: 'he' })
    expect(
      parseServerEvent(
        '{"type":"conversation.item.input_audio_transcription.completed","item_id":"i1","content_index":0,"transcript":"Hi.","languages":["en"]}',
      ),
    ).toEqual({ type: 'completed', itemId: 'i1', contentIndex: 0, transcript: 'Hi.', language: 'en' })
    expect(
      parseServerEvent('{"type":"conversation.item.input_audio_transcription.failed","item_id":"i1","error":{"message":"bad audio"}}'),
    ).toEqual({ type: 'failed', itemId: 'i1', message: 'bad audio' })
    expect(parseServerEvent('{"type":"error","error":{"message":"nope","code":"invalid_value"}}')).toEqual({
      type: 'error',
      message: 'nope',
      code: 'invalid_value',
      eventId: null,
    })
    expect(parseServerEvent('{"type":"error","error":{"message":"empty","code":"input_audio_buffer_commit_empty","event_id":"c1"}}')).toEqual({
      type: 'error',
      message: 'empty',
      code: 'input_audio_buffer_commit_empty',
      eventId: 'c1',
    })
    expect(parseServerEvent('not json')).toBeNull()
    expect(parseServerEvent('{"type":"rate_limits.updated"}')).toEqual({ type: 'other', name: 'rate_limits.updated' })
  })

  it('streams only for OpenAI, unless switched off', () => {
    const settings = defaultSettings('darwin').transcription
    expect(streamingEnabled(settings)).toBe(true)
    expect(streamingEnabled({ ...settings, streaming: 'off' })).toBe(false)
    expect(streamingEnabled({ ...settings, provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1' })).toBe(false)
    expect(streamingEnabled({ ...settings, provider: 'custom', baseUrl: 'http://localhost:8080/v1' })).toBe(false)
    // Older saved settings have no streaming field: auto.
    const { streaming: _unused, ...older } = settings
    expect(streamingEnabled(older)).toBe(true)
  })
})

describe('the silence gate', () => {
  const run = (gate: SpeechGate, ...parts: Int16Array[]): GateEvent[] => parts.flatMap((part) => gate.push(part))
  const summary = (events: GateEvent[]): (string | number)[][] =>
    events.map((event) => (event.type === 'audio' ? ['audio', event.pcm.length / 16] : ['commit', event.startMs, event.endMs]))

  it('sends nothing for silence', () => {
    expect(run(new SpeechGate(), silence(5000))).toEqual([])
  })

  it('sends speech with 300 ms either side and commits at the pause, timed from our own offsets', () => {
    const gate = new SpeechGate()
    const events = run(gate, silence(2000), tone(1500), silence(1500))
    const audio = events.filter((event) => event.type === 'audio').reduce((total, event) => total + (event.type === 'audio' ? event.pcm.length : 0), 0)
    expect(audio / 16).toBe(300 + 1500 + 300)
    expect(events.at(-1)).toEqual({ type: 'commit', startMs: 1700, endMs: 3800 })
    // Nothing is sent after the commit while it stays quiet.
    expect(run(gate, silence(3000))).toEqual([])
  })

  it('handles audio arriving in pieces that do not line up with its frames', () => {
    const whole = summary(run(new SpeechGate(), join(silence(1000), tone(800), silence(1000))))
    const input = join(silence(1000), tone(800), silence(1000))
    const gate = new SpeechGate()
    const pieces: GateEvent[] = []
    for (let offset = 0; offset < input.length; offset += 777) pieces.push(...gate.push(input.subarray(offset, offset + 777)))
    const total = (events: GateEvent[]): number => events.reduce((sum, event) => sum + (event.type === 'audio' ? event.pcm.length : 0), 0)
    expect(total(pieces)).toBe(total(run(new SpeechGate(), input)))
    expect(pieces.filter((event) => event.type === 'commit')).toEqual([{ type: 'commit', startMs: 700, endMs: 2100 }])
    expect(whole.at(-1)).toEqual(['commit', 700, 2100])
  })

  it('keeps a short pause inside the turn', () => {
    const events = run(new SpeechGate(), silence(500), tone(1000), silence(300), tone(1000), silence(1000))
    expect(events.filter((event) => event.type === 'commit')).toEqual([{ type: 'commit', startMs: 200, endMs: 3100 }])
  })

  it('makes one turn per stretch of speech', () => {
    const events = run(new SpeechGate(), tone(1000), silence(1000), tone(500), silence(1000))
    expect(events.filter((event) => event.type === 'commit')).toEqual([
      { type: 'commit', startMs: 0, endMs: 1300 },
      { type: 'commit', startMs: 1700, endMs: 2800 },
    ])
  })

  it('ignores a click too short to be speech', () => {
    expect(run(new SpeechGate(), silence(1000), tone(100), silence(2000))).toEqual([])
  })

  it('commits a long run without pauses at the maximum length and carries on', () => {
    const events = run(new SpeechGate({ maxTurnMs: 5000 }), tone(12_000))
    expect(events.filter((event) => event.type === 'commit')).toEqual([
      { type: 'commit', startMs: 0, endMs: 5000 },
      { type: 'commit', startMs: 5000, endMs: 10_000 },
    ])
  })

  it('cuts a long run without pauses at its quietest moment, not through a word', () => {
    // 4 s of loud speech, a softer 100 ms between words, then more speech: no pause anywhere.
    const events = run(new SpeechGate({ maxTurnMs: 5000, cutWindowMs: 2500 }), tone(4000), tone(100, 0.05), tone(1500))
    const commits = events.filter((event) => event.type === 'commit')
    expect(commits[0]).toEqual({ type: 'commit', startMs: 0, endMs: 4100 })
    // Everything up to the cut went up before the commit, and the rest carries on as the next turn.
    const before = events.slice(0, events.indexOf(commits[0]!))
    expect(before.reduce((total, event) => total + (event.type === 'audio' ? event.pcm.length : 0), 0)).toBe(ms(4100))
  })

  it('never commits a turn of nothing but padding after a cut at the maximum length', () => {
    const gate = new SpeechGate({ maxTurnMs: 5000 })
    const events = run(gate, tone(5000), silence(3000))
    expect(events.filter((event) => event.type === 'commit')).toEqual([{ type: 'commit', startMs: 0, endMs: 5000 }])
    // Nothing went up after the commit, and nothing is left to flush.
    expect(events.at(-1)?.type).toBe('commit')
    expect(gate.flush()).toEqual([])
  })

  it('commits the turn in progress when the recording ends', () => {
    const gate = new SpeechGate()
    run(gate, silence(400), tone(1000))
    expect(summary(gate.flush())).toEqual([['commit', 100, 1400]])
    expect(gate.flush()).toEqual([])
  })
})

describe('the pause splitter for long dictations', () => {
  it('splits only after enough speech, at a pause', () => {
    const splitter = new PauseSplitter({ splitAfterMs: 3000, quietMs: 400 })
    expect(splitter.push(tone(2000))).toBe(false)
    expect(splitter.push(silence(500))).toBe(false) // a pause, but the turn is still short
    expect(splitter.push(tone(1000))).toBe(false)
    expect(splitter.push(silence(500))).toBe(true)
    expect(splitter.push(tone(2000))).toBe(false)
  })

  it('splits at the maximum length even without a pause', () => {
    const splitter = new PauseSplitter({ splitAfterMs: 1000, maxTurnMs: 4000 })
    expect(splitter.push(tone(3900))).toBe(false)
    expect(splitter.push(tone(200))).toBe(true)
  })
})

describe('turn ordering', () => {
  const span = { startMs: 0, endMs: 1000 }

  it('releases finals in commit order when completions arrive out of order', () => {
    const ledger = new TurnLedger()
    const a = (ledger.append(tone(200)), ledger.commit(span))
    const b = (ledger.append(tone(200)), ledger.commit(span))
    ledger.committed('item-a')
    ledger.committed('item-b')
    expect(ledger.completed('item-b', 'second', null)).toBe(b)
    expect(ledger.takeFinals()).toEqual([])
    expect(ledger.completed('item-a', 'first', null)).toBe(a)
    expect(ledger.takeFinals().map((turn) => turn.result?.text)).toEqual(['first', 'second'])
  })

  it('holds a completion that arrives before its committed event', () => {
    const ledger = new TurnLedger()
    ledger.append(tone(200))
    const turn = ledger.commit(span)
    expect(ledger.completed('item-a', 'early', 'en')).toBeNull()
    expect(ledger.committed('item-a')).toBe(turn)
    expect(turn?.result).toEqual({ text: 'early', info: { via: 'stream', language: 'en' } })
  })

  it('shows deltas that arrive before committed against the turn being spoken', () => {
    const ledger = new TurnLedger()
    const open = ledger.append(tone(200))
    expect(ledger.delta('item-a', 0, 'hel')).toEqual({ turn: open, text: 'hel' })
    expect(ledger.delta('item-a', 0, 'lo')).toEqual({ turn: open, text: 'hello' })
    ledger.commit(span)
    const next = ledger.append(tone(200))
    expect(ledger.delta('item-b', 0, 'next')).toEqual({ turn: next, text: 'next' })
    expect(ledger.committed('item-a')).toBe(open)
    expect(ledger.partialText(open)).toBe('hello')
  })

  it('shows a revised delta in place of the text it revises, and adds ordinary deltas', () => {
    expect(extendPartial('', 'the')).toBe('the')
    expect(extendPartial('the', ' theory')).toBe('the theory')
    expect(extendPartial('their going', ' to')).toBe('their going to')
    expect(extendPartial('their going to', "Their going to, the")).toBe('Their going to, the')
    expect(extendPartial('hello there', ' Hello there friend')).toBe('Hello there friend')
    const ledger = new TurnLedger()
    const turn = ledger.append(tone(200))
    ledger.delta('a', 0, 'we should')
    expect(ledger.delta('a', 0, 'We should ship')).toEqual({ turn, text: 'We should ship' })
  })

  it('names turns with its prefix', () => {
    const ledger = new TurnLedger('others')
    expect(ledger.append(tone(200)).id).toBe('others-1')
  })

  it('corrects a wrong guess when committed says otherwise', () => {
    const ledger = new TurnLedger()
    ledger.append(tone(200))
    const first = ledger.commit(span)!
    const second = ledger.append(tone(200))
    ledger.commit(span)
    // Deltas for the second item turn up first and are pinned on the first turn...
    ledger.delta('item-b', 0, 'two')
    // ...until the committed events put each item where it belongs.
    ledger.committed('item-a')
    ledger.committed('item-b')
    expect(first.itemId).toBe('item-a')
    expect(second.itemId).toBe('item-b')
    expect(ledger.partialText(second)).toBe('two')
    expect(ledger.partialText(first)).toBe('')
  })
})

/** An in-memory stand-in for the realtime service, driven step by step from the test. */
class ScriptedServer {
  sockets: { handlers: RealtimeSocketHandlers; sent: Record<string, unknown>[]; closed: boolean; headers: Record<string, string> }[] = []
  connect: RealtimeConnect = (request, handlers) => {
    const socket = { handlers, sent: [] as Record<string, unknown>[], closed: false, headers: request.headers ?? {} }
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
  emit(event: Record<string, unknown>): void {
    this.socket.handlers.onMessage(JSON.stringify(event))
  }
  handshake(): void {
    this.emit({ type: 'session.created' })
    this.emit({ type: 'session.updated' })
  }
  sentTypes(index = this.sockets.length - 1): string[] {
    return (this.sockets[index]?.sent ?? []).map((event) => String(event.type))
  }
  /** Samples of 24 kHz audio appended on a connection. */
  appended(index = this.sockets.length - 1): number {
    return (this.sockets[index]?.sent ?? [])
      .filter((event) => event.type === 'input_audio_buffer.append')
      .reduce((total, event) => total + Buffer.from(String(event.audio), 'base64').length / 2, 0)
  }
  committed(item: string): void {
    this.emit({ type: 'input_audio_buffer.committed', item_id: item })
  }
  delta(item: string, delta: string): void {
    this.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, content_index: 0, delta })
  }
  completed(item: string, transcript: string): void {
    this.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, content_index: 0, transcript })
  }
}

function openStream(server: ScriptedServer, options: Partial<StreamOpenOptions> = {}): RealtimeTranscriptStream {
  const transcriber = new RealtimeTranscriber({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-live-transcribe',
    delay: 'low',
    connect: server.connect,
    timing: { reconnectDelayMs: 100 },
  })
  return transcriber.start({ language: 'auto', vocabulary: ['Vocalis'], ...options })
}

function record(stream: RealtimeTranscriptStream) {
  const events: (string | number)[][] = []
  stream.on('partial', (id, text) => events.push(['partial', id, text]))
  stream.on('final', (id, text, span, info) => events.push(['final', id, text, span.startMs, info.via]))
  stream.on('error', (error) => events.push(['error', error.message]))
  return events
}

describe('the realtime stream', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('buffers audio until the session is configured, then streams it upsampled', async () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    stream.append(tone(500))
    expect(server.sentTypes()).toEqual([])
    expect(server.socket.headers).toEqual({ Authorization: 'Bearer sk-test' })
    server.emit({ type: 'session.created' })
    expect(server.socket.sent[0]).toMatchObject({ type: 'session.update', session: { type: 'transcription' } })
    server.emit({ type: 'session.updated' })
    await stream.ready
    stream.append(tone(500))
    expect(server.sentTypes()).toEqual(['session.update', 'input_audio_buffer.append', 'input_audio_buffer.append'])
    expect(server.appended()).toBeGreaterThanOrEqual(23_998)
    stream.cancel()
  })

  it('runs the normal flow: partials, then the final for each committed turn', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(500))
    server.delta('i1', 'hello')
    const id = stream.commit({ startMs: 0, endMs: 500 })
    server.committed('i1')
    server.delta('i1', ' world')
    server.completed('i1', 'Hello, world.')
    expect(events).toEqual([
      ['partial', id!, 'hello'],
      ['partial', id!, 'hello world'],
      ['final', id!, 'Hello, world.', 0, 'stream'],
    ])
    expect(server.sentTypes().at(-1)).toBe('input_audio_buffer.commit')
    stream.cancel()
  })

  it('releases out-of-order completions in commit order', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    stream.append(tone(300))
    stream.commit({ startMs: 300, endMs: 600 })
    server.committed('a')
    server.committed('b')
    server.completed('b', 'two')
    expect(events.filter((event) => event[0] === 'final')).toEqual([])
    server.completed('a', 'one')
    expect(events.filter((event) => event[0] === 'final').map((event) => event[2])).toEqual(['one', 'two'])
    stream.cancel()
  })

  it('uses the completed transcript when it revises the deltas', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    server.delta('a', 'their going')
    stream.commit({ startMs: 0, endMs: 300 })
    server.committed('a')
    server.completed('a', "They're going.")
    expect(events.at(-1)?.[2]).toBe("They're going.")
    stream.cancel()
  })

  it('does not commit too little audio', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    server.handshake()
    expect(stream.commit({ startMs: 0, endMs: 0 })).toBeNull()
    stream.append(tone(50))
    expect(stream.commit({ startMs: 0, endMs: 50 })).toBeNull()
    expect(server.sentTypes()).not.toContain('input_audio_buffer.commit')
    stream.cancel()
  })

  it('sends a turn the server failed on to the fallback', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(async (pcm: Int16Array) => ({ text: `file heard ${pcm.length / 16} ms`, language: 'en' }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    server.committed('a')
    server.emit({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'a', error: { message: 'audio unreadable' } })
    await vi.waitFor(() => expect(events.at(-1)).toEqual(['final', 'turn-1', 'file heard 400 ms', 0, 'file']))
    expect(fallback).toHaveBeenCalledOnce()
    stream.cancel()
  })

  it('without a fallback, a lost turn ends as failed and is reported', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    server.committed('a')
    server.emit({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'a', error: { message: 'audio unreadable' } })
    expect(events).toEqual([['final', 'turn-1', '', 0, 'failed']])
    stream.cancel()
  })

  it('treats an error during setup as fatal: no reconnect, and later turns go to the fallback', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(async () => ({ text: 'from file', language: null }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    stream.append(tone(400))
    server.emit({ type: 'session.created' })
    server.emit({ type: 'error', error: { message: 'Unknown model', code: 'invalid_value' } })
    await expect(stream.ready).rejects.toThrow('Unknown model')
    expect(server.sockets).toHaveLength(1)
    stream.commit({ startMs: 0, endMs: 400 })
    await vi.waitFor(() => expect(events.at(-1)).toEqual(['final', 'turn-1', 'from file', 0, 'file']))
    expect(events[0]).toEqual(['error', 'Live transcription failed: Unknown model'])
  })

  it('reports an error after setup without dropping the session, and loses a refused commit', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(async () => ({ text: 'from file', language: null }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(150))
    stream.commit({ startMs: 0, endMs: 150 })
    server.emit({ type: 'error', error: { message: 'buffer too small', code: 'input_audio_buffer_commit_empty' } })
    await vi.waitFor(() => expect(events.at(-1)).toEqual(['final', 'turn-1', 'from file', 0, 'file']))
    // The session carries on.
    stream.append(tone(300))
    stream.commit({ startMs: 150, endMs: 450 })
    server.committed('b')
    server.completed('b', 'still streaming')
    expect(events.at(-1)).toEqual(['final', 'turn-2', 'still streaming', 150, 'stream'])
    stream.cancel()
  })

  it('an unrelated error between commits and their committed events moves no text between turns', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(async () => ({ text: 'from file', language: null }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    stream.append(tone(300))
    stream.commit({ startMs: 300, endMs: 600 })
    // Mentions the buffer, but names no commit of ours.
    server.emit({ type: 'error', error: { message: 'Invalid audio buffer append', code: 'invalid_value' } })
    server.committed('a')
    server.committed('b')
    server.completed('a', 'one')
    server.completed('b', 'two')
    await Promise.resolve()
    expect(fallback).not.toHaveBeenCalled()
    expect(events).toEqual([
      ['error', 'Live transcription: Invalid audio buffer append'],
      ['final', 'turn-1', 'one', 0, 'stream'],
      ['final', 'turn-2', 'two', 300, 'stream'],
    ])
    stream.cancel()
  })

  it('pins a refused commit on the turn its event_id names', async () => {
    const server = new ScriptedServer()
    const fallback = vi.fn(async (pcm: Int16Array) => ({ text: `file ${pcm.length / 16}`, language: null }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    stream.append(tone(400))
    stream.commit({ startMs: 300, endMs: 700 })
    const commits = server.socket.sent.filter((event) => event.type === 'input_audio_buffer.commit')
    expect(commits.map((event) => event.event_id)).toEqual(['commit-turn-1', 'commit-turn-2'])
    server.emit({ type: 'error', error: { message: 'Refused', code: 'input_audio_buffer_commit_empty', event_id: 'commit-turn-2' } })
    server.committed('a')
    server.completed('a', 'one')
    await vi.waitFor(() => expect(events.filter((event) => event[0] === 'final')).toHaveLength(2))
    expect(events.filter((event) => event[0] === 'final')).toEqual([
      ['final', 'turn-1', 'one', 0, 'stream'],
      ['final', 'turn-2', 'file 400', 300, 'file'],
    ])
    // The next turn's committed still lands on the next turn.
    stream.append(tone(300))
    stream.commit({ startMs: 700, endMs: 1000 })
    server.committed('c')
    server.completed('c', 'three')
    expect(events.at(-1)).toEqual(['final', 'turn-3', 'three', 700, 'stream'])
    stream.cancel()
  })

  it('drops late deltas and finals for a turn the file model already finished', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const stream = openStream(server, { fallback: async () => ({ text: 'from file', language: null }) })
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    server.delta('a', 'one')
    stream.commit({ startMs: 0, endMs: 300 })
    // No committed and no final in time: the file model answers for turn 1.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(events.at(-1)).toEqual(['final', 'turn-1', 'from file', 0, 'file'])
    stream.append(tone(300))
    // The server catches up on turn 1 while turn 2 is being spoken.
    server.delta('a', ' more')
    server.committed('a')
    server.delta('a', ' and more')
    server.completed('a', 'One more and more.')
    server.delta('b', 'two')
    stream.commit({ startMs: 300, endMs: 600 })
    server.committed('b')
    server.completed('b', 'Two.')
    expect(events).toEqual([
      ['partial', 'turn-1', 'one'],
      ['final', 'turn-1', 'from file', 0, 'file'],
      ['partial', 'turn-2', 'two'],
      ['final', 'turn-2', 'Two.', 300, 'stream'],
    ])
    stream.cancel()
  })

  it('commits 101 ms but not 100 ms, so the service always gets its 100 ms at 24 kHz', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    server.handshake()
    stream.append(new Int16Array(1600).fill(8000))
    expect(stream.commit({ startMs: 0, endMs: 100 })).toBeNull()
    const fresh = new ScriptedServer()
    const other = openStream(fresh)
    fresh.handshake()
    other.append(new Int16Array(1616).fill(8000))
    expect(other.commit({ startMs: 0, endMs: 101 })).toBe('turn-1')
    expect(fresh.appended()).toBeGreaterThanOrEqual(2400)
    // A later turn, mid-stream, gets its 2400 too.
    const before = fresh.appended()
    other.append(new Int16Array(1616).fill(8000))
    expect(other.commit({ startMs: 101, endMs: 202 })).toBe('turn-2')
    expect(fresh.appended() - before).toBeGreaterThanOrEqual(2400)
    stream.cancel()
    other.cancel()
  })

  it('close() during the wait before a reconnect does not reconnect', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const fallback = vi.fn(
      () => new Promise<{ text: string; language: null }>((resolve) => setTimeout(() => resolve({ text: 'file', language: null }), 500)),
    )
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    server.socket.handlers.onClose(1006, '')
    let closed = false
    const closing = stream.close().then(() => (closed = true))
    await vi.advanceTimersByTimeAsync(1000)
    await closing
    expect(closed).toBe(true)
    expect(server.sockets).toHaveLength(1)
    expect(events).toEqual([['final', 'turn-1', 'file', 0, 'file']])
  })

  it('reconnects once after a drop: in-flight turns go to the fallback, the open turn is sent again', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const fallback = vi.fn(async (pcm: Int16Array) => ({ text: `file ${pcm.length / 16}`, language: null }))
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    stream.append(tone(600)) // the next turn, not yet committed
    server.socket.handlers.onClose(1006, '')
    await vi.advanceTimersByTimeAsync(0)
    expect(events.filter((event) => event[0] === 'final')).toEqual([['final', 'turn-1', 'file 400', 0, 'file']])

    stream.append(tone(200)) // arrives while disconnected
    await vi.advanceTimersByTimeAsync(100)
    expect(server.sockets).toHaveLength(2)
    server.handshake()
    // The whole open turn (600 + 200 ms) is sent on the new connection.
    expect(server.appended(1)).toBeGreaterThanOrEqual(Math.floor(800 * 24) - 2)
    stream.commit({ startMs: 400, endMs: 1200 })
    server.committed('c')
    server.completed('c', 'after reconnect')
    expect(events.at(-1)).toEqual(['final', 'turn-2', 'after reconnect', 400, 'stream'])
    expect(events.some((event) => event[0] === 'error')).toBe(false)

    // A second drop soon after is not retried; the stream falls back for good.
    server.socket.handlers.onClose(1006, 'gone again')
    await vi.advanceTimersByTimeAsync(1000)
    expect(server.sockets).toHaveLength(2)
    expect(events.at(-1)).toEqual(['error', 'Live transcription failed: gone again'])
    stream.append(tone(300))
    stream.commit({ startMs: 1200, endMs: 1500 })
    await vi.advanceTimersByTimeAsync(0)
    expect(events.at(-1)).toEqual(['final', 'turn-3', 'file 300', 1200, 'file'])
    stream.cancel()
  })

  it('does not retry a refused key', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.socket.handlers.onError({ message: 'OpenAI rejected the API key', status: 401 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(server.sockets).toHaveLength(1)
    expect(events).toEqual([['error', 'Live transcription failed: OpenAI rejected the API key']])
  })

  it('gives up on a slow final after the turn timeout, but takes the stream if it answers before the file', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    let answerFile: (value: { text: string; language: null }) => void = () => {}
    const fallback = vi.fn((_pcm: Int16Array, signal: AbortSignal) => {
      return new Promise<{ text: string; language: null }>((resolve, reject) => {
        answerFile = resolve
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
    const stream = openStream(server, { fallback })
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    server.committed('a')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fallback).toHaveBeenCalledOnce()
    server.completed('a', 'slow but here')
    answerFile({ text: 'file text', language: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual([['final', 'turn-1', 'slow but here', 0, 'stream']])
    stream.cancel()
  })

  it('close() waits for outstanding finals, then disconnects', async () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    stream.append(tone(100)) // never committed: dropped
    let closed = false
    const closing = stream.close().then(() => (closed = true))
    await Promise.resolve()
    expect(closed).toBe(false)
    server.committed('a')
    server.completed('a', 'done')
    await closing
    expect(events).toEqual([['final', 'turn-1', 'done', 0, 'stream']])
    expect(server.socket.closed).toBe(true)
  })

  it('close() hands finals that never come to the fallback after its time limit', async () => {
    vi.useFakeTimers()
    const server = new ScriptedServer()
    const stream = openStream(server, { fallback: async () => ({ text: 'rescued', language: null }) })
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    const closing = stream.close()
    await vi.advanceTimersByTimeAsync(10_000)
    await closing
    expect(events).toEqual([['final', 'turn-1', 'rescued', 0, 'file']])
  })

  it('cancel() closes at once and stays quiet', () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const events = record(stream)
    server.handshake()
    stream.append(tone(400))
    stream.cancel()
    expect(server.socket.closed).toBe(true)
    expect(server.sentTypes()).not.toContain('input_audio_buffer.commit')
    server.committed('a')
    server.completed('a', 'too late')
    expect(events).toEqual([])
  })
})

describe('live dictation', () => {
  it('commits at pauses in a long dictation and joins the turns in order', async () => {
    const server = new ScriptedServer()
    const stream = openStream(server)
    const live = new LiveDictation(stream, { splitAfterMs: 1000, quietMs: 300 })
    server.handshake()
    live.append(tone(1200))
    live.append(silence(400))
    expect(server.sentTypes().filter((type) => type === 'input_audio_buffer.commit')).toHaveLength(1)
    live.append(tone(800))
    const finished = live.finish()
    expect(server.sentTypes().filter((type) => type === 'input_audio_buffer.commit')).toHaveLength(2)
    server.committed('a')
    server.committed('b')
    server.completed('b', 'second part.')
    server.completed('a', 'First part,')
    await expect(finished).resolves.toEqual({ text: 'First part, second part.', language: null })
  })

  it('finish() settles after cancel(), whether called before or while waiting', async () => {
    const server = new ScriptedServer()
    const waiting = new LiveDictation(openStream(server))
    server.handshake()
    waiting.append(tone(800))
    const finished = waiting.finish()
    waiting.cancel()
    await expect(finished).rejects.toThrow('cancelled')

    const after = new LiveDictation(openStream(new ScriptedServer()))
    after.append(tone(800))
    after.cancel()
    await expect(after.finish()).rejects.toThrow('cancelled')
  })

  it('rejects when part of it was lost, so the file model takes over', async () => {
    const server = new ScriptedServer()
    const live = new LiveDictation(openStream(server))
    server.handshake()
    live.append(tone(800))
    const finished = live.finish()
    server.committed('a')
    server.emit({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'a', error: { message: 'nope' } })
    await expect(finished).rejects.toThrow('nope')
  })
})

describe('racing the stream against the file model', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const later = <T>(ms: number, value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))

  it('stream wins: the file model is never asked', async () => {
    vi.useFakeTimers()
    const file = vi.fn(async () => ({ text: 'file' }))
    const race = raceTranscription({ stream: later(800, { text: 'stream' }), file, graceMs: 1500 })
    await vi.advanceTimersByTimeAsync(800)
    await expect(race).resolves.toEqual({ result: { text: 'stream' }, via: 'stream' })
    expect(file).not.toHaveBeenCalled()
  })

  it('file wins: no final within the grace period, and the file answers first', async () => {
    vi.useFakeTimers()
    let fileSignal: AbortSignal | null = null
    const file = vi.fn((signal: AbortSignal) => {
      fileSignal = signal
      return later(500, { text: 'file' })
    })
    const race = raceTranscription({ stream: later(5000, { text: 'stream' }), file, graceMs: 1500 })
    await vi.advanceTimersByTimeAsync(1499)
    expect(file).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(501)
    await expect(race).resolves.toEqual({ result: { text: 'file' }, via: 'file' })
    expect(fileSignal!.aborted).toBe(false)
  })

  it('the stream can still win after the file model has been asked, which is then called off', async () => {
    vi.useFakeTimers()
    let fileSignal: AbortSignal | null = null
    const file = vi.fn((signal: AbortSignal) => {
      fileSignal = signal
      return later(3000, { text: 'file' })
    })
    const race = raceTranscription({ stream: later(2000, { text: 'stream' }), file, graceMs: 1500 })
    await vi.advanceTimersByTimeAsync(2000)
    await expect(race).resolves.toEqual({ result: { text: 'stream' }, via: 'stream' })
    expect(fileSignal!.aborted).toBe(true)
  })

  it('stream fails: the file model is asked at once', async () => {
    vi.useFakeTimers()
    const file = vi.fn(async () => ({ text: 'file' }))
    const race = raceTranscription({ stream: Promise.reject(new Error('socket gone')), file, graceMs: 1500 })
    await vi.advanceTimersByTimeAsync(0)
    expect(file).toHaveBeenCalledOnce()
    await expect(race).resolves.toEqual({ result: { text: 'file' }, via: 'file' })
  })

  it('an empty stream result is checked against the file model', async () => {
    const race = raceTranscription({ stream: Promise.resolve({ text: '' }), file: async () => ({ text: 'words' }) })
    await expect(race).resolves.toEqual({ result: { text: 'words' }, via: 'file' })
    const bothEmpty = raceTranscription({ stream: Promise.resolve({ text: '' }), file: async () => ({ text: '' }) })
    await expect(bothEmpty).resolves.toEqual({ result: { text: '' }, via: 'stream' })
  })

  it('both fail: the file error is reported', async () => {
    const race = raceTranscription({
      stream: Promise.reject(new Error('socket gone')),
      file: async () => {
        throw new Error('file model down')
      },
    })
    await expect(race).rejects.toThrow('file model down')
  })

  it('cancelling stops the race', async () => {
    const controller = new AbortController()
    const race = raceTranscription<{ text: string }>({ stream: new Promise(() => {}), file: () => new Promise(() => {}), signal: controller.signal })
    controller.abort(new Error('cancelled'))
    await expect(race).rejects.toThrow('cancelled')
  })
})
