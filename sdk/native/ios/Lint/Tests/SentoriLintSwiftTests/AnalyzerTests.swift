import XCTest
@testable import SentoriLintSwift

final class AnalyzerTests: XCTestCase {
    func testFiveEscapeHatches() throws {
        let source = """
        nonisolated(unsafe) var global = 0
        final class Box: @unchecked Sendable {}
        func work(_ value: Any) {
            let _ = try! throwing()
            let _ = value as! String
            Task.detached { await run() }
        }
        """
        let result = try analyze(source: source, path: "App.swift")
        XCTAssertEqual(result.map(\.rule), ["SWCON001", "SWCON002", "SWSAFE001", "SWSAFE002", "SWCON003"])
        XCTAssertEqual(result.map(\.line), [1, 2, 4, 5, 6])
        XCTAssertEqual(result[2].column, 13)
    }

    func testCommentsStringsCheckedOperationsAndIUOAreNotFindings() throws {
        let source = #"""
        // try! f(); value as! String; Task.detached {}; nonisolated(unsafe)
        let sample = "@unchecked Sendable, try! f(), Task.detached {}"
        var outlet: String!
        nonisolated func f(_ value: Any) throws {
            let _ = try? throwing()
            let _ = try throwing()
            let _ = value as? String
            Task { await run() }
            Other.detached {}
        }
        """#
        XCTAssertTrue(try analyze(source: source, path: "Clean.swift").isEmpty)
    }

    func testQualifiedAndGenericTaskAndSendable() throws {
        let source = """
        final class Box: @unchecked Swift.Sendable {}
        Swift.Task.detached {}
        Task<Void, Never>.detached {}
        Swift.Task<Void, Never>.detached {}
        `Task`.`detached` {}
        """
        XCTAssertEqual(try analyze(source: source, path: "App.swift").map(\.rule), ["SWCON002", "SWCON003", "SWCON003", "SWCON003", "SWCON003"])
    }

    func testUnicodeColumnsUseUTF16CodeUnits() throws {
        let source = "let label = \"🦊\"; let x = try! f()\r\n"
        let result = try analyze(source: source, path: "Unicode.swift")
        XCTAssertEqual(result.count, 1)
        XCTAssertEqual(result[0].column, 27)
        let second = try analyze(source: "let a = 0\r\n" + source, path: "CRLF.swift")
        XCTAssertEqual(second[0].line, 2)
        XCTAssertEqual(second[0].column, 27)
    }

    func testSyntaxFailureIsNotACleanReport() {
        XCTAssertThrowsError(try analyze(source: "func broken( {", path: "Broken.swift"))
    }

    func testConditionalCompilationIsScannedInEveryBranch() throws {
        let source = """
        #if os(iOS)
        try! onIOS()
        #else
        try! elsewhere()
        #endif
        """
        XCTAssertEqual(try analyze(source: source, path: "Conditional.swift").count, 2)
    }
    private func function(lines: Int) -> String {
        (["func f() {"] + Array(repeating: "    work()", count: lines - 2) + ["}"]).joined(separator: "\n")
    }

    func testFunctionLengthBoundariesAndDeclarationLine() throws {
        XCTAssertTrue(try analyze(source: function(lines: 50), path: "App.swift").isEmpty)
        let over = try analyze(source: "@MainActor\n" + function(lines: 51), path: "App.swift")
        XCTAssertEqual(over.count, 1)
        XCTAssertEqual(over[0].rule, "SWMAINT001")
        XCTAssertEqual(over[0].line, 2)
        XCTAssertEqual(over[0].measured, 51)
        for length in [200, 201] {
            XCTAssertEqual(try analyze(source: function(lines: length), path: "App.swift").first?.measured, length)
        }
    }

    func testFileLengthUsesPhysicalLinesWithoutATrailingPhantomLine() throws {
        for separator in ["\n", "\r\n", "\r"] {
            let source = Array(repeating: "// a line", count: 301).joined(separator: separator)
            for ending in ["", separator] {
                let findings = try analyze(source: source + ending, path: "App.swift")
                XCTAssertEqual(findings.count, 1)
                XCTAssertEqual(findings[0].rule, "SWMAINT002")
                XCTAssertEqual(findings[0].measured, 301)
            }
        }
        XCTAssertTrue(try analyze(source: String(repeating: "\n", count: 300), path: "App.swift").isEmpty)
    }

    func testForceUnwrapIsNotIUOOrNegationOrForcedTryCast() throws {
        let source = """
        var outlet: String!
        func f(_ value: String!) {
            let _ = value!
            let _ = !condition
            let _ = try! load()
            let _ = object as! String
            let text = "value!"
        }
        """
        let findings = try analyze(source: source, path: "App.swift")
        XCTAssertEqual(findings.map(\.rule), ["SWSAFE003", "SWSAFE001", "SWSAFE002"])
        XCTAssertEqual(findings[0].line, 3)
    }

    func testParametersIncludeDefaultsAndVariadicsAndDistinguishBoolTypes() throws {
        let source = """
        func f(a: Bool, b: Swift.Bool, c: Bool?, d: [Bool], e: (Bool) -> Void, f: inout Bool) {}
        struct Box {
            init(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int = 0) {}
            subscript(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int...) -> Int { 0 }
        }
        let callback: (Bool, Bool, Bool, Bool, Bool, Bool) -> Void = { _, _, _, _, _, _ in }
        """
        let findings = try analyze(source: source, path: "App.swift")
        XCTAssertEqual(findings.filter { $0.rule == "SWAPI001" }.map(\.measured), [6, 6, 6])
        XCTAssertEqual(findings.filter { $0.rule == "SWAPI002" }.count, 3)
        XCTAssertTrue(try analyze(source: "func f(a: Int, b: Int, c: Int, d: Int, e: Int) {}", path: "App.swift").isEmpty)
    }

    func testNestedFunctionLengthAndLoneCRLocations() throws {
        let source = "func outer() {\n" + function(lines: 51) + "\n}"
        let findings = try analyze(source: source, path: "App.swift")
        XCTAssertEqual(findings.filter { $0.rule == "SWMAINT001" }.map(\.measured), [53, 51])
        let cr = try analyze(source: "let x = 0\rlet label = \"🦊\"; let y = try! f()\r", path: "CR.swift")
        XCTAssertEqual(cr.first?.line, 2)
        XCTAssertEqual(cr.first?.column, 27)
    }

}
