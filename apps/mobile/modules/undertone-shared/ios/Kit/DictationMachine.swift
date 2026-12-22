// Copied from native/UndertoneKit/Sources/UndertoneKit/DictationMachine.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Audio an engine finished capturing: raw PCM, 16 kHz mono 16-bit little-endian.
public struct CapturedAudio: Equatable {
  public var file: URL
  public var durationMs: Int
  /// Loudest 50 ms window, 0…1; below `DictationMachine.silenceLevel` nothing was said.
  public var peakLevel: Double
  /// Why recording ended early (a call, Siri, the 5-minute cap…), if it did.
  public var interruption: String?

  public init(file: URL, durationMs: Int, peakLevel: Double, interruption: String? = nil) {
    self.file = file
    self.durationMs = durationMs
    self.peakLevel = peakLevel
    self.interruption = interruption
  }
}

/// Why an engine could not record.
public enum CaptureFailure: Equatable {
  /// This engine cannot work here (no WebKit microphone, the app did not answer…). Try the next.
  case unavailable(String)
  /// The engine did not start in time. Try the next.
  case timedOut
  /// Another app holds the microphone. Trying other engines would fail the same way.
  case microphoneBusy
  /// Microphone permission is missing; the app has to ask for it.
  case permissionDenied
}

public enum ProcessingFailure: Equatable {
  /// No network. The audio is kept and Retry offered.
  case offline
  /// The speech service failed, in words for the user.
  case provider(String)
}

/// A finished, cleaned-up dictation.
public struct ProcessedText: Equatable {
  public var text: String
  public var rawText: String
  public var warning: String?
  public var wordCount: Int
  public var language: String?
  /// Command mode heard a standing rule ("from now on…") rather than a request for text: nothing
  /// is typed, the rule goes to the app with the dictation's queue entry, and `notice` says so.
  public var rule: SpokenRule?
  /// What to show instead of typing, e.g. "Saved: no exclamation marks · Email".
  public var notice: String?

  public init(text: String, rawText: String, warning: String? = nil, wordCount: Int, language: String? = nil, rule: SpokenRule? = nil, notice: String? = nil) {
    self.text = text
    self.rawText = rawText
    self.warning = warning
    self.wordCount = wordCount
    self.language = language
    self.rule = rule
    self.notice = notice
  }
}

/// A standing rule spoken in command mode, for the app to add to Style. The scope holds only the
/// limits the user stated (`category`, `app`, `language`, `mode`); empty means everywhere.
public struct SpokenRule: Codable, Equatable {
  public var text: String
  public var scope: [String: String]

  public init(text: String, scope: [String: String] = [:]) {
    self.text = text
    self.scope = scope
  }
}

/// What to put in the pending queue for History.
public struct DictationOutcome: Equatable {
  public enum Result: Equatable {
    case success(ProcessedText)
    case failure(String)
  }

  public var dictationId: String
  public var engine: CaptureEngineKind
  public var audio: CapturedAudio
  public var result: Result
}

public enum DictationFeedback: Equatable {
  case start, stop, success, error, cancel
}

public enum DictationPhase: Equatable {
  case idle
  /// Typing works; dictation needs something fixed first.
  case setupNeeded(SetupIssue)
  /// An engine is being started.
  case starting(CaptureEngineKind)
  /// The app was opened to record (engine B's first start, or engine C). The user swipes back.
  case waitingForApp(CaptureEngineKind)
  case recording(CaptureEngineKind)
  /// Stop was requested; waiting for the engine to hand over the audio.
  case finishing(CaptureEngineKind)
  case processing
  /// "Microphone in use by another app", with Dismiss and Retry.
  case microphoneBusy
  /// No connection when processing. The audio is kept; Retry is offered.
  case offline
  case failed(message: String, canRetry: Bool)
  /// Engine C finished in the app; the keyboard shows Insert.
  case readyToInsert(String)
  /// A short note that is not an error, e.g. nothing was heard.
  case notice(String)

  public var isBusy: Bool {
    switch self {
    case .starting, .waitingForApp, .recording, .finishing, .processing: return true
    default: return false
    }
  }
}

