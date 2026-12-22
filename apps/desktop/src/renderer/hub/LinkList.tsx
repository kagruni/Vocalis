import { useCallback, useEffect, useState } from 'react'
import type { CopiedLink } from '@undertone/core/links'
import type { Platform, Settings } from '@undertone/core/types'
import { bridge } from '../shared/bridge'
import { domainHue, domainInitial, linkTitle, relativeTime, shortAddress } from '../shared/links'
import { Empty, IconButton, Keys } from './components'

const TITLE_SOURCE = { anchor: 'from the copied text', page: 'from the page', model: 'written by the model' } as const

/** The copied-link history on the History page: everything, with the picker's actions. */
export function LinkList({ search, settings, platform }: { search: string; settings: Settings; platform: Platform }) {
  const [links, setLinks] = useState<CopiedLink[]>([])
  const [copied, setCopied] = useState<string | null>(null)

  const load = useCallback(() => {
    void bridge.invoke('links:list', { search, limit: 500 }).then(setLinks)
  }, [search])
  useEffect(() => {
    const timer = setTimeout(load, search ? 150 : 0)
    return () => clearTimeout(timer)
  }, [load, search])
  useEffect(() => bridge.on('links:changed', load), [load])

  const copy = (link: CopiedLink): void => {
    void bridge.invoke('links:copy', link.url)
    setCopied(link.url)
    setTimeout(() => setCopied((current) => (current === link.url ? null : current)), 1200)
  }

  const pinned = links.filter((link) => link.pinned)
  const rest = links.filter((link) => !link.pinned)
  const shortcut = settings.shortcuts.fetchLinks

  return (
    <>
      {!settings.links.enabled && (
        <div className="notice">Copied-link history is switched off, so new links are not being collected. Turn it on in Settings.</div>
      )}
      {links.length === 0 ? (
        <Empty title={search ? 'No links match that search' : 'No copied links yet'}>
          {!search && (
            <>
              Copy a web link in any app and it is kept here, so you can find it again
              {shortcut.length > 0 ? (
                <>
                  {' '}
                  with <Keys shortcut={shortcut} platform={platform} />
                </>
              ) : null}
              .
            </>
          )}
        </Empty>
      ) : (
        [
          { label: 'Pinned', items: pinned },
          { label: pinned.length > 0 ? 'Everything else' : 'Most recent first', items: rest },
        ]
          .filter((group) => group.items.length > 0)
          .map((group) => (
            <div key={group.label} className="history-group">
              <div className="history-day">{group.label}</div>
              <div className="card">
                {group.items.map((link) => (
                  <article key={link.url} className="history-item link-item">
                    <span className="link-badge" style={{ ['--hue' as string]: domainHue(link.domain) }}>
                      {domainInitial(link.domain)}
                    </span>
                    <div className="link-body">
                      <div className="history-meta">
                        <span>{relativeTime(link.lastCopiedAt)}</span>
                        <span>{link.domain}</span>
                        {link.copyCount > 1 && <span>copied {link.copyCount}×</span>}
                        {link.titleSource && <span className="badge">title {TITLE_SOURCE[link.titleSource]}</span>}
                        {link.lookupStatus === 'pending' && <span className="badge">finding the title…</span>}
                      </div>
                      <div className="link-title">{linkTitle(link)}</div>
                      {link.title && <div className="link-url">{shortAddress(link.url)}</div>}
                    </div>
                    <div className="history-actions">
                      <IconButton icon={copied === link.url ? 'check' : 'copy'} label="Copy" onClick={() => copy(link)} />
                      <IconButton icon="external" label="Open and copy" onClick={() => void bridge.invoke('links:open', link.url)} />
                      <IconButton
                        icon="pin"
                        label={link.pinned ? 'Unpin' : 'Pin'}
                        onClick={() => void bridge.invoke('links:pin', link.url, !link.pinned)}
                      />
                      <IconButton icon="trash" label="Remove" danger onClick={() => void bridge.invoke('links:delete', link.url)} />
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))
      )}
    </>
  )
}
