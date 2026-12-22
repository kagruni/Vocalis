import XCTest
@testable import UndertoneKit

final class AudioAndTextTests: XCTestCase {
  private var root: URL!

  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("undertone-audio-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: root)
  }

  private func samples(_ values: [Int16]) -> Data {
    var data = Data()
    for value in values { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
    return data
  }

  func testPCMWriterAppendsAndMeters() throws {
    let writer = try PCMFileWriter(url: root.appendingPathComponent("a/capture.pcm"))
    let loud = samples(Array(repeating: 16_384, count: 800))
    try writer.append(loud)
    // An odd number of bytes is carried over to the next chunk, never split mid-sample.
    try writer.append(loud.prefix(1))
    try writer.append(loud.dropFirst().prefix(1599))
    writer.close()
    XCTAssertEqual(writer.byteCount, 3_200)
    XCTAssertEqual(writer.durationMs, 100)
    XCTAssertEqual(writer.peakLevel, 0.5, accuracy: 0.001)
    XCTAssertEqual(try Data(contentsOf: writer.url).count, 3_200)
  }

  func testSilenceStaysBelowTheThreshold() {
    var meter = LevelMeter()
    _ = meter.add(littleEndianSamples: samples(Array(repeating: 20, count: 1600)))
    XCTAssertLessThan(meter.peak, DictationMachine.silenceLevel)
  }

  func testWAVHeader() {
    let header = WAV.header(dataBytes: 32_000)
    XCTAssertEqual(header.count, 44)
    XCTAssertEqual(String(data: header.prefix(4), encoding: .ascii), "RIFF")
    XCTAssertEqual(String(data: header.subdata(in: 8..<12), encoding: .ascii), "WAVE")
    let rate = header.subdata(in: 24..<28).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
    XCTAssertEqual(UInt32(littleEndian: rate), 16_000)
    let size = header.subdata(in: 40..<44).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
    XCTAssertEqual(UInt32(littleEndian: size), 32_000)
  }

  func testMultipartUploadFile() throws {
    let pcm = root.appendingPathComponent("in.pcm")
    try samples([1, 2, 3]).write(to: pcm)
    let destination = root.appendingPathComponent("upload.bin")
    let contentType = try MultipartUpload.write(fields: [("model", "whisper-1"), ("keywords[]", "Undertone")], pcm: pcm, to: destination, boundary: "XYZ")
    XCTAssertEqual(contentType, "multipart/form-data; boundary=XYZ")
    let body = try Data(contentsOf: destination)
    let text = String(decoding: body, as: UTF8.self)
    XCTAssertTrue(text.hasPrefix("--XYZ\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n"))
    XCTAssertTrue(text.contains("name=\"keywords[]\"\r\n\r\nUndertone\r\n"))
    XCTAssertTrue(text.contains("filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFF"))
    XCTAssertTrue(text.hasSuffix("\r\n--XYZ--\r\n"))
    let fieldsPart = "--XYZ\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n".utf8.count
      + "--XYZ\r\nContent-Disposition: form-data; name=\"keywords[]\"\r\n\r\nUndertone\r\n".utf8.count
      + "--XYZ\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8.count
    XCTAssertEqual(body.count, fieldsPart + 44 + 6 + "\r\n--XYZ--\r\n".utf8.count)
  }

  func testDownsamplerHalvesAt32kHz() {
    let pcm = Downsampler.toPCM16([0.5, 0.5, -0.5, -0.5], from: 32_000)
    XCTAssertEqual(pcm.count, 4)
    let values = pcm.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }.map { Int16(littleEndian: $0) }
    XCTAssertEqual(values, [16_383, -16_384])
  }

  func testUndoDeletesWhenNothingMoved() {
    var undo = InsertionUndo()
    XCTAssertEqual(undo.plan(contextBeforeCursor: "x"), .nothingToUndo)
    undo.didInsert("Hello there.", contextBeforeCursorAfterwards: "Hi. Hello there.")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Hi. Hello there."), .deleteBackward(count: 12))
  }

  func testUndoOffersTheClipboardWhenTheCursorMoved() {
    var undo = InsertionUndo()
    undo.didInsert("Hello there.", contextBeforeCursorAfterwards: "Hi. Hello there.")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Hi. "), .offerOnClipboard("Hello there."))
    undo.didTypeSomethingElse()
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Hi. Hello there."), .offerOnClipboard("Hello there."))
    undo.didUndo()
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Hi. "), .nothingToUndo)
  }

  func testUndoCountsCharactersNotBytes() {
    var undo = InsertionUndo()
    undo.didInsert("Café 👋🏽", contextBeforeCursorAfterwards: "Café 👋🏽")
    XCTAssertEqual(undo.plan(contextBeforeCursor: "Café 👋🏽"), .deleteBackward(count: 6))
  }

  func testAutoCapitalization() {
    XCTAssertTrue(TypingRules.shouldCapitalize(contextBefore: nil))
    XCTAssertTrue(TypingRules.shouldCapitalize(contextBefore: ""))
    XCTAssertTrue(TypingRules.shouldCapitalize(contextBefore: "Done. "))
    XCTAssertTrue(TypingRules.shouldCapitalize(contextBefore: "Really? "))
    XCTAssertTrue(TypingRules.shouldCapitalize(contextBefore: "line\n"))
    XCTAssertFalse(TypingRules.shouldCapitalize(contextBefore: "hello "))
    XCTAssertFalse(TypingRules.shouldCapitalize(contextBefore: "Done."))
    XCTAssertFalse(TypingRules.shouldCapitalize(contextBefore: "e.g"))
  }

  func testDoubleSpacePeriod() {
    XCTAssertTrue(TypingRules.shouldInsertPeriodForDoubleSpace(contextBefore: "hello "))
    XCTAssertFalse(TypingRules.shouldInsertPeriodForDoubleSpace(contextBefore: "hello. "))
    XCTAssertFalse(TypingRules.shouldInsertPeriodForDoubleSpace(contextBefore: " "))
    XCTAssertFalse(TypingRules.shouldInsertPeriodForDoubleSpace(contextBefore: "hello"))
  }

  func testLeadingSpaceBeforeDictatedText() {
    XCTAssertEqual(TypingRules.leadingSpace(contextBefore: "Hello", insertion: "world"), " ")
    XCTAssertEqual(TypingRules.leadingSpace(contextBefore: "Hello ", insertion: "world"), "")
    XCTAssertEqual(TypingRules.leadingSpace(contextBefore: "Hello", insertion: ", world"), "")
    XCTAssertEqual(TypingRules.leadingSpace(contextBefore: "(", insertion: "aside"), "")
    XCTAssertEqual(TypingRules.leadingSpace(contextBefore: nil, insertion: "Start"), "")
  }
}
