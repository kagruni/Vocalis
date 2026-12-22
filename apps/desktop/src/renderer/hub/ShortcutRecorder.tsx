import { useEffect, useRef, useState } from 'react'
import { hasPrintableKey, sortShortcut } from '@shared/keys'
import type { KeyCode, Platform, Shortcut } from '@undertone/core/types'
import { bridge } from '../shared/bridge'
import { Keys } from './components'

const MAX_KEYS = 4

interface Props {
  value: Shortcut
  onChange(next: Shortcut): void
  platform: Platform
  /** Whether the main process can see keys system-wide (and so can report ones the page cannot, like Fn). */
  inputAvailable: boolean
  /** Hold-style chords should avoid keys that type characters. */
  warnIfPrintable?: boolean
  /** Rejects a recorded chord with a reason to show, or accepts it with null. */
  validate?(next: Shortcut): string | null
}

/**
 * Shows a chord and lets the user replace it by pressing the new one. The chord is every key
 * that was down at any point before all of them were released.
 */
export function ShortcutRecorder({ value, onChange, platform, inputAvailable, warnIfPrintable, validate }: Props) {
  const [recording, setRecording] = useState(false)
  const [draft, setDraft] = useState<Shortcut>([])
  const [rejected, setRejected] = useState<string | null>(null)
  const commit = useRef((next: Shortcut): void => {})
  commit.current = (next) => {
    const problem = validate?.(next) ?? null
    setRejected(problem)
    if (!problem) onChange(next)
  }

  useEffect(() => {
    if (!recording) return
    const held = new Set<KeyCode>()
    const seen = new Set<KeyCode>()
    // Keys arrive from two places, the page and the system-wide hook, so most presses are
    // reported twice; a down for a key already held, or an up for one not held, is ignored.
    const onKey = (code: KeyCode, down: boolean): void => {
      if (down) {
        if (held.has(code)) return
        if (seen.size >= MAX_KEYS && !seen.has(code)) return
        held.add(code)
        seen.add(code)
        setDraft(sortShortcut([...seen]))
      } else {
        if (!held.delete(code)) return
        if (held.size === 0 && seen.size > 0) {
          commit.current(sortShortcut([...seen]))
          setRecording(false)
        }
      }
    }

    // While recording, the main process forwards keys here instead of acting on them. Those
    // add the keys this page never sees (Fn); the page's own events are always used too, so
    // recording still works when the system-wide hook is running but not delivering keys.
    void bridge.invoke('shortcuts:capture', true)
    const offKeys = inputAvailable ? bridge.on('shortcuts:key', (event) => onKey(event.code, event.down)) : null
    const onDom = (event: KeyboardEvent): void => {
      event.preventDefault()
      if (!event.repeat && event.code) onKey(event.code as KeyCode, event.type === 'keydown')
    }
    window.addEventListener('keydown', onDom, true)
    window.addEventListener('keyup', onDom, true)
    return () => {
      offKeys?.()
      window.removeEventListener('keydown', onDom, true)
      window.removeEventListener('keyup', onDom, true)
      void bridge.invoke('shortcuts:capture', false)
    }
  }, [recording, inputAvailable])

  const start = (): void => {
    setDraft([])
    setRejected(null)
    setRecording(true)
  }

  if (recording) {
    return (
      <div className="recorder">
        <span className="recorder-live">
          {draft.length > 0 ? <Keys shortcut={draft} platform={platform} /> : 'Press the keys…'}
        </span>
        <button type="button" className="button is-quiet" onClick={() => setRecording(false)}>
          Cancel
        </button>
      </div>
    )
  }

  return (
    <div className="recorder">
      <Keys shortcut={value} platform={platform} />
      {rejected && <span className="badge is-warn">{rejected}</span>}
      {warnIfPrintable && hasPrintableKey(value) && (
        <span className="badge is-warn" title="This chord includes a key that types a character, which will also reach the app you are dictating into.">
          types a character
        </span>
      )}
      <button type="button" className="button is-quiet" onClick={start}>
        Change
      </button>
      {value.length > 0 && (
        <button type="button" className="button is-quiet" onClick={() => onChange([])}>
          Clear
        </button>
      )}
    </div>
  )
}
