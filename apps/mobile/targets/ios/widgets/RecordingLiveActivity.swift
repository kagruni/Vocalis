import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The recording Live Activity: an in-app dictation or a keyboard
/// session, on the Lock Screen and in the Dynamic Island, with Stop and Cancel. The buttons are
/// LiveActivityIntents, which run in the app, where the recording is.
struct RecordingLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: UndertoneRecordingAttributes.self) { context in
      RecordingLockScreenView(context: context)
        .padding(16)
        .activityBackgroundTint(Color.black.opacity(0.75))
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(RecordingText.title(context), systemImage: RecordingText.symbol(context))
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          RecordingTimer(state: context.state)
            .font(.subheadline.monospacedDigit())
            .frame(maxWidth: 64)
        }
        DynamicIslandExpandedRegion(.bottom) {
          RecordingButtons(context: context)
        }
      } compactLeading: {
        Image(systemName: RecordingText.symbol(context))
          .foregroundStyle(context.state.phase == "recording" ? Color.red : Brand.accent)
      } compactTrailing: {
        RecordingTimer(state: context.state)
          .monospacedDigit()
          .frame(maxWidth: 44)
      } minimal: {
        Image(systemName: RecordingText.symbol(context))
          .foregroundStyle(context.state.phase == "recording" ? Color.red : Brand.accent)
      }
      .keylineTint(Brand.accent)
    }
  }
}

enum RecordingText {
  static func title(_ context: ActivityViewContext<UndertoneRecordingAttributes>) -> String {
    // Past its stale date: the app stopped updating it (it died), so nothing is recording.
    if context.isStale { return String(localized: "Not recording") }
    switch (context.attributes.kind, context.state.phase) {
    case ("session", "recording"): return String(localized: "Dictating for the keyboard")
    case ("session", _): return String(localized: "Keyboard session ready")
    case (_, "processing"): return String(localized: "Writing your text")
    default: return String(localized: "Dictating")
    }
  }

  static func symbol(_ context: ActivityViewContext<UndertoneRecordingAttributes>) -> String {
    switch context.state.phase {
    case "recording": return "mic.fill"
    case "processing": return "text.badge.checkmark"
    default: return "keyboard"
    }
  }
}

struct RecordingTimer: View {
  let state: UndertoneRecordingAttributes.ContentState

  var body: some View {
    if state.phase == "ready", let endsAt = state.endsAt {
      // A waiting session counts down to when it ends by itself.
      Text(timerInterval: Date()...max(Date(), endsAt), countsDown: true)
    } else {
      Text(state.startedAt, style: .timer)
    }
  }
}

struct RecordingLockScreenView: View {
  let context: ActivityViewContext<UndertoneRecordingAttributes>

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label(RecordingText.title(context), systemImage: RecordingText.symbol(context))
          .font(.headline)
        Spacer()
        RecordingTimer(state: context.state)
          .font(.headline.monospacedDigit())
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 80)
      }
      .foregroundStyle(.white)
      if let detail = context.state.detail {
        Text(detail)
          .font(.footnote)
          .foregroundStyle(.white.opacity(0.75))
      }
      RecordingButtons(context: context)
    }
  }
}

struct RecordingButtons: View {
  let context: ActivityViewContext<UndertoneRecordingAttributes>

  private var kind: RecordingKind {
    RecordingKind(rawValue: context.attributes.kind) ?? .any
  }

  var body: some View {
    HStack(spacing: 10) {
      if context.state.phase == "ready" {
        Button(intent: StopRecordingIntent(kind: kind)) {
          Label("End session", systemImage: "stop.fill")
            .frame(maxWidth: .infinity)
        }
        .tint(.gray)
      } else if context.state.phase == "recording" {
        Button(intent: CancelRecordingIntent(kind: kind)) {
          Label("Cancel", systemImage: "xmark")
            .frame(maxWidth: .infinity)
        }
        .tint(.gray)
        Button(intent: StopRecordingIntent(kind: kind)) {
          Label("Stop", systemImage: "stop.fill")
            .frame(maxWidth: .infinity)
        }
        .tint(.red)
      }
    }
    .font(.subheadline.weight(.semibold))
  }
}
