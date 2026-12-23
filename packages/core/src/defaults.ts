import type {
  AppCategory,
  AudioRetention,
  CleanupProvider,
  DeepPartial,
  EditingStrength,
  Platform,
  PolishPrompt,
  Settings,
  ShortcutSettings,
  StyleId,
  TranscriptionProvider,
} from './types'
import { TRANSCRIPTION_PROVIDERS } from './providers/stt'
import { DEFAULT_STREAMING_DELAY } from './providers/stt/openai'

export const APP_NAME = 'Vocalis'

export interface TranscriptionPreset {
  label: string
  baseUrl: string
  model: string
  /** Environment variable consulted when no key has been saved in the app. */
  envKey: string | null
}

/**
 * Each speech-to-text provider's label, base URL, default model and key variable. Derived from
 * the provider modules (`providers/stt`), which carry the rest (model lists, streaming).
 */
export const TRANSCRIPTION_PRESETS: Record<TranscriptionProvider, TranscriptionPreset> = Object.fromEntries(
  Object.values(TRANSCRIPTION_PROVIDERS).map((module) => [
    module.id,
    { label: module.label, baseUrl: module.baseUrl, model: module.defaultModel, envKey: module.envKey },
  ]),
) as Record<TranscriptionProvider, TranscriptionPreset>

/** OpenAI's streaming transcription model, used for live dictation and meeting transcripts. */
export const DEFAULT_LIVE_MODEL = TRANSCRIPTION_PROVIDERS.openai.defaultLiveModel as string

export { DEFAULT_STREAMING_DELAY, STREAMING_DELAYS } from './providers/stt/openai'

export const CLEANUP_PROVIDER_LABELS: Record<CleanupProvider, string> = {
  anthropic: 'Claude (Anthropic)',
  openai: 'OpenAI',
  groq: 'Groq',
  mistral: 'Mistral',
  xai: 'xAI',
  'openai-compatible': 'OpenAI-compatible endpoint',
}

export const CLAUDE_MODELS: { id: string; label: string; note: string }[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Most capable' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Balanced' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest' },
]

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5'

export const STYLE_LABELS: Record<StyleId, { label: string; sample: string }> = {
  formal: {
    label: 'Formal',
    sample: 'Hi Sam, are you free for lunch tomorrow? Let me know what works.',
  },
  casual: {
    label: 'Casual',
    sample: 'Hey Sam, are you free for lunch tomorrow? Let me know what works',
  },
  veryCasual: {
    label: 'Very casual',
    sample: 'hey sam are you free for lunch tomorrow? let me know what works',
  },
  excited: {
    label: 'Excited',
    sample: 'Hey Sam! Are you free for lunch tomorrow? Let me know what works!',
  },
}

export const EDITING_STRENGTH_LABELS: Record<EditingStrength, { label: string; detail: string }> = {
  verbatim: { label: 'Verbatim', detail: 'Every word you said, with punctuation added. Nothing else changes.' },
  light: { label: 'Light', detail: 'Drops filler and false starts, fixes obvious slips. Your sentences stay as spoken.' },
  medium: { label: 'Medium', detail: 'Also smooths awkward phrasing and applies your corrections.' },
  heavy: { label: 'Heavy', detail: 'Free to reorder and restructure sentences so the text reads well.' },
}

/** The id of the built-in "My voice" polish prompt. */
export const MY_VOICE_PROMPT_ID = 'my-voice'

/** Rewrites text in the user's own voice; it uses the voice profile and the standing instructions. */
export const MY_VOICE_PROMPT: PolishPrompt = {
  id: MY_VOICE_PROMPT_ID,
  name: 'My voice',
  instruction:
    'Rewrite this so it sounds like I wrote it myself, following the description of my writing voice. Keep what it says.',
  shortcut: [],
  builtin: 'voice',
}

