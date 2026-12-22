package com.undertone.a11y

import android.content.Context
import android.content.SharedPreferences
import com.undertone.a11y.logic.BubblePlacement
import com.undertone.a11y.logic.BubblePosition
import com.undertone.a11y.logic.MicPath
import com.undertone.a11y.logic.MicPathPolicy
import org.json.JSONArray
import org.json.JSONObject

/**
 * The bubble's own settings, in SharedPreferences. They live natively (not in the app's
 * settings.json) because the bubble changes some of them itself ("Hide in this app") while the
 * app may not be running; the app reads and writes them through the module.
 */
class BubbleConfig(context: Context) {
  val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  data class HiddenApp(val packageName: String, val label: String)

  /** The version of the in-app disclosure the user accepted; 0 when they have not. */
  var consentVersion: Int
    get() = prefs.getInt(KEY_CONSENT_VERSION, 0)
    set(value) = prefs.edit().putInt(KEY_CONSENT_VERSION, value).putLong(KEY_CONSENT_AT, System.currentTimeMillis()).apply()

  val consentAt: Long
    get() = prefs.getLong(KEY_CONSENT_AT, 0)

  val consented: Boolean
    get() = consentVersion >= DISCLOSURE_VERSION

  /** The user's on/off switch for the bubble. The service stays dormant while off. */
  var enabled: Boolean
    get() = prefs.getBoolean(KEY_ENABLED, true)
    set(value) = prefs.edit().putBoolean(KEY_ENABLED, value).apply()

  var size: String
    get() = prefs.getString(KEY_SIZE, "medium") ?: "medium"
    set(value) = prefs.edit().putString(KEY_SIZE, if (value in SIZES) value else "medium").apply()

  var haptics: Boolean
    get() = prefs.getBoolean(KEY_HAPTICS, true)
    set(value) = prefs.edit().putBoolean(KEY_HAPTICS, value).apply()

  /** `auto` or a [MicPath] id. */
  var micPath: String
    get() = prefs.getString(KEY_MIC_PATH, MicPathPolicy.AUTO) ?: MicPathPolicy.AUTO
    set(value) = prefs.edit().putString(KEY_MIC_PATH, if (value == MicPathPolicy.AUTO || MicPath.fromId(value) != null) value else MicPathPolicy.AUTO).apply()

  /** The path that last produced real audio on this phone. */
  var rememberedMicPath: MicPath?
    get() = MicPath.fromId(prefs.getString(KEY_REMEMBERED_MIC_PATH, null))
    set(value) = prefs.edit().putString(KEY_REMEMBERED_MIC_PATH, value?.id).apply()

  /** What the last attempt on each path did, for the status screen and the S4 write-up. */
  fun recordMicAttempt(path: MicPath, result: String) {
    prefs.edit().putString("$KEY_MIC_ATTEMPT${path.id}", "${System.currentTimeMillis()}:$result").apply()
  }

  fun micAttempts(): Map<String, String> =
    MicPath.values().mapNotNull { path -> prefs.getString("$KEY_MIC_ATTEMPT${path.id}", null)?.let { path.id to it } }.toMap()

  var hiddenApps: List<HiddenApp>
    get() {
      val raw = prefs.getString(KEY_HIDDEN, null) ?: return emptyList()
      return try {
        val array = JSONArray(raw)
        (0 until array.length()).mapNotNull { index ->
          val item = array.optJSONObject(index) ?: return@mapNotNull null
          val packageName = item.optString("packageName").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
          HiddenApp(packageName, item.optString("label").ifEmpty { packageName })
        }
      } catch (_: Exception) {
        emptyList()
      }
    }
    set(value) {
      val array = JSONArray()
      value.distinctBy { it.packageName }.forEach { app ->
        array.put(JSONObject().put("packageName", app.packageName).put("label", app.label))
      }
      prefs.edit().putString(KEY_HIDDEN, array.toString()).apply()
    }

  val hiddenPackages: Set<String>
    get() = hiddenApps.map { it.packageName }.toSet()

  fun hide(packageName: String, label: String) {
    hiddenApps = hiddenApps.filter { it.packageName != packageName } + HiddenApp(packageName, label)
  }

  fun unhide(packageName: String) {
    hiddenApps = hiddenApps.filter { it.packageName != packageName }
  }

  fun placement(landscape: Boolean): BubblePlacement =
    BubblePlacement.decode(prefs.getString(BubblePosition.key(landscape), null)) ?: BubblePlacement.DEFAULT

  fun savePlacement(landscape: Boolean, placement: BubblePlacement) {
    prefs.edit().putString(BubblePosition.key(landscape), placement.encode()).apply()
  }

  /** Why the bubble is hidden or shown right now, written by the service for the status screen. */
  var lastVisibility: String
    get() = prefs.getString(KEY_LAST_VISIBILITY, "") ?: ""
    set(value) {
      if (value != lastVisibility) prefs.edit().putString(KEY_LAST_VISIBILITY, value).apply()
    }

  /** The saved polish prompts (id and name) for the menus, mirrored from the app's settings. */
  val polishPrompts: List<com.undertone.a11y.logic.PromptChoice>
    get() = com.undertone.a11y.logic.PromptChoice.parse(prefs.getString(KEY_POLISH_PROMPTS, null))

  fun setPolishPromptsJson(json: String) {
    prefs.edit().putString(KEY_POLISH_PROMPTS, json).apply()
  }

  fun sizeDp(): Int = when (size) {
    "small" -> 44
    "large" -> 64
    else -> 54
  }

  companion object {
    const val PREFS = "undertone.android"
    const val KEY_POLISH_PROMPTS = "polishPrompts"
    /** Raise when the disclosure text changes in a way that needs consent again. */
    const val DISCLOSURE_VERSION = 2
    val SIZES = setOf("small", "medium", "large")

    const val KEY_CONSENT_VERSION = "consent.version"
    const val KEY_CONSENT_AT = "consent.at"
    const val KEY_ENABLED = "bubble.enabled"
    const val KEY_SIZE = "bubble.size"
    const val KEY_HAPTICS = "haptics"
    const val KEY_MIC_PATH = "mic.path"
    const val KEY_REMEMBERED_MIC_PATH = "mic.remembered"
    const val KEY_MIC_ATTEMPT = "mic.attempt."
    const val KEY_HIDDEN = "bubble.hidden"
    const val KEY_LAST_VISIBILITY = "bubble.visibility"
  }
}
