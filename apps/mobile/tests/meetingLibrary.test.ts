import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeImportResult, gapMarkerText, isGapMarker } from '@undertone/core/meetings'
import { ChatEndpointModel } from '@undertone/core/providers'
import { Repository } from '../src/lib/db/repository'
import { WEB_MIGRATIONS } from '../src/lib/db/webSchema'
import { askQuestion, LIBRARY_THREAD, meetingThread } from '../src/lib/meetings/chat'
import { markdownFileName, meetingMarkdown } from '../src/lib/meetings/export'
import { checkPickedSizes, guessImportKind, IMPORT_LIMITS, importPicked, readOtterZip } from '../src/lib/meetings/imports'
import { notesMissSpeakers, refreshNotesNames } from '../src/lib/meetings/speakers'
import { nodeDriver } from './nodeDriver'
import { startStandIn } from './standInServer'

const NOW = new Date(2026, 11, 2, 9, 0, 0).getTime()
const FIXTURES = join(__dirname, '../../../packages/core/tests/fixtures')
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

let driver: ReturnType<typeof nodeDriver>
let repository: Repository
let clock = NOW

beforeEach(async () => {
  driver = nodeDriver()
  clock = NOW
  repository = await Repository.open(driver, { newId: randomUUID, now: () => clock++ })
})
afterEach(() => driver.close())

async function readyMeeting(title: string, startedAt: number, lines: string[], summary = ''): Promise<string> {
  const store = repository.meetings
  const meeting = await store.createMeeting({ title, startedAt })
  for (const [index, text] of lines.entries()) await store.addSegment(meeting.id, { speaker: 'me', startMs: index * 5000, endMs: index * 5000 + 4000, text, speakerId: null })
  await store.updateMeeting(meeting.id, { status: 'ready', summary, endedAt: startedAt + 60_000 })
  return meeting.id
}

