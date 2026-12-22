import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  GRANOLA_LIMITS,
  ImportError,
  describeImportResult,
  parseClockStamp,
  parseCsv,
  parseExportDate,
  parseGranolaCsv,
  parseGranolaTranscript,
  parseOtterExport,
  parseOtterSummary,
  parseOtterTranscript,
  readCsv,
  stripGranolaFooter,
  utf8Length,
  type OtterFile,
} from '../src/meetings'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')

describe('CSV', () => {
  it('reads plain, quoted and empty fields', () => {
    expect(parseCsv('a,b,c\n1,"two, with comma",\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', 'two, with comma', ''],
    ])
  })

  it('unescapes doubled quotes and keeps line breaks inside quotes', () => {
    expect(parseCsv('"say ""hi""","line one\nline two\r\nline three"\n')).toEqual([['say "hi"', 'line one\nline two\r\nline three']])
  })

  it('accepts CRLF, LF and CR line ends, a byte-order mark and no final line break', () => {
    expect(parseCsv('﻿a,b\r\n1,2\r3,4\n5,6')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
    ])
  })

  it('skips blank lines and reports where each record starts', () => {
    const records = [...readCsv('h1,h2\n\n"multi\nline",x\r\n\r\nlast,y\n')]
    expect(records.map((record) => [record.line, record.fields])).toEqual([
      [1, ['h1', 'h2']],
      [3, ['multi\nline', 'x']],
      [6, ['last', 'y']],
    ])
  })

  it('keeps stray quotes in unquoted fields and text after a closing quote', () => {
    expect(parseCsv('5" screen,"quoted"tail\n')).toEqual([['5" screen', 'quotedtail']])
  })

  it('rejects an unterminated quote and an oversized cell', () => {
    expect(() => parseCsv('a,"never closed\n1,2\n')).toThrow('never closed')
    expect(() => parseCsv(`a,${'x'.repeat(50)}\n`, { maxFieldChars: 10 })).toThrow('larger than allowed')
    expect(() => parseCsv(`a,"${'x'.repeat(50)}"\n`, { maxFieldChars: 10 })).toThrow('larger than allowed')
  })

  it('can stop early without reading the rest', () => {
    const reader = readCsv('a\nb\n"broken')
    expect(reader.next().value?.fields).toEqual(['a'])
    expect(reader.next().value?.fields).toEqual(['b'])
  })
})

describe('export dates and clocks', () => {
  it('reads ISO and written-out dates, with and without zones', () => {
    expect(parseExportDate('2025-11-03T15:00:00.000Z')).toBe(Date.UTC(2025, 10, 3, 15))
    expect(parseExportDate('2025-11-03T16:00:00+01:00')).toBe(Date.UTC(2025, 10, 3, 15))
    expect(parseExportDate('Nov 4, 2025 3:04 PM PST')).toBe(Date.UTC(2025, 10, 4, 23, 4))
    expect(parseExportDate('Tuesday, November 4, 2025 at 3:04 PM CET')).toBe(Date.UTC(2025, 10, 4, 14, 4))
    expect(parseExportDate('4 Nov 2025 15:04 +0100')).toBe(Date.UTC(2025, 10, 4, 14, 4))
    expect(parseExportDate('November 6, 2025 at 9:30 AM')).toBe(new Date(2025, 10, 6, 9, 30).getTime())
    expect(parseExportDate('November 3, 2025')).toBe(new Date(2025, 10, 3, 12).getTime())
    expect(parseExportDate('2025-11-03')).toBe(new Date(2025, 10, 3, 12).getTime())
    expect(parseExportDate('12:00 AM')).toBeNull()
  })

  it('reads the shapes the platform date reader understands', () => {
    expect(parseExportDate('2025-11-03 15:00:00+00')).toBe(Date.UTC(2025, 10, 3, 15))
    expect(parseExportDate('2025-11-03 16:00:00+01')).toBe(Date.UTC(2025, 10, 3, 15))
    expect(parseExportDate('Mon Nov 03 2025 16:04:05 GMT+0100 (Central European Standard Time)')).toBe(
      Date.UTC(2025, 10, 3, 15, 4, 5),
    )
    expect(parseExportDate('11/03/2025 15:04')).toBe(new Date(2025, 10, 3, 15, 4).getTime())
  })

  it('rejects what is not a date', () => {
    for (const text of ['', 'sometime last week', 'Smarch 3, 2025', 'Nov 31, 2025', '2025-13-01', 'Nov 3, 2025 3:04 PM XYZT']) {
      expect(parseExportDate(text)).toBeNull()
    }
  })

  it('reads clock stamps', () => {
    expect(parseClockStamp('0:05')).toBe(5000)
    expect(parseClockStamp('12:34')).toBe(754_000)
    expect(parseClockStamp('1:02:03')).toBe(3_723_000)
    expect(parseClockStamp('00:00:01,500')).toBe(1500)
    expect(parseClockStamp('1:75')).toBeNull()
    expect(parseClockStamp('Ada')).toBeNull()
  })

  it('measures UTF-8 size', () => {
    expect(utf8Length('abc')).toBe(3)
    expect(utf8Length('é')).toBe(2)
    expect(utf8Length('—')).toBe(3)
    expect(utf8Length('😀')).toBe(4)
  })
})

