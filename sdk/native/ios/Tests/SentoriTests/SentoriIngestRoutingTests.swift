import XCTest
@testable import Sentori

final class SentoriIngestRoutingTests: XCTestCase {
    func testRetryAndCrashKeepOriginalDestination() throws {
        let root = URL(fileURLWithPath: #filePath + "/../../../..").standardizedFileURL
        let fixture = root.appendingPathComponent("fixtures/routing-test.json")
        guard FileManager.default.fileExists(atPath: fixture.path) else {
            throw XCTSkip("run scripts/test-native-routing.py")
        }
        let urls = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: fixture))
        let config = { (site: String) in
            SentoriConfig(token: "routing-test-" + site, ingestUrl: urls[site]!, release: "487", environment: site, group: "group-" + site)
        }
        let a = config("a"), b = config("b")
        SentoriTransport.__resetForTests()
        SentoriConfig.__resetForTests()
        _ = SentoriCrashHandler.consumePending()
        defer {
            SentoriTransport.__resetForTests()
            SentoriConfig.__resetForTests()
            SentoriCrashHandler.setConfig([:])
        }
        Sentori.start(a, destinations: [a, b], legacyDestination: a)
        Sentori.context(["group": "stale", "feature": "menu"])
        Sentori.warn("before")
        Sentori.configureIngest(b)
        Sentori.warn("after")
        SentoriTransport.flush()
        try until { SentoriTransport.__peekDelivered() == 2 }
        let switches = DispatchGroup()
        switches.enter()
        DispatchQueue.global().async {
            for i in 0..<50 { Sentori.configureIngest(i.isMultiple(of: 2) ? a : b) }
            switches.leave()
        }
        for i in 0..<50 { Sentori.warn("concurrent-\(i)") }
        switches.wait()
        SentoriTransport.flush()
        try until { SentoriTransport.__peekDelivered() == 52 }
        Sentori.configureIngest(a)
        Sentori.warn("offline")
        SentoriTransport.flush()
        try until { !SentoriTransport.__peekPersisted().isEmpty }
        var crash = SentoriCrashHandler.config()
        crash["id"] = "11111111-1111-4111-8111-111111111111"
        crash["_pendingAttachments"] = [["kind": "logTail", "base64": "cm91dGluZw=="]]
        SentoriCrashHandler.persistRawForTesting(crash)
        SentoriCrashHandler.persistRawForTesting([
            "id": "22222222-2222-4222-8222-222222222222", "environment": "b",
        ])
        let dir = try XCTUnwrap(SentoriCrashHandler.pendingDirectory())
        SentoriConfig.__resetForTests()
        Sentori.start(b, destinations: [a, b], legacyDestination: a)
        try until { SentoriTransport.__peekDelivered() >= 4 }
        // Wait for the first attachment attempt to finish before the next launch.
        try until { FileManager.default.fileExists(atPath: fixture.path + ".retry") }
        Sentori.start(b, destinations: [a, b], legacyDestination: a)
        try until { (try? FileManager.default.contentsOfDirectory(atPath: dir.path).isEmpty) == true }
    }

    private func until(file: StaticString = #filePath, line: UInt = #line, _ condition: () -> Bool) throws {
        let end = Date().addingTimeInterval(30)
        while !condition() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        _ = try XCTUnwrap(condition() ? true : nil, "timed out", file: file, line: line)
    }
}
