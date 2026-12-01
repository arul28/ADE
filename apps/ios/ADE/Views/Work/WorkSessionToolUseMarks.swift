import SwiftUI

// MARK: - The record (desktop `shared/sessionToolUse.ts`)

/// One tool a session is using, from `TerminalSessionSummary.toolUse`. The
/// brain that runs the session keeps the record (`sessionToolUseRecord.ts`);
/// the phone only shows it. Mirrors desktop `SessionToolUse`.
struct SessionToolUse: Codable, Equatable, Hashable {
  /// `ios-simulator`, `android-emulator`, `desktop`, `app-control`, `browser`,
  /// `cloud-iphone` or `machine`. A tool this build does not know is kept and
  /// drawn with a generic glyph, so a newer brain never drops a row.
  var tool: String
  /// Another machine the tool ran on; nil for the session's own machine.
  var machineKey: String? = nil
  var machineName: String? = nil
  var machinePlatform: String? = nil
  /// `desktop` only: `mac`, `windows` or `linux`.
  var desktopKind: String? = nil
  var since: String
  var lastUsedAt: String
  /// The session holds the tool (a lease), so the mark stays past the turn.
  var held: Bool
}

/// The desktop's fixed order (`SESSION_TOOL_USE_TOOLS`), so a mark never moves
/// when another one comes or goes.
private let sessionToolUseOrder = ["ios-simulator", "android-emulator", "desktop", "app-control", "browser", "cloud-iphone", "machine"]

/// Live: held, or used in the turn that runs now (desktop `isSessionToolUseLive`).
/// A turn whose start is unknown counts every use while it runs.
func isSessionToolUseLive(_ use: SessionToolUse, runtimeState: String, currentTurnStartedAt: String?) -> Bool {
  if use.held { return true }
  guard runtimeState == "running" || runtimeState == "waiting-input" else { return false }
  guard let turnStart = prParsedDate(currentTurnStartedAt) else { return true }
  guard let used = prParsedDate(use.lastUsedAt) else { return false }
  return used >= turnStart
}

/// The live uses in the fixed order (tool, then machine name).
func liveSessionToolUse(_ uses: [SessionToolUse]?, runtimeState: String, currentTurnStartedAt: String?) -> [SessionToolUse] {
  guard let uses, !uses.isEmpty else { return [] }
  return uses
    .filter { isSessionToolUseLive($0, runtimeState: runtimeState, currentTurnStartedAt: currentTurnStartedAt) }
    .sorted { a, b in
      let left = sessionToolUseOrder.firstIndex(of: a.tool) ?? sessionToolUseOrder.count
      let right = sessionToolUseOrder.firstIndex(of: b.tool) ?? sessionToolUseOrder.count
      if left != right { return left < right }
      return (a.machineName ?? a.machineKey ?? "") < (b.machineName ?? b.machineKey ?? "")
    }
}

/// The tool's name, as the desktop mark names it.
func sessionToolUseName(_ use: SessionToolUse) -> String {
  switch use.tool {
  case "ios-simulator": return "iOS Simulator"
  case "android-emulator": return "Android emulator"
  case "desktop":
    switch use.desktopKind {
    case "windows": return "Windows desktop"
    case "linux": return "Linux desktop"
    default: return "Mac desktop"
    }
  case "app-control": return "App Control"
  case "browser": return "Browser"
  case "cloud-iphone": return "\(Brand.cloudName) iPhone"
  case "machine": return use.machineName ?? "Another machine"
  default: return "A tool"
  }
}

func sessionToolUseSymbol(_ use: SessionToolUse) -> String {
  switch use.tool {
  case "ios-simulator": return "iphone"
  case "android-emulator": return "smartphone"
  case "desktop": return use.desktopKind == "windows" ? windowsDesktopSymbolName : "desktopcomputer"
  case "app-control": return "macwindow"
  case "browser": return "globe"
  case "cloud-iphone": return "iphone.radiowaves.left.and.right"
  case "machine": return "server.rack"
  default: return "wrench.and.screwdriver"
  }
}

/// What VoiceOver reads for a row's marks: "Using iOS Simulator, Browser on Studio Mac".
func sessionToolUseAccessibilityText(_ uses: [SessionToolUse]) -> String? {
  guard !uses.isEmpty else { return nil }
  let names = uses.map { use -> String in
    let name = sessionToolUseName(use)
    guard use.tool != "machine", let machine = use.machineName, !machine.isEmpty else { return name }
    return "\(name) on \(machine)"
  }
  return "Using " + names.joined(separator: ", ")
}

// MARK: - The marks

/// A session's tool-use marks on its Work row: up to three glyphs, the rest as
/// "+N". The cloud iPhone never folds (desktop `foldMarks`). Information only:
/// the row's own tap opens the session, and the chat's tools sheet opens each
/// tool.
struct WorkSessionToolUseMarks: View {
  let uses: [SessionToolUse]
  var limit: Int = 3

  /// The desktop's rule, in the fixed order: past the limit, one seat goes to
  /// "+N" and one to the phone when there is one.
  private var shown: (visible: [SessionToolUse], folded: Int) {
    guard uses.count > limit else { return (uses, 0) }
    let hasPhone = uses.contains { $0.tool == "cloud-iphone" }
    let seats = Set(uses.filter { $0.tool != "cloud-iphone" }.prefix(max(0, limit - (hasPhone ? 2 : 1))))
    let visible = uses.filter { $0.tool == "cloud-iphone" || seats.contains($0) }
    return (visible, uses.count - visible.count)
  }

  var body: some View {
    let fold = shown
    HStack(spacing: 3) {
      ForEach(fold.visible, id: \.self) { use in
        Image(systemName: sessionToolUseSymbol(use))
          .font(.caption2.weight(.semibold))
          // Held reads stronger than a use of this turn, as on desktop.
          .foregroundStyle(use.held ? ADEColor.accent : ADEColor.textSecondary)
      }
      if fold.folded > 0 {
        Text("+\(fold.folded)")
          .font(.caption2.weight(.semibold).monospacedDigit())
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .fixedSize()
    // The row's own label says it (`sessionToolUseAccessibilityText`).
    .accessibilityHidden(true)
  }
}
