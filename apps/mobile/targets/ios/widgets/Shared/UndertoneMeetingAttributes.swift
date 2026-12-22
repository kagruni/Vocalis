import ActivityKit
import Foundation

// The meeting Live Activity's data. ActivityKit matches the app's activities to the widget's
// views by this type, so targets/ios/widgets/Shared/UndertoneMeetingAttributes.swift must stay
// identical (tests/meetingNative.test.ts checks it).
public struct UndertoneMeetingAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// When the meeting began; the timer counts from here.
    public var startedAt: Date
    public var paused: Bool
    /// Why it is paused, e.g. "Phone call".
    public var detail: String?

    public init(startedAt: Date, paused: Bool, detail: String?) {
      self.startedAt = startedAt
      self.paused = paused
      self.detail = detail
    }
  }

  public var meetingId: String
  public var title: String

  public init(meetingId: String, title: String) {
    self.meetingId = meetingId
    self.title = title
  }
}

/// Posted (as a Darwin notification) by the Live Activity's Stop button, which may run in the
/// widget extension's process.
public enum UndertoneMeetingSignals {
  public static let stop = "com.undertone.mobile.meeting.stop"
}
