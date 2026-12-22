/**
 * Keeps the app up to date the way Codex or Slack do: it checks the feed now and then, downloads
 * a newer version in the background, and then offers an Update button. The update goes in when
 * the person clicks it, when the app quits, or (with automatic install on) once the computer has
 * been idle for a while. Nothing restarts the app during a meeting or a dictation.
 *
 * The updater itself (electron-updater) is passed in, so this can be driven by a stand-in in tests.
 */
import type { UpdateChannel } from '@undertone/core/types'
import type { UpdateState } from '@shared/types'
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  INSTALL_TICK_MS,
  channelFeedUrl,
  isRequired,
  parsePolicy,
  shouldRestart,
  type UpdatePolicy,
} from './updatePolicy'

/** What a release in the feed says about itself (a subset of electron-updater's `UpdateInfo`). */
export interface ReleaseInfo {
  version: string
  releaseNotes?: string | { version: string; note: string | null }[] | null
}

/** The part of electron-updater's `AppUpdater` this service uses. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowDowngrade: boolean
  setFeedURL(options: { provider: 'generic'; url: string }): void
  checkForUpdates(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'checking-for-update', listener: () => void): unknown
  on(event: 'update-available' | 'update-not-available' | 'update-downloaded', listener: (info: ReleaseInfo) => void): unknown
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface UpdateServiceDeps {
  updater: Updater
  currentVersion: string
  /** Why this copy cannot update itself, or `null` when it can. */
  unavailable: string | null
  /** The stable feed baked into the build; `null` when the build was made without one. */
  stableFeedUrl: string | null
  settings(): { autoInstall: boolean; channel: UpdateChannel }
  /** What is being recorded right now, which a restart would cut off. */
  busy(): 'meeting' | 'dictation' | null
  /** Seconds since the last keyboard or mouse input anywhere on the computer. */
  idleSeconds(): number
  /** Fetches and parses a JSON file; `null` when it is missing or unreadable. */
  fetchJson(url: string): Promise<unknown>
  /** Runs just before the app quits into the update. `requested` when the person asked for it. */
  beforeRestart(requested: boolean): void
  onChange(state: UpdateState): void
  now?(): number
  timers?: Timers
}

