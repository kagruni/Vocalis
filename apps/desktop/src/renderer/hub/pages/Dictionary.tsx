import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { DictionaryEntry } from '@undertone/core/types'
import { bridge } from '../../shared/bridge'
import { Empty, Icon, IconButton, Page } from '../components'

interface Draft {
  id?: string
  phrase: string
  replaceWith: string
  isRule: boolean
}

const BLANK: Draft = { phrase: '', replaceWith: '', isRule: false }

export function Dictionary() {
  const [entries, setEntries] = useState<DictionaryEntry[]>([])
  const [draft, setDraft] = useState<Draft>(BLANK)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => void bridge.invoke('dictionary:list').then(setEntries), [])
  useEffect(load, [load])

  const save = (event: FormEvent): void => {
    event.preventDefault()
    bridge
      .invoke('dictionary:save', {
        id: draft.id,
        phrase: draft.phrase,
        replaceWith: draft.isRule ? draft.replaceWith : null,
      })
      .then(() => {
        setDraft(BLANK)
        setError(null)
        load()
      })
      .catch((failure: Error) => setError(failure.message))
  }

  const edit = (entry: DictionaryEntry): void => {
    setError(null)
    setDraft({
      id: entry.id,
      phrase: entry.phrase,
      replaceWith: entry.replaceWith ?? '',
      isRule: entry.replaceWith !== null,
    })
  }

  return (
    <Page
      title="Dictionary"
      lead="Teach it your names, jargon and acronyms so they come out spelled right. Add a replacement for words it keeps mishearing."
    >
      <form className="card form" onSubmit={save}>
        <div className="form-grid">
          <label className="field">
            <span>{draft.isRule ? 'When it hears' : 'Word or phrase'}</span>
            <input
              value={draft.phrase}
              onChange={(event) => setDraft({ ...draft, phrase: event.target.value })}
              placeholder={draft.isRule ? 'cube control' : 'Kubernetes'}
              spellCheck={false}
            />
          </label>
          {draft.isRule && (
            <label className="field">
              <span>Write</span>
              <input
                value={draft.replaceWith}
                onChange={(event) => setDraft({ ...draft, replaceWith: event.target.value })}
                placeholder="kubectl"
                spellCheck={false}
              />
            </label>
          )}
        </div>
        <div className="form-footer">
          <label className="check">
            <input
              type="checkbox"
              checked={draft.isRule}
              onChange={(event) => setDraft({ ...draft, isRule: event.target.checked })}
            />
            Replace it with something else
          </label>
          <span className="spacer" />
          {error && <span className="form-error">{error}</span>}
          {draft.id && (
            <button type="button" className="button is-quiet" onClick={() => setDraft(BLANK)}>
              Cancel
            </button>
          )}
          <button type="submit" className="button is-primary" disabled={!draft.phrase.trim() || (draft.isRule && !draft.replaceWith.trim())}>
            {draft.id ? 'Save' : 'Add'}
          </button>
        </div>
      </form>

      {entries.length === 0 ? (
        <Empty title="Your dictionary is empty">Add the words a speech model would not know how to spell.</Empty>
      ) : (
        <div className="card list">
          {entries.map((entry) => (
            <div key={entry.id} className="list-item">
              <button type="button" className="list-main" onClick={() => edit(entry)}>
                <span className="term">{entry.phrase}</span>
                {entry.replaceWith !== null && (
                  <>
                    <span className="arrow">→</span>
                    <span className="term">{entry.replaceWith}</span>
                  </>
                )}
              </button>
              <IconButton
                icon="trash"
                label="Delete"
                danger
                onClick={() => void bridge.invoke('dictionary:delete', entry.id).then(load)}
              />
            </div>
          ))}
        </div>
      )}
      <p className="footnote">
        <Icon name="book" /> {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
      </p>
    </Page>
  )
}
