// Copied from native/UndertoneKit/Sources/UndertoneKit/EngineSelector.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// The three ways the keyboard can get audio.
public enum CaptureEngineKind: String, Codable, CaseIterable, Equatable {
  /// A. A hidden web view in the keyboard records through `getUserMedia`.
  case inKeyboard
  /// B. The app's background session records and hands the audio over.
  case session
  /// C. The keyboard opens the app, which records and processes; the keyboard inserts the result.
  case app
}

/// What has to be fixed before the keyboard can dictate at all. Typing always works.
public enum SetupIssue: String, Equatable {
  /// Settings → Keyboards → Undertone → Allow Full Access is off. Nothing but typing is possible.
  case noFullAccess
  /// The app has never written its settings for the keyboard: it has not been opened or set up.
  case appNotSetUp
  /// Microphone permission was not granted in the app (a keyboard cannot ask for it).
  case noMicrophonePermission
  /// No speech-to-text key is saved.
  case noSpeechKey
}

public enum MicrophonePermission: Equatable {
  case granted, denied, undetermined
}

/// Everything engine selection depends on, gathered by the keyboard when the mic is tapped.
public struct EngineEnvironment: Equatable {
  public var hasFullAccess: Bool
  public var appSetUp: Bool
  public var microphone: MicrophonePermission
  public var hasSpeechKey: Bool
  /// The build allows engine A (see the snapshot's `engines.inKeyboardAllowed`).
  public var inKeyboardAllowed: Bool
  public var preference: KeyboardSnapshot.EnginePreference
  /// A background session is already running (its heartbeat is fresh).
  public var sessionAlive: Bool
  /// The engine that worked last time, remembered across launches.
  public var lastWorking: CaptureEngineKind?
  /// Engines that failed to start since the keyboard appeared; they are not tried again until
  /// it reappears.
  public var failedRecently: Set<CaptureEngineKind>

  public init(
    hasFullAccess: Bool,
    appSetUp: Bool,
    microphone: MicrophonePermission,
    hasSpeechKey: Bool,
    inKeyboardAllowed: Bool = true,
    preference: KeyboardSnapshot.EnginePreference = .auto,
    sessionAlive: Bool = false,
    lastWorking: CaptureEngineKind? = nil,
    failedRecently: Set<CaptureEngineKind> = []
  ) {
    self.hasFullAccess = hasFullAccess
    self.appSetUp = appSetUp
    self.microphone = microphone
    self.hasSpeechKey = hasSpeechKey
    self.inKeyboardAllowed = inKeyboardAllowed
    self.preference = preference
    self.sessionAlive = sessionAlive
    self.lastWorking = lastWorking
    self.failedRecently = failedRecently
  }
}

public enum EngineSelector {
  /// The first thing standing in the way of dictation, or `nil` when the keyboard can try.
  /// Engine C records in the app, which can ask for the microphone itself, so a missing
  /// permission is only a problem for A and B; the keyboard then offers C or setup.
  public static func setupIssue(_ env: EngineEnvironment) -> SetupIssue? {
    if !env.hasFullAccess { return .noFullAccess }
    if !env.appSetUp { return .appNotSetUp }
    if !env.hasSpeechKey { return .noSpeechKey }
    return nil
  }

  /// Engines to try, in order. The keyboard starts the first and moves down the list when one
  /// cannot start. Empty when a setup issue blocks dictation.
  public static func candidates(_ env: EngineEnvironment) -> [CaptureEngineKind] {
    if setupIssue(env) != nil { return [] }

    // A and B record in our processes with the app's microphone permission. C lets the app ask.
    let microphoneReady = env.microphone == .granted
    var usable: [CaptureEngineKind] = []
    // Lockdown Mode has no public API to detect it. Its WebKit restrictions make engine A fail to
    // start; that failure is the signal: A is skipped while the keyboard stays up, and whichever
    // engine worked instead is tried first next time (`lastWorking`).
    if microphoneReady {
      if env.inKeyboardAllowed { usable.append(.inKeyboard) }
      usable.append(.session)
    }
    usable.append(.app)

    var ordered: [CaptureEngineKind]
    switch env.preference {
    case .inKeyboard: ordered = usable.contains(.inKeyboard) ? [.inKeyboard, .app] : [.app]
    case .session: ordered = usable.contains(.session) ? [.session, .app] : [.app]
    case .app: ordered = [.app]
    case .auto:
      ordered = usable
      // A running session is already holding the microphone: use it rather than fight it.
      if env.sessionAlive, let index = ordered.firstIndex(of: .session) {
        ordered.remove(at: index)
        ordered.insert(.session, at: 0)
      } else if let last = env.lastWorking, let index = ordered.firstIndex(of: last), last != .app {
        ordered.remove(at: index)
        ordered.insert(last, at: 0)
      }
    }

    // Skip what just failed, but always keep the last resort.
    let remaining = ordered.filter { !env.failedRecently.contains($0) }
    return remaining.isEmpty ? [.app] : remaining
  }
}
