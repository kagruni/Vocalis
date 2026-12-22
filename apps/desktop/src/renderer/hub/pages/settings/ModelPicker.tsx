import { useEffect, useRef, useState } from 'react'
import type { ModelOption } from '@undertone/core/providers'
import { TextSetting } from './fields'

const OTHER = '__other__'
/** How long the "Saved" confirmation stays after a change. */
const SAVED_MS = 2200

/**
 * Settings save as soon as they change, which a menu gives no sign of. Call `expect` with the
 * value just picked; once the saved settings come back with it, `saved` is true for a moment.
 */
function useSavedFlash(value: string): { saved: boolean; expect(next: string): void } {
  const expected = useRef<string | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (expected.current === null || expected.current !== value) return
    expected.current = null
    setSaved(true)
    const timer = setTimeout(() => setSaved(false), SAVED_MS)
    return () => clearTimeout(timer)
  }, [value])
  return { saved, expect: (next) => (expected.current = next) }
}

function SavedNote({ shown }: { shown: boolean }) {
  return (
    <span className={shown ? 'saved-note is-shown' : 'saved-note'} role="status" aria-live="polite" title="Used from the next dictation">
      {shown ? '✓ Saved' : ''}
    </span>
  )
}

function optionLabel(option: ModelOption): string {
  let label = option.label
  if (option.recommended) label += ' (recommended)'
  if (option.note) label += ` · ${option.note}`
  if (option.deprecated) label += ` · ${option.deprecated}`
  return label
}

/**
 * A provider's models as a menu, deprecated ones last, plus "Other model…" for an id that is not
 * listed (which then gets a text field). A saved model outside the list shows as Other with its
 * value. Without a list (a custom server), just the text field.
 */
export function ModelPicker({
  options,
  value,
  fallback,
  onChange,
}: {
  options: ModelOption[]
  value: string
  /** Used when the typed model is cleared: the provider's default. */
  fallback: string
  onChange(model: string): void
}) {
  const listed = options.some((option) => option.id === value)
  const flash = useSavedFlash(value)
  const [otherChosen, setOtherChosen] = useState(false)
  // A new value (picked, typed or a provider switch) shows as whatever it is.
  useEffect(() => setOtherChosen(false), [value])
  const commitTyped = (typed: string): void => {
    const next = typed.trim() || fallback
    flash.expect(next)
    onChange(next)
  }

  if (options.length === 0)
    return (
      <span className="model-picker">
        <SavedNote shown={flash.saved} />
        <TextSetting value={value} onCommit={commitTyped} placeholder={fallback} />
      </span>
    )

  const other = !listed || otherChosen
  const ordered = [...options.filter((option) => !option.deprecated), ...options.filter((option) => option.deprecated)]
  return (
    <span className="model-picker">
      <SavedNote shown={flash.saved} />
      <select
        value={other ? OTHER : value}
        onChange={(event) => {
          if (event.target.value === OTHER) {
            setOtherChosen(true)
          } else {
            setOtherChosen(false)
            flash.expect(event.target.value)
            onChange(event.target.value)
          }
        }}
      >
        {ordered.map((option) => (
          <option key={option.id} value={option.id}>
            {optionLabel(option)}
          </option>
        ))}
        <option value={OTHER}>Other model…</option>
      </select>
      {other && <TextSetting value={listed ? '' : value} onCommit={commitTyped} placeholder="Model id" />}
    </span>
  )
}
