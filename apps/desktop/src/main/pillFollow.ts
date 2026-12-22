/** How often the pointer's display is checked while more than one display is connected. */
export const FOLLOW_POLL_MS = 250

export interface PillFollowDeps {
  /** The display the pointer is on. */
  cursorDisplayId(): number
  displayCount(): number
  /** Whether the pill may move now: not while it shows something with a button. */
  canMove(): boolean
  /**
   * Puts the pill on its chosen edge of a display (`null`: the pointer's display, or that one when
   * the display is gone). Returns the display it ended up on, `null` when the pill is gone.
   */
  place(displayId: number | null): number | null
}

/**
 * Keeps the pill on the display the pointer is on, so it is always at hand, also while
 * recording. It stays put only while a toast with a button is up, so a button does not move
 * away from under the pointer.
 */
export class PillFollow {
  private displayId: number | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: PillFollowDeps) {}

  /** Remember the display after a drop, or use the pointer's display when a recording starts. */
  placeOnDisplay(displayId: number | null = null): void {
    this.displayId = this.deps.place(displayId)
  }

  /**
   * Re-evaluates after displays were added, removed or rearranged: polls only while there is
   * somewhere to move to, and puts the pill back in place on its display (or the pointer's,
   * when it may move).
   */
  refresh(): void {
    const several = this.deps.displayCount() > 1
    if (several && !this.timer) this.timer = setInterval(() => this.tick(), FOLLOW_POLL_MS)
    if (!several && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.displayId = this.deps.place(this.deps.canMove() ? null : this.displayId)
  }

  /** Puts the pill back in place on the display it is on, e.g. when that display's Space changed. */
  reposition(): void {
    this.displayId = this.deps.place(this.displayId)
  }

  tick(): void {
    if (!this.deps.canMove()) return
    const target = this.deps.cursorDisplayId()
    if (target === this.displayId) return
    this.displayId = this.deps.place(target)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
