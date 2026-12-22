import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react'
import type { PillEdge } from '@shared/ipc'
import { shortcutLabels } from '@shared/keys'
import { bridge } from '../shared/bridge'
import type { EndCountdown } from '@undertone/core/calls'
import type { Speaker } from '@undertone/core/types'
import type { RecentRule } from '@shared/types'
import { useAppInfo, useDictationState, useElapsed, useMeetingState, useSettings } from '../shared/hooks'
import { AUDIO_BITS_PER_SECOND, AUDIO_MIME_TYPE, RollingRecorder, type RecorderLike } from './meetingAudio'
import { PcmCapture, openLineInput, openMicrophone, openSystemAudio } from './recorder'
import { playCue } from './sounds'

/** Relative height of each bar, giving the meter its rounded silhouette. */
const BAR_SHAPE = [0.4, 0.62, 0.84, 1, 0.84, 0.62, 0.4]

/** Speech sits low on a linear loudness scale; this spreads it across the meter. */
function loudnessToMeter(rms: number): number {
  return Math.min(1, Math.sqrt(rms) * 2.2)
}

/** Owns the microphone on behalf of the main process, which tells it when to record. */
function useMicrophone(onLevel: (level: number) => void): void {
  const levelRef = useRef(onLevel)
  levelRef.current = onLevel

  useEffect(() => {
    interface Recording {
      sessionId: string
      mic: PcmCapture
      /** Set once nothing more from this recording should reach the main process. */
      discarded: boolean
    }
    let active: Recording | null = null

    const discard = (): void => {
      if (!active) return
      active.discarded = true
      active.mic.close()
      active = null
    }

    const offCommand = bridge.on('recorder:command', (command) => {
      const { sessionId } = command
      if (command.type === 'start') {
        discard()
        const recording: Recording = {
          sessionId,
          discarded: false,
          mic: new PcmCapture({
            onLevel: (level) => levelRef.current(level),
            onChunk: (pcm) => {
              if (!recording.discarded) {
                bridge.send('recorder:event', { type: 'chunk', sessionId, pcm: pcm.buffer as ArrayBuffer })
              }
            },
          }),
        }
        active = recording
        recording.mic.start(() => openMicrophone(command.deviceId)).then(
          () => {
            if (!recording.discarded) bridge.send('recorder:event', { type: 'started', sessionId })
          },
          (error: Error) => {
            if (!recording.discarded) {
              bridge.send('recorder:event', { type: 'error', sessionId, message: error.message })
            }
          },
        )
      } else if (active?.sessionId === sessionId) {
        if (command.type === 'cancel') {
          discard()
          return
        }
        // Keep delivering until the tail has been flushed, then report the end.
        const recording = active
        active = null
        void recording.mic.stop().then(() => bridge.send('recorder:event', { type: 'stopped', sessionId }))
      }
    })
    const offSound = bridge.on('sound:play', playCue)
    return () => {
      offCommand()
      offSound()
      discard()
    }
  }, [])
}

/**
 * Records a meeting on two channels for the main process: the microphone ("me") and, when it
 * can be opened, the audio the computer is playing ("others").
 */
