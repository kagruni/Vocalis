// The OpenAI-style `/audio/transcriptions` endpoint. OpenAI, Groq and most self-hosted Whisper
// servers all speak this dialect; `openai.ts`, `groq.ts` and `custom.ts` share it.

import { stripVocabularyEcho } from '../../text'
import { joinUrl } from '../http'
import { transcriptionDialect, transcriptionKeywords } from '../transcriptionModels'
import { encodeMultipart, providerRequest } from './shared'
import type { FileTranscriptionRequest, Transcription } from './types'

/** Speech models accept only a short hint; past this the tail is ignored anyway. */
const MAX_PROMPT_CHARS = 800

/** Sends audio to an OpenAI-style `/audio/transcriptions` endpoint. */
export async function transcribe(request: FileTranscriptionRequest): Promise<Transcription> {
  const { body, contentType } = encodeMultipart(transcriptionFields(request), { data: request.wav })
  const response = await providerRequest(
    { service: 'The transcription service', baseUrl: request.baseUrl, signal: request.signal, fetch: request.fetch },
    joinUrl(request.baseUrl, 'audio/transcriptions'),
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        ...(request.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
      },
      body,
    },
  )
  const heard = parseTranscription(await response.json())
  // A free-text prompt can be repeated back at the end of the transcript; keywords are not.
  if (transcriptionDialect(request.model) === 'keywords') return heard
  return { ...heard, text: stripVocabularyEcho(heard.text, request.vocabulary) }
}

/**
 * Reads the JSON body of a successful `/audio/transcriptions` response. Exported for hosts that
 * make the upload themselves (the iOS keyboard streams the audio from a file) but still want the
 * core to interpret the answer.
 */
export function parseTranscription(body: unknown): Transcription {
  const result = (typeof body === 'object' && body !== null ? body : {}) as {
    text?: unknown
    language?: unknown
    languages?: unknown
    segments?: unknown
  }
  const detected = Array.isArray(result.languages) ? result.languages.find((code) => typeof code === 'string') : result.language
  const confidence = segmentConfidence(result.segments)
  return {
    text: typeof result.text === 'string' ? result.text : '',
    language: typeof detected === 'string' ? detected : null,
    ...(confidence === null ? {} : { confidence }),
  }
}

/** The average log-probability of a `verbose_json` answer's segments, weighted by their length. */
function segmentConfidence(segments: unknown): number | null {
  if (!Array.isArray(segments)) return null
  let total = 0
  let weight = 0
  for (const segment of segments) {
    if (typeof segment !== 'object' || segment === null) continue
    const { avg_logprob: logprob, start, end } = segment as Record<string, unknown>
    if (typeof logprob !== 'number' || !Number.isFinite(logprob)) continue
    const length = typeof start === 'number' && typeof end === 'number' && end > start ? end - start : 1
    total += logprob * length
    weight += length
  }
  return weight > 0 ? total / weight : null
}

/**
 * Whisper models answer `verbose_json` with the language they heard and how sure they were;
 * plain `json` has the text alone. Newer OpenAI models only take `json`.
 */
function responseFormat(model: string): string {
  return /whisper/i.test(model) ? 'verbose_json' : 'json'
}

/**
 * The form fields besides the audio. The `gpt-transcribe` family takes `languages[]` and
 * `keywords[]` (and must not also get `language`); older models, Groq and self-hosted Whisper
 * servers take `language` and a free-text `prompt`.
 */
export function transcriptionFields(
  request: Pick<FileTranscriptionRequest, 'model' | 'language' | 'vocabulary'>,
): [name: string, value: string][] {
  const fields: [string, string][] = [
    ['model', request.model],
    ['response_format', responseFormat(request.model)],
  ]
  const language = request.language === 'auto' ? null : request.language
  if (transcriptionDialect(request.model) === 'keywords') {
    if (language) fields.push(['languages[]', language])
    for (const keyword of transcriptionKeywords(request.vocabulary)) fields.push(['keywords[]', keyword])
  } else {
    if (language) fields.push(['language', language])
    if (request.vocabulary.length > 0) fields.push(['prompt', request.vocabulary.join(', ').slice(0, MAX_PROMPT_CHARS)])
  }
  return fields
}
