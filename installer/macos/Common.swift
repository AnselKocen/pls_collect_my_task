import Cocoa
import CryptoKit
import Darwin

struct InstallerFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

struct InstallManifest: Decodable {
    struct App: Decodable { let name: String; let version: String }
    struct Runtime: Decodable {
        struct Platform: Decodable { let url: String; let sha256: String; let archiveRoot: String?; let executable: String; let fallbackUrls: [String]? }
        let version: String
        let minimumVersion: String
        let supportedMajors: [Int]
        let platforms: [String: Platform]
    }
    struct Payload: Decodable {
        struct File: Decodable { let path: String; let sha256: String; let bytes: Int }
        let files: [File]
    }
    let schemaVersion: Int
    let app: App
    let runtime: Runtime
    let payload: Payload

    static func load(_ resources: URL) throws -> InstallManifest {
        let value = try JSONDecoder().decode(InstallManifest.self, from: Data(contentsOf: resources.appendingPathComponent("install-manifest.json")))
        guard value.schemaVersion == 1, !value.payload.files.isEmpty else { throw InstallerFailure("安装清单不完整，请重新下载安装包。") }
        return value
    }
}

struct CommandResult { let status: Int32; let output: String }

final class NativeProbeResult {
    let lock = NSLock()
    private var message: String? = "原生健康检查超时"
    func set(_ value: String?) { lock.lock(); message = value; lock.unlock() }
    func get() -> String? { lock.lock(); defer { lock.unlock() }; return message }
}

// Commands and arguments are passed separately. User-selected paths never enter shell code.
@discardableResult
func command(_ executable: String, _ arguments: [String], environment: [String: String]? = nil, timeout: TimeInterval = 60) throws -> CommandResult {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: executable)
    task.arguments = arguments
    task.environment = environment
    task.standardInput = FileHandle.nullDevice
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = pipe
    try task.run()
    let deadline = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
    deadline.schedule(deadline: .now() + timeout)
    deadline.setEventHandler {
        if task.isRunning {
            task.terminate()
            DispatchQueue.global().asyncAfter(deadline: .now() + 1) { if task.isRunning { kill(task.processIdentifier, SIGKILL) } }
        }
    }
    deadline.resume()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    deadline.cancel()
    return CommandResult(status: task.terminationStatus, output: String(data: data, encoding: .utf8) ?? "")
}

func sha256(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hash = SHA256()
    while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty { hash.update(data: data) }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
}

struct LauncherBuildFingerprint: Equatable {
    let executable: String
    let manifest: String
}

func isJournalLauncher(_ application: URL) -> Bool {
    let info = application.appendingPathComponent("Contents/Info.plist")
    guard let values = NSDictionary(contentsOf: info) as? [String: Any] else { return false }
    return values["CFBundleIdentifier"] as? String == "com.memo.journal.browser-launcher"
}

func launcherBuildFingerprint(_ application: URL) throws -> LauncherBuildFingerprint {
    let executable = application.appendingPathComponent("Contents/MacOS/MemoJournal")
    let manifest = application.appendingPathComponent("Contents/Resources/install-manifest.json")
    for item in [executable, manifest] {
        let values = try item.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else {
            throw InstallerFailure("已安装的手帐启动程序不完整，请重新安装后再试。")
        }
    }
    return LauncherBuildFingerprint(executable: try sha256(executable), manifest: try sha256(manifest))
}

func activeLauncherRedirect(currentApplication: URL, recordedApplicationPath: String?) throws -> URL? {
    guard let recordedApplicationPath = recordedApplicationPath, recordedApplicationPath.hasPrefix("/") else { return nil }
    let current = currentApplication.resolvingSymlinksInPath()
    let active = URL(fileURLWithPath: recordedApplicationPath).resolvingSymlinksInPath()
    guard active != current, isJournalLauncher(active) else { return nil }
    // Gatekeeper can launch the downloaded app from an App Translocation path.
    // Its path differs from the installed location even though the build is the
    // same. Reopening the recorded path in that case only relaunches ourselves.
    guard try launcherBuildFingerprint(current) != launcherBuildFingerprint(active) else { return nil }
    return active
}

func relativePathIsSafe(_ value: String) -> Bool {
    !value.isEmpty && !value.hasPrefix("/") && !value.contains("\\") && !value.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
}

func firstInstallationPort(preferred: Int = 3013) -> Int {
    let descriptor = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    guard descriptor >= 0 else { return preferred }
    defer { Darwin.close(descriptor) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    address.sin_port = UInt16(preferred).bigEndian
    func bindAddress() -> Int32 {
        withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
    }
    if bindAddress() == 0 { return preferred }
    // A source checkout or another application can already own this port. Never
    // stop it or reuse its data directory; first installs select a separate port.
    guard errno == EADDRINUSE else { return preferred }
    address.sin_port = 0
    guard bindAddress() == 0 else { return preferred }
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let result = withUnsafeMutablePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            getsockname(descriptor, $0, &length)
        }
    }
    return result == 0 ? Int(UInt16(bigEndian: address.sin_port)) : preferred
}

