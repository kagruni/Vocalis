import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MacHelper } from '../src/main/input/macHelper'

/** A stand-in for the Swift helper that speaks the same line protocol. */
const FAKE_HELPER = `#!/usr/bin/env node
const readline = require('node:readline')
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
say({ event: 'ready' })
say({ event: 'key', code: 'Fn', down: true })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, cmd } = JSON.parse(line)
  if (cmd === 'context') {
    process.stdout.write('this line is not JSON and must be ignored\\n')
    say({ id, result: { app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: process.env.FAKE_TEXT ?? 'Hi Sam, ' } })
  }
})
process.stdin.on('end', () => process.exit(0))
`

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-helper-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function install(source: string): string {
  const path = join(dir, 'fake-helper')
  writeFileSync(path, source)
  chmodSync(path, 0o755)
  return path
}

const until = async (condition: () => boolean, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('MacHelper', () => {
  it('stays off when the helper has not been built', async () => {
    const helper = new MacHelper(join(dir, 'missing'), () => {})
    expect(helper.start()).toBe(false)
    expect(helper.running).toBe(false)
    expect(await helper.context()).toBeNull()
  })

  it('relays key events and answers context requests', async () => {
    const keys: [string, boolean][] = []
    const helper = new MacHelper(install(FAKE_HELPER), (code, down) => keys.push([code, down]))
    expect(helper.start()).toBe(true)
    try {
      await until(() => keys.length === 1)
      expect(keys).toEqual([['Fn', true]])
      expect(await helper.context(2000)).toEqual({
        app: 'Mail',
        bundleId: 'com.apple.mail',
        textBeforeCursor: 'Hi Sam, ',
      })
    } finally {
      helper.stop()
    }
    await until(() => !helper.running)
    // Fn must not be left looking held once the helper is gone.
    expect(keys.at(-1)).toEqual(['Fn', false])
  })

  it('gives up waiting on a helper that does not answer', async () => {
    const silent = '#!/usr/bin/env node\nprocess.stdin.resume()\n'
    const helper = new MacHelper(install(silent), () => {})
    helper.start()
    try {
      expect(await helper.context(100)).toBeNull()
    } finally {
      helper.stop()
    }
  })

  it('stops relaunching a helper that dies on startup', async () => {
    const helper = new MacHelper(install('#!/usr/bin/env node\nprocess.exit(1)\n'), () => {})
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(helper.start()).toBe(true)
      await until(() => !helper.running)
    }
    expect(helper.start()).toBe(false)
  })

  it('starts and stops watching who is talking, and relays the reports', async () => {
    const watcher = `#!/usr/bin/env node
const readline = require('node:readline')
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
let timer = null
say({ event: 'ready' })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line)
  if (request.cmd === 'speakers.watch') {
    const ok = Array.isArray(request.speakingClasses) && request.speakingClasses.length > 0 && request.bundleIds.includes('com.google.Chrome')
    say({ id: request.id, result: { watching: ok } })
    if (ok) timer = setInterval(() => say({ event: 'speakers', speaking: ['Ada (Host)', 42], self: 'Grace (You)' }), 20)
  } else if (request.cmd === 'speakers.unwatch') {
    clearInterval(timer)
    say({ id: request.id, result: { watching: false } })
  }
})
process.stdin.on('end', () => process.exit(0))
`
    const helper = new MacHelper(install(watcher), () => {})
    const reports: unknown[] = []
    helper.onSpeakers((report) => reports.push(report))
    helper.start()
    try {
      const rule = {
        id: 'meet-chromium',
        appIds: ['chrome'],
        host: 'meet.google.com',
        speakingClasses: ['is-talking'],
        tileClasses: [],
        nameClasses: [],
        nameAttributes: ['AXDescription' as const],
        selfMarkers: ['(You)'],
        verified: true,
      }
      expect(await helper.watchSpeakers({ ...rule, speakingClasses: [] }, ['com.google.Chrome'])).toBe(false)
      expect(await helper.watchSpeakers(rule, ['com.google.Chrome'])).toBe(true)
      await until(() => reports.length >= 2)
      expect(reports[0]).toEqual({ speaking: ['Ada'], self: 'Grace' })
      helper.unwatchSpeakers()
    } finally {
      helper.stop()
    }
  })
})
