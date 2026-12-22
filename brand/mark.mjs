// The Vocalis mark: a voice wave that rises into two humps and dips into a "V".
//
// Large sizes draw it as two parallel lines, off-white over orange, with a soft orange glow
// behind the centre. At 48 px and below the two lines would run together, so a single line
// along the same path is used instead. Everything here is in a 1000 × 1000 box; callers scale
// it into whatever they draw. The SVG masters next to this file and the app icons
// (apps/*/scripts/make-icons.mjs) are all generated from these numbers.

export const COLORS = {
  ink: '#1c1b19',
  paper: '#f6f5f2',
  accent: '#f08a54',
  glow: '#f05f28',
}

/** Heights of one line at its tails, its humps and the bottom of the V. */
const LINES = {
  top: { tail: 457, hump: 313, v: 548 },
  bottom: { tail: 529, hump: 425, v: 687 },
  single: { tail: 493, hump: 369, v: 618 },
}

/** Stroke widths, in box units. */
export const STROKE = { double: 44, single: 80 }

/** The cubic segments of one line: tail, hump, V, hump, tail. */
export function segments(line) {
  const { tail, hump, v } = LINES[line]
  return [
    [[70, tail], [150, tail], [195, hump], [280, hump]],
    [[280, hump], [360, hump], [455, v], [500, v]],
    [[500, v], [545, v], [640, hump], [720, hump]],
    [[720, hump], [805, hump], [850, tail], [930, tail]],
  ]
}

/** SVG path data for one line. */
export function pathData(line) {
  const parts = segments(line)
  const [[x0, y0]] = parts[0]
  return `M ${x0} ${y0} ${parts.map(([, c1, c2, end]) => `C ${c1.join(' ')} ${c2.join(' ')} ${end.join(' ')}`).join(' ')}`
}

/** One line as a polyline, scaled by `scale` and moved by (`dx`, `dy`). */
export function polyline(line, scale = 1, dx = 0, dy = 0, steps = 48) {
  const points = []
  segments(line).forEach(([p0, p1, p2, p3], index) => {
    for (let step = index === 0 ? 0 : 1; step <= steps; step++) {
      const t = step / steps
      const u = 1 - t
      const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
      const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
      points.push([x * scale + dx, y * scale + dy])
    }
  })
  return points
}

/**
 * Signed distance to a stroke of `width` along a polyline, with round caps; negative inside.
 * Points far outside the stroke's bounding box get a cheap estimate.
 */
export function strokeDistance(points, width) {
  const half = width / 2
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return (px, py) => {
    const outside = Math.max(minX - half - px, px - maxX - half, minY - half - py, py - maxY - half)
    if (outside > 2) return outside
    let best = Infinity
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1]
      const [bx, by] = points[i]
      const vx = bx - ax
      const vy = by - ay
      const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)))
      best = Math.min(best, Math.hypot(px - ax - vx * t, py - ay - vy * t))
    }
    return best - half
  }
}

export function hexToRgb(hex) {
  const value = parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/**
 * The mark as render shapes for the icon scripts, drawn into the square at (`x`, `y`) of side
 * `box`. `variant` is 'double' or 'single'; colours can be overridden (e.g. black for the menu
 * bar, charcoal for the top line on a light background).
 */
export function markShapes({ box, x = 0, y = 0, variant, top = COLORS.paper, bottom = COLORS.accent, line = COLORS.accent, minStroke = 0 }) {
  const scale = box / 1000
  if (variant === 'single') {
    const width = Math.max(STROKE.single * scale, minStroke)
    return [{ color: hexToRgb(line), distance: strokeDistance(polyline('single', scale, x, y), width) }]
  }
  const width = Math.max(STROKE.double * scale, minStroke)
  return [
    { color: hexToRgb(bottom), distance: strokeDistance(polyline('bottom', scale, x, y), width) },
    { color: hexToRgb(top), distance: strokeDistance(polyline('top', scale, x, y), width) },
  ]
}

/** The soft orange glow behind the centre of the mark, clipped by `clip` (a distance function). */
export function glowShape({ box, x = 0, y = 0, clip }) {
  const scale = box / 1000
  const cx = x + 500 * scale
  const cy = y + 530 * scale
  const rx = 330 * scale
  const ry = 250 * scale
  return {
    color: hexToRgb(COLORS.glow),
    distance: clip,
    alpha: (px, py) => 0.42 * Math.exp(-(((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2) * 1.6),
  }
}
