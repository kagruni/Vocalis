import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

/**
 * The current time, ticking every `intervalMs`, for running timers on screen. It stops ticking
 * while the app is in the background: a meeting or a keyboard session keeps JavaScript running
 * there for up to hours, and re-rendering a screen nobody sees every second costs battery. It
 * catches up as soon as the app is back in front.
 */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null
    const start = () => {
      if (timer) return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), intervalMs)
    }
    const stop = () => {
      if (timer) clearInterval(timer)
      timer = null
    }
    if (AppState.currentState !== 'background') start()
    const subscription = AppState.addEventListener('change', (state) => (state === 'active' ? start() : state === 'background' ? stop() : undefined))
    return () => {
      subscription.remove()
      stop()
    }
  }, [intervalMs])
  return now
}
