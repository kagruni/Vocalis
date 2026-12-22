package com.undertone.ime

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The app's view of the Undertone Keyboard: whether it is turned on and chosen, and the way there. */
class UndertoneImeModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  override fun definition() = ModuleDefinition {
    Name("UndertoneIme")

    Function("getStatus") {
      val component = ComponentName(context, UndertoneKeyboardService::class.java)
      val manager = context.getSystemService(InputMethodManager::class.java)
      val enabled = manager?.enabledInputMethodList?.any { it.component == component } == true
      val current = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
      mapOf(
        "enabled" to enabled,
        "selected" to (current != null && ComponentName.unflattenFromString(current) == component),
      )
    }

    /** Settings → Keyboards, where the user turns the keyboard on. */
    Function("openSettings") {
      context.startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** The system keyboard picker, to switch to the Undertone Keyboard once it is on. */
    AsyncFunction("showPicker") {
      context.getSystemService(InputMethodManager::class.java)?.showInputMethodPicker()
    }.runOnQueue(Queues.MAIN)
  }
}