function useMeetingCapture(): void {
  useEffect(() => {
    interface Session {
      meetingId: string
      captures: PcmCapture[]
      /** Compressed recordings of each channel, when the meeting's audio is being kept. */
      recordings: RollingRecorder[]
    }
    let active: Session | null = null
    const discard = (session: Session | null): void => {
      session?.captures.forEach((capture) => capture.close())
      session?.recordings.forEach((recording) => void recording.stop())
    }

    const offCommand = bridge.on('meetingCapture:command', (command) => {
      const { meetingId } = command
      if (command.type === 'stop') {
        const session = active?.meetingId === meetingId ? active : null
        // Chunks keep flowing until each capture has flushed its tail, and the compressed
        // recordings hand over their last piece, before the main process hears "stopped".
        void Promise.all([
          ...(session?.recordings ?? []).map((recording) => recording.stop()),
          ...(session?.captures ?? []).map((capture) => capture.stop()),
        ]).then(() => {
          if (active === session) active = null
          bridge.send('meetingCapture:event', { type: 'stopped', meetingId })
        })
        return
      }

      discard(active)
      const session: Session = { meetingId, captures: [], recordings: [] }
      active = session
      /** Starts keeping a compressed copy of a channel that is already capturing. */
      const keep = (speaker: Speaker, capture: PcmCapture): void => {
        const stream = capture.monoStream() ?? capture.mediaStream
        if (!command.keepAudio || !stream || typeof MediaRecorder === 'undefined') return
        const mimeType = MediaRecorder.isTypeSupported(AUDIO_MIME_TYPE) ? AUDIO_MIME_TYPE : 'audio/webm'
        try {
          const recording = new RollingRecorder({
            // The DOM types its handlers with `this` and event classes; the shapes used are the same.
            // Mono at a speech bit rate: parts stay small enough to upload as they are.
            create: () => new MediaRecorder(stream, { mimeType, audioBitsPerSecond: AUDIO_BITS_PER_SECOND }) as unknown as RecorderLike,
            onData: (part, data) => {
              if (active === session) bridge.send('meetingCapture:event', { type: 'audio', meetingId, channel: speaker, part, data })
            },
          })
          recording.start()
          session.recordings.push(recording)
        } catch {
          // Transcription goes on without a saved copy of the audio.
        }
      }
      const channel = (speaker: Speaker): PcmCapture => {
        const capture = new PcmCapture({
          onLevel: () => {},
          onChunk: (pcm) => {
            if (active === session) {
              bridge.send('meetingCapture:event', { type: 'chunk', meetingId, channel: speaker, pcm: pcm.buffer as ArrayBuffer })
            }
          },
        })
        session.captures.push(capture)
        return capture
      }

      void (async () => {
        try {
          const mic = channel('me')
          await mic.start(() => openMicrophone(command.micDeviceId))
          if (active === session) keep('me', mic)
        } catch (error) {
          if (active === session) active = null
          bridge.send('meetingCapture:event', { type: 'error', meetingId, message: (error as Error).message })
          return
        }
        let systemAudio = false
        let warning: string | null = null
        if (command.systemAudio !== 'off') {
          try {
            const others = channel('others')
            await others.start(() =>
              command.systemAudio === 'device' ? openLineInput(command.systemDeviceId) : openSystemAudio(),
            )
            if (active === session) keep('others', others)
            systemAudio = true
          } catch {
            warning =
              'Only your microphone is being recorded: the audio from the other side could not be opened. Check the system audio source in Settings.'
          }
        }
        if (active === session) bridge.send('meetingCapture:event', { type: 'started', meetingId, systemAudio, warning })
        else discard(session)
      })()
    })
    return () => {
      offCommand()
      discard(active)
    }
  }, [])
}

/** The rule just saved by voice, while it can still be undone. */
function useRecentRule(): RecentRule | null {
  const [rule, setRule] = useState<RecentRule | null>(null)
  useEffect(() => {
    void bridge.invoke('style:recentRule').then(setRule)
    return bridge.on('style:recentRuleChanged', setRule)
  }, [])
  return rule
}

/** The countdown before a detected call's notes end by themselves, with seconds left. */
function useEndCountdown(): { countdown: EndCountdown; seconds: number } | null {
  const [countdown, setCountdown] = useState<EndCountdown | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    void bridge.invoke('calls:countdown').then(setCountdown)
    return bridge.on('calls:countdownChanged', setCountdown)
  }, [])
  const running = countdown !== null && !countdown.paused
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [running, countdown])
  if (!countdown) return null
  const remaining = countdown.endsAt === null ? countdown.remainingMs : Math.max(0, countdown.endsAt - now)
  return { countdown, seconds: Math.ceil(remaining / 1000) }
}

