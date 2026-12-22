package com.undertone.activity

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.undertone.activity.logic.LaunchTokens
import com.undertone.activity.logic.Links

/** Opening the app at one of its deep links, from a tile, the widget or the share activity. */
object Launch {
  /** Any app could send this one; the screen it opens asks before acting. */
  fun intent(context: Context, link: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(link))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

  /**
   * The same link through [TrustedLaunchActivity], which only Undertone can start (it is not
   * exported), so the screen acts on it without asking: for the tiles, the widget and the app
   * shortcuts.
   */
  fun trustedIntent(context: Context, link: String): Intent =
    Intent(context, TrustedLaunchActivity::class.java)
      .setData(Uri.parse(link))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  fun pendingIntent(context: Context, link: String, requestCode: Int): PendingIntent =
    PendingIntent.getActivity(context, requestCode, trustedIntent(context, link), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}

/**
 * Undertone's own tiles, widget and app shortcuts open the app through here: it adds a one-time
 * launch token to the link ([LaunchTokens]) and opens the app at it. Not exported, so other apps
 * cannot start it; a link they open has no token, and the app asks before recording or sending
 * anything to a model.
 */
class TrustedLaunchActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val link = intent?.dataString
    if (Links.isOwn(link)) {
      startActivity(Launch.intent(this, Links.withLaunchToken(link!!, TOKENS.mint())))
    }
    finish()
  }

  companion object {
    val TOKENS = LaunchTokens()
  }
}
