import ExpoModulesCore
import UIKit
import UndertoneShared

/// Starts a session the moment the keyboard opens `undertone://keyboard/session`, natively and
/// before React Native has loaded, so recording begins about as fast as the app can open. The URL is also left for Expo Router, which shows the "swipe back to
/// your app" screen (src/app/keyboard/session.tsx).
public class UndertoneSessionAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
    guard Self.isSessionLink(url) else { return false }
    let host = SessionHost.shared
    host.start(minutes: Self.sessionMinutes()) { _ in
      // The command naming the dictation was written by the keyboard before it opened the app.
      host.handlePendingCommand()
    }
    return false
  }

  static func isSessionLink(_ url: URL) -> Bool {
    guard let expected = URL(string: SharedContract.Link.session) else { return false }
    return url.scheme == expected.scheme && url.host == expected.host && url.path == expected.path
  }

  /// The session length chosen in Settings → Keyboard, from the keyboard snapshot.
  static func sessionMinutes() -> Int? {
    guard let layout = SharedEnvironment.layout(), let loaded = KeyboardSnapshot.load(from: layout.snapshot) else { return 15 }
    return loaded.snapshot.keyboard.sessionMinutes
  }
}
