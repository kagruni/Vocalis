import { toFtsQuery } from '@undertone/core/db'
import type { ImportedMeetingRecord } from '@undertone/core/meetings'
import { replacedLines, splitRun, type Span } from '@undertone/core/speakers'
import type {
  ChatMessage,
  Folder,
  Meeting,
  MeetingDetail,
  MeetingPatch,
  MeetingQuery,
  MeetingSegment,
  MeetingSpeaker,
  MeetingStatus,
  MeetingImportSource,
  Person,
  Speaker,
  SpeakerNameSource,
  SpeakerStatus,
  Todo,
} from '@undertone/core/types'
import type { SqlDriver, SqlValue } from './driver'

type Row = Record<string, SqlValue>

const text = (value: SqlValue | undefined): string => (value === null || value === undefined ? '' : String(value))
const nullableText = (value: SqlValue | undefined): string | null => (value === null || value === undefined ? null : String(value))

function toMeeting(row: Row): Meeting {
  let participants: string[] = []
  try {
    const parsed: unknown = JSON.parse(text(row.participants))
    if (Array.isArray(parsed)) participants = parsed.filter((value): value is string => typeof value === 'string')
  } catch {
    // Leave the list empty rather than fail to load the meeting.
  }
  return {
    id: text(row.id),
    title: text(row.title),
    startedAt: Number(row.started_at),
    endedAt: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
    status: text(row.status) as MeetingStatus,
    folderId: nullableText(row.folder_id),
    calendarEventId: nullableText(row.calendar_event_id),
    participants,
    userNotes: text(row.user_notes),
    summary: text(row.summary),
    error: nullableText(row.error),
    pinned: Number(row.pinned) === 1,
    importSource: nullableText(row.import_source) as Meeting['importSource'],
    speakerStatus: nullableText(row.speaker_status) as SpeakerStatus | null,
    speakerMessage: nullableText(row.speaker_message),
    notesNames: parseNames(row.notes_names),
  }
}

function parseNames(value: SqlValue | undefined): Record<string, string> | null {
  if (value === null || value === undefined) return null
  try {
    const parsed: unknown = JSON.parse(String(value))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return null
  }
}

function toPerson(row: Row): Person {
  return { id: text(row.id), name: text(row.name), email: nullableText(row.email), createdAt: Number(row.created_at) }
}

function toChat(row: Row): ChatMessage {
  return { id: text(row.id), threadId: text(row.thread_id), role: text(row.role) as ChatMessage['role'], content: text(row.content), createdAt: Number(row.created_at) }
}

function toSegment(row: Row): MeetingSegment {
  return {
    id: Number(row.id),
    speaker: text(row.speaker) as Speaker,
    startMs: Number(row.start_ms),
    endMs: Number(row.end_ms),
    text: text(row.text),
    speakerId: nullableText(row.speaker_id),
    // Only lines that went through live translation carry these.
    ...(row.translation_language === null || row.translation_language === undefined
      ? {}
      : {
          translation: nullableText(row.translation),
          translationLanguage: text(row.translation_language),
          sourceLanguage: nullableText(row.source_language),
        }),
  }
}

function toTodo(row: Row): Todo {
  return {
    id: text(row.id),
    text: text(row.text),
    done: Number(row.done) === 1,
    meetingId: nullableText(row.meeting_id),
    meetingTitle: nullableText(row.meeting_title),
    owner: nullableText(row.owner),
    createdAt: Number(row.created_at),
    completedAt: row.completed_at === null || row.completed_at === undefined ? null : Number(row.completed_at),
  }
}

function toSpeaker(row: Row): MeetingSpeaker {
  const label = text(row.label)
  const person = nullableText(row.person_name)?.trim()
  return {
    id: text(row.id),
    meetingId: text(row.meeting_id),
    channel: text(row.channel) as Speaker,
    label,
    personId: nullableText(row.person_id),
    nameSource: nullableText(row.name_source) as MeetingSpeaker['nameSource'],
    createdAt: Number(row.created_at),
    displayName: person || label,
  }
}

const TODO_SELECT = 'SELECT t.*, m.title AS meeting_title FROM todos t LEFT JOIN meetings m ON m.id = t.meeting_id'

