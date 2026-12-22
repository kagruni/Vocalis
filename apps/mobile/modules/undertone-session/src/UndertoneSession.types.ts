export type SessionPhase = 'off' | 'idle' | 'recording' | 'captured' | 'failed' | 'ended'

export interface SessionStatus {
  /** The microphone is open and the keyboard can dictate through the app. */
  active: boolean
  phase: SessionPhase
  /** Epoch milliseconds when the session ends by itself; `null` when no session is running. */
  expiresAt: number | null
  /** The dictation being recorded for the keyboard, if any. */
  dictationId: string | null
  elapsedMs: number
  /** A problem starting or keeping the session, in words. */
  message: string | null
}

export type UndertoneSessionEvents = {
  onStatus(status: SessionStatus): void
}

export interface StartOptions {
  /** How long the session stays ready, in minutes; capped at 60. */
  minutes: number
}

export type SpeechPermission = 'granted' | 'denied' | 'undetermined' | 'restricted'
