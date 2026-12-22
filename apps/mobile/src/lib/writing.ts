// Command mode, polish and screen questions on the phone: the same prompts as desktop
// (@undertone/core/prompts), wired to the phone's settings. Shared by in-app writing, the Android
// bubble and keyboard (through the headless task) and the iOS keyboard and share extension
// (through the core bundle), so it must stay free of React Native and of browser globals the
// keyboard's JavaScriptCore context lacks (`URL`, `TextEncoder`…).

import { buildCommandPrompt, buildLensPrompt, buildPolishPrompt } from '@undertone/core/prompts'
import { ProviderError, type LanguageModel } from '@undertone/core/providers'
import { VOICE_SCOPE, applicablePreferences, describeSavedRule, parseCommandAnswer } from '@undertone/core/style'
import { countWords } from '@undertone/core/text'
import type { AppCategory, AppContext, PolishPrompt, PreferenceScope, ScreenImage, WritingPreference } from '@undertone/core/types'

/** More than this is a document, not a message; rewriting it in one go is slow and error-prone (as on desktop). */
export const MAX_POLISH_WORDS = 3000

/** What the user has taught the app about their writing, as polish and command mode use it. */
export interface WritingStyle {
  /** The voice profile; empty when none was built or typed. */
  profile: string
  preferences: WritingPreference[]
  /** Samples of the user's writing: `voice` ones feed "My voice", a prompt id marks examples for that prompt. */
  samples: { scope: string; text: string }[]
}

/** A standing rule spoken in command mode, ready to save. */
export interface SpokenRule {
  text: string
  scope: PreferenceScope
  /** Parts of the scope that could not be read; the rule then applies more widely. */
  unread: string[]
  /** The confirmation to show, e.g. "Saved: no exclamation marks · Email". */
  message: string
}

export type CommandResult = { kind: 'text'; text: string } | { kind: 'rule'; rule: SpokenRule }

/** Prompts offered in menus: the saved ones not hidden, in order. */
export function visiblePolishPrompts(prompts: readonly PolishPrompt[]): PolishPrompt[] {
  return prompts.filter((prompt) => !prompt.hidden && prompt.instruction.trim() !== '' && prompt.name.trim() !== '')
}

/** The prompt with [id], or the first visible one when [id] is null or unknown. */
export function findPolishPrompt(prompts: readonly PolishPrompt[], id: string | null | undefined): PolishPrompt | null {
  return (id ? prompts.find((prompt) => prompt.id === id) : undefined) ?? visiblePolishPrompts(prompts)[0] ?? null
}

/**
 * The parts of a polish prompt that come from the user's own writing. "My voice" uses the voice
 * profile, or the raw voice samples when there is no profile yet; any prompt uses samples saved
 * as its own examples. Standing instructions apply in `writing` mode.
 */
export function polishStyle(
  prompt: PolishPrompt,
  context: AppContext,
  category: AppCategory,
  style: WritingStyle,
): { examples: string[]; voiceProfile: string | null; preferences: string[] } {
  const isVoice = prompt.builtin === 'voice'
  const profile = style.profile.trim()
  const scopes = isVoice && !profile ? [prompt.id, VOICE_SCOPE] : [prompt.id]
  return {
    examples: style.samples.filter((sample) => scopes.includes(sample.scope)).map((sample) => sample.text),
    voiceProfile: isVoice && profile ? profile : null,
    preferences: writingPreferences(style.preferences, context, category),
  }
}

function writingPreferences(preferences: readonly WritingPreference[], context: AppContext, category: AppCategory): string[] {
  return applicablePreferences(
    preferences.filter((preference) => preference.text.trim() !== ''),
    { category, app: context.app, bundleId: context.bundleId, language: null, mode: 'writing' },
  )
}

/** Why a polish cannot run, in words for the user, or `null` when it can. Checked before any request. */
export function polishProblem(input: { text: string; prompt: PolishPrompt | null; model: LanguageModel | null; style: WritingStyle }): string | null {
  if (!input.prompt) return 'Add a polish prompt in Settings first'
  if (
    input.prompt.builtin === 'voice' &&
    !input.style.profile.trim() &&
    !input.style.samples.some((sample) => sample.scope === VOICE_SCOPE && sample.text.trim() !== '')
  ) {
    return 'Describe your writing voice under Style → Your writing voice first'
  }
  if (!input.model) return 'Polish needs a cleanup model. Switch cleanup on in Settings.'
  if (!input.text.trim()) return 'There is no text here to polish'
  if (countWords(input.text) > MAX_POLISH_WORDS) return 'That is too much text to polish in one go'
  return null
}

/**
 * Rewrites [text] with a saved prompt. Throws a `ProviderError` with a message for the user when
 * it cannot run or the model returns nothing. Returns the text unchanged (trimmed) when the model
 * found nothing to change.
 */
