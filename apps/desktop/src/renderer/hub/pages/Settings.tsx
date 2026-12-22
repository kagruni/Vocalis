import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { APP_NAME } from '@undertone/core/defaults'
import type { DeepPartial, Settings } from '@undertone/core/types'
import type { AppInfo, UpdateState } from '@shared/types'
import { Page } from '../components'
import { DictationTab } from './settings/DictationTab'
import { GeneralTab } from './settings/GeneralTab'
import { IntegrationsTab } from './settings/IntegrationsTab'
import { LinksTab } from './settings/LinksTab'
import { MeetingsTab } from './settings/MeetingsTab'
import { ModelsTab } from './settings/ModelsTab'
import { ShortcutsTab } from './settings/ShortcutsTab'
import '../settings.css'

export const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'dictation', label: 'Dictation' },
  { id: 'models', label: 'Models & keys' },
  { id: 'meetings', label: 'Meetings' },
  { id: 'links', label: 'Links' },
  { id: 'integrations', label: 'Integrations' },
] as const

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id']

export const isSettingsTab = (value: unknown): value is SettingsTab => SETTINGS_TABS.some((tab) => tab.id === value)

const STORAGE_KEY = 'vocalis.settings.tab'

function storedTab(): SettingsTab {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return isSettingsTab(value) ? value : 'general'
  } catch {
    return 'general'
  }
}

interface Props {
  settings: Settings
  info: AppInfo
  update(patch: DeepPartial<Settings>): void
  /** Opens this tab instead of the one used last, e.g. from a deep link. */
  tab?: SettingsTab
  updateState: UpdateState | null
}

export function SettingsPage({ settings, info, update, tab, updateState }: Props) {
  const [active, setActive] = useState<SettingsTab>(() => tab ?? storedTab())
  const buttons = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({})

  useEffect(() => {
    if (tab) setActive(tab)
  }, [tab])
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, active)
    } catch {
      // Storage can be unavailable; the tab is then simply not remembered.
    }
  }, [active])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = SETTINGS_TABS.findIndex((item) => item.id === active)
    const last = SETTINGS_TABS.length - 1
    const next =
      event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null
    const id = next === null ? undefined : SETTINGS_TABS[next]?.id
    if (!id) return
    event.preventDefault()
    setActive(id)
    buttons.current[id]?.focus()
  }

  const props = { settings, info, update }
  return (
    <Page title="Settings">
      <div className="tabs settings-tabs" role="tablist" aria-label="Settings" onKeyDown={onKeyDown}>
        {SETTINGS_TABS.map((item) => (
          <button
            key={item.id}
            ref={(element) => {
              buttons.current[item.id] = element
            }}
            id={`settings-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={item.id === active}
            aria-controls="settings-panel"
            tabIndex={item.id === active ? 0 : -1}
            className={item.id === active ? 'tab is-active' : 'tab'}
            onClick={() => setActive(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div id="settings-panel" className="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${active}`}>
        {active === 'general' && <GeneralTab {...props} updateState={updateState} />}
        {active === 'shortcuts' && <ShortcutsTab {...props} />}
        {active === 'dictation' && <DictationTab {...props} />}
        {active === 'models' && <ModelsTab {...props} />}
        {active === 'meetings' && <MeetingsTab {...props} />}
        {active === 'links' && <LinksTab {...props} />}
        {active === 'integrations' && <IntegrationsTab />}
      </div>

      <p className="footnote">
        {APP_NAME} {info.version}
      </p>
    </Page>
  )
}
