import XCTest
@testable import UndertoneKit

final class SharedFilesTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("undertone-kit-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: root)
  }

  private func entry(id: String = "0F8D2C1E-1111-4A2B-9C3D-123456789ABC", status: PendingEntry.Status = .pasted) -> PendingEntry {
    PendingEntry(
      id: id, createdAt: 1_764_600_000_000, rawText: "um hello there", text: "Hello there.", durationMs: 2_400,
      wordCount: 2, language: "en", status: status, warning: nil, engine: "inKeyboard", category: "personal"
    )
  }

  func testWritesASuccessWithoutAudio() throws {
    let layout = ContainerLayout(root: root)
    let queue = PendingQueue(layout: layout)
    let audio = root.appendingPathComponent("capture.pcm")
    try Data([1, 2, 3, 4]).write(to: audio)

    let url = try queue.write(entry(), audio: audio)
    XCTAssertEqual(url.lastPathComponent, "0F8D2C1E-1111-4A2B-9C3D-123456789ABC.json")
    XCTAssertFalse(FileManager.default.fileExists(atPath: audio.path), "a success needs no audio")
    let saved = try JSONDecoder().decode(PendingEntry.self, from: Data(contentsOf: url))
    XCTAssertEqual(saved, entry())
    XCTAssertNil(saved.audioFile)
    XCTAssertEqual(queue.entries().map(\.lastPathComponent), [url.lastPathComponent])
  }

  func testAFailureKeepsItsAudio() throws {
    let queue = PendingQueue(layout: ContainerLayout(root: root))
    let audio = root.appendingPathComponent("capture.pcm")
    try Data([9, 9]).write(to: audio)
    var failed = entry(status: .error)
    failed.rawText = ""
    failed.text = ""
    failed.warning = "There was no internet connection"
    let url = try queue.write(failed, audio: audio)
    let saved = try JSONDecoder().decode(PendingEntry.self, from: Data(contentsOf: url))
    XCTAssertEqual(saved.audioFile, "\(failed.id).pcm")
    XCTAssertEqual(try Data(contentsOf: queue.directory.appendingPathComponent(saved.audioFile!)), Data([9, 9]))
  }

  func testTheJSONUsesTheKeysTheAppReads() throws {
    let queue = PendingQueue(layout: ContainerLayout(root: root))
    let url = try queue.write(entry())
    let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
    XCTAssertEqual(
      Set(object?.keys.map { $0 } ?? []),
      ["version", "id", "createdAt", "mode", "rawText", "text", "durationMs", "wordCount", "language", "status", "engine", "category"]
    )
    XCTAssertEqual(object?["version"] as? Int, 1)
    XCTAssertEqual(object?["status"] as? String, "pasted")
  }

  func testWithoutContentKeepsOnlyCounts() {
    let stripped = entry().withoutContent()
    XCTAssertEqual(stripped.text, "")
    XCTAssertEqual(stripped.rawText, "")
    XCTAssertEqual(stripped.wordCount, 2)
    XCTAssertNil(stripped.audioFile)
  }

  func testRejectsIdsThatAreNotFileNames() {
    let queue = PendingQueue(layout: ContainerLayout(root: root))
    XCTAssertThrowsError(try queue.write(entry(id: "../escape")))
    XCTAssertThrowsError(try queue.write(entry(id: "")))
  }

  func testIgnoresTemporaryFiles() throws {
    let queue = PendingQueue(layout: ContainerLayout(root: root))
    try FileManager.default.createDirectory(at: queue.directory, withIntermediateDirectories: true)
    try Data().write(to: queue.directory.appendingPathComponent(".abc.json.123.tmp"))
    try Data().write(to: queue.directory.appendingPathComponent("abc.pcm"))
    XCTAssertEqual(queue.entries(), [])
  }

  func testAtomicWriteReplacesAnExistingFile() throws {
    let url = root.appendingPathComponent("a/b/file.json")
    try AtomicFile.write(Data("one".utf8), to: url)
    try AtomicFile.write(Data("two".utf8), to: url)
    XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "two")
    let leftovers = try FileManager.default.contentsOfDirectory(atPath: url.deletingLastPathComponent().path)
    XCTAssertEqual(leftovers, ["file.json"])
  }

  func testSessionMailboxRoundTrip() throws {
    let mailbox = SessionMailbox(layout: ContainerLayout(root: root))
    XCTAssertNil(mailbox.state())
    let command = SessionCommand(id: "c1", action: .start, dictationId: "d1", issuedAt: 1_000, language: "de")
    try mailbox.send(command)
    XCTAssertEqual(mailbox.command(), command)
    let state = SessionState(updatedAt: 5_000, phase: .recording, expiresAt: 60_000, dictationId: "d1", commandId: "c1", level: 0.3, elapsedMs: 900)
    try mailbox.publish(state)
    XCTAssertEqual(mailbox.state(), state)
  }

  func testSessionHeartbeatAndExpiry() {
    let state = SessionState(updatedAt: 10_000, phase: .idle, expiresAt: 20_000)
    XCTAssertTrue(state.isAlive(now: 12_000))
    XCTAssertFalse(state.isAlive(now: 13_500), "no heartbeat for 3.5 s")
    XCTAssertFalse(SessionState(updatedAt: 19_000, phase: .idle, expiresAt: 20_000).isAlive(now: 20_500), "expired")
    XCTAssertFalse(SessionState(updatedAt: 10_000, phase: .ended).isAlive(now: 10_000))
    XCTAssertTrue(SessionState(updatedAt: 10_000, phase: .recording, expiresAt: nil).isAlive(now: 11_000))
  }

  func testSessionsAlwaysEndWithinTheHour() {
    XCTAssertEqual(SessionLength.minutes(15), 15)
    XCTAssertEqual(SessionLength.minutes(nil), 60, "the old \"until I stop it\" is capped")
    XCTAssertEqual(SessionLength.minutes(24 * 60), 60)
    XCTAssertEqual(SessionLength.minutes(0), 1)
  }

  func testStaleCommandsAreIgnored() {
    let command = SessionCommand(id: "c", action: .start, dictationId: "d", issuedAt: 100_000)
    XCTAssertTrue(command.isFresh(now: 105_000))
    XCTAssertFalse(command.isFresh(now: 130_000))
    XCTAssertFalse(command.isFresh(now: 90_000), "from the future")
  }

  func testHandoffResultFreshness() {
    let result = HandoffResult(id: "h", createdAt: 0, text: "Hi")
    XCTAssertTrue(result.isFresh(now: 9 * 60_000))
    XCTAssertFalse(result.isFresh(now: 11 * 60_000))
  }

  func testSnapshotDecodesWithDefaultsAndReadsTheAppsShape() throws {
    let json = """
    {
      "version": 1, "writtenAt": 123, "language": "de",
      "styles": {"personal": "veryCasual", "work": "casual", "email": "formal", "other": "formal"},
      "history": {"enabled": false},
      "transcription": {"provider": "custom", "baseUrl": "http://localhost", "model": "whisper"},
      "cleanup": {"enabled": false},
      "keyboard": {"engine": "session", "sessionMinutes": null, "sounds": false, "haptics": true, "defaultCategory": "work"},
      "engines": {"inKeyboardAllowed": false},
      "somethingNew": [1, 2, 3]
    }
    """
    let snapshot = try JSONDecoder().decode(KeyboardSnapshot.self, from: Data(json.utf8))
    XCTAssertEqual(snapshot.version, 1)
    XCTAssertEqual(snapshot.language, "de")
    XCTAssertEqual(snapshot.styles["personal"], "veryCasual")
    XCTAssertFalse(snapshot.historyEnabled)
    XCTAssertFalse(snapshot.transcriptionNeedsKey)
    XCTAssertFalse(snapshot.cleanupEnabled)
    XCTAssertEqual(snapshot.keyboard.engine, .session)
    XCTAssertNil(snapshot.keyboard.sessionMinutes)
    XCTAssertFalse(snapshot.keyboard.sounds)
    XCTAssertEqual(snapshot.keyboard.defaultCategory, "work")
    XCTAssertTrue(snapshot.keyboard.autoCapitalize)
    XCTAssertFalse(snapshot.inKeyboardCaptureAllowed)

    let empty = try JSONDecoder().decode(KeyboardSnapshot.self, from: Data("{}".utf8))
    XCTAssertEqual(empty.keyboard.engine, .auto)
    XCTAssertEqual(empty.keyboard.sessionMinutes, 15)
    XCTAssertTrue(empty.historyEnabled)
    XCTAssertTrue(empty.inKeyboardCaptureAllowed)
  }

  func testSnapshotLoadKeepsTheRawJSON() throws {
    let url = root.appendingPathComponent("keyboard/snapshot.json")
    XCTAssertNil(KeyboardSnapshot.load(from: url))
    try AtomicFile.write(Data(#"{"version":1,"language":"fr"}"#.utf8), to: url)
    let loaded = try XCTUnwrap(KeyboardSnapshot.load(from: url))
    XCTAssertEqual(loaded.snapshot.language, "fr")
    XCTAssertEqual(loaded.json, #"{"version":1,"language":"fr"}"#)
  }

  // MARK: - Fixtures shared with the app's TypeScript tests (apps/mobile/tests/fixtures/keyboard)

  private var fixtures: URL {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    return url.appendingPathComponent("tests/fixtures/keyboard")
  }

  func testPendingEntriesAreWrittenExactlyAsTheAppExpects() throws {
    let queue = PendingQueue(layout: ContainerLayout(root: root))
    let url = try queue.write(entry())
    let expected = try String(contentsOf: fixtures.appendingPathComponent("pending-success.json"), encoding: .utf8)
    XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), expected.trimmingCharacters(in: .whitespacesAndNewlines))

    var failed = PendingEntry(
      id: "6A1B2C3D-2222-4A2B-9C3D-123456789ABC", createdAt: 1_764_600_100_000, rawText: "", text: "", durationMs: 5_000,
      wordCount: 0, language: nil, status: .error, warning: "There was no internet connection", engine: "session", category: "other"
    )
    let audio = root.appendingPathComponent("a.pcm")
    try Data([0, 0]).write(to: audio)
    let failedURL = try queue.write(failed, audio: audio)
    failed.audioFile = "\(failed.id).pcm"
    let expectedFailure = try String(contentsOf: fixtures.appendingPathComponent("pending-failure.json"), encoding: .utf8)
    XCTAssertEqual(try String(contentsOf: failedURL, encoding: .utf8), expectedFailure.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  func testDecodesTheSnapshotTheAppWrites() throws {
    let loaded = try XCTUnwrap(KeyboardSnapshot.load(from: fixtures.appendingPathComponent("snapshot.json")))
    let snapshot = loaded.snapshot
    XCTAssertEqual(snapshot.version, SharedContract.schemaVersion)
    XCTAssertEqual(snapshot.language, "en")
    XCTAssertFalse(snapshot.historyEnabled)
    XCTAssertTrue(snapshot.transcriptionNeedsKey)
    XCTAssertEqual(snapshot.keyboard.engine, .session)
    XCTAssertEqual(snapshot.keyboard.sessionMinutes, 60)
    XCTAssertEqual(snapshot.keyboard.defaultCategory, "work")
    XCTAssertFalse(snapshot.inKeyboardCaptureAllowed)
    XCTAssertEqual(snapshot.styles["email"], "formal")
  }

  func testLayoutPaths() {
    let layout = ContainerLayout(root: URL(fileURLWithPath: "/group"))
    XCTAssertEqual(layout.pending.path, "/group/pending")
    XCTAssertEqual(layout.snapshot.path, "/group/keyboard/snapshot.json")
    XCTAssertEqual(layout.sessionState.path, "/group/session/state.json")
    XCTAssertEqual(layout.handoffResult.path, "/group/handoff/result.json")
  }
}
