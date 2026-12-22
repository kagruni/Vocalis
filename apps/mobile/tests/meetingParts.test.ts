import { bytesToBase64 } from '@undertone/core/audio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseManifest } from '../src/lib/meetings/audioParts'
import { base64ToBytes, base64ToPcm } from '../src/lib/meetings/base64'
import { nativeRealtimeConnect, upgradeStatus, type NativeSocket } from '../src/lib/meetings/realtimeSocket'
import { MeetingTimeline } from '../src/lib/meetings/timeline'
import { join16, ms, tempAudioFiles, tone, writeMeetingFolder } from './meetingHelpers'

describe('the meeting timeline', () => {
  const timeline = new MeetingTimeline([
    { atMs: 60_000, gapMs: 30_000 },
    { atMs: 10_000, gapMs: 5_000, reason: 'Siri' },
  ])

  it('moves recorded positions past the pauses before them', () => {
    expect(timeline.toMeetingMs(0)).toBe(0)
    expect(timeline.toMeetingMs(9_999)).toBe(9_999)
    // A start exactly at a pause is the first sound after it; an end there, the last before it.
    expect(timeline.toMeetingMs(10_000)).toBe(15_000)
    expect(timeline.toMeetingMs(10_000, 'end')).toBe(10_000)
    expect(timeline.toMeetingMs(70_000)).toBe(105_000)
  })

  it('maps meeting times back, putting times inside a pause where it began', () => {
    expect(timeline.toRecordedMs(12_000)).toBe(10_000)
    expect(timeline.toRecordedMs(15_000)).toBe(10_000)
    expect(timeline.toRecordedMs(20_000)).toBe(15_000)
    expect(timeline.toRecordedMs(80_000)).toBe(60_000)
    expect(timeline.toRecordedMs(105_000)).toBe(70_000)
    for (const recorded of [0, 9_000, 11_000, 59_000, 61_000, 200_000]) {
      expect(timeline.toRecordedMs(timeline.toMeetingMs(recorded))).toBe(recorded)
    }
  })
})

describe('audio from native code', () => {
  it('decodes base64 PCM, whatever its padding', () => {
    const pcm = Int16Array.from([0, 1, -1, 32767, -32768, 1234])
    const bytes = new Uint8Array(pcm.buffer)
    expect([...base64ToPcm(bytesToBase64(bytes))]).toEqual([...pcm])
    for (let length = 0; length < 8; length++) {
      const slice = bytes.subarray(0, length)
      expect([...base64ToBytes(bytesToBase64(slice))]).toEqual([...slice])
      expect([...base64ToBytes(bytesToBase64(slice).replace(/=+$/, ''))]).toEqual([...slice])
    }
    // Line breaks, as some encoders insert them, are ignored.
    expect([...base64ToBytes('AAEC\nAwQF')]).toEqual([0, 1, 2, 3, 4, 5])
  })
})

