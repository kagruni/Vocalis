import { execFile } from 'node:child_process'

export interface FrontmostApp {
  app: string | null
  bundleId: string | null
}

const UNKNOWN: FrontmostApp = { app: null, bundleId: null }

function run(command: string, args: string[], timeoutMs = 400): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs }, (error, stdout) => resolve(error ? '' : stdout))
  })
}

/** Pulls the name and bundle id out of `lsappinfo info` output, in either of its two layouts. */
export function parseLsappinfo(output: string): FrontmostApp {
  const app = /^\s*"([^"]+)"\s+ASN:/m.exec(output)?.[1] ?? /"LSDisplayName"\s*=\s*"([^"]*)"/.exec(output)?.[1]
  const bundleId = /bundleID\s*=\s*"([^"]*)"/i.exec(output)?.[1] ?? /"CFBundleIdentifier"\s*=\s*"([^"]*)"/.exec(output)?.[1]
  return { app: app || null, bundleId: bundleId || null }
}

/**
 * Which app the user is typing into. Used only to pick a writing style, so every failure
 * quietly degrades to "unknown".
 */
export async function frontmostApp(platform: NodeJS.Platform): Promise<FrontmostApp> {
  if (platform === 'darwin') {
    // `lsappinfo` ships with macOS and, unlike AppleScript, needs no Automation permission.
    const asn = (await run('lsappinfo', ['front'])).trim()
    if (!asn) return UNKNOWN
    return parseLsappinfo(await run('lsappinfo', ['info', asn]))
  }
  if (platform === 'linux') {
    const name = (await run('xdotool', ['getactivewindow', 'getwindowclassname'])).trim()
    return name ? { app: name, bundleId: null } : UNKNOWN
  }
  return UNKNOWN
}
