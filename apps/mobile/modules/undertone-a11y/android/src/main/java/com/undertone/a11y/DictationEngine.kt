package com.undertone.a11y

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import com.undertone.a11y.logic.GestureMachine
import com.undertone.a11y.logic.GestureMachine.Effect
import com.undertone.a11y.logic.GestureMachine.Event
import com.undertone.a11y.logic.GestureMachine.HapticKind
import com.undertone.a11y.logic.GestureMachine.Outcome
import com.undertone.a11y.logic.EditAnchor
import com.undertone.a11y.logic.FieldState
import com.undertone.a11y.logic.MicPath
import com.undertone.a11y.logic.WritingTarget
import java.util.UUID

/**
 * One dictation surface's brain: the bubble and the Undertone Keyboard each own one. It feeds the
 * [GestureMachine], opens the microphone through [CaptureController], hands the audio to the
 * app's JavaScript through [DictationBridge], and lets the surface insert the result.
 */
class DictationEngine(
  private val context: Context,
  private val source: String,
  private val surface: Surface,
  forKeyboard: Boolean,
  draggable: Boolean,
) {
  /** What the bubble or keyboard provides. All calls on the main thread. */
  interface Surface {
    /** What is before the cursor right now, for cleanup and per-app style. */
    fun fieldContext(): FieldContext
    /** Puts [text] where it belongs, or on the clipboard, and then calls [done] (on the main thread). */
    fun deliver(text: String, done: (Outcome) -> Unit)
    fun render(state: GestureMachine.State, level: Float, elapsedMs: Long)
    fun moveBy(dx: Float, dy: Float) {}
    fun settle() {}
    /** A style the user picked for this dictation only, or null. */
    fun styleOverride(): String? = null
    /**
     * A polish or command result: put [text] in place of what [anchor] says it was made from,
     * but only if that field still holds it (the same text, or the same selection). Otherwise
     * copy [text] and say so, rather than overwrite whatever the user is in now.
     */
    fun replace(text: String, anchor: EditAnchor, done: (Outcome) -> Unit)
    /** A question about the screen was answered: show [answer] (it is not typed anywhere). */
    fun showAnswer(question: String?, answer: String) {}
  }

  /** What the next recording is for. */
  enum class Task(val mode: String) { DICTATION("dictation"), COMMAND("command"), LENS("lens") }

  data class FieldContext(
    val packageName: String?,
    val appLabel: String?,
    /** Only what cleanup uses; never read in secret or incognito fields. */
    val textBeforeCursor: String?,
    /**
     * The field asked keyboards not to learn from it (`IME_FLAG_NO_PERSONALIZED_LEARNING`, as in
     * incognito tabs): no surrounding text goes to the model and History keeps no text.
     */
    val incognito: Boolean = false,
    /** The selected text, if any. Read only when a command or polish asks for it. */
    val selection: String? = null,
    /** The field's whole text, for polishing a field with nothing selected. */
    val fullText: String? = null,
    /** The field holds more than [WritingTarget.MAX_CHARS] characters, so [fullText] is only part of it. */
    val fullTextTooLong: Boolean = false,
    /** Which field this is and its selection, to check a polish or command result still fits it. */
    val state: FieldState? = null,
  )

  val config = BubbleConfig(context)
  val machine = GestureMachine(draggable = draggable)
  private val capture = CaptureController(context, config, forKeyboard)
  private val main = Handler(Looper.getMainLooper())
  private val hold = Runnable { dispatch(Event.HoldElapsed) }
  private val clearOutcome = Runnable { dispatch(Event.OutcomeShown) }
  private var level = 0f
  private var elapsedMs = 0L
  private var requestId: String? = null
  private var task = Task.DICTATION
  /** The screenshot a question about the screen is about (JPEG, base64), until it is sent. */
  private var screenshot: String? = null

  /** The last text this surface delivered, for "Paste last transcript". In memory only. */
  var lastText: String? = null
    private set

  val busy: Boolean
    get() = machine.busy

  fun dispatch(event: Event) {
    // A touch on the idle mic is always a dictation; menu items set their task first.
    if (event is Event.Down && !machine.busy) {
      task = Task.DICTATION
      screenshot = null
    }
    val effects = machine.handle(event)
    for (effect in effects) run(effect)
    surface.render(machine.state, level, elapsedMs)
  }

  /**
   * Command mode: records an instruction for the selected text (or, with nothing selected, a
   * request to write something). The result replaces the selection.
   */
  fun startCommand() {
    if (machine.busy) return
    task = Task.COMMAND
    dispatch(Event.StartHandsFree)
  }

  /** A question about the screen: records it; [imageBase64] is the screenshot it is about. */
  fun startScreenQuestion(imageBase64: String) {
    if (machine.busy) return
    task = Task.LENS
    screenshot = imageBase64
    dispatch(Event.StartHandsFree)
  }

  /**
   * Polish with a saved prompt ([promptId], or the first one when null): the selection, or the
   * whole field when nothing is selected. No recording.
   */
  fun polish(promptId: String?) {
    if (machine.busy) return
    val field = surface.fieldContext()
    dispatch(Event.StartTask)
    if (field.incognito) {
      dispatch(Event.Processed(Outcome.Notice(context.getString(R.string.undertone_polish_private))))
      return
    }
    val target = when (val choice = WritingTarget.forPolish(field.fullText, field.selection, field.fullTextTooLong)) {
      is WritingTarget.Polish.Ready -> choice.target
      WritingTarget.Polish.TooLong -> {
        dispatch(Event.Processed(Outcome.Notice(TOO_LONG)))
        return
      }
      WritingTarget.Polish.Empty -> {
        dispatch(Event.Processed(Outcome.Notice(context.getString(R.string.undertone_polish_no_text))))
        return
      }
    }
    val anchor = field.state?.let { EditAnchor.of(it, target) }
    if (anchor == null) {
      dispatch(Event.Processed(Outcome.Notice(context.getString(R.string.undertone_polish_select))))
      return
    }
    val id = UUID.randomUUID().toString()
    requestId = id
    submit(
      DictationBridge.Request(
        id = id,
        source = source,
        audioUri = "",
        sampleRate = 16_000,
        durationMs = 0,
        interruption = null,
        packageName = field.packageName,
        appLabel = field.appLabel,
        textBeforeCursor = null,
        incognito = false,
        styleOverride = null,
        mode = "polish",
        text = target.text,
        promptId = promptId,
      ),
      anchor = anchor,
    )
  }

  /** Cancels whatever is happening (the service is going away, the keyboard closed, …). */
  fun abort() {
    if (machine.busy) dispatch(Event.Cancel)
  }

  private fun run(effect: Effect) {
    when (effect) {
      Effect.ScheduleHold -> main.postDelayed(hold, HOLD_MS)
      Effect.CancelHold -> main.removeCallbacks(hold)
      is Effect.StartMic -> startMic()
      Effect.StopMic -> stopMic()
      Effect.CancelMic -> {
        capture.cancel()
        CaptureHub.onNotificationAction = null
        level = 0f
      }
      Effect.CancelProcessing -> requestId?.let {
        DictationBridge.cancel(it)
        requestId = null
      }
      is Effect.MoveBy -> surface.moveBy(effect.dx, effect.dy)
      Effect.Settle -> surface.settle()
      is Effect.Haptic -> haptic(effect.kind)
      is Effect.ShowOutcome -> {
        main.removeCallbacks(clearOutcome)
        val delay = when (effect.outcome) {
          is Outcome.Inserted -> 1_200L
          is Outcome.Copied -> 3_000L
          is Outcome.Notice -> 3_000L
          is Outcome.Failed -> 4_500L
        }
        main.postDelayed(clearOutcome, delay)
      }
    }
  }

  private fun startMic() {
    level = 0f
    elapsedMs = 0
    // The Notetaker holds the microphone (modules/undertone-meeting, MeetingFlag).
    if (context.getSharedPreferences("undertone.android", Context.MODE_PRIVATE).getInt("meeting.recording.pid", 0) == android.os.Process.myPid()) {
      main.post { dispatch(Event.MicFailed(context.getString(R.string.undertone_meeting_busy))) }
      return
    }
    CaptureHub.onNotificationAction = { stop -> dispatch(if (stop) Event.Confirm else Event.Cancel) }
    capture.start(
      object : CaptureController.Listener {
        override fun onStarted(path: MicPath) = dispatch(Event.MicStarted(System.currentTimeMillis()))

        override fun onLevel(level: Double, durationMs: Long) {
          if (!machine.recording) return
          this@DictationEngine.level = level.toFloat()
          elapsedMs = durationMs
          if (durationMs >= MAX_RECORDING_MS) {
            dispatch(Event.Interrupted(context.getString(R.string.undertone_limit_reached, (MAX_RECORDING_MS / 60_000).toInt())))
          } else {
            surface.render(machine.state, this@DictationEngine.level, elapsedMs)
          }
        }

        override fun onFailed(message: String) = dispatch(Event.MicFailed(context.getString(R.string.undertone_mic_open_failed, message)))

        override fun onInterrupted(reason: String) = dispatch(Event.Interrupted(reason))
      },
    )
  }

  private fun stopMic() {
    CaptureHub.onNotificationAction = null
    level = 0f
    val audio = capture.stop()
    if (audio == null) {
      dispatch(Event.Processed(Outcome.Failed(context.getString(R.string.undertone_nothing_recorded))))
      return
    }
    val field = surface.fieldContext()
    val id = UUID.randomUUID().toString()
    requestId = id
    val current = task
    val image = screenshot
    task = Task.DICTATION
    screenshot = null
    val request = DictationBridge.Request(
      id = id,
      source = source,
      audioUri = "file://${audio.file.absolutePath}",
      sampleRate = audio.sampleRate,
      durationMs = audio.durationMs,
      interruption = audio.interruption,
      packageName = field.packageName,
      appLabel = field.appLabel,
      textBeforeCursor = if (field.incognito) null else field.textBeforeCursor,
      incognito = field.incognito,
      styleOverride = surface.styleOverride(),
      mode = current.mode,
      selection = if (current == Task.COMMAND && !field.incognito) field.selection else null,
      imageBase64 = if (current == Task.LENS) image else null,
    )
    // A command on a selection replaces that selection, so it is anchored like polish; without a
    // selection it writes at the cursor of whichever field is focused, like a dictation.
    val anchor = if (current == Task.COMMAND && request.selection != null) field.state?.let { EditAnchor.of(it, null) } else null
    submit(request, anchor)
  }

  private fun submit(request: DictationBridge.Request, anchor: EditAnchor? = null) {
    DictationBridge.submit(
      context,
      request,
      object : DictationBridge.Receiver {
        override fun deliver(request: DictationBridge.Request, text: String, done: (String) -> Unit) {
          if (requestId != request.id) {
            Clipboard.copy(context, text)
            done("copied")
            return
          }
          requestId = null
          if (request.mode == "lens") {
            surface.showAnswer(null, text)
            dispatch(Event.Processed(Outcome.Notice(context.getString(R.string.undertone_answered))))
            done("shown")
            return
          }
          lastText = text
          val finish = { outcome: Outcome ->
            dispatch(Event.Processed(outcome))
            done(if (outcome is Outcome.Inserted) "pasted" else "copied")
          }
          if (anchor != null) surface.replace(text, anchor, finish) else surface.deliver(text, finish)
        }

        override fun fail(request: DictationBridge.Request, message: String, notice: Boolean) {
          if (requestId != request.id) return
          requestId = null
          dispatch(Event.Processed(if (notice) Outcome.Notice(message) else Outcome.Failed(message)))
        }
      },
    )
  }

  private fun haptic(kind: HapticKind) {
    val effect = when (kind) {
      HapticKind.START -> VibrationEffect.EFFECT_CLICK
      HapticKind.STOP, HapticKind.CANCEL -> VibrationEffect.EFFECT_TICK
      HapticKind.SUCCESS -> VibrationEffect.EFFECT_TICK
      HapticKind.ERROR -> VibrationEffect.EFFECT_DOUBLE_CLICK
    }
    Haptics.play(context, config.haptics, effect)
  }

  companion object {
    const val HOLD_MS = 250L
    /** The same cap as in-app dictation (src/lib/dictation.ts). */
    const val MAX_RECORDING_MS = 12 * 60_000L
    const val TOO_LONG = "This is too long to polish in one go. Select up to 40,000 characters and try again."
    /** Shown when a polish or command result could not go back where it came from. */
    const val MOVED_ON = "The text changed while Undertone was writing, so the result is on the clipboard."
  }
}
