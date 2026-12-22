// Vocalis's optional macOS helper.
//
// The cross-platform key hook cannot see the Fn (globe) key, and nothing in Electron can read
// the text field another app has focused. This small process does both and talks to the app
// over stdio, one JSON object per line:
//
//   helper → app   {"event":"ready"}
//                  {"event":"key","code":"Fn","down":true}
//                  {"id":7,"result":{"app":"Mail","bundleId":"com.apple.mail","textBeforeCursor":"Hi Sam, "}}
//                  {"id":8,"result":{"app":"WhatsApp","title":"Sam","messages":["see you at 8","ok!"]}}
//                  {"id":9,"result":{"processes":[{"pid":812,"bundleId":"us.zoom.xos","name":"zoom.us"}],"inUse":true,"frontmost":{…}}}
//                  {"id":10,"result":{"windows":[{"pid":640,"bundleId":"com.google.Chrome","name":"Google Chrome","title":"Meet – abc-defg-hij","url":"meet.google.com/abc-defg-hij"}]}}
//                  {"id":11,"result":{"watching":true}}
//                  {"id":13,"result":true}
//                  {"id":14,"result":{"device":"BuiltInSpeakerDevice","method":"mute","elements":[0]}}   (or null: nothing changed)
//                  {"id":15,"result":true}
//                  {"event":"speakers","speaking":["Ada Lovelace"],"self":"Grace Hopper"}   (every 500 ms while watching)
//                  {"event":"fullScreen","fullScreen":true,"displays":[{"x":0,"y":0,"width":1728,"height":1117}]}
//                      (at launch, then whenever the set of displays showing a full-screen app changes)
//   app → helper   {"id":7,"cmd":"context"}
//                  {"id":8,"cmd":"conversation","limit":12}
//                  {"id":9,"cmd":"micHolders"}
//                  {"id":10,"cmd":"callWindows","bundleIds":["us.zoom.xos","com.google.Chrome"]}
//                  {"id":11,"cmd":"speakers.watch","bundleIds":["com.google.Chrome"],"host":"meet.google.com",
//                   "speakingClasses":["…"],"tileClasses":["…"],"nameClasses":["…"],"nameAttributes":["AXDescription"],"selfMarkers":["(You)"]}
//                  {"id":12,"cmd":"speakers.unwatch"}
//                  {"id":13,"cmd":"pasteboard.writeTransient","text":"Dictated words"}
//                  {"id":14,"cmd":"output.quiet"}
//                  {"id":15,"cmd":"output.restore"}   (or with "quieted": an earlier output.quiet result, after a crash)
//
// It needs the Accessibility permission, which it inherits from the app that launches it.

import AppKit
import ApplicationServices
import CoreAudio
import Foundation

// MARK: Output

let outputLock = NSLock()

func send(_ message: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
    outputLock.lock()
    defer { outputLock.unlock() }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
}

// MARK: Fn key

/// `kVK_Function`: the key code reported in a flags-changed event when Fn itself moves.
let fnKeyCode: Int64 = 63

final class KeyWatcher {
    var tap: CFMachPort?
    var fnDown = false
}

func handleEvent(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    guard let userInfo = userInfo else { return Unmanaged.passUnretained(event) }
    let watcher = Unmanaged<KeyWatcher>.fromOpaque(userInfo).takeUnretainedValue()

    // The system switches a tap off if it is slow or the user types a password; switch it back on.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = watcher.tap { CGEvent.tapEnable(tap: tap, enable: true) }
        return Unmanaged.passUnretained(event)
    }

    if type == .flagsChanged, event.getIntegerValueField(.keyboardEventKeycode) == fnKeyCode {
        let down = event.flags.contains(.maskSecondaryFn)
        if down != watcher.fnDown {
            watcher.fnDown = down
            send(["event": "key", "code": "Fn", "down": down])
        }
    }
    // Observe only: every event continues on to its destination unchanged.
    return Unmanaged.passUnretained(event)
}

let watcher = KeyWatcher()
watcher.tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .defaultTap,
    eventsOfInterest: CGEventMask(1 << CGEventType.flagsChanged.rawValue),
    callback: handleEvent,
    userInfo: Unmanaged.passUnretained(watcher).toOpaque()
)

guard let tap = watcher.tap else {
    FileHandle.standardError.write("could not watch the keyboard; is Accessibility allowed?\n".data(using: .utf8)!)
    exit(1)
}
CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0), .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)

// MARK: Focused text

/// How much text before the cursor is worth sending: enough to continue a sentence from.
let precedingLimit = 600

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func currentContext() -> [String: Any] {
    var context: [String: Any] = [:]
    guard let app = NSWorkspace.shared.frontmostApplication else { return context }
    context["app"] = app.localizedName ?? ""
    context["bundleId"] = app.bundleIdentifier ?? ""

    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    // Never let an unresponsive app hold up a dictation.
    AXUIElementSetMessagingTimeout(appElement, 0.2)
    guard let focused = attribute(appElement, kAXFocusedUIElementAttribute as String) else { return context }
    let element = focused as! AXUIElement

    // Leave password fields alone.
    if let subrole = attribute(element, kAXSubroleAttribute as String) as? String,
       subrole == (kAXSecureTextFieldSubrole as String) {
        return context
    }
    guard let text = attribute(element, kAXValueAttribute as String) as? String,
          let rangeValue = attribute(element, kAXSelectedTextRangeAttribute as String) else { return context }

    var selection = CFRange()
    guard AXValueGetValue(rangeValue as! AXValue, .cfRange, &selection) else { return context }

    // Accessibility ranges count UTF-16 units, as NSString does.
    let units = text as NSString
    let cursor = min(max(selection.location, 0), units.length)
    let start = max(0, cursor - precedingLimit)
    context["textBeforeCursor"] = units.substring(with: NSRange(location: start, length: cursor - start))
    return context
}