public enum DictationEvent: Equatable {
  /// The mic key went down. `candidates` come from `EngineSelector`.
  case micDown(at: TimeInterval, candidates: [CaptureEngineKind], dictationId: String)
  /// The mic key came up. A long hold is push-to-talk; a short press leaves it hands-free.
  case micUp(at: TimeInterval)
  /// ✓
  case finish
  /// ✕
  case cancel
  case engineWaitingForApp(CaptureEngineKind, at: TimeInterval)
  case engineStarted(CaptureEngineKind, at: TimeInterval)
  case engineFailed(CaptureEngineKind, CaptureFailure)
  case level(Double)
  case partial(String)
  case captured(CapturedAudio, at: TimeInterval)
  /// Sent about four times a second; drives the cap, its warning and the timeouts.
  case tick(at: TimeInterval)
  case processed(ProcessedText)
  case processingFailed(ProcessingFailure)
  case retry(at: TimeInterval)
  case dismiss
  /// Engine C's result arrived from the app.
  case handoffArrived(String)
  case insertHandoff
  /// Full Access, permissions or keys changed.
  case setupChanged(SetupIssue?)
}

public enum DictationEffect: Equatable {
  case startEngine(CaptureEngineKind, dictationId: String)
  case stopEngine(CaptureEngineKind)
  case cancelEngine(CaptureEngineKind)
  case process(dictationId: String, audio: CapturedAudio)
  case cancelProcessing(dictationId: String)
  /// Type the text into the field.
  case insert(String)
  /// Add the dictation to the pending queue for History.
  case record(DictationOutcome)
  /// Queue a failure that is still on screen with Retry, keeping its audio for the retry. If iOS
  /// closes the keyboard now, the dictation is already on its way to History. A later `record`
  /// for the same dictation replaces it.
  case keepForRetry(DictationOutcome)
  case discardAudio(URL)
  case feedback(DictationFeedback)
  case rememberWorkingEngine(CaptureEngineKind)
  /// Remember that this engine failed, so the next attempt skips it.
  case noteEngineFailure(CaptureEngineKind, String)
}

/// The keyboard's dictation flow as a pure state machine: events in, effects out. The keyboard
/// controller performs the effects (engines, processing, insertion, the pending queue) and feeds
/// the results back as events. Times are seconds on a monotonic clock.
public struct DictationMachine {
  /// The 5-minute cap per dictation (the keyboard's memory and run-time budget).
  public static let maxRecording: TimeInterval = 5 * 60
  /// The countdown to the cap appears from here.
  public static let capWarning: TimeInterval = 4 * 60 + 30
  /// After this, processing gives up and the dictation goes to History for a retry.
  public static let processingTimeout: TimeInterval = 60
  /// Holding the mic at least this long is push-to-talk.
  public static let holdThreshold: TimeInterval = 0.35
  /// An engine that has not started after this is skipped.
  public static let startTimeout: TimeInterval = 6
  /// Engine B's first start waits this long for the app to begin recording.
  public static let sessionLaunchTimeout: TimeInterval = 60
  public static let minimumDurationMs = 300
  public static let silenceLevel = 0.004

  public private(set) var phase: DictationPhase = .idle
  public private(set) var dictationId: String?
  public private(set) var engine: CaptureEngineKind?
  /// 0…1 while recording.
  public private(set) var level: Double = 0
  public private(set) var partialText = ""
  public private(set) var elapsedMs = 0
  /// True from 4:30 until the cap.
  public private(set) var nearCap = false
  /// True once a short press left recording running without the key held.
  public private(set) var handsFree = false
  /// Why the last recording ended early, shown while processing.
  public private(set) var interruption: String?
  /// When off, failures are not promised to be in History.
  public var historyEnabled = true

  private var pressedAt: TimeInterval?
  private var stopOnRelease = false
  private var candidates: [CaptureEngineKind] = []
  private var remaining: [CaptureEngineKind] = []
  private var phaseSince: TimeInterval = 0
  private var recordingSince: TimeInterval?
  private var heldAudio: CapturedAudio?
  private var lastFailure: String?
  /// The held audio is already in the pending queue (`keepForRetry`).
  private var keptForRetry = false

  public init() {}

  /// Audio kept for Retry (offline or failed processing).
  public var retainedAudio: CapturedAudio? { heldAudio }

