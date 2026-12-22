import { useCallback, useEffect, useState } from 'react'
import type { DeepPartial, DictationState, MeetingState, Settings } from '@undertone/core/types'
import type { AppInfo, UpdateState } from '@shared/types'
import { bridge } from './bridge'

/** Settings, kept in sync with the main process. `null` until the first load. */
export function useSettings(): [Settings | null, (patch: DeepPartial<Settings>) => void] {
  const [settings, setSettings] = useState<Settings | null>(null)
  useEffect(() => {
    void bridge.invoke('settings:get').then(setSettings)
    return bridge.on('settings:changed', setSettings)
  }, [])
  const update = useCallback((patch: DeepPartial<Settings>) => {
    void bridge.invoke('settings:update', patch).then(setSettings)
  }, [])
  return [settings, update]
}

const IDLE: DictationState = { phase: 'idle', mode: 'dictation', locked: false, startedAt: null, message: null }

export function useDictationState(): DictationState {
  const [state, setState] = useState<DictationState>(IDLE)
  useEffect(() => {
    void bridge.invoke('dictation:state').then(setState)
    return bridge.on('dictation:stateChanged', setState)
  }, [])
  return state
}

/** App facts that can change while running (the key hook starts once permission is granted), so it re-polls. */
export function useAppInfo(pollMs = 3000): AppInfo | null {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    const load = (): void => void bridge.invoke('app:info').then(setInfo)
    load()
    const timer = setInterval(load, pollMs)
    return () => clearInterval(timer)
  }, [pollMs])
  return info
}

const NO_MEETING: MeetingState = { status: 'idle', meetingId: null, startedAt: null, systemAudio: false, message: null }

export function useMeetingState(): MeetingState {
  const [state, setState] = useState<MeetingState>(NO_MEETING)
  useEffect(() => {
    void bridge.invoke('meetings:state').then(setState)
    return bridge.on('meetings:stateChanged', setState)
  }, [])
  return state
}

/** Re-renders once a second while `since` is set, and returns the time elapsed as `m:ss` or `h:mm:ss`. */
export function useElapsed(since: number | null): string {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (since === null) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  if (since === null) return ''
  const total = Math.max(0, Math.floor((now - since) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

/** Where the app's self-update stands, kept in sync with the main process. `null` until loaded. */
export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    void bridge.invoke('updates:state').then(setState)
    return bridge.on('updates:stateChanged', setState)
  }, [])
  return state
}
