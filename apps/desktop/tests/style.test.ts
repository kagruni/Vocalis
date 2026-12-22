import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIGRATIONS } from '@undertone/core/db'
import { StyleDetector } from '@undertone/core/style'
import { DEFAULT_POLISH_PROMPTS, MY_VOICE_PROMPT_ID, defaultSettings, mergeSettings } from '@undertone/core/defaults'
import type { LanguageModel } from '@undertone/core/providers'
import type { Prompt } from '@undertone/core/prompts'
import type { AppContext, DeepPartial, HistoryEntry, PolishPrompt, Settings, StyleId, WritingSample } from '@undertone/core/types'
import { DictationController, type PipelineResult } from '../src/main/dictation/controller'
import { STYLE_GRACE_MS, runPipeline } from '../src/main/dictation/pipeline'
import { MacHelper, parseConversation } from '../src/main/input/macHelper'
import { polishStyle, runPolish } from '../src/main/polish'
import { Database } from '../src/main/store/database'
import { SettingsStore } from '../src/main/store/settingsStore'
import { RULE_UNDO_MS, RuleUndo } from '../src/main/style/ruleUndo'

const AUDIO = { pcm: new Int16Array(1600), durationMs: 100, peakLevel: 0.3 }

function model(reply: (prompt: Prompt) => string): LanguageModel & { prompts: Prompt[] } {
  const prompts: Prompt[] = []
  return {
    label: 'stand-in',
    prompts,
    complete: async (prompt) => {
      prompts.push(prompt)
      return reply(prompt)
    },
    chat: async () => '',
  }
}

function pipeline(options: {
  heard: string
  reply: string
  settings?: DeepPartial<Settings>
  detectStyle?: (context: AppContext) => Promise<StyleId | null>
}) {
  const languageModel = model(() => options.reply)
  const run = (mode: 'dictation' | 'command', context: Partial<AppContext> = {}, selection = '') =>
    runPipeline(
      {
        audio: AUDIO,
        mode,
        selection,
        screen: null,
        context: { app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: null, ...context },
        signal: new AbortController().signal,
      },
      {
        settings: () => mergeSettings(defaultSettings('darwin'), options.settings),
        dictionary: () => [],
        snippets: () => [],
        transcribe: async () => ({ text: options.heard, language: 'en' }),
        languageModel: () => languageModel,
        detectStyle: options.detectStyle ? (context) => options.detectStyle!(context) : undefined,
      },
    )
  return { run, prompts: languageModel.prompts }
}

describe('command mode rules', () => {
  it('returns a rule instead of text when nothing is selected', async () => {
    const t = pipeline({
      heard: 'from now on never use exclamation marks in emails',
      reply: '{"rule": "Never use exclamation marks", "scope": {"category": "email"}}',
    })
    expect(await t.run('command')).toMatchObject({
      text: '',
      rule: { text: 'Never use exclamation marks', scope: { category: 'email' } },
    })
  })

  it('passes on the parts of a scope it could not read, for the confirmation', async () => {
    const t = pipeline({ heard: 'no emoji in chats', reply: '{"rule": "No emoji", "scope": {"category": "chat"}}' })
    expect((await t.run('command')).rule).toEqual({ text: 'No emoji', scope: {}, unread: ['chat'] })
    const clean = pipeline({ heard: 'no emoji', reply: '{"rule": "No emoji"}' })
    expect((await clean.run('command')).rule).toEqual({ text: 'No emoji', scope: {} })
  })

  it('inserts an answer that cannot be read as a rule, as before', async () => {
    const reply = '{"rule": "Never use exclamation marks", "scope":'
    const result = await pipeline({ heard: 'something', reply }).run('command')
    expect(result.rule).toBeUndefined()
    expect(result.text).toBe(reply)
  })

  it('never reads a rule out of a rewrite of selected text', async () => {
    const reply = '{"rule": "x"}'
    const result = await pipeline({ heard: 'turn this into JSON', reply }).run('command', {}, 'rule: x')
    expect(result).toMatchObject({ text: reply })
    expect(result.rule).toBeUndefined()
  })

  it('gives command mode the rules for writing, not dictation', async () => {
    const t = pipeline({
      heard: 'write a thank you note',
      reply: 'Thank you!',
      settings: {
        preferences: [
          { id: '1', text: 'For rewrites', scope: { mode: 'writing' } },
          { id: '2', text: 'For dictation', scope: { mode: 'dictation' } },
          { id: '3', text: 'In Slack', scope: { app: 'Slack' } },
        ],
      },
    })
    await t.run('command')
    expect(t.prompts[0]?.user).toContain('<preferences>\n- For rewrites\n</preferences>')
    await t.run('dictation')
    expect(t.prompts[1]?.user).toContain('<preferences>\n- For dictation\n</preferences>')
  })
})