describe('the WebSocket adapter', () => {
  it('reads the HTTP status out of a refused upgrade on either platform', () => {
    expect(upgradeStatus("Expected HTTP 101 response but was '401 Unauthorized'")).toBe(401)
    expect(upgradeStatus('Received bad response code from server: 403.')).toBe(403)
    expect(upgradeStatus('HTTP/1.1 404 Not Found')).toBe(404)
    expect(upgradeStatus('The Internet connection appears to be offline.')).toBeUndefined()
    expect(upgradeStatus('timeout after 101 ms')).toBeUndefined()
  })

  it('passes the headers to the native socket and reports what happens once', () => {
    const made: { url: string; headers: Record<string, string>; socket: NativeSocket & { sent: string[]; closed: number } }[] = []
    class Socket implements NativeSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: unknown }) => void) | null = null
      onerror: ((event: { message?: string }) => void) | null = null
      onclose: ((event: { code?: number; reason?: string }) => void) | null = null
      sent: string[] = []
      closed = 0
      constructor(url: string, _protocols: string[] | null, options: { headers: Record<string, string> }) {
        made.push({ url, headers: options.headers, socket: this })
      }
      send(data: string): void {
        this.sent.push(data)
      }
      close(): void {
        this.closed++
      }
    }
    const events: string[] = []
    const connect = nativeRealtimeConnect(Socket)
    const socket = connect(
      { url: 'wss://example.test/v1/realtime?intent=transcription', headers: { Authorization: 'Bearer k' } },
      {
        onOpen: () => events.push('open'),
        onMessage: (data) => events.push(`message ${data}`),
        onClose: (code, reason) => events.push(`close ${code} ${reason}`),
        onError: (error) => events.push(`error ${error.message} ${error.status}`),
      },
    )
    const native = made[0]?.socket
    expect(made[0]?.headers).toEqual({ Authorization: 'Bearer k' })
    native?.onopen?.()
    native?.onmessage?.({ data: '{"type":"x"}' })
    // Binary frames are not part of this protocol.
    native?.onmessage?.({ data: new ArrayBuffer(2) })
    socket.send('hello')
    // React Native 0.88: an `error` with no message, then a `close` (1006) with the native message.
    native?.onerror?.({})
    native?.onclose?.({ code: 1006, reason: "Expected HTTP 101 response but was '401 Unauthorized'" })
    native?.onclose?.({ code: 1006, reason: 'again' })
    expect(events).toEqual(['open', 'message {"type":"x"}', "error Expected HTTP 101 response but was '401 Unauthorized' 401"])
    expect(native?.sent).toEqual(['hello'])
    socket.close()
    expect(native?.closed).toBe(1)
  })

  it('reads the status out of either platform’s refusal, and reports a plain close or a lone error', () => {
    vi.useFakeTimers()
    try {
      const sockets: NativeSocket[] = []
      class Socket implements NativeSocket {
        onopen: (() => void) | null = null
        onmessage: ((event: { data: unknown }) => void) | null = null
        onerror: ((event: { message?: string }) => void) | null = null
        onclose: ((event: { code?: number; reason?: string }) => void) | null = null
        constructor() {
          sockets.push(this)
        }
        send(): void {}
        close(): void {}
      }
      const events: string[] = []
      const open = () =>
        nativeRealtimeConnect(Socket)(
          { url: 'wss://example.test', headers: {} },
          {
            onOpen: () => {},
            onMessage: () => {},
            onClose: (code, reason) => events.push(`close ${code} ${reason}`),
            onError: (error) => events.push(`error ${error.status ?? '-'} ${error.message}`),
          },
        )
      open()
      sockets[0]?.onerror?.({})
      sockets[0]?.onclose?.({ code: 1006, reason: 'Received bad response code from server: 403' })
      open()
      sockets[1]?.onclose?.({ code: 1000, reason: 'done' })
      open()
      sockets[2]?.onerror?.({})
      sockets[2]?.onclose?.({ code: 1006, reason: 'The Internet connection appears to be offline.' })
      // An error no close follows is still reported, once.
      open()
      sockets[3]?.onerror?.({})
      vi.advanceTimersByTime(5_000)
      sockets[3]?.onclose?.({ code: 1006, reason: '404' })
      expect(events).toEqual([
        'error 403 Received bad response code from server: 403',
        'close 1000 done',
        'error - The Internet connection appears to be offline.',
        'error - The live transcription connection failed',
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('meeting folders on disk', () => {
  let disk: ReturnType<typeof tempAudioFiles>
  beforeEach(() => {
    disk = tempAudioFiles()
  })
  afterEach(() => disk.cleanup())

  const manifest = { version: 1, meetingId: 'm1', title: 'Visit', sampleRate: 16_000, startedAt: 5, state: 'recording' as const, recordedMs: 60_000, partMs: 60_000, gaps: [{ atMs: 1000, gapMs: 2000, reason: 'phone call' }] }

  it('reads the manifest the native recorders write', async () => {
    writeMeetingFolder(disk.root, manifest, tone(10))
    expect(await disk.files.manifest('m1')).toEqual({ ...manifest, pausedReason: null, pausedAt: null })
    expect(parseManifest('not json')).toBeNull()
    expect(parseManifest('{"meetingId":""}')).toBeNull()
    expect(parseManifest('{"meetingId":"x","gaps":[{"atMs":1},{"atMs":2,"gapMs":3}],"state":"weird"}')).toMatchObject({
      gaps: [{ atMs: 2, gapMs: 3, reason: null }],
      state: 'recording',
      sampleRate: 16_000,
      partMs: 60_000,
    })
  })

  it('reads audio across part files from any position, up to the last whole sample', async () => {
    // 2.5 minutes, so three parts, each sample numbered so positions can be checked.
    const pcm = new Int16Array(ms(150_000))
    for (let i = 0; i < pcm.length; i++) pcm[i] = i % 30_000
    writeMeetingFolder(disk.root, manifest, pcm, { truncateBytes: 1 })
    expect(await disk.files.recordedMs('m1')).toBe(150_000)
    const pieces: Int16Array[] = []
    for await (const piece of disk.files.read('m1', 59_000, 7_000)) pieces.push(piece)
    const read = join16(...pieces)
    expect(read.length).toBe(ms(91_000))
    expect(read[0]).toBe(ms(59_000) % 30_000)
    expect(read[ms(1_000)]).toBe(ms(60_000) % 30_000)
    expect(read.at(-1)).toBe((pcm.length - 1) % 30_000)
    // Nothing on disk, nothing read.
    expect(await disk.files.recordedMs('missing')).toBe(0)
    const none: Int16Array[] = []
    for await (const piece of disk.files.read('missing')) none.push(piece)
    expect(none).toEqual([])
    await disk.files.remove('m1')
    expect(await disk.files.list()).toEqual([])
  })
})
