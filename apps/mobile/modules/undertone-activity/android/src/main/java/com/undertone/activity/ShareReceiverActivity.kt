package com.undertone.activity

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.util.Log
import android.widget.Toast
import com.undertone.activity.logic.ImageScale
import com.undertone.activity.logic.Links
import com.undertone.activity.logic.ShareAction
import com.undertone.activity.logic.ShareDecision
import com.undertone.activity.logic.ShareRouting
import com.undertone.activity.logic.SharedItems
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

/**
 * The share target: "Polish with Undertone" for text and "Ask Undertone" for text or a
 * picture (two activity aliases of this class). It reads what was shared, keeps it in memory for
 * the app's screen, opens that screen and closes. Nothing is sent anywhere until the user acts on
 * it in the app.
 */
class ShareReceiverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      handle(intent)
    } catch (error: Exception) {
      Log.w(TAG, "Could not read the shared item", error)
      Toast.makeText(this, getString(R.string.undertone_share_unreadable), Toast.LENGTH_LONG).show()
    }
    finish()
  }

  private fun handle(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    val action = ShareAction.fromComponent(intent.component?.className)
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    @Suppress("DEPRECATION")
    val stream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
    when (val decision = ShareRouting.decide(action, intent.type, !text.isNullOrBlank(), stream != null)) {
      is ShareDecision.Refuse -> Toast.makeText(this, decision.message, Toast.LENGTH_LONG).show()
      ShareDecision.Text -> open(action, Shared(action.id, text!!.take(ShareRouting.MAX_TEXT_CHARS), null, null))
      ShareDecision.Image -> {
        val picture = readPicture(stream!!)
        if (picture == null) {
          Toast.makeText(this, getString(R.string.undertone_share_picture_failed), Toast.LENGTH_LONG).show()
          return
        }
        open(action, Shared(action.id, text, picture.first, picture.second))
      }
    }
  }

  private fun open(action: ShareAction, item: Shared) {
    val id = UUID.randomUUID().toString()
    ITEMS.put(id, item)
    startActivity(Launch.intent(this, Links.shared(action, id)))
  }

  /** The picture scaled for a model, as base64 JPEG, plus a cached file to show it. */
  private fun readPicture(uri: Uri): Pair<String, String>? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) } ?: return null
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val options = BitmapFactory.Options().apply { inSampleSize = ImageScale.sampleSize(bounds.outWidth, bounds.outHeight) }
    val decoded = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return null
    val (width, height) = ImageScale.target(decoded.width, decoded.height)
    val scaled = if (width == decoded.width && height == decoded.height) decoded else Bitmap.createScaledBitmap(decoded, width, height, true)
    val bytes = ByteArrayOutputStream().use { out ->
      scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
      out.toByteArray()
    }
    if (scaled !== decoded) scaled.recycle()
    decoded.recycle()
    val folder = File(cacheDir, "shared").apply { mkdirs() }
    // Only the newest few pictures are kept, for the screen that shows them.
    folder.listFiles()?.sortedBy { it.lastModified() }?.dropLast(3)?.forEach { it.delete() }
    val file = File(folder, "${UUID.randomUUID()}.jpg").apply { writeBytes(bytes) }
    return Base64.encodeToString(bytes, Base64.NO_WRAP) to "file://${file.absolutePath}"
  }

  data class Shared(val action: String, val text: String?, val imageBase64: String?, val imageUri: String?)

  companion object {
    private const val TAG = "UndertoneShare"
    val ITEMS = SharedItems<Shared>()
  }
}
