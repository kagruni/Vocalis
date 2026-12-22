import type { Bridge } from '@shared/ipc'

declare global {
  interface Window {
    /** Present inside the Electron app; absent when a page is opened in a plain browser. */
    vocalis?: Bridge
  }
}

export {}
