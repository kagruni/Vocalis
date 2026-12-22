package com.undertone.ime.logic

/**
 * The keyboard's layout and typing rules, kept free of Android so they are unit-tested: which keys
 * each layer has, what shift does, and how a field's input type shapes the keyboard.
 */
sealed class Key {
  data class Char(val value: String, val alternate: String? = null) : Key()
  object Shift : Key()
  object Backspace : Key()
  object Space : Key()
  object Return : Key()
  object Globe : Key()
  /** Switches to another layer. */
  data class Layer(val target: KeyboardModel.LayerId, val label: String) : Key()
}

class KeyboardModel {
  enum class LayerId { LETTERS, SYMBOLS, MORE_SYMBOLS }
  enum class ShiftState { OFF, ONCE, LOCKED }

  var layer: LayerId = LayerId.LETTERS
    private set
  var shift: ShiftState = ShiftState.OFF
    private set
  private var lastShiftTap = 0L

  fun rows(): List<List<Key>> = when (layer) {
    LayerId.LETTERS -> LETTERS
    LayerId.SYMBOLS -> SYMBOLS
    LayerId.MORE_SYMBOLS -> MORE_SYMBOLS
  }

  /** The text a character key types right now. */
  fun output(key: Key.Char): String =
    if (layer == LayerId.LETTERS && shift != ShiftState.OFF) key.value.uppercase() else key.value

  /** After a character is typed: a one-shot shift ends, caps lock stays. */
  fun afterChar() {
    if (shift == ShiftState.ONCE) shift = ShiftState.OFF
  }

  /** Shift tapped at [at] ms: off → once → off, and a quick double tap locks caps. */
  fun tapShift(at: Long) {
    shift = when {
      shift == ShiftState.LOCKED -> ShiftState.OFF
      shift == ShiftState.ONCE && at - lastShiftTap < DOUBLE_TAP_MS -> ShiftState.LOCKED
      shift == ShiftState.ONCE -> ShiftState.OFF
      else -> ShiftState.ONCE
    }
    lastShiftTap = at
  }

  /** Automatic capitalisation from the editor's caps mode (`InputConnection.getCursorCapsMode`). */
  fun autoCapitalize(capsMode: Int) {
    if (shift == ShiftState.LOCKED || layer != LayerId.LETTERS) return
    shift = if (capsMode != 0) ShiftState.ONCE else ShiftState.OFF
  }

  fun switchTo(target: LayerId) {
    layer = target
    if (target != LayerId.LETTERS) shift = ShiftState.OFF
  }

  companion object {
    const val DOUBLE_TAP_MS = 350L

    private fun chars(text: String): List<Key> = text.split(' ').map { Key.Char(it) }

    val LETTERS: List<List<Key>> = listOf(
      chars("q w e r t y u i o p"),
      chars("a s d f g h j k l"),
      listOf(Key.Shift) + chars("z x c v b n m") + Key.Backspace,
      listOf(Key.Layer(LayerId.SYMBOLS, "?123"), Key.Globe, Key.Char(","), Key.Space, Key.Char("."), Key.Return),
    )

    val SYMBOLS: List<List<Key>> = listOf(
      chars("1 2 3 4 5 6 7 8 9 0"),
      chars("@ # $ % & - + ( )"),
      listOf(Key.Layer(LayerId.MORE_SYMBOLS, "=\\<")) + chars("* \" ' : ; ! ?") + Key.Backspace,
      listOf(Key.Layer(LayerId.LETTERS, "ABC"), Key.Globe, Key.Char(","), Key.Space, Key.Char("."), Key.Return),
    )

    val MORE_SYMBOLS: List<List<Key>> = listOf(
      chars("~ ` | • √ π ÷ × ¶ ∆"),
      chars("£ € ¥ ^ ° = { } \\"),
      listOf(Key.Layer(LayerId.SYMBOLS, "?123")) + chars("[ ] < > _ © ®") + Key.Backspace,
      listOf(Key.Layer(LayerId.LETTERS, "ABC"), Key.Globe, Key.Char(","), Key.Space, Key.Char("."), Key.Return),
    )
  }
}

