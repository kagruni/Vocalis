package com.undertone.meeting.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PauseAndReminderTest {
  @Test
  fun callsAndSilencingPause() {
    assertEquals("Phone call", PausePolicy.reason(PausePolicy.MODE_IN_CALL, false))
    assertEquals("Call in another app", PausePolicy.reason(PausePolicy.MODE_IN_COMMUNICATION, false))
    assertEquals("Another app is using the microphone", PausePolicy.reason(PausePolicy.MODE_NORMAL, true))
    // A ringing phone alone does not take the microphone.
    assertNull(PausePolicy.reason(PausePolicy.MODE_RINGTONE, false))
    assertNull(PausePolicy.reason(PausePolicy.MODE_NORMAL, false))
  }

  @Test
  fun theTrackerReportsOnlyChanges() {
    val tracker = PauseTracker()
    assertNull(tracker.update(PausePolicy.MODE_NORMAL, false))
    assertEquals(PauseTracker.Change.Paused("Phone call"), tracker.update(PausePolicy.MODE_IN_CALL, false))
    // Still paused, now also silenced: no new event.
    assertNull(tracker.update(PausePolicy.MODE_IN_CALL, true))
    assertNull(tracker.update(PausePolicy.MODE_NORMAL, true))
    assertEquals(PauseTracker.Change.Resumed, tracker.update(PausePolicy.MODE_NORMAL, false))
    assertNull(tracker.reason)
  }

  @Test
  fun remindersAreFutureSoonestFirstOncePerEventAndCapped() {
    val now = 1_000L
    val events = (1..40).map { Reminder("e$it", "Event $it", now + it * 1000L) } +
      listOf(Reminder("past", "Past", now - 1), Reminder("e3", "Duplicate", now + 99_000), Reminder(" ", "Blank", now + 5))
    val plan = ReminderPlan.plan(events.shuffled(java.util.Random(4)), now)
    assertEquals(ReminderPlan.LIMIT, plan.size)
    assertEquals("e1", plan.first().id)
    assertEquals(plan.sortedBy { it.startAt }, plan)
    assertEquals(plan.size, plan.map { it.id }.toSet().size)
    assertTrue(plan.none { it.startAt <= now })
  }

  @Test
  fun reminderWindowsAreCentredOnTheStartAndNeverInThePast() {
    val now = 1_000_000L
    // Android 12+ will not give an inexact alarm less than 10 minutes.
    assertEquals(10 * 60_000L, ReminderPlan.WINDOW_MS)
    val later = Reminder("a", "Later", now + 60 * 60_000L)
    assertEquals(later.startAt - 5 * 60_000L, ReminderPlan.windowStart(later, now))
    assertEquals(later.startAt, ReminderPlan.windowStart(later, now) + ReminderPlan.WINDOW_MS / 2)
    val soon = Reminder("b", "Soon", now + 2 * 60_000L)
    assertEquals(now, ReminderPlan.windowStart(soon, now))
  }

  @Test
  fun reminderLinksOpenTheNewMeetingScreen() {
    assertEquals("undertone://meeting/new?event=abc%2F1%20x", ReminderPlan.link("abc/1 x"))
    assertTrue(ReminderPlan.requestCode("anything") >= 0)
  }
}
