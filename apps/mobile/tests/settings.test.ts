import { describe, expect, it } from 'vitest'
import { MAX_SESSION_MINUTES, SESSION_LENGTH_CHOICES, applySettingsPatch, cleanupSettings, defaultMobileSettings, parseSettings, serializeSettings } from '../src/lib/settings'

describe('mobile settings', () => {
  it('starts from defaults that need onboarding', () => {
    const settings = parseSettings(null)
    expect(settings.onboardingCompleted).toBe(false)
    expect(settings.transcription.provider).toBe('openai')
    expect(settings.cleanup.provider).toBe('anthropic')
    expect(settings.history).toEqual({ enabled: true, retentionDays: null })
  })

  it('reads stored settings over the defaults, so new settings get theirs', () => {
    const stored = JSON.stringify({ onboardingCompleted: true, styles: { email: 'casual' }, appearance: 'dark' })
    const settings = parseSettings(stored)
    expect(settings.onboardingCompleted).toBe(true)
    expect(settings.styles).toEqual({ personal: 'casual', work: 'casual', email: 'casual', other: 'formal' })
    expect(settings.appearance).toBe('dark')
    expect(settings.feedback.haptics).toBe(true)
  })

  it('survives a damaged file', () => {
    expect(parseSettings('{not json')).toEqual(defaultMobileSettings())
    expect(parseSettings('[1,2]')).toEqual(defaultMobileSettings())
    expect(parseSettings('null')).toEqual(defaultMobileSettings())
  })

  it('round-trips and patches without losing siblings', () => {
    const patched = applySettingsPatch(defaultMobileSettings(), { cleanup: { enabled: false }, translateTo: 'de' })
    expect(patched.cleanup.provider).toBe('anthropic')
    expect(patched.cleanup.enabled).toBe(false)
    expect(parseSettings(serializeSettings(patched))).toEqual(patched)
  })

  it('never carries an API key', () => {
    // Whole words only: the `keyboard` settings are not keys.
    expect(serializeSettings(defaultMobileSettings())).not.toMatch(/\bkey\b|apiKey|secret|token/i)
  })

  it('hands the cleanup step only real instructions', () => {
    const settings = applySettingsPatch(defaultMobileSettings(), {
      preferences: [
        { id: 'a', text: '  ', scope: {} },
        { id: 'b', text: 'No emoji', scope: { category: 'work' } },
      ],
    })
    expect(cleanupSettings(settings).preferences.map((preference) => preference.id)).toEqual(['b'])
  })

  it('moves an older install off a retiring OpenAI model once, and remembers what it replaced', () => {
    const old = JSON.stringify({ onboardingCompleted: true, transcription: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-transcribe' } })
    const migrated = parseSettings(old)
    expect(migrated.transcription).toMatchObject({ model: 'gpt-transcribe', migratedFrom: 'gpt-4o-transcribe', retirementChecked: true })

    // Dismissing the note, or picking the old model again by hand, sticks.
    const dismissed = applySettingsPatch(migrated, { transcription: { migratedFrom: null, model: 'gpt-4o-transcribe' } })
    expect(parseSettings(serializeSettings(dismissed)).transcription).toMatchObject({ model: 'gpt-4o-transcribe', migratedFrom: null })
  })

  it('moves a custom server only when it is OpenAI itself', () => {
    const viaUrl = parseSettings(JSON.stringify({ transcription: { provider: 'custom', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' } }))
    expect(viaUrl.transcription).toMatchObject({ model: 'gpt-transcribe', migratedFrom: 'whisper-1' })
    const selfHosted = parseSettings(JSON.stringify({ transcription: { provider: 'custom', baseUrl: 'http://localhost:8000/v1', model: 'whisper-1' } }))
    expect(selfHosted.transcription).toMatchObject({ model: 'whisper-1', migratedFrom: null, retirementChecked: true })
  })

  it('leaves a fresh install alone', () => {
    expect(parseSettings(null).transcription).toMatchObject({ migratedFrom: null, retirementChecked: true })
  })

  it('never lets a keyboard session run open-ended', () => {
    // "Until I stop it" (null) from an older version becomes the hour; odd values are clamped.
    expect(parseSettings(JSON.stringify({ keyboard: { sessionMinutes: null } })).keyboard.sessionMinutes).toBe(MAX_SESSION_MINUTES)
    expect(parseSettings(JSON.stringify({ keyboard: { sessionMinutes: 600 } })).keyboard.sessionMinutes).toBe(60)
    expect(parseSettings(JSON.stringify({ keyboard: { sessionMinutes: 5 } })).keyboard.sessionMinutes).toBe(5)
    expect(SESSION_LENGTH_CHOICES.every((choice) => choice.minutes <= MAX_SESSION_MINUTES)).toBe(true)
  })
})
