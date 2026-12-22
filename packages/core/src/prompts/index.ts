// Prompts for the dictation pipeline. Meeting prompts live with the rest of the meeting logic in
// `../meetings`; new prompt families (translation, Ask, style learning…) get a file here.
export type { Prompt } from './prompt'
export { buildCleanupPrompt, buildCommandPrompt, buildLensPrompt, buildPolishPrompt, raiseStrength, spokenLanguagesHint } from './dictation'
export { buildFormalityPrompt, buildVoiceProfilePrompt } from './style'
export {
  buildTranslationPrompt,
  parseTranslationReply,
  relevantGlossary,
  startsLine,
  TRANSLATION_GLOSSARY_LIMIT,
  translationLanguageName,
  type TranslatedLine,
  type TranslationReply,
  type TranslationLine,
  type TranslationPromptInput,
} from './translation'
