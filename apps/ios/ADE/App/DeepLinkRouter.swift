import Foundation

/// Central router for ADE URLs and deep-link requests posted from the
/// notification delegate. Existing tab/navigation views listen to
/// `.adeDeepLinkRequested` and flip their selection when fired; new
/// cross-machine shapes (lane / repo / extended pr / linear-issue) instead
/// post `.adeSendToMacRequested` so the parent view can show a "Send to your
/// Mac" confirmation card. Repo-scoped PR URLs are also accepted locally
/// because push notifications use them to disambiguate duplicate PR numbers.
///
/// Kept intentionally tiny — the heavy lifting lives in the individual tabs.
/// What one machine's saved chats say about a chat a link names
/// (`SyncService.cloudSavedChatLookup`).
struct CloudSavedChatLookup {
  let copy: CloudSavedChatRow?
  /// The server's own answer about the machine's computer: true deleted,
  /// false when it exists or no DAEX Cloud computer saved the chats, nil when
  /// no row says.
  let computerDeleted: Bool?
  /// The read itself failed (the network, the server).
  let failed: Bool
}

/// Where a chat link stands with its machine, for `ownedLinkSavedChatAnswer`.
enum OwnedLinkMachineStage {
  /// In the account list but not the machine the phone is on: before the pair.
  case notConnected
  /// Not in the account list.
  case notListed
  /// The pair failed (offline, unreachable, Not now).
  case pairFailed
}

enum OwnedLinkSavedChatAnswer: Equatable {
  /// Open the chat from its saved copy (its resting or deleted banner).
  case openCopy
  /// "The computer this ran on is no longer on your DAEX account…"
  case gone
  /// "DAEX couldn't check the computer this link is from…"
  case couldNotCheck
  /// Pair, or say today's sentence after a failed pair.
  case carryOn
}

/// The rule the desktop and the web share (`savedChatRoute.ts`,
/// `openOnMachineOrSavedCopy`) for a chat link whose machine isn't connected:
/// a computer the saved chats name deleted opens the saved copy or says it is
/// gone, and nothing pairs; a machine missing from the account list, or a
/// failed pair, opens a saved copy when there is one. `copyLaneId` is the
/// copy's lane (or the link's); a copy with no lane can't open.
func ownedLinkSavedChatAnswer(_ read: CloudSavedChatLookup, copyLaneId: String?, stage: OwnedLinkMachineStage) -> OwnedLinkSavedChatAnswer {
  let canOpen = read.copy != nil && copyLaneId != nil
  if read.computerDeleted == true { return canOpen ? .openCopy : .gone }
  if stage == .notConnected { return .carryOn }
  if canOpen { return .openCopy }
  // Never "isn't in your account" when the read failed: it may be the person's own deleted computer.
  if stage == .notListed, read.failed { return .couldNotCheck }
  return .carryOn
}

/// The account project a saved chat belongs to: its `projectKey`
/// (`github.com/owner/name`) is the project's `repoKey` (`repo:github.com/owner/name`) or one of its aliases.
func savedChatAccountProject(_ projectKey: String?, in projects: [AccountProject]) -> AccountProject? {
  guard let key = projectKey?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !key.isEmpty else { return nil }
  let repoKey = "repo:\(key)"
  return projects.first { $0.repoKey.lowercased() == repoKey || $0.aliases.contains { $0.lowercased() == repoKey } }
}

@MainActor
final class DeepLinkRouter {
  static let shared = DeepLinkRouter()

  /// Counts every link this router acted on. `handle` compares it before and
  /// after routing, so a link that reached no branch can land on the Hub with a
  /// notice instead of doing nothing.
  private var routedCount = 0

  private init() {}

  /// Every tap must land somewhere visible: an ADE link this build cannot act
  /// on opens the Hub and says so.
  private func landOnHub(_ notice: String) {
    routedCount += 1
    SyncService.shared?.landOnHub(notice: notice)
  }

  /// The Beta app registers `ade-beta` (and `daex-beta`) instead of `ade`, so
  /// an outside `ade://` link opens the normal app. `daex://`, `ade-beta://`
  /// and `daex-beta://` links route the same way as `ade://`.
  private static func withADEScheme(_ url: URL) -> URL {
    ADEDeepLinkURLParsing.withADEScheme(url)
  }

  /// Is this a link meant for ADE? Other URLs (an auth callback, a stray
  /// scheme) are not ours to complain about.
  private static func isADELink(_ url: URL) -> Bool {
    if url.scheme?.lowercased() == "ade" { return true }
    guard url.scheme?.lowercased() == "https",
          let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
    return ADEDeepLinkURLParsing.isADEWebHost(components.host)
  }

  /// Parse and dispatch an incoming URL or synthesised deep-link from a
  /// notification response. Supports the legacy `ade://session/<id>` and
  /// `ade://pr/<n>` forms plus the four new desktop-originated shapes:
  ///
  ///   * `ade://lane/<uuid>`
  ///   * `ade://file/<repo-relative-path>[?line=<n>&lane=<uuid>]`
  ///   * `ade://commit/<sha>[?lane=<uuid>]`
  ///   * `ade://artifact/<id>`
  ///   * `ade://repo/<owner>/<repo>/branch/<branch>`
  ///   * `ade://pr/<owner>/<repo>/<number>`
  ///   * `ade://linear-issue/<ADE-123>[?branch=<branch>]`
  ///
  /// Also accepts the web mirror used by CLI / agent handoff output:
  /// `https://ade-app.dev/open?type=<lane|session|file|commit|artifact|branch|pr|linear-issue>&...`.
  ///
  /// Malformed input never crashes. An ADE link that reaches no route opens the
  /// Hub with a short notice, so the tap is never a silent no-op.
  func handle(_ url: URL, attentionItemId: String? = nil) {
    // A phone below its minimum shows only the update cover; a link opens
    // nothing under it (and lands on no Hub notice it can't see).
    guard !ClientUpdateGateStore.shared.isPhoneBlocked else { return }
    let url = Self.withADEScheme(url)
    let before = routedCount
    route(url, attentionItemId: attentionItemId)
    guard routedCount == before, Self.isADELink(url) else { return }
    landOnHub("\(Brand.name) could not open that link.")
  }

