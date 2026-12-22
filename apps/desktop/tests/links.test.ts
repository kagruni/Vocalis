import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chordToAccelerator } from '@shared/keys'
import type { Prompt } from '@undertone/core/prompts'
import type { Settings } from '@undertone/core/types'
import { LinkHistory } from '../src/main/links/history'
import { GlobalShortcutBinding, type ShortcutRegistry } from '../src/main/links/shortcut'
import { LinkStore } from '../src/main/links/store'
import { BlockedAddressError, TitleLookups, fetchPageTitle, labelWithModel, mayLabel, type Resolver } from '../src/main/links/titles'
import { ClipboardWatcher, isConcealed, platformFormatName, type ClipboardProbe } from '../src/main/links/watcher'
import { ClipboardMarks } from '../src/main/output/clipboardMarks'
import { Paster, type ClipboardLike } from '../src/main/output/paster'
import { PillHover } from '../src/main/pillHover'
import { Database } from '../src/main/store/database'
import { draggedPillPosition, pickerBounds, pillBounds, savedPillPosition } from '../src/main/windows'

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {}, shell: {} }))

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 1, 12)
const raw = (format: string): string => `electron application/osclipboard;format="${format}"`

/** A clipboard that tests write to as if the user (or a password manager) copied something. */
class FakeClipboard implements ClipboardProbe, ClipboardLike {
  text = ''
  html = ''
  types: string[] = []
  reads = 0

  copy(text: string, extra: { html?: string; formats?: string[] } = {}): void {
    this.text = text
    this.html = extra.html ?? ''
    this.types = ['text/plain', ...(extra.html ? ['text/html'] : []), ...(extra.formats ?? [])]
  }
  async readText(): Promise<string> {
    this.reads += 1
    return this.text
  }
  async readHtml(): Promise<string> {
    return this.html
  }
  async formats(): Promise<string[]> {
    return this.types
  }
  async writeText(text: string): Promise<void> {
    this.copy(text)
  }
  async clear(): Promise<void> {
    this.copy('')
  }
  async snapshot(): Promise<unknown> {
    return { text: this.text, html: this.html, types: this.types }
  }
  async restore(snapshot: unknown): Promise<void> {
    const saved = snapshot as { text: string; html: string; types: string[] }
    this.text = saved.text
    this.html = saved.html
    this.types = saved.types
  }
}

function watcherSetup(options: { busy?: () => boolean } = {}) {
  const clipboard = new FakeClipboard()
  const marks = new ClipboardMarks()
  const seen: { url: string; domain: string; anchorTitle: string | null }[] = []
  const watcher = new ClipboardWatcher({
    clipboard,
    busy: () => marks.holding || (options.busy?.() ?? false),
    isOwnWrite: (text) => marks.isOwn(text),
    onLink: (link) => seen.push(link),
    intervalMs: 60_000,
  })
  return { clipboard, marks, seen, watcher }
}

