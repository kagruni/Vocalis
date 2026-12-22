#!/usr/bin/env node
// End-to-end check of a built app (`npm run smoke`): launches Electron with a synthetic
// microphone and stand-in model servers, lets it take one dictation and one short meeting,
// first sending recordings as files and then streaming them to a stand-in for OpenAI's realtime
// socket (the streamed meeting translated live), then a meeting whose other side a stand-in for
// OpenAI's speaker-labelling model tells apart, a Granola import, and a copied link whose title
// comes from a stand-in web page. It verifies what came out the other end. No real microphone,
// network or API key is used.
//
// On a headless Linux machine it runs inside its own virtual display and also exercises the
// paste keystroke. On a desktop session it does not send keystrokes, so nothing is typed into
// your apps; the test sentence is left on the clipboard instead.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electron = createRequire(import.meta.url)('electron')

const HEARD = 'um so hello from the smoke test'
/** What the realtime stand-in hears, so the streamed run can be told apart from the file run. */
const STREAMED = 'so hello from the live stream'
const SMOKE_KEY = 'sk-smoke-test'
/** How the stand-in model marks a line it "translated" into French. */
const TRANSLATED_PREFIX = '[fr] '
const CLEANED = 'Hello from the smoke test.'
const MEETING_NOTES = `<title>Roadmap check-in</title>
<notes>
The roadmap is on track for the smoke test.

## Decisions
- Keep the current roadmap
</notes>
<action_items>
- Me: send the roadmap summary
- Unassigned: book the next check-in
</action_items>`

/** A tone loud enough to clear the app's silence gate, as the 48 kHz WAV Chromium's fake microphone plays. */
function toneWav(seconds) {
  const rate = 48_000
  const samples = rate * seconds
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) {
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 330 * i) / rate) * 0.35 * 32767), 44 + i * 2)
  }
  return wav
}

/** What the stand-in for the speaker-labelling model hears on the other side: two people. */
const SEPARATED = [
  { speaker: 'A', start: 0.2, end: 1.4, text: 'Priya here, the roadmap is ready.' },
  { speaker: 'B', start: 1.6, end: 2.8, text: 'Sam speaking, the budget is fine.' },
]
const SUGGESTED = { speakers: [{ label: 'Speaker 1', name: 'Priya Patel', evidence: 'Priya here' }, { label: 'Speaker 2', name: 'Sam Okoro', evidence: 'Sam speaking' }] }

/** A Granola CSV export: one meeting, plus a row without a date that is reported as skipped. */
const GRANOLA_CSV = [
  'document_id,document_title,workspace_name,document_created,summary,notes,transcript',
  'smoke-001,Atlas launch review,Acme,2026-11-30T15:00:00.000Z,"We agreed to launch Atlas in January.',
  '',
  '---',
  'Chat with meeting transcript: https://notes.granola.ai/d/smoke-001","ask Priya about the budget","Me: Shall we start with Atlas?',
  'Them: Yes, January works for us."',
  'smoke-002,Row with a bad date,Acme,sometime last week,x,,',
  '',
].join('\r\n')

/** The stand-in web page a copied link points at (any `*.example.test` name leads here). */
const PAGE_PATH = '/smoke/launch-notes'
const PAGE_TITLE = 'Atlas launch notes'

const seen = { transcriptions: [], completions: [], sessions: [], translations: [], diarizations: [], suggestions: [], pages: [] }

