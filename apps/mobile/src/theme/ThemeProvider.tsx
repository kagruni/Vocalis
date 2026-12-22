import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider } from 'expo-router'
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useColorScheme } from 'react-native'
import type { Appearance } from '../lib/settings'
import { dark, light, type Palette } from './colors'

interface Theme {
  scheme: 'light' | 'dark'
  colors: Palette
}

const ThemeContext = createContext<Theme>({ scheme: 'light', colors: light })

/** Follows the system appearance unless the user picked one in Settings. */
export function ThemeProvider({ appearance, children }: { appearance: Appearance; children: ReactNode }) {
  const system = useColorScheme()
  const scheme = appearance === 'system' ? (system === 'dark' ? 'dark' : 'light') : appearance
  const colors = scheme === 'dark' ? dark : light
  const theme = useMemo(() => ({ scheme, colors }), [scheme, colors])
  const navigation = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.accent,
        background: colors.paper,
        card: colors.surface,
        text: colors.ink,
        border: colors.line,
        notification: colors.accent,
      },
    }
  }, [scheme, colors])
  return (
    <ThemeContext.Provider value={theme}>
      <NavigationThemeProvider value={navigation}>{children}</NavigationThemeProvider>
    </ThemeContext.Provider>
  )
}

export function useTheme(): Theme {
  return useContext(ThemeContext)
}
