import ADENotchHelperCore
import AppKit

/// `--demo`: every state the notch can be in, on made-up chats, so the shape
/// and motion can be judged with no DAEX behind it.
@MainActor
enum Demo {
    /// Provider logos from the repo's iPhone assets (development builds only).
    private static let assets: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // Sources/ADENotchHelper
        .deletingLastPathComponent() // Sources
        .deletingLastPathComponent() // native/ADENotchHelper
        .deletingLastPathComponent() // desktop/native
        .deletingLastPathComponent() // apps/desktop
        .deletingLastPathComponent() // apps
        .appending(path: "ios/ADE/Assets.xcassets")

    private static func logo(_ set: String, _ file: String) -> String {
        assets.appending(path: "\(set).imageset/\(file)").path
    }

    static func play(on controller: NotchController, loop: Bool) {
        // Lobe's avatar colours and mark sizes, as DAEX's ProviderLogo draws them.
        let claude = PeekAvatar(path: logo("ProviderClaude", "claude-color.svg"), background: "#D97757", template: true, scale: 0.62)
        let codex = PeekAvatar(path: logo("ProviderCodex", "codex-color.svg"), background: "#FFFFFF", scale: 1)
        let cursor = PeekAvatar(path: logo("ProviderCursor", "cursor.svg"), background: "#000000", template: true, scale: 0.56)
        let studio = PeekMachine(name: "Mac Studio", platform: .mac, formFactor: .box, color: "#2bc4b4")
        let macbook = PeekMachine(name: "MacBook", platform: .mac, formFactor: .laptop, color: "#e26fb1")
        let cloud = PeekMachine(name: "DAEX Cloud", platform: .linux, cloud: true)
        let peeks: [PeekItem] = [
            PeekItem(id: "1", kind: .needsYou, title: "Fix token refresh race", detail: "wants to run a command",
                     lane: "auth-fix", laneColor: "#7c83ff", machine: studio, avatar: claude),
            PeekItem(id: "2", kind: .done, title: "Speed up the PR list", detail: "checks passing",
                     lane: "perf-pass", laneColor: "#2bc4b4", insertions: 184, deletions: 32, machine: cloud, avatar: codex),
            PeekItem(id: "3", kind: .failed, title: "Polish the settings page", detail: "tsc exited with code 2",
                     lane: "ui-polish", laneColor: "#e8a33d", avatar: cursor),
        ]
        let burst: [PeekItem] = [
            PeekItem(id: "4", kind: .done, title: "Add Linear sync retries", lane: "linear-sync", laneColor: "#8fc93a",
                     insertions: 46, deletions: 9, avatar: claude),
            PeekItem(id: "5", kind: .done, title: "Write the release notes", lane: "release", laneColor: "#f08a4b",
                     insertions: 112, deletions: 0, machine: macbook, avatar: codex),
            PeekItem(id: "6", kind: .needsYou, title: "Migrate the lanes table", detail: "asked a question",
                     lane: "db-migrate", laneColor: "#3aa8e8", machine: studio, avatar: claude),
        ]
        let settled = PeekItem(id: "7", kind: .settled, title: "PR #812 merged", detail: "3 chats settled",
                               lane: "perf-pass", laneColor: "#2bc4b4")
        let summary = PeekItem(id: "8", kind: .summary, title: "While you were away", detail: "1 needs you · 4 done")

        Task { @MainActor in
            func wait(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }
            controller.handle(.settings(peekSeconds: 4, sound: nil))
            repeat {
                await wait(1.5)
                for item in peeks {
                    controller.handle(.peek(item))
                    await wait(5.6)
                }
                // Three land together: one peek, "+2"; a hover lists them.
                for item in burst {
                    controller.handle(.peek(item))
                    await wait(0.45)
                }
                await wait(1.4)
                controller.model.setHovering(true)
                await wait(2.6)
                controller.model.setHovering(false)
                await wait(3.4)
                controller.handle(.peek(settled))
                await wait(5.6)
                controller.handle(.peek(summary))
                await wait(5.6)
            } while loop
        }
    }
}
