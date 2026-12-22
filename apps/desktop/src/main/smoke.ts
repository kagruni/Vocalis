import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app, clipboard, dialog, type BrowserWindow } from 'electron'
import type { ImportResult } from '@undertone/core/meetings'
import type { DictationController } from './dictation/controller'
import type { LinkHistory } from './links/history'
import type { FetchTitleOptions } from './links/titles'
import type { MeetingRecorder } from './meetings/recorder'
import type { Database } from './store/database'
import type { SettingsStore } from './store/settingsStore'

export interface SmokeDeps {
  pill: BrowserWindow
  controller: DictationController
  meetings: MeetingRecorder
  db: Database
  settings: SettingsStore
  links: LinkHistory
  /** Live-transcript updates sent to the windows so far. */
  partials(): number
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Stands in for whatever the user had copied, to check that pasting gives it back. */
const CLIPBOARD_BEFORE = 'smoke: clipboard before dictation'

async function until<T>(read: () => T, done: (value: T) => boolean, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

/** One dictation, start to finish. */
async function dictate({ controller, db }: SmokeDeps, withKeys: boolean): Promise<Record<string, unknown>> {
  if (withKeys) await clipboard.writeText(CLIPBOARD_BEFORE)
  controller.start('dictation')
  const listening = await until(
    () => controller.getState(),
    (state) => state.phase === 'listening' || state.phase === 'error',
    10_000,
    'the microphone',
  )
  if (listening.phase === 'error') throw new Error(listening.message ?? 'recorder failed to start')
  await sleep(2000)
  controller.stop()
  const final = await until(
    () => controller.getState(),
    (state) => state.phase === 'idle' || state.phase === 'error',
    20_000,
    'the dictation to finish',
  )
  if (final.phase !== 'idle') throw new Error(final.message ?? 'dictation failed')
  await sleep(1200) // the clipboard is put back shortly after the paste
  return {
    state: final,
    history: db.latestHistory(),
    clipboardRestored: withKeys ? (await clipboard.readText()) === CLIPBOARD_BEFORE : null,
  }
}

/** One short meeting: record both channels, transcribe, write notes and action items. */
async function meet({ meetings, db }: SmokeDeps, translateTo: string | null = null): Promise<Record<string, unknown>> {
  const meeting = await meetings.start()
  if (translateTo) meetings.setTranslation(meeting.id, translateTo)
  await sleep(4000)
  const recording = meetings.getState()
  await meetings.stop()
  const detail = db.getMeetingDetail(meeting.id)
  return {
    recordingState: recording,
    status: detail?.status,
    error: detail?.error,
    title: detail?.title,
    summary: detail?.summary,
    speakers: [...new Set(detail?.segments.map((segment) => segment.speaker))].sort(),
    segments: detail?.segments.length,
    texts: [...new Set(detail?.segments.map((segment) => segment.text))],
    translations: detail?.segments.map((segment) => ({
      translation: segment.translation ?? null,
      translationLanguage: segment.translationLanguage ?? null,
      sourceLanguage: segment.sourceLanguage ?? null,
    })),
    todos: detail?.todos.map((todo) => ({ text: todo.text, owner: todo.owner })),
    speakerStatus: detail?.speakerStatus ?? null,
    speakerMessage: detail?.speakerMessage ?? null,
    voices: detail?.speakers?.map((speaker) => ({ label: speaker.label, name: speaker.displayName, source: speaker.nameSource })),
    othersLines: detail?.segments
      .filter((segment) => segment.speaker === 'others')
      .map((segment) => ({ text: segment.text, name: detail.speakers?.find((speaker) => speaker.id === segment.speakerId)?.displayName ?? null })),
    searchable: db.listMeetings({ search: 'roadmap' }).some((found) => found.id === meeting.id),
    audioFiles: audioFiles(meeting.id),
    // Every compressed part must be a file that plays on its own: it starts with a WebM (EBML) header.
    webmPlayable: Object.keys(audioFiles(meeting.id))
      .filter((name) => name.endsWith('.webm'))
      .every((name) => readFileSync(join(app.getPath('userData'), 'meetings', meeting.id, name)).subarray(0, 4).toString('hex') === '1a45dfa3'),
  }
}

/**
 * Imports the driver's Granola CSV twice through the same IPC call as the Meetings menu, with
 * only the system file picker stood in for. The second time should find the meeting already there.
 */
async function importGranola({ pill, db }: SmokeDeps): Promise<Record<string, unknown>> {
  const path = process.env.VOCALIS_SMOKE_GRANOLA
  if (!path) throw new Error('the driver gave no Granola export')
  const pick = dialog.showOpenDialog
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
  const invoke = (): Promise<ImportResult | null> =>
    pill.webContents.executeJavaScript(`window.vocalis.invoke('meetings:importFrom', 'granola')`) as Promise<ImportResult | null>
  let first: ImportResult | null
  let again: ImportResult | null
  try {
    first = await invoke()
    again = await invoke()
  } finally {
    dialog.showOpenDialog = pick
  }
  const detail = first?.firstMeetingId ? db.getMeetingDetail(first.firstMeetingId) : null
  return {
    first,
    again,
    title: detail?.title,
    summary: detail?.summary,
    userNotes: detail?.userNotes,
    importSource: detail?.importSource ?? null,
    lines: detail?.segments.map((segment) => ({ speaker: segment.speaker, text: segment.text })),
    searchable: !!detail && db.listMeetings({ search: 'Atlas' }).some((found) => found.id === detail.id),
  }
}

/**
 * Copies two links as another app would: one carrying a token, which must not be kept, then one
 * to the driver's stand-in site, which the watcher records and whose page title is looked up.
 */
async function copyLinks({ links }: SmokeDeps): Promise<Record<string, unknown>> {
  const url = process.env.VOCALIS_SMOKE_LINK
  if (!url) throw new Error('the driver gave no link to copy')
  clipboard.writeText('https://app.example.test/reset?token=smoke-secret-123')
  await sleep(2500) // several clipboard polls, even on a busy machine
  clipboard.writeText(url)
  // Titles are looked up one every two seconds, each within five.
  const link = await until(
    () => links.store.get(url),
    (found) => !!found && found.lookupStatus !== 'pending',
    60_000,
    "the copied link's page title",
  )
  return {
    link,
    stored: links.store.all().map((found) => found.url),
  }
}

/**
 * Where page titles come from in a smoke run: names under `example.test` (reserved for testing,
 * never resolved on the internet) lead to the driver's stand-in site on this computer, and no
 * other name is looked up at all. Used only while `VOCALIS_SMOKE` is set.
 */
export function smokeTitleOptions(): FetchTitleOptions {
  const ours = (hostname: string): boolean => hostname.toLowerCase().endsWith('.example.test')
  return {
    resolve: async (hostname) => {
      if (ours(hostname)) return [{ address: '127.0.0.1', family: 4 }]
      throw Object.assign(new Error(`${hostname} is not looked up in a smoke run`), { code: 'ENOTFOUND' })
    },
    allowAddress: (address, hostname) => address === '127.0.0.1' && ours(hostname),
  }
}

/** The audio kept for a meeting: file name → size in bytes. */
function audioFiles(meetingId: string): Record<string, number> {
  const folder = join(app.getPath('userData'), 'meetings', meetingId)
  if (!existsSync(folder)) return {}
  return Object.fromEntries(readdirSync(folder).map((name) => [name, statSync(join(folder, name)).size]))
}

/**
 * End-to-end self-check, run by `npm run smoke`: one dictation and one short meeting through
 * the real audio capture and pipeline, first sending recordings as files and then streaming
 * (with live translation), a meeting whose other side is told apart into named speakers, a
 * Granola import and a copied link, reported as a single `SMOKE_RESULT {json}` line before
 * exiting. Not used in normal operation.
 *
 * `VOCALIS_SMOKE=keys` also exercises the paste keystroke and clipboard restore, which is only
 * appropriate on a throwaway display; `no-keys` leaves the result on the clipboard instead.
 */
export async function runSmokeTest(deps: SmokeDeps): Promise<void> {
  const withKeys = process.env.VOCALIS_SMOKE === 'keys'
  let result: Record<string, unknown>
  try {
    if (deps.pill.webContents.isLoading()) {
      await new Promise<void>((resolve) => deps.pill.webContents.once('did-finish-load', () => resolve()))
    }
    await sleep(300) // let the page subscribe to recorder commands
    const dictation = await dictate(deps, withKeys)
    const meeting = await meet(deps)
    // The same again with streaming: OpenAI as the provider, pointed at the driver's stand-in.
    deps.settings.update({ transcription: { provider: 'openai', streaming: 'auto' } })
    const streamedDictation = await dictate(deps, withKeys)
    const partialsBefore = deps.partials()
    // …with live translation into French on, answered by the driver's stand-in model.
    const streamedMeeting = { ...(await meet(deps, 'fr')), partials: deps.partials() - partialsBefore }
    // Speaker identification on: the other side is separated by the driver's stand-in for
    // OpenAI's speaker-labelling model, and the stand-in model suggests the names.
    deps.settings.update({ speakers: { separate: 'openai', suggestNames: true } })
    const separatedMeeting = await meet(deps)
    const granola = await importGranola(deps)
    const copied = await copyLinks(deps)
    result = { ok: true, dictation, meeting, streamedDictation, streamedMeeting, separatedMeeting, granola, copied }
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  console.log(`SMOKE_RESULT ${JSON.stringify(result)}`)
  app.exit(result.ok ? 0 : 1)
}
