package com.undertone.a11y.logic

/**
 * Keeps the recording foreground service from being stopped between `startForegroundService` and
 * its `startForeground`, which Android punishes by crashing the app ("Context.startForegroundService()
 * did not then call Service.startForeground()"). That window is real: the user can tap ✕ while
 * the microphone is starting, or the start can time out.
 *
 * Each start carries the token of the capture attempt that wants the service. A capture that no
 * longer needs it calls [release]; the service is then stopped at once only if no start is still
 * on its way. Otherwise the service, on receiving that start, goes into the foreground as it must,
 * sees through [onStart] that nobody wants it any more, and stops itself. Main thread only.
 */
class ServiceGate {
  /** The capture attempt that wants the service, or 0 for none. */
  var wanted: Int = 0
    private set

  /** Starts sent with `startForegroundService` that the service has not handled yet. */
  var pendingStarts: Int = 0
    private set

  /** The capture attempt [token] is about to start the service (directly or via the trampoline). */
  fun want(token: Int) {
    wanted = token
  }

  /** Called just before each `startForegroundService`. */
  fun requested() {
    pendingStarts += 1
  }

  /** `startForegroundService` threw, so that start will never arrive. */
  fun requestFailed() {
    pendingStarts = (pendingStarts - 1).coerceAtLeast(0)
  }

  /**
   * The service handled the start for [token], after calling `startForeground` (whether that
   * worked or not). Returns whether it should keep running for that capture; if not, it stops.
   */
  fun onStart(token: Int): Boolean {
    pendingStarts = (pendingStarts - 1).coerceAtLeast(0)
    return token != 0 && token == wanted
  }

  /**
   * The capture [token] (or whichever capture, for 0) is done with the service. Returns whether it
   * is safe to stop the service now; when it is not, the service stops itself on its next start.
   */
  fun release(token: Int = 0): Boolean {
    if (token == 0 || token == wanted) wanted = 0
    return wanted == 0 && pendingStarts == 0
  }
}
