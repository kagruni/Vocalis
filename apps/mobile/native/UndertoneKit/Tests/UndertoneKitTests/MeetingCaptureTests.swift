import XCTest
@testable import UndertoneKit

final class MeetingCaptureTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("undertone-meeting-\(UUID().uuidString)")
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: root)
  }

  private func silence(ms: Int) -> Data {
    Data(count: PCMFormat.sampleRate * ms / 1000 * PCMFormat.bytesPerSample)
  }

  private func manifest() throws -> MeetingManifest {
    let data = try Data(contentsOf: root.appendingPathComponent(MeetingCaptureLayout.manifestName))
    return try JSONDecoder().decode(MeetingManifest.self, from: data)
  }

  private func partSizes() throws -> [String: Int] {
    let names = try FileManager.default.contentsOfDirectory(atPath: root.path).filter(MeetingCaptureLayout.isPartName)
    var sizes: [String: Int] = [:]
    for name in names {
      sizes[name] = (try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent(name).path)[.size] as? NSNumber)?.intValue
    }
    return sizes
  }

  func testPartNamesSortWithTheAudio() {
    XCTAssertEqual(MeetingCaptureLayout.partName(0), "part-00000.pcm")
    XCTAssertEqual(MeetingCaptureLayout.partName(123), "part-00123.pcm")
    XCTAssertTrue(MeetingCaptureLayout.isPartName("part-00001.pcm"))
    XCTAssertFalse(MeetingCaptureLayout.isPartName("capture.json"))
  }

  func testRollsOverToANewFileEveryMinute() throws {
    let writer = try MeetingPartWriter(directory: root, manifest: MeetingManifest(meetingId: "m1", title: "Visit", startedAt: 1_000))
    XCTAssertEqual(try manifest().state, "recording")
    // 2 min 30 s in uneven pieces, one of them split mid-sample.
    let audio = silence(ms: 150_000)
    try writer.append(audio.prefix(7))
    try writer.append(audio.dropFirst(7).prefix(1_000_001))
    try writer.append(audio.dropFirst(1_000_008))
    XCTAssertEqual(writer.recordedMs, 150_000)
    let bytesPerMinute = MeetingCaptureLayout.partSamples * PCMFormat.bytesPerSample
    XCTAssertEqual(try partSizes(), [
      "part-00000.pcm": bytesPerMinute,
      "part-00001.pcm": bytesPerMinute,
      "part-00002.pcm": bytesPerMinute / 2,
    ])
    // The manifest is rewritten each time a minute fills up.
    XCTAssertEqual(try manifest().recordedMs, 120_000)
    try writer.stop()
    XCTAssertEqual(try manifest().recordedMs, 150_000)
    XCTAssertEqual(try manifest().state, "stopped")
  }

  func testPausesBecomeGapsAtTheRecordedPosition() throws {
    let writer = try MeetingPartWriter(directory: root, manifest: MeetingManifest(meetingId: "m1", title: "Visit", startedAt: 1_000))
    try writer.append(silence(ms: 2_000))
    let start = Date(timeIntervalSince1970: 100)
    try writer.pause(reason: "phone call", at: start)
    XCTAssertEqual(try manifest().state, "paused")
    XCTAssertEqual(try manifest().pausedReason, "phone call")
    let gap = try writer.resume(at: start.addingTimeInterval(95))
    XCTAssertEqual(gap, MeetingGap(atMs: 2_000, gapMs: 95_000, reason: "phone call"))
    XCTAssertNil(try writer.resume())
    try writer.append(silence(ms: 1_000))
    // Stopping while paused closes the gap too.
    try writer.pause(reason: nil, at: start.addingTimeInterval(200))
    try writer.stop(at: start.addingTimeInterval(210))
    let saved = try manifest()
    XCTAssertEqual(saved.gaps, [gap!, MeetingGap(atMs: 3_000, gapMs: 10_000, reason: nil)])
    XCTAssertEqual(saved.state, "stopped")
    XCTAssertNil(saved.pausedAt)
  }

  func testManifestKeysMatchTheContract() throws {
    _ = try MeetingPartWriter(directory: root, manifest: MeetingManifest(meetingId: "m1", title: "Visit", startedAt: 1_000))
    let object = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("capture.json"))) as? [String: Any]
    XCTAssertEqual(Set(object?.keys ?? [:].keys), ["version", "meetingId", "title", "sampleRate", "startedAt", "state", "recordedMs", "partMs", "gaps"])
    XCTAssertEqual(object?["partMs"] as? Int, 60_000)
    XCTAssertEqual(object?["sampleRate"] as? Int, 16_000)
  }
}
