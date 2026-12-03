import SwiftUI

/// Settings' pages, in the desktop sidebar's order and under its group names
/// (`SETTINGS_TABS` in `apps/desktop/src/shared/settingsManifest.ts`), so a
/// person who learns one finds the other in the same place. One exception:
/// Machines comes first, above General, because on the phone the machines it
/// works on matter most. A desktop page the
/// phone cannot reach (Keyboard, the desktop's own Appearance, ADE MCP,
/// Secrets, Location, Storage) is left out rather than shown empty: the
/// machine has no command a phone may call for it.
enum SettingsRoute: String, CaseIterable, Identifiable, Hashable {
  case machines
  case general
  case account
  case usage
  case chat
  case providers
  case integrations
  /// The account's ADE Cloud (the desktop's own sidebar tab). Listed only
  /// with access (`cloudAvailable && cloudSupported`).
  case adeCloud
  case notifications
  case appearance
  case lanes
  /// The lanes of the open project this account shares with other people,
  /// from every live computer with the project (the desktop's Sharing page,
  /// for the open project: each computer answers for its own lanes).
  case sharing
  /// What agents may spend on the open project (the desktop's Project ›
  /// Agents page; the spend cap follows the account, so the phone edits it).
  case agents
  /// Recently deleted and the archive, from every live computer with the
  /// project (the desktop's Deleted & Archived page).
  case deletedArchived
  case advanced

  var id: String { rawValue }

  var title: String {
    switch self {
    case .general: return "General"
    case .account: return "Account"
    case .usage: return "Usage"
    case .chat: return "Chat"
    case .providers: return "Providers"
    case .integrations: return "Integrations"
    case .adeCloud: return Brand.cloudName
    case .notifications: return "Notifications"
    case .appearance: return "Appearance"
    case .lanes: return "Lanes"
    case .sharing: return "Sharing"
    case .agents: return "Agents"
    case .deletedArchived: return "Deleted & Archived"
    case .machines: return "Machines"
    case .advanced: return "Advanced"
    }
  }

  /// The line under the page title, the desktop page's description where the
  /// phone's page covers the same ground. Nil where the desktop has none.
  var subtitle: String? {
    switch self {
    case .general, .account, .providers, .machines: return nil
    case .usage: return "Spend and pacing across your providers and machines."
    case .chat: return "How agents behave in chat, and what they may spend."
    case .integrations: return "GitHub, Linear, Jira and webhooks: the services \(Brand.name) and your agents use."
    case .adeCloud: return nil
    case .notifications: return "What \(Brand.name) tells you about running work, and where."
    case .appearance: return "How \(Brand.name) looks on this \(UIDevice.current.model)."
    case .lanes: return "How new lanes start in this project."
    case .sharing: return "Lanes of this project you share with other people, on every computer."
    case .agents: return "What agents may spend on this project, on every computer."
    case .deletedArchived: return "Lanes and chats you deleted or archived, on every computer."
    case .advanced: return "How this phone reaches its machine, delivery checks, and this build."
    }
  }

  var symbol: String {
    switch self {
    case .general: return "gearshape"
    case .account: return "person.crop.circle"
    case .usage: return "chart.bar"
    case .chat: return "bubble.left"
    case .providers: return "cpu"
    case .integrations: return "square.grid.2x2"
    case .adeCloud: return "cloud"
    case .notifications: return "bell"
    case .appearance: return "circle.lefthalf.filled"
    case .lanes: return "arrow.triangle.branch"
    case .sharing: return "person.2"
    case .agents: return "dollarsign.circle"
    case .deletedArchived: return "clock.arrow.circlepath"
    case .machines: return "desktopcomputer"
    case .advanced: return "wrench.and.screwdriver"
    }
  }

  /// The colour of the page's tile in the settings list.
  var tint: ADESettingsTint {
    switch self {
    case .general: return .slate
    case .account: return .accent
    case .usage: return .green
    case .chat: return .blue
    case .providers: return .violet
    case .integrations: return .orange
    case .adeCloud: return .blue
    case .notifications: return .red
    case .appearance: return .teal
    case .lanes: return .amber
    case .sharing: return .violet
    case .agents: return .green
    case .deletedArchived: return .orange
    case .machines: return .pink
    case .advanced: return .slate
    }
  }

  var group: SettingsRouteGroup {
    switch self {
    case .machines, .general: return .overview
    case .account, .usage: return .you
    case .chat, .providers, .integrations, .adeCloud, .notifications, .appearance: return .app
    case .lanes, .sharing, .agents, .deletedArchived: return .project
    case .advanced: return .system
    }
  }
}

/// The desktop sidebar's groups (`SETTINGS_GROUPS`). Machines and General are
/// rows above them with no heading of their own.
enum SettingsRouteGroup: CaseIterable {
  case overview, you, app, project, system

  var title: String? {
    switch self {
    case .overview: return nil
    case .you: return "You"
    case .app: return "App"
    case .project: return "Project"
    case .system: return "System"
    }
  }
}

// MARK: - Shared page copy

/// The notices and save toasts every machine-backed Settings page shows the
/// same way.
enum SettingsPageCopy {
  static let connectMachine = "Connect a machine to change these."
  static let openProject = "Open a project to change these."

  static func updateADE(on machine: String) -> String {
    "Update \(Brand.name) on \(machine) to change this here."
  }

  static func queued(on machine: String) -> String {
    "Saved. It reaches \(machine) when it reconnects."
  }

  /// Runs one optimistic save and returns the toast it ends with: none when
  /// the machine applied it, a note when the phone holds it until the machine
  /// is back, or `failure` and the reason after `revert` (given the reason)
  /// puts the control back.
  @MainActor
  static func commit(
    failure: String,
    on machine: String,
    revert: (_ reason: String) -> Void,
    _ write: () async throws -> SettingsWriteOutcome
  ) async -> ADEToastMessage? {
    do {
      return try await write() == .queued ? ADEToastMessage(text: queued(on: machine), kind: .info) : nil
    } catch {
      let reason = SyncUserFacingError.message(for: error)
      revert(reason)
      // The headline without its full stop; the reason goes on the line below.
      let headline = failure.hasSuffix(".") ? String(failure.dropLast()) : failure
      return ADEToastMessage(text: headline, kind: .failure, detail: reason)
    }
  }
}
