import { useEffect, useRef } from 'react'
import { ActivityIndicator, Animated, Pressable, StyleSheet, View } from 'react-native'
import type { DictationPhase } from '../lib/dictation'
import { useTheme } from '../theme/ThemeProvider'
import { Icon } from './Icon'
import { t } from '../i18n'

/** Held longer than this, the button is push-to-talk: letting go finishes the dictation. */
const HOLD_MS = 450

/**
 * The big microphone. Tap to start and tap again to finish, or hold while speaking and let go
 * to finish.
 */
export function MicButton({
  phase,
  level,
  onStart,
  onStop,
  disabled,
  size = 132,
}: {
  phase: DictationPhase
  level: number
  onStart(): void
  onStop(): void
  disabled?: boolean
  size?: number
}) {
  const { colors } = useTheme()
  const press = useRef<{ at: number; started: boolean }>({ at: 0, started: false })
  const pulse = useRef(new Animated.Value(1)).current
  const listening = phase === 'listening'
  const busy = phase === 'starting' || phase === 'processing'

  useEffect(() => {
    // Speech sits around 0.02–0.2 RMS; stretch that into a visible swell.
    const target = listening ? 1 + Math.min(1, Math.sqrt(level) * 1.6) * 0.32 : 1
    Animated.spring(pulse, { toValue: target, useNativeDriver: true, speed: 40, bounciness: 0 }).start()
  }, [level, listening, pulse])

  return (
    <View style={{ width: size * 1.5, height: size * 1.5, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        pointerEvents="none"
        style={[styles.halo, { width: size * 1.12, height: size * 1.12, borderRadius: size, backgroundColor: colors.accentSoft, transform: [{ scale: pulse }], opacity: listening ? 1 : 0 }]}
      />
      <Pressable
        disabled={disabled || busy}
        onPressIn={() => {
          const startsNow = !listening
          press.current = { at: Date.now(), started: startsNow }
          if (startsNow) onStart()
        }}
        onPressOut={() => {
          const { at, started } = press.current
          if (!started) onStop()
          else if (Date.now() - at >= HOLD_MS) onStop()
        }}
        accessibilityRole="button"
        accessibilityLabel={listening ? t('micButton.finishDictation') : t('micButton.startDictation')}
        accessibilityHint={listening ? t('micButton.transcribesWhatYouSaid') : t('micButton.tapToStartOr')}
        accessibilityState={{ disabled: !!(disabled || busy), busy }}
        style={({ pressed }) => [
          styles.button,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: listening ? colors.bad : colors.accent,
            opacity: disabled ? 0.4 : pressed ? 0.85 : 1,
            shadowColor: colors.accent,
          },
        ]}
      >
        {busy ? (
          <ActivityIndicator size={size >= 80 ? "large" : "small"} color={colors.accentInk} />
        ) : (
          <Icon name={listening ? 'stop' : 'mic'} size={Math.round(size * 0.36)} color={colors.accentInk} />
        )}
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  halo: { position: 'absolute' },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.25,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
})
