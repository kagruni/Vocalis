import { UndertoneAudio, isAvailable, type MicrophonePermission } from '../../modules/undertone-audio'

export { isAvailable as recordingAvailable }

export type MicrophoneAccess = 'granted' | 'ask' | 'blocked' | 'unavailable'

function toAccess(permission: MicrophonePermission): MicrophoneAccess {
  if (permission.granted) return 'granted'
  return permission.canAskAgain ? 'ask' : 'blocked'
}

export async function microphoneAccess(): Promise<MicrophoneAccess> {
  if (!isAvailable) return 'unavailable'
  try {
    return toAccess(await UndertoneAudio.getPermissionsAsync())
  } catch {
    return 'unavailable'
  }
}

/** Shows the system prompt when it still can; otherwise reports where things stand. */
export async function requestMicrophone(): Promise<MicrophoneAccess> {
  if (!isAvailable) return 'unavailable'
  try {
    return toAccess(await UndertoneAudio.requestPermissionsAsync())
  } catch {
    return 'unavailable'
  }
}
