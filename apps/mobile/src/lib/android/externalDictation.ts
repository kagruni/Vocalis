import { PcmBuffer, encodeWav } from '@undertone/core/audio'
import { cleanUpTranscript, glossary } from '@undertone/core/dictation'
import { describeError } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import type { DictationMode, HistoryStatus } from '@undertone/core/types'
import { categoryForApp, isStyleId, stylesWithOverride } from '../appStyles'
import { MIN_RECORDING_MS, SILENCE_LEVEL, type AudioArchive, type DictationStore } from '../dictation'
import type { Providers } from '../providers'
import { cleanupSettings, type MobileSettings } from '../settings'
import { answerScreenQuestion, findPolishPrompt, polishText, runCommand, type SpokenRule } from '../writing'

/** Processing that takes longer than this fails and is kept in History for a retry. */
export const PROCESSING_TIMEOUT_MS = 60_000

/**
 * A dictation recorded by the Android bubble or the Undertone Keyboard, handed over by the
 * native side (`DictationBridge.Request` in modules/undertone-a11y) as headless task data.
 */
export interface ExternalDictationRequest {
  id: string
  source: 'bubble' | 'keyboard'
  /** `file://` URI of raw 16-bit mono PCM in the app's cache. */
  audioUri: string
  sampleRate: number
  durationMs: number
  interruption: string | null
  /** The app the text goes to, e.g. `com.whatsapp`. */
  packageName: string | null
  appLabel: string | null
  /** Never set for password or incognito fields: the native side does not read them. */
  textBeforeCursor: string | null
  /**
   * The field asked keyboards not to learn from it (Android's `IME_FLAG_NO_PERSONALIZED_LEARNING`,
   * e.g. an incognito tab). No surrounding text goes to the model, History keeps only the word
   * count, and a failure keeps no audio.
   */
  incognito: boolean
  /** A style picked on the keyboard's style chip for this dictation. */
  styleOverride: string | null
  /**
   * `dictation`; `command` (the recording is an instruction for `selection`); `polish` (no
   * recording: rewrite `text` with prompt `promptId`); `lens` (the recording is a question about
   * the screenshot in `imageBase64`).
   */
  mode: Extract<DictationMode, 'dictation' | 'command' | 'polish' | 'lens'>
  selection: string | null
  text: string | null
  promptId: string | null
  /** JPEG, base64: the screenshot a question is about. */
  imageBase64: string | null
}

export type DeliveryResult = 'pasted' | 'copied' | 'shown' | 'cancelled'

export interface ExternalDictationDeps {
  readAudio(uri: string): Promise<Int16Array>
  discardAudio(uri: string): void
  settings(): MobileSettings
  providers(): Providers
  store: DictationStore
  archive: AudioArchive
  /** Back to the bubble or keyboard: insert the text (or copy it), or show why there is none. */
  deliver(id: string, text: string): Promise<DeliveryResult>
  fail(id: string, message: string, notice: boolean): Promise<void>
  newId(): string
  now?(): number
  /** Saves a standing rule spoken in command mode. */
  saveRule?(rule: SpokenRule): void
  /** The user's writing samples, for polish's "My voice" and per-prompt examples. */
  samples?(): Promise<{ scope: string; text: string }[]>
  /** Aborted when the user cancels on the bubble or keyboard. */
  signal?: AbortSignal
  timeoutMs?: number
}

export type ExternalOutcome = 'delivered' | 'notice' | 'failed' | 'cancelled'

/** Reads the request's fields defensively: it crosses from native code untyped. */
export function parseRequest(data: unknown): ExternalDictationRequest | null {
  if (typeof data !== 'object' || data === null) return null
  const value = data as Record<string, unknown>
  const text = (key: string): string | null => (typeof value[key] === 'string' ? (value[key] as string) : null)
  const id = text('id')
  const audioUri = text('audioUri')
  const mode = value.mode === 'command' || value.mode === 'polish' || value.mode === 'lens' ? value.mode : 'dictation'
  // Polish records nothing; everything else needs its audio.
  if (!id || (!audioUri && mode !== 'polish')) return null
  return {
    id,
    source: value.source === 'keyboard' ? 'keyboard' : 'bubble',
    audioUri: audioUri ?? '',
    sampleRate: typeof value.sampleRate === 'number' ? value.sampleRate : 16_000,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    interruption: text('interruption'),
    packageName: text('packageName'),
    appLabel: text('appLabel'),
    textBeforeCursor: text('textBeforeCursor'),
    incognito: value.incognito === true,
    styleOverride: text('styleOverride'),
    mode,
    selection: text('selection'),
    text: text('text'),
    promptId: text('promptId'),
    imageBase64: text('imageBase64'),
  }
}

