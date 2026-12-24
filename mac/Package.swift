// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "StupidSimpleFinancials",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "StupidSimpleFinancials", path: "Sources/StupidSimpleFinancials")
    ]
)
