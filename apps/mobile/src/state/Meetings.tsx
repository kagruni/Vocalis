import { glossary } from '@undertone/core/dictation'
import { isOpenAITranscription } from '@undertone/core/providers'
import { RealtimeTranscriber, streamingEnabled, streamingModel } from '@undertone/core/streaming'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState as SystemAppState, Platform } from 'react-native'
import { UndertoneMeeting } from '../../modules/undertone-meeting'
import { UndertoneSession } from '../../modules/undertone-session'
import { currentCalendarEvent, findCalendarEvent, refreshEventReminders } from '../lib/meetings/calendar'
import { meetingAudioFiles } from '../lib/meetings/files'
import { registerMeetingKeepAlive } from '../lib/meetings/keepAlive'
import { nativeMeetingCapture } from '../lib/meetings/nativeCapture'
import { endOrphanedRecording, Notetaker, type MeetingCapture, type NotetakerState, type UnfinishedMeeting } from '../lib/meetings/notetaker'
import { nativeRealtimeConnect } from '../lib/meetings/realtimeSocket'
import { removeSharedMarkdown } from '../lib/meetings/share'
import { phoneSeparator, RoomSpeakers } from '../lib/meetings/speakers'
import { appFetch } from '../lib/fetch'
import { useApp } from './AppState'

registerMeetingKeepAlive()

interface Meetings {
  notetaker: Notetaker
  /** Telling the voices in a finished meeting apart. */
  speakers: RoomSpeakers
  /** Meetings a crash or a killed app left unfinished, offered for processing. */
  unfinished: UnfinishedMeeting[]
  refreshUnfinished(): void
}

const Context = createContext<Meetings | null>(null)

export function useMeetings(): Meetings {
  const value = useContext(Context)
  if (!value) throw new Error('useMeetings must be used inside <MeetingsProvider>')
  return value
}

export function useNotetaker(): NotetakerState {
  const { notetaker } = useMeetings()
  return useSyncExternalStore(
    (listener) => notetaker.subscribe(listener),
    () => notetaker.getState(),
  )
}

/**
 * On iOS a keyboard background session (engine B) holds the microphone; a meeting takes over,
 * since the phone can only record one thing at a time.
 */
const capture: MeetingCapture = {
  ...nativeMeetingCapture,
  async start(options) {
    if (Platform.OS === 'ios' && UndertoneSession?.status().active) await UndertoneSession.stopAsync().catch(() => {})
    await nativeMeetingCapture.start(options)
  },
}

type Live = Pick<ReturnType<typeof useApp>, 'settings' | 'keys' | 'providers' | 'repository' | 'dataChanged'>

/** What the Notetaker reads from the app, as of the provider's last render. */
let live: Live | null = null
let shared: Notetaker | null = null
let sharedSpeakers: RoomSpeakers | null = null

function app(): Live {
  if (!live) throw new Error('Undertone is still starting')
  return live
}

/**
 * One Notetaker for the whole JavaScript instance, not one per mount of the provider: on Android
 * the React tree is mounted again when the Activity is recreated (the user opens the app from the
 * recording notification), while the JavaScript and the meeting being recorded live on.
 */
function roomSpeakers(): RoomSpeakers {
  if (!sharedSpeakers) {
    sharedSpeakers = new RoomSpeakers({
      get store() {
        return app().repository.meetings
      },
      audio: meetingAudioFiles,
      separator: () => {
        const { settings, keys } = app()
        return phoneSeparator({
          setting: settings.meetings.separateSpeakers,
          openAI: isOpenAITranscription(settings.transcription),
          baseUrl: settings.transcription.baseUrl,
          apiKey: keys.transcription?.trim() || null,
          fetch: appFetch,
          now: Date.now(),
        })
      },
      languageModel: () => app().providers.languageModel(),
      translate: (...args) => sharedNotetaker().translateLines(...args),
      onChanged: () => live?.dataChanged(),
    })
  }
  return sharedSpeakers
}

