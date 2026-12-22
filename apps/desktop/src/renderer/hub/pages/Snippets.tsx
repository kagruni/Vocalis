import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Snippet } from '@undertone/core/types'
import { bridge } from '../../shared/bridge'
import { Empty, IconButton, Page } from '../components'

interface Draft {
  id?: string
  trigger: string
  expansion: string
}

const BLANK: Draft = { trigger: '', expansion: '' }

export function Snippets() {
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [draft, setDraft] = useState<Draft>(BLANK)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => void bridge.invoke('snippets:list').then(setSnippets), [])
  useEffect(load, [load])

  const save = (event: FormEvent): void => {
    event.preventDefault()
    bridge
      .invoke('snippets:save', draft)
      .then(() => {
        setDraft(BLANK)
        setError(null)
        load()
      })
      .catch((failure: Error) => setError(failure.message))
  }

  return (
    <Page
      title="Snippets"
      lead="Say a short cue and get a longer piece of text: an address, a sign-off, a link, a canned reply."
    >
      <form className="card form" onSubmit={save}>
        <label className="field">
          <span>When I say</span>
          <input
            value={draft.trigger}
            onChange={(event) => setDraft({ ...draft, trigger: event.target.value })}
            placeholder="my calendar link"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>Insert</span>
          <textarea
            rows={3}
            value={draft.expansion}
            onChange={(event) => setDraft({ ...draft, expansion: event.target.value })}
            placeholder="https://example.com/book-a-call"
            spellCheck={false}
          />
        </label>
        <div className="form-footer">
          <span className="spacer" />
          {error && <span className="form-error">{error}</span>}
          {draft.id && (
            <button type="button" className="button is-quiet" onClick={() => setDraft(BLANK)}>
              Cancel
            </button>
          )}
          <button type="submit" className="button is-primary" disabled={!draft.trigger.trim() || !draft.expansion.trim()}>
            {draft.id ? 'Save' : 'Add'}
          </button>
        </div>
      </form>

      {snippets.length === 0 ? (
        <Empty title="No snippets yet">Anything you find yourself dictating over and over belongs here.</Empty>
      ) : (
        <div className="card list">
          {snippets.map((snippet) => (
            <div key={snippet.id} className="list-item is-tall">
              <button
                type="button"
                className="list-main is-stacked"
                onClick={() => {
                  setError(null)
                  setDraft({ id: snippet.id, trigger: snippet.trigger, expansion: snippet.expansion })
                }}
              >
                <span className="term">“{snippet.trigger}”</span>
                <span className="expansion">{snippet.expansion}</span>
              </button>
              <IconButton
                icon="trash"
                label="Delete"
                danger
                onClick={() => void bridge.invoke('snippets:delete', snippet.id).then(load)}
              />
            </div>
          ))}
        </div>
      )}
    </Page>
  )
}
