import AppIntents
import SwiftUI
import WidgetKit

/// Control Center (and Lock Screen, Action button) controls, iOS 18.
struct DictateControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.undertone.mobile.control.dictate") {
      ControlWidgetButton(action: DictateIntent()) {
        Label("Dictate", systemImage: "mic.fill")
      }
    }
    .displayName("Dictate")
    .description("Opens Undertone and starts dictating.")
  }
}

struct MeetingControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.undertone.mobile.control.meeting") {
      ControlWidgetButton(action: StartMeetingIntent()) {
        Label("Meeting notes", systemImage: "person.2.wave.2")
      }
    }
    .displayName("Meeting notes")
    .description("Opens Undertone's meeting notes.")
  }
}
