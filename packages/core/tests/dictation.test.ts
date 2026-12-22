import { describe, expect, it } from 'vitest'
import { cleanUpTranscript, glossary, heardOutsideLanguages, languageName, likeliestHearing, type CleanupInput } from '../src/dictation'
import type { LanguageModel } from '../src/providers'
import type { Prompt } from '../src/prompts'

function fakeModel(reply: (prompt: Prompt) => string | Promise<string>): LanguageModel & { prompts: Prompt[] } {
  const prompts: Prompt[] = []
  return {
    label: 'fake',
    prompts,
    async complete(prompt) {
      prompts.push(prompt)
      return reply(prompt)
    },
    async chat() {
      return ''
    },
  }
}

const base = (overrides: Partial<CleanupInput> = {}): CleanupInput => ({
  rawText: 'um so lets meet at noon',
  model: null,
  context: { app: null, bundleId: null, textBeforeCursor: null },
  category: 'other',
  settings: {
    styles: { personal: 'veryCasual', work: 'casual', email: 'formal', other: 'formal' },
    language: 'auto',
    preferences: [
      { id: '1', text: 'Never use exclamation marks', scope: {} },
      { id: '2', text: 'Sign off with Cheers', scope: { category: 'email' } },
    ],
    translateTo: null,
    trailingSpace: false,
  },
  dictionary: [{ id: 'd', phrase: 'under tone', replaceWith: 'Vocalis', createdAt: 0 }],
  snippets: [{ id: 's', trigger: 'my email', expansion: 'sam@example.com', createdAt: 0 }],
  ...overrides,
})

describe('cleanUpTranscript', () => {
  it('tidies the transcript itself when there is no model', async () => {
    const result = await cleanUpTranscript(base({ rawText: 'try under tone   today' }))
    expect(result).toEqual({ text: 'Try Vocalis today', warning: null })
  })

  it("sends the category's style, its scoped preferences and the glossary to the model", async () => {
    const model = fakeModel(() => 'Let’s meet at noon.')
    const result = await cleanUpTranscript(
      base({ model, category: 'personal', extraVocabulary: ['Sam Rivera'], settings: { ...base().settings, translateTo: 'de' } }),
    )
    expect(result.text).toBe('Let’s meet at noon.')
    const user = model.prompts[0]?.user ?? ''
    expect(user).toContain('Very casual')
    expect(user).toContain('Never use exclamation marks')
    expect(user).not.toContain('Sign off with Cheers')
    expect(user).toContain('Glossary: Vocalis, Sam Rivera')
    expect(user).toContain('Output language: German')
  })

  it('asks the model to avoid a final full stop and removes one from the result', async () => {
    const model = fakeModel(() => 'Let’s meet at noon.')
    const result = await cleanUpTranscript(
      base({ model, settings: { ...base().settings, addFinalPeriod: false } }),
    )
    expect(result.text).toBe('Let’s meet at noon')
    expect(model.prompts[0]?.user).toContain('Final punctuation: do not add a final full stop')
  })

  it('falls back to the raw transcript with a warning when the model fails', async () => {
    const model = fakeModel(() => {
      throw new Error('boom')
    })
    const result = await cleanUpTranscript(base({ model }))
    expect(result.text).toBe('Um so lets meet at noon')
    expect(result.warning).toMatch(/Cleanup failed.*boom/)
  })

  it('refuses a reply that is far longer than what was said', async () => {
    const model = fakeModel(() => 'x'.repeat(1000))
    const result = await cleanUpTranscript(base({ model }))
    expect(result.warning).toMatch(/unexpected/)
  })

  it('lets cancellation through instead of falling back', async () => {
    const controller = new AbortController()
    const model = fakeModel(() => {
      controller.abort()
      throw new Error('aborted')
    })
    await expect(cleanUpTranscript(base({ model, signal: controller.signal }))).rejects.toThrow('aborted')
  })

  it('expands snippets after cleanup and adds a trailing space when asked', async () => {
    const result = await cleanUpTranscript(
      base({ rawText: 'my email', settings: { ...base().settings, trailingSpace: true } }),
    )
    expect(result.text).toBe('sam@example.com ')
  })
})

describe('glossary and languageName', () => {
  it('merges dictionary terms with extras, without duplicates', () => {
    expect(glossary(base().dictionary, ['Vocalis', ' Sam ', ''])).toEqual(['Vocalis', 'Sam'])
  })

  it('names known languages only', () => {
    expect(languageName('fr')).toBe('French')
    expect(languageName('xx')).toBeNull()
    expect(languageName(null)).toBeNull()
  })
})

describe('heardOutsideLanguages', () => {
  const spoken = ['en', 'de', 'ru', 'uk', 'cs']

  it('catches a language that was not picked, by name, by code or by its letters', () => {
    expect(heardOutsideLanguages({ text: 'whatever', language: 'korean' }, spoken)).toBe(true)
    expect(heardOutsideLanguages({ text: 'ik heb het', language: 'nl' }, spoken)).toBe(true)
    expect(heardOutsideLanguages({ text: '너가 그러게', language: null }, spoken)).toBe(true)
    expect(heardOutsideLanguages({ text: 'x', language: 'haitian creole' }, spoken)).toBe(true)
  })

  it('accepts the picked languages, Latin names in any of them, and an unknown language', () => {
    expect(heardOutsideLanguages({ text: 'Ich gehe nach Hause', language: 'german' }, spoken)).toBe(false)
    expect(heardOutsideLanguages({ text: 'Запусти Tailscale и Leadboom', language: null }, spoken)).toBe(false)
    expect(heardOutsideLanguages({ text: 'hello', language: null }, spoken)).toBe(false)
    expect(heardOutsideLanguages({ text: 'こんにちは', language: null }, ['en', 'ja'])).toBe(false)
  })

  it('catches an outside language even when only one language was picked', () => {
    expect(heardOutsideLanguages({ text: '너가', language: 'ko' }, ['en'])).toBe(true)
    expect(heardOutsideLanguages({ text: 'أنا بدي أقرأ documente für mich ordentlich ausfüllen', language: 'ar' }, ['de'])).toBe(true)
  })

  it('catches a disallowed script in a mixed transcript when the service omits its language', () => {
    expect(heardOutsideLanguages({ text: 'أنا بدي أقرأ documente für mich ordentlich ausfüllen', language: null }, ['de', 'ru', 'en'])).toBe(true)
  })
})

describe('likeliestHearing', () => {
  it('keeps the hearing the model was surest of', () => {
    const best = likeliestHearing([
      { code: 'en', heard: { text: 'a', language: 'en', confidence: -0.9 } },
      { code: 'de', heard: { text: 'b', language: 'de', confidence: -0.2 } },
    ])
    expect(best?.code).toBe('de')
  })

  it('falls back to the first language with text when the model does not say how sure it is', () => {
    const best = likeliestHearing([
      { code: 'en', heard: { text: ' ', language: 'en' } },
      { code: 'de', heard: { text: 'b', language: 'de' } },
      { code: 'ru', heard: { text: 'c', language: 'ru' } },
    ])
    expect(best?.code).toBe('de')
  })
})
