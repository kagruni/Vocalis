import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { encodeWav } from '@undertone/core/audio'
import { changedNames, talkTimes } from '@undertone/core/speakers'
import type { MeetingDetail, MeetingSegment, MeetingSpeaker, Person, VoiceClip } from '@undertone/core/types'
import type { SpeakerClip, SpeakerTarget } from '@shared/types'
import { bridge } from '../shared/bridge'
import { useSettings } from '../shared/hooks'
import { Icon } from './components'

// Naming the voices in a meeting (phase 7f): a strip of the voices above the transcript, a
// popover to say who each one is, merge voices, and fix single lines.

function talkLabel(ms: number): string {
  const total = Math.round(ms / 1000)
  if (total < 60) return `${total}s`
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`
}

/** Plays a voice clip; one at a time across the page. */
let stopCurrent: (() => void) | null = null

async function decodeClip(clip: Extract<SpeakerClip, { kind: 'webm' }>): Promise<{ buffer: AudioBuffer; context: AudioContext }> {
  const context = new AudioContext()
  const buffer = await context.decodeAudioData(clip.data.slice().buffer)
  return { buffer, context }
}

export async function playClip(clip: SpeakerClip, onEnd: () => void): Promise<void> {
  stopCurrent?.()
  if (clip.kind === 'none') throw new Error(clip.message)
  if (clip.kind === 'wav') {
    const url = URL.createObjectURL(new Blob([clip.data.slice().buffer], { type: 'audio/wav' }))
    const audio = new Audio(url)
    const done = (): void => {
      URL.revokeObjectURL(url)
      if (stopCurrent === stop) stopCurrent = null
      onEnd()
    }
    const stop = (): void => {
      audio.pause()
      done()
    }
    stopCurrent = stop
    audio.onended = done
    await audio.play()
    return
  }
  // Only the compressed recording is left: decode it here and play the stretch.
  const { buffer, context } = await decodeClip(clip)
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  const stop = (): void => {
    try {
      source.stop()
    } catch {
      // Already stopped.
    }
  }
  source.onended = () => {
    void context.close()
    if (stopCurrent === stop) stopCurrent = null
    onEnd()
  }
  stopCurrent = stop
  source.start(0, clip.offsetMs / 1000, clip.durationMs / 1000)
}

/** A clip as 16 kHz mono WAV, decoding the compressed recording when that is all there is. */
async function clipAsWav(clip: SpeakerClip): Promise<Uint8Array> {
  if (clip.kind === 'none') throw new Error(clip.message)
  if (clip.kind === 'wav') return clip.data
  const { buffer, context } = await decodeClip(clip)
  void context.close()
  const rate = 16_000
  const offline = new OfflineAudioContext(1, Math.ceil((clip.durationMs / 1000) * rate), rate)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start(0, clip.offsetMs / 1000, clip.durationMs / 1000)
  const rendered = await offline.startRendering()
  const samples = rendered.getChannelData(0)
  const pcm = new Int16Array(samples.length)
  for (let index = 0; index < samples.length; index++) pcm[index] = Math.max(-32768, Math.min(32767, Math.round(samples[index]! * 32767)))
  return encodeWav(pcm)
}

/** Closes a popover on a click elsewhere, Escape, or a window resize. */
function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (!root.current?.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [open, root, close])
}

/** Where a popover opens: below the element that opened it, kept inside the window. */
function anchorBelow(element: HTMLElement, width = 300): { top: number; left: number } {
  const rect = element.getBoundingClientRect()
  return { top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) }
}

interface Choice {
  key: string
  label: string
  detail?: string
  inMeeting: boolean
  target: SpeakerTarget
}

/** People to pick from, attendees first, filtered by what was typed, plus "Add …" for a new name. */
function useChoices(meeting: MeetingDetail, query: string, exclude?: string | null): { choices: Choice[]; addName: string | null } {
  const [people, setPeople] = useState<Person[]>([])
  useEffect(() => {
    void bridge.invoke('people:list').then(setPeople)
  }, [])
  return useMemo(() => {
    const attendees = new Set(meeting.participants.map((name) => name.trim().toLowerCase()))
    const q = query.trim().toLowerCase()
    const seen = new Set<string>()
    const choices: Choice[] = []
    for (const person of people) {
      const name = person.name.toLowerCase()
      if (exclude && person.name === exclude) continue
      if (q && !name.includes(q) && !(person.email ?? '').toLowerCase().includes(q)) continue
      seen.add(name)
      choices.push({
        key: person.id,
        label: person.name,
        detail: person.email ?? undefined,
        inMeeting: attendees.has(name) || (!!person.email && attendees.has(person.email.toLowerCase())),
        target: { personId: person.id },
      })
    }
    // Attendees from the invite who are not people yet.
    for (const name of meeting.participants) {
      const lower = name.trim().toLowerCase()
      if (!lower || seen.has(lower) || (q && !lower.includes(q)) || name === exclude) continue
      seen.add(lower)
      choices.push({ key: `invite:${lower}`, label: name.trim(), inMeeting: true, target: { name: name.trim() } })
    }
    choices.sort((a, b) => Number(b.inMeeting) - Number(a.inMeeting) || a.label.localeCompare(b.label))
    const typed = query.replace(/\s+/g, ' ').trim()
    const addName = typed && !seen.has(typed.toLowerCase()) ? typed : null
    return { choices: choices.slice(0, 30), addName }
  }, [people, meeting.participants, query, exclude])
}

/** "Who is this?": a search box over people, with attendees tagged, and "Add" for a new name. */
function PeoplePicker({
  meeting,
  current,
  extra,
  onPick,
}: {
  meeting: MeetingDetail
  current: string | null
  /** Voices of the meeting offered too (for "only this line"). */
  extra?: { key: string; label: string; target: SpeakerTarget }[]
  onPick(target: SpeakerTarget, label: string): void
}) {
  const [query, setQuery] = useState('')
  const { choices, addName } = useChoices(meeting, query, current)
  return (
    <div className="people-picker">
      <input
        autoFocus
        className="people-search"
        value={query}
        placeholder="Type a name"
        aria-label="Name"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          const first = choices[0]
          if (addName) onPick({ name: addName }, addName)
          else if (first) onPick(first.target, first.label)
        }}
      />
      <div className="people-list" role="listbox">
        {extra?.map((item) => (
          <button key={item.key} type="button" role="option" aria-selected={false} className="menu-item people-item" onClick={() => onPick(item.target, item.label)}>
            <span className="menu-item-title">{item.label}</span>
            <span className="tag">Voice</span>
          </button>
        ))}
        {choices.map((choice) => (
          <button key={choice.key} type="button" role="option" aria-selected={false} className="menu-item people-item" onClick={() => onPick(choice.target, choice.label)}>
            <span className="menu-item-title">{choice.label}</span>
            {choice.inMeeting && <span className="tag is-accent">In this meeting</span>}
          </button>
        ))}
        {addName && (
          <button type="button" className="menu-item people-item is-add" onClick={() => onPick({ name: addName }, addName)}>
            <span className="menu-item-title">
              <Icon name="plus" /> Add “{addName}”
            </span>
          </button>
        )}
        {choices.length === 0 && !addName && !extra?.length && <p className="people-empty">Type the name of the person speaking.</p>}
      </div>
    </div>
  )
}

/** Offers to keep a clip of a voice once it is named, when remembering voices is on. */
function useRememberOffer(meetingId: string): {
  offer: { speaker: MeetingSpeaker; personId: string } | null
  consider(speaker: MeetingSpeaker): void
  answer(keep: boolean): void
  error: string | null
} {
  const [settings] = useSettings()
  const [offer, setOffer] = useState<{ speaker: MeetingSpeaker; personId: string } | null>(null)
  const [clips, setClips] = useState<VoiceClip[]>([])
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(new Set<string>())
  useEffect(() => {
    const load = (): void => void bridge.invoke('voices:list').then(setClips)
    load()
    return bridge.on('voices:changed', load)
  }, [])
  return {
    offer,
    error,
    consider(speaker) {
      // Only a name the user gave or confirmed; not a suggestion, nor a merge.
      if (!settings?.speakers.rememberVoices || !speaker.personId || speaker.nameSource !== 'user' || speaker.channel !== 'others') return
      if (asked.current.has(speaker.personId) || clips.some((clip) => clip.personId === speaker.personId)) return
      asked.current.add(speaker.personId)
      setOffer({ speaker, personId: speaker.personId })
    },
    answer(keep) {
      const current = offer
      setOffer(null)
      if (!keep || !current) return
      setError(null)
      void bridge
        .invoke('meetings:speakerClip', current.speaker.id)
        .then(clipAsWav)
        .then((wav) => bridge.invoke('voices:save', current.personId, wav, meetingId))
        .catch((failure: Error) => setError(failure.message))
    },
  }
}

/**
 * The voices of a meeting above its transcript: speaking time, a clip to listen to, and a
 * popover to say who each is. Shows the separation step's progress and failures too.
 */
export function SpeakerStrip({ meeting, live }: { meeting: MeetingDetail; live: boolean }) {
  const speakers = meeting.speakers ?? []
  const times = useMemo(() => talkTimes(meeting.segments), [meeting.segments])
  const voices = speakers.filter((speaker) => times.has(speaker.id) || speaker.channel === 'others')
  const [open, setOpen] = useState<{ speakerId: string; top: number; left: number } | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  /** Names the user gave that a retry would replace, while asking whether to go ahead. */
  const [retryWarning, setRetryWarning] = useState<string[] | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const remember = useRememberOffer(meeting.id)
  useDismiss(open !== null, root, () => setOpen(null))

  const status = meeting.speakerStatus ?? null
  const unnamed = voices.filter((speaker) => !speaker.personId && /^Speaker \d+$/.test(speaker.label)).length
  if (voices.length === 0 && status !== 'running' && status !== 'failed' && status !== 'unavailable') return null

  const play = (speaker: MeetingSpeaker): void => {
    setError(null)
    if (playing === speaker.id) {
      stopCurrent?.()
      setPlaying(null)
      return
    }
    setPlaying(speaker.id)
    void bridge
      .invoke('meetings:speakerClip', speaker.id)
      .then((clip) => playClip(clip, () => setPlaying((current) => (current === speaker.id ? null : current))))
      .catch((failure: Error) => {
        setPlaying(null)
        setError(failure.message)
      })
  }
  const retry = (replaceNames = false): void => {
    setError(null)
    // Separating again replaces the other side's voices; names the user gave would go with them.
    const given = [...new Set(speakers.filter((speaker) => speaker.channel === 'others' && speaker.nameSource === 'user').map((speaker) => speaker.displayName))]
    if (given.length > 0 && !replaceNames) {
      setRetryWarning(given)
      return
    }
    setRetryWarning(null)
    setRetrying(true)
    void bridge
      .invoke('meetings:identifySpeakers', meeting.id, { replaceNames })
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setRetrying(false))
  }
  const named = (speaker: MeetingSpeaker, confirmed: boolean): void => {
    setOpen(null)
    if (confirmed) remember.consider(speaker)
  }
  const openSpeaker = open ? speakers.find((speaker) => speaker.id === open.speakerId) : null

  return (
    <div className="speaker-strip" ref={root}>
      <div className="speaker-strip-head">
        <span className="speaker-list-label">Speakers</span>
        {status === 'running' || retrying ? (
          <span className="speaker-status is-busy" role="status">
            <span className="spinner" aria-hidden="true" /> Identifying speakers…
          </span>
        ) : status === 'failed' ? (
          <span className="speaker-status is-bad">
            {meeting.speakerMessage ?? "Speakers couldn't be identified."}
            {' · '}
            <button type="button" className="link-button" onClick={() => retry()}>
              Retry
            </button>
          </span>
        ) : status === 'unavailable' ? (
          <span className="speaker-status">{meeting.speakerMessage}</span>
        ) : status === 'done' && meeting.speakerMessage ? (
          <span className="speaker-status">{meeting.speakerMessage}</span>
        ) : (
          !live &&
          unnamed > 0 && <span className="speaker-status">Assign speakers: name each voice and the whole transcript is relabelled.</span>
        )}
      </div>
      {voices.length > 0 && (
        <div className="speaker-chips">
          {voices.map((speaker) => (
            <div key={speaker.id} className={`speaker-card${speaker.nameSource === 'suggested' ? ' is-suggested' : ''}${open?.speakerId === speaker.id ? ' is-open' : ''}`}>
              <button
                type="button"
                className="speaker-card-play"
                aria-label={playing === speaker.id ? `Stop ${speaker.displayName}` : `Play ${speaker.displayName}`}
                title={playing === speaker.id ? 'Stop' : 'Play a few seconds'}
                onClick={() => play(speaker)}
                disabled={live}
              >
                <Icon name={playing === speaker.id ? 'stop' : 'play'} />
              </button>
              <button
                type="button"
                className="speaker-card-name"
                aria-haspopup="dialog"
                aria-expanded={open?.speakerId === speaker.id}
                disabled={live}
                onClick={(event) => {
                  const position = anchorBelow(event.currentTarget)
                  setOpen(open?.speakerId === speaker.id ? null : { speakerId: speaker.id, ...position })
                }}
              >
                <span className="speaker-card-title">
                  {speaker.displayName}
                  {speaker.nameSource === 'suggested' && <span className="tag is-warn">Suggested</span>}
                  {speaker.nameSource === 'live' && <span className="tag">From the call</span>}
                  {speaker.nameSource === 'voice' && <span className="tag">Recognised</span>}
                </span>
                <span className="speaker-card-time">{talkLabel(times.get(speaker.id) ?? 0)}</span>
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="row-warning">{error}</p>}
      {retryWarning && (
        <div className="notice notice-row" role="alertdialog" aria-label="Identify speakers again?">
          <span>
            Identifying speakers again replaces the other side's voices and their lines, so the names you gave ({retryWarning.join(', ')}) will be
            lost and need giving again.
          </span>
          <button type="button" className="button is-quiet" onClick={() => setRetryWarning(null)}>
            Cancel
          </button>
          <button type="button" className="button is-primary" onClick={() => retry(true)}>
            Retry anyway
          </button>
        </div>
      )}
      {remember.error && <p className="row-warning">{remember.error}</p>}
      {remember.offer && (
        <div className="notice notice-row remember-offer">
          <span>
            Keep a short voice clip of {remember.offer.speaker.displayName}, so they're recognised in later meetings? It's kept on this computer and
            sent to OpenAI only to recognise them in later meetings.
          </span>
          <button type="button" className="button is-quiet" onClick={() => remember.answer(false)}>
            Not now
          </button>
          <button type="button" className="button is-primary" onClick={() => remember.answer(true)}>
            Keep clip
          </button>
        </div>
      )}
      {open && openSpeaker && (
        <SpeakerPopover
          meeting={meeting}
          speaker={openSpeaker}
          position={open}
          others={voices.filter((speaker) => speaker.id !== openSpeaker.id)}
          onDone={named}
          onError={setError}
        />
      )}
    </div>
  )
}

function Popover({ position, label, children }: { position: { top: number; left: number }; label: string; children: ReactNode }) {
  return (
    <div className="menu speaker-popover" role="dialog" aria-label={label} style={{ top: position.top, left: position.left }}>
      {children}
    </div>
  )
}

/** Clicking a voice: rename from people (attendees first), add a name, confirm, or merge. */
function SpeakerPopover({
  meeting,
  speaker,
  position,
  others,
  onDone,
  onError,
}: {
  meeting: MeetingDetail
  speaker: MeetingSpeaker
  position: { top: number; left: number }
  others: MeetingSpeaker[]
  /** `confirmed`: the user said who this is (not a merge or a reset). */
  onDone(speaker: MeetingSpeaker, confirmed: boolean): void
  onError(message: string): void
}) {
  const [mode, setMode] = useState<'name' | 'merge'>('name')
  const run = (call: Promise<MeetingSpeaker>, confirmed = true): void => {
    void call.then((speaker) => onDone(speaker, confirmed)).catch((failure: Error) => onError(failure.message))
  }
  return (
    <Popover position={position} label={`Who is ${speaker.displayName}?`}>
      <div className="menu-label">{mode === 'name' ? `Who is ${speaker.displayName}?` : `${speaker.displayName} is the same person as…`}</div>
      {mode === 'name' ? (
        <>
          {speaker.nameSource === 'suggested' && (
            <button type="button" className="menu-item" onClick={() => run(bridge.invoke('meetings:confirmSpeaker', speaker.id))}>
              <span className="menu-item-title">
                <Icon name="check" /> Yes, it's {speaker.displayName}
              </span>
              <span className="menu-item-detail">Suggested from what was said</span>
            </button>
          )}
          <PeoplePicker
            meeting={meeting}
            current={speaker.personId ? speaker.displayName : null}
            onPick={(target) => {
              const who = 'speakerId' in target ? null : target
              if (who) run(bridge.invoke('meetings:nameSpeaker', speaker.id, who))
            }}
          />
          <div className="menu-divider" />
          {others.length > 0 && (
            <button type="button" className="menu-item" onClick={() => setMode('merge')}>
              <span className="menu-item-title">Same person as…</span>
              <span className="menu-item-detail">Merge two voices that are one person</span>
            </button>
          )}
          {speaker.personId && (
            <button type="button" className="menu-item" onClick={() => run(bridge.invoke('meetings:nameSpeaker', speaker.id, null), false)}>
              <span className="menu-item-title">Show as “{speaker.label}” again</span>
            </button>
          )}
          {!speaker.personId && speaker.nameSource === 'suggested' && (
            <button type="button" className="menu-item" onClick={() => run(bridge.invoke('meetings:nameSpeaker', speaker.id, null), false)}>
              <span className="menu-item-title">It's not {speaker.displayName}</span>
              <span className="menu-item-detail">Drop the suggestion and show a number</span>
            </button>
          )}
        </>
      ) : (
        <>
          {others.map((other) => (
            <button key={other.id} type="button" className="menu-item" onClick={() => run(bridge.invoke('meetings:mergeSpeakers', speaker.id, other.id), false)}>
              <span className="menu-item-title">{other.displayName}</span>
              <span className="menu-item-detail">All of {speaker.displayName}'s lines become {other.displayName}'s</span>
            </button>
          ))}
          <button type="button" className="menu-item" onClick={() => setMode('name')}>
            <span className="menu-item-title">Back</span>
          </button>
        </>
      )}
    </Popover>
  )
}

/**
 * The name on a transcript line, as a button: change the name for all of this voice's lines or
 * only this one, or split this line and the rest of the run off as a new voice.
 */
export function LineSpeaker({ meeting, segment, name }: { meeting: MeetingDetail; segment: MeetingSegment; name: string }) {
  const [open, setOpen] = useState<{ top: number; left: number; mode: 'menu' | 'all' | 'line' } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const root = useRef<HTMLSpanElement>(null)
  useDismiss(open !== null, root, () => setOpen(null))
  const speaker = meeting.speakers?.find((candidate) => candidate.id === segment.speakerId) ?? null
  // Only the other side's voices are told apart; the user's own lines stay theirs.
  // While recording or separating, the lines are about to change.
  if (segment.speaker !== 'others' || meeting.status !== 'ready' || meeting.speakerStatus === 'running') return <>{name}</>
  const done = (call: Promise<unknown>): void => {
    setOpen(null)
    void call.catch((failure: Error) => setError(failure.message))
  }
  const voices = (meeting.speakers ?? []).filter((candidate) => candidate.channel === 'others' && candidate.id !== segment.speakerId)
  return (
    <span className="line-speaker" ref={root}>
      <button
        type="button"
        className="line-speaker-button"
        aria-haspopup="dialog"
        title={error ?? 'Change who said this'}
        onClick={(event) => setOpen(open ? null : { ...anchorBelow(event.currentTarget), mode: 'menu' })}
      >
        {name}
      </button>
      {open && (
        <Popover position={open} label={`Who said this?`}>
          {open.mode === 'menu' ? (
            <>
              <div className="menu-label">Who said this?</div>
              {speaker && (
                <button type="button" className="menu-item" onClick={() => setOpen({ ...open, mode: 'all' })}>
                  <span className="menu-item-title">Change for all lines from this voice</span>
                  <span className="menu-item-detail">Every line {speaker.displayName} said is relabelled</span>
                </button>
              )}
              <button type="button" className="menu-item" onClick={() => setOpen({ ...open, mode: 'line' })}>
                <span className="menu-item-title">Change only this line</span>
              </button>
              {speaker && (
                <button type="button" className="menu-item" onClick={() => done(bridge.invoke('meetings:splitSpeaker', segment.id))}>
                  <span className="menu-item-title">Split from here</span>
                  <span className="menu-item-detail">This and the following lines of this run become a new voice</span>
                </button>
              )}
            </>
          ) : (
            <>
              <div className="menu-label">{open.mode === 'all' ? `Who is ${speaker?.displayName ?? 'this voice'}?` : 'Who said this line?'}</div>
              <PeoplePicker
                meeting={meeting}
                current={open.mode === 'all' && speaker?.personId ? speaker.displayName : null}
                extra={open.mode === 'line' ? voices.map((voice) => ({ key: voice.id, label: voice.displayName, target: { speakerId: voice.id } })) : undefined}
                onPick={(target) => {
                  if (open.mode === 'line') done(bridge.invoke('meetings:assignSegment', segment.id, target))
                  else if (speaker && !('speakerId' in target)) done(bridge.invoke('meetings:nameSpeaker', speaker.id, target))
                }}
              />
            </>
          )}
        </Popover>
      )}
    </span>
  )
}

/**
 * After voices are renamed: carry the new names into the notes (word for word) or write the
 * notes again. Shown when the notes were written with names that have since changed, or before
 * some of the voices were told apart.
 */
export function RefreshNamesBar({ meeting, onRegenerate }: { meeting: MeetingDetail; onRegenerate(): void }) {
  const [busy, setBusy] = useState(false)
  const speakers = meeting.speakers ?? []
  if (!meeting.summary.trim() || meeting.status !== 'ready' || !meeting.notesNames) return null
  const changes = changedNames(meeting.notesNames, speakers)
  const unknown = speakers.some((speaker) => speaker.channel === 'others' && !(speaker.id in meeting.notesNames!))
  if (changes.length === 0 && !unknown) return null
  return (
    <div className="notice notice-row refresh-names">
      <span>
        {changes.length > 0
          ? `Speakers were renamed since these notes were written (${changes.map((change) => `${change.from} → ${change.to}`).join(', ')}).`
          : 'Voices were told apart after these notes were written.'}
      </span>
      {changes.length > 0 && !unknown && (
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void bridge.invoke('meetings:refreshNames', meeting.id).finally(() => setBusy(false))
          }}
        >
          Refresh notes with new names
        </button>
      )}
      <button type="button" className={changes.length > 0 && !unknown ? 'button is-quiet' : 'button'} onClick={onRegenerate}>
        Write notes again
      </button>
    </div>
  )
}
