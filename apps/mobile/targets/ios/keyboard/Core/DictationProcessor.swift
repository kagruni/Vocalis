import Foundation
import Network

/// Everything a dictation needs once its audio is captured.
struct ProcessingJob {
  let dictationId: String
  let audio: CapturedAudio
  /// The app's snapshot as JSON, with the keyboard's language override applied.
  let snapshotJSON: String
  let category: String
  let style: String
  /// `dictation` or `command` (the transcript is an instruction for `selection`).
  var mode: String = "dictation"
  /// Command mode: the selected text, empty to write something new.
  var selection: String? = nil
  let textBeforeCursor: String?
  let textAfterCursor: String?
  let transcriptionKey: String?
  let cleanupKey: String?
}

/// Turns captured audio into finished text: uploads it to the user's speech-to-text service
/// (streamed from a file, never held in memory twice), then cleans the transcript up through the
/// core bundle. Swift does the networking; the core decides what to send and how to read the
/// answer, so the keyboard and the app behave the same. The 60-second overall limit belongs to
/// `DictationMachine`; this only stops work when told to.
final class DictationProcessor {
  private let runtime: () throws -> CoreRuntime
  private let workDirectory: URL
  private let session: URLSession
  private let monitor = NWPathMonitor()
  private var online = true
  private var tasks: [String: URLSessionTask] = [:]
  private var cancelled: Set<String> = []
  /// Attempts per dictation (Retry starts another). Each attempt has its own upload file and
  /// cleanup job, and only the latest one may report, so a straggler from an earlier attempt
  /// can neither delete the next attempt's file nor answer for it. Main queue only.
  private var attempts: [String: Int] = [:]

  init(workDirectory: URL, runtime: @escaping () throws -> CoreRuntime) {
    self.workDirectory = workDirectory
    self.runtime = runtime
    let configuration = URLSessionConfiguration.ephemeral
    configuration.waitsForConnectivity = false
    configuration.timeoutIntervalForRequest = 60
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    session = URLSession(configuration: configuration)
    monitor.pathUpdateHandler = { [weak self] path in
      DispatchQueue.main.async { self?.online = path.status == .satisfied }
    }
    monitor.start(queue: DispatchQueue(label: "com.undertone.keyboard.network"))
  }

  deinit {
    monitor.cancel()
    session.invalidateAndCancel()
  }

  var isOnline: Bool { online }

  /// Calls `completion` on the main queue, unless the job was cancelled.
  func process(_ job: ProcessingJob, completion: @escaping (Result<ProcessedText, ProcessingFailure>) -> Void) {
    cancelled.remove(job.dictationId)
    let attempt = (attempts[job.dictationId] ?? 0) + 1
    attempts[job.dictationId] = attempt
    let finish: (Result<ProcessedText, ProcessingFailure>) -> Void = { [weak self] result in
      DispatchQueue.main.async {
        guard let self, !self.cancelled.contains(job.dictationId), self.attempts[job.dictationId] == attempt else { return }
        self.tasks.removeValue(forKey: job.dictationId)
        completion(result)
      }
    }
    guard online else {
      finish(.failure(.offline))
      return
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      self?.prepareAndUpload(job, attempt: attempt, finish: finish)
    }
  }

  /// The core bundle's id for one attempt's cleanup job.
  static func jobId(_ dictationId: String, attempt: Int) -> String {
    "\(dictationId)#\(attempt)"
  }

