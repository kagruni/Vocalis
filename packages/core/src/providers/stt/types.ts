// The contract every speech-to-text provider module implements. One module per provider lives
// next to this file (`openai.ts`, `groq.ts`, …) and is listed in the registry (`index.ts`).

import type { StreamingDelay, TranscriptionProvider } from '../../types'
import type { RealtimeConnect } from '../../streaming/realtime'
import type { StreamingTranscriber } from '../../streaming/types'
import type { Fetch } from '../http'

/** One entry in a provider's model menu. */
export interface ModelOption {
  /** What is sent to the service. */
  id: string
  label: string
  /** A few words shown after the label, e.g. "Fastest, cheapest". */
  note?: string
  recommended?: boolean
  /** Set for a model on its way out, and shown, e.g. 'Shuts down 26 Feb 2027'. Listed last. */
  deprecated?: string
}

/** A recording to transcribe in one request. */
export interface FileTranscriptionRequest {
  /** The REST base URL (the provider's default, or the user's own for `custom`). */
  baseUrl: string
  /** `null` only for providers that do not need one (a self-hosted server). */
  apiKey: string | null
  model: string
  /** A complete WAV file: 16 kHz, mono, 16-bit PCM. */
  wav: Uint8Array
  /** `auto`, or an ISO 639-1 code. */
  language: string
  /** Names and jargon to bias recognition toward. */
  vocabulary: string[]
  signal?: AbortSignal
  /** Defaults to the global `fetch`. */
  fetch?: Fetch
}

export interface Transcription {
  text: string
  /** The language the service detected or was told (ISO 639-1 where it says), else `null`. */
  language: string | null
  /**
   * How sure the model was of the words: their average log-probability (0 is certain, lower is
   * less sure). Only Whisper models say; used to pick between the same audio heard as
   * different languages.
   */
  confidence?: number
}

/** What a provider needs to open live transcription sockets. */
export interface StreamingConfig {
  /** The REST base URL; derive the socket URL from it (see `socketUrl` in `./shared`). */
  baseUrl: string
  apiKey: string | null
  model: string
  /** Only set for providers with `liveDelays`. */
  delay?: StreamingDelay
  /** Opens a WebSocket on the host (desktop: `ws`; mobile: React Native's WebSocket). */
  connect: RealtimeConnect
  /** For a REST call before the socket opens (a temporary token, say). Defaults to the global `fetch`. */
  fetch?: Fetch
}

export interface TranscriptionProviderModule {
  id: TranscriptionProvider
  label: string
  /** The default REST base URL. Only `custom` lets the user change it. */
  baseUrl: string
  /** Environment variable consulted when no key has been saved in the app. */
  envKey: string | null
  /** Where to create a key (a console URL), shown as "Get a key". */
  keyUrl: string | null
  /** `false` only for `custom`: a self-hosted server may not need a key. */
  needsKey: boolean
  /** Models for recorded audio. Empty means a free-text field only. */
  fileModels: ModelOption[]
  defaultModel: string
  /** Models for live transcription. `[]` and `null` mean the provider does not stream. */
  liveModels: ModelOption[]
  defaultLiveModel: string | null
  /** Whether OpenAI's latency/accuracy delay setting applies to the live models. */
  liveDelays?: boolean
  /** Transcribes a whole recording. Throws a `ProviderError` with a message fit to show the user. */
  transcribeFile(request: FileTranscriptionRequest): Promise<Transcription>
  /** Live transcription. Leave it out until the provider streams; recordings are then sent as files. */
  createStreaming?(config: StreamingConfig): StreamingTranscriber
}
