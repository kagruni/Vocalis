// Groq: Whisper on its OpenAI-compatible `/audio/transcriptions`. No live transcription.

import { transcribe } from './openaiCompatible'
import type { TranscriptionProviderModule } from './types'

export const groq: TranscriptionProviderModule = {
  id: 'groq',
  label: 'Groq',
  baseUrl: 'https://api.groq.com/openai/v1',
  envKey: 'GROQ_API_KEY',
  keyUrl: 'https://console.groq.com/keys',
  needsKey: true,
  fileModels: [
    { id: 'whisper-large-v3-turbo', label: 'Whisper Large v3 Turbo', note: 'Fastest, cheapest', recommended: true },
    { id: 'whisper-large-v3', label: 'Whisper Large v3', note: 'More accurate' },
  ],
  defaultModel: 'whisper-large-v3-turbo',
  liveModels: [],
  defaultLiveModel: null,
  transcribeFile: transcribe,
}
