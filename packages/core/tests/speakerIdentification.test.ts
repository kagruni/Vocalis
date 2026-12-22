import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { encodeWav } from '../src/audio'
import { CALL_APPS } from '../src/calls'
import { ProviderError } from '../src/providers'
import {
  DIARIZE_SHUTDOWN_AT,
  DiarizeEventParser,
  OBSERVATION_STALE_MS,
  SPEAKER_WATCH_RULES,
  applySuggestions,
  buildSpeakerSuggestionPrompt,
  changedNames,
  cleanObservedName,
  diarize,
  diarizeFields,
  isSelfMarker,
  liveNameFor,
  MAX_DIARIZE_DURATION_MS,
  mergeWatchRules,
  nameSpans,
  nameVoices,
  parseDiarizedJson,
  parseSpeakerReport,
  parseSpeakerSuggestions,
  pcmPieces,
  pickClipWindow,
  planRequestParts,
  renameInText,
  replacedLines,
  separateParts,
  separatePcm,
  separatorAvailability,
  splitRun,
  stripSelfMarker,
  translationLanguages,
  usableReference,
  utf8Decode,
  voteLiveNames,
  watchRuleFor,
  wavDurationMs,
  type DiarizedSegment,
  type KnownSpeaker,
} from '../src/speakers'
import type { MeetingSegment } from '../src/types'

// A stand-in for OpenAI's transcription endpoint with the speaker-labelling model.

interface Captured {
  url: string
  headers: IncomingMessage['headers']
  body: Buffer
}

let server: Server
let baseUrl: string
let requests: Captured[] = []
let respond: (request: Captured, res: ServerResponse) => void = (_request, res) => res.writeHead(500).end()

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const captured = { url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) }
      requests.push(captured)
      respond(captured, res)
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
})

/** The form fields of a multipart body, in order (the file's content left out). */
function fields(request: Captured): [string, string][] {
  const boundary = /boundary=(.+)$/.exec(String(request.headers['content-type']))![1]!
  const parts = request.body.toString('latin1').split(`--${boundary}`).slice(1, -1)
  return parts.map((part) => {
    const name = /name="([^"]+)"/.exec(part)![1]!
    const value = part.slice(part.indexOf('\r\n\r\n') + 4, -2)
    return [name, name === 'file' ? `<${/filename="([^"]+)"/.exec(part)?.[1]} ${/Content-Type: (\S+)/.exec(part)?.[1]}>` : value]
  })
}

