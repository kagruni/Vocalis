import { describe, expect, it } from 'vitest'
import {
  categoryForField,
  fieldKindFromHints,
  rememberFieldStyle,
  resolveFieldStyle,
  shouldHandOffField,
  type RememberedStyles,
} from '../src/keyboard'
import { buildCleanupPrompt } from '../src/prompts'
import { parseTranscription } from '../src/providers'
import type { AppCategory, StyleId } from '../src/types'

describe('field hints', () => {
  it.each([
    [{ textContentType: 'emailAddress' }, 'emailAddress'],
    [{ keyboardType: 'emailAddress' }, 'emailAddress'],
    [{ textContentType: 'url' }, 'url'],
    [{ keyboardType: 'URL' }, 'url'],
    [{ textContentType: 'username' }, 'username'],
    [{ textContentType: 'oneTimeCode', keyboardType: 'numberPad' }, 'code'],
    [{ keyboardType: 'numberPad' }, 'number'],
    [{ keyboardType: 'phonePad' }, 'number'],
    [{ keyboardType: 'decimalPad' }, 'number'],
    [{ textContentType: 'telephoneNumber' }, 'number'],
    [{ keyboardType: 'webSearch' }, 'search'],
    [{ keyboardType: 'default', returnKeyType: 'search' }, 'search'],
    [{ keyboardType: 'default', returnKeyType: 'send' }, 'message'],
    [{ keyboardType: 'twitter' }, 'message'],
    [{ keyboardType: 'default', returnKeyType: 'default' }, 'text'],
    [{}, 'text'],
    [{ textContentType: null, keyboardType: null, returnKeyType: null }, 'text'],
  ] as const)('%j is a %s field', (hints, kind) => {
    expect(fieldKindFromHints(hints)).toBe(kind)
  })

  it('content type wins over the keyboard type', () => {
    expect(fieldKindFromHints({ textContentType: 'url', keyboardType: 'emailAddress' })).toBe('url')
  })

  it('hands off number, code and email address fields', () => {
    expect(shouldHandOffField('number')).toBe(true)
    expect(shouldHandOffField('code')).toBe(true)
    expect(shouldHandOffField('emailAddress')).toBe(true)
    expect(shouldHandOffField('url')).toBe(false)
    expect(shouldHandOffField('text')).toBe(false)
    expect(shouldHandOffField('message')).toBe(false)
  })

  it('files addresses, URLs and search boxes under other, and text under the keyboard default', () => {
    expect(categoryForField('url', 'personal')).toBe('other')
    expect(categoryForField('emailAddress', 'work')).toBe('other')
    expect(categoryForField('search', 'work')).toBe('other')
    expect(categoryForField('text', 'work')).toBe('work')
    expect(categoryForField('message', 'personal')).toBe('personal')
  })
})

describe('style from the chip', () => {
  const styles: Record<AppCategory, StyleId> = { personal: 'veryCasual', work: 'casual', email: 'formal', other: 'formal' }
  const none: RememberedStyles = { byKind: {}, last: null }

  it('uses the category style until the chip is used', () => {
    expect(resolveFieldStyle({ kind: 'text', category: 'personal', styles, remembered: none })).toBe('veryCasual')
    expect(resolveFieldStyle({ kind: 'url', category: 'other', styles, remembered: none })).toBe('formal')
  })

  it('remembers the choice per kind of field, and as the last choice', () => {
    let remembered = rememberFieldStyle(none, 'message', 'formal')
    expect(resolveFieldStyle({ kind: 'message', category: 'personal', styles, remembered })).toBe('formal')
    // Another kind of field with no choice of its own follows the last choice.
    expect(resolveFieldStyle({ kind: 'search', category: 'other', styles, remembered })).toBe('formal')
    remembered = rememberFieldStyle(remembered, 'text', 'casual')
    expect(resolveFieldStyle({ kind: 'message', category: 'personal', styles, remembered })).toBe('formal')
    expect(resolveFieldStyle({ kind: 'url', category: 'other', styles, remembered })).toBe('casual')
    expect(remembered).toEqual({ byKind: { message: 'formal', text: 'casual' }, last: 'casual' })
  })
})

describe('keyboard additions elsewhere in the core', () => {
  const base = { transcript: 'and then we go', style: 'casual' as const, language: 'auto', vocabulary: [] }

  it('passes text after the cursor to the cleanup prompt only when there is some', () => {
    const without = buildCleanupPrompt({ ...base, context: { app: null, bundleId: null, textBeforeCursor: 'First' } })
    expect(without.user).not.toContain('text_after_cursor')
    const blank = buildCleanupPrompt({ ...base, context: { app: null, bundleId: null, textBeforeCursor: null, textAfterCursor: '  ' } })
    expect(blank.user).not.toContain('text_after_cursor')
    const withAfter = buildCleanupPrompt({
      ...base,
      context: { app: null, bundleId: null, textBeforeCursor: 'First', textAfterCursor: ` home.${'x'.repeat(500)}` },
    })
    expect(withAfter.user).toContain('<text_after_cursor>\n home.')
    expect(withAfter.user.indexOf('text_after_cursor')).toBeLessThan(withAfter.user.indexOf('<transcript>'))
    expect(withAfter.user).not.toContain('x'.repeat(300))
  })

  it('parses a transcription response body', () => {
    expect(parseTranscription({ text: 'hello', language: 'en' })).toEqual({ text: 'hello', language: 'en' })
    expect(parseTranscription({ text: 'hallo', languages: [3, 'de'] })).toEqual({ text: 'hallo', language: 'de' })
    expect(parseTranscription(null)).toEqual({ text: '', language: null })
    expect(parseTranscription('nonsense')).toEqual({ text: '', language: null })
  })
})
