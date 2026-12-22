package com.undertone.meeting.logic

/**
 * When a meeting recording pauses on Android. Android does not stop our `AudioRecord` for a call;
 * it feeds it silence (the client is "silenced") while the call has the microphone, and the audio
 * mode says a call is on. Either signal pauses the recording, so the call's silence is not written
 * and the transcript marks the gap; both clearing resumes it.
 */
object PausePolicy {
  // android.media.AudioManager modes, repeated so this file needs no Android classes.
  const val MODE_NORMAL = 0
  const val MODE_RINGTONE = 1
  const val MODE_IN_CALL = 2
  const val MODE_IN_COMMUNICATION = 3
  const val MODE_CALL_SCREENING = 4
  const val MODE_CALL_REDIRECT = 5
  const val MODE_COMMUNICATION_REDIRECT = 6

  /** Why recording should be paused right now, or null to record. */
  fun reason(audioMode: Int, silenced: Boolean): String? = when (audioMode) {
    MODE_IN_CALL, MODE_CALL_SCREENING, MODE_CALL_REDIRECT -> "Phone call"
    MODE_IN_COMMUNICATION, MODE_COMMUNICATION_REDIRECT -> "Call in another app"
    else -> if (silenced) "Another app is using the microphone" else null
  }
}

/** Tracks the paused state from the signals above and says when it changes. */
class PauseTracker {
  var reason: String? = null
    private set

  sealed class Change {
    data class Paused(val reason: String) : Change()
    object Resumed : Change()
  }

  /** Feeds the current signals; returns the change, if any. A different reason while paused is no change. */
  fun update(audioMode: Int, silenced: Boolean): Change? {
    val next = PausePolicy.reason(audioMode, silenced)
    val previous = reason
    reason = next
    return when {
      previous == null && next != null -> Change.Paused(next)
      previous != null && next == null -> Change.Resumed
      else -> null
    }
  }
}