const json = (body: unknown) => (_request: Captured, res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const clip = (seconds: number): Uint8Array => encodeWav(new Int16Array(16_000 * seconds).fill(500))

describe('diarize (OpenAI speaker-labelled transcription)', () => {
  it('sends the model, the diarized format, automatic chunking and known speakers paired by position', async () => {
    respond = json({
      text: 'ignored',
      segments: [
        { type: 'transcript.text.segment', id: 'seg_2', speaker: 'B', start: 4.2, end: 6, text: ' Thursday works. ' },
        { type: 'transcript.text.segment', id: 'seg_1', speaker: 'Voice 1', start: 0.5, end: 3.25, text: 'Shall we ship?' },
        { speaker: 'C', start: 'soon', end: 2, text: 'malformed time' },
        { speaker: '', start: 1, end: 2, text: 'no speaker' },
        { speaker: 'D', start: 7, end: 8, text: '   ' },
      ],
    })
    const known: KnownSpeaker[] = [
      { name: 'Voice 1', wav: clip(3) },
      { name: 'Voice 2', wav: clip(2) },
    ]
    const seen: DiarizedSegment[] = []
    const segments = await diarize({
      baseUrl,
      apiKey: 'sk-test',
      audio: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]),
      filename: 'others-0.webm',
      mimeType: 'audio/webm',
      known,
      stream: false,
      onSegment: (segment) => seen.push(segment),
    })
    expect(segments).toEqual([
      { speaker: 'Voice 1', startMs: 500, endMs: 3250, text: 'Shall we ship?' },
      { speaker: 'B', startMs: 4200, endMs: 6000, text: 'Thursday works.' },
    ])
    expect(seen).toEqual(segments)
    const request = requests[0]!
    expect(request.url).toBe('/v1/audio/transcriptions')
    expect(request.headers.authorization).toBe('Bearer sk-test')
    const sent = fields(request)
    expect(sent.slice(0, 3)).toEqual([
      ['model', 'gpt-4o-transcribe-diarize'],
      ['response_format', 'diarized_json'],
      ['chunking_strategy', 'auto'],
    ])
    // No prompt, logprobs or timestamp granularities: the model takes none of them.
    expect(sent.map(([name]) => name)).not.toContain('prompt')
    expect(sent.filter(([name]) => name === 'known_speaker_names[]').map(([, value]) => value)).toEqual(['Voice 1', 'Voice 2'])
    const references = sent.filter(([name]) => name === 'known_speaker_references[]').map(([, value]) => value)
    expect(references).toHaveLength(2)
    expect(references[0]).toBe(`data:audio/wav;base64,${Buffer.from(known[0]!.wav).toString('base64')}`)
    expect(sent.at(-1)).toEqual(['file', '<others-0.webm audio/webm>'])
  })

  it('passes at most four known speakers', () => {
    const known = Array.from({ length: 6 }, (_, index) => ({ name: `Voice ${index + 1}`, wav: clip(2) }))
    const sent = diarizeFields({ known, stream: true })
    expect(sent.filter(([name]) => name === 'known_speaker_names[]')).toHaveLength(4)
    expect(sent.filter(([name]) => name === 'known_speaker_references[]')).toHaveLength(4)
    expect(sent).toContainEqual(['stream', 'true'])
  })

  it('reads the streamed answer as segments arrive, even when events and characters are cut across pieces', async () => {
    const events = [
      { type: 'transcript.text.segment', id: 'a', speaker: 'A', start: 0, end: 1.5, text: 'Grüß dich 👋' },
      { type: 'transcript.text.segment', id: 'b', speaker: 'B', start: 1.6, end: 3, text: 'Hello' },
      { type: 'transcript.text.done', text: 'Grüß dich 👋 Hello' },
    ]
    const stream = Buffer.from(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
    respond = (_request, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      // Odd-sized pieces split the emoji's bytes and the blank lines between events.
      let offset = 0
      const send = (): void => {
        if (offset >= stream.length) {
          res.end()
          return
        }
        res.write(stream.subarray(offset, offset + 7))
        offset += 7
        setImmediate(send)
      }
      send()
    }
    const order: string[] = []
    const segments = await diarize({
      baseUrl,
      apiKey: 'sk-test',
      audio: new Uint8Array(10),
      filename: 'others-1.webm',
      mimeType: 'audio/webm',
      stream: true,
      onSegment: (segment) => order.push(segment.text),
    })
    expect(order).toEqual(['Grüß dich 👋', 'Hello'])
    expect(segments.map((segment) => [segment.speaker, segment.startMs, segment.endMs])).toEqual([
      ['A', 0, 1500],
      ['B', 1600, 3000],
    ])
    expect(requests[0]!.headers.accept).toBe('text/event-stream')
    expect(fields(requests[0]!)).toContainEqual(['stream', 'true'])
  })

  it('fails when the stream breaks off or reports an error', () => {
    const cut = new DiarizeEventParser()
    cut.push(`data: ${JSON.stringify({ type: 'transcript.text.segment', speaker: 'A', start: 0, end: 1, text: 'hi' })}\n\n`)
    expect(() => cut.finish()).toThrow(/stopped before it finished/)
    const failed = new DiarizeEventParser()
    expect(() => failed.push(`data: ${JSON.stringify({ type: 'error', error: { message: 'audio too long' } })}\n\n`)).toThrow(/audio too long/)
  })

  it('turns HTTP failures and unreadable answers into provider errors', async () => {
    respond = (_request, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad key' } }))
    }
    await expect(diarize({ baseUrl, apiKey: 'x', audio: new Uint8Array(4), filename: 'a.webm', mimeType: 'audio/webm' })).rejects.toThrow(
      'The speaker service rejected the API key',
    )
    expect(() => parseDiarizedJson({ text: 'no segments' })).toThrow(ProviderError)
    expect(() => parseDiarizedJson('nonsense')).toThrow(ProviderError)
    await expect(
      diarize({ baseUrl, apiKey: 'x', audio: new Uint8Array(26 * 1024 * 1024), filename: 'a.webm', mimeType: 'audio/webm' }),
    ).rejects.toThrow(/25 MB/)
  })

  it('decodes UTF-8 without TextDecoder, replacing broken bytes', () => {
    expect(utf8Decode(new Uint8Array(Buffer.from('Ünïcødé ✓ 🎙')))).toBe('Ünïcødé ✓ 🎙')
    expect(utf8Decode(new Uint8Array([0x61, 0x80, 0x62]))).toBe('a�b')
  })
})

