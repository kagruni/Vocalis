package com.undertone.a11y

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import android.view.animation.LinearInterpolator
import com.undertone.a11y.logic.GestureMachine
import kotlin.math.min

/**
 * The round microphone control drawn by hand, so the bubble and the keyboard's mic key look the
 * same without any image assets: a mic glyph at rest, a level ring while recording, a spinner
 * while processing, and a check or an exclamation mark for the outcome.
 */
class MicButtonView(context: Context) : View(context) {
  enum class Look { IDLE, RECORDING, PROCESSING, DONE, NOTICE, ERROR }

  var look: Look = Look.IDLE
    set(value) {
      if (field == value) return
      field = value
      if (value == Look.PROCESSING) spinner.start() else spinner.cancel()
      invalidate()
    }

  /** 0..1 microphone level while recording. */
  var level: Float = 0f
    set(value) {
      field = value
      if (look == Look.RECORDING) invalidate()
    }

  private val density = resources.displayMetrics.density
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val glyph = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val path = Path()
  private val oval = RectF()
  private var sweep = 0f
  private val spinner = ValueAnimator.ofFloat(0f, 360f).apply {
    duration = 900
    repeatCount = ValueAnimator.INFINITE
    interpolator = LinearInterpolator()
    addUpdateListener {
      sweep = it.animatedValue as Float
      invalidate()
    }
  }

  init {
    contentDescription = context.getString(R.string.undertone_mic_description)
    elevation = 6 * density
  }

  fun show(state: GestureMachine.State) {
    look = when (state) {
      is GestureMachine.State.Starting, is GestureMachine.State.Recording -> Look.RECORDING
      GestureMachine.State.Processing -> Look.PROCESSING
      is GestureMachine.State.Showing -> when (state.outcome) {
        is GestureMachine.Outcome.Inserted, is GestureMachine.Outcome.Copied -> Look.DONE
        is GestureMachine.Outcome.Notice -> Look.NOTICE
        is GestureMachine.Outcome.Failed -> Look.ERROR
      }
      else -> Look.IDLE
    }
    contentDescription = when (look) {
      Look.IDLE -> context.getString(R.string.undertone_mic_idle)
      Look.RECORDING -> context.getString(R.string.undertone_mic_recording)
      Look.PROCESSING -> context.getString(R.string.undertone_mic_processing)
      Look.DONE -> context.getString(R.string.undertone_mic_done)
      Look.NOTICE, Look.ERROR -> context.getString(R.string.undertone_mic_failed)
    }
  }

  override fun onDetachedFromWindow() {
    spinner.cancel()
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    val size = min(width, height).toFloat()
    val cx = width / 2f
    val cy = height / 2f
    val radius = size / 2f - 3 * density

    fill.color = when (look) {
      Look.RECORDING -> RECORDING
      Look.ERROR -> ERROR
      Look.NOTICE -> MUTED
      else -> ACCENT
    }
    canvas.drawCircle(cx, cy, radius, fill)

    when (look) {
      Look.RECORDING -> {
        ring.color = Color.argb(150, 255, 255, 255)
        ring.strokeWidth = 2 * density + level.coerceIn(0f, 1f) * 10 * density
        canvas.drawCircle(cx, cy, radius - ring.strokeWidth / 2, ring)
        drawStop(canvas, cx, cy, radius)
      }
      Look.PROCESSING -> {
        ring.color = Color.WHITE
        ring.strokeWidth = 2.5f * density
        val inset = radius * 0.45f
        oval.set(cx - inset, cy - inset, cx + inset, cy + inset)
        canvas.drawArc(oval, sweep, 270f, false, ring)
      }
      Look.DONE -> drawCheck(canvas, cx, cy, radius)
      Look.NOTICE, Look.ERROR -> drawExclamation(canvas, cx, cy, radius)
      Look.IDLE -> drawMic(canvas, cx, cy, radius)
    }
  }

  private fun drawMic(canvas: Canvas, cx: Float, cy: Float, radius: Float) {
    val unit = radius / 10f
    glyph.strokeWidth = 1.6f * unit
    glyph.style = Paint.Style.FILL
    oval.set(cx - 2.2f * unit, cy - 5.2f * unit, cx + 2.2f * unit, cy + 1.6f * unit)
    canvas.drawRoundRect(oval, 2.2f * unit, 2.2f * unit, glyph)
    glyph.style = Paint.Style.STROKE
    oval.set(cx - 4f * unit, cy - 3.4f * unit, cx + 4f * unit, cy + 3.4f * unit)
    canvas.drawArc(oval, 0f, 180f, false, glyph)
    canvas.drawLine(cx, cy + 3.4f * unit, cx, cy + 5.6f * unit, glyph)
  }

  private fun drawStop(canvas: Canvas, cx: Float, cy: Float, radius: Float) {
    val half = radius * 0.24f
    glyph.style = Paint.Style.FILL
    oval.set(cx - half, cy - half, cx + half, cy + half)
    canvas.drawRoundRect(oval, half * 0.3f, half * 0.3f, glyph)
  }

  private fun drawCheck(canvas: Canvas, cx: Float, cy: Float, radius: Float) {
    val unit = radius / 10f
    glyph.style = Paint.Style.STROKE
    glyph.strokeWidth = 1.8f * unit
    path.reset()
    path.moveTo(cx - 4f * unit, cy)
    path.lineTo(cx - 1f * unit, cy + 3f * unit)
    path.lineTo(cx + 4.5f * unit, cy - 3.5f * unit)
    canvas.drawPath(path, glyph)
  }

  private fun drawExclamation(canvas: Canvas, cx: Float, cy: Float, radius: Float) {
    val unit = radius / 10f
    glyph.style = Paint.Style.STROKE
    glyph.strokeWidth = 1.8f * unit
    canvas.drawLine(cx, cy - 4.5f * unit, cx, cy + 1f * unit, glyph)
    glyph.style = Paint.Style.FILL
    canvas.drawCircle(cx, cy + 4f * unit, 1.1f * unit, glyph)
  }

  companion object {
    /** The app icon's terracotta, so the bubble reads as Undertone's. */
    val ACCENT = Color.rgb(0xC2, 0x50, 0x1D)
    val RECORDING = Color.rgb(0xB3, 0x26, 0x1E)
    val ERROR = Color.rgb(0x8E, 0x1F, 0x1A)
    val MUTED = Color.rgb(0x6B, 0x66, 0x5E)
  }
}
