import { MeetingAudioFiles } from './audioParts'

// The web preview does not record, so there are never meeting folders to read.
export const meetingAudioFiles = new MeetingAudioFiles({
  meetings: async () => [],
  files: async () => [],
  size: async () => 0,
  read: async () => new Uint8Array(0),
  readText: async () => null,
  writeText: async () => {},
  remove: async () => {},
})
