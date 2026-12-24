// swift-tools-version: 6.0
import PackageDescription

// What needs no phone, and so is tested without one: the wall's sums, the
// database, the server's language and the uploads.
let package = Package(
    name: "Engine",
    platforms: [.iOS("26.0"), .macOS("15.0")],
    products: [.library(name: "Engine", targets: ["Engine"])],
    targets: [
        .target(name: "Engine", resources: [.copy("Resources/towns.bin")], swiftSettings: [.swiftLanguageMode(.v5), .enableUpcomingFeature("BareSlashRegexLiterals")], linkerSettings: [.linkedLibrary("sqlite3")]),
        .testTarget(name: "EngineTests", dependencies: ["Engine"], swiftSettings: [.swiftLanguageMode(.v5), .enableUpcomingFeature("BareSlashRegexLiterals")]),
    ]
)
