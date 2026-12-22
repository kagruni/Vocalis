import { randomUUID } from 'node:crypto'
import type { RecorderCommand, RecorderEvent } from '@shared/types'
import type { Recorder } from '../dictation/controller'
import { PcmBuffer, toInt16, type RecordedAudio } from '@undertone/core/audio'

export interface RendererRecorderDeps {
  /** Delivers a command to the window that owns the microphone. False if it is not there. */
  send(command: RecorderCommand): boolean
  deviceId(): string | null
}

interface Session {
  id: string
  buffer: PcmBuffer
  onStarted: (error?: Error) => void
  onStopped: (() => void) | null
  onChunk: ((pcm: Int16Array) => void) | null
}

/** Opening the microphone can involve a permission prompt, so be generous. */
const START_TIMEOUT_MS = 8000
/** After asking for a stop, how long to wait for the final chunk before using what has arrived. */
const STOP_TIMEOUT_MS = 1500

/**
 * The microphone lives in a renderer (Chromium's audio stack does capture, resampling and
 * device selection); this is its main-process handle. Audio arrives as 16 kHz mono PCM chunks.
 */
export class RendererRecorder implements Recorder {
  private session: Session | null = null

  constructor(private readonly deps: RendererRecorderDeps) {}

  start(onChunk?: (pcm: Int16Array) => void): Promise<void> {
    this.cancel()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('The microphone did not start')), START_TIMEOUT_MS)
      const finish = (error?: Error): void => {
        clearTimeout(timer)
        session.onStarted = () => {}
        if (error) {
          if (this.session === session) this.cancel()
          reject(error)
        } else {
          resolve()
        }
      }
      const session: Session = {
        id: randomUUID(),
        buffer: new PcmBuffer(),
        onStarted: finish,
        onStopped: null,
        onChunk: onChunk ?? null,
      }
      this.session = session
      const sent = this.deps.send({ type: 'start', sessionId: session.id, deviceId: this.deps.deviceId() })
      if (!sent) finish(new Error('The recorder is not ready yet'))
    })
  }

  async stop(): Promise<RecordedAudio> {
    const session = this.session
    if (!session) return new PcmBuffer().finish()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_TIMEOUT_MS)
      session.onStopped = () => {
        clearTimeout(timer)
        resolve()
      }
      if (!this.deps.send({ type: 'stop', sessionId: session.id })) session.onStopped()
    })
    if (this.session === session) this.session = null
    return session.buffer.finish()
  }

  cancel(): void {
    const session = this.session
    if (!session) return
    this.session = null
    this.deps.send({ type: 'cancel', sessionId: session.id })
    session.onStarted(new Error('Recording was cancelled'))
    session.onStopped?.()
  }

  /** Feed every event the microphone window reports. Events from superseded sessions are dropped. */
  handleEvent(event: RecorderEvent): void {
    const session = this.session
    if (!session || event.sessionId !== session.id) return
    switch (event.type) {
      case 'started':
        session.onStarted()
        return
      case 'chunk': {
        const pcm = toInt16(event.pcm)
        session.buffer.append(pcm)
        session.onChunk?.(pcm)
        return
      }
      case 'stopped':
        session.onStopped?.()
        return
      case 'error':
        session.onStarted(new Error(event.message))
        session.onStopped?.()
        return
    }
  }
}
