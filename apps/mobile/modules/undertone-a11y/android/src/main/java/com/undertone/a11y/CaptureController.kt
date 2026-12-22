package com.undertone.a11y

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.undertone.a11y.logic.MicPath
import com.undertone.a11y.logic.MicPathPolicy
import com.undertone.a11y.logic.ServiceGate
import com.undertone.audio.PcmRecorder
import java.io.File

/**
 * Opens the microphone while another app is in front, trying the paths in the order
 * [MicPathPolicy] gives, and remembering the first that produces real audio. One recording at a
 * time across the bubble and the keyboard. Main thread only, except for the recorder callbacks.
 */
class CaptureController(
  private val context: Context,
  private val config: BubbleConfig,
  private val forKeyboard: Boolean,
) {
  interface Listener {
    fun onStarted(path: MicPath)
    fun onLevel(level: Double, durationMs: Long)
    fun onFailed(message: String)
    fun onInterrupted(reason: String)
  }

  data class Capture(val file: File, val sampleRate: Int, val durationMs: Long, val interruption: String?)

  private val main = Handler(Looper.getMainLooper())
  private var recorder: PcmRecorder? = null
  private var path: MicPath? = null
  private var listener: Listener? = null
  private var attempt = 0
  private var remaining: List<MicPath> = emptyList()
  private var lastError: String? = null
  private var verify: Runnable? = null
  private var serviceTimeout: Runnable? = null
  private var reportedStart = false
  /** The attempt the foreground service was started for, or 0 when this capture has none. */
  private var serviceAttempt = 0

  val active: Boolean
    get() = listener != null

  fun start(listener: Listener) {
    if (active) {
      listener.onFailed(context.getString(R.string.undertone_already_recording))
      return
    }
    if (CaptureHub.busy) {
      listener.onFailed(context.getString(R.string.undertone_already_recording_elsewhere))
      return
    }
    this.listener = listener
    CaptureHub.busy = true
    lastError = null
    reportedStart = false
    remaining = MicPathPolicy.order(config.micPath, config.rememberedMicPath, forKeyboard)
    tryNext()
  }

  /** Stops and returns the audio, or null when nothing was recording. */
  fun stop(): Capture? {
    val current = recorder ?: run {
      reset()
      return null
    }
    val result = current.stop()
    reset()
    return Capture(result.file, result.sampleRate, result.durationMs, result.interruption)
  }

  fun cancel() {
    recorder?.stop()?.file?.delete()
    reset()
  }

  private fun reset() {
    verify?.let { main.removeCallbacks(it) }
    serviceTimeout?.let { main.removeCallbacks(it) }
    verify = null
    serviceTimeout = null
    CaptureHub.onServiceReady = null
    releaseService()
    if (path == MicPath.IN_SERVICE) RecordingNotification.cancel(context)
    recorder = null
    path = null
    listener = null
    remaining = emptyList()
    CaptureHub.busy = false
  }

  /**
   * Lets go of the foreground service. Never a plain stop while its start is still on the way
   * (✕ or the timeout while it starts): [ServiceGate] has the service stop itself once it is in
   * the foreground instead.
   */
  private fun releaseService() {
    val token = serviceAttempt
    if (token == 0) return
    serviceAttempt = 0
    DictationForegroundService.release(context, token)
  }

  private fun tryNext() {
    val next = remaining.firstOrNull()
    if (next == null) {
      val listener = this.listener
      reset()
      listener?.onFailed(lastError ?: context.getString(R.string.undertone_mic_unavailable))
      return
    }
    remaining = remaining.drop(1)
    path = next
    attempt += 1
    val thisAttempt = attempt
    Log.i(TAG, "Opening the microphone via ${next.id}")
    when (next) {
      MicPath.IN_SERVICE -> startInProcess(thisAttempt)
      MicPath.FOREGROUND_SERVICE -> startViaService(thisAttempt, trampoline = false)
      MicPath.TRAMPOLINE -> startViaService(thisAttempt, trampoline = true)
    }
  }

  private fun newRecorder(): PcmRecorder {
    val file = File(context.cacheDir, "undertone-bubble-${System.currentTimeMillis()}.pcm")
    return PcmRecorder(
      context = context,
      file = file,
      sampleRate = SAMPLE_RATE,
      onLevel = { level, durationMs -> main.post { listener?.onLevel(level, durationMs) } },
      onInterrupted = { reason -> main.post { listener?.onInterrupted(reason) } },
    )
  }

  private fun startInProcess(thisAttempt: Int) {
    val next = newRecorder()
    try {
      next.start()
    } catch (error: Exception) {
      failAttempt(MicPath.IN_SERVICE, error.message ?: error.javaClass.simpleName)
      return
    }
    recorder = next
    RecordingNotification.show(context)
    verifyAudio(MicPath.IN_SERVICE, thisAttempt)
  }

  private fun startViaService(thisAttempt: Int, trampoline: Boolean) {
    val which = if (trampoline) MicPath.TRAMPOLINE else MicPath.FOREGROUND_SERVICE
    CaptureHub.onServiceReady = ready@{ token, error ->
      // A late report from an earlier attempt's service: not ours.
      if (token != thisAttempt) return@ready
      CaptureHub.onServiceReady = null
      serviceTimeout?.let { main.removeCallbacks(it) }
      if (thisAttempt == attempt && path == which) {
        if (error != null) {
          releaseService()
          failAttempt(which, error)
        } else {
          val next = newRecorder()
          try {
            next.start()
            recorder = next
            verifyAudio(which, thisAttempt)
          } catch (startError: Exception) {
            releaseService()
            failAttempt(which, startError.message ?: startError.javaClass.simpleName)
          }
        }
      }
    }
    val timeout = Runnable {
      if (thisAttempt == attempt && path == which) {
        CaptureHub.onServiceReady = null
        releaseService()
        failAttempt(which, "the recording service did not start")
      }
    }
    serviceTimeout = timeout
    main.postDelayed(timeout, SERVICE_START_TIMEOUT_MS)
    serviceAttempt = thisAttempt
    CaptureHub.gate.want(thisAttempt)
    try {
      if (trampoline) {
        context.startActivity(
          Intent(context, CaptureTrampolineActivity::class.java)
            .putExtra(DictationForegroundService.EXTRA_TOKEN, thisAttempt)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS),
        )
      } else {
        DictationForegroundService.start(context, thisAttempt)
      }
    } catch (error: Exception) {
      // ForegroundServiceStartNotAllowedException (Android 12+) or a SecurityException. No start
      // reached the service, so only the claim on it is withdrawn.
      main.removeCallbacks(timeout)
      CaptureHub.onServiceReady = null
      serviceAttempt = 0
      CaptureHub.gate.release(thisAttempt)
      failAttempt(which, error.message ?: error.javaClass.simpleName)
    }
  }

  /**
   * A start that succeeded may still be silenced by Android; listen before trusting it. The
   * first look comes after [VERIFY_MS]; while too little audio has been written to tell, it looks
   * again every [RECHECK_MS] (see [MicPathPolicy.check]).
   */
  private fun verifyAudio(which: MicPath, thisAttempt: Int) {
    val startedAt = android.os.SystemClock.uptimeMillis()
    val check = object : Runnable {
      override fun run() {
        if (thisAttempt != attempt || path != which) return
        val current = recorder ?: return
        val verdict = MicPathPolicy.check(
          clientSilenced = current.isClientSilenced(),
          writtenMs = current.writtenMs,
          allZeroMs = current.leadingSilenceMs,
          elapsedMs = android.os.SystemClock.uptimeMillis() - startedAt,
        )
        when (verdict) {
          MicPathPolicy.AudioCheck.BLOCKED -> {
            verify = null
            current.stop().file.delete()
            recorder = null
            if (which == MicPath.IN_SERVICE) RecordingNotification.cancel(context) else releaseService()
            failAttempt(which, context.getString(R.string.undertone_mic_silenced))
          }
          MicPathPolicy.AudioCheck.HEARD -> {
            verify = null
            config.recordMicAttempt(which, "ok")
            config.rememberedMicPath = which
          }
          MicPathPolicy.AudioCheck.UNDECIDED -> main.postDelayed(this, RECHECK_MS)
        }
      }
    }
    verify = check
    // Report the start at once so the user can speak; a blocked path is replaced within a moment.
    if (!reportedStart) {
      reportedStart = true
      listener?.onStarted(which)
    }
    main.postDelayed(check, VERIFY_MS)
  }

  private fun failAttempt(which: MicPath, message: String) {
    Log.w(TAG, "Microphone path ${which.id} failed on API ${Build.VERSION.SDK_INT}: $message")
    config.recordMicAttempt(which, "failed: $message")
    if (config.rememberedMicPath == which) config.rememberedMicPath = null
    lastError = message
    tryNext()
  }

  companion object {
    const val SAMPLE_RATE = 16_000
    private const val VERIFY_MS = 600L
    private const val RECHECK_MS = 200L
    private const val SERVICE_START_TIMEOUT_MS = 2_500L
    private const val TAG = "UndertoneCapture"
  }
}

/** Connects the capture controller with the foreground service and the notification buttons. */
object CaptureHub {
  @Volatile var busy = false
  /**
   * Called once the foreground service started for an attempt (the token) is in the foreground
   * (null) or could not get there (message).
   */
  var onServiceReady: ((token: Int, error: String?) -> Unit)? = null
  /** Which service starts are still wanted; see [ServiceGate]. */
  val gate = ServiceGate()
  /** The notification's Stop (true) and Cancel (false) buttons. */
  var onNotificationAction: ((Boolean) -> Unit)? = null
}