describe('separator availability', () => {
  const base = { method: 'openai' as const, provider: 'openai' as const, hasKey: true }
  it('is available with OpenAI and a key until the shutdown date', () => {
    expect(separatorAvailability({ ...base, now: Date.UTC(2026, 11, 2) })).toEqual({ ok: true })
    expect(separatorAvailability({ ...base, now: DIARIZE_SHUTDOWN_AT - 1 })).toEqual({ ok: true })
  })

  it('reports unavailable from 26 Feb 2027, whatever else is set', () => {
    const after = separatorAvailability({ ...base, now: DIARIZE_SHUTDOWN_AT })
    expect(after).toMatchObject({ ok: false, reason: 'retired' })
    expect(DIARIZE_SHUTDOWN_AT).toBe(Date.UTC(2027, 1, 26))
    expect(separatorAvailability({ ...base, provider: 'groq', now: DIARIZE_SHUTDOWN_AT + 1 })).toMatchObject({ reason: 'retired' })
  })

  it('says why otherwise', () => {
    const now = Date.UTC(2026, 11, 2)
    expect(separatorAvailability({ ...base, method: 'off', now })).toMatchObject({ ok: false, reason: 'off' })
    expect(separatorAvailability({ ...base, provider: 'groq', now })).toMatchObject({ ok: false, reason: 'needsOpenAI' })
    expect(separatorAvailability({ ...base, hasKey: false, now })).toMatchObject({ ok: false, reason: 'noKey' })
  })
})

describe('pickClipWindow', () => {
  it('takes the longest clean stretch, cut where another voice talks over it', () => {
    const own = [
      { startMs: 0, endMs: 3_000 },
      { startMs: 3_200, endMs: 9_000 }, // joined with the first: 0–9 s
      { startMs: 20_000, endMs: 23_000 },
    ]
    const others = [{ startMs: 4_000, endMs: 4_500 }]
    // 0–4 s and 4.5–9 s remain; the longer is 4.5–9 s, kept clear of its edges.
    expect(pickClipWindow(own, others)).toEqual({ startMs: 4_750, endMs: 8_750 })
  })

  it('trims long stretches to the middle and gives up on short ones', () => {
    expect(pickClipWindow([{ startMs: 0, endMs: 60_000 }], [])).toEqual({ startMs: 26_000, endMs: 34_000 })
    expect(pickClipWindow([{ startMs: 0, endMs: 1_500 }], [])).toBeNull()
    expect(pickClipWindow([{ startMs: 0, endMs: 1_500 }], [], { minMs: 1_000 })).toEqual({ startMs: 0, endMs: 1_500 })
  })
})

/** A diarization stand-in: given what each part says, by label. */
function partAnswers(answers: DiarizedSegment[][]) {
  const calls: { part: number; known: string[] }[] = []
  return {
    calls,
    diarize: async (part: number, known: KnownSpeaker[]): Promise<DiarizedSegment[]> => {
      calls.push({ part, known: known.map((speaker) => speaker.name) })
      return answers[part] ?? []
    },
  }
}

const line = (speaker: string, startS: number, endS: number, text = `${speaker} at ${startS}`): DiarizedSegment => ({
  speaker,
  startMs: startS * 1000,
  endMs: endS * 1000,
  text,
})

