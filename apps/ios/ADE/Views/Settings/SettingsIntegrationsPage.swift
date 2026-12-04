import AuthenticationServices
import OSLog
import SwiftUI

private let settingsIntegrationsLog = Logger(subsystem: "com.ade.ios", category: "SettingsIntegrations")

/// Settings › Integrations: account-wide connected apps (Composio — works even
/// with no computer awake) plus what the connected machine is connected to:
/// GitHub, Linear, Jira, and Webhooks.
struct SettingsIntegrationsPage: View {
  let syncService: SyncService
  @Environment(\.openURL) private var openURL
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var accountGitHub = GitHubAccountConnection.shared
  @ObservedObject private var accountProjects = AccountProjectStore.shared
  @StateObject private var composioStore: ComposioAppsStore
  @State private var localRequestedAnchor: String?

  init(syncService: SyncService, composioStore: ComposioAppsStore? = nil, initialAnchor: String? = nil) {
    self.syncService = syncService
    _composioStore = StateObject(wrappedValue: composioStore ?? ComposioAppsStore())
    _localRequestedAnchor = State(initialValue: initialAnchor)
  }

  @State private var github: IntegrationSummary = .checking
  @State private var githubRepo: String?
  @State private var githubAccountCredentials: SettingsGitHubAccountCredentials?
  @State private var githubAuthSource: String?
  @State private var githubSharingBusy = false
  @State private var githubSharingError: String?
  @State private var repoDiagnostics: GitHubDirectRepositoriesDiagnosis?
  @State private var repoDiagnosticsError: GitHubDirectError?
  @State private var repoDiagnosticsLoading = false
  @State private var repoDiagnosticsRequestSeq = 0
  @State private var jira: IntegrationSummary = .checking
  /// Linear's own status lives on `SyncService` (the Work pane reads it too),
  /// so a connect or disconnect on the pushed screen shows here on return.
  @State private var linearChecked = false
  @State private var appSearchQuery = ""
  @State private var appFilter: ConnectAppsFilter = .popular

  private var connected: Bool { syncService.connectionState == .connected }
  private var machine: String { syncService.machineDisplayName }
  private var hasProject: Bool { syncService.activeProjectId != nil }

  private var availableAnchors: Set<String> {
    connected ? ["github", "linear", "jira"] : ["github"]
  }

  private var activeScrollAnchor: String? {
    if let requested = syncService.settingsRequestedAnchor, availableAnchors.contains(requested) {
      return requested
    }
    if let local = localRequestedAnchor, availableAnchors.contains(local) {
      return local
    }
    return nil
  }

  var body: some View {
    ADESettingsPage(
      route: .integrations,
      scrollToId: activeScrollAnchor,
      onScrolled: {
        if let requested = syncService.settingsRequestedAnchor, availableAnchors.contains(requested) {
          syncService.settingsRequestedAnchor = nil
        }
        if let local = localRequestedAnchor, availableAnchors.contains(local) {
          localRequestedAnchor = nil
        }
      }
    ) {
      composioAppsSection
      githubSection.id("github")
      if !connected {
        ADESettingsNotice(message: SettingsPageCopy.connectMachine)
      } else {
        if !hasProject {
          // Said once here; the project cards below then show only a
          // quiet status row, not the same warning three times.
          ADESettingsNotice(message: "Linear and Jira follow the open project. Open a project to see them.", tone: .neutral)
        }
        linearSection.id("linear")
        jiraSection.id("jira")
        webhooksSection
      }
    }
    // One read per card, side by side: a slow GitHub check never holds up Jira.
    .task { await composioStore.load(sync: false) }
    .task(id: connected) { if connected { await loadGitHub() } }
    .task { await accountGitHub.refreshStatus() }
    .task(id: repoDiagnosticsTaskKey) { await loadRepoDiagnostics(force: false) }
    .task(id: connected) { if connected { await loadLinear() } }
    .task(id: connected) { if connected { await loadJira() } }
  }

  // MARK: - Connected apps (account-wide, works with no computer awake)

