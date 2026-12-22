package com.undertone.ime

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.ExtractedTextRequest
import android.view.inputmethod.InputConnection
import android.widget.HorizontalScrollView
import android.view.inputmethod.InputMethodManager
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.undertone.a11y.Clipboard
import com.undertone.a11y.Accessibility
import com.undertone.a11y.DictationEngine
import com.undertone.a11y.PhaseAnnouncer
import com.undertone.a11y.BubbleConfig
import com.undertone.a11y.MicButtonView
import com.undertone.a11y.logic.EditAnchor
import com.undertone.a11y.logic.FieldState
import com.undertone.a11y.logic.GestureMachine
import com.undertone.a11y.logic.GestureMachine.Event
import com.undertone.a11y.logic.TextSplice
import com.undertone.a11y.logic.WritingTarget
import com.undertone.ime.logic.CommitRecord
import com.undertone.ime.logic.FieldPolicy
import com.undertone.ime.logic.Key
import com.undertone.ime.logic.KeyboardModel
import com.undertone.ime.logic.StyleChip

/**
 * The Undertone Keyboard: a plain QWERTY keyboard with the dictation bar on top. It is
 * the way in when the bubble is off, not allowed (Advanced Protection Mode, a refused Play
 * declaration) or cannot insert in an app. Text goes in with `InputConnection.commitText`; the
 * app comes from `EditorInfo.packageName`, so per-app styles work here too.
 */
@SuppressLint("ClickableViewAccessibility", "SetTextI18n")
class UndertoneKeyboardService : InputMethodService(), DictationEngine.Surface {
  private val main = Handler(Looper.getMainLooper())
  private lateinit var engine: DictationEngine
  private val model = KeyboardModel()
  private var policy = FieldPolicy.from(0, 0)
  private var style: String? = null
  private var lastCommit: CommitRecord? = null
  /** The field's selection as the editor last reported it (onUpdateSelection). */
  private var selectionStart = -1
  private var selectionEnd = -1

  private var root: LinearLayout? = null
  private var mic: MicButtonView? = null
  private var status: TextView? = null
  private var confirm: TextView? = null
  private var cancel: TextView? = null
  private var undoButton: TextView? = null
  private var pasteLast: TextView? = null
  private var styleButton: TextView? = null
  private var writeButton: TextView? = null
  /** Command mode and the polish prompts, shown under the bar when ✦ is tapped. */
  private var writingRow: HorizontalScrollView? = null
  private var keys: LinearLayout? = null

  private val density get() = resources.displayMetrics.density
  private fun dp(value: Int): Int = (value * density).toInt()
  private val dark get() = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
  private val panelColor get() = if (dark) Color.rgb(0x1E, 0x1C, 0x1A) else Color.rgb(0xE9, 0xE6, 0xE0)
  private val keyColor get() = if (dark) Color.rgb(0x3A, 0x37, 0x34) else Color.WHITE
  private val modifierColor get() = if (dark) Color.rgb(0x2C, 0x29, 0x26) else Color.rgb(0xCF, 0xCB, 0xC4)
  private val ink get() = if (dark) Color.rgb(0xF2, 0xEF, 0xEA) else Color.rgb(0x1E, 0x1C, 0x1A)

  override fun onCreate() {
    super.onCreate()
    engine = DictationEngine(this, "keyboard", this, forKeyboard = true, draggable = false)
  }

