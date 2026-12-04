// swift-tools-version: 5.9

import PackageDescription

// The notch helper: DAEX's peeks and the quick prompt's notch frame, drawn
// natively over the menu bar. Plan: docs/plans/daex-notch.md.
let package = Package(
    name: "ADENotchHelper",
    platforms: [
        // Observation and `.spring(duration:bounce:)`. Every Mac with a notch runs it.
        .macOS(.v14),
    ],
    products: [
        .library(name: "ADENotchHelperCore", targets: ["ADENotchHelperCore"]),
        .executable(name: "ade-notch-helper", targets: ["ADENotchHelper"]),
    ],
    targets: [
        .target(name: "ADENotchHelperCore"),
        .executableTarget(name: "ADENotchHelper", dependencies: ["ADENotchHelperCore"]),
    ]
)
