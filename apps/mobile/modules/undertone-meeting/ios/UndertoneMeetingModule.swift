import AVFoundation
import ExpoModulesCore
import UndertoneShared

/// The Notetaker's native side on iOS: the recording (`MeetingRecorder`), its Live Activity
/// (`MeetingActivity`) and start-of-event reminders (`EventReminders`).
public class UndertoneMeetingModule: Module {
  private var recorder: MeetingRecorder?
  private var stopObservation: DarwinObservation?

  public func definition() -> ModuleDefinition {
    Name("UndertoneMeeting")

    Events("onAudio", "onLevel", "onPaused", "onResumed", "onStopRequested", "onFailed")

    Constant("recordingsDirectory") { () -> String? in
      Self.recordingsDirectory()?.absoluteString
    }

    OnCreate {
      if self.recorder == nil {
        MeetingFlag.set(recording: false)
        // A meeting's Live Activity left by an app that crashed or was killed while recording:
        // nothing records now, so its timer and Stop button would be lying.
        MeetingActivity.end()
      }
      // The Live Activity's Stop button, which may run in the widget extension's process.
      self.stopObservation = DarwinNotifications.shared.observe(UndertoneMeetingSignals.stop) { [weak self] in
        DispatchQueue.main.async { self?.stopFromIndicator() }
      }
    }

    OnDestroy {
      self.stopObservation?.cancel()
      if let recorder = self.recorder {
        recorder.stop()
        MeetingActivity.end()
        self.recorder = nil
      }
    }

    AsyncFunction("startAsync") { (options: MeetingStartOptions) in
      if self.recorder != nil { throw MeetingAlreadyRecordingException() }
      guard AVAudioApplication.shared.recordPermission == .granted else { throw MeetingNoPermissionException() }
      guard let root = Self.recordingsDirectory() else { throw MeetingStartException("there is nowhere to save the recording") }
      let directory = root.appendingPathComponent(Self.safe(options.meetingId), isDirectory: true)
      let recorder = try MeetingRecorder(
        meetingId: options.meetingId,
        title: options.title,
        startedAt: Int64(options.startedAt),
        directory: directory,
        callbacks: MeetingRecorder.Callbacks(
          audio: { [weak self] data, recordedMs in
            self?.sendEvent("onAudio", ["pcm": data.base64EncodedString(), "recordedMs": recordedMs])
          },
          level: { [weak self] level, recordedMs in
            self?.sendEvent("onLevel", ["level": level, "recordedMs": recordedMs])
          },
          paused: { [weak self] reason, recordedMs in
            MeetingActivity.update(paused: true, detail: reason)
            self?.sendEvent("onPaused", ["reason": reason, "recordedMs": recordedMs])
          },
          resumed: { [weak self] gapMs, recordedMs in
            MeetingActivity.update(paused: false, detail: nil)
            self?.sendEvent("onResumed", ["gapMs": gapMs, "recordedMs": recordedMs])
          },
          failed: { [weak self] message in
            self?.sendEvent("onFailed", ["message": message])
          }
        )
      )
      try recorder.start()
      self.recorder = recorder
      MeetingActivity.start(meetingId: options.meetingId, title: options.title, startedAt: Date(timeIntervalSince1970: options.startedAt / 1000))
      MeetingFlag.set(recording: true)
    }

    AsyncFunction("stopAsync") { () -> [String: Any] in
      let recordedMs = self.recorder?.stop() ?? 0
      self.recorder = nil
      MeetingActivity.end()
      MeetingFlag.set(recording: false)
      return ["recordedMs": recordedMs]
    }

    Function("setTitle") { (title: String) in
      self.recorder?.setTitle(title)
      MeetingActivity.rename(title)
    }

    Function("status") { () -> [String: Any] in
      guard let recorder = self.recorder else {
        return ["recording": false, "meetingId": NSNull(), "paused": false, "recordedMs": 0]
      }
      return ["recording": true, "meetingId": recorder.meetingId, "paused": recorder.isPaused, "recordedMs": recorder.recordedMs]
    }

    AsyncFunction("getNotificationPermissionAsync") { () async -> String in
      await EventReminders.permission()
    }

    AsyncFunction("requestNotificationPermissionAsync") { () async -> String in
      await EventReminders.requestPermission()
    }

    AsyncFunction("scheduleEventRemindersAsync") { (events: [EventReminderRecord]) async -> Int in
      await EventReminders.schedule(events.map {
        EventReminders.Reminder(id: $0.id, title: $0.title, startAt: Date(timeIntervalSince1970: $0.startAt / 1000))
      })
    }
  }

  /// Stop from the Live Activity: stop capture now, so it ends even if JavaScript is slow, then
  /// let JavaScript finish the meeting.
  private func stopFromIndicator() {
    guard let recorder else { return }
    recorder.stop()
    MeetingActivity.end()
    MeetingFlag.set(recording: false)
    sendEvent("onStopRequested", [:])
  }

  /// Application Support/meetings, kept out of iCloud and device backups: it holds raw audio
  /// only until the meeting is written up.
  static func recordingsDirectory() -> URL? {
    let fileManager = FileManager.default
    guard let support = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
    var directory = support.appendingPathComponent("meetings", isDirectory: true)
    try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? directory.setResourceValues(values)
    return directory
  }

  static func safe(_ id: String) -> String {
    String(id.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" }.map(Character.init))
  }
}

/// `meeting/recording` in the App Group container while a meeting records, holding when it
/// started (epoch ms), so the keyboard can say that dictation waits until the meeting ends.
/// The keyboard ignores one older than the longest meeting, in case the app died
/// without removing it; the app also removes it when it starts with nothing recording.
enum MeetingFlag {
  static let relativePath = "meeting/recording"

  static func set(recording: Bool) {
    guard let layout = SharedEnvironment.layout() else { return }
    let url = layout.url(relativePath)
    if recording {
      try? AtomicFile.write(Data(String(epochMilliseconds()).utf8), to: url)
    } else {
      try? FileManager.default.removeItem(at: url)
    }
  }
}

struct MeetingStartOptions: Record {
  @Field var meetingId: String = ""
  @Field var title: String = ""
  @Field var startedAt: Double = 0
}

struct EventReminderRecord: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var startAt: Double = 0
}

final class MeetingAlreadyRecordingException: Exception {
  override var reason: String { "A meeting is already being recorded" }
}

final class MeetingNoPermissionException: Exception {
  override var reason: String { "Microphone access has not been granted" }
}
