/**
 * The prominent disclosure Google Play requires before an app that is not an accessibility tool
 * may send the user to turn its accessibility service on: shown in the app, on its own screen,
 * describing what is accessed, how it is used and where it goes, and followed by an explicit
 * "Agree" (dismissing it is not consent). Plain data so it is tested and reviewed in one place.
 *
 * Raise DISCLOSURE_VERSION (and BubbleConfig.DISCLOSURE_VERSION in Kotlin) whenever the substance
 * changes, so everyone is asked again.
 */
export const DISCLOSURE_VERSION = 2

export const DISCLOSURE = {
  title: 'Use the dictation bubble?',
  lead:
    'The bubble uses Android’s Accessibility Service API so it can appear over text fields in other apps and type what you dictate. Undertone is not an accessibility tool; it uses this access only for the bubble, as described here.',
  points: [
    {
      heading: 'What it reads',
      text: 'Only the text field you are focused on: its text, what is selected, where the cursor is, and which app it belongs to. Never password fields. Nothing else on your screen, except when you ask about the screen yourself (below).',
    },
    {
      heading: 'Asking about the screen',
      text: 'Only when you pick “Ask about the screen” from the bubble’s menu, Undertone takes one screenshot and sends it with your spoken question to your cleanup model. It never takes screenshots on its own and does not keep them.',
    },
    {
      heading: 'Why',
      text: 'To show the bubble only when you are in a text field, to put your words at the cursor, and to pick the writing style for that app. The text around the cursor also helps your cleanup model get punctuation and capitals right. When you ask it to polish or change text, the selection (or the whole field) is rewritten.',
    },
    {
      heading: 'Where it goes',
      text: 'Your recording goes to the speech-to-text service you set up, and the text around the cursor (or the text you asked to have rewritten, or the screenshot you asked about) to the cleanup model you set up, straight from this phone. Undertone has no server. Nothing is sold, shared with anyone else, or used for ads or analytics.',
    },
    {
      heading: 'What it does',
      text: 'It types only the text you dictate or ask to have rewritten, when you ask. It never taps, scrolls, opens apps or acts on its own.',
    },
    {
      heading: 'Your choice',
      text: 'You can turn the bubble off at any time in Undertone or in Android’s accessibility settings. The Undertone Keyboard does the same job without accessibility access.',
    },
  ],
  agree: 'Agree and continue',
  decline: 'No thanks',
  /** Shown after agreeing, before Android's settings open. */
  nextStep: 'In the list that opens, tap “Undertone dictation bubble” and turn it on.',
} as const

/** What the service's visibility code means, for the bubble status line. */
export function describeVisibility(visibility: string): string {
  switch (visibility) {
    case 'SERVICE_OFF':
      return 'Accessibility access is off, so the bubble cannot appear.'
    case 'SHOW':
      return 'Showing over the focused text field.'
    case 'SHOW_BUSY':
      return 'Dictating right now.'
    case 'HIDDEN_NO_FIELD':
      return 'Ready. It appears when you tap into a text field.'
    case 'HIDDEN_SECRET_FIELD':
      return 'Hidden in a password field, which Undertone never reads.'
    case 'HIDDEN_NUMERIC_FIELD':
      return 'Hidden in a number field.'
    case 'HIDDEN_APP_ON_LIST':
      return 'Hidden in this app, which is on your list.'
    case 'HIDDEN_OWN_APP':
      return 'Ready. It does not appear inside Undertone itself.'
    case 'HIDDEN_KEYBOARD_CLOSED':
      return 'Ready. It appears while the keyboard is open.'
    case 'HIDDEN_TURNED_OFF':
      return 'Turned off.'
    case 'HIDDEN_NO_CONSENT':
      return 'Waiting for you to agree to the disclosure.'
    default:
      return 'Ready.'
  }
}

/** The microphone paths, as the advanced setting explains them. */
export const MIC_PATHS = [
  { value: 'auto', label: 'Automatic', detail: 'Try each way in turn and remember the first that works on this phone.' },
  {
    value: 'foregroundService',
    label: 'Recording service',
    detail: 'Starts a recording service with a notification (Stop, Cancel) when you touch the bubble.',
  },
  { value: 'inService', label: 'Inside the bubble', detail: 'Records directly in the bubble’s service, with no separate service.' },
  {
    value: 'trampoline',
    label: 'Brief hand-off',
    detail: 'Undertone comes to the front for an instant to start recording. Use only if the others fail.',
  },
] as const