  private func route(_ url: URL, attentionItemId: String?) {
    if routePairingURL(url) { return }
    if routeDeviceSignInURL(url) { return }
    if routeHttpsOpenURL(url, attentionItemId: attentionItemId) { return }
    guard url.scheme?.lowercased() == "ade" else { return }
    let host = url.host?.lowercased()
    let pathComponents = url.pathComponents
      .filter { $0 != "/" }
      .map { $0.removingPercentEncoding ?? $0 }
    switch host {
    case "session":
      guard let sessionId = pathComponents.first,
            ADEDeepLinkURLParsing.isValidOpaqueId(sessionId),
            let scope = sessionNavigationScope(from: url) else { return landOnBrokenLink() }
      routeSession(
        sessionId: sessionId,
        scope: scope,
        ownership: ownershipParse(from: url),
        accountProject: accountProjectParse(from: url),
        attentionItemId: attentionItemId
      )
    case "pr":
      // Two accepted shapes today:
      //   `ade://pr/<n>`                       (compact local link)
      //   `ade://pr/<owner>/<repo>/<number>`   (repo-scoped local link)
      // Anything else is ignored so a malformed link can't crash navigation.
      guard hasValidOptionalPrScope(url) else { return landOnBrokenLink() }
      let ownership = ownershipParse(from: url)
      if pathComponents.count >= 3 {
        let owner = pathComponents[0]
        let repo = pathComponents[1]
        guard ADEDeepLinkURLParsing.splitRepo("\(owner)/\(repo)") != nil,
              let number = Int(pathComponents[2]),
              number > 0 else { return landOnBrokenLink() }
        routePr(
          identifier: "\(number)",
          prNumber: number,
          repoOwner: owner,
          repoName: repo,
          detailTab: prDetailTab(from: url),
          accountMachineKey: accountMachineKey(from: url),
          ownership: ownership,
          accountProject: accountProjectParse(from: url),
          attentionItemId: attentionItemId,
          eventId: eventId(from: url)
        )
        return
      }
      guard let raw = pathComponents.first, !raw.isEmpty else { return landOnBrokenLink() }
      routePr(
        identifier: raw,
        detailTab: prDetailTab(from: url),
        accountMachineKey: accountMachineKey(from: url),
        ownership: ownership,
        accountProject: accountProjectParse(from: url),
        attentionItemId: attentionItemId,
        eventId: eventId(from: url)
      )
    case "lane":
      guard let laneId = pathComponents.first,
            ADEDeepLinkURLParsing.isValidUUID(laneId) else { return landOnBrokenLink() }
      routeLane(laneId: laneId, ownership: ownershipParse(from: url), accountProject: accountProjectParse(from: url), url: url)
    case "automation-run":
      // `ade://automation-run/<rule>/<run>[?session=<chat>]` — an automation's
      // "This run's history". The phone has no run list: it opens the chat the
      // run started, or offers the run to the computer.
      guard pathComponents.count == 2,
            ADEDeepLinkURLParsing.isValidOpaqueId(pathComponents[0]),
            ADEDeepLinkURLParsing.isValidOpaqueId(pathComponents[1]),
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
      else { return landOnBrokenLink() }
      routeAutomationRun(query: ADEDeepLinkURLParsing.adeQueryValues(from: components), url: url, attentionItemId: attentionItemId)
    case "file":
      let path = pathComponents.joined(separator: "/")
      guard isValidFileTarget(path: path, url: url) else { return }
      postSendToMac(url: url)
    case "commit":
      guard let sha = pathComponents.first,
            isValidCommitTarget(sha: sha, url: url) else { return }
      postSendToMac(url: url)
    case "artifact":
      guard let artifactId = pathComponents.first,
            ADEDeepLinkURLParsing.isValidOpaqueId(artifactId) else { return }
      postSendToMac(url: url)
    case "repo":
      // `ade://repo/<owner>/<repo>/branch/<branch>` — also cross-machine.
      // We validate the shape so a stray `ade://repo/foo` doesn't trigger
      // an empty send-to-mac sheet.
      guard pathComponents.count >= 4,
            pathComponents[2].lowercased() == "branch",
            ADEDeepLinkURLParsing.splitRepo("\(pathComponents[0])/\(pathComponents[1])") != nil,
            ADEDeepLinkURLParsing.isValidBranch(pathComponents.dropFirst(3).joined(separator: "/"))
      else { return }
      postSendToMac(url: url)
    case "linear-issue":
      // `ade://linear-issue/<ADE-123>[?branch=<branch>]` — Linear "Open in
      // coding tool" hand-off. When a project is open on the phone the global
      // Linear pane resolves the issue itself (it searches Linear by
      // identifier); otherwise we bounce the link to the paired Mac. We validate
      // the identifier shape so a stray `ade://linear-issue/` doesn't fire.
      guard let identifier = pathComponents.first,
            ADEDeepLinkURLParsing.isValidLinearIdentifier(identifier),
            isValidLinearIssueBranch(url: url)
      else { return }
      routeLinearIssue(identifier: identifier, url: url)
    case "github":
      // `ade://github/connected?signIn=…&status=…` ends the account's GitHub
      // sign-in when the web session did not catch it (the browser opened the
      // link instead); `ade://github/installed` comes back from the App's
      // install page. Both only re-read state; neither carries a credential.
      routedCount += 1
      switch pathComponents.first?.lowercased() {
      case "connected":
        let callback = GitHubConnectCallback(url: url)
        Task { await GitHubAccountConnection.shared.handleConnectedLink(signInId: callback?.signInId, status: callback?.status) }
      case "installed":
        Task { await GitHubAccountConnection.shared.handleInstalledLink() }
      default:
        break
      }
    case "bot":
      // `daex://bot/<id>`: a scout's push, or a link to one. Opens its chat
      // on the Scouts tab (the Hub's Scouts list with no project open); an
      // unknown or deleted id opens the list, with no error.
      routedCount += 1
      let botId = pathComponents.first
      let target: BotsStore.OpenTarget = SyncService.shared?.activeProjectId != nil ? .projectTab : .hub
      BotsStore.shared.requestOpen(botId: botId, target: target)
    case "settings":
      // `ade://settings/<entryId>`: opens the matching Settings page in this
      // app and scrolls directly to the named card when one exists (e.g.
      // `integrations.github` → Integrations › GitHub, `integrations.ade-cloud-sign-ins`
      // → DAEX Cloud › Sign-ins on DAEX Cloud).
      routedCount += 1
      let entryId = pathComponents.first?.lowercased() ?? ""
      let target = Self.settingsTarget(for: entryId)
      if let route = target.route {
        SyncService.shared?.presentSettings(route, anchor: target.anchor)
      } else {
        SyncService.shared?.settingsPresented = true
      }
    case "workspace", "linear-oauth":
      // `ade://workspace` is the widgets' "just open ADE" link, and the Linear
      // OAuth callback is captured by its own web session. Opening the app is
      // the whole job; neither is a failed link.
      routedCount += 1
    case "activity":
      // `ade://activity[?state=<group>]` — the lock-screen widget's fallback
      // when nothing in particular is asking for you. Bare, it opens the drawer
      // rather than picking a row on the user's behalf, which is the honest
      // answer to "show me everything".
      //
      // With `state`, it opens pre-filtered to that band. That is what makes
      // the glyph strip on the widget and the island real navigation: tapping
      // the amber "4" should land on those four, not at the top of an
      // unfiltered list the reader then has to search. An unrecognised value
      // is ignored rather than rejected — a newer widget must never fail to
      // open the drawer at all.
      let requestedState = URLComponents(url: url, resolvingAgainstBaseURL: false)?
        .queryItems?
        .first { $0.name == "state" }?
        .value
        .flatMap { value in
          // A Live Activity or widget from an older build links to one of the
          // six old groups; land it on the column that group now files under.
          ActivityBoardColumn(wireValue: value)
            ?? ActivityStateGroup(wireValue: value).map { group in
              switch group {
              case .needsYou, .failed: return .needsYou
              case .planning, .working: return .working
              case .idle, .done: return .done
              }
            }
        }
      routedCount += 1
      SyncService.shared?.attentionDrawer.stateFilter = requestedState
      SyncService.shared?.attentionDrawerPresented = true
      NotificationCenter.default.post(
        name: .adeDeepLinkRequested,
        object: nil,
        userInfo: ["kind": "activity", "identifier": requestedState?.wireValue ?? ""]
      )
    default:
      return
    }
  }

