import type { AppCategory } from './types'

/** Lower-case fragments matched against the frontmost app's bundle id and name. */
const RULES: [AppCategory, string[]][] = [
  ['email', ['com.apple.mail', 'outlook', 'superhuman', 'mimestream', 'airmail', 'readdle.smartemail', 'thunderbird', 'gmail', 'fastmail', 'protonmail', 'proton mail', 'hey.com']],
  ['work', ['slack', 'teams', 'mattermost', 'zulip', 'webex', 'google chat', 'lark', 'rocket.chat']],
  ['personal', ['mobilesms', 'messages', 'whatsapp', 'telegram', 'signal', 'discord', 'messenger', 'wechat', 'viber', 'imessage', 'line']],
]

/**
 * Android package names whose category the fragments above would miss or get wrong (Gmail's
 * package is `com.google.android.gm`, Google Messages' is `…apps.messaging`). Matched exactly,
 * before the fragments, so the bubble and keyboard pick the right style from the package alone.
 */
export const ANDROID_PACKAGE_CATEGORIES: Readonly<Record<string, AppCategory>> = {
  // Email
  'com.google.android.gm': 'email',
  'com.microsoft.office.outlook': 'email',
  'com.yahoo.mobile.client.android.mail': 'email',
  'com.samsung.android.email.provider': 'email',
  'ch.protonmail.android': 'email',
  'me.proton.android.mail': 'email',
  'com.readdle.spark': 'email',
  'me.bluemail.mail': 'email',
  'com.fsck.k9': 'email',
  'net.thunderbird.android': 'email',
  'com.fastmail.app': 'email',
  'com.superhuman.mail': 'email',
  'com.hey.app.android': 'email',
  // Work
  'com.slack': 'work',
  'com.Slack': 'work',
  'com.microsoft.teams': 'work',
  'com.google.android.apps.dynamite': 'work',
  'com.mattermost.rn': 'work',
  'com.zulipmobile': 'work',
  'com.cisco.webex.meetings': 'work',
  'com.larksuite.suite': 'work',
  'chat.rocket.android': 'work',
  'com.linkedin.android': 'work',
  // Personal
  'com.whatsapp': 'personal',
  'com.whatsapp.w4b': 'personal',
  'org.telegram.messenger': 'personal',
  'org.thoughtcrime.securesms': 'personal',
  'com.google.android.apps.messaging': 'personal',
  'com.samsung.android.messaging': 'personal',
  'com.facebook.orca': 'personal',
  'com.discord': 'personal',
  'com.tencent.mm': 'personal',
  'com.viber.voip': 'personal',
  'jp.naver.line.android': 'personal',
  'com.instagram.android': 'personal',
  'com.snapchat.android': 'personal',
  'com.kakao.talk': 'personal',
  'org.thunderdog.challegram': 'personal',
}

export function categorizeApp(app: string | null, bundleId: string | null): AppCategory {
  const exact = bundleId ? ANDROID_PACKAGE_CATEGORIES[bundleId] : undefined
  if (exact) return exact
  const haystacks = [app, bundleId].filter((value): value is string => !!value).map((value) => value.toLowerCase())
  if (haystacks.length === 0) return 'other'
  for (const [category, fragments] of RULES) {
    if (fragments.some((fragment) => haystacks.some((haystack) => matches(haystack, fragment)))) return category
  }
  return 'other'
}

/** Short fragments must match a whole word so that e.g. "line" does not match "Linear". */
function matches(haystack: string, fragment: string): boolean {
  if (fragment.length > 4) return haystack.includes(fragment)
  return haystack.split(/[^a-z0-9]+/).includes(fragment)
}