// MARK: Conversation

/// Chat apps whose open conversation may be read for style detection. Nothing else is read.
let chatApps: Set<String> = ["com.apple.MobileSMS", "net.whatsapp.WhatsApp", "desktop.WhatsApp"]

/// Accessibility labels that mark a message as one the user sent, matched at the start of the
/// label, lower-cased. Kept as data: these apps change their labels between versions.
let sentMarkers = ["your imessage", "your message", "your sms", "you:", "you said", "message from you", "sent message"]

/// Delivery states some apps append to a message's label.
let statusWords: Set<String> = ["read", "delivered", "sent", "edited", "seen"]

/// Bounds on reading a conversation, so a huge or unresponsive chat cannot stall a dictation.
/// The app waits 600 ms for the answer; the walk stops after `conversationBudget` either way.
let conversationBudget: TimeInterval = 0.4
let maxVisited = 2500
let maxDepth = 40
/// How long one element may take to answer. Set on every element asked, since an element
/// does not take its application's timeout.
let elementTimeout: Float = 0.1

/// A walk through the accessibility tree that stops at its deadline or element count.
final class Walk {
    let deadline = Date().addingTimeInterval(conversationBudget)
    var visited = 0

    var over: Bool { visited >= maxVisited || Date() >= deadline }

    /// Counts the element and caps how long it may keep the walk waiting.
    func visit(_ element: AXUIElement) {
        visited += 1
        AXUIElementSetMessagingTimeout(element, elementTimeout)
    }
}

struct TextItem {
    let text: String
    let y: Double
    let sent: Bool
    /// Found through a sent marker rather than by position.
    let fromLabel: Bool
}

func frame(of element: AXUIElement) -> CGRect? {
    guard let positionValue = attribute(element, kAXPositionAttribute as String),
          let sizeValue = attribute(element, kAXSizeAttribute as String) else { return nil }
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(positionValue as! AXValue, .cgPoint, &origin),
          AXValueGetValue(sizeValue as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: origin, size: size)
}

func children(of element: AXUIElement) -> [AXUIElement] {
    attribute(element, kAXChildrenAttribute as String) as? [AXUIElement] ?? []
}

/// The text after a sent marker: "Your iMessage, see you at 8, 9:41 PM" gives "see you at 8".
func sentText(fromLabel label: String) -> String? {
    let lower = label.lowercased()
    guard let marker = sentMarkers.first(where: { lower.hasPrefix($0) }) else { return nil }
    var rest = String(label.dropFirst(marker.count)).trimmingCharacters(in: .whitespaces)
    if rest.hasPrefix(",") { rest = String(rest.dropFirst()).trimmingCharacters(in: .whitespaces) }
    // Trailing ", 9:41 PM" or ", Read" parts are the app's own annotations, not the message.
    while let comma = rest.range(of: ", ", options: .backwards) {
        let tail = rest[comma.upperBound...].trimmingCharacters(in: .whitespaces).lowercased()
        let isTime = tail.range(of: "^[0-9]{1,2}[:.][0-9]{2}", options: .regularExpression) != nil
        guard isTime || statusWords.contains(tail) else { break }
        rest = String(rest[..<comma.lowerBound])
    }
    return rest.isEmpty ? nil : rest
}

/// Words that make up the times, dates and delivery notes a transcript shows between messages.
let timestampWords = "today|yesterday|now|just|at|am|pm|"
    + "mon(day)?|tue(s|sday)?|wed(nesday)?|thu(rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?|"
    + "jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?|"
    + "read|delivered|sent|edited|seen|imessage|sms|text message|encrypted"

/// Whether a piece of text is a time, a date or a delivery note rather than a message:
/// "9:41 PM", "Yesterday", "Today 10:02", "Read 9:41", "12/03/2026".
func looksLikeTimestamp(_ text: String) -> Bool {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 40 else { return false }
    let rest = trimmed
        .replacingOccurrences(of: "\\b(\(timestampWords))\\b", with: "", options: [.regularExpression, .caseInsensitive])
        .replacingOccurrences(of: "[0-9\\s:.,/\\-–·]", with: "", options: .regularExpression)
    return rest.isEmpty
}

/// The scroll area that holds the conversation: the largest one in the window that is wide and
/// tall enough to be a transcript. The chat list beside it is narrower and the field being typed
/// in is far shorter. Does not look inside scroll areas, which keeps this walk short.
func conversationArea(in window: AXUIElement, windowFrame: CGRect, walk: Walk) -> (AXUIElement, CGRect)? {
    var best: (AXUIElement, CGRect)?
    var stack: [(AXUIElement, Int)] = [(window, 0)]
    while !walk.over, let next = stack.popLast() {
        let (element, depth) = next
        walk.visit(element)
        let role = attribute(element, kAXRoleAttribute as String) as? String ?? ""
        if role == (kAXScrollAreaRole as String) {
            if let box = frame(of: element),
               box.width >= windowFrame.width * 0.35, box.height >= windowFrame.height * 0.3,
               box.width * box.height > (best.map { $0.1.width * $0.1.height } ?? 0) {
                best = (element, box)
            }
            continue
        }
        if depth < maxDepth {
            for child in children(of: element).reversed() { stack.append((child, depth + 1)) }
        }
    }
    return best
}

