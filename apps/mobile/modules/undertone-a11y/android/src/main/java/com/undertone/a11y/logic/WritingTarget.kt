package com.undertone.a11y.logic

/**
 * What command mode and polish work on in a field: the selection when there is one,
 * otherwise (polish only) the whole field. Pure Kotlin so it runs under JUnit.
 */
data class WritingTarget(
  /** The text the model gets. */
  val text: String,
  /** Replace the field's whole text with the result, rather than the selection. */
  val replaceAll: Boolean,
) {
  /** What polish can do with a field. */
  sealed class Polish {
    data class Ready(val target: WritingTarget) : Polish()
    /** Nothing (or only whitespace) to polish. */
    object Empty : Polish()
    /**
     * The selection, or the field with nothing selected, is longer than [MAX_CHARS]. Polishing
     * only its start and then replacing all of it would delete the rest, so it is refused.
     */
    object TooLong : Polish()
  }

  companion object {
    /** More than this is a document; the JS side refuses it with a message (MAX_POLISH_WORDS there). */
    const val MAX_CHARS = 40_000

    /** The selected text, or null when nothing (or only whitespace) is selected. */
    fun selection(text: String?, selectionStart: Int, selectionEnd: Int): String? {
      if (text == null || selectionStart < 0 || selectionEnd < 0) return null
      val start = minOf(selectionStart, selectionEnd).coerceIn(0, text.length)
      val end = maxOf(selectionStart, selectionEnd).coerceIn(0, text.length)
      val selected = text.substring(start, end)
      return selected.ifBlank { null }
    }

    /**
     * Polish: the selection, or the whole field. [fieldTooLong] says the field holds more than
     * could be read (the keyboard reads at most [MAX_CHARS] + 1 characters), so [fieldText] is
     * only part of it.
     */
    fun forPolish(fieldText: String?, selection: String?, fieldTooLong: Boolean = false): Polish {
      if (!selection.isNullOrBlank()) {
        return if (selection.length > MAX_CHARS) Polish.TooLong else Polish.Ready(WritingTarget(selection, replaceAll = false))
      }
      if (fieldTooLong || (fieldText != null && fieldText.length > MAX_CHARS)) return Polish.TooLong
      if (fieldText.isNullOrBlank()) return Polish.Empty
      return Polish.Ready(WritingTarget(fieldText, replaceAll = true))
    }
  }
}

/**
 * A field as a surface sees it at one moment: which field it is, its text and its selection.
 * [fieldKey] is null when there is no field we may write to; [text] is null when the field's
 * text could not be read in full.
 */
data class FieldState(
  val fieldKey: String?,
  val text: String?,
  val selectionStart: Int,
  val selectionEnd: Int,
  /** The selected text, read separately where the surface can (the keyboard's `getSelectedText`). */
  val selected: String? = null,
  /** The field holds more than [WritingTarget.MAX_CHARS] characters; [text] is null then. */
  val textTooLong: Boolean = false,
) {
  /** The selection as an ordered range, or null when the field reports none. */
  val range: Pair<Int, Int>?
    get() = if (selectionStart < 0 || selectionEnd < 0) null else minOf(selectionStart, selectionEnd) to maxOf(selectionStart, selectionEnd)

  /** The selected text: [selected] when given, else cut from [text]. */
  fun selectedText(): String? {
    if (selected != null) return selected
    val value = text ?: return null
    val (start, end) = range ?: return null
    if (end > value.length) return null
    return value.substring(start, end)
  }
}

/**
 * Where a polish or command result goes back: the field it was read from and what it held then.
 * The model can take seconds; by the time it answers the user may have moved to another field,
 * typed, or selected something else. The result replaces the original only while the same field
 * still holds the same text (whole-field polish) or the same selection (polish of a selection, a
 * command on a selection); otherwise it goes to the clipboard.
 */
