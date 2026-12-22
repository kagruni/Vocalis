/**
 * The decisions behind self-updating, kept free of Electron so they can be tested: comparing
 * versions, where each channel's feed lives, and when a downloaded update may restart the app.
 */
import type { UpdateChannel } from '@undertone/core/types'

/** The first check waits until startup has settled. */
export const FIRST_CHECK_DELAY_MS = 30_000
/** How often the feed is checked while the app runs. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
/** How often a downloaded update looks for a moment to restart. */
export const INSTALL_TICK_MS = 15_000
/** With automatic install on, the computer must have been idle this long before restarting. */
export const IDLE_BEFORE_RESTART_S = 10 * 60
/** A required update still waits for a short pause in typing. */
export const IDLE_BEFORE_REQUIRED_RESTART_S = 60

/**
 * Compares two `major.minor.patch[-pre]` versions: negative when `a` is older, positive when newer.
 * A pre-release sorts before its release (0.2.0-beta.1 < 0.2.0); pre-release tags compare by their
 * dot-separated parts, numerically where both are numbers.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0)
    if (diff !== 0) return diff
  }
  // A release is newer than any of its pre-releases.
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1
    const diff = comparePreReleasePart(x, y)
    if (diff !== 0) return diff
  }
  return 0
}

function parseVersion(version: string): { core: number[]; pre: string[] } {
  const withoutBuild = version.trim().replace(/^v/, '').split('+')[0] ?? ''
  const dash = withoutBuild.indexOf('-')
  const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
  const pre = dash === -1 ? '' : withoutBuild.slice(dash + 1)
  return { core: core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre: pre ? pre.split('.') : [] }
}

/** Numbers compare as numbers and sort before words; words compare as text. */
function comparePreReleasePart(x: string, y: string): number {
  const xNumber = /^\d+$/.test(x)
  const yNumber = /^\d+$/.test(y)
  if (xNumber && yNumber) return Number(x) - Number(y)
  if (xNumber !== yNumber) return xNumber ? -1 : 1
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * The stable feed is baked into the build (`…/mac-updates/stable`); every other channel is the
 * folder next to it. Returns `null` when the stable address does not end in `/stable`.
 */
export function channelFeedUrl(stableFeedUrl: string, channel: UpdateChannel): string | null {
  const base = stableFeedUrl.replace(/\/+$/, '')
  if (!base.endsWith('/stable')) return channel === 'stable' ? base : null
  return `${base.slice(0, -'/stable'.length)}/${channel}`
}

/** Reads the feed address out of the `app-update.yml` electron-builder writes into the app. */
export function feedUrlFromAppUpdateYml(yml: string): string | null {
  const match = /^url:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(yml)
  return match?.[1] ?? null
}

/** What `policy.json` next to a channel's feed may say. Anything unreadable counts as nothing. */
export interface UpdatePolicy {
  /** Versions older than this must update: the app asks, and restarts as soon as it can. */
  minimumVersion: string | null
}

export function parsePolicy(value: unknown): UpdatePolicy {
  const minimum = (value as { minimumVersion?: unknown } | null)?.minimumVersion
  return { minimumVersion: typeof minimum === 'string' && /^\d+\.\d+\.\d+/.test(minimum) ? minimum : null }
}

export function isRequired(currentVersion: string, policy: UpdatePolicy): boolean {
  return policy.minimumVersion !== null && compareVersions(currentVersion, policy.minimumVersion) < 0
}

export interface RestartInput {
  /** An update has been downloaded and is ready to install. */
  ready: boolean
  /** What is being recorded right now, which a restart would cut off. */
  busy: 'meeting' | 'dictation' | null
  /** The person asked for the update (clicked Update or Restart to Update). */
  requested: boolean
  /** The feed says this version is no longer supported. */
  required: boolean
  autoInstall: boolean
  /** Seconds since the last keyboard or mouse input anywhere on the computer. */
  idleSeconds: number
}

/**
 * Whether to restart into the downloaded update now. Nothing restarts the app during a meeting
 * or a dictation, not even a click on Update: that waits for the recording to end.
 */
export function shouldRestart(input: RestartInput): boolean {
  if (!input.ready || input.busy !== null) return false
  if (input.requested) return true
  if (input.required) return input.idleSeconds >= IDLE_BEFORE_REQUIRED_RESTART_S
  return input.autoInstall && input.idleSeconds >= IDLE_BEFORE_RESTART_S
}
