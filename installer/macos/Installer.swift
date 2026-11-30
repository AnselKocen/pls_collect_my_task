import Cocoa
import Darwin

let updateNotification = Notification.Name("com.memo.journal.browser-launcher.quit-for-update")

func installedApplicationIsOurs(_ app: URL) -> Bool {
    let info = app.appendingPathComponent("Contents/Info.plist")
    guard let values = NSDictionary(contentsOf: info) as? [String: Any] else { return false }
    return values["CFBundleIdentifier"] as? String == "com.memo.journal.browser-launcher"
}

struct Installation {
    let resources: URL
    let manifest: InstallManifest
    let local: LocalEnvironment

    func install(parent: URL, desktop: Bool, launch: Bool, progress: @escaping (String) -> Void) throws -> URL {
        let fm = FileManager.default
        let template = resources.appendingPathComponent("launcher-template.app")
        let source = template.appendingPathComponent("Contents/Resources/app")
        guard installedApplicationIsOurs(template) else { throw InstallerFailure("安装器中的启动程序不完整，请重新下载安装包。") }
        try verifyPayload(source, manifest: manifest, progress: progress)
        let node = try local.ensureNode(progress: progress)
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let destination = parent.appendingPathComponent("记忆手帐.app")
        let backup = parent.appendingPathComponent(".记忆手帐.previous.app")
        let staging = parent.appendingPathComponent(".memo-install-" + UUID().uuidString + ".app")
        let existed = fm.fileExists(atPath: destination.path)
        if existed && !installedApplicationIsOurs(destination) { throw InstallerFailure("这个位置已有同名的其他程序，请选择另一个安装目录。") }
        if fm.fileExists(atPath: backup.path) && !installedApplicationIsOurs(backup) { throw InstallerFailure("这个位置已有同名的备份文件，请选择另一个安装目录。") }
        let installerLocation = Bundle.main.bundleURL.resolvingSymlinksInPath().path
        guard destination.resolvingSymlinksInPath().path != installerLocation else { throw InstallerFailure("安装目录不能与安装器本身相同，请选择另一个目录。") }
        progress("正在准备程序文件…")
        try fm.copyItem(at: template, to: staging)
        defer { try? fm.removeItem(at: staging) }
        try verifyPayload(staging.appendingPathComponent("Contents/Resources/app"), manifest: manifest, progress: progress)

        // Ask the running instance to close, then obtain the same per-user lock.
        // Updates never kill processes by a shared port or an unverified PID.
        let previouslyRunning = local.existingServiceNeedsStop()
        DistributedNotificationCenter.default().postNotificationName(updateNotification, object: local.support.path, userInfo: nil, deliverImmediately: true)
        let lock = open(local.lockFile.path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
        guard lock >= 0 else { throw InstallerFailure("无法取得安装锁，请检查用户数据目录权限。") }
        defer { flock(lock, LOCK_UN); close(lock) }
        var acquired = false
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if flock(lock, LOCK_EX | LOCK_NB) == 0 { acquired = true; break }
            Thread.sleep(forTimeInterval: 0.15)
        }
        guard acquired else { throw InstallerFailure("手帐仍在运行，请先从菜单栏退出手帐，再重试安装。") }
        if local.existingServiceNeedsStop() {
            progress("正在关闭旧版后台服务…")
            let controller = existed ? destination.appendingPathComponent("Contents/Resources/app") : source
            try local.service("stop", app: controller, node: node)
        }
        var movedOld = false
        var installedNew = false
        do {
            if existed {
                if fm.fileExists(atPath: backup.path) { try fm.removeItem(at: backup) }
                try fm.moveItem(at: destination, to: backup)
                movedOld = true
            }
            try fm.moveItem(at: staging, to: destination)
            installedNew = true
            // Installation ends once the verified program is in place. Opening it
            // is a separate UI action; a launch error must not undo an installation.
            let record: [String: Any] = ["applicationPath":destination.path, "version":manifest.app.version, "port":local.port, "previousApplicationPath":movedOld ? backup.path : ""]
            try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]).write(to: local.support.appendingPathComponent("launcher.json"), options: .atomic)
        } catch {
            if installedNew {
                _ = try? local.service("stop", app: destination.appendingPathComponent("Contents/Resources/app"), node: node)
                try? fm.removeItem(at: destination)
            }
            if movedOld { try? fm.moveItem(at: backup, to: destination) }
            if previouslyRunning && movedOld { _ = try? local.service("start", app: destination.appendingPathComponent("Contents/Resources/app"), node: node) }
            throw error
        }
        if desktop {
            let shortcut = fm.homeDirectoryForCurrentUser.appendingPathComponent("Desktop/记忆手帐.app")
            // A shortcut chosen by the user can be replaced; an unrelated desktop item is retained.
            if (try? fm.destinationOfSymbolicLink(atPath: shortcut.path)) != nil, installedApplicationIsOurs(shortcut) { try? fm.removeItem(at: shortcut) }
            if !fm.fileExists(atPath: shortcut.path) { try? fm.createSymbolicLink(at: shortcut, withDestinationURL: destination) }
        }
        progress("安装完成。")
        return destination
    }
}

