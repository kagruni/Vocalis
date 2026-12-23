import type { CleanupProvider, CleanupSecretId, Settings } from '../types'

export {
  CLAUDE_DEFAULT_TIMEOUT_MS,
  ClaudeModel,
  claudeConnectionError,
  claudeHttpError,
  claudeHttpTransport,
  claudeTimeoutError,
  type ClaudeHttpOptions,
  type ClaudeMessageParam,
  type ClaudeRequest,
  type ClaudeResponse,
  type ClaudeTransport,
} from './claude'
export { ChatEndpointModel } from './chatEndpoint'
export {
  CHAT_PROVIDERS,
  CHAT_PROVIDER_IDS,
  chatProviderInfo,
  migrateChatModel,
  RETIRED_CHAT_MODELS,
  type ChatProviderModule,
  type HostedChatProvider,
} from './chat'
export { ProviderError, describeError, errorFromResponse } from './errors'
export {
  anySignal,
  globalFetch,
  joinUrl,
  timeoutSignal,
  withTimeout,
  type ByteStreamReader,
  type Fetch,
  type HttpRequestInit,
  type HttpResponse,
} from './http'
export type { ChatTurn, CompletionOptions, LanguageModel } from './languageModel'
export type { TranscriptionRequest } from './transcription'

/**
 * What the cleanup model is wanted for. `request` is something the user just asked for (a command,
 * Polish, a screen question, building a voice profile).
 */
export type ModelUse = 'dictation' | 'meetings' | 'links' | 'request'

/**
 * Whether the settings let the cleanup model be used for this. A request always is; link labels
 * have a switch of their own, but happen unasked, so they stop when both main switches are off.
 */
export function modelAllowedFor({ enabled, meetings = enabled }: Pick<Settings['cleanup'], 'enabled' | 'meetings'>, use: ModelUse): boolean {
  if (use === 'dictation') return enabled
  if (use === 'meetings') return meetings
  return use === 'request' || enabled || meetings
}

/** Where desktop stores the override for a selected cleanup provider. */
export function cleanupSecretId(provider: CleanupProvider): CleanupSecretId {
  return `cleanup:${provider}`
}
// Speech-to-text providers. `streamingEnabled` / `streamingModel` are exported from `../streaming`.
export {
  TRANSCRIPTION_PROVIDERS,
  TRANSCRIPTION_PROVIDER_IDS,
  encodeMultipart,
  languageOrNull,
  parseTranscription,
  pcm16Bytes,
  providerInfo,
  providerRequest,
  sleep,
  socketUrl,
  streamingFor,
  streamingProvider,
  streamingTranscriber,
  supportsStreaming,
  transcribe,
  transcribeWith,
  transcriptionFields,
  transcriptionSecretId,
  type FileTranscriptionRequest,
  type ModelOption,
  type MultipartFile,
  type StreamingConfig,
  type Transcription,
  type TranscriptionProviderModule,
} from './stt'
export {
  CURRENT_OPENAI_TRANSCRIPTION_MODEL,
  MAX_TRANSCRIPTION_KEYWORDS,
  RETIRING_TRANSCRIPTION_MODELS,
  TRANSCRIPTION_RETIREMENT_DATE,
  isRetiringTranscriptionModel,
  isOpenAITranscription,
  migrateTranscriptionModel,
  transcriptionDialect,
  transcriptionKeywords,
  type TranscriptionDialect,
} from './transcriptionModels'
