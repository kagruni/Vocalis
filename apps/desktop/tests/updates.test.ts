import { describe, expect, it } from 'vitest'
import type { UpdateChannel } from '@undertone/core/types'
import type { UpdateState } from '@shared/types'
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  IDLE_BEFORE_REQUIRED_RESTART_S,
  IDLE_BEFORE_RESTART_S,
  channelFeedUrl,
  compareVersions,
  feedUrlFromAppUpdateYml,
  isRequired,
  parsePolicy,
  shouldRestart,
  type RestartInput,
} from '../src/main/updates/updatePolicy'
import { UpdateService, type ReleaseInfo, type Updater } from '../src/main/updates/updateService'

/** Lets pending promises (a check in flight) finish. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const STABLE = 'https://eu2.contabostorage.com/abc123:vocalis/mac-updates/stable'

describe('update policy', () => {
  it('compares versions, with pre-releases before their release', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('0.2.0-beta.1', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.10')).toBeLessThan(0)
    expect(compareVersions('0.2.0-beta.1', '0.2.0-alpha.5')).toBeGreaterThan(0)
    expect(compareVersions('0.2.0-beta', '0.2.0-beta.1')).toBeLessThan(0)
  })

  it('finds each channel next to the stable feed', () => {
    expect(channelFeedUrl(STABLE, 'stable')).toBe(STABLE)
    expect(channelFeedUrl(`${STABLE}/`, 'beta')).toBe(STABLE.replace(/stable$/, 'beta'))
    expect(channelFeedUrl('https://example.com/feed', 'stable')).toBe('https://example.com/feed')
    expect(channelFeedUrl('https://example.com/feed', 'beta')).toBe(null)
  })

  it('reads the feed address electron-builder writes into the app', () => {
    const yml = `owner: x\nprovider: generic\nurl: ${STABLE}\nupdaterCacheDirName: vocalis-updater\n`
    expect(feedUrlFromAppUpdateYml(yml)).toBe(STABLE)
    expect(feedUrlFromAppUpdateYml(`provider: generic\nurl: '${STABLE}'\n`)).toBe(STABLE)
    expect(feedUrlFromAppUpdateYml('provider: generic\n')).toBe(null)
  })

  it('reads a minimum version from policy.json and ignores anything else', () => {
    expect(parsePolicy({ minimumVersion: '0.3.0' })).toEqual({ minimumVersion: '0.3.0' })
    expect(parsePolicy({ minimumVersion: 3 })).toEqual({ minimumVersion: null })
    expect(parsePolicy(null)).toEqual({ minimumVersion: null })
    expect(parsePolicy('nonsense')).toEqual({ minimumVersion: null })
    expect(isRequired('0.2.0', { minimumVersion: '0.3.0' })).toBe(true)
    expect(isRequired('0.3.0', { minimumVersion: '0.3.0' })).toBe(false)
    expect(isRequired('0.2.0', { minimumVersion: null })).toBe(false)
  })

  it('never restarts during a recording, even when asked to', () => {
    const ready: RestartInput = { ready: true, busy: null, requested: false, required: false, autoInstall: true, idleSeconds: 0 }
    expect(shouldRestart({ ...ready, requested: true })).toBe(true)
    expect(shouldRestart({ ...ready, requested: true, busy: 'meeting' })).toBe(false)
    expect(shouldRestart({ ...ready, requested: true, busy: 'dictation' })).toBe(false)
    expect(shouldRestart({ ...ready, requested: true, ready: false })).toBe(false)
  })

  it('restarts on its own only after the computer has been idle', () => {
    const ready: RestartInput = { ready: true, busy: null, requested: false, required: false, autoInstall: true, idleSeconds: 0 }
    expect(shouldRestart(ready)).toBe(false)
    expect(shouldRestart({ ...ready, idleSeconds: IDLE_BEFORE_RESTART_S })).toBe(true)
    expect(shouldRestart({ ...ready, idleSeconds: IDLE_BEFORE_RESTART_S, autoInstall: false })).toBe(false)
    expect(shouldRestart({ ...ready, idleSeconds: IDLE_BEFORE_RESTART_S, busy: 'meeting' })).toBe(false)
    // A required update waits for a shorter pause, whatever the setting says.
    expect(shouldRestart({ ...ready, autoInstall: false, required: true, idleSeconds: IDLE_BEFORE_REQUIRED_RESTART_S })).toBe(true)
    expect(shouldRestart({ ...ready, autoInstall: false, required: true, idleSeconds: 5 })).toBe(false)
  })
})

/** A stand-in for electron-updater that the test drives by emitting its events. */
class FakeUpdater implements Updater {
  autoDownload = false
  autoInstallOnAppQuit = false
  allowDowngrade = true
  feeds: string[] = []
  checks = 0
  installs = 0
  checkResult: () => void = () => {}
  private readonly listeners = new Map<string, ((...args: never[]) => void)[]>()

