import type { Platform } from '../types'

/**
 * An app that people make calls in. A program holding the microphone is matched against this
 * table to tell a call from, say, a voice memo. Browsers are listed too, but a browser only
 * counts as being on a call when one of its windows shows a call page (see `callLinks.ts`).
 */
export interface CallApp {
  /** Stable identifier, used in settings (the ignore list) and in call keys. */
  id: string
  name: string
  /** macOS bundle identifiers. A helper process (`<id>.helper`) counts as its app. */
  mac: string[]
  /** Windows executable names, and Store package family names (prefix before the `_`). */
  windows: string[]
  /** Linux process names, as `application.process.binary` reports them. */
  linux: string[]
  /** Other names the app goes by (localized names, `application.name`), matched case-insensitively. */
  aliases?: string[]
  browser?: boolean
}

/** Native call apps first, then browsers. Identifiers are kept as data: apps rename themselves. */
export const CALL_APPS: readonly CallApp[] = [
  { id: 'zoom', name: 'Zoom', mac: ['us.zoom.xos'], windows: ['zoom.exe'], linux: ['zoom', 'zoom.real', 'zoomlauncher'], aliases: ['zoom.us', 'zoom workplace'] },
  {
    id: 'teams',
    name: 'Microsoft Teams',
    mac: ['com.microsoft.teams', 'com.microsoft.teams2'],
    windows: ['ms-teams.exe', 'teams.exe', 'msteams'],
    linux: ['teams', 'teams-for-linux'],
    aliases: ['microsoft teams', 'microsoft teams classic', 'teams for linux'],
  },
  { id: 'slack', name: 'Slack', mac: ['com.tinyspeck.slackmacgap'], windows: ['slack.exe'], linux: ['slack'] },
  { id: 'facetime', name: 'FaceTime', mac: ['com.apple.FaceTime'], windows: [], linux: [] },
  {
    id: 'webex',
    name: 'Webex',
    mac: ['Cisco-Systems.Spark', 'com.webex.meetingmanager', 'com.cisco.webexmeetingsapp'],
    windows: ['ciscocollabhost.exe', 'webexmta.exe', 'atmgr.exe', 'webex.exe'],
    linux: ['ciscocollabhost', 'webex'],
    aliases: ['cisco webex meetings'],
  },
  { id: 'discord', name: 'Discord', mac: ['com.hnc.Discord'], windows: ['discord.exe'], linux: ['discord'] },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    mac: ['net.whatsapp.WhatsApp', 'desktop.WhatsApp'],
    windows: ['whatsapp.exe', '5319275a.whatsappdesktop'],
    linux: ['whatsapp', 'whatsapp-for-linux'],
  },
  { id: 'signal', name: 'Signal', mac: ['org.whispersystems.signal-desktop'], windows: ['signal.exe'], linux: ['signal-desktop'] },
  { id: 'skype', name: 'Skype', mac: ['com.skype.skype'], windows: ['skype.exe', 'microsoft.skypeapp'], linux: ['skypeforlinux'] },
  {
    id: 'goto',
    name: 'GoTo Meeting',
    mac: ['com.logmein.GoToMeeting', 'com.logmein.goto', 'com.goto.goto'],
    windows: ['g2mcomm.exe', 'goto.exe', 'gotomeeting.exe'],
    linux: ['goto'],
    aliases: ['goto', 'gotomeeting'],
  },
  {
    id: 'ringcentral',
    name: 'RingCentral',
    mac: ['com.ringcentral.glip', 'com.ringcentral.meetings', 'com.ringcentral.RingCentral'],
    windows: ['ringcentral.exe', 'ringcentralmeetings.exe'],
    linux: ['ringcentral'],
  },
  { id: 'around', name: 'Around', mac: ['co.teamport.around'], windows: ['around.exe'], linux: ['around'] },
  { id: 'tuple', name: 'Tuple', mac: ['app.tuple.app'], windows: ['tuple.exe'], linux: ['tuple'] },
  { id: 'pop', name: 'Pop', mac: ['com.pop.pop.app'], windows: ['pop.exe'], linux: ['pop'] },
  { id: 'whereby', name: 'Whereby', mac: ['com.whereby.app', 'com.whereby.desktop'], windows: ['whereby.exe'], linux: ['whereby'] },
  { id: 'aircall', name: 'Aircall', mac: ['com.aircall.desktop', 'com.electron.aircall'], windows: ['aircall.exe'], linux: ['aircall'] },
  { id: 'dialpad', name: 'Dialpad', mac: ['com.dialpad.desktop', 'com.dialpad.dialpad'], windows: ['dialpad.exe'], linux: ['dialpad'] },
  { id: 'zoho-meeting', name: 'Zoho Meeting', mac: ['com.zoho.meeting'], windows: ['zohomeeting.exe'], linux: ['zohomeeting'] },
  { id: 'bluejeans', name: 'BlueJeans', mac: ['com.bluejeansnet.Blue'], windows: ['bluejeans.exe'], linux: ['bluejeans', 'bluejeans-v2'] },
  { id: 'chime', name: 'Amazon Chime', mac: ['com.amazon.Amazon-Chime'], windows: ['chime.exe'], linux: [], aliases: ['chime'] },

  {
    id: 'chrome',
    name: 'Chrome',
    mac: ['com.google.Chrome', 'org.chromium.Chromium'],
    windows: ['chrome.exe', 'chromium.exe'],
    linux: ['chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'],
    aliases: ['google chrome', 'chromium'],
    browser: true,
  },
  { id: 'arc', name: 'Arc', mac: ['company.thebrowser.Browser'], windows: ['arc.exe'], linux: [], browser: true },
  { id: 'edge', name: 'Edge', mac: ['com.microsoft.edgemac'], windows: ['msedge.exe'], linux: ['msedge', 'microsoft-edge'], aliases: ['microsoft edge'], browser: true },
  { id: 'brave', name: 'Brave', mac: ['com.brave.Browser'], windows: ['brave.exe'], linux: ['brave', 'brave-browser'], aliases: ['brave browser'], browser: true },
  { id: 'firefox', name: 'Firefox', mac: ['org.mozilla.firefox'], windows: ['firefox.exe'], linux: ['firefox', 'firefox-bin', 'firefox-esr'], aliases: ['mozilla firefox'], browser: true },
  // Safari captures audio in WebKit's GPU process, which is not Safari's own bundle.
  { id: 'safari', name: 'Safari', mac: ['com.apple.Safari', 'com.apple.WebKit.GPU'], windows: [], linux: [], browser: true },
  { id: 'vivaldi', name: 'Vivaldi', mac: ['com.vivaldi.Vivaldi'], windows: ['vivaldi.exe'], linux: ['vivaldi', 'vivaldi-bin'], browser: true },
  { id: 'opera', name: 'Opera', mac: ['com.operasoftware.Opera'], windows: ['opera.exe'], linux: ['opera'], browser: true },
]

