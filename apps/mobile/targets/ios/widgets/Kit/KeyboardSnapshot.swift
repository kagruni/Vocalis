// Copied from native/UndertoneKit/Sources/UndertoneKit/KeyboardSnapshot.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// The part of the app's settings the keyboard itself acts on, decoded from the snapshot the app
/// writes (apps/mobile/src/lib/keyboard/snapshot.ts). The keyboard also hands the whole snapshot,
/// unparsed, to the core bundle for cleanup; this struct is only what the Swift side reads.
/// Every field has a default, so a snapshot from an older or newer app still decodes.
public struct KeyboardSnapshot: Decodable, Equatable {
  public enum EnginePreference: String, Codable, Equatable {
    case auto, inKeyboard, session, app
  }

  public struct Keyboard: Decodable, Equatable {
    public var engine: EnginePreference = .auto
    /// How long a background session (engine B) stays alive; `nil` until the user stops it.
    public var sessionMinutes: Int? = 15
    public var sounds: Bool = true
    public var haptics: Bool = true
    /// Category for plain text fields, which say nothing about the app (`personal`, `work`…).
    public var defaultCategory: String = "personal"
    public var autoCapitalize: Bool = true
    public var doubleSpacePeriod: Bool = true

    public init() {}

    enum CodingKeys: String, CodingKey {
      case engine, sessionMinutes, sounds, haptics, defaultCategory, autoCapitalize, doubleSpacePeriod
    }

    public init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      engine = (try? container.decode(EnginePreference.self, forKey: .engine)) ?? .auto
      if !container.contains(.sessionMinutes) {
        sessionMinutes = 15
      } else if (try? container.decodeNil(forKey: .sessionMinutes)) == true {
        sessionMinutes = nil
      } else {
        sessionMinutes = (try? container.decode(Int.self, forKey: .sessionMinutes)) ?? 15
      }
      sounds = (try? container.decode(Bool.self, forKey: .sounds)) ?? true
      haptics = (try? container.decode(Bool.self, forKey: .haptics)) ?? true
      defaultCategory = (try? container.decode(String.self, forKey: .defaultCategory)) ?? "personal"
      autoCapitalize = (try? container.decode(Bool.self, forKey: .autoCapitalize)) ?? true
      doubleSpacePeriod = (try? container.decode(Bool.self, forKey: .doubleSpacePeriod)) ?? true
    }
  }

  public var version: Int = 0
  public var writtenAt: Int64 = 0
  /// `auto` or an ISO 639-1 code; also picks the on-device recogniser for partial text.
  public var language: String = "auto"
  public var styles: [String: String] = [:]
  /// Off is "never store data locally": the keyboard keeps no text, only word counts.
  public var historyEnabled: Bool = true
  /// Whether the speech-to-text provider can run without a key (a self-hosted server).
  public var transcriptionNeedsKey: Bool = true
  public var cleanupEnabled: Bool = true
  public var keyboard = Keyboard()
  /// Engine A can be switched off for a build without code changes (store review fallback).
  public var inKeyboardCaptureAllowed: Bool = true
  /// The saved polish prompts to offer, in order. Empty in a snapshot from before phase 5.
  public var polishPrompts: [PolishPromptInfo] = []

  /// A polish prompt as the keyboard's menu shows it; the core bundle reads the instruction itself.
  public struct PolishPromptInfo: Decodable, Equatable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
      self.id = id
      self.name = name
    }
  }

  public init() {}

  enum CodingKeys: String, CodingKey {
    case version, writtenAt, language, styles, history, transcription, cleanup, keyboard, engines, polish
  }

  struct Polish: Decodable {
    var prompts: [FailableDecodable<PolishPromptInfo>]?
  }

  struct History: Decodable { var enabled: Bool? }
  struct Transcription: Decodable { var provider: String? }
  struct Cleanup: Decodable { var enabled: Bool? }
  struct Engines: Decodable { var inKeyboardAllowed: Bool? }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    version = (try? container.decode(Int.self, forKey: .version)) ?? 0
    writtenAt = (try? container.decode(Int64.self, forKey: .writtenAt)) ?? 0
    language = (try? container.decode(String.self, forKey: .language)) ?? "auto"
    styles = (try? container.decode([String: String].self, forKey: .styles)) ?? [:]
    historyEnabled = (try? container.decode(History.self, forKey: .history))?.enabled ?? true
    transcriptionNeedsKey = (try? container.decode(Transcription.self, forKey: .transcription))?.provider != "custom"
    cleanupEnabled = (try? container.decode(Cleanup.self, forKey: .cleanup))?.enabled ?? true
    keyboard = (try? container.decode(Keyboard.self, forKey: .keyboard)) ?? Keyboard()
    inKeyboardCaptureAllowed = (try? container.decode(Engines.self, forKey: .engines))?.inKeyboardAllowed ?? true
    polishPrompts = ((try? container.decode(Polish.self, forKey: .polish))?.prompts ?? []).compactMap(\.value)
  }

  /// Reads the snapshot and keeps its raw JSON for the core bundle. `nil` until the app has
  /// written one, which means the app has not been set up yet.
  public static func load(from url: URL) -> (snapshot: KeyboardSnapshot, json: String)? {
    guard let data = try? Data(contentsOf: url),
          let snapshot = try? JSONDecoder().decode(KeyboardSnapshot.self, from: data),
          let json = String(data: data, encoding: .utf8)
    else { return nil }
    return (snapshot, json)
  }
}

/// Decodes one element of a list, or `nil` when it is malformed, so one bad entry never costs the rest.
struct FailableDecodable<Value: Decodable>: Decodable {
  let value: Value?

  init(from decoder: Decoder) throws {
    value = try? Value(from: decoder)
  }
}

/// Written by the keyboard so the app's setup screen can tell how far setup got.
public struct KeyboardStatus: Codable, Equatable {
  public var seenAt: Int64
  public var hasFullAccess: Bool
  /// The engine that last recorded successfully, if any.
  public var lastWorkingEngine: String?
  /// The last capture failure, in words, for the setup screen.
  public var lastProblem: String?

  public init(seenAt: Int64, hasFullAccess: Bool, lastWorkingEngine: String? = nil, lastProblem: String? = nil) {
    self.seenAt = seenAt
    self.hasFullAccess = hasFullAccess
    self.lastWorkingEngine = lastWorkingEngine
    self.lastProblem = lastProblem
  }
}
