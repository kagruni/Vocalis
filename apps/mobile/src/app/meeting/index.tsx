import { Redirect } from 'expo-router'

/**
 * undertone://meeting — where "Start meeting notes" lands from Shortcuts, Control Center, the
 * widgets and the Android tile and shortcuts. It opens the new-meeting screen, which still asks
 * the user to press Start, so a link from another app never starts recording by itself.
 */
export default function MeetingLink() {
  return <Redirect href="/meeting/new" />
}