/// Your own recent messages in the frontmost chat window, oldest first.
///
/// Where the app labels sent messages ("Your iMessage, …"), only those labels are trusted.
/// Otherwise a message counts as sent when it hugs the right edge of the conversation, as sent
/// bubbles do; that fallback only looks inside the conversation's scroll area and skips times and
/// delivery notes. Without labels or a conversation area, nothing is returned.
func currentConversation(limit: Int) -> [String: Any]? {
    guard let app = NSWorkspace.shared.frontmostApplication,
          let bundleId = app.bundleIdentifier, chatApps.contains(bundleId) else { return nil }
    let walk = Walk()
    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    walk.visit(appElement)
    guard let windowRef = attribute(appElement, kAXFocusedWindowAttribute as String) else { return nil }
    let window = windowRef as! AXUIElement
    walk.visit(window)
    guard let windowFrame = frame(of: window), windowFrame.width > 0 else { return nil }
    let title = attribute(window, kAXTitleAttribute as String) as? String ?? ""
    let focused = attribute(appElement, kAXFocusedUIElementAttribute as String)

    // Read the transcript only, when it can be found; else look through the window for labels.
    let area = conversationArea(in: window, windowFrame: windowFrame, walk: walk)
    let root = area?.0 ?? window
    let list = area?.1

    var items: [TextItem] = []
    var labelled = false
    var stack: [(AXUIElement, Int)] = [(root, 0)]
    while !walk.over, let next = stack.popLast() {
        let (element, depth) = next
        walk.visit(element)
        // The message being typed is not a sent message.
        if let focused = focused, CFEqual(focused, element) { continue }
        let role = attribute(element, kAXRoleAttribute as String) as? String ?? ""
        let label = attribute(element, kAXDescriptionAttribute as String) as? String ?? ""
        if let text = sentText(fromLabel: label), let box = frame(of: element) {
            labelled = true
            items.append(TextItem(text: text, y: Double(box.minY), sent: true, fromLabel: true))
            continue
        }
        if let list = list,
           role == (kAXStaticTextRole as String) || role == (kAXTextAreaRole as String),
           let value = attribute(element, kAXValueAttribute as String) as? String,
           !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           !looksLikeTimestamp(value),
           let box = frame(of: element) {
            let rightGap = list.maxX - box.maxX
            let leftGap = box.minX - list.minX
            items.append(TextItem(text: value, y: Double(box.minY), sent: rightGap < leftGap, fromLabel: false))
            continue
        }
        if depth < maxDepth {
            for child in children(of: element).reversed() { stack.append((child, depth + 1)) }
        }
    }

    // Where the app labels sent messages, trust only the labels.
    let sent = items.filter { $0.sent && (!labelled || $0.fromLabel) }
        .sorted { $0.y < $1.y }
        .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
    guard !sent.isEmpty else { return nil }
    let recent = Array(sent.suffix(max(1, min(limit, 50))))
    return ["app": app.localizedName ?? bundleId, "bundleId": bundleId, "title": title, "messages": recent]
}

// MARK: Calls

/// Reads one global property of a Core Audio object. `value` must be the property's own type.
func audioProperty<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ value: inout T) -> Bool {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(MemoryLayout<T>.size)
    return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr
}

/// The programs recording from an input right now, from Core Audio's per-process objects.
/// Only macOS 14.4 and later have them.
@available(macOS 14.4, *)
func inputProcesses() -> [[String: Any]]? {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyProcessObjectList,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr else { return nil }
    var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard !objects.isEmpty else { return [] }
    guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &objects) == noErr else { return nil }

    var processes: [[String: Any]] = []
    for object in objects.prefix(Int(size) / MemoryLayout<AudioObjectID>.size) {
        var running: UInt32 = 0
        guard audioProperty(object, kAudioProcessPropertyIsRunningInput, &running), running != 0 else { continue }
        var pid: pid_t = 0
        guard audioProperty(object, kAudioProcessPropertyPID, &pid), pid > 0 else { continue }
        var entry: [String: Any] = ["pid": Int(pid)]
        var bundle: Unmanaged<CFString>?
        if audioProperty(object, kAudioProcessPropertyBundleID, &bundle), let value = bundle?.takeRetainedValue() {
            let bundleId = value as String
            if !bundleId.isEmpty { entry["bundleId"] = bundleId }
        }
        if let app = NSRunningApplication(processIdentifier: pid) {
            entry["name"] = app.localizedName ?? ""
            if entry["bundleId"] == nil, let bundleId = app.bundleIdentifier { entry["bundleId"] = bundleId }
        }
        processes.append(entry)
    }
    return processes
}

/// Whether the default input device is in use by anything at all: the older systems' fallback.
func microphoneInUse() -> Bool? {
    var device = AudioObjectID(0)
    guard audioProperty(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice, &device),
          device != 0 else { return nil }
    var running: UInt32 = 0
    guard audioProperty(device, kAudioDevicePropertyDeviceIsRunningSomewhere, &running) else { return nil }
    return running != 0
}

func programInfo(_ app: NSRunningApplication) -> [String: Any] {
    ["pid": Int(app.processIdentifier), "bundleId": app.bundleIdentifier ?? "", "name": app.localizedName ?? ""]
}

func micHolders() -> [String: Any] {
    var result: [String: Any] = [:]
    if #available(macOS 14.4, *), let processes = inputProcesses() {
        result["processes"] = processes
        result["inUse"] = !processes.isEmpty
    } else {
        result["processes"] = NSNull()
        result["inUse"] = microphoneInUse().map { $0 as Any } ?? NSNull()
    }
    if let front = NSWorkspace.shared.frontmostApplication { result["frontmost"] = programInfo(front) }
    return result
}

/// Hosts whose pages are calls. Only addresses on these are reported; anything else stays here.
let callHosts = ["meet.google.com", "zoom.us", "zoom.com", "teams.microsoft.com", "teams.live.com", "webex.com", "whereby.com", "meet.jit.si"]

func callAddress(_ value: String) -> String? {
    let lower = value.lowercased()
    guard !lower.contains(" "), callHosts.contains(where: { lower.contains($0) }) else { return nil }
    return String(value.prefix(2000))
}

