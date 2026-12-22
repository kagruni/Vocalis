import { LANGUAGES } from '../defaults'
import { buildCleanupPrompt, raiseStrength } from '../prompts'
import { describeError, type LanguageModel } from '../providers'
import { applicablePreferences } from '../style/scope'
import { applyReplacements, basicCleanup, expandSnippets, finalizeForPaste, looksLikeRunaway, vocabularyTerms } from '../text'
import type { AppCategory, AppContext, DictionaryEntry, EditingStrength, Snippet, StyleId, WritingPreference } from '../types'

/** The settings that shape a cleaned-up dictation, wherever they are stored. */
export interface CleanupSettings {
  styles: Record<AppCategory, StyleId>
  /** `auto`, or an ISO 639-1 code. */
  language: string
  /**
   * Every language the user dictates in (ISO 639-1 codes). With two or more, the model is told
   * to keep each passage in its own language. Optional for hosts that only know `language`.
   */
  languages?: string[]
  preferences: WritingPreference[]
  /** An ISO 639-1 code to always write in, or `null` to keep the spoken language. */
  translateTo: string | null
  trailingSpace: boolean
  /** Whether ordinary dictations should end in a full stop. Defaults to true for older callers. */
  addFinalPeriod?: boolean
  /** How freely cleanup may edit; `medium` when not set. */
  editingStrength?: EditingStrength
  /**
   * The user's voice profile, to word every dictation in their voice. Only set when that is
   * switched on; it also raises the editing strength a step, as matching a voice needs room.
   */
  voiceProfile?: string | null
}

export interface CleanupInput {
  /** What the speech model heard, already trimmed. */
  rawText: string
  /** `null` when cleanup is switched off or no model is configured. */
  model: LanguageModel | null
  context: AppContext
  /** Which kind of app the text is going to; picks the style and the scoped preferences. */
  category: AppCategory
  settings: CleanupSettings
  dictionary: DictionaryEntry[]
  snippets: Snippet[]
  /** Terms to add to the glossary beyond the dictionary, such as the user's own name. */
  extraVocabulary?: string[]
  /** The language the speech model heard, when it says; used to pick language-scoped preferences. */
  spokenLanguage?: string | null
  /** A style for this one dictation (read from the conversation), instead of the category's. */
  styleOverride?: StyleId | null
  signal?: AbortSignal
}

export interface CleanupOutput {
  text: string
  /** Set when the model failed or misbehaved and the raw transcript was used instead. */
  warning: string | null
}

/** The display name of an ISO 639-1 code from `LANGUAGES`, or `null` for none or an unknown code. */
export function languageName(code: string | null): string | null {
  if (!code) return null
  return LANGUAGES.find((language) => language.code === code)?.label ?? null
}

/** The glossary sent to the speech and language models: dictionary terms plus any extras. */
export function glossary(dictionary: DictionaryEntry[], extra: string[] = []): string[] {
  const terms = new Set(vocabularyTerms(dictionary))
  for (const term of extra) if (term.trim()) terms.add(term.trim())
  return [...terms]
}

/**
 * The dictation half of the pipeline, after transcription: clean the transcript up with the
 * model (falling back to a basic tidy when there is none or it fails), then apply the user's
 * replacements and snippets. A dictation is never lost to a cleanup failure; the raw transcript
 * is delivered with a warning. Cancellation through `signal` is the one error that propagates.
 */
export async function cleanUpTranscript(input: CleanupInput): Promise<CleanupOutput> {
  const { rawText, model, settings, category } = input
  let text = basicCleanup(rawText)
  let warning: string | null = null

  if (model && rawText) {
    const voiceProfile = settings.voiceProfile?.trim() || null
    const strength = settings.editingStrength ?? 'medium'
    const prompt = buildCleanupPrompt({
      transcript: rawText,
      context: input.context,
      style: input.styleOverride ?? settings.styles[category],
      language: settings.language,
      vocabulary: glossary(input.dictionary, input.extraVocabulary),
      preferences: applicablePreferences(settings.preferences, {
        category,
        app: input.context.app,
        bundleId: input.context.bundleId,
        language: input.spokenLanguage ?? (settings.language === 'auto' ? null : settings.language),
        mode: 'dictation',
      }),
      outputLanguage: languageName(settings.translateTo),
      editingStrength: voiceProfile ? raiseStrength(strength) : strength,
      voiceProfile,
      spokenLanguages: settings.languages,
      addFinalPeriod: settings.addFinalPeriod,
    })
    try {
      const cleaned = (await model.complete(prompt, { signal: input.signal })).trim()
      if (looksLikeRunaway(rawText, cleaned)) {
        warning = 'Cleanup returned something unexpected, so the raw transcript was used'
      } else {
        text = cleaned
      }
    } catch (error) {
      if (input.signal?.aborted) throw error
      warning = `Cleanup failed, so the raw transcript was used (${describeError(error)})`
    }
  }

  text = expandSnippets(applyReplacements(text, input.dictionary), input.snippets)
  return { text: finalizeForPaste(text, { trailingSpace: settings.trailingSpace, addFinalPeriod: settings.addFinalPeriod }), warning }
}
