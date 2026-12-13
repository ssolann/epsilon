// swift-tools-version:5.9
// native/capture/Package.swift
import PackageDescription

let package = Package(
    name: "epsilon-capture",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "epsilon-capture", targets: ["EpsilonCapture"]),
    ],
    targets: [
        .executableTarget(
            name: "EpsilonCapture",
            path: "Sources/EpsilonCapture",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("ImageIO"),
            ]
        ),
    ]
)
