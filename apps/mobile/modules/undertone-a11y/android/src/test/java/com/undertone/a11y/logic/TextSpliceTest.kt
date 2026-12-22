package com.undertone.a11y.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TextSpliceTest {
  @Test
  fun insertsIntoAnEmptyField() {
    val result = TextSplice.splice("", 0, 0, "Hello there.")
    assertEquals("Hello there.", result.text)
    assertEquals(12, result.cursor)
    assertEquals("Hello there.", result.inserted)
  }

  @Test
  fun appendsAfterAWordWithASpace() {
    val result = TextSplice.splice("Hi Sam,", 7, 7, "see you at noon.")
    assertEquals("Hi Sam, see you at noon.", result.text)
    assertEquals(result.text.length, result.cursor)
  }

  @Test
  fun insertsInTheMiddleAndSpacesBothSides() {
    val result = TextSplice.splice("one three", 3, 3, "two")
    assertEquals("one two three", result.text)
    assertEquals(7, result.cursor)
  }

  @Test
  fun replacesTheSelection() {
    val result = TextSplice.splice("Please call Bob today", 12, 15, "Alice")
    assertEquals("Please call Alice today", result.text)
    assertEquals(17, result.cursor)
  }

  @Test
  fun noSpaceBeforePunctuation() {
    assertEquals("Done.", TextSplice.splice("Done", 4, 4, ".").text)
    assertEquals("Wait, what", TextSplice.splice("Wait what", 4, 4, ",").text)
  }

  @Test
  fun noSpaceAfterAnOpeningBracketOrNewLine() {
    assertEquals("(note)", TextSplice.splice("()", 1, 1, "note").text)
    assertEquals("Line one\nLine two", TextSplice.splice("Line one\n", 9, 9, "Line two").text)
  }

  @Test
  fun quotesOpenOrCloseDependingOnWhereTheyStand() {
    // An opening quote after a word gets a space; a closing one attaches.
    assertEquals("He said \"hello\"", TextSplice.splice("He said", 7, 7, "\"hello\"").text)
    assertEquals("He said \"hello\" and left", TextSplice.splice("He said \"hello", 14, 14, "\" and left").text)
    // Inside quotes the user opened, and after quotes they closed.
    assertEquals("He said \"hello\"", TextSplice.splice("He said \"\"", 9, 9, "hello").text)
    assertEquals("\"Hi\" she said", TextSplice.splice("\"Hi\"", 4, 4, "she said").text)
    // Before an opening quote there is a space; before a closing one none.
    assertEquals("one \"two\"", TextSplice.splice("\"two\"", 0, 0, "one").text)
    assertEquals("\"one two\"", TextSplice.splice("\"one\"", 4, 4, "two").text)
  }

  @Test
  fun singleQuotesAndApostrophes() {
    assertEquals("John's car", TextSplice.splice("John", 4, 4, "'s car").text)
    assertEquals("Say 'hello' now", TextSplice.splice("Say", 3, 3, "'hello' now").text)
    assertEquals("the students' books", TextSplice.splice("the students'", 13, 13, "books").text)
    assertEquals("Say 'hello'", TextSplice.splice("Say '", 5, 5, "hello'").text)
    assertEquals("John Smith's", TextSplice.splice("John's", 4, 4, "Smith").text)
  }

  @Test
  fun hyphensJoinWordsButADashIsSpaced() {
    assertEquals("well-known", TextSplice.splice("well-", 5, 5, "known").text)
    assertEquals("well - text", TextSplice.splice("well -", 6, 6, "text").text)
    assertEquals("- item", TextSplice.splice("-", 1, 1, "item").text)
  }

  @Test
  fun neverDoublesSpaces() {
    assertEquals("a b c", TextSplice.splice("a  c", 2, 2, "b ").text)
    assertEquals("Hello world", TextSplice.splice("Hello ", 6, 6, " world").text)
  }

  @Test
  fun keepsATrailingSpaceAtTheEnd() {
    // The "space after the text" setting: nothing follows, so it stays for the next dictation.
    assertEquals("Hi there. ", TextSplice.splice("Hi", 2, 2, "there. ").text)
  }

  @Test
  fun noSelectionMeansAppend() {
    val result = TextSplice.splice("Start", -1, -1, "end")
    assertEquals("Start end", result.text)
    assertEquals(9, result.cursor)
  }

  @Test
  fun clampsAndOrdersStaleSelections() {
    assertEquals("abc def", TextSplice.splice("abc", 10, 12, "def").text)
    assertEquals("x Y", TextSplice.splice("x z", 3, 2, "Y").text)
  }

  @Test
  fun hintTextIsNotContent() {
    val result = TextSplice.splice("Type a message", 0, 0, "On my way", showingHint = true)
    assertEquals("On my way", result.text)
    assertEquals(9, result.cursor)
  }

  @Test
  fun emptyInsertionChangesNothing() {
    val result = TextSplice.splice("abc", 1, 1, "")
    assertEquals("abc", result.text)
    assertEquals(1, result.cursor)
  }

  @Test
  fun recognisesAppliedText() {
    assertTrue(TextSplice.looksApplied("Hi there", "Hi there", "there"))
    assertTrue(TextSplice.looksApplied("It's fine\n", "It’s fine", "It's fine"))
    assertTrue(TextSplice.looksApplied("a\nb", "a\r\nb", "b"))
    assertFalse(TextSplice.looksApplied("Hi there", "Hi", "there"))
    assertFalse(TextSplice.looksApplied("Hi there", null, "there"))
  }

  @Test
  fun undoOnlyWhileTheFieldIsUnchanged() {
    val record = UndoRecord("com.example", "Hi", "Hi there", " there")
    assertTrue(record.canUndo("com.example", "Hi there"))
    assertFalse(record.canUndo("com.example", "Hi there!"))
    assertFalse(record.canUndo("com.other", "Hi there"))
  }
}
