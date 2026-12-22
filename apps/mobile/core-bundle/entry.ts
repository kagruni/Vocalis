// The iOS keyboard's copy of Undertone's logic: @undertone/core, plus the app's provider wiring,
// bundled by build.mjs into one script for a bare JavaScriptCore context (no Node, no DOM, no
// fetch). It exposes the global `UndertoneCore`. Every function takes and returns JSON strings,
// which cross the Swift ↔ JavaScript boundary without surprises; asynchronous ones report through
// a callback rather than a promise. See targets/ios/keyboard/Core/CoreRuntime.swift for the caller.

import { cleanUpTranscript, glossary } from '@undertone/core/dictation'
import {
  categoryForField,
  fieldKindFromHints,
  rememberFieldStyle,
  resolveFieldStyle,
  shouldHandOffField,
  type FieldHints,
  type FieldKind,
  type RememberedStyles,
} from '@undertone/core/keyboard'
import { describeError, errorFromResponse, joinUrl, parseTranscription, transcriptionFields, type Fetch, type HttpResponse } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import type { AppCategory, PolishPrompt, ScreenImage, StyleId } from '@undertone/core/types'
import { createProviders, type Providers } from '../src/lib/providers'
import { answerScreenQuestion, answerTextQuestion, findPolishPrompt, polishText, runCommand, type WritingStyle } from '../src/lib/writing'
import type { KeyboardSnapshot } from '../src/lib/keyboard/snapshot'
import { host, type HostRequest, type HostResponse } from './host'
import { installPolyfills } from './polyfills'

installPolyfills()

/** Bumped when the API below changes, so the keyboard can refuse a mismatched bundle. */
export const API_VERSION = 2

const CATEGORIES: readonly AppCategory[] = ['personal', 'work', 'email', 'other']
const STYLES: readonly StyleId[] = ['formal', 'casual', 'veryCasual']
const TRANSCRIPTION_TIMEOUT_MS = 60_000

function parse<T>(json: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(json)
    return (value ?? fallback) as T
  } catch {
    return fallback
  }
}

const asCategory = (value: unknown, fallback: AppCategory): AppCategory =>
  CATEGORIES.includes(value as AppCategory) ? (value as AppCategory) : fallback
const asStyle = (value: unknown): StyleId | null => (STYLES.includes(value as StyleId) ? (value as StyleId) : null)

function remembered(json: string): RememberedStyles {
  const value = parse<Partial<RememberedStyles>>(json, {})
  return {
    byKind: typeof value.byKind === 'object' && value.byKind !== null ? value.byKind : {},
    last: asStyle(value.last),
  }
}

/**
 * Field hints → what the keyboard should do with the field.
 * Returns `{ kind, category, style, handOff }`.
 */
function fieldInfo(hintsJson: string, snapshotJson: string, rememberedJson: string): string {
  const hints = parse<FieldHints>(hintsJson, {})
  const snapshot = parse<Partial<KeyboardSnapshot>>(snapshotJson, {})
  const kind = fieldKindFromHints(hints)
  const category = categoryForField(kind, asCategory(snapshot.keyboard?.defaultCategory, 'personal'))
  const styles = { personal: 'casual', work: 'casual', email: 'formal', other: 'formal', ...snapshot.styles } as Record<AppCategory, StyleId>
  const style = resolveFieldStyle({ kind, category, styles, remembered: remembered(rememberedJson) })
  return JSON.stringify({ kind, category, style, handOff: shouldHandOffField(kind) })
}

/** The style chip was used: returns the updated remembered styles as JSON. */
function rememberStyle(rememberedJson: string, kind: string, style: string): string {
  const chosen = asStyle(style)
  const current = remembered(rememberedJson)
  return JSON.stringify(chosen ? rememberFieldStyle(current, kind as FieldKind, chosen) : current)
}

/**
 * What to send to `/audio/transcriptions`. Swift streams the audio from a file, so this returns
 * only the URL, headers and form fields: `{ url, headers, fields: [[name, value]…], timeoutMs }`,
 * or `{ error }` when no request can be made (no key).
 */
