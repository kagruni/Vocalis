import { SKIP_REASON_LABELS, type ImportSkip, type ImportSkipReason } from './types'
import type { MeetingImportSource } from '../../types'

/** What an import did, for the summary shown afterwards. */
export interface ImportResult {
  source: MeetingImportSource
  imported: number
  /** Already imported before, so left alone. */
  existing: number
  skipped: ImportSkip[]
  /** The newest meeting that was imported (or found), to open afterwards. */
  firstMeetingId: string | null
}

/** "41 imported, 3 already here, 1 skipped (no date)". */
export function describeImportResult(result: Pick<ImportResult, 'imported' | 'existing' | 'skipped'>): string {
  const parts = [`${result.imported} imported`]
  if (result.existing > 0) parts.push(`${result.existing} already here`)
  if (result.skipped.length > 0) {
    const counts = new Map<ImportSkipReason, number>()
    for (const skip of result.skipped) counts.set(skip.reason, (counts.get(skip.reason) ?? 0) + 1)
    const reasons = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => (counts.size > 1 ? `${count} ${SKIP_REASON_LABELS[reason]}` : SKIP_REASON_LABELS[reason]))
    parts.push(`${result.skipped.length} skipped (${reasons.join(', ')})`)
  }
  return parts.join(', ')
}
