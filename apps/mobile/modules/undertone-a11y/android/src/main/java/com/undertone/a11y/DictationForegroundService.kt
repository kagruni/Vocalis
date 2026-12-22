package com.undertone.a11y

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log

/**
 * Microphone path 1 (and 3): a foreground service of type `microphone`, so recording continues
 * with another app in front and an ongoing notification offers Stop and Cancel. It only holds the
 * foreground state; the recorder itself is opened by [CaptureController] once this reports in.
 */
class DictationForegroundService : Service() {
  private var inForeground = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        main.post { CaptureHub.onNotificationAction?.invoke(true) }
        if (!inForeground) stopSelf(startId)
        return START_NOT_STICKY
      }
      ACTION_CANCEL -> {
        main.post { CaptureHub.onNotificationAction?.invoke(false) }
        if (!inForeground) stopSelf(startId)
        return START_NOT_STICKY
      }
    }
    val token = intent?.getIntExtra(EXTRA_TOKEN, 0) ?: 0
    // This start came from startForegroundService, so startForeground comes first, even when the
    // capture that asked for it has been cancelled since: stopping before it crashes the app.
    val error = try {
      startForeground(RecordingNotification.ID, RecordingNotification.build(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      inForeground = true
      null
    } catch (error: Exception) {
      // Android 14+: SecurityException when the app may not use the microphone from where it is.
      Log.w(TAG, "startForeground(microphone) refused", error)
      error.message ?: error.javaClass.simpleName
    }
    val wanted = CaptureHub.gate.onStart(token)
    if (error != null || !wanted) {
      if (inForeground) stopForeground(STOP_FOREGROUND_REMOVE)
      inForeground = false
      stopSelf(startId)
    }
    if (wanted) main.post { CaptureHub.onServiceReady?.invoke(token, error) }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    inForeground = false
    super.onDestroy()
  }

  companion object {
    private const val TAG = "UndertoneFgs"
    const val ACTION_START = "com.undertone.a11y.START"
    const val ACTION_STOP = "com.undertone.a11y.STOP"
    const val ACTION_CANCEL = "com.undertone.a11y.CANCEL"
    const val EXTRA_TOKEN = "com.undertone.a11y.TOKEN"
    private val main = Handler(Looper.getMainLooper())

    /** Starts the service for capture attempt [token]. Throws what `startForegroundService` throws. */
    fun start(context: Context, token: Int) {
      CaptureHub.gate.requested()
      try {
        context.startForegroundService(
          Intent(context, DictationForegroundService::class.java).setAction(ACTION_START).putExtra(EXTRA_TOKEN, token),
        )
      } catch (error: Exception) {
        CaptureHub.gate.requestFailed()
        throw error
      }
    }

    /**
     * Capture attempt [token] is done with the service. Stops it now when that is safe; while a
     * start is still on its way the service stops itself once it has gone into the foreground.
     */
    fun release(context: Context, token: Int) {
      if (CaptureHub.gate.release(token)) {
        context.stopService(Intent(context, DictationForegroundService::class.java))
      }
    }
  }
}

/** The ongoing "Undertone is listening" notification with Stop and Cancel. */
object RecordingNotification {
  const val ID = 4101
  private const val CHANNEL = "undertone.dictation"

  fun build(context: Context): Notification {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.undertone_dictation_channel), NotificationManager.IMPORTANCE_LOW).apply {
          description = context.getString(R.string.undertone_dictation_channel_description)
          setShowBadge(false)
        },
      )
    }
    fun action(action: String, request: Int): PendingIntent =
      PendingIntent.getService(
        context,
        request,
        Intent(context, DictationForegroundService::class.java).setAction(action),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    return Notification.Builder(context, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(context.getString(R.string.undertone_recording))
      .setContentText(context.getString(R.string.undertone_recording_detail))
      .setOngoing(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .addAction(Notification.Action.Builder(null, context.getString(R.string.undertone_stop), action(DictationForegroundService.ACTION_STOP, 1)).build())
      .addAction(Notification.Action.Builder(null, context.getString(R.string.undertone_cancel), action(DictationForegroundService.ACTION_CANCEL, 2)).build())
      .build()
  }

  /** The same notification without a foreground service (microphone path 2). Needs notification permission. */
  fun show(context: Context) {
    try {
      context.getSystemService(NotificationManager::class.java).notify(ID, build(context))
    } catch (_: SecurityException) {
      // Notifications not allowed: the bubble itself still shows that it is recording.
    }
  }

  fun cancel(context: Context) {
    context.getSystemService(NotificationManager::class.java).cancel(ID)
  }
}

/**
 * Microphone path 3: comes to the front for an instant so the foreground service starts from the
 * foreground, then finishes. Invisible, out of Recents, and gone before the user can notice
 * more than a flicker; the app underneath keeps its text field.
 */
class CaptureTrampolineActivity : Activity() {
  private var started = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    overridePendingTransition(0, 0)
  }

  override fun onResume() {
    super.onResume()
    if (!started) {
      started = true
      val token = intent?.getIntExtra(DictationForegroundService.EXTRA_TOKEN, 0) ?: 0
      // Skipped when the capture was cancelled or timed out before this activity came up.
      if (token != 0 && CaptureHub.gate.wanted == token) {
        try {
          DictationForegroundService.start(this, token)
        } catch (error: Exception) {
          CaptureHub.onServiceReady?.invoke(token, error.message ?: error.javaClass.simpleName)
        }
      }
    }
    finish()
    overridePendingTransition(0, 0)
  }
}

object Clipboard {
  fun copy(context: Context, text: String) {
    val manager = context.getSystemService(ClipboardManager::class.java) ?: return
    manager.setPrimaryClip(ClipData.newPlainText("Undertone", text))
  }
}

object Haptics {
  fun play(context: Context, enabled: Boolean, effect: Int) {
    if (!enabled) return
    try {
      val vibrator = context.getSystemService(VibratorManager::class.java)?.defaultVibrator ?: context.getSystemService(Vibrator::class.java)
      vibrator?.vibrate(VibrationEffect.createPredefined(effect))
    } catch (_: Exception) {
      // Haptics are a nicety.
    }
  }
}
