// Copied from native/UndertoneKit/Sources/UndertoneKit/MeetingCapture.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// How a Notetaker recording is kept on disk while it runs: one folder
/// per meeting, holding the audio in one-minute files and a small manifest. Nothing waits in
/// memory, so a crash or a killed app loses at most the last fraction of a second, and the app
/// offers the rest for processing on the next launch. The same layout is written by the Android
/// recorder (`MeetingParts.kt`) and read by `src/lib/meetings/audioParts.ts`.
public enum MeetingCaptureLayout {
  public static let manifestName = "capture.json"
  /// Audio per part file: one minute.
  public static let partMs = 60_000
  public static var partSamples: Int { PCMFormat.sampleRate * partMs / 1000 }

  /// `part-00000.pcm`, `part-00001.pcm`, … Sorting the names sorts the audio.
  public static func partName(_ index: Int) -> String {
    let digits = String(index)
    return "part-" + String(repeating: "0", count: max(0, 5 - digits.count)) + digits + ".pcm"
  }

  public static func isPartName(_ name: String) -> Bool {
    name.hasPrefix("part-") && name.hasSuffix(".pcm")
  }
}

/// A pause in a recording: from `atMs` of recorded audio, nothing was recorded for `gapMs` of
/// wall-clock time.
public struct MeetingGap: Codable, Equatable {
  public var atMs: Int
  public var gapMs: Int
  public var reason: String?

  public init(atMs: Int, gapMs: Int, reason: String?) {
    self.atMs = atMs
    self.gapMs = gapMs
    self.reason = reason
  }
}

/// `capture.json`. `recordedMs` is only as fresh as the last write; the part files' sizes are the
/// truth after a crash.
public struct MeetingManifest: Codable, Equatable {
  public static let currentVersion = 1

  public var version: Int
  public var meetingId: String
  public var title: String
  public var sampleRate: Int
  /// Epoch milliseconds.
  public var startedAt: Int64
  /// `recording`, `paused` or `stopped`.
  public var state: String
  public var recordedMs: Int
  public var partMs: Int
  public var gaps: [MeetingGap]
  /// While paused: why, and since when (epoch ms).
  public var pausedReason: String?
  public var pausedAt: Int64?

  public init(meetingId: String, title: String, startedAt: Int64) {
    version = Self.currentVersion
    self.meetingId = meetingId
    self.title = title
    sampleRate = PCMFormat.sampleRate
    self.startedAt = startedAt
    state = "recording"
    recordedMs = 0
    partMs = MeetingCaptureLayout.partMs
    gaps = []
  }
}

/// Appends audio to the meeting's folder, starting a new part file every minute and rewriting
/// the manifest whenever a part fills up, the recording pauses or resumes, or it stops. Not
/// thread-safe: the recorder calls it from one queue.
public final class MeetingPartWriter {
  public let directory: URL
  public private(set) var manifest: MeetingManifest
  private let fileManager: FileManager
  private var current: FileHandle?
  private var partIndex = 0
  private var samplesInPart = 0
  private var totalSamples = 0
  private var carry: UInt8?
  private var meter = LevelMeter()

  public init(directory: URL, manifest: MeetingManifest, fileManager: FileManager = .default) throws {
    self.directory = directory
    self.manifest = manifest
    self.fileManager = fileManager
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    try writeManifest()
  }

  public var recordedMs: Int { totalSamples * 1000 / PCMFormat.sampleRate }

  /// Appends little-endian 16-bit samples, rolling over to the next part file as needed. Returns
  /// the level of the latest 50 ms. Throws when storage is full; what was written stays usable.
  @discardableResult
  public func append(_ data: Data) throws -> Double {
    guard !data.isEmpty else { return meter.lastLevel }
    var bytes = data
    if let carry {
      bytes.insert(carry, at: bytes.startIndex)
      self.carry = nil
    }
    if bytes.count % 2 == 1 { carry = bytes.removeLast() }
    var offset = bytes.startIndex
    while offset < bytes.endIndex {
      let room = (MeetingCaptureLayout.partSamples - samplesInPart) * PCMFormat.bytesPerSample
      let take = min(room, bytes.endIndex - offset)
      let handle = try openPart()
      try handle.write(contentsOf: bytes[offset..<(offset + take)])
      samplesInPart += take / PCMFormat.bytesPerSample
      totalSamples += take / PCMFormat.bytesPerSample
      offset += take
      if samplesInPart >= MeetingCaptureLayout.partSamples { try finishPart() }
    }
    return meter.add(littleEndianSamples: bytes)
  }

  /// Recording stopped for a while (a call, Siri). Writes the manifest so a crash meanwhile
  /// still knows.
  public func pause(reason: String?, at date: Date = Date()) throws {
    guard manifest.state == "recording" else { return }
    manifest.state = "paused"
    manifest.pausedReason = reason
    manifest.pausedAt = epochMilliseconds(date)
    try? current?.synchronize()
    try writeManifest()
  }

  /// Recording carries on. Returns the gap it leaves, or `nil` when it was not paused.
  @discardableResult
  public func resume(at date: Date = Date()) throws -> MeetingGap? {
    guard manifest.state == "paused" else { return nil }
    let since = manifest.pausedAt ?? epochMilliseconds(date)
    let gap = MeetingGap(atMs: recordedMs, gapMs: max(0, Int(epochMilliseconds(date) - since)), reason: manifest.pausedReason)
    manifest.gaps.append(gap)
    manifest.state = "recording"
    manifest.pausedReason = nil
    manifest.pausedAt = nil
    try writeManifest()
    return gap
  }

  /// Closes the last part and marks the recording finished. A pause still open becomes a gap.
  public func stop(at date: Date = Date()) throws {
    if manifest.state == "paused" { _ = try resume(at: date) }
    try? current?.synchronize()
    try? current?.close()
    current = nil
    manifest.state = "stopped"
    try writeManifest()
  }

  public func setTitle(_ title: String) throws {
    manifest.title = title
    try writeManifest()
  }

  private func openPart() throws -> FileHandle {
    if let current { return current }
    let url = directory.appendingPathComponent(MeetingCaptureLayout.partName(partIndex))
    if !fileManager.fileExists(atPath: url.path) {
      guard fileManager.createFile(atPath: url.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
    }
    let handle = try FileHandle(forWritingTo: url)
    try handle.seekToEnd()
    current = handle
    return handle
  }

  private func finishPart() throws {
    try current?.synchronize()
    try current?.close()
    current = nil
    partIndex += 1
    samplesInPart = 0
    try writeManifest()
  }

  private func writeManifest() throws {
    manifest.recordedMs = recordedMs
    try AtomicFile.writeJSON(manifest, to: directory.appendingPathComponent(MeetingCaptureLayout.manifestName), fileManager: fileManager)
  }
}
