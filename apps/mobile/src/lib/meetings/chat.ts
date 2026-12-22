import { buildLibraryChatSystem, buildMeetingChatSystem, buildRoomChatSystem } from '@undertone/core/meetings'
import type { ChatTurn, LanguageModel } from '@undertone/core/providers'
import type { ChatMessage, Meeting } from '@undertone/core/types'
import type { MeetingStore } from '../db/meetings'

// Ask: questions about one meeting (its notes and whole transcript) or about all of them (the
// notes of the meetings most likely to matter). The desktop app's chat (apps/desktop/src/main/
// meetings/chat.ts) is the model; the threads are stored the same way, in `chat_messages`.

export type ChatStore = Pick<MeetingStore, 'listChat' | 'addChat' | 'getMeetingDetail' | 'listMeetings' | 'rankMeetings'>

/** The thread that spans every meeting; all others are `meeting:<id>`. */
export const LIBRARY_THREAD = 'all'
export const meetingThread = (meetingId: string): string => `meeting:${meetingId}`

/** How many meetings' notes are handed to the model for a question across all of them. */
const LIBRARY_SIZE = 12
/** Earlier turns beyond this add cost without helping the model follow the conversation. */
const MAX_HISTORY = 20
const ANSWER_TIMEOUT_MS = 120_000

/** The meetings worth showing the model for `question`: the best matches first, topped up with the newest. */
export async function relevantMeetings(question: string, store: Pick<ChatStore, 'listMeetings' | 'rankMeetings'>): Promise<Meeting[]> {
  const all = (await store.listMeetings()).filter((meeting) => meeting.status === 'ready' || meeting.status === 'failed')
  const byId = new Map(all.map((meeting) => [meeting.id, meeting]))
  const picked = new Map<string, Meeting>()
  for (const id of await store.rankMeetings(question, LIBRARY_SIZE)) {
    const meeting = byId.get(id)
    if (meeting) picked.set(id, meeting)
  }
  for (const meeting of [...all].sort((a, b) => b.startedAt - a.startedAt)) {
    if (picked.size >= LIBRARY_SIZE) break
    picked.set(meeting.id, meeting)
  }
  return [...picked.values()]
}

/** Asks the model with the right material in hand, then records the question and its answer. */
export async function askQuestion(
  threadId: string,
  text: string,
  deps: { store: ChatStore; languageModel(): LanguageModel | null; signal?: AbortSignal },
): Promise<ChatMessage> {
  const question = text.trim()
  if (!question) throw new Error('Type a question first')
  const model = deps.languageModel()
  if (!model) throw new Error('Asking questions needs a cleanup model. Turn it on in Settings.')

  let system: string
  if (threadId === LIBRARY_THREAD) {
    system = buildLibraryChatSystem(await relevantMeetings(question, deps.store))
  } else {
    const meeting = await deps.store.getMeetingDetail(threadId.replace(/^meeting:/, ''))
    if (!meeting) throw new Error('That meeting no longer exists')
    // A meeting recorded on the phone is one microphone, with no "Me" and "Others"; an import
    // (Granola's "Me"/"Them", an Otter or WebVTT file's names) keeps the speakers it came with.
    system = meeting.importSource ? buildMeetingChatSystem(meeting) : buildRoomChatSystem(meeting)
  }

  const history: ChatTurn[] = (await deps.store.listChat(threadId)).slice(-MAX_HISTORY).map((message) => ({ role: message.role, content: message.content }))
  // The API requires the conversation to open with the user, and to alternate.
  while (history[0]?.role === 'assistant') history.shift()
  while (history.at(-1)?.role === 'user') history.pop()

  const answer = await model.chat(system, [...history, { role: 'user', content: question }], {
    effort: 'medium',
    timeoutMs: ANSWER_TIMEOUT_MS,
    signal: deps.signal,
  })
  // Kept together, once answered: a question that failed is offered again rather than left dangling.
  await deps.store.addChat({ threadId, role: 'user', content: question })
  return deps.store.addChat({ threadId, role: 'assistant', content: answer.trim() || '(No answer was returned.)' })
}