  private var searchNeedle: String {
    appSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  /// What an empty list says, for a search, the connected apps or a category.
  private var emptyAppsMessage: String {
    if !searchNeedle.isEmpty { return "No apps match." }
    if appFilter == .connected { return "No apps connected yet." }
    return "No apps in this category."
  }

  private var shownApps: [ComposioCuratedAppEntry] {
    let needle = searchNeedle
    if !needle.isEmpty {
      // The live catalogue holds about a thousand apps: a search shows the best few.
      return Array(composioStore.allDisplayApps.lazy.filter {
        $0.name.lowercased().contains(needle) || $0.description.lowercased().contains(needle) || $0.slug.contains(needle)
      }.prefix(40))
    }
    switch appFilter {
    case .popular: return ComposioCuratedAppEntry.curated.filter { $0.popular }
    case .all: return ComposioCuratedAppEntry.curated
    case .connected: return composioStore.connectedApps
    case .category(let category): return ComposioCuratedAppEntry.curated.filter { $0.category == category }
    }
  }

  private var composioAppsSection: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        Text("Connect apps")
          .font(.system(size: 20, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 8)
        connectedAppsButton
      }
      appSearchField
      if searchNeedle.isEmpty {
        ConnectAppsFilterBar(filter: $appFilter)
      }
      if let error = composioStore.errorMessage {
        ADESettingsNotice(message: error, actionTitle: "Retry", action: {
          Task { await composioStore.load(sync: true) }
        })
      }
      if shownApps.isEmpty {
        Text(emptyAppsMessage)
          .font(.system(size: 14))
          .foregroundStyle(ADEColor.textMuted)
          .frame(maxWidth: .infinity, minHeight: 72)
      } else {
        ADESettingsRows {
          ForEach(shownApps) { app in
            ConnectAppRow(app: app, connectedCount: composioStore.activeCount(for: app.slug)) {
              SettingsComposioAppDetailPage(app: app, store: composioStore)
            }
          }
        }
      }
    }
  }

  /// The connected apps' own icons, overlapping, and how many there are.
  @ViewBuilder
  private var connectedAppsButton: some View {
    let apps = composioStore.connectedApps
    if apps.isEmpty {
      if composioStore.loading { ProgressView().controlSize(.small) }
    } else {
      Button {
        appSearchQuery = ""
        appFilter = appFilter == .connected ? .popular : .connected
      } label: {
        HStack(spacing: 8) {
          ADEBrandTileStack(brands: apps.prefix(4).map(\.brand), size: 24, ring: ADEColor.pageBackground)
          Text("\(apps.count) connected")
            .font(.system(size: 14))
            .foregroundStyle(ADEColor.textSecondary)
          ADESettingsChevron()
        }
        .fixedSize()
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(appFilter == .connected ? [.isSelected] : [])
    }
  }

  private var appSearchField: some View {
    HStack(spacing: 9) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 15))
        .foregroundStyle(ADEColor.textMuted)
      TextField("Search apps", text: $appSearchQuery)
        .font(.system(size: 16))
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled(true)
        .submitLabel(.search)
      if !appSearchQuery.isEmpty {
        Button { appSearchQuery = "" } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(ADEColor.textMuted)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear search")
        .padding(.trailing, -14)
      }
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 44)
    .background(ADEKit.track, in: Capsule(style: .continuous))
  }

  // MARK: - GitHub

  private var githubCardStatus: IntegrationSummary? {
    if connected && hasProject, let summary = projectStatus(github, readBy: "github.getStatus") {
      return summary
    }
    switch accountGitHub.state {
    case .connected(let login):
      return IntegrationSummary(label: "Connected as @\(login)", tone: .ok)
    case .needsReauth:
      return IntegrationSummary(label: "Reconnect needed", tone: .warn)
    case .notConnected:
      return IntegrationSummary(label: "GitHub App not connected", tone: .neutral)
    case .unavailable:
      return IntegrationSummary(label: "Couldn't check GitHub", tone: .neutral)
    case .unknown:
      return .checking
    default:
      return connected ? projectStatus(github, readBy: "github.getStatus") : nil
    }
  }

  private var githubSection: some View {
    SettingsIntegrationCard(
      name: "GitHub",
      tagline: "Open, review and merge pull requests, follow checks, and work on issues.",
      status: githubCardStatus
    ) {
      ADEBrandTile(brand: .github, size: 42)
    } rows: {
      if connected { updateNotice(readBy: "github.getStatus") }
      if connected, hasProject, let githubRepo {
        ADESettingsValueRow(title: "Repository", value: githubRepo, mono: true)
      }
      switch accountGitHub.state {
      case .connected(let login):
        ADESettingsRow(
          "\(Brand.name) for GitHub",
          hint: "Connected as @\(login) on your \(Brand.name) account. \(Brand.cloudName) computers use it automatically.",
          symbol: "checkmark.circle",
          tint: .green
        )
      case .notConnected, .needsReauth:
        // The account's GitHub sign-in serves every cloud computer and phone directly.
        ADESettingsRow(
          title: accountGitHub.state == .notConnected ? "Connect GitHub" : "Reconnect GitHub",
          hint: "Connect it to your \(Brand.name) account. \(Brand.cloudName) computers and this phone use it automatically.",
          symbol: "link",
          tint: .slate
        ) {
          Button(accountGitHub.connecting ? "Connecting…" : (accountGitHub.state == .notConnected ? "Connect" : "Reconnect")) {
            Task {
              await accountGitHub.connect()
              if connected { await loadGitHub() }
              await loadRepoDiagnostics(force: true)
            }
          }
          .buttonStyle(ADEKitButtonStyle(prominent: true))
          .disabled(accountGitHub.connecting)
        }
      default:
        if connected, hasProject, github == .notConnected {
          ADESettingsRow("Connect on your computer", hint: "Settings › Integrations › GitHub")
        }
      }
      githubSharingRows
      githubRepoDiagnosticsRows
    }
  }

  private var githubDiagnosticRepos: [GitHubDirectRepoRef] {
    var seen: Set<String> = []
    var out: [GitHubDirectRepoRef] = []
    func push(owner: String, name: String) {
      let cleanOwner = owner.trimmingCharacters(in: .whitespacesAndNewlines)
      let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !cleanOwner.isEmpty, !cleanName.isEmpty,
            let ref = GitHubDirectRepoRef(owner: cleanOwner, name: cleanName) else { return }
      if seen.insert(ref.key).inserted { out.append(ref) }
    }
    if let githubRepo {
      let parts = githubRepo.split(separator: "/", maxSplits: 1)
      if parts.count == 2 { push(owner: String(parts[0]), name: String(parts[1])) }
    }
    let rest = accountProjects.liveProjects
      .filter { $0.host.lowercased() == "github.com" }
      .sorted { "\($0.owner)/\($0.name)".localizedCaseInsensitiveCompare("\($1.owner)/\($1.name)") == .orderedAscending }
    for project in rest {
      push(owner: project.owner, name: project.name)
    }
    return out
  }

  private var isAccountGitHubConnected: Bool {
    if case .connected = accountGitHub.state { return true }
    return false
  }

  private var repoDiagnosticsTaskKey: String {
    guard isAccountGitHubConnected else { return "off" }
    return githubDiagnosticRepos.map(\.key).joined(separator: ",")
  }

  @ViewBuilder
  private var githubSharingRows: some View {
    if connected, let creds = githubAccountCredentials, creds.isCloudComputer != true {
      let canToggle = syncService.supportsRemoteAction("github.setAccountCredentialOnComputer")
      if creds.ghFromAccount == true || (creds.ghOffHere == true && creds.ghAvailableInAccount == true) {
        let isOff = creds.ghFromAccount != true && creds.ghOffHere == true
        let supportsField = creds.ghOffHere != nil && canToggle
        ADESettingsRow(
          title: "Account GitHub CLI on \(machine)",
          hint: isOff
            ? "\(Brand.name) doesn't use your account's GitHub CLI sign-in on \(machine)."
            : (supportsField
              ? "Shared with \(machine) through your \(Brand.name) account."
              : "Shared with \(machine) through your \(Brand.name) account. Update \(Brand.name) there to change this."),
          symbol: "terminal",
          tint: isOff ? .slate : .green
        ) {
          if supportsField {
            Button(isOff ? "Use here" : "Turn off") {
              Task { await toggleAccountGitHubCredential(kind: "gh", enabled: isOff) }
            }
            .buttonStyle(ADEKitButtonStyle(prominent: isOff))
            .disabled(githubSharingBusy)
          }
        }
      }
      if creds.patFromAccount == true || (creds.patOffHere == true && creds.patAvailableInAccount == true) {
        let isOff = creds.patFromAccount != true && creds.patOffHere == true
        let supportsField = creds.patOffHere != nil && canToggle
        ADESettingsRow(
          title: "Account token on \(machine)",
          hint: isOff
            ? "\(Brand.name) doesn't use your account's token on \(machine)."
            : (supportsField
              ? "Shared with \(machine) through your \(Brand.name) account."
              : "Shared with \(machine) through your \(Brand.name) account. Update \(Brand.name) there to change this."),
          symbol: "key",
          tint: isOff ? .slate : .green
        ) {
          if supportsField {
            Button(isOff ? "Use here" : "Turn off") {
              Task { await toggleAccountGitHubCredential(kind: "pat", enabled: isOff) }
            }
            .buttonStyle(ADEKitButtonStyle(prominent: isOff))
            .disabled(githubSharingBusy)
          }
        }
      }
      if let githubSharingError {
        ADESettingsNotice(message: githubSharingError)
          .padding(.horizontal, ADEKit.inset)
          .padding(.bottom, 8)
      }
    }
  }

  @ViewBuilder
  private var githubRepoDiagnosticsRows: some View {
    if isAccountGitHubConnected {
      if let error = repoDiagnosticsError {
        let detail: String = {
          if error.kind == .rateLimited {
            if let retryAt = error.retryAt {
              return "GitHub's rate limit paused the check. Try again after \(retryAt.formatted(date: .omitted, time: .shortened))."
            }
            return "GitHub's rate limit paused the check. Try again in a few minutes."
          }
          if error.kind == .signInExpired {
            return "Your GitHub App connection ended. Reconnect GitHub above, then try again."
          }
          return "GitHub didn't answer right now. Try again in a moment."
        }()
        ADESettingsRow(
          title: "Couldn't check repository permissions",
          hint: detail,
          symbol: "exclamationmark.triangle",
          tint: .amber
        ) {
          Button(repoDiagnosticsLoading ? "Checking…" : "Retry") {
            Task { await loadRepoDiagnostics(force: true) }
          }
          .buttonStyle(ADEKitButtonStyle(prominent: false))
          .disabled(repoDiagnosticsLoading)
        }
      } else if let diagnosis = repoDiagnostics, !diagnosis.issues.isEmpty || diagnosis.incomplete {
        ADESettingsRow(
          title: "Repository permissions",
          hint: diagnosis.issues.count == 1
            ? "1 \(Brand.name) repository needs a GitHub permission change."
            : diagnosis.issues.count > 1
              ? "\(diagnosis.issues.count) \(Brand.name) repositories need a GitHub permission change."
              : "Some repositories couldn't be verified because GitHub returned more items than one check reads.",
          symbol: "exclamationmark.shield",
          tint: .amber
        ) {
          Button(repoDiagnosticsLoading ? "Checking…" : "Check again") {
            Task { await loadRepoDiagnostics(force: true) }
          }
          .buttonStyle(ADEKitButtonStyle(prominent: false))
          .disabled(repoDiagnosticsLoading)
        }
        ForEach(diagnosis.issues) { issue in
          ADESettingsRow(
            title: issue.fullName,
            hint: repoIssueHint(issue),
            symbol: "exclamationmark.shield",
            tint: .amber
          ) {
            if let url = URL(string: issue.fixUrl) {
              Button(repoIssueActionLabel(issue.cause)) {
                openURL(url)
              }
              .buttonStyle(ADEKitButtonStyle(prominent: false))
            }
          }
        }
        if diagnosis.incomplete {
          ADESettingsRow(
            title: "Some repositories couldn't be checked",
            hint: "GitHub returned more installations or selected repositories than one check reads.",
            symbol: "info.circle",
            tint: .slate
          ) {
            if let url = URL(string: githubInstallationsSettingsURLString) {
              Button("GitHub") { openURL(url) }
                .buttonStyle(ADEKitButtonStyle(prominent: false))
            }
          }
        }
      }
    }
  }

  private func repoIssueActionLabel(_ cause: GitHubAppRepoPermissionCause) -> String {
    switch cause {
    case .appNotInstalled: return "Install"
    case .repoNotSelected: return "Select"
    case .installationSuspended: return "Review"
    case .orgApprovalPending: return "Approve"
    case .missingPermissions: return "Update"
    }
  }

  private func repoIssueHint(_ issue: GitHubAppRepoPermissionIssue) -> String {
    let base: String
    switch issue.cause {
    case .appNotInstalled:
      base = "The \(Brand.name) GitHub App isn't installed on \(issue.owner)."
    case .repoNotSelected:
      base = "Not in the repositories selected for \(Brand.name) for GitHub on \(issue.owner)."
    case .installationSuspended:
      base = "The \(Brand.name) GitHub App installation on \(issue.owner) is suspended."
    case .orgApprovalPending:
      let names = formatRepoPermissionNames(issue.missingPermissions)
      base = "An org admin on \(issue.owner) hasn't approved the App's permissions (\(names))."
    case .missingPermissions:
      let names = formatRepoPermissionNames(issue.missingPermissions)
      base = "Read-only on \(issue.owner) — missing write access (\(names))."
    }
    if connected, let source = githubAuthSource {
      if source == "gh" || source == "account_gh" {
        return "\(base) Your GitHub CLI sign-in may still cover this repository."
      }
      if source == "pat" || source == "environment" {
        return "\(base) Your personal access token may still cover this repository."
      }
    }
    return base
  }

  private func formatRepoPermissionNames(_ missing: [String]) -> String {
    let labels: [String: String] = [
      "contents": "Contents",
      "pull_requests": "Pull requests",
      "issues": "Issues",
      "metadata": "Metadata",
    ]
    let filtered = missing.filter { $0 != "metadata" }.map { labels[$0] ?? $0 }
    let list = filtered.isEmpty ? missing.map { labels[$0] ?? $0 } : filtered
    if list.isEmpty { return "write permissions" }
    if list.count == 1 { return list[0] }
    if list.count == 2 { return "\(list[0]) and \(list[1])" }
    return list.dropLast().joined(separator: ", ") + ", and " + list.last!
  }

  // MARK: - Linear

  private var linearStatus: LinearConnectionStatus? { syncService.linearConnectionStatus }

  private var linear: IntegrationSummary {
    guard linearChecked else { return .checking }
    guard let status = linearStatus, status.connected else { return .notConnected }
    let workspace = [status.organizationName, status.organizationUrlKey]
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .first { !$0.isEmpty }
    return IntegrationSummary(label: workspace.map { "Connected to \($0)" } ?? "Connected", tone: .ok)
  }

  /// The phone can sign in to Linear (OAuth or an API key) or sign it out.
  private var canManageLinear: Bool {
    syncService.supportsRemoteAction("cto.startLinearMobileOAuth")
      || syncService.supportsViewerRemoteAction("cto.setLinearToken")
      || (linearStatus?.connected == true && syncService.supportsViewerRemoteAction("cto.clearLinearToken"))
  }

  private var linearSection: some View {
    SettingsIntegrationCard(
      name: "Linear",
      tagline: "Start lanes from Linear issues, link them to PRs, and let your team assign work to \(Brand.name).",
      status: projectStatus(linear, readBy: "cto.getLinearConnectionStatus")
    ) {
      ADEBrandTile(brand: .linear, size: 42)
    } rows: {
      updateNotice(readBy: "cto.getLinearConnectionStatus")
      if hasProject, linearChecked {
        if canManageLinear {
          ADESettingsLink(
            title: linearStatus?.connected == true ? "Manage Linear" : "Connect Linear",
            symbol: "link",
            tint: .violet
          ) {
            SettingsLinearConnectionPage(syncService: syncService)
          }
        } else if linearStatus?.connected != true {
          ADESettingsRow("Connect on your computer", hint: "Settings › Integrations › Linear")
        }
      }
    }
  }

  // MARK: - Jira

  private var jiraSection: some View {
    SettingsIntegrationCard(
      name: "Jira",
      tagline: "Bring a Jira Cloud site's issues into \(Brand.name) and tie them to this project.",
      status: projectStatus(jira, readBy: "jira.getConnectionStatus")
    ) {
      ADEBrandTile(brand: .jira, size: 42)
    } rows: {
      updateNotice(readBy: "jira.getConnectionStatus")
      if hasProject, jira == .notConnected {
        ADESettingsRow("Connect on your computer", hint: "Settings › Integrations › Jira")
      }
    }
  }

  // MARK: - Webhooks

  private var webhooksSection: some View {
    SettingsIntegrationCard(
      name: "Webhooks",
      tagline: "Requests that reach your automations.",
      status: nil
    ) {
      ADESettingsIconTile(symbol: "point.3.connected.trianglepath.dotted", tint: .pink, size: 42)
    } rows: {
      ADESettingsLink(title: "Manage webhooks", symbol: "slider.horizontal.3", tint: .pink) {
        SettingsWebhooksPage(syncService: syncService)
      }
    }
  }

  // MARK: - Status

  /// A card whose status the machine reads in the open project: nil while
  /// the machine is too old to say (the card shows `updateNotice` instead),
  /// "No project open" when there is none (the page says why once, above).
  private func projectStatus(_ summary: IntegrationSummary, readBy action: String) -> IntegrationSummary? {
    guard syncService.supportsRemoteAction(action) else { return nil }
    return hasProject ? summary : IntegrationSummary(label: "No project open", tone: .neutral)
  }

  /// "Update ADE" on a card whose status the machine is too old to read.
  @ViewBuilder
  private func updateNotice(readBy action: String) -> some View {
    if !syncService.supportsRemoteAction(action) {
      ADESettingsNotice(message: SettingsPageCopy.updateADE(on: machine))
        .padding(ADEKit.inset)
    }
  }

  // MARK: - Loading

  private func loadGitHub() async {
    guard hasProject, syncService.supportsRemoteAction("github.getStatus") else { return }
    do {
      let status = try await syncService.fetchGitHubSettingsStatus()
      github = IntegrationSummary(github: status)
      githubRepo = status.repo.map { "\($0.owner)/\($0.name)" }
      githubAccountCredentials = status.accountCredentials
      githubAuthSource = status.writeAuthSource ?? status.authSource
    } catch {
      settingsIntegrationsLog.warning("GitHub status read failed: \(error.localizedDescription, privacy: .public)")
      github = .couldNotCheck
    }
  }

  private func toggleAccountGitHubCredential(kind: String, enabled: Bool) async {
    githubSharingBusy = true
    githubSharingError = nil
    defer { githubSharingBusy = false }
    do {
      let status = try await syncService.setGitHubAccountCredentialOnComputer(kind: kind, enabled: enabled)
      github = IntegrationSummary(github: status)
      githubRepo = status.repo.map { "\($0.owner)/\($0.name)" }
      githubAccountCredentials = status.accountCredentials
      githubAuthSource = status.writeAuthSource ?? status.authSource
    } catch {
      settingsIntegrationsLog.warning("GitHub sharing toggle failed: \(error.localizedDescription, privacy: .public)")
      githubSharingError = "Couldn't update that on \(machine). Update \(Brand.name) there or try again."
    }
  }

  private func loadRepoDiagnostics(force: Bool) async {
    repoDiagnosticsRequestSeq &+= 1
    let seq = repoDiagnosticsRequestSeq
    guard isAccountGitHubConnected else {
      repoDiagnosticsLoading = false
      repoDiagnostics = nil
      repoDiagnosticsError = nil
      return
    }
    let repos = githubDiagnosticRepos
    guard !repos.isEmpty else {
      #if DEBUG
      if GitHubDirectClient.shared.repoDiagnosticsPreview != nil {
        repoDiagnosticsLoading = true
        let result = await GitHubDirectClient.shared.diagnoseRepositories([], force: force)
        guard repoDiagnosticsRequestSeq == seq else { return }
        repoDiagnosticsLoading = false
        switch result {
        case .success(let diagnosis):
          repoDiagnostics = diagnosis
          repoDiagnosticsError = nil
        case .failure(let error):
          repoDiagnostics = nil
          repoDiagnosticsError = error
        }
        return
      }
      #endif
      repoDiagnosticsLoading = false
      repoDiagnostics = nil
      repoDiagnosticsError = nil
      return
    }
    repoDiagnosticsLoading = true
    let result = await GitHubDirectClient.shared.diagnoseRepositories(repos, force: force)
    guard repoDiagnosticsRequestSeq == seq else { return }
    repoDiagnosticsLoading = false
    switch result {
    case .success(let diagnosis):
      repoDiagnostics = diagnosis
      repoDiagnosticsError = nil
    case .failure(let error):
      repoDiagnostics = nil
      repoDiagnosticsError = error
    }
  }

  private func loadLinear() async {
    guard hasProject, syncService.supportsRemoteAction("cto.getLinearConnectionStatus") else { return }
    await syncService.refreshLinearConnection()
    linearChecked = true
  }

  private func loadJira() async {
    guard hasProject, syncService.supportsRemoteAction("jira.getConnectionStatus") else { return }
    do {
      jira = IntegrationSummary(jira: try await syncService.fetchJiraSettingsStatus())
    } catch {
      settingsIntegrationsLog.warning("Jira status read failed: \(error.localizedDescription, privacy: .public)")
      jira = .couldNotCheck
    }
  }
}