final class InstallerDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    var folder: NSTextField!
    var choose: NSButton!
    var install: NSButton!
    var cancel: NSButton!
    var desktop: NSButton!
    var launch: NSButton!
    var status: NSTextField!
    var spinner: NSProgressIndicator!
    var busy = false
    var completed = false
    var testing = false
    var testInstallation: (() throws -> URL)?
    var openApplication: (URL, @escaping (Error?) -> Void) -> Void = { url, completion in
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { _, error in completion(error) }
    }
    var terminate: () -> Void = { NSApplication.shared.terminate(nil) }
    var presentError: (String, String) -> Void = { title, message in
        let alert = NSAlert(); alert.messageText = title; alert.informativeText = message; alert.alertStyle = .warning; alert.runModal()
    }
    var preview: URL?
    var parent = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")

    func label(_ text: String, frame: NSRect, size: CGFloat = 13, bold: Bool = false) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: text)
        field.frame = frame
        field.font = bold ? .boldSystemFont(ofSize: size) : .systemFont(ofSize: size)
        window.contentView!.addSubview(field)
        return field
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !testing { NSApplication.shared.setActivationPolicy(.regular) }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 570, height: 380), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "安装记忆手帐"
        window.contentView!.wantsLayer = true
        window.contentView!.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        window.delegate = self
        window.center()
        let icon = NSImageView(frame: NSRect(x: 30, y: 286, width: 64, height: 64))
        icon.image = NSImage(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("icon.icns"))
        window.contentView!.addSubview(icon)
        _ = label("记忆手帐 Memo Journal", frame: NSRect(x: 112, y: 317, width: 420, height: 25), size: 22, bold: true)
        _ = label("安装后点小猫图标，在浏览器里打开你的本地手帐。", frame: NSRect(x: 112, y: 280, width: 420, height: 32))
        _ = label("安装位置", frame: NSRect(x: 30, y: 240, width: 100, height: 20), bold: true)
        folder = NSTextField(labelWithString: parent.path + "/记忆手帐.app")
        folder.frame = NSRect(x: 30, y: 208, width: 414, height: 22)
        folder.lineBreakMode = .byTruncatingMiddle
        window.contentView!.addSubview(folder)
        choose = NSButton(title: "更改…", target: self, action: #selector(chooseFolder))
        choose.frame = NSRect(x: 460, y: 203, width: 80, height: 30)
        window.contentView!.addSubview(choose)
        desktop = NSButton(checkboxWithTitle: "在桌面添加小猫图标", target: nil, action: nil)
        desktop.frame = NSRect(x: 30, y: 168, width: 300, height: 24)
        desktop.state = .on
        window.contentView!.addSubview(desktop)
        launch = NSButton(checkboxWithTitle: "安装完成后打开记忆手帐", target: nil, action: nil)
        launch.frame = NSRect(x: 30, y: 138, width: 300, height: 24)
        launch.state = .on
        window.contentView!.addSubview(launch)
        _ = label("会优先使用电脑已有的兼容运行环境。AI 助手可以进入手帐后再配置，日常记录无需 AI。", frame: NSRect(x: 30, y: 91, width: 510, height: 38), size: 12)
        status = label("准备安装", frame: NSRect(x: 53, y: 55, width: 487, height: 24), size: 12)
        spinner = NSProgressIndicator(frame: NSRect(x: 30, y: 59, width: 16, height: 16))
        spinner.style = .spinning
        spinner.isDisplayedWhenStopped = false
        window.contentView!.addSubview(spinner)
        cancel = NSButton(title: "取消", target: self, action: #selector(cancelInstall))
        cancel.frame = NSRect(x: 342, y: 12, width: 90, height: 32)
        window.contentView!.addSubview(cancel)
        install = NSButton(title: "安装", target: self, action: #selector(startInstall))
        install.frame = NSRect(x: 445, y: 12, width: 95, height: 32)
        install.keyEquivalent = "\r"
        window.contentView!.addSubview(install)
        if !testing { window.makeKeyAndOrderFront(nil); NSApplication.shared.activate(ignoringOtherApps: true) }
        if let preview = preview {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                guard let view = self.window.contentView, let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { exit(1) }
                view.cacheDisplay(in: view.bounds, to: bitmap)
                do {
                    guard let png = bitmap.representation(using: .png, properties: [:]) else { throw InstallerFailure("预览图片生成失败") }
                    try png.write(to: preview)
                    NSApplication.shared.terminate(nil)
                } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
            }
        }
    }

    @objc func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.directoryURL = parent
        panel.message = "选择安装位置，手帐记录会单独保存在你的用户数据目录。"
        panel.prompt = "选择"
        if panel.runModal() == .OK, let url = panel.url { parent = url; folder.stringValue = url.appendingPathComponent("记忆手帐.app").path }
    }

    func setBusy(_ value: Bool) {
        busy = value
        for button in [choose, install, cancel, desktop, launch] { button?.isEnabled = !value }
        if value { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
    }

    @objc func startInstall() {
        guard !busy, !completed else { return }
        let selected = parent
        let wantsDesktop = desktop.state == .on
        let wantsLaunch = launch.state == .on
        setBusy(true)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let installed: URL
                if let test = self.testInstallation { installed = try test() }
                else {
                    guard let resources = Bundle.main.resourceURL else { throw InstallerFailure("安装器资源缺失。") }
                    let manifest = try InstallManifest.load(resources)
                    let operation = Installation(resources: resources, manifest: manifest, local: LocalEnvironment(manifest: manifest))
                    installed = try operation.install(parent: selected, desktop: wantsDesktop, launch: false) { message in DispatchQueue.main.async { if !self.completed { self.status.stringValue = message } } }
                }
                DispatchQueue.main.async { self.installationCompleted(installed, open: wantsLaunch) }
            } catch { DispatchQueue.main.async { self.failure(error) } }
        }
    }

    func installationCompleted(_ destination: URL, open: Bool) {
        setBusy(false)
        completed = true
        for button in [choose, desktop, launch] { button?.isEnabled = false }
        install.title = "完成"; install.action = #selector(cancelInstall); install.isEnabled = true
        cancel.isHidden = true
        status.stringValue = "安装完成。以后点击小猫图标即可打开手帐。"
        guard open else { return }
        openApplication(destination) { error in
            DispatchQueue.main.async {
                if let error = error {
                    self.status.stringValue = "安装已完成，但未能打开。可稍后点击小猫图标。"
                    self.presentError("安装已完成，但未能打开手帐", "\(error.localizedDescription)\n\n你可以关闭安装器，稍后从安装位置打开记忆手帐。")
                } else { self.terminate() }
            }
        }
    }

    func failure(_ error: Error) {
        setBusy(false)
        status.stringValue = "可以重试安装，已有记录会保留。"
        presentError("安装未完成", error.localizedDescription)
    }

    @objc func cancelInstall() { if !busy { terminate() } }
    func windowShouldClose(_ sender: NSWindow) -> Bool { if !busy { terminate() }; return !busy }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { busy ? .terminateCancel : .terminateNow }
}

