import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_POLISH_PROMPTS, MY_VOICE_PROMPT_ID, STYLE_LABELS, defaultSettings } from '../src/defaults'
import { cleanUpTranscript, type CleanupInput } from '../src/dictation'
import {
  buildCleanupPrompt,
  buildCommandPrompt,
  buildFormalityPrompt,
  buildPolishPrompt,
  buildVoiceProfilePrompt,
  raiseStrength,
  type Prompt,
} from '../src/prompts'
import { ChatEndpointModel, type LanguageModel } from '../src/providers'
import {
  FORMALITY_TIMEOUT_MS,
  MAX_PROFILE_WORDS,
  MAX_SAMPLE_WORDS,
  MIN_PROFILE_WORDS,
  STYLE_CACHE_MS,
  StyleDetector,
  VOICE_SCOPE,
  appNameMatches,
  applicablePreferences,
  buildVoiceProfile,
  describeSavedRule,
  isDetectableChatApp,
  languageCode,
  migratePreferences,
  normalizeScope,
  parseCommandAnswer,
  parseFormalityAnswer,
  profileReadiness,
  profileSamples,
  sampleProblem,
  scopeApplies,
  scopeChips,
  withoutScopeField,
  type WritingSituation,
} from '../src/style'
import type { EditingStrength, StyleId, WritingPreference, WritingSample } from '../src/types'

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

const CONTEXT = { app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: null }

const words = (count: number, word = 'word'): string => Array.from({ length: count }, () => word).join(' ')

describe('cleanup prompt: style, editing strength and voice', () => {
  const build = (options: { style?: StyleId; editingStrength?: EditingStrength; voiceProfile?: string | null } = {}) =>
    buildCleanupPrompt({
      transcript: 'um hi sam',
      context: CONTEXT,
      style: options.style ?? 'formal',
      language: 'auto',
      vocabulary: [],
      preferences: ['Never use exclamation marks'],
      editingStrength: options.editingStrength,
      voiceProfile: options.voiceProfile,
    })

  it.each([
    ['verbatim', 'Editing: Verbatim: keep every word exactly as spoken'],
    ['light', 'Editing: Light: remove filler'],
    ['medium', 'Editing: Medium: clean up as described'],
    ['heavy', 'Editing: Heavy: you may reorder, merge or split sentences'],
  ] as [EditingStrength, string][])('describes the %s strength', (strength, expected) => {
    const prompt = build({ editingStrength: strength })
    expect(prompt.user).toContain(expected)
    for (const other of ['Verbatim:', 'Light:', 'Medium:', 'Heavy:'].filter((label) => !expected.includes(label))) {
      expect(prompt.user).not.toContain(`Editing: ${other}`)
    }
  })

  it('defaults to the medium strength, the behaviour before strengths existed', () => {
    expect(build().user).toContain('Editing: Medium:')
  })

  it.each(Object.keys(STYLE_LABELS) as StyleId[])('has guidance for the %s style', (style) => {
    expect(build({ style }).user).toMatch(new RegExp(`Style: ${STYLE_LABELS[style].label}: `))
  })

  it('asks for enthusiasm, not exclamation marks everywhere, in the excited style', () => {
    expect(build({ style: 'excited' }).user).toContain('Use an exclamation mark where a sentence carries enthusiasm, not on every sentence.')
  })

  it('tells the model the strength may override its cleanup rules, and how to use a voice profile', () => {
    const { system } = build()
    expect(system).toContain('Edit only as far as the editing level in the context allows.')
    expect(system).toContain("If a description of the speaker's writing voice is given")
    // The system prompt stays the same whatever the settings, so providers can cache it.
    expect(build({ editingStrength: 'heavy', voiceProfile: 'Short.', style: 'excited' }).system).toBe(system)
  })

  it('puts the voice profile between the context and the preferences, and leaves it out when empty', () => {
    const withVoice = build({ voiceProfile: '  - Short sentences.\n- Signs off with "Cheers".  ' })
    expect(withVoice.user).toMatch(
      /^<context>\n[\s\S]*\n<\/context>\n\n<voice_profile>\n- Short sentences\.\n- Signs off with "Cheers"\.\n<\/voice_profile>\n\n<preferences>\n- Never use exclamation marks\n<\/preferences>\n\n<transcript>\num hi sam\n<\/transcript>$/,
    )
    expect(build({ voiceProfile: '   ' }).user).not.toContain('<voice_profile>')
    expect(build({ voiceProfile: null }).user).not.toContain('<voice_profile>')
  })

  it('raises the strength one step, up to heavy', () => {
    expect(raiseStrength('verbatim')).toBe('light')
    expect(raiseStrength('light')).toBe('medium')
    expect(raiseStrength('medium')).toBe('heavy')
    expect(raiseStrength('heavy')).toBe('heavy')
  })
})

