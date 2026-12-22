import type { Platform } from '../types'
import { callAppById, identifyCallApp, type CallApp, type ProgramIdentity } from './callApps'
import { CALL_SERVICE_NAMES, browserFromTitle, isCallEndedTitle, parseCallTitle, parseCallUrl, type CallService } from './callLinks'

/** A program using the microphone, as the system reports it. */
export interface MicHolder extends ProgramIdentity {
  pid?: number | null
}

/** A top-level window: its title, and its address when it is a browser and the system shows it. */
export interface WindowInfo extends ProgramIdentity {
  title: string
  url?: string | null
  pid?: number | null
}

/** One look at the system: who has the microphone, and which windows are open. */
export interface CallObservation {
  /**
   * The programs using the microphone, the app's own excluded. `null` when this system cannot
   * say (the tool is missing, or an older macOS that only knows the microphone is busy).
   */
  holders: MicHolder[] | null
  /** Whether anything at all is using the microphone; `null` when unknown. */
  micInUse?: boolean | null
  /** The app in front, used with `micInUse` when the holders are unknown. */
  frontmost?: ProgramIdentity | null
  /**
   * The app itself is recording, so where the system cannot say who holds the microphone,
   * "in use" cannot be told apart from the app's own use (`micInUse` is then `null`).
   */
  ownRecording?: boolean
  /** Windows worth checking for call pages. Empty when titles were not read. */
  windows: WindowInfo[]
}

/** A call going on right now. */
export interface ActiveCall {
  /** The same call keeps the same key for as long as it lasts. */
  key: string
  /** A call app's id, or the browser's for a call in a browser. */
  appId: string
  /** What to call it: "Zoom", "Google Meet in Chrome". */
  label: string
  source: 'app' | 'browser'
  service: CallService | null
  /** The meeting code, when the page shows it. */
  code: string | null
  /** The app or page is showing its "call ended" screen. */
  ended: boolean
}

function windowApp(shown: WindowInfo, platform: Platform): CallApp | null {
  return identifyCallApp(shown, platform)
}

/**
 * Works out which calls are going on from one observation, and the calls seen the time before.
 *
 * - A call app holding the microphone is a call.
 * - A browser is on a call when it holds the microphone and one of its windows shows a call
 *   page. When the system cannot say who holds the microphone, the call page alone counts if the
 *   microphone is known to be in use, or if nothing at all is known about it.
 * - A browser call stays on while that browser still holds the microphone, even once its page is
 *   out of sight: titles show only the tab in front, and switching tabs does not end a call. It
 *   ends when the browser lets go of the microphone, shows another call, or shows "call ended".
 * - On systems that only know the microphone is busy, the app in front counts if it is a call
 *   app. Once found, that call stays on for as long as the microphone stays busy, whichever app is
 *   in front; the app in front only says which app it is.
 */
export function activeCalls(observation: CallObservation, platform: Platform, previous: readonly ActiveCall[] = []): ActiveCall[] {
  const calls = new Map<string, ActiveCall>()
  const holders = observation.holders
  const micUnknown = holders === null
  const apps = (holders ?? []).map((holder) => identifyCallApp(holder, platform)).filter((app): app is CallApp => app !== null)
  /** Holders unknown, and the microphone busy (or busy for all we know, while the app records too). */
  const unknownButBusy = micUnknown && (observation.micInUse === true || (observation.micInUse == null && observation.ownRecording === true))

  const nativeApps = apps.filter((app) => !app.browser)
  if (micUnknown) {
    // The call found earlier keeps the busy microphone; another app coming to the front is not a new call.
    const kept = unknownButBusy ? previous.filter((call) => call.source === 'app') : []
    for (const call of kept) {
      const app = callAppById(call.appId)
      if (app) nativeApps.push(app)
    }
    if (kept.length === 0 && observation.micInUse === true && observation.frontmost) {
      const front = identifyCallApp(observation.frontmost, platform)
      if (front && !front.browser) nativeApps.push(front)
    }
  }
  for (const app of nativeApps) {
    const ended = observation.windows.some((shown) => windowApp(shown, platform)?.id === app.id && isCallEndedTitle(shown.title))
    calls.set(`app:${app.id}`, { key: `app:${app.id}`, appId: app.id, label: app.name, source: 'app', service: null, code: null, ended })
  }

  const browsersOnMic = new Set(apps.filter((app) => app.browser).map((app) => app.id))
  /** Whether this browser (`null`: one not known) holds the microphone, as far as can be told. */
  const browserOnMic = (browserId: string | null): boolean => {
    if (micUnknown) return observation.micInUse !== false
    return browserId ? browsersOnMic.has(browserId) : browsersOnMic.size > 0
  }
  /** Browsers showing a call page now: a call kept from before in the same browser has been replaced. */
  const showing = new Set<string>()
  for (const shown of observation.windows) {
    const link = (shown.url ? parseCallUrl(shown.url) : null) ?? parseCallTitle(shown.title)
    if (!link) continue
    const app = windowApp(shown, platform)
    if (app && !app.browser) continue // a call app's own window; the app itself is the call
    const browserId = app?.id ?? browserFromTitle(shown.title)
    if (!browserOnMic(browserId)) continue
    showing.add(browserId ?? 'browser')
    const key = `web:${link.service}:${link.code ?? browserId ?? 'browser'}`
    if (calls.has(key)) continue
    const browserName = browserId ? (callAppById(browserId)?.name ?? null) : null
    const service = CALL_SERVICE_NAMES[link.service]
    calls.set(key, {
      key,
      appId: browserId ?? 'browser',
      label: browserName ? `${service} in ${browserName}` : service,
      source: 'browser',
      service: link.service,
      code: link.code,
      ended: isCallEndedTitle(shown.title),
    })
  }

  // Browser calls out of sight: kept while their browser still holds the microphone.
  for (const call of previous) {
    if (call.source !== 'browser' || calls.has(call.key) || showing.has(call.appId)) continue
    const browserId = call.appId === 'browser' ? null : call.appId
    const stillOnMic = micUnknown ? unknownButBusy : browserOnMic(browserId)
    if (stillOnMic) calls.set(call.key, call)
  }
  return [...calls.values()]
}
