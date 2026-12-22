// Copied from native/UndertoneKit/Sources/UndertoneKit/SessionProtocol.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Engine B: the app keeps a background audio session alive (a "session") and records for the
/// keyboard on request. The keyboard writes a command file and posts `sessionCommand`; the app
/// writes the state file and posts `sessionState`. The state file is refreshed at least once a
/// second while the session runs, which doubles as its heartbeat.
public struct SessionCommand: Codable, Equatable {
  public enum Action: String, Codable, Equatable {
    /// Start recording `dictationId`.
    case start
    /// Stop recording and hand over the audio.
    case stop
    /// Stop recording and throw the audio away.
    case cancel
    /// End the whole session (the microphone goes off).
    case endSession
  }

  public var id: String
  public var action: Action
  public var dictationId: String
  /// Epoch milliseconds. Commands older than `SessionCommand.maxAge` are ignored, so a stale
  /// command never starts the microphone.
  public var issuedAt: Int64
  /// The language for on-device partial text, `auto` or an ISO 639-1 code.
  public var language: String

  public static let maxAgeMs: Int64 = 15_000

  public init(id: String = UUID().uuidString, action: Action, dictationId: String, issuedAt: Int64 = epochMilliseconds(), language: String = "auto") {
    self.id = id
    self.action = action
    self.dictationId = dictationId
    self.issuedAt = issuedAt
    self.language = language
  }

  public func isFresh(now: Int64) -> Bool {
    now - issuedAt <= Self.maxAgeMs && issuedAt - now <= 2_000
  }
}

/// How long a background session may keep the microphone open. Until the app shows the session
/// in a Live Activity (phase 5), every session ends by itself within the hour: an open-ended
/// background microphone is what App Review questions.
public enum SessionLength {
  public static let maxMinutes = 60
  public static let defaultMinutes = 15

  /// The length to use for a requested one; `nil` (the old "until I stop it") means the maximum.
  public static func minutes(_ requested: Int?) -> Int {
    min(max(requested ?? maxMinutes, 1), maxMinutes)
  }
}

public struct SessionState: Codable, Equatable {
  public enum Phase: String, Codable, Equatable {
    /// Session alive, microphone open, nothing being kept.
    case idle
    case recording
    /// Recording ended; `audioFile` is ready for the keyboard.
    case captured
    /// Recording could not start or failed; see `problem`.
    case failed
    /// The session has ended.
    case ended
  }

  public enum Problem: String, Codable, Equatable {
    case microphoneBusy
    case permissionDenied
    case other
  }

  public var updatedAt: Int64
  public var phase: Phase
  /// When the session ends by itself (`SessionLength`). Optional only for older writers.
  public var expiresAt: Int64?
  public var dictationId: String?
  /// The command that caused the current phase, so the keyboard can match answers to requests.
  public var commandId: String?
  /// 0…1, while recording.
  public var level: Double
  public var elapsedMs: Int
  /// On-device recognition so far, shown in the keyboard and never typed.
  public var partialText: String
  /// File name inside `session/audio`, when `phase` is `captured`.
  public var audioFile: String?
  public var durationMs: Int?
  /// Loudest 50 ms window of the capture, 0…1.
  public var peakLevel: Double?
  /// Why recording ended early (a call, Siri…), if it did.
  public var interruption: String?
  public var problem: Problem?
  public var message: String?

  public init(
    updatedAt: Int64 = epochMilliseconds(),
    phase: Phase,
    expiresAt: Int64? = nil,
    dictationId: String? = nil,
    commandId: String? = nil,
    level: Double = 0,
    elapsedMs: Int = 0,
    partialText: String = "",
    audioFile: String? = nil,
    durationMs: Int? = nil,
    peakLevel: Double? = nil,
    interruption: String? = nil,
    problem: Problem? = nil,
    message: String? = nil
  ) {
    self.updatedAt = updatedAt
    self.phase = phase
    self.expiresAt = expiresAt
    self.dictationId = dictationId
    self.commandId = commandId
    self.level = level
    self.elapsedMs = elapsedMs
    self.partialText = partialText
    self.audioFile = audioFile
    self.durationMs = durationMs
    self.peakLevel = peakLevel
    self.interruption = interruption
    self.problem = problem
    self.message = message
  }

  /// A state older than this means the app was suspended or killed: there is no session.
  public static let heartbeatTimeoutMs: Int64 = 3_000

  public func isAlive(now: Int64) -> Bool {
    phase != .ended && now - updatedAt <= Self.heartbeatTimeoutMs && (expiresAt.map { now < $0 } ?? true)
  }
}

/// Reads and writes the session files in the App Group container.
public struct SessionMailbox {
  public let layout: ContainerLayout

  public init(layout: ContainerLayout) {
    self.layout = layout
  }

  public func send(_ command: SessionCommand) throws {
    try AtomicFile.writeJSON(command, to: layout.sessionCommand)
  }

  public func command() -> SessionCommand? {
    AtomicFile.readJSON(SessionCommand.self, from: layout.sessionCommand)
  }

  public func publish(_ state: SessionState) throws {
    try AtomicFile.writeJSON(state, to: layout.sessionState)
  }

  public func state() -> SessionState? {
    AtomicFile.readJSON(SessionState.self, from: layout.sessionState)
  }

  public func audioURL(for file: String) -> URL {
    layout.sessionAudio.appendingPathComponent(file)
  }
}

/// Engine C: the keyboard asks the app to record one dictation; the app leaves the result here.
public struct HandoffRequest: Codable, Equatable {
  public var id: String
  public var createdAt: Int64
  /// App category for cleanup, e.g. `personal`.
  public var category: String
  /// The style picked for the field, e.g. `casual`.
  public var style: String
  public var textBeforeCursor: String?
  public var textAfterCursor: String?

  public init(id: String, createdAt: Int64, category: String, style: String, textBeforeCursor: String?, textAfterCursor: String?) {
    self.id = id
    self.createdAt = createdAt
    self.category = category
    self.style = style
    self.textBeforeCursor = textBeforeCursor
    self.textAfterCursor = textAfterCursor
  }
}

/// Written by the app (src/lib/keyboard/handoff.ts) when an engine-C dictation is done.
public struct HandoffResult: Codable, Equatable {
  public var id: String
  public var createdAt: Int64
  public var text: String

  /// Results older than this are not offered: the user has moved on.
  public static let maxAgeMs: Int64 = 10 * 60_000

  public init(id: String, createdAt: Int64, text: String) {
    self.id = id
    self.createdAt = createdAt
    self.text = text
  }

  public func isFresh(now: Int64) -> Bool {
    now - createdAt <= Self.maxAgeMs
  }
}