describe('ClipboardWatcher', () => {
  it('records links copied after it starts, but not what was already there', async () => {
    const t = watcherSetup()
    t.clipboard.copy('https://already.example.com/')
    await t.watcher.start()
    expect(t.seen).toEqual([])
    t.clipboard.copy('https://example.com/a')
    await t.watcher.tick()
    await t.watcher.tick()
    t.clipboard.copy('not a link')
    await t.watcher.tick()
    t.clipboard.copy('https://localhost:3000/')
    await t.watcher.tick()
    t.clipboard.copy('https://example.com/a')
    await t.watcher.tick()
    expect(t.seen.map((link) => link.url)).toEqual(['https://example.com/a', 'https://example.com/a'])
    t.watcher.stop()
  })

  it('reads the link text from copied HTML', async () => {
    const t = watcherSetup()
    await t.watcher.start()
    t.clipboard.copy('https://example.com/plan', { html: '<a href="https://example.com/plan">The Q3 plan</a>' })
    await t.watcher.tick()
    expect(t.seen).toEqual([{ url: 'https://example.com/plan', domain: 'example.com', anchorTitle: 'The Q3 plan' }])
    t.watcher.stop()
  })

  it.each([
    ['macOS concealed', raw('org.nspasteboard.ConcealedType')],
    ['macOS transient', raw('org.nspasteboard.TransientType')],
    ['Windows exclusion', raw('ExcludeClipboardContentFromMonitorProcessing')],
    ['KDE password hint', raw('x-kde-passwordManagerHint')],
  ])('skips copies marked %s', async (_name, format) => {
    const t = watcherSetup()
    await t.watcher.start()
    t.clipboard.copy('https://bank.example.com/account', { formats: [format] })
    await t.watcher.tick()
    expect(t.seen).toEqual([])
    t.watcher.stop()
  })

  it('ignores its own pastes, the clipboard being put back, and selections read during a task', async () => {
    let dictating = false
    const t = watcherSetup({ busy: () => dictating })
    const paster = new Paster({
      clipboard: t.clipboard,
      platform: 'linux',
      canSendKeys: () => true,
      tap: () => true,
      waitForRelease: async () => {},
      sleep: async () => {},
      marks: t.marks,
    })
    t.clipboard.copy('https://kept.example.com/')
    await t.watcher.start()

    // A dictation that happens to contain a link is pasted; the old link comes back afterwards.
    await paster.paste('https://dictated.example.com/')
    await t.watcher.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.clipboard.text).toBe('https://kept.example.com/')
    await t.watcher.tick()

    // Reading the selection out of another app during a task (polish, command mode).
    dictating = true
    const reading = paster.copySelection()
    t.clipboard.copy('https://selected.example.com/')
    await t.watcher.tick()
    await reading
    dictating = false
    await t.watcher.tick()
    expect(t.seen).toEqual([])

    // A real copy afterwards is recorded.
    t.clipboard.copy('https://user.example.com/')
    await t.watcher.tick()
    expect(t.seen.map((link) => link.url)).toEqual(['https://user.example.com/'])
    t.watcher.stop()
  })

  it('reads a very large clipboard only every few seconds, and never treats it as a link', async () => {
    let now = NOW
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const t = watcherSetup()
      await t.watcher.start()
      t.clipboard.copy(`https://example.com/${'a'.repeat(2 * 1024 * 1024)}`)
      await t.watcher.tick()
      const reads = t.clipboard.reads
      now += 1000
      await t.watcher.tick()
      expect(t.clipboard.reads).toBe(reads)
      t.clipboard.copy('https://example.com/after')
      now += 4000
      await t.watcher.tick()
      expect(t.clipboard.reads).toBe(reads + 1)
      expect(t.seen.map((link) => link.url)).toEqual(['https://example.com/after'])
      now += 500
      await t.watcher.tick()
      expect(t.clipboard.reads).toBe(reads + 2)
      t.watcher.stop()
    } finally {
      clock.mockRestore()
    }
  })

  it('looks only at the start of copied HTML, quickly, whatever a page put there', async () => {
    const t = watcherSetup()
    await t.watcher.start()
    const hostile = '<a '.repeat(400_000)
    t.clipboard.copy('https://example.com/plan', { html: `<a href="https://example.com/plan">Near</a>${hostile}` })
    const started = performance.now()
    await t.watcher.tick()
    expect(performance.now() - started).toBeLessThan(200)
    t.clipboard.copy('https://example.com/other', { html: `${hostile}<a href="https://example.com/other">Too far</a>` })
    await t.watcher.tick()
    expect(t.seen.map((link) => link.anchorTitle)).toEqual(['Near', null])
    t.watcher.stop()
  })

  it('ignores a write it was told about, and anything seen while busy', async () => {
    let busy = false
    const t = watcherSetup({ busy: () => busy })
    await t.watcher.start()
    t.marks.mark('https://picker.example.com/')
    t.clipboard.copy('https://picker.example.com/')
    await t.watcher.tick()
    busy = true
    t.clipboard.copy('https://during.example.com/')
    await t.watcher.tick()
    busy = false
    await t.watcher.tick()
    expect(t.seen).toEqual([])
    t.watcher.stop()
  })
})

describe('clipboard formats', () => {
  it('unwraps Electron raw format names', () => {
    expect(platformFormatName(raw('org.nspasteboard.ConcealedType'))).toBe('org.nspasteboard.ConcealedType')
    expect(platformFormatName('text/plain')).toBe('text/plain')
  })
  it('recognises do-not-record markers in any case', () => {
    expect(isConcealed(['text/plain', raw('UTF8_STRING')])).toBe(false)
    expect(isConcealed(['text/plain', raw('org.nspasteboard.concealedtype')])).toBe(true)
    expect(isConcealed(['ExcludeClipboardContentFromMonitorProcessing'])).toBe(true)
  })
})

describe('ClipboardMarks', () => {
  it('forgets marks after fifteen seconds', () => {
    let now = 0
    const marks = new ClipboardMarks(() => now)
    marks.mark('x')
    now = 14_000
    expect(marks.isOwn('x')).toBe(true)
    now = 16_000
    expect(marks.isOwn('x')).toBe(false)
  })
  it('holds until every holder lets go', () => {
    const marks = new ClipboardMarks()
    const a = marks.hold()
    const b = marks.hold()
    a()
    a()
    expect(marks.holding).toBe(true)
    b()
    expect(marks.holding).toBe(false)
  })
})

function storeSetup(): { db: Database; store: LinkStore } {
  const db = new Database(':memory:')
  return { db, store: new LinkStore(db.connection) }
}

