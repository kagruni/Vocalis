#!/usr/bin/env node
// Draws the mobile app's icons from code, with the same bar mark as the desktop app, and writes
// them to assets/. Run with `npm run icons -w apps/mobile` after changing anything here.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Relative heights of the five bars that make up the mark. */
const BARS = [0.34, 0.68, 1, 0.56, 0.3]

function encodePng(size, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA, no interlace
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Signed distance from a point to a rounded rectangle; negative inside. */
function roundedRect(px, py, x, y, width, height, radius) {
  const dx = Math.abs(px - (x + width / 2)) - (width / 2 - radius)
  const dy = Math.abs(py - (y + height / 2)) - (height / 2 - radius)
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius
}

/** Paints shapes back to front; each shape is a distance function plus a colour. */
function render(size, shapes) {
  const rgba = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let [r, g, b, a] = [0, 0, 0, 0]
      for (const { distance, color } of shapes) {
        // One pixel of falloff across the edge gives clean antialiasing at any size.
        const coverage = Math.min(1, Math.max(0, 0.5 - distance(x + 0.5, y + 0.5))) * (color[3] ?? 1)
        if (coverage === 0) continue
        const outAlpha = coverage + a * (1 - coverage)
        r = (color[0] * coverage + r * a * (1 - coverage)) / outAlpha
        g = (color[1] * coverage + g * a * (1 - coverage)) / outAlpha
        b = (color[2] * coverage + b * a * (1 - coverage)) / outAlpha
        a = outAlpha
      }
      rgba.set([Math.round(r), Math.round(g), Math.round(b), Math.round(a * 255)], (y * size + x) * 4)
    }
  }
  return rgba
}

/** The bar mark, centred in a square of `size`, occupying `extent` of its width and height. */
function bars(size, extent, color) {
  const span = size * extent
  const gap = span / (BARS.length * 2 - 1)
  const left = (size - span) / 2
  return BARS.map((scale, index) => {
    const height = Math.max(gap, span * scale)
    const x = left + index * gap * 2
    const y = (size - height) / 2
    return { color, distance: (px, py) => roundedRect(px, py, x, y, gap, height, gap / 2) }
  })
}

function write(path, size, shapes) {
  const file = resolve(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, encodePng(size, render(size, shapes)))
  console.log(`${path} (${size}×${size})`)
}

const INK = [28, 27, 25]
const ACCENT = [240, 138, 84]
const square = (size, color) => ({ color, distance: (px, py) => roundedRect(px, py, 0, 0, size, size, 0) })

// iOS masks the corners itself, so the icon is a full square.
write('assets/icon.png', 1024, [square(1024, INK), ...bars(1024, 0.46, ACCENT)])
// Android adaptive icon: the launcher supplies the background colour and the mask; the mark
// stays inside the central safe zone.
write('assets/adaptive-icon.png', 1024, bars(1024, 0.34, [255, 255, 255]))
write('assets/splash-icon.png', 512, bars(512, 0.8, ACCENT))
write('assets/favicon.png', 48, [square(48, INK), ...bars(48, 0.6, ACCENT)])