interface Timers {
  setTimeout(callback: () => void, ms: number): unknown
  setInterval(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export class UpdateService {
  private state: UpdateState
  private readonly timers: Timers
  private readonly handles: unknown[] = []
  private feedUrl: string | null = null
  private channel: UpdateChannel | null = null
  private policy: UpdatePolicy = { minimumVersion: null }
  /** The person clicked Update: restart as soon as nothing is being recorded. */
  private requested = false
  private restarting = false
  private checking: Promise<UpdateState> | null = null

  constructor(private readonly deps: UpdateServiceDeps) {
    this.timers = deps.timers ?? realTimers
    const unavailable =
      deps.unavailable ?? (deps.stableFeedUrl ? null : 'This build was made without an update feed, so it cannot update itself.')
    this.state = {
      currentVersion: deps.currentVersion,
      unavailable,
      status: 'idle',
      version: null,
      progress: null,
      releaseNotes: null,
      required: false,
      waitingFor: null,
      checkedAt: null,
      error: null,
    }
  }

  getState(): UpdateState {
    return this.state
  }

  start(): void {
    if (this.state.unavailable) return
    const { updater } = this.deps
    updater.autoDownload = true
    // An update that was downloaded but never restarted into still goes in when the app quits.
    updater.autoInstallOnAppQuit = true
    // Moving from beta back to stable waits for stable to catch up rather than going backwards.
    updater.allowDowngrade = false
    updater.on('checking-for-update', () => {
      if (this.state.status !== 'ready' && this.state.status !== 'downloading') this.set({ status: 'checking', error: null })
    })
    updater.on('update-available', (info) => {
      if (this.state.status === 'ready' && this.state.version === info.version) return
      this.set({ status: 'downloading', version: info.version, progress: 0, releaseNotes: notesText(info), error: null })
    })
    updater.on('download-progress', (progress) => {
      if (this.state.status === 'downloading') this.set({ progress: Math.round(progress.percent) })
    })
    updater.on('update-not-available', () => {
      if (this.state.status === 'ready') return
      this.set({ status: 'up-to-date', version: null, progress: null, releaseNotes: null, error: null })
    })
    updater.on('update-downloaded', (info) => {
      this.set({ status: 'ready', version: info.version, progress: null, releaseNotes: notesText(info), error: null })
      this.tick()
    })
    updater.on('error', (error) => {
      // A channel nothing has been published to yet answers 404: there is simply nothing newer.
      if (this.state.status !== 'ready' && isMissingFeed(error)) {
        this.set({ status: 'up-to-date', progress: null, error: null })
        return
      }
      // A failed check after a finished download leaves the download ready to install.
      this.set({ status: this.state.status === 'ready' ? 'ready' : 'error', progress: null, error: shortError(error) })
    })
    this.applyChannel()
    this.handles.push(
      this.timers.setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS),
      this.timers.setInterval(() => void this.check(), CHECK_INTERVAL_MS),
      this.timers.setInterval(() => this.tick(), INSTALL_TICK_MS),
    )
  }

  stop(): void {
    for (const handle of this.handles.splice(0)) this.timers.clear(handle)
  }

  /** Call when settings change: switching channel checks the new feed straight away. */
  settingsChanged(): void {
    if (this.state.unavailable) return
    if (this.applyChannel()) void this.check()
    this.tick()
  }

  /** Checks the feed now. A check already running is joined rather than started twice. */
  check(): Promise<UpdateState> {
    if (this.state.unavailable || this.state.status === 'downloading') return Promise.resolve(this.state)
    this.checking ??= this.runCheck().finally(() => {
      this.checking = null
    })
    return this.checking
  }

  /**
   * The person clicked Update. Restarts now, or as soon as the recording in progress ends, or
   * once the download that is still running finishes.
   */
  install(): UpdateState {
    if (this.state.unavailable) return this.state
    this.requested = true
    this.tick()
    return this.state
  }

  /** Decides whether the moment has come to restart into a downloaded update. */
  tick(): void {
    if (this.restarting) return
    const ready = this.state.status === 'ready'
    const busy = this.deps.busy()
    const waitingFor = ready && busy && (this.requested || this.state.required) ? busy : null
    if (waitingFor !== this.state.waitingFor) this.set({ waitingFor })
    const restart = shouldRestart({
      ready,
      busy,
      requested: this.requested,
      required: this.state.required,
      autoInstall: this.deps.settings().autoInstall,
      idleSeconds: this.deps.idleSeconds(),
    })
    if (!restart) return
    this.restarting = true
    this.stop()
    this.deps.beforeRestart(this.requested)
    this.deps.updater.quitAndInstall(true, true)
  }

  private async runCheck(): Promise<UpdateState> {
    try {
      await this.deps.updater.checkForUpdates()
    } catch (error) {
      // The 'error' event usually reports this too; make sure the state shows it either way.
      if (this.state.status === 'checking') {
        const missing = error instanceof Error && isMissingFeed(error)
        this.set(missing ? { status: 'up-to-date', error: null } : { status: 'error', error: shortError(error) })
      }
    }
    await this.refreshPolicy()
    this.set({ checkedAt: (this.deps.now ?? Date.now)() })
    this.tick()
    return this.state
  }

  private async refreshPolicy(): Promise<void> {
    if (!this.feedUrl) return
    try {
      this.policy = parsePolicy(await this.deps.fetchJson(`${this.feedUrl}/policy.json`))
    } catch {
      // Keep the last policy that could be read.
    }
    const required = isRequired(this.deps.currentVersion, this.policy)
    if (required !== this.state.required) this.set({ required })
  }

  /** Points the updater at the chosen channel's feed. Returns whether the feed changed. */
  private applyChannel(): boolean {
    const channel = this.deps.settings().channel
    if (channel === this.channel || !this.deps.stableFeedUrl) return false
    const url = channelFeedUrl(this.deps.stableFeedUrl, channel) ?? channelFeedUrl(this.deps.stableFeedUrl, 'stable')
    if (!url) return false
    this.channel = channel
    this.feedUrl = url
    this.deps.updater.setFeedURL({ provider: 'generic', url })
    return true
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.deps.onChange(this.state)
  }
}

/** electron-updater's message when the channel's latest-mac.yml does not exist. */
function isMissingFeed(error: Error): boolean {
  return /latest-mac\.yml/.test(error.message) && /\b404\b/.test(error.message)
}

/** The first line of an error, which for network failures is followed by whole HTTP responses. */
function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const line = message.split('\n')[0]?.trim() ?? ''
  if (!line) return 'The update could not be checked or downloaded.'
  return line.length > 160 ? `${line.slice(0, 157)}…` : line
}

function notesText(info: ReleaseInfo): string | null {
  const notes = info.releaseNotes
  if (!notes) return null
  if (typeof notes === 'string') return notes
  return notes.map((entry) => entry.note ?? '').filter(Boolean).join('\n\n') || null
}