describe('Granola', () => {
  it('reads an export into meetings and reports what it skipped', () => {
    const { meetings, skipped } = parseGranolaCsv(fixture('granola-export.csv'))
    expect(meetings.map((meeting) => [meeting.importId, meeting.title])).toEqual([
      ['doc-001', 'Q4 planning'],
      ['doc-005', 'Standup'],
      ['doc-002', 'Customer call — Initech (edited)'],
    ])
    expect(skipped).toEqual([
      { where: 'row 17', reason: 'no-id' },
      { where: 'row 18', reason: 'no-date' },
      { where: 'row 20', reason: 'duplicate' },
    ])

    const planning = meetings[0]!
    expect(planning).toMatchObject({ source: 'granola', startedAt: Date.UTC(2025, 10, 3, 15), speakers: [] })
    // The footer that links back to Granola is gone; the rest, line breaks normalised, stays.
    expect(planning.summary).toBe(
      '### Summary\nWe agreed on the Q4 roadmap.\n\n- Launch "Atlas" in November\n- Hire two engineers, one in Berlin',
    )
    expect(planning.userNotes).toBe('my notes: push back on the date,\nask Priya about budget')
    expect(planning.segments.map((segment) => [segment.speaker, segment.text])).toEqual([
      ['me', 'Shall we start with the roadmap?'],
      ['others', 'Yes, Atlas first.'],
      ['others', 'November works for us.'],
      ['me', "Great, then let's lock it."],
    ])
    expect(meetings[2]?.startedAt).toBe(Date.UTC(2025, 10, 4, 23, 4))
  })

  it('keeps clock stamps from transcript lines', () => {
    expect(parseGranolaTranscript('[00:05] They want a 2-year term.\n01:10 - Pricing stays flat.\nNo stamp.')).toEqual([
      { speaker: 'others', startMs: 5000, endMs: 5000, text: 'They want a 2-year term.' },
      { speaker: 'others', startMs: 70_000, endMs: 70_000, text: 'Pricing stays flat.' },
      { speaker: 'others', startMs: 70_000, endMs: 70_000, text: 'No stamp.' },
    ])
  })

  it('strips only a trailing Granola footer', () => {
    expect(stripGranolaFooter('Notes\n\nChat with meeting transcript: [https://notes.granola.ai/d/abc](https://notes.granola.ai/d/abc)\n\n')).toBe('Notes')
    expect(stripGranolaFooter('See granola.ai for more.\nThe real last line')).toBe('See granola.ai for more.\nThe real last line')
    expect(stripGranolaFooter('Body\n___\nhttps://notes.granola.ai/d/1')).toBe('Body')
  })

  it('imports the rows before a record that cannot be read', () => {
    const csv = ['document_id,document_created,document_title', 'a,2025-01-01,First', 'b,2025-01-02,"Never closed', 'c,2025-01-03,Lost'].join('\n')
    const { meetings, skipped } = parseGranolaCsv(csv)
    expect(meetings.map((meeting) => meeting.importId)).toEqual(['a'])
    expect(skipped).toEqual([{ where: 'line 3 onwards', reason: 'unreadable' }])
  })

  it('skips rows with a cell over its size cap', () => {
    const big = (bytes: number): string => 'x'.repeat(bytes + 1)
    const csv = [
      'document_id,document_created,summary,notes,transcript',
      `a,2025-01-01,${big(GRANOLA_LIMITS.summaryBytes)},,`,
      `b,2025-01-01,,${big(GRANOLA_LIMITS.notesBytes)},`,
      `c,2025-01-01,,,${big(GRANOLA_LIMITS.transcriptBytes)}`,
      `d,2025-01-01,${'é'.repeat(GRANOLA_LIMITS.summaryBytes / 2)},,`,
      `e,2025-01-01,${'é'.repeat(GRANOLA_LIMITS.summaryBytes / 2 + 1)},,`,
    ].join('\n')
    const { meetings, skipped } = parseGranolaCsv(csv)
    expect(meetings.map((meeting) => meeting.importId)).toEqual(['d'])
    expect(skipped.map((skip) => skip.reason)).toEqual(['too-large', 'too-large', 'too-large', 'too-large'])
  }, 20_000)

  it(`stops past ${GRANOLA_LIMITS.rows} rows`, () => {
    const rows = (count: number): string =>
      ['document_id,document_created', ...Array.from({ length: count }, (_, index) => `id-${index},2025-01-01`)].join('\n')
    expect(parseGranolaCsv(rows(GRANOLA_LIMITS.rows)).meetings).toHaveLength(GRANOLA_LIMITS.rows)
    expect(() => parseGranolaCsv(rows(GRANOLA_LIMITS.rows + 1))).toThrow(ImportError)
  }, 20_000)

  it('refuses files that are not a Granola export', () => {
    expect(() => parseGranolaCsv('')).toThrow('empty')
    expect(() => parseGranolaCsv('title,date\nx,y\n')).toThrow('does not look like a Granola export')
    expect(() => parseGranolaCsv('document_id,document_created\n"a,2025-01-01\n')).toThrow('could not be read as CSV')
  })

  it('drops control characters that exports sometimes carry', () => {
    const { meetings } = parseGranolaCsv('document_id,document_created,document_title\nx,2025-01-01,"Bad\u0000 \u0007title"\n')
    expect(meetings[0]?.title).toBe('Bad title')
  })
})

