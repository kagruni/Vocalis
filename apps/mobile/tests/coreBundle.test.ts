import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildCoreBundle } from '../core-bundle/build.mjs'

// The keyboard runs the core bundle in a bare JavaScriptCore context: the ECMAScript built-ins
// and nothing else, plus the `UndertoneHost` object the keyboard's Swift code defines. A Node
// `vm` context is the closest stand-in available off a Mac: V8 with only its built-ins. These
// tests load the real bundle into one, with a fake host, and drive every function the keyboard
// calls. Nothing here reaches a real provider.

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

type Reply = { status: number; headers?: Record<string, string>; body: string } | { error: string } | 'hang'

function makeHost(reply: (request: Sent) => Reply) {
  const sent: Sent[] = []
  const cancelled: number[] = []
  const logs: string[] = []
  let nextId = 1
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  return {
    sent,
    cancelled,
    logs,
    host: {
      fetch(requestJson: string, callback: (responseJson: string) => void): number {
        const id = nextId++
        const request = JSON.parse(requestJson) as Sent
        sent.push(request)
        const answer = reply(request)
        if (answer !== 'hang') {
          setTimeout(() => callback(JSON.stringify('error' in answer ? answer : { headers: {}, ...answer })), 1)
        }
        return id
      },
      cancelFetch(id: number) {
        cancelled.push(id)
      },
      setTimeout(callback: () => void, ms: number): number {
        const id = nextId++
        timers.set(id, setTimeout(callback, ms))
        return id
      },
      clearTimeout(id: number) {
        clearTimeout(timers.get(id))
        timers.delete(id)
      },
      log(message: string) {
        logs.push(message)
      },
    },
  }
}

let dir: string
let bundle: string
const snapshot = readFileSync(join(import.meta.dirname, 'fixtures/keyboard/snapshot.json'), 'utf8')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'undertone-core-bundle-'))
  const { output, bytes } = await buildCoreBundle(join(dir, 'undertone-core.js'))
  bundle = readFileSync(output, 'utf8')
  // The keyboard's memory budget is tight; keep the bundle small.
  expect(bytes).toBeLessThan(200 * 1024)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

interface Core {
  apiVersion: number
  fieldInfo(hints: string, snapshot: string, remembered: string): string
  rememberStyle(remembered: string, kind: string, style: string): string
  transcriptionRequest(snapshot: string, apiKey: string | null): string
  transcriptionResult(status: number, body: string, callback: (json: string) => void): void
  cleanUp(request: string, callback: (json: string) => void): void
  polish(request: string, callback: (json: string) => void): void
  ask(request: string, callback: (json: string) => void): void
  cancel(jobId: string): void
  countWords(text: string): number
}

/** A fresh context with only the ECMAScript built-ins and the host. */
function load(reply: (request: Sent) => Reply = () => ({ status: 500, body: '' })) {
  const fake = makeHost(reply)
  const context = vm.createContext({ UndertoneHost: fake.host })
  // V8 gives every context a `console`; JavaScriptCore's need not, so the bundle must not use it.
  vm.runInContext('delete globalThis.console', context)
  const missing = vm.runInContext(
    `['process','require','module','Buffer','window','document','navigator','fetch','URL','TextEncoder','setTimeout','AbortController','AbortSignal','console','queueMicrotask','structuredClone'].filter((name) => typeof globalThis[name] !== 'undefined')`,
    context,
  ) as string[]
  expect([...missing]).toEqual([])
  vm.runInContext(bundle, context, { filename: 'undertone-core.js' })
  const core = vm.runInContext('UndertoneCore', context) as Core
  return { core, ...fake }
}

function call(run: (callback: (json: string) => void) => void): Promise<Record<string, unknown>> {
  return new Promise((resolve) => run((json) => resolve(JSON.parse(json) as Record<string, unknown>)))
}

const withSnapshot = (patch: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(snapshot), ...patch })

