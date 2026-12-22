import type { CopiedLink } from '@undertone/core/links'

/** The address without its scheme and `www.`, for showing under a title. */
export function shortAddress(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')
}

/** The link's title, or its address when it has none. */
export function linkTitle(link: CopiedLink): string {
  return link.title ?? shortAddress(link.url)
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "12 Mar". */
export function relativeTime(time: number, now: number = Date.now()): string {
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** A stable hue per site, for the letter badge that stands in for a favicon (none are fetched). */
export function domainHue(domain: string): number {
  let hash = 0
  for (const char of domain) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return hash % 360
}

export function domainInitial(domain: string): string {
  const name = domain.replace(/^\[|\]$/g, '').split('.').find((part) => part.length > 0) ?? '?'
  return name.charAt(0).toUpperCase()
}
