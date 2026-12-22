import { ProviderError, describeError } from './errors'
import { anySignal, globalFetch, joinUrl, timeoutSignal, type Fetch, type HttpResponse } from './http'
import type { ChatTurn, CompletionOptions, LanguageModel } from './languageModel'
import type { Prompt } from '../prompts'

/**
 * Models for which the API can re-run a declined request on another model server-side.
 * Claude Haiku 5.5 has no such fallback, so the parameter is left off there.
 */
const SERVER_FALLBACK_MODELS = new Set([
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
])
const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export const CLAUDE_DEFAULT_TIMEOUT_MS = 45_000
const DEFAULT_BASE_URL = 'https://api.anthropic.com'
const API_VERSION = '2023-06-01'

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export interface ClaudeMessageParam {
  role: 'user' | 'assistant'
  content: string | ContentBlock[]
}

/** One Messages API call, before it is put on the wire. */
export interface ClaudeRequest {
  /** The request body, without `betas`. */
  body: Record<string, unknown>
  /** Beta features to switch on, sent as the `anthropic-beta` header. */
  betas: string[]
  signal?: AbortSignal
  timeoutMs: number
}

/** The parts of a Messages API response the app reads. */
export interface ClaudeResponse {
  content: { type: string; text?: string }[]
  stop_reason: string | null
}

/**
 * Delivers a Messages API request. Failures should be thrown as a `ProviderError` built with
 * `claudeHttpError`, `claudeTimeoutError` or `claudeConnectionError` so every transport reports
 * them in the same words. A cancelled request may reject with anything.
 */
export interface ClaudeTransport {
  createMessage(request: ClaudeRequest): Promise<ClaudeResponse>
}

/** A Claude model, reached through any transport; see `claudeHttpTransport` for the plain-`fetch` one. */
export class ClaudeModel implements LanguageModel {
  readonly label: string

  constructor(
    private readonly model: string,
    private readonly transport: ClaudeTransport,
  ) {
    this.label = model
  }

  complete(prompt: Prompt, options?: CompletionOptions): Promise<string> {
    const content: ClaudeMessageParam['content'] = prompt.image
      ? [
          { type: 'image', source: { type: 'base64', media_type: prompt.image.mediaType, data: prompt.image.base64 } },
          { type: 'text', text: prompt.user },
        ]
      : prompt.user
    return this.request(prompt.system, [{ role: 'user', content }], options)
  }

  chat(system: string, turns: ChatTurn[], options?: CompletionOptions): Promise<string> {
    return this.request(system, turns, options)
  }

