import { useEffect, useRef, useState, type ReactNode } from 'react'
import { describeImportResult, type ImportResult } from '@undertone/core/meetings'
import type { AppInfo, ImportChoice } from '@shared/types'
import { bridge } from '../shared/bridge'
import { Icon } from './components'

/** The three kinds of import offered in the menu. */
type ImportKind = 'granola' | 'otter' | 'file'

const MENU: { kind: ImportKind; label: string; detail: string }[] = [
  { kind: 'granola', label: 'From Granola (CSV export)…', detail: 'Notes, your own notes and transcripts' },
  { kind: 'otter', label: 'From Otter (zip or folder)…', detail: 'Transcripts with speaker names, and summaries' },
  { kind: 'file', label: 'From a file (.vtt, .srt, .txt, .md)…', detail: 'One transcript or notes document' },
]

const SOURCE_NAMES: Record<ImportResult['source'], string> = { granola: 'Granola', otter: 'Otter', file: 'File' }

/** The import button and its menu. Picking an entry explains how to get the export first. */
export function ImportMenu({ onPick }: { onPick(kind: ImportKind): void }) {
  // Where the menu opens, in window coordinates: the list column clips anything that overflows it.
  const [open, setOpen] = useState<{ top: number; left: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent | KeyboardEvent): void => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) setOpen(null)
    }
    const dismiss = (): void => setOpen(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('resize', dismiss)
    }
  }, [open])

  return (
    <div className="menu-anchor" ref={root}>
      <button
        type="button"
        className={open ? 'icon-button is-open' : 'icon-button'}
        title="Import meetings"
        aria-label="Import meetings"
        aria-haspopup="menu"
        aria-expanded={open !== null}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          setOpen(open ? null : { top: rect.bottom + 6, left: Math.max(8, rect.left) })
        }}
      >
        <Icon name="upload" />
      </button>
      {open && (
        <div className="menu" role="menu" style={{ top: open.top, left: open.left }}>
          <div className="menu-label">Import</div>
          {MENU.map((item) => (
            <button
              key={item.kind}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setOpen(null)
                onPick(item.kind)
              }}
            >
              <span className="menu-item-title">{item.label}</span>
              <span className="menu-item-detail">{item.detail}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="dialog-steps">{children}</ol>
}

/**
 * Explains where each export comes from, then opens the file picker. Resolves with what was
 * imported, or nothing if the user backed out.
 */
export function ImportDialog({
  kind,
  platform,
  onClose,
  onDone,
}: {
  kind: ImportKind
  platform: AppInfo['platform'] | null
  onClose(): void
  onDone(result: ImportResult): void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const run = (choice: ImportChoice): void => {
    setBusy(true)
    setError(null)
    bridge
      .invoke('meetings:importFrom', choice)
      .then((result) => {
        setBusy(false)
        if (result) onDone(result)
      })
      .catch((failure: Error) => {
        setBusy(false)
        setError(failure.message)
      })
  }

  const zipHint = platform === 'darwin' ? 'Finder unzips downloads on its own, so the folder works as well.' : 'An unzipped folder works as well.'

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        {kind === 'granola' && (
          <>
            <h2 id="import-title">Import from Granola</h2>
            <p>Granola can export every meeting as one spreadsheet file.</p>
            <Steps>
              <li>
                In Granola, open <strong>Settings → Profile</strong> and choose <strong>Generate CSV</strong>.
              </li>
              <li>Save the file it makes, then pick it here.</li>
            </Steps>
            <p className="dialog-note">
              Each meeting keeps its title, date, Granola's notes and your own notes. Granola does not say who spoke, so the transcript
              is attributed to the other side. Importing the same file again skips meetings already here.
            </p>
          </>
        )}
        {kind === 'otter' && (
          <>
            <h2 id="import-title">Import from Otter</h2>
            <p>Otter exports conversations as text files, with speaker names and times.</p>
            <Steps>
              <li>
                In Otter, select the conversations, choose <strong>Export</strong>, then <strong>TXT</strong> with speaker names and
                timestamps switched on.
              </li>
              <li>Download the zip and pick it here. {zipHint}</li>
            </Steps>
            <p className="dialog-note">
              Each speaker keeps their name. Summaries exported alongside are kept as the notes. Importing the same export again skips
              conversations already here.
            </p>
          </>
        )}
        {kind === 'file' && (
          <>
            <h2 id="import-title">Import a transcript or notes</h2>
            <p>
              Subtitles (<code>.vtt</code>, <code>.srt</code>) and plain-text transcripts become a meeting with a transcript, and notes
              are written for them. A Markdown file (<code>.md</code>) is kept as the meeting's notes.
            </p>
          </>
        )}
        {error && <div className="notice is-bad">{error}</div>}
        <div className="dialog-actions">
          <button type="button" className="button is-quiet" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          {kind === 'granola' && (
            <button type="button" className="button is-primary" disabled={busy} onClick={() => run('granola')}>
              {busy ? 'Importing…' : 'Choose the CSV file…'}
            </button>
          )}
          {kind === 'otter' && (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => run('otter-folder')}>
                Choose a folder…
              </button>
              <button type="button" className="button is-primary" disabled={busy} onClick={() => run('otter-zip')}>
                {busy ? 'Importing…' : 'Choose the zip…'}
              </button>
            </>
          )}
          {kind === 'file' && (
            <button type="button" className="button is-primary" disabled={busy} onClick={() => run('file')}>
              {busy ? 'Importing…' : 'Choose a file…'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** "Granola: 41 imported, 3 already here, 1 skipped (no date)". */
export function ImportSummary({ result, onClose }: { result: ImportResult; onClose(): void }) {
  const nothing = result.imported === 0 && result.existing === 0
  return (
    <div className={nothing ? 'notice notice-row is-bad' : 'notice notice-row is-good'} role="status">
      <span>
        <strong>{SOURCE_NAMES[result.source]}:</strong> {describeImportResult(result)}
        {nothing && result.skipped.length === 0 && '. Nothing in it could be imported.'}
      </span>
      <button type="button" className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  )
}

/** Offered once when Granola is installed on this computer. */
export function GranolaBanner({ platform, onImport }: { platform: AppInfo['platform'] | null; onImport(): void }) {
  const [offer, setOffer] = useState<{ location: string } | null>(null)
  useEffect(() => {
    void bridge.invoke('imports:granolaOffer').then(setOffer)
    return bridge.on('settings:changed', () => void bridge.invoke('imports:granolaOffer').then(setOffer))
  }, [])
  if (!offer) return null
  const reveal = platform === 'darwin' ? 'Show in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Show in folder'
  return (
    <div className="banner">
      <div className="banner-text">
        <strong>Granola is on this computer.</strong> Bring your Granola meetings over from its CSV export.
      </div>
      <div className="banner-actions">
        <button type="button" className="button is-primary" onClick={onImport}>
          Import from Granola…
        </button>
        <button type="button" className="button is-quiet" onClick={() => void bridge.invoke('imports:showGranola')}>
          {reveal}
        </button>
      </div>
      <button
        type="button"
        className="icon-button banner-close"
        aria-label="Do not offer this again"
        title="Do not offer this again"
        onClick={() => {
          setOffer(null)
          void bridge.invoke('imports:dismissGranolaOffer')
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  )
}

export type { ImportKind }
