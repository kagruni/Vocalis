import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { Platform, Share } from 'react-native'
import type { MeetingDetail } from '@undertone/core/types'
import { markdownFileName, meetingMarkdown } from './export'

// Sharing a meeting as a `.md` file. The file goes as a file on both platforms: a long transcript
// sent as text would not fit through Android's share intent (Binder transactions are limited to
// about 1 MB). The files sit in the cache, one folder per meeting, and are removed when another
// meeting is shared, when the meeting is deleted, and at launch.

const SHARED_FOLDER = 'shared-markdown'

const safe = (meetingId: string): string => meetingId.replace(/[^\w-]/g, '') || 'meeting'

function sharedRoot(): Directory {
  return new Directory(Paths.cache, SHARED_FOLDER)
}

/** Opens the share sheet with a meeting as Markdown (Save to Files, Mail, Drive, Notes…). */
export async function shareMeetingMarkdown(meeting: MeetingDetail): Promise<void> {
  const markdown = meetingMarkdown(meeting)
  // Whatever was shared before has been handed over by now.
  removeSharedMarkdown()
  const folder = new Directory(sharedRoot(), safe(meeting.id))
  folder.create({ intermediates: true, idempotent: true })
  const file = new File(folder, markdownFileName(meeting))
  file.create({ overwrite: true })
  file.write(markdown)
  if (Platform.OS === 'ios') {
    await Share.share({ url: file.uri, title: meeting.title })
    return
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone')
  // Shared through a content URI that grants read access to the receiving app only.
  await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', dialogTitle: meeting.title })
}

/**
 * Removes Markdown files left in the cache by earlier shares: one meeting's (when it is deleted),
 * or all of them. Never throws.
 */
export function removeSharedMarkdown(meetingId?: string): void {
  try {
    const target = meetingId === undefined ? sharedRoot() : new Directory(sharedRoot(), safe(meetingId))
    if (target.exists) target.delete()
  } catch {
    // Left for the system to clear with the cache.
  }
}
