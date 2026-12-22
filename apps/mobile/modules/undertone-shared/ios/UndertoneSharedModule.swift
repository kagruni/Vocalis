import ExpoModulesCore
import Foundation

/// The app's side of what it shares with the keyboard: files in the App Group container, Darwin
/// notifications and API keys in the shared Keychain group. The contract (file names,
/// notification names) is in Kit/SharedContract.swift and src/lib/keyboard/contract.ts.
public class UndertoneSharedModule: Module {
  private var observations: [String: DarwinObservation] = [:]

  public func definition() -> ModuleDefinition {
    Name("UndertoneShared")

    Events("onNotification")

    OnCreate {
      // Temporary files of writes a crash interrupted, in either process. Old ones only, so a
      // write the keyboard is making right now is left alone.
      DispatchQueue.global(qos: .utility).async {
        guard let layout = SharedEnvironment.layout() else { return }
        for directory in layout.atomicWriteDirectories { AtomicFile.removeStaleTemporaryFiles(in: directory) }
      }
    }

    Function("containerPath") { () -> String? in
      SharedEnvironment.containerURL()?.path
    }

    Function("readText") { (relativePath: String) -> String? in
      guard let url = try Self.resolve(relativePath) else { return nil }
      return try? String(contentsOf: url, encoding: .utf8)
    }

    Function("readBytes") { (relativePath: String) -> Data? in
      guard let url = try Self.resolve(relativePath) else { return nil }
      return try? Data(contentsOf: url)
    }

    Function("writeText") { (relativePath: String, contents: String) in
      guard let url = try Self.resolve(relativePath) else { throw NoContainerException() }
      try AtomicFile.write(Data(contents.utf8), to: url)
    }

    Function("remove") { (relativePath: String) in
      guard let url = try Self.resolve(relativePath) else { return }
      if FileManager.default.fileExists(atPath: url.path) {
        try FileManager.default.removeItem(at: url)
      }
    }

    Function("list") { (relativePath: String) -> [[String: Any]] in
      guard let url = try Self.resolve(relativePath) else { return [] }
      let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey, .isRegularFileKey]
      let items = (try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: keys)) ?? []
      return items.compactMap { item -> [String: Any]? in
        let values = try? item.resourceValues(forKeys: Set(keys))
        guard values?.isRegularFile == true else { return nil }
        return [
          "name": item.lastPathComponent,
          "modifiedAt": (values?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000,
          "size": values?.fileSize ?? 0,
        ]
      }
    }

    Function("post") { (name: String) in
      DarwinNotifications.post(name)
    }

    Function("observe") { (names: [String]) in
      for name in names where self.observations[name] == nil {
        self.observations[name] = DarwinNotifications.shared.observe(name) { [weak self] in
          self?.sendEvent("onNotification", ["name": name])
        }
      }
    }

    Function("getSecret") { (account: String) -> String? in
      SharedKeychain.read(account: account)
    }

    Function("setSecret") { (account: String, value: String?) in
      try SharedKeychain.write(account: account, value: value)
    }

    OnDestroy {
      for observation in self.observations.values { observation.cancel() }
      self.observations.removeAll()
    }
  }

  /// A path inside the container, or `nil` without one. Absolute paths and `..` are refused, so
  /// JavaScript can never reach outside the container through this module.
  static func resolve(_ relativePath: String) throws -> URL? {
    let parts = relativePath.split(separator: "/", omittingEmptySubsequences: true)
    if relativePath.hasPrefix("/") || parts.isEmpty || parts.contains(where: { $0 == ".." || $0 == "." }) {
      throw InvalidPathException(relativePath)
    }
    guard let root = SharedEnvironment.containerURL() else { return nil }
    return root.appendingPathComponent(parts.joined(separator: "/"))
  }
}

final class NoContainerException: Exception {
  override var reason: String {
    "This build has no App Group container, so the keyboard cannot share data with the app"
  }
}

final class InvalidPathException: GenericException<String> {
  override var reason: String {
    "'\(param)' is not a path inside the shared container"
  }
}
