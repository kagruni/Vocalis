// Copied from native/UndertoneKit/Sources/UndertoneKit/TextEditing.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Undo for the last dictation the keyboard typed. The keyboard can only delete backwards from
/// the cursor, so undo is safe only while the text before the cursor still ends with what was
/// inserted; otherwise the text is offered on the clipboard instead.
public struct InsertionUndo: Equatable {
  public enum Plan: Equatable {
    /// Delete this many characters backwards (`deleteBackward` removes one character each time).
    case deleteBackward(count: Int)
    /// The cursor moved or the text changed: put the text to restore on the clipboard (what a
    /// replacement replaced, else what was inserted).
    case offerOnClipboard(String)
    /// The insertion replaced text (a command on a selection, a polish): delete it, then type
    /// `original` back.
    case restore(deleteCount: Int, original: String)
    case nothingToUndo
  }

  public private(set) var lastInserted: String?
  /// What the insertion replaced, if it replaced anything.
  public private(set) var replaced: String?
  /// What preceded the cursor right after inserting, to notice a moved cursor.
  private var contextAfterInsert: String?

  public init() {}

  public mutating func didInsert(_ text: String, contextBeforeCursorAfterwards: String?) {
    lastInserted = text.isEmpty ? nil : text
    contextAfterInsert = contextBeforeCursorAfterwards
    replaced = nil
  }

  /// [text] took the place of [original] (a command on a selection, or a polish).
  public mutating func didReplace(_ original: String, with text: String, contextBeforeCursorAfterwards: String?) {
    didInsert(text, contextBeforeCursorAfterwards: contextBeforeCursorAfterwards)
    replaced = original.isEmpty || text.isEmpty ? nil : original
  }

  /// Typing anything else ends the chance to undo by deleting.
  public mutating func didTypeSomethingElse() {
    contextAfterInsert = nil
  }

  /// Deleting is safe only when the text before the cursor is exactly what it was right after
  /// the insertion: same text, cursor not moved.
  public func plan(contextBeforeCursor: String?) -> Plan {
    guard let text = lastInserted else { return .nothingToUndo }
    // After a polish or command, what undo has to give back is the original: the rewrite is
    // still in the field, and the original exists nowhere else.
    let offer = replaced ?? text
    guard let expected = contextAfterInsert, let before = contextBeforeCursor, before == expected else {
      return .offerOnClipboard(offer)
    }
    // iOS may expose less than the whole insertion; delete it all only when it is visible.
    guard before.hasSuffix(text) || text.hasSuffix(before) else { return .offerOnClipboard(offer) }
    if let replaced { return .restore(deleteCount: text.count, original: replaced) }
    return .deleteBackward(count: text.count)
  }

  public mutating func didUndo() {
    lastInserted = nil
    contextAfterInsert = nil
    replaced = nil
  }
}

/// What the keyboard's Polish rewrites when nothing is selected: the paragraph around the cursor,
/// as far as iOS exposes it (`documentContextBeforeInput` / `AfterInput`). A keyboard can only
/// delete backwards from the cursor, so replacing it is: move the cursor to the paragraph's end,
/// check that the text before the cursor now ends with the paragraph, delete it, type the new text.
public struct PolishSpan: Equatable {
  /// The paragraph's part before the cursor.
  public let before: String
  /// Its part after the cursor.
  public let after: String

  public init(before: String, after: String) {
    self.before = before
    self.after = after
  }

  /// The whole paragraph.
  public var text: String { before + after }

  /// A line or paragraph break: `\n`, `\r`, `\r\n` (one Character in Swift, so a search for
  /// `"\n"` misses it), U+2028, U+2029 and the other Unicode newlines.
  public static func isBreak(_ character: Character) -> Bool { character.isNewline }

