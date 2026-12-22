package com.undertone.a11y

import android.graphics.drawable.Drawable
import android.graphics.drawable.InsetDrawable
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import com.undertone.a11y.logic.GestureMachine

/**
 * TalkBack helpers shared by the bubble and the Undertone Keyboard:
 * their controls are plain TextViews drawn to look like buttons.
 */
object Accessibility {
  /** Smallest touch target, in dp (Android's guideline). */
  const val MIN_TOUCH_DP = 48

  /** TalkBack reads the view as a button ("Cancel dictation, button"), not as text. */
  fun button(view: View) {
    view.accessibilityDelegate = ButtonRole
  }

  /** Draws [drawable] [inset] px inside the view, so the touch target can be larger than what is drawn. */
  fun inset(drawable: Drawable, horizontal: Int, vertical: Int): Drawable = InsetDrawable(drawable, horizontal, vertical, horizontal, vertical)

  private object ButtonRole : View.AccessibilityDelegate() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
      super.onInitializeAccessibilityNodeInfo(host, info)
      info.className = Button::class.java.name
    }
  }
}

/**
 * Says each change of the dictation's phase once: "Listening", "Writing…", the result or the
 * problem. The bubble's and the keyboard's status lines tick with the timer, so they are not live
 * regions (TalkBack would read them every second).
 */
class PhaseAnnouncer {
  private var last: Any? = null

  fun update(view: View?, state: GestureMachine.State) {
    view ?: return
    val key: Any = when (state) {
      is GestureMachine.State.Starting, is GestureMachine.State.Recording -> "recording"
      is GestureMachine.State.Showing -> state.outcome
      else -> state::class
    }
    if (key == last) return
    last = key
    val context = view.context
    val text = when (state) {
      is GestureMachine.State.Recording -> context.getString(R.string.undertone_announce_listening)
      GestureMachine.State.Processing -> context.getString(R.string.undertone_writing)
      is GestureMachine.State.Showing -> when (val outcome = state.outcome) {
        is GestureMachine.Outcome.Inserted -> context.getString(R.string.undertone_announce_inserted)
        is GestureMachine.Outcome.Copied -> context.getString(R.string.undertone_announce_copied)
        is GestureMachine.Outcome.Notice -> outcome.message
        is GestureMachine.Outcome.Failed -> outcome.message
      }
      else -> null
    } ?: return
    @Suppress("DEPRECATION")
    view.announceForAccessibility(text)
  }
}
