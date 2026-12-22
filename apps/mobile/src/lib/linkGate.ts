// Deep links that act at once: `undertone://dictate` starts recording
// and `undertone://write?auto=1` sends text (Android's "Polish clipboard": the clipboard) to the
// cleanup model. Any app or web page can open those links, so they act straight away only when
// one of Undertone's own surfaces opened them: Android's tiles, widget and app shortcuts (through
// TrustedLaunchActivity) and iOS's App Intents (Shortcuts, Siri, the Action button, Control
// Center, the widgets' buttons) add a one-time launch token (`launch=…`) that the native side
// checks once. Anything else asks first. Pure, for tests.

export type LinkKind = 'dictate' | 'polish'

/** `run`: act now. `confirm`: ask first. `none`: the link asks for nothing to happen. */
export type LinkDecision = 'run' | 'confirm' | 'none'

export interface LinkParams {
  /** The one-time launch token. */
  launch?: string | string[]
  /** `1`: polish as soon as the text is there (`undertone://write`). */
  auto?: string | string[]
}

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/**
 * What to do with a link of [kind]. [consume] checks the launch token with the native side and
 * uses it up, so it is called at most once, and only when the link asks for something to happen.
 */
export function decideLink(kind: LinkKind, params: LinkParams, consume: (token: string) => boolean): LinkDecision {
  if (kind === 'polish' && first(params.auto) !== '1') return 'none'
  const token = first(params.launch)
  if (!token) return 'confirm'
  let trusted = false
  try {
    trusted = consume(token)
  } catch {
    trusted = false
  }
  return trusted ? 'run' : 'confirm'
}

/** What the confirmation says. */
export const LINK_PROMPTS: Record<LinkKind, { title: string; message: string; action: string }> = {
  dictate: {
    title: 'Start dictating?',
    message: 'A link opened Undertone to start recording.',
    action: 'Start',
  },
  polish: {
    title: 'Polish this text?',
    message: 'A link opened Undertone to send this text to your cleanup model.',
    action: 'Polish',
  },
}