  override fun onCreateInputView(): View {
    val view = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(panelColor)
      setPadding(dp(3), dp(4), dp(3), dp(6))
    }
    view.addView(buildBar())
    val row = HorizontalScrollView(this).apply {
      isHorizontalScrollBarEnabled = false
      visibility = View.GONE
      setPadding(dp(4), 0, dp(4), dp(4))
    }
    writingRow = row
    view.addView(row)
    keys = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    view.addView(keys)
    root = view
    renderKeys()
    render(engine.machine.state, 0f, 0)
    return view
  }

  override fun onStartInputView(info: EditorInfo?, restarting: Boolean) {
    super.onStartInputView(info, restarting)
    // Back within the grace period (another field in the same app): keep recording.
    main.removeCallbacks(stopAfterDismiss)
    policy = FieldPolicy.from(info?.inputType ?: 0, info?.imeOptions ?: 0)
    selectionStart = info?.initialSelStart ?: -1
    selectionEnd = info?.initialSelEnd ?: -1
    model.switchTo(policy.initialLayer)
    updateCaps()
    renderKeys()
    render(engine.machine.state, 0f, 0)
  }

  override fun onUpdateSelection(oldSelStart: Int, oldSelEnd: Int, newSelStart: Int, newSelEnd: Int, candidatesStart: Int, candidatesEnd: Int) {
    super.onUpdateSelection(oldSelStart, oldSelEnd, newSelStart, newSelEnd, candidatesStart, candidatesEnd)
    selectionStart = newSelStart
    selectionEnd = newSelEnd
    val before = model.shift
    updateCaps()
    if (before != model.shift) renderKeys()
  }

  /**
   * The keyboard was hidden (back gesture, the app closed, another keyboard picked) while it may
   * be recording. Nothing on screen would show that the microphone is still open or let the user
   * stop it, so recording stops; what was said so far is processed and kept rather than thrown
   * away: it goes into the field if the keyboard is back by then, otherwise to the clipboard with
   * a message. A short grace period lets focus move to another field without stopping.
   */
  override fun onFinishInputView(finishingInput: Boolean) {
    super.onFinishInputView(finishingInput)
    scheduleStopAfterDismiss()
  }

  override fun onFinishInput() {
    super.onFinishInput()
    scheduleStopAfterDismiss()
  }

  private val stopAfterDismiss = Runnable {
    if (engine.machine.recording && !isInputViewShown) engine.dispatch(Event.Confirm)
  }

  private fun scheduleStopAfterDismiss() {
    if (!::engine.isInitialized || !engine.machine.recording) return
    main.removeCallbacks(stopAfterDismiss)
    main.postDelayed(stopAfterDismiss, DISMISS_GRACE_MS)
  }

  override fun onDestroy() {
    main.removeCallbacks(stopAfterDismiss)
    engine.abort()
    super.onDestroy()
  }

  // Dictation bar

  private fun buildBar(): View {
    val bar = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(4), 0, dp(4), dp(4))
    }
    val micView = MicButtonView(this).apply {
      setOnTouchListener { _, event ->
        if (!policy.micAllowed) {
          if (event.actionMasked == MotionEvent.ACTION_UP) showStatus(getString(R.string.undertone_ime_dictation_off))
          return@setOnTouchListener true
        }
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> engine.dispatch(Event.Down(event.eventTime, event.rawX, event.rawY))
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> engine.dispatch(Event.Up(event.eventTime))
        }
        true
      }
    }
    mic = micView
    bar.addView(micView, LinearLayout.LayoutParams(dp(46), dp(46)))
    status = TextView(this).apply {
      setTextColor(ink)
      textSize = 13f
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      setPadding(dp(8), 0, dp(4), 0)
    }
    bar.addView(status, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    styleButton = chip(StyleChip.label(style), getString(R.string.undertone_ime_style)) {
      style = StyleChip.next(style)
      styleButton?.text = StyleChip.label(style)
    }
    writeButton = chip("✦", getString(R.string.undertone_ime_writing)) { toggleWritingRow() }
    undoButton = chip(getString(R.string.undertone_ime_undo), getString(R.string.undertone_ime_undo_description)) { undoLast() }
    pasteLast = chip(getString(R.string.undertone_ime_paste_last), getString(R.string.undertone_ime_paste_last_description)) { engine.lastText?.let { commit(it) } }
    cancel = chip("✕", getString(R.string.undertone_ime_cancel)) { engine.dispatch(Event.Cancel) }
    confirm = chip("✓", getString(R.string.undertone_ime_finish)) { engine.dispatch(Event.Confirm) }
    for (view in listOf(styleButton, writeButton, undoButton, pasteLast, cancel, confirm)) bar.addView(view)
    return bar
  }

  /** Shows or hides the row with Command and the saved polish prompts. */
  private fun toggleWritingRow() {
    val row = writingRow ?: return
    if (row.visibility == View.VISIBLE) {
      row.visibility = View.GONE
      return
    }
    if (!policy.micAllowed || policy.incognito) {
      showStatus(getString(R.string.undertone_ime_writing_off))
      return
    }
    val line = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    line.addView(chip(getString(R.string.undertone_ime_command), getString(R.string.undertone_ime_command_description)) {
      row.visibility = View.GONE
      engine.startCommand()
    })
    for (prompt in BubbleConfig(this).polishPrompts) {
      line.addView(chip(prompt.name, getString(R.string.undertone_ime_polish, prompt.name)) {
        row.visibility = View.GONE
        engine.polish(prompt.id)
      })
    }
    row.removeAllViews()
    row.addView(line)
    row.visibility = View.VISIBLE
  }

  private fun chip(text: String, description: String, onClick: () -> Unit) = TextView(this).apply {
    this.text = text
    contentDescription = description
    textSize = 13f
    setTextColor(ink)
    gravity = Gravity.CENTER
    // Drawn 34 dp high inside a 48 dp touch target.
    minHeight = dp(Accessibility.MIN_TOUCH_DP)
    setPadding(dp(10), dp(13), dp(10), dp(13))
    background = Accessibility.inset(
      GradientDrawable().apply {
        cornerRadius = dp(17).toFloat()
        setColor(modifierColor)
      },
      0,
      dp(7),
    )
    Accessibility.button(this)
    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(4) }
    setOnClickListener { onClick() }
  }

  private fun showStatus(text: String?) {
    status?.text = text ?: ""
  }

  // DictationEngine.Surface

  override fun fieldContext(): DictationEngine.FieldContext {
    val packageName = currentInputEditorInfo?.packageName
    val connection = currentInputConnection
    // Only the text before the cursor is used for cleanup; secret and incognito fields give none.
    val before = if (connection != null && policy.contextAllowed) connection.getTextBeforeCursor(CONTEXT_CHARS, 0)?.toString() else null
    // The selection (command mode, polish) and the whole text (polish of the field), read only
    // where context is allowed at all.
    val state = if (connection != null && policy.contextAllowed) fieldState(connection) else null
    val selection = state?.selected?.ifBlank { null }
    return DictationEngine.FieldContext(
      packageName,
      appLabel(packageName),
      before,
      incognito = policy.incognito,
      selection = selection,
      fullText = state?.text,
      fullTextTooLong = state?.textTooLong == true,
      state = state,
    )
  }

  /**
   * The field as the editor reports it now. Its text is read only up to [FULL_TEXT_CHARS], one
   * more than polish takes, so a longer field shows as one (text null, `textTooLong`) rather
   * than as its first 40,000 characters.
   */
  private fun fieldState(connection: InputConnection): FieldState {
    val extracted = connection.getExtractedText(ExtractedTextRequest().apply { hintMaxChars = FULL_TEXT_CHARS }, 0)
    val raw = extracted?.text?.toString()
    val tooLong = extracted != null && raw != null && (extracted.startOffset > 0 || raw.length > WritingTarget.MAX_CHARS)
    val text = if (tooLong) null else raw
    var start = selectionStart
    var end = selectionEnd
    if (extracted != null && extracted.selectionStart >= 0 && extracted.selectionEnd >= 0) {
      start = extracted.startOffset + extracted.selectionStart
      end = extracted.startOffset + extracted.selectionEnd
    }
    val selected = connection.getSelectedText(0)?.toString()
    return FieldState(fieldKey(), text, start, end, selected, textTooLong = tooLong)
  }

  override fun replace(text: String, anchor: EditAnchor, done: (GestureMachine.Outcome) -> Unit) {
    val connection = currentInputConnection
    val now = if (connection != null && isInputViewShown && policy.micAllowed && policy.contextAllowed) fieldState(connection) else null
    if (connection == null || now == null || !anchor.matches(now)) {
      Clipboard.copy(this, text)
      Toast.makeText(this, DictationEngine.MOVED_ON, Toast.LENGTH_LONG).show()
      done(GestureMachine.Outcome.Copied(text))
      return
    }
    val ok = if (anchor.replaceAll) {
      connection.beginBatchEdit()
      connection.setSelection(0, anchor.original.length)
      val committed = connection.commitText(text, 1)
      connection.endBatchEdit()
      if (committed) lastCommit = null
      committed
    } else {
      // The selection is still the one the request was made from: the result takes its place.
      commit(text)
    }
    if (ok) {
      done(GestureMachine.Outcome.Inserted(text))
    } else {
      Clipboard.copy(this, text)
      done(GestureMachine.Outcome.Copied(text))
    }
  }

  override fun deliver(text: String, done: (GestureMachine.Outcome) -> Unit) {
    val visible = isInputViewShown
    if (policy.micAllowed && currentInputConnection != null && visible && commit(text)) {
      done(GestureMachine.Outcome.Inserted(text))
      return
    }
    Clipboard.copy(this, text)
    // The bar says "Copied" when the keyboard is up; when it is not, nothing else would.
    if (!visible) Toast.makeText(this, getString(R.string.undertone_ime_on_clipboard), Toast.LENGTH_LONG).show()
    done(GestureMachine.Outcome.Copied(text))
  }

  private val announcer = PhaseAnnouncer()

  override fun styleOverride(): String? = style

  override fun render(state: GestureMachine.State, level: Float, elapsedMs: Long) {
    announcer.update(mic, state)
    mic?.show(state)
    mic?.level = level
    mic?.alpha = if (policy.micAllowed) 1f else 0.4f
    val recording = state is GestureMachine.State.Recording || state is GestureMachine.State.Starting
    val handsFree = (state as? GestureMachine.State.Recording)?.mode == GestureMachine.Mode.HANDS_FREE ||
      (state as? GestureMachine.State.Starting)?.mode == GestureMachine.Mode.HANDS_FREE
    cancel?.visibility = if (recording || state == GestureMachine.State.Processing) View.VISIBLE else View.GONE
    confirm?.visibility = if (handsFree) View.VISIBLE else View.GONE
    val idle = !engine.busy
    styleButton?.visibility = if (idle) View.VISIBLE else View.GONE
    writeButton?.visibility = if (idle && policy.micAllowed) View.VISIBLE else View.GONE
    if (!idle) writingRow?.visibility = View.GONE
    undoButton?.visibility = if (idle && lastCommit != null) View.VISIBLE else View.GONE
    pasteLast?.visibility = if (idle && engine.lastText != null) View.VISIBLE else View.GONE
    showStatus(
      when (state) {
        is GestureMachine.State.Recording -> getString(R.string.undertone_ime_listening, elapsedMs / 60_000, elapsedMs / 1000 % 60)
        is GestureMachine.State.Starting -> getString(R.string.undertone_ime_starting)
        GestureMachine.State.Processing -> getString(R.string.undertone_ime_writing_status)
        is GestureMachine.State.Showing -> when (val outcome = state.outcome) {
          is GestureMachine.Outcome.Inserted -> null
          is GestureMachine.Outcome.Copied -> getString(R.string.undertone_ime_copied)
          is GestureMachine.Outcome.Notice -> outcome.message
          is GestureMachine.Outcome.Failed -> outcome.message
        }
        else -> if (policy.micAllowed) getString(R.string.undertone_ime_hint) else null
      },
    )
  }

  private fun commit(text: String): Boolean {
    val connection = currentInputConnection ?: return false
    // Two characters each side: spacing around quotes and hyphens looks one further (TextSplice).
    val before = connection.getTextBeforeCursor(2, 0)?.toString() ?: ""
    val selected = connection.getSelectedText(0)
    val after = if (selected.isNullOrEmpty()) connection.getTextAfterCursor(2, 0)?.toString() ?: "" else ""
    val joined = TextSplice.joinSpacing(before, text, after)
    connection.beginBatchEdit()
    val ok = connection.commitText(joined, 1)
    connection.endBatchEdit()
    if (ok) lastCommit = CommitRecord(joined, fieldKey())
    return ok
  }

  private fun undoLast() {
    val record = lastCommit ?: return
    val connection = currentInputConnection ?: return
    if (record.canUndo(fieldKey(), connection.getTextBeforeCursor(record.inserted.length, 0))) {
      connection.deleteSurroundingText(record.inserted.length, 0)
    } else {
      Clipboard.copy(this, record.inserted.trim())
      showStatus(getString(R.string.undertone_ime_text_changed))
    }
    lastCommit = null
    render(engine.machine.state, 0f, 0)
  }

  private fun fieldKey(): String {
    val info = currentInputEditorInfo
    return "${info?.packageName}/${info?.fieldId}/${info?.fieldName}"
  }

  private fun appLabel(packageName: String?): String? = try {
    packageName?.let { packageManager.getApplicationLabel(packageManager.getApplicationInfo(it, 0)).toString() }
  } catch (_: Exception) {
    null
  }

  // Typing

  private fun renderKeys() {
    val container = keys ?: return
    container.removeAllViews()
    for (row in model.rows()) {
      val line = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER
      }
      val indent = row.size == 9 && model.layer == KeyboardModel.LayerId.LETTERS
      if (indent) line.addView(View(this), LinearLayout.LayoutParams(0, 1, 0.5f))
      for (key in row) line.addView(keyView(key), LinearLayout.LayoutParams(0, dp(48), weight(key)).apply { setMargins(dp(2), dp(3), dp(2), dp(3)) })
      if (indent) line.addView(View(this), LinearLayout.LayoutParams(0, 1, 0.5f))
      container.addView(line)
    }
  }

  private fun weight(key: Key): Float = when (key) {
    Key.Space -> 4.5f
    Key.Shift, Key.Backspace, Key.Return -> 1.5f
    is Key.Layer -> 1.4f
    else -> 1f
  }

  private fun keyView(key: Key): View {
    val modifier = key !is Key.Char && key != Key.Space
    val view = TextView(this).apply {
      gravity = Gravity.CENTER
      setTextColor(ink)
      textSize = if (modifier) 14f else 20f
      typeface = if (modifier) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
      background = GradientDrawable().apply {
        cornerRadius = dp(7).toFloat()
        setColor(if (modifier) modifierColor else keyColor)
      }
      text = when (key) {
        is Key.Char -> model.output(key)
        Key.Shift -> when (model.shift) {
          KeyboardModel.ShiftState.OFF -> "⇧"
          KeyboardModel.ShiftState.ONCE -> "⬆"
          KeyboardModel.ShiftState.LOCKED -> "⇪"
        }
        Key.Backspace -> "⌫"
        Key.Space -> "space"
        Key.Return -> policy.returnLabel
        Key.Globe -> "🌐"
        is Key.Layer -> key.label
      }
      contentDescription = when (key) {
        Key.Shift -> getString(R.string.undertone_ime_key_shift)
        Key.Backspace -> getString(R.string.undertone_ime_key_delete)
        Key.Space -> getString(R.string.undertone_ime_key_space)
        Key.Return -> if (policy.returnAction == null) getString(R.string.undertone_ime_key_return) else policy.returnLabel
        Key.Globe -> getString(R.string.undertone_ime_key_globe)
        else -> null
      }
    }
    when (key) {
      Key.Backspace -> view.setOnTouchListener(RepeatListener { deleteBackward() })
      Key.Globe -> {
        view.setOnClickListener { nextKeyboard() }
        view.setOnLongClickListener {
          getSystemService(InputMethodManager::class.java)?.showInputMethodPicker()
          true
        }
      }
      else -> view.setOnClickListener {
        it.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
        press(key)
      }
    }
    return view
  }

  private fun press(key: Key) {
    val connection = currentInputConnection ?: return
    when (key) {
      is Key.Char -> {
        connection.commitText(model.output(key), 1)
        model.afterChar()
        updateCaps()
      }
      Key.Space -> {
        connection.commitText(" ", 1)
        updateCaps()
      }
      Key.Return -> {
        val action = policy.returnAction
        if (action != null) connection.performEditorAction(action) else connection.commitText("\n", 1)
        updateCaps()
      }
      Key.Shift -> model.tapShift(SystemClock.uptimeMillis())
      is Key.Layer -> model.switchTo(key.target)
      Key.Backspace, Key.Globe -> Unit
    }
    renderKeys()
  }

  private fun deleteBackward() {
    val connection = currentInputConnection ?: return
    val selected = connection.getSelectedText(0)
    if (!selected.isNullOrEmpty()) {
      connection.commitText("", 1)
    } else {
      // Key events, so apps that watch for delete (chips, empty-field back navigation) see one.
      connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
      connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL))
    }
    val before = model.shift
    updateCaps()
    if (before != model.shift) renderKeys()
  }

  private fun updateCaps() {
    val info = currentInputEditorInfo ?: return
    val connection = currentInputConnection ?: return
    model.autoCapitalize(connection.getCursorCapsMode(info.inputType))
  }

  private fun nextKeyboard() {
    if (shouldOfferSwitchingToNextInputMethod()) {
      switchToNextInputMethod(false)
    } else {
      getSystemService(InputMethodManager::class.java)?.showInputMethodPicker()
    }
  }

  /** Delete repeats while held, speeding up like a hardware key. */
  private inner class RepeatListener(private val action: () -> Unit) : View.OnTouchListener {
    private var delay = 400L
    private val repeat = object : Runnable {
      override fun run() {
        action()
        delay = (delay * 0.8).toLong().coerceAtLeast(40)
        main.postDelayed(this, delay)
      }
    }

    override fun onTouch(view: View, event: MotionEvent): Boolean {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
          action()
          delay = 400L
          main.postDelayed(repeat, delay)
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> main.removeCallbacks(repeat)
      }
      return true
    }
  }

  companion object {
    private const val CONTEXT_CHARS = 2_000
    /** One more than polish takes (WritingTarget.MAX_CHARS), to tell a longer field apart. */
    private const val FULL_TEXT_CHARS = WritingTarget.MAX_CHARS + 1
    /** How long the keyboard may be gone (moving to another field) before recording stops. */
    private const val DISMISS_GRACE_MS = 400L
  }
}
