import type { DictionaryEntry, Snippet } from '../types'

export function countWords(text: string): number {
  const words = text.trim().match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)
  return words ? words.length : 0
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Matches `phrase` as whole words, case-insensitively, tolerating any run of whitespace
 * where the phrase has a space. Unicode-aware so it works beyond ASCII.
 */
function phrasePattern(phrase: string): RegExp | null {
  const words = phrase.trim().split(/\s+/).filter(Boolean).map(escapeRegExp)
  if (words.length === 0) return null
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu')
}

/** Tidies a raw transcript when no language model is available to do it properly. */
export function basicCleanup(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Dictionary terms worth telling the speech and language models about. */
export function vocabularyTerms(dictionary: DictionaryEntry[]): string[] {
  const terms = new Set<string>()
  for (const entry of dictionary) {
    const term = (entry.replaceWith ?? entry.phrase).trim()
    if (term) terms.add(term)
  }
  return [...terms]
}

/** Rewrites every misheard `phrase` to its `replaceWith`. Longer phrases win over shorter ones. */
export function applyReplacements(text: string, dictionary: DictionaryEntry[]): string {
  const rules = dictionary
    .filter((entry) => entry.replaceWith !== null && entry.phrase.trim() !== '')
    .sort((a, b) => b.phrase.length - a.phrase.length)
  let out = text
  for (const rule of rules) {
    const pattern = phrasePattern(rule.phrase)
    if (!pattern) continue
    const replacement = rule.replaceWith ?? ''
    out = out.replace(pattern, () => replacement)
  }
  return out
}

/**
 * Swaps spoken cues for their saved text. A dictation that is nothing but the cue becomes
 * exactly the expansion; a cue inside a longer sentence is replaced in place.
 */
export function expandSnippets(text: string, snippets: Snippet[]): string {
  const usable = snippets
    .filter((snippet) => snippet.trigger.trim() !== '')
    .sort((a, b) => b.trigger.length - a.trigger.length)

  const bare = text.replace(/^[\s"'“”‘’]+|[\s"'“”‘’.,!?;:…]+$/gu, '')
  for (const snippet of usable) {
    const pattern = phrasePattern(snippet.trigger)
    if (!pattern) continue
    const match = pattern.exec(bare)
    if (match && match.index === 0 && match[0].length === bare.length) return snippet.expansion
  }

  let out = text
  for (const snippet of usable) {
    const pattern = phrasePattern(snippet.trigger)
    if (!pattern) continue
    out = out.replace(pattern, () => snippet.expansion)
  }
  return out
}

/** Final touch before the text is typed into the app. */
export function finalizeForPaste(text: string, options: { trailingSpace: boolean; addFinalPeriod?: boolean }): string {
  let trimmed = text.trim()
  if (!trimmed) return ''
  if (options.addFinalPeriod === false && /[^.]\.$/u.test(trimmed)) trimmed = trimmed.slice(0, -1).trimEnd()
  // A trailing space lets consecutive dictations join up; never add one after a line break.
  return options.trailingSpace && !/\n$/.test(text) ? `${trimmed} ` : trimmed
}

/** A model returning far more text than was spoken has started answering instead of transcribing. */
export function looksLikeRunaway(input: string, output: string): boolean {
  if (!output.trim()) return true
  return output.length > input.length * 3 + 200
}

/** A term reduced to its letters and digits, lowercased: `EASY CLI` and `Easy CLI` are both `easycli`. */
function termKey(term: string): string {
  return term.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Whether `a` and `b` differ by at most one inserted, deleted or changed character. */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
      continue
    }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else {
      i++
      j++
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

/** The fewest glossary terms a sentence must repeat before it counts as an echo of the prompt. */
const MIN_ECHOED_TERMS = 3

/**
 * Whether a sentence is nothing but a comma-separated list of glossary terms, like
 * `EASY CLI, infisical, Inboxkit, Tailscale`. One later one-word item that is not a term is
 * tolerated (the echo is sometimes misheard), as are near-misses of longer terms (`Iinboxkit`).
 */
function isGlossaryList(sentence: string, keys: ReadonlySet<string>): boolean {
  const items = sentence
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’.!?…]+$/gu, '')
    .split(/\s*[,;]\s*/)
    .filter(Boolean)
  if (items.length < MIN_ECHOED_TERMS) return false
  let misses = 0
  for (const [index, item] of items.entries()) {
    const words = item.split(/\s+/).length
    if (words > 4) return false
    const key = termKey(item)
    if (!key) return false
    if (keys.has(key) || (key.length >= 5 && [...keys].some((term) => term.length >= 5 && withinOneEdit(key, term)))) continue
    // A list that opens with something else ("I use codex, …") is the speaker's own sentence.
    if (index === 0 || words > 1 || ++misses > 1) return false
  }
  return items.length - misses >= MIN_ECHOED_TERMS
}

/**
 * Removes the glossary when the speech model has repeated it back. Whisper-style models read the
 * `prompt` as words spoken just before the recording, and near silence they sometimes "continue"
 * it, so a dictation ends in (or is nothing but) a list of the user's dictionary terms. Only a
 * whole leading or trailing sentence that is such a list is dropped; terms used inside a real
 * sentence are left alone.
 */
export function stripVocabularyEcho(text: string, vocabulary: readonly string[]): string {
  const keys = new Set(vocabulary.map(termKey).filter(Boolean))
  if (keys.size < MIN_ECHOED_TERMS || !text.trim()) return text
  // Each sentence as [from, to) offsets into the trimmed text, so what is kept keeps its spacing.
  const trimmed = text.trim()
  const spans: [number, number][] = []
  let from = 0
  for (const gap of trimmed.matchAll(/(?<=[.!?…])\s+|\s*\n+\s*/g)) {
    spans.push([from, gap.index])
    from = gap.index + gap[0].length
  }
  spans.push([from, trimmed.length])
  const sentence = ([a, b]: [number, number]) => trimmed.slice(a, b)
  let start = 0
  let end = spans.length
  while (start < end && isGlossaryList(sentence(spans[start]!), keys)) start++
  while (end > start && isGlossaryList(sentence(spans[end - 1]!), keys)) end--
  if (start === 0 && end === spans.length) return text
  return start === end ? '' : trimmed.slice(spans[start]![0], spans[end - 1]![1])
}
