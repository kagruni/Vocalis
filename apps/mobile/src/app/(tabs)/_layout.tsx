import { Tabs } from 'expo-router/js-tabs'
import { Icon, type IconName } from '../../components/Icon'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const TABS: { name: string; title: string; icon: IconName }[] = [
  { name: 'index', title: t('tabs.home'), icon: 'home' },
  { name: 'history', title: t('common.history'), icon: 'history' },
  { name: 'meetings', title: t('common.meetings'), icon: 'meeting' },
  { name: 'notes', title: t('common.notes'), icon: 'notes' },
  { name: 'personalize', title: t('common.personalize'), icon: 'personalize' },
  { name: 'settings', title: t('common.settings'), icon: 'settings' },
]

export default function TabLayout() {
  const { colors } = useTheme()
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.inkFaint,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line },
        sceneStyle: { backgroundColor: colors.paper },
      }}
    >
      {TABS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarIcon: ({ color, size }) => <Icon name={tab.icon} size={size - 2} color={color} />,
          }}
        />
      ))}
    </Tabs>
  )
}
