// Keeping a dictation in one of the languages the user speaks. With several picked, the speech
// model is left to detect which one it hears, and now and then it lands on another (Dutch for
// German, or Korean for a mumble); these decide when that happened and which re-hearing to keep.

import type { Transcription } from '../providers/stt/types'
import { languageCode } from '../style/scope'

/** Writing systems told apart in a transcript. Latin is everyone's: names, brands and code. */
const SCRIPTS = [
  'Cyrillic',
  'Greek',
  'Arabic',
  'Hebrew',
  'Han',
  'Hiragana',
  'Katakana',
  'Hangul',
  'Thai',
  'Devanagari',
  'Armenian',
  'Georgian',
  'Kannada',
  'Tamil',
  'Bengali',
] as const
type Script = (typeof SCRIPTS)[number]

const SCRIPT_PATTERNS: [Script, RegExp][] = SCRIPTS.map((script) => [script, new RegExp(`\\p{Script=${script}}`, 'u')])

/** The scripts each language is written in, besides Latin. Languages not listed use Latin alone. */
const LANGUAGE_SCRIPTS: Record<string, Script[]> = {
  ar: ['Arabic'],
  fa: ['Arabic'],
  ur: ['Arabic'],
  he: ['Hebrew'],
  be: ['Cyrillic'],
  bg: ['Cyrillic'],
  kk: ['Cyrillic'],
  mk: ['Cyrillic'],
  ru: ['Cyrillic'],
  sr: ['Cyrillic'],
  uk: ['Cyrillic'],
  el: ['Greek'],
  zh: ['Han'],
  ja: ['Han', 'Hiragana', 'Katakana'],
  ko: ['Hangul', 'Han'],
  th: ['Thai'],
  hi: ['Devanagari'],
  mr: ['Devanagari'],
  ne: ['Devanagari'],
  hy: ['Armenian'],
  ka: ['Georgian'],
  kn: ['Kannada'],
  ta: ['Tamil'],
  bn: ['Bengali'],
}

/**
 * The script most of the transcript's letters are written in, when it is one only some languages
 * use (Latin never counts: any language borrows Latin names). `null` for Latin or a mix.
 */
function mainScript(text: string): Script | null {
  const counts = new Map<Script, number>()
  let letters = 0
  for (const char of text) {
    if (!/\p{L}/u.test(char)) continue
    letters++
    const script = SCRIPT_PATTERNS.find(([, pattern]) => pattern.test(char))?.[0]
    if (script) counts.set(script, (counts.get(script) ?? 0) + 1)
  }
  for (const [script, count] of counts) if (count > letters / 2) return script
  return null
}

/** Whether a few letters use a writing system none of the picked languages use. */
function hasOutsideScript(text: string, allowed: ReadonlySet<Script>): boolean {
  let outside = 0
  for (const char of text) {
    const script = SCRIPT_PATTERNS.find(([, pattern]) => pattern.test(char))?.[0]
    if (script && !allowed.has(script) && ++outside >= 3) return true
  }
  return false
}

/**
 * Whether a transcript should be heard again with one of the user's languages forced: one or more
 * are picked, and what came back is none of them. Either the speech model says it heard another
 * language (most likely a misdetection, such as Dutch for German), or the text is written in a
 * script none of them use (Korean letters for an English and German speaker). A few stray letters
 * in a mixed transcript count too. A language the model does not name is otherwise given the
 * benefit of the doubt.
 */
export function heardOutsideLanguages(heard: Transcription, languages: readonly string[]): boolean {
  if (languages.length === 0 || !heard.text.trim()) return false
  const picked = languages.map((code) => languageCode(code)).filter((code): code is string => !!code)
  const allowed = new Set(picked.flatMap((code) => LANGUAGE_SCRIPTS[code] ?? []))
  if (hasOutsideScript(heard.text, allowed)) return true
  const script = mainScript(heard.text)
  if (script && !allowed.has(script)) return true

  const said = heard.language?.trim().toLowerCase() ?? ''
  if (!said) return false
  const detected = languageCode(said)
  if (detected) return !picked.includes(detected)
  // A language named in full (Whisper says `english`) that is not on Vocalis's list, which has
  // every language that can be picked: not one of the user's. An unreadable value proves nothing.
  return /^[a-z][a-z ]{2,}$/.test(said)
}

/** The most languages heard again at once when a dictation lands outside the user's ones. */
export const MAX_LANGUAGES_TO_RETRY = 6

/**
 * Picks between the same recording heard once per language: the one the model was surest of
 * when it says how sure it was for every one, otherwise the first language that gave any text
 * (the user's languages are in their order of preference).
 */
export function likeliestHearing<T extends { heard: Transcription }>(hearings: readonly T[]): T | null {
  const usable = hearings.filter((hearing) => hearing.heard.text.trim())
  if (usable.length === 0) return null
  const sure = usable.every((hearing) => typeof hearing.heard.confidence === 'number')
  if (!sure) return usable[0] ?? null
  return usable.reduce((best, hearing) => ((hearing.heard.confidence as number) > (best.heard.confidence as number) ? hearing : best))
}
