package com.undertone.meeting

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Handler
import android.os.HandlerThread
import com.undertone.meeting.logic.MeetingLayout
import com.undertone.meeting.logic.MeetingManifest
import com.undertone.meeting.logic.MeetingPartWriter
import com.undertone.meeting.logic.PauseTracker
import java.io.File
import kotlin.math.sqrt

/**
 * One meeting recording on Android: `AudioRecord` at 16 kHz mono on its own thread, written to
 * the meeting's folder in one-minute files ([MeetingPartWriter]) and handed on for the live
 * transcript. Runs inside [MeetingRecordingService], so it carries on with the screen off and
 * another app in front.
 *
 * Calls: Android keeps delivering (silent) audio to us while a call holds the microphone, so the
 * recorder stays open and pauses writing instead; it resumes by itself when the call ends
 * ([PauseTracker]). Keeping it open matters: Android 14+ would not let a background app open the
 * microphone again.
 */
class MeetingRecorder(
  private val context: Context,
  val meetingId: String,
  title: String,
  startedAt: Long,
  directory: File,
  private val listener: Listener,
) {
  interface Listener {
    fun onAudio(pcm: ByteArray, length: Int, recordedMs: Long)
    fun onLevel(level: Double, recordedMs: Long)
    fun onPaused(reason: String, recordedMs: Long)
    fun onResumed(gapMs: Long, recordedMs: Long)
    fun onFailed(message: String)
  }

  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val lock = Any()
  private val writer = MeetingPartWriter(directory, MeetingManifest(meetingId, title, startedAt))
  private val pauses = PauseTracker()
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  private val callbacks = HandlerThread("undertone-meeting-signals").apply { start() }
  private val signalHandler = Handler(callbacks.looper)

  @Volatile private var running = false
  @Volatile private var silenced = false

  val recordedMs: Long
    get() = synchronized(lock) { writer.recordedMs }

  val isPaused: Boolean
    get() = synchronized(lock) { pauses.reason != null }

  private val modeListener = AudioManager.OnModeChangedListener { reconsider() }

  private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
    override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
      val session = record?.audioSessionId ?: return
      silenced = configs.any { it.clientAudioSessionId == session && it.isClientSilenced }
      reconsider()
    }
  }

  /** The caller has checked RECORD_AUDIO; lint cannot see that. */
  @SuppressLint("MissingPermission")
  fun start() {
    val rate = MeetingLayout.SAMPLE_RATE
    val minBuffer = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minBuffer <= 0) throw IllegalStateException("16 kHz mono recording is not supported")
    // A second of room, so a slow write never drops audio.
    val audioRecord = AudioRecord(
      // Tuned for speech in a room: no echo cancellation of a call, some noise suppression.
      MediaRecorder.AudioSource.VOICE_RECOGNITION,
      rate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      maxOf(minBuffer, rate * 2),
    )
    if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
      audioRecord.release()
      throw IllegalStateException("the microphone is unavailable or in use")
    }
    try {
      audioRecord.startRecording()
    } catch (error: Exception) {
      audioRecord.release()
      throw error
    }
    if (audioRecord.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      audioRecord.release()
      throw IllegalStateException("the microphone is in use by another app")
    }
    record = audioRecord
    running = true
    audioManager.addOnModeChangedListener(context.mainExecutor, modeListener)
    audioManager.registerAudioRecordingCallback(recordingCallback, signalHandler)
    reconsider()
    thread = Thread({ readLoop(audioRecord) }, "undertone-meeting").apply { start() }
  }

  /** Stops for good, closes the files and returns the length of the audio written. */
  fun stop(): Long {
    running = false
    thread?.join(2_000)
    thread = null
    try {
      audioManager.removeOnModeChangedListener(modeListener)
      audioManager.unregisterAudioRecordingCallback(recordingCallback)
    } catch (_: Exception) {
      // Never registered (start failed).
    }
    record?.let {
      try {
        it.stop()
      } catch (_: IllegalStateException) {
        // Already stopped.
      }
      it.release()
    }
    record = null
    callbacks.quitSafely()
    return synchronized(lock) {
      writer.stop()
      writer.recordedMs
    }
  }

  fun setTitle(title: String) {
    synchronized(lock) { writer.setTitle(title) }
  }

  /** Re-reads the call state and pauses or resumes. */
  private fun reconsider() {
    if (!running) return
    val change = synchronized(lock) {
      when (val change = pauses.update(audioManager.mode, silenced)) {
        is PauseTracker.Change.Paused -> {
          writer.pause(change.reason)
          change to writer.recordedMs
        }
        PauseTracker.Change.Resumed -> {
          val gap = writer.resume()
          PauseTracker.Change.Resumed to (gap?.gapMs ?: 0L)
        }
        null -> null
      }
    } ?: return
    when (val kind = change.first) {
      is PauseTracker.Change.Paused -> listener.onPaused(kind.reason, change.second)
      PauseTracker.Change.Resumed -> listener.onResumed(change.second, recordedMs)
    }
  }

  private fun readLoop(audioRecord: AudioRecord) {
    // 100 ms per read.
    val chunk = ShortArray(MeetingLayout.SAMPLE_RATE / 10)
    val bytes = ByteArray(chunk.size * 2)
    try {
      while (running) {
        val count = audioRecord.read(chunk, 0, chunk.size)
        if (count < 0) {
          fail("Recording stopped because the microphone stopped responding ($count). Everything up to now is kept.")
          return
        }
        if (count == 0) continue
        var sum = 0.0
        for (index in 0 until count) {
          val sample = chunk[index].toInt()
          bytes[index * 2] = (sample and 0xff).toByte()
          bytes[index * 2 + 1] = ((sample shr 8) and 0xff).toByte()
          val normalised = sample / 32768.0
          sum += normalised * normalised
        }
        val recorded = synchronized(lock) {
          // Paused for a call: the silence it feeds us is not part of the meeting.
          if (pauses.reason != null) return@synchronized null
          writer.append(bytes, count * 2)
          writer.recordedMs
        } ?: continue
        listener.onAudio(bytes, count * 2, recorded)
        listener.onLevel(sqrt(sum / count), recorded)
      }
    } catch (error: Exception) {
      fail("Recording stopped because it could not be saved (${error.message ?: error.javaClass.simpleName}). Everything up to now is kept.")
    }
  }

  private fun fail(message: String) {
    if (!running) return
    running = false
    listener.onFailed(message)
  }
}
