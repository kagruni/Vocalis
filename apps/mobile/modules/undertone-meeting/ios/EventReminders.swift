import ExpoModulesCore
import UIKit
import UserNotifications

/// Start-of-event reminders ("Take notes?") for in-person meetings on the phone's calendar, as
/// local notifications. Tapping one opens `undertone://meeting/new?event=<id>`, the screen that
/// starts recording filed under that event.
enum EventReminders {
  static let prefix = "undertone.meeting.event."
  /// iOS keeps at most 64 pending local notifications per app; leave room for others.
  static let limit = 32

  struct Reminder {
    let id: String
    let title: String
    let startAt: Date
  }

  static func permission() async -> String {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    switch settings.authorizationStatus {
    case .authorized, .provisional, .ephemeral: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  static func requestPermission() async -> String {
    _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    return await permission()
  }

  /// Replaces every reminder scheduled before with `reminders`. Returns how many were scheduled.
  static func schedule(_ reminders: [Reminder], now: Date = Date()) async -> Int {
    let center = UNUserNotificationCenter.current()
    let pending = await center.pendingNotificationRequests()
    center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { $0.hasPrefix(prefix) })
    guard await permission() == "granted" else { return 0 }
    var scheduled = 0
    for reminder in reminders.sorted(by: { $0.startAt < $1.startAt }) where reminder.startAt > now {
      guard scheduled < limit else { break }
      let content = UNMutableNotificationContent()
      content.title = "Take notes?"
      content.body = "\(reminder.title) is starting. Tap to record it with Undertone."
      content.sound = .default
      content.threadIdentifier = "undertone.meeting.reminders"
      content.userInfo = ["url": link(for: reminder.id)]
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, reminder.startAt.timeIntervalSince(now)), repeats: false)
      do {
        try await center.add(UNNotificationRequest(identifier: prefix + reminder.id, content: content, trigger: trigger))
        scheduled += 1
      } catch {
        continue
      }
    }
    return scheduled
  }

  static func link(for eventId: String) -> String {
    var components = URLComponents()
    components.scheme = "undertone"
    components.host = "meeting"
    components.path = "/new"
    components.queryItems = [URLQueryItem(name: "event", value: eventId)]
    return components.string ?? "undertone://meeting/new"
  }
}

/// Shows reminders while the app is open and opens their link when tapped. Installed at launch
/// only when nothing else has claimed the notification center's delegate.
final class EventReminderDelegate: NSObject, UNUserNotificationCenterDelegate {
  static let shared = EventReminderDelegate()

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .sound]
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    guard response.notification.request.identifier.hasPrefix(EventReminders.prefix),
          let link = response.notification.request.content.userInfo["url"] as? String,
          let url = URL(string: link) else { return }
    await MainActor.run { UIApplication.shared.open(url) }
  }
}

public class UndertoneMeetingAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    let center = UNUserNotificationCenter.current()
    if center.delegate == nil { center.delegate = EventReminderDelegate.shared }
    return true
  }
}
