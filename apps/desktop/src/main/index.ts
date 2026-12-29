import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BrowserWindow,
  Notification,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  net,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
} from 'electron'
import { APP_NAME } from '@undertone/core/defaults'
import type { EventChannel, EventChannels, PillLayout } from '@shared/ipc'
import { keyLabel, shortcutLabels } from '@shared/keys'
import { ShortcutEngine, type ShortcutBindings } from '@shared/shortcutEngine'
import { vocabularyTerms } from '@undertone/core/text'
import { LiveDictation } from '@undertone/core/streaming'
import { cleanupSecretId, transcriptionSecretId } from '@undertone/core/providers'
import { pickerSections, searchLinks, type CopiedLink } from '@undertone/core/links'
import {
  StyleDetector,
  VOICE_SCOPE,
  buildVoiceProfile,
  describeSavedRule,
  isDetectableChatApp,
  sampleProblem,
} from '@undertone/core/style'
import type {
  Answer,
  AppContext,
  DictationState,
  HistoryEntry,
  KeyCode,
  MeetingState,
  PreferenceScope,
  ScreenImage,
  Settings,
  SoundCue,
  StyleId,
  WritingPreference,
} from '@undertone/core/types'
import { RendererRecorder } from './audio/rendererRecorder'
import type { CallOffer, EndCountdown } from '@undertone/core/calls'
import { toInt16 } from '@undertone/core/audio'
import { CallService } from './calls/service'
import { HelperMicMonitor, createCallProbe, ownNames } from './calls/system'
import { frontmostApp } from './context/activeApp'
import { CalendarService } from './calendar/service'
import { DictationController, type DictationAction } from './dictation/controller'
import { ConnectivityWatch, PendingAudioFiles, PendingRecordings } from './dictation/pendingRecordings'
import { redoDictation, runPipeline, type PipelineDeps } from './dictation/pipeline'
import { InputService } from './input/inputService'
import { MacHelper } from './input/macHelper'
import { OutputQuieter } from './dictation/quietOutput'
import { emit, handle, listen } from './ipc'
import { askQuestion } from './meetings/chat'
import { audioKeptUntil, meetingToMarkdown, type ImportResult } from '@undertone/core/meetings'
import type { ImportChoice } from '@shared/types'
import { MeetingAudioStore } from './meetings/audioStore'
import { findGranola } from './meetings/granolaDetect'
import { importGranolaExport, importOtterExport, importTranscriptFile } from './meetings/importService'
import { MeetingRecorder } from './meetings/recorder'
import { MeetingTranslation } from './meetings/translator'
import { LiveSpeakerNames } from './meetings/speakers/liveNames'
import { SpeakerRefiner, userNamedVoices } from './meetings/speakers/refine'
import { refreshNotesNames, speakerClip } from './meetings/speakers/service'
import { VoiceStore } from './meetings/speakers/voices'
import { SPEAKER_WATCH_RULES, mergeWatchRules, type SpeakerWatchRule } from '@undertone/core/speakers'
import { LinkHistory } from './links/history'
import { GlobalShortcutBinding } from './links/shortcut'
import { fetchPageTitle, labelWithModel } from './links/titles'
import type { ClipboardProbe } from './links/watcher'
import { ClipboardMarks } from './output/clipboardMarks'
import { Paster } from './output/paster'
import { createSystemClipboard } from './output/systemClipboard'
import { PillFollow } from './pillFollow'
import { fullScreenSpaces } from './fullScreenSpaces'
import { PillHover } from './pillHover'
import {
  accessibilityGranted,
  getPermissions,
  openPermissionSettings,
  requestAccessibility,
  requestMicrophone,
} from './permissions'
import { runPolish } from './polish'
import { ProviderResolver } from './providers/resolver'
import { runSmokeTest, smokeTitleOptions } from './smoke'
import { Database } from './store/database'
import { PendingHistory } from './store/pendingHistory'
import { copyLegacyData } from './store/legacyData'
import { SecretStore } from './store/secretStore'
import { SettingsStore, readJson, writeFileAtomic } from './store/settingsStore'
import { RuleUndo } from './style/ruleUndo'
import { createTray, type AppTray } from './tray'
import { consumeUpdateRestart, createUpdateService, offerMoveToApplications } from './updates/electronUpdates'
import {
  createAnswerWindow,
  createCallCardWindow,
  createHubWindow,
  createLinksWindow,
  createPillWindow,
  draggedPillPosition,
  type PillPosition,
  pillArea,
  placePillInArea,
  positionPill,
  savedPillPosition,
  showAnswerWindow,
  showCallCard,
  showLinksWindow,
} from './windows'

const isMac = process.platform === 'darwin'

app.setName(APP_NAME)
// Lets a second profile (or a test run) live alongside the real one.
if (process.env.VOCALIS_USER_DATA) {
  app.setPath('userData', process.env.VOCALIS_USER_DATA)
} else {
  // Carries data over from before the app was renamed; runs before anything reads userData.
  const legacy = copyLegacyData(app.getPath('userData'))
  if (legacy) console.log(`Copied ${legacy.copied.join(', ') || 'nothing'} from ${legacy.from}`)
}

// Recording what the computer plays (the other side of a call) is an opt-in Chromium feature
// outside Windows: ScreenCaptureKit on macOS, the PulseAudio monitor on Linux.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride')
} else if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'PulseaudioLoopbackForScreenShare')
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void app.whenReady().then(() => {
    // A packaged app takes its icon from the bundle; in development the Dock would show
    // Electron's own, so set ours.
    if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'))
    return main()
  })
}

/** What the copied-link history reads: the clipboard's text, its HTML, and every format on it. */
const clipboardProbe: ClipboardProbe = {
  readText: () => clipboard.readText(),
  readHtml: async () => {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('text/html')) continue
      const html = await item.getType('text/html')
      return html instanceof Blob ? await html.text() : ''
    }
    return ''
  },
  formats: async () => (await clipboard.read()).flatMap((item) => item.types),
}

/** Its chord is modifiers only, which are also held to type special characters. */
const TAP_ONLY_ACTIONS = new Set<string>(['meetingRecorder'])

const DICTATION_ACTIONS = new Set<string>(['pushToTalk', 'handsFree', 'commandMode', 'lens', 'pasteLast', 'cancel'])

/** Vision models gain nothing from more pixels than this along the long edge. */
const MAX_SCREENSHOT_EDGE = 1568