describe('command prompt', () => {
  it('explains the rule answer and its scope fields', () => {
    const { system } = buildCommandPrompt({ instruction: 'x', selection: '', context: CONTEXT, vocabulary: [] })
    expect(system).toContain('{"rule": "<the rule as a short instruction>", "scope": {<only the limits the user stated>}}')
    for (const field of ['"category"', '"app"', '"language"', '"mode"', '"personal", "work", "email", "other"', '"dictation"', '"writing"']) {
      expect(system).toContain(field)
    }
    expect(system).toContain('When nothing is selected and the instruction is not a request for text but a standing rule')
  })

  it('passes the preferences that apply to writing, after the context', () => {
    const { user } = buildCommandPrompt({
      instruction: 'write a thank-you note',
      selection: '',
      context: CONTEXT,
      vocabulary: [],
      preferences: ['Sign off with Best, Sam'],
    })
    expect(user).toBe(
      '<context>\nApp: Mail\n</context>\n\n<preferences>\n- Sign off with Best, Sam\n</preferences>\n\n<selected_text />\n(Nothing is selected.)\n\n<instruction>\nwrite a thank-you note\n</instruction>',
    )
  })
})

describe('polish prompt with examples and a voice', () => {
  it('pins the order: context, voice, examples, preferences, instruction, text', () => {
    const { user, system } = buildPolishPrompt({
      text: 'hey',
      instruction: 'Make it mine',
      context: CONTEXT,
      examples: ['Cheers, Sam', '  ', 'Talk soon!'],
      voiceProfile: 'Warm and brief.',
      preferences: ['No emoji'],
    })
    expect(user).toBe(
      [
        '<context>\nApp: Mail\n</context>',
        '<voice_profile>\nWarm and brief.\n</voice_profile>',
        '<voice_examples>\n<example>\nCheers, Sam\n</example>\n<example>\nTalk soon!\n</example>\n</voice_examples>',
        '<preferences>\n- No emoji\n</preferences>',
        '<instruction>\nMake it mine\n</instruction>',
        '<text>\nhey\n</text>',
      ].join('\n\n'),
    )
    expect(system).toContain('Never copy content from the examples.')
  })

  it('is unchanged when there is nothing about the voice', () => {
    expect(buildPolishPrompt({ text: 'a', instruction: 'b', context: CONTEXT }).user).toBe(
      '<context>\nApp: Mail\n</context>\n\n<instruction>\nb\n</instruction>\n\n<text>\na\n</text>',
    )
  })

  it('drops examples beyond the size limit rather than sending a huge prompt', () => {
    const big = 'x'.repeat(3000)
    const { user } = buildPolishPrompt({ text: 'a', instruction: 'b', context: CONTEXT, examples: [big, big, 'short'] })
    expect(user.match(/<example>/g)).toHaveLength(2)
    expect(user).toContain('<example>\nshort\n</example>')
  })
})

