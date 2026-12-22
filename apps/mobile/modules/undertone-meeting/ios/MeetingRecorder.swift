import AVFoundation
import CallKit
import ExpoModulesCore
import UIKit
import UndertoneShared

/// One meeting recording: the microphone through `AVAudioEngine`,
/// converted to 16 kHz mono PCM and written to the meeting's folder in one-minute files as it
/// arrives (`MeetingPartWriter`), and handed to JavaScript for the live transcript.
///
/// - Keeps recording with the screen locked: the app has the `audio` background mode, and the
///   session stays active for the whole meeting.
/// - A call, Siri or another app taking the microphone pauses it; when the interruption ends it
///   carries on by itself, and the manifest records the gap. Once the engine stops, a locked
///   phone would suspend the app, so restarting runs under background time (`BackgroundTime`)
///   and starts the moment iOS says the interruption is over. If iOS will not let it restart in
///   the background, it tries again whenever the app comes to the front.
/// - A new input (headset, AirPods) is picked up without a gap.
///
/// Threads: everything that changes state runs on `queue`; buffers come from the audio thread,
/// notifications from whichever thread posts them.
final class MeetingRecorder {
  struct Callbacks {
    var audio: (Data, Int) -> Void
    var level: (Double, Int) -> Void
    var paused: (String, Int) -> Void
    var resumed: (Int, Int) -> Void
    var failed: (String) -> Void
  }

  let meetingId: String
  private let callbacks: Callbacks
  private let queue = DispatchQueue(label: "undertone.meeting.recorder")
  private let writer: MeetingPartWriter
  private let targetFormat: AVAudioFormat
  private let callObserver = CXCallObserver()

  // Only touched on `queue`.
  private var engine = AVAudioEngine()
  private var stopped = false
  private var paused = false
  private var observers: [NSObjectProtocol] = []
  private var resumeAttempts = 0
  private let backgroundTime = BackgroundTime(name: "Undertone meeting resume")

