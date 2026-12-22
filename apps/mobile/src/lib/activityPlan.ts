import type { DictationState } from './dictation'

export interface ActivityPlan {
  /** `show` with this state, `end`, or nothing to do. */
  action: 'show' | 'end' | 'none'
  phase?: 'recording' | 'processing'
}

/**
 * What the Live Activity should do as the dictation moves on: show while recording and
 * processing, end once it is done, failed or cancelled. Pure, so it is tested.
 */
export function activityPlan(previous: DictationState['phase'] | null, next: DictationState['phase']): ActivityPlan {
  const live = (phase: DictationState['phase'] | null) => phase === 'listening' || phase === 'processing'
  if (next === 'listening' && previous !== 'listening') return { action: 'show', phase: 'recording' }
  if (next === 'processing' && previous !== 'processing') return { action: 'show', phase: 'processing' }
  if (!live(next) && live(previous)) return { action: 'end' }
  return { action: 'none' }
}
