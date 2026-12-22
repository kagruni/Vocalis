import AppIntents
import SwiftUI
import WidgetKit

/// What the app left for the widgets in the App Group container (`LastTranscript` in
/// undertone-activity): only while history is on.
struct TranscriptEntry: TimelineEntry {
  let date: Date
  let text: String?
  let createdAt: Date?
}

struct TranscriptProvider: TimelineProvider {
  private struct Stored: Decodable {
    var text: String
    var createdAt: Int64
  }

  func placeholder(in context: Context) -> TranscriptEntry {
    TranscriptEntry(date: Date(), text: String(localized: "Your last dictation appears here."), createdAt: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (TranscriptEntry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : load())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<TranscriptEntry>) -> Void) {
    // The app reloads the timelines whenever the transcript changes.
    completion(Timeline(entries: [load()], policy: .never))
  }

  private func load() -> TranscriptEntry {
    guard let layout = SharedEnvironment.layout(),
          let stored = AtomicFile.readJSON(Stored.self, from: layout.url("widget/last.json"))
    else { return TranscriptEntry(date: Date(), text: nil, createdAt: nil) }
    return TranscriptEntry(date: Date(), text: stored.text, createdAt: Date(timeIntervalSince1970: Double(stored.createdAt) / 1000))
  }
}

/// The last transcript (tap: History), with Dictate and Meeting buttons on the medium size.
struct LastTranscriptWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "com.undertone.mobile.widget.last-transcript", provider: TranscriptProvider()) { entry in
      LastTranscriptView(entry: entry)
        .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Last transcript")
    .description("Your latest dictation, and buttons to dictate or take meeting notes.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
  }
}

struct LastTranscriptView: View {
  @Environment(\.widgetFamily) private var family
  let entry: TranscriptEntry

  var body: some View {
    switch family {
    case .accessoryRectangular:
      tapAction {
        VStack(alignment: .leading, spacing: 2) {
          Label("Undertone", systemImage: "waveform")
            .font(.caption2.weight(.semibold))
          if let text = entry.text {
            Text(text)
              .font(.caption)
              .lineLimit(2)
              .privacySensitive()
          } else {
            Text("Tap to dictate")
              .font(.caption)
              .lineLimit(2)
          }
        }
      }
    case .systemMedium:
      VStack(alignment: .leading, spacing: 8) {
        transcript(lines: 3)
        HStack(spacing: 8) {
          Button(intent: DictateIntent()) {
            Label("Dictate", systemImage: "mic.fill")
              .frame(maxWidth: .infinity)
          }
          .tint(Brand.accent)
          Button(intent: StartMeetingIntent()) {
            Label("Meeting", systemImage: "person.2.wave.2")
              .frame(maxWidth: .infinity)
          }
          .tint(.secondary)
        }
        .font(.caption.weight(.semibold))
      }
    default:
      tapAction { transcript(lines: 5) }
    }
  }

  /// A tap opens History when there is a transcript. With none it starts a dictation, through
  /// the intent (not a widget URL), so the app gets a launch token and does not ask first.
  @ViewBuilder
  private func tapAction<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    if entry.text == nil {
      Button(intent: DictateIntent()) { content() }
        .buttonStyle(.plain)
    } else {
      content().widgetURL(UndertoneLinks.history)
    }
  }

  private func transcript(lines: Int) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Last transcript")
        .font(.caption2.weight(.semibold))
        .foregroundStyle(.secondary)
      // Hidden on the Lock Screen while the phone is locked (and in StandBy when locked): what
      // was dictated is nobody else's business.
      Text(entry.text ?? String(localized: "Nothing yet. Tap to dictate."))
        .font(.footnote)
        .lineLimit(lines)
        .privacySensitive(entry.text != nil)
      Spacer(minLength: 0)
      if let createdAt = entry.createdAt {
        Text(createdAt, style: .relative)
          .font(.caption2)
          .foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// A one-tap way to start dictating, for the Lock Screen and the Home Screen.
struct DictateWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "com.undertone.mobile.widget.dictate", provider: TranscriptProvider()) { _ in
      // The intent, not a widget URL: it leaves a launch token, so the app starts recording
      // without asking (a bare undertone://dictate from anywhere else asks first).
      Button(intent: DictateIntent()) {
        DictateWidgetView()
      }
      .buttonStyle(.plain)
      .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Dictate")
    .description("Start dictating in Undertone.")
    .supportedFamilies([.accessoryCircular, .systemSmall])
  }
}

struct DictateWidgetView: View {
  @Environment(\.widgetFamily) private var family

  var body: some View {
    if family == .accessoryCircular {
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "mic.fill")
          .font(.title3)
      }
      .accessibilityLabel("Dictate with Undertone")
    } else {
      VStack(spacing: 8) {
        Image(systemName: "mic.fill")
          .font(.largeTitle)
          .foregroundStyle(Brand.accent)
        Text("Dictate")
          .font(.headline)
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Dictate with Undertone")
    }
  }
}
