import { useCallback, useEffect, useState } from 'react'
import { APP_NAME } from '@undertone/core/defaults'
import { bridge } from '../shared/bridge'
import { useAppInfo, useDictationState, useMeetingState, useSettings, useUpdateState } from '../shared/hooks'
import { BrandMark, Icon, type IconName } from './components'
import { Dictionary } from './pages/Dictionary'
import { Home } from './pages/Home'
import { Meetings } from './pages/Meetings'
import { Notes } from './pages/Notes'
import { isSettingsTab, SettingsPage, type SettingsTab } from './pages/Settings'
import { Snippets } from './pages/Snippets'
import { Style } from './pages/Style'
import { Todos } from './pages/Todos'
import { AutoWhatsNew } from './whatsNew/WhatsNew'
import { RequiredUpdateBanner, UpdateButton } from './UpdateNotice'

type PageId = 'home' | 'meetings' | 'todos' | 'dictionary' | 'snippets' | 'style' | 'notes' | 'settings'
/** A page, or one tab of Settings such as 'settings/models'. Also what 'hub:navigate' carries. */
type HubTarget = PageId | `settings/${SettingsTab}`

const NAV: { id: PageId; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'meetings', label: 'Meetings', icon: 'users' },
  { id: 'todos', label: 'To-dos', icon: 'checklist' },
  { id: 'dictionary', label: 'Dictionary', icon: 'book' },
  { id: 'snippets', label: 'Snippets', icon: 'bolt' },
  { id: 'style', label: 'Style', icon: 'pen' },
  { id: 'notes', label: 'Notes', icon: 'note' },
  { id: 'settings', label: 'Settings', icon: 'gear' },
]

const STATUS_TEXT = {
  idle: 'Ready',
  initializing: 'Starting…',
  listening: 'Listening',
  processing: 'Working…',
  error: 'Something went wrong',
} as const

export function App() {
  const [page, setPage] = useState<PageId>('home')
  // Set by a link to a specific Settings tab; the id remounts the page so the same tab can be asked for twice.
  const [settingsLink, setSettingsLink] = useState<{ tab: SettingsTab; id: number } | null>(null)
  const [settings, updateSettings] = useSettings()
  const info = useAppInfo()
  const dictation = useDictationState()
  const meeting = useMeetingState()
  const update = useUpdateState()

  /** Goes to a page from the sidebar: Settings then opens on the tab used last. */
  const show = (id: PageId): void => {
    setSettingsLink(null)
    setPage(id)
  }
  const goTo = useCallback((target: string): void => {
    const [id, tab] = target.split('/')
    if (!NAV.some((item) => item.id === id)) return
    setSettingsLink((previous) => (id === 'settings' && isSettingsTab(tab) ? { tab, id: (previous?.id ?? 0) + 1 } : null))
    setPage(id as PageId)
  }, [])

  useEffect(() => bridge.on('hub:navigate', goTo), [goTo])

  if (!settings || !info) return <div className="shell" />

  return (
    <div className={info.platform === 'darwin' ? 'shell is-mac' : 'shell'}>
      <aside className="sidebar">
        <div className="brand">
          <BrandMark />
          {APP_NAME}
        </div>
        <nav>
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={item.id === page ? 'nav-item is-active' : 'nav-item'}
              onClick={() => show(item.id)}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          ))}
        </nav>
        {meeting.status !== 'idle' && (
          <button type="button" className="status status-meeting" onClick={() => show('meetings')}>
            <span className="status-dot" />
            {meeting.status === 'recording' ? 'Recording a meeting' : meeting.status === 'starting' ? 'Starting…' : 'Writing notes…'}
          </button>
        )}
        <div className={`status status-${dictation.phase}`}>
          <span className="status-dot" />
          {STATUS_TEXT[dictation.phase]}
        </div>
        <UpdateButton state={update} />
      </aside>
      <main className="content">
        <RequiredUpdateBanner state={update} />
        {page === 'home' && <Home settings={settings} info={info} update={updateSettings} goTo={goTo} />}
        {page === 'meetings' && <Meetings state={meeting} />}
        {page === 'todos' && <Todos />}
        {page === 'dictionary' && <Dictionary />}
        {page === 'snippets' && <Snippets />}
        {page === 'style' && <Style settings={settings} update={updateSettings} />}
        {page === 'notes' && <Notes dictation={dictation} />}
        {page === 'settings' && (
          <SettingsPage
            key={settingsLink?.id}
            tab={settingsLink?.tab}
            settings={settings}
            info={info}
            update={updateSettings}
            updateState={update}
          />
        )}
      </main>
      <AutoWhatsNew
        version={info.version}
        onboarded={settings.onboardingCompleted}
        busy={!update || update.required || dictation.phase !== 'idle' || meeting.status !== 'idle'}
      />
    </div>
  )
}

export type { HubTarget, PageId }
