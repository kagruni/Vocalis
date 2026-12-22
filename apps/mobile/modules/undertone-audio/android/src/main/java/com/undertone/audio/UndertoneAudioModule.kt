package com.undertone.audio

import android.Manifest
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File

class StartOptions : Record {
  @Field
  val sampleRate: Int = 16_000
}

class AlreadyRecordingException : CodedException("A recording is already in progress")
class NotRecordingException : CodedException("Nothing is being recorded")
class NoPermissionException : CodedException("Microphone access has not been granted")
class AudioStartException(detail: String) : CodedException("The microphone could not be started: $detail")

/** Records the microphone with `AudioRecord` at 16 kHz mono 16-bit and appends it to a file. */
class UndertoneAudioModule : Module() {
  private var recorder: PcmRecorder? = null

  private val context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  override fun definition() = ModuleDefinition {
    Name("UndertoneAudio")

    Events("onLevel", "onInterrupted")

    AsyncFunction("getPermissionsAsync") { promise: Promise ->
      Permissions.getPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.RECORD_AUDIO)
    }

    AsyncFunction("requestPermissionsAsync") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.RECORD_AUDIO)
    }

    AsyncFunction("startAsync") { options: StartOptions ->
      synchronized(this@UndertoneAudioModule) {
        if (recorder != null) throw AlreadyRecordingException()
        if (appContext.permissions?.hasGrantedPermissions(Manifest.permission.RECORD_AUDIO) != true) {
          throw NoPermissionException()
        }
        val file = File(context.cacheDir, "undertone-${System.currentTimeMillis()}.pcm")
        val next = PcmRecorder(
          context = context,
          file = file,
          sampleRate = options.sampleRate,
          onLevel = { level, durationMs ->
            sendEvent("onLevel", mapOf("level" to level, "durationMs" to durationMs))
          },
          onInterrupted = { reason ->
            sendEvent("onInterrupted", mapOf("reason" to reason))
          },
        )
        try {
          next.start()
        } catch (error: Exception) {
          file.delete()
          throw AudioStartException(error.message ?: error.javaClass.simpleName)
        }
        recorder = next
      }
    }

    AsyncFunction("stopAsync") {
      val current = synchronized(this@UndertoneAudioModule) {
        recorder.also { recorder = null }
      } ?: throw NotRecordingException()
      val result = current.stop()
      mapOf(
        "uri" to "file://${result.file.absolutePath}",
        "sampleRate" to result.sampleRate,
        "durationMs" to result.durationMs,
        "interruption" to result.interruption,
      )
    }

    AsyncFunction("cancelAsync") {
      val current = synchronized(this@UndertoneAudioModule) {
        recorder.also { recorder = null }
      }
      current?.stop()?.file?.delete()
      null
    }

    Function("isRecording") {
      recorder != null
    }

    OnDestroy {
      recorder?.stop()?.file?.delete()
      recorder = null
    }
  }
}
