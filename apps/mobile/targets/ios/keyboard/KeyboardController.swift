import AVFoundation
import UIKit

/// What the controller needs from the input view controller.
@MainActor
protocol KeyboardHost: AnyObject {
  var proxy: UITextDocumentProxy { get }
  var hasFullAccess: Bool { get }
  var needsInputModeSwitchKey: Bool { get }
  /// Where to start walking the responder chain to open the app.
  var responderForOpening: UIResponder { get }
  /// Engine A's hidden web view lives here.
  var engineContainer: UIView { get }
  func advanceToNextInputMode()
  func playInputClick()
}

/// The keyboard's brain. Typing goes straight to the text document proxy; dictation runs
/// through `DictationMachine` (Kit), whose effects this class performs: starting engines,
/// processing, inserting, writing the pending queue for History, and feedback.
@MainActor
final class KeyboardController: ObservableObject {
  enum Layer { case letters, numbers, symbols }
  enum Shift { case off, on, locked }

  /// The field context captured when a dictation starts; each dictation keeps it to the end.
  struct DictationContext {
    let id: String
    let kind: String
    let category: String
    let style: String
    let language: String
    let textBeforeCursor: String?
    let textAfterCursor: String?
    /// `dictation`, or `command`: what is said is an instruction for `selection`.
    var mode = "dictation"
    /// Command mode: the text selected when it started (empty: write something new).
    var selection: String?
  }

  /// Polish, which runs without recording, alongside the dictation machine.
  enum WritingState: Equatable {
    case polishing(String)
    case failed(String)
  }

  static let styles = ["formal", "casual", "veryCasual"]
  static let styleLabels = ["formal": String(localized: "Formal"), "casual": String(localized: "Casual"), "veryCasual": String(localized: "Very casual")]

  // MARK: Published state

  @Published private(set) var machine = DictationMachine()
  @Published var layer: Layer = .letters
  @Published var shift: Shift = .on
  @Published private(set) var field = CoreRuntime.FieldInfo(kind: "text", category: "personal", style: "casual", handOff: false)
  @Published private(set) var setupIssue: SetupIssue?
  /// Recent input levels, oldest first, for the waveform.
  @Published private(set) var levels: [Double] = Array(repeating: 0, count: 32)
  @Published private(set) var toast: String?
  @Published private(set) var canUndo = false
  @Published private(set) var lastTranscript: String?
  /// `nil` follows the app's language setting; otherwise `auto` or a code.
  @Published private(set) var languageOverride: String?
  @Published private(set) var appLanguage = "auto"
  @Published private(set) var returnLabel = "return"
  @Published private(set) var hasFullAccess = false
  @Published private(set) var needsGlobe = true
  /// The strip with Command and the polish prompts is open in place of the dictation controls.
  @Published var showingWritingTools = false
  @Published private(set) var writing: WritingState?

  weak var host: KeyboardHost?

  // MARK: Private state

  private var snapshot: KeyboardSnapshot?
  private var snapshotJSON = "{}"
  private var layout: ContainerLayout?
  private var engines: [CaptureEngineKind: CaptureEngine] = [:]
  private var failedRecently: Set<CaptureEngineKind> = []
  private var lastWorking: CaptureEngineKind?
  private var lastProblem: String?
  private var contexts: [String: DictationContext] = [:]
  private var processor: DictationProcessor?
  private let runtime = RuntimeBox()
  private var ticker: Timer?
  private var observations: [DarwinObservation] = []
  private var undo = InsertionUndo()
  private var rememberedJSON = "{}"
  private var handedOffDocument: UUID?
  private var lastSpaceAt: TimeInterval = 0
  private var toastTimer: Timer?
  private var keyRepeat: Timer?
  /// The polish job whose answer is awaited; an answer for any other is ignored.
  private var polishJob: String?
  private lazy var groupDefaults: UserDefaults? = SharedEnvironment.appGroup.flatMap { UserDefaults(suiteName: $0) }

  var phase: DictationPhase { machine.phase }

  /// Every controller in this process. iOS may make a new input view controller while an older
  /// one still records or holds audio for Retry; the leftover sweep must spare those files too.
  private static var instances: [WeakController] = []

  private struct WeakController {
    weak var value: KeyboardController?
  }

  private var registered = false

  private func register() {
    guard !registered else { return }
    registered = true
    Self.instances = Self.instances.filter { $0.value != nil } + [WeakController(value: self)]
  }

  /// Dictations in this process whose audio files are in use.
  private static func liveDictationIds() -> Set<String> {
    Set(instances.compactMap { $0.value?.machine.liveDictationId })
  }

  var dictationLanguage: String { languageOverride ?? appLanguage }

