import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import { LiveDictation, raceTranscription, type TranscriptStream } from '@undertone/core/streaming'
import type { DeepPartial, Settings } from '@undertone/core/types'
import { ProviderResolver } from '../src/main/providers/resolver'
import { SecretStore } from '../src/main/store/secretStore'
import { startStandIn, type StandIn, type StandInBehaviour } from './helpers/realtimeStandIn'

// The desktop transport (`ws`) and the core protocol together, against a local stand-in server.

const KEY = 'sk-test-realtime'
let dir: string
let standIn: StandIn

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-realtime-'))
})
afterEach(async () => {
  await standIn?.close()
  rmSync(dir, { recursive: true, force: true })
})

async function setup(behaviour: Partial<StandInBehaviour> = {}, patch: DeepPartial<Settings> = {}) {
  standIn = await startStandIn(behaviour)
  const settings = mergeSettings(defaultSettings('darwin'), {
    transcription: { provider: 'openai', baseUrl: standIn.baseUrl },
    ...patch,
  })
  const secrets = new SecretStore(join(dir, 'secrets.json'), {
    isAvailable: () => false,
    encrypt: (plain) => Buffer.from(plain),
    decrypt: (encrypted) => encrypted.toString(),
  })
  return new ProviderResolver(() => settings, secrets, { OPENAI_API_KEY: KEY })
}

const tone = (ms: number): Int16Array => {
  const pcm = new Int16Array(ms * 16)
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i / 5) * 8000)
  return pcm
}

function events(stream: TranscriptStream) {
  const log: (string | number)[][] = []
  stream.on('partial', (id, text) => log.push(['partial', id, text]))
  stream.on('final', (id, text, span, info) => log.push(['final', id, text, span.startMs, info.via]))
  stream.on('error', (error) => log.push(['error', error.message]))
  return log
}

