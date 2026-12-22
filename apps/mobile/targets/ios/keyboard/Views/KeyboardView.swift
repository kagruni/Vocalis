import SwiftUI
import UIKit

/// The whole keyboard: the dictation bar, a one-line strip for partial text and messages, and
/// the typing layer. Heights are fixed so the keyboard never jumps while dictating.
struct KeyboardView: View {
  @ObservedObject var controller: KeyboardController
  /// Wires the globe key to `handleInputModeList(from:with:)`, which only UIKit can do.
  let configureGlobe: (UIButton) -> Void

  var body: some View {
    VStack(spacing: 0) {
      DictationBar(controller: controller)
        .frame(height: 48)
      InfoStrip(controller: controller)
        .frame(height: 30)
      TypingLayer(controller: controller, configureGlobe: configureGlobe)
    }
    .padding(.horizontal, 3)
    .padding(.bottom, 4)
  }
}

// MARK: - Dictation bar

struct DictationBar: View {
  @ObservedObject var controller: KeyboardController

  var body: some View {
    HStack(spacing: 8) {
      // The mic keeps its place in every phase, so a hold that started it can also end it.
      MicButton(controller: controller)
      content
    }
    .padding(.horizontal, 6)
    // VoiceOver hears each change of state once: the bar's controls change in place, and the
    // keyboard has no other way to tell a VoiceOver user that recording started or failed.
    .onChange(of: announcement) { _, text in
      if let text, UIAccessibility.isVoiceOverRunning {
        UIAccessibility.post(notification: .announcement, argument: text)
      }
    }
  }

  private var announcement: String? {
    switch controller.phase {
    case .recording: return String(localized: "Listening")
    case .processing: return String(localized: "Writing your text")
    case .readyToInsert: return String(localized: "Your dictation is ready")
    case .microphoneBusy: return String(localized: "Microphone in use by another app")
    case .offline: return String(localized: "Offline")
    case let .failed(message, _): return message
    default: return nil
    }
  }

  @ViewBuilder
  private var content: some View {
    if let writing = controller.writing, !controller.phase.isBusy {
      WritingStatus(controller: controller, state: writing)
    } else if controller.showingWritingTools, !controller.phase.isBusy {
      WritingStrip(controller: controller)
    } else {
      phaseContent
    }
  }

  @ViewBuilder
  private var phaseContent: some View {
    switch controller.phase {
    case .idle, .notice:
      idleControls
    case let .setupNeeded(issue):
      Text(SetupText.short(issue))
        .font(.footnote.weight(.medium))
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
      Spacer(minLength: 0)
      if issue != .noFullAccess {
        BarButton(title: String(localized: "Open Undertone"), systemImage: "arrow.up.forward.app", label: String(localized: "Open Undertone to finish setup")) { controller.openSetup() }
      }
    case .starting, .recording, .finishing:
      RecordingDisplay(controller: controller)
      Spacer(minLength: 0)
      IconButton(systemImage: "xmark", label: String(localized: "Cancel dictation")) { controller.cancel() }
      IconButton(systemImage: "checkmark", label: String(localized: "Finish dictation"), prominent: true) { controller.finish() }
    case let .waitingForApp(kind):
      Text(kind == .session ? String(localized: "Starting Undertone… swipe back here") : String(localized: "Dictating in Undertone…"))
        .font(.footnote.weight(.medium))
        .lineLimit(1)
        .minimumScaleFactor(0.8)
      Spacer(minLength: 0)
      IconButton(systemImage: "xmark", label: String(localized: "Cancel dictation")) { controller.cancel() }
    case .processing:
      ProgressView()
        .accessibilityLabel("Writing your text")
      Text("Writing…")
        .font(.footnote.weight(.medium))
      Spacer(minLength: 0)
      IconButton(systemImage: "xmark", label: String(localized: "Cancel processing")) { controller.cancel() }
    case .microphoneBusy:
      Text("Microphone in use by another app")
        .font(.footnote.weight(.medium))
        .lineLimit(1)
        .minimumScaleFactor(0.75)
      Spacer(minLength: 0)
      BarButton(title: String(localized: "Retry"), systemImage: "arrow.clockwise", label: String(localized: "Try recording again")) { controller.retry() }
      IconButton(systemImage: "xmark", label: String(localized: "Dismiss")) { controller.dismiss() }
    case .offline:
      Label("Offline", systemImage: "wifi.slash")
        .font(.footnote.weight(.medium))
      Spacer(minLength: 0)
      BarButton(title: String(localized: "Retry"), systemImage: "arrow.clockwise", label: String(localized: "Try processing again")) { controller.retry() }
      IconButton(systemImage: "xmark", label: String(localized: "Dismiss and keep the dictation in History")) { controller.dismiss() }
    case let .failed(_, canRetry):
      Label("Didn't work", systemImage: "exclamationmark.triangle")
        .font(.footnote.weight(.medium))
        .foregroundStyle(.orange)
      Spacer(minLength: 0)
      if canRetry {
        BarButton(title: String(localized: "Retry"), systemImage: "arrow.clockwise", label: String(localized: "Try again")) { controller.retry() }
      }
      IconButton(systemImage: "xmark", label: String(localized: "Dismiss")) { controller.dismiss() }
    case .readyToInsert:
      Text("Your dictation is ready")
        .font(.footnote.weight(.medium))
      Spacer(minLength: 0)
      BarButton(title: String(localized: "Insert"), systemImage: "text.insert", label: String(localized: "Insert the dictation"), prominent: true) { controller.insertHandoff() }
      IconButton(systemImage: "xmark", label: String(localized: "Discard")) { controller.dismiss() }
    }
  }

