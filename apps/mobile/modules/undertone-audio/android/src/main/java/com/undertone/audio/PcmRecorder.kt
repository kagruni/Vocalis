package com.undertone.audio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import kotlin.math.sqrt

/**
 * One recording: reads the microphone on its own thread, writes little-endian 16-bit PCM to
 * [file] as it arrives, and reports levels. Create, [start], then [stop] exactly once.
 */
class PcmRecorder(
  context: Context,
  private val file: File,
  private val sampleRate: Int,
  private val onLevel: (level: Double, durationMs: Long) -> Unit,
  private val onInterrupted: (reason: String) -> Unit,
) {
  data class Result(val file: File, val sampleRate: Int, val durationMs: Long, val interruption: String?)

  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  private var focusRequest: AudioFocusRequest? = null

  @Volatile private var running = false
  @Volatile private var interruption: String? = null
  @Volatile private var samplesWritten = 0L
  /** Samples at the start that were exactly zero: what a silenced (not permitted) input delivers. */
  @Volatile private var leadingZeroSamples = 0L
  @Volatile private var heardSignal = false

  /**
   * Whether Android is feeding this recording silence because the app may not use the
   * microphone right now (for example, started from the background). Null before it started.
   */
  fun isClientSilenced(): Boolean? = record?.activeRecordingConfiguration?.isClientSilenced

  /** How long the recording has been nothing but digital zeros since it started, in ms. */
  val leadingSilenceMs: Long
    get() = if (heardSignal) 0 else leadingZeroSamples * 1000 / sampleRate

  /** How much audio has been written so far, in ms. Compare with [leadingSilenceMs]. */
  val writtenMs: Long
    get() = samplesWritten * 1000 / sampleRate

  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
      interrupt("Recording stopped because another app or a call took the microphone")
    }
  }

  /** The caller has checked RECORD_AUDIO; lint cannot see that. */
  @SuppressLint("MissingPermission")
  fun start() {
    val minBuffer = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minBuffer <= 0) throw IllegalStateException("$sampleRate Hz mono recording is not supported")
    // Room for about half a second, so a slow file write never drops audio.
    val bufferBytes = maxOf(minBuffer, sampleRate)
    val audioRecord = AudioRecord(
      MediaRecorder.AudioSource.VOICE_RECOGNITION,
      sampleRate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      bufferBytes,
    )
    if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
      audioRecord.release()
      throw IllegalStateException("the microphone is unavailable or in use")
    }

    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_ASSISTANT)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build(),
      )
      .setOnAudioFocusChangeListener(focusListener)
      .build()
    if (audioManager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_FAILED) {
      audioRecord.release()
      throw IllegalStateException("another app is holding the audio focus, such as an ongoing call")
    }
    focusRequest = request

    try {
      audioRecord.startRecording()
    } catch (error: Exception) {
      audioRecord.release()
      abandonFocus()
      throw error
    }
    if (audioRecord.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      audioRecord.release()
      abandonFocus()
      throw IllegalStateException("the microphone is in use by another app")
    }

    record = audioRecord
    running = true
    thread = Thread({ readLoop(audioRecord) }, "undertone-audio").apply { start() }
  }

  fun stop(): Result {
    running = false
    thread?.join(2_000)
    thread = null
    record?.let {
      try {
        it.stop()
      } catch (_: IllegalStateException) {
        // Already stopped by an interruption.
      }
      it.release()
    }
    record = null
    abandonFocus()
    return Result(file, sampleRate, samplesWritten * 1000 / sampleRate, interruption)
  }

  private fun readLoop(audioRecord: AudioRecord) {
    try {
      // 100 ms per read: frequent enough for a lively level meter.
      val failure = capturePcm(
        chunkSize = sampleRate / 10,
        open = { BufferedOutputStream(FileOutputStream(file), 64 * 1024) },
        read = { chunk -> audioRecord.read(chunk, 0, chunk.size) },
        running = { running },
      ) { level, read ->
        // A level of exactly zero means every sample was zero: Android silencing the input.
        if (level > 0.0) heardSignal = true
        samplesWritten += read
        if (!heardSignal) leadingZeroSamples += read
        onLevel(level, samplesWritten * 1000 / sampleRate)
      }
      if (failure != null) interrupt(failure)
    } catch (_: Exception) {
      // Only sending the interruption event can get here; stop() still returns what was written.
    } finally {
      // Whatever happened, the thread is done: stop() then joins at once instead of timing out.
      running = false
    }
  }

  private fun interrupt(reason: String) {
    if (interruption != null || !running) return
    interruption = reason
    running = false
    onInterrupted(reason)
  }

  private fun abandonFocus() {
    focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
    focusRequest = null
  }
}

/**
 * The capture loop, apart from `AudioRecord` so it can be checked on the JVM. Reads chunks with
 * [read] and writes them little-endian to the stream from [open] until [running] turns false.
 * Returns why it stopped early, or null. Never throws: an exception on the capture thread would
 * take the whole app down, so a failed write (storage full) ends the recording like an
 * interruption, keeping what was written.
 */
internal fun capturePcm(
  chunkSize: Int,
  open: () -> OutputStream,
  read: (ShortArray) -> Int,
  running: () -> Boolean,
  onChunk: (level: Double, samples: Int) -> Unit,
): String? {
  val chunk = ShortArray(chunkSize)
  val bytes = ByteArray(chunk.size * 2)
  var failure: String? = null
  try {
    open().use { out ->
      while (running()) {
        val count = read(chunk)
        if (count < 0) {
          failure = "Recording stopped because the microphone stopped responding ($count)"
          break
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
        out.write(bytes, 0, count * 2)
        onChunk(sqrt(sum / count), count)
      }
      out.flush()
    }
  } catch (error: Exception) {
    failure = failure ?: "Recording stopped because it could not be saved (${error.message ?: error.javaClass.simpleName})"
  }
  return failure
}
