import XCTest
@testable import UndertoneKit

final class EngineSelectorTests: XCTestCase {
  private func env(
    fullAccess: Bool = true,
    setUp: Bool = true,
    microphone: MicrophonePermission = .granted,
    key: Bool = true,
    inKeyboardAllowed: Bool = true,
    preference: KeyboardSnapshot.EnginePreference = .auto,
    sessionAlive: Bool = false,
    lastWorking: CaptureEngineKind? = nil,
    failed: Set<CaptureEngineKind> = []
  ) -> EngineEnvironment {
    EngineEnvironment(
      hasFullAccess: fullAccess, appSetUp: setUp, microphone: microphone, hasSpeechKey: key,
      inKeyboardAllowed: inKeyboardAllowed, preference: preference,
      sessionAlive: sessionAlive, lastWorking: lastWorking, failedRecently: failed
    )
  }

  func testDefaultOrderIsInKeyboardThenSessionThenApp() {
    XCTAssertEqual(EngineSelector.candidates(env()), [.inKeyboard, .session, .app])
  }

  func testSetupIssuesBlockDictation() {
    XCTAssertEqual(EngineSelector.setupIssue(env(fullAccess: false)), .noFullAccess)
    XCTAssertEqual(EngineSelector.candidates(env(fullAccess: false)), [])
    XCTAssertEqual(EngineSelector.setupIssue(env(setUp: false)), .appNotSetUp)
    XCTAssertEqual(EngineSelector.setupIssue(env(key: false)), .noSpeechKey)
    XCTAssertNil(EngineSelector.setupIssue(env(microphone: .undetermined)))
  }

  func testWithoutMicrophonePermissionOnlyTheAppCanRecord() {
    XCTAssertEqual(EngineSelector.candidates(env(microphone: .undetermined)), [.app])
    XCTAssertEqual(EngineSelector.candidates(env(microphone: .denied)), [.app])
  }

  func testLockdownModeIsDetectedByEngineAFailing() {
    // There is no API for Lockdown Mode; engine A failing to start is the signal. It is skipped
    // while the keyboard stays up, and what worked instead leads the next time it appears.
    XCTAssertEqual(EngineSelector.candidates(env(failed: [.inKeyboard])), [.session, .app])
    XCTAssertEqual(EngineSelector.candidates(env(lastWorking: .session)), [.session, .inKeyboard, .app])
  }

  func testEngineACanBeSwitchedOffByConfiguration() {
    XCTAssertEqual(EngineSelector.candidates(env(inKeyboardAllowed: false)), [.session, .app])
    XCTAssertEqual(EngineSelector.candidates(env(inKeyboardAllowed: false, preference: .inKeyboard)), [.app])
  }

  func testForcedEnginesKeepTheAppAsLastResort() {
    XCTAssertEqual(EngineSelector.candidates(env(preference: .inKeyboard)), [.inKeyboard, .app])
    XCTAssertEqual(EngineSelector.candidates(env(preference: .session)), [.session, .app])
    XCTAssertEqual(EngineSelector.candidates(env(preference: .app)), [.app])
  }

  func testRunningSessionGoesFirst() {
    XCTAssertEqual(EngineSelector.candidates(env(sessionAlive: true)), [.session, .inKeyboard, .app])
  }

  func testLastWorkingEngineGoesFirst() {
    XCTAssertEqual(EngineSelector.candidates(env(lastWorking: .session)), [.session, .inKeyboard, .app])
    // Engine C is the last resort, never promoted.
    XCTAssertEqual(EngineSelector.candidates(env(lastWorking: .app)), [.inKeyboard, .session, .app])
  }

  func testRecentFailuresAreSkipped() {
    XCTAssertEqual(EngineSelector.candidates(env(failed: [.inKeyboard])), [.session, .app])
    XCTAssertEqual(EngineSelector.candidates(env(failed: [.inKeyboard, .session, .app])), [.app])
  }
}
