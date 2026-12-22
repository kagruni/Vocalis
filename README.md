<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.png">
  <img src="brand/logo-light.png" width="260" alt="Vocalis">
</picture>

**Voice in, words out.** Hold a key, speak, let go. What you said is cleaned up and typed into
whatever app you are using. In meetings it listens to both sides, and hands you the notes and action
items when you stop.

[Website](https://vocalisapp.io) · [Download for Mac](https://vocalisapp.io/#download) · [App Store](https://apps.apple.com/app/id6847337627) · [User guide](docs/guide.md)

There is no Vocalis account and no Vocalis server. You bring your own API keys, audio and text go
straight from your device to the services you pick, and everything else stays on your device.

<p>
  <img src="docs/images/iphone-01-home.png" width="230" alt="The iPhone home screen with one large microphone button">
  <img src="docs/images/iphone-02-history.png" width="230" alt="History, with each cleaned-up dictation above the words as spoken">
  <img src="docs/images/iphone-03-meeting.png" width="230" alt="A meeting with its notes and action items">
</p>

## What it does

**Dictation**

- **Hold to dictate**, or double-tap to go hands-free. The text is pasted at your cursor.
- **Cleanup** removes filler words, fixes punctuation and follows your corrections ("Tuesday, no wait,
  Wednesday").
- **Command mode.** Select text and say what to do with it: "make this shorter", "translate to German".
- **A style per app**, standing instructions, and a voice profile built from your own writing.
- **Dictionary and snippets** for names, jargon and text you use often.

**Rewriting and asking**

- **Polish** rewrites the selected text in place, with your own saved prompts.
- **Ask about the screen**: hold a shortcut and ask about what you are looking at.

**Meetings**

- **Records both sides of a call** and transcribes while it runs, live with most providers.
- **Notes when you stop**: summary, decisions, open questions and action items.
- **Live translation** into 60 languages, **speaker names**, and questions about any past meeting.
- **Notices calls** in Zoom, Teams, Slack, Meet and others, and offers to take notes.
- **Imports** from Granola and Otter, exports Markdown, and lets Claude and other AI tools read your
  notes over the Model Context Protocol.

The [user guide](docs/guide.md) covers all of it in detail, including what each feature sends where.

## Models

| | Works with |
|---|---|
| **Voice in** (speech-to-text) | OpenAI, ElevenLabs, Mistral, xAI, Soniox, Groq, or any OpenAI-compatible transcription server |
| **Words out** (cleanup, rewriting, notes) | Claude, OpenAI, Mistral, xAI, Groq, or any OpenAI-compatible chat endpoint such as Ollama or LM Studio |

Point both at local servers to run fully offline. On iPhone and iPad, speech runs on OpenAI, Groq or
your own server.

## Platforms

| | |
|---|---|
| **macOS 13+** | Released, for Apple silicon and Intel. Updates itself. |
| **iPhone and iPad** | Released on the App Store. |
| **Android** | Builds from source ([`apps/mobile`](apps/mobile/README.md)). |
| **Windows and Linux** | The desktop app has code for both, but no builds are published and Windows is untested. |

## Run it yourself

You need Node 22.13 or newer.

```bash
git clone https://github.com/kagruni/Vocalis.git
cd Vocalis
npm install
npm run dev
```

The app walks you through microphone and Accessibility access and asks for a speech-to-text key. When
you run it from a terminal, macOS lists those permissions under the terminal app or "Electron".

On a Mac, `npm run build:helper` also builds the small Swift helper (it needs the Xcode command line
tools). It adds the Fn key as a shortcut and lets cleanup read the text before your cursor.

| Command | |
|---|---|
| `npm run dev` | Run the desktop app |
| `npm test` | Unit tests for every workspace |
| `npm run typecheck` | Type-check everything |
| `npm run smoke` | Drive a real Electron instance end to end against stand-in servers |
| `npm run dist:mac` | Build a `.dmg` and `.zip` into `apps/desktop/release/` |

Set `VOCALIS_USER_DATA=/some/dir` to run with a separate profile.

## What is where

| | |
|---|---|
| [`packages/core`](packages/core) | The logic every app shares: plain TypeScript, no platform APIs |
| [`apps/desktop`](apps/desktop) | The Electron app and its Swift helper |
| [`apps/mobile`](apps/mobile/README.md) | The iPhone, iPad and Android app (Expo) |
| [`site`](site) | [vocalisapp.io](https://vocalisapp.io) |
| [`docs`](docs) | [User guide](docs/guide.md), [architecture](docs/architecture.md), [releasing](docs/releasing.md) |

Vocalis started out as "Undertone", which is why some packages and native modules carry that name.

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `npm run typecheck` first. A good place
to start: Vocalis can label who is talking live, but it needs a
[rule for each meeting app](docs/speaker-rules.md), and none is written yet.

Found a security problem? Please email support@vocalisapp.io instead of opening an issue.

## License

[MIT](LICENSE). The Figtree typeface in `site/public/fonts` is under the
[SIL Open Font License](site/public/fonts/OFL.txt). The Vocalis name and logo are not covered by the
license, so please give your own builds another name.
