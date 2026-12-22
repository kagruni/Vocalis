import AppIntents
import Foundation

// The app's own App Intents and its App Shortcuts: Dictate, Dictate and
// translate, Polish clipboard, Start meeting notes and Stop recording, available in Shortcuts,
// Siri, Spotlight and on the Action button. Dictate, Start meeting and Stop/Cancel live in
// targets/ios/widgets/Shared/UndertoneIntents.swift, which the widgets compile too.
// plugins/withUndertoneAppIntents.js adds both files to the app target at prebuild.

/// Languages "Dictate and translate" offers; codes match @undertone/core's LANGUAGES.
enum TranslationLanguage: String, AppEnum {
  case english = "en"
  case german = "de"
  case french = "fr"
  case spanish = "es"
  case italian = "it"
  case portuguese = "pt"
  case dutch = "nl"
  case polish = "pl"
  case swedish = "sv"
  case japanese = "ja"
  case korean = "ko"
  case chinese = "zh"

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Language"
  static let caseDisplayRepresentations: [TranslationLanguage: DisplayRepresentation] = [
    .english: "English",
    .german: "German",
    .french: "French",
    .spanish: "Spanish",
    .italian: "Italian",
    .portuguese: "Portuguese",
    .dutch: "Dutch",
    .polish: "Polish",
    .swedish: "Swedish",
    .japanese: "Japanese",
    .korean: "Korean",
    .chinese: "Chinese",
  ]
}

struct DictateAndTranslateIntent: AppIntent {
  static let title: LocalizedStringResource = "Dictate and translate"
  static let description = IntentDescription("Opens Undertone and starts a dictation that is written in the language you pick, whatever you speak.")

  @Parameter(title: "Language", default: .english)
  var language: TranslationLanguage

  static var parameterSummary: some ParameterSummary {
    Summary("Dictate in \(\.$language)")
  }

  func perform() async throws -> some IntentResult & OpensIntent {
    .result(opensIntent: OpenURLIntent(UndertoneLinks.trusted(UndertoneLinks.dictate(translatingTo: language.rawValue))))
  }
}

struct PolishClipboardIntent: AppIntent {
  static let title: LocalizedStringResource = "Polish clipboard"
  static let description = IntentDescription("Opens Undertone, rewrites the copied text with your first polish prompt, and copies the result.")

  func perform() async throws -> some IntentResult & OpensIntent {
    .result(opensIntent: OpenURLIntent(UndertoneLinks.trusted(UndertoneLinks.polishClipboard)))
  }
}

struct UndertoneShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: DictateIntent(),
      phrases: ["Dictate with \(.applicationName)", "Start \(.applicationName)"],
      shortTitle: "Dictate",
      systemImageName: "mic.fill"
    )
    AppShortcut(
      intent: DictateAndTranslateIntent(),
      phrases: ["Dictate and translate with \(.applicationName)"],
      shortTitle: "Dictate and translate",
      systemImageName: "character.bubble"
    )
    AppShortcut(
      intent: PolishClipboardIntent(),
      phrases: ["Polish my clipboard with \(.applicationName)", "Polish with \(.applicationName)"],
      shortTitle: "Polish clipboard",
      systemImageName: "sparkles"
    )
    AppShortcut(
      intent: StartMeetingIntent(),
      phrases: ["Start meeting notes in \(.applicationName)"],
      shortTitle: "Meeting notes",
      systemImageName: "person.2.wave.2"
    )
    AppShortcut(
      intent: StopRecordingIntent(),
      phrases: ["Stop recording in \(.applicationName)"],
      shortTitle: "Stop recording",
      systemImageName: "stop.fill"
    )
  }
}