/// The call address shown in a browser window: the window's document, else a text field in its
/// toolbar (the address bar). The walk is bounded like the conversation reader's.
func windowAddress(_ window: AXUIElement) -> String? {
    if let document = attribute(window, kAXDocumentAttribute as String) as? String, let address = callAddress(document) {
        return address
    }
    let walk = Walk()
    var stack: [(AXUIElement, Int)] = [(window, 0)]
    while !walk.over, let next = stack.popLast() {
        let (element, depth) = next
        walk.visit(element)
        let role = attribute(element, kAXRoleAttribute as String) as? String ?? ""
        // The page's own content is never read: only the window's chrome.
        if role == "AXWebArea" { continue }
        if role == (kAXTextFieldRole as String) || role == (kAXComboBoxRole as String),
           let value = attribute(element, kAXValueAttribute as String) as? String,
           let address = callAddress(value) {
            return address
        }
        if depth < 12 {
            for child in children(of: element).reversed() { stack.append((child, depth + 1)) }
        }
    }
    return nil
}

let browserBundles: Set<String> = [
    "com.google.Chrome", "org.chromium.Chromium", "company.thebrowser.Browser", "com.microsoft.edgemac",
    "com.brave.Browser", "org.mozilla.firefox", "com.apple.Safari", "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
]

/// Window titles of the given apps, and for browsers the call address in their front window.
func callWindows(bundleIds: Set<String>) -> [String: Any] {
    var windows: [[String: Any]] = []
    for app in NSWorkspace.shared.runningApplications {
        guard let bundleId = app.bundleIdentifier, bundleIds.contains(bundleId) else { continue }
        let appElement = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(appElement, elementTimeout)
        let list = attribute(appElement, kAXWindowsAttribute as String) as? [AXUIElement] ?? []
        let main = attribute(appElement, kAXMainWindowAttribute as String)
        for window in list.prefix(20) {
            AXUIElementSetMessagingTimeout(window, elementTimeout)
            var entry = programInfo(app)
            entry["title"] = attribute(window, kAXTitleAttribute as String) as? String ?? ""
            if browserBundles.contains(bundleId), let main = main, CFEqual(main, window), let address = windowAddress(window) {
                entry["url"] = address
            }
            windows.append(entry)
        }
    }
    return ["windows": windows]
}

// MARK: Live speaker names

/// Where to look for who is talking, as the app sent it. The app keeps these rules as data
/// (`SPEAKER_WATCH_RULES`), because meeting apps change their layout without notice.
struct SpeakerRule {
    let bundleIds: Set<String>
    let host: String?
    let speakingClasses: Set<String>
    let tileClasses: Set<String>
    let nameClasses: Set<String>
    let nameAttributes: [String]
    let selfMarkers: [String]

    init?(_ request: [String: Any]) {
        let list = { (key: String) -> [String] in (request[key] as? [String] ?? []).filter { !$0.isEmpty } }
        bundleIds = Set(list("bundleIds"))
        speakingClasses = Set(list("speakingClasses"))
        guard !bundleIds.isEmpty, !speakingClasses.isEmpty else { return nil }
        host = (request["host"] as? String).flatMap { $0.isEmpty ? nil : $0.lowercased() }
        tileClasses = Set(list("tileClasses"))
        nameClasses = Set(list("nameClasses"))
        let attributes = list("nameAttributes").filter { ["AXDescription", "AXTitle", "AXValue"].contains($0) }
        nameAttributes = attributes.isEmpty ? ["AXDescription", "AXTitle", "AXValue"] : attributes
        // Bracketed markers only ("(You)"): a bare word would match names such as "Youssef".
        selfMarkers = list("selfMarkers").filter { marker in
            let trimmed = marker.trimmingCharacters(in: .whitespaces)
            return trimmed.count >= 3
                && ((trimmed.hasPrefix("(") && trimmed.hasSuffix(")")) || (trimmed.hasPrefix("[") && trimmed.hasSuffix("]")))
        }
    }
}

/// The name without the user's marker when it ends with one ("Priya (You)" → "Priya"), else nil.
/// The marker must be the whole end of the name, after a space or on its own; the app's
/// `stripSelfMarker` does the same.
func selfName(in name: String, markers: [String]) -> String? {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    for marker in markers {
        let wanted = marker.trimmingCharacters(in: .whitespaces)
        guard !wanted.isEmpty,
              let range = trimmed.range(of: wanted, options: [.caseInsensitive, .anchored, .backwards]) else { continue }
        let rest = trimmed[trimmed.startIndex..<range.lowerBound]
        if rest.isEmpty || rest.last!.isWhitespace { return rest.trimmingCharacters(in: .whitespacesAndNewlines) }
    }
    return nil
}

/// Apps already asked to build their accessibility tree; asking again every half second is
/// wasted work. Only touched on `speakerQueue`.
var manualAccessibilityAsked = Set<pid_t>()

/// One look takes at most this long, so a slow app cannot pile looks up behind each other.
let speakerLookBudget: TimeInterval = 0.35
let speakerMaxVisited = 4000
let speakerMaxDepth = 60

/// A bounded walk for one look at a meeting window.
final class SpeakerWalk {
    let deadline = Date().addingTimeInterval(speakerLookBudget)
    var visited = 0
    var over: Bool { visited >= speakerMaxVisited || Date() >= deadline }
}

/// The CSS class names Chromium exposes for a page element.
func domClasses(_ element: AXUIElement) -> Set<String> {
    guard let list = attribute(element, "AXDOMClassList") as? [String] else { return [] }
    return Set(list)
}

func parent(of element: AXUIElement) -> AXUIElement? {
    guard let value = attribute(element, kAXParentAttribute as String) else { return nil }
    return (value as! AXUIElement)
}

