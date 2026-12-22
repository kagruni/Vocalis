// A tiny rasterizer for the icon scripts: shapes are distance functions with a colour, painted
// back to front with one pixel of antialiasing, and written as PNG. No dependencies, so the
// artwork can live in code.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

/** Signed distance from a point to a rounded rectangle; negative inside. */
export function roundedRect(px, py, x, y, width, height, radius) {
  const dx = Math.abs(px - (x + width / 2)) - (width / 2 - radius)
  const dy = Math.abs(py - (y + height / 2)) - (height / 2 - radius)
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius
}

/**
 * Paints shapes back to front. Each shape is `{ distance(px, py), color: [r, g, b], alpha? }`,
 * where `alpha` is a number or a function of the point (used for the glow).
 */
export function render(width, height, shapes) {
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let [r, g, b, a] = [0, 0, 0, 0]
      const px = x + 0.5
      const py = y + 0.5
      for (const { distance, color, alpha = 1 } of shapes) {
        const edge = Math.min(1, Math.max(0, 0.5 - distance(px, py)))
        if (edge === 0) continue
        const coverage = edge * (typeof alpha === 'function' ? alpha(px, py) : alpha)
        if (coverage <= 0) continue
        const outAlpha = coverage + a * (1 - coverage)
        r = (color[0] * coverage + r * a * (1 - coverage)) / outAlpha
        g = (color[1] * coverage + g * a * (1 - coverage)) / outAlpha
        b = (color[2] * coverage + b * a * (1 - coverage)) / outAlpha
        a = outAlpha
      }
      rgba.set([Math.round(r), Math.round(g), Math.round(b), Math.round(a * 255)], (y * width + x) * 4)
    }
  }
  return rgba
}

/** Encodes RGBA pixels as a PNG; `opaque` drops the alpha channel (App Store icons need that). */
export function encodePng(width, height, rgba, { opaque = false } = {}) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const channels = opaque ? 3 : 4
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8) // 8-bit RGB or RGBA, no interlace
  const stride = width * channels
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4
      const to = y * (stride + 1) + 1 + x * channels
      for (let c = 0; c < channels; c++) raw[to + c] = rgba[from + c]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Renders `shapes` into PNG bytes. */
export function pngBytes(width, height, shapes, options) {
  return encodePng(width, height, render(width, height, shapes), options)
}

/** Writes bytes to `file`, creating its folder, and logs `label`. */
export function writeBytes(file, label, bytes) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
  console.log(label)
}

/**
 * Raw ARGB data for the small .icns types (ic04 = 16 px, ic05 = 32 px), which macOS does not
 * reliably read as PNG: the magic "ARGB", then each channel run-length encoded the icns way.
 * Only literal runs are used (a count byte of n - 1, then n bytes), which is valid and simple.
 */
export function icnsArgb(size, shapes) {
  const rgba = render(size, size, shapes)
  const parts = [Buffer.from('ARGB', 'ascii')]
  for (const channel of [3, 0, 1, 2]) {
    const bytes = Buffer.alloc(size * size)
    for (let i = 0; i < size * size; i++) bytes[i] = rgba[i * 4 + channel]
    for (let start = 0; start < bytes.length; start += 128) {
      const run = bytes.subarray(start, Math.min(start + 128, bytes.length))
      parts.push(Buffer.from([run.length - 1]), run)
    }
  }
  return Buffer.concat(parts)
}

/**
 * A macOS .icns file. `images` maps an icns type (e.g. 'ic10') to its data: PNG bytes, or
 * `icnsArgb` data for ic04 and ic05.
 */
export function icns(images) {
  const entries = Object.entries(images).map(([type, png]) => {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(entries)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([head, body])
}

/** A Windows .ico file from PNGs, keyed by pixel size (PNG entries work since Windows Vista). */
export function ico(images) {
  const sizes = Object.keys(images).map(Number)
  const head = Buffer.alloc(6 + sizes.length * 16)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2) // icon
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((size, index) => {
    const png = images[size]
    const at = 6 + index * 16
    head.writeUInt8(size >= 256 ? 0 : size, at) // 0 means 256
    head.writeUInt8(size >= 256 ? 0 : size, at + 1)
    head.writeUInt16LE(1, at + 4) // colour planes
    head.writeUInt16LE(32, at + 6) // bits per pixel
    head.writeUInt32LE(png.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([head, ...sizes.map((size) => images[size])])
}

/** Renders `shapes` and writes them to `file`, logging `label`. */
export function writePng(file, label, width, height, shapes, options) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, encodePng(width, height, render(width, height, shapes), options))
  console.log(`${label} (${width}×${height}${options?.opaque ? ', opaque' : ''})`)
}