typealias RuntimeTransfer = (URL, URL, Bool, TimeInterval, @escaping (String) -> Void) throws -> CommandResult

func transferRuntime(_ url: URL, _ partial: URL, _ resume: Bool, _ budget: TimeInterval, _ progress: @escaping (String) -> Void) throws -> CommandResult {
    // curl's built-in --retry truncates its output back to the initial resume
    // offset. Each retry/source is instead a separate invocation below.
    var arguments = ["--fail", "--location", "--proto", "=https", "--proto-redir", "=https", "--tlsv1.2", "--connect-timeout", "10", "--max-time", String(Int(budget)), "--speed-limit", "1024", "--speed-time", "20", "--silent", "--show-error", "--write-out", "\nMEMO_HTTP:%{http_code}\n", "--output", partial.path]
    if resume { arguments += ["--continue-at", "-"] }
    arguments.append(url.absoluteString)
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
    timer.schedule(deadline: .now(), repeating: 1)
    timer.setEventHandler {
        let bytes = ((try? FileManager.default.attributesOfItem(atPath: partial.path)[.size]) as? NSNumber)?.doubleValue ?? 0
        progress(String(format: "正在下载运行环境，已收到 %.1f MB…", bytes / 1_048_576))
    }
    timer.resume()
    defer { timer.cancel() }
    return try command("/usr/bin/curl", arguments, timeout: budget + 10)
}

func runtimeTransferFailure(_ result: CommandResult) -> String {
    switch result.status {
    case 5, 6: return "下载地址暂时无法解析"
    case 7: return "无法连接下载地址"
    case 18, 56: return "下载连接中断"
    case 22: return "下载服务暂时不可用"
    case 28: return "下载超时或速度过慢"
    case 33: return "下载服务不支持当前续传位置"
    case 35, 60, 77: return "无法建立安全下载连接"
    default: return "下载未完成（错误码 \(result.status)）"
    }
}

// Transfers are injectable so the real retry state machine can also be tested
// without a slow/unreliable internet connection or any user's data directory.
func obtainRuntimeArchive(_ archive: URL, expectedSHA: String, sources: [URL], log: URL, progress: @escaping (String) -> Void, transfer: RuntimeTransfer = transferRuntime) throws {
    let fm = FileManager.default
    func valid(_ item: URL) -> Bool { fm.fileExists(atPath: item.path) && (try? sha256(item)) == expectedSHA.lowercased() }
    func record(_ message: String) {
        let timestamp = ISO8601DateFormatter().string(from: Date())
        var previous = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
        if previous.utf8.count > 64 * 1024 { previous = String(previous.suffix(32 * 1024)) }
        try? fm.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? (previous + timestamp + " " + message + "\n").write(to: log, atomically: true, encoding: .utf8)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: log.path)
    }
    if valid(archive) { progress("正在使用已校验的运行环境下载缓存…"); return }
    if fm.fileExists(atPath: archive.path) { try fm.removeItem(at: archive) }
    let partial = archive.appendingPathExtension("partial")
    var failure = "没有可用的下载地址"
    for (index, source) in sources.enumerated() {
        progress(index == 0 ? "正在连接运行环境下载地址…" : "正在切换备用下载地址…")
        // A resume refusal or a mixed/corrupt partial gets one clean attempt at
        // the same source. Otherwise preserve received bytes for the next one.
        for attempt in 0..<2 {
            if valid(partial) { try fm.moveItem(at: partial, to: archive); record("verified cache promoted"); return }
            let bytes = ((try? fm.attributesOfItem(atPath: partial.path)[.size]) as? NSNumber)?.int64Value ?? 0
            let budget: TimeInterval = index == 0 && sources.count > 1 ? 45 : 180
            record("source=\(source.absoluteString) resumeBytes=\(bytes) attempt=\(attempt + 1)")
            let result: CommandResult
            do { result = try transfer(source, partial, bytes > 0, budget, progress) }
            catch { failure = error.localizedDescription; record("process error=\(failure)"); break }
            record("exit=\(result.status) response=\(String(result.output.suffix(1200)).replacingOccurrences(of: "\n", with: " "))")
            // A late connection-close error must not discard an already complete,
            // authenticated file. Its pinned hash decides whether it can run.
            if valid(partial) { try fm.moveItem(at: partial, to: archive); record("official SHA256 matched"); return }
            let rangeRefused = result.status == 33 || (result.status == 22 && result.output.contains("MEMO_HTTP:416"))
            if result.status == 0 || rangeRefused {
                failure = rangeRefused ? "下载服务拒绝续传，已重新准备下载" : "下载文件校验未通过"
                try? fm.removeItem(at: partial)
                record("partial reset: \(failure)")
                if attempt == 0 { continue }
            } else { failure = runtimeTransferFailure(result) }
            break
        }
    }
    record("failed: \(failure)")
    throw InstallerFailure("运行环境下载未完成：\(failure)。已收到的部分会保留，重试会继续下载。\n\n详细记录：\(log.path)")
}