/// The first non-empty text among the rule's name attributes, then any static text inside.
func nameText(in tile: AXUIElement, rule: SpeakerRule, walk: SpeakerWalk) -> String? {
    var stack: [(AXUIElement, Int)] = [(tile, 0)]
    var fallback: String?
    while !walk.over, let next = stack.popLast() {
        let (element, depth) = next
        walk.visited += 1
        AXUIElementSetMessagingTimeout(element, elementTimeout)
        let classes = domClasses(element)
        let wanted = rule.nameClasses.isEmpty || !classes.isDisjoint(with: rule.nameClasses)
        if wanted {
            for name in rule.nameAttributes {
                if let text = attribute(element, name) as? String {
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty && trimmed.count <= 80 { return trimmed }
                }
            }
            if fallback == nil, (attribute(element, kAXRoleAttribute as String) as? String) == (kAXStaticTextRole as String),
               let text = attribute(element, kAXValueAttribute as String) as? String {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty && trimmed.count <= 80 { fallback = trimmed }
            }
        }
        if depth < 12 {
            for child in children(of: element).reversed() { stack.append((child, depth + 1)) }
        }
    }
    return fallback
}

/// The participant tile a talking marker belongs to: the marker itself or its nearest ancestor
/// with one of the rule's tile classes.
func tile(for marker: AXUIElement, rule: SpeakerRule) -> AXUIElement {
    if rule.tileClasses.isEmpty { return marker }
    var current: AXUIElement? = marker
    for _ in 0..<10 {
        guard let element = current else { break }
        if !domClasses(element).isDisjoint(with: rule.tileClasses) { return element }
        current = parent(of: element)
    }
    return marker
}

/// Who the meeting app shows as talking right now.
func lookForSpeakers(rule: SpeakerRule) -> (speaking: [String], selfName: String?) {
    var speaking: [String] = []
    var mine: String?
    let walk = SpeakerWalk()
    for app in NSWorkspace.shared.runningApplications {
        guard let bundleId = app.bundleIdentifier, rule.bundleIds.contains(bundleId) else { continue }
        let appElement = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(appElement, elementTimeout)
        // Chromium only builds a page's accessibility tree once something asks for it;
        // `AXManualAccessibility` asks without the side effects of `AXEnhancedUserInterface`.
        // Once per process: a relaunched app has a new pid and is asked again.
        if !manualAccessibilityAsked.contains(app.processIdentifier) {
            let result = AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
            if result == .success { manualAccessibilityAsked.insert(app.processIdentifier) }
        }
        for window in (attribute(appElement, kAXWindowsAttribute as String) as? [AXUIElement] ?? []).prefix(10) {
            AXUIElementSetMessagingTimeout(window, elementTimeout)
            if let host = rule.host {
                let document = (attribute(window, kAXDocumentAttribute as String) as? String ?? "").lowercased()
                // Browsers: only the window showing the call page is read. A window that does not
                // say what it shows is read too; the talking markers are specific enough.
                if !document.isEmpty && !document.contains(host) { continue }
            }
            var stack: [(AXUIElement, Int)] = [(window, 0)]
            while !walk.over, let next = stack.popLast() {
                let (element, depth) = next
                walk.visited += 1
                AXUIElementSetMessagingTimeout(element, elementTimeout)
                if !domClasses(element).isDisjoint(with: rule.speakingClasses) {
                    let owner = tile(for: element, rule: rule)
                    if let name = nameText(in: owner, rule: rule, walk: walk) {
                        if let own = selfName(in: name, markers: rule.selfMarkers) {
                            if !own.isEmpty { mine = own }
                        } else if !speaking.contains(name) {
                            speaking.append(name)
                        }
                    }
                    continue
                }
                if depth < speakerMaxDepth {
                    for child in children(of: element).reversed() { stack.append((child, depth + 1)) }
                }
            }
        }
    }
    return (speaking, mine)
}

/// The running watch, if any. Looks run on their own queue every 500 ms.
let speakerQueue = DispatchQueue(label: "vocalis.speakers", qos: .utility)
var speakerTimer: DispatchSourceTimer?

func watchSpeakers(_ rule: SpeakerRule) {
    speakerQueue.sync {
        speakerTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: speakerQueue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(500), leeway: .milliseconds(100))
        timer.setEventHandler {
            let (speaking, selfName) = lookForSpeakers(rule: rule)
            send(["event": "speakers", "speaking": speaking, "self": selfName.map { $0 as Any } ?? NSNull()])
        }
        speakerTimer = timer
        timer.resume()
    }
}

func unwatchSpeakers() {
    speakerQueue.sync {
        speakerTimer?.cancel()
        speakerTimer = nil
    }
}

// MARK: Pasteboard

/// The nspasteboard.org markers clipboard managers honour: the contents are only passing through
/// (transient), private (concealed) and written by a program rather than copied by the user
/// (auto-generated), so history apps such as CopyClip leave them out.
let transientMarkers: [NSPasteboard.PasteboardType] = [
    NSPasteboard.PasteboardType("org.nspasteboard.TransientType"),
    NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"),
    NSPasteboard.PasteboardType("org.nspasteboard.AutoGeneratedType"),
]

/// Puts text on the general pasteboard for a paste the app is about to send, in one write that
/// carries the plain string together with the markers, so a clipboard manager never sees the text
/// without them.
func writeTransientText(_ text: String) -> Bool {
    let item = NSPasteboardItem()
    guard item.setString(text, forType: .string) else { return false }
    for marker in transientMarkers { item.setData(Data(), forType: marker) }
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    return pasteboard.writeObjects([item])
}

// MARK: Full-screen Spaces

/// How far below a display's top edge a full-screen window may start. On displays with a camera
/// housing, full-screen apps sit below it (at 33pt on a 14" MacBook Pro), and with "always show
/// the menu bar" they sit below the menu bar.
let fullScreenTopAllowance: CGFloat = 60

func activeDisplayBounds() -> [CGRect] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).map { CGDisplayBounds($0) }
}

