/** Match the version in the release PR. Other builds must never announce these changes. */
export const TOUR_VERSION = '0.1.3'

/** Called on opening the hub, including after a quiet update or an install on quit. */
export function claimTour(
  version: string,
  onboardingCompleted: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): boolean {
  if (version !== TOUR_VERSION) return false
  const key = `vocalis.whatsNew.${version}`
  if (storage.getItem(key)) return false
  // Count a clean install too, so finishing setup can't trigger an update tour.
  storage.setItem(key, 'seen')
  return onboardingCompleted
}
