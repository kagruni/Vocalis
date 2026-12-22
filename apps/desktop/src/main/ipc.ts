import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { EventChannel, EventChannels, InvokeChannel, InvokeChannels, SendChannel, SendChannels } from '@shared/ipc'

/** What crosses the wire for an `invoke`, so that error messages survive intact. */
export type InvokeEnvelope<T> = { ok: true; value: T } | { ok: false; error: string }

const RENDERER_ROOT = pathToFileURL(join(__dirname, '../renderer')).href

/** Only pages this app shipped (or its dev server) may call into the main process. */
function isTrusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? ''
  const devServer = process.env.ELECTRON_RENDERER_URL
  return url.startsWith(RENDERER_ROOT) || (!!devServer && url.startsWith(devServer))
}

type Awaitable<T> = T | Promise<T>

export function handle<C extends InvokeChannel>(
  channel: C,
  handler: (...args: InvokeChannels[C]['args']) => Awaitable<InvokeChannels[C]['result']>,
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<InvokeEnvelope<InvokeChannels[C]['result']>> => {
    if (!isTrusted(event)) return { ok: false, error: 'Not allowed' }
    try {
      return { ok: true, value: await handler(...(args as InvokeChannels[C]['args'])) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong' }
    }
  })
}

export function listen<C extends SendChannel>(channel: C, listener: (...args: SendChannels[C]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    if (isTrusted(event)) listener(...(args as SendChannels[C]))
  })
}

/** Sends to a window if it is still there. Returns whether it was delivered. */
export function emit<C extends EventChannel>(
  window: BrowserWindow | null,
  channel: C,
  ...args: EventChannels[C]
): boolean {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false
  window.webContents.send(channel, ...args)
  return true
}
