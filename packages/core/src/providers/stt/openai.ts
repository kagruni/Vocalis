// OpenAI: `/audio/transcriptions` for recordings, the realtime socket for live transcription.

import { RealtimeTranscriber } from '../../streaming/realtime'
import type { StreamingDelay } from '../../types'
import { CURRENT_OPENAI_TRANSCRIPTION_MODEL } from '../transcriptionModels'
import { transcribe } from './openaiCompatible'
import type { TranscriptionProviderModule } from './types'

/** Low keeps the live transcript close behind the speaker without giving up much accuracy. */
export const DEFAULT_STREAMING_DELAY: StreamingDelay = 'low'

export const STREAMING_DELAYS: { id: StreamingDelay; label: string }[] = [
  { id: 'minimal', label: 'Minimal (fastest)' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high (most accurate)' },
]

const SHUTDOWN = 'Shuts down 26 Feb 2027'

export const openai: TranscriptionProviderModule = {
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  envKey: 'OPENAI_API_KEY',
  keyUrl: 'https://platform.openai.com/api-keys',
  needsKey: true,
  fileModels: [
    { id: CURRENT_OPENAI_TRANSCRIPTION_MODEL, label: 'GPT Transcribe', recommended: true },
    { id: 'whisper-1', label: 'Whisper', deprecated: SHUTDOWN },
    { id: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe', deprecated: SHUTDOWN },
    { id: 'gpt-4o-mini-transcribe', label: 'GPT-4o mini Transcribe', deprecated: SHUTDOWN },
    { id: 'gpt-4o-transcribe-diarize', label: 'GPT-4o Transcribe Diarize', deprecated: SHUTDOWN },
  ],
  defaultModel: CURRENT_OPENAI_TRANSCRIPTION_MODEL,
  liveModels: [
    { id: 'gpt-live-transcribe', label: 'GPT Live Transcribe', recommended: true },
    { id: 'gpt-realtime-whisper', label: 'GPT Realtime Whisper' },
    { id: 'gpt-transcribe', label: 'GPT Transcribe' },
  ],
  defaultLiveModel: 'gpt-live-transcribe',
  liveDelays: true,
  transcribeFile: transcribe,
  createStreaming: (config) =>
    new RealtimeTranscriber({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      ...(config.delay ? { delay: config.delay } : {}),
      connect: config.connect,
    }),
}
