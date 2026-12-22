// Copied from modules/undertone-activity/ios/UndertoneRecordingAttributes.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import ActivityKit
import Foundation

/// The recording Live Activity: an in-app dictation, or the keyboard's background
/// session (engine B), on the Lock Screen and in the Dynamic Island with Stop and Cancel. The
/// app starts and updates it (undertone-activity, undertone-session); the widget extension draws
/// it (targets/ios/widgets). ActivityKit matches the two by this type, so both targets compile
/// this same file: the widgets get a copy from scripts/sync-native-kit.mjs.
public struct UndertoneRecordingAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// `recording`, `processing`, or `ready` (a session waiting for the keyboard).
    public var phase: String
    /// When recording started, for the timer.
    public var startedAt: Date
    /// When a session ends by itself.
    public var endsAt: Date?
    /// A short line under the title.
    public var detail: String?

    public init(phase: String, startedAt: Date, endsAt: Date? = nil, detail: String? = nil) {
      self.phase = phase
      self.startedAt = startedAt
      self.endsAt = endsAt
      self.detail = detail
    }
  }

  /// `dictation` or `session` (the same values as `AppCommands.dictation` / `.session`).
  public var kind: String

  public init(kind: String) {
    self.kind = kind
  }
}
