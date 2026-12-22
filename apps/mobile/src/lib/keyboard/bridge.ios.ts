import { UndertoneShared } from '../../../modules/undertone-shared'
import type { KeyboardBridge } from './bridge'
import { SharedFiles, SharedNotifications, type HandoffRequest, type HandoffResult, type KeyboardStatus } from './contract'
import type { AudioFolder, QueueFolder } from './pendingQueue'

export type { KeyboardBridge } from './bridge'

const shared = UndertoneShared

function readJSON<T>(path: string): T | null {
  try {
    const text = shared?.readText(path)
    return text ? (JSON.parse(text) as T) : null
  } catch {
    return null
  }
}

/** A folder of the App Group container. */
const containerFolder = (path: string): QueueFolder => ({
  list: async () => shared?.list(path) ?? [],
  readText: async (name) => shared?.readText(`${path}/${name}`) ?? null,
  readBytes: async (name) => shared?.readBytes(`${path}/${name}`) ?? null,
  remove: async (name) => shared?.remove(`${path}/${name}`),
})

const folder = containerFolder(SharedFiles.pendingDirectory)
const leftovers: AudioFolder[] = [
  { folder: containerFolder(SharedFiles.captureDirectory), engine: 'inKeyboard' },
  { folder: containerFolder(SharedFiles.sessionAudioDirectory), engine: 'session' },
]

const pendingListeners = new Set<() => void>()
let subscribed = false

function subscribe(): void {
  if (subscribed || !shared) return
  subscribed = true
  shared.observe([SharedNotifications.pendingAdded])
  shared.addListener('onNotification', ({ name }) => {
    if (name === SharedNotifications.pendingAdded) for (const listener of pendingListeners) listener()
  })
}

/** The App Group and Darwin notifications, through the undertone-shared module. */
export const keyboardBridge: KeyboardBridge = {
  // Missing in a build without the module, or one signed without the App Group.
  available: !!shared && !!shared.containerPath(),

  writeSnapshot(json) {
    if (!shared) return
    shared.writeText(SharedFiles.snapshot, json)
    shared.post(SharedNotifications.snapshotChanged)
  },

  pendingFolder: () => (shared ? folder : null),

  leftoverAudioFolders: () => (shared ? leftovers : []),

  onPendingAdded(listener) {
    subscribe()
    pendingListeners.add(listener)
    return () => pendingListeners.delete(listener)
  },

  readStatus: () => readJSON<KeyboardStatus>(SharedFiles.keyboardStatus),

  readHandoffRequest: () => readJSON<HandoffRequest>(SharedFiles.handoffRequest),

  writeHandoffResult(result: HandoffResult) {
    if (!shared) return
    shared.writeText(SharedFiles.handoffResult, JSON.stringify(result))
    shared.post(SharedNotifications.handoffResult)
  },

  clearHandoffRequest() {
    shared?.remove(SharedFiles.handoffRequest)
  },
}
