import ActivityKit
import Foundation

/// Starts, updates and ends the recording Live Activity for one kind of recording. Used by the
/// module (in-app dictation) and by the keyboard session (SessionHost in undertone-session).
/// Every call is best effort: with Live Activities switched off, recording simply goes on
/// without one.
public final class RecordingActivity {
  public static let dictation = RecordingActivity(kind: "dictation")
  public static let session = RecordingActivity(kind: "session")

  private let kind: String
  private let queue = DispatchQueue(label: "com.undertone.activity")
  private var current: Activity<UndertoneRecordingAttributes>?

  private init(kind: String) {
    self.kind = kind
  }

  public static var enabled: Bool {
    ActivityAuthorizationInfo().areActivitiesEnabled
  }

  /// How long a dictation's activity counts as current after its last update: longer than the
  /// longest dictation (12 minutes) plus processing. If the app dies without ending it, the
  /// system shows it as stale from then on instead of a timer running forever.
  public static let dictationStaleAfter: TimeInterval = 15 * 60

  /// Shows [state], starting the activity if none is running. Returns false when it could not.
  @discardableResult
  public func show(_ state: UndertoneRecordingAttributes.ContentState) -> Bool {
    guard Self.enabled else { return false }
    let content = ActivityContent(state: state, staleDate: state.endsAt ?? Date().addingTimeInterval(Self.dictationStaleAfter))
    if let activity = queue.sync(execute: { current }) {
      Task { await activity.update(content) }
      return true
    }
    // Anything of this kind not started by this process is left over from one that died.
    endLeftovers()
    do {
      let activity = try Activity.request(attributes: UndertoneRecordingAttributes(kind: kind), content: content, pushType: nil)
      queue.sync { current = activity }
      return true
    } catch {
      NSLog("[Undertone] Live Activity could not start: %@", error.localizedDescription)
      return false
    }
  }

  /// Ends the activity now.
  public func end() {
    let activities = queue.sync { () -> [Activity<UndertoneRecordingAttributes>] in
      current = nil
      return Activity<UndertoneRecordingAttributes>.activities.filter { $0.attributes.kind == kind }
    }
    for activity in activities {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }

  /// Ends the activities of this kind that this process did not start: left by an app that
  /// crashed or was killed while recording, they would otherwise show a recording that is not
  /// happening, with Stop and Cancel buttons that do nothing. One this process is showing (a
  /// recording that is live) is kept.
  public func endLeftovers() {
    let leftovers = queue.sync { () -> [Activity<UndertoneRecordingAttributes>] in
      let live = current?.id
      return Activity<UndertoneRecordingAttributes>.activities.filter { $0.attributes.kind == kind && $0.id != live }
    }
    for activity in leftovers {
      Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }
}
