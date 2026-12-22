import type { SoundCue } from '@undertone/core/types'

/** Each cue is a short run of sine blips: [frequency in Hz, duration in seconds]. */
const CUES: Record<SoundCue, [number, number][]> = {
  start: [
    [587, 0.06],
    [880, 0.09],
  ],
  stop: [
    [880, 0.05],
    [659, 0.09],
  ],
  cancel: [
    [440, 0.06],
    [330, 0.1],
  ],
  error: [
    [220, 0.11],
    [196, 0.16],
  ],
}

const VOLUME = 0.06

let context: AudioContext | null = null

/** Synthesised rather than sampled, so the app ships no audio files. */
export function playCue(cue: SoundCue): void {
  context ??= new AudioContext()
  const audio = context
  void audio.resume()
  let at = audio.currentTime + 0.01
  for (const [frequency, duration] of CUES[cue]) {
    const oscillator = audio.createOscillator()
    const envelope = audio.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value = frequency
    // A quick fade in and out; an abrupt edge is heard as a click.
    envelope.gain.setValueAtTime(0, at)
    envelope.gain.linearRampToValueAtTime(VOLUME, at + 0.012)
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration)
    oscillator.connect(envelope).connect(audio.destination)
    oscillator.start(at)
    oscillator.stop(at + duration + 0.02)
    at += duration
  }
}
