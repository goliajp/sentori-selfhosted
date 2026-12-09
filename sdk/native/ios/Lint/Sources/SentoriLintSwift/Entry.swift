import Foundation

private struct Request: Decodable {
    let version: Int
    let files: [String]
}
private struct Response: Encodable {
    let version = 1
    let ruleset = "swift-syntax-604.0.0/swift-quality-v2.1"
    let files: [String]
    let diagnostics: [Finding]
}

@main
struct SentoriLintSwift {
    static func main() {
        do {
            if CommandLine.arguments.dropFirst() == ["--version"] {
                print("sentori-lint-swift 0.2.1 (swift-syntax 604.0.0)")
                return
            }
            guard CommandLine.arguments.count == 1 else {
                throw AnalysisFailure(description: "Pass a version 1 JSON request on stdin, or --version.")
            }
            let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
            guard request.version == 1, Set(request.files).count == request.files.count else {
                throw AnalysisFailure(description: "Unsupported request version or duplicate files.")
            }
            var findings: [Finding] = []
            for path in request.files {
                guard !path.hasPrefix("/"), !path.split(separator: "/").contains(".."), path.hasSuffix(".swift") else {
                    throw AnalysisFailure(description: "Expected repository-relative Swift path: \(path)")
                }
                let source = try String(contentsOfFile: path, encoding: .utf8)
                findings += try analyze(source: source, path: path)
            }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let data = try encoder.encode(Response(files: request.files, diagnostics: findings))
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([10]))
        } catch {
            FileHandle.standardError.write(Data("sentori-lint-swift: \(error)\n".utf8))
            exit(2)
        }
    }
}
