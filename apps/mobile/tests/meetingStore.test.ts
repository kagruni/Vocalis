import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repository } from '../src/lib/db/repository'
import { nodeDriver } from './nodeDriver'

const NOW = new Date(2026, 11, 2, 9, 0, 0).getTime()

let driver: ReturnType<typeof nodeDriver>
let repository: Repository
let clock = NOW

beforeEach(async () => {
  driver = nodeDriver()
  clock = NOW
  repository = await Repository.open(driver, { newId: randomUUID, now: () => clock++ })
})
afterEach(() => driver.close())

describe('the meeting store', () => {
  it('keeps meetings, their transcript in time order, and finds them by any word', async () => {
    const store = repository.meetings
    const meeting = await store.createMeeting({ title: 'Roof visit', startedAt: NOW, calendarEventId: 'e1', participants: ['Ana'] })
    expect(meeting).toMatchObject({ status: 'recording', participants: ['Ana'], calendarEventId: 'e1', endedAt: null, pinned: false })
    const late = await store.addSegment(meeting.id, { speaker: 'me', startMs: 5000, endMs: 6000, text: 'scaffolding on Tuesday', speakerId: null })
    const early = await store.addSegment(meeting.id, { speaker: 'me', startMs: 1000, endMs: 2000, text: 'the gutter leaks', speakerId: null })
    expect(late.id).not.toBe(early.id)
    expect((await store.listSegments(meeting.id)).map((segment) => segment.text)).toEqual(['the gutter leaks', 'scaffolding on Tuesday'])

    await store.updateMeeting(meeting.id, { status: 'ready', summary: 'Quote expected Friday', endedAt: NOW + 60_000 })
    const other = await store.createMeeting({ title: 'Budget', startedAt: NOW + 1 })
    expect((await store.listMeetings()).map((item) => item.id)).toEqual([other.id, meeting.id])
    expect((await store.listMeetings({ search: 'scaffold' })).map((item) => item.id)).toEqual([meeting.id])
    expect((await store.listMeetings({ search: 'friday' })).map((item) => item.id)).toEqual([meeting.id])
    expect((await store.listMeetings({ statuses: ['recording'] })).map((item) => item.id)).toEqual([other.id])

    await store.clearSegments(meeting.id)
    expect(await store.listSegments(meeting.id)).toEqual([])
    await store.deleteMeeting(meeting.id)
    expect(await store.getMeetingDetail(meeting.id)).toBeNull()
    expect(await store.listMeetings({ search: 'friday' })).toEqual([])
  })

  it('replaces generated action items but keeps the ones already done', async () => {
    const store = repository.meetings
    const meeting = await store.createMeeting({ title: 'Plan', startedAt: NOW })
    await store.replaceMeetingTodos(meeting.id, [
      { text: 'send the quote', owner: 'Ana' },
      { text: '  ', owner: null },
      { text: 'book scaffolding', owner: 'Me' },
    ])
    let todos = await store.listTodos({ meetingId: meeting.id })
    expect(todos.map((todo) => todo.text).sort()).toEqual(['book scaffolding', 'send the quote'])
    const quote = todos.find((todo) => todo.text === 'send the quote')
    await store.saveTodo({ id: quote?.id, text: 'send the quote', done: true })

    await store.replaceMeetingTodos(meeting.id, [{ text: 'order tiles', owner: null }])
    todos = await store.listTodos({ meetingId: meeting.id })
    expect(todos.map((todo) => [todo.text, todo.done])).toEqual([
      ['order tiles', false],
      ['send the quote', true],
    ])
    expect(todos[0]?.meetingTitle).toBe('Plan')
    // The user's own to-dos sit alongside.
    const own = await store.saveTodo({ text: 'call the bank' })
    expect(own).toMatchObject({ meetingId: null, done: false, completedAt: null })
    expect((await store.listTodos()).map((todo) => todo.text)).toContain('call the bank')
    await store.deleteTodo(own.id)
    await expect(store.saveTodo({ text: '  ' })).rejects.toThrow('Write what needs doing')
  })

  it('remembers invited people once, by email', async () => {
    const store = repository.meetings
    const first = await store.savePerson({ name: 'Ana Kovac', email: 'Ana@Example.com' })
    const again = await store.savePerson({ name: 'Ana', email: 'ana@example.com' })
    expect(again.id).toBe(first.id)
    const byName = await store.savePerson({ name: 'Jo' })
    expect((await store.savePerson({ name: 'jo' })).id).toBe(byName.id)
  })
})
