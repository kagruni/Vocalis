// Any server that speaks OpenAI's `/audio/transcriptions` (a local Whisper server, say), at the
// user's own base URL. Its models are the user's to name, so there is no list.

import { transcribe } from './openaiCompatible'
import type { TranscriptionProviderModule } from './types'

export const custom: TranscriptionProviderModule = {
  id: 'custom',
  label: 'Custom (OpenAI-compatible)',
  baseUrl: 'http://localhost:8080/v1',
  envKey: null,
  keyUrl: null,
  needsKey: false,
  fileModels: [],
  defaultModel: 'whisper-1',
  liveModels: [],
  defaultLiveModel: null,
  transcribeFile: transcribe,
}