describe('LinkStore', () => {
  it('records a first copy as pending, and later copies as more of the same', () => {
    const { store } = storeSetup()
    const first = store.recordCopy({ url: 'https://example.com/a', domain: 'example.com', anchorTitle: null }, NOW - DAY)
    expect(first).toMatchObject({ copyCount: 1, lookupStatus: 'pending', firstCopiedAt: NOW - DAY, title: null })
    store.setTitle('https://example.com/a', 'From the page', 'page')
    const again = store.recordCopy({ url: 'https://example.com/a', domain: 'example.com', anchorTitle: 'From the link text' }, NOW)
    expect(again).toMatchObject({
      copyCount: 2,
      firstCopiedAt: NOW - DAY,
      lastCopiedAt: NOW,
      title: 'From the link text',
      titleSource: 'anchor',
      lookupStatus: 'done',
    })
    const anchored = store.recordCopy({ url: 'https://example.com/b', domain: 'example.com', anchorTitle: 'B' }, NOW)
    expect(anchored).toMatchObject({ title: 'B', titleSource: 'anchor', lookupStatus: 'done' })
    expect(store.pending(10)).toEqual([])
  })

  it('lists newest first and searches title, address and domain', () => {
    const { store } = storeSetup()
    store.recordCopy({ url: 'https://github.com/org/repo', domain: 'github.com', anchorTitle: 'Repo home' }, NOW - 2)
    store.recordCopy({ url: 'https://example.com/b', domain: 'example.com', anchorTitle: null }, NOW - 1)
    expect(store.list().map((link) => link.url)).toEqual(['https://example.com/b', 'https://github.com/org/repo'])
    expect(store.list({ search: 'repo HOME' }).map((link) => link.url)).toEqual(['https://github.com/org/repo'])
    expect(store.list({ search: 'example' })).toHaveLength(1)
    expect(store.count()).toBe(2)
  })

  it('deletes unpinned links after 180 days and keeps at most the newest 5000', () => {
    const { db, store } = storeSetup()
    store.recordCopy({ url: 'https://old.example.com/', domain: 'old.example.com', anchorTitle: null }, NOW - 181 * DAY)
    store.recordCopy({ url: 'https://pinned.example.com/', domain: 'pinned.example.com', anchorTitle: null }, NOW - 400 * DAY)
    store.setPinned('https://pinned.example.com/', true)
    const insert = db.connection.prepare(
      "INSERT INTO links (url, domain, first_copied_at, last_copied_at, copy_count, pinned, lookup_status) VALUES (?, 'x.com', ?, ?, 1, 0, 'done')",
    )
    db.connection.exec('BEGIN')
    for (let i = 0; i < 5002; i++) insert.run(`https://x.com/${i}`, NOW - i * 1000, NOW - i * 1000)
    db.connection.exec('COMMIT')

    expect(store.prune(NOW)).toBe(3)
    expect(store.get('https://old.example.com/')).toBeNull()
    expect(store.get('https://pinned.example.com/')?.pinned).toBe(true)
    expect(store.get('https://x.com/0')).not.toBeNull()
    expect(store.get('https://x.com/4999')).not.toBeNull()
    expect(store.get('https://x.com/5000')).toBeNull()
    expect(store.count()).toBe(5001)
  })

  it('pins, deletes, clears and requeues skipped lookups', () => {
    const { store } = storeSetup()
    store.recordCopy({ url: 'https://a.com/', domain: 'a.com', anchorTitle: null }, NOW)
    store.setLookupStatus('https://a.com/', 'skipped')
    expect(store.requeueSkipped()).toBe(1)
    expect(store.pending(5)).toEqual(['https://a.com/'])
    store.setPinned('https://a.com/', true)
    expect(store.get('https://a.com/')?.pinned).toBe(true)
    store.delete('https://a.com/')
    expect(store.count()).toBe(0)
    store.recordCopy({ url: 'https://b.com/', domain: 'b.com', anchorTitle: null }, NOW)
    store.clear()
    expect(store.count()).toBe(0)
  })
})