  /// The current dictation is a command (for the info strip's prompt).
  var commandActive: Bool {
    guard let id = machine.dictationId, let context = contexts[id] else { return false }
    return context.mode == "command"
  }

  /// The saved polish prompts, as the app's snapshot lists them.
  var polishPrompts: [KeyboardSnapshot.PolishPromptInfo] { snapshot?.polishPrompts ?? [] }

  // MARK: - Lifecycle

  func appeared() {
    guard let host else { return }
    register()
    hasFullAccess = host.hasFullAccess
    needsGlobe = host.needsInputModeSwitchKey
    layout = hasFullAccess ? SharedEnvironment.layout() : nil
    failedRecently = []
    reloadSnapshot()
    loadKeyboardState()
    writeStatus()
    sweepLeftovers()
    observeNotifications()
    refreshField()
    updateShift()
    checkHandoff()
    for engine in engines.values { engine.keyboardDidAppear() }
    updateSetup()
  }

  func disappeared() {
    // Recording continues while the keyboard is hidden (engines A and B); nothing to stop. A key
    // still held when the keyboard went away never sees its touch end.
    endKeyRepeat()
    toastTimer?.invalidate()
    toast = nil
  }

  func textChanged() {
    refreshField()
    updateShift()
  }

  func layoutChanged() {
    guard let host else { return }
    needsGlobe = host.needsInputModeSwitchKey
  }

  // MARK: - Typing

  func type(_ text: String) {
    guard let proxy = host?.proxy else { return }
    click()
    undo.didTypeSomethingElse()
    var output = text
    if layer == .letters, shift != .off { output = text.uppercased() }
    proxy.insertText(output)
    if shift == .on { shift = .off }
    // Typing a space or punctuation on the numbers layer goes back to letters, like the system keyboard.
    if layer != .letters, text == "'" { layer = .letters }
    updateShift()
  }

  func space() {
    guard let proxy = host?.proxy else { return }
    click()
    undo.didTypeSomethingElse()
    let now = machineNow()
    let before = proxy.documentContextBeforeInput
    if snapshot?.keyboard.doubleSpacePeriod ?? true, now - lastSpaceAt < 0.45, TypingRules.shouldInsertPeriodForDoubleSpace(contextBefore: before) {
      proxy.deleteBackward()
      proxy.insertText(". ")
      lastSpaceAt = 0
    } else {
      proxy.insertText(" ")
      lastSpaceAt = now
    }
    if layer != .letters { layer = .letters }
    updateShift()
  }

  func returnKey() {
    click()
    undo.didTypeSomethingElse()
    host?.proxy.insertText("\n")
    updateShift()
  }

  func deleteBackward() {
    guard let proxy = host?.proxy else { return }
    click()
    undo.didTypeSomethingElse()
    proxy.deleteBackward()
    updateShift()
  }

  /// The longest a held key keeps repeating, in case its touch end is never delivered.
  static let maxKeyRepeat: TimeInterval = 15

  /// Delete held down: once now, then repeating after a short hold, faster after two seconds.
  /// The timer lives here rather than in the view so `disappeared()` can always stop it.
  func beginKeyRepeat(_ action: @escaping () -> Void) {
    endKeyRepeat()
    action()
    let started = machineNow()
    let limit = Self.maxKeyRepeat
    let ticks = TickCounter()
    // On the main run loop, like the key's own touch handling.
    let timer = Timer(timeInterval: 0.05, repeats: true) { timer in
      ticks.count += 1
      let elapsed = machineNow() - started
      guard elapsed >= 0.45 else { return }
      if elapsed >= limit {
        timer.invalidate()
        return
      }
      // Every 0.1 s for the first two seconds, then every 0.05 s.
      if elapsed < 2, ticks.count % 2 == 1 { return }
      action()
    }
    RunLoop.main.add(timer, forMode: .common)
    keyRepeat = timer
  }

  func endKeyRepeat() {
    keyRepeat?.invalidate()
    keyRepeat = nil
  }

  func moveCursor(by offset: Int) {
    host?.proxy.adjustTextPosition(byCharacterOffset: offset)
  }

  func tapShift() {
    switch shift {
    case .off: shift = .on
    case .on: shift = .off
    case .locked: shift = .off
    }
  }

  func lockShift() {
    shift = .locked
  }

  private func updateShift() {
    guard layer == .letters, shift != .locked, let proxy = host?.proxy else { return }
    let wantsCapitals = (snapshot?.keyboard.autoCapitalize ?? true) && proxy.autocapitalizationType != UITextAutocapitalizationType.none
    shift = wantsCapitals && TypingRules.shouldCapitalize(contextBefore: proxy.documentContextBeforeInput) ? .on : .off
  }

  private func click() {
    if snapshot?.keyboard.sounds ?? true { host?.playInputClick() }
  }

  // MARK: - Dictation controls