func installerUIStateSelfTest() throws {
    _ = NSApplication.shared
    func wait(_ condition: () -> Bool) throws {
        let deadline = Date().addingTimeInterval(5)
        while !condition() && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        guard condition() else { throw InstallerFailure("安装器 UI 状态测试超时") }
    }
    for mode in ["checked", "unchecked", "open-failure", "install-failure"] {
        let ui = InstallerDelegate()
        ui.testing = true
        var exits = 0, opens = 0
        var errors: [(String, String)] = []
        var deferredOpen: ((Error?) -> Void)?
        ui.terminate = { exits += 1 }
        ui.presentError = { errors.append(($0, $1)) }
        ui.testInstallation = { if mode == "install-failure" { throw InstallerFailure("synthetic install failure") }; return URL(fileURLWithPath: "/tmp/MemoJournal-UI-Test.app") }
        ui.openApplication = { _, completion in opens += 1; deferredOpen = completion }
        ui.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
        ui.launch.state = mode == "unchecked" ? .off : .on
        ui.startInstall()
        guard ui.busy, !ui.windowShouldClose(ui.window), ui.applicationShouldTerminate(NSApplication.shared) == .terminateCancel else { throw InstallerFailure("安装期间关闭保护失效") }
        try wait { ui.completed || !errors.isEmpty }
        guard !ui.busy, ui.applicationShouldTerminate(NSApplication.shared) == .terminateNow else { throw InstallerFailure("安装结束后仍不能退出") }
        if mode == "install-failure" {
            guard !ui.completed, opens == 0, errors.first?.0 == "安装未完成", ui.install.isEnabled else { throw InstallerFailure("安装失败重试状态错误") }
        } else {
            guard ui.completed, ui.install.title == "完成", ui.install.isEnabled, ui.cancel.isHidden, !ui.choose.isEnabled else { throw InstallerFailure("安装完成状态错误") }
            if mode == "unchecked" { guard opens == 0 else { throw InstallerFailure("未勾选打开却启动了程序") } }
            else {
                guard opens == 1, exits == 0 else { throw InstallerFailure("安装后打开请求错误") }
                deferredOpen?(mode == "open-failure" ? InstallerFailure("synthetic open failure") : nil)
                try wait { mode == "open-failure" ? !errors.isEmpty : exits == 1 }
                if mode == "open-failure" {
                    guard errors.first?.0 == "安装已完成，但未能打开手帐", !ui.status.stringValue.contains("重新安装"), ui.completed, !ui.busy else { throw InstallerFailure("启动失败被误报为安装失败") }
                }
            }
            guard ui.windowShouldClose(ui.window), exits >= 1 else { throw InstallerFailure("安装完成后红色关闭按钮无法退出") }
        }
        ui.window.orderOut(nil)
    }
    print("Installer UI regression passed: checked/unchecked open, deferred open success, launch failure remains installed, retry after install failure, close and quit enabled after completion")
}

