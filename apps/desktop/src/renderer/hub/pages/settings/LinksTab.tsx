import { useState } from 'react'
import { modelAllowedFor } from '@undertone/core/providers'
import { bridge } from '../../../shared/bridge'
import { Row, Section, Toggle } from '../../components'
import { cleanupServiceName } from '../../services'
import { useLinksStatus, type TabProps } from './fields'

export function LinksTab({ settings, update }: TabProps) {
  const linksStatus = useLinksStatus()
  const [confirmClearLinks, setConfirmClearLinks] = useState(false)
  return (
    <Section title="Copied links">
      <Row title="Keep copied links" detail="Web links you copy are kept on this computer so you can find them again. Links with passwords or tokens in them, sign-in and webhook links, local addresses and password-manager pages are never kept.">
        <Toggle label="Keep copied links" checked={settings.links.enabled} onChange={(enabled) => update({ links: { enabled } })} />
      </Row>
      <Row
        title="Look up page titles"
        detail="Reads the first 64 KB of each link's page from the site it points to, to show its title. Only public sites are contacted: links to your local network or intranet, and sign-in, confirmation and unsubscribe links, are never opened."
      >
        <Toggle label="Look up page titles" checked={settings.links.lookupTitles} onChange={(lookupTitles) => update({ links: { lookupTitles } })} />
      </Row>
      <Row
        title="Label links with the cleanup model"
        detail={
          modelAllowedFor(settings.cleanup, 'links')
            ? `When no title is found, sends the link (and nothing else) to ${cleanupServiceName(settings)} for a short label. Sign-in and other one-time links, and links to your local network or intranet, are never sent.`
            : 'Needs the cleanup model, which is switched off.'
        }
      >
        <Toggle
          label="Label links with the cleanup model"
          checked={settings.links.modelLabels}
          onChange={(modelLabels) => update({ links: { modelLabels } })}
        />
      </Row>
      <Row title="Delete all copied links" detail={linksStatus ? `${linksStatus.count} kept. Pinned links are deleted too.` : undefined}>
        {confirmClearLinks ? (
          <span className="confirm">
            <button type="button" className="button is-quiet" onClick={() => setConfirmClearLinks(false)}>
              Keep
            </button>
            <button
              type="button"
              className="button is-danger"
              onClick={() => void bridge.invoke('links:clear').then(() => setConfirmClearLinks(false))}
            >
              Delete all links
            </button>
          </span>
        ) : (
          <button type="button" className="button" disabled={linksStatus?.count === 0} onClick={() => setConfirmClearLinks(true)}>
            Delete…
          </button>
        )}
      </Row>
      <p className="card-note">Unpinned links not copied for 180 days are deleted, and at most 5,000 are kept.</p>
    </Section>
  )
}
