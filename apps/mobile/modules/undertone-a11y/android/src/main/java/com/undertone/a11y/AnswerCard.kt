package com.undertone.a11y

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * The floating card that shows the answer to a question about the screen. An
 * accessibility overlay like the bubble, so it needs no "draw over other apps" permission. It
 * never takes focus, so the app underneath keeps its keyboard; Copy and Close are its only
 * controls.
 */
class AnswerCard(private val context: Context) {
  private val windowManager = context.getSystemService(WindowManager::class.java)
  private val density = context.resources.displayMetrics.density
  private var view: View? = null

  private fun dp(value: Int): Int = (value * density).toInt()

  val isShowing: Boolean
    get() = view != null

  fun show(answer: String) {
    dismiss()
    val card = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(16), dp(14), dp(16), dp(10))
      background = GradientDrawable().apply {
        cornerRadius = dp(18).toFloat()
        setColor(Color.argb(248, 32, 30, 28))
      }
      elevation = dp(10).toFloat()
      contentDescription = context.getString(R.string.undertone_answer_description)
    }
    card.addView(
      TextView(context).apply {
        text = "Undertone"
        setTextColor(Color.argb(170, 255, 255, 255))
        textSize = 12f
      },
    )
    val scroll = ScrollView(context)
    scroll.addView(
      TextView(context).apply {
        text = answer
        setTextColor(Color.WHITE)
        textSize = 15f
        setTextIsSelectable(false)
        setPadding(0, dp(6), 0, dp(6))
      },
    )
    card.addView(scroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
    val actions = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
    }
    actions.addView(button(context.getString(R.string.undertone_copy)) {
      Clipboard.copy(context, answer)
      dismiss()
    })
    actions.addView(button(context.getString(R.string.undertone_close)) { dismiss() })
    card.addView(actions)

    val screenHeight = context.resources.displayMetrics.heightPixels
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT,
      minOf(dp(360), screenHeight / 2),
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.BOTTOM
      horizontalMargin = 0.03f
      verticalMargin = 0.04f
      title = context.getString(R.string.undertone_answer_title)
    }
    try {
      windowManager.addView(card, params)
      view = card
    } catch (_: Exception) {
      Clipboard.copy(context, answer)
    }
  }

  fun dismiss() {
    val current = view ?: return
    view = null
    try {
      windowManager.removeView(current)
    } catch (_: Exception) {
    }
  }

  private fun button(label: String, onClick: () -> Unit) = TextView(context).apply {
    text = label
    setTextColor(Color.WHITE)
    textSize = 14f
    setPadding(dp(14), dp(10), dp(14), dp(10))
    contentDescription = label
    setOnClickListener { onClick() }
  }
}
