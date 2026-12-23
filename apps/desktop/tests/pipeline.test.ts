import { describe, expect, it } from 'vitest'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import type {
  AppContext,
  DeepPartial,
  DictationMode,
  DictionaryEntry,
  ScreenImage,
  Settings,
  Snippet,
} from '@undertone/core/types'
import { runPipeline, type PipelineDeps } from '../src/main/dictation/pipeline'
import type { LiveTranscription } from '../src/main/dictation/controller'
import { ProviderError, type LanguageModel } from '@undertone/core/providers'
import type { Prompt } from '@undertone/core/prompts'

const AUDIO = { pcm: new Int16Array(1600), durationMs: 100, peakLevel: 0.3 }

function setup(options: {
  heard: string
  heardByLanguage?: Record<string, string>
  reply?: string | Error | null
  settings?: DeepPartial<Settings>
  dictionary?: DictionaryEntry[]
  snippets?: Snippet[]
  live?: LiveTranscription | null
  fileDelayMs?: number
  graceMs?: number
  cleanupOff?: boolean
}) {
  const prompts: Prompt[] = []
  const transcriptions: { language: string; vocabulary: string[]; wavBytes: number }[] = []
  const model: LanguageModel | null =
    options.reply === null || options.reply === undefined
      ? null
      : {
          label: 'test-model',
          complete: async (prompt) => {
            prompts.push(prompt)
            if (options.reply instanceof Error) throw options.reply
            return options.reply as string
          },
          chat: async () => '',
        }
  const deps: PipelineDeps = {
    settings: () => mergeSettings(defaultSettings('darwin'), options.settings),
    dictionary: () => options.dictionary ?? [],
    snippets: () => options.snippets ?? [],
    transcribe: async (request) => {
      if (options.fileDelayMs) await new Promise((resolve) => setTimeout(resolve, options.fileDelayMs))
      transcriptions.push({
        language: request.language,
        vocabulary: request.vocabulary,
        wavBytes: request.wav.length,
      })
      return { text: options.heardByLanguage?.[request.language] ?? options.heard, language: 'en' }
    },
    languageModel: (use) => (use === 'dictation' && options.cleanupOff ? null : model),
    streamGraceMs: options.graceMs ?? 100,
  }
  const run = (
    mode: DictationMode = 'dictation',
    context: Partial<AppContext> = {},
    selection = '',
    screen: ScreenImage | null = null,
  ) =>
    runPipeline(
      {
        audio: AUDIO,
        live: options.live ?? null,
        mode,
        selection,
        screen,
        context: { app: null, bundleId: null, textBeforeCursor: null, ...context },
        signal: new AbortController().signal,
      },
      deps,
    )
  return { run, prompts, transcriptions }
}

