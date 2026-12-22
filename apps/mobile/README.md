# Undertone Mobile

The iPhone and Android app: Expo SDK 58, React Native 0.88 (New Architecture), Expo Router.
iPhone builds have a dictation keyboard, widgets, Control Center controls, a Live Activity and share
extensions; Android builds have a dictation keyboard and an optional floating bubble. Both have the
in-person Notetaker and the meetings library. "Undertone" is the project's first name and lives on in
module and bundle names.

## Building your own copy

The repository holds no identity, keys or signing material; builds use placeholders until you set:

| What | Where it goes |
|---|---|
| Bundle ID / Android application ID (placeholder `com.undertone.mobile`), App Group and Keychain group | `identity.js` (one place; every target and plugin reads it) |
| Apple Developer team ID | `UNDERTONE_APPLE_TEAM_ID` in the environment before `expo prebuild` |
| Android upload keystore, kept outside the repository | `UNDERTONE_UPLOAD_STORE_FILE`, `…_STORE_PASSWORD`, `…_KEY_ALIAS`, `…_KEY_PASSWORD` (see Release builds) |
| Build number for each store upload | `UNDERTONE_BUILD_NUMBER` in the environment |

## Layout

| Path | What |
|---|---|
| `src/app/` | Expo Router screens: onboarding, the five tabs, and pushed screens (style, dictionary, snippets, providers, language, note editor) |
| `src/lib/writing.ts` | Command mode, polish (saved prompts, "My voice") and screen questions on the core prompts; shared by the app, the Android headless task and the iOS core bundle |
| `src/lib/` | Logic. `settings`, `providers`, `dictation` and `db/repository` are plain TypeScript and tested under Node; the rest wrap Expo APIs. `*.web.ts` files stand in for native-only pieces in the web preview |
| `src/state/AppState.tsx` | Loads settings, keys and the database, and hands them to every screen |
| `modules/undertone-audio/` | Expo Module: 16 kHz mono 16-bit microphone capture to a file, with levels and interruptions. Swift (`AVAudioEngine`) and Kotlin (`AudioRecord`) |
| `modules/undertone-shared/` | Expo Module (iOS): the App Group container, Darwin notifications and the shared Keychain group, for talking to the keyboard |
| `modules/undertone-session/` | Expo Module (iOS): engine B, a background audio session that records for the keyboard; starts natively from the keyboard's link |
| `targets/ios/keyboard/` | The iOS keyboard extension (SwiftUI), added at prebuild by `@bacons/apple-targets`: typing layer, dictation bar, capture engines A/B/C, JavaScriptCore host for the core bundle, command mode and polish (✦) |
| `targets/ios/widgets/` | Widget extension: Last transcript and Dictate widgets, Control Center controls, the recording Live Activity; `Shared/UndertoneIntents.swift` is also compiled into the app |
| `targets/ios/share/` | Share extension: Polish this, Ask about this, through the same core bundle as the keyboard |
| `native/AppIntents/` | The app's App Intents and App Shortcuts (Dictate and translate, Polish clipboard…), added to the app by `plugins/withUndertoneAppIntents.js` |
| `modules/undertone-activity/` | Expo Module. iOS: the recording Live Activity, Stop/Cancel commands from App Intents, the widgets' last transcript. Android: Quick Settings tiles, the home-screen widget, the share targets |
| `native/UndertoneKit/` | Swift package with the keyboard's UI-free logic (state machine, engine selection, pending queue, session protocol). `swift test` runs it on macOS or Linux; `npm run sync-kit` copies it into the keyboard and `undertone-shared` |
| `core-bundle/` | `@undertone/core` (plus the app's provider wiring) bundled by esbuild for the keyboard's JavaScriptCore context |
| `src/lib/keyboard/` | The app's side: the contract with the keyboard, the settings snapshot it reads, and the ingest of its pending queue into History |
| `modules/undertone-a11y/` | Android only. The dictation bubble: an accessibility service, the overlay, field detection, text insertion, the microphone paths, the recording foreground service, and the bridge that hands recordings to JavaScript. Also the shared dictation engine the keyboard uses. Pure logic in `android/src/main/java/com/undertone/a11y/logic/`, JUnit tests next to it |
| `modules/undertone-ime/` | Android only. The Undertone Keyboard (`InputMethodService`): typing plus the dictation bar |
| `src/lib/android/` | The headless task that processes bubble and keyboard dictations (`headless.ts`, registered in `index.ts`), its tested core (`externalDictation.ts`), the prominent disclosure text, and the status hooks |
| `plugins/withUndertoneAndroid.js` | `UNDERTONE_ANDROID_BUBBLE=off` builds the app without the accessibility service; writes the app shortcuts |
| `modules/undertone-meeting/` | The Notetaker's native side: meetings recorded to one-minute PCM files with pauses for calls, background recording (iOS audio background mode and a Live Activity; Android a `microphone` foreground service with an ongoing notification and a keep-alive headless task), and start-of-event reminders. Swift and Kotlin; pure Kotlin logic in `android/src/main/java/com/undertone/meeting/logic/` with JUnit tests |
| `targets/ios/widgets/MeetingActivityWidget.swift` | The meeting Live Activity, in the widget extension's bundle (`@bacons/apple-targets` allows one widget-type target), with a Stop button that signals the app over a Darwin notification. Its own attributes type (`Shared/UndertoneMeetingAttributes.swift`, identical to the module's), separate from the dictation Live Activity |
| `src/lib/meetings/` | The Notetaker controller (`notetaker.ts`: live transcript, pauses, live translation via `translation.ts`, notes, crash recovery), the meeting-folder reader, the realtime WebSocket adapter, the timeline that keeps timestamps true across pauses, the phone calendar, and the library: Ask (`chat.ts`), import (`imports.ts`, `pickFiles.ts`), Markdown export (`export.ts`, `share.ts`) and speaker separation (`speakers.ts`) |
| `plugins/withUndertoneMeetings.js` | Background audio, Live Activities and the calendar purpose strings for iOS; `READ_CALENDAR` (and no `WRITE_CALENDAR`) for Android |
| `plugins/withUndertoneAndroid.js` | `UNDERTONE_ANDROID_BUBBLE=off` builds the app without the accessibility service |
| `plugins/withUndertoneShared.js` | Gives the app the App Group and the shared Keychain group the keyboard also has |
| `plugins/withUndertoneKeyboard.js` | Builds the core bundle into the keyboard (and the share extension) at prebuild; background audio and the speech-recognition string for the app |
| `plugins/withUndertoneAppIntents.js` | Adds the App Intents to the app target; turns on Live Activities |
| `identity.js` | Bundle IDs, App Group and Keychain group, in one place. Placeholders; set your own |

