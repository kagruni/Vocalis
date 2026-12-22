# How Vocalis is put together

The repository is an npm-workspaces monorepo: the logic every Vocalis app needs lives in a
shared core, and each app is a workspace of its own: the desktop app and the mobile app.

```
packages/core/           @undertone/core: pure TypeScript, no Node, Electron, React Native or DOM APIs
  src/types/               Settings, history, meetings, to-dos and the rest of the shared data model
  src/text/                Text rules: basic cleanup, replacements, snippets, paste formatting
  src/prompts/             Cleanup, command, polish, screen-question and translation prompts, and
                           the translation reply parser
  src/providers/           Speech-to-text, OpenAI-style chat and Claude clients (fetch is injectable)
  src/providers/stt/         One module per speech-to-text provider (models, key, file and live
                           transcription) and the registry that picks one from the settings
  src/audio/               WAV encoding, PCM buffering, the meeting ChannelChunker, 16→24 kHz
                           upsampling, the silence gate and pause splitter for streaming
  src/streaming/           Realtime transcription: the protocol, turn ordering, reconnect and
                           fallback, the dictation stream and its race against the file model
                           (the socket is passed in)
  src/meetings/            Notes prompt and parser, Ask prompts, Markdown export, speakers, audio
                           retention, file import, the Granola (CSV) and Otter (TXT) readers, and
                           the live translator (batching, context, ordering, retries)
  src/dictation/           The cleanup step of a dictation, shared with the mobile app
  src/keyboard/            How a phone keyboard picks a style from the field it types into
  src/speakers/            Speaker identification: the diarization client (streamed and not),
                           separating 20-minute parts with reference clips, the shutdown date,
                           live-name voting, name suggestions, merge/split/rename helpers, and
                           where to look for live names in each meeting app
  src/calendar/            Which calendar event is on now or starting soon
  src/calls/               Call detection: the call-app table, call links in titles and addresses,
                           sign-off phrases, calendar matching, the end-of-call vote, and the detector
  src/links/               Copied links: the privacy filter, page-title and link-text reading,
                           single-use link detection, picker ranking, retention, the label prompt
  src/style/               Writing style: preference scopes, rules from command mode, the voice
                           profile from samples, and the conversation formality check
  src/db/                  The SQLite schema (migrations) and full-text query helper
  src/appCategories.ts     Which kind of app is frontmost (personal, work, email)
  src/defaults.ts          Default settings, language list, presets
  tests/                   Unit tests for all of the above, plus a check that the core stays pure
apps/desktop/            The Electron app, which imports @undertone/core
  src/shared/              The IPC contract, desktop-only types, chord detection and key labels
  src/main/                Electron main process
    input/                   Global key hook, plus the client for the native macOS helper
    dictation/               The dictation state machine and the audio → text pipeline
    meetings/                Meeting recorder, Ask, kept audio, live translation, the Granola
                             and Otter imports and Granola detection
      speakers/                Speaker separation through OpenAI, the refine step after a meeting,
                               live names from the helper, and remembered voices
    calendar/                iCalendar parsing (time zones, repeating events) and the feed service
    calls/                   Who holds the microphone (pactl, the Windows record, the helper), window
                             titles, and the service that runs the detector
    audio/                   The bridge to the pill's microphone
    providers/               Picks providers and keys from settings; the SDK route to Claude; the
                             realtime socket (`ws`)
    output/                  Pasting into the focused app
    context/                 Which app is frontmost
    links/                   Clipboard watcher, link store, page-title lookups, the system shortcut
    style/                   Undo for a rule saved from command mode
    store/                   Settings (JSON), API keys (encrypted), the SQLite driver
    polish.ts                Rewriting text in place
    smoke.ts                 The in-app half of `npm run smoke`
  src/mcp/                 The stand-alone notes server for other AI tools
  src/preload/             The three-function bridge exposed to pages
  src/renderer/
    pill/                    The floating status pill; also owns the microphone and meeting capture
    hub/                     The main window, including the import menu and the speaker panel
    answer/                  The floating answer to a screen question
    links/                   The copied-link picker
    call/                    The "Meeting detected" card
  native/mac-helper/       Swift helper: Fn key, focused-text context, the chat read for style
                           detection, microphone users, call windows and live speaker names
  scripts/                 The smoke test and the icon generator
  tests/                   Unit tests for the app
apps/mobile/             The iPhone and Android app (Expo); see its README
site/                    The public website, a small Node server without dependencies
brand/                   The logo and icons, and the script that draws them
docs/                    The user guide, this page, live speaker rules and how releases work
```

