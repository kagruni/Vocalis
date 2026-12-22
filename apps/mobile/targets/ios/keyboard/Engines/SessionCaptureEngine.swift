import UIKit

/// Engine B: the app records in a background "session" and hands the audio to the keyboard.
/// If no session is running, the keyboard leaves its start command in the App Group and opens
/// the app, which starts the session and begins recording at once; the user swipes back. The two
/// sides talk through Kit/SessionProtocol.swift: command and state files plus Darwin
/// notifications, with polling while the keyboard is visible because a suspended keyboard can
/// miss a notification.
final class SessionCaptureEngine: CaptureEngine {
  let kind = CaptureEngineKind.session

  private let emit: EngineEmitter
  private weak var responder: UIResponder?
  private var request: CaptureRequest?
  private var observation: DarwinObservation?
  private var poll: Timer?
  private var started = false
  private var finished = false

  init(responder: UIResponder, emit: @escaping EngineEmitter) {
    self.responder = responder
    self.emit = emit
  }

  func start(_ request: CaptureRequest) {
    reset()
    self.request = request
    let mailbox = SessionMailbox(layout: request.layout)
    let alive = mailbox.state()?.isAlive(now: epochMilliseconds()) ?? false
    do {
      try mailbox.send(SessionCommand(action: .start, dictationId: request.dictationId, language: request.language))
    } catch {
      emit(.engineFailed(kind, .unavailable(String(localized: "The keyboard could not reach Undertone"))))
      return
    }
    observation = DarwinNotifications.shared.observe(SharedContract.Notification.sessionState) { [weak self] in self?.check() }
    let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.check() }
    RunLoop.main.add(timer, forMode: .common)
    poll = timer

    if alive {
      DarwinNotifications.post(SharedContract.Notification.sessionCommand)
    } else if AppOpener.open(SharedContract.Link.session, from: responder) {
      emit(.engineWaitingForApp(kind, at: machineNow()))
    } else {
      reset()
      emit(.engineFailed(kind, .unavailable(String(localized: "The keyboard could not open Undertone"))))
    }
  }

  func stop() {
    send(.stop)
  }

  func cancel() {
    guard let request else { return }
    send(.cancel)
    // If the session already handed the audio over, nobody else will delete it.
    let mailbox = SessionMailbox(layout: request.layout)
    if let state = mailbox.state(), state.dictationId == request.dictationId, state.phase == .captured, let file = state.audioFile {
      try? FileManager.default.removeItem(at: mailbox.audioURL(for: file))
    }
    reset()
  }

  func keyboardDidAppear() {
    check()
  }

  private func send(_ action: SessionCommand.Action) {
    guard let request else { return }
    try? SessionMailbox(layout: request.layout).send(SessionCommand(action: action, dictationId: request.dictationId, language: request.language))
    DarwinNotifications.post(SharedContract.Notification.sessionCommand)
  }

  /// Reads the session's state and turns what concerns this dictation into machine events.
  private func check() {
    guard let request, !finished else { return }
    let mailbox = SessionMailbox(layout: request.layout)
    guard let state = mailbox.state() else { return }
    if state.phase == .ended, started {
      finished = true
      reset()
      emit(.engineFailed(kind, .unavailable(state.message ?? String(localized: "The Undertone session ended"))))
      return
    }
    guard state.dictationId == request.dictationId else { return }
    switch state.phase {
    case .recording:
      if !started {
        started = true
        emit(.engineStarted(kind, at: machineNow()))
      }
      emit(.level(min(1, state.level * 4)))
      if !state.partialText.isEmpty { emit(.partial(state.partialText)) }
    case .captured:
      guard let file = state.audioFile else { return }
      finished = true
      if !started { emit(.engineStarted(kind, at: machineNow())) }
      let audio = CapturedAudio(
        file: mailbox.audioURL(for: file),
        durationMs: state.durationMs ?? state.elapsedMs,
        peakLevel: state.peakLevel ?? 0,
        interruption: state.interruption
      )
      if !state.partialText.isEmpty { emit(.partial(state.partialText)) }
      reset()
      emit(.captured(audio, at: machineNow()))
    case .failed:
      finished = true
      reset()
      switch state.problem {
      case .microphoneBusy?: emit(.engineFailed(kind, .microphoneBusy))
      case .permissionDenied?: emit(.engineFailed(kind, .permissionDenied))
      default: emit(.engineFailed(kind, .unavailable(state.message ?? String(localized: "Undertone could not record"))))
      }
    case .idle, .ended:
      break
    }
  }

  private func reset() {
    poll?.invalidate()
    poll = nil
    observation?.cancel()
    observation = nil
    request = nil
    started = false
    finished = false
  }
}
