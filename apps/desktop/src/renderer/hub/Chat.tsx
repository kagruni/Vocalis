import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { ChatMessage } from '@undertone/core/types'
import { bridge } from '../shared/bridge'
import { Icon } from './components'
import { Markdown } from './Markdown'

interface Props {
  /** `meeting:<id>` for one meeting, `all` for every meeting. */
  threadId: string
  placeholder: string
  /** Starter questions offered while the thread is empty. */
  suggestions: string[]
}

/** A question-and-answer thread over meeting notes. The conversation is stored, so it is still there next time. */
export function Chat({ threadId, placeholder, suggestions }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  /** The question currently waiting for an answer. */
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = useCallback(() => void bridge.invoke('chat:list', threadId).then(setMessages), [threadId])
  useEffect(() => {
    setMessages([])
    setPending(null)
    setError(null)
    load()
  }, [load])
  useEffect(() => {
    // Newer browsers return a promise from scrolling, which an effect must not hand back to React.
    void end.current?.scrollIntoView({ block: 'end' })
  }, [messages, pending])

  const ask = (question: string): void => {
    const text = question.trim()
    if (!text || pending !== null) return
    setDraft('')
    setError(null)
    setPending(text)
    bridge
      .invoke('chat:send', threadId, text)
      .catch((failure: Error) => setError(failure.message))
      .finally(() => {
        setPending(null)
        load()
      })
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    ask(draft)
  }

  // While waiting, the question is shown from local state; once stored it arrives with the reload.
  const awaitingStore = pending !== null && messages.at(-1)?.content !== pending
  const empty = messages.length === 0 && pending === null

  return (
    <div className="chat">
      <div className="chat-thread">
        {empty && (
          <div className="chat-start">
            {suggestions.map((suggestion) => (
              <button key={suggestion} type="button" className="chat-suggestion" onClick={() => ask(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} className={`chat-message is-${message.role}`}>
            {message.role === 'assistant' ? <Markdown source={message.content} /> : message.content}
          </div>
        ))}
        {awaitingStore && <div className="chat-message is-user">{pending}</div>}
        {pending !== null && <div className="chat-message is-assistant is-pending">Thinking…</div>}
        {error && <div className="notice is-bad">{error}</div>}
        <div ref={end} />
      </div>
      <form className="chat-form" onSubmit={submit}>
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={placeholder} />
        <button type="submit" className="button is-primary" disabled={!draft.trim() || pending !== null}>
          <Icon name="send" />
          Ask
        </button>
        {messages.length > 0 && (
          <button
            type="button"
            className="button is-quiet"
            onClick={() => void bridge.invoke('chat:clear', threadId).then(load)}
          >
            Clear
          </button>
        )}
      </form>
    </div>
  )
}