  /// Runs off the main queue: the multipart file can be several megabytes.
  private func prepareAndUpload(_ job: ProcessingJob, attempt: Int, finish: @escaping (Result<ProcessedText, ProcessingFailure>) -> Void) {
    let core: CoreRuntime
    do {
      core = try runtime()
    } catch {
      finish(.failure(.provider(error.localizedDescription)))
      return
    }
    guard let request = core.transcriptionRequest(snapshotJSON: job.snapshotJSON, apiKey: job.transcriptionKey) else {
      finish(.failure(.provider(String(localized: "The keyboard could not prepare the transcription"))))
      return
    }
    if let error = request.error {
      finish(.failure(.provider(error)))
      return
    }
    guard let urlString = request.url, let url = URL(string: urlString) else {
      finish(.failure(.provider(String(localized: "The speech-to-text address is not valid"))))
      return
    }

    let upload = workDirectory.appendingPathComponent("\(job.dictationId).\(attempt).upload")
    let contentType: String
    do {
      let fields = (request.fields ?? []).compactMap { pair -> (String, String)? in
        pair.count == 2 ? (pair[0], pair[1]) : nil
      }
      contentType = try MultipartUpload.write(fields: fields, pcm: job.audio.file, to: upload)
    } catch {
      try? FileManager.default.removeItem(at: upload)
      finish(.failure(.provider(Self.isOutOfSpace(error) ? String(localized: "The iPhone is out of storage, so the audio could not be prepared") : String(localized: "The keyboard could not prepare the audio"))))
      return
    }

    var urlRequest = URLRequest(url: url, timeoutInterval: (request.timeoutMs ?? 60_000) / 1000)
    urlRequest.httpMethod = "POST"
    for (name, value) in request.headers ?? [:] { urlRequest.setValue(value, forHTTPHeaderField: name) }
    urlRequest.setValue(contentType, forHTTPHeaderField: "Content-Type")

    let task = session.uploadTask(with: urlRequest, fromFile: upload) { [weak self] data, response, error in
      try? FileManager.default.removeItem(at: upload)
      if let error {
        if (error as? URLError)?.code == .cancelled { return }
        finish(.failure(Self.isOffline(error) ? .offline : .provider(String(localized: "Could not reach the transcription service"))))
        return
      }
      guard let http = response as? HTTPURLResponse else {
        finish(.failure(.provider(String(localized: "The transcription service sent no response"))))
        return
      }
      let body = String(decoding: data ?? Data(), as: UTF8.self)
      core.transcriptionResult(status: http.statusCode, body: body) { result in
        guard let self, !self.cancelled.contains(job.dictationId) else { return }
        guard result.ok else {
          finish(.failure(.provider(result.message ?? String(localized: "The transcription failed"))))
          return
        }
        let rawText = (result.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawText.isEmpty else {
          finish(.success(ProcessedText(text: "", rawText: "", wordCount: 0, language: result.language)))
          return
        }
        self.cleanUp(rawText: rawText, language: result.language, job: job, jobId: Self.jobId(job.dictationId, attempt: attempt), core: core, finish: finish)
      }
    }
    DispatchQueue.main.async {
      guard !self.cancelled.contains(job.dictationId), self.attempts[job.dictationId] == attempt else {
        try? FileManager.default.removeItem(at: upload)
        return
      }
      self.tasks[job.dictationId] = task
      task.resume()
    }
  }

  private func cleanUp(rawText: String, language: String?, job: ProcessingJob, jobId: String, core: CoreRuntime, finish: @escaping (Result<ProcessedText, ProcessingFailure>) -> Void) {
    var snapshot: Any = [String: Any]()
    if let data = job.snapshotJSON.data(using: .utf8), let parsed = try? JSONSerialization.jsonObject(with: data) {
      snapshot = parsed
    }
    let request: [String: Any] = [
      "jobId": jobId,
      "rawText": rawText,
      "snapshot": snapshot,
      "category": job.category,
      "style": job.style,
      "keys": ["transcription": Self.orNull(job.transcriptionKey), "cleanup": Self.orNull(job.cleanupKey)] as [String: Any],
      "textBeforeCursor": Self.orNull(job.textBeforeCursor),
      "textAfterCursor": Self.orNull(job.textAfterCursor),
      "mode": job.mode,
      "selection": Self.orNull(job.selection),
    ]
    core.cleanUp(requestJSON: CoreRuntime.json(request)) { result in
      if result.ok, let rule = result.rule {
        let spoken = SpokenRule(text: rule.text, scope: rule.scope ?? [:])
        finish(.success(ProcessedText(text: "", rawText: rawText, wordCount: 0, language: language, rule: spoken, notice: rule.message)))
      } else if result.ok, let text = result.text {
        finish(.success(ProcessedText(text: text, rawText: rawText, warning: result.warning, wordCount: result.wordCount ?? 0, language: language)))
      } else if result.cancelled == true {
        return
      } else if result.fatal == true || job.mode == "command" {
        // A failed command has nothing to type instead; Retry runs it again.
        finish(.failure(.provider(result.message ?? String(localized: "The command did not work"))))
      } else {
        // Cleanup never costs the user their words: type the raw transcript, with a warning.
        let warning = String(localized: "Cleanup failed, so the raw transcript was used (\(result.message ?? String(localized: "unknown error")))")
        finish(.success(ProcessedText(text: rawText, rawText: rawText, warning: warning, wordCount: rawText.split(whereSeparator: { $0.isWhitespace }).count, language: language)))
      }
    }
  }

  func cancel(dictationId: String) {
    cancelled.insert(dictationId)
    tasks.removeValue(forKey: dictationId)?.cancel()
    if let attempt = attempts[dictationId] {
      try? runtime().cancel(jobId: Self.jobId(dictationId, attempt: attempt))
    }
  }

  static func isOutOfSpace(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain, nsError.code == NSFileWriteOutOfSpaceError { return true }
    return nsError.domain == NSPOSIXErrorDomain && nsError.code == Int(ENOSPC)
  }

  private static func orNull(_ value: String?) -> Any {
    value.map { $0 as Any } ?? NSNull()
  }

  static func isOffline(_ error: Error) -> Bool {
    NetworkErrors.isOffline(error)
  }
}
