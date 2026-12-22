import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLISH_PROMPTS, MY_VOICE_PROMPT_ID } from '@undertone/core/defaults'
import type { LanguageModel } from '@undertone/core/providers'
import type { PolishPrompt } from '@undertone/core/types'
import { cleanupSettings, defaultMobileSettings, parseSettings, polishPrompts } from '../src/lib/settings'
import { addSpokenRule, answerScreenQuestion, findPolishPrompt, polishProblem, polishStyle, polishText, runCommand, visiblePolishPrompts, type WritingStyle } from '../src/lib/writing'

const context = { app: 'Slack', bundleId: 'com.Slack', textBeforeCursor: null }
const noStyle: WritingStyle = { profile: '', preferences: [], samples: [] }

function model(answer: string) {
  const complete = vi.fn(async (_prompt: { system: string; user: string; image?: unknown }, _options?: unknown) => answer)
  return { complete, model: { label: 'fake', complete, chat: vi.fn() } as unknown as LanguageModel }
}

describe('polish prompts in settings', () => {
  it('starts with the desktop defaults, without shortcuts', () => {
    const prompts = defaultMobileSettings().polish.prompts
    expect(prompts.map((prompt) => prompt.id)).toEqual(DEFAULT_POLISH_PROMPTS.map((prompt) => prompt.id))
    expect(prompts.every((prompt) => prompt.shortcut.length === 0)).toBe(true)
  })

  it('repairs stored prompts and always keeps "My voice"', () => {
    const stored = [
      { id: 'a', name: 'A', instruction: 'x', shortcut: ['KeyA'] },
      { id: 'a', name: 'Duplicate', instruction: 'y' },
      { name: 'No id', instruction: 'z' },
      'junk',
      ...Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, name: `P${index}`, instruction: 'i' })),
    ]
    const prompts = polishPrompts(stored)
    expect(prompts).toHaveLength(9)
    expect(prompts[0]).toEqual({ id: 'a', name: 'A', instruction: 'x', shortcut: [] })
    expect(prompts.at(-1)).toMatchObject({ id: MY_VOICE_PROMPT_ID, builtin: 'voice' })
    expect(parseSettings(JSON.stringify({ polish: { prompts: [{ id: 'b', name: 'B', instruction: 'i', hidden: true }] } })).polish.prompts.map((prompt) => prompt.id)).toEqual([
      'b',
      MY_VOICE_PROMPT_ID,
    ])
  })

  it('folds the voice profile into dictation cleanup only when asked', () => {
    const settings = defaultMobileSettings()
    settings.voice.profile = 'Short sentences.'
    expect(cleanupSettings(settings).voiceProfile).toBeNull()
    settings.voice.applyToDictation = true
    expect(cleanupSettings(settings).voiceProfile).toBe('Short sentences.')
  })

  it('offers visible prompts and finds one by id or the first', () => {
    const prompts: PolishPrompt[] = [
      { id: 'hidden', name: 'Hidden', instruction: 'x', shortcut: [], hidden: true },
      { id: 'one', name: 'One', instruction: 'x', shortcut: [] },
      { id: 'blank', name: 'Blank', instruction: ' ', shortcut: [] },
    ]
    expect(visiblePolishPrompts(prompts).map((prompt) => prompt.id)).toEqual(['one'])
    expect(findPolishPrompt(prompts, null)?.id).toBe('one')
    expect(findPolishPrompt(prompts, 'hidden')?.id).toBe('hidden')
    expect(findPolishPrompt(prompts, 'missing')?.id).toBe('one')
    expect(findPolishPrompt([], null)).toBeNull()
  })
})