describe('separateParts', () => {
  const HALF_HOUR = 30 * 60_000

  it('carries voices across parts with reference clips cut from the raw audio', async () => {
    const stub = partAnswers([
      [line('A', 0, 12), line('B', 13, 20), line('A', 21, 25)],
      // The model labels known voices with the names it was given; a new voice gets a letter.
      [line('Voice 2', 1, 5), line('Voice 1', 6, 9), line('A', 10, 14)],
    ])
    const cuts: [number, number][] = []
    const result = await separateParts({
      parts: [0, 1],
      offsetMs: (part) => part * HALF_HOUR,
      diarize: (part, known) => stub.diarize(part, known),
      clip: (startMs, endMs) => {
        cuts.push([startMs, endMs])
        return clip((endMs - startMs) / 1000)
      },
      signal: new AbortController().signal,
    })
    expect(stub.calls).toEqual([
      { part: 0, known: [] },
      // Longest talker first.
      { part: 1, known: ['Voice 1', 'Voice 2'] },
    ])
    // Clips come from the first part's own clean speech, 2–10 s long.
    expect(cuts).toHaveLength(2)
    for (const [start, end] of cuts) {
      expect(end - start).toBeGreaterThanOrEqual(2_000)
      expect(end - start).toBeLessThanOrEqual(10_000)
      expect(end).toBeLessThanOrEqual(25_000)
    }
    expect(result.referencesUsed).toBe(true)
    expect(result.voices.map((voice) => voice.key)).toEqual(['v1', 'v2', 'v3'])
    // Times are moved to meeting time; "Voice 2" in part 2 is the same voice as "B" in part 1.
    expect(result.segments.map((segment) => [segment.voice, segment.startMs])).toEqual([
      ['v1', 0],
      ['v2', 13_000],
      ['v1', 21_000],
      ['v2', HALF_HOUR + 1_000],
      ['v1', HALF_HOUR + 6_000],
      ['v3', HALF_HOUR + 10_000],
    ])
  })

  it('passes only the four longest talkers, and keeps voices separate when no clip can be cut', async () => {
    const five = ['A', 'B', 'C', 'D', 'E'].map((label, index) => line(label, index * 20, index * 20 + 3 + index))
    const stub = partAnswers([five, [line('A', 0, 3)], []])
    const result = await separateParts({
      parts: [0, 1, 2],
      offsetMs: (part) => part * HALF_HOUR,
      diarize: (part, known) => stub.diarize(part, known),
      clip: (startMs, endMs) => clip((endMs - startMs) / 1000),
      signal: new AbortController().signal,
    })
    // E talked longest (7 s), A least (3 s): A is left out of the four.
    expect(stub.calls[1]!.known).toEqual(['Voice 5', 'Voice 4', 'Voice 3', 'Voice 2'])
    // Part 2's "A" matches none of them, so it is a new voice for the user to merge.
    expect(result.voices).toHaveLength(6)

    // Without the raw audio there are no clips, so every part stands alone.
    const alone = partAnswers([[line('A', 0, 5)], [line('A', 0, 5)]])
    const separate = await separateParts({
      parts: [0, 1],
      offsetMs: (part) => part * HALF_HOUR,
      diarize: (part, known) => alone.diarize(part, known),
      clip: () => null,
      signal: new AbortController().signal,
    })
    expect(alone.calls[1]!.known).toEqual([])
    expect(separate.referencesUsed).toBe(false)
    expect(separate.voices.map((voice) => voice.key)).toEqual(['v1', 'v2'])
  })

  it('offers remembered voices in the spare places and reports the ones matched', async () => {
    const stub = partAnswers([[line('Remembered 2', 0, 6), line('A', 7, 12)], [line('Voice 1', 0, 4)]])
    const result = await separateParts({
      parts: [0, 1],
      offsetMs: (part) => part * HALF_HOUR,
      remembered: [
        { id: 'person-ada', wav: clip(3) },
        { id: 'person-grace', wav: clip(3) },
      ],
      diarize: (part, known) => stub.diarize(part, known),
      clip: (startMs, endMs) => clip((endMs - startMs) / 1000),
      signal: new AbortController().signal,
    })
    expect(stub.calls[0]!.known).toEqual(['Remembered 1', 'Remembered 2'])
    // Grace was heard (and carries her saved clip); Ada was not, so she is still offered.
    expect(stub.calls[1]!.known).toEqual(['Voice 1', 'Voice 2', 'Remembered 1'])
    expect(result.voices.find((voice) => voice.key === 'v1')).toMatchObject({ rememberedId: 'person-grace' })
    expect(result.voices.find((voice) => voice.key === 'v2')).toMatchObject({ rememberedId: null })
  })

  it('never passes a reference clip outside 2–10 s, which would fail the whole request', async () => {
    const stub = partAnswers([[line('A', 0, 12), line('B', 13, 20)], [line('A', 0, 5)], [line('A', 0, 5)]])
    let cuts = 0
    const result = await separateParts({
      parts: [0, 1, 2],
      offsetMs: (part) => part * HALF_HOUR,
      // The raw audio ends early: the first clips come back a second long, later ones are fine.
      clip: (startMs, endMs) => (++cuts <= 2 ? clip(1) : clip((endMs - startMs) / 1000)),
      remembered: [
        { id: 'too-short', wav: clip(1) },
        { id: 'too-long', wav: clip(12) },
        { id: 'not-wav', wav: new Uint8Array([1, 2, 3]) },
        { id: 'fine', wav: clip(4) },
      ],
      diarize: (part, known) => stub.diarize(part, known),
      signal: new AbortController().signal,
    })
    expect(stub.calls[0]!.known).toEqual(['Remembered 1'])
    // The short clips were left out; clips were cut again after the second part.
    expect(stub.calls[1]!.known).toEqual(['Remembered 1'])
    expect(stub.calls[2]!.known[0]).toBe('Voice 1')
    expect(result.voices.length).toBeGreaterThan(0)
  })

  it('reads how long a WAV clip is', () => {
    expect(wavDurationMs(clip(3))).toBe(3_000)
    expect(wavDurationMs(new Uint8Array([1, 2]))).toBeNull()
    expect(usableReference(clip(2))).toBe(true)
    expect(usableReference(clip(1.9))).toBe(false)
    expect(usableReference(clip(10.5))).toBe(false)
    expect(usableReference(null)).toBe(false)
  })

  it('stops when cancelled', async () => {
    const controller = new AbortController()
    const run = separateParts({
      parts: [0, 1],
      offsetMs: () => 0,
      diarize: async () => {
        controller.abort(new Error('timeout'))
        return [line('A', 0, 3)]
      },
      clip: () => null,
      signal: controller.signal,
    })
    await expect(run).rejects.toThrow('timeout')
  })
})

