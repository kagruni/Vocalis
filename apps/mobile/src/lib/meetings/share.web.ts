import type { MeetingDetail } from '@undertone/core/types'
import { markdownFileName, meetingMarkdown } from './export'

/** The web preview downloads the Markdown instead of opening a share sheet. */
export async function shareMeetingMarkdown(meeting: MeetingDetail): Promise<void> {
  const blob = new Blob([meetingMarkdown(meeting)], { type: 'text/markdown' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = markdownFileName(meeting)
  link.click()
  URL.revokeObjectURL(link.href)
}

/** Nothing is kept on the web: the download is the browser's. */
export function removeSharedMarkdown(_meetingId?: string): void {}