  @ViewBuilder
  private var idleControls: some View {
    Chip(
      title: KeyboardController.styleLabels[controller.field.style] ?? String(localized: "Style"),
      systemImage: "textformat",
      label: String(localized: "Style: \(KeyboardController.styleLabels[controller.field.style] ?? controller.field.style). Double-tap to change.")
    ) { controller.cycleStyle() }
    Chip(
      title: controller.dictationLanguage == "auto" ? String(localized: "Auto") : controller.dictationLanguage.uppercased(),
      systemImage: "globe",
      label: controller.dictationLanguage == "auto" ? String(localized: "Language: detected automatically") : String(localized: "Language: \(controller.dictationLanguage)")
    ) { controller.toggleLanguage() }
    Spacer(minLength: 0)
    IconButton(systemImage: "wand.and.stars", label: String(localized: "Command and polish")) { controller.showingWritingTools = true }
    IconButton(systemImage: "arrow.uturn.backward", label: String(localized: "Undo the last dictation")) { controller.undoLast() }
      .disabled(!controller.canUndo)
    IconButton(systemImage: "doc.on.clipboard", label: String(localized: "Insert the last dictation again")) { controller.pasteLast() }
      .disabled(controller.lastTranscript == nil)
  }
}

/// Command mode and the saved polish prompts, in place of the dictation controls.
struct WritingStrip: View {
  @ObservedObject var controller: KeyboardController

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        Chip(title: String(localized: "Command"), systemImage: "mic.badge.plus", label: String(localized: "Command: say what to do with the selected text, or what to write")) {
          controller.startCommand()
        }
        ForEach(controller.polishPrompts, id: \.id) { prompt in
          Chip(title: prompt.name, systemImage: "sparkles", label: String(localized: "Polish this paragraph or the selection: \(prompt.name)")) {
            controller.polish(promptId: prompt.id)
          }
        }
        if controller.polishPrompts.isEmpty {
          Text("Add polish prompts in Undertone → Style")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
    }
    IconButton(systemImage: "xmark", label: String(localized: "Close command and polish")) { controller.showingWritingTools = false }
  }
}

/// A polish under way, or why it failed.
struct WritingStatus: View {
  @ObservedObject var controller: KeyboardController
  let state: KeyboardController.WritingState

  var body: some View {
    switch state {
    case let .polishing(name):
      ProgressView()
        .accessibilityLabel("Polishing")
      Text("\(name)…")
        .font(.footnote.weight(.medium))
        .lineLimit(1)
      Spacer(minLength: 0)
      IconButton(systemImage: "xmark", label: String(localized: "Cancel polish")) { controller.cancelPolish() }
    case .failed:
      Label("Didn't work", systemImage: "exclamationmark.triangle")
        .font(.footnote.weight(.medium))
        .foregroundStyle(.orange)
      Spacer(minLength: 0)
      IconButton(systemImage: "xmark", label: String(localized: "Dismiss")) { controller.dismissWriting() }
    }
  }
}

