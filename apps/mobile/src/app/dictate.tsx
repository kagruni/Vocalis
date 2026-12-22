import { Redirect, useLocalSearchParams } from 'expo-router'
import { useEffect, useRef } from 'react'
import { LANGUAGES } from '@undertone/core/defaults'
import { ask } from '../lib/confirm'
import { decideLink, LINK_PROMPTS } from '../lib/linkGate'
import { microphoneAccess } from '../lib/microphone'
import { surfaces } from '../lib/surfaces'
import { useApp } from '../state/AppState'

/**
 * undertone://dictate — the way in for Shortcuts, Siri, the Action button, Control Center, the
 * widgets, Android's Quick Settings tile, app shortcuts and widget. Starts a dictation on Home
 * when the microphone is allowed; `?translate=<code>` writes it in that language. Straight away
 * only when one of Undertone's own surfaces opened the link (a one-time `launch` token,
 * src/lib/linkGate.ts); a link from anywhere else asks first.
 */
export default function DictateLink() {
  const { translate, launch } = useLocalSearchParams<{ translate?: string; launch?: string }>()
  const { dictation } = useApp()
  const handled = useRef(false)
  useEffect(() => {
    if (handled.current) return
    handled.current = true
    const translateTo = translate && LANGUAGES.some((language) => language.code === translate) ? translate : undefined
    const start = () => {
      void microphoneAccess().then((access) => {
        if (access === 'granted' && !dictation.busy) void dictation.start(translateTo ? { translateTo } : {})
      })
    }
    if (decideLink('dictate', { launch }, surfaces.consumeLaunchToken) === 'run') {
      start()
    } else {
      const prompt = LINK_PROMPTS.dictate
      ask(prompt.title, prompt.message, prompt.action, start)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <Redirect href="/" />
}