const until = async (check: () => boolean, timeoutMs = 4000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('realtime transcription over a socket', () => {
  it('connects with the key, sets up a transcription session and streams 24 kHz audio', async () => {
    const resolver = await setup({}, { language: 'de' })
    const live = resolver.streaming()
    expect(live).not.toBeNull()
    const stream = live!.start({ language: 'de', vocabulary: ['Vocalis'] })
    const log = events(stream)
    stream.append(tone(1000)) // before the socket is ready: buffered
    await stream.ready
    stream.append(tone(500))
    const id = stream.commit({ startMs: 0, endMs: 1500 })
    await until(() => log.some((event) => event[0] === 'final'))
    expect(log.at(-1)).toEqual(['final', id!, 'turn 1', 0, 'stream'])

    const connection = standIn.connections[0]!
    expect(connection.url).toBe('/v1/realtime?intent=transcription')
    expect(connection.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(connection.session).toEqual({
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          transcription: { model: 'gpt-live-transcribe', languages: ['de'], keywords: ['Vocalis'], delay: 'low' },
          turn_detection: null,
        },
      },
    })
    expect(connection.appendedSamples).toBeGreaterThanOrEqual(1500 * 24 - 2)
    expect(connection.appendedSamples).toBeLessThanOrEqual(1500 * 24)
    stream.cancel()
  })

  it('is off for other services, when switched off, and without a key', async () => {
    expect((await setup({}, { transcription: { streaming: 'off' } })).streaming()).toBeNull()
    await standIn.close()
    expect((await setup({}, { transcription: { provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1' } })).streaming()).toBeNull()
    await standIn.close()
    standIn = await startStandIn()
    const secrets = new SecretStore(join(dir, 'none.json'), {
      isAvailable: () => false,
      encrypt: (plain) => Buffer.from(plain),
      decrypt: (encrypted) => encrypted.toString(),
    })
    expect(new ProviderResolver(() => defaultSettings('darwin'), secrets, {}).streaming()).toBeNull()
  })

  it('releases out-of-order completions in commit order', async () => {
    const stream = (await setup({ outOfOrder: true })).streaming()!.start({ language: 'auto', vocabulary: [] })
    const log = events(stream)
    for (let turn = 0; turn < 4; turn++) {
      stream.append(tone(300))
      stream.commit({ startMs: turn * 300, endMs: turn * 300 + 300 })
    }
    await until(() => log.filter((event) => event[0] === 'final').length === 4)
    expect(log.filter((event) => event[0] === 'final').map((event) => event[2])).toEqual(['turn 1', 'turn 2', 'turn 3', 'turn 4'])
    stream.cancel()
  })

  it('shows deltas that arrive before committed, and takes the revised final', async () => {
    const stream = (await setup({ deltasBeforeCommitted: true, reviseDeltas: true, transcript: () => 'Final words.' }))
      .streaming()!
      .start({ language: 'auto', vocabulary: [] })
    const log = events(stream)
    stream.append(tone(400))
    await until(() => log.some((event) => event[0] === 'partial'))
    expect(log[0]).toEqual(['partial', 'turn-1', 'draft'])
    stream.commit({ startMs: 0, endMs: 400 })
    await until(() => log.some((event) => event[0] === 'final'))
    expect(log).toEqual([
      ['partial', 'turn-1', 'draft'],
      ['partial', 'turn-1', 'draft words'],
      ['final', 'turn-1', 'Final words.', 0, 'stream'],
    ])
    stream.cancel()
  })

  it('sends a failed turn to the file model, and a refused commit too', async () => {
    const files: number[] = []
    const stream = (await setup({ failTurns: [1], refuseTurns: [2] })).streaming()!.start({
      language: 'auto',
      vocabulary: [],
      fallback: async (pcm) => {
        files.push(pcm.length)
        return { text: `file ${files.length}`, language: null }
      },
    })
    const log = events(stream)
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    stream.append(tone(200))
    stream.commit({ startMs: 300, endMs: 500 })
    stream.append(tone(300))
    stream.commit({ startMs: 500, endMs: 800 })
    await until(() => log.filter((event) => event[0] === 'final').length === 3)
    expect(log.filter((event) => event[0] === 'final')).toEqual([
      ['final', 'turn-1', 'file 1', 0, 'file'],
      ['final', 'turn-2', 'file 2', 300, 'file'],
      ['final', 'turn-3', 'turn 3', 500, 'stream'],
    ])
    // The file model got exactly the turn's own 16 kHz audio.
    expect(files).toEqual([300 * 16, 200 * 16])
    stream.cancel()
  })

  it('falls back for good when the session is refused', async () => {
    const stream = (await setup({ refuseSession: "Model 'gpt-nope' does not exist" })).streaming()!.start({
      language: 'auto',
      vocabulary: [],
      fallback: async () => ({ text: 'from file', language: null }),
    })
    const log = events(stream)
    await expect(stream.ready).rejects.toThrow("gpt-nope")
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    await until(() => log.some((event) => event[0] === 'final'))
    expect(log).toEqual([
      ['error', "Live transcription failed: Model 'gpt-nope' does not exist"],
      ['final', 'turn-1', 'from file', 0, 'file'],
    ])
    expect(standIn.connections).toHaveLength(1)
  })

  it('reports a refused key without retrying', async () => {
    const stream = (await setup({ upgradeStatus: 401 })).streaming()!.start({ language: 'auto', vocabulary: [] })
    const log = events(stream)
    await expect(stream.ready).rejects.toThrow('rejected the API key')
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(log).toEqual([['error', 'Live transcription failed: The live transcription service rejected the API key']])
  })

  it('reconnects after a mid-turn drop: the lost turn goes to the file model, the open turn is sent again', async () => {
    const stream = (await setup({ dropAtTurns: [1] })).streaming()!.start({
      language: 'auto',
      vocabulary: [],
      fallback: async (pcm) => ({ text: `file ${pcm.length / 16} ms`, language: null }),
    })
    const log = events(stream)
    await stream.ready
    stream.append(tone(400))
    stream.commit({ startMs: 0, endMs: 400 })
    stream.append(tone(600)) // the next turn is under way when the connection goes
    await until(() => standIn.connections.length === 2 && standIn.connections[1]!.session !== null)
    await until(() => standIn.connections[1]!.appendedSamples >= 600 * 24 - 2)
    stream.append(tone(200))
    stream.commit({ startMs: 400, endMs: 1200 })
    await until(() => log.filter((event) => event[0] === 'final').length === 2)
    expect(log.filter((event) => event[0] === 'final')).toEqual([
      ['final', 'turn-1', 'file 400 ms', 0, 'file'],
      ['final', 'turn-2', 'turn 2', 400, 'stream'],
    ])
    expect(standIn.connections[1]!.appendedSamples).toBeGreaterThanOrEqual(800 * 24 - 2)
    stream.cancel()
  })

  it('close() waits for slow finals', async () => {
    const stream = (await setup({ finalDelayMs: 300 })).streaming()!.start({ language: 'auto', vocabulary: [] })
    const log = events(stream)
    stream.append(tone(300))
    stream.commit({ startMs: 0, endMs: 300 })
    await stream.close()
    expect(log.filter((event) => event[0] === 'final')).toEqual([['final', 'turn-1', 'turn 1', 0, 'stream']])
  })

  it('dictation: the stream wins when it is quick, the file model when the final is slow', async () => {
    const resolver = await setup({ finalDelayMs: 20, transcript: () => 'streamed text' })
    const file = async (): Promise<{ text: string; language: string | null }> => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { text: 'file text', language: 'en' }
    }
    const quick = new LiveDictation(resolver.streaming()!.start({ language: 'auto', vocabulary: [] }))
    quick.append(tone(800))
    await expect(raceTranscription({ stream: quick.finish(), file, graceMs: 3000 })).resolves.toMatchObject({ via: 'stream', result: { text: 'streamed text' } })

    standIn.set({ finalDelayMs: 5000 })
    const slow = new LiveDictation(resolver.streaming()!.start({ language: 'auto', vocabulary: [] }))
    slow.append(tone(800))
    await expect(raceTranscription({ stream: slow.finish(), file, graceMs: 150 })).resolves.toMatchObject({ via: 'file', result: { text: 'file text' } })
    slow.cancel()

    standIn.set({ finalDelayMs: 5, failTurns: [3] })
    const failing = new LiveDictation(resolver.streaming()!.start({ language: 'auto', vocabulary: [] }))
    failing.append(tone(800))
    const started = Date.now()
    await expect(raceTranscription({ stream: failing.finish(), file, graceMs: 10_000 })).resolves.toMatchObject({ via: 'file' })
    // Straight to the file model, without waiting out the grace period.
    expect(Date.now() - started).toBeLessThan(5000)
  }, 20_000)

  it('the Settings test opens a session and commits a second of audio', async () => {
    // Cleanup off, so only the speech service is contacted.
    const resolver = await setup({ transcript: () => '' }, { cleanup: { enabled: false, meetings: false } })
    const result = await resolver.test()
    expect(result.transcription).toEqual({
      ok: true,
      detail: 'OpenAI gpt-transcribe is responding, and live transcription with gpt-live-transcribe works',
    })
    expect(standIn.connections).toHaveLength(1)
    expect(standIn.connections[0]!.commits).toBe(1)
    expect(standIn.connections[0]!.appendedSamples).toBeGreaterThanOrEqual(24_000 - 2)

    standIn.set({ refuseSession: 'Unknown model' })
    const refused = await resolver.test()
    expect(refused.transcription.ok).toBe(false)
    expect(refused.transcription.detail).toBe(
      'OpenAI gpt-transcribe is responding, but live transcription with gpt-live-transcribe failed: Live transcription failed: Unknown model',
    )
  })
})
