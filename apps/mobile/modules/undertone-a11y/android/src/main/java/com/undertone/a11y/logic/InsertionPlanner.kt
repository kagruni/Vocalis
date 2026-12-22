package com.undertone.a11y.logic

/** The ways the bubble can put text into another app's field, best first. */
enum class InsertionStrategy {
  /** `ACTION_SET_TEXT` with our text spliced in at the selection, then `ACTION_SET_SELECTION`. */
  SET_TEXT,
  /** Our text on the clipboard, `ACTION_PASTE`, then the previous clip put back if we could read it. */
  PASTE,
  /** Leave the text on the clipboard and tell the user. Always possible, so always last. */
  CLIPBOARD,
}

/** What the focused node offers, read from `AccessibilityNodeInfo` just before inserting. */
data class NodeCapabilities(
  val packageName: String?,
  val supportsSetText: Boolean,
  val supportsPaste: Boolean,
  /** `getText()` is null although the field is not empty, so splicing would wipe its content. */
  val textUnknown: Boolean,
  /** The node sits inside a WebView; its text often omits formatting, so replacing it is lossy. */
  val insideWebView: Boolean,
  /** `getMaxTextLength()`, or -1 for no limit. */
  val maxTextLength: Int,
  /** The length the field would have after splicing. */
  val splicedLength: Int,
  /**
   * The field's text carries formatting, links or mentions ([RichText.hasFormatting]). Replacing
   * the whole text would flatten them, so only pasting at the cursor is used.
   */
  val richText: Boolean = false,
)

object InsertionPlanner {
  /**
   * Apps whose fields are known to need a particular order, found by trying them on real
   * devices. Keys are package names. Empty for now; the generic rules below apply.
   */
  val KNOWN_APPS: Map<String, List<InsertionStrategy>> = emptyMap()

  fun plan(node: NodeCapabilities, overrides: Map<String, List<InsertionStrategy>> = KNOWN_APPS): List<InsertionStrategy> {
    val override = node.packageName?.let { overrides[it] }
    val order = override ?: defaultOrder(node)
    return (order.filter { usable(it, node) } + InsertionStrategy.CLIPBOARD).distinct()
  }

  private fun defaultOrder(node: NodeCapabilities): List<InsertionStrategy> =
    if (node.richText) {
      // Better on the clipboard than a message whose mentions and links were stripped.
      listOf(InsertionStrategy.PASTE)
    } else if (node.insideWebView || node.textUnknown) {
      // Pasting inserts at the cursor without us rewriting content we cannot fully see.
      listOf(InsertionStrategy.PASTE, InsertionStrategy.SET_TEXT)
    } else {
      listOf(InsertionStrategy.SET_TEXT, InsertionStrategy.PASTE)
    }

  private fun usable(strategy: InsertionStrategy, node: NodeCapabilities): Boolean = when (strategy) {
    InsertionStrategy.SET_TEXT ->
      node.supportsSetText && !node.textUnknown && (node.maxTextLength < 0 || node.splicedLength <= node.maxTextLength)
    InsertionStrategy.PASTE -> node.supportsPaste
    InsertionStrategy.CLIPBOARD -> true
  }
}

/**
 * Whether a field's text has spans worth keeping (bold, links, mentions, colours). Takes the span
 * class names and flags of `node.text as Spanned`, so it runs under JUnit. Spans the system or the
 * keyboard add to plain text (spelling and suggestion marks, the composing region) do not count.
 */
object RichText {
  /** `Spanned.SPAN_COMPOSING`: part of the keyboard's word in progress, not formatting. */
  const val SPAN_COMPOSING = 0x100

  private val IGNORED = setOf(
    "android.text.style.SuggestionSpan",
    "android.text.style.SpellCheckSpan",
    "android.text.style.SuggestionRangeSpan",
    "android.text.style.LocaleSpan",
    "android.text.style.TtsSpan",
    "android.text.Selection\$START",
    "android.text.Selection\$END",
  )

  data class Span(val className: String, val flags: Int)

  fun hasFormatting(spans: List<Span>): Boolean =
    spans.any { it.className !in IGNORED && (it.flags and SPAN_COMPOSING) == 0 }
}

/**
 * Deciding whether `ACTION_SET_TEXT` took effect. Compose, Flutter and some React Native fields
 * accept the action and update a frame or two later, so a field that has not changed yet is
 * checked again for a moment before pasting; pasting while the set text is still on its way
 * would put the words in twice.
 */
object SetTextCheck {
  enum class Verdict {
    /** The field holds what we set (or something an app made of it). */
    APPLIED,
    /** The field still holds exactly what it had before: look again, then paste. */
    UNCHANGED,
  }

  /** Re-checks after the action returned true, in ms from the action. */
  val RECHECK_DELAYS_MS: List<Long> = listOf(80L, 200L, 400L)

  /**
   * [before] is the field's text before the action ("" for an empty field), [actual] what it
   * reports now. Any change counts as applied: an app that reformats our text (autocorrect,
   * mentions) must not get it a second time.
   */
  fun verdict(before: String, expected: String, actual: String?, inserted: String): Verdict = when {
    TextSplice.looksApplied(expected, actual, inserted) -> Verdict.APPLIED
    (actual ?: "") != before -> Verdict.APPLIED
    else -> Verdict.UNCHANGED
  }
}
