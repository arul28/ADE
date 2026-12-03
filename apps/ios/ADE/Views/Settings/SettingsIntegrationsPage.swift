import AuthenticationServices
import OSLog
import SwiftUI

private let settingsIntegrationsLog = Logger(subsystem: "com.ade.ios", category: "SettingsIntegrations")

/// Settings › Integrations: account-wide connected apps (Composio — works even
/// with no computer awake) plus what the connected machine is connected to:
/// GitHub, Linear, Jira, and Webhooks.
struct SettingsIntegrationsPage: View {
  let syncService: SyncService
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var accountGitHub = GitHubAccountConnection.shared
  @StateObject private var composioStore: ComposioAppsStore

  init(syncService: SyncService, composioStore: ComposioAppsStore? = nil) {
    self.syncService = syncService
    _composioStore = StateObject(wrappedValue: composioStore ?? ComposioAppsStore())
  }

  @State private var github: IntegrationSummary = .checking
  @State private var githubRepo: String?
  @State private var jira: IntegrationSummary = .checking
  /// Linear's own status lives on `SyncService` (the Work pane reads it too),
  /// so a connect or disconnect on the pushed screen shows here on return.
  @State private var linearChecked = false
  @State private var appSearchQuery = ""

  private var connected: Bool { syncService.connectionState == .connected }
  private var machine: String { syncService.machineDisplayName }
  private var hasProject: Bool { syncService.activeProjectId != nil }

  var body: some View {
    ADESettingsPage(route: .integrations) {
      composioAppsSection
      if !connected {
        ADESettingsNotice(message: SettingsPageCopy.connectMachine)
      } else {
        if !hasProject {
          // Said once here; the three project cards below then show only a
          // quiet status row, not the same warning three times.
          ADESettingsNotice(message: "GitHub, Linear and Jira follow the open project. Open a project to see them.", tone: .neutral)
        }
        githubSection
        linearSection
        jiraSection
        webhooksSection
      }
    }
    // One read per card, side by side: a slow GitHub check never holds up Jira.
    .task { await composioStore.load(sync: false) }
    .task(id: connected) { if connected { await loadGitHub() } }
    .task { await accountGitHub.refreshStatus() }
    .task(id: connected) { if connected { await loadLinear() } }
    .task(id: connected) { if connected { await loadJira() } }
  }

  // MARK: - Connected apps (account-wide, works with no computer awake)

  private var filteredComposioApps: [ComposioCuratedAppEntry] {
    let needle = appSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let base = composioStore.allDisplayApps
    guard !needle.isEmpty else { return base }
    return base.filter {
      $0.name.lowercased().contains(needle)
        || $0.description.lowercased().contains(needle)
        || $0.slug.lowercased().contains(needle)
    }
  }