describe('the meetings library', () => {
  it('files meetings in folders, pins them to the top, and searches inside a folder', async () => {
    const store = repository.meetings
    const roof = await readyMeeting('Roof visit', NOW, ['the gutter leaks'])
    const budget = await readyMeeting('Budget review', NOW + 1000, ['the roof costs too much'])
    const standup = await readyMeeting('Standup', NOW + 2000, ['nothing on the roof today'])

    const work = await store.saveFolder({ name: '  Work   stuff ' })
    expect(work.name).toBe('Work stuff')
    await expect(store.saveFolder({ name: ' ' })).rejects.toThrow('Give the folder a name')
    const renamed = await store.saveFolder({ id: work.id, name: 'Work' })
    expect(renamed).toMatchObject({ id: work.id, name: 'Work' })
    const home = await store.saveFolder({ name: 'home' })
    expect((await store.listFolders()).map((folder) => folder.name)).toEqual(['home', 'Work'])

    await store.updateMeeting(roof, { folderId: home.id })
    await store.updateMeeting(budget, { folderId: work.id })
    await store.updateMeeting(standup, { folderId: work.id })
    expect((await store.listMeetings({ folderId: work.id })).map((meeting) => meeting.id)).toEqual([standup, budget])
    expect((await store.listMeetings({ folderId: work.id, search: 'costs' })).map((meeting) => meeting.id)).toEqual([budget])

    // Pinned first, then newest.
    await store.updateMeeting(roof, { pinned: true })
    expect((await store.listMeetings()).map((meeting) => meeting.id)).toEqual([roof, standup, budget])
    expect((await store.listMeetings({ pinned: true })).map((meeting) => meeting.id)).toEqual([roof])
    await store.updateMeeting(roof, { pinned: false })
    expect((await store.listMeetings()).map((meeting) => meeting.id)).toEqual([standup, budget, roof])

    // Deleting a folder keeps its meetings, unfiled.
    await store.deleteFolder(work.id)
    expect(await store.listFolders()).toHaveLength(1)
    expect((await store.getMeeting(budget))?.folderId).toBeNull()
    expect(await store.getMeeting(standup)).not.toBeNull()
  })

  it('ranks meetings for a question by its significant words, with and without full-text search', async () => {
    const roof = await readyMeeting('Roof visit', NOW, ['the gutter leaks and the scaffolding'], 'Scaffolding booked for Tuesday')
    const budget = await readyMeeting('Budget review', NOW + 1000, ['money for the gutter'])
    await readyMeeting('Standup', NOW + 2000, ['nothing much'])
    expect(await repository.meetings.rankMeetings('When is the scaffolding?', 5)).toEqual([roof])
    expect(new Set(await repository.meetings.rankMeetings('what about the gutter', 5))).toEqual(new Set([roof, budget]))
    expect(await repository.meetings.rankMeetings('what is it', 5)).toEqual([])

    // The web preview's schema has no FTS5: the same questions find the same meetings by LIKE.
    const webDriver = nodeDriver()
    try {
      const web = await Repository.open(webDriver, { newId: randomUUID, now: () => NOW, migrations: WEB_MIGRATIONS })
      const meeting = await web.meetings.createMeeting({ title: 'Roof visit', startedAt: NOW })
      await web.meetings.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 1, text: 'the 50% scaffolding_quote', speakerId: null })
      await web.meetings.indexMeeting(meeting.id)
      await web.meetings.createMeeting({ title: 'Other', startedAt: NOW })
      expect(await web.meetings.rankMeetings('scaffolding quote please', 5)).toEqual([meeting.id])
      expect((await web.meetings.listMeetings({ search: '50%' })).map((item) => item.id)).toEqual([meeting.id])
    } finally {
      webDriver.close()
    }
  })

  it('answers questions about one meeting and about all of them, keeping the thread', async () => {
    const roof = await readyMeeting('Roof visit', NOW, ['Ana will send the quote on Friday.', gapMarkerText(30_000, 'phone call')], 'The roof needs work.')
    await readyMeeting('Budget review', NOW + 1000, ['We have ten thousand for repairs.'], 'Repairs budget: 10k.')
    const standIn = await startStandIn({ reply: 'Friday [00:00].' })
    try {
      const model = new ChatEndpointModel(`${standIn.url}/v1`, 'stand-in', 'sk-test')
      const deps = { store: repository.meetings, languageModel: () => model }

      const answer = await askQuestion(meetingThread(roof), '  When does the quote come? ', deps)
      expect(answer).toMatchObject({ role: 'assistant', content: 'Friday [00:00].', threadId: `meeting:${roof}` })
      const first = JSON.parse(standIn.requests[0]!.body.toString()) as { messages: { role: string; content: string }[] }
      const system = first.messages[0]!.content
      expect(system).toContain('One microphone picked up everyone in the room')
      expect(system).toContain('[00:00] Ana will send the quote on Friday.')
      expect(system).not.toMatch(/\] (Me|Others):/)
      expect(first.messages.at(-1)).toEqual({ role: 'user', content: 'When does the quote come?' })

      // A follow-up carries the thread.
      await askQuestion(meetingThread(roof), 'And who sends it?', deps)
      const second = JSON.parse(standIn.requests[1]!.body.toString()) as { messages: { role: string; content: string }[] }
      expect(second.messages.slice(1).map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
      expect((await repository.meetings.listChat(meetingThread(roof))).map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant'])

      // Across all meetings: their notes, the best match included.
      await askQuestion(LIBRARY_THREAD, 'What is the repairs budget?', deps)
      const library = JSON.parse(standIn.requests[2]!.body.toString()) as { messages: { role: string; content: string }[] }
      expect(library.messages[0]!.content).toContain('Repairs budget: 10k.')
      expect(library.messages[0]!.content).toContain('Title: Roof visit')
      expect(library.messages).toHaveLength(2)

      // Deleting a meeting deletes its thread and its action items, but no one else's.
      await repository.meetings.replaceMeetingTodos(roof, [{ text: 'Send the quote', owner: 'Ana' }])
      const own = await repository.meetings.saveTodo({ text: 'Water the plants' })
      await repository.meetings.deleteMeeting(roof)
      expect(await repository.meetings.listChat(meetingThread(roof))).toEqual([])
      expect((await repository.meetings.listTodos()).map((todo) => todo.id)).toEqual([own.id])
      await expect(askQuestion(meetingThread(roof), 'Still there?', deps)).rejects.toThrow('no longer exists')
      await expect(askQuestion(LIBRARY_THREAD, '  ', deps)).rejects.toThrow('Type a question first')
      await expect(askQuestion(LIBRARY_THREAD, 'Hi', { ...deps, languageModel: () => null })).rejects.toThrow('cleanup model')
    } finally {
      await standIn.close()
    }
  })

  it('never sends two questions in a row after one went unanswered', async () => {
    const roof = await readyMeeting('Roof visit', NOW, ['hello'])
    const turns: string[][] = []
    let fail = true
    const model = {
      label: 'stand-in',
      complete: async () => '',
      chat: async (_system: string, history: { role: string }[]) => {
        turns.push(history.map((turn) => turn.role))
        if (fail) throw new Error('offline')
        return 'ok'
      },
    }
    await expect(askQuestion(meetingThread(roof), 'First?', { store: repository.meetings, languageModel: () => model })).rejects.toThrow('offline')
    fail = false
    await askQuestion(meetingThread(roof), 'Second?', { store: repository.meetings, languageModel: () => model })
    expect(turns[1]).toEqual(['user'])
  })
})

