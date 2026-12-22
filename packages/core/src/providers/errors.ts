import type { HttpResponse } from './http'

/** A failure talking to a speech or language model, with a message fit to show the user. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

/**
 * Maps an HTTP failure to something a person can act on. Reads the message from OpenAI-style
 * bodies (`{ error: { message } }` or `{ error: "…" }`) and the other common shapes
 * (`{ message }`, `{ detail: "…" }`, `{ detail: { message } }`, `{ detail: [{ msg }] }`).
 */
export async function errorFromResponse(service: string, response: HttpResponse): Promise<ProviderError> {
  let detail = ''
  try {
    detail = errorDetail(await response.json())
  } catch {
    // Not JSON; the status code alone will have to do.
  }
  const status = response.status
  const summary =
    status === 401 || status === 403
      ? `${service} rejected the API key`
      : status === 404
        ? `${service} did not recognise the endpoint or model`
        : status === 429
          ? `${service} is rate limiting requests`
          : status >= 500
            ? `${service} is having trouble (${status})`
            : `${service} returned an error (${status})`
  // An auth failure needs no elaboration, and some services answer with a paragraph.
  const showDetail = detail && status !== 401 && status !== 403
  return new ProviderError(showDetail ? `${summary}: ${shorten(detail)}` : summary, status)
}

function errorDetail(body: unknown): string {
  if (typeof body !== 'object' || body === null) return ''
  const { error, message, detail } = body as { error?: unknown; message?: unknown; detail?: unknown }
  const messageOf = (value: unknown): unknown =>
    typeof value === 'object' && value !== null ? (value as { message?: unknown; msg?: unknown }).message ?? (value as { msg?: unknown }).msg : value
  const candidates = [messageOf(error), message, messageOf(Array.isArray(detail) ? detail[0] : detail)]
  return (candidates.find((candidate) => typeof candidate === 'string' && candidate.trim()) as string | undefined) ?? ''
}

/** Messages end up on a small floating pill, so keep to the first sentence or so. */
function shorten(detail: string, limit = 140): string {
  const firstSentence = /^.*?[.!?](?=\s|$)/s.exec(detail)?.[0] ?? detail
  const text = firstSentence.replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text
}

export function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'unknown error'
}
