package com.undertone.meeting.logic

/** A calendar event to remind the user about at its start ("Take notes?"). */
data class Reminder(val id: String, val title: String, val startAt: Long)

object ReminderPlan {
  /** Alarms kept at once; the app reschedules every time it opens. */
  const val LIMIT = 32
  /**
   * An inexact alarm's window. Android 12+ stretches any shorter window to 10 minutes for an app
   * without the exact-alarm permission, so asking for less would only let it fire up to 10
   * minutes late; instead the window is centred on the start ([EARLY_MS] before it).
   */
  const val WINDOW_MS = 10 * 60_000L
  /** How long before the event's start the window opens. */
  const val EARLY_MS = 5 * 60_000L

  /** When the reminder's window opens: shortly before the start, but never in the past. */
  fun windowStart(reminder: Reminder, now: Long): Long = maxOf(now, reminder.startAt - EARLY_MS)

  /** The reminders to schedule: in the future, soonest first, each event once, at most [LIMIT]. */
  fun plan(reminders: List<Reminder>, now: Long): List<Reminder> =
    reminders
      .filter { it.startAt > now && it.id.isNotBlank() }
      .sortedBy { it.startAt }
      .distinctBy { it.id }
      .take(LIMIT)

  /** A stable request code per event, for its PendingIntent. */
  fun requestCode(id: String): Int = id.hashCode() and 0x7fffffff

  fun link(eventId: String): String = "undertone://meeting/new?event=" + java.net.URLEncoder.encode(eventId, "UTF-8").replace("+", "%20")
}
