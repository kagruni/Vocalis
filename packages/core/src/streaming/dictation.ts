// Streaming for dictation: audio goes up while the user speaks, and the finished transcript is
// ready moments after they stop. Nothing is shown while they speak; the text is pasted once.

import { PauseSplitter, type PauseSplitterOptions } from '../audio/speech'
import { SAMPLE_RATE } from '../audio/wav'
import { ProviderError } from '../providers/errors'
import type { TranscriptionPath } from '../types'
import type { FinalInfo } from './turns'
import type { TranscriptStream } from './types'

/** How long after release the stream has to deliver before the recording is also sent as a file. */
export const STREAM_GRACE_MS = 1500

export interface HeardText {
  text: string
  language: string | null
}

const toMs = (samples: number): number => Math.round((samples / SAMPLE_RATE) * 1000)

/**
 * One dictation's live transcription. Long dictations are committed at pauses so their earlier
 * parts are transcribed while the user is still talking; `finish` commits the rest and joins the
 * turns in order.
 */
export class LiveDictation {
  private readonly splitter: PauseSplitter
  private samples = 0
  private turnStart = 0
  private readonly committed: string[] = []
  private readonly finals = new Map<string, { text: string; info: FinalInfo }>()
  private wake: (() => void) | null = null
  private finished = false
  private cancelled = false

  constructor(
    private readonly stream: TranscriptStream,
    options: Partial<PauseSplitterOptions> = {},
  ) {
    this.splitter = new PauseSplitter(options)
    stream.on('final', (turnId, text, _span, info) => {
      this.finals.set(turnId, { text, info })
      this.wake?.()
    })
  }

  append(pcm16k: Int16Array): void {
    if (this.finished) return
    this.stream.append(pcm16k)
    this.samples += pcm16k.length
    if (this.splitter.push(pcm16k)) this.commitTurn()
  }

  /** Commits what is left and resolves with the whole transcript. Rejects if any part was lost. */
  async finish(): Promise<HeardText> {
    if (this.cancelled) throw new ProviderError('Live transcription was cancelled')
    this.finished = true
    this.commitTurn()
    while (this.committed.some((id) => !this.finals.has(id))) {
      await new Promise<void>((resolve) => (this.wake = resolve))
      // A cancelled stream sends no more finals; waiting on would never end.
      if (this.cancelled) throw new ProviderError('Live transcription was cancelled')
    }
    this.wake = null
    const parts = this.committed.map((id) => this.finals.get(id) as { text: string; info: FinalInfo })
    const failed = parts.find((part) => part.info.via === 'failed')
    if (failed) throw new ProviderError(failed.info.error ?? 'Live transcription failed')
    void this.stream.close()
    return {
      text: parts
        .map((part) => part.text.trim())
        .filter(Boolean)
        .join(' '),
      language: parts.find((part) => part.info.language)?.info.language ?? null,
    }
  }

  /** Abandons the dictation: nothing more is committed and the connection closes. */
  cancel(): void {
    this.finished = true
    this.cancelled = true
    this.stream.cancel()
    const wake = this.wake
    this.wake = null
    wake?.()
  }

  private commitTurn(): void {
    const id = this.stream.commit({ startMs: toMs(this.turnStart), endMs: toMs(this.samples) })
    if (!id) return
    this.committed.push(id)
    this.turnStart = this.samples
  }
}

/**
 * Uses the stream's transcript if it arrives within `graceMs`; otherwise also sends the
 * recording to the file model, and takes whichever answers first. If the stream fails outright
 * (or hears nothing), the file model is asked straight away.
 */
export function raceTranscription<T extends { text: string }>(options: {
  stream: Promise<T>
  file: (signal: AbortSignal) => Promise<T>
  graceMs?: number
  signal?: AbortSignal
}): Promise<{ result: T; via: TranscriptionPath }> {
  type Outcome = { empty: T } | { error: unknown }
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    let settled = false
    let fileStarted = false
    /** Set when that side has finished without words. */
    let stream: Outcome | null = null
    let file: Outcome | null = null

    const timer = setTimeout(() => startFile(), options.graceMs ?? STREAM_GRACE_MS)
    const finish = (): void => {
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) return
      finish()
      controller.abort()
      reject(options.signal?.reason ?? new Error('Cancelled'))
    }
    const win = (result: T, via: TranscriptionPath): void => {
      if (settled) return
      finish()
      if (via === 'stream') controller.abort()
      resolve({ result, via })
    }
    /** Neither side has words: settle once both have finished. */
    const decide = (): void => {
      if (settled || !stream || !file) return
      if ('empty' in stream) win(stream.empty, 'stream')
      else if ('empty' in file) win(file.empty, 'file')
      else {
        finish()
        reject(file.error)
      }
    }
    const startFile = (): void => {
      if (fileStarted || settled) return
      fileStarted = true
      options.file(controller.signal).then(
        (result) => {
          if (result.text.trim()) win(result, 'file')
          else {
            file = { empty: result }
            decide()
          }
        },
        (error: unknown) => {
          file = { error }
          decide()
        },
      )
    }

    if (options.signal?.aborted) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    options.stream.then(
      (result) => {
        if (result.text.trim()) {
          win(result, 'stream')
          return
        }
        stream = { empty: result }
        startFile()
        decide()
      },
      (error: unknown) => {
        stream = { error }
        startFile()
        decide()
      },
    )
  })
}