function transcriptionRequest(snapshotJson: string, apiKey: string | null): string {
  const snapshot = parse<Partial<KeyboardSnapshot>>(snapshotJson, {})
  const transcription = snapshot.transcription
  if (!transcription?.baseUrl || !transcription.model) {
    return JSON.stringify({ error: 'Open Undertone to finish setting up speech-to-text' })
  }
  const key = apiKey?.trim() || null
  if (!key && transcription.provider !== 'custom') {
    return JSON.stringify({ error: 'Add a speech-to-text API key in Undertone' })
  }
  const extra = snapshot.userName?.trim() ? [snapshot.userName.trim()] : []
  const fields = transcriptionFields({
    model: transcription.model,
    language: snapshot.language ?? 'auto',
    vocabulary: glossary(snapshot.dictionary ?? [], extra),
  })
  return JSON.stringify({
    url: joinUrl(transcription.baseUrl, 'audio/transcriptions'),
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    fields,
    timeoutMs: TRANSCRIPTION_TIMEOUT_MS,
  })
}

/**
 * Reads the transcription service's answer: `{ ok: true, text, language }` or
 * `{ ok: false, message }` in the same words the app uses.
 */
function transcriptionResult(status: number, body: string, callback: (resultJson: string) => void): void {
  if (status >= 200 && status < 300) {
    let json: unknown
    try {
      json = JSON.parse(body)
    } catch {
      callback(JSON.stringify({ ok: false, message: 'The transcription service returned a reply that could not be read' }))
      return
    }
    const { text, language } = parseTranscription(json)
    callback(JSON.stringify({ ok: true, text: text.trim(), language }))
    return
  }
  errorFromResponse('The transcription service', responseFrom({ status, headers: {}, body })).then(
    (error) => callback(JSON.stringify({ ok: false, message: error.message })),
    (error: unknown) => callback(JSON.stringify({ ok: false, message: describeError(error) })),
  )
}

function responseFrom(response: { status: number; headers: Record<string, string>; body: string }): HttpResponse {
  const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value]))
  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(response.body) as unknown,
    text: async () => response.body,
  }
}

/** `fetch` for the provider clients, carried out by Swift's URLSession. */
const hostFetch: Fetch = (url, init) =>
  new Promise((resolve, reject) => {
    if (init.signal?.aborted) {
      reject(init.signal.reason)
      return
    }
    if (init.body !== undefined && typeof init.body !== 'string') {
      reject(new Error('The keyboard sends only text bodies through the core bundle'))
      return
    }
    const request: HostRequest = { url, method: init.method, headers: init.headers, body: init.body, timeoutMs: 45_000 }
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      host().cancelFetch(id)
      reject(init.signal?.reason)
    }
    const id = host().fetch(JSON.stringify(request), (responseJson) => {
      if (settled) return
      settled = true
      init.signal?.removeEventListener('abort', onAbort)
      const response = parse<HostResponse>(responseJson, { error: 'The connection failed' })
      if ('error' in response) reject(new Error(response.error))
      else resolve(responseFrom(response))
    })
    init.signal?.addEventListener('abort', onAbort, { once: true })
  })

const jobs = new Map<string, AbortController>()

interface CleanUpRequest {
  jobId: string
  /** `dictation` (the default) or `command`: the transcript is an instruction for `selection`. */
  mode?: string
  /** Command mode: the selected text (empty: write something new). */
  selection?: string | null
  rawText: string
  snapshot: Partial<KeyboardSnapshot>
  category: string
  style: string
  textBeforeCursor?: string | null
  textAfterCursor?: string | null
  keys: { transcription?: string | null; cleanup?: string | null }
}

/** A job's abort controller, registered under its id, and a `finish` that reports once and unregisters it. */
function startJob(jobId: string, callback: (resultJson: string) => void): { controller: AbortController; finish(result: object): void } {
  const controller = new AbortController()
  // The keyboard gives every attempt its own id (`<dictation>#<attempt>`); should one ever be
  // reused, a finishing job still never removes a newer job's controller.
  jobs.get(jobId)?.abort()
  if (jobId) jobs.set(jobId, controller)
  return {
    controller,
    finish(result: object): void {
      if (jobId && jobs.get(jobId) === controller) jobs.delete(jobId)
      callback(JSON.stringify(result))
    },
  }
}

