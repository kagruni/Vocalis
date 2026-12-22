import { toInt16 } from '@undertone/core/audio'
import { normalizeScope } from '@undertone/core/style'
import type { DictationMode, HistoryEntry, HistoryStatus, PreferenceScope } from '@undertone/core/types'
import { SCHEMA_VERSION } from './contract'
import type { AudioArchive } from '../dictation'

/**
 * One finished keyboard dictation, as the keyboard wrote it (`PendingEntry` in
 * native/UndertoneKit/Sources/UndertoneKit/PendingQueue.swift).
 */
export interface PendingEntry {
  version: number
  id: string
  createdAt: number
  mode: DictationMode
  rawText: string
  text: string
  durationMs: number
  wordCount: number
  language: string | null
  /** `pasted` typed into the field, `copied` left on the clipboard (share sheet), `shown` an answer only shown. */
  status: Extract<HistoryStatus, 'pasted' | 'copied' | 'shown' | 'error'>
  warning: string | null
  /** Raw PCM next to the entry, kept only for failures so History can retry them. */
  audioFile: string | null
  engine: string
  category: string
  /** A standing rule spoken in command mode, for the app to save to Style. Its text is empty. */
  rule: { text: string; scope: PreferenceScope } | null
}

/** The `pending/` folder in the App Group container. */
export interface QueueFolder {
  list(): Promise<{ name: string; modifiedAt: number }[]>
  readText(name: string): Promise<string | null>
  readBytes(name: string): Promise<Uint8Array | null>
  remove(name: string): Promise<void>
}

/**
 * A container folder where the keyboard can leave the audio of a dictation it never finished
 * (`keyboard/capture` for engine A, `session/audio` for engine B), when iOS closed it mid-way.
 */
export interface AudioFolder {
  folder: QueueFolder
  engine: string
}

export interface IngestStore {
  getHistory(id: string): Promise<HistoryEntry | null>
  addHistory(entry: Omit<HistoryEntry, 'id'>, id: string): Promise<HistoryEntry>
  updateHistory(id: string, patch: Pick<HistoryEntry, 'rawText' | 'text' | 'wordCount' | 'language' | 'status' | 'warning'>): Promise<void>
}

export interface IngestResult {
  /** Entries added to History. */
  added: number
  /** Failures in History that a retry in the keyboard turned into successes. */
  updated: number
  /** Leftover recordings, found without an entry, added to History as failures to retry. */
  recovered: number
  /** Entries dropped: already in History, or failures while history is off. */
  skipped: number
  /** Files that could not be read and were deleted. */
  rejected: number
  /** Entries written by a newer keyboard, left for a newer app. */
  deferred: number
}

const ID = /^[A-Za-z0-9-]{1,64}$/
const MODES: readonly string[] = ['dictation', 'command', 'polish', 'lens']
/** Audio without its entry is left this long, in case the keyboard is still writing the entry. */
const ORPHAN_AGE_MS = 60 * 60_000
/** What a recovered leftover recording says in History (`OrphanedAudio.message` in Swift). */
export const LEFTOVER_WARNING = 'The keyboard was closed before this dictation was written'
/** Recordings shorter than this hold nothing worth keeping (`DictationMachine.minimumDurationMs`). */
const MINIMUM_DURATION_MS = 300

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const optionalString = (value: unknown): value is string | null | undefined => value === undefined || value === null || typeof value === 'string'

/** Checks one entry file. `null` when it is not an entry this app can read. */
export function parsePendingEntry(json: string): PendingEntry | 'newer' | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!isNumber(raw.version) || raw.version < 1) return null
  if (raw.version > SCHEMA_VERSION) return 'newer'
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null
  if (!isNumber(raw.createdAt) || !isNumber(raw.durationMs) || !isNumber(raw.wordCount)) return null
  if (typeof raw.rawText !== 'string' || typeof raw.text !== 'string') return null
  if (raw.status !== 'pasted' && raw.status !== 'copied' && raw.status !== 'shown' && raw.status !== 'error') return null
  if (!optionalString(raw.language) || !optionalString(raw.warning) || !optionalString(raw.audioFile)) return null
  if (raw.audioFile && (typeof raw.audioFile !== 'string' || raw.audioFile !== `${raw.id}.pcm`)) return null
  const mode = typeof raw.mode === 'string' && MODES.includes(raw.mode) ? (raw.mode as DictationMode) : 'dictation'
  return {
    version: raw.version,
    id: raw.id,
    createdAt: raw.createdAt,
    mode,
    rawText: raw.rawText,
    text: raw.text,
    durationMs: Math.max(0, Math.round(raw.durationMs)),
    wordCount: Math.max(0, Math.round(raw.wordCount)),
    language: (raw.language as string | null | undefined) ?? null,
    status: raw.status,
    warning: (raw.warning as string | null | undefined) ?? null,
    audioFile: (raw.audioFile as string | null | undefined) ?? null,
    engine: typeof raw.engine === 'string' ? raw.engine : 'inKeyboard',
    category: typeof raw.category === 'string' ? raw.category : 'other',
    rule: parseRule(raw.rule),
  }
}

function parseRule(value: unknown): PendingEntry['rule'] {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.text !== 'string' || !raw.text.trim() || raw.text.length > 300) return null
  return { text: raw.text.trim(), scope: normalizeScope(raw.scope) }
}