  /// The dictation whose audio files are in use: being recorded, processed or kept for Retry.
  /// Leftover-audio sweeps leave its files alone.
  public var liveDictationId: String? {
    phase.isBusy || heldAudio != nil ? dictationId : nil
  }

  public mutating func handle(_ event: DictationEvent) -> [DictationEffect] {
    switch event {
    case let .micDown(at, candidates, dictationId):
      return micDown(at: at, candidates: candidates, dictationId: dictationId)

    case let .micUp(at):
      if stopOnRelease {
        stopOnRelease = false
        return finish()
      }
      guard let pressed = pressedAt else { return [] }
      pressedAt = nil
      switch phase {
      case .starting, .recording:
        if at - pressed >= Self.holdThreshold { return finish() }
        handsFree = true
        return []
      default:
        return []
      }

    case .finish:
      return finish()

    case .cancel:
      return cancel()

    case let .engineWaitingForApp(kind, at):
      guard phase == .starting(kind) else { return [] }
      enter(.waitingForApp(kind), at: at)
      pressedAt = nil
      return []

    case let .engineStarted(kind, at):
      switch phase {
      case .starting(kind), .waitingForApp(kind):
        enter(.recording(kind), at: at)
        recordingSince = at
        engine = kind
        return [.feedback(.start), .rememberWorkingEngine(kind)]
      default:
        // Started after the user gave up on it: make sure it stops.
        return phase.isBusy && engine == kind ? [] : [.cancelEngine(kind)]
      }

    case let .engineFailed(kind, failure):
      return engineFailed(kind, failure)

    case let .level(value):
      if case .recording = phase { level = max(0, min(1, value)) }
      return []

    case let .partial(text):
      switch phase {
      case .recording, .finishing: partialText = text
      default: break
      }
      return []

    case let .captured(audio, at):
      return captured(audio, at: at)

    case let .tick(at):
      return tick(at: at)

    case let .processed(result):
      guard phase == .processing, let audio = heldAudio, let id = dictationId, let engine else { return [] }
      if result.rule != nil, result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        // A rule to save, not text to type: the queue entry carries it to the app.
        heldAudio = nil
        keptForRetry = false
        phase = .notice(result.notice ?? "Saved to your style")
        let outcome = DictationOutcome(dictationId: id, engine: engine, audio: audio, result: .success(result))
        return [.record(outcome), .feedback(.success)]
      }
      if result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        let notice = "No speech was recognised in that recording."
        // A retry of a dictation already queued for History updates that entry instead.
        let effects = keptForRetry ? giveUpOnHeldAudio(message: notice) : [.discardAudio(audio.file)]
        heldAudio = nil
        keptForRetry = false
        phase = .notice(notice)
        return effects
      }
      heldAudio = nil
      keptForRetry = false
      phase = .idle
      let outcome = DictationOutcome(dictationId: id, engine: engine, audio: audio, result: .success(result))
      return [.insert(result.text), .record(outcome), .feedback(.success)]

    case let .processingFailed(failure):
      guard phase == .processing else { return [] }
      switch failure {
      case .offline:
        lastFailure = "There was no internet connection"
        phase = .offline
      case let .provider(message):
        lastFailure = message
        phase = .failed(message: message, canRetry: heldAudio != nil)
      }
      var effects: [DictationEffect] = []
      if historyEnabled, let audio = heldAudio, let id = dictationId, let engine, let lastFailure {
        keptForRetry = true
        effects.append(.keepForRetry(DictationOutcome(dictationId: id, engine: engine, audio: audio, result: .failure(lastFailure))))
      }
      return effects + [.feedback(.error)]

    case let .retry(at):
      switch phase {
      case .offline, .failed(_, true):
        guard let audio = heldAudio, let id = dictationId else { return [] }
        enter(.processing, at: at)
        return [.process(dictationId: id, audio: audio)]
      case .microphoneBusy:
        guard let id = dictationId else { return [] }
        return micDown(at: at, candidates: candidates, dictationId: id, pressed: false)
      default:
        return []
      }

    case .dismiss:
      switch phase {
      case .offline, .failed:
        return giveUpOnHeldAudio(message: lastFailure ?? "The dictation could not be processed")
      case .microphoneBusy, .notice, .readyToInsert:
        phase = .idle
        return []
      default:
        return []
      }

