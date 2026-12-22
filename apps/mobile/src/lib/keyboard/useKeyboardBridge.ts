import Constants from 'expo-constants'
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { fileArchive } from '../archive'
import type { Repository } from '../db/repository'
import type { PreferenceScope } from '@undertone/core/types'
import type { MobileSettings } from '../settings'
import { keyboardBridge } from './bridge'
import { ingestPending } from './pendingQueue'
import { buildKeyboardSnapshot, serializeSnapshot, snapshotFingerprint } from './snapshot'

/**
 * Whether this build lets the keyboard record inside itself (engine A). On by default; a build
 * for App Review can turn it off with `UNDERTONE_KEYBOARD_ENGINE_A=off` (app.config.ts), and the
 * keyboard falls back to engines B and C without any code change.
 */
export function inKeyboardCaptureAllowed(): boolean {
  const extra = Constants.expoConfig?.extra as { keyboard?: { inKeyboardCapture?: unknown } } | undefined
  return extra?.keyboard?.inKeyboardCapture !== false
}

/**
 * Keeps the iOS keyboard in step with the app, for as long as the app runs:
 * - rewrites the keyboard snapshot (settings, dictionary, snippets) whenever any of it changes,
 *   and wakes the keyboard with a Darwin notification;
 * - moves the keyboard's finished dictations into History when the app starts, comes to the
 *   front, or hears from the keyboard.
 * Does nothing on Android and the web.
 */
export function useKeyboardBridge(options: {
  settings: MobileSettings
  repository: Repository
  dataVersion: number
  dataChanged(): void
  /** Saves a standing rule the user spoke in the keyboard's command mode. */
  saveRule?(rule: { text: string; scope: PreferenceScope }): void
}): void {
  const { settings, repository, dataVersion, dataChanged } = options
  const written = useRef<string | null>(null)
  const ingesting = useRef<Promise<void>>(Promise.resolve())
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  // The snapshot.
  useEffect(() => {
    if (!keyboardBridge.available) return
    let live = true
    void (async () => {
      const [dictionary, snippets, samples] = await Promise.all([repository.listDictionary(), repository.listSnippets(), repository.listSamples()])
      if (!live) return
      const snapshot = buildKeyboardSnapshot({ settings, dictionary, snippets, samples, inKeyboardAllowed: inKeyboardCaptureAllowed(), now: Date.now() })
      const fingerprint = snapshotFingerprint(snapshot)
      if (fingerprint === written.current) return
      keyboardBridge.writeSnapshot(serializeSnapshot(snapshot))
      written.current = fingerprint
    })().catch(() => {
      // The keyboard keeps its previous snapshot; the next change tries again.
    })
    return () => {
      live = false
    }
  }, [settings, repository, dataVersion])

  // The pending queue.
  useEffect(() => {
    const folder = keyboardBridge.pendingFolder()
    if (!keyboardBridge.available || !folder) return
    const ingest = () => {
      // One pass at a time; a request during a pass runs after it.
      ingesting.current = ingesting.current
        .then(async () => {
          const result = await ingestPending({
            folder,
            store: repository,
            archive: fileArchive,
            historyEnabled: settingsRef.current.history.enabled,
            now: Date.now(),
            saveRule: options.saveRule,
            leftovers: keyboardBridge.leftoverAudioFolders(),
          })
          if (result.added + result.updated + result.recovered > 0) dataChanged()
        })
        .catch(() => {
          // Left in the queue for the next pass.
        })
    }
    ingest()
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') ingest()
    })
    const unsubscribe = keyboardBridge.onPendingAdded(ingest)
    return () => {
      foreground.remove()
      unsubscribe()
    }
  }, [repository, dataChanged])
}
