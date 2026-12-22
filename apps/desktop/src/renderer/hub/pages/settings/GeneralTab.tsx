import { useEffect, useState } from 'react'
import type { Permissions, PermissionState, UpdateState } from '@shared/types'
import { bridge } from '../../../shared/bridge'
import { Row, Section, Toggle } from '../../components'
import { TOUR_VERSION } from '../../whatsNew/release'
import { WhatsNew } from '../../whatsNew/WhatsNew'
import { updateStatusText } from '../../UpdateNotice'
import type { TabProps } from './fields'

const RETENTION: { label: string; days: number | null }[] = [
  { label: 'Forever', days: null },
  { label: '90 days', days: 90 },
  { label: '30 days', days: 30 },
  { label: '7 days', days: 7 },
]

/** Output, history and system: how text is delivered, what is kept, and what the app may do. */
export function GeneralTab({ settings, info, update, updateState }: TabProps & { updateState: UpdateState | null }) {
  const [permissions, setPermissions] = useState<Permissions | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    const refresh = (): void => void bridge.invoke('permissions:get').then(setPermissions)
    refresh()
    const timer = setInterval(refresh, 2500)
    return () => clearInterval(timer)
  }, [])

  return (
    <>
      {/* Text is delivered by pasting, but never left on the clipboard: what was copied before always
          comes back, and on macOS the text is marked so clipboard history apps skip it. */}
      <Section title="Output">
        <Row title="Add a space after each dictation" detail="So that one dictation followed by another reads as continuous text.">
          <Toggle
            label="Add a space after each dictation"
            checked={settings.paste.trailingSpace}
            onChange={(trailingSpace) => update({ paste: { trailingSpace } })}
          />
        </Row>
        <Row title="Add a full stop at the end" detail="Adds a period to ordinary dictations. Question marks and exclamation marks are kept when they fit.">
          <Toggle
            label="Add a full stop at the end"
            checked={settings.paste.addFinalPeriod}
            onChange={(addFinalPeriod) => update({ paste: { addFinalPeriod } })}
          />
        </Row>
        <Row title="Show the pill when idle" detail="A small marker along the bottom or either side of the screen. It always appears while recording.">
          <Toggle
            label="Show the pill when idle"
            checked={settings.pill.showWhenIdle}
            onChange={(showWhenIdle) => update({ pill: { showWhenIdle } })}
          />
        </Row>
      </Section>

      <Section title="History">
        <Row title="Keep a history" detail="Stored only on this computer.">
          <Toggle label="Keep a history" checked={settings.history.enabled} onChange={(enabled) => update({ history: { enabled } })} />
        </Row>
        <Row title="Keep entries for">
          <select
            value={settings.history.retentionDays ?? ''}
            onChange={(event) => update({ history: { retentionDays: event.target.value ? Number(event.target.value) : null } })}
          >
            {RETENTION.map((option) => (
              <option key={option.label} value={option.days ?? ''}>
                {option.label}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Delete all history" detail="This cannot be undone.">
          {confirmClear ? (
            <span className="confirm">
              <button type="button" className="button is-quiet" onClick={() => setConfirmClear(false)}>
                Keep
              </button>
              <button
                type="button"
                className="button is-danger"
                onClick={() => void bridge.invoke('history:clear').then(() => setConfirmClear(false))}
              >
                Delete everything
              </button>
            </span>
          ) : (
            <button type="button" className="button" onClick={() => setConfirmClear(true)}>
              Delete…
            </button>
          )}
        </Row>
      </Section>

      <Section title="System">
        {info.platform !== 'linux' && (
          <Row title="Open at login">
            <Toggle label="Open at login" checked={settings.launchAtLogin} onChange={(launchAtLogin) => update({ launchAtLogin })} />
          </Row>
        )}
        {permissions && (
          <>
            <Row title="Microphone access">
              <PermissionControl
                state={permissions.microphone}
                onRequest={() =>
                  permissions.microphone === 'denied'
                    ? void bridge.invoke('permissions:openSettings', 'microphone')
                    : void bridge.invoke('permissions:requestMicrophone').then(setPermissions)
                }
              />
            </Row>
            {permissions.accessibility !== 'not-needed' && (
              <Row title="Accessibility access" detail="Lets the shortcut work in every app and lets the result be typed for you.">
                <PermissionControl
                  state={permissions.accessibility}
                  onRequest={() => void bridge.invoke('permissions:requestAccessibility').then(setPermissions)}
                />
              </Row>
            )}
          </>
        )}
        {permissions && permissions.screen !== 'not-needed' && (
          <Row title="Screen recording access" detail="Needed to record the other side of a call and to answer questions about the screen.">
            <PermissionControl state={permissions.screen} onRequest={() => void bridge.invoke('permissions:openSettings', 'screen')} />
          </Row>
        )}
        <Row title="Global shortcut" detail="Whether key presses outside this window can be seen.">
          <span className={info.inputAvailable ? 'badge is-good' : 'badge is-warn'}>
            {info.inputAvailable ? 'Active' : 'Not available'}
          </span>
        </Row>
      </Section>

      {info.platform === 'darwin' && updateState && <UpdatesSection settings={settings} update={update} state={updateState} />}
    </>
  )
}

/** The version, where its update stands, and how updates are installed. */
function UpdatesSection({ settings, update, state }: Pick<TabProps, 'settings' | 'update'> & { state: UpdateState }) {
  const [tourOpen, setTourOpen] = useState(false)
  const busy = state.status === 'checking' || state.status === 'downloading'
  return (
    <Section title="Updates">
      <Row title={`Version ${state.currentVersion}`} detail={updateStatusText(state)}>
        {state.status === 'ready' ? (
          <button
            type="button"
            className="button is-primary"
            disabled={state.waitingFor !== null}
            onClick={() => void bridge.invoke('updates:install')}
          >
            Restart to update
          </button>
        ) : (
          <button
            type="button"
            className="button"
            disabled={busy || state.unavailable !== null}
            onClick={() => void bridge.invoke('updates:check')}
          >
            Check now
          </button>
        )}
      </Row>
      {(state.currentVersion === TOUR_VERSION || import.meta.env.DEV) && (
        <Row title="What’s new in Vocalis">
          <button type="button" className="button" onClick={() => setTourOpen(true)}>
            {import.meta.env.DEV ? 'Preview tour' : 'Replay tour'}
          </button>
          {tourOpen && <WhatsNew onClose={() => setTourOpen(false)} />}
        </Row>
      )}
      {!state.unavailable && (
        <>
          <Row
            title="Install updates automatically"
            detail="Restarts into a downloaded update after 10 minutes away, never during a meeting or a dictation. Otherwise it installs the next time Vocalis quits."
          >
            <Toggle
              label="Install updates automatically"
              checked={settings.updates.autoInstall}
              onChange={(autoInstall) => update({ updates: { autoInstall } })}
            />
          </Row>
          <Row title="Release channel" detail="Beta gets each release first, before it goes out to everyone.">
            <select
              value={settings.updates.channel}
              onChange={(event) => update({ updates: { channel: event.target.value === 'beta' ? 'beta' : 'stable' } })}
            >
              <option value="stable">Stable</option>
              <option value="beta">Beta</option>
            </select>
          </Row>
        </>
      )}
    </Section>
  )
}

function PermissionControl({ state, onRequest }: { state: PermissionState; onRequest(): void }) {
  if (state === 'granted' || state === 'not-needed') {
    return <span className="badge is-good">{state === 'granted' ? 'Allowed' : 'Not required'}</span>
  }
  return (
    <span className="confirm">
      <span className="badge is-warn">{state === 'denied' ? 'Not allowed' : 'Not asked yet'}</span>
      <button type="button" className="button" onClick={onRequest}>
        {state === 'denied' ? 'Open System Settings' : 'Allow'}
      </button>
    </span>
  )
}
