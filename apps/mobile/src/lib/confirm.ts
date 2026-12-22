import { Alert, Platform } from 'react-native'

/** A destructive confirmation; the browser's own dialog in the web preview. */
export function confirm(title: string, message: string, action: string, onConfirm: () => void): void {
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.(`${title}\n\n${message}`)) onConfirm()
    return
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action, style: 'destructive', onPress: onConfirm },
  ])
}

/** A question before doing something the user may not have asked for (a link from another app). */
export function ask(title: string, message: string, action: string, onConfirm: () => void): void {
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.(`${title}\n\n${message}`)) onConfirm()
    return
  }
  Alert.alert(title, message, [
    { text: 'Not now', style: 'cancel' },
    { text: action, onPress: onConfirm },
  ])
}
