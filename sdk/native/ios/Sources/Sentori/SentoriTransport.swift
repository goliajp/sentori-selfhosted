import Foundation

/// Batches by destination on a serial worker. Capture never waits for network or disk.
@objc(SentoriTransport)
public final class SentoriTransport: NSObject {

    // Matching transport.ts, so a batch from an iOS app and a batch
    // from a React Native app look the same to the server and to the
    // person reading the dashboard.
    private static let flushInterval: TimeInterval = 5
    private static let batchSize = 10
    private static let maxRetry = 3
    private static let maxPersisted = 1000

    /// Evict oldest first when offline capture outruns delivery.
    private static let maxQueued = 500

    /// Per-attempt request timeout.
    static var requestTimeout: TimeInterval = 15

    /// Test seam: make the spill file unavailable, the way a device
    /// with no Application Support directory would.
    static var spillDisabledForTests = false

    /// Force a terminal network outcome for deterministic spill tests.
    static var forcedOutcomeForTests: Int?

    private static let lock = NSLock()
    private static var queue: [[String: Any]] = []
    private static var assertStats: [String: [String: Any]] = [:]
    private static var timer: DispatchSourceTimer?
    private static var started = false
    private static var dropped = 0
    private static var delivered = 0

    private static let worker = DispatchQueue(label: "jp.golia.sentori.transport", qos: .utility)

    /// Attachment uploads wait for acceptance of their own parent event IDs.
    private static var afterDelivery: [(ids: Set<String>, block: () -> Void)] = []

    /// Run `block` once the server has accepted every event in `ids`.
    /// If the server refuses them outright the block is discarded —
    /// they are not there to attach to. A batch that merely spilled
    /// keeps its waiters, since the drain retries it under the same
    /// ids.
    static func afterDelivery(of ids: Set<String>, _ block: @escaping () -> Void) {
        guard !ids.isEmpty else { return }
        lock.lock()
        afterDelivery.append((ids: ids, block: block))
        lock.unlock()
    }

    private static func settle(_ events: [[String: Any]], accepted: Bool) {
        let ids = Set(events.compactMap { $0["id"] as? String })
        guard !ids.isEmpty else { return }
        lock.lock()
        var ready: [() -> Void] = []
        var kept: [(ids: Set<String>, block: () -> Void)] = []
        for var entry in afterDelivery {
            if entry.ids.isDisjoint(with: ids) {
                kept.append(entry)
                continue
            }
            guard accepted else { continue }  // refused: drop the waiter
            // Subtract what landed rather than asking whether this one
            // batch carried everything. A waiter on two events whose
            // events go out in two batches is otherwise never due — it
            // is not a subset of either.
            entry.ids.subtract(ids)
            if entry.ids.isEmpty {
                ready.append(entry.block)
            } else {
                kept.append(entry)
            }
        }
        afterDelivery = kept
        lock.unlock()
        ready.forEach { $0() }
    }

    /// O(1) on the calling thread: append, maybe schedule. Everything
    /// else is the worker's problem.
    @objc public static func enqueue(_ event: [String: Any]) {
        lock.lock()
        var routed = event
        if routed[SentoriConfig.routeKey] == nil { routed[SentoriConfig.routeKey] = SentoriConfig.current?.routeID }
        queue.append(routed)
        if queue.count > maxQueued {
            queue.removeFirst(queue.count - maxQueued)
            dropped += 1
        }
        let due = queue.count >= batchSize
        lock.unlock()

        if due {
            worker.async { flush() }
        } else {
            scheduleFlush(after: flushInterval)
        }
    }

    /// Assert outcomes aggregate rather than becoming events, and ride
    /// whatever batch goes out next — the liveness ledger without a
    /// heartbeat flood. A run with only passing asserts still reports,
    /// on a lazy timer six times the batch interval.
    @objc public static func countAssert(name: String, ok: Bool, release: String) {
        let route = SentoriConfig.current?.routeID ?? ""
        let key = "\(route)\u{1f}\(name)\u{1f}\(release)"
        lock.lock()
        var stat =
            assertStats[key] ?? ["name": name, "release": release, "passDelta": 0, "failDelta": 0]
        let field = ok ? "passDelta" : "failDelta"
        stat[SentoriConfig.routeKey] = route
        stat[field] = ((stat[field] as? Int) ?? 0) + 1
        assertStats[key] = stat
        let idle = queue.isEmpty
        lock.unlock()

        if idle { scheduleFlush(after: flushInterval * 6) }
    }