`ios/` and `android/` are generated by `npx expo prebuild` and are not committed.

## Where data lives

- **Settings:** `settings.json` in the App Group container on iOS (`Paths.appleSharedContainers`), the
  app's documents on Android.
- **Database:** `undertone.db` (expo-sqlite, FTS5 on) in the same place, with the schema from
  `@undertone/core/db`.
- **API keys:** on iOS, generic passwords in the shared Keychain group
  `$(AppIdentifierPrefix)com.undertone.mobile.shared`, service `com.undertone.mobile.keys`,
  accounts `transcription` and `cleanup`, written through `undertone-shared` so the keyboard can
  read them (keys saved by earlier builds move over from `expo-secure-store` on first read). On
  Android, `expo-secure-store`, service `undertone`. Accessible after first unlock, this device
  only, never in the settings file.
- **The keyboard (iOS):** reads `keyboard/snapshot.json` (settings, dictionary and snippets, written
  by the app whenever they change) and writes finished dictations to `pending/`, which the app moves
  into History on launch, on coming to the front and when the keyboard posts a notification. The
  keyboard never opens the database.
- **Meetings:** in the database (`meetings`, `meeting_segments`, `todos`, the shared schema).
  While one records, its audio is written natively to `meetings/<id>/` (Application Support on
  iOS, kept out of backups; the app's files on Android) as `part-00000.pcm`, … one minute each,
  with `capture.json` (pauses, state). The folder is deleted once the transcript is complete and
  the voices are told apart; a
  folder left by a crash is offered on the next launch ("Finish" or "Discard"), and one whose
  audio partly failed to transcribe is kept for "Transcribe again".
- **Failed dictations' audio:** raw PCM in the app's documents (`failed-dictations/`), kept only
  until a retry succeeds or the History entry goes away.

## Android dictation

The bubble and the keyboard run in the app's process. They record natively, then start a
headless JS task (`UndertoneDictation`) in the app's JavaScript (starting React in the background
if the app is closed). The task transcribes and cleans up with the same `@undertone/core` code
and settings as in-app dictation, hands the text back (`deliverDictation`), and the native side
inserts it: `ACTION_SET_TEXT` spliced at the cursor, then paste, then the clipboard (the
keyboard uses `commitText`). The History entry records the app and whether the text was pasted
or copied.

