package com.undertone.a11y.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WritingTargetTest {
  @Test
  fun selectionIsReadInEitherOrderAndClamped() {
    assertEquals("world", WritingTarget.selection("hello world", 6, 11))
    assertEquals("world", WritingTarget.selection("hello world", 11, 6))
    assertEquals("world", WritingTarget.selection("hello world", 6, 99))
    assertNull(WritingTarget.selection("hello world", 3, 3))
    assertNull(WritingTarget.selection("hello world", 5, 6))
    assertNull(WritingTarget.selection("hello", -1, -1))
    assertNull(WritingTarget.selection(null, 0, 2))
  }

  @Test
  fun polishUsesTheSelectionElseTheWholeField() {
    assertEquals(WritingTarget.Polish.Ready(WritingTarget("world", replaceAll = false)), WritingTarget.forPolish("hello world", "world"))
    assertEquals(WritingTarget.Polish.Ready(WritingTarget("hello world", replaceAll = true)), WritingTarget.forPolish("hello world", null))
    assertEquals(WritingTarget.Polish.Empty, WritingTarget.forPolish("   ", null))
    assertEquals(WritingTarget.Polish.Empty, WritingTarget.forPolish(null, " "))
  }

  @Test
  fun polishRefusesMoreThanItCanReadRatherThanCutting() {
    val max = WritingTarget.MAX_CHARS
    // A field over the limit is refused, never polished in part and replaced whole.
    assertEquals(WritingTarget.Polish.TooLong, WritingTarget.forPolish("x".repeat(max + 1), null))
    // The keyboard reads only part of a long field and says so.
    assertEquals(WritingTarget.Polish.TooLong, WritingTarget.forPolish(null, null, fieldTooLong = true))
    assertEquals(WritingTarget.Polish.TooLong, WritingTarget.forPolish("x".repeat(10), null, fieldTooLong = true))
    // The same for a selection.
    assertEquals(WritingTarget.Polish.TooLong, WritingTarget.forPolish("x".repeat(max + 5), "y".repeat(max + 1)))
    // A selection inside a long field is fine.
    assertEquals(WritingTarget.Polish.Ready(WritingTarget("hi", replaceAll = false)), WritingTarget.forPolish(null, "hi", fieldTooLong = true))
    assertEquals(max, (WritingTarget.forPolish("x".repeat(max), null) as WritingTarget.Polish.Ready).target.text.length)
  }

  @Test
  fun aWholeFieldPolishGoesBackOnlyToTheSameFieldWithTheSameText() {
    val field = FieldState("app|1|id/body|42", "hello world", 3, 3)
    val anchor = EditAnchor.of(field, WritingTarget("hello world", replaceAll = true))!!
    assertTrue(anchor.matches(field))
    // The cursor moved: still the same text, so replacing it is right.
    assertTrue(anchor.matches(field.copy(selectionStart = 0, selectionEnd = 0)))
    // The user typed meanwhile.
    assertFalse(anchor.matches(field.copy(text = "hello world!")))
    // Another field (another app, another view) is focused now.
    assertFalse(anchor.matches(field.copy(fieldKey = "other|2|id/search|7")))
    assertFalse(anchor.matches(field.copy(fieldKey = null)))
    // The text cannot be read now (or is too long to read).
    assertFalse(anchor.matches(field.copy(text = null, textTooLong = true)))
  }

  @Test
  fun aSelectionResultGoesBackOnlyToTheSameSelection() {
    val field = FieldState("app|1|id/body|42", "hello brave world", 12, 6)
    val polish = EditAnchor.of(field, WritingTarget("brave ", replaceAll = false))!!
    assertEquals(EditAnchor("app|1|id/body|42", replaceAll = false, original = "brave ", selectionStart = 6, selectionEnd = 12), polish)
    assertTrue(polish.matches(field))
    assertTrue(polish.matches(field.copy(selectionStart = 6, selectionEnd = 12)))
    // The text elsewhere changed but the selection is the same words in the same place.
    assertTrue(polish.matches(field.copy(text = "hello brave world, again")))
    // The selection moved or shrank, or something else is selected at the same place.
    assertFalse(polish.matches(field.copy(selectionStart = 6, selectionEnd = 11)))
    assertFalse(polish.matches(field.copy(selectionStart = 12, selectionEnd = 12)))
    assertFalse(polish.matches(field.copy(text = "hello great world")))
    assertFalse(polish.matches(field.copy(fieldKey = "other")))
    // The keyboard reads the selected text separately; that is what is compared.
    val keyboard = FieldState("pkg/3/body", null, 6, 12, selected = "brave ", textTooLong = true)
    assertTrue(polish.copy(fieldKey = "pkg/3/body").matches(keyboard))
    assertFalse(polish.copy(fieldKey = "pkg/3/body").matches(keyboard.copy(selected = "brave")))

    // A command on the selection is anchored the same way; with nothing selected it is not.
    assertEquals(polish, EditAnchor.of(field, null))
    assertNull(EditAnchor.of(field.copy(selectionStart = 4, selectionEnd = 4), null))
    assertNull(EditAnchor.of(field.copy(selectionStart = -1, selectionEnd = -1), null))
    assertNull(EditAnchor.of(field.copy(fieldKey = null), WritingTarget("brave ", replaceAll = false)))
  }

  @Test
  fun screenshotsScaleDownToTheLongEdge() {
    assertEquals(1568 to 724, ScreenshotScale.target(3120, 1440))
    assertEquals(724 to 1568, ScreenshotScale.target(1440, 3120))
    assertEquals(800 to 600, ScreenshotScale.target(800, 600))
    assertEquals(0 to 0, ScreenshotScale.target(0, 100))
  }

  @Test
  fun promptChoicesAreReadFromTheAppsJson() {
    val json = """[{"id":"polish","name":"Polish","instruction":"x"},{"name":"no id"},{"id":"q","name":"Say \"hi\"\nnow"},{"id":"polish","name":"Dup"}]"""
    assertEquals(listOf(PromptChoice("polish", "Polish"), PromptChoice("q", "Say \"hi\"\nnow")), PromptChoice.parse(json))
    assertEquals(emptyList<PromptChoice>(), PromptChoice.parse(null))
    assertEquals(emptyList<PromptChoice>(), PromptChoice.parse("not json"))
    val many = (1..12).joinToString(",", "[", "]") { """{"id":"p$it","name":"P$it"}""" }
    assertEquals(PromptChoice.MAX, PromptChoice.parse(many).size)
  }
}