export const CATEGORY_LABELS: Record<AppCategory, { label: string; examples: string }> = {
  personal: { label: 'Personal messages', examples: 'Messages, WhatsApp, Telegram, Discord' },
  work: { label: 'Work messages', examples: 'Slack, Teams' },
  email: { label: 'Email', examples: 'Mail, Outlook, Superhuman' },
  other: { label: 'Everything else', examples: 'Documents, notes, browsers, editors' },
}

/**
 * Languages dictation can be set to (ISO 639-1), sorted by name: the 57 that OpenAI lists Whisper
 * as transcribing reliably, which the other providers cover as well or in part. A language a
 * provider does not support only weakens the hint; detection still works.
 */
export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'auto', label: 'Detect automatically' },
  { code: 'af', label: 'Afrikaans' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hy', label: 'Armenian' },
  { code: 'az', label: 'Azerbaijani' },
  { code: 'be', label: 'Belarusian' },
  { code: 'bs', label: 'Bosnian' },
  { code: 'bg', label: 'Bulgarian' },
  { code: 'ca', label: 'Catalan' },
  { code: 'zh', label: 'Chinese' },
  { code: 'hr', label: 'Croatian' },
  { code: 'cs', label: 'Czech' },
  { code: 'da', label: 'Danish' },
  { code: 'nl', label: 'Dutch' },
  { code: 'en', label: 'English' },
  { code: 'et', label: 'Estonian' },
  { code: 'fi', label: 'Finnish' },
  { code: 'fr', label: 'French' },
  { code: 'gl', label: 'Galician' },
  { code: 'de', label: 'German' },
  { code: 'el', label: 'Greek' },
  { code: 'he', label: 'Hebrew' },
  { code: 'hi', label: 'Hindi' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'is', label: 'Icelandic' },
  { code: 'id', label: 'Indonesian' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'kn', label: 'Kannada' },
  { code: 'kk', label: 'Kazakh' },
  { code: 'ko', label: 'Korean' },
  { code: 'lv', label: 'Latvian' },
  { code: 'lt', label: 'Lithuanian' },
  { code: 'mk', label: 'Macedonian' },
  { code: 'ms', label: 'Malay' },
  { code: 'mi', label: 'Maori' },
  { code: 'mr', label: 'Marathi' },
  { code: 'ne', label: 'Nepali' },
  { code: 'no', label: 'Norwegian' },
  { code: 'fa', label: 'Persian' },
  { code: 'pl', label: 'Polish' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ro', label: 'Romanian' },
  { code: 'ru', label: 'Russian' },
  { code: 'sr', label: 'Serbian' },
  { code: 'sk', label: 'Slovak' },
  { code: 'sl', label: 'Slovenian' },
  { code: 'es', label: 'Spanish' },
  { code: 'sw', label: 'Swahili' },
  { code: 'sv', label: 'Swedish' },
  { code: 'tl', label: 'Tagalog' },
  { code: 'ta', label: 'Tamil' },
  { code: 'th', label: 'Thai' },
  { code: 'tr', label: 'Turkish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'ur', label: 'Urdu' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'cy', label: 'Welsh' },
]

/**
 * Languages a live meeting transcript can be translated into (ISO 639-1), sorted by name in the
 * picker. Wider than `LANGUAGES`, which lists what dictation is tuned for: a translation only needs
 * the text model to write the language.
 */
export const TRANSLATION_LANGUAGES: { code: string; label: string }[] = [
  { code: 'af', label: 'Afrikaans' },
  { code: 'sq', label: 'Albanian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hy', label: 'Armenian' },
  { code: 'eu', label: 'Basque' },
  { code: 'bn', label: 'Bengali' },
  { code: 'bs', label: 'Bosnian' },
  { code: 'bg', label: 'Bulgarian' },
  { code: 'ca', label: 'Catalan' },
  { code: 'zh', label: 'Chinese' },
  { code: 'hr', label: 'Croatian' },
  { code: 'cs', label: 'Czech' },
  { code: 'da', label: 'Danish' },
  { code: 'nl', label: 'Dutch' },
  { code: 'en', label: 'English' },
  { code: 'et', label: 'Estonian' },
  { code: 'tl', label: 'Filipino' },
  { code: 'fi', label: 'Finnish' },
  { code: 'fr', label: 'French' },
  { code: 'gl', label: 'Galician' },
  { code: 'de', label: 'German' },
  { code: 'el', label: 'Greek' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'he', label: 'Hebrew' },
  { code: 'hi', label: 'Hindi' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'is', label: 'Icelandic' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ga', label: 'Irish' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ko', label: 'Korean' },
  { code: 'lv', label: 'Latvian' },
  { code: 'lt', label: 'Lithuanian' },
  { code: 'mk', label: 'Macedonian' },
  { code: 'ms', label: 'Malay' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'no', label: 'Norwegian' },
  { code: 'fa', label: 'Persian' },
  { code: 'pl', label: 'Polish' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ro', label: 'Romanian' },
  { code: 'ru', label: 'Russian' },
  { code: 'sr', label: 'Serbian' },
  { code: 'sk', label: 'Slovak' },
  { code: 'sl', label: 'Slovenian' },
  { code: 'es', label: 'Spanish' },
  { code: 'sw', label: 'Swahili' },
  { code: 'sv', label: 'Swedish' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'th', label: 'Thai' },
  { code: 'tr', label: 'Turkish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'ur', label: 'Urdu' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'cy', label: 'Welsh' },
]

/** Meeting audio is kept this long unless the user picks otherwise. */
export const DEFAULT_AUDIO_RETENTION_DAYS = 30

export const AUDIO_RETENTION_OPTIONS: { value: AudioRetention; label: string }[] = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 'forever', label: 'Forever' },
  { value: 'off', label: 'Do not keep audio' },
]

/** How many rewrite prompts can be saved, each with its own optional shortcut. */
export const MAX_POLISH_PROMPTS = 9

export const DEFAULT_POLISH_PROMPTS: PolishPrompt[] = [
  {
    id: 'polish',
    name: 'Polish',
    instruction:
      'Improve clarity and flow and fix grammar, spelling and punctuation. Keep the meaning, the tone and roughly the length.',
    shortcut: [],
  },
  {
    id: 'concise',
    name: 'Make concise',
    instruction: 'Say the same thing in fewer words. Cut repetition and filler, keep every fact and request.',
    shortcut: [],
  },
  {
    id: 'professional',
    name: 'More professional',
    instruction: 'Rewrite in a clear, courteous, professional tone without becoming stiff or longer than necessary.',
    shortcut: [],
  },
  MY_VOICE_PROMPT,
]

export function defaultShortcuts(platform: Platform): ShortcutSettings {
  // The hold chords are modifier-only on purpose: keystrokes are observed, not swallowed,
  // so any printable key in a chord would also be typed into the focused app.
  if (platform === 'darwin') {
    return {
      pushToTalk: ['AltRight'],
      handsFree: [],
      commandMode: ['AltRight', 'MetaRight'],
      pasteLast: ['ControlLeft', 'MetaLeft', 'KeyV'],
      cancel: ['Escape'],
      polish: ['ControlLeft', 'AltRight'],
      lens: ['AltRight', 'MetaLeft'],
      meetingRecorder: ['AltRight', 'ShiftRight'],
      fetchLinks: ['AltLeft', 'KeyK'],
    }
  }
  return {
    pushToTalk: ['ControlLeft', 'MetaLeft'],
    handsFree: [],
    commandMode: ['ControlLeft', 'MetaLeft', 'AltLeft'],
    pasteLast: ['ControlLeft', 'ShiftLeft', 'AltLeft', 'KeyV'],
    cancel: ['Escape'],
    polish: ['ControlLeft', 'MetaLeft', 'ShiftLeft'],
    // Every comfortable modifier chord is taken here; assign one in Settings to use it.
    lens: [],
    meetingRecorder: ['ControlLeft', 'AltLeft', 'ShiftLeft'],
    fetchLinks: ['AltLeft', 'KeyK'],
  }
}

export function defaultSettings(platform: Platform): Settings {
  return {
    onboardingCompleted: false,
    shortcuts: defaultShortcuts(platform),
    doubleTapHandsFree: true,
    audio: { deviceId: null, sounds: true, muteWhileDictating: true },
    language: 'auto',
    languages: [],
    transcription: {
      provider: 'openai',
      baseUrl: TRANSCRIPTION_PRESETS.openai.baseUrl,
      model: TRANSCRIPTION_PRESETS.openai.model,
      migratedFrom: null,
      retirementChecked: true,
      streaming: 'auto',
      liveModel: DEFAULT_LIVE_MODEL,
      delay: DEFAULT_STREAMING_DELAY,
    },
    cleanup: {
      enabled: true,
      meetings: true,
      provider: 'anthropic',
      model: DEFAULT_CLAUDE_MODEL,
      baseUrl: 'https://api.openai.com/v1',
    },
    styles: { personal: 'casual', work: 'casual', email: 'formal', other: 'formal' },
    preferences: [],
    editingStrength: 'medium',
    voice: { profile: '', applyToDictation: false },
    styleDetection: false,
    translateTo: null,
    paste: { restoreClipboard: true, trailingSpace: true, addFinalPeriod: true },
    pill: { showWhenIdle: true },
    history: { enabled: true, retentionDays: null },
    launchAtLogin: false,
    updates: { autoInstall: true, channel: 'stable' },
    polish: { prompts: DEFAULT_POLISH_PROMPTS.map((prompt) => ({ ...prompt, shortcut: [...prompt.shortcut] })) },
    meetings: {
      systemAudio: 'loopback',
      systemDeviceId: null,
      audioRetentionDays: DEFAULT_AUDIO_RETENTION_DAYS,
      granolaOfferDismissed: false,
    },
    calendar: { feeds: [], nudges: true },
    calls: {
      detect: true,
      autoStart: false,
      smartStop: false,
      ignoredApps: [],
      ignoredOffers: 0,
      acceptedOffers: 0,
      autoStartOffered: false,
      switchedOff: false,
    },
    speakers: { separate: 'openai', suggestNames: true, rememberVoices: false },
    links: { enabled: true, lookupTitles: true, modelLabels: false },
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Recursively overlays `patch` on `base`. Arrays and scalars replace; objects merge. */
export function mergeSettings<T>(base: T, patch: NoInfer<DeepPartial<T>> | undefined): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : patch) as T
  }
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    out[key] = key in base ? mergeSettings(base[key], value as never) : value
  }
  return out as T
}

