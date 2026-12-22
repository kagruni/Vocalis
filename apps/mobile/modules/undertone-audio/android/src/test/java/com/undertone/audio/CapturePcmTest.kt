package com.undertone.audio

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CapturePcmTest {
  @Test
  fun writesLittleEndianSamplesUntilStopped() {
    val out = ByteArrayOutputStream()
    var reads = 0
    val failure = capturePcm(
      chunkSize = 2,
      open = { out },
      read = { chunk -> chunk[0] = 0x0102; chunk[1] = -2; reads++; 2 },
      running = { reads < 3 },
    ) { _, _ -> }
    assertNull(failure)
    assertEquals(12, out.size())
    assertEquals(listOf<Byte>(0x02, 0x01, -2, -1), out.toByteArray().take(4))
  }

  @Test
  fun aFailedWriteEndsTheRecordingInsteadOfThrowing() {
    var written = 0
    val full = object : OutputStream() {
      override fun write(b: Int) = throw IOException("No space left on device")
      override fun write(b: ByteArray, off: Int, len: Int) {
        if (written > 0) throw IOException("No space left on device")
        written += len
      }
    }
    var chunks = 0
    val failure = capturePcm(chunkSize = 4, open = { full }, read = { 4 }, running = { true }) { _, _ -> chunks++ }
    assertTrue(failure!!.contains("could not be saved (No space left on device)"))
    assertEquals(1, chunks)
  }

  @Test
  fun aFileThatCannotBeOpenedIsReportedToo() {
    val failure = capturePcm(chunkSize = 4, open = { throw IOException("read-only") }, read = { 4 }, running = { true }) { _, _ -> }
    assertTrue(failure!!.contains("read-only"))
  }

  @Test
  fun aBrokenMicrophoneIsReported() {
    val failure = capturePcm(chunkSize = 4, open = { ByteArrayOutputStream() }, read = { -3 }, running = { true }) { _, _ -> }
    assertEquals("Recording stopped because the microphone stopped responding (-3)", failure)
  }
}