  func micDown() {
    micDown(command: false)
  }

  /// Command mode: records an instruction for the selected text, hands-free (✓ or the mic to finish).
  func startCommand() {
    showingWritingTools = false
    guard !machine.phase.isBusy else { return }
    guard snapshot?.cleanupEnabled ?? true else {
      show(String(localized: "Commands use the cleanup model. Switch it on in Undertone."))
      return
    }
    micDown(command: true)
    // Released at once: the machine treats it as a tap, so recording stays on until ✓.
    micUp()
  }

  private func micDown(command: Bool) {
    updateSetup()
    if setupIssue != nil { return }
    if case .polishing = writing { return }
    if !machine.phase.isBusy, meetingIsRecording() {
      show(String(localized: "Undertone is recording a meeting. Dictation is available again when it ends."))
      return
    }
    writing = nil
    let env = environment()
    let candidates = EngineSelector.candidates(env)
    guard !candidates.isEmpty else { return }
    var id = machine.dictationId ?? UUID().uuidString
    if !machine.phase.isBusy {
      // A dictation still waiting for Retry keeps its context; older ones are done with.
      let keep = Set([machine.dictationId].compactMap { $0 })
      contexts = contexts.filter { keep.contains($0.key) }
      var context = makeContext()
      if command {
        context.mode = "command"
        context.selection = host?.proxy.selectedText ?? ""
      }
      contexts[context.id] = context
      id = context.id
    }
    send(.micDown(at: machineNow(), candidates: candidates, dictationId: id))
  }

  /// The app's Notetaker holds the microphone (`MeetingFlag` in modules/undertone-meeting). A flag
  /// older than the longest meeting (four hours) was left by an app that died, and is ignored.
  private func meetingIsRecording() -> Bool {
    guard let layout, let data = try? Data(contentsOf: layout.url("meeting/recording")),
          let started = Int64(String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) else { return false }
    return epochMilliseconds() - started < (4 * 60 + 10) * 60_000
  }

  func micUp() {
    send(.micUp(at: machineNow()))
  }

  func finish() { send(.finish) }
  func cancel() { send(.cancel) }
  func retry() { send(.retry(at: machineNow())) }
  func dismiss() { send(.dismiss) }
  func insertHandoff() { send(.insertHandoff) }

  /// Opens the app's keyboard setup (needs Full Access).
  func openSetup() {
    guard let host else { return }
    if !AppOpener.open(SharedContract.Link.setup, from: host.responderForOpening) {
      show(String(localized: "Open Undertone to finish setting up the keyboard"))
    }
  }

  func cycleStyle() {
    let index = Self.styles.firstIndex(of: field.style) ?? 0
    let next = Self.styles[(index + 1) % Self.styles.count]
    if let core = try? runtime.get() {
      rememberedJSON = core.rememberStyle(rememberedJSON: rememberedJSON, kind: field.kind, style: next)
      if let layout { try? AtomicFile.write(Data(rememberedJSON.utf8), to: layout.rememberedStyles) }
    }
    refreshField()
    if field.style != next { field.style = next }
  }

  /// Switches between the app's language setting and automatic detection.
  func toggleLanguage() {
    if languageOverride == nil {
      languageOverride = appLanguage == "auto" ? (Locale.current.language.languageCode?.identifier ?? "en") : "auto"
    } else {
      languageOverride = nil
    }
    groupDefaults?.set(languageOverride, forKey: "keyboard.languageOverride")
  }

  func undoLast() {
    guard let proxy = host?.proxy else { return }
    switch undo.plan(contextBeforeCursor: proxy.documentContextBeforeInput) {
    case let .deleteBackward(count):
      for _ in 0..<count { proxy.deleteBackward() }
      undo.didUndo()
    case let .restore(count, original):
      for _ in 0..<count { proxy.deleteBackward() }
      proxy.insertText(original)
      undo.didUndo()
    case let .offerOnClipboard(text):
      if hasFullAccess {
        UIPasteboard.general.string = text
        show(String(localized: "The cursor moved, so the dictation was copied instead"))
      } else {
        show(String(localized: "The cursor moved, so this can't be undone"))
      }
      undo.didUndo()
    case .nothingToUndo:
      show(String(localized: "Nothing to undo"))
    }
    canUndo = undo.lastInserted != nil
  }

  func pasteLast() {
    guard let text = lastTranscript, !text.isEmpty else {
      show(String(localized: "No dictation yet"))
      return
    }
    insertDictation(text)
  }

  // MARK: - Machine

  private func send(_ event: DictationEvent) {
    var next = machine
    let effects = next.handle(event)
    machine = next
    if case let .level(level) = event {
      levels.removeFirst()
      levels.append(level)
    }
    if case .micDown = event, machine.phase.isBusy, effects.contains(where: { if case .startEngine = $0 { return true } else { return false } }) {
      levels = Array(repeating: 0, count: levels.count)
    }
    for effect in effects { perform(effect) }
    updateTicker()
  }

