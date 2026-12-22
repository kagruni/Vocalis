package com.undertone.meeting.logic

import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream

/**
 * How a Notetaker recording is kept on disk while it runs, the same
 * layout as iOS (`MeetingCapture.swift` in UndertoneKit): one folder per meeting with the audio in
 * one-minute raw PCM files `part-00000.pcm`, … and a `capture.json` manifest that
 * `src/lib/meetings/audioParts.ts` reads after a crash.
 */
object MeetingLayout {
  const val MANIFEST = "capture.json"
  const val SAMPLE_RATE = 16_000
  const val PART_MS = 60_000
  const val PART_SAMPLES = SAMPLE_RATE * PART_MS / 1000

  fun partName(index: Int): String = "part-" + index.toString().padStart(5, '0') + ".pcm"

  fun isPartName(name: String): Boolean = name.startsWith("part-") && name.endsWith(".pcm")
}

data class MeetingGap(val atMs: Long, val gapMs: Long, val reason: String?)

/** `capture.json`. Field names and meaning match the iOS `MeetingManifest`. */
data class MeetingManifest(
  val meetingId: String,
  val title: String,
  val startedAt: Long,
  val state: String = "recording",
  val recordedMs: Long = 0,
  val gaps: List<MeetingGap> = emptyList(),
  val pausedReason: String? = null,
  val pausedAt: Long? = null,
) {
  fun toJson(): String {
    val fields = mutableListOf(
      "\"version\":1",
      "\"meetingId\":${quote(meetingId)}",
      "\"title\":${quote(title)}",
      "\"sampleRate\":${MeetingLayout.SAMPLE_RATE}",
      "\"startedAt\":$startedAt",
      "\"state\":${quote(state)}",
      "\"recordedMs\":$recordedMs",
      "\"partMs\":${MeetingLayout.PART_MS}",
      "\"gaps\":[" + gaps.joinToString(",") { gap ->
        "{\"atMs\":${gap.atMs},\"gapMs\":${gap.gapMs}" + (gap.reason?.let { ",\"reason\":${quote(it)}" } ?: "") + "}"
      } + "]",
    )
    pausedReason?.let { fields.add("\"pausedReason\":${quote(it)}") }
    pausedAt?.let { fields.add("\"pausedAt\":$it") }
    return "{" + fields.joinToString(",") + "}"
  }

  companion object {
    fun quote(value: String): String {
      val out = StringBuilder("\"")
      for (char in value) {
        when {
          char == '"' -> out.append("\\\"")
          char == '\\' -> out.append("\\\\")
          char == '\n' -> out.append("\\n")
          char == '\r' -> out.append("\\r")
          char == '\t' -> out.append("\\t")
          char < ' ' -> out.append(String.format("\\u%04x", char.code))
          else -> out.append(char)
        }
      }
      return out.append('"').toString()
    }
  }
}

/**
 * Appends audio to the meeting's folder, starting a new part every minute and rewriting the
 * manifest whenever a part fills up, the recording pauses or resumes, or it stops. Writes go
 * straight to the file (flushed every 100 ms chunk), so a killed process loses next to nothing.
 * Not thread-safe: the recorder thread owns it, and the rest goes through its lock.
 */
class MeetingPartWriter(
  private val directory: File,
  manifest: MeetingManifest,
  private val clock: () -> Long = System::currentTimeMillis,
  private val openPart: (File) -> OutputStream = { FileOutputStream(it, true) },
) {
  var manifest: MeetingManifest = manifest
    private set
  private var current: OutputStream? = null
  private var partIndex = 0
  private var samplesInPart = 0
  private var totalSamples = 0L
  private var carry: Byte? = null

  init {
    if (!directory.isDirectory && !directory.mkdirs()) throw IllegalStateException("could not create ${directory.path}")
    writeManifest()
  }

  val recordedMs: Long
    get() = totalSamples * 1000 / MeetingLayout.SAMPLE_RATE

  /** Little-endian 16-bit samples. Throws when storage is full; what was written stays usable. */
  fun append(bytes: ByteArray, length: Int = bytes.size) {
    var data = bytes.copyOf(length)
    carry?.let {
      data = byteArrayOf(it) + data
      carry = null
    }
    if (data.size % 2 == 1) {
      carry = data.last()
      data = data.copyOf(data.size - 1)
    }
    var offset = 0
    while (offset < data.size) {
      val room = (MeetingLayout.PART_SAMPLES - samplesInPart) * 2
      val take = minOf(room, data.size - offset)
      val out = current ?: openPart(File(directory, MeetingLayout.partName(partIndex))).also { current = it }
      out.write(data, offset, take)
      samplesInPart += take / 2
      totalSamples += take / 2
      offset += take
      if (samplesInPart >= MeetingLayout.PART_SAMPLES) finishPart()
    }
    current?.flush()
  }

  fun pause(reason: String?) {
    if (manifest.state != "recording") return
    current?.flush()
    manifest = manifest.copy(state = "paused", pausedReason = reason, pausedAt = clock())
    writeManifest()
  }

  /** Returns the gap the pause leaves, or null when it was not paused. */
  fun resume(): MeetingGap? {
    if (manifest.state != "paused") return null
    val now = clock()
    val gap = MeetingGap(recordedMs, maxOf(0, now - (manifest.pausedAt ?: now)), manifest.pausedReason)
    manifest = manifest.copy(state = "recording", gaps = manifest.gaps + gap, pausedReason = null, pausedAt = null)
    writeManifest()
    return gap
  }

  fun stop() {
    if (manifest.state == "paused") resume()
    try {
      current?.flush()
      current?.close()
    } catch (_: Exception) {
      // Storage trouble at the very end: what is on disk is what there is.
    }
    current = null
    manifest = manifest.copy(state = "stopped")
    writeManifest()
  }

  fun setTitle(title: String) {
    manifest = manifest.copy(title = title)
    writeManifest()
  }

  private fun finishPart() {
    current?.flush()
    current?.close()
    current = null
    partIndex++
    samplesInPart = 0
    writeManifest()
  }

  /** Written to a temporary file and renamed, so a reader never sees half a manifest. */
  private fun writeManifest() {
    manifest = manifest.copy(recordedMs = recordedMs)
    val target = File(directory, MeetingLayout.MANIFEST)
    val temporary = File(directory, ".${MeetingLayout.MANIFEST}.tmp")
    temporary.writeText(manifest.toJson())
    if (!temporary.renameTo(target)) {
      target.writeText(manifest.toJson())
      temporary.delete()
    }
  }
}
