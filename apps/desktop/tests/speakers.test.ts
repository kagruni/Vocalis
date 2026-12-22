import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MIGRATIONS } from '@undertone/core/db'
import type { ImportedMeetingRecord } from '@undertone/core/meetings'
import { importTranscriptFile } from '../src/main/meetings/importService'
import { Database } from '../src/main/store/database'
import { createNotesServer } from '../src/mcp/tools'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

let dir: string
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-speakers-'))
  db = new Database(':memory:')
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const record = (overrides: Partial<ImportedMeetingRecord> = {}): ImportedMeetingRecord => ({
  source: 'otter',
  importId: 'otter-1',
  title: 'Design sync',
  startedAt: Date.UTC(2026, 10, 3, 15),
  summary: '',
  userNotes: '',
  speakers: [
    { key: 'ada', label: 'Ada Lovelace', channel: 'others' },
    { key: 'grace', label: 'Grace Hopper', channel: 'others' },
  ],
  segments: [
    { speaker: 'others', startMs: 0, endMs: 5000, text: 'Morning, everyone.', speakerKey: 'ada' },
    { speaker: 'others', startMs: 5000, endMs: 9000, text: 'Let us start with the palette.', speakerKey: 'grace' },
    { speaker: 'others', startMs: 9000, endMs: 9500, text: 'Unattributed.' },
  ],
  ...overrides,
})

describe('upgrading an existing database', () => {
  it('keeps meetings and transcripts recorded before migration 3', () => {
    const path = join(dir, 'old.sqlite')
    const old = new DatabaseSync(path)
    // One transaction: a disk that syncs slowly would otherwise make this take seconds.
    old.exec('BEGIN')
    old.exec(MIGRATIONS[0]!)
    old.exec(MIGRATIONS[1]!)
    old.exec(`INSERT INTO meetings (id, title, started_at, status) VALUES ('m1', 'Before', 1, 'ready')`)
    old.exec(`INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text) VALUES ('m1', 'me', 0, 10, 'hello')`)
    old.exec('COMMIT')
    old.exec('PRAGMA user_version = 2')
    old.close()

    const upgraded = new Database(path)
    const detail = upgraded.getMeetingDetail('m1')
    expect(detail?.segments).toEqual([{ id: 1, speaker: 'me', startMs: 0, endMs: 10, text: 'hello', speakerId: null }])
    expect(detail?.speakers).toEqual([])
    expect(detail?.importSource).toBeNull()
    upgraded.close()
  }, 20_000)
})

describe('speakers and people', () => {
  it('stores imported speakers and ties segments to them', () => {
    const meeting = db.importMeeting(record(), 0)!
    const detail = db.getMeetingDetail(meeting.id)!
    expect(detail.importSource).toBe('otter')
    expect(detail.endedAt).toBe(meeting.startedAt + 9500)
    expect(detail.speakers?.map((speaker) => [speaker.label, speaker.displayName, speaker.nameSource])).toEqual([
      ['Ada Lovelace', 'Ada Lovelace', 'import'],
      ['Grace Hopper', 'Grace Hopper', 'import'],
    ])
    const byId = new Map(detail.speakers!.map((speaker) => [speaker.id, speaker.label]))
    expect(detail.segments.map((segment) => (segment.speakerId ? byId.get(segment.speakerId) : null))).toEqual([
      'Ada Lovelace',
      'Grace Hopper',
      null,
    ])
    // Speaker names are searchable.
    expect(db.listMeetings({ search: 'Hopper' }).map((found) => found.id)).toEqual([meeting.id])
  })

  it('never imports the same meeting twice', () => {
    expect(db.importMeeting(record(), 0)).not.toBeNull()
    expect(db.importMeeting(record({ title: 'Changed title' }), 0)).toBeNull()
    expect(db.listMeetings()).toHaveLength(1)
    // The same id from another source is a different meeting.
    expect(db.importMeeting(record({ source: 'granola' }), 0)).not.toBeNull()
  })

  it('renames a speaker by linking a person, reusing people by name', () => {
    const meeting = db.importMeeting(record(), 0)!
    const [first, second] = db.listSpeakers(meeting.id)
    const renamed = db.renameSpeaker(first!.id, '  Ada   King ')
    expect(renamed).toMatchObject({ label: 'Ada Lovelace', displayName: 'Ada King', nameSource: 'user' })
    db.renameSpeaker(second!.id, 'ada king')
    expect(db.listPeople().map((person) => person.name)).toEqual(['Ada King'])
    expect(db.listMeetings({ search: 'King' })).toHaveLength(1)
    // Clearing the name goes back to the label.
    expect(db.renameSpeaker(first!.id, '').displayName).toBe('Ada Lovelace')
  })

  it('keeps one person per email address', () => {
    const byEmail = db.savePerson({ name: 'sam@example.com', email: 'Sam@Example.com' })
    expect(db.savePerson({ name: 'Sam Lee', email: 'sam@example.com' })).toMatchObject({ id: byEmail.id, name: 'Sam Lee' })
    expect(db.savePerson({ name: 'Someone else', email: 'sam@example.com' }).name).toBe('Sam Lee')
    expect(db.listPeople()).toHaveLength(1)
    expect(() => db.savePerson({ name: ' ' })).toThrow()
  })

  it('drops a meeting’s speakers with it, but keeps the people', () => {
    const meeting = db.importMeeting(record(), 0)!
    db.renameSpeaker(db.listSpeakers(meeting.id)[0]!.id, 'Ada')
    db.deleteMeeting(meeting.id)
    expect(db.listSpeakers(meeting.id)).toEqual([])
    expect(db.listPeople()).toHaveLength(1)
  })
})

describe('importing a transcript file', () => {
  it('turns WebVTT voice tags into named speakers', () => {
    const path = join(dir, 'standup.vtt')
    writeFileSync(path, '﻿WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Ada>Hello\n\n00:00:04.000 --> 00:00:06.000\n<v Grace>Hi Ada\n')
    const { meeting, created } = importTranscriptFile(db, path)
    expect(created).toBe(true)
    const detail = db.getMeetingDetail(meeting.id)!
    expect(detail.title).toBe('standup')
    expect(detail.importSource).toBe('file')
    expect(detail.speakers?.map((speaker) => speaker.displayName)).toEqual(['Ada', 'Grace'])
    expect(detail.segments.map((segment) => segment.text)).toEqual(['Hello', 'Hi Ada'])

    // Importing the same file again finds the first meeting.
    expect(importTranscriptFile(db, path)).toEqual({ meeting: db.getMeeting(meeting.id), created: false })
    expect(db.listMeetings()).toHaveLength(1)
  })

  it('refuses an empty file', () => {
    const path = join(dir, 'empty.txt')
    writeFileSync(path, '\n\n')
    expect(() => importTranscriptFile(db, path)).toThrow('no text')
  })
})

describe('the notes server', () => {
  it('names speakers in get_meeting transcripts', async () => {
    const meeting = db.importMeeting(record(), 0)!
    const text = await getMeetingText(meeting.id)
    expect(text).toContain('[00:00] Ada Lovelace: Morning, everyone.')
    expect(text).toContain('[00:09] Others: Unattributed.')
  })
})

async function getMeetingText(id: string): Promise<string> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createNotesServer(db, 'test').connect(serverSide)
  const client = new Client({ name: 'test-client', version: '0.0.0' })
  await client.connect(clientSide)
  const result = await client.callTool({ name: 'get_meeting', arguments: { id, include_transcript: true } })
  await client.close()
  return (result.content as { text: string }[]).map((part) => part.text).join('\n')
}
