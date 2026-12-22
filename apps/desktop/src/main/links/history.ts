import type { DatabaseSync } from 'node:sqlite'
import { LinkNudges, type CopiedLink } from '@undertone/core/links'
import type { Settings } from '@undertone/core/types'
import { LinkStore } from './store'
import { TitleLookups } from './titles'
import { ClipboardWatcher, type ClipboardProbe, type CopiedLinkEvent } from './watcher'

const DAY_MS = 24 * 60 * 60 * 1000

export interface LinkHistoryDeps {
  db: DatabaseSync
  clipboard: ClipboardProbe
  /** Dictation or a clipboard job of the app's own is under way. */
  busy(): boolean
  isOwnWrite(text: string): boolean
  settings(): Settings['links']
  fetchTitle(url: string): Promise<string | null>
  label(url: string, pageTitle: string | null): Promise<string | null>
  /** Something in the history changed. */
  onChanged(): void
  /** A link was copied for the third time this session: time to mention the picker. */
  onNudge(link: CopiedLink): void
  pollMs?: number
  titleIntervalMs?: number
}

/**
 * The copied-link history: the clipboard watcher feeding the store, title lookups for new links,
 * the third-copy hint, and housekeeping.
 */
export class LinkHistory {
  readonly store: LinkStore
  readonly titles: TitleLookups
  private readonly watcher: ClipboardWatcher
  private readonly nudges = new LinkNudges()
  private housekeeping: ReturnType<typeof setInterval> | null = null
  private known: Settings['links']

  constructor(private readonly deps: LinkHistoryDeps) {
    this.store = new LinkStore(deps.db)
    this.known = { ...deps.settings() }
    this.titles = new TitleLookups({
      store: this.store,
      settings: () => this.deps.settings(),
      fetchTitle: (url) => this.deps.fetchTitle(url),
      label: (url, pageTitle) => this.deps.label(url, pageTitle),
      onChanged: () => this.deps.onChanged(),
    })
    this.watcher = new ClipboardWatcher({
      clipboard: deps.clipboard,
      busy: () => deps.busy(),
      isOwnWrite: (text) => deps.isOwnWrite(text),
      onLink: (link) => this.record(link),
      intervalMs: deps.pollMs,
    })
  }

  get watching(): boolean {
    return this.watcher.running
  }

  get lookingUpTitles(): boolean {
    return this.titles.running
  }

  /** Housekeeping first, then (if switched on) watching and title lookups. */
  async start(): Promise<void> {
    this.prune()
    this.housekeeping = setInterval(() => this.prune(), DAY_MS)
    await this.applySettings()
  }

  stop(): void {
    this.watcher.stop()
    this.titles.stop()
    if (this.housekeeping) clearInterval(this.housekeeping)
    this.housekeeping = null
  }

  /** Follows a change of settings: starts or stops watching and title lookups, retries titles once lookups are switched on. */
  async applySettings(): Promise<void> {
    const next = this.deps.settings()
    const lookupsAdded = (next.lookupTitles && !this.known.lookupTitles) || (next.modelLabels && !this.known.modelLabels)
    this.known = { ...next }
    if (lookupsAdded && this.store.requeueSkipped() > 0) this.deps.onChanged()
    // Switched off means nothing is read from the clipboard and no page is fetched.
    if (next.enabled) {
      this.titles.start(this.deps.titleIntervalMs)
      await this.watcher.start()
    } else {
      this.watcher.stop()
      this.titles.stop()
    }
  }

  /** One copy seen on the clipboard. */
  record(event: CopiedLinkEvent, now: number = Date.now()): CopiedLink {
    const link = this.store.recordCopy(event, now)
    if (link.lookupStatus === 'pending') this.titles.enqueue(link.url)
    this.deps.onChanged()
    if (this.nudges.copied(link.url)) this.deps.onNudge(link)
    return link
  }

  prune(now: number = Date.now()): number {
    const removed = this.store.prune(now)
    if (removed > 0) this.deps.onChanged()
    return removed
  }

  /** Reads the clipboard once now, instead of waiting for the next poll. */
  checkNow(): Promise<void> {
    return this.watcher.tick()
  }
}