export async function polishText(input: {
  text: string
  prompt: PolishPrompt | null
  model: LanguageModel | null
  context: AppContext
  category: AppCategory
  style: WritingStyle
  signal?: AbortSignal
}): Promise<string> {
  const problem = polishProblem(input)
  if (problem) throw new ProviderError(problem)
  const prompt = input.prompt as PolishPrompt
  const model = input.model as LanguageModel
  const rewritten = (
    await model.complete(
      buildPolishPrompt({
        text: input.text,
        instruction: prompt.instruction,
        context: input.context,
        ...polishStyle(prompt, input.context, input.category, input.style),
      }),
      { signal: input.signal },
    )
  ).trim()
  if (!rewritten) throw new ProviderError('The model returned nothing')
  return rewritten
}

/**
 * Runs a spoken instruction on the selected text, or as a request to write something when
 * nothing is selected. With nothing selected the answer may be a standing rule ("from now on…"),
 * which the caller saves instead of inserting.
 */
export async function runCommand(input: {
  instruction: string
  selection: string
  model: LanguageModel | null
  context: AppContext
  category: AppCategory
  preferences: readonly WritingPreference[]
  vocabulary: string[]
  signal?: AbortSignal
}): Promise<CommandResult> {
  if (!input.model) throw new ProviderError('Command mode needs a cleanup model. Switch cleanup on in Settings.')
  const answer = (
    await input.model.complete(
      buildCommandPrompt({
        instruction: input.instruction,
        selection: input.selection,
        context: input.context,
        vocabulary: input.vocabulary,
        preferences: writingPreferences(input.preferences, input.context, input.category),
      }),
      { signal: input.signal },
    )
  ).trim()
  // Only a request with nothing selected can be a rule; with a selection, the answer replaces it.
  if (!input.selection.trim()) {
    const parsed = parseCommandAnswer(answer)
    if (parsed.kind === 'rule') {
      return {
        kind: 'rule',
        rule: { text: parsed.rule, scope: parsed.scope, unread: parsed.unread, message: describeSavedRule(parsed.rule, parsed.scope, parsed.unread) },
      }
    }
  }
  if (!answer) throw new ProviderError('The model returned nothing')
  return { kind: 'text', text: answer }
}

/** A spoken rule as a saved preference. Rules said again are not added twice. */
export function addSpokenRule(preferences: readonly WritingPreference[], rule: Pick<SpokenRule, 'text' | 'scope'>, id: string, now: number): WritingPreference[] {
  const text = rule.text.trim()
  if (!text) return [...preferences]
  const same = preferences.some(
    (preference) => preference.text.trim().toLowerCase() === text.toLowerCase() && JSON.stringify(preference.scope ?? {}) === JSON.stringify(rule.scope ?? {}),
  )
  return same ? [...preferences] : [...preferences, { id, text, scope: { ...rule.scope }, createdAt: now }]
}

/** Answers a question about a picture of the screen (or a shared image). */
export async function answerScreenQuestion(input: {
  question: string
  image: ScreenImage
  model: LanguageModel | null
  context: AppContext
  signal?: AbortSignal
}): Promise<string> {
  if (!input.model) throw new ProviderError('Asking about the screen needs a cleanup model. Switch cleanup on in Settings.')
  if (!input.question.trim()) throw new ProviderError('No question was heard')
  const answer = (
    await input.model.complete(buildLensPrompt({ question: input.question, context: input.context, image: input.image }), {
      signal: input.signal,
      effort: 'medium',
      timeoutMs: 90_000,
    })
  ).trim()
  if (!answer) throw new ProviderError('The model returned nothing')
  return answer
}

/**
 * Asks about shared text rather than a picture: the text goes in as the "screen". Used by the
 * share sheet's "Ask about this" when text was shared.
 */
export async function answerTextQuestion(input: {
  question: string
  text: string
  model: LanguageModel | null
  signal?: AbortSignal
}): Promise<string> {
  if (!input.model) throw new ProviderError('Asking needs a cleanup model. Switch cleanup on in Settings.')
  if (!input.question.trim()) throw new ProviderError('Type or say a question first')
  const answer = (
    await input.model.complete(
      {
        system:
          'The user shared a piece of text and asked a question about it. Answer the question directly and briefly, based on the text. Say plainly when the text does not contain what is needed. Use short Markdown only where it helps.',
        user: `<shared_text>\n${input.text}\n</shared_text>\n\n<question>\n${input.question}\n</question>`,
      },
      { signal: input.signal, effort: 'medium', timeoutMs: 90_000 },
    )
  ).trim()
  if (!answer) throw new ProviderError('The model returned nothing')
  return answer
}
