import { MEETING_AUDIO_BITS_PER_SECOND, MEETING_AUDIO_RECORDED_PART_MS } from '@undertone/core/meetings'

/** A compressed piece arrives this often, so a crash loses at most this much audio. */
export const AUDIO_SLICE_MS = 10_000
/**
 * A new, self-contained file is started this often. Twenty minutes of 32 kbps Opus is under
 * 5 MB and under the length the speech services take per request, so each part can be sent as it is.
 */
export const AUDIO_PART_MS = MEETING_AUDIO_RECORDED_PART_MS
/** Bit rate asked of the recorder; speech needs no more, and it keeps parts small. */
export const AUDIO_BITS_PER_SECOND = MEETING_AUDIO_BITS_PER_SECOND

export const AUDIO_MIME_TYPE = 'audio/webm;codecs=opus'

/** The part of `MediaRecorder` used here, so tests can stand in for it. */
export interface RecorderLike {
  readonly state: 'inactive' | 'recording' | 'paused'
  ondataavailable: ((event: { data: Blob }) => void) | null
  onstop: (() => void) | null
  onerror: ((event: unknown) => void) | null
  start(timeslice?: number): void
  stop(): void
}

export interface RollingRecorderOptions {
  /** Makes a recorder on the channel's stream. */
  create(): RecorderLike
  /** Receives each piece in order, with the part (file) it belongs to. */
  onData(part: number, data: ArrayBuffer): void
  sliceMs?: number
  partMs?: number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

/**
 * Records one channel as a series of WebM files. A WebM file only plays from its own start, so
 * rolling over to a new part means stopping the recorder and starting a fresh one rather than
 * cutting the byte stream.
 */
export class RollingRecorder {
  private recorder: RecorderLike | null = null
  private part = -1
  private timer: unknown = null
  /** Blob reads are asynchronous; this keeps the pieces in order. */
  private delivered: Promise<void> = Promise.resolve()
  private readonly stops: Promise<void>[] = []
  private stopped = false

  constructor(private readonly options: RollingRecorderOptions) {}

  start(): void {
    if (this.recorder || this.stopped) return
    this.next()
  }

  /** Finishes the current part. Resolves once every piece has been handed to `onData`. */
  async stop(): Promise<void> {
    this.stopped = true
    this.clearRoll()
    this.finishCurrent()
    await Promise.all(this.stops)
    await this.delivered
  }

  get currentPart(): number {
    return this.part
  }

  private next(): void {
    this.part++
    const part = this.part
    const recorder = this.options.create()
    this.recorder = recorder
    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return
      this.delivered = this.delivered
        .then(() => event.data.arrayBuffer())
        .then((data) => this.options.onData(part, data))
        .catch(() => {})
    }
    recorder.start(this.options.sliceMs ?? AUDIO_SLICE_MS)
    const setTimer = this.options.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
    this.timer = setTimer(() => this.roll(), this.options.partMs ?? AUDIO_PART_MS)
  }

  private roll(): void {
    this.timer = null
    if (this.stopped) return
    this.finishCurrent()
    this.next()
  }

  /** Stops the current recorder; its last piece still arrives before `onstop`. */
  private finishCurrent(): void {
    const recorder = this.recorder
    this.recorder = null
    if (!recorder || recorder.state === 'inactive') return
    this.stops.push(
      new Promise<void>((resolve) => {
        recorder.onstop = () => resolve()
        recorder.onerror = () => resolve()
        try {
          recorder.stop()
        } catch {
          resolve()
        }
      }),
    )
  }

  private clearRoll(): void {
    if (this.timer === null) return
    ;(this.options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.timer)
    this.timer = null
  }
}
