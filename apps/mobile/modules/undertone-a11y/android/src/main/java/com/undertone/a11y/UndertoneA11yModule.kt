package com.undertone.a11y

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/**
 * The app's view of the bubble: its status and settings, the disclosure consent, and the way back
 * for dictations the bubble or keyboard handed to JavaScript (`deliverDictation`, `failDictation`).
 */
class UndertoneA11yModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  private val config: BubbleConfig
    get() = BubbleConfig(context)

  override fun definition() = ModuleDefinition {
    Name("UndertoneA11y")

    Events("onCancelDictation", "onStatusChange")

    OnCreate { current = WeakReference(this@UndertoneA11yModule) }

    OnDestroy { if (current?.get() === this@UndertoneA11yModule) current = null }

    Function("getStatus") { status(context) }

    Function("recordConsent") { version: Int ->
      config.consentVersion = version
      config.enabled = true
      emitStatusChange()
      status(context)
    }

    /** Withdraws consent: the service goes dormant until the disclosure is accepted again. */
    Function("withdrawConsent") {
      config.consentVersion = 0
      emitStatusChange()
      status(context)
    }

    Function("setEnabled") { enabled: Boolean ->
      config.enabled = enabled
      emitStatusChange()
      status(context)
    }

    Function("setSize") { size: String ->
      config.size = size
      status(context)
    }

    Function("setMicPath") { path: String ->
      config.micPath = path
      status(context)
    }

    Function("setHaptics") { enabled: Boolean -> config.haptics = enabled }

    /** The saved polish prompts (`[{id, name}]` JSON) the bubble's and keyboard's menus list. */
    Function("setPolishPrompts") { json: String -> config.setPolishPromptsJson(json) }

    Function("hideApp") { packageName: String, label: String ->
      config.hide(packageName, label)
      status(context)
    }

    Function("unhideApp") { packageName: String ->
      config.unhide(packageName)
      status(context)
    }

    /**
     * Opens Android's accessibility settings. The per-service details screen is not public API, so
     * this opens the list and asks Settings to highlight the bubble's entry (honoured by AOSP-based
     * Settings apps; ignored elsewhere).
     */
    Function("openAccessibilitySettings") {
      val key = ComponentName(context, UndertoneAccessibilityService::class.java).flattenToString()
      val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        .putExtra(":settings:fragment_args_key", key)
        .putExtra(":settings:show_fragment_args", android.os.Bundle().apply { putString(":settings:fragment_args_key", key) })
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    Function("openNotificationSettings") {
      context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }

    AsyncFunction("requestNotificationPermissionAsync") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.POST_NOTIFICATIONS)
    }

    /** The finished text for a bubble or keyboard dictation. Resolves to `pasted`, `copied` or `cancelled`. */
    AsyncFunction("deliverDictation") { id: String, text: String, promise: Promise ->
      DictationBridge.deliver(id, text) { result -> promise.resolve(result) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("failDictation") { id: String, message: String, notice: Boolean ->
      DictationBridge.fail(id, message, notice)
    }.runOnQueue(Queues.MAIN)

    Function("isDictationPending") { id: String -> DictationBridge.isPending(id) }
  }

  companion object {
    @Volatile private var current: WeakReference<UndertoneA11yModule>? = null

    fun emitCancel(id: String) {
      current?.get()?.sendEvent("onCancelDictation", mapOf("id" to id))
    }

    fun emitStatusChange() {
      val module = current?.get() ?: return
      val context = module.appContext.reactContext ?: return
      module.sendEvent("onStatusChange", status(context))
    }

    fun status(context: Context): Map<String, Any?> {
      val config = BubbleConfig(context)
      val component = ComponentName(context, UndertoneAccessibilityService::class.java)
      return mapOf(
        "serviceDeclared" to serviceDeclared(context, component),
        "serviceEnabled" to serviceEnabled(context, component),
        "serviceRunning" to UndertoneAccessibilityService.running,
        "consented" to config.consented,
        "consentVersion" to config.consentVersion,
        "consentAt" to config.consentAt.toDouble(),
        "disclosureVersion" to BubbleConfig.DISCLOSURE_VERSION,
        "enabled" to config.enabled,
        "size" to config.size,
        "haptics" to config.haptics,
        "micPath" to config.micPath,
        "rememberedMicPath" to config.rememberedMicPath?.id,
        "micAttempts" to config.micAttempts(),
        "hiddenApps" to config.hiddenApps.map { mapOf("packageName" to it.packageName, "label" to it.label) },
        "visibility" to UndertoneAccessibilityService.visibilityReason(config),
        "sdkInt" to Build.VERSION.SDK_INT,
        "notificationsAllowed" to (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED),
      )
    }

    /** False in a build made with the bubble off (the service is removed from the manifest). */
    private fun serviceDeclared(context: Context, component: ComponentName): Boolean = try {
      context.packageManager.getServiceInfo(component, PackageManager.MATCH_DISABLED_COMPONENTS)
      true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }

    private fun serviceEnabled(context: Context, component: ComponentName): Boolean {
      val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
      return enabled.split(':').any { ComponentName.unflattenFromString(it) == component }
    }
  }
}
