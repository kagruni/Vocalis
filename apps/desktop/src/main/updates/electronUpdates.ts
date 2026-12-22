/**
 * Connects the update service to Electron: electron-updater, the feed address electron-builder
 * bakes into the app (`app-update.yml`), the system idle time, and the note left for the next
 * launch when the app restarts into an update. Also offers to move the app into Applications,
 * the only place macOS lets it replace itself.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, net, powerMonitor } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateChannel } from '@undertone/core/types'
import type { UpdateState } from '@shared/types'
import { feedUrlFromAppUpdateYml } from './updatePolicy'
import { UpdateService, type Updater } from './updateService'

/** A restart for an update counts as such for this long; an older note is stale. */
const RESTART_NOTE_MAX_AGE_MS = 10 * 60 * 1000
const RESTART_NOTE = 'update-restart.json'

export interface ElectronUpdateDeps {
  userData: string
  settings(): { autoInstall: boolean; channel: UpdateChannel }
  busy(): 'meeting' | 'dictation' | null
  onChange(state: UpdateState): void
}

export function createUpdateService(deps: ElectronUpdateDeps): UpdateService {
  const unavailable = unavailableReason()
  return new UpdateService({
    // Only touched when updates are possible: electron-updater refuses to run unpackaged.
    get updater() {
      return autoUpdater as unknown as Updater
    },
    currentVersion: app.getVersion(),
    unavailable,
    stableFeedUrl: unavailable ? null : stableFeedUrl(),
    settings: deps.settings,
    busy: deps.busy,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    fetchJson: async (url) => {
      const response = await net.fetch(url, { cache: 'no-store' })
      return response.ok ? ((await response.json()) as unknown) : null
    },
    beforeRestart: (requested) => {
      const note = { at: Date.now(), reopenHub: requested }
      try {
        writeFileSync(join(deps.userData, RESTART_NOTE), JSON.stringify(note))
      } catch {
        // Without the note the app comes back with its window open, which is harmless.
      }
    },
    onChange: deps.onChange,
  })
}

/**
 * Reads (and removes) the note left by a restart into an update. `null` when this launch was not
 * one. `reopenHub` is true when the person clicked Update, so the window they were using returns;
 * an automatic restart comes back quietly in the menu bar.
 */
export function consumeUpdateRestart(userData: string): { reopenHub: boolean } | null {
  const path = join(userData, RESTART_NOTE)
  if (!existsSync(path)) return null
  try {
    const note = JSON.parse(readFileSync(path, 'utf8')) as { at?: unknown; reopenHub?: unknown }
    if (typeof note.at !== 'number' || Date.now() - note.at > RESTART_NOTE_MAX_AGE_MS) return null
    return { reopenHub: note.reopenHub === true }
  } catch {
    return null
  } finally {
    rmSync(path, { force: true })
  }
}

/**
 * Outside Applications (still in Downloads, or run straight from the disk image) macOS will not
 * let the app replace itself, so offer to move it. Returns true when the app is moving and about
 * to relaunch from its new place, in which case startup should stop here.
 */
export function offerMoveToApplications(): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged || app.isInApplicationsFolder()) return false
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    message: 'Move Vocalis to your Applications folder?',
    detail: 'Vocalis can only keep itself up to date from the Applications folder.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  })
  if (choice !== 0) return false
  try {
    return app.moveToApplicationsFolder({
      conflictHandler: (conflict) =>
        conflict === 'existsAndRunning'
          ? false
          : dialog.showMessageBoxSync({
              type: 'question',
              message: 'Replace the copy of Vocalis in Applications?',
              buttons: ['Replace', 'Cancel'],
              defaultId: 0,
              cancelId: 1,
            }) === 0,
    })
  } catch (error) {
    dialog.showErrorBox('Vocalis could not be moved', error instanceof Error ? error.message : String(error))
    return false
  }
}

function unavailableReason(): string | null {
  if (process.platform !== 'darwin') return 'Automatic updates are only available in the Mac app.'
  if (!app.isPackaged) return 'Development builds do not update themselves.'
  return null
}

function stableFeedUrl(): string | null {
  const path = join(process.resourcesPath, 'app-update.yml')
  if (!existsSync(path)) return null
  try {
    return feedUrlFromAppUpdateYml(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
