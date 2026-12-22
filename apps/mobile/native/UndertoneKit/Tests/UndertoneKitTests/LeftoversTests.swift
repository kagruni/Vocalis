import XCTest
@testable import UndertoneKit

/// What survives iOS closing the keyboard: failures queued for Retry, orphaned audio and the
/// temporary files of interrupted writes.
final class LeftoversTests: XCTestCase {
  private var root: URL!
  private var layout: ContainerLayout!
  private let fm = FileManager.default
  private let id = "6A1B2C3D-2222-4A2B-9C3D-123456789ABC"
  private let now = Date(timeIntervalSince1970: 1_764_700_000)

  override func setUpWithError() throws {
    root = fm.temporaryDirectory.appendingPathComponent("undertone-leftovers-\(UUID().uuidString)")
    layout = ContainerLayout(root: root)
    for directory in [layout.capture, layout.sessionAudio, layout.pending] {
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    }
  }

  override func tearDownWithError() throws {
    try? fm.removeItem(at: root)
  }

  /// `seconds` of 16 kHz PCM, last written `age` seconds before `now`.
  @discardableResult
  private func pcm(_ url: URL, seconds: Double = 2, age: TimeInterval = 120) throws -> URL {
    try Data(repeating: 1, count: Int(seconds * 32_000)).write(to: url)
    try fm.setAttributes([.modificationDate: now.addingTimeInterval(-age)], ofItemAtPath: url.path)
    return url
  }

  private func failure(_ id: String, warning: String = "There was no internet connection") -> PendingEntry {
    PendingEntry(
      id: id, createdAt: 1, rawText: "", text: "", durationMs: 2_000, wordCount: 0, language: nil,
      status: .error, warning: warning, engine: "inKeyboard", category: "personal"
    )
  }

  private func read(_ id: String) throws -> PendingEntry {
    try JSONDecoder().decode(PendingEntry.self, from: Data(contentsOf: layout.pending.appendingPathComponent("\(id).json")))
  }

  // MARK: Failures kept for Retry

  func testAFailureKeptForRetryLeavesTheKeyboardItsAudio() throws {
    let queue = PendingQueue(layout: layout)
    let audio = try pcm(layout.capture.appendingPathComponent("\(id).pcm"))
    try queue.write(failure(id), audio: audio, keepingAudio: true)
    XCTAssertTrue(fm.fileExists(atPath: audio.path), "the keyboard still needs it for Retry")
    XCTAssertEqual(try read(id).audioFile, "\(id).pcm")
    XCTAssertEqual(try Data(contentsOf: layout.pending.appendingPathComponent("\(id).pcm")), try Data(contentsOf: audio))

    // The app takes the queued copy; the keyboard's file is unaffected.
    try fm.removeItem(at: layout.pending.appendingPathComponent("\(id).pcm"))
    XCTAssertTrue(fm.fileExists(atPath: audio.path))

    // Failing again replaces the entry.
    try queue.write(failure(id, warning: "Rate limited"), audio: audio, keepingAudio: true)
    XCTAssertEqual(try read(id).warning, "Rate limited")
  }

  func testASuccessfulRetryReplacesTheQueuedFailure() throws {
    let queue = PendingQueue(layout: layout)
    let audio = try pcm(layout.capture.appendingPathComponent("\(id).pcm"))
    try queue.write(failure(id), audio: audio, keepingAudio: true)

    var success = failure(id)
    success.status = .pasted
    success.text = "Hello."
    success.warning = nil
    try queue.write(success, audio: audio)
    XCTAssertEqual(try read(id).status, .pasted)
    XCTAssertNil(try read(id).audioFile)
    XCTAssertFalse(fm.fileExists(atPath: layout.pending.appendingPathComponent("\(id).pcm").path), "the failure's audio goes too")
    XCTAssertFalse(fm.fileExists(atPath: audio.path))
  }

  // MARK: Orphaned audio

  func testOrphanedRecordingsBecomeFailuresInTheQueue() throws {
    let queue = PendingQueue(layout: layout)
    let sessionId = "0F8D2C1E-1111-4A2B-9C3D-123456789ABC"
    try pcm(layout.capture.appendingPathComponent("\(id).pcm"), seconds: 3)
    try pcm(layout.sessionAudio.appendingPathComponent("\(sessionId).pcm"))

    let queued = OrphanedAudio.sweep(sources: OrphanedAudio.sources(layout), queue: queue, live: [], historyEnabled: true, category: "work", now: now)
    XCTAssertEqual(Set(queued), [id, sessionId])
    let entry = try read(id)
    XCTAssertEqual(entry.status, .error)
    XCTAssertEqual(entry.engine, "inKeyboard")
    XCTAssertEqual(entry.durationMs, 3_000)
    XCTAssertEqual(entry.category, "work")
    XCTAssertEqual(entry.warning, OrphanedAudio.message)
    XCTAssertEqual(entry.createdAt, epochMilliseconds(now.addingTimeInterval(-120)) - 3_000)
    XCTAssertEqual(entry.audioFile, "\(id).pcm")
    XCTAssertEqual(try read(sessionId).engine, "session")
    XCTAssertEqual(try fm.contentsOfDirectory(atPath: layout.capture.path), [])
    XCTAssertEqual(try fm.contentsOfDirectory(atPath: layout.sessionAudio.path), [])
  }

