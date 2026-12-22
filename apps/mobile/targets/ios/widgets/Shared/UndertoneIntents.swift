import AppIntents
import Foundation
#if canImport(UndertoneShared)
// In the app, Kit comes from the undertone-shared module; the widget extension has its own copy.
import UndertoneShared
#endif

// The App Intents both the app and the widget extension compile. Each
// opens Undertone at a deep link (OpenURLIntent, iOS 18), or, for Stop and Cancel, leaves an app
// command for whatever is recording. As LiveActivityIntents, Stop and Cancel run in the app's
// process, where the recording is. plugins/withUndertoneAppIntents.js adds this file to the app.

enum UndertoneLinks {
  static let dictate = URL(string: "undertone://dictate")!
  static let meeting = URL(string: "undertone://meeting")!
  static let history = URL(string: "undertone://history")!
  static let polishClipboard = URL(string: "undertone://write?source=clipboard&auto=1")!

  static func dictate(translatingTo code: String) -> URL {
    URL(string: "undertone://dictate?translate=\(code)") ?? dictate
  }

  /// [link] with a one-time launch token (`LaunchTokens`), left in the App Group container, so the
  /// app acts on it without asking: it was opened by one of Undertone's own intents. The same
  /// link opened by another app has no token, and the app asks first. Without the container the
  /// plain link opens, and the app asks.
  static func trusted(_ link: URL) -> URL {
    guard let layout = SharedEnvironment.layout(),
          let token = try? LaunchTokens.mint(layout: layout, now: epochMilliseconds())
    else { return link }
    return LaunchTokens.link(link, token: token)
  }
}

struct DictateIntent: AppIntent {
  static let title: LocalizedStringResource = "Dictate"
  static let description = IntentDescription("Opens Undertone and starts dictating. The text is copied when you finish, ready to paste.")

  func perform() async throws -> some IntentResult & OpensIntent {
    .result(opensIntent: OpenURLIntent(UndertoneLinks.trusted(UndertoneLinks.dictate)))
  }
}

struct StartMeetingIntent: AppIntent {
  static let title: LocalizedStringResource = "Start meeting notes"
  static let description = IntentDescription("Opens Undertone's meeting notes.")

  func perform() async throws -> some IntentResult & OpensIntent {
    .result(opensIntent: OpenURLIntent(UndertoneLinks.trusted(UndertoneLinks.meeting)))
  }
}

/// Which recording a Stop or Cancel is for.
enum RecordingKind: String, AppEnum {
  case any, dictation, session

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Recording"
  static let caseDisplayRepresentations: [RecordingKind: DisplayRepresentation] = [
    .any: "Whatever is recording",
    .dictation: "Dictation in Undertone",
    .session: "Keyboard session",
  ]
}

struct StopRecordingIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Stop recording"
  static let description = IntentDescription("Finishes the dictation Undertone is recording, or ends a keyboard session that is waiting.")

  @Parameter(title: "Recording", default: .any)
  var kind: RecordingKind

  init() {}

  init(kind: RecordingKind) {
    self.kind = kind
  }

  func perform() async throws -> some IntentResult {
    UndertoneCommands.send(.stop, kind: kind)
    return .result()
  }
}

struct CancelRecordingIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Cancel recording"
  static let description = IntentDescription("Throws away the dictation Undertone is recording, or ends a keyboard session.")

  @Parameter(title: "Recording", default: .any)
  var kind: RecordingKind

  init() {}

  init(kind: RecordingKind) {
    self.kind = kind
  }

  func perform() async throws -> some IntentResult {
    UndertoneCommands.send(.cancel, kind: kind)
    return .result()
  }
}

enum UndertoneCommands {
  static func send(_ action: AppCommand.Action, kind: RecordingKind) {
    guard let layout = SharedEnvironment.layout() else { return }
    try? AppCommands.send(AppCommand(action: action, kind: kind.rawValue, at: epochMilliseconds()), layout: layout)
  }
}
