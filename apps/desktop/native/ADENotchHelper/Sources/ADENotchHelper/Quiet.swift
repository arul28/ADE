import Darwin
import Foundation

/// When macOS itself would hold a banner back: a Focus is on, or the screen is
/// being watched (shared or recorded). The notch then shows nothing and hands
/// the event back, and DAEX posts its normal banner, which macOS treats by the
/// person's own rules.
enum Quiet {
    static func now() -> Bool { screenWatched() || focusOn() }

    /// True while anything streams or records a display. macOS has no public
    /// call for it; a system without this one answers false.
    private static func screenWatched() -> Bool {
        typealias Query = @convention(c) () -> Bool
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGSIsScreenWatcherPresent") else { return false }
        return unsafeBitCast(symbol, to: Query.self)()
    }

    /// A Focus the person turned on. The file needs Full Disk Access; without
    /// it the answer is false, as macOS tells other apps nothing about Focus.
    private static func focusOn() -> Bool {
        let file = FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/DoNotDisturb/DB/Assertions.json")
        guard let data = try? Data(contentsOf: file),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let stores = root["data"] as? [[String: Any]]
        else { return false }
        return stores.contains { !(($0["storeAssertionRecords"] as? [Any]) ?? []).isEmpty }
    }
}
