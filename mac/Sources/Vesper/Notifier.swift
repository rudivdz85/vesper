import Foundation
import UserNotifications
import VesperKit

/// Quiet notifications: an alert, no sound, no badge. Their text is never logged.
@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    /// Called with the item id of a clicked interrupt, or nil for a brief.
    private let onOpen: @MainActor (String?) -> Void

    init(onOpen: @escaping @MainActor (String?) -> Void) {
        self.onOpen = onOpen
        super.init()
        center.delegate = self
    }

    /// The system asks the person once; later calls find the answer already given and do nothing.
    func askOnce() async {
        guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
        do { _ = try await center.requestAuthorization(options: [.alert]) } catch { logLine("could not ask for notification permission") }
    }

    func show(_ note: NotificationContent) {
        let content = UNMutableNotificationContent()
        content.title = note.title
        content.body = note.body
        if let id = note.itemId { content.userInfo = ["itemId": id] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        Task {
            do { try await center.add(request) } catch { logLine("could not show a notification") }
        }
    }

    // The app is rarely frontmost, but when its panel is, the banner should still show.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let itemId = response.notification.request.content.userInfo["itemId"] as? String
        await onOpen(itemId)
    }
}
