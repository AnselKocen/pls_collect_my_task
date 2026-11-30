import Cocoa
import UserNotifications

func notificationMain(_ operation: @escaping () -> Void) {
    if Thread.isMainThread { operation() } else { DispatchQueue.main.async(execute: operation) }
}

private func notificationOnce<T>(timeout: TimeInterval, fallback: @escaping () -> T, completion: @escaping (T) -> Void) -> (T) -> Void {
    let lock = NSLock(); var finished = false
    let finish: (T) -> Void = { value in
        lock.lock(); let first = !finished; finished = true; lock.unlock()
        if first { completion(value) }
    }
    DispatchQueue.global().asyncAfter(deadline:.now() + timeout) { finish(fallback()) }
    return finish
}

struct ReminderIdentity: Equatable {
    let pid: Int
    let instanceId: String
    let dataId: String
    init?(_ json: [String: Any]) {
        guard json["application"] as? String == "memo-journal", json["protocol"] as? Int == 1,
              json["ready"] as? Bool == true, let pid = json["pid"] as? Int, pid > 0,
              let instance = json["instanceId"] as? String, !instance.isEmpty,
              let data = json["dataId"] as? String, !data.isEmpty else { return nil }
        self.pid = pid; self.instanceId = instance; self.dataId = data
    }
}

struct ReminderLease {
    let notificationId: String
    let leaseToken: String
    let message: String
    init(notificationId: String, leaseToken: String, message: String) { self.notificationId = notificationId; self.leaseToken = leaseToken; self.message = message }
    init?(_ json: [String: Any]) {
        guard let id = json["notificationId"] as? String, !id.isEmpty,
              let token = json["leaseToken"] as? String, !token.isEmpty,
              let message = json["message"] as? String, !message.isEmpty else { return nil }
        self.init(notificationId: id, leaseToken: token, message: message)
    }
}

protocol JournalNotificationCenter {
    func authorized(_ completion: @escaping (Bool) -> Void)
    func submittedIdentifiers(_ completion: @escaping (Result<Set<String>, Error>) -> Void)
    func submit(_ lease: ReminderLease, completion: @escaping (Error?) -> Void)
}

protocol JournalNotificationBackend {
    func health(_ completion: @escaping (Result<ReminderIdentity, Error>) -> Void)
    func claim(_ identity: ReminderIdentity, completion: @escaping (Result<ReminderLease?, Error>) -> Void)
    func acknowledge(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void)
    func release(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void)
    func enqueueTest(_ identity: ReminderIdentity, completion: @escaping (Result<String, Error>) -> Void)
}

final class SystemJournalNotificationCenter: JournalNotificationCenter {
    let center: UNUserNotificationCenter
    init(_ center: UNUserNotificationCenter = .current()) { self.center = center }
    func authorized(_ completion: @escaping (Bool) -> Void) {
        let finish = notificationOnce(timeout:10, fallback:{ false }, completion:completion)
        center.getNotificationSettings { settings in finish(settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional) }
    }
    func submittedIdentifiers(_ completion: @escaping (Result<Set<String>, Error>) -> Void) {
        let finish = notificationOnce(timeout:10, fallback:{ Result<Set<String>,Error>.failure(InstallerFailure("系统通知对账暂未响应，本次未领取提醒。")) }, completion:completion)
        center.getPendingNotificationRequests { requests in
            self.center.getDeliveredNotifications { delivered in finish(.success(Set(requests.map(\.identifier) + delivered.map { $0.request.identifier }))) }
        }
    }
    func submit(_ lease: ReminderLease, completion: @escaping (Error?) -> Void) {
        let content = UNMutableNotificationContent()
        content.title = "记忆手帐"; content.body = lease.message; content.sound = .default
        let request = UNNotificationRequest(identifier: lease.notificationId, content: content, trigger: nil)
        // A timeout is not proof of rejection. Keep this lease and shutdown
        // waiting for the real OS callback, including a late successful callback.
        center.add(request, withCompletionHandler: completion)
    }
}