@main
struct InstallerMain {
    static func main() {
        do {
            let args = CommandLine.arguments
            if args.contains("--self-test") { try commonSelfTest(); return }
            if args.contains("--ui-state-self-test") { try installerUIStateSelfTest(); return }
            if let index = args.firstIndex(of: "--verify-payload"), args.indices.contains(index + 1) {
                let resources = URL(fileURLWithPath: args[index + 1])
                try verifyPayload(resources.appendingPathComponent("app"), manifest: InstallManifest.load(resources))
                print("macOS installer payload verification passed")
                return
            }
            // Explicit test mode uses only the caller's temporary support and destination.
            if let index = args.firstIndex(of: "--install-test"), args.indices.contains(index + 2) {
                let destination = URL(fileURLWithPath: args[index + 1])
                let support = URL(fileURLWithPath: args[index + 2])
                guard destination.path.hasPrefix("/tmp/") || destination.path.hasPrefix("/private/tmp/"), support.path.hasPrefix("/tmp/") || support.path.hasPrefix("/private/tmp/") else { throw InstallerFailure("安装测试必须使用 /tmp 下的隔离目录。") }
                let resources = Bundle.main.resourceURL!
                let manifest = try InstallManifest.load(resources)
                let operation = Installation(resources: resources, manifest: manifest, local: LocalEnvironment(manifest: manifest, support: support, privateRuntimeOnly: args.contains("--private-runtime-test")))
                let installed = try operation.install(parent: destination, desktop: false, launch: false) { print($0) }
                print("Installed isolated test application: \(installed.path)")
                return
            }
            let app = NSApplication.shared
            let delegate = InstallerDelegate()
            if let index = args.firstIndex(of: "--preview"), args.indices.contains(index + 1) { delegate.preview = URL(fileURLWithPath: args[index + 1]) }
            app.delegate = delegate
            app.run()
            withExtendedLifetime(delegate) {}
        } catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
}