/** The user's providers from a snapshot; whatever is missing from an older or damaged snapshot means "no cleanup", never a crash. */
function snapshotProviders(snapshot: Partial<KeyboardSnapshot>, keys: { transcription?: string | null; cleanup?: string | null } | undefined): Providers {
  const cleanup = { enabled: false, provider: 'anthropic' as const, model: '', baseUrl: '', ...snapshot.cleanup }
  const transcription = { provider: 'openai' as const, baseUrl: '', model: '', ...snapshot.transcription }
  return createProviders({ cleanup, transcription }, { transcription: keys?.transcription ?? null, cleanup: keys?.cleanup ?? null }, hostFetch)
}

function writingStyle(snapshot: Partial<KeyboardSnapshot>): WritingStyle {
  return {
    profile: snapshot.voice?.profile ?? '',
    preferences: snapshot.preferences ?? [],
    samples: Array.isArray(snapshot.voice?.samples) ? snapshot.voice.samples : [],
  }
}

/**
 * Cleans a transcript up exactly as the app does: the user's model, style, preferences,
 * dictionary, snippets and translation, falling back to the raw transcript with a warning.
 * Reports `{ ok: true, text, warning, wordCount }` or `{ ok: false, message, cancelled }`.
 *
 * In command mode (`mode: 'command'`) the transcript is an instruction for `selection`; the
 * answer is `{ ok: true, text, wordCount }`, or `{ ok: true, text: '', rule: { text, scope,
 * message } }` for a standing rule to save. A failure is `{ ok: false, message, fatal: true }`:
 * there is no raw transcript worth typing in its place.
 */
function cleanUp(requestJson: string, callback: (resultJson: string) => void): void {
  const request = parse<Partial<CleanUpRequest>>(requestJson, {})
  const snapshot = request.snapshot ?? {}
  const { controller, finish } = startJob(request.jobId ?? '', callback)
  const command = request.mode === 'command'

  void (async () => {
    const category = asCategory(request.category, 'other')
    const styles = { personal: 'casual', work: 'casual', email: 'formal', other: 'formal', ...snapshot.styles } as Record<AppCategory, StyleId>
    const style = asStyle(request.style)
    if (style) styles[category] = style
    const providers = snapshotProviders(snapshot, request.keys)
    const userName = snapshot.userName?.trim()
    if (command) {
      const answer = await runCommand({
        instruction: (request.rawText ?? '').trim(),
        selection: request.selection ?? '',
        model: providers.languageModel(),
        context: { app: null, bundleId: null, textBeforeCursor: null },
        category,
        preferences: snapshot.preferences ?? [],
        vocabulary: glossary(snapshot.dictionary ?? [], userName ? [userName] : []),
        signal: controller.signal,
      })
      if (answer.kind === 'rule') {
        finish({ ok: true, text: '', wordCount: 0, rule: { text: answer.rule.text, scope: answer.rule.scope, message: answer.rule.message } })
      } else {
        finish({ ok: true, text: answer.text, warning: null, wordCount: countWords(answer.text) })
      }
      return
    }
    const voice = snapshot.voice?.applyToDictation ? snapshot.voice.profile?.trim() || null : null
    const { text, warning } = await cleanUpTranscript({
      rawText: (request.rawText ?? '').trim(),
      model: providers.languageModel(),
      context: {
        app: null,
        bundleId: null,
        textBeforeCursor: request.textBeforeCursor ?? null,
        textAfterCursor: request.textAfterCursor ?? null,
      },
      category,
      settings: {
        styles,
        language: snapshot.language ?? 'auto',
        preferences: (snapshot.preferences ?? []).filter((preference) => preference.text.trim() !== ''),
        translateTo: snapshot.translateTo ?? null,
        trailingSpace: snapshot.trailingSpace ?? false,
        voiceProfile: voice,
      },
      dictionary: snapshot.dictionary ?? [],
      snippets: snapshot.snippets ?? [],
      extraVocabulary: userName ? [userName] : [],
      signal: controller.signal,
    })
    finish({ ok: true, text, warning, wordCount: countWords(text) })
  })().catch((error: unknown) => {
    finish({ ok: false, message: describeError(error), cancelled: controller.signal.aborted, ...(command ? { fatal: true } : {}) })
  })
}