/// Tap: hands-free (tap again or ✓ to finish). Hold: push-to-talk, released to finish.
///
/// The touch is tracked with `@GestureState`, which SwiftUI resets when the touch ends *or* is
/// cancelled by the system (a call, Control Centre, the keyboard going away). `onEnded` alone
/// never hears about a cancelled touch and would leave the key pressed.
struct MicButton: View {
  @ObservedObject var controller: KeyboardController
  @GestureState private var pressed = false
  /// `micDown` was sent for the current touch, so its end owes a `micUp`.
  @State private var down = false

  private var recording: Bool {
    switch controller.phase {
    case .starting, .recording, .finishing: return true
    default: return false
    }
  }

  private var disabled: Bool {
    switch controller.phase {
    case .processing, .waitingForApp: return true
    default: return false
    }
  }

  var body: some View {
    ZStack {
      Circle()
        .fill(recording ? Color.red : Color.accentColor)
      Image(systemName: recording ? "stop.fill" : "mic.fill")
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(.white)
    }
    .frame(width: 40, height: 40)
    .scaleEffect(pressed ? 0.92 : 1)
    .opacity(disabled ? 0.4 : 1)
    .contentShape(Circle())
    .gesture(
      DragGesture(minimumDistance: 0)
        .updating($pressed) { _, state, _ in state = true }
    )
    .onChange(of: pressed) { _, isPressed in
      if isPressed {
        guard !down, !disabled else { return }
        down = true
        controller.micDown()
      } else {
        release()
      }
    }
    .onDisappear { release() }
    .accessibilityElement()
    .accessibilityLabel(recording ? String(localized: "Stop dictating") : String(localized: "Dictate"))
    .accessibilityHint(recording ? "" : String(localized: "Starts dictation. Double-tap again or use Finish to stop."))
    .accessibilityAddTraits(.isButton)
    .accessibilityAction {
      controller.micDown()
      controller.micUp()
    }
  }

  private func release() {
    guard down else { return }
    down = false
    controller.micUp()
  }
}

struct RecordingDisplay: View {
  @ObservedObject var controller: KeyboardController

  var body: some View {
    HStack(spacing: 8) {
      Waveform(levels: controller.levels)
        .frame(width: 84, height: 26)
        .accessibilityHidden(true)
      Text(timeText)
        .font(.footnote.monospacedDigit().weight(.medium))
        .foregroundStyle(controller.machine.nearCap ? Color.orange : Color.primary)
        .accessibilityLabel(accessibilityTime)
    }
  }

  private var timeText: String {
    let seconds = controller.machine.elapsedMs / 1000
    let elapsed = String(format: "%d:%02d", seconds / 60, seconds % 60)
    guard controller.machine.nearCap else { return elapsed }
    let left = max(0, Int(DictationMachine.maxRecording) - seconds)
    return String(localized: "\(elapsed) · stops in \(left)s")
  }

  private var accessibilityTime: String {
    let seconds = controller.machine.elapsedMs / 1000
    return controller.machine.nearCap ? String(localized: "Recording, \(seconds) seconds. Stops at five minutes.") : String(localized: "Recording, \(seconds) seconds")
  }
}

struct Waveform: View {
  let levels: [Double]

  var body: some View {
    GeometryReader { geometry in
      HStack(alignment: .center, spacing: 1.5) {
        ForEach(Array(levels.enumerated()), id: \.offset) { _, level in
          Capsule()
            .fill(Color.accentColor)
            .frame(height: max(2, CGFloat(level) * geometry.size.height))
        }
      }
      .frame(maxHeight: .infinity)
    }
  }
}

// MARK: - Info strip

/// One line under the bar: partial text while speaking, the reason for an error, setup help,
/// or a short confirmation.
struct InfoStrip: View {
  @ObservedObject var controller: KeyboardController

