import AVFoundation
import Foundation
import UndertoneActivity
import UndertoneShared

/// Engine B: the app keeps its microphone open in the background for a
/// while — a "session" — and records for the keyboard whenever the keyboard asks. Runs entirely
/// natively, so it works while the React Native side is asleep. The keyboard talks to it through
/// files in the App Group container and Darwin notifications (Kit/SessionProtocol.swift).
///
/// The microphone stays open for the whole session (iOS only lets an app start recording in the
/// background if it never stopped); audio is discarded except while a dictation is recording.
///
/// A running session always shows a Live Activity (so the open microphone is never
/// hidden): "ready" with the time it ends, "recording" while the keyboard
/// dictates, with Stop and Cancel. Those buttons (App Intents) reach the session as app commands.
final class SessionHost: NSObject {
  static let shared = SessionHost()

  struct Status: Equatable {
    var active: Bool
    var phase: String
    var expiresAt: Int64?
    var dictationId: String?
    var elapsedMs: Int
    var message: String?

    var dictionary: [String: Any] {
      [
        "active": active,
        "phase": phase,
        "expiresAt": expiresAt.map { Double($0) } as Any,
        "dictationId": dictationId as Any,
        "elapsedMs": elapsedMs,
        "message": message as Any,
      ]
    }
  }

  /// Called on the main queue whenever the status changes.
  var onStatus: ((Status) -> Void)?