  private func perform(_ effect: DictationEffect) {
    switch effect {
    case let .startEngine(kind, id):
      guard let layout, let context = contexts[id] else {
        emit(.engineFailed(kind, .unavailable(String(localized: "Allow Full Access for the Undertone keyboard"))))
        return
      }
      let handoff = HandoffRequest(
        id: id, createdAt: epochMilliseconds(), category: context.category, style: context.style,
        textBeforeCursor: context.textBeforeCursor, textAfterCursor: context.textAfterCursor
      )
      engine(kind).start(CaptureRequest(dictationId: id, layout: layout, language: context.language, handoff: handoff))

    case let .stopEngine(kind):
      engines[kind]?.stop()

    case let .cancelEngine(kind):
      engines[kind]?.cancel()

    case let .process(id, audio):
      guard let layout, let context = contexts[id] else {
        emit(.processingFailed(.provider(String(localized: "The keyboard lost track of this dictation"))))
        return
      }
      let job = ProcessingJob(
        dictationId: id, audio: audio, snapshotJSON: snapshotJSON(language: context.language),
        category: context.category, style: context.style,
        mode: context.mode, selection: context.selection,
        textBeforeCursor: context.textBeforeCursor, textAfterCursor: context.textAfterCursor,
        transcriptionKey: SharedKeychain.read(account: SharedContract.Keychain.transcriptionAccount),
        cleanupKey: SharedKeychain.read(account: SharedContract.Keychain.cleanupAccount)
      )
      dictationProcessor(layout: layout).process(job) { [weak self] result in
        switch result {
        case let .success(text): self?.send(.processed(text))
        case let .failure(failure): self?.send(.processingFailed(failure))
        }
      }

    case let .cancelProcessing(id):
      processor?.cancel(dictationId: id)

    case let .insert(text):
      if let id = machine.dictationId, let context = contexts[id], context.mode == "command", let selection = context.selection, !selection.isEmpty {
        // The answer replaces the selection it was asked about, only while that is still what is
        // selected: the user may have moved on (another field, another selection) meanwhile.
        if host?.proxy.selectedText == selection {
          replaceSelection(selection, with: text)
        } else {
          copyInstead(text)
        }
      } else {
        insertDictation(text)
      }

    case let .record(outcome):
      record(outcome)

    case let .keepForRetry(outcome):
      keepForRetry(outcome)

    case let .discardAudio(url):
      try? FileManager.default.removeItem(at: url)

    case let .feedback(kind):
      feedback(kind)

    case let .rememberWorkingEngine(kind):
      lastWorking = kind
      lastProblem = nil
      writeStatus()

    case let .noteEngineFailure(kind, reason):
      failedRecently.insert(kind)
      lastProblem = "\(Self.engineName(kind)): \(reason)"
      writeStatus()
    }
  }

  /// Engines and the processor report here; always asynchronously, so a report never arrives in
  /// the middle of handling another event.
  private func emit(_ event: DictationEvent) {
    Task { @MainActor [weak self] in self?.send(event) }
  }

  private func engine(_ kind: CaptureEngineKind) -> CaptureEngine {
    if let engine = engines[kind] { return engine }
    let emitter: EngineEmitter = { [weak self] event in
      Task { @MainActor in self?.send(event) }
    }
    let engine: CaptureEngine
    switch kind {
    case .inKeyboard: engine = WebCaptureEngine(container: host?.engineContainer ?? UIView(), emit: emitter)
    case .session: engine = SessionCaptureEngine(responder: host?.responderForOpening ?? UIResponder(), emit: emitter)
    case .app: engine = AppCaptureEngine(responder: host?.responderForOpening ?? UIResponder(), emit: emitter)
    }
    engines[kind] = engine
    return engine
  }

  private func dictationProcessor(layout: ContainerLayout) -> DictationProcessor {
    if let processor { return processor }
    let runtime = self.runtime
    let created = DictationProcessor(workDirectory: layout.capture) { try runtime.get() }
    processor = created
    return created
  }