/**
 * Moves the keyboard's finished dictations into History. Runs when the app starts, comes to the
 * front, or hears `pending-added` from the keyboard. Safe to repeat: an entry already in History
 * is only cleaned up, so a crash between adding and deleting never duplicates one.
 *
 * A failure the keyboard queued while it still offered Retry is replaced by the success when the
 * retry works, even after it reached History.
 *
 * Respects the current privacy setting: with history off, text is dropped (word counts stay for
 * the stats) and failures are not kept at all, just as for dictations made in the app.
 *
 * `leftovers` are the folders where a keyboard iOS closed mid-dictation leaves its audio. The
 * keyboard queues such audio itself the next time it appears; recordings older than an hour that
 * are still there (the keyboard was never opened again) are added here.
 */
export async function ingestPending(options: {
  folder: QueueFolder
  store: IngestStore
  archive: AudioArchive
  historyEnabled: boolean
  now: number
  leftovers?: AudioFolder[]
  /** Saves a rule spoken in the keyboard's command mode (applies even with history off: it is a setting). */
  saveRule?(rule: { text: string; scope: PreferenceScope }): void
}): Promise<IngestResult> {
  const { folder, store, archive, historyEnabled, now } = options
  const result: IngestResult = { added: 0, updated: 0, recovered: 0, skipped: 0, rejected: 0, deferred: 0 }
  const files = await folder.list()
  const names = new Set(files.map((file) => file.name))
  const referenced = new Set<string>()

  const entries = files.filter((file) => file.name.endsWith('.json') && !file.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))
  for (const file of entries) {
    const text = await folder.readText(file.name)
    const entry = text === null ? null : parsePendingEntry(text)
    if (entry === 'newer') {
      result.deferred++
      referenced.add(file.name.replace(/\.json$/, '.pcm'))
      continue
    }
    if (!entry) {
      result.rejected++
      await folder.remove(file.name)
      continue
    }
    const audioName = entry.audioFile && names.has(entry.audioFile) ? entry.audioFile : null

    const already = await store.getHistory(entry.id)
    const keep = historyEnabled || entry.status !== 'error'
    if (entry.rule && !already && entry.status !== 'error') options.saveRule?.(entry.rule)
    if (already && already.status === 'error' && entry.status !== 'error') {
      // Queued as a failure while the keyboard offered Retry, then retried there successfully.
      await store.updateHistory(entry.id, {
        rawText: historyEnabled ? entry.rawText : '',
        text: historyEnabled ? entry.text : '',
        wordCount: entry.wordCount,
        language: entry.language,
        status: entry.status,
        warning: historyEnabled ? entry.warning : null,
      })
      await archive.remove(entry.id)
      result.updated++
    } else if (already || !keep) {
      result.skipped++
    } else {
      let warning = entry.warning
      if (historyEnabled && entry.status === 'error') {
        // History's Retry runs a dictation; a failed command or polish has no selection to apply it to.
        const bytes = audioName && entry.mode === 'dictation' ? await folder.readBytes(audioName) : null
        if (bytes && bytes.byteLength >= 2) await archive.save(entry.id, toInt16(bytes))
        else warning = warning ? `${warning} (the audio was not kept)` : 'The audio was not kept'
      }
      await store.addHistory(
        {
          createdAt: entry.createdAt,
          mode: entry.mode,
          rawText: historyEnabled ? entry.rawText : '',
          text: historyEnabled ? entry.text : '',
          app: null,
          bundleId: null,
          durationMs: entry.durationMs,
          wordCount: entry.wordCount,
          language: entry.language,
          status: entry.status,
          warning: historyEnabled ? warning : null,
        },
        entry.id,
      )
      result.added++
    }
    await folder.remove(file.name)
    if (audioName) await folder.remove(audioName)
  }

  // Audio whose entry never arrived: the keyboard died between the two writes.
  for (const file of files) {
    if (!file.name.endsWith('.pcm') || referenced.has(file.name)) continue
    if (names.has(file.name.replace(/\.pcm$/, '.json'))) continue
    if (now - file.modifiedAt > ORPHAN_AGE_MS) await folder.remove(file.name)
  }

  for (const { folder: source, engine } of options.leftovers ?? []) {
    for (const file of await source.list()) {
      if (file.name.startsWith('.') || now - file.modifiedAt <= ORPHAN_AGE_MS) continue
      if (file.name.endsWith('.upload')) {
        await source.remove(file.name)
        continue
      }
      if (!file.name.endsWith('.pcm')) continue
      const id = file.name.slice(0, -'.pcm'.length)
      if (ID.test(id) && historyEnabled && !(await store.getHistory(id))) {
        const bytes = await source.readBytes(file.name)
        const durationMs = bytes ? Math.floor(bytes.byteLength / 2 / 16) : 0
        if (bytes && durationMs >= MINIMUM_DURATION_MS) {
          await archive.save(id, toInt16(bytes))
          await store.addHistory(
            {
              createdAt: file.modifiedAt - durationMs,
              mode: 'dictation',
              rawText: '',
              text: '',
              app: null,
              bundleId: null,
              durationMs,
              wordCount: 0,
              language: null,
              status: 'error',
              warning: LEFTOVER_WARNING,
            },
            id,
          )
          result.recovered++
        }
      }
      await source.remove(file.name)
    }
  }
  return result
}
