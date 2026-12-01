import Cocoa
import UserNotifications
import Darwin

let updateNotification = Notification.Name("com.memo.journal.browser-launcher.quit-for-update")
let openNotification = Notification.Name("com.memo.journal.browser-launcher.open")

final class LauncherDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    var local: LocalEnvironment!
    var resources: URL!
    var node: String?
    var statusItem: NSStatusItem!
    var stateItem: NSMenuItem!
    var openItem: NSMenuItem!
    var exitItem: NSMenuItem!
    var testNotificationItem: NSMenuItem!
    var lock: Int32 = -1
    var ready = false
    var stopping = false
    var notificationTimer: Timer?
    var reminderDelivery: ReminderDelivery?
    var opening = false
    var quitRequested = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.accessory)
        do {
            guard let bundleResources = Bundle.main.resourceURL else { throw InstallerFailure("启动程序资源缺失，请重新安装手帐。") }
            resources = bundleResources
            local = LocalEnvironment(manifest: try InstallManifest.load(resources))
            try local.prepareDirectories()
            local.recordLauncherEvent("Launcher startup began")
            // A shortcut left at an older installation follows the active install record.
            var activePath: String?
            if let data = try? Data(contentsOf: local.support.appendingPathComponent("launcher.json")),
               let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                activePath = record["applicationPath"] as? String
            }
            if let active = try activeLauncherRedirect(currentApplication: Bundle.main.bundleURL, recordedApplicationPath: activePath) {
                local.recordLauncherEvent("Opening active installed build")
                let configuration = NSWorkspace.OpenConfiguration()
                configuration.createsNewApplicationInstance = true
                NSWorkspace.shared.openApplication(at: active, configuration: configuration) { application, error in
                    DispatchQueue.main.async {
                        guard error == nil, let application = application,
                              application.processIdentifier != ProcessInfo.processInfo.processIdentifier else {
                            self.local.recordLauncherEvent("Opening active installed build failed")
                            let detail = error.map { "\n" + $0.localizedDescription } ?? ""
                            self.startupFailed(InstallerFailure("无法打开已安装的新版手帐，请从安装位置重新打开，或重新安装后再试。" + detail))
                            return
                        }
                        self.local.recordLauncherEvent("Active installed build opened")
                        NSApplication.shared.terminate(nil)
                    }
                }
                return
            }
            local.recordLauncherEvent("Starting current build")
            lock = Darwin.open(local.lockFile.path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
            guard lock >= 0 else { throw InstallerFailure("无法打开手帐用户目录，请检查权限后重试。") }
            if flock(lock, LOCK_EX | LOCK_NB) != 0 {
                local.recordLauncherEvent("Existing launcher requested to open")
                Darwin.close(lock); lock = -1
                DistributedNotificationCenter.default().postNotificationName(openNotification, object: local.support.path, userInfo: nil, deliverImmediately: true)
                NSApplication.shared.terminate(nil)
                return
            }
            local.recordLauncherEvent("Launcher lock acquired")
            makeMenu()
            DistributedNotificationCenter.default().addObserver(self, selector: #selector(quitForUpdate), name: updateNotification, object: local.support.path)
            DistributedNotificationCenter.default().addObserver(self, selector: #selector(openBrowser), name: openNotification, object: local.support.path)
            opening = true
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let runtime = try self.local.ensureNode { message in DispatchQueue.main.async { self.stateItem.title = message } }
                    DispatchQueue.main.async { self.stateItem.title = "正在启动本地手帐…" }
                    try self.local.service("start", app: self.resources.appendingPathComponent("app"), node: runtime)
                    DispatchQueue.main.async {
                        self.node = runtime
                        self.opening = false
                        self.ready = true
                        self.local.recordLauncherEvent("Local service ready")
                        self.stateItem.title = "记忆手帐正在运行"
                        self.openItem.isEnabled = true
                        self.exitItem.isEnabled = true
                        if self.quitRequested { self.quitRequested = false; self.quit() }
                        else { self.openBrowser(); self.prepareNotifications() }
                    }
                } catch { DispatchQueue.main.async { self.opening = false; if self.quitRequested { NSApplication.shared.terminate(nil) } else { self.startupFailed(error) } } }
            }
        } catch { startupFailed(error) }
    }

    func makeMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let icon = NSImage(contentsOf: resources.appendingPathComponent("icon.icns")) {
            icon.size = NSSize(width: 19, height: 19)
            statusItem.button?.image = icon
        } else { statusItem.button?.title = "🐱" }
        statusItem.button?.toolTip = "记忆手帐 · 本地网页版"
        let menu = NSMenu()
        stateItem = NSMenuItem(title: "正在检查运行环境…", action: nil, keyEquivalent: "")
        menu.addItem(stateItem)
        menu.addItem(.separator())
        openItem = NSMenuItem(title: "打开记忆手帐", action: #selector(openBrowser), keyEquivalent: "o")
        openItem.target = self
        openItem.isEnabled = false
        menu.addItem(openItem)
        let data = NSMenuItem(title: "打开记录文件夹", action: #selector(openData), keyEquivalent: "")
        data.target = self
        menu.addItem(data)
        let notifications = NSMenuItem(title: "设置提醒通知…", action: #selector(notificationSettings), keyEquivalent: "")
        notifications.target = self
        menu.addItem(notifications)
        testNotificationItem = NSMenuItem(title: "发送测试通知", action: #selector(sendTestNotification), keyEquivalent: "")
        testNotificationItem.target = self; testNotificationItem.isEnabled = false
        menu.addItem(testNotificationItem)
        menu.addItem(.separator())
        exitItem = NSMenuItem(title: "退出手帐（停止后台）", action: #selector(quit), keyEquivalent: "q")
        exitItem.target = self
        exitItem.isEnabled = false
        menu.addItem(exitItem)
        menu.autoenablesItems = false
        statusItem.menu = menu
    }

    @objc func openBrowser() {
        guard ready, !stopping, !opening else { return }
        opening = true
        openItem.isEnabled = false
        exitItem.isEnabled = false
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let runtime = try self.local.ensureNode { message in DispatchQueue.main.async { self.stateItem.title = message } }
                try self.local.service("start", app: self.resources.appendingPathComponent("app"), node: runtime)
                DispatchQueue.main.async {
                    self.node = runtime; self.opening = false; self.openItem.isEnabled = true; self.exitItem.isEnabled = true
                    self.stateItem.title = "记忆手帐正在运行"
                    if self.quitRequested { self.quitRequested = false; self.quit() }
                    else { NSWorkspace.shared.open(self.local.newBrowserLaunchURL()) }
                }
            } catch {
                DispatchQueue.main.async {
                    self.opening = false; self.openItem.isEnabled = true; self.exitItem.isEnabled = true
                    self.stateItem.title = "手帐暂时无法连接，可再次打开重试"
                    if self.quitRequested { self.quitRequested = false; self.quit(); return }
                    let alert = NSAlert(); alert.messageText = "暂时无法打开手帐"; alert.informativeText = error.localizedDescription; alert.runModal()
                }
            }
        }
    }
    @objc func openData() { NSWorkspace.shared.open(local.data) }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { openBrowser(); return false }

    func prepareNotifications() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        reminderDelivery = ReminderDelivery(center:SystemJournalNotificationCenter(center), backend:NativeReminderBackend(local), ledger:AcceptedNotificationLedger(file:local.control.appendingPathComponent("submitted-notifications.json")), log:notificationLogger(local.control))
        let timer = Timer(timeInterval:15, repeats:true) { [weak self] _ in self?.pollNotifications() }
        RunLoop.main.add(timer, forMode:.common)
        notificationTimer = timer
        testNotificationItem.isEnabled = true
        pollNotifications()
    }

    @objc func notificationSettings() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            if settings.authorizationStatus == .notDetermined { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
            else { DispatchQueue.main.async { if let url = URL(string: "x-apple.systempreferences:com.apple.preference.notifications") { NSWorkspace.shared.open(url) } } }
        }
    }

    func pollNotifications() {
        guard ready, !stopping, reminderDelivery?.busy == false else { return }
        reminderDelivery?.poll()
    }

    @objc func sendTestNotification() {
        guard ready, !stopping, let delivery = reminderDelivery else { return }
        testNotificationItem.isEnabled = false
        delivery.poll(test:true) { result in
            self.testNotificationItem.isEnabled = self.ready && !self.stopping
            guard self.ready, !self.stopping else { return }
            let alert = NSAlert()
            switch result {
            case .failure(let error): alert.messageText = "测试通知暂未发送"; alert.informativeText = error.localizedDescription
            case .success(let outcome):
                alert.messageText = outcome.testSubmitted ? "测试通知已提交给系统" : "测试通知已加入待发送队列"
                alert.informativeText = outcome.testSubmitted ? "是否显示横幅或声音由系统通知设置与专注模式决定。" : "手帐会通过同一提醒队列继续投递。"
            }
            NSApplication.shared.activate(ignoringOtherApps:true); alert.runModal()
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async { self.openBrowser() }
        completionHandler()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) { completionHandler([.banner, .sound]) }

    @objc func quitForUpdate() { quit() }
    @objc func quit() {
        if opening { quitRequested = true; exitItem.isEnabled = false; stateItem.title = "正在等待启动检查结束并退出…"; return }
        guard !stopping, ready, let node = node else { return }
        stopping = true
        reminderDelivery?.stop()
        testNotificationItem?.isEnabled = false
        openItem.isEnabled = false
        exitItem.isEnabled = false
        stateItem.title = "正在退出后台…"
        let stopBackend = { DispatchQueue.global(qos: .userInitiated).async {
            do {
                try self.local.service("stop", app: self.resources.appendingPathComponent("app"), node: node)
                DispatchQueue.main.async { self.notificationTimer?.invalidate(); self.ready = false; NSApplication.shared.terminate(nil) }
            } catch {
                DispatchQueue.main.async {
                    self.stopping = false
                    self.reminderDelivery?.resume()
                    self.testNotificationItem?.isEnabled = true
                    self.stateItem.title = "后台尚未退出，可重试"
                    self.openItem.isEnabled = true
                    self.exitItem.isEnabled = true
                    let alert = NSAlert()
                    alert.messageText = "暂时无法退出后台"
                    alert.informativeText = error.localizedDescription
                    alert.runModal()
                }
            }
        } }
        if let delivery = reminderDelivery { delivery.whenIdle(stopBackend) } else { stopBackend() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if ready || opening { quit(); return .terminateCancel }
        return .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        notificationTimer?.invalidate()
        DistributedNotificationCenter.default().removeObserver(self)
        if lock >= 0 { flock(lock, LOCK_UN); Darwin.close(lock); lock = -1 }
    }

    func startupFailed(_ error: Error) {
        local?.recordLauncherEvent("Launcher startup failed")
        let alert = NSAlert()
        alert.messageText = "手帐暂时无法启动"
        alert.informativeText = error.localizedDescription
        alert.alertStyle = .warning
        NSApplication.shared.activate(ignoringOtherApps: true)
        alert.runModal()
        NSApplication.shared.terminate(nil)
    }
}

@main
struct LauncherMain {
    static func main() {
        do {
            let args = CommandLine.arguments
            if args.contains("--self-test") { try commonSelfTest(); return }
            if args.contains("--notification-self-test") { try notificationDeliverySelfTest(); return }
            if let index = args.firstIndex(of: "--check-node"), args.indices.contains(index + 1) {
                let local = LocalEnvironment(manifest: try InstallManifest.load(Bundle.main.resourceURL!))
                guard local.compatibleNode(args[index + 1]) else { throw InstallerFailure("Node 不兼容") }
                print("Compatible Node runtime")
                return
            }
            if let index = args.firstIndex(of: "--smoke-test") ?? args.firstIndex(of: "--notification-integration-test"), args.indices.contains(index + 2) {
                let support = URL(fileURLWithPath: args[index + 1])
                guard support.path.hasPrefix("/tmp/") || support.path.hasPrefix("/private/tmp/"), let port = Int(args[index + 2]), (1024...65535).contains(port) else { throw InstallerFailure("启动测试必须使用 /tmp 隔离目录与独立端口。") }
                try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
                try JSONSerialization.data(withJSONObject: ["port":port]).write(to: support.appendingPathComponent("launcher.json"), options: .atomic)
                let resources = Bundle.main.resourceURL!
                let manifest = try InstallManifest.load(resources)
                let local = LocalEnvironment(manifest: manifest, support: support)
                try verifyPayload(resources.appendingPathComponent("app"), manifest: manifest)
                let node = try local.ensureNode { print($0) }
                try local.service("start", app: resources.appendingPathComponent("app"), node: node)
                defer { _ = try? local.service("stop", app: resources.appendingPathComponent("app"), node: node) }
                try local.verifyNativeHealth()
                print("Native URLSession localhost health and service identity check passed")
                if args.contains("--notification-integration-test") { try notificationHTTPIntegrationSelfTest(local) }
                print("Isolated macOS launcher start/health/stop smoke test passed on port \(port)")
                return
            }
            let app = NSApplication.shared
            let delegate = LauncherDelegate()
            app.delegate = delegate
            app.run()
            withExtendedLifetime(delegate) {}
        } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
}
