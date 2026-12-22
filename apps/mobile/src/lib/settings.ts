import { DEFAULT_CLAUDE_MODEL, DEFAULT_POLISH_PROMPTS, MAX_POLISH_PROMPTS, MY_VOICE_PROMPT_ID, TRANSCRIPTION_PRESETS, mergeSettings } from '@undertone/core/defaults'
import { CURRENT_OPENAI_TRANSCRIPTION_MODEL, TRANSCRIPTION_RETIREMENT_DATE, isOpenAITranscription, isRetiringTranscriptionModel, migrateTranscriptionModel } from '@undertone/core/providers'
import type { CleanupSettings } from '@undertone/core/dictation'
import type { AppCategory, DeepPartial, PolishPrompt, Settings, StyleId, WritingPreference } from '@undertone/core/types'
import { t } from '../i18n'

export type Appearance = 'system' | 'light' | 'dark'

/** A user's choice of style category for one app, overriding the automatic one. */
export interface AppStyleOverride {
  /** Android package name (the only platform that knows the app). */
  packageName: string
  label: string
  category: AppCategory
}

/**
 * How the iOS keyboard records: `inKeyboard` is engine A (WebKit
 * microphone in the keyboard), `session` engine B (a background session in the app), `app`
 * engine C (the keyboard opens the app to record). `auto` tries them in that order.
 */
export type KeyboardEngine = 'auto' | 'inKeyboard' | 'session' | 'app'

/** Settings only the iOS keyboard reads; they reach it through the keyboard snapshot. */
export interface KeyboardSettings {
  engine: KeyboardEngine
  /**
   * How long a background session stays ready after it starts, at most `MAX_SESSION_MINUTES`.
   * Until the session shows in a Live Activity, it never runs open-ended (App Review).
   */
  sessionMinutes: number
  /** Key clicks (the system's keyboard click sound). */
  sounds: boolean
  haptics: boolean
  /** Plain text fields say nothing about the app, so they use this category's style. */
  defaultCategory: AppCategory
  autoCapitalize: boolean
  /** Two spaces type a full stop. */
  doubleSpacePeriod: boolean
}

/**
 * Everything the phone remembers about how the user wants to work. A subset of the desktop
 * settings with the same shapes where they overlap, plus what only a phone needs. Stored as JSON
 * in the shared container so the keyboard can read it later; API keys are never in here.
 */
export interface MobileSettings {
  onboardingCompleted: boolean
  /** Used in cleanup so the name is always spelt right. */
  userName: string
  /** `auto`, or an ISO 639-1 code. */
  language: string
  transcription: Settings['transcription']
  cleanup: Settings['cleanup']
  styles: Record<AppCategory, StyleId>
  /**
   * The kind of app an in-app dictation is meant for. The app can't see where the text will be
   * pasted, so the user says once; the keyboard and bubble will know it per field.
   */
  appDictationCategory: AppCategory
  /**
   * Per-app categories the user chose, for the Android bubble and keyboard, which know the app
   * from its package name. Apps not listed are categorised automatically. An array, so a patch
   * replaces it whole and an entry can be removed.
   */
  appStyles: AppStyleOverride[]
  preferences: WritingPreference[]
  translateTo: string | null
  /** Add a space after the text, so consecutive pastes join up. */
  trailingSpace: boolean
  history: {
    /** Off means "never store data locally": only word counts are kept, for the stats. */
    enabled: boolean
    /** `null` keeps entries forever. */
    retentionDays: number | null
  }
  feedback: {
    haptics: boolean
  }
  appearance: Appearance
  keyboard: KeyboardSettings
  /** Saved rewrite prompts, offered by Polish in the app, the keyboards and the bubble. Shortcuts are desktop-only and stay empty. */
  polish: {
    prompts: PolishPrompt[]
  }
  /** The user's own writing voice, for the "My voice" prompt and, when switched on, every dictation. */
  voice: {
    /** A short description of how the user writes; empty until built or typed. */
    profile: string
    /** Fold the profile into every dictation's cleanup. */
    applyToDictation: boolean
  }
  /** The Notetaker. */
  meetings: {
    /** Name and file meetings under the calendar event happening when they start. */
    calendar: boolean
    /** A "Take notes?" notification when an in-person event starts. Needs `calendar`. */
    eventReminders: boolean
    /**
     * Tell the voices in the room apart once a meeting ends, by sending its recording to OpenAI's
     * speaker-labelling model with the speech-to-text key. `null` (never chosen) is on when the
     * speech service is OpenAI and off otherwise.
     */
    separateSpeakers: boolean | null
  }
}

export function defaultMobileSettings(): MobileSettings {
  return {
    onboardingCompleted: false,
    userName: '',
    language: 'auto',
    transcription: {
      provider: 'openai',
      baseUrl: TRANSCRIPTION_PRESETS.openai.baseUrl,
      model: TRANSCRIPTION_PRESETS.openai.model,
      migratedFrom: null,
      // A fresh install starts on current models.
      retirementChecked: true,
    },
    cleanup: {
      enabled: true,
      provider: 'anthropic',
      model: DEFAULT_CLAUDE_MODEL,
      baseUrl: 'https://api.openai.com/v1',
    },
    styles: { personal: 'casual', work: 'casual', email: 'formal', other: 'formal' },
    appDictationCategory: 'other',
    appStyles: [],
    preferences: [],
    translateTo: null,
    trailingSpace: false,
    history: { enabled: true, retentionDays: null },
    feedback: { haptics: true },
    appearance: 'system',
    keyboard: {
      engine: 'auto',
      sessionMinutes: 15,
      sounds: true,
      haptics: true,
      defaultCategory: 'personal',
      autoCapitalize: true,
      doubleSpacePeriod: true,
    },
    polish: { prompts: DEFAULT_POLISH_PROMPTS.map((prompt) => ({ ...prompt, shortcut: [] })) },
    voice: { profile: '', applyToDictation: false },
    meetings: { calendar: false, eventReminders: false, separateSpeakers: null },
  }
}

