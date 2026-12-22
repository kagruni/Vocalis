import { useEffect, useState } from 'react'
import { OFFER_MS, type CallOffer, type CallOfferAction } from '@undertone/core/calls'
import { bridge } from '../shared/bridge'

/** The words on the card for each kind of offer. */
function wording(offer: CallOffer): { label: string; title: string; detail: string } {
  if (offer.kind === 'autoStart') {
    return {
      label: 'Notes started',
      title: 'Take notes for every call?',
      detail: 'Notes would start by themselves whenever a call begins. You can change this in Settings.',
    }
  }
  if (offer.kind === 'calendar') {
    return { label: 'Starting now', title: offer.event?.title ?? 'Meeting', detail: 'Take notes for this meeting?' }
  }
  const app = offer.call?.label ?? 'A call'
  return offer.event
    ? { label: 'Meeting detected', title: offer.event.title, detail: `${app} · Take notes for this call?` }
    : { label: 'Meeting detected', title: app, detail: 'Take notes for this call?' }
}

/** "Meeting detected": offers notes for a call or a calendar event, and goes away by itself. */
export function CallCard() {
  const [offer, setOffer] = useState<CallOffer | null>(null)
  useEffect(() => {
    void bridge.invoke('calls:offer').then(setOffer)
    return bridge.on('calls:offerChanged', setOffer)
  }, [])

  if (!offer) return null
  const respond = (action: CallOfferAction): void => void bridge.invoke('calls:respond', offer.id, action)
  const { label, title, detail } = wording(offer)
  const remainingMs = Math.max(0, offer.expiresAt - Date.now())
  const shown = Math.min(1, remainingMs / OFFER_MS)
  return (
    <div className={`call-card call-${offer.kind}`} role="dialog" aria-label={label}>
      <div className="call-head">
        <span className="call-dot" aria-hidden="true" />
        <span className="call-label">{label}</span>
        <button type="button" className="call-close" aria-label="Close" onClick={() => respond(offer.kind === 'autoStart' ? 'notNow' : 'decline')}>
          ×
        </button>
      </div>
      <div className="call-title">{title}</div>
      <div className="call-detail">{detail}</div>
      <div className="call-actions">
        {offer.kind === 'autoStart' ? (
          <>
            <button type="button" className="call-primary" onClick={() => respond('enableAutoStart')}>
              Turn on
            </button>
            <button type="button" onClick={() => respond('notNow')}>
              Not now
            </button>
          </>
        ) : (
          <>
            <button type="button" className="call-primary" onClick={() => respond('take')}>
              Take notes
            </button>
            <button type="button" onClick={() => respond('decline')}>
              {offer.kind === 'calendar' ? 'Not now' : 'Not this call'}
            </button>
            {offer.canAlways && (
              <button type="button" className="call-quiet" onClick={() => respond('always')}>
                Always take notes
              </button>
            )}
          </>
        )}
      </div>
      <div className="call-timer" aria-hidden="true">
        <span key={offer.id} style={{ animationDuration: `${remainingMs}ms`, ['--from' as string]: shown }} />
      </div>
    </div>
  )
}
