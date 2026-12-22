package com.undertone.a11y.logic

/**
 * Text arithmetic for putting dictated text into a field whose whole content we replace
 * (`ACTION_SET_TEXT`), and for the keyboard's `commitText`. Pure Kotlin so it runs under JUnit.
 */
object TextSplice {
  data class Result(
    /** The field's new content. */
    val text: String,
    /** Where the cursor goes: just after the inserted text. */
    val cursor: Int,
    /** What was actually inserted, spacing included. */
    val inserted: String,
  )

  /**
   * Puts [insert] in place of the selection `[selectionStart, selectionEnd)` of [current].
   *
   * - A selection of -1 (the field reports none) appends at the end.
   * - Out-of-range or reversed selections are clamped and ordered, because some apps report
   *   stale offsets after their text changed.
   * - [showingHint] means [current] is the placeholder, not content: it is replaced entirely.
   * - Spacing is adjusted so the text joins its neighbours like typed text would.
   */
  fun splice(current: String, selectionStart: Int, selectionEnd: Int, insert: String, showingHint: Boolean = false): Result {
    val base = if (showingHint) "" else current
    var start = selectionStart
    var end = selectionEnd
    if (start < 0 || end < 0) {
      start = base.length
      end = base.length
    }
    start = start.coerceIn(0, base.length)
    end = end.coerceIn(0, base.length)
    if (start > end) start = end.also { end = start }
    val before = base.substring(0, start)
    val after = base.substring(end)
    val joined = joinSpacing(before, insert, after)
    return Result(before + joined + after, before.length + joined.length, joined)
  }

  /**
   * [insert] with the spaces it needs between [before] and [after]: a space after a word, none
   * before punctuation, none doubled.
   */
  fun joinSpacing(before: String, insert: String, after: String): String {
    if (insert.isEmpty()) return insert
    var out = insert
    val previous = before.lastOrNull()
    val first = out.first()
    if (previous != null && !previous.isWhitespace() && !endsWithOpener(before) && !first.isWhitespace() && !startsClosing(out)) {
      out = " $out"
    } else if (previous != null && previous.isWhitespace() && first == ' ') {
      out = out.trimStart(' ')
    }
    val next = after.firstOrNull()
    if (next != null) {
      val last = out.last()
      if (next.isWhitespace() && last == ' ') {
        out = out.trimEnd(' ')
      } else if (!next.isWhitespace() && !startsClosing(after) && !last.isWhitespace() && !endsWithOpener(before + out)) {
        out = "$out "
      }
    }
    return out
  }

  /**
   * Whether [text] ends with something the next word attaches to without a space: an opening
   * bracket, `@`, `#`, `/`, an opening quote (a quote at the start of a word: `said "`, not
   * `"hi"` or `students'`), or a hyphen inside a word (`well-`, not the dash in `well -`).
   */
  private fun endsWithOpener(text: String): Boolean {
    val last = text.lastOrNull() ?: return false
    val beforeLast = text.getOrNull(text.length - 2)
    return when (last) {
      '"', '\'' -> beforeLast == null || beforeLast.isWhitespace() || beforeLast in OPENERS
      '-' -> beforeLast != null && !beforeLast.isWhitespace()
      else -> last in OPENERS
    }
  }

  /**
   * Whether [text] starts with punctuation that attaches to the word before it. A straight quote
   * followed by a word opens a quotation (`"hello"`) and does not; a closing one (`" and`) does.
   * A single quote before a word is an apostrophe (`'s`, `'re`) unless a matching quote closes it
   * later (`'hello'`).
   */
  private fun startsClosing(text: String): Boolean {
    val first = text.firstOrNull() ?: return false
    val second = text.getOrNull(1)
    return when (first) {
      '"' -> second == null || !second.isLetterOrDigit()
      '\'' -> second == null || !second.isLetterOrDigit() || !closesLater(text)
      else -> first in CLOSING_PUNCTUATION
    }
  }

  /** A single quote after the first character that ends a word, closing a quotation. */
  private fun closesLater(text: String): Boolean {
    for (index in 2 until text.length) {
      if (text[index] == '\'' && (index + 1 == text.length || !text[index + 1].isLetterOrDigit())) return true
    }
    return false
  }

  /**
   * Whether a field now holds what we set. Apps may normalise text (line endings, a trailing
   * newline, smart quotes), so this is lenient about everything but the inserted words.
   */
  fun looksApplied(expected: String, actual: String?, inserted: String): Boolean {
    if (actual == null) return false
    if (actual == expected) return true
    val normalisedActual = normalise(actual)
    if (normalisedActual == normalise(expected)) return true
    val core = normalise(inserted).trim()
    return core.isNotEmpty() && normalisedActual.contains(core) && normalisedActual.length >= core.length
  }

  private fun normalise(text: String): String =
    text.replace("\r\n", "\n").replace('’', '\'').replace('‘', '\'').replace('“', '"').replace('”', '"').trimEnd()

  /** Characters that should not get a space before them. */
  private val CLOSING_PUNCTUATION = setOf('.', ',', '!', '?', ';', ':', ')', ']', '}', '…', '%', '\'', '"', '’', '”')

  /** Characters after which text continues without a space (quotes and `-` are decided by [endsWithOpener]). */
  private val OPENERS = setOf('(', '[', '{', '“', '‘', '/', '@', '#', '\n')
}

/**
 * What undo needs to take back the last insertion: the field's text before and after. Undo only
 * applies while the field still holds exactly what we left in it.
 */
data class UndoRecord(val packageName: String?, val before: String, val after: String, val inserted: String) {
  fun canUndo(packageName: String?, current: String?): Boolean = packageName == this.packageName && current == after
}
