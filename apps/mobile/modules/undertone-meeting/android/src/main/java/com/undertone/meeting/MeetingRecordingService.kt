package com.undertone.meeting

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.io.File

/**
 * Where the module and the service meet: the recording in progress, who to tell about it, and
 * the start the module is waiting on. Everything here is touched on the main thread, except the
 * recorder's own callbacks, which only read [listener].
 */
object MeetingHub {
  @Volatile var recorder: MeetingRecorder? = null
  @Volatile var listener: MeetingRecorder.Listener? = null
  /** The module's pending start: called once with null (recording) or an error message. */
  var onStarted: ((String?) -> Unit)? = null
  /** Stop tapped in the notification; the module tells JavaScript. */
  var onStopRequested: (() -> Unit)? = null
  var paused: Boolean = false
  var pausedReason: String? = null

  fun directory(context: Context): File = File(context.filesDir, "meetings").apply { mkdirs() }

  fun folder(context: Context, meetingId: String): File = File(directory(context), meetingId.replace(Regex("[^A-Za-z0-9_-]"), ""))
}

/**
 * The meeting's foreground service, type `microphone`: holds the recorder so the meeting goes on
 * with the screen off and other apps in front, and shows the ongoing notification with the
 * timer and Stop. Started only from the app in the foreground (Android 14+ requires that for the
 * microphone). It also keeps a headless JS task open, because React Native stops JavaScript
 * timers in the background otherwise, and the live transcription depends on them.
 */
