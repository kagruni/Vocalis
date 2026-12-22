import { join } from 'node:path'
import { Menu, Tray, app, nativeImage } from 'electron'
import { APP_NAME } from '@undertone/core/defaults'
import type { DictationState, MeetingState } from '@undertone/core/types'
import type { RecentRule, UpdateState } from '@shared/types'

export interface TrayActions {
  openHub(page?: string): void
  toggleDictation(): void
  toggleMeeting(): void
  pasteLast(): void
  openLinks(): void
  /** Takes back the rule just saved by voice. */
  undoRule(): void
  checkForUpdates(): void
  installUpdate(): void
}

export interface AppTray {
  update(dictation: DictationState, meeting: MeetingState): void
  /** Offers Undo for a rule saved by voice, or stops offering it. */
  setRuleUndo(rule: RecentRule | null): void
  /** Shows where the self-update stands: Check for Updates…, a download's progress, or Restart to Update. */
  setUpdate(state: UpdateState): void
}

export function createTray(actions: TrayActions): AppTray {
  const isMac = process.platform === 'darwin'
  // macOS recolours a "Template" image for light and dark menu bars and picks up the @2x file itself.
  const icon = nativeImage.createFromPath(
    join(app.getAppPath(), 'resources', isMac ? 'trayTemplate.png' : 'tray.png'),
  )
  if (isMac) icon.setTemplateImage(true)
  const tray = new Tray(icon)
  tray.setToolTip(APP_NAME)

  let last: { dictation: DictationState; meeting: MeetingState } = {
    dictation: { phase: 'idle', mode: 'dictation', locked: false, startedAt: null, message: null },
    meeting: { status: 'idle', meetingId: null, startedAt: null, systemAudio: false, message: null },
  }
  let rule: RecentRule | null = null
  let update: UpdateState | null = null

  const updateItems = (): Electron.MenuItemConstructorOptions[] => {
    if (!update || update.unavailable) return []
    if (update.status === 'ready' && update.waitingFor) {
      return [{ label: `Updates when the ${update.waitingFor} ends`, enabled: false }]
    }
    if (update.status === 'ready') {
      return [{ label: `Restart to Update (${update.version})`, click: () => actions.installUpdate() }]
    }
    if (update.status === 'downloading') {
      return [{ label: `Downloading update… ${update.progress ?? 0}%`, enabled: false }]
    }
    if (update.status === 'checking') return [{ label: 'Checking for Updates…', enabled: false }]
    return [{ label: 'Check for Updates…', click: () => actions.checkForUpdates() }]
  }

  const render = (dictation: DictationState, meeting: MeetingState): void => {
    last = { dictation, meeting }
    const undo: Electron.MenuItemConstructorOptions[] = rule
      ? [{ label: `Undo “${rule.message}”`, click: () => actions.undoRule() }, { type: 'separator' }]
      : []
    const dictating = dictation.phase === 'initializing' || dictation.phase === 'listening'
    const inMeeting = meeting.status === 'recording'
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Open ${APP_NAME}`, click: () => actions.openHub() },
        { type: 'separator' },
        ...undo,
        {
          label: dictating ? 'Stop dictation' : 'Start dictation',
          enabled: dictation.phase !== 'processing',
          click: () => actions.toggleDictation(),
        },
        { label: 'Paste last transcript', click: () => actions.pasteLast() },
        { label: 'Copied links…', click: () => actions.openLinks() },
        { type: 'separator' },
        {
          label: inMeeting ? 'Stop meeting notes' : 'Take meeting notes',
          enabled: meeting.status === 'idle' || inMeeting,
          click: () => actions.toggleMeeting(),
        },
        { label: 'Meetings', click: () => actions.openHub('meetings') },
        { type: 'separator' },
        { label: 'Settings…', click: () => actions.openHub('settings') },
        ...updateItems(),
        { label: `Quit ${APP_NAME}`, role: 'quit' },
      ]),
    )
  }
  render(last.dictation, last.meeting)
  if (!isMac) tray.on('click', () => actions.openHub())
  return {
    update: render,
    setRuleUndo: (next) => {
      rule = next
      render(last.dictation, last.meeting)
    },
    setUpdate: (next) => {
      update = next
      render(last.dictation, last.meeting)
    },
  }
}
