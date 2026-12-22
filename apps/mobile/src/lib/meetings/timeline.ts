/** A pause in recording: after `atMs` of recorded audio, `gapMs` of the meeting went unrecorded. */
export interface Gap {
  atMs: number
  gapMs: number
  reason?: string | null
}

/**
 * Maps positions in the recorded audio (which has no holes) to times in the meeting (which goes
 * on while a call pauses the recording), so transcript timestamps stay true to the clock.
 */
export class MeetingTimeline {
  private readonly gaps: Gap[] = []

  constructor(gaps: readonly Gap[] = []) {
    for (const gap of gaps) this.addGap(gap)
  }

  addGap(gap: Gap): void {
    this.gaps.push({ ...gap, gapMs: Math.max(0, gap.gapMs) })
    this.gaps.sort((a, b) => a.atMs - b.atMs)
  }

  get all(): readonly Gap[] {
    return this.gaps
  }

  /**
   * Meeting time of a recorded position. A start at exactly a gap's position is the first sound
   * after the pause; an end there is the last sound before it.
   */
  toMeetingMs(recordedMs: number, edge: 'start' | 'end' = 'start'): number {
    let shift = 0
    for (const gap of this.gaps) {
      if (edge === 'start' ? gap.atMs <= recordedMs : gap.atMs < recordedMs) shift += gap.gapMs
    }
    return recordedMs + shift
  }

  /** Recorded position of a meeting time; a time inside a pause maps to where the pause began. */
  toRecordedMs(meetingMs: number): number {
    let shift = 0
    for (const gap of this.gaps) {
      const startsAt = gap.atMs + shift
      if (meetingMs < startsAt) break
      if (meetingMs < startsAt + gap.gapMs) return gap.atMs
      shift += gap.gapMs
    }
    return Math.max(0, meetingMs - shift)
  }
}