class MeetingRecordingService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var keepAliveTask: Int? = null
  private var title = ""
  private var startedAt = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        // From the notification: end capture now, then let JavaScript write the meeting up.
        stopRecording()
        MeetingHub.onStopRequested?.invoke()
        return START_NOT_STICKY
      }
      ACTION_UPDATE -> {
        intent.getStringExtra(EXTRA_TITLE)?.let { title = it }
        refreshNotification()
        return START_NOT_STICKY
      }
    }
    val meetingId = intent?.getStringExtra(EXTRA_MEETING_ID)
    title = intent?.getStringExtra(EXTRA_TITLE) ?: ""
    startedAt = intent?.getLongExtra(EXTRA_STARTED_AT, System.currentTimeMillis()) ?: System.currentTimeMillis()
    // Started with startForegroundService: go into the foreground first, whatever happens next.
    try {
      startForeground(NOTIFICATION_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
    } catch (error: Exception) {
      Log.w(TAG, "startForeground(microphone) refused", error)
      finishStart("Android did not allow recording from here (${error.message ?: error.javaClass.simpleName})")
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (meetingId == null || MeetingHub.recorder != null) {
      finishStart(if (meetingId == null) "No meeting was given" else "A meeting is already being recorded")
      if (MeetingHub.recorder == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    val recorder = MeetingRecorder(applicationContext, meetingId, title, startedAt, MeetingHub.folder(this, meetingId), forwarding)
    try {
      recorder.start()
    } catch (error: Exception) {
      recorder.stop()
      finishStart(error.message ?: error.javaClass.simpleName)
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    MeetingHub.recorder = recorder
    MeetingHub.paused = false
    MeetingHub.pausedReason = null
    MeetingFlag.set(this, true)
    startKeepAlive()
    finishStart(null)
    return START_NOT_STICKY
  }

  /** Passes the recorder's events on, keeping the notification in step with pauses. */
  private val forwarding = object : MeetingRecorder.Listener {
    override fun onAudio(pcm: ByteArray, length: Int, recordedMs: Long) {
      MeetingHub.listener?.onAudio(pcm, length, recordedMs)
    }
    override fun onLevel(level: Double, recordedMs: Long) {
      MeetingHub.listener?.onLevel(level, recordedMs)
    }
    override fun onPaused(reason: String, recordedMs: Long) {
      main.post {
        MeetingHub.paused = true
        MeetingHub.pausedReason = reason
        refreshNotification()
      }
      MeetingHub.listener?.onPaused(reason, recordedMs)
    }
    override fun onResumed(gapMs: Long, recordedMs: Long) {
      main.post {
        MeetingHub.paused = false
        MeetingHub.pausedReason = null
        refreshNotification()
      }
      MeetingHub.listener?.onResumed(gapMs, recordedMs)
    }
    override fun onFailed(message: String) {
      MeetingHub.listener?.onFailed(message)
    }
  }

  override fun onDestroy() {
    stopRecording()
    super.onDestroy()
  }

  private fun finishStart(error: String?) {
    val callback = MeetingHub.onStarted ?: return
    MeetingHub.onStarted = null
    callback(error)
  }

  private fun stopRecording() {
    MeetingHub.recorder?.stop()
    MeetingHub.recorder = null
    MeetingHub.paused = false
    MeetingFlag.set(this, false)
    stopKeepAlive()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun refreshNotification() {
    if (MeetingHub.recorder == null) return
    try {
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification())
    } catch (_: SecurityException) {
      // Notifications are off: the foreground service's own entry still shows in the drawer.
    }
  }

  private fun buildNotification(): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, getString(R.string.undertone_meeting_channel), NotificationManager.IMPORTANCE_LOW).apply {
          description = getString(R.string.undertone_meeting_channel_description)
          setShowBadge(false)
        },
      )
    }
    val open = PendingIntent.getActivity(
      this,
      1,
      Intent(Intent.ACTION_VIEW, Uri.parse("undertone://meeting/${MeetingHub.recorder?.meetingId ?: ""}")).setPackage(packageName),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val stop = PendingIntent.getService(
      this,
      2,
      Intent(this, MeetingRecordingService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val paused = MeetingHub.paused
    val text = if (paused) getString(R.string.undertone_meeting_paused, MeetingHub.pausedReason ?: "") else getString(R.string.undertone_meeting_recording)
    return Notification.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(title.ifBlank { getString(R.string.undertone_meeting_title) })
      .setContentText(text)
      .setContentIntent(open)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .setWhen(startedAt)
      .setShowWhen(true)
      .setUsesChronometer(!paused)
      .addAction(Notification.Action.Builder(null, getString(R.string.undertone_meeting_stop), stop).build())
      .build()
  }

  // Keep-alive: a headless JS task that never finishes by itself.

  private fun startKeepAlive() {
    val host = (application as? ReactApplication)?.reactHost ?: return
    val context = host.currentReactContext ?: return
    main.post {
      try {
        keepAliveTask = HeadlessJsTaskContext.getInstance(context)
          .startTask(HeadlessJsTaskConfig(KEEP_ALIVE_TASK, Arguments.createMap(), 0, true))
      } catch (error: Exception) {
        Log.w(TAG, "Could not start the keep-alive task", error)
      }
    }
  }

  private fun stopKeepAlive() {
    val task = keepAliveTask ?: return
    keepAliveTask = null
    val context = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
    main.post {
      val tasks = HeadlessJsTaskContext.getInstance(context)
      if (tasks.isTaskRunning(task)) tasks.finishTask(task)
    }
  }

  companion object {
    private const val TAG = "UndertoneMeeting"
    const val NOTIFICATION_ID = 4201
    private const val CHANNEL = "undertone.meeting"
    /** Registered in index.ts; its promise never settles, the service finishes it. */
    const val KEEP_ALIVE_TASK = "UndertoneMeetingKeepAlive"
    const val ACTION_START = "com.undertone.meeting.START"
    const val ACTION_STOP = "com.undertone.meeting.STOP"
    const val ACTION_UPDATE = "com.undertone.meeting.UPDATE"
    const val EXTRA_MEETING_ID = "meetingId"
    const val EXTRA_TITLE = "title"
    const val EXTRA_STARTED_AT = "startedAt"

    fun start(context: Context, meetingId: String, title: String, startedAt: Long) {
      context.startForegroundService(
        Intent(context, MeetingRecordingService::class.java)
          .setAction(ACTION_START)
          .putExtra(EXTRA_MEETING_ID, meetingId)
          .putExtra(EXTRA_TITLE, title)
          .putExtra(EXTRA_STARTED_AT, startedAt),
      )
    }

    fun update(context: Context, title: String) {
      if (MeetingHub.recorder == null) return
      context.startService(Intent(context, MeetingRecordingService::class.java).setAction(ACTION_UPDATE).putExtra(EXTRA_TITLE, title))
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, MeetingRecordingService::class.java))
    }
  }
}

/**
 * Tells the bubble and the Undertone Keyboard that a meeting is recording, so they say dictation
 * waits: the recording process's id under `meeting.recording.pid` in the
 * bubble's preferences, 0 when none. They run in the same process, so an id left behind by a
 * process that died never matches theirs.
 */
object MeetingFlag {
  private const val PREFERENCES = "undertone.android"
  const val KEY = "meeting.recording.pid"

  fun set(context: Context, recording: Boolean) {
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putInt(KEY, if (recording) android.os.Process.myPid() else 0).apply()
  }
}