export type MeetingUpdate = MeetingPatch & {
  status?: MeetingStatus
  endedAt?: number | null
  error?: string | null
  speakerStatus?: SpeakerStatus | null
  speakerMessage?: string | null
  notesNames?: Record<string, string> | null
}

/** Separated voices to store: one per key, numbered "Speaker N", some already named. */
export interface SeparatedVoices {
  voices: { key: string; label: string; personId: string | null; nameSource: SpeakerNameSource | null }[]
  segments: { voice: string; startMs: number; endMs: number; text: string }[]
  /** The spans of meeting time whose audio was separated; only live lines inside them are replaced. */
  sent: Span[]
}

/** Words too common to help find the meetings a question is about. */
const STOP_WORDS = new Set(
  'the and for are but not you all any can had her was one our out has him his how its may new now old see two who did get let say she too use what when where which while with will would about after again also been before being could does each from have into just more most much only other over said same some such than that their them then there these they this those through very were your why'.split(
    ' ',
  ),
)

/**
 * Meetings, their transcripts and to-dos, in the shared schema (`@undertone/core/db`). The SQL
 * follows the desktop `Database` class, so a later sync finds the same rows on both.
 */
export class MeetingStore {
  constructor(
    private readonly db: SqlDriver,
    private readonly newId: () => string,
    private readonly now: () => number,
    /** False in the web preview, whose SQLite has no FTS5: search falls back to LIKE. */
    private readonly fullTextSearch: boolean = true,
  ) {}

  async createMeeting(input: { title: string; startedAt: number; calendarEventId?: string | null; participants?: string[] }): Promise<Meeting> {
    const id = this.newId()
    await this.db.run(
      `INSERT INTO meetings (id, title, started_at, status, calendar_event_id, participants) VALUES (?, ?, ?, 'recording', ?, ?)`,
      [id, input.title, input.startedAt, input.calendarEventId ?? null, JSON.stringify(input.participants ?? [])],
    )
    await this.indexMeeting(id)
    return this.requireMeeting(id)
  }

  async getMeeting(id: string): Promise<Meeting | null> {
    const row = await this.db.get<Row>('SELECT * FROM meetings WHERE id = ?', [id])
    return row ? toMeeting(row) : null
  }

  private async requireMeeting(id: string): Promise<Meeting> {
    const meeting = await this.getMeeting(id)
    if (!meeting) throw new Error('That meeting no longer exists')
    return meeting
  }

  async getMeetingDetail(id: string): Promise<MeetingDetail | null> {
    const meeting = await this.getMeeting(id)
    if (!meeting) return null
    const [segments, todos, speakers] = await Promise.all([this.listSegments(id), this.listTodos({ meetingId: id }), this.listSpeakers(id)])
    return { ...meeting, segments, todos, speakers }
  }

