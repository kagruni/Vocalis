// Which speech-to-text models are on their way out, and which request format each model takes.

/** OpenAI's model for recorded audio once the older ones are retired. */
export const CURRENT_OPENAI_TRANSCRIPTION_MODEL = 'gpt-transcribe'

/** The day OpenAI shuts the models below down (ISO date). */
export const TRANSCRIPTION_RETIREMENT_DATE = '2027-02-26'

/** OpenAI transcription models that stop working on {@link TRANSCRIPTION_RETIREMENT_DATE}. */
export const RETIRING_TRANSCRIPTION_MODELS: readonly string[] = [
  'whisper-1',
  'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe',
  'gpt-4o-transcribe-diarize',
]

/**
 * Whether `model` is on OpenAI's shutdown list. Only meaningful for OpenAI itself: a
 * self-hosted Whisper server may call its model `whisper-1` and keep serving it.
 */
export function isRetiringTranscriptionModel(model: string): boolean {
  return RETIRING_TRANSCRIPTION_MODELS.includes(model.trim().toLowerCase())
}

/**
 * How a model wants its hints:
 * - `keywords`: the `gpt-transcribe` family, which takes `languages[]` and `keywords[]`.
 * - `prompt`: everything else (older OpenAI models, Groq, self-hosted Whisper), which takes
 *   `language` and a free-text `prompt`.
 */
export type TranscriptionDialect = 'keywords' | 'prompt'

export function transcriptionDialect(model: string): TranscriptionDialect {
  return /^gpt-transcribe(?:$|[-_.:])/i.test(model.trim()) ? 'keywords' : 'prompt'
}

/** More hints than this add little and risk the request being refused. */
export const MAX_TRANSCRIPTION_KEYWORDS = 100
const MAX_KEYWORD_CHARS = 100

/**
 * Turns dictionary terms into `keywords[]` values: no `<`, `>` or line breaks (the API rejects
 * those), whitespace collapsed, empty and duplicate entries dropped, and the list capped.
 */
export function transcriptionKeywords(vocabulary: readonly string[]): string[] {
  const seen = new Set<string>()
  const keywords: string[] = []
  for (const term of vocabulary) {
    const clean = term
      .replace(/[<>\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_KEYWORD_CHARS)
      .trim()
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    keywords.push(clean)
    if (keywords.length >= MAX_TRANSCRIPTION_KEYWORDS) break
  }
  return keywords
}

/** Whether these settings talk to OpenAI's own service, by preset or by a custom URL pointing there. */
export function isOpenAITranscription(transcription: { provider: string; baseUrl?: string }): boolean {
  if (transcription.provider === 'openai') return true
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/:?#]+)/i.exec((transcription.baseUrl ?? '').trim())?.[1] ?? ''
  return /(^|\.)api\.openai\.com$/i.test(host)
}

/**
 * Moves an OpenAI user off a retiring model. Returns the model they were on when it changed
 * anything, so the app can say why; `null` when nothing needed changing.
 */
export function migrateTranscriptionModel(transcription: {
  provider: string
  baseUrl?: string
  model: string
}): { model: string; replaced: string } | null {
  if (!isOpenAITranscription(transcription) || !isRetiringTranscriptionModel(transcription.model)) return null
  return { model: CURRENT_OPENAI_TRANSCRIPTION_MODEL, replaced: transcription.model }
}
