# Using Vocalis on the desktop

How each feature behaves, what it sends where, and what it does not do.

## Shortcuts


| | macOS | Windows / Linux |
|---|---|---|
| Dictate (hold) | Right ⌥ | Ctrl + Win |
| Hands-free | double-tap Dictate | double-tap Dictate |
| Command mode (hold) | Right ⌥ + Right ⌘ | Ctrl + Win + Alt |
| Polish | ⌃ + Right ⌥ | Ctrl + Win + Shift |
| Ask about the screen (hold) | Right ⌥ + ⌘ | not set |
| Meeting notes on / off (press and release) | Right ⌥ + Right ⇧ | Ctrl + Alt + Shift |
| Paste last transcript | ⌃ ⌘ V | Ctrl + Shift + Alt + V |
| Copied links | ⌥ K | Alt + K |
| Cancel | Esc | Esc |

All of them can be changed in Settings.

## Copied links

While **Settings → Copied links → Keep copied links** is on, the clipboard is checked twice a second
for a web link (Electron reports no clipboard changes, so it has to look; while the clipboard holds
over a megabyte of text, only every five seconds). Copies made during a dictation and the app's own
pastes are ignored, and so is anything a password manager marks as secret (the `nspasteboard.org`
concealed and transient types on macOS, Windows' clipboard-monitor exclusion, KDE's password hint
on Linux; the KDE hint has been checked under X11, not under Wayland). Links with credentials or
secret-looking query keys (`token`, `key`, `password`, `api_key`, `jwt`, `resourcekey`…), session
ids in the path (`;jsessionid=`), signed tokens (JWTs), webhook addresses (Slack, Discord, Teams,
Zapier…), OAuth callbacks (`code` with `state`) and sign-in, reset or unsubscribe links carrying
their code, localhost and loopback addresses in any spelling, and password-manager sites are
dropped; secrets in a link's `#fragment` are cut off. Links to intranet or local-network hosts are
kept, but never opened or sent anywhere.

A link copied from a web page or document keeps its link text (from at most the first 64 KB of the
copied HTML) as the title. Otherwise, with **Look up page titles** on (the default), the app reads
the first 64 KB of the page from the site the link points to, within 5 seconds, and takes its
`og:title`, `twitter:title` or `<title>`; sign-in and error pages do not count. Only public sites
are contacted: address literals must be public, single-label names (`intranet`) and local-only
names (`*.local`, `*.internal`, `*.corp`, `*.lan`…) are refused, and a name is resolved once and
the connection made to that checked address, refused if any address it has is loopback, private
(RFC 1918, carrier-grade NAT, unique-local IPv6), link-local (including `169.254.169.254`),
multicast or otherwise reserved. Every redirect passes the same checks. Links that look single-use
(sign-in, confirmation, password-reset and unsubscribe links, long one-time tokens) are never
opened. **Label links with the cleanup model** is off by default; when on, a link left without a
title is sent to the cleanup model for a short label, except single-use links and links to the
local network, which are never sent. Nothing is looked up while copied-link history is off.

The picker lists pinned links, the five latest and up to fifteen frequent ones; a link stays among
the frequent ones for a week after its last copy if copied up to three times, two weeks up to nine,
a month beyond that. Arrow keys move, Enter copies, ⌘ Enter (Ctrl + Enter) opens and copies, ⌘ P
(Ctrl + P) pins, Delete (⌘ ⌫) removes, Esc closes. Its shortcut is registered with the system, so
unlike the others its key is not typed into the app you are in; the recorder only accepts modifiers
plus one key for it. The third time you copy the same link in one session, a notification points
at the shortcut. Unpinned links not copied for 180 days are deleted, and at most 5,000 are kept.

## Using the Fn key on a Mac

The Fn (globe) key is invisible to the cross-platform key hook, so it needs the small native helper:

```bash
npm run build:helper   # needs the Xcode command line tools
```

Restart the app, then record Fn as your shortcut in Settings. Also set **System Settings → Keyboard →
Press 🌐 key to → Do Nothing**, or macOS will react to the key as well. The helper additionally reads
the text before your cursor so that cleanup can continue a sentence naturally.

## Your writing style

The Style page holds everything the app knows about how you write:

- **Tone and editing strength.** The tone is picked per kind of app. The editing strength says how
  far cleanup may go: verbatim only punctuates, light also drops filler, medium (the default) smooths
  phrasing, heavy may restructure sentences.
- **Your voice.** Paste samples of your own writing, at least 30 words each. With 150 words or more,
  **Build my voice profile** asks the cleanup model for a short description of your sentence length,
  vocabulary, punctuation, greetings, sign-offs and tone. The description is yours to edit. The
  built-in **My voice** polish prompt uses it; it can be hidden in Settings but not deleted. Switch
  on **Write my dictations in my voice** and the description is added to every dictation's cleanup
  with the editing strength one step higher. That is the same model call, so dictation is not slower.
- **Examples for polish prompts.** Text attached to one polish prompt is sent with it as an example
  of the voice to aim for.
- **Standing instructions.** Each can be limited by chips: a kind of app, one app (by name or bundle
  id), a language, and dictation or rewrites (command mode and polish). With nothing selected,
  command mode recognises a rule ("from now on…") and saves it rather than typing; the pill confirms
  it ("Saved: no exclamation marks · Email") with Undo, which the Style page and the menu-bar menu
  also offer for 30 seconds. An answer that is not a well-formed rule is typed as before.
- **Match the conversation** (macOS, off by default). With the helper running, a dictation into
  Messages or WhatsApp reads your own recent messages in that chat through Accessibility, has the
  cleanup model rate how formal they are, and uses that tone for this one dictation. The rating is
  kept for ten minutes per conversation and the tone is recorded in the history. Those messages are
  sent to your cleanup model. Other systems have no helper, so the setting is not shown there.

## Meetings

Press **Take notes** on the Meetings page, use the shortcut or the pill, or pick it from the menu bar.
The shortcut and the pill leave you in the app you are in; the pill shows that notes are being taken, or
why they could not start. With
a provider that transcribes live and **Stream while I speak** on, the transcript appears as people talk: a grey line at the end
shows words still being heard, and each one is replaced by the final text when the speaker pauses.
Only speech is sent, not the silence between, so a channel nobody is talking on costs nothing. With
other services, or with streaming off, the transcript fills in every six to twelve seconds of speech.
When you stop, the notes are written.

**Translate to…** (Beta), next to the meeting while it records, translates the transcript as it
comes in, into any of 60 languages, for both sides of the call. Each finished line is sent to your
cleanup model (the picker names its service) together with the three lines before it and your
glossary, a second and a half's worth at a time. A translated line shows "Translated from French ·
Original"; click Original to see what was said, or turn on **Show originals** for every line. Lines
already in the chosen language are left as they are, and a line that cannot be translated after one
retry is shown as said, with a note. The language can be changed or switched off at any point;
lines from then on follow the new choice. Translation starts off for every new meeting; what was
translated stays with the meeting afterwards. The generated notes, Ask and the notes server use the
original words; **Copy as Markdown** and **Save** keep each original line with its translation
quoted below it.

Where the other side's audio comes from is a setting:

- **What this computer plays** (default). Uses the operating system's audio loopback.
- **A specific input device.** For a virtual audio cable such as BlackHole. The dependable choice
  if loopback does not work on your machine.
- **Do not record it.** Microphone only.

While recording, lines are labelled **Me** (your microphone) and **Others** (everything else). Use
headphones: through speakers, your microphone hears the other side too and their words can appear
twice. Transcripts imported with speaker names keep them. After the meeting, the other side can be
told apart into named speakers (below).

The meeting's audio is kept on your computer, in the `meetings` folder of the app's data folder:
each channel compressed (Opus, a new file every 20 minutes), plus the raw 16 kHz audio for a week.
**Settings → Meetings → Keep meeting audio** sets how long (7, 30 or 90 days, forever, or not at
all; 30 days by default). The meeting page says until when its audio is kept and can delete it at
once, and deleting a meeting deletes its audio. Speaker identification needs this audio: with
**not at all**, or once the audio is gone, a meeting keeps Me and Others.

## Speakers

When a meeting stops, the meeting says **Identifying speakers…** and the other side is told apart
before the notes are written:

- **Separating the voices.** The other side's kept audio (one request per 20-minute file) goes to
  OpenAI's speaker-labelling model, `gpt-4o-transcribe-diarize`, with your speech-to-text key.
  Answers stream back as segments. After the first file, a clean 8-second clip of each voice is cut
  from the raw audio and sent with the later files as a known speaker, so a voice keeps its label
  across the meeting; at most four go along (the four who talked longest), and anyone else heard
  later is listed separately for you to merge. The separated lines replace the live ones (they come
  from the whole recording, so they are usually better), and lines that were translated live are
  translated again into the same language. Your own lines stay **Me**. The raw audio is deleted once
  this is done; the compressed files stay for as long as meeting audio is kept.
- **Naming them**, in this order: the name the meeting app showed while they talked (see below),
  for at least 60% of their speech; a voice you chose to remember; a name the cleanup model reads
  from the transcript and the invite ("Thanks, Priya"), marked **Suggested** until you confirm it;
  otherwise **Speaker 1**, **Speaker 2**…. The notes are then written with the names, and action
  items are given to them.
- **If it fails**, the live transcript stays, the notes are written as before, and the transcript
  says "Speakers couldn't be identified · Retry". Retry works while the audio is kept; after that,
  the meeting says the audio is gone. It gives up after 5 minutes, and the notes go ahead without it.

**Settings → Speakers**: **Tell the other participants apart** (with OpenAI, or off), **Suggest
names** (on), and **Remember voices** (off). OpenAI shuts the speaker model down on **26 February
2027** and has named no successor; from that day the app says speaker identification is
unavailable and keeps Me and Others. It also needs OpenAI as the speech-to-text service.

**Naming voices.** The **Speakers** strip above the transcript has one chip per voice with its
speaking time and a play button (a few seconds of that voice: from the raw audio while it is kept,
otherwise decoded from the compressed file). Clicking a chip asks who it is: pick from people you
have met, with the meeting's invitees first and tagged **In this meeting**, or type a new name;
**Yes, it's …** confirms a suggestion; **Same person as…** merges two voices. Clicking the name on
a transcript line offers **Change for all lines from this voice**, **Change only this line** and
**Split from here** (this line and the rest of that voice's run become a new voice). Once names
have changed, the notes offer **Refresh notes with new names**, which swaps the names in the notes
and action items without rewriting them, or **Write notes again**. With **Remember voices** on,
confirming a name offers to keep a short clip of that voice in the `voices` folder of the app's
data folder; it is offered as a known speaker (up to four, invitees first) in later meetings and is
never sent anywhere else. Kept clips are listed, and can be deleted, in Settings; switching the
setting off deletes them all.

**Live names (macOS).** While notes are running for a call that call detection noticed, the
helper reads the meeting app's window every half second for who is shown as talking (in a
Chromium browser, the page's elements carry their CSS class names in the Accessibility tree), and
each line from the other side is labelled with the name that showed while it was said. A name
counts for 1.5 seconds after it was last seen. Where to look in each app is data
(`packages/core/src/speakers/watchRules.ts`), and can be corrected without a new build in
`speaker-watch.json` in the app's data folder. Google Meet in Chromium browsers is the first
target; Zoom, Teams and Slack huddles have placeholders. **No rule ships filled in yet**: where to
look has to be read from each app on a real Mac, so for now this does nothing and voices are named
from the other sources above. A rule matches the CSS class names that Chromium-based pages expose,
which suits Meet in a browser, Slack (an Electron app) and perhaps Teams; Zoom's native window has
no such names, so Zoom needs a different kind of matcher in the helper first. How to find the
classes and write a rule is in [speaker-rules.md](speaker-rules.md).
Windows has no helper, so there are no live names there.

## Call detection

While **Settings → Calls → Notice calls** is on (the default), the app looks every 3 seconds at
which programs are recording from a microphone:

- **Linux:** `pactl -f json list source-outputs` (PulseAudio 16 or PipeWire; older `pactl`
  without JSON is read in its plain-text form).
- **Windows:** the system's per-app microphone record (`reg query` of
  `…\CapabilityAccessManager\ConsentStore\microphone`): an entry whose stop time is 0 is recording now.
