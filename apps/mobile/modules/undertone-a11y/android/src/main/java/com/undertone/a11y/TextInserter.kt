package com.undertone.a11y

import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Spanned
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import com.undertone.a11y.logic.InsertionPlanner
import com.undertone.a11y.logic.InsertionStrategy
import com.undertone.a11y.logic.NodeCapabilities
import com.undertone.a11y.logic.RichText
import com.undertone.a11y.logic.SetTextCheck
import com.undertone.a11y.logic.TextSplice
import com.undertone.a11y.logic.UndoRecord

/**
 * Puts text into another app's focused field through the accessibility API, in the order
 * [InsertionPlanner] gives: set the text with ours spliced in, paste, or leave it on the
 * clipboard. Main thread. Asynchronous, because a field may take a frame or two to show text set
 * with `ACTION_SET_TEXT` ([SetTextCheck]).
 */
class TextInserter(private val context: Context) {
  sealed class Result {
    data class Inserted(val strategy: InsertionStrategy, val undo: UndoRecord?) : Result()
    object Copied : Result()
  }

  private val main = Handler(Looper.getMainLooper())

  /**
   * Puts [text] at the field's selection (replacing what is selected). With [replaceAll] it
   * replaces the field's whole text instead (polish of a field with nothing selected).
   */
  fun insert(node: AccessibilityNodeInfo?, text: String, replaceAll: Boolean = false, done: (Result) -> Unit) {
    if (node == null || !node.isEditable || node.isPassword) {
      Clipboard.copy(context, text)
      done(Result.Copied)
      return
    }
    node.refresh()
    val showingHint = node.isShowingHintText
    val raw = if (showingHint) null else node.text
    val current = raw?.toString() ?: if (showingHint) "" else null
    val whole = current ?: ""
    val selectionStart = if (replaceAll) 0 else node.textSelectionStart
    val selectionEnd = if (replaceAll) whole.length else node.textSelectionEnd
    // A null text with a cursor past 0 means the app hides the content from us.
    val textUnknown = current == null && (replaceAll || selectionStart > 0)
    // Replacing everything takes the new text as it is; spacing only matters next to other text.
    val splice = if (replaceAll) TextSplice.Result(text, text.length, text) else TextSplice.splice(whole, selectionStart, selectionEnd, text, showingHint)
    val actions = node.actionList.map { it.id }.toSet()
    val capabilities = NodeCapabilities(
      packageName = node.packageName?.toString(),
      supportsSetText = AccessibilityNodeInfo.ACTION_SET_TEXT in actions,
      supportsPaste = AccessibilityNodeInfo.ACTION_PASTE in actions,
      textUnknown = textUnknown,
      insideWebView = isInsideWebView(node),
      maxTextLength = node.maxTextLength,
      splicedLength = splice.text.length,
      richText = isRich(raw),
    )
    val plan = InsertionPlanner.plan(capabilities)
    val attempt = Attempt(node, text, current, splice, capabilities.packageName, plan, done, if (replaceAll) whole.length else -1)
    attempt.next()
  }