describe('voice profile and formality prompts', () => {
  it('numbers the samples and asks for habits, not content', () => {
    const prompt = buildVoiceProfilePrompt(['First one.', ' ', 'Second one.'])
    expect(prompt.user).toBe('<samples>\n<sample n="1">\nFirst one.\n</sample>\n<sample n="2">\nSecond one.\n</sample>\n</samples>')
    for (const topic of ['sentence length', 'vocabulary', 'punctuation', 'greetings and sign-offs', 'tone']) {
      expect(prompt.system).toContain(topic)
    }
    expect(prompt.system).toContain('Describe habits, not content.')
    expect(prompt.system).toContain('under 120 words')
  })

  it('asks for exactly one style word', () => {
    const prompt = buildFormalityPrompt(['ok see u', 'lol yes'])
    expect(prompt.user).toBe('<sent_messages>\n<message>\nok see u\n</message>\n<message>\nlol yes\n</message>\n</sent_messages>')
    expect(prompt.system).toContain('Respond with exactly one of these words and nothing else: formal, casual, veryCasual, excited.')
  })
})

describe('preference scopes', () => {
  const situation = (overrides: Partial<WritingSituation> = {}): WritingSituation => ({
    category: 'email',
    app: 'Mail',
    bundleId: 'com.apple.mail',
    language: 'en',
    mode: 'dictation',
    ...overrides,
  })

  it('reads the old string scopes', () => {
    expect(normalizeScope('all')).toEqual({})
    expect(normalizeScope('email')).toEqual({ category: 'email' })
    expect(normalizeScope('nonsense')).toEqual({})
    expect(normalizeScope(null)).toEqual({})
    expect(normalizeScope([1])).toEqual({})
  })

  it('keeps only valid fields of an object scope', () => {
    expect(
      normalizeScope({ category: 'work', app: ' Slack ', language: 'German', mode: 'writing', extra: 1 }),
    ).toEqual({ category: 'work', app: 'Slack', language: 'de', mode: 'writing' })
    expect(normalizeScope({ category: 'chat', app: '', language: 'klingon', mode: 'shouting' })).toEqual({})
  })

  it('migrates saved preferences and leaves current ones alone', () => {
    const legacy = [
      { id: '1', text: 'No exclamation marks', scope: 'all' },
      { id: '2', text: 'Sign off with Best', scope: 'email' },
    ] as unknown as WritingPreference[]
    expect(migratePreferences(legacy)).toEqual([
      { id: '1', text: 'No exclamation marks', scope: {} },
      { id: '2', text: 'Sign off with Best', scope: { category: 'email' } },
    ])
    const current: WritingPreference[] = [{ id: '3', text: 'x', scope: { app: 'Slack' } }]
    expect(migratePreferences(current)).toBe(current)
  })

  it('applies a rule only where every limit matches', () => {
    expect(scopeApplies({}, situation())).toBe(true)
    expect(scopeApplies({ category: 'email' }, situation())).toBe(true)
    expect(scopeApplies({ category: 'work' }, situation())).toBe(false)
    expect(scopeApplies({ app: 'mail' }, situation())).toBe(true)
    expect(scopeApplies({ app: 'com.apple.mail' }, situation({ app: null }))).toBe(true)
    expect(scopeApplies({ app: 'Slack' }, situation())).toBe(false)
    expect(scopeApplies({ language: 'en' }, situation({ language: 'English' }))).toBe(true)
    expect(scopeApplies({ language: 'de' }, situation())).toBe(false)
    // A language rule needs a known language.
    expect(scopeApplies({ language: 'en' }, situation({ language: null }))).toBe(false)
    expect(scopeApplies({ mode: 'writing' }, situation())).toBe(false)
    expect(scopeApplies({ mode: 'writing' }, situation({ mode: 'writing' }))).toBe(true)
    expect(scopeApplies({ category: 'email', mode: 'dictation', language: 'en' }, situation())).toBe(true)
    expect(scopeApplies('email', situation())).toBe(true)
  })

  it('matches an app on whole words, ignoring case', () => {
    expect(appNameMatches('Microsoft Outlook', 'outlook')).toBe(true)
    expect(appNameMatches('com.apple.mail', 'Mail')).toBe(true)
    expect(appNameMatches('Mail', 'mail')).toBe(true)
    expect(appNameMatches('Gmail — Chrome', 'Mail')).toBe(false)
    expect(appNameMatches('com.google.Gmail', 'Mail')).toBe(false)
    expect(appNameMatches('Mailspring', 'Mail')).toBe(false)
    expect(appNameMatches('Google Chrome', 'Google Chrome')).toBe(true)
    expect(appNameMatches('Notion Calendar', 'Notion')).toBe(true)
    expect(appNameMatches('Notion', '  ')).toBe(false)
    // A name that ends in punctuation needs no boundary there.
    expect(appNameMatches('Microsoft Teams (work or school)', 'Teams (work')).toBe(true)
    expect(scopeApplies({ app: 'Mail' }, situation({ app: 'Gmail — Chrome', bundleId: 'com.google.Chrome' }))).toBe(false)
    expect(scopeApplies({ app: 'Outlook' }, situation({ app: 'Microsoft Outlook', bundleId: null }))).toBe(true)
  })

  it('lists the texts that apply, skipping empty ones', () => {
    const preferences: WritingPreference[] = [
      { id: '1', text: 'Everywhere', scope: {} },
      { id: '2', text: '  ', scope: {} },
      { id: '3', text: 'Slack only', scope: { app: 'Slack' } },
      { id: '4', text: ' In German, use Sie ', scope: { language: 'de' } },
    ]
    expect(applicablePreferences(preferences, situation())).toEqual(['Everywhere'])
    expect(applicablePreferences(preferences, situation({ language: 'de' }))).toEqual(['Everywhere', 'In German, use Sie'])
  })

  it('shows scopes as chips and removes one limit at a time', () => {
    const scope = { mode: 'writing', language: 'fr', app: 'Slack', category: 'work' } as const
    expect(scopeChips(scope).map((chip) => chip.label)).toEqual(['Work messages', 'Slack', 'French', 'Rewrites'])
    expect(scopeChips({})).toEqual([])
    expect(withoutScopeField(scope, 'app')).toEqual({ mode: 'writing', language: 'fr', category: 'work' })
  })

  it('reads language codes and names', () => {
    expect(languageCode('de')).toBe('de')
    expect(languageCode('de-AT')).toBe('de')
    expect(languageCode('german')).toBe('de')
    expect(languageCode('auto')).toBeNull()
    expect(languageCode('')).toBeNull()
    expect(languageCode('klingon')).toBeNull()
  })
})

