/** A rectangle in screen points, top-left origin, as Electron's `display.bounds`. */
export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Which displays are showing a full-screen app's Space right now, as the macOS helper reports
 * it. Electron's `workArea` is per display, not per Space, so it still leaves room for a Dock
 * that a full-screen Space does not show.
 */
export class FullScreenSpaces {
  private displays: ScreenRect[] = []

  /** Takes a new report. Returns whether anything changed. */
  update(displays: ScreenRect[]): boolean {
    const same =
      displays.length === this.displays.length &&
      displays.every((rect, index) => sameRect(rect, this.displays[index]))
    if (same) return false
    this.displays = displays.map((rect) => ({ ...rect }))
    return true
  }

  /** Whether the display with these bounds is showing a full-screen Space. */
  isFullScreen(bounds: ScreenRect): boolean {
    return this.displays.some((rect) => overlapsMostly(rect, bounds))
  }
}

/** The app-wide state, fed by the macOS helper. Always empty elsewhere. */
export const fullScreenSpaces = new FullScreenSpaces()

function sameRect(a: ScreenRect, b: ScreenRect | undefined): boolean {
  return b !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Whether the two overlap by at least half of the smaller one, so a display that was rearranged still matches. */
function overlapsMostly(a: ScreenRect, b: ScreenRect): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (width <= 0 || height <= 0) return false
  return width * height >= Math.min(a.width * a.height, b.width * b.height) / 2
}

/** Checks the helper's `fullScreen` event, which comes from another process. `null` if malformed. */
export function parseFullScreenReport(message: unknown): ScreenRect[] | null {
  if (typeof message !== 'object' || message === null) return null
  const displays = (message as Record<string, unknown>).displays
  if (!Array.isArray(displays)) return null
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const parsed: ScreenRect[] = []
  for (const display of displays.slice(0, 16)) {
    if (typeof display !== 'object' || display === null) continue
    const { x, y, width, height } = display as Record<string, unknown>
    if (finite(x) && finite(y) && finite(width) && finite(height) && width > 0 && height > 0) {
      parsed.push({ x, y, width, height })
    }
  }
  return parsed
}