/// What the Connect apps list shows.
private enum ConnectAppsFilter: Hashable {
  case popular, all, connected
  case category(ComposioAppCategory)

  /// `connected` has its own button, beside the title.
  static let tabs: [ConnectAppsFilter] = [.popular, .all] + ComposioAppCategory.allCases.map { .category($0) }

  var label: String {
    switch self {
    case .popular: return "Popular"
    case .all: return "All"
    case .connected: return "Connected"
    case .category(let category): return category.label
    }
  }
}

/// The categories as one row of pills that scrolls to the screen's edges.
private struct ConnectAppsFilterBar: View {
  @Binding var filter: ConnectAppsFilter

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(ConnectAppsFilter.tabs, id: \.self) { tab in
          let selected = filter == tab
          Button { filter = tab } label: {
            Text(tab.label)
              .font(.system(size: 14, weight: selected ? .semibold : .regular))
              .foregroundStyle(selected ? ADEColor.pageBackground : ADEColor.textPrimary)
              .padding(.horizontal, 14)
              .frame(minHeight: 34)
              .background(selected ? ADEColor.textPrimary : ADEKit.track, in: Capsule(style: .continuous))
              .frame(minHeight: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(selected ? [.isSelected] : [])
        }
      }
    }
    .scrollClipDisabled()
    .padding(.vertical, -5)
  }
}

