package com.undertone.ime.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyboardModelTest {
  @Test
  fun shiftTypesOneCapitalThenTurnsOff() {
    val model = KeyboardModel()
    val q = Key.Char("q")
    assertEquals("q", model.output(q))
    model.tapShift(0)
    assertEquals("Q", model.output(q))
    model.afterChar()
    assertEquals("q", model.output(q))
  }

  @Test
  fun doubleTapLocksCaps() {
    val model = KeyboardModel()
    model.tapShift(0)
    model.tapShift(200)
    assertEquals(KeyboardModel.ShiftState.LOCKED, model.shift)
    model.afterChar()
    assertEquals(KeyboardModel.ShiftState.LOCKED, model.shift)
    model.tapShift(5_000)
    assertEquals(KeyboardModel.ShiftState.OFF, model.shift)
  }

  @Test
  fun slowSecondTapTurnsShiftOff() {
    val model = KeyboardModel()
    model.tapShift(0)
    model.tapShift(1_000)
    assertEquals(KeyboardModel.ShiftState.OFF, model.shift)
  }

  @Test
  fun autoCapitalisesAtSentenceStartButLeavesCapsLock() {
    val model = KeyboardModel()
    model.autoCapitalize(capsMode = 0x2000)
    assertEquals(KeyboardModel.ShiftState.ONCE, model.shift)
    model.autoCapitalize(capsMode = 0)
    assertEquals(KeyboardModel.ShiftState.OFF, model.shift)
    model.tapShift(0)
    model.tapShift(100)
    model.autoCapitalize(capsMode = 0)
    assertEquals(KeyboardModel.ShiftState.LOCKED, model.shift)
  }

  @Test
  fun symbolsAreNeverUppercasedAndClearShift() {
    val model = KeyboardModel()
    model.tapShift(0)
    model.switchTo(KeyboardModel.LayerId.SYMBOLS)
    assertEquals(KeyboardModel.ShiftState.OFF, model.shift)
    assertEquals("1", model.rows()[0].filterIsInstance<Key.Char>().first().value)
    model.autoCapitalize(0x2000)
    assertEquals(KeyboardModel.ShiftState.OFF, model.shift)
  }

  @Test
  fun everyLayerHasDeleteSpaceReturnAndTheNextKeyboardKey() {
    for (rows in listOf(KeyboardModel.LETTERS, KeyboardModel.SYMBOLS, KeyboardModel.MORE_SYMBOLS)) {
      val keys = rows.flatten()
      assertTrue(Key.Backspace in keys)
      assertTrue(Key.Space in keys)
      assertTrue(Key.Return in keys)
      assertTrue(Key.Globe in keys)
    }
    assertEquals(26, KeyboardModel.LETTERS.flatten().filterIsInstance<Key.Char>().count { it.value.length == 1 && it.value[0].isLetter() })
  }
}

class FieldPolicyTest {
  @Test
  fun textFieldsGetTheMicAndContext() {
    val policy = FieldPolicy.from(inputType = 0x1, imeOptions = FieldPolicy.IME_ACTION_SEND)
    assertTrue(policy.micAllowed)
    assertTrue(policy.contextAllowed)
    assertEquals(FieldPolicy.IME_ACTION_SEND, policy.returnAction)
    assertEquals("Send", policy.returnLabel)
  }

  @Test
  fun passwordFieldsGetNeither() {
    for (inputType in listOf(0x81, 0x91, 0xe1, 0x12)) {
      val policy = FieldPolicy.from(inputType, 0)
      assertFalse(policy.micAllowed)
      assertFalse(policy.contextAllowed)
    }
  }

  @Test
  fun incognitoFieldsKeepTheMicButShareNoContext() {
    val policy = FieldPolicy.from(0x1, FieldPolicy.IME_ACTION_GO or FieldPolicy.IME_FLAG_NO_PERSONALIZED_LEARNING)
    assertTrue(policy.incognito)
    assertTrue(policy.micAllowed)
    assertFalse(policy.contextAllowed)
    assertEquals("Go", policy.returnLabel)
    assertFalse(FieldPolicy.from(0x1, FieldPolicy.IME_ACTION_GO).incognito)
  }

  @Test
  fun numberFieldsStartOnDigitsWithoutTheMic() {
    for (inputType in listOf(0x2, 0x3, 0x4)) {
      val policy = FieldPolicy.from(inputType, 0)
      assertFalse(policy.micAllowed)
      assertEquals(KeyboardModel.LayerId.SYMBOLS, policy.initialLayer)
    }
  }

  @Test
  fun multiLineAndNoEnterActionTypeANewLine() {
    assertNull(FieldPolicy.from(0x1 or 0x20000, FieldPolicy.IME_ACTION_SEND).returnAction)
    assertNull(FieldPolicy.from(0x1, FieldPolicy.IME_ACTION_DONE or FieldPolicy.IME_FLAG_NO_ENTER_ACTION).returnAction)
    assertNull(FieldPolicy.from(0x1, FieldPolicy.IME_ACTION_UNSPECIFIED).returnAction)
    assertEquals("⏎", FieldPolicy.from(0x1, FieldPolicy.IME_ACTION_NONE).returnLabel)
  }

  @Test
  fun undoOnlyRightAfterTheCommitInTheSameField() {
    val record = CommitRecord(" see you soon.", "com.whatsapp/7")
    assertTrue(record.canUndo("com.whatsapp/7", " see you soon."))
    assertFalse(record.canUndo("com.whatsapp/7", "e you soon!"))
    assertFalse(record.canUndo("com.whatsapp/8", " see you soon."))
    assertFalse(CommitRecord("", "x").canUndo("x", ""))
  }

  @Test
  fun styleChipCyclesThroughEveryStyleAndBack() {
    var style: String? = null
    val seen = mutableListOf<String?>()
    repeat(4) {
      style = StyleChip.next(style)
      seen.add(style)
    }
    assertEquals(listOf("formal", "casual", "veryCasual", null), seen)
    assertEquals("App style", StyleChip.label(null))
    assertEquals("Very casual", StyleChip.label("veryCasual"))
  }
}
