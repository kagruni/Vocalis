package com.undertone.activity.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoutingTest {
  @Test
  fun linksMatchTheAppsRoutes() {
    assertEquals("undertone://dictate", Links.DICTATE)
    assertEquals("undertone://write?shared=abc", Links.shared(ShareAction.POLISH, "abc"))
    assertEquals("undertone://ask?shared=abc", Links.shared(ShareAction.ASK, "abc"))
  }

  @Test
  fun aLaunchTokenWorksOnceAndNotForLong() {
    var clock = 1_000L
    var counter = 0
    val tokens = LaunchTokens(now = { clock }, newToken = { "t${++counter}" })
    val first = tokens.mint()
    assertEquals("undertone://dictate?launch=t1", Links.withLaunchToken(Links.DICTATE, first))
    assertEquals("undertone://write?source=clipboard&auto=1&launch=t1", Links.withLaunchToken(Links.POLISH_CLIPBOARD, first))
    assertTrue(tokens.consume(first))
    assertFalse("used once", tokens.consume(first))
    assertFalse("never minted", tokens.consume("forged"))
    assertFalse(tokens.consume(null))
    assertFalse(tokens.consume(""))
    val late = tokens.mint()
    clock += LaunchTokens.TTL_MS + 1
    assertFalse("expired", tokens.consume(late))
    repeat(LaunchTokens.MAX_TOKENS + 2) { tokens.mint() }
    assertFalse("the oldest are dropped", tokens.consume("t3"))
    assertTrue(tokens.consume("t${counter}"))
    assertTrue(Links.isOwn("undertone://meeting"))
    assertFalse(Links.isOwn("https://example.com"))
    assertFalse(Links.isOwn(null))
  }

  @Test
  fun theAliasNamesTheAction() {
    assertEquals(ShareAction.ASK, ShareAction.fromComponent("com.undertone.activity.ShareAsk"))
    assertEquals(ShareAction.POLISH, ShareAction.fromComponent("com.undertone.activity.SharePolish"))
    assertEquals(ShareAction.POLISH, ShareAction.fromComponent(null))
  }

  @Test
  fun picturesOnlyGoToAsk() {
    assertEquals(ShareDecision.Image, ShareRouting.decide(ShareAction.ASK, "image/png", hasText = false, hasStream = true))
    assertTrue(ShareRouting.decide(ShareAction.POLISH, "image/jpeg", hasText = false, hasStream = true) is ShareDecision.Refuse)
    assertEquals(ShareDecision.Text, ShareRouting.decide(ShareAction.POLISH, "text/plain", hasText = true, hasStream = false))
    assertEquals(ShareDecision.Text, ShareRouting.decide(ShareAction.ASK, null, hasText = true, hasStream = false))
    assertTrue(ShareRouting.decide(ShareAction.ASK, "application/pdf", hasText = false, hasStream = true) is ShareDecision.Refuse)
  }

  @Test
  fun picturesScaleDown() {
    assertEquals(1568 to 1176, ImageScale.target(4032, 3024))
    assertEquals(640 to 480, ImageScale.target(640, 480))
    assertEquals(1, ImageScale.sampleSize(3000, 2000))
    assertEquals(2, ImageScale.sampleSize(8000, 6000))
  }

  @Test
  fun sharedItemsAreTakenOnceAndExpire() {
    var clock = 0L
    val items = SharedItems<String>(now = { clock })
    items.put("a", "text")
    assertEquals("text", items.take("a"))
    assertNull(items.take("a"))
    items.put("b", "later")
    clock += SharedItems.TTL_MS + 1
    assertNull(items.take("b"))
    for (index in 1..6) items.put("i$index", "$index")
    assertNull(items.take("i1"))
    assertEquals("6", items.take("i6"))
  }
}
