import { useCallback, useEffect, useRef, useState } from 'react'
import type { DictationState, Note } from '@undertone/core/types'
import { bridge } from '../../shared/bridge'
import { Empty, Icon, IconButton } from '../components'

const SAVE_DELAY_MS = 500

function preview(note: Note): string {
  return note.content.trim().split('\n')[0] || 'No text yet'
}

/** A scratchpad you can dictate straight into; notes save themselves as you go. */
export function Notes({ dictation }: { dictation: DictationState }) {
  const [notes, setNotes] = useState<Note[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  /** The edit waiting to be written, so it can be flushed when switching notes. */
  const pending = useRef<{ id: string; title: string; content: string; timer: ReturnType<typeof setTimeout> } | null>(null)

  const load = useCallback(async (): Promise<Note[]> => {
    const loaded = await bridge.invoke('notes:list')
    setNotes(loaded)
    return loaded
  }, [])

  const flush = useCallback(async (): Promise<void> => {
    const edit = pending.current
    if (!edit) return
    pending.current = null
    clearTimeout(edit.timer)
    await bridge.invoke('notes:save', { id: edit.id, title: edit.title, content: edit.content })
    await load()
  }, [load])

  const open = useCallback((note: Note | null): void => {
    setSelectedId(note?.id ?? null)
    setTitle(note?.title ?? '')
    setContent(note?.content ?? '')
  }, [])

  useEffect(() => {
    void load().then((loaded) => open(loaded[0] ?? null))
    return () => void flush()
    // Runs once: later reloads must not yank the selection back to the first note.
  }, [])

  const edit = (next: { title?: string; content?: string }): void => {
    if (!selectedId) return
    const updated = { title: next.title ?? title, content: next.content ?? content }
    setTitle(updated.title)
    setContent(updated.content)
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = { id: selectedId, ...updated, timer: setTimeout(() => void flush(), SAVE_DELAY_MS) }
  }

  const select = async (note: Note): Promise<void> => {
    await flush()
    open(note)
  }

  const create = async (): Promise<void> => {
    await flush()
    const note = await bridge.invoke('notes:save', { title: '', content: '' })
    await load()
    open(note)
    editor.current?.focus()
  }

  const remove = async (): Promise<void> => {
    if (!selectedId) return
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = null
    await bridge.invoke('notes:delete', selectedId)
    open((await load())[0] ?? null)
  }

  const recording = dictation.phase === 'listening' || dictation.phase === 'initializing'
  const toggleDictation = (): void => {
    if (recording) {
      void bridge.invoke('dictation:stop')
    } else {
      // The transcript is pasted wherever the cursor is, so put it in the note.
      editor.current?.focus()
      void bridge.invoke('dictation:start', 'dictation')
    }
  }

  return (
    <div className="notes">
      <div className="notes-list">
        <div className="notes-list-header">
          <h1>Notes</h1>
          <IconButton icon="plus" label="New note" onClick={() => void create()} />
        </div>
        {notes.map((note) => (
          <button
            key={note.id}
            type="button"
            className={note.id === selectedId ? 'note-item is-active' : 'note-item'}
            onClick={() => void select(note)}
          >
            <span className="note-title">{(note.id === selectedId ? title : note.title) || 'Untitled'}</span>
            <span className="note-preview">{note.id === selectedId ? content.trim().split('\n')[0] || 'No text yet' : preview(note)}</span>
          </button>
        ))}
      </div>

      {selectedId ? (
        <div className="notes-editor">
          <div className="notes-toolbar">
            <input
              className="notes-title"
              value={title}
              onChange={(event) => edit({ title: event.target.value })}
              placeholder="Untitled"
            />
            <button
              type="button"
              className={recording ? 'button is-primary' : 'button'}
              disabled={dictation.phase === 'processing'}
              // Keep focus in the note so the transcript lands there.
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggleDictation}
            >
              <Icon name={recording ? 'stop' : 'mic'} />
              {recording ? 'Stop' : 'Dictate'}
            </button>
            <IconButton icon="trash" label="Delete note" danger onClick={() => void remove()} />
          </div>
          <textarea
            ref={editor}
            className="notes-body"
            value={content}
            onChange={(event) => edit({ content: event.target.value })}
            placeholder="Start typing, or hold your shortcut and speak."
          />
        </div>
      ) : (
        <div className="notes-editor is-empty">
          <Empty title="No notes yet">
            <button type="button" className="button is-primary" onClick={() => void create()}>
              New note
            </button>
          </Empty>
        </div>
      )}
    </div>
  )
}