  init(meetingId: String, title: String, startedAt: Int64, directory: URL, callbacks: Callbacks) throws {
    self.meetingId = meetingId
    self.callbacks = callbacks
    guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(PCMFormat.sampleRate), channels: 1, interleaved: true) else {
      throw MeetingStartException("16 kHz recording is not supported")
    }
    targetFormat = format
    writer = try MeetingPartWriter(directory: directory, manifest: MeetingManifest(meetingId: meetingId, title: title, startedAt: startedAt))
  }

  var recordedMs: Int { queue.sync { writer.recordedMs } }
  var isPaused: Bool { queue.sync { paused } }

  func start() throws {
    try queue.sync {
      do {
        try activateSession()
        try startEngine()
      } catch {
        stopped = true
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        try? writer.stop()
        throw (error as? MeetingStartException) ?? MeetingStartException(error.localizedDescription)
      }
      observe()
    }
  }

  /// Stops for good and closes the files. Returns the length of the audio written.
  @discardableResult
  func stop() -> Int {
    queue.sync {
      if !stopped {
        stopped = true
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? writer.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        backgroundTime.end()
      }
      return writer.recordedMs
    }
  }

  func setTitle(_ title: String) {
    queue.async { try? self.writer.setTitle(title) }
  }

  // MARK: - Capture

  private func activateSession() throws {
    let session = AVAudioSession.sharedInstance()
    // Record only: an in-person meeting needs no playback, and `.record` keeps other apps' sound
    // out of the recording. Bluetooth headsets are allowed as the input if the user has one on.
    try session.setCategory(.record, mode: .default, options: [.allowBluetooth])
    try session.setActive(true)
  }

  private func startEngine() throws {
    dispatchPrecondition(condition: .onQueue(queue))
    let input = engine.inputNode
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      throw MeetingStartException("no microphone input is available")
    }
    guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
      throw MeetingStartException("cannot convert from \(inputFormat)")
    }
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
      self?.handle(buffer, converter: converter)
    }
    engine.prepare()
    try engine.start()
  }

  /// On the audio thread: converts, then writes and reports on `queue`.
  private func handle(_ buffer: AVAudioPCMBuffer, converter: AVAudioConverter) {
    guard buffer.frameLength > 0 else { return }
    let ratio = targetFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
    guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
    var supplied = false
    var conversionError: NSError?
    let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
      if supplied {
        inputStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard status != .error, output.frameLength > 0, let channel = output.int16ChannelData?[0] else { return }
    let data = Data(bytes: channel, count: Int(output.frameLength) * MemoryLayout<Int16>.size)

    queue.async { [weak self] in
      guard let self, !self.stopped, !self.paused else { return }
      do {
        let level = try self.writer.append(data)
        let recordedMs = self.writer.recordedMs
        self.callbacks.audio(data, recordedMs)
        self.callbacks.level(level, recordedMs)
      } catch {
        self.fail("Recording stopped because the phone is out of storage. Everything up to now is kept.")
      }
    }
  }

  // MARK: - Interruptions and route changes

  private func observe() {
    dispatchPrecondition(condition: .onQueue(queue))
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] notification in
      guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
      self?.queue.async {
        guard let self else { return }
        switch type {
        case .began: self.pause(reason: self.interruptionReason())
        case .ended:
          // iOS says the microphone is free again: resume now, even if `CXCallObserver` has not
          // caught up with the call ending yet. Waiting would let a locked phone suspend us.
          self.resumeAttempts = 0
          self.backgroundTime.begin()
          self.tryToResume(interruptionEnded: true)
        @unknown default: break
        }
      }
    })
    observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] notification in
      self?.queue.async {
        guard let self, (notification.object as? AVAudioEngine) === self.engine, !self.stopped, !self.paused else { return }
        do {
          try self.startEngine()
        } catch {
          self.pause(reason: "Microphone unavailable")
        }
      }
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
      self?.queue.async {
        guard let self, !self.stopped else { return }
        // The engine is dead after a reset; a new one takes over.
        self.pause(reason: "Microphone unavailable")
        self.engine = AVAudioEngine()
        self.resumeAttempts = 0
        self.tryToResume()
      }
    })
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
      self?.queue.async {
        guard let self, self.paused, !self.stopped else { return }
        self.resumeAttempts = 0
        self.tryToResume()
      }
    })
  }

  private func interruptionReason() -> String {
    callObserver.calls.contains { !$0.hasEnded } ? "Phone call" : "Another app is using the microphone"
  }

  private func pause(reason: String) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !stopped, !paused else { return }
    paused = true
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    try? writer.pause(reason: reason)
    callbacks.paused(reason, writer.recordedMs)
  }

  /// After an interruption: reopen the microphone. Without iOS's word that the interruption is
  /// over (`interruptionEnded`), a call still going on keeps it paused. A refusal (iOS may not
  /// allow it in the background, or the call is still letting go of the microphone) is retried
  /// every second for half a minute while background time lasts, and again when the app comes
  /// to the front.
  private func tryToResume(interruptionEnded: Bool = false) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard paused, !stopped else {
      backgroundTime.end()
      return
    }
    if !interruptionEnded && callObserver.calls.contains(where: { !$0.hasEnded }) {
      // Still on the call: look again shortly, however long it lasts.
      queue.asyncAfter(deadline: .now() + 3) { [weak self] in self?.tryToResume() }
      return
    }
    do {
      try activateSession()
      try startEngine()
    } catch {
      retryResume(after: 1, interruptionEnded: interruptionEnded)
      return
    }
    paused = false
    let gap = try? writer.resume()
    callbacks.resumed(gap?.gapMs ?? 0, writer.recordedMs)
    backgroundTime.end()
  }

  private func retryResume(after seconds: Double, interruptionEnded: Bool) {
    guard resumeAttempts < 30 else {
      // Given up until the app comes to the front; nothing left to keep it awake for.
      backgroundTime.end()
      return
    }
    resumeAttempts += 1
    queue.asyncAfter(deadline: .now() + seconds) { [weak self] in self?.tryToResume(interruptionEnded: interruptionEnded) }
  }

  private func fail(_ message: String) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !stopped else { return }
    pause(reason: "Recording stopped")
    callbacks.failed(message)
  }
}

/// Background time while the recorder is paused and trying to restart: with the engine stopped,
/// nothing else keeps a locked phone from suspending the app. `UIApplication` is used on the main
/// thread only; `begin` and `end` may be called from any thread, in order.
final class BackgroundTime {
  private let name: String
  // Main thread only.
  private var task: UIBackgroundTaskIdentifier = .invalid

  init(name: String) {
    self.name = name
  }

  func begin() {
    DispatchQueue.main.async {
      guard self.task == .invalid else { return }
      self.task = UIApplication.shared.beginBackgroundTask(withName: self.name) { [weak self] in
        // Out of time: iOS suspends the app; it resumes when the app comes to the front.
        self?.finish()
      }
    }
  }

  func end() {
    DispatchQueue.main.async { self.finish() }
  }

  private func finish() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}

final class MeetingStartException: GenericException<String> {
  override var reason: String { "The meeting could not start recording: \(param)" }
}
