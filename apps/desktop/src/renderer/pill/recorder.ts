const TARGET_RATE = 16_000
/** Samples per message from the audio thread: 50 ms. */
const BATCH = TARGET_RATE / 20
/** Keep listening briefly after "stop" so the end of the last word is not clipped. */
const TAIL_MS = 120

// Runs on the audio thread. Loaded from a Blob so it needs no separate file or bundler support.
const WORKLET_SOURCE = `
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(${BATCH})
    this.filled = 0
    this.port.onmessage = () => {
      this.port.postMessage({ samples: this.buffer.slice(0, this.filled), last: true })
      this.filled = 0
    }
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    let offset = 0
    while (offset < channel.length) {
      const count = Math.min(channel.length - offset, this.buffer.length - this.filled)
      this.buffer.set(channel.subarray(offset, offset + count), this.filled)
      this.filled += count
      offset += count
      if (this.filled === this.buffer.length) {
        this.port.postMessage({ samples: this.buffer.slice(0), last: false })
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor('pcm-tap', PcmTap)
`

export interface MicCallbacks {
  /** 16 kHz mono 16-bit PCM. */
  onChunk(pcm: Int16Array): void
  /** Loudness of the latest chunk, 0..1. */
  onLevel(level: number): void
}

function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
  }
  return out
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

function describeMicError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Microphone access was denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found'
  if (name === 'NotReadableError') return 'The microphone is in use by another app'
  return error instanceof Error && error.message ? error.message : 'The microphone could not be opened'
}

/** Opens a microphone with the processing that suits one person speaking close to it. */
export async function openMicrophone(deviceId: string | null): Promise<MediaStream> {
  const constraints = (id: string | null): MediaStreamConstraints => ({
    audio: {
      ...(id ? { deviceId: { exact: id } } : {}),
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
  try {
    return await navigator.mediaDevices.getUserMedia(constraints(deviceId))
  } catch (error) {
    // The chosen microphone was unplugged; the system default is better than failing.
    const gone = error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
    if (deviceId && gone) return navigator.mediaDevices.getUserMedia(constraints(null))
    throw error
  }
}

/** Opens an input exactly as it is, for devices that carry programme audio rather than a voice. */
export function openLineInput(deviceId: string | null): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  })
}

/**
 * Opens whatever the computer is playing. The browser only offers this as part of a screen
 * share, so one is requested and its picture discarded straight away.
 */
export async function openSystemAudio(): Promise<MediaStream> {
  const shared = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
  for (const track of shared.getVideoTracks()) {
    track.stop()
    shared.removeTrack(track)
  }
  if (shared.getAudioTracks().length === 0) throw new Error('This computer did not offer its audio output for recording')
  return shared
}

/** One recording: takes an audio source, streams it out as PCM, and tears everything down again. */
export class PcmCapture {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private mono: MediaStream | null = null
  private closed = false

  constructor(private readonly callbacks: MicCallbacks) {}

  /** The source being recorded, once started; for recording it a second way (compressed). */
  get mediaStream(): MediaStream | null {
    return this.closed ? null : this.stream
  }

  /**
   * The source mixed down to one channel at 16 kHz, for keeping a compressed copy: a stereo
   * loopback would otherwise be recorded (and uploaded) as two channels. `null` before starting
   * or when it cannot be made; the caller falls back to `mediaStream`.
   */
  monoStream(): MediaStream | null {
    if (this.closed || !this.context || !this.source) return null
    if (this.mono) return this.mono
    try {
      const destination = this.context.createMediaStreamDestination()
      destination.channelCount = 1
      destination.channelCountMode = 'explicit'
      destination.channelInterpretation = 'speakers'
      this.source.connect(destination)
      this.mono = destination.stream
      return this.mono
    } catch {
      return null
    }
  }

  /** Resolves once audio is flowing. Rejects with a message fit to show the user. */
  async start(open: () => Promise<MediaStream>): Promise<void> {
    try {
      this.stream = await open()
      if (this.closed) throw new Error('Recording was cancelled')
      // Asking for 16 kHz makes Chromium resample the microphone for us, with a proper filter.
      const context = new AudioContext({ sampleRate: TARGET_RATE, latencyHint: 'interactive' })
      this.context = context
      if (context.sampleRate !== TARGET_RATE) throw new Error(`Unexpected audio rate ${context.sampleRate} Hz`)

      const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }))
      try {
        await context.audioWorklet.addModule(moduleUrl)
      } finally {
        URL.revokeObjectURL(moduleUrl)
      }
      if (this.closed) throw new Error('Recording was cancelled')

      const node = new AudioWorkletNode(context, 'pcm-tap', { numberOfOutputs: 1, channelCount: 1 })
      this.node = node
      const firstChunk = new Promise<void>((resolve) => {
        node.port.onmessage = (event: MessageEvent<{ samples: Float32Array; last: boolean }>) => {
          resolve()
          this.deliver(event.data.samples)
        }
      })
      // The graph only runs while it ends at the speakers, so route it there through silence.
      const mute = context.createGain()
      mute.gain.value = 0
      this.source = context.createMediaStreamSource(this.stream)
      this.source.connect(node).connect(mute).connect(context.destination)
      await context.resume()
      await firstChunk
    } catch (error) {
      this.close()
      throw new Error(describeMicError(error))
    }
  }

  /** Stops after a short tail and resolves once the final samples have been delivered. */
  async stop(): Promise<void> {
    const node = this.node
    if (!node || this.closed) return
    await new Promise((resolve) => setTimeout(resolve, TAIL_MS))
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 300)
      node.port.onmessage = (event: MessageEvent<{ samples: Float32Array; last: boolean }>) => {
        this.deliver(event.data.samples)
        if (event.data.last) {
          clearTimeout(timer)
          resolve()
        }
      }
      node.port.postMessage('flush')
    })
    this.close()
  }

  close(): void {
    this.closed = true
    if (this.node) this.node.port.onmessage = null
    this.node?.disconnect()
    this.node = null
    this.source?.disconnect()
    this.source = null
    this.mono?.getTracks().forEach((track) => track.stop())
    this.mono = null
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
    void this.context?.close().catch(() => {})
    this.context = null
  }

  private deliver(samples: Float32Array): void {
    if (this.closed || samples.length === 0) return
    this.callbacks.onLevel(rms(samples))
    this.callbacks.onChunk(toInt16(samples))
  }
}
