import { toInt16 } from '@undertone/core/audio'
import { File } from 'expo-file-system'
import { UndertoneAudio } from '../../modules/undertone-audio'
import type { CapturedAudio, Recorder } from './dictation'

/** The `undertone-audio` native module as the dictation controller's `Recorder`. */
export const nativeRecorder: Recorder = {
  start: () => UndertoneAudio.startAsync({ sampleRate: 16_000 }),

  async stop(): Promise<CapturedAudio> {
    const recording = await UndertoneAudio.stopAsync()
    const file = new File(recording.uri)
    try {
      const pcm = toInt16(await file.bytes())
      return { pcm, durationMs: recording.durationMs, interruption: recording.interruption ?? null }
    } finally {
      try {
        file.delete()
      } catch {
        // Already gone; the system clears its temporary folder anyway.
      }
    }
  },

  cancel: () => UndertoneAudio.cancelAsync(),

  onLevel(listener) {
    const subscription = UndertoneAudio.addListener('onLevel', (event) => listener(event.level, event.durationMs))
    return () => subscription.remove()
  },

  onInterrupted(listener) {
    const subscription = UndertoneAudio.addListener('onInterrupted', (event) => listener(event.reason))
    return () => subscription.remove()
  },
}
