import { NativeModule, requireOptionalNativeModule } from 'expo'
import type { MicrophonePermission, Recording, StartOptions, UndertoneAudioEvents } from './UndertoneAudio.types'

declare class UndertoneAudioModule extends NativeModule<UndertoneAudioEvents> {
  getPermissionsAsync(): Promise<MicrophonePermission>
  requestPermissionsAsync(): Promise<MicrophonePermission>
  /** Opens the microphone and starts writing PCM to a new file. Rejects if already recording. */
  startAsync(options?: StartOptions): Promise<void>
  /** Stops and returns the file. Rejects when nothing was recording. */
  stopAsync(): Promise<Recording>
  /** Stops and deletes the file. Safe to call when idle. */
  cancelAsync(): Promise<void>
  isRecording(): boolean
}

const native = requireOptionalNativeModule<UndertoneAudioModule>('UndertoneAudio')

/** False in a build without the native module (Expo Go, or a binary built before it was added). */
export const isAvailable = native !== null

function missing(): never {
  throw new Error('Recording needs a development build of Undertone; this build has no audio module.')
}

const unavailable = {
  addListener: () => ({ remove() {} }),
  getPermissionsAsync: async (): Promise<MicrophonePermission> => ({ status: 'undetermined', granted: false, canAskAgain: false, expires: 'never' }),
  requestPermissionsAsync: async (): Promise<MicrophonePermission> => missing(),
  startAsync: async () => missing(),
  stopAsync: async (): Promise<Recording> => missing(),
  cancelAsync: async () => {},
  isRecording: () => false,
} as unknown as UndertoneAudioModule

export default native ?? unavailable
