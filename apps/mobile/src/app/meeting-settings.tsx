import { isOpenAITranscription } from '@undertone/core/providers'
import { DIARIZE_SHUTDOWN_AT } from '@undertone/core/speakers'
import { streamingEnabled } from '@undertone/core/streaming'
import { useCallback, useEffect, useState } from 'react'
import { AppState, Linking, Text } from 'react-native'
import { UndertoneMeeting } from '../../modules/undertone-meeting'
import { Button, Card, Notice, Screen, Section, ToggleRow, type } from '../components/ui'
import { separationSetting } from '../lib/meetings/speakers'
import { calendarAccess, requestCalendarAccess, type CalendarAccess } from '../lib/meetings/calendar'
import { useApp } from '../state/AppState'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

/** Settings → Meetings: the calendar, start-of-event reminders, and how recording works. */
export default function MeetingSettings() {
  const { settings, updateSettings } = useApp()
  const { colors } = useTheme()
  const [calendar, setCalendar] = useState<CalendarAccess | null>(null)
  const [notifications, setNotifications] = useState<string | null>(null)

  const refresh = useCallback(() => {
    void calendarAccess().then(setCalendar)
    void UndertoneMeeting.getNotificationPermissionAsync().then(setNotifications, () => setNotifications(null))
  }, [])
  useEffect(() => {
    refresh()
    const subscription = AppState.addEventListener('change', (next) => next === 'active' && refresh())
    return () => subscription.remove()
  }, [refresh])

  const switchCalendar = async (on: boolean) => {
    if (!on) {
      updateSettings({ meetings: { calendar: false, eventReminders: false } })
      return
    }
    const access = calendar === 'granted' ? 'granted' : await requestCalendarAccess()
    setCalendar(access)
    if (access === 'granted') updateSettings({ meetings: { calendar: true } })
  }

  const switchReminders = async (on: boolean) => {
    if (!on) {
      updateSettings({ meetings: { eventReminders: false } })
      return
    }
    const permission = notifications === 'granted' ? 'granted' : await UndertoneMeeting.requestNotificationPermissionAsync()
    setNotifications(permission)
    if (permission === 'granted') updateSettings({ meetings: { eventReminders: true } })
  }

  const calendarOn = settings.meetings.calendar && calendar === 'granted'
  return (
    <Screen>
      <Section title={t('meetingSettings.calendar')} note={t('meetingSettings.readFromThisPhone')}>
        <Card>
          <ToggleRow
            label={t('meetingSettings.fileMeetingsUnderCalendar')}
            detail={t('meetingSettings.aMeetingStartedDuring')}
            value={calendarOn}
            onChange={(on) => void switchCalendar(on)}
          />
          <ToggleRow
            label={t('meetingSettings.remindMeToTake')}
            detail={t('meetingSettings.aNotificationWhenAn')}
            value={calendarOn && settings.meetings.eventReminders && notifications === 'granted'}
            onChange={(on) => void (calendarOn ? switchReminders(on) : switchCalendar(true).then(() => switchReminders(on)))}
            last
          />
        </Card>
      </Section>
      {calendar === 'blocked' || notifications === 'denied' ? (
        <Notice tone="warn" action={<Button small label={t('common.openSettings')} onPress={() => void Linking.openSettings()} />}>
          {calendar === 'blocked' ? t('meetingSettings.calendarAccessIsOff') : t('meetingSettings.notificationsAreOffFor')}{t('meetingSettings.turnItOnIn')}
        </Notice>
      ) : null}

      <Section
        title={t('common.transcript')}
        note={
          isOpenAITranscription(settings.transcription)
            ? t('meetingSettings.streamsTheAudioTo')
            : t('meetingSettings.liveStreamingNeedsOpenai')
        }
      >
        <Card>
          <ToggleRow
            label={t('meetingSettings.liveTranscript')}
            value={streamingEnabled(settings.transcription)}
            onChange={(on) => {
              if (isOpenAITranscription(settings.transcription)) updateSettings({ transcription: { streaming: on ? 'auto' : 'off' } })
            }}
            last
          />
        </Card>
      </Section>

      <Section
        title={t('common.speakers')}
        note={
          isOpenAITranscription(settings.transcription)
            ? t('meetingSettings.whenAMeetingEnds', { date: new Date(DIARIZE_SHUTDOWN_AT).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) })
            : t('meetingSettings.tellingTheVoicesApart')
        }
      >
        <Card>
          <ToggleRow
            label={t('meetingSettings.tellTheVoicesApart')}
            value={separationSetting(settings.meetings.separateSpeakers, isOpenAITranscription(settings.transcription))}
            onChange={(on) => updateSettings({ meetings: { separateSpeakers: on } })}
            last
          />
        </Card>
      </Section>

      <Section title={t('meetingSettings.howRecordingWorks')}>
        <Text style={[type.footnote, { color: colors.inkSoft }]}>
          {streamingEnabled(settings.transcription)
            ? t('meetingSettings.theAudioStreamsTo')
            : t('meetingSettings.theAudioGoesTo')}
          {t('meetingSettings.itIsAlsoSaved')}
          {'\n\n'}
          {t('meetingSettings.recordingCarriesOnWith')}
          {'\n\n'}
          {t('meetingSettings.dictationWaitsWhileA')}
        </Text>
      </Section>
    </Screen>
  )
}
