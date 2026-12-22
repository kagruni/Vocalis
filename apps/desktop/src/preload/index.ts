import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS, type Bridge } from '@shared/ipc'

const invokable = new Set<string>(INVOKE_CHANNELS)
const sendable = new Set<string>(SEND_CHANNELS)
const subscribable = new Set<string>(EVENT_CHANNELS)

type Envelope = { ok: true; value: unknown } | { ok: false; error: string }

// Pages get these three functions and nothing else, restricted to the declared channels.
const bridge: Bridge = {
  async invoke(channel, ...args) {
    if (!invokable.has(channel)) throw new Error(`Unknown channel: ${channel}`)
    const reply = (await ipcRenderer.invoke(channel, ...args)) as Envelope
    if (!reply.ok) throw new Error(reply.error)
    return reply.value as never
  },
  send(channel, ...args) {
    if (!sendable.has(channel)) throw new Error(`Unknown channel: ${channel}`)
    ipcRenderer.send(channel, ...args)
  },
  on(channel, listener) {
    if (!subscribable.has(channel)) throw new Error(`Unknown channel: ${channel}`)
    const wrapped = (_event: IpcRendererEvent, ...args: unknown[]): void => {
      ;(listener as (...values: unknown[]) => void)(...args)
    }
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },
}

contextBridge.exposeInMainWorld('vocalis', bridge)