describe('import', () => {
  it('imports transcript and notes files once, with the voices a WebVTT file names', async () => {
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Ana>Hello all.\n\n00:00:05.000 --> 00:00:07.500\n<v Ben>Hi Ana.\n'
    const files = [
      { name: 'Kickoff.vtt', bytes: bytes(`﻿${vtt}`) },
      { name: 'Notes.md', bytes: bytes('# Decisions\n- Ship it') },
      { name: 'empty.txt', bytes: bytes('   \n') },
      { name: 'photo.txt', bytes: new Uint8Array([0, 1, 2, 3, 0, 0, 0, 255, 0, 0]) },
    ]
    expect(guessImportKind(files.map((file) => file.name))).toBe('file')
    const result = await importPicked('file', files, repository.meetings, NOW)
    expect(result).toMatchObject({ source: 'file', imported: 2, existing: 0 })
    expect(result.skipped.map((skip) => [skip.where, skip.reason])).toEqual([
      ['empty.txt', 'empty'],
      ['photo.txt', 'unreadable'],
    ])
    const kickoff = (await repository.meetings.listMeetings({ search: 'Kickoff' }))[0]!
    const detail = (await repository.meetings.getMeetingDetail(kickoff.id))!
    expect(detail).toMatchObject({ status: 'ready', importSource: 'file', startedAt: NOW, endedAt: NOW + 7500 })
    expect(detail.speakers?.map((speaker) => [speaker.displayName, speaker.nameSource])).toEqual([
      ['Ana', 'import'],
      ['Ben', 'import'],
    ])
    expect(meetingMarkdown(detail)).toContain('[00:01] Ana: Hello all.')
    expect((await repository.meetings.listMeetings({ search: 'Decisions' }))[0]?.summary).toContain('Ship it')

    // The same files again: found, not added.
    const again = await importPicked('file', files.slice(0, 2), repository.meetings, NOW + 5000)
    expect(again).toMatchObject({ imported: 0, existing: 2 })
    expect(await repository.meetings.listMeetings()).toHaveLength(2)
  })

  it('imports a Granola CSV export through the shared parser', async () => {
    const csv = readFileSync(join(FIXTURES, 'granola-export.csv'))
    const files = [{ name: 'granola.csv', bytes: new Uint8Array(csv) }]
    expect(guessImportKind(['granola.csv'])).toBe('granola')
    const result = await importPicked('granola', files, repository.meetings, NOW)
    expect(result.imported).toBeGreaterThan(0)
    expect(result.firstMeetingId).not.toBeNull()
    const planning = (await repository.meetings.listMeetings({ search: 'Atlas' }))[0]!
    expect(planning).toMatchObject({ title: 'Q4 planning', importSource: 'granola' })
    expect(describeImportResult(await importPicked('granola', files, repository.meetings, NOW))).toMatch(/^0 imported, \d+ already here/)
  })

  it('keeps Granola’s “Me” and “Them” when asking about an import and exporting it', async () => {
    const csv = readFileSync(join(FIXTURES, 'granola-export.csv'))
    await importPicked('granola', [{ name: 'granola.csv', bytes: new Uint8Array(csv) }], repository.meetings, NOW)
    const planning = (await repository.meetings.listMeetings({ search: 'Atlas' }))[0]!
    const detail = (await repository.meetings.getMeetingDetail(planning.id))!
    expect(detail.segments.map((segment) => [segment.speaker, segment.speakerId])).toContainEqual(['others', null])

    const markdown = meetingMarkdown(detail)
    expect(markdown).toMatch(/\] Me: Shall we start with the roadmap\?/)
    expect(markdown).toMatch(/\] Others: Yes, Atlas first\./)

    const standIn = await startStandIn({ reply: 'Atlas.' })
    try {
      const model = new ChatEndpointModel(`${standIn.url}/v1`, 'stand-in', 'sk-test')
      await askQuestion(meetingThread(planning.id), 'What launches first?', { store: repository.meetings, languageModel: () => model })
      const system = (JSON.parse(standIn.requests[0]!.body.toString()) as { messages: { content: string }[] }).messages[0]!.content
      expect(system).toContain('"Me" is the person asking')
      expect(system).not.toContain('One microphone picked up everyone')
      expect(system).toMatch(/\] Me: Shall we start with the roadmap\?/)
      expect(system).toMatch(/\] Others: Yes, Atlas first\./)
    } finally {
      await standIn.close()
    }
  })

  it('checks the sizes the picker reports before reading anything', () => {
    const MB = 1024 * 1024
    // A transcript file over its limit is skipped, not read; the rest are read.
    expect(checkPickedSizes('file', [{ name: 'a.vtt', size: MB }, { name: 'huge.txt', size: IMPORT_LIMITS.fileBytes + 1 }, { name: 'b.srt', size: null }])).toEqual(['read', 'too-large', 'read'])
    expect(checkPickedSizes('otter', [{ name: 'one.txt', size: 9 * MB }, { name: 'export.zip', size: 90 * MB }])).toEqual(['too-large', 'read'])
    // The export itself too large: refused.
    expect(() => checkPickedSizes('granola', [{ name: 'granola.csv', size: IMPORT_LIMITS.csvBytes + 1 }])).toThrow('larger than any Granola export')
    expect(() => checkPickedSizes('otter', [{ name: 'otter.zip', size: IMPORT_LIMITS.archiveBytes + 1 }])).toThrow('larger than any Otter export')
    // Many files, each fine, that add up to too much.
    const many = Array.from({ length: 8 }, (_, index) => ({ name: `part ${index}.txt`, size: 15 * MB }))
    expect(() => checkPickedSizes('file', many)).toThrow('add up to more than one import')
  })

  it('reports files too large to read as skipped, and refuses an export too large to read', async () => {
    const result = await importPicked(
      'file',
      [
        { name: 'huge.txt', bytes: new Uint8Array(0), tooLarge: true },
        { name: 'small.txt', bytes: bytes('Ana: hello there'), modifiedAt: NOW - 86_400_000 },
      ],
      repository.meetings,
      NOW,
    )
    expect(result).toMatchObject({ imported: 1, skipped: [{ where: 'huge.txt', reason: 'too-large' }] })
    // Dated when the file was last changed, not when it was imported.
    expect((await repository.meetings.getMeeting(result.firstMeetingId!))?.startedAt).toBe(NOW - 86_400_000)
    await expect(importPicked('granola', [{ name: 'granola.csv', bytes: new Uint8Array(0), tooLarge: true }], repository.meetings)).rejects.toThrow('larger than any Granola export')
    await expect(importPicked('otter', [{ name: 'otter.zip', bytes: new Uint8Array(0), tooLarge: true }], repository.meetings)).rejects.toThrow('larger than any Otter export')
  })

  it('imports an Otter zip (and the same files picked one by one) without duplicates', async () => {
    const dir = join(FIXTURES, 'otter/export')
    const names = ['Design Review.txt', 'Weekly Sync_transcript.txt', 'Weekly Sync_summary.txt']
    const entries = Object.fromEntries(names.map((name) => [`export/${name}`, new Uint8Array(readFileSync(join(dir, name)))]))
    const zip = zipSync({ ...entries, 'export/cover.pdf': new Uint8Array([37, 80, 68, 70]), '__MACOSX/._junk.txt': new Uint8Array([0]) })
    expect(guessImportKind(['otter.zip'])).toBe('otter')

    const unpacked = readOtterZip(zip)
    expect(unpacked.files.map((file) => file.path).sort()).toEqual(names.map((name) => `export/${name}`).sort())
    expect(unpacked.files.every((file) => typeof file.modifiedAt === 'number')).toBe(true)
    expect(unpacked.skipped).toContainEqual({ where: 'export/cover.pdf', reason: 'not-a-transcript' })

    const result = await importPicked('otter', [{ name: 'otter.zip', bytes: zip }], repository.meetings, NOW)
    expect(result).toMatchObject({ source: 'otter', imported: 2, existing: 0 })
    const sync = (await repository.meetings.listMeetings({ search: 'Weekly' }))[0]!
    expect(sync.importSource).toBe('otter')
    expect((await repository.meetings.getMeetingDetail(sync.id))!.segments.length).toBeGreaterThan(0)

    await expect(importPicked('otter', [{ name: 'broken.zip', bytes: bytes('not a zip at all') }], repository.meetings)).rejects.toThrow('could not be opened as a zip')
    await expect(importPicked('otter', [], repository.meetings)).rejects.toThrow('No file was picked')
  })
})