interface PolishRequest {
  jobId: string
  text: string
  /** A saved prompt's id; the first one when missing. */
  promptId?: string | null
  category?: string
  snapshot: Partial<KeyboardSnapshot>
  keys: { transcription?: string | null; cleanup?: string | null }
}

/**
 * Rewrites text with one of the user's saved polish prompts, as the app does.
 * Reports `{ ok: true, text, unchanged, wordCount, promptName }` or `{ ok: false, message, cancelled }`.
 */
function polish(requestJson: string, callback: (resultJson: string) => void): void {
  const request = parse<Partial<PolishRequest>>(requestJson, {})
  const snapshot = request.snapshot ?? {}
  const { controller, finish } = startJob(request.jobId ?? '', callback)
  void (async () => {
    const prompts = (snapshot.polish?.prompts ?? []).map((prompt) => ({ ...prompt, shortcut: [] })) as PolishPrompt[]
    const prompt = findPolishPrompt(prompts, request.promptId)
    const original = request.text ?? ''
    const text = await polishText({
      text: original,
      prompt,
      model: snapshotProviders(snapshot, request.keys).languageModel(),
      context: { app: null, bundleId: null, textBeforeCursor: null },
      category: asCategory(request.category, 'other'),
      style: writingStyle(snapshot),
      signal: controller.signal,
    })
    finish({ ok: true, text, unchanged: text === original.trim(), wordCount: countWords(text), promptName: prompt?.name ?? null })
  })().catch((error: unknown) => {
    finish({ ok: false, message: describeError(error), cancelled: controller.signal.aborted })
  })
}

interface AskRequest {
  jobId: string
  question: string
  /** A picture to ask about (the share sheet's screenshot), or… */
  image?: ScreenImage | null
  /** …shared text. */
  text?: string | null
  snapshot: Partial<KeyboardSnapshot>
  keys: { transcription?: string | null; cleanup?: string | null }
}

/** Answers a question about a shared picture or text. Reports `{ ok: true, text }` or `{ ok: false, message, cancelled }`. */
function ask(requestJson: string, callback: (resultJson: string) => void): void {
  const request = parse<Partial<AskRequest>>(requestJson, {})
  const snapshot = request.snapshot ?? {}
  const { controller, finish } = startJob(request.jobId ?? '', callback)
  void (async () => {
    const model = snapshotProviders(snapshot, request.keys).languageModel()
    const question = (request.question ?? '').trim()
    const image = request.image && typeof request.image.base64 === 'string' && request.image.base64 ? request.image : null
    const text = image
      ? await answerScreenQuestion({ question, image, model, context: { app: null, bundleId: null, textBeforeCursor: null }, signal: controller.signal })
      : await answerTextQuestion({ question, text: request.text ?? '', model, signal: controller.signal })
    finish({ ok: true, text, wordCount: countWords(text) })
  })().catch((error: unknown) => {
    finish({ ok: false, message: describeError(error), cancelled: controller.signal.aborted })
  })
}

/** Abandons a `cleanUp` job; its callback reports `cancelled: true`. */
function cancel(jobId: string): void {
  jobs.get(jobId)?.abort()
}

export const UndertoneCore = {
  apiVersion: API_VERSION,
  fieldInfo,
  rememberStyle,
  transcriptionRequest,
  transcriptionResult,
  cleanUp,
  polish,
  ask,
  cancel,
  countWords: (text: string) => countWords(text),
}

;(globalThis as { UndertoneCore?: typeof UndertoneCore }).UndertoneCore = UndertoneCore