final class NativeReminderBackend: JournalNotificationBackend {
    let local: LocalEnvironment
    let session: URLSession
    init(_ local: LocalEnvironment, session: URLSession? = nil) {
        self.local = local
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 8; configuration.timeoutIntervalForResource = 12
        self.session = session ?? URLSession(configuration: configuration)
    }
    func request(_ path: String, identity: ReminderIdentity? = nil, body: [String: Any]? = nil, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        var request = URLRequest(url: local.browserURL.appendingPathComponent(path))
        request.setValue("launcher", forHTTPHeaderField: "X-Memo-Notifications")
        if let body = body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var value = body
            if let identity = identity { value["expectedInstanceId"] = identity.instanceId; value["expectedDataId"] = identity.dataId }
            do { request.httpBody = try JSONSerialization.data(withJSONObject: value) }
            catch { completion(.failure(error)); return }
        }
        session.dataTask(with: request) { data, response, error in
            let result: Result<[String: Any], Error>
            if let error = error { result = .failure(error) }
            else if (response as? HTTPURLResponse)?.statusCode != 200 {
                let status = (response as? HTTPURLResponse).map { String($0.statusCode) } ?? "无效响应"
                result = .failure(InstallerFailure("通知接口 \(path) 返回 HTTP \(status)，队列会保留供重试。"))
            }
            else if let data = data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let expected = identity {
                    guard let raw = json["identity"] as? [String: Any], ReminderIdentity(raw) == expected, self.local.matchesServiceHealth(raw) else { notificationMain { completion(.failure(InstallerFailure("通知响应的服务身份已变化，未确认或删除提醒。"))) }; return }
                }
                result = .success(json)
            } else { result = .failure(InstallerFailure("通知接口返回了无效内容，未确认或删除提醒。")) }
            notificationMain { completion(result) }
        }.resume()
    }
    func health(_ completion: @escaping (Result<ReminderIdentity, Error>) -> Void) {
        request("api/health") { result in
            completion(result.flatMap { json in
                guard self.local.matchesServiceHealth(json), let identity = ReminderIdentity(json) else { return .failure(InstallerFailure("本机通知服务身份核验失败。")) }
                return .success(identity)
            })
        }
    }
    func claim(_ identity: ReminderIdentity, completion: @escaping (Result<ReminderLease?, Error>) -> Void) {
        request("api/scheduled/claim", identity: identity, body: ["consumer":"macos", "limit":1]) { result in
            completion(result.flatMap { json in
                guard let pending = json["pending"] as? [[String: Any]], pending.count <= 1 else { return .failure(InstallerFailure("通知租约响应无效，未投递提醒。")) }
                guard let first = pending.first else { return .success(nil) }
                guard let lease = ReminderLease(first) else { return .failure(InstallerFailure("通知租约字段无效，未投递提醒。")) }
                return .success(lease)
            })
        }
    }
    func finish(_ action: String, _ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) {
        request("api/scheduled/" + action, identity: identity, body: ["notificationId":lease.notificationId,"leaseToken":lease.leaseToken]) { result in
            completion(result.flatMap { json in json["ok"] as? Bool == true ? .success(()) : .failure(InstallerFailure("通知\(action)未确认，队列会保留供重试。")) })
        }
    }
    func acknowledge(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) { finish("ack", lease, identity: identity, completion: completion) }
    func release(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) { finish("release", lease, identity: identity, completion: completion) }
    func enqueueTest(_ identity: ReminderIdentity, completion: @escaping (Result<String, Error>) -> Void) {
        request("api/scheduled/test", identity: identity, body: [:]) { result in
            completion(result.flatMap { json in
                guard json["ok"] as? Bool == true, let id = json["notificationId"] as? String, !id.isEmpty else { return .failure(InstallerFailure("测试通知未能加入队列。")) }
                return .success(id)
            })
        }
    }
}

final class AcceptedNotificationLedger {
    let file: URL?
    private var accepted = Set<String>()
    init(file: URL? = nil) {
        self.file = file
        if let file = file, let bytes = try? Data(contentsOf: file), let values = try? JSONDecoder().decode([String].self, from: bytes) { accepted = Set(values) }
    }
    func key(_ identity: ReminderIdentity, _ id: String) -> String { identity.dataId + ":" + id }
    func contains(_ identity: ReminderIdentity, _ id: String) -> Bool { accepted.contains(key(identity, id)) }
    func remember(_ identity: ReminderIdentity, _ id: String) throws { accepted.insert(key(identity, id)); try save() }
    func forget(_ identity: ReminderIdentity, _ id: String) throws { accepted.remove(key(identity, id)); try save() }
    private func save() throws {
        guard let file = file else { return }
        try JSONEncoder().encode(accepted.sorted()).write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions:0o600], ofItemAtPath: file.path)
    }
}

struct ReminderPollOutcome { let testSubmitted: Bool; let processed: Int }