/** What the system says about a program: whichever of these it knows. */
export interface ProgramIdentity {
  /** A process or app name: `zoom`, `Zoom.exe`, `Google Chrome`. */
  name?: string | null
  bundleId?: string | null
  /** A full executable path, or a Windows Store package family name. */
  path?: string | null
  /** The name the program shows people (`application.name`, a localized app name). */
  displayName?: string | null
}

const lower = (value: string): string => value.toLowerCase()

/** The last part of a path, either separator. */
function baseName(path: string): string {
  return path.split(/[\\/#]/).filter(Boolean).at(-1) ?? path
}

/** Store package family names look like `MSTeams_8wekyb3d8bbwe`; the publisher hash is dropped. */
function packageName(value: string): string {
  return value.replace(/_[a-z0-9]{13}$/i, '')
}

/** Which call app (or browser) a program is, if any. */
export function identifyCallApp(program: ProgramIdentity, platform: Platform | 'all' = 'all'): CallApp | null {
  const bundleId = program.bundleId ? lower(program.bundleId) : null
  const names = [program.name, program.displayName, program.path ? baseName(program.path) : null, program.path ? packageName(program.path) : null]
    .filter((value): value is string => !!value)
    .map((value) => lower(value.trim()))
  for (const app of CALL_APPS) {
    if (bundleId && (platform === 'all' || platform === 'darwin')) {
      if (app.mac.some((id) => bundleId === lower(id) || bundleId.startsWith(`${lower(id)}.`))) return app
    }
    const exes = platform === 'win32' ? app.windows : platform === 'linux' ? app.linux : [...app.windows, ...app.linux]
    const candidates = new Set([...exes.map(lower), ...(app.aliases ?? []).map(lower), lower(app.name)])
    for (const name of names) {
      if (candidates.has(name) || candidates.has(name.replace(/\.exe$/, ''))) return app
    }
  }
  return null
}

export function callAppById(id: string): CallApp | null {
  return CALL_APPS.find((app) => app.id === id) ?? null
}
