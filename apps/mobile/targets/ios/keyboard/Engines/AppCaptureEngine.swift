import UIKit

/// Engine C: the keyboard opens the app, which records and processes the dictation itself,
/// adds it to History and the clipboard, and leaves the text in the App Group. When the user
/// comes back, the keyboard offers **Insert** (the controller watches for the result). Used in
/// Lockdown Mode, without microphone permission, or when engines A and B cannot start.
final class AppCaptureEngine: CaptureEngine {
  let kind = CaptureEngineKind.app

  private let emit: EngineEmitter
  private weak var responder: UIResponder?
  private var layout: ContainerLayout?

  init(responder: UIResponder, emit: @escaping EngineEmitter) {
    self.responder = responder
    self.emit = emit
  }

  func start(_ request: CaptureRequest) {
    layout = request.layout
    do {
      try? FileManager.default.removeItem(at: request.layout.handoffResult)
      try AtomicFile.writeJSON(request.handoff, to: request.layout.handoffRequest)
    } catch {
      emit(.engineFailed(kind, .unavailable(String(localized: "The keyboard could not reach Undertone"))))
      return
    }
    if AppOpener.open(SharedContract.Link.record, from: responder) {
      emit(.engineWaitingForApp(kind, at: machineNow()))
    } else {
      emit(.engineFailed(kind, .unavailable(String(localized: "Open Undertone to dictate"))))
    }
  }

  /// The app decides when its recording ends; the keyboard only waits for the result.
  func stop() {}

  func cancel() {
    if let layout { try? FileManager.default.removeItem(at: layout.handoffRequest) }
    layout = nil
  }

  func keyboardDidAppear() {}
}