describe('planning the requests', () => {
  const MIN = 60_000
  it('sends parts within the limits as they are, and longer or bigger ones as pieces of the raw audio', () => {
    const parts = [
      { file: 'others-0.webm', offsetMs: 0, durationMs: 20 * MIN, bytes: 5_000_000 },
      { file: 'others-1.webm', offsetMs: 30 * MIN, durationMs: 30 * MIN, bytes: 7_000_000 },
      { file: 'others-2.webm', offsetMs: 60 * MIN, durationMs: 5 * MIN, bytes: 26_000_000 },
    ]
    expect(MAX_DIARIZE_DURATION_MS).toBeLessThan(1400_000)
    const { send, skipped } = planRequestParts({ parts, hasSpool: true })
    expect(skipped).toEqual([])
    expect(send.map((part) => [part.file, part.offsetMs, part.durationMs, part.pcm ?? null])).toEqual([
      ['others-0.webm', 0, 20 * MIN, null],
      ['others-1.webm', 30 * MIN, 10 * MIN, { startMs: 30 * MIN, endMs: 40 * MIN }],
      ['others-1.webm', 40 * MIN, 10 * MIN, { startMs: 40 * MIN, endMs: 50 * MIN }],
      ['others-1.webm', 50 * MIN, 10 * MIN, { startMs: 50 * MIN, endMs: 60 * MIN }],
      ['others-2.webm', 60 * MIN, 5 * MIN, { startMs: 60 * MIN, endMs: 65 * MIN }],
    ])
    // Without the raw audio they are left out.
    const alone = planRequestParts({ parts, hasSpool: false })
    expect(alone.send.map((part) => part.file)).toEqual(['others-0.webm'])
    expect(alone.skipped.map((part) => part.file)).toEqual(['others-1.webm', 'others-2.webm'])
  })
})

describe('live names', () => {
  it('cleans names read from meeting apps', () => {
    expect(cleanObservedName('  Ada Lovelace (Host) ')).toBe('Ada Lovelace')
    expect(cleanObservedName('Grace Hopper is speaking')).toBe('Grace Hopper')
    expect(cleanObservedName('You')).toBeNull()
    expect(cleanObservedName('(You)')).toBeNull()
    expect(cleanObservedName('12345')).toBeNull()
    expect(parseSpeakerReport({ speaking: ['Ada (Presenting)', 'Grace', 'Ada', 7, 'Me'], self: 'Grace (You)' })).toEqual({
      speaking: ['Ada'],
      self: 'Grace',
    })
    expect(parseSpeakerReport({ speaking: 'Ada' })).toBeNull()
  })

  it('counts a name until the next report without it, and at most 1.5 s after the last one', () => {
    const spans = nameSpans([
      { atMs: 0, speaking: ['Ada'] },
      { atMs: 500, speaking: ['Ada'] },
      { atMs: 1000, speaking: [] },
      { atMs: 5000, speaking: ['Grace'] },
      // The helper went quiet: Grace counts for 1.5 s after her last report.
      { atMs: 20_000, speaking: [] },
    ])
    expect(spans.get('Ada')).toEqual([{ startMs: 0, endMs: 1000 }])
    expect(spans.get('Grace')).toEqual([{ startMs: 5000, endMs: 5000 + OBSERVATION_STALE_MS }])
  })

  it('names a voice when one name showed for at least 60% of its speech, each name once', () => {
    const reports = (name: string, fromMs: number, toMs: number) =>
      Array.from({ length: (toMs - fromMs) / 500 }, (_, index) => ({ atMs: fromMs + index * 500, speaking: [name] }))
    const observations = [...reports('Ada', 0, 10_000), ...reports('Grace', 10_000, 13_000), ...reports('Self', 20_000, 30_000)]
    const votes = voteLiveNames(
      [
        { key: 'v1', spans: [{ startMs: 0, endMs: 10_000 }] },
        // Grace showed 10–12.5 s, counting until 14 s: 4 of 7 s is 57%, not enough.
        { key: 'v2', spans: [{ startMs: 10_000, endMs: 17_000 }] },
        // Ada again, but she is taken by the voice she fits better.
        { key: 'v3', spans: [{ startMs: 2_000, endMs: 4_000 }, { startMs: 4_000, endMs: 5_000 }] },
        { key: 'v4', spans: [{ startMs: 20_000, endMs: 30_000 }] },
      ],
      observations,
      { exclude: ['self'] },
    )
    expect([...votes]).toEqual([['v1', 'Ada']])
    expect(liveNameFor({ startMs: 10_500, endMs: 12_500 }, observations)).toBe('Grace')
  })
})