data class EditAnchor(
  val fieldKey: String,
  /** Replace the field's whole text, rather than the selection. */
  val replaceAll: Boolean,
  /** The whole text ([replaceAll]) or the selected text the request was made from. */
  val original: String,
  /** The ordered selection then (ignored for [replaceAll]). */
  val selectionStart: Int = -1,
  val selectionEnd: Int = -1,
) {
  fun matches(now: FieldState): Boolean {
    if (now.fieldKey == null || now.fieldKey != fieldKey) return false
    if (replaceAll) return now.text != null && now.text == original
    if (now.range != (minOf(selectionStart, selectionEnd) to maxOf(selectionStart, selectionEnd))) return false
    return now.selectedText() == original
  }

  companion object {
    /**
     * The anchor for a request made from [field] about [target] (polish), or about the selection
     * (a command; [target] null). Null when there is nothing to anchor to: a command with nothing
     * selected writes new text at the cursor like a dictation does.
     */
    fun of(field: FieldState, target: WritingTarget?): EditAnchor? {
      val key = field.fieldKey ?: return null
      if (target != null && target.replaceAll) return EditAnchor(key, replaceAll = true, original = target.text)
      val (start, end) = field.range ?: return null
      if (start == end) return null
      val selected = target?.text ?: field.selectedText() ?: return null
      if (selected.isBlank()) return null
      return EditAnchor(key, replaceAll = false, original = selected, selectionStart = start, selectionEnd = end)
    }
  }
}

/** Scaling a screenshot before it goes to a model: big enough to read, small enough to send. */
object ScreenshotScale {
  /** The long edge, in pixels, models read text well at without wasting upload. */
  const val MAX_EDGE = 1568

  /** The size to scale [width] × [height] to, keeping the aspect ratio; never scales up. */
  fun target(width: Int, height: Int, maxEdge: Int = MAX_EDGE): Pair<Int, Int> {
    if (width <= 0 || height <= 0) return 0 to 0
    val edge = maxOf(width, height)
    if (edge <= maxEdge) return width to height
    val scale = maxEdge.toDouble() / edge
    return maxOf(1, Math.round(width * scale).toInt()) to maxOf(1, Math.round(height * scale).toInt())
  }
}

/** A saved polish prompt as the bubble's and keyboard's menus list it (id and name only). */
data class PromptChoice(val id: String, val name: String) {
  companion object {
    /** The most a menu lists; the app allows nine. */
    const val MAX = 9

    /**
     * Reads `[{"id":…,"name":…},…]` as the app stores it, skipping malformed entries. Written by
     * hand rather than with org.json so it runs under plain JUnit.
     */
    fun parse(json: String?): List<PromptChoice> {
      if (json.isNullOrBlank()) return emptyList()
      val objects = Regex("\\{[^{}]*\\}").findAll(json).map { it.value }
      val result = mutableListOf<PromptChoice>()
      for (item in objects) {
        val id = field(item, "id") ?: continue
        val name = field(item, "name") ?: continue
        if (id.isBlank() || name.isBlank() || result.any { it.id == id }) continue
        result.add(PromptChoice(id, name))
        if (result.size == MAX) break
      }
      return result
    }

    private fun field(item: String, key: String): String? {
      val match = Regex("\"" + key + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").find(item) ?: return null
      return unescape(match.groupValues[1])
    }

    private fun unescape(value: String): String {
      val out = StringBuilder()
      var index = 0
      while (index < value.length) {
        val char = value[index]
        if (char == '\\' && index + 1 < value.length) {
          val next = value[index + 1]
          when (next) {
            'n' -> out.append('\n')
            't' -> out.append('\t')
            'u' -> if (index + 5 < value.length) {
              out.append(value.substring(index + 2, index + 6).toIntOrNull(16)?.toChar() ?: '?')
              index += 4
            }
            else -> out.append(next)
          }
          index += 2
        } else {
          out.append(char)
          index += 1
        }
      }
      return out.toString()
    }
  }
}
