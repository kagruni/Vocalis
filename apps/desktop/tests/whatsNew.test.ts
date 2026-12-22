import { describe, expect, it } from 'vitest'
import { claimTour, TOUR_VERSION } from '../src/renderer/hub/whatsNew/release'

function profile() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

describe('desktop release tour', () => {
  it('shows once for an existing profile, even across a beta to stable promotion', () => {
    const storage = profile()
    storage.setItem('vocalis.whatsNew.0.1.0', 'seen')
    expect(claimTour(TOUR_VERSION, true, storage)).toBe(true)
    expect(claimTour(TOUR_VERSION, true, storage)).toBe(false)
  })

  it('skips clean installs and stays dismissed after onboarding', () => {
    const storage = profile()
    expect(claimTour(TOUR_VERSION, false, storage)).toBe(false)
    expect(claimTour(TOUR_VERSION, true, storage)).toBe(false)
  })

  it('does not consume or advertise a tour on the wrong build', () => {
    const storage = profile()
    expect(claimTour('0.0.1', true, storage)).toBe(false)
    expect(claimTour('99.0.0', true, storage)).toBe(false)
    expect(claimTour(TOUR_VERSION, true, storage)).toBe(true)
  })
})