describe('fetchPageTitle', () => {
  const fixtures = join(import.meta.dirname, 'fixtures/links')
  let server: Server
  let port = 0
  const requests: string[] = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '/'
      requests.push(`${path} ${req.headers['user-agent'] ?? ''} cookie=${req.headers.cookie ?? ''}`)
      const page = (name: string, type = 'text/html; charset=utf-8'): void => {
        res.writeHead(200, { 'content-type': type })
        res.end(readFileSync(join(fixtures, name)))
      }
      const redirect = (location: string): void => {
        res.writeHead(302, { location })
        res.end()
      }
      if (path === '/article') page('article.html')
      else if (path === '/plain') page('plain-title.html', 'text/html')
      else if (path === '/login') page('login.html')
      else if (path === '/latin1') page('latin1.html', 'text/html')
      else if (path === '/late') page('late-title.html')
      else if (path === '/pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' })
        res.end('%PDF-1.7')
      } else if (path === '/missing') {
        res.writeHead(404, { 'content-type': 'text/html' })
        res.end('<title>Our blog</title>')
      } else if (path === '/moved') redirect(`http://titles.test:${port}/plain`)
      else if (path === '/to-local') redirect('http://127.0.0.1:9/secret')
      // `new URL` turns this into [::ffff:7f00:1]: loopback, spelled so a naive check misses it.
      else if (path === '/to-mapped') redirect(`http://[::ffff:127.0.0.1]:${port}/plain`)
      else if (path === '/to-private') redirect(`http://192.168.1.1:${port}/plain`)
      else if (path === '/to-metadata') redirect('http://169.254.169.254/latest/meta-data/')
      else if (path === '/to-intranet') redirect(`http://intranet:${port}/plain`)
      else if (path === '/to-rebound') redirect(`http://rebound.test:${port}/plain`)
      else if (path === '/to-magic') redirect(`http://titles.test:${port}/login/magic/abc`)
      else if (path === '/stall') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.write('<html><head>')
        // Never finishes.
      } else {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })

  /**
   * `titles.test` stands for a public site served by the local stand-in, so for these tests only
   * its address (127.0.0.1) is let through. `rebound.test` is a public-looking name that resolves
   * to loopback, as a DNS-rebinding attacker would arrange.
   */
  const names: Record<string, string> = { 'titles.test': '127.0.0.1', 'rebound.test': '127.0.0.1', 'mixed.test': '127.0.0.1' }
  const resolve: Resolver = async (hostname) => {
    if (hostname === 'mixed.test') return [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]
    const address = names[hostname]
    if (!address) throw Object.assign(new Error(`no such host ${hostname}`), { code: 'ENOTFOUND' })
    return [{ address, family: 4 }]
  }
  const resolved: string[] = []
  const tracking: Resolver = async (hostname) => {
    resolved.push(hostname)
    return resolve(hostname)
  }
  let standInAllowed = true
  const allowAddress = (address: string, hostname: string): boolean => standInAllowed && hostname === 'titles.test' && address === '127.0.0.1'
  const title = (path: string, options: Parameters<typeof fetchPageTitle>[1] = {}) =>
    fetchPageTitle(`http://titles.test:${port}${path}`, { resolve: tracking, allowAddress, ...options })

  it('reads og:title first, then <title>, and decodes the page charset', async () => {
    expect(await title('/article')).toBe('How we sped up search by 4×')
    expect(await title('/plain')).toBe('Release notes – v2.3')
    expect(await title('/latin1')).toBe('Café menü')
  })

  it('rejects sign-in pages, error responses and things that are not pages', async () => {
    expect(await title('/login')).toBeNull()
    expect(await title('/missing')).toBeNull()
    expect(await title('/pdf')).toBeNull()
  })

  it('reads no more than the first 64 KB', async () => {
    expect(await title('/late')).toBeNull()
    expect(await title('/late', { maxBytes: 200_000 })).toBe('Too far down')
  })

  it('follows redirects that pass the privacy and one-time checks, and no others', async () => {
    expect(await title('/moved')).toBe('Release notes – v2.3')
    requests.length = 0
    expect(await title('/to-local')).toBeNull()
    expect(await title('/to-magic')).toBeNull()
    expect(requests.map((line) => line.split(' ')[0])).toEqual(['/to-local', '/to-magic'])
  })

  it('never follows a redirect into the local network, however the address is spelled', async () => {
    requests.length = 0
    resolved.length = 0
    for (const path of ['/to-mapped', '/to-private', '/to-metadata', '/to-intranet', '/to-rebound']) {
      expect(await title(path), path).toBeNull()
    }
    // Only the first hop of each reached the stand-in.
    expect(requests.map((line) => line.split(' ')[0])).toEqual(['/to-mapped', '/to-private', '/to-metadata', '/to-intranet', '/to-rebound'])
    // `rebound.test` was resolved, and refused at connect time because it points at loopback.
    expect(resolved.filter((name) => name === 'rebound.test')).toHaveLength(1)
  })

  it('refuses a name that resolves to loopback, even partly, with the default address rule', async () => {
    requests.length = 0
    for (const host of ['rebound.test', 'mixed.test']) {
      await expect(fetchPageTitle(`http://${host}:${port}/plain`, { resolve })).rejects.toBeInstanceOf(BlockedAddressError)
    }
    expect(requests).toEqual([])
  })

  it('refuses local and private hosts before connecting', async () => {
    standInAllowed = false
    requests.length = 0
    resolved.length = 0
    try {
      for (const host of [
        '127.0.0.1',
        '[::1]',
        '[0::1]',
        '[::0:1]',
        '[::ffff:7f00:1]',
        '[::ffff:127.0.0.1]',
        '192.168.1.1',
        '10.0.0.5',
        '169.254.169.254',
        '[fd00::1]',
        '[fe80::1]',
        'intranet',
        'jira.corp',
        'printer.local',
      ]) {
        expect(await fetchPageTitle(`http://${host}:${port}/plain`, { resolve: tracking }), host).toBeNull()
      }
    } finally {
      standInAllowed = true
    }
    expect(requests).toEqual([])
    expect(resolved).toEqual([])
  })

  it('gives up after the timeout', async () => {
    const started = Date.now()
    await expect(title('/stall', { timeoutMs: 300 })).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('sends no cookies and a generic user agent', async () => {
    requests.length = 0
    await title('/plain')
    expect(requests[0]).toMatch(/^\/plain Mozilla\/5\.0 \(compatible; link-title-fetcher\) cookie=$/)
  })
})

