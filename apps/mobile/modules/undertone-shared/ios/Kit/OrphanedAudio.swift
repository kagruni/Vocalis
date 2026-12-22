// Copied from native/UndertoneKit/Sources/UndertoneKit/OrphanedAudio.swift by scripts/sync-native-kit.mjs.
// Edit the original, then run `npm run sync-kit`.
import Foundation

/// Audio left behind when iOS closed the keyboard in the middle of a dictation: a recording cut
/// off in `keyboard/capture` (engine A), one the session finished in `session/audio` (engine B)
/// that nobody picked up, or audio kept for Retry. Nothing else would ever delete these files.
/// The keyboard runs this each time it appears, and turns every such file into a failed entry in
/// the pending queue, so it reaches History, where it can be retried. With history off the audio
/// is deleted instead, as failed dictations are in the app.
public enum OrphanedAudio {
  /// A file touched more recently than this may still be written by an engine.
  public static let minimumAge: TimeInterval = 30
  public static let message = "The keyboard was closed before this dictation was written"

  public struct Source: Equatable {
    public var directory: URL
    public var engine: CaptureEngineKind

    public init(directory: URL, engine: CaptureEngineKind) {
      self.directory = directory
      self.engine = engine
    }
  }

  public static func sources(_ layout: ContainerLayout) -> [Source] {
    [Source(directory: layout.capture, engine: .inKeyboard), Source(directory: layout.sessionAudio, engine: .session)]
  }

  /// Queues or deletes what no live dictation owns. `live` holds the ids of dictations still
  /// recording, processing or waiting for Retry. Returns the ids added to the queue.
  @discardableResult
  public static func sweep(
    sources: [Source],
    queue: PendingQueue,
    live: Set<String>,
    historyEnabled: Bool,
    category: String,
    now: Date = Date(),
    fileManager: FileManager = .default
  ) -> [String] {
    var queued: [String] = []
    for source in sources {
      let names = (try? fileManager.contentsOfDirectory(atPath: source.directory.path)) ?? []
      for name in names.sorted() where !name.hasPrefix(".") {
        let url = source.directory.appendingPathComponent(name)
        guard let modified = modificationDate(of: url, fileManager: fileManager),
              now.timeIntervalSince(modified) >= minimumAge
        else { continue }
        // `<id>.pcm`, or `<id>.<attempt>.upload` from the processor.
        let id = String(name.prefix { $0 != "." })
        if live.contains(id) { continue }
        guard name.hasSuffix(".pcm"), name == "\(id).pcm", PendingQueue.isSafeId(id) else {
          if name.hasSuffix(".upload") || name.hasSuffix(".pcm") { try? fileManager.removeItem(at: url) }
          continue
        }
        let bytes = ((try? fileManager.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.intValue ?? 0
        let durationMs = PCMFormat.durationMs(byteCount: bytes)
        // Already queued (a failure kept for Retry carries its own copy), too short to hold
        // anything, or not to be kept at all.
        if !historyEnabled || durationMs < DictationMachine.minimumDurationMs || queue.contains(id: id) {
          try? fileManager.removeItem(at: url)
          continue
        }
        let entry = PendingEntry(
          id: id, createdAt: epochMilliseconds(modified) - Int64(durationMs), rawText: "", text: "",
          durationMs: durationMs, wordCount: 0, language: nil, status: .error, warning: message,
          engine: source.engine.rawValue, category: category
        )
        // On failure (a full disk) the file stays for the next sweep.
        if (try? queue.write(entry, audio: url)) != nil { queued.append(id) }
      }
    }
    return queued
  }
}
