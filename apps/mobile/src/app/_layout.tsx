import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { describeError } from '@undertone/core/providers'
import { AppStateProvider, useApp } from '../state/AppState'
import { MeetingsProvider } from '../state/Meetings'
import { dark, light } from '../theme/colors'
import { ThemeProvider, useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

SplashScreen.preventAutoHideAsync().catch(() => {})

export default function RootLayout() {
  return (
    <AppStateProvider fallback={<Loading />} onError={(error) => <StartupError error={error} />}>
      <MeetingsProvider>
        <Themed />
      </MeetingsProvider>
    </AppStateProvider>
  )
}

function Themed() {
  const { settings } = useApp()
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {})
  }, [])
  return (
    <ThemeProvider appearance={settings.appearance}>
      <Navigation onboarded={settings.onboardingCompleted} />
    </ThemeProvider>
  )
}

function Navigation({ onboarded }: { onboarded: boolean }) {
  const { colors, scheme } = useTheme()
  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.paper },
          headerTintColor: colors.accent,
          headerTitleStyle: { color: colors.ink },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.paper },
          headerBackButtonDisplayMode: 'minimal',
        }}
      >
        <Stack.Protected guard={!onboarded}>
          <Stack.Screen name="onboarding" options={{ headerShown: false, gestureEnabled: false }} />
        </Stack.Protected>
        {/* Reachable during onboarding (Android bubble step) and from Settings. */}
        <Stack.Screen name="bubble-disclosure" options={{ title: t('common.dictationBubble'), presentation: 'modal' }} />
        <Stack.Protected guard={onboarded}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="style" options={{ title: t('common.style') }} />
          <Stack.Screen name="dictionary" options={{ title: t('common.dictionary') }} />
          <Stack.Screen name="snippets" options={{ title: t('common.snippets') }} />
          <Stack.Screen name="providers" options={{ title: t('root.speechAndCleanup') }} />
          <Stack.Screen name="language" options={{ title: t('common.language') }} />
          <Stack.Screen name="note/[id]" options={{ title: t('common.note') }} />
          <Stack.Screen name="keyboard/setup" options={{ title: t('common.keyboard') }} />
          <Stack.Screen name="keyboard/session" options={{ title: t('root.keyboardSession') }} />
          <Stack.Screen name="keyboard/record" options={{ title: t('root.dictateForTheKeyboard') }} />
          <Stack.Screen name="android-bubble" options={{ title: t('common.bubbleAndKeyboard') }} />
          <Stack.Screen name="app-styles" options={{ title: t('common.appStyles') }} />
          <Stack.Screen name="write" options={{ title: t('root.rewrite') }} />
          <Stack.Screen name="ask" options={{ title: t('root.askAboutThis') }} />
          <Stack.Screen name="polish-prompts" options={{ title: t('common.polishPrompts') }} />
          <Stack.Screen name="voice" options={{ title: t('common.yourWritingVoice') }} />
          <Stack.Screen name="dictate" options={{ headerShown: false }} />
          <Stack.Screen name="meeting/index" options={{ headerShown: false }} />
          <Stack.Screen name="meeting/new" options={{ title: t('root.newMeeting') }} />
          <Stack.Screen name="meeting/ask" options={{ title: t('common.ask') }} />
          <Stack.Screen name="meeting/import" options={{ title: t('root.importMeetings') }} />
          <Stack.Screen name="todos" options={{ title: t('common.toDos') }} />
          <Stack.Screen name="meeting/[id]" options={{ title: t('common.meeting') }} />
          <Stack.Screen name="meeting-settings" options={{ title: t('common.meetings') }} />
        </Stack.Protected>
      </Stack>
    </>
  )
}

function Loading() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: light.paper }}>
      <ActivityIndicator color={light.accent} />
    </View>
  )
}

function StartupError({ error }: { error: unknown }) {
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {})
  }, [])
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: dark.paper }}>
      <Text style={{ color: dark.ink, fontSize: 18, fontWeight: '600', marginBottom: 8 }}>{t('root.undertoneCouldNotStart')}</Text>
      <Text style={{ color: dark.inkSoft, textAlign: 'center' }}>{describeError(error)}</Text>
    </View>
  )
}
