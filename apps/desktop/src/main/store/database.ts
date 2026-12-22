import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ChatMessage,
  DictationMode,
  DictionaryEntry,
  Folder,
  HistoryEntry,
  HistoryQuery,
  HistoryStatus,
  Meeting,
  MeetingDetail,
  MeetingImportSource,
  MeetingPatch,
  MeetingQuery,
  MeetingSegment,
  MeetingSpeaker,
  MeetingStatus,
  Note,
  Person,
  Snippet,
  Speaker,
  SpeakerNameSource,
  SpeakerStatus,
  Stats,
  StyleId,
  TranscriptionPath,
  Todo,
  VoiceClip,
  WritingSample,
} from '@undertone/core/types'
import { MIGRATIONS, toFtsQuery } from '@undertone/core/db'
import { countWords } from '@undertone/core/text'
import { speakerDisplayName, type ImportedMeetingRecord } from '@undertone/core/meetings'
import { replacedLines, splitRun, type SpeakerObservation, type Span } from '@undertone/core/speakers'

type Row = Record<string, unknown>

const DAY_MS = 24 * 60 * 60 * 1000

function localDayKey(time: number): string {
  const date = new Date(time)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function startOfLocalDay(time: number): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** Everything the app remembers locally: history, dictionary, snippets and notes. */
export class Database {
  private readonly db: DatabaseSync
  private inTransaction = false

  /** Pass `:memory:` for a throwaway database. */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.migrate()
  }

  close(): void {
    this.db.close()
  }

  /** The connection itself, for stores that keep their own tables (copied links). */
  get connection(): DatabaseSync {
    return this.db
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    for (let version = row.user_version; version < MIGRATIONS.length; version++) {
      this.db.exec('BEGIN')
      try {
        this.db.exec(MIGRATIONS[version] ?? '')
        this.db.exec(`PRAGMA user_version = ${version + 1}`)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }

  // History

  addHistory(entry: Omit<HistoryEntry, 'id'>): HistoryEntry {
    const saved: HistoryEntry = { id: randomUUID(), ...entry }
    this.db
      .prepare(
        `INSERT INTO history (id, created_at, mode, raw_text, text, app, bundle_id, duration_ms, word_count, language, status, warning, detected_style, transcribed_by, audio_path)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        saved.id,
        saved.createdAt,
        saved.mode,
        saved.rawText,
        saved.text,
        saved.app,
        saved.bundleId,
        saved.durationMs,
        saved.wordCount,
        saved.language,
        saved.status,
        saved.warning,
        saved.detectedStyle ?? null,
        saved.transcribedBy ?? null,
        saved.audioPath ?? null,
      )
    return saved
  }

  // Writing samples

  /** Every sample, oldest first. */
  listSamples(): WritingSample[] {
    return (this.db.prepare('SELECT * FROM writing_samples ORDER BY created_at, rowid').all() as Row[]).map(toSample)
  }

  addSample(sample: { scope: string; text: string }, now: number = Date.now()): WritingSample {
    const saved: WritingSample = {
      id: randomUUID(),
      scope: sample.scope,
      text: sample.text.trim(),
      wordCount: countWords(sample.text),
      createdAt: now,
    }
    this.db
      .prepare('INSERT INTO writing_samples (id, scope, text, word_count, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(saved.id, saved.scope, saved.text, saved.wordCount, saved.createdAt)
    return saved
  }

  deleteSample(id: string): void {
    this.db.prepare('DELETE FROM writing_samples WHERE id = ?').run(id)
  }

  /** Drops the examples kept for a polish prompt that no longer exists. */
  deleteSamplesForScope(scope: string): void {
    this.db.prepare('DELETE FROM writing_samples WHERE scope = ?').run(scope)
  }

  listHistory(query: HistoryQuery = {}): HistoryEntry[] {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500)
    const offset = Math.max(query.offset ?? 0, 0)
    const search = query.search?.trim()
    const rows = search
      ? this.db
          .prepare(
            `SELECT * FROM history
             WHERE text LIKE ? ESCAPE '\\' OR raw_text LIKE ? ESCAPE '\\' OR app LIKE ? ESCAPE '\\'
             ORDER BY created_at DESC LIMIT ? OFFSET ?`,
          )
          .all(...Array<string>(3).fill(`%${search.replace(/[\\%_]/g, '\\$&')}%`), limit, offset)
      : this.db.prepare('SELECT * FROM history ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset)
    return (rows as Row[]).map(toHistoryEntry)
  }

  latestHistory(): HistoryEntry | null {
    return this.listHistory({ limit: 1 })[0] ?? null
  }

  deleteHistory(id: string): void {
    this.db.prepare('DELETE FROM history WHERE id = ?').run(id)
  }

  clearHistory(): void {
    this.db.exec('DELETE FROM history')
  }

  /** Drops entries older than `retentionDays`. Returns how many were removed. */
  pruneHistory(retentionDays: number | null, now: number = Date.now()): number {
    if (retentionDays === null) return 0
    const result = this.db.prepare('DELETE FROM history WHERE created_at < ?').run(now - retentionDays * DAY_MS)
    return Number(result.changes)
  }

  /** Counts only what was transcribed: a recording still waiting for a retry has no words yet. */
  stats(now: number = Date.now()): Stats {
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS dictations,
                COALESCE(SUM(word_count), 0) AS words,
                COALESCE(SUM(duration_ms), 0) AS duration,
                COALESCE(SUM(CASE WHEN mode = 'dictation' THEN word_count END), 0) AS spoken_words,
                COALESCE(SUM(CASE WHEN mode = 'dictation' THEN duration_ms END), 0) AS spoken_duration
         FROM history WHERE status != 'failed'`,
      )
      .get() as Row
    const today = this.db
      .prepare("SELECT COALESCE(SUM(word_count), 0) AS words FROM history WHERE created_at >= ? AND status != 'failed'")
      .get(startOfLocalDay(now)) as Row
    const topApps = this.db
      .prepare(
        `SELECT app, SUM(word_count) AS words FROM history
         WHERE app IS NOT NULL AND app != '' AND status != 'failed'
         GROUP BY app ORDER BY words DESC LIMIT 5`,
      )
      .all() as Row[]

    const spokenMinutes = Number(totals.spoken_duration) / 60_000
    return {
      totalWords: Number(totals.words),
      totalDictations: Number(totals.dictations),
      totalDurationMs: Number(totals.duration),
      averageWpm: spokenMinutes > 0 ? Math.round(Number(totals.spoken_words) / spokenMinutes) : 0,
      wordsToday: Number(today.words),
      streakDays: this.streak(now),
      topApps: topApps.map((row) => ({ app: String(row.app), words: Number(row.words) })),
    }
  }

  private streak(now: number): number {
    const rows = this.db
      .prepare("SELECT created_at FROM history WHERE created_at >= ? AND status != 'failed' ORDER BY created_at DESC")
      .all(now - 400 * DAY_MS) as Row[]
    const days = new Set(rows.map((row) => localDayKey(Number(row.created_at))))
    // A streak survives until the end of the following day, so start from yesterday if today is empty.
    const cursor = new Date(startOfLocalDay(now))
    if (!days.has(localDayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1)
    let streak = 0
    while (days.has(localDayKey(cursor.getTime()))) {
      streak++
      cursor.setDate(cursor.getDate() - 1)
    }
    return streak
  }

  // Dictionary

  listDictionary(): DictionaryEntry[] {
    const rows = this.db.prepare('SELECT * FROM dictionary ORDER BY phrase COLLATE NOCASE').all() as Row[]
    return rows.map((row) => ({
      id: String(row.id),
      phrase: String(row.phrase),
      replaceWith: row.replace_with === null ? null : String(row.replace_with),
      createdAt: Number(row.created_at),
    }))
  }

  saveDictionaryEntry(input: { id?: string; phrase: string; replaceWith: string | null }): DictionaryEntry {
    const phrase = input.phrase.trim()
    if (!phrase) throw new Error('Enter a word or phrase')
    const replaceWith = input.replaceWith?.trim() || null
    const clash = this.db.prepare('SELECT id FROM dictionary WHERE phrase = ? COLLATE NOCASE').get(phrase) as Row | undefined
    if (clash && clash.id !== input.id) throw new Error(`"${phrase}" is already in your dictionary`)

    if (input.id) {
      this.db.prepare('UPDATE dictionary SET phrase = ?, replace_with = ? WHERE id = ?').run(phrase, replaceWith, input.id)
    } else {
      this.db
        .prepare('INSERT INTO dictionary (id, phrase, replace_with, created_at) VALUES (?, ?, ?, ?)')
        .run(randomUUID(), phrase, replaceWith, Date.now())
    }
    const saved = this.listDictionary().find((entry) => entry.phrase.toLowerCase() === phrase.toLowerCase())
    if (!saved) throw new Error('The dictionary entry could not be saved')
    return saved
  }

  deleteDictionaryEntry(id: string): void {
    this.db.prepare('DELETE FROM dictionary WHERE id = ?').run(id)
  }

  // Snippets

  listSnippets(): Snippet[] {
    const rows = this.db.prepare('SELECT * FROM snippets ORDER BY trigger COLLATE NOCASE').all() as Row[]
    return rows.map((row) => ({
      id: String(row.id),
      trigger: String(row.trigger),
      expansion: String(row.expansion),
      createdAt: Number(row.created_at),
    }))
  }

  saveSnippet(input: { id?: string; trigger: string; expansion: string }): Snippet {
    const trigger = input.trigger.trim()
    if (!trigger) throw new Error('Enter the phrase you will say')
    if (!input.expansion.trim()) throw new Error('Enter the text to insert')
    const clash = this.db.prepare('SELECT id FROM snippets WHERE trigger = ? COLLATE NOCASE').get(trigger) as Row | undefined
    if (clash && clash.id !== input.id) throw new Error(`You already have a snippet for "${trigger}"`)

    if (input.id) {
      this.db.prepare('UPDATE snippets SET trigger = ?, expansion = ? WHERE id = ?').run(trigger, input.expansion, input.id)
    } else {
      this.db
        .prepare('INSERT INTO snippets (id, trigger, expansion, created_at) VALUES (?, ?, ?, ?)')
        .run(randomUUID(), trigger, input.expansion, Date.now())
    }
    const saved = this.listSnippets().find((snippet) => snippet.trigger.toLowerCase() === trigger.toLowerCase())
    if (!saved) throw new Error('The snippet could not be saved')
    return saved
  }

  deleteSnippet(id: string): void {
    this.db.prepare('DELETE FROM snippets WHERE id = ?').run(id)
  }

  // Notes

  listNotes(): Note[] {
    const rows = this.db.prepare('SELECT * FROM notes ORDER BY updated_at DESC').all() as Row[]
    return rows.map(toNote)
  }

  saveNote(input: { id?: string; title: string; content: string }): Note {
    const now = Date.now()
    const id = input.id ?? randomUUID()
    this.db
      .prepare(
        `INSERT INTO notes (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET title = excluded.title, content = excluded.content, updated_at = excluded.updated_at`,
      )
      .run(id, input.title, input.content, now, now)
    return toNote(this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as Row)
  }

  deleteNote(id: string): void {
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(id)
  }

  // Meetings

  createMeeting(input: {
    title: string
    startedAt: number
    calendarEventId?: string | null
    participants?: string[]
    status?: MeetingStatus
  }): Meeting {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO meetings (id, title, started_at, status, calendar_event_id, participants)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.startedAt,
        input.status ?? 'recording',
        input.calendarEventId ?? null,
        JSON.stringify(input.participants ?? []),
      )
    this.indexMeeting(id)
    return this.requireMeeting(id)
  }

  getMeeting(id: string): Meeting | null {
    const row = this.db.prepare('SELECT * FROM meetings WHERE id = ?').get(id) as Row | undefined
    return row ? toMeeting(row) : null
  }

  private requireMeeting(id: string): Meeting {
    const meeting = this.getMeeting(id)
    if (!meeting) throw new Error('That meeting no longer exists')
    return meeting
  }

  getMeetingDetail(id: string): MeetingDetail | null {
    const meeting = this.getMeeting(id)
    if (!meeting) return null
    return {
      ...meeting,
      segments: this.listSegments(id),
      todos: this.listTodos({ meetingId: id }),
      speakers: this.listSpeakers(id),
    }
  }

  /** Pinned first, then newest. `search` matches titles, notes and transcripts by word prefix. */
  listMeetings(query: MeetingQuery = {}): Meeting[] {
    const match = toFtsQuery(query.search ?? '')
    const conditions: string[] = []
    const params: (string | number)[] = []
    if (match) {
      conditions.push('m.id IN (SELECT meeting_id FROM meeting_search WHERE meeting_search MATCH ?)')
      params.push(match)
    }
    if (query.folderId) {
      conditions.push('m.folder_id = ?')
      params.push(query.folderId)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT m.* FROM meetings m ${where} ORDER BY m.pinned DESC, m.started_at DESC`)
      .all(...params) as Row[]
    return rows.map(toMeeting)
  }

  updateMeeting(
    id: string,
    patch: MeetingPatch & {
      status?: MeetingStatus
      endedAt?: number | null
      error?: string | null
      speakerStatus?: SpeakerStatus | null
      speakerMessage?: string | null
      notesNames?: Record<string, string> | null
    },
  ): Meeting {
    const columns: [string, string | number | null][] = []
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
      this.db.prepare(`UPDATE meetings SET ${assignments} WHERE id = ?`).run(...columns.map(([, value]) => value), id)
      this.indexMeeting(id)
    }
    return this.requireMeeting(id)
  }

  deleteMeeting(id: string): void {
    this.db.prepare('DELETE FROM meetings WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM meeting_search WHERE meeting_id = ?').run(id)
    this.db.prepare('DELETE FROM chat_messages WHERE thread_id = ?').run(`meeting:${id}`)
  }

  /** Ids of the meetings that best match any significant word of `text`, best first. */
  rankMeetings(text: string, limit: number): string[] {
    const words = new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !STOP_WORDS.has(word)))
    if (words.size === 0) return []
    const match = [...words].map((word) => `"${word}"*`).join(' OR ')
    const rows = this.db
      .prepare('SELECT meeting_id FROM meeting_search WHERE meeting_search MATCH ? ORDER BY rank LIMIT ?')
      .all(match, limit) as Row[]
    return rows.map((row) => String(row.meeting_id))
  }

  addSegment(meetingId: string, segment: Omit<MeetingSegment, 'id'>): MeetingSegment {
    const result = this.db
      .prepare('INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(meetingId, segment.speaker, segment.startMs, segment.endMs, segment.text, segment.speakerId ?? null)
    return { id: Number(result.lastInsertRowid), ...segment, speakerId: segment.speakerId ?? null }
  }

  listSegments(meetingId: string): MeetingSegment[] {
    const rows = this.db
      .prepare('SELECT * FROM meeting_segments WHERE meeting_id = ? ORDER BY start_ms, id')
      .all(meetingId) as Row[]
    return rows.map((row) => ({
      id: Number(row.id),
      speaker: row.speaker as Speaker,
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      text: String(row.text),
      speakerId: row.speaker_id === null ? null : String(row.speaker_id),
      // Only lines that went through live translation carry these.
      ...(row.translation_language == null
        ? {}
        : {
            translation: row.translation == null ? null : String(row.translation),
            translationLanguage: String(row.translation_language),
            sourceLanguage: row.source_language == null ? null : String(row.source_language),
          }),
    }))
  }

  /** Stores how a line's live translation turned out. Returns false if the line is gone. */
  setSegmentTranslation(
    segmentId: number,
    translation: { translation: string | null; translationLanguage: string; sourceLanguage: string | null },
  ): boolean {
    const result = this.db
      .prepare('UPDATE meeting_segments SET translation = ?, translation_language = ?, source_language = ? WHERE id = ?')
      .run(translation.translation, translation.translationLanguage, translation.sourceLanguage, segmentId)
    return Number(result.changes) > 0
  }

  // Speakers and people

  listSpeakers(meetingId: string): MeetingSpeaker[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, p.name AS person_name FROM meeting_speakers s LEFT JOIN people p ON p.id = s.person_id
         WHERE s.meeting_id = ? ORDER BY s.created_at, s.rowid`,
      )
      .all(meetingId) as Row[]
    return rows.map(toSpeaker)
  }

  addSpeaker(
    meetingId: string,
    input: { channel: Speaker; label: string; personId?: string | null; nameSource?: SpeakerNameSource | null },
  ): MeetingSpeaker {
    const id = randomUUID()
    this.db
      .prepare(
        'INSERT INTO meeting_speakers (id, meeting_id, channel, label, person_id, name_source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, meetingId, input.channel, input.label, input.personId ?? null, input.nameSource ?? null, Date.now())
    const speaker = this.listSpeakers(meetingId).find((candidate) => candidate.id === id)
    if (!speaker) throw new Error('The speaker could not be saved')
    return speaker
  }

  /**
   * Names a speaker as the user typed it: links them to the person of that name (created if
   * new). An empty name unlinks them, so they show their original label again.
   */
  renameSpeaker(speakerId: string, name: string): MeetingSpeaker {
    const trimmed = name.replace(/\s+/g, ' ').trim()
    return this.nameSpeaker(speakerId, trimmed ? { name: trimmed } : null)
  }

  /**
   * Says who a voice is, for every line it said: an existing person, a new name (made into a
   * person), or `null` to go back to its label. `source` records where the name came from.
   */
  nameSpeaker(speakerId: string, who: { personId: string } | { name: string } | null, source: SpeakerNameSource = 'user'): MeetingSpeaker {
    const meetingId = this.speakerMeeting(speakerId)
    this.transaction(() => {
      // A pending suggestion lives in the label; any other answer replaces it with a number.
      this.clearSuggestedLabel(meetingId, speakerId)
      const person = who === null ? null : 'personId' in who ? this.requirePerson(who.personId) : this.savePerson({ name: who.name })
      this.db
        .prepare('UPDATE meeting_speakers SET person_id = ?, name_source = ? WHERE id = ?')
        .run(person?.id ?? null, person ? source : null, speakerId)
      this.indexMeeting(meetingId)
    })
    return this.requireSpeaker(meetingId, speakerId)
  }

  /**
   * Accepts a suggested name as right. A suggestion is only a label until then; confirming it
   * links the person of that name (made if new), so guesses never fill People on their own.
   */
  confirmSpeaker(speakerId: string): MeetingSpeaker {
    const meetingId = this.speakerMeeting(speakerId)
    const speaker = this.requireSpeaker(meetingId, speakerId)
    if (speaker.nameSource === 'suggested' && !speaker.personId) return this.nameSpeaker(speakerId, { name: speaker.label }, 'user')
    this.db.prepare("UPDATE meeting_speakers SET name_source = 'user' WHERE id = ? AND person_id IS NOT NULL").run(speakerId)
    return this.requireSpeaker(meetingId, speakerId)
  }

  /** "Speaker N" after the highest number in a meeting. */
  private nextSpeakerLabel(meetingId: string): string {
    const numbers = this.listSpeakers(meetingId).map((speaker) => Number(/^Speaker (\d+)$/.exec(speaker.label)?.[1] ?? 0))
    return `Speaker ${Math.max(0, ...numbers) + 1}`
  }

  /** Gives a voice whose label is a pending suggestion a numbered label instead. */
  private clearSuggestedLabel(meetingId: string, speakerId: string): void {
    const speaker = this.requireSpeaker(meetingId, speakerId)
    if (speaker.nameSource !== 'suggested' || speaker.personId) return
    this.db
      .prepare('UPDATE meeting_speakers SET label = ?, name_source = NULL WHERE id = ?')
      .run(this.nextSpeakerLabel(meetingId), speakerId)
  }

  getSpeaker(speakerId: string): MeetingSpeaker | null {
    const row = this.db.prepare('SELECT meeting_id FROM meeting_speakers WHERE id = ?').get(speakerId) as Row | undefined
    return row ? (this.listSpeakers(String(row.meeting_id)).find((speaker) => speaker.id === speakerId) ?? null) : null
  }

  getSegment(segmentId: number): (MeetingSegment & { meetingId: string }) | null {
    const row = this.db.prepare('SELECT meeting_id FROM meeting_segments WHERE id = ?').get(segmentId) as Row | undefined
    if (!row) return null
    const meetingId = String(row.meeting_id)
    const segment = this.listSegments(meetingId).find((candidate) => candidate.id === segmentId)
    return segment ? { ...segment, meetingId } : null
  }

  /**
   * "Only this line": gives one line to someone else. The line moves to the voice in this meeting
   * already linked to that person (or to the given voice), or to a new voice for them. A voice
   * left with no lines is removed.
   */
  assignSegment(segmentId: number, who: { speakerId: string } | { personId: string } | { name: string }): MeetingSpeaker {
    const segment = this.getSegment(segmentId)
    if (!segment) throw new Error('That line no longer exists')
    const { meetingId } = segment
    let target: MeetingSpeaker | undefined
    this.transaction(() => {
      if ('speakerId' in who) {
        target = this.requireSpeaker(meetingId, who.speakerId)
      } else {
        const person = 'personId' in who ? this.requirePerson(who.personId) : this.savePerson({ name: who.name })
        target = this.listSpeakers(meetingId).find((speaker) => speaker.personId === person.id && speaker.channel === segment.speaker)
        if (!target) {
          target = this.addSpeaker(meetingId, { channel: segment.speaker, label: person.name, personId: person.id, nameSource: 'user' })
        }
      }
      this.db.prepare('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?').run(target.id, segmentId)
      if (segment.speakerId && segment.speakerId !== target.id) this.dropIfEmpty(segment.speakerId)
      this.indexMeeting(meetingId)
    })
    return this.requireSpeaker(meetingId, target!.id)
  }

  /** "Same person as…": every line of one voice goes to another, and the first voice is removed. */
  mergeSpeakers(fromId: string, intoId: string): MeetingSpeaker {
    if (fromId === intoId) throw new Error('A voice cannot be merged into itself')
    const meetingId = this.speakerMeeting(fromId)
    const into = this.requireSpeaker(meetingId, intoId)
    this.transaction(() => {
      const from = this.requireSpeaker(meetingId, fromId)
      // A name only the merged-away voice had is kept (a pending suggestion too, as the label).
      if (!into.personId && from.personId) {
        this.clearSuggestedLabel(meetingId, intoId)
        this.db.prepare('UPDATE meeting_speakers SET person_id = ?, name_source = ? WHERE id = ?').run(from.personId, from.nameSource, intoId)
      } else if (!into.personId && into.nameSource !== 'suggested' && from.nameSource === 'suggested' && !from.personId) {
        this.db.prepare("UPDATE meeting_speakers SET label = ?, name_source = 'suggested' WHERE id = ?").run(from.label, intoId)
      }
      this.db.prepare('UPDATE meeting_segments SET speaker_id = ? WHERE speaker_id = ?').run(intoId, fromId)
      this.db.prepare('DELETE FROM meeting_speakers WHERE id = ?').run(fromId)
      this.indexMeeting(meetingId)
    })
    return this.requireSpeaker(meetingId, intoId)
  }

  /**
   * "Split from here": this line and the rest of its run (see `splitRun`) move to a new voice,
   * numbered after the meeting's other unnamed voices.
   */
  splitSpeaker(segmentId: number): MeetingSpeaker {
    const segment = this.getSegment(segmentId)
    if (!segment) throw new Error('That line no longer exists')
    const { meetingId } = segment
    const ids = splitRun(this.listSegments(meetingId), segmentId)
    let created: MeetingSpeaker | undefined
    this.transaction(() => {
      created = this.addSpeaker(meetingId, { channel: segment.speaker, label: this.nextSpeakerLabel(meetingId) })
      const move = this.db.prepare('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?')
      for (const id of ids) move.run(created.id, id)
      if (segment.speakerId) this.dropIfEmpty(segment.speakerId)
      this.indexMeeting(meetingId)
    })
    return created!
  }

  /**
   * Swaps the other side's transcript for the separated one. With `sent` (the spans of audio that
   * were actually separated), only the live lines inside it that a separated line overlaps are
   * replaced: lines from parts that were not sent, and speech the model left out, stay. Without
   * it, every "others" line goes. Old voices left without lines are removed; a kept line keeps
   * its voice only when that voice has a person (a name read live or given by the user), and
   * moves to the new voice of the same person when there is one. Returns the new lines in time order.
   */
  replaceOthersTranscript(
    meetingId: string,
    input: {
      voices: { key: string; label: string; personId: string | null; nameSource: SpeakerNameSource | null }[]
      segments: { voice: string; startMs: number; endMs: number; text: string }[]
      sent?: Span[]
    },
  ): { segments: MeetingSegment[]; speakers: Map<string, string> } {
    const ids = new Map<string, string>()
    const inserted: number[] = []
    this.transaction(() => {
      const old = this.listSegments(meetingId).filter((segment) => segment.speaker === 'others')
      const replaced = input.sent ? replacedLines(old, input.sent, input.segments) : old
      const remove = this.db.prepare('DELETE FROM meeting_segments WHERE id = ?')
      for (const segment of replaced) remove.run(segment.id)
      const replacedIds = new Set(replaced.map((segment) => segment.id))
      const kept = old.filter((segment) => !replacedIds.has(segment.id))

      const now = Date.now()
      const addSpeaker = this.db.prepare(
        "INSERT INTO meeting_speakers (id, meeting_id, channel, label, person_id, name_source, created_at) VALUES (?, ?, 'others', ?, ?, ?, ?)",
      )
      for (const [index, voice] of input.voices.entries()) {
        const id = randomUUID()
        // A suggestion without a person is kept as the label, marked as suggested until confirmed.
        const source = voice.personId || voice.nameSource === 'suggested' ? voice.nameSource : null
        // Created in order, so the speakers list follows the numbering.
        addSpeaker.run(id, meetingId, voice.label, voice.personId, source, now + index)
        ids.set(voice.key, id)
      }

      // Kept live lines: to the new voice of the same person, or their own named voice, or none.
      const oldSpeakers = new Map(this.listSpeakers(meetingId).filter((speaker) => speaker.channel === 'others' && ![...ids.values()].includes(speaker.id)).map((speaker) => [speaker.id, speaker]))
      const byPerson = new Map(input.voices.filter((voice) => voice.personId).map((voice) => [voice.personId!, ids.get(voice.key)!]))
      const move = this.db.prepare('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?')
      for (const segment of kept) {
        const speaker = segment.speakerId ? oldSpeakers.get(segment.speakerId) : undefined
        if (!speaker) continue
        const target = speaker.personId ? (byPerson.get(speaker.personId) ?? speaker.id) : null
        if (target !== speaker.id) move.run(target, segment.id)
      }
      const removeSpeaker = this.db.prepare(
        'DELETE FROM meeting_speakers WHERE id = ? AND NOT EXISTS (SELECT 1 FROM meeting_segments WHERE speaker_id = ?)',
      )
      for (const id of oldSpeakers.keys()) removeSpeaker.run(id, id)

      const insert = this.db.prepare(
        "INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, 'others', ?, ?, ?, ?)",
      )
      for (const segment of input.segments) {
        inserted.push(Number(insert.run(meetingId, segment.startMs, segment.endMs, segment.text, ids.get(segment.voice) ?? null).lastInsertRowid))
      }
      this.indexMeeting(meetingId)
    })
    const added = new Set(inserted)
    return { segments: this.listSegments(meetingId).filter((segment) => added.has(segment.id)), speakers: ids }
  }

  /** Gives a line a voice; used for names read live from the meeting app while recording. */
  setSegmentSpeaker(segmentId: number, speakerId: string | null): void {
    this.db.prepare('UPDATE meeting_segments SET speaker_id = ? WHERE id = ?').run(speakerId, segmentId)
  }

  // Live speaker observations

  addObservation(meetingId: string, observation: SpeakerObservation & { self?: string | null }): void {
    this.db
      .prepare('INSERT INTO speaker_observations (meeting_id, at_ms, speaking, self) VALUES (?, ?, ?, ?)')
      .run(meetingId, Math.round(observation.atMs), JSON.stringify(observation.speaking), observation.self ?? null)
  }

  listObservations(meetingId: string): { observations: SpeakerObservation[]; selfNames: string[] } {
    const rows = this.db.prepare('SELECT * FROM speaker_observations WHERE meeting_id = ? ORDER BY at_ms').all(meetingId) as Row[]
    const selfNames = new Set<string>()
    const observations = rows.map((row) => {
      if (row.self) selfNames.add(String(row.self))
      let speaking: string[] = []
      try {
        const parsed: unknown = JSON.parse(String(row.speaking))
        if (Array.isArray(parsed)) speaking = parsed.filter((name): name is string => typeof name === 'string')
      } catch {
        // An unreadable row says nobody.
      }
      return { atMs: Number(row.at_ms), speaking }
    })
    return { observations, selfNames: [...selfNames] }
  }

  // Voice clips

  saveVoiceClip(input: { personId: string; file: string; durationMs: number; bytes: number; meetingId: string | null }): VoiceClip {
    this.requirePerson(input.personId)
    const meetingId = input.meetingId && this.getMeeting(input.meetingId) ? input.meetingId : null
    this.db
      .prepare(
        `INSERT INTO voice_clips (person_id, file, duration_ms, bytes, meeting_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (person_id) DO UPDATE SET file = excluded.file, duration_ms = excluded.duration_ms, bytes = excluded.bytes,
           meeting_id = excluded.meeting_id, created_at = excluded.created_at`,
      )
      .run(input.personId, input.file, Math.round(input.durationMs), input.bytes, meetingId, Date.now())
    const clip = this.listVoiceClips().find((candidate) => candidate.personId === input.personId)
    if (!clip) throw new Error('The voice clip could not be saved')
    return clip
  }

  listVoiceClips(): VoiceClip[] {
    const rows = this.db
      .prepare('SELECT v.*, p.name AS person_name FROM voice_clips v JOIN people p ON p.id = v.person_id ORDER BY p.name COLLATE NOCASE')
      .all() as Row[]
    return rows.map((row) => ({
      personId: String(row.person_id),
      personName: String(row.person_name),
      durationMs: Number(row.duration_ms),
      bytes: Number(row.bytes),
      createdAt: Number(row.created_at),
      meetingId: row.meeting_id == null ? null : String(row.meeting_id),
    }))
  }

  /** The file name of a person's clip, if they have one. */
  voiceClipFile(personId: string): string | null {
    const row = this.db.prepare('SELECT file FROM voice_clips WHERE person_id = ?').get(personId) as Row | undefined
    return row ? String(row.file) : null
  }

  /** Forgets a person's clip; returns its file name so the caller can delete it. */
  deleteVoiceClip(personId: string): string | null {
    const file = this.voiceClipFile(personId)
    this.db.prepare('DELETE FROM voice_clips WHERE person_id = ?').run(personId)
    return file
  }

  private speakerMeeting(speakerId: string): string {
    const row = this.db.prepare('SELECT meeting_id FROM meeting_speakers WHERE id = ?').get(speakerId) as Row | undefined
    if (!row) throw new Error('That speaker no longer exists')
    return String(row.meeting_id)
  }

  private requireSpeaker(meetingId: string, speakerId: string): MeetingSpeaker {
    const speaker = this.listSpeakers(meetingId).find((candidate) => candidate.id === speakerId)
    if (!speaker) throw new Error('That speaker no longer exists')
    return speaker
  }

  private requirePerson(personId: string): Person {
    const row = this.db.prepare('SELECT * FROM people WHERE id = ?').get(personId) as Row | undefined
    if (!row) throw new Error('That person no longer exists')
    return toPerson(row)
  }

  /** Removes a voice that no longer has any lines. */
  private dropIfEmpty(speakerId: string): void {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM meeting_segments WHERE speaker_id = ?').get(speakerId) as Row
    if (Number(row.n) === 0) this.db.prepare('DELETE FROM meeting_speakers WHERE id = ?').run(speakerId)
  }

  /** Runs `work` in a transaction, or inside the one already open. */
  private transaction(work: () => void): void {
    if (this.inTransaction) {
      work()
      return
    }
    this.inTransaction = true
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
    }
  }

  listPeople(): Person[] {
    const rows = this.db.prepare('SELECT * FROM people ORDER BY name COLLATE NOCASE').all() as Row[]
    return rows.map(toPerson)
  }

  /**
   * Finds or adds a person. With an email, the email identifies them (and a missing name is
   * filled in); without one, an existing person of the same name is reused.
   */
  savePerson(input: { name: string; email?: string | null }): Person {
    const name = input.name.replace(/\s+/g, ' ').trim()
    const email = input.email?.trim().toLowerCase() || null
    if (!name && !email) throw new Error('A person needs a name or an email address')
    let row: Row | undefined
    if (email) {
      row = this.db.prepare('SELECT * FROM people WHERE email = ?').get(email) as Row | undefined
      if (row && name && String(row.name) === String(row.email)) {
        this.db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, row.id as string)
        row = { ...row, name }
      }
    } else {
      row = this.db.prepare('SELECT * FROM people WHERE name = ? COLLATE NOCASE ORDER BY email IS NOT NULL, created_at LIMIT 1').get(name) as
        | Row
        | undefined
    }
    if (row) return toPerson(row)
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO people (id, name, email, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name || (email as string), email, Date.now())
    return toPerson(this.db.prepare('SELECT * FROM people WHERE id = ?').get(id) as Row)
  }

  // Imports

  /** The meeting already stored from this export, if any. */
  findImported(source: MeetingImportSource, importId: string): Meeting | null {
    const row = this.db.prepare('SELECT * FROM meetings WHERE import_source = ? AND import_id = ?').get(source, importId) as Row | undefined
    return row ? toMeeting(row) : null
  }

  hasImported(source: MeetingImportSource, importId: string): boolean {
    return this.findImported(source, importId) !== null
  }

  /**
   * Stores one imported meeting with its speakers and transcript, as a single transaction.
   * Returns null when a meeting with the same source and import id is already here.
   */
  importMeeting(record: ImportedMeetingRecord, fallbackStartedAt: number): Meeting | null {
    if (this.hasImported(record.source, record.importId)) return null
    const startedAt = record.startedAt ?? fallbackStartedAt
    const lastEnd = record.segments.reduce((end, segment) => Math.max(end, segment.endMs), 0)
    const id = randomUUID()
    this.db.exec('BEGIN')
    try {
      this.db
        .prepare(
          `INSERT INTO meetings (id, title, started_at, ended_at, status, user_notes, summary, import_source, import_id)
           VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?)`,
        )
        .run(
          id,
          record.title.trim() || 'Imported meeting',
          startedAt,
          lastEnd > 0 ? startedAt + lastEnd : null,
          record.userNotes,
          record.summary,
          record.source,
          record.importId,
        )
      const speakerIds = new Map<string, string>()
      for (const speaker of record.speakers) {
        const speakerId = randomUUID()
        this.db
          .prepare(
            `INSERT INTO meeting_speakers (id, meeting_id, channel, label, person_id, name_source, created_at)
             VALUES (?, ?, ?, ?, NULL, 'import', ?)`,
          )
          .run(speakerId, id, speaker.channel, speaker.label, Date.now())
        speakerIds.set(speaker.key, speakerId)
      }
      const insert = this.db.prepare(
        'INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      for (const segment of record.segments) {
        const speakerId = segment.speakerKey ? (speakerIds.get(segment.speakerKey) ?? null) : null
        insert.run(id, segment.speaker, segment.startMs, segment.endMs, segment.text, speakerId)
      }
      this.indexMeeting(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.requireMeeting(id)
  }

  /** Refreshes the search index for one meeting from its title, notes and transcript. */
  indexMeeting(id: string): void {
    const meeting = this.getMeeting(id)
    this.db.prepare('DELETE FROM meeting_search WHERE meeting_id = ?').run(id)
    if (!meeting) return
    const transcript = this.listSegments(id).map((segment) => segment.text)
    const speakers = this.listSpeakers(id).map((speaker) => speaker.displayName)
    const body = [meeting.summary, meeting.userNotes, meeting.participants.join(' '), speakers.join(' '), ...transcript].join('\n')
    this.db.prepare('INSERT INTO meeting_search (meeting_id, title, body) VALUES (?, ?, ?)').run(id, meeting.title, body)
  }

  /**
   * A meeting still marked as in progress at startup was cut short by a quit or crash. Keep
   * whatever was transcribed and say what happened. Returns the affected ids.
   */
  recoverInterruptedMeetings(now: number = Date.now()): string[] {
    // Telling speakers apart was cut short too; it can be retried while the audio is kept.
    this.db
      .prepare(`UPDATE meetings SET speaker_status = 'failed', speaker_message = ? WHERE speaker_status = 'running'`)
      .run("Speakers couldn't be identified: the app closed while it was working on them.")
    const rows = this.db.prepare(`SELECT id FROM meetings WHERE status IN ('recording', 'processing')`).all() as Row[]
    for (const row of rows) {
      const id = String(row.id)
      const hasTranscript = this.listSegments(id).length > 0
      this.updateMeeting(id, {
        status: hasTranscript ? 'ready' : 'failed',
        endedAt: this.getMeeting(id)?.endedAt ?? now,
        error: 'The app closed before this meeting was finished, so its notes were not generated.',
      })
    }
    return rows.map((row) => String(row.id))
  }

  // Folders

  listFolders(): Folder[] {
    const rows = this.db.prepare('SELECT * FROM folders ORDER BY name COLLATE NOCASE').all() as Row[]
    return rows.map((row) => ({ id: String(row.id), name: String(row.name), createdAt: Number(row.created_at) }))
  }

  saveFolder(input: { id?: string; name: string }): Folder {
    const name = input.name.trim()
    if (!name) throw new Error('Give the folder a name')
    const id = input.id ?? randomUUID()
    this.db
      .prepare(
        `INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
      )
      .run(id, name, Date.now())
    const saved = this.listFolders().find((folder) => folder.id === id)
    if (!saved) throw new Error('The folder could not be saved')
    return saved
  }

  /** Meetings in the folder are kept and simply become unfiled. */
  deleteFolder(id: string): void {
    this.db.prepare('DELETE FROM folders WHERE id = ?').run(id)
  }

  // To-dos

  listTodos(filter: { meetingId?: string } = {}): Todo[] {
    const where = filter.meetingId ? 'WHERE t.meeting_id = ?' : ''
    const rows = this.db
      .prepare(
        `SELECT t.*, m.title AS meeting_title FROM todos t LEFT JOIN meetings m ON m.id = t.meeting_id
         ${where} ORDER BY t.done, t.created_at DESC, t.rowid`,
      )
      .all(...(filter.meetingId ? [filter.meetingId] : [])) as Row[]
    return rows.map(toTodo)
  }

  saveTodo(input: { id?: string; text: string; done?: boolean; meetingId?: string | null; owner?: string | null }): Todo {
    const text = input.text.trim()
    if (!text) throw new Error('Write what needs doing')
    const now = Date.now()
    if (input.id) {
      const existing = this.db.prepare('SELECT * FROM todos WHERE id = ?').get(input.id) as Row | undefined
      if (!existing) throw new Error('That to-do no longer exists')
      const done = input.done ?? existing.done === 1
      const completedAt = !done ? null : existing.done === 1 ? Number(existing.completed_at) : now
      this.db
        .prepare('UPDATE todos SET text = ?, done = ?, completed_at = ?, owner = ? WHERE id = ?')
        .run(text, done ? 1 : 0, completedAt, input.owner === undefined ? (existing.owner as string | null) : input.owner, input.id)
    } else {
      this.db
        .prepare('INSERT INTO todos (id, text, done, meeting_id, owner, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), text, input.done ? 1 : 0, input.meetingId ?? null, input.owner ?? null, now, input.done ? now : null)
    }
    const row = input.id
      ? (this.db.prepare(`${TODO_SELECT} WHERE t.id = ?`).get(input.id) as Row)
      : (this.db.prepare(`${TODO_SELECT} ORDER BY t.rowid DESC LIMIT 1`).get() as Row)
    return toTodo(row)
  }

  deleteTodo(id: string): void {
    this.db.prepare('DELETE FROM todos WHERE id = ?').run(id)
  }

  /** Swaps a meeting's generated action items for a new set, leaving alone any already ticked off. */
  replaceMeetingTodos(meetingId: string, items: { text: string; owner: string | null }[]): void {
    this.db.prepare('DELETE FROM todos WHERE meeting_id = ? AND done = 0').run(meetingId)
    for (const item of items) {
      if (item.text.trim()) this.saveTodo({ text: item.text, owner: item.owner, meetingId })
    }
  }

  // Chat

  listChat(threadId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at, rowid')
      .all(threadId) as Row[]
    return rows.map(toChatMessage)
  }

  addChat(input: Pick<ChatMessage, 'threadId' | 'role' | 'content'>): ChatMessage {
    const message: ChatMessage = { id: randomUUID(), createdAt: Date.now(), ...input }
    this.db
      .prepare('INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(message.id, message.threadId, message.role, message.content, message.createdAt)
    return message
  }

  clearChat(threadId: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE thread_id = ?').run(threadId)
  }
}

/** Words too common to say anything about which meeting a question is about. */
const STOP_WORDS = new Set(
  'the and for are but not you all any can had her was one our out has him his how its may new now did get who what when where which why with that this from they them have will would could should about there their then than were been into over also just your did does said say'.split(
    ' ',
  ),
)

const TODO_SELECT = 'SELECT t.*, m.title AS meeting_title FROM todos t LEFT JOIN meetings m ON m.id = t.meeting_id'

function toMeeting(row: Row): Meeting {
  let participants: string[] = []
  try {
    const parsed: unknown = JSON.parse(String(row.participants))
    if (Array.isArray(parsed)) participants = parsed.filter((value): value is string => typeof value === 'string')
  } catch {
    // Leave the list empty rather than fail to load the meeting.
  }
  return {
    id: String(row.id),
    title: String(row.title),
    startedAt: Number(row.started_at),
    endedAt: row.ended_at === null ? null : Number(row.ended_at),
    status: row.status as MeetingStatus,
    folderId: row.folder_id === null ? null : String(row.folder_id),
    calendarEventId: row.calendar_event_id === null ? null : String(row.calendar_event_id),
    participants,
    userNotes: String(row.user_notes),
    summary: String(row.summary),
    error: row.error === null ? null : String(row.error),
    pinned: row.pinned === 1,
    importSource: row.import_source === null || row.import_source === undefined ? null : (String(row.import_source) as MeetingImportSource),
    speakerStatus: row.speaker_status == null ? null : (String(row.speaker_status) as SpeakerStatus),
    speakerMessage: row.speaker_message == null ? null : String(row.speaker_message),
    notesNames: parseNames(row.notes_names),
  }
}

function parseNames(value: unknown): Record<string, string> | null {
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return null
  }
}

function toSpeaker(row: Row): MeetingSpeaker {
  const label = String(row.label)
  return {
    id: String(row.id),
    meetingId: String(row.meeting_id),
    channel: row.channel as Speaker,
    label,
    personId: row.person_id === null ? null : String(row.person_id),
    nameSource: row.name_source === null ? null : (String(row.name_source) as SpeakerNameSource),
    createdAt: Number(row.created_at),
    displayName: speakerDisplayName(label, row.person_name === null || row.person_name === undefined ? null : String(row.person_name)),
  }
}

function toPerson(row: Row): Person {
  return {
    id: String(row.id),
    name: String(row.name),
    email: row.email === null ? null : String(row.email),
    createdAt: Number(row.created_at),
  }
}

function toTodo(row: Row): Todo {
  return {
    id: String(row.id),
    text: String(row.text),
    done: row.done === 1,
    meetingId: row.meeting_id === null ? null : String(row.meeting_id),
    meetingTitle: row.meeting_title === null || row.meeting_title === undefined ? null : String(row.meeting_title),
    owner: row.owner === null ? null : String(row.owner),
    createdAt: Number(row.created_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
  }
}

function toChatMessage(row: Row): ChatMessage {
  return {
    id: String(row.id),
    threadId: String(row.thread_id),
    role: row.role as ChatMessage['role'],
    content: String(row.content),
    createdAt: Number(row.created_at),
  }
}

export function toHistoryEntry(row: Row): HistoryEntry {
  return {
    id: String(row.id),
    createdAt: Number(row.created_at),
    mode: row.mode as DictationMode,
    rawText: String(row.raw_text),
    text: String(row.text),
    app: row.app === null ? null : String(row.app),
    bundleId: row.bundle_id === null ? null : String(row.bundle_id),
    durationMs: Number(row.duration_ms),
    wordCount: Number(row.word_count),
    language: row.language === null ? null : String(row.language),
    status: row.status as HistoryStatus,
    warning: row.warning === null ? null : String(row.warning),
    ...(row.detected_style ? { detectedStyle: String(row.detected_style) as StyleId } : {}),
    ...(row.transcribed_by ? { transcribedBy: String(row.transcribed_by) as TranscriptionPath } : {}),
    ...(row.audio_path ? { audioPath: String(row.audio_path) } : {}),
  }
}

function toSample(row: Row): WritingSample {
  return {
    id: String(row.id),
    scope: String(row.scope),
    text: String(row.text),
    wordCount: Number(row.word_count),
    createdAt: Number(row.created_at),
  }
}

function toNote(row: Row): Note {
  return {
    id: String(row.id),
    title: String(row.title),
    content: String(row.content),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}
