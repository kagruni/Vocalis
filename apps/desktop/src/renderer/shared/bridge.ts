import type { Bridge } from '@shared/ipc'

if (!window.vocalis) {
  throw new Error('This page talks to the app through its preload bridge and cannot run in a plain browser.')
}

export const bridge: Bridge = window.vocalis
