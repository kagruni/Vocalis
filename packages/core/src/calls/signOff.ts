// Sign-off phrases: a weak sign that a call is ending ("thanks everyone, bye"). Weak because
// people also say them mid-call ("thanks everyone for joining"), so only the end of a piece of
// transcript is looked at, and a sign-off alone never ends a recording.

/** Phrases, lower case, by language. Apostrophes and accents are matched loosely. */
const SIGN_OFFS: Record<string, string[]> = {
  en: [
    'bye', 'bye bye', 'bye-bye', 'goodbye', 'good bye', 'talk soon', 'talk to you soon', 'talk to you later', 'speak soon',
    'see you', 'see ya', 'see you later', 'see you next week', 'see you tomorrow', 'catch you later', 'take care',
    'thanks everyone', 'thank you everyone', 'thanks everybody', 'thank you everybody', 'thanks all', 'thank you all',
    'thanks guys', 'have a good one', 'have a good day', 'have a great day', 'have a good weekend', 'have a great weekend',
    'talk to you next week', 'talk to you tomorrow', 'cheers',
  ],
  de: ['tschüss', 'tschüs', 'ciao', 'bis bald', 'bis dann', 'bis später', 'bis morgen', 'auf wiedersehen', 'danke euch allen', 'danke an alle', 'schönen tag noch', 'schönes wochenende'],
  fr: ['au revoir', 'à bientôt', 'à plus', 'à demain', 'merci à tous', 'merci tout le monde', 'bonne journée', 'bonne soirée', 'bon week-end'],
  es: ['adiós', 'hasta luego', 'hasta pronto', 'hasta mañana', 'nos vemos', 'gracias a todos', 'chao', 'chau', 'que tengan buen día', 'buen fin de semana'],
  it: ['arrivederci', 'ciao ciao', 'a presto', 'a dopo', 'a domani', 'grazie a tutti', 'buona giornata', 'buon fine settimana'],
  pt: ['tchau', 'até logo', 'até mais', 'até amanhã', 'obrigado a todos', 'obrigada a todos', 'bom fim de semana'],
  nl: ['doei', 'dag allemaal', 'tot ziens', 'tot later', 'tot morgen', 'bedankt allemaal', 'fijne dag', 'fijn weekend'],
}

/** How many words at the end of a piece of transcript are searched. */
const TAIL_WORDS = 6

function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const PATTERN = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(?:${Object.values(SIGN_OFFS)
    .flat()
    .map((phrase) => fold(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[ -]/g, '[ -]?'))
    .sort((a, b) => b.length - a.length)
    .join('|')})(?=$|[^\\p{L}\\p{N}])`,
  'u',
)

/** Whether a piece of transcript ends with a sign-off ("…thanks everyone, bye!"). */
export function endsWithSignOff(text: string): boolean {
  const words = fold(text).split(' ').filter(Boolean)
  if (words.length === 0) return false
  return PATTERN.test(words.slice(-TAIL_WORDS).join(' '))
}
