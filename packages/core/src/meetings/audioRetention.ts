import type { AudioRetention, Meeting } from '../types'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Meeting audio is kept as one compressed file per channel per part (part 0 starts with the
 * recording, part 1 one part-length in…). Meetings recorded before December 2026 used
 * thirty-minute parts, and a meeting folder that does not say otherwise is read that way.
 */
export const MEETING_AUDIO_PART_MS = 30 * 60_000

/**
 * The part length the capture window records now. The speech services refuse audio longer than
 * about 1400–1500 s per request, so a part must stay well under 25 minutes to be sent as it is.
 */
export const MEETING_AUDIO_RECORDED_PART_MS = 20 * 60_000

/** Bit rate of the kept Opus audio, mono: 20 minutes is under 5 MB, far below the 25 MB upload limit. */
export const MEETING_AUDIO_BITS_PER_SECOND = 32_000

/**
 * The raw 16 kHz spool kept beside the compressed audio is only there for later processing
 * (speaker separation); it goes after this many days whatever the retention setting says.
 */
export const PCM_SPOOL_DAYS = 7

/**
 * The retention setting as the app can act on it. Anything unrecognised (a hand-edited file,
 * `null`, a string) keeps audio until deleted by hand: losing recordings is the worse mistake.
 */
export function normalizeAudioRetention(value: unknown): AudioRetention {
  if (value === 'forever' || value === 'off') return value
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) return Math.round(value)
  return 'forever'
}

/** Audio is aged from when the meeting ended, or from its start if it never properly ended. */
function audioBase(meeting: Pick<Meeting, 'startedAt' | 'endedAt'>): number {
  return meeting.endedAt ?? meeting.startedAt
}

/**
 * When a meeting's recorded audio is deleted: epoch ms, `null` to keep it until deleted by
 * hand. With retention `off` it is already due (nothing should be kept).
 */
export function audioKeptUntil(meeting: Pick<Meeting, 'startedAt' | 'endedAt'>, retention: AudioRetention): number | null {
  const value = normalizeAudioRetention(retention)
  if (value === 'forever') return null
  if (value === 'off') return audioBase(meeting)
  return audioBase(meeting) + value * DAY_MS
}

/** When the raw spool goes: after {@link PCM_SPOOL_DAYS}, or with the rest of the audio if sooner. */
export function pcmSpoolKeptUntil(meeting: Pick<Meeting, 'startedAt' | 'endedAt'>, retention: AudioRetention): number {
  const spool = audioBase(meeting) + PCM_SPOOL_DAYS * DAY_MS
  const audio = audioKeptUntil(meeting, retention)
  return audio === null ? spool : Math.min(spool, audio)
}

/** Whether new recordings should save audio at all. */
export function keepsAudio(retention: AudioRetention): boolean {
  return normalizeAudioRetention(retention) !== 'off'
}
