// Copied from targets/ios/keyboard/Core/CoreRuntime.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation
import JavaScriptCore

/// Runs `undertone-core.js` (apps/mobile/core-bundle, built at prebuild into Resources/) in a
/// JavaScriptCore context. The keyboard and the share extension both use it; the share
/// extension's copy is made by scripts/sync-native-kit.mjs, so edit this one.
///
/// The bundle holds Undertone's prompts, text rules and provider handling, the same code
/// the app runs. The bundle's contract is core-bundle/host.ts (what Swift provides as
/// `UndertoneHost`) and core-bundle/entry.ts (the `UndertoneCore` functions called here).
///
/// Every touch of the context happens on one serial queue. Asynchronous calls report back on the
/// main queue.
final class CoreRuntime {
  enum LoadError: LocalizedError {
    case missingBundle, evaluation(String), wrongVersion(Int)

    var errorDescription: String? {
      switch self {
      case .missingBundle: return "The keyboard is missing its core bundle"
      case let .evaluation(message): return "The keyboard's core bundle failed to load: \(message)"
      case let .wrongVersion(version): return "The keyboard's core bundle has API version \(version), expected \(CoreRuntime.apiVersion)"
      }
    }
  }

  static let apiVersion = 2

  struct FieldInfo: Decodable, Equatable {
    var kind: String
    var category: String
    var style: String
    var handOff: Bool
  }

  struct TranscriptionRequest: Decodable {
    var url: String?
    var headers: [String: String]?
    var fields: [[String]]?
    var timeoutMs: Double?
    var error: String?
  }

  struct TranscriptionResult: Decodable {
    var ok: Bool
    var text: String?
    var language: String?
    var message: String?
  }

  struct CleanUpResult: Decodable {
    var ok: Bool
    var text: String?
    var warning: String?
    var wordCount: Int?
    var message: String?
    var cancelled: Bool?
    /// Command mode heard a standing rule instead of a request for text.
    var rule: RuleResult?
    /// Command mode failed: there is no raw transcript worth typing in its place.
    var fatal: Bool?
  }

  struct RuleResult: Decodable {
    var text: String
    var scope: [String: String]?
    var message: String?

