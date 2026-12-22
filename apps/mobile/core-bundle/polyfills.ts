// The few web APIs @undertone/core uses that a bare JavaScriptCore context lacks. Each is
// installed only when missing, so the same bundle also runs where they exist (Node, in tests).
// Timers come from the Swift host (`UndertoneHost`, see host.ts); the rest is plain JavaScript.

import { host } from './host'

type Listener = () => void

class AbortSignalShim {
  aborted = false
  reason: unknown = undefined
  private listeners: { listener: Listener; once: boolean }[] = []

  throwIfAborted(): void {
    if (this.aborted) throw this.reason
  }

  addEventListener(_type: 'abort', listener: Listener, options?: { once?: boolean }): void {
    this.listeners.push({ listener, once: options?.once === true })
  }

  removeEventListener(_type: 'abort', listener: Listener): void {
    this.listeners = this.listeners.filter((entry) => entry.listener !== listener)
  }

  /** @internal */
  fire(reason: unknown): void {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason
    const listeners = this.listeners
    this.listeners = listeners.filter((entry) => !entry.once)
    for (const { listener } of listeners) {
      try {
        listener()
      } catch {
        // A listener's failure must not stop the others.
      }
    }
  }
}

class AbortControllerShim {
  readonly signal = new AbortSignalShim()

  abort(reason?: unknown): void {
    this.signal.fire(reason === undefined ? abortError() : reason)
  }
}

function abortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

export function installPolyfills(): void {
  const scope = globalThis as Record<string, unknown>
  if (typeof scope.AbortController !== 'function') {
    scope.AbortController = AbortControllerShim
    scope.AbortSignal = AbortSignalShim
  }
  if (typeof scope.setTimeout !== 'function') {
    scope.setTimeout = (callback: () => void, ms?: number) => host().setTimeout(callback, Math.max(0, ms ?? 0))
    scope.clearTimeout = (id: unknown) => {
      if (typeof id === 'number') host().clearTimeout(id)
    }
  }
}
