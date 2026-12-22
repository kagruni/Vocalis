import UIKit
import WebKit

/// Engine A: records inside the keyboard through a tiny, nearly invisible web view. Keyboard
/// extensions cannot record with `AVAudioSession`, but WebKit's `getUserMedia` captures audio
/// in WebKit's own process. The page downsamples to 16 kHz 16-bit PCM and sends chunks here;
/// a heartbeat from Swift every second keeps it going, and the page stops the microphone on its
/// own if the heartbeat stops (the keyboard was killed). Apple does not document
/// this, so the other engines are the fallback.
final class WebCaptureEngine: NSObject, CaptureEngine {
  let kind = CaptureEngineKind.inKeyboard

  private weak var container: UIView?
  private let emit: EngineEmitter
  private var webView: WKWebView?
  private var request: CaptureRequest?
  private var writer: PCMFileWriter?
  private var partial: PartialSpeech?
  private var heartbeat: Timer?
  private var stopDeadline: Timer?
  private var pageLoaded = false
  private var startWhenLoaded = false
  private var started = false
  private var lastLevelSent: TimeInterval = 0

  init(container: UIView, emit: @escaping EngineEmitter) {
    self.container = container
    self.emit = emit
  }

  func start(_ request: CaptureRequest) {
    teardown(deleteAudio: true)
    self.request = request
    do {
      writer = try PCMFileWriter(url: request.layout.capture.appendingPathComponent("\(request.dictationId).pcm"))
    } catch {
      emit(.engineFailed(kind, .unavailable(String(localized: "The keyboard could not save audio"))))
      return
    }
    guard let webView = makeWebView() else {
      emit(.engineFailed(kind, .unavailable(String(localized: "The keyboard could not host the recorder"))))
      return
    }
    started = false
    if pageLoaded {
      run("undertoneStart()")
    } else {
      startWhenLoaded = true
      webView.loadHTMLString(Self.page, baseURL: URL(string: "https://keyboard.undertone.invalid/"))
    }
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.run("undertoneHeartbeat()") }
    RunLoop.main.add(timer, forMode: .common)
    heartbeat = timer
  }

  func stop() {
    guard request != nil else { return }
    run("undertoneStop()")
    // The page answers with `stopped` after flushing its last samples; don't wait forever.
    stopDeadline?.invalidate()
    let deadline = Timer(timeInterval: 1.5, repeats: false) { [weak self] _ in self?.finish(interruption: nil) }
    RunLoop.main.add(deadline, forMode: .common)
    stopDeadline = deadline
  }

  func cancel() {
    run("undertoneStop()")
    teardown(deleteAudio: true)
  }

  func keyboardDidAppear() {
    // Nothing to re-check: the page reports by itself while the keyboard is alive.
  }

  // MARK: - Page messages

  fileprivate func receive(_ body: Any) {
    guard let message = body as? [String: Any], let type = message["type"] as? String, request != nil else { return }
    switch type {
    case "started":
      guard !started else { return }
      started = true
      if let request {
        let speech = PartialSpeech(language: request.language)
        speech.onText = { [weak self] text in self?.emit(.partial(text)) }
        partial = speech.start() ? speech : nil
      }
      emit(.engineStarted(kind, at: machineNow()))
    case "chunk":
      guard let encoded = message["data"] as? String, let data = Data(base64Encoded: encoded), let writer else { return }
      let level: Double
      do {
        level = try writer.append(data)
      } catch {
        // Out of storage: keep what was recorded so far, as for an interruption.
        run("undertoneStop()")
        finish(interruption: String(localized: "The iPhone ran out of storage, so recording stopped"))
        return
      }
      partial?.append(pcm16: data)
      let now = machineNow()
      if now - lastLevelSent >= 0.05 {
        lastLevelSent = now
        emit(.level(min(1, level * 4)))
      }
    case "stopped":
      finish(interruption: nil)
    case "ended":
      // The track ended without being asked to: a call, Siri, or another app took the microphone.
      if started {
        finish(interruption: (message["reason"] as? String) == "heartbeat" ? String(localized: "The keyboard stopped responding") : String(localized: "A call or another app interrupted the recording"))
      } else {
        emit(.engineFailed(kind, .microphoneBusy))
        teardown(deleteAudio: true)
      }
    case "error":
      let failure = Self.failure(name: message["name"] as? String ?? "", message: message["message"] as? String ?? "")
      teardown(deleteAudio: true)
      emit(.engineFailed(kind, failure))
    default:
      break
    }
  }

  static func failure(name: String, message: String) -> CaptureFailure {
    switch name {
    case "NotAllowedError", "SecurityError":
      return .permissionDenied
    case "NotReadableError", "AbortError", "TrackStartError":
      return .microphoneBusy
    default:
      return .unavailable(message.isEmpty ? String(localized: "WebKit could not open the microphone in the keyboard") : message)
    }
  }

  fileprivate func pageDidLoad() {
    pageLoaded = true
    if startWhenLoaded {
      startWhenLoaded = false
      run("undertoneStart()")
    }
  }

  fileprivate func pageFailed(_ error: Error) {
    guard request != nil else { return }
    if started {
      // Keep what was recorded before the page died.
      finish(interruption: String(localized: "The recorder stopped unexpectedly"))
      return
    }
    teardown(deleteAudio: true)
    emit(.engineFailed(kind, .unavailable(error.localizedDescription)))
  }

  private func finish(interruption: String?) {
    guard let writer else { return }
    writer.close()
    let audio = CapturedAudio(file: writer.url, durationMs: writer.durationMs, peakLevel: writer.peakLevel, interruption: interruption)
    self.writer = nil
    teardown(deleteAudio: false)
    emit(.captured(audio, at: machineNow()))
  }

  /// Stops timers and speech, and removes the web view so the microphone indicator goes away
  /// and its memory is returned.
  private func teardown(deleteAudio: Bool) {
    heartbeat?.invalidate()
    heartbeat = nil
    stopDeadline?.invalidate()
    stopDeadline = nil
    partial?.stop()
    partial = nil
    if let writer {
      writer.close()
      if deleteAudio { try? FileManager.default.removeItem(at: writer.url) }
    }
    writer = nil
    request = nil
    started = false
    startWhenLoaded = false
    if let webView {
      webView.configuration.userContentController.removeScriptMessageHandler(forName: "undertone")
      webView.stopLoading()
      webView.removeFromSuperview()
    }
    webView = nil
    pageLoaded = false
  }

  private func run(_ script: String) {
    webView?.evaluateJavaScript(script, completionHandler: nil)
  }

  private func makeWebView() -> WKWebView? {
    if let webView { return webView }
    guard let container else { return nil }
    let configuration = WKWebViewConfiguration()
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.userContentController.add(MessageProxy(engine: self), name: "undertone")
    let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
    webView.alpha = 0.01
    webView.isUserInteractionEnabled = false
    webView.isAccessibilityElement = false
    webView.accessibilityElementsHidden = true
    webView.uiDelegate = self
    webView.navigationDelegate = self
    container.addSubview(webView)
    self.webView = webView
    return webView
  }

  /// The recorder page. Kept inline so the keyboard ships no web assets.
  static let page = """
  <!doctype html><html><head><meta charset="utf-8"></head><body><script>
  (function () {
    var TARGET = 16000, CHUNK = 1600;
    var post = function (message) { window.webkit.messageHandlers.undertone.postMessage(message); };
    var context = null, stream = null, node = null, source = null, watchdog = null;
    var lastBeat = Date.now(), ratio = 3, carry = 0, sum = 0, count = 0, out = [], running = false;

    function encode(samples) {
      var bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), text = '';
      for (var i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(text);
    }
    function flush() {
      if (!out.length) return;
      post({ type: 'chunk', data: encode(Int16Array.from(out)) });
      out = [];
    }
    function feed(input) {
      for (var i = 0; i < input.length; i++) {
        sum += input[i]; count++; carry += 1;
        if (carry >= ratio) {
          carry -= ratio;
          var value = Math.max(-1, Math.min(1, sum / count));
          out.push(value < 0 ? value * 32768 : value * 32767);
          sum = 0; count = 0;
        }
      }
      if (out.length >= CHUNK) flush();
    }
    function release() {
      running = false;
      if (watchdog) { clearInterval(watchdog); watchdog = null; }
      if (node) { try { node.disconnect(); } catch (e) {} node = null; }
      if (source) { try { source.disconnect(); } catch (e) {} source = null; }
      if (stream) { stream.getTracks().forEach(function (track) { track.stop(); }); stream = null; }
      if (context) { context.close().catch(function () {}); context = null; }
    }
    function connect() {
      var worklet = 'class Tap extends AudioWorkletProcessor { process(inputs) { var c = inputs[0] && inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor("undertone-tap", Tap);';
      if (context.audioWorklet && window.AudioWorkletNode) {
        var url = URL.createObjectURL(new Blob([worklet], { type: 'application/javascript' }));
        return context.audioWorklet.addModule(url).then(function () {
          node = new AudioWorkletNode(context, 'undertone-tap');
          node.port.onmessage = function (event) { if (running) feed(event.data); };
          source.connect(node);
        });
      }
      node = context.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = function (event) { if (running) feed(event.inputBuffer.getChannelData(0)); };
      source.connect(node);
      node.connect(context.destination);
      return Promise.resolve();
    }

    window.undertoneHeartbeat = function () { lastBeat = Date.now(); };
    window.undertoneStart = function () {
      lastBeat = Date.now();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        post({ type: 'error', name: 'Unsupported', message: 'WebKit offers no microphone in the keyboard on this iOS version' });
        return;
      }
      navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .then(function (media) {
          stream = media;
          context = new (window.AudioContext || window.webkitAudioContext)();
          ratio = context.sampleRate / TARGET;
          source = context.createMediaStreamSource(stream);
          stream.getAudioTracks().forEach(function (track) {
            track.onended = function () { if (running) { flush(); release(); post({ type: 'ended', reason: 'interrupted' }); } };
          });
          return connect().then(function () { return context.resume(); });
        })
        .then(function () {
          running = true;
          post({ type: 'started' });
          watchdog = setInterval(function () {
            if (Date.now() - lastBeat > 3000) { flush(); release(); post({ type: 'ended', reason: 'heartbeat' }); }
          }, 1000);
        })
        .catch(function (error) {
          release();
          post({ type: 'error', name: (error && error.name) || 'Error', message: (error && error.message) || '' });
        });
    };
    window.undertoneStop = function () {
      var wasRunning = running;
      flush();
      release();
      if (wasRunning) post({ type: 'stopped' });
    };
  })();
  </script></body></html>
  """
}

extension WebCaptureEngine: WKUIDelegate, WKNavigationDelegate {
  // The app asked for the microphone already; WebKit should not ask again.
  func webView(
    _ webView: WKWebView,
    requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo,
    type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(type == .microphone ? .grant : .deny)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    pageDidLoad()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    pageFailed(error)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    pageFailed(error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    pageFailed(NSError(domain: "Undertone", code: 1, userInfo: [NSLocalizedDescriptionKey: String(localized: "The recorder stopped unexpectedly")]))
  }
}

/// The user content controller keeps its handlers alive; this keeps the engine out of that cycle.
private final class MessageProxy: NSObject, WKScriptMessageHandler {
  weak var engine: WebCaptureEngine?

  init(engine: WebCaptureEngine) {
    self.engine = engine
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    engine?.receive(message.body)
  }
}
