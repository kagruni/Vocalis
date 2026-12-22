// Copied from native/UndertoneKit/Sources/UndertoneKit/SharedPlatform.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation
#if canImport(Security)
import Security
#endif

// The Apple-only half of what the app and keyboard share: the App Group container, the shared
// Keychain group and Darwin notifications. On other platforms (where only the unit tests run)
// these compile to stubs.

public enum SharedEnvironment {
  /// The App Group from Info.plist (`UndertoneAppGroup`), filled in from identity.js.
  public static var appGroup: String? {
    Bundle.main.object(forInfoDictionaryKey: SharedContract.InfoKey.appGroup) as? String
  }

  /// The App Group container, or `nil` when the build is not signed with the App Group (or, in
  /// the keyboard, when Full Access is off).
  public static func containerURL(fileManager: FileManager = .default) -> URL? {
    #if os(iOS) || os(macOS)
    guard let group = appGroup, !group.isEmpty else { return nil }
    return fileManager.containerURL(forSecurityApplicationGroupIdentifier: group)
    #else
    return nil
    #endif
  }

  public static func layout() -> ContainerLayout? {
    containerURL().map(ContainerLayout.init(root:))
  }
}

/// API keys in the Keychain group both targets list first in `keychain-access-groups`.
public enum SharedKeychain {
  public enum Failure: Error, Equatable {
    case status(Int32)
  }

  /// The access group from Info.plist (`UndertoneKeychainGroup`), whose `$(AppIdentifierPrefix)`
  /// Xcode replaces with the team ID. `nil` if it was not filled in (an unsigned build), in which
  /// case the default group, the first in the entitlements, is used.
  public static var accessGroup: String? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: SharedContract.InfoKey.keychainGroup) as? String,
          !group.isEmpty, !group.contains("$(")
    else { return nil }
    return group
  }

  #if canImport(Security)
  private static func query(account: String, group: String?) -> [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: SharedContract.Keychain.service,
      kSecAttrAccount as String: account,
    ]
    if let group { query[kSecAttrAccessGroup as String] = group }
    return query
  }
  #endif

  public static func read(account: String) -> String? {
    #if canImport(Security)
    var query = query(account: account, group: accessGroup)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    var status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecMissingEntitlement, accessGroup != nil {
      query.removeValue(forKey: kSecAttrAccessGroup as String)
      status = SecItemCopyMatching(query as CFDictionary, &item)
    }
    guard status == errSecSuccess, let data = item as? Data else { return nil }
    let value = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    return value?.isEmpty == false ? value : nil
    #else
    return nil
    #endif
  }

  /// Saves or, for `nil` or blank, deletes. Readable after the first unlock, never migrated.
  /// A save updates the existing item in place and adds one only if there is none, so a failed
  /// save never leaves the keyboard without the key it had.
  public static func write(account: String, value: String?) throws {
    #if canImport(Security)
    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    var group = accessGroup
    // An unsigned build has no access group to name; retry in the default group.
    func withGroupFallback(_ operation: (String?) -> OSStatus) -> OSStatus {
      let status = operation(group)
      guard status == errSecMissingEntitlement, group != nil else { return status }
      group = nil
      return operation(nil)
    }

    guard !trimmed.isEmpty else {
      let status = withGroupFallback { SecItemDelete(query(account: account, group: $0) as CFDictionary) }
      guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.status(status) }
      return
    }

    let data = Data(trimmed.utf8)
    var status = withGroupFallback { group in
      let changes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      ]
      return SecItemUpdate(query(account: account, group: group) as CFDictionary, changes as CFDictionary)
    }
    if status == errSecItemNotFound {
      status = withGroupFallback { group in
        var attributes = query(account: account, group: group)
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil)
      }
    }
    guard status == errSecSuccess else { throw Failure.status(status) }
    #endif
  }
}

/// Darwin notifications: the only signal that crosses from the keyboard to the app and back.
/// They carry no data; the matching file in the container does.
public final class DarwinNotifications {
  public static let shared = DarwinNotifications()

  private var handlers: [String: [UUID: () -> Void]] = [:]
  private let lock = NSLock()

  public static func post(_ name: String) {
    #if os(iOS) || os(macOS)
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName(name as CFString),
      nil, nil, true
    )
    #endif
  }

  /// Calls `handler` on the main queue whenever `name` is posted, until the token is cancelled.
  public func observe(_ name: String, handler: @escaping () -> Void) -> DarwinObservation {
    let id = UUID()
    lock.lock()
    let first = handlers[name] == nil
    handlers[name, default: [:]][id] = handler
    lock.unlock()
    #if os(iOS) || os(macOS)
    if first {
      let observer = Unmanaged.passUnretained(self).toOpaque()
      CFNotificationCenterAddObserver(
        CFNotificationCenterGetDarwinNotifyCenter(),
        observer,
        { _, observer, name, _, _ in
          guard let observer, let name else { return }
          let center = Unmanaged<DarwinNotifications>.fromOpaque(observer).takeUnretainedValue()
          center.deliver(name.rawValue as String)
        },
        name as CFString,
        nil,
        .deliverImmediately
      )
    }
    #endif
    return DarwinObservation { [weak self] in self?.remove(name, id) }
  }

  private func remove(_ name: String, _ id: UUID) {
    lock.lock()
    handlers[name]?.removeValue(forKey: id)
    let empty = handlers[name]?.isEmpty ?? true
    if empty { handlers.removeValue(forKey: name) }
    lock.unlock()
    #if os(iOS) || os(macOS)
    if empty {
      CFNotificationCenterRemoveObserver(
        CFNotificationCenterGetDarwinNotifyCenter(),
        Unmanaged.passUnretained(self).toOpaque(),
        CFNotificationName(name as CFString),
        nil
      )
    }
    #endif
  }

  /// Also used by tests to simulate a notification.
  public func deliver(_ name: String) {
    lock.lock()
    let callbacks = Array((handlers[name] ?? [:]).values)
    lock.unlock()
    DispatchQueue.main.async {
      for callback in callbacks { callback() }
    }
  }
}

/// Stops a Darwin observation when cancelled or released.
public final class DarwinObservation {
  private var cancelHandler: (() -> Void)?

  init(cancel: @escaping () -> Void) {
    cancelHandler = cancel
  }

  public func cancel() {
    cancelHandler?()
    cancelHandler = nil
  }

  deinit {
    cancel()
  }
}
