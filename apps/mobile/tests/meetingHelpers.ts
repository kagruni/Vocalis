import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { openSync, readSync, closeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MeetingAudioFiles, type CaptureManifest, type PartFileSystem } from '../src/lib/meetings/audioParts'
import type { CaptureEvent, MeetingCapture } from '../src/lib/meetings/notetaker'
import type { NativeSocket } from '../src/lib/meetings/realtimeSocket'

// Audio at 16 kHz: 16 samples per millisecond.
export const ms = (n: number): number => n * 16
export const silence = (duration: number): Int16Array => new Int16Array(ms(duration))
export function tone(duration: number, level = 0.3): Int16Array {
  const pcm = new Int16Array(ms(duration))
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 220 * i) / 16_000) * level * 32767)
  return pcm
}
export function join16(...parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Meeting folders in a temporary directory, through node:fs. */
export function tempAudioFiles(): { root: string; files: MeetingAudioFiles; cleanup(): void } {
  const root = mkdtempSync(join(tmpdir(), 'undertone-meetings-'))
  const dir = (meetingId: string): string => join(root, meetingId)
  const fs: PartFileSystem = {
    meetings: async () => readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    files: async (meetingId) => {
      try {
        return readdirSync(dir(meetingId))
      } catch {
        return []
      }
    },
    size: async (meetingId, name) => statSync(join(dir(meetingId), name)).size,
    read: async (meetingId, name, offset, length) => {
      const path = join(dir(meetingId), name)
      const total = statSync(path).size
      const count = Math.max(0, Math.min(length ?? total - offset, total - offset))
      const buffer = Buffer.alloc(count)
      const fd = openSync(path, 'r')
      try {
        readSync(fd, buffer, 0, count, offset)
      } finally {
        closeSync(fd)
      }
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    },
    readText: async (meetingId, name) => {
      try {
        return readFileSync(join(dir(meetingId), name), 'utf8')
      } catch {
        return null
      }
    },
    writeText: async (meetingId, name, text) => {
      if (text === null) {
        rmSync(join(dir(meetingId), name), { force: true })
        return
      }
      mkdirSync(dir(meetingId), { recursive: true })
      writeFileSync(join(dir(meetingId), name), text)
    },
    remove: async (meetingId) => rmSync(dir(meetingId), { recursive: true, force: true }),
  }
  return { root, files: new MeetingAudioFiles(fs), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** Writes a meeting folder as the native recorder leaves it: one-minute parts and a manifest. */
export function writeMeetingFolder(root: string, manifest: CaptureManifest, pcm: Int16Array, options: { truncateBytes?: number } = {}): void {
  const dir = join(root, manifest.meetingId)
  mkdirSync(dir, { recursive: true })
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const partBytes = (manifest.partMs / 1000) * 16_000 * 2
  let index = 0
  for (let offset = 0; offset < bytes.length; offset += partBytes, index++) {
    let part = bytes.subarray(offset, Math.min(bytes.length, offset + partBytes))
    const last = offset + partBytes >= bytes.length
    // A crash mid-write leaves half a sample at the end of the last file.
    if (last && options.truncateBytes) part = new Uint8Array([...part, ...new Uint8Array(options.truncateBytes)])
    writeFileSync(join(dir, `part-${String(index).padStart(5, '0')}.pcm`), part)
  }
  writeFileSync(join(dir, 'capture.json'), JSON.stringify(manifest))
}

/** The native recorder, driven from the test. */
export class FakeCapture implements MeetingCapture {
  listeners = new Set<(event: CaptureEvent) => void>()
  started: { meetingId: string; title: string; startedAt: number } | null = null
  titles: string[] = []
  stopped = 0
  recordedMs = 0
  failStart: Error | null = null

  async start(options: { meetingId: string; title: string; startedAt: number }): Promise<void> {
    if (this.failStart) throw this.failStart
    this.started = options
  }
  async stop(): Promise<{ recordedMs: number }> {
    this.stopped++
    return { recordedMs: this.recordedMs }
  }
  setTitle(title: string): void {
    this.titles.push(title)
  }
  subscribe(listener: (event: CaptureEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  emit(event: CaptureEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }
  /** Sends audio in 100 ms pieces, as the native side does, with levels. */
  audio(pcm: Int16Array): void {
    for (let offset = 0; offset < pcm.length; offset += ms(100)) {
      const piece = pcm.subarray(offset, offset + ms(100))
      this.recordedMs += piece.length / 16
      this.emit({ type: 'audio', pcm: piece, recordedMs: this.recordedMs })
      this.emit({ type: 'level', level: 0.1, recordedMs: this.recordedMs })
    }
  }
}

/**
 * React Native's WebSocket, played by a stand-in OpenAI realtime service that answers every
 * commit with `turn N`. Never a real provider.
 */
export class StandInRealtime {
  sockets: { url: string; headers: Record<string, string>; sent: Record<string, unknown>[] }[] = []
  turns = 0

  get Socket() {
    const server = this
    return class implements NativeSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: unknown }) => void) | null = null
      onerror: ((event: { message?: string }) => void) | null = null
      onclose: ((event: { code?: number; reason?: string }) => void) | null = null
      private readonly record: { url: string; headers: Record<string, string>; sent: Record<string, unknown>[] }
      constructor(url: string, _protocols: string[] | null, options: { headers: Record<string, string> }) {
        this.record = { url, headers: options.headers, sent: [] }
        server.sockets.push(this.record)
        setTimeout(() => {
          this.onopen?.()
          this.reply({ type: 'session.created' })
        }, 0)
      }
      send(data: string): void {
        const event = JSON.parse(data) as Record<string, unknown>
        this.record.sent.push(event)
        if (event.type === 'session.update') this.reply({ type: 'session.updated' })
        if (event.type === 'input_audio_buffer.commit') {
          const n = ++server.turns
          const item = `item-${n}`
          this.reply({ type: 'input_audio_buffer.committed', item_id: item })
          this.reply({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, content_index: 0, delta: 'turn' })
          this.reply({ type: 'conversation.item.input_audio_transcription.completed', item_id: item, content_index: 0, transcript: `turn ${n}` })
        }
      }
      close(): void {}
      private reply(event: Record<string, unknown>): void {
        setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }), 0)
      }
    }
  }
}

export async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