/**
 * Polish from the bubble or keyboard: rewrites the selection or the field with a saved prompt and
 * hands the result back to replace it. No recording; History records it as a polish.
 */
export async function processExternalPolish(request: ExternalDictationRequest, deps: ExternalDictationDeps): Promise<ExternalOutcome> {
  const settings = deps.settings()
  const now = deps.now?.() ?? Date.now()
  const original = request.text ?? ''
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(new Error('timeout')), deps.timeoutMs ?? PROCESSING_TIMEOUT_MS)
  const onCancel = () => abort.abort(new Error('cancelled'))
  deps.signal?.addEventListener('abort', onCancel)
  const app = request.appLabel ?? request.packageName
  try {
    const prompt = findPolishPrompt(settings.polish.prompts, request.promptId)
    const rewritten = await polishText({
      text: original,
      prompt,
      model: deps.providers().languageModel(),
      context: { app, bundleId: request.packageName, textBeforeCursor: null },
      category: categoryForApp(request.packageName, request.appLabel, settings.appStyles),
      style: { profile: settings.voice.profile, preferences: settings.preferences, samples: (await deps.samples?.()) ?? [] },
      signal: abort.signal,
    })
    if (rewritten === original.trim()) {
      await deps.fail(request.id, 'Nothing to change.', true)
      return 'notice'
    }
    const delivered = await deps.deliver(request.id, rewritten)
    if (delivered === 'cancelled') return 'cancelled'
    const keep = settings.history.enabled
    await deps.store.addHistory({
      createdAt: now,
      mode: 'polish',
      rawText: keep ? original.trim() : '',
      text: keep ? rewritten : '',
      app: keep ? app : null,
      bundleId: keep ? request.packageName : null,
      durationMs: (deps.now?.() ?? Date.now()) - now,
      wordCount: countWords(rewritten),
      language: null,
      status: delivered === 'pasted' ? 'pasted' : 'copied',
      warning: null,
    })
    return 'delivered'
  } catch (error) {
    if (deps.signal?.aborted) return 'cancelled'
    await deps.fail(request.id, abort.signal.aborted ? 'Polish took too long. Try again.' : describeError(error), false)
    return 'failed'
  } finally {
    clearTimeout(timeout)
    deps.signal?.removeEventListener('abort', onCancel)
  }
}

/**
 * Transcribes, cleans up and delivers a bubble or keyboard dictation, and records it in History
 * the same way an in-app dictation is: the text (or only the word count when history is off or
 * the field is incognito), the app it went to, and, when it fails, the audio for a retry from
 * History.
 */