/** Report just the visible target. Resizing the native panel on hover can move it on macOS. */
function usePillHover(
  targetRef: RefObject<HTMLDivElement | null> | null,
  dock: RefObject<HTMLDivElement | null>,
  showDetails: boolean,
  edge: PillEdge,
): boolean {
  const [hovered, setHovered] = useState(false)
  useEffect(() => bridge.on('pill:hover', setHovered), [])
  useLayoutEffect(() => {
    bridge.send('pill:layout', showDetails ? 'details' : 'controls')
  }, [showDetails])
  useLayoutEffect(() => {
    const target = targetRef?.current
    if (!target) {
      bridge.send('pill:hitArea', null)
      return
    }

    const report = (): void => {
      const box = target.getBoundingClientRect()
      const pad = 2
      bridge.send('pill:hitArea', {
        x: Math.floor(box.left) - pad,
        y: Math.floor(box.top) - pad,
        width: Math.ceil(box.width) + pad * 2,
        height: Math.ceil(box.height) + pad * 2,
      })
    }
    const observer = new ResizeObserver(report)
    observer.observe(target)
    if (dock.current) observer.observe(dock.current)
    window.addEventListener('resize', report)
    report()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [targetRef, dock, showDetails, edge])
  return hovered
}

/** A round button inside the recording capsule: discard (✕) or finish (✓). */
function RecordingButton({ kind, label }: { kind: 'cancel' | 'finish'; label: string }) {
  return (
    <button
      type="button"
      className={`rec-button rec-${kind}`}
      aria-label={label}
      title={label}
      // The pill never takes focus from the app being dictated into.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void bridge.invoke(kind === 'cancel' ? 'dictation:cancel' : 'dictation:stop')}
    >
      {kind === 'cancel' ? (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true">
          <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.5 10.5l3 3 6-7" />
        </svg>
      )}
    </button>
  )
}

type PillAction = 'dictate' | 'meeting' | 'links'

/** Round icon buttons the idle capsule opens into, with a label for the one pointed at. */
function PillActions({
  links,
  meetingRecording,
  shortcutFor,
}: {
  links: boolean
  meetingRecording: boolean
  shortcutFor: (action: PillAction) => string
}) {
  const [pointed, setPointed] = useState<PillAction | null>(null)
  const actions: { id: PillAction; name: string; run: () => void; icon: ReactNode }[] = [
    {
      id: 'dictate',
      name: 'Dictate',
      run: () => void bridge.invoke('pill:dictate'),
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <rect x="7" y="2.5" width="6" height="10" rx="3" />
          <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0" />
          <path d="M10 15v2.5" />
        </svg>
      ),
    },
    {
      id: 'meeting',
      name: meetingRecording ? 'Stop meeting notes' : 'Meeting notes',
      run: () => void bridge.invoke('pill:meeting'),
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <circle cx="10" cy="10" r="6.5" />
          <circle cx="10" cy="10" r="3" fill="currentColor" stroke="none" />
        </svg>
      ),
    },
  ]
  if (links) {
    actions.push({
      id: 'links',
      name: 'Links',
      run: () => void bridge.invoke('links:showPicker'),
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1" />
          <path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1" />
        </svg>
      ),
    })
  }
  const current = actions.find((action) => action.id === pointed)
  const shortcut = current ? shortcutFor(current.id) : ''
  return (
    <>
      {current && (
        <span className="pill-label" role="status">
          {shortcut ? `${current.name} · ${shortcut}` : current.name}
        </span>
      )}
      {actions.map((action) => {
        const keys = shortcutFor(action.id)
        return (
          <button
            key={action.id}
            type="button"
            className={`pill-button pill-${action.id}${action.id === 'meeting' && meetingRecording ? ' is-recording' : ''}`}
            aria-label={keys ? `${action.name} (${keys})` : action.name}
            // The pill never takes focus from the app being dictated into.
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setPointed(action.id)}
            onMouseLeave={() => setPointed((was) => (was === action.id ? null : was))}
            onClick={action.run}
          >
            {action.icon}
          </button>
        )
      })}
    </>
  )
}

/** True while a desktop (Space) switch settles; the pill hides, then fades in at its new height. */
function useSpaceSwitching(): boolean {
  const [switching, setSwitching] = useState(false)
  useEffect(() => bridge.on('pill:switching', setSwitching), [])
  return switching
}

