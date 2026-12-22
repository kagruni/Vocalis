import { t } from '../i18n'

/** "0:07", "4:32", "1:02:10". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

/** "820 KB", "14 MB", "1.2 GB": a file's size, in the units a phone's storage settings use. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000 * 1000) return t('format.kilobytes', { size: Math.max(1, Math.round(bytes / 1000)) })
  if (bytes < 1000 * 1000 * 1000) return t('format.megabytes', { size: Math.round(bytes / (1000 * 1000)) })
  return t('format.gigabytes', { size: (bytes / (1000 * 1000 * 1000)).toFixed(1) })
}

/** "1,234" with the device's grouping. */
export function formatNumber(value: number): string {
  return value.toLocaleString()
}

/** "Just now", "5 min ago", "Today 14:05", "Yesterday 09:12", "3 Mar 2026". */
export function formatWhen(time: number, now: number = Date.now()): string {
  const diff = now - time
  if (diff < 60_000) return 'Just now'
  if (diff < 60 * 60_000) return `${Math.floor(diff / 60_000)} min ago`
  const date = new Date(time)
  const clock = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  if (time >= startOfToday.getTime()) return `Today ${clock}`
  if (time >= startOfToday.getTime() - 24 * 60 * 60_000) return `Yesterday ${clock}`
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** The first line of a note, or a placeholder, for lists. */
export function noteTitle(title: string, content: string): string {
  const first = (title.trim() || content.trim().split('\n')[0] || '').trim()
  return first || 'Untitled note'
}
