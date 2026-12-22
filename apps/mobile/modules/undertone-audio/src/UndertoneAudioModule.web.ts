import type { MicrophonePermission, Recording } from './UndertoneAudio.types'

// The web build exists to preview the screens; it does not record. Everything reports the
// microphone as unavailable rather than throwing at import time.

export const isAvailable = false

const unavailable: MicrophonePermission = { status: 'undetermined', granted: false, canAskAgain: false, expires: 'never' }

function missing(): never {
  throw new Error('Recording is not available in the web preview.')
}

export default {
  addListener: () => ({ remove() {} }),
  getPermissionsAsync: async (): Promise<MicrophonePermission> => unavailable,
  requestPermissionsAsync: async (): Promise<MicrophonePermission> => unavailable,
  startAsync: async (): Promise<void> => missing(),
  stopAsync: async (): Promise<Recording> => missing(),
  cancelAsync: async (): Promise<void> => {},
  isRecording: (): boolean => false,
}
