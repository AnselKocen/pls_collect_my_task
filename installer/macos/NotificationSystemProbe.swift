import Cocoa
import UserNotifications

// This executable is built only into a uniquely identified /tmp test bundle.
// It never requests authorization and only removes its own synthetic ID.
final class NotificationProbeDelegate: NSObject, NSApplicationDelegate {
    let identifier = "memo-isolated-notification-probe-" + UUID().uuidString
    var report: [String:Any] = ["requestedAuthorization":false,"syntheticOnly":true]
    var finished = false
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.accessory)
        report["bundleIdentifier"] = Bundle.main.bundleIdentifier ?? "unknown"
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            notificationMain {
                self.report["authorizationStatus"] = settings.authorizationStatus.rawValue
                if ProcessInfo.processInfo.environment["MEMO_NOTIFICATION_PROBE_ONLY_AUTHORIZED"] == "1", settings.authorizationStatus != .authorized && settings.authorizationStatus != .provisional {
                    self.report["actualSubmissionCallback"] = false
                    self.report["systemAccepted"] = false
                    self.report["skippedReason"] = "Existing bundle identity is not authorized; no permission request or submission was made"
                    self.cleanup(center)
                    return
                }
                let lease = ReminderLease(notificationId:self.identifier, leaseToken:"isolated-test", message:"记忆手帐独立通知验收：合成测试，不包含任何个人记录。")
                SystemJournalNotificationCenter(center).submit(lease) { error in notificationMain {
                    self.report["actualSubmissionCallback"] = true
                    self.report["systemAccepted"] = error == nil
                    if let error = error as NSError? { self.report["errorDomain"] = error.domain; self.report["errorCode"] = error.code; self.report["error"] = error.localizedDescription }
                    if error == nil { self.observe(center, until:Date().addingTimeInterval(5)) }
                    else { self.cleanup(center) }
                } }
            }
        }
        DispatchQueue.main.asyncAfter(deadline:.now() + 25) {
            if !self.finished { self.report["timeout"] = true; self.finish() }
        }
    }
    func observe(_ center: UNUserNotificationCenter, until deadline: Date) {
        center.getPendingNotificationRequests { pending in
            center.getDeliveredNotifications { delivered in notificationMain {
                let isPending = pending.contains { $0.identifier == self.identifier }
                let isDelivered = delivered.contains { $0.request.identifier == self.identifier }
                if isPending || isDelivered || Date() >= deadline {
                    self.report["ownPendingBeforeCleanup"] = isPending
                    self.report["ownDeliveredBeforeCleanup"] = isDelivered
                    self.cleanup(center)
                } else { DispatchQueue.main.asyncAfter(deadline:.now() + 0.25) { self.observe(center, until:deadline) } }
            } }
        }
    }
    func cleanup(_ center: UNUserNotificationCenter) {
        center.removePendingNotificationRequests(withIdentifiers:[identifier])
        center.removeDeliveredNotifications(withIdentifiers:[identifier])
        center.getPendingNotificationRequests { pending in
            center.getDeliveredNotifications { delivered in notificationMain {
                self.report["ownPendingAfterCleanup"] = pending.contains { $0.identifier == self.identifier }
                self.report["ownDeliveredAfterCleanup"] = delivered.contains { $0.request.identifier == self.identifier }
                self.finish()
            } }
        }
    }
    func finish() {
        guard !finished else { return }; finished = true
        do {
            guard let path = ProcessInfo.processInfo.environment["MEMO_NOTIFICATION_PROBE_REPORT"], path.hasPrefix("/tmp/") || path.hasPrefix("/private/tmp/") else { throw InstallerFailure("通知验收输出必须位于/tmp") }
            try JSONSerialization.data(withJSONObject:report, options:[.prettyPrinted,.sortedKeys]).write(to:URL(fileURLWithPath:path), options:.atomic)
            NSApplication.shared.terminate(nil)
        } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
}

@main struct NotificationSystemProbeMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = NotificationProbeDelegate(); app.delegate = delegate
        app.run(); withExtendedLifetime(delegate) {}
    }
}