  /// The paragraph around the cursor: back to the last line break before it, on to the first one
  /// after it. `nil` when there is nothing but whitespace to polish. Whether that is really where
  /// the paragraph starts, and not just where iOS stopped showing text, is
  /// `startIsVisible(contextBefore:)`.
  public static func around(contextBefore: String?, contextAfter: String?) -> PolishSpan? {
    let before = contextBefore ?? ""
    let after = contextAfter ?? ""
    let head = before.lastIndex(where: isBreak).map { String(before[before.index(after: $0)...]) } ?? before
    let tail = after.firstIndex(where: isBreak).map { String(after[..<$0]) } ?? after
    let span = PolishSpan(before: head, after: tail)
    return span.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : span
  }

  /// Whether the text before the cursor shows where the paragraph starts: a break before it, or
  /// nothing at all (the cursor is at the document's start). iOS shows a keyboard only part of a
  /// long text, so text with no break may be the tail of a longer paragraph; polishing only that
  /// fragment would rewrite half a sentence as if it were whole.
  public static func startIsVisible(contextBefore: String?) -> Bool {
    guard let context = contextBefore, !context.isEmpty else { return true }
    return context.contains(where: isBreak)
  }

  /// With the cursor moved back to where the visible part of the paragraph starts: whether that
  /// is the paragraph's real start, because nothing precedes it (the document's start) or a
  /// break does.
  public static func isParagraphStart(contextBefore: String?) -> Bool {
    guard let context = contextBefore, let last = context.last else { return true }
    return isBreak(last)
  }

  /// How far to move the cursor forward to reach the paragraph's end. `adjustTextPosition`
  /// counts UTF-16 code units, so an emoji counts twice.
  public var cursorOffset: Int { after.utf16.count }

  /// How many times to call `deleteBackward` (one character each) to remove the paragraph.
  public var deleteCount: Int { text.count }

  /// Whether the text before the cursor, read after moving it, ends with the whole paragraph, so
  /// deleting `deleteCount` characters removes exactly it. Also accepts a shorter view of the
  /// paragraph's end, since iOS may expose less after the cursor moved.
  public func cursorAtEnd(contextBefore: String?) -> Bool {
    guard let context = contextBefore, !context.isEmpty else { return false }
    let paragraph = text
    if context.hasSuffix(paragraph) { return true }
    // A view shorter than the paragraph has to be all of it up to the line start.
    return !context.contains(where: Self.isBreak) && paragraph.hasSuffix(context) && context.count >= after.count
  }

  /// Trailing whitespace the paragraph had, kept after the rewrite (models trim it).
  public func keepingTrailingSpace(_ rewritten: String) -> String {
    let trailing = text.reversed().prefix { $0 == " " || $0 == "\t" }
    let trimmed = rewritten.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed + String(trailing.reversed())
  }
}

/// The small rules a keyboard applies while typing.
public enum TypingRules {
  /// Whether the next letter should be a capital: at the start of the field, or after a
  /// sentence-ending mark and a space, or after a line break.
  public static func shouldCapitalize(contextBefore: String?) -> Bool {
    guard let context = contextBefore, !context.isEmpty else { return true }
    let trimmed = context.trimmingCharacters(in: CharacterSet(charactersIn: " "))
    if context.hasSuffix("\n") { return true }
    guard context.hasSuffix(" "), let last = trimmed.last else { return trimmed.isEmpty }
    return ".!?".contains(last)
  }

  /// Two spaces after a word become ". ". Returns true when the keyboard should replace the
  /// space it just typed: delete one character, then insert ". ".
  public static func shouldInsertPeriodForDoubleSpace(contextBefore: String?) -> Bool {
    guard let context = contextBefore, context.hasSuffix(" "), context.count >= 2 else { return false }
    let withoutSpace = context.dropLast()
    guard let previous = withoutSpace.last else { return false }
    return previous.isLetter || previous.isNumber || previous == ")" || previous == "\"" || previous == "'"
  }

  /// The separator to put before dictated text so it doesn't run into the word before the cursor.
  public static func leadingSpace(contextBefore: String?, insertion: String) -> String {
    guard let last = contextBefore?.last, let first = insertion.first else { return "" }
    if last.isWhitespace || first.isWhitespace { return "" }
    if ".,;:!?)".contains(first) { return "" }
    if "([{\"'/-".contains(last) { return "" }
    return " "
  }
}
