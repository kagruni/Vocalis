import { useEffect, useState } from 'react'
import type { HistoryEntry } from '@undertone/core/types'
import type { HistoryRetryResult } from '@shared/types'
import { bridge } from '../../shared/bridge'
import { Icon } from '../components'
import './failedDictation.css'

/** How long a failed recording is kept for a retry; matches PENDING_RETENTION_MS in the main process. */
const KEPT_DAYS = 7

/** The failed dictations being retried right now, whether the user asked or it happened by itself. */
export function useRetrying(): Set<string> {
  const [ids, setIds] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    void bridge.invoke('history:retrying').then((list) => setIds(new Set(list)))
    return bridge.on('history:retrying', (list) => setIds(new Set(list)))
  }, [])
  return ids
}

/**
 * The body of a history entry whose recording could not be transcribed: why, and Retry or
 * Discard. A retry that works turns the entry into an ordinary one, which is never pasted.
 */
export function FailedDictation({
  entry,
  retrying,
  onRecovered,
}: {
  entry: HistoryEntry
  retrying: boolean
  /** A retry the user asked for produced this text. */
  onRecovered(text: string): void
}) {
  const [problem, setProblem] = useState<string | null>(null)
  const [asked, setAsked] = useState(false)
  const busy = retrying || asked
  const canRetry = !!entry.audioPath

  const retry = (): void => {
    setAsked(true)
    setProblem(null)
    void bridge
      .invoke('history:retry', entry.id)
      .then((result: HistoryRetryResult) => {
        if (result.ok) onRecovered(result.text)
        // A failure is usually written into the entry itself; this covers the rest.
        else if (result.message !== entry.warning) setProblem(result.message)
      })
      .catch((error: unknown) => setProblem(error instanceof Error ? error.message : 'The retry failed'))
      .finally(() => setAsked(false))
  }

  const keptUntil = new Date(entry.createdAt + KEPT_DAYS * 86_400_000).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })

  return (
    <div className="failed-dictation">
      <div className="failed-reason">{problem ?? entry.warning ?? 'The transcription failed.'}</div>
      <div className="failed-actions">
        {busy ? (
          <span className="failed-busy">
            <span className="spinner" aria-hidden="true" /> Retrying…
          </span>
        ) : (
          canRetry && (
            <button type="button" className="button" onClick={retry}>
              <Icon name="refresh" /> Retry
            </button>
          )
        )}
        <button type="button" className="button is-quiet" disabled={busy} onClick={() => void bridge.invoke('history:delete', entry.id)}>
          Discard
        </button>
        {canRetry && <span className="failed-kept">Recording kept until {keptUntil}</span>}
      </div>
    </div>
  )
}