  private func updateTicker() {
    if machine.phase.isBusy {
      guard ticker == nil else { return }
      let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
        Task { @MainActor in self?.send(.tick(at: machineNow())) }
      }
      RunLoop.main.add(timer, forMode: .common)
      ticker = timer
    } else {
      ticker?.invalidate()
      ticker = nil
    }
  }

  // MARK: - Effects

  private func insertDictation(_ text: String) {
    guard let proxy = host?.proxy, !text.isEmpty else { return }
    let full = TypingRules.leadingSpace(contextBefore: proxy.documentContextBeforeInput, insertion: text) + text
    proxy.insertText(full)
    // The proxy's view of the text catches up a moment after inserting.
    undo.didInsert(full, contextBeforeCursorAfterwards: nil)
    canUndo = true
    Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 150_000_000)
      guard let self, self.undo.lastInserted == full else { return }
      self.undo.didInsert(full, contextBeforeCursorAfterwards: self.host?.proxy.documentContextBeforeInput)
    }
    rememberLast(text)
    updateShift()
  }

  /// A command's answer replaces the selection it was given; iOS replaces a selection on insert.
  private func replaceSelection(_ original: String, with text: String) {
    guard let proxy = host?.proxy else { return }
    proxy.insertText(text)
    undo.didReplace(original, with: text, contextBeforeCursorAfterwards: nil)
    canUndo = true
    settleUndo(after: text, original: original)
    rememberLast(text)
    updateShift()
  }

  /// The proxy's view of the text catches up a moment after editing; undo needs that view.
  private func settleUndo(after text: String, original: String) {
    Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 150_000_000)
      guard let self, self.undo.lastInserted == text else { return }
      self.undo.didReplace(original, with: text, contextBeforeCursorAfterwards: self.host?.proxy.documentContextBeforeInput)
    }
  }

  // MARK: - Polish

  /// Rewrites the selection, or the paragraph around the cursor, with a saved prompt. Only what
  /// iOS shows the keyboard can be rewritten, which is why the bar says "this paragraph".
  func polish(promptId: String?) {
    showingWritingTools = false
    guard let proxy = host?.proxy else { return }
    guard hasFullAccess, let layout else {
      show(String(localized: "Allow Full Access to polish text"))
      return
    }
    guard !machine.phase.isBusy, polishJob == nil else { return }
    let selected = proxy.selectedText ?? ""
    if !selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      runPolish(promptId: promptId, original: selected, span: nil, layout: layout)
      return
    }
    let before = proxy.documentContextBeforeInput
    guard let around = PolishSpan.around(contextBefore: before, contextAfter: proxy.documentContextAfterInput) else {
      show(String(localized: "There is no text here to polish"))
      return
    }
    if PolishSpan.startIsVisible(contextBefore: before) {
      runPolish(promptId: promptId, original: around.text, span: around, layout: layout)
      return
    }
    // iOS showed no line break before the cursor, so this may be the end of a longer paragraph.
    // Look at what precedes the visible text: move the cursor to its start, read, move back.
    let probeId = "probe-\(UUID().uuidString)"
    polishJob = probeId
    let back = around.before.utf16.count
    proxy.adjustTextPosition(byCharacterOffset: -back)
    Task { @MainActor [weak self] in
      // The proxy reports the moved cursor a moment later.
      try? await Task.sleep(nanoseconds: 120_000_000)
      guard let self, let proxy = self.host?.proxy else { return }
      let atStart = PolishSpan.isParagraphStart(contextBefore: proxy.documentContextBeforeInput)
      // Back where the user left it, even if the polish was cancelled meanwhile.
      proxy.adjustTextPosition(byCharacterOffset: back)
      try? await Task.sleep(nanoseconds: 120_000_000)
      guard self.polishJob == probeId else { return }
      self.polishJob = nil
      guard atStart else {
        self.show(String(localized: "Select the text to polish: the keyboard can't see where this paragraph starts"))
        return
      }
      self.runPolish(promptId: promptId, original: around.text, span: around, layout: layout)
    }
  }

  /// Sends [original] (the selection, or the paragraph [span]) to the model with the prompt.
  private func runPolish(promptId: String?, original: String, span: PolishSpan?, layout: ContainerLayout) {
    guard let core = try? runtime.get() else {
      show(String(localized: "The keyboard could not load its writing tools"))
      return
    }
    let name = polishPrompts.first { $0.id == promptId }?.name ?? polishPrompts.first?.name ?? String(localized: "Polish")
    let jobId = "polish-\(UUID().uuidString)"
    polishJob = jobId
    writing = .polishing(name)
    var snapshotObject: Any = [String: Any]()
    if let data = snapshotJSON.data(using: .utf8), let parsed = try? JSONSerialization.jsonObject(with: data) { snapshotObject = parsed }
    let request: [String: Any] = [
      "jobId": jobId,
      "text": original,
      "promptId": promptId.map { $0 as Any } ?? NSNull(),
      "category": field.category,
      "snapshot": snapshotObject,
      "keys": ["cleanup": SharedKeychain.read(account: SharedContract.Keychain.cleanupAccount).map { $0 as Any } ?? NSNull()] as [String: Any],
    ]
    let startedAt = epochMilliseconds()
    core.polish(requestJSON: CoreRuntime.json(request)) { [weak self] result in
      guard let self, self.polishJob == jobId else { return }
      self.polishJob = nil
      if result.cancelled == true {
        self.writing = nil
        return
      }
      guard result.ok, let text = result.text, !text.isEmpty else {
        self.writing = .failed(result.message ?? String(localized: "Polish did not work"))
        self.feedback(.error)
        return
      }
      self.writing = nil
      if result.unchanged == true {
        self.show(String(localized: "Nothing to change"))
        return
      }
      self.applyPolish(text, original: original, span: span) { applied in
        self.recordWriting(original: original, result: applied, startedAt: startedAt, layout: layout)
      }
    }
  }

  func cancelPolish() {
    if let job = polishJob, !job.hasPrefix("probe-") { try? runtime.get().cancel(jobId: job) }
    polishJob = nil
    writing = nil
  }

  func dismissWriting() {
    writing = nil
  }

  /// Puts the rewrite in place of what was polished, or on the clipboard when the text moved on.
  private func applyPolish(_ text: String, original: String, span: PolishSpan?, done: @escaping (String) -> Void) {
    guard let proxy = host?.proxy else { return }
    guard let span else {
      guard proxy.selectedText == original else {
        copyInstead(text)
        return
      }
      replaceSelection(original, with: text)
      feedback(.success)
      done(text)
      return
    }
    let replacement = span.keepingTrailingSpace(text)
    proxy.adjustTextPosition(byCharacterOffset: span.cursorOffset)
    Task { @MainActor [weak self] in
      // The proxy reports the moved cursor a moment later.
      try? await Task.sleep(nanoseconds: 120_000_000)
      guard let self, let proxy = self.host?.proxy else { return }
      guard span.cursorAtEnd(contextBefore: proxy.documentContextBeforeInput) else {
        self.copyInstead(replacement)
        return
      }
      for _ in 0..<span.deleteCount { proxy.deleteBackward() }
      proxy.insertText(replacement)
      self.undo.didReplace(span.text, with: replacement, contextBeforeCursorAfterwards: nil)
      self.canUndo = true
      self.settleUndo(after: replacement, original: span.text)
      self.feedback(.success)
      self.updateShift()
      done(replacement)
    }
  }

  private func copyInstead(_ text: String) {
    UIPasteboard.general.string = text
    show(String(localized: "The text changed meanwhile, so the result was copied instead"))
  }

  /// A polish goes to History through the pending queue, like a dictation (no audio).
  private func recordWriting(original: String, result: String, startedAt: Int64, layout: ContainerLayout) {
    let historyEnabled = snapshot?.historyEnabled ?? true
    var entry = PendingEntry(
      id: UUID().uuidString, createdAt: startedAt, mode: "polish", rawText: original, text: result,
      durationMs: Int(epochMilliseconds() - startedAt), wordCount: result.split(whereSeparator: { $0.isWhitespace }).count,
      language: nil, status: .pasted, warning: nil, engine: "keyboard", category: field.category
    )
    if !historyEnabled { entry = entry.withoutContent() }
    if (try? PendingQueue(layout: layout).write(entry)) != nil {
      DarwinNotifications.post(SharedContract.Notification.pendingAdded)
    }
  }

  private func rememberLast(_ text: String) {
    lastTranscript = text
    guard let layout, snapshot?.historyEnabled ?? true else { return }
    try? AtomicFile.writeJSON(HandoffResult(id: "last", createdAt: epochMilliseconds(), text: text), to: layout.lastTranscript)
  }

  /// Adds the finished (or failed) dictation to the pending queue; the app moves it into History.
  /// Replaces the entry `keepForRetry` queued for it, if any.
  private func record(_ outcome: DictationOutcome) {
    let context = contexts.removeValue(forKey: outcome.dictationId)
    guard let layout, let entry = pendingEntry(for: outcome, category: context?.category ?? field.category, mode: context?.mode ?? "dictation") else {
      try? FileManager.default.removeItem(at: outcome.audio.file)
      return
    }
    do {
      try PendingQueue(layout: layout).write(entry, audio: outcome.audio.file)
      DarwinNotifications.post(SharedContract.Notification.pendingAdded)
    } catch {
      try? FileManager.default.removeItem(at: outcome.audio.file)
    }
  }

  /// Queues a failure still on screen with Retry, with a link to its audio, so it reaches History
  /// even if iOS closes the keyboard now. The keyboard keeps its own file and the dictation's
  /// context for the retry; the app is not woken, it picks the entry up when it next comes forward.
  private func keepForRetry(_ outcome: DictationOutcome) {
    let context = contexts[outcome.dictationId]
    guard let layout, let entry = pendingEntry(for: outcome, category: context?.category ?? field.category, mode: context?.mode ?? "dictation") else { return }
    try? PendingQueue(layout: layout).write(entry, audio: outcome.audio.file, keepingAudio: true)
  }

  /// The queue entry for an outcome; `nil` for a failure while history is off (failed dictations
  /// are not kept then, as in the app).
  private func pendingEntry(for outcome: DictationOutcome, category: String, mode: String) -> PendingEntry? {
    let historyEnabled = snapshot?.historyEnabled ?? true
    let createdAt = epochMilliseconds() - Int64(outcome.audio.durationMs)
    var entry: PendingEntry
    switch outcome.result {
    case let .success(text):
      entry = PendingEntry(
        id: outcome.dictationId, createdAt: createdAt, mode: mode, rawText: text.rawText, text: text.text,
        durationMs: outcome.audio.durationMs, wordCount: text.wordCount, language: text.language,
        status: .pasted, warning: text.warning, engine: outcome.engine.rawValue, category: category,
        rule: text.rule
      )
    case let .failure(message):
      guard historyEnabled else { return nil }
      entry = PendingEntry(
        id: outcome.dictationId, createdAt: createdAt, mode: mode, rawText: "", text: "",
        durationMs: outcome.audio.durationMs, wordCount: 0, language: nil,
        status: .error, warning: message, engine: outcome.engine.rawValue, category: category
      )
    }
    return historyEnabled ? entry : entry.withoutContent()
  }

  /// Cleans up after a keyboard iOS closed mid-dictation: audio no live dictation owns becomes a
  /// failed entry in History (or is deleted with history off), and temporary files of writes a
  /// crash interrupted are removed. Runs off the main queue; files touched in the last 30 seconds
  /// are left alone, so nothing still being written is moved.
  private func sweepLeftovers() {
    guard let layout else { return }
    let processLive = Self.liveDictationIds()
    var live = processLive
    let mailbox = SessionMailbox(layout: layout)
    if let state = mailbox.state(), state.isAlive(now: epochMilliseconds()), let id = state.dictationId {
      live.insert(id)
      // The session is still recording for a keyboard that was closed: stop it so the audio is
      // kept, and the next sweep queues it.
      if state.phase == .recording, !processLive.contains(id) {
        try? mailbox.send(SessionCommand(action: .stop, dictationId: id))
        DarwinNotifications.post(SharedContract.Notification.sessionCommand)
      }
    }
    let historyEnabled = snapshot?.historyEnabled ?? true
    let category = snapshot?.keyboard.defaultCategory ?? field.category
    let spared = live
    DispatchQueue.global(qos: .utility).async {
      for directory in layout.atomicWriteDirectories { AtomicFile.removeStaleTemporaryFiles(in: directory) }
      let queued = OrphanedAudio.sweep(
        sources: OrphanedAudio.sources(layout), queue: PendingQueue(layout: layout),
        live: spared, historyEnabled: historyEnabled, category: category
      )
      if !queued.isEmpty { DarwinNotifications.post(SharedContract.Notification.pendingAdded) }
    }
  }

  private func feedback(_ kind: DictationFeedback) {
    guard hasFullAccess, snapshot?.keyboard.haptics ?? true else { return }
    switch kind {
    case .start: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    case .stop, .cancel: UIImpactFeedbackGenerator(style: .light).impactOccurred()
    case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
    case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
    }
  }

  private func show(_ message: String) {
    toast = message
    toastTimer?.invalidate()
    let timer = Timer(timeInterval: 2.5, repeats: false) { [weak self] _ in
      Task { @MainActor in self?.toast = nil }
    }
    RunLoop.main.add(timer, forMode: .common)
    toastTimer = timer
  }

  // MARK: - Environment

  private func environment() -> EngineEnvironment {
    var sessionAlive = false
    if let layout { sessionAlive = SessionMailbox(layout: layout).state()?.isAlive(now: epochMilliseconds()) ?? false }
    return EngineEnvironment(
      hasFullAccess: hasFullAccess,
      appSetUp: snapshot != nil,
      microphone: Self.microphonePermission(),
      hasSpeechKey: !(snapshot?.transcriptionNeedsKey ?? true) || SharedKeychain.read(account: SharedContract.Keychain.transcriptionAccount) != nil,
      // Lockdown Mode has no public API. Engine A fails to start there, and the selector falls
      // back to the next engine (EngineSelector.candidates).
      inKeyboardAllowed: snapshot?.inKeyboardCaptureAllowed ?? true,
      preference: snapshot?.keyboard.engine ?? .auto,
      sessionAlive: sessionAlive,
      lastWorking: lastWorking,
      failedRecently: failedRecently
    )
  }

  private func updateSetup() {
    let issue = EngineSelector.setupIssue(environment())
    setupIssue = issue
    send(.setupChanged(issue))
  }

  static func microphonePermission() -> MicrophonePermission {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return .granted
    case .denied: return .denied
    default: return .undetermined
    }
  }

  static func engineName(_ kind: CaptureEngineKind) -> String {
    switch kind {
    case .inKeyboard: return String(localized: "In the keyboard")
    case .session: return String(localized: "Background session")
    case .app: return String(localized: "Recording in the app")
    }
  }

  // MARK: - Snapshot, field and stored state

  private func reloadSnapshot() {
    guard let layout, let loaded = KeyboardSnapshot.load(from: layout.snapshot) else {
      snapshot = nil
      snapshotJSON = "{}"
      return
    }
    snapshot = loaded.snapshot
    snapshotJSON = loaded.json
    appLanguage = loaded.snapshot.language
    machine.historyEnabled = loaded.snapshot.historyEnabled
    if !loaded.snapshot.historyEnabled {
      // "Never store data locally": nothing of the last dictation stays on disk.
      try? FileManager.default.removeItem(at: layout.lastTranscript)
    }
  }

  private func loadKeyboardState() {
    languageOverride = groupDefaults?.string(forKey: "keyboard.languageOverride")
    guard let layout else { return }
    if let data = try? Data(contentsOf: layout.rememberedStyles), let json = String(data: data, encoding: .utf8) {
      rememberedJSON = json
    }
    if lastTranscript == nil, snapshot?.historyEnabled ?? true,
       let last = AtomicFile.readJSON(HandoffResult.self, from: layout.lastTranscript) {
      lastTranscript = last.text
    }
    if let status = AtomicFile.readJSON(KeyboardStatus.self, from: layout.keyboardStatus) {
      lastWorking = status.lastWorkingEngine.flatMap(CaptureEngineKind.init(rawValue:))
    }
  }

  private func writeStatus() {
    guard let layout else { return }
    let status = KeyboardStatus(
      seenAt: epochMilliseconds(), hasFullAccess: hasFullAccess,
      lastWorkingEngine: lastWorking?.rawValue, lastProblem: lastProblem
    )
    try? AtomicFile.writeJSON(status, to: layout.keyboardStatus)
  }

  private func refreshField() {
    guard let proxy = host?.proxy else { return }
    returnLabel = FieldHints.returnLabel(proxy.returnKeyType ?? .default)
    let hints = FieldHints.from(proxy)
    if let core = try? runtime.get(), let info = core.fieldInfo(hints: hints, snapshotJSON: snapshotJSON, rememberedJSON: rememberedJSON) {
      if !machine.phase.isBusy || info.kind == field.kind { field = info }
      // Numbers, phone numbers, codes and email addresses go to the next keyboard, once per field.
      if info.handOff, let document = proxy.documentIdentifier as UUID?, handedOffDocument != document {
        handedOffDocument = document
        host?.advanceToNextInputMode()
      }
    }
  }

  private func snapshotJSON(language: String) -> String {
    guard language != snapshot?.language,
          let data = snapshotJSON.data(using: .utf8),
          var object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else { return snapshotJSON }
    object["language"] = language
    return CoreRuntime.json(object)
  }

  private func makeContext() -> DictationContext {
    let proxy = host?.proxy
    return DictationContext(
      id: UUID().uuidString,
      kind: field.kind,
      category: field.category,
      style: field.style,
      language: dictationLanguage,
      textBeforeCursor: proxy?.documentContextBeforeInput,
      textAfterCursor: proxy?.documentContextAfterInput
    )
  }

  private func checkHandoff() {
    guard let layout, let result = AtomicFile.readJSON(HandoffResult.self, from: layout.handoffResult) else { return }
    try? FileManager.default.removeItem(at: layout.handoffResult)
    guard result.isFresh(now: epochMilliseconds()) else { return }
    send(.handoffArrived(result.text))
  }

  private func observeNotifications() {
    guard observations.isEmpty, layout != nil else { return }
    let center = DarwinNotifications.shared
    observations = [
      center.observe(SharedContract.Notification.snapshotChanged) { [weak self] in
        Task { @MainActor in
          self?.reloadSnapshot()
          self?.refreshField()
          self?.updateSetup()
        }
      },
      center.observe(SharedContract.Notification.handoffResult) { [weak self] in
        Task { @MainActor in self?.checkHandoff() }
      },
    ]
  }
}

/// Counts a key-repeat timer's ticks; a class so the timer's closure can update it.
private final class TickCounter {
  var count = 0
}

/// Loads the core bundle on first use, from whichever thread asks first.
final class RuntimeBox: @unchecked Sendable {
  private let lock = NSLock()
  private var runtime: CoreRuntime?

  func get() throws -> CoreRuntime {
    lock.lock()
    defer { lock.unlock() }
    if let runtime { return runtime }
    let created = try CoreRuntime()
    runtime = created
    return created
  }
}