    static func background(_ block: @escaping () -> Void) {
        worker.async(execute: block)
    }

    @objc public static func start() {
        lock.lock()
        started = true
        lock.unlock()
        worker.async { drainPersisted() }
    }

    /// Send everything queued. Safe to call from anywhere; runs on the
    /// worker.
    @objc public static func flush() {
        // Before startup the queue must remain intact.
        guard let config = SentoriConfig.current else { return }

        lock.lock()
        guard started, !queue.isEmpty || !assertStats.isEmpty else {
            lock.unlock()
            return
        }
        let events = queue
        let stats = Array(assertStats.values)
        let lost = dropped
        queue.removeAll(keepingCapacity: true)
        assertStats.removeAll(keepingCapacity: true)
        dropped = 0
        timer?.cancel()
        timer = nil
        lock.unlock()

        worker.async {
            // flush() is also called from host lifecycle callbacks. Both
            // timestamp formatting and stack resolution must be inside this
            // worker block, not on the caller before it is scheduled.
            let route = { (row: [String: Any]) in row[SentoriConfig.routeKey] as? String ?? config.routeID }
            let groups = Dictionary(grouping: events, by: route)
            let counters = Dictionary(grouping: stats, by: route)
            for id in Set(groups.keys).union(counters.keys) {
                let resolved = (groups[id] ?? []).map {
                    SentoriStack.resolvePending(in: Sentori.prepareEvent($0))
                }
                guard let destination = SentoriConfig.destination(id) else {
                    persist(resolved.filter { $0["_sentoriCrashFile"] == nil })
                    continue
                }
                if !deliver(resolved, stats: counters[id] ?? [], lost: id == config.routeID ? lost : 0,
                            to: destination) {
                    persist(resolved.filter { $0["_sentoriCrashFile"] == nil })
                }
            }
        }
    }

    private static func deliver(_ events: [[String: Any]], stats: [[String: Any]] = [],
                                lost: Int = 0, to destination: SentoriConfig) -> Bool {
        var envelope: [String: Any] = ["events": events.map(wireEvent)]
        if !stats.isEmpty { envelope["assertStats"] = stats.map(wireEvent) }
        envelope["backendHealthUrl"] = destination.backendHealthUrl
        if lost > 0 { envelope["droppedEvents"] = lost }
        switch sendWithRetry(envelope, config: destination) {
        case .delivered:
            lock.lock()
            delivered += events.count
            lock.unlock()
            settle(events, accepted: true)
        case .dropped: settle(events, accepted: false)
        default: return false
        }
        return true
    }

    // ── the network ───────────────────────────────────────────────

    private static func sendWithRetry(_ envelope: [String: Any], config: SentoriConfig) -> Outcome
    {
        var delay: TimeInterval = 1
        for attempt in 1...maxRetry {
            let outcome = sendOnce(envelope, config: config)
            switch outcome {
            case .delivered, .dropped:
                // A 4xx that is not 429 is our request being wrong.
                // Retrying produces the same 4xx forever, so it ends
                // here rather than spilling and trying again on every
                // launch.
                return outcome
            case .retryAfter(let wait):
                if attempt == maxRetry { return outcome }
                Thread.sleep(forTimeInterval: wait)
            case .failed:
                if attempt == maxRetry { return outcome }
                Thread.sleep(forTimeInterval: delay)
                delay *= 2
            }
        }
        return .failed
    }

    private enum Outcome {
        case delivered
        case dropped
        case retryAfter(TimeInterval)
        case failed
    }

