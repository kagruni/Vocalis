import { useCallback, useEffect, useState } from 'react'
import type { Todo } from '@undertone/core/types'
import { bridge } from '../../shared/bridge'
import { Empty, IconButton, Page } from '../components'

/** Every action item in one place: the ones pulled out of meetings, and any added by hand. */
export function Todos() {
  const [todos, setTodos] = useState<Todo[]>([])
  const [draft, setDraft] = useState('')
  const [showDone, setShowDone] = useState(false)

  const load = useCallback(() => void bridge.invoke('todos:list').then(setTodos), [])
  useEffect(load, [load])
  useEffect(() => bridge.on('todos:changed', load), [load])

  const add = (): void => {
    const text = draft.trim()
    setDraft('')
    if (text) void bridge.invoke('todos:save', { text })
  }

  const open = todos.filter((todo) => !todo.done)
  const done = todos.filter((todo) => todo.done)

  const row = (todo: Todo) => (
    <div key={todo.id} className="list-item">
      <label className={todo.done ? 'todo is-done' : 'todo'}>
        <input
          type="checkbox"
          checked={todo.done}
          onChange={(event) => void bridge.invoke('todos:save', { id: todo.id, text: todo.text, done: event.target.checked })}
        />
        <span>
          {todo.owner && <strong>{todo.owner}: </strong>}
          {todo.text}
          {todo.meetingTitle && <span className="todo-source">{todo.meetingTitle}</span>}
        </span>
      </label>
      <IconButton icon="trash" label="Delete" danger onClick={() => void bridge.invoke('todos:delete', todo.id)} />
    </div>
  )

  return (
    <Page title="To-dos" lead="Action items from your meetings land here. Add your own as well.">
      <div className="card form">
        <div className="form-footer">
          <input
            className="grow"
            value={draft}
            placeholder="Add a to-do"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && add()}
          />
          <button type="button" className="button is-primary" disabled={!draft.trim()} onClick={add}>
            Add
          </button>
        </div>
      </div>

      {open.length === 0 ? (
        <Empty title="Nothing to do">{done.length > 0 ? 'Everything is ticked off.' : 'Action items from meetings will appear here.'}</Empty>
      ) : (
        <div className="card list">{open.map(row)}</div>
      )}

      {done.length > 0 && (
        <section className="section">
          <button type="button" className="button is-quiet" onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide' : 'Show'} {done.length} completed
          </button>
          {showDone && <div className="card list">{done.map(row)}</div>}
        </section>
      )}
    </Page>
  )
}
