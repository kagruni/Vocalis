// Copied from native/UndertoneKit/Sources/UndertoneKit/SharedContract.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Names the app, the keyboard and the session share: files in the App Group container, Darwin
/// notifications, deep links and Keychain items. The TypeScript side has the same values in
/// apps/mobile/src/lib/keyboard/contract.ts; a unit test compares the two.
public enum SharedContract {
  /// Bumped when a file's shape changes in a way an older reader would misread.
  public static let schemaVersion = 1

  // Files and folders, relative to the App Group container.

  /// What the keyboard needs from the app's settings and database, written by the app.
  public static let snapshotFile = "keyboard/snapshot.json"
  /// Written by the keyboard each time it appears with Full Access, so the app can tell that the
  /// keyboard is added and allowed to reach the container.
  public static let keyboardStatusFile = "keyboard/status.json"
  /// Style choices from the keyboard's style chip. Written and read by the keyboard only.
  public static let rememberedStylesFile = "keyboard/styles.json"
  /// The last transcript, for "paste last". Kept only while history is on.
  public static let lastTranscriptFile = "keyboard/last.json"
  /// Audio being captured by the keyboard (engine A), before it is processed.
  public static let captureDirectory = "keyboard/capture"
  /// Finished keyboard dictations waiting for the app to add them to History.
  public static let pendingDirectory = "pending"
  /// Engine B: what the keyboard asks the session for.
  public static let sessionCommandFile = "session/command.json"
  /// Engine B: what the session is doing, refreshed at least once a second while it runs.
  public static let sessionStateFile = "session/state.json"
  /// Engine B: audio recorded by the session for the keyboard.
  public static let sessionAudioDirectory = "session/audio"
  /// Engine C: context for a dictation the keyboard asked the app to record.
  public static let handoffRequestFile = "handoff/request.json"
  /// Engine C: the finished text, for the keyboard's Insert button.
  public static let handoffResultFile = "handoff/result.json"

  /// Darwin notifications. They carry no payload; the matching file holds the data.
  public enum Notification {
    public static let snapshotChanged = "com.undertone.mobile.keyboard.snapshot-changed"
    public static let pendingAdded = "com.undertone.mobile.keyboard.pending-added"
    public static let sessionCommand = "com.undertone.mobile.session.command"
    public static let sessionState = "com.undertone.mobile.session.state"
    public static let handoffResult = "com.undertone.mobile.handoff.result"
  }

  /// Deep links into the app. Opening the app from the keyboard needs Full Access.
  public enum Link {
    /// Start a background session (engine B) and begin recording the dictation in the command file.
    public static let session = "undertone://keyboard/session"
    /// Record one dictation in the app (engine C); context is in the handoff request file.
    public static let record = "undertone://keyboard/record"
    /// Keyboard setup and microphone permission.
    public static let setup = "undertone://keyboard/setup"
  }

  /// API keys in the shared Keychain group. Generic passwords: service + account.
  public enum Keychain {
    public static let service = "com.undertone.mobile.keys"
    public static let transcriptionAccount = "transcription"
    public static let cleanupAccount = "cleanup"
  }

  /// Info.plist keys both targets carry, filled in from identity.js.
  public enum InfoKey {
    public static let appGroup = "UndertoneAppGroup"
    public static let keychainGroup = "UndertoneKeychainGroup"
  }
}

/// Paths inside the App Group container.
public struct ContainerLayout {
  public let root: URL

  public init(root: URL) {
    self.root = root
  }

  public func url(_ relativePath: String) -> URL {
    root.appendingPathComponent(relativePath)
  }

  public var snapshot: URL { url(SharedContract.snapshotFile) }
  public var keyboardStatus: URL { url(SharedContract.keyboardStatusFile) }
  public var rememberedStyles: URL { url(SharedContract.rememberedStylesFile) }
  public var lastTranscript: URL { url(SharedContract.lastTranscriptFile) }
  public var capture: URL { url(SharedContract.captureDirectory) }
  public var pending: URL { url(SharedContract.pendingDirectory) }
  public var sessionCommand: URL { url(SharedContract.sessionCommandFile) }
  public var sessionState: URL { url(SharedContract.sessionStateFile) }
  public var sessionAudio: URL { url(SharedContract.sessionAudioDirectory) }
  public var handoffRequest: URL { url(SharedContract.handoffRequestFile) }
  public var handoffResult: URL { url(SharedContract.handoffResultFile) }

  /// Every folder `AtomicFile` writes into, for sweeping up after a crash.
  public var atomicWriteDirectories: [URL] {
    let files = [
      SharedContract.snapshotFile, SharedContract.keyboardStatusFile, SharedContract.rememberedStylesFile,
      SharedContract.lastTranscriptFile, SharedContract.sessionCommandFile, SharedContract.sessionStateFile,
      SharedContract.handoffRequestFile, SharedContract.handoffResultFile,
    ]
    var seen = Set<String>()
    let folders = files.map { $0.split(separator: "/").dropLast().joined(separator: "/") } + [SharedContract.pendingDirectory]
    return folders.filter { seen.insert($0).inserted }.map(url)
  }
}

/// Writes go to a temporary file and are renamed into place, so a reader in the other process
/// never sees half a file.
public enum AtomicFile {
  public static func write(_ data: Data, to url: URL, fileManager: FileManager = .default) throws {
    let directory = url.deletingLastPathComponent()
    try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    let temporary = directory.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
    try data.write(to: temporary)
    do {
      if fileManager.fileExists(atPath: url.path) {
        _ = try fileManager.replaceItemAt(url, withItemAt: temporary)
      } else {
        try fileManager.moveItem(at: temporary, to: url)
      }
    } catch {
      try? fileManager.removeItem(at: temporary)
      throw error
    }
  }

  public static func writeJSON<T: Encodable>(_ value: T, to url: URL, fileManager: FileManager = .default) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try write(try encoder.encode(value), to: url, fileManager: fileManager)
  }

  /// Removes temporary files a crash left behind (`.<name>.<uuid>.tmp`) once they are older than
  /// `age`, so a write still in progress in the other process is never touched. Returns how many.
  @discardableResult
  public static func removeStaleTemporaryFiles(in directory: URL, olderThan age: TimeInterval = 5 * 60, now: Date = Date(), fileManager: FileManager = .default) -> Int {
    let names = (try? fileManager.contentsOfDirectory(atPath: directory.path)) ?? []
    var removed = 0
    for name in names where name.hasPrefix(".") && name.hasSuffix(".tmp") {
      let url = directory.appendingPathComponent(name)
      guard let modified = modificationDate(of: url, fileManager: fileManager), now.timeIntervalSince(modified) >= age else { continue }
      if (try? fileManager.removeItem(at: url)) != nil { removed += 1 }
    }
    return removed
  }

  /// `nil` when the file is missing or does not decode.
  public static func readJSON<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }
}

/// When a file was last written, or `nil` if it is missing.
public func modificationDate(of url: URL, fileManager: FileManager = .default) -> Date? {
  (try? fileManager.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
}

/// Milliseconds since 1970, the unit every shared file uses for times (as JavaScript does).
public func epochMilliseconds(_ date: Date = Date()) -> Int64 {
  Int64((date.timeIntervalSince1970 * 1000).rounded())
}