/** How a field's `EditorInfo` shapes the keyboard. */
data class FieldPolicy(
  /** Dictation is never offered in password and other secret fields. */
  val micAllowed: Boolean,
  /** Whether the field's text may be read for cleanup context. */
  val contextAllowed: Boolean,
  /**
   * The app asked keyboards not to learn from this field (`IME_FLAG_NO_PERSONALIZED_LEARNING`,
   * e.g. an incognito tab): dictation still works, but no context goes to the model and History
   * keeps no text.
   */
  val incognito: Boolean,
  val initialLayer: KeyboardModel.LayerId,
  /** The editor action the return key performs, or null to type a new line. */
  val returnAction: Int?,
  val returnLabel: String,
) {
  companion object {
    // android.text.InputType and android.view.inputmethod.EditorInfo, copied to stay Android-free.
    private const val TYPE_MASK_CLASS = 0x0000000f
    private const val TYPE_MASK_VARIATION = 0x00000ff0
    private const val TYPE_MASK_FLAGS = 0x00fff000
    private const val TYPE_CLASS_TEXT = 1
    private const val TYPE_CLASS_NUMBER = 2
    private const val TYPE_CLASS_PHONE = 3
    private const val TYPE_CLASS_DATETIME = 4
    private const val TYPE_TEXT_FLAG_MULTI_LINE = 0x00020000
    private const val TYPE_TEXT_VARIATION_PASSWORD = 0x80
    private const val TYPE_TEXT_VARIATION_VISIBLE_PASSWORD = 0x90
    private const val TYPE_TEXT_VARIATION_WEB_PASSWORD = 0xe0
    private const val TYPE_NUMBER_VARIATION_PASSWORD = 0x10
    const val IME_MASK_ACTION = 0x000000ff
    const val IME_ACTION_UNSPECIFIED = 0
    const val IME_ACTION_NONE = 1
    const val IME_ACTION_GO = 2
    const val IME_ACTION_SEARCH = 3
    const val IME_ACTION_SEND = 4
    const val IME_ACTION_NEXT = 5
    const val IME_ACTION_DONE = 6
    const val IME_ACTION_PREVIOUS = 7
    const val IME_FLAG_NO_ENTER_ACTION = 0x40000000
    const val IME_FLAG_NO_PERSONALIZED_LEARNING = 0x01000000

    fun from(inputType: Int, imeOptions: Int): FieldPolicy {
      val inputClass = inputType and TYPE_MASK_CLASS
      val variation = inputType and TYPE_MASK_VARIATION
      val secret = (inputClass == TYPE_CLASS_TEXT &&
        (variation == TYPE_TEXT_VARIATION_PASSWORD || variation == TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || variation == TYPE_TEXT_VARIATION_WEB_PASSWORD)) ||
        (inputClass == TYPE_CLASS_NUMBER && variation == TYPE_NUMBER_VARIATION_PASSWORD)
      val numeric = inputClass == TYPE_CLASS_NUMBER || inputClass == TYPE_CLASS_PHONE || inputClass == TYPE_CLASS_DATETIME
      val multiLine = inputClass == TYPE_CLASS_TEXT && (inputType and TYPE_MASK_FLAGS and TYPE_TEXT_FLAG_MULTI_LINE) != 0
      val action = imeOptions and IME_MASK_ACTION
      val useAction = (imeOptions and IME_FLAG_NO_ENTER_ACTION) == 0 && action != IME_ACTION_NONE && action != IME_ACTION_UNSPECIFIED && !multiLine
      val incognito = (imeOptions and IME_FLAG_NO_PERSONALIZED_LEARNING) != 0
      return FieldPolicy(
        micAllowed = !secret && !numeric,
        contextAllowed = !secret && !incognito,
        incognito = incognito,
        initialLayer = if (numeric) KeyboardModel.LayerId.SYMBOLS else KeyboardModel.LayerId.LETTERS,
        returnAction = if (useAction) action else null,
        returnLabel = if (!useAction) "⏎" else when (action) {
          IME_ACTION_GO -> "Go"
          IME_ACTION_SEARCH -> "Search"
          IME_ACTION_SEND -> "Send"
          IME_ACTION_NEXT -> "Next"
          IME_ACTION_DONE -> "Done"
          IME_ACTION_PREVIOUS -> "Prev"
          else -> "⏎"
        },
      )
    }
  }
}

/**
 * Undo for the keyboard: the last dictation is removed with `deleteSurroundingText` while the text
 * just before the cursor is still exactly what was committed.
 */
data class CommitRecord(val inserted: String, val fieldKey: String) {
  fun canUndo(fieldKey: String, textBeforeCursor: CharSequence?): Boolean =
    fieldKey == this.fieldKey && inserted.isNotEmpty() && textBeforeCursor?.toString() == inserted
}

/** The style chip: the app's style for this kind of app, or one chosen for the next dictations. */
object StyleChip {
  val ORDER: List<String?> = listOf(null, "formal", "casual", "veryCasual")

  fun next(current: String?): String? {
    val index = ORDER.indexOf(current)
    return ORDER[(index + 1) % ORDER.size]
  }

  fun label(style: String?): String = when (style) {
    "formal" -> "Formal"
    "casual" -> "Casual"
    "veryCasual" -> "Very casual"
    else -> "App style"
  }
}