/**
 * The one language transcription is told to expect: the language picked when there is exactly
 * one, otherwise `auto` (none picked, or several, where the speech model detects which).
 */
export function effectiveLanguage(languages: readonly string[]): string {
  return languages.length === 1 && languages[0] ? languages[0] : 'auto'
}

/** The settings patch for a new set of spoken languages: the list and the language derived from it. */
export function spokenLanguagesPatch(languages: readonly string[]): { languages: string[]; language: string } {
  const list = cleanLanguages(languages)
  return { languages: list, language: effectiveLanguage(list) }
}

function cleanLanguages(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const code = item.trim()
    if (code && code !== 'auto') seen.add(code)
  }
  return [...seen]
}

/**
 * Brings `languages` and `language` into agreement. Settings saved before `languages` existed
 * held one language (or `auto`) in `language`; that becomes the list. Returns the same object
 * when nothing changed.
 */
export function reconcileLanguages<T extends Pick<Settings, 'language' | 'languages'>>(settings: T): T {
  let languages = cleanLanguages(settings.languages)
  const language = typeof settings.language === 'string' ? settings.language.trim() : 'auto'
  if (languages.length === 0 && language && language !== 'auto') languages = [language]
  const effective = effectiveLanguage(languages)
  const same =
    Array.isArray(settings.languages) &&
    settings.languages.length === languages.length &&
    settings.languages.every((code, index) => code === languages[index]) &&
    settings.language === effective
  return same ? settings : { ...settings, languages, language: effective }
}
