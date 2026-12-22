import { meetingToMarkdown } from '@undertone/core/meetings'
import type { MeetingDetail } from '@undertone/core/types'

// A meeting as Markdown, for the share sheet. A meeting recorded on the phone gets the
// one-microphone transcript (a line names its speaker only once voices are told apart, never "Me"
// or "Others"); an import keeps the speakers it came with, Granola's "Me" and "Them" included.

export function meetingMarkdown(meeting: MeetingDetail): string {
  return meetingToMarkdown(meeting, { room: !meeting.importSource })
}

/** A file name for the export: the title without characters file systems refuse, and the date. */
export function markdownFileName(meeting: Pick<MeetingDetail, 'title' | 'startedAt'>): string {
  const date = new Date(meeting.startedAt)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const title = meeting.title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim()
  return `${title || 'Meeting'} ${day}.md`
}