- **macOS:** the native helper, through Core Audio's per-process objects on macOS 14.4 and later.
  Older versions only say the microphone is busy, so the app in front is used.

The app's own recording is always left out, told by process (the app's processes and anything
they start), never by a shared runtime's name such as `electron`. Windows' record can be left
"in use" by a program that crashed, so a desktop program that is no longer running is not
counted. Each program is matched against a table of about
twenty call apps (Zoom, Teams, Slack, FaceTime, Webex, Discord, WhatsApp, Signal, Skype, GoTo,
RingCentral, Around, Tuple, Pop, Whereby, Aircall, Dialpad, Zoho Meeting, BlueJeans, Chime).

A browser holding the microphone counts only when one of its windows shows a call: Google Meet,
Zoom, Teams, Webex, Whereby or Jitsi. Window titles are read only while a browser has the
microphone (on macOS, also a call app, for its call-ended screen): through `wmctrl`, or `xdotool`
where there is no window manager support, on Linux; through one PowerShell kept running (and
restarted after a growing pause if it hangs) on Windows; through the helper on macOS, which reads
only call apps' and browsers' windows and also reads the call address from the browser's address
bar. Where the system cannot say which program has the microphone, titles are not read, except on
macOS. A call in the browser stays on while the browser holds the microphone, so switching tabs
does not end it; on older macOS a call app found in front stays on while the microphone stays busy. The meeting code in the title or address ("Meet – abc-defg-hij") is
matched against the call links in your calendar; without a code, the event on at the time is used.
If a tool is missing, that part is skipped quietly. Nothing is stored or sent anywhere.

**The card** names the app and the calendar event, offers **Take notes**, **Not this call** and
**Always take notes**, and goes away after 20 seconds. Each call is offered once. Calendar events
with a call link get the same card a minute before they start (**Offer notes when a calendar
meeting starts**). After the third time you take notes from the card, it offers to take notes for
every call. If 35 cards go unanswered and no meeting has ever been recorded, detection switches
itself off and says so once. **Never offer notes for** lists apps (and call sites in the browser)
to leave alone.

**Ending.** Notes end by themselves after a 15 second countdown on the pill ("Ending notes in 15 s
· Keep recording") when the call app (or the browser, for a call page) has let go of the microphone
for 30 seconds, or for 8 seconds with nothing heard from the other side since (some apps let go
while muted), the app shows its call-ended screen, or the other side has been silent for 2 minutes
*and* someone has just said goodbye ("thanks everyone, bye", in several languages). Pointing at the
banner holds it, for up to a minute; **Keep recording** cancels it, and the same sign is not acted
on again until it clears. With **Ask the cleanup model when unsure a call ended** on (off by
default), a goodbye on its own (or the microphone let go after **Keep recording**) sends the last
minute of transcript to the cleanup model, which decides; silence alone never does, and it is
asked at most once every 3 minutes. Notes started by hand belong to the call whose card is up, or,
from a calendar card, to that event's call; a call that begins later is taken for theirs once it has
lasted 30 seconds, so a voice message does not end them. A call answered **Not this call** is never
taken. Switching detection off leaves notes running until stopped by hand. Joining another call while notes are running ends the current notes, with the countdown,
and then offers the new call (or starts it, with auto-start on).

## Connecting other AI tools

Settings → **Connect other AI tools** shows a ready-to-paste MCP configuration. The server is
read-only and exposes four tools: `search_meetings`, `get_meeting`, `list_todos` and `list_notes`.

## Models

Nothing is bundled and there is no Vocalis server. Audio goes to the speech-to-text service you
configure, and text goes to the cleanup model you configure.

| Step | Options | Default model |
|---|---|---|
| Speech-to-text | OpenAI, Groq, xAI, Mistral, ElevenLabs, Soniox, or any server that implements `/v1/audio/transcriptions` | `gpt-transcribe` |
| Live speech-to-text | The provider's streaming API, using the same key (OpenAI, ElevenLabs, Mistral, xAI and Soniox) | `gpt-live-transcribe` |
| Cleanup, commands, polish, notes, Ask | Claude, OpenAI, Mistral, xAI, Groq, or any `/v1/chat/completions` endpoint (Ollama, LM Studio, …) | `claude-opus-5-5` |

OpenAI shuts down `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` and
`gpt-4o-transcribe-diarize` on 26 February 2027. An OpenAI setup still on one of them is moved to
`gpt-transcribe` at startup, with a one-time note saying so, and Settings warns next to any of them.
`gpt-transcribe` gets your dictionary as `keywords`; Groq and self-hosted Whisper servers get it as
a `prompt`, as before.

Each provider lists its models in Settings (recommended first, ones being shut down last with their
date); **Other model…** takes any model id. Switching provider starts from that provider's default
models.

**Streaming** (Settings → Speech-to-text model → **Stream while I speak**, on by default) applies
when the provider offers live transcription (the option is hidden for the others). Audio is sent to
the provider's live transcription service while you dictate or a meeting runs; the live model (and,
for OpenAI, its delay: lower is faster, higher more accurate) is set there too. Check the pricing: the live model costs more per minute than the file
model, and a meeting runs two channels, which is why meetings send only speech. Switch it off to
send recordings as files only. The provider test in Settings also opens a live session and sends it
one second of audio.

