import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { unzipSync } from 'fflate'
import { ImportError, OTTER_LIMITS, isJunkPath, looksBinary, type ImportSkip, type OtterFile } from '@undertone/core/meetings'

/** Hard limits on what is read from disk for one import, whatever the export claims. */
export const EXPORT_LIMITS = {
  /** A Granola CSV with 5000 large meetings is well under this. */
  csvBytes: 256 * 1024 * 1024,
  archiveBytes: 100 * 1024 * 1024,
  /** Total unpacked size of the transcript files taken from one zip. */
  inflatedBytes: 200 * 1024 * 1024,
  entries: 20_000,
  folderDepth: 4,
} as const

const TRANSCRIPT_FILE = /\.(txt|srt)$/i

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '')
}

/** Reads a text export from disk, refusing anything too large or not text. */
export function readTextExport(path: string, maxBytes: number = EXPORT_LIMITS.csvBytes): string {
  if (statSync(path).size > maxBytes) throw new ImportError('That file is larger than any export should be.')
  const text = decode(readFileSync(path))
  if (looksBinary(text)) throw new ImportError('That file is not a text export.')
  return text
}

/**
 * When each entry of a zip was last changed, from its central directory (MS-DOS date and time,
 * local). fflate does not report this, and Otter's text files carry no date of their own.
 */
export function zipModifiedTimes(bytes: Uint8Array): Map<string, number> {
  const times = new Map<string, number>()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The end-of-central-directory record sits in the last 64 KiB + 22 bytes.
  let end = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset
      break
    }
  }
  if (end === -1) return times
  const count = view.getUint16(end + 10, true)
  let offset = view.getUint32(end + 16, true)
  const names = new TextDecoder('utf-8')
  for (let index = 0; index < count && offset + 46 <= bytes.length; index++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break
    const time = view.getUint16(offset + 12, true)
    const date = view.getUint16(offset + 14, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const name = names.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    const when = new Date(
      1980 + (date >> 9),
      ((date >> 5) & 0x0f) - 1,
      date & 0x1f,
      time >> 11,
      (time >> 5) & 0x3f,
      (time & 0x1f) * 2,
    ).getTime()
    if (Number.isFinite(when)) times.set(name, when)
    offset += 46 + nameLength + extraLength + commentLength
  }
  return times
}

/** The transcript files inside an Otter zip, with anything too large reported rather than read. */
export function readOtterZip(bytes: Uint8Array): { files: OtterFile[]; skipped: ImportSkip[] } {
  if (bytes.byteLength > EXPORT_LIMITS.archiveBytes) throw new ImportError('That zip is larger than any Otter export should be.')
  const skipped: ImportSkip[] = []
  let entries = 0
  let inflated = 0
  let unpacked: Record<string, Uint8Array>
  try {
    unpacked = unzipSync(bytes, {
      filter: (file) => {
        entries++
        if (entries > EXPORT_LIMITS.entries) throw new ImportError('That zip holds more files than an Otter export would.')
        if (file.name.endsWith('/') || isJunkPath(file.name)) return false
        if (!TRANSCRIPT_FILE.test(file.name)) {
          skipped.push({ where: file.name, reason: 'not-a-transcript' })
          return false
        }
        if (file.originalSize > OTTER_LIMITS.fileBytes) {
          skipped.push({ where: file.name, reason: 'too-large' })
          return false
        }
        inflated += file.originalSize
        if (inflated > EXPORT_LIMITS.inflatedBytes) throw new ImportError('That zip unpacks to more than an Otter export would.')
        return true
      },
    })
  } catch (error) {
    if (error instanceof ImportError) throw error
    throw new ImportError('That file could not be opened as a zip.')
  }
  const times = zipModifiedTimes(bytes)
  const files: OtterFile[] = []
  for (const [name, data] of Object.entries(unpacked)) {
    const text = decode(data)
    if (looksBinary(text)) {
      skipped.push({ where: name, reason: 'unreadable' })
      continue
    }
    files.push({ path: name, text, modifiedAt: times.get(name) ?? null })
  }
  return { files, skipped }
}

/** The transcript files in an unpacked Otter export, a few folders deep at most. */
export function readOtterFolder(root: string): { files: OtterFile[]; skipped: ImportSkip[] } {
  const files: OtterFile[] = []
  const skipped: ImportSkip[] = []
  let seen = 0
  const walk = (dir: string, depth: number): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const where = relative(root, path).split(sep).join('/')
      if (isJunkPath(where)) continue
      if (entry.isDirectory()) {
        if (depth < EXPORT_LIMITS.folderDepth) walk(path, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (++seen > EXPORT_LIMITS.entries) throw new ImportError('That folder holds more files than an Otter export would.')
      if (!TRANSCRIPT_FILE.test(entry.name)) {
        skipped.push({ where, reason: 'not-a-transcript' })
        continue
      }
      const info = statSync(path)
      if (info.size > OTTER_LIMITS.fileBytes) {
        skipped.push({ where, reason: 'too-large' })
        continue
      }
      const text = decode(readFileSync(path))
      if (looksBinary(text)) {
        skipped.push({ where, reason: 'unreadable' })
        continue
      }
      files.push({ path: where, text, modifiedAt: Math.round(info.mtimeMs) })
    }
  }
  walk(root, 0)
  return { files, skipped }
}
