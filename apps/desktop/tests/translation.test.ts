import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SAMPLE_RATE } from '@undertone/core/audio'
import { MIGRATIONS } from '@undertone/core/db'
import { defaultSettings } from '@undertone/core/defaults'
import { buildMeetingChatSystem, meetingToMarkdown, type SegmentTranslation } from '@undertone/core/meetings'
import type { Prompt } from '@undertone/core/prompts'
import type { LanguageModel } from '@undertone/core/providers'
import type { MeetingCaptureCommand } from '@shared/types'
import type { MeetingSegment, Speaker } from '@undertone/core/types'
import { MeetingRecorder } from '../src/main/meetings/recorder'
import { MeetingTranslation } from '../src/main/meetings/translator'
import { Database } from '../src/main/store/database'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-translation-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('upgrading a database to hold translations', () => {
  it('adds the columns to a database from before, keeping its transcripts', () => {
    const path = join(dir, 'old.sqlite')
    const old = new DatabaseSync(path)
    old.exec('BEGIN')
    for (const step of MIGRATIONS.slice(0, 6)) old.exec(step)
    old.exec(`INSERT INTO meetings (id, title, started_at, status) VALUES ('m1', 'Before', 1, 'ready')`)
    old.exec(`INSERT INTO meeting_segments (meeting_id, speaker, start_ms, end_ms, text) VALUES ('m1', 'others', 0, 10, 'Bonjour')`)
    old.exec('COMMIT')
    old.exec('PRAGMA user_version = 6')
    old.close()

    const db = new Database(path)
    // Untouched lines look exactly as they did.
    expect(db.listSegments('m1')).toEqual([{ id: 1, speaker: 'others', startMs: 0, endMs: 10, text: 'Bonjour', speakerId: null }])
    expect(db.setSegmentTranslation(1, { translation: 'Hello', translationLanguage: 'en', sourceLanguage: 'fr' })).toBe(true)
    expect(db.setSegmentTranslation(99, { translation: 'x', translationLanguage: 'en', sourceLanguage: null })).toBe(false)
    expect(db.listSegments('m1')[0]).toMatchObject({ text: 'Bonjour', translation: 'Hello', translationLanguage: 'en', sourceLanguage: 'fr' })
    db.close()

    const reopened = new DatabaseSync(path)
    expect((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length)
    reopened.close()
  }, 20_000)
})

const seconds = (count: number): number => Math.round(count * SAMPLE_RATE)

/** A recorder transcribing recorded pieces (no streaming), with live translation wired as the app does. */
function harness(options: { model?: boolean } = {}) {
  const db = new Database(':memory:')
  const commands: MeetingCaptureCommand[] = []
  const translated: SegmentTranslation[] = []
  const prompts: Prompt[] = []
  // Heard in the order pieces are transcribed: at stop, the microphone's piece goes first.
  const heard = ['Bonjour à tous.', 'On commence ?']
  let calls = 0
  const model: LanguageModel = {
    label: 'stand-in',
    complete: async (prompt) => {
      prompts.push(prompt)
      if (!prompt.user.trimStart().startsWith('{')) return '<title>Sync</title>\n<notes>\nNotes.\n</notes>\n<action_items>\n</action_items>'
      const request = JSON.parse(prompt.user) as { lines: { id: number; text: string }[] }
      return JSON.stringify({
        lines: request.lines.map((line) => ({
          id: line.id,
          original: line.text.split(/\s+/).slice(0, 3).join(' '),
          text: `EN: ${line.text}`,
          sourceLanguage: 'fr',
          alreadyInTarget: false,
        })),
      })
    },
    chat: async () => '',
  }
  const languageModel = (): LanguageModel | null => (options.model === false ? null : model)
  const translation = new MeetingTranslation({
    db,
    languageModel,
    vocabulary: () => ['Vocalis'],
    onTranslated: (_meetingId, result) => translated.push(result),
    windowMs: 10,
  })
  const recorder = new MeetingRecorder({
    db,
    translation,
    send: (command) => {
      commands.push(command)
      return true
    },
    settings: () => defaultSettings('linux'),
    transcribe: async () => ({ text: heard[calls++ % heard.length]!, language: 'fr' }),
    languageModel,
    vocabulary: () => ['Vocalis'],
    currentEvent: () => null,
    findEvent: () => null,
    onState: () => {},
    onSegment: () => {},
    onChanged: () => {},
    onTodosChanged: () => {},
  })
  let meetingId = ''
  return {
    db,
    recorder,
    translated,
    prompts,
    begin: async () => {
      const starting = recorder.start()
      meetingId = (commands.at(-1) as { meetingId: string }).meetingId
      recorder.handleEvent({ type: 'started', meetingId, systemAudio: true, warning: null })
      await starting
      return meetingId
    },
    speak: (speaker: Speaker, durationSeconds: number) => {
      const pcm = new Int16Array(seconds(durationSeconds)).fill(Math.round(0.3 * 32767))
      recorder.handleEvent({ type: 'chunk', meetingId, channel: speaker, pcm: pcm.buffer as ArrayBuffer })
    },
    end: async () => {
      const stopping = recorder.stop()
      recorder.handleEvent({ type: 'stopped', meetingId })
      await stopping
    },
  }
}

describe('live translation of a recorded meeting', () => {
  it('translates finished lines into the chosen language and stores them with the originals', async () => {
    const t = harness()
    const id = await t.begin()
    expect(t.recorder.setTranslation(id, 'en')).toMatchObject({ status: 'recording', translateTo: 'en' })
    t.speak('me', 2)
    t.speak('others', 2)
    await t.end()

    const detail = t.db.getMeetingDetail(id)!
    expect(detail.segments.map((segment) => [segment.text, segment.translation, segment.sourceLanguage, segment.translationLanguage])).toEqual([
      ['Bonjour à tous.', 'EN: Bonjour à tous.', 'fr', 'en'],
      ['On commence ?', 'EN: On commence ?', 'fr', 'en'],
    ])
    expect(t.translated.map((result) => result.segmentId)).toEqual(detail.segments.map((segment) => segment.id))
    const translationPrompt = t.prompts.find((prompt) => prompt.user.trimStart().startsWith('{'))!
    // Dictionary terms the lines do not mention stay at home.
    expect(JSON.parse(translationPrompt.user)).toMatchObject({ targetLanguage: 'English (en)', glossary: [] })
    expect(t.recorder.getState()).toMatchObject({ status: 'idle' })
    expect(t.recorder.getState().translateTo).toBeUndefined()

    // Notes, Ask and the notes server read the original words; the Markdown export carries both.
    const notesPrompt = t.prompts.find((prompt) => prompt.user.includes('<transcript>'))!
    expect(notesPrompt.user).toContain('Me: Bonjour à tous.')
    expect(notesPrompt.user).not.toContain('EN:')
    expect(buildMeetingChatSystem(detail)).not.toContain('EN:')
    expect(meetingToMarkdown(detail)).toContain('Others: On commence ?\n> *English from French:* EN: On commence ?')
    t.db.close()
  })

  it('translates nothing until asked, and stops when turned off', async () => {
    const t = harness()
    const id = await t.begin()
    t.speak('others', 2)
    await new Promise((resolve) => setTimeout(resolve, 50))
    t.recorder.setTranslation(id, 'de')
    expect(t.recorder.setTranslation(id, null).translateTo).toBeNull()
    t.speak('me', 2)
    await t.end()
    expect(t.translated).toEqual([])
    expect(t.db.getMeetingDetail(id)!.segments.every((segment) => segment.translationLanguage === undefined)).toBe(true)
    t.db.close()
  })

  it('shows a pause in the recording state until the language is chosen again', async () => {
    const t = harness()
    const id = await t.begin()
    t.recorder.setTranslation(id, 'en')
    t.recorder.translationPaused('other meeting', 'ignored')
    expect(t.recorder.getState().translationPaused).toBeNull()
    t.recorder.translationPaused(id, 'Translation paused after 3 failed attempts in a row (401).')
    expect(t.recorder.getState()).toMatchObject({ translateTo: 'en', translationPaused: 'Translation paused after 3 failed attempts in a row (401).' })
    expect(t.recorder.setTranslation(id, 'en')).toMatchObject({ translateTo: 'en', translationPaused: null })
    // Not while translation is off.
    t.recorder.setTranslation(id, null)
    t.recorder.translationPaused(id, 'late')
    expect(t.recorder.getState().translationPaused).toBeNull()
    await t.end()
    t.db.close()
  })

  it('refuses outside a recording, for unknown languages, and without a text model', async () => {
    const t = harness()
    expect(() => t.recorder.setTranslation('nope', 'en')).toThrow(/only available while recording/)
    const id = await t.begin()
    expect(() => t.recorder.setTranslation(id, 'xx')).toThrow(/Unknown language/)
    expect(t.recorder.getState().translateTo).toBeUndefined()
    await t.end()
    expect(() => t.recorder.setTranslation(id, 'en')).toThrow(/only available while recording/)
    t.db.close()

    const noModel = harness({ model: false })
    const other = await noModel.begin()
    expect(() => noModel.recorder.setTranslation(other, 'en')).toThrow(/cleanup model/)
    await noModel.end()
    noModel.db.close()
  })
})

describe('MeetingTranslation', () => {
  it('pauses after repeated failures, telling the recorder once, and marks lines still under way unavailable at the end', async () => {
    const stored: SegmentTranslation[] = []
    const paused: [string, string][] = []
    const model: LanguageModel = {
      label: 'stand-in',
      complete: async () => {
        throw new Error('401 Unauthorized')
      },
      chat: async () => '',
    }
    const translation = new MeetingTranslation({
      db: { setSegmentTranslation: () => true },
      languageModel: () => model,
      vocabulary: () => [],
      onTranslated: (_meetingId, result) => stored.push(result),
      onPaused: (meetingId, message) => paused.push([meetingId, message]),
      windowMs: 5,
    })
    translation.setLanguage('m1', 'en')
    const segment = (id: number): MeetingSegment => ({ id, speaker: 'others', startMs: id, endMs: id + 1, text: `Bonjour ${id}` })
    for (let id = 1; id <= 4; id++) {
      translation.segment('m1', segment(id))
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await translation.finish('m1')
    expect(paused).toEqual([['m1', 'Translation paused after 3 failed attempts in a row (401 Unauthorized). New lines are shown as said.']])
    // Lines 1–3 failed; line 4 came after the pause and was never sent.
    expect(stored.map((result) => [result.segmentId, result.translation, result.sourceLanguage])).toEqual([
      [1, null, null],
      [2, null, null],
      [3, null, null],
    ])
  })
})