  /// Maps a desktop settings manifest entry id (`ade://settings/<id>`) to its
  /// iOS Settings route and optional scroll target card id.
  static func settingsTarget(for entryId: String) -> (route: SettingsRoute?, anchor: String?) {
    switch entryId {
    case "integrations.github", "integrations.github-reminders", "integrations.github-issues-top-bar":
      return (.integrations, "github")
    case "integrations.linear", "integrations.linear-top-bar":
      return (.integrations, "linear")
    case "integrations.jira", "integrations.jira-projects", "integrations.jira-top-bar":
      return (.integrations, "jira")
    case "integrations.ade-cloud-sign-ins":
      return (.adeCloud, "cloud-sign-ins")
    case "integrations.ade-cloud", "integrations.ade-cloud-spending", "integrations.ade-cloud-agent-limits":
      return (.adeCloud, nil)
    case _ where entryId.hasPrefix("ade-cloud."):
      return (.adeCloud, nil)
    case _ where entryId.hasPrefix("integrations.") || entryId.hasPrefix("mcp."):
      return (.integrations, nil)
    case "agents.budget":
      return (.agents, nil)
    case _ where entryId.hasPrefix("agents.provider") || entryId == "agents.providers":
      return (.providers, nil)
    case _ where entryId.hasPrefix("account."):
      return (.account, nil)
    case _ where entryId.hasPrefix("machines."):
      return (.machines, nil)
    case _ where entryId.hasPrefix("sharing."):
      return (.sharing, nil)
    case _ where entryId.hasPrefix("archive.") || entryId == "storage.recentlydeleted":
      return (.deletedArchived, nil)
    case _ where entryId.hasPrefix("stats."):
      return (.usage, nil)
    case _ where entryId.hasPrefix("notifications.") || entryId.hasPrefix("activity."):
      return (.notifications, nil)
    case _ where entryId.hasPrefix("lanes-git."):
      return (.lanes, nil)
    case _ where entryId.hasPrefix("chat."):
      return (.chat, nil)
    case _ where entryId.hasPrefix("appearance."):
      return (.appearance, nil)
    case _ where entryId.hasPrefix("advanced."):
      return (.advanced, nil)
    case _ where entryId.hasPrefix("general.") || entryId.hasPrefix("overview."):
      return (.general, nil)
    default:
      return (nil, nil)
    }
  }

  /// Routes a scanned/opened pairing URL — `https://ade-app.dev/pair#<payload>`
  /// — into the pairing flow. The payload rides the fragment; we hand the whole
  /// URL to `SyncService` for the settings screen to parse and present
  /// (reconnect for a known machine, PIN for a new one). `ade://pair#…` is
  /// claimed too, so no other handler acts on it, but `PairingQrPayload`
  /// accepts only the https form: any app can open a custom-scheme link, and a
  /// known machine's routes must not be re-pointed by one.
  private func routePairingURL(_ url: URL) -> Bool {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
    let scheme = components.scheme?.lowercased()
    let isHttpsPair = scheme == "https"
      && ADEDeepLinkURLParsing.isADEWebHost(components.host)
      && (components.path == "/pair" || components.path.hasSuffix("/pair"))
    let isCustomPair = scheme == "ade" && url.host?.lowercased() == "pair"
    guard isHttpsPair || isCustomPair else { return false }
    // A pairing URL with no fragment carries no payload — swallow it so it
    // doesn't fall through to other handlers, but there's nothing to present.
    guard components.fragment?.isEmpty == false else { return true }
    routedCount += 1
    ProductAnalytics.shared.captureFeature(
      .deepLink,
      outcome: .opened,
      source: .pairingLink
    )
    SyncService.shared?.requestedPairingQrNavigation = PairingQrNavigationRequest(raw: url.absoluteString)
    NotificationCenter.default.post(
      name: .adeDeepLinkRequested,
      object: nil,
      userInfo: ["kind": "pairing", "identifier": url.absoluteString]
    )
    return true
  }

  /// The sign-in link of another computer (`https://ade-app.dev/device?user_code=…`,
  /// the QR code that `ade connect` shows). The presentation layer asks before
  /// anything is approved.
  private func routeDeviceSignInURL(_ url: URL) -> Bool {
    guard DeviceSignInRequest(url: url) != nil else { return false }
    routedCount += 1
    NotificationCenter.default.post(
      name: .adeDeviceSignInRequested,
      object: nil,
      userInfo: ["url": url.absoluteString]
    )
    return true
  }

  private func routeHttpsOpenURL(
    _ url: URL,
    attentionItemId: String? = nil
  ) -> Bool {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
          components.scheme?.lowercased() == "https",
          ADEDeepLinkURLParsing.isADEWebHost(components.host),
          components.path == "/open" else {
      return false
    }

    let query = ADEDeepLinkURLParsing.adeQueryValues(from: components)
    switch query["type"]?.lowercased() {
    case "lane":
      guard let laneId = query["id"], ADEDeepLinkURLParsing.isValidUUID(laneId) else {
        landOnBrokenLink()
        return true
      }
      routeLane(
        laneId: laneId,
        ownership: ADEDeepLinkURLParsing.ownership(from: query),
        accountProject: ADEDeepLinkURLParsing.accountProjectId(from: query),
        url: url
      )
    case "session":
      guard let sessionId = query["id"],
            ADEDeepLinkURLParsing.isValidOpaqueId(sessionId),
            let scope = sessionNavigationScope(from: query) else {
        landOnBrokenLink()
        return true
      }
      routeSession(
        sessionId: sessionId,
        scope: scope,
        ownership: ADEDeepLinkURLParsing.ownership(from: query),
        accountProject: ADEDeepLinkURLParsing.accountProjectId(from: query),
        attentionItemId: attentionItemId
      )
    case "automation-run":
      guard ADEDeepLinkURLParsing.isValidOpaqueId(query["rule"]),
            ADEDeepLinkURLParsing.isValidOpaqueId(query["id"]) else {
        landOnBrokenLink()
        return true
      }
      routeAutomationRun(query: query, url: url, attentionItemId: attentionItemId)
    case "file":
      guard isValidFileTarget(path: query["path"] ?? "", query: query) else { return true }
      postSendToMac(url: url)
    case "commit":
      guard isValidCommitTarget(sha: query["sha"] ?? "", query: query) else { return true }
      postSendToMac(url: url)
    case "artifact":
      guard ADEDeepLinkURLParsing.isValidOpaqueId(query["id"]) else { return true }
      postSendToMac(url: url)
    case "branch":
      guard ADEDeepLinkURLParsing.splitRepo(query["repo"]) != nil,
            ADEDeepLinkURLParsing.isValidBranch(query["branch"]),
            query["pr"] == nil || ADEDeepLinkURLParsing.positiveInteger(query["pr"]) != nil else { return true }
      postSendToMac(url: url)
    case "pr":
      guard let number = ADEDeepLinkURLParsing.positiveInteger(query["number"]) else {
        landOnBrokenLink()
        return true
      }
      let accountMachineKey = accountMachineKey(from: url)
      let eventId = eventId(from: url)
      let detailTab = prDetailTab(from: query["tab"])
      let ownership = ADEDeepLinkURLParsing.ownership(from: query)
      let accountProject = ADEDeepLinkURLParsing.accountProjectId(from: query)
      if query["repo"]?.isEmpty ?? true {
        routePr(
          identifier: "\(number)",
          prNumber: number,
          detailTab: detailTab,
          accountMachineKey: accountMachineKey,
          ownership: ownership,
          accountProject: accountProject,
          attentionItemId: attentionItemId,
          eventId: eventId
        )
        return true
      }
      guard let repo = ADEDeepLinkURLParsing.splitRepo(query["repo"]) else {
        landOnBrokenLink()
        return true
      }
      routePr(
        identifier: "\(number)",
        prNumber: number,
        repoOwner: repo.owner,
        repoName: repo.repo,
        detailTab: detailTab,
        accountMachineKey: accountMachineKey,
        ownership: ownership,
        accountProject: accountProject,
        attentionItemId: attentionItemId,
        eventId: eventId
      )
    case "linear-issue":
      guard let identifier = query["issue"],
            ADEDeepLinkURLParsing.isValidLinearIdentifier(identifier),
            ADEDeepLinkURLParsing.isValidBranch(query["branch"] ?? "main")
              || query["branch"] == nil else { return true }
      routeLinearIssue(identifier: identifier, url: url)
    default:
      break
    }
    return true
  }

