import { Text } from 'react-native'
import { CATEGORY_LABELS } from '@undertone/core/defaults'
import type { AppCategory } from '@undertone/core/types'
import { Card, Notice, Screen, Section, Segmented, type } from '../components/ui'
import { categoryForApp, knownApps, setAppCategory } from '../lib/appStyles'
import { useApp, useData } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

const CATEGORIES: { value: AppCategory; label: string }[] = [
  { value: 'personal', label: t('common.personal') },
  { value: 'work', label: t('common.work') },
  { value: 'email', label: t('common.email') },
  { value: 'other', label: t('common.other') },
]

/**
 * Android knows which app the bubble or keyboard is typing into, so each app gets the style of
 * its kind (Style screen). Apps are sorted automatically; this is where the user corrects it.
 */
export default function AppStyles() {
  const { settings, updateSettings } = useApp()
  const { colors } = useTheme()
  const { data: history } = useData((repository) => repository.listHistory({ limit: 500 }))
  const apps = knownApps(history ?? [], settings.appStyles)

  return (
    <Screen lead={t('appStyles.theBubbleAndThe')}>
      {!settings.cleanup.enabled ? <Notice tone="warn">{t('appStyles.stylesAreAppliedBy')}</Notice> : null}
      {apps.length === 0 ? (
        <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.md }]}>{t('appStyles.noAppsYetDictate')}</Text>
      ) : (
        apps.map((app) => {
          const category = categoryForApp(app.packageName, app.label, settings.appStyles)
          const chosen = settings.appStyles.some((override) => override.packageName === app.packageName)
          return (
            <Section key={app.packageName} title={app.label} note={t(chosen ? 'appStyles.chosenCategory' : 'appStyles.automaticCategory', { category: CATEGORY_LABELS[category].label, packageName: app.packageName })}>
              <Card style={{ padding: spacing.xs }}>
                <Segmented
                  label={t('appStyles.styleCategoryFor', { label: app.label })}
                  options={CATEGORIES}
                  value={category}
                  onChange={(next) => updateSettings({ appStyles: setAppCategory(settings.appStyles, app.packageName, app.label, next) })}
                />
              </Card>
            </Section>
          )
        })
      )}
    </Screen>
  )
}