/// One app: its icon, what agents do with it, and whether it is connected.
private struct ConnectAppRow<Destination: View>: View {
  let app: ComposioCuratedAppEntry
  let connectedCount: Int
  @ViewBuilder var destination: () -> Destination

  var body: some View {
    ADESettingsPageLink(title: app.name, destination: destination) { _, _ in
      HStack(spacing: 13) {
        ADEBrandTile(brand: app.brand, size: 40)
        VStack(alignment: .leading, spacing: 2) {
          Text(app.name)
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(ADEColor.textPrimary)
          Text(app.description)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
            .multilineTextAlignment(.leading)
            .lineLimit(2)
        }
        .layoutPriority(1)
        Spacer(minLength: 8)
        if connectedCount > 0 {
          HStack(spacing: 5) {
            Image(systemName: "checkmark")
              .font(.system(size: 12, weight: .bold))
              .foregroundStyle(ADEColor.success)
            Text(connectedCount > 1 ? "\(connectedCount) accounts" : "Connected")
              .font(.system(size: 13))
              .foregroundStyle(ADEColor.textSecondary)
          }
          .fixedSize()
          .layoutPriority(2)
        } else {
          ADESettingsChevron()
        }
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 11)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

/// One integration as one card (desktop `IntegrationsHome` rows): its logo
/// tile, name, status and what it is for, then the card's own rows.
struct SettingsIntegrationCard<Mark: View, Rows: View>: View {
  let name: String
  let tagline: String
  let status: IntegrationSummary?
  @ViewBuilder var mark: () -> Mark
  @ViewBuilder var rows: () -> Rows

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 14) {
        mark()
        VStack(alignment: .leading, spacing: 4) {
          Text(name)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
          if let status {
            ADESettingsStatus(text: status.label, tone: status.tone, checking: status == .checking, truncates: true)
          }
          Text(tagline)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 0)
      }
      .padding(ADEKit.inset)
      .accessibilityElement(children: .combine)
      Group(subviews: rows()) { subviews in
        ForEach(subviews) { subview in
          ADESettingsHairline()
          subview
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .adeKitCard(padding: nil)
  }
}

/// One integration's status line, in the desktop's words.
struct IntegrationSummary: Equatable {
  var label: String
  var tone: ADEKitTone

  static let checking = IntegrationSummary(label: "Checking…", tone: .neutral)
  static let notConnected = IntegrationSummary(label: "Not connected", tone: .neutral)
  static let needsAttention = IntegrationSummary(label: "Needs attention", tone: .warn)
  static let couldNotCheck = IntegrationSummary(label: "Couldn't check", tone: .neutral)

  /// "Connected as arul28", or why not.
  init(github status: SettingsGitHubStatus) {
    if status.connected == true {
      let login = status.userLogin?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      self.init(label: login.isEmpty ? "Connected" : "Connected as \(login)", tone: .ok)
    } else {
      self = status.needsAttention ? .needsAttention : .notConnected
    }
  }

  /// "Connected to acme.atlassian.net", or why not.
  init(jira status: SettingsJiraStatus) {
    if status.error != nil {
      self = .needsAttention
    } else if status.connected {
      let site = (status.siteUrl ?? "")
        .replacingOccurrences(of: "https://", with: "")
        .replacingOccurrences(of: "http://", with: "")
        .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      self.init(label: site.isEmpty ? "Connected" : "Connected to \(site)", tone: .ok)
    } else {
      self = .notConnected
    }
  }

  init(label: String, tone: ADEKitTone) {
    self.label = label
    self.tone = tone
  }
}

/// The Linear pane's connect screen, pushed from Settings with a store of its own.
private struct SettingsLinearConnectionPage: View {
  @StateObject private var store: LinearPaneStore

  init(syncService: SyncService) {
    _store = StateObject(wrappedValue: LinearPaneStore(sync: syncService))
  }

  var body: some View {
    LinearConnectionScreen(store: store)
  }
}

// MARK: - Composio account-wide apps (works with no computer awake)

enum ComposioAppCategory: String, CaseIterable {
  case communication, productivity, dev, google, microsoft, social, design, crm, finance

  var label: String {
    switch self {
    case .communication: return "Communication"
    case .productivity: return "Productivity"
    case .dev: return "Developer tools"
    case .google: return "Google"
    case .microsoft: return "Microsoft"
    case .social: return "Social"
    case .design: return "Design & files"
    case .crm: return "CRM & marketing"
    case .finance: return "Finance"
    }
  }
}

/// An app the account can connect. The curated ones match the desktop's
/// `COMPOSIO_CURATED_APPS`, and each has its icon in the asset catalog
/// (`ComposioLogo_<slug>`).
struct ComposioCuratedAppEntry: Identifiable, Equatable {
  let slug: String
  let name: String
  let description: String
  /// Nil for an app from the live catalogue.
  var category: ComposioAppCategory?
  var popular = false
  var note: String?
  var id: String { slug }

  var brand: ADEBrand { .connectedApp(slug: slug, name: name) }

  static let curated: [ComposioCuratedAppEntry] = [
    .init(slug: "gmail", name: "Gmail", description: "Read, search, draft, and send emails.", category: .google, popular: true),
    .init(slug: "googlecalendar", name: "Google Calendar", description: "Check your schedule and create events.", category: .google, popular: true),
    .init(slug: "googledrive", name: "Google Drive", description: "Search, organize, and share files.", category: .google, popular: true),
    .init(slug: "googledocs", name: "Google Docs", description: "Read, create, and edit documents.", category: .google),
    .init(slug: "googlesheets", name: "Google Sheets", description: "Read and update spreadsheets.", category: .google),
    .init(slug: "googleslides", name: "Google Slides", description: "Read and build slide decks.", category: .google),
    .init(slug: "googlemeet", name: "Google Meet", description: "Create and manage video meetings.", category: .google),
    .init(slug: "googletasks", name: "Google Tasks", description: "View and manage your task lists.", category: .google),
    .init(slug: "googlephotos", name: "Google Photos", description: "Search and manage photos and albums.", category: .google),
    .init(slug: "google_analytics", name: "Google Analytics", description: "Query traffic and conversion reports.", category: .google),
    .init(slug: "google_search_console", name: "Search Console", description: "Check search rankings and indexing.", category: .google),
    .init(slug: "google_maps", name: "Google Maps", description: "Look up places, routes, and directions.", category: .google),
    .init(slug: "notebook_lm", name: "NotebookLM", description: "Work with notebooks and sources.", category: .google),
    .init(slug: "outlook", name: "Outlook", description: "Read and send mail, check your calendar.", category: .microsoft, popular: true),
    .init(slug: "microsoft_teams", name: "Microsoft Teams", description: "Read channels, reply, and set meetings.", category: .microsoft, popular: true),
    .init(slug: "one_drive", name: "OneDrive", description: "Browse, read, and upload cloud files.", category: .microsoft),
    .init(slug: "share_point", name: "SharePoint", description: "Search team sites and documents.", category: .microsoft),
    .init(slug: "excel", name: "Microsoft Excel", description: "Read and update Excel workbooks.", category: .microsoft),
    .init(slug: "microsoft_word", name: "Microsoft Word", description: "Read and create Word documents.", category: .microsoft),
    .init(slug: "microsoft_powerpoint", name: "PowerPoint", description: "Read and edit PowerPoint decks.", category: .microsoft),
    .init(slug: "onenote", name: "OneNote", description: "Search and create notes.", category: .microsoft),
    .init(slug: "microsoft_todo", name: "Microsoft To Do", description: "Check and manage your To Do tasks.", category: .microsoft),
    .init(slug: "slack", name: "Slack", description: "Search channels and post messages.", category: .communication, popular: true),
    .init(slug: "discord", name: "Discord", description: "Read channels and send messages.", category: .communication, popular: true),
    .init(slug: "zoom", name: "Zoom", description: "Schedule meetings and find recordings.", category: .communication, popular: true),
    .init(slug: "whatsapp", name: "WhatsApp", description: "Send WhatsApp Business messages.", category: .communication, note: "Requires a WhatsApp Business account."),
    .init(slug: "fathom", name: "Fathom", description: "Pull meeting notes and transcripts.", category: .communication),
    .init(slug: "instagram", name: "Instagram", description: "Publish posts and reply to comments.", category: .social, popular: true, note: "Meta's API requires an Instagram Business or Creator account."),
    .init(slug: "linkedin", name: "LinkedIn", description: "Publish posts and manage your page.", category: .social, popular: true),
    .init(slug: "youtube", name: "YouTube", description: "Browse channels and manage videos.", category: .social, popular: true),
    .init(slug: "reddit", name: "Reddit", description: "Read threads and post replies.", category: .social),
    .init(slug: "facebook", name: "Facebook", description: "Manage pages, posts, and comments.", category: .social),
    .init(slug: "pinterest", name: "Pinterest", description: "Create and organize boards and pins.", category: .social),
    .init(slug: "twitch", name: "Twitch", description: "Manage streams, clips, and channel info.", category: .social),
    .init(slug: "eventbrite", name: "Eventbrite", description: "Manage events and attendees.", category: .social),
    .init(slug: "asana", name: "Asana", description: "Track projects and tasks.", category: .productivity, popular: true),
    .init(slug: "calendly", name: "Calendly", description: "Check availability and bookings.", category: .productivity),
    .init(slug: "basecamp", name: "Basecamp", description: "Read projects, to-dos, and messages.", category: .productivity),
    .init(slug: "wrike", name: "Wrike", description: "Manage folders, projects, and tasks.", category: .productivity),
    .init(slug: "ticktick", name: "TickTick", description: "View and create tasks and reminders.", category: .productivity),
    .init(slug: "typeform", name: "Typeform", description: "Inspect forms and read responses.", category: .productivity),
    .init(slug: "productboard", name: "Productboard", description: "Review features, notes, and roadmaps.", category: .productivity),
    .init(slug: "dub", name: "Dub", description: "Create and track short links.", category: .productivity),
    .init(slug: "figma", name: "Figma", description: "Inspect files, comments, and components.", category: .design, popular: true),
    .init(slug: "canva", name: "Canva", description: "Browse designs, folders, and export assets.", category: .design),
    .init(slug: "dropbox", name: "Dropbox", description: "Search, read, and organize files.", category: .design),
    .init(slug: "box", name: "Box", description: "Browse folders, files, and shared links.", category: .design),
    .init(slug: "zeplin", name: "Zeplin", description: "Inspect design specs and comments.", category: .design),
    .init(slug: "hubspot", name: "HubSpot", description: "Manage contacts, deals, and tickets.", category: .crm, popular: true),
    .init(slug: "salesforce", name: "Salesforce", description: "Query leads, accounts, and reports.", category: .crm),
    .init(slug: "zendesk", name: "Zendesk", description: "Search support tickets and draft replies.", category: .crm),
    .init(slug: "mailchimp", name: "Mailchimp", description: "Manage audiences and campaigns.", category: .crm),
    .init(slug: "kit", name: "Kit", description: "Manage subscribers and broadcasts.", category: .crm),
    .init(slug: "metaads", name: "Meta Ads", description: "Check ad campaigns and spend.", category: .crm),
    .init(slug: "googleads", name: "Google Ads", description: "Query ad campaigns and metrics.", category: .crm),
    .init(slug: "greenhouse", name: "Greenhouse", description: "Review candidates and hiring stages.", category: .crm),
    .init(slug: "quickbooks", name: "QuickBooks", description: "Check invoices and bookkeeping.", category: .finance),
    .init(slug: "ynab", name: "YNAB", description: "Check budgets and transactions.", category: .finance),
    .init(slug: "splitwise", name: "Splitwise", description: "View shared expenses and balances.", category: .finance),
    .init(slug: "gumroad", name: "Gumroad", description: "Check products and sales.", category: .finance),
    .init(slug: "harvest", name: "Harvest", description: "Log time and check invoices.", category: .finance),
    .init(slug: "wakatime", name: "WakaTime", description: "View coding activity and stats.", category: .finance),
    .init(slug: "pagerduty", name: "PagerDuty", description: "Check incidents and on-call schedules.", category: .dev),
    .init(slug: "bitbucket", name: "Bitbucket", description: "Browse repositories and pull requests.", category: .dev),
    .init(slug: "crowdin", name: "Crowdin", description: "Manage translation projects.", category: .dev),
  ]
}

struct ComposioTierPolicyDTO: Codable, Equatable {
  var read: String
  var write: String
  var delete: String
}

struct ComposioWhereScopeDTO: Codable, Equatable {
  var mode: String
  var machines: [String]
}

struct ComposioProjectsScopeDTO: Codable, Equatable {
  var mode: String
  var projects: [String]
  var personalChats: Bool?
}

struct ComposioConnectionItem: Codable, Identifiable, Equatable {
  let id: String
  let toolkitSlug: String
  var label: String
  let accountHint: String?
  let status: String
  var whereScope: ComposioWhereScopeDTO?
  var projects: ComposioProjectsScopeDTO?
  var permissions: ComposioTierPolicyDTO
  var allowedActions: [String]

  enum CodingKeys: String, CodingKey {
    case id, toolkitSlug, label, accountHint, status, projects, permissions, allowedActions
    case whereScope = "where"
  }
}

private struct ComposioConnectionsListResponse: Decodable {
  let configured: Bool?
  let connections: [ComposioConnectionItem]
}

private struct ComposioConnectStartResponse: Decodable {
  let redirectUrl: String
}

private struct ComposioCatalogItemDTO: Decodable {
  let slug: String
  let name: String
  let description: String?
}

private struct ComposioCatalogResponse: Decodable {
  let items: [ComposioCatalogItemDTO]
}

@MainActor
final class ComposioAppsStore: ObservableObject {
  @Published private(set) var connections: [ComposioConnectionItem] = []
  @Published private(set) var catalogItems: [ComposioCuratedAppEntry] = []
  @Published private(set) var loading = false
  @Published private(set) var connecting = false
  @Published private(set) var configured = true
  @Published private(set) var errorMessage: String?

  private var webSession: ASWebAuthenticationSession?
  private let anchor = ComposioWebAuthAnchor()
  /// How many loads run now. The spinner stops when the last one ends.
  private var loadDepth = 0

  var allDisplayApps: [ComposioCuratedAppEntry] {
    var seen = Set<String>()
    var list: [ComposioCuratedAppEntry] = []
    for app in ComposioCuratedAppEntry.curated {
      if seen.insert(app.slug).inserted { list.append(app) }
    }
    for conn in connections where seen.insert(conn.toolkitSlug).inserted {
      let displayName = catalogItems.first { $0.slug == conn.toolkitSlug }?.name
        ?? conn.toolkitSlug.replacingOccurrences(of: "_", with: " ").capitalized
      list.append(ComposioCuratedAppEntry(
        slug: conn.toolkitSlug,
        name: displayName,
        description: "Connected to your \(Brand.name) account."
      ))
    }
    for item in catalogItems where seen.insert(item.slug).inserted {
      list.append(item)
    }
    return list
  }

  /// The apps with a working account, in the list's order.
  var connectedApps: [ComposioCuratedAppEntry] {
    allDisplayApps.filter { activeCount(for: $0.slug) > 0 }
  }

  func activeCount(for slug: String) -> Int {
    connections.filter { $0.toolkitSlug == slug && ($0.status == "active" || $0.status == "initializing") }.count
  }

  func accounts(for slug: String) -> [ComposioConnectionItem] {
    connections.filter { $0.toolkitSlug == slug }
  }

  private var isFixture = false

  #if DEBUG
  static func previewFixture() -> ComposioAppsStore {
    let store = ComposioAppsStore()
    store.isFixture = true
    store.configured = true
    store.connections = [
      ComposioConnectionItem(
        id: "ca_preview_gmail_work",
        toolkitSlug: "gmail",
        label: "Work",
        accountHint: "alex@acme.dev",
        status: "active",
        whereScope: ComposioWhereScopeDTO(mode: "everywhere", machines: []),
        permissions: ComposioTierPolicyDTO(read: "auto", write: "ask", delete: "ask"),
        allowedActions: ["GMAIL_CREATE_EMAIL_DRAFT"]
      ),
      ComposioConnectionItem(
        id: "ca_preview_slack",
        toolkitSlug: "slack",
        label: "Acme HQ",
        accountHint: "acme.slack.com",
        status: "active",
        whereScope: ComposioWhereScopeDTO(mode: "only", machines: ["__ade_cloud__"]),
        permissions: ComposioTierPolicyDTO(read: "auto", write: "ask", delete: "off"),
        allowedActions: []
      ),
    ]
    return store
  }
  #endif

  func load(sync: Bool) async {
    if isFixture { return }
    loadDepth += 1
    loading = true
    errorMessage = nil
    defer {
      loadDepth = max(0, loadDepth - 1)
      loading = loadDepth > 0
    }
    guard let (data, status) = await send("GET", path: sync ? "composio/connections?sync=1" : "composio/connections") else {
      return
    }
    guard (200..<300).contains(status) else {
      settingsIntegrationsLog.error("composio list failed status=\(status)")
      errorMessage = "Couldn't load connected apps (HTTP \(status))."
      return
    }
    do {
      let decoded = try JSONDecoder().decode(ComposioConnectionsListResponse.self, from: data)
      configured = decoded.configured ?? true
      connections = decoded.connections
    } catch {
      settingsIntegrationsLog.error("composio list decode failed: \(error.localizedDescription, privacy: .public)")
      errorMessage = "Couldn't read connected apps."
    }
    if catalogItems.isEmpty, let (catData, catStatus) = await send("GET", path: "composio/catalog"), (200..<300).contains(catStatus) {
      if let decoded = try? JSONDecoder().decode(ComposioCatalogResponse.self, from: catData) {
        catalogItems = decoded.items.map {
          ComposioCuratedAppEntry(
            slug: $0.slug,
            name: $0.name,
            description: $0.description ?? "Connect \($0.name)."
          )
        }
      }
    }
  }

  func connect(app: ComposioCuratedAppEntry, label: String?) async {
    connecting = true
    errorMessage = nil
    defer { connecting = false }
    var body: [String: Any] = [
      "toolkitSlug": app.slug,
      "appName": app.name,
      "returnUrl": "ade://composio/connected",
    ]
    if let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
      body["label"] = trimmed
    }
    guard let (data, status) = await send("POST", path: "composio/connections/connect", body: body) else {
      return
    }
    guard (200..<300).contains(status),
          let decoded = try? JSONDecoder().decode(ComposioConnectStartResponse.self, from: data),
          let url = URL(string: decoded.redirectUrl) else {
      errorMessage = "Couldn't start \(app.name) sign-in."
      return
    }
    await presentWebSheet(url: url)
    await load(sync: true)
  }

  private func encodedConnectionPath(_ connectionId: String) -> String {
    let encoded = connectionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? connectionId
    return "composio/connections/\(encoded)"
  }

  func updateConnection(
    connectionId: String,
    label: String? = nil,
    whereScope: ComposioWhereScopeDTO? = nil,
    permissions: ComposioTierPolicyDTO? = nil,
    allowedActions: [String]? = nil
  ) async {
    // The row shows the new value at once; a save that fails puts the old one back.
    var previous: ComposioConnectionItem?
    if let index = connections.firstIndex(where: { $0.id == connectionId }) {
      previous = connections[index]
      if let label { connections[index].label = label }
      if let whereScope { connections[index].whereScope = whereScope }
      if let permissions { connections[index].permissions = permissions }
      if let allowedActions { connections[index].allowedActions = allowedActions }
    }
    if isFixture { return }
    var body: [String: Any] = [:]
    if let label { body["label"] = label }
    if let whereScope {
      body["where"] = ["mode": whereScope.mode, "machines": whereScope.machines]
    }
    if let permissions {
      body["permissions"] = [
        "read": permissions.read,
        "write": permissions.write,
        "delete": permissions.delete,
      ]
    }
    if let allowedActions { body["allowedActions"] = allowedActions }
    guard let (_, status) = await send("PATCH", path: encodedConnectionPath(connectionId), body: body) else {
      // The request never reached the server, so put the old values back here.
      let failure = errorMessage
      restore(previous, label: label, whereScope: whereScope, permissions: permissions, allowedActions: allowedActions)
      errorMessage = failure ?? "Couldn't save connection settings."
      return
    }
    guard (200..<300).contains(status) else {
      restore(previous, label: label, whereScope: whereScope, permissions: permissions, allowedActions: allowedActions)
      errorMessage = "Couldn't save connection settings."
      return
    }
    await load(sync: false)
  }

  /// Puts back only the fields this save touched (and only if no newer edit
  /// superseded them), so a parallel save on another field is not lost.
  private func restore(
    _ previous: ComposioConnectionItem?,
    label: String?,
    whereScope: ComposioWhereScopeDTO?,
    permissions: ComposioTierPolicyDTO?,
    allowedActions: [String]?
  ) {
    guard let previous, let index = connections.firstIndex(where: { $0.id == previous.id }) else { return }
    if let label, connections[index].label == label { connections[index].label = previous.label }
    if let whereScope, connections[index].whereScope == whereScope { connections[index].whereScope = previous.whereScope }
    if let permissions, connections[index].permissions == permissions { connections[index].permissions = previous.permissions }
    if let allowedActions, connections[index].allowedActions == allowedActions { connections[index].allowedActions = previous.allowedActions }
  }

  func disconnect(connectionId: String) async {
    guard let (_, status) = await send("DELETE", path: encodedConnectionPath(connectionId)) else { return }
    if (200..<300).contains(status) {
      connections.removeAll { $0.id == connectionId }
    } else {
      errorMessage = "Couldn't disconnect account."
    }
  }

  func send(_ method: String, path: String, body: [String: Any]? = nil) async -> (Data, Int)? {
    guard let baseURL = AccountConfig.directoryBaseURL else {
      configured = false
      return nil
    }
    let account = AccountService.shared
    guard let session = await account.pairingSession() else {
      errorMessage = "Sign in to your \(Brand.name) account to manage connected apps."
      return nil
    }
    let fullString = baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/" + path
    guard let url = URL(string: fullString) else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.timeoutInterval = 15
    request.cachePolicy = .reloadIgnoringLocalCacheData
    if let body, let encoded = try? JSONSerialization.data(withJSONObject: body) {
      request.httpBody = encoded
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    do {
      let (data, response) = try await URLSession.adeAccount.data(for: request)
      guard let http = response as? HTTPURLResponse else {
        errorMessage = "Couldn't reach the \(Brand.name) account server."
        return nil
      }
      return (data, http.statusCode)
    } catch {
      settingsIntegrationsLog.error("composio request failed path=\(path, privacy: .public): \(error.localizedDescription, privacy: .public)")
      errorMessage = "Couldn't reach the \(Brand.name) account server."
      return nil
    }
  }

  private func presentWebSheet(url: URL) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      var resumed = false
      let finish: () -> Void = {
        guard !resumed else { return }
        resumed = true
        continuation.resume()
      }
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "ade") { _, _ in
        Task { @MainActor in finish() }
      }
      session.prefersEphemeralWebBrowserSession = false
      session.presentationContextProvider = anchor
      webSession = session
      if !session.start() {
        webSession = nil
        finish()
      }
    }
  }
}

