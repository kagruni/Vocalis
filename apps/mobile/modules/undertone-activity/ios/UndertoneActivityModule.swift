import ExpoModulesCore
import Foundation
import UndertoneShared
import WidgetKit

/// The app's side of the other ways in on iOS: the recording Live Activity for in-app dictation,
/// Stop and Cancel from App Intents (the Live Activity's buttons, the "Stop recording" shortcut),
/// and the widgets' last transcript.
public final class UndertoneActivityModule: Module {
  private var observation: DarwinObservation?

  public func definition() -> ModuleDefinition {
    Name("UndertoneActivity")

    Events("onCommand")

    OnCreate {
      // The app (re)started: a recording activity this process is not showing belongs to one
      // that crashed or was killed. A keyboard session running in this process keeps its own.
      RecordingActivity.dictation.endLeftovers()
      RecordingActivity.session.endLeftovers()
    }

    OnStartObserving {
      self.observation = DarwinNotifications.shared.observe(AppCommands.notification) { [weak self] in
        self?.deliverPendingCommand()
      }
    }

    OnStopObserving {
      self.observation = nil
    }

    Function("showActivity") { (state: ActivityStateRecord) -> Bool in
      RecordingActivity.dictation.show(
        UndertoneRecordingAttributes.ContentState(
          phase: state.phase,
          startedAt: Date(timeIntervalSince1970: state.startedAt / 1000),
          detail: state.detail
        )
      )
    }

    Function("endActivity") {
      RecordingActivity.dictation.end()
    }

    Function("setLastTranscript") { (text: String?, createdAt: Double) in
      guard let layout = SharedEnvironment.layout() else { return }
      let url = layout.url(LastTranscript.file)
      if let text, !text.isEmpty {
        try? AtomicFile.writeJSON(LastTranscript(text: String(text.prefix(600)), createdAt: Int64(createdAt)), to: url)
      } else {
        try? FileManager.default.removeItem(at: url)
      }
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("takePendingCommand") { () -> String? in
      guard let layout = SharedEnvironment.layout() else { return nil }
      return AppCommands.take(kind: AppCommands.dictation, layout: layout, now: epochMilliseconds())?.action.rawValue
    }

    /// A deep link opened by one of Undertone's own App Intents carries the token they left in
    /// the App Group container (`LaunchTokens`); true once for it.
    Function("consumeLaunchToken") { (token: String) -> Bool in
      guard let layout = SharedEnvironment.layout() else { return false }
      return LaunchTokens.consume(token, layout: layout, now: epochMilliseconds())
    }

    // Android only (the share target); iOS shares through its own extension.
    Function("takeSharedItem") { (_: String) -> [String: Any]? in nil }
  }

  private func deliverPendingCommand() {
    guard let layout = SharedEnvironment.layout(),
          let command = AppCommands.take(kind: AppCommands.dictation, layout: layout, now: epochMilliseconds())
    else { return }
    sendEvent("onCommand", ["action": command.action.rawValue])
  }
}

/// `showActivity`'s argument (src/UndertoneActivity.types.ts `ActivityState`).
struct ActivityStateRecord: Record {
  @Field var kind: String = "dictation"
  @Field var phase: String = "recording"
  @Field var startedAt: Double = 0
  @Field var detail: String?
}

/// What the "Last transcript" widget shows, in the App Group container. Written only while
/// history is on.
struct LastTranscript: Codable {
  static let file = "widget/last.json"
  var text: String
  var createdAt: Int64
}
