import type { ProviderCheck, ProviderTestResult, SecretStatus, Settings, TranscriptionProvider } from '@undertone/core/types'
import { encodeWav, SAMPLE_RATE } from '@undertone/core/audio'
import { streamingModel, type RealtimeConnect, type StreamingTranscriber } from '@undertone/core/streaming'
import { separatorAvailability } from '@undertone/core/speakers'
import type { SecretStore } from '../store/secretStore'
import { OpenAISeparator } from '../meetings/speakers/openaiSeparator'
import { claudeTransport } from './claudeSdk'
import { wsConnect } from './realtime'
import {
  ChatEndpointModel,
  chatProviderInfo,
  cleanupSecretId,
  ClaudeModel,
  ProviderError,
  TRANSCRIPTION_PROVIDER_IDS,
  describeError,
  providerInfo,
  streamingFor,
  modelAllowedFor,
  type LanguageModel,
  type ModelUse,
  transcribeWith,
  transcriptionSecretId,
  type Transcription,
} from '@undertone/core/providers'

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/** Turns the user's provider settings and saved keys into ready-to-call clients. */
export class ProviderResolver {
  private cached: { key: string; model: LanguageModel } | null = null

  constructor(
    private readonly settings: () => Settings,
    private readonly secrets: SecretStore,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly connect: RealtimeConnect = wsConnect,
  ) {}

  /** A provider's speech-to-text key: the one saved for it, else its environment variable. */
  private keyFor(provider: TranscriptionProvider): string | null {
    const stored = this.secrets.get(transcriptionSecretId(provider))
    if (stored) return stored
    const envKey = providerInfo(provider).envKey
    return (envKey && this.env[envKey]) || null
  }

  private transcriptionKey(): string | null {
    return this.keyFor(this.settings().transcription.provider)
  }

  private cleanupEndpoint(): string {
    const { cleanup } = this.settings()
    return chatProviderInfo(cleanup.provider)?.baseUrl ?? cleanup.baseUrl
  }

  private cleanupKey(): { key: string | null; source: SecretStatus['cleanup'] } {
    const stored = this.secrets.get(cleanupSecretId(this.settings().cleanup.provider))
    if (stored) return { key: stored, source: 'stored' }
    const { cleanup, transcription } = this.settings()
    if (cleanup.provider === 'anthropic') {
      const key = this.env.ANTHROPIC_API_KEY || this.env.ANTHROPIC_AUTH_TOKEN || null
      return { key, source: key ? 'environment' : 'none' }
    }
    const hosted = chatProviderInfo(cleanup.provider)
    if (hosted) {
      const key = this.keyFor(hosted.id)
      if (key) return { key, source: 'reused' }
      // A custom transcription URL can still be the selected hosted service. Reuse its key
      // when the origins match, so changing only the cleanup model does not lose credentials.
      if (sameOrigin(hosted.baseUrl, transcription.baseUrl)) {
        const transcriptionKey = this.keyFor(transcription.provider)
        return { key: transcriptionKey, source: transcriptionKey ? 'reused' : 'none' }
      }
      return { key: null, source: 'none' }
    }
    if (sameOrigin(cleanup.baseUrl, transcription.baseUrl)) {
      const key = this.transcriptionKey()
      return { key, source: key ? 'reused' : 'none' }
    }
    const provider = TRANSCRIPTION_PROVIDER_IDS.find((id) => id !== 'custom' && sameOrigin(cleanup.baseUrl, providerInfo(id).baseUrl))
    const key = provider ? this.keyFor(provider) : null
    return { key, source: key ? 'reused' : 'none' }
  }

  secretStatus(): SecretStatus {
    const cleanupStatus = this.cleanupKey()
    return {
      transcription: this.secrets.get(transcriptionSecretId(this.settings().transcription.provider))
        ? 'stored'
        : this.transcriptionKey()
          ? 'environment'
          : 'none',
      cleanup: cleanupStatus.source,
    }
  }

  /** Transcribes a recording with the chosen provider (dictations, retries and meeting pieces). */
  transcribe(request: { wav: Uint8Array; language: string; vocabulary: string[]; signal?: AbortSignal }): Promise<Transcription> {
    return transcribeWith(this.settings().transcription, { ...request, apiKey: this.transcriptionKey() })
  }

  /**
   * The live transcriber, when streaming is on, the provider can stream and there is a key to
   * use; `null` otherwise, and recordings are sent as files.
   */
  streaming(): StreamingTranscriber | null {
    return streamingFor(this.settings().transcription, { apiKey: this.transcriptionKey(), connect: this.connect })
  }

