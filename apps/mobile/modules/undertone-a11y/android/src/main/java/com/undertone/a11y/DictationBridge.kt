package com.undertone.a11y

import android.app.Application
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * Hands a finished recording to the app's JavaScript, which transcribes it, cleans it up with the
 * shared `@undertone/core` code and saves it to History, exactly like an in-app dictation. The
 * JavaScript answers through the module (`deliverDictation` / `failDictation`).
 *
 * The bubble and the keyboard run in the app's process, so this starts the React instance in
 * the background when the app is not open and runs a headless JS task in it
 * (`UndertoneDictation`, registered in the app's entry file). When the app is open the task runs
 * in the existing instance. Everything here runs on the main thread.
 */
object DictationBridge {
  const val TASK = "UndertoneDictation"
  /** Longer than the JS side's own 60 s processing limit, so the JS error normally wins. */
  private const val TIMEOUT_MS = 75_000L
  private const val TAG = "UndertoneBridge"

  data class Request(
    val id: String,
    /** `bubble` or `keyboard`. */
    val source: String,
    val audioUri: String,
    val sampleRate: Int,
    val durationMs: Long,
    val interruption: String?,
    val packageName: String?,
    val appLabel: String?,
    /** Null in secret and incognito fields. */
    val textBeforeCursor: String?,
    /** See [DictationEngine.FieldContext.incognito]. */
    val incognito: Boolean,
    /** A style chosen for this one dictation (the keyboard's style chip), or null for the app's. */
    val styleOverride: String?,
    /**
     * `dictation`; `command` (the recording is an instruction for [selection]); `polish` (no
     * recording: rewrite [text] with prompt [promptId]); or `lens` (the recording is a question
     * about the screenshot in [imageBase64]).
     */
    val mode: String = "dictation",
    /** Command mode: the selected text, or null to write something new. */
    val selection: String? = null,
    /** Polish: the text to rewrite. */
    val text: String? = null,
    val promptId: String? = null,
    /** A question about the screen: the screenshot, JPEG, base64. */
    val imageBase64: String? = null,
  )

  interface Receiver {
    /** Insert or copy [text], then call [done] with how it was delivered (`pasted` or `copied`). */
    fun deliver(request: Request, text: String, done: (String) -> Unit)
    fun fail(request: Request, message: String, notice: Boolean)
  }

  private class Pending(val request: Request, val receiver: Receiver, val timeout: Runnable)

  private val main = Handler(Looper.getMainLooper())
  private val pending = HashMap<String, Pending>()
  /**
   * Requests this side stopped waiting for. Their text, if it still comes, goes to the clipboard
   * with a message so it is not lost. A cancelled request is not here: its text is dropped.
   */
  private val timedOut = LinkedHashSet<String>()
  private var appContext: Context? = null

  fun submit(context: Context, request: Request, receiver: Receiver) {
    appContext = context.applicationContext
    val timeout = Runnable {
      val entry = pending.remove(request.id) ?: return@Runnable
      timedOut.add(request.id)
      while (timedOut.size > 20) timedOut.remove(timedOut.first())
      // The JavaScript did not answer at all (its own limit is shorter): it may not have
      // started, so there may be nothing in History to retry.
      entry.receiver.fail(request, context.getString(R.string.undertone_dictation_timeout), false)
    }
    pending[request.id] = Pending(request, receiver, timeout)
    main.postDelayed(timeout, TIMEOUT_MS)
    try {
      startTask(context.applicationContext, request)
    } catch (error: Exception) {
      Log.e(TAG, "Could not start the dictation task", error)
      main.removeCallbacks(timeout)
      pending.remove(request.id)
      receiver.fail(request, context.getString(R.string.undertone_processing_not_started, error.message ?: error.javaClass.simpleName), false)
    }
  }

  /** The user cancelled while processing: forget the request and tell the JavaScript to stop. */
  fun cancel(id: String) {
    val entry = pending.remove(id) ?: return
    main.removeCallbacks(entry.timeout)
    UndertoneA11yModule.emitCancel(id)
  }

  /** From JavaScript: the finished text. Calls [done] with `pasted`, `copied`, or `cancelled`. */
  fun deliver(id: String, text: String, done: (String) -> Unit) {
    val entry = pending.remove(id)
    if (entry == null) {
      val context = appContext
      if (timedOut.remove(id) && context != null) {
        // Too late for the field: keep the words, and say where they are.
        Clipboard.copy(context, text)
        Toast.makeText(context, context.getString(R.string.undertone_dictation_late), Toast.LENGTH_LONG).show()
        done("copied")
      } else {
        // Cancelled by the user, or from before the process restarted.
        done("cancelled")
      }
      return
    }
    main.removeCallbacks(entry.timeout)
    entry.receiver.deliver(entry.request, text, done)
  }

  fun fail(id: String, message: String, notice: Boolean) {
    val entry = pending.remove(id) ?: return
    main.removeCallbacks(entry.timeout)
    entry.receiver.fail(entry.request, message, notice)
  }

  fun isPending(id: String): Boolean = pending.containsKey(id)

  private fun startTask(context: Context, request: Request) {
    val application = context as? Application ?: throw IllegalStateException("no application context")
    val host = (application as? ReactApplication)?.reactHost ?: throw IllegalStateException("the app has no React host")
    val launch = { reactContext: ReactContext ->
      val data = Arguments.createMap().apply {
        putString("id", request.id)
        putString("source", request.source)
        putString("audioUri", request.audioUri)
        putInt("sampleRate", request.sampleRate)
        putDouble("durationMs", request.durationMs.toDouble())
        putString("interruption", request.interruption)
        putString("packageName", request.packageName)
        putString("appLabel", request.appLabel)
        putString("textBeforeCursor", request.textBeforeCursor)
        putBoolean("incognito", request.incognito)
        putString("styleOverride", request.styleOverride)
        putString("mode", request.mode)
        putString("selection", request.selection)
        putString("text", request.text)
        putString("promptId", request.promptId)
        putString("imageBase64", request.imageBase64)
      }
      main.post {
        HeadlessJsTaskContext.getInstance(reactContext).startTask(HeadlessJsTaskConfig(TASK, data, TIMEOUT_MS, true))
      }
    }
    val current = host.currentReactContext
    if (current != null) {
      launch(current)
    } else {
      host.addReactInstanceEventListener(
        object : ReactInstanceEventListener {
          override fun onReactContextInitialized(context: ReactContext) {
            host.removeReactInstanceEventListener(this)
            launch(context)
          }
        },
      )
      host.start()
    }
  }
}
