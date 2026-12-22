package com.undertone.a11y

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.Configuration
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.Toast
import com.undertone.a11y.logic.BubbleRules
import com.undertone.a11y.logic.BubbleVisibility
import com.undertone.a11y.logic.EditAnchor
import com.undertone.a11y.logic.FieldClassifier
import com.undertone.a11y.logic.FieldKind
import com.undertone.a11y.logic.FieldSnapshot
import com.undertone.a11y.logic.FieldState
import com.undertone.a11y.logic.GestureMachine
import com.undertone.a11y.logic.ScreenshotScale
import com.undertone.a11y.logic.UndoRecord
import com.undertone.a11y.logic.WritingTarget
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference

/**
 * The dictation bubble. Watches which text field has focus, shows the bubble over
 * editable, non-secret fields in apps not on the hide-in list, records while the bubble is held
 * or active, and inserts the cleaned-up text into whichever field is focused when it is ready.
 *
 * It only ever reads the focused field (its text, selection and app) and only ever types text
 * the user dictated or asked to have rewritten. It takes a screenshot only when the user picks
 * "Ask about the screen" from the bubble's menu, and only that once. Until the user accepts the
 * in-app disclosure it does nothing at all, even if accessibility access was switched on from
 * system settings directly.
 */
class UndertoneAccessibilityService : AccessibilityService(), DictationEngine.Surface {
  private val main = Handler(Looper.getMainLooper())
  private lateinit var config: BubbleConfig
  private lateinit var engine: DictationEngine
  private lateinit var overlay: BubbleOverlay
  private lateinit var inserter: TextInserter
  private lateinit var answerCard: AnswerCard
  private var undo: UndoRecord? = null
  /** Taking a screenshot: the bubble stays out of the picture until it is done. */
  private var capturing = false
  private var currentPackage: String? = null
  private val evaluate = Runnable { evaluateNow() }

