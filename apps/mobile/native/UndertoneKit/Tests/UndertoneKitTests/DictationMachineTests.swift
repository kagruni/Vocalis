import XCTest
@testable import UndertoneKit

final class DictationMachineTests: XCTestCase {
  private let audioURL = URL(fileURLWithPath: "/tmp/undertone-test.pcm")
  private func audio(ms: Int = 2_000, peak: Double = 0.2, interruption: String? = nil) -> CapturedAudio {
    CapturedAudio(file: audioURL, durationMs: ms, peakLevel: peak, interruption: interruption)
  }
  private let all: [CaptureEngineKind] = [.inKeyboard, .session, .app]

  /// Starts with a short press (hands-free) and the first engine running.
  private func recording(_ machine: inout DictationMachine, engine: CaptureEngineKind = .inKeyboard) {
    _ = machine.handle(.micDown(at: 0, candidates: [engine, .app], dictationId: "d1"))
    _ = machine.handle(.micUp(at: 0.1))
    _ = machine.handle(.engineStarted(engine, at: 0.25))
  }

  func testTapStartsHandsFreeAndTapAgainFinishes() {
    var machine = DictationMachine()
    XCTAssertEqual(machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1")), [.startEngine(.inKeyboard, dictationId: "d1")])
    XCTAssertEqual(machine.phase, .starting(.inKeyboard))
    XCTAssertEqual(machine.handle(.micUp(at: 0.1)), [])
    XCTAssertTrue(machine.handsFree)
    XCTAssertEqual(machine.handle(.engineStarted(.inKeyboard, at: 0.3)), [.feedback(.start), .rememberWorkingEngine(.inKeyboard)])
    XCTAssertEqual(machine.phase, .recording(.inKeyboard))

    XCTAssertEqual(machine.handle(.micDown(at: 3, candidates: all, dictationId: "d2")), [])
    XCTAssertEqual(machine.handle(.micUp(at: 3.1)), [.stopEngine(.inKeyboard), .feedback(.stop)])
    XCTAssertEqual(machine.phase, .finishing(.inKeyboard))
    XCTAssertEqual(machine.dictationId, "d1")
  }

  func testHoldIsPushToTalk() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    _ = machine.handle(.engineStarted(.inKeyboard, at: 0.2))
    XCTAssertEqual(machine.handle(.micUp(at: 2)), [.stopEngine(.inKeyboard), .feedback(.stop)])
    XCTAssertFalse(machine.handsFree)
  }