The bubble does nothing until the user has accepted the in-app disclosure
(`src/app/bubble-disclosure.tsx`), even if accessibility access was switched on in system
settings. Its own settings (on/off, size, hidden apps, microphone path, disclosure consent) live in
the `undertone.android` SharedPreferences, because the bubble changes some of them itself; the
app reads and writes them through the module. Per-app style categories are app settings
(`appStyles`).

The microphone paths and which Android versions each is for are described in
`modules/undertone-a11y/android/src/main/java/com/undertone/a11y/logic/MicPathPolicy.kt`.

## The Notetaker

`src/state/Meetings.tsx` builds one `Notetaker` for the app. Starting a meeting creates its row,
opens the live transcription (OpenAI's realtime socket when streaming is on: React Native's
`WebSocket` takes a third argument `{ headers }` and sends `Authorization: Bearer …` with the
upgrade on both platforms; otherwise ~20 s pieces to the file endpoint), and starts native
capture, which sends the audio to JavaScript as it writes it. A call pauses capture; the
transcript gets a "(Recording paused …)" line and later timestamps include the pause. Stopping
(in the app, the Live Activity or the notification) finishes the transcript and writes the
title, notes and action items with the one-microphone prompt from `@undertone/core/meetings`.
Dictation waits while a meeting records; the keyboard and the bubble read a flag the module
writes.

"Translate to…" while recording sends finished lines to the cleanup model (`LiveTranslator` from the
core) and stores the results on the segments. Once the notes are written, `RoomSpeakers` sends the
recording to OpenAI's speaker-labelling model in ten-minute WAV pieces cut at pauses (`separatePcm`
in the core, reading the part files through `PcmAudioSource`), replaces the live lines with labelled
ones, and names voices the transcript makes clear; "Write again" puts the names in the notes. The
meeting folder holds `speakers.json` meanwhile, so it is kept until separation finishes; after a
failure it is kept for Try again until the user deletes the recording, separation is switched off
or unavailable, or seven days after the meeting (`Notetaker.pruneAudio`, at launch and whenever the
app comes back). Settings → Meetings → "Tell the voices apart" (`meetings.separateSpeakers`,
`null` = on with OpenAI).

## Release builds

There is no EAS configuration; both platforms build locally.

- **Version and build number.** `version` in `app.config.ts` is what users see. The build number
  (iOS `CFBundleVersion`, Android `versionCode`) comes from `UNDERTONE_BUILD_NUMBER` at prebuild
  (default 1) and must go up with every upload to either store.
- **Android.** `plugins/withUndertoneRelease.js` signs release builds with an upload key read from
  Gradle properties or the environment; a release task stops with an error when it is missing, so
  nothing ships with the debug key. R8 minifies and shrinks release builds, with keep rules for
  Undertone's modules in `app.config.ts`.

  ```sh
  export UNDERTONE_BUILD_NUMBER=7
  export UNDERTONE_UPLOAD_STORE_FILE=~/keys/undertone-upload.jks UNDERTONE_UPLOAD_STORE_PASSWORD=… \
         UNDERTONE_UPLOAD_KEY_ALIAS=upload UNDERTONE_UPLOAD_KEY_PASSWORD=…
  npx expo prebuild --platform android --clean
  (cd android && ./gradlew bundleRelease)      # android/app/build/outputs/bundle/release/app-release.aab for Play
  (cd android && ./gradlew assembleRelease)    # an APK to install on a test phone
  ```

  Make an upload key once with `keytool -genkeypair -v -keystore undertone-upload.jks -alias upload
  -keyalg RSA -keysize 2048 -validity 10000`, keep it and its passwords in a password manager, and
  never put it in the repository (`*.jks` and `*.keystore` are ignored).