  private val prefsListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> schedule(0) }

  override fun onServiceConnected() {
    super.onServiceConnected()
    config = BubbleConfig(this)
    inserter = TextInserter(this)
    answerCard = AnswerCard(this)
    engine = DictationEngine(this, "bubble", this, forKeyboard = false, draggable = true)
    overlay = BubbleOverlay(this, config, engine::dispatch, menu)
    config.prefs.registerOnSharedPreferenceChangeListener(prefsListener)
    instance = WeakReference(this)
    UndertoneA11yModule.emitStatusChange()
    schedule(0)
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (!::config.isInitialized) return
    when (event?.eventType) {
      AccessibilityEvent.TYPE_VIEW_FOCUSED,
      AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED,
      AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
      AccessibilityEvent.TYPE_WINDOWS_CHANGED,
      -> schedule(EVALUATE_DELAY_MS)
    }
  }

  override fun onInterrupt() {
    // Feedback interruption; the bubble gives no spoken feedback, so there is nothing to stop.
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (::overlay.isInitialized) overlay.onConfigurationChanged()
  }

  override fun onUnbind(intent: Intent?): Boolean {
    shutdown()
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    shutdown()
    super.onDestroy()
  }

  private fun shutdown() {
    if (!::config.isInitialized) return
    main.removeCallbacks(evaluate)
    config.prefs.unregisterOnSharedPreferenceChangeListener(prefsListener)
    engine.abort()
    overlay.hide()
    answerCard.dismiss()
    if (instance?.get() === this) instance = null
    UndertoneA11yModule.emitStatusChange()
  }

  private fun schedule(delay: Long) {
    main.removeCallbacks(evaluate)
    main.postDelayed(evaluate, delay)
  }

  /** Decides whether the bubble should be on screen right now. */
  private fun evaluateNow() {
    val focused = if (config.consented && config.enabled) focusedField() else null
    val snapshot = focused?.let { snapshot(it) }
    if (snapshot != null) currentPackage = snapshot.packageName
    val visibility = BubbleRules.visibility(
      field = snapshot,
      busy = engine.busy || engine.machine.state is GestureMachine.State.Showing,
      enabled = config.enabled,
      consented = config.consented,
      hiddenPackages = config.hiddenPackages,
      ownPackage = packageName,
      keyboardVisible = keyboardVisible(),
    )
    config.lastVisibility = visibility.name
    if (BubbleRules.isShown(visibility) && !capturing) overlay.show() else overlay.hide()
  }

  private fun focusedField(): AccessibilityNodeInfo? = try {
    findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
  } catch (_: Exception) {
    null
  }

  private fun snapshot(node: AccessibilityNodeInfo) = FieldSnapshot(
    packageName = node.packageName?.toString(),
    className = node.className?.toString(),
    editable = node.isEditable,
    password = node.isPassword,
    inputType = node.inputType,
    enabled = node.isEnabled,
  )

  /** Null when the window list is unavailable, so an unknown keyboard state never hides the bubble. */
  private fun keyboardVisible(): Boolean? = try {
    val list = windows
    if (list.isNullOrEmpty()) null else list.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
  } catch (_: Exception) {
    null
  }

  private fun appLabel(packageName: String?): String? {
    if (packageName == null) return null
    return try {
      packageManager.getApplicationLabel(packageManager.getApplicationInfo(packageName, 0)).toString()
    } catch (_: Exception) {
      null
    }
  }

  /** The focused field, if it is one we may read: editable text, never a secret field. */
  private fun readableField(): AccessibilityNodeInfo? {
    val node = focusedField() ?: return null
    return if (FieldClassifier.classify(snapshot(node)) == FieldKind.TEXT) node else null
  }

  // DictationEngine.Surface

  override fun fieldContext(): DictationEngine.FieldContext {
    val node = readableField()
    val packageName = node?.packageName?.toString() ?: currentPackage
    // Accessibility nodes do not carry the field's IME options, so an incognito field
    // (IME_FLAG_NO_PERSONALIZED_LEARNING) cannot be recognised from here; the keyboard does.
    if (node == null) return DictationEngine.FieldContext(packageName, appLabel(packageName), null)
    val state = fieldState(node)
    val text = state.text
    val start = state.selectionStart
    val end = state.selectionEnd
    // The text before the cursor is used for cleanup; the selection by command mode and polish,
    // and the whole field by polish when nothing is selected. Nothing else on screen is read.
    val before = text?.let {
      val cursor = if (start < 0 || end < 0) it.length else minOf(start, end)
      it.substring(0, cursor.coerceIn(0, it.length))
    }
    return DictationEngine.FieldContext(
      packageName = packageName,
      appLabel = appLabel(packageName),
      textBeforeCursor = before?.takeLast(CONTEXT_CHARS),
      selection = WritingTarget.selection(text, start, end),
      fullText = text,
      state = state,
    )
  }

  /** The field's identity (app, window and view), text and selection, as read just now. */
  private fun fieldState(node: AccessibilityNodeInfo): FieldState {
    // AccessibilityNodeInfo's hashCode is built from its window and source view ids, the same
    // parts its equals compares, so it names the view rather than this copy of its info.
    val key = "${node.packageName}|${node.windowId}|${node.viewIdResourceName}|${node.hashCode()}"
    val text = if (node.isShowingHintText) "" else node.text?.toString()
    return FieldState(key, text, node.textSelectionStart, node.textSelectionEnd)
  }

  override fun replace(text: String, anchor: EditAnchor, done: (GestureMachine.Outcome) -> Unit) {
    val node = readableField()
    val now = node?.let {
      it.refresh()
      fieldState(it)
    }
    if (now == null || !anchor.matches(now)) {
      Clipboard.copy(this, text)
      Toast.makeText(this, DictationEngine.MOVED_ON, Toast.LENGTH_LONG).show()
      done(GestureMachine.Outcome.Copied(text))
      return
    }
    inserter.insert(node, text, replaceAll = anchor.replaceAll) { result ->
      when (result) {
        is TextInserter.Result.Inserted -> {
          undo = result.undo
          done(GestureMachine.Outcome.Inserted(text))
        }
        TextInserter.Result.Copied -> done(GestureMachine.Outcome.Copied(text))
      }
    }
  }

  override fun showAnswer(question: String?, answer: String) {
    answerCard.show(answer)
  }

  override fun deliver(text: String, done: (GestureMachine.Outcome) -> Unit) {
    // Whichever field is focused now: the user may have switched apps while speaking.
    inserter.insert(readableField(), text) { result ->
      when (result) {
        is TextInserter.Result.Inserted -> {
          undo = result.undo
          done(GestureMachine.Outcome.Inserted(text))
        }
        TextInserter.Result.Copied -> done(GestureMachine.Outcome.Copied(text))
      }
    }
  }

  override fun render(state: GestureMachine.State, level: Float, elapsedMs: Long) {
    overlay.render(state, level, elapsedMs)
    // Busy → idle may mean the bubble should go away now.
    if (!engine.busy) schedule(EVALUATE_DELAY_MS) else if (!overlay.isShowing) overlay.show()
  }

  override fun moveBy(dx: Float, dy: Float) = overlay.moveBy(dx, dy)

  override fun settle() = overlay.settle()

  private val menu = object : BubbleOverlay.Menu {
    override fun items(): List<Pair<String, () -> Unit>> = buildList {
      add(getString(R.string.undertone_menu_command) to { engine.startCommand() })
      for (prompt in config.polishPrompts) add(getString(R.string.undertone_menu_polish, prompt.name) to { engine.polish(prompt.id) })
      add(getString(R.string.undertone_menu_ask_screen) to { askAboutScreen() })
      engine.lastText?.let { last -> add(getString(R.string.undertone_menu_paste_last) to { pasteLast(last) }) }
      undo?.let { record ->
        if (record.packageName == currentPackage) add(getString(R.string.undertone_menu_undo) to { undoLast(record) })
      }
      currentPackage?.let { packageName ->
        val label = appLabel(packageName) ?: packageName
        add(getString(R.string.undertone_menu_hide_in, label) to {
          config.hide(packageName, label)
          schedule(0)
        })
      }
      add(getString(R.string.undertone_menu_settings) to { openApp("undertone://android-bubble") })
      add(getString(R.string.undertone_menu_turn_off) to {
        config.enabled = false
        schedule(0)
      })
    }
  }

  /**
   * Takes one screenshot (with the bubble out of the picture), then records the question about
   * it. Only ever on this explicit request from the menu; the picture goes to the user's own
   * cleanup model with the question and is not kept.
   */
  private fun askAboutScreen() {
    if (engine.busy) return
    answerCard.dismiss()
    capturing = true
    overlay.hide()
    main.postDelayed({
      try {
        takeScreenshot(
          Display.DEFAULT_DISPLAY,
          mainExecutor,
          object : TakeScreenshotCallback {
            override fun onSuccess(screenshot: ScreenshotResult) {
              val image = try {
                encode(screenshot)
              } catch (error: Exception) {
                Log.w(TAG, "Could not encode the screenshot", error)
                null
              } finally {
                screenshot.hardwareBuffer.close()
              }
              finishCapture()
              if (image == null) {
                notice(getString(R.string.undertone_screenshot_unreadable))
              } else {
                engine.startScreenQuestion(image)
              }
            }

            override fun onFailure(errorCode: Int) {
              finishCapture()
              notice(
                if (errorCode == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) {
                  getString(R.string.undertone_screenshot_not_allowed)
                } else {
                  getString(R.string.undertone_screenshot_failed_code, errorCode)
                },
              )
            }
          },
        )
      } catch (error: Exception) {
        Log.w(TAG, "takeScreenshot failed", error)
        finishCapture()
        notice(getString(R.string.undertone_screenshot_failed))
      }
    }, CAPTURE_DELAY_MS)
  }

  private fun finishCapture() {
    capturing = false
    overlay.show()
    schedule(0)
  }

  private fun notice(message: String) {
    overlay.render(GestureMachine.State.Showing(GestureMachine.Outcome.Notice(message)), 0f, 0)
  }

  /** The screenshot as a JPEG, scaled so its long edge is at most [ScreenshotScale.MAX_EDGE], in base64. */
  private fun encode(screenshot: ScreenshotResult): String? {
    val hardware = Bitmap.wrapHardwareBuffer(screenshot.hardwareBuffer, screenshot.colorSpace) ?: return null
    val software = hardware.copy(Bitmap.Config.ARGB_8888, false)
    hardware.recycle()
    val (width, height) = ScreenshotScale.target(software.width, software.height)
    val scaled = if (width == software.width && height == software.height) software else Bitmap.createScaledBitmap(software, width, height, true)
    val out = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
    if (scaled !== software) scaled.recycle()
    software.recycle()
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }

  private fun pasteLast(text: String) {
    inserter.insert(readableField(), text) { result ->
      when (result) {
        is TextInserter.Result.Inserted -> Unit
        TextInserter.Result.Copied -> overlay.render(GestureMachine.State.Showing(GestureMachine.Outcome.Copied(text)), 0f, 0)
      }
    }
  }

  private fun undoLast(record: UndoRecord) {
    if (inserter.undo(readableField(), record)) {
      undo = null
    } else {
      overlay.render(GestureMachine.State.Showing(GestureMachine.Outcome.Notice(getString(R.string.undertone_nothing_to_undo))), 0f, 0)
    }
  }

  private fun openApp(uri: String) {
    try {
      startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) {
      packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
  }

  companion object {
    private const val EVALUATE_DELAY_MS = 120L
    private const val TAG = "UndertoneBubble"
    /** Long enough for the bubble's window to leave the screen before the picture is taken. */
    private const val CAPTURE_DELAY_MS = 180L
    private const val JPEG_QUALITY = 80
    /** Enough context for cleanup; the prompt trims it further. */
    private const val CONTEXT_CHARS = 2_000

    @Volatile var instance: WeakReference<UndertoneAccessibilityService>? = null
      private set

    val running: Boolean
      get() = instance?.get() != null

    /** Why the bubble is hidden or shown, for the status screen. */
    fun visibilityReason(config: BubbleConfig): String =
      if (running) config.lastVisibility.ifEmpty { BubbleVisibility.HIDDEN_NO_FIELD.name } else "SERVICE_OFF"
  }
}