describe('core bundle in a bare JavaScript context', () => {
  it('loads without Node, DOM or web globals and defines UndertoneCore', () => {
    const { core } = load()
    expect(core.apiVersion).toBe(2)
    expect(core.countWords('one two  three')).toBe(3)
  })

  it('reads field hints into a kind, category and style', () => {
    const { core } = load()
    const info = (hints: object, remembered = '{}') => JSON.parse(core.fieldInfo(JSON.stringify(hints), snapshot, remembered)) as Record<string, unknown>
    // The fixture's keyboard default category is `work`, whose style is casual.
    expect(info({ keyboardType: 'default' })).toEqual({ kind: 'text', category: 'work', style: 'casual', handOff: false })
    expect(info({ keyboardType: 'URL' })).toEqual({ kind: 'url', category: 'other', style: 'formal', handOff: false })
    expect(info({ keyboardType: 'numberPad' })).toMatchObject({ kind: 'number', handOff: true })
    expect(info({ textContentType: 'emailAddress' })).toMatchObject({ handOff: true })
    const remembered = core.rememberStyle('{}', 'text', 'veryCasual')
    expect(JSON.parse(remembered)).toEqual({ byKind: { text: 'veryCasual' }, last: 'veryCasual' })
    expect(info({ keyboardType: 'default' }, remembered)).toMatchObject({ style: 'veryCasual' })
    // Damaged input never throws.
    expect(JSON.parse(core.fieldInfo('nope', 'nope', 'nope'))).toMatchObject({ kind: 'text', category: 'personal', style: 'casual' })
  })

  it('describes the transcription upload for Swift to send', () => {
    const { core } = load()
    const request = JSON.parse(core.transcriptionRequest(snapshot, ' sk-test ')) as { url: string; headers: Record<string, string>; fields: [string, string][]; timeoutMs: number }
    expect(request.url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(request.headers).toEqual({ Authorization: 'Bearer sk-test' })
    expect(request.timeoutMs).toBe(60_000)
    expect(request.fields).toEqual(
      expect.arrayContaining([
        ['model', 'gpt-transcribe'],
        ['response_format', 'json'],
      ]),
    )
    // The dictionary and the user's name bias recognition.
    expect(request.fields.map(([, value]) => value)).toEqual(expect.arrayContaining(['Undertone', 'Sam Example']))
    expect(JSON.parse(core.transcriptionRequest(snapshot, null))).toEqual({ error: 'Add a speech-to-text API key in Undertone' })
    const custom = withSnapshot({ transcription: { provider: 'custom', baseUrl: 'http://192.168.1.2:8000/v1/', model: 'whisper' } })
    expect(JSON.parse(core.transcriptionRequest(custom, null))).toMatchObject({ url: 'http://192.168.1.2:8000/v1/audio/transcriptions', headers: {} })
    expect(JSON.parse(core.transcriptionRequest('{}', 'k'))).toEqual({ error: 'Open Undertone to finish setting up speech-to-text' })
  })

  it('reads the transcription answer in the app’s words', async () => {
    const { core } = load()
    expect(await call((done) => core.transcriptionResult(200, '{"text":" hello there ","language":"en"}', done))).toEqual({ ok: true, text: 'hello there', language: 'en' })
    expect(await call((done) => core.transcriptionResult(401, '{"error":{"message":"bad key"}}', done))).toEqual({
      ok: false,
      message: 'The transcription service rejected the API key',
    })
    expect(await call((done) => core.transcriptionResult(500, 'oops', done))).toEqual({ ok: false, message: 'The transcription service is having trouble (500)' })
    expect(await call((done) => core.transcriptionResult(200, '<html>', done))).toMatchObject({ ok: false })
  })

  it('cleans up through Claude via the host’s fetch, with the app’s rules', async () => {
    const { core, sent } = load(() => ({
      status: 200,
      body: JSON.stringify({ content: [{ type: 'text', text: 'Send it to my address' }], stop_reason: 'end_turn' }),
    }))
    const result = await call((done) =>
      core.cleanUp(
        JSON.stringify({
          jobId: 'j1',
          rawText: 'um send it to my address',
          snapshot: JSON.parse(snapshot),
          category: 'work',
          style: 'veryCasual',
          textBeforeCursor: 'Hi Alex,',
          textAfterCursor: 'Thanks',
          keys: { cleanup: 'sk-ant-test', transcription: 'sk-test' },
        }),
        done,
      ),
    )
    // The snippet "my address" expands after cleanup.
    expect(result).toEqual({ ok: true, text: 'Send it to 1 Example Street', warning: null, wordCount: 6 })
    expect(sent).toHaveLength(1)
    const request = sent[0]!
    expect(request.url).toBe('https://api.anthropic.com/v1/messages?beta=true')
    expect(request.method).toBe('POST')
    expect(request.headers['x-api-key']).toBe('sk-ant-test')
    const body = JSON.parse(request.body ?? '{}') as { model: string; messages: { content: string }[] }
    expect(body.model).toBe('claude-opus-5-5')
    const user = body.messages[0]?.content ?? ''
    expect(user).toContain('Very casual')
    expect(user).toContain('Never use exclamation marks')
    expect(user).toContain('<text_before_cursor>\nHi Alex,')
    expect(user).toContain('<text_after_cursor>\nThanks')
    expect(user).toContain('um send it to my address')
  })

  it('falls back to the raw transcript when cleanup fails', async () => {
    const { core } = load(() => ({ error: 'The Internet connection appears to be offline.', offline: true }))
    const result = await call((done) =>
      core.cleanUp(JSON.stringify({ jobId: 'j2', rawText: 'hello there', snapshot: JSON.parse(snapshot), category: 'personal', style: 'casual', keys: { cleanup: 'k' } }), done),
    )
    expect(result).toMatchObject({ ok: true, text: 'Hello there' })
    expect(String(result.warning)).toContain('Cleanup failed, so the raw transcript was used')
  })

  it('skips the model when cleanup is off or has no key', async () => {
    const off = load()
    const result = await call((done) =>
      off.core.cleanUp(
        JSON.stringify({ jobId: 'j3', rawText: 'hello', snapshot: { ...JSON.parse(snapshot), cleanup: { enabled: false } }, category: 'other', style: 'formal', keys: {} }),
        done,
      ),
    )
    expect(result).toMatchObject({ ok: true, text: 'Hello', warning: null })
    expect(off.sent).toHaveLength(0)

    const noKey = load()
    const missing = await call((done) =>
      noKey.core.cleanUp(JSON.stringify({ jobId: 'j4', rawText: 'hello', snapshot: JSON.parse(snapshot), category: 'other', style: 'formal', keys: {} }), done),
    )
    expect(String(missing.warning)).toContain('Add a Claude API key')
  })

  it('shares the speech key with an OpenAI-style cleanup endpoint on the same service', async () => {
    const { core, sent } = load(() => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: 'Hi.' } }] }) }))
    const shared = { ...JSON.parse(snapshot), cleanup: { enabled: true, provider: 'openai-compatible', model: 'gpt-x', baseUrl: 'https://API.openai.com:443/v1' } }
    await call((done) => core.cleanUp(JSON.stringify({ jobId: 'j5', rawText: 'hi', snapshot: shared, category: 'other', style: 'formal', keys: { transcription: 'sk-speech' } }), done))
    expect(sent[0]?.url).toBe('https://API.openai.com:443/v1/chat/completions')
    expect(sent[0]?.headers.Authorization).toBe('Bearer sk-speech')
  })

  it('cancels a job and the request behind it', async () => {
    const { core, cancelled } = load(() => 'hang')
    const pending = call((done) =>
      core.cleanUp(JSON.stringify({ jobId: 'j6', rawText: 'hello', snapshot: JSON.parse(snapshot), category: 'other', style: 'formal', keys: { cleanup: 'k' } }), done),
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
    core.cancel('j6')
    expect(await pending).toMatchObject({ ok: false, cancelled: true })
    expect(cancelled).toHaveLength(1)
  })

  const claude = (text: string) => () => ({ status: 200, body: JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }) })
  const userMessage = (sent: Sent[]) => (JSON.parse(sent[0]?.body ?? '{}') as { messages: { content: string }[] }).messages[0]?.content ?? ''

  it('runs command mode on the selection, with no raw-transcript fallback', async () => {
    const { core, sent } = load(claude('Shorter text.'))
    const result = await call((done) =>
      core.cleanUp(
        JSON.stringify({ jobId: 'c1', mode: 'command', selection: 'A much longer piece of text.', rawText: 'make it shorter', snapshot: JSON.parse(snapshot), category: 'work', style: 'casual', keys: { cleanup: 'k' } }),
        done,
      ),
    )
    expect(result).toEqual({ ok: true, text: 'Shorter text.', warning: null, wordCount: 2 })
    expect(userMessage(sent)).toContain('<selected_text>\nA much longer piece of text.')
    expect(userMessage(sent)).toContain('<instruction>\nmake it shorter')

    const failing = load(() => ({ status: 500, body: '' }))
    const failed = await call((done) =>
      failing.core.cleanUp(JSON.stringify({ jobId: 'c2', mode: 'command', selection: 'x', rawText: 'shorter', snapshot: JSON.parse(snapshot), category: 'work', style: 'casual', keys: { cleanup: 'k' } }), done),
    )
    expect(failed).toMatchObject({ ok: false, fatal: true })
  })

  it('hands a spoken rule back instead of text', async () => {
    const { core } = load(claude('{"rule": "Never use exclamation marks", "scope": {"category": "email"}}'))
    const result = await call((done) =>
      core.cleanUp(JSON.stringify({ jobId: 'c3', mode: 'command', selection: '', rawText: 'from now on no exclamation marks in emails', snapshot: JSON.parse(snapshot), category: 'work', style: 'casual', keys: { cleanup: 'k' } }), done),
    )
    expect(result).toEqual({
      ok: true,
      text: '',
      wordCount: 0,
      rule: { text: 'Never use exclamation marks', scope: { category: 'email' }, message: 'Saved: never use exclamation marks · Email' },
    })
  })

  it('polishes with a saved prompt, and refuses without a model or text', async () => {
    const { core, sent } = load(claude('Thanks for the notes. I think we should ship on Friday.'))
    const result = await call((done) =>
      core.polish(JSON.stringify({ jobId: 'p1', text: 'thanks for the notes i think we should ship friday', promptId: 'concise', snapshot: JSON.parse(snapshot), keys: { cleanup: 'k' } }), done),
    )
    expect(result).toEqual({ ok: true, text: 'Thanks for the notes. I think we should ship on Friday.', unchanged: false, wordCount: 11, promptName: 'Make concise' })
    expect(userMessage(sent)).toContain('Say the same thing in fewer words')

    const empty = await call((done) => core.polish(JSON.stringify({ jobId: 'p2', text: '  ', snapshot: JSON.parse(snapshot), keys: { cleanup: 'k' } }), done))
    expect(empty).toEqual({ ok: false, message: 'There is no text here to polish', cancelled: false })
    const off = await call((done) =>
      core.polish(JSON.stringify({ jobId: 'p3', text: 'hi', snapshot: { ...JSON.parse(snapshot), cleanup: { enabled: false } }, keys: {} }), done),
    )
    expect(off).toMatchObject({ ok: false, message: expect.stringContaining('Polish needs a cleanup model') })
  })

  it('uses the voice samples for "My voice" until there is a profile', async () => {
    const { core, sent } = load(claude('hey, ship it friday'))
    const withSamples = { ...JSON.parse(snapshot), voice: { profile: '', applyToDictation: false, samples: [{ scope: 'voice', text: 'yo, lgtm, ship it' }] } }
    await call((done) => core.polish(JSON.stringify({ jobId: 'p4', text: 'Please ship it on Friday.', promptId: 'my-voice', snapshot: withSamples, keys: { cleanup: 'k' } }), done))
    expect(userMessage(sent)).toContain('<example>\nyo, lgtm, ship it')
    const none = await call((done) => core.polish(JSON.stringify({ jobId: 'p5', text: 'Please ship it.', promptId: 'my-voice', snapshot: JSON.parse(snapshot), keys: { cleanup: 'k' } }), done))
    expect(none).toMatchObject({ ok: false, message: expect.stringContaining('writing voice') })
  })

  it('answers a question about a shared picture or text', async () => {
    const { core, sent } = load(claude('It is a bar chart of sales.'))
    const answer = await call((done) =>
      core.ask(JSON.stringify({ jobId: 'a1', question: 'what is this?', image: { mediaType: 'image/jpeg', base64: 'AAAA' }, snapshot: JSON.parse(snapshot), keys: { cleanup: 'k' } }), done),
    )
    expect(answer).toEqual({ ok: true, text: 'It is a bar chart of sales.', wordCount: 7 })
    expect(sent[0]?.body).toContain('AAAA')
    const text = load(claude('Friday.'))
    expect(
      await call((done) => text.core.ask(JSON.stringify({ jobId: 'a2', question: 'when?', text: 'We ship Friday.', snapshot: JSON.parse(snapshot), keys: { cleanup: 'k' } }), done)),
    ).toMatchObject({ ok: true, text: 'Friday.' })
    expect(userMessage(text.sent)).toContain('<shared_text>\nWe ship Friday.')
  })
})
