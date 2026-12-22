import type { DatabaseSync } from 'node:sqlite'
import type { HistoryEntry } from '@undertone/core/types'
import type { PendingStore, RetriedPatch } from '../dictation/pendingRecordings'
import { toHistoryEntry, type Database } from './database'

type Row = Record<string, unknown>

/**
 * The history rows behind failed dictations: the ones whose recording is kept on disk
 * (`audio_path`) to be transcribed again. Shares the main database's connection; rows are added
 * through `Database.addHistory` like any other entry.
 */
export class PendingHistory implements PendingStore {
  private readonly db: DatabaseSync

  constructor(private readonly database: Database) {
    this.db = database.connection
  }

  add(entry: Omit<HistoryEntry, 'id'>): HistoryEntry {
    return this.database.addHistory(entry)
  }

  get(id: string): HistoryEntry | null {
    const row = this.db.prepare('SELECT * FROM history WHERE id = ?').get(id) as Row | undefined
    return row ? toHistoryEntry(row) : null
  }

  /** Entries waiting for a retry, oldest first. */
  pending(): HistoryEntry[] {
    const rows = this.db
      .prepare("SELECT * FROM history WHERE status = 'failed' AND audio_path IS NOT NULL ORDER BY created_at ASC")
      .all() as Row[]
    return rows.map(toHistoryEntry)
  }

  /** Every recording a row still points at, relative to the data folder. */
  audioPaths(): Set<string> {
    const rows = this.db.prepare('SELECT audio_path FROM history WHERE audio_path IS NOT NULL').all() as Row[]
    return new Set(rows.map((row) => String(row.audio_path)))
  }

  /** Writes the transcript over a failed entry and lets go of its recording. */
  resolve(id: string, patch: RetriedPatch): void {
    this.db
      .prepare(
        `UPDATE history SET raw_text = ?, text = ?, word_count = ?, language = ?, status = ?, warning = ?,
           detected_style = ?, transcribed_by = ?, audio_path = NULL
         WHERE id = ?`,
      )
      .run(
        patch.rawText,
        patch.text,
        patch.wordCount,
        patch.language,
        patch.status,
        patch.warning,
        patch.detectedStyle ?? null,
        patch.transcribedBy ?? null,
        id,
      )
  }

  /** Records why the latest attempt failed; the recording stays for another one. */
  setReason(id: string, reason: string): void {
    this.db.prepare('UPDATE history SET warning = ? WHERE id = ?').run(reason, id)
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM history WHERE id = ?').run(id)
  }

  /** The newest entry that has text to paste; failed ones have none. */
  latestText(): string | null {
    const row = this.db.prepare("SELECT text FROM history WHERE text != '' ORDER BY created_at DESC LIMIT 1").get() as Row | undefined
    return row ? String(row.text) : null
  }
}
