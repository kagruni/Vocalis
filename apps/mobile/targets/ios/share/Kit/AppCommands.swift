// Copied from native/UndertoneKit/Sources/UndertoneKit/AppCommands.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Stop and Cancel from outside the app's JavaScript: the Live Activity's buttons and the
/// "Stop recording" shortcut (App Intents, which run in the app's process). The intent leaves the
/// command in the App Group container and posts a Darwin notification; whoever records hears it —
/// the in-app dictation (undertone-activity, which tells JavaScript) or the keyboard session
/// (undertone-session). A command is only acted on for a short while, so a stale one never stops
/// a later recording.
public struct AppCommand: Codable, Equatable {
  public enum Action: String, Codable, Equatable {
    case stop, cancel
  }

  public var action: Action
  /// `dictation` (in-app dictation), `session` (the keyboard's background session), or `any`
  /// (whichever is recording: the "Stop recording" shortcut).
  public var kind: String
  /// Epoch milliseconds.
  public var at: Int64

  public init(action: Action, kind: String, at: Int64) {
    self.action = action
    self.kind = kind
    self.at = at
  }

  /// Commands older than this are ignored.
  public static let lifetimeMs: Int64 = 30_000

  public func isFresh(now: Int64) -> Bool {
    now - at >= -1_000 && now - at < Self.lifetimeMs
  }
}

public enum AppCommands {
  /// Relative to the App Group container.
  public static let file = "app/command.json"
  public static let notification = "com.undertone.mobile.app.command"
  public static let dictation = "dictation"
  public static let session = "session"
  public static let any = "any"

  /// Which recorder a command of [kind] is for. `any` (the "Stop recording" shortcut) is decided
  /// here, once, so the in-app dictation and the keyboard session (which both listen) never both
  /// think it is theirs: the keyboard session when one is running, otherwise the in-app
  /// dictation.
  public static func resolve(kind: String, layout: ContainerLayout, now: Int64) -> String {
    guard kind == any else { return kind }
    let sessionAlive = SessionMailbox(layout: layout).state()?.isAlive(now: now) ?? false
    return sessionAlive ? session : dictation
  }

  /// Leaves [command] for the recorder of its kind (`any` resolved) and wakes it.
  public static func send(_ command: AppCommand, layout: ContainerLayout, now: Int64 = epochMilliseconds()) throws {
    var resolved = command
    resolved.kind = resolve(kind: command.kind, layout: layout, now: now)
    try AtomicFile.writeJSON(resolved, to: layout.url(file))
    DarwinNotifications.post(notification)
  }

  /// The waiting command for [kind], removed once read; `nil` when there is none, it is for the
  /// other kind, or it is stale (a stale one is removed too). A command left as `any` (by an
  /// older build) goes through `resolve` like a new one.
  public static func take(kind: String, layout: ContainerLayout, now: Int64, fileManager: FileManager = .default) -> AppCommand? {
    let url = layout.url(file)
    guard let command = AtomicFile.readJSON(AppCommand.self, from: url) else { return nil }
    guard command.isFresh(now: now) else {
      try? fileManager.removeItem(at: url)
      return nil
    }
    guard resolve(kind: command.kind, layout: layout, now: now) == kind else { return nil }
    try? fileManager.removeItem(at: url)
    return command
  }
}

/// A one-time token that marks a deep link as opened by Undertone's own App Intents (Shortcuts,
/// Siri, the Action button, Control Center, the widgets' buttons), so the app may act on it at
/// once: start recording, send the clipboard to the model. Any app can open
/// `undertone://dictate`; only Undertone's intents can write to the App Group container, so they
/// leave a token there and add it to the link (`launch=…`). The app consumes it once
/// (undertone-activity's `consumeLaunchToken`); a link without the current token asks first.
public struct LaunchToken: Codable, Equatable {
  public var token: String
  /// Epoch milliseconds.
  public var at: Int64

  public init(token: String, at: Int64) {
    self.token = token
    self.at = at
  }
}

public enum LaunchTokens {
  /// Relative to the App Group container.
  public static let file = "app/launch-token.json"
  /// Long enough for a cold start of the app.
  public static let lifetimeMs: Int64 = 120_000
  public static let queryName = "launch"

  /// Leaves a new token (replacing any earlier one) and returns it.
  @discardableResult
  public static func mint(layout: ContainerLayout, now: Int64, token: String = UUID().uuidString) throws -> String {
    try AtomicFile.writeJSON(LaunchToken(token: token, at: now), to: layout.url(file))
    return token
  }

  /// True once for the token last minted, while it is fresh; it is removed then. A different or
  /// empty token leaves the stored one alone (a stale one is removed).
  public static func consume(_ token: String, layout: ContainerLayout, now: Int64, fileManager: FileManager = .default) -> Bool {
    let url = layout.url(file)
    guard let stored = AtomicFile.readJSON(LaunchToken.self, from: url) else { return false }
    guard now - stored.at >= -1_000, now - stored.at < lifetimeMs else {
      try? fileManager.removeItem(at: url)
      return false
    }
    guard !token.isEmpty, stored.token == token else { return false }
    try? fileManager.removeItem(at: url)
    return true
  }

  /// [link] with `launch=<token>` added to its query.
  public static func link(_ link: URL, token: String) -> URL {
    guard var components = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return link }
    components.queryItems = (components.queryItems ?? []).filter { $0.name != queryName } + [URLQueryItem(name: queryName, value: token)]
    return components.url ?? link
  }
}
