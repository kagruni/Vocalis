import { buildVoiceProfilePrompt } from '../prompts/style'
import type { CompletionOptions, LanguageModel } from '../providers/languageModel'
import { countWords } from '../text'
import type { WritingSample } from '../types'

/** The scope of samples that describe the user's own voice, rather than one polish prompt's. */
export const VOICE_SCOPE = 'voice'

/** A sample shorter than this says too little about how someone writes. */
export const MIN_SAMPLE_WORDS = 30

/** Building a profile needs at least this many words of samples in total. */
export const MIN_PROFILE_WORDS = 150

/** Samples beyond this many words are not sent; the newest are kept. */
export const MAX_PROFILE_WORDS = 4000

/** The longest sample that can be added. A few shorter ones say more about a voice than one long one. */
export const MAX_SAMPLE_WORDS = 2000

/** Why a sample cannot be saved, or `null` when it can. */
export function sampleProblem(text: string): string | null {
  const words = countWords(text)
  if (words === 0) return 'Paste some of your own writing first'
  if (words < MIN_SAMPLE_WORDS) return `A sample needs at least ${MIN_SAMPLE_WORDS} words; this one has ${words}`
  if (words > MAX_SAMPLE_WORDS) {
    return `A sample can have at most ${grouped(MAX_SAMPLE_WORDS)} words; this one has ${grouped(words)}. Paste a shorter part.`
  }
  return null
}

/** 2000 as "2,000", without depending on `Intl`, which not every JavaScript engine the app runs on has in full. */
function grouped(count: number): string {
  return String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** How far the voice samples are from being enough to build a profile. */
export function profileReadiness(samples: readonly WritingSample[]): { words: number; ready: boolean; missing: number } {
  const words = samples.filter((sample) => sample.scope === VOICE_SCOPE).reduce((sum, sample) => sum + sample.wordCount, 0)
  return { words, ready: words >= MIN_PROFILE_WORDS, missing: Math.max(0, MIN_PROFILE_WORDS - words) }
}

/**
 * The newest voice samples that fit within {@link MAX_PROFILE_WORDS}, oldest first. A newest
 * sample that is too long on its own (saved before samples had a limit) is cut to fit.
 */
export function profileSamples(samples: readonly WritingSample[]): string[] {
  const voice = samples.filter((sample) => sample.scope === VOICE_SCOPE).sort((a, b) => b.createdAt - a.createdAt)
  const picked: string[] = []
  let words = 0
  for (const sample of voice) {
    if (words + sample.wordCount > MAX_PROFILE_WORDS) {
      if (words === 0) picked.push(firstWords(sample.text, MAX_PROFILE_WORDS))
      break
    }
    picked.push(sample.text)
    words += sample.wordCount
  }
  return picked.reverse()
}

/** The text up to the end of its `limit`th word, as {@link countWords} counts words. */
function firstWords(text: string, limit: number): string {
  let seen = 0
  for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)) {
    if (++seen === limit) return text.slice(0, match.index! + match[0].length)
  }
  return text
}

/**
 * Asks the cleanup model to describe the user's writing voice from their samples. Throws when
 * there are too few words or the model returns nothing, so the old profile is kept.
 */
export async function buildVoiceProfile(
  model: LanguageModel,
  samples: readonly WritingSample[],
  options: CompletionOptions = {},
): Promise<string> {
  const readiness = profileReadiness(samples)
  if (!readiness.ready) throw new Error(`Add ${readiness.missing} more words of samples to build a voice profile`)
  const profile = (await model.complete(buildVoiceProfilePrompt(profileSamples(samples)), { effort: 'medium', ...options })).trim()
  if (!profile) throw new Error('The model returned no description')
  return profile
}