/// Whether one app's windows fill a display the way a full-screen app does: edge to edge, down
/// to the very bottom where the Dock would otherwise be, and up to at most a menu bar's height
/// from the top. Some apps are one window; Chrome stacks several (its toolbar strips above the
/// page), so the full-width windows are joined top to bottom before checking.
func fillsDisplay(_ windows: [CGRect], _ display: CGRect) -> Bool {
    let slack: CGFloat = 1
    let fullWidth = windows
        .filter { abs($0.minX - display.minX) <= slack && abs($0.maxX - display.maxX) <= slack }
        .filter { $0.maxY > display.minY && $0.minY < display.maxY + slack }
        .sorted { $0.maxY > $1.maxY }
    // Start from a window touching the bottom edge and extend upwards through windows that
    // touch or overlap what is covered so far.
    guard let bottom = fullWidth.first, abs(bottom.maxY - display.maxY) <= slack else { return false }
    var top = bottom.minY
    var grew = true
    while grew {
        grew = false
        for window in fullWidth where window.minY < top && window.maxY >= top - slack {
            top = window.minY
            grew = true
        }
    }
    return top >= display.minY - slack && top <= display.minY + fullScreenTopAllowance
}

/// The bounds (top-left origin, as Electron's) of the displays showing a full-screen app now.
///
/// Read from the window server's list of on-screen windows rather than through Accessibility: it
/// works for every app, needs no permission for window frames, and sees each display's Space on
/// its own, where Accessibility only knows the frontmost app's focused window. A normal window
/// cannot reach the bottom edge past a visible Dock, so it only matches where the Dock is hidden
/// anyway, and the answer is the same.
func fullScreenDisplays() -> [CGRect] {
    windowState().fullScreen
}

/// How much of a window lies on any display, as a share of its area.
func shareOnDisplays(_ window: CGRect, _ displays: [CGRect]) -> CGFloat {
    let area = window.width * window.height
    guard area > 0 else { return 1 }
    let inside = displays.reduce(CGFloat(0)) { total, display in
        let overlap = window.intersection(display)
        return total + (overlap.isNull ? 0 : overlap.width * overlap.height)
    }
    return inside / area
}

