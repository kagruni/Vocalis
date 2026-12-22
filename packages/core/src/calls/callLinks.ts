// Calls in a browser are recognised from the tab: its address where the system lets us read it
// (macOS, through Accessibility), else the window title, which shows the active tab's title.
// Both give the service and, where present, the meeting code, which is matched against the
// call links in calendar events.

export type CallService = 'meet' | 'zoom' | 'teams' | 'webex' | 'whereby' | 'jitsi'

export const CALL_SERVICE_NAMES: Record<CallService, string> = {
  meet: 'Google Meet',
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  whereby: 'Whereby',
  jitsi: 'Jitsi Meet',
}

export interface CallLink {
  service: CallService
  /** The meeting's code, normalised (see `normalizeCallCode`); `null` when the page does not show it. */
  code: string | null
}

const MEET_CODE = '[a-z]{3}-[a-z]{4}-[a-z]{3}'

/** Address patterns. Each must identify one meeting, so the app's home pages do not count. */
const URL_PATTERNS: { service: CallService; pattern: RegExp }[] = [
  { service: 'meet', pattern: new RegExp(`^meet\\.google\\.com/(${MEET_CODE})(?![a-z-])`, 'i') },
  { service: 'zoom', pattern: /^(?:[\w-]+\.)*zoom\.(?:us|com)\/(?:j|w|s|wc(?:\/join)?)\/(\d{9,12})\b/i },
  { service: 'zoom', pattern: /^(?:[\w-]+\.)*zoom\.(?:us|com)\/my\/([\w.-]+)/i },
  { service: 'teams', pattern: /^teams\.(?:microsoft|live)\.com\/l\/meetup-join\/[^/]*?(meeting_[\w-]+)/i },
  { service: 'teams', pattern: /^teams\.live\.com\/meet\/(\d{6,})/i },
  { service: 'webex', pattern: /^[\w-]+\.webex\.com\/(?:meet|join)\/([\w.-]+)/i },
  { service: 'webex', pattern: /^[\w-]+\.webex\.com\/[\w-]+\/j\.php\?.*\bMTID=(\w+)/i },
  { service: 'whereby', pattern: /^whereby\.com\/(?!user\b|information\b|org\b)([\w-]{2,})/i },
  { service: 'jitsi', pattern: /^meet\.jit\.si\/(?!static\b)([\w-]{2,})/i },
]

/** Window-title patterns, as browsers show them ("Meet – abc-defg-hij - Google Chrome"). */
const TITLE_PATTERNS: { service: CallService; pattern: RegExp }[] = [
  { service: 'meet', pattern: new RegExp(`\\bMeet\\s*[-–—:|]\\s*(${MEET_CODE})\\b`, 'i') },
  { service: 'meet', pattern: new RegExp(`^(${MEET_CODE})\\s*[-–—|]\\s*Google Meet\\b`, 'i') },
  { service: 'zoom', pattern: /\bZoom (?:Meeting|Webinar)\b()/i },
  { service: 'teams', pattern: /\b(?:Meeting|Call)\b[^|]*\|\s*Microsoft Teams\b()/i },
  { service: 'webex', pattern: /\b(?:Cisco )?Webex Meetings?\b()/i },
  { service: 'jitsi', pattern: /^([\w-]{2,}) \| Jitsi Meet\b/i },
]

/** Titles a call app or call page shows once the call is over. */
const ENDED_TITLES: RegExp[] = [
  /\bcall ended\b/i,
  /\bmeeting (?:has )?ended\b/i,
  /\bthe host (?:has )?ended (?:this|the) meeting\b/i,
  /\byou left the (?:meeting|call)\b/i,
  /\bthanks for (?:joining|attending)\b/i,
]

/** `https://www.Meet.google.com/abc?x` → `meet.google.com/abc?x`. */
function stripScheme(url: string): string {
  return url
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^www\./i, '')
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** One spelling per meeting: lower case, Zoom ids without spaces or dashes. */
export function normalizeCallCode(service: CallService, code: string): string {
  const plain = decode(code).trim().toLowerCase()
  if (service === 'zoom' && /^[\d\s-]+$/.test(plain)) return plain.replace(/\D/g, '')
  return plain
}

/** The call an address points to: a meeting on a known service, with its code. */
export function parseCallUrl(url: string): CallLink | null {
  const bare = stripScheme(decode(url))
  for (const { service, pattern } of URL_PATTERNS) {
    const match = pattern.exec(bare)
    if (match?.[1]) return { service, code: normalizeCallCode(service, match[1]) }
  }
  return null
}

/** The call a browser window's title shows, if it is a call page. */
export function parseCallTitle(title: string): CallLink | null {
  for (const { service, pattern } of TITLE_PATTERNS) {
    const match = pattern.exec(title)
    if (match) return { service, code: match[1] ? normalizeCallCode(service, match[1]) : null }
  }
  return null
}

/** Whether a window title says the call is over ("Meeting ended", "You left the meeting"). */
export function isCallEndedTitle(title: string): boolean {
  return ENDED_TITLES.some((pattern) => pattern.test(title))
}

/** Browser names that browsers append to their window titles, to tell which browser a window is. */
const BROWSER_SUFFIXES: { id: string; pattern: RegExp }[] = [
  { id: 'chrome', pattern: /[-–—]\s*(?:Google Chrome|Chromium)\s*$/i },
  { id: 'edge', pattern: /[-–—]\s*Microsoft\W{0,3}Edge\s*$/i },
  { id: 'brave', pattern: /[-–—]\s*Brave\s*$/i },
  { id: 'firefox', pattern: /[-–—]\s*(?:Mozilla Firefox|Firefox)\s*$/i },
  { id: 'vivaldi', pattern: /[-–—]\s*Vivaldi\s*$/i },
  { id: 'opera', pattern: /[-–—]\s*Opera\s*$/i },
]

/** Which browser a window belongs to, judging only by its title. */
export function browserFromTitle(title: string): string | null {
  return BROWSER_SUFFIXES.find(({ pattern }) => pattern.test(title))?.id ?? null
}
