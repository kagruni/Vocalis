import AVFoundation

/// One recording: the audio session, the engine tap, a converter to the target format and the
/// file the samples go to. Create, `start()`, then `stop()` exactly once.
///
/// Threads: `start()`/`stop()` come from the module's queue, buffers from the audio thread and
/// notifications from whichever thread posts them. Everything that changes state (the engine,
/// `stopped`, the file, the counts) runs on `queue`, so a route change racing `stop()` cannot
/// restart the engine afterwards or write to a closed file.
final class PcmRecorder {
  struct Result {
    let url: URL
    let sampleRate: Double
    let durationMs: Int
    let interruption: String?
  }

  private let sampleRate: Double
  private let onLevel: (Double, Int) -> Void
  private let onInterrupted: (String) -> Void

  private let engine = AVAudioEngine()
  private let targetFormat: AVAudioFormat
  private let url: URL
  private let fileHandle: FileHandle
  /// The one place state changes; see the type's comment. Also keeps file writes off the audio
  /// thread and in order.
  private let queue = DispatchQueue(label: "undertone.audio.recorder")

  // Only touched on `queue`.
  private var samplesWritten: Int = 0
  private var interruption: String?
  private var stopped = false
  private var observers: [NSObjectProtocol] = []

  init(sampleRate: Double, onLevel: @escaping (Double, Int) -> Void, onInterrupted: @escaping (String) -> Void) throws {
    self.sampleRate = sampleRate
    self.onLevel = onLevel
    self.onInterrupted = onInterrupted
    guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true) else {
      throw AudioStartException("unsupported sample rate \(sampleRate)")
    }
    targetFormat = format
    url = FileManager.default.temporaryDirectory.appendingPathComponent("undertone-\(UUID().uuidString).pcm")
    guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
      throw AudioStartException("could not create the recording file")
    }
    fileHandle = try FileHandle(forWritingTo: url)
  }

  func start() throws {
    try queue.sync { try startOnQueue() }
  }

  private func startOnQueue() throws {
    dispatchPrecondition(condition: .onQueue(queue))
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.record, mode: .default, options: [.allowBluetooth])
      try session.setActive(true)
      try installTap()
      engine.prepare()
      try engine.start()
    } catch let error as AudioStartException {
      cleanUpAfterFailedStart()
      throw error
    } catch {
      cleanUpAfterFailedStart()
      throw AudioStartException(error.localizedDescription)
    }
    observe()
  }

  func stop() -> Result {
    let (samples, reason) = queue.sync { () -> (Int, String?) in
      if !stopped {
        stopped = true
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        // Buffers already queued see `stopped` and are dropped, so nothing writes after this.
        try? fileHandle.synchronize()
        try? fileHandle.close()
      }
      return (samplesWritten, interruption)
    }
    return Result(url: url, sampleRate: sampleRate, durationMs: Int(Double(samples) / sampleRate * 1000), interruption: reason)
  }

  // MARK: - Capture

  private func installTap() throws {
    dispatchPrecondition(condition: .onQueue(queue))
    let input = engine.inputNode
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      throw AudioStartException("no microphone input is available")
    }
    guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
      throw AudioStartException("cannot convert from \(inputFormat)")
    }
    // Each tap owns its converter, so the audio thread never reads one a route change replaces.
    input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
      self?.handle(buffer, converter: converter)
    }
  }

  /// On the audio thread: converts, then hands the samples to `queue`.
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

    let count = Int(output.frameLength)
    let data = Data(bytes: channel, count: count * MemoryLayout<Int16>.size)
    var sum: Double = 0
    for index in 0..<count {
      let sample = Double(channel[index]) / 32768
      sum += sample * sample
    }
    let level = (sum / Double(count)).squareRoot()

    queue.async { [weak self] in
      guard let self, !self.stopped else { return }
      try? self.fileHandle.write(contentsOf: data)
      self.samplesWritten += count
      let durationMs = Int(Double(self.samplesWritten) / self.sampleRate * 1000)
      self.onLevel(level, durationMs)
    }
  }

  // MARK: - Interruptions and route changes

  /// Callbacks arrive on the posting thread; each one hops onto `queue` before touching anything.
  private func observe() {
    dispatchPrecondition(condition: .onQueue(queue))
    let center = NotificationCenter.default
    observers.append(center.addObserver(
      forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: nil
    ) { [weak self] notification in
      guard
        let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
        AVAudioSession.InterruptionType(rawValue: raw) == .began
      else { return }
      self?.onQueue { $0.interrupt("Recording stopped because another app or a call took the microphone") }
    })
    // The input device changed (headset plugged in or removed, AirPods connected). The engine
    // stops itself; pick up the new input format and carry on.
    observers.append(center.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
    ) { [weak self] _ in
      self?.onQueue { $0.restartAfterConfigurationChange() }
    })
    observers.append(center.addObserver(
      forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil
    ) { [weak self] _ in
      self?.onQueue { $0.interrupt("Recording stopped because the system audio service restarted") }
    })
  }

  private func onQueue(_ work: @escaping (PcmRecorder) -> Void) {
    queue.async { [weak self] in
      guard let self else { return }
      work(self)
    }
  }

  private func restartAfterConfigurationChange() {
    dispatchPrecondition(condition: .onQueue(queue))
    // Stopped, or already ended by an interruption: leave the engine off.
    guard !stopped, interruption == nil else { return }
    engine.inputNode.removeTap(onBus: 0)
    do {
      try installTap()
      engine.prepare()
      try engine.start()
    } catch {
      interrupt("Recording stopped because the microphone changed")
    }
  }

  private func interrupt(_ reason: String) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !stopped, interruption == nil else { return }
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    interruption = reason
    onInterrupted(reason)
  }

  private func cleanUpAfterFailedStart() {
    dispatchPrecondition(condition: .onQueue(queue))
    stopped = true
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    try? fileHandle.close()
    try? FileManager.default.removeItem(at: url)
  }
}