export async function processExternalDictation(request: ExternalDictationRequest, deps: ExternalDictationDeps): Promise<ExternalOutcome> {
  if (request.mode === 'polish') return processExternalPolish(request, deps)
  let pcm: Int16Array
  try {
    pcm = await deps.readAudio(request.audioUri)
  } catch (error) {
    await deps.fail(request.id, `The recording could not be read (${describeError(error)})`, false)
    return 'failed'
  } finally {
    deps.discardAudio(request.audioUri)
  }

  const durationMs = request.durationMs || Math.round((pcm.length / request.sampleRate) * 1000)
  const buffer = new PcmBuffer()
  buffer.append(pcm)
  if (durationMs < MIN_RECORDING_MS || buffer.finish().peakLevel < SILENCE_LEVEL) {
    await deps.fail(
      request.id,
      durationMs < MIN_RECORDING_MS ? 'That was too short to transcribe.' : 'Nothing was heard. Check that the microphone is not muted.',
      true,
    )
    return 'notice'
  }

  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(new Error('timeout')), deps.timeoutMs ?? PROCESSING_TIMEOUT_MS)
  const onCancel = () => abort.abort(new Error('cancelled'))
  deps.signal?.addEventListener('abort', onCancel)
  if (deps.signal?.aborted) abort.abort(new Error('cancelled'))

  const settings = deps.settings()
  const providers = deps.providers()
  const now = deps.now?.() ?? Date.now()
  const category = categoryForApp(request.packageName, request.appLabel, settings.appStyles)
  const styleOverride = isStyleId(request.styleOverride) ? request.styleOverride : null
  const app = request.appLabel ?? request.packageName

  try {
    const [dictionary, snippets] = await Promise.all([deps.store.listDictionary(), deps.store.listSnippets()])
    const extraVocabulary = settings.userName.trim() ? [settings.userName.trim()] : []
    const heard = await providers.transcribe({
      wav: encodeWav(pcm),
      language: settings.language,
      vocabulary: glossary(dictionary, extraVocabulary),
      signal: abort.signal,
    })
    const rawText = heard.text.trim()
    if (!rawText) {
      await deps.fail(request.id, 'No speech was recognised in that recording.', true)
      return 'notice'
    }
    const context = { app, bundleId: request.packageName, textBeforeCursor: request.incognito ? null : request.textBeforeCursor }
    const model = providers.languageModel()
    if (request.mode === 'command' || request.mode === 'lens') {
      let answer: string
      if (request.mode === 'lens') {
        if (!request.imageBase64) throw new Error('The screenshot was lost')
        answer = await answerScreenQuestion({ question: rawText, image: { mediaType: 'image/jpeg', base64: request.imageBase64 }, model, context, signal: abort.signal })
      } else {
        const result = await runCommand({
          instruction: rawText,
          selection: request.incognito ? '' : (request.selection ?? ''),
          model,
          context,
          category,
          preferences: settings.preferences,
          vocabulary: glossary(dictionary, extraVocabulary),
          signal: abort.signal,
        })
        if (result.kind === 'rule') {
          deps.saveRule?.(result.rule)
          await deps.fail(request.id, result.rule.message, true)
          return 'notice'
        }
        answer = result.text
      }
      if (abort.signal.aborted) throw abort.signal.reason
      const delivered = await deps.deliver(request.id, answer)
      if (delivered === 'cancelled') return 'cancelled'
      const keep = settings.history.enabled && !request.incognito
      await deps.store.addHistory({
        createdAt: now,
        mode: request.mode,
        rawText: keep ? rawText : '',
        text: keep ? answer : '',
        app: keep ? app : null,
        bundleId: keep ? request.packageName : null,
        durationMs,
        wordCount: countWords(answer),
        language: heard.language,
        status: delivered === 'shown' ? 'shown' : delivered === 'pasted' ? 'pasted' : 'copied',
        warning: null,
      })
      return 'delivered'
    }
    const { text, warning } = await cleanUpTranscript({
      rawText,
      model,
      context,
      category,
      settings: { ...cleanupSettings(settings), styles: stylesWithOverride(settings, styleOverride) },
      dictionary,
      snippets,
      extraVocabulary,
      signal: abort.signal,
    })
    if (abort.signal.aborted) throw abort.signal.reason

    const delivered = await deps.deliver(request.id, text)
    if (delivered === 'cancelled') return 'cancelled'
    const keep = settings.history.enabled && !request.incognito
    const status: HistoryStatus = delivered === 'pasted' ? 'pasted' : 'copied'
    await deps.store.addHistory({
      createdAt: now,
      mode: 'dictation',
      rawText: keep ? rawText : '',
      text: keep ? text : '',
      app: keep ? app : null,
      bundleId: keep ? request.packageName : null,
      durationMs,
      wordCount: countWords(text),
      language: heard.language,
      status,
      warning: keep ? warning : null,
    })
    return 'delivered'
  } catch (error) {
    if (deps.signal?.aborted) return 'cancelled'
    const timedOut = abort.signal.aborted
    const message = timedOut
      ? `Processing took longer than ${Math.round((deps.timeoutMs ?? PROCESSING_TIMEOUT_MS) / 1000)} seconds. Retry it from History in Undertone.`
      : describeError(error)
    // An incognito dictation leaves no audio or entry behind, even for a retry. History's Retry
    // runs a dictation, so a failed command or question keeps no audio either.
    if (settings.history.enabled && !request.incognito && request.mode === 'dictation') {
      try {
        const id = deps.newId()
        await deps.archive.save(id, pcm)
        await deps.store.addHistory(
          {
            createdAt: now,
            mode: 'dictation',
            rawText: '',
            text: '',
            app,
            bundleId: request.packageName,
            durationMs,
            wordCount: 0,
            language: null,
            status: 'error',
            warning: message,
          },
          id,
        )
      } catch {
        // Losing the History entry is better than hiding the original error behind this one.
      }
    }
    await deps.fail(request.id, message, false)
    return 'failed'
  } finally {
    clearTimeout(timeout)
    deps.signal?.removeEventListener('abort', onCancel)
  }
}
