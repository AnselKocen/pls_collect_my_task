import Foundation

private final class TestNotificationCenter: JournalNotificationCenter {
    var allowed = true
    var ids = Set<String>()
    var submissions: [String] = []
    var submissionError: Error?
    var deferred: ((Error?) -> Void)?
    var deferSubmission = false
    func authorized(_ completion: @escaping (Bool) -> Void) { completion(allowed) }
    func submittedIdentifiers(_ completion: @escaping (Result<Set<String>, Error>) -> Void) { completion(.success(ids)) }
    func submit(_ lease: ReminderLease, completion: @escaping (Error?) -> Void) {
        submissions.append(lease.notificationId)
        if deferSubmission { deferred = { error in if error == nil { self.ids.insert(lease.notificationId) }; completion(error) } }
        else { if submissionError == nil { ids.insert(lease.notificationId) }; completion(submissionError) }
    }
}

private final class TestNotificationBackend: JournalNotificationBackend {
    let identity = ReminderIdentity(["application":"memo-journal","protocol":1,"ready":true,"pid":123,"instanceId":"test-instance","dataId":"test-data"])!
    var pending: [ReminderLease]
    var claims = 0, acknowledgements = 0, releases = 0, healthCalls = 0, testCalls = 0
    var leased = false
    var ackFailures = 0
    var deferredClaim: ((Result<ReminderLease?, Error>) -> Void)?
    var deferClaim = false
    init(_ id: String = "notification-one") { pending = [ReminderLease(notificationId:id, leaseToken:"token-one", message:"合成提醒")] }
    func health(_ completion: @escaping (Result<ReminderIdentity, Error>) -> Void) { healthCalls += 1; completion(.success(identity)) }
    func claim(_ identity: ReminderIdentity, completion: @escaping (Result<ReminderLease?, Error>) -> Void) {
        claims += 1
        if deferClaim { deferredClaim = completion; return }
        guard !leased else { completion(.success(nil)); return }
        leased = !pending.isEmpty; completion(.success(pending.first))
    }
    func acknowledge(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) {
        acknowledgements += 1
        if ackFailures > 0 { ackFailures -= 1; completion(.failure(InstallerFailure("synthetic ack connection loss"))); return }
        pending.removeAll { $0.notificationId == lease.notificationId }; leased = false; completion(.success(()))
    }
    func release(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) { releases += 1; leased = false; completion(.success(())) }
    func enqueueTest(_ identity: ReminderIdentity, completion: @escaping (Result<String, Error>) -> Void) {
        testCalls += 1
        pending.append(ReminderLease(notificationId:"synthetic-test", leaseToken:"test-token", message:"合成测试提醒"))
        completion(.success("synthetic-test"))
    }
}

private final class NotificationFixtureProtocol: URLProtocol {
    static var respond: ((URLRequest) throws -> [String: Any])?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            guard let respond = Self.respond else { throw InstallerFailure("Missing HTTP test fixture") }
            let object = try respond(request)
            let response = HTTPURLResponse(url:request.url!, statusCode:200, httpVersion:"HTTP/1.1", headerFields:["Content-Type":"application/json"])!
            client?.urlProtocol(self, didReceive:response, cacheStoragePolicy:.notAllowed)
            client?.urlProtocol(self, didLoad:try JSONSerialization.data(withJSONObject:object))
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError:error) }
    }
    override func stopLoading() {}
}

