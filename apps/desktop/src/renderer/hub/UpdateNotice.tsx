import type { UpdateState } from '@shared/types'
import { bridge } from '../shared/bridge'
import { Icon } from './components'
import './updates.css'

const install = (): void => void bridge.invoke('updates:install')

/**
 * The Update button at the foot of the sidebar, shown once a new version has been downloaded.
 * One click restarts into it; during a meeting or a dictation it waits for the recording to end.
 */
export function UpdateButton({ state }: { state: UpdateState | null }) {
  if (!state || state.unavailable || state.status !== 'ready') return null
  if (state.waitingFor) {
    return (
      <div className="update-button is-waiting" role="status">
        <Icon name="refresh" />
        Updates after the {state.waitingFor}
      </div>
    )
  }
  return (
    <button type="button" className="update-button" onClick={install} title={`Restart into Vocalis ${state.version}`}>
      <Icon name="download" />
      Update to {state.version}
    </button>
  )
}

/** Shown above every page while this version is below the feed's minimum supported version. */
export function RequiredUpdateBanner({ state }: { state: UpdateState | null }) {
  if (!state || state.unavailable || !state.required) return null
  const ready = state.status === 'ready'
  return (
    <div className="update-banner" role="alert">
      <span>
        <strong>This version of Vocalis is no longer supported.</strong>{' '}
        {ready
          ? state.waitingFor
            ? `Vocalis ${state.version} installs when the ${state.waitingFor} ends.`
            : `Vocalis ${state.version} is ready to install.`
          : state.status === 'downloading'
            ? `Downloading the update… ${state.progress ?? 0}%`
            : 'Check for the update to keep using it.'}
      </span>
      {ready && !state.waitingFor && (
        <button type="button" className="button is-primary" onClick={install}>
          Update now
        </button>
      )}
      {!ready && state.status !== 'downloading' && state.status !== 'checking' && (
        <button type="button" className="button" onClick={() => void bridge.invoke('updates:check')}>
          Check for updates
        </button>
      )}
    </div>
  )
}

/** One line on where the update stands, for Settings. */
export function updateStatusText(state: UpdateState): string {
  if (state.unavailable) return state.unavailable
  switch (state.status) {
    case 'checking':
      return 'Checking for updates…'
    case 'downloading':
      return `Downloading ${state.version ?? 'the update'}… ${state.progress ?? 0}%`
    case 'ready':
      return state.waitingFor
        ? `Version ${state.version} is ready and installs when the ${state.waitingFor} ends.`
        : `Version ${state.version} is ready to install.`
    case 'error':
      return `The last check failed: ${state.error ?? 'unknown error'}`
    case 'up-to-date':
      return `Up to date${state.checkedAt ? `, checked ${new Date(state.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}.`
    default:
      return 'Checks for updates in the background.'
  }
}