function main(): void {
  // Outside Applications the app cannot update itself; when it is moved, it relaunches from there.
  if (!process.env.VOCALIS_SMOKE && offerMoveToApplications()) return
  const userData = app.getPath('userData')
  const databasePath = join(userData, 'vocalis.sqlite')
  const settings = new SettingsStore(join(userData, 'settings.json'), process.platform)
  const secrets = new SecretStore(join(userData, 'secrets.json'), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (encrypted) => safeStorage.decryptString(encrypted),
  })
  // Keys are per provider now; move legacy single-key entries to the current speech and cleanup providers.
  secrets.migrateTranscriptionKey(transcriptionSecretId(settings.get().transcription.provider))
  secrets.migrateCleanupKey(cleanupSecretId(settings.get().cleanup.provider))
  const db = new Database(databasePath)
  db.pruneHistory(settings.get().history.retentionDays)
  db.recoverInterruptedMeetings()
  const providers = new ProviderResolver(() => settings.get(), secrets)

  // The only pages loaded are the app's own. They ask for the microphone and, for meetings,
  // for the audio the computer is playing.
  const allowed = (permission: string): boolean => permission === 'media' || permission === 'display-capture'
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed(permission)))
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowed(permission))
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    // A screen has to be named for the request to be valid; only its audio is ever used.
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => callback(sources[0] ? { video: sources[0], audio: 'loopback' } : null))
      .catch(() => callback(null))
  })

  let hub: BrowserWindow | null = null
  let linksWindow: BrowserWindow | null = null
  let tray: AppTray | null = null
  /** While the settings page records a new shortcut, keys go to it instead of triggering anything. */
  let capturingShortcut = false
  let handsFreeShortcut: GlobalShortcutBinding | null = null

  const pillPositionPath = join(userData, 'pill-position.json')
  let pillPosition = savedPillPosition(readJson(pillPositionPath))
  let pillLayout: PillLayout = 'controls'
  let pillDrag: { offset: Electron.Point; position: PillPosition; displayId: number } | null = null
  const pill = createPillWindow()
  const toAll = <C extends EventChannel>(channel: C, ...args: EventChannels[C]): void => {
    for (const window of [pill, hub, linksWindow]) emit(window, channel, ...args)
  }

  const openHub = (page?: string): void => {
    if (!hub || hub.isDestroyed()) {
      hub = createHubWindow()
      hub.on('closed', () => {
        hub = null
        capturingShortcut = false
        linkShortcut.resume()
      })
      if (page) hub.webContents.once('did-finish-load', () => emit(hub, 'hub:navigate', page))
    } else {
      if (hub.isMinimized()) hub.restore()
      hub.show()
      hub.focus()
      if (page) emit(hub, 'hub:navigate', page)
    }
  }

  // Input

  /** Every chord in use: the fixed actions, plus one per polish prompt that has its own shortcut. */
  const bindings = (): ShortcutBindings => {
    const current = settings.get()
    // The link picker and hands-free shortcuts are registered with the system instead (see
    // GlobalShortcutBinding), so they do not get a second listener through the key hook.
    const { fetchLinks: _systemShortcut, handsFree: _handsFreeShortcut, ...observed } = current.shortcuts
    const all: ShortcutBindings = { ...observed }
    for (const prompt of current.polish.prompts) {
      if (prompt.shortcut.length > 0 && !prompt.hidden) all[`polish:${prompt.id}`] = prompt.shortcut
    }
    return all
  }
  const onChord = (action: string): void => {
    if (DICTATION_ACTIONS.has(action)) {
      controller.handleActivate(action as DictationAction)
      return
    }
    // These chords extend the dictation chord, so a hold has usually just begun; drop it.
    controller.abandonHold()
    if (action === 'meetingRecorder') toggleMeeting()
    else if (action === 'polish') void polish(null)
    else if (action.startsWith('polish:')) void polish(action.slice('polish:'.length))
  }
  const engine = new ShortcutEngine(
    bindings(),
    {
      onActivate: onChord,
      onRelease: (action) => controller.handleRelease(action),
      // The chord may extend the dictation chord; what is held now is no longer a dictation.
      onArm: () => controller.abandonHold(),
      onForeignKey: () => controller.handleForeignKey(),
    },
    TAP_ONLY_ACTIONS,
  )
  const onKey = (code: KeyCode, down: boolean): void => {
    if (capturingShortcut) emit(hub, 'shortcuts:key', { code, down })
    else if (handsFreeShortcut?.swallows(code)) engine.disarm()
    else if (down) engine.keyDown(code)
    else engine.keyUp(code)
  }
  const input = new InputService(onKey, () => engine.disarm())
  const helperPath = app.isPackaged
    ? join(process.resourcesPath, 'vocalis-helper')
    : join(app.getAppPath(), 'native', 'mac-helper', 'build', 'vocalis-helper')
  const helper = isMac ? new MacHelper(helperPath, (code, down) => input.inject(code, down)) : null
  const runningHelper = (): MacHelper | null => (helper?.running ? helper : null)

  /** Silences other audio while dictating (macOS, through the helper). */
  const quieter = helper
    ? new OutputQuieter({
        enabled: () => settings.get().audio.muteWhileDictating,
        inCall: async () => {
          // Muting would cut off the people in a call or meeting being recorded.
          if (meetings.getState().status !== 'idle' || (callService?.detector.calls.length ?? 0) > 0) return true
          // Call detection may be off: another app recording from the microphone is a call too.
          const report = await new HelperMicMonitor(runningHelper, own).holders()
          return (report.holders?.length ?? 0) > 0
        },
        quiet: async () => (await runningHelper()?.quietOutput()) ?? null,
        restore: async (quieted) => (await runningHelper()?.restoreOutput(quieted)) ?? false,
        markerPath: join(userData, 'output-quieted.json'),
      })
    : null

  /** Starts watching keys as soon as the OS allows it; on macOS that is after Accessibility is granted. */
  const startInput = async (): Promise<void> => {
    if (!accessibilityGranted()) return
    if (!input.running) await input.start()
    if (helper && !helper.running && helper.start()) void quieter?.recover()
  }
  void startInput()
  const inputPoll = setInterval(() => {
    if (!input.running || (helper && !helper.running)) void startInput()
  }, 2000)
  powerMonitor.on('resume', () => engine.reset())

  // Dictation

  /** What the app writes to the clipboard itself, so the link history does not record it. */
  const marks = new ClipboardMarks()
  const paster = new Paster({
    marks,
    // On macOS the helper marks pasted text as transient and concealed, so clipboard history apps
    // skip it. Elsewhere, and until the helper runs, it is written plainly and put back after.
    clipboard: createSystemClipboard((text) => (helper?.running ? helper.writeTransientText(text) : Promise.resolve(false))),
    platform: process.platform,
    // A self-check on a real desktop must not type into whatever the user has open.
    canSendKeys: () => process.env.VOCALIS_SMOKE !== 'no-keys' && input.running && accessibilityGranted(),
    tap: (code, modifiers) => input.tap(code, modifiers),
    waitForRelease: (timeoutMs) => input.waitForRelease(timeoutMs),
  })

  const recorder = new RendererRecorder({
    send: (command) => emit(pill, 'recorder:command', command),
    deviceId: () => settings.get().audio.deviceId,
  })
  listen('recorder:event', (event) => recorder.handleEvent(event))

  const captureContext = async (): Promise<AppContext> => {
    const fromHelper = helper?.running ? await helper.context() : null
    if (fromHelper) return fromHelper
    return { ...(await frontmostApp(process.platform)), textBeforeCursor: null }
  }

  const play = (cue: SoundCue): void => {
    if (!settings.get().audio.sounds) return
    // The stop, cancel and error tones come once the muted sound is back, so they are heard.
    if (cue === 'start' || !quieter) emit(pill, 'sound:play', cue)
    else void quieter.done().then(() => emit(pill, 'sound:play', cue))
  }

  /**
   * The text most recently delivered (dictation, command mode, polish), kept here because it is
   * never left on the clipboard and history may be off. Set even when typing it failed, so Paste
   * last transcript can bring it back; after a restart it falls back to the newest history entry.
   */
  let lastDelivered: string | null = null
  const deliver = (text: string): Promise<'pasted' | 'failed'> => {
    lastDelivered = text
    return paster.paste(text)
  }
  const pasteLast = (): void => {
    const text = lastDelivered ?? pendingHistory.latestText()
    if (text) void paster.paste(text)
  }

  const recordHistory = (entry: Omit<HistoryEntry, 'id'>): void => {
    if (!settings.get().history.enabled) return
    db.addHistory(entry)
    db.pruneHistory(settings.get().history.retentionDays)
    toAll('history:changed')
  }

  /** A picture of the display the pointer is on, scaled down to what a vision model can use. */
  const captureScreen = async (): Promise<ScreenImage | null> => {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const scale = Math.min(1, MAX_SCREENSHOT_EDGE / Math.max(display.size.width, display.size.height))
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) },
    })
    const source = sources.find((candidate) => candidate.display_id === String(display.id)) ?? sources[0]
    if (!source || source.thumbnail.isEmpty()) return null
    return { mediaType: 'image/jpeg', base64: source.thumbnail.toJPEG(80).toString('base64') }
  }

  let answerWindow: BrowserWindow | null = null
  let currentAnswer: Answer | null = null
  const present = (answer: Answer): void => {
    currentAnswer = answer
    if (!answerWindow || answerWindow.isDestroyed()) {
      // A new window asks for the answer itself once it has loaded.
      answerWindow = createAnswerWindow()
    } else {
      emit(answerWindow, 'answer:changed', answer)
      showAnswerWindow(answerWindow)
    }
  }

  // Writing style

  const ruleUndo = new RuleUndo({
    remove: (preferenceId) =>
      settings.update({ preferences: settings.get().preferences.filter((preference) => preference.id !== preferenceId) }),
    onChange: (recent) => {
      toAll('style:recentRuleChanged', recent)
      tray?.setRuleUndo(recent)
    },
  })
  /** Saves a rule said in command mode and offers to take it back. */
  const saveRule = (rule: { text: string; scope: PreferenceScope; unread?: string[] }): string => {
    const preference: WritingPreference = { id: randomUUID(), text: rule.text, scope: rule.scope, createdAt: Date.now() }
    settings.update({ preferences: [...settings.get().preferences, preference] })
    const message = describeSavedRule(rule.text, rule.scope, rule.unread)
    ruleUndo.offer(preference.id, message)
    return message
  }

  const styleDetector = new StyleDetector()
  /** The formality of the chat on screen, when dictation is cleaned up, style detection is on and the helper can read it. */
  const detectStyle = async (context: AppContext, signal: AbortSignal): Promise<StyleId | null> => {
    const { cleanup, styleDetection } = settings.get()
    if (!isMac || !cleanup.enabled || !styleDetection || !helper?.running) return null
    if (!isDetectableChatApp(context.app, context.bundleId)) return null
    return styleDetector.detect(await helper.conversation(), providers.languageModel('dictation'), { signal })
  }

  const modifierLabel = keyLabel(isMac ? 'MetaLeft' : 'ControlLeft', process.platform)
  const shortcutLabel = (key: string): string => `${modifierLabel}${isMac ? '' : '+'}${key}`
  const pasteLastLabel = (): string =>
    shortcutLabels(settings.get().shortcuts.pasteLast, process.platform).join(isMac ? '' : '+')

  const pipelineDeps: PipelineDeps = {
    settings: () => settings.get(),
    dictionary: () => db.listDictionary(),
    snippets: () => db.listSnippets(),
    transcribe: (audio) => providers.transcribe(audio),
    languageModel: (use) => providers.languageModel(use),
    detectStyle,
  }

  // Dictations that failed for a reason a retry could fix keep their recording; see PendingRecordings.
  const pendingHistory = new PendingHistory(db)
  const pending = new PendingRecordings({
    store: pendingHistory,
    files: new PendingAudioFiles(userData),
    redo: (input) => redoDictation(input, pipelineDeps),
    language: () => (settings.get().language === 'auto' ? null : settings.get().language),
    historyEnabled: () => settings.get().history.enabled,
    onChanged: () => toAll('history:changed'),
    onRetrying: (ids) => toAll('history:retrying', ids),
    // Never typed anywhere by itself; Paste last transcript offers it.
    onRecovered: (text) => {
      lastDelivered = text
    },
    newId: randomUUID,
  })
  // Retried by themselves when the network comes back (and when the provider settings or keys change, below).
  const connectivity = new ConnectivityWatch({
    isOnline: () => net.isOnline(),
    active: () => pending.hasPending(),
    onOnline: () => pending.trigger(0),
  })
  connectivity.start()

  const controller: DictationController = new DictationController({
    recorder,
    captureContext,
    captureSelection: () => paster.copySelection(),
    captureScreen,
    present,
    process: (request) => runPipeline(request, pipelineDeps),
    keepFailed: (failure) => {
      const message = pending.keep(failure)
      // Notes whether the network is down now, so its return can be noticed.
      if (message) connectivity.poll()
      return message
    },
    openLive: () => {
      const live = providers.streaming()
      if (!live) return null
      return new LiveDictation(live.start({ language: settings.get().language, vocabulary: vocabularyTerms(db.listDictionary()) }))
    },
    deliver,
    record: recordHistory,
    saveRule,
    pasteLast,
    play,
    onState: (state: DictationState): void => {
      if (state.phase === 'initializing') {
        cancelPillDrag()
        pillFollow.placeOnDisplay()
      }
      if (state.phase === 'listening') quieter?.listening()
      else void quieter?.done()
      toAll('dictation:stateChanged', state)
      tray?.update(state, meetings.getState())
    },
    options: () => ({
      doubleTapHandsFree: settings.get().doubleTapHandsFree,
      pasteLastLabel: pasteLastLabel(),
    }),
  })

  const toggleDictation = (): void => {
    const { phase } = controller.getState()
    if (phase === 'idle' || phase === 'error') controller.start('dictation')
    else controller.stop()
  }

  handsFreeShortcut = new GlobalShortcutBinding(globalShortcut, process.platform, () => controller.handleActivate('handsFree'))
  const applyHandsFreeShortcut = (): void => {
    handsFreeShortcut?.set(settings.get().shortcuts.handsFree)
  }
  applyHandsFreeShortcut()

  const polish = (promptId: string | null): Promise<void> =>
    runPolish(promptId, {
      controller,
      paster: { copySelection: () => paster.copySelection(), selectAll: () => paster.selectAll(), paste: deliver },
      languageModel: () => providers.languageModel('request'),
      captureContext,
      prompts: () => settings.get().polish.prompts,
      spokenLanguages: () => settings.get().languages,
      record: recordHistory,
      keyLabels: () => ({ pasteLast: pasteLastLabel(), undo: shortcutLabel('Z') }),
      style: () => ({
        profile: settings.get().voice.profile,
        preferences: settings.get().preferences,
        samples: db.listSamples(),
      }),
    })

  // Copied links

  const links = new LinkHistory({
    db: db.connection,
    clipboard: clipboardProbe,
    busy: () => {
      const { phase } = controller.getState()
      return marks.holding || phase === 'initializing' || phase === 'listening' || phase === 'processing'
    },
    isOwnWrite: (text) => marks.isOwn(text),
    settings: () => settings.get().links,
    // A smoke run reads titles from its own stand-in site, and from nowhere else.
    fetchTitle: (url) => fetchPageTitle(url, process.env.VOCALIS_SMOKE ? smokeTitleOptions() : undefined),
    label: (url, pageTitle) => labelWithModel(providers.languageModel('links'), url, pageTitle),
    onChanged: () => toAll('links:changed'),
    onNudge: (link) => nudgeLinks(link),
  })

  const hideLinks = (): void => {
    if (linksWindow && !linksWindow.isDestroyed() && linksWindow.isVisible()) linksWindow.hide()
  }
  const openLinks = (): void => {
    if (!linksWindow || linksWindow.isDestroyed()) {
      const window = createLinksWindow()
      linksWindow = window
      // A floating panel: it goes away as soon as attention moves elsewhere.
      window.on('blur', () => {
        if (!window.webContents.isDevToolsOpened()) window.hide()
      })
      window.on('closed', () => {
        if (linksWindow === window) linksWindow = null
      })
      window.once('ready-to-show', () => showLinksWindow(window))
      return
    }
    emit(linksWindow, 'links:pickerShown')
    showLinksWindow(linksWindow)
  }
  const toggleLinks = (): void => {
    if (linksWindow && !linksWindow.isDestroyed() && linksWindow.isVisible() && linksWindow.isFocused()) hideLinks()
    else openLinks()
  }
  const copyLink = async (url: string): Promise<void> => {
    marks.mark(url)
    await clipboard.writeText(url)
  }

  const linkShortcut = new GlobalShortcutBinding(globalShortcut, process.platform, toggleLinks)
  const applyLinkShortcut = (): void => {
    const current = settings.get()
    linkShortcut.set(current.shortcuts.fetchLinks, current.links.enabled)
  }
  applyLinkShortcut()

  /** After the third copy of the same link, point out the picker once. */
  const nudgeLinks = (link: CopiedLink): void => {
    if (!Notification.isSupported()) return
    const shortcut = linkShortcut.status
    const keys = shortcutLabels(settings.get().shortcuts.fetchLinks, process.platform).join(isMac ? '' : '+')
    const notification = new Notification({
      title: `You copied ${link.title ?? link.domain} three times`,
      body:
        shortcut.state === 'active'
          ? `Press ${keys} to find the links you copy. Click to open them now.`
          : 'Copied links are kept for you. Click to open them.',
    })
    notification.on('click', () => openLinks())
    notification.show()
  }

  const pillHover = new PillHover({
    cursor: () => screen.getCursorScreenPoint(),
    windowBounds: () => (pill.isDestroyed() || !pill.isVisible() ? null : pill.getBounds()),
    setInteractive: (interactive) => {
      if (!pill.isDestroyed()) pill.setIgnoreMouseEvents(!interactive)
    },
    onHover: (hovered) => emit(pill, 'pill:hover', hovered),
  })
  listen('pill:hitArea', (rect) => {
    if (!rect) cancelPillDrag()
    pillHover.setArea(rect)
  })
  listen('pill:layout', (layout) => {
    if (pill.isDestroyed()) return
    if (layout !== pillLayout) {
      cancelPillDrag()
      pillLayout = layout
      pillFollow.reposition()
    }
    // The renderer also requests its initial orientation here, including after reload.
    emit(pill, 'pill:placement', pillPosition.edge, false)
  })
  // Pointing at the countdown banner holds it. The page reports this from real pointer events.
  listen('calls:bannerHover', (hovered) => callService?.hover(hovered))

  // Meetings

  const calendar = new CalendarService({ feeds: () => settings.get().calendar.feeds })
  const refreshCalendar = async (): Promise<{ ok: boolean; detail: string }> => {
    const result = await calendar.refresh()
    toAll('calendar:changed')
    return result
  }
  void refreshCalendar()
  const calendarPoll = setInterval(() => void refreshCalendar(), 10 * 60_000)

  /** Call detection; set up once the meeting recorder exists. */
  let callService: CallService | null = null

  const audioStore = new MeetingAudioStore(join(userData, 'meetings'))
  const sweepAudio = (): void => {
    void audioStore
      .sweep((id) => db.getMeeting(id), settings.get().meetings.audioRetentionDays, meetings.getState().meetingId)
      .then((result) => result.removedMeetings.forEach((id) => toAll('meetings:changed', id)))
      .catch(() => {})
  }

  /** How many live-transcript updates went to the windows; the smoke test checks there were some. */
  let partialsSent = 0
  const translation = new MeetingTranslation({
    db,
    languageModel: () => providers.languageModel('meetings'),
    vocabulary: () => vocabularyTerms(db.listDictionary()),
    onTranslated: (meetingId, result) => toAll('meetings:translated', meetingId, result),
    onPaused: (meetingId, message) => meetings.translationPaused(meetingId, message),
  })
  // Speaker identification: voice clips people chose to keep, names read live from the meeting
  // app (macOS), and separating the other side's voices once a meeting ends.
  const voices = new VoiceStore(join(userData, 'voices'), db)
  /** Where to look in each meeting app; `speaker-watch.json` in the data folder can correct the shipped rules. */
  const watchRules = (): SpeakerWatchRule[] => {
    const path = join(userData, 'speaker-watch.json')
    if (!existsSync(path)) return [...SPEAKER_WATCH_RULES]
    try {
      return mergeWatchRules(SPEAKER_WATCH_RULES, JSON.parse(readFileSync(path, 'utf8')))
    } catch {
      return [...SPEAKER_WATCH_RULES]
    }
  }
  const liveNames = new LiveSpeakerNames({
    db,
    currentCall: () => callService?.detector.linkedCall ?? null,
    rules: watchRules,
    helper: () => (helper?.running ? helper : null),
    onChanged: (meetingId) => toAll('meetings:changed', meetingId),
  })
  helper?.onSpeakers((report) => liveNames.report(report))
  const refiner = new SpeakerRefiner({
    db,
    audio: audioStore,
    separator: () => providers.separator(),
    suggestNames: () => settings.get().speakers.suggestNames,
    languageModel: () => providers.languageModel('meetings'),
    references: (attendees) => (settings.get().speakers.rememberVoices ? voices.references(attendees) : []),
    translate: (meetingId, language, segments) => translation.translateLines(meetingId, language, segments, db.listSpeakers(meetingId)),
    onChanged: (meetingId) => toAll('meetings:changed', meetingId),
  })
  const meetings: MeetingRecorder = new MeetingRecorder({
    db,
    audio: audioStore,
    translation,
    speakers: refiner,
    liveNames,
    send: (command) => emit(pill, 'meetingCapture:command', command),
    settings: () => settings.get(),
    transcribe: (audio) => providers.transcribe(audio),
    openStream: (options) => providers.streaming()?.start(options) ?? null,
    onPartial: (meetingId, speaker, turnId, text) => {
      partialsSent++
      toAll('meetings:partial', meetingId, speaker, turnId, text)
    },
    languageModel: () => providers.languageModel('meetings'),
    vocabulary: () => vocabularyTerms(db.listDictionary()),
    currentEvent: () => calendar.current(),
    findEvent: (id) => calendar.find(id),
    onState: (state: MeetingState): void => {
      toAll('meetings:stateChanged', state)
      tray?.update(controller.getState(), state)
      // A meeting that just finished may already be past its retention (say, saving audio was
      // switched off while it ran); don't leave its files for the daily sweep.
      if (state.status === 'idle') sweepAudio()
      callService?.meetingStateChanged(state)
    },
    onSegment: (meetingId, segment) => {
      toAll('meetings:segment', meetingId, segment)
      callService?.segment(segment.text)
    },
    onChanged: (meetingId) => toAll('meetings:changed', meetingId),
    onTodosChanged: () => toAll('todos:changed'),
  })
  listen('meetingCapture:event', (event) => {
    meetings.handleEvent(event)
    // How loud the other side is tells call detection when a call has gone quiet.
    if (event.type === 'chunk' && event.channel === 'others' && meetings.getState().meetingId === event.meetingId) {
      callService?.othersAudio(toInt16(event.pcm))
    }
  })
  sweepAudio()
  pending.sweep()
  const audioSweep = setInterval(() => {
    sweepAudio()
    pending.sweep()
  }, 24 * 60 * 60_000)

  /** The shortcut and the pill leave the app in front alone: the pill shows the meeting, or why it could not start. */
  const toggleMeeting = (): void => {
    const { status } = meetings.getState()
    if (status === 'recording') void meetings.stop()
    else if (status === 'idle') meetings.start().catch((error: unknown) => controller.showError(error))
  }
  /** From the menu bar, the Meetings page opens too; it also shows why a meeting could not start. */
  const toggleMeetingFromTray = (): void => {
    const { status } = meetings.getState()
    if (status === 'recording') void meetings.stop()
    else if (status === 'idle') {
      const open = (): void => openHub('meetings')
      meetings.start().then(open, open)
    }
  }

  // Call detection, and the offer to take notes when a calendar event with a call link is
  // about to begin. Both use the "Meeting detected" card.
  let callCard: BrowserWindow | null = null
  let callOffer: CallOffer | null = null
  let callCountdown: EndCountdown | null = null
  const showCallOffer = (offer: CallOffer | null): void => {
    callOffer = offer
    if (!offer) {
      if (callCard && !callCard.isDestroyed()) {
        emit(callCard, 'calls:offerChanged', null)
        callCard.hide()
      }
      return
    }
    if (!callCard || callCard.isDestroyed()) {
      const window = createCallCardWindow()
      callCard = window
      window.on('closed', () => {
        if (callCard === window) callCard = null
      })
      // A new window asks for the offer itself once it has loaded.
      window.once('ready-to-show', () => {
        if (callOffer) showCallCard(window)
      })
      return
    }
    emit(callCard, 'calls:offerChanged', offer)
    showCallCard(callCard)
  }
  const own = {
    pids: () => new Set([process.pid, ...app.getAppMetrics().map((metric) => metric.pid)]),
    names: ownNames(APP_NAME, process.execPath),
    executable: process.execPath,
    recording: () => ['initializing', 'listening'].includes(controller.getState().phase) || ['starting', 'recording'].includes(meetings.getState().status),
  }
  const calls = new CallService({
    platform: process.platform,
    probe: createCallProbe(process.platform, own, () => (helper?.running ? helper : null)),
    settings: () => settings.get(),
    updateSettings: (patch) => settings.update(patch),
    calendarEvents: () => calendar.all(),
    startingSoon: (withinMs) => calendar.startingSoon(withinMs),
    meetingState: () => meetings.getState(),
    startMeeting: (options) => meetings.start(options),
    stopMeeting: () => meetings.stop(),
    hasRecordedMeeting: () => db.listMeetings({}).some((meeting) => !meeting.importSource),
    languageModel: () => providers.languageModel('meetings'),
    transcript: () => {
      const { meetingId } = meetings.getState()
      return meetingId ? db.listSegments(meetingId) : []
    },
    showOffer: showCallOffer,
    showCountdown: (countdown) => {
      callCountdown = countdown
      emit(pill, 'calls:countdownChanged', countdown)
      // "Keep recording" must be clickable even where the pointer cannot be followed (Linux).
      if (process.platform === 'linux') pillHover.setPinned(countdown !== null)
    },
    announceSwitchedOff: () => {
      if (!Notification.isSupported()) return
      const notification = new Notification({
        title: 'Call detection is off',
        body: 'No notes were taken for the last 35 calls it noticed, so it stopped offering. Turn it back on in Settings, under Calls.',
      })
      notification.on('click', () => openHub('settings/meetings'))
      notification.show()
    },
  })
  callService = calls
  calls.start()

  // Updates

  const updates = createUpdateService({
    userData,
    settings: () => settings.get().updates,
    busy: () => {
      if (meetings.getState().status !== 'idle') return 'meeting'
      return ['initializing', 'listening', 'processing'].includes(controller.getState().phase) ? 'dictation' : null
    },
    onChange: (state) => {
      tray?.setUpdate(state)
      emit(hub, 'updates:stateChanged', state)
    },
  })

  // Settings side effects

  /** Examples kept for a polish prompt go when the prompt does. */
  const dropOrphanSamples = (current: Settings): void => {
    const scopes = new Set([VOICE_SCOPE, ...current.polish.prompts.map((prompt) => prompt.id)])
    const orphans = new Set(db.listSamples().filter((sample) => !scopes.has(sample.scope)).map((sample) => sample.scope))
    if (orphans.size === 0) return
    for (const scope of orphans) db.deleteSamplesForScope(scope)
    toAll('samples:changed')
  }

  const applyLoginItem = (openAtLogin: boolean): void => {
    if (process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin })
  }
  let knownFeeds = settings.get().calendar.feeds.join('\n')
  let knownRetention = settings.get().meetings.audioRetentionDays
  let rememberingVoices = settings.get().speakers.rememberVoices
  /** The settings a failed transcription may have failed for; changing them retries what is pending. */
  const providerSettings = (current: Settings): string =>
    JSON.stringify([{ ...current.transcription, migratedFrom: null }, current.cleanup])
  let knownProviders = providerSettings(settings.get())
  settings.onChange((next) => {
    const providersNow = providerSettings(next)
    if (providersNow !== knownProviders) {
      knownProviders = providersNow
      pending.trigger()
    }
    // Switching "remember voices" off forgets the clips kept so far.
    if (rememberingVoices && !next.speakers.rememberVoices) {
      voices.removeAll()
      toAll('voices:changed')
    }
    rememberingVoices = next.speakers.rememberVoices
    if (next.meetings.audioRetentionDays !== knownRetention) {
      knownRetention = next.meetings.audioRetentionDays
      sweepAudio()
    }
    engine.setBindings(bindings())
    calls.apply()
    applyLinkShortcut()
    applyHandsFreeShortcut()
    void links.applySettings()
    applyLoginItem(next.launchAtLogin)
    updates.settingsChanged()
    toAll('settings:changed', next)
    dropOrphanSamples(next)
    const feeds = next.calendar.feeds.join('\n')
    if (feeds !== knownFeeds) {
      knownFeeds = feeds
      void refreshCalendar()
    }
  })

  // IPC

  handle('app:info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    inputAvailable: input.running,
    nativeHelper: helper?.running ?? false,
    secretsEncrypted: secrets.encrypted,
  }))
  handle('settings:get', () => settings.get())
  handle('settings:update', (patch) => settings.update(patch))
  handle('secrets:status', () => providers.secretStatus())
  handle('secrets:set', (id, value) => {
    secrets.set(id, value)
    pending.trigger()
    return providers.secretStatus()
  })
  handle('providers:test', () => providers.test())
  handle('permissions:get', () => getPermissions())
  handle('permissions:requestMicrophone', () => requestMicrophone())
  handle('permissions:requestAccessibility', () => requestAccessibility())
  handle('permissions:openSettings', (pane) => openPermissionSettings(pane))
  handle('history:list', (query) => db.listHistory(query))
  handle('history:delete', (id) => {
    const entry = pendingHistory.get(id)
    db.deleteHistory(id)
    pending.forget(entry)
    toAll('history:changed')
  })
  handle('history:clear', () => {
    db.clearHistory()
    pending.forgetAll()
    toAll('history:changed')
  })
  handle('history:retry', (id) => pending.retry(id, 'manual'))
  handle('history:retrying', () => pending.retrying())
  handle('history:stats', () => db.stats())
  handle('dictionary:list', () => db.listDictionary())
  handle('dictionary:save', (entry) => db.saveDictionaryEntry(entry))
  handle('dictionary:delete', (id) => db.deleteDictionaryEntry(id))
  handle('snippets:list', () => db.listSnippets())
  handle('snippets:save', (snippet) => db.saveSnippet(snippet))
  handle('snippets:delete', (id) => db.deleteSnippet(id))
  handle('notes:list', () => db.listNotes())
  handle('notes:save', (note) => db.saveNote(note))
  handle('notes:delete', (id) => db.deleteNote(id))
  handle('dictation:state', () => controller.getState())
  handle('dictation:start', (mode) => controller.start(mode))
  handle('dictation:stop', () => controller.stop())
  handle('dictation:cancel', () => controller.cancel())
  handle('clipboard:write', (text) => {
    marks.mark(text)
    return clipboard.writeText(text)
  })
  handle('shortcuts:capture', (active) => {
    capturingShortcut = active
    engine.reset()
    // Otherwise pressing the current picker chord would open the picker instead of being recorded.
    if (active) {
      linkShortcut.pause()
      handsFreeShortcut?.pause()
    } else {
      linkShortcut.resume()
      handsFreeShortcut?.resume()
    }
  })
  handle('polish:run', (promptId) => polish(promptId))

  handle('meetings:state', () => meetings.getState())
  handle('meetings:list', (query) => db.listMeetings(query))
  handle('meetings:get', (id) => db.getMeetingDetail(id))
  handle('meetings:start', (options) => meetings.start(options))
  handle('meetings:stop', () => meetings.stop())
  handle('meetings:update', (id, patch) => {
    if (patch.title !== undefined) meetings.titleWasEdited(id)
    const updated = db.updateMeeting(id, patch)
    toAll('meetings:changed', id)
    return updated
  })
  handle('meetings:delete', async (id) => {
    if (meetings.getState().meetingId === id) throw new Error('Stop the recording before deleting this meeting')
    // Separation may still be running after the notes were written.
    refiner.cancel(id)
    db.deleteMeeting(id)
    await audioStore.remove(id)
    toAll('meetings:changed', id)
    toAll('todos:changed')
  })
  handle('meetings:renameSpeaker', (speakerId, name) => {
    const speaker = db.renameSpeaker(speakerId, name)
    toAll('meetings:changed', speaker.meetingId)
    return speaker
  })
  handle('people:list', () => db.listPeople())
  const speakerChanged = <T extends { meetingId: string }>(speaker: T): T => {
    toAll('meetings:changed', speaker.meetingId)
    return speaker
  }
  handle('meetings:nameSpeaker', (speakerId, who) => speakerChanged(db.nameSpeaker(speakerId, who)))
  handle('meetings:confirmSpeaker', (speakerId) => speakerChanged(db.confirmSpeaker(speakerId)))
  handle('meetings:assignSegment', (segmentId, who) => speakerChanged(db.assignSegment(segmentId, who)))
  handle('meetings:mergeSpeakers', (fromId, intoId) => speakerChanged(db.mergeSpeakers(fromId, intoId)))
  handle('meetings:splitSpeaker', (segmentId) => speakerChanged(db.splitSpeaker(segmentId)))
  handle('meetings:speakerClip', (speakerId) => speakerClip(db, audioStore, speakerId))
  handle('meetings:identifySpeakers', async (id, options) => {
    if (meetings.getState().meetingId === id) throw new Error('This meeting is still being recorded')
    const check = refiner.canRetry(id)
    if (!check.ok) throw new Error(check.message)
    // Separating again replaces the other side's voices, names the user gave included; the page
    // asks first, and says which names would go.
    const given = userNamedVoices(db.listSpeakers(id))
    if (given.length > 0 && !options?.replaceNames) {
      throw new Error(`Identifying speakers again replaces the names you gave (${given.join(', ')}).`)
    }
    await refiner.refine(id)
  })
  handle('meetings:refreshNames', (id) => {
    refreshNotesNames(db, id)
    toAll('meetings:changed', id)
    toAll('todos:changed')
  })
  handle('voices:list', () => voices.list())
  handle('voices:save', (personId, wav, meetingId) => {
    if (!settings.get().speakers.rememberVoices) throw new Error('Remembering voices is switched off in Settings')
    const clip = voices.save(personId, new Uint8Array(wav), meetingId)
    toAll('voices:changed')
    return clip
  })
  handle('voices:delete', (personId) => {
    voices.remove(personId)
    toAll('voices:changed')
  })
  handle('meetings:audio', (id) => {
    const meeting = db.getMeeting(id)
    const bytes = meeting ? audioStore.size(id) : null
    if (!meeting || bytes === null) return null
    const live = meetings.getState().meetingId === id
    return { bytes, keptUntil: live ? null : audioKeptUntil(meeting, settings.get().meetings.audioRetentionDays) }
  })
  handle('meetings:deleteAudio', async (id) => {
    if (meetings.getState().meetingId === id) throw new Error('Stop the recording before deleting its audio')
    refiner.cancel(id)
    await audioStore.remove(id)
    toAll('meetings:changed', id)
  })
  handle('meetings:regenerate', (id) => meetings.regenerate(id))
  handle('meetings:setTranslation', (id, language) => meetings.setTranslation(id, language))
  const requireDetail = (id: string) => {
    const detail = db.getMeetingDetail(id)
    if (!detail) throw new Error('That meeting no longer exists')
    return detail
  }
  handle('meetings:markdown', (id) => meetingToMarkdown(requireDetail(id)))
  handle('meetings:export', async (id) => {
    const detail = requireDetail(id)
    const safeName = detail.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Meeting'
    const choice = await dialog.showSaveDialog({
      defaultPath: `${safeName}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (choice.canceled || !choice.filePath) return false
    writeFileSync(choice.filePath, meetingToMarkdown(detail))
    return true
  })
  const IMPORT_DIALOGS: Record<ImportChoice, Electron.OpenDialogOptions> = {
    granola: { title: 'Import from Granola', properties: ['openFile'], filters: [{ name: 'Granola CSV export', extensions: ['csv'] }] },
    'otter-zip': { title: 'Import from Otter', properties: ['openFile'], filters: [{ name: 'Otter export (zip)', extensions: ['zip'] }] },
    'otter-folder': { title: 'Import from Otter', properties: ['openDirectory'] },
    file: {
      title: 'Import a transcript or notes',
      properties: ['openFile'],
      filters: [{ name: 'Transcripts and notes', extensions: ['vtt', 'srt', 'txt', 'md', 'markdown'] }],
    },
  }
  handle('meetings:importFrom', async (choice) => {
    const options = IMPORT_DIALOGS[choice]
    if (!options) throw new Error('Unknown kind of import')
    const picked = await dialog.showOpenDialog(options)
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return null
    let result: ImportResult
    if (choice === 'file') {
      const { meeting, created } = importTranscriptFile(db, path)
      // A bare transcript gets notes written for it, in the background.
      if (created && !meeting.summary) void meetings.regenerate(meeting.id).catch(() => {})
      result = { source: 'file', imported: created ? 1 : 0, existing: created ? 0 : 1, skipped: [], firstMeetingId: meeting.id }
    } else if (choice === 'granola') {
      result = importGranolaExport(db, path)
      if (result.imported + result.existing > 0) settings.update({ meetings: { granolaOfferDismissed: true } })
    } else {
      result = importOtterExport(db, path)
    }
    toAll('meetings:changed', '')
    return result
  })
  const granolaLocation = (): string | null =>
    findGranola({
      platform: process.platform,
      home: app.getPath('home'),
      appData: process.env.APPDATA ?? null,
      configHome: process.env.XDG_CONFIG_HOME ?? null,
    })
  handle('imports:granolaOffer', () => {
    if (settings.get().meetings.granolaOfferDismissed) return null
    const location = granolaLocation()
    return location ? { location } : null
  })
  handle('imports:dismissGranolaOffer', () => {
    settings.update({ meetings: { granolaOfferDismissed: true } })
  })
  handle('imports:showGranola', () => {
    const location = granolaLocation()
    if (location) shell.showItemInFolder(location)
  })
  handle('meetings:import', async () => {
    const choice = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Transcripts and notes', extensions: ['vtt', 'srt', 'txt', 'md', 'markdown'] }],
    })
    const path = choice.filePaths[0]
    if (choice.canceled || !path) return null
    const { meeting, created } = importTranscriptFile(db, path)
    toAll('meetings:changed', meeting.id)
    // A bare transcript gets notes written for it, in the background.
    if (created && !meeting.summary) void meetings.regenerate(meeting.id).catch(() => {})
    return meeting
  })
  handle('folders:list', () => db.listFolders())
  handle('folders:save', (folder) => db.saveFolder(folder))
  handle('folders:delete', (id) => {
    db.deleteFolder(id)
    toAll('meetings:changed', '')
  })
  handle('todos:list', () => db.listTodos())
  handle('todos:save', (todo) => {
    const saved = db.saveTodo(todo)
    toAll('todos:changed')
    return saved
  })
  handle('todos:delete', (id) => {
    db.deleteTodo(id)
    toAll('todos:changed')
  })
  handle('chat:list', (threadId) => db.listChat(threadId))
  handle('chat:send', (threadId, text) => askQuestion(threadId, text, { db, languageModel: () => providers.languageModel('meetings') }))
  handle('chat:clear', (threadId) => db.clearChat(threadId))
  handle('calendar:upcoming', () => calendar.upcoming())
  handle('calendar:refresh', () => refreshCalendar())
  handle('links:picker', (search) => {
    const all = links.store.all()
    const now = Date.now()
    if (search.trim()) return { pinned: [], recent: [], frequent: [], results: searchLinks(all, search, now) }
    return { ...pickerSections(all, now), results: null }
  })
  handle('links:list', (query) => links.store.list(query))
  handle('links:copy', async (url) => {
    await copyLink(url)
    hideLinks()
  })
  handle('links:open', async (url) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened')
    await copyLink(url)
    hideLinks()
    await shell.openExternal(url)
  })
  handle('links:pin', (url, pinned) => {
    links.store.setPinned(url, pinned)
    toAll('links:changed')
  })
  handle('links:delete', (url) => {
    links.store.delete(url)
    toAll('links:changed')
  })
  handle('links:clear', () => {
    links.store.clear()
    toAll('links:changed')
  })
  handle('links:showPicker', () => openLinks())
  handle('links:hidePicker', () => hideLinks())
  handle('links:status', () => ({ shortcut: linkShortcut.status, count: links.store.count() }))
  handle('shortcuts:status', () => ({ handsFree: handsFreeShortcut?.status ?? { state: 'off', accelerator: null } }))
  handle('samples:list', () => db.listSamples())
  handle('samples:add', (sample) => {
    const problem = sampleProblem(sample.text)
    if (problem) throw new Error(problem)
    const scopes = [VOICE_SCOPE, ...settings.get().polish.prompts.map((prompt) => prompt.id)]
    if (!scopes.includes(sample.scope)) throw new Error('That polish prompt no longer exists')
    const saved = db.addSample(sample)
    toAll('samples:changed')
    return saved
  })
  handle('samples:delete', (id) => {
    db.deleteSample(id)
    toAll('samples:changed')
  })
  handle('voice:buildProfile', async () => {
    const model = providers.languageModel('request')
    if (!model) throw new Error('Building a voice profile needs a cleanup model. Set one up in Settings.')
    const profile = await buildVoiceProfile(model, db.listSamples(), { timeoutMs: 90_000 })
    settings.update({ voice: { profile } })
    return profile
  })
  handle('style:recentRule', () => ruleUndo.current())
  handle('style:undoRule', () => {
    ruleUndo.undo()
  })
  handle('calls:offer', () => callOffer)
  handle('calls:respond', (offerId, action) => calls.respond(offerId, action))
  handle('calls:countdown', () => callCountdown)
  handle('calls:keepRecording', () => calls.keepRecording())
  handle('pill:dictate', () => toggleDictation())
  handle('pill:meeting', () => toggleMeeting())
  handle('updates:state', () => updates.getState())
  handle('updates:check', () => updates.check())
  handle('updates:install', () => updates.install())
  handle('answer:get', () => currentAnswer)
  handle('answer:close', () => answerWindow?.hide())
  handle('mcp:info', () => {
    // The app's own executable doubles as a Node runtime, so nothing else needs installing.
    const server = {
      command: process.execPath,
      args: [join(__dirname, 'mcp.js')],
      env: { ELECTRON_RUN_AS_NODE: '1', VOCALIS_DB: databasePath },
    }
    return {
      command: server.command,
      args: server.args,
      config: JSON.stringify({ mcpServers: { vocalis: server } }, null, 2),
    }
  })

  // Shell

  tray = createTray({
    openHub,
    toggleDictation,
    toggleMeeting: toggleMeetingFromTray,
    pasteLast,
    openLinks,
    undoRule: () => ruleUndo.undo(),
    checkForUpdates: () => void updates.check(),
    installUpdate: () => updates.install(),
  })
  tray.setUpdate(updates.getState())
  updates.start()
  void links.start()
  // The idle pill follows the pointer from display to display, like the pointer's own dock.
  const pillFollow = new PillFollow({
    cursorDisplayId: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id,
    displayCount: () => screen.getAllDisplays().length,
    canMove: () => {
      if (pillDrag !== null) return false
      const state = controller.getState()
      const recent = ruleUndo.current()
      const undoShowing = recent !== null && state.message === recent.message
      // It follows while recording too; only a toast with a button keeps it where it is.
      return callCountdown === null && !undoShowing
    },
    place: (displayId) => positionPill(pill, displayId, pillPosition, pillLayout),
  })
  pillFollow.refresh()
  // macOS can move a panel away from the screen edge as it becomes visible.
  pill.once('show', () => pillFollow.reposition())

  const cancelPillDrag = (): void => {
    if (pillDrag === null) return
    if (pillDrag.position.edge !== pillPosition.edge) emit(pill, 'pill:placement', pillPosition.edge, false)
    pillDrag = null
    pillFollow.reposition()
    pillHover.setSuppressed(false)
  }
  const resetPillInput = (): void => {
    cancelPillDrag()
    pillHover.setArea(null)
  }
  pill.webContents.on('did-start-loading', resetPillInput)
  pill.webContents.on('render-process-gone', resetPillInput)
  listen('pill:drag', (gesture) => {
    if (pill.isDestroyed()) return
    if (gesture.type === 'cancel') return cancelPillDrag()
    if (gesture.type === 'start') {
      pillDrag = {
        offset: gesture.offset,
        position: pillPosition,
        displayId: screen.getDisplayMatching(pill.getBounds()).id,
      }
      pillHover.setSuppressed(true)
      return
    }
    if (pillDrag === null) return
    const display = screen.getDisplayNearestPoint({ x: gesture.x, y: gesture.y })
    const area = pillArea(display)
    const previous = display.id === pillDrag.displayId ? pillDrag.position : undefined
    const position = draggedPillPosition(gesture, pillDrag.offset, area, previous)
    const snap = position.fraction === 0.5 && (previous?.edge !== position.edge || previous.fraction !== 0.5)
    if (snap || position.edge !== pillDrag.position.edge) emit(pill, 'pill:placement', position.edge, snap)
    if (gesture.type === 'move') {
      pillDrag.position = position
      pillDrag.displayId = display.id
      placePillInArea(pill, area, position, pillLayout)
      return
    }

    // Use the release point even if the last move hasn't reached the window server.
    pillDrag = null
    const changed = position.edge !== pillPosition.edge || position.fraction !== pillPosition.fraction
    pillPosition = position
    pillFollow.placeOnDisplay(display.id)
    pillHover.setSuppressed(false)
    if (changed) {
      try {
        writeFileAtomic(pillPositionPath, JSON.stringify(position))
      } catch (error) {
        console.warn('Could not save pill position', error)
      }
    }
  })
  // Switching to or from a full-screen app's Space moves the pill down to the screen's edge or
  // back up above the Dock, on the display it is on.
  helper?.onFullScreen((displays) => {
    if (fullScreenSpaces.update(displays) && pillDrag === null) pillFollow.reposition()
  })
  // The pill is hidden for the moment a Space switch takes to settle, moved while hidden, and
  // faded back in where it belongs. A switch that never reports settling shows it again anyway.
  let switchTimer: ReturnType<typeof setTimeout> | null = null
  helper?.onSpaceSwitch((phase) => {
    if (switchTimer) clearTimeout(switchTimer)
    switchTimer = null
    if (phase === 'start') {
      cancelPillDrag()
      emit(pill, 'pill:switching', true)
      switchTimer = setTimeout(() => emit(pill, 'pill:switching', false), 2000)
    } else {
      if (pillDrag === null) pillFollow.reposition()
      emit(pill, 'pill:switching', false)
    }
  })
  const refreshDisplays = (): void => {
    cancelPillDrag()
    pillFollow.refresh()
  }
  screen.on('display-metrics-changed', refreshDisplays)
  screen.on('display-added', refreshDisplays)
  screen.on('display-removed', refreshDisplays)
  app.on('second-instance', () => openHub())
  app.on('activate', () => openHub())
  // Closing the window leaves the app in the menu bar, where it is still listening for the hotkey.
  app.on('window-all-closed', () => {})
  app.on('before-quit', () => {
    // The helper also gives the sound back when it is stopped below; this is the polite way.
    void quieter?.done()
    updates.stop()
    clearInterval(inputPoll)
    clearInterval(calendarPoll)
    calls.stop()
    clearInterval(audioSweep)
    connectivity.stop()
    pending.stop()
    links.stop()
    ruleUndo.dispose()
    pillHover.stop()
    pillFollow.stop()
    linkShortcut.dispose()
    handsFreeShortcut?.dispose()
    input.stop()
    helper?.stop()
    db.close()
  })

  if (process.env.VOCALIS_SMOKE) {
    void runSmokeTest({ pill, controller, meetings, db, settings, links, partials: () => partialsSent })
    return
  }
  const launchedAtLogin = isMac && app.getLoginItemSettings().wasOpenedAtLogin
  // An automatic restart into an update comes back quietly in the menu bar, as a login launch does.
  const updateRestart = consumeUpdateRestart(userData)
  const quietLaunch = launchedAtLogin || (updateRestart !== null && !updateRestart.reopenHub)
  if (!quietLaunch || !settings.get().onboardingCompleted) openHub()
}