describe('TitleLookups', () => {
  function setup(options: { lookupTitles?: boolean; modelLabels?: boolean; page?: string | null | Error; label?: string | null } = {}) {
    const { store } = storeSetup()
    const fetched: string[] = []
    const labelled: string[] = []
    const lookups = new TitleLookups({
      store,
      settings: () => ({ lookupTitles: options.lookupTitles ?? true, modelLabels: options.modelLabels ?? false }),
      fetchTitle: async (url) => {
        fetched.push(url)
        if (options.page instanceof Error) throw options.page
        return options.page ?? null
      },
      label: async (url) => {
        labelled.push(url)
        return options.label ?? null
      },
      onChanged: () => {},
    })
    const add = (url: string): void => void store.recordCopy({ url, domain: 'example.com', anchorTitle: null }, NOW)
    return { store, lookups, fetched, labelled, add }
  }

  it('saves the page title', async () => {
    const t = setup({ page: 'A page' })
    t.add('https://example.com/a')
    await t.lookups.lookup('https://example.com/a')
    expect(t.store.get('https://example.com/a')).toMatchObject({ title: 'A page', titleSource: 'page', lookupStatus: 'done' })
  })

  it('never fetches one-time links, and skips when lookups are off', async () => {
    const t = setup({ page: 'x' })
    t.add('https://example.com/unsubscribe/123')
    await t.lookups.lookup('https://example.com/unsubscribe/123')
    expect(t.fetched).toEqual([])
    expect(t.store.get('https://example.com/unsubscribe/123')?.lookupStatus).toBe('skipped')

    const off = setup({ lookupTitles: false, page: 'x' })
    off.add('https://example.com/b')
    await off.lookups.lookup('https://example.com/b')
    expect(off.fetched).toEqual([])
    expect(off.store.get('https://example.com/b')?.lookupStatus).toBe('skipped')
  })

  it('asks the model only when that is switched on and no title was found', async () => {
    const t = setup({ page: null, modelLabels: true, label: 'Example · Page b' })
    t.add('https://example.com/b')
    await t.lookups.lookup('https://example.com/b')
    expect(t.store.get('https://example.com/b')).toMatchObject({ title: 'Example · Page b', titleSource: 'model' })

    const failing = setup({ page: new Error('offline') })
    failing.add('https://example.com/c')
    await failing.lookups.lookup('https://example.com/c')
    expect(failing.labelled).toEqual([])
    expect(failing.store.get('https://example.com/c')?.lookupStatus).toBe('failed')
  })

  it('neither fetches nor labels one-time links and links into a private network', async () => {
    for (const url of ['https://example.com/unsubscribe/123', 'http://192.168.1.1/admin', 'http://intranet/wiki', 'https://jira.corp/browse/A-1']) {
      const t = setup({ page: 'x', modelLabels: true, label: 'Label' })
      t.add(url)
      await t.lookups.lookup(url)
      expect(t.fetched, url).toEqual([])
      expect(t.labelled, url).toEqual([])
      expect(t.store.get(url)?.lookupStatus, url).toBe('skipped')
    }
  })

  it('does not label a link whose name turned out to point into a private network', async () => {
    const t = setup({ page: new BlockedAddressError('wiki.example.com', '10.0.0.5'), modelLabels: true, label: 'Label' })
    t.add('https://wiki.example.com/page')
    await t.lookups.lookup('https://wiki.example.com/page')
    expect(t.fetched).toEqual(['https://wiki.example.com/page'])
    expect(t.labelled).toEqual([])
    expect(t.store.get('https://wiki.example.com/page')?.lookupStatus).toBe('skipped')
  })

  it('looks nothing up while copied-link history is switched off', async () => {
    let enabled = false
    const { store } = storeSetup()
    const fetched: string[] = []
    const lookups = new TitleLookups({
      store,
      settings: () => ({ enabled, lookupTitles: true, modelLabels: true }),
      fetchTitle: async (url) => {
        fetched.push(url)
        return 'T'
      },
      label: async () => 'L',
      onChanged: () => {},
    })
    store.recordCopy({ url: 'https://example.com/a', domain: 'example.com', anchorTitle: null }, NOW)
    await lookups.pump()
    await lookups.lookup('https://example.com/a')
    expect(fetched).toEqual([])
    expect(store.get('https://example.com/a')?.lookupStatus).toBe('pending')
    enabled = true
    await lookups.pump()
    expect(fetched).toEqual(['https://example.com/a'])
  })

  it('works the queue newest first, then backfills what is pending', async () => {
    const t = setup({ page: 'T' })
    t.add('https://example.com/old')
    t.add('https://example.com/new')
    t.lookups.enqueue('https://example.com/new')
    await t.lookups.pump()
    await t.lookups.pump()
    await t.lookups.pump()
    expect(t.fetched).toEqual(['https://example.com/new', 'https://example.com/old'])
  })
})

describe('labelWithModel', () => {
  it('uses the label prompt and parses the reply', async () => {
    const complete = vi.fn(async (_prompt: Prompt) => '"GitHub · Repo home"')
    const label = await labelWithModel({ label: 'test', complete, chat: async () => '' }, 'https://github.com/org/repo', null)
    expect(label).toBe('GitHub · Repo home')
    expect(complete.mock.calls[0]?.[0]).toMatchObject({ user: 'Link: https://github.com/org/repo' })
    expect(await labelWithModel(null, 'https://x.com/', null)).toBeNull()
  })

  it('never sends one-time links or private-network links to the model', async () => {
    const complete = vi.fn(async (_prompt: Prompt) => 'Label')
    const model = { label: 'test', complete, chat: async () => '' }
    for (const url of [
      'https://example.com/login/magic/Ab12Cd34Ef56Gh78Ij90',
      'https://example.com/reset-password/xyz',
      'https://example.com/go?t=Ab12Cd34Ef56Gh78Ij90Kl',
      'http://10.0.0.5/wiki',
      'http://[fd00::1]/',
      'http://intranet/',
      'https://jira.corp/browse/A-1',
    ]) {
      expect(mayLabel(url), url).toBe(false)
      expect(await labelWithModel(model, url, null), url).toBeNull()
    }
    expect(complete).not.toHaveBeenCalled()
    expect(mayLabel('https://github.com/org/repo/pull/42')).toBe(true)
    // A long opaque id may be a share-with-link capability: kept, but not sent anywhere.
    expect(mayLabel('https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit')).toBe(false)
  })
})