private final class ComposioWebAuthAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    MainActor.assumeIsolated { adeWebAuthPresentationAnchor() }
  }
}

/// One app: its icon and what it is for, the button that signs in, then each
/// connected account with its own rules.
private struct SettingsComposioAppDetailPage: View {
  let app: ComposioCuratedAppEntry
  @ObservedObject var store: ComposioAppsStore

  private var accounts: [ComposioConnectionItem] { store.accounts(for: app.slug) }

  var body: some View {
    ADESettingsPage(title: app.name) {
      VStack(alignment: .leading, spacing: 18) {
        HStack(spacing: 14) {
          ADEBrandTile(brand: app.brand, size: 56)
          VStack(alignment: .leading, spacing: 3) {
            Text(app.description)
              .font(.system(size: 16))
              .foregroundStyle(ADEColor.textPrimary)
            if let note = app.note {
              Text(note)
                .font(.system(size: 13))
                .foregroundStyle(ADEColor.textSecondary)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
        }
        Button(connectTitle) {
          Task { await store.connect(app: app, label: nil) }
        }
        .buttonStyle(ADEKitButtonStyle(prominent: accounts.isEmpty, wide: true))
        .disabled(store.connecting || !store.configured)
      }

      if let error = store.errorMessage {
        ADESettingsNotice(message: error)
      }

      if accounts.isEmpty {
        ADESettingsSection("What agents can do") {
          ADESettingsRows {
            ADESettingsValueRow(title: "Read", value: "Run automatically")
            ADESettingsValueRow(title: "Write & send", value: "Ask first")
            ADESettingsValueRow(title: "Delete", value: "Ask first")
          }
        }
      } else {
        ForEach(accounts) { account in
          SettingsComposioAccountCard(app: app, account: account, store: store)
        }
      }

      Text("Sign-in runs through Composio. Disconnect removes the account here and asks \(app.name) to revoke access.")
        .font(.system(size: 12.5))
        .foregroundStyle(ADEColor.textMuted)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 4)
        .padding(.top, -14)
    }
    .task { await store.load(sync: false) }
  }

  private var connectTitle: String {
    if store.connecting { return "Connecting…" }
    return accounts.isEmpty ? "Connect \(app.name)" : "Add another account"
  }
}

/// One connected account as one card: who it is, where it works, and what
/// agents may do with it.
private struct SettingsComposioAccountCard: View {
  let app: ComposioCuratedAppEntry
  let account: ComposioConnectionItem
  @ObservedObject var store: ComposioAppsStore
  @State private var renaming = false
  @State private var draftName = ""
  @State private var confirmsDisconnect = false