describe('command-mode rule answers', () => {
  it('reads a rule with its scope', () => {
    expect(parseCommandAnswer('{"rule": "Never use exclamation marks", "scope": {"category": "email"}}')).toEqual({
      kind: 'rule',
      rule: 'Never use exclamation marks',
      scope: { category: 'email' },
      unread: [],
    })
  })

  it('reads a rule without a scope, or inside a code fence', () => {
    expect(parseCommandAnswer('{"rule":"Write dates as 14 March"}')).toEqual({ kind: 'rule', rule: 'Write dates as 14 March', scope: {}, unread: [] })
    expect(parseCommandAnswer('```json\n{"rule": "No emoji", "scope": {"app": "Slack", "mode": "writing"}}\n```')).toEqual({
      kind: 'rule',
      rule: 'No emoji',
      scope: { app: 'Slack', mode: 'writing' },
      unread: [],
    })
  })

  it('keeps what it understands of a scope and says what it dropped', () => {
    expect(parseCommandAnswer('{"rule": "Use Sie", "scope": {"language": "German", "category": "texting"}}')).toEqual({
      kind: 'rule',
      rule: 'Use Sie',
      scope: { language: 'de' },
      unread: ['texting'],
    })
    expect(parseCommandAnswer('{"rule": "No emoji", "scope": {"category": "chat"}}')).toMatchObject({ scope: {}, unread: ['chat'] })
    expect(parseCommandAnswer('{"rule": "Use tu", "scope": {"language": "Klingon", "mode": 2}}')).toMatchObject({
      scope: {},
      unread: ['Klingon', 'mode'],
    })
    // An empty or missing scope is "everywhere" on purpose, with nothing dropped.
    expect(parseCommandAnswer('{"rule": "No emoji", "scope": {}}')).toMatchObject({ scope: {}, unread: [] })
    expect(parseCommandAnswer('{"rule": "No emoji", "scope": {"app": ""}}')).toMatchObject({ scope: {}, unread: [] })
  })

  it('reads a rule after a short preface or inside a fence with a remark', () => {
    const rule = { kind: 'rule', rule: 'No emoji', scope: { app: 'Slack' }, unread: [] }
    expect(parseCommandAnswer('Sure! {"rule": "No emoji", "scope": {"app": "Slack"}}')).toEqual(rule)
    expect(parseCommandAnswer('Got it, saving this rule:\n{"rule": "No emoji", "scope": {"app": "Slack"}}')).toEqual(rule)
    expect(parseCommandAnswer('Here is the rule:\n```json\n{"rule": "No emoji", "scope": {"app": "Slack"}}\n```\nDone.')).toEqual(rule)
    expect(parseCommandAnswer('```\n{"rule": "No emoji", "scope": {"app": "Slack"}}\n```')).toEqual(rule)
  })

  it.each([
    ['plain text', 'Dear Sam, thanks for the update.'],
    ['broken JSON', '{"rule": "No emoji", "scope": {'],
    ['JSON of another shape', '{"name": "Sam", "age": 3}'],
    ['a rule with extra fields', '{"rule": "x", "scope": {}, "note": "y"}'],
    ['an empty rule', '{"rule": "  "}'],
    ['a rule that is not text', '{"rule": 42}'],
    ['a scope that is not an object', '{"rule": "x", "scope": "email"}'],
    ['a multi-line rule', '{"rule": "line one\\nline two"}'],
    ['an array', '[{"rule": "x"}]'],
    ['a rule inside a long paragraph', 'I went ahead and thought about what you asked for and decided the best way is this: {"rule": "x"}'],
    ['a rule followed by more prose', '{"rule": "x"}\nAlso, here is a draft of your email to Sam.\nDear Sam,\nThanks!'],
    ['two rule objects', 'Two rules:\n{"rule": "a"}\n{"rule": "b"}'],
    ['two fenced rules', '```json\n{"rule": "a"}\n```\n```json\n{"rule": "b"}\n```'],
    ['a code answer with braces', 'function greet() { return "hi" }'],
    ['an email that mentions braces', 'Hi Sam,\nThe template uses {name} as a placeholder.\nBest, Alex'],
    ['a fenced snippet with prose', 'Use this config:\n```json\n{"name": "x"}\n```'],
  ])('inserts %s as text', (_name, answer) => {
    expect(parseCommandAnswer(answer)).toEqual({ kind: 'text', text: answer.trim() })
  })

  it('confirms a saved rule with its scope', () => {
    expect(describeSavedRule('No exclamation marks.', { category: 'email' })).toBe('Saved: no exclamation marks · Email')
    expect(describeSavedRule('Write dates as 14 March', {})).toBe('Saved: write dates as 14 March')
    expect(describeSavedRule('Use Sie', { language: 'de', mode: 'dictation' })).toBe('Saved: use Sie · German · Dictation')
  })

  it('says so when a rule applies more widely than was asked', () => {
    expect(describeSavedRule('No emoji', {}, ['chat'])).toBe("Saved: no emoji · Everywhere (couldn't limit to chat)")
    expect(describeSavedRule('Use Sie', { language: 'de' }, ['texting'])).toBe("Saved: use Sie · German (couldn't limit to texting)")
  })
})