describe('LinkHistory', () => {
  const links: Settings['links'] = { enabled: true, lookupTitles: true, modelLabels: false }

  it('records copies, queues titles and nudges on the third copy', async () => {
    const db = new Database(':memory:')
    const clipboard = new FakeClipboard()
    const nudged: string[] = []
    const history = new LinkHistory({
      db: db.connection,
      clipboard,
      busy: () => false,
      isOwnWrite: () => false,
      settings: () => links,
      fetchTitle: async () => 'Title',
      label: async () => null,
      onChanged: () => {},
      onNudge: (link) => nudged.push(link.url),
      pollMs: 60_000,
      titleIntervalMs: 60_000,
    })
    await history.start()
    expect(history.watching).toBe(true)
    for (const url of ['https://a.com/', 'https://b.com/', 'https://a.com/', 'https://b.com/', 'https://a.com/', 'https://a.com/']) {
      clipboard.copy(url)
      await history.checkNow()
    }
    // The last two copies are the same text back to back: the clipboard did not change, so one copy.
    expect(history.store.get('https://a.com/')?.copyCount).toBe(3)
    expect(nudged).toEqual(['https://a.com/'])
    await history.titles.pump()
    expect(history.store.get('https://a.com/')?.title).toBe('Title')
    history.stop()
  })

  it('stops watching when switched off', async () => {
    const db = new Database(':memory:')
    let current = { ...links }
    const history = new LinkHistory({
      db: db.connection,
      clipboard: new FakeClipboard(),
      busy: () => false,
      isOwnWrite: () => false,
      settings: () => current,
      fetchTitle: async () => null,
      label: async () => null,
      onChanged: () => {},
      onNudge: () => {},
      pollMs: 60_000,
      titleIntervalMs: 60_000,
    })
    await history.start()
    expect(history.lookingUpTitles).toBe(true)
    current = { ...links, enabled: false }
    await history.applySettings()
    expect(history.watching).toBe(false)
    expect(history.lookingUpTitles).toBe(false)
    current = { ...links }
    await history.applySettings()
    expect(history.lookingUpTitles).toBe(true)
    history.stop()
  })
})

describe('chordToAccelerator', () => {
  const cases: [string[], string, string | null][] = [
    [['AltLeft', 'KeyK'], 'darwin', 'Alt+K'],
    [['AltRight', 'KeyK'], 'linux', 'Alt+K'],
    [['MetaLeft', 'ShiftLeft', 'KeyL'], 'darwin', 'Command+Shift+L'],
    [['MetaLeft', 'KeyL'], 'win32', 'Super+L'],
    [['ControlLeft', 'AltLeft', 'Digit3'], 'linux', 'Control+Alt+3'],
    [['ControlLeft', 'Space'], 'darwin', 'Control+Space'],
    [['ShiftLeft', 'ArrowUp'], 'win32', 'Shift+Up'],
    [['AltLeft', 'Slash'], 'linux', 'Alt+/'],
    [['ControlLeft', 'Enter'], 'linux', 'Control+Return'],
    [['ControlLeft', 'Numpad5'], 'linux', 'Control+num5'],
    [['F13'], 'darwin', 'F13'],
    [['KeyK'], 'darwin', null],
    [['AltLeft'], 'darwin', null],
    [['AltLeft', 'KeyK', 'KeyJ'], 'darwin', null],
    [['Fn', 'KeyK'], 'darwin', null],
    [['AltLeft', 'CapsLock'], 'darwin', null],
    [[], 'darwin', null],
  ]
  it.each(cases)('%j on %s is %s', (chord, platform, expected) => {
    expect(chordToAccelerator(chord, platform as 'darwin')).toBe(expected)
  })
})

describe('GlobalShortcutBinding', () => {
  function setup(refuse: string[] = []) {
    const registered = new Map<string, () => void>()
    const log: string[] = []
    const registry: ShortcutRegistry = {
      register: (accelerator, callback) => {
        log.push(`register ${accelerator}`)
        if (refuse.includes(accelerator)) return false
        registered.set(accelerator, callback)
        return true
      },
      unregister: (accelerator) => {
        log.push(`unregister ${accelerator}`)
        registered.delete(accelerator)
      },
    }
    const presses: number[] = []
    const binding = new GlobalShortcutBinding(registry, 'linux', () => presses.push(1))
    return { binding, registry, registered, log, presses }
  }

  it('registers the chord and calls back on press', () => {
    const t = setup()
    expect(t.binding.set(['AltLeft', 'KeyK'])).toEqual({ state: 'active', accelerator: 'Alt+K' })
    t.registered.get('Alt+K')?.()
    expect(t.presses).toHaveLength(1)
    // Setting the same chord again does not re-register.
    t.binding.set(['AltRight', 'KeyK'])
    expect(t.log).toEqual(['register Alt+K'])
  })

  it('registers F13 as a global toggle and does not pass its key to the hook', () => {
    const t = setup()
    let recording = false
    const binding = new GlobalShortcutBinding(t.registry, 'darwin', () => {
      recording = !recording
    })

    expect(binding.set(['F13'])).toEqual({ state: 'active', accelerator: 'F13' })
    t.registered.get('F13')?.()
    expect(recording).toBe(true)
    t.registered.get('F13')?.()
    expect(recording).toBe(false)
    expect(binding.swallows('F13')).toBe(true)
    expect(binding.swallows('AltLeft')).toBe(false)
  })

  it('swaps, pauses, refuses invalid chords and reports a taken one', () => {
    const t = setup(['Control+Alt+L'])
    t.binding.set(['AltLeft', 'KeyK'])
    expect(t.binding.set(['ControlLeft', 'AltLeft', 'KeyL'])).toEqual({ state: 'unavailable', accelerator: 'Control+Alt+L' })
    expect([...t.registered.keys()]).toEqual([])
    expect(t.binding.set(['KeyL'])).toEqual({ state: 'invalid', accelerator: null })
    t.binding.set(['AltLeft', 'KeyK'])
    t.binding.pause()
    expect(t.binding.status).toEqual({ state: 'paused', accelerator: 'Alt+K' })
    expect([...t.registered.keys()]).toEqual([])
    t.binding.resume()
    expect([...t.registered.keys()]).toEqual(['Alt+K'])
    expect(t.binding.set(['AltLeft', 'KeyK'], false)).toEqual({ state: 'off', accelerator: null })
    expect([...t.registered.keys()]).toEqual([])
  })

  it('cleans up a registration when disposed and leaves no stale listener after failure', () => {
    const t = setup(['F13'])
    t.binding.set(['AltLeft', 'KeyK'])
    expect([...t.registered.keys()]).toEqual(['Alt+K'])
    expect(t.binding.set(['F13'])).toEqual({ state: 'unavailable', accelerator: 'F13' })
    expect([...t.registered.keys()]).toEqual([])
    t.binding.dispose()
    expect(t.log).toEqual(['register Alt+K', 'unregister Alt+K', 'register F13'])
  })
})

