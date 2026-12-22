export interface MeetingStartOptions {
  /** Names the meeting's folder under `recordingsDirectory`. */
  meetingId: string
  /** Shown in the Live Activity or the notification. */
  title: string
  /** Epoch ms; the indicator's timer counts from here. */
  startedAt: number
}

export interface MeetingStopResult {
  /** Audio written, not counting pauses. */
  recordedMs: number
}

export interface MeetingCaptureStatus {
  recording: boolean
  meetingId: string | null
  paused: boolean
  recordedMs: number
}

/** A calendar event to remind the user about when it starts ("Take notes?"). */
export interface EventReminder {
  id: string
  title: string
  /** Epoch ms. */
  startAt: number
}

export type NotificationPermission = 'granted' | 'denied' | 'undetermined'

export type UndertoneMeetingEvents = {
  /** Recorded audio as it is written: base64 of mono 16-bit little-endian PCM at 16 kHz, about every 100 ms. */
  onAudio(event: { pcm: string; recordedMs: number }): void
  /** About ten times a second. `level` is RMS on a 0..1 scale. */
  onLevel(event: { level: number; recordedMs: number }): void
  /** A call, Siri or another app took the microphone. Recording carries on by itself afterwards. */
  onPaused(event: { reason: string; recordedMs: number }): void
  onResumed(event: { gapMs: number; recordedMs: number }): void
  /** Stop was tapped in the Live Activity or the notification. Capture has already stopped. */
  onStopRequested(event: Record<string, never>): void
  /** Recording ended for good (the microphone or storage went away). What was written is kept. */
  onFailed(event: { message: string }): void
}
