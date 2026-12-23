import { categorizeApp } from '@undertone/core/appCategories'
import { MAX_LANGUAGES_TO_RETRY, cleanUpTranscript, heardOutsideLanguages, likeliestHearing } from '@undertone/core/dictation'
import { applyReplacements, stripVocabularyEcho, vocabularyTerms } from '@undertone/core/text'
import type { AppContext, DictationMode, DictionaryEntry, Settings, Snippet, StyleId } from '@undertone/core/types'
import { encodeWav, type RecordedAudio } from '@undertone/core/audio'
import { ProviderError, type LanguageModel, type Transcription } from '@undertone/core/providers'
import { buildCommandPrompt, buildLensPrompt } from '@undertone/core/prompts'
import { applicablePreferences, languageCode, parseCommandAnswer } from '@undertone/core/style'
import { STREAM_GRACE_MS, raceTranscription } from '@undertone/core/streaming'
import type { TranscriptionPath } from '@undertone/core/types'
import type { PipelineInput, PipelineResult } from './controller'

export interface PipelineDeps {
  settings(): Settings
  dictionary(): DictionaryEntry[]
  snippets(): Snippet[]
  transcribe(request: {
    wav: Uint8Array
    language: string
    vocabulary: string[]
    signal: AbortSignal
  }): Promise<Transcription>
  /** `null` when the model is switched off for this use. */
  languageModel(use: 'dictation' | 'request'): LanguageModel | null
  /**
   * The style the user writes in, in the conversation on screen, when style detection is on and
   * can read it; `null` for no opinion. Runs while the audio is being transcribed.
   */
  detectStyle?(context: AppContext, signal: AbortSignal): Promise<StyleId | null>
  /** How long after release the live stream has before the recording is also sent as a file. */
  streamGraceMs?: number
}

/**
 * How long cleanup waits for style detection once the transcript is in. Detection runs during
 * transcription, so this is extra wait only when it is slower than that; past it, this dictation
 * uses the usual style and the late rating is still cached for the next one.
 */
export const STYLE_GRACE_MS = 300

/** The detected style if it arrives within `ms`, otherwise `null`. */
function within(detection: Promise<StyleId | null>, ms: number): Promise<StyleId | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([detection, late]).finally(() => clearTimeout(timer))
}

export { heardOutsideLanguages }

