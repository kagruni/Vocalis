package com.undertone.meeting.logic

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class MeetingPartsTest {
  private lateinit var root: File
  private var now = 1_000_000L

  @Before
  fun setUp() {
    root = Files.createTempDirectory("undertone-meeting").toFile()
  }

  @After
  fun tearDown() {
    root.deleteRecursively()
  }

  private fun silence(ms: Int) = ByteArray(MeetingLayout.SAMPLE_RATE / 1000 * ms * 2)

  private fun manifestJson() = File(root, MeetingLayout.MANIFEST).readText()

  @Test
  fun partNamesSortWithTheAudio() {
    assertEquals("part-00000.pcm", MeetingLayout.partName(0))
    assertEquals("part-00123.pcm", MeetingLayout.partName(123))
    assertTrue(MeetingLayout.isPartName("part-00001.pcm"))
    assertFalse(MeetingLayout.isPartName("capture.json"))
  }

  @Test
  fun rollsOverToANewFileEveryMinute() {
    val writer = MeetingPartWriter(root, MeetingManifest("m1", "Visit", 5), clock = { now })
    assertTrue(manifestJson().contains("\"state\":\"recording\""))
    val audio = silence(150_000)
    // Uneven pieces, one of them split mid-sample.
    writer.append(audio.copyOfRange(0, 7))
    writer.append(audio.copyOfRange(7, 1_000_008))
    writer.append(audio.copyOfRange(1_000_008, audio.size))
    assertEquals(150_000L, writer.recordedMs)
    val minute = MeetingLayout.PART_SAMPLES * 2L
    assertEquals(
      mapOf("part-00000.pcm" to minute, "part-00001.pcm" to minute, "part-00002.pcm" to minute / 2),
      root.listFiles()!!.filter { MeetingLayout.isPartName(it.name) }.associate { it.name to it.length() },
    )
    assertTrue(manifestJson().contains("\"recordedMs\":120000"))
    writer.stop()
    assertTrue(manifestJson().contains("\"recordedMs\":150000"))
    assertTrue(manifestJson().contains("\"state\":\"stopped\""))
  }

  @Test
  fun pausesBecomeGapsAtTheRecordedPosition() {
    val writer = MeetingPartWriter(root, MeetingManifest("m1", "Visit", 5), clock = { now })
    writer.append(silence(2_000))
    writer.pause("Phone call")
    assertTrue(manifestJson().contains("\"pausedReason\":\"Phone call\""))
    now += 95_000
    assertEquals(MeetingGap(2_000, 95_000, "Phone call"), writer.resume())
    assertNull(writer.resume())
    writer.append(silence(1_000))
    writer.pause(null)
    now += 10_000
    writer.stop()
    assertEquals(
      """{"version":1,"meetingId":"m1","title":"Visit","sampleRate":16000,"startedAt":5,"state":"stopped","recordedMs":3000,"partMs":60000,""" +
        """"gaps":[{"atMs":2000,"gapMs":95000,"reason":"Phone call"},{"atMs":3000,"gapMs":10000}]}""",
      manifestJson(),
    )
  }

  @Test
  fun titlesAreEscapedInTheManifest() {
    val writer = MeetingPartWriter(root, MeetingManifest("m1", "Visit", 5))
    writer.setTitle("Ana's \"roof\"\n\\ plan\u0001")
    assertTrue(manifestJson().contains("\"title\":\"Ana's \\\"roof\\\"\\n\\\\ plan\\u0001\""))
  }
}
