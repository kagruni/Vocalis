import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DictionaryEntry, Snippet } from '@undertone/core/types'
import { buildKeyboardSnapshot, serializeSnapshot, snapshotFingerprint } from '../src/lib/keyboard/snapshot'
import { applySettingsPatch, defaultMobileSettings, parseSettings } from '../src/lib/settings'

const FIXTURE = join(import.meta.dirname, 'fixtures/keyboard/snapshot.json')

const dictionary: DictionaryEntry[] = [
  { id: 'w1', phrase: 'Undertone', replaceWith: null, createdAt: 1 },
  { id: 'w2', phrase: 'under tone', replaceWith: 'Undertone', createdAt: 2 },
]
const snippets: Snippet[] = [{ id: 's1', trigger: 'my address', expansion: '1 Example Street', createdAt: 3 }]

function sample() {
  const settings = applySettingsPatch(defaultMobileSettings(), {
    userName: '  Sam Example ',
    language: 'en',
    preferences: [
      { id: 'p1', text: 'Never use exclamation marks', scope: {} },
      { id: 'p2', text: '   ', scope: { category: 'work' } },
    ],
    history: { enabled: false },
    keyboard: { engine: 'session', sessionMinutes: 60, defaultCategory: 'work' },
  })
  return buildKeyboardSnapshot({ settings, dictionary, snippets, inKeyboardAllowed: false, now: 1_764_600_000_000 })
}

describe('keyboard snapshot', () => {
  it('carries what the keyboard needs, and no keys', () => {
    const snapshot = sample()
    expect(snapshot.userName).toBe('Sam Example')
    expect(snapshot.preferences).toEqual([{ id: 'p1', text: 'Never use exclamation marks', scope: {} }])
    expect(snapshot.history).toEqual({ enabled: false })
    expect(snapshot.keyboard).toMatchObject({ engine: 'session', sessionMinutes: 60, defaultCategory: 'work', haptics: true })
    expect(snapshot.engines).toEqual({ inKeyboardAllowed: false })
    expect(snapshot.dictionary).toHaveLength(2)
    expect(serializeSnapshot(snapshot)).not.toMatch(/apiKey|secret|token|password/i)
    expect(Object.keys(snapshot.transcription)).toEqual(['provider', 'baseUrl', 'model'])
  })

  it('matches the fixture the Swift tests decode', () => {
    // Regenerate with UPDATE_FIXTURES=1 after a deliberate change, then run `swift test` in
    // native/UndertoneKit so the keyboard's decoder is checked against the new shape.
    const json = `${JSON.stringify(sample(), null, 2)}\n`
    if (process.env.UPDATE_FIXTURES) writeFileSync(FIXTURE, json)
    expect(json).toBe(readFileSync(FIXTURE, 'utf8'))
  })

  it('changes its fingerprint only when something the keyboard reads changes', () => {
    const a = sample()
    const b = { ...sample(), writtenAt: 99 }
    expect(snapshotFingerprint(a)).toBe(snapshotFingerprint(b))
    const settings = applySettingsPatch(defaultMobileSettings(), { keyboard: { haptics: false } })
    const c = buildKeyboardSnapshot({ settings, dictionary, snippets, inKeyboardAllowed: false, now: 1 })
    expect(snapshotFingerprint(c)).not.toBe(snapshotFingerprint(a))
  })

  it('gives older settings files the keyboard defaults', () => {
    const settings = parseSettings(JSON.stringify({ onboardingCompleted: true }))
    expect(settings.keyboard).toEqual({
      engine: 'auto',
      sessionMinutes: 15,
      sounds: true,
      haptics: true,
      defaultCategory: 'personal',
      autoCapitalize: true,
      doubleSpacePeriod: true,
    })
  })
})
