import type { ChatMessage, Meeting } from '@undertone/core/types'
import type { ChatTurn, LanguageModel } from '@undertone/core/providers'
import type { Database } from '../store/database'
import { buildLibraryChatSystem, buildMeetingChatSystem } from '@undertone/core/meetings'

export interface ChatDeps {
  db: Pick<Database, 'listChat' | 'addChat' | 'getMeetingDetail' | 'listMeetings' | 'rankMeetings'>
  languageModel(): LanguageModel | null
}

/** The thread that spans every meeting; all others are `meeting:<id>`. */
export const LIBRARY_THREAD = 'all'
/** How many meetings' notes are handed to the model for a question across all of them. */
const LIBRARY_SIZE = 12
/** Earlier turns beyond this add cost without helping the model follow the conversation. */
const MAX_HISTORY = 20

/** The meetings worth showing the model for `question`: the best matches first, topped up with the newest. */
function relevantMeetings(question: string, db: ChatDeps['db']): Meeting[] {
  const picked = new Map<string, Meeting>()
  const all = db.listMeetings()
  const byId = new Map(all.map((meeting) => [meeting.id, meeting]))
  for (const id of db.rankMeetings(question, LIBRARY_SIZE)) {
    const meeting = byId.get(id)
    if (meeting) picked.set(id, meeting)
  }
  for (const meeting of [...all].sort((a, b) => b.startedAt - a.startedAt)) {
    if (picked.size >= LIBRARY_SIZE) break
    picked.set(meeting.id, meeting)
  }
  return [...picked.values()]
}

/** Records the question, asks the model with the right material in hand, and records its answer. */
export async function askQuestion(threadId: string, text: string, deps: ChatDeps): Promise<ChatMessage> {
  const question = text.trim()
  if (!question) throw new Error('Type a question first')
  const model = deps.languageModel()
  if (!model) throw new Error('Asking questions needs a cleanup model. Turn it on for meetings in Settings.')

  let system: string
  if (threadId === LIBRARY_THREAD) {
    system = buildLibraryChatSystem(relevantMeetings(question, deps.db))
  } else {
    const meeting = deps.db.getMeetingDetail(threadId.replace(/^meeting:/, ''))
    if (!meeting) throw new Error('That meeting no longer exists')
    system = buildMeetingChatSystem(meeting)
  }

  const history: ChatTurn[] = deps.db
    .listChat(threadId)
    .slice(-MAX_HISTORY)
    .map((message) => ({ role: message.role, content: message.content }))
  // The API requires the conversation to open with the user.
  while (history[0]?.role === 'assistant') history.shift()

  deps.db.addChat({ threadId, role: 'user', content: question })
  const answer = await model.chat(system, [...history, { role: 'user', content: question }], {
    effort: 'medium',
    timeoutMs: 120_000,
  })
  return deps.db.addChat({ threadId, role: 'assistant', content: answer.trim() || '(No answer was returned.)' })
}