/// The displays showing a full-screen app, and whether a desktop (Space) switch is animating
/// right now, from one read of the on-screen window list. While macOS slides from one Space to
/// the next, both Spaces' windows are on screen, pushed sideways off the displays; at rest every
/// app window sits (almost) entirely on a display. Stage Manager's strip pokes out a few points,
/// so only windows mostly off every display, and big enough to be a real window, count.
func windowState() -> (fullScreen: [CGRect], switching: Bool) {
    let displays = activeDisplayBounds()
    guard !displays.isEmpty,
          let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return ([], false) }
    let own = Int(getpid())
    var byApp: [Int: [CGRect]] = [:]
    var switching = false
    for info in list {
        // Layer 0 holds ordinary app windows; panels, menus, the Dock and overlays sit above it.
        guard (info[kCGWindowLayer as String] as? Int) == 0,
              (info[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let pid = info[kCGWindowOwnerPID as String] as? Int, pid != own,
              let raw = info[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary) else { continue }
        byApp[pid, default: []].append(bounds)
        if bounds.width * bounds.height >= 40_000, shareOnDisplays(bounds, displays) < 0.5 { switching = true }
    }
    let fullScreen = displays.filter { display in byApp.values.contains { fillsDisplay($0, display) } }
    return (fullScreen, switching)
}

/// What was last reported. Only touched on the main queue.
var reportedFullScreen: [CGRect]?

@discardableResult
func checkFullScreen(_ known: [CGRect]? = nil) -> [CGRect] {
    let now = known ?? fullScreenDisplays()
    if let last = reportedFullScreen, last == now { return now }
    reportedFullScreen = now
    let frames = now.map { ["x": Int($0.minX), "y": Int($0.minY), "width": Int($0.width), "height": Int($0.height)] }
    send(["event": "fullScreen", "fullScreen": !frames.isEmpty, "displays": frames])
    return now
}

/// Checks now and again as the switch settles: entering or leaving full screen animates for a
/// moment, during which both Spaces' windows can be on screen.
func checkFullScreenSoon() {
    checkFullScreen()
    for delay in [0.35, 0.9, 1.8] {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { checkFullScreen() }
    }
}

/// Counts settling runs, so a newer one stops an older one.
var spaceSwitch = 0
/// Whether the app has been told a switch started and not yet that it settled.
var switchAnnounced = false

/// A Space switch, seen either as its animation starting (the watcher below) or as macOS's
/// notice that it happened: tells the app at once, so it hides the pill rather than show it
/// jumping between heights, then samples the windows every 80ms until the animation is over and
/// the answer has held for 200ms (at least 300ms in, at most 1.5s), and says it has settled.
/// Changes in between are reported as usual, so the pill moves while it is hidden.
func spaceChanged() {
    spaceSwitch += 1
    let current = spaceSwitch
    if !switchAnnounced {
        switchAnnounced = true
        send(["event": "spaceSwitch", "phase": "start"])
    }
    let started = DispatchTime.now()
    var previous: [CGRect]? = nil
    var stableSince = DispatchTime.now()
    func sample() {
        guard current == spaceSwitch else { return }
        let state = windowState()
        let now = checkFullScreen(state.fullScreen)
        let at = DispatchTime.now()
        if previous != now || state.switching {
            previous = now
            stableSince = at
        }
        let elapsed = Double(at.uptimeNanoseconds - started.uptimeNanoseconds) / 1e9
        let stable = Double(at.uptimeNanoseconds - stableSince.uptimeNanoseconds) / 1e9
        if (elapsed >= 0.3 && stable >= 0.2) || elapsed >= 1.5 {
            switchAnnounced = false
            send(["event": "spaceSwitch", "phase": "settled"])
            // A late animation step is still caught, as before.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { checkFullScreen() }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { sample() }
    }
    sample()
}

/// Watches for a Space switch beginning, which macOS does not announce: about 12 window-list
/// reads a second (half a millisecond each). The notice that a switch happened comes as the
/// animation ends, too late to hide the pill before it is seen at the old height.
let switchWatcher = DispatchSource.makeTimerSource(queue: .main)
switchWatcher.schedule(deadline: .now() + 0.08, repeating: .milliseconds(80), leeway: .milliseconds(10))
switchWatcher.setEventHandler {
    if !switchAnnounced, windowState().switching { spaceChanged() }
}
switchWatcher.resume()

let workspaceEvents = NSWorkspace.shared.notificationCenter
workspaceEvents.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { _ in spaceChanged() }
for name in [
    NSWorkspace.didActivateApplicationNotification,
    NSWorkspace.didTerminateApplicationNotification,
    NSWorkspace.didHideApplicationNotification,
    NSWorkspace.didUnhideApplicationNotification,
] {
    workspaceEvents.addObserver(forName: name, object: nil, queue: .main) { _ in checkFullScreenSoon() }
}

/// A slow safety net for changes no notification announces (a display rearranged, an app that
/// sizes a window to the whole screen without a Space switch). One window-list read is cheap.
let fullScreenTimer = DispatchSource.makeTimerSource(queue: .main)
fullScreenTimer.schedule(deadline: .now() + 2, repeating: .seconds(2), leeway: .milliseconds(500))
fullScreenTimer.setEventHandler { checkFullScreen() }
fullScreenTimer.resume()

// MARK: Output

/// How the sound output was silenced while dictating, so it can be undone: the device (by UID,
/// which survives a reconnect), whether it was muted or turned down, and on which elements
/// (0 is the whole device, 1… single channels), with the volumes they had.
struct QuietedOutput {
    let device: String
    let method: String
    let elements: [UInt32]
    let volumes: [Float32]

    var report: [String: Any] {
        var result: [String: Any] = ["device": device, "method": method, "elements": elements.map { Int($0) }]
        if method == "volume" { result["volumes"] = volumes.map { Double($0) } }
        return result
    }

    init(device: String, method: String, elements: [UInt32], volumes: [Float32] = []) {
        self.device = device
        self.method = method
        self.elements = elements
        self.volumes = volumes
    }

    init?(_ report: [String: Any]) {
        guard let device = report["device"] as? String, !device.isEmpty,
              let method = report["method"] as? String, method == "mute" || method == "volume",
              let elements = (report["elements"] as? [Int])?.map({ UInt32(clamping: $0) }), !elements.isEmpty else { return nil }
        let volumes = (report["volumes"] as? [Double])?.map { Float32($0) } ?? []
        if method == "volume" && volumes.count != elements.count { return nil }
        self.init(device: device, method: method, elements: elements, volumes: volumes)
    }
}

/// What this helper silenced and has not given back yet. Guarded by `quietLock`: requests and
/// the shutdown handlers run on different queues.
var quieted: QuietedOutput?
let quietLock = NSLock()

func outputAddress(_ selector: AudioObjectPropertySelector, _ element: UInt32) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
}

/// Whether the output property exists on this element and can be changed.
func outputSettable(_ device: AudioObjectID, _ selector: AudioObjectPropertySelector, _ element: UInt32) -> Bool {
    var address = outputAddress(selector, element)
    guard AudioObjectHasProperty(device, &address) else { return false }
    var settable: DarwinBoolean = false
    return AudioObjectIsPropertySettable(device, &address, &settable) == noErr && settable.boolValue
}

func readOutput<T>(_ device: AudioObjectID, _ selector: AudioObjectPropertySelector, _ element: UInt32, _ value: inout T) -> Bool {
    var address = outputAddress(selector, element)
    var size = UInt32(MemoryLayout<T>.size)
    return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr
}

@discardableResult
func writeOutput<T>(_ device: AudioObjectID, _ selector: AudioObjectPropertySelector, _ element: UInt32, _ value: T) -> Bool {
    var address = outputAddress(selector, element)
    var copy = value
    return AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<T>.size), &copy) == noErr
}

/// The elements a property is set on: the whole device when it allows that, else the first two
/// channels (some devices only mute or turn down per channel).
func outputElements(_ device: AudioObjectID, _ selector: AudioObjectPropertySelector) -> [UInt32] {
    if outputSettable(device, selector, kAudioObjectPropertyElementMain) { return [kAudioObjectPropertyElementMain] }
    return [1, 2].filter { outputSettable(device, selector, $0) }
}

func deviceUID(_ device: AudioObjectID) -> String? {
    var uid: Unmanaged<CFString>?
    guard audioProperty(device, kAudioDevicePropertyDeviceUID, &uid), let value = uid?.takeRetainedValue() else { return nil }
    let text = value as String
    return text.isEmpty ? nil : text
}

func device(withUID uid: String) -> AudioObjectID? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyTranslateUIDToDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var cfUID = uid as CFString
    var device = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = withUnsafeMutablePointer(to: &cfUID) { pointer in
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, UInt32(MemoryLayout<CFString>.size), pointer, &size, &device)
    }
    return status == noErr && device != 0 ? device : nil
}

