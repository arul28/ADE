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
  /// The device a held lease is on ("iPhone 17 Pro"); nil when not known.
  var target: String? = nil
  var since: String
  var lastUsedAt: String
  /// The session holds the tool (a lease), so the mark stays past the turn.
  var held: Bool
}

/// What the phone keeps of a session's marks across the database round trip
/// (`SyncService.sessionToolUseOverlay`): neither field has a column.
struct SessionToolUseOverlay: Equatable {
  var toolUse: [SessionToolUse]?
  var currentTurnStartedAt: String?

  init(_ session: TerminalSessionSummary) {
    toolUse = session.toolUse
    currentTurnStartedAt = session.currentTurnStartedAt
  }

  init(toolUse: [SessionToolUse]?, currentTurnStartedAt: String?) {
    self.toolUse = toolUse
    self.currentTurnStartedAt = currentTurnStartedAt
  }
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

/// A mark's glyph. A tool that is a brand shows that brand's real mark, as
/// the desktop does (`workToolBrandMarks.tsx`): `apple.logo` for a Mac, and
/// the desktop's own Simple Icons paths for Android, Windows and Tux
/// (`AndroidLogo`, `WindowsLogo`, `LinuxLogo` assets). The iOS Simulator is an
/// iPhone carrying the Apple mark, so it never reads as the Mac, and the cloud
/// iPhone a phone with a cloud badge (desktop `IosSimulatorMark`,
/// `CloudIphoneMark`). DAEX's own tools use SF Symbols, as the desktop uses its
/// icon set.
enum SessionToolUseGlyph: Equatable {
  case symbol(String)
  case asset(String)
  case simulator
  case cloudPhone
}

func sessionToolUseGlyph(_ use: SessionToolUse) -> SessionToolUseGlyph {
  switch use.tool {
  case "ios-simulator": return .simulator
  case "android-emulator": return .asset("AndroidLogo")
  case "desktop":
    switch use.desktopKind {
    case "windows": return .asset("WindowsLogo")
    case "linux": return .asset("LinuxLogo")
    default: return .symbol("apple.logo")
    }
  case "app-control": return .symbol("macwindow")
  case "browser": return .symbol("globe")
  case "cloud-iphone": return .cloudPhone
  case "machine":
    switch use.machinePlatform {
    case "darwin": return .symbol("apple.logo")
    case "win32": return .asset("WindowsLogo")
    case "linux": return .asset("LinuxLogo")
    default: return .symbol("desktopcomputer")
    }
  default: return .symbol("wrench.and.screwdriver")
  }
}

/// Each brand's own colour where it has one (desktop `BRAND_COLORS`); the
/// rest take the row's text colour.
private func sessionToolUseTint(_ use: SessionToolUse) -> Color {
  switch sessionToolUseGlyph(use) {
  case .asset("AndroidLogo"): return Color(red: 0x3D / 255, green: 0xDC / 255, blue: 0x84 / 255)
  case .asset("WindowsLogo"): return Color(red: 0x00 / 255, green: 0x78 / 255, blue: 0xD4 / 255)
  default: return ADEColor.textPrimary
  }
}

/// "iOS Simulator · iPhone 17 Pro", "Browser · Studio Mac", as the desktop tooltip.
func sessionToolUseLabel(_ use: SessionToolUse) -> String {
  if use.tool == "machine" { return sessionToolUseName(use) }
  var parts = [sessionToolUseName(use)]
  if let target = use.target?.trimmingCharacters(in: .whitespaces), !target.isEmpty { parts.append(target) }
  if use.machineKey != nil { parts.append(use.machineName ?? "another machine") }
  return parts.joined(separator: " · ")
}

/// What VoiceOver reads for a row's marks: "Using iOS Simulator · iPhone 17 Pro, Browser · Studio Mac".
func sessionToolUseAccessibilityText(_ uses: [SessionToolUse]) -> String? {
  guard !uses.isEmpty else { return nil }
  return "Using " + uses.map(sessionToolUseLabel).joined(separator: ", ")
}

// MARK: - The marks

/// A session's tool-use marks on its Work row: up to three glyphs, the rest as
/// "+N". The cloud iPhone never folds (desktop `foldMarks`). Information only:
/// the row's own tap opens the session, and the chat's tools sheet opens each
/// tool.
struct WorkSessionToolUseMarks: View {
  let uses: [SessionToolUse]
  var limit: Int = 3
  /// The row's other line-1 glyphs' size, so a mark reads as one of them.
  @ScaledMetric(relativeTo: .caption) var glyphSize: CGFloat = 13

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
    HStack(spacing: 5) {
      ForEach(fold.visible, id: \.self) { use in
        SessionToolUseMark(use: use, size: glyphSize)
      }
      if fold.folded > 0 {
        Text("+\(fold.folded)")
          .font(.caption.weight(.semibold).monospacedDigit())
          .foregroundStyle(ADEColor.textSecondary)
      }
    }
    .fixedSize()
    // The row's own label says it (`sessionToolUseAccessibilityText`).
    .accessibilityHidden(true)
  }
}

/// One mark at `size`, centred in a square so the marks line up whatever the
/// logo's own proportions.
private struct SessionToolUseMark: View {
  let use: SessionToolUse
  let size: CGFloat

  var body: some View {
    Group {
      switch sessionToolUseGlyph(use) {
      case .symbol(let name):
        Image(systemName: name).resizable().scaledToFit()
      case .asset(let name):
        Image(name).renderingMode(.template).resizable().scaledToFit()
      case .simulator:
        ZStack {
          Image(systemName: "iphone").resizable().scaledToFit()
          Image(systemName: "apple.logo").resizable().scaledToFit()
            .frame(width: size * 0.34, height: size * 0.34)
            .offset(y: size * 0.04)
        }
      case .cloudPhone:
        // The phone is cut away around the badge, so it reads on any background.
        let badge = size * 0.58
        ZStack(alignment: .bottomTrailing) {
          Image(systemName: "iphone").resizable().scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .mask {
              Rectangle()
                .overlay(alignment: .bottomTrailing) {
                  Circle().frame(width: badge + 2, height: badge + 2).offset(x: 1, y: 1).blendMode(.destinationOut)
                }
                .compositingGroup()
            }
          Image(systemName: "cloud.fill").resizable().scaledToFit()
            .frame(width: badge, height: badge)
            .foregroundStyle(ADEColor.accent)
        }
      }
    }
    .fontWeight(.semibold)
    .foregroundStyle(sessionToolUseTint(use))
    .frame(width: size, height: size)
  }
}
