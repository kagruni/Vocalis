import { CATEGORY_LABELS, LANGUAGES } from '../defaults'
import type { AppCategory, PreferenceScope, WritingMode, WritingPreference } from '../types'

const CATEGORIES = Object.keys(CATEGORY_LABELS) as AppCategory[]
const MODES: WritingMode[] = ['dictation', 'writing']

function isCategory(value: unknown): value is AppCategory {
  return typeof value === 'string' && (CATEGORIES as string[]).includes(value)
}

/**
 * An ISO 639-1 code for a language given as a code (`de`, `de-AT`) or a name (`German`,
 * `german`, as some speech models report it). `null` when it is none of those.
 */
export function languageCode(value: string | null | undefined): string | null {
  const text = value?.trim().toLowerCase()
  if (!text || text === 'auto') return null
  const byName = LANGUAGES.find((language) => language.code !== 'auto' && language.label.toLowerCase() === text)
  if (byName) return byName.code
  const code = /^([a-z]{2})(?:[-_][a-z0-9]+)?$/.exec(text)?.[1]
  return code ?? null
}

/**
 * A preference's scope in the current shape. Settings saved before scopes became objects held
 * `'all'` or a kind of app; anything unreadable applies everywhere rather than being lost.
 */
export function normalizeScope(scope: unknown): PreferenceScope {
  if (scope === 'all' || scope === null || scope === undefined) return {}
  if (isCategory(scope)) return { category: scope }
  if (typeof scope !== 'object' || Array.isArray(scope)) return {}
  const fields = scope as Record<string, unknown>
  const next: PreferenceScope = {}
  if (isCategory(fields.category)) next.category = fields.category
  if (typeof fields.app === 'string' && fields.app.trim()) next.app = fields.app.trim()
  const language = typeof fields.language === 'string' ? languageCode(fields.language) : null
  if (language) next.language = language
  if (typeof fields.mode === 'string' && (MODES as string[]).includes(fields.mode)) next.mode = fields.mode as WritingMode
  return next
}

function sameScope(a: unknown, b: PreferenceScope): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Brings saved preferences to the current shape. Returns the same array when nothing changed. */
export function migratePreferences(preferences: readonly WritingPreference[]): WritingPreference[] {
  let changed = false
  const next = preferences.map((preference) => {
    const scope = normalizeScope(preference.scope)
    if (sameScope(preference.scope, scope)) return preference
    changed = true
    return { ...preference, scope }
  })
  return changed ? next : (preferences as WritingPreference[])
}

/** Where text is being written, as far as preference scopes care. */
export interface WritingSituation {
  category: AppCategory
  app: string | null
  bundleId: string | null
  /** An ISO 639-1 code, or anything {@link languageCode} reads; `null` when unknown. */
  language: string | null
  mode: WritingMode
}

/** Whether a preference with this scope applies here: every limit it sets must match. */
export function scopeApplies(scope: unknown, situation: WritingSituation): boolean {
  const normalized = normalizeScope(scope)
  if (normalized.category && normalized.category !== situation.category) return false
  if (normalized.mode && normalized.mode !== situation.mode) return false
  if (normalized.language && normalized.language !== languageCode(situation.language)) return false
  if (normalized.app) {
    const names = [situation.app, situation.bundleId].filter((value): value is string => !!value)
    if (!names.some((name) => appNameMatches(name, normalized.app!))) return false
  }
  return true
}

/**
 * Whether an app name or bundle id is the app a rule names. The match is case-insensitive and
 * on whole words: "Outlook" matches "Microsoft Outlook" and "Mail" matches "com.apple.mail", but
 * "Mail" does not match "Gmail — Chrome". An exact match alone would miss the first two, which
 * is how people and the model name apps; a plain substring match would catch the last one. A
 * word is a run of letters and digits, so dots, dashes and spaces all separate words.
 */
export function appNameMatches(name: string, wanted: string): boolean {
  const haystack = name.toLowerCase()
  const needle = wanted.trim().toLowerCase()
  if (!needle) return false
  const isWordChar = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}]/u.test(char)
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    const before = haystack[at - 1]
    const after = haystack[at + needle.length]
    // A boundary is only needed where the wanted name itself starts or ends with a letter or digit.
    const startsClean = !isWordChar(needle[0]) || !isWordChar(before)
    const endsClean = !isWordChar(needle[needle.length - 1]) || !isWordChar(after)
    if (startsClean && endsClean) return true
  }
  return false
}

/** The texts of the non-empty preferences that apply here, in their saved order. */
export function applicablePreferences(preferences: readonly WritingPreference[], situation: WritingSituation): string[] {
  return preferences
    .filter((preference) => preference.text.trim() !== '' && scopeApplies(preference.scope, situation))
    .map((preference) => preference.text.trim())
}

export type ScopeField = keyof PreferenceScope

/** A scope as chips for display, in a fixed order: kind of app, app, language, mode. */
export function scopeChips(scope: unknown): { field: ScopeField; label: string }[] {
  const normalized = normalizeScope(scope)
  const chips: { field: ScopeField; label: string }[] = []
  if (normalized.category) chips.push({ field: 'category', label: CATEGORY_LABELS[normalized.category].label })
  if (normalized.app) chips.push({ field: 'app', label: normalized.app })
  if (normalized.language) {
    const name = LANGUAGES.find((language) => language.code === normalized.language)?.label
    chips.push({ field: 'language', label: name ?? normalized.language.toUpperCase() })
  }
  if (normalized.mode) chips.push({ field: 'mode', label: normalized.mode === 'dictation' ? 'Dictation' : 'Rewrites' })
  return chips
}

/** The scope without one of its limits. */
export function withoutScopeField(scope: unknown, field: ScopeField): PreferenceScope {
  const { [field]: _removed, ...rest } = normalizeScope(scope)
  return rest
}