const server = createServer((req, res) => {
  if (/\.example\.test(:\d+)?$/i.test(req.headers.host ?? '')) {
    // The page behind the copied link, reached through the app's smoke-only resolver.
    seen.pages.push({ host: req.headers.host, path: req.url, agent: req.headers['user-agent'] })
    res.writeHead(req.url === PAGE_PATH ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(req.url === PAGE_PATH ? `<html><head><title>Fallback</title><meta property="og:title" content="${PAGE_TITLE}"></head></html>` : '<title>Not Found</title>')
    return
  }
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const reply = (payload) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (req.url === '/v1/audio/transcriptions' && body.includes('gpt-4o-transcribe-diarize')) {
      // Speaker separation: answered as a stream of segments, as the real service does.
      const text = body.toString('latin1')
      seen.diarizations.push({
        format: /name="response_format"\r\n\r\n([^\r]*)/.exec(text)?.[1],
        chunking: /name="chunking_strategy"\r\n\r\n([^\r]*)/.exec(text)?.[1],
        stream: /name="stream"\r\n\r\n([^\r]*)/.exec(text)?.[1],
        webm: body.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
        filename: /filename="([^"]*)"/.exec(text)?.[1],
      })
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [index, segment] of SEPARATED.entries()) {
        res.write(`data: ${JSON.stringify({ type: 'transcript.text.segment', id: `seg_${index}`, ...segment })}\n\n`)
      }
      res.end(`data: ${JSON.stringify({ type: 'transcript.text.done', text: '' })}\n\n`)
      return
    }
    if (req.url === '/v1/audio/transcriptions') {
      const riff = body.indexOf('RIFF')
      seen.transcriptions.push({
        audioBytes: riff === -1 ? 0 : body.length - riff,
        sampleRate: riff === -1 ? 0 : body.readUInt32LE(riff + 24),
      })
      reply({ text: HEARD, language: 'en' })
    } else if (req.url === '/v1/chat/completions') {
      const request = JSON.parse(body.toString())
      // The same endpoint serves every job; the system prompt says which one this is.
      const system = request.messages?.[0]?.content ?? ''
      if (system.includes('translate a live meeting transcript')) {
        seen.translations.push(request)
        const asked = JSON.parse(request.messages?.[1]?.content ?? '{}')
        const lines = (asked.lines ?? []).map((line) => ({
          id: line.id,
          original: line.text.split(/\s+/).slice(0, 3).join(' '),
          text: `${TRANSLATED_PREFIX}${line.text}`,
          sourceLanguage: 'en',
          alreadyInTarget: false,
        }))
        reply({ choices: [{ message: { content: JSON.stringify({ lines }) } }] })
        return
      }
      if (system.includes('who is speaking in a meeting transcript')) {
        seen.suggestions.push(request)
        reply({ choices: [{ message: { content: JSON.stringify(SUGGESTED) } }] })
        return
      }
      seen.completions.push(request)
      const forMeeting = system.includes('notes for a meeting')
      reply({ choices: [{ message: { content: forMeeting ? MEETING_NOTES : CLEANED } }] })
    } else {
      res.writeHead(404).end()
    }
  })
})
// A stand-in for the realtime transcription socket: it streams a few words back while audio
// arrives (before the turn is committed, as the live model does), then the final on commit.
const sockets = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
  if (!req.url?.startsWith('/v1/realtime?intent=transcription') || req.headers.authorization !== `Bearer ${SMOKE_KEY}`) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    return
  }
  sockets.handleUpgrade(req, socket, head, (ws) => {
    const session = { config: null, appendedSamples: 0, commits: 0, deltas: 0 }
    seen.sessions.push(session)
    const words = STREAMED.split(' ')
    let item = null
    let itemSamples = 0
    let items = 0
    const send = (event) => ws.send(JSON.stringify(event))
    send({ type: 'session.created', session: {} })
    ws.on('message', (data) => {
      const event = JSON.parse(data.toString())
      if (event.type === 'session.update') {
        session.config = event.session
        send({ type: 'session.updated', session: event.session })
      } else if (event.type === 'input_audio_buffer.append') {
        const samples = Buffer.from(event.audio, 'base64').length / 2
        session.appendedSamples += samples
        item ??= `item_${++items}`
        itemSamples += samples
        // A word for every half second of audio at 24 kHz.
        const due = Math.min(words.length, Math.floor(itemSamples / 12_000))
        while (session.deltas < due) {
          send({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, content_index: 0, delta: `${session.deltas ? ' ' : ''}${words[session.deltas]}` })
          session.deltas++
        }
      } else if (event.type === 'input_audio_buffer.commit') {
        const committed = item ?? `item_${++items}`
        session.commits++
        item = null
        itemSamples = 0
        send({ type: 'input_audio_buffer.committed', item_id: committed, previous_item_id: null })
        setTimeout(() => {
          send({ type: 'conversation.item.input_audio_transcription.completed', item_id: committed, content_index: 0, transcript: STREAMED })
        }, 150)
      }
    })
  })
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
const copiedLink = `http://news.example.test:${server.address().port}${PAGE_PATH}`