  var body: some View {
    Text(message ?? " ")
      .font(.caption)
      .foregroundStyle(tone)
      .lineLimit(1)
      .truncationMode(.head)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 10)
      .accessibilityHidden(message == nil)
      .onTapGesture {
        if case .notice = controller.phase { controller.dismiss() }
      }
  }

  private var message: String? {
    if let toast = controller.toast { return toast }
    if !controller.phase.isBusy {
      switch controller.writing {
      case .polishing: return String(localized: "Rewriting the selection, or this paragraph…")
      case let .failed(message): return message
      case nil: break
      }
      if controller.showingWritingTools {
        return String(localized: "Select text first to change just that. Polish rewrites this paragraph.")
      }
    }
    if controller.commandActive, case .recording = controller.phase, controller.machine.partialText.isEmpty {
      return String(localized: "Say what to do: “shorter”, “translate to German”, “reply politely”…")
    }
    switch controller.phase {
    case let .setupNeeded(issue):
      return SetupText.long(issue)
    case .starting:
      return String(localized: "Starting the microphone…")
    case .recording, .finishing:
      return controller.machine.partialText.isEmpty ? String(localized: "Listening…") : controller.machine.partialText
    case .processing:
      return controller.machine.interruption ?? (controller.machine.partialText.isEmpty ? nil : controller.machine.partialText)
    case let .waitingForApp(kind):
      return kind == .session
        ? String(localized: "Undertone keeps the microphone ready in the background. Swipe back to your app to keep going.")
        : String(localized: "Finish in Undertone, then come back here and tap Insert.")
    case .microphoneBusy:
      return String(localized: "Another app is using the microphone. Close it or end the call, then retry.")
    case .offline:
      return String(localized: "Your audio is kept. Retry when you're online, or dismiss to keep it in History.")
    case let .failed(message, _):
      return message
    case let .readyToInsert(text):
      return text
    case let .notice(text):
      return text
    case .idle:
      return nil
    }
  }

  private var tone: Color {
    if case .failed = controller.writing { return .orange }
    switch controller.phase {
    case .failed, .microphoneBusy, .offline: return .orange
    default: return .secondary
    }
  }
}

enum SetupText {
  static func short(_ issue: SetupIssue) -> String {
    switch issue {
    case .noFullAccess: return String(localized: "Allow Full Access to dictate")
    case .appNotSetUp: return String(localized: "Finish setup in Undertone")
    case .noMicrophonePermission: return String(localized: "Allow the microphone in Undertone")
    case .noSpeechKey: return String(localized: "Add a speech-to-text key")
    }
  }

  static func long(_ issue: SetupIssue) -> String {
    switch issue {
    case .noFullAccess:
      return String(localized: "Settings → General → Keyboard → Keyboards → Undertone → Allow Full Access. Typing works without it.")
    case .appNotSetUp:
      return String(localized: "Open Undertone once to set up speech-to-text, then come back.")
    case .noMicrophonePermission:
      return String(localized: "A keyboard can't ask for the microphone; Undertone asks for it.")
    case .noSpeechKey:
      return String(localized: "Add your speech-to-text API key in Undertone → Settings.")
    }
  }
}

// MARK: - Small controls

struct IconButton: View {
  let systemImage: String
  let label: String
  var prominent = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: systemImage)
        .font(.system(size: 15, weight: .semibold))
        .frame(width: 36, height: 36)
        .background(prominent ? Color.accentColor : Color(UIColor.secondarySystemFill), in: Circle())
        .foregroundStyle(prominent ? Color.white : Color.primary)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
  }
}

struct BarButton: View {
  let title: String
  let systemImage: String
  let label: String
  var prominent = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: systemImage)
        .font(.footnote.weight(.semibold))
        .lineLimit(1)
        .padding(.horizontal, 10)
        .frame(height: 32)
        .background(prominent ? Color.accentColor : Color(UIColor.secondarySystemFill), in: Capsule())
        .foregroundStyle(prominent ? Color.white : Color.primary)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
  }
}

struct Chip: View {
  let title: String
  let systemImage: String
  let label: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: systemImage)
        .font(.caption.weight(.semibold))
        .lineLimit(1)
        .padding(.horizontal, 9)
        .frame(height: 28)
        .background(Color(UIColor.tertiarySystemFill), in: Capsule())
        .foregroundStyle(Color.primary)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
  }
}