  setFeedURL(options: { provider: 'generic'; url: string }): void {
    this.feeds.push(options.url)
  }
  async checkForUpdates(): Promise<unknown> {
    this.checks++
    this.emit('checking-for-update')
    this.checkResult()
    return null
  }
  quitAndInstall(): void {
    this.installs++
  }
  on(event: string, listener: (...args: never[]) => void): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
  }
  emit(event: 'checking-for-update'): void
  emit(event: 'update-available' | 'update-not-available' | 'update-downloaded', info: ReleaseInfo): void
  emit(event: 'download-progress', progress: { percent: number }): void
  emit(event: 'error', error: Error): void
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (...values: unknown[]) => void)(...args)
  }
}

/** Timers the test fires by hand. */
class FakeTimers {
  readonly pending: { ms: number; callback: () => void; repeat: boolean; id: number }[] = []
  private next = 1
  setTimeout = (callback: () => void, ms: number): unknown => this.add(callback, ms, false)
  setInterval = (callback: () => void, ms: number): unknown => this.add(callback, ms, true)
  clear = (handle: unknown): void => {
    const index = this.pending.findIndex((timer) => timer.id === handle)
    if (index !== -1) this.pending.splice(index, 1)
  }
  /** Runs every timer set for exactly `ms`. */
  fire(ms: number): void {
    for (const timer of this.pending.filter((candidate) => candidate.ms === ms)) {
      if (!timer.repeat) this.clear(timer.id)
      timer.callback()
    }
  }
  private add(callback: () => void, ms: number, repeat: boolean): number {
    const id = this.next++
    this.pending.push({ ms, callback, repeat, id })
    return id
  }
}

function setup(options: { feed?: string | null; unavailable?: string | null; policy?: unknown } = {}) {
  const updater = new FakeUpdater()
  const timers = new FakeTimers()
  const env = {
    busy: null as 'meeting' | 'dictation' | null,
    idle: 0,
    autoInstall: true,
    channel: 'stable' as UpdateChannel,
    restarts: [] as boolean[],
    fetched: [] as string[],
    states: [] as UpdateState[],
  }
  const service = new UpdateService({
    updater,
    currentVersion: '0.1.0',
    unavailable: options.unavailable ?? null,
    stableFeedUrl: options.feed === undefined ? STABLE : options.feed,
    settings: () => ({ autoInstall: env.autoInstall, channel: env.channel }),
    busy: () => env.busy,
    idleSeconds: () => env.idle,
    fetchJson: async (url) => {
      env.fetched.push(url)
      return options.policy ?? null
    },
    beforeRestart: (requested) => env.restarts.push(requested),
    onChange: (state) => env.states.push(state),
    now: () => 1_000,
    timers,
  })
  return { service, updater, timers, env }
}