const userData = mkdtempSync(join(tmpdir(), 'vocalis-smoke-'))
const tone = join(userData, 'tone.wav')
writeFileSync(tone, toneWav(6))
const granolaExport = join(userData, 'granola-export.csv')
writeFileSync(granolaExport, GRANOLA_CSV)
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({
    onboardingCompleted: true,
    audio: { sounds: false },
    transcription: { provider: 'custom', baseUrl, model: 'stub-speech' },
    cleanup: { enabled: true, provider: 'openai-compatible', baseUrl, model: 'stub-cleanup' },
    // The synthetic microphone stands in for the other side of the call as well.
    meetings: { systemAudio: 'device', systemDeviceId: null },
    // Off for the first two meetings; the run switches it on for the third.
    speakers: { separate: 'off' },
  }),
)

const args = [
  root,
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${tone}`,
]
// Chromium's sandbox needs a setuid helper that an unprivileged checkout does not have. macOS's
// fake-audio device also cannot read the temporary fixture through the app sandbox.
if (process.platform === 'linux' || process.platform === 'darwin') args.push('--no-sandbox')
const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
const [command, commandArgs] = headless ? ['xvfb-run', ['-a', electron, ...args]] : [electron, args]

const child = spawn(command, commandArgs, {
  env: {
    ...process.env,
    VOCALIS_SMOKE: headless ? 'keys' : 'no-keys',
    VOCALIS_USER_DATA: userData,
    VOCALIS_SMOKE_GRANOLA: granolaExport,
    VOCALIS_SMOKE_LINK: copiedLink,
    // Used once the run switches the provider to OpenAI; it only ever reaches the stand-in.
    OPENAI_API_KEY: SMOKE_KEY,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => (output += chunk))
child.stderr.on('data', (chunk) => (output += chunk))
const timeout = setTimeout(() => child.kill('SIGKILL'), 360_000)
const exitCode = await new Promise((done) => child.on('exit', done))
clearTimeout(timeout)
sockets.close()
server.close()
rmSync(userData, { recursive: true, force: true })

const line = output.split('\n').find((candidate) => candidate.startsWith('SMOKE_RESULT '))
const result = line ? JSON.parse(line.slice('SMOKE_RESULT '.length)) : null

const failures = []
const expect = (condition, message) => {
  if (!condition) failures.push(message)
}
expect(result, 'the app never reported a result')
expect(!result || result.ok, `the run did not complete: ${result?.error ?? 'unknown'}`)

const history = result?.dictation?.history
const meeting = result?.meeting
const streamedHistory = result?.streamedDictation?.history
const streamedMeeting = result?.streamedMeeting
const separatedMeeting = result?.separatedMeeting
const granola = result?.granola
const copied = result?.copied
if (result?.ok) {
  // Dictation
  expect(history?.rawText === HEARD, `raw transcript was ${JSON.stringify(history?.rawText)}`)
  expect(history?.text === CLEANED, `final text was ${JSON.stringify(history?.text)}`)
  // The driver holds the key for 2 s; the fake capture device delivers 0.7–1.7 s of that on a
  // loaded machine, so this only checks that audio really flowed.
  expect(history?.durationMs >= 500, `recorded only ${history?.durationMs} ms of audio`)
  // Dictated text never stays on the clipboard, whether or not it could be pasted.
  expect(result.dictation.clipboardRestored !== false, 'the clipboard was not put back after pasting')

  // Meeting
  expect(meeting?.recordingState?.status === 'recording', `meeting state while recording was ${meeting?.recordingState?.status}`)
  expect(meeting?.recordingState?.systemAudio === true, `the second channel did not open: ${meeting?.recordingState?.message}`)
  expect(meeting?.status === 'ready', `meeting ended as ${meeting?.status}: ${meeting?.error}`)
  expect(JSON.stringify(meeting?.speakers) === '["me","others"]', `transcript speakers were ${JSON.stringify(meeting?.speakers)}`)
  expect(meeting?.title === 'Roadmap check-in', `meeting title was ${JSON.stringify(meeting?.title)}`)
  expect(meeting?.summary?.includes('roadmap is on track'), `meeting notes were ${JSON.stringify(meeting?.summary)}`)
  expect(
    JSON.stringify(meeting?.todos?.map((todo) => todo.text).sort()) === '["book the next check-in","send the roadmap summary"]',
    `action items were ${JSON.stringify(meeting?.todos)}`,
  )
  expect(meeting?.todos?.some((todo) => todo.owner === 'Me'), 'no action item was assigned to the recorder')
  expect(meeting?.searchable === true, 'the meeting could not be found by a word from its notes')
  // Its audio is kept: each channel compressed, plus the raw spool (16 kHz, 16-bit, about 4 s).
  const audio = meeting?.audioFiles ?? {}
  for (const channel of ['me', 'others']) {
    expect(audio[`${channel}-0.webm`] > 1000, `no compressed audio was kept for ${channel}: ${JSON.stringify(audio)}`)
    expect(audio[`${channel}.pcm`] > 16_000 * 2, `no raw audio was kept for ${channel}: ${JSON.stringify(audio)}`)
  }
  expect(meeting?.webmPlayable === true, 'a kept audio file does not start with a WebM header')
  expect(history?.transcribedBy === 'file', `the file run was transcribed by ${history?.transcribedBy}`)

  // Streamed dictation: the transcript comes from the socket, and the file model is not needed.
  expect(streamedHistory?.rawText === STREAMED, `streamed raw transcript was ${JSON.stringify(streamedHistory?.rawText)}`)
  expect(streamedHistory?.text === CLEANED, `streamed final text was ${JSON.stringify(streamedHistory?.text)}`)
  expect(streamedHistory?.transcribedBy === 'stream', `the streamed dictation was transcribed by ${streamedHistory?.transcribedBy}`)
  const dictationSession = seen.sessions[0]
  expect(dictationSession?.config?.type === 'transcription', 'the dictation socket was not set up as a transcription session')
  expect(dictationSession?.config?.audio?.input?.format?.rate === 24_000, 'the socket was not told the audio is 24 kHz')
  expect(dictationSession?.config?.audio?.input?.turn_detection === null, 'server turn detection was not switched off')
  expect(dictationSession?.config?.audio?.input?.transcription?.model === 'gpt-live-transcribe', 'the live model was not used')
  expect(dictationSession?.commits === 1, `the dictation committed ${dictationSession?.commits} times`)
  // 24 kHz on the socket: one and a half times the 16 kHz samples recorded.
  const ratio = dictationSession?.appendedSamples / ((streamedHistory?.durationMs ?? 0) * 16)
  expect(ratio > 1.4 && ratio < 1.6, `the streamed audio was not upsampled to 24 kHz (ratio ${ratio})`)

  // Streamed meeting: one socket per channel, a live transcript while recording, finals saved.
  expect(streamedMeeting?.status === 'ready', `streamed meeting ended as ${streamedMeeting?.status}: ${streamedMeeting?.error}`)
  expect(JSON.stringify(streamedMeeting?.speakers) === '["me","others"]', `streamed transcript speakers were ${JSON.stringify(streamedMeeting?.speakers)}`)
  expect(JSON.stringify(streamedMeeting?.texts) === JSON.stringify([STREAMED]), `streamed segments were ${JSON.stringify(streamedMeeting?.texts)}`)
  expect(streamedMeeting?.partials > 0, 'no live transcript reached the windows while recording')
  // Dictation, then two channels for each of the two streamed meetings.
  expect(seen.sessions.length === 5, `expected five realtime sessions (dictation, two channels per streamed meeting), saw ${seen.sessions.length}`)

  // Live translation was on for the streamed meeting: every final line came back translated.
  expect(seen.translations.length > 0, 'no translation request reached the model')
  const asked = JSON.parse(seen.translations[0]?.messages?.[1]?.content ?? '{}')
  expect(asked.targetLanguage === 'French (fr)', `translation target was ${JSON.stringify(asked.targetLanguage)}`)
  expect(
    streamedMeeting?.translations?.length > 0 &&
      streamedMeeting.translations.every(
        (entry) => entry.translation === `${TRANSLATED_PREFIX}${STREAMED}` && entry.translationLanguage === 'fr' && entry.sourceLanguage === 'en',
      ),
    `streamed segments were not translated: ${JSON.stringify(streamedMeeting?.translations)}`,
  )
  // The file-transcribed meeting had translation off.
  expect(meeting?.translations?.every((entry) => entry.translationLanguage === null), 'the first meeting was translated without being asked')

  // Speaker identification: the other side's kept audio went to the speaker-labelling stand-in,
  // which heard two people; their lines replaced the live ones, named from the stand-in model's
  // suggestions, and the notes were written with the names.
  expect(separatedMeeting?.status === 'ready', `separated meeting ended as ${separatedMeeting?.status}: ${separatedMeeting?.error}`)
  expect(separatedMeeting?.speakerStatus === 'done', `speakers were not identified: ${separatedMeeting?.speakerStatus} ${separatedMeeting?.speakerMessage}`)
  expect(seen.diarizations.length === 1, `expected one separation request (one 20-minute part), saw ${seen.diarizations.length}`)
  const diarization = seen.diarizations[0]
  expect(
    diarization?.format === 'diarized_json' && diarization?.chunking === 'auto' && diarization?.stream === 'true',
    `the separation request was ${JSON.stringify(diarization)}`,
  )
  expect(diarization?.webm && diarization?.filename === 'others-0.webm', `the other side's kept audio was not uploaded: ${JSON.stringify(diarization)}`)
  expect(
    JSON.stringify(separatedMeeting?.voices) ===
      JSON.stringify([
        // Suggestions stay labels until confirmed, so they add no one to People.
        { label: 'Priya Patel', name: 'Priya Patel', source: 'suggested' },
        { label: 'Sam Okoro', name: 'Sam Okoro', source: 'suggested' },
      ]),
    `the voices were ${JSON.stringify(separatedMeeting?.voices)}`,
  )
  expect(
    JSON.stringify(separatedMeeting?.othersLines) ===
      JSON.stringify(SEPARATED.map((segment, index) => ({ text: segment.text, name: index === 0 ? 'Priya Patel' : 'Sam Okoro' }))),
    `the other side's lines were ${JSON.stringify(separatedMeeting?.othersLines)}`,
  )
  expect(seen.suggestions.length === 1, `expected one name suggestion request, saw ${seen.suggestions.length}`)
  expect(
    seen.suggestions[0]?.messages?.[1]?.content?.includes('Speaker 1: Priya here, the roadmap is ready.'),
    'the suggestion request did not carry the separated transcript',
  )
  const separatedNotes = seen.completions[4]?.messages?.[1]?.content ?? ''
  expect(separatedNotes.includes('Speakers named in the transcript: Priya Patel, Sam Okoro'), 'the notes request did not name the speakers')
  expect(separatedNotes.includes('Sam Okoro: Sam speaking, the budget is fine.'), 'the notes request did not carry the named transcript')
  // The raw spool was only kept for this, and goes once it is done; the compressed audio stays.
  const separatedAudio = separatedMeeting?.audioFiles ?? {}
  expect(!Object.keys(separatedAudio).some((name) => name.endsWith('.pcm')), `the raw spool was kept: ${JSON.stringify(separatedAudio)}`)
  expect(separatedAudio['others-0.webm'] > 1000, `the compressed audio was not kept: ${JSON.stringify(separatedAudio)}`)
  // With separation off, the earlier meetings kept Me and Others.
  expect(meeting?.speakerStatus === null && streamedMeeting?.speakerStatus === null, 'speakers were identified while switched off')

  // Granola import: one meeting with its notes, your own notes and both sides of the transcript;
  // the row without a date reported; importing again adds nothing.
  expect(
    granola?.first?.imported === 1 && granola?.first?.existing === 0 && granola?.first?.skipped?.[0]?.reason === 'no-date',
    `the first Granola import was ${JSON.stringify(granola?.first)}`,
  )
  expect(granola?.again?.imported === 0 && granola?.again?.existing === 1, `importing again gave ${JSON.stringify(granola?.again)}`)
  expect(granola?.title === 'Atlas launch review' && granola?.importSource === 'granola', `the imported meeting was ${JSON.stringify(granola?.title)} from ${granola?.importSource}`)
  expect(granola?.summary === 'We agreed to launch Atlas in January.', `the imported notes were ${JSON.stringify(granola?.summary)} (the Granola link should be gone)`)
  expect(granola?.userNotes === 'ask Priya about the budget', `the imported own notes were ${JSON.stringify(granola?.userNotes)}`)
  expect(
    JSON.stringify(granola?.lines) ===
      JSON.stringify([
        { speaker: 'me', text: 'Shall we start with Atlas?' },
        { speaker: 'others', text: 'Yes, January works for us.' },
      ]),
    `the imported transcript was ${JSON.stringify(granola?.lines)}`,
  )
  expect(granola?.searchable === true, 'the imported meeting could not be found by a word from it')

  // Copied link: kept with the title read from the stand-in page; the one with a token was not.
  expect(copied?.link?.url === copiedLink, `the copied link was stored as ${JSON.stringify(copied?.link?.url)}`)
  expect(
    copied?.link?.title === PAGE_TITLE && copied?.link?.titleSource === 'page' && copied?.link?.lookupStatus === 'done',
    `the copied link's title was ${JSON.stringify(copied?.link)}`,
  )
  expect(copied?.link?.copyCount === 1, `the copied link was counted ${copied?.link?.copyCount} times`)
  expect(!copied?.stored?.some((url) => url.includes('token')), `a link with a token was kept: ${JSON.stringify(copied?.stored)}`)
  expect(
    seen.pages.length === 1 && seen.pages[0].path === PAGE_PATH && !/vocalis|electron/i.test(seen.pages[0].agent ?? ''),
    `the stand-in page was fetched as ${JSON.stringify(seen.pages)}`,
  )
}
// One upload for the dictation, then one per channel for the meeting; none while streaming.
expect(seen.transcriptions.length === 3, `expected three transcription requests, saw ${seen.transcriptions.length}`)
expect(seen.transcriptions.every((request) => request.sampleRate === 16_000), 'not all uploaded audio was 16 kHz')
expect(seen.transcriptions[0]?.audioBytes > 16_000 * 2, 'uploaded dictation audio was shorter than a second')
expect(seen.completions.length === 5, `expected a cleanup and a notes request per run, and notes for the third meeting, saw ${seen.completions.length}`)
expect(
  seen.completions[0]?.messages?.[1]?.content?.includes(`<transcript>\n${HEARD}\n</transcript>`),
  'the cleanup request did not carry the transcript',
)
expect(
  /\[00:0\d\] Me: .*\n\[00:0\d\] Others: /.test(seen.completions[1]?.messages?.[1]?.content ?? ''),
  'the notes request did not carry a transcript of both speakers',
)
expect(
  seen.completions[2]?.messages?.[1]?.content?.includes(`<transcript>\n${STREAMED}\n</transcript>`),
  'the streamed cleanup request did not carry the streamed transcript',
)