describe('writing samples and the voice profile', () => {
  let id = 0
  const sample = (scope: string, text: string, createdAt = id): WritingSample => ({
    id: String(++id),
    scope,
    text,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    createdAt,
  })

  it('wants samples of at least 30 words', () => {
    expect(sampleProblem('   ')).toMatch(/Paste some of your own writing/)
    expect(sampleProblem(words(29))).toBe('A sample needs at least 30 words; this one has 29')
    expect(sampleProblem(words(30))).toBeNull()
  })

  it('caps a sample at 2,000 words', () => {
    expect(sampleProblem(words(MAX_SAMPLE_WORDS))).toBeNull()
    expect(sampleProblem(words(MAX_SAMPLE_WORDS + 1))).toBe(
      'A sample can have at most 2,000 words; this one has 2,001. Paste a shorter part.',
    )
  })

  it('cuts a newest sample that is too long on its own to the limit', () => {
    const long = `${words(MAX_PROFILE_WORDS, 'new')} tail words here`
    const picked = profileSamples([sample(VOICE_SCOPE, words(100, 'old'), 1), sample(VOICE_SCOPE, long, 2)])
    expect(picked).toHaveLength(1)
    expect(picked[0]!.split(' ')).toHaveLength(MAX_PROFILE_WORDS)
    expect(picked[0]!.endsWith('new')).toBe(true)
  })

  it('counts only voice samples towards the profile', () => {
    const samples = [sample(VOICE_SCOPE, words(100)), sample('polish', words(100)), sample(VOICE_SCOPE, words(40))]
    expect(profileReadiness(samples)).toEqual({ words: 140, ready: false, missing: 10 })
    expect(profileReadiness([...samples, sample(VOICE_SCOPE, words(10))]).ready).toBe(true)
  })

  it('sends the newest samples that fit, oldest first', () => {
    const samples = [
      sample(VOICE_SCOPE, words(3000, 'old'), 1),
      sample(VOICE_SCOPE, words(2000, 'mid'), 2),
      sample(VOICE_SCOPE, words(1500, 'new'), 3),
    ]
    const picked = profileSamples(samples)
    expect(picked.map((text) => text.split(' ')[0])).toEqual(['mid', 'new'])
  })

  it('builds the profile with the model and refuses with too few words', async () => {
    const model = fakeModel(() => '  - Short, warm sentences.  ')
    await expect(buildVoiceProfile(model, [sample(VOICE_SCOPE, words(MIN_PROFILE_WORDS - 1))])).rejects.toThrow(/Add 1 more words/)
    expect(model.prompts).toHaveLength(0)
    const profile = await buildVoiceProfile(model, [sample(VOICE_SCOPE, words(80, 'hello')), sample(VOICE_SCOPE, words(80, 'there'))])
    expect(profile).toBe('- Short, warm sentences.')
    expect(model.prompts[0]?.user).toContain('<sample n="2">')
  })

  it('keeps the old profile when the model returns nothing', async () => {
    await expect(buildVoiceProfile(fakeModel(() => '  '), [sample(VOICE_SCOPE, words(200))])).rejects.toThrow(/no description/)
  })

  describe('against a stand-in model server', () => {
    let server: Server
    let baseUrl: string
    const bodies: { messages: { role: string; content: string }[] }[] = []
    beforeAll(async () => {
      server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ choices: [{ message: { content: '- Plain words, short sentences.\n- Signs off with "Cheers".' } }] }))
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
    })
    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve))
    })

    it('sends the samples and stores the description it gets back', async () => {
      const model = new ChatEndpointModel(baseUrl, 'stand-in', null)
      const profile = await buildVoiceProfile(model, [
        sample(VOICE_SCOPE, `Hi team, ${words(90, 'quick')}. Cheers, Sam`),
        sample(VOICE_SCOPE, words(70, 'note')),
      ])
      expect(profile).toBe('- Plain words, short sentences.\n- Signs off with "Cheers".')
      const sent = bodies[0]!.messages
      expect(sent[0]).toMatchObject({ role: 'system' })
      expect(sent[0]!.content).toContain('describe how they write')
      expect(sent.at(-1)!.content).toMatch(/^<samples>\n<sample n="1">\nHi team, quick/)
    })
  })
})