describe('update service', () => {
  it('stays out of the way where it cannot update', () => {
    const { service, updater, timers } = setup({ unavailable: 'Development builds do not update themselves.' })
    service.start()
    expect(service.getState().unavailable).toBe('Development builds do not update themselves.')
    expect(timers.pending.length).toBe(0)
    expect(updater.feeds).toEqual([])
    const noFeed = setup({ feed: null })
    expect(noFeed.service.getState().unavailable).toBe('This build was made without an update feed, so it cannot update itself.')
  })

  it('configures the updater and checks after startup, then every few hours', async () => {
    const { service, updater, timers } = setup()
    service.start()
    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
    expect(updater.allowDowngrade).toBe(false)
    expect(updater.feeds).toEqual([STABLE])
    expect(updater.checks).toBe(0)
    timers.fire(FIRST_CHECK_DELAY_MS)
    // A check that is still running is joined, not started twice.
    timers.fire(CHECK_INTERVAL_MS)
    expect(updater.checks).toBe(1)
    await settle()
    timers.fire(CHECK_INTERVAL_MS)
    expect(updater.checks).toBe(2)
  })

  it('reports up to date, with the time of the check', async () => {
    const { service, updater, env } = setup()
    service.start()
    updater.checkResult = () => updater.emit('update-not-available', { version: '0.1.0' })
    const state = await service.check()
    expect(state.status).toBe('up-to-date')
    expect(state.checkedAt).toBe(1_000)
    expect(env.fetched).toEqual([`${STABLE}/policy.json`])
  })

  it('downloads in the background, then waits for a click while the person is active', async () => {
    const { service, updater, env } = setup()
    service.start()
    updater.checkResult = () => updater.emit('update-available', { version: '0.2.0', releaseNotes: 'Faster.' })
    await service.check()
    expect(service.getState().status).toBe('downloading')
    updater.emit('download-progress', { percent: 41.6 })
    expect(service.getState().progress).toBe(42)
    updater.emit('update-downloaded', { version: '0.2.0', releaseNotes: 'Faster.' })
    expect(service.getState()).toMatchObject({ status: 'ready', version: '0.2.0', releaseNotes: 'Faster.' })
    expect(updater.installs).toBe(0)
    service.install()
    expect(updater.installs).toBe(1)
    expect(env.restarts).toEqual([true])
  })

  it('holds a clicked update until the meeting ends', () => {
    const { service, updater, timers, env } = setup()
    service.start()
    updater.emit('update-downloaded', { version: '0.2.0' })
    env.busy = 'meeting'
    service.install()
    expect(updater.installs).toBe(0)
    expect(service.getState().waitingFor).toBe('meeting')
    env.busy = null
    timers.fire(15_000)
    expect(updater.installs).toBe(1)
  })

  it('installs on its own once the computer has been idle', () => {
    const { service, updater, timers, env } = setup()
    service.start()
    updater.emit('update-downloaded', { version: '0.2.0' })
    expect(updater.installs).toBe(0)
    env.idle = IDLE_BEFORE_RESTART_S
    env.busy = 'dictation'
    timers.fire(15_000)
    expect(updater.installs).toBe(0)
    // An automatic restart does not show "waiting": nobody asked for it.
    expect(service.getState().waitingFor).toBe(null)
    env.busy = null
    timers.fire(15_000)
    expect(updater.installs).toBe(1)
    expect(env.restarts).toEqual([false])
  })

  it('leaves a downloaded update for the next quit when automatic install is off', () => {
    const { service, updater, timers, env } = setup()
    env.autoInstall = false
    env.idle = 10 * IDLE_BEFORE_RESTART_S
    service.start()
    updater.emit('update-downloaded', { version: '0.2.0' })
    timers.fire(15_000)
    expect(updater.installs).toBe(0)
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it('marks an unsupported version as required and installs it after a short pause', async () => {
    const { service, updater, timers, env } = setup({ policy: { minimumVersion: '0.2.0' } })
    env.autoInstall = false
    service.start()
    updater.checkResult = () => updater.emit('update-available', { version: '0.2.0' })
    await service.check()
    expect(service.getState().required).toBe(true)
    updater.emit('update-downloaded', { version: '0.2.0' })
    expect(updater.installs).toBe(0)
    env.idle = IDLE_BEFORE_REQUIRED_RESTART_S
    timers.fire(15_000)
    expect(updater.installs).toBe(1)
  })

  it('switches feeds with the channel and checks the new one', async () => {
    const { service, updater, env } = setup()
    service.start()
    env.channel = 'beta'
    service.settingsChanged()
    await Promise.resolve()
    expect(updater.feeds).toEqual([STABLE, STABLE.replace(/stable$/, 'beta')])
    expect(updater.checks).toBe(1)
    service.settingsChanged()
    expect(updater.feeds.length).toBe(2)
  })

  it('keeps a finished download when a later check fails', () => {
    const { service, updater } = setup()
    service.start()
    updater.emit('update-downloaded', { version: '0.2.0' })
    updater.emit('error', new Error('offline'))
    expect(service.getState()).toMatchObject({ status: 'ready', error: 'offline' })
    const fresh = setup()
    fresh.service.start()
    fresh.updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED\nHeaders: {"server": "x"}'))
    expect(fresh.service.getState()).toMatchObject({ status: 'error', error: 'net::ERR_INTERNET_DISCONNECTED' })
  })

  it('treats a channel with nothing published yet as up to date', async () => {
    const { service, updater } = setup()
    service.start()
    updater.checkResult = () =>
      updater.emit('error', new Error('Cannot find channel "latest-mac.yml" update info: HttpError: 404 \nHeaders: {}'))
    const state = await service.check()
    expect(state).toMatchObject({ status: 'up-to-date', error: null })
  })
})
