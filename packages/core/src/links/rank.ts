import type { CopiedLink } from './types'

const DAY_MS = 24 * 60 * 60 * 1000

/** How many frequently copied links the picker shows. */
export const FREQUENT_LIMIT = 15
/** How many of the latest links the picker shows beneath the frequent ones. */
export const RECENT_LIMIT = 5

/** Unpinned links older than this are deleted. */
export const LINK_RETENTION_DAYS = 180
/** At most this many unpinned links are kept; the oldest go first. */
export const MAX_STORED_LINKS = 5000

/**
 * How long a link keeps its place among the frequent ones after it was last copied: a link
 * copied once to three times stays a week, up to nine times two weeks, more than that a month.
 */
export function frequentWindowMs(copyCount: number): number {
  if (copyCount <= 3) return 7 * DAY_MS
  if (copyCount <= 9) return 14 * DAY_MS
  return 30 * DAY_MS
}

/** Copy count while the link is within its window, otherwise 0. */
export function frequencyScore(link: Pick<CopiedLink, 'copyCount' | 'lastCopiedAt'>, now: number): number {
  return now - link.lastCopiedAt <= frequentWindowMs(link.copyCount) ? link.copyCount : 0
}

/** Higher copy count first, then the more recent. */
function byFrequency(now: number): (a: CopiedLink, b: CopiedLink) => number {
  return (a, b) => frequencyScore(b, now) - frequencyScore(a, now) || b.lastCopiedAt - a.lastCopiedAt
}

const byRecency = (a: CopiedLink, b: CopiedLink): number => b.lastCopiedAt - a.lastCopiedAt

export interface PickerSections {
  pinned: CopiedLink[]
  /** The latest unpinned links. */
  recent: CopiedLink[]
  /** The rest that are still within their window, most copied first, then most recent. */
  frequent: CopiedLink[]
}

/** What the picker shows with an empty search box. */
export function pickerSections(
  links: CopiedLink[],
  now: number,
  limits: { frequent?: number; recent?: number } = {},
): PickerSections {
  const pinned = links.filter((link) => link.pinned).sort(byRecency)
  const unpinned = links.filter((link) => !link.pinned)
  const recent = [...unpinned].sort(byRecency).slice(0, limits.recent ?? RECENT_LIMIT)
  const shown = new Set(recent.map((link) => link.url))
  const frequent = unpinned
    .filter((link) => !shown.has(link.url) && frequencyScore(link, now) > 0)
    .sort(byFrequency(now))
    .slice(0, limits.frequent ?? FREQUENT_LIMIT)
  return { pinned, recent, frequent }
}

/** Whether every word of the search appears somewhere in the link's address, title or domain. */
export function linkMatches(link: CopiedLink, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = `${link.url}\n${link.title ?? ''}\n${link.domain}`.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/**
 * Search results: pinned first, then by how often and how recently each was copied. A match in
 * the title or domain ranks above one found only in the address.
 */
export function searchLinks(links: CopiedLink[], search: string, now: number, limit = 50): CopiedLink[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const strength = (link: CopiedLink): number => {
    const visible = `${link.title ?? ''}\n${link.domain}`.toLowerCase()
    return words.filter((word) => visible.includes(word)).length
  }
  return links
    .filter((link) => linkMatches(link, search))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        strength(b) - strength(a) ||
        frequencyScore(b, now) - frequencyScore(a, now) ||
        b.lastCopiedAt - a.lastCopiedAt,
    )
    .slice(0, limit)
}

/**
 * Which links housekeeping removes: unpinned ones not copied for {@link LINK_RETENTION_DAYS},
 * then the oldest unpinned ones beyond {@link MAX_STORED_LINKS}. Pinned links are never removed.
 * Apps with a database do the same in SQL; this is the reference the tests hold them to.
 */
export function linksToRemove(
  links: CopiedLink[],
  now: number,
  options: { retentionDays?: number; maxLinks?: number } = {},
): string[] {
  const cutoff = now - (options.retentionDays ?? LINK_RETENTION_DAYS) * DAY_MS
  const max = options.maxLinks ?? MAX_STORED_LINKS
  const unpinned = links.filter((link) => !link.pinned)
  const expired = unpinned.filter((link) => link.lastCopiedAt < cutoff)
  const kept = unpinned.filter((link) => link.lastCopiedAt >= cutoff).sort(byRecency)
  return [...expired, ...kept.slice(max)].map((link) => link.url)
}

/**
 * Counts copies of each link during one run of the app, and says when to point out the picker:
 * once, on the third copy of the same link.
 */
export class LinkNudges {
  private readonly counts = new Map<string, number>()

  constructor(private readonly threshold = 3) {}

  /** Records a copy. Returns true when this copy should trigger the hint. */
  copied(url: string): boolean {
    const count = (this.counts.get(url) ?? 0) + 1
    this.counts.set(url, count)
    return count === this.threshold
  }
}
