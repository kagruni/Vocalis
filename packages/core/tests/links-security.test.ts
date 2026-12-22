import { describe, expect, it } from 'vitest'
import {
  anchorTextFor,
  checkCopiedLink,
  classifyAddress,
  extractPageTitle,
  isFetchableHost,
  isLocalHost,
  looksLikeOneTimeLink,
  parseIPv6,
  tidyTitle,
} from '../src/links'

describe('parseIPv6', () => {
  it('reads every spelling of an address', () => {
    expect(parseIPv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIPv6('0::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIPv6('::0:1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIPv6('0000:0:0:0:0:0:0:0001')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIPv6('::ffff:127.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
    expect(parseIPv6('::ffff:7f00:1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
    expect(parseIPv6('fe80::1')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1])
    expect(parseIPv6('2001:db8::')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 0])
  })
  it('refuses what is not an address', () => {
    for (const text of ['', ':', ':::', '1::2::3', '12345::', 'g::1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7', '::1.2.3', '1.2.3.4::', 'fe80::1%eth0']) {
      expect(parseIPv6(text), text).toBeNull()
    }
  })
})

describe('classifyAddress', () => {
  const table: [string, string][] = [
    ['8.8.8.8', 'public'],
    ['1.1.1.1', 'public'],
    ['127.0.0.1', 'loopback'],
    ['2130706433', 'loopback'],
    ['0x7f.1', 'loopback'],
    ['0.0.0.0', 'unspecified'],
    ['10.0.0.5', 'private'],
    ['172.16.3.4', 'private'],
    ['172.32.0.1', 'public'],
    ['192.168.1.1', 'private'],
    ['100.64.0.1', 'private'],
    ['100.128.0.1', 'public'],
    ['169.254.169.254', 'link-local'],
    ['224.0.0.251', 'multicast'],
    ['255.255.255.255', 'broadcast'],
    ['240.0.0.1', 'reserved'],
    ['[::1]', 'loopback'],
    ['[0::1]', 'loopback'],
    ['[::0:1]', 'loopback'],
    ['[::]', 'unspecified'],
    ['[::ffff:7f00:1]', 'loopback'],
    ['[::ffff:127.0.0.1]', 'loopback'],
    ['[::ffff:192.168.0.1]', 'private'],
    ['[::ffff:0:a00:5]', 'private'],
    ['[::7f00:1]', 'loopback'],
    ['[::ffff:8.8.8.8]', 'public'],
    ['[64:ff9b::a9fe:a9fe]', 'link-local'],
    ['[2002:c0a8:101::1]', 'private'],
    ['[fe80::1]', 'link-local'],
    ['[febf::1]', 'link-local'],
    ['[fec0::1]', 'private'],
    ['[fd00::1]', 'private'],
    ['[fc00::1]', 'private'],
    ['[ff02::1]', 'multicast'],
    ['[2001:db8::1]', 'reserved'],
    ['[2001::1]', 'reserved'],
    ['[2606:4700:4700::1111]', 'public'],
  ]
  it.each(table)('%s is %s', (address, kind) => expect(classifyAddress(address)).toBe(kind))
  it('is null for names', () => {
    expect(classifyAddress('example.com')).toBeNull()
    expect(classifyAddress('127.0.0.1.nip.io')).toBeNull()
  })
})

describe('isLocalHost', () => {
  it('knows loopback in IPv6 spellings', () => {
    for (const host of ['[::1]', '[0::1]', '[::0:1]', '[0:0:0:0:0:0:0:1]', '[::ffff:7f00:1]', '[::ffff:127.0.0.1]', '[::]', 'localhost.', 'x.localhost']) {
      expect(isLocalHost(host), host).toBe(true)
    }
    expect(isLocalHost('[2606:4700::1111]')).toBe(false)
    expect(isLocalHost('192.168.1.1')).toBe(false)
  })
})

describe('isFetchableHost', () => {
  const refused = [
    '192.168.1.1',
    '10.0.0.5',
    '172.20.1.1',
    '100.100.100.100',
    '169.254.169.254',
    '127.0.0.1',
    '0.0.0.0',
    '255.255.255.255',
    '224.0.0.1',
    '[fd00::1]',
    '[fe80::1]',
    '[::1]',
    '[0::1]',
    '[::0:1]',
    '[::ffff:7f00:1]',
    '[::ffff:a9fe:a9fe]',
    '[ff02::1]',
    '[::]',
    'intranet',
    'nas',
    'localhost',
    'jira.corp',
    'printer.local',
    'wiki.internal',
    'router.lan',
    'box.home.arpa',
    'app.localhost',
  ]
  it.each(refused)('refuses %s', (host) => expect(isFetchableHost(host)).toBe(false))

  // Names are allowed here; that they resolve to public addresses is checked when connecting.
  const allowed = ['example.com', 'www.github.com', 'münchen.de', '8.8.8.8', '[2606:4700:4700::1111]', '127.0.0.1.nip.io']
  it.each(allowed)('allows %s', (host) => expect(isFetchableHost(host)).toBe(true))
})

describe('checkCopiedLink: links that are secrets', () => {
  const dropped: [string, string][] = [
    ['https://app.example.com/oauth/callback?code=4/0AY0e-g7abc&state=xyz', 'one-time'],
    ['https://app.example.com/cb?code=abc&state=1', 'one-time'],
    ['https://example.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=AbC123dEf456', 'one-time'],
    ['https://cas.example.edu/app?ticket=ST-12345-abcdef', 'one-time'],
    ['https://example.com/magic-link/Ab12Cd34Ef56', 'one-time'],
    ['https://example.com/reset-password/Mjk/5x8-a1b2c3d4e5f6', 'one-time'],
    ['https://example.com/login/verify?email=me%40example.com&nonce=8a7f6e5d4c3b', 'one-time'],
    ['https://example.com/unsubscribe/Ab12Cd34Ef56Gh78Ij90Kl', 'one-time'],
    ['https://hooks.slack.com/services/T0001/B0001/XXXXXXXXXXXXXXXXXXXXXXXX', 'secret-link'],
    ['https://hooks.slack.com/workflows/T0001/A0001/1234/abcdef', 'secret-link'],
    ['https://discord.com/api/webhooks/1234567890/abcdefghijklmnopqrstuvwxyz', 'secret-link'],
    ['https://ptb.discord.com/api/v10/webhooks/1234567890/abcdefghijklmnop', 'secret-link'],
    ['https://discordapp.com/api/webhooks/1234567890/abcdefghijklmnop', 'secret-link'],
    ['https://contoso.webhook.office.com/webhookb2/abc@def/IncomingWebhook/123/456', 'secret-link'],
    ['https://hooks.zapier.com/hooks/catch/123456/abcdef/', 'secret-link'],
    ['https://api.telegram.org/bot123456:ABC-DEF1234ghIkl/getMe', 'secret-link'],
    ['https://example.com/api/webhooks/123/abcdefghijklmnopqrstuvwx', 'secret-link'],
    ['https://shop.example.com/cart;jsessionid=0123456789ABCDEF?item=1', 'secret-link'],
    ['https://example.com/a;JSESSIONID=abc/b', 'secret-link'],
    ['https://example.com/s/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVPmB92K27uhbUJU1p1r', 'secret-link'],
    ['https://example.com/view?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig', 'secret-link'],
    ['https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456/view?resourcekey=0-AbCdEf', 'secret-in-query'],
    ['https://example.com/embed?jwt=abc.def.ghi', 'secret-in-query'],
    ['https://example.com/?code_verifier=abc', 'secret-in-query'],
  ]
  it.each(dropped)('drops %s', (input, reason) => {
    expect(checkCopiedLink(input)).toEqual({ ok: false, reason })
  })

  const kept: [string, string][] = [
    // Long ids are not secrets: these are the links people keep.
    ['https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit', 'https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'],
    ['https://www.youtube.com/playlist?list=PLbpi6ZahtOH6Ar_3GPy3workpBAVnV2b9', 'https://www.youtube.com/playlist?list=PLbpi6ZahtOH6Ar_3GPy3workpBAVnV2b9'],
    ['https://x.com/someone/status/1234567890123456789?s=46&t=AbCdEfGhIjKlMnOpQrStUv', 'https://x.com/someone/status/1234567890123456789?s=46&t=AbCdEfGhIjKlMnOpQrStUv'],
    ['https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz0123456', 'https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz0123456'],
    ['https://docs.github.com/en/apps/oauth-apps', 'https://docs.github.com/en/apps/oauth-apps'],
    ['https://github.com/login', 'https://github.com/login'],
    ['https://slack.com/help/articles/115005265063-Incoming-webhooks-for-Slack', 'https://slack.com/help/articles/115005265063-Incoming-webhooks-for-Slack'],
    // A code without `state` and shorter than a credential is not an OAuth callback.
    ['https://example.com/promo?code=SAVE', 'https://example.com/promo?code=SAVE'],
    // Recording an intranet link is fine; only fetching it is refused.
    ['http://intranet/wiki/Home', 'http://intranet/wiki/Home'],
    ['http://192.168.1.1/admin', 'http://192.168.1.1/admin'],
    ['https://jira.corp/browse/ABC-1', 'https://jira.corp/browse/ABC-1'],
    // A code or token in the fragment is cut off, the link is kept.
    ['https://app.example.com/done#code=abc123&tab=2', 'https://app.example.com/done#tab=2'],
    ['https://app.example.com/#/x?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig', 'https://app.example.com/#/x'],
  ]
  it.each(kept)('keeps %s', (input, url) => {
    expect(checkCopiedLink(input)).toMatchObject({ ok: true, url })
  })

  it('drops loopback in every IPv6 spelling', () => {
    for (const host of ['[0::1]', '[::0:1]', '[::ffff:7f00:1]', '[0:0:0:0:0:0:0:1]', '[::]']) {
      expect(checkCopiedLink(`http://${host}:8080/`), host).toEqual({ ok: false, reason: 'local' })
    }
  })

  it('never fetches a link that is a secret', () => {
    expect(looksLikeOneTimeLink('https://hooks.slack.com/services/T0001/B0001/XXXX')).toBe(true)
    expect(looksLikeOneTimeLink('https://shop.example.com/cart;jsessionid=0123')).toBe(true)
  })
})

describe('HTML scanning stays linear on hostile input', () => {
  const MB = 1024 * 1024
  // The regular expressions these scans replaced took over a second on 64 KB and minutes on
  // 1 MB. Linear code does 1 MB in tens of milliseconds once compiled; the bound leaves room for
  // a loaded machine. Each case runs once on 64 KB first so that compiling is not timed.
  const time = (work: (scale: number) => unknown): number => {
    work(1 / 16)
    const started = performance.now()
    work(1)
    return performance.now() - started
  }
  // Quadratic scans took seconds to minutes on these inputs; linear ones take a few ms. The bound
  // sits far from both so that a heavily loaded machine does not fail it.
  const BOUND_MS = 1500
  const hostile: [string, string][] = [
    ['unclosed <meta', '<meta '],
    ['unclosed <svg', '<svg>'],
    ['unclosed <title', '<title>'],
    ['open tags only', '<'],
    ['unclosed attribute quotes', ' content="x'],
    ['<svg> never closed', '<svg><g>'],
  ]
  /** `unit` repeated to fill `scale` megabytes, then a real title. */
  const fill = (unit: string, scale: number, tail = '<title>t</title>'): string => unit.repeat(Math.floor((MB * scale) / unit.length)) + tail
  it.each(hostile)('extractPageTitle: %s (1 MB)', (_name, unit) => {
    expect(time((scale) => extractPageTitle(`<meta${fill(unit, scale)}`))).toBeLessThan(BOUND_MS)
  })

  const anchors: [string, string][] = [
    ['unclosed <a', '<a '],
    ['<a> never closed', '<a href="x">'],
    ['many anchors to other places', '<a href="https://other.example/">x</a>'],
  ]
  it.each(anchors)('anchorTextFor: %s (1 MB)', (_name, unit) => {
    expect(time((scale) => anchorTextFor(fill(unit, scale, ''), 'https://example.com/plan'))).toBeLessThan(BOUND_MS)
  })

  it.each([['<b '], ['   '], ['&amp']])('tidyTitle: 1 MB of %j', (unit) => {
    expect(time((scale) => tidyTitle(fill(unit, scale, '')))).toBeLessThan(BOUND_MS)
  })

  it('still reads titles and anchors the same way', () => {
    expect(extractPageTitle('<svg><title>icon</title></svg><TITLE lang=en>Real</TITLE>')).toBe('Real')
    expect(extractPageTitle('<svg>unclosed<title>Inside</title>')).toBe('Inside')
    expect(extractPageTitle('<metadata><title>Page</title>')).toBe('Page')
    expect(extractPageTitle('<META PROPERTY="og:title" CONTENT="Upper">')).toBe('Upper')
    expect(anchorTextFor('<abbr>x</abbr><A HREF="https://example.com/plan">The <i>plan</i></A >', 'https://example.com/plan')).toBe('The plan')
    expect(anchorTextFor('<a href="https://other.example/">x</a><a href="https://example.com/plan">Second</a>', 'https://example.com/plan')).toBe('Second')
    expect(tidyTitle('a < b and <b>c</b>')).toBe('a c')
    expect(tidyTitle('5 < 6')).toBe('5 < 6')
  })
})