describe('PillHover', () => {
  it('makes the pill clickable only while the pointer is over its button area', () => {
    vi.useFakeTimers()
    try {
      let cursor = { x: 0, y: 0 }
      const calls: string[] = []
      const hover = new PillHover({
        cursor: () => cursor,
        windowBounds: () => ({ x: 100, y: 800, width: 460, height: 150 }),
        setInteractive: (on) => calls.push(`interactive ${on}`),
        onHover: (on) => calls.push(`hover ${on}`),
      })
      hover.setArea({ x: 155, y: 100, width: 150, height: 46 })
      hover.tick()
      cursor = { x: 300, y: 920 }
      hover.tick()
      vi.advanceTimersByTime(80)
      hover.tick()
      cursor = { x: 300, y: 990 }
      hover.tick()
      expect(calls.at(-1)).toBe('interactive false')
      vi.advanceTimersByTime(140)
      cursor = { x: 300, y: 920 }
      hover.tick()
      vi.advanceTimersByTime(80)
      hover.setArea(null)
      expect(calls).toEqual([
        'interactive true',
        'hover true',
        'interactive false',
        'hover false',
        'interactive true',
        'hover true',
        'interactive false',
        'hover false',
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('PillHover pinned', () => {
  it('stays clickable while pinned, whatever the pointer does', () => {
    let cursor = { x: 0, y: 0 }
    const interactive: boolean[] = []
    const hover = new PillHover({
      cursor: () => cursor,
      windowBounds: () => ({ x: 100, y: 800, width: 460, height: 150 }),
      setInteractive: (on) => interactive.push(on),
      onHover: () => {},
    })
    hover.setArea({ x: 155, y: 100, width: 150, height: 46 })
    hover.setPinned(true)
    cursor = { x: 300, y: 920 }
    hover.tick()
    cursor = { x: 0, y: 0 }
    hover.tick()
    expect(interactive).toEqual([true])
    hover.setPinned(false)
    expect(interactive).toEqual([true, false])
    hover.setArea(null)
  })
})

describe('PillHover drag suppression', () => {
  it('holds the expanded layout and pointer capture through a drag, then allows a second hover', () => {
    vi.useFakeTimers()
    try {
      let cursor = { x: 300, y: 920 }
      const calls: string[] = []
      const hover = new PillHover({
        cursor: () => cursor,
        windowBounds: () => ({ x: 100, y: 800, width: 460, height: 150 }),
        setInteractive: (on) => calls.push(`interactive ${on}`),
        onHover: (on) => calls.push(`hover ${on}`),
      })
      hover.setArea({ x: 155, y: 100, width: 150, height: 46 })
      hover.tick()
      vi.advanceTimersByTime(80)
      hover.setSuppressed(true)
      cursor = { x: 0, y: 0 }
      hover.tick()
      vi.advanceTimersByTime(400)
      expect(calls).toEqual(['interactive true', 'hover true'])
      hover.setSuppressed(false)
      vi.advanceTimersByTime(200)
      expect(calls.slice(-2)).toEqual(['interactive false', 'hover false'])
      cursor = { x: 300, y: 920 }
      hover.tick()
      vi.advanceTimersByTime(80)
      expect(calls.slice(-2)).toEqual(['interactive true', 'hover true'])
      hover.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a pending hover when its area disappears', () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      const hover = new PillHover({
        cursor: () => ({ x: 300, y: 920 }),
        windowBounds: () => ({ x: 100, y: 800, width: 460, height: 150 }),
        setInteractive: (on) => calls.push(`interactive ${on}`),
        onHover: (on) => calls.push(`hover ${on}`),
      })
      hover.setArea({ x: 155, y: 100, width: 150, height: 46 })
      hover.tick()
      hover.setArea(null)
      vi.advanceTimersByTime(200)
      expect(calls).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('pickerBounds', () => {
  const workArea = { x: 0, y: 0, width: 1600, height: 1000 }
  it('opens below the pointer, centred, and stays on screen', () => {
    expect(pickerBounds({ x: 800, y: 100 }, workArea)).toEqual({ x: 570, y: 114, width: 460, height: 460 })
    expect(pickerBounds({ x: 10, y: 100 }, workArea).x).toBe(0)
    expect(pickerBounds({ x: 1590, y: 100 }, workArea).x).toBe(1140)
    // No room below: above the pointer instead.
    expect(pickerBounds({ x: 800, y: 900 }, workArea).y).toBe(900 - 14 - 460)
  })
})

describe('pill positioning', () => {
  const workArea = { x: 0, y: 0, width: 1600, height: 1000 }
  const centred = { x: 0, y: 0 }

  it('keeps arbitrary drop points on either side, with the original button under the pointer', () => {
    for (const x of [256, 511, 663, 952, 1189, 1441]) {
      const position = draggedPillPosition({ x, y: 970 }, { x: -30, y: 0 }, workArea)
      expect(pillBounds(workArea, 18, position)).toEqual({ x: x - 65, y: 894, width: 190, height: 88 })
    }
  })

  it('snaps the capsule centre within 20 points and holds through small movements', () => {
    for (const x of [-30, 0, 27]) {
      const drag = (distance: number, previous?: ReturnType<typeof draggedPillPosition>) =>
        draggedPillPosition({ x: 800 + x + distance, y: 970 }, { x, y: 0 }, workArea, previous)
      for (const sign of [-1, 1]) {
        expect(pillBounds(workArea, 18, drag(sign * 21)).x).toBe(705 + sign * 21)
        const snap = drag(sign * 20)
        expect(snap).toEqual({ edge: 'bottom', fraction: 0.5 })
        expect(drag(sign * 34, snap)).toEqual(snap)
        expect(pillBounds(workArea, 18, drag(sign * 35, snap)).x).toBe(705 + sign * 35)
      }
    }
  })

  it.each(['left', 'right'] as const)('slides vertically and snaps along the %s edge', (edge) => {
    const x = edge === 'left' ? 25 : 1575
    const offset = { x: 0, y: -30 }
    const free = draggedPillPosition({ x, y: 320 }, offset, workArea)
    expect(free).toEqual({ edge, fraction: 0.35 })
    const bounds = pillBounds(workArea, 6, free)
    expect(bounds.y + bounds.height / 2).toBe(350)
    expect(edge === 'left' ? bounds.x : 1600 - bounds.x - bounds.width).toBe(6)
    const snap = draggedPillPosition({ x, y: 490 }, offset, workArea, free)
    expect(snap).toEqual({ edge, fraction: 0.5 })
    expect(draggedPillPosition({ x, y: 440 }, offset, workArea, snap)).toEqual(snap)
    expect(draggedPillPosition({ x, y: 430 }, offset, workArea, snap).fraction).toBe(0.46)
    expect(pillBounds(workArea, 6, { edge, fraction: 0 }).y).toBe(6)
    expect(pillBounds(workArea, 6, { edge, fraction: 1 }).y + bounds.height).toBe(994)
    expect(savedPillPosition(free)).toEqual(free)
  })

  it('holds the current edge at a corner until the pointer clearly turns', () => {
    const corner = { x: 40, y: 960 }
    const bottom = draggedPillPosition(corner, centred, workArea)
    expect(bottom.edge).toBe('bottom')
    const left = draggedPillPosition({ x: 40, y: 910 }, centred, workArea, bottom)
    expect(left.edge).toBe('left')
    expect(draggedPillPosition(corner, centred, workArea, left).edge).toBe('left')
    expect(draggedPillPosition({ x: 100, y: 960 }, centred, workArea, left).edge).toBe('bottom')
  })

  it('uses the dropped display and restores the same relative centre on different displays', () => {
    const other = { x: -2000, y: -300, width: 2000, height: 1100 }
    const position = draggedPillPosition({ x: -1530, y: 770 }, { x: -30, y: 0 }, other)
    expect(position).toEqual({ edge: 'bottom', fraction: 0.25 })
    expect(pillBounds(other, 6, position)).toEqual({ x: -1595, y: 706, width: 190, height: 88 })
    expect(pillBounds(workArea, 6, position).x).toBe(305)
    expect(pillBounds(workArea, 6, position, 'details').x).toBe(170)
    const side = draggedPillPosition({ x: -1980, y: -25 }, centred, other)
    expect(side).toEqual({ edge: 'left', fraction: 0.25 })
    const details = pillBounds(workArea, 6, side, 'details')
    expect(details.y + details.height / 2).toBe(250)
  })

  it('keeps the window inside the work area and reads old saved anchors', () => {
    expect(pillBounds(workArea, 18, draggedPillPosition({ x: 1590, y: 980 }, centred, workArea)).x).toBe(1392)
    expect(pillBounds(workArea, 18, draggedPillPosition({ x: 0, y: 980 }, centred, workArea)).x).toBe(18)
    expect(pillBounds(workArea, 18, savedPillPosition('left')).x).toBe(18)
    expect(pillBounds(workArea, 18, savedPillPosition('right')).x).toBe(1392)
    expect(savedPillPosition(0.384)).toEqual({ edge: 'bottom', fraction: 0.384 })
    for (const invalid of [-1, 2, NaN, undefined, 'center', 'unknown', { edge: 'top', fraction: 0.2 }, { edge: 'left', fraction: -1 }]) {
      expect(savedPillPosition(invalid)).toEqual({ edge: 'bottom', fraction: 0.5 })
    }
  })
})