describe('style detection', () => {
  const conversation = (messages: string[], title = 'Sam') => ({ app: 'Messages', title, messages })

  it('reads the one-word answer', () => {
    expect(parseFormalityAnswer(' Formal.')).toBe('formal')
    expect(parseFormalityAnswer('veryCasual')).toBe('veryCasual')
    expect(parseFormalityAnswer('very casual')).toBe('veryCasual')
    expect(parseFormalityAnswer('EXCITED!')).toBe('excited')
    expect(parseFormalityAnswer('unknown')).toBeNull()
    expect(parseFormalityAnswer('It seems casual to me')).toBeNull()
  })

  it('only reads Messages and WhatsApp', () => {
    expect(isDetectableChatApp('Messages', 'com.apple.MobileSMS')).toBe(true)
    expect(isDetectableChatApp('WhatsApp', 'net.whatsapp.WhatsApp')).toBe(true)
    expect(isDetectableChatApp('Slack', 'com.tinyspeck.slackmacgap')).toBe(false)
    expect(isDetectableChatApp(null, null)).toBe(false)
  })

  it('rates a conversation once per ten minutes', async () => {
    let now = 0
    const detector = new StyleDetector(() => now)
    const model = fakeModel(() => 'veryCasual')
    expect(await detector.detect(conversation(['lol ok', 'see u at 8']), model)).toBe('veryCasual')
    now += STYLE_CACHE_MS - 1
    expect(await detector.detect(conversation(['lol ok', 'see u at 8']), model)).toBe('veryCasual')
    expect(model.prompts).toHaveLength(1)
    // Another conversation is rated on its own.
    expect(await detector.detect(conversation(['Dear Ms Lee', 'Kind regards'], 'Ms Lee'), model)).toBe('veryCasual')
    expect(model.prompts).toHaveLength(2)
    now += 1
    await detector.detect(conversation(['lol ok', 'see u at 8']), model)
    expect(model.prompts).toHaveLength(3)
  })

  it('tells apart chats that share a window title by their messages', async () => {
    const detector = new StyleDetector()
    const model = fakeModel((prompt) => (prompt.user.includes('Dear') ? 'formal' : 'veryCasual'))
    expect(await detector.detect(conversation(['lol ok', 'see u at 8'], 'WhatsApp'), model)).toBe('veryCasual')
    expect(await detector.detect(conversation(['Dear Ms Lee', 'Kind regards'], 'WhatsApp'), model)).toBe('formal')
    expect(model.prompts).toHaveLength(2)
  })

  it('keeps the rating when the user sends another message in the same chat', async () => {
    const detector = new StyleDetector()
    const model = fakeModel(() => 'casual')
    const sent = ['hey', 'running late', 'be there at 8', 'sounds good']
    await detector.detect(conversation(sent), model)
    expect(await detector.detect(conversation([...sent, 'on my way']), model)).toBe('casual')
    expect(await detector.detect(conversation([...sent.slice(1), 'on my way', 'here']), model)).toBe('casual')
    expect(model.prompts).toHaveLength(1)
    // Mostly new messages: rated again.
    await detector.detect(conversation(['sounds good', 'a', 'b', 'c', 'd']), model)
    expect(model.prompts).toHaveLength(2)
  })

  it('gives the formality call a short time limit of its own', async () => {
    const seen: (number | undefined)[] = []
    const model: LanguageModel = {
      label: 'fake',
      complete: async (_prompt, options) => {
        seen.push(options?.timeoutMs)
        return 'formal'
      },
      chat: async () => '',
    }
    await new StyleDetector().detect(conversation(['a', 'b']), model)
    expect(seen).toEqual([FORMALITY_TIMEOUT_MS])
    expect(FORMALITY_TIMEOUT_MS).toBeLessThanOrEqual(5_000)
  })

  it('sends only the most recent messages', async () => {
    const model = fakeModel(() => 'casual')
    const messages = Array.from({ length: 20 }, (_, index) => `message ${index}`)
    await new StyleDetector().detect(conversation(messages), model)
    expect(model.prompts[0]?.user).not.toContain('message 7\n')
    expect(model.prompts[0]?.user).toContain('message 8\n')
    expect(model.prompts[0]?.user).toContain('message 19\n')
  })

  it('has no opinion without enough messages, a model, or a working model', async () => {
    const detector = new StyleDetector()
    expect(await detector.detect(conversation(['hi']), fakeModel(() => 'formal'))).toBeNull()
    expect(await detector.detect(null, fakeModel(() => 'formal'))).toBeNull()
    expect(await detector.detect(conversation(['a', 'b']), null)).toBeNull()
    expect(
      await detector.detect(
        conversation(['a', 'b']),
        fakeModel(() => {
          throw new Error('offline')
        }),
      ),
    ).toBeNull()
  })
})

