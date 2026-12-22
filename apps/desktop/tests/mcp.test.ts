import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/main/store/database'
import { createNotesServer } from '../src/mcp/tools'

let db: Database
let client: Client
let meetingId: string

/** Calls a tool the way another assistant would and returns the text it gets back. */
async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args })
  const content = result.content as { type: string; text: string }[]
  return { text: content.map((part) => part.text).join('\n'), isError: result.isError === true }
}

beforeEach(async () => {
  db = new Database(':memory:')
  const meeting = db.createMeeting({ title: 'Launch sync', startedAt: Date.UTC(2026, 5, 15, 9), participants: ['Priya'] })
  meetingId = meeting.id
  db.updateMeeting(meetingId, { summary: 'We agreed to ship Thursday.', userNotes: 'watch the budget', status: 'ready' })
  db.addSegment(meetingId, { speaker: 'others', startMs: 65_000, endMs: 70_000, text: 'Thursday works.' })
  db.indexMeeting(meetingId)
  db.replaceMeetingTodos(meetingId, [{ text: 'Send the release notes', owner: 'Me' }])
  db.saveTodo({ text: 'Buy stamps', done: true })
  db.saveNote({ title: 'Ideas', content: 'A weekly digest.' })

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createNotesServer(db, '1.2.3').connect(serverSide)
  client = new Client({ name: 'test-client', version: '0.0.0' })
  await client.connect(clientSide)
})

afterEach(async () => {
  await client.close()
  db.close()
})

describe('notes server', () => {
  it('advertises read-only tools', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual(['get_meeting', 'list_notes', 'list_todos', 'search_meetings'])
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true)
    expect(client.getServerVersion()).toMatchObject({ name: 'vocalis', version: '1.2.3' })
  })

  it('searches meetings and lists recent ones', async () => {
    const recent = await call('search_meetings')
    expect(recent.text).toBe(`- Launch sync | 2026-06-15 | with Priya | id: ${meetingId}`)
    expect((await call('search_meetings', { query: 'thursd' })).text).toContain(meetingId)
    expect((await call('search_meetings', { query: 'nonexistent' })).text).toBe('No meetings match "nonexistent".')
  })

  it('returns a meeting, with the transcript only on request', async () => {
    const notes = await call('get_meeting', { id: meetingId })
    expect(notes.text).toContain('# Launch sync')
    expect(notes.text).toContain('We agreed to ship Thursday.')
    expect(notes.text).toContain('- [ ] Me: Send the release notes')
    expect(notes.text).toContain('watch the budget')
    expect(notes.text).not.toContain('Thursday works.')

    const full = await call('get_meeting', { id: meetingId, include_transcript: true })
    expect(full.text).toContain('[01:05] Others: Thursday works.')

    const missing = await call('get_meeting', { id: 'nope' })
    expect(missing).toEqual({ text: 'There is no meeting with id nope.', isError: true })
  })

  it('lists to-dos by status', async () => {
    expect((await call('list_todos')).text).toBe('- [ ] Me: Send the release notes (from "Launch sync")')
    expect((await call('list_todos', { status: 'done' })).text).toBe('- [x] Buy stamps')
    expect((await call('list_todos', { status: 'all' })).text.split('\n')).toHaveLength(2)
  })

  it('returns scratchpad notes', async () => {
    const notes = await call('list_notes')
    expect(notes.text).toContain('# Ideas')
    expect(notes.text).toContain('A weekly digest.')
  })

  it('rejects arguments that do not fit', async () => {
    const result = await call('list_todos', { status: 'everything' }).catch((error: Error) => ({ text: error.message, isError: true }))
    expect(result.isError).toBe(true)
  })
})
