// swift-tools-version: 6.4
import PackageDescription

let package = Package(
    name: "SentoriLintSwift",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "sentori-lint-swift", targets: ["SentoriLintSwift"])],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-syntax.git", exact: "604.0.0")
    ],
    targets: [
        .executableTarget(
            name: "SentoriLintSwift",
            dependencies: [
                .product(name: "SwiftSyntax", package: "swift-syntax"),
                .product(name: "SwiftParser", package: "swift-syntax"),
                .product(name: "SwiftParserDiagnostics", package: "swift-syntax"),
            ]
        ),
        .testTarget(name: "SentoriLintSwiftTests", dependencies: ["SentoriLintSwift"]),
    ]
)
