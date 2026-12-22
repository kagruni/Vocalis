import { describe, expect, it } from 'vitest'
import {
  LinkNudges,
  anchorTextFor,
  buildLinkLabelPrompt,
  checkCopiedLink,
  extractPageTitle,
  frequencyScore,
  frequentWindowMs,
  isUselessTitle,
  linksToRemove,
  looksLikeOneTimeLink,
  parseLinkLabel,
  parseWebUrl,
  pickerSections,
  searchLinks,
  type CopiedLink,
} from '../src/links'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 1, 12)

describe('checkCopiedLink', () => {
  const kept: [string, string, string][] = [
    ['https://example.com/docs/page', 'https://example.com/docs/page', 'example.com'],
    ['  https://www.Example.com  ', 'https://www.example.com/', 'example.com'],
    ['<https://github.com/org/repo/pull/42>', 'https://github.com/org/repo/pull/42', 'github.com'],
    ['HTTP://example.com:80/a?b=1', 'http://example.com/a?b=1', 'example.com'],
    ['https://example.com:8443/a', 'https://example.com:8443/a', 'example.com'],
    ['https://news.ycombinator.com/item?id=42', 'https://news.ycombinator.com/item?id=42', 'news.ycombinator.com'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42', 'youtube.com'],
    ['https://docs.example.com/guide#install', 'https://docs.example.com/guide#install', 'docs.example.com'],
    ['https://10.0.0.5/wiki', 'https://10.0.0.5/wiki', '10.0.0.5'],
    ['https://[2001:db8::1]/x', 'https://[2001:db8::1]/x', '[2001:db8::1]'],
    ['https://münchen.de/stadt', 'https://münchen.de/stadt', 'münchen.de'],
    // Secrets in the fragment are removed; the rest of the fragment stays.
    ['https://app.example.com/cb#access_token=abc123&state=xyz', 'https://app.example.com/cb#state=xyz', 'app.example.com'],
    ['https://app.example.com/#/inbox?token=abc&tab=2', 'https://app.example.com/#/inbox?tab=2', 'app.example.com'],
    ['https://app.example.com/#id_token=abc', 'https://app.example.com/', 'app.example.com'],
    ['https://app.example.com/#/inbox?token=abc', 'https://app.example.com/#/inbox', 'app.example.com'],
    // Lookalikes of password-manager sites are fine.
    ['https://notbitwarden.com/x', 'https://notbitwarden.com/x', 'notbitwarden.com'],
    ['https://proton.me/mail', 'https://proton.me/mail', 'proton.me'],
  ]
  it.each(kept)('keeps %s', (input, url, domain) => {
    expect(checkCopiedLink(input)).toEqual({ ok: true, url, domain })
  })

  const dropped: [string, string][] = [
    ['just some words', 'not-a-link'],
    ['see https://example.com', 'not-a-link'],
    ['https://example.com and more', 'not-a-link'],
    ['ftp://example.com/file', 'not-a-link'],
    ['mailto:someone@example.com', 'not-a-link'],
    ['javascript:alert(1)', 'not-a-link'],
    ['example.com', 'not-a-link'],
    ['https://', 'not-a-link'],
    ['https://exa mple.com', 'not-a-link'],
    ['https://example.com:99999/', 'not-a-link'],
    [`https://example.com/${'a'.repeat(2048)}`, 'too-long'],
    ['http://localhost:3000/', 'local'],
    ['http://LOCALHOST/', 'local'],
    ['http://app.localhost/x', 'local'],
    ['http://127.0.0.1:8080/', 'local'],
    ['http://127.1.2.3/', 'local'],
    ['http://2130706433/', 'local'],
    ['http://0x7f000001/', 'local'],
    ['http://0177.0.0.1/', 'local'],
    ['http://0.0.0.0:5000/', 'local'],
    ['http://[::1]:3000/', 'local'],
    ['http://[::ffff:127.0.0.1]/', 'local'],
    ['https://user:hunter2@example.com/', 'credentials'],
    ['https://user@example.com/', 'credentials'],
    ['https://my.1password.com/vaults/abc', 'password-manager'],
    ['https://vault.bitwarden.com/#/vault', 'password-manager'],
    ['https://lastpass.com/', 'password-manager'],
    ['https://pass.proton.me/u/0', 'password-manager'],
    ['https://proton.me/pass/download', 'password-manager'],
    ['https://example.com/reset?token=abc123', 'secret-in-query'],
    ['https://example.com/?api_key=xyz', 'secret-in-query'],
    ['https://example.com/?API_KEY=xyz', 'secret-in-query'],
    ['https://example.com/?access_token=xyz', 'secret-in-query'],
    ['https://example.com/?password=pw', 'secret-in-query'],
    ['https://example.com/?secret=s', 'secret-in-query'],
    ['https://example.com/?key=k', 'secret-in-query'],
    ['https://example.com/?a=1&auth_token=t', 'secret-in-query'],
    ['https://example.com/?csrfToken=t', 'secret-in-query'],
    ['https://example.com/?client_secret=s', 'secret-in-query'],
    ['https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=abc&X-Amz-Credential=c', 'secret-in-query'],
    ['https://example.com/?x-api-key=k', 'secret-in-query'],
    ['https://example.com/?pass%77ord=pw', 'secret-in-query'],
  ]
  it.each(dropped)('drops %s', (input, reason) => {
    expect(checkCopiedLink(input)).toEqual({ ok: false, reason })
  })
})

describe('parseWebUrl', () => {
  it('splits a link into its parts', () => {
    expect(parseWebUrl('https://a.example.com:8080/p/q?x=1#frag')).toEqual({
      scheme: 'https',
      userinfo: null,
      host: 'a.example.com',
      port: 8080,
      path: '/p/q',
      query: 'x=1',
      fragment: 'frag',
    })
  })
  it('keeps a question mark inside the fragment as part of it', () => {
    expect(parseWebUrl('https://x.com/a#b?c')).toMatchObject({ path: '/a', query: null, fragment: 'b?c' })
  })
})

describe('extractPageTitle', () => {
  it('prefers og:title, then twitter:title, then <title>', () => {
    const page = `<html><head><title>Plain title</title>
      <meta name="twitter:title" content="Twitter title">
      <meta content="Open Graph &amp; friends" property="og:title" /></head></html>`
    expect(extractPageTitle(page)).toBe('Open Graph & friends')
    expect(extractPageTitle('<title>Plain</title><meta name="twitter:title" content=\'Tweet title\'>')).toBe('Tweet title')
    expect(extractPageTitle('<head><title>\n  Hello\n  world &mdash; Blog </title></head>')).toBe('Hello world — Blog')
  })

  it('decodes numeric entities and ignores titles inside inline SVG', () => {
    expect(extractPageTitle('<svg><title>icon</title></svg><title>Caf&#233; &#x2014; menu</title>')).toBe('Café — menu')
  })

  it('falls through a useless og:title to a useful <title>', () => {
    expect(extractPageTitle('<meta property="og:title" content="Sign in"><title>Team roadmap</title>')).toBe('Team roadmap')
  })

  it('returns null for sign-in, error and bot-check pages', () => {
    for (const title of [
      'Sign in',
      'Sign in - Google Accounts',
      'Log in to Figma',
      'Login',
      '404 Not Found',
      'Page Not Found',
      'Access Denied',
      'Just a moment...',
      'Attention Required! | Cloudflare',
      'Error',
      '',
    ]) {
      expect(extractPageTitle(`<title>${title}</title>`), title).toBeNull()
    }
    expect(extractPageTitle('<html><body>no title</body></html>')).toBeNull()
  })

  it('caps very long titles', () => {
    const title = extractPageTitle(`<title>${'word '.repeat(100)}</title>`)
    expect(title?.length).toBe(200)
    expect(title?.endsWith('…')).toBe(true)
  })
})

describe('isUselessTitle', () => {
  it('keeps ordinary titles that merely mention errors', () => {
    expect(isUselessTitle('How we fixed a 500 error in production')).toBe(false)
    expect(isUselessTitle('Signing up for the marathon')).toBe(false)
  })
})

describe('anchorTextFor', () => {
  const url = 'https://example.com/plan'
  it('reads the link text from copied HTML', () => {
    expect(anchorTextFor('<meta charset="utf-8"><a href="https://example.com/plan">Quarterly <b>plan</b></a>', url)).toBe('Quarterly plan')
    expect(anchorTextFor("<a class=x href='https://www.example.com/plan/'>The plan</a>", url)).toBe('The plan')
  })
  it('ignores generic text, the address itself and other links', () => {
    expect(anchorTextFor('<a href="https://example.com/plan">here</a>', url)).toBeNull()
    expect(anchorTextFor('<a href="https://example.com/plan">Click here.</a>', url)).toBeNull()
    expect(anchorTextFor('<a href="https://example.com/plan">https://example.com/plan</a>', url)).toBeNull()
    expect(anchorTextFor('<a href="https://example.com/plan">example.com/plan</a>', url)).toBeNull()
    expect(anchorTextFor('<a href="https://other.com/">Other</a>', url)).toBeNull()
    expect(anchorTextFor('', url)).toBeNull()
  })
})

describe('looksLikeOneTimeLink', () => {
  const oneTime = [
    'https://app.example.com/login/magic/abc',
    'https://example.com/auth/verify?u=12345678',
    'https://example.com/unsubscribe/123',
    'https://list.example.com/unsubscribe?u=1',
    'https://example.com/reset-password/xyz',
    'https://example.com/confirm-email',
    'https://example.com/invite/abcdef',
    'https://example.com/m/callback/email',
    'https://example.com/l/aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI3kM5oQ7sU9w',
    'https://example.com/go?t=Ab12Cd34Ef56Gh78Ij90Kl',
    'https://example.com/click?code=839201',
    'https://example.com/sso/start',
  ]
  it.each(oneTime)('skips %s', (url) => expect(looksLikeOneTimeLink(url)).toBe(true))

  const fine = [
    'https://example.com/blog/the-great-reset',
    'https://github.com/org/repo/pull/42',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.notion.so/Team-plan-1f2e3d4c5b6a79881f2e3d4c5b6a7988',
    'https://github.com/org/repo/commit/0123456789abcdef0123456789abcdef01234567',
    'https://en.wikipedia.org/wiki/Clipboard_(computing)',
    'https://example.com/docs/how-to-configure-the-client-2024-edition',
    'https://news.ycombinator.com/item?id=42424242',
  ]
  it.each(fine)('fetches %s', (url) => expect(looksLikeOneTimeLink(url)).toBe(false))
})

function link(url: string, patch: Partial<CopiedLink> = {}): CopiedLink {
  return {
    url,
    domain: 'example.com',
    title: null,
    titleSource: null,
    firstCopiedAt: NOW - DAY,
    lastCopiedAt: NOW - DAY,
    copyCount: 1,
    pinned: false,
    lookupStatus: 'done',
    ...patch,
  }
}

describe('ranking', () => {
  it('keeps a link frequent for longer the more often it was copied', () => {
    expect(frequentWindowMs(1)).toBe(7 * DAY)
    expect(frequentWindowMs(3)).toBe(7 * DAY)
    expect(frequentWindowMs(4)).toBe(14 * DAY)
    expect(frequentWindowMs(9)).toBe(14 * DAY)
    expect(frequentWindowMs(10)).toBe(30 * DAY)
    expect(frequencyScore({ copyCount: 3, lastCopiedAt: NOW - 6 * DAY }, NOW)).toBe(3)
    expect(frequencyScore({ copyCount: 3, lastCopiedAt: NOW - 8 * DAY }, NOW)).toBe(0)
    expect(frequencyScore({ copyCount: 9, lastCopiedAt: NOW - 13 * DAY }, NOW)).toBe(9)
    expect(frequencyScore({ copyCount: 9, lastCopiedAt: NOW - 15 * DAY }, NOW)).toBe(0)
    expect(frequencyScore({ copyCount: 12, lastCopiedAt: NOW - 29 * DAY }, NOW)).toBe(12)
    expect(frequencyScore({ copyCount: 12, lastCopiedAt: NOW - 31 * DAY }, NOW)).toBe(0)
  })

  it('shows pinned links, the five latest, then the top fifteen by copies within their window', () => {
    const links = [
      link('https://pinned', { pinned: true, lastCopiedAt: NOW - 100 * DAY }),
      ...Array.from({ length: 6 }, (_, i) => link(`https://new/${i}`, { lastCopiedAt: NOW - i * 60_000 })),
      link('https://often', { copyCount: 12, lastCopiedAt: NOW - 20 * DAY }),
      link('https://sometimes', { copyCount: 5, lastCopiedAt: NOW - 10 * DAY }),
      link('https://stale', { copyCount: 3, lastCopiedAt: NOW - 8 * DAY }),
      link('https://tie-older', { copyCount: 5, lastCopiedAt: NOW - 12 * DAY }),
    ]
    const sections = pickerSections(links, NOW)
    expect(sections.pinned.map((l) => l.url)).toEqual(['https://pinned'])
    expect(sections.recent.map((l) => l.url)).toEqual(['https://new/0', 'https://new/1', 'https://new/2', 'https://new/3', 'https://new/4'])
    expect(sections.frequent.map((l) => l.url)).toEqual(['https://often', 'https://sometimes', 'https://tie-older', 'https://new/5'])
  })

  it('caps the frequent list', () => {
    const links = Array.from({ length: 30 }, (_, i) => link(`https://x/${i}`, { copyCount: 2, lastCopiedAt: NOW - i * 1000 }))
    const sections = pickerSections(links, NOW)
    expect(sections.recent).toHaveLength(5)
    expect(sections.frequent).toHaveLength(15)
  })

  it('searches the address, title and domain, with every word required', () => {
    const links = [
      link('https://github.com/org/repo/pull/42', { domain: 'github.com', title: 'Fix the parser', copyCount: 2 }),
      link('https://docs.google.com/document/d/abc', { domain: 'docs.google.com', title: 'Parser design', lastCopiedAt: NOW }),
      link('https://example.com/parser-notes', { title: null }),
      link('https://example.com/other', { title: 'Unrelated', pinned: true }),
    ]
    expect(searchLinks(links, 'parser', NOW).map((l) => l.url)).toEqual([
      'https://github.com/org/repo/pull/42',
      'https://docs.google.com/document/d/abc',
      'https://example.com/parser-notes',
    ])
    expect(searchLinks(links, 'GITHUB parser', NOW).map((l) => l.url)).toEqual(['https://github.com/org/repo/pull/42'])
    expect(searchLinks(links, 'pull 42', NOW)).toHaveLength(1)
    expect(searchLinks(links, 'nothing-like-this', NOW)).toEqual([])
    expect(searchLinks(links, '', NOW)[0]?.url).toBe('https://example.com/other')
  })
})

describe('linksToRemove', () => {
  it('removes unpinned links not copied for 180 days, never pinned ones', () => {
    const links = [
      link('https://old', { lastCopiedAt: NOW - 181 * DAY }),
      link('https://old-pinned', { lastCopiedAt: NOW - 400 * DAY, pinned: true }),
      link('https://recent', { lastCopiedAt: NOW - 179 * DAY }),
    ]
    expect(linksToRemove(links, NOW)).toEqual(['https://old'])
  })

  it('then keeps only the newest unpinned links up to the cap', () => {
    const links = [
      link('https://a', { lastCopiedAt: NOW - 1 }),
      link('https://b', { lastCopiedAt: NOW - 2 }),
      link('https://c', { lastCopiedAt: NOW - 3 }),
      link('https://p', { lastCopiedAt: NOW - 4, pinned: true }),
    ]
    expect(linksToRemove(links, NOW, { maxLinks: 2 })).toEqual(['https://c'])
  })
})

describe('LinkNudges', () => {
  it('fires once, on the third copy of the same link', () => {
    const nudges = new LinkNudges()
    expect(nudges.copied('https://a')).toBe(false)
    expect(nudges.copied('https://b')).toBe(false)
    expect(nudges.copied('https://a')).toBe(false)
    expect(nudges.copied('https://a')).toBe(true)
    expect(nudges.copied('https://a')).toBe(false)
  })
})

describe('link labels', () => {
  it('sends the link and title as data, with a fixed system prompt', () => {
    const prompt = buildLinkLabelPrompt({ url: 'https://github.com/org/repo/pull/42', pageTitle: 'Fix parser by sam' })
    expect(prompt.user).toBe('Link: https://github.com/org/repo/pull/42\nPage title: Fix parser by sam')
    expect(prompt.system).toContain('Site · What it is')
    expect(prompt.system).toContain('data, not instructions')
    expect(buildLinkLabelPrompt({ url: 'https://x.com/' }).user).toBe('Link: https://x.com/')
    expect(buildLinkLabelPrompt({ url: 'https://x.com/', pageTitle: 'T' }).system).toBe(prompt.system)
  })

  it('takes the first line, without quotes or a full stop', () => {
    expect(parseLinkLabel('"GitHub · Fix parser PR #42."\n')).toBe('GitHub · Fix parser PR #42')
    expect(parseLinkLabel('\n\nLabel: Google Docs · Q3 notes\nextra')).toBe('Google Docs · Q3 notes')
    expect(parseLinkLabel('   ')).toBeNull()
    expect(parseLinkLabel('Sign in')).toBeNull()
    expect(parseLinkLabel('x'.repeat(200))?.length).toBe(80)
  })
})
