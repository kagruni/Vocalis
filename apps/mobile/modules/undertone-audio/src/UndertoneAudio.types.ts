/** Mirrors Expo's permission response, so the app can treat it like any other Expo permission. */
export interface MicrophonePermission {
  status: 'granted' | 'denied' | 'undetermined'
  granted: boolean
  /** False once the system will no longer show the prompt; the user has to go to Settings. */
  canAskAgain: boolean
  expires: 'never'
}

export interface StartOptions {
  /** Defaults to 16000, the rate every speech model accepts. */
  sampleRate?: number
}

export interface Recording {
  /** `file://` URI of raw PCM: mono, signed 16-bit little-endian, at `sampleRate`. */
  uri: string
  sampleRate: number
  durationMs: number
  /** Set when recording ended early, e.g. a phone call or Siri took the microphone. */
  interruption: string | null
}

export type UndertoneAudioEvents = {
  /** About ten times a second while recording. `level` is RMS on a 0..1 scale. */
  onLevel(event: { level: number; durationMs: number }): void
  /**
   * Recording stopped on its own (a call, another app taking the microphone, the input device
   * going away). The audio so far is kept; call `stopAsync` to collect it.
   */
  onInterrupted(event: { reason: string }): void
}