describe('controller with a saved rule', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('saves the rule, confirms it on the pill and types nothing', async () => {
    const delivered: string[] = []
    const history: Omit<HistoryEntry, 'id'>[] = []
    const saved: unknown[] = []
    const result: PipelineResult = {
      rawText: 'never use exclamation marks in email',
      text: '',
      language: 'en',
      warning: null,
      rule: { text: 'Never use exclamation marks', scope: { category: 'email' } },
    }
    const controller = new DictationController({
      recorder: { start: async () => {}, stop: async () => ({ ...AUDIO, durationMs: 2000 }), cancel: () => {} },
      captureContext: async () => ({ app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: null }),
      captureSelection: async () => '',
      captureScreen: async () => null,
      present: () => {},
      process: async () => result,
      deliver: async (text) => {
        delivered.push(text)
        return 'pasted'
      },
      record: (entry) => history.push(entry),
      saveRule: (rule) => {
        saved.push(rule)
        return 'Saved: never use exclamation marks · Email'
      },
      pasteLast: () => {},
      play: () => {},
      onState: () => {},
      options: () => ({ doubleTapHandsFree: true, pasteLastLabel: '⌃⌘V' }),
    })
    controller.start('command')
    await vi.advanceTimersByTimeAsync(0)
    controller.stop()
    await vi.advanceTimersByTimeAsync(0)

    expect(saved).toEqual([result.rule])
    expect(delivered).toEqual([])
    expect(history[0]).toMatchObject({ mode: 'command', text: 'Never use exclamation marks', status: 'shown' })
    expect(controller.getState()).toMatchObject({ phase: 'idle', message: 'Saved: never use exclamation marks · Email' })
    // Left up long enough to reach Undo.
    await vi.advanceTimersByTimeAsync(5000)
    expect(controller.getState().message).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(controller.getState().message).toBeNull()
  })
})

describe('RuleUndo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers the latest rule for 30 seconds', () => {
    const removed: string[] = []
    const changes: unknown[] = []
    const undo = new RuleUndo({ remove: (id) => removed.push(id), onChange: (recent) => changes.push(recent) })
    undo.offer('a', 'Saved: a')
    undo.offer('b', 'Saved: b')
    expect(undo.current()).toMatchObject({ preferenceId: 'b', message: 'Saved: b' })
    vi.advanceTimersByTime(RULE_UNDO_MS - 1)
    expect(undo.undo()).toBe(true)
    expect(removed).toEqual(['b'])
    expect(undo.current()).toBeNull()
    expect(undo.undo()).toBe(false)

    undo.offer('c', 'Saved: c')
    vi.advanceTimersByTime(RULE_UNDO_MS)
    expect(undo.current()).toBeNull()
    expect(undo.undo()).toBe(false)
    expect(removed).toEqual(['b'])
    expect(changes.at(-1)).toBeNull()
  })
})