func notificationDeliverySelfTest() throws {
    func require(_ condition: @autoclosure () -> Bool, _ message: String) throws { if !condition() { throw InstallerFailure(message) } }
    func wait(_ condition: () -> Bool) throws {
        let deadline = Date().addingTimeInterval(5)
        while !condition() && Date() < deadline { RunLoop.current.run(until:Date().addingTimeInterval(0.01)) }
        try require(condition(), "通知状态测试超时")
    }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("memo-notification-tests-" + UUID().uuidString)
    try FileManager.default.createDirectory(at:root, withIntermediateDirectories:true)
    defer { try? FileManager.default.removeItem(at:root) }
    var logs: [String] = []
    func engine(_ center: TestNotificationCenter, _ backend: TestNotificationBackend, ledger: AcceptedNotificationLedger = AcceptedNotificationLedger()) -> ReminderDelivery {
        ReminderDelivery(center:center, backend:backend, ledger:ledger, log:{ logs.append($0) })
    }

    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        center.allowed = false
        let delivery = engine(center, backend)
        var done = false
        delivery.poll(test:true) { result in if case .failure = result { done = true } }
        try wait { done }
        try require(backend.claims == 0 && backend.healthCalls == 0 && backend.testCalls == 0 && backend.pending.count == 1, "通知未授权时领取或修改了队列")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        center.deferSubmission = true
        let delivery = engine(center, backend)
        var done = false
        delivery.poll { _ in done = true }
        try require(delivery.busy && backend.acknowledgements == 0 && backend.pending.count == 1, "系统完成回调之前确认了提醒")
        var stoppedAfterSubmission = false
        delivery.stop()
        delivery.whenIdle { stoppedAfterSubmission = true }
        try require(!stoppedAfterSubmission, "系统提交回调前就允许停止服务退出")
        center.deferred?(nil)
        try wait { done }
        try require(stoppedAfterSubmission && backend.acknowledgements == 1 && backend.pending.isEmpty && center.submissions == ["notification-one"], "系统提交成功后未确认稳定ID再允许退出")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        center.submissionError = InstallerFailure("synthetic system rejection")
        let delivery = engine(center, backend)
        var done = false
        delivery.poll { _ in done = true }
        try wait { done }
        try require(backend.acknowledgements == 0 && backend.releases == 1 && backend.pending.count == 1, "系统提交失败后丢失了提醒")
        center.submissionError = nil; done = false
        delivery.poll { _ in done = true }
        try wait { done }
        try require(backend.acknowledgements == 1 && backend.pending.isEmpty, "系统失败后的提醒无法重试")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        center.ids.insert("notification-one")
        let delivery = engine(center, backend)
        var done = false
        delivery.poll { _ in done = true }
        try wait { done }
        try require(center.submissions.isEmpty && backend.acknowledgements == 1, "已在系统pending/delivered中的提醒被重复提交")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        backend.ackFailures = 1
        let ledgerURL = root.appendingPathComponent("accepted.json")
        let delivery = engine(center, backend, ledger:AcceptedNotificationLedger(file:ledgerURL))
        var done = false
        delivery.poll { _ in done = true }
        try wait { done }
        try require(center.submissions.count == 1 && backend.pending.count == 1, "ack丢失场景未保留待确认提醒")
        // Restart, expire the lease and simulate a dismissed system notification.
        backend.leased = false; center.ids.removeAll(); done = false
        let restarted = engine(center, backend, ledger:AcceptedNotificationLedger(file:ledgerURL))
        restarted.poll { _ in done = true }
        try wait { done }
        try require(center.submissions.count == 1 && backend.acknowledgements == 2 && backend.pending.isEmpty, "重启后ack丢失造成重复系统提交")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        let delivery = engine(center, backend)
        var done = false, submitted = false
        delivery.poll(test:true) { result in if case .success(let outcome) = result { submitted = outcome.testSubmitted }; done = true }
        try wait { done }
        try require(submitted && backend.testCalls == 1 && center.submissions == ["notification-one","synthetic-test"] && backend.acknowledgements == 2, "菜单测试通知没有经过正常领取/投递/确认链路")
    }
    do {
        let center = TestNotificationCenter(), backend = TestNotificationBackend()
        backend.deferClaim = true
        let delivery = engine(center, backend)
        var done = false
        delivery.poll { _ in done = true }
        delivery.stop()
        backend.deferredClaim?(.success(backend.pending.first))
        try wait { done }
        try require(center.submissions.isEmpty && backend.releases == 1 && backend.acknowledgements == 0, "退出期间领取的提醒未安全释放")
    }
    // Exercise production HTTP parsing/header/identity checks with an in-memory
    // URLProtocol, without reaching any running user server.
    do {
        let json = """
        {"schemaVersion":1,"app":{"name":"test","version":"1.1.2"},"runtime":{"version":"22.23.5","minimumVersion":"22.16.0","supportedMajors":[22,24],"platforms":{}},"payload":{"files":[{"path":"fixture","sha256":"x","bytes":0}]}}
        """
        let manifest = try JSONDecoder().decode(InstallManifest.self, from:Data(json.utf8))
        let local = LocalEnvironment(manifest:manifest, support:root.appendingPathComponent("http"))
        try local.prepareDirectories()
        let raw: [String:Any] = ["application":"memo-journal","protocol":1,"ready":true,"pid":123,"instanceId":"test-instance","dataId":"test-data"]
        try JSONSerialization.data(withJSONObject:["port":local.port,"pid":123,"instanceId":"test-instance","dataId":"test-data"]).write(to:local.control.appendingPathComponent(".server-state.json"))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [NotificationFixtureProtocol.self]
        let session = URLSession(configuration:configuration)
        defer { session.invalidateAndCancel(); NotificationFixtureProtocol.respond = nil }
        var endpoints: [String] = []
        var validatedRequestIdentity = false
        NotificationFixtureProtocol.respond = { request in
            let path = request.url!.path
            endpoints.append(path)
            if path == "/api/health" { return raw }
            guard request.value(forHTTPHeaderField:"X-Memo-Notifications") == "launcher", request.httpMethod == "POST" else { throw InstallerFailure("缺少本机通知请求标识") }
            var bytes = request.httpBody ?? Data()
            if bytes.isEmpty, let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }
                var buffer = [UInt8](repeating:0, count:2048)
                while true { let count = stream.read(&buffer, maxLength:buffer.count); if count <= 0 { break }; bytes.append(buffer, count:count) }
            }
            let object = try JSONSerialization.jsonObject(with:bytes) as? [String:Any]
            guard object?["expectedInstanceId"] as? String == "test-instance", object?["expectedDataId"] as? String == "test-data" else { throw InstallerFailure("缺少通知请求身份约束") }
            validatedRequestIdentity = true
            var wrong = raw; wrong["instanceId"] = "another-instance"
            return ["identity":wrong,"pending":[["notificationId":"foreign","leaseToken":"foreign-token","message":"foreign-message"]]]
        }
        let center = TestNotificationCenter()
        let backend = NativeReminderBackend(local, session:session)
        let delivery = ReminderDelivery(center:center, backend:backend, ledger:AcceptedNotificationLedger(), log:{ logs.append($0) })
        var done = false, failed = false
        delivery.poll { result in if case .failure = result { failed = true }; done = true }
        try wait { done }
        try require(failed && validatedRequestIdentity && center.submissions.isEmpty && endpoints == ["/api/health","/api/scheduled/claim"], "其他服务实例的租约被投递或确认")
    }
    print("Notification delivery regression passed: denied authorization preserves queue, OS callback before ack, release/retry, pending/delivered reconciliation, persistent dedup after lost ack and restart, manual test same chain, quit release, HTTP identity validation")
}