  func testLiveAndFreshAudioIsLeftAlone() throws {
    let queue = PendingQueue(layout: layout)
    let fresh = "0F8D2C1E-1111-4A2B-9C3D-123456789ABC"
    try pcm(layout.capture.appendingPathComponent("\(id).pcm"))
    try pcm(layout.capture.appendingPathComponent("\(id).2.upload"))
    try pcm(layout.capture.appendingPathComponent("\(fresh).pcm"), age: 5)
    let queued = OrphanedAudio.sweep(sources: OrphanedAudio.sources(layout), queue: queue, live: [id], historyEnabled: true, category: "personal", now: now)
    XCTAssertEqual(queued, [])
    XCTAssertEqual(Set(try fm.contentsOfDirectory(atPath: layout.capture.path)), ["\(id).pcm", "\(id).2.upload", "\(fresh).pcm"])
  }

  func testWithHistoryOffOrAlreadyQueuedTheAudioIsDeleted() throws {
    let queue = PendingQueue(layout: layout)
    let queuedId = "0F8D2C1E-1111-4A2B-9C3D-123456789ABC"
    try queue.write(failure(queuedId))
    try pcm(layout.capture.appendingPathComponent("\(queuedId).pcm"))
    try pcm(layout.capture.appendingPathComponent("\(id).3.upload"))
    try pcm(layout.capture.appendingPathComponent("not_an_id.pcm"))
    XCTAssertEqual(OrphanedAudio.sweep(sources: OrphanedAudio.sources(layout), queue: queue, live: [], historyEnabled: true, category: "personal", now: now), [])
    XCTAssertEqual(try fm.contentsOfDirectory(atPath: layout.capture.path), [])

    try pcm(layout.sessionAudio.appendingPathComponent("\(id).pcm"))
    XCTAssertEqual(OrphanedAudio.sweep(sources: OrphanedAudio.sources(layout), queue: queue, live: [], historyEnabled: false, category: "personal", now: now), [])
    XCTAssertEqual(try fm.contentsOfDirectory(atPath: layout.sessionAudio.path), [])
    XCTAssertFalse(queue.contains(id: id))
  }

  func testTooShortRecordingsAreDeleted() throws {
    let queue = PendingQueue(layout: layout)
    try pcm(layout.capture.appendingPathComponent("\(id).pcm"), seconds: 0.1)
    XCTAssertEqual(OrphanedAudio.sweep(sources: OrphanedAudio.sources(layout), queue: queue, live: [], historyEnabled: true, category: "personal", now: now), [])
    XCTAssertEqual(try fm.contentsOfDirectory(atPath: layout.capture.path), [])
  }

  // MARK: Temporary files

  func testStaleTemporaryFilesAreSweptAndFreshOnesKept() throws {
    let stale = layout.pending.appendingPathComponent(".\(id).json.\(UUID().uuidString).tmp")
    let fresh = layout.pending.appendingPathComponent(".\(id).json.\(UUID().uuidString).tmp")
    let entry = layout.pending.appendingPathComponent("\(id).json")
    for url in [stale, fresh, entry] { try Data("{}".utf8).write(to: url) }
    try fm.setAttributes([.modificationDate: now.addingTimeInterval(-600)], ofItemAtPath: stale.path)
    try fm.setAttributes([.modificationDate: now.addingTimeInterval(-600)], ofItemAtPath: entry.path)
    try fm.setAttributes([.modificationDate: now.addingTimeInterval(-10)], ofItemAtPath: fresh.path)
    XCTAssertEqual(AtomicFile.removeStaleTemporaryFiles(in: layout.pending, now: now), 1)
    XCTAssertEqual(Set(try fm.contentsOfDirectory(atPath: layout.pending.path)), [fresh.lastPathComponent, entry.lastPathComponent])
  }

  func testEveryFolderAtomicFileWritesIntoIsSwept() {
    XCTAssertEqual(layout.atomicWriteDirectories.map(\.lastPathComponent), ["keyboard", "session", "handoff", "pending"])
  }
}
