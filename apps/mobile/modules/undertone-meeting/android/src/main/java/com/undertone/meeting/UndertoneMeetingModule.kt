package com.undertone.meeting

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.undertone.meeting.logic.Reminder
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class MeetingStartOptions : Record {
  @Field val meetingId: String = ""
  @Field val title: String = ""
  @Field val startedAt: Double = 0.0
}

class EventReminderRecord : Record {
  @Field val id: String = ""
  @Field val title: String = ""
  @Field val startAt: Double = 0.0
}

class MeetingAlreadyRecordingException : CodedException("A meeting is already being recorded")
class MeetingNoPermissionException : CodedException("Microphone access has not been granted")
class MeetingStartException(detail: String) : CodedException("The meeting could not start recording: $detail")

/**
 * The Notetaker's native side on Android: the recording runs in [MeetingRecordingService]; this
 * module starts and stops it, forwards its events to JavaScript, and schedules start-of-event
 * reminders ([EventReminders]).
 */
class UndertoneMeetingModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }.applicationContext

  private val events = object : MeetingRecorder.Listener {
    override fun onAudio(pcm: ByteArray, length: Int, recordedMs: Long) {
      sendEvent("onAudio", mapOf("pcm" to Base64.encodeToString(pcm, 0, length, Base64.NO_WRAP), "recordedMs" to recordedMs))
    }
    override fun onLevel(level: Double, recordedMs: Long) {
      sendEvent("onLevel", mapOf("level" to level, "recordedMs" to recordedMs))
    }
    override fun onPaused(reason: String, recordedMs: Long) {
      sendEvent("onPaused", mapOf("reason" to reason, "recordedMs" to recordedMs))
    }
    override fun onResumed(gapMs: Long, recordedMs: Long) {
      sendEvent("onResumed", mapOf("gapMs" to gapMs, "recordedMs" to recordedMs))
    }
    override fun onFailed(message: String) {
      sendEvent("onFailed", mapOf("message" to message))
    }
  }

  override fun definition() = ModuleDefinition {
    Name("UndertoneMeeting")

    Events("onAudio", "onLevel", "onPaused", "onResumed", "onStopRequested", "onFailed")

    Constant("recordingsDirectory") {
      "file://" + MeetingHub.directory(context).absolutePath
    }

    OnCreate {
      MeetingHub.listener = events
      MeetingHub.onStopRequested = { sendEvent("onStopRequested", emptyMap<String, Any>()) }
    }

    OnDestroy {
      if (MeetingHub.listener === events) MeetingHub.listener = null
      MeetingHub.onStopRequested = null
    }

    AsyncFunction("startAsync") { options: MeetingStartOptions, promise: Promise ->
      if (MeetingHub.recorder != null || MeetingHub.onStarted != null) {
        promise.reject(MeetingAlreadyRecordingException())
        return@AsyncFunction
      }
      if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        promise.reject(MeetingNoPermissionException())
        return@AsyncFunction
      }
      main.post {
        val timeout = Runnable {
          if (MeetingHub.onStarted != null) {
            MeetingHub.onStarted = null
            MeetingRecordingService.stop(context)
            promise.reject(MeetingStartException("the recording service did not start"))
          }
        }
        MeetingHub.onStarted = { error ->
          main.removeCallbacks(timeout)
          if (error == null) promise.resolve(null) else promise.reject(MeetingStartException(error))
        }
        main.postDelayed(timeout, 10_000)
        try {
          MeetingRecordingService.start(context, options.meetingId, options.title, options.startedAt.toLong())
        } catch (error: Exception) {
          main.removeCallbacks(timeout)
          MeetingHub.onStarted = null
          promise.reject(MeetingStartException(error.message ?: error.javaClass.simpleName))
        }
      }
    }

    AsyncFunction("stopAsync") { promise: Promise ->
      main.post {
        val recorder = MeetingHub.recorder
        val recordedMs = recorder?.stop() ?: 0L
        MeetingHub.recorder = null
        MeetingFlag.set(context, false)
        MeetingRecordingService.stop(context)
        promise.resolve(mapOf("recordedMs" to recordedMs))
      }
    }

    Function("setTitle") { title: String ->
      MeetingHub.recorder?.setTitle(title)
      MeetingRecordingService.update(context, title)
    }

    Function("status") {
      val recorder = MeetingHub.recorder
      mapOf(
        "recording" to (recorder != null),
        "meetingId" to recorder?.meetingId,
        "paused" to (recorder?.isPaused ?: false),
        "recordedMs" to (recorder?.recordedMs ?: 0L),
      )
    }

    AsyncFunction("getNotificationPermissionAsync") {
      notificationPermission()
    }

    AsyncFunction("requestNotificationPermissionAsync") { promise: Promise ->
      if (notificationPermission() == "granted") {
        promise.resolve("granted")
        return@AsyncFunction
      }
      Permissions.askForPermissionsWithPermissionsManager(
        appContext.permissions,
        object : Promise {
          override fun resolve(value: Any?) = promise.resolve(notificationPermission())
          override fun reject(code: String?, message: String?, cause: Throwable?) = promise.resolve(notificationPermission())
        },
        Manifest.permission.POST_NOTIFICATIONS,
      )
    }

    AsyncFunction("scheduleEventRemindersAsync") { reminders: List<EventReminderRecord> ->
      EventReminders.schedule(context, reminders.map { Reminder(it.id, it.title, it.startAt.toLong()) })
    }
  }

  private fun notificationPermission(): String =
    if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) "granted" else "undetermined"
}
