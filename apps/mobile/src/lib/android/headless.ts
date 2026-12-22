import { toInt16 } from '@undertone/core/audio'
import { describeError } from '@undertone/core/providers'
import { randomUUID } from 'expo-crypto'
import { File } from 'expo-file-system'
import { AppRegistry } from 'react-native'
import { UndertoneA11y } from '../../../modules/undertone-a11y'
import { fileArchive } from '../archive'
import { openRepository } from '../db/open'
import type { Repository } from '../db/repository'
import { appFetch } from '../fetch'
import { createProviders } from '../providers'
import { loadKeys } from '../secrets'
import { applySettingsPatch } from '../settings'
import { loadSettings, saveSettings } from '../settingsStore'
import { addSpokenRule } from '../writing'
import { currentRuleSaver, externalHistoryChanged } from './events'
import { parseRequest, processExternalDictation } from './externalDictation'

/** The task name the native side starts (`DictationBridge.TASK`). */
export const DICTATION_TASK = 'UndertoneDictation'

let repository: Promise<Repository> | null = null

function sharedRepository(): Promise<Repository> {
  repository ??= openRepository().catch((error: unknown) => {
    repository = null
    throw error
  })
  return repository
}

/**
 * Processes one bubble or keyboard dictation. Runs as a headless JS task: in the open app's
 * JavaScript instance, or in one started in the background when the app is closed. Settings and
 * keys are read fresh each time, so a change in the app applies to the next dictation.
 */
export async function runExternalDictation(data: unknown): Promise<void> {
  const native = UndertoneA11y
  const request = parseRequest(data)
  if (!native || !request) return
  const cancel = new AbortController()
  const subscription = native.addListener('onCancelDictation', (event) => {
    if (event.id === request.id) cancel.abort()
  })
  try {
    const [settings, keys, store] = await Promise.all([Promise.resolve(loadSettings()), loadKeys(), sharedRepository()])
    const providers = createProviders(settings, keys, appFetch)
    await processExternalDictation(request, {
      readAudio: async (uri) => toInt16(await new File(uri).bytes()),
      discardAudio: (uri) => {
        try {
          new File(uri).delete()
        } catch {
          // Already gone; the cache is cleared by the system anyway.
        }
      },
      settings: () => settings,
      providers: () => providers,
      store: {
        addHistory: async (entry, id) => {
          const saved = await store.addHistory(entry, id)
          externalHistoryChanged()
          return saved
        },
        updateHistory: (id, patch) => store.updateHistory(id, patch),
        listDictionary: () => store.listDictionary(),
        listSnippets: () => store.listSnippets(),
      },
      archive: fileArchive,
      deliver: (id, text) => native.deliverDictation(id, text),
      fail: (id, message, notice) => native.failDictation(id, message, notice),
      newId: randomUUID,
      saveRule: (rule) => {
        const saver = currentRuleSaver()
        if (saver) {
          saver(rule)
          return
        }
        const current = loadSettings()
        saveSettings(applySettingsPatch(current, { preferences: addSpokenRule(current.preferences, rule, randomUUID(), Date.now()) }))
      },
      samples: () => store.listSamples(),
      signal: cancel.signal,
    })
  } catch (error) {
    // Settings, keys or the database could not be loaded: say so on the bubble or keyboard.
    await native.failDictation(request.id, `Undertone could not start processing (${describeError(error)})`, false).catch(() => {})
  } finally {
    subscription.remove()
  }
}

/** Called once from the app's entry file, before the app itself registers. */
export function registerHeadlessDictation(): void {
  AppRegistry.registerHeadlessTask(DICTATION_TASK, () => runExternalDictation)
}
