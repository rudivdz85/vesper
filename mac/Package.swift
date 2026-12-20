// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Vesper",
    platforms: [.macOS(.v26)],
    dependencies: [
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.7"),
        .package(url: "https://github.com/livekit/livekit-wakeword", from: "2.1.2"),
    ],
    targets: [
        .target(name: "VesperKit"),
        // Everything that listens or fingerprints audio; VesperKit stays free of these libraries.
        .target(name: "VesperAudio", dependencies: [
            .product(name: "FluidAudio", package: "FluidAudio"),
            .product(name: "LiveKitWakeWord", package: "livekit-wakeword"),
        ]),
        .executableTarget(name: "Vesper", dependencies: ["VesperKit", "VesperAudio"]),
        .executableTarget(name: "VesperHotKey", dependencies: ["VesperKit"]),
        .testTarget(name: "VesperKitTests", dependencies: ["VesperKit"]),
        .testTarget(name: "VesperAudioTests", dependencies: ["VesperAudio", "VesperKit"], resources: [.copy("Fixtures")]),
    ]
)