    private static func sendOnce(_ envelope: [String: Any], config: SentoriConfig) -> Outcome {
        if let forced = forcedOutcomeForTests {
            return forced == 0 ? .delivered : (forced == 1 ? .dropped : .failed)
        }
        // Validate first because invalid JSON can raise an Objective-C exception.
        let safe = JSONSerialization.isValidJSONObject(envelope) ? envelope : scrubbed(envelope)
        guard let url = URL(string: "\(config.ingestUrl)/v1/events:batch"),
            JSONSerialization.isValidJSONObject(safe),
            let body = try? JSONSerialization.data(withJSONObject: safe)
        else { return .dropped }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        request.setValue("swift/\(SentoriVersion.current)", forHTTPHeaderField: "Sentori-Sdk")
        request.httpBody = body
        request.timeoutInterval = requestTimeout

        // The worker thread is ours and is not the caller's, so
        // blocking it is fine and keeps the retry loop readable.
        let semaphore = DispatchSemaphore(value: 0)
        var outcome = Outcome.failed
        let task = URLSession.shared.dataTask(with: request) { data, response, _ in
            defer { semaphore.signal() }
            guard let http = response as? HTTPURLResponse else { return }
            switch http.statusCode {
            case 200..<300:
                outcome = .delivered
                // A batch answers 200 with one outcome per event, and a
                // refused event carries its error there rather than in
                // the status. Reading only the status is how an event
                // the server refused counted as delivered — it matters
                // where the two halves drift, a self-hosted server
                // older than the SDK talking to it.
                if let data { countDropped(refusedCount(data)) }
            case 429:
                var wait: TimeInterval = 5
                if let data,
                    let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                    let ms = j["retryAfterMs"] as? Double
                {
                    wait = ms / 1000
                }
                outcome = .retryAfter(wait)
            case 500...:
                outcome = .failed
            default:
                outcome = .dropped
            }
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + 30)
        return outcome
    }

    /// Replace anything `JSONSerialization` refuses with something it
    /// accepts, keeping the field so the reader can see what happened
    /// rather than finding a hole.
    ///
    /// Non-finite numbers become their names; a type with no JSON
    /// equivalent — a `Date`, a `URL`, a host's own struct — becomes
    /// its description, which is more use than dropping the event.
    private static func scrubbed(_ value: Any) -> Any {
        switch value {
        case let dict as [String: Any]:
            return dict.mapValues { scrubbed($0) }
        case let array as [Any]:
            return array.map { scrubbed($0) }
        case let number as Double:
            if number.isNaN { return "NaN" }
            if number.isInfinite { return number > 0 ? "Infinity" : "-Infinity" }
            return number
        case let number as Float:
            return scrubbed(Double(number))
        case is String, is Int, is Bool, is NSNull:
            return value
        case let number as NSNumber:
            return scrubbed(number.doubleValue)
        default:
            return String(describing: value)
        }
    }

    // ── the offline queue ─────────────────────────────────────────

    private static var spillURL: URL? {
        if spillDisabledForTests { return nil }
        guard
            let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
                .first
        else { return nil }
        let sentori = dir.appendingPathComponent("sentori", isDirectory: true)
        try? FileManager.default.createDirectory(at: sentori, withIntermediateDirectories: true)
        return sentori.appendingPathComponent("pending-events.json")
    }

