import Foundation
import UIKit

/// What an engine needs to know about the dictation it records.
struct CaptureRequest {
  let dictationId: String
  let layout: ContainerLayout
  /// `auto` or an ISO 639-1 code, for on-device partial text.
  let language: String
  /// Engine C hands the field context to the app.
  let handoff: HandoffRequest
}

/// One way of getting audio. Engines report back only through `emit`,
/// always on the main queue, with the events `DictationMachine` understands: started, waiting
/// for the app, failed, level, partial text and captured audio.
protocol CaptureEngine: AnyObject {
  var kind: CaptureEngineKind { get }
  func start(_ request: CaptureRequest)
  /// Stop and hand over the audio (`captured`).
  func stop()
  /// Stop and throw the audio away. Must be safe to call at any time.
  func cancel()
  /// The keyboard reappeared, e.g. after the user swiped back from the app.
  func keyboardDidAppear()
}

typealias EngineEmitter = (DictationEvent) -> Void

/// A monotonic clock in seconds, the time base `DictationMachine` uses.
func machineNow() -> TimeInterval {
  ProcessInfo.processInfo.systemUptime
}

/// Opens the containing app from the keyboard. Keyboards cannot use `UIApplication.shared`, so
/// this walks the responder chain to the application object and asks it to open the URL. Needs
/// Full Access. Opens only Undertone's own links (App Review 4.4.1).
enum AppOpener {
  @discardableResult
  static func open(_ link: String, from responder: UIResponder?) -> Bool {
    guard let url = URL(string: link), url.scheme == "undertone" else { return false }
    let selector = sel_registerName("openURL:options:completionHandler:")
    var current = responder
    while let candidate = current {
      if candidate.isKind(of: UIApplication.self), candidate.responds(to: selector),
         let method = candidate.method(for: selector) {
        typealias OpenURL = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void
        let open = unsafeBitCast(method, to: OpenURL.self)
        open(candidate, selector, url as NSURL, NSDictionary(), nil)
        return true
      }
      current = candidate.next
    }
    return false
  }
}
