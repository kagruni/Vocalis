package com.undertone.meeting

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.undertone.meeting.logic.Reminder
import com.undertone.meeting.logic.ReminderPlan

/**
 * Start-of-event reminders ("Take notes?") for in-person meetings on the phone's calendar. Inexact
 * alarms, which need no exact-alarm permission: Android 12+ gives each a window of at least 10
 * minutes, so the window opens 5 minutes before the start and the reminder comes within about 5
 * minutes either side of it ([ReminderPlan.windowStart]). The app replaces the whole set every
 * time it opens, so a reboot or a calendar change is caught up on next launch.
 */
object EventReminders {
  private const val PREFERENCES = "undertone.meeting.reminders"
  private const val KEY_IDS = "ids"
  const val CHANNEL = "undertone.meeting.reminders"
  const val EXTRA_ID = "eventId"
  const val EXTRA_TITLE = "title"

  fun schedule(context: Context, reminders: List<Reminder>, now: Long = System.currentTimeMillis()): Int {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    for (id in preferences.getStringSet(KEY_IDS, emptySet()).orEmpty()) {
      alarms.cancel(pendingIntent(context, id, null))
    }
    val planned = ReminderPlan.plan(reminders, now)
    for (reminder in planned) {
      alarms.setWindow(AlarmManager.RTC_WAKEUP, ReminderPlan.windowStart(reminder, now), ReminderPlan.WINDOW_MS, pendingIntent(context, reminder.id, reminder.title))
    }
    preferences.edit().putStringSet(KEY_IDS, planned.map { it.id }.toSet()).apply()
    return planned.size
  }

  private fun pendingIntent(context: Context, id: String, title: String?): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      ReminderPlan.requestCode(id),
      Intent(context, EventReminderReceiver::class.java)
        .setData(Uri.parse(ReminderPlan.link(id)))
        .putExtra(EXTRA_ID, id)
        .apply { if (title != null) putExtra(EXTRA_TITLE, title) },
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

  fun show(context: Context, id: String, title: String) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.undertone_reminder_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
          description = context.getString(R.string.undertone_reminder_channel_description)
        },
      )
    }
    val open = PendingIntent.getActivity(
      context,
      ReminderPlan.requestCode(id),
      Intent(Intent.ACTION_VIEW, Uri.parse(ReminderPlan.link(id))).setPackage(context.packageName),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(context.getString(R.string.undertone_reminder_title))
      .setContentText(context.getString(R.string.undertone_reminder_text, title))
      .setContentIntent(open)
      .setAutoCancel(true)
      .setCategory(Notification.CATEGORY_REMINDER)
      .build()
    try {
      manager.notify(ReminderPlan.requestCode(id), notification)
    } catch (_: SecurityException) {
      // Notifications are off; nothing to remind with.
    }
  }
}

/** Fires at an event's start and posts its reminder. */
class EventReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra(EventReminders.EXTRA_ID) ?: return
    // No reminder while a meeting is already being recorded.
    if (MeetingHub.recorder != null) return
    EventReminders.show(context, id, intent.getStringExtra(EventReminders.EXTRA_TITLE) ?: "")
  }
}