// All state transitions run on the main queue. A single short lease is acquired
// at a time, and it is acknowledged only after the OS accepts the stable ID.
final class ReminderDelivery {
    let center: JournalNotificationCenter
    let backend: JournalNotificationBackend
    let ledger: AcceptedNotificationLedger
    let log: (String) -> Void
    private(set) var busy = false
    private var stopped = false
    private var idleWaiters: [() -> Void] = []
    init(center: JournalNotificationCenter, backend: JournalNotificationBackend, ledger: AcceptedNotificationLedger, log: @escaping (String) -> Void) { self.center = center; self.backend = backend; self.ledger = ledger; self.log = log }
    func stop() { stopped = true }
    func resume() { stopped = false }
    func whenIdle(_ completion: @escaping () -> Void) {
        precondition(Thread.isMainThread)
        if busy { idleWaiters.append(completion) } else { completion() }
    }
    func poll(test: Bool = false, completion: @escaping (Result<ReminderPollOutcome, Error>) -> Void = { _ in }) {
        precondition(Thread.isMainThread)
        guard !stopped else { completion(.failure(InstallerFailure("手帐正在退出。"))); return }
        guard !busy else { completion(.failure(InstallerFailure("通知检查正在进行，请稍后再试。"))); return }
        busy = true
        let finish: (Result<ReminderPollOutcome, Error>) -> Void = { result in
            notificationMain {
                self.busy = false
                if case .failure(let error) = result { self.log(error.localizedDescription) }
                completion(result)
                let waiters = self.idleWaiters; self.idleWaiters.removeAll()
                for waiter in waiters { waiter() }
            }
        }
        center.authorized { allowed in notificationMain {
            guard allowed else {
                if test { finish(.failure(InstallerFailure("系统通知尚未允许。请从菜单“设置提醒通知”开启后再试；提醒仍保留在手帐中。"))) }
                else { finish(.success(ReminderPollOutcome(testSubmitted:false, processed:0))) }
                return
            }
            guard !self.stopped else { finish(.success(ReminderPollOutcome(testSubmitted:false, processed:0))); return }
            self.backend.health { result in
                switch result {
                case .failure(let error): finish(.failure(error))
                case .success(let identity):
                    let proceed: (String?) -> Void = { target in
                        self.center.submittedIdentifiers { result in notificationMain {
                            switch result { case .failure(let error): finish(.failure(error)); case .success(let existing): self.drain(identity, existing:existing, target:target, count:0, targetSubmitted:false, finish:finish) }
                        } }
                    }
                    if test { self.backend.enqueueTest(identity) { result in switch result { case .failure(let error): finish(.failure(error)); case .success(let id): proceed(id) } } }
                    else { proceed(nil) }
                }
            }
        } }
    }
    private func drain(_ identity: ReminderIdentity, existing: Set<String>, target: String?, count: Int, targetSubmitted: Bool, finish: @escaping (Result<ReminderPollOutcome, Error>) -> Void) {
        guard !stopped, count < 5 else { finish(.success(ReminderPollOutcome(testSubmitted:targetSubmitted, processed:count))); return }
        backend.claim(identity) { result in
            switch result {
            case .failure(let error): finish(.failure(error))
            case .success(nil): finish(.success(ReminderPollOutcome(testSubmitted:targetSubmitted, processed:count)))
            case .success(let item?):
                if self.stopped {
                    self.backend.release(item, identity:identity) { result in
                        if case .failure(let error) = result { self.log("退出时通知租约释放待重试：\(error.localizedDescription)") }
                        finish(.success(ReminderPollOutcome(testSubmitted:targetSubmitted, processed:count)))
                    }
                    return
                }
                let accepted: () -> Void = {
                    do { try self.ledger.remember(identity, item.notificationId) } catch { self.log("系统已接收提醒，但本地确认记录写入失败：\(error.localizedDescription)") }
                    self.backend.acknowledge(item, identity:identity) { result in
                        switch result {
                        case .failure(let error):
                            self.log("系统已接收提醒，服务确认待重试：\(error.localizedDescription)")
                            finish(.success(ReminderPollOutcome(testSubmitted:targetSubmitted || target == item.notificationId, processed:count + 1)))
                        case .success:
                            do { try self.ledger.forget(identity, item.notificationId) } catch { self.log("通知确认记录清理失败：\(error.localizedDescription)") }
                            var known = existing; known.insert(item.notificationId)
                            self.drain(identity, existing:known, target:target, count:count + 1, targetSubmitted:targetSubmitted || target == item.notificationId, finish:finish)
                        }
                    }
                }
                if existing.contains(item.notificationId) || self.ledger.contains(identity, item.notificationId) { accepted(); return }
                self.center.submit(item) { error in notificationMain {
                    if let error = error {
                        self.backend.release(item, identity:identity) { release in
                            if case .failure(let releaseError) = release { self.log("通知释放待重试：\(releaseError.localizedDescription)") }
                            finish(.failure(InstallerFailure("系统未接收提醒，已保留供重试：\(error.localizedDescription)")))
                        }
                    } else { accepted() }
                } }
            }
        }
    }
}

func notificationLogger(_ directory: URL) -> (String) -> Void {
    return { message in
        let file = directory.appendingPathComponent("notifications.log")
        var previous = (try? String(contentsOf:file, encoding:.utf8)) ?? ""
        if previous.utf8.count > 65536 { previous = String(previous.suffix(32768)) }
        let line = ISO8601DateFormatter().string(from:Date()) + " " + message.replacingOccurrences(of:"\n", with:" ") + "\n"
        do { try (previous + line).write(to:file, atomically:true, encoding:.utf8); try FileManager.default.setAttributes([.posixPermissions:0o600], ofItemAtPath:file.path) } catch { /* Basic recording remains available if logging fails. */ }
    }
}
