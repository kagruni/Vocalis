package com.undertone.a11y.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FieldClassifierTest {
  private fun field(
    inputType: Int = FieldClassifier.TYPE_CLASS_TEXT,
    editable: Boolean = true,
    password: Boolean = false,
    packageName: String = "com.whatsapp",
    enabled: Boolean = true,
  ) = FieldSnapshot(packageName, "android.widget.EditText", editable, password, inputType, enabled)

  @Test
  fun plainTextIsDictatable() {
    assertEquals(FieldKind.TEXT, FieldClassifier.classify(field()))
    // Multi-line, auto-correct and other flags do not change the class.
    assertEquals(FieldKind.TEXT, FieldClassifier.classify(field(inputType = FieldClassifier.TYPE_CLASS_TEXT or 0x00020000 or 0x00008000)))
    // Some apps report no input type at all for editable nodes.
    assertEquals(FieldKind.TEXT, FieldClassifier.classify(field(inputType = 0)))
  }

  @Test
  fun passwordsAreSecretWhicheverWayTheyAreMarked() {
    assertEquals(FieldKind.SECRET, FieldClassifier.classify(field(password = true)))
    for (variation in listOf(0x80, 0x90, 0xe0)) {
      assertEquals(FieldKind.SECRET, FieldClassifier.classify(field(inputType = FieldClassifier.TYPE_CLASS_TEXT or variation)))
    }
    assertEquals(FieldKind.SECRET, FieldClassifier.classify(field(inputType = FieldClassifier.TYPE_CLASS_NUMBER or 0x10)))
  }

  @Test
  fun numbersPhonesAndDatesAreNumeric() {
    for (type in listOf(FieldClassifier.TYPE_CLASS_NUMBER, FieldClassifier.TYPE_CLASS_PHONE, FieldClassifier.TYPE_CLASS_DATETIME)) {
      assertEquals(FieldKind.NUMERIC, FieldClassifier.classify(field(inputType = type)))
    }
  }

  @Test
  fun disabledOrReadOnlyIsNotEditable() {
    assertEquals(FieldKind.NOT_EDITABLE, FieldClassifier.classify(field(editable = false)))
    assertEquals(FieldKind.NOT_EDITABLE, FieldClassifier.classify(field(enabled = false)))
  }

  private fun visibility(
    field: FieldSnapshot? = field(),
    busy: Boolean = false,
    enabled: Boolean = true,
    consented: Boolean = true,
    hidden: Set<String> = emptySet(),
    keyboard: Boolean? = true,
  ) = BubbleRules.visibility(field, busy, enabled, consented, hidden, "com.undertone.mobile", keyboard)

  @Test
  fun bubbleShowsOverAFocusedTextField() {
    assertEquals(BubbleVisibility.SHOW, visibility())
    // Unknown keyboard state does not hide it.
    assertEquals(BubbleVisibility.SHOW, visibility(keyboard = null))
  }

  @Test
  fun bubbleHidesForEveryReason() {
    assertEquals(BubbleVisibility.HIDDEN_NO_CONSENT, visibility(consented = false))
    assertEquals(BubbleVisibility.HIDDEN_TURNED_OFF, visibility(enabled = false))
    assertEquals(BubbleVisibility.HIDDEN_NO_FIELD, visibility(field = null))
    assertEquals(BubbleVisibility.HIDDEN_APP_ON_LIST, visibility(hidden = setOf("com.whatsapp")))
    assertEquals(BubbleVisibility.HIDDEN_OWN_APP, visibility(field = field(packageName = "com.undertone.mobile")))
    assertEquals(BubbleVisibility.HIDDEN_SECRET_FIELD, visibility(field = field(password = true)))
    assertEquals(BubbleVisibility.HIDDEN_NUMERIC_FIELD, visibility(field = field(inputType = FieldClassifier.TYPE_CLASS_PHONE)))
    assertEquals(BubbleVisibility.HIDDEN_KEYBOARD_CLOSED, visibility(keyboard = false))
  }

  @Test
  fun aDictationInProgressKeepsTheBubbleUpButNeverOverridesConsentOrTheSwitch() {
    assertEquals(BubbleVisibility.SHOW_BUSY, visibility(field = null, busy = true))
    assertEquals(BubbleVisibility.SHOW_BUSY, visibility(field = field(password = true), busy = true))
    assertEquals(BubbleVisibility.HIDDEN_TURNED_OFF, visibility(busy = true, enabled = false))
    assertEquals(BubbleVisibility.HIDDEN_NO_CONSENT, visibility(busy = true, consented = false))
    assertTrue(BubbleRules.isShown(BubbleVisibility.SHOW_BUSY))
    assertFalse(BubbleRules.isShown(BubbleVisibility.HIDDEN_NO_FIELD))
  }
}

