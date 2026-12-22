import { categorizeApp } from '@undertone/core/appCategories'
import { VOICE_SCOPE, applicablePreferences } from '@undertone/core/style'
import { countWords } from '@undertone/core/text'
import type { AppContext, HistoryEntry, PolishPrompt, WritingPreference, WritingSample } from '@undertone/core/types'
import type { DictationController } from './dictation/controller'
import { notPastedMessage, type Paster } from './output/paster'
import type { LanguageModel } from '@undertone/core/providers'
import { buildPolishPrompt } from '@undertone/core/prompts'

export interface PolishDeps {
  controller: DictationController
  paster: Pick<Paster, 'copySelection' | 'selectAll' | 'paste'>
  languageModel(): LanguageModel | null
  captureContext(): Promise<AppContext>
  prompts(): PolishPrompt[]
  record(entry: Omit<HistoryEntry, 'id'>): void
  /**
   * Shortcut labels for the hints on the pill: Paste last transcript as the user has it ('' when
   * unassigned) and the platform's undo.
   */
  keyLabels(): { pasteLast: string; undo: string }
  /** What the user has taught the app about their writing. */
  style?(): { profile: string; preferences: WritingPreference[]; samples: WritingSample[] }
  /** The languages the user picked in Settings; with several, the rewrite keeps each passage in its own. */
  spokenLanguages?(): string[]
}

/** The pieces of a polish prompt that come from the user's own writing. */
export function polishStyle(
  prompt: PolishPrompt,
  context: AppContext,
  style: { profile: string; preferences: WritingPreference[]; samples: WritingSample[] },
): { examples: string[]; voiceProfile: string | null; preferences: string[] } {
  const isVoice = prompt.builtin === 'voice'
  const profile = style.profile.trim()
  // Without a profile, "My voice" learns from the raw samples instead.
  const scopes = isVoice && !profile ? [prompt.id, VOICE_SCOPE] : [prompt.id]
  return {
    examples: style.samples.filter((sample) => scopes.includes(sample.scope)).map((sample) => sample.text),
    voiceProfile: isVoice && profile ? profile : null,
    preferences: applicablePreferences(style.preferences, {
      category: categorizeApp(context.app, context.bundleId),
      app: context.app,
      bundleId: context.bundleId,
      language: null,
      mode: 'writing',
    }),
  }
}

/** More than this is a document, not a message; rewriting it in one go is slow and error-prone. */
const MAX_WORDS = 3000

/**
 * Rewrites the text the user is working on, in place: the selection if there is one, otherwise
 * everything in the focused field. `promptId` picks a saved prompt; `null` uses the first.
 */
export function runPolish(promptId: string | null, deps: PolishDeps): Promise<void> {
  return deps.controller.runTask('polish', async (signal) => {
    const prompts = deps.prompts()
    const prompt =
      prompts.find((candidate) => candidate.id === promptId) ?? prompts.find((candidate) => !candidate.hidden)
    if (!prompt) throw new Error('Add a polish prompt in Settings first')
    const style = deps.style?.() ?? { profile: '', preferences: [], samples: [] }
    if (prompt.builtin === 'voice' && !style.profile.trim() && !style.samples.some((sample) => sample.scope === VOICE_SCOPE)) {
      throw new Error('Add samples of your writing on the Style page first')
    }
    const model = deps.languageModel()
    if (!model) throw new Error('Polish needs a cleanup model. Set one up in Settings.')

    const startedAt = Date.now()
    const context = await deps.captureContext()
    let original = await deps.paster.copySelection()
    if (!original.trim() && (await deps.paster.selectAll())) original = await deps.paster.copySelection()
    if (!original.trim()) return 'There is no text here to polish'
    if (countWords(original) > MAX_WORDS) return 'That is too much text to polish in one go'

    const rewritten = (
      await model.complete(
        buildPolishPrompt({
          text: original,
          instruction: prompt.instruction,
          context,
          ...polishStyle(prompt, context, style),
          spokenLanguages: deps.spokenLanguages?.() ?? [],
        }),
        { signal },
      )
    ).trim()
    if (!rewritten) throw new Error('The model returned nothing')
    if (rewritten === original.trim()) return 'Nothing to change'

    const delivery = await deps.paster.paste(rewritten)
    const status = delivery === 'failed' ? 'error' : delivery
    deps.record({
      createdAt: Date.now(),
      mode: 'polish',
      rawText: original.trim(),
      text: rewritten,
      app: context.app,
      bundleId: context.bundleId,
      durationMs: Date.now() - startedAt,
      wordCount: countWords(rewritten),
      language: null,
      status,
      warning: null,
    })
    const keys = deps.keyLabels()
    return delivery === 'failed' ? notPastedMessage(keys.pasteLast) : `${prompt.name} applied. ${keys.undo} to undo`
  })
}