    /// Disk exhaustion is reported as loss on the next successful batch.
    private static func persist(_ events: [[String: Any]]) {
        guard !events.isEmpty else { return }
        guard let url = spillURL else { return countDropped(events.count) }
        var all = readPersisted()
        all.append(contentsOf: events)
        // Newest wins: the same reasoning as the in-memory cap, and
        // the file has to stop growing on a device that is offline for
        // a week.
        if all.count > maxPersisted {
            let over = all.count - maxPersisted
            all.removeFirst(over)
            countDropped(over)
        }
        // Same raise as the send path: a NaN here would terminate the
        // app while writing the file whose whole job is to survive a
        // failure. `try?` does not catch an Objective-C exception.
        let safe = scrubbed(all)
        guard JSONSerialization.isValidJSONObject(safe),
            let data = try? JSONSerialization.data(withJSONObject: safe)
        else { return countDropped(events.count) }
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            countDropped(events.count)
        }
    }

    /// How many events in a 200 the server refused. An unreadable body
    /// reads as zero on purpose: a 2xx we cannot parse says nothing
    /// about the items, and guessing a number is worse than the gap.
    static func refusedCount(_ data: Data) -> Int {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let outcomes = body["outcomes"] as? [[String: Any]] else { return 0 }
        return outcomes.filter { $0["error"] != nil }.count
    }

    /// Count a loss so the next envelope carries it as `droppedEvents`.
    private static func countDropped(_ n: Int) {
        guard n > 0 else { return }
        lock.lock()
        dropped += n
        lock.unlock()
    }

    private static func readPersisted() -> [[String: Any]] {
        guard let url = spillURL, let data = try? Data(contentsOf: url),
            let all = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        else { return [] }
        return all
    }

    /// Keep routed records on disk until the worker receives a terminal response.
    private static func drainPersisted() {
        let pending = readPersisted()
        guard !pending.isEmpty, let url = spillURL else { return }
        if SentoriConfig.hasDestinationCatalog {
            var remaining: [[String: Any]] = []
            let groups = Dictionary(grouping: pending) { $0[SentoriConfig.routeKey] as? String }
            for (route, rows) in groups {
                guard let destination = SentoriConfig.destination(route) else {
                    remaining.append(contentsOf: rows)
                    continue
                }
                for start in stride(from: 0, to: rows.count, by: batchSize) {
                    let batch = Array(rows[start..<min(start + batchSize, rows.count)])
                    if !deliver(batch, to: destination) { remaining.append(contentsOf: batch) }
                }
            }
            if remaining.isEmpty {
                try? FileManager.default.removeItem(at: url)
            } else if let data = try? JSONSerialization.data(withJSONObject: remaining) {
                try? data.write(to: url, options: .atomic)
            }
            return
        }
        try? FileManager.default.removeItem(at: url)
        for var event in pending {
            if event[SentoriConfig.routeKey] == nil { event[SentoriConfig.routeKey] = SentoriConfig.destination(nil)?.routeID }
            enqueue(event)
        }
        flush()
    }

    // ── timer ─────────────────────────────────────────────────────

    private static func scheduleFlush(after seconds: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        guard timer == nil else { return }
        let t = DispatchSource.makeTimerSource(queue: worker)
        t.schedule(deadline: .now() + seconds)
        t.setEventHandler {
            lock.lock()
            timer = nil
            lock.unlock()
            flush()
        }
        timer = t
        t.resume()
    }

    // ── test seams ────────────────────────────────────────────────

    static func __resetForTests() {
        // Fence pending sends before resetting their shared queue and spill.
        let drained = DispatchSemaphore(value: 0)
        worker.async { drained.signal() }
        _ = drained.wait(timeout: .now() + 10)

        lock.lock()
        queue.removeAll()
        assertStats.removeAll()
        dropped = 0
        delivered = 0
        afterDelivery.removeAll()
        started = false
        // One second, not the production fifteen. `worker` is serial
        // and a send that reaches the network holds it for
        // maxRetry × requestTimeout plus the backoff; the wait above
        // gives up after ten seconds, so that batch — and the spill it
        // writes when it finally fails — lands in whichever test is
        // running by then. A CI runner that drops the packet instead
        // of refusing it turned that into a red spill test on a
        // transport that was working.
        requestTimeout = 1
        forcedOutcomeForTests = nil
        spillDisabledForTests = false
        timer?.cancel()
        timer = nil
        lock.unlock()
        if let url = spillURL { try? FileManager.default.removeItem(at: url) }
    }

    private static func wireEvent(_ row: [String: Any]) -> [String: Any] {
        row.filter { $0.key != SentoriConfig.routeKey && $0.key != "_sentoriCrashFile" }
    }

    static func __peekQueue() -> [[String: Any]] {
        lock.lock()
        let captured = queue
        lock.unlock()
        return captured.map { wireEvent(Sentori.prepareEvent($0)) }
    }

    static func __peekAssertStats() -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        return Array(assertStats.values)
    }

    static func __peekPersisted() -> [[String: Any]] { readPersisted() }

    static func __peekDropped() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return dropped
    }

    static func __peekWaiting() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return afterDelivery.count
    }

    static func __peekDelivered() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return delivered
    }
}
