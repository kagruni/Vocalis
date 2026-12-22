import { useEffect, useMemo, useRef } from 'react'
import { Text } from 'react-native'
import { DictationPanel } from '../../components/DictationPanel'
import { Notice, Screen, type } from '../../components/ui'
import type { DictationTarget } from '../../lib/dictation'
import { keyboardBridge } from '../../lib/keyboard/bridge'
import { microphoneAccess } from '../../lib/microphone'
import { useApp, useDictation } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import type { AppCategory, StyleId } from '@undertone/core/types'
import { t } from '../../i18n'

const CATEGORIES: readonly string[] = ['personal', 'work', 'email', 'other']
const STYLES: readonly string[] = ['formal', 'casual', 'veryCasual']

/**
 * Engine C (undertone://keyboard/record): the keyboard couldn't record by itself, so the app
 * records here with the field's style and surrounding text, as an ordinary in-app dictation
 * (History, clipboard). The result is also left for the keyboard, which offers Insert when the
 * user swipes back.
 */
export default function KeyboardRecordScreen() {
  const { dictation } = useApp()
  const state = useDictation()
  const { colors } = useTheme()
  const request = useMemo(() => keyboardBridge.readHandoffRequest(), [])
  const delivered = useRef<string | null>(null)

  const target = useMemo<DictationTarget>(
    () => ({
      category: request && CATEGORIES.includes(request.category) ? (request.category as AppCategory) : undefined,
      style: request && STYLES.includes(request.style) ? (request.style as StyleId) : undefined,
      textBeforeCursor: request?.textBeforeCursor ?? null,
      textAfterCursor: request?.textAfterCursor ?? null,
    }),
    [request],
  )

  // Start straight away when the microphone is allowed: the user already tapped the keyboard's
  // microphone. Otherwise the panel's button asks for it first.
  useEffect(() => {
    void microphoneAccess().then((access) => {
      if (access === 'granted' && !dictation.busy) void dictation.start(target)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const text = state.phase === 'done' ? state.result?.text : null
    if (!text || delivered.current === text) return
    delivered.current = text
    keyboardBridge.writeHandoffResult({ id: request?.id ?? 'app', createdAt: Date.now(), text })
    keyboardBridge.clearHandoffRequest()
  }, [state, request])

  return (
    <Screen lead={t('keyboardRecord.dictatingForTheUndertone')}>
      <DictationPanel target={target} />
      {state.phase === 'done' ? (
        <Notice tone="good">
          {t('keyboardRecord.readySwipeBackTo')}
        </Notice>
      ) : null}
      <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.lg }]}>
        {t('keyboardRecord.theKeyboardOpenedUndertone')}
      </Text>
    </Screen>
  )
}
