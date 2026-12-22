package com.undertone.a11y.logic

/** Where the bubble sits: the edge it is snapped to and how far down the screen, as a fraction. */
data class BubblePlacement(val onRight: Boolean, val yFraction: Float) {
  fun encode(): String = "${if (onRight) "R" else "L"}:$yFraction"

  companion object {
    val DEFAULT = BubblePlacement(onRight = true, yFraction = 0.4f)

    fun decode(value: String?): BubblePlacement? {
      if (value == null) return null
      val parts = value.split(':')
      if (parts.size != 2) return null
      val y = parts[1].toFloatOrNull() ?: return null
      return when (parts[0]) {
        "R" -> BubblePlacement(true, y.coerceIn(0f, 1f))
        "L" -> BubblePlacement(false, y.coerceIn(0f, 1f))
        else -> null
      }
    }
  }
}

object BubblePosition {
  /**
   * Snaps a dropped bubble to the nearer side edge and keeps it clear of the status bar and the
   * bottom of the screen. Coordinates are the window's top-left corner, in px.
   */
  fun snap(x: Int, y: Int, size: Int, screenWidth: Int, screenHeight: Int, topInset: Int, bottomInset: Int): BubblePlacement {
    val centreX = x + size / 2
    val onRight = centreX > screenWidth / 2
    val usable = (screenHeight - topInset - bottomInset - size).coerceAtLeast(1)
    val clampedY = (y - topInset).coerceIn(0, usable)
    return BubblePlacement(onRight, clampedY.toFloat() / usable)
  }

  /** The window position for a placement on the current screen, in px. */
  fun toWindow(placement: BubblePlacement, size: Int, margin: Int, screenWidth: Int, screenHeight: Int, topInset: Int, bottomInset: Int): Pair<Int, Int> {
    val usable = (screenHeight - topInset - bottomInset - size).coerceAtLeast(1)
    val x = if (placement.onRight) screenWidth - size - margin else margin
    val y = topInset + (placement.yFraction.coerceIn(0f, 1f) * usable).toInt()
    return x to y
  }

  /** Positions are remembered separately for portrait and landscape. */
  fun key(landscape: Boolean): String = if (landscape) "bubble.position.landscape" else "bubble.position.portrait"
}
