import type { WindowRect } from '@shared/types'

/** How often the pointer is checked while the pill has something clickable. */
export const HOVER_POLL_MS = 100
export const HOVER_ENTER_DELAY_MS = 80
export const HOVER_LEAVE_DELAY_MS = 140

export interface PillHoverDeps {
  /** The pointer, in screen coordinates. */
  cursor(): { x: number; y: number }
  /** The pill window, in screen coordinates; null when it is gone or hidden. */
  windowBounds(): WindowRect | null
  /** Lets clicks reach the pill (true) or pass through it to the app below (false). */
  setInteractive(interactive: boolean): void
  onHover(hovered: boolean): void
}

/**
 * The pill lets clicks pass through to the app beneath it, except over its buttons. Electron can
 * only forward pointer movement through a click-through window on macOS and Windows, so instead
 * the pointer is checked against the clickable area the pill reports, on every platform.
 */
export class PillHover {
  private area: WindowRect | null = null
  private hovered = false
  private interactive = false
  /** Kept clickable whatever the pointer does (see `setPinned`). */
  private pinned = false
  private suppressed = false
  private timer: ReturnType<typeof setInterval> | null = null
  private transitionTimer: ReturnType<typeof setTimeout> | null = null
  private pending: boolean | null = null

  constructor(private readonly deps: PillHoverDeps) {}

  /** Where the clickable part is, in the pill window; `null` when nothing is clickable. */
  setArea(area: WindowRect | null): void {
    this.area = area
    if (area && !this.timer) this.timer = setInterval(() => this.tick(), HOVER_POLL_MS)
    if (!area) {
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      this.clearTransition()
      this.set(false)
    }
  }

  /**
   * Keeps the whole pill clickable, e.g. while a countdown with a button is showing. On Linux the
   * pointer position Electron reports is only refreshed by events in the app's own windows, so
   * a click-through pill cannot reliably tell when the pointer arrives.
   */
  setPinned(pinned: boolean): void {
    if (pinned === this.pinned) return
    this.pinned = pinned
    if (!this.suppressed) this.updateInput(this.hovered && this.pending !== false)
  }

  /** Freeze the current layout. Collapsing or enabling click-through here can lose pointer capture. */
  setSuppressed(suppressed: boolean): void {
    if (suppressed === this.suppressed) return
    this.suppressed = suppressed
    this.clearTransition()
    if (suppressed) this.updateInput(true)
    else this.tick()
  }

  stop(): void {
    this.clearTransition()
    this.setArea(null)
  }

  tick(): void {
    if (this.suppressed) return
    const bounds = this.deps.windowBounds()
    if (!this.area || !bounds) {
      this.clearTransition()
      this.set(false)
      return
    }
    const { x, y } = this.deps.cursor()
    const left = bounds.x + this.area.x
    const top = bounds.y + this.area.y
    const inside = x >= left && x < left + this.area.width && y >= top && y < top + this.area.height
    // The animation may stay open briefly, but transparent space must release clicks immediately.
    this.updateInput(inside && this.hovered)
    if (inside === this.hovered) {
      this.clearTransition()
      return
    }
    if (inside === this.pending) return
    this.clearTransition()
    this.pending = inside
    this.transitionTimer = setTimeout(() => {
      this.transitionTimer = null
      this.pending = null
      this.set(inside)
    }, inside ? HOVER_ENTER_DELAY_MS : HOVER_LEAVE_DELAY_MS)
  }

  private updateInput(inside: boolean): void {
    const interactive = this.pinned || inside
    if (this.interactive === interactive) return
    this.interactive = interactive
    this.deps.setInteractive(interactive)
  }

  private set(hovered: boolean): void {
    this.updateInput(hovered)
    if (hovered === this.hovered) return
    this.hovered = hovered
    this.deps.onHover(hovered)
  }

  private clearTransition(): void {
    if (this.transitionTimer) clearTimeout(this.transitionTimer)
    this.transitionTimer = null
    this.pending = null
  }
}