  // MARK: - Owned links (machine + project)

  /// The link is an ADE link, but its shape is wrong. Desktop's wording.
  private func landOnBrokenLink() {
    landOnHub("This \(Brand.name) link is broken.")
  }

  private func accountProjectParse(from url: URL) -> ADEDeeplinkAccountProjectParse {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return .none }
    return ADEDeepLinkURLParsing.accountProjectId(from: ADEDeepLinkURLParsing.adeQueryValues(from: components))
  }

  private func ownershipParse(from url: URL) -> ADEDeeplinkOwnershipParse {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return .none }
    return ADEDeepLinkURLParsing.ownership(from: ADEDeepLinkURLParsing.adeQueryValues(from: components))
  }

  /// A lane link to an ADE Cloud lane whose computer is gone (freed, or
  /// removed by the idle cleanup) opens the lane as the account keeps it, with
  /// New computer and Delete: never "Lane shared with you", and never a
  /// computer that left the account. The kept list is read fresh first, since
  /// a lane freed a moment ago is not in the last read. Any other lane link
  /// goes on to `routeLaneOnItsMachine`.
  private func routeLane(
    laneId: String,
    ownership: ADEDeeplinkOwnershipParse,
    accountProject: ADEDeeplinkAccountProjectParse = .none,
    url: URL
  ) {
    switch (ownership, accountProject) {
    case (.malformed, _), (_, .malformed):
      return landOnBrokenLink()
    default:
      break
    }
    routedCount += 1
    ownedLinkTask?.cancel()
    ownedLinkTask = Task { @MainActor [weak self] in
      guard let self else { return }
      // A link that names its machine or project waits for sign-in, as its
      // own route would, so a kept lane opens after the person signs in.
      let waitsForSignIn = ownership.owner != nil || { if case .id = accountProject { return true } else { return false } }()
      if await self.openKeptLane(laneId, waitsForSignIn: waitsForSignIn) { return }
      // A later link took over while the kept lanes were read.
      guard !Task.isCancelled else { return }
      self.routeLaneOnItsMachine(laneId: laneId, ownership: ownership, accountProject: accountProject, url: url)
    }
  }

  /// Opens the lane's kept page when the account keeps it without a computer.
  /// False (the link goes on) when it doesn't, when the phone isn't signed in,
  /// or when the account has no ADE Cloud. A failed read keeps the last list.
  /// True also when a link that needs sign-in gave up waiting for it (the
  /// notice says so), as the owned route ends.
  private func openKeptLane(_ laneId: String, waitsForSignIn: Bool) async -> Bool {
    guard let sync = SyncService.shared else { return false }
    let account = AccountService.shared
    // The account is still starting (a cold launch from the link), or the
    // link names its machine or project and the phone is signed out: wait
    // for sign-in, as an owned link does. A link with neither goes on to its
    // "Send to your computer" card, which needs no account.
    if account.phase == .loading || (account.phase == .signedOut && waitsForSignIn) {
      if account.phase == .signedOut {
        sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.")
      }
      guard await waitUntilSignedIn(account) else {
        guard waitsForSignIn else { return false }
        if !Task.isCancelled { sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.") }
        return true
      }
    }
    guard account.phase == .signedIn else { return false }
    let store = AccountCloudStore.shared
    if store.access?.enabled == false { return false }
    await store.refreshLanesWithoutComputer(using: sync, force: true)
    guard !Task.isCancelled else { return true }
    // The account keeps the lane under its own id, never a `fleet|machine|lane` row id.
    let accountLaneId = workParseRemoteLaneId(laneId)?.laneId ?? laneId
    guard store.lanesWithoutComputer.contains(where: { $0.laneId == accountLaneId }) else { return false }
    NotificationCenter.default.post(name: .adeKeptLaneRequested, object: nil, userInfo: ["laneId": accountLaneId])
    return true
  }

  /// A lane link that names its machine and project opens that lane there.
  /// One that names neither keeps the old "Send to your computer" card.
  private func routeLaneOnItsMachine(
    laneId: String,
    ownership: ADEDeeplinkOwnershipParse,
    accountProject: ADEDeeplinkAccountProjectParse,
    url: URL
  ) {
    let openLane: @MainActor (MobileProjectSummary) -> Void = { project in
      guard let sync = SyncService.shared else { return }
      sync.closeProjectHub()
      sync.requestedLaneNavigation = LaneNavigationRequest(
        laneId: laneId,
        projectName: project.displayName
      )
    }
    switch (ownership, accountProject) {
    case (.malformed, _), (_, .malformed):
      landOnBrokenLink()
    case (.none, .none):
      postSendToMac(url: url)
    case (.owned(let owner), .none):
      routeOwned(owner, open: openLane)
    case (_, .id(let id)):
      routeAccountProject(
        id,
        owner: ownership.owner,
        machineHint: accountMachineKey(from: url),
        // A lane lives in one folder: the link's own pair opens it.
        itemCopy: ownership.owner,
        open: { _, project in openLane(project) },
        fallback: { [weak self] in
          if let owner = ownership.owner { self?.routeOwned(owner, open: openLane) } else { self?.postSendToMac(url: url) }
        }
      )
    }
  }

  private typealias SessionScope = (
    laneId: String?,
    repoOwner: String?,
    repoName: String?,
    branch: String?,
    accountMachineKey: String?,
    itemId: String?,
    eventId: String?,
    event: Int?,
    offset: Int?
  )

  private func routeSession(
    sessionId: String,
    scope: SessionScope,
    ownership: ADEDeeplinkOwnershipParse,
    accountProject: ADEDeeplinkAccountProjectParse = .none,
    attentionItemId: String?
  ) {
    let postSession: (_ machineKey: String?, _ projectName: String?) -> Void = { [weak self] machineKey, projectName in
      self?.post(
        kind: "session",
        identifier: sessionId,
        laneId: scope.laneId,
        repoOwner: scope.repoOwner,
        repoName: scope.repoName,
        branch: scope.branch,
        accountMachineKey: machineKey,
        attentionItemId: attentionItemId,
        itemId: scope.itemId,
        eventId: scope.eventId,
        event: scope.event,
        offset: scope.offset,
        projectName: projectName
      )
    }
    if case .malformed = accountProject { return landOnBrokenLink() }
    if case .id(let id) = accountProject, ownership != .malformed {
      // A session id names one chat on one machine: a link that names that
      // machine keeps the session route below, after the removed check.
      routeAccountProject(
        id,
        owner: ownership.owner,
        machineHint: scope.accountMachineKey,
        itemMachine: ownership.owner?.accountMachineKey ?? scope.accountMachineKey,
        open: { owner, project in postSession(owner.accountMachineKey, project.displayName) },
        fallback: { [weak self] in
          self?.routeSession(sessionId: sessionId, scope: scope, ownership: ownership, attentionItemId: attentionItemId)
        }
      )
      return
    }
    switch ownership {
    case .malformed:
      landOnBrokenLink()
    case .none:
      // A newer link: an earlier lane link's kept-lane read must not open after it.
      ownedLinkTask?.cancel()
      postSession(scope.accountMachineKey, nil)
    case .owned(let owner):
      // A chat another live machine already streams opens through that
      // machine's roster connection, as an Activity tap does: no focus switch.
      if let sync = SyncService.shared,
         sync.fleetChatTarget(for: WorkSessionNavigationRequest(
           sessionId: sessionId,
           accountMachineKey: owner.accountMachineKey,
           origin: .external
         )) != nil {
        ownedLinkTask?.cancel()
        postSession(owner.accountMachineKey, nil)
        return
      }
      routeOwned(owner, savedChat: (sessionId: sessionId, laneId: scope.laneId)) { project in
        postSession(owner.accountMachineKey, project.displayName)
      }
    }
  }

  private func routePr(
    identifier: String,
    prNumber: Int? = nil,
    repoOwner: String? = nil,
    repoName: String? = nil,
    detailTab: PrDetailTab?,
    accountMachineKey: String?,
    ownership: ADEDeeplinkOwnershipParse,
    accountProject: ADEDeeplinkAccountProjectParse = .none,
    attentionItemId: String?,
    eventId: String?
  ) {
    let postPr: (_ machineKey: String?, _ projectName: String?) -> Void = { [weak self] machineKey, projectName in
      self?.post(
        kind: "pr",
        identifier: identifier,
        prNumber: prNumber,
        repoOwner: repoOwner,
        repoName: repoName,
        detailTab: detailTab,
        accountMachineKey: machineKey,
        attentionItemId: attentionItemId,
        eventId: eventId,
        projectName: projectName
      )
    }
    if case .malformed = accountProject { return landOnBrokenLink() }
    if case .id(let id) = accountProject, ownership != .malformed {
      routeAccountProject(
        id,
        owner: ownership.owner,
        machineHint: accountMachineKey,
        open: { owner, project in postPr(owner.accountMachineKey, project.displayName) },
        fallback: { [weak self] in
          self?.routePr(
            identifier: identifier, prNumber: prNumber, repoOwner: repoOwner, repoName: repoName,
            detailTab: detailTab, accountMachineKey: accountMachineKey, ownership: ownership,
            attentionItemId: attentionItemId, eventId: eventId
          )
        }
      )
      return
    }
    switch ownership {
    case .malformed:
      landOnBrokenLink()
    case .none:
      postPr(accountMachineKey, nil)
    case .owned(let owner):
      routeOwned(owner) { project in
        postPr(owner.accountMachineKey, project.displayName)
      }
    }
  }

  /// The link in flight to its owner. A newer link replaces it.
  private var ownedLinkTask: Task<Void, Never>?

  /// How long an owned link waits for the owning machine's project list after
  /// the connection is up.
  private static let ownedLinkCatalogTimeout: TimeInterval = 15
  /// Once a live catalog has arrived, how long a missing project may take to
  /// show up (catalogs stream in chunks) before the link says it is gone.
  private static let ownedLinkCatalogGrace: TimeInterval = 2
  /// How long an owned link waits for the phone to reconnect to the owning
  /// machine after a project switch that the transport cut, before it tries
  /// the switch once more.
  private static let ownedLinkSwitchRetryTimeout: TimeInterval = 30
  /// How long an owned link waits for the account: a link that launches the
  /// app arrives while the session restores, and a signed-out person signs in
  /// first. Matches how long the web client keeps a link across sign-in.
  private static let ownedLinkSignInTimeout: TimeInterval = 10 * 60

  /// True once the account is signed in; false when it never will be (no
  /// account layer, the wait ran out, or a newer link replaced this one).
  private func waitUntilSignedIn(_ account: AccountService) async -> Bool {
    let deadline = Date().addingTimeInterval(Self.ownedLinkSignInTimeout)
    while !Task.isCancelled {
      switch account.phase {
      case .signedIn: return true
      case .unconfigured: return false
      case .loading, .signedOut: break
      }
      guard Date() < deadline else { return false }
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
    return false
  }

  /// Open an owned link's machine, then its project, then hand over to `open`
  /// for the item itself. Reuses the Activity path for the machine: the same
  /// connect, the same Wake & open card for a sleeping Mac. Every failure lands
  /// on the Hub with one line saying why, in desktop's words.
  /// `savedChat`: the chat a session link opens, so a machine that is gone
  /// can still open its saved copy. Lane and PR links pass none.
  private func routeOwned(
    _ ownership: ADEDeeplinkOwnership,
    savedChat: (sessionId: String, laneId: String?)? = nil,
    open: @escaping @MainActor (MobileProjectSummary) -> Void
  ) {
    routedCount += 1
    ownedLinkTask?.cancel()
    ownedLinkTask = Task { @MainActor [weak self] in
      guard let self else { return }
      await self.performOwnedRoute(ownership, savedChat: savedChat, open: open)
    }
  }

  /// A link that names an account project (spec 2.8). It follows a merge,
  /// says so for a removed project, and opens the copy that the link's pair,
  /// the link's computer or the Start-on order names. `fallback` is the
  /// route the link takes without its account id: signed out, an older
  /// server, or an id the account list does not hold while the link still
  /// carries a pair.
  private func routeAccountProject(
    _ id: String,
    owner: ADEDeeplinkOwnership?,
    machineHint: String?,
    itemMachine: String? = nil,
    itemCopy: ADEDeeplinkOwnership? = nil,
    open: @escaping @MainActor (ADEDeeplinkOwnership, MobileProjectSummary) -> Void,
    fallback: @escaping @MainActor () -> Void
  ) {
    routedCount += 1
    ownedLinkTask?.cancel()
    ownedLinkTask = Task { @MainActor [weak self] in
      guard let self, let sync = SyncService.shared else { return }
      let account = AccountService.shared
      if account.phase == .loading || account.phase == .signedOut {
        // The link names an account project: it needs the account, as an
        // owned link does.
        if account.phase == .signedOut { sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.") }
        guard await self.waitUntilSignedIn(account) else {
          if !Task.isCancelled { sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.") }
          return
        }
        guard !Task.isCancelled else { return }
      }
      let store = AccountProjectStore.shared
      guard account.phase == .signedIn, store.governsHub else { return fallback() }
      @MainActor func resolve() -> AccountProjectLinkTarget {
        resolveAccountProjectLink(
          id: id,
          owner: owner,
          machineHint: machineHint,
          state: store.listState,
          startOnOrder: { sync.startOnCandidates(for: $0) }
        )
      }
      var target = resolve()
      if target == .unknown || !store.hasList {
        // A project added since the last read: read the changes once.
        if account.machines.isEmpty { await account.loadMachines() }
        await store.refresh()
        guard !Task.isCancelled else { return }
        target = resolve()
      }
      if case .noCopy = target, account.machines.isEmpty {
        await account.loadMachines()
        guard !Task.isCancelled else { return }
        target = resolve()
      }
      // The linked item lives in one place (a chat on one computer, a lane
      // in one folder): a copy elsewhere cannot open it, so the link keeps
      // its own route.
      func holdsItem(_ machineKey: String, _ checkoutId: String) -> Bool {
        if let itemCopy { return machineKey == itemCopy.accountMachineKey && checkoutId == itemCopy.projectId }
        if let itemMachine { return machineKey == itemMachine }
        return true
      }
      if itemCopy != nil || itemMachine != nil {
        switch target {
        case .copy(let machineKey, let checkoutId) where !holdsItem(machineKey, checkoutId): return fallback()
        case .noCopy: return fallback()
        default: break
        }
      }
      switch target {
      case .removed:
        sync.landOnHub(notice: "This project was removed from \(Brand.name).")
      case .unknown:
        if owner != nil { return fallback() }
        sync.landOnHub(notice: "This project isn't in your \(Brand.name) account.")
      case .noCopy(let name):
        sync.landOnHub(notice: "No computer that is online has a copy of \(name).")
      case .copy(let machineKey, let checkoutId):
        let ownership = ADEDeeplinkOwnership(accountMachineKey: machineKey, projectId: checkoutId, accountProjectId: id)
        await self.performOwnedRoute(ownership) { project in open(ownership, project) }
      }
    }
  }

  /// Opens one folder of an account project from the Hub: connects the
  /// computer that holds it (the owned-link path, so a sleeping Mac gets the
  /// same Wake & open card), waits for its catalog, and opens the folder by
  /// that computer's registry id. A failure lands on the Hub with one line.
  func openAccountProjectCopy(accountMachineKey: String, checkoutId: String) {
    routeOwned(ADEDeeplinkOwnership(accountMachineKey: accountMachineKey, projectId: checkoutId)) { _ in
      SyncService.shared?.closeProjectHub()
    }
  }

  /// Opens a chat's saved copy, from the Hub or any tab, with its resting or
  /// deleted banner. The fleet lists the saved rows as a resting DAEX Cloud
  /// machine: once it does (at most 5 s), the chat opens there the way an
  /// outside link to another machine's chat does. Otherwise Work opens it on
  /// the chat's account project, as Activity's kept-lane open does.
  private func openSavedChatCopy(_ copy: CloudSavedChatRow, laneId: String, sync: SyncService) async {
    let request = WorkSessionNavigationRequest(
      sessionId: copy.chatId,
      laneId: workRemoteLaneId(machineKey: sync.cloudFleetKey(accountMachineKey: copy.machineKey), laneId: laneId),
      origin: .external
    )
    let listedBy = Date().addingTimeInterval(5)
    while sync.fleetChatTarget(for: request) == nil, Date() < listedBy {
      try? await Task.sleep(nanoseconds: 250_000_000)
      guard !Task.isCancelled else { return }
    }
    if sync.fleetChatTarget(for: request) != nil {
      sync.requestedWorkSessionNavigation = request
      return
    }
    if sync.activeProjectId == nil {
      // No computer's project is open, so the Hub can't hand over to Work:
      // open the chat's account project first, as its Hub card does.
      let store = AccountProjectStore.shared
      if !store.hasList { await store.refresh() }
      guard !Task.isCancelled else { return }
      guard let accountProject = savedChatAccountProject(copy.projectKey, in: store.liveProjects) else {
        sync.landOnHub(notice: "\(Brand.name) couldn't find this chat's repository in your account, so it can't show the saved chat.")
        return
      }
      sync.openAccountProjectScope(accountProject.id)
    }
    KeptCloudLane.openChat(copy, laneId: laneId, sync: sync)
  }

  private func performOwnedRoute(
    _ ownership: ADEDeeplinkOwnership,
    savedChat: (sessionId: String, laneId: String?)? = nil,
    open: @MainActor (MobileProjectSummary) -> Void
  ) async {
    guard let sync = SyncService.shared else { return }
    let account = AccountService.shared
    if account.phase != .signedIn {
      if account.phase == .signedOut {
        sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.")
      }
      guard await waitUntilSignedIn(account) else {
        if !Task.isCancelled { sync.landOnHub(notice: "Sign in to \(Brand.name) to open this link.") }
        return
      }
    }
    func machine() -> AccountMachine? {
      syncAccountMachineNavigationTarget(rawMachineKey: ownership.accountMachineKey, machines: account.machines)
    }
    var owner = machine()
    if owner == nil {
      await account.loadMachines()
      guard !Task.isCancelled else { return }
      owner = machine()
    }
    // A chat link to a machine that isn't connected reads that machine's saved
    // chats first (one read, reused after a failed pair): a deleted DAEX Cloud
    // computer's chat opens from its saved copy, and nothing pairs.
    var savedRead: CloudSavedChatLookup?
    /// True when the saved chats answered the link (opened the copy or said why not).
    func answeredFromSavedChats(_ stage: OwnedLinkMachineStage) async -> Bool {
      guard let savedChat, account.isSignedIn else { return false }
      if savedRead == nil {
        savedRead = await sync.cloudSavedChatLookup(machineKey: ownership.accountMachineKey, chatId: savedChat.sessionId)
      }
      guard !Task.isCancelled, let read = savedRead else { return true }
      let laneId = read.copy?.laneId ?? savedChat.laneId
      switch ownedLinkSavedChatAnswer(read, copyLaneId: laneId, stage: stage) {
      case .openCopy:
        guard let copy = read.copy, let laneId else { return false }
        await openSavedChatCopy(copy, laneId: laneId, sync: sync)
      case .gone:
        sync.landOnHub(notice: "The computer this ran on is no longer on your \(Brand.name) account, so it can't be opened.")
      case .couldNotCheck:
        sync.landOnHub(notice: "\(Brand.name) couldn't check the computer this link is from. Try again in a moment.")
      case .carryOn:
        return false
      }
      return true
    }
    guard let owner else {
      if await answeredFromSavedChats(.notListed) { return }
      sync.landOnHub(notice: account.isSignedIn
        ? "This link is from a computer that isn't in your \(Brand.name) account."
        : "Sign in to \(Brand.name) to open this link.")
      return
    }
    let machineName = owner.displayName
    if !sync.isAccountMachineCurrent(owner), await answeredFromSavedChats(.notConnected) { return }

    let reached = await sync.ensureAccountMachineForNavigation(ownership.accountMachineKey)
    guard !Task.isCancelled else { return }
    guard reached else {
      if await answeredFromSavedChats(.pairFailed) { return }
      let online = machine()?.online ?? owner.online
      sync.landOnHub(notice: online
        ? "\(Brand.name) could not reach \(machineName)."
        : "\(machineName) is offline. Wake it or start \(Brand.name) there, then try again.")
      return
    }

    let deadline = Date().addingTimeInterval(Self.ownedLinkCatalogTimeout)
    var catalogSeenAt: Date?
    var found: MobileProjectSummary?
    while found == nil {
      found = sync.projectForOwnedLink(projectId: ownership.projectId)
      if found != nil { break }
      let now = Date()
      if sync.hasLiveProjectCatalog {
        let seen = catalogSeenAt ?? now
        catalogSeenAt = seen
        if now.timeIntervalSince(seen) >= Self.ownedLinkCatalogGrace { break }
      }
      if now >= deadline { break }
      try? await Task.sleep(nanoseconds: 500_000_000)
      guard !Task.isCancelled else { return }
    }
    guard let project = found else {
      sync.landOnHub(notice: sync.connectionState == .connected
        ? "That project isn't in \(Brand.name) on \(machineName)."
        : "\(Brand.name) could not reach \(machineName).")
      return
    }

    let ownerKey = sync.focusedMachineKey
    let firstSelection = await sync.openProjectForHubChat(project)
    guard !Task.isCancelled else { return }
    if !sync.isActiveProject(project), sync.focusedMachineKey == ownerKey {
      // A switch that the connection cut ("The connection to the machine was
      // interrupted") leaves the phone reconnecting to the same computer by
      // itself. Wait for that reconnect and switch once more, rather than
      // land on the Hub with the computer connected. A project the person
      // opens meanwhile, also during the first switch, wins: the retry stops
      // without a notice.
      // An open that started no switch did not wait, so nothing came between.
      let selection = firstSelection ?? sync.currentProjectSelectionGeneration
      guard sync.currentProjectSelectionGeneration == selection else { return }
      let retryDeadline = Date().addingTimeInterval(Self.ownedLinkSwitchRetryTimeout)
      while sync.connectionState != .connected, sync.focusedMachineKey == ownerKey, Date() < retryDeadline {
        try? await Task.sleep(nanoseconds: 500_000_000)
        guard !Task.isCancelled, sync.currentProjectSelectionGeneration == selection else { return }
      }
      guard sync.currentProjectSelectionGeneration == selection else { return }
      if sync.connectionState == .connected, sync.focusedMachineKey == ownerKey, !sync.isActiveProject(project) {
        let retrySelection = await sync.openProjectForHubChat(project)
        guard !Task.isCancelled else { return }
        // A project picked during the retry wins too.
        if let retrySelection, sync.currentProjectSelectionGeneration != retrySelection { return }
      }
    }
    guard sync.isActiveProject(project) else {
      sync.landOnHub(notice: "\(Brand.name) could not open \(project.displayName) on \(machineName).")
      return
    }
    open(project)
  }

  /// Synthesise a deep link from a notification payload's `sessionId` /
  /// `prNumber` keys. Used when the user taps the notification body or a
  /// default action we do not special-case into a remote command.
  func handleNotificationUserInfo(_ userInfo: [AnyHashable: Any]) {
    guard !ClientUpdateGateStore.shared.isPhoneBlocked else { return }
    let before = routedCount
    routeNotificationUserInfo(userInfo)
    guard routedCount == before else { return }
    landOnHub("\(Brand.name) could not find what that notification points to.")
  }

  private func routeNotificationUserInfo(_ userInfo: [AnyHashable: Any]) {
    // A custom push (`ade notify`) with no link points nowhere on purpose:
    // opening ADE is the whole job, not a failed tap.
    if userInfo["customNotification"] as? Bool == true, userInfo["deepLink"] == nil {
      routedCount += 1
      return
    }
    let attentionItemId = stringValue(from: userInfo["attentionItemId"])
    if let raw = userInfo["deepLink"] as? String, let url = URL(string: raw) {
      handle(url, attentionItemId: attentionItemId)
      return
    }
    if let sessionId = userInfo["sessionId"] as? String, !sessionId.isEmpty {
      post(
        kind: "session",
        identifier: sessionId,
        laneId: stringValue(from: userInfo["laneId"]),
        repoOwner: stringValue(from: userInfo["repoOwner"]),
        repoName: stringValue(from: userInfo["repoName"]),
        branch: stringValue(from: userInfo["branch"]),
        accountMachineKey: stringValue(from: userInfo["accountMachineKey"]),
        attentionItemId: attentionItemId,
        itemId: stringValue(from: userInfo["itemId"]),
        eventId: stringValue(from: userInfo["eventId"])
      )
      return
    }
    if let prId = userInfo["prId"] as? String, !prId.isEmpty {
      post(
        kind: "pr",
        identifier: prId,
        prNumber: prNumberValue(from: userInfo["prNumber"]),
        detailTab: prDetailTab(from: stringValue(from: userInfo["detailTab"])),
        accountMachineKey: stringValue(from: userInfo["accountMachineKey"]),
        attentionItemId: attentionItemId,
        eventId: stringValue(from: userInfo["eventId"])
      )
      return
    }
    if let pr = userInfo["prNumber"] {
      let identifier = "\(pr)"
      guard !identifier.isEmpty else { return }
      post(
        kind: "pr",
        identifier: identifier,
        prNumber: prNumberValue(from: userInfo["prNumber"]),
        repoOwner: stringValue(from: userInfo["repoOwner"]),
        repoName: stringValue(from: userInfo["repoName"]),
        detailTab: prDetailTab(from: stringValue(from: userInfo["detailTab"])),
        accountMachineKey: stringValue(from: userInfo["accountMachineKey"]),
        attentionItemId: attentionItemId,
        eventId: stringValue(from: userInfo["eventId"])
      )
    }
  }

  private func post(
    kind: String,
    identifier: String,
    prNumber: Int? = nil,
    laneId: String? = nil,
    repoOwner: String? = nil,
    repoName: String? = nil,
    detailTab: PrDetailTab? = nil,
    branch: String? = nil,
    accountMachineKey: String? = nil,
    attentionItemId: String? = nil,
    itemId: String? = nil,
    eventId: String? = nil,
    event: Int? = nil,
    offset: Int? = nil,
    projectName: String? = nil
  ) {
    routedCount += 1
    let analyticsSource: ADEAnalyticsSource?
    switch kind {
    case "session": analyticsSource = .sessionLink
    case "pr": analyticsSource = .pullRequestLink
    default: analyticsSource = nil
    }
    if let analyticsSource {
      ProductAnalytics.shared.captureFeature(
        .deepLink,
        outcome: .opened,
        source: analyticsSource
      )
    }

    var userInfo: [String: Any] = ["kind": kind, "identifier": identifier]
    if let event { userInfo["event"] = event }
    if let offset { userInfo["offset"] = offset }
    let scopedLaneId = laneId?.trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedRepoOwner = repoOwner?.trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedRepoName = repoName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedBranch = branch?.trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedAccountMachineKey = accountMachineKey?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedAttentionItemId = attentionItemId?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedItemId = itemId?.trimmingCharacters(in: .whitespacesAndNewlines)
    let scopedEventId = eventId?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let scopedLaneId, !scopedLaneId.isEmpty { userInfo["laneId"] = scopedLaneId }
    if let scopedRepoOwner, !scopedRepoOwner.isEmpty { userInfo["repoOwner"] = scopedRepoOwner }
    if let scopedRepoName, !scopedRepoName.isEmpty { userInfo["repoName"] = scopedRepoName }
    if let detailTab { userInfo["detailTab"] = detailTab.rawValue }
    if let scopedBranch, !scopedBranch.isEmpty { userInfo["branch"] = scopedBranch }
    if let scopedAccountMachineKey, !scopedAccountMachineKey.isEmpty {
      userInfo["accountMachineKey"] = scopedAccountMachineKey
    }
    if let scopedAttentionItemId, !scopedAttentionItemId.isEmpty {
      userInfo["attentionItemId"] = scopedAttentionItemId
    }
    if let scopedItemId, !scopedItemId.isEmpty { userInfo["itemId"] = scopedItemId }
    if let scopedEventId, !scopedEventId.isEmpty { userInfo["eventId"] = scopedEventId }
    NotificationCenter.default.post(
      name: .adeDeepLinkRequested,
      object: nil,
      userInfo: userInfo
    )
    if kind == "session" {
      SyncService.shared?.requestedWorkSessionNavigation = WorkSessionNavigationRequest(
        sessionId: identifier,
        laneId: scopedLaneId,
        repoOwner: scopedRepoOwner,
        repoName: scopedRepoName,
        branch: scopedBranch,
        accountMachineKey: scopedAccountMachineKey,
        attentionItemId: scopedAttentionItemId,
        itemId: scopedItemId,
        eventId: scopedEventId,
        event: event,
        offset: offset,
        // The one producer that can be about a machine this phone is not on,
        // and so the only one allowed to resolve the session's owner.
        origin: .external,
        projectName: projectName
      )
    }
    if kind == "pr" {
      let trimmed = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
      var request: PrNavigationRequest?
      if let number = prNumber ?? Int(trimmed),
         let scopedRepoOwner,
         let scopedRepoName,
         !scopedRepoOwner.isEmpty,
         !scopedRepoName.isEmpty {
        request = PrNavigationRequest(
          prNumber: number,
          repoOwner: scopedRepoOwner,
          repoName: scopedRepoName,
          detailTab: detailTab,
          accountMachineKey: scopedAccountMachineKey,
          attentionItemId: scopedAttentionItemId,
          eventId: scopedEventId
        )
      } else if let prId = resolvePrId(from: trimmed) {
        request = PrNavigationRequest(
          prId: prId,
          prNumber: prNumber ?? Int(trimmed),
          detailTab: detailTab,
          accountMachineKey: scopedAccountMachineKey,
          attentionItemId: scopedAttentionItemId,
          eventId: scopedEventId
        )
      } else if let prNumber = Int(trimmed), prNumber > 0 {
        request = PrNavigationRequest(
          prNumber: prNumber,
          detailTab: detailTab,
          accountMachineKey: scopedAccountMachineKey,
          attentionItemId: scopedAttentionItemId,
          eventId: scopedEventId
        )
      }
      if var request {
        request.projectName = projectName
        SyncService.shared?.requestedPrNavigation = request
      }
    }
  }

  /// A `linear-issue` link resolves in-app when a project is open on the phone
  /// (the global Linear pane searches Linear by identifier); otherwise it bounces
  /// to the paired Mac, which owns the workspace's lane↔issue mapping.
  private func routeLinearIssue(identifier: String, url: URL) {
    if SyncService.shared?.activeProjectId != nil {
      routedCount += 1
      ProductAnalytics.shared.captureFeature(
        .deepLink,
        outcome: .opened,
        source: .linearIssueLink
      )
      SyncService.shared?.requestedLinearIssueNavigation = LinearIssueNavigationRequest(identifier: identifier)
    } else {
      postSendToMac(url: url, analyticsSource: .linearIssueLink)
    }
  }

  /// Cross-machine deep links (lane / repo-branch / linear-issue) post on the
  /// send-to-mac channel so the presentation layer can pop the confirmation
  /// card. We pass the raw URL through so the card can render the target
  /// plainly without the router needing to know about each shape.
  /// An automation run: its chat when the run started one (on the machine the
  /// link names), otherwise the "Send to your computer" card for the run.
  private func routeAutomationRun(query: [String: String], url: URL, attentionItemId: String?) {
    if let sessionId = query["session"], !sessionId.isEmpty,
       ADEDeepLinkURLParsing.isValidOpaqueId(sessionId),
       let scope = sessionNavigationScope(from: query) {
      routeSession(
        sessionId: sessionId,
        scope: scope,
        ownership: ADEDeepLinkURLParsing.ownership(from: query),
        accountProject: ADEDeepLinkURLParsing.accountProjectId(from: query),
        attentionItemId: attentionItemId
      )
      return
    }
    postSendToMac(url: url)
  }

  private func postSendToMac(
    url: URL,
    analyticsSource: ADEAnalyticsSource = .sendToMacLink
  ) {
    routedCount += 1
    ProductAnalytics.shared.captureFeature(
      .deepLink,
      outcome: .opened,
      source: analyticsSource
    )
    NotificationCenter.default.post(
      name: .adeSendToMacRequested,
      object: nil,
      userInfo: ["url": url.absoluteString]
    )
  }

  /// PR deep links carry either a numeric PR number (from `ade://pr/<n>`
  /// compact local URLs) or a stable `prId` (from notification payloads
  /// that include both). Resolve the number to the matching `prId` via the
  /// App Group workspace snapshot so navigation always uses the same
  /// identifier as `PrsRootScreen`.
  private func resolvePrId(from identifier: String) -> String? {
    let trimmed = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if let number = Int(trimmed) {
      // Pure-number deep links (e.g. `ade://pr/123`) must look up the canonical
      // prId from the workspace snapshot. If we can't, returning the numeric
      // string would be stored as a `prId` in `PrNavigationRequest` and silently
      // fail to match any PR in `PrsRootScreen`. Fall back to nil so callers can
      // degrade gracefully (e.g., the number-based notification path).
      guard let snapshot = ADESharedContainer.readWorkspaceSnapshot(),
            let match = snapshot.prs.first(where: { $0.number == number }) else {
        return nil
      }
      return match.id
    }
    return trimmed
  }
}

extension Notification.Name {
  /// Posted by `DeepLinkRouter` so navigation views can switch tabs and push
  /// detail destinations without referencing the router directly.
  static let adeDeepLinkRequested = Notification.Name("ade.deepLinkRequested")

  /// Posted by `DeepLinkRouter` for cross-machine deep links (lane / repo /
  /// branch / linear-issue) that the mobile client can't open directly.
  /// `userInfo["url"]` carries the original `ade://...` URL string.
  static let adeSendToMacRequested = Notification.Name("ade.sendToMacRequested")
  /// Posted by `DeepLinkRouter` for a lane link to a lane ADE Cloud kept
  /// without a computer. `userInfo["laneId"]` is the account's lane id.
  static let adeKeptLaneRequested = Notification.Name("ade.keptLaneRequested")
  /// Posted when the phone opens the sign-in link of another computer.
  /// `userInfo["url"]` is the link; `DeviceSignInRequest(url:)` reads its code.
  static let adeDeviceSignInRequested = Notification.Name("ade.deviceSignInRequested")
}

extension SyncService {
  /// The account project of one computer's folder, for a minted link. Nil
  /// when the account does not hold the list or the folder is not on it.
  func accountProjectIdForLink(accountMachineKey: String, checkoutId: String) -> String? {
    let store = AccountProjectStore.shared
    guard store.governsHub else { return nil }
    if let project = store.liveProjects.first(where: { project in
      project.copies.contains { $0.machineKey == accountMachineKey && $0.checkoutId == checkoutId }
    }) {
      return project.id
    }
    // The open folder on the primary can name its project before the list
    // holds its copy.
    guard checkoutId == activeProjectId,
          accountMachineKey == currentAccountMachineIdentity()?.key else { return nil }
    return accountProjectForActiveProject()?.id
  }
}