func verifyPayload(_ directory: URL, manifest: InstallManifest, progress: (String) -> Void = { _ in }) throws {
    let fm = FileManager.default
    var expected = Set<String>()
    for (index, file) in manifest.payload.files.enumerated() {
        guard relativePathIsSafe(file.path), expected.insert(file.path).inserted,
              file.sha256.range(of: "^[a-fA-F0-9]{64}$", options: .regularExpression) != nil else {
            throw InstallerFailure("安装清单包含无效路径，请重新下载安装包。")
        }
        let item = directory.appendingPathComponent(file.path)
        let info = try item.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true,
              info.fileSize == file.bytes, try sha256(item) == file.sha256.lowercased() else {
            throw InstallerFailure("程序文件校验失败：\(file.path)。请重新下载安装包。")
        }
        if index % 100 == 0 { progress("正在检查程序文件（\(index + 1)/\(manifest.payload.files.count)）…") }
    }
    guard let entries = fm.enumerator(at: directory, includingPropertiesForKeys: [.isSymbolicLinkKey, .isRegularFileKey]) else { throw InstallerFailure("无法读取程序文件。") }
    let canonicalRoot = directory.resolvingSymlinksInPath().path
    for case let item as URL in entries {
        let info = try item.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey])
        guard info.isSymbolicLink != true else { throw InstallerFailure("安装包包含不受支持的符号链接。") }
        if info.isRegularFile == true {
            let canonicalPath = item.resolvingSymlinksInPath().path
            guard canonicalPath.hasPrefix(canonicalRoot + "/") else { throw InstallerFailure("安装包包含目录外的文件。") }
            let relative = String(canonicalPath.dropFirst(canonicalRoot.count + 1))
            guard expected.contains(relative) else { throw InstallerFailure("安装包包含未登记文件：\(relative)。") }
        }
    }
}

final class LocalEnvironment {
    let manifest: InstallManifest
    let support: URL
    let fm = FileManager.default
    let baseEnvironment: [String: String]
    let port: Int
    let privateRuntimeOnly: Bool
    let applicationDirectories: [URL]
    var data: URL { support.appendingPathComponent("data") }
    var config: URL { support.appendingPathComponent("config") }
    var control: URL { support.appendingPathComponent("control") }
    var runtimeStore: URL { support.appendingPathComponent("runtime") }
    var runtimeRecord: URL { support.appendingPathComponent("runtime.json") }
    var lockFile: URL { support.appendingPathComponent("launcher.lock") }
    var browserURL: URL { URL(string: "http://localhost:\(port)")! }
    func newBrowserLaunchURL() -> URL {
        var value = URLComponents(url: browserURL, resolvingAgainstBaseURL: false)!
        value.queryItems = [URLQueryItem(name: "launch", value: UUID().uuidString)]
        return value.url!
    }
    var architecture: String {
        #if arch(arm64)
        return "arm64"
        #else
        return "x64"
        #endif
    }