describe('export', () => {
  it('writes the room transcript with names and translations, under a safe file name', async () => {
    const store = repository.meetings
    const id = await readyMeeting('Roof / gutter: plan?', NOW, ['Hola a todos.', 'We start Monday.'], 'Summary.')
    const [first, second] = await store.listSegments(id)
    await store.setSegmentTranslation(first!.id, { translation: 'Hello everyone.', translationLanguage: 'en', sourceLanguage: 'es' })
    await store.splitSpeaker(second!.id)
    const detail = (await store.getMeetingDetail(id))!
    expect(detail.segments[0]).toMatchObject({ translation: 'Hello everyone.', translationLanguage: 'en', sourceLanguage: 'es' })
    expect(detail.segments[1]!.translationLanguage).toBeUndefined()
    const markdown = meetingMarkdown(detail)
    expect(markdown).toContain('# Roof / gutter: plan?')
    expect(markdown).toContain('[00:00] Hola a todos.\n> *English from Spanish:* Hello everyone.')
    expect(markdown).toContain('[00:05] Speaker 1: We start Monday.')
    expect(markdown).not.toMatch(/\] (Me|Others):/)
    expect(markdownFileName(detail)).toBe('Roof gutter plan 2026-12-02.md')
    expect(markdownFileName({ title: '???', startedAt: NOW })).toBe('Meeting 2026-12-02.md')
  })
})

