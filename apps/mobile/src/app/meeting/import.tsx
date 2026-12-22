import { describeImportResult, type ImportResult } from '@undertone/core/meetings'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Text } from 'react-native'
import { Button, Card, Notice, Row, Screen, Section, type } from '../../components/ui'
import { importPicked, type ImportKind } from '../../lib/meetings/imports'
import { pickImportFiles } from '../../lib/meetings/pickFiles'
import { useApp } from '../../state/AppState'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const KINDS: { kind: ImportKind; label: string; detail: string }[] = [
  { kind: 'file', label: t('meetingImport.transcriptOrNotes'), detail: t('meetingImport.webvttVttSubripSrt') },
  { kind: 'granola', label: t('meetingImport.granolaExport'), detail: t('meetingImport.theCsvFromGranola') },
  { kind: 'otter', label: t('meetingImport.otterExport'), detail: t('meetingImport.theZipOtterMakes') },
]

/**
 * Importing meetings from files the user picks (Files on iOS, the document picker on Android).
 * Everything is read on the phone; nothing is sent anywhere. Importing the same export twice
 * finds the meetings already here instead of adding them again.
 */
export default function ImportMeetings() {
  const router = useRouter()
  const { repository, dataChanged } = useApp()
  const { colors } = useTheme()
  const [busy, setBusy] = useState<ImportKind | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const start = async (kind: ImportKind) => {
    setError(null)
    setResult(null)
    setBusy(kind)
    try {
      const files = await pickImportFiles(kind)
      if (!files) return
      const imported = await importPicked(kind, files, repository.meetings)
      setResult(imported)
      dataChanged()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Screen lead={t('meetingImport.bringInMeetingsRecorded')}>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {result ? (
        <Notice
          tone={result.imported > 0 ? 'good' : 'info'}
          action={result.firstMeetingId ? <Button small label={t('common.open')} onPress={() => router.replace(`/meeting/${result.firstMeetingId}`)} /> : undefined}
        >
          {describeImportResult(result)}.
        </Notice>
      ) : null}
      <Section>
        <Card>
          {KINDS.map((item, index) => (
            <Row
              key={item.kind}
              icon="import"
              label={busy === item.kind ? t('meetingImport.reading', { label: item.label }) : item.label}
              detail={item.detail}
              onPress={busy ? undefined : () => void start(item.kind)}
              last={index === KINDS.length - 1}
            />
          ))}
        </Card>
      </Section>
      <Text style={[type.footnote, { color: colors.inkFaint }]}>
        {t('meetingImport.importedMeetingsHaveTheir')}
      </Text>
    </Screen>
  )
}
