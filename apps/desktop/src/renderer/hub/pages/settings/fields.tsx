import { useEffect, useState } from 'react'
import type { DeepPartial, Settings } from '@undertone/core/types'
import type { AppInfo, LinksStatus, ShortcutsStatus } from '@shared/types'
import { bridge } from '../../../shared/bridge'

/** What every settings tab receives from the page. */
export interface TabProps {
  settings: Settings
  info: AppInfo
  update(patch: DeepPartial<Settings>): void
}

export function useAudioInputs(): MediaDeviceInfo[] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const refresh = (): void => {
      void navigator.mediaDevices
        .enumerateDevices()
        .then((all) => setDevices(all.filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default')))
    }
    refresh()
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh)
  }, [])
  return devices
}

/** How many copied links are kept and whether their system shortcut was accepted. */
export function useLinksStatus(): LinksStatus | null {
  const [linksStatus, setLinksStatus] = useState<LinksStatus | null>(null)
  useEffect(() => {
    const refresh = (): void => void bridge.invoke('links:status').then(setLinksStatus)
    refresh()
    const offLinks = bridge.on('links:changed', refresh)
    const offSettings = bridge.on('settings:changed', refresh)
    return () => {
      offLinks()
      offSettings()
    }
  }, [])
  return linksStatus
}

/** Whether the hands-free shortcut was accepted by the operating system. */
export function useShortcutsStatus(): ShortcutsStatus | null {
  const [status, setStatus] = useState<ShortcutsStatus | null>(null)
  useEffect(() => {
    const refresh = (): void => void bridge.invoke('shortcuts:status').then(setStatus)
    refresh()
    const offSettings = bridge.on('settings:changed', refresh)
    return () => offSettings()
  }, [])
  return status
}

/** A text box that saves when you leave it or press Enter, rather than on every keystroke. */
export function TextSetting({ value, onCommit, placeholder }: { value: string; onCommit(next: string): void; placeholder?: string }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (): void => {
    const next = draft.trim()
    if (next !== value) onCommit(next)
  }
  return (
    <input
      className="text-setting"
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      }}
    />
  )
}
