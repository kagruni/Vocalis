import { useState } from 'react'
import { Text, View } from 'react-native'
import { describeError } from '@undertone/core/providers'
import { MIN_PROFILE_WORDS, VOICE_SCOPE, buildVoiceProfile, profileReadiness, sampleProblem } from '@undertone/core/style'
import { Button, Card, Field, Notice, Screen, Section, ToggleRow, type } from '../components/ui'
import { confirm } from '../lib/confirm'
import { useApp, useData } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { plural, t } from '../i18n'

/**
 * The user's writing voice: a short description of how they write, learned from samples of
 * their own writing (or typed in). "My voice" in Polish rewrites text in it, and dictation can
 * use it too. Samples live in the database, the same table as on desktop.
 */
export default function VoiceScreen() {
  const { settings, updateSettings, providers, repository, dataChanged } = useApp()
  const { colors } = useTheme()
  const { data: samples, reload } = useData((store) => store.listSamples(VOICE_SCOPE))
  const [draft, setDraft] = useState('')
  const [building, setBuilding] = useState(false)
  const [message, setMessage] = useState<{ tone: 'good' | 'bad' | 'info'; text: string } | null>(null)
  const readiness = profileReadiness(samples ?? [])

  const addSample = async () => {
    const problem = sampleProblem(draft)
    if (problem) {
      setMessage({ tone: 'bad', text: problem })
      return
    }
    await repository.addSample(VOICE_SCOPE, draft)
    setDraft('')
    setMessage(null)
    reload()
    dataChanged()
  }

  const build = async () => {
    const model = providers.languageModel()
    if (!model) {
      setMessage({ tone: 'bad', text: t('voice.buildingAProfileNeeds') })
      return
    }
    setBuilding(true)
    setMessage(null)
    try {
      const profile = await buildVoiceProfile(model, samples ?? [])
      updateSettings({ voice: { profile } })
      setMessage({ tone: 'good', text: t('voice.yourVoiceProfileIs') })
    } catch (error) {
      setMessage({ tone: 'bad', text: describeError(error) })
    } finally {
      setBuilding(false)
    }
  }

  return (
    <Screen lead={t('voice.undertoneCanWriteThe')}>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Section title={t('voice.yourVoice')} note={t('voice.usedByTheMy')}>
        <Field
          multiline
          defaultValue={settings.voice.profile}
          key={settings.voice.profile}
          placeholder={t('voice.forExampleShortSentences')}
          inputStyle={{ minHeight: 120, textAlignVertical: 'top' }}
          onEndEditing={(event) => {
            const value = event.nativeEvent.text.trim()
            if (value !== settings.voice.profile) updateSettings({ voice: { profile: value } })
          }}
          accessibilityLabel={t('voice.yourVoiceProfile')}
        />
        <Card>
          <ToggleRow
            label={t('voice.useMyVoiceWhen')}
            detail={t('voice.everyDictationIsWorded')}
            value={settings.voice.applyToDictation}
            onChange={(value) => updateSettings({ voice: { applyToDictation: value } })}
            last
          />
        </Card>
      </Section>

      <Section
        title={t('voice.samplesOfYourWriting')}
        note={
          readiness.ready
            ? t('voice.wordsEnoughToBuild', { words: readiness.words })
            : t('voice.wordsNeeded', { words: readiness.words, needed: MIN_PROFILE_WORDS })
        }
      >
        <Field
          multiline
          value={draft}
          onChangeText={setDraft}
          placeholder={t('voice.pasteSomethingYouWrote')}
          inputStyle={{ minHeight: 90, textAlignVertical: 'top' }}
          accessibilityLabel={t('voice.aSampleOfYour')}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md }}>
          <Button small icon="plus" label={t('voice.addSample')} disabled={!draft.trim()} onPress={() => void addSample()} />
          <Button small kind="primary" icon="sparkles" label={settings.voice.profile ? t('voice.rebuildMyVoice') : t('voice.buildMyVoice')} busy={building} disabled={!readiness.ready || building} onPress={() => void build()} />
        </View>
        <View style={{ gap: spacing.sm }}>
          {(samples ?? []).map((sample) => (
            <Card key={sample.id} style={{ padding: spacing.md }}>
              <Text numberOfLines={4} style={[type.body, { color: colors.ink }]}>
                {sample.text}
              </Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.sm }}>
                <Text style={[type.footnote, { color: colors.inkSoft }]}>{plural(sample.wordCount, 'voice.word', 'voice.words')}</Text>
                <Button
                  small
                  kind="ghost"
                  icon="trash"
                  label={t('common.remove')}
                  onPress={() =>
                    confirm(t('voice.removeThisSample'), t('voice.yourVoiceProfileStays'), t('common.remove'), () =>
                      void repository.deleteSample(sample.id).then(() => {
                        reload()
                        dataChanged()
                      }),
                    )
                  }
                />
              </View>
            </Card>
          ))}
        </View>
      </Section>
    </Screen>
  )
}
