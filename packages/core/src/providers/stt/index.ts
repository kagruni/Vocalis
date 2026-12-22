// The speech-to-text providers, and how the settings pick one. Each provider is one module in
// this folder implementing `TranscriptionProviderModule` (see `./types`).

import type { RealtimeConnect } from '../../streaming/realtime'
import type { StreamingTranscriber } from '../../streaming/types'
import type { Settings, StreamingDelay, TranscriptionProvider, TranscriptionSecretId } from '../../types'
import { ProviderError } from '../errors'
import type { Fetch } from '../http'
import { isOpenAITranscription } from '../transcriptionModels'
import { custom } from './custom'
import { elevenlabs } from './elevenlabs'
import { groq } from './groq'
import { mistral } from './mistral'
import { DEFAULT_STREAMING_DELAY, openai } from './openai'
import { soniox } from './soniox'
import type { FileTranscriptionRequest, TranscriptionProviderModule, Transcription } from './types'
import { xai } from './xai'

/** Every provider, in the order the settings list them. */
export const TRANSCRIPTION_PROVIDERS: Record<TranscriptionProvider, TranscriptionProviderModule> = {
  openai,
  groq,
  xai,
  mistral,
  elevenlabs,
  soniox,
  custom,
}

export const TRANSCRIPTION_PROVIDER_IDS = Object.keys(TRANSCRIPTION_PROVIDERS) as TranscriptionProvider[]

/** The module for a provider id. An id this version does not know is treated as a custom server. */
export function providerInfo(id: string): TranscriptionProviderModule {
  return (TRANSCRIPTION_PROVIDERS as Record<string, TranscriptionProviderModule | undefined>)[id] ?? custom
}

/** Where a provider's speech-to-text key is saved (desktop). */
export function transcriptionSecretId(provider: TranscriptionProvider): TranscriptionSecretId {
  return `transcription:${provider}`
}

/** Whether a provider can transcribe live: it lists live models and its module implements streaming. */
export function supportsStreaming(module: TranscriptionProviderModule): boolean {
  return module.liveModels.length > 0 && typeof module.createStreaming === 'function'
}

/** Transcribes a recording with the provider the settings name. */
export function transcribeWith(
  transcription: Pick<Settings['transcription'], 'provider' | 'baseUrl' | 'model'>,
  request: Omit<FileTranscriptionRequest, 'baseUrl' | 'model'>,
): Promise<Transcription> {
  const module = providerInfo(transcription.provider)
  // Hosted services always need a key; a self-hosted server may not.
  if (module.needsKey && !request.apiKey) return Promise.reject(new ProviderError(`Add an ${module.label} speech-to-text API key in Settings`))
  return module.transcribeFile({
    ...request,
    baseUrl: transcription.baseUrl.trim() || module.baseUrl,
    model: transcription.model.trim() || module.defaultModel,
  })
}

type StreamingSettings = Pick<Settings['transcription'], 'provider' | 'baseUrl' | 'streaming' | 'liveModel' | 'delay'>

/** The module that streams for these settings: a custom URL pointing at OpenAI streams as OpenAI. */
export function streamingProvider(transcription: Pick<Settings['transcription'], 'provider' | 'baseUrl'>): TranscriptionProviderModule {
  const module = providerInfo(transcription.provider)
  return module.id === 'custom' && isOpenAITranscription(transcription) ? openai : module
}

/** Whether these settings stream audio while the user speaks: not switched off, and the provider can. */
export function streamingEnabled(transcription: Pick<StreamingSettings, 'provider' | 'baseUrl' | 'streaming'>): boolean {
  return (transcription.streaming ?? 'auto') !== 'off' && supportsStreaming(streamingProvider(transcription))
}

/**
 * The live model and delay to use. A saved live model that belongs to another provider's list
 * (left over from before a switch) gives way to this provider's default; one the user typed
 * themselves, in no list, is kept. `delay` is only set for providers with `liveDelays`.
 */
export function streamingModel(transcription: StreamingSettings): { model: string; delay?: StreamingDelay } {
  const module = streamingProvider(transcription)
  const fallback = module.defaultLiveModel ?? ''
  const saved = transcription.liveModel?.trim() ?? ''
  let model = saved || fallback
  if (saved && !module.liveModels.some((option) => option.id === saved)) {
    const elsewhere = TRANSCRIPTION_PROVIDER_IDS.some((id) => id !== module.id && providerInfo(id).liveModels.some((option) => option.id === saved))
    if (elsewhere) model = fallback
  }
  return module.liveDelays ? { model, delay: transcription.delay ?? DEFAULT_STREAMING_DELAY } : { model }
}

/**
 * The live transcriber for these settings, or `null` when streaming is off, the provider cannot
 * stream, or a key it needs is missing (recordings are then sent as files).
 */
export function streamingFor(
  transcription: StreamingSettings,
  options: { apiKey: string | null; connect: RealtimeConnect; fetch?: Fetch },
): StreamingTranscriber | null {
  if (!streamingEnabled(transcription)) return null
  const module = streamingProvider(transcription)
  if (module.needsKey && !options.apiKey) return null
  const { model, delay } = streamingModel(transcription)
  if (!model || !module.createStreaming) return null
  return module.createStreaming({
    baseUrl: transcription.baseUrl.trim() || module.baseUrl,
    apiKey: options.apiKey,
    model,
    ...(delay ? { delay } : {}),
    connect: options.connect,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
}

export { parseTranscription, transcribe, transcriptionFields } from './openaiCompatible'
export { encodeMultipart, languageOrNull, pcm16Bytes, providerRequest, sleep, socketUrl, streamingTranscriber, type MultipartFile } from './shared'
export type { FileTranscriptionRequest, ModelOption, StreamingConfig, Transcription, TranscriptionProviderModule } from './types'