  private async request(
    system: string,
    messages: ClaudeMessageParam[],
    options: CompletionOptions = {},
  ): Promise<string> {
    const { signal } = options
    const fallback = SERVER_FALLBACK_MODELS.has(this.model)
    let response: ClaudeResponse
    try {
      response = await this.transport.createMessage({
        body: {
          model: this.model,
          max_tokens: 16000,
          // Dictation is latency-sensitive and simple, so reasoning stays shallow unless asked.
          output_config: { effort: options.effort ?? 'low' },
          // The system prompt is the stable part of every request, so it is the part to cache.
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages,
          ...(fallback ? { fallbacks: 'default' } : {}),
        },
        betas: fallback ? [SERVER_FALLBACK_BETA] : [],
        signal,
        timeoutMs: options.timeoutMs ?? CLAUDE_DEFAULT_TIMEOUT_MS,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof ProviderError) throw error
      // Thrown before any request is made, e.g. no API key could be resolved.
      throw new ProviderError(error instanceof Error ? error.message : 'Claude request failed')
    }

    if (response.stop_reason === 'refusal') {
      throw new ProviderError('Claude declined to process this text')
    }
    if (response.stop_reason === 'max_tokens') {
      throw new ProviderError('The result was too long for Claude to return in one response')
    }
    return (Array.isArray(response.content) ? response.content : [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
  }
}

/** An error status from the Anthropic API, in words a person can act on. */
export function claudeHttpError(status: number | null, message: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError('Anthropic rejected the API key', status)
  if (status === 404) return new ProviderError('Anthropic did not recognise the model', status)
  if (status === 429) return new ProviderError('Anthropic is rate limiting requests', status)
  return new ProviderError(`Anthropic returned an error: ${message}`, status)
}

export function claudeTimeoutError(): ProviderError {
  return new ProviderError('Claude took too long to respond')
}

export function claudeConnectionError(): ProviderError {
  return new ProviderError('Could not reach the Anthropic API')
}

export interface ClaudeHttpOptions {
  /** Sent as `x-api-key`. */
  apiKey?: string | null
  /** Sent as `Authorization: Bearer …` when there is no `apiKey`. */
  authToken?: string | null
  /** Defaults to `https://api.anthropic.com`. */
  baseUrl?: string | null
  /** Extra headers for every request. */
  headers?: Record<string, string>
  /** How many times a failed attempt is retried when the failure is worth retrying. */
  maxRetries?: number
  /** Defaults to the global `fetch`. */
  fetch?: Fetch
}

/**
 * Calls the Messages API with nothing but `fetch`, so it runs wherever the core does. Retries
 * like the official SDK: connection failures, timeouts, 408, 409, 429 and 5xx, unless the API
 * says otherwise in `x-should-retry`, waiting as long as `retry-after` asks.
 */
export function claudeHttpTransport(options: ClaudeHttpOptions): ClaudeTransport {
  const maxRetries = options.maxRetries ?? 1
  const send = options.fetch ?? globalFetch

  return {
    async createMessage(request) {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
        'anthropic-version': API_VERSION,
        ...(request.betas.length > 0 ? { 'anthropic-beta': request.betas.join(',') } : {}),
        ...options.headers,
      }
      if (options.apiKey) headers['x-api-key'] = options.apiKey
      else if (options.authToken) headers.authorization = `Bearer ${options.authToken}`
      const url = `${joinUrl(options.baseUrl || DEFAULT_BASE_URL, 'v1/messages')}?beta=true`
      const body = JSON.stringify(request.body)

      for (let attempt = 0; ; attempt++) {
        const retriesLeft = maxRetries - attempt
        request.signal?.throwIfAborted()
        const deadline = timeoutSignal(request.timeoutMs)
        let response: HttpResponse
        try {
          response = await send(url, {
            method: 'POST',
            headers,
            body,
            signal: request.signal ? anySignal([request.signal, deadline]) : deadline,
          })
        } catch (error) {
          if (request.signal?.aborted) throw error
          if (retriesLeft > 0) {
            await sleep(retryDelayMs(null, attempt), request.signal)
            continue
          }
          throw deadline.aborted ? claudeTimeoutError() : claudeConnectionError()
        }

        if (response.ok) {
          try {
            return (await response.json()) as ClaudeResponse
          } catch (error) {
            if (request.signal?.aborted) throw error
            throw deadline.aborted ? claudeTimeoutError() : new ProviderError('Claude returned a reply that could not be read')
          }
        }
        if (retriesLeft > 0 && shouldRetry(response)) {
          await sleep(retryDelayMs(response, attempt), request.signal)
          continue
        }
        throw claudeHttpError(response.status, await errorMessage(response))
      }
    },
  }
}

function shouldRetry(response: HttpResponse): boolean {
  const header = response.headers.get('x-should-retry')
  if (header === 'true') return true
  if (header === 'false') return false
  return response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500
}

function retryDelayMs(response: HttpResponse | null, attempt: number): number {
  let requested: number | undefined
  const millis = response?.headers.get('retry-after-ms')
  if (millis && !Number.isNaN(parseFloat(millis))) requested = parseFloat(millis)
  const after = response?.headers.get('retry-after')
  if (after && !requested) {
    const seconds = parseFloat(after)
    requested = Number.isNaN(seconds) ? Date.parse(after) - Date.now() : seconds * 1000
  }
  if (requested !== undefined && requested > 0 && requested < 60_000) return requested
  return Math.min(0.5 * 2 ** attempt, 8) * (1 - Math.random() * 0.25) * 1000
}

/** Worded like the SDK's errors: the status, then the API's message or the raw body. */
async function errorMessage(response: HttpResponse): Promise<string> {
  const text = await response.text().catch((error: unknown) => describeError(error))
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  const own = (parsed as { message?: unknown } | null | undefined)?.message
  const detail = own
    ? typeof own === 'string'
      ? own
      : JSON.stringify(own)
    : parsed !== undefined && parsed !== null
      ? JSON.stringify(parsed)
      : text
  return detail ? `${response.status} ${detail}` : `${response.status} status code (no body)`
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
