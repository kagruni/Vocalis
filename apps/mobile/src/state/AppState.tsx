import { randomUUID } from 'expo-crypto'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState as SystemAppState, Platform } from 'react-native'
import type { PreferenceScope, SecretId } from '@undertone/core/types'
import { fileArchive, pruneArchive } from '../lib/archive'
import { onExternalHistoryChange, setRuleSaver } from '../lib/android/events'
import { syncBubblePreferences } from '../lib/android/bubble'
import { appFetch } from '../lib/fetch'
import { openRepository } from '../lib/db/open'
import type { Repository } from '../lib/db/repository'
import { DictationController, type DictationState, type Feedback } from '../lib/dictation'
import { useKeyboardBridge } from '../lib/keyboard/useKeyboardBridge'
import { createProviders, type Keys, type Providers } from '../lib/providers'
import { nativeRecorder } from '../lib/recorder'
import { loadKeys, saveKey } from '../lib/secrets'
import { applySettingsPatch, type MobileSettings, type SettingsPatch } from '../lib/settings'
import { loadSettings, saveSettings } from '../lib/settingsStore'
import { activityPlan } from '../lib/activityPlan'
import { surfaces } from '../lib/surfaces'
import { addSpokenRule } from '../lib/writing'

interface AppState {
  settings: MobileSettings
  /** Saves a standing rule spoken in command mode. */
  saveRule(rule: { text: string; scope: PreferenceScope }): void
  updateSettings(patch: SettingsPatch): void
  keys: Keys
  setKey(id: SecretId, value: string | null): Promise<void>
  repository: Repository
  providers: Providers
  dictation: DictationController
  /** Increases whenever stored data changes, so lists know to reload. */
  dataVersion: number
  dataChanged(): void
}

const Context = createContext<AppState | null>(null)

export function useApp(): AppState {
  const value = useContext(Context)
  if (!value) throw new Error('useApp must be used inside <AppStateProvider>')
  return value
}

export function useDictation(): DictationState {
  const { dictation } = useApp()
  return useSyncExternalStore(
    (listener) => dictation.subscribe(listener),
    () => dictation.getState(),
  )
}

/**
 * Only the dictation's phase. The full state changes with every audio level (about ten times a
 * second while listening); a screen that only needs to know whether a dictation is under way
 * should not re-render that often.
 */
export function useDictationPhase(): DictationState['phase'] {
  const { dictation } = useApp()
  return useSyncExternalStore(
    (listener) => dictation.subscribe(listener),
    () => dictation.getState().phase,
  )
}

/** Reloads whenever stored data changes. */
export function useData<T>(load: (repository: Repository) => Promise<T>, deps: unknown[] = []): { data: T | null; reload(): void } {
  const { repository, dataVersion } = useApp()
  const [data, setData] = useState<T | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    load(repository).then(
      (value) => live && setData(value),
      () => live && setData(null),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repository, dataVersion, tick, ...deps])
  return { data, reload: useCallback(() => setTick((value) => value + 1), []) }
}

function haptic(kind: Feedback): void {
  if (Platform.OS === 'web') return
  const run =
    kind === 'success'
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : kind === 'error'
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
        : Haptics.impactAsync(kind === 'start' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light)
  run.catch(() => {})
}

interface Loaded {
  settings: MobileSettings
  keys: Keys
  repository: Repository
}

/** Loads settings, keys and the database, then provides them to every screen. */
export function AppStateProvider({ children, fallback, onError }: { children: ReactNode; fallback: ReactNode; onError(error: unknown): ReactNode }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<unknown>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      const settings = loadSettings()
      const [keys, repository] = await Promise.all([loadKeys(), openRepository()])
      await repository.pruneHistory(settings.history.retentionDays)
      pruneArchive(new Set(await repository.failedHistoryIds()))
      if (live) setLoaded({ settings, keys, repository })
    })().catch((error: unknown) => live && setFailure(error))
    return () => {
      live = false
    }
  }, [])

  if (failure) return <>{onError(failure)}</>
  if (!loaded) return <>{fallback}</>
  return <LoadedProvider initial={loaded}>{children}</LoadedProvider>
}