class InsertionPlannerTest {
  private fun node(
    setText: Boolean = true,
    paste: Boolean = true,
    textUnknown: Boolean = false,
    webView: Boolean = false,
    max: Int = -1,
    length: Int = 10,
    packageName: String = "com.example",
    rich: Boolean = false,
  ) = NodeCapabilities(packageName, setText, paste, textUnknown, webView, max, length, rich)

  @Test
  fun prefersSettingTheTextThenPasteThenClipboard() {
    assertEquals(listOf(InsertionStrategy.SET_TEXT, InsertionStrategy.PASTE, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node()))
  }

  @Test
  fun pastesFirstInWebViews() {
    assertEquals(listOf(InsertionStrategy.PASTE, InsertionStrategy.SET_TEXT, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(webView = true)))
  }

  @Test
  fun neverReplacesTextItCannotSee() {
    assertEquals(listOf(InsertionStrategy.PASTE, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(textUnknown = true)))
  }

  @Test
  fun respectsTheFieldsLengthLimit() {
    assertEquals(listOf(InsertionStrategy.PASTE, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(max = 5, length = 10)))
    assertEquals(InsertionStrategy.SET_TEXT, InsertionPlanner.plan(node(max = 10, length = 10)).first())
  }

  @Test
  fun skipsActionsTheNodeDoesNotOffer() {
    assertEquals(listOf(InsertionStrategy.PASTE, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(setText = false)))
    assertEquals(listOf(InsertionStrategy.SET_TEXT, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(paste = false)))
    assertEquals(listOf(InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(setText = false, paste = false)))
  }

  @Test
  fun richTextIsOnlyEverPastedSoFormattingSurvives() {
    assertEquals(listOf(InsertionStrategy.PASTE, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(rich = true)))
    // Without paste it stays on the clipboard rather than flattening the field.
    assertEquals(listOf(InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(rich = true, paste = false)))
  }

  @Test
  fun formattingSpansCountSpellingAndComposingMarksDoNot() {
    fun span(name: String, flags: Int = 33) = RichText.Span(name, flags)
    assertFalse(RichText.hasFormatting(emptyList()))
    assertFalse(RichText.hasFormatting(listOf(span("android.text.style.SuggestionSpan"), span("android.text.style.SpellCheckSpan"))))
    // The keyboard's word in progress is underlined, but that is not formatting.
    assertFalse(RichText.hasFormatting(listOf(span("android.text.style.UnderlineSpan", 33 or RichText.SPAN_COMPOSING))))
    assertTrue(RichText.hasFormatting(listOf(span("android.text.style.StyleSpan"))))
    assertTrue(RichText.hasFormatting(listOf(span("android.view.accessibility.AccessibilityClickableSpan"))))
    assertTrue(RichText.hasFormatting(listOf(span("android.text.style.SuggestionSpan"), span("android.text.style.ForegroundColorSpan"))))
  }

  @Test
  fun setTextCountsAsAppliedOnlyOnceTheFieldChanged() {
    val before = "Hi"
    val expected = "Hi there"
    // The field updated at once, or after a frame.
    assertEquals(SetTextCheck.Verdict.APPLIED, SetTextCheck.verdict(before, expected, "Hi there", " there"))
    // Not yet: look again before pasting (pasting now would insert the words twice).
    assertEquals(SetTextCheck.Verdict.UNCHANGED, SetTextCheck.verdict(before, expected, "Hi", " there"))
    assertEquals(SetTextCheck.Verdict.UNCHANGED, SetTextCheck.verdict("", "there", null, "there"))
    // The app changed our text (autocorrect, a mention): applied, never pasted on top.
    assertEquals(SetTextCheck.Verdict.APPLIED, SetTextCheck.verdict(before, expected, "Hi their", " there"))
    // Re-checks happen within half a second, in increasing order.
    assertTrue(SetTextCheck.RECHECK_DELAYS_MS.zipWithNext().all { (a, b) -> a < b })
    assertTrue(SetTextCheck.RECHECK_DELAYS_MS.last() <= 500)
  }

  @Test
  fun perAppOverridesComeFirstButStillCheckCapabilities() {
    val overrides = mapOf("com.chat" to listOf(InsertionStrategy.PASTE, InsertionStrategy.SET_TEXT))
    assertEquals(
      listOf(InsertionStrategy.PASTE, InsertionStrategy.SET_TEXT, InsertionStrategy.CLIPBOARD),
      InsertionPlanner.plan(node(packageName = "com.chat"), overrides),
    )
    assertEquals(listOf(InsertionStrategy.SET_TEXT, InsertionStrategy.CLIPBOARD), InsertionPlanner.plan(node(packageName = "com.chat", paste = false), overrides))
  }
}

class MicPathPolicyTest {
  @Test
  fun bubbleTriesThePlansOrder() {
    assertEquals(listOf(MicPath.FOREGROUND_SERVICE, MicPath.IN_SERVICE, MicPath.TRAMPOLINE), MicPathPolicy.order(MicPathPolicy.AUTO, null))
  }

