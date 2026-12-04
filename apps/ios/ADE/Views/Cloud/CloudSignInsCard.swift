import SwiftUI

/// The GitHub row inside "Sign-ins on DAEX Cloud", shared by both the
/// machine-backed card (`CloudSignInsCard`) and the direct account view
/// (`CloudDashboardCards`). Shows the real GitHub state (account GitHub App,
/// plus any shared `gh` CLI login or PAT) and opens Settings › Integrations ›
/// GitHub where it is managed.
struct CloudGitHubSignInRow: View {
  let syncService: SyncService
  let status: ProviderLoginsPhoneStatus?
  @ObservedObject private var github = GitHubAccountConnection.shared

  private var ghCli: Bool {
    status?.gitHub?.ghCli ?? (status?.provider("copilot")?.gitHubLogin == true)
  }

  private var pat: Bool {
    status?.gitHub?.pat ?? false
  }

  private var summary: (ready: Bool, tone: ADEKitTone, detail: String) {
    var extras: [String] = []
    if ghCli { extras.append("GitHub CLI") }
    if pat { extras.append("token") }
    let extrasText = extras.joined(separator: " and ")

    switch github.state {
    case .connected(let login):
      let via = extrasText.isEmpty ? "@\(login)" : "@\(login) and \(extrasText)"
      return (true, .ok, "Connected (\(via)). Manage in Settings › Integrations › GitHub.")
    case .needsReauth:
      if !extrasText.isEmpty {
        return (true, .warn, "GitHub App needs reconnect; using shared \(extrasText). Manage in Settings › Integrations › GitHub.")
      }
      return (false, .warn, "Your GitHub connection ended. Reconnect in Settings › Integrations › GitHub.")
    default:
      if !extrasText.isEmpty {
        return (true, .ok, "Using shared \(extrasText) from your account. Manage in Settings › Integrations › GitHub.")
      }
      if github.state == .unknown {
        return (false, .neutral, "Checking GitHub…")
      }
      if case .unavailable = github.state {
        return (false, .neutral, "Couldn't check GitHub right now. Open Settings › Integrations › GitHub.")
      }
      if status == nil {
        return (false, .neutral, "GitHub App not connected. Connect in Settings › Integrations › GitHub.")
      }
      return (false, .warn, "Not connected. Connect in Settings › Integrations › GitHub.")
    }
  }

  var isReady: Bool { summary.ready }

  var body: some View {
    NavigationLink {
      SettingsIntegrationsPage(syncService: syncService, initialAnchor: "github")
    } label: {
      HStack(spacing: 12) {
        ADEBrandTile(brand: .github, size: 28)
        VStack(alignment: .leading, spacing: 2) {
          Text("GitHub")
            .font(.system(size: 14.5, weight: .medium))
            .foregroundStyle(ADEColor.textPrimary)
          Text(summary.detail)
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 6)
        ADEKitDot(tone: summary.tone)
        Image(systemName: "chevron.right")
          .font(.system(size: 11.5, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 10)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .task { await github.refreshStatus() }
    .accessibilityElement(children: .combine)
  }
}

/// The dashboard's "Sign-ins on ADE Cloud" (`CloudSignIns.tsx`): GitHub plus
/// one row per provider ADE Cloud signs in with, in plain words, the rest as
/// one line of names, and the one switch for AI providers.
struct CloudSignInsCard: View {
  @ObservedObject var store: CloudPaneStore
  @ObservedObject private var github = GitHubAccountConnection.shared

  private var githubReady: Bool {
    if github.state.isConnected { return true }
    let ghCli = store.signIns?.gitHub?.ghCli ?? (store.signIns?.provider("copilot")?.gitHubLogin == true)
    let pat = store.signIns?.gitHub?.pat ?? false
    return ghCli || pat
  }

  var body: some View {
    let tiles = store.signIns.map(providerCloudTiles) ?? []
    let ready = tiles.filter { $0.state == .signedIn }
    let rest = tiles.filter { $0.state != .signedIn }
    let readyCount = ready.count + (githubReady ? 1 : 0)
    ADEKitCard(title: "Sign-ins on \(Brand.cloudName)", symbol: "key", count: readyCount == 0 ? nil : "\(readyCount)", flush: true) {
      VStack(alignment: .leading, spacing: 0) {
        CloudGitHubSignInRow(syncService: store.syncService, status: store.signIns)
        if let status = store.signIns {
          ADESettingsHairline()
          if !status.cloud.enabled {
            note("Your AI provider sign-ins aren't shared with \(Brand.cloudName). Each cloud computer asks you to sign in on it.")
          } else {
            note(ready.isEmpty
              ? "No AI provider sign-in reaches \(Brand.cloudName) yet. Sign in to a provider on any of your computers and it reaches your cloud computers."
              : "Your cloud computers sign in with these accounts. A sign-in on any of your computers reaches them in about a minute.")
            ForEach(ready) { tile in
              ADESettingsHairline()
              HStack(spacing: 12) {
                ADEBrandTile(brand: .provider(tile.provider), size: 28)
                VStack(alignment: .leading, spacing: 2) {
                  Text(tile.label)
                    .font(.system(size: 14.5, weight: .medium))
                    .foregroundStyle(ADEColor.textPrimary)
                  Text([tile.account, tile.source].compactMap { $0 }.joined(separator: ". "))
                    .font(.system(size: 12.5))
                    .foregroundStyle(ADEColor.textSecondary)
                    .lineLimit(2)
                }
                Spacer(minLength: 6)
                ADEKitDot(tone: .ok)
              }
              .padding(.horizontal, ADEKit.inset)
              .padding(.vertical, 10)
              .accessibilityElement(children: .combine)
            }
            if !rest.isEmpty {
              ADESettingsHairline()
              VStack(alignment: .leading, spacing: 4) {
                ADEEyebrow("Not signed in")
                Text(rest.map(\.label).joined(separator: ", "))
                  .font(.system(size: 12.5))
                  .foregroundStyle(ADEColor.textSecondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
              .padding(.horizontal, ADEKit.inset)
              .padding(.vertical, 10)
            }
          }
          ADESettingsHairline()
          ADESettingsRow(
            title: "Share my sign-ins with \(Brand.cloudName)",
            hint: status.cloud.enabled
              ? "AI provider sign-ins from your computers. GitHub is managed in Integrations."
              : "Off: sign in to AI providers on each cloud computer. GitHub is in Integrations."
          ) {
            Toggle("", isOn: Binding(
              get: { status.cloud.enabled },
              set: { next in Task { await store.setSignInsShared(next) } }
            ))
            .labelsHidden()
            .tint(ADEColor.accent)
            .disabled(store.signInsSaving || !store.syncService.canInvokeRemoteAction("providerLogins.setCloudAll"))
          }
        } else if store.signInsUnreadable {
          ADESettingsHairline()
          note("\(Brand.name) couldn't read your AI provider sign-ins. Pull to read them again.")
        } else if !store.syncService.supportsRemoteAction("providerLogins.status") {
          ADESettingsHairline()
          note("Update \(Brand.name) on \(store.syncService.machineDisplayName) to see AI provider sign-ins here.")
        } else {
          ADESettingsHairline()
          note("Reading your sign-ins…")
        }
      }
    }
    .id("cloud-sign-ins")
  }

  private func note(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 13))
      .foregroundStyle(ADEColor.textSecondary)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 10)
  }
}