describe('style detection in the pipeline', () => {
  it('uses the detected style for this dictation and reports it for the history', async () => {
    const seen: AppContext[] = []
    const t = pipeline({
      heard: 'lol see you at eight',
      reply: 'lol see you at 8',
      detectStyle: async (context) => {
        seen.push(context)
        return 'veryCasual'
      },
    })
    const result = await t.run('dictation', { app: 'Messages', bundleId: 'com.apple.MobileSMS' })
    expect(seen[0]?.app).toBe('Messages')
    expect(t.prompts[0]?.user).toContain('Style: Very casual:')
    expect(result.detectedStyle).toBe('veryCasual')
  })

  it('waits only briefly for a slow detection, and caches its late answer for the next dictation', async () => {
    let answer: (style: string) => void = () => {}
    let calls = 0
    const slowModel: LanguageModel = {
      label: 'slow stand-in',
      complete: () => {
        calls++
        return new Promise<string>((resolve) => {
          answer = resolve
        })
      },
      chat: async () => '',
    }
    const detector = new StyleDetector()
    const chat = { app: 'Messages', title: 'Sam', messages: ['lol ok', 'see u at 8'] }
    const t = pipeline({
      heard: 'see you at eight',
      reply: 'see you at 8',
      detectStyle: () => detector.detect(chat, slowModel),
    })
    const started = Date.now()
    const first = await t.run('dictation', { app: 'Messages', bundleId: 'com.apple.MobileSMS' })
    const waited = Date.now() - started
    expect(waited).toBeGreaterThanOrEqual(STYLE_GRACE_MS - 20)
    expect(waited).toBeLessThan(STYLE_GRACE_MS + 2_000)
    expect(first.detectedStyle).toBeUndefined()
    // The usual style for personal messages.
    expect(t.prompts[0]?.user).toContain('Style: Casual:')

    answer('veryCasual')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const second = await t.run('dictation', { app: 'Messages', bundleId: 'com.apple.MobileSMS' })
    expect(second.detectedStyle).toBe('veryCasual')
    expect(calls).toBe(1)
  })

  it('carries on with the usual style when detection fails', async () => {
    const t = pipeline({
      heard: 'see you at eight',
      reply: 'See you at 8.',
      detectStyle: async () => {
        throw new Error('helper gone')
      },
    })
    const result = await t.run('dictation')
    expect(t.prompts[0]?.user).toContain('Style: Formal:')
    expect(result.detectedStyle).toBeUndefined()
  })

  it('folds the voice profile into cleanup only when switched on', async () => {
    const off = pipeline({ heard: 'hi', reply: 'Hi', settings: { voice: { profile: 'Brief.', applyToDictation: false } } })
    await off.run('dictation')
    expect(off.prompts[0]?.user).not.toContain('<voice_profile>')
    const on = pipeline({ heard: 'hi', reply: 'Hi', settings: { voice: { profile: 'Brief.', applyToDictation: true } } })
    await on.run('dictation')
    expect(on.prompts[0]?.user).toContain('<voice_profile>\nBrief.\n</voice_profile>')
    expect(on.prompts[0]?.user).toContain('Editing: Heavy:')
    expect(on.prompts).toHaveLength(1)
  })
})

/** A stand-in for the Swift helper's `conversation` command. */
const FAKE_HELPER = `#!/usr/bin/env node
const readline = require('node:readline')
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
say({ event: 'ready' })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line)
  if (request.cmd !== 'conversation') return say({ id: request.id, result: null })
  if (process.env.FAKE_MODE === 'none') return say({ id: request.id, result: null })
  const messages = Array.from({ length: 20 }, (_, index) => 'sent ' + index)
  messages.push(42, '   ')
  say({ id: request.id, result: { app: 'WhatsApp', bundleId: 'net.whatsapp.WhatsApp', title: 'Sam', messages, limit: request.limit } })
})
process.stdin.on('end', () => process.exit(0))
`

describe('MacHelper conversation', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vocalis-helper-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const install = (): string => {
    const path = join(dir, 'fake-helper')
    writeFileSync(path, FAKE_HELPER)
    chmodSync(path, 0o755)
    return path
  }

  it('asks for the recent sent messages and keeps only usable ones', async () => {
    const helper = new MacHelper(install(), () => {})
    expect(helper.start()).toBe(true)
    try {
      const conversation = await helper.conversation(5, 3000)
      expect(conversation).toEqual({ app: 'WhatsApp', title: 'Sam', messages: ['sent 15', 'sent 16', 'sent 17', 'sent 18', 'sent 19'] })
    } finally {
      helper.stop()
    }
  })

  it('is null when no helper is running', async () => {
    expect(await new MacHelper(join(dir, 'missing'), () => {}).conversation()).toBeNull()
  })

  it('checks what comes back from the other process', () => {
    expect(parseConversation(null)).toBeNull()
    expect(parseConversation({ app: 'Messages' })).toBeNull()
    expect(parseConversation({ app: 'Messages', messages: [] })).toBeNull()
    expect(parseConversation({ app: 'Messages', messages: [' ok ', 3] })).toEqual({ app: 'Messages', title: '', messages: ['ok'] })
    const long = parseConversation({ app: 'Messages', title: 'x', messages: ['a'.repeat(900)] })
    expect(long?.messages[0]).toHaveLength(500)
  })
})