  private let queue = DispatchQueue(label: "com.undertone.session")
  private let engine = AVAudioEngine()
  private let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(PCMFormat.sampleRate), channels: 1, interleaved: true)!

  private var running = false
  private var expiresAt: Int64?
  private var heartbeat: DispatchSourceTimer?
  private var commandObservation: DarwinObservation?
  private var appCommandObservation: DarwinObservation?
  private var sessionStartedAt = Date()
  /// What the Live Activity last showed, so heartbeats do not update it again.
  private var activityKey: String?
  private var lastCommandId: String?
  private var message: String?

  // The dictation being recorded, if any.
  private var dictationId: String?
  private var commandId: String?
  private var writer: PCMFileWriter?
  private var partial: PartialSpeech?
  private var partialText = ""
  private var startedAt: Date?
  private var level: Double = 0
  /// What the last published state said, so the next heartbeat repeats it.
  private var lastState = SessionState(phase: .ended)

  private override init() {
    super.init()
  }

  var layout: ContainerLayout? { SharedEnvironment.layout() }

  var status: Status {
    queue.sync { currentStatus() }
  }

  // MARK: - Session

  /// Opens the microphone for `minutes`, capped at `SessionLength.maxMinutes` (`nil` means the
  /// cap). Must be called while the app is in the foreground; iOS refuses to start recording from
  /// the background.
  func start(minutes: Int?, completion: ((Result<Status, Error>) -> Void)? = nil) {
    queue.async {
      do {
        try self.startLocked(minutes: minutes)
        let status = self.currentStatus()
        DispatchQueue.main.async { completion?(.success(status)) }
      } catch {
        self.message = Self.describe(error)
        self.publish(SessionState(phase: .failed, problem: Self.problem(for: error), message: self.message))
        let status = self.currentStatus()
        DispatchQueue.main.async { completion?(.failure(error)) }
        self.notify(status)
      }
    }
  }

  func stop() {
    queue.async { self.stopLocked(reason: nil) }
  }

  /// Handles the command the keyboard left, e.g. right after the keyboard opened the app.
  func handlePendingCommand() {
    queue.async { self.readCommand() }
  }

  private func startLocked(minutes: Int?) throws {
    guard layout != nil else { throw SessionError.noContainer }
    guard AVAudioApplication.shared.recordPermission == .granted else { throw SessionError.permissionDenied }
    let now = epochMilliseconds()
    expiresAt = now + Int64(SessionLength.minutes(minutes)) * 60_000
    message = nil
    if running {
      publish(lastState.phase == .recording ? lastState : SessionState(phase: .idle, expiresAt: expiresAt))
      return
    }

    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker])
    try session.setActive(true)

    try installTap()
    engine.prepare()
    try engine.start()
    running = true
    sessionStartedAt = Date()

    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: session)
    center.addObserver(self, selector: #selector(mediaServicesReset(_:)), name: AVAudioSession.mediaServicesWereResetNotification, object: session)
    // A headset or AirPods connecting or going away changes the input: the engine stops by itself
    // and the tap's format is stale. Without this the session would stay "ready" but record
    // nothing.
    center.addObserver(self, selector: #selector(configurationChanged(_:)), name: .AVAudioEngineConfigurationChange, object: engine)

    commandObservation = DarwinNotifications.shared.observe(SharedContract.Notification.sessionCommand) { [weak self] in
      self?.queue.async { self?.readCommand() }
    }
    // Stop and Cancel on the Live Activity.
    appCommandObservation = DarwinNotifications.shared.observe(AppCommands.notification) { [weak self] in
      self?.queue.async { self?.readAppCommand() }
    }

    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(250))
    var beats = 0
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      beats += 1
      if let expiresAt = self.expiresAt, epochMilliseconds() >= expiresAt, self.dictationId == nil {
        self.stopLocked(reason: nil)
        return
      }
      // Four times a second while recording (levels, partial text), once a second otherwise.
      if self.dictationId != nil {
        self.publishRecording()
      } else if beats % 4 == 0 {
        var state = self.lastState
        state.updatedAt = epochMilliseconds()
        state.expiresAt = self.expiresAt
        self.publish(state, notify: false)
      }
    }
    heartbeat = timer
    timer.resume()
    publish(SessionState(phase: .idle, expiresAt: expiresAt))
  }

  private func stopLocked(reason: String?) {
    if dictationId != nil { finishDictation(keep: reason != nil, interruption: reason) }
    heartbeat?.cancel()
    heartbeat = nil
    commandObservation?.cancel()
    commandObservation = nil
    appCommandObservation?.cancel()
    appCommandObservation = nil
    NotificationCenter.default.removeObserver(self)
    if running {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    running = false
    expiresAt = nil
    publish(SessionState(phase: .ended, message: reason))
  }

  // MARK: - Commands from the Live Activity

  /// Stop finishes the dictation being recorded (the keyboard processes it as usual), or ends a
  /// session that is only waiting; Cancel throws the dictation away, or ends the session.
  private func readAppCommand() {
    guard let layout, let command = AppCommands.take(kind: AppCommands.session, layout: layout, now: epochMilliseconds()) else { return }
    if dictationId != nil {
      finishDictation(keep: command.action == .stop, interruption: nil)
    } else {
      stopLocked(reason: nil)
    }
  }

  // MARK: - Commands from the keyboard

  private func readCommand() {
    guard let layout, let command = SessionMailbox(layout: layout).command() else { return }
    guard command.id != lastCommandId, command.isFresh(now: epochMilliseconds()) else { return }
    lastCommandId = command.id
    switch command.action {
    case .start:
      guard running else {
        publish(SessionState(phase: .failed, dictationId: command.dictationId, commandId: command.id, problem: .other, message: "The session is not running"))
        return
      }
      if dictationId == command.dictationId { return }
      if dictationId != nil { finishDictation(keep: false, interruption: nil) }
      beginDictation(command)
    case .stop:
      if dictationId == command.dictationId { finishDictation(keep: true, interruption: nil) }
    case .cancel:
      if dictationId == command.dictationId { finishDictation(keep: false, interruption: nil) }
    case .endSession:
      stopLocked(reason: nil)
    }
  }

  private func beginDictation(_ command: SessionCommand) {
    guard let layout else { return }
    let mailbox = SessionMailbox(layout: layout)
    do {
      writer = try PCMFileWriter(url: mailbox.audioURL(for: "\(command.dictationId).pcm"))
    } catch {
      publish(SessionState(phase: .failed, dictationId: command.dictationId, commandId: command.id, problem: .other, message: Self.describe(error)))
      return
    }
    dictationId = command.dictationId
    commandId = command.id
    startedAt = Date()
    partialText = ""
    level = 0
    let speech = PartialSpeech(language: command.language)
    speech.onText = { [weak self] text in
      self?.queue.async { self?.partialText = text }
    }
    partial = speech.start() ? speech : nil
    publishRecording()
  }

  private func finishDictation(keep: Bool, interruption: String?) {
    guard let id = dictationId, let writer else { return }
    writer.close()
    partial?.stop()
    partial = nil
    let durationMs = writer.durationMs
    let peak = writer.peakLevel
    let file = writer.url.lastPathComponent
    self.writer = nil
    dictationId = nil
    startedAt = nil
    level = 0
    if keep {
      publish(SessionState(
        phase: .captured, expiresAt: expiresAt, dictationId: id, commandId: commandId, elapsedMs: durationMs,
        partialText: partialText, audioFile: file, durationMs: durationMs, peakLevel: peak, interruption: interruption
      ))
    } else {
      try? FileManager.default.removeItem(at: writer.url)
      publish(SessionState(phase: .idle, expiresAt: expiresAt))
    }
    commandId = nil
  }

  // MARK: - Audio

  /// On `queue`. Each tap owns its converter, so buffers from before a route change are never
  /// converted with the new input's format.
  private func installTap() throws {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0,
          let converter = AVAudioConverter(from: inputFormat, to: outputFormat)
    else { throw SessionError.noInput }
    input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
      self?.queue.async { self?.receive(buffer, converter: converter) }
    }
  }

  /// On `queue`: the input changed; pick up its format and carry on, or end the session saying
  /// why (keeping what the current dictation recorded so far).
  private func restartAfterConfigurationChange() {
    guard running else { return }
    do {
      try installTap()
      engine.prepare()
      try engine.start()
    } catch {
      stopLocked(reason: "The microphone changed and could not be reopened. Start the session again.")
    }
  }

  private func receive(_ buffer: AVAudioPCMBuffer, converter: AVAudioConverter) {
    guard let writer else { return }
    let ratio = outputFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
    guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
    var consumed = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      if consumed {
        status.pointee = .noDataNow
        return nil
      }
      consumed = true
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData?[0] else { return }
    let data = Data(bytes: samples, count: Int(output.frameLength) * PCMFormat.bytesPerSample)
    do {
      level = try writer.append(data)
    } catch {
      // Out of storage: hand over what was recorded so far.
      finishDictation(keep: true, interruption: "The iPhone ran out of storage, so recording stopped")
      return
    }
    partial?.append(pcm16: data)
    if let startedAt, Date().timeIntervalSince(startedAt) >= DictationMachine.maxRecording + 5 {
      // The keyboard stops at five minutes; this is the backstop if it never says so.
      finishDictation(keep: true, interruption: "The recording reached the five-minute limit")
    }
  }

  private func publishRecording() {
    guard let id = dictationId else { return }
    publish(SessionState(
      phase: .recording, expiresAt: expiresAt, dictationId: id, commandId: commandId, level: level,
      elapsedMs: Int((startedAt.map { Date().timeIntervalSince($0) } ?? 0) * 1000), partialText: partialText
    ))
  }

  @objc private func interrupted(_ notification: Notification) {
    guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          AVAudioSession.InterruptionType(rawValue: raw) == .began
    else { return }
    // A call or Siri took the microphone. Keep what was said; the session cannot continue.
    queue.async { self.stopLocked(reason: "A call or another app interrupted the recording") }
  }

  @objc private func mediaServicesReset(_ notification: Notification) {
    queue.async { self.stopLocked(reason: "The audio system restarted") }
  }

  @objc private func configurationChanged(_ notification: Notification) {
    queue.async { self.restartAfterConfigurationChange() }
  }

  // MARK: - State

  private func publish(_ state: SessionState, notify: Bool = true) {
    lastState = state
    updateActivity(for: state)
    guard let layout else { return }
    try? SessionMailbox(layout: layout).publish(state)
    DarwinNotifications.post(SharedContract.Notification.sessionState)
    if notify { self.notify(currentStatus()) }
  }

  /// Keeps the Live Activity in step with the session: shown while it runs, ended with it.
  private func updateActivity(for state: SessionState) {
    let ends = expiresAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }
    let content: UndertoneRecordingAttributes.ContentState?
    switch state.phase {
    case .recording:
      content = .init(phase: "recording", startedAt: startedAt ?? Date(), endsAt: ends, detail: "Recording for the keyboard")
    case .ended, .failed:
      content = nil
    default:
      content = running ? .init(phase: "ready", startedAt: sessionStartedAt, endsAt: ends, detail: "Ready for the keyboard") : nil
    }
    let key = content.map { "\($0.phase)|\(expiresAt ?? 0)" }
    guard key != activityKey else { return }
    activityKey = key
    if let content {
      RecordingActivity.session.show(content)
    } else {
      RecordingActivity.session.end()
    }
  }

  private func notify(_ status: Status) {
    DispatchQueue.main.async { self.onStatus?(status) }
  }

  private func currentStatus() -> Status {
    Status(
      active: running,
      phase: running ? lastState.phase.rawValue : (lastState.phase == .failed ? "failed" : "off"),
      expiresAt: expiresAt,
      dictationId: dictationId,
      elapsedMs: dictationId == nil ? 0 : Int((startedAt.map { Date().timeIntervalSince($0) } ?? 0) * 1000),
      message: message ?? lastState.message
    )
  }

  enum SessionError: LocalizedError {
    case noContainer, permissionDenied, noInput

    var errorDescription: String? {
      switch self {
      case .noContainer: return "This build has no App Group, so the keyboard cannot reach the session"
      case .permissionDenied: return "Allow microphone access for Undertone in Settings"
      case .noInput: return "No microphone is available"
      }
    }
  }

  static func problem(for error: Error) -> SessionState.Problem {
    if case SessionError.permissionDenied = error { return .permissionDenied }
    let code = (error as NSError).code
    if code == AVAudioSession.ErrorCode.cannotStartRecording.rawValue || code == AVAudioSession.ErrorCode.insufficientPriority.rawValue {
      return .microphoneBusy
    }
    return .other
  }

  static func describe(_ error: Error) -> String {
    if problem(for: error) == .microphoneBusy { return "The microphone is in use by another app" }
    return (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
  }
}
