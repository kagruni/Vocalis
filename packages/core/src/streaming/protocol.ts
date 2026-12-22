// OpenAI's realtime transcription protocol, as plain data: the URL, the events we send, and the
// events we understand. No sockets here; the host supplies one (see `RealtimeConnect`).

import { pcm16ToBase64 } from '../audio/resample'
import { transcriptionKeywords } from '../providers/transcriptionModels'
import type { StreamingDelay } from '../types'

/** The socket takes PCM16 mono at this rate. */
export const REALTIME_SAMPLE_RATE = 24_000

/** Free-text prompts past this length are refused or ignored. */
const MAX_PROMPT_CHARS = 800

/**
 * The realtime endpoint next to an OpenAI-style REST base URL:
 * `https://api.openai.com/v1` → `wss://api.openai.com/v1/realtime?intent=transcription`.
 */
export function realtimeUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  const socketBase = trimmed.replace(/^http(s?):\/\//i, (_match, secure: string) => (secure ? 'wss://' : 'ws://'))
  return `${socketBase}/realtime?intent=transcription`
}

export interface RealtimeSessionOptions {
  model: string
  /** `auto`, or an ISO 639-1 code. */
  language: string
  /** Names and jargon to bias recognition toward. */
  vocabulary: string[]
  /** A description of the recording. */
  prompt?: string
  delay?: StreamingDelay
}

/**
 * The `session.update` that sets up a transcription-only session: 24 kHz PCM in, the given
 * model, and no server turn detection, because we decide where turns end.
 *
 * The `gpt-transcribe` family (live or not) takes `languages` and `keywords`; other models take
 * a single `language` and a free-text `prompt`. Only live models take `delay`.
 */
export function sessionUpdateEvent(options: RealtimeSessionOptions): Record<string, unknown> {
  const model = options.model.trim()
  const language = options.language === 'auto' ? null : options.language
  const keywordsDialect = /^gpt-(?:live-)?transcribe(?:$|[-_.:])/i.test(model)
  const transcription: Record<string, unknown> = { model }
  if (keywordsDialect) {
    if (language) transcription.languages = [language]
    const keywords = transcriptionKeywords(options.vocabulary)
    if (keywords.length > 0) transcription.keywords = keywords
    if (options.prompt?.trim()) transcription.prompt = options.prompt.trim().slice(0, MAX_PROMPT_CHARS)
  } else {
    if (language) transcription.language = language
    const prompt = [options.prompt?.trim(), options.vocabulary.join(', ')].filter(Boolean).join('\n')
    if (prompt) transcription.prompt = prompt.slice(0, MAX_PROMPT_CHARS)
  }
  if (options.delay && /live/i.test(model)) transcription.delay = options.delay
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
          transcription,
          turn_detection: null,
        },
      },
    },
  }
}

/** Audio at {@link REALTIME_SAMPLE_RATE}, as an `input_audio_buffer.append` event. */
export function appendEvent(pcm24k: Int16Array): string {
  return JSON.stringify({ type: 'input_audio_buffer.append', audio: pcm16ToBase64(pcm24k) })
}

export const COMMIT_EVENT = JSON.stringify({ type: 'input_audio_buffer.commit' })

/**
 * An `input_audio_buffer.commit` carrying our own `event_id`. When the server refuses it, its
 * `error` event names that id in `error.event_id`, so the refusal is pinned on the right turn.
 */
export function commitEvent(eventId: string): string {
  return JSON.stringify({ type: 'input_audio_buffer.commit', event_id: eventId })
}

/** The server events the client acts on, flattened. */
export type RealtimeServerEvent =
  | { type: 'session.created' }
  | { type: 'session.updated' }
  | { type: 'committed'; itemId: string }
  | { type: 'delta'; itemId: string; contentIndex: number; delta: string }
  | { type: 'completed'; itemId: string; contentIndex: number; transcript: string; language: string | null }
  | { type: 'failed'; itemId: string; message: string }
  /** `eventId` is the client event that caused it, when the server says. */
  | { type: 'error'; message: string; code: string | null; eventId: string | null }
  | { type: 'other'; name: string }

const TRANSCRIPTION = 'conversation.item.input_audio_transcription'

/** Reads one server message. `null` when it is not JSON or has no type. */
export function parseServerEvent(data: string): RealtimeServerEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const event = raw as Record<string, unknown>
  const type = typeof event.type === 'string' ? event.type : null
  if (!type) return null
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const index = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  switch (type) {
    case 'session.created':
    case 'transcription_session.created':
      return { type: 'session.created' }
    case 'session.updated':
    case 'transcription_session.updated':
      return { type: 'session.updated' }
    case 'input_audio_buffer.committed':
      return text(event.item_id) ? { type: 'committed', itemId: text(event.item_id) } : null
    case `${TRANSCRIPTION}.delta`:
      return { type: 'delta', itemId: text(event.item_id), contentIndex: index(event.content_index), delta: text(event.delta) }
    case `${TRANSCRIPTION}.completed`: {
      const languages = Array.isArray(event.languages) ? event.languages : []
      const detected = languages.find((code) => typeof code === 'string') ?? event.language
      return {
        type: 'completed',
        itemId: text(event.item_id),
        contentIndex: index(event.content_index),
        transcript: text(event.transcript),
        language: typeof detected === 'string' && detected ? detected : null,
      }
    }
    case `${TRANSCRIPTION}.failed`:
      return { type: 'failed', itemId: text(event.item_id), message: errorMessage(event.error) || 'Transcription failed' }
    case 'error': {
      const error = typeof event.error === 'object' && event.error !== null ? (event.error as Record<string, unknown>) : {}
      return {
        type: 'error',
        message: errorMessage(event.error) || 'The live transcription service reported an error',
        code: typeof error.code === 'string' ? error.code : null,
        eventId: typeof error.event_id === 'string' && error.event_id ? error.event_id : null,
      }
    }
    default:
      return { type: 'other', name: type }
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null) {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string') return message
  }
  return ''
}