The cleanup model defaults to Claude Opus 5.5. If you would rather trade some quality for speed and
cost, switch to Sonnet or Haiku, or to another provider, in Settings. Screen questions need a model that accepts images.

On desktop, two switches decide what the model does by itself. **Clean up dictation** tidies what you
dictate; off means the raw transcript is typed. **Use for meetings** covers notes, titles, to-dos,
translation, speaker names and questions about meetings; off means you only get the transcript. Command
mode, Polish, screen questions and **Build my voice profile** use the model whenever you run them. The
phone app has one switch for all of it.

Keys are entered in Settings and encrypted with the system keychain. On desktop each speech-to-text
provider keeps its own key (switching provider does not lose the other's), with a **Get a key** link
to the provider's console; a key saved by an older version moves to the provider in use at the next
start. The phone app keeps one speech-to-text key and offers the OpenAI-style providers (OpenAI,
Groq, a custom server). If no key is saved, the provider's environment variable is used instead:
`OPENAI_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `ELEVENLABS_API_KEY`,
`SONIOX_API_KEY`, and for Claude whatever the
Anthropic SDK resolves (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or an `ant auth login` profile).
With a saved Claude key, `ANTHROPIC_BASE_URL` is still honoured.
To run fully offline, point both steps at local servers.

## Known limits

- Keys are observed, not intercepted. A shortcut containing a printable key (say, ⌥ Space) will also
  type that character into the focused app, which is why the hold shortcuts default to modifiers only.
  The copied-links shortcut is the exception: it is registered with the system, which takes the key.
  It cannot tell left from right modifiers, and some Wayland desktops do not allow it at all.
- Copying the same link twice in a row counts once: the clipboard is read for changes of its text.
- Text is delivered by pasting, so it goes wherever paste goes. Terminals on Linux that expect
  Ctrl + Shift + V will not receive it.
- Groq and your own server do not transcribe live: dictation and meetings send files (meetings every
  six to twelve seconds of speech).
- Speaker identification needs OpenAI as the speech-to-text service. With any other, the other side
  of a call stays Others.
- Speaker identification stops working on 26 February 2027, when OpenAI shuts its speaker model
  down, unless a successor is wired in. It also needs the meeting's audio: with **Keep meeting
  audio** off, or once the audio has been deleted, a meeting keeps Me and Others. At most four voices are
  carried from one 20-minute part to the next; others are listed separately to merge.
- Live speaker names do nothing yet (no app's rule is filled in), and need the macOS helper.
- Without the macOS helper (on Windows and Linux, or a Mac where it was not built): no Fn key, no
  text before the cursor for cleanup, no matching a chat's tone, and no live speaker names. On
  macOS before 14.4, call detection knows only that the microphone is busy and which app is in
  front.
- Live translation works while a meeting records; a finished meeting cannot be translated
  afterwards.
- An unsigned macOS build has to be re-granted its permissions after each rebuild. Sign with your own
  Developer ID for a build whose permissions stick.
- If the app quits during a meeting, the transcript so far is kept but the notes are not written;
  use the refresh button on the meeting to write them.
