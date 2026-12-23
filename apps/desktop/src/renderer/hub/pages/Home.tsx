import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { APP_NAME, STYLE_LABELS } from '@undertone/core/defaults'
import { TRANSCRIPTION_RETIREMENT_DATE, modelAllowedFor, providerInfo } from '@undertone/core/providers'
import type { DeepPartial, HistoryEntry, SecretStatus, Settings, Stats } from '@undertone/core/types'
import type { AppInfo, Permissions } from '@shared/types'
import { bridge } from '../../shared/bridge'
import type { HubTarget } from '../App'
import { Empty, Icon, IconButton, Keys, Page } from '../components'
import { LinkList } from '../LinkList'
import { FailedDictation, useRetrying } from './FailedDictation'

interface Props {
  settings: Settings
  info: AppInfo
  update(patch: DeepPartial<Settings>): void
  goTo(target: HubTarget): void
}

const PAGE_SIZE = 60

const MODE_LABEL = { dictation: '', command: 'command', polish: 'polish', lens: 'screen question' } as const

function dayLabel(time: number): string {
  const startOf = (value: number): number => new Date(value).setHours(0, 0, 0, 0)
  const days = Math.round((startOf(Date.now()) - startOf(time)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}

const clock = (time: number): string => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** The shutdown date of the old transcription models, e.g. "26 February 2027". */
export function retirementDay(): string {
  return new Date(`${TRANSCRIPTION_RETIREMENT_DATE}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
}

function greeting(): string {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

export function Home({ settings, info, update, goTo }: Props) {
  const [stats, setStats] = useState<Stats | null>(null)
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [view, setView] = useState<'dictations' | 'links'>('dictations')
  const [linkCount, setLinkCount] = useState<number | null>(null)
  const retrying = useRetrying()
  /** Text a retry produced while History is off, so its entry is gone; shown until dismissed. */
  const [recovered, setRecovered] = useState<string | null>(null)
  useEffect(() => {
    const count = (): void => void bridge.invoke('links:status').then((status) => setLinkCount(status.count))
    count()
    return bridge.on('links:changed', count)
  }, [])

  const load = useCallback(() => {
    void bridge.invoke('history:stats').then(setStats)
    void bridge.invoke('history:list', { search, limit: PAGE_SIZE }).then(setEntries)
  }, [search])

  useEffect(() => {
    const timer = setTimeout(load, search ? 150 : 0)
    return () => clearTimeout(timer)
  }, [load, search])
  useEffect(() => bridge.on('history:changed', load), [load])

  const groups = useMemo(() => {
    const byDay: { label: string; items: HistoryEntry[] }[] = []
    for (const entry of entries) {
      const label = dayLabel(entry.createdAt)
      const last = byDay.at(-1)
      if (last?.label === label) last.items.push(entry)
      else byDay.push({ label, items: [entry] })
    }
    return byDay
  }, [entries])

  const copy = (entry: HistoryEntry): void => {
    void bridge.invoke('clipboard:write', entry.text)
    setCopied(entry.id)
    setTimeout(() => setCopied((current) => (current === entry.id ? null : current)), 1200)
  }

  const { pushToTalk, commandMode } = settings.shortcuts
  const lead = (
    <>
      <span className="nowrap">
        Hold <Keys shortcut={pushToTalk} platform={info.platform} />
      </span>{' '}
      and speak. Release to have it typed into whatever app you are in.
      {settings.doubleTapHandsFree && ' Double-tap to keep recording hands-free.'}
      {commandMode.length > 0 && (
        <>
          {' '}
          <span className="nowrap">
            Hold <Keys shortcut={commandMode} platform={info.platform} />
          </span>{' '}
          to tell it what to do with selected text.
        </>
      )}
    </>
  )

  return (
    <Page title={greeting()} lead={lead}>
      {settings.transcription.migratedFrom && (
        <div className="notice notice-row">
          <span>
            Speech-to-text now uses <strong>{settings.transcription.model}</strong>. OpenAI shuts down{' '}
            {settings.transcription.migratedFrom} on {retirementDay()}, so {APP_NAME} moved you to its replacement.
          </span>
          <button type="button" className="button is-quiet" onClick={() => update({ transcription: { migratedFrom: null } })}>
            Got it
          </button>
        </div>
      )}

      {!settings.onboardingCompleted && (
        <Setup info={info} settings={settings} goTo={goTo} onDone={() => update({ onboardingCompleted: true })} />
      )}

      <div className="stats">
        <Stat value={stats?.totalWords.toLocaleString() ?? '–'} label="words dictated" />
        <Stat value={stats ? String(stats.averageWpm || '–') : '–'} label="words per minute" />
        <Stat value={stats?.wordsToday.toLocaleString() ?? '–'} label="words today" />
        <Stat value={stats ? String(stats.streakDays) : '–'} label="day streak" />
      </div>

      <section className="section">
        <div className="section-bar">
          <div className="section-bar-left">
            <h2>History</h2>
            <div className="segmented" role="tablist" aria-label="What to list">
              <button type="button" role="tab" aria-selected={view === 'dictations'} className={view === 'dictations' ? 'is-active' : ''} onClick={() => setView('dictations')}>
                Dictations
              </button>
              <button type="button" role="tab" aria-selected={view === 'links'} className={view === 'links' ? 'is-active' : ''} onClick={() => setView('links')}>
                Links{linkCount ? ` (${linkCount})` : ''}
              </button>
            </div>
          </div>
          <label className="search">
            <Icon name="search" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={view === 'links' ? 'Search links' : 'Search'}
              spellCheck={false}
            />
          </label>
        </div>

        {view === 'links' && <LinkList search={search} settings={settings} platform={info.platform} />}

        {view === 'dictations' && !settings.history.enabled && (
          <div className="notice">
            History is switched off, so new dictations are not being saved. Ones that could not be transcribed are kept
            here until they are retried.
          </div>
        )}

        {view === 'dictations' && recovered !== null && (
          <div className="notice notice-row">
            <span>
              Transcribed. History is off, so it is not kept
              {settings.shortcuts.pasteLast.length > 0 && (
                <>
                  ; <Keys shortcut={settings.shortcuts.pasteLast} platform={info.platform} /> pastes it
                </>
              )}
              .<span className="recovered-text">{recovered}</span>
            </span>
            <button type="button" className="button" onClick={() => void bridge.invoke('clipboard:write', recovered)}>
              Copy
            </button>
            <button type="button" className="button is-quiet" onClick={() => setRecovered(null)}>
              Dismiss
            </button>
          </div>
        )}

        {view === 'links' ? null : groups.length === 0 ? (
          <Empty title={search ? 'Nothing matches that search' : 'Nothing dictated yet'}>
            {!search && 'Your dictations will be listed here so you can copy them again.'}
          </Empty>
        ) : (
          groups.map((group) => (
            <div key={group.label} className="history-group">
              <div className="history-day">{group.label}</div>
              <div className="card">
                {group.items.map((entry) => (
                  <article key={entry.id} className="history-item">
                    <div className="history-meta">
                      <span>{clock(entry.createdAt)}</span>
                      {entry.app && <span>{entry.app}</span>}
                      {entry.mode !== 'dictation' && <span className="badge">{MODE_LABEL[entry.mode]}</span>}
                      {entry.status === 'copied' && <span className="badge">copied, not pasted</span>}
                      {entry.status === 'error' && <span className="badge">not pasted</span>}
                      {entry.status === 'failed' && <span className="badge is-bad">Not transcribed</span>}
                      {entry.status === 'retried' && (
                        <span className="badge" title="Transcribed again from the kept recording">
                          transcribed later, not pasted
                        </span>
                      )}
                      {entry.detectedStyle && (
                        <span className="badge" title="Tone matched to the conversation">
                          {STYLE_LABELS[entry.detectedStyle].label.toLowerCase()}, from the chat
                        </span>
                      )}
                    </div>
                    {entry.status === 'failed' ? (
                      <FailedDictation
                        entry={entry}
                        retrying={retrying.has(entry.id)}
                        onRecovered={(text) => {
                          if (!settings.history.enabled) setRecovered(text)
                        }}
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          className="history-text"
                          onClick={() => setExpanded(expanded === entry.id ? null : entry.id)}
                        >
                          {entry.text}
                        </button>
                        {entry.warning && <div className="history-warning">{entry.warning}</div>}
                        {expanded === entry.id && (
                          <div className="history-raw">
                            <span className="history-raw-label">Heard</span>
                            {entry.rawText}
                          </div>
                        )}
                      </>
                    )}
                    <div className="history-actions">
                      {entry.status !== 'failed' && (
                        <IconButton icon={copied === entry.id ? 'check' : 'copy'} label="Copy" onClick={() => copy(entry)} />
                      )}
                      <IconButton icon="trash" label="Delete" danger onClick={() => void bridge.invoke('history:delete', entry.id)} />
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))
        )}
      </section>
    </Page>
  )
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  )
}

/** First-run checklist: the permissions and keys without which nothing works. */
function Setup({ info, settings, goTo, onDone }: { info: AppInfo; settings: Settings; goTo(target: HubTarget): void; onDone(): void }) {
  const [permissions, setPermissions] = useState<Permissions | null>(null)
  const [secrets, setSecrets] = useState<SecretStatus | null>(null)

  useEffect(() => {
    const refresh = (): void => {
      void bridge.invoke('permissions:get').then(setPermissions)
      void bridge.invoke('secrets:status').then(setSecrets)
    }
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [])

  if (!permissions || !secrets) return null

  const micReady = permissions.microphone === 'granted' || permissions.microphone === 'not-needed'
  const accessReady = permissions.accessibility === 'granted' || permissions.accessibility === 'not-needed'
  const speechReady = secrets.transcription !== 'none' || !providerInfo(settings.transcription.provider).needsKey
  // With both switches off nothing needs the model unasked, so no key is missing.
  const cleanupReady = !modelAllowedFor(settings.cleanup, 'links') || secrets.cleanup !== 'none'
  const ready = micReady && accessReady && speechReady

  const askMicrophone = (): void => {
    if (permissions.microphone === 'denied') void bridge.invoke('permissions:openSettings', 'microphone')
    else void bridge.invoke('permissions:requestMicrophone').then(setPermissions)
  }

  return (
    <section className="setup card">
      <h2>Finish setting up</h2>
      <Step done={micReady} title="Allow the microphone" detail={`${APP_NAME} listens only while you hold the shortcut.`}>
        <button type="button" className="button" onClick={askMicrophone}>
          Allow
        </button>
      </Step>
      {permissions.accessibility !== 'not-needed' && (
        <Step
          done={accessReady}
          title="Allow Accessibility"
          detail="Needed to notice your shortcut in any app and to type the result for you."
        >
          <button type="button" className="button" onClick={() => void bridge.invoke('permissions:requestAccessibility').then(setPermissions)}>
            Open System Settings
          </button>
        </Step>
      )}
      <Step done={speechReady} title="Add a speech-to-text key" detail="An OpenAI or Groq API key, or point it at your own Whisper server.">
        <button type="button" className="button" onClick={() => goTo('settings/models')}>
          Open settings
        </button>
      </Step>
      <Step
        done={cleanupReady}
        optional
        title="Add a cleanup model"
        detail="Removes filler words, fixes punctuation, writes meeting notes and powers command mode. Without it you get the raw transcript."
      >
        <button type="button" className="button" onClick={() => goTo('settings/models')}>
          Open settings
        </button>
      </Step>
      <div className="setup-footer">
        {ready && !info.inputAvailable && (
          <span className="muted">Waiting for the keyboard shortcut to become available…</span>
        )}
        <button type="button" className={ready ? 'button is-primary' : 'button is-quiet'} onClick={onDone}>
          {ready ? 'Done' : 'Hide this for now'}
        </button>
      </div>
    </section>
  )
}

function Step({ done, optional, title, detail, children }: { done: boolean; optional?: boolean; title: string; detail: string; children: ReactNode }) {
  return (
    <div className={done ? 'step is-done' : 'step'}>
      <span className="step-mark">{done && <Icon name="check" />}</span>
      <div className="step-text">
        <div className="row-title">
          {title}
          {optional && <span className="badge">optional</span>}
        </div>
        <div className="row-detail">{detail}</div>
      </div>
      {!done && children}
    </div>
  )
}