    enum CodingKeys: String, CodingKey { case text, scope, message }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      text = try container.decode(String.self, forKey: .text)
      message = try? container.decode(String.self, forKey: .message)
      // Scope values are strings; anything else in it is dropped rather than failing the answer.
      let raw = (try? container.decode([String: FlexibleString].self, forKey: .scope)) ?? [:]
      scope = raw.compactMapValues(\.value)
    }
  }

  /// A JSON value read as a string when it is one.
  struct FlexibleString: Decodable {
    let value: String?
    init(from decoder: Decoder) throws {
      value = try? decoder.singleValueContainer().decode(String.self)
    }
  }

  /// Polish's answer (core-bundle/entry.ts `polish`).
  struct PolishResult: Decodable {
    var ok: Bool
    var text: String?
    var unchanged: Bool?
    var wordCount: Int?
    var promptName: String?
    var message: String?
    var cancelled: Bool?
  }

  /// An answer to a question about shared content (core-bundle/entry.ts `ask`).
  struct AskResult: Decodable {
    var ok: Bool
    var text: String?
    var wordCount: Int?
    var message: String?
    var cancelled: Bool?
  }

  private let queue = DispatchQueue(label: "com.undertone.keyboard.core")
  private let queueKey = DispatchSpecificKey<Bool>()
  private var context: JSContext!
  private var core: JSValue!
  private var timers: [Int: DispatchWorkItem] = [:]
  private var requests: [Int: URLSessionTask] = [:]
  private var nextId = 1
  /// The last uncaught JavaScript exception, reset before each call.
  private var lastException: String?
  private let session: URLSession

  init() throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.waitsForConnectivity = false
    configuration.timeoutIntervalForRequest = 45
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    session = URLSession(configuration: configuration)
    queue.setSpecific(key: queueKey, value: true)
    guard let url = Bundle.main.url(forResource: "undertone-core", withExtension: "js"),
          let script = try? String(contentsOf: url, encoding: .utf8)
    else { throw LoadError.missingBundle }
    var failure: Error?
    queue.sync {
      do { try self.load(script: script, url: url) } catch { failure = error }
    }
    if let failure { throw failure }
  }

  deinit {
    session.invalidateAndCancel()
  }

  // MARK: - API

  /// The kind, category and style for a field. `hints` uses the UIKit names (see FieldHints.swift).
  func fieldInfo(hints: [String: String], snapshotJSON: String, rememberedJSON: String) -> FieldInfo? {
    let json = callSync("fieldInfo", [Self.json(hints), snapshotJSON, rememberedJSON])
    return json.flatMap { Self.decode(FieldInfo.self, $0) }
  }

  func rememberStyle(rememberedJSON: String, kind: String, style: String) -> String {
    callSync("rememberStyle", [rememberedJSON, kind, style]) ?? rememberedJSON
  }

  func transcriptionRequest(snapshotJSON: String, apiKey: String?) -> TranscriptionRequest? {
    let key: Any = apiKey ?? NSNull()
    let json = callSync("transcriptionRequest", [snapshotJSON, key])
    return json.flatMap { Self.decode(TranscriptionRequest.self, $0) }
  }

  func transcriptionResult(status: Int, body: String, completion: @escaping (TranscriptionResult) -> Void) {
    callAsync("transcriptionResult", [status, body]) { json in
      completion(json.flatMap { Self.decode(TranscriptionResult.self, $0) } ?? TranscriptionResult(ok: false, message: "The keyboard could not read the transcription"))
    }
  }

  func cleanUp(requestJSON: String, completion: @escaping (CleanUpResult) -> Void) {
    callAsync("cleanUp", [requestJSON]) { json in
      completion(json.flatMap { Self.decode(CleanUpResult.self, $0) } ?? CleanUpResult(ok: false, message: "The keyboard could not clean up the text"))
    }
  }

  func polish(requestJSON: String, completion: @escaping (PolishResult) -> Void) {
    callAsync("polish", [requestJSON]) { json in
      completion(json.flatMap { Self.decode(PolishResult.self, $0) } ?? PolishResult(ok: false, message: "The text could not be polished"))
    }
  }

  func ask(requestJSON: String, completion: @escaping (AskResult) -> Void) {
    callAsync("ask", [requestJSON]) { json in
      completion(json.flatMap { Self.decode(AskResult.self, $0) } ?? AskResult(ok: false, message: "The question could not be answered"))
    }
  }

  func cancel(jobId: String) {
    queue.async { _ = self.core.invokeMethod("cancel", withArguments: [jobId]) }
  }

  // MARK: - Context

  private func load(script: String, url: URL) throws {
    guard let context = JSContext() else { throw LoadError.evaluation("no JavaScript context") }
    context.name = "Undertone keyboard core"
    context.exceptionHandler = { [weak self] _, value in
      let message = value?.toString() ?? "unknown error"
      self?.lastException = message
      NSLog("[Undertone] core bundle: %@", message)
    }
    self.context = context
    context.setObject(makeHost(in: context), forKeyedSubscript: "UndertoneHost" as NSString)
    lastException = nil
    context.evaluateScript(script, withSourceURL: url)
    if let exception = lastException { throw LoadError.evaluation(exception) }
    guard let core = context.objectForKeyedSubscript("UndertoneCore"), core.isObject else {
      throw LoadError.evaluation("UndertoneCore is not defined")
    }
    let version = Int(core.objectForKeyedSubscript("apiVersion")?.toInt32() ?? 0)
    guard version == Self.apiVersion else { throw LoadError.wrongVersion(version) }
    self.core = core
  }

  /// `UndertoneHost`: networking, timers and logging for the bundle (core-bundle/host.ts).
  private func makeHost(in context: JSContext) -> JSValue {
    let host = JSValue(newObjectIn: context)!

    let fetch: @convention(block) (String, JSValue) -> Int = { [weak self] requestJSON, callback in
      guard let self else { return 0 }
      return self.startFetch(requestJSON, callback: callback)
    }
    let cancelFetch: @convention(block) (Int) -> Void = { [weak self] id in
      self?.requests.removeValue(forKey: id)?.cancel()
    }
    let setTimeout: @convention(block) (JSValue, Double) -> Int = { [weak self] callback, ms in
      guard let self else { return 0 }
      let id = self.nextId
      self.nextId += 1
      let item = DispatchWorkItem { [weak self] in
        guard let self, self.timers.removeValue(forKey: id) != nil else { return }
        callback.call(withArguments: [])
      }
      self.timers[id] = item
      self.queue.asyncAfter(deadline: .now() + .milliseconds(Int(max(0, ms))), execute: item)
      return id
    }
    let clearTimeout: @convention(block) (Int) -> Void = { [weak self] id in
      self?.timers.removeValue(forKey: id)?.cancel()
    }
    let log: @convention(block) (String) -> Void = { message in
      NSLog("[Undertone] core: %@", message)
    }

    // Blocks must reach JavaScriptCore as Objective-C blocks, not boxed Swift closures.
    host.setObject(unsafeBitCast(fetch, to: AnyObject.self), forKeyedSubscript: "fetch" as NSString)
    host.setObject(unsafeBitCast(cancelFetch, to: AnyObject.self), forKeyedSubscript: "cancelFetch" as NSString)
    host.setObject(unsafeBitCast(setTimeout, to: AnyObject.self), forKeyedSubscript: "setTimeout" as NSString)
    host.setObject(unsafeBitCast(clearTimeout, to: AnyObject.self), forKeyedSubscript: "clearTimeout" as NSString)
    host.setObject(unsafeBitCast(log, to: AnyObject.self), forKeyedSubscript: "log" as NSString)
    return host
  }

  /// Runs on the core queue (called from JavaScript).
  private func startFetch(_ requestJSON: String, callback: JSValue) -> Int {
    let id = nextId
    nextId += 1
    struct Request: Decodable {
      var url: String
      var method: String
      var headers: [String: String]
      var body: String?
      var timeoutMs: Double
    }
    guard let request = Self.decode(Request.self, requestJSON), let url = URL(string: request.url) else {
      callback.call(withArguments: [Self.json(["error": "The request could not be made"])])
      return id
    }
    var urlRequest = URLRequest(url: url, timeoutInterval: request.timeoutMs / 1000)
    urlRequest.httpMethod = request.method
    for (name, value) in request.headers { urlRequest.setValue(value, forHTTPHeaderField: name) }
    urlRequest.httpBody = request.body.map { Data($0.utf8) }

    let task = session.dataTask(with: urlRequest) { [weak self] data, response, error in
      guard let self else { return }
      self.queue.async {
        guard self.requests.removeValue(forKey: id) != nil else { return } // cancelled
        let reply: [String: Any]
        if let error {
          reply = ["error": error.localizedDescription, "offline": NetworkErrors.isOffline(error)]
        } else if let http = response as? HTTPURLResponse {
          var headers: [String: String] = [:]
          for (name, value) in http.allHeaderFields {
            if let name = name as? String { headers[name] = "\(value)" }
          }
          reply = ["status": http.statusCode, "headers": headers, "body": String(decoding: data ?? Data(), as: UTF8.self)]
        } else {
          reply = ["error": "The server sent no response"]
        }
        callback.call(withArguments: [Self.json(reply)])
      }
    }
    requests[id] = task
    task.resume()
    return id
  }

  private func callSync(_ name: String, _ arguments: [Any]) -> String? {
    let run = { () -> String? in
      self.lastException = nil
      guard let value = self.core.invokeMethod(name, withArguments: arguments), self.lastException == nil, value.isString else { return nil }
      return value.toString()
    }
    return DispatchQueue.getSpecific(key: queueKey) == true ? run() : queue.sync(execute: run)
  }

  private func callAsync(_ name: String, _ arguments: [Any], completion: @escaping (String?) -> Void) {
    queue.async {
      var delivered = false
      let callback: @convention(block) (String) -> Void = { json in
        guard !delivered else { return }
        delivered = true
        DispatchQueue.main.async { completion(json) }
      }
      self.lastException = nil
      let result = self.core.invokeMethod(name, withArguments: arguments + [unsafeBitCast(callback, to: AnyObject.self)])
      if result == nil || self.lastException != nil, !delivered {
        delivered = true
        DispatchQueue.main.async { completion(nil) }
      }
    }
  }

  // MARK: - JSON

  static func json(_ value: Any) -> String {
    guard JSONSerialization.isValidJSONObject(value),
          let data = try? JSONSerialization.data(withJSONObject: value)
    else { return "{}" }
    return String(decoding: data, as: UTF8.self)
  }

  static func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T? {
    try? JSONDecoder().decode(type, from: Data(json.utf8))
  }
}

extension CoreRuntime.TranscriptionResult {
  init(ok: Bool, message: String) {
    self.init(ok: ok, text: nil, language: nil, message: message)
  }
}

extension CoreRuntime.CleanUpResult {
  init(ok: Bool, message: String) {
    self.init(ok: ok, text: nil, warning: nil, wordCount: nil, message: message, cancelled: nil, rule: nil, fatal: nil)
  }
}

extension CoreRuntime.PolishResult {
  init(ok: Bool, message: String) {
    self.init(ok: ok, text: nil, unchanged: nil, wordCount: nil, promptName: nil, message: message, cancelled: nil)
  }
}

extension CoreRuntime.AskResult {
  init(ok: Bool, message: String) {
    self.init(ok: ok, text: nil, wordCount: nil, message: message, cancelled: nil)
  }
}
