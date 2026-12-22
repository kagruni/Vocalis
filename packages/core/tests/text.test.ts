import { describe, expect, it } from 'vitest'
import { categorizeApp } from '../src/appCategories'
import { defaultSettings, mergeSettings } from '../src/defaults'
import {
  applyReplacements,
  basicCleanup,
  countWords,
  expandSnippets,
  finalizeForPaste,
  looksLikeRunaway,
  stripVocabularyEcho,
  vocabularyTerms,
} from '../src/text'
import type { DictionaryEntry, Snippet } from '../src/types'

const entry = (phrase: string, replaceWith: string | null = null): DictionaryEntry => ({
  id: phrase,
  phrase,
  replaceWith,
  createdAt: 0,
})

const snippet = (trigger: string, expansion: string): Snippet => ({ id: trigger, trigger, expansion, createdAt: 0 })

describe('countWords', () => {
  it('counts words across punctuation and scripts', () => {
    expect(countWords('')).toBe(0)
    expect(countWords("Don't stop — it's well-known.")).toBe(4)
    expect(countWords('Grüße aus München')).toBe(3)
    expect(countWords('3 items at 10am')).toBe(4)
  })
})

describe('basicCleanup', () => {
  it('collapses whitespace and capitalises', () => {
    expect(basicCleanup('  hello   there\nfriend ')).toBe('Hello there friend')
    expect(basicCleanup('   ')).toBe('')
  })
})

describe('applyReplacements', () => {
  it('rewrites whole phrases case-insensitively', () => {
    const dictionary = [entry('cube control', 'kubectl'), entry('kubernetes')]
    expect(applyReplacements('Run Cube  Control apply.', dictionary)).toBe('Run kubectl apply.')
  })

  it('does not touch partial words', () => {
    expect(applyReplacements('category catalog cat', [entry('cat', 'dog')])).toBe('category catalog dog')
  })

  it('prefers the longer phrase', () => {
    const dictionary = [entry('open', 'OPEN'), entry('open ai', 'OpenAI')]
    expect(applyReplacements('ask open ai now', dictionary)).toBe('ask OpenAI now')
  })

  it('treats replacement text literally', () => {
    expect(applyReplacements('price is cash', [entry('cash', '$1 & $&')])).toBe('price is $1 & $&')
  })

  it('handles non-ASCII phrases', () => {
    expect(applyReplacements('wir sehen uns in muenchen', [entry('muenchen', 'München')])).toBe(
      'wir sehen uns in München',
    )
  })
})

describe('expandSnippets', () => {
  const snippets = [snippet('my address', '1 Infinite Loop\nCupertino'), snippet('sign off', 'Best,\nSam')]

  it('returns exactly the expansion when the cue is the whole dictation', () => {
    expect(expandSnippets('My address.', snippets)).toBe('1 Infinite Loop\nCupertino')
    expect(expandSnippets(' "sign off" ', snippets)).toBe('Best,\nSam')
  })

  it('replaces a cue inside a sentence', () => {
    expect(expandSnippets('Send it to my address please', snippets)).toBe(
      'Send it to 1 Infinite Loop\nCupertino please',
    )
  })

  it('leaves other text alone', () => {
    expect(expandSnippets('nothing to see', snippets)).toBe('nothing to see')
  })
})

describe('finalizeForPaste', () => {
  it('adds a joining space when asked', () => {
    expect(finalizeForPaste(' Hello. ', { trailingSpace: true })).toBe('Hello. ')
    expect(finalizeForPaste(' Hello. ', { trailingSpace: false })).toBe('Hello.')
    expect(finalizeForPaste('   ', { trailingSpace: true })).toBe('')
  })

  it('never adds a space after a line break', () => {
    expect(finalizeForPaste('Line one\n', { trailingSpace: true })).toBe('Line one')
  })

  it('can remove one final full stop while keeping other punctuation', () => {
    expect(finalizeForPaste('Hello. ', { trailingSpace: false, addFinalPeriod: false })).toBe('Hello')
    expect(finalizeForPaste('Really? ', { trailingSpace: false, addFinalPeriod: false })).toBe('Really?')
    expect(finalizeForPaste('Great! ', { trailingSpace: false, addFinalPeriod: false })).toBe('Great!')
    expect(finalizeForPaste('Wait... ', { trailingSpace: false, addFinalPeriod: false })).toBe('Wait...')
  })
})