export function Pill() {
  const state = useDictationState()
  const meeting = useMeetingState()
  const meetingClock = useElapsed(meeting.status === 'recording' ? meeting.startedAt : null)
  const [settings] = useSettings()
  const info = useAppInfo(30_000)
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  const dragPointer = useRef<{ id: number; x: number; y: number } | null>(null)
  // Browsers dispatch a click after pointerup, even when the button moved with the pointer.
  const dragged = useRef(false)
  const cancelDrag = useCallback(() => {
    if (dragPointer.current === null) return
    dragPointer.current = null
    bridge.send('pill:drag', { type: 'cancel' })
  }, [])
  useEffect(() => {
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('blur', cancelDrag)
      cancelDrag()
    }
  }, [cancelDrag])
  // Check pointerup too, since a quick drag can finish before the next pointermove.
  const trackDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const start = dragPointer.current
    if (start?.id !== event.pointerId) return
    const released = event.type === 'pointerup'
    if (!released && !(event.buttons & 1)) return cancelDrag()
    if (!dragged.current && Math.hypot(event.screenX - start.x, event.screenY - start.y) < 4) {
      if (released) cancelDrag()
      return
    }
    dragged.current = true
    if (released) dragPointer.current = null
    bridge.send('pill:drag', {
      type: released ? 'drop' : 'move',
      x: Math.round(event.screenX),
      y: Math.round(event.screenY),
    })
  }
  const capsule = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState<PillEdge>('bottom')
  useLayoutEffect(() => bridge.on('pill:placement', (nextEdge, snap) => {
    setEdge(nextEdge)
    if (snap && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      capsule.current?.animate(
        [{ boxShadow: '0 0 0 3px var(--pill-accent)' }, { boxShadow: '0 0 0 7px transparent' }],
        { duration: 260, easing: 'ease-out' },
      )
    }
  }), [])
  const dock = useRef<HTMLDivElement>(null)
  const toast = useRef<HTMLDivElement>(null)
  const level = useRef(0)
  const recentRule = useRecentRule()
  const ending = useEndCountdown()

  useMicrophone((rms) => {
    level.current = Math.max(level.current, loudnessToMeter(rms))
  })
  useMeetingCapture()

  const listening = state.phase === 'listening'
  useEffect(() => {
    if (!listening) return
    let frame = 0
    let shown = 0
    const tick = (time: number): void => {
      // Rise quickly, fall slowly: the meter should feel responsive without flickering.
      shown += (level.current - shown) * (level.current > shown ? 0.5 : 0.18)
      level.current *= 0.86
      bars.current.forEach((bar, index) => {
        if (!bar) return
        const wobble = 0.82 + 0.18 * Math.sin(time / 90 + index * 1.7)
        const height = 0.14 + 0.86 * shown * (BAR_SHAPE[index] ?? 1) * wobble
        bar.style.transform = `scaleY(${height.toFixed(3)})`
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [listening])

  const platform = info?.platform ?? 'darwin'
  const keys = (shortcut: string[] | undefined): string => shortcutLabels(shortcut ?? [], platform).join(' + ')
  // Hands-free needs no hint: the pill's own discard and finish buttons say how to end it.
  const hint = listening && state.mode === 'command' ? 'Say what to do with the selected text' : null

  const idle = state.phase === 'idle'
  const inMeeting = meeting.status !== 'idle'
  const hidden = idle && !state.message && !inMeeting && settings?.pill.showWhenIdle === false
  const canUndo = idle && !!recentRule && state.message === recentRule.message
  const linksEnabled = settings?.links.enabled === true
  const canOpen = idle && !state.message && !hidden && !ending
  const target = canUndo || ending ? toast : canOpen || listening ? capsule : null
  const hovered = usePillHover(target, dock, inMeeting || !!state.message || !!hint || !!ending, edge) && canOpen
  const cancelKeys = keys(settings?.shortcuts.cancel)
  const finishKeys = keys(state.locked && settings?.shortcuts.handsFree?.length ? settings.shortcuts.handsFree : settings?.shortcuts.pushToTalk)
  const shortcutFor = (action: PillAction): string => {
    const shortcuts = settings?.shortcuts
    if (action === 'dictate') return keys(shortcuts?.handsFree?.length ? shortcuts.handsFree : shortcuts?.pushToTalk)
    if (action === 'meeting') return keys(shortcuts?.meetingRecorder)
    return keys(shortcuts?.fetchLinks)
  }
  const buttonCount = linksEnabled ? 3 : 2
  const switching = useSpaceSwitching()
  const classes = [switching ? 'is-switching' : '', 'stage', `edge-${edge}`, `phase-${state.phase}`, `mode-${state.mode}`, hidden ? 'is-hidden' : '', hovered ? 'is-hovered' : '']

  return (
    <div className={classes.join(' ')}>
      {ending ? (
        <div
          className={`toast toast-action toast-countdown${ending.countdown.paused ? ' is-paused' : ''}`}
          ref={toast}
          title={ending.countdown.detail}
          onMouseEnter={() => bridge.send('calls:bannerHover', true)}
          onMouseLeave={() => bridge.send('calls:bannerHover', false)}
        >
          <span className="countdown-ring" aria-hidden="true">
            {ending.seconds}
          </span>
          <span className="toast-text">
            <span className="countdown-title">
              Ending notes in {ending.seconds} s{ending.countdown.paused ? ' · paused' : ''}
            </span>
            <span className="countdown-detail">{ending.countdown.detail}</span>
          </span>
          <button type="button" className="toast-button" onClick={() => void bridge.invoke('calls:keepRecording')}>
            Keep recording
          </button>
        </div>
      ) : state.message && canUndo ? (
        <div className="toast toast-action" ref={toast}>
          <span className="toast-check" aria-hidden="true">
            ✓
          </span>
          <span className="toast-text">{state.message}</span>
          <button type="button" className="toast-button" onClick={() => void bridge.invoke('style:undoRule')}>
            Undo
          </button>
        </div>
      ) : state.message ? (
        <div className={state.phase === 'error' ? 'toast toast-error' : 'toast'}>{state.message}</div>
      ) : hint ? (
        <div className="toast toast-hint">{hint}</div>
      ) : null}

      <div className="dock" ref={dock}>
        {inMeeting && (
          <div className={`meeting-chip meeting-${meeting.status}`}>
            <span className="meeting-dot" />
            {meeting.status === 'recording' ? meetingClock : meeting.status === 'starting' ? 'Starting' : 'Writing notes'}
          </div>
        )}
        <div
          className="capsule"
          ref={capsule}
          style={{ '--buttons': buttonCount } as CSSProperties}
          onPointerDown={(event) => {
            if (dragPointer.current || !event.isPrimary || event.button !== 0) return
            // Capture on the button itself so a stationary press keeps its native click target.
            const target = (event.target as Element).closest('button') ?? event.currentTarget
            target.setPointerCapture(event.pointerId)
            dragPointer.current = { id: event.pointerId, x: event.screenX, y: event.screenY }
            dragged.current = false
            // Keep the grabbed button under the pointer. Centre on the new axis when turning a corner.
            const offset = edge === 'bottom'
              ? { x: event.clientX - window.innerWidth / 2, y: 0 }
              : { x: 0, y: event.clientY - window.innerHeight / 2 }
            bridge.send('pill:drag', { type: 'start', offset })
          }}
          onPointerMove={trackDrag}
          onPointerUp={trackDrag}
          onClickCapture={(event) => {
            if (!dragged.current || event.detail === 0) return
            event.preventDefault()
            event.stopPropagation()
          }}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
        >
        {hovered && (
          <PillActions links={linksEnabled} meetingRecording={meeting.status === 'recording'} shortcutFor={shortcutFor} />
        )}
        {listening && (
          <>
            <RecordingButton kind="cancel" label={cancelKeys ? `Discard (${cancelKeys})` : 'Discard'} />
            {state.mode === 'command' && <span className="tag">Command</span>}
            <span className="meter">
              {BAR_SHAPE.map((_, index) => (
                <span
                  key={index}
                  className="bar"
                  ref={(element) => {
                    bars.current[index] = element
                  }}
                />
              ))}
            </span>
            <RecordingButton kind="finish" label={finishKeys ? `Finish (${finishKeys})` : 'Finish'} />
          </>
        )}
        {(state.phase === 'initializing' || state.phase === 'processing') && (
          <span className="dots">
            <span />
            <span />
            <span />
          </span>
        )}
          {state.phase === 'error' && <span className="glyph">!</span>}
        </div>
      </div>
    </div>
  )
}
