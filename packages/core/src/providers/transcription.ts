// Kept for existing imports; the code lives with the provider modules in `./stt`.
import type { FileTranscriptionRequest } from './stt/types'

export { parseTranscription, transcribe, transcriptionFields } from './stt/openaiCompatible'
export type { Transcription } from './stt/types'

/** A request to an OpenAI-style `/audio/transcriptions` endpoint. */
export type TranscriptionRequest = FileTranscriptionRequest