describe('looksLikeRunaway', () => {
  it('flags empty or wildly longer output', () => {
    expect(looksLikeRunaway('hello', '')).toBe(true)
    expect(looksLikeRunaway('what is the capital of France', 'x'.repeat(2000))).toBe(true)
    expect(looksLikeRunaway('um so hello there', 'So, hello there.')).toBe(false)
  })
})

describe('vocabularyTerms', () => {
  it('offers the written form of each entry once', () => {
    const terms = vocabularyTerms([entry('Kubernetes'), entry('cube control', 'kubectl'), entry('cube cuddle', 'kubectl')])
    expect(terms).toEqual(['Kubernetes', 'kubectl'])
  })
})

describe('categorizeApp', () => {
  it('sorts apps into style categories', () => {
    expect(categorizeApp('Slack', 'com.tinyspeck.slackmacgap')).toBe('work')
    expect(categorizeApp('Mail', 'com.apple.mail')).toBe('email')
    expect(categorizeApp('Messages', 'com.apple.MobileSMS')).toBe('personal')
    expect(categorizeApp('Linear', 'com.linear')).toBe('other')
    expect(categorizeApp('Xcode', 'com.apple.dt.Xcode')).toBe('other')
    expect(categorizeApp(null, null)).toBe('other')
  })

  it('knows Android package names, from the package alone', () => {
    expect(categorizeApp(null, 'com.google.android.gm')).toBe('email')
    expect(categorizeApp(null, 'com.google.android.apps.messaging')).toBe('personal')
    expect(categorizeApp(null, 'org.thoughtcrime.securesms')).toBe('personal')
    expect(categorizeApp(null, 'com.google.android.apps.dynamite')).toBe('work')
    expect(categorizeApp(null, 'com.Slack')).toBe('work')
    expect(categorizeApp('WhatsApp', 'com.whatsapp')).toBe('personal')
    // Exact matches only: Play services is not Gmail.
    expect(categorizeApp(null, 'com.google.android.gms')).toBe('other')
    expect(categorizeApp('Chrome', 'com.android.chrome')).toBe('other')
  })
})

describe('mergeSettings', () => {
  it('overlays nested values and replaces arrays whole', () => {
    const base = defaultSettings('darwin')
    const merged = mergeSettings(base, { audio: { sounds: false }, shortcuts: { pushToTalk: ['Fn'] } })
    expect(merged.audio).toEqual({ deviceId: null, sounds: false, muteWhileDictating: true })
    expect(merged.shortcuts.pushToTalk).toEqual(['Fn'])
    expect(merged.shortcuts.commandMode).toEqual(base.shortcuts.commandMode)
    expect(base.audio.sounds).toBe(true)
  })

  it('lets null clear a value', () => {
    const base = mergeSettings(defaultSettings('darwin'), { history: { retentionDays: 30 } })
    expect(mergeSettings(base, { history: { retentionDays: null } }).history.retentionDays).toBeNull()
  })
})

describe('stripVocabularyEcho', () => {
  const vocabulary = ['cobo-1', 'devbox-1', 'Leadboom', 'Inboxkit', 'codex', 'Tailscale', 'Easy CLI', 'infisical']

  it('drops the glossary repeated after the dictation, misheard terms included', () => {
    const heard = "Then it's good to go for an upload. EASY CLI, infisical, Iinboxkit, cobo-1, Leadboom, Tailscale"
    expect(stripVocabularyEcho(heard, vocabulary)).toBe("Then it's good to go for an upload.")
  })

  it('drops a leading echo and keeps the line breaks of what is left', () => {
    expect(stripVocabularyEcho('Easy CLI, infisical, Tailscale.\nFirst.\nSecond.', vocabulary)).toBe('First.\nSecond.')
  })

  it('leaves nothing when the whole transcript is the echo', () => {
    expect(stripVocabularyEcho('EASY CLI, infisical, Icon, Tailscale', vocabulary)).toBe('')
  })

  it('keeps terms the speaker used in a sentence', () => {
    for (const said of [
      'We use Tailscale, Leadboom, and infisical for this.',
      'I use codex, Tailscale, Leadboom, infisical',
      'Okay, Tailscale, Leadboom, infisical',
      'Tailscale, Leadboom.',
      'Eggs, milk, bread, butter.',
    ]) {
      expect(stripVocabularyEcho(said, vocabulary)).toBe(said)
    }
  })

  it('does nothing with too small a glossary', () => {
    expect(stripVocabularyEcho('Tailscale, Leadboom, codex', ['Tailscale', 'Leadboom'])).toBe('Tailscale, Leadboom, codex')
  })
})
