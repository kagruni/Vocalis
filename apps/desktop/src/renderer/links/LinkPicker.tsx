import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { CopiedLink } from '@undertone/core/links'
import type { LinkPickerView } from '@shared/types'
import { bridge } from '../shared/bridge'
import { useAppInfo, useSettings } from '../shared/hooks'
import { domainHue, domainInitial, linkTitle, relativeTime, shortAddress } from '../shared/links'

const EMPTY: LinkPickerView = { pinned: [], recent: [], frequent: [], results: null }

interface Group {
  title: string
  links: CopiedLink[]
}

/**
 * The copied-link picker. Keyboard first: type to search, arrows to move, Enter copies,
 * ⌘/Ctrl+Enter opens and copies, ⌘/Ctrl+P pins, Delete removes, Esc closes.
 */
export function LinkPicker() {
  const [settings] = useSettings()
  const info = useAppInfo(60_000)
  const [search, setSearch] = useState('')
  const [view, setView] = useState<LinkPickerView>(EMPTY)
  const [selected, setSelected] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const mac = (info?.platform ?? 'darwin') === 'darwin'
  const mod = mac ? '⌘' : 'Ctrl+'

  const load = useCallback(() => {
    void bridge.invoke('links:picker', search).then(setView)
  }, [search])
  useEffect(load, [load])
  useEffect(() => bridge.on('links:changed', load), [load])
  useEffect(
    () =>
      bridge.on('links:pickerShown', () => {
        setSearch('')
        setSelected(0)
        input.current?.focus()
      }),
    [],
  )
  useEffect(() => {
    const focus = (): void => input.current?.focus()
    window.addEventListener('focus', focus)
    focus()
    return () => window.removeEventListener('focus', focus)
  }, [])

  const groups = useMemo<Group[]>(() => {
    if (view.results) return [{ title: 'Results', links: view.results }]
    return [
      { title: 'Pinned', links: view.pinned },
      { title: 'Recent', links: view.recent },
      { title: 'Frequent', links: view.frequent },
    ].filter((group) => group.links.length > 0)
  }, [view])
  const flat = useMemo(() => groups.flatMap((group) => group.links), [groups])
  const current = flat[Math.min(selected, flat.length - 1)] ?? null

  useEffect(() => setSelected(0), [search])
  useEffect(() => {
    list.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' })
  }, [selected, flat])

  const copy = (link: CopiedLink): void => void bridge.invoke('links:copy', link.url)
  const open = (link: CopiedLink): void => void bridge.invoke('links:open', link.url)
  const pin = (link: CopiedLink): void => void bridge.invoke('links:pin', link.url, !link.pinned)
  const remove = (link: CopiedLink): void => void bridge.invoke('links:delete', link.url)
  const close = (): void => void bridge.invoke('links:hidePicker')

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const withMod = mac ? event.metaKey : event.ctrlKey
    const field = event.currentTarget
    const caretAtEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length
    if (event.key === 'ArrowDown') {
      setSelected((index) => Math.min(index + 1, Math.max(flat.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      setSelected((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter' && current) {
      if (withMod) open(current)
      else copy(current)
    } else if (withMod && event.key.toLowerCase() === 'p' && current) {
      pin(current)
    } else if (current && ((event.key === 'Delete' && caretAtEnd) || (mac && event.metaKey && event.key === 'Backspace'))) {
      remove(current)
    } else if (event.key === 'Escape') {
      if (search) setSearch('')
      else close()
    } else {
      return
    }
    event.preventDefault()
  }

  const off = settings && !settings.links.enabled
  let index = -1
  return (
    <div className="picker">
      <header className="picker-search">
        <svg className="picker-search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <circle cx="9" cy="9" r="5" />
          <path d="m13 13 3.5 3.5" />
        </svg>
        <input
          ref={input}
          value={search}
          placeholder="Search copied links"
          spellCheck={false}
          autoFocus
          aria-label="Search copied links"
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="picker-close" aria-label="Close" onClick={close}>
          Esc
        </button>
      </header>

      <div className="picker-list" ref={list} role="listbox" aria-label="Copied links">
        {off && <div className="picker-note">Copied-link history is switched off. Turn it on in Settings to collect new links.</div>}
        {flat.length === 0 ? (
          <div className="picker-empty">
            {search ? (
              'Nothing matches that search.'
            ) : (
              <>
                <strong>No links yet</strong>
                <span>Copy a web link anywhere and it will be waiting here.</span>
              </>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.title}>
              <h2>{group.title}</h2>
              {group.links.map((link) => {
                index += 1
                const position = index
                const isSelected = position === Math.min(selected, flat.length - 1)
                return (
                  <div
                    key={`${group.title}:${link.url}`}
                    role="option"
                    aria-selected={isSelected}
                    className={isSelected ? 'picker-item is-selected' : 'picker-item'}
                    onMouseMove={() => position !== selected && setSelected(position)}
                    onClick={() => copy(link)}
                  >
                    <span className="picker-badge" style={{ ['--hue' as string]: domainHue(link.domain) }}>
                      {domainInitial(link.domain)}
                    </span>
                    <span className="picker-text">
                      <span className="picker-title">{linkTitle(link)}</span>
                      <span className="picker-address">
                        {link.title ? shortAddress(link.url) : link.domain} · {relativeTime(link.lastCopiedAt)}
                        {link.copyCount > 1 && ` · copied ${link.copyCount}×`}
                      </span>
                    </span>
                    {link.pinned && <span className="picker-pin" title="Pinned">●</span>}
                    <span className="picker-actions">
                      <button type="button" title={`Open and copy (${mod}Enter)`} onClick={(event) => (event.stopPropagation(), open(link))}>
                        Open
                      </button>
                      <button type="button" title={`${link.pinned ? 'Unpin' : 'Pin'} (${mod}P)`} onClick={(event) => (event.stopPropagation(), pin(link))}>
                        {link.pinned ? 'Unpin' : 'Pin'}
                      </button>
                      <button type="button" title="Remove (Delete)" onClick={(event) => (event.stopPropagation(), remove(link))}>
                        Remove
                      </button>
                    </span>
                  </div>
                )
              })}
            </section>
          ))
        )}
      </div>

      <footer className="picker-keys">
        <span>
          <kbd>↵</kbd> copy
        </span>
        <span>
          <kbd>{mod}↵</kbd> open
        </span>
        <span>
          <kbd>{mod}P</kbd> pin
        </span>
        <span>
          <kbd>{mac ? '⌘⌫' : 'Del'}</kbd> remove
        </span>
      </footer>
    </div>
  )
}