  /**
   * The speaker separator, or why there is none: switched off, not OpenAI, no key, or past the
   * diarization model's shutdown date. `now` is passed in so that date can be tested.
   */
  separator(now: number = Date.now()): { separator: OpenAISeparator } | { off: true } | { unavailable: string } {
    const { transcription, speakers } = this.settings()
    const apiKey = this.transcriptionKey()
    const availability = separatorAvailability({ method: speakers.separate, provider: transcription.provider, hasKey: !!apiKey, now })
    if (!availability.ok) return availability.reason === 'off' ? { off: true } : { unavailable: availability.message }
    return { separator: new OpenAISeparator({ baseUrl: transcription.baseUrl, apiKey }) }
  }

  /** The cleanup model, or `null` when it is switched off for this use. */
  languageModel(use: ModelUse): LanguageModel | null {
    const { cleanup } = this.settings()
    if (!modelAllowedFor(cleanup, use)) return null
    const endpoint = this.cleanupEndpoint()
    const hosted = chatProviderInfo(cleanup.provider)
    // Claude's SDK handles environment credentials and profiles itself. Only pass an explicit
    // saved key here so ANTHROPIC_BASE_URL and ant-profile behavior remain unchanged.
    const apiKey = cleanup.provider === 'anthropic' ? this.secrets.get(cleanupSecretId('anthropic')) : this.cleanupKey().key
    const key = JSON.stringify([cleanup.provider, cleanup.model, endpoint, apiKey])
    if (this.cached?.key !== key) {
      const model =
        cleanup.provider === 'anthropic'
          ? new ClaudeModel(cleanup.model, claudeTransport(apiKey, this.env))
          : new ChatEndpointModel(endpoint, cleanup.model, apiKey, {
              ...(hosted ? { service: `${hosted.label} cleanup model`, missingKeyMessage: `Add an ${hosted.label} API key in Settings` } : {}),
            })
      this.cached = { key, model }
    }
    return this.cached.model
  }

  /** Makes one small real request to each configured service, to confirm keys and endpoints. */
  async test(): Promise<ProviderTestResult> {
    const check = async (run: () => Promise<string>): Promise<ProviderCheck> => {
      try {
        return { ok: true, detail: await run() }
      } catch (error) {
        return { ok: false, detail: describeError(error) }
      }
    }
    const [transcription, cleanup] = await Promise.all([
      check(async () => {
        const live = this.streaming()
        const [file, stream] = await Promise.allSettled([
          this.transcribe({ wav: encodeWav(new Int16Array(SAMPLE_RATE)), language: 'auto', vocabulary: [] }),
          live ? testStreaming(live) : Promise.resolve(),
        ])
        if (file.status === 'rejected') throw file.reason
        const { provider, model } = this.settings().transcription
        const responding = `${providerInfo(provider).label} ${model} is responding`
        if (!live) return responding
        const liveModel = streamingModel(this.settings().transcription).model
        if (stream.status === 'rejected') {
          throw new ProviderError(`${responding}, but live transcription with ${liveModel} failed: ${describeError(stream.reason)}`)
        }
        return `${responding}, and live transcription with ${liveModel} works`
      }),
      check(async () => {
        // Commands and Polish use the model whatever the switches say, so a model with a key is checked.
        const inUse = modelAllowedFor(this.settings().cleanup, 'links') || this.cleanupKey().key !== null
        const model = inUse ? this.languageModel('request') : null
        if (!model) return 'Cleanup is switched off'
        await model.complete({ system: 'Reply with the single word "ready".', user: 'Are you there?' })
        return `${model.label} is responding`
      }),
    ])
    return { transcription, cleanup }
  }
}

/** Opens a live session, commits a second of audio, and waits for its transcript. */
async function testStreaming(live: StreamingTranscriber): Promise<void> {
  const stream = live.start({ language: 'auto', vocabulary: [] })
  try {
    const failure = new Promise<never>((_resolve, reject) => stream.on('error', reject))
    const final = new Promise<{ via: string; error?: string }>((resolve) => stream.on('final', (_id, _text, _span, info) => resolve(info)))
    await Promise.race([stream.ready, failure])
    stream.append(new Int16Array(SAMPLE_RATE))
    stream.commit({ startMs: 0, endMs: 1000 })
    const info = await Promise.race([final, failure])
    if (info.via !== 'stream') throw new ProviderError(info.error ?? 'No transcript came back')
  } finally {
    stream.cancel()
  }
}