  /** One insertion working through its plan. */
  private inner class Attempt(
    val node: AccessibilityNodeInfo,
    val text: String,
    val before: String?,
    val splice: TextSplice.Result,
    val packageName: String?,
    plan: List<InsertionStrategy>,
    val done: (Result) -> Unit,
    /** For a whole-field replacement: the field's length, selected before pasting. -1 otherwise. */
    val selectAllLength: Int = -1,
  ) {
    private val remaining = plan.toMutableList()

    fun next() {
      val strategy = remaining.removeFirstOrNull() ?: InsertionStrategy.CLIPBOARD
      val ok = try {
        when (strategy) {
          InsertionStrategy.SET_TEXT -> {
            if (setText(node, splice)) {
              verifySetText(0)
              return
            }
            false
          }
          InsertionStrategy.PASTE -> {
            if (selectAllLength >= 0) selectRange(node, 0, selectAllLength)
            paste(node, text)
          }
          InsertionStrategy.CLIPBOARD -> {
            Clipboard.copy(context, text)
            done(Result.Copied)
            return
          }
        }
      } catch (error: Exception) {
        Log.w(TAG, "Insertion by $strategy failed", error)
        false
      }
      if (ok) done(Result.Inserted(strategy, null)) else next()
    }

    /**
     * `ACTION_SET_TEXT` was accepted: wait until the field shows a change before calling it done,
     * and paste only if it still holds exactly what it had before after the last look.
     */
    private fun verifySetText(index: Int) {
      val verdict = try {
        if (!node.refresh()) {
          // The field is gone (focus moved, the app closed). It may or may not have the text;
          // the clipboard keeps the words without risking them twice.
          Clipboard.copy(context, text)
          done(Result.Copied)
          return
        }
        val actual = if (node.isShowingHintText) "" else node.text?.toString()
        SetTextCheck.verdict(before ?: "", splice.text, actual, splice.inserted)
      } catch (error: Exception) {
        Log.w(TAG, "Could not check the field after setting its text", error)
        Clipboard.copy(context, text)
        done(Result.Copied)
        return
      }
      if (verdict == SetTextCheck.Verdict.APPLIED) {
        val undo = before?.let { UndoRecord(packageName, it, splice.text, splice.inserted) }
        done(Result.Inserted(InsertionStrategy.SET_TEXT, undo))
        return
      }
      val delays = SetTextCheck.RECHECK_DELAYS_MS
      if (index < delays.size) {
        val wait = delays[index] - (if (index == 0) 0 else delays[index - 1])
        main.postDelayed({ verifySetText(index + 1) }, wait)
        return
      }
      Log.i(TAG, "The field ignored ACTION_SET_TEXT; trying the next way")
      next()
    }
  }

  /** Puts the field back as it was before [record], if nothing has changed since. */
  fun undo(node: AccessibilityNodeInfo?, record: UndoRecord): Boolean {
    if (node == null || !node.isEditable) return false
    node.refresh()
    val current = if (node.isShowingHintText) "" else node.text?.toString()
    if (!record.canUndo(node.packageName?.toString(), current)) return false
    val arguments = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, record.before) }
    if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)) return false
    val cursor = (record.after.length - record.inserted.length).coerceIn(0, record.before.length)
    setSelection(node, cursor)
    return true
  }

  /** Sends `ACTION_SET_TEXT` and places the cursor. Whether the field took it is checked after. */
  private fun setText(node: AccessibilityNodeInfo, splice: TextSplice.Result): Boolean {
    val arguments = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, splice.text) }
    if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)) return false
    setSelection(node, splice.cursor)
    return true
  }

  private fun selectRange(node: AccessibilityNodeInfo, start: Int, end: Int) {
    val arguments = Bundle().apply {
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start)
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
    }
    node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, arguments)
  }

  private fun setSelection(node: AccessibilityNodeInfo, cursor: Int) {
    val arguments = Bundle().apply {
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor)
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor)
    }
    node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, arguments)
  }

  private fun paste(node: AccessibilityNodeInfo, text: String): Boolean {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return false
    // Android 10+ lets only the focused app and the default keyboard read the clipboard, so the
    // previous clip can usually not be read back from here (null, or a SecurityException).
    val previous = try {
      clipboard.primaryClip
    } catch (_: SecurityException) {
      null
    }
    Clipboard.copy(context, text)
    val pasted = node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
    if (pasted) {
      // Put the previous clip back, or, when it could not be read, at least do not leave the
      // dictation on the clipboard for every app (and the clipboard history) to see.
      main.postDelayed({
        try {
          if (previous != null) clipboard.setPrimaryClip(previous) else clipboard.clearPrimaryClip()
        } catch (error: Exception) {
          Log.w(TAG, "Could not restore the clipboard", error)
        }
      }, RESTORE_DELAY_MS)
    }
    return pasted
  }

  /** Whether the field's text has formatting, links or mentions that replacing it would lose. */
  private fun isRich(text: CharSequence?): Boolean {
    val spanned = text as? Spanned ?: return false
    val spans = spanned.getSpans(0, spanned.length, Any::class.java) ?: return false
    return RichText.hasFormatting(spans.map { RichText.Span(it.javaClass.name, spanned.getSpanFlags(it)) })
  }

  private fun isInsideWebView(node: AccessibilityNodeInfo): Boolean {
    var current: AccessibilityNodeInfo? = node.parent
    var depth = 0
    while (current != null && depth < 40) {
      if (current.className?.toString() == "android.webkit.WebView") return true
      current = current.parent
      depth += 1
    }
    return false
  }

  companion object {
    private const val TAG = "UndertoneInsert"
    private const val RESTORE_DELAY_MS = 600L
  }
}