  /** Pinned first, then newest. `search` matches titles, notes and transcripts. */
  async listMeetings(query: MeetingQuery & { statuses?: MeetingStatus[]; pinned?: boolean } = {}): Promise<Meeting[]> {
    const conditions: string[] = []
    const params: SqlValue[] = []
    const search = query.search?.trim() ?? ''
    if (search && this.fullTextSearch) {
      const match = toFtsQuery(search)
      if (match) {
        conditions.push('m.id IN (SELECT meeting_id FROM meeting_search WHERE meeting_search MATCH ?)')
        params.push(match)
      }
    } else if (search) {
      conditions.push(`m.id IN (SELECT meeting_id FROM meeting_search WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')`)
      const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`
      params.push(like, like)
    }
    if (query.folderId) {
      conditions.push('m.folder_id = ?')
      params.push(query.folderId)
    }
    if (query.pinned) conditions.push('m.pinned = 1')
    if (query.statuses && query.statuses.length > 0) {
      conditions.push(`m.status IN (${query.statuses.map(() => '?').join(', ')})`)
      params.push(...query.statuses)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const rows = await this.db.all<Row>(`SELECT m.* FROM meetings m ${where} ORDER BY m.pinned DESC, m.started_at DESC`, params)
    return rows.map(toMeeting)
  }

  async updateMeeting(id: string, patch: MeetingUpdate): Promise<Meeting> {
    const columns: [string, SqlValue][] = []
    if (patch.title !== undefined) columns.push(['title', patch.title])
    if (patch.userNotes !== undefined) columns.push(['user_notes', patch.userNotes])
    if (patch.summary !== undefined) columns.push(['summary', patch.summary])
    if (patch.folderId !== undefined) columns.push(['folder_id', patch.folderId])
    if (patch.pinned !== undefined) columns.push(['pinned', patch.pinned ? 1 : 0])
    if (patch.participants !== undefined) columns.push(['participants', JSON.stringify(patch.participants)])
    if (patch.status !== undefined) columns.push(['status', patch.status])
    if (patch.endedAt !== undefined) columns.push(['ended_at', patch.endedAt])
    if (patch.error !== undefined) columns.push(['error', patch.error])
    if (patch.speakerStatus !== undefined) columns.push(['speaker_status', patch.speakerStatus])
    if (patch.speakerMessage !== undefined) columns.push(['speaker_message', patch.speakerMessage])
    if (patch.notesNames !== undefined) columns.push(['notes_names', patch.notesNames === null ? null : JSON.stringify(patch.notesNames)])
    if (columns.length > 0) {
      const assignments = columns.map(([column]) => `${column} = ?`).join(', ')
      await this.db.run(`UPDATE meetings SET ${assignments} WHERE id = ?`, [...columns.map(([, value]) => value), id])
      await this.indexMeeting(id)
    }
    return this.requireMeeting(id)
  }

  /** Deletes a meeting with everything that came from it: transcript, speakers, action items and questions. */
  async deleteMeeting(id: string): Promise<void> {
    await this.db.transaction(async () => {
      // The schema keeps a deleted meeting's to-dos (`ON DELETE SET NULL`); on the phone they go with it.
      await this.db.run('DELETE FROM todos WHERE meeting_id = ?', [id])
      await this.db.run('DELETE FROM meetings WHERE id = ?', [id])
      await this.db.run('DELETE FROM meeting_search WHERE meeting_id = ?', [id])
      await this.db.run('DELETE FROM chat_messages WHERE thread_id = ?', [`meeting:${id}`])
    })
  }

  /** Ids of the meetings that best match any significant word of `text`, best first (for Ask). */
  async rankMeetings(question: string, limit: number): Promise<string[]> {
    const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !STOP_WORDS.has(word)))]
    if (words.length === 0) return []
    if (this.fullTextSearch) {
      const match = words.map((word) => `"${word}"*`).join(' OR ')
      const rows = await this.db.all<Row>('SELECT meeting_id FROM meeting_search WHERE meeting_search MATCH ? ORDER BY rank LIMIT ?', [match, limit])
      return rows.map((row) => text(row.meeting_id))
    }
    // No full-text search (the web preview): count the words each meeting mentions.
    const likes = words.map((word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`)
    const score = likes.map(() => `(CASE WHEN title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END)`).join(' + ')
    const rows = await this.db.all<Row>(
      `SELECT meeting_id, ${score} AS hits FROM meeting_search WHERE hits > 0 ORDER BY hits DESC LIMIT ?`,
      [...likes.flatMap((like) => [like, like]), limit],
    )
    return rows.map((row) => text(row.meeting_id))
  }

  // Folders

  async listFolders(): Promise<Folder[]> {
    const rows = await this.db.all<Row>('SELECT * FROM folders ORDER BY name COLLATE NOCASE')
    return rows.map((row) => ({ id: text(row.id), name: text(row.name), createdAt: Number(row.created_at) }))
  }