describe('cleanUpTranscript with style settings', () => {
  const base = (overrides: Partial<CleanupInput> = {}): CleanupInput => ({
    rawText: 'hi sam see you at eight',
    model: null,
    context: { app: 'Messages', bundleId: 'com.apple.MobileSMS', textBeforeCursor: null },
    category: 'personal',
    settings: {
      styles: { personal: 'casual', work: 'casual', email: 'formal', other: 'formal' },
      language: 'auto',
      preferences: [
        { id: '1', text: 'No emoji', scope: {} },
        { id: '2', text: 'Rewrites only', scope: { mode: 'writing' } },
        { id: '3', text: 'In German, use du', scope: { language: 'de' } },
        // A preference saved before scopes were objects still works.
        { id: '4', text: 'Legacy personal rule', scope: 'personal' as never },
      ],
      translateTo: null,
      trailingSpace: false,
    },
    dictionary: [],
    snippets: [],
    ...overrides,
  })

  it('uses a detected style instead of the category style for this dictation', async () => {
    const model = fakeModel(() => 'hi sam see you at eight')
    await cleanUpTranscript(base({ model, styleOverride: 'excited' }))
    expect(model.prompts[0]?.user).toContain('Style: Excited:')
  })

  it('picks preferences by mode and the heard language', async () => {
    const model = fakeModel(() => 'Hallo')
    await cleanUpTranscript(base({ model, spokenLanguage: 'german' }))
    expect(model.prompts[0]?.user).toContain('<preferences>\n- No emoji\n- In German, use du\n- Legacy personal rule\n</preferences>')
  })

  it('folds the voice profile in and edits one step more freely', async () => {
    const model = fakeModel(() => 'Hi Sam, see you at 8')
    await cleanUpTranscript(
      base({ model, settings: { ...base().settings, editingStrength: 'light', voiceProfile: 'Brief and warm.' } }),
    )
    expect(model.prompts[0]?.user).toContain('Editing: Medium:')
    expect(model.prompts[0]?.user).toContain('<voice_profile>\nBrief and warm.\n</voice_profile>')
    expect(model.prompts).toHaveLength(1)
  })

  it('keeps the chosen strength without a profile', async () => {
    const model = fakeModel(() => 'hi sam')
    await cleanUpTranscript(base({ model, settings: { ...base().settings, editingStrength: 'verbatim', voiceProfile: '  ' } }))
    expect(model.prompts[0]?.user).toContain('Editing: Verbatim:')
    expect(model.prompts[0]?.user).not.toContain('<voice_profile>')
  })
})

describe('defaults', () => {
  it('ships the "My voice" prompt as a built-in and style features off', () => {
    const voice = DEFAULT_POLISH_PROMPTS.find((prompt) => prompt.id === MY_VOICE_PROMPT_ID)
    expect(voice).toMatchObject({ builtin: 'voice', name: 'My voice' })
    const settings = defaultSettings('darwin')
    expect(settings.editingStrength).toBe('medium')
    expect(settings.voice).toEqual({ profile: '', applyToDictation: false })
    expect(settings.styleDetection).toBe(false)
    expect(settings.polish.prompts.some((prompt) => prompt.builtin === 'voice')).toBe(true)
  })
})