function sharedNotetaker(): Notetaker {
  if (!shared) {
    shared = new Notetaker({
      get store() {
        return app().repository.meetings
      },
      capture,
      audio: meetingAudioFiles,
      language: () => app().settings.language,
      transcribe: (request) => app().providers.transcribe(request),
      openStream: (options) => {
        const { transcription } = app().settings
        const apiKey = app().keys.transcription?.trim() || null
        if (!streamingEnabled(transcription) || !apiKey) return null
        const { model, delay } = streamingModel(transcription)
        return new RealtimeTranscriber({ baseUrl: transcription.baseUrl, apiKey, model, delay, connect: nativeRealtimeConnect() }).start(options)
      },
      languageModel: () => app().providers.languageModel(),
      vocabulary: async () => {
        const name = app().settings.userName.trim()
        return glossary(await app().repository.listDictionary(), name ? [name] : [])
      },
      currentEvent: () => (app().settings.meetings.calendar ? currentCalendarEvent() : Promise.resolve(null)),
      findEvent: (id) => (app().settings.meetings.calendar ? findCalendarEvent(id) : Promise.resolve(null)),
      onChanged: () => live?.dataChanged(),
      onTodosChanged: () => live?.dataChanged(),
      speakers: roomSpeakers(),
    })
  }
  return shared
}

/** The Notetaker, with the app's settings, keys and database. */
export function MeetingsProvider({ children }: { children: ReactNode }) {
  const { settings, keys, providers, repository, dataChanged } = useApp()
  live = { settings, keys, providers, repository, dataChanged }
  const notetaker = sharedNotetaker()
  const [unfinished, setUnfinished] = useState<UnfinishedMeeting[]>([])

  const refreshUnfinished = useCallback(() => {
    notetaker.unfinished().then(setUnfinished, () => setUnfinished([]))
  }, [notetaker])

  // At launch: a recording the native side holds that this JavaScript instance does not own
  // belongs to one that is gone (a reload); end it so it is offered as unfinished. Then tidy up
  // and look for leftovers.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      await endOrphanedRecording(UndertoneMeeting).catch(() => false)
      await notetaker.pruneAudio().catch(() => 0)
      // Markdown files shared in an earlier run have been handed over.
      removeSharedMarkdown()
      if (!cancelled) refreshUnfinished()
    })()
    return () => {
      cancelled = true
    }
  }, [notetaker, refreshUnfinished])

  // Finishing, or a meeting being written up, changes what is unfinished.
  useEffect(() => {
    let last = notetaker.getState()
    return notetaker.subscribe((state) => {
      if ((last.status !== 'idle' && state.status === 'idle') || last.finishing !== state.finishing) refreshUnfinished()
      last = state
    })
  }, [notetaker, refreshUnfinished])

  // "Take notes?" reminders: rescheduled when the setting changes and whenever the app comes back.
  const reminders = settings.meetings.calendar && settings.meetings.eventReminders
  useEffect(() => {
    void refreshEventReminders(reminders)
    const subscription = SystemAppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshEventReminders(reminders)
    })
    return () => subscription.remove()
  }, [reminders])

  // A recording kept only for telling voices apart goes once that is switched off or no longer
  // possible, and after its days are up (checked whenever the app comes back).
  const speakers = roomSpeakers()
  const canSeparate = speakers.available()
  useEffect(() => {
    if (!canSeparate) void notetaker.pruneAudio().catch(() => 0)
    const subscription = SystemAppState.addEventListener('change', (next) => {
      if (next === 'active') void notetaker.pruneAudio().catch(() => 0)
    })
    return () => subscription.remove()
  }, [notetaker, canSeparate])

  const value = useMemo<Meetings>(() => ({ notetaker, speakers, unfinished, refreshUnfinished }), [notetaker, speakers, unfinished, refreshUnfinished])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
