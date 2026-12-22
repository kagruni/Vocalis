import ActivityKit
import Foundation

/// The meeting's Live Activity (Lock Screen and Dynamic Island): title, a running timer, whether
/// it is paused, and a Stop button. The views live in the widget extension
/// (targets/ios/widgets/MeetingActivityWidget.swift). Its own attributes type, apart from the
/// dictation Live Activity's on purpose.
enum MeetingActivity {
  private static var current: Activity<UndertoneMeetingAttributes>?

  /// When a meeting's activity goes stale if nothing ends it: the longest meeting (4 hours,
  /// `MAX_MEETING_MS` in src/lib/meetings/notetaker.ts) plus a margin, the same as `MeetingFlag`.
  static func staleDate(startedAt: Date) -> Date {
    startedAt.addingTimeInterval((4 * 60 + 10) * 60)
  }

  static func start(meetingId: String, title: String, startedAt: Date) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    // One meeting at a time: anything left over from a crash goes first.
    for activity in Activity<UndertoneMeetingAttributes>.activities {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
    let state = UndertoneMeetingAttributes.ContentState(startedAt: startedAt, paused: false, detail: nil)
    do {
      current = try Activity.request(
        attributes: UndertoneMeetingAttributes(meetingId: meetingId, title: title),
        content: ActivityContent(state: state, staleDate: staleDate(startedAt: startedAt)),
        pushType: nil
      )
    } catch {
      // Live Activities switched off for the app, or too many running: recording goes on without.
      current = nil
    }
  }

  static func update(paused: Bool, detail: String?) {
    guard let activity = current else { return }
    var state = activity.content.state
    state.paused = paused
    state.detail = detail
    Task { await activity.update(ActivityContent(state: state, staleDate: staleDate(startedAt: state.startedAt))) }
  }

  /// The title changed (the user renamed the meeting). Attributes are fixed, so the activity is
  /// replaced with one carrying the same state.
  static func rename(_ title: String) {
    guard let activity = current, activity.attributes.title != title else { return }
    let state = activity.content.state
    Task { await activity.end(nil, dismissalPolicy: .immediate) }
    current = try? Activity.request(
      attributes: UndertoneMeetingAttributes(meetingId: activity.attributes.meetingId, title: title),
      content: ActivityContent(state: state, staleDate: staleDate(startedAt: state.startedAt)),
      pushType: nil
    )
  }

  static func end() {
    let activities = Activity<UndertoneMeetingAttributes>.activities
    current = nil
    for activity in activities {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }
}
