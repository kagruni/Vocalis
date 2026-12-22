package com.undertone.activity

import android.annotation.SuppressLint
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.undertone.activity.logic.Links

/**
 * Quick Settings tiles: Dictate opens Undertone and starts recording; Meeting notes
 * opens the meeting screen. A tile cannot record by itself: Android only lets the app start the
 * microphone from the front, so it opens the app (collapsing the shade).
 */
abstract class LinkTileService(private val link: String, private val requestCode: Int) : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      updateTile()
    }
  }

  @SuppressLint("StartActivityAndCollapseDeprecated")
  override fun onClick() {
    super.onClick()
    val open = {
      if (Build.VERSION.SDK_INT >= 34) {
        startActivityAndCollapse(Launch.pendingIntent(this, link, requestCode))
      } else {
        @Suppress("DEPRECATION")
        startActivityAndCollapse(Launch.trustedIntent(this, link))
      }
    }
    // On the lock screen, unlock first: dictation copies text, which needs the phone unlocked.
    if (isLocked) unlockAndRun(open) else open()
  }
}

class DictateTileService : LinkTileService(Links.DICTATE, 41)

class MeetingTileService : LinkTileService(Links.MEETING, 42)