describe('naming voices', () => {
  const voices = [
    { key: 'v1', rememberedId: null, talkMs: 10_000, firstMs: 30_000 },
    { key: 'v2', rememberedId: 'person-grace', talkMs: 5_000, firstMs: 1_000 },
    { key: 'v3', rememberedId: null, talkMs: 4_000, firstMs: 50_000 },
  ]
  const segments = [
    { voice: 'v2', startMs: 1_000, endMs: 6_000, text: 'Morning.' },
    { voice: 'v1', startMs: 30_000, endMs: 40_000, text: 'Thanks, everyone.' },
    { voice: 'v3', startMs: 50_000, endMs: 54_000, text: 'Hi, it is Priya.' },
  ]

  it('numbers voices by first appearance and prefers live names, then remembered voices', () => {
    const observations = Array.from({ length: 20 }, (_, index) => ({ atMs: 30_000 + index * 500, speaking: ['Ada Lovelace'] }))
    expect(nameVoices({ voices, segments, observations })).toEqual([
      { key: 'v2', label: 'Speaker 1', name: null, personId: 'person-grace', source: 'voice' },
      { key: 'v1', label: 'Speaker 2', name: 'Ada Lovelace', personId: null, source: 'live' },
      { key: 'v3', label: 'Speaker 3', name: null, personId: null, source: null },
    ])
  })

  it('adds suggestions only to unnamed voices, never repeating a name', () => {
    const named = nameVoices({ voices, segments, observations: [] })
    const result = applySuggestions(
      named,
      new Map([
        ['Speaker 1', 'Grace Hopper'],
        ['Speaker 2', 'Priya Patel'],
        ['Speaker 3', 'Priya Patel'],
      ]),
    )
    expect(result.map((voice) => [voice.label, voice.name, voice.source])).toEqual([
      ['Speaker 1', null, 'voice'],
      ['Speaker 2', 'Priya Patel', 'suggested'],
      ['Speaker 3', null, null],
    ])
  })

  it('asks the model with the transcript, the attendees and the voices to name', () => {
    const prompt = buildSpeakerSuggestionPrompt({
      lines: [
        { speaker: 'Me', startMs: 0, text: 'Thanks, Priya.' },
        { speaker: 'Speaker 2', startMs: 65_000, text: 'Sure.\nNext topic.' },
      ],
      unnamed: ['Speaker 2'],
      attendees: ['Priya Patel', 'Sam Okoro'],
      known: ['Ada Lovelace'],
    })
    expect(prompt.system).toContain('Reply with JSON only')
    expect(prompt.system).toContain('a name said in a line usually refers to someone else')
    expect(prompt.user).toBe(
      '<meeting>\nVoices to name: Speaker 2\nAttendees: Priya Patel, Sam Okoro\nAlready named: Ada Lovelace\n</meeting>\n\n' +
        '<transcript>\n[00:00] Me: Thanks, Priya.\n[01:05] Speaker 2: Sure. Next topic.\n</transcript>',
    )
  })

  it('reads suggestions defensively', () => {
    const reply = `Here you go:\n{"speakers":[{"label":"speaker 2","name":" Priya  Patel ","evidence":"x"},{"label":"Speaker 3","name":"Me"},{"label":"Speaker 9","name":"Sam"},{"label":"Speaker 4","name":"Priya Patel"}]}`
    expect([...parseSpeakerSuggestions(reply, ['Speaker 2', 'Speaker 3', 'Speaker 4'])]).toEqual([['Speaker 2', 'Priya Patel']])
    expect(parseSpeakerSuggestions('no json here', ['Speaker 1']).size).toBe(0)
    expect(parseSpeakerSuggestions('{"speakers": "nope"}', ['Speaker 1']).size).toBe(0)
  })
})