describe('runPipeline', () => {
  it('sends a WAV with the glossary and returns the cleaned text', async () => {
    const t = setup({
      heard: ' um so i think kubernetes is fine ',
      reply: 'I think Kubernetes is fine.',
      dictionary: [{ id: '1', phrase: 'Kubernetes', replaceWith: null, createdAt: 0 }],
    })
    const result = await t.run()
    expect(result).toEqual({
      rawText: 'um so i think kubernetes is fine',
      text: 'I think Kubernetes is fine. ',
      transcribedBy: 'file',
      language: 'en',
      warning: null,
    })
    expect(t.transcriptions[0]).toEqual({ language: 'auto', vocabulary: ['Kubernetes'], wavBytes: 44 + 3200 })
    expect(t.prompts[0]?.user).toContain('<transcript>\num so i think kubernetes is fine\n</transcript>')
    expect(t.prompts[0]?.user).toContain('Glossary: Kubernetes')
  })

  it('picks the writing style from the frontmost app', async () => {
    const t = setup({ heard: 'hey are you around', reply: 'hey are you around', settings: { styles: { work: 'veryCasual' } } })
    await t.run('dictation', { app: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' })
    expect(t.prompts[0]?.user).toContain('App: Slack')
    expect(t.prompts[0]?.user).toContain('Style: Very casual')

    await t.run('dictation', { app: 'Pages', bundleId: 'com.apple.iWork.Pages' })
    expect(t.prompts[1]?.user).toContain('Style: Formal')
  })

  it('passes on the standing instructions that apply to this kind of app', async () => {
    const t = setup({
      heard: 'sounds great see you then',
      reply: 'Sounds great, see you then.',
      settings: {
        preferences: [
          { id: '1', text: 'Never use exclamation marks', scope: {} },
          { id: '2', text: 'Sign off with "Best, Sam"', scope: { category: 'email' } },
          { id: '3', text: 'Use emoji freely', scope: { category: 'personal' } },
        ],
      },
    })
    await t.run('dictation', { app: 'Mail', bundleId: 'com.apple.mail' })
    expect(t.prompts[0]?.user).toContain('<preferences>\n- Never use exclamation marks\n- Sign off with "Best, Sam"\n</preferences>')
    await t.run('dictation', { app: 'Xcode' })
    expect(t.prompts[1]?.user).toContain('<preferences>\n- Never use exclamation marks\n</preferences>')
  })

  it('asks for a translation only when an output language is set', async () => {
    const plain = setup({ heard: 'guten morgen', reply: 'Guten Morgen.' })
    await plain.run()
    expect(plain.prompts[0]?.user).not.toContain('Output language')

    const translated = setup({ heard: 'guten morgen', reply: 'Good morning.', settings: { language: 'de', translateTo: 'en' } })
    expect((await translated.run()).text).toBe('Good morning. ')
    expect(translated.prompts[0]?.user).toContain('Spoken language: de')
    expect(translated.prompts[0]?.user).toContain('Output language: English')
  })

  it('includes what precedes the cursor when it is known', async () => {
    const t = setup({ heard: 'and then we ship', reply: 'and then we ship.' })
    await t.run('dictation', { textBeforeCursor: 'First we test, ' })
    expect(t.prompts[0]?.user).toContain('<text_before_cursor>\nFirst we test, \n</text_before_cursor>')
  })

  it('returns nothing when nothing was heard, without calling the model', async () => {
    const t = setup({ heard: '   ', reply: 'should not be used' })
    expect(await t.run()).toMatchObject({ rawText: '', text: '' })
    expect(t.prompts).toEqual([])
  })

  it('tidies the transcript itself when no model is configured', async () => {
    const t = setup({ heard: 'hello   there', reply: null, settings: { paste: { trailingSpace: false } } })
    expect(await t.run()).toMatchObject({ text: 'Hello there', warning: null })
  })

  it('re-hears a transcript outside a single selected language', async () => {
    const t = setup({ heard: 'مرحبا', reply: null, settings: { language: 'de', languages: ['de'] } })
    await t.run()
    expect(t.transcriptions.map(({ language }) => language)).toEqual(['de', 'de'])
  })

  it('re-hears mixed unexpected script with several selected languages', async () => {
    const t = setup({
      heard: 'أنا بدي أقرأ documente für mich ordentlich ausfüllen',
      reply: null,
      settings: { language: 'auto', languages: ['de', 'ru', 'en'] },
    })
    await t.run()
    expect(t.transcriptions.map(({ language }) => language)).toEqual(['auto', 'de', 'ru', 'en'])
  })

  it('keeps a valid forced-language retry instead of a no-confidence outside-script retry', async () => {
    const t = setup({
      heard: '오라오라오라',
      heardByLanguage: { de: 'Wir nehmen diese Karte' },
      reply: null,
      settings: { language: 'auto', languages: ['de', 'ru', 'en'] },
    })
    expect((await t.run()).rawText).toBe('Wir nehmen diese Karte')
  })

  it('does not replace the original when every forced retry remains outside the picked languages', async () => {
    const t = setup({
      heard: '오라오라오라',
      reply: null,
      settings: { language: 'auto', languages: ['de', 'ru', 'en'] },
    })
    expect((await t.run()).rawText).toBe('오라오라오라')
  })

  it('omits a final full stop when the output setting is off', async () => {
    const t = setup({
      heard: 'hello there',
      reply: 'Hello there.',
      settings: { paste: { addFinalPeriod: false, trailingSpace: false } },
    })
    expect((await t.run()).text).toBe('Hello there')
  })

  it('falls back to the raw transcript when cleanup fails', async () => {
    const t = setup({ heard: 'hello there', reply: new ProviderError('Anthropic rejected the API key', 401) })
    const result = await t.run()
    expect(result.text).toBe('Hello there ')
    expect(result.warning).toMatch(/raw transcript was used.*rejected the API key/)
  })

  it('falls back when the model answers instead of transcribing', async () => {
    const t = setup({ heard: 'what is the capital of france', reply: 'Paris. '.repeat(200) })
    const result = await t.run()
    expect(result.text).toBe('What is the capital of france ')
    expect(result.warning).toMatch(/unexpected/)
  })

  it('applies replacements and snippets after cleanup', async () => {
    const t = setup({
      heard: 'send it to my address via cube control',
      reply: 'Send it to my address via cube control.',
      dictionary: [{ id: '1', phrase: 'cube control', replaceWith: 'kubectl', createdAt: 0 }],
      snippets: [{ id: '2', trigger: 'my address', expansion: '1 Main St', createdAt: 0 }],
    })
    expect((await t.run()).text).toBe('Send it to 1 Main St via kubectl. ')
  })

  it('runs a spoken instruction against the selection in command mode', async () => {
    const t = setup({ heard: 'make this friendlier', reply: ' Thanks so much! ' })
    const result = await t.run('command', { app: 'Mail' }, 'Thanks.')
    expect(result).toMatchObject({ rawText: 'make this friendlier', text: 'Thanks so much!', warning: null })
    expect(t.prompts[0]?.user).toContain('<selected_text>\nThanks.\n</selected_text>')
    expect(t.prompts[0]?.user).toContain('<instruction>\nmake this friendlier\n</instruction>')
  })

  it('says so when command mode has nothing selected', async () => {
    const t = setup({ heard: 'write a haiku about rain', reply: 'Rain taps the window' })
    await t.run('command')
    expect(t.prompts[0]?.user).toContain('(Nothing is selected.)')
  })

  it('answers a question about the screen from a picture of it', async () => {
    const t = setup({ heard: 'what does this error mean', reply: ' The build cannot find the module. ' })
    const picture: ScreenImage = { mediaType: 'image/jpeg', base64: 'AAAA' }
    const result = await t.run('lens', { app: 'Terminal' }, '', picture)
    expect(result).toMatchObject({ rawText: 'what does this error mean', text: 'The build cannot find the module.' })
    expect(t.prompts[0]?.image).toEqual(picture)
    expect(t.prompts[0]?.user).toContain('<question>\nwhat does this error mean\n</question>')
    expect(t.prompts[0]?.user).toContain('Frontmost app: Terminal')
  })

  it('explains why a screen question cannot be answered', async () => {
    await expect(setup({ heard: 'what is this', reply: 'x' }).run('lens')).rejects.toThrow(/screen could not be captured/)
    await expect(
      setup({ heard: 'what is this', reply: null }).run('lens', {}, '', { mediaType: 'image/jpeg', base64: 'AAAA' }),
    ).rejects.toThrow(/needs a cleanup model/)
  })

  it('types the raw transcript with dictation cleanup off, and still runs commands', async () => {
    const t = setup({ heard: 'shorten this', reply: 'Short.', cleanupOff: true })
    expect((await t.run()).text.trim().toLowerCase()).toContain('shorten this')
    expect(t.prompts).toHaveLength(0)
    expect((await t.run('command', {}, 'A long sentence.')).text).toBe('Short.')
    expect(t.prompts).toHaveLength(1)
  })

  it('refuses command mode without a model, and does not swallow its failures', async () => {
    await expect(setup({ heard: 'shorten this', reply: null }).run('command')).rejects.toThrow(/needs a cleanup model/)
    await expect(setup({ heard: 'shorten this', reply: new ProviderError('boom') }).run('command')).rejects.toThrow('boom')
  })

  describe('with a live stream', () => {
    const live = (finish: () => Promise<{ text: string; language: string | null }>): LiveTranscription => ({
      append: () => {},
      finish,
      cancel: () => {},
    })
    const after = <T,>(ms: number, value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))

    it('uses the streamed transcript when it is ready in time, without sending the file', async () => {
      const t = setup({ heard: 'from the file', reply: 'Cleaned.', live: live(() => after(20, { text: 'from the stream', language: null })) })
      const result = await t.run()
      expect(result.rawText).toBe('from the stream')
      expect(result.transcribedBy).toBe('stream')
      expect(t.transcriptions).toHaveLength(0)
      expect(t.prompts[0]?.user).toContain('from the stream')
    })

    it('sends the file too once the stream is late, and takes whichever answers first', async () => {
      const t = setup({ heard: 'from the file', reply: 'Cleaned.', live: live(() => after(1000, { text: 'from the stream', language: null })) })
      const result = await t.run()
      expect(result.rawText).toBe('from the file')
      expect(result.transcribedBy).toBe('file')
      expect(t.transcriptions).toHaveLength(1)
    })

    it('still takes a late stream that beats the file', async () => {
      const t = setup({
        heard: 'from the file',
        reply: 'Cleaned.',
        fileDelayMs: 1000,
        live: live(() => after(200, { text: 'from the stream', language: null })),
      })
      const result = await t.run()
      expect(result.transcribedBy).toBe('stream')
      expect(result.rawText).toBe('from the stream')
    })

    it('falls back to the file at once when the stream fails', async () => {
      const t = setup({
        heard: 'from the file',
        reply: 'Cleaned.',
        graceMs: 10_000,
        live: live(() => Promise.reject(new ProviderError('socket gone'))),
      })
      const started = Date.now()
      const result = await t.run()
      expect(result.transcribedBy).toBe('file')
      expect(result.rawText).toBe('from the file')
      // Well inside the grace period: it did not wait for it.
      expect(Date.now() - started).toBeLessThan(5000)
    })
  })
})
