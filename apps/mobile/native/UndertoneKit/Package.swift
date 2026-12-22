// swift-tools-version:5.9
// The keyboard's and the app's shared, UI-free Swift: the App Group contract, the pending queue,
// the engine-B session protocol, engine selection and the keyboard's dictation state machine.
// Foundation only, so `swift test` runs it on macOS and on Linux. The same sources are copied
// into the keyboard target (targets/ios/keyboard/Kit) and the undertone-shared module
// (modules/undertone-shared/ios/Kit) by scripts/sync-native-kit.mjs; a unit test keeps the copies
// identical.
import PackageDescription

let package = Package(
  name: "UndertoneKit",
  products: [.library(name: "UndertoneKit", targets: ["UndertoneKit"])],
  targets: [
    .target(name: "UndertoneKit", path: "Sources/UndertoneKit"),
    .testTarget(name: "UndertoneKitTests", dependencies: ["UndertoneKit"], path: "Tests/UndertoneKitTests"),
  ]
)
