import { useState } from 'react'
import type { CleanupSecretId, SecretSource, SecretStatus, TranscriptionSecretId } from '@undertone/core/types'
import { bridge } from '../../../shared/bridge'

/**
 * An API key setting. The key itself never comes back to the page, so a saved key is shown as
 * a clear status with Replace and Remove; a key picked up from an environment variable says so;
 * without one, the field asks for it.
 */
export function SecretField({
  id,
  source,
  envHint,
  service,
  onSaved,
}: {
  id: CleanupSecretId | TranscriptionSecretId
  source: SecretSource | undefined
  /** The environment variable that would be used if nothing is saved here. */
  envHint: string | null
  /** Who the key is for, e.g. "Groq", for the field's wording. */
  service?: string
  onSaved(status: SecretStatus): void
}) {
  const [editing, setEditing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [draft, setDraft] = useState('')

  const save = (value: string | null): void => {
    void bridge.invoke('secrets:set', id, value).then((status) => {
      setDraft('')
      setEditing(false)
      setConfirmRemove(false)
      onSaved(status)
    })
  }
  const cancel = (): void => {
    setDraft('')
    setEditing(false)
  }

  if (source === 'stored' && !editing) {
    if (confirmRemove) {
      return (
        <span className="secret">
          <span className="secret-question">Remove this key?</span>
          <button type="button" className="button is-danger" onClick={() => save(null)}>
            Remove
          </button>
          <button type="button" className="button is-quiet" onClick={() => setConfirmRemove(false)}>
            Keep
          </button>
        </span>
      )
    }
    return (
      <span className="secret">
        <span className="secret-status is-saved" role="status">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Key saved
        </span>
        <button type="button" className="button is-quiet" onClick={() => setEditing(true)}>
          Replace
        </button>
        <button type="button" className="button is-quiet" onClick={() => setConfirmRemove(true)}>
          Remove
        </button>
      </span>
    )
  }

  if (source === 'environment' && !editing) {
    return (
      <span className="secret">
        <span className="secret-status is-env" role="status" title="Found in the environment Vocalis was started from">
          Using {envHint ?? 'the speech-to-text key'}
        </span>
        <button type="button" className="button is-quiet" onClick={() => setEditing(true)}>
          Use a different key
        </button>
      </span>
    )
  }

  if (source === 'reused' && !editing) {
    return (
      <span className="secret">
        <span className="secret-status is-env" role="status">
          Using the speech-to-text key for this provider
        </span>
        <button type="button" className="button is-quiet" onClick={() => setEditing(true)}>
          Use a different key
        </button>
      </span>
    )
  }

  const replacing = editing && source !== 'none' && source !== undefined
  return (
    <span className="secret">
      <input
        type="password"
        className="text-setting"
        value={draft}
        placeholder={replacing ? 'Paste the new key' : service ? `Paste your ${service} key` : 'Paste a key'}
        aria-label={service ? `${service} API key` : 'API key'}
        autoComplete="off"
        spellCheck={false}
        autoFocus={editing}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && draft.trim()) save(draft.trim())
          if (event.key === 'Escape' && editing) cancel()
        }}
      />
      <button type="button" className="button is-primary" disabled={!draft.trim()} onClick={() => save(draft.trim())}>
        Save
      </button>
      {editing && (
        <button type="button" className="button is-quiet" onClick={cancel}>
          Cancel
        </button>
      )}
    </span>
  )
}