describe('correcting speakers', () => {
  async function separatedMeeting(): Promise<{ id: string; lines: number[]; s1: string; s2: string }> {
    const store = repository.meetings
    const id = await readyMeeting('Site visit', NOW, [])
    await store.replaceRoomTranscript(
      id,
      {
        voices: [
          { key: 'v1', label: 'Speaker 1', personId: null, nameSource: null },
          { key: 'v2', label: 'Dana', personId: null, nameSource: 'suggested' },
        ],
        segments: [
          { voice: 'v1', startMs: 0, endMs: 4000, text: 'Shall we start?' },
          { voice: 'v2', startMs: 5000, endMs: 9000, text: 'Yes, the roof first.' },
          { voice: 'v1', startMs: 10_000, endMs: 14_000, text: 'Ana will send the quote.' },
          { voice: 'v1', startMs: 15_000, endMs: 19_000, text: 'And I book the scaffolding.' },
        ],
        sent: [{ startMs: 0, endMs: 20_000 }],
      },
      isGapMarker,
    )
    const speakers = await store.listSpeakers(id)
    const lines = (await store.listSegments(id)).map((segment) => segment.id)
    return { id, lines, s1: speakers[0]!.id, s2: speakers[1]!.id }
  }

  it('renames, confirms, merges, splits and reassigns one line, as desktop does', async () => {
    const store = repository.meetings
    const { id, lines, s1, s2 } = await separatedMeeting()
    expect((await store.listSpeakers(id)).map((speaker) => [speaker.displayName, speaker.nameSource, speaker.channel])).toEqual([
      ['Speaker 1', null, 'me'],
      ['Dana', 'suggested', 'me'],
    ])

    // A suggestion becomes a person only when confirmed.
    expect(await store.listPeople()).toEqual([])
    const dana = await store.confirmSpeaker(s2)
    expect(dana).toMatchObject({ displayName: 'Dana', nameSource: 'user' })
    expect((await store.listPeople()).map((person) => person.name)).toEqual(['Dana'])

    const ana = await store.renameSpeaker(s1, '  Ana   Kovac ')
    expect(ana).toMatchObject({ displayName: 'Ana Kovac', label: 'Speaker 1', nameSource: 'user' })
    expect((await store.listMeetings({ search: 'Kovac' })).map((meeting) => meeting.id)).toEqual([id])
    expect((await store.renameSpeaker(s1, ' ')).displayName).toBe('Speaker 1')
    await store.renameSpeaker(s1, 'Ana Kovac')

    // "Split from here": the last two lines of Speaker 1 become a new voice.
    const split = await store.splitSpeaker(lines[2]!)
    // Confirming Dana numbered her voice "Speaker 2" underneath, so the new one is 3.
    expect(split.label).toBe('Speaker 3')
    const afterSplit = await store.listSegments(id)
    expect(afterSplit.map((segment) => segment.speakerId)).toEqual([s1, s2, split.id, split.id])

    // "Only this line": one line to someone else, by name; a new voice for them.
    const ben = await store.assignSegment(lines[3]!, { name: 'Ben' })
    expect(ben).toMatchObject({ displayName: 'Ben', nameSource: 'user' })
    expect((await store.getSegment(lines[3]!))?.speakerId).toBe(ben.id)
    // To an existing voice: the voice it left behind keeps its other line.
    await store.assignSegment(lines[2]!, { speakerId: s2 })
    // Speaker 3 has no lines left, so it is gone.
    expect((await store.listSpeakers(id)).map((speaker) => speaker.displayName)).toEqual(['Ana Kovac', 'Dana', 'Ben'])

    // "Same person as…": Ben's line goes to Ana; Ana keeps her name.
    const merged = await store.mergeSpeakers(ben.id, s1)
    expect(merged.displayName).toBe('Ana Kovac')
    expect((await store.listSpeakers(id)).map((speaker) => speaker.displayName)).toEqual(['Ana Kovac', 'Dana'])
    await expect(store.mergeSpeakers(s1, s1)).rejects.toThrow('cannot be merged into itself')
    await expect(store.splitSpeaker(999_999)).rejects.toThrow('no longer exists')
  })

  it('never merges or reassigns across the two sides of an imported call', async () => {
    const store = repository.meetings
    const meeting = await store.importMeeting(
      {
        source: 'file',
        importId: 'two-sides',
        title: 'Call',
        startedAt: NOW,
        summary: '',
        userNotes: '',
        speakers: [
          { key: 'me', label: 'Kim', channel: 'me' },
          { key: 'them', label: 'Lee', channel: 'others' },
        ],
        segments: [
          { speaker: 'me', speakerKey: 'me', startMs: 0, endMs: 1000, text: 'Hi Lee.' },
          { speaker: 'others', speakerKey: 'them', startMs: 1000, endMs: 2000, text: 'Hi Kim.' },
        ],
      },
      NOW,
    )
    const [kim, lee] = await store.listSpeakers(meeting!.id)
    const [mine, theirs] = await store.listSegments(meeting!.id)
    expect([kim!.channel, lee!.channel]).toEqual(['me', 'others'])
    await expect(store.mergeSpeakers(lee!.id, kim!.id)).rejects.toThrow('different sides of the call')
    await expect(store.assignSegment(theirs!.id, { speakerId: kim!.id })).rejects.toThrow('other side of the call')
    // By name, the line gets a voice on its own side.
    const named = await store.assignSegment(theirs!.id, { name: 'Kim' })
    expect(named.channel).toBe('others')
    expect((await store.getSegment(mine!.id))?.speakerId).toBe(kim!.id)
    expect((await store.listSegments(meeting!.id)).map((segment) => segment.speaker)).toEqual(['me', 'others'])
  })

  it('carries renamed speakers into the notes and action-item owners', async () => {
    const store = repository.meetings
    const { id, s1, s2 } = await separatedMeeting()
    const speakers = await store.listSpeakers(id)
    await store.updateMeeting(id, {
      summary: 'Speaker 1 opened. Dana asked about the roof. Speaker 12 was absent.',
      notesNames: Object.fromEntries(speakers.map((speaker) => [speaker.id, speaker.displayName])),
    })
    await store.replaceMeetingTodos(id, [{ text: 'send the quote', owner: 'Speaker 1' }])
    expect(await refreshNotesNames(store, id)).toBe(false)

    await store.renameSpeaker(s1, 'Ana')
    await store.renameSpeaker(s2, 'Dana Smith')
    expect(await refreshNotesNames(store, id)).toBe(true)
    const meeting = (await store.getMeeting(id))!
    expect(meeting.summary).toBe('Ana opened. Dana Smith asked about the roof. Speaker 12 was absent.')
    expect((await store.listTodos({ meetingId: id }))[0]?.owner).toBe('Ana')
    expect(meeting.notesNames).toEqual({ [s1]: 'Ana', [s2]: 'Dana Smith' })
    expect(notesMissSpeakers({ ...meeting, speakerStatus: 'done' }, await store.listSpeakers(id))).toBe(false)
    expect(notesMissSpeakers({ ...meeting, speakerStatus: 'done', notesNames: {} }, await store.listSpeakers(id))).toBe(true)
  })
})
