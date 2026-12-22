import ExpoModulesCore
import Speech
import UndertoneShared

/// JavaScript's view of the background session (engine B): start and stop it from the app's
/// keyboard screens, and follow its status. The session itself runs in `SessionHost`.
public class UndertoneSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("UndertoneSession")

    Events("onStatus")

    OnStartObserving {
      SessionHost.shared.onStatus = { [weak self] status in
        self?.sendEvent("onStatus", status.dictionary)
      }
    }

    OnStopObserving {
      SessionHost.shared.onStatus = nil
    }

    AsyncFunction("startAsync") { (options: SessionStartOptions, promise: Promise) in
      SessionHost.shared.start(minutes: options.minutes) { result in
        switch result {
        case let .success(status): promise.resolve(status.dictionary)
        case let .failure(error): promise.reject(SessionStartException(SessionHost.describe(error)))
        }
      }
    }

    AsyncFunction("stopAsync") {
      SessionHost.shared.stop()
    }

    Function("status") { () -> [String: Any] in
      SessionHost.shared.status.dictionary
    }

    Function("speechPermission") { () -> String in
      Self.describe(SFSpeechRecognizer.authorizationStatus())
    }

    AsyncFunction("requestSpeechPermissionAsync") { (promise: Promise) in
      SFSpeechRecognizer.requestAuthorization { status in
        promise.resolve(Self.describe(status))
      }
    }
  }

  static func describe(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "granted"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "undetermined"
    @unknown default: return "undetermined"
    }
  }
}

struct SessionStartOptions: Record {
  /// Capped at `SessionLength.maxMinutes`; `nil` means the cap.
  @Field var minutes: Int? = SessionLength.defaultMinutes
}

final class SessionStartException: GenericException<String> {
  override var reason: String { param }
}
