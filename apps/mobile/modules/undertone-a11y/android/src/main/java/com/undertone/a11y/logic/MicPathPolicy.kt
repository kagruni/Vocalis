package com.undertone.a11y.logic

/**
 * How the microphone is opened while another app is in front. Which of these works depends on the phone, so the
 * bubble tries them in order and remembers the first that produced real audio.
 */
enum class MicPath(val id: String) {
  /**
   * 1. A `microphone`-type foreground service started from the bubble touch, with the ongoing
   * notification (Stop, Cancel). Android 14+ throws a SecurityException from `startForeground`
   * when the app is not allowed to use the microphone from the background, which makes a
   * failure easy to detect. Android 13 gives no exception but silences the input instead.
   */
  FOREGROUND_SERVICE("foregroundService"),

  /**
   * 2. `AudioRecord` opened directly inside the accessibility service (or the keyboard) while the
   * bubble is held or active, with no separate service. Relies on the system binding the service
   * with the capabilities of a foreground client.
   */
  IN_SERVICE("inService"),

  /**
   * 3. A transparent activity is brought up for a moment to start the foreground service from the
   * foreground, then closes. Apps with a bound accessibility service may start activities from
   * the background, so this always opens; it briefly takes focus from the app in front.
   */
  TRAMPOLINE("trampoline");

  companion object {
    fun fromId(id: String?): MicPath? = values().firstOrNull { it.id == id }
  }
}

object MicPathPolicy {
  const val AUTO = "auto"

  /**
   * The order to try. [preference] is the user's choice in Settings (`auto` or a [MicPath] id);
   * [remembered] is the path that last produced audio on this phone. A forced choice is tried
   * first but the others stay behind it, so a wrong choice degrades instead of failing.
   */
  fun order(preference: String?, remembered: MicPath?, forKeyboard: Boolean = false): List<MicPath> {
    // The keyboard is on screen while it records, so it opens the microphone itself first.
    val base = if (forKeyboard) {
      listOf(MicPath.IN_SERVICE, MicPath.FOREGROUND_SERVICE)
    } else {
      listOf(MicPath.FOREGROUND_SERVICE, MicPath.IN_SERVICE, MicPath.TRAMPOLINE)
    }
    val first = MicPath.fromId(preference)?.takeIf { it in base } ?: remembered?.takeIf { it in base }
    return if (first == null) base else listOf(first) + (base - first)
  }

  /** What a look at a fresh recording says about the path that opened it. */
  enum class AudioCheck {
    /** Android is feeding the recording silence: try the next path. */
    BLOCKED,
    /** Audio that is not all zeros (or no verdict after [GIVE_UP_MS]): keep this path. */
    HEARD,
    /** Too little audio yet to tell: look again shortly. */
    UNDECIDED,
  }

  /** At least this much audio, all exact zeros, before calling a path silenced. */
  const val MIN_EVIDENCE_MS = 400L

  /** Stop waiting for evidence after this long and keep the path. */
  const val GIVE_UP_MS = 2_500L

  /**
   * Whether a start that "worked" actually hears anything. Android silences the input of an app
   * that may not record (AudioRecord keeps delivering zeros); `isClientSilenced` reports that
   * from Android 10 on. Devices that do not report it are judged by the audio written so far:
   * [writtenMs] of it, of which [allZeroMs] at the start were exact digital silence. A real
   * microphone never gives [MIN_EVIDENCE_MS] of exact zeros, and any chunk that is not all
   * zeros proves the path works. [elapsedMs] is the time since the recorder started; past
   * [GIVE_UP_MS] an undecided path is kept.
   */
  fun check(clientSilenced: Boolean?, writtenMs: Long, allZeroMs: Long, elapsedMs: Long): AudioCheck = when {
    clientSilenced == true -> AudioCheck.BLOCKED
    writtenMs >= MIN_EVIDENCE_MS && allZeroMs >= writtenMs -> AudioCheck.BLOCKED
    allZeroMs < writtenMs -> AudioCheck.HEARD
    elapsedMs >= GIVE_UP_MS -> AudioCheck.HEARD
    else -> AudioCheck.UNDECIDED
  }
}