    init(manifest: InstallManifest, support: URL? = nil, environment: [String: String] = ProcessInfo.processInfo.environment, privateRuntimeOnly: Bool = false, applicationDirectories: [URL]? = nil) {
        self.manifest = manifest
        self.privateRuntimeOnly = privateRuntimeOnly && support != nil
        self.support = support ?? fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/记忆手帐")
        self.applicationDirectories = applicationDirectories ?? [URL(fileURLWithPath: "/Applications"), fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
        var env = environment
        let usual = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", fm.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path]
        env["PATH"] = ((env["PATH"] ?? "").split(separator: ":").map(String.init) + usual).joined(separator: ":")
        env.removeValue(forKey: "NODE_OPTIONS")
        self.baseEnvironment = env
        // Persisted launcher settings are only read; user data is never migrated or removed.
        let settings = (try? Data(contentsOf: self.support.appendingPathComponent("launcher.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let state = (try? Data(contentsOf: self.support.appendingPathComponent("control/.server-state.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let saved = (settings?["port"] as? Int).flatMap { (1024...65535).contains($0) ? $0 : nil }
            ?? (state?["port"] as? Int).flatMap { (1024...65535).contains($0) ? $0 : nil }
        self.port = saved ?? firstInstallationPort()
    }

    func prepareDirectories() throws {
        for directory in [support, data, config, control, runtimeStore] {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
    }

    func recordLauncherEvent(_ message: String) {
        // Callers pass fixed lifecycle messages, never model output or records.
        let file = control.appendingPathComponent("launcher.log")
        var previous = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        if previous.utf8.count > 64 * 1024 { previous = String(previous.suffix(32 * 1024)) }
        let line = ISO8601DateFormatter().string(from: Date()) + " " + message + "\n"
        try? (previous + line).write(to: file, atomically: true, encoding: .utf8)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    func environment() -> [String: String] {
        var env = baseEnvironment
        var seen = Set<String>()
        let bins = (baseEnvironment["PATH"] ?? "").split(separator: ":").map(String.init) + candidates().map { URL(fileURLWithPath: $0).deletingLastPathComponent().path }
        env["PATH"] = bins.filter { seen.insert($0).inserted }.joined(separator: ":")
        env["MEMO_DATA_DIR"] = data.path
        env["MEMO_CONFIG_DIR"] = config.path
        env["MEMO_CONTROL_DIR"] = control.path
        env["MEMO_BROWSER_LAUNCHER"] = "1"
        env["PORT"] = String(port)
        return env
    }

    func compatibleNode(_ path: String) -> Bool {
        guard fm.isExecutableFile(atPath: path) else { return false }
        let accepted = manifest.runtime.supportedMajors.map(String.init).joined(separator: ",")
        let minimum = manifest.runtime.minimumVersion.split(separator: ".").compactMap { Int($0) }
        guard minimum.count == 3 else { return false }
        let script = "const v=process.versions.node.split('.').map(Number);if(![\(accepted)].includes(v[0])||v[0]<\(minimum[0])||(v[0]===\(minimum[0])&&(v[1]<\(minimum[1])||(v[1]===\(minimum[1])&&v[2]<\(minimum[2])))))process.exit(2);const s=require('node:sqlite');if(typeof s.DatabaseSync!=='function'||typeof s.backup!=='function')process.exit(3);const d=new s.DatabaseSync(':memory:');d.exec('CREATE TABLE probe(value TEXT)');d.close();console.log('MEMO_NODE_OK')"
        guard let result = try? command(path, ["-e", script], environment: baseEnvironment, timeout: 8) else { return false }
        return result.status == 0 && result.output.contains("MEMO_NODE_OK")
    }

    func candidates() -> [String] {
        let home = fm.homeDirectoryForCurrentUser
        if privateRuntimeOnly { return [runtimeStore.appendingPathComponent("node-v\(manifest.runtime.version)-darwin-\(architecture)/bin/node").path] }
        var paths: [String] = []
        if let record = try? Data(contentsOf: runtimeRecord), let value = try? JSONSerialization.jsonObject(with: record) as? [String: Any], let node = value["nodePath"] as? String { paths.append(node) }
        paths.append(runtimeStore.appendingPathComponent("node-v\(manifest.runtime.version)-darwin-\(architecture)/bin/node").path)
        paths += (baseEnvironment["PATH"] ?? "").split(separator: ":").filter { !$0.isEmpty }.map { String($0) + "/node" }
        paths += [".volta/bin/node", ".local/share/mise/installs/node/current/bin/node", ".local/share/fnm/aliases/default/bin/node"].map { home.appendingPathComponent($0).path }
        // Finder does not inherit the terminal's PATH. Some installed applications
        // provide a genuine standalone Node binary there; probe it before reuse.
        for directory in applicationDirectories {
            for app in ["ChatGPT.app", "Codex.app"] {
                paths.append(directory.appendingPathComponent(app + "/Contents/Resources/node").path)
            }
        }
        for root in [".nvm/versions/node", ".local/share/mise/installs/node", "Library/Application Support/fnm/node-versions"] {
            let directory = home.appendingPathComponent(root)
            let versions = ((try? fm.contentsOfDirectory(atPath: directory.path)) ?? []).sorted { $0.compare($1, options: .numeric) == .orderedDescending }
            paths += versions.map { directory.appendingPathComponent($0).appendingPathComponent(root.contains("fnm") ? "installation/bin/node" : "bin/node").path }
        }
        var seen = Set<String>()
        return paths.filter { $0.hasPrefix("/") && seen.insert($0).inserted }
    }

    func saveNode(_ path: String, source: String) throws {
        let record: [String: Any] = ["nodePath": URL(fileURLWithPath: path).resolvingSymlinksInPath().path, "source": source, "runtimeVersion": manifest.runtime.version]
        try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]).write(to: runtimeRecord, options: .atomic)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: runtimeRecord.path)
    }

    func findExistingNode(progress: (String) -> Void = { _ in }) throws -> String? {
        progress("正在检查已有运行环境…")
        for candidate in candidates() where compatibleNode(candidate) {
            try saveNode(candidate, source: candidate.hasPrefix(runtimeStore.path + "/") ? "private" : "existing")
            return URL(fileURLWithPath: candidate).resolvingSymlinksInPath().path
        }
        return nil
    }

    func ensureNode(progress: @escaping (String) -> Void) throws -> String {
        try prepareDirectories()
        if let path = try findExistingNode(progress: progress) { progress("已找到可用运行环境，无需下载。") ; return path }
        let key = "darwin-\(architecture)"
        guard let runtime = manifest.runtime.platforms[key], let url = URL(string: runtime.url),
              url.scheme == "https", url.host == "nodejs.org", url.path.hasPrefix("/dist/"),
              runtime.sha256.range(of: "^[a-fA-F0-9]{64}$", options: .regularExpression) != nil,
              let archiveRoot = runtime.archiveRoot, relativePathIsSafe(archiveRoot), relativePathIsSafe(runtime.executable) else {
            throw InstallerFailure("安装包缺少当前电脑的运行环境信息，请重新下载对应安装包。")
        }
        let downloads = runtimeStore.appendingPathComponent("downloads")
        try fm.createDirectory(at: downloads, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let archive = downloads.appendingPathComponent(url.lastPathComponent)
        let downloadLock = Darwin.open(archive.appendingPathExtension("lock").path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
        guard downloadLock >= 0 else { throw InstallerFailure("无法创建运行环境下载缓存，请检查用户目录权限。") }
        defer { flock(downloadLock, LOCK_UN); Darwin.close(downloadLock) }
        var acquired = false
        let lockDeadline = Date().addingTimeInterval(930)
        while Date() < lockDeadline {
            if flock(downloadLock, LOCK_EX | LOCK_NB) == 0 { acquired = true; break }
            progress("另一份安装器正在准备运行环境，请稍等…")
            Thread.sleep(forTimeInterval: 1)
        }
        guard acquired else { throw InstallerFailure("另一份安装器仍在下载运行环境，请稍后重试。") }
        if let path = try findExistingNode(progress: progress) { return path }
        progress("未找到兼容运行环境，正在下载手帐专用版本…")
        let staging = runtimeStore.appendingPathComponent(".download-" + UUID().uuidString)
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staging) }
        let suffix = "v\(manifest.runtime.version)/\(url.lastPathComponent)"
        let allowed = Set(["https://cdn.npmmirror.com/binaries/node/" + suffix, "https://registry.npmmirror.com/-/binary/node/" + suffix])
        let fallbacks = try (runtime.fallbackUrls ?? []).map { text -> URL in
            guard allowed.contains(text), let item = URL(string: text) else { throw InstallerFailure("备用运行环境地址无效，请重新下载安装包。") }
            return item
        }
        try obtainRuntimeArchive(archive, expectedSHA: runtime.sha256, sources: [url] + fallbacks, log: control.appendingPathComponent("runtime-download.log"), progress: progress)
        progress("正在校验下载的运行环境…")
        guard try sha256(archive) == runtime.sha256.lowercased() else { throw InstallerFailure("运行环境校验失败，请重新安装。未使用这份下载文件。") }
        let listing = try command("/usr/bin/tar", ["-tzf", archive.path], timeout: 30)
        guard listing.status == 0, listing.output.split(separator: "\n").allSatisfy({ line in
            let value = String(line).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return !line.hasPrefix("/") && relativePathIsSafe(value) && (value == archiveRoot || value.hasPrefix(archiveRoot + "/"))
        }) else { throw InstallerFailure("运行环境压缩包格式无效。") }
        let unpack = try command("/usr/bin/tar", ["-xzf", archive.path, "-C", staging.path, archiveRoot + "/bin/node", archiveRoot + "/LICENSE"], timeout: 60)
        let extracted = staging.appendingPathComponent(archiveRoot)
        guard unpack.status == 0, compatibleNode(extracted.appendingPathComponent(runtime.executable).path) else { throw InstallerFailure("下载的运行环境无法在这台电脑上运行。") }
        let destination = runtimeStore.appendingPathComponent(archiveRoot)
        let prior = runtimeStore.appendingPathComponent(".previous-" + UUID().uuidString)
        let existed = fm.fileExists(atPath: destination.path)
        if existed { try fm.moveItem(at: destination, to: prior) }
        do { try fm.moveItem(at: extracted, to: destination) }
        catch { if existed { try? fm.moveItem(at: prior, to: destination) }; throw error }
        if existed { try? fm.removeItem(at: prior) }
        let node = destination.appendingPathComponent(runtime.executable).path
        try saveNode(node, source: "private")
        progress("专用运行环境已准备好。")
        return node
    }

    @discardableResult
    func service(_ action: String, app: URL, node: String) throws -> CommandResult {
        let script = app.appendingPathComponent("service-control.js")
        guard fm.fileExists(atPath: script.path), ["start", "stop"].contains(action) else { throw InstallerFailure("本地启动文件缺失，请重新安装手帐。") }
        var env = environment()
        env["PATH"] = URL(fileURLWithPath: node).deletingLastPathComponent().path + ":" + (env["PATH"] ?? "")
        let result = try command(node, [script.path, action], environment: env, timeout: 75)
        guard result.status == 0 else { throw InstallerFailure(result.output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "本地服务\(action == "start" ? "启动" : "退出")失败，请稍后重试。" : result.output.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return result
    }

    func existingServiceNeedsStop() -> Bool {
        fm.fileExists(atPath: control.appendingPathComponent(".server-state.json").path) || fm.fileExists(atPath: control.appendingPathComponent(".server.pid").path)
    }

    func matchesServiceHealth(_ health: [String: Any]) -> Bool {
        guard let bytes = try? Data(contentsOf: control.appendingPathComponent(".server-state.json")),
              let state = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              health["application"] as? String == "memo-journal", health["protocol"] as? Int == 1,
              health["ready"] as? Bool == true, state["port"] as? Int == port,
              let pid = state["pid"] as? Int, pid > 0, health["pid"] as? Int == pid,
              let instance = state["instanceId"] as? String, !instance.isEmpty, health["instanceId"] as? String == instance,
              let dataID = state["dataId"] as? String, !dataID.isEmpty, health["dataId"] as? String == dataID else { return false }
        return true
    }

    func verifyNativeHealth() throws {
        let semaphore = DispatchSemaphore(value: 0)
        let result = NativeProbeResult()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 8
        configuration.timeoutIntervalForResource = 10
        let session = URLSession(configuration: configuration)
        let task = session.dataTask(with: browserURL.appendingPathComponent("api/health")) { bytes, response, error in
            defer { semaphore.signal() }
            if let error = error { result.set(error.localizedDescription); return }
            guard let response = response as? HTTPURLResponse, response.statusCode == 200,
                  let bytes = bytes, let health = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any], self.matchesServiceHealth(health) else { result.set("本机服务身份核验失败"); return }
            result.set(nil)
        }
        task.resume()
        if semaphore.wait(timeout: .now() + 12) == .timedOut { task.cancel() }
        session.invalidateAndCancel()
        if let message = result.get() { throw InstallerFailure("原生健康检查无法访问本机服务：\(message)") }
    }
}

func launcherInfo(_ name: String, version: String) -> [String: Any] {
    // Explicit version handoff needs a second launcher briefly; flock owns backend exclusivity.
    ["CFBundleDevelopmentRegion":"zh_CN", "CFBundleExecutable":"MemoJournal", "CFBundleIdentifier":"com.memo.journal.browser-launcher", "CFBundleInfoDictionaryVersion":"6.0", "CFBundleName":name, "CFBundleDisplayName":name, "CFBundlePackageType":"APPL", "CFBundleShortVersionString":version, "CFBundleVersion":version, "CFBundleIconFile":"icon.icns", "LSMinimumSystemVersion":"11.0", "LSUIElement":true, "NSUserNotificationAlertStyle":"alert", "NSHighResolutionCapable":true]
}

func commonSelfTest() throws {
    guard relativePathIsSafe("node_modules/express/index.js"), !relativePathIsSafe("../data"), !relativePathIsSafe("/private/data"), !relativePathIsSafe("a//b"), !relativePathIsSafe("a/../b"), !relativePathIsSafe("a\\b") else { throw InstallerFailure("路径检查失败") }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("memo-macos-selftest-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let file = root.appendingPathComponent("fixture.txt")
    try Data("abc".utf8).write(to: file)
    guard try sha256(file) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" else { throw InstallerFailure("SHA256 检查失败") }
    let manifestJSON = """
    {"schemaVersion":1,"app":{"name":"test","version":"1.1.0"},"runtime":{"version":"22.23.5","minimumVersion":"22.16.0","supportedMajors":[22,24],"platforms":{}},"payload":{"files":[{"path":"fixture.txt","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","bytes":3}]}}
    """
    let manifest = try JSONDecoder().decode(InstallManifest.self, from: Data(manifestJSON.utf8))
    try verifyPayload(root, manifest: manifest)
    try Data("bad".utf8).write(to: file)
    var rejected = false
    do { try verifyPayload(root, manifest: manifest) } catch { rejected = true }
    guard rejected else { throw InstallerFailure("损坏文件未被拦截") }
    try launcherRoutingSelfTest(root.appendingPathComponent("launcher-routing"))
    let environment = LocalEnvironment(manifest: manifest, support: root.appendingPathComponent("isolated"), environment: ["PATH":"/usr/bin:/bin"])
    try environment.prepareDirectories()
    guard environment.environment()["MEMO_BROWSER_LAUNCHER"] == "1", environment.environment()["MEMO_DATA_DIR"]!.hasPrefix(root.path) else { throw InstallerFailure("隔离目录检查失败") }
    let firstLaunch = environment.newBrowserLaunchURL(), secondLaunch = environment.newBrowserLaunchURL()
    guard firstLaunch != secondLaunch, URLComponents(url:firstLaunch, resolvingAgainstBaseURL:false)?.queryItems?.first?.name == "launch", firstLaunch.host == "localhost" else { throw InstallerFailure("每次启动的网页标识未更新") }
    let state: [String: Any] = ["pid":123,"port":environment.port,"instanceId":"test-instance","dataId":"test-data"]
    try JSONSerialization.data(withJSONObject: state).write(to: environment.control.appendingPathComponent(".server-state.json"))
    let health: [String: Any] = ["application":"memo-journal","protocol":1,"ready":true,"pid":123,"instanceId":"test-instance","dataId":"test-data"]
    var otherHealth = health; otherHealth["instanceId"] = "someone-else"
    guard environment.matchesServiceHealth(health), !environment.matchesServiceHealth(otherHealth) else { throw InstallerFailure("服务身份核验失败") }
    let value = try command("/usr/bin/printf", ["%s", "path with spaces; $(not-a-command)"], timeout: 5)
    guard value.status == 0, value.output == "path with spaces; $(not-a-command)" else { throw InstallerFailure("参数转义检查失败") }
    try runtimeDownloadSelfTest(root.appendingPathComponent("downloads-test"))
    let bundled = LocalEnvironment(manifest: manifest, support: root.appendingPathComponent("bundled-test"), environment: ["PATH":"/usr/bin:/bin"], applicationDirectories: [root.appendingPathComponent("Applications")])
    guard bundled.candidates().contains(root.appendingPathComponent("Applications/ChatGPT.app/Contents/Resources/node").path) else { throw InstallerFailure("未检测到应用内的独立 Node 路径") }
    print("macOS common self-test passed: path validation, SHA256, tamper rejection, launcher build routing, private directories, service identity, literal process arguments, bundled runtime discovery, download retries and recovery")
}

func launcherRoutingSelfTest(_ root: URL) throws {
    let fm = FileManager.default
    guard launcherInfo("test", version: "2.0.1")["LSMultipleInstancesProhibited"] as? Bool != true else {
        throw InstallerFailure("启动器禁止版本交接所需的新进程")
    }
    func fixture(_ name: String, identifier: String = "com.memo.journal.browser-launcher", binary: String = "launcher-build-2", manifest: String = "manifest-build-2") throws -> URL {
        let app = root.appendingPathComponent(name)
        try fm.createDirectory(at: app.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
        try fm.createDirectory(at: app.appendingPathComponent("Contents/Resources"), withIntermediateDirectories: true)
        let info = try PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier":identifier], format: .xml, options: 0)
        try info.write(to: app.appendingPathComponent("Contents/Info.plist"))
        try Data(binary.utf8).write(to: app.appendingPathComponent("Contents/MacOS/MemoJournal"))
        try Data(manifest.utf8).write(to: app.appendingPathComponent("Contents/Resources/install-manifest.json"))
        return app
    }
    let active = try fixture("installed/记忆手帐.app")
    let resolvedActive = active.resolvingSymlinksInPath()
    let translocated = try fixture("AppTranslocation/synthetic/d/记忆手帐.app")
    guard try activeLauncherRedirect(currentApplication: translocated, recordedApplicationPath: active.path) == nil,
          try activeLauncherRedirect(currentApplication: active, recordedApplicationPath: active.path) == nil else {
        throw InstallerFailure("同一构建的转置路径被错误重定向")
    }
    let oldBinary = try fixture("old-binary/记忆手帐.app", binary: "launcher-build-1")
    let oldManifest = try fixture("old-payload/记忆手帐.app", manifest: "manifest-build-1")
    guard try activeLauncherRedirect(currentApplication: oldBinary, recordedApplicationPath: active.path) == resolvedActive,
          try activeLauncherRedirect(currentApplication: oldManifest, recordedApplicationPath: active.path) == resolvedActive else {
        throw InstallerFailure("旧构建没有跟随当前安装位置")
    }
    let unrelated = try fixture("unrelated/记忆手帐.app", identifier: "example.other-application", binary: "unrelated")
    guard try activeLauncherRedirect(currentApplication: translocated, recordedApplicationPath: root.appendingPathComponent("missing.app").path) == nil,
          try activeLauncherRedirect(currentApplication: translocated, recordedApplicationPath: unrelated.path) == nil,
          try activeLauncherRedirect(currentApplication: translocated, recordedApplicationPath: "relative/记忆手帐.app") == nil else {
        throw InstallerFailure("无效的活动安装记录触发了重定向")
    }
    let incomplete = try fixture("incomplete/记忆手帐.app", binary: "other")
    try fm.removeItem(at: incomplete.appendingPathComponent("Contents/Resources/install-manifest.json"))
    var incompleteRejected = false
    do { _ = try activeLauncherRedirect(currentApplication: translocated, recordedApplicationPath: incomplete.path) }
    catch { incompleteRejected = true }
    guard incompleteRejected else { throw InstallerFailure("不完整的活动安装目标未被拒绝") }
    print("Launcher routing self-test passed: translocated same build, changed executable, changed manifest, missing/foreign target and incomplete target")
}

func runtimeDownloadSelfTest(_ root: URL) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    let content = Data("a fully verified runtime".utf8)
    let hash = SHA256.hash(data: content).map { String(format:"%02x",$0) }.joined()
    let sources = [URL(string:"https://nodejs.org/dist/test/runtime.tar.gz")!,URL(string:"https://cdn.npmmirror.com/binaries/node/test/runtime.tar.gz")!]
    let log = root.appendingPathComponent("runtime-download.log")
    let noProgress: (String) -> Void = { _ in }
    func assert(_ condition: Bool, _ message: String) throws { if !condition { throw InstallerFailure(message) } }
    func item(_ name: String) -> URL { root.appendingPathComponent(name + ".tar.gz") }

    let resumed = item("resumed"), resumedPartial = resumed.appendingPathExtension("partial")
    try content.prefix(3).write(to: resumedPartial)
    var calls = 0
    try obtainRuntimeArchive(resumed, expectedSHA: hash, sources: sources, log: log, progress: noProgress) { _, partial, resume, _, _ in
        calls += 1
        try assert(resume, "切换下载源时丢失续传位置")
        if calls == 1 { try content.prefix(9).write(to: partial); return CommandResult(status:28,output:"timeout") }
        try assert((try Data(contentsOf: partial)).count == 9, "失败下载被截回了初始位置")
        try content.write(to: partial)
        return CommandResult(status:0,output:"MEMO_HTTP:206")
    }
    try assert(calls == 2 && (try? sha256(resumed)) == hash, "续传切源失败")

    for code in [Int32(33),Int32(22)] {
        let target = item("range-\(code)")
        try content.prefix(3).write(to: target.appendingPathExtension("partial"))
        var attempt = 0
        try obtainRuntimeArchive(target, expectedSHA: hash, sources: [sources[0]], log: log, progress: noProgress) { _, partial, resume, _, _ in
            attempt += 1
            if attempt == 1 { try assert(resume,"未尝试续传"); return CommandResult(status:code,output:"MEMO_HTTP:416") }
            try assert(!resume && !fm.fileExists(atPath:partial.path), "续传被拒绝后没有从头恢复")
            try content.write(to: partial)
            return CommandResult(status:0,output:"MEMO_HTTP:200")
        }
        try assert(attempt == 2 && (try? sha256(target)) == hash,"Range 拒绝恢复失败")
    }

    let corrupt = item("corrupt")
    try Data("untrusted partial".utf8).write(to: corrupt.appendingPathExtension("partial"))
    var cleanAttempts = 0
    try obtainRuntimeArchive(corrupt, expectedSHA:hash,sources:[sources[0]],log:log,progress:noProgress) { _, partial, resume, _, _ in
        cleanAttempts += 1
        if cleanAttempts == 1 { try Data("wrong complete runtime".utf8).write(to:partial) }
        else { try assert(!resume,"校验失败后沿用了坏的分段");try content.write(to:partial) }
        return CommandResult(status:0,output:"MEMO_HTTP:200")
    }
    try assert(cleanAttempts == 2 && (try? sha256(corrupt)) == hash,"校验失败没有执行干净重试")

    let late = item("late-error")
    try obtainRuntimeArchive(late,expectedSHA:hash,sources:[sources[0]],log:log,progress:noProgress) { _, partial, _, _, _ in
        try content.write(to:partial)
        return CommandResult(status:56,output:"late connection close")
    }
    try obtainRuntimeArchive(late,expectedSHA:hash,sources:[sources[0]],log:log,progress:noProgress) { _, _, _, _, _ in
        throw InstallerFailure("已验证缓存不应重新下载")
    }
    let failure = item("failed")
    var rejected = false
    do {
        try obtainRuntimeArchive(failure,expectedSHA:hash,sources:sources,log:log,progress:noProgress) { _, partial, _, _, _ in
            try content.prefix(4).write(to:partial)
            return CommandResult(status:28,output:"curl timeout")
        }
    } catch { rejected = error.localizedDescription.contains(log.path) }
    try assert(rejected && !fm.fileExists(atPath:failure.path) && fm.fileExists(atPath:failure.appendingPathExtension("partial").path),"失败下载没有保留进度或未拒绝执行")
    try assert((try String(contentsOf:log)).contains("exit=28"),"失败原因没有写入日志")
    print("Runtime download self-test passed: preserved partial, source fallback, 33/416 recovery, corrupt mixed partial, authenticated late completion, cache reuse, failure log")
}
