import { useEffect, useState } from 'react'
import { AUDIO_RETENTION_OPTIONS } from '@undertone/core/defaults'
import { DIARIZE_SHUTDOWN_AT } from '@undertone/core/speakers'
import type { DeepPartial, Settings, VoiceClip } from '@undertone/core/types'
import { CALL_APPS, CALL_SERVICE_NAMES, IGNORED_OFFER_LIMIT, type CallService } from '@undertone/core/calls'
import { bridge } from '../../../shared/bridge'
import { IconButton, Row, Section, Toggle } from '../../components'
import { cleanupServiceName } from '../../services'
import { useAudioInputs, type TabProps } from './fields'

/** What the "Never offer for" list can hold: call apps, and call sites in the browser. */
const IGNORABLE: { id: string; name: string }[] = [
  ...CALL_APPS.filter((app) => !app.browser).map((app) => ({ id: app.id, name: app.name })),
  ...(Object.entries(CALL_SERVICE_NAMES) as [CallService, string][]).map(([service, name]) => ({ id: `web:${service}`, name: `${name} in a browser` })),
]

/** Meeting recording, telling speakers apart, noticing calls, and the calendars that announce them. */
export function MeetingsTab({ settings, update }: TabProps) {
  const devices = useAudioInputs()
  const [feedDraft, setFeedDraft] = useState('')
  const [calendarStatus, setCalendarStatus] = useState<{ ok: boolean; detail: string } | 'loading' | null>(null)

  const refreshCalendar = (): void => {
    setCalendarStatus('loading')
    void bridge.invoke('calendar:refresh').then(setCalendarStatus)
  }
  const addFeed = (): void => {
    const url = feedDraft.trim()
    if (!url || settings.calendar.feeds.includes(url)) return
    setFeedDraft('')
    update({ calendar: { feeds: [...settings.calendar.feeds, url] } })
    setCalendarStatus(null)
  }

  return (
    <>
      <Section title="Meetings">
        <Row title="The other side of the call" detail="Your microphone is always recorded. This is where everyone else's voice comes from.">
          <select
            value={settings.meetings.systemAudio}
            onChange={(event) => update({ meetings: { systemAudio: event.target.value as typeof settings.meetings.systemAudio } })}
          >
            <option value="loopback">What this computer plays</option>
            <option value="device">A specific input device</option>
            <option value="off">Do not record it</option>
          </select>
        </Row>
        {settings.meetings.systemAudio === 'device' && (
          <Row title="Input device" detail="For example a virtual audio cable such as BlackHole that carries the call's sound.">
            <select
              value={settings.meetings.systemDeviceId ?? ''}
              onChange={(event) => update({ meetings: { systemDeviceId: event.target.value || null } })}
            >
              <option value="">System default</option>
              {devices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || `Input ${index + 1}`}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row
          title="Keep meeting audio"
          detail={
            settings.meetings.audioRetentionDays === 'off'
              ? 'No audio is saved, and recordings already kept are deleted.'
              : 'Saved on this computer only, so transcripts can be checked or redone later. Shortening this deletes older audio.'
          }
        >
          <select
            value={String(settings.meetings.audioRetentionDays)}
            onChange={(event) => {
              const value = event.target.value
              update({ meetings: { audioRetentionDays: value === 'off' || value === 'forever' ? value : Number(value) } })
            }}
          >
            {AUDIO_RETENTION_OPTIONS.map((option) => (
              <option key={option.label} value={String(option.value)}>
                {option.label}
              </option>
            ))}
          </select>
        </Row>
        <p className="card-note">
          Use headphones in meetings. Through speakers, your microphone also hears the other side and their words can appear twice.
        </p>
      </Section>

      <SpeakersSection settings={settings} update={update} />

      <Section title="Calls">
        <Row
          title="Notice calls"
          detail={
            settings.calls.switchedOff && !settings.calls.detect
              ? `Switched itself off after ${IGNORED_OFFER_LIMIT} offers went unanswered. Turn it on to be offered notes again.`
              : 'Watches which apps use the microphone, and while a browser does, the titles of its windows (on a Mac, also a call app’s), to offer notes when a call starts. Checked every few seconds; nothing is stored or sent anywhere.'
          }
        >
          <Toggle
            label="Notice calls"
            checked={settings.calls.detect}
            onChange={(detect) => update({ calls: detect ? { detect, switchedOff: false, ignoredOffers: 0 } : { detect } })}
          />
        </Row>
        <Row title="Offer notes when a calendar meeting starts" detail="The same card, when an event with a call link is about to begin.">
          <Toggle label="Offer notes when a calendar meeting starts" checked={settings.calendar.nudges} onChange={(nudges) => update({ calendar: { nudges } })} />
        </Row>
        <Row title="Take notes for every call" detail="Starts notes as soon as a call is noticed, without asking.">
          <Toggle label="Take notes for every call" checked={settings.calls.autoStart} onChange={(autoStart) => update({ calls: { autoStart } })} />
        </Row>
        <Row
          title="Ask the cleanup model when unsure a call ended"
          detail={`Notes end by themselves when the call app lets go of the microphone or the call tab closes, after a 15 second countdown you can stop. When someone says goodbye but the call goes on, this sends the last minute of the transcript to ${cleanupServiceName(settings)} to decide, at most every 3 minutes. Silence alone never sends it.`}
        >
          <Toggle label="Ask the cleanup model when unsure a call ended" checked={settings.calls.smartStop} onChange={(smartStop) => update({ calls: { smartStop } })} />
        </Row>
        <Row title="Never offer notes for" detail="Calls in these apps are left alone.">
          <div className="scope-chips">
            {settings.calls.ignoredApps.map((id) => (
              <span key={id} className="scope-chip">
                {IGNORABLE.find((option) => option.id === id)?.name ?? id}
                <button
                  type="button"
                  aria-label="Remove"
                  onClick={() => update({ calls: { ignoredApps: settings.calls.ignoredApps.filter((other) => other !== id) } })}
                >
                  ×
                </button>
              </span>
            ))}
            <select
              className="scope-add"
              value=""
              aria-label="Add an app"
              onChange={(event) => {
                const id = event.target.value
                if (id && !settings.calls.ignoredApps.includes(id)) update({ calls: { ignoredApps: [...settings.calls.ignoredApps, id] } })
              }}
            >
              <option value="">Add an app…</option>
              {IGNORABLE.filter((option) => !settings.calls.ignoredApps.includes(option.id)).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        </Row>
      </Section>

      <Section title="Calendar">
        {settings.calendar.feeds.map((feed) => (
          <Row key={feed} title={feedLabel(feed)} detail={feed.length > 70 ? `${feed.slice(0, 70)}…` : feed}>
            <IconButton
              icon="trash"
              label="Remove this calendar"
              danger
              onClick={() => update({ calendar: { feeds: settings.calendar.feeds.filter((other) => other !== feed) } })}
            />
          </Row>
        ))}
        <Row
          title="Add a calendar"
          detail="Paste its private iCal address. In Google Calendar: Settings, pick the calendar, “Secret address in iCal format”."
        >
          <span className="secret">
            <input
              className="text-setting"
              value={feedDraft}
              placeholder="https://…/basic.ics"
              spellCheck={false}
              onChange={(event) => setFeedDraft(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && addFeed()}
            />
            <button type="button" className="button" disabled={!feedDraft.trim()} onClick={addFeed}>
              Add
            </button>
          </span>
        </Row>
        {settings.calendar.feeds.length > 0 && (
          <Row title="Check the calendars" detail={calendarStatus && calendarStatus !== 'loading' ? calendarStatus.detail : undefined}>
            <button type="button" className="button" disabled={calendarStatus === 'loading'} onClick={refreshCalendar}>
              {calendarStatus === 'loading' ? 'Reading…' : 'Refresh now'}
            </button>
          </Row>
        )}
      </Section>
    </>
  )
}

/** Telling the other participants apart after a meeting, naming them, and the voice clips kept for that. */
function SpeakersSection({ settings, update }: { settings: Settings; update(patch: DeepPartial<Settings>): void }) {
  const [clips, setClips] = useState<VoiceClip[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const load = (): void => void bridge.invoke('voices:list').then(setClips)
    load()
    return bridge.on('voices:changed', load)
  }, [])
  const openai = settings.transcription.provider === 'openai'
  const retired = Date.now() >= DIARIZE_SHUTDOWN_AT
  const separating = settings.speakers.separate !== 'off'
  return (
    <Section title="Speakers">
      <Row
        title="Tell the other participants apart"
        detail={
          retired
            ? 'Unavailable: OpenAI retired its speaker model on 26 Feb 2027, so the other side stays as one voice.'
            : !openai
              ? 'Needs OpenAI as the speech-to-text service. Until then the other side stays as one voice.'
              : "After a meeting, the other side's recorded audio is sent to OpenAI to separate the voices, using your speech-to-text key. OpenAI shuts this model down on 26 Feb 2027."
        }
      >
        <select
          aria-label="Tell the other participants apart"
          value={settings.speakers.separate}
          onChange={(event) => update({ speakers: { separate: event.target.value as Settings['speakers']['separate'] } })}
        >
          <option value="openai">With OpenAI</option>
          <option value="off">Off</option>
        </select>
      </Row>
      <Row title="Suggest names" detail="The cleanup model reads the transcript and the invite to suggest who each voice is. Suggestions are marked until you confirm them.">
        <Toggle
          label="Suggest names"
          checked={settings.speakers.suggestNames}
          onChange={(suggestNames) => update({ speakers: { suggestNames } })}
        />
      </Row>
      <Row
        title="Remember voices"
        detail={
          separating
            ? 'When you name someone, offer to keep a short clip of their voice so they are recognised in later meetings. Clips are kept on this computer and sent to OpenAI only to recognise those people in later meetings: with an invite, only the clips of people invited. Switching this off deletes them.'
            : 'Needs speaker separation to be on.'
        }
      >
        <Toggle
          label="Remember voices"
          checked={settings.speakers.rememberVoices}
          onChange={(rememberVoices) => update({ speakers: { rememberVoices } })}
        />
      </Row>
      {clips.length > 0 && (
        <div className="voice-clips">
          <span className="speaker-list-label">Kept voices</span>
          {clips.map((clip) => (
            <div key={clip.personId} className="voice-clip">
              <span className="voice-clip-name">{clip.personName}</span>
              <span className="voice-clip-meta">
                {Math.round(clip.durationMs / 1000)} s · kept {new Date(clip.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
              </span>
              <button
                type="button"
                className="link-button is-danger"
                onClick={() => void bridge.invoke('voices:delete', clip.personId).catch((failure: Error) => setError(failure.message))}
              >
                Delete
              </button>
            </div>
          ))}
          {error && <p className="row-warning">{error}</p>}
        </div>
      )}
    </Section>
  )
}

function feedLabel(feed: string): string {
  try {
    return new URL(feed.replace(/^webcal:/i, 'https:')).hostname
  } catch {
    return 'Calendar'
  }
}
