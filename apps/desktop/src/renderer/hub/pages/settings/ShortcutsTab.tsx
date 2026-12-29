import type { ShortcutAction } from '@undertone/core/types'
import type { LinksStatus, ShortcutsStatus } from '@shared/types'
import { chordToAccelerator } from '@shared/keys'
import { Row, Section, Toggle } from '../../components'
import { ShortcutRecorder } from '../../ShortcutRecorder'
import { useLinksStatus, useShortcutsStatus, type TabProps } from './fields'

const SHORTCUTS: { action: ShortcutAction; title: string; detail: string; hold?: boolean }[] = [
  { action: 'pushToTalk', title: 'Dictate', detail: 'Hold while you speak; release to finish.', hold: true },
  { action: 'commandMode', title: 'Command mode', detail: 'Hold and say what to do with the selected text.', hold: true },
  { action: 'handsFree', title: 'Hands-free', detail: 'Press once to start and again to finish.' },
  { action: 'polish', title: 'Polish', detail: 'Rewrites the selected text, or the whole field, with your first polish prompt.' },
  { action: 'lens', title: 'Ask about the screen', detail: 'Hold and ask a question about what you are looking at.', hold: true },
  { action: 'meetingRecorder', title: 'Meeting notes', detail: 'Press and release to start taking notes for a meeting; do it again to stop.' },
  { action: 'pasteLast', title: 'Paste last transcript', detail: 'Types your most recent dictation again.' },
  {
    action: 'fetchLinks',
    title: 'Copied links',
    detail: 'Opens the links you copied. A system shortcut, so its key is not typed into the app you are in.',
  },
  { action: 'cancel', title: 'Cancel', detail: 'Discards the recording in progress.' },
]

export function ShortcutsTab({ settings, info, update }: TabProps) {
  const linksStatus = useLinksStatus()
  const shortcutsStatus = useShortcutsStatus()
  return (
    <Section title="Shortcuts">
      {SHORTCUTS.map(({ action, title, detail, hold }) => (
        <Row
          key={action}
          title={title}
          detail={
            action === 'fetchLinks'
              ? <LinkShortcutDetail detail={detail} status={linksStatus} enabled={settings.links.enabled} />
              : action === 'handsFree'
                ? <HandsFreeShortcutDetail detail={detail} status={shortcutsStatus?.handsFree ?? null} />
                : detail
          }
        >
          <ShortcutRecorder
            value={settings.shortcuts[action]}
            onChange={(next) => update({ shortcuts: { [action]: next } })}
            platform={info.platform}
            inputAvailable={info.inputAvailable || info.nativeHelper}
            warnIfPrintable={hold}
            validate={
              action === 'fetchLinks'
                ? (next) => (chordToAccelerator(next, info.platform) ? null : 'use modifiers plus one key, e.g. Alt+K')
                : undefined
            }
          />
        </Row>
      ))}
      <Row title="Double-tap for hands-free" detail="Tap the dictate shortcut twice to keep recording without holding it.">
        <Toggle
          label="Double-tap for hands-free"
          checked={settings.doubleTapHandsFree}
          onChange={(doubleTapHandsFree) => update({ doubleTapHandsFree })}
        />
      </Row>
      {info.platform === 'darwin' && (
        <p className="card-note">
          {info.nativeHelper
            ? 'The native helper is running, so the Fn key can be used in shortcuts.'
            : 'To use the Fn key, build the native helper with “npm run build:helper” and restart.'}
        </p>
      )}
    </Section>
  )
}

function HandsFreeShortcutDetail({ detail, status }: { detail: string; status: ShortcutsStatus['handsFree'] | null }) {
  return (
    <>
      {detail}
      {status?.state === 'unavailable' && (
        <span className="row-warning"> The system did not accept this shortcut; another app may be using it. Pick another.</span>
      )}
      {status?.state === 'invalid' && <span className="row-warning"> This chord cannot be a system shortcut. Pick a function key or modifiers plus one key.</span>}
    </>
  )
}

function LinkShortcutDetail({ detail, status, enabled }: { detail: string; status: LinksStatus | null; enabled: boolean }) {
  const state = status?.shortcut.state
  return (
    <>
      {detail}
      {!enabled && <span className="row-warning"> Off while copied links are switched off.</span>}
      {state === 'unavailable' && (
        <span className="row-warning"> The system did not accept this shortcut; another app may be using it. Pick another.</span>
      )}
      {state === 'invalid' && <span className="row-warning"> This chord cannot be a system shortcut. Pick modifiers plus one key.</span>}
    </>
  )
}