private final class LostAckBackend: JournalNotificationBackend {
    let base: NativeReminderBackend
    var held: (ReminderLease, ReminderIdentity)?
    var loseNextAck = true
    init(_ base: NativeReminderBackend) { self.base = base }
    func health(_ completion: @escaping (Result<ReminderIdentity, Error>) -> Void) { base.health(completion) }
    func claim(_ identity: ReminderIdentity, completion: @escaping (Result<ReminderLease?, Error>) -> Void) { base.claim(identity, completion:completion) }
    func acknowledge(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) {
        if loseNextAck { loseNextAck = false; held = (lease, identity); completion(.failure(InstallerFailure("synthetic lost ack"))) }
        else { base.acknowledge(lease, identity:identity, completion:completion) }
    }
    func release(_ lease: ReminderLease, identity: ReminderIdentity, completion: @escaping (Result<Void, Error>) -> Void) { base.release(lease, identity:identity, completion:completion) }
    func enqueueTest(_ identity: ReminderIdentity, completion: @escaping (Result<String, Error>) -> Void) { base.enqueueTest(identity, completion:completion) }
}

func notificationHTTPIntegrationSelfTest(_ local: LocalEnvironment) throws {
    guard local.support.path.hasPrefix("/tmp/") || local.support.path.hasPrefix("/private/tmp/") else { throw InstallerFailure("通知集成测试必须隔离在/tmp") }
    func awaitResult<T>(_ operation: (@escaping (Result<T, Error>) -> Void) -> Void) throws -> T {
        var value: Result<T, Error>?
        operation { value = $0 }
        let deadline = Date().addingTimeInterval(25)
        while value == nil && Date() < deadline { RunLoop.current.run(until:Date().addingTimeInterval(0.01)) }
        guard let value = value else { throw InstallerFailure("原生通知HTTP集成测试超时") }
        return try value.get()
    }
    let native = NativeReminderBackend(local)
    func pendingCount() throws -> Int {
        let object = try awaitResult { native.request("api/scheduled", completion:$0) }
        return (object["pending"] as? [[String:Any]])?.count ?? 0
    }
    guard try pendingCount() == 0 else { throw InstallerFailure("通知集成测试目录不是空队列") }
    let center = TestNotificationCenter()
    var logs: [String] = []
    let ledgerFile = local.control.appendingPathComponent("integration-submitted.json")
    let delivery = ReminderDelivery(center:center, backend:native, ledger:AcceptedNotificationLedger(file:ledgerFile), log:{ logs.append($0) })
    center.submissionError = InstallerFailure("synthetic OS rejection")
    var rejected = false
    do { _ = try awaitResult { delivery.poll(test:true, completion:$0) } } catch { rejected = true }
    guard rejected, try pendingCount() == 1 else { throw InstallerFailure("真实后端中系统拒绝后未保留提醒") }
    center.submissionError = nil
    _ = try awaitResult { delivery.poll(completion:$0) }
    guard try pendingCount() == 0, center.submissions.count == 2, center.submissions[0] == center.submissions[1] else { throw InstallerFailure("真实后端release后未以相同稳定ID重试并确认") }

    let lost = LostAckBackend(native)
    let sender = ReminderDelivery(center:center, backend:lost, ledger:AcceptedNotificationLedger(file:ledgerFile), log:{ logs.append($0) })
    let outcome = try awaitResult { sender.poll(test:true, completion:$0) }
    guard outcome.testSubmitted, try pendingCount() == 1, let held = lost.held else { throw InstallerFailure("真实后端ack丢失场景未保留队列") }
    // Release just this isolated test lease to simulate expiry without a 120s wait.
    _ = try awaitResult { native.release(held.0, identity:held.1, completion:$0) }
    let before = center.submissions.count
    center.ids.removeAll()
    let restarted = ReminderDelivery(center:center, backend:native, ledger:AcceptedNotificationLedger(file:ledgerFile), log:{ logs.append($0) })
    _ = try awaitResult { restarted.poll(completion:$0) }
    guard try pendingCount() == 0, center.submissions.count == before else { throw InstallerFailure("真实后端ack丢失重领导致重复系统提交") }
    center.allowed = false
    var permissionBlocked = false
    do { _ = try awaitResult { restarted.poll(test:true, completion:$0) } } catch { permissionBlocked = true }
    guard permissionBlocked, try pendingCount() == 0 else { throw InstallerFailure("权限不足仍向真实后端写入测试通知") }
    print("Native HTTP notification integration passed: real identity-bound claim/release/ack, stable retry ID, lost-ack persisted reconciliation, permission denied without enqueue; OS center is simulated")
}
