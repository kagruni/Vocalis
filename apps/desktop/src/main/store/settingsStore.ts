import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { MY_VOICE_PROMPT, defaultSettings, mergeSettings, reconcileLanguages } from '@undertone/core/defaults'
import { normalizeAudioRetention } from '@undertone/core/meetings'
import { CHAT_PROVIDERS, CHAT_PROVIDER_IDS, migrateChatModel, migrateTranscriptionModel } from '@undertone/core/providers'
import { migratePreferences } from '@undertone/core/style'
import type { DeepPartial, Settings } from '@undertone/core/types'

/** Writes via a temp file so a crash mid-write cannot leave a truncated file behind. */
export function writeFileAtomic(path: string, contents: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, contents, { mode })
  renameSync(temp, path)
}

export function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** User preferences, kept as a JSON file and always read back over the current defaults. */
export class SettingsStore {
  private settings: Settings
  private readonly listeners = new Set<(settings: Settings) => void>()

  constructor(
    private readonly path: string,
    platform: NodeJS.Platform,
  ) {
    const saved = readJson(path) as DeepPartial<Settings> | undefined
    this.settings = mergeSettings(defaultSettings(platform), saved)
    // A fresh install starts on current models. A file saved before the check existed has not
    // been looked at yet, whatever the defaults say.
    if (saved && saved.transcription?.retirementChecked !== true) {
      this.settings = mergeSettings(this.settings, { transcription: { retirementChecked: false } })
    }
    // Dictation and meetings used to share one switch; meetings start out where it was left.
    if (saved && saved.cleanup?.meetings === undefined) {
      this.settings = mergeSettings(this.settings, { cleanup: { meetings: this.settings.cleanup.enabled } })
    }
    const migrated = migrateSettings(this.settings)
    if (migrated !== this.settings) {
      this.settings = migrated
      writeFileAtomic(this.path, JSON.stringify(this.settings, null, 2))
    }
  }

  get(): Settings {
    return this.settings
  }

  update(patch: DeepPartial<Settings>): Settings {
    this.settings = mergeSettings(this.settings, patch)
    writeFileAtomic(this.path, JSON.stringify(this.settings, null, 2))
    for (const listener of this.listeners) listener(this.settings)
    return this.settings
  }

  onChange(listener: (settings: Settings) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

/**
 * Brings settings saved by an older version up to date. Returns the same object when nothing
 * changed.
 */
export function migrateSettings(settings: Settings): Settings {
  let next = settings
  // Older desktop versions represented hosted chat services as a generic OpenAI-compatible
  // endpoint. Keep their model and move only URLs that unambiguously belong to a known provider.
  if (settings.cleanup.provider === 'openai-compatible') {
    const origin = urlOrigin(settings.cleanup.baseUrl)
    const provider = origin && CHAT_PROVIDER_IDS.find((id) => urlOrigin(CHAT_PROVIDERS[id].baseUrl) === origin)
    if (provider) {
      const info = CHAT_PROVIDERS[provider]
      next = mergeSettings(next, { cleanup: { provider, baseUrl: info.baseUrl } })
    }
  }
  const replacement = migrateChatModel(next.cleanup.provider, next.cleanup.model)
  if (replacement) next = mergeSettings(next, { cleanup: { model: replacement } })
  if (next.cleanup.provider === 'xai' && urlOrigin(next.cleanup.baseUrl) === 'https://api.x.ai') {
    next = mergeSettings(next, { cleanup: { baseUrl: CHAT_PROVIDERS.xai.baseUrl } })
  }
  if (next.transcription.provider === 'xai' && urlOrigin(next.transcription.baseUrl) === 'https://api.x.ai') {
    next = mergeSettings(next, { transcription: { baseUrl: 'https://api.grok.com/v1' } })
  }
  // OpenAI shuts its older transcription models down; move to the current one and say why.
  // This runs once per install: a model chosen by hand afterwards is the user's call.
  if (!settings.transcription.retirementChecked) {
    const transcription = migrateTranscriptionModel(settings.transcription)
    next = mergeSettings(next, {
      transcription: transcription
        ? { model: transcription.model, migratedFrom: transcription.replaced, retirementChecked: true }
        : { retirementChecked: true },
    })
  }
  // Anything other than a number of days, `forever` or `off` (a hand-edited file, a bad patch)
  // must never be read as "delete everything now".
  const retention = normalizeAudioRetention(next.meetings.audioRetentionDays)
  if (retention !== next.meetings.audioRetentionDays) {
    next = mergeSettings(next, { meetings: { audioRetentionDays: retention } })
  }
  // Preference scopes used to be `'all'` or a kind of app; they are objects now.
  const preferences = migratePreferences(next.preferences)
  if (preferences !== next.preferences) next = { ...next, preferences }
  // Settings saved before several languages could be picked held one in `language`; it becomes
  // the list, and `language` always follows the list.
  next = reconcileLanguages(next)
  // The built-in "My voice" prompt can be hidden but not deleted, so an install without it
  // predates it (or lost it to a hand-edited file).
  if (!next.polish.prompts.some((prompt) => prompt.builtin === 'voice')) {
    next = { ...next, polish: { ...next.polish, prompts: [...next.polish.prompts, { ...MY_VOICE_PROMPT, shortcut: [] }] } }
  }
  return next
}

function urlOrigin(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}