    case let .handoffArrived(text):
      if phase.isBusy, phase != .waitingForApp(.app) { return [] }
      guard !text.isEmpty else { return [] }
      phase = .readyToInsert(text)
      return []

    case .insertHandoff:
      guard case let .readyToInsert(text) = phase else { return [] }
      phase = .idle
      return [.insert(text), .feedback(.success)]

    case let .setupChanged(issue):
      if let issue {
        if !phase.isBusy { phase = .setupNeeded(issue) }
      } else if case .setupNeeded = phase {
        phase = .idle
      }
      return []
    }
  }

  // MARK: - Steps

  private mutating func micDown(at: TimeInterval, candidates: [CaptureEngineKind], dictationId: String, pressed: Bool = true) -> [DictationEffect] {
    switch phase {
    case .starting, .recording:
      // A press while recording finishes it when the key comes up.
      stopOnRelease = true
      pressedAt = nil
      return []
    case .idle, .notice, .readyToInsert, .microphoneBusy, .offline, .failed:
      break
    default:
      return []
    }
    guard let first = candidates.first else { return [] }
    // A failed dictation still waiting for Retry goes to History rather than being lost.
    let prelude = heldAudio != nil ? giveUpOnHeldAudio(message: lastFailure ?? "The dictation could not be processed") : []
    self.candidates = candidates
    remaining = Array(candidates.dropFirst())
    self.dictationId = dictationId
    engine = first
    level = 0
    partialText = ""
    elapsedMs = 0
    nearCap = false
    handsFree = !pressed
    interruption = nil
    stopOnRelease = false
    recordingSince = nil
    heldAudio = nil
    lastFailure = nil
    keptForRetry = false
    pressedAt = pressed ? at : nil
    enter(.starting(first), at: at)
    return prelude + [.startEngine(first, dictationId: dictationId)]
  }

  private mutating func finish() -> [DictationEffect] {
    pressedAt = nil
    switch phase {
    case let .recording(kind):
      phase = .finishing(kind)
      return [.stopEngine(kind), .feedback(.stop)]
    case let .starting(kind), let .waitingForApp(kind):
      // Released before any audio flowed.
      phase = .notice("That was too short to transcribe.")
      return [.cancelEngine(kind)]
    default:
      return []
    }
  }

  private mutating func cancel() -> [DictationEffect] {
    pressedAt = nil
    stopOnRelease = false
    switch phase {
    case let .starting(kind), let .waitingForApp(kind), let .recording(kind), let .finishing(kind):
      phase = .idle
      return [.cancelEngine(kind), .feedback(.cancel)]
    case .processing:
      var effects: [DictationEffect] = []
      if let id = dictationId { effects.append(.cancelProcessing(dictationId: id)) }
      if keptForRetry {
        // Cancelling a retry keeps the dictation in History, like Dismiss.
        effects += giveUpOnHeldAudio(message: lastFailure ?? "The dictation could not be processed")
      } else if let audio = heldAudio {
        effects.append(.discardAudio(audio.file))
      }
      phase = .idle
      heldAudio = nil
      return effects + [.feedback(.cancel)]
    case .offline, .failed:
      // Cancelling an error keeps the dictation, like Dismiss.
      return giveUpOnHeldAudio(message: lastFailure ?? "The dictation could not be processed")
    case .microphoneBusy, .notice, .readyToInsert:
      phase = .idle
      return []
    case .idle, .setupNeeded:
      return []
    }
  }

  private mutating func engineFailed(_ kind: CaptureEngineKind, _ failure: CaptureFailure) -> [DictationEffect] {
    switch phase {
    case .starting(kind), .waitingForApp(kind), .recording(kind), .finishing(kind):
      break
    default:
      return []
    }
    let wasRecording: Bool
    if case .starting = phase { wasRecording = false } else if case .waitingForApp = phase { wasRecording = false } else { wasRecording = true }

    switch failure {
    case .microphoneBusy:
      phase = .microphoneBusy
      return [.feedback(.error)]
    case .permissionDenied:
      // Only engine C can ask for the microphone (in the app).
      if !wasRecording, remaining.contains(.app) {
        remaining = [.app]
        return startNext(after: kind, reason: "Microphone permission is missing")
      }
      phase = .setupNeeded(.noMicrophonePermission)
      return [.feedback(.error)]
    case let .unavailable(reason):
      if wasRecording {
        phase = .failed(message: "Recording stopped unexpectedly. \(reason)", canRetry: false)
        return [.noteEngineFailure(kind, reason), .feedback(.error)]
      }
      return startNext(after: kind, reason: reason)
    case .timedOut:
      if wasRecording {
        phase = .failed(message: "Recording stopped unexpectedly.", canRetry: false)
        return [.noteEngineFailure(kind, "It stopped responding"), .feedback(.error)]
      }
      return startNext(after: kind, reason: "It did not start in time")
    }
  }

  private mutating func startNext(after kind: CaptureEngineKind, reason: String) -> [DictationEffect] {
    var effects: [DictationEffect] = [.noteEngineFailure(kind, reason)]
    guard let next = remaining.first, let id = dictationId else {
      phase = .failed(message: "Recording could not start. \(reason).", canRetry: false)
      return effects + [.feedback(.error)]
    }
    remaining.removeFirst()
    engine = next
    phase = .starting(next)
    // Keeps the clock of the first attempt's start for the timeout; reset on the next tick.
    phaseSince = -1
    effects.append(.startEngine(next, dictationId: id))
    return effects
  }

  private mutating func captured(_ audio: CapturedAudio, at: TimeInterval) -> [DictationEffect] {
    let wasFinishing: Bool
    switch phase {
    case .finishing: wasFinishing = true
    case .recording: wasFinishing = false
    default:
      // Nobody is waiting for it any more.
      return [.discardAudio(audio.file)]
    }
    level = 0
    var effects: [DictationEffect] = wasFinishing ? [] : [.feedback(.stop)]
    if audio.durationMs < Self.minimumDurationMs {
      phase = .notice("That was too short to transcribe.")
      return effects + [.discardAudio(audio.file)]
    }
    if audio.peakLevel < Self.silenceLevel {
      phase = .notice("Nothing was heard. Check that the microphone is not muted.")
      return effects + [.discardAudio(audio.file)]
    }
    guard let id = dictationId else { return effects + [.discardAudio(audio.file)] }
    heldAudio = audio
    interruption = audio.interruption
    elapsedMs = audio.durationMs
    enter(.processing, at: at)
    effects.append(.process(dictationId: id, audio: audio))
    return effects
  }

  private mutating func tick(at: TimeInterval) -> [DictationEffect] {
    if phaseSince < 0 { phaseSince = at }
    switch phase {
    case let .starting(kind):
      if at - phaseSince >= Self.startTimeout { return engineFailed(kind, .timedOut) }
    case .waitingForApp(.session):
      if at - phaseSince >= Self.sessionLaunchTimeout {
        return engineFailed(.session, .unavailable("Undertone did not start recording"))
      }
    case .recording:
      guard let since = recordingSince else { return [] }
      let elapsed = at - since
      elapsedMs = Int(elapsed * 1000)
      nearCap = elapsed >= Self.capWarning
      if elapsed >= Self.maxRecording { return finish() }
    case .processing:
      if at - phaseSince >= Self.processingTimeout {
        var effects: [DictationEffect] = []
        if let id = dictationId { effects.append(.cancelProcessing(dictationId: id)) }
        let message = "Processing took longer than a minute"
        lastFailure = message
        effects += giveUpOnHeldAudio(message: message)
        phase = .failed(
          message: historyEnabled ? "\(message). The dictation is saved in History, where you can retry it." : "\(message).",
          canRetry: false
        )
        return effects + [.feedback(.error)]
      }
    default:
      break
    }
    return []
  }

  /// Hands audio that could not be processed to History, then goes idle.
  private mutating func giveUpOnHeldAudio(message: String) -> [DictationEffect] {
    phase = .idle
    keptForRetry = false
    guard let audio = heldAudio, let id = dictationId, let engine else { return [] }
    heldAudio = nil
    return [.record(DictationOutcome(dictationId: id, engine: engine, audio: audio, result: .failure(message)))]
  }

  private mutating func enter(_ next: DictationPhase, at: TimeInterval) {
    phase = next
    phaseSince = at
  }
}
