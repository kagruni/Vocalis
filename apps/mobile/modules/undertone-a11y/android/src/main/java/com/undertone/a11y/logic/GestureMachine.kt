package com.undertone.a11y.logic

import kotlin.math.hypot

/**
 * The mic control's behaviour, shared by the bubble and the keyboard's mic key: hold to talk,
 * tap to start hands-free and tap (or ✓) to finish, ✕ to cancel, drag to move (bubble only).
 *
 * It is a plain state machine: the view feeds it touch and engine events and carries out the
 * effects it returns. Nothing here touches Android, so every transition is unit-tested.
 *
 * Recording starts only once the gesture is known: a hold starts it when the hold delay passes
 * ([Effect.ScheduleHold], then [Event.HoldElapsed]; with a haptic tick, so the user knows to speak), a tap starts it on release. A drag never
 * opens the microphone.
 */
class GestureMachine(
  /** Movement in px before a press turns into a drag. */
  private val touchSlop: Float = 16f,
  private val draggable: Boolean = true,
) {
  enum class Mode { HOLD, HANDS_FREE }

  sealed class Outcome {
    data class Inserted(val text: String) : Outcome()
    /** No field to type into (or every insertion failed): the text is on the clipboard. */
    data class Copied(val text: String) : Outcome()
    /** Not an error: nothing was heard, too short, and the like. */
    data class Notice(val message: String) : Outcome()
    data class Failed(val message: String) : Outcome()
  }

  sealed class State {
    object Idle : State()
    data class Pressed(val downAt: Long, val x: Float, val y: Float) : State()
    data class Dragging(val lastX: Float, val lastY: Float) : State()
    /** The microphone was asked to start; [released] records a hold that ended before it did. */
    data class Starting(val mode: Mode, val released: Boolean = false) : State()
    data class Recording(val mode: Mode, val startedAt: Long) : State()
    object Processing : State()
    data class Showing(val outcome: Outcome) : State()

    override fun toString(): String = javaClass.simpleName
  }

  sealed class Event {
    data class Down(val at: Long, val x: Float, val y: Float) : Event()
    data class Move(val x: Float, val y: Float) : Event()
    data class Up(val at: Long) : Event()
    object HoldElapsed : Event()
    /** The ✓ control. */
    object Confirm : Event()
    /** The ✕ control (or the notification's Cancel). */
    object Cancel : Event()
    data class MicStarted(val at: Long) : Event()
    data class MicFailed(val message: String) : Event()
    /** A call, another app taking the mic, or the length cap: stop and keep what was said. */
    data class Interrupted(val reason: String) : Event()
    data class Processed(val outcome: Outcome) : Event()
    object OutcomeShown : Event()
    /**
     * Start recording hands-free without a touch on the mic: a menu item (command mode, a
     * question about the screen). Ignored while busy.
     */
    object StartHandsFree : Event()
    /** Work that needs no recording (polish): go straight to processing. Ignored while busy. */
    object StartTask : Event()
  }

  sealed class Effect {
    object ScheduleHold : Effect()
    object CancelHold : Effect()
    data class StartMic(val mode: Mode) : Effect()
    /** Stop recording and process what was said. */
    object StopMic : Effect()
    /** Stop recording and throw it away. */
    object CancelMic : Effect()
    object CancelProcessing : Effect()
    data class MoveBy(val dx: Float, val dy: Float) : Effect()
    object Settle : Effect()
    data class Haptic(val kind: HapticKind) : Effect()
    /** Show the outcome, then send [Event.OutcomeShown] after a moment. */
    data class ShowOutcome(val outcome: Outcome) : Effect()
  }

  enum class HapticKind { START, STOP, CANCEL, SUCCESS, ERROR }

  var state: State = State.Idle
    private set

  val busy: Boolean
    get() = state is State.Starting || state is State.Recording || state == State.Processing

  val recording: Boolean
    get() = state is State.Starting || state is State.Recording

  fun handle(event: Event): List<Effect> {
    val current = state
    return when (event) {
      is Event.Down -> when (current) {
        State.Idle, is State.Showing -> {
          state = State.Pressed(event.at, event.x, event.y)
          listOf(Effect.ScheduleHold)
        }
        // A tap on the bubble while hands-free finishes, like ✓. Handled on release.
        else -> emptyList()
      }

      is Event.Move -> when (current) {
        is State.Pressed ->
          if (draggable && hypot(event.x - current.x, event.y - current.y) > touchSlop) {
            state = State.Dragging(event.x, event.y)
            listOf(Effect.CancelHold, Effect.MoveBy(event.x - current.x, event.y - current.y))
          } else {
            emptyList()
          }
        is State.Dragging -> {
          state = State.Dragging(event.x, event.y)
          listOf(Effect.MoveBy(event.x - current.lastX, event.y - current.lastY))
        }
        else -> emptyList()
      }

      is Event.Up -> when (current) {
        is State.Pressed -> {
          state = State.Starting(Mode.HANDS_FREE)
          listOf(Effect.CancelHold, Effect.Haptic(HapticKind.START), Effect.StartMic(Mode.HANDS_FREE))
        }
        is State.Dragging -> {
          state = State.Idle
          listOf(Effect.Settle)
        }
        is State.Starting ->
          if (current.mode == Mode.HOLD) {
            state = current.copy(released = true)
            emptyList()
          } else {
            emptyList()
          }
        is State.Recording -> when (current.mode) {
          Mode.HOLD -> stop()
          // The release of the tap that started hands-free arrives as Up in Pressed; this is a
          // second tap on the bubble.
          Mode.HANDS_FREE -> stop()
        }
        else -> emptyList()
      }

      Event.HoldElapsed -> when (current) {
        is State.Pressed -> {
          state = State.Starting(Mode.HOLD)
          listOf(Effect.Haptic(HapticKind.START), Effect.StartMic(Mode.HOLD))
        }
        else -> emptyList()
      }

      Event.Confirm -> when (current) {
        is State.Recording -> stop()
        is State.Starting -> {
          state = current.copy(released = true)
          emptyList()
        }
        else -> emptyList()
      }

      Event.Cancel -> when (current) {
        is State.Starting, is State.Recording -> {
          state = State.Idle
          listOf(Effect.CancelMic, Effect.Haptic(HapticKind.CANCEL))
        }
        State.Processing -> {
          state = State.Idle
          listOf(Effect.CancelProcessing, Effect.Haptic(HapticKind.CANCEL))
        }
        is State.Pressed -> {
          state = State.Idle
          listOf(Effect.CancelHold)
        }
        is State.Showing -> {
          state = State.Idle
          emptyList()
        }
        else -> emptyList()
      }

      is Event.MicStarted -> when (current) {
        is State.Starting ->
          if (current.released) {
            // A hold released (or ✓ tapped) before the microphone was ready: nothing was
            // recorded worth keeping.
            state = State.Idle
            listOf(Effect.CancelMic)
          } else {
            state = State.Recording(current.mode, event.at)
            emptyList()
          }
        // Started after a cancel: close it again.
        else -> listOf(Effect.CancelMic)
      }

      is Event.MicFailed -> when (current) {
        is State.Starting, is State.Recording -> show(Outcome.Failed(event.message))
        else -> emptyList()
      }

      is Event.Interrupted -> when (current) {
        is State.Recording -> stop()
        is State.Starting -> show(Outcome.Failed(event.reason))
        else -> emptyList()
      }

      is Event.Processed -> when (current) {
        State.Processing -> show(event.outcome)
        else -> emptyList()
      }

      Event.OutcomeShown -> when (current) {
        is State.Showing -> {
          state = State.Idle
          emptyList()
        }
        else -> emptyList()
      }

      Event.StartHandsFree -> when (current) {
        State.Idle, is State.Showing -> {
          state = State.Starting(Mode.HANDS_FREE)
          listOf(Effect.Haptic(HapticKind.START), Effect.StartMic(Mode.HANDS_FREE))
        }
        else -> emptyList()
      }

      Event.StartTask -> when (current) {
        State.Idle, is State.Showing -> {
          state = State.Processing
          listOf(Effect.Haptic(HapticKind.START))
        }
        else -> emptyList()
      }
    }
  }

  private fun stop(): List<Effect> {
    state = State.Processing
    return listOf(Effect.StopMic, Effect.Haptic(HapticKind.STOP))
  }

  private fun show(outcome: Outcome): List<Effect> {
    state = State.Showing(outcome)
    val haptic = when (outcome) {
      is Outcome.Inserted, is Outcome.Copied -> HapticKind.SUCCESS
      is Outcome.Notice -> HapticKind.STOP
      is Outcome.Failed -> HapticKind.ERROR
    }
    return listOf(Effect.ShowOutcome(outcome), Effect.Haptic(haptic))
  }
}
