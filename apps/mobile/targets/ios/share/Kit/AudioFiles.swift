// Copied from native/UndertoneKit/Sources/UndertoneKit/AudioFiles.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// The one audio format everything shares: mono, 16-bit little-endian PCM at 16 kHz.
public enum PCMFormat {
  public static let sampleRate = 16_000
  public static let bytesPerSample = 2

  public static func durationMs(byteCount: Int) -> Int {
    byteCount / bytesPerSample * 1000 / sampleRate
  }
}

/// Appends PCM to a file as it arrives, so a five-minute recording never sits in the keyboard's
/// memory. Also tracks the level the UI shows and the peak the silence check needs. Writes use
/// the throwing `write(contentsOf:)`: the older `write(_:)` raises an Objective-C exception on a
/// full disk, which Swift cannot catch and which would crash the keyboard.
public final class PCMFileWriter {
  public let url: URL
  private let handle: FileHandle
  private var meter = LevelMeter()
  public private(set) var byteCount = 0
  private var carry: UInt8?

  public init(url: URL, fileManager: FileManager = .default) throws {
    self.url = url
    try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    if fileManager.fileExists(atPath: url.path) { try fileManager.removeItem(at: url) }
    guard fileManager.createFile(atPath: url.path, contents: nil) else {
      throw CocoaError(.fileWriteUnknown)
    }
    handle = try FileHandle(forWritingTo: url)
  }

  /// Appends little-endian 16-bit samples. Returns the level of this chunk, 0…1. Throws when the
  /// file cannot grow (the phone is out of storage); what was written before stays usable.
  @discardableResult
  public func append(_ data: Data) throws -> Double {
    guard !data.isEmpty else { return meter.lastLevel }
    var bytes = data
    if let carry {
      bytes.insert(carry, at: bytes.startIndex)
      self.carry = nil
    }
    if bytes.count % 2 == 1 {
      carry = bytes.removeLast()
    }
    try handle.write(contentsOf: bytes)
    byteCount += bytes.count
    return meter.add(littleEndianSamples: bytes)
  }

  public var durationMs: Int { PCMFormat.durationMs(byteCount: byteCount) }
  public var peakLevel: Double { meter.peak }

  public func close() {
    try? handle.close()
  }
}

/// RMS level of 50 ms windows, as the app's own recorder reports it.
public struct LevelMeter {
  public static let windowSamples = PCMFormat.sampleRate / 20

  private var sumOfSquares: Double = 0
  private var count = 0
  public private(set) var peak: Double = 0
  public private(set) var lastLevel: Double = 0

  public init() {}

  /// Feeds samples; returns the most recent complete window's level.
  public mutating func add(littleEndianSamples data: Data) -> Double {
    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      var index = 0
      while index + 1 < raw.count {
        let value = Int16(bitPattern: UInt16(raw[index]) | (UInt16(raw[index + 1]) << 8))
        add(sample: value)
        index += 2
      }
    }
    return lastLevel
  }

  public mutating func add(sample: Int16) {
    let normalized = Double(sample) / 32768
    sumOfSquares += normalized * normalized
    count += 1
    if count >= Self.windowSamples {
      lastLevel = (sumOfSquares / Double(count)).squareRoot()
      peak = max(peak, lastLevel)
      sumOfSquares = 0
      count = 0
    }
  }
}

public enum WAV {
  /// A 44-byte RIFF header for `dataBytes` of mono 16-bit PCM.
  public static func header(dataBytes: Int, sampleRate: Int = PCMFormat.sampleRate) -> Data {
    var data = Data()
    func append(_ string: String) { data.append(contentsOf: Array(string.utf8)) }
    func append32(_ value: UInt32) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
    func append16(_ value: UInt16) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
    let byteRate = UInt32(sampleRate * PCMFormat.bytesPerSample)
    append("RIFF")
    append32(UInt32(36 + dataBytes))
    append("WAVE")
    append("fmt ")
    append32(16)
    append16(1) // PCM
    append16(1) // mono
    append32(UInt32(sampleRate))
    append32(byteRate)
    append16(UInt16(PCMFormat.bytesPerSample))
    append16(16)
    append("data")
    append32(UInt32(dataBytes))
    return data
  }
}

/// Builds a `multipart/form-data` upload for `/audio/transcriptions` on disk: the form fields the
/// core bundle chose, then the PCM wrapped as a WAV file. URLSession uploads it from the file, so
/// the audio is never held in memory twice.
public enum MultipartUpload {
  public static func write(fields: [(String, String)], pcm: URL, to destination: URL, boundary: String = "----undertone\(UUID().uuidString)") throws -> String {
    let fileManager = FileManager.default
    try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    if fileManager.fileExists(atPath: destination.path) { try fileManager.removeItem(at: destination) }
    guard fileManager.createFile(atPath: destination.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
    let output = try FileHandle(forWritingTo: destination)
    defer { try? output.close() }

    func write(_ string: String) throws { try output.write(contentsOf: Data(string.utf8)) }
    for (name, value) in fields {
      try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(escape(name))\"\r\n\r\n\(value)\r\n")
    }
    let pcmBytes = (try fileManager.attributesOfItem(atPath: pcm.path)[.size] as? NSNumber)?.intValue ?? 0
    try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n")
    try output.write(contentsOf: WAV.header(dataBytes: pcmBytes))
    let input = try FileHandle(forReadingFrom: pcm)
    defer { try? input.close() }
    while let chunk = try input.read(upToCount: 256 * 1024), !chunk.isEmpty {
      try output.write(contentsOf: chunk)
    }
    try write("\r\n--\(boundary)--\r\n")
    return "multipart/form-data; boundary=\(boundary)"
  }

  private static func escape(_ name: String) -> String {
    name.replacingOccurrences(of: "\"", with: "%22").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
  }
}

/// Converts float samples at any rate to 16 kHz Int16 by averaging (good enough for speech; the
/// web page in engine A does the same in its worklet).
public enum Downsampler {
  public static func toPCM16(_ samples: [Float], from sourceRate: Double) -> Data {
    guard sourceRate > 0, !samples.isEmpty else { return Data() }
    let ratio = sourceRate / Double(PCMFormat.sampleRate)
    let outputCount = Int(Double(samples.count) / ratio)
    var output = Data(capacity: outputCount * 2)
    for index in 0..<outputCount {
      let start = Int(Double(index) * ratio)
      let end = min(samples.count, max(start + 1, Int(Double(index + 1) * ratio)))
      var sum: Float = 0
      for sample in samples[start..<end] { sum += sample }
      let value = max(-1, min(1, sum / Float(end - start)))
      let int = Int16(value < 0 ? value * 32768 : value * 32767)
      withUnsafeBytes(of: int.littleEndian) { output.append(contentsOf: $0) }
    }
    return output
  }
}
