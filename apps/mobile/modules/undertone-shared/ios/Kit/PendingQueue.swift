// Copied from native/UndertoneKit/Sources/UndertoneKit/PendingQueue.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// One finished keyboard dictation, waiting for the app to add it to History. The app reads these
/// in apps/mobile/src/lib/keyboard/pendingQueue.ts. The keyboard never writes the database:
/// two processes writing one SQLite file is how databases get damaged.
public struct PendingEntry: Codable, Equatable {
  public enum Status: String, Codable, Equatable {
    /// Typed into the field.
    case pasted
    /// Left on the clipboard (the share sheet's Polish, or a field the text could not go into).
    case copied
    /// An answer that was only shown (the share sheet's Ask).
    case shown
    /// Failed; the audio is attached so History can retry it.
    case error
  }

  public var version: Int
  public var id: String
  /// Epoch milliseconds.
  public var createdAt: Int64
  /// `dictation`, `command`, `polish` or `lens` (a question about a picture or text).
  public var mode: String
  public var rawText: String
  public var text: String
  public var durationMs: Int
  public var wordCount: Int
  public var language: String?
  public var status: Status
  public var warning: String?
  /// File name of the raw PCM (16 kHz mono 16-bit little-endian) next to this entry, or `nil`.
  public var audioFile: String?
  /// `inKeyboard`, `session` or `app`.
  public var engine: String
  /// The app category the dictation was cleaned up for.
  public var category: String
  /// A standing rule spoken in command mode, for the app to save. Omitted otherwise.
  public var rule: SpokenRule?

  public init(
    id: String,
    createdAt: Int64,
    mode: String = "dictation",
    rawText: String,
    text: String,
    durationMs: Int,
    wordCount: Int,
    language: String?,
    status: Status,
    warning: String?,
    audioFile: String? = nil,
    engine: String,
    category: String,
    rule: SpokenRule? = nil
  ) {
    self.version = SharedContract.schemaVersion
    self.id = id
    self.createdAt = createdAt
    self.mode = mode
    self.rawText = rawText
    self.text = text
    self.durationMs = durationMs
    self.wordCount = wordCount
    self.language = language
    self.status = status
    self.warning = warning
    self.audioFile = audioFile
    self.engine = engine
    self.category = category
    self.rule = rule
  }

  /// "Never store data locally": no text, no audio, only what the stats need.
  public func withoutContent() -> PendingEntry {
    var copy = self
    copy.rawText = ""
    copy.text = ""
    copy.warning = nil
    copy.audioFile = nil
    return copy
  }
}

public enum PendingQueueError: Error, Equatable {
  case invalidId(String)
}

/// Writes finished dictations to `pending/` in the App Group container: the audio first (if any),
/// then `<id>.json`, renamed into place last. A JSON file that exists is therefore complete, and
/// the audio it names is already there.
public struct PendingQueue {
  public let directory: URL
  private let fileManager: FileManager

  public init(directory: URL, fileManager: FileManager = .default) {
    self.directory = directory
    self.fileManager = fileManager
  }

  public init(layout: ContainerLayout, fileManager: FileManager = .default) {
    self.init(directory: layout.pending, fileManager: fileManager)
  }

  /// Adds an entry, replacing an earlier one with the same id. `audio` is moved into the queue
  /// when the entry is a failure, so History can retry it; for a success it is deleted, along
  /// with any audio an earlier failed attempt left here. Callers pass no audio when history is off.
  ///
  /// `keepingAudio` leaves `audio` where it is and queues a hard link (or a copy) instead: a
  /// failure still on screen with Retry is queued at once, so it survives the keyboard being
  /// closed, while the keyboard keeps its own file for the retry.
  @discardableResult
  public func write(_ entry: PendingEntry, audio: URL? = nil, keepingAudio: Bool = false) throws -> URL {
    guard Self.isSafeId(entry.id) else { throw PendingQueueError.invalidId(entry.id) }
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    var entry = entry
    entry.audioFile = nil
    let name = "\(entry.id).pcm"
    let target = directory.appendingPathComponent(name)
    if fileManager.fileExists(atPath: target.path) { try fileManager.removeItem(at: target) }
    if let audio, entry.status == .error {
      if keepingAudio {
        do {
          try fileManager.linkItem(at: audio, to: target)
        } catch {
          try fileManager.copyItem(at: audio, to: target)
        }
      } else {
        try fileManager.moveItem(at: audio, to: target)
      }
      entry.audioFile = name
    } else if let audio, !keepingAudio {
      try? fileManager.removeItem(at: audio)
    }
    let url = directory.appendingPathComponent("\(entry.id).json")
    try AtomicFile.writeJSON(entry, to: url, fileManager: fileManager)
    return url
  }

  /// Whether an entry for `id` is waiting.
  public func contains(id: String) -> Bool {
    Self.isSafeId(id) && fileManager.fileExists(atPath: directory.appendingPathComponent("\(id).json").path)
  }

  /// Entry files currently waiting, oldest name first. Temporary files are skipped.
  public func entries() -> [URL] {
    let names = (try? fileManager.contentsOfDirectory(atPath: directory.path)) ?? []
    return names
      .filter { $0.hasSuffix(".json") && !$0.hasPrefix(".") }
      .sorted()
      .map { directory.appendingPathComponent($0) }
  }

  /// Ids become file names, so only UUID-like ids are accepted.
  static func isSafeId(_ id: String) -> Bool {
    !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
  }
}
