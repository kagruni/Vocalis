import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TRANSLATION_LANGUAGES } from '@undertone/core/defaults'
import { awaitingTranslation, speakerName, translationStatus, type ImportResult, type SegmentTranslation } from '@undertone/core/meetings'
import { translationLanguageName } from '@undertone/core/prompts'
import type {
  CalendarEvent,
  Folder,
  Meeting,
  MeetingDetail,
  MeetingPatch,
  MeetingSegment,
  MeetingSpeaker,
  MeetingState,
  Speaker,
} from '@undertone/core/types'
import { applyPartial, type LivePartials } from '@shared/livePartials'
import type { MeetingAudioInfo } from '@shared/types'
import { bridge } from '../../shared/bridge'
import { useAppInfo, useElapsed, useSettings } from '../../shared/hooks'
import { Chat } from '../Chat'
import { Empty, Icon, IconButton, Toggle } from '../components'
import { GranolaBanner, ImportDialog, ImportMenu, ImportSummary, type ImportKind } from '../Imports'
import { LineSpeaker, RefreshNamesBar, SpeakerStrip } from '../SpeakerPanel'
import { Markdown } from '../Markdown'
import { cleanupServiceName } from '../services'

/** What the right-hand pane is showing: a meeting, the cross-meeting chat, or nothing yet. */
type Selection = { kind: 'meeting'; id: string } | { kind: 'ask' } | null
type Tab = 'notes' | 'transcript' | 'ask'

/** Translation targets by name, for the picker. */
const TRANSLATION_CHOICES = [...TRANSLATION_LANGUAGES].sort((a, b) => a.label.localeCompare(b.label))
const SHOW_ORIGINALS_KEY = 'vocalis.meetings.showOriginals'

function readShowOriginals(): boolean {
  try {
    return localStorage.getItem(SHOW_ORIGINALS_KEY) === '1'
  } catch {
    return false
  }
}

const clock = (time: number): string => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

