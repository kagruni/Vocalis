// Copied from native/UndertoneKit/Sources/UndertoneKit/PartialSpeech.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation
#if canImport(Speech) && canImport(AVFoundation)
import AVFoundation
import Speech
#endif

/// Live partial text from on-device speech recognition, shown while the user speaks and never
/// typed: the text inserted at ✓ is always the cloud transcript after cleanup. Free, and needs no
/// network. Fed with the same 16 kHz mono 16-bit PCM every engine produces.
///
/// Uses `SFSpeechRecognizer` with on-device recognition. (iOS 26's `SpeechAnalyzer` is the newer
/// API and has not been adopted yet.) On platforms without the Speech framework this does nothing.
public final class PartialSpeech {
  /// Called on the main queue with the best guess so far.
  public var onText: ((String) -> Void)?

  /// Everything below is touched only on this queue: the recognizer delivers its results here
  /// (`recognizer.queue`), and `start`, `append` and `stop` hop onto it, so callers on the main
  /// queue (the keyboard) or the session's queue (the app) never race the recognition callbacks.
  private let stateQueue = DispatchQueue(label: "com.undertone.partial-speech")
  #if canImport(Speech) && canImport(AVFoundation)
  private let callbackQueue = OperationQueue()
  private let recognizer: SFSpeechRecognizer?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(PCMFormat.sampleRate), channels: 1, interleaved: false)
  #endif

  /// `language` is `auto` or an ISO 639-1 code; `auto` follows the phone's language.
  public init(language: String) {
    #if canImport(Speech) && canImport(AVFoundation)
    let locale = language == "auto" ? Locale.current : Locale(identifier: language)
    recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer()
    callbackQueue.maxConcurrentOperationCount = 1
    callbackQueue.underlyingQueue = stateQueue
    recognizer?.queue = callbackQueue
    #endif
  }

  /// Speech recognition permission is granted to the app and shared with its extensions.
  public static var isAuthorized: Bool {
    #if canImport(Speech) && canImport(AVFoundation)
    return SFSpeechRecognizer.authorizationStatus() == .authorized
    #else
    return false
    #endif
  }

  /// Starts recognising. Returns false when it cannot run here (no permission, no on-device
  /// model for the language); dictation works the same without it. Never call it from `onText`.
  @discardableResult
  public func start() -> Bool {
    #if canImport(Speech) && canImport(AVFoundation)
    guard Self.isAuthorized, let recognizer, recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { return false }
    stateQueue.sync {
      stopOnQueue()
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.shouldReportPartialResults = true
      request.requiresOnDeviceRecognition = true
      request.taskHint = .dictation
      if #available(iOS 16, macOS 13, *) { request.addsPunctuation = true }
      self.request = request
      // The handler runs on `callbackQueue`, that is on `stateQueue`.
      task = recognizer.recognitionTask(with: request) { [weak self] result, error in
        guard let self else { return }
        if let result {
          let text = result.bestTranscription.formattedString
          DispatchQueue.main.async { self.onText?(text) }
        }
        if error != nil || result?.isFinal == true {
          self.request = nil
          self.task = nil
        }
      }
    }
    return true
    #else
    return false
    #endif
  }

  /// Feeds little-endian 16-bit samples at 16 kHz.
  public func append(pcm16 data: Data) {
    #if canImport(Speech) && canImport(AVFoundation)
    guard data.count >= 2 else { return }
    stateQueue.async { [weak self] in
      guard let self, let request = self.request, let format = self.format else { return }
      let frames = data.count / 2
      guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
            let channel = buffer.floatChannelData?[0]
      else { return }
      buffer.frameLength = AVAudioFrameCount(frames)
      data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        for index in 0..<frames {
          let value = Int16(bitPattern: UInt16(raw[index * 2]) | (UInt16(raw[index * 2 + 1]) << 8))
          channel[index] = Float(value) / 32768
        }
      }
      request.append(buffer)
    }
    #endif
  }

  /// Ends recognition; no more text is reported.
  public func stop() {
    #if canImport(Speech) && canImport(AVFoundation)
    stateQueue.async { [weak self] in self?.stopOnQueue() }
    #endif
  }

  #if canImport(Speech) && canImport(AVFoundation)
  private func stopOnQueue() {
    request?.endAudio()
    task?.cancel()
    request = nil
    task = nil
  }
  #endif

  deinit {
    #if canImport(Speech) && canImport(AVFoundation)
    // Nothing else holds this object any more, so nothing can race these.
    request?.endAudio()
    task?.cancel()
    #endif
  }
}
