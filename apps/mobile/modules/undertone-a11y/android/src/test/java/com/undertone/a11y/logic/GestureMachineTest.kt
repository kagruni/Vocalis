package com.undertone.a11y.logic

import com.undertone.a11y.logic.GestureMachine.Effect
import com.undertone.a11y.logic.GestureMachine.Event
import com.undertone.a11y.logic.GestureMachine.Mode
import com.undertone.a11y.logic.GestureMachine.Outcome
import com.undertone.a11y.logic.GestureMachine.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GestureMachineTest {
  private val machine = GestureMachine(touchSlop = 10f)

  private fun effects(vararg events: Event): List<Effect> = events.flatMap { machine.handle(it) }

  @Test
  fun holdToTalk() {
    assertEquals(listOf(Effect.ScheduleHold), machine.handle(Event.Down(0, 100f, 100f)))
    assertTrue(machine.handle(Event.HoldElapsed).contains(Effect.StartMic(Mode.HOLD)))
    machine.handle(Event.MicStarted(260))
    assertEquals(State.Recording(Mode.HOLD, 260), machine.state)
    assertTrue(machine.busy)
    assertTrue(machine.handle(Event.Up(3_000)).contains(Effect.StopMic))
    assertEquals(State.Processing, machine.state)
    val shown = machine.handle(Event.Processed(Outcome.Inserted("Hello.")))
    assertTrue(shown.contains(Effect.ShowOutcome(Outcome.Inserted("Hello."))))
    machine.handle(Event.OutcomeShown)
    assertEquals(State.Idle, machine.state)
    assertFalse(machine.busy)
  }

  @Test
  fun tapToStartTapToFinish() {
    machine.handle(Event.Down(0, 0f, 0f))
    val started = machine.handle(Event.Up(100))
    assertTrue(started.contains(Effect.CancelHold))
    assertTrue(started.contains(Effect.StartMic(Mode.HANDS_FREE)))
    machine.handle(Event.MicStarted(150))
    assertEquals(State.Recording(Mode.HANDS_FREE, 150), machine.state)
    // Second tap on the bubble finishes.
    assertEquals(emptyList<Effect>(), machine.handle(Event.Down(5_000, 0f, 0f)))
    assertTrue(machine.handle(Event.Up(5_100)).contains(Effect.StopMic))
  }

  @Test
  fun checkmarkFinishesHandsFree() {
    effects(Event.Down(0, 0f, 0f), Event.Up(50), Event.MicStarted(60))
    assertTrue(machine.handle(Event.Confirm).contains(Effect.StopMic))
    assertEquals(State.Processing, machine.state)
  }

  @Test
  fun cancelThrowsTheRecordingAway() {
    effects(Event.Down(0, 0f, 0f), Event.Up(50), Event.MicStarted(60))
    assertTrue(machine.handle(Event.Cancel).contains(Effect.CancelMic))
    assertEquals(State.Idle, machine.state)
  }

  @Test
  fun cancelWhileProcessingAbandonsIt() {
    effects(Event.Down(0, 0f, 0f), Event.Up(50), Event.MicStarted(60), Event.Confirm)
    assertTrue(machine.handle(Event.Cancel).contains(Effect.CancelProcessing))
    // A late result is ignored.
    assertEquals(emptyList<Effect>(), machine.handle(Event.Processed(Outcome.Inserted("late"))))
    assertEquals(State.Idle, machine.state)
  }

  @Test
  fun dragMovesWithoutOpeningTheMicrophone() {
    machine.handle(Event.Down(0, 100f, 100f))
    assertEquals(emptyList<Effect>(), machine.handle(Event.Move(105f, 103f)))
    val drag = machine.handle(Event.Move(130f, 100f))
    assertTrue(drag.contains(Effect.CancelHold))
    assertTrue(drag.contains(Effect.MoveBy(30f, 0f)))
    assertEquals(listOf(Effect.MoveBy(5f, 10f)), machine.handle(Event.Move(135f, 110f)))
    assertEquals(emptyList<Effect>(), machine.handle(Event.HoldElapsed))
    assertEquals(listOf(Effect.Settle), machine.handle(Event.Up(900)))
    assertEquals(State.Idle, machine.state)
  }

  @Test
  fun notDraggableIgnoresMovement() {
    val key = GestureMachine(touchSlop = 10f, draggable = false)
    key.handle(Event.Down(0, 0f, 0f))
    assertEquals(emptyList<Effect>(), key.handle(Event.Move(300f, 0f)))
    assertTrue(key.handle(Event.HoldElapsed).contains(Effect.StartMic(Mode.HOLD)))
  }

  @Test
  fun aHoldReleasedBeforeTheMicrophoneOpenedRecordsNothing() {
    effects(Event.Down(0, 0f, 0f), Event.HoldElapsed)
    assertEquals(emptyList<Effect>(), machine.handle(Event.Up(270)))
    assertEquals(listOf(Effect.CancelMic), machine.handle(Event.MicStarted(300)))
    assertEquals(State.Idle, machine.state)
  }

  @Test
  fun aMicrophoneThatOpensAfterCancelIsClosedAgain() {
    effects(Event.Down(0, 0f, 0f), Event.Up(10), Event.Cancel)
    assertEquals(listOf(Effect.CancelMic), machine.handle(Event.MicStarted(50)))
  }

  @Test
  fun microphoneFailureIsShown() {
    effects(Event.Down(0, 0f, 0f), Event.Up(10))
    val failed = machine.handle(Event.MicFailed("in use"))
    assertTrue(failed.contains(Effect.ShowOutcome(Outcome.Failed("in use"))))
    assertTrue(failed.contains(Effect.Haptic(GestureMachine.HapticKind.ERROR)))
    assertFalse(machine.busy)
  }

  @Test
  fun anInterruptionKeepsWhatWasSaid() {
    effects(Event.Down(0, 0f, 0f), Event.Up(10), Event.MicStarted(20))
    assertTrue(machine.handle(Event.Interrupted("call")).contains(Effect.StopMic))
    assertEquals(State.Processing, machine.state)
  }

  @Test
  fun aNewPressDuringTheOutcomeStartsOver() {
    effects(Event.Down(0, 0f, 0f), Event.Up(10), Event.MicStarted(20), Event.Confirm, Event.Processed(Outcome.Notice("Nothing was heard")))
    assertEquals(listOf(Effect.ScheduleHold), machine.handle(Event.Down(5_000, 0f, 0f)))
    assertTrue(machine.state is State.Pressed)
  }

  @Test
  fun eventsThatDoNotApplyAreIgnored() {
    assertEquals(emptyList<Effect>(), machine.handle(Event.Up(0)))
    assertEquals(emptyList<Effect>(), machine.handle(Event.Confirm))
    assertEquals(emptyList<Effect>(), machine.handle(Event.Cancel))
    assertEquals(emptyList<Effect>(), machine.handle(Event.Processed(Outcome.Inserted("x"))))
    assertEquals(State.Idle, machine.state)
  }

  @Test
  fun menuStartsHandsFreeRecordingWithoutATouch() {
    val started = machine.handle(Event.StartHandsFree)
    assertEquals(listOf(Effect.Haptic(GestureMachine.HapticKind.START), Effect.StartMic(Mode.HANDS_FREE)), started)
    machine.handle(Event.MicStarted(10))
    assertEquals(State.Recording(Mode.HANDS_FREE, 10), machine.state)
    // Busy: a second start is ignored, and a tap on the bubble finishes as usual.
    assertEquals(emptyList<Effect>(), machine.handle(Event.StartHandsFree))
    assertTrue(machine.handle(Event.Confirm).contains(Effect.StopMic))
  }

  @Test
  fun aTaskWithoutRecordingGoesStraightToProcessing() {
    assertEquals(listOf(Effect.Haptic(GestureMachine.HapticKind.START)), machine.handle(Event.StartTask))
    assertEquals(State.Processing, machine.state)
    assertTrue(machine.busy)
    assertFalse(machine.recording)
    assertEquals(emptyList<Effect>(), machine.handle(Event.StartTask))
    assertTrue(machine.handle(Event.Cancel).contains(Effect.CancelProcessing))
    assertEquals(State.Idle, machine.state)
    machine.handle(Event.StartTask)
    assertTrue(machine.handle(Event.Processed(Outcome.Notice("Nothing to change"))).contains(Effect.ShowOutcome(Outcome.Notice("Nothing to change"))))
    // From an outcome still on screen, a new task starts at once.
    assertEquals(listOf(Effect.Haptic(GestureMachine.HapticKind.START)), machine.handle(Event.StartTask))
  }
}
