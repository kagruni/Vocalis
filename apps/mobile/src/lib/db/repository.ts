import { MIGRATIONS } from '@undertone/core/db'
import { countWords } from '@undertone/core/text'
import type { DictionaryEntry, HistoryEntry, HistoryQuery, Note, Snippet, Stats, WritingSample } from '@undertone/core/types'
import type { SqlDriver, SqlValue } from './driver'
import { MeetingStore } from './meetings'

type Row = Record<string, SqlValue>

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

const text = (value: SqlValue | undefined): string => (value === null || value === undefined ? '' : String(value))
const nullableText = (value: SqlValue | undefined): string | null => (value === null || value === undefined ? null : String(value))

function toHistoryEntry(row: Row): HistoryEntry {
  return {
    id: text(row.id),
    createdAt: Number(row.created_at),
    mode: text(row.mode) as HistoryEntry['mode'],
    rawText: text(row.raw_text),
    text: text(row.text),
    app: nullableText(row.app),
    bundleId: nullableText(row.bundle_id),
    durationMs: Number(row.duration_ms),
    wordCount: Number(row.word_count),
    language: nullableText(row.language),
    status: text(row.status) as HistoryEntry['status'],
    warning: nullableText(row.warning),
  }
}

function toNote(row: Row): Note {
  return {
    id: text(row.id),
    title: text(row.title),
    content: text(row.content),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

/**
 * Everything the phone remembers locally: history, dictionary, snippets and notes, in the schema
 * the desktop app uses (`@undertone/core/db`). The SQL mirrors the desktop `Database` class.
 */
export class Repository {
  /** Meetings, transcripts and to-dos (the Notetaker), on the same connection. */
  readonly meetings: MeetingStore

  private constructor(
    private readonly db: SqlDriver,
    private readonly newId: () => string,
    private readonly now: () => number,
    fullTextSearch: boolean,
  ) {
    this.meetings = new MeetingStore(db, newId, now, fullTextSearch)
  }

  /**
   * Opens the repository, bringing the schema up to date first. `migrations` replaces the shared
   * schema only for the web preview, whose SQLite build lacks full-text search.
   */
  static async open(
    db: SqlDriver,
    options: { newId: () => string; now?: () => number; migrations?: string[] },
  ): Promise<Repository> {
    const migrations = options.migrations ?? MIGRATIONS
    await db.exec('PRAGMA foreign_keys = ON')
    const row = await db.get<{ user_version: number }>('PRAGMA user_version')
    for (let version = row?.user_version ?? 0; version < migrations.length; version++) {
      await db.transaction(async () => {
        await db.exec(migrations[version] ?? '')
        await db.exec(`PRAGMA user_version = ${version + 1}`)
      })
    }
    // Replacement migrations are the web preview's, which have no full-text search.
    return new Repository(db, options.newId, options.now ?? Date.now, options.migrations === undefined)
  }

  async schemaVersion(): Promise<number> {
    return (await this.db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0
  }

  // History

  async addHistory(entry: Omit<HistoryEntry, 'id'>, id: string = this.newId()): Promise<HistoryEntry> {
    const saved: HistoryEntry = { id, ...entry }
    await this.db.run(
      `INSERT INTO history (id, created_at, mode, raw_text, text, app, bundle_id, duration_ms, word_count, language, status, warning)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
      ],
    )
    return saved
  }

  /** Replaces a failed entry after a successful retry. */
  async updateHistory(id: string, patch: Pick<HistoryEntry, 'rawText' | 'text' | 'wordCount' | 'language' | 'status' | 'warning'>): Promise<void> {
    await this.db.run(
      'UPDATE history SET raw_text = ?, text = ?, word_count = ?, language = ?, status = ?, warning = ? WHERE id = ?',
      [patch.rawText, patch.text, patch.wordCount, patch.language, patch.status, patch.warning, id],
    )
  }

  async getHistory(id: string): Promise<HistoryEntry | null> {
    const row = await this.db.get<Row>('SELECT * FROM history WHERE id = ?', [id])
    return row ? toHistoryEntry(row) : null
  }

  async listHistory(query: HistoryQuery = {}): Promise<HistoryEntry[]> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500)
    const offset = Math.max(query.offset ?? 0, 0)
    const search = query.search?.trim()
    const rows = search
      ? await this.db.all<Row>(
          `SELECT * FROM history
           WHERE text LIKE ? ESCAPE '\\' OR raw_text LIKE ? ESCAPE '\\' OR app LIKE ? ESCAPE '\\'
           ORDER BY created_at DESC LIMIT ? OFFSET ?`,
          [...Array<string>(3).fill(`%${search.replace(/[\\%_]/g, '\\$&')}%`), limit, offset],
        )
      : await this.db.all<Row>('SELECT * FROM history ORDER BY created_at DESC LIMIT ? OFFSET ?', [limit, offset])
    return rows.map(toHistoryEntry)
  }

  /** Entries that failed and can be retried from their saved audio. */
  async failedHistoryIds(): Promise<string[]> {
    const rows = await this.db.all<Row>("SELECT id FROM history WHERE status = 'error'")
    return rows.map((row) => text(row.id))
  }

  async latestHistory(): Promise<HistoryEntry | null> {
    return (await this.listHistory({ limit: 1 }))[0] ?? null
  }

  async deleteHistory(id: string): Promise<void> {
    await this.db.run('DELETE FROM history WHERE id = ?', [id])
  }

  async clearHistory(): Promise<void> {
    await this.db.exec('DELETE FROM history')
  }

  /** Drops entries older than `retentionDays`. Returns how many were removed. */
  async pruneHistory(retentionDays: number | null): Promise<number> {
    if (retentionDays === null) return 0
    const result = await this.db.run('DELETE FROM history WHERE created_at < ?', [this.now() - retentionDays * DAY_MS])
    return result.changes
  }

  /**
   * "Never store data locally": blanks the text of every entry but keeps the counts the stats
   * need. Entries that failed are dropped, since there is nothing left to retry.
   */
  async forgetHistoryText(): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.run("DELETE FROM history WHERE status = 'error'")
      await this.db.run("UPDATE history SET raw_text = '', text = '', warning = NULL")
    })
  }

  async stats(): Promise<Stats> {
    const now = this.now()
    const totals = await this.db.get<Row>(
      `SELECT COUNT(*) AS dictations,
              COALESCE(SUM(word_count), 0) AS words,
              COALESCE(SUM(duration_ms), 0) AS duration,
              COALESCE(SUM(CASE WHEN mode = 'dictation' THEN word_count END), 0) AS spoken_words,
              COALESCE(SUM(CASE WHEN mode = 'dictation' THEN duration_ms END), 0) AS spoken_duration
       FROM history WHERE status != 'error'`,
    )
    const today = await this.db.get<Row>(
      "SELECT COALESCE(SUM(word_count), 0) AS words FROM history WHERE created_at >= ? AND status != 'error'",
      [startOfLocalDay(now)],
    )
    const topApps = await this.db.all<Row>(
      `SELECT app, SUM(word_count) AS words FROM history
       WHERE app IS NOT NULL AND app != '' AND status != 'error'
       GROUP BY app ORDER BY words DESC LIMIT 5`,
    )
    const spokenMinutes = Number(totals?.spoken_duration ?? 0) / 60_000
    return {
      totalWords: Number(totals?.words ?? 0),
      totalDictations: Number(totals?.dictations ?? 0),
      totalDurationMs: Number(totals?.duration ?? 0),
      averageWpm: spokenMinutes > 0 ? Math.round(Number(totals?.spoken_words ?? 0) / spokenMinutes) : 0,
      wordsToday: Number(today?.words ?? 0),
      streakDays: await this.streak(now),
      topApps: topApps.map((row) => ({ app: text(row.app), words: Number(row.words) })),
    }
  }

  private async streak(now: number): Promise<number> {
    const rows = await this.db.all<Row>(
      "SELECT created_at FROM history WHERE created_at >= ? AND status != 'error' ORDER BY created_at DESC",
      [now - 400 * DAY_MS],
    )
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

  async listDictionary(): Promise<DictionaryEntry[]> {
    const rows = await this.db.all<Row>('SELECT * FROM dictionary ORDER BY phrase COLLATE NOCASE')
    return rows.map((row) => ({
      id: text(row.id),
      phrase: text(row.phrase),
      replaceWith: nullableText(row.replace_with),
      createdAt: Number(row.created_at),
    }))
  }

  async saveDictionaryEntry(input: { id?: string; phrase: string; replaceWith: string | null }): Promise<DictionaryEntry> {
    const phrase = input.phrase.trim()
    if (!phrase) throw new Error('Enter a word or phrase')
    const replaceWith = input.replaceWith?.trim() || null
    const clash = await this.db.get<Row>('SELECT id FROM dictionary WHERE phrase = ? COLLATE NOCASE', [phrase])
    if (clash && clash.id !== input.id) throw new Error(`"${phrase}" is already in your dictionary`)

    if (input.id) {
      await this.db.run('UPDATE dictionary SET phrase = ?, replace_with = ? WHERE id = ?', [phrase, replaceWith, input.id])
    } else {
      await this.db.run('INSERT INTO dictionary (id, phrase, replace_with, created_at) VALUES (?, ?, ?, ?)', [
        this.newId(),
        phrase,
        replaceWith,
        this.now(),
      ])
    }
    const saved = (await this.listDictionary()).find((entry) => entry.phrase.toLowerCase() === phrase.toLowerCase())
    if (!saved) throw new Error('The dictionary entry could not be saved')
    return saved
  }

  async deleteDictionaryEntry(id: string): Promise<void> {
    await this.db.run('DELETE FROM dictionary WHERE id = ?', [id])
  }

  // Snippets

  async listSnippets(): Promise<Snippet[]> {
    const rows = await this.db.all<Row>('SELECT * FROM snippets ORDER BY trigger COLLATE NOCASE')
    return rows.map((row) => ({
      id: text(row.id),
      trigger: text(row.trigger),
      expansion: text(row.expansion),
      createdAt: Number(row.created_at),
    }))
  }

  async saveSnippet(input: { id?: string; trigger: string; expansion: string }): Promise<Snippet> {
    const trigger = input.trigger.trim()
    if (!trigger) throw new Error('Enter the phrase you will say')
    if (!input.expansion.trim()) throw new Error('Enter the text to insert')
    const clash = await this.db.get<Row>('SELECT id FROM snippets WHERE trigger = ? COLLATE NOCASE', [trigger])
    if (clash && clash.id !== input.id) throw new Error(`You already have a snippet for "${trigger}"`)

    if (input.id) {
      await this.db.run('UPDATE snippets SET trigger = ?, expansion = ? WHERE id = ?', [trigger, input.expansion, input.id])
    } else {
      await this.db.run('INSERT INTO snippets (id, trigger, expansion, created_at) VALUES (?, ?, ?, ?)', [
        this.newId(),
        trigger,
        input.expansion,
        this.now(),
      ])
    }
    const saved = (await this.listSnippets()).find((snippet) => snippet.trigger.toLowerCase() === trigger.toLowerCase())
    if (!saved) throw new Error('The snippet could not be saved')
    return saved
  }

  async deleteSnippet(id: string): Promise<void> {
    await this.db.run('DELETE FROM snippets WHERE id = ?', [id])
  }

  // Notes

  async listNotes(): Promise<Note[]> {
    const rows = await this.db.all<Row>('SELECT * FROM notes ORDER BY updated_at DESC')
    return rows.map(toNote)
  }

  async getNote(id: string): Promise<Note | null> {
    const row = await this.db.get<Row>('SELECT * FROM notes WHERE id = ?', [id])
    return row ? toNote(row) : null
  }

  async saveNote(input: { id?: string; title: string; content: string }): Promise<Note> {
    const now = this.now()
    const id = input.id ?? this.newId()
    await this.db.run(
      `INSERT INTO notes (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, content = excluded.content, updated_at = excluded.updated_at`,
      [id, input.title, input.content, now, now],
    )
    const saved = await this.getNote(id)
    if (!saved) throw new Error('The note could not be saved')
    return saved
  }

  async deleteNote(id: string): Promise<void> {
    await this.db.run('DELETE FROM notes WHERE id = ?', [id])
  }

  // Writing samples: the user's own writing, for the voice profile and "My voice" (same table as desktop)

  async listSamples(scope?: string): Promise<WritingSample[]> {
    const rows = scope
      ? await this.db.all<Row>('SELECT * FROM writing_samples WHERE scope = ? ORDER BY created_at DESC', [scope])
      : await this.db.all<Row>('SELECT * FROM writing_samples ORDER BY created_at DESC')
    return rows.map((row) => ({
      id: text(row.id),
      scope: text(row.scope),
      text: text(row.text),
      wordCount: Number(row.word_count),
      createdAt: Number(row.created_at),
    }))
  }

  async addSample(scope: string, sampleText: string): Promise<WritingSample> {
    const trimmed = sampleText.trim()
    if (!trimmed) throw new Error('Paste some of your writing first')
    const sample: WritingSample = { id: this.newId(), scope, text: trimmed, wordCount: countWords(trimmed), createdAt: this.now() }
    await this.db.run('INSERT INTO writing_samples (id, scope, text, word_count, created_at) VALUES (?, ?, ?, ?, ?)', [
      sample.id,
      sample.scope,
      sample.text,
      sample.wordCount,
      sample.createdAt,
    ])
    return sample
  }

  async deleteSample(id: string): Promise<void> {
    await this.db.run('DELETE FROM writing_samples WHERE id = ?', [id])
  }
}