describe('correcting speakers', () => {
  const seg = (id: number, speaker: 'me' | 'others', speakerId: string | null, startMs: number): MeetingSegment => ({
    id,
    speaker,
    speakerId,
    startMs,
    endMs: startMs + 1000,
    text: `line ${id}`,
  })

  it('splits from a line to the end of its run; the user\'s own lines do not end it', () => {
    const segments = [seg(1, 'others', 'a', 0), seg(2, 'others', 'a', 1000), seg(3, 'me', null, 2000), seg(4, 'others', 'a', 3000), seg(5, 'others', 'b', 4000), seg(6, 'others', 'a', 5000)]
    expect(splitRun(segments, 2)).toEqual([2, 4])
    expect(splitRun(segments, 6)).toEqual([6])
    expect(splitRun(segments, 99)).toEqual([])
  })

  it('rewrites names in the notes in one pass, so names can be swapped', () => {
    const text = 'Speaker 1 will send the deck. Speaker 12 and Speaker 2 review it. Speaker 1s are not names.'
    expect(
      renameInText(text, [
        { from: 'Speaker 1', to: 'Speaker 2' },
        { from: 'Speaker 2', to: 'Speaker 1' },
        { from: 'Speaker 12', to: 'Priya' },
      ]),
    ).toBe('Speaker 2 will send the deck. Priya and Speaker 1 review it. Speaker 1s are not names.')
  })

  it('leaves a name that already has the longer form alone when renaming to it', () => {
    expect(renameInText('Sam said hi. Sam Smith agreed. Dr Sam Smith left.', [{ from: 'Sam', to: 'Sam Smith' }])).toBe(
      'Sam Smith said hi. Sam Smith agreed. Dr Sam Smith left.',
    )
    // The longer form may also add before the name.
    expect(renameInText('Sam spoke; Dr Sam replied.', [{ from: 'Sam', to: 'Dr Sam' }])).toBe('Dr Sam spoke; Dr Sam replied.')
    expect(renameInText('Sam Smithers and Sam', [{ from: 'Sam', to: 'Sam Smith' }])).toBe('Sam Smith Smithers and Sam Smith')
  })

  it('replaces only live lines inside the audio sent that a separated line overlaps', () => {
    const lines = [
      { id: 1, startMs: 0, endMs: 5_000 },
      { id: 2, startMs: 6_000, endMs: 9_000 },
      { id: 3, startMs: 25 * 60_000, endMs: 25 * 60_000 + 4_000 },
      { id: 4, startMs: 10_000, endMs: 10_000 },
    ]
    const sent = [{ startMs: 0, endMs: 20 * 60_000 }]
    const separated = [
      { startMs: 500, endMs: 4_000 },
      { startMs: 9_500, endMs: 11_000 },
      // Speech the model heard where the part was not sent can't happen; this checks the span rule.
      { startMs: 25 * 60_000, endMs: 25 * 60_000 + 1_000 },
    ]
    // 2 was dropped by the model, 3 is outside the audio sent; 4 is a zero-length line inside a separated one.
    expect(replacedLines(lines, sent, separated).map((line) => line.id)).toEqual([1, 4])
  })

  it('lists the names changed since the notes were written', () => {
    const speakers = [
      { id: 'a', displayName: 'Priya Patel' },
      { id: 'b', displayName: 'Speaker 2' },
      { id: 'c', displayName: 'Sam' },
    ]
    expect(changedNames({ a: 'Speaker 1', b: 'Speaker 2' }, speakers)).toEqual([{ from: 'Speaker 1', to: 'Priya Patel' }])
    expect(changedNames(null, speakers)).toEqual([])
  })

  it('translates separated lines into the language of the lines they replace', () => {
    const replaced = [
      { startMs: 0, endMs: 5000, translationLanguage: null },
      { startMs: 5000, endMs: 10_000, translationLanguage: 'fr' },
    ]
    expect(
      translationLanguages(replaced, [
        { startMs: 500, endMs: 4000 },
        { startMs: 4500, endMs: 9000 },
        { startMs: 12_000, endMs: 13_000 },
      ]),
    ).toEqual([null, 'fr', null])
  })
})

