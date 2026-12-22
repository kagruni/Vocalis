package com.undertone.a11y.logic

/**
 * What the accessibility service knows about the focused node, copied out of
 * `AccessibilityNodeInfo` so the decisions below are plain, testable Kotlin.
 */
data class FieldSnapshot(
  val packageName: String?,
  val className: String?,
  val editable: Boolean,
  val password: Boolean,
  /** `EditorInfo.inputType`-style flags from `AccessibilityNodeInfo.getInputType()`. */
  val inputType: Int,
  val enabled: Boolean = true,
)

enum class FieldKind {
  /** Ordinary text: dictation makes sense here. */
  TEXT,
  /** Password and other secret fields: never read, never dictated into. */
  SECRET,
  /** Numbers, phone numbers, dates: dictation is more trouble than typing. */
  NUMERIC,
  NOT_EDITABLE,
}

object FieldClassifier {
  // android.text.InputType, copied so this file has no Android dependency.
  const val TYPE_MASK_CLASS = 0x0000000f
  const val TYPE_MASK_VARIATION = 0x00000ff0
  const val TYPE_CLASS_TEXT = 0x00000001
  const val TYPE_CLASS_NUMBER = 0x00000002
  const val TYPE_CLASS_PHONE = 0x00000003
  const val TYPE_CLASS_DATETIME = 0x00000004
  const val TYPE_TEXT_VARIATION_PASSWORD = 0x00000080
  const val TYPE_TEXT_VARIATION_VISIBLE_PASSWORD = 0x00000090
  const val TYPE_TEXT_VARIATION_WEB_PASSWORD = 0x000000e0
  const val TYPE_NUMBER_VARIATION_PASSWORD = 0x00000010

  fun classify(field: FieldSnapshot): FieldKind {
    if (!field.editable || !field.enabled) return FieldKind.NOT_EDITABLE
    if (field.password || isSecretInputType(field.inputType)) return FieldKind.SECRET
    return when (field.inputType and TYPE_MASK_CLASS) {
      TYPE_CLASS_NUMBER, TYPE_CLASS_PHONE, TYPE_CLASS_DATETIME -> FieldKind.NUMERIC
      else -> FieldKind.TEXT
    }
  }

  fun isSecretInputType(inputType: Int): Boolean {
    val inputClass = inputType and TYPE_MASK_CLASS
    val variation = inputType and TYPE_MASK_VARIATION
    return when (inputClass) {
      TYPE_CLASS_TEXT ->
        variation == TYPE_TEXT_VARIATION_PASSWORD ||
          variation == TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
          variation == TYPE_TEXT_VARIATION_WEB_PASSWORD
      TYPE_CLASS_NUMBER -> variation == TYPE_NUMBER_VARIATION_PASSWORD
      else -> false
    }
  }
}

/** Why the bubble is or isn't showing; the reason is surfaced in the app's bubble status. */
enum class BubbleVisibility {
  SHOW,
  /** Recording or processing: stays up even when the field goes away, so the user can stop or cancel. */
  SHOW_BUSY,
  HIDDEN_NO_FIELD,
  HIDDEN_SECRET_FIELD,
  HIDDEN_NUMERIC_FIELD,
  HIDDEN_APP_ON_LIST,
  HIDDEN_OWN_APP,
  HIDDEN_KEYBOARD_CLOSED,
  HIDDEN_TURNED_OFF,
  HIDDEN_NO_CONSENT,
}

object BubbleRules {
  /**
   * Whether the bubble should be on screen.
   *
   * @param field the focused input node, or null when nothing editable is focused
   * @param keyboardVisible whether an input method window is on screen; null when unknown (the
   *   window list was unavailable), in which case it is not held against the field
   */
  fun visibility(
    field: FieldSnapshot?,
    busy: Boolean,
    enabled: Boolean,
    consented: Boolean,
    hiddenPackages: Set<String>,
    ownPackage: String,
    keyboardVisible: Boolean?,
  ): BubbleVisibility {
    if (!consented) return BubbleVisibility.HIDDEN_NO_CONSENT
    if (!enabled) return BubbleVisibility.HIDDEN_TURNED_OFF
    if (busy) return BubbleVisibility.SHOW_BUSY
    if (field == null) return BubbleVisibility.HIDDEN_NO_FIELD
    val packageName = field.packageName
    if (packageName != null && packageName == ownPackage) return BubbleVisibility.HIDDEN_OWN_APP
    if (packageName != null && packageName in hiddenPackages) return BubbleVisibility.HIDDEN_APP_ON_LIST
    return when (FieldClassifier.classify(field)) {
      FieldKind.NOT_EDITABLE -> BubbleVisibility.HIDDEN_NO_FIELD
      FieldKind.SECRET -> BubbleVisibility.HIDDEN_SECRET_FIELD
      FieldKind.NUMERIC -> BubbleVisibility.HIDDEN_NUMERIC_FIELD
      FieldKind.TEXT -> if (keyboardVisible == false) BubbleVisibility.HIDDEN_KEYBOARD_CLOSED else BubbleVisibility.SHOW
    }
  }

  fun isShown(visibility: BubbleVisibility): Boolean = visibility == BubbleVisibility.SHOW || visibility == BubbleVisibility.SHOW_BUSY
}
