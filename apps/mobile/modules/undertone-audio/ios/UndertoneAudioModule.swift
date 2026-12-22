import AVFoundation
import ExpoModulesCore

/// Records the microphone with `AVAudioEngine`, converts to mono 16-bit PCM at the requested
/// rate and appends it to a file as it arrives, so nothing large is held in memory.
public class UndertoneAudioModule: Module {
  private var recorder: PcmRecorder?

  public func definition() -> ModuleDefinition {
    Name("UndertoneAudio")

    Events("onLevel", "onInterrupted")

    AsyncFunction("getPermissionsAsync") { () -> [String: Any] in
      return Self.permissionResponse(AVAudioApplication.shared.recordPermission)
    }

    AsyncFunction("requestPermissionsAsync") { (promise: Promise) in
      let current = AVAudioApplication.shared.recordPermission
      if current != .undetermined {
        promise.resolve(Self.permissionResponse(current))
        return
      }
      AVAudioApplication.requestRecordPermission { _ in
        promise.resolve(Self.permissionResponse(AVAudioApplication.shared.recordPermission))
      }
    }

    AsyncFunction("startAsync") { (options: StartOptions) in
      if self.recorder != nil {
        throw AlreadyRecordingException()
      }
      guard AVAudioApplication.shared.recordPermission == .granted else {
        throw NoPermissionException()
      }
      let recorder = try PcmRecorder(
        sampleRate: Double(options.sampleRate),
        onLevel: { [weak self] level, durationMs in
          self?.sendEvent("onLevel", ["level": level, "durationMs": durationMs])
        },
        onInterrupted: { [weak self] reason in
          self?.sendEvent("onInterrupted", ["reason": reason])
        }
      )
      try recorder.start()
      self.recorder = recorder
    }

    AsyncFunction("stopAsync") { () -> [String: Any] in
      guard let recorder = self.recorder else {
        throw NotRecordingException()
      }
      self.recorder = nil
      let result = recorder.stop()
      var response: [String: Any] = [
        "uri": result.url.absoluteString,
        "sampleRate": result.sampleRate,
        "durationMs": result.durationMs,
      ]
      if let interruption = result.interruption {
        response["interruption"] = interruption
      }
      return response
    }

    AsyncFunction("cancelAsync") {
      guard let recorder = self.recorder else { return }
      self.recorder = nil
      let result = recorder.stop()
      try? FileManager.default.removeItem(at: result.url)
    }

    Function("isRecording") { () -> Bool in
      return self.recorder != nil
    }

    OnDestroy {
      if let recorder = self.recorder {
        let result = recorder.stop()
        try? FileManager.default.removeItem(at: result.url)
        self.recorder = nil
      }
    }
  }

  private static func permissionResponse(_ permission: AVAudioApplication.recordPermission) -> [String: Any] {
    let status: String
    switch permission {
    case .granted: status = "granted"
    case .denied: status = "denied"
    default: status = "undetermined"
    }
    return [
      "status": status,
      "granted": permission == .granted,
      // iOS shows the microphone prompt once; after a denial only Settings can change it.
      "canAskAgain": permission == .undetermined,
      "expires": "never",
    ]
  }
}

struct StartOptions: Record {
  @Field var sampleRate: Int = 16_000
}

internal final class AlreadyRecordingException: Exception {
  override var reason: String { "A recording is already in progress" }
}

internal final class NotRecordingException: Exception {
  override var reason: String { "Nothing is being recorded" }
}

internal final class NoPermissionException: Exception {
  override var reason: String { "Microphone access has not been granted" }
}

internal final class AudioStartException: GenericException<String> {
  override var reason: String { "The microphone could not be started: \(param)" }
}
