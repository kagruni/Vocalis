import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface GranolaEnvironment {
  platform: NodeJS.Platform
  home: string
  /** `%APPDATA%` on Windows. */
  appData?: string | null
  /** `$XDG_CONFIG_HOME` on Linux. */
  configHome?: string | null
}

/**
 * Where the Granola app, or the data it keeps, lives when it is installed. Granola is an
 * Electron app, so its data folder follows the usual per-platform place for app data.
 */
export function granolaLocations(env: GranolaEnvironment): string[] {
  switch (env.platform) {
    case 'darwin':
      return [
        '/Applications/Granola.app',
        join(env.home, 'Applications', 'Granola.app'),
        join(env.home, 'Library', 'Application Support', 'Granola'),
      ]
    case 'win32':
      return [join(env.appData || join(env.home, 'AppData', 'Roaming'), 'Granola')]
    default:
      return [join(env.configHome || join(env.home, '.config'), 'Granola')]
  }
}

/** The first place Granola was found, or `null` if it does not seem to be installed. */
export function findGranola(env: GranolaEnvironment, exists: (path: string) => boolean = existsSync): string | null {
  return granolaLocations(env).find((path) => exists(path)) ?? null
}
