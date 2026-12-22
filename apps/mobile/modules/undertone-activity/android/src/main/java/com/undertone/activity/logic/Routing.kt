package com.undertone.activity.logic

/**
 * Where the other ways in (Quick Settings tiles, the widget, app shortcuts, the share target)
 * open the app: deep links Expo Router serves (src/app/dictate.tsx, meeting.tsx, write.tsx,
 * ask.tsx, (tabs)/history.tsx). Pure Kotlin so it runs under JUnit.
 */
object Links {
  const val SCHEME = "undertone"
  const val DICTATE = "$SCHEME://dictate"
  const val MEETING = "$SCHEME://meeting"
  const val HISTORY = "$SCHEME://history"
  const val POLISH_CLIPBOARD = "$SCHEME://write?source=clipboard&auto=1"

  fun shared(action: ShareAction, id: String): String = when (action) {
    ShareAction.POLISH -> "$SCHEME://write?shared=$id"
    ShareAction.ASK -> "$SCHEME://ask?shared=$id"
  }

  /** Whether [link] is one of the app's own deep links. */
  fun isOwn(link: String?): Boolean = link != null && link.startsWith("$SCHEME://")

  /** [link] carrying a launch token (`launch=…`), which the screen it opens checks once. */
  fun withLaunchToken(link: String, token: String): String =
    link + (if ('?' in link) "&" else "?") + "launch=" + token
}

/**
 * One-time tokens that mark a deep link as opened from Undertone's own tile, widget or app
 * shortcut, so the screen may act on it straight away (start recording, send the clipboard to
 * the model). Any app can open `undertone://dictate`; only Undertone's own surfaces reach
 * `TrustedLaunchActivity` (not exported), which mints a token and adds it to the link. A link
 * without a valid token asks first. Tokens live in the app's process, are used once, and expire.
 */
class LaunchTokens(
  private val now: () -> Long = System::currentTimeMillis,
  private val newToken: () -> String = { java.util.UUID.randomUUID().toString() },
) {
  private val tokens = LinkedHashMap<String, Long>()

  @Synchronized
  fun mint(): String {
    prune()
    val token = newToken()
    tokens[token] = now()
    while (tokens.size > MAX_TOKENS) tokens.remove(tokens.keys.first())
    return token
  }

  /** True once for a token [mint] gave out less than [TTL_MS] ago; false for anything else. */
  @Synchronized
  fun consume(token: String?): Boolean {
    prune()
    if (token.isNullOrEmpty()) return false
    return tokens.remove(token) != null
  }

  private fun prune() {
    val cutoff = now() - TTL_MS
    tokens.entries.removeAll { it.value < cutoff }
  }

  companion object {
    /** Long enough for a cold start of the app on a slow phone. */
    const val TTL_MS = 2 * 60_000L
    const val MAX_TOKENS = 8
  }
}

/** The two share targets: "Polish with Undertone" (text) and "Ask Undertone" (text or a picture). */
enum class ShareAction(val id: String) {
  POLISH("polish"),
  ASK("ask");

  companion object {
    /** From the activity alias the share sheet started (its class name ends in `Polish` or `Ask`). */
    fun fromComponent(className: String?): ShareAction = if (className?.endsWith("Ask") == true) ASK else POLISH
  }
}

/** What to do with one share. */
sealed class ShareDecision {
  object Text : ShareDecision()
  object Image : ShareDecision()
  data class Refuse(val message: String) : ShareDecision()
}

object ShareRouting {
  /** Shared text longer than this is cut (a document, not a message; polish refuses past 3,000 words anyway). */
  const val MAX_TEXT_CHARS = 40_000

  fun decide(action: ShareAction, mimeType: String?, hasText: Boolean, hasStream: Boolean): ShareDecision {
    val type = mimeType?.lowercase() ?: ""
    return when {
      type.startsWith("image/") && hasStream ->
        if (action == ShareAction.ASK) ShareDecision.Image else ShareDecision.Refuse("Polish works on text. Share the picture with “Ask Undertone” instead.")
      hasText -> ShareDecision.Text
      else -> ShareDecision.Refuse("Undertone can't use what was shared.")
    }
  }
}

/** Scaling a shared picture before it goes to a model, keeping its aspect ratio; never scales up. */
object ImageScale {
  const val MAX_EDGE = 1568

  fun target(width: Int, height: Int, maxEdge: Int = MAX_EDGE): Pair<Int, Int> {
    if (width <= 0 || height <= 0) return 0 to 0
    val edge = maxOf(width, height)
    if (edge <= maxEdge) return width to height
    val scale = maxEdge.toDouble() / edge
    return maxOf(1, Math.round(width * scale).toInt()) to maxOf(1, Math.round(height * scale).toInt())
  }

  /** The power-of-two `inSampleSize` that decodes no smaller than twice the target, to save memory. */
  fun sampleSize(width: Int, height: Int, maxEdge: Int = MAX_EDGE): Int {
    var sample = 1
    while (maxOf(width, height) / (sample * 2) >= maxEdge * 2) sample *= 2
    return sample
  }
}

/**
 * What was shared, held until the app's screen takes it (once), for at most [TTL_MS]. Lives in
 * the app's process, which the share activity and the app share.
 */
class SharedItems<T>(private val now: () -> Long = System::currentTimeMillis) {
  private data class Entry<T>(val value: T, val at: Long)
  private val items = LinkedHashMap<String, Entry<T>>()

  @Synchronized
  fun put(id: String, value: T) {
    prune()
    items[id] = Entry(value, now())
    while (items.size > MAX_ITEMS) items.remove(items.keys.first())
  }

  /** The item, removed; null when unknown or expired. */
  @Synchronized
  fun take(id: String): T? {
    prune()
    return items.remove(id)?.value
  }

  private fun prune() {
    val cutoff = now() - TTL_MS
    items.entries.removeAll { it.value.at < cutoff }
  }

  companion object {
    const val TTL_MS = 10 * 60_000L
    const val MAX_ITEMS = 4
  }
}