  func testReleasingBeforeTheEngineStartsIsTooShort() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    XCTAssertEqual(machine.handle(.micUp(at: 1)), [.cancelEngine(.inKeyboard)])
    XCTAssertEqual(machine.phase, .notice("That was too short to transcribe."))
  }

  func testSuccessfulDictationInsertsAndRecords() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.level(0.5))
    XCTAssertEqual(machine.level, 0.5)
    _ = machine.handle(.partial("hello wor"))
    XCTAssertEqual(machine.partialText, "hello wor")
    _ = machine.handle(.finish)
    XCTAssertEqual(machine.handle(.captured(audio(), at: 5)), [.process(dictationId: "d1", audio: audio())])
    XCTAssertEqual(machine.phase, .processing)

    let result = ProcessedText(text: "Hello world.", rawText: "hello world", wordCount: 2, language: "en")
    let effects = machine.handle(.processed(result))
    XCTAssertEqual(effects, [
      .insert("Hello world."),
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .success(result))),
      .feedback(.success),
    ])
    XCTAssertEqual(machine.phase, .idle)
  }

  func testTooShortAndSilentRecordingsAreDropped() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    XCTAssertEqual(machine.handle(.captured(audio(ms: 120), at: 1)), [.discardAudio(audioURL)])
    XCTAssertEqual(machine.phase, .notice("That was too short to transcribe."))

    recording(&machine)
    _ = machine.handle(.finish)
    XCTAssertEqual(machine.handle(.captured(audio(peak: 0.001), at: 3)), [.discardAudio(audioURL)])
    XCTAssertEqual(machine.phase, .notice("Nothing was heard. Check that the microphone is not muted."))
  }

  func testEmptyTranscriptIsANotice() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    XCTAssertEqual(machine.handle(.processed(ProcessedText(text: " ", rawText: "", wordCount: 0))), [.discardAudio(audioURL)])
    XCTAssertEqual(machine.phase, .notice("No speech was recognised in that recording."))
  }

  func testInterruptionKeepsAndProcessesTheAudio() {
    var machine = DictationMachine()
    recording(&machine)
    let interrupted = audio(interruption: "A phone call ended the recording")
    XCTAssertEqual(machine.handle(.captured(interrupted, at: 4)), [.feedback(.stop), .process(dictationId: "d1", audio: interrupted)])
    XCTAssertEqual(machine.interruption, "A phone call ended the recording")
  }

  func testCapWarningAndFiveMinuteCap() {
    var machine = DictationMachine()
    recording(&machine)
    XCTAssertEqual(machine.handle(.tick(at: 100)), [])
    XCTAssertFalse(machine.nearCap)
    XCTAssertEqual(machine.handle(.tick(at: 0.25 + 270)), [])
    XCTAssertTrue(machine.nearCap)
    XCTAssertEqual(machine.handle(.tick(at: 0.25 + 300)), [.stopEngine(.inKeyboard), .feedback(.stop)])
    XCTAssertEqual(machine.phase, .finishing(.inKeyboard))
    XCTAssertEqual(machine.elapsedMs, 300_000)
  }

  func testFallsBackToTheNextEngine() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    XCTAssertEqual(
      machine.handle(.engineFailed(.inKeyboard, .unavailable("No WebKit microphone"))),
      [.noteEngineFailure(.inKeyboard, "No WebKit microphone"), .startEngine(.session, dictationId: "d1")]
    )
    XCTAssertEqual(machine.phase, .starting(.session))
    XCTAssertEqual(machine.handle(.engineWaitingForApp(.session, at: 1)), [])
    XCTAssertEqual(machine.phase, .waitingForApp(.session))
    XCTAssertEqual(machine.handle(.engineStarted(.session, at: 8)), [.feedback(.start), .rememberWorkingEngine(.session)])
    XCTAssertEqual(machine.phase, .recording(.session))
  }

  func testStartTimeoutMovesOn() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 10, candidates: all, dictationId: "d1"))
    XCTAssertEqual(machine.handle(.tick(at: 12)), [])
    XCTAssertEqual(
      machine.handle(.tick(at: 16.5)),
      [.noteEngineFailure(.inKeyboard, "It did not start in time"), .startEngine(.session, dictationId: "d1")]
    )
    // The next engine gets its own full timeout.
    XCTAssertEqual(machine.handle(.tick(at: 17)), [])
    XCTAssertEqual(machine.handle(.tick(at: 22)), [])
    XCTAssertEqual(machine.handle(.tick(at: 23.1)).last, .startEngine(.app, dictationId: "d1"))
  }

  func testSessionLaunchTimeout() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: [.session, .app], dictationId: "d1"))
    _ = machine.handle(.engineWaitingForApp(.session, at: 1))
    XCTAssertEqual(machine.handle(.tick(at: 30)), [])
    XCTAssertEqual(machine.handle(.tick(at: 62)).last, .startEngine(.app, dictationId: "d1"))
  }

  func testRunningOutOfEnginesFails() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: [.inKeyboard], dictationId: "d1"))
    XCTAssertEqual(machine.handle(.engineFailed(.inKeyboard, .unavailable("Nope"))), [.noteEngineFailure(.inKeyboard, "Nope"), .feedback(.error)])
    XCTAssertEqual(machine.phase, .failed(message: "Recording could not start. Nope.", canRetry: false))
  }

  func testMicrophoneBusyOffersRetryWithoutTryingOtherEngines() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    XCTAssertEqual(machine.handle(.engineFailed(.inKeyboard, .microphoneBusy)), [.feedback(.error)])
    XCTAssertEqual(machine.phase, .microphoneBusy)
    XCTAssertEqual(machine.handle(.retry(at: 5)), [.startEngine(.inKeyboard, dictationId: "d1")])
    XCTAssertTrue(machine.handsFree)
    _ = machine.handle(.engineFailed(.inKeyboard, .microphoneBusy))
    XCTAssertEqual(machine.handle(.dismiss), [])
    XCTAssertEqual(machine.phase, .idle)
  }

  func testMissingPermissionFallsToTheAppOrSetup() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    XCTAssertEqual(
      machine.handle(.engineFailed(.inKeyboard, .permissionDenied)),
      [.noteEngineFailure(.inKeyboard, "Microphone permission is missing"), .startEngine(.app, dictationId: "d1")]
    )
    var other = DictationMachine()
    _ = other.handle(.micDown(at: 0, candidates: [.inKeyboard], dictationId: "d1"))
    _ = other.handle(.engineFailed(.inKeyboard, .permissionDenied))
    XCTAssertEqual(other.phase, .setupNeeded(.noMicrophonePermission))
  }

  func testOfflineKeepsTheAudioForRetry() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    let offline = DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("There was no internet connection"))
    // Queued for History at once, so closing the keyboard now loses nothing.
    XCTAssertEqual(machine.handle(.processingFailed(.offline)), [.keepForRetry(offline), .feedback(.error)])
    XCTAssertEqual(machine.phase, .offline)
    XCTAssertEqual(machine.retainedAudio, audio())
    XCTAssertEqual(machine.liveDictationId, "d1")
    XCTAssertEqual(machine.handle(.retry(at: 10)), [.process(dictationId: "d1", audio: audio())])
    XCTAssertEqual(machine.phase, .processing)

    // A successful retry replaces the queued failure.
    let result = ProcessedText(text: "Hello.", rawText: "hello", wordCount: 1)
    XCTAssertEqual(machine.handle(.processed(result)), [
      .insert("Hello."),
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .success(result))),
      .feedback(.success),
    ])
    XCTAssertNil(machine.liveDictationId)
  }

  func testWithHistoryOffAFailureIsNotQueuedEarly() {
    var machine = DictationMachine()
    machine.historyEnabled = false
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    XCTAssertEqual(machine.handle(.processingFailed(.offline)), [.feedback(.error)])
  }

  func testCancellingARetryKeepsTheDictationInHistory() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    _ = machine.handle(.processingFailed(.provider("Rate limited")))
    _ = machine.handle(.retry(at: 10))
    XCTAssertEqual(machine.handle(.cancel), [
      .cancelProcessing(dictationId: "d1"),
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("Rate limited"))),
      .feedback(.cancel),
    ])
    XCTAssertEqual(machine.phase, .idle)
    XCTAssertNil(machine.liveDictationId)
  }

  func testARetryThatHearsNothingUpdatesTheQueuedFailure() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    _ = machine.handle(.processingFailed(.offline))
    _ = machine.handle(.retry(at: 10))
    XCTAssertEqual(machine.handle(.processed(ProcessedText(text: "", rawText: "", wordCount: 0))), [
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("No speech was recognised in that recording."))),
    ])
    XCTAssertEqual(machine.phase, .notice("No speech was recognised in that recording."))
  }

  func testDismissingAFailureSendsItToHistory() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    XCTAssertEqual(machine.handle(.processingFailed(.provider("The transcription service rejected the API key"))), [
      .keepForRetry(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("The transcription service rejected the API key"))),
      .feedback(.error),
    ])
    XCTAssertEqual(machine.phase, .failed(message: "The transcription service rejected the API key", canRetry: true))
    XCTAssertEqual(machine.handle(.dismiss), [
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("The transcription service rejected the API key"))),
    ])
    XCTAssertEqual(machine.phase, .idle)
    XCTAssertNil(machine.retainedAudio)
  }

  func testStartingAgainAfterAFailureKeepsTheFailedDictation() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    _ = machine.handle(.processingFailed(.offline))
    let effects = machine.handle(.micDown(at: 20, candidates: all, dictationId: "d2"))
    XCTAssertEqual(effects, [
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("There was no internet connection"))),
      .startEngine(.inKeyboard, dictationId: "d2"),
    ])
  }

  func testProcessingTimeoutGoesToHistory() {
    var machine = DictationMachine()
    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 10))
    XCTAssertEqual(machine.handle(.tick(at: 40)), [])
    let effects = machine.handle(.tick(at: 70.5))
    XCTAssertEqual(effects, [
      .cancelProcessing(dictationId: "d1"),
      .record(DictationOutcome(dictationId: "d1", engine: .inKeyboard, audio: audio(), result: .failure("Processing took longer than a minute"))),
      .feedback(.error),
    ])
    XCTAssertEqual(machine.phase, .failed(message: "Processing took longer than a minute. The dictation is saved in History, where you can retry it.", canRetry: false))
    // A late answer is ignored.
    XCTAssertEqual(machine.handle(.processed(ProcessedText(text: "Late", rawText: "late", wordCount: 1))), [])
  }

  func testCancelAtEachStage() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    XCTAssertEqual(machine.handle(.cancel), [.cancelEngine(.inKeyboard), .feedback(.cancel)])
    XCTAssertEqual(machine.phase, .idle)

    recording(&machine)
    XCTAssertEqual(machine.handle(.cancel), [.cancelEngine(.inKeyboard), .feedback(.cancel)])
    // Audio that arrives after cancelling is thrown away.
    XCTAssertEqual(machine.handle(.captured(audio(), at: 4)), [.discardAudio(audioURL)])

    recording(&machine)
    _ = machine.handle(.finish)
    _ = machine.handle(.captured(audio(), at: 3))
    XCTAssertEqual(machine.handle(.cancel), [.cancelProcessing(dictationId: "d1"), .discardAudio(audioURL), .feedback(.cancel)])
    XCTAssertEqual(machine.phase, .idle)
  }

  func testLateEngineStartIsStopped() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: all, dictationId: "d1"))
    _ = machine.handle(.cancel)
    XCTAssertEqual(machine.handle(.engineStarted(.inKeyboard, at: 1)), [.cancelEngine(.inKeyboard)])
  }

  func testEngineCHandoff() {
    var machine = DictationMachine()
    _ = machine.handle(.micDown(at: 0, candidates: [.app], dictationId: "d1"))
    _ = machine.handle(.engineWaitingForApp(.app, at: 0.1))
    XCTAssertEqual(machine.phase, .waitingForApp(.app))
    // No timeout while the user records in the app.
    XCTAssertEqual(machine.handle(.tick(at: 500)), [])
    _ = machine.handle(.handoffArrived("Text from the app."))
    XCTAssertEqual(machine.phase, .readyToInsert("Text from the app."))
    XCTAssertEqual(machine.handle(.insertHandoff), [.insert("Text from the app."), .feedback(.success)])
    XCTAssertEqual(machine.phase, .idle)
  }

  func testSetupChanges() {
    var machine = DictationMachine()
    _ = machine.handle(.setupChanged(.noFullAccess))
    XCTAssertEqual(machine.phase, .setupNeeded(.noFullAccess))
    _ = machine.handle(.setupChanged(nil))
    XCTAssertEqual(machine.phase, .idle)
    recording(&machine)
    _ = machine.handle(.setupChanged(.noSpeechKey))
    XCTAssertEqual(machine.phase, .recording(.inKeyboard))
  }

  func testNoCandidatesDoesNothing() {
    var machine = DictationMachine()
    XCTAssertEqual(machine.handle(.micDown(at: 0, candidates: [], dictationId: "d1")), [])
    XCTAssertEqual(machine.phase, .idle)
  }
}