/** Audio in, finished text out: transcribe, clean up (or run the command), then apply the user's own rules. */
export async function runPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineResult> {
  const settings = deps.settings()
  const dictionary = deps.dictionary()
  const vocabulary = vocabularyTerms(dictionary)

  // Reading the conversation and rating it overlaps with transcription, so it adds no wait.
  const detection =
    input.mode === 'dictation' && deps.detectStyle
      ? deps.detectStyle(input.context, input.signal).catch(() => null)
      : Promise.resolve(null)

  const languages = settings.languages ?? []
  const sendFile = (signal: AbortSignal, language = settings.language): Promise<Transcription> =>
    deps.transcribe({ wav: encodeWav(input.audio.pcm), language, vocabulary, signal })

  // With a live stream the transcript is usually ready already; the file model is the backstop.
  let heard: Transcription
  let transcribedBy: TranscriptionPath
  if (input.live) {
    const raced = await raceTranscription({
      stream: input.live.finish(),
      file: (signal) => sendFile(AbortSignal.any([signal, input.signal])),
      graceMs: deps.streamGraceMs ?? STREAM_GRACE_MS,
      signal: input.signal,
    })
    heard = raced.result
    transcribedBy = raced.via
  } else {
    heard = await sendFile(input.signal)
    transcribedBy = 'file'
  }
  // With several languages picked the model detects which was spoken. If it lands on none of
  // them, hear the recording again as each of them at once and keep the one the model was surest
  // of. The same guard protects a single selected language when the service ignores its hint.
  // Retries that fail are skipped; when all do, the first result stands.
  if (heardOutsideLanguages(heard, languages)) {
    const hearings = await Promise.allSettled(
      languages.slice(0, MAX_LANGUAGES_TO_RETRY).map(async (code) => ({ code, heard: await sendFile(input.signal, code) })),
    )
    input.signal.throwIfAborted()
    const candidates = hearings.flatMap((hearing) => (hearing.status === 'fulfilled' ? [hearing.value] : []))
    // A provider can ignore the forced language and return the same hallucinated script for every
    // retry. Never let a no-confidence retry replace the original with another outside-language
    // result. A valid retry is still ranked by the provider's confidence when available.
    const valid = candidates.filter((candidate) => !heardOutsideLanguages(candidate.heard, languages))
    const best = valid.length > 0 ? likeliestHearing(valid) : null
    if (best) {
      heard = { ...best.heard, language: languageCode(best.heard.language) ?? best.code }
      transcribedBy = 'file'
    }
  }
  // A live stream given the glossary as a prompt can repeat it back too.
  const rawText = stripVocabularyEcho(heard.text, vocabulary).trim()
  if (!rawText) return { rawText: '', text: '', language: heard.language, warning: null, transcribedBy }

  const model = deps.languageModel(input.mode === 'dictation' ? 'dictation' : 'request')
  const category = categorizeApp(input.context.app, input.context.bundleId)
  const situation = {
    category,
    app: input.context.app,
    bundleId: input.context.bundleId,
    language: heard.language ?? (settings.language === 'auto' ? null : settings.language),
  }

  if (input.mode === 'command') {
    if (!model) {
      throw new ProviderError('Command mode needs a cleanup model. Set one up in Settings.')
    }
    const prompt = buildCommandPrompt({
      instruction: rawText,
      selection: input.selection,
      context: input.context,
      vocabulary,
      preferences: applicablePreferences(settings.preferences, { ...situation, mode: 'writing' }),
      spokenLanguages: languages,
    })
    const answer = (await model.complete(prompt, { signal: input.signal })).trim()
    // Only a request with nothing selected can be a rule; with a selection, the answer replaces it.
    if (!input.selection.trim()) {
      const parsed = parseCommandAnswer(answer)
      if (parsed.kind === 'rule') {
        const rule = { text: parsed.rule, scope: parsed.scope, ...(parsed.unread.length ? { unread: parsed.unread } : {}) }
        return { rawText, text: '', language: heard.language, warning: null, rule, transcribedBy }
      }
    }
    return { rawText, text: answer, language: heard.language, warning: null, transcribedBy }
  }

  if (input.mode === 'lens') {
    if (!model) throw new ProviderError('Asking about the screen needs a cleanup model. Set one up in Settings.')
    if (!input.screen) {
      throw new ProviderError('The screen could not be captured. On macOS, allow Screen Recording in System Settings.')
    }
    const prompt = buildLensPrompt({ question: rawText, context: input.context, image: input.screen })
    const answer = (await model.complete(prompt, { signal: input.signal, effort: 'medium', timeoutMs: 90_000 })).trim()
    return { rawText, text: answer, language: heard.language, warning: null, transcribedBy }
  }

  const detectedStyle = model ? await within(detection, STYLE_GRACE_MS) : null
  // A dictation is never lost to a cleanup hiccup; the raw transcript is delivered with a warning.
  const { text, warning } = await cleanUpTranscript({
    rawText,
    model,
    context: input.context,
    category,
    settings: {
      styles: settings.styles,
      language: settings.language,
      languages,
      preferences: settings.preferences,
      translateTo: settings.translateTo,
      trailingSpace: settings.paste.trailingSpace,
      addFinalPeriod: settings.paste.addFinalPeriod,
      editingStrength: settings.editingStrength,
      voiceProfile: settings.voice.applyToDictation ? settings.voice.profile : null,
    },
    dictionary,
    snippets: deps.snippets(),
    spokenLanguage: heard.language,
    styleOverride: detectedStyle,
    signal: input.signal,
  })
  return { rawText, text, language: heard.language, warning, transcribedBy, ...(detectedStyle ? { detectedStyle } : {}) }
}

/**
 * Transcribes a kept recording again, from the file alone (no live stream). A dictation is
 * cleaned up as usual for the app it was meant for, without style detection since that
 * conversation is no longer on screen. A command or a question about the screen is only
 * transcribed: the selection or the screen it was about is gone.
 *
 * `language` is the language set when it was recorded, which wins over today's setting.
 */
export async function redoDictation(
  input: { audio: RecordedAudio; mode: DictationMode; context: AppContext; language: string | null; signal: AbortSignal },
  deps: PipelineDeps,
): Promise<PipelineResult> {
  const { detectStyle: _conversationIsGone, ...rest } = deps
  const pinned: PipelineDeps = input.language ? { ...rest, settings: () => ({ ...deps.settings(), language: input.language as string }) } : rest
  if (input.mode === 'dictation') {
    return runPipeline({ audio: input.audio, live: null, mode: 'dictation', context: input.context, selection: '', screen: null, signal: input.signal }, pinned)
  }
  const dictionary = deps.dictionary()
  const heard = await deps.transcribe({
    wav: encodeWav(input.audio.pcm),
    language: pinned.settings().language,
    vocabulary: vocabularyTerms(dictionary),
    signal: input.signal,
  })
  const rawText = heard.text.trim()
  return { rawText, text: rawText ? applyReplacements(rawText, dictionary) : '', language: heard.language, warning: null, transcribedBy: 'file' }
}
