import SwiftUI
import WidgetKit

/// Everything the widget extension offers: widgets, Control Center controls, the recording Live
/// Activity and the meeting Live Activity. One extension, because
/// @bacons/apple-targets supports one `widget` target per app.
@main
struct UndertoneWidgets: WidgetBundle {
  var body: some Widget {
    LastTranscriptWidget()
    DictateWidget()
    DictateControl()
    MeetingControl()
    RecordingLiveActivity()
    MeetingActivityWidget()
  }
}

enum Brand {
  static let accent = Color(red: 0.76, green: 0.31, blue: 0.11)
}