function LoadedProvider({ initial, children }: { initial: Loaded; children: ReactNode }) {
  const [settings, setSettings] = useState(initial.settings)
  const [keys, setKeys] = useState(initial.keys)
  const [dataVersion, setDataVersion] = useState(0)
  const { repository } = initial

  // The controller outlives renders; it reads the latest settings and providers through refs.
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const providers = useMemo(() => createProviders(settings, keys, appFetch), [settings, keys])
  const providersRef = useRef(providers)
  providersRef.current = providers

  const dataChanged = useCallback(() => setDataVersion((value) => value + 1), [])

  /** A standing rule spoken in command mode (the app, the keyboards or the bubble) becomes a preference. */
  const saveRule = useCallback((rule: { text: string; scope: PreferenceScope }) => {
    const next = applySettingsPatch(settingsRef.current, {
      preferences: addSpokenRule(settingsRef.current.preferences, rule, randomUUID(), Date.now()),
    })
    settingsRef.current = next
    saveSettings(next)
    setSettings(next)
  }, [])

  // Android: bubble and keyboard dictations land in History from a headless task.
  useEffect(() => onExternalHistoryChange(dataChanged), [dataChanged])
  useEffect(() => {
    setRuleSaver(saveRule)
    return () => setRuleSaver(null)
  }, [saveRule])
  useEffect(() => syncBubblePreferences(settings), [settings])

  const dictation = useMemo(
    () =>
      new DictationController({
        recorder: nativeRecorder,
        archive: fileArchive,
        store: {
          addHistory: async (entry, id) => {
            const saved = await repository.addHistory(entry, id)
            dataChanged()
            return saved
          },
          updateHistory: async (id, patch) => {
            await repository.updateHistory(id, patch)
            dataChanged()
          },
          listDictionary: () => repository.listDictionary(),
          listSnippets: () => repository.listSnippets(),
        },
        settings: () => settingsRef.current,
        providers: () => providersRef.current,
        copy: async (text) => {
          await Clipboard.setStringAsync(text)
        },
        feedback: (kind) => {
          if (settingsRef.current.feedback.haptics) haptic(kind)
        },
        saveRule,
        newId: randomUUID,
      }),
    [repository, dataChanged, saveRule],
  )

  // iOS: a Live Activity while an in-app dictation records (Stop and Cancel on the Lock Screen
  // and in the Dynamic Island), and those buttons, Shortcuts and the Action button reaching it.
  useEffect(() => {
    let previous: DictationState['phase'] | null = null
    let startedAt = Date.now()
    const unsubscribe = dictation.subscribe((state) => {
      const plan = activityPlan(previous, state.phase)
      if (state.phase === 'listening' && previous !== 'listening') startedAt = Date.now() - state.elapsedMs
      previous = state.phase
      if (plan.action === 'show' && plan.phase) surfaces.showActivity(plan.phase, startedAt)
      else if (plan.action === 'end') surfaces.endActivity()
    })
    const commands = surfaces.onCommand((action) => {
      if (action === 'stop') void dictation.stop()
      else void dictation.cancel()
    })
    return () => {
      unsubscribe()
      commands()
      surfaces.endActivity()
    }
  }, [dictation])

  // The widgets' "last transcript": the newest History entry with text, while history is on.
  useEffect(() => {
    if (!surfaces.available) return
    if (!settings.history.enabled) {
      surfaces.setLastTranscript(null, 0)
      return
    }
    let live = true
    repository
      .listHistory({ limit: 5 })
      .then((entries) => {
        if (!live) return
        const last = entries.find((entry) => entry.status !== 'error' && entry.status !== 'shown' && entry.text.trim() !== '')
        surfaces.setLastTranscript(last?.text ?? null, last?.createdAt ?? 0)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [repository, dataVersion, settings.history.enabled])

  // Android has no microphone foreground service yet (a later phase), so a recording carried on
  // in the background would only capture silence. Finish it instead: what was said so far is kept.
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const subscription = SystemAppState.addEventListener('change', (next) => {
      if (next === 'background') void dictation.stop('Recording stopped when Undertone went to the background')
    })
    return () => subscription.remove()
  }, [dictation])

  const updateSettings = useCallback((patch: SettingsPatch) => {
    // Saved outside the state updater, which React may run twice; the ref keeps quick successive
    // patches from overwriting each other before the next render.
    const next = applySettingsPatch(settingsRef.current, patch)
    settingsRef.current = next
    saveSettings(next)
    setSettings(next)
  }, [])

  const setKey = useCallback(async (id: SecretId, value: string | null) => {
    await saveKey(id, value)
    setKeys((current) => ({ ...current, [id]: value?.trim() || null }))
  }, [])

  // The iOS keyboard: its settings snapshot, and its dictations into History. No-op elsewhere.
  useKeyboardBridge({ settings, repository, dataVersion, dataChanged, saveRule })

  const value = useMemo<AppState>(
    () => ({ settings, saveRule, updateSettings, keys, setKey, repository, providers, dictation, dataVersion, dataChanged }),
    [settings, saveRule, updateSettings, keys, setKey, repository, providers, dictation, dataVersion, dataChanged],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}
