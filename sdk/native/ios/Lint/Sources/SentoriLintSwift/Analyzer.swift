import Foundation
import SwiftParser
import SwiftParserDiagnostics
import SwiftSyntax

struct Finding: Codable, Equatable {
    let rule: String
    let path: String
    let line: Int
    let column: Int
    let measured: Int?

    init(rule: String, path: String, line: Int, column: Int, measured: Int? = nil) {
        self.rule = rule
        self.path = path
        self.line = line
        self.column = column
        self.measured = measured
    }
}

struct AnalysisFailure: Error, CustomStringConvertible {
    let description: String
}

final class SwiftQualityVisitor: SyntaxVisitor {
    private let converter: SourceLocationConverter
    private let path: String
    var findings: [Finding] = []

    init(tree: SourceFileSyntax, path: String) {
        self.converter = SourceLocationConverter(fileName: path, tree: tree)
        self.path = path
        super.init(viewMode: .sourceAccurate)
    }

    private func identifier(_ text: String) -> String {
        text.hasPrefix("`") && text.hasSuffix("`") ? String(text.dropFirst().dropLast()) : text
    }

    private func report(_ rule: String, _ node: some SyntaxProtocol, measured: Int? = nil) {
        let location = converter.location(for: node.positionAfterSkippingLeadingTrivia)
        findings.append(Finding(rule: rule, path: path, line: location.line, column: location.column, measured: measured))
    }

    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind {
        if let body = node.body {
            let start = converter.location(for: node.funcKeyword.positionAfterSkippingLeadingTrivia).line
            let end = converter.location(for: body.rightBrace.positionAfterSkippingLeadingTrivia).line
            let length = end - start + 1
            if length > 50 { report("SWMAINT001", node.funcKeyword, measured: length) }
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionParameterClauseSyntax) -> SyntaxVisitorContinueKind {
        if node.parameters.count > 5 {
            report("SWAPI001", node.leftParen, measured: node.parameters.count)
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionParameterSyntax) -> SyntaxVisitorContinueKind {
        let type = node.type.as(AttributedTypeSyntax.self)?.baseType ?? node.type
        let tokens = type.tokens(viewMode: .sourceAccurate).map { identifier($0.text) }
        if tokens == ["Bool"] || tokens == ["Swift", ".", "Bool"] {
            report("SWAPI002", node.type)
        }
        return .visitChildren
    }

    override func visit(_ node: ForceUnwrapExprSyntax) -> SyntaxVisitorContinueKind {
        report("SWSAFE003", node.exclamationMark)
        return .visitChildren
    }

    override func visit(_ node: TryExprSyntax) -> SyntaxVisitorContinueKind {
        if node.questionOrExclamationMark?.text == "!" { report("SWSAFE001", node.tryKeyword) }
        return .visitChildren
    }

    override func visit(_ node: UnresolvedAsExprSyntax) -> SyntaxVisitorContinueKind {
        if node.questionOrExclamationMark?.text == "!" { report("SWSAFE002", node.asKeyword) }
        return .visitChildren
    }

    override func visit(_ node: DeclModifierSyntax) -> SyntaxVisitorContinueKind {
        if node.name.text == "nonisolated", node.detail?.detail.text == "unsafe" {
            report("SWCON001", node)
        }
        return .visitChildren
    }

    override func visit(_ node: InheritedTypeSyntax) -> SyntaxVisitorContinueKind {
        if let attributed = node.type.as(AttributedTypeSyntax.self),
           attributed.attributes.contains(where: { element in
               element.as(AttributeSyntax.self)?.attributeName.trimmedDescription == "unchecked"
           }) {
            let tokens = attributed.baseType.tokens(viewMode: .sourceAccurate).map { identifier($0.text) }
            if tokens == ["Sendable"] || tokens == ["Swift", ".", "Sendable"] {
                report("SWCON002", node.type)
            }
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        if let member = node.calledExpression.as(MemberAccessExprSyntax.self),
           identifier(member.declName.baseName.text) == "detached", let base = member.base {
            // The parser cannot resolve shadowed symbols. Limit the rule to
            // explicitly spelled Task/Swift.Task, including generic arguments.
            let expression = base.as(GenericSpecializationExprSyntax.self)?.expression ?? base
            let tokens = expression.tokens(viewMode: .sourceAccurate).map { identifier($0.text) }
            if tokens == ["Task"] || tokens == ["Swift", ".", "Task"] {
                report("SWCON003", member)
            }
        }
        return .visitChildren
    }
}

func analyze(source: String, path: String) throws -> [Finding] {
    let tree = Parser.parse(source: source)
    if tree.hasError {
        let errors = ParseDiagnosticsGenerator.diagnostics(for: tree)
        let detail = errors.prefix(5).map { $0.message }.joined(separator: "; ")
        throw AnalysisFailure(description: "\(path): Swift parse failed: \(detail)")
    }
    let visitor = SwiftQualityVisitor(tree: tree, path: path)
    visitor.walk(tree)
    // SwiftSyntax columns are UTF-8 bytes; JSON/SARIF columns use UTF-16
    // code units. Keep physical line starts for LF, CRLF, and lone CR.
    let bytes = Array(source.utf8)
    var starts = [0]
    var index = 0
    while index < bytes.count {
        if bytes[index] == 13 {
            if index + 1 < bytes.count && bytes[index + 1] == 10 { index += 1 }
            starts.append(index + 1)
        } else if bytes[index] == 10 {
            starts.append(index + 1)
        }
        index += 1
    }
    let physicalLines = bytes.isEmpty ? 0 : starts.count - (starts.last == bytes.count ? 1 : 0)
    if physicalLines > 300 {
        visitor.findings.append(Finding(rule: "SWMAINT002", path: path, line: 1, column: 1, measured: physicalLines))
    }
    return visitor.findings.map { finding in
        let start = starts[finding.line - 1]
        let prefix = bytes[start..<(start + finding.column - 1)]
        let column = String(decoding: prefix, as: UTF8.self).utf16.count + 1
        return Finding(rule: finding.rule, path: path, line: finding.line, column: column, measured: finding.measured)
    }
}
