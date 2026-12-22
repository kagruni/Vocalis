import type { AppCategory, DictionaryEntry, PolishPrompt, Settings, Snippet, StyleId, WritingPreference } from '@undertone/core/types'
import { SCHEMA_VERSION } from './contract'
import type { KeyboardSettings, MobileSettings } from '../settings'
import { visiblePolishPrompts } from '../writing'

/**
 * Everything the iOS keyboard needs from the app, in one file in the App Group container. The
 * keyboard never opens the database, so the dictionary and snippets travel here too. API keys
 * never do: the keyboard reads them from the shared Keychain group.
 *
 * Read by Swift (`KeyboardSnapshot` in native/UndertoneKit) for the parts the keyboard acts on,
 * and handed whole to the core bundle (core-bundle/entry.ts) for transcription and cleanup.
 */
export interface KeyboardSnapshot {
  version: number
  writtenAt: number
  userName: string
  language: string
  translateTo: string | null
  trailingSpace: boolean
  styles: Record<AppCategory, StyleId>
  preferences: WritingPreference[]
  transcription: Pick<Settings['transcription'], 'provider' | 'baseUrl' | 'model'>
  cleanup: Settings['cleanup']
  history: { enabled: boolean }
  dictionary: Pick<DictionaryEntry, 'id' | 'phrase' | 'replaceWith' | 'createdAt'>[]
  snippets: Pick<Snippet, 'id' | 'trigger' | 'expansion' | 'createdAt'>[]
  keyboard: KeyboardSettings
  /** The polish prompts to offer, in order (hidden ones left out). Added in phase 5; older snapshots lack it. */
  polish?: { prompts: Pick<PolishPrompt, 'id' | 'name' | 'instruction' | 'builtin'>[] }
  /**
   * The writing voice: the profile, whether dictations use it, and a few samples (capped) so
   * "My voice" works before a profile exists. Added in phase 5.
   */
  voice?: { profile: string; applyToDictation: boolean; samples: { scope: string; text: string }[] }
  engines: {
    /**
     * Engine A (the WebKit microphone in the keyboard). A build can switch it off without code
     * changes, from `extra.keyboard.inKeyboardCapture` in app.config.ts, if App Review objects.
     */
    inKeyboardAllowed: boolean
  }
}

export interface SnapshotInput {
  settings: MobileSettings
  dictionary: DictionaryEntry[]
  snippets: Snippet[]
  inKeyboardAllowed: boolean
  now: number
  /** Writing samples (voice and per-prompt examples), newest first. */
  samples?: { scope: string; text: string }[]
}

/** Snippets and dictionaries are small, but a runaway list should not blow the keyboard's memory. */
export const MAX_SNAPSHOT_ENTRIES = 2_000

/** Samples are only examples of a voice; this much text carries it (the polish prompt keeps 4,000 characters). */
export const MAX_SNAPSHOT_SAMPLE_CHARS = 8_000

function cappedSamples(samples: { scope: string; text: string }[]): { scope: string; text: string }[] {
  const kept: { scope: string; text: string }[] = []
  let used = 0
  for (const { scope, text } of samples) {
    const trimmed = text.trim()
    if (!trimmed || used + trimmed.length > MAX_SNAPSHOT_SAMPLE_CHARS) continue
    used += trimmed.length
    kept.push({ scope, text: trimmed })
  }
  return kept
}

export function buildKeyboardSnapshot({ settings, dictionary, snippets, inKeyboardAllowed, now, samples = [] }: SnapshotInput): KeyboardSnapshot {
  const { transcription, cleanup } = settings
  return {
    version: SCHEMA_VERSION,
    writtenAt: now,
    userName: settings.userName.trim(),
    language: settings.language,
    translateTo: settings.translateTo,
    trailingSpace: settings.trailingSpace,
    styles: { ...settings.styles },
    preferences: settings.preferences.filter((preference) => preference.text.trim() !== ''),
    transcription: { provider: transcription.provider, baseUrl: transcription.baseUrl, model: transcription.model },
    cleanup: { ...cleanup },
    history: { enabled: settings.history.enabled },
    dictionary: dictionary
      .slice(0, MAX_SNAPSHOT_ENTRIES)
      .map(({ id, phrase, replaceWith, createdAt }) => ({ id, phrase, replaceWith, createdAt })),
    snippets: snippets
      .slice(0, MAX_SNAPSHOT_ENTRIES)
      .map(({ id, trigger, expansion, createdAt }) => ({ id, trigger, expansion, createdAt })),
    keyboard: { ...settings.keyboard },
    polish: {
      prompts: visiblePolishPrompts(settings.polish.prompts).map(({ id, name, instruction, builtin }) => ({
        id,
        name,
        instruction,
        ...(builtin ? { builtin } : {}),
      })),
    },
    voice: { profile: settings.voice.profile.trim(), applyToDictation: settings.voice.applyToDictation, samples: cappedSamples(samples) },
    engines: { inKeyboardAllowed },
  }
}

/**
 * The snapshot without `writtenAt`, for deciding whether anything the keyboard reads changed.
 * The app rewrites the file (and wakes the keyboard) only when this differs.
 */
export function snapshotFingerprint(snapshot: KeyboardSnapshot): string {
  const { writtenAt: _writtenAt, ...rest } = snapshot
  return JSON.stringify(rest)
}

export function serializeSnapshot(snapshot: KeyboardSnapshot): string {
  return JSON.stringify(snapshot)
}
