import { Directory, File, FileMode } from 'expo-file-system'
import { UndertoneMeeting } from '../../../modules/undertone-meeting'
import { MeetingAudioFiles, type PartFileSystem } from './audioParts'

const safe = (meetingId: string): string => meetingId.replace(/[^\w-]/g, '')

/**
 * The meeting folders the native recorder writes (`UndertoneMeeting.recordingsDirectory`): in
 * Application Support on iOS (kept out of backups), in the app's files on Android.
 */
function expoPartFileSystem(): PartFileSystem {
  const root = (): Directory | null => {
    const uri = UndertoneMeeting.recordingsDirectory
    return uri ? new Directory(uri) : null
  }
  const folder = (meetingId: string): Directory | null => {
    const base = root()
    return base ? new Directory(base, safe(meetingId)) : null
  }
  const file = (meetingId: string, name: string): File => {
    const directory = folder(meetingId)
    if (!directory) throw new Error('Meeting recordings are not available in this build')
    return new File(directory, name)
  }
  return {
    async meetings() {
      const base = root()
      if (!base?.exists) return []
      return base.list().flatMap((item) => (item instanceof Directory ? [item.name] : []))
    },
    async files(meetingId) {
      const directory = folder(meetingId)
      if (!directory?.exists) return []
      return directory.list().flatMap((item) => (item instanceof File ? [item.name] : []))
    },
    async size(meetingId, name) {
      return file(meetingId, name).size ?? 0
    },
    async read(meetingId, name, offset, length) {
      const handle = file(meetingId, name).open(FileMode.ReadOnly)
      try {
        handle.offset = offset
        return await handle.readBytes(length ?? Math.max(0, (handle.size ?? 0) - offset))
      } finally {
        handle.close()
      }
    },
    async readText(meetingId, name) {
      const target = file(meetingId, name)
      return target.exists ? await target.text() : null
    },
    async writeText(meetingId, name, contents) {
      const target = file(meetingId, name)
      if (contents === null) {
        if (target.exists) target.delete()
        return
      }
      const directory = folder(meetingId)
      if (directory && !directory.exists) directory.create({ intermediates: true, idempotent: true })
      target.write(contents)
    },
    async remove(meetingId) {
      const directory = folder(meetingId)
      if (directory?.exists) directory.delete()
    },
  }
}

export const meetingAudioFiles = new MeetingAudioFiles(expoPartFileSystem())
