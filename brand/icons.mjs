// Recipes for every icon the apps ship, built from the mark in mark.mjs. The desktop and
// mobile `make-icons.mjs` scripts pick the ones they need.
import { COLORS, glowShape, hexToRgb, markShapes } from './mark.mjs'
import { ico, icns, icnsArgb, pngBytes, roundedRect, writeBytes, writePng } from './raster.mjs'

const INK = hexToRgb(COLORS.ink)
const plate = (x, y, side, radius) => ({ color: INK, distance: (px, py) => roundedRect(px, py, x, y, side, side, radius) })

/**
 * The full app icon at 64 px and up: dark plate, glow, two-line mark. `inset` leaves the
 * transparent margin macOS icons have; with `inset: 0` and `radius: 0` it is a full square for
 * iOS, which masks the corners itself.
 */
export function appIcon(size, { inset = size * (100 / 1024), radius } = {}) {
  const side = size - inset * 2
  const corner = radius ?? side * (185 / 824)
  const background = plate(inset, inset, side, corner)
  return [
    background,
    glowShape({ box: side, x: inset, y: inset, clip: background.distance }),
    ...markShapes({ box: side, x: inset, y: inset, variant: 'double' }),
  ]
}

/** Icons at 48 px and below: the plate with the single line, which stays legible that small. */
export function smallIcon(size) {
  const box = size * 0.94
  const offset = (size - box) / 2
  return [plate(0, 0, size, size * 0.22), ...markShapes({ box, x: offset, y: offset, variant: 'single', minStroke: 1.6 })]
}

/** The macOS menu-bar template: the single line in black, recoloured by the system. */
export function menuBarTemplate(size) {
  return markShapes({ box: size, variant: 'single', line: '#000000', minStroke: size / 9 })
}

/** Just the two-line mark on transparent, in a square of `size` with the mark in `box`. */
export function markOnly(size, box, { top = COLORS.paper } = {}) {
  const offset = (size - box) / 2
  return markShapes({ box, x: offset, y: offset, variant: 'double', top })
}

/** Just the single line in `color`, in a square of `size` with the mark in `box`. */
export function singleOnly(size, box, color) {
  const offset = (size - box) / 2
  return markShapes({ box, x: offset, y: offset, variant: 'single', line: color })
}

/** The dark square with the glow where a mark of `box` would sit (Android's icon background). */
export function glowBackground(size, box) {
  const offset = (size - box) / 2
  const background = plate(0, 0, size, 0)
  return [background, glowShape({ box, x: offset, y: offset, clip: background.distance })]
}

/** The two-line mark cropped to its own bounds, `width` wide, for showing inside an app. */
export function croppedMark(width, { top = COLORS.paper } = {}) {
  const scale = width / 940
  const height = Math.round(440 * scale)
  return { width, height, shapes: markShapes({ box: 1000 * scale, x: -30 * scale, y: -280 * scale, variant: 'double', top }) }
}

/**
 * The app icon drawn for `points` at `pixels`: the single line up to 32 pt, where two lines
 * would run together, the full icon above. A 32 pt @2x image is 64 px but still shown small.
 */
export function iconAt(pixels, points = pixels) {
  return points <= 32 ? smallIcon(pixels) : appIcon(pixels)
}

/** The macOS .icns: every size Finder and the Dock ask for, each drawn for its size. */
export function macIcns() {
  const at = (pixels, points) => pngBytes(pixels, pixels, iconAt(pixels, points))
  return icns({
    // macOS reads 16 and 32 px reliably only as ARGB, not PNG.
    ic04: icnsArgb(16, smallIcon(16)),
    ic11: at(32, 16),
    ic05: icnsArgb(32, smallIcon(32)),
    ic12: at(64, 32),
    ic07: at(128, 128),
    ic13: at(256, 128),
    ic08: at(256, 256),
    ic14: at(512, 256),
    ic09: at(512, 512),
    ic10: at(1024, 512),
  })
}

/** The Windows .ico, with the single line at the small Explorer and taskbar sizes. */
export function windowsIco() {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  return ico(Object.fromEntries(sizes.map((size) => [size, pngBytes(size, size, size <= 48 ? smallIcon(size) : appIcon(size, { inset: 0 }))])))
}

export { COLORS, writeBytes, writePng }
