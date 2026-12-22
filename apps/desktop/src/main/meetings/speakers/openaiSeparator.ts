import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { Fetch } from '@undertone/core/providers'
import { diarize, separateParts, type SeparationResult, type SpeakerSeparator } from '@undertone/core/speakers'

const MIME: Record<string, string> = {
  '.webm': 'audio/webm',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
}

export interface OpenAISeparatorOptions {
  baseUrl: string
  apiKey: string | null
  /** Ask for segments as they finish rather than all at the end. */
  stream?: boolean
  fetch?: Fetch
  model?: string
  /** The most one request may take; `DIARIZE_REQUEST_TIMEOUT_MS` when not given. */
  requestTimeoutMs?: number
}

/**
 * Separates voices with OpenAI's speaker-labelling transcription model: one request per part of
 * the other side's audio (or per ten-minute piece of the raw audio, for a part too big or too
 * long to send), with clips of the voices heard so far passed along so labels stay consistent
 * across parts (see `separateParts` and `planRequestParts` in the core).
 */
export class OpenAISeparator implements SpeakerSeparator {
  constructor(private readonly options: OpenAISeparatorOptions) {}

  separate(input: Parameters<SpeakerSeparator['separate']>[0]): Promise<SeparationResult> {
    return separateParts({
      parts: input.parts,
      offsetMs: (part) => part.offsetMs,
      remembered: input.references,
      clip: input.clip,
      signal: input.signal,
      onProgress: input.onProgress,
      diarize: async (part, known, signal) => {
        let audio: Uint8Array
        let filename = basename(part.file)
        let mimeType = MIME[extname(part.file).toLowerCase()] ?? 'application/octet-stream'
        if (part.pcm) {
          const wav = input.clip(part.pcm.startMs, part.pcm.endMs)
          // Past the end of the raw audio: nothing was said there.
          if (!wav) return []
          audio = wav
          filename = `${basename(part.file, extname(part.file))}-${Math.round(part.pcm.startMs / 1000)}s.wav`
          mimeType = 'audio/wav'
        } else {
          audio = await readFile(part.file, { signal })
        }
        return diarize({
          baseUrl: this.options.baseUrl,
          apiKey: this.options.apiKey,
          audio,
          filename,
          mimeType,
          known,
          stream: this.options.stream ?? true,
          signal,
          fetch: this.options.fetch,
          model: this.options.model,
          timeoutMs: this.options.requestTimeoutMs,
        })
      },
    })
  }
}