  async saveFolder(input: { id?: string; name: string }): Promise<Folder> {
    const name = input.name.replace(/\s+/g, ' ').trim()
    if (!name) throw new Error('Give the folder a name')
    const id = input.id ?? this.newId()
    await this.db.run(
      `INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
      [id, name, this.now()],
    )
    const saved = (await this.listFolders()).find((folder) => folder.id === id)
    if (!saved) throw new Error('The folder could not be saved')
    return saved
  }

  /** Meetings in the folder are kept and simply become unfiled. */
  async deleteFolder(id: string): Promise<void> {
    await this.db.transaction(async () => {
      // Also done by the foreign key; said here so it holds whatever the connection's settings.
      await this.db.run('UPDATE meetings SET folder_id = NULL WHERE folder_id = ?', [id])
      await this.db.run('DELETE FROM folders WHERE id = ?', [id])
    })
  }

  // Ask (chat threads: `meeting:<id>`, or `all` across every meeting)

  async listChat(threadId: string): Promise<ChatMessage[]> {
    const rows = await this.db.all<Row>('SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at, rowid', [threadId])
    return rows.map(toChat)
  }

  async addChat(input: { threadId: string; role: ChatMessage['role']; content: string }): Promise<ChatMessage> {
    const message: ChatMessage = { id: this.newId(), threadId: input.threadId, role: input.role, content: input.content, createdAt: this.now() }
    await this.db.run('INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)', [
      message.id,
      message.threadId,
      message.role,
      message.content,
      message.createdAt,
    ])
    return message
  }

  async clearChat(threadId: string): Promise<void> {
    await this.db.run('DELETE FROM chat_messages WHERE thread_id = ?', [threadId])
  }

  // Transcript

  async addSegment(meetingId: string, segment: Omit<MeetingSegment, 'id'>): Promise<MeetingSegment> {
    // RETURNING, so a second insert running meanwhile cannot hand back the wrong id.
    const row = await this.db.get<Row>(
      'INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      [meetingId, segment.speaker, segment.startMs, segment.endMs, segment.text, segment.speakerId ?? null],
    )
    return { id: Number(row?.id), ...segment, speakerId: segment.speakerId ?? null }
  }

  async listSegments(meetingId: string): Promise<MeetingSegment[]> {
    const rows = await this.db.all<Row>('SELECT * FROM meeting_segments WHERE meeting_id = ? ORDER BY start_ms, id', [meetingId])
    return rows.map(toSegment)
  }

  async getSegment(segmentId: number): Promise<(MeetingSegment & { meetingId: string }) | null> {
    const row = await this.db.get<Row>('SELECT * FROM meeting_segments WHERE id = ?', [segmentId])
    return row ? { ...toSegment(row), meetingId: text(row.meeting_id) } : null
  }

  /** Stores how a line's live translation turned out. Returns false if the line is gone. */
  async setSegmentTranslation(
    segmentId: number,
    translation: { translation: string | null; translationLanguage: string; sourceLanguage: string | null },
  ): Promise<boolean> {
    const result = await this.db.run('UPDATE meeting_segments SET translation = ?, translation_language = ?, source_language = ? WHERE id = ?', [
      translation.translation,
      translation.translationLanguage,
      translation.sourceLanguage,
      segmentId,
    ])
    return result.changes > 0
  }

  /** Drops the transcript before it is made again from the recording. */
  async clearSegments(meetingId: string): Promise<void> {
    await this.db.run('DELETE FROM meeting_segments WHERE meeting_id = ?', [meetingId])
  }

  async listSpeakers(meetingId: string): Promise<MeetingSpeaker[]> {
    const rows = await this.db.all<Row>(
      `SELECT s.*, p.name AS person_name FROM meeting_speakers s LEFT JOIN people p ON p.id = s.person_id
       WHERE s.meeting_id = ? ORDER BY s.created_at, s.rowid`,
      [meetingId],
    )
    return rows.map(toSpeaker)
  }

  async getSpeaker(speakerId: string): Promise<MeetingSpeaker | null> {
    const row = await this.db.get<Row>('SELECT meeting_id FROM meeting_speakers WHERE id = ?', [speakerId])
    return row ? ((await this.listSpeakers(text(row.meeting_id))).find((speaker) => speaker.id === speakerId) ?? null) : null
  }

  private async requireSpeaker(speakerId: string): Promise<MeetingSpeaker> {
    const speaker = await this.getSpeaker(speakerId)
    if (!speaker) throw new Error('That speaker no longer exists')
    return speaker
  }

  private async insertSpeaker(
    meetingId: string,
    input: { channel: Speaker; label: string; personId?: string | null; nameSource?: SpeakerNameSource | null; createdAt?: number },
  ): Promise<string> {
    const id = this.newId()
    await this.db.run('INSERT INTO meeting_speakers (id, meeting_id, channel, label, person_id, name_source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id,
      meetingId,
      input.channel,
      input.label,
      input.personId ?? null,
      input.nameSource ?? null,
      input.createdAt ?? this.now(),
    ])
    return id
  }

  /** "Speaker N" after the highest number in a meeting. */
  private async nextSpeakerLabel(meetingId: string): Promise<string> {
    const numbers = (await this.listSpeakers(meetingId)).map((speaker) => Number(/^Speaker (\d+)$/.exec(speaker.label)?.[1] ?? 0))
    return `Speaker ${Math.max(0, ...numbers) + 1}`
  }

  /** Gives a voice whose label is a pending suggestion a numbered label instead. */
  private async clearSuggestedLabel(speaker: MeetingSpeaker): Promise<void> {
    if (speaker.nameSource !== 'suggested' || speaker.personId) return
    await this.db.run('UPDATE meeting_speakers SET label = ?, name_source = NULL WHERE id = ?', [await this.nextSpeakerLabel(speaker.meetingId), speaker.id])
  }

  /** Removes a voice that no longer has any lines. */
  private async dropIfEmpty(speakerId: string): Promise<void> {
    await this.db.run('DELETE FROM meeting_speakers WHERE id = ? AND NOT EXISTS (SELECT 1 FROM meeting_segments WHERE speaker_id = ?)', [speakerId, speakerId])
  }

  private async requirePerson(personId: string): Promise<Person> {
    const row = await this.db.get<Row>('SELECT * FROM people WHERE id = ?', [personId])
    if (!row) throw new Error('That person no longer exists')
    return toPerson(row)
  }

  async listPeople(): Promise<Person[]> {
    const rows = await this.db.all<Row>('SELECT * FROM people ORDER BY name COLLATE NOCASE')
    return rows.map(toPerson)
  }

  /**
   * Names a speaker as the user typed it: links them to the person of that name (made if new).
   * An empty name unlinks them, so they show their numbered label again.
   */
  renameSpeaker(speakerId: string, name: string): Promise<MeetingSpeaker> {
    const trimmed = name.replace(/\s+/g, ' ').trim()
    return this.nameSpeaker(speakerId, trimmed ? { name: trimmed } : null)
  }

  /**
   * Says who a voice is, for every line it said: an existing person, a new name (made into a
   * person), or `null` to go back to its label. `source` records where the name came from.
   */
  async nameSpeaker(speakerId: string, who: { personId: string } | { name: string } | null, source: SpeakerNameSource = 'user'): Promise<MeetingSpeaker> {
    const speaker = await this.requireSpeaker(speakerId)
    await this.db.transaction(async () => {
      // A pending suggestion lives in the label; any other answer replaces it with a number.
      await this.clearSuggestedLabel(speaker)
      const person = who === null ? null : 'personId' in who ? await this.requirePerson(who.personId) : await this.savePerson({ name: who.name })
      await this.db.run('UPDATE meeting_speakers SET person_id = ?, name_source = ? WHERE id = ?', [person?.id ?? null, person ? source : null, speakerId])
    })
    await this.indexMeeting(speaker.meetingId)
    return this.requireSpeaker(speakerId)
  }

  /** Accepts a suggested name as right: links the person of that name, so guesses never fill People on their own. */
  async confirmSpeaker(speakerId: string): Promise<MeetingSpeaker> {
    const speaker = await this.requireSpeaker(speakerId)
    if (speaker.nameSource === 'suggested' && !speaker.personId) return this.nameSpeaker(speakerId, { name: speaker.label }, 'user')
    await this.db.run("UPDATE meeting_speakers SET name_source = 'user' WHERE id = ? AND person_id IS NOT NULL", [speakerId])
    return this.requireSpeaker(speakerId)
  }

  /**
   * "Only this line": gives one line to someone else. The line moves to the voice in this meeting
   * already linked to that person (or to the given voice), or to a new voice for them. A voice
   * left with no lines is removed.
   */
  async assignSegment(segmentId: number, who: { speakerId: string } | { personId: string } | { name: string }): Promise<MeetingSpeaker> {
    const segment = await this.getSegment(segmentId)
    if (!segment) throw new Error('That line no longer exists')
    const { meetingId } = segment
    let targetId = ''
    await this.db.transaction(async () => {
      if ('speakerId' in who) {
        const target = await this.requireSpeaker(who.speakerId)
        if (target.meetingId !== meetingId) throw new Error('That voice is in another meeting')
        // "Me" and "Them" in an import are different sides of the call; a line stays on its own.
        if (target.channel !== segment.speaker) throw new Error('That voice is on the other side of the call')
        targetId = target.id
      } else {
        const person = 'personId' in who ? await this.requirePerson(who.personId) : await this.savePerson({ name: who.name })
        const existing = (await this.listSpeakers(meetingId)).find((speaker) => speaker.personId === person.id && speaker.channel === segment.speaker)
        targetId = existing?.id ?? (await this.insertSpeaker(meetingId, { channel: segment.speaker, label: person.name, personId: person.id, nameSource: 'user' }))
      }
      await this.db.run('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?', [targetId, segmentId])
      if (segment.speakerId && segment.speakerId !== targetId) await this.dropIfEmpty(segment.speakerId)
    })
    await this.indexMeeting(meetingId)
    return this.requireSpeaker(targetId)
  }

  /** "Same person as…": every line of one voice goes to another, and the first voice is removed. */
  async mergeSpeakers(fromId: string, intoId: string): Promise<MeetingSpeaker> {
    if (fromId === intoId) throw new Error('A voice cannot be merged into itself')
    const from = await this.requireSpeaker(fromId)
    const into = await this.requireSpeaker(intoId)
    if (from.meetingId !== into.meetingId) throw new Error('Those voices are in different meetings')
    if (from.channel !== into.channel) throw new Error('Those voices are on different sides of the call')
    await this.db.transaction(async () => {
      // A name only the merged-away voice had is kept (a pending suggestion too, as the label).
      if (!into.personId && from.personId) {
        await this.clearSuggestedLabel(into)
        await this.db.run('UPDATE meeting_speakers SET person_id = ?, name_source = ? WHERE id = ?', [from.personId, from.nameSource, intoId])
      } else if (!into.personId && into.nameSource !== 'suggested' && from.nameSource === 'suggested' && !from.personId) {
        await this.db.run("UPDATE meeting_speakers SET label = ?, name_source = 'suggested' WHERE id = ?", [from.label, intoId])
      }
      await this.db.run('UPDATE meeting_segments SET speaker_id = ? WHERE speaker_id = ?', [intoId, fromId])
      await this.db.run('DELETE FROM meeting_speakers WHERE id = ?', [fromId])
    })
    await this.indexMeeting(into.meetingId)
    return this.requireSpeaker(intoId)
  }

  /** "Split from here": this line and the rest of its run (see `splitRun`) move to a new voice. */
  async splitSpeaker(segmentId: number): Promise<MeetingSpeaker> {
    const segment = await this.getSegment(segmentId)
    if (!segment) throw new Error('That line no longer exists')
    const { meetingId } = segment
    const ids = splitRun(await this.listSegments(meetingId), segmentId)
    let createdId = ''
    await this.db.transaction(async () => {
      createdId = await this.insertSpeaker(meetingId, { channel: segment.speaker, label: await this.nextSpeakerLabel(meetingId) })
      for (const id of ids) await this.db.run('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?', [createdId, id])
      if (segment.speakerId) await this.dropIfEmpty(segment.speakerId)
    })
    await this.indexMeeting(meetingId)
    return this.requireSpeaker(createdId)
  }

  /**
   * Swaps a one-microphone meeting's live lines for the separated ones. Only live lines inside
   * `sent` that a separated line overlaps are replaced; pause markers, lines from audio that was
   * not sent, and speech the model left out stay. Old voices left without lines are removed; a
   * kept line keeps its voice only when that voice has a person, and moves to the new voice of
   * the same person when there is one. Returns the new lines in time order.
   */
  async replaceRoomTranscript(meetingId: string, input: SeparatedVoices, isGap: (text: string) => boolean): Promise<MeetingSegment[]> {
    const channel: Speaker = 'me'
    const inserted: number[] = []
    await this.db.transaction(async () => {
      const old = (await this.listSegments(meetingId)).filter((segment) => segment.speaker === channel && !isGap(segment.text))
      const replaced = replacedLines(old, input.sent, input.segments)
      for (const segment of replaced) await this.db.run('DELETE FROM meeting_segments WHERE id = ?', [segment.id])
      const replacedIds = new Set(replaced.map((segment) => segment.id))
      const kept = old.filter((segment) => !replacedIds.has(segment.id))

      const oldSpeakers = new Map((await this.listSpeakers(meetingId)).filter((speaker) => speaker.channel === channel).map((speaker) => [speaker.id, speaker]))
      const ids = new Map<string, string>()
      const now = this.now()
      for (const [index, voice] of input.voices.entries()) {
        // A suggestion without a person is kept as the label, marked as suggested until confirmed.
        const nameSource = voice.personId || voice.nameSource === 'suggested' ? voice.nameSource : null
        // Created in order, so the speakers list follows the numbering.
        ids.set(voice.key, await this.insertSpeaker(meetingId, { channel, label: voice.label, personId: voice.personId, nameSource, createdAt: now + index }))
      }
      const byPerson = new Map(input.voices.filter((voice) => voice.personId).map((voice) => [voice.personId as string, ids.get(voice.key) as string]))
      for (const segment of kept) {
        const speaker = segment.speakerId ? oldSpeakers.get(segment.speakerId) : undefined
        if (!speaker) continue
        const target = speaker.personId ? (byPerson.get(speaker.personId) ?? speaker.id) : null
        if (target !== speaker.id) await this.db.run('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?', [target, segment.id])
      }
      for (const id of oldSpeakers.keys()) await this.dropIfEmpty(id)
      for (const segment of input.segments) {
        const row = await this.db.get<Row>(
          'INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
          [meetingId, channel, segment.startMs, segment.endMs, segment.text, ids.get(segment.voice) ?? null],
        )
        inserted.push(Number(row?.id))
      }
    })
    await this.indexMeeting(meetingId)
    const added = new Set(inserted)
    return (await this.listSegments(meetingId)).filter((segment) => added.has(segment.id))
  }

  /** Finds or adds someone from a calendar invite, as desktop does. */
  async savePerson(input: { name: string; email?: string | null }): Promise<Person> {
    const name = input.name.replace(/\s+/g, ' ').trim()
    const email = input.email?.trim().toLowerCase() || null
    if (!name && !email) throw new Error('A person needs a name or an email address')
    let row: Row | null
    if (email) {
      row = await this.db.get<Row>('SELECT * FROM people WHERE email = ?', [email])
      if (row && name && text(row.name) === text(row.email)) {
        await this.db.run('UPDATE people SET name = ? WHERE id = ?', [name, text(row.id)])
        row = { ...row, name }
      }
    } else {
      row = await this.db.get<Row>('SELECT * FROM people WHERE name = ? COLLATE NOCASE ORDER BY email IS NOT NULL, created_at LIMIT 1', [name])
    }
    if (!row) {
      const id = this.newId()
      await this.db.run('INSERT INTO people (id, name, email, created_at) VALUES (?, ?, ?, ?)', [id, name || (email as string), email, this.now()])
      row = await this.db.get<Row>('SELECT * FROM people WHERE id = ?', [id])
    }
    return toPerson(row ?? {})
  }

  // Imports

  /** The meeting already stored from this export, if any. */
  async findImported(source: MeetingImportSource, importId: string): Promise<Meeting | null> {
    const row = await this.db.get<Row>('SELECT * FROM meetings WHERE import_source = ? AND import_id = ?', [source, importId])
    return row ? toMeeting(row) : null
  }

  /**
   * Stores one imported meeting with its speakers and transcript, as a single transaction.
   * Returns null when a meeting with the same source and import id is already here.
   */
  async importMeeting(record: ImportedMeetingRecord, fallbackStartedAt: number): Promise<Meeting | null> {
    if (await this.findImported(record.source, record.importId)) return null
    const startedAt = record.startedAt ?? fallbackStartedAt
    const lastEnd = record.segments.reduce((end, segment) => Math.max(end, segment.endMs), 0)
    const id = this.newId()
    await this.db.transaction(async () => {
      await this.db.run(
        `INSERT INTO meetings (id, title, started_at, ended_at, status, user_notes, summary, import_source, import_id)
         VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?)`,
        [id, record.title.trim() || 'Imported meeting', startedAt, lastEnd > 0 ? startedAt + lastEnd : null, record.userNotes, record.summary, record.source, record.importId],
      )
      const speakerIds = new Map<string, string>()
      for (const speaker of record.speakers) {
        speakerIds.set(speaker.key, await this.insertSpeaker(id, { channel: speaker.channel, label: speaker.label, nameSource: 'import' }))
      }
      for (const segment of record.segments) {
        const speakerId = segment.speakerKey ? (speakerIds.get(segment.speakerKey) ?? null) : null
        await this.db.run('INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)', [
          id,
          segment.speaker,
          segment.startMs,
          segment.endMs,
          segment.text,
          speakerId,
        ])
      }
    })
    await this.indexMeeting(id)
    return this.requireMeeting(id)
  }

  /** Refreshes the search index for one meeting from its title, notes and transcript. */
  async indexMeeting(id: string): Promise<void> {
    const meeting = await this.getMeeting(id)
    await this.db.run('DELETE FROM meeting_search WHERE meeting_id = ?', [id])
    if (!meeting) return
    const [segments, speakers] = await Promise.all([this.listSegments(id), this.listSpeakers(id)])
    const body = [
      meeting.summary,
      meeting.userNotes,
      meeting.participants.join(' '),
      speakers.map((speaker) => speaker.displayName).join(' '),
      ...segments.map((segment) => segment.text),
    ].join('\n')
    await this.db.run('INSERT INTO meeting_search (meeting_id, title, body) VALUES (?, ?, ?)', [id, meeting.title, body])
  }

  // To-dos

  async listTodos(filter: { meetingId?: string } = {}): Promise<Todo[]> {
    const rows = filter.meetingId
      ? await this.db.all<Row>(`${TODO_SELECT} WHERE t.meeting_id = ? ORDER BY t.done, t.created_at DESC, t.rowid`, [filter.meetingId])
      : await this.db.all<Row>(`${TODO_SELECT} ORDER BY t.done, t.created_at DESC, t.rowid`)
    return rows.map(toTodo)
  }

  async saveTodo(input: { id?: string; text: string; done?: boolean; meetingId?: string | null; owner?: string | null }): Promise<Todo> {
    const body = input.text.trim()
    if (!body) throw new Error('Write what needs doing')
    const now = this.now()
    let id = input.id
    if (id) {
      const existing = await this.db.get<Row>('SELECT * FROM todos WHERE id = ?', [id])
      if (!existing) throw new Error('That to-do no longer exists')
      const wasDone = Number(existing.done) === 1
      const done = input.done ?? wasDone
      const completedAt = !done ? null : wasDone ? Number(existing.completed_at) : now
      const owner = input.owner === undefined ? nullableText(existing.owner) : input.owner
      await this.db.run('UPDATE todos SET text = ?, done = ?, completed_at = ?, owner = ? WHERE id = ?', [body, done ? 1 : 0, completedAt, owner, id])
    } else {
      id = this.newId()
      await this.db.run(
        'INSERT INTO todos (id, text, done, meeting_id, owner, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, body, input.done ? 1 : 0, input.meetingId ?? null, input.owner ?? null, now, input.done ? now : null],
      )
    }
    const row = await this.db.get<Row>(`${TODO_SELECT} WHERE t.id = ?`, [id])
    if (!row) throw new Error('The to-do could not be saved')
    return toTodo(row)
  }

  async deleteTodo(id: string): Promise<void> {
    await this.db.run('DELETE FROM todos WHERE id = ?', [id])
  }

  /** Swaps a meeting's generated action items for a new set, leaving alone any already ticked off. */
  async replaceMeetingTodos(meetingId: string, items: { text: string; owner: string | null }[]): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.run('DELETE FROM todos WHERE meeting_id = ? AND done = 0', [meetingId])
      for (const item of items) {
        if (!item.text.trim()) continue
        await this.db.run(
          'INSERT INTO todos (id, text, done, meeting_id, owner, created_at, completed_at) VALUES (?, ?, 0, ?, ?, ?, NULL)',
          [this.newId(), item.text.trim(), meetingId, item.owner, this.now()],
        )
      }
    })
  }
}