if (failures.length > 0) {
  console.error(`Smoke test failed (exit code ${exitCode}):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  console.error('\n--- app output ---\n' + output.trim())
  process.exit(1)
}
console.log(
  `Smoke test passed.\n` +
    `  Dictation: recorded ${history.durationMs} ms, heard ${JSON.stringify(history.rawText)}, delivered ${JSON.stringify(history.text)} ` +
    `(${history.status}${history.status === 'pasted' ? ', clipboard restored' : ''}).\n` +
    `  Meeting: ${meeting.segments} transcript segments from ${meeting.speakers.join(' + ')}, titled ${JSON.stringify(meeting.title)}, ` +
    `${meeting.todos.length} action items, searchable.\n` +
    `  Meeting audio kept: ${Object.entries(meeting.audioFiles)
      .map(([name, bytes]) => `${name} ${Math.round(bytes / 1024)} KB`)
      .join(', ')}.\n` +
    `  Streamed dictation: heard ${JSON.stringify(streamedHistory.rawText)} over the socket (${seen.sessions[0].appendedSamples} samples at 24 kHz), ` +
    `delivered ${JSON.stringify(streamedHistory.text)}.\n` +
    `  Streamed meeting: ${streamedMeeting.segments} segments from ${streamedMeeting.speakers.join(' + ')}, ${streamedMeeting.partials} live updates, ` +
    `${seen.sessions.slice(1, 3).map((session) => session.commits).join(" + ")} commits, ` +
    `translated into French in ${seen.translations.length} model call(s).\n` +
    `  Separated meeting: the other side split into ${separatedMeeting.voices.map((voice) => `${voice.label} = ${voice.name}`).join(', ')} ` +
    `(${seen.diarizations.length} streamed request to the speaker stand-in, names suggested by the stand-in model).\n` +
    `  Granola import: ${JSON.stringify(granola.title)} with ${granola.lines.length} transcript lines; the dateless row skipped; ` +
    `imported again, ${granola.again.existing} already there.\n` +
    `  Copied link: ${copied.link.url} kept as ${JSON.stringify(copied.link.title)} from the stand-in page; the link with a token dropped.`,
)
