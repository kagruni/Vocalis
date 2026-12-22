package com.undertone.a11y

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.undertone.a11y.logic.BubblePlacement
import com.undertone.a11y.logic.BubblePosition
import com.undertone.a11y.logic.GestureMachine
import com.undertone.a11y.logic.GestureMachine.Event

/**
 * The bubble on screen: an accessibility overlay window (no "draw over other apps" permission)
 * that never takes focus from the field underneath. It holds the mic, the ✓ and ✕ buttons while
 * recording hands-free, a small ⋯ menu button at rest, and a status label.
 */
@SuppressLint("ClickableViewAccessibility", "SetTextI18n")
class BubbleOverlay(
  private val context: Context,
  private val config: BubbleConfig,
  private val dispatch: (Event) -> Unit,
  private val menu: Menu,
) {
  interface Menu {
    fun items(): List<Pair<String, () -> Unit>>
  }

  private val windowManager = context.getSystemService(WindowManager::class.java)
  private val density = context.resources.displayMetrics.density
  private fun dp(value: Int): Int = (value * density).toInt()

  private val mic = MicButtonView(context)
  private val announcer = PhaseAnnouncer()
  private val confirm = smallButton("✓", context.getString(R.string.undertone_finish_insert)) { dispatch(Event.Confirm) }
  private val cancel = smallButton("✕", context.getString(R.string.undertone_cancel_dictation)) { dispatch(Event.Cancel) }
  private val more = smallButton("⋯", context.getString(R.string.undertone_bubble_options)) { toggleMenu() }
  private val row = LinearLayout(context).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
  }
  private val label = TextView(context).apply {
    setTextColor(Color.WHITE)
    textSize = 13f
    maxLines = 3
    ellipsize = TextUtils.TruncateAt.END
    maxWidth = dp(240)
    setPadding(dp(10), dp(6), dp(10), dp(6))
    background = GradientDrawable().apply {
      cornerRadius = dp(12).toFloat()
      setColor(Color.argb(230, 32, 30, 28))
    }
    visibility = View.GONE
  }
  private val root = LinearLayout(context).apply {
    orientation = LinearLayout.VERTICAL
    addView(row)
    addView(label, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
  }
  private val params = WindowManager.LayoutParams(
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
    PixelFormat.TRANSLUCENT,
  ).apply {
    gravity = Gravity.TOP or Gravity.END
    title = context.getString(R.string.undertone_bubble_title)
  }

  private var attached = false
  private var placement: BubblePlacement = BubblePlacement.DEFAULT
  private var arrangement: String? = null
  private var menuView: View? = null

  init {
    mic.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> dispatch(Event.Down(event.eventTime, event.rawX, event.rawY))
        MotionEvent.ACTION_MOVE -> dispatch(Event.Move(event.rawX, event.rawY))
        MotionEvent.ACTION_UP -> dispatch(Event.Up(event.eventTime))
        MotionEvent.ACTION_CANCEL -> dispatch(Event.Up(event.eventTime))
      }
      true
    }
  }

  val isShowing: Boolean
    get() = attached

  fun show() {
    if (attached) return
    placement = config.placement(isLandscape())
    applyPlacement()
    try {
      windowManager.addView(root, params)
      attached = true
    } catch (_: Exception) {
      // The service is not connected (yet); the next event retries.
    }
  }

  fun hide() {
    dismissMenu()
    if (!attached) return
    try {
      windowManager.removeView(root)
    } catch (_: Exception) {
    }
    attached = false
  }

  fun onConfigurationChanged() {
    placement = config.placement(isLandscape())
    applyPlacement()
    update()
  }

  /** Redraws for the engine's state. */
  fun render(state: GestureMachine.State, level: Float, elapsedMs: Long) {
    announcer.update(mic, state)
    mic.show(state)
    mic.level = level
    val handsFree = (state is GestureMachine.State.Recording && state.mode == GestureMachine.Mode.HANDS_FREE) ||
      (state is GestureMachine.State.Starting && state.mode == GestureMachine.Mode.HANDS_FREE)
    val idle = state == GestureMachine.State.Idle || state is GestureMachine.State.Pressed || state is GestureMachine.State.Dragging
    arrange(handsFree = handsFree, showMore = idle)
    val message = when (state) {
      is GestureMachine.State.Recording -> if (elapsedMs >= 1_000) formatElapsed(elapsedMs) else null
      GestureMachine.State.Processing -> context.getString(R.string.undertone_writing)
      is GestureMachine.State.Showing -> when (val outcome = state.outcome) {
        is GestureMachine.Outcome.Inserted -> null
        is GestureMachine.Outcome.Copied -> context.getString(R.string.undertone_copied_paste)
        is GestureMachine.Outcome.Notice -> outcome.message
        is GestureMachine.Outcome.Failed -> outcome.message
      }
      else -> null
    }
    label.text = message ?: ""
    label.visibility = if (message == null) View.GONE else View.VISIBLE
    if (!idle) dismissMenu()
    update()
  }

  fun moveBy(dx: Float, dy: Float) {
    params.x += if (placement.onRight) -dx.toInt() else dx.toInt()
    params.y += dy.toInt()
    update()
  }

  /** Snaps to the nearer edge after a drag and remembers the spot for this orientation. */
  fun settle() {
    val (width, height, top, bottom) = screen()
    val size = dp(config.sizeDp())
    val left = if (placement.onRight) width - params.x - root.width else params.x
    val micLeft = if (placement.onRight) left + root.width - size else left
    placement = BubblePosition.snap(micLeft, params.y, size, width, height, top, bottom)
    config.savePlacement(isLandscape(), placement)
    arrangement = null
    applyPlacement()
    update()
  }

  private fun applyPlacement() {
    val (width, height, top, bottom) = screen()
    val size = dp(config.sizeDp())
    val (x, y) = BubblePosition.toWindow(placement, size, dp(6), width, height, top, bottom)
    params.gravity = Gravity.TOP or if (placement.onRight) Gravity.END else Gravity.START
    params.x = if (placement.onRight) width - x - size else x
    params.y = y
    root.gravity = if (placement.onRight) Gravity.END else Gravity.START
  }

  /** Puts the extra buttons on the side facing the middle of the screen. */
  private fun arrange(handsFree: Boolean, showMore: Boolean) {
    val key = "$handsFree/$showMore/${placement.onRight}/${config.size}"
    if (key == arrangement) return
    arrangement = key
    row.removeAllViews()
    val size = dp(config.sizeDp())
    val extras = buildList {
      if (handsFree) {
        add(cancel)
        add(confirm)
      }
      if (showMore) add(more)
    }
    val ordered = if (placement.onRight) extras + mic else listOf(mic) + extras.reversed()
    for (view in ordered) {
      val viewSize = if (view === mic) size else dp(Accessibility.MIN_TOUCH_DP)
      val margin = if (view === mic) dp(3) else 0
      row.addView(view, LinearLayout.LayoutParams(viewSize, viewSize).apply { setMargins(margin, margin, margin, margin) })
    }
  }

  private fun toggleMenu() {
    if (menuView != null) {
      dismissMenu()
      return
    }
    val items = menu.items()
    if (items.isEmpty()) return
    val list = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(4), dp(4), dp(4), dp(4))
      background = GradientDrawable().apply {
        cornerRadius = dp(14).toFloat()
        setColor(Color.argb(245, 32, 30, 28))
      }
      elevation = dp(8).toFloat()
    }
    for ((title, action) in items) {
      list.addView(
        TextView(context).apply {
          text = title
          setTextColor(Color.WHITE)
          textSize = 15f
          setPadding(dp(14), dp(11), dp(14), dp(11))
          minWidth = dp(200)
          minHeight = dp(Accessibility.MIN_TOUCH_DP)
          gravity = Gravity.CENTER_VERTICAL
          Accessibility.button(this)
          setOnClickListener {
            dismissMenu()
            action()
          }
        },
      )
    }
    // With command, the polish prompts and screen questions the menu can outgrow a landscape
    // screen: it scrolls instead of running off it.
    val root = ScrollView(context).apply {
      isVerticalScrollBarEnabled = true
      addView(list)
      setOnTouchListener { _, event ->
        if (event.actionMasked == MotionEvent.ACTION_OUTSIDE) dismissMenu()
        false
      }
    }
    val menuParams = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = params.gravity
      x = params.x + dp(config.sizeDp() + 12)
      y = params.y
      title = context.getString(R.string.undertone_bubble_menu_title)
    }
    try {
      windowManager.addView(root, menuParams)
      menuView = root
    } catch (_: Exception) {
    }
  }

  private fun dismissMenu() {
    val view = menuView ?: return
    menuView = null
    try {
      windowManager.removeView(view)
    } catch (_: Exception) {
    }
  }

  private fun update() {
    if (!attached) return
    try {
      windowManager.updateViewLayout(root, params)
    } catch (_: Exception) {
    }
  }

  private fun smallButton(text: String, description: String, onClick: () -> Unit): TextView =
    TextView(context).apply {
      this.text = text
      contentDescription = description
      gravity = Gravity.CENTER
      textSize = 16f
      setTextColor(Color.WHITE)
      // Drawn 34 dp across inside a 48 dp touch target.
      background = Accessibility.inset(
        GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(Color.argb(235, 32, 30, 28))
        },
        dp(7),
        dp(7),
      )
      elevation = dp(4).toFloat()
      setOnClickListener { onClick() }
      Accessibility.button(this)
    }

  private fun isLandscape(): Boolean = context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

  private data class Screen(val width: Int, val height: Int, val top: Int, val bottom: Int)

  private fun screen(): Screen {
    val metrics = windowManager.currentWindowMetrics
    val insets = metrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
    return Screen(metrics.bounds.width(), metrics.bounds.height(), insets.top + dp(8), insets.bottom + dp(96))
  }

  private fun formatElapsed(ms: Long): String {
    val seconds = ms / 1000
    return "%d:%02d".format(seconds / 60, seconds % 60)
  }
}