  private static let readOptions = [("auto", "Run automatically"), ("off", "Off")]
  private static let actionOptions = [("ask", "Ask first"), ("auto", "Run automatically"), ("off", "Off")]

  private var title: String {
    if !account.label.isEmpty { return account.label }
    return account.accountHint ?? app.name
  }

  private var status: (text: String, tone: ADEKitTone) {
    switch account.status {
    case "active": return ("Connected", .ok)
    case "initializing": return ("Waiting for sign-in…", .warn)
    case "expired": return ("Sign-in expired", .warn)
    case "revoked": return ("Disconnected", .warn)
    default: return ("Needs attention", .warn)
    }
  }

  /// The account's own address. Its status shows here when it needs a look.
  private var subtitle: String {
    if account.status == "active", let hint = account.accountHint, hint != title { return hint }
    return status.text
  }

  var body: some View {
    ADESettingsRows {
      header
      whereRow
      projectsRow
      tierRow("Read", \.read, Self.readOptions)
      tierRow("Write & send", \.write, Self.actionOptions)
      tierRow("Delete", \.delete, Self.actionOptions)
      ForEach(account.allowedActions, id: \.self) { slug in
        allowedRow(slug)
      }
      ADESettingsActionRow(title: "Disconnect account", destructive: true) { confirmsDisconnect = true }
        .confirmationDialog("Disconnect \(title)?", isPresented: $confirmsDisconnect, titleVisibility: .visible) {
          Button("Disconnect", role: .destructive) {
            Task { await store.disconnect(connectionId: account.id) }
          }
        } message: {
          Text("Agents lose access to this \(app.name) account.")
        }
    }
    .alert("Rename account", isPresented: $renaming) {
      TextField(account.accountHint ?? app.name, text: $draftName)
      Button("Cancel", role: .cancel) {}
      Button("Save") {
        let name = draftName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name != account.label else { return }
        Task { await store.updateConnection(connectionId: account.id, label: name) }
      }
    }
  }