describe('polish', () => {
  const voice = DEFAULT_POLISH_PROMPTS.find((prompt) => prompt.id === MY_VOICE_PROMPT_ID)!
  const plain = DEFAULT_POLISH_PROMPTS[0]!

  it('says why it cannot run before asking the model', () => {
    const { model: fake } = model('x')
    expect(polishProblem({ text: 'hi', prompt: null, model: fake, style: noStyle })).toMatch(/Add a polish prompt/)
    expect(polishProblem({ text: 'hi', prompt: voice, model: fake, style: noStyle })).toMatch(/writing voice/)
    expect(polishProblem({ text: 'hi', prompt: plain, model: null, style: noStyle })).toMatch(/cleanup model/)
    expect(polishProblem({ text: '   ', prompt: plain, model: fake, style: noStyle })).toMatch(/no text/)
    expect(polishProblem({ text: 'word '.repeat(3001), prompt: plain, model: fake, style: noStyle })).toMatch(/too much/)
    expect(polishProblem({ text: 'hi', prompt: voice, model: fake, style: { ...noStyle, samples: [{ scope: 'voice', text: 'mine' }] } })).toBeNull()
  })

  it('uses the profile for "My voice", examples per prompt, and writing-mode rules', () => {
    const style: WritingStyle = {
      profile: 'Short, warm sentences.',
      preferences: [
        { id: '1', text: 'No emoji', scope: { mode: 'writing' } },
        { id: '2', text: 'Spell out numbers', scope: { mode: 'dictation' } },
      ],
      samples: [
        { scope: 'voice', text: 'voice sample' },
        { scope: 'polish', text: 'polish example' },
      ],
    }
    expect(polishStyle(voice, context, 'work', style)).toEqual({ examples: [], voiceProfile: 'Short, warm sentences.', preferences: ['No emoji'] })
    expect(polishStyle(voice, context, 'work', { ...style, profile: '' })).toMatchObject({ examples: ['voice sample'], voiceProfile: null })
    expect(polishStyle(plain, context, 'work', style)).toMatchObject({ examples: ['polish example'], voiceProfile: null })
  })

  it('returns the rewrite, trimmed', async () => {
    const { model: fake, complete } = model('  Better text.  ')
    expect(await polishText({ text: 'bad text', prompt: plain, model: fake, context, category: 'work', style: noStyle })).toBe('Better text.')
    expect(complete.mock.calls[0]?.[0].user).toContain('<text>\nbad text')
    const { model: silent } = model('   ')
    await expect(polishText({ text: 'x', prompt: plain, model: silent, context, category: 'work', style: noStyle })).rejects.toThrow('The model returned nothing')
  })
})

describe('command mode', () => {
  it('reads rules only when nothing is selected', async () => {
    const rule = '{"rule": "Sign off with Best", "scope": {"category": "email"}}'
    const nothing = await runCommand({ instruction: 'always sign off with best in emails', selection: '', model: model(rule).model, context, category: 'work', preferences: [], vocabulary: [] })
    expect(nothing).toEqual({ kind: 'rule', rule: { text: 'Sign off with Best', scope: { category: 'email' }, unread: [], message: 'Saved: sign off with Best · Email' } })
    const selected = await runCommand({ instruction: 'x', selection: 'Hello', model: model(rule).model, context, category: 'work', preferences: [], vocabulary: [] })
    expect(selected).toEqual({ kind: 'text', text: rule })
    await expect(runCommand({ instruction: 'x', selection: '', model: null, context, category: 'work', preferences: [], vocabulary: [] })).rejects.toThrow(/Command mode needs/)
  })

  it('adds a spoken rule once', () => {
    const once = addSpokenRule([], { text: ' No emoji ', scope: {} }, 'r1', 5)
    expect(once).toEqual([{ id: 'r1', text: 'No emoji', scope: {}, createdAt: 5 }])
    expect(addSpokenRule(once, { text: 'no EMOJI', scope: {} }, 'r2', 6)).toHaveLength(1)
    expect(addSpokenRule(once, { text: 'No emoji', scope: { category: 'work' } }, 'r3', 7)).toHaveLength(2)
  })
})

describe('screen questions', () => {
  it('sends the picture with the question', async () => {
    const { model: fake, complete } = model('A login form.')
    const image = { mediaType: 'image/png' as const, base64: 'iVBOR' }
    expect(await answerScreenQuestion({ question: 'what is this', image, model: fake, context })).toBe('A login form.')
    expect(complete.mock.calls[0]?.[0].image).toEqual(image)
    await expect(answerScreenQuestion({ question: ' ', image, model: fake, context })).rejects.toThrow('No question was heard')
  })
})

describe('the recording Live Activity', () => {
  it('shows while recording and processing, and ends after', async () => {
    const { activityPlan } = await import('../src/lib/activityPlan')
    expect(activityPlan('idle', 'starting')).toEqual({ action: 'none' })
    expect(activityPlan('starting', 'listening')).toEqual({ action: 'show', phase: 'recording' })
    expect(activityPlan('listening', 'listening')).toEqual({ action: 'none' })
    expect(activityPlan('listening', 'processing')).toEqual({ action: 'show', phase: 'processing' })
    expect(activityPlan('processing', 'done')).toEqual({ action: 'end' })
    expect(activityPlan('listening', 'idle')).toEqual({ action: 'end' })
    expect(activityPlan('error', 'idle')).toEqual({ action: 'none' })
  })
})