/// Silences the default output device: mutes it, or turns it all the way down when it cannot be
/// muted. Returns what was changed, or nil when nothing was: it was already silent, it can be
/// neither muted nor turned down, or this helper has it silenced already (then that is returned).
func quietOutput() -> QuietedOutput? {
    quietLock.lock()
    defer { quietLock.unlock() }
    if let current = quieted { return current }
    var device = AudioObjectID(0)
    guard audioProperty(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, &device),
          device != 0, let uid = deviceUID(device) else { return nil }

    let muteElements = outputElements(device, kAudioDevicePropertyMute)
    if !muteElements.isEmpty {
        // Muted already (by the user): leave it, and leave it to them to unmute.
        let audible = muteElements.filter { element in
            var muted: UInt32 = 0
            return readOutput(device, kAudioDevicePropertyMute, element, &muted) && muted == 0
        }
        guard !audible.isEmpty else { return nil }
        let changed = audible.filter { writeOutput(device, kAudioDevicePropertyMute, $0, UInt32(1)) }
        guard !changed.isEmpty else { return nil }
        quieted = QuietedOutput(device: uid, method: "mute", elements: changed)
        return quieted
    }

    var elements: [UInt32] = []
    var volumes: [Float32] = []
    for element in outputElements(device, kAudioDevicePropertyVolumeScalar) {
        var volume: Float32 = 0
        guard readOutput(device, kAudioDevicePropertyVolumeScalar, element, &volume), volume > 0.001,
              writeOutput(device, kAudioDevicePropertyVolumeScalar, element, Float32(0)) else { continue }
        elements.append(element)
        volumes.append(volume)
    }
    guard !elements.isEmpty else { return nil }
    quieted = QuietedOutput(device: uid, method: "volume", elements: elements, volumes: volumes)
    return quieted
}

/// Gives the sound back: unmutes, or turns the volume back up, on the device that was silenced
/// (even if another one has become the default since). Anything the user changed in the
/// meantime is left as they set it. `earlier` is a report kept from before a crash; without it,
/// whatever this helper silenced is restored. Returns whether there was anything to restore.
@discardableResult
func restoreOutput(_ earlier: QuietedOutput? = nil) -> Bool {
    quietLock.lock()
    defer { quietLock.unlock() }
    guard let target = earlier ?? quieted else { return false }
    if earlier == nil || earlier?.device == quieted?.device { quieted = nil }
    guard let device = device(withUID: target.device) else { return true } // unplugged: nothing to give back
    for (index, element) in target.elements.enumerated() {
        if target.method == "mute" {
            var muted: UInt32 = 0
            if readOutput(device, kAudioDevicePropertyMute, element, &muted), muted != 0 {
                writeOutput(device, kAudioDevicePropertyMute, element, UInt32(0))
            }
        } else if index < target.volumes.count {
            var volume: Float32 = 1
            if readOutput(device, kAudioDevicePropertyVolumeScalar, element, &volume), volume <= 0.001 {
                writeOutput(device, kAudioDevicePropertyVolumeScalar, element, target.volumes[index])
            }
        }
    }
    return true
}

/// The app quitting (SIGTERM from `MacHelper.stop`) or the terminal closing must not leave the
/// computer muted.
var shutdownSignals: [DispatchSourceSignal] = []
for signalNumber in [SIGTERM, SIGINT, SIGHUP] {
    signal(signalNumber, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
    source.setEventHandler {
        restoreOutput()
        exit(0)
    }
    source.resume()
    shutdownSignals.append(source)
}

// MARK: Requests

/// Conversations are read one at a time, off the queue that reads requests. `send` keeps the
/// replies from the two queues from interleaving on stdout.
let conversationQueue = DispatchQueue(label: "vocalis.conversation", qos: .userInitiated)

/// Whether a `callWindows` read is queued or running. The app asks every few seconds; when a read
/// is slow, later ones are answered "busy" rather than piling up behind it.
var callWindowsPending = false
let callWindowsLock = NSLock()

DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine() {
        guard let data = line.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = request["id"] as? Int,
              let command = request["cmd"] as? String else { continue }
        switch command {
        case "context":
            send(["id": id, "result": currentContext()])
        case "conversation":
            // Reading a chat can take a while; do it aside so a `context` request is never kept waiting.
            let limit = request["limit"] as? Int ?? 12
            conversationQueue.async {
                send(["id": id, "result": currentConversation(limit: limit) ?? NSNull()])
            }
        case "micHolders":
            send(["id": id, "result": micHolders()])
        case "speakers.watch":
            if let rule = SpeakerRule(request) {
                watchSpeakers(rule)
                send(["id": id, "result": ["watching": true]])
            } else {
                send(["id": id, "result": ["watching": false]])
            }
        case "pasteboard.writeTransient":
            guard let text = request["text"] as? String else {
                send(["id": id, "result": false])
                break
            }
            // AppKit objects are happiest on the main thread, which is idle in its run loop.
            DispatchQueue.main.async {
                send(["id": id, "result": writeTransientText(text)])
            }
        case "output.quiet":
            send(["id": id, "result": quietOutput()?.report ?? NSNull()])
        case "output.restore":
            let earlier = (request["quieted"] as? [String: Any]).flatMap(QuietedOutput.init)
            send(["id": id, "result": restoreOutput(earlier)])
        case "speakers.unwatch":
            unwatchSpeakers()
            send(["id": id, "result": ["watching": false]])
        case "callWindows":
            // Accessibility reads can be slow; keep them off this queue too.
            let bundleIds = Set(request["bundleIds"] as? [String] ?? [])
            callWindowsLock.lock()
            let busy = callWindowsPending
            callWindowsPending = true
            callWindowsLock.unlock()
            if busy {
                send(["id": id, "result": ["busy": true]])
                break
            }
            conversationQueue.async {
                let result = callWindows(bundleIds: bundleIds)
                callWindowsLock.lock()
                callWindowsPending = false
                callWindowsLock.unlock()
                send(["id": id, "result": result])
            }
        default:
            send(["id": id, "result": NSNull()])
        }
    }
    // Standard input closed: the app is gone, so there is nothing left to do but give back the sound.
    restoreOutput()
    exit(0)
}

send(["event": "ready"])
checkFullScreen()
CFRunLoopRun()