- **iOS** (on the Mac): `UNDERTONE_APPLE_TEAM_ID=… UNDERTONE_BUILD_NUMBER=7 npx expo prebuild
  --platform ios --clean`, open `ios/Undertone.xcworkspace`, choose the **Undertone** scheme and
  "Any iOS Device", then Product → Archive (the Release configuration). In the Organizer:
  Validate, then Distribute → App Store Connect (TestFlight first). Automatic signing creates the
  profiles for the app and its three extensions once the team, bundle IDs and App Group exist.
  `xcodebuild -workspace ios/Undertone.xcworkspace -scheme Undertone -configuration Release
  -archivePath build/Undertone.xcarchive archive` does the same from the command line.

## Accessibility and translation

- **Strings.** Every user-facing string in the screens and components is in
  `src/i18n/en.ts`, looked up with `t('history.heard', { rawText })` (keys and placeholders are
  checked by TypeScript) and `plural(count, one, other)`. A translation is another table with the
  same keys, chosen in `src/i18n/index.ts`. Not yet in the table: texts from
  `@undertone/core` (style and category names, prompts), error messages from `src/lib` and the
  native modules, and the bubble's disclosure (`src/lib/android/disclosure.ts`, versioned for Play
  consent). iOS extensions: `targets/ios/*/en.lproj/Localizable.strings` and the app's App Intents
  strings (`native/AppIntents/en.lproj`, with `AppShortcuts.strings`), generated from the Swift by
  `node scripts/native-strings.mjs` (tests fail when they are stale). Android: each module's
  `res/values/strings.xml`.
- **Checks.** `tests/accessibility.test.ts` fails when a touchable has no role or name, a switch
  or text field no label, font scaling is turned off, or literal words appear in JSX;
  `tests/contrast.test.ts` checks every text colour against its backgrounds (4.5:1) and control
  borders (3:1) in both themes.

## Commands

From this folder:

```sh
npm test                                  # Vitest: settings, providers (against a local stand-in server), repository (Node SQLite), dictation controller, native config, keyboard contract, queue ingest, core bundle in a bare JS context
npm run test:swift                        # UndertoneKit's XCTests (needs a Swift toolchain; runs on Linux too)
npm run sync-kit                          # after editing native/UndertoneKit, the keyboard's CoreRuntime.swift or the Live Activity attributes
npm run core-bundle                       # build the keyboard's core bundle (prebuild does this too)
npm run typecheck
node scripts/native-strings.mjs           # after changing user-facing text in the iOS extensions' Swift
npx expo export --platform ios --platform android
npx expo prebuild --platform android && (cd android && ./gradlew assembleDebug)
(cd android && ./gradlew :undertone-audio:testDebugUnitTest)   # JVM tests of the Android capture loop
(cd android && ./gradlew :undertone-a11y:testDebugUnitTest :undertone-ime:testDebugUnitTest :undertone-activity:testDebugUnitTest)   # JUnit, after prebuild
(cd android && ./gradlew :undertone-a11y:testDebugUnitTest :undertone-ime:testDebugUnitTest :undertone-meeting:testDebugUnitTest)   # JUnit, after prebuild
UNDERTONE_ANDROID_BUBBLE=off npx expo prebuild --platform android --clean   # a build without the bubble
npx expo prebuild --platform ios --no-install   # inspect ios/Undertone.xcodeproj; building needs a Mac
npx expo export --platform web            # the web preview; recording is stubbed out there
```

`npx expo run:ios` / `run:android` need a simulator, emulator or device. Set
`UNDERTONE_APPLE_TEAM_ID` before an iOS build so the App Group and Keychain group can be signed.
Build with `UNDERTONE_KEYBOARD_ENGINE_A=off` to ship a keyboard that never records inside itself
(engines B and C only), should App Review object to the WebKit microphone in the keyboard.

The web preview needs cross-origin isolation headers (`Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp`) for expo-sqlite, and runs without full-text search,
which expo-sqlite's WebAssembly build lacks (`src/lib/db/webSchema.ts`).
