import { SAMPLE_RATE, encodeWav } from '@undertone/core/audio'
import {
  ChatEndpointModel,
  ClaudeModel,
  ProviderError,
  claudeHttpTransport,
  describeError,
  transcribe,
  type ClaudeTransport,
  type Fetch,
  type LanguageModel,
  type Transcription,
} from '@undertone/core/providers'
import type { ProviderCheck, ProviderTestResult, SecretId } from '@undertone/core/types'
import type { MobileSettings } from './settings'

export type Keys = Record<SecretId, string | null>

/**
 * `scheme://host[:port]`, lower-cased, or `null`. Parsed by hand rather than with `URL`, which
 * the iOS keyboard's JavaScriptCore context does not have (this file is part of its core bundle).
 */
export function urlOrigin(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#@]*@)?([^/?#]+)/i.exec(url.trim())
  if (!match) return null
  const scheme = (match[1] ?? '').toLowerCase()
  let host = (match[3] ?? '').toLowerCase()
  if ((scheme === 'https' && host.endsWith(':443')) || (scheme === 'http' && host.endsWith(':80'))) {
    host = host.slice(0, host.lastIndexOf(':'))
  }
  return `${scheme}://${host}`
}

function sameOrigin(a: string, b: string): boolean {
  const origin = urlOrigin(a)
  return origin !== null && origin === urlOrigin(b)
}

const missingClaudeKey: ClaudeTransport = {
  createMessage: () => Promise.reject(new ProviderError('Add a Claude API key in Settings, or switch cleanup off')),
}

/**
 * The user's speech and language models, ready to call. Built fresh from the current settings
 * and keys whenever either changes; requests go straight from the phone to the provider.
 */
export interface Providers {
  transcribe(request: { wav: Uint8Array; language: string; vocabulary: string[]; signal?: AbortSignal }): Promise<Transcription>
  /** `null` when cleanup is switched off. */
  languageModel(): LanguageModel | null
  /** One small real request to each service, to confirm keys and endpoints. */
  test(): Promise<ProviderTestResult>
  testTranscription(): Promise<ProviderCheck>
  testCleanup(): Promise<ProviderCheck>
}

export function createProviders(settings: Pick<MobileSettings, 'transcription' | 'cleanup'>, keys: Keys, fetch?: Fetch): Providers {
  const { transcription, cleanup } = settings
  const transcriptionKey = keys.transcription?.trim() || null
  // An OpenAI-style cleanup endpoint on the same service as speech-to-text can share its key.
  const chatKey =
    keys.cleanup?.trim() || (sameOrigin(cleanup.baseUrl, transcription.baseUrl) ? transcriptionKey : null)

  let model: LanguageModel | null = null
  if (cleanup.enabled) {
    if (cleanup.provider === 'anthropic') {
      const apiKey = keys.cleanup?.trim() || null
      model = new ClaudeModel(cleanup.model, apiKey ? claudeHttpTransport({ apiKey, fetch }) : missingClaudeKey)
    } else {
      model = new ChatEndpointModel(cleanup.baseUrl, cleanup.model, chatKey, { fetch })
    }
  }

  const providers: Providers = {
    transcribe(request) {
      // Hosted services always need a key; a self-hosted server may not.
      if (!transcriptionKey && transcription.provider !== 'custom') {
        return Promise.reject(new ProviderError('Add a speech-to-text API key in Settings'))
      }
      return transcribe({
        ...request,
        baseUrl: transcription.baseUrl,
        model: transcription.model,
        apiKey: transcriptionKey,
        fetch,
      })
    },

    languageModel: () => model,

    testTranscription: () =>
      check(async () => {
        // A second of silence: cheap, and enough to prove the key and the endpoint.
        await providers.transcribe({ wav: encodeWav(new Int16Array(SAMPLE_RATE)), language: 'auto', vocabulary: [] })
        return `${transcription.model} is responding`
      }),

    testCleanup: () =>
      check(async () => {
        if (!model) return 'Cleanup is switched off'
        await model.complete({ system: 'Reply with the single word "ready".', user: 'Are you there?' })
        return `${model.label} is responding`
      }),

    async test() {
      const [transcriptionCheck, cleanupCheck] = await Promise.all([providers.testTranscription(), providers.testCleanup()])
      return { transcription: transcriptionCheck, cleanup: cleanupCheck }
    },
  }
  return providers
}

async function check(run: () => Promise<string>): Promise<ProviderCheck> {
  try {
    return { ok: true, detail: await run() }
  } catch (error) {
    return { ok: false, detail: describeError(error) }
  }
}