export type SettingsPatch = DeepPartial<MobileSettings>

export function applySettingsPatch(settings: MobileSettings, patch: SettingsPatch): MobileSettings {
  return mergeSettings(settings, patch)
}

/**
 * Reads stored settings over today's defaults, so settings added in a later version get their
 * defaults and a damaged file costs the user their settings but never the app.
 */
export function parseSettings(json: string | null): MobileSettings {
  const defaults = defaultMobileSettings()
  if (!json) return defaults
  try {
    const stored: unknown = JSON.parse(json)
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return defaults
    const saved = stored as SettingsPatch
    const merged = mergeSettings(defaults, saved)
    // Older versions offered "until I stop it" (null); sessions now end within the hour.
    const settings = mergeSettings(merged, {
      keyboard: { sessionMinutes: sessionLength(merged.keyboard.sessionMinutes) },
      polish: { prompts: polishPrompts(merged.polish.prompts) },
    })
    // A file saved before the check existed has not been looked at yet, whatever the defaults say.
    return saved.transcription?.retirementChecked === true ? settings : retireTranscriptionModel(settings)
  } catch {
    return defaults
  }
}

/**
 * OpenAI shuts its older transcription models down; moves an OpenAI user (by preset or by a
 * custom URL pointing there) to the current one and remembers what it replaced so Home can say
 * why. Runs once per install: a model picked by hand afterwards is the user's call.
 */
export function retireTranscriptionModel(settings: MobileSettings): MobileSettings {
  const migrated = migrateTranscriptionModel(settings.transcription)
  return mergeSettings(settings, {
    transcription: migrated ? { model: migrated.model, migratedFrom: migrated.replaced, retirementChecked: true } : { retirementChecked: true },
  })
}

/** The shutdown date of OpenAI's older transcription models, e.g. "26 February 2027". */
export function transcriptionRetirementDay(): string {
  return new Date(`${TRANSCRIPTION_RETIREMENT_DATE}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
}

/**
 * A warning for a model OpenAI is shutting down, when these settings use OpenAI's own service.
 * A self-hosted server may call its model whisper-1 and keep it.
 */
export function transcriptionRetirementWarning(transcription: MobileSettings['transcription']): string | null {
  if (!isOpenAITranscription(transcription) || !isRetiringTranscriptionModel(transcription.model)) return null
  return `OpenAI shuts this model down on ${transcriptionRetirementDay()}. Use ${CURRENT_OPENAI_TRANSCRIPTION_MODEL} instead.`
}

export function serializeSettings(settings: MobileSettings): string {
  return JSON.stringify(settings, null, 2)
}

/** The parts of the settings the shared cleanup step reads. */
export function cleanupSettings(settings: MobileSettings): CleanupSettings {
  return {
    styles: settings.styles,
    language: settings.language,
    preferences: settings.preferences.filter((preference) => preference.text.trim() !== ''),
    translateTo: settings.translateTo,
    trailingSpace: settings.trailingSpace,
    voiceProfile: settings.voice.applyToDictation ? settings.voice.profile.trim() || null : null,
  }
}

/**
 * Stored polish prompts made valid: well-formed entries only, ids unique, at most
 * `MAX_POLISH_PROMPTS`, and the built-in "My voice" always present (it can be hidden, not deleted).
 */
export function polishPrompts(value: unknown): PolishPrompt[] {
  const list = Array.isArray(value) ? value : []
  const seen = new Set<string>()
  const prompts: PolishPrompt[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const raw = item as Partial<PolishPrompt>
    if (typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue
    if (typeof raw.name !== 'string' || typeof raw.instruction !== 'string') continue
    seen.add(raw.id)
    prompts.push({
      id: raw.id,
      name: raw.name,
      instruction: raw.instruction,
      shortcut: [],
      ...(raw.builtin === 'voice' || raw.id === MY_VOICE_PROMPT_ID ? { builtin: 'voice' as const } : {}),
      ...(raw.hidden === true ? { hidden: true } : {}),
    })
  }
  if (!seen.has(MY_VOICE_PROMPT_ID)) {
    const voice = DEFAULT_POLISH_PROMPTS.find((prompt) => prompt.id === MY_VOICE_PROMPT_ID)
    if (voice) prompts.push({ ...voice, shortcut: [] })
  }
  // Over the limit, user prompts give way before the built-in one.
  for (let index = prompts.length - 1; index >= 0 && prompts.length > MAX_POLISH_PROMPTS; index--) {
    if (prompts[index]?.builtin !== 'voice') prompts.splice(index, 1)
  }
  return prompts
}

/** The longest a background session runs (`SessionLength.maxMinutes` in Swift). */
export const MAX_SESSION_MINUTES = 60

/** A stored session length made valid: whole minutes from 1 to the maximum; missing means the maximum. */
export function sessionLength(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MAX_SESSION_MINUTES
  return Math.min(MAX_SESSION_MINUTES, Math.max(1, Math.round(value)))
}

export const SESSION_LENGTH_CHOICES: { minutes: number; label: string }[] = [
  { minutes: 5, label: t('choices.minutes5') },
  { minutes: 15, label: t('choices.minutes15') },
  { minutes: 60, label: t('choices.hour1') },
]

export const RETENTION_CHOICES: { days: number | null; label: string }[] = [
  { days: null, label: t('choices.forever') },
  { days: 365, label: t('choices.year1') },
  { days: 90, label: t('choices.days90') },
  { days: 30, label: t('choices.days30') },
  { days: 7, label: t('choices.days7') },
]
