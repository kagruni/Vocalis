import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { parseQuietedOutput, type QuietedOutput } from '../input/macHelper'

export interface OutputQuieterDeps {
  /** The "Mute other audio while dictating" setting. */
  enabled(): boolean
  /**
   * Whether a call or meeting is going on, when muting would cut off the people in it. Asked
   * each time recording starts.
   */
  inCall(): Promise<boolean>
  /** Silences the sound output; what was changed, or `null` when nothing was. */
  quiet(): Promise<QuietedOutput | null>
  /** Undoes `quieted`. False when it could not be done (the helper did not answer). */
  restore(quieted: QuietedOutput): Promise<boolean>
  /**
   * Where what was silenced is noted until it is given back, so a launch after a crash can
   * give it back.
   */
  markerPath: string
  /** How long after recording starts to mute, so the start tone is still heard. */
  startDelayMs?: number
}

/** The start tone is 150 ms long; muting waits until it has played. */
export const START_TONE_MS = 200

/**
 * Mutes whatever else is playing on the computer while the microphone is recording, so music
 * or a video does not end up in the dictation, and gives the sound back as soon as recording
 * stops. Never mutes during a call or meeting, never touches output the user muted
 * themselves, and leaves alone anything the user changes while it is muted.
 */
export class OutputQuieter {
  private recording = false
  /** Bumped on every start and stop, so a mute that lands after its recording ended is undone. */
  private generation = 0
  private quieted: QuietedOutput | null = null
  private restoring: Promise<void> = Promise.resolve()

  constructor(private readonly deps: OutputQuieterDeps) {}

  /** Gives back sound a previous run left silenced (it crashed while recording). */
  async recover(): Promise<void> {
    let earlier: QuietedOutput | null = null
    try {
      earlier = parseQuietedOutput(JSON.parse(readFileSync(this.deps.markerPath, 'utf8')))
    } catch {
      return // no marker: nothing was left silenced
    }
    if (!earlier || (await this.deps.restore(earlier).catch(() => false))) this.clearMarker()
  }

  /** The microphone is recording. */
  listening(): void {
    if (this.recording) return
    this.recording = true
    void this.quietSoon(++this.generation)
  }

  /** The microphone has stopped (or never got going). Resolves once the sound is back. */
  done(): Promise<void> {
    if (this.recording) {
      this.recording = false
      this.generation++
    }
    const quieted = this.quieted
    if (quieted) {
      this.quieted = null
      this.restoring = this.giveBack(quieted)
    }
    return this.restoring
  }

  private async quietSoon(generation: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, this.deps.startDelayMs ?? START_TONE_MS))
    if (!this.isCurrent(generation) || !this.deps.enabled()) return
    // A failed check is not a call; the mute itself would fail too if the helper is gone.
    if ((await this.deps.inCall().catch(() => false)) || !this.isCurrent(generation)) return
    // The last recording's sound must be back first, or it would look muted by the user.
    await this.restoring
    const quieted = await this.deps.quiet().catch(() => null)
    if (!quieted) return
    if (this.isCurrent(generation)) {
      this.quieted = quieted
      this.writeMarker(quieted)
    } else {
      // Recording stopped while the mute was on its way.
      this.restoring = this.giveBack(quieted)
    }
  }

  private isCurrent(generation: number): boolean {
    return this.recording && generation === this.generation
  }

  private async giveBack(quieted: QuietedOutput): Promise<void> {
    // When the helper does not answer the marker stays, for the next launch to try again.
    if (await this.deps.restore(quieted).catch(() => false)) this.clearMarker()
  }

  private writeMarker(quieted: QuietedOutput): void {
    try {
      writeFileSync(this.deps.markerPath, JSON.stringify(quieted))
    } catch {
      // Only needed after a crash; the helper also gives the sound back when the app goes away.
    }
  }

  private clearMarker(): void {
    try {
      rmSync(this.deps.markerPath, { force: true })
    } catch {
      // Left behind, it is tried again at the next launch; restoring only ever unmutes.
    }
  }
}