The core is shipped as TypeScript source and bundled into each app at build time. Its own type
check runs with no platform typings at all, so reaching for `Buffer`, `fs` or `window` there fails
to compile, and a unit test rejects any import that is not another core file. Hosts supply what
the core cannot assume, such as `fetch`. Claude is reached through the core's `fetch` client when
a key is saved in Settings; with no saved key, the desktop app routes through the Anthropic SDK so
it can find credentials in the environment or an `ant` profile.

One dictation, start to finish:

1. The key hook reports raw key events; `ShortcutEngine` turns them into chord activations.
2. `DictationController` decides what that means (start, lock, switch mode, cancel) and asks the
   pill window to open the microphone.
3. The pill captures audio at 16 kHz through an AudioWorklet and streams PCM chunks to the main process.
   With streaming on, a realtime session was opened when the key went down; each chunk goes on to
   it (buffered until the session is ready), upsampled to 24 kHz. A long dictation is committed at
   pauses so its earlier parts are transcribed while you talk.
4. On release, the last turn is committed and the pipeline waits for the stream's transcript. If it
   is not back within 1.5 s, or the stream fails, the audio is also sent as a WAV file and the first
   answer wins (the history entry records which). Then cleanup (or the command) runs, and your
   replacements and snippets are applied.
5. `Paster` puts the text on the clipboard, presses paste, and always puts your clipboard back. On
   macOS the native helper writes it marked with the nspasteboard.org transient, concealed and
   auto-generated types, so clipboard history apps leave it out (Windows and Linux have no such
   convention; there only the restore applies). Dictated text never stays on the clipboard: if
   paste cannot be pressed, the pill says so and **Paste last transcript** (which remembers the
   last delivered text even with history off) types it once Accessibility is allowed.

One meeting:

1. `MeetingRecorder` asks the pill to capture two channels: the microphone and system audio.
2. With streaming, each channel has its own realtime session. `SpeechGate` passes on only speech
   plus 300 ms either side and commits a turn at each pause, timed from the app's own sample count.
   Partial text goes to the window as it arrives; each final is saved as a segment, in turn order,
   and a turn the stream loses is sent as a file instead. Without streaming, `ChannelChunker` cuts
   each channel into pieces of six to twelve seconds, preferring pauses, and each piece that
   contains speech is transcribed and appended to the transcript.
3. With a language picked, `MeetingTranslation` hands each saved segment to the core's
   `LiveTranslator`, which collects finals for 1.5 s and sends them to the cleanup model in one
   JSON request, with the three lines before as context and the glossary. Results are stored on the
   segments and sent to the window in the order the lines were said, whichever call returns first.
4. On stop, the rest is flushed and the last translations finish. With speaker identification
   on, `SpeakerRefiner` sends the other side's kept audio to the separator, replaces the live
   "Others" lines with the separated ones and names the voices; the notes wait for it for up to
   five minutes.
5. The transcript (with names, where known), your own notes and the glossary go to the model,
   which returns a title, the notes and the action items.

## Tests

- `npm test` runs the unit tests of every workspace. One test per core file checks that the core
  stays free of platform APIs.
- `npm run smoke` drives a real Electron instance with a synthetic microphone against local
  stand-ins for the model services: dictations and meetings sent as files and streamed, live
  translation, speaker separation, a Granola import and copied links.

The model clients are tested against stand-ins that check the shape of each request, so the tests
need no API keys and cost nothing to run.