function dayLabel(time: number): string {
  const startOf = (value: number): number => new Date(value).setHours(0, 0, 0, 0)
  const days = Math.round((startOf(Date.now()) - startOf(time)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days === -1) return 'Tomorrow'
  return new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}

function duration(meeting: Meeting): string {
  if (meeting.endedAt === null) return ''
  const minutes = Math.max(1, Math.round((meeting.endedAt - meeting.startedAt) / 60_000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

function stamp(ms: number): string {
  const total = Math.floor(ms / 1000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const hours = Math.floor(total / 3600)
  return hours > 0 ? `${hours}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}` : `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
}

export function Meetings({ state }: { state: MeetingState }) {
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [upcoming, setUpcoming] = useState<CalendarEvent[]>([])
  const [search, setSearch] = useState('')
  const [folderId, setFolderId] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection>(null)
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState<ImportKind | null>(null)
  const [imported, setImported] = useState<ImportResult | null>(null)
  const info = useAppInfo(60_000)

  const load = useCallback(() => {
    void bridge.invoke('meetings:list', { search, folderId }).then(setMeetings)
    void bridge.invoke('folders:list').then(setFolders)
  }, [search, folderId])
  useEffect(() => {
    const timer = setTimeout(load, search ? 150 : 0)
    return () => clearTimeout(timer)
  }, [load, search])
  useEffect(() => bridge.on('meetings:changed', load), [load])

  useEffect(() => {
    const refresh = (): void => void bridge.invoke('calendar:upcoming').then(setUpcoming)
    refresh()
    const timer = setInterval(refresh, 60_000)
    const off = bridge.on('calendar:changed', refresh)
    return () => {
      clearInterval(timer)
      off()
    }
  }, [])

  // Follow the recording: when one starts, show it.
  useEffect(() => {
    if (state.meetingId && state.status !== 'idle') setSelection({ kind: 'meeting', id: state.meetingId })
  }, [state.meetingId, state.status])

  const start = (calendarEventId?: string): void => {
    setError(null)
    bridge
      .invoke('meetings:start', calendarEventId ? { calendarEventId } : {})
      .then((meeting) => setSelection({ kind: 'meeting', id: meeting.id }))
      .catch((failure: Error) => setError(failure.message))
  }
  const finishImport = (result: ImportResult): void => {
    setImporting(null)
    setImported(result)
    if (result.firstMeetingId) setSelection({ kind: 'meeting', id: result.firstMeetingId })
  }
  const addFolder = (): void => {
    const name = newFolder?.trim()
    setNewFolder(null)
    if (name) void bridge.invoke('folders:save', { name }).then((folder) => setFolderId(folder.id))
  }

  const groups = useMemo(() => {
    const byDay: { label: string; items: Meeting[] }[] = []
    const add = (label: string, meeting: Meeting): void => {
      const last = byDay.at(-1)
      if (last?.label === label) last.items.push(meeting)
      else byDay.push({ label, items: [meeting] })
    }
    for (const meeting of meetings) add(meeting.pinned ? 'Pinned' : dayLabel(meeting.startedAt), meeting)
    return byDay
  }, [meetings])

  const recording = state.status === 'recording'
  const busy = state.status !== 'idle'
  const soon = upcoming.slice(0, 3)

  return (
    <div className="meetings">
      <div className="meetings-list">
        <div className="notes-list-header">
          <h1>Meetings</h1>
          <ImportMenu onPick={setImporting} />
        </div>
        {importing && (
          <ImportDialog kind={importing} platform={info?.platform ?? null} onClose={() => setImporting(null)} onDone={finishImport} />
        )}
        <GranolaBanner platform={info?.platform ?? null} onImport={() => setImporting('granola')} />
        {imported && <ImportSummary result={imported} onClose={() => setImported(null)} />}

        {recording ? (
          <button type="button" className="button is-danger is-wide" onClick={() => void bridge.invoke('meetings:stop')}>
            <Icon name="stop" />
            Stop and write notes
          </button>
        ) : (
          <button type="button" className="button is-primary is-wide" disabled={busy} onClick={() => start()}>
            <Icon name="record" />
            {state.status === 'processing' ? 'Writing notes…' : state.status === 'starting' ? 'Starting…' : 'Take notes'}
          </button>
        )}
        {error && <div className="notice is-bad">{error}</div>}

        <label className="search is-wide">
          <Icon name="search" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search meetings" spellCheck={false} />
        </label>

        <div className="folder-bar">
          <select value={folderId ?? ''} onChange={(event) => setFolderId(event.target.value || null)}>
            <option value="">All meetings</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
          {folderId ? (
            <IconButton
              icon="trash"
              label="Delete this folder (its meetings are kept)"
              danger
              onClick={() => void bridge.invoke('folders:delete', folderId).then(() => setFolderId(null))}
            />
          ) : (
            <IconButton icon="folder" label="New folder" onClick={() => setNewFolder('')} />
          )}
        </div>
        {newFolder !== null && (
          <input
            autoFocus
            className="folder-new"
            value={newFolder}
            placeholder="Folder name, then Enter"
            onChange={(event) => setNewFolder(event.target.value)}
            onBlur={addFolder}
            onKeyDown={(event) => {
              if (event.key === 'Enter') addFolder()
              if (event.key === 'Escape') setNewFolder(null)
            }}
          />
        )}

        <button
          type="button"
          className={selection?.kind === 'ask' ? 'note-item is-active' : 'note-item'}
          onClick={() => setSelection({ kind: 'ask' })}
        >
          <span className="note-title">
            <Icon name="sparkle" /> Ask across meetings
          </span>
          <span className="note-preview">Questions answered from all your notes</span>
        </button>

        {soon.length > 0 && (
          <>
            <div className="list-label">Coming up</div>
            {soon.map((event) => (
              <div key={event.id} className="upcoming">
                <div className="upcoming-text">
                  <span className="note-title">{event.title}</span>
                  <span className="note-preview">
                    {dayLabel(event.startAt)} · {clock(event.startAt)}
                    {event.meetingUrl ? ' · call link' : ''}
                  </span>
                </div>
                <button type="button" className="button is-quiet" disabled={busy} onClick={() => start(event.id)}>
                  Notes
                </button>
              </div>
            ))}
          </>
        )}

        {groups.map((group) => (
          <div key={group.label}>
            <div className="list-label">{group.label}</div>
            {group.items.map((meeting) => (
              <button
                key={meeting.id}
                type="button"
                className={selection?.kind === 'meeting' && selection.id === meeting.id ? 'note-item is-active' : 'note-item'}
                onClick={() => setSelection({ kind: 'meeting', id: meeting.id })}
              >
                <span className="note-title">{meeting.title}</span>
                <span className="note-preview">
                  {clock(meeting.startedAt)}
                  {duration(meeting) && ` · ${duration(meeting)}`}
                  {meeting.status === 'recording' && <span className="badge is-live">recording</span>}
                  {meeting.status === 'processing' && <span className="badge is-warn">writing notes</span>}
                  {meeting.status === 'failed' && <span className="badge is-bad">no notes</span>}
                </span>
              </button>
            ))}
          </div>
        ))}
        {meetings.length === 0 && <p className="list-empty">{search ? 'No meetings match.' : 'No meetings yet.'}</p>}
      </div>

      {selection?.kind === 'meeting' ? (
        <MeetingView key={selection.id} id={selection.id} state={state} folders={folders} onGone={() => setSelection(null)} />
      ) : selection?.kind === 'ask' ? (
        <div className="meeting-view">
          <header className="meeting-header">
            <h2 className="meeting-title-static">Ask across meetings</h2>
            <p className="meeting-meta">Answers come from the notes of your most relevant and most recent meetings.</p>
          </header>
          <Chat
            threadId="all"
            placeholder="What did we decide about…?"
            suggestions={['What is still open from this week?', 'Summarise what I committed to do.', 'What were the main decisions recently?']}
          />
        </div>
      ) : (
        <div className="meeting-view is-empty">
          <Empty title="Notes for every meeting, without typing them">
            <p>
              Press <strong>Take notes</strong> when a call starts. Your microphone and the other side are transcribed as you
              go, and when you stop you get a summary, the decisions and the action items.
            </p>
            <button type="button" className="button is-primary" disabled={busy} onClick={() => start()}>
              Take notes
            </button>
          </Empty>
        </div>
      )}
    </div>
  )
}

interface ViewProps {
  id: string
  state: MeetingState
  folders: Folder[]
  /** The meeting was deleted. */
  onGone(): void
}

function MeetingView({ id, state, folders, onGone }: ViewProps) {
  const [meeting, setMeeting] = useState<MeetingDetail | null>(null)
  const [tab, setTab] = useState<Tab>('notes')
  const [title, setTitle] = useState('')
  const [myNotes, setMyNotes] = useState('')
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null)
  const [todoDraft, setTodoDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [audio, setAudio] = useState<MeetingAudioInfo | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const transcriptEnd = useRef<HTMLDivElement>(null)
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Whether the text boxes already reflect this meeting, so reloads do not overwrite typing. */
  const hydrated = useRef(false)

  const live = state.meetingId === id && state.status !== 'idle'
  const elapsed = useElapsed(live && state.status === 'recording' ? state.startedAt : null)
  const [settings] = useSettings()
  const translateTo = live ? (state.translateTo ?? null) : null
  /** Set when translation paused itself after repeated failures; picking the language again resumes. */
  const translationPaused = translateTo ? (state.translationPaused ?? null) : null
  /** The language new lines are being translated into right now. */
  const translating = translationPaused ? null : translateTo
  const translatingRef = useRef(translating)
  translatingRef.current = translating
  /** Lines saved while translation was on whose translation has not come back yet. */
  const [awaiting, setAwaiting] = useState<ReadonlySet<number>>(new Set())
  /** Lines whose original is open under the translation. */
  const [openOriginals, setOpenOriginals] = useState<ReadonlySet<number>>(new Set())
  const [showOriginals, setShowOriginals] = useState(readShowOriginals)
  const [translateError, setTranslateError] = useState<string | null>(null)
  const toggleShowOriginals = (next: boolean): void => {
    setShowOriginals(next)
    try {
      localStorage.setItem(SHOW_ORIGINALS_KEY, next ? '1' : '0')
    } catch {
      // Only a convenience; it resets next time.
    }
  }

  const load = useCallback(() => {
    void bridge.invoke('meetings:audio', id).then(setAudio)
    void bridge.invoke('meetings:get', id).then((detail) => {
      if (!detail) return onGone()
      setMeeting(detail)
      setTitle(detail.title)
      if (!hydrated.current) {
        hydrated.current = true
        setMyNotes(detail.userNotes)
        if (detail.status === 'recording' || detail.segments.length === 0) setTab('notes')
      }
    })
  }, [id, onGone])
  useEffect(load, [load])
  useEffect(() => bridge.on('meetings:changed', (changed) => (changed === id || changed === '') && load()), [id, load])
  useEffect(() => bridge.on('todos:changed', load), [load])
  useEffect(
    () =>
      bridge.on('meetings:segment', (meetingId, segment: MeetingSegment) => {
        if (meetingId !== id) return
        setMeeting((current) => (current ? { ...current, segments: [...current.segments, segment].sort((a, b) => a.startMs - b.startMs) } : current))
        setAwaiting((current) => awaitingTranslation(current, { type: 'segment', segment, translating: Boolean(translatingRef.current) }))
      }),
    [id],
  )
  useEffect(
    () =>
      bridge.on('meetings:translated', (meetingId, result: SegmentTranslation) => {
        if (meetingId !== id) return
        const { segmentId, translation, translationLanguage, sourceLanguage } = result
        setMeeting((current) =>
          current
            ? {
                ...current,
                segments: current.segments.map((segment) =>
                  segment.id === segmentId ? { ...segment, translation, translationLanguage, sourceLanguage } : segment,
                ),
              }
            : current,
        )
        setAwaiting((current) => awaitingTranslation(current, { type: 'translated', segmentId }))
      }),
    [id],
  )
  // Text of turns still being transcribed, by channel and turn; each is replaced by its segment when final.
  const [partials, setPartials] = useState<LivePartials>({})
  useEffect(
    () =>
      bridge.on('meetings:partial', (meetingId, speaker: Speaker, turnId: string, text: string) => {
        if (meetingId !== id) return
        setPartials((current) => applyPartial(current, speaker, turnId, text))
      }),
    [id],
  )
  useEffect(() => {
    if (!live) setPartials({})
  }, [live])
  // Turned off, paused or ended: lines still waiting will get no result.
  useEffect(() => {
    if (!translating) setAwaiting((current) => awaitingTranslation(current, { type: 'stopped' }))
  }, [translating])
  const partialLines = Object.entries(partials)
  const partialText = partialLines.map(([, partial]) => partial.text).join('')
  useEffect(() => {
    if (tab === 'transcript' && live) void transcriptEnd.current?.scrollIntoView({ block: 'end' })
  }, [meeting?.segments.length, partialText, tab, live])

  if (!meeting) return <div className="meeting-view" />

  const update = (patch: MeetingPatch): void => {
    void bridge.invoke('meetings:update', id, patch)
  }
  /** Saves shortly after typing stops, so the notes are stored even if the meeting ends mid-thought. */
  const editMyNotes = (text: string): void => {
    setMyNotes(text)
    if (notesTimer.current) clearTimeout(notesTimer.current)
    notesTimer.current = setTimeout(() => update({ userNotes: text }), 500)
  }
  const notify = (message: string): void => {
    setFlash(message)
    setTimeout(() => setFlash(null), 1600)
  }
  const copy = (): void => {
    void bridge
      .invoke('meetings:markdown', id)
      .then((markdown) => bridge.invoke('clipboard:write', markdown))
      .then(() => notify('Copied as Markdown'))
  }
  const addTodo = (): void => {
    const text = todoDraft.trim()
    setTodoDraft('')
    if (text) void bridge.invoke('todos:save', { text, meetingId: id })
  }

  const writing = meeting.status === 'processing'
  const banner = live ? state.message : meeting.error
  const identifying = meeting.speakerStatus === 'running'
  const regenerate = (): void => void bridge.invoke('meetings:regenerate', id).catch((failure: Error) => notify(failure.message))

  return (
    <div className="meeting-view">
      <header className="meeting-header">
        <div className="meeting-title-row">
          <input
            className="notes-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={() => title.trim() && title !== meeting.title && update({ title: title.trim() })}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          />
          {live && state.status === 'recording' && (
            <button type="button" className="button is-danger" onClick={() => void bridge.invoke('meetings:stop')}>
              <Icon name="stop" />
              Stop · {elapsed}
            </button>
          )}
          {!live && (
            <>
              <IconButton icon="copy" label="Copy as Markdown" onClick={copy} />
              <IconButton
                icon="download"
                label="Save as a Markdown file"
                onClick={() => void bridge.invoke('meetings:export', id).then((saved) => saved && notify('Saved'))}
              />
              <IconButton
                icon="refresh"
                label="Write the notes again"
                onClick={() => void bridge.invoke('meetings:regenerate', id).catch((failure: Error) => notify(failure.message))}
              />
              <IconButton
                icon="pin"
                label={meeting.pinned ? 'Unpin' : 'Pin to the top'}
                onClick={() => update({ pinned: !meeting.pinned })}
              />
              {confirmDelete ? (
                <button type="button" className="button is-danger" onClick={() => void bridge.invoke('meetings:delete', id).then(onGone)}>
                  Delete meeting
                </button>
              ) : (
                <IconButton icon="trash" label="Delete" danger onClick={() => setConfirmDelete(true)} />
              )}
            </>
          )}
        </div>
        <p className="meeting-meta">
          {dayLabel(meeting.startedAt)} · {clock(meeting.startedAt)}
          {duration(meeting) && ` · ${duration(meeting)}`}
          {meeting.participants.length > 0 && ` · ${meeting.participants.join(', ')}`}
          {live && state.status === 'recording' && !state.systemAudio && ' · microphone only'}
          {flash && <span className="badge is-good">{flash}</span>}
        </p>
        {live && state.status === 'recording' && (
          <TranslatePicker
            value={translateTo}
            service={settings ? cleanupServiceName(settings) : 'the cleanup model'}
            onChange={(language) => {
              setTranslateError(null)
              void bridge.invoke('meetings:setTranslation', id, language).catch((failure: Error) => setTranslateError(failure.message))
            }}
          />
        )}
        {audio && !live && <AudioLine id={id} audio={audio} onDeleted={() => setAudio(null)} />}
        {!live && (
          <select
            className="meeting-folder"
            value={meeting.folderId ?? ''}
            onChange={(event) => update({ folderId: event.target.value || null })}
          >
            <option value="">No folder</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        )}
      </header>

      {banner && <div className={live ? 'notice' : 'notice is-bad'}>{banner}</div>}
      {live && translateError && <div className="notice is-bad">{translateError}</div>}
      {translateTo && translationPaused && (
        <div className="notice is-bad notice-row">
          <span>{translationPaused}</span>
          <button
            type="button"
            className="button is-quiet"
            onClick={() => {
              setTranslateError(null)
              void bridge.invoke('meetings:setTranslation', id, translateTo).catch((failure: Error) => setTranslateError(failure.message))
            }}
          >
            Resume
          </button>
        </div>
      )}
      {writing && (
        <div className="notice notice-row" role="status">
          <span className="spinner" aria-hidden="true" />
          <span>
            {identifying
              ? 'Identifying speakers… The notes are written once the voices are told apart.'
              : 'Finishing the transcript and writing the notes…'}
          </span>
        </div>
      )}

      <div className="tabs" role="tablist">
        {(['notes', 'transcript', 'ask'] as const).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? 'tab is-active' : 'tab'} onClick={() => setTab(name)}>
            {name === 'notes' ? 'Notes' : name === 'transcript' ? `Transcript${meeting.segments.length ? ` (${meeting.segments.length})` : ''}` : 'Ask'}
          </button>
        ))}
      </div>

      {tab === 'notes' && (
        <div className="meeting-body">
          {(meeting.importSource === 'granola' || meeting.importSource === 'otter') && !writing && (
            <ImportedNote meeting={meeting} onWrite={() => void bridge.invoke('meetings:regenerate', id).catch((failure: Error) => notify(failure.message))} />
          )}
          {!writing && summaryDraft === null && <RefreshNamesBar meeting={meeting} onRegenerate={regenerate} />}
          {meeting.summary || summaryDraft !== null ? (
            <section className="meeting-section">
              <div className="section-bar">
                <h2>Notes</h2>
                {summaryDraft === null ? (
                  <button type="button" className="button is-quiet" onClick={() => setSummaryDraft(meeting.summary)}>
                    Edit
                  </button>
                ) : (
                  <span className="confirm">
                    <button type="button" className="button is-quiet" onClick={() => setSummaryDraft(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="button is-primary"
                      onClick={() => {
                        update({ summary: summaryDraft })
                        setSummaryDraft(null)
                      }}
                    >
                      Save
                    </button>
                  </span>
                )}
              </div>
              {summaryDraft === null ? (
                <Markdown source={meeting.summary} />
              ) : (
                <textarea className="summary-editor" rows={14} value={summaryDraft} onChange={(event) => setSummaryDraft(event.target.value)} />
              )}
            </section>
          ) : (
            !live &&
            !writing &&
            // Imported meetings say this, and offer to write notes, at the top instead.
            meeting.importSource !== 'granola' &&
            meeting.importSource !== 'otter' && (
              <p className="muted">
                No notes were written for this meeting.
                {meeting.segments.length > 0 && ' Use the refresh button above to try again.'}
              </p>
            )
          )}

          {(meeting.todos.length > 0 || !live) && (
            <section className="meeting-section">
              <h2>Action items</h2>
              {meeting.todos.map((todo) => (
                <label key={todo.id} className={todo.done ? 'todo is-done' : 'todo'}>
                  <input
                    type="checkbox"
                    checked={todo.done}
                    onChange={(event) => void bridge.invoke('todos:save', { id: todo.id, text: todo.text, done: event.target.checked })}
                  />
                  <span>
                    {todo.owner && <strong>{todo.owner}: </strong>}
                    {todo.text}
                  </span>
                </label>
              ))}
              <input
                className="todo-add"
                value={todoDraft}
                placeholder="Add an action item"
                onChange={(event) => setTodoDraft(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && addTodo()}
              />
            </section>
          )}

          <section className="meeting-section">
            <h2>My notes</h2>
            <textarea
              className="my-notes"
              rows={live ? 12 : 5}
              value={myNotes}
              placeholder={live ? 'Jot down anything that matters. It steers what the generated notes focus on.' : 'Anything you want to keep with this meeting.'}
              onChange={(event) => editMyNotes(event.target.value)}
            />
          </section>
        </div>
      )}

      {tab === 'transcript' && (
        <div className="meeting-body">
          <SpeakerStrip meeting={meeting} live={live || meeting.speakerStatus === 'running'} />
          {(translateTo || meeting.segments.some((segment) => segment.translation)) && (
            <div className="translation-bar">
              <span>
                {translating
                  ? `Translating into ${translationLanguageName(translating)} as people speak.`
                  : translationPaused && translateTo
                    ? `Translation into ${translationLanguageName(translateTo)} is paused.`
                    : 'Some lines were translated during the meeting.'}
              </span>
              <label className="translation-switch">
                Show originals
                <Toggle label="Show originals" checked={showOriginals} onChange={toggleShowOriginals} />
              </label>
            </div>
          )}
          {meeting.segments.length === 0 && partialLines.length === 0 ? (
            <p className="muted">
              {live ? 'The transcript appears here as people speak.' : 'There is no transcript for this meeting.'}
            </p>
          ) : (
            meeting.segments.map((segment) => (
              <TranscriptLine
                key={segment.id}
                meeting={meeting}
                segment={segment}
                speakers={meeting.speakers}
                translating={awaiting.has(segment.id)}
                showOriginal={showOriginals || openOriginals.has(segment.id)}
                onToggleOriginal={
                  showOriginals
                    ? undefined
                    : () =>
                        setOpenOriginals((current) => {
                          const next = new Set(current)
                          if (!next.delete(segment.id)) next.add(segment.id)
                          return next
                        })
                }
              />
            ))
          )}
          {live &&
            partialLines.map(([key, partial]) => (
              <div key={key} className={`segment is-partial is-${partial.speaker}`} aria-live="polite">
                <span className="segment-meta">now · {speakerName({ speaker: partial.speaker }, meeting.speakers)}</span>
                <span className="segment-text">{partial.text}</span>
              </div>
            ))}
          <div ref={transcriptEnd} />
        </div>
      )}

      {tab === 'ask' && (
        <Chat
          threadId={`meeting:${id}`}
          placeholder="Ask about this meeting"
          suggestions={['What were the decisions?', 'Draft a follow-up email.', 'What did I agree to do?']}
        />
      )}
    </div>
  )
}

/** "Translate to…" while recording: finished lines are translated by the cleanup model from then on. */
function TranslatePicker({ value, service, onChange }: { value: string | null; service: string; onChange(language: string | null): void }) {
  return (
    <div className="translate-picker">
      <Icon name="translate" />
      <select aria-label="Translate to" value={value ?? ''} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{value ? 'Stop translating' : 'Translate to…'}</option>
        {TRANSLATION_CHOICES.map((language) => (
          <option key={language.code} value={language.code}>
            {language.label}
          </option>
        ))}
      </select>
      <span className="badge">Beta</span>
      <span className="translate-note">{value ? `Finished lines are sent to ${service} to translate.` : `Uses ${service}.`}</span>
    </div>
  )
}

/** One transcript line: its translation when there is one, with the original a click away. */
function TranscriptLine({
  meeting,
  segment,
  speakers,
  translating,
  showOriginal,
  onToggleOriginal,
}: {
  meeting: MeetingDetail
  segment: MeetingSegment
  speakers: MeetingSpeaker[] | undefined
  translating: boolean
  showOriginal: boolean
  /** Absent when every original is shown anyway. */
  onToggleOriginal?: () => void
}) {
  const status = translationStatus(segment)
  const translated = status === 'translated'
  return (
    <div className={`segment is-${segment.speaker}`}>
      <span className="segment-meta">
        {stamp(segment.startMs)} · <LineSpeaker meeting={meeting} segment={segment} name={speakerName(segment, speakers)} />
      </span>
      <div className="segment-body">
        <span className="segment-text">{translated ? segment.translation : segment.text}</span>
        {translated && (
          <span className="segment-note">
            {segment.sourceLanguage ? `Translated from ${translationLanguageName(segment.sourceLanguage)}` : 'Translated'}
            {onToggleOriginal && (
              <>
                {' · '}
                <button type="button" className="link-button is-quiet" aria-expanded={showOriginal} onClick={onToggleOriginal}>
                  Original
                </button>
              </>
            )}
          </span>
        )}
        {translated && showOriginal && <span className="segment-original">{segment.text}</span>}
        {status === 'unavailable' && <span className="segment-note is-warn">Couldn't translate this line, so it is shown as said.</span>}
        {status === 'none' && translating && <span className="segment-note">Translating…</span>}
      </div>
    </div>
  )
}

const shortDate = (time: number): string => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

function megabytes(bytes: number): string {
  const value = bytes / (1024 * 1024)
  return value >= 10 ? `${Math.round(value)} MB` : `${Math.max(0.1, Math.round(value * 10) / 10)} MB`
}

/** "Audio kept until 31 Dec · Delete audio now" under the meeting's title. */
function AudioLine({ id, audio, onDeleted }: { id: string; audio: MeetingAudioInfo; onDeleted(): void }) {
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remove = (): void => {
    void bridge
      .invoke('meetings:deleteAudio', id)
      .then(onDeleted)
      .catch((failure: Error) => setError(failure.message))
  }
  return (
    <p className="meeting-audio">
      <span>
        {audio.keptUntil === null ? 'Audio kept until you delete it' : `Audio kept until ${shortDate(audio.keptUntil)}`} ·{' '}
        {megabytes(audio.bytes)}
      </span>
      {confirm ? (
        <>
          <button type="button" className="link-button is-danger" onClick={remove}>
            Delete the audio
          </button>
          <button type="button" className="link-button is-quiet" onClick={() => setConfirm(false)}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="link-button" onClick={() => setConfirm(true)}>
          Delete audio now
        </button>
      )}
      {error && <span className="row-warning">{error}</span>}
    </p>
  )
}

/** Says where an imported meeting came from, and offers to write notes for it here. */
function ImportedNote({ meeting, onWrite }: { meeting: MeetingDetail; onWrite(): void }) {
  const from = meeting.importSource === 'granola' ? 'Granola' : 'Otter'
  const canWrite = meeting.segments.length > 0
  return (
    <div className="imported-note">
      <span>
        Imported from {from}.
        {meeting.summary.trim()
          ? ` The notes are as ${from} wrote them.`
          : canWrite
            ? ' It came without notes.'
            : ''}
      </span>
      {canWrite && (
        <button type="button" className="button" onClick={onWrite}>
          <Icon name="sparkle" />
          {meeting.summary.trim() ? 'Write new notes' : 'Write notes'}
        </button>
      )}
    </div>
  )
}
