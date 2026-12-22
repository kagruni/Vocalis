import { shell, systemPreferences } from 'electron'
import type { PermissionState, Permissions } from '@shared/types'

const isMac = process.platform === 'darwin'

function microphone(): PermissionState {
  if (process.platform === 'linux') return 'not-needed'
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted') return 'granted'
  if (status === 'denied' || status === 'restricted') return 'denied'
  return 'unknown'
}

/** macOS gates both watching keystrokes and synthesising them behind Accessibility. */
export function accessibilityGranted(): boolean {
  return !isMac || systemPreferences.isTrustedAccessibilityClient(false)
}

/** Only macOS gates reading the screen (and the audio that goes with it) behind a permission. */
function screenRecording(): PermissionState {
  if (!isMac) return 'not-needed'
  const status = systemPreferences.getMediaAccessStatus('screen')
  if (status === 'granted') return 'granted'
  if (status === 'denied' || status === 'restricted') return 'denied'
  return 'unknown'
}

export function getPermissions(): Permissions {
  return {
    microphone: microphone(),
    accessibility: !isMac ? 'not-needed' : accessibilityGranted() ? 'granted' : 'denied',
    screen: screenRecording(),
  }
}

export async function requestMicrophone(): Promise<Permissions> {
  if (isMac) await systemPreferences.askForMediaAccess('microphone')
  return getPermissions()
}

/** Shows the system prompt that deep-links to the Accessibility list. The grant itself happens there. */
export function requestAccessibility(): Permissions {
  if (isMac) systemPreferences.isTrustedAccessibilityClient(true)
  return getPermissions()
}

export async function openPermissionSettings(pane: 'microphone' | 'accessibility' | 'screen'): Promise<void> {
  if (isMac) {
    const anchor =
      pane === 'microphone' ? 'Privacy_Microphone' : pane === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`)
  } else if (process.platform === 'win32' && pane === 'microphone') {
    await shell.openExternal('ms-settings:privacy-microphone')
  }
}
