import type { DatabaseSync } from 'node:sqlite'
import {
  LINK_RETENTION_DAYS,
  MAX_STORED_LINKS,
  linkMatches,
  type CopiedLink,
  type LinkLookupStatus,
  type LinkTitleSource,
} from '@undertone/core/links'

type Row = Record<string, unknown>

const DAY_MS = 24 * 60 * 60 * 1000

function toLink(row: Row): CopiedLink {
  return {
    url: String(row.url),
    domain: String(row.domain),
    title: (row.title as string | null) ?? null,
    titleSource: (row.title_source as LinkTitleSource | null) ?? null,
    firstCopiedAt: Number(row.first_copied_at),
    lastCopiedAt: Number(row.last_copied_at),
    copyCount: Number(row.copy_count),
    pinned: Number(row.pinned) === 1,
    lookupStatus: (row.lookup_status as LinkLookupStatus | null) ?? null,
  }
}

/** The copied-link history, in the app's SQLite database (the `links` table). */
export class LinkStore {
  constructor(private readonly db: DatabaseSync) {}

  /**
   * Records one copy: a new link, or one more copy of a known one. A title from the copied
   * link's own text replaces one read from the page or written by the model.
   */
  recordCopy(input: { url: string; domain: string; anchorTitle: string | null }, now: number = Date.now()): CopiedLink {
    const existing = this.get(input.url)
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO links (url, domain, title, title_source, first_copied_at, last_copied_at, copy_count, pinned, lookup_status)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)`,
        )
        .run(
          input.url,
          input.domain,
          input.anchorTitle,
          input.anchorTitle ? 'anchor' : null,
          now,
          now,
          input.anchorTitle ? 'done' : 'pending',
        )
    } else {
      this.db.prepare('UPDATE links SET last_copied_at = ?, copy_count = copy_count + 1 WHERE url = ?').run(now, input.url)
      if (input.anchorTitle && existing.titleSource !== 'anchor') {
        this.setTitle(input.url, input.anchorTitle, 'anchor')
      }
    }
    return this.get(input.url) as CopiedLink
  }

  get(url: string): CopiedLink | null {
    const row = this.db.prepare('SELECT * FROM links WHERE url = ?').get(url) as Row | undefined
    return row ? toLink(row) : null
  }

  /** Every link, most recently copied first. */
  all(): CopiedLink[] {
    return (this.db.prepare('SELECT * FROM links ORDER BY last_copied_at DESC').all() as Row[]).map(toLink)
  }

  /** For the History page: most recent first, optionally narrowed by a search. */
  list(query: { search?: string; limit?: number } = {}): CopiedLink[] {
    const limit = Math.min(Math.max(query.limit ?? 200, 1), MAX_STORED_LINKS)
    const search = query.search?.trim() ?? ''
    const links = this.all()
    return (search ? links.filter((link) => linkMatches(link, search)) : links).slice(0, limit)
  }

  count(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM links').get() as Row).n)
  }

  setTitle(url: string, title: string, source: LinkTitleSource): void {
    this.db.prepare("UPDATE links SET title = ?, title_source = ?, lookup_status = 'done' WHERE url = ?").run(title, source, url)
  }

  setLookupStatus(url: string, status: LinkLookupStatus): void {
    this.db.prepare('UPDATE links SET lookup_status = ? WHERE url = ?').run(status, url)
  }

  /** Links still waiting for a title, newest first. */
  pending(limit: number): string[] {
    const rows = this.db
      .prepare("SELECT url FROM links WHERE lookup_status = 'pending' ORDER BY last_copied_at DESC LIMIT ?")
      .all(limit) as Row[]
    return rows.map((row) => String(row.url))
  }

  /** Puts untitled links skipped while lookups were off back in the queue. Returns how many. */
  requeueSkipped(): number {
    const result = this.db
      .prepare("UPDATE links SET lookup_status = 'pending' WHERE lookup_status IN ('skipped', 'failed') AND title IS NULL")
      .run()
    return Number(result.changes)
  }

  setPinned(url: string, pinned: boolean): void {
    this.db.prepare('UPDATE links SET pinned = ? WHERE url = ?').run(pinned ? 1 : 0, url)
  }

  delete(url: string): void {
    this.db.prepare('DELETE FROM links WHERE url = ?').run(url)
  }

  clear(): void {
    this.db.exec('DELETE FROM links')
  }

  /**
   * Housekeeping: deletes unpinned links not copied for 180 days, then the oldest unpinned
   * links beyond 5000. Pinned links stay. Returns how many were removed.
   */
  prune(now: number = Date.now(), options: { retentionDays?: number; maxLinks?: number } = {}): number {
    const cutoff = now - (options.retentionDays ?? LINK_RETENTION_DAYS) * DAY_MS
    const expired = this.db.prepare('DELETE FROM links WHERE pinned = 0 AND last_copied_at < ?').run(cutoff)
    const overflow = this.db
      .prepare(
        `DELETE FROM links WHERE pinned = 0 AND url NOT IN (
           SELECT url FROM links WHERE pinned = 0 ORDER BY last_copied_at DESC, url LIMIT ?
         )`,
      )
      .run(options.maxLinks ?? MAX_STORED_LINKS)
    return Number(expired.changes) + Number(overflow.changes)
  }
}