  @Test
  fun rememberedPathGoesFirst() {
    assertEquals(listOf(MicPath.IN_SERVICE, MicPath.FOREGROUND_SERVICE, MicPath.TRAMPOLINE), MicPathPolicy.order(MicPathPolicy.AUTO, MicPath.IN_SERVICE))
  }

  @Test
  fun aForcedChoiceBeatsTheRememberedOneButKeepsFallbacks() {
    assertEquals(listOf(MicPath.TRAMPOLINE, MicPath.FOREGROUND_SERVICE, MicPath.IN_SERVICE), MicPathPolicy.order("trampoline", MicPath.IN_SERVICE))
  }

  @Test
  fun unknownPreferenceMeansAuto() {
    assertEquals(MicPathPolicy.order(MicPathPolicy.AUTO, null), MicPathPolicy.order("nonsense", null))
  }

  @Test
  fun keyboardRecordsItselfAndNeverUsesTheTrampoline() {
    assertEquals(listOf(MicPath.IN_SERVICE, MicPath.FOREGROUND_SERVICE), MicPathPolicy.order(MicPathPolicy.AUTO, null, forKeyboard = true))
    assertEquals(listOf(MicPath.IN_SERVICE, MicPath.FOREGROUND_SERVICE), MicPathPolicy.order("trampoline", MicPath.TRAMPOLINE, forKeyboard = true))
  }

  @Test
  fun detectsASilencedMicrophone() {
    // Android says so.
    assertEquals(MicPathPolicy.AudioCheck.BLOCKED, MicPathPolicy.check(clientSilenced = true, writtenMs = 0, allZeroMs = 0, elapsedMs = 600))
    // At the first look only ~500 ms has been written, all of it zeros: that is enough evidence.
    assertEquals(MicPathPolicy.AudioCheck.BLOCKED, MicPathPolicy.check(clientSilenced = null, writtenMs = 500, allZeroMs = 500, elapsedMs = 600))
    assertEquals(MicPathPolicy.AudioCheck.BLOCKED, MicPathPolicy.check(clientSilenced = false, writtenMs = 400, allZeroMs = 400, elapsedMs = 600))
  }

  @Test
  fun anyRealAudioKeepsThePath() {
    assertEquals(MicPathPolicy.AudioCheck.HEARD, MicPathPolicy.check(clientSilenced = null, writtenMs = 500, allZeroMs = 0, elapsedMs = 600))
    // A quiet start that then hears something.
    assertEquals(MicPathPolicy.AudioCheck.HEARD, MicPathPolicy.check(clientSilenced = false, writtenMs = 300, allZeroMs = 200, elapsedMs = 600))
  }

  @Test
  fun tooLittleAudioMeansLookAgainThenGiveUp() {
    // A slow start: 200 ms written, all zeros, is not yet proof.
    assertEquals(MicPathPolicy.AudioCheck.UNDECIDED, MicPathPolicy.check(clientSilenced = null, writtenMs = 200, allZeroMs = 200, elapsedMs = 600))
    assertEquals(MicPathPolicy.AudioCheck.UNDECIDED, MicPathPolicy.check(clientSilenced = false, writtenMs = 0, allZeroMs = 0, elapsedMs = 600))
    assertEquals(MicPathPolicy.AudioCheck.HEARD, MicPathPolicy.check(clientSilenced = null, writtenMs = 0, allZeroMs = 0, elapsedMs = MicPathPolicy.GIVE_UP_MS))
  }

  @Test
  fun idsRoundTrip() {
    for (path in MicPath.values()) assertEquals(path, MicPath.fromId(path.id))
  }
}

class BubblePositionTest {
  @Test
  fun snapsToTheNearerEdge() {
    assertTrue(BubblePosition.snap(900, 500, 100, 1080, 2400, 80, 200).onRight)
    assertFalse(BubblePosition.snap(100, 500, 100, 1080, 2400, 80, 200).onRight)
  }

  @Test
  fun keepsClearOfTheTopAndBottom() {
    assertEquals(0f, BubblePosition.snap(0, -300, 100, 1080, 2400, 80, 200).yFraction)
    assertEquals(1f, BubblePosition.snap(0, 5000, 100, 1080, 2400, 80, 200).yFraction)
  }

  @Test
  fun roundTripsThroughTheWindowPosition() {
    val placement = BubblePlacement(onRight = true, yFraction = 0.5f)
    val (x, y) = BubblePosition.toWindow(placement, 100, 10, 1080, 2400, 80, 200)
    assertEquals(970, x)
    assertEquals(placement, BubblePosition.snap(x, y, 100, 1080, 2400, 80, 200))
  }

  @Test
  fun encodesPlacements() {
    val placement = BubblePlacement(false, 0.25f)
    assertEquals(placement, BubblePlacement.decode(placement.encode()))
    assertEquals(null, BubblePlacement.decode("garbage"))
    assertEquals(null, BubblePlacement.decode(null))
    assertEquals(1f, BubblePlacement.decode("R:7")!!.yFraction)
  }
}
