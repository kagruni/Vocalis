import XCTest
@testable import UndertoneKit

/// Phase 5: command mode's rules, polish's paragraph arithmetic, replacing undo, and the snapshot's prompts.
final class WritingTests: XCTestCase {
  private let audioURL = URL(fileURLWithPath: "/tmp/undertone-writing-test.pcm")

  private func processing(_ machine: inout DictationMachine) -> CapturedAudio {
    let audio = CapturedAudio(file: audioURL, durationMs: 2_000, peakLevel: 0.3)
    _ = machine.handle(.micDown(at: 0, candidates: [.inKeyboard], dictationId: "c1"))
    _ = machine.handle(.micUp(at: 0.1))
    _ = machine.handle(.engineStarted(.inKeyboard, at: 0.2))
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio, at: 3))
    return audio
  }

  // MARK: Command mode

  func testASpokenRuleIsRecordedNotTyped() {
    var machine = DictationMachine()
    let audio = processing(&machine)
    let rule = SpokenRule(text: "Never use exclamation marks", scope: ["category": "email"])
    let result = ProcessedText(text: "", rawText: "from now on never use exclamation marks in emails", wordCount: 0, rule: rule, notice: "Saved: never use exclamation marks · Email")
    let effects = machine.handle(.processed(result))
    XCTAssertEqual(machine.phase, .notice("Saved: never use exclamation marks · Email"))
    XCTAssertEqual(effects, [
      .record(DictationOutcome(dictationId: "c1", engine: .inKeyboard, audio: audio, result: .success(result))),
      .feedback(.success),
    ])
    XCTAssertFalse(effects.contains { if case .insert = $0 { return true } else { return false } })
  }

  func testEmptyTextWithoutARuleIsStillNothingHeard() {
    var machine = DictationMachine()
    _ = processing(&machine)
    _ = machine.handle(.processed(ProcessedText(text: " ", rawText: "", wordCount: 0)))
    XCTAssertEqual(machine.phase, .notice("No speech was recognised in that recording."))
  }

  func testPendingEntryCarriesTheRuleAndNewStatuses() throws {
    let entry = PendingEntry(
      id: "c1", createdAt: 1, mode: "command", rawText: "always sign off with Best", text: "",
      durationMs: 900, wordCount: 0, language: nil, status: .pasted, warning: nil, engine: "inKeyboard",
      category: "email", rule: SpokenRule(text: "Sign off with Best", scope: [:])
    )
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(entry)) as? [String: Any]
    let rule = json?["rule"] as? [String: Any]
    XCTAssertEqual(rule?["text"] as? String, "Sign off with Best")
    XCTAssertEqual((rule?["scope"] as? [String: Any])?.count, 0)
    XCTAssertEqual(entry.withoutContent().rule, entry.rule, "a rule is a setting, not history")

    let plain = PendingEntry(id: "d1", createdAt: 1, rawText: "", text: "", durationMs: 1, wordCount: 0, language: nil, status: .shown, warning: nil, engine: "share", category: "other")
    let plainJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plain)) as? [String: Any]
    XCTAssertNil(plainJSON?["rule"])
    XCTAssertEqual(plainJSON?["status"] as? String, "shown")
    XCTAssertEqual(PendingEntry.Status.copied.rawValue, "copied")
  }

  // MARK: Polish

  func testThePolishSpanIsTheParagraphAroundTheCursor() {
    let span = PolishSpan.around(contextBefore: "Dear Sam,\n\nthanks for the notes. i think we", contextAfter: " should ship friday\nBest, Alex")
    XCTAssertEqual(span, PolishSpan(before: "thanks for the notes. i think we", after: " should ship friday"))
    XCTAssertEqual(span?.text, "thanks for the notes. i think we should ship friday")
    XCTAssertEqual(span?.deleteCount, 51)
    XCTAssertEqual(span?.cursorOffset, 19)
  }

  func testEveryKindOfLineBreakEndsTheParagraph() {
    XCTAssertEqual(PolishSpan.around(contextBefore: "Dear Sam,\r\nthanks", contextAfter: " a lot\r\nBest")?.text, "thanks a lot")
    XCTAssertEqual(PolishSpan.around(contextBefore: "One\u{2029}two", contextAfter: " three\u{2028}four")?.text, "two three")
    XCTAssertEqual(PolishSpan.around(contextBefore: "Old\rnew", contextAfter: "")?.text, "new")
  }

  func testPolishWithoutASelectionNeedsToSeeWhereTheParagraphStarts() {
    XCTAssertTrue(PolishSpan.startIsVisible(contextBefore: "Title\nsome words"))
    XCTAssertTrue(PolishSpan.startIsVisible(contextBefore: "Title\r\nsome words"))
    XCTAssertTrue(PolishSpan.startIsVisible(contextBefore: "Title\u{2029}some words"))
    XCTAssertTrue(PolishSpan.startIsVisible(contextBefore: nil), "the cursor is at the document's start")
    XCTAssertTrue(PolishSpan.startIsVisible(contextBefore: ""))
    XCTAssertFalse(PolishSpan.startIsVisible(contextBefore: "i think we"), "maybe the tail of a longer paragraph")
    // After moving the cursor back to where the visible text starts.
    XCTAssertTrue(PolishSpan.isParagraphStart(contextBefore: nil))
    XCTAssertTrue(PolishSpan.isParagraphStart(contextBefore: ""))
    XCTAssertTrue(PolishSpan.isParagraphStart(contextBefore: "Earlier paragraph.\r\n"))
    XCTAssertTrue(PolishSpan.isParagraphStart(contextBefore: "Earlier\u{2028}"))
    XCTAssertFalse(PolishSpan.isParagraphStart(contextBefore: "the sentence before. "))
  }

  func testNothingToPolishOnAnEmptyLine() {
    XCTAssertNil(PolishSpan.around(contextBefore: "Hello\n", contextAfter: "  \nBye"))
    XCTAssertNil(PolishSpan.around(contextBefore: nil, contextAfter: nil))
  }

  func testTheCursorOffsetCountsUTF16AndDeletesCountCharacters() {
    let span = PolishSpan(before: "ok ", after: "👍🏽 done")
    XCTAssertEqual(span.cursorOffset, "👍🏽 done".utf16.count)
    XCTAssertEqual(span.deleteCount, 3 + 6)
  }

  func testReplacingOnlyWhenTheCursorReachedTheParagraphEnd() {
    let span = PolishSpan(before: "one two", after: " three")
    XCTAssertTrue(span.cursorAtEnd(contextBefore: "Title\none two three"))
    XCTAssertFalse(span.cursorAtEnd(contextBefore: "Title\none two"), "the cursor has not moved yet")
    XCTAssertTrue(span.cursorAtEnd(contextBefore: "two three"), "iOS may show less than the paragraph")
    XCTAssertFalse(span.cursorAtEnd(contextBefore: "three"), "too little shown to know the cursor moved past the end")
    XCTAssertFalse(span.cursorAtEnd(contextBefore: nil))
  }

  func testPolishKeepsTheParagraphsTrailingSpace() {
    let span = PolishSpan(before: "hello there ", after: "")
    XCTAssertEqual(span.keepingTrailingSpace("Hello there.\n"), "Hello there. ")
  }

  // MARK: Undo after replacing

  func testUndoAfterAReplacementRestoresTheOriginal() {
    var undo = InsertionUndo()
    undo.didReplace("teh draft", with: "The draft.", contextBeforeCursorAfterwards: "Intro: The draft.")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Intro: The draft."), .restore(deleteCount: 10, original: "teh draft"))
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Intro: The draft. more"), .offerOnClipboard("teh draft"), "the cursor moved: the original, which exists nowhere else, goes on the clipboard")
    XCTAssertEqual(undo.plan(contextBeforeCursor: nil), .offerOnClipboard("teh draft"))
    undo.didInsert("plain", contextBeforeCursorAfterwards: "plain")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "plain"), .deleteBackward(count: 5), "a plain insertion forgets the replaced text")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "plain and more"), .offerOnClipboard("plain"), "a dictation offers what was inserted")
  }

  // MARK: Snapshot

  func testTheSnapshotListsPolishPromptsAndSkipsBrokenOnes() throws {
    let json = """
    {"version":1,"polish":{"prompts":[{"id":"polish","name":"Polish","instruction":"x"},{"name":"no id"},{"id":"my-voice","name":"My voice","instruction":"y","builtin":"voice"}]}}
    """
    let snapshot = try JSONDecoder().decode(KeyboardSnapshot.self, from: Data(json.utf8))
    XCTAssertEqual(snapshot.polishPrompts, [.init(id: "polish", name: "Polish"), .init(id: "my-voice", name: "My voice")])
    let old = try JSONDecoder().decode(KeyboardSnapshot.self, from: Data(#"{"version":1}"#.utf8))
    XCTAssertEqual(old.polishPrompts, [])
  }
}

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class NetworkErrorsTests: XCTestCase {
  func testOfflineErrorsAreRecognised() {
    XCTAssertTrue(NetworkErrors.isOffline(URLError(.notConnectedToInternet)))
    XCTAssertTrue(NetworkErrors.isOffline(URLError(.networkConnectionLost)))
    XCTAssertFalse(NetworkErrors.isOffline(URLError(.badServerResponse)))
    XCTAssertFalse(NetworkErrors.isOffline(NSError(domain: "other", code: 1)))
  }
}

final class AppCommandsTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("undertone-commands-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: root)
  }

  func testACommandIsTakenOnceByItsKind() throws {
    let layout = ContainerLayout(root: root)
    try AtomicFile.writeJSON(AppCommand(action: .stop, kind: AppCommands.session, at: 1_000), to: layout.url(AppCommands.file))
    XCTAssertNil(AppCommands.take(kind: AppCommands.dictation, layout: layout, now: 2_000), "for the other recorder")
    XCTAssertEqual(AppCommands.take(kind: AppCommands.session, layout: layout, now: 2_000), AppCommand(action: .stop, kind: "session", at: 1_000))
    XCTAssertNil(AppCommands.take(kind: AppCommands.session, layout: layout, now: 2_000), "taken once")
    try AtomicFile.writeJSON(AppCommand(action: .cancel, kind: AppCommands.any, at: 1_000), to: layout.url(AppCommands.file))
    XCTAssertEqual(AppCommands.take(kind: AppCommands.dictation, layout: layout, now: 2_000)?.action, .cancel, "the shortcut stops whatever records")
  }

  func testStopRecordingGoesToExactlyOneRecorder() throws {
    let layout = ContainerLayout(root: root)
    // No keyboard session: "Stop recording" is for the in-app dictation.
    XCTAssertEqual(AppCommands.resolve(kind: AppCommands.any, layout: layout, now: 2_000), AppCommands.dictation)
    // A keyboard session is running: it is the session's, and the app's listener leaves it alone.
    try SessionMailbox(layout: layout).publish(SessionState(updatedAt: 1_500, phase: .recording))
    try AppCommands.send(AppCommand(action: .stop, kind: AppCommands.any, at: 2_000), layout: layout, now: 2_000)
    XCTAssertEqual(AtomicFile.readJSON(AppCommand.self, from: layout.url(AppCommands.file))?.kind, AppCommands.session, "decided when sent")
    XCTAssertNil(AppCommands.take(kind: AppCommands.dictation, layout: layout, now: 2_100))
    XCTAssertEqual(AppCommands.take(kind: AppCommands.session, layout: layout, now: 2_100)?.action, .stop)
    // An `any` left by an older build is decided the same way when read.
    try AtomicFile.writeJSON(AppCommand(action: .cancel, kind: AppCommands.any, at: 2_000), to: layout.url(AppCommands.file))
    XCTAssertNil(AppCommands.take(kind: AppCommands.dictation, layout: layout, now: 2_100))
    XCTAssertEqual(AppCommands.take(kind: AppCommands.session, layout: layout, now: 2_100)?.action, .cancel)
    // A session that stopped beating (or ended) no longer claims it.
    XCTAssertEqual(AppCommands.resolve(kind: AppCommands.any, layout: layout, now: 1_500 + SessionState.heartbeatTimeoutMs + 1), AppCommands.dictation)
    try SessionMailbox(layout: layout).publish(SessionState(updatedAt: 2_000, phase: .ended))
    XCTAssertEqual(AppCommands.resolve(kind: AppCommands.any, layout: layout, now: 2_100), AppCommands.dictation)
    XCTAssertEqual(AppCommands.resolve(kind: AppCommands.session, layout: layout, now: 2_100), AppCommands.session, "an explicit kind stays")
  }

  func testALaunchTokenOpensALinkOnce() throws {
    let layout = ContainerLayout(root: root)
    XCTAssertFalse(LaunchTokens.consume("anything", layout: layout, now: 1_000), "nothing minted")
    let token = try LaunchTokens.mint(layout: layout, now: 1_000, token: "t1")
    XCTAssertEqual(LaunchTokens.link(URL(string: "undertone://dictate")!, token: token).absoluteString, "undertone://dictate?launch=t1")
    XCTAssertEqual(LaunchTokens.link(URL(string: "undertone://write?source=clipboard&auto=1")!, token: token).absoluteString, "undertone://write?source=clipboard&auto=1&launch=t1")
    XCTAssertFalse(LaunchTokens.consume("forged", layout: layout, now: 1_500), "another token")
    XCTAssertFalse(LaunchTokens.consume("", layout: layout, now: 1_500))
    XCTAssertTrue(LaunchTokens.consume("t1", layout: layout, now: 1_500))
    XCTAssertFalse(LaunchTokens.consume("t1", layout: layout, now: 1_600), "used once")
    try LaunchTokens.mint(layout: layout, now: 1_000, token: "t2")
    XCTAssertFalse(LaunchTokens.consume("t2", layout: layout, now: 1_000 + LaunchTokens.lifetimeMs), "expired")
    XCTAssertFalse(FileManager.default.fileExists(atPath: layout.url(LaunchTokens.file).path))
  }

  func testAStaleCommandIsDropped() throws {
    let layout = ContainerLayout(root: root)
    try AtomicFile.writeJSON(AppCommand(action: .cancel, kind: AppCommands.dictation, at: 0), to: layout.url(AppCommands.file))
    XCTAssertNil(AppCommands.take(kind: AppCommands.dictation, layout: layout, now: AppCommand.lifetimeMs + 1))
    XCTAssertFalse(FileManager.default.fileExists(atPath: layout.url(AppCommands.file).path))
  }
}
