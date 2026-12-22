// Copied from native/UndertoneKit/Sources/UndertoneKit/NetworkErrors.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Telling "no connection" apart from other failures, for every target that talks to providers
/// (the keyboard's processor and core runtime, the share extension).
public enum NetworkErrors {
  /// The request failed because the phone is offline, rather than because the service refused it.
  public static func isOffline(_ error: Error) -> Bool {
    guard let code = (error as? URLError)?.code else { return false }
    switch code {
    case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff:
      return true
    default:
      return false
    }
  }
}
