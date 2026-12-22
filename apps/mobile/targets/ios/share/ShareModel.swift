import Foundation
import UIKit

/// The share extension's state and work: the snapshot and keys the app shared, the core bundle,
/// and the History entry each result leaves in the pending queue.
@MainActor
final class ShareModel: ObservableObject {
  enum Item {
    case text(String)
    case picture(SharedPicture)
    case unreadable
  }

  enum Phase: Equatable {
    case loading
    case ready
    case working(String)
    case done(String)
    case failed(String)
  }

  enum Mode: String, CaseIterable, Identifiable {
    case polish = "Polish"
    case ask = "Ask"
    var id: String { rawValue }
  }

  @Published private(set) var item: Item?
  @Published private(set) var phase: Phase = .loading
  @Published var mode: Mode = .polish
  @Published var question = ""
  @Published private(set) var copied = false

  var close: () -> Void = {}

  private let layout = SharedEnvironment.layout()
  private var snapshotJSON = "{}"
  private(set) var prompts: [KeyboardSnapshot.PolishPromptInfo] = []
  private var historyEnabled = true
  private var runtime: CoreRuntime?
  private var jobId: String?

  init() {
    if let layout, let loaded = KeyboardSnapshot.load(from: layout.snapshot) {
      snapshotJSON = loaded.json
      prompts = loaded.snapshot.polishPrompts
      historyEnabled = loaded.snapshot.historyEnabled
    }
  }

  /// Why nothing can run, or `nil`.
  var setupProblem: String? {
    if layout == nil || snapshotJSON == "{}" { return String(localized: "Open Undertone once to set it up, then share again.") }
    return nil
  }

  var sharedText: String? {
    if case let .text(text) = item { return text }
    return nil
  }

  var isPicture: Bool {
    if case .picture = item { return true }
    return false
  }

  func received(_ item: Item) {
    self.item = item
    if case .unreadable = item {
      phase = .failed(String(localized: "Undertone can't read what was shared. Share text or a picture."))
      return
    }
    if case .picture = item { mode = .ask }
    phase = .ready
  }

  func polish(promptId: String) {
    guard let text = sharedText, let core = core() else { return }
    let name = prompts.first { $0.id == promptId }?.name ?? String(localized: "Polish")
    let id = start(name)
    let startedAt = epochMilliseconds()
    core.polish(requestJSON: request(["jobId": id, "text": text, "promptId": promptId])) { [weak self] result in
      guard let self, self.jobId == id else { return }
      self.jobId = nil
      guard result.ok, let rewritten = result.text else {
        self.phase = .failed(result.message ?? String(localized: "Polish did not work"))
        return
      }
      UIPasteboard.general.string = rewritten
      self.copied = true
      self.phase = .done(rewritten)
      self.record(mode: "polish", input: text, output: rewritten, status: .copied, startedAt: startedAt)
    }
  }

  func ask() {
    let trimmed = question.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let core = core() else { return }
    let id = start("Asking")
    var fields: [String: Any] = ["jobId": id, "question": trimmed]
    switch item {
    case let .picture(picture): fields["image"] = ["mediaType": "image/jpeg", "base64": picture.base64]
    case let .text(text): fields["text"] = text
    default: return
    }
    let startedAt = epochMilliseconds()
    core.ask(requestJSON: request(fields)) { [weak self] result in
      guard let self, self.jobId == id else { return }
      self.jobId = nil
      guard result.ok, let answer = result.text else {
        self.phase = .failed(result.message ?? String(localized: "The question could not be answered"))
        return
      }
      self.copied = false
      self.phase = .done(answer)
      self.record(mode: "lens", input: trimmed, output: answer, status: .shown, startedAt: startedAt)
    }
  }

  func copy(_ text: String) {
    UIPasteboard.general.string = text
    copied = true
  }

  func cancel() {
    if let jobId { runtime?.cancel(jobId: jobId) }
    jobId = nil
    phase = item == nil ? .loading : .ready
  }

  func tryAgain() {
    phase = .ready
  }

  // MARK: - Private

  private func core() -> CoreRuntime? {
    if let runtime { return runtime }
    do {
      let created = try CoreRuntime()
      runtime = created
      return created
    } catch {
      phase = .failed(error.localizedDescription)
      return nil
    }
  }

  private func start(_ label: String) -> String {
    let id = "share-\(UUID().uuidString)"
    jobId = id
    copied = false
    phase = .working(label)
    return id
  }

  private func request(_ fields: [String: Any]) -> String {
    var object = fields
    var snapshot: Any = [String: Any]()
    if let data = snapshotJSON.data(using: .utf8), let parsed = try? JSONSerialization.jsonObject(with: data) { snapshot = parsed }
    object["snapshot"] = snapshot
    object["keys"] = ["cleanup": SharedKeychain.read(account: SharedContract.Keychain.cleanupAccount).map { $0 as Any } ?? NSNull()] as [String: Any]
    return CoreRuntime.json(object)
  }

  /// Leaves the result for History (the app ingests the pending queue when it next opens).
  private func record(mode: String, input: String, output: String, status: PendingEntry.Status, startedAt: Int64) {
    guard let layout else { return }
    var entry = PendingEntry(
      id: UUID().uuidString, createdAt: startedAt, mode: mode, rawText: input, text: output,
      durationMs: Int(epochMilliseconds() - startedAt), wordCount: output.split(whereSeparator: { $0.isWhitespace }).count,
      language: nil, status: status, warning: nil, engine: "share", category: "other"
    )
    if !historyEnabled { entry = entry.withoutContent() }
    if (try? PendingQueue(layout: layout).write(entry)) != nil {
      DarwinNotifications.post(SharedContract.Notification.pendingAdded)
    }
  }
}
