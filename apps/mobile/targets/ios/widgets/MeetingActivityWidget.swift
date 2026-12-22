import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// The Notetaker's Live Activity: Lock Screen and Dynamic Island while a
// meeting records, started by the app (modules/undertone-meeting/ios/MeetingActivity.swift). Part of
// the widget extension's bundle (UndertoneWidgets.swift), separate from the dictation Live Activity.

/// Stop, from the Lock Screen or the Dynamic Island. It may run here in the extension or in the
/// app; either way it tells the app through a Darwin notification, which the app's meeting
/// module observes (modules/undertone-meeting/ios/UndertoneMeetingModule.swift).
struct StopMeetingIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "Stop meeting notes"
  static var description = IntentDescription("Stops recording the meeting and writes the notes.")

  func perform() async throws -> some IntentResult {
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName(UndertoneMeetingSignals.stop as CFString),
      nil,
      nil,
      true
    )
    return .result()
  }
}

struct MeetingActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: UndertoneMeetingAttributes.self) { context in
      MeetingLockScreenView(context: context)
        .widgetURL(meetingURL(context.attributes.meetingId))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label {
            Text(context.attributes.title).lineLimit(1)
          } icon: {
            Image(systemName: context.state.paused ? "pause.circle.fill" : "record.circle")
              .foregroundStyle(context.state.paused ? .orange : .red)
          }
          .font(.subheadline)
        }
        DynamicIslandExpandedRegion(.trailing) {
          MeetingElapsed(state: context.state).font(.subheadline.monospacedDigit())
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack {
            Text(context.state.paused ? String(localized: "Paused: \(context.state.detail ?? String(localized: "microphone busy"))") : String(localized: "Taking notes"))
              .font(.caption)
              .foregroundStyle(.secondary)
            Spacer()
            Button(intent: StopMeetingIntent()) {
              Label("Stop", systemImage: "stop.fill")
            }
            .tint(.red)
            .accessibilityLabel("Stop recording the meeting")
          }
        }
      } compactLeading: {
        Image(systemName: context.state.paused ? "pause.fill" : "waveform")
          .foregroundStyle(context.state.paused ? .orange : .red)
      } compactTrailing: {
        MeetingElapsed(state: context.state).font(.caption2.monospacedDigit()).frame(maxWidth: 52)
      } minimal: {
        Image(systemName: context.state.paused ? "pause.fill" : "waveform")
          .foregroundStyle(context.state.paused ? .orange : .red)
      }
      .widgetURL(meetingURL(context.attributes.meetingId))
    }
  }
}

private func meetingURL(_ meetingId: String) -> URL? {
  URL(string: "undertone://meeting/\(meetingId)")
}

private struct MeetingElapsed: View {
  let state: UndertoneMeetingAttributes.ContentState

  var body: some View {
    Text(timerInterval: state.startedAt...Date.distantFuture, countsDown: false)
      .multilineTextAlignment(.trailing)
  }
}

private struct MeetingLockScreenView: View {
  let context: ActivityViewContext<UndertoneMeetingAttributes>

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: context.state.paused ? "pause.circle.fill" : "record.circle")
        .font(.title2)
        .foregroundStyle(context.state.paused ? .orange : .red)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(context.attributes.title).font(.headline).lineLimit(1)
        if context.state.paused {
          Text("Paused: \(context.state.detail ?? String(localized: "microphone busy"))").font(.caption).foregroundStyle(.secondary)
        } else {
          MeetingElapsed(state: context.state).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
        }
      }
      Spacer()
      Button(intent: StopMeetingIntent()) {
        Label("Stop", systemImage: "stop.fill")
      }
      .tint(.red)
      .accessibilityLabel("Stop recording the meeting")
    }
    .padding()
  }
}
