// Learning how the user writes: preference scopes, rules said in command mode, the voice
// profile built from samples, and the style read from a chat on screen.
export {
  appNameMatches,
  applicablePreferences,
  languageCode,
  migratePreferences,
  normalizeScope,
  scopeApplies,
  scopeChips,
  withoutScopeField,
  type ScopeField,
  type WritingSituation,
} from './scope'
export { describeSavedRule, parseCommandAnswer, type CommandAnswer } from './rules'
export {
  MAX_PROFILE_WORDS,
  MAX_SAMPLE_WORDS,
  MIN_PROFILE_WORDS,
  MIN_SAMPLE_WORDS,
  VOICE_SCOPE,
  buildVoiceProfile,
  profileReadiness,
  profileSamples,
  sampleProblem,
} from './profile'
export {
  FORMALITY_TIMEOUT_MS,
  MAX_DETECTION_MESSAGES,
  MIN_DETECTION_MESSAGES,
  STYLE_CACHE_MS,
  StyleDetector,
  isDetectableChatApp,
  parseFormalityAnswer,
  type Conversation,
} from './detect'
