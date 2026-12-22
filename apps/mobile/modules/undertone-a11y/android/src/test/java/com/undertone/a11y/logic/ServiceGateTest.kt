package com.undertone.a11y.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The recording service must never be stopped between startForegroundService and startForeground. */
class ServiceGateTest {
  @Test
  fun aNormalRecordingStopsTheServiceWhenDone() {
    val gate = ServiceGate()
    gate.want(1)
    gate.requested()
    assertTrue(gate.onStart(1))
    assertTrue(gate.release(1))
    assertEquals(0, gate.wanted)
  }

  @Test
  fun cancellingWhileTheServiceStartsLetsItStopItselfInstead() {
    val gate = ServiceGate()
    gate.want(1)
    gate.requested()
    // ✕ (or the start timeout) before the service has handled its start: no stop now.
    assertFalse(gate.release(1))
    // The service goes into the foreground as it must, then learns nobody wants it.
    assertFalse(gate.onStart(1))
    assertEquals(0, gate.pendingStarts)
    assertTrue(gate.release(0))
  }

  @Test
  fun aLateStartFromAnEarlierAttemptDoesNotTakeOverANewerOne() {
    val gate = ServiceGate()
    gate.want(1)
    gate.requested()
    assertFalse(gate.release(1))
    // The next attempt (the trampoline) wants the service before the first start arrived.
    gate.want(3)
    gate.requested()
    assertFalse(gate.onStart(1))
    assertTrue(gate.onStart(3))
    // A stale release for attempt 1 does not stop attempt 3's service.
    assertFalse(gate.release(1))
    assertEquals(3, gate.wanted)
    assertTrue(gate.release(3))
  }

  @Test
  fun aStartThatThrewIsNotWaitedFor() {
    val gate = ServiceGate()
    gate.want(2)
    gate.requested()
    gate.requestFailed()
    assertTrue(gate.release(2))
    // Never below zero.
    gate.requestFailed()
    assertEquals(0, gate.pendingStarts)
  }

  @Test
  fun theTrampolineSkipsTheStartOnceTheAttemptWasGivenUp() {
    val gate = ServiceGate()
    gate.want(4)
    // Cancelled before the trampoline activity came up: it checks `wanted` and does nothing.
    assertTrue(gate.release(4))
    assertEquals(0, gate.wanted)
  }
}