describe('writing samples in the database', () => {
  it('adds, lists and deletes samples and records a detected style', () => {
    const db = new Database(':memory:')
    try {
      const first = db.addSample({ scope: 'voice', text: '  Hello there, this is how I write.  ' }, 1)
      db.addSample({ scope: 'polish', text: 'An example.' }, 2)
      expect(first).toMatchObject({ scope: 'voice', text: 'Hello there, this is how I write.', wordCount: 7, createdAt: 1 })
      expect(db.listSamples().map((sample) => sample.scope)).toEqual(['voice', 'polish'])
      db.deleteSamplesForScope('polish')
      db.deleteSample(first.id)
      expect(db.listSamples()).toEqual([])

      const entry: Omit<HistoryEntry, 'id'> = {
        createdAt: 1,
        mode: 'dictation',
        rawText: 'lol ok',
        text: 'lol ok',
        app: 'Messages',
        bundleId: 'com.apple.MobileSMS',
        durationMs: 1000,
        wordCount: 2,
        language: 'en',
        status: 'pasted',
        warning: null,
        detectedStyle: 'veryCasual',
      }
      db.addHistory(entry)
      db.addHistory({ ...entry, createdAt: 2, detectedStyle: null })
      const [plain, detected] = db.listHistory()
      expect(detected?.detectedStyle).toBe('veryCasual')
      expect(plain).not.toHaveProperty('detectedStyle')

      // Which transcription produced it (phase 4) is kept too; older entries have none.
      db.addHistory({ ...entry, createdAt: 3, transcribedBy: 'stream' })
      expect(db.listHistory()[0]?.transcribedBy).toBe('stream')
      expect(plain).not.toHaveProperty('transcribedBy')
    } finally {
      db.close()
    }
  })

  it('upgrades a database from before writing samples', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vocalis-db-'))
    try {
      const path = join(dir, 'old.sqlite')
      const old = new DatabaseSync(path)
      // One transaction: a disk that syncs slowly would otherwise make this take seconds.
      old.exec('BEGIN')
      for (const step of MIGRATIONS.slice(0, 4)) old.exec(step)
      old.exec(
        `INSERT INTO history (id, created_at, mode, raw_text, text, duration_ms, word_count, status) VALUES ('h', 1, 'dictation', 'a', 'a', 1, 1, 'pasted')`,
      )
      old.exec('COMMIT')
      old.exec('PRAGMA user_version = 4')
      old.close()
      const db = new Database(path)
      expect(db.listHistory()[0]).toMatchObject({ id: 'h', text: 'a' })
      expect(db.addSample({ scope: 'voice', text: 'works' }).wordCount).toBe(1)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('settings migration for style', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vocalis-settings-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('turns old preference scopes into objects and adds the "My voice" prompt', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({
        preferences: [
          { id: '1', text: 'No exclamation marks', scope: 'all' },
          { id: '2', text: 'Sign off with Best', scope: 'email' },
        ],
        polish: { prompts: [{ id: 'mine', name: 'Mine', instruction: 'Shorter', shortcut: [] }] },
      }),
    )
    const store = new SettingsStore(path, 'darwin')
    expect(store.get().preferences).toEqual([
      { id: '1', text: 'No exclamation marks', scope: {} },
      { id: '2', text: 'Sign off with Best', scope: { category: 'email' } },
    ])
    expect(store.get().polish.prompts.map((prompt) => prompt.id)).toEqual(['mine', MY_VOICE_PROMPT_ID])
    expect(store.get().editingStrength).toBe('medium')
    expect(store.get().styleDetection).toBe(false)
    // Written back, so it happens once.
    expect(JSON.parse(readFileSync(path, 'utf8')).preferences[1].scope).toEqual({ category: 'email' })
  })

  it('keeps a hidden "My voice" prompt hidden', () => {
    const path = join(dir, 'settings.json')
    const prompts = DEFAULT_POLISH_PROMPTS.map((prompt) => (prompt.builtin ? { ...prompt, hidden: true } : prompt))
    writeFileSync(path, JSON.stringify({ polish: { prompts } }))
    const voice = new SettingsStore(path, 'darwin').get().polish.prompts.filter((prompt) => prompt.builtin === 'voice')
    expect(voice).toEqual([expect.objectContaining({ hidden: true })])
  })
})

describe('polish with the user\'s writing', () => {
  const sample = (scope: string, text: string): WritingSample => ({ id: text, scope, text, wordCount: 1, createdAt: 0 })
  const voicePrompt = DEFAULT_POLISH_PROMPTS.find((prompt) => prompt.builtin === 'voice')!
  const context: AppContext = { app: 'Slack', bundleId: 'com.tinyspeck.slackmacgap', textBeforeCursor: null }

  it('gives a prompt its own examples and the rules for writing', () => {
    const style = polishStyle(DEFAULT_POLISH_PROMPTS[0]!, context, {
      profile: 'Brief.',
      preferences: [
        { id: '1', text: 'Work rule', scope: { category: 'work' } },
        { id: '2', text: 'Dictation rule', scope: { mode: 'dictation' } },
      ],
      samples: [sample('polish', 'polish example'), sample('voice', 'voice sample'), sample('concise', 'other')],
    })
    expect(style).toEqual({ examples: ['polish example'], voiceProfile: null, preferences: ['Work rule'] })
  })

  it('gives "My voice" the profile, or the raw samples when there is none', () => {
    const samples = [sample('voice', 'voice sample'), sample(MY_VOICE_PROMPT_ID, 'voice example')]
    expect(polishStyle(voicePrompt, context, { profile: 'Brief.', preferences: [], samples })).toMatchObject({
      examples: ['voice example'],
      voiceProfile: 'Brief.',
    })
    expect(polishStyle(voicePrompt, context, { profile: ' ', preferences: [], samples })).toMatchObject({
      examples: ['voice sample', 'voice example'],
      voiceProfile: null,
    })
  })

  it('runs the first visible prompt on the Polish shortcut', async () => {
    const prompts: PolishPrompt[] = [{ ...DEFAULT_POLISH_PROMPTS[0]!, hidden: true }, DEFAULT_POLISH_PROMPTS[1]!]
    const seen: Prompt[] = []
    const controller = new DictationController({
      recorder: { start: async () => {}, stop: async () => AUDIO, cancel: () => {} },
      captureContext: async () => context,
      captureSelection: async () => '',
      captureScreen: async () => null,
      present: () => {},
      process: async () => ({ rawText: '', text: '', language: null, warning: null }),
      deliver: async () => 'pasted',
      record: () => {},
      saveRule: () => '',
      pasteLast: () => {},
      play: () => {},
      onState: () => {},
      options: () => ({ doubleTapHandsFree: true, pasteLastLabel: '⌃⌘V' }),
    })
    const deps = {
      controller,
      paster: { copySelection: async () => 'some text here', selectAll: async () => false, paste: async () => 'pasted' as const },
      languageModel: () => model((prompt) => (seen.push(prompt), 'Some text.')),
      captureContext: async () => context,
      prompts: () => prompts,
      record: () => {},
      keyLabels: () => ({ pasteLast: '⌃⌘V', undo: '⌘Z' }),
    }
    await runPolish(null, deps)
    expect(seen[0]?.user).toContain(DEFAULT_POLISH_PROMPTS[1]!.instruction)

    await runPolish(MY_VOICE_PROMPT_ID, { ...deps, prompts: () => [voicePrompt], style: () => ({ profile: '', preferences: [], samples: [] }) })
    expect(controller.getState().message).toBe('Add samples of your writing on the Style page first')
  })
})
