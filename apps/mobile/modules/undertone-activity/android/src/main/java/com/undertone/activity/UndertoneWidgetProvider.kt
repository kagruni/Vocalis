package com.undertone.activity

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.view.View
import android.widget.RemoteViews
import com.undertone.activity.logic.Links

/**
 * The home-screen widget: the last transcript (tap for History) and buttons to
 * dictate and to start meeting notes. The transcript comes from the app (setLastTranscript),
 * only while history is on; with "never store data locally" the widget shows none.
 */
class UndertoneWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.updateAppWidget(id, views(context))
  }

  companion object {
    private const val PREFS = "undertone.surfaces"
    private const val KEY_LAST = "lastTranscript"
    private const val KEY_LAST_AT = "lastTranscriptAt"

    fun setLastTranscript(context: Context, text: String?, createdAt: Long) {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val editor = prefs.edit()
      if (text.isNullOrBlank()) editor.remove(KEY_LAST).remove(KEY_LAST_AT) else editor.putString(KEY_LAST, text.take(600)).putLong(KEY_LAST_AT, createdAt)
      editor.apply()
      refresh(context)
    }

    fun refresh(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, UndertoneWidgetProvider::class.java))
      if (ids.isNotEmpty()) for (id in ids) manager.updateAppWidget(id, views(context))
    }

    private fun views(context: Context): RemoteViews {
      val last = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LAST, null)
      return RemoteViews(context.packageName, R.layout.undertone_widget).apply {
        setTextViewText(R.id.undertone_widget_last, last ?: context.getString(R.string.undertone_widget_empty))
        setViewVisibility(R.id.undertone_widget_label, if (last == null) View.GONE else View.VISIBLE)
        setOnClickPendingIntent(R.id.undertone_widget_last, Launch.pendingIntent(context, Links.HISTORY, 51))
        setOnClickPendingIntent(R.id.undertone_widget_dictate, Launch.pendingIntent(context, Links.DICTATE, 52))
        setOnClickPendingIntent(R.id.undertone_widget_meeting, Launch.pendingIntent(context, Links.MEETING, 53))
      }
    }
  }
}
