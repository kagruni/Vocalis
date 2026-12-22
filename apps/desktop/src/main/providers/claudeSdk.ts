import Anthropic from '@anthropic-ai/sdk'
import {
  CLAUDE_DEFAULT_TIMEOUT_MS,
  ProviderError,
  claudeConnectionError,
  claudeHttpError,
  claudeHttpTransport,
  claudeTimeoutError,
  type ClaudeTransport,
} from '@undertone/core/providers'

/** Where to save a key, for messages that ask the person to do so. */
const SAVE_KEY_HINT = 'save a Claude key in Settings → Models & keys'

/**
 * How the desktop app reaches Claude. A key saved in Settings goes through the core's plain
 * `fetch` client, the same one the phone uses. With no saved key, the official SDK is given
 * `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` from `env`, and falls
 * back to an `ant` profile when neither credential is set.
 */
export function claudeTransport(apiKey: string | null, env: NodeJS.ProcessEnv = process.env): ClaudeTransport {
  if (apiKey) return claudeHttpTransport({ apiKey, baseUrl: env.ANTHROPIC_BASE_URL || null, maxRetries: 1 })
  return sdkTransport(env)
}

/** The credential the SDK will send, read the way the SDK reads it (trimmed, empty means unset). */
interface EnvCredentials {
  apiKey: string | null
  authToken: string | null
  baseURL: string | null
  /** The variable the server will judge: the SDK prefers the API key over the auth token. */
  source: 'ANTHROPIC_API_KEY' | 'ANTHROPIC_AUTH_TOKEN' | null
}

function envCredentials(env: NodeJS.ProcessEnv): EnvCredentials {
  const read = (name: string): string | null => env[name]?.trim() || null
  const apiKey = read('ANTHROPIC_API_KEY')
  const authToken = read('ANTHROPIC_AUTH_TOKEN')
  const source = apiKey ? 'ANTHROPIC_API_KEY' : authToken ? 'ANTHROPIC_AUTH_TOKEN' : null
  return { apiKey, authToken, baseURL: read('ANTHROPIC_BASE_URL'), source }
}

/** Messages API calls through the SDK, with credentials taken from `env` (or an `ant` profile). */
export function sdkTransport(env: NodeJS.ProcessEnv = process.env): ClaudeTransport {
  let client: Anthropic | null = null
  let credentials: EnvCredentials | null = null
  return {
    async createMessage({ body, betas, signal, timeoutMs }) {
      try {
        // Created on first use so that a missing credential surfaces as a request failure, not a crash.
        // Explicit `null`s stop the SDK reading `process.env` itself, while still letting it fall back
        // to an `ant` profile (and that profile's base URL) when no credential is given.
        credentials ??= envCredentials(env)
        client ??= new Anthropic({
          apiKey: credentials.apiKey,
          authToken: credentials.authToken,
          baseURL: credentials.baseURL,
          maxRetries: 1,
          timeout: CLAUDE_DEFAULT_TIMEOUT_MS,
        })
        const params = { ...body, ...(betas.length > 0 ? { betas } : {}) } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming
        return await client.beta.messages.create(params, { signal, timeout: timeoutMs })
      } catch (error) {
        if (signal?.aborted) throw error
        throw toProviderError(error, credentials ?? envCredentials(env))
      }
    },
  }
}

function toProviderError(error: unknown, credentials: EnvCredentials): ProviderError {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return claudeTimeoutError()
  if (error instanceof Anthropic.APIConnectionError) return claudeConnectionError()
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? null
    if ((status === 401 || status === 403) && credentials.source) {
      // Usually a token meant for another tool, inherited from the shell that launched the app.
      const rejectedBy = credentials.baseURL ? 'The server in ANTHROPIC_BASE_URL' : 'Claude'
      return new ProviderError(
        `${rejectedBy} rejected the key from the ${credentials.source} environment variable; ${SAVE_KEY_HINT}`,
        status,
      )
    }
    return claudeHttpError(status, error.message)
  }
  if (error instanceof Error) {
    // Thrown before any request is made: no environment variable or `ant` profile had a credential.
    if (error.message.startsWith('Could not resolve authentication method')) {
      return new ProviderError(`No Claude key found; ${SAVE_KEY_HINT}`)
    }
    return new ProviderError(error.message)
  }
  return new ProviderError('Claude request failed')
}