describe('where to look for live names', () => {
  it('ships Meet in Chromium browsers first, and skips rules not filled in', () => {
    const meet = SPEAKER_WATCH_RULES.find((rule) => rule.id === 'meet-chromium')!
    expect(meet.host).toBe('meet.google.com')
    for (const id of meet.appIds) expect(CALL_APPS.find((app) => app.id === id)?.browser).toBe(true)
    // Unfilled rules are never run.
    expect(watchRuleFor({ appId: 'chrome', service: 'meet' })).toBeNull()
  })

  it('takes corrections from a file, checking every field', () => {
    const rules = mergeWatchRules(SPEAKER_WATCH_RULES, {
      rules: [
        { id: 'meet-chromium', speakingClasses: ['is-talking', 5], nameClasses: ['tile-name'], verified: true },
        { id: 'custom', appIds: ['zoom'], speakingClasses: ['active'], nameAttributes: ['AXTitle', 'AXEvil'] },
        { speakingClasses: ['no id'] },
        'junk',
      ],
    })
    const meet = rules.find((rule) => rule.id === 'meet-chromium')!
    expect(meet).toMatchObject({ speakingClasses: ['is-talking'], nameClasses: ['tile-name'], host: 'meet.google.com', verified: true })
    expect(rules.find((rule) => rule.id === 'custom')).toMatchObject({ appIds: ['zoom'], nameAttributes: ['AXTitle'] })
    expect(watchRuleFor({ appId: 'brave', service: 'meet' }, rules)?.id).toBe('meet-chromium')
    expect(watchRuleFor({ appId: 'brave', service: 'zoom' }, rules)).toBeNull()
    expect(mergeWatchRules(SPEAKER_WATCH_RULES, 'not rules')).toHaveLength(SPEAKER_WATCH_RULES.length)
  })

  it('takes the user\'s own tile only by a bracketed marker at the end of the name', () => {
    for (const rule of SPEAKER_WATCH_RULES) for (const marker of rule.selfMarkers) expect(isSelfMarker(marker)).toBe(true)
    expect(isSelfMarker('You')).toBe(false)
    expect(isSelfMarker('(You)')).toBe(true)
    expect(isSelfMarker('[me]')).toBe(true)
    const markers = ['(You)', 'You']
    expect(stripSelfMarker('Priya Patel (You)', markers)).toBe('Priya Patel')
    expect(stripSelfMarker('priya (you)', markers)).toBe('priya')
    expect(stripSelfMarker('(You)', markers)).toBe('')
    expect(stripSelfMarker('Youssef', markers)).toBeNull()
    expect(stripSelfMarker('You', markers)).toBeNull()
    expect(stripSelfMarker('Sam (You) Okoro', markers)).toBeNull()
    expect(stripSelfMarker('Sam(You)', markers)).toBeNull()
    // Bare words are dropped from corrections too.
    const rules = mergeWatchRules(SPEAKER_WATCH_RULES, [{ id: 'meet-chromium', selfMarkers: ['You', '(You)', '(Du)'] }])
    expect(rules.find((rule) => rule.id === 'meet-chromium')!.selfMarkers).toEqual(['(You)', '(Du)'])
  })
})

describe('separating raw audio (the phone)', () => {
  it('cuts the recording at pauses and every ten minutes', () => {
    const MIN = 60_000
    expect(pcmPieces(25 * MIN)).toEqual([
      { startMs: 0, endMs: 10 * MIN },
      { startMs: 10 * MIN, endMs: 20 * MIN },
      { startMs: 20 * MIN, endMs: 25 * MIN },
    ])
    expect(pcmPieces(12 * MIN, [3 * MIN, 0, 12 * MIN, 3 * MIN])).toEqual([
      { startMs: 0, endMs: 3 * MIN },
      { startMs: 3 * MIN, endMs: 12 * MIN },
    ])
    expect(pcmPieces(0)).toEqual([])
  })

  it('sends each piece as WAV, reads clips asynchronously, and puts lines in meeting time', async () => {
    const answers = [
      { segments: [{ speaker: 'A', start: 0, end: 6, text: 'Hello there.' }, { speaker: 'B', start: 7, end: 12, text: 'Hi.' }] },
      { segments: [{ speaker: 'Voice 1', start: 1, end: 4, text: 'Again.' }] },
    ]
    let call = 0
    respond = (_request, res) => json(answers[call++] ?? { segments: [] })(_request, res)
    const reads: [number, number][] = []
    const result = await separatePcm({
      pieces: [
        { startMs: 0, endMs: 15_000 },
        { startMs: 100_000, endMs: 110_000 },
      ],
      audio: {
        wav: async (startMs, endMs) => {
          reads.push([startMs, endMs])
          return clip(Math.max(0, (endMs - startMs) / 1000))
        },
      },
      baseUrl,
      apiKey: 'sk-test',
      signal: new AbortController().signal,
    })
    expect(requests).toHaveLength(2)
    expect(requests[0]!.headers.authorization).toBe('Bearer sk-test')
    expect(fields(requests[0]!)).toContainEqual(['file', '<meeting-0s.wav audio/wav>'])
    expect(fields(requests[0]!).find(([name]) => name === 'stream')).toBeUndefined()
    // The second piece offers the first piece's voices, from clips read between requests.
    expect(fields(requests[1]!).filter(([name]) => name === 'known_speaker_names[]').map(([, value]) => value)).toContain('Voice 1')
    expect(fields(requests[1]!)).toContainEqual(['file', '<meeting-100s.wav audio/wav>'])
    expect(reads[0]).toEqual([0, 15_000])
    expect(result.segments.map((segment) => [segment.voice, segment.startMs, segment.text])).toEqual([
      ['v1', 0, 'Hello there.'],
      ['v2', 7_000, 'Hi.'],
      ['v1', 101_000, 'Again.'],
    ])
  })

  it('skips a piece with no audio', async () => {
    respond = json({ segments: [] })
    const result = await separatePcm({
      pieces: [{ startMs: 0, endMs: 5_000 }],
      audio: { wav: async () => null },
      baseUrl,
      apiKey: null,
      signal: new AbortController().signal,
    })
    expect(requests).toHaveLength(0)
    expect(result.segments).toEqual([])
  })
})
