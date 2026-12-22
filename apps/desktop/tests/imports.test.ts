import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeImportResult } from '@undertone/core/meetings'
import { readOtterFolder, readOtterZip, zipModifiedTimes } from '../src/main/meetings/exportFiles'
import { findGranola, granolaLocations } from '../src/main/meetings/granolaDetect'
import { importGranolaExport, importOtterExport } from '../src/main/meetings/importService'
import { Database } from '../src/main/store/database'

const FIXTURES = join(import.meta.dirname, '../../../packages/core/tests/fixtures')
const OTTER = join(FIXTURES, 'otter/export')

let dir: string
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-imports-'))
  db = new Database(':memory:')
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The fixture export as Otter would zip it, plus the clutter a Mac adds. */
function otterZip(extra: Record<string, Uint8Array> = {}): Uint8Array {
  const mtime = new Date(2025, 10, 10, 9, 30, 0)
  const entries: Record<string, [Uint8Array, { mtime: Date }]> = {}
  for (const name of readdirSync(OTTER)) entries[`Otter export/${name}`] = [new Uint8Array(readFileSync(join(OTTER, name))), { mtime }]
  entries['__MACOSX/Otter export/._Design Review.txt'] = [strToU8('junk'), { mtime }]
  for (const [name, data] of Object.entries(extra)) entries[name] = [data, { mtime }]
  return zipSync(entries)
}

describe('reading Otter exports', () => {
  it('reads transcripts out of a zip, with their dates, and reports the rest', () => {
    const { files, skipped } = readOtterZip(otterZip({ 'Otter export/binary.txt': new Uint8Array(3000) }))
    expect(files.map((file) => file.path).sort()).toEqual([
      'Otter export/Design Review.txt',
      'Otter export/Weekly Sync_summary.txt',
      'Otter export/Weekly Sync_transcript.txt',
    ])
    expect(files[0]?.modifiedAt).toBe(new Date(2025, 10, 10, 9, 30, 0).getTime())
    expect(skipped.map((skip) => [skip.where, skip.reason]).sort()).toEqual([
      ['Otter export/binary.txt', 'unreadable'],
      ['Otter export/cover.pdf', 'not-a-transcript'],
    ])
  })

  it('reports oversized entries without unpacking them, and refuses what is not a zip', () => {
    const { skipped } = readOtterZip(zipSync({ 'big.txt': new Uint8Array(8 * 1024 * 1024 + 1).fill(65) }))
    expect(skipped).toEqual([{ where: 'big.txt', reason: 'too-large' }])
    expect(() => readOtterZip(strToU8('definitely not a zip'))).toThrow('could not be opened as a zip')
  }, 20_000)

  it('finds entry dates in the zip directory', () => {
    const times = zipModifiedTimes(zipSync({ 'a.txt': [strToU8('a'), { mtime: new Date(2024, 0, 2, 3, 4, 6) }] }))
    expect(times.get('a.txt')).toBe(new Date(2024, 0, 2, 3, 4, 6).getTime())
    expect(zipModifiedTimes(new Uint8Array(10)).size).toBe(0)
  })

  it('reads an unpacked folder, skipping clutter', () => {
    const folder = join(dir, 'Otter export')
    cpSync(OTTER, folder, { recursive: true })
    mkdirSync(join(folder, '__MACOSX'))
    writeFileSync(join(folder, '__MACOSX', '._Design Review.txt'), 'junk')
    writeFileSync(join(folder, '.DS_Store'), 'junk')
    const { files, skipped } = readOtterFolder(folder)
    expect(files.map((file) => file.path).sort()).toEqual(['Design Review.txt', 'Weekly Sync_summary.txt', 'Weekly Sync_transcript.txt'])
    expect(skipped).toEqual([{ where: 'cover.pdf', reason: 'not-a-transcript' }])
  })
})

describe('importing exports', () => {
  it('imports a Granola CSV once, however often it is imported', () => {
    const csv = join(dir, 'granola.csv')
    cpSync(join(FIXTURES, 'granola-export.csv'), csv)
    const first = importGranolaExport(db, csv, Date.UTC(2026, 0, 1))
    expect(describeImportResult(first)).toBe('3 imported, 3 skipped (1 no id, 1 no date, 1 repeated in the export)')
    expect(db.getMeeting(first.firstMeetingId!)?.title).toBe('Standup')

    const again = importGranolaExport(db, csv)
    expect(describeImportResult(again)).toBe('0 imported, 3 already here, 3 skipped (1 no id, 1 no date, 1 repeated in the export)')
    expect(db.listMeetings()).toHaveLength(3)

    const planning = db.listMeetings({ search: 'Atlas' })[0]!
    const detail = db.getMeetingDetail(planning.id)!
    expect(detail).toMatchObject({ importSource: 'granola', status: 'ready', userNotes: 'my notes: push back on the date,\nask Priya about budget' })
    expect(detail.summary).not.toContain('granola.ai')
    // Notes are kept as they were: no to-dos are made up from them.
    expect(detail.todos).toEqual([])
    expect(detail.segments.map((segment) => segment.speaker)).toEqual(['me', 'others', 'others', 'me'])
  })

  it('imports an Otter zip, and recognises the same export unpacked later', () => {
    const zip = join(dir, 'otter.zip')
    writeFileSync(zip, otterZip())
    const first = importOtterExport(db, zip)
    expect(describeImportResult(first)).toBe('2 imported, 1 skipped (not a transcript)')

    const weekly = db.listMeetings({ search: 'Okafor' })[0]!
    const detail = db.getMeetingDetail(weekly.id)!
    expect(detail.title).toBe('Weekly Sync')
    expect(detail.summary).toContain('launch is on Thursday')
    expect(detail.speakers?.map((speaker) => [speaker.displayName, speaker.nameSource])).toEqual([
      ['Priya Shah', 'import'],
      ['Sam Okafor', 'import'],
    ])
    const design = db.getMeetingDetail(db.listMeetings({ search: 'palette' })[0]!.id)!
    // No summary file, so the zip's date for the file is used.
    expect(design.startedAt).toBe(new Date(2025, 10, 10, 9, 30, 0).getTime())
    expect(design.endedAt).toBe(design.startedAt + 3_723_000)

    const folder = join(dir, 'unpacked')
    cpSync(OTTER, folder, { recursive: true })
    expect(describeImportResult(importOtterExport(db, folder))).toBe('0 imported, 2 already here, 1 skipped (not a transcript)')
    expect(db.listMeetings()).toHaveLength(2)
  })
})

describe('finding Granola', () => {
  const env = { home: '/home/ada', appData: 'C:\\Users\\ada\\AppData\\Roaming', configHome: null }
  it('looks where each platform keeps it', () => {
    expect(granolaLocations({ ...env, platform: 'darwin' })).toEqual([
      '/Applications/Granola.app',
      '/home/ada/Applications/Granola.app',
      '/home/ada/Library/Application Support/Granola',
    ])
    expect(granolaLocations({ ...env, platform: 'win32' })[0]).toMatch(/Roaming.Granola$/)
    expect(granolaLocations({ ...env, platform: 'linux' })).toEqual(['/home/ada/.config/Granola'])
  })

  it('reports the first place it exists', () => {
    const present = new Set(['/home/ada/Library/Application Support/Granola'])
    expect(findGranola({ ...env, platform: 'darwin' }, (path) => present.has(path))).toBe('/home/ada/Library/Application Support/Granola')
    expect(findGranola({ ...env, platform: 'darwin' }, () => false)).toBeNull()
  })
})