  private var header: some View {
    HStack(spacing: 11) {
      // The dot is colour only. The status reads as the name's value instead,
      // because a Shape drops an accessibility label.
      HStack(spacing: 11) {
        Circle()
          .fill(status.tone.color)
          .frame(width: 9, height: 9)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(title)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text(subtitle)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
        }
        .lineLimit(1)
      }
      .accessibilityElement(children: .combine)
      .accessibilityValue(status.text)
      Spacer(minLength: 8)
      Button("Rename") {
        draftName = account.label
        renaming = true
      }
      .font(.system(size: 14))
      .foregroundStyle(ADEColor.textSecondary)
      .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
      .contentShape(Rectangle())
      .buttonStyle(.plain)
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 8)
  }

  private func allowedRow(_ slug: String) -> some View {
    let action = Self.actionName(slug, toolkit: account.toolkitSlug)
    return ADESettingsRow(title: action, hint: "Always allowed") {
      Button {
        let next = account.allowedActions.filter { $0 != slug }
        Task { await store.updateConnection(connectionId: account.id, allowedActions: next) }
      } label: {
        Image(systemName: "minus.circle")
          .font(.system(size: 18))
          .foregroundStyle(ADEColor.textMuted)
          .frame(width: 44, height: 44, alignment: .trailing)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.vertical, -8)
      .accessibilityLabel("Stop always allowing \(action)")
    }
  }

