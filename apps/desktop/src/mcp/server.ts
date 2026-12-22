// A Model Context Protocol server over the app's database, for other AI tools to read meeting
// notes and to-dos. Launched by those tools as a child process and spoken to over stdio; the
// exact command is shown in Settings. Standard output is the protocol channel, so nothing else
// may be printed there.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { APP_NAME } from '@undertone/core/defaults'
import { Database } from '../main/store/database'
import { createNotesServer } from './tools'

/** Where Electron keeps the app's data when the caller does not say. */
function defaultDatabasePath(): string {
  const base =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
  return join(base, APP_NAME, 'vocalis.sqlite')
}

async function main(): Promise<void> {
  const db = new Database(process.env.VOCALIS_DB ?? defaultDatabasePath())
  const server = createNotesServer(db, process.env.npm_package_version ?? '0.1.0')
  await server.connect(new StdioServerTransport())
  process.on('exit', () => db.close())
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