describe('Otter', () => {
  it('keeps recurring meetings with the same file name and opening apart', () => {
    const opening = 'Ada Lovelace  0:00\nMorning, everyone.\n\n'
    const { meetings } = parseOtterExport([
      { path: '2025-03/Daily Standup.txt', text: `${opening}Grace Hopper  0:05\nMarch news.\n`, modifiedAt: null },
      { path: '2025-04/Daily Standup.txt', text: `${opening}Grace Hopper  0:05\nApril news.\n`, modifiedAt: null },
    ])
    expect(meetings).toHaveLength(2)
    expect(new Set(meetings.map((meeting) => meeting.importId)).size).toBe(2)
  })

  it('reports a plain transcript that a suffixed one replaced', () => {
    const { meetings, skipped } = parseOtterExport([
      { path: 'Sync.txt', text: 'Ada  0:00\nHello.\n', modifiedAt: null },
      { path: 'Sync_transcript.txt', text: 'Ada  0:00\nHello there.\n', modifiedAt: null },
    ])
    expect(meetings).toHaveLength(1)
    expect(skipped).toEqual([{ where: 'Sync.txt', reason: 'duplicate' }])
  })

  it('reads the speaker-and-time header layout', () => {
    const parsed = parseOtterTranscript(fixture('otter/export/Design Review.txt'))
    expect(parsed.layout).toBe('named-headers')
    expect(parsed.speakers).toEqual([
      { key: 'ada lovelace', label: 'Ada Lovelace', channel: 'others' },
      { key: 'grace hopper', label: 'Grace Hopper', channel: 'others' },
    ])
    expect(parsed.segments).toEqual([
      { speaker: 'others', startMs: 0, endMs: 7000, text: "Morning, everyone. Let's start with the palette.", speakerKey: 'ada lovelace' },
      { speaker: 'others', startMs: 7000, endMs: 3_723_000, text: "The warm variant reads better on the dark theme. I'd go with it.", speakerKey: 'grace hopper' },
      { speaker: 'others', startMs: 3_723_000, endMs: 3_723_000, text: 'Agreed. Icons next week.', speakerKey: 'ada lovelace' },
    ])
  })

  it('reads timed blocks with a "Name:" prefix, CRLF and all', () => {
    const parsed = parseOtterTranscript(fixture('otter/export/Weekly Sync_transcript.txt'))
    expect(parsed.layout).toBe('name-prefix')
    expect(parsed.speakers.map((speaker) => speaker.label)).toEqual(['Priya Shah', 'Sam Okafor'])
    expect(parsed.segments.map((segment) => [segment.startMs, segment.speakerKey, segment.text])).toEqual([
      [0, 'priya shah', 'Quick round today.'],
      [12_000, 'sam okafor', 'Migration is done, error rates are flat.'],
      // "Note:" later in the text is speech, not a speaker.
      [31_000, 'priya shah', 'Great. Note: ship Thursday.'],
    ])
  })

  it('does not take a one-off "Label:" for a speaker', () => {
    const parsed = parseOtterTranscript('0:00\nAgenda: budget, hiring\n\n0:10\nWe start with the budget.\n')
    expect(parsed.speakers).toEqual([])
    expect(parsed.segments.map((segment) => segment.text)).toEqual(['Agenda: budget, hiring', 'We start with the budget.'])
  })

  it('reads SubRip cues and plain untimed text', () => {
    const srt = parseOtterTranscript('1\n00:00:01,000 --> 00:00:04,000\nAda: Hello\n\n2\n00:00:05,000 --> 00:00:06,500\nGrace: Hi Ada\n')
    expect(srt.segments.map((segment) => [segment.startMs, segment.endMs, segment.speakerKey, segment.text])).toEqual([
      [1000, 4000, 'ada', 'Hello'],
      [5000, 6500, 'grace', 'Hi Ada'],
    ])
    const plain = parseOtterTranscript('First paragraph\ncontinues.\n\nSecond one.\n\nTranscribed by https://otter.ai\n')
    expect(plain).toMatchObject({ timed: false, layout: 'untimed', speakers: [] })
    expect(plain.segments.map((segment) => segment.text)).toEqual(['First paragraph continues.', 'Second one.'])
  })

  it('reads a summary file’s title, date and notes', () => {
    expect(parseOtterSummary(fixture('otter/export/Weekly Sync_summary.txt'))).toEqual({
      title: 'Weekly Sync',
      date: new Date(2025, 10, 3, 12).getTime(),
      body: 'Keywords: migration, launch\n\nThe migration is finished and the launch is on Thursday.',
    })
  })

  const exportFiles = (prefix = ''): OtterFile[] => [
    ...readdirSync(join(FIXTURES, 'otter/export')).map((name) => ({
      path: `${prefix}${name}`,
      text: fixture(`otter/export/${name}`),
      modifiedAt: Date.UTC(2025, 10, 10),
    })),
    { path: `${prefix}__MACOSX/._Design Review.txt`, text: 'junk', modifiedAt: null },
    { path: `${prefix}.DS_Store`, text: 'junk', modifiedAt: null },
  ]

  it('reads a mixed export folder: both layouts, a summary, and files to skip', () => {
    const { meetings, skipped } = parseOtterExport(exportFiles('export/'))
    expect(skipped).toEqual([{ where: 'export/cover.pdf', reason: 'not-a-transcript' }])
    const byTitle = Object.fromEntries(meetings.map((meeting) => [meeting.title, meeting]))
    expect(Object.keys(byTitle).sort()).toEqual(['Design Review', 'Weekly Sync'])
    expect(byTitle['Design Review']).toMatchObject({ source: 'otter', startedAt: Date.UTC(2025, 10, 10), summary: '' })
    expect(byTitle['Design Review']?.segments).toHaveLength(3)
    expect(byTitle['Weekly Sync']).toMatchObject({
      startedAt: new Date(2025, 10, 3, 12).getTime(),
      summary: 'Keywords: migration, launch\n\nThe migration is finished and the launch is on Thursday.',
    })
    expect(byTitle['Weekly Sync']?.speakers.map((speaker) => speaker.label)).toEqual(['Priya Shah', 'Sam Okafor'])
  })

  it('gives the same import ids whether the export is a zip or an unpacked folder', () => {
    const ids = (files: OtterFile[]): string[] => parseOtterExport(files).meetings.map((meeting) => meeting.importId).sort()
    expect(ids(exportFiles('export/'))).toEqual(ids(exportFiles('Otter export 2025-11/')))
    expect(new Set(ids(exportFiles())).size).toBe(2)
  })

  it('skips empty and oversized files', () => {
    const { meetings, skipped } = parseOtterExport([
      { path: 'empty.txt', text: '\n\nTranscribed by https://otter.ai\n', modifiedAt: null },
      { path: 'huge.txt', text: 'x'.repeat(8 * 1024 * 1024 + 1), modifiedAt: null },
    ])
    expect(meetings).toEqual([])
    expect(skipped.map((skip) => [skip.where, skip.reason])).toEqual([
      ['huge.txt', 'too-large'],
      ['empty.txt', 'empty'],
    ])
  })
})

describe('import summary', () => {
  it('says what happened in one line', () => {
    expect(describeImportResult({ imported: 41, existing: 3, skipped: [{ where: 'row 4', reason: 'no-date' }] })).toBe(
      '41 imported, 3 already here, 1 skipped (no date)',
    )
    expect(
      describeImportResult({
        imported: 2,
        existing: 0,
        skipped: [
          { where: 'a', reason: 'no-id' },
          { where: 'b', reason: 'no-date' },
          { where: 'c', reason: 'no-date' },
        ],
      }),
    ).toBe('2 imported, 3 skipped (2 no date, 1 no id)')
    expect(describeImportResult({ imported: 0, existing: 5, skipped: [] })).toBe('0 imported, 5 already here')
  })
})
