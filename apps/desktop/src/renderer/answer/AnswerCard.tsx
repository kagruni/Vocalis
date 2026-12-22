import { useEffect, useState } from 'react'
import type { Answer } from '@undertone/core/types'
import { Markdown } from '../hub/Markdown'
import { bridge } from '../shared/bridge'

/** The reply to a spoken question about the screen. Stays up until dismissed. */
export function AnswerCard() {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    void bridge.invoke('answer:get').then(setAnswer)
    return bridge.on('answer:changed', (next) => {
      setAnswer(next)
      setCopied(false)
    })
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') void bridge.invoke('answer:close')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!answer) return null
  return (
    <div className="answer-card">
      <header>
        <span className="answer-question">{answer.question}</span>
        <button
          type="button"
          onClick={() => {
            void bridge.invoke('clipboard:write', answer.answer)
            setCopied(true)
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" onClick={() => void bridge.invoke('answer:close')}>
          Close
        </button>
      </header>
      <div className="answer-body">
        <Markdown source={answer.answer} />
      </div>
    </div>
  )
}