  private var composioAppsSection: some View {
    let activeCount = composioStore.connections.filter { $0.status == "active" }.count
    return SettingsIntegrationCard(
      name: "Connect apps",
      tagline: "Sign in once and use your apps across \(Brand.name) chats, bots, and devices.",
      status: activeCount > 0
        ? IntegrationSummary(label: "\(activeCount) connected", tone: .ok)
        : (composioStore.loading ? .checking : IntegrationSummary(label: "Ready to connect", tone: .neutral))
    ) {
      ADESettingsIconTile(symbol: "app.connected.to.app.below.fill", tint: .blue, size: 42)
    } rows: {
      if let error = composioStore.errorMessage {
        ADESettingsRow(title: "Couldn't load apps", hint: error, symbol: "exclamationmark.triangle", tint: .amber) {
          Button("Retry") {
            Task { await composioStore.load(sync: true) }
          }
          .buttonStyle(ADEKitButtonStyle(prominent: false))
        }
      }
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .foregroundStyle(ADEColor.textMuted)
        TextField("Search apps…", text: $appSearchQuery)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled(true)
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 10)

      ForEach(filteredComposioApps) { app in
        let count = composioStore.activeCount(for: app.slug)
        ADESettingsLink(
          title: app.name,
          hint: app.description,
          symbol: app.symbol,
          value: count > 1 ? "\(count) accounts" : (count == 1 ? "Connected" : nil),
          tint: count > 0 ? .green : .slate
        ) {
          SettingsComposioAppDetailPage(app: app, store: composioStore)
        }
      }
    }
  }

  // MARK: - GitHub

  private var githubSection: some View {
    SettingsIntegrationCard(
      name: "GitHub",
      tagline: "Open, review and merge pull requests, follow checks, and work on issues.",
      status: projectStatus(github, readBy: "github.getStatus")
    ) {
      ADEBrandTile(brand: .github, size: 42)
    } rows: {
      updateNotice(readBy: "github.getStatus")
      if hasProject, let githubRepo {
        ADESettingsValueRow(title: "Repository", value: githubRepo, mono: true)
      }
      if hasProject, github == .notConnected {
        switch accountGitHub.state {
        case .notConnected, .needsReauth:
          // The account's GitHub sign-in serves every computer that has none.
          ADESettingsRow(title: "Connect GitHub", hint: "Connect it to your \(Brand.name) account. Every device and computer can use it.", symbol: "link", tint: .slate) {
            Button(accountGitHub.connecting ? "Connecting…" : "Connect") {
              Task { await accountGitHub.connect() }
            }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .disabled(accountGitHub.connecting)
          }
        default:
          ADESettingsRow("Connect on your computer", hint: "Settings › Integrations › GitHub")
        }
      }
    }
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
    } catch {
      settingsIntegrationsLog.warning("GitHub status read failed: \(error.localizedDescription, privacy: .public)")
      github = .couldNotCheck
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

struct ComposioCuratedAppEntry: Identifiable, Equatable {
  let slug: String
  let name: String
  let description: String
  let symbol: String
  var id: String { slug }

  static let popular: [ComposioCuratedAppEntry] = [
    .init(slug: "gmail", name: "Gmail", description: "Read, search, draft, and send emails.", symbol: "envelope.fill"),
    .init(slug: "googlecalendar", name: "Google Calendar", description: "Check your schedule and create events.", symbol: "calendar"),
    .init(slug: "googledrive", name: "Google Drive", description: "Search, read, and organize files.", symbol: "externaldrive.fill"),
    .init(slug: "outlook", name: "Outlook", description: "Read, search, and send Microsoft mail.", symbol: "envelope.badge.fill"),
    .init(slug: "microsoft_teams", name: "Microsoft Teams", description: "Read channels, reply, and schedule meetings.", symbol: "person.3.fill"),
    .init(slug: "slack", name: "Slack", description: "Read channels, search threads, and post messages.", symbol: "bubble.left.and.bubble.right.fill"),
    .init(slug: "discord", name: "Discord", description: "Read servers, channels, and send messages.", symbol: "message.fill"),
    .init(slug: "zoom", name: "Zoom", description: "Schedule meetings and view recordings.", symbol: "video.fill"),
    .init(slug: "instagram", name: "Instagram", description: "Publish posts and read insights.", symbol: "camera.fill"),
    .init(slug: "linkedin", name: "LinkedIn", description: "Publish posts and manage your presence.", symbol: "briefcase.fill"),
    .init(slug: "youtube", name: "YouTube", description: "Browse channels and manage videos.", symbol: "play.rectangle.fill"),
    .init(slug: "asana", name: "Asana", description: "Track projects, tasks, and updates.", symbol: "checklist"),
    .init(slug: "figma", name: "Figma", description: "Inspect files, comments, and components.", symbol: "paintbrush.fill"),
    .init(slug: "hubspot", name: "HubSpot", description: "Manage contacts, deals, and tickets.", symbol: "person.crop.circle.badge.checkmark"),
    .init(slug: "salesforce", name: "Salesforce", description: "Query leads, accounts, and opportunities.", symbol: "chart.bar.fill"),
    .init(slug: "quickbooks", name: "QuickBooks", description: "Inspect invoices and bookkeeping.", symbol: "dollarsign.circle.fill"),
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

struct ComposioConnectionItem: Codable, Identifiable, Equatable {
  let id: String
  let toolkitSlug: String
  var label: String
  let accountHint: String?
  let status: String
  var whereScope: ComposioWhereScopeDTO?
  var permissions: ComposioTierPolicyDTO
  var allowedActions: [String]

  enum CodingKeys: String, CodingKey {
    case id, toolkitSlug, label, accountHint, status, permissions, allowedActions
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

  var allDisplayApps: [ComposioCuratedAppEntry] {
    var seen = Set<String>()
    var list: [ComposioCuratedAppEntry] = []
    for app in ComposioCuratedAppEntry.popular {
      if seen.insert(app.slug).inserted { list.append(app) }
    }
    for conn in connections where seen.insert(conn.toolkitSlug).inserted {
      let displayName = catalogItems.first { $0.slug == conn.toolkitSlug }?.name
        ?? conn.toolkitSlug.replacingOccurrences(of: "_", with: " ").capitalized
      list.append(ComposioCuratedAppEntry(
        slug: conn.toolkitSlug,
        name: displayName,
        description: "Connected to your \(Brand.name) account.",
        symbol: "app.connected.to.app.below.fill"
      ))
    }
    for item in catalogItems where seen.insert(item.slug).inserted {
      list.append(item)
    }
    return list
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
    loading = true
    errorMessage = nil
    defer { loading = false }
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
            description: $0.description ?? "Connect \($0.name).",
            symbol: "app.connected.to.app.below.fill"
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
    guard let (_, status) = await send("PATCH", path: encodedConnectionPath(connectionId), body: body) else { return }
    if (200..<300).contains(status) {
      await load(sync: false)
    } else {
      errorMessage = "Couldn't save connection settings."
    }
  }

  func disconnect(connectionId: String) async {
    guard let (_, status) = await send("DELETE", path: encodedConnectionPath(connectionId)) else { return }
    if (200..<300).contains(status) {
      connections.removeAll { $0.id == connectionId }
    } else {
      errorMessage = "Couldn't disconnect account."
    }
  }

  private func send(_ method: String, path: String, body: [String: Any]? = nil) async -> (Data, Int)? {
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

private struct SettingsComposioAppDetailPage: View {
  let app: ComposioCuratedAppEntry
  @ObservedObject var store: ComposioAppsStore
  @State private var newLabel = ""

  private var accounts: [ComposioConnectionItem] { store.accounts(for: app.slug) }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        if let error = store.errorMessage {
          ADESettingsNotice(message: error)
        }

        VStack(alignment: .leading, spacing: 10) {
          Text(app.name)
            .font(.system(size: 20, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text(app.description)
            .font(.system(size: 14))
            .foregroundStyle(ADEColor.textMuted)
          HStack(spacing: 10) {
            TextField("Optional label (e.g. Work)", text: $newLabel)
              .textFieldStyle(.roundedBorder)
            Button(store.connecting ? "Connecting…" : (accounts.isEmpty ? "Connect" : "Add account")) {
              let label = newLabel
              newLabel = ""
              Task { await store.connect(app: app, label: label) }
            }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .disabled(store.connecting || !store.configured)
          }
        }
        .padding(ADEKit.inset)
        .adeKitCard(padding: nil)

        ForEach(accounts) { account in
          SettingsComposioAccountCard(app: app, account: account, store: store)
        }

        Text("Connected through Composio. Disconnecting removes your account here and requests token revocation from \(app.name).")
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 4)
      }
      .padding(ADEKit.inset)
    }
    .navigationTitle(app.name)
    .navigationBarTitleDisplayMode(.inline)
    .task { await store.load(sync: false) }
  }
}

private struct SettingsComposioAccountCard: View {
  let app: ComposioCuratedAppEntry
  let account: ComposioConnectionItem
  @ObservedObject var store: ComposioAppsStore
  @State private var editedLabel: String

  init(app: ComposioCuratedAppEntry, account: ComposioConnectionItem, store: ComposioAppsStore) {
    self.app = app
    self.account = account
    self.store = store
    _editedLabel = State(initialValue: account.label.isEmpty ? (account.accountHint ?? "") : account.label)
  }

  private var whereSummary: String {
    guard let scope = account.whereScope else { return "Everywhere" }
    if scope.mode == "everywhere" { return "Everywhere" }
    if scope.mode == "only" {
      if scope.machines == ["__ade_cloud__"] { return "Only \(Brand.cloudName)" }
      return scope.machines.isEmpty ? "No machines" : "Only \(scope.machines.count) machine(s)"
    }
    return scope.machines.isEmpty ? "Everywhere" : "Everywhere except \(scope.machines.count)"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        TextField(app.name, text: $editedLabel)
          .font(.system(size: 15, weight: .semibold))
          .textFieldStyle(.roundedBorder)
          .onSubmit { saveLabel() }
        if editedLabel.trimmingCharacters(in: .whitespacesAndNewlines) != account.label {
          Button("Save") { saveLabel() }
            .font(.system(size: 13, weight: .semibold))
        }
        Button("Disconnect", role: .destructive) {
          Task { await store.disconnect(connectionId: account.id) }
        }
        .font(.system(size: 13, weight: .medium))
      }

      HStack {
        Text(account.status == "active" ? "Connected" : "Waiting for sign-in…")
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
        Spacer()
        ADEMenu {
          Button("Everywhere") {
            Task {
              await store.updateConnection(
                connectionId: account.id,
                whereScope: ComposioWhereScopeDTO(mode: "everywhere", machines: [])
              )
            }
          }
          Button("Only \(Brand.cloudName)") {
            Task {
              await store.updateConnection(
                connectionId: account.id,
                whereScope: ComposioWhereScopeDTO(mode: "only", machines: ["__ade_cloud__"])
              )
            }
          }
        } label: {
          Label(whereSummary, systemImage: "desktopcomputer")
            .font(.system(size: 12, weight: .medium))
        }
      }

      tierRow(title: "Read", options: [("auto", "Auto"), ("off", "Off")], value: account.permissions.read) { next in
        var updated = account.permissions
        updated.read = next
        Task { await store.updateConnection(connectionId: account.id, permissions: updated) }
      }
      tierRow(title: "Write & send", options: [("ask", "Ask first"), ("auto", "Auto"), ("off", "Off")], value: account.permissions.write) { next in
        var updated = account.permissions
        updated.write = next
        Task { await store.updateConnection(connectionId: account.id, permissions: updated) }
      }
      tierRow(title: "Delete", options: [("ask", "Ask first"), ("auto", "Auto"), ("off", "Off")], value: account.permissions.delete) { next in
        var updated = account.permissions
        updated.delete = next
        Task { await store.updateConnection(connectionId: account.id, permissions: updated) }
      }

      if !account.allowedActions.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Text("Always allowed actions")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(ADEColor.textMuted)
          ForEach(account.allowedActions, id: \.self) { slug in
            HStack {
              Text(slug.replacingOccurrences(of: "_", with: " ").capitalized)
                .font(.system(size: 13))
                .foregroundStyle(ADEColor.textPrimary)
              Spacer()
              Button("Remove", role: .destructive) {
                let next = account.allowedActions.filter { $0 != slug }
                Task { await store.updateConnection(connectionId: account.id, allowedActions: next) }
              }
              .font(.system(size: 12))
            }
          }
        }
      }
    }
    .padding(ADEKit.inset)
    .adeKitCard(padding: nil)
  }

  private func saveLabel() {
    let trimmed = editedLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed != account.label else { return }
    Task { await store.updateConnection(connectionId: account.id, label: trimmed) }
  }

  private func tierRow(
    title: String,
    options: [(String, String)],
    value: String,
    onChange: @escaping (String) -> Void
  ) -> some View {
    HStack {
      Text(title)
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(ADEColor.textPrimary)
      Spacer()
      Picker(title, selection: Binding(get: { value }, set: { onChange($0) })) {
        ForEach(options, id: \.0) { option in
          Text(option.1).tag(option.0)
        }
      }
      .pickerStyle(.segmented)
      .frame(maxWidth: 210)
    }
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