  private func tierRow(_ title: String, _ key: WritableKeyPath<ComposioTierPolicyDTO, String>, _ options: [(String, String)]) -> some View {
    let current = account.permissions[keyPath: key]
    return menuRow(title, value: options.first { $0.0 == current }?.1 ?? current, options: options, selected: current) { next in
      var updated = account.permissions
      updated[keyPath: key] = next
      Task { await store.updateConnection(connectionId: account.id, permissions: updated) }
    }
  }

  private func menuRow(
    _ title: String,
    value: String,
    options: [(String, String)],
    selected: String?,
    onPick: @escaping (String) -> Void
  ) -> some View {
    ADESettingsRow(title: title) {
      ADEMenu {
        Picker(title, selection: Binding(get: { selected ?? "" }, set: onPick)) {
          ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
        }
        .pickerStyle(.inline)
        .labelsHidden()
      } label: {
        ADESettingsMenuLabel(text: value)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
      }
      .padding(.vertical, -8)
      .accessibilityLabel("\(title), \(value)")
    }
  }

  // MARK: - Computers & Projects

  /// The phone sets "All computers" or the cloud. A scope that names specific
  /// computers belongs to the desktop, so the phone shows it read-only.
  @ViewBuilder
  private var whereRow: some View {
    if let choice = whereChoice {
      menuRow("Computers", value: whereSummary, options: [("everywhere", "All computers"), ("cloud", "Only \(Brand.cloudName)")], selected: choice) { next in
        save(whereScope: ComposioWhereScopeDTO(
          mode: next == "cloud" ? "only" : "everywhere",
          machines: next == "cloud" ? ["__ade_cloud__"] : []
        ))
      }
    } else {
      ADESettingsValueRow(title: "Computers", value: whereSummary, hint: "Set on your computer")
    }
  }

  private var whereChoice: String? {
    guard let scope = account.whereScope, scope.mode != "everywhere" else { return "everywhere" }
    if scope.mode == "only" { return scope.machines == ["__ade_cloud__"] ? "cloud" : nil }
    return scope.machines.isEmpty ? "everywhere" : nil
  }

  private var whereSummary: String {
    switch whereChoice {
    case "everywhere": return "All computers"
    case "cloud": return "Only \(Brand.cloudName)"
    default: break
    }
    let count = account.whereScope?.machines.count ?? 0
    if account.whereScope?.mode == "except" {
      return count == 1 ? "All but 1 computer" : "All but \(count) computers"
    }
    return count == 1 ? "Only 1 computer" : "Only \(count) computers"
  }

  @ViewBuilder
  private var projectsRow: some View {
    ADESettingsValueRow(
      title: "Projects",
      value: projectsSummary,
      hint: account.projects == nil || account.projects?.mode == "all" ? nil : "Set on your computer"
    )
  }

  private var projectsSummary: String {
    guard let scope = account.projects else { return "All projects" }
    let personal = scope.personalChats ?? (scope.mode != "only")
    let count = scope.projects.count
    let base: String
    if scope.mode == "all" {
      base = "All projects"
    } else if scope.mode == "except" {
      if count == 0 { base = "All projects" }
      else { base = count == 1 ? "All but 1 project" : "All but \(count) projects" }
    } else {
      if count == 0 {
        return personal ? "Personal chats only" : "No projects"
      }
      base = count == 1 ? "Only 1 project" : "Only \(count) projects"
    }
    if scope.mode == "only" {
      return personal ? "\(base) + personal chats" : base
    }
    return personal ? base : "\(base), no personal chats"
  }

  private func save(whereScope: ComposioWhereScopeDTO) {
    Task { await store.updateConnection(connectionId: account.id, whereScope: whereScope) }
  }

  /// "GMAIL_CREATE_EMAIL_DRAFT" as "Create email draft" (desktop `humanizeComposioToolSlug`).
  private static func actionName(_ slug: String, toolkit: String) -> String {
    let prefix = toolkit.uppercased().filter { $0.isLetter || $0.isNumber } + "_"
    let upper = slug.uppercased()
    let rest = upper.hasPrefix(prefix)
      ? String(upper.dropFirst(prefix.count))
      : upper.firstIndex(of: "_").map { String(upper[upper.index(after: $0)...]) } ?? upper
    let words = rest.replacingOccurrences(of: "_", with: " ").lowercased()
    return words.prefix(1).uppercased() + words.dropFirst()
  }
}

#if DEBUG
struct SettingsIntegrationsPreviewHost: View {
  @EnvironmentObject private var syncService: SyncService
  @StateObject private var store = ComposioAppsStore.previewFixture()

  var body: some View {
    NavigationStack {
      SettingsIntegrationsPage(syncService: syncService, composioStore: store)
    }
  }
}
#endif
