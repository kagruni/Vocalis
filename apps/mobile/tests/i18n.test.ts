import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { plural, t } from '../src/i18n'
import { en } from '../src/i18n/en'

const root = join(import.meta.dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return path.endsWith('i18n') ? [] : sources(path)
    return /\.tsx?$/.test(entry.name) ? [readFileSync(join(root, path), 'utf8')] : []
  })
}

describe('strings', () => {
  it('fills in placeholders', () => {
    expect(t('history.heard', { rawText: 'hello' })).toBe('Heard: hello')
    expect(t('onboarding.stepOf', { step: 2, total: 5 })).toBe('Step 2 of 5')
    expect(t('common.copy')).toBe('Copy')
  })

  it('picks the English plural', () => {
    expect(plural(1, 'voice.word', 'voice.words')).toBe('1 word')
    expect(plural(3, 'voice.word', 'voice.words')).toBe('3 words')
  })

  it('has no unused keys', () => {
    const code = sources('src').join('\n')
    const unused = Object.keys(en).filter((key) => !code.includes(`'${key}'`))
    expect(unused).toEqual([])
  })

  it('has no stray braces or doubled spaces that hint at a broken extraction', () => {
    for (const [key, text] of Object.entries(en)) {
      expect({ key, ok: !/\{\s*\}|\{[^}]*$|\$\{/.test(text) }).toEqual({ key, ok: true })
    }
  })
})
