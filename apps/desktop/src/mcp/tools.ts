import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { APP_NAME } from '@undertone/core/defaults'
import { formatTranscript } from '@undertone/core/meetings'
import type { MeetingSpeaker } from '@undertone/core/types'
import type { Database } from '../main/store/database'

type Reader = Pick<Database, 'listMeetings' | 'getMeetingDetail' | 'listTodos' | 'listNotes'> & Partial<Pick<Database, 'listSpeakers'>>

const text = (value: string): { content: { type: 'text'; text: string }[] } => ({ content: [{ type: 'text', text: value }] })

const day = (time: number): string => new Date(time).toISOString().slice(0, 10)

/** The voices told apart in a meeting, by name, with unconfirmed suggestions marked. */
function speakerNames(speakers: readonly MeetingSpeaker[]): string[] {
  return [...new Set(speakers.map((speaker) => (speaker.nameSource === 'suggested' ? `${speaker.displayName} (suggested)` : speaker.displayName)))]
}

/**
 * The tools other assistants get: read-only access to meeting notes, transcripts, to-dos and
 * scratchpad notes. Nothing here can change or delete anything.
 */
export function createNotesServer(db: Reader, version: string): McpServer {
  const server = new McpServer({ name: APP_NAME.toLowerCase(), version })

  server.registerTool(
    'search_meetings',
    {
      title: 'Search meetings',
      description:
        "Find meetings by words in their title, notes, transcript or the names of the people who spoke. With no query, lists the most recent meetings. Returns ids to pass to get_meeting.",
      inputSchema: {
        query: z.string().optional().describe('Words to look for. Every word must appear, matched by prefix.'),
        limit: z.number().int().min(1).max(50).optional().describe('How many to return. Defaults to 10.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ query, limit }) => {
      const meetings = db.listMeetings({ search: query ?? '' }).slice(0, limit ?? 10)
      if (meetings.length === 0) return text(query ? `No meetings match "${query}".` : 'There are no meetings yet.')
      return text(
        meetings
          .map((meeting) => {
            const people = meeting.participants.length > 0 ? ` | with ${meeting.participants.join(', ')}` : ''
            const voices = speakerNames(db.listSpeakers?.(meeting.id) ?? [])
            const spoke = voices.length > 0 ? ` | speakers: ${voices.join(', ')}` : ''
            return `- ${meeting.title} | ${day(meeting.startedAt)}${people}${spoke} | id: ${meeting.id}`
          })
          .join('\n'),
      )
    },
  )

  server.registerTool(
    'get_meeting',
    {
      title: 'Read a meeting',
      description: "Returns one meeting's notes and action items, and optionally its full transcript.",
      inputSchema: {
        id: z.string().describe('A meeting id from search_meetings.'),
        include_transcript: z
          .boolean()
          .optional()
          .describe('Also return the transcript. It can be long; ask for it only when the notes are not enough.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ id, include_transcript }) => {
      const meeting = db.getMeetingDetail(id)
      if (!meeting) return { ...text(`There is no meeting with id ${id}.`), isError: true }
      const parts = [`# ${meeting.title}`, `Date: ${day(meeting.startedAt)}`]
      if (meeting.participants.length > 0) parts.push(`Participants: ${meeting.participants.join(', ')}`)
      const voices = speakerNames(meeting.speakers ?? [])
      if (voices.length > 0) parts.push(`Speakers: ${voices.join(', ')}`)
      parts.push(meeting.summary.trim() || '(No notes were written for this meeting.)')
      if (meeting.todos.length > 0) {
        const items = meeting.todos.map((todo) => `- [${todo.done ? 'x' : ' '}] ${todo.owner ? `${todo.owner}: ` : ''}${todo.text}`)
        parts.push(`## Action items\n${items.join('\n')}`)
      }
      if (meeting.userNotes.trim()) parts.push(`## The user's own notes\n${meeting.userNotes.trim()}`)
      if (include_transcript) {
        parts.push(`## Transcript\n${meeting.segments.length > 0 ? formatTranscript(meeting.segments, meeting.speakers) : '(No transcript.)'}`)
      }
      return text(parts.join('\n\n'))
    },
  )

  server.registerTool(
    'list_todos',
    {
      title: 'List to-dos',
      description: 'Lists action items, including the ones extracted from meetings.',
      inputSchema: {
        status: z.enum(['open', 'done', 'all']).optional().describe('Which to include. Defaults to open.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ status }) => {
      const wanted = status ?? 'open'
      const todos = db.listTodos().filter((todo) => wanted === 'all' || todo.done === (wanted === 'done'))
      if (todos.length === 0) return text(`There are no ${wanted === 'all' ? '' : `${wanted} `}to-dos.`)
      return text(
        todos
          .map((todo) => {
            const source = todo.meetingTitle ? ` (from "${todo.meetingTitle}")` : ''
            return `- [${todo.done ? 'x' : ' '}] ${todo.owner ? `${todo.owner}: ` : ''}${todo.text}${source}`
          })
          .join('\n'),
      )
    },
  )

  server.registerTool(
    'list_notes',
    {
      title: 'Read scratchpad notes',
      description: "Returns the user's free-form notes, newest first.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('How many to return. Defaults to 10.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ limit }) => {
      const notes = db.listNotes().slice(0, limit ?? 10)
      if (notes.length === 0) return text('There are no notes yet.')
      return text(notes.map((note) => `# ${note.title || 'Untitled'} (${day(note.updatedAt)})\n\n${note.content.trim()}`).join('\n\n---\n\n'))
    },
  )

  return server
}
