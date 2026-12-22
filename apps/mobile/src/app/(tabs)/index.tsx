import { useRouter } from 'expo-router'
import { StyleSheet, Text, View } from 'react-native'
import { CATEGORY_LABELS } from '@undertone/core/defaults'
import type { Stats } from '@undertone/core/types'
import { DictationPanel } from '../../components/DictationPanel'
import { Icon, type IconName } from '../../components/Icon'
import { Button, Card, Notice, Row, Screen, Section, type } from '../../components/ui'
import { formatNumber, formatWhen } from '../../lib/format'
import { transcriptionRetirementDay } from '../../lib/settings'
import { useApp, useData } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { plural, t } from '../../i18n'

export default function Home() {
  const { settings, keys, updateSettings } = useApp()
  const router = useRouter()
  const { data: stats } = useData((repository) => repository.stats())
  const { data: recent } = useData((repository) => repository.listHistory({ limit: 3 }))

  const needsSpeechKey = !keys.transcription && settings.transcription.provider !== 'custom'
  const needsCleanupKey = settings.cleanup.enabled && settings.cleanup.provider === 'anthropic' && !keys.cleanup

  return (
    <Screen topInset title={t('home.undertone')} lead={t('home.writingFor', { category: CATEGORY_LABELS[settings.appDictationCategory].label.toLowerCase() })}>
      {settings.transcription.migratedFrom ? (
        <Notice tone="info" action={<Button small label={t('home.gotIt')} onPress={() => updateSettings({ transcription: { migratedFrom: null } })} />}>{t('home.speechToTextNow', { model: settings.transcription.model, migratedFrom: settings.transcription.migratedFrom, transcriptionRetirementDay: transcriptionRetirementDay() })}</Notice>
      ) : null}
      {needsSpeechKey ? (
        <Notice tone="warn" action={<Button small label={t('common.addKey')} onPress={() => router.push('/providers')} />}>
          {t('home.addASpeechTo')}
        </Notice>
      ) : needsCleanupKey ? (
        <Notice tone="info" action={<Button small label={t('common.addKey')} onPress={() => router.push('/providers')} />}>
          {t('home.withoutAClaudeKey')}
        </Notice>
      ) : null}

      <View style={{ marginVertical: spacing.lg }}>
        <DictationPanel />
      </View>
      <Button icon="record" label={t('home.takeNotesOnA')} onPress={() => router.push('/meeting/new')} style={{ marginBottom: spacing.xl }} />

      <Section>
        <Card>
          <Row icon="wand" label={t('home.rewriteText')} detail={t('home.polishItOrSay')} onPress={() => router.push('/write')} last />
        </Card>
      </Section>

      <Section title={t('home.yourStats')}>
        <StatGrid stats={stats} />
      </Section>

      {recent && recent.length > 0 ? (
        <Section title={t('home.recent')}>
          <Card>
            {recent.map((entry, index) => (
              <Row
                key={entry.id}
                label={entry.status === 'error' ? t('home.failedDictation') : entry.text || plural(entry.wordCount, 'home.wordNotKept', 'home.wordsNotKept')}
                detail={formatWhen(entry.createdAt)}
                last={index === recent.length - 1}
                onPress={() => router.push('/history')}
              />
            ))}
          </Card>
        </Section>
      ) : null}
    </Screen>
  )
}

function StatGrid({ stats }: { stats: Stats | null }) {
  const items: { icon: IconName; label: string; value: string }[] = [
    { icon: 'words', label: t('home.wordsToday'), value: formatNumber(stats?.wordsToday ?? 0) },
    { icon: 'flame', label: t('home.dayStreak'), value: formatNumber(stats?.streakDays ?? 0) },
    { icon: 'speed', label: t('home.wordsPerMinute'), value: stats?.averageWpm ? formatNumber(stats.averageWpm) : '–' },
    { icon: 'history', label: t('home.wordsInTotal'), value: formatNumber(stats?.totalWords ?? 0) },
  ]
  return (
    <View style={styles.grid}>
      {items.map((item) => (
        <Stat key={item.label} {...item} />
      ))}
    </View>
  )
}

function Stat({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  const { colors } = useTheme()
  return (
    <Card style={styles.stat}>
      <Icon name={icon} size={16} color={colors.accent} />
      <Text style={[type.stat, { color: colors.ink, marginTop: spacing.sm }]} accessibilityLabel={`${label}: ${value}`}>
        {value}
      </Text>
      <Text style={[type.footnote, { color: colors.inkSoft }]}>{label}</Text>
    </Card>
  )
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  stat: { flexGrow: 1, flexBasis: '45%', padding: spacing.lg },
})
