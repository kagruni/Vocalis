package com.undertone.activity

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android side of Undertone's other ways in: the widget's last transcript and what the share
 * target received. Live Activities are iOS only; their functions do nothing here (Android
 * recordings already show an ongoing notification).
 */
class UndertoneActivityModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  override fun definition() = ModuleDefinition {
    Name("UndertoneActivity")

    Events("onCommand")

    Function("showActivity") { _: Map<String, Any?> -> false }

    Function("endActivity") { }

    Function("setLastTranscript") { text: String?, createdAt: Double ->
      UndertoneWidgetProvider.setLastTranscript(context, text, createdAt.toLong())
    }

    Function("takePendingCommand") { null as String? }

    // A deep link opened by Undertone's own tile, widget or shortcut carries a one-time token.
    Function("consumeLaunchToken") { token: String -> TrustedLaunchActivity.TOKENS.consume(token) }

    Function("takeSharedItem") { id: String ->
      val item = ShareReceiverActivity.ITEMS.take(id)
      if (item == null) {
        null
      } else {
        mapOf(
          "action" to item.action,
          "text" to item.text,
          "image" to item.imageBase64?.let { mapOf("mediaType" to "image/jpeg", "base64" to it) },
          "imageUri" to item.imageUri,
          "receivedAt" to System.currentTimeMillis().toDouble(),
        )
      }
    }
  }
}
