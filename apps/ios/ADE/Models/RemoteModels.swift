import Foundation

struct ConnectionDraft: Codable, Equatable {
  var host: String
  var port: Int
  var authKind: String
  var pairedDeviceId: String?
  var lastRemoteDbVersion: Int
  // Legacy saved-field naming kept for compatibility with existing drafts.
  var lastBrainDeviceId: String?
}

struct HostConnectionEndpointState: Codable, Equatable {
  var endpoint: String
  var lastSucceededAt: TimeInterval?
  /// Failure history for this route. All optional so profiles written before
  /// failure memory existed keep decoding. A route that just failed twice in a
  /// row is still raced — it is scheduled last instead of consuming slot 0 and
  /// its 5s open timeout.
  var lastFailedAt: TimeInterval?
  var consecutiveFailures: Int?
  /// True once this relay endpoint has completed a `?ready=2` handshake. Until
  /// then a missing `accepted` may mean a pre-v2 relay and earns one legacy
  /// redial; afterwards it never does, which removes the routine double-dial.
  var negotiatedReadyV2: Bool?

  init(
    endpoint: String,
    lastSucceededAt: TimeInterval? = nil,
    lastFailedAt: TimeInterval? = nil,
    consecutiveFailures: Int? = nil,
    negotiatedReadyV2: Bool? = nil
  ) {
    self.endpoint = endpoint
    self.lastSucceededAt = lastSucceededAt
    self.lastFailedAt = lastFailedAt
    self.consecutiveFailures = consecutiveFailures
    self.negotiatedReadyV2 = negotiatedReadyV2
  }
}

/// Which endpoint last authenticated on a given network. Keyed by a coarse
/// network fingerprint (`wifi:<own /24>`, `cell`, `wired`) so returning to a
/// known network dials the route that actually worked there first, instead of
/// re-deriving it from a global last-good that belongs to a different network.
struct HostConnectionNetworkRouteMemory: Codable, Equatable {
  var fingerprint: String
  var endpoint: String
  var updatedAt: TimeInterval
}

struct HostConnectionProfile: Codable, Equatable {
  var hostIdentity: String?
  var hostName: String?
  /// Internal per-connection DB/runtime identity. Saved machine rows and
  /// keychain tokens are keyed by `hostIdentity`/deviceId; `siteId` is retained
  /// to migrate older runtime-keyed pairings and reconnect to the selected
  /// project port.
  var siteId: String?
  var port: Int
  var authKind: String
  var pairedDeviceId: String?
  var lastRemoteDbVersion: Int
  /// Inbound changeset cursor per host project DB, keyed by that DB's
  /// cr-sqlite site id. A brain hosts one project DB at a time and each has
  /// its own db_version sequence, so the single `lastRemoteDbVersion` is only
  /// valid against the DB it was built from — replaying it against another
  /// project's DB silently skips (or refetches) the whole backlog.
  var remoteDbVersionBySite: [String: Int]?
  var lastHostDeviceId: String?
  var lastSuccessfulAddress: String?
  var savedAddressCandidates: [String]
  var discoveredLanAddresses: [String]
  var tailscaleAddress: String?
  /// Full `wss://…/connect/<machineKey>` cloud-relay URLs learned from a pairing
  /// QR or advertised live by the host in `hello_ok`/`brain_status`. Optional so
  /// profiles persisted before the relay feature decode cleanly. The relay is a
  /// zero-config candidate ranked with the direct routes using persisted health.
  var savedRelayCandidates: [String]?
  /// Health history for direct and relay routes. Optional so profiles written
  /// before route stickiness was introduced continue to decode cleanly.
  var endpointStates: [HostConnectionEndpointState]?
  /// Per-network winning route, most-recently-used first and capped. Optional
  /// for the same decode-compatibility reason as `endpointStates`.
  var networkRouteMemory: [HostConnectionNetworkRouteMemory]?
  /// Clerk user id that authorized this pairing. `nil` means the machine was
  /// paired directly (QR, link, nearby, address, or SSH) and must survive an
  /// ADE account sign-out. Account-owned profiles and their keychain secrets
  /// are removed as soon as that owner signs out or switches accounts.
  var accountOwnerId: String?
  /// Clerk user id that is allowed to use the saved cloud-relay routes. This is
  /// deliberately separate from `accountOwnerId`: a Mac paired directly can
  /// learn a verified relay after the user explicitly chooses the matching Mac
  /// from their account, while the underlying LAN/Tailscale pairing remains
  /// local-owned and survives sign-out.
  var relayAccountOwnerId: String?
  /// Schema version for the *cursor* fields only (`lastRemoteDbVersion` and
  /// `remoteDbVersionBySite`). A shipped build wrote a poisoned host cursor —
  /// it folded the phone's own CRR write clock into the value it advertised
  /// for the host's site — and that value survives an app upgrade in
  /// UserDefaults, so a fixed build would keep advertising it. Decoding a
  /// profile written below `currentCursorSchemaVersion` clears both fields
  /// once; the host then replays from its own delivery watermark.
  /// `nil` means "written before versioning", i.e. the poisoned era.
  var cursorSchemaVersion: Int?
  var updatedAt: String

  /// Bump this whenever a shipped build may have persisted an untrustworthy
  /// changeset cursor. The cost of a bump is one full replay per host site.
  static let currentCursorSchemaVersion = 2

  init(
    hostIdentity: String? = nil,
    hostName: String? = nil,
    siteId: String? = nil,
    port: Int,
    authKind: String,
    pairedDeviceId: String?,
    lastRemoteDbVersion: Int,
    remoteDbVersionBySite: [String: Int]? = nil,
    lastHostDeviceId: String?,
    lastSuccessfulAddress: String?,
    savedAddressCandidates: [String],
    discoveredLanAddresses: [String],
    tailscaleAddress: String?,
    savedRelayCandidates: [String]? = nil,
    endpointStates: [HostConnectionEndpointState]? = nil,
    networkRouteMemory: [HostConnectionNetworkRouteMemory]? = nil,
    accountOwnerId: String? = nil,
    relayAccountOwnerId: String? = nil,
    cursorSchemaVersion: Int? = HostConnectionProfile.currentCursorSchemaVersion,
    updatedAt: String = ISO8601DateFormatter().string(from: Date())
  ) {
    self.hostIdentity = hostIdentity
    self.hostName = hostName
    self.siteId = siteId
    self.port = port
    self.authKind = authKind
    self.pairedDeviceId = pairedDeviceId
    self.lastRemoteDbVersion = lastRemoteDbVersion
    self.remoteDbVersionBySite = remoteDbVersionBySite
    self.lastHostDeviceId = lastHostDeviceId
    self.lastSuccessfulAddress = lastSuccessfulAddress
    self.savedAddressCandidates = savedAddressCandidates
    self.discoveredLanAddresses = discoveredLanAddresses
    self.tailscaleAddress = tailscaleAddress
    self.savedRelayCandidates = savedRelayCandidates
    self.endpointStates = endpointStates
    self.networkRouteMemory = networkRouteMemory
    self.accountOwnerId = accountOwnerId
    self.relayAccountOwnerId = relayAccountOwnerId
    self.cursorSchemaVersion = cursorSchemaVersion
    self.updatedAt = updatedAt
  }

  /// Hand-written so the cursor migration runs at decode time, on every read
  /// path (the active profile, the saved-machines dictionary, and any future
  /// one) rather than only where someone remembered to call a migrator.
  /// Every other field keeps exactly the synthesized requiredness so a profile
  /// that used to fail to decode still fails, and one that used to decode
  /// still decodes.
  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    hostIdentity = try container.decodeIfPresent(String.self, forKey: .hostIdentity)
    hostName = try container.decodeIfPresent(String.self, forKey: .hostName)
    siteId = try container.decodeIfPresent(String.self, forKey: .siteId)
    port = try container.decode(Int.self, forKey: .port)
    authKind = try container.decode(String.self, forKey: .authKind)
    pairedDeviceId = try container.decodeIfPresent(String.self, forKey: .pairedDeviceId)
    lastHostDeviceId = try container.decodeIfPresent(String.self, forKey: .lastHostDeviceId)
    lastSuccessfulAddress = try container.decodeIfPresent(String.self, forKey: .lastSuccessfulAddress)
    savedAddressCandidates = try container.decode([String].self, forKey: .savedAddressCandidates)
    discoveredLanAddresses = try container.decode([String].self, forKey: .discoveredLanAddresses)
    tailscaleAddress = try container.decodeIfPresent(String.self, forKey: .tailscaleAddress)
    savedRelayCandidates = try container.decodeIfPresent([String].self, forKey: .savedRelayCandidates)
    endpointStates = try container.decodeIfPresent([HostConnectionEndpointState].self, forKey: .endpointStates)
    networkRouteMemory = try container.decodeIfPresent(
      [HostConnectionNetworkRouteMemory].self, forKey: .networkRouteMemory
    )
    accountOwnerId = try container.decodeIfPresent(String.self, forKey: .accountOwnerId)
    relayAccountOwnerId = try container.decodeIfPresent(String.self, forKey: .relayAccountOwnerId)
    updatedAt = try container.decode(String.self, forKey: .updatedAt)

    let persistedCursorSchemaVersion = try container.decodeIfPresent(Int.self, forKey: .cursorSchemaVersion) ?? 1
    let storedLastRemoteDbVersion = try container.decode(Int.self, forKey: .lastRemoteDbVersion)
    let storedRemoteDbVersionBySite = try container.decodeIfPresent(
      [String: Int].self, forKey: .remoteDbVersionBySite
    )
    if persistedCursorSchemaVersion < HostConnectionProfile.currentCursorSchemaVersion {
      // One-time clear on first launch after upgrade. Starting the host cursor
      // over is cheap and self-healing; keeping an inflated one silently loses
      // every host row below it, forever.
      lastRemoteDbVersion = 0
      remoteDbVersionBySite = nil
    } else {
      lastRemoteDbVersion = storedLastRemoteDbVersion
      remoteDbVersionBySite = storedRemoteDbVersionBySite
    }
    cursorSchemaVersion = HostConnectionProfile.currentCursorSchemaVersion
  }

  init(legacy draft: ConnectionDraft) {
    self.init(
      port: draft.port,
      authKind: draft.authKind,
      pairedDeviceId: draft.pairedDeviceId,
      // The legacy draft predates per-site cursors and the poisoned-cursor
      // fix alike, so its single cursor is not trustworthy against any host
      // DB. Start from 0 and let the host replay from its own watermark.
      lastRemoteDbVersion: 0,
      lastHostDeviceId: draft.lastBrainDeviceId,
      lastSuccessfulAddress: draft.host,
      savedAddressCandidates: [draft.host],
      discoveredLanAddresses: [],
      tailscaleAddress: nil
    )
  }
}

extension HostConnectionProfile {
  /// The machine's device identity, lowercased: the one stable way to tell two
  /// machines apart. Nil for an older pairing that never learned it.
  var machineIdentity: String? {
    (nonEmptyTrimmed(hostIdentity) ?? nonEmptyTrimmed(lastHostDeviceId))?.lowercased()
  }
}

/// A new-chat creation queued while offline. Persisted (App Group defaults) so
/// the Work list can render a "Pending sync" row that survives relaunch. `id`
/// is the stable command id of the queued `chat.create`; when that command
/// drains after reconnect the snapshot is removed and the real synced row
/// replaces it.
struct PendingChatCreation: Codable, Identifiable, Equatable {
  let id: String
  let projectId: String?
  let projectRootPath: String?
  let laneId: String
  let name: String
  let provider: String
  let model: String
  let queuedAt: String
}

struct MobileProjectSummary: Codable, Equatable, Identifiable {
  var id: String
  var displayName: String
  var rootPath: String?
  /// Canonical origin identity when the host can resolve it. Older hosts omit
  /// these fields; repository-scoped navigation must then fail closed instead
  /// of guessing from a same-named local directory.
  var repoOwner: String?
  var repoName: String?
  var defaultBaseRef: String?
  var lastOpenedAt: String?
  var iconDataUrl: String?
  var laneCount: Int
  var isAvailable: Bool
  var isCached: Bool
  var isOpen: Bool?
  /// The account project this folder is a copy of, when the host's link
  /// belongs to the signed-in account. Older hosts omit it.
  var accountProjectId: String? = nil
  /// The GitHub repository id, when the host knows it.
  var githubRepoId: Int? = nil

  init(
    id: String,
    displayName: String,
    rootPath: String? = nil,
    repoOwner: String? = nil,
    repoName: String? = nil,
    defaultBaseRef: String? = nil,
    lastOpenedAt: String? = nil,
    iconDataUrl: String? = nil,
    laneCount: Int,
    isAvailable: Bool,
    isCached: Bool,
    isOpen: Bool? = nil
  ) {
    self.id = id
    self.displayName = displayName
    self.rootPath = rootPath
    self.repoOwner = repoOwner
    self.repoName = repoName
    self.defaultBaseRef = defaultBaseRef
    self.lastOpenedAt = lastOpenedAt
    self.iconDataUrl = iconDataUrl
    self.laneCount = laneCount
    self.isAvailable = isAvailable
    self.isCached = isCached
    self.isOpen = isOpen
  }
}

struct MobileProjectCatalogPayload: Codable, Equatable {
  var projects: [MobileProjectSummary]
}

struct MobileProjectCatalogChunkPayload: Codable, Equatable {
  var catalogId: String
  var index: Int
  var total: Int
  var done: Bool
  var projects: [MobileProjectSummary]
}

struct MobileProjectConnectionPayload: Codable, Equatable {
  var authKind: String
  var token: String?
  var pairedDeviceId: String?
  var hostIdentity: SyncPairingHostIdentity
  var port: Int
  var addressCandidates: [SyncAddressCandidate]
}

struct MobileProjectSwitchResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var project: MobileProjectSummary?
  var connection: MobileProjectConnectionPayload?
}

/// `NSError` code (domain "ADE") for a removal reply the phone could not
/// read: the computer may have removed the folder.
let mobileProjectForgetUnreadableReplyCode = 45

struct MobileProjectForgetResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var projectId: String?
  var rootPath: String?
}

/// `project_set_icon_result`: the host stored the icon (or why not), and the
/// thumbnail its next catalog carries.
struct MobileProjectSetIconResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var projectId: String?
  var rootPath: String?
  var iconDataUrl: String?
}

/// The `project_set_icon_request` payload for a picked PNG.
func mobileProjectSetIconPayload(projectId: String?, rootPath: String?, png: Data) -> [String: Any] {
  var payload: [String: Any] = [
    "fileName": "icon.png",
    "mimeType": "image/png",
    "dataBase64": png.base64EncodedString(),
  ]
  if let projectId, !projectId.isEmpty { payload["projectId"] = projectId }
  if let rootPath = rootPath?.trimmingCharacters(in: .whitespacesAndNewlines), !rootPath.isEmpty {
    payload["rootPath"] = rootPath
  }
  return payload
}

struct MobileProjectBrowseEntry: Codable, Equatable, Identifiable {
  var id: String { fullPath }
  var name: String
  var fullPath: String
  var isGitRepo: Bool
}

struct MobileProjectBrowseResult: Codable, Equatable {
  var inputPath: String
  var resolvedPath: String
  var directoryPath: String
  var parentPath: String?
  var exactDirectoryPath: String?
  var openableProjectRoot: String?
  var entries: [MobileProjectBrowseEntry]
}

struct MobileProjectBrowseResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var result: MobileProjectBrowseResult?
}

struct MobileProjectDefaultParentDirPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var parentDir: String?
}

struct MobileProjectActionResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var project: MobileProjectSummary?
}

struct MobileGitHubRepoSummary: Codable, Equatable, Identifiable {
  var id: String { fullName }
  var owner: String
  var name: String
  var fullName: String
  var isPrivate: Bool
  var pushedAt: String?
  var defaultBranch: String
  var htmlUrl: String
  var cloneUrl: String
  var sshUrl: String
}

/// `github.publishCurrentProject`'s answer (desktop `PublishProjectResult`).
struct MobilePublishProjectResult: Codable, Equatable {
  /// `pushed` or `remote_added`.
  var state: String
  var owner: String
  var name: String
  var fullName: String
  var htmlUrl: String
  var isPrivate: Bool? = nil
}

struct MobileListMyGitHubReposResult: Codable, Equatable {
  var repos: [MobileGitHubRepoSummary]
}

struct MobileProjectListMyGitHubReposResultPayload: Codable, Equatable {
  var ok: Bool
  var message: String?
  var result: MobileListMyGitHubReposResult?
}

struct DiscoveredSyncHost: Codable, Equatable, Identifiable {
  var id: String
  var serviceName: String
  var hostName: String
  var hostIdentity: String?
  /// Internal per-connection DB/runtime identity advertised in Bonjour TXT.
  /// The primary user-facing identity is `hostIdentity`/deviceId, so multiple
  /// project ports from one machine collapse into one machine row.
  var siteId: String? = nil
  var port: Int
  var addresses: [String]
  var tailscaleAddress: String?
  /// Optional brain label advertised in Bonjour TXT (`runtimeName`).
  var runtimeName: String? = nil
  var runtimeKind: String? = nil
  var runtimeVersion: String? = nil
  /// The machine's installed desktop app version (Bonjour TXT `appVersion`),
  /// beside the brain's `runtimeVersion`. Nil with no app or an older host.
  var appVersion: String? = nil
  var projectIds: [String] = []
  var projectNames: [String] = []
  var projectCount: Int? = nil
  /// Whether the machine advertises that a pairing PIN is already configured.
  /// Sourced from the Bonjour TXT key `pairingPinConfigured`. `nil` means the
  /// machine did not advertise the key (older host) — fall back to the reactive
  /// `pin_not_set` pairing error in that case.
  var pairingPinConfigured: Bool? = nil
  var lastResolvedAt: String
}

/// The version without a leading "v" or build metadata ("v1.2.3+abc" → "1.2.3").
private func adeVersionCore(_ version: String?) -> String {
  var trimmed = (version ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  if trimmed.first == "v" || trimmed.first == "V" { trimmed.removeFirst() }
  if let plus = trimmed.firstIndex(of: "+") { trimmed = String(trimmed[..<plus]) }
  return trimmed
}

/// A machine running ADE from source reports the package's placeholder
/// version, which is neither the Stable nor the Beta channel.
func adeVersionIsDevBuild(_ version: String?) -> Bool {
  adeVersionCore(version) == "1.0.0-beta.1"
}

/// A machine's ADE version as a value: "1.2.3", or "Dev build" for a machine
/// running ADE from source.
func adeVersionValue(_ version: String) -> String {
  adeVersionIsDevBuild(version) ? "Dev build" : version
}

/// The same with the product name: "ADE 1.2.3", or "Dev build".
func adeVersionDisplayLabel(_ version: String) -> String {
  adeVersionIsDevBuild(version) ? "Dev build" : "\(Brand.name) \(version)"
}

/// Whether an ADE version is a Beta-track build. The same rule as desktop's
/// `updateTrackOfVersion` (apps/desktop/src/shared/updateTrack.ts): Beta when
/// the prerelease starts with `beta` (`1.2.128-beta.3`, and the one-off
/// `1.2.128-beta.0.preview.7`). A `v` prefix and build metadata are ignored,
/// and `1.0.0-beta.1` is the placeholder every dev build reports, so Stable.
func adeVersionIsBetaTrack(_ version: String?) -> Bool {
  let trimmed = adeVersionCore(version)
  guard !adeVersionIsDevBuild(version), let dash = trimmed.firstIndex(of: "-") else { return false }
  let prerelease = trimmed[trimmed.index(after: dash)...]
  return prerelease.split(separator: ".", omittingEmptySubsequences: false).first?.lowercased() == "beta"
}

/// The same ordering as desktop's `compareUpdateVersions`
/// (`apps/desktop/src/shared/updateVersions.ts`), step for step: numeric core
/// first (each part read like `parseInt`, padded to three), then prerelease
/// precedence, where a release outranks any prerelease of its core. Like the
/// JS `split("-", 2)`, only the text between the first and second dash is the
/// prerelease. The launch update gate (`ClientUpdateGate.swift`) decides who
/// is blocked with this, so it must agree with the desktop exactly.
func compareAdeVersions(_ left: String, _ right: String) -> Int {
  /// `Number.parseInt(part, 10)`, with NaN read as 0.
  func parseIntLikeJS(_ part: Substring) -> Int {
    var rest = part.drop(while: { $0.isWhitespace })
    var negative = false
    if let sign = rest.first, sign == "-" || sign == "+" {
      negative = sign == "-"
      rest = rest.dropFirst()
    }
    let digits = rest.prefix(while: { $0.isASCII && $0.isNumber })
    guard !digits.isEmpty, let value = Int(digits) else { return 0 }
    return negative ? -value : value
  }
  func isNumericIdentifier(_ part: String) -> Bool {
    !part.isEmpty && part.allSatisfy { $0.isASCII && $0.isNumber }
  }
  func parse(_ version: String) -> (core: [Int], prerelease: [String]) {
    let text = adeVersionCore(version)
    let dashParts = text.split(separator: "-", omittingEmptySubsequences: false)
    let coreText = dashParts.first ?? ""
    let prereleaseText = dashParts.count > 1 ? dashParts[1] : ""
    let core = coreText.split(separator: ".", omittingEmptySubsequences: false).map(parseIntLikeJS)
    let prerelease = prereleaseText.isEmpty ? [] : prereleaseText.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    return (core, prerelease)
  }
  let lhs = parse(left)
  let rhs = parse(right)
  for index in 0..<max(lhs.core.count, rhs.core.count, 3) {
    let delta = (index < lhs.core.count ? lhs.core[index] : 0) - (index < rhs.core.count ? rhs.core[index] : 0)
    if delta != 0 { return delta }
  }
  if lhs.prerelease.isEmpty && !rhs.prerelease.isEmpty { return 1 }
  if !lhs.prerelease.isEmpty && rhs.prerelease.isEmpty { return -1 }
  for index in 0..<max(lhs.prerelease.count, rhs.prerelease.count) {
    guard index < lhs.prerelease.count else { return -1 }
    guard index < rhs.prerelease.count else { return 1 }
    let leftPart = lhs.prerelease[index]
    let rightPart = rhs.prerelease[index]
    switch (isNumericIdentifier(leftPart), isNumericIdentifier(rightPart)) {
    case (true, true):
      // `Number(left) - Number(right)`: compared as numbers, however long.
      let l = Double(leftPart) ?? 0
      let r = Double(rightPart) ?? 0
      if l != r { return l < r ? -1 : 1 }
    case (true, false):
      return -1
    case (false, true):
      return 1
    case (false, false):
      // `localeCompare`.
      switch leftPart.localizedCompare(rightPart) {
      case .orderedAscending: return -1
      case .orderedDescending: return 1
      case .orderedSame: break
      }
    }
  }
  return 0
}

/// True when `version` is older than `target`. A dev build or a version the
/// phone has not heard is never "behind": nothing here can say so.
func adeVersionIsBehind(_ version: String?, target: String) -> Bool {
  guard let version = nonEmptyTrimmed(version), !adeVersionIsDevBuild(version) else { return false }
  return compareAdeVersions(version, target) < 0
}

struct SyncAddressCandidate: Codable, Equatable, Identifiable {
  var id: String { "\(kind):\(host)" }
  var host: String
  var kind: String
}

struct SyncPairingHostIdentity: Codable, Equatable {
  var deviceId: String
  var siteId: String
  var name: String
  var platform: String
  var deviceType: String
}

enum SyncDomain: String, CaseIterable, Hashable {
  case lanes
  case files
  case work
  case prs
}

enum SyncHydrationMessaging {
  static let initialData = "Syncing initial data..."
  static let waitingForProjectData = "Waiting for the machine to sync project data..."
  static let projectDataTimeout = "Timed out waiting for the machine to sync project data. Try reconnecting."

  /// A load that stopped only because the project's data has not arrived.
  static func isWait(_ message: String?) -> Bool {
    message?.trimmingCharacters(in: .whitespacesAndNewlines) == waitingForProjectData
  }
}

enum SyncDomainPhase: String, Codable, Equatable {
  case disconnected
  case syncingInitialData
  case hydrating
  case ready
  case failed
}

struct SyncDomainStatus: Equatable {
  var phase: SyncDomainPhase
  var lastError: String?
  var lastHydratedAt: Date?

  static let disconnected = SyncDomainStatus(phase: .disconnected)
}

extension SyncDomain {
  /// Plural noun for the rows this domain owns, used in user-facing sentences.
  var contentNoun: String {
    switch self {
    case .lanes: return "lanes"
    case .files: return "files"
    case .work: return "chats"
    case .prs: return "pull requests"
    }
  }
}

/// An in-tab load failure as the user reads it: a human body, an explicit what
/// to do, and the raw host text kept behind the technical fold.
struct SyncDomainFailureNotice: Equatable {
  var title: String
  var message: String
  var nextAction: String
  var technicalDetail: String?
}

extension SyncDomainStatus {
  /// Inline notice when the domain is in `.failed` but cached rows may still render (no empty-state card).
  func inlineHydrationFailureNotice(for domain: SyncDomain) -> SyncDomainFailureNotice? {
    guard phase == .failed else { return nil }
    let raw = lastError?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let normalized = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let title: String
    switch domain {
    case .lanes:
      title = "Couldn't load your lanes"
    case .files:
      title = "Couldn't load your files"
    case .work:
      title = "Couldn't load your chats"
    case .prs:
      title = "Couldn't load your pull requests"
    }
    return SyncDomainFailureNotice(
      title: title,
      message: "\(Brand.name) couldn't get fresh \(domain.contentNoun) from your machine. You're seeing the ones it loaded last.",
      nextAction: "Tap Retry to load them again.\nIf it keeps failing, check the machine in Settings.",
      technicalDetail: normalized.isEmpty ? nil : normalized
    )
  }
}

extension ADEFlatInlineNotice {
  /// The in-tab hydration-failure shape: one slim row above the cached rows
  /// with Retry, and the raw host text folded behind a toggle. The unpacking
  /// lives next to the notice rather than in the shared design system.
  init(notice: SyncDomainFailureNotice, retry: (() -> Void)?) {
    self.init(message: notice.title, technicalDetail: notice.technicalDetail, retry: retry)
  }
}

struct LaneStatus: Codable, Equatable {
  var dirty: Bool
  var ahead: Int
  var behind: Int
  var remoteBehind: Int
  var rebaseInProgress: Bool
}

struct LaneLinearIssue: Codable, Identifiable, Equatable, Hashable {
  var id: String
  var identifier: String
  var title: String
  var description: String?
  var url: String?
  var projectId: String?
  var projectSlug: String?
  var projectName: String?
  var teamId: String?
  var teamKey: String?
  var teamName: String?
  var stateId: String?
  var stateName: String?
  var stateType: String?
  var priority: Int?
  var priorityLabel: String?
  var labels: [String]?
  var assigneeId: String?
  var assigneeName: String?
  var creatorId: String?
  var creatorName: String?
  var dueDate: String?
  var estimate: Double?
  var branchName: String?
  var createdAt: String?
  var updatedAt: String?
}

struct LaneLinearIssueLinkEvidence: Codable, Equatable, Hashable {
  var chatSessionId: String?
  var commitSha: String?
  var prId: String?
}

struct LaneLinearIssueLink: Codable, Identifiable, Equatable, Hashable {
  var id: String
  var laneId: String
  var issue: LaneLinearIssue
  var role: String
  var source: String
  var includeInPr: Bool
  var closeOnMerge: Bool
  var evidence: LaneLinearIssueLinkEvidence?
  var createdAt: String
  var updatedAt: String
}

enum LaneIcon: String, Codable, Equatable {
  case star
  case flag
  case bolt
  case shield
  case tag
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = LaneIcon(rawValue: raw) ?? .unknown
  }
}

struct LaneSummary: Codable, Identifiable, Equatable {
  var id: String
  var projectId: String? = nil
  var name: String
  var description: String?
  var laneType: String
  var baseRef: String
  var branchRef: String
  var worktreePath: String
  var attachedRootPath: String?
  var isEditProtected: Bool
  var status: LaneStatus
  var color: String?
  var icon: LaneIcon?
  var emoji: String? = nil
  var tags: [String]
  var folder: String?
  var linearIssue: LaneLinearIssue?
  var linearIssueLinks: [LaneLinearIssueLink]?
  var createdAt: String
  var archivedAt: String?
  var devicesOpen: [DeviceMarker]?
  /// Who made the lane; nil when unknown (and from older brains).
  var createdBy: LaneCreator? = nil
}

/// Who made a lane (desktop `LaneCreator`, stored in `lanes.created_by_json`):
/// the person (`person`), an agent's chat (`agent`, with its title and
/// provider), an automation (`automation`, with its name), or the `daex` CLI
/// run by hand (`cli`). Decodes from anything: a shape this build does not
/// know reads as unknown (`isKnown` false) and never fails the lane list.
struct LaneCreator: Codable, Equatable, Hashable {
  var kind: String
  var label: String? = nil
  var chatSessionId: String? = nil
  var provider: String? = nil

  private enum CodingKeys: String, CodingKey { case kind, label, chatSessionId, provider }

  init(kind: String, label: String? = nil, chatSessionId: String? = nil, provider: String? = nil) {
    self.kind = kind
    self.label = label
    self.chatSessionId = chatSessionId
    self.provider = provider
  }

  init(from decoder: Decoder) throws {
    guard let c = try? decoder.container(keyedBy: CodingKeys.self) else {
      kind = ""
      return
    }
    func text(_ key: CodingKeys) -> String? {
      let value = ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      return value?.isEmpty == false ? value : nil
    }
    kind = text(.kind) ?? ""
    label = text(.label)
    chatSessionId = text(.chatSessionId)
    provider = text(.provider)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(kind, forKey: .kind)
    try c.encodeIfPresent(label, forKey: .label)
    try c.encodeIfPresent(chatSessionId, forKey: .chatSessionId)
    try c.encodeIfPresent(provider, forKey: .provider)
  }

  var isKnown: Bool { ["person", "agent", "automation", "cli"].contains(kind) }
}

/// The lane's "made by" words, as the desktop Lanes overview says them: "by
/// you", "by Codex" (the agent's provider; "by an agent" when no provider is
/// known, as desktop keeps the chat's title for its tooltip), "by <automation
/// name>", "with daex". Nil for unknown.
func laneCreatorPhrase(_ creator: LaneCreator?) -> String? {
  guard let creator, creator.isKnown else { return nil }
  switch creator.kind {
  case "person":
    return "by you"
  case "agent":
    if let name = ADESharedTheme.providerDisplayName(for: creator.provider) {
      return "by \(name)"
    }
    return "by an agent"
  case "automation":
    return creator.label.map { "by \($0)" } ?? "by an automation"
  case "cli":
    return "with \(Brand.cliName)"
  default:
    return nil
  }
}

/// Where a new lane's branch starts, and on which copy of that branch
/// (`LaneStart` in `apps/desktop/src/shared/laneStart.ts`).
/// - `from`: the project's default branch, the primary lane's branch, or a named `branch`.
/// - `on`: `remote` fetches and starts from `origin/<branch>`; `local` starts from the
///   local tip; `uncommitted` also copies the uncommitted changes of the lane that has the
///   branch checked out (that lane keeps them).
struct LaneStart: Codable, Equatable {
  enum From: String, Codable, CaseIterable {
    case `default`
    case primary
    case branch
  }

  enum On: String, Codable, CaseIterable, Identifiable {
    case remote
    case local
    case uncommitted

    var id: String { rawValue }

    var title: String {
      switch self {
      case .remote: return "Remote"
      case .local: return "Local"
      case .uncommitted: return "Local + uncommitted"
      }
    }
  }

  var from: From
  var branch: String? = nil
  var on: On

  static let builtInDefault = LaneStart(from: .default, on: .remote)

  /// The JSON object `lanes.create` takes as `start`.
  var commandPayload: [String: Any] {
    var payload: [String: Any] = ["from": from.rawValue, "on": on.rawValue]
    if from == .branch, let branch, !branch.isEmpty {
      payload["branch"] = branch
    }
    return payload
  }
}

/// Where one custom branch-pattern variable (`{version}`) gets its value
/// (`LaneBranchVarConfig` in `shared/types/lanes.ts`). `source` is kept as
/// text so a source a newer host adds decodes; it then reads as manual.
struct LaneBranchVarConfig: Codable, Equatable {
  /// "manual", "fixed", "issue" or "agent".
  var source: String
  var defaultValue: String?
  var allowedValues: [String]?
  var issueField: String?
  var agentInstruction: String?
  var needsTools: Bool?
  var required: Bool?
}

/// What a branch becomes when a custom variable has no value: "omit" or "fallback-pattern".
struct LaneBranchFallbackConfig: Codable, Equatable {
  var mode: String
  var fallbackPattern: String?
}

/// How every new lane in a project starts unless the user picks otherwise.
struct NewLaneDefaults: Codable, Equatable {
  var start: LaneStart
  var templateId: String?
  /// New branch names, e.g. `ade/{slug}`. Absent from older hosts.
  var branchPattern: String?
  /// The pattern's custom variables' configs. Absent from older hosts.
  var branchVars: [String: LaneBranchVarConfig]? = nil
  /// What a branch becomes when a variable is empty; absent means omit it.
  var branchFallback: LaneBranchFallbackConfig? = nil

  private enum CodingKeys: String, CodingKey {
    case start, templateId, branchPattern, branchVars, branchFallback
  }

  init(
    start: LaneStart,
    templateId: String?,
    branchPattern: String?,
    branchVars: [String: LaneBranchVarConfig]? = nil,
    branchFallback: LaneBranchFallbackConfig? = nil
  ) {
    self.start = start
    self.templateId = templateId
    self.branchPattern = branchPattern
    self.branchVars = branchVars
    self.branchFallback = branchFallback
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    start = try container.decode(LaneStart.self, forKey: .start)
    templateId = try container.decodeIfPresent(String.self, forKey: .templateId)
    branchPattern = try container.decodeIfPresent(String.self, forKey: .branchPattern)
    // A malformed variable config must not cost the whole snapshot (and the
    // lane sheet its saved start); it reads as no config.
    branchVars = (try? container.decodeIfPresent([String: LaneBranchVarConfig].self, forKey: .branchVars)) ?? nil
    branchFallback = (try? container.decodeIfPresent(LaneBranchFallbackConfig.self, forKey: .branchFallback)) ?? nil
  }
}

struct NewLaneSettingsScope: Codable, Equatable {
  /// "account-repo" or "this-computer".
  var kind: String
  var repo: String?
}

/// `lanes.getNewLaneDefaults`: the saved defaults plus the branches they point at.
struct NewLaneDefaultsSnapshot: Codable, Equatable {
  var defaults: NewLaneDefaults
  var scope: NewLaneSettingsScope?
  var defaultBranch: String
  var primaryBranch: String?
  /// The branch pattern's prefix with `{user}` filled in on the host (`ade/`, `arul-sharma/`, "").
  /// Absent on a brain that ignores a saved branch pattern.
  var branchPrefix: String?
  /// The host's git user name, for the `{user}` branch pattern preset.
  var branchUser: String?
  /// Branch names when computers can have their own; `defaults` then holds the
  /// host's. Absent from older hosts.
  var branchNames: LaneBranchNames? = nil

  /// The names every computer shares: what a save changes.
  var withSharedBranchNames: NewLaneDefaultsSnapshot {
    guard let shared = branchNames?.everywhere else { return self }
    var snapshot = self
    snapshot.defaults.branchPattern = shared.branchPattern
    snapshot.defaults.branchVars = shared.branchVars
    snapshot.defaults.branchFallback = shared.branchFallback
    return snapshot
  }
}

struct LaneBranchNames: Codable, Equatable {
  var everywhere: LaneBranchNaming
}

struct LaneBranchNaming: Codable, Equatable {
  var branchPattern: String
  var branchVars: [String: LaneBranchVarConfig]?
  var branchFallback: LaneBranchFallbackConfig?
}

struct DeviceMarker: Codable, Identifiable, Equatable, Hashable {
  var deviceId: String
  var displayName: String
  var platform: String

  var id: String { deviceId }
}

enum RemoteJSONValue: Codable, Equatable {
  case string(String)
  case number(Double)
  case bool(Bool)
  case object([String: RemoteJSONValue])
  case array([RemoteJSONValue])
  case null

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([String: RemoteJSONValue].self) {
      self = .object(value)
    } else if let value = try? container.decode([RemoteJSONValue].self) {
      self = .array(value)
    } else {
      throw DecodingError.typeMismatch(
        RemoteJSONValue.self,
        DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Unsupported JSON value."),
      )
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .string(let value):
      try container.encode(value)
    case .number(let value):
      try container.encode(value)
    case .bool(let value):
      try container.encode(value)
    case .object(let value):
      try container.encode(value)
    case .array(let value):
      try container.encode(value)
    case .null:
      try container.encodeNil()
    }
  }
}

extension RemoteJSONValue {
  var plainTextValue: String? {
    switch self {
    case .string(let value):
      return value.isEmpty ? nil : value
    case .number(let value):
      return value.rounded() == value ? String(Int(value)) : String(value)
    case .bool(let value):
      return value ? "true" : "false"
    case .object, .array, .null:
      return nil
    }
  }
}

struct LaneRuntimeSummary: Codable, Equatable {
  var bucket: String
  var runningCount: Int
  var awaitingInputCount: Int
  var endedCount: Int
  var sessionCount: Int
}

struct LaneStateSnapshotSummary: Codable, Equatable {
  var laneId: String
  var agentSummary: [String: RemoteJSONValue]?
  var updatedAt: String?
}

struct ConflictStatus: Codable, Equatable {
  var laneId: String
  var status: String
  var overlappingFileCount: Int
  var peerConflictCount: Int
  var lastPredictedAt: String?
}

struct ConflictOverlapFile: Codable, Equatable, Identifiable {
  var id: String { "\(path):\(conflictType)" }
  var path: String
  var conflictType: String
}

struct ConflictOverlap: Codable, Equatable, Identifiable {
  var id: String { "\(peerId ?? "none"):\(peerName)" }
  var peerId: String?
  var peerName: String
  var files: [ConflictOverlapFile]
  var riskLevel: String
}

struct GitUpstreamSyncStatus: Codable, Equatable {
  var hasUpstream: Bool
  var upstreamRef: String?
  var ahead: Int
  var behind: Int
  var diverged: Bool
  var recommendedAction: String
}

struct GitConflictState: Codable, Equatable {
  var laneId: String
  var kind: String?
  var inProgress: Bool
  var conflictedFiles: [String]
  var canContinue: Bool
  var canAbort: Bool
}

struct GitCommitSummary: Codable, Identifiable, Equatable {
  var id: String { sha }
  var sha: String
  var shortSha: String
  var parents: [String]
  var authorName: String
  var authoredAt: String
  var subject: String
  var pushed: Bool
}

struct GitFileHistoryEntry: Codable, Identifiable, Equatable {
  var id: String { commitSha }
  var commitSha: String
  var shortSha: String
  var authorName: String
  var authoredAt: String
  var subject: String
  var path: String
  var previousPath: String?
  var changeType: String
}

struct GitStashSummary: Codable, Identifiable, Equatable {
  var id: String { ref }
  var ref: String
  var subject: String
  var createdAt: String?
}

struct GitBranchSummary: Codable, Identifiable, Equatable {
  var id: String { name }
  var name: String
  var isCurrent: Bool
  var isRemote: Bool
  var upstream: String?
  var ownedByLaneId: String?
  var ownedByLaneName: String?
  var profiledInCurrentLane: Bool?
  var hasOpenPr: Bool?
}

struct LaneBranchActiveWorkItem: Codable, Identifiable, Equatable {
  var id: String
  var kind: String
  var title: String
  var status: String
}

struct LaneBranchProfile: Codable, Identifiable, Equatable {
  var id: String
  var laneId: String
  var branchRef: String
  var baseRef: String
  var sourceBranchRef: String?
  var createdAt: String
  var updatedAt: String
  var lastCheckedOutAt: String?
}

struct LaneBranchSwitchPreview: Codable, Equatable {
  var laneId: String
  var currentBranchRef: String
  var targetBranchRef: String
  var mode: String
  var dirty: Bool
  var duplicateLaneId: String?
  var duplicateLaneName: String?
  var activeWork: [LaneBranchActiveWorkItem]
  var targetProfile: LaneBranchProfile?
}

struct FileChange: Codable, Identifiable, Equatable {
  var id: String { path }
  var path: String
  var kind: String
  /// A rename's source path (branch diffs).
  var oldPath: String? = nil
  /// Line counts, sent with branch diffs (`git.getBranchChanges`).
  var additions: Int? = nil
  var deletions: Int? = nil
}

struct DiffChanges: Codable, Equatable {
  var unstaged: [FileChange]
  var staged: [FileChange]
}

/// Everything a lane changed since its base: commits, uncommitted and untracked.
struct BranchDiffChanges: Codable, Equatable {
  var baseRef: String
  var mergeBase: String
  var files: [FileChange]
  var additions: Int
  var deletions: Int
}

struct DiffSide: Codable, Equatable {
  var exists: Bool
  var text: String
  var size: Int?
  var isTruncated: Bool?
}

struct FileDiff: Codable, Equatable {
  var path: String
  var mode: String
  var original: DiffSide
  var modified: DiffSide
  var isBinary: Bool?
  var language: String?
}

struct AgentChatScheduledWorkItem: Codable, Identifiable, Equatable {
  var id: String
  var sessionId: String
  var kind: String
  var status: String
  var title: String
  var prompt: String
  var reason: String?
  var cron: String?
  var nextRunAt: String?
  var lastRunAt: String?
  var expiresAt: String?
  var createdAt: String
  var durable: Bool
  var cancellable: Bool
  var late: Bool?
  var outcomeSummary: String?
  /// Provenance for rows ADE armed itself. Older hosts omit it.
  var source: String? = nil
  /// The row's own pause switch (the status also reads "paused" when the
  /// chat-wide pause holds it). Older hosts omit it.
  var paused: Bool? = nil
  /// A shell command the host runs before each fire of a cron; the chat wakes
  /// only when its output changed, or the first time it fails. Older hosts omit it.
  var check: String? = nil
  var lastCheckedAt: String? = nil
  var checkFailing: Bool? = nil
}

struct AgentChatCancelScheduledWorkResult: Codable, Equatable {
  var schedule: AgentChatScheduledWorkItem
  var providerCancellationRequested: Bool
  var providerCancellationConfirmed: Bool
}

struct AgentChatSetScheduledWorkPausedResult: Codable, Equatable {
  var sessionId: String
  var paused: Bool
  var nextWakeAt: String?
}

enum AgentChatSpawnKind: Equatable, Codable, Hashable {
  case subagent
  case peer
  case legacyUntyped

  init(wireValue raw: String) {
    switch raw {
    case "subagent": self = .subagent
    case "peer": self = .peer
    default: self = .legacyUntyped
    }
  }

  init(from decoder: Decoder) throws {
    self.init(wireValue: try decoder.singleValueContainer().decode(String.self))
  }

  /// The kind as the host spells it; nil for `.legacyUntyped`, which the host
  /// never sends as a kind of its own.
  var wireValue: String? {
    switch self {
    case .subagent: return "subagent"
    case .peer: return "peer"
    case .legacyUntyped: return nil
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(wireValue ?? "none")
  }
}

/// Host-computed usage-limit resume state. Mirrors desktop
/// `AgentChatUsageLimitResumeState` in `apps/desktop/src/shared/types/chat.ts`.
///
/// `unknown` is the forward-compatibility landing pad: a host that adds a sixth
/// state must not make this whole session summary undecodable, and it must not
/// be rendered with copy written for a different state either — every label
/// helper returns nil for `unknown`, so the pill simply does not appear.
enum AgentChatUsageLimitResumeState: String, Codable, Equatable {
  case armed
  case resuming
  case paused
  case optedOut = "opted_out"
  case noReset = "no_reset"
  case unknown
}

/// The ONE source every client renders the usage-limit resume pill, sheet, and
/// session-list badge from (`.specs/CONTRACT.md`). Absent or null means no live
/// usage limit. Decoding is total: an unrecognized `state` degrades to
/// `.unknown` and a missing `attempts` to 0 rather than failing the summary.
struct AgentChatUsageLimitResume: Codable, Equatable {
  var state: AgentChatUsageLimitResumeState
  var provider: String
  /// ISO instant the resume prompt is sent (reset + buffer). Null when unknown.
  var fireAt: String?
  /// ISO instant the provider published as the reset. Null when unknown.
  var resetAt: String?
  var scheduleId: String?
  /// Consecutive arms in the current streak, 0 to 2.
  var attempts: Int
  /// Raw provider text in the host time zone. Shown only behind a details toggle.
  var providerDetail: String?
  /// Turn that hit the limit. Anchors the state to the failure in the transcript.
  var turnId: String?
  var updatedAt: String
  /// Another signed-in account that still has room. Absent when none does.
  var alternateAccount: AgentChatUsageLimitAlternateAccount?

  init(
    state: AgentChatUsageLimitResumeState,
    provider: String,
    fireAt: String? = nil,
    resetAt: String? = nil,
    scheduleId: String? = nil,
    attempts: Int = 0,
    providerDetail: String? = nil,
    turnId: String? = nil,
    updatedAt: String = "",
    alternateAccount: AgentChatUsageLimitAlternateAccount? = nil
  ) {
    self.state = state
    self.provider = provider
    self.fireAt = fireAt
    self.resetAt = resetAt
    self.scheduleId = scheduleId
    self.attempts = attempts
    self.providerDetail = providerDetail
    self.turnId = turnId
    self.updatedAt = updatedAt
    self.alternateAccount = alternateAccount
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let rawState = try container.decodeIfPresent(String.self, forKey: .state) ?? ""
    self.state = AgentChatUsageLimitResumeState(rawValue: rawState) ?? .unknown
    self.provider = try container.decodeIfPresent(String.self, forKey: .provider) ?? ""
    self.fireAt = try container.decodeIfPresent(String.self, forKey: .fireAt)
    self.resetAt = try container.decodeIfPresent(String.self, forKey: .resetAt)
    self.scheduleId = try container.decodeIfPresent(String.self, forKey: .scheduleId)
    self.attempts = try container.decodeIfPresent(Int.self, forKey: .attempts) ?? 0
    self.providerDetail = try container.decodeIfPresent(String.self, forKey: .providerDetail)
    self.turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
    self.updatedAt = try container.decodeIfPresent(String.self, forKey: .updatedAt) ?? ""
    // A missing or malformed offer must not drop the whole resume. The pill
    // still works without the other-account button.
    self.alternateAccount = try? container.decode(
      AgentChatUsageLimitAlternateAccount.self,
      forKey: .alternateAccount
    )
  }
}

/// Another account that can take a usage-limited chat. The host only publishes
/// this when that account is signed in and still has room.
struct AgentChatUsageLimitAlternateAccount: Codable, Equatable {
  var instanceId: String
  var label: String
}

/// Result of `chat.resumeUsageLimitNow` / `personalChats.resumeUsageLimitNow`.
/// Mirrors the desktop `AgentChatResumeUsageLimitNowResult` union in
/// `apps/desktop/src/shared/types/chat.ts`.
///
/// A refusal is NOT a transport error: the host answers the command normally
/// with `ok: false` and a ready-to-render sentence, because nothing was sent.
/// Discarding it is how a tap on `Resume now` looks like it worked while the
/// chat stays parked — so the sentence is decoded here and shown as-is, exactly
/// like the desktop popover does.
///
/// Decoding is total: an older or unexpected payload never throws, because a
/// decode failure would replace a real outcome with a parser message. It is also
/// fail-closed. A payload with no `ok` key is read as a refusal, not a success —
/// an empty object is no evidence the host sent the continue prompt, and reading
/// it as success would clear the resume error and quietly retire the pill while
/// the chat is still parked. Every conforming host sends `ok` explicitly.
struct AgentChatResumeUsageLimitNowResult: Decodable, Equatable {
  var ok: Bool
  /// `no_live_usage_limit` or `resume_in_flight`. Nil on success.
  var reason: String?
  /// Ready-to-render sentence for a refusal; shown verbatim. Nil on success.
  var message: String?
  /// Turn the continue prompt started, when the provider had already minted one.
  var turnId: String?

  init(ok: Bool, reason: String? = nil, message: String? = nil, turnId: String? = nil) {
    self.ok = ok
    self.reason = reason
    self.message = message
    self.turnId = turnId
  }

  private enum CodingKeys: String, CodingKey {
    case ok, reason, message, turnId
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    // A malformed response is still a refusal. The host's command result is
    // optional across older runtimes, and a parser error must not turn a
    // failed resume into an apparent transport failure (or success).
    ok = (try? c.decodeIfPresent(Bool.self, forKey: .ok)) ?? false
    reason = (try? c.decodeIfPresent(String.self, forKey: .reason)) ?? nil
    message = (try? c.decodeIfPresent(String.self, forKey: .message)) ?? nil
    turnId = (try? c.decodeIfPresent(String.self, forKey: .turnId)) ?? nil
  }

  /// The sentence to show the user, or nil when the prompt actually went out.
  /// Falls back to host-neutral copy if a refusal ever arrives without one.
  var refusalMessage: String? {
    guard !ok else { return nil }
    let trimmed = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? "This chat can\u{2019}t be resumed right now." : trimmed
  }
}

/// Result of `chat.switchAccount` / `personalChats.switchAccount`. Mirrors the
/// desktop `AgentChatSwitchAccountResult` union in
/// `apps/desktop/src/shared/types/chat.ts`: a refusal (`busy`, `signed_out`,
/// `failed`) is an ordinary answer with a ready-to-render sentence.
struct AgentChatSwitchAccountResult: Decodable, Equatable {
  var ok: Bool
  var message: String?

  private enum CodingKeys: String, CodingKey {
    case ok, message
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    // A malformed answer is a refusal, never an apparent success.
    ok = (try? c.decodeIfPresent(Bool.self, forKey: .ok)) ?? false
    message = (try? c.decodeIfPresent(String.self, forKey: .message)) ?? nil
  }

  /// The sentence to show, or nil when the chat moved.
  var refusalMessage: String? {
    guard !ok else { return nil }
    return nonEmptyTrimmed(message) ?? "This chat couldn\u{2019}t switch accounts."
  }
}

// MARK: - Fallback chain

/// Mirrors desktop `FALLBACK_CHAIN_MAX_STEPS` (`shared/chatFallbackChain.ts`):
/// at most this many steps after the chat's own model.
let fallbackChainMaxSteps = 6

/// What moves a chat down its chain (desktop `AgentChatFallbackChain.triggers`).
/// A usage limit always does; the person turns the others on.
enum AgentChatFallbackTrigger: String, CaseIterable, Identifiable {
  case usageLimit = "usage_limit"
  case overloaded
  case modelUnavailable = "model_unavailable"
  case budget
  case access
  case cliMissing = "cli_missing"

  var id: String { rawValue }

  /// Desktop `FALLBACK_TRIGGER_COPY[trigger].label`, word for word.
  var title: String {
    switch self {
    case .usageLimit: return "Usage limit"
    case .overloaded: return "Provider overloaded"
    case .modelUnavailable: return "Model unavailable"
    case .budget: return "Out of credits"
    case .access: return "No access"
    case .cliMissing: return "CLI missing"
    }
  }

  /// Known values in table order, with the usage limit always on. Absent or
  /// empty means the usage limit alone, as on the host.
  static func normalized(_ raw: [String]?) -> [AgentChatFallbackTrigger] {
    let picked = Set((raw ?? []).compactMap(AgentChatFallbackTrigger.init(rawValue:)))
    return allCases.filter { $0 == .usageLimit || picked.contains($0) }
  }
}

/// Which account runs a step (Claude and Codex only). Desktop
/// `AgentChatFallbackAccountRule`; an unknown kind decodes as no rule.
enum AgentChatFallbackAccountRule: Hashable, Codable {
  case account(instanceId: String)
  case mostRoom

  private enum CodingKeys: String, CodingKey { case kind, instanceId }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let kind = c.lenient(String.self, forKey: .kind)
    if kind == "most_room" {
      self = .mostRoom
    } else if kind == "account", let id = nonEmptyTrimmed(c.lenient(String.self, forKey: .instanceId)) {
      self = .account(instanceId: id)
    } else {
      throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown account rule")
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .mostRoom:
      try c.encode("most_room", forKey: .kind)
    case let .account(instanceId):
      try c.encode("account", forKey: .kind)
      try c.encode(instanceId, forKey: .instanceId)
    }
  }
}

/// One backup after the chat's own model. Desktop `AgentChatFallbackStep`.
struct AgentChatFallbackStep: Hashable, Decodable {
  var modelId: String
  var provider: String
  var reasoningEffort: String?
  var account: AgentChatFallbackAccountRule?
  /// The named account as people read it (filled by the host).
  var accountLabel: String?

  init(modelId: String, provider: String, reasoningEffort: String? = nil, account: AgentChatFallbackAccountRule? = nil, accountLabel: String? = nil) {
    self.modelId = modelId
    self.provider = provider
    self.reasoningEffort = reasoningEffort
    self.account = account
    self.accountLabel = accountLabel
  }

  private enum CodingKeys: String, CodingKey { case modelId, provider, reasoningEffort, account, accountLabel }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    guard let modelId = nonEmptyTrimmed(c.lenient(String.self, forKey: .modelId)),
          let provider = nonEmptyTrimmed(c.lenient(String.self, forKey: .provider))
    else {
      throw DecodingError.dataCorruptedError(forKey: .modelId, in: c, debugDescription: "A step needs a model and a provider")
    }
    self.modelId = modelId
    self.provider = provider
    reasoningEffort = nonEmptyTrimmed(c.lenient(String.self, forKey: .reasoningEffort))
    account = c.lenient(AgentChatFallbackAccountRule.self, forKey: .account)
    accountLabel = nonEmptyTrimmed(c.lenient(String.self, forKey: .accountLabel))
  }
}

/// A chat's fallback chain. Desktop `AgentChatFallbackChain`.
struct AgentChatFallbackChain: Hashable, Decodable {
  var steps: [AgentChatFallbackStep]
  /// "wait" (for the reset, then continue) or "stop" (and wait for the person).
  var end: String
  var returnWhenReset: Bool
  var updatedAt: String?
  /// Usage limit first, always on. Absent on the wire means the usage limit alone.
  var triggers: [AgentChatFallbackTrigger]

  init(steps: [AgentChatFallbackStep], end: String = "wait", returnWhenReset: Bool = false, updatedAt: String? = nil, triggers: [AgentChatFallbackTrigger] = [.usageLimit]) {
    self.steps = steps
    self.end = end
    self.returnWhenReset = returnWhenReset
    self.updatedAt = updatedAt
    self.triggers = AgentChatFallbackTrigger.normalized(triggers.map(\.rawValue))
  }

  private enum CodingKeys: String, CodingKey { case steps, end, returnWhenReset, updatedAt, triggers }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    steps = Array((c.lenient(ADELossyArray<AgentChatFallbackStep>.self, forKey: .steps)?.wrappedValue ?? []).prefix(fallbackChainMaxSteps))
    end = c.lenient(String.self, forKey: .end) == "stop" ? "stop" : "wait"
    returnWhenReset = c.lenient(Bool.self, forKey: .returnWhenReset) ?? false
    updatedAt = c.lenient(String.self, forKey: .updatedAt)
    triggers = AgentChatFallbackTrigger.normalized(c.lenient(ADELossyArray<String>.self, forKey: .triggers)?.wrappedValue)
  }
}

/// Where the chain has the chat now. The parts of desktop
/// `AgentChatFallbackChainState` the phone shows.
struct AgentChatFallbackChainState: Hashable, Decodable {
  struct Origin: Hashable, Decodable {
    var label: String?
    var provider: String?
    var modelId: String?
    var model: String?
  }

  /// The step the chat runs on now; nil while it is on its own model.
  var stepIndex: Int?
  /// The model the chain moved the chat away from.
  var origin: Origin?
  /// When it goes back to `origin` (only with "Go back when it resets").
  var returnAt: String?

  init(stepIndex: Int? = nil, origin: Origin? = nil, returnAt: String? = nil) {
    self.stepIndex = stepIndex
    self.origin = origin
    self.returnAt = returnAt
  }

  private enum CodingKeys: String, CodingKey { case stepIndex, origin, returnAt }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let index = c.lenient(Int.self, forKey: .stepIndex)
    stepIndex = (index ?? -1) >= 0 ? index : nil
    origin = c.lenient(Origin.self, forKey: .origin)
    returnAt = nonEmptyTrimmed(c.lenient(String.self, forKey: .returnAt))
  }
}

/// What `chat.getFallbackChain` and `chat.setFallbackChain` answer. Desktop
/// `AgentChatFallbackChainView`; every field but the session id is read
/// leniently, so a newer or older brain never breaks the page.
struct AgentChatFallbackChainView: Hashable, Decodable {
  var sessionId: String
  var provider: String
  var modelId: String?
  var fallbackChain: AgentChatFallbackChain?
  var fallbackChainState: AgentChatFallbackChainState?
  var supported: Bool
  var unsupportedReason: String?
  /// The providers a step may run on (the CTO's five); nil means any.
  var allowedStepProviders: [String]?
  var canFallFromCurrent: Bool
  /// The chat's own model is at a usage limit now.
  var limitedNow: Bool
  var notes: [String]
  /// The triggers this brain understands. Nil on a brain from before
  /// triggers: the page hides the "Move on when" toggles and sends none.
  var supportedTriggers: [AgentChatFallbackTrigger]?
  /// The triggers some provider in this chain can notice. Nil means unknown.
  var detectableTriggers: [AgentChatFallbackTrigger]?

  init(
    sessionId: String,
    provider: String,
    modelId: String? = nil,
    fallbackChain: AgentChatFallbackChain? = nil,
    fallbackChainState: AgentChatFallbackChainState? = nil,
    supported: Bool = true,
    unsupportedReason: String? = nil,
    allowedStepProviders: [String]? = nil,
    canFallFromCurrent: Bool = true,
    limitedNow: Bool = false,
    notes: [String] = [],
    supportedTriggers: [AgentChatFallbackTrigger]? = nil,
    detectableTriggers: [AgentChatFallbackTrigger]? = nil
  ) {
    self.sessionId = sessionId
    self.provider = provider
    self.modelId = modelId
    self.fallbackChain = fallbackChain
    self.fallbackChainState = fallbackChainState
    self.supported = supported
    self.unsupportedReason = unsupportedReason
    self.allowedStepProviders = allowedStepProviders
    self.canFallFromCurrent = canFallFromCurrent
    self.limitedNow = limitedNow
    self.notes = notes
    self.supportedTriggers = supportedTriggers
    self.detectableTriggers = detectableTriggers
  }

  private enum CodingKeys: String, CodingKey {
    case sessionId, provider, modelId, fallbackChain, fallbackChainState, supported, unsupportedReason
    case allowedStepProviders, canFallFromCurrent, limitedNow, notes, supportedTriggers, detectableTriggers
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try c.decode(String.self, forKey: .sessionId)
    provider = c.lenient(String.self, forKey: .provider) ?? ""
    modelId = nonEmptyTrimmed(c.lenient(String.self, forKey: .modelId))
    let chain = c.lenient(AgentChatFallbackChain.self, forKey: .fallbackChain)
    fallbackChain = chain?.steps.isEmpty == false ? chain : nil
    fallbackChainState = c.lenient(AgentChatFallbackChainState.self, forKey: .fallbackChainState)
    supported = c.lenient(Bool.self, forKey: .supported) ?? true
    unsupportedReason = nonEmptyTrimmed(c.lenient(String.self, forKey: .unsupportedReason))
    allowedStepProviders = c.lenient(ADELossyArray<String>.self, forKey: .allowedStepProviders)?.wrappedValue
    canFallFromCurrent = c.lenient(Bool.self, forKey: .canFallFromCurrent) ?? true
    // `limitedNow` is an object while limited and null while the model runs.
    let limited = c.lenient(RemoteJSONValue.self, forKey: .limitedNow)
    limitedNow = limited != nil && limited != .null
    notes = (c.lenient(ADELossyArray<String>.self, forKey: .notes)?.wrappedValue ?? []).compactMap { nonEmptyTrimmed($0) }
    supportedTriggers = c.lenient(ADELossyArray<String>.self, forKey: .supportedTriggers)
      .map { AgentChatFallbackTrigger.normalized($0.wrappedValue) }
    detectableTriggers = c.lenient(ADELossyArray<String>.self, forKey: .detectableTriggers)
      .map { $0.wrappedValue.compactMap(AgentChatFallbackTrigger.init(rawValue:)) }
  }

  /// The step the chat runs on now, when the chain moved it.
  var activeStepIndex: Int? {
    guard let index = fallbackChainState?.stepIndex, let chain = fallbackChain, chain.steps.indices.contains(index) else { return nil }
    return index
  }
}

/// One step as the phone sends it (desktop `AgentChatFallbackStepInput`).
struct AgentChatFallbackStepInput: Hashable, Encodable {
  var modelId: String
  var reasoningEffort: String?
  var account: AgentChatFallbackAccountRule?
}

/// A chain as the phone sends it (desktop `AgentChatFallbackChainInput`).
struct AgentChatFallbackChainInput: Hashable, Encodable {
  var steps: [AgentChatFallbackStepInput]
  var end: String
  var returnWhenReset: Bool
  /// Sent only to a brain that lists `supportedTriggers`; nil leaves the key out.
  var triggers: [String]?
}

/// `chat.setFallbackChain`'s payload. `chain: null` clears the chain, so the
/// key is always written, null included.
struct AgentChatSetFallbackChainRequest: Encodable {
  var sessionId: String
  var chain: AgentChatFallbackChainInput?

  private enum CodingKeys: String, CodingKey { case sessionId, chain }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(sessionId, forKey: .sessionId)
    if let chain { try c.encode(chain, forKey: .chain) } else { try c.encodeNil(forKey: .chain) }
  }
}

/// `ttl` is "5m" or "1h"; `since` is when Claude started that lifetime (the
/// start of the turn's last request), absent when the host did not see one.
struct AgentChatPromptCache: Codable, Equatable {
  var ttl: String
  var since: String?
}

/// Desktop `AgentChatReasoningEffortChange`: the effort the running work uses
/// (`current`) and the one the user picked (`next`); nil is the model default.
/// `appliesAfter` is `turn` or `background`.
struct AgentChatReasoningEffortChange: Codable, Equatable {
  var current: String?
  var next: String?
  var appliesAfter: String
}

/// The live background work split into real jobs and watch-only monitors
/// (`SessionBackgroundWork` in `apps/desktop/src/shared/sessionCanonicalState.ts`).
struct SessionBackgroundWork: Codable, Equatable {
  var workingCount: Int
  var monitoringCount: Int
}

/// A chat's live PR watches, as its Work row needs them
/// (`SessionActivePrWatch` in `apps/desktop/src/shared/prWatch.ts`).
struct SessionActivePrWatch: Codable, Equatable, Hashable {
  /// The oldest live watch's start: the row's elapsed counts from here.
  var startedAt: String
  var githubPrNumber: Int? = nil
  var count: Int
}

struct AgentChatSessionSummary: Codable, Identifiable, Equatable {
  var compactionIdleMode: String? = nil
  /// Claude only: the chat's prompt cache after its last turn.
  var promptCache: AgentChatPromptCache? = nil
  /// Sent only by a brain started with a lowered Compact first limit (testing).
  var compactFirstMinTokens: Int? = nil
  /// How long this chat's prompt cache lives, in ms. The brain resolves it per
  /// provider (Claude measured 5m/1h, OpenAI 30m, an hour when unknown).
  var compactFirstIdleMs: Int? = nil
  var manualCompactAvailable: Bool? = nil
  var id: String { sessionId }
  /// Built on the phone from a roster row (`RemoteRosterChat.rosterChatSummary`)
  /// rather than read from the host: provider and model are real, the access
  /// mode is unknown, so the composer must not show one.
  var rosterDerived: Bool? = nil
  var sessionId: String
  var laneId: String
  var provider: String
  var model: String
  var modelId: String?
  var sessionProfile: String?
  /// Which Claude/Codex provider account this chat runs as. Absent means the
  /// provider's default, which is also what every older host reports.
  var instanceId: String? = nil
  /// The saved harness preset this chat launched from, when there is one.
  /// Additive: older hosts omit it, and a phone cannot resolve one anyway —
  /// the preset list, the key store and the config homes are all machine-local
  /// to the host that owns the lane. Carried so the phone can NAME the brain a
  /// chat runs on, never so it can rebuild it.
  var presetId: String? = nil
  /// The stored API credential this chat launched from, when the model came
  /// from a provider key rather than a preset. Same additive rule.
  var credentialId: String? = nil
  /// Native Pi identity. Older hosts omit these additive fields; the iOS
  /// picker also derives them from the canonical `pi/...` model id.
  var piProfileId: String? = nil
  var piProviderId: String? = nil
  var piModelId: String? = nil
  var title: String?
  /// Personal chat pin state. Older hosts omit it.
  var pinned: Bool? = nil
  var goal: String?
  var reasoningEffort: String?
  var codexFastMode: Bool?
  var fastMode: Bool?
  /// Whether this ADE account allows Fast at all. Older hosts omit it.
  var fastModeAllowed: Bool? = nil
  var effectiveFastMode: Bool { fastMode ?? codexFastMode ?? false }
  /// Fail-open for an older host that cannot enforce the permission.
  var effectiveFastModeAllowed: Bool { fastModeAllowed ?? true }
  var executionMode: String?
  var permissionMode: String?
  var interactionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  /// Collaboration mode accepted by the active Codex turn/start. Older hosts omit it.
  var codexEffectiveCollaborationMode: String? = nil
  /// True when the host explicitly confirms that no accepted turn mode remains.
  /// Older hosts omit this marker, so an absent key is not a clear.
  var codexEffectiveCollaborationModeWasCleared: Bool? = nil
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  /// Devin chat mode (`accept-edits`, `smart`, `ask`, `plan`, `bypass`). Older hosts omit it.
  var devinPermissionMode: String? = nil
  /// True while the runtime holds an Auto-profile change as pending (`pending` status).
  /// Transient host metadata: cleared by `session.model_change` or a failure.
  var copilotAutoTierPending: Bool? = nil
  var cursorModeSnapshot: RemoteJSONValue?
  var cursorModeId: String?
  /// True when the host explicitly sent `cursorModeId: null`. Optional keeps
  /// summaries from older hosts decodable while preserving the null-vs-absent
  /// distinction for the current host.
  var cursorModeIdWasCleared: Bool? = nil
  var cursorConfigValues: [String: RemoteJSONValue]?
  /// ACP's structured, provider-owned session modes. Older hosts omit it.
  var acpConfigSnapshot: RemoteJSONValue? = nil
  /// True when a live metadata event explicitly cleared the ACP snapshot.
  var acpConfigSnapshotWasCleared: Bool? = nil
  /// Cursor Cloud agent id when this chat is a live cloud mirror. Older hosts omit it.
  var cursorCloudAgentId: String? = nil
  /// `"cloud"` or `"local"`. Older hosts omit it; when present it wins over a
  /// leftover `cursorCloudAgentId`, matching desktop `cursorSessionRunsInCloud`.
  var cursorRuntime: String? = nil
  var identityKey: String?
  /// The scout whose never-ending chat this is (`bots.*`). Older hosts omit it.
  var botId: String? = nil
  var surface: String?
  var automationId: String?
  var automationRunId: String?
  var capabilityMode: String?
  var computerUse: RemoteJSONValue?
  var completion: ChatCompletionReport?
  /// Read-only Claude `/goal` state mirrored by the paired host. Older hosts
  /// omit this additive snapshot field.
  var claudeGoal: AgentChatClaudeGoal? = nil
  /// Codex `thread/goal` state mirrored by the paired host. Older hosts omit it.
  var codexGoal: AgentChatCodexGoal? = nil
  /// The goal of a provider with no goal record of its own (Muse, OpenCode,
  /// Cursor, the ACP agents). Older brains omit it.
  var chatGoal: ChatGoal? = nil
  var status: String
  /// The resting chat's last turn was stopped (ended `interrupted`); its row
  /// reads Stopped, not Done. Older brains omit it.
  var lastTurnInterrupted: Bool? = nil
  /// Start of the currently active provider turn; nil when no turn is running.
  var currentTurnStartedAt: String? = nil
  var idleSinceAt: String?
  var startedAt: String
  var endedAt: String?
  var archivedAt: String?
  var lastActivityAt: String
  var lastOutputPreview: String?
  var summary: String?
  var awaitingInput: Bool?
  var pendingInputItemId: String? = nil
  /// Live-only Codex non-blocking `requestUserInput`. Older hosts omit it.
  /// Must not be treated as awaitingInput / pendingInputItemId.
  var steeringInput: Bool? = nil
  /// Durable scheduled work managed by the paired ADE host. Older hosts omit it.
  var scheduledWork: [AgentChatScheduledWorkItem]? = nil
  /// True when this chat's durable schedules are paused. Older hosts omit it.
  var scheduledWorkPaused: Bool? = nil
  /// Earliest armed, unpaused wake reported by the host. Older hosts omit it.
  var nextWakeAt: String? = nil
  /// When the turn-end check (Jev) read the last reply as waiting on the chat's
  /// own work (subagents, CI, a watcher it started). Live only, cleared when the
  /// next turn starts. Older hosts omit it.
  var awaitingOwnWorkAt: String? = nil
  /// Claude SDK auto-continue after a claude.ai usage-limit reset. Older hosts omit it.
  var autoContinueAtUsageLimit: Bool? = nil
  /// ISO instant this chat is parked waiting for a usage-limit reset. Older hosts omit it.
  ///
  /// DEPRECATED mirror kept only so this build still shows something useful when
  /// paired with a host that predates `usageLimitResume`. Never read it when
  /// `usageLimitResume` is present — see `.specs/CONTRACT.md`.
  var usageLimitParkedUntil: String? = nil
  /// Host-computed usage-limit resume state — the only source the resume pill,
  /// sheet, and session-list badge render from. Older hosts omit it.
  var usageLimitResume: AgentChatUsageLimitResume? = nil
  /// True once a host that speaks `usageLimitResume` has explicitly cleared the
  /// row (`usageLimitResume: null` on a `session_meta_updated` event).
  ///
  /// The clear arrives as an event, not a refetch, so the deprecated
  /// `usageLimitParkedUntil` mirror on this summary is still holding the old —
  /// and now false — park instant. Without this marker the resume model falls
  /// straight back onto that stale mirror and the pill reappears the moment the
  /// limit lifts. Nil means "no structured clear seen", which is exactly the
  /// state an older host leaves the summary in, so its fallback still works.
  var usageLimitResumeWasCleared: Bool? = nil
  /// Live background tasks still running after the foreground turn. Older hosts omit it.
  var activeBackgroundTaskCount: Int? = nil
  /// The same work split into real jobs and monitors. Older hosts omit it.
  var backgroundWork: SessionBackgroundWork? = nil
  /// The chat's live PR watches, from the machine running them. Older hosts omit it.
  var activePrWatch: SessionActivePrWatch? = nil
  /// Settings the user changed that the host holds until this chat's background
  /// work ends (`reasoningEffort`, `fastMode`): applying them restarts the agent
  /// process, which would stop that work. Live only; older hosts omit it.
  var pendingSettingsAfterBackground: [String]? = nil
  /// The picked effort the running work has not taken yet (a change made mid-turn
  /// reaches the next turn). Live only; older hosts omit it.
  var reasoningEffortChange: AgentChatReasoningEffortChange? = nil
  /// Work the live turn still has open (commands, tools, foreground subagents,
  /// pending approvals). Present, zero included, while a turn is live; an older
  /// host omits it, which means unknown, never zero.
  var turnOpenWorkCount: Int? = nil
  var threadId: String?
  var requestedCwd: String?
  // Spawn lineage
  var orchestrationParentSessionId: String? = nil
  /// Agent chat that launched this chat when it has no orchestration parent. Passive attribution only.
  var launchedBySessionId: String? = nil
  var spawnKind: AgentChatSpawnKind? = nil
  /// When the takeover banner was dismissed or Take over was chosen. Absent means not shown yet.
  var subagentTakeoverPromptShownAt: String? = nil
  /// Set on a side chat (`/side`): the main chat it was opened from. A side
  /// chat lives inside its main chat and is never listed on its own.
  var sideChatParentSessionId: String? = nil
  /// Set on a main chat while it has a side chat: that side chat's id.
  var sideChatSessionId: String? = nil
  /// This chat's move to another machine, owned by the source brain. Absent on
  /// older hosts and for a chat that never moved.
  var crossMachineHandoff: AgentChatCrossMachineHandoffRecord? = nil
  /// Other machines this chat works on (`ade shell|apple|android|screen … --machine`),
  /// kept live by the chat's own brain. Older brains and a chat that never
  /// worked elsewhere omit it.
  var remoteWork: [AgentChatRemoteWorkUse]? = nil
  /// Batch move awaiting the person's decision in this caller chat. Older brains omit it.
  var crossMachineBatchApproval: AgentChatCrossMachineBatchMoveApproval? = nil

  static func == (lhs: AgentChatSessionSummary, rhs: AgentChatSessionSummary) -> Bool {
    // One guard, not a chain of `&&`: each `&&` takes its right side as an
    // autoclosure, and across this many fields the chain copied both
    // summaries over and over. SwiftUI runs this for every Work row on every
    // list pass, so the copies made a pass slow.
    guard lhs.sessionId == rhs.sessionId,
      lhs.compactionIdleMode == rhs.compactionIdleMode,
      lhs.promptCache == rhs.promptCache,
      lhs.compactFirstMinTokens == rhs.compactFirstMinTokens,
      lhs.compactFirstIdleMs == rhs.compactFirstIdleMs,
      lhs.manualCompactAvailable == rhs.manualCompactAvailable,
      lhs.laneId == rhs.laneId,
      lhs.provider == rhs.provider,
      lhs.model == rhs.model,
      lhs.modelId == rhs.modelId,
      lhs.sessionProfile == rhs.sessionProfile,
      lhs.instanceId == rhs.instanceId,
      lhs.presetId == rhs.presetId,
      lhs.credentialId == rhs.credentialId,
      lhs.piProfileId == rhs.piProfileId,
      lhs.piProviderId == rhs.piProviderId,
      lhs.piModelId == rhs.piModelId,
      lhs.title == rhs.title,
      lhs.pinned == rhs.pinned,
      lhs.goal == rhs.goal,
      lhs.reasoningEffort == rhs.reasoningEffort,
      lhs.codexFastMode == rhs.codexFastMode,
      lhs.fastMode == rhs.fastMode,
      lhs.executionMode == rhs.executionMode,
      lhs.permissionMode == rhs.permissionMode,
      lhs.interactionMode == rhs.interactionMode,
      lhs.claudePermissionMode == rhs.claudePermissionMode,
      lhs.codexApprovalPolicy == rhs.codexApprovalPolicy,
      lhs.codexSandbox == rhs.codexSandbox,
      lhs.codexConfigSource == rhs.codexConfigSource,
      lhs.codexEffectiveCollaborationMode == rhs.codexEffectiveCollaborationMode,
      lhs.codexEffectiveCollaborationModeWasCleared == rhs.codexEffectiveCollaborationModeWasCleared,
      lhs.opencodePermissionMode == rhs.opencodePermissionMode,
      lhs.droidPermissionMode == rhs.droidPermissionMode,
      lhs.musePermissionMode == rhs.musePermissionMode,
      lhs.copilotPermissionMode == rhs.copilotPermissionMode,
      lhs.copilotContextTier == rhs.copilotContextTier,
      lhs.copilotAutoTier == rhs.copilotAutoTier,
      lhs.devinPermissionMode == rhs.devinPermissionMode,
      lhs.copilotAutoTierPending == rhs.copilotAutoTierPending,
      lhs.cursorModeId == rhs.cursorModeId,
      lhs.cursorModeIdWasCleared == rhs.cursorModeIdWasCleared,
      lhs.cursorModeSnapshot == rhs.cursorModeSnapshot,
      lhs.cursorConfigValues == rhs.cursorConfigValues,
      lhs.acpConfigSnapshot == rhs.acpConfigSnapshot,
      lhs.acpConfigSnapshotWasCleared == rhs.acpConfigSnapshotWasCleared,
      lhs.cursorCloudAgentId == rhs.cursorCloudAgentId,
      lhs.cursorRuntime == rhs.cursorRuntime,
      lhs.computerUse == rhs.computerUse,
      lhs.completion == rhs.completion,
      lhs.claudeGoal == rhs.claudeGoal,
      lhs.codexGoal == rhs.codexGoal,
      lhs.chatGoal == rhs.chatGoal,
      lhs.lastTurnInterrupted == rhs.lastTurnInterrupted,
      lhs.identityKey == rhs.identityKey,
      lhs.botId == rhs.botId,
      lhs.surface == rhs.surface,
      lhs.automationId == rhs.automationId,
      lhs.automationRunId == rhs.automationRunId,
      lhs.capabilityMode == rhs.capabilityMode,
      lhs.status == rhs.status,
      lhs.currentTurnStartedAt == rhs.currentTurnStartedAt,
      lhs.idleSinceAt == rhs.idleSinceAt,
      lhs.startedAt == rhs.startedAt,
      lhs.endedAt == rhs.endedAt,
      lhs.archivedAt == rhs.archivedAt,
      lhs.lastActivityAt == rhs.lastActivityAt,
      lhs.lastOutputPreview == rhs.lastOutputPreview,
      lhs.summary == rhs.summary,
      lhs.awaitingInput == rhs.awaitingInput,
      lhs.pendingInputItemId == rhs.pendingInputItemId,
      lhs.steeringInput == rhs.steeringInput,
      lhs.scheduledWork == rhs.scheduledWork,
      lhs.scheduledWorkPaused == rhs.scheduledWorkPaused,
      lhs.nextWakeAt == rhs.nextWakeAt,
      lhs.awaitingOwnWorkAt == rhs.awaitingOwnWorkAt,
      lhs.autoContinueAtUsageLimit == rhs.autoContinueAtUsageLimit,
      lhs.usageLimitParkedUntil == rhs.usageLimitParkedUntil,
      lhs.usageLimitResume == rhs.usageLimitResume,
      lhs.usageLimitResumeWasCleared == rhs.usageLimitResumeWasCleared,
      lhs.activeBackgroundTaskCount == rhs.activeBackgroundTaskCount,
      lhs.backgroundWork == rhs.backgroundWork,
      lhs.activePrWatch == rhs.activePrWatch,
      lhs.pendingSettingsAfterBackground == rhs.pendingSettingsAfterBackground,
      lhs.reasoningEffortChange == rhs.reasoningEffortChange,
      lhs.turnOpenWorkCount == rhs.turnOpenWorkCount,
      lhs.threadId == rhs.threadId,
      lhs.requestedCwd == rhs.requestedCwd,
      lhs.orchestrationParentSessionId == rhs.orchestrationParentSessionId,
      lhs.launchedBySessionId == rhs.launchedBySessionId,
      lhs.spawnKind == rhs.spawnKind,
      lhs.subagentTakeoverPromptShownAt == rhs.subagentTakeoverPromptShownAt,
      lhs.sideChatParentSessionId == rhs.sideChatParentSessionId,
      lhs.sideChatSessionId == rhs.sideChatSessionId,
      lhs.crossMachineHandoff == rhs.crossMachineHandoff,
      lhs.remoteWork == rhs.remoteWork,
      lhs.crossMachineBatchApproval == rhs.crossMachineBatchApproval
    else { return false }
    return true
  }
}

/// Another machine a chat works on (desktop `AgentChatRemoteWorkUse`): the
/// project there, and the work copy's lane its simulator, emulator and screen
/// are keyed by. `machineKey` is the account directory's key for that machine.
///
/// Lenient: a malformed entry decodes with empty fields rather than failing
/// the whole chat summary.
struct AgentChatRemoteWorkUse: Codable, Equatable, Hashable {
  var machineKey: String
  var machineName: String
  var machinePlatform: String?
  var projectId: String?
  var projectRootPath: String?
  var workCopyLaneId: String?
  var usesSimulator: Bool
  var usesAndroidEmulator: Bool
  var usesDesktop: Bool
  var usesAppControl: Bool
  var lastStartedAt: String?

  init(
    machineKey: String,
    machineName: String,
    machinePlatform: String? = nil,
    projectId: String? = nil,
    projectRootPath: String? = nil,
    workCopyLaneId: String? = nil,
    usesSimulator: Bool = false,
    usesAndroidEmulator: Bool = false,
    usesDesktop: Bool = false,
    usesAppControl: Bool = false,
    lastStartedAt: String? = nil
  ) {
    self.machineKey = machineKey
    self.machineName = machineName
    self.machinePlatform = machinePlatform
    self.projectId = projectId
    self.projectRootPath = projectRootPath
    self.workCopyLaneId = workCopyLaneId
    self.usesSimulator = usesSimulator
    self.usesAndroidEmulator = usesAndroidEmulator
    self.usesDesktop = usesDesktop
    self.usesAppControl = usesAppControl
    self.lastStartedAt = lastStartedAt
  }

  private enum CodingKeys: String, CodingKey {
    case machineKey, machineName, machinePlatform, projectId, projectRootPath, workCopyLaneId
    case usesSimulator, usesAndroidEmulator, usesDesktop, usesAppControl, lastStartedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    machineKey = (try? c.decodeIfPresent(String.self, forKey: .machineKey)) ?? ""
    machineName = (try? c.decodeIfPresent(String.self, forKey: .machineName)) ?? ""
    machinePlatform = try? c.decodeIfPresent(String.self, forKey: .machinePlatform)
    projectId = try? c.decodeIfPresent(String.self, forKey: .projectId)
    projectRootPath = try? c.decodeIfPresent(String.self, forKey: .projectRootPath)
    workCopyLaneId = try? c.decodeIfPresent(String.self, forKey: .workCopyLaneId)
    usesSimulator = (try? c.decodeIfPresent(Bool.self, forKey: .usesSimulator)) == true
    usesAndroidEmulator = (try? c.decodeIfPresent(Bool.self, forKey: .usesAndroidEmulator)) == true
    usesDesktop = (try? c.decodeIfPresent(Bool.self, forKey: .usesDesktop)) == true
    usesAppControl = (try? c.decodeIfPresent(Bool.self, forKey: .usesAppControl)) == true
    lastStartedAt = try? c.decodeIfPresent(String.self, forKey: .lastStartedAt)
  }
}

/// Composer mode fields carried by a `session_meta_updated` chat event when a
/// client (e.g. desktop) changes the session's permission / interaction mode.
/// Every field is optional so the decode never fails and older hosts — which
/// send only `title` / `manuallyNamed` — degrade to a no-op. Values are plain
/// strings (the summary stores these as `String?`, not failable enums), so an
/// unrecognized wire value patches through harmlessly instead of dropping the
/// whole event.
struct AgentChatSessionMetaModeUpdate: Decodable, Equatable {
  var permissionMode: String?
  var interactionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  var codexEffectiveCollaborationMode: String?
  /// Distinguishes an explicit null clear from an absent field in a partial event.
  var codexEffectiveCollaborationModeWasCleared: Bool = false
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  var devinPermissionMode: String?
  var cursorModeId: String?
  /// True when the event carried `cursorModeId: null` (an intentional clear the
  /// host emits to drop a cursor mode) rather than omitting the key. Absent-key
  /// still means "no change"; only an explicit null sets this so
  /// `applyModeUpdate` assigns nil instead of skipping.
  var cursorModeIdWasCleared: Bool = false
  var cursorModeSnapshot: RemoteJSONValue?
  var cursorConfigValues: [String: RemoteJSONValue]?
  var acpConfigSnapshot: RemoteJSONValue?
  /// Distinguishes an explicit null clear from an absent field in a partial event.
  var acpConfigSnapshotWasCleared: Bool = false
  /// True when the event carried `cursorConfigValues: null` (an intentional
  /// clear the host emits to drop the cursor config) rather than omitting the
  /// key. Symmetric with `cursorModeIdWasCleared`: absent-key still means "no
  /// change"; only an explicit null sets this so `applyModeUpdate` assigns nil.
  var cursorConfigValuesWasCleared: Bool = false
  var spawnKind: AgentChatSpawnKind?
  var subagentTakeoverPromptShownAt: String?
  var subagentTakeoverPromptShownAtWasCleared: Bool = false
  /// Live usage-limit resume state. The host re-emits `session_meta_updated`
  /// whenever this changes so every open client's pill follows the state machine
  /// without a refetch (`.specs/CONTRACT.md`).
  var usageLimitResume: AgentChatUsageLimitResume?
  /// True when the event carried `usageLimitResume: null` — the limit cleared.
  /// Same null-vs-absent gate as `cursorModeIdWasCleared`.
  var usageLimitResumeWasCleared: Bool = false
  /// The chat's model, changed anywhere (a person, an agent, the CLI, another
  /// window, the provider). The host sends these together, with the preset,
  /// which the phone reads from the summary; older hosts never send them.
  var provider: String?
  var model: String?
  var modelId: String?
  /// True when the event carried `modelId: null`. Same null-vs-absent gate as
  /// `cursorModeIdWasCleared`.
  var modelIdWasCleared: Bool = false
  /// Nil with `reasoningEffortWasCleared` means the model's default effort.
  var reasoningEffort: String?
  var reasoningEffortWasCleared: Bool = false

  private enum CodingKeys: String, CodingKey {
    case permissionMode
    case interactionMode
    case claudePermissionMode
    case codexApprovalPolicy
    case codexSandbox
    case codexSandboxMode
    case codexConfigSource
    case codexEffectiveCollaborationMode
    case opencodePermissionMode
    case droidPermissionMode
    case musePermissionMode
    case copilotPermissionMode
    case copilotContextTier
    case copilotAutoTier
    case devinPermissionMode
    case cursorModeId
    case cursorModeSnapshot
    case cursorConfigValues
    case acpConfigSnapshot
    case spawnKind
    case subagentTakeoverPromptShownAt
    case usageLimitResume
    case provider
    case model
    case modelId
    case reasoningEffort
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    permissionMode = try c.decodeIfPresent(String.self, forKey: .permissionMode)
    interactionMode = try c.decodeIfPresent(String.self, forKey: .interactionMode)
    claudePermissionMode = try c.decodeIfPresent(String.self, forKey: .claudePermissionMode)
    codexApprovalPolicy = try c.decodeIfPresent(String.self, forKey: .codexApprovalPolicy)
    // Canonical key is `codexSandbox` (matches the summary + updateSession args).
    // Accept `codexSandboxMode` as a defensive fallback in case the host emits
    // that alternate spelling.
    if let sandbox = try c.decodeIfPresent(String.self, forKey: .codexSandbox) {
      codexSandbox = sandbox
    } else {
      codexSandbox = try c.decodeIfPresent(String.self, forKey: .codexSandboxMode)
    }
    codexConfigSource = try c.decodeIfPresent(String.self, forKey: .codexConfigSource)
    if c.contains(.codexEffectiveCollaborationMode) {
      codexEffectiveCollaborationMode = try c.decodeIfPresent(String.self, forKey: .codexEffectiveCollaborationMode)
      codexEffectiveCollaborationModeWasCleared = codexEffectiveCollaborationMode == nil
    } else {
      codexEffectiveCollaborationMode = nil
      codexEffectiveCollaborationModeWasCleared = false
    }
    opencodePermissionMode = try c.decodeIfPresent(String.self, forKey: .opencodePermissionMode)
    droidPermissionMode = try c.decodeIfPresent(String.self, forKey: .droidPermissionMode)
    musePermissionMode = try c.decodeIfPresent(String.self, forKey: .musePermissionMode)
    copilotPermissionMode = try c.decodeIfPresent(String.self, forKey: .copilotPermissionMode)
    copilotContextTier = try c.decodeIfPresent(String.self, forKey: .copilotContextTier)
    copilotAutoTier = try c.decodeIfPresent(String.self, forKey: .copilotAutoTier)
    devinPermissionMode = try c.decodeIfPresent(String.self, forKey: .devinPermissionMode)
    // Distinguish `cursorModeId: null` (an intentional clear) from an absent
    // key. decodeIfPresent collapses both to nil, so gate on `contains`: a
    // present-but-null key means the host cleared the cursor mode.
    if c.contains(.cursorModeId) {
      cursorModeId = try c.decodeIfPresent(String.self, forKey: .cursorModeId)
      cursorModeIdWasCleared = cursorModeId == nil
    } else {
      cursorModeId = nil
      cursorModeIdWasCleared = false
    }
    cursorModeSnapshot = try c.decodeIfPresent(RemoteJSONValue.self, forKey: .cursorModeSnapshot)
    if c.contains(.acpConfigSnapshot) {
      acpConfigSnapshot = try c.decodeIfPresent(RemoteJSONValue.self, forKey: .acpConfigSnapshot)
      acpConfigSnapshotWasCleared = acpConfigSnapshot == nil
    } else {
      acpConfigSnapshot = nil
      acpConfigSnapshotWasCleared = false
    }
    // Same null-vs-absent distinction as cursorModeId: decodeIfPresent collapses
    // `cursorConfigValues: null` (an explicit clear) into absent, so gate on
    // `contains` to record the clear.
    if c.contains(.cursorConfigValues) {
      cursorConfigValues = try c.decodeIfPresent([String: RemoteJSONValue].self, forKey: .cursorConfigValues)
      cursorConfigValuesWasCleared = cursorConfigValues == nil
    } else {
      cursorConfigValues = nil
      cursorConfigValuesWasCleared = false
    }
    spawnKind = try c.decodeIfPresent(AgentChatSpawnKind.self, forKey: .spawnKind)
    if c.contains(.subagentTakeoverPromptShownAt) {
      subagentTakeoverPromptShownAt = try c.decodeIfPresent(String.self, forKey: .subagentTakeoverPromptShownAt)
      subagentTakeoverPromptShownAtWasCleared = subagentTakeoverPromptShownAt == nil
    } else {
      subagentTakeoverPromptShownAt = nil
      subagentTakeoverPromptShownAtWasCleared = false
    }
    if c.contains(.usageLimitResume) {
      usageLimitResume = try c.decodeIfPresent(AgentChatUsageLimitResume.self, forKey: .usageLimitResume)
      usageLimitResumeWasCleared = usageLimitResume == nil
    } else {
      usageLimitResume = nil
      usageLimitResumeWasCleared = false
    }
    provider = Self.nonEmpty(try c.decodeIfPresent(String.self, forKey: .provider))
    model = Self.nonEmpty(try c.decodeIfPresent(String.self, forKey: .model))
    if c.contains(.modelId) {
      modelId = Self.nonEmpty(try c.decodeIfPresent(String.self, forKey: .modelId))
      modelIdWasCleared = modelId == nil
    }
    if c.contains(.reasoningEffort) {
      reasoningEffort = Self.nonEmpty(try c.decodeIfPresent(String.self, forKey: .reasoningEffort))
      reasoningEffortWasCleared = reasoningEffort == nil
    }
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return value
  }

  /// The chat's model as the event named it. A host sends the model group
  /// only whole, so a lone effort or model id is read as no model change.
  var modelChange: AgentChatModelChange? {
    guard let provider, let model else { return nil }
    return AgentChatModelChange(
      provider: provider,
      model: model,
      modelId: modelId,
      modelIdWasCleared: modelIdWasCleared,
      reasoningEffort: reasoningEffort,
      reasoningEffortWasCleared: reasoningEffortWasCleared
    )
  }

  /// True when the event carries at least one mode field. A bare
  /// title/manuallyNamed update decodes to all-nil here and is skipped.
  var hasAnyField: Bool {
    permissionMode != nil
      || interactionMode != nil
      || claudePermissionMode != nil
      || codexApprovalPolicy != nil
      || codexSandbox != nil
      || codexConfigSource != nil
      || codexEffectiveCollaborationMode != nil
      || codexEffectiveCollaborationModeWasCleared
      || opencodePermissionMode != nil
      || droidPermissionMode != nil
      || musePermissionMode != nil
      || copilotPermissionMode != nil
      || copilotContextTier != nil
      || copilotAutoTier != nil
      || devinPermissionMode != nil
      || cursorModeId != nil
      || cursorModeIdWasCleared
      || cursorModeSnapshot != nil
      || cursorConfigValues != nil
      || cursorConfigValuesWasCleared
      || acpConfigSnapshot != nil
      || acpConfigSnapshotWasCleared
      || spawnKind != nil
      || subagentTakeoverPromptShownAt != nil
      || subagentTakeoverPromptShownAtWasCleared
      || usageLimitResume != nil
      || usageLimitResumeWasCleared
      || modelChange != nil
  }
}

/// A chat's model and effort from a live `session_meta_updated` (changed by a
/// person, an agent, the CLI or another window). `SyncService` keeps the last
/// one per chat with a stamp, so an open chat applies each change once and a
/// summary fetched after it wins (`reconcileChatSummaryModeFromCacheIfNeeded`).
struct AgentChatModelChange: Equatable {
  var provider: String
  var model: String
  var modelId: String?
  var modelIdWasCleared: Bool
  var reasoningEffort: String?
  var reasoningEffortWasCleared: Bool
  /// Set by `SyncService` when it keeps the change; 0 until then.
  var stamp: Int = 0
}

extension AgentChatSessionSummary {
  /// Overlay the non-nil mode fields from an incoming `session_meta_updated`
  /// event. Absent fields leave the current value intact so a partial update
  /// (a change touched only one mode) never clears the others.
  mutating func applyModeUpdate(_ update: AgentChatSessionMetaModeUpdate) {
    if let v = update.permissionMode { permissionMode = v }
    if let v = update.interactionMode { interactionMode = v }
    if let v = update.claudePermissionMode { claudePermissionMode = v }
    if let v = update.codexApprovalPolicy { codexApprovalPolicy = v }
    if let v = update.codexSandbox { codexSandbox = v }
    if let v = update.codexConfigSource { codexConfigSource = v }
    if let v = update.codexEffectiveCollaborationMode {
      codexEffectiveCollaborationMode = v
      codexEffectiveCollaborationModeWasCleared = false
    } else if update.codexEffectiveCollaborationModeWasCleared {
      codexEffectiveCollaborationMode = nil
      codexEffectiveCollaborationModeWasCleared = true
    }
    if let v = update.opencodePermissionMode { opencodePermissionMode = v }
    if let v = update.droidPermissionMode { droidPermissionMode = v }
    if let v = update.musePermissionMode { musePermissionMode = v }
    if let v = update.copilotPermissionMode { copilotPermissionMode = v }
    if let v = update.copilotContextTier { copilotContextTier = v }
    if let v = update.copilotAutoTier { copilotAutoTier = v }
    if let v = update.devinPermissionMode { devinPermissionMode = v }
    if let v = update.cursorModeId {
      cursorModeId = v
      cursorModeIdWasCleared = false
    } else if update.cursorModeIdWasCleared {
      // Explicit `cursorModeId: null` from the host — drop the mode rather than
      // leaving the stale one in place.
      cursorModeId = nil
      cursorModeIdWasCleared = true
    }
    if let v = update.cursorModeSnapshot { cursorModeSnapshot = v }
    if let v = update.acpConfigSnapshot {
      acpConfigSnapshot = v
      acpConfigSnapshotWasCleared = false
    } else if update.acpConfigSnapshotWasCleared {
      acpConfigSnapshot = nil
      acpConfigSnapshotWasCleared = true
    }
    if let v = update.cursorConfigValues {
      cursorConfigValues = v
    } else if update.cursorConfigValuesWasCleared {
      // Explicit `cursorConfigValues: null` from the host — drop the config
      // rather than leaving the stale values in place.
      cursorConfigValues = nil
    }
    if let v = update.spawnKind { spawnKind = v }
    if let v = update.subagentTakeoverPromptShownAt {
      subagentTakeoverPromptShownAt = v
    } else if update.subagentTakeoverPromptShownAtWasCleared {
      subagentTakeoverPromptShownAt = nil
    }
    // The resume row is a lifecycle, not a preference: an explicit null means
    // the limit lifted and the pill must disappear, so the clear is applied
    // rather than skipped.
    if let v = update.usageLimitResume {
      usageLimitResume = v
      // A live row is proof enough that the host speaks the structured field,
      // and it outranks the mirror on its own — drop the marker so a later
      // legitimate old-host fallback is never suppressed by stale state.
      usageLimitResumeWasCleared = false
    } else if update.usageLimitResumeWasCleared {
      usageLimitResume = nil
      // Record the clear: `usageLimitParkedUntil` on this summary is a stale
      // mirror the event did not touch, and the render model must not fall back
      // onto it now that the host has said the limit lifted.
      usageLimitResumeWasCleared = true
    }
    if let change = update.modelChange { applyModelChange(change) }
  }

  /// The chat's model and effort as a live `session_meta_updated` named them.
  /// An explicit null id or effort is applied (no id; the model's default).
  mutating func applyModelChange(_ change: AgentChatModelChange) {
    provider = change.provider
    model = change.model
    if change.modelId != nil || change.modelIdWasCleared { modelId = change.modelId }
    if change.reasoningEffort != nil || change.reasoningEffortWasCleared { reasoningEffort = change.reasoningEffort }
  }

  /// Overlay the mode fields from another summary (used to fold a cache-side
  /// mode patch into an open view's live summary on a chat-event revision bump).
  ///
  /// The permission/interaction string fields copy only when non-nil: the host
  /// never null-clears them, and a partial refresh summary that omits one must
  /// not blank the live value.
  ///
  /// Cursor mode copies when present; an explicit nil is applied only when
  /// `cursorModeIdWasCleared` travels with it. The marker keeps Swift's
  /// Optional decoder from conflating an explicit clear with an omitted field.
  /// A later non-null mode resets the marker, so a restored host mode cannot be
  /// re-cleared by stale state.
  mutating func mergeModeFields(from other: AgentChatSessionSummary) {
    if let v = other.permissionMode { permissionMode = v }
    if let v = other.interactionMode { interactionMode = v }
    if let v = other.claudePermissionMode { claudePermissionMode = v }
    if let v = other.codexApprovalPolicy { codexApprovalPolicy = v }
    if let v = other.codexSandbox { codexSandbox = v }
    if let v = other.codexConfigSource { codexConfigSource = v }
    if other.codexEffectiveCollaborationModeWasCleared == true {
      codexEffectiveCollaborationMode = nil
      codexEffectiveCollaborationModeWasCleared = true
    } else if let v = other.codexEffectiveCollaborationMode {
      codexEffectiveCollaborationMode = v
      codexEffectiveCollaborationModeWasCleared = false
    }
    if let v = other.opencodePermissionMode { opencodePermissionMode = v }
    if let v = other.droidPermissionMode { droidPermissionMode = v }
    if let v = other.musePermissionMode { musePermissionMode = v }
    if let v = other.copilotPermissionMode { copilotPermissionMode = v }
    if let v = other.copilotContextTier { copilotContextTier = v }
    if let v = other.copilotAutoTier { copilotAutoTier = v }
    if let v = other.devinPermissionMode { devinPermissionMode = v }
    if other.cursorModeIdWasCleared == true {
      cursorModeId = nil
      cursorModeIdWasCleared = true
    } else if let v = other.cursorModeId {
      cursorModeId = v
      cursorModeIdWasCleared = false
    }
    if let v = other.cursorModeSnapshot { cursorModeSnapshot = v }
    cursorConfigValues = other.cursorConfigValues
    if other.acpConfigSnapshotWasCleared == true {
      acpConfigSnapshot = nil
      acpConfigSnapshotWasCleared = true
    } else if let v = other.acpConfigSnapshot {
      acpConfigSnapshot = v
      acpConfigSnapshotWasCleared = false
    }
    if let v = other.spawnKind { spawnKind = v }
    if let v = other.subagentTakeoverPromptShownAt { subagentTakeoverPromptShownAt = v }
    // Mirrored unconditionally, nil included: the cache is authoritative for the
    // resume lifecycle, and a lifted limit must clear the live view's pill.
    usageLimitResume = other.usageLimitResume
    if other.usageLimitResume != nil {
      usageLimitResumeWasCleared = false
    } else if let cleared = other.usageLimitResumeWasCleared {
      // The clear marker travels with the cleared row. Without it the merged
      // live summary looks like an old-host summary again and the deprecated
      // `usageLimitParkedUntil` mirror resurrects the pill the cache just
      // retired. A cache with no marker leaves the live value alone.
      usageLimitResumeWasCleared = cleared
    }
  }
}

// MARK: - CTO Models (sync wire types)
//
// Field names mirror the desktop canonical types defined in
// apps/desktop/src/shared/types/{cto,linearSync}.ts. All status-ish fields come
// through as plain `String` so unknown server values don't break decoding.

// MARK: CTO identity

struct CtoModelPreferences: Codable, Hashable {
  var provider: String
  var model: String
  var reasoningEffort: String?
  /// The exact catalog id (`anthropic/claude-sonnet-5`). Older hosts and the
  /// first-pick patch omit it; the host resolves it from the registry.
  var modelId: String? = nil
  /// Which signed-in account runs it (Claude and Codex only). Absent is the
  /// machine's default account; a patch without it keeps the stored one.
  var instanceId: String? = nil
}

/// Mirrors desktop `CtoAvatarLook`: how the CTO looks. Every field decodes
/// tolerantly (a value this build does not know falls back to the default),
/// so a newer desktop's shape or eyes never breaks the identity decode.
struct CtoAvatarLook: Codable, Hashable {
  var shape: String
  var color: String
  var eyes: String
  var energy: String

  static let `default` = CtoAvatarLook(shape: "pebble", color: "#7C9CFF", eyes: "caret", energy: "lively")

  init(shape: String, color: String, eyes: String, energy: String) {
    self.shape = shape
    self.color = color
    self.eyes = eyes
    self.energy = energy
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func str(_ key: CodingKeys) -> String? { (try? c.decodeIfPresent(String.self, forKey: key)).flatMap { $0 } }
    shape = str(.shape) ?? Self.default.shape
    color = str(.color) ?? Self.default.color
    eyes = str(.eyes) ?? Self.default.eyes
    energy = str(.energy) ?? Self.default.energy
  }
}

/// Mirrors desktop `CtoOnboardingState`. There is no iOS setup flow any more,
/// but the host keeps its own non-user markers in `completedSteps` (e.g.
/// `"intro"`, recording that the CTO's opening turn was already sent, and
/// `"memory_gardener"`). `cto.updateIdentity` replaces `onboardingState`
/// wholesale, so the phone has to round-trip whatever the host sent rather
/// than drop it. The old `dismissedAt` / `completedAt` went with their last
/// writer on the host.
struct CtoOnboardingState: Codable, Hashable {
  var completedSteps: [String]
}

/// Mirrors desktop `CtoIdentity`. The server has no top-level `id`; we
/// derive one from `name` for SwiftUI Identifiable semantics.
struct CtoIdentity: Codable, Hashable, Identifiable {
  var id: String { name }
  var name: String
  var version: Int?
  var persona: String?
  var systemPromptExtension: String?
  var onboardingState: CtoOnboardingState?
  /// Null until a model the CTO can steer live has been picked. The host
  /// normalizes a preference on any other provider back to null, so this is a
  /// real state on a healthy install, not just a decoding tolerance.
  var modelPreferences: CtoModelPreferences?
  /// How the CTO looks. Absent means the default look.
  var avatar: CtoAvatarLook? = nil
  /// "focused" | "friendly" | "playful". Absent means focused.
  var personality: String? = nil
  /// The person's IANA time zone. Routines run on it, so they keep their hour
  /// when the CTO lives on a computer in another zone. Older hosts omit it.
  var timeZone: String? = nil
  var updatedAt: String?

  /// Flat accessor used by UI code.
  var provider: String? { modelPreferences?.provider }
  /// Flat accessor used by UI code.
  var model: String? { modelPreferences?.model }
  /// Flat accessor used by UI code.
  var reasoningEffort: String? { modelPreferences?.reasoningEffort }

  /// True while no model has been picked — the CTO surface shows its picker
  /// instead of the thread.
  var needsModelPick: Bool { modelPreferences == nil }
}

/// Patch sent to `cto.updateIdentity`. Nested `modelPreferences` so the
/// desktop can merge cleanly.
struct CtoIdentityPatch: Codable, Hashable {
  var name: String?
  var systemPromptExtension: String?
  var onboardingState: CtoOnboardingState?
  var modelPreferences: CtoModelPreferences?
  var avatar: CtoAvatarLook?
  var personality: String?
  var timeZone: String? = nil
}

/// Mirrors desktop `CtoSessionLogEntry`.
struct CtoRecentSession: Codable, Hashable, Identifiable {
  var id: String
  var sessionId: String
  var summary: String
  var startedAt: String
  var endedAt: String?
  var provider: String?
  var modelId: String?
  var capabilityMode: String?
  /// Optional: hosts released before the count shipped omit it, and so does any
  /// session whose transcript could not be read.
  var turnCount: Int?
  var createdAt: String?
}

/// Mirrors desktop `CtoSnapshot`.
struct CtoSnapshot: Codable, Hashable {
  var identity: CtoIdentity
  var recentSessions: [CtoRecentSession]?
}

/// Returned by the `cto.getAttention` sync command: whether the CTO thread is
/// blocked on the user.
///
/// The phone cannot derive this from its chat roster — the CTO chat is
/// deliberately excluded from every session list — so it has to ask. `since` is
/// optional because the host sends JSON `null` when nothing is waiting.
struct CtoAttention: Codable, Hashable {
  enum Status: String, Codable {
    case idle
    case awaitingInput = "awaiting-input"
    case unknown
  }

  /// Optional for compatibility with hosts released before the explicit
  /// unknown state. A missing status is inferred from `awaitingInput`.
  var status: Status?
  var awaitingInput: Bool
  var since: String?

  var effectiveStatus: Status {
    status ?? (awaitingInput ? .awaitingInput : .idle)
  }

  var isAwaitingInput: Bool {
    effectiveStatus == .awaitingInput
  }

  /// Applies a successful host probe without letting an indeterminate result
  /// erase the last known badge state.
  func updating(with probe: CtoAttention) -> CtoAttention {
    probe.effectiveStatus == .unknown ? self : probe
  }

  static let idle = CtoAttention(status: .idle, awaitingInput: false, since: nil)
}

/// One chat the CTO started that needs the person, with the CTO's one line
/// saying what to do ("Approve the merge of PR #12"). From `cto.getNeeds`.
struct CtoNeed: Decodable, Hashable, Identifiable {
  var childSessionId: String
  var childTitle: String
  var laneId: String?
  var line: String
  var setAt: String
  /// The account machine key of the machine the chat runs on, when it is not
  /// the CTO's home (a chat the CTO started there). Nil from older hosts.
  var machineId: String?
  /// That machine's name, when the CTO knew it.
  var machineName: String?

  var id: String { childSessionId }

  init(childSessionId: String, childTitle: String, laneId: String?, line: String, setAt: String, machineId: String? = nil, machineName: String? = nil) {
    self.childSessionId = childSessionId
    self.childTitle = childTitle
    self.laneId = laneId
    self.line = line
    self.setAt = setAt
    self.machineId = machineId
    self.machineName = machineName
  }

  private enum CodingKeys: String, CodingKey { case childSessionId, childTitle, laneId, line, setAt, machine }
  private enum MachineKeys: String, CodingKey { case id, name }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    childSessionId = try container.decode(String.self, forKey: .childSessionId)
    childTitle = (try? container.decodeIfPresent(String.self, forKey: .childTitle)) ?? ""
    laneId = (try? container.decodeIfPresent(String.self, forKey: .laneId)) ?? nil
    line = (try? container.decodeIfPresent(String.self, forKey: .line)) ?? ""
    setAt = (try? container.decodeIfPresent(String.self, forKey: .setAt)) ?? ""
    // Absent or null from an older host, or for a chat on the CTO's own machine.
    let machine = try? container.nestedContainer(keyedBy: MachineKeys.self, forKey: .machine)
    let id = (try? machine?.decodeIfPresent(String.self, forKey: .id))?.trimmingCharacters(in: .whitespacesAndNewlines)
    machineId = (id?.isEmpty ?? true) ? nil : id
    machineName = machineId == nil ? nil : ((try? machine?.decodeIfPresent(String.self, forKey: .name)) ?? nil)
  }
}

/// Returned by `cto.getNeeds`: the CTO's children waiting on the person,
/// oldest first. The host drops an entry once that child moves.
struct CtoNeedsSnapshot: Decodable, Hashable {
  var needs: [CtoNeed]

  private enum CodingKeys: String, CodingKey { case needs }

  init(needs: [CtoNeed]) { self.needs = needs }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let raw = (try? container.decodeIfPresent([CtoNeed].self, forKey: .needs)) ?? nil
    needs = (raw ?? []).filter { !$0.childSessionId.isEmpty && !$0.line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  }
}

/// One item of the CTO's open work (desktop `CtoOpenWorkItem`).
struct CtoOpenWorkItem: Codable, Hashable, Identifiable {
  var id: String
  /// The whole item; with a `title`, the detail under it.
  var text: String
  var createdAt: String?
  var doneAt: String?
  var addedBy: String?
  /// A short name for the row. Absent on older items.
  var title: String? = nil
  /// "user" (waiting on the person) or "cto" (the CTO is tracking it). Absent reads as "cto".
  var owner: String? = nil
  /// The chat or PR it is about; it closes itself when that finishes.
  var link: CtoOpenWorkLink? = nil
  /// How it ended ("Merged", "Done: <status line>").
  var outcome: String? = nil
  /// "auto" when its link closed it.
  var closedBy: String? = nil

  var isDone: Bool { !(doneAt ?? "").isEmpty }
  var waitsOnPerson: Bool { owner == "user" }
  /// The row's first line: the title, else the whole text.
  var displayTitle: String {
    let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? text : trimmed
  }
  /// The line under the title, when there is a title.
  var detail: String? { displayTitle == text ? nil : text }
}

/// What an open-work item is linked to (desktop `CtoOpenWorkLink`).
struct CtoOpenWorkLink: Codable, Hashable {
  var kind: String
  var sessionId: String? = nil
  var machineId: String? = nil
  var number: Int? = nil

  /// "#2641", "Chat", or "Chat on another machine".
  var label: String {
    if kind == "pr", let number { return "#\(number)" }
    return (machineId ?? "").isEmpty ? "Chat" : "Chat on another machine"
  }
}

/// Returned by `cto.getMemory`, `cto.updateNotes` and `cto.updateOpenWork`
/// (desktop `CtoMemorySnapshot`): the project notes, the notes about the
/// person, their hashes for conflict-safe writes, and the open work. Every
/// key but `memory` is v2 and optional, so an older host still decodes; the
/// v1-only keys it may still send are ignored.
struct CtoMemory: Codable, Hashable {
  var memory: String
  var memoryBytes: Int?
  var memoryLimitBytes: Int?
  var userNotes: String?
  var userNotesBytes: Int?
  var userNotesLimitBytes: Int?
  var memoryHash: String?
  var userNotesHash: String?
  /// `.ade/cto/RULES.md`: standing rules the person and the CTO both edit.
  var rules: String?
  var rulesBytes: Int?
  var rulesLimitBytes: Int?
  var rulesHash: String?
  /// The CTO's skills, one how-to per kind of task, by name.
  var skills: [CtoSkillSummary]?
  var openWork: [CtoOpenWorkItem]?
  /// True when a notes write over the cap moves the coldest notes to the
  /// archive instead of being refused. Nil from an older host: keep the block.
  var notesOverflowArchives: Bool?
  var updatedAt: String?

  init(
    memory: String = "",
    memoryBytes: Int? = nil,
    memoryLimitBytes: Int? = nil,
    userNotes: String? = nil,
    userNotesBytes: Int? = nil,
    userNotesLimitBytes: Int? = nil,
    memoryHash: String? = nil,
    userNotesHash: String? = nil,
    rules: String? = nil,
    rulesBytes: Int? = nil,
    rulesLimitBytes: Int? = nil,
    rulesHash: String? = nil,
    skills: [CtoSkillSummary]? = nil,
    openWork: [CtoOpenWorkItem]? = nil,
    notesOverflowArchives: Bool? = nil,
    updatedAt: String? = nil
  ) {
    self.memory = memory
    self.memoryBytes = memoryBytes
    self.memoryLimitBytes = memoryLimitBytes
    self.userNotes = userNotes
    self.userNotesBytes = userNotesBytes
    self.userNotesLimitBytes = userNotesLimitBytes
    self.memoryHash = memoryHash
    self.userNotesHash = userNotesHash
    self.rules = rules
    self.rulesBytes = rulesBytes
    self.rulesLimitBytes = rulesLimitBytes
    self.rulesHash = rulesHash
    self.skills = skills
    self.openWork = openWork
    self.notesOverflowArchives = notesOverflowArchives
    self.updatedAt = updatedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func str(_ key: CodingKeys) -> String? {
      (try? c.decodeIfPresent(String.self, forKey: key)).flatMap { $0 }
    }
    func int(_ key: CodingKeys) -> Int? {
      (try? c.decodeIfPresent(Int.self, forKey: key)).flatMap { $0 }
    }
    memory = str(.memory) ?? ""
    memoryBytes = int(.memoryBytes)
    memoryLimitBytes = int(.memoryLimitBytes)
    userNotes = str(.userNotes)
    userNotesBytes = int(.userNotesBytes)
    userNotesLimitBytes = int(.userNotesLimitBytes)
    memoryHash = str(.memoryHash)
    userNotesHash = str(.userNotesHash)
    rules = str(.rules)
    rulesBytes = int(.rulesBytes)
    rulesLimitBytes = int(.rulesLimitBytes)
    rulesHash = str(.rulesHash)
    // One unreadable skill row drops only itself.
    skills = (try? c.decodeIfPresent([CtoSkillSummaryLossy].self, forKey: .skills))
      .flatMap { $0 }?
      .compactMap(\.value)
    openWork = (try? c.decodeIfPresent([CtoOpenWorkItem].self, forKey: .openWork)).flatMap { $0 }
    notesOverflowArchives = (try? c.decodeIfPresent(Bool.self, forKey: .notesOverflowArchives)).flatMap { $0 }
    updatedAt = str(.updatedAt)
  }

  /// The project notes, one per line, without list markers.
  var noteLines: [String] { ctoNoteLines(memory) }

  /// True when the host returned no notes, rules, skills or open work yet.
  var isEmpty: Bool {
    memory.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && (userNotes ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && (rules ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && (skills ?? []).isEmpty
      && (openWork ?? []).isEmpty
  }
}

private struct CtoSkillSummaryLossy: Decodable {
  var value: CtoSkillSummary?
  init(from decoder: Decoder) throws { value = try? CtoSkillSummary(from: decoder) }
}

/// Notes text as lines: list markers dropped, blanks skipped, and headings,
/// rules and code fences left out (they are structure, not notes).
func ctoNoteLines(_ text: String?) -> [String] {
  (text ?? "")
    .split(whereSeparator: \.isNewline)
    .compactMap { line -> String? in
      var value = line.trimmingCharacters(in: .whitespaces)
      if ["#", "```", "---", "***"].contains(where: { value.hasPrefix($0) }) { return nil }
      if value.hasPrefix("- ") || value.hasPrefix("* ") { value = String(value.dropFirst(2)) }
      return value.trimmingCharacters(in: .whitespaces)
    }
    .filter { !$0.isEmpty }
}

/// One row of the CTO's archive (desktop `CtoArchiveEntry`): a note that left
/// the notes, a fact or decision from a past turn, a read discovery, or a
/// story version. Every key but `id`, `kind` and `text` is optional.
struct CtoArchiveEntry: Codable, Hashable, Identifiable {
  var id: Int
  /// note, fact, decision, discovery or story.
  var kind: String
  var scope: String?
  var text: String
  var truncated: Bool?
  var reason: String?
  var sourceAt: String?
  var sourceLabel: String?
  var sourceSessionId: String?
  var archivedAt: String?

  var isStory: Bool { kind == "story" }

  var kindLabel: String {
    switch kind {
    case "note": return "Note"
    case "decision": return "Decision"
    case "discovery": return "Discovery"
    case "story": return "Story version"
    default: return "Fact"
    }
  }

  /// "Project · Moved out when notes filled up", "Person", "Tool result (createChat)".
  var sourceLine: String {
    if kind == "note" {
      let place = scope == "user" ? "About you" : "Project"
      switch reason {
      case "cold": return "\(place) · Moved out when notes filled up"
      case "replaced": return "\(place) · Replaced"
      case "forgotten": return "\(place) · Forgotten"
      default: return place
      }
    }
    return sourceLabel ?? ""
  }
}

/// Returned by `cto.searchMemoryArchive` (desktop `CtoArchivePage`).
struct CtoArchivePage: Codable, Hashable {
  var available: Bool
  var mode: String?
  var entries: [CtoArchiveEntry]
  var nextBefore: Int?
  var counts: [String: Int]?

  init(available: Bool = true, mode: String? = nil, entries: [CtoArchiveEntry] = [], nextBefore: Int? = nil, counts: [String: Int]? = nil) {
    self.available = available
    self.mode = mode
    self.entries = entries
    self.nextBefore = nextBefore
    self.counts = counts
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    available = (try? c.decodeIfPresent(Bool.self, forKey: .available)).flatMap { $0 } ?? true
    mode = (try? c.decodeIfPresent(String.self, forKey: .mode)).flatMap { $0 }
    entries = (try? c.decodeIfPresent([CtoArchiveEntry].self, forKey: .entries)).flatMap { $0 } ?? []
    nextBefore = (try? c.decodeIfPresent(Int.self, forKey: .nextBefore)).flatMap { $0 }
    counts = (try? c.decodeIfPresent([String: Int].self, forKey: .counts)).flatMap { $0 }
  }
}

/// The start of the error a notes write gets when the file changed since the
/// editor loaded it (desktop `CTO_NOTES_CHANGED_ERROR`).
let ctoNotesChangedError = "Notes changed since you opened them."

/// Hard cap on `.ade/cto/RULES.md` (desktop `CTO_RULES_MAX_BYTES`).
let ctoRulesMaxBytes = 4096
/// One SKILL.md, frontmatter included (desktop `CTO_SKILL_MAX_BYTES`).
let ctoSkillMaxBytes = 8192
/// Skills the CTO keeps at once (desktop `CTO_SKILLS_MAX`).
let ctoSkillsMax = 40

/// One skill as the memory snapshot lists it (desktop `CtoSkillSummary`).
struct CtoSkillSummary: Codable, Hashable, Identifiable {
  var name: String
  var description: String
  var bytes: Int?
  var updatedAt: String?

  var id: String { name }

  init(name: String, description: String, bytes: Int? = nil, updatedAt: String? = nil) {
    self.name = name
    self.description = description
    self.bytes = bytes
    self.updatedAt = updatedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    description = (try? c.decodeIfPresent(String.self, forKey: .description)).flatMap { $0 } ?? ""
    bytes = (try? c.decodeIfPresent(Int.self, forKey: .bytes)).flatMap { $0 }
    updatedAt = (try? c.decodeIfPresent(String.self, forKey: .updatedAt)).flatMap { $0 }
  }
}

/// One whole skill, as `cto.getSkill` answers it (desktop `CtoSkillFile`).
/// `cto.writeSkill`'s answer: the memory, plus the skill exactly as it was
/// written (an older host sends no `skill`).
struct CtoSkillWrite: Decodable {
  let memory: CtoMemory
  let skill: CtoSkillFile?

  private enum CodingKeys: String, CodingKey { case skill }

  init(from decoder: Decoder) throws {
    memory = try CtoMemory(from: decoder)
    skill = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent(CtoSkillFile.self, forKey: .skill)
  }
}

struct CtoSkillFile: Decodable, Hashable {
  var name: String
  var description: String
  /// The whole SKILL.md: frontmatter and the how-to.
  var text: String
  /// sha256 (hex) of `text`; sent back as `baseHash` on a write.
  var hash: String?

  init(name: String, description: String, text: String, hash: String?) {
    self.name = name
    self.description = description
    self.text = text
    self.hash = hash
  }

  private enum CodingKeys: String, CodingKey { case name, description, text, hash }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    description = (try? c.decodeIfPresent(String.self, forKey: .description)).flatMap { $0 } ?? ""
    text = (try? c.decodeIfPresent(String.self, forKey: .text)).flatMap { $0 } ?? ""
    hash = (try? c.decodeIfPresent(String.self, forKey: .hash)).flatMap { $0 }
  }
}

/// What `cto.undoLearned` answers (desktop `CtoUndoLearnedResult`).
struct CtoUndoLearnedResult: Decodable, Hashable {
  var undone: Bool
  var note: String?

  init(undone: Bool, note: String? = nil) {
    self.undone = undone
    self.note = note
  }

  private enum CodingKeys: String, CodingKey { case undone, note }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    undone = (try? c.decodeIfPresent(Bool.self, forKey: .undone)).flatMap { $0 } ?? false
    note = (try? c.decodeIfPresent(String.self, forKey: .note)).flatMap { $0 }
  }
}

/// Where a lesson went (desktop `CtoLearnedArea`).
enum CtoLearnedArea: String, Hashable {
  case rules
  case skill
  case projectNotes = "project_notes"
  case userNotes = "user_notes"

  /// The row's word (desktop `CTO_LEARNED_AREA_LABEL`).
  var label: String {
    switch self {
    case .rules: return "Rule"
    case .skill: return "Skill"
    case .projectNotes: return "Note"
    case .userNotes: return "About you"
    }
  }
}

enum CtoLearnedOp: String, Hashable { case added, changed, removed }

/// One change a CTO turn made to what it keeps (desktop `CtoLearnedChange`).
struct CtoLearnedChange: Hashable, Identifiable {
  var id: String
  var area: CtoLearnedArea
  var op: CtoLearnedOp
  /// The rule or note line as it is now (removed: as it was); a skill's name.
  var text: String
  /// A `changed` rule or note: the line it replaced.
  var previous: String? = nil
  /// A skill: its one-line description.
  var detail: String? = nil
  var undone: Bool = false

  init(id: String, area: CtoLearnedArea, op: CtoLearnedOp, text: String, previous: String? = nil, detail: String? = nil, undone: Bool = false) {
    self.id = id
    self.area = area
    self.op = op
    self.text = text
    self.previous = previous
    self.detail = detail
    self.undone = undone
  }

  /// A change from its JSON object, or nil when this build can't read it (an
  /// unknown area or op, a missing id or text). Desktop `isCtoLearnedChange`.
  init?(json: [String: Any]) {
    guard let id = json["id"] as? String,
          let text = json["text"] as? String,
          let area = (json["area"] as? String).flatMap(CtoLearnedArea.init(rawValue:)),
          let op = (json["op"] as? String).flatMap(CtoLearnedOp.init(rawValue:)) else {
      return nil
    }
    self.init(
      id: id,
      area: area,
      op: op,
      text: text,
      previous: (json["previous"] as? String).flatMap { $0.isEmpty ? nil : $0 },
      detail: (json["detail"] as? String).flatMap { $0.isEmpty ? nil : $0 },
      undone: json["undone"] as? Bool == true
    )
  }
}

/// Decodes one `cto_learned` change, or nil when this build can't read it.
struct CtoLearnedChangeLossy: Decodable {
  var value: CtoLearnedChange?

  private enum CodingKeys: String, CodingKey { case id, area, op, text, previous, detail, undone }

  init(from decoder: Decoder) throws {
    guard let c = try? decoder.container(keyedBy: CodingKeys.self),
          let id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? nil,
          let text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? nil,
          let area = ((try? c.decodeIfPresent(String.self, forKey: .area)) ?? nil).flatMap(CtoLearnedArea.init(rawValue:)),
          let op = ((try? c.decodeIfPresent(String.self, forKey: .op)) ?? nil).flatMap(CtoLearnedOp.init(rawValue:)) else {
      value = nil
      return
    }
    func optional(_ key: CodingKeys) -> String? {
      ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
    }
    value = CtoLearnedChange(
      id: id,
      area: area,
      op: op,
      text: text,
      previous: optional(.previous),
      detail: optional(.detail),
      undone: ((try? c.decodeIfPresent(Bool.self, forKey: .undone)) ?? nil) == true
    )
  }
}

/// What `cto.refreshContext` did. A busy CTO is refreshed when its turn ends.
struct CtoRefreshContextResult: Codable, Hashable {
  var refreshed: Bool
  var reason: String?
}

/// What `chat.runScheduledWorkNow` answered. Not fired (the chat is busy, the
/// row is gone) is an answer, not a throw.
struct AgentChatRunScheduledWorkNowResult: Codable, Hashable {
  var fired: Bool?
  var reason: String?
}

// MARK: Linear sync

/// Mirrors desktop `LinearConnectionStatus` (as returned by
/// `cto.getLinearConnectionStatus`).
struct LinearConnectionStatus: Codable, Hashable {
  var tokenStored: Bool?
  var connected: Bool
  var viewerId: String?
  var viewerName: String?
  var organizationId: String?
  var organizationName: String?
  var organizationUrlKey: String?
  var organizationLogoUrl: String?
  var projectCount: Int?
  var projectPreview: [String]?
  var checkedAt: String?
  var message: String?
  var authMode: String?
  var oauthAvailable: Bool?
  var tokenExpiresAt: String?

  /// Convenience for the connection strip header.
  var lastSyncAt: String? { checkedAt }
}

struct LinearCatalogProject: Codable, Hashable, Identifiable {
  var id: String
  var name: String
  var slug: String?
  var key: String?
  var description: String?
  var url: String?
  var icon: String?
  var color: String?
}

struct LinearCatalogUser: Codable, Hashable, Identifiable {
  var id: String
  var name: String?
  var displayName: String?
  var email: String?
  var avatarUrl: String?
}

struct LinearCatalogState: Codable, Hashable, Identifiable {
  var id: String
  var name: String
  var type: String?
  var teamId: String?
  var teamKey: String?
}

struct LinearIssuePickerData: Codable, Hashable {
  var projects: [LinearCatalogProject]
  var users: [LinearCatalogUser]
  var states: [LinearCatalogState]
}

struct LinearQuickViewOrganization: Codable, Hashable {
  var id: String
  var name: String
  var urlKey: String?
  var logoUrl: String?
  var gitBranchFormat: String?
  var createdIssueCount: Int?
  var roadmapEnabled: Bool?
  var customersEnabled: Bool?
  var releasesEnabled: Bool?
}

struct LinearQuickViewViewer: Codable, Hashable {
  var id: String
  var name: String
  var displayName: String
  var email: String?
  var avatarUrl: String?
  var admin: Bool?
  var guest: Bool?
  var url: String?
}

struct LinearQuickViewProject: Codable, Hashable, Identifiable {
  var id: String
  var name: String
  var slug: String
  var teamName: String
  var teamKey: String?
  var url: String?
  var color: String?
  var icon: String?
  var description: String?
  var statusName: String?
  var statusType: String?
  var health: String?
  var progress: Double?
  var scope: Double?
  var priority: Int?
  var priorityLabel: String?
  var issueCount: Int?
  var completedIssueCount: Int?
  var startDate: String?
  var targetDate: String?
  var leadName: String?
  var teamKeys: [String]
}

struct LinearQuickViewTeam: Codable, Hashable, Identifiable {
  var id: String
  var key: String
  var name: String
  var displayName: String
  var color: String?
  var issueCount: Int?
  var cyclesEnabled: Bool?
  var `private`: Bool?
}

struct LinearQuickViewSdk: Codable, Hashable {
  var packageName: String
  var surfaces: [String]
}

struct LinearQuickView: Codable, Hashable {
  var connection: LinearConnectionStatus
  var organization: LinearQuickViewOrganization?
  var viewer: LinearQuickViewViewer?
  var projects: [LinearQuickViewProject]
  var teams: [LinearQuickViewTeam]
  var assignedIssues: [NormalizedLinearIssue]
  var recentIssues: [NormalizedLinearIssue]
  var fetchedAt: String
  var sdk: LinearQuickViewSdk?
}

struct NormalizedLinearIssueChild: Codable, Hashable, Identifiable {
  var id: String
  var identifier: String
  var title: String
  var stateId: String?
  var stateName: String?
  var stateType: String?
}

struct NormalizedLinearIssue: Codable, Hashable, Identifiable {
  var id: String
  var identifier: String
  var title: String
  var description: String?
  var url: String?
  var projectId: String?
  var projectSlug: String?
  var projectName: String?
  var teamId: String?
  var teamKey: String?
  var teamName: String?
  var stateId: String?
  var stateName: String?
  var stateType: String?
  var previousStateId: String?
  var previousStateName: String?
  var previousStateType: String?
  var priority: Int?
  var priorityLabel: String?
  var labels: [String]?
  var metadataTags: [String]?
  var assigneeId: String?
  var assigneeName: String?
  var ownerId: String?
  var creatorId: String?
  var creatorName: String?
  var blockerIssueIds: [String]?
  var hasOpenBlockers: Bool?
  var dueDate: String?
  var estimate: Double?
  var archivedAt: String?
  var completedAt: String?
  var canceledAt: String?
  var startedAt: String?
  var createdAt: String?
  var updatedAt: String?
  var childIssues: [NormalizedLinearIssueChild]?
  /// Linear's suggested git branch (`issue.branchName`, from the workspace
  /// branch format). Older brains omit it.
  var branchName: String?
  var parentIssue: NormalizedLinearIssueChild?
  /// Open or closed issues this one is blocked by (inverse `blocks` relations).
  var blockedByIssues: [NormalizedLinearIssueChild]?
  var blockingIssues: [NormalizedLinearIssueChild]?
  var relatedIssues: [NormalizedLinearIssueChild]?
  // Newer brains send these; every one is optional so an older brain's
  // answer still decodes. Keep them last: callers use the memberwise init.
  /// Linear's issue number within its team (`issue.number`).
  var number: Int?
  /// Pull requests Linear has linked to the issue (attachments that are PRs).
  var pullRequests: [LinearIssuePullRequest]?
  var projectMilestoneId: String?
  var projectMilestoneName: String?
  /// The agent the issue is delegated to (Linear `issue.delegate`).
  var delegateId: String?
  var delegateName: String?
  var delegateAvatarUrl: String?
  /// Linear's manual order within a group; lower sits higher.
  var sortOrder: Double?
  /// Manual order among the parent's sub-issues.
  var subIssueSortOrder: Double?
  var labelColors: [LinearIssueLabelColor]?
  var cycleId: String?
  var cycleName: String?
  var assigneeAvatarUrl: String?
}

/// A pull request linked to a Linear issue. Every field is optional so one odd
/// attachment never fails the whole issue list.
struct LinearIssuePullRequest: Codable, Hashable {
  var url: String?
  var number: Int?
  var title: String?
  var status: LinearPullRequestStatus?
  /// "owner/name".
  var repo: String?
  var branch: String?
  var linkKind: String?
  var updatedAt: String?
}

/// A linked pull request's state. Unknown words read as `.unknown`, so a new
/// state from a newer brain never fails the issue list.
enum LinearPullRequestStatus: String, CaseIterable, Codable, Hashable {
  case open, draft, merged, closed, unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = LinearPullRequestStatus(rawValue: raw.lowercased()) ?? .unknown
  }
}

struct LinearIssueLabelColor: Codable, Hashable {
  var id: String?
  var name: String?
  var color: String?
}

// MARK: Linear display preferences (Linear's own `ViewPreferencesValues`)

/// How the issue list is grouped. Unknown values read as `.workflowState`.
enum LinearIssueGrouping: String, CaseIterable, Codable, Hashable {
  case workflowState, assignee, project, priority, cycle, label, projectMilestone, team, none

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = LinearIssueGrouping(rawValue: raw) ?? .workflowState
  }
}

/// How issues are ordered inside a group. Unknown values read as `.manual`.
enum LinearIssueOrdering: String, CaseIterable, Codable, Hashable {
  case manual, priority, updatedAt, createdAt, dueDate, estimate, title

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = LinearIssueOrdering(rawValue: raw) ?? .manual
  }
}

/// Sub-issues under their parent (`showAll`, `showMatching`) or a flat list.
enum LinearIssueNesting: String, CaseIterable, Codable, Hashable {
  case none, showAll, showMatching

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = LinearIssueNesting(rawValue: raw) ?? .showAll
  }

  var nests: Bool { self != .none }
}

/// Which fields a row shows. Missing keys read as Linear's defaults.
struct LinearIssueDisplayFields: Codable, Hashable {
  var id: Bool?
  var status: Bool?
  var priority: Bool?
  var assignee: Bool?
  var labels: Bool?
  var project: Bool?
  var cycle: Bool?
  var milestone: Bool?
  var estimate: Bool?
  var dueDate: Bool?
  var pullRequests: Bool?
  var createdAt: Bool?
  var updatedAt: Bool?
  var adeStatus: Bool?
}

/// The person's Linear display settings for one view type, as the brain reads
/// them (`cto.getLinearViewPreferences`). Decodes leniently: a missing field
/// takes Linear's default.
struct LinearDisplayPreferences: Codable, Hashable {
  var grouping: LinearIssueGrouping = .workflowState
  var subGrouping: LinearIssueGrouping = .none
  var ordering: LinearIssueOrdering = .manual
  var orderingDirection: String = "asc"
  var nesting: LinearIssueNesting = .showAll
  var showEmptyGroups: Bool = false
  var showCompletedIssues: Bool = true
  var hiddenGroups: [String] = []
  var fields: LinearIssueDisplayFields = LinearIssueDisplayFields()
  /// "linear-view" | "linear-user" | "ade" | "default".
  var source: String = "default"

  /// Linear's defaults: group by status, sub-issues nested, manual order.
  static let linearDefault = LinearDisplayPreferences()

  init() {}

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    grouping = (try? c.decodeIfPresent(LinearIssueGrouping.self, forKey: .grouping)) ?? .workflowState
    subGrouping = (try? c.decodeIfPresent(LinearIssueGrouping.self, forKey: .subGrouping)) ?? .none
    ordering = (try? c.decodeIfPresent(LinearIssueOrdering.self, forKey: .ordering)) ?? .manual
    orderingDirection = (try? c.decodeIfPresent(String.self, forKey: .orderingDirection)) ?? "asc"
    nesting = (try? c.decodeIfPresent(LinearIssueNesting.self, forKey: .nesting)) ?? .showAll
    showEmptyGroups = (try? c.decodeIfPresent(Bool.self, forKey: .showEmptyGroups)) ?? false
    showCompletedIssues = (try? c.decodeIfPresent(Bool.self, forKey: .showCompletedIssues)) ?? true
    hiddenGroups = (try? c.decodeIfPresent([String].self, forKey: .hiddenGroups)) ?? []
    fields = (try? c.decodeIfPresent(LinearIssueDisplayFields.self, forKey: .fields)) ?? LinearIssueDisplayFields()
    source = (try? c.decodeIfPresent(String.self, forKey: .source)) ?? "default"
  }
}

/// The part of the display settings the phone's Display menu changes
/// (`cto.updateLinearViewPreferences` `patch`). Nil fields are left out.
struct LinearDisplayPreferencesPatch: Codable, Hashable {
  var grouping: LinearIssueGrouping?
  var ordering: LinearIssueOrdering?
  var orderingDirection: String?
  var nesting: LinearIssueNesting?
  var showCompletedIssues: Bool?
  /// `[]` shows every group again.
  var hiddenGroups: [String]?
}

struct LinearViewPreferencesUpdateResult: Codable, Hashable {
  var preferences: LinearDisplayPreferences
  var savedToLinear: Bool
  var reason: String?
}

struct LinearIssueSearchResultPageInfo: Codable, Hashable {
  var hasNextPage: Bool
  var endCursor: String?
}

struct LinearIssueSearchResult: Codable, Hashable {
  var issues: [NormalizedLinearIssue]
  var pageInfo: LinearIssueSearchResultPageInfo
}

struct LinearIssueSearchArgs: Codable, Hashable {
  var projectId: String? = nil
  var projectSlug: String? = nil
  var teamKey: String? = nil
  var stateTypes: [String]? = nil
  var assigneeId: String? = nil
  var priority: Int? = nil
  var query: String? = nil
  var first: Int? = nil
  var after: String? = nil
  var includeArchived: Bool? = nil
  /// Linear `viewOrdering` ("priority", "updatedAt", …). Nil = Linear's
  /// manual order. An older brain ignores it.
  var ordering: String? = nil
  var orderingDirection: String? = nil
}

struct LinearIssueComment: Codable, Hashable, Identifiable {
  var id: String
  var body: String
  var createdAt: String
  var userName: String?
  var userDisplayName: String?
}

/// Response of `cto.startLinearMobileOAuth`: the pending desktop OAuth session
/// plus the Linear authorize URL the phone opens in `ASWebAuthenticationSession`.
/// The `code_verifier` never leaves the desktop; the phone only forwards the
/// authorization `code` back over sync for the desktop to exchange.
struct LinearMobileOAuthSession: Codable, Hashable {
  var sessionId: String
  var authorizeUrl: String
  var expiresAt: String
}


struct AgentChatSession: Codable, Identifiable, Equatable {
  var id: String { sessionId }
  var sessionId: String
  var laneId: String
  var provider: String
  var model: String
  var modelId: String?
  var sessionProfile: String?
  var reasoningEffort: String?
  var codexFastMode: Bool?
  var fastMode: Bool?
  /// Whether this ADE account allows Fast at all. Older hosts omit it.
  var fastModeAllowed: Bool? = nil
  var effectiveFastMode: Bool { fastMode ?? codexFastMode ?? false }
  /// Fail-open for an older host that cannot enforce the permission.
  var effectiveFastModeAllowed: Bool { fastModeAllowed ?? true }
  var executionMode: String?
  var permissionMode: String?
  var interactionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  var devinPermissionMode: String? = nil
  var copilotAutoTierPending: Bool? = nil
  var cursorModeSnapshot: RemoteJSONValue?
  var cursorModeId: String?
  var cursorConfigValues: [String: RemoteJSONValue]?
  var unifiedPermissionMode: String?
  var identityKey: String?
  var surface: String?
  var automationId: String?
  var automationRunId: String?
  var capabilityMode: String?
  var computerUse: RemoteJSONValue?
  var completion: ChatCompletionReport?
  var status: String
  var idleSinceAt: String?
  var archivedAt: String?
  var threadId: String?
  var requestedCwd: String?
  var createdAt: String
  var lastActivityAt: String
  // Spawn lineage
  var orchestrationParentSessionId: String? = nil
  var spawnKind: AgentChatSpawnKind? = nil
  var subagentTakeoverPromptShownAt: String? = nil
  /// Side chats (`/side`): set on a side chat (its main chat) and on a main
  /// chat that has one (the side chat). See `WorkSideChat.swift`.
  var sideChatParentSessionId: String? = nil
  var sideChatSessionId: String? = nil

  enum CodingKeys: String, CodingKey {
    case id
    case sessionId
    case laneId
    case provider
    case model
    case modelId
    case sessionProfile
    case reasoningEffort
    case codexFastMode
    case fastMode
    case fastModeAllowed
    case executionMode
    case permissionMode
    case interactionMode
    case claudePermissionMode
    case codexApprovalPolicy
    case codexSandbox
    case codexConfigSource
    case opencodePermissionMode
    case droidPermissionMode
    case musePermissionMode
    case copilotPermissionMode
    case copilotContextTier
    case copilotAutoTier
    case devinPermissionMode
    case copilotAutoTierPending
    case cursorModeSnapshot
    case cursorModeId
    case cursorConfigValues
    case unifiedPermissionMode
    case identityKey
    case surface
    case automationId
    case automationRunId
    case capabilityMode
    case computerUse
    case completion
    case status
    case idleSinceAt
    case archivedAt
    case threadId
    case requestedCwd
    case createdAt
    case lastActivityAt
    case orchestrationParentSessionId
    case spawnKind
    case subagentTakeoverPromptShownAt
    case sideChatParentSessionId
    case sideChatSessionId
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId)
      ?? container.decode(String.self, forKey: .id)
    laneId = try container.decode(String.self, forKey: .laneId)
    provider = try container.decode(String.self, forKey: .provider)
    model = try container.decode(String.self, forKey: .model)
    modelId = try container.decodeIfPresent(String.self, forKey: .modelId)
    sessionProfile = try container.decodeIfPresent(String.self, forKey: .sessionProfile)
    reasoningEffort = try container.decodeIfPresent(String.self, forKey: .reasoningEffort)
    codexFastMode = try container.decodeIfPresent(Bool.self, forKey: .codexFastMode)
    fastMode = try container.decodeIfPresent(Bool.self, forKey: .fastMode)
    fastModeAllowed = try container.decodeIfPresent(Bool.self, forKey: .fastModeAllowed)
    executionMode = try container.decodeIfPresent(String.self, forKey: .executionMode)
    permissionMode = try container.decodeIfPresent(String.self, forKey: .permissionMode)
    interactionMode = try container.decodeIfPresent(String.self, forKey: .interactionMode)
    claudePermissionMode = try container.decodeIfPresent(String.self, forKey: .claudePermissionMode)
    codexApprovalPolicy = try container.decodeIfPresent(String.self, forKey: .codexApprovalPolicy)
    codexSandbox = try container.decodeIfPresent(String.self, forKey: .codexSandbox)
    codexConfigSource = try container.decodeIfPresent(String.self, forKey: .codexConfigSource)
    opencodePermissionMode = try container.decodeIfPresent(String.self, forKey: .opencodePermissionMode)
    droidPermissionMode = try container.decodeIfPresent(String.self, forKey: .droidPermissionMode)
    musePermissionMode = try container.decodeIfPresent(String.self, forKey: .musePermissionMode)
    copilotPermissionMode = try container.decodeIfPresent(String.self, forKey: .copilotPermissionMode)
    copilotContextTier = try container.decodeIfPresent(String.self, forKey: .copilotContextTier)
    copilotAutoTier = try container.decodeIfPresent(String.self, forKey: .copilotAutoTier)
    devinPermissionMode = try container.decodeIfPresent(String.self, forKey: .devinPermissionMode)
    copilotAutoTierPending = try container.decodeIfPresent(Bool.self, forKey: .copilotAutoTierPending)
    cursorModeSnapshot = try container.decodeIfPresent(RemoteJSONValue.self, forKey: .cursorModeSnapshot)
    cursorModeId = try container.decodeIfPresent(String.self, forKey: .cursorModeId)
    cursorConfigValues = try container.decodeIfPresent([String: RemoteJSONValue].self, forKey: .cursorConfigValues)
    unifiedPermissionMode = try container.decodeIfPresent(String.self, forKey: .unifiedPermissionMode)
    identityKey = try container.decodeIfPresent(String.self, forKey: .identityKey)
    surface = try container.decodeIfPresent(String.self, forKey: .surface)
    automationId = try container.decodeIfPresent(String.self, forKey: .automationId)
    automationRunId = try container.decodeIfPresent(String.self, forKey: .automationRunId)
    capabilityMode = try container.decodeIfPresent(String.self, forKey: .capabilityMode)
    computerUse = try container.decodeIfPresent(RemoteJSONValue.self, forKey: .computerUse)
    completion = try container.decodeIfPresent(ChatCompletionReport.self, forKey: .completion)
    status = try container.decode(String.self, forKey: .status)
    idleSinceAt = try container.decodeIfPresent(String.self, forKey: .idleSinceAt)
    archivedAt = try container.decodeIfPresent(String.self, forKey: .archivedAt)
    threadId = try container.decodeIfPresent(String.self, forKey: .threadId)
    requestedCwd = try container.decodeIfPresent(String.self, forKey: .requestedCwd)
    createdAt = try container.decode(String.self, forKey: .createdAt)
    lastActivityAt = try container.decodeIfPresent(String.self, forKey: .lastActivityAt) ?? createdAt
    orchestrationParentSessionId = try container.decodeIfPresent(String.self, forKey: .orchestrationParentSessionId)
    spawnKind = try container.decodeIfPresent(AgentChatSpawnKind.self, forKey: .spawnKind)
    subagentTakeoverPromptShownAt = try container.decodeIfPresent(String.self, forKey: .subagentTakeoverPromptShownAt)
    sideChatParentSessionId = try container.decodeIfPresent(String.self, forKey: .sideChatParentSessionId)
    sideChatSessionId = try container.decodeIfPresent(String.self, forKey: .sideChatSessionId)
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(sessionId, forKey: .sessionId)
    try container.encode(laneId, forKey: .laneId)
    try container.encode(provider, forKey: .provider)
    try container.encode(model, forKey: .model)
    try container.encodeIfPresent(modelId, forKey: .modelId)
    try container.encodeIfPresent(sessionProfile, forKey: .sessionProfile)
    try container.encodeIfPresent(reasoningEffort, forKey: .reasoningEffort)
    try container.encodeIfPresent(codexFastMode, forKey: .codexFastMode)
    try container.encodeIfPresent(fastMode, forKey: .fastMode)
    try container.encodeIfPresent(executionMode, forKey: .executionMode)
    try container.encodeIfPresent(permissionMode, forKey: .permissionMode)
    try container.encodeIfPresent(interactionMode, forKey: .interactionMode)
    try container.encodeIfPresent(claudePermissionMode, forKey: .claudePermissionMode)
    try container.encodeIfPresent(codexApprovalPolicy, forKey: .codexApprovalPolicy)
    try container.encodeIfPresent(codexSandbox, forKey: .codexSandbox)
    try container.encodeIfPresent(codexConfigSource, forKey: .codexConfigSource)
    try container.encodeIfPresent(opencodePermissionMode, forKey: .opencodePermissionMode)
    try container.encodeIfPresent(droidPermissionMode, forKey: .droidPermissionMode)
    try container.encodeIfPresent(musePermissionMode, forKey: .musePermissionMode)
    try container.encodeIfPresent(copilotPermissionMode, forKey: .copilotPermissionMode)
    try container.encodeIfPresent(copilotContextTier, forKey: .copilotContextTier)
    try container.encodeIfPresent(copilotAutoTier, forKey: .copilotAutoTier)
    try container.encodeIfPresent(devinPermissionMode, forKey: .devinPermissionMode)
    try container.encodeIfPresent(copilotAutoTierPending, forKey: .copilotAutoTierPending)
    try container.encodeIfPresent(cursorModeSnapshot, forKey: .cursorModeSnapshot)
    try container.encodeIfPresent(cursorModeId, forKey: .cursorModeId)
    try container.encodeIfPresent(cursorConfigValues, forKey: .cursorConfigValues)
    try container.encodeIfPresent(unifiedPermissionMode, forKey: .unifiedPermissionMode)
    try container.encodeIfPresent(identityKey, forKey: .identityKey)
    try container.encodeIfPresent(surface, forKey: .surface)
    try container.encodeIfPresent(automationId, forKey: .automationId)
    try container.encodeIfPresent(automationRunId, forKey: .automationRunId)
    try container.encodeIfPresent(capabilityMode, forKey: .capabilityMode)
    try container.encodeIfPresent(computerUse, forKey: .computerUse)
    try container.encodeIfPresent(completion, forKey: .completion)
    try container.encode(status, forKey: .status)
    try container.encodeIfPresent(idleSinceAt, forKey: .idleSinceAt)
    try container.encodeIfPresent(threadId, forKey: .threadId)
    try container.encodeIfPresent(requestedCwd, forKey: .requestedCwd)
    try container.encode(createdAt, forKey: .createdAt)
    try container.encode(lastActivityAt, forKey: .lastActivityAt)
    try container.encodeIfPresent(orchestrationParentSessionId, forKey: .orchestrationParentSessionId)
    try container.encodeIfPresent(spawnKind, forKey: .spawnKind)
    try container.encodeIfPresent(subagentTakeoverPromptShownAt, forKey: .subagentTakeoverPromptShownAt)
    try container.encodeIfPresent(sideChatParentSessionId, forKey: .sideChatParentSessionId)
    try container.encodeIfPresent(sideChatSessionId, forKey: .sideChatSessionId)
  }
}

struct AgentChatCompletionArtifact: Codable, Equatable {
  var type: String
  var description: String
  var reference: String?
}

struct ChatCompletionReport: Codable, Equatable {
  var timestamp: String
  var summary: String
  var status: String
  var artifacts: [AgentChatCompletionArtifact]?
  var blockerDescription: String?
}

enum AgentChatApprovalDecision: String, Codable, Equatable {
  case accept
  case acceptForSession = "accept_for_session"
  case decline
  case cancel
}

enum AgentChatFileChangeKind: String, Codable, Equatable {
  case create
  case modify
  case delete
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatFileChangeKind(rawValue: raw) ?? .unknown
  }
}

enum AgentChatTurnStatus: String, Codable, Equatable {
  case started
  case completed
  case interrupted
  case failed
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatTurnStatus(rawValue: raw) ?? .unknown
  }
}

enum AgentChatActivityKind: String, Codable, Equatable {
  case thinking
  case working
  case editingFile = "editing_file"
  case runningCommand = "running_command"
  case searching
  case reading
  case toolCalling = "tool_calling"
  case webSearching = "web_searching"
  case spawningAgent = "spawning_agent"

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatActivityKind(rawValue: raw) ?? .working
  }
}

enum AgentChatNoticeKind: String, Codable, Equatable {
  case auth
  case rateLimit = "rate_limit"
  case hook
  case filePersist = "file_persist"
  case info
  case providerHealth = "provider_health"
  case queueRecovery = "queue_recovery"
  case threadError = "thread_error"
  case warning
  case error
  case config
  /// Paused half of the host-sleep chip. Synthesized locally — see
  /// `normalizedSystemNoticeKind(from:)`.
  case hostAsleep = "host_asleep"
  /// Resumed half of the same chip.
  case hostAwake = "host_awake"
  /// Provider handoff divider. Synthesized locally from the `model_handoff`
  /// event — see `workModelHandoffNoticeDetail`.
  case modelHandoff = "model_handoff"
  /// "A reset credit is banked" — the one usage notice with something to DO.
  /// The host sends it as `noticeKind: "rate_limit"` with
  /// `status: "reset_credit_available"`; promoting the status to its own kind
  /// is what lets the timeline draw the "Use reset" control instead of a dead
  /// sentence. See `normalizedSystemNoticeKind(from:)`.
  case resetCreditAvailable = "reset_credit_available"
  /// Live-only move-state carrier (`status: "cross_machine_handoff_state"`,
  /// empty message, `detail.crossMachineHandoffState`). State, not
  /// conversation: SyncService folds the record into the chat summary and the
  /// timeline never draws it. Promoted from `status` — see
  /// `normalizedSystemNoticeKind(from:)`.
  case crossMachineHandoffState = "cross_machine_handoff_state"
  /// The durable "arrived from <machine>" marker on a destination chat
  /// (`status: "cross_machine_handoff_arrived"`). Desktop reads it for a
  /// banner and never draws it as a row; neither does the phone.
  case crossMachineHandoffArrived = "cross_machine_handoff_arrived"
  /// "Notified you: <title>" — the agent sent the user a message (`ade notify`).
  /// The host sends `noticeKind: "info"` with `status: "user_notified"` and the
  /// message body as a string `detail`. Promoted so the timeline can keep it
  /// visible as one bell line instead of folding it with routine info notices.
  case userNotified = "user_notified"
  /// "Claude's sign-in was busy — retrying once": the Mac's keychain did not
  /// answer and ADE is running the turn again. The host sends `noticeKind:
  /// "info"` with `status: "claude_keychain_retry"`; promoted so the timeline
  /// can fold the turn's FAILED rows and draw one quiet line.
  case claudeKeychainRetry = "claude_keychain_retry"
  /// ADE gave the CTO a fresh provider thread (`status:
  /// "cto_context_refreshed"`): one hairline, "Fresh context".
  case ctoContextRefreshed = "cto_context_refreshed"
  /// Claude dropped a chat to Accept edits because ADE runs as root on its
  /// machine (`status: "claude_root_full_access"`). Promoted so the timeline
  /// can draw the "Allow" control, not a dead sentence.
  case claudeRootFullAccess = "claude_root_full_access"

  // The host's noticeKind union (see apps/desktop/src/shared/types/chat.ts) grows
  // over time. `system_notice.noticeKind` is a required, non-optional decode, so an
  // unrecognized value would throw — and because chat-event snapshots decode as a
  // single `[AgentChatEventEnvelope]` array, one bad notice discards the WHOLE
  // history, stranding pending-input cards (plan approvals, questions) behind the
  // plain-text fallback. Fall back to `.info` for unknown kinds so future additions
  // degrade to a generic notice instead of nuking the transcript.
  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatNoticeKind(rawValue: raw) ?? .info
  }
}

/// Which status-derived kind a `system_notice` should carry, if it has one.
///
/// A Mac that suspends mid-turn emits two notices — `status: "host_asleep"`
/// then `"host_awake"` — both with `noticeKind: "info"` and a shared
/// `detail.hostSleep.sleepId` (`apps/desktop/src/shared/hostSleepNotice.ts`).
/// The host's contract is "one sleep, one artifact": desktop folds the pair
/// onto a single transcript row.
///
/// iOS never carried `status` on a notice, so status-backed lifecycle and
/// terminal states arrived as plain declared kinds. Promoting supported
/// statuses into the notice KIND keeps the information without growing every
/// `.systemNotice` pattern match in the app: `kind` is the field iOS already
/// carries end to end, from wire decode through `WorkEventMapping` to the
/// timeline. The same normalization is applied on the replay path
/// (`WorkTranscriptParser`), so a chat opened from history folds identically.
///
/// Any other status — `subagent_spawned`, whatever the host adds next — is
/// left alone and keeps its declared kind.
func normalizedSystemNoticeKind(from status: String?) -> AgentChatNoticeKind? {
  guard let trimmed = status?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
    return nil
  }
  switch trimmed {
  case AgentChatNoticeKind.hostAsleep.rawValue: return .hostAsleep
  case AgentChatNoticeKind.hostAwake.rawValue: return .hostAwake
  case "authentication_failed": return .auth
  case AgentChatNoticeKind.resetCreditAvailable.rawValue: return .resetCreditAvailable
  case AgentChatNoticeKind.crossMachineHandoffState.rawValue: return .crossMachineHandoffState
  case AgentChatNoticeKind.crossMachineHandoffArrived.rawValue: return .crossMachineHandoffArrived
  case AgentChatNoticeKind.userNotified.rawValue: return .userNotified
  case AgentChatNoticeKind.claudeKeychainRetry.rawValue: return .claudeKeychainRetry
  case AgentChatNoticeKind.ctoContextRefreshed.rawValue: return .ctoContextRefreshed
  case AgentChatNoticeKind.claudeRootFullAccess.rawValue: return .claudeRootFullAccess
  default: return nil
  }
}

/// Whether a `system_notice` with this `status` keeps its `detail` out of the
/// timeline. A move's "ended" notice (`cross_machine_handoff_ended`) says it
/// all in its message; its detail is the move record, which SyncService folds
/// into the chat summary from the raw payload, so the decoded notice drops it.
/// A lane share move's notice (`lane_share_moved`) also says it all in its
/// message; its detail is only the move id, which no phone surface reads.
func systemNoticeStatusHidesDetail(_ status: String?) -> Bool {
  switch status?.trimmingCharacters(in: .whitespacesAndNewlines) {
  case "cross_machine_handoff_ended", "lane_share_moved": return true
  default: return false
  }
}

enum AgentChatApprovalRequestKind: String, Codable, Equatable {
  case command
  case fileChange = "file_change"
  case toolCall = "tool_call"
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatApprovalRequestKind(rawValue: raw) ?? .unknown
  }
}

/// Resolve what an `approval_request` is actually asking for, and write the
/// answer where every iOS reader already looks.
///
/// Two sources are on the wire, the same two the canonical TypeScript reader
/// `approvalRequestKind()` (apps/desktop/src/shared/pendingInputAnswers.ts)
/// reads: the top-level `requestKind` a current host sends, and the embedded
/// `detail.request.kind` that hosts before it sent — and that the sole emitter
/// still attaches alongside. The top-level field wins; the embedded kind is the
/// fallback.
///
/// The two readers agree on every kind either build knows and diverge on
/// exactly one case, deliberately: for a kind this build does not recognise,
/// desktop still prefers the top-level word, and iOS keeps the embedded one.
/// Desktop can afford that because its classifiers treat an unfamiliar kind as
/// an approval; on iOS the same unfamiliar word, WRITTEN INTO the payload,
/// reclassifies a Pi tool gate as a freeform question card — see the third
/// bullet below. Falling back is the safe direction here, so iOS falls back.
/// `AgentChatApprovalRequestKind` above is NOT either of them: it
/// describes the SHAPE being confirmed (command / file change / tool call) and
/// has no word for "the agent asked you a question", which is why an
/// AskUserQuestion arrived here as a `tool_call` approval.
///
/// The precedence is applied to the payload rather than carried beside it
/// because iOS's classifiers (`pendingWorkQuestionFromApproval` and its
/// siblings) read the request out of `detail`, and `WorkEvent.approvalRequest`
/// — the domain event they receive — has one payload slot and no field for an
/// envelope. Normalising at the decode boundary means one place decides, and
/// nothing downstream can disagree with it.
///
/// Deliberately conservative in three ways:
/// - an absent or blank `requestKind` changes nothing, so an older host still
///   classifies from what it sent;
/// - a `requestKind` with no embedded `request` object to write into changes
///   nothing either, rather than SYNTHESISING a request — an envelope with no
///   payload has no questions to render, and inventing one would turn an
///   approval into an empty question card;
/// - a kind this build does not recognise changes nothing, which is stronger
///   than it sounds. Writing an unknown word into `request.kind` would ERASE
///   the one word the classifiers understand, and a Pi tool gate
///   (`kind: "approval"` with a single option-less question) reclassifies as a
///   freeform question card the moment its kind stops saying "approval" — a
///   text field whose every submission goes out as `accept`. Unknown must mean
///   approval, so unknown means "leave the fallback alone".
func agentChatApprovalDetail(
  applying requestKind: String?,
  to detail: RemoteJSONValue?
) -> RemoteJSONValue? {
  guard let trimmed = agentChatRecognizedRequestKind(requestKind) else { return detail }
  guard case .object(var object)? = detail, case .object(var request)? = object["request"] else {
    return detail
  }
  if case .string(let embedded)? = request["kind"], embedded.lowercased() == trimmed { return detail }
  request["kind"] = .string(trimmed)
  object["request"] = .object(request)
  return .object(object)
}

/// The request kinds iOS's approval classifiers actually branch on, normalised.
/// Nil for anything blank or unrecognised — see `agentChatApprovalDetail` for
/// why an unknown kind must not be written into the payload.
func agentChatRecognizedRequestKind(_ requestKind: String?) -> String? {
  guard let trimmed = requestKind?
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased(),
    !trimmed.isEmpty else {
    return nil
  }
  // Source of truth: `PendingInputKind` in apps/desktop/src/shared/types/chat.ts
  // — keep this set in step with it when a kind is added there. `permission`
  // (singular) is the one member with no counterpart in that union: it is not
  // on the wire, but iOS's own permission classifier branches on it
  // (`pendingWorkPermissionFromApproval`, WorkErrorAndMessageHelpers.swift), so
  // admitting it here keeps the two agreeing rather than leaving a word one
  // side accepts and the other refuses to write.
  let recognized: Set<String> = [
    "question",
    "structured_question",
    "approval",
    "permission",
    "permissions",
    "plan_approval",
    "model_selection",
  ]
  return recognized.contains(trimmed) ? trimmed : nil
}

enum AgentChatSubagentStatus: String, Codable, Equatable {
  case completed
  case failed
  case stopped
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatSubagentStatus(rawValue: raw) ?? .unknown
  }
}

enum AgentChatTodoStatus: String, Codable, Equatable {
  case pending
  case inProgress = "in_progress"
  case completed
  case failed
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatTodoStatus(rawValue: raw) ?? .unknown
  }
}

/// What Codex 0.172's auto-review said about one action (desktop
/// `auto_approval_review` fields, `shared/codexAutoReview.ts`). All optional:
/// a row from an older brain carries none and reads as approved.
struct AgentChatAutoReviewDetail: Equatable, Hashable {
  /// Codex's review id. With a denied verdict and `overridable`, the person may
  /// approve it anyway through `chat.respondToInput` with
  /// `codexAutoReviewItemId(reviewId)`.
  var reviewId: String?
  /// `approved`, `denied`, `timedOut` or `aborted`.
  var verdict: String?
  /// `low`, `medium`, `high` or `critical`.
  var riskLevel: String?
  var overridable: Bool
}

/// The `respondToInput` item id that approves the denied review `reviewId`
/// (desktop `codexAutoReviewItemId`).
func codexAutoReviewItemId(_ reviewId: String) -> String {
  "codex-auto-review:\(reviewId)"
}

enum AgentChatAutoApprovalReviewStatus: String, Codable, Equatable {
  case started
  case completed
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatAutoApprovalReviewStatus(rawValue: raw) ?? .unknown
  }
}

enum AgentChatContextCompactTrigger: String, Codable, Equatable {
  case manual
  case auto
  case adeFallback = "ade_fallback"
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatContextCompactTrigger(rawValue: raw) ?? .unknown
  }
}

/// Codex `thread/goal` (desktop `CodexThreadGoal`). Every field is optional and
/// decoded on its own, so a goal shape a newer host adds never fails the
/// summary it rides on.
struct AgentChatCodexGoal: Codable, Equatable {
  var objective: String? = nil
  /// `active`, `paused`, `blocked`, `usage_limited`, `budget_limited`,
  /// `complete`, or `cancelled`.
  var status: String? = nil
  var tokensUsed: Double? = nil
  var tokenBudget: Double? = nil
  var timeUsedSeconds: Double? = nil
  var updatedAt: String? = nil

  private enum CodingKeys: String, CodingKey {
    case objective, status, tokensUsed, tokenBudget, timeUsedSeconds, updatedAt
  }

  init(objective: String? = nil, status: String? = nil, tokensUsed: Double? = nil) {
    self.objective = objective
    self.status = status
    self.tokensUsed = tokensUsed
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    objective = try? container.decodeIfPresent(String.self, forKey: .objective)
    status = try? container.decodeIfPresent(String.self, forKey: .status)
    tokensUsed = try? container.decodeIfPresent(Double.self, forKey: .tokensUsed)
    tokenBudget = try? container.decodeIfPresent(Double.self, forKey: .tokenBudget)
    timeUsedSeconds = try? container.decodeIfPresent(Double.self, forKey: .timeUsedSeconds)
    updatedAt = try? container.decodeIfPresent(String.self, forKey: .updatedAt)
  }

  /// A goal still in play: has an objective and is not reached or cancelled.
  var isLive: Bool {
    let trimmed = objective?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return !trimmed.isEmpty && status != "complete" && status != "cancelled"
  }
}

/// A chat's live goal projected onto its Work row (desktop `SessionActiveGoal`).
struct SessionActiveGoal: Codable, Equatable, Hashable {
  /// The chat's provider id. Older brains send only `"codex"` or `"claude"`.
  var provider: String
  var objective: String
  /// `active` or `paused` (`ChatGoalStatus`); older brains send Codex's own
  /// words (`usage_limited`).
  var status: String
}

struct AgentChatClaudeGoal: Codable, Equatable {
  var condition: String
  var iterations: Int
  var setAt: Double
  var tokensAtStart: Int
  var lastReason: String?
  var updatedAt: Double
}

/// The chat's goal for every provider that has one (desktop `ChatGoal` in
/// `shared/chatGoals.ts`). Codex and Claude (and Copilot, which rides Claude's
/// events) still send their own records; the rest send this one, on the
/// summary (`chatGoal`) and as `goal_updated` / `goal_cleared` events.
///
/// Every field decodes on its own, so a goal shape a newer host adds never
/// fails the summary or event it rides on. A record without an objective or
/// with a status this build does not know is not live.
struct ChatGoal: Codable, Equatable, Hashable {
  var objective: String
  /// `active`, `paused`, `reached`, `blocked` or `cleared`.
  var status: String
  /// Epoch milliseconds of the last change the brain saw.
  var updatedAt: Double = 0
  /// False when the provider reports no goal status back (Grok, Antigravity),
  /// or before its first goal read answers: the record is what DAEX sent.
  var statusReported: Bool = true
  var tokensUsed: Double? = nil
  var timeUsedSeconds: Double? = nil
  var checks: Int? = nil
  var lastReason: String? = nil
  var percentComplete: Double? = nil
  var currentWork: String? = nil
  /// The provider's own status word when it is not one of ours.
  var providerStatus: String? = nil

  private enum CodingKeys: String, CodingKey {
    case objective, status, updatedAt, statusReported, tokensUsed, timeUsedSeconds
    case checks, lastReason, percentComplete, currentWork, providerStatus
  }

  init(
    objective: String,
    status: String,
    updatedAt: Double = 0,
    statusReported: Bool = true,
    tokensUsed: Double? = nil,
    timeUsedSeconds: Double? = nil,
    checks: Int? = nil,
    lastReason: String? = nil,
    percentComplete: Double? = nil,
    currentWork: String? = nil,
    providerStatus: String? = nil
  ) {
    self.objective = objective
    self.status = status
    self.updatedAt = updatedAt
    self.statusReported = statusReported
    self.tokensUsed = tokensUsed
    self.timeUsedSeconds = timeUsedSeconds
    self.checks = checks
    self.lastReason = lastReason
    self.percentComplete = percentComplete
    self.currentWork = currentWork
    self.providerStatus = providerStatus
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func text(_ key: CodingKeys) -> String? {
      let value = ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      return value?.isEmpty == false ? value : nil
    }
    objective = text(.objective) ?? ""
    status = text(.status) ?? ""
    updatedAt = ((try? c.decodeIfPresent(Double.self, forKey: .updatedAt)) ?? nil) ?? 0
    statusReported = ((try? c.decodeIfPresent(Bool.self, forKey: .statusReported)) ?? nil) != false
    tokensUsed = (try? c.decodeIfPresent(Double.self, forKey: .tokensUsed)) ?? nil
    timeUsedSeconds = (try? c.decodeIfPresent(Double.self, forKey: .timeUsedSeconds)) ?? nil
    checks = ((try? c.decodeIfPresent(Double.self, forKey: .checks)) ?? nil).map { Int($0) }
    lastReason = text(.lastReason)
    percentComplete = (try? c.decodeIfPresent(Double.self, forKey: .percentComplete)) ?? nil
    currentWork = text(.currentWork)
    providerStatus = text(.providerStatus)
  }

  /// Desktop `chatGoalIsLive`: an objective, and a known status other than cleared.
  var isLive: Bool {
    !objective.isEmpty && ["active", "paused", "reached", "blocked"].contains(status)
  }
}

/// Lifecycle state for a context-compaction event. Hosts emit `started` when
/// compaction begins and `completed` when it finishes. Legacy `context_compact`
/// events omit the field entirely; callers treat a missing state as completed
/// so the end-only divider keeps rendering exactly as before.
enum AgentChatContextCompactState: String, Codable, Equatable {
  case started
  case completed
  case failed
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = AgentChatContextCompactState(rawValue: raw) ?? .unknown
  }
}

enum AgentChatInputAnswerValue: Equatable {
  case string(String)
  case strings([String])
}

extension AgentChatInputAnswerValue: Codable {
  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let string = try? container.decode(String.self) {
      self = .string(string)
      return
    }
    if let strings = try? container.decode([String].self) {
      self = .strings(strings)
      return
    }
    throw DecodingError.typeMismatch(
      AgentChatInputAnswerValue.self,
      DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Unsupported chat input answer value.")
    )
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .string(let value):
      try container.encode(value)
    case .strings(let value):
      try container.encode(value)
    }
  }
}

struct AgentChatPlanStep: Codable, Equatable {
  var text: String
  var status: String
  var priority: String?
  var cancelled: Bool?
}

struct AgentChatStructuredQuestionOption: Codable, Equatable {
  var label: String
  var value: String
  var description: String?
  var recommended: Bool?
  var preview: String?
  var previewFormat: String?
}

struct AgentChatTodoItem: Codable, Equatable {
  var id: String
  var description: String
  var status: AgentChatTodoStatus
  var activeForm: String?
  var cancelled: Bool?
}

struct AgentChatSubagentUsage: Codable, Equatable {
  var totalTokens: Int?
  var toolUses: Int?
  var durationMs: Int?
  var costUsd: Double?
}

struct AgentChatTurnUsage: Codable, Equatable {
  var inputTokens: Int?
  var outputTokens: Int?
  var cacheReadTokens: Int?
  var cacheCreationTokens: Int?
  var reasoningTokens: Int?
  var contextWindow: Int?
  /// Occupancy after the turn: the input side of its last request. Older hosts omit it.
  var contextTokens: Int?
}

struct AgentChatCodexTokenUsageBreakdown: Codable, Equatable {
  var inputTokens: Int?
  var outputTokens: Int?
  var cacheReadTokens: Int?
  var cacheWriteTokens: Int?
  var reasoningTokens: Int?
  var totalTokens: Int?
}

struct AgentChatCodexThreadTokenUsage: Codable, Equatable {
  var compactAtTokens: Int? = nil
  var compactAtSource: String? = nil
  var threadId: String?
  var turnId: String?
  var total: AgentChatCodexTokenUsageBreakdown?
  var last: AgentChatCodexTokenUsageBreakdown?
  var modelContextWindow: Int?
}

struct AgentChatContextUsageCategory: Codable, Equatable {
  var name: String
  var tokens: Int
  var percentage: Double
  var color: String?
  var isDeferred: Bool?
  /// SDK `categories[].kind`. Classify by this, never by matching the name "free".
  var kind: String?
}

struct AgentChatContextUsage: Codable, Equatable {
  var categories: [AgentChatContextUsageCategory]
  var totalTokens: Int
  var maxTokens: Int
  var rawMaxTokens: Int?
  var compactAtTokens: Int? = nil
  var compactAtSource: String? = nil
  var percentage: Double
  var model: String?

  private enum CodingKeys: String, CodingKey {
    case categories
    case totalTokens
    case maxTokens
    case rawMaxTokens
    case compactAtTokens
    case compactAtSource
    case percentage
    case model
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    totalTokens = try container.decode(Int.self, forKey: .totalTokens)
    maxTokens = try container.decode(Int.self, forKey: .maxTokens)
    categories = try container.decodeIfPresent([AgentChatContextUsageCategory].self, forKey: .categories) ?? []
    rawMaxTokens = try container.decodeIfPresent(Int.self, forKey: .rawMaxTokens)
    compactAtTokens = try container.decodeIfPresent(Int.self, forKey: .compactAtTokens)
    compactAtSource = try container.decodeIfPresent(String.self, forKey: .compactAtSource)
    percentage = try container.decodeIfPresent(Double.self, forKey: .percentage)
      ?? (maxTokens > 0 ? Double(totalTokens) / Double(maxTokens) * 100 : 0)
    model = try container.decodeIfPresent(String.self, forKey: .model)
  }
}

struct CodexWebSearchAction: Codable, Hashable {
  var type: String
  var status: String?
  var query: String?
  var queries: [String]?
  var url: String?
  var title: String?
  var snippet: String?
}

struct CodexWebSearchResult: Codable, Hashable {
  var url: String?
  var title: String?
  var snippet: String?
}

struct AgentChatMcpAppContext: Codable, Equatable {
  var connectorId: String?
  var linkId: String?
  var resourceUri: String?
  var appName: String?
  var templateId: String?
  var actionName: String?
}

struct AgentChatMcpToolSource: Codable, Equatable {
  var server: String
  var tool: String
  var pluginId: String?
  var resourceUri: String?
  var appContext: AgentChatMcpAppContext?

  func displayToolName(fallback: String) -> String {
    let appName = appContext?.appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let sourceName = appName.isEmpty ? server.trimmingCharacters(in: .whitespacesAndNewlines) : appName
    let resolvedTool = tool.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !sourceName.isEmpty, !resolvedTool.isEmpty else { return fallback }
    return "\(sourceName):\(resolvedTool)"
  }
}

/// Provider source citation carried on tool results and data-only `sources`
/// events. Old hosts omit the optional fields; newer mobile wires intentionally
/// leave out excerpts and queries while keeping destinations and citations.
struct AgentChatSourceRef: Decodable, Equatable, Hashable {
  var kind: String
  var url: String?
  var title: String?
  var snippet: String?
  var path: String?
  var lineStart: Int?
  var lineEnd: Int?
  var query: String?
  var cited: Bool?
}

struct CodexSafetyBufferingState: Codable, Equatable {
  var threadId: String?
  var turnId: String?
  var model: String?
  var useCases: [String]?
  var reasons: [String]?
  var showBufferingUi: Bool
  var fasterModel: String?
}

struct CodexModerationMetadata: Codable, Equatable {
  var threadId: String?
  var turnId: String?
  var metadata: RemoteJSONValue?
}

struct AgentChatOptionalIntegrationFailure: Codable, Equatable, Hashable {
  var integration: String
  var message: String?
}

struct AgentChatEventProvenance: Decodable, Equatable {
  var messageId: String?
  var threadId: String?
  var role: String?
  var targetKind: String?
  var sourceSessionId: String?
  var attemptId: String?
  var stepKey: String?
  var laneId: String?
  var runId: String?
}

struct AgentChatResourceLink: Codable, Equatable, Hashable {
  var uri: String?
  var name: String?
  var path: String?

  var copyPath: String? {
    if let path, !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return path
    }
    if let uri, !uri.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      if uri.hasPrefix("file://") {
        var rest = String(uri.dropFirst("file://".count))
        rest = rest.removingPercentEncoding ?? rest
        if rest.count >= 3 {
          let chars = Array(rest)
          if chars[0] == "/", chars[1].isLetter, chars[2] == ":" {
            rest.removeFirst()
          }
        }
        return rest
      }
      return uri
    }
    return nil
  }

  var displayPath: String {
    copyPath ?? name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }
}

struct AgentChatEventEnvelope: Decodable, Identifiable, Equatable {
  /// Identity must include the timestamp, not just the sequence.
  ///
  /// Older hosts restarted `eventSequence` at 1 when a session was rehydrated
  /// while continuing to append to the SAME transcript file. A legacy
  /// transcript can therefore contain two events numbered 67, hours apart.
  /// Keying identity on `sessionId:sequence` alone made the newer event look like
  /// a duplicate of the older one, and dedupe (first-key-wins) silently dropped
  /// it. That is how an `approval_request` carrying a whole AskUserQuestion card
  /// disappeared from a phone while the rest of the turn rendered fine.
  ///
  /// A genuine redelivery carries the same timestamp AND sequence, so dedupe
  /// still catches it; only legacy cross-epoch collisions are broken apart.
  var id: String {
    guard let sequence else { return "\(sessionId):\(timestamp)" }
    return "\(sessionId):\(timestamp):\(sequence)"
  }

  var sessionId: String
  var timestamp: String
  var event: AgentChatEvent
  var sequence: Int?
  var provenance: AgentChatEventProvenance?
  /// Raw subagent fields retained for desktop-parity classification without
  /// widening every AgentChatEvent lifecycle associated value.
  var subagentTaskType: String?
  var subagentProvider: String?
  var subagentCommand: String?
  var subagentSpawnKind: AgentChatSpawnKind?
  var subagentParentAgentId: String?
  var subagentSpawnDepth: Int?
  var subagentResourceLinks: [AgentChatResourceLink]?
  /// True when this start reopens a tracked child that had already settled.
  /// Preserved raw so the Work timeline can reopen the existing card without
  /// widening the shared lifecycle event enum.
  var subagentResumed: Bool?
  /// A spawned chat that started read-only (`permissionMode "plan"`): a background helper.
  var subagentReadOnly: Bool?
  /// HTTP status the host attached to a terminal SDK API error on a `done`
  /// frame (429 = provider usage limit).
  ///
  /// Retained raw for the same reason as the subagent fields above:
  /// `AgentChatEvent.done` already carries seven associated values, and the
  /// turn footer only needs "this turn ended at a usage limit". Without this
  /// the sync path drops the field entirely and every synced turn looks
  /// unlimited, so a past usage-limit turn loses its quiet footer once the
  /// resume row clears.
  var apiErrorStatus: Int?
  var compactionFailDetail: String? = nil
  var compactionSummary: String? = nil
  var compactionAccountLabel: String? = nil
  /// True when the wire type was the legacy `subagent.completed` twin rather
  /// than the canonical `subagent_result`.
  ///
  /// `AgentChatEvent` normalizes both wire types to `.subagentResult`, which is
  /// right for rendering and wrong for de-duplication: old hosts emitted BOTH
  /// frames for one finished subagent, and only the wire type tells the twins
  /// apart from two genuine results for one agent (a `completed` frame followed
  /// by a `stopped` one). Carried here so
  /// `collapseLegacyWorkSubagentResultEnvelopes` can drop the twin without
  /// guessing from the fields.
  var isLegacySubagentCompletedFrame: Bool = false
  /// Optional `subagent_result` stop attribution retained on the envelope so
  /// raw transcript and WorkChatEvent mapping paths do not lose it. The typed
  /// AgentChatEvent also exposes the two optional values for direct callers.
  var stopSource: String?
  var stopReason: String?
  /// Size of the stored tool result when the host sent only a head slice of
  /// it (`resultTruncatedForMobile` on the wire), nil when the row carries the
  /// whole thing.
  ///
  /// Kept beside the event for the same reason as the fields above: the Result
  /// block needs "there is more, and it is this big" to label its fetch, and
  /// `AgentChatEvent.toolResult` already carries seven associated values that
  /// every construction site in the app and the tests would have to restate.
  var toolResultFullBytes: Int?
  /// True for a `user_message` that ADE wrote for the user (a board move, a
  /// wake, a relay, a continuation, a resume): its `metadata` carries one of
  /// the markers in `agentChatAdeAuthoredMetadataKeys`. Kept beside the event
  /// so `AgentChatEvent.userMessage` does not grow. A scene reads it: only a
  /// message the reader wrote answers a scene.
  var userMessageWrittenByAde: Bool = false
  /// True for a `user_message` a side chat sent to this chat because the user
  /// asked it to (`metadata.sideChat`). The bubble wears a "From side chat" label.
  var userMessageFromSideChat: Bool = false
  /// Why ADE wrote this `user_message` (`metadata.hostContinuation.reason`), or
  /// nil. Such a message draws as an "ADE" row with that reason, never as the
  /// reader's bubble.
  var userMessageAdeReason: String?
  /// The host's one line for that reason (`metadata.hostContinuation.label`);
  /// nil from an older host, which falls back to `workAdeMessageReasonLabel`.
  var userMessageAdeReasonLabel: String?
  /// True on a `status` event for a silent background wake (e.g. reaction) before visible work starts.
  var statusSilentTurn: Bool?
  /// The name of the other person who wrote a `user_message` on a shared lane
  /// (`metadata.author.kind == "guest"`): the bubble says "From <name>", so a
  /// guest's message never reads as the owner's own. Empty when the guest has
  /// no public name; nil for the owner's own messages.
  var userMessageGuestAuthorName: String?
  /// The scout that wrote a `user_message` (`metadata.botReply`, its answer to
  /// this chat's ask, or `metadata.sentBy.kind == "bot"`): drawn with that
  /// scout's face and name, never as the reader's bubble.
  var userMessageBotAuthor: WorkBotAuthor?
  /// True for the hand-off ADE sends a rebuilt provider thread
  /// (`metadata.kind == "continuity_recovery"`). Never a bubble: the user did
  /// not write it. Same rule as desktop `foldContinuityRecovery`.
  var userMessageIsRecoveryHandOff: Bool = false
  /// True for the message that continues a chat after ADE restarted
  /// (`metadata.scheduledWake.scheduleId` starts with `update-resume:`).
  /// Never a bubble: the restart notice already says the agent continues.
  /// Same rule as desktop `isRestartResumeScheduleId`.
  var userMessageIsRestartResume: Bool = false
  /// The send id (`clientSendId`) of the send that wrote this `user_message`;
  /// nil from an older host, a send with no id, or a message ADE wrote. A
  /// message ADE Cloud held for the chat carries its held message's id, so
  /// the chat finds the real message by id, not by text.
  var userMessageClientSendId: String?
  /// `workUserMessageReactionKey` of a `user_message`: the key a CTO
  /// `user_message_reaction` names it by. Kept beside the event so
  /// `AgentChatEvent.userMessage` does not grow a message id.
  var userMessageReactionKey: String?
  /// Byte offset of this row in the host's transcript, when it arrived on a
  /// `chat_history` page that reported one.
  ///
  /// Not decoded from the event — the page carries the offsets in a parallel
  /// array and the client stamps them on. Carried so a later "show full
  /// result" can tell the host exactly where to read instead of asking it to
  /// scan: that scan is bounded to a window near the tail, and a row the
  /// reader paged back to can sit outside it.
  var sourceOffset: Int?
  /// Set only on a stand-in for a transcript row too large to page: that
  /// row's byte offset. Not decoded; the thread engine stamps it on. Two
  /// stand-ins can match in every shown field, so this keeps each one's own
  /// identity through the transcript merge.
  var omittedRowOffset: Int?

  init(
    sessionId: String,
    timestamp: String,
    event: AgentChatEvent,
    sequence: Int? = nil,
    provenance: AgentChatEventProvenance? = nil,
    subagentTaskType: String? = nil,
    subagentProvider: String? = nil,
    subagentCommand: String? = nil,
    subagentSpawnKind: AgentChatSpawnKind? = nil,
    subagentParentAgentId: String? = nil,
    subagentSpawnDepth: Int? = nil,
    subagentResourceLinks: [AgentChatResourceLink]? = nil,
    subagentResumed: Bool? = nil,
    subagentReadOnly: Bool? = nil,
    apiErrorStatus: Int? = nil,
    isLegacySubagentCompletedFrame: Bool = false,
    stopSource: String? = nil,
    stopReason: String? = nil,
    toolResultFullBytes: Int? = nil
  ) {
    self.sessionId = sessionId
    self.timestamp = timestamp
    self.event = event
    self.sequence = sequence
    self.provenance = provenance
    self.subagentTaskType = subagentTaskType
    self.subagentProvider = subagentProvider
    self.subagentCommand = subagentCommand
    self.subagentSpawnKind = subagentSpawnKind
    self.subagentParentAgentId = subagentParentAgentId
    self.subagentSpawnDepth = subagentSpawnDepth
    self.subagentResourceLinks = subagentResourceLinks
    self.subagentResumed = subagentResumed
    self.subagentReadOnly = subagentReadOnly
    self.apiErrorStatus = apiErrorStatus
    self.isLegacySubagentCompletedFrame = isLegacySubagentCompletedFrame
    self.stopSource = stopSource
    self.stopReason = stopReason
    self.toolResultFullBytes = toolResultFullBytes
  }

  private enum CodingKeys: String, CodingKey {
    case sessionId
    case timestamp
    case event
    case sequence
    case provenance
  }

  /// Raw `event` fields read straight off the wire, before `AgentChatEvent`
  /// normalizes them away: the `type` string (which normalization collapses,
  /// merging the legacy and canonical subagent frames into one case) and
  /// `apiErrorStatus` (which the `done` case does not decode at all).
  private struct EventRawFields: Decodable {
    var type: String?
    var apiErrorStatus: Int?
    var stopSource: String?
    var stopReason: String?
    var resultTruncatedForMobile: Bool?
    var resultOriginalBytes: Int?
    var resumed: Bool?
    var readOnly: Bool?
    var accountLabel: String?
    var failDetail: String?
    var summary: String?
    var metadataMarksAdeAuthor = false
    var metadataMarksSideChat = false
    var metadataHostContinuationReason: String?
    var metadataHostContinuationLabel: String?
    var metadataMarksRecoveryHandOff = false
    var metadataMarksRestartResume = false
    var metadataGuestAuthorName: String?
    var metadataBotAuthor: WorkBotAuthor?
    var clientSendId: String?
    var messageId: String?
    var steerId: String?
    var turnId: String?
    var silentTurn: Bool?

    private struct MessageAuthor: Decodable {
      var kind: String?
      var name: String?
    }

    private struct BotLookFields: Decodable {
      var animal: String?
      var color: String?
      var skin: String?
    }

    private struct BotSender: Decodable {
      var kind: String?
      var botId: String?
      var name: String?
      var look: BotLookFields?
    }

    private struct ScheduledWake: Decodable {
      var scheduleId: String?
    }

    private struct HostContinuation: Decodable {
      var reason: String?
      var label: String?
    }

    private struct MetadataKey: CodingKey {
      var stringValue: String
      var intValue: Int? { nil }
      init(_ name: String) { stringValue = name }
      init?(stringValue: String) { self.stringValue = stringValue }
      init?(intValue: Int) { return nil }
    }

    private enum CodingKeys: String, CodingKey {
      case metadata
      case type
      case apiErrorStatus
      case apiErrorStatusSnake = "api_error_status"
      case stopSource
      case stopReason
      case resultTruncatedForMobile
      case resultOriginalBytes
      case resumed
      case readOnly
      case failDetail
      case accountLabel
      case summary
      case clientSendId
      case messageId
      case steerId
      case turnId
      case silentTurn
    }

    /// Each field is decoded on its own tolerant path, never a shared throwing
    /// one. Both are best-effort peeks at an off-contract wire, so one bad
    /// value must not cost us the other: a host sending a non-numeric
    /// `apiErrorStatus` would otherwise fail the whole struct and silently
    /// take `type` down with it, un-deduplicating every legacy subagent twin
    /// in that transcript — a decode fault surfacing as duplicated rows.
    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      type = try? container.decodeIfPresent(String.self, forKey: .type)
      apiErrorStatus = (try? container.decodeIfPresent(Int.self, forKey: .apiErrorStatus))
        ?? (try? container.decodeIfPresent(Int.self, forKey: .apiErrorStatusSnake))
        ?? nil
      stopSource = try? container.decodeIfPresent(String.self, forKey: .stopSource)
      stopReason = try? container.decodeIfPresent(String.self, forKey: .stopReason)
      resultTruncatedForMobile = try? container.decodeIfPresent(Bool.self, forKey: .resultTruncatedForMobile)
      resultOriginalBytes = try? container.decodeIfPresent(Int.self, forKey: .resultOriginalBytes)
      resumed = try? container.decodeIfPresent(Bool.self, forKey: .resumed)
      readOnly = try? container.decodeIfPresent(Bool.self, forKey: .readOnly)
      accountLabel = try? container.decodeIfPresent(String.self, forKey: .accountLabel)
      failDetail = try? container.decodeIfPresent(String.self, forKey: .failDetail)
      summary = try? container.decodeIfPresent(String.self, forKey: .summary)
      clientSendId = (try? container.decodeIfPresent(String.self, forKey: .clientSendId)).flatMap { $0 }
      messageId = (try? container.decodeIfPresent(String.self, forKey: .messageId)).flatMap { $0 }
      steerId = (try? container.decodeIfPresent(String.self, forKey: .steerId)).flatMap { $0 }
      silentTurn = try? container.decodeIfPresent(Bool.self, forKey: .silentTurn)
      turnId = (try? container.decodeIfPresent(String.self, forKey: .turnId)).flatMap { $0 }
      if let metadata = try? container.nestedContainer(keyedBy: MetadataKey.self, forKey: .metadata) {
        metadataMarksAdeAuthor = agentChatAdeAuthoredMetadataKeys.contains { name in
          let key = MetadataKey(name)
          return metadata.contains(key) && (try? metadata.decodeNil(forKey: key)) == false
        }
        let sideChatKey = MetadataKey(agentChatSideChatMetadataKey)
        metadataMarksSideChat = metadata.contains(sideChatKey)
          && (try? metadata.decodeNil(forKey: sideChatKey)) == false
        metadataMarksRecoveryHandOff =
          (try? metadata.decodeIfPresent(String.self, forKey: MetadataKey("kind"))) == "continuity_recovery"
        if let wake = try? metadata.decodeIfPresent(ScheduledWake.self, forKey: MetadataKey("scheduledWake")) {
          metadataMarksRestartResume = workIsRestartResumeScheduleId(wake.scheduleId)
        }
        if let continuation = try? metadata.decodeIfPresent(HostContinuation.self, forKey: MetadataKey("hostContinuation")) {
          metadataHostContinuationReason = continuation.reason ?? ""
          metadataHostContinuationLabel = continuation.label
        }
        if let author = try? metadata.decodeIfPresent(MessageAuthor.self, forKey: MetadataKey("author")),
           author.kind == "guest" {
          metadataGuestAuthorName = (author.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let reply = try? metadata.decodeIfPresent(BotSender.self, forKey: MetadataKey("botReply")),
           let botId = nonEmptyTrimmed(reply.botId) {
          metadataBotAuthor = WorkBotAuthor(botId: botId, name: reply.name, animal: reply.look?.animal, color: reply.look?.color, skin: reply.look?.skin, reply: true)
        } else if let sender = try? metadata.decodeIfPresent(BotSender.self, forKey: MetadataKey("sentBy")),
                  sender.kind == "bot", let botId = nonEmptyTrimmed(sender.botId) {
          metadataBotAuthor = WorkBotAuthor(botId: botId, name: sender.name, animal: nil, color: nil, reply: false)
        }
      }
    }
  }

  private struct SubagentMetadata: Decodable {
    var taskType: String?
    var provider: String?
    var command: String?
    var spawnKind: AgentChatSpawnKind?
    var parentAgentId: String?
    var spawnDepth: Int?
    var resourceLinks: [AgentChatResourceLink]?

    private enum CodingKeys: String, CodingKey {
      case taskType
      case taskTypeSnake = "task_type"
      case provider
      case command
      case spawnKind
      case parentAgentId
      case spawnDepth
      case spawnDepthSnake = "spawn_depth"
      case resourceLinks
      case resourceLinksSnake = "resource_links"
    }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      taskType = try container.decodeIfPresent(String.self, forKey: .taskType)
        ?? container.decodeIfPresent(String.self, forKey: .taskTypeSnake)
      provider = try container.decodeIfPresent(String.self, forKey: .provider)
      command = try container.decodeIfPresent(String.self, forKey: .command)
      spawnKind = try container.decodeIfPresent(AgentChatSpawnKind.self, forKey: .spawnKind)
      parentAgentId = try container.decodeIfPresent(String.self, forKey: .parentAgentId)
      spawnDepth = try container.decodeIfPresent(Int.self, forKey: .spawnDepthSnake)
        ?? container.decodeIfPresent(Int.self, forKey: .spawnDepth)
      resourceLinks = try container.decodeIfPresent([AgentChatResourceLink].self, forKey: .resourceLinks)
        ?? container.decodeIfPresent([AgentChatResourceLink].self, forKey: .resourceLinksSnake)
    }
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try container.decode(String.self, forKey: .sessionId)
    timestamp = try container.decode(String.self, forKey: .timestamp)
    event = try container.decode(AgentChatEvent.self, forKey: .event)
    sequence = try container.decodeIfPresent(Int.self, forKey: .sequence)
    provenance = try container.decodeIfPresent(AgentChatEventProvenance.self, forKey: .provenance)
    let metadata = try? container.decode(SubagentMetadata.self, forKey: .event)
    subagentTaskType = metadata?.taskType
    subagentProvider = metadata?.provider
    subagentCommand = metadata?.command
    subagentSpawnKind = metadata?.spawnKind
    subagentParentAgentId = metadata?.parentAgentId
    subagentSpawnDepth = metadata?.spawnDepth
    subagentResourceLinks = metadata?.resourceLinks
    let rawEvent = try? container.decode(EventRawFields.self, forKey: .event)
    subagentResumed = rawEvent?.resumed
    subagentReadOnly = rawEvent?.readOnly
    apiErrorStatus = rawEvent?.apiErrorStatus
    compactionAccountLabel = rawEvent?.accountLabel
    compactionFailDetail = rawEvent?.failDetail
    compactionSummary = rawEvent?.summary
    isLegacySubagentCompletedFrame = rawEvent?.type == "subagent.completed"
    stopSource = rawEvent?.stopSource
    stopReason = rawEvent?.stopReason
    userMessageWrittenByAde = rawEvent?.type == "user_message" && rawEvent?.metadataMarksAdeAuthor == true
    userMessageFromSideChat = rawEvent?.type == "user_message" && rawEvent?.metadataMarksSideChat == true
    userMessageAdeReason = rawEvent?.type == "user_message" ? rawEvent?.metadataHostContinuationReason : nil
    userMessageAdeReasonLabel = rawEvent?.type == "user_message" ? rawEvent?.metadataHostContinuationLabel : nil
    statusSilentTurn = rawEvent?.type == "status" ? rawEvent?.silentTurn : nil
    userMessageGuestAuthorName = rawEvent?.type == "user_message" ? rawEvent?.metadataGuestAuthorName : nil
    userMessageBotAuthor = rawEvent?.type == "user_message" ? rawEvent?.metadataBotAuthor : nil
    userMessageIsRecoveryHandOff = rawEvent?.type == "user_message" && rawEvent?.metadataMarksRecoveryHandOff == true
    userMessageIsRestartResume = rawEvent?.type == "user_message" && rawEvent?.metadataMarksRestartResume == true
    userMessageClientSendId = rawEvent?.type == "user_message" ? rawEvent?.clientSendId.flatMap { nonEmptyTrimmed($0) } : nil
    userMessageReactionKey = rawEvent?.type == "user_message"
      ? workUserMessageReactionKey(steerId: rawEvent?.steerId, messageId: rawEvent?.messageId, turnId: rawEvent?.turnId)
      : nil
    // Only a host that honoured `mobileChatSlimV1` sets this. A host that did
    // not sends the whole result and no flag, and the row behaves exactly as
    // it does today.
    // Non-nil means "this row is a head slice" — the size may be unknown (0)
    // if a host sent the flag without a count, and losing the fetch
    // affordance over a missing number would strand the rest of the result.
    toolResultFullBytes = rawEvent?.resultTruncatedForMobile == true
      ? max(0, rawEvent?.resultOriginalBytes ?? 0)
      : nil
  }
}

/// Decodes an array element-by-element, dropping elements that fail to decode
/// instead of failing the whole array. Chat-event history arrives as one big
/// snapshot array; a single envelope the phone can't decode (e.g. a host that
/// has since grown a new enum value somewhere inside an event payload) must
/// degrade to "that one event is missing", never "the entire transcript is
/// gone" — the latter strands pending-input cards behind the plain-text
/// fallback and locks the composer.
@propertyWrapper
struct ADELossyArray<Element: Decodable & Equatable>: Decodable, Equatable {
  var wrappedValue: [Element]

  init(wrappedValue: [Element]) {
    self.wrappedValue = wrappedValue
  }

  init(from decoder: Decoder) throws {
    var container = try decoder.unkeyedContainer()
    var elements: [Element] = []
    while !container.isAtEnd {
      if let element = try? container.decode(Element.self) {
        elements.append(element)
      } else if (try? container.decode(RemoteJSONValue.self)) == nil {
        // A failed element decode does not advance the container; consume the
        // raw value to move past it. RemoteJSONValue accepts any JSON, so this
        // only fails on a corrupt stream — bail rather than loop forever.
        break
      }
    }
    wrappedValue = elements
  }
}

extension KeyedDecodingContainer {
  /// An optional field read leniently: nil when it is missing, null, or shaped
  /// differently (a newer brain), so one odd field drops alone instead of
  /// failing the whole object.
  func lenient<T: Decodable>(_ type: T.Type, forKey key: Key) -> T? {
    try? decodeIfPresent(type, forKey: key)
  }
}

struct AgentChatEventHistorySnapshot: Decodable, Equatable {
  var sessionId: String
  @ADELossyArray var events: [AgentChatEventEnvelope]
  var truncated: Bool
  var transcriptTruncated: Bool?
  var windowTruncated: Bool?
  var sessionFound: Bool?
  /// Authoritative "is there older history to page back to?". The host derives
  /// it from the transcript tail read and the merge window rather than from
  /// cursor bookkeeping, so it stays correct when the snapshot was served from
  /// the in-memory ring buffer. Gate the scroll-back affordance on this instead
  /// of on `tailStartOffset > 0`, which can hold a conservative end-of-file
  /// cursor. Older hosts omit it — `nil` means "fall back to the offset rule".
  var hasOlderHistory: Bool?
  var tailStartOffset: Int?
}

struct AgentChatEventHistoryPage: Decodable, Equatable {
  var sessionId: String
  @ADELossyArray var events: [AgentChatEventEnvelope]
  var startOffset: Int
  /// Byte offset of each row in `events`, positionally aligned with it. Absent
  /// on hosts that predate it.
  var envelopeStartOffsets: [Int]?
  var hasMore: Bool
  var sessionFound: Bool
  var unavailable: Bool?

  /// The page with each event stamped with its own offset.
  ///
  /// `events` is a lossy array: a row this build cannot decode is dropped, and
  /// that would shift every later offset onto the wrong row. So the two are
  /// zipped only when their lengths still agree. A dropped row therefore costs
  /// the whole page its hints, which only ever means the host falls back to
  /// scanning — never a hint pointing at the wrong row.
  func stampingEnvelopeOffsets() -> AgentChatEventHistoryPage {
    guard let offsets = envelopeStartOffsets, offsets.count == events.count else { return self }
    var stamped = self
    stamped.events = zip(events, offsets).map { event, offset in
      var copy = event
      copy.sourceOffset = offset >= 0 ? offset : nil
      return copy
    }
    return stamped
  }
}

/// One tool result fetched on demand, after the slim mobile wire delivered
/// only its head slice.
///
/// `found == false` is final ("that result is no longer in the transcript");
/// `unavailable == true` is retryable ("this host could not read it"). The row
/// says different things for the two, so they stay different fields.
struct AgentChatToolResultResponse: Decodable, Equatable {
  var sessionId: String
  var itemId: String
  var result: RemoteJSONValue?
  var resultOriginalBytes: Int?
  var resultOmittedBytes: Int?
  var status: String?
  var tool: String?
  var unavailable: Bool?
  var found: Bool
}

struct AgentChatFileRef: Codable, Equatable, Hashable {
  var path: String
  var type: String
  var url: String? = nil
}

/// Wire form of chat attachments for `chat.send`, `chat.createDraft`,
/// `chat.startLaunch` and `chat.queueLaunchMessage`: `path` + `type`, plus
/// `url` only when it is non-empty.
func chatAttachmentArgs(_ attachments: [AgentChatFileRef]) -> [[String: Any]] {
  attachments.map { ref in
    var entry: [String: Any] = ["path": ref.path, "type": ref.type]
    if let url = ref.url, !url.isEmpty { entry["url"] = url }
    return entry
  }
}

/// One row of `chat.listMentionSuggestions` (`ChatMentionSuggestion` in
/// apps/desktop/src/shared/types/chatMentions.ts). `kind` stays a string so a
/// newer host's kind decodes and is skipped instead of failing the whole list.
struct ChatMentionSuggestionRow: Codable, Equatable {
  var kind: String
  var id: String
  var title: String
  var subtitle: String?
  var lastActivityAt: Double?
}

struct ChatMentionSuggestionResult: Codable, Equatable {
  var suggestions: [ChatMentionSuggestionRow]
}

/// What a thread comment points at. Mirrors `ChatThreadCommentAnchor` in
/// `apps/desktop/src/shared/threadComments.ts`. An unknown `kind` fails to
/// decode, and the list decoder skips that one comment.
enum ChatThreadCommentAnchor: Equatable {
  case text(quote: String, prefix: String, suffix: String)
  case tableRow(tableIndex: Int, rowIndex: Int, headers: [String], cells: [String])
  case media(mediaKind: String, source: String, label: String, mediaIndex: Int)
}

extension ChatThreadCommentAnchor: Decodable {
  private enum CodingKeys: String, CodingKey {
    case kind, quote, prefix, suffix, tableIndex, rowIndex, headers, cells
    case mediaKind, source, label, mediaIndex
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decode(String.self, forKey: .kind)
    switch kind {
    case "text":
      self = .text(
        quote: try container.decodeIfPresent(String.self, forKey: .quote) ?? "",
        prefix: try container.decodeIfPresent(String.self, forKey: .prefix) ?? "",
        suffix: try container.decodeIfPresent(String.self, forKey: .suffix) ?? ""
      )
    case "table_row":
      self = .tableRow(
        tableIndex: try container.decodeIfPresent(Int.self, forKey: .tableIndex) ?? 0,
        rowIndex: try container.decodeIfPresent(Int.self, forKey: .rowIndex) ?? 0,
        headers: try container.decodeIfPresent([String].self, forKey: .headers) ?? [],
        cells: try container.decodeIfPresent([String].self, forKey: .cells) ?? []
      )
    case "media":
      self = .media(
        mediaKind: try container.decodeIfPresent(String.self, forKey: .mediaKind) ?? "image",
        source: try container.decodeIfPresent(String.self, forKey: .source) ?? "",
        label: try container.decodeIfPresent(String.self, forKey: .label) ?? "",
        mediaIndex: try container.decodeIfPresent(Int.self, forKey: .mediaIndex) ?? 0
      )
    default:
      throw DecodingError.dataCorruptedError(
        forKey: .kind,
        in: container,
        debugDescription: "Unknown thread comment anchor kind \(kind)"
      )
    }
  }

  /// The words the comment quotes. A table row reads "Header: cell | …" and
  /// an image or video reads "[image “label”: source]", the same as
  /// `threadCommentQuoteText` on the host.
  var quoteText: String {
    switch self {
    case .text(let quote, _, _):
      return quote
    case .tableRow(_, _, let headers, let cells):
      return cells.enumerated().map { index, cell in
        let header = index < headers.count
          ? headers[index].trimmingCharacters(in: .whitespacesAndNewlines)
          : ""
        return header.isEmpty ? cell : "\(header): \(cell)"
      }
      .joined(separator: " | ")
    case .media(let mediaKind, let source, let label, _):
      let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? "[\(mediaKind): \(source)]" : "[\(mediaKind) \u{201C}\(trimmed)\u{201D}: \(source)]"
    }
  }
}

/// A note the user pinned to part of an agent reply, pending until a send
/// carries it. The phone creates (text quotes only), lists, edits, holds and
/// deletes these.
struct ChatThreadComment: Decodable, Equatable, Identifiable {
  var id: String
  var sessionId: String
  var messageKey: String
  var messageExcerpt: String
  var anchor: ChatThreadCommentAnchor
  var body: String
  /// False = held: stays in the thread and does not go with the next send.
  var includeInNextSend: Bool
  var createdAt: String
  var updatedAt: String
}

/// How a draft is armed. A plain draft is just unsent composer state; a
/// `scheduled` draft additionally carries a fire time and is delivered as a
/// real user turn by whichever machine owns the target chat.
enum DraftKind: String, Codable, Equatable {
  case draft
  case scheduled

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    // A kind from a newer host reads as a plain draft rather than dropping the
    // whole list that carries it.
    self = DraftKind(rawValue: raw) ?? .draft
  }
}

enum DraftStatus: String, Codable, Equatable {
  /// Plain draft; nothing is armed.
  case draft
  /// Armed and waiting for its fire time.
  case scheduled
  /// Claimed by the owning machine; the send is in flight.
  case sending
  /// Delivered.
  case sent
  /// The fire time passed and the policy refused to deliver late.
  case missed
  /// Delivery cannot proceed until the user acts.
  case blocked
  /// Cancelled by the user or an agent.
  case cancelled
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = DraftStatus(rawValue: raw) ?? .unknown
  }
}

/// What happens when a scheduled send's fire time arrives and it cannot go out.
enum DraftDeliveryPolicy: String, Codable, Equatable, CaseIterable, Identifiable {
  /// Deliver as soon as a machine can, however late.
  case wait
  /// Skip the send once its moment has passed.
  case strict
  /// Deliver late, but only inside the grace window.
  case grace

  var id: String { rawValue }

  var title: String {
    switch self {
    case .wait: return "Wait for me"
    case .strict: return "Strict"
    case .grace: return "Grace window"
    }
  }

  var detail: String {
    switch self {
    case .wait: return "Send as soon as a machine can, even if that is late."
    case .strict: return "Skip the send if the moment has passed."
    case .grace: return "Send late, but only within the grace window."
    }
  }

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = DraftDeliveryPolicy(rawValue: raw) ?? .wait
  }
}

/// Where a scheduled send goes: a chat that already exists, or a new chat.
enum DraftTargetKind: String, Codable, Equatable {
  case existing
  case new

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = DraftTargetKind(rawValue: raw) ?? .existing
  }
}

/// Who armed the send. Agents are first-class here.
enum DraftScheduledBy: String, Codable, Equatable {
  case user
  case agent

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = DraftScheduledBy(rawValue: raw) ?? .user
  }
}

/// A draft: unsent composer state that survives across machines, optionally
/// armed as a scheduled send. Mirrors `DraftEntry` in
/// `apps/desktop/src/shared/types/chat.ts`.
struct DraftEntry: Codable, Equatable, Identifiable {
  var id: String
  var text: String
  var attachments: [AgentChatFileRef]?
  var attachmentCount: Int?
  var attachmentsAvailable: Bool?
  var provider: String?
  var modelId: String?
  /// The runtime-facing model string; a new chat cannot start without one.
  var model: String?
  var createdAt: String
  var updatedAt: String?
  /// Absent on a pre-scheduling ADE runtime — treat as "draft".
  var kind: DraftKind?
  var status: DraftStatus?
  /// ISO fire time, meaning the target machine's local time.
  var scheduledAt: String?
  var deliveryPolicy: DraftDeliveryPolicy?
  /// Only meaningful with `deliveryPolicy: "grace"`.
  var graceSeconds: Int?
  var targetKind: DraftTargetKind?
  var targetSessionId: String?
  var targetLaneId: String?
  /// The machine whose local time and chat the send belongs to.
  var targetMachineKey: String?
  /// The chat this draft was written in, used as a default target hint.
  var originSessionId: String?
  var permissionMode: String?
  var thinking: String?
  var scheduledBy: DraftScheduledBy?
  /// Set only when `scheduledBy` is "agent".
  var scheduledBySessionId: String?
  var firedAt: String?
  /// Why a scheduled draft is blocked or missed, for the Needs-you row.
  var lastError: String?

  var resolvedAttachments: [AgentChatFileRef] {
    attachments ?? []
  }

  var resolvedAttachmentCount: Int {
    attachmentCount ?? resolvedAttachments.count
  }

  var imagesUnavailable: Bool {
    attachmentsAvailable == false && resolvedAttachmentCount > 0
  }

  var resolvedKind: DraftKind { kind ?? .draft }

  var resolvedStatus: DraftStatus { status ?? .draft }

  var isScheduled: Bool { resolvedKind == .scheduled }

  /// A send that needs the user: blocked, or a window it missed.
  var needsYou: Bool {
    isScheduled && (resolvedStatus == .blocked || resolvedStatus == .missed)
  }

  var scheduledDate: Date? { scheduledAt.flatMap(workParsedDate) }
}

/// The schedule a draft is armed with, as sent to `chat.createDraft` /
/// `chat.updateDraft`. Mirrors `DraftScheduleInput` in `shared/types/chat.ts`.
struct DraftScheduleInput: Equatable {
  /// ISO-8601 with an explicit offset or Z. Must be in the future.
  var scheduledAt: String
  var targetKind: DraftTargetKind
  var targetSessionId: String?
  var targetLaneId: String?
  var targetMachineKey: String?
  var deliveryPolicy: DraftDeliveryPolicy = .wait
  var graceSeconds: Int?
  var provider: String?
  var modelId: String?
  /// The runtime-facing model string; a new chat cannot start without one.
  var model: String?
  var permissionMode: String?
  var thinking: String?
  var scheduledBy: DraftScheduledBy?
  var scheduledBySessionId: String?

  var args: [String: Any] {
    var out: [String: Any] = [
      "scheduledAt": scheduledAt,
      "targetKind": targetKind.rawValue,
      "deliveryPolicy": deliveryPolicy.rawValue,
    ]
    if let targetSessionId { out["targetSessionId"] = targetSessionId }
    if let targetLaneId { out["targetLaneId"] = targetLaneId }
    if let targetMachineKey { out["targetMachineKey"] = targetMachineKey }
    if let graceSeconds { out["graceSeconds"] = graceSeconds }
    if let provider { out["provider"] = provider }
    if let modelId { out["modelId"] = modelId }
    if let model { out["model"] = model }
    if let permissionMode { out["permissionMode"] = permissionMode }
    if let thinking { out["thinking"] = thinking }
    if let scheduledBy { out["scheduledBy"] = scheduledBy.rawValue }
    if let scheduledBySessionId { out["scheduledBySessionId"] = scheduledBySessionId }
    return out
  }
}

/// A finished child's label in its parent: its title, plus where it ran when
/// that is another machine ("Fix tests · on Mac mini"). Shared by the live
/// decoder and the replay parser so both read the same.
func spawnCompletionDisplayLabel(title: String, machineName: String?) -> String {
  guard let machine = machineName?.trimmingCharacters(in: .whitespacesAndNewlines), !machine.isEmpty else {
    return title
  }
  return "\(title) · on \(machine)"
}

private struct AgentChatSpawnCompletionPayload: Decodable {
  var childSessionId: String
  var childTitle: String
  var spawnKind: AgentChatSpawnKind
  var childTurnId: String?
  var status: AgentChatSubagentStatus
  var summary: String?
  /// Set when the child ran on another machine than the parent.
  var childMachineName: String?

  var displayLabel: String {
    spawnCompletionDisplayLabel(title: childTitle, machineName: childMachineName)
  }

  func event(fallbackTurnId: String?) -> AgentChatEvent {
    let resolvedSummary = summary?.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackSummary: String
    switch status {
    case .completed: fallbackSummary = "Subagent turn finished."
    case .failed: fallbackSummary = "Turn failed."
    case .stopped: fallbackSummary = "Stopped before finishing."
    case .unknown: fallbackSummary = "Subagent turn ended."
    }
    return .subagentResult(
      taskId: "chat:\(childSessionId)",
      agentId: childSessionId,
      agentType: nil,
      parentAgentId: nil,
      parentToolUseId: nil,
      status: status,
      summary: resolvedSummary.flatMap { $0.isEmpty ? nil : $0 } ?? fallbackSummary,
      usage: nil,
      label: displayLabel,
      model: nil,
      reasoningEffort: nil,
      turnId: childTurnId ?? fallbackTurnId,
      stopSource: nil,
      stopReason: nil
    )
  }
}

/// The `metadata` markers of a `user_message` that ADE wrote for the user.
/// The same list as desktop `isReaderAuthoredMessage`; keep the two the same.
/// `metadata.sideChat` on a message a side chat sent to its main chat.
let agentChatSideChatMetadataKey = "sideChat"

/// The reactions the person may put on one of the CTO's messages, each with
/// what it means. The same as desktop `CHAT_REACTION_MEANINGS`.
let chatReactionMeanings: [String: String] = [
  "👍": "got it",
  "👎": "not this",
  "❤️": "thanks",
  "😂": "funny",
  "🎉": "celebrate",
  "✅": "done",
  "👀": "looking into it",
  "😢": "sorry",
  "🔥": "fire",
  "🚀": "ship it",
  "💯": "100% agree",
  "🙌": "nice work",
  "👏": "well done",
  "🤔": "thinking",
  "😮": "surprised",
  "🙏": "please",
  "💡": "good idea",
  "⚡": "urgent",
  "🎯": "spot on",
  "🛠️": "needs work",
  "🐛": "bug",
  "⚠️": "careful",
  "❓": "question",
  "🫶": "appreciate it",
]

/// The quick-row emojis shown first in the picker (desktop `CHAT_REACTION_QUICK_EMOJIS`).
let chatReactionQuickEmojis: [String] = ["👍", "👎", "❤️", "😂", "🎉", "✅", "👀", "😢"]

/// Additional emojis behind the "More emoji" menu (desktop `CHAT_REACTION_MORE_EMOJIS`).
let chatReactionMoreEmojis: [String] = [
  "🔥", "🚀", "💯", "🙌", "👏", "🤔", "😮", "🙏",
  "💡", "⚡", "🎯", "🛠️", "🐛", "⚠️", "❓", "🫶",
]

/// The reactions the CTO may put on the person's message (`react`): original 7.
/// The same as desktop `CTO_REACTION_MEANINGS`.
let ctoReactionMeanings: [String: String] = [
  "👍": "got it",
  "👀": "looking into it",
  "✅": "done",
  "🎉": "celebrate",
  "❤️": "thanks",
  "😂": "funny",
  "😢": "sorry",
]

/// All person reactions in picker order (desktop `CHAT_REACTION_EMOJIS`).
let chatReactionEmojis: [String] = chatReactionQuickEmojis + chatReactionMoreEmojis

/// Which earlier user message a scout reply is answering (desktop `AgentChatReplyTo`).
struct WorkChatReplyTo: Codable, Equatable, Hashable {
  var targetKey: String
  var preview: String
}

/// One quoted part of a scout message that the person reacted to (desktop `ChatReactionPart`).
struct WorkChatReactionPart: Codable, Equatable, Hashable {
  var id: String
  var quote: String
}

/// One active reaction on a specific part of a scout message (desktop `ChatAssistantPartReaction`).
struct WorkAssistantPartReaction: Equatable, Hashable, Identifiable {
  var id: String
  var quote: String
  var emoji: String
}

/// Stable FNV-1a 32-bit hex id for a reaction part quote (identical to desktop `assistantReactionPartId`).
func workAssistantReactionPartId(_ quote: String) -> String {
  let normalized = quote.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
  var hash: UInt32 = 0x811c9dc5
  for unit in normalized.utf16 {
    hash ^= UInt32(unit & 0xff)
    hash = hash &* 0x01000193
    if unit > 0xff {
      hash ^= UInt32((unit >> 8) & 0xff)
      hash = hash &* 0x01000193
    }
  }
  return String(format: "p:%08x", hash)
}

func workNormalizedChatReactionPart(id: String? = nil, quote: String?) -> WorkChatReactionPart? {
  guard let quote else { return nil }
  let flat = quote.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  guard !flat.isEmpty else { return nil }
  // Matches desktop `MAX_CHAT_REACTION_PART_QUOTE_CHARS = 280` (Unicode scalar / Character cap).
  let capped = flat.count > 280 ? String(flat.prefix(280)) + "…" : flat
  let trimmedId = id?.trimmingCharacters(in: .whitespacesAndNewlines)
  let partId = (trimmedId?.isEmpty == false && (trimmedId?.count ?? 0) <= 128) ? trimmedId! : workAssistantReactionPartId(capped)
  return WorkChatReactionPart(id: partId, quote: capped)
}

/// The set's spelling of an emoji, ignoring variation selectors ("❤" and
/// "❤️" are the same heart). Nil for anything outside the set. The same as
/// desktop `normalizeChatReactionEmoji`.
func normalizedChatReactionEmoji(_ value: String?) -> String? {
  guard let value else { return nil }
  let bare = value.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\u{FE0F}", with: "")
  guard !bare.isEmpty else { return nil }
  return chatReactionEmojis.first { $0.replacingOccurrences(of: "\u{FE0F}", with: "") == bare }
}

/// The key an `assistant_message_reaction` names a CTO `text` event by: its
/// message id, else its item id, else its turn (each trimmed), then `#` and
/// the text phase when it has one (a Codex commentary and its answer can
/// share a message id). A merged message keeps its first fragment's key. The
/// same as desktop `assistantMessageReactionKey`; keep the two the same.
func workAssistantMessageReactionKey(messageId: String?, itemId: String?, turnId: String?, phase: String?) -> String? {
  let base: String
  if let messageId = nonEmptyTrimmed(messageId) {
    base = "message:\(messageId)"
  } else if let itemId = nonEmptyTrimmed(itemId) {
    base = "item:\(itemId)"
  } else if let turnId = nonEmptyTrimmed(turnId) {
    base = "turn:\(turnId)"
  } else {
    return nil
  }
  guard let phase = nonEmptyTrimmed(phase) else { return base }
  return "\(base)#\(phase)"
}

/// The key desktop hangs a thread comment off: `sceneRowIdentity` in
/// `apps/desktop/src/shared/chatScene.ts`; keep the two the same. Nil when the
/// event names neither a message nor a turn item, where desktop falls back to
/// a render key the phone cannot know, so the phone offers no comment there.
func workThreadCommentMessageKey(messageId: String?, turnId: String?, itemId: String?) -> String? {
  if let messageId = nonEmptyTrimmed(messageId) { return "message:\(messageId)" }
  if let turnId = nonEmptyTrimmed(turnId), let itemId = nonEmptyTrimmed(itemId) {
    return "item:\(turnId):\(itemId)"
  }
  return nil
}

/// The key a `user_message_reaction` names its message by: its steer id, else
/// its message id, else its turn (each trimmed). Nil for a message with none.
/// The same as desktop `userMessageReactionKey`; keep the two the same.
func workUserMessageReactionKey(steerId: String?, messageId: String?, turnId: String?) -> String? {
  if let steerId = nonEmptyTrimmed(steerId) { return "steer:\(steerId)" }
  if let messageId = nonEmptyTrimmed(messageId) { return "message:\(messageId)" }
  if let turnId = nonEmptyTrimmed(turnId) { return "turn:\(turnId)" }
  return nil
}

/// A scout that wrote a `user_message` (desktop `FoldedMessage.bot`): its id,
/// its name and the look the host saved with the row (nil: the registry's,
/// or the one its id gives).
struct WorkBotAuthor: Equatable, Hashable {
  var botId: String
  var displayName: String
  var animal: String?
  var color: String?
  var skin: String?
  /// Its answer to an ask this chat made (`botReply`), not a scout asking.
  var reply: Bool

  init(botId: String, name: String?, animal: String?, color: String?, skin: String? = nil, reply: Bool) {
    self.botId = botId
    let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    displayName = trimmed.isEmpty ? botId : trimmed
    self.animal = animal
    self.color = color
    self.skin = skin
    self.reply = reply
  }

  /// Parses `metadata.botReply`, else `metadata.sentBy` with `kind: "bot"`.
  init?(metadata: [String: Any]) {
    if let reply = metadata["botReply"] as? [String: Any], let botId = nonEmptyTrimmed(reply["botId"] as? String) {
      let look = reply["look"] as? [String: Any]
      self.init(botId: botId, name: reply["name"] as? String, animal: look?["animal"] as? String, color: look?["color"] as? String, skin: look?["skin"] as? String, reply: true)
      return
    }
    if let sender = metadata["sentBy"] as? [String: Any], sender["kind"] as? String == "bot",
       let botId = nonEmptyTrimmed(sender["botId"] as? String) {
      self.init(botId: botId, name: sender["name"] as? String, animal: nil, color: nil, reply: false)
      return
    }
    return nil
  }
}

let agentChatAdeAuthoredMetadataKeys = [
  "boardMove", "prWatchWake", "terminalWatchWake", "scheduledWake", "spawnCompletion",
  "agentRelay", "hostContinuation", "usageLimitResume", "automationRun",
]

private struct AgentChatSpawnCompletionContainer: Decodable {
  var spawnCompletion: AgentChatSpawnCompletionPayload?
}

/// `metadata.prWatchWake` on a PR Watch / Ship wake, or
/// `metadata.terminalWatchWake` on a terminal watch wake. Only the card matters
/// here: the wake renders as that card, never as a user bubble.
private struct AgentChatPrWatchWakeContainer: Decodable {
  struct Wake: Decodable {
    var card: AgentChatAdeCardPayload?
  }
  var prWatchWake: Wake?
  var terminalWatchWake: Wake?
}

enum AgentChatEvent: Decodable, Equatable {
  case userMessage(text: String, attachments: [AgentChatFileRef]?, turnId: String?, steerId: String?, deliveryState: String?, processed: Bool?)
  case userMessageResolution(
    steerId: String,
    action: String,
    state: String,
    resolvedAt: String,
    replacementMessageId: String?,
    turnId: String?
  )
  /// CTO only: an emoji the CTO put on the person's message instead of a
  /// reply. `targetKey` is `workUserMessageReactionKey` of that message; the
  /// newest reaction per key wins. Draws on the bubble, never as a row.
  case userMessageReaction(targetKey: String, emoji: String, turnId: String?)
  /// CTO only: what one turn changed in its rules, skills or notes, one row
  /// with an Undo per change. An Undo re-sends the same `learnId` with that
  /// change marked undone; the newest copy draws in the first one's place.
  case ctoLearned(learnId: String, changes: [CtoLearnedChange], turnId: String?)
  /// CTO only: the person's emoji on one of the CTO's messages. `targetKey`
  /// is `workAssistantMessageReactionKey` of that message; the newest per key
  /// wins. Starts no turn, draws under the message, never as a row.
  case assistantMessageReaction(targetKey: String, emoji: String?, removed: Bool = false, part: WorkChatReactionPart? = nil)
  case text(text: String, messageId: String?, turnId: String?, itemId: String?, phase: String? = nil, replyTo: WorkChatReplyTo? = nil)
  case toolCall(tool: String, args: RemoteJSONValue, itemId: String, logicalItemId: String?, parentItemId: String?, turnId: String?)
  case toolResult(tool: String, result: RemoteJSONValue, itemId: String, logicalItemId: String?, parentItemId: String?, turnId: String?, status: String?, sources: [AgentChatSourceRef]?, sourceRefsOmittedForMobile: Int?)
  case fileChange(path: String, diff: String, kind: AgentChatFileChangeKind, itemId: String, logicalItemId: String?, turnId: String?, status: String?)
  case command(command: String, cwd: String, output: String, itemId: String, logicalItemId: String?, turnId: String?, exitCode: Int?, durationMs: Int?, status: String)
  case plan(steps: [AgentChatPlanStep], turnId: String?, explanation: String?, state: String?, streamingText: String?)
  case reasoning(text: String, turnId: String?, itemId: String?, summaryIndex: Int?)
  case approvalRequest(itemId: String, logicalItemId: String?, kind: AgentChatApprovalRequestKind, description: String, turnId: String?, detail: RemoteJSONValue?)
  case pendingInputResolved(itemId: String, resolution: String, turnId: String?)
  case status(turnStatus: AgentChatTurnStatus, turnId: String?, message: String?)
  case delegationState(contract: RemoteJSONValue, message: String?, turnId: String?)
  case error(message: String, detail: String?, turnId: String?, itemId: String?, errorInfo: RemoteJSONValue?)
  case done(turnId: String, status: AgentChatTurnStatus, model: String?, modelId: String?, usage: AgentChatTurnUsage?, costUsd: Double?, terminalReason: String? = nil)
  case tokens(turnId: String, itemId: String?, inputTokens: Int?, outputTokens: Int?, cacheReadTokens: Int?, cacheWriteTokens: Int?, contextWindow: Int?)
  case codexTokenUsage(usage: AgentChatCodexThreadTokenUsage, turnId: String?)
  case contextUsage(usage: AgentChatContextUsage, turnId: String?, origin: String?, state: String?, sampleId: Int?)
  case conversationReset(newConversationId: String)
  case interruptReceipt(stillQueuedUuids: [String], cancelledUuids: [String]?)
  /// The host's staged-queue order after a reorder (`queue_reordered`).
  case queueReordered(steerIds: [String])
  case commandLifecycle(commandUuid: String, status: String, preview: String?, steerId: String?, turnId: String?)
  case claudeGoalUpdated(goal: AgentChatClaudeGoal, turnId: String?)
  case claudeGoalCleared(turnId: String?)
  /// The chat's goal for every provider without a record of its own
  /// (`goal_updated`). A goal that is not live reads as cleared.
  case goalUpdated(goal: ChatGoal, turnId: String?)
  case goalCleared(turnId: String?)
  case activity(activity: AgentChatActivityKind, detail: String?, turnId: String?)
  case stepBoundary(stepNumber: Int, turnId: String?)
  case todoUpdate(items: [AgentChatTodoItem], turnId: String?)
  case subagentStarted(taskId: String, agentId: String?, agentType: String?, provider: String?, parentAgentId: String?, parentToolUseId: String?, description: String, background: Bool?, label: String?, model: String?, reasoningEffort: String?, turnId: String?)
  case subagentProgress(taskId: String, agentId: String?, agentType: String?, parentAgentId: String?, parentToolUseId: String?, description: String?, summary: String, usage: AgentChatSubagentUsage?, lastToolName: String?, label: String?, model: String?, reasoningEffort: String?, turnId: String?)
  case subagentResult(taskId: String, agentId: String?, agentType: String?, parentAgentId: String?, parentToolUseId: String?, status: AgentChatSubagentStatus, summary: String, usage: AgentChatSubagentUsage?, label: String?, model: String?, reasoningEffort: String?, turnId: String?, stopSource: String?, stopReason: String?)
  case scheduledWorkUpdate(id: String, kind: String, status: String, origin: String?, title: String?, summary: String?, prompt: String?, reason: String?, cron: String?, nextRunAt: String?, lastRunAt: String?, firedAt: String?, late: Bool?, recurring: Bool?, durable: Bool?, sourceToolUseId: String?, sourceTaskId: String?, turnId: String?, error: String?)
  case transcriptRetraction(messageIds: [String], reason: String?, replacementMessageId: String?, turnId: String?)
  case structuredQuestion(question: String, options: [AgentChatStructuredQuestionOption]?, itemId: String, turnId: String?)
  case toolUseSummary(summary: String, toolUseIds: [String], turnId: String?)
  case contextCompact(
    trigger: AgentChatContextCompactTrigger,
    preTokens: Int?,
    postTokens: Int?,
    durationMs: Int?,
    provider: String?,
    sessionCompactionCount: Int?,
    compactionId: String?,
    state: AgentChatContextCompactState?,
    turnId: String?
  )
  case codexContextCompaction(
    state: AgentChatContextCompactState,
    trigger: AgentChatContextCompactTrigger,
    turnId: String,
    compactionId: String?
  )
  case codexSafetyBuffering(state: CodexSafetyBufferingState, turnId: String?)
  case codexModerationMetadata(metadata: CodexModerationMetadata, turnId: String?)
  case turnDiagnostics(
    turnId: String?,
    moderationChecks: Int?,
    optionalIntegrationFailures: [AgentChatOptionalIntegrationFailure]?
  )
  case codexSleep(itemId: String, turnId: String?, durationMs: Int?, status: String)
  case codexTurnStalled(
    turnId: String,
    threadId: String?,
    reason: String,
    message: String,
    recoveryOptions: [String]?,
    sourceSessionId: String?,
    detectedAt: String?,
    turnStartedAt: String?,
    lastProgressAt: String?,
    automaticRecoveryAttempted: Bool?
  )
  case turnHealth(
    provider: String,
    turnId: String,
    state: String,
    reason: String,
    message: String,
    turnStartedAt: String,
    lastProgressAt: String,
    detectedAt: String,
    recoveryCount: Int,
    supportedActions: [String],
    automaticRecoveryAttempted: Bool,
    sourceSessionId: String?
  )
  case codexTurnRecovery(
    turnId: String,
    action: String,
    state: String,
    message: String,
    automatic: Bool,
    at: String
  )
  case turnRecovery(
    provider: String,
    turnId: String,
    action: String,
    state: String,
    message: String,
    automatic: Bool,
    at: String,
    recoveryCount: Int
  )
  case codexThreadDeleted(threadId: String, turnId: String?)
  case systemNotice(noticeKind: AgentChatNoticeKind, message: String, detail: RemoteJSONValue?, turnId: String?, steerId: String?)
  case completionReport(report: ChatCompletionReport, turnId: String?)
  case sources(refs: [AgentChatSourceRef], itemId: String?, turnId: String?, omittedForMobile: Int?)
  case webSearch(query: String, action: String?, actions: [CodexWebSearchAction]?, results: [CodexWebSearchResult]?, resultsTotal: Int?, itemId: String, logicalItemId: String?, turnId: String?, status: String)
  case codexImageGeneration(itemId: String, turnId: String?, prompt: String?, revisedPrompt: String?, result: String?, savedPath: String?, resultOriginalBytes: Int?, resultOmittedBytes: Int?, status: String)
  case codexImageView(itemId: String, turnId: String?, path: String?, url: String?, title: String?, urlOriginalBytes: Int?, urlOmittedBytes: Int?, status: String)
  case autoApprovalReview(targetItemId: String, reviewStatus: AgentChatAutoApprovalReviewStatus, action: String?, review: String?, turnId: String?, verdict: AgentChatAutoReviewDetail? = nil)
  case promptSuggestion(suggestion: String, turnId: String?)
  case planText(text: String, turnId: String?, itemId: String?)
  /// A completed provider/model transition recorded in this chat's transcript.
  case modelHandoff(fromProvider: String, toProvider: String, fromModelId: String?, toModelId: String?, turnId: String?)
  /// Generic emittable chat card (`apps/desktop/src/shared/adeCard.ts`). The
  /// whole payload rides in one already-normalized model so this union member
  /// never has to grow when the wire contract adds a field.
  case adeCard(card: WorkAdeCardModel)
  case unknown(type: String)
}

/// Wire DTO for the `ade_card` event body.
///
/// Every field is optional and every container decode is guarded: an
/// unrecognized `variant`, a malformed metric, or an entirely new field must
/// degrade to fallback text, never fail the event and drop the row.
struct AgentChatAdeCardPayload: Decodable, Equatable {
  var cardId: String? = nil
  var variant: String? = nil
  var state: String? = nil
  var title: String? = nil
  var subtitle: String? = nil
  var metrics: [AgentChatAdeCardMetric]? = nil
  var rows: [AgentChatAdeCardRow]? = nil
  var progress: AgentChatAdeCardProgress? = nil
  var navTarget: AgentChatAdeCardNavTarget? = nil
  var actions: [AgentChatAdeCardAction]? = nil
  var fallbackText: String? = nil
  var turnId: String? = nil
  var durationMs: Int? = nil
  var degradedReason: String? = nil
  var stale: Bool? = nil
  var rowsTruncated: Int? = nil

  /// Last-resort body for a payload that could not be decoded at all.
  static let empty = AgentChatAdeCardPayload()

  private enum CodingKeys: String, CodingKey {
    case cardId, variant, state, title, subtitle
    case metrics, rows, progress, navTarget, actions, fallbackText, turnId
    case durationMs, degradedReason, stale, rowsTruncated
  }

  init() {}

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    cardId = try? container.decodeIfPresent(String.self, forKey: .cardId)
    variant = try? container.decodeIfPresent(String.self, forKey: .variant)
    state = try? container.decodeIfPresent(String.self, forKey: .state)
    title = try? container.decodeIfPresent(String.self, forKey: .title)
    subtitle = try? container.decodeIfPresent(String.self, forKey: .subtitle)
    metrics = try? container.decodeIfPresent([AgentChatAdeCardMetric].self, forKey: .metrics)
    rows = try? container.decodeIfPresent([AgentChatAdeCardRow].self, forKey: .rows)
    progress = try? container.decodeIfPresent(AgentChatAdeCardProgress.self, forKey: .progress)
    navTarget = try? container.decodeIfPresent(AgentChatAdeCardNavTarget.self, forKey: .navTarget)
    actions = try? container.decodeIfPresent([AgentChatAdeCardAction].self, forKey: .actions)
    fallbackText = try? container.decodeIfPresent(String.self, forKey: .fallbackText)
    turnId = try? container.decodeIfPresent(String.self, forKey: .turnId)
    durationMs = try? container.decodeIfPresent(Int.self, forKey: .durationMs)
    degradedReason = try? container.decodeIfPresent(String.self, forKey: .degradedReason)
    stale = try? container.decodeIfPresent(Bool.self, forKey: .stale)
    rowsTruncated = try? container.decodeIfPresent(Int.self, forKey: .rowsTruncated)
  }
}

struct AgentChatAdeCardMetric: Decodable, Equatable {
  var label: String?
  var value: String?
  var tone: String?
}

struct AgentChatAdeCardRow: Decodable, Equatable {
  /// Stable identity within the card (a `lane_setup` row's stage id). Readers
  /// match on this alone: every host that writes `lane_setup` cards sends it,
  /// and `text` is display copy that may be reworded.
  var key: String? = nil
  var icon: String? = nil
  var text: String? = nil
  var detail: String? = nil
  var tone: String? = nil

  private enum CodingKeys: String, CodingKey {
    case key, icon, text, detail, tone
  }

  init(key: String? = nil, icon: String? = nil, text: String? = nil, detail: String? = nil, tone: String? = nil) {
    self.key = key
    self.icon = icon
    self.text = text
    self.detail = detail
    self.tone = tone
  }

  /// Field-by-field so one mistyped value (a numeric `key` from a newer host)
  /// drops that field, not the row and with it the whole `rows` array.
  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    key = try? container.decodeIfPresent(String.self, forKey: .key)
    icon = try? container.decodeIfPresent(String.self, forKey: .icon)
    text = try? container.decodeIfPresent(String.self, forKey: .text)
    detail = try? container.decodeIfPresent(String.self, forKey: .detail)
    tone = try? container.decodeIfPresent(String.self, forKey: .tone)
  }
}

struct AgentChatAdeCardProgress: Decodable, Equatable {
  var passed: Int?
  var failed: Int?
  var running: Int?
  var queued: Int?
}

struct AgentChatAdeCardAction: Decodable, Equatable {
  var id: String?
  var label: String?
  var kind: String?
}

/// Mirrors the `AppNavigationTarget` shapes the desktop emits. Flat rather than
/// an enum so an unknown `kind` still decodes and is simply dropped later.
struct AgentChatAdeCardNavTarget: Decodable, Equatable {
  var kind: String?
  var sessionId: String?
  var laneId: String?
  var path: String?
  var line: Int?
  var sha: String?
  var artifactId: String?
  var repoOwner: String?
  var repoName: String?
  var prNumber: Int?
  var detailTab: String?
  var branch: String?
  var issueIdentifier: String?
}

extension AgentChatEvent {
  private enum CodingKeys: String, CodingKey {
    case type
    case text
    case displayText
    case attachments
    case turnId
    case steerId
    case deliveryState
    case processed
    case resolvedAt
    case replacementMessageId
    case targetKey
    case emoji
    case learnId
    case changes
    case messageId
    case itemId
    case phase
    case streamingText
    case logicalItemId
    case parentItemId
    case tool
    case mcp
    case args
    case result
    case sources
    case sourceRefsOmittedForMobile
    case path
    case diff
    case kind
    case requestKind
    case command
    case cwd
    case output
    case exitCode
    case durationMs
    case steps
    case explanation
    case summary
    case summaryIndex
    case description
    case detail
    case turnStatus
    case contract
    case message
    case reason
    case errorInfo
    case status
    case model
    case modelId
    case label
    case reasoningEffort
    case usage
    case tokens
    case costUsd
    case terminalReason
    case inputTokens
    case outputTokens
    case cacheReadTokens
    case cacheWriteTokens
    case contextWindow
    case activity
    case stepNumber
    case items
    case taskId
    case agentId
    case agentType
    case parentAgentId
    case parentToolUseId
    case stopSource
    case stopReason
    case background
    case lastToolName
    case question
    case options
    case id
    case origin
    case sampleId
    case newConversationId
    case stillQueuedUuids
    case cancelledUuids
    case steerIds
    case recoveryId
    case restoredSteers
    case messageCount
    case expiresAt
    case stopMode
    case commandUuid
    case preview
    case goal
    case title
    case prompt
    case cron
    case nextRunAt
    case lastRunAt
    case firedAt
    case late
    case recurring
    case durable
    case sourceToolUseId
    case sourceTaskId
    case error
    case messageIds
    case toolUseIds
    case trigger
    case preTokens
    case postTokens
    case provider
    case sessionCompactionCount
    case compactionId
    case state
    case reasons
    case moderationChecks
    case optionalIntegrationFailures
    case recoveryOptions
    case sourceSessionId
    case threadId
    case detectedAt
    case turnStartedAt
    case lastProgressAt
    case automaticRecoveryAttempted
    case automatic
    case at
    case recoveryCount
    case supportedActions
    case metadata
    case noticeKind
    case report
    case query
    case action
    case actions
    case results
    case resultsTotal
    case reviewStatus
    case review
    case reviewId
    case verdict
    case riskLevel
    case overridable
    case mediaKind
    case paths
    case jobId
    case suggestion
    case targetItemId
    case resolution
    case revisedPrompt
    case savedPath
    case url
    case resultOriginalBytes
    case resultOmittedBytes
    case urlOriginalBytes
    case urlOmittedBytes
    case fromProvider
    case toProvider
    case fromModelId
    case toModelId
    case replyTo
    case removed
    case part
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let type = try container.decode(String.self, forKey: .type)

    func decodeNonEmptyString(forKey key: CodingKeys) throws -> String? {
      let value = try container.decodeIfPresent(String.self, forKey: key)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      guard let value, !value.isEmpty else { return nil }
      return value
    }

    switch type {
    case "user_message":
      let eventTurnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      if let completion = try container.decodeIfPresent(AgentChatSpawnCompletionContainer.self, forKey: .metadata)?.spawnCompletion {
        self = completion.event(fallbackTurnId: eventTurnId)
        return
      }
      let text = try container.decode(String.self, forKey: .text)
      // A PR Watch / Ship wake: ADE wrote this message, not the user. It shows
      // as its card, with the exact text the agent read folded underneath.
      let wakeContainer = try? container.decodeIfPresent(AgentChatPrWatchWakeContainer.self, forKey: .metadata)
      if let wakeCard = wakeContainer?.prWatchWake?.card ?? wakeContainer?.terminalWatchWake?.card {
        var card = makeWorkAdeCardModel(from: wakeCard)
        card.wakeText = text
        self = .adeCard(card: card)
        return
      }
      let displayText = try container.decodeIfPresent(String.self, forKey: .displayText)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      self = .userMessage(
        text: workUserMessageShownText(text: text, displayText: displayText),
        attachments: try container.decodeIfPresent([AgentChatFileRef].self, forKey: .attachments),
        turnId: eventTurnId,
        steerId: try container.decodeIfPresent(String.self, forKey: .steerId),
        deliveryState: try container.decodeIfPresent(String.self, forKey: .deliveryState),
        processed: try container.decodeIfPresent(Bool.self, forKey: .processed)
      )
    case "user_message_resolution":
      self = .userMessageResolution(
        steerId: try container.decode(String.self, forKey: .steerId),
        action: try container.decode(String.self, forKey: .action),
        state: try container.decode(String.self, forKey: .state),
        resolvedAt: try container.decode(String.self, forKey: .resolvedAt),
        replacementMessageId: try container.decodeIfPresent(String.self, forKey: .replacementMessageId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "user_message_reaction":
      // A missing key or an emoji outside the fixed set is dropped: nothing draws.
      guard let targetKey = try decodeNonEmptyString(forKey: .targetKey),
            let emoji = try container.decodeIfPresent(String.self, forKey: .emoji),
            ctoReactionMeanings[emoji] != nil else {
        self = .unknown(type: type)
        return
      }
      self = .userMessageReaction(
        targetKey: targetKey,
        emoji: emoji,
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "cto_learned":
      // Changes this build can't read are dropped; a row with none draws nothing.
      let changes = ((try? container.decodeIfPresent([CtoLearnedChangeLossy].self, forKey: .changes)) ?? nil)?
        .compactMap(\.value) ?? []
      guard let learnId = (try? decodeNonEmptyString(forKey: .learnId)) ?? nil, !changes.isEmpty else {
        self = .unknown(type: type)
        return
      }
      self = .ctoLearned(
        learnId: learnId,
        changes: changes,
        turnId: (try? container.decodeIfPresent(String.self, forKey: .turnId)) ?? nil
      )
    case "assistant_message_reaction":
      // A missing key or an unrecognised non-removal emoji is dropped: nothing draws.
      guard let targetKey = try decodeNonEmptyString(forKey: .targetKey) else {
        self = .unknown(type: type)
        return
      }
      let removed = (try? container.decodeIfPresent(Bool.self, forKey: .removed)) ?? false
      let rawEmoji = try container.decodeIfPresent(String.self, forKey: .emoji)
      let emoji = removed ? nil : normalizedChatReactionEmoji(rawEmoji)
      let isRemoval = removed || (rawEmoji?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
      guard isRemoval || emoji != nil else {
        self = .unknown(type: type)
        return
      }
      let rawPart = try? container.decodeIfPresent(WorkChatReactionPart.self, forKey: .part)
      let part = rawPart.flatMap { workNormalizedChatReactionPart(id: $0.id, quote: $0.quote) }
      self = .assistantMessageReaction(targetKey: targetKey, emoji: emoji, removed: isRemoval, part: part)
    case "text":
      let text = try container.decode(String.self, forKey: .text)
      let messageId = try container.decodeIfPresent(String.self, forKey: .messageId)
      let turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      let itemId = try container.decodeIfPresent(String.self, forKey: .itemId)
      let phase = try container.decodeIfPresent(String.self, forKey: .phase)
      let replyTo = try? container.decodeIfPresent(WorkChatReplyTo.self, forKey: .replyTo)
      self = .text(text: text, messageId: messageId, turnId: turnId, itemId: itemId, phase: phase, replyTo: replyTo)
    case "tool_call":
      let rawTool = try container.decode(String.self, forKey: .tool)
      let mcp = try? container.decodeIfPresent(AgentChatMcpToolSource.self, forKey: .mcp)
      self = .toolCall(
        tool: mcp?.displayToolName(fallback: rawTool) ?? rawTool,
        args: try container.decode(RemoteJSONValue.self, forKey: .args),
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        parentItemId: try container.decodeIfPresent(String.self, forKey: .parentItemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "tool_result":
      let rawTool = try container.decode(String.self, forKey: .tool)
      let mcp = try? container.decodeIfPresent(AgentChatMcpToolSource.self, forKey: .mcp)
      self = .toolResult(
        tool: mcp?.displayToolName(fallback: rawTool) ?? rawTool,
        result: try container.decode(RemoteJSONValue.self, forKey: .result),
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        parentItemId: try container.decodeIfPresent(String.self, forKey: .parentItemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        status: try container.decodeIfPresent(String.self, forKey: .status),
        sources: try container.decodeIfPresent([AgentChatSourceRef].self, forKey: .sources),
        sourceRefsOmittedForMobile: try container.decodeIfPresent(Int.self, forKey: .sourceRefsOmittedForMobile)
      )
    case "sources":
      self = .sources(
        refs: try container.decodeIfPresent([AgentChatSourceRef].self, forKey: .sources) ?? [],
        itemId: try container.decodeIfPresent(String.self, forKey: .itemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        omittedForMobile: try container.decodeIfPresent(Int.self, forKey: .sourceRefsOmittedForMobile)
      )
    case "file_change":
      self = .fileChange(
        path: try container.decode(String.self, forKey: .path),
        diff: try container.decode(String.self, forKey: .diff),
        kind: try container.decode(AgentChatFileChangeKind.self, forKey: .kind),
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        status: try container.decodeIfPresent(String.self, forKey: .status)
      )
    case "command":
      self = .command(
        command: try container.decode(String.self, forKey: .command),
        cwd: try container.decode(String.self, forKey: .cwd),
        output: try container.decode(String.self, forKey: .output),
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        exitCode: try container.decodeIfPresent(Int.self, forKey: .exitCode),
        durationMs: try container.decodeIfPresent(Int.self, forKey: .durationMs),
        status: try container.decode(String.self, forKey: .status)
      )
    case "plan":
      let steps = try container.decode([AgentChatPlanStep].self, forKey: .steps)
      let turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      let explanation = try container.decodeIfPresent(String.self, forKey: .explanation)
      let state = try container.decodeIfPresent(String.self, forKey: .state)
      let streamingText = try container.decodeIfPresent(String.self, forKey: .streamingText)
      self = .plan(steps: steps, turnId: turnId, explanation: explanation, state: state, streamingText: streamingText)
    case "reasoning":
      self = .reasoning(
        text: try container.decode(String.self, forKey: .text),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        itemId: try container.decodeIfPresent(String.self, forKey: .itemId),
        summaryIndex: try container.decodeIfPresent(Int.self, forKey: .summaryIndex)
      )
    case "approval_request":
      self = .approvalRequest(
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        kind: try container.decode(AgentChatApprovalRequestKind.self, forKey: .kind),
        description: try container.decode(String.self, forKey: .description),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        detail: agentChatApprovalDetail(
          applying: try container.decodeIfPresent(String.self, forKey: .requestKind),
          to: try container.decodeIfPresent(RemoteJSONValue.self, forKey: .detail)
        )
      )
    case "pending_input_resolved":
      self = .pendingInputResolved(
        itemId: try container.decode(String.self, forKey: .itemId),
        resolution: try container.decode(String.self, forKey: .resolution),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "status":
      self = .status(
        turnStatus: try container.decode(AgentChatTurnStatus.self, forKey: .turnStatus),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        message: try container.decodeIfPresent(String.self, forKey: .message)
      )
    case "delegation_state":
      self = .delegationState(
        contract: try container.decode(RemoteJSONValue.self, forKey: .contract),
        message: try container.decodeIfPresent(String.self, forKey: .message),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "error":
      self = .error(
        message: try container.decode(String.self, forKey: .message),
        detail: try container.decodeIfPresent(String.self, forKey: .detail),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        itemId: try container.decodeIfPresent(String.self, forKey: .itemId),
        errorInfo: try container.decodeIfPresent(RemoteJSONValue.self, forKey: .errorInfo)
      )
    case "done":
      self = .done(
        turnId: try container.decode(String.self, forKey: .turnId),
        status: try container.decode(AgentChatTurnStatus.self, forKey: .status),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        modelId: try container.decodeIfPresent(String.self, forKey: .modelId),
        usage: try container.decodeIfPresent(AgentChatTurnUsage.self, forKey: .usage),
        costUsd: try container.decodeIfPresent(Double.self, forKey: .costUsd),
        terminalReason: try container.decodeIfPresent(String.self, forKey: .terminalReason)
      )
    case "tokens":
      self = .tokens(
        turnId: try container.decode(String.self, forKey: .turnId),
        itemId: try container.decodeIfPresent(String.self, forKey: .itemId),
        inputTokens: try container.decodeIfPresent(Int.self, forKey: .inputTokens),
        outputTokens: try container.decodeIfPresent(Int.self, forKey: .outputTokens),
        cacheReadTokens: try container.decodeIfPresent(Int.self, forKey: .cacheReadTokens),
        cacheWriteTokens: try container.decodeIfPresent(Int.self, forKey: .cacheWriteTokens),
        contextWindow: try container.decodeIfPresent(Int.self, forKey: .contextWindow)
      )
    case "codex_token_usage":
      self = .codexTokenUsage(
        usage: try container.decode(AgentChatCodexThreadTokenUsage.self, forKey: .usage),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "context_usage":
      let usage = try container.decode(AgentChatContextUsage.self, forKey: .usage)
      let turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      let origin = try container.decodeIfPresent(String.self, forKey: .origin)
      let state = try container.decodeIfPresent(String.self, forKey: .state)
      let sampleId = try container.decodeIfPresent(Int.self, forKey: .sampleId)
      self = .contextUsage(
        usage: usage,
        turnId: turnId,
        origin: origin,
        state: state,
        sampleId: sampleId
      )
    case "conversation_reset":
      self = .conversationReset(
        newConversationId: try container.decode(String.self, forKey: .newConversationId)
      )
    case "interrupt_receipt":
      self = .interruptReceipt(
        stillQueuedUuids: try container.decodeIfPresent([String].self, forKey: .stillQueuedUuids) ?? [],
        cancelledUuids: try container.decodeIfPresent([String].self, forKey: .cancelledUuids)
      )
    case "queue_reordered":
      self = .queueReordered(steerIds: try container.decodeIfPresent([String].self, forKey: .steerIds) ?? [])
    case "queue_recovery":
      let state = try container.decode(String.self, forKey: .state)
      let messageCount = try container.decode(Int.self, forKey: .messageCount)
      let expiresAt = try container.decode(String.self, forKey: .expiresAt)
      let stopMode = try container.decode(String.self, forKey: .stopMode)
      let turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      let recoveryId = try container.decode(String.self, forKey: .recoveryId)
      var detail: [String: RemoteJSONValue] = [
        "messageCount": .number(Double(messageCount)),
        "expiresAt": .string(expiresAt),
        "stopMode": .string(stopMode),
      ]
      // A restore names the steers it put back, so the queue shows them again.
      // Optional and additive: a malformed list must not drop the whole event.
      if let restoredSteers = try? container.decodeIfPresent([RemoteJSONValue].self, forKey: .restoredSteers) {
        detail["restoredSteers"] = .array(restoredSteers)
      }
      self = .systemNotice(
        noticeKind: .queueRecovery,
        message: state,
        detail: .object(detail),
        turnId: turnId,
        steerId: recoveryId
      )
    case "command_lifecycle":
      self = .commandLifecycle(
        commandUuid: try container.decode(String.self, forKey: .commandUuid),
        status: try container.decode(String.self, forKey: .status),
        preview: try container.decodeIfPresent(String.self, forKey: .preview),
        steerId: try container.decodeIfPresent(String.self, forKey: .steerId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "claude_goal_updated":
      self = .claudeGoalUpdated(
        goal: try container.decode(AgentChatClaudeGoal.self, forKey: .goal),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "claude_goal_cleared":
      self = .claudeGoalCleared(
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "goal_updated":
      let turnId = (try? container.decodeIfPresent(String.self, forKey: .turnId)) ?? nil
      // Desktop `reduceChatGoalEvent`: a goal that is not live clears it.
      if let goal = (try? container.decodeIfPresent(ChatGoal.self, forKey: .goal)) ?? nil, goal.isLive {
        self = .goalUpdated(goal: goal, turnId: turnId)
      } else {
        self = .goalCleared(turnId: turnId)
      }
    case "goal_cleared":
      self = .goalCleared(turnId: (try? container.decodeIfPresent(String.self, forKey: .turnId)) ?? nil)
    case "activity":
      self = .activity(
        activity: try container.decode(AgentChatActivityKind.self, forKey: .activity),
        detail: try container.decodeIfPresent(String.self, forKey: .detail),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "step_boundary":
      self = .stepBoundary(
        stepNumber: try container.decode(Int.self, forKey: .stepNumber),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "todo_update":
      self = .todoUpdate(
        items: try container.decode([AgentChatTodoItem].self, forKey: .items),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "subagent_started":
      self = .subagentStarted(
        taskId: try container.decode(String.self, forKey: .taskId),
        agentId: try container.decodeIfPresent(String.self, forKey: .agentId),
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        provider: try container.decodeIfPresent(String.self, forKey: .provider),
        parentAgentId: try container.decodeIfPresent(String.self, forKey: .parentAgentId),
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        description: try container.decode(String.self, forKey: .description),
        background: try container.decodeIfPresent(Bool.self, forKey: .background),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "subagent.started":
      let agentId = try container.decode(String.self, forKey: .agentId)
      self = .subagentStarted(
        taskId: agentId,
        agentId: agentId,
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        provider: try container.decodeIfPresent(String.self, forKey: .provider),
        parentAgentId: nil,
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        description: try decodeNonEmptyString(forKey: .description) ?? "Subagent task",
        background: try container.decodeIfPresent(Bool.self, forKey: .background),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "subagent_progress":
      self = .subagentProgress(
        taskId: try container.decode(String.self, forKey: .taskId),
        agentId: try container.decodeIfPresent(String.self, forKey: .agentId),
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        parentAgentId: try container.decodeIfPresent(String.self, forKey: .parentAgentId),
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        description: try container.decodeIfPresent(String.self, forKey: .description),
        summary: try container.decode(String.self, forKey: .summary),
        usage: try container.decodeIfPresent(AgentChatSubagentUsage.self, forKey: .usage),
        lastToolName: try container.decodeIfPresent(String.self, forKey: .lastToolName),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "subagent.progress":
      let agentId = try container.decode(String.self, forKey: .agentId)
      let tokens = try container.decodeIfPresent(Int.self, forKey: .tokens)
      // These two are hoisted out of the `.subagentProgress(...)` call below and
      // explicitly annotated on purpose. Inline, the three-way `??` chain of
      // optionals plus the `tokens.map { ... }` closure (whose `$0` the solver
      // must infer) pushed this single expression past the type-checker's budget
      // — "unable to type-check this expression in reasonable time", a hard
      // error, not a warning. Keep them as separate annotated bindings; folding
      // them back inline reintroduces the failure.
      let progressSummary: String = try decodeNonEmptyString(forKey: .text)
        ?? decodeNonEmptyString(forKey: .lastToolName)
        ?? "Running"
      let progressUsage: AgentChatSubagentUsage? = tokens.map { (totalTokens: Int) in
        AgentChatSubagentUsage(totalTokens: totalTokens, toolUses: nil, durationMs: nil, costUsd: nil)
      }
      self = .subagentProgress(
        taskId: agentId,
        agentId: agentId,
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        parentAgentId: nil,
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        description: nil,
        summary: progressSummary,
        usage: progressUsage,
        lastToolName: try container.decodeIfPresent(String.self, forKey: .lastToolName),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "subagent_result":
      self = .subagentResult(
        taskId: try container.decode(String.self, forKey: .taskId),
        agentId: try container.decodeIfPresent(String.self, forKey: .agentId),
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        parentAgentId: try container.decodeIfPresent(String.self, forKey: .parentAgentId),
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        status: try container.decode(AgentChatSubagentStatus.self, forKey: .status),
        summary: try container.decode(String.self, forKey: .summary),
        usage: try container.decodeIfPresent(AgentChatSubagentUsage.self, forKey: .usage),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        stopSource: try container.decodeIfPresent(String.self, forKey: .stopSource),
        stopReason: try container.decodeIfPresent(String.self, forKey: .stopReason)
      )
    // The legacy SDK-shaped twin of `subagent_result`. Normalizing it to the
    // same case is right for rendering, but erases the one fact the pair
    // collapse needs — so `AgentChatEventEnvelope` records the wire type in
    // `isLegacySubagentCompletedFrame` before this normalization happens.
    case "subagent.completed":
      let agentId = try container.decode(String.self, forKey: .agentId)
      self = .subagentResult(
        taskId: agentId,
        agentId: agentId,
        agentType: try container.decodeIfPresent(String.self, forKey: .agentType),
        parentAgentId: nil,
        parentToolUseId: try container.decodeIfPresent(String.self, forKey: .parentToolUseId),
        status: try container.decodeIfPresent(AgentChatSubagentStatus.self, forKey: .status) ?? .completed,
        summary: try decodeNonEmptyString(forKey: .summary) ?? "Completed",
        usage: try container.decodeIfPresent(AgentChatSubagentUsage.self, forKey: .usage),
        label: try container.decodeIfPresent(String.self, forKey: .label),
        model: try container.decodeIfPresent(String.self, forKey: .model),
        reasoningEffort: try container.decodeIfPresent(String.self, forKey: .reasoningEffort),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        stopSource: try container.decodeIfPresent(String.self, forKey: .stopSource),
        stopReason: try container.decodeIfPresent(String.self, forKey: .stopReason)
      )
    case "scheduled_work_update":
      self = .scheduledWorkUpdate(
        id: try container.decode(String.self, forKey: .id),
        kind: try container.decode(String.self, forKey: .kind),
        status: try container.decode(String.self, forKey: .status),
        origin: try container.decodeIfPresent(String.self, forKey: .origin),
        title: try container.decodeIfPresent(String.self, forKey: .title),
        summary: try container.decodeIfPresent(String.self, forKey: .summary),
        prompt: try container.decodeIfPresent(String.self, forKey: .prompt),
        reason: try container.decodeIfPresent(String.self, forKey: .reason),
        cron: try container.decodeIfPresent(String.self, forKey: .cron),
        nextRunAt: try container.decodeIfPresent(String.self, forKey: .nextRunAt),
        lastRunAt: try container.decodeIfPresent(String.self, forKey: .lastRunAt),
        firedAt: try container.decodeIfPresent(String.self, forKey: .firedAt),
        late: try container.decodeIfPresent(Bool.self, forKey: .late),
        recurring: try container.decodeIfPresent(Bool.self, forKey: .recurring),
        durable: try container.decodeIfPresent(Bool.self, forKey: .durable),
        sourceToolUseId: try container.decodeIfPresent(String.self, forKey: .sourceToolUseId),
        sourceTaskId: try container.decodeIfPresent(String.self, forKey: .sourceTaskId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        error: try container.decodeIfPresent(String.self, forKey: .error)
      )
    case "transcript_retraction":
      self = .transcriptRetraction(
        messageIds: try container.decodeIfPresent([String].self, forKey: .messageIds) ?? [],
        reason: try container.decodeIfPresent(String.self, forKey: .reason),
        replacementMessageId: try container.decodeIfPresent(String.self, forKey: .replacementMessageId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "structured_question":
      self = .structuredQuestion(
        question: try container.decode(String.self, forKey: .question),
        options: try container.decodeIfPresent([AgentChatStructuredQuestionOption].self, forKey: .options),
        itemId: try container.decode(String.self, forKey: .itemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "tool_use_summary":
      self = .toolUseSummary(
        summary: try container.decode(String.self, forKey: .summary),
        toolUseIds: try container.decode([String].self, forKey: .toolUseIds),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "context_compact":
      self = .contextCompact(
        trigger: try container.decode(AgentChatContextCompactTrigger.self, forKey: .trigger),
        preTokens: try container.decodeIfPresent(Int.self, forKey: .preTokens),
        postTokens: try container.decodeIfPresent(Int.self, forKey: .postTokens),
        durationMs: try container.decodeIfPresent(Int.self, forKey: .durationMs),
        provider: try container.decodeIfPresent(String.self, forKey: .provider),
        sessionCompactionCount: try container.decodeIfPresent(Int.self, forKey: .sessionCompactionCount),
        compactionId: try container.decodeIfPresent(String.self, forKey: .compactionId),
        state: try container.decodeIfPresent(AgentChatContextCompactState.self, forKey: .state),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "codex_context_compaction":
      self = .codexContextCompaction(
        state: try container.decode(AgentChatContextCompactState.self, forKey: .state),
        trigger: try container.decode(AgentChatContextCompactTrigger.self, forKey: .trigger),
        turnId: try container.decode(String.self, forKey: .turnId),
        compactionId: try container.decodeIfPresent(String.self, forKey: .compactionId)
      )
    case "codex_safety_buffering":
      self = .codexSafetyBuffering(
        state: try container.decode(CodexSafetyBufferingState.self, forKey: .state),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "codex_moderation_metadata":
      self = .codexModerationMetadata(
        metadata: try container.decode(CodexModerationMetadata.self, forKey: .metadata),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "turn_diagnostics":
      self = .turnDiagnostics(
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        moderationChecks: try container.decodeIfPresent(Int.self, forKey: .moderationChecks),
        optionalIntegrationFailures: try container.decodeIfPresent(
          [AgentChatOptionalIntegrationFailure].self,
          forKey: .optionalIntegrationFailures
        )
      )
    case "codex_sleep":
      self = .codexSleep(
        itemId: try container.decode(String.self, forKey: .itemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        durationMs: try container.decodeIfPresent(Int.self, forKey: .durationMs),
        status: try container.decode(String.self, forKey: .status)
      )
    case "codex_turn_stalled":
      let turnId = try container.decode(String.self, forKey: .turnId)
      let threadId = try container.decodeIfPresent(String.self, forKey: .threadId)
      let reason = try container.decode(String.self, forKey: .reason)
      let message = try container.decode(String.self, forKey: .message)
      let recoveryOptions = try container.decodeIfPresent([String].self, forKey: .recoveryOptions)
      self = .codexTurnStalled(
        turnId: turnId,
        threadId: threadId,
        reason: reason,
        message: message,
        recoveryOptions: recoveryOptions,
        sourceSessionId: try container.decodeIfPresent(String.self, forKey: .sourceSessionId),
        detectedAt: try container.decodeIfPresent(String.self, forKey: .detectedAt),
        turnStartedAt: try container.decodeIfPresent(String.self, forKey: .turnStartedAt),
        lastProgressAt: try container.decodeIfPresent(String.self, forKey: .lastProgressAt),
        automaticRecoveryAttempted: try container.decodeIfPresent(Bool.self, forKey: .automaticRecoveryAttempted)
      )
    case "turn_health":
      self = .turnHealth(
        provider: try container.decode(String.self, forKey: .provider),
        turnId: try container.decode(String.self, forKey: .turnId),
        state: try container.decode(String.self, forKey: .state),
        reason: try container.decode(String.self, forKey: .reason),
        message: try container.decode(String.self, forKey: .message),
        turnStartedAt: try container.decode(String.self, forKey: .turnStartedAt),
        lastProgressAt: try container.decode(String.self, forKey: .lastProgressAt),
        detectedAt: try container.decode(String.self, forKey: .detectedAt),
        recoveryCount: try container.decodeIfPresent(Int.self, forKey: .recoveryCount) ?? 0,
        supportedActions: try container.decodeIfPresent([String].self, forKey: .supportedActions) ?? [],
        automaticRecoveryAttempted: try container.decodeIfPresent(Bool.self, forKey: .automaticRecoveryAttempted) ?? false,
        sourceSessionId: try container.decodeIfPresent(String.self, forKey: .sourceSessionId)
      )
    case "codex_turn_recovery":
      self = .codexTurnRecovery(
        turnId: try container.decode(String.self, forKey: .turnId),
        action: try container.decode(String.self, forKey: .action),
        state: try container.decode(String.self, forKey: .state),
        message: try container.decode(String.self, forKey: .message),
        automatic: try container.decode(Bool.self, forKey: .automatic),
        at: try container.decode(String.self, forKey: .at)
      )
    case "turn_recovery":
      self = .turnRecovery(
        provider: try container.decode(String.self, forKey: .provider),
        turnId: try container.decode(String.self, forKey: .turnId),
        action: try container.decode(String.self, forKey: .action),
        state: try container.decode(String.self, forKey: .state),
        message: try container.decode(String.self, forKey: .message),
        automatic: try container.decodeIfPresent(Bool.self, forKey: .automatic) ?? false,
        at: try container.decode(String.self, forKey: .at),
        recoveryCount: try container.decodeIfPresent(Int.self, forKey: .recoveryCount) ?? 0
      )
    case "codex_thread_deleted":
      self = .codexThreadDeleted(
        threadId: try container.decode(String.self, forKey: .threadId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "system_notice":
      let eventTurnId = try container.decodeIfPresent(String.self, forKey: .turnId)
      // Probe `detail` for a spawn completion WITHOUT letting the probe throw.
      // The host declares `detail?: string | AgentChatNoticeDetail`
      // (apps/desktop/src/shared/types/chat.ts), and a plain-string detail is
      // common — every `provider_health` notice carries one. Decoding a string
      // as a keyed container raises `typeMismatch`, and a thrown event is
      // dropped whole: `ADELossyArray` skips the element and
      // `syncDecodeChatEventEnvelope` returns nil. The notice then never
      // renders on iOS even though the kind is fully supported. Only an object
      // detail can carry a spawn completion, so a failed probe means "not one".
      // The replay path already treats it this way — see
      // `workSpawnCompletionEvent` in WorkTranscriptParser.swift.
      // `decode`, not `decodeIfPresent`: a missing key throws `keyNotFound`,
      // which `try?` turns into the same nil the optional-of-optional flattening
      // produced. One level of optionality, identical behaviour.
      let detailSpawnCompletion = (try? container.decode(
        AgentChatSpawnCompletionContainer.self,
        forKey: .detail
      ))?.spawnCompletion
      if let completion = detailSpawnCompletion,
         completion.spawnKind == .subagent {
        self = completion.event(fallbackTurnId: eventTurnId)
      } else {
        let declaredKind = try container.decode(AgentChatNoticeKind.self, forKey: .noticeKind)
        let noticeStatus = try container.decodeIfPresent(String.self, forKey: .status)
        self = .systemNotice(
          noticeKind: normalizedSystemNoticeKind(from: noticeStatus) ?? declaredKind,
          message: try container.decode(String.self, forKey: .message),
          detail: try systemNoticeStatusHidesDetail(noticeStatus)
            ? nil
            : container.decodeIfPresent(RemoteJSONValue.self, forKey: .detail),
          turnId: eventTurnId,
          steerId: try container.decodeIfPresent(String.self, forKey: .steerId)
        )
      }
    case "completion_report":
      self = .completionReport(
        report: try container.decode(ChatCompletionReport.self, forKey: .report),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "web_search":
      self = .webSearch(
        query: try container.decode(String.self, forKey: .query),
        action: try container.decodeIfPresent(String.self, forKey: .action),
        actions: try container.decodeIfPresent([CodexWebSearchAction].self, forKey: .actions),
        // Lossy: one malformed hit must not fail the whole event (parity with ADELossyArray).
        results: try container.decodeIfPresent(ADELossyArray<CodexWebSearchResult>.self, forKey: .results)?.wrappedValue,
        resultsTotal: try container.decodeIfPresent(Int.self, forKey: .resultsTotal),
        itemId: try container.decode(String.self, forKey: .itemId),
        logicalItemId: try container.decodeIfPresent(String.self, forKey: .logicalItemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        status: try container.decode(String.self, forKey: .status)
      )
    case "codex_image_generation", "image_generation":
      self = .codexImageGeneration(
        itemId: try container.decode(String.self, forKey: .itemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        prompt: try container.decodeIfPresent(String.self, forKey: .prompt),
        revisedPrompt: try container.decodeIfPresent(String.self, forKey: .revisedPrompt),
        result: try container.decodeIfPresent(String.self, forKey: .result),
        savedPath: try container.decodeIfPresent(String.self, forKey: .savedPath),
        resultOriginalBytes: try container.decodeIfPresent(Int.self, forKey: .resultOriginalBytes),
        resultOmittedBytes: try container.decodeIfPresent(Int.self, forKey: .resultOmittedBytes),
        status: try container.decode(String.self, forKey: .status)
      )
    case "codex_image_view", "image_view":
      self = .codexImageView(
        itemId: try container.decode(String.self, forKey: .itemId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        path: try container.decodeIfPresent(String.self, forKey: .path),
        url: try container.decodeIfPresent(String.self, forKey: .url),
        title: try container.decodeIfPresent(String.self, forKey: .title),
        urlOriginalBytes: try container.decodeIfPresent(Int.self, forKey: .urlOriginalBytes),
        urlOmittedBytes: try container.decodeIfPresent(Int.self, forKey: .urlOmittedBytes),
        status: try container.decode(String.self, forKey: .status)
      )
    case "auto_approval_review":
      // Codex 0.172's verdict fields, each on its own so a newer shape drops
      // the field and never the row.
      let detail = AgentChatAutoReviewDetail(
        reviewId: (try? decodeNonEmptyString(forKey: .reviewId)) ?? nil,
        verdict: (try? decodeNonEmptyString(forKey: .verdict)) ?? nil,
        riskLevel: (try? decodeNonEmptyString(forKey: .riskLevel)) ?? nil,
        overridable: ((try? container.decodeIfPresent(Bool.self, forKey: .overridable)) ?? nil) == true
      )
      self = .autoApprovalReview(
        targetItemId: try container.decode(String.self, forKey: .targetItemId),
        reviewStatus: try container.decode(AgentChatAutoApprovalReviewStatus.self, forKey: .reviewStatus),
        action: try container.decodeIfPresent(String.self, forKey: .action),
        review: try container.decodeIfPresent(String.self, forKey: .review),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        verdict: detail
      )
    case "generated_media":
      // Media any provider generated (desktop `GeneratedMediaCard`). An image
      // takes the image-generation card the phone already draws; a video or a
      // 3D model reads as the tool that made it, with its saved file.
      let itemId = try container.decode(String.self, forKey: .itemId)
      let turnId = (try? container.decodeIfPresent(String.self, forKey: .turnId)) ?? nil
      let mediaKind = ((try? container.decodeIfPresent(String.self, forKey: .mediaKind)) ?? nil) ?? "image"
      let status = ((try? container.decodeIfPresent(String.self, forKey: .status)) ?? nil) ?? "completed"
      let prompt = (try? decodeNonEmptyString(forKey: .prompt)) ?? nil
      let paths = ((try? container.decodeIfPresent([String].self, forKey: .paths)) ?? nil) ?? []
      let url = (try? decodeNonEmptyString(forKey: .url)) ?? nil
      let error = (try? decodeNonEmptyString(forKey: .error)) ?? nil
      if mediaKind == "image" {
        self = .codexImageGeneration(
          itemId: itemId,
          turnId: turnId,
          prompt: prompt,
          revisedPrompt: nil,
          result: url,
          savedPath: paths.first,
          resultOriginalBytes: (try? container.decodeIfPresent(Int.self, forKey: .urlOriginalBytes)) ?? nil,
          resultOmittedBytes: (try? container.decodeIfPresent(Int.self, forKey: .urlOmittedBytes)) ?? nil,
          status: status
        )
        return
      }
      let tool = ((try? decodeNonEmptyString(forKey: .tool)) ?? nil)
        ?? (mediaKind == "video" ? "generate_video" : "generate_3d_model")
      if status == "running" {
        self = .toolCall(
          tool: tool,
          args: .string(prompt ?? (mediaKind == "video" ? "Generating video" : "Generating 3D model")),
          itemId: itemId,
          logicalItemId: nil,
          parentItemId: nil,
          turnId: turnId
        )
        return
      }
      let lines = paths + [url, error, prompt.map { "Prompt: \($0)" }].compactMap { $0 }
      self = .toolResult(
        tool: tool,
        result: .string(lines.isEmpty ? (status == "failed" ? "Generation failed" : "Generated") : lines.joined(separator: "\n")),
        itemId: itemId,
        logicalItemId: nil,
        parentItemId: nil,
        turnId: turnId,
        status: status,
        sources: nil,
        sourceRefsOmittedForMobile: nil
      )
    case "prompt_suggestion":
      self = .promptSuggestion(
        suggestion: try container.decode(String.self, forKey: .suggestion),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "plan_text":
      self = .planText(
        text: try container.decode(String.self, forKey: .text),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId),
        itemId: try container.decodeIfPresent(String.self, forKey: .itemId)
      )
    case "model_handoff":
      self = .modelHandoff(
        fromProvider: try container.decode(String.self, forKey: .fromProvider),
        toProvider: try container.decode(String.self, forKey: .toProvider),
        fromModelId: try container.decodeIfPresent(String.self, forKey: .fromModelId),
        toModelId: try container.decodeIfPresent(String.self, forKey: .toModelId),
        turnId: try container.decodeIfPresent(String.self, forKey: .turnId)
      )
    case "ade_card":
      // Decoded off the same container: the card payload is flat inside
      // `event`. A payload too broken to decode at all still becomes a card
      // rather than an `unknown`, because the contract guarantees a visible
      // fallback row on every surface.
      let payload = (try? AgentChatAdeCardPayload(from: decoder)) ?? AgentChatAdeCardPayload.empty
      self = .adeCard(card: makeWorkAdeCardModel(from: payload))
    default:
      self = .unknown(type: type)
    }
  }

  var typeName: String {
    switch self {
    case .userMessage: return "user_message"
    case .userMessageResolution: return "user_message_resolution"
    case .userMessageReaction: return "user_message_reaction"
    case .ctoLearned: return "cto_learned"
    case .assistantMessageReaction: return "assistant_message_reaction"
    case .text: return "text"
    case .toolCall: return "tool_call"
    case .toolResult: return "tool_result"
    case .fileChange: return "file_change"
    case .command: return "command"
    case .plan: return "plan"
    case .reasoning: return "reasoning"
    case .approvalRequest: return "approval_request"
    case .pendingInputResolved: return "pending_input_resolved"
    case .status: return "status"
    case .delegationState: return "delegation_state"
    case .error: return "error"
    case .done: return "done"
    case .tokens: return "tokens"
    case .codexTokenUsage: return "codex_token_usage"
    case .contextUsage: return "context_usage"
    case .conversationReset: return "conversation_reset"
    case .interruptReceipt: return "interrupt_receipt"
    case .queueReordered: return "queue_reordered"
    case .commandLifecycle: return "command_lifecycle"
    case .claudeGoalUpdated: return "claude_goal_updated"
    case .claudeGoalCleared: return "claude_goal_cleared"
    case .goalUpdated: return "goal_updated"
    case .goalCleared: return "goal_cleared"
    case .activity: return "activity"
    case .stepBoundary: return "step_boundary"
    case .todoUpdate: return "todo_update"
    case .subagentStarted: return "subagent_started"
    case .subagentProgress: return "subagent_progress"
    case .subagentResult: return "subagent_result"
    case .scheduledWorkUpdate: return "scheduled_work_update"
    case .transcriptRetraction: return "transcript_retraction"
    case .structuredQuestion: return "structured_question"
    case .toolUseSummary: return "tool_use_summary"
    case .contextCompact: return "context_compact"
    case .codexContextCompaction: return "codex_context_compaction"
    case .codexSafetyBuffering: return "codex_safety_buffering"
    case .codexModerationMetadata: return "codex_moderation_metadata"
    case .turnDiagnostics: return "turn_diagnostics"
    case .codexSleep: return "codex_sleep"
    case .codexTurnStalled: return "codex_turn_stalled"
    case .turnHealth: return "turn_health"
    case .codexTurnRecovery: return "codex_turn_recovery"
    case .turnRecovery: return "turn_recovery"
    case .codexThreadDeleted: return "codex_thread_deleted"
    case .systemNotice: return "system_notice"
    case .completionReport: return "completion_report"
    case .sources: return "sources"
    case .webSearch: return "web_search"
    case .codexImageGeneration: return "codex_image_generation"
    case .codexImageView: return "codex_image_view"
    case .autoApprovalReview: return "auto_approval_review"
    case .promptSuggestion: return "prompt_suggestion"
    case .planText: return "plan_text"
    case .modelHandoff: return "model_handoff"
    case .adeCard: return "ade_card"
    case .unknown(let type): return type
    }
  }
}

extension AgentChatEvent {
  static func decode(from raw: Any) throws -> AgentChatEvent {
    let data = try adeJSONData(withJSONObject: raw)
    return try JSONDecoder().decode(AgentChatEvent.self, from: data)
  }
}

struct AgentChatSubscriptionRequest: Codable, Equatable {
  var sessionId: String
}

struct SyncChatSubscribeSnapshotPayload: Decodable, Equatable {
  var sessionId: String
  var capturedAt: String
  var truncated: Bool
  var tailStartOffset: Int?
  var hasOlderHistory: Bool?
  var cursorKind: String?
  @ADELossyArray var events: [AgentChatEventEnvelope]
  /// Live turn state from the host's agent chat service at subscribe time.
  /// Snapshots are byte-capped transcript tails, so a long turn's
  /// `status: started` event can fall outside the tail; this flag is fresher
  /// than both the snapshot tail and the changeset-synced session row. Nil on
  /// older hosts and when the host has no live summary for the session.
  var turnActive: Bool?
}

struct AgentChatSteerRequest: Codable, Equatable {
  var sessionId: String
  var text: String
  var attachments: [AgentChatFileRef]? = nil
  /// `"inline"` or `"interrupt"` — the desktop's `dispatchMode` spelling, kept
  /// character-identical because the host validates the string. Present only
  /// when the user picked an active-turn mode: the host then dispatches in this
  /// same round-trip instead of staging the message, so nothing reaches the
  /// staged strip. Omitted (nil) for a plain staged steer.
  var dispatchMode: String? = nil
  /// True only when the user sends from a composer that shows pending thread
  /// comments: the host then adds them to this message. Nil = key omitted.
  var includeThreadComments: Bool? = nil
}

/// The host machine's last-used chat model and settings (`chat.getLaunchDefaults`).
struct AgentChatLaunchDefaults: Codable, Equatable {
  var provider: String
  var modelId: String
  var reasoningEffort: String?
  var fastMode: Bool?
  /// Whether this ADE account allows Fast at all. Older hosts omit it.
  var fastModeAllowed: Bool? = nil
  var interactionMode: String?
  var permissionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  var devinPermissionMode: String? = nil
  var cursorModeId: String?
  var updatedAt: String
}

struct AgentChatMoveSteerRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
  /// Destination position, 0 = delivered next.
  var toIndex: Int
}

struct AgentChatCancelSteerRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
  /// The staged-row cancel path must fail if the host already delivered the
  /// steer; otherwise a mobile refresh/cancel race can leave the user thinking
  /// the message was removed while it still runs.
  var requireQueued: Bool? = nil
}

struct AgentChatEditSteerRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
  var text: String
}

struct AgentChatDispatchSteerRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
  var mode: String
}

struct AgentChatCancelDispatchedSteerRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
}

enum AgentChatStopMode: String, Codable, Equatable, Hashable, CaseIterable {
  case stopOnly = "stop_only"
  case stopAndClear = "stop_and_clear"
  case stopAndBackground = "stop_and_background"
  case stopAndClearAndBackground = "stop_and_clear_and_background"
  /// Also stop the chats this chat spawned, depth-first, with the same mode.
  case stopAndClearAndChildren = "stop_and_clear_and_children"
  case stopEverythingAndChildren = "stop_everything_and_children"
}

/// `chat.restartSession`: the provider process restarted, the conversation kept.
struct AgentChatRestartSessionResult: Decodable, Equatable {
  var restarted: Bool? = nil
  var stoppedTurn: Bool? = nil
  var backgroundJobsStopped: Int? = nil
}

/// A chat's PR Watch / Ship (`apps/desktop/src/shared/prWatch.ts`
/// `PrChatWatchSummary`). Only the fields the phone renders are required.
struct PrChatWatchSummary: Decodable, Equatable {
  var watchId: String
  var prId: String
  var sessionId: String
  var githubPrNumber: Int? = nil
  /// `"watch"` or `"ship"`.
  var mode: String
  /// `"user"` or `"agent"`.
  var armedBy: String? = nil
  /// `"active"`, `"paused"`, or `"stopped"`.
  var status: String
  var lastToldAt: String? = nil
  var lastToldSummary: String? = nil
  /// Ship: news found and held until CI and the review bots finish.
  var holding: Bool = false

  private enum CodingKeys: String, CodingKey {
    case watchId, prId, sessionId, githubPrNumber, mode, armedBy, status, lastToldAt, lastToldSummary, holding
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    watchId = try container.decode(String.self, forKey: .watchId)
    prId = try container.decode(String.self, forKey: .prId)
    sessionId = try container.decode(String.self, forKey: .sessionId)
    githubPrNumber = try? container.decodeIfPresent(Int.self, forKey: .githubPrNumber)
    mode = try container.decode(String.self, forKey: .mode)
    armedBy = try? container.decodeIfPresent(String.self, forKey: .armedBy)
    status = (try? container.decodeIfPresent(String.self, forKey: .status)) ?? "active"
    lastToldAt = try? container.decodeIfPresent(String.self, forKey: .lastToldAt)
    lastToldSummary = try? container.decodeIfPresent(String.self, forKey: .lastToldSummary)
    holding = (try? container.decodeIfPresent(Bool.self, forKey: .holding)) ?? false
  }

  var isLive: Bool { status != "stopped" }
}

struct AgentChatInterruptRequest: Codable, Equatable {
  var sessionId: String
  var mode: AgentChatStopMode? = nil
}

struct AgentChatStopTaskRequest: Codable, Equatable {
  var sessionId: String
  var taskId: String
}

struct AgentChatHandoffRequest: Codable, Equatable {
  var sourceSessionId: String
  var targetModelId: String
  var mode: String
  var handoffNote: String?
  /// Omitted: the new chat inherits the source chat's value.
  var reasoningEffort: String?
  var fastMode: Bool?
}

struct AgentChatRestoreCancelledQueueRequest: Codable, Equatable {
  var sessionId: String
  var recoveryId: String
}

struct AgentChatRestoreCancelledQueueResult: Codable, Equatable {
  var restored: Bool
  var restoredCount: Int
}

struct AgentChatRecoverCodexTurnRequest: Codable, Equatable {
  var sessionId: String
  var turnId: String
  var action: String
}

struct AgentChatRecoverCodexTurnResult: Codable, Equatable {
  var action: String
  var turnId: String
  var status: String
}

struct AgentChatRecoverTurnRequest: Codable, Equatable {
  var sessionId: String
  var turnId: String
  var action: String
}

struct AgentChatRecoverTurnResult: Codable, Equatable {
  var action: String
  var turnId: String
  var status: String
}

struct AgentChatResolveUnprocessedMessageRequest: Codable, Equatable {
  var sessionId: String
  var steerId: String
  var action: String
}

struct AgentChatResolveUnprocessedMessageResult: Codable, Equatable {
  var steerId: String
  var action: String
  var status: String
  var replacementMessageId: String?
}

/// `chat.reactToMessage`: the person's emoji on one of the CTO's messages (or one part of it).
/// `emoji == nil` removes the reaction.
struct AgentChatReactToMessageRequest: Codable, Equatable {
  var sessionId: String
  var targetKey: String
  var emoji: String?
  var part: WorkChatReactionPart? = nil

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(sessionId, forKey: .sessionId)
    try container.encode(targetKey, forKey: .targetKey)
    if let emoji {
      try container.encode(emoji, forKey: .emoji)
    } else {
      try container.encodeNil(forKey: .emoji)
    }
    try container.encodeIfPresent(part, forKey: .part)
  }
}

struct AgentChatReactToMessageResult: Codable, Equatable {
  var targetKey: String
  var emoji: String?
  var part: WorkChatReactionPart? = nil
  /// False when that emoji was already there: nothing changed.
  var changed: Bool
}

struct AgentChatSessionIdRequest: Codable, Equatable {
  var sessionId: String
}

struct AgentChatRegenerateSessionMetadataRequest: Codable, Equatable {
  var sessionId: String
  var fields: [String]?
}

struct AgentChatApproveRequest: Codable, Equatable {
  var sessionId: String
  var itemId: String
  var decision: AgentChatApprovalDecision
  var responseText: String?
}

struct AgentChatRespondToInputRequest: Codable, Equatable {
  var sessionId: String
  var itemId: String
  var decision: AgentChatApprovalDecision?
  var answers: [String: AgentChatInputAnswerValue]?
  var responseText: String?
  /// `"new_chat"`: implement the approved Codex plan in a chat of its own.
  /// Omitted by every other answer, so an older host still implements in place.
  var planAction: String?
}

/// `chat.respondToInput`'s answer. Only a plan handoff fills it in; every other
/// answer is the bare `{ok: true}` older hosts have always sent.
struct AgentChatRespondToInputResult: Decodable, Equatable {
  var implementationSessionId: String?
  var ok: Bool?
}

/// Throw a non-blocking question away without answering it. The host refuses
/// any card the provider is still waiting on.
struct AgentChatDismissPendingInputRequest: Codable, Equatable {
  var sessionId: String
  var itemId: String
}

/// Spend one banked provider reset credit.
struct UsageConsumeResetCreditRequest: Codable, Equatable {
  var accountId: String
}

struct UsageConsumeResetCreditResponse: Codable, Equatable {
  var ok: Bool?
  var status: String?
  var message: String?
}

struct AgentChatUpdateSessionRequest: Codable, Equatable {
  var sessionId: String
  var title: String?
  var modelId: String?
  var reasoningEffort: String?
  var codexFastMode: Bool?
  var permissionMode: String?
  var interactionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  var devinPermissionMode: String? = nil
  var cursorModeId: String?
  var cursorConfigValues: [String: RemoteJSONValue]?
  var unifiedPermissionMode: String?
  var computerUse: RemoteJSONValue?
  var manuallyNamed: Bool?
  var spawnKind: String?
  var subagentTakeoverPromptShown: Bool?
  var autoContinueAtUsageLimit: Bool?
}

struct AgentChatTranscriptEntry: Codable, Identifiable, Equatable {
  var id: String { "\(timestamp):\(role)" }
  var role: String
  var text: String
  var timestamp: String
  var turnId: String?
  var messageId: String? = nil
  var itemId: String? = nil
}

struct AgentChatTranscriptResponse: Codable, Equatable {
  var sessionId: String
  var entries: [AgentChatTranscriptEntry]
  var truncated: Bool
  var totalEntries: Int
}

struct AgentChatModelReasoningEffort: Codable, Equatable, Hashable, Identifiable {
  var id: String { effort }
  var effort: String
  var description: String
}

struct CursorModelAvailability: Codable, Equatable, Hashable {
  var cli: Bool
  var sdk: Bool
}

struct AgentChatModelInfo: Codable, Equatable, Identifiable {
  var id: String
  var displayName: String
  var description: String?
  var isDefault: Bool
  var reasoningEfforts: [AgentChatModelReasoningEffort]?
  var defaultReasoningEffort: String? = nil
  var serviceTiers: [String]?
  var aliases: [String]? = nil
  var maxThinkingTokens: Int?
  var modelId: String?
  var family: String?
  var piProfileId: String? = nil
  var piProviderId: String? = nil
  var piModelId: String? = nil
  var supportsReasoning: Bool?
  var supportsTools: Bool?
  var color: String?
  var cursorAvailability: CursorModelAvailability? = nil
  /// Copilot model context tiers the catalog advertises (`default`, `long_context`).
  /// Optional: absent for providers without tiers. Window sizes come with them.
  var supportedContextTiers: [String]? = nil
  var contextWindow: Int? = nil
  var longContextWindow: Int? = nil
  /// Copilot Auto only: the profiles the machine's Copilot account may pick.
  var copilotAutoTiers: [AgentChatCopilotAutoTierOption]? = nil
  /// Copilot's picker group (`lightweight`, `versatile`, `powerful`), price
  /// band (`low` … `very_high`) and retirement notice for the model.
  var copilotCategory: String? = nil
  var costTier: String? = nil
  var retiringNote: String? = nil
}

/// One Copilot Auto profile as the account's Copilot reports it (desktop
/// `AgentChatCopilotAutoTierOption`): `standard`, `high`, `max` or
/// `intelligence`. A tier Copilot lists but refuses for this plan comes with
/// `enabled: false` and its reason. Decodes from anything: a bad row reads as
/// an empty tier, which the picker leaves out.
struct AgentChatCopilotAutoTierOption: Codable, Equatable, Hashable {
  var tier: String
  var label: String
  var description: String? = nil
  var enabled: Bool = true
  var reason: String? = nil
  /// High and Max run several passes, each a billed model request.
  var multiPass: Bool = false

  private enum CodingKeys: String, CodingKey { case tier, label, description, enabled, reason, multiPass }

  init(tier: String, label: String, description: String? = nil, enabled: Bool = true, reason: String? = nil, multiPass: Bool = false) {
    self.tier = tier
    self.label = label
    self.description = description
    self.enabled = enabled
    self.reason = reason
    self.multiPass = multiPass
  }

  init(from decoder: Decoder) throws {
    guard let c = try? decoder.container(keyedBy: CodingKeys.self) else {
      tier = ""
      label = ""
      return
    }
    func text(_ key: CodingKeys) -> String? {
      let value = ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      return value?.isEmpty == false ? value : nil
    }
    tier = text(.tier)?.lowercased() ?? ""
    label = text(.label) ?? ""
    description = text(.description)
    enabled = ((try? c.decodeIfPresent(Bool.self, forKey: .enabled)) ?? nil) ?? true
    reason = text(.reason)
    multiPass = ((try? c.decodeIfPresent(Bool.self, forKey: .multiPass)) ?? nil) ?? false
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(tier, forKey: .tier)
    try c.encode(label, forKey: .label)
    try c.encodeIfPresent(description, forKey: .description)
    try c.encode(enabled, forKey: .enabled)
    try c.encodeIfPresent(reason, forKey: .reason)
    try c.encode(multiPass, forKey: .multiPass)
  }
}

extension AgentChatModelInfo {
  /// Mirrors desktop `modelSupportsServiceTier` — case-insensitive lookup so
  /// callers don't have to normalize before checking, e.g. "Fast" vs "fast".
  func supportsServiceTier(_ tier: String) -> Bool {
    let needle = tier.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return false }
    return serviceTiers?.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == needle }) == true
  }

  var supportsCodexFastMode: Bool { supportsServiceTier("fast") }
}

struct AgentChatModelCatalogModel: Codable, Equatable, Identifiable {
  var id: String
  var runtimeModelId: String
  var provider: String
  var providerKey: String
  var groupKey: String
  var displayName: String
  var description: String?
  var isDefault: Bool
  var reasoningEfforts: [AgentChatModelReasoningEffort]?
  var defaultReasoningEffort: String? = nil
  var serviceTiers: [String]?
  var aliases: [String]? = nil
  var maxThinkingTokens: Int?
  var modelId: String?
  var family: String?
  var supportsReasoning: Bool?
  var supportsTools: Bool?
  var cursorAvailability: CursorModelAvailability? = nil
  var color: String?
  var isAvailable: Bool
  var connected: Bool?
  var requiresConfiguration: Bool?
  var sourceRuntime: String?
  var providerId: String?
  var providerName: String?
  var stale: Bool?
  var piProfileId: String? = nil
  var piProviderId: String? = nil
  var piModelId: String? = nil
  /// Copilot model context tiers the catalog advertises (`default`, `long_context`).
  /// Optional: absent for providers without tiers. Window sizes come with them.
  var supportedContextTiers: [String]? = nil
  var contextWindow: Int? = nil
  var longContextWindow: Int? = nil
  /// Copilot Auto only: the profiles the machine's Copilot account may pick.
  var copilotAutoTiers: [AgentChatCopilotAutoTierOption]? = nil
  /// Copilot's picker group, price band and retirement notice (`AgentChatModelInfo`'s).
  var copilotCategory: String? = nil
  var costTier: String? = nil
  var retiringNote: String? = nil
}

struct AgentChatModelCatalogSubsection: Codable, Equatable, Identifiable {
  var id: String { key }
  var key: String
  var label: String
  var models: [AgentChatModelCatalogModel]
}

struct AgentChatModelCatalogProvider: Codable, Equatable, Identifiable {
  var id: String { key }
  var key: String
  var displayName: String
  var badgeColor: String
  var modelCount: Int
  var subsections: [AgentChatModelCatalogSubsection]
}

struct AgentChatModelCatalogGroup: Codable, Equatable, Identifiable {
  var id: String { key }
  var key: String
  var displayName: String
  var providers: [AgentChatModelCatalogProvider]
}

struct AgentChatModelCatalog: Codable, Equatable {
  var groups: [AgentChatModelCatalogGroup]
  var fetchedAt: String
  var stale: Bool?
}

/// A preset's mark as an identity (never artwork): `provider` names a brand
/// mark to draw, `ade` is the built-in Custom mark, and `upload`/`generated`
/// are a picture that lives only on its own machine — drawn remotely as the
/// Custom mark in the preset's accent.
struct SyncMachineInventoryPresetLogo: Codable, Equatable {
  var kind: String
  var providerId: String?
}

/// One saved Custom harness preset from `account.getMachineInventory`
/// (`MachineInventoryPreset` on the host). `bound` means the preset's source —
/// the account, key, or OpenCode sign-in it names — exists on that machine
/// right now, which is exactly the launch's own test.
struct SyncMachineInventoryPreset: Codable, Equatable, Identifiable {
  var id: String
  var name: String
  var harness: String
  var model: String
  /// Absent against an older host; the row then falls back to the Custom mark.
  var logo: SyncMachineInventoryPresetLogo?
  var accentColor: String?
  var bound: Bool
}

/// The subset of the host's `MachineInventoryDetail` the phone needs. Unknown
/// keys (providers, model counts) decode away.
struct SyncMachineInventoryDetail: Codable, Equatable {
  var machineKey: String
  var presets: [SyncMachineInventoryPreset]
  /// The machine's provider accounts. Absent against an older host.
  var providers: [SyncMachineInventoryProvider]? = nil
}

/// One provider's accounts on a machine (`MachineInventoryProviderDetail`).
struct SyncMachineInventoryProvider: Codable, Equatable {
  var provider: String
  var accounts: [SyncMachineInventoryAccount]
}

/// One provider account (`MachineInventoryAccount`). `instanceId` is what a
/// launch names to run on it; the sign-in itself never leaves the machine.
struct SyncMachineInventoryAccount: Codable, Equatable, Identifiable {
  var instanceId: String
  var label: String
  var email: String?
  var plan: String?
  var isDefault: Bool

  var id: String { instanceId }
}

/// Response envelopes for the cross-surface ModelPicker favorites/recents
/// RPC. Each method returns its own keyed wrapper (`{ favorites: [...] }` for
/// favorites methods, `{ recents: [...] }` for recents methods, plus
/// `toggleFavorite` adds an `isFavorite` boolean). Persistence lives in the
/// per-project cr-sqlite DB on the ade-cli host; `MAX_RECENTS = 10`.
struct ModelPickerFavorites: Codable, Equatable {
  var favorites: [String]

  init(favorites: [String] = []) {
    self.favorites = favorites
  }
}

struct ModelPickerToggleFavoriteResult: Codable, Equatable {
  var favorites: [String]
  var isFavorite: Bool

  init(favorites: [String] = [], isFavorite: Bool = false) {
    self.favorites = favorites
    self.isFavorite = isFavorite
  }
}

struct ModelPickerRecents: Codable, Equatable {
  var recents: [String]

  init(recents: [String] = []) {
    self.recents = recents
  }
}

struct LaneListSnapshot: Codable, Identifiable, Equatable {
  var id: String { lane.id }
  var lane: LaneSummary
  var runtime: LaneRuntimeSummary
  var conflictStatus: ConflictStatus?
  var stateSnapshot: LaneStateSnapshotSummary?
}

struct LaneDetailPayload: Codable, Equatable {
  var lane: LaneSummary
  var runtime: LaneRuntimeSummary
  var stateSnapshot: LaneStateSnapshotSummary?
  var conflictStatus: ConflictStatus?
  var overlaps: [ConflictOverlap]
  var syncStatus: GitUpstreamSyncStatus?
  var conflictState: GitConflictState?
  var recentCommits: [GitCommitSummary]
  var diffChanges: DiffChanges?
  var stashes: [GitStashSummary]
  var envInitProgress: LaneEnvInitProgress?
  var sessions: [TerminalSessionSummary]
  var chatSessions: [AgentChatSessionSummary]
  var signature: String? = nil
  var notModified: Bool? = nil
}

struct LaneRefreshPayload: Codable, Equatable {
  var refreshedCount: Int
  var lanes: [LaneSummary]
  var snapshots: [LaneListSnapshot]?
  var signature: String? = nil
  var notModified: Bool? = nil
}

/// The host's conditional-response shell for signature-checked lane commands.
/// A notModified response carries ONLY these fields (no payload body), so it
/// cannot decode as the full payload type — decode this first and fall through
/// to the full decode when `notModified` isn't true.
struct LaneNotModifiedEnvelope: Codable, Equatable {
  var signature: String? = nil
  var notModified: Bool? = nil
}

struct LaneEnvInitStep: Codable, Equatable, Identifiable {
  var id: String { "\(kind):\(label)" }
  var kind: String
  var label: String
  var status: String
  var error: String?
  var durationMs: Int?
}

struct LaneEnvInitProgress: Codable, Equatable {
  var laneId: String
  var steps: [LaneEnvInitStep]
  var startedAt: String
  var completedAt: String?
  var overallStatus: String
}

struct LaneTemplate: Codable, Equatable, Identifiable {
  var id: String
  var name: String
  var description: String?
}

struct SyncRemoteCommandPolicy: Codable, Equatable {
  var viewerAllowed: Bool
  var controllerAllowed: Bool?
  var requiresApproval: Bool?
  var localOnly: Bool?
  var queueable: Bool?
  /// True when the action only reads (safe to retry after a timeout); false
  /// when it mutates state. Nil on older hosts, which fall back to the prefix rule.
  var readOnly: Bool? = nil

  /// Whether a paired phone may call it: open to viewers, or to the owner's
  /// own controller devices.
  var allowsPhone: Bool {
    viewerAllowed || controllerAllowed == true
  }
}

struct SyncRemoteCommandDescriptor: Codable, Equatable, Identifiable {
  var id: String { action }
  var action: String
  /// Runtime-scoped actions deliberately carry no project id. Optional keeps
  /// decoding compatible with older hosts, which are treated as project-scoped.
  var scope: String? = nil
  var policy: SyncRemoteCommandPolicy
}

/// One (scope, policy) of `commandRouting.actionGroups` and its actions.
struct SyncRemoteCommandActionGroup: Codable, Equatable {
  var scope: String? = nil
  var policy: SyncRemoteCommandPolicy
  var actions: [String]
}

struct FilesWorkspace: Codable, Identifiable, Equatable {
  var id: String
  var kind: String
  var laneId: String?
  var name: String
  var branchRef: String? = nil
  var rootPath: String
  var isReadOnlyByDefault: Bool
  /// The machine of a lane workspace on another machine (in memory only; the
  /// id is that lane's namespaced id). Nil for this machine's workspaces.
  var machineName: String? = nil

  init(
    id: String,
    kind: String,
    laneId: String?,
    name: String,
    branchRef: String? = nil,
    rootPath: String,
    isReadOnlyByDefault: Bool,
    machineName: String? = nil
  ) {
    self.id = id
    self.kind = kind
    self.laneId = laneId
    self.name = name
    self.branchRef = branchRef
    self.rootPath = rootPath
    self.isReadOnlyByDefault = isReadOnlyByDefault
    self.machineName = machineName
  }

  private enum CodingKeys: String, CodingKey {
    case id
    case kind
    case laneId
    case name
    case branchRef
    case rootPath
    case isReadOnlyByDefault
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    kind = try container.decode(String.self, forKey: .kind)
    laneId = try container.decodeIfPresent(String.self, forKey: .laneId)
    name = try container.decode(String.self, forKey: .name)
    branchRef = try container.decodeIfPresent(String.self, forKey: .branchRef)
    rootPath = try container.decode(String.self, forKey: .rootPath)
    isReadOnlyByDefault = try container.decode(Bool.self, forKey: .isReadOnlyByDefault)
  }
}

struct FileTreeNode: Codable, Identifiable, Equatable {
  var id: String { path }
  var name: String
  var path: String
  var type: String
  var hasChildren: Bool?
  var children: [FileTreeNode]?
  var changeStatus: String?
  var size: Int?
}

struct SyncFileBlob: Codable, Equatable {
  var path: String
  var size: Int
  var mimeType: String?
  var encoding: String
  var isBinary: Bool
  var content: String
  var languageId: String?
  var previewKind: String? = nil
  var dataUrl: String? = nil
  var contentOmitted: Bool? = nil
  var omittedReason: String? = nil
  /// The machine sent only the first chunk of an oversized text file; `content`
  /// stops there. Desktop streams the rest — iPhone does not, so the viewer has
  /// to say so instead of presenting a prefix as the whole file.
  var isPartial: Bool? = nil
  /// Full size of the file on disk when only part of it was sent. `size` already
  /// carries this today, but the host sends both and older hosts send neither.
  var totalSize: Int? = nil
}

struct ComputerUseArtifactSummary: Codable, Identifiable, Hashable {
  var id: String
  var artifactKind: String
  var backendStyle: String
  var backendName: String
  var sourceToolName: String?
  var originalType: String?
  var title: String
  var description: String?
  var uri: String
  var storageKind: String
  var mimeType: String?
  var metadataJson: String?
  /// Optional for compatibility with hosts that predate lane-scoped proof.
  var laneId: String? = nil
  var createdAt: String
  var ownerKind: String
  var ownerId: String
  var relation: String
  var reviewState: String?
  var workflowState: String?
  var reviewNote: String?
}

struct ComputerUseArtifactReviewMetadata: Codable, Equatable {
  var reviewState: String?
  var workflowState: String?
  var reviewNote: String?
}

struct TerminalResumeLaunchConfig: Codable, Equatable {
  var permissionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
}

struct TerminalResumeMetadata: Codable, Equatable {
  var provider: String
  var targetKind: String
  var targetId: String?
  var launch: TerminalResumeLaunchConfig
  var target: String?
  var permissionMode: String?
  /// Same fields as desktop `TerminalResumeMetadata`. Older hosts and older
  /// phone caches omit them; decode-if-present so a JSON blob that already
  /// carries lineage survives a SQLite round trip.
  var orchestrationParentSessionId: String? = nil
  var launchedBySessionId: String? = nil
  var spawnKind: AgentChatSpawnKind? = nil
}

/// The spawn lineage alone, as the brain stores it in a session's
/// `resume_metadata_json` column when the CLI has no resume record (a Devin
/// CLI, or any CLI before it reports a session id): `{ orchestrationParentSessionId,
/// launchedBySessionId, spawnKind }` with no provider or launch. The full
/// `TerminalResumeMetadata` decode refuses that shape, so lineage reads from
/// this one instead. Each field decodes on its own.
struct TerminalSpawnLineage: Codable, Equatable {
  var orchestrationParentSessionId: String? = nil
  var launchedBySessionId: String? = nil
  var spawnKind: AgentChatSpawnKind? = nil

  init(orchestrationParentSessionId: String? = nil, launchedBySessionId: String? = nil, spawnKind: AgentChatSpawnKind? = nil) {
    self.orchestrationParentSessionId = orchestrationParentSessionId
    self.launchedBySessionId = launchedBySessionId
    self.spawnKind = spawnKind
  }

  private enum CodingKeys: String, CodingKey {
    case orchestrationParentSessionId, launchedBySessionId, spawnKind
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func id(_ key: CodingKeys) -> String? {
      let value = ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      return value?.isEmpty == false ? value : nil
    }
    orchestrationParentSessionId = id(.orchestrationParentSessionId)
    launchedBySessionId = id(.launchedBySessionId)
    spawnKind = (try? c.decodeIfPresent(AgentChatSpawnKind.self, forKey: .spawnKind)) ?? nil
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(orchestrationParentSessionId, forKey: .orchestrationParentSessionId)
    try c.encodeIfPresent(launchedBySessionId, forKey: .launchedBySessionId)
    try c.encodeIfPresent(spawnKind, forKey: .spawnKind)
  }

  var isEmpty: Bool { orchestrationParentSessionId == nil && launchedBySessionId == nil && spawnKind == nil }
}

/// Why a tracked agent CLI waits on its sign-in (desktop `TerminalSignInNeed`).
/// Only what the row needs; extra fields are ignored.
struct TerminalSignInNeed: Codable, Equatable {
  var provider: String? = nil
  /// `no-login`, `signed-out-screen` or `refused`.
  var reason: String? = nil
}

struct FilesQuickOpenItem: Codable, Identifiable, Equatable {
  var id: String { path }
  var path: String
  var score: Double
  /// True for a directory. Mirrors `FilesQuickOpenItem.isDirectory` on the
  /// desktop, which only the composer's `@` menu asks for. Optional so an older
  /// host that never sends the field still decodes — every row is then a file,
  /// exactly as it was before folders became suggestable.
  var isDirectory: Bool? = nil
}

struct FilesSearchTextMatch: Codable, Identifiable, Equatable {
  var id: String { "\(path):\(line):\(column)" }
  var path: String
  var line: Int
  var column: Int
  var preview: String
}

/// Host-authored structured activity (detected from tool calls, or reported by
/// the agent), kept separate from the parent session phase. String fields keep
/// newer host values forward-compatible; presentation only displays the values
/// in `workSessionActivityValues` and the `detected` / `agent` sources.
struct SessionActivityReport: Codable, Equatable {
  var contextTokens: Int? = nil
  var failDetail: String? = nil
  var value: String
  var source: String
  var updatedAt: String
  var reportedAt: String? = nil
}

struct TerminalSessionSummary: Codable, Identifiable, Equatable {
  var id: String
  var laneId: String
  var laneName: String
  var ptyId: String?
  var tracked: Bool
  var pinned: Bool
  var manuallyNamed: Bool?
  var goal: String?
  var toolType: String?
  var title: String
  var status: String
  var startedAt: String
  var endedAt: String?
  /// Latest terminal output timestamp (`terminal_sessions.last_output_at`).
  /// Separate from `activityStatusChangedAt`, which tracks agent-authored detail.
  var lastActivityAt: String? = nil
  var archivedAt: String? = nil
  var settledAt: String? = nil
  var statusNote: String? = nil
  var activityStatus: SessionActivityReport? = nil
  /// Host timestamp of the latest activity report set or explicit clear.
  var activityStatusChangedAt: String? = nil
  var attentionRequestedAt: String? = nil
  var attentionMessage: String? = nil
  var attentionSource: String? = nil
  var lastTurnFailedAt: String? = nil
  /// Tri-state settle override (`"settled"` / `"active"` / nil), consulted at
  /// the declared-settle tier. Mirrors the
  /// desktop `SessionSettleOverride`.
  var settleOverride: String? = nil
  var settleSource: String? = nil
  /// Snooze visibility overlay. `snoozedUntil` is the derived-expiry deadline
  /// (no scheduler exists — every surface compares it to now); `snoozedAt` is
  /// the load-bearing baseline for the early-wake error comparison.
  var snoozedUntil: String? = nil
  var snoozedAt: String? = nil
  /// "Woke" marker, set when a snooze is cleared so the row can explain why.
  /// Cleared once the user visits the session.
  var wokeAt: String? = nil
  var wokeReason: String? = nil
  var exitCode: Int?
  var transcriptPath: String
  var headShaStart: String?
  var headShaEnd: String?
  var lastOutputPreview: String?
  var summary: String?
  var runtimeState: String
  var resumeCommand: String?
  var resumeMetadata: TerminalResumeMetadata?
  var chatIdleSinceAt: String?
  /// Parent chat session id when this terminal was launched from a chat (e.g. App Control,
  /// in-chat terminal drawer). Mirrors the desktop `TerminalSessionSummary.chatSessionId`.
  var chatSessionId: String? = nil
  /// Current pending approval/input item id when the backing chat is waiting on the user.
  var pendingInputItemId: String? = nil
  /// Live-only Codex non-blocking steering question. Older hosts omit it.
  var steeringInput: Bool? = nil
  /// Live-only: a tracked agent CLI, or an open chat, that has not run a turn
  /// yet. The row reads "Ready", not "Done". Older brains and database rows
  /// omit it.
  var awaitingFirstPrompt: Bool? = nil
  /// A resting chat or tracked CLI whose last turn was stopped. The row reads
  /// "Stopped", not "Done". Older brains and database rows omit it.
  var lastTurnInterrupted: Bool? = nil
  /// Live-only: a tracked agent CLI waits on its provider's sign-in on the
  /// terminal's machine; the row reads "Sign in needed". Older brains omit it.
  var signInNeeded: TerminalSignInNeed? = nil
  /// Present when this Work row is a Cursor Cloud chat. Cursor owns that
  /// agent's name, so ADE hides Rename.
  var cursorCloudAgentId: String? = nil
  /// `"cloud"` or `"local"`. Older hosts omit it; when present it wins over a
  /// leftover `cursorCloudAgentId`, matching desktop `cursorSessionRunsInCloud`.
  var cursorRuntime: String? = nil
  /// Identity key of the spawn parent, when the parent is an IDENTITY
  /// session rather than an ordinary chat — today only the CTO, whose key is
  /// `"cto"`. Stamped host-side by `chatSessionProjection` and NEVER derived
  /// here: identity sessions are filtered out of every roster the phone
  /// receives, so the parent is not present to be asked.
  ///
  /// Absent on an older host, and absent for the overwhelmingly common case of
  /// a chat with no parent or an ordinary chat parent. Mirrors
  /// `TerminalSessionSummary.parentIdentityKey` in
  /// `apps/desktop/src/shared/types/sessions.ts`.
  var parentIdentityKey: String? = nil
  /// The scout that started this chat, when one did. Host-stamped, like
  /// `parentIdentityKey`; a project CTO from before scouts has none.
  var parentBotId: String? = nil
  /// Spawn lineage projected from the chat record or CLI resume metadata.
  /// Same-lane `spawnKind == .subagent` chats nest under this parent in the
  /// by-lane Work list. Older hosts omit both keys.
  var orchestrationParentSessionId: String? = nil
  /// Agent chat that launched this session when it has no orchestration parent.
  /// Passive attribution only: it does not nest the row under the launcher.
  var launchedBySessionId: String? = nil
  var spawnKind: AgentChatSpawnKind? = nil
  /// The chat's side chat (`/side`) while it has one, projected by the host
  /// onto session rows and roster rows. Drives the row's side-chat mark.
  var sideChatSessionId: String? = nil
  /// The chat's live goal (Codex `thread/goal`, Claude `/goal`), projected by
  /// the host onto `work.listSessions` rows. Absent on older hosts and on rows
  /// read back from the database, which has no column for it.
  var activeGoal: SessionActiveGoal? = nil
  /// Claude session tag (desktop "Set tag…"). Absent on older hosts.
  var claudeTag: String? = nil
  /// This chat's move to another machine; see `AgentChatCrossMachineHandoffRecord`.
  var crossMachineHandoff: AgentChatCrossMachineHandoffRecord? = nil
  /// Batch move awaiting approval in this caller chat. Older hosts omit it.
  var crossMachineBatchApproval: AgentChatCrossMachineBatchMoveApproval? = nil
  /// Completed model/provider moves of a DAEX chat, oldest first (desktop
  /// `TerminalSessionSummary.modelHandoffHistory`). Drives the row's stack of
  /// provider marks. Older hosts omit it.
  var modelHandoffHistory: [AgentChatModelHandoffEntry]? = nil
  /// The tools this session is using (desktop `TerminalSessionSummary.toolUse`,
  /// kept by the brain that runs it). Older hosts omit it: no marks.
  var toolUse: [SessionToolUse]? = nil
  /// When the running turn began, for the marks' liveness rule. Older hosts omit it.
  var currentTurnStartedAt: String? = nil
  /// Client-only: the segmented setup rail of a chat launch that still owns
  /// this row (`workOverlayChatLaunches`). Never on the wire — not in
  /// `CodingKeys` — and nil for every ordinary session.
  var launchRail: [ChatLaunchRailSegment]? = nil

  /// True when this row is a chat the CTO spawned. The host only stamps
  /// `parentIdentityKey` when there genuinely is a parent, so the key alone is
  /// the whole test — nothing here re-checks for a parent id the phone may not
  /// have been sent.
  var isCtoChild: Bool { parentIdentityKey == "cto" }

  static func == (lhs: TerminalSessionSummary, rhs: TerminalSessionSummary) -> Bool {
    // One guard, not a chain of `&&`: each `&&` takes its right side as an
    // autoclosure, and across this many fields the chain copied both
    // summaries over and over. SwiftUI runs this for every Work row on every
    // list pass, so the copies made a pass slow.
    guard lhs.id == rhs.id,
      lhs.laneId == rhs.laneId,
      lhs.laneName == rhs.laneName,
      lhs.ptyId == rhs.ptyId,
      lhs.tracked == rhs.tracked,
      lhs.pinned == rhs.pinned,
      lhs.manuallyNamed == rhs.manuallyNamed,
      lhs.goal == rhs.goal,
      lhs.toolType == rhs.toolType,
      lhs.title == rhs.title,
      lhs.status == rhs.status,
      lhs.startedAt == rhs.startedAt,
      lhs.endedAt == rhs.endedAt,
      lhs.lastActivityAt == rhs.lastActivityAt,
      lhs.archivedAt == rhs.archivedAt,
      lhs.settledAt == rhs.settledAt,
      lhs.statusNote == rhs.statusNote,
      lhs.activityStatus == rhs.activityStatus,
      lhs.activityStatusChangedAt == rhs.activityStatusChangedAt,
      lhs.attentionRequestedAt == rhs.attentionRequestedAt,
      lhs.attentionMessage == rhs.attentionMessage,
      lhs.attentionSource == rhs.attentionSource,
      lhs.lastTurnFailedAt == rhs.lastTurnFailedAt,
      lhs.settleOverride == rhs.settleOverride,
      lhs.settleSource == rhs.settleSource,
      lhs.snoozedUntil == rhs.snoozedUntil,
      lhs.snoozedAt == rhs.snoozedAt,
      lhs.wokeAt == rhs.wokeAt,
      lhs.wokeReason == rhs.wokeReason,
      lhs.exitCode == rhs.exitCode,
      lhs.transcriptPath == rhs.transcriptPath,
      lhs.headShaStart == rhs.headShaStart,
      lhs.headShaEnd == rhs.headShaEnd,
      lhs.lastOutputPreview == rhs.lastOutputPreview,
      lhs.summary == rhs.summary,
      lhs.runtimeState == rhs.runtimeState,
      lhs.resumeCommand == rhs.resumeCommand,
      lhs.resumeMetadata?.provider == rhs.resumeMetadata?.provider,
      lhs.resumeMetadata?.targetKind == rhs.resumeMetadata?.targetKind,
      lhs.resumeMetadata?.targetId == rhs.resumeMetadata?.targetId,
      lhs.resumeMetadata?.target == rhs.resumeMetadata?.target,
      lhs.resumeMetadata?.launch == rhs.resumeMetadata?.launch,
      lhs.resumeMetadata?.permissionMode == rhs.resumeMetadata?.permissionMode,
      lhs.chatIdleSinceAt == rhs.chatIdleSinceAt,
      lhs.chatSessionId == rhs.chatSessionId,
      lhs.pendingInputItemId == rhs.pendingInputItemId,
      lhs.steeringInput == rhs.steeringInput,
      lhs.awaitingFirstPrompt == rhs.awaitingFirstPrompt,
      lhs.lastTurnInterrupted == rhs.lastTurnInterrupted,
      lhs.signInNeeded == rhs.signInNeeded,
      lhs.cursorCloudAgentId == rhs.cursorCloudAgentId,
      lhs.cursorRuntime == rhs.cursorRuntime,
      lhs.parentIdentityKey == rhs.parentIdentityKey,
      lhs.parentBotId == rhs.parentBotId,
      lhs.orchestrationParentSessionId == rhs.orchestrationParentSessionId,
      lhs.launchedBySessionId == rhs.launchedBySessionId,
      lhs.spawnKind == rhs.spawnKind,
      lhs.sideChatSessionId == rhs.sideChatSessionId,
      lhs.activeGoal == rhs.activeGoal,
      lhs.claudeTag == rhs.claudeTag,
      lhs.crossMachineHandoff == rhs.crossMachineHandoff,
      lhs.crossMachineBatchApproval == rhs.crossMachineBatchApproval,
      lhs.modelHandoffHistory == rhs.modelHandoffHistory,
      lhs.toolUse == rhs.toolUse,
      lhs.currentTurnStartedAt == rhs.currentTurnStartedAt,
      lhs.launchRail == rhs.launchRail
    else { return false }
    return true
  }
}

extension TerminalSessionSummary {
  private enum CodingKeys: String, CodingKey {
    case id
    case laneId
    case laneName
    case ptyId
    case tracked
    case pinned
    case manuallyNamed
    case goal
    case toolType
    case title
    case status
    case startedAt
    case endedAt
    case lastActivityAt
    case archivedAt
    case settledAt
    case statusNote
    case activityStatus
    case activityStatusChangedAt
    case attentionRequestedAt
    case attentionMessage
    case attentionSource
    case lastTurnFailedAt
    case settleOverride
    case settleSource
    case snoozedUntil
    case snoozedAt
    case wokeAt
    case wokeReason
    case exitCode
    case transcriptPath
    case headShaStart
    case headShaEnd
    case lastOutputPreview
    case summary
    case runtimeState
    case resumeCommand
    case resumeMetadata
    case chatIdleSinceAt
    case chatSessionId
    case pendingInputItemId
    case steeringInput
    case awaitingFirstPrompt
    case lastTurnInterrupted
    case signInNeeded
    case cursorCloudAgentId
    case cursorRuntime
    case parentIdentityKey
    case parentBotId
    case orchestrationParentSessionId
    case launchedBySessionId
    case spawnKind
    case sideChatSessionId
    case activeGoal
    case claudeTag
    case crossMachineHandoff
    case crossMachineBatchApproval
    case modelHandoffHistory
    case toolUse
    case currentTurnStartedAt
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    laneId = try container.decode(String.self, forKey: .laneId)
    laneName = try container.decode(String.self, forKey: .laneName)
    ptyId = try container.decodeIfPresent(String.self, forKey: .ptyId)
    tracked = try container.decode(Bool.self, forKey: .tracked)
    pinned = try container.decode(Bool.self, forKey: .pinned)
    manuallyNamed = try container.decodeIfPresent(Bool.self, forKey: .manuallyNamed)
    goal = try container.decodeIfPresent(String.self, forKey: .goal)
    toolType = try container.decodeIfPresent(String.self, forKey: .toolType)
    title = try container.decode(String.self, forKey: .title)
    status = try container.decode(String.self, forKey: .status)
    startedAt = try container.decode(String.self, forKey: .startedAt)
    endedAt = try container.decodeIfPresent(String.self, forKey: .endedAt)
    lastActivityAt = try container.decodeIfPresent(String.self, forKey: .lastActivityAt)
    archivedAt = try container.decodeIfPresent(String.self, forKey: .archivedAt)
    settledAt = try container.decodeIfPresent(String.self, forKey: .settledAt)
    statusNote = try container.decodeIfPresent(String.self, forKey: .statusNote)
    activityStatus = try container.decodeIfPresent(SessionActivityReport.self, forKey: .activityStatus)
    activityStatusChangedAt = try container.decodeIfPresent(String.self, forKey: .activityStatusChangedAt)
    attentionRequestedAt = try container.decodeIfPresent(String.self, forKey: .attentionRequestedAt)
    attentionMessage = try container.decodeIfPresent(String.self, forKey: .attentionMessage)
    attentionSource = try container.decodeIfPresent(String.self, forKey: .attentionSource)
    lastTurnFailedAt = try container.decodeIfPresent(String.self, forKey: .lastTurnFailedAt)
    settleOverride = try container.decodeIfPresent(String.self, forKey: .settleOverride)
    settleSource = try container.decodeIfPresent(String.self, forKey: .settleSource)
    snoozedUntil = try container.decodeIfPresent(String.self, forKey: .snoozedUntil)
    snoozedAt = try container.decodeIfPresent(String.self, forKey: .snoozedAt)
    wokeAt = try container.decodeIfPresent(String.self, forKey: .wokeAt)
    wokeReason = try container.decodeIfPresent(String.self, forKey: .wokeReason)
    exitCode = try container.decodeIfPresent(Int.self, forKey: .exitCode)
    transcriptPath = try container.decode(String.self, forKey: .transcriptPath)
    headShaStart = try container.decodeIfPresent(String.self, forKey: .headShaStart)
    headShaEnd = try container.decodeIfPresent(String.self, forKey: .headShaEnd)
    lastOutputPreview = try container.decodeIfPresent(String.self, forKey: .lastOutputPreview)
    summary = try container.decodeIfPresent(String.self, forKey: .summary)
    runtimeState = try container.decode(String.self, forKey: .runtimeState)
    resumeCommand = try container.decodeIfPresent(String.self, forKey: .resumeCommand)
    resumeMetadata = try container.decodeIfPresent(TerminalResumeMetadata.self, forKey: .resumeMetadata)
    chatIdleSinceAt = try container.decodeIfPresent(String.self, forKey: .chatIdleSinceAt)
    chatSessionId = try container.decodeIfPresent(String.self, forKey: .chatSessionId)
    pendingInputItemId = try container.decodeIfPresent(String.self, forKey: .pendingInputItemId)
    steeringInput = try container.decodeIfPresent(Bool.self, forKey: .steeringInput)
    // Tolerant: these decorate the row and must never drop it.
    awaitingFirstPrompt = (try? container.decodeIfPresent(Bool.self, forKey: .awaitingFirstPrompt)) ?? nil
    lastTurnInterrupted = (try? container.decodeIfPresent(Bool.self, forKey: .lastTurnInterrupted)) ?? nil
    signInNeeded = (try? container.decodeIfPresent(TerminalSignInNeed.self, forKey: .signInNeeded)) ?? nil
    cursorCloudAgentId = try container.decodeIfPresent(String.self, forKey: .cursorCloudAgentId)
    cursorRuntime = try container.decodeIfPresent(String.self, forKey: .cursorRuntime)
    parentIdentityKey = try container.decodeIfPresent(String.self, forKey: .parentIdentityKey)
    parentBotId = try container.decodeIfPresent(String.self, forKey: .parentBotId)
    orchestrationParentSessionId = try container.decodeIfPresent(String.self, forKey: .orchestrationParentSessionId)
    launchedBySessionId = try container.decodeIfPresent(String.self, forKey: .launchedBySessionId)
    spawnKind = try container.decodeIfPresent(AgentChatSpawnKind.self, forKey: .spawnKind)
    sideChatSessionId = try? container.decodeIfPresent(String.self, forKey: .sideChatSessionId)
    // Tolerant: a goal shape this build does not know drops the decoration,
    // never the row.
    activeGoal = try? container.decodeIfPresent(SessionActiveGoal.self, forKey: .activeGoal)
    claudeTag = try? container.decodeIfPresent(String.self, forKey: .claudeTag)
    crossMachineHandoff = try? container.decodeIfPresent(AgentChatCrossMachineHandoffRecord.self, forKey: .crossMachineHandoff)
    crossMachineBatchApproval = try? container.decodeIfPresent(AgentChatCrossMachineBatchMoveApproval.self, forKey: .crossMachineBatchApproval)
    // Tolerant: an entry this build cannot read drops the stack, never the row.
    modelHandoffHistory = try? container.decodeIfPresent([AgentChatModelHandoffEntry].self, forKey: .modelHandoffHistory)
    // Tolerant like the decorations above: a mark this build cannot read drops the marks, never the row.
    toolUse = try? container.decodeIfPresent([SessionToolUse].self, forKey: .toolUse)
    currentTurnStartedAt = try? container.decodeIfPresent(String.self, forKey: .currentTurnStartedAt)
  }
}

/// One completed model/provider move of a chat (desktop `AgentChatModelHandoff`).
struct AgentChatModelHandoffEntry: Codable, Equatable {
  var fromProvider: String
  var toProvider: String
  var fromModelId: String? = nil
  var toModelId: String? = nil
}

struct GitHubPrStackMembership: Codable, Equatable {
  var id: String
  var number: Int
  var size: Int
  var position: Int
  var baseBranch: String
  /// How many open PRs a merge of this PR covers. 1 = the bottom open PR.
  /// Nil from an older host.
  var openThroughHere: Int? = nil
}

struct GitHubPrStackEntry: Codable, Identifiable, Equatable {
  var id: Int { githubPrNumber }
  var githubPrNumber: Int
  var position: Int
  var state: String
  var isDraft: Bool
  var mergedAt: String?
  var headBranch: String
  var headSha: String
}

struct GitHubPrStack: Codable, Identifiable, Equatable {
  var id: String
  var number: Int
  var baseBranch: String
  var open: Bool
  var entries: [GitHubPrStackEntry]
  var createdAt: String
  var syncedAt: String
  var lastError: String?
}

struct PrSummary: Codable, Identifiable, Equatable {
  var id: String
  var laneId: String
  var projectId: String
  var repoOwner: String
  var repoName: String
  var githubPrNumber: Int
  var githubUrl: String
  var githubNodeId: String?
  var title: String
  var state: String
  var baseBranch: String
  var headBranch: String
  var checksStatus: String
  var reviewStatus: String
  var additions: Int
  var deletions: Int
  var lastSyncedAt: String?
  var createdAt: String
  var updatedAt: String
  /// GitHub merge timestamp. Optional because legacy hosts omit it.
  var mergedAt: String? = nil
  /// "pr_target" or "lane_base". Optional because legacy hosts / non-lane PRs omit it.
  var creationStrategy: String? = nil
  /// Native GitHub stack membership. Nil against hosts before stacked PR support.
  var stack: GitHubPrStackMembership? = nil
  /// Chats that explicitly opened or worked on this PR.
  var chatSessionIds: [String]? = nil
  /// Chats that unlinked this PR. Fallback display must not revive these.
  var dismissedChatSessionIds: [String]? = nil
  /// ADE-135. One sentence explaining a non-obvious checks rollup, e.g. "3 checks
  /// reported, none from a CI provider." Nil when the state speaks for itself, and
  /// on hosts that predate the rollup.
  var checksReason: String? = nil
  /// Required check contexts that never reported, in the order GitHub declared them.
  var checksMissingRequired: [String]? = nil
}

struct PullRequestListItem: Codable, Identifiable, Equatable {
  var id: String
  var laneId: String
  var laneName: String?
  var projectId: String
  var repoOwner: String
  var repoName: String
  var githubPrNumber: Int
  var githubUrl: String
  var title: String
  var state: String
  var baseBranch: String
  var headBranch: String
  var checksStatus: String
  var reviewStatus: String
  var additions: Int
  var deletions: Int
  var lastSyncedAt: String?
  var createdAt: String
  var updatedAt: String
  var adeKind: String?
  var linkedGroupId: String?
  var linkedGroupType: String?
  var linkedGroupName: String?
  var linkedGroupPosition: Int?
  var linkedGroupCount: Int
  var workflowDisplayState: String?
  var cleanupState: String?
  var stack: GitHubPrStackMembership? = nil
  var mergedAt: String? = nil
  var detached: PrDetachedLane? = nil
  var mergedBy: PrMergedBy? = nil
  var mergeMethod: String? = nil
  var commitCount: Int? = nil
  var changedFiles: Int? = nil
  /// See `PrSummary.checksReason`.
  var checksReason: String? = nil
  /// See `PrSummary.checksMissingRequired`.
  var checksMissingRequired: [String]? = nil
  /// Chat sessions explicitly linked to this PR (`pull_request_chat_sessions`).
  /// Mirrors `PrSummary.chatSessionIds` on the desktop. A PR with links is
  /// visible to the chats that own them even once its lane moves branch; a PR
  /// with none is legacy data and falls back to the branch rule.
  var chatSessionIds: [String]? = nil
  /// Chats that unlinked this PR. Fallback display must not revive these.
  var dismissedChatSessionIds: [String]? = nil
  /// The linked chats that live on another lane. Mirrors
  /// `PrSummary.crossLaneChatSessionIds`: a stack coordinator's link does not
  /// take the PR away from the chats on its own lane.
  var crossLaneChatSessionIds: [String]? = nil
}

struct PullRequestDraftSuggestion: Codable, Equatable {
  var title: String
  var body: String
}

/// GitHub merge-box state, mirrored from the desktop `MergeStateStatus` union
/// (GraphQL `mergeStateStatus`, normalized lowercase). Decoded safely: an
/// unrecognized wire value falls back to `.unknown` rather than failing the
/// whole snapshot decode.
enum PrMergeStateStatus: String, Codable, Equatable {
  case behind
  case blocked
  case clean
  case dirty
  case draft
  case hasHooks = "has_hooks"
  case unknown
  case unstable

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = PrMergeStateStatus(rawValue: raw.lowercased()) ?? .unknown
  }
}

/// GitHub GraphQL `reviewDecision`. Null on the wire when no reviews are
/// required; an unrecognized value decodes to nil so older/newer hosts don't
/// break the snapshot decode.
enum PrReviewDecisionValue: String, Codable, Equatable {
  case approved
  case changesRequested = "changes_requested"
  case reviewRequired = "review_required"
  /// A value from a newer host. Decoding falls back here rather than
  /// failing the payload that carries it.
  case unknown

  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = PrReviewDecisionValue(rawValue: raw) ?? .unknown
  }
}

struct PrStatus: Codable, Equatable {
  var prId: String
  var state: String
  var checksStatus: String
  /// See `PrSummary.checksReason`.
  var checksReason: String?
  /// See `PrSummary.checksMissingRequired`.
  var checksMissingRequired: [String]?
  var reviewStatus: String
  var isMergeable: Bool
  var mergeConflicts: Bool
  var behindBaseBy: Int
  /// GitHub merge-box state. Optional/nil for older runtimes or while computing.
  var mergeStateStatus: PrMergeStateStatus?
  /// GitHub GraphQL `reviewDecision`. Nil when no reviews are required.
  var reviewDecision: PrReviewDecisionValue?
  /// Approving reviews counted, when GitHub exposes it (for "0 of 1").
  var approvalsCount: Int?
  /// Required approving reviews, when GitHub exposes it.
  var requiredApprovals: Int?
  /// True while GitHub is still computing mergeability — the merge UI keeps polling.
  var mergeabilityComputing: Bool?
  /// Viewer can bypass branch protection (admin / bypass permission).
  var canBypass: Bool?
  /// Head SHA at the time status was computed; used for the stale-head guard.
  var headSha: String?
  /// Repository setting "Allow auto-merge". Nil against older hosts.
  var autoMergeAllowed: Bool? = nil
  /// Auto-merge is armed on this PR.
  var autoMergeEnabled: Bool? = nil
  /// Method the armed auto-merge will use ("squash" / "merge" / "rebase").
  var autoMergeMethod: String? = nil

  /// Decodes an unknown `reviewDecision` string to nil instead of throwing, so a
  /// new GitHub enum value never fails the whole snapshot decode. All other
  /// fields use synthesized decoding via `decodeIfPresent` semantics.
  private enum CodingKeys: String, CodingKey {
    case prId, state, checksStatus, checksReason, checksMissingRequired
    case reviewStatus, isMergeable, mergeConflicts, behindBaseBy
    case mergeStateStatus, reviewDecision, approvalsCount, requiredApprovals
    case mergeabilityComputing, canBypass, headSha
    case autoMergeAllowed, autoMergeEnabled, autoMergeMethod
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    prId = try c.decode(String.self, forKey: .prId)
    state = try c.decode(String.self, forKey: .state)
    checksStatus = try c.decode(String.self, forKey: .checksStatus)
    // ADE-135 additions: absent on hosts that predate the rollup, never fatal.
    checksReason = try c.decodeIfPresent(String.self, forKey: .checksReason)
    checksMissingRequired = try c.decodeIfPresent([String].self, forKey: .checksMissingRequired)
    reviewStatus = try c.decode(String.self, forKey: .reviewStatus)
    isMergeable = try c.decode(Bool.self, forKey: .isMergeable)
    mergeConflicts = try c.decode(Bool.self, forKey: .mergeConflicts)
    behindBaseBy = try c.decode(Int.self, forKey: .behindBaseBy)
    mergeStateStatus = try c.decodeIfPresent(PrMergeStateStatus.self, forKey: .mergeStateStatus)
    // Unknown reviewDecision → nil rather than a decode failure.
    if let raw = try c.decodeIfPresent(String.self, forKey: .reviewDecision) {
      reviewDecision = PrReviewDecisionValue(rawValue: raw)
    } else {
      reviewDecision = nil
    }
    approvalsCount = try c.decodeIfPresent(Int.self, forKey: .approvalsCount)
    requiredApprovals = try c.decodeIfPresent(Int.self, forKey: .requiredApprovals)
    mergeabilityComputing = try c.decodeIfPresent(Bool.self, forKey: .mergeabilityComputing)
    canBypass = try c.decodeIfPresent(Bool.self, forKey: .canBypass)
    headSha = try c.decodeIfPresent(String.self, forKey: .headSha)
    autoMergeAllowed = try c.decodeIfPresent(Bool.self, forKey: .autoMergeAllowed)
    autoMergeEnabled = try c.decodeIfPresent(Bool.self, forKey: .autoMergeEnabled)
    autoMergeMethod = try c.decodeIfPresent(String.self, forKey: .autoMergeMethod)
  }

  /// Memberwise init retained for previews / tests now that a custom decoder
  /// suppresses Swift's synthesized one.
  init(
    prId: String,
    state: String,
    checksStatus: String,
    checksReason: String? = nil,
    checksMissingRequired: [String]? = nil,
    reviewStatus: String,
    isMergeable: Bool,
    mergeConflicts: Bool,
    behindBaseBy: Int,
    mergeStateStatus: PrMergeStateStatus? = nil,
    reviewDecision: PrReviewDecisionValue? = nil,
    approvalsCount: Int? = nil,
    requiredApprovals: Int? = nil,
    mergeabilityComputing: Bool? = nil,
    canBypass: Bool? = nil,
    headSha: String? = nil
  ) {
    self.prId = prId
    self.state = state
    self.checksStatus = checksStatus
    self.checksReason = checksReason
    self.checksMissingRequired = checksMissingRequired
    self.reviewStatus = reviewStatus
    self.isMergeable = isMergeable
    self.mergeConflicts = mergeConflicts
    self.behindBaseBy = behindBaseBy
    self.mergeStateStatus = mergeStateStatus
    self.reviewDecision = reviewDecision
    self.approvalsCount = approvalsCount
    self.requiredApprovals = requiredApprovals
    self.mergeabilityComputing = mergeabilityComputing
    self.canBypass = canBypass
    self.headSha = headSha
  }
}

struct PrCheck: Codable, Identifiable, Equatable {
  var id: String { "\(name)-\(detailsUrl ?? "none")" }
  var name: String
  var status: String
  var conclusion: String?
  var detailsUrl: String?
  var startedAt: String?
  var completedAt: String?
}

struct PrReview: Codable, Identifiable, Equatable {
  var id: String { "\(reviewer)-\(submittedAt ?? "pending")" }
  var reviewer: String
  var state: String
  var body: String?
  var submittedAt: String?
  /// GitHub marks the reviewer as an app or bot. Nil against older hosts.
  var reviewerIsBot: Bool? = nil
}

struct PrComment: Codable, Identifiable, Equatable {
  var id: String
  var author: String
  /// GitHub marks the author as an app or bot. Nil against older hosts.
  var authorIsBot: Bool? = nil
  var body: String?
  var source: String
  var url: String?
  var path: String?
  var line: Int?
  var createdAt: String?
  var updatedAt: String?
  /// REST database id used by comment edit endpoints. Nil against older hosts.
  var githubId: Int? = nil
  /// Global GraphQL node id used by reaction mutations. Nil against older hosts.
  var nodeId: String? = nil
  /// GitHub reaction rollups. Nil/empty against older hosts that omit them.
  var reactions: [PrReviewThreadReaction]? = nil
}

struct PrFile: Codable, Identifiable, Equatable {
  var id: String { filename }
  var filename: String
  var status: String
  var additions: Int
  var deletions: Int
  var patch: String?
  var previousFilename: String?
}

struct PrDetail: Codable, Equatable {
  var prId: String
  var body: String?
  var assignees: [PrUser]
  var author: PrUser
  var isDraft: Bool
  var labels: [PrLabel]
  var requestedReviewers: [PrUser]
  var milestone: String?
  var linkedIssues: [PrLinkedIssue]
  /// Global GraphQL node id for the pull request itself. Nil against older hosts.
  var nodeId: String? = nil
  /// GitHub reaction rollups on the PR body. Nil/empty against older hosts.
  var reactions: [PrReviewThreadReaction]? = nil
}

struct PrLabel: Codable, Identifiable, Equatable {
  var id: String { name }
  var name: String
  var color: String
  var description: String?
}

struct PrUser: Codable, Identifiable, Equatable {
  var id: String { login }
  var login: String
  var avatarUrl: String?
  /// GitHub marks the account as an app or bot. Nil against older hosts.
  var isBot: Bool? = nil
}

struct PrLinkedIssue: Codable, Identifiable, Equatable {
  var id: Int { number }
  var number: Int
  var title: String
  var state: String
}

public struct PrCommit: Codable, Equatable, Identifiable {
  public var id: String { sha }
  public var sha: String
  public var shortSha: String
  public var message: String
  public var authorLogin: String?
  public var authorName: String?
  public var authorEmail: String?
  public var committedDate: String
  /// "success" / "failure" / "pending" / "none". Optional for defensive decoding.
  public var checkStatus: String?

  private enum TopKeys: String, CodingKey {
    case sha, shortSha, message, author, committedDate, checkStatus
  }

  private enum AuthorKeys: String, CodingKey {
    case login, name, email
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: TopKeys.self)
    self.sha = try container.decode(String.self, forKey: .sha)
    self.shortSha = try container.decodeIfPresent(String.self, forKey: .shortSha) ?? String(sha.prefix(7))
    self.message = try container.decodeIfPresent(String.self, forKey: .message) ?? ""
    self.committedDate = try container.decodeIfPresent(String.self, forKey: .committedDate) ?? ""
    self.checkStatus = try container.decodeIfPresent(String.self, forKey: .checkStatus)

    if let authorContainer = try? container.nestedContainer(keyedBy: AuthorKeys.self, forKey: .author) {
      self.authorLogin = try authorContainer.decodeIfPresent(String.self, forKey: .login)
      self.authorName = try authorContainer.decodeIfPresent(String.self, forKey: .name)
      self.authorEmail = try authorContainer.decodeIfPresent(String.self, forKey: .email)
    } else {
      self.authorLogin = nil
      self.authorName = nil
      self.authorEmail = nil
    }
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: TopKeys.self)
    try container.encode(sha, forKey: .sha)
    try container.encode(shortSha, forKey: .shortSha)
    try container.encode(message, forKey: .message)
    try container.encode(committedDate, forKey: .committedDate)
    try container.encodeIfPresent(checkStatus, forKey: .checkStatus)
    var authorContainer = container.nestedContainer(keyedBy: AuthorKeys.self, forKey: .author)
    try authorContainer.encodeIfPresent(authorLogin, forKey: .login)
    try authorContainer.encodeIfPresent(authorName, forKey: .name)
    try authorContainer.encodeIfPresent(authorEmail, forKey: .email)
  }

  public init(
    sha: String,
    shortSha: String,
    message: String,
    authorLogin: String?,
    authorName: String?,
    authorEmail: String?,
    committedDate: String,
    checkStatus: String?
  ) {
    self.sha = sha
    self.shortSha = shortSha
    self.message = message
    self.authorLogin = authorLogin
    self.authorName = authorName
    self.authorEmail = authorEmail
    self.committedDate = committedDate
    self.checkStatus = checkStatus
  }
}

struct PullRequestSnapshot: Codable, Equatable {
  var detail: PrDetail?
  var status: PrStatus?
  var checks: [PrCheck]
  var reviews: [PrReview]
  var comments: [PrComment]
  var files: [PrFile]
  /// Optional to remain defensive against older hosts that don't surface commits.
  var commits: [PrCommit]? = nil
  /// Array fields (`checks`, `reviews`, `comments`, `files`) explicitly stored
  /// in SQLite or returned by a live fetch (including authoritative empty
  /// arrays `[]`), as opposed to NULL/omitted columns on a partial row.
  var populatedArrayParts: Set<String>? = nil

  private enum CodingKeys: String, CodingKey {
    case detail, status, checks, reviews, comments, files, commits
  }

  func hasPopulatedArrayPart(_ part: String) -> Bool {
    if let populatedArrayParts {
      return populatedArrayParts.contains(part)
    }
    switch part {
    case "checks": return !checks.isEmpty
    case "reviews": return !reviews.isEmpty
    case "comments": return !comments.isEmpty
    case "files": return !files.isEmpty
    default: return false
    }
  }
}

struct GitHubRepoRef: Codable, Equatable {
  var owner: String
  var name: String
  var defaultBranch: String?
}

struct GitHubPrListItem: Codable, Identifiable, Equatable {
  var id: String
  var scope: String
  var repoOwner: String
  var repoName: String
  var githubPrNumber: Int
  var githubUrl: String
  var title: String
  var state: String
  var isDraft: Bool
  var baseBranch: String?
  var headBranch: String?
  /// Owner/name of the PR's head repository. Differs from `repoOwner`/`repoName`
  /// for fork PRs; used to reject a fork PR whose head branch name coincides with
  /// a local lane branch. Nil against older hosts that don't send these fields.
  var headRepoOwner: String? = nil
  var headRepoName: String? = nil
  var author: String?
  var createdAt: String
  var updatedAt: String
  var linkedPrId: String?
  var linkedGroupId: String?
  var linkedLaneId: String?
  var linkedLaneName: String?
  var adeKind: String?
  var workflowDisplayState: String?
  var cleanupState: String?
  var labels: [PrLabel]
  var isBot: Bool
  var commentCount: Int
  var stack: GitHubPrStackMembership? = nil
  /// Lane provenance frozen when the lane was deleted. Present instead of
  /// `linkedLaneId`/`linkedLaneName` once a PR outlives its lane.
  var detached: PrDetachedLane? = nil
  /// How the PR shipped. All nil for PRs merged before the host recorded this, and
  /// against older desktop hosts — hence optional with defaults, or decoding the whole
  /// snapshot would throw.
  var mergedAt: String? = nil
  var mergedBy: PrMergedBy? = nil
  var mergeMethod: String? = nil
  var additions: Int? = nil
  var deletions: Int? = nil
  var commitCount: Int? = nil
  var changedFiles: Int? = nil
}

/// What ADE remembers about the lane a merged PR was built in, after that lane is gone.
/// The counts cannot be recomputed — the lane's sessions and artifacts are deleted with
/// it — so the host freezes them at detach time.
struct PrDetachedLane: Codable, Equatable {
  var at: String
  var laneName: String?
  var laneColor: String?
  var chats: Int
  var artifacts: Int
  var checkpoints: Int
}

struct PrMergedBy: Codable, Equatable {
  var login: String
  var avatarUrl: String?
}

struct GitHubPrSnapshot: Codable, Equatable {
  var repo: GitHubRepoRef?
  var viewerLogin: String?
  /// Account selected for write-capable GitHub mutations, when distinct from
  /// `viewerLogin`. Nil against older hosts and when the accounts coincide.
  var writeViewerLogin: String? = nil
  var repoPullRequests: [GitHubPrListItem]
  var externalPullRequests: [GitHubPrListItem]
  var syncedAt: String
  var history: GitHubPrSnapshotHistory? = nil
  var stacks: [GitHubPrStack]? = nil
}

struct GitHubPrSnapshotHistory: Codable, Equatable {
  var includeExternalClosed: Bool
  var pageLimit: Int
  var repoPullRequestsLoaded: Int
  var repoPullRequestsMayHaveMore: Bool
  var repoPullRequestCounts: GitHubPrSnapshotCounts?
}

struct GitHubPrSnapshotCounts: Codable, Equatable {
  var open: Int
  var closed: Int
  var merged: Int
}

struct PrReviewThreadReaction: Codable, Identifiable, Equatable {
  var id: String
  var content: String
  var user: String
  /// REST reaction rollups use one synthetic entry with an exact aggregate count.
  var count: Int? = nil
}

struct PrReviewThreadComment: Codable, Identifiable, Equatable {
  var id: String
  var author: String
  var authorAvatarUrl: String?
  /// GitHub GraphQL `__typename == "Bot"`; GraphQL bot logins have no `[bot]`.
  var authorIsBot: Bool? = nil
  var body: String?
  var url: String?
  var createdAt: String?
  var updatedAt: String?
  /// REST database id used by the inline-comment edit endpoint. Nil against older hosts.
  var githubId: Int? = nil
  /// GitHub reaction rollups. Nil/empty against older hosts that omit them.
  var reactions: [PrReviewThreadReaction]? = nil
}

struct PrReviewThread: Codable, Identifiable, Equatable {
  var id: String
  var isResolved: Bool
  var isOutdated: Bool
  var path: String?
  var line: Int?
  var originalLine: Int?
  var startLine: Int?
  var originalStartLine: Int?
  var diffSide: String?
  var url: String?
  var createdAt: String?
  var updatedAt: String?
  var comments: [PrReviewThreadComment]
}

struct PrActionStep: Codable, Identifiable, Equatable {
  var id: String { "\(number)-\(name)" }
  var name: String
  var status: String
  var conclusion: String?
  var number: Int
  var startedAt: String?
  var completedAt: String?
}

struct PrActionJob: Codable, Identifiable, Equatable {
  var id: Int
  var name: String
  var status: String
  var conclusion: String?
  var startedAt: String?
  var completedAt: String?
  var steps: [PrActionStep]
}

struct PrActionRun: Codable, Identifiable, Equatable {
  var id: Int
  var name: String
  var status: String
  var conclusion: String?
  var headSha: String
  var htmlUrl: String
  var createdAt: String
  var updatedAt: String
  var jobs: [PrActionJob]
}

struct PrActivityEvent: Codable, Identifiable, Equatable {
  var id: String
  var type: String
  var author: String?
  var avatarUrl: String?
  var body: String?
  var timestamp: String
  var metadata: [String: RemoteJSONValue]?
}

/// One host round trip for the full GitHub detail surface when a PR has not
/// been mapped into ADE yet. Keeping the sidecars together avoids mobile
/// command fan-out and makes the detail screen usable before lane mapping.
struct PrMobileGithubDetailSnapshot: Codable, Equatable {
  var item: GitHubPrListItem
  var snapshot: PullRequestSnapshot
  var reviewThreads: [PrReviewThread]
  var actionRuns: [PrActionRun]
  var activity: [PrActivityEvent]
  var unavailableParts: [String]
}

struct PrDeployment: Codable, Identifiable, Equatable {
  var id: String
  var environment: String
  var state: String
  var description: String?
  var environmentUrl: String?
  var logUrl: String?
  var sha: String
  var ref: String?
  var creator: String?
  var createdAt: String?
  var updatedAt: String?
}

struct PullRequestSnapshotHydration: Codable, Equatable, Identifiable {
  var id: String { prId }
  var prId: String
  var detail: PrDetail?
  var status: PrStatus?
  var checks: [PrCheck]
  var reviews: [PrReview]
  var comments: [PrComment]
  var files: [PrFile]
  /// Optional for defensive decoding against older hosts.
  var commits: [PrCommit]? = nil
  var updatedAt: String?
}

struct PullRequestRefreshPayload: Codable, Equatable {
  var refreshedCount: Int
  var prs: [PrSummary]
  var snapshots: [PullRequestSnapshotHydration]
  /// Which snapshots the host sent: "requested" (the prId/prIds asked for),
  /// "active", "all", or "none". Nil from brains that always sent every one.
  var snapshotScope: String? = nil
  /// PRs whose snapshot the host left out to stay under its reply budget.
  var omittedSnapshotPrIds: [String]? = nil

  /// True when a listed PR with no snapshot here really has none on the host,
  /// so a cached one is stale. False for bounded replies, where a missing
  /// snapshot only means it was not asked for.
  var coversEveryListedSnapshot: Bool {
    switch snapshotScope {
    case nil, "requested":
      return true
    case "all":
      return (omittedSnapshotPrIds ?? []).isEmpty
    default:
      return false
    }
  }
}

struct TerminalScreenSnapshot: Codable, Equatable {
  var cols: Int
  var rows: Int
  var bufferType: String?
  var serialized: String
}

struct TerminalSnapshot: Codable, Equatable {
  var sessionId: String
  var transcript: String
  var status: String?
  var runtimeState: String?
  var lastOutputPreview: String?
  var capturedAt: String
  /// Transcript byte offsets (UTF-8) covered by `transcript`. Absent on older
  /// hosts, which also never set `delta`.
  var startOffset: Int?
  var endOffset: Int?
  /// True when `transcript` only contains bytes from the requested
  /// `sinceOffset` to the end — append, don't replace.
  var delta: Bool?
  /// Whether a live PTY currently backs the session. False when a brain
  /// restart orphaned a "running" session — typing would go nowhere. Absent
  /// on older hosts.
  var live: Bool?
  /// Current-screen CSI for replacing hydrates. Alt-screen TUIs cannot be
  /// reconstructed from a transcript tail. Absent on older hosts and on
  /// delta resumes.
  var screen: TerminalScreenSnapshot?

  var hasScreenPaint: Bool {
    guard let serialized = screen?.serialized else { return false }
    return !serialized.isEmpty
  }

  var replacingHydrateText: String {
    if delta == true { return transcript }
    return hasScreenPaint ? (screen?.serialized ?? transcript) : transcript
  }
}

/// Response payload for `terminal_history`: transcript bytes
/// [startOffset, endOffset) ending at/before the requested `beforeOffset`.
struct TerminalHistorySlice: Codable, Equatable {
  var sessionId: String
  var data: String
  var startOffset: Int
  var endOffset: Int
  var atStart: Bool
}

struct StartCliSessionResult: Codable, Equatable {
  var sessionId: String
  var ptyId: String?
  var session: TerminalSessionSummary?
}

struct ExternalSessionCapabilities: Codable, Equatable {
  var resumeInPlace: Bool
  var resumeInDifferentCwd: Bool
  var fork: Bool
  var forkIntoDifferentCwd: Bool
  var importToChat: Bool

  init(
    resumeInPlace: Bool = false,
    resumeInDifferentCwd: Bool = false,
    fork: Bool = false,
    forkIntoDifferentCwd: Bool = false,
    importToChat: Bool = false
  ) {
    self.resumeInPlace = resumeInPlace
    self.resumeInDifferentCwd = resumeInDifferentCwd
    self.fork = fork
    self.forkIntoDifferentCwd = forkIntoDifferentCwd
    self.importToChat = importToChat
  }

  private enum CodingKeys: String, CodingKey {
    case resumeInPlace
    case resumeInDifferentCwd
    case fork
    case forkIntoDifferentCwd
    case importToChat
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    resumeInPlace = try container.decodeIfPresent(Bool.self, forKey: .resumeInPlace) ?? false
    resumeInDifferentCwd = try container.decodeIfPresent(Bool.self, forKey: .resumeInDifferentCwd) ?? false
    fork = try container.decodeIfPresent(Bool.self, forKey: .fork) ?? false
    forkIntoDifferentCwd = try container.decodeIfPresent(Bool.self, forKey: .forkIntoDifferentCwd) ?? false
    importToChat = try container.decodeIfPresent(Bool.self, forKey: .importToChat) ?? false
  }
}

struct ExternalSessionImportedRef: Codable, Equatable {
  var kind: String
  var sessionId: String
}

struct ExternalSessionMessage: Codable, Equatable {
  var role: String
  var text: String
  var at: Double?

  private enum CodingKeys: String, CodingKey {
    case role
    case text
    case at
  }

  init(role: String, text: String, at: Double? = nil) {
    self.role = role
    self.text = text
    self.at = at
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    role = try container.decode(String.self, forKey: .role)
    guard role == "user" || role == "assistant" else {
      throw DecodingError.dataCorruptedError(
        forKey: .role,
        in: container,
        debugDescription: "External session message role must be user or assistant."
      )
    }
    text = try container.decode(String.self, forKey: .text)
    at = try container.decodeIfPresent(Double.self, forKey: .at)
  }
}

/// Where an external session lives, resolved by the host against the project's
/// lanes. `kind` is "lane", "removed-lane" or "outside". Every field decodes
/// leniently: a malformed `home` must never drop the whole row.
struct ExternalSessionHome: Codable, Equatable {
  var kind: String
  var laneId: String?
  var laneName: String?
  var branchRef: String?
  var color: String?
  var laneType: String?
  var atLaneRoot: Bool

  private enum CodingKeys: String, CodingKey {
    case kind
    case laneId
    case laneName
    case branchRef
    case color
    case laneType
    case atLaneRoot
  }

  init(
    kind: String,
    laneId: String? = nil,
    laneName: String? = nil,
    branchRef: String? = nil,
    color: String? = nil,
    laneType: String? = nil,
    atLaneRoot: Bool = false
  ) {
    self.kind = kind
    self.laneId = laneId
    self.laneName = laneName
    self.branchRef = branchRef
    self.color = color
    self.laneType = laneType
    self.atLaneRoot = atLaneRoot
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    kind = (try? container.decodeIfPresent(String.self, forKey: .kind)) ?? "outside"
    laneId = try? container.decodeIfPresent(String.self, forKey: .laneId)
    laneName = try? container.decodeIfPresent(String.self, forKey: .laneName)
    branchRef = try? container.decodeIfPresent(String.self, forKey: .branchRef)
    color = try? container.decodeIfPresent(String.self, forKey: .color)
    laneType = try? container.decodeIfPresent(String.self, forKey: .laneType)
    atLaneRoot = (try? container.decodeIfPresent(Bool.self, forKey: .atLaneRoot)) ?? false
  }
}

struct ExternalSessionSummary: Codable, Identifiable, Equatable {
  var provider: String
  var id: String
  var cwd: String?
  var title: String?
  var preview: String?
  var messages: [ExternalSessionMessage]?
  var createdAt: Double?
  var updatedAt: Double?
  var messageCount: Int?
  var alreadyImported: Bool
  var importedSessionRef: ExternalSessionImportedRef?
  var possiblyActive: Bool
  /// ADE imported this session before and that ADE row is gone. A hint shown
  /// as "Copied before"; the row stays importable.
  var importedBefore: Bool
  var cwdMatchesRequestedLane: Bool?
  var capabilities: ExternalSessionCapabilities
  /// The lane this session belongs to. Older hosts do not send it.
  var home: ExternalSessionHome?
  /// Size of the provider's session store entry on disk, when the host has it.
  var sizeBytes: Double?

  private enum CodingKeys: String, CodingKey {
    case provider
    case id
    case cwd
    case title
    case preview
    case messages
    case createdAt
    case updatedAt
    case messageCount
    case alreadyImported
    case importedSessionRef
    case possiblyActive
    case importedBefore
    case cwdMatchesRequestedLane
    case capabilities
    case home
    case sizeBytes
  }

  init(
    provider: String,
    id: String,
    cwd: String? = nil,
    title: String? = nil,
    preview: String? = nil,
    messages: [ExternalSessionMessage]? = nil,
    createdAt: Double? = nil,
    updatedAt: Double? = nil,
    messageCount: Int? = nil,
    alreadyImported: Bool = false,
    importedSessionRef: ExternalSessionImportedRef? = nil,
    possiblyActive: Bool = false,
    importedBefore: Bool = false,
    cwdMatchesRequestedLane: Bool? = nil,
    capabilities: ExternalSessionCapabilities = ExternalSessionCapabilities(),
    home: ExternalSessionHome? = nil,
    sizeBytes: Double? = nil
  ) {
    self.provider = provider
    self.id = id
    self.cwd = cwd
    self.title = title
    self.preview = preview
    self.messages = messages
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.messageCount = messageCount
    self.alreadyImported = alreadyImported
    self.importedSessionRef = importedSessionRef
    self.possiblyActive = possiblyActive
    self.importedBefore = importedBefore
    self.cwdMatchesRequestedLane = cwdMatchesRequestedLane
    self.capabilities = capabilities
    self.home = home
    self.sizeBytes = sizeBytes
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    provider = try container.decodeIfPresent(String.self, forKey: .provider) ?? "unknown"
    id = try container.decode(String.self, forKey: .id)
    cwd = try container.decodeIfPresent(String.self, forKey: .cwd)
    title = try container.decodeIfPresent(String.self, forKey: .title)
    preview = try container.decodeIfPresent(String.self, forKey: .preview)
    if let decodedMessages = try? container.decodeIfPresent(
      ADELossyArray<ExternalSessionMessage>.self,
      forKey: .messages
    ) {
      messages = decodedMessages.wrappedValue
    } else {
      messages = nil
    }
    createdAt = try container.decodeIfPresent(Double.self, forKey: .createdAt)
    updatedAt = try container.decodeIfPresent(Double.self, forKey: .updatedAt)
    messageCount = try container.decodeIfPresent(Int.self, forKey: .messageCount)
    alreadyImported = try container.decodeIfPresent(Bool.self, forKey: .alreadyImported) ?? false
    importedSessionRef = try? container.decodeIfPresent(
      ExternalSessionImportedRef.self,
      forKey: .importedSessionRef
    )
    possiblyActive = try container.decodeIfPresent(Bool.self, forKey: .possiblyActive) ?? false
    cwdMatchesRequestedLane = try container.decodeIfPresent(Bool.self, forKey: .cwdMatchesRequestedLane)
    capabilities = try container.decodeIfPresent(ExternalSessionCapabilities.self, forKey: .capabilities)
      ?? ExternalSessionCapabilities()
    // Newer optional fields decode with `try?`: a malformed value drops the
    // field, never the row.
    home = try? container.decodeIfPresent(ExternalSessionHome.self, forKey: .home)
    sizeBytes = try? container.decodeIfPresent(Double.self, forKey: .sizeBytes)
    importedBefore = (try? container.decodeIfPresent(Bool.self, forKey: .importedBefore)) ?? false
  }
}

struct ExternalSessionListResult: Decodable, Equatable {
  var sessions: [ExternalSessionSummary]

  private enum CodingKeys: String, CodingKey {
    case sessions
  }

  init(sessions: [ExternalSessionSummary]) {
    self.sessions = sessions
  }

  init(from decoder: Decoder) throws {
    if var array = try? decoder.unkeyedContainer() {
      var decoded: [ExternalSessionSummary] = []
      while !array.isAtEnd {
        if let session = try? array.decode(ExternalSessionSummary.self) {
          decoded.append(session)
        } else if (try? array.decode(RemoteJSONValue.self)) == nil {
          break
        }
      }
      sessions = decoded
      return
    }

    let container = try decoder.container(keyedBy: CodingKeys.self)
    if let lossy = try? container.decode(ADELossyArray<ExternalSessionSummary>.self, forKey: .sessions) {
      sessions = lossy.wrappedValue
    } else {
      sessions = []
    }
  }
}

/// One external session's conversation from `work.getExternalSessionDetail`:
/// a page of ADE chat events (oldest to newest), plus the cursor for the page
/// before it. Every field decodes leniently — a bad field is dropped, never the
/// whole detail — and a row this build cannot decode drops out of `events`
/// alone. `messages` is the text tail a host sends when it produced no events.
struct ExternalSessionDetail: Decodable, Equatable {
  var provider: String?
  var id: String?
  var cwd: String?
  var title: String?
  var model: String?
  var createdAt: Double?
  var updatedAt: Double?
  var messageCount: Int?
  var events: [AgentChatEventEnvelope]
  var messages: [ExternalSessionMessage]
  var sourcePath: String?
  var watchable: Bool?
  var hasOlder: Bool
  var olderCursor: String?

  private enum CodingKeys: String, CodingKey {
    case provider
    case id
    case cwd
    case title
    case model
    case createdAt
    case updatedAt
    case messageCount
    case events
    case messages
    case sourcePath
    case watchable
    case hasOlder
    case olderCursor
  }

  init(
    provider: String? = nil,
    id: String? = nil,
    cwd: String? = nil,
    title: String? = nil,
    model: String? = nil,
    createdAt: Double? = nil,
    updatedAt: Double? = nil,
    messageCount: Int? = nil,
    events: [AgentChatEventEnvelope] = [],
    messages: [ExternalSessionMessage] = [],
    sourcePath: String? = nil,
    watchable: Bool? = nil,
    hasOlder: Bool = false,
    olderCursor: String? = nil
  ) {
    self.provider = provider
    self.id = id
    self.cwd = cwd
    self.title = title
    self.model = model
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.messageCount = messageCount
    self.events = events
    self.messages = messages
    self.sourcePath = sourcePath
    self.watchable = watchable
    self.hasOlder = hasOlder
    self.olderCursor = olderCursor
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    provider = try? container.decodeIfPresent(String.self, forKey: .provider)
    id = try? container.decodeIfPresent(String.self, forKey: .id)
    cwd = try? container.decodeIfPresent(String.self, forKey: .cwd)
    title = try? container.decodeIfPresent(String.self, forKey: .title)
    model = try? container.decodeIfPresent(String.self, forKey: .model)
    createdAt = try? container.decodeIfPresent(Double.self, forKey: .createdAt)
    updatedAt = try? container.decodeIfPresent(Double.self, forKey: .updatedAt)
    messageCount = try? container.decodeIfPresent(Int.self, forKey: .messageCount)
    events = (try? container.decodeIfPresent(
      ADELossyArray<AgentChatEventEnvelope>.self,
      forKey: .events
    ))?.wrappedValue ?? []
    messages = (try? container.decodeIfPresent(
      ADELossyArray<ExternalSessionMessage>.self,
      forKey: .messages
    ))?.wrappedValue ?? []
    sourcePath = try? container.decodeIfPresent(String.self, forKey: .sourcePath)
    watchable = try? container.decodeIfPresent(Bool.self, forKey: .watchable)
    hasOlder = (try? container.decodeIfPresent(Bool.self, forKey: .hasOlder)) ?? false
    let cursor = (try? container.decodeIfPresent(String.self, forKey: .olderCursor))?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    olderCursor = cursor.isEmpty ? nil : cursor
  }
}

/// The host's answer to `work.importExternalSession`. By the time it arrives
/// the import already happened on the host, so only `kind` and the ids are
/// required: an embedded `session`/`chatSummary` this build cannot decode is
/// dropped (the screen re-fetches the chat summary) instead of failing the
/// whole result and inviting a duplicate import.
struct ExternalSessionImportResult: Codable, Equatable {
  var kind: String
  var sessionId: String?
  var ptyId: String?
  var laneId: String?
  var chatSessionId: String?
  var session: TerminalSessionSummary?
  var chatSummary: AgentChatSessionSummary?

  private enum CodingKeys: String, CodingKey {
    case kind
    case sessionId
    case ptyId
    case laneId
    case chatSessionId
    case session
    case chatSummary
  }

  init(
    kind: String,
    sessionId: String? = nil,
    ptyId: String? = nil,
    laneId: String? = nil,
    chatSessionId: String? = nil,
    session: TerminalSessionSummary? = nil,
    chatSummary: AgentChatSessionSummary? = nil
  ) {
    self.kind = kind
    self.sessionId = sessionId
    self.ptyId = ptyId
    self.laneId = laneId
    self.chatSessionId = chatSessionId
    self.session = session
    self.chatSummary = chatSummary
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    kind = try container.decode(String.self, forKey: .kind)
    sessionId = try? container.decodeIfPresent(String.self, forKey: .sessionId)
    ptyId = try? container.decodeIfPresent(String.self, forKey: .ptyId)
    laneId = try? container.decodeIfPresent(String.self, forKey: .laneId)
    chatSessionId = try? container.decodeIfPresent(String.self, forKey: .chatSessionId)
    session = try? container.decodeIfPresent(TerminalSessionSummary.self, forKey: .session)
    chatSummary = try? container.decodeIfPresent(AgentChatSessionSummary.self, forKey: .chatSummary)
  }
}

struct SyncScalarBytes: Codable, Equatable {
  var type: String
  var base64: String
}

enum SyncScalarValue: Codable, Equatable {
  case string(String)
  case number(Double)
  case bytes(SyncScalarBytes)
  case null

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let stringValue = try? container.decode(String.self) {
      self = .string(stringValue)
    } else if let numberValue = try? container.decode(Double.self) {
      self = .number(numberValue)
    } else if let bytesValue = try? container.decode(SyncScalarBytes.self) {
      self = .bytes(bytesValue)
    } else {
      throw DecodingError.typeMismatch(
        SyncScalarValue.self,
        DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Unsupported sync scalar value."),
      )
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .string(let value):
      try container.encode(value)
    case .number(let value):
      try container.encode(value)
    case .bytes(let value):
      try container.encode(value)
    case .null:
      try container.encodeNil()
    }
  }
}

struct CrsqlChangeRow: Codable, Equatable {
  var table: String
  var pk: SyncScalarValue
  var cid: String
  var val: SyncScalarValue
  var colVersion: Int
  var dbVersion: Int
  var siteId: String
  var cl: Int
  var seq: Int

  private enum CodingKeys: String, CodingKey {
    case table
    case pk
    case cid
    case val
    case colVersion = "col_version"
    case dbVersion = "db_version"
    case siteId = "site_id"
    case cl
    case seq
  }
}

struct SyncChangesetBatchPayload: Codable, Equatable {
  var batchId: String
  var reason: String
  var fromDbVersion: Int
  var toDbVersion: Int
  var changes: [CrsqlChangeRow]

  init(batchId: String, reason: String, fromDbVersion: Int, toDbVersion: Int, changes: [CrsqlChangeRow]) {
    self.batchId = batchId
    self.reason = reason
    self.fromDbVersion = fromDbVersion
    self.toDbVersion = toDbVersion
    self.changes = changes
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    reason = try container.decode(String.self, forKey: .reason)
    fromDbVersion = try container.decode(Int.self, forKey: .fromDbVersion)
    toDbVersion = try container.decode(Int.self, forKey: .toDbVersion)
    changes = try container.decode([CrsqlChangeRow].self, forKey: .changes)
    let decodedBatchId = try container.decodeIfPresent(String.self, forKey: .batchId)?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let decodedBatchId, !decodedBatchId.isEmpty {
      batchId = decodedBatchId
    } else {
      batchId = Self.legacyBatchId(fromDbVersion: fromDbVersion, toDbVersion: toDbVersion, changes: changes)
    }
  }

  private static func legacyBatchId(fromDbVersion: Int, toDbVersion: Int, changes: [CrsqlChangeRow]) -> String {
    guard let last = changes.last else {
      return "legacy:\(fromDbVersion):\(toDbVersion):0:empty"
    }
    return "legacy:\(fromDbVersion):\(toDbVersion):\(changes.count):\(last.table):\(last.dbVersion):\(last.seq)"
  }

  private enum CodingKeys: String, CodingKey {
    case batchId
    case reason
    case fromDbVersion
    case toDbVersion
    case changes
  }
}

struct SyncChangesetAckPayload: Codable, Equatable {
  struct AckError: Codable, Equatable {
    var code: String
    var message: String
  }

  var batchId: String
  var fromDbVersion: Int
  var toDbVersion: Int
  var appliedDbVersion: Int
  var appliedCount: Int
  var ok: Bool
  var error: AckError?
}

struct ApplyRemoteChangesResult: Equatable {
  var appliedCount: Int
  var dbVersion: Int
  var touchedTables: [String]
  var rebuiltFts: Bool
}

// MARK: - Mobile PR snapshot
//
// Additive mirror of the desktop `PrMobileSnapshot` contract. Decodes the
// payload returned by the `prs.getMobileSnapshot` sync command so the iOS
// PRs surface can render stack visibility, create eligibility, workflow
// cards, and per-PR capability gates from a single fetch.

struct PrStackMember: Codable, Identifiable, Equatable {
  var id: String { laneId }
  var laneId: String
  var laneName: String
  var depth: Int
  var role: String
  var dirty: Bool
  var prId: String?
  var prNumber: Int?
  var prState: String?
  var prTitle: String?
  var baseBranch: String?
  var headBranch: String?
  var checksStatus: String?
  var reviewStatus: String?
}

struct PrStackInfo: Codable, Identifiable, Equatable {
  var id: String { stackId }
  var stackId: String
  var rootLaneId: String
  var members: [PrStackMember]
  var size: Int
  var prCount: Int
}

struct PrActionCapabilities: Codable, Equatable {
  var prId: String
  var canOpenInGithub: Bool
  var canMerge: Bool
  var canClose: Bool
  var canReopen: Bool
  var canRequestReviewers: Bool
  var canRerunChecks: Bool
  var canComment: Bool
  var canUpdateDescription: Bool
  var canDelete: Bool
  var mergeBlockedReason: String?
  /// GitHub merge-box state, so mobile renders the same blocker detail as desktop.
  var mergeStateStatus: PrMergeStateStatus?
  /// Viewer can bypass branch protection (admin / bypass permission).
  var canBypass: Bool?
  /// Branch is behind base and can be updated from the merge surface.
  var canUpdateBranch: Bool?
  var requiresLive: Bool
}

struct PrCreateLaneEligibility: Codable, Identifiable, Equatable {
  var id: String { laneId }
  var laneId: String
  var laneName: String
  var repoOwner: String?
  var repoName: String?
  var defaultBaseBranch: String
  var defaultTitle: String
  var dirty: Bool
  /// Commits on the lane branch not on `defaultBaseBranch` (same signal as desktop lane status `ahead`).
  /// Omitted by older desktop hosts — treat as unknown/zero when decoding legacy snapshots.
  var commitsAheadOfBase: Int?
  var hasExistingPr: Bool
  var canCreate: Bool
  var blockedReason: String?
}

struct PrCreateCapabilities: Codable, Equatable {
  var canCreateAny: Bool
  var defaultBaseBranch: String?
  var lanes: [PrCreateLaneEligibility]
}

struct LandResult: Codable, Equatable {
  var prId: String
  var prNumber: Int?
  var success: Bool
  var mergeCommitSha: String?
  var branchDeleted: Bool?
  var laneArchived: Bool?
  var error: String?
  /// Set for a GitHub Stack merge: "merged", "enqueued", or "pending".
  var mergeStatus: String? = nil
  /// For a GitHub Stack merge: every PR the merge covers.
  var stackPrNumbers: [Int]? = nil

  /// GitHub queued the stack or still runs the merge. Not a failure.
  var isInFlight: Bool {
    !success && (mergeStatus == "pending" || mergeStatus == "enqueued")
  }
}

struct PrMobileSnapshot: Codable, Equatable {
  var generatedAt: String
  var prs: [PrSummary]
  var stacks: [PrStackInfo]
  var capabilities: [String: PrActionCapabilities]
  var createCapabilities: PrCreateCapabilities
  var live: Bool
}

// MARK: - ADE usage activity

/// Compact projection of the desktop usage contract used by the fixed Work
/// new-chat carousel. Most counters are optional so a newer phone can continue
/// to render useful charts while paired to an older desktop runtime.
struct MobileAdeUsageSummary: Codable, Equatable {
  var totalTokens: Int?
  var trackedAdeDurationMs: Int?
  var chatSessions: Int?
  var terminalSessions: Int?
  var filesChanged: Int?
  var insertions: Int?
  var deletions: Int?
  var activeDays: Int?
  var currentStreakDays: Int?
  var longestStreakDays: Int?
  var totalInteractions: Int?
}

/// One provider's contribution to a single day. Both fields are optional so a
/// partially-populated host entry decodes rather than dropping the whole day.
struct MobileAdeUsageDailyProviderPoint: Codable, Equatable {
  var totalTokens: Int?
  var costUsd: Double?
}

struct MobileAdeUsageDailyPoint: Codable, Equatable, Identifiable {
  var id: String { date }
  var date: String
  var inputTokens: Int?
  var outputTokens: Int?
  var totalTokens: Int?
  /// Cache-read tokens for the day (provider ledgers). Absent on older hosts.
  var cachedTokens: Int?
  /// Local (ADE DB / git operations) measures — never merged with GitHub values.
  var commits: Int?
  var prs: Int?
  var insertions: Int?
  var deletions: Int?
  var filesChanged: Int?
  var sessions: Int?
  var durationMs: Int?
  var interactions: Int?
  var clients: [String: Int]?
  /// Per-provider split of this day's tokens and cost, keyed by provider id
  /// ("claude", "codex", …).
  ///
  /// The flat `totalTokens` above answers "how much", but the daily chart plots
  /// one series per provider, which cannot be recovered from a sum. Absent on
  /// hosts predating the field — the chart falls back to a single combined
  /// series rather than rendering empty.
  var byProvider: [String: MobileAdeUsageDailyProviderPoint]?
  /// GitHub-reported measures for the same day, kept separate from local ones.
  var githubCommits: Int?
  var githubPrs: Int?
  var githubAdditions: Int?
  var githubDeletions: Int?
}

struct MobileAdeUsageClientSummary: Codable, Equatable, Identifiable {
  var id: String { client }
  var client: String
  var interactions: Int
  var activeDays: Int
  var sessions: Int
  var lastActiveAt: String?
}

struct MobileAdeUsageFreshness: Codable, Equatable {
  var state: String
  var providerUpdatedAt: String?
  var githubUpdatedAt: String?
}

/// GitHub-scoped activity, reported separately from local activity (never
/// max-merged). All optional so older hosts still decode.
struct MobileAdeUsageGithubActivity: Codable, Equatable {
  var commits: Int?
  var prsTracked: Int?
  var prsOpen: Int?
  var prsMerged: Int?
  var prsClosed: Int?
  var prAdditions: Int?
  var prDeletions: Int?
}

/// Current-project ADE DB / git-operation activity, reported separately from
/// GitHub. All optional so older hosts still decode.
struct MobileAdeUsageLocalActivity: Codable, Equatable {
  var commits: Int?
  var pushOperations: Int?
  var prLandings: Int?
  var filesChanged: Int?
  var insertions: Int?
  var deletions: Int?
}

/// Per-provider ledger summary. Rendered on richer surfaces; decoded here so the
/// mobile model stays a faithful, forward-compatible view of the shared contract.
struct MobileAdeUsageProviderSummary: Codable, Equatable, Identifiable {
  var id: String { provider }
  var provider: String
  var inputTokens: Int?
  var outputTokens: Int?
  var cachedTokens: Int?
  var totalTokens: Int?
  var rangeCostUsd: Double?
  /// "exact" | "chars" | "distribution" | "mixed" — omitted means exact.
  var estimation: String?
  /// Which rate card priced this provider's tokens: "list" (the maintained
  /// public rate list), "fallback" (ADE's built-in table), or "mixed". Two
  /// machines can report different costs for identical usage depending on this,
  /// so it is shown rather than guessed. Absent on hosts predating the field.
  var pricingSource: String?
  /// False when this provider's ledger cannot be filtered to a project.
  var scopeSupported: Bool?
  var adeOriginatedTokens: Int?
  var externalTokens: Int?
  /// `rangeCostUsd` split by token type and speed premium. Hosts predating the
  /// split omit it, and the page hides the split rather than show zeros.
  var costSplit: MobileAdeUsageCostSplit?
}

/// Where a cost's dollars went (`AdeUsageCostSplit`): the five type fields sum
/// to the cost; the two premiums are inside them, not on top.
struct MobileAdeUsageCostSplit: Codable, Equatable {
  var input: Double
  var cacheRead: Double
  var cacheWrite: Double
  var output: Double
  var other: Double
  var fastPremium: Double
  var ultrafastPremium: Double

  static let zero = MobileAdeUsageCostSplit(input: 0, cacheRead: 0, cacheWrite: 0, output: 0, other: 0, fastPremium: 0, ultrafastPremium: 0)

  var total: Double { input + cacheRead + cacheWrite + output + other }
  var premium: Double { fastPremium + ultrafastPremium }

  static func + (lhs: MobileAdeUsageCostSplit, rhs: MobileAdeUsageCostSplit) -> MobileAdeUsageCostSplit {
    MobileAdeUsageCostSplit(
      input: lhs.input + rhs.input,
      cacheRead: lhs.cacheRead + rhs.cacheRead,
      cacheWrite: lhs.cacheWrite + rhs.cacheWrite,
      output: lhs.output + rhs.output,
      other: lhs.other + rhs.other,
      fastPremium: lhs.fastPremium + rhs.fastPremium,
      ultrafastPremium: lhs.ultrafastPremium + rhs.ultrafastPremium
    )
  }

  init(input: Double, cacheRead: Double, cacheWrite: Double, output: Double, other: Double, fastPremium: Double, ultrafastPremium: Double) {
    self.input = input
    self.cacheRead = cacheRead
    self.cacheWrite = cacheWrite
    self.output = output
    self.other = other
    self.fastPremium = fastPremium
    self.ultrafastPremium = ultrafastPremium
  }

  /// Every field optional on the wire: a missing one is zero.
  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    func value(_ key: CodingKeys) -> Double { max(0, (try? container.decodeIfPresent(Double.self, forKey: key)) ?? 0) }
    input = value(.input)
    cacheRead = value(.cacheRead)
    cacheWrite = value(.cacheWrite)
    output = value(.output)
    other = value(.other)
    fastPremium = value(.fastPremium)
    ultrafastPremium = value(.ultrafastPremium)
  }
}

struct MobileAdeUsageModelSummary: Codable, Equatable, Identifiable {
  var id: String { "\(provider):\(model)" }
  var provider: String
  var model: String
  var totalTokens: Int?
  var costUsd: Double?
  var costSplit: MobileAdeUsageCostSplit?
}

struct MobileAdeUsageStats: Decodable, Equatable {
  var generatedAt: String
  /// Scope the provider metrics were computed at ("account" | "machine" |
  /// "project"). Absent on legacy hosts, which are always machine-scoped.
  var scope: String?
  var summary: MobileAdeUsageSummary
  var clients: [MobileAdeUsageClientSummary]?
  var daily: [MobileAdeUsageDailyPoint]
  var freshness: MobileAdeUsageFreshness?
  var githubActivity: MobileAdeUsageGithubActivity?
  var localActivity: MobileAdeUsageLocalActivity?
  var providers: [MobileAdeUsageProviderSummary]?
  /// Per-model totals, for the breakdown's Models view and its detail screen.
  var models: [MobileAdeUsageModelSummary]?
  /// When the loaded copy of the public rate list was fetched. Null/absent
  /// means none is loaded, so every cost came from the built-in table.
  var pricingUpdatedAt: String?
}

extension MobileAdeUsageStats {
  private enum CodingKeys: String, CodingKey {
    case generatedAt, scope, summary, clients, daily, freshness
    case githubActivity, localActivity, providers, models, pricingUpdatedAt
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    generatedAt = try container.decode(String.self, forKey: .generatedAt)
    scope = try container.decodeIfPresent(String.self, forKey: .scope)
    summary = try container.decode(MobileAdeUsageSummary.self, forKey: .summary)
    clients = try container.decodeIfPresent([MobileAdeUsageClientSummary].self, forKey: .clients)
    daily = try container.decodeIfPresent([MobileAdeUsageDailyPoint].self, forKey: .daily) ?? []
    freshness = try container.decodeIfPresent(MobileAdeUsageFreshness.self, forKey: .freshness)
    githubActivity = try container.decodeIfPresent(MobileAdeUsageGithubActivity.self, forKey: .githubActivity)
    localActivity = try container.decodeIfPresent(MobileAdeUsageLocalActivity.self, forKey: .localActivity)
    pricingUpdatedAt = try container.decodeIfPresent(String.self, forKey: .pricingUpdatedAt)
    // Lossy-decode the providers array so one malformed provider entry can't drop
    // the whole stats payload (mirrors ExternalSessionSummary's sessions decode).
    providers = (try? container.decode(ADELossyArray<MobileAdeUsageProviderSummary>.self, forKey: .providers))?.wrappedValue
    models = (try? container.decode(ADELossyArray<MobileAdeUsageModelSummary>.self, forKey: .models))?.wrappedValue
  }
}

/// `usage.getCostBreakdown`: ADE chat spend by chat, lane, or account, from
/// the host's per-turn ledger.
struct MobileAdeUsageCostBreakdownRow: Codable, Equatable, Identifiable {
  var id: String { key }
  var key: String
  var label: String
  var detail: String?
  var laneId: String?
  var sessionId: String?
  var provider: String?
  var accountKind: String?
  var turns: Int
  var totalTokens: Int
  var costUsd: Double
  var billedUsd: Double
  var planValueUsd: Double
}

struct MobileAdeUsageCostBreakdownTotals: Codable, Equatable {
  var turns: Int
  var totalTokens: Int
  var costUsd: Double
  var billedUsd: Double
  var planValueUsd: Double
}

struct MobileAdeUsageCostBreakdownOther: Codable, Equatable {
  var count: Int
  var totalTokens: Int
  var costUsd: Double
  var billedUsd: Double
  var planValueUsd: Double
}

struct MobileAdeUsageCostBreakdown: Decodable, Equatable {
  var by: String
  var available: Bool
  var rows: [MobileAdeUsageCostBreakdownRow]
  var other: MobileAdeUsageCostBreakdownOther?
  var totals: MobileAdeUsageCostBreakdownTotals

  private enum CodingKeys: String, CodingKey { case by, available, rows, other, totals }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    by = try container.decode(String.self, forKey: .by)
    available = try container.decodeIfPresent(Bool.self, forKey: .available) ?? false
    rows = (try? container.decode(ADELossyArray<MobileAdeUsageCostBreakdownRow>.self, forKey: .rows))?.wrappedValue ?? []
    other = try? container.decodeIfPresent(MobileAdeUsageCostBreakdownOther.self, forKey: .other)
    totals = try container.decode(MobileAdeUsageCostBreakdownTotals.self, forKey: .totals)
  }
}

/// `usage.getModelDetail`: one model's cost, cache hit rate, trend, split and price.
struct MobileAdeUsageModelDetailDay: Codable, Equatable, Identifiable {
  var id: String { date }
  var date: String
  var costUsd: Double
  var totalTokens: Int
}

struct MobileAdeUsageModelPrice: Codable, Equatable {
  var input: Double
  var output: Double
  var cacheRead: Double?
  var cacheWrite: Double?
  /// "custom" | "list" | "fallback".
  var source: String?
  var unpriced: Bool?
}

struct MobileAdeUsageModelDetail: Decodable, Equatable {
  var provider: String
  var model: String
  var costUsd: Double
  var totalTokens: Int
  var costPerMillionUsd: Double?
  var cacheHitRate: Double?
  var costSplit: MobileAdeUsageCostSplit?
  var daily: [MobileAdeUsageModelDetailDay]
  var price: MobileAdeUsageModelPrice
  var modelIds: [String]
  var mapTo: String?
  /// Model ids mapped onto this one; an older host omits it.
  var mappedFrom: [String]?
}

// MARK: - Live provider quota

struct MobileUsageQuotaWindow: Codable, Equatable, Identifiable {
  var id: String { "\(provider):\(windowType):\(accountId ?? ""):\(resetsAt):\(percentUsed)" }
  var clampedPercentUsed: Double { max(0, min(100, percentUsed)) }
  // Headroom deliberately does NOT live here: it depends on the current clock
  // (a window past `resetsAt` has refilled), and a decoded model has no clock.
  // Use `adeUsageDisplayPercentLeft(_:now:)` in ADEUsageDesign, which mirrors
  // the desktop's `displayPercent`.
  var provider: String
  var windowType: String
  var percentUsed: Double
  var resetsAt: String
  var resetsInMs: Double
  var windowDurationMs: Double?
  /// Which account this reading belongs to. Older hosts omit it.
  var accountId: String?
}

struct MobileUsageAccountMachine: Codable, Equatable, Identifiable {
  var id: String { label }
  var machineKey: String?
  var label: String
  var checkedAt: String?
}

/// One provider account the host has readings for, pooled by email.
struct MobileUsageAccount: Codable, Equatable, Identifiable {
  var id: String
  var provider: String
  var email: String?
  var plan: String?
  /// The ADE provider account (instance) these readings came from, when the
  /// provider can hold more than one local login. Absent on older hosts and on
  /// providers with a single identity per machine.
  var instanceId: String? = nil
  /// The user's name for that account, e.g. "Default" / "Work".
  var label: String? = nil
  /// `#rrggbb` chosen to tell accounts apart at a glance.
  var accentColor: String? = nil
  var machines: [MobileUsageAccountMachine]
  /// Provider-hosted limits page. Unprefixed on a type already called
  /// `MobileUsageAccount`; `MobileUsageProviderStatus` keeps `accountUrl`,
  /// where the prefix distinguishes it from the status's own fields.
  var url: String?
  /// Banked reset credits, when the provider grants them and the host tracks
  /// them. Additive: a host that omits it has none to spend, which is what the
  /// absence already means on every other client.
  var resetCredits: MobileUsageResetCredits? = nil
  /// Another machine on the account that holds and spends `resetCredits`, when
  /// this host cannot spend them itself. Mirrors `UsageAccount.resetCreditsOn`.
  var resetCreditsOn: MobileUsageResetCreditsOn? = nil
  /// The other machine whose reading these windows are, when this host's own
  /// was missing, expired or older. Quota belongs to the login, so the freshest
  /// reading on the ADE account wins. Absent when the reading is the host's own,
  /// and on older hosts.
  var readingFrom: MobileUsageAccountMachine? = nil
  /// Signed in on another machine on the ADE account, not on this host. Shown
  /// so every login's room is in one place; it cannot take a chat here, and
  /// its resets are only offered when the host names `resetCreditsOn`.
  var notSignedInHere: Bool? = nil
  /// Local login state on the host (`"ok"`, `"expired"`, `"signed_out"`).
  /// Mirrors `UsageAccount.login`; optional for older hosts.
  var login: String? = nil
}

/// Another machine holding banked resets that the host forwards spends to.
struct MobileUsageResetCreditsOn: Codable, Equatable {
  var machineKey: String
  var label: String
  var accountId: String
}

extension MobileUsageAccount {
  /// Synthesized, except the cross-machine fields are read lossily: a reading
  /// cue the phone cannot parse drops the cue, never the account (and with it
  /// the whole snapshot). In an extension so the memberwise init stays.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    provider = try c.decode(String.self, forKey: .provider)
    email = try c.decodeIfPresent(String.self, forKey: .email)
    plan = try c.decodeIfPresent(String.self, forKey: .plan)
    instanceId = try c.decodeIfPresent(String.self, forKey: .instanceId)
    label = try c.decodeIfPresent(String.self, forKey: .label)
    accentColor = try c.decodeIfPresent(String.self, forKey: .accentColor)
    machines = try c.decode([MobileUsageAccountMachine].self, forKey: .machines)
    url = try c.decodeIfPresent(String.self, forKey: .url)
    resetCredits = try c.decodeIfPresent(MobileUsageResetCredits.self, forKey: .resetCredits)
    resetCreditsOn = (try? c.decodeIfPresent(MobileUsageResetCreditsOn.self, forKey: .resetCreditsOn)) ?? nil
    readingFrom = (try? c.decodeIfPresent(MobileUsageAccountMachine.self, forKey: .readingFrom)) ?? nil
    notSignedInHere = (try? c.decodeIfPresent(Bool.self, forKey: .notSignedInHere)) ?? nil
    login = (try? c.decodeIfPresent(String.self, forKey: .login)) ?? nil
  }
}

struct MobileUsageResetCredits: Codable, Equatable {
  /// More than zero means a reset can be spent now.
  var availableCount: Int
  var nextExpiresAt: String? = nil
  /// What each kind of banked reset does and whether it can be spent now.
  /// Older hosts omit it; the rows then show one "Limit reset".
  var groups: [MobileUsageResetCreditGroup]? = nil
}

extension MobileUsageResetCredits {
  /// Lenient like `boundResetCreditGroups` in
  /// `apps/desktop/src/shared/usageResetCredit.ts`: a group this build cannot
  /// read (an unknown kind from a newer host) drops alone, a repeated kind
  /// keeps its first, and at most one usable group stays `next`. With no
  /// spendable reset (`availableCount` 0) no group is spendable either. In an
  /// extension so the memberwise init stays.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    availableCount = try c.decode(Int.self, forKey: .availableCount)
    nextExpiresAt = (try? c.decodeIfPresent(String.self, forKey: .nextExpiresAt)) ?? nil
    let raw = ((try? c.decodeIfPresent(ADELossyArray<MobileUsageResetCreditGroup>.self, forKey: .groups)) ?? nil)?
      .wrappedValue
    guard let raw else {
      groups = nil
      return
    }
    var seen = Set<MobileUsageResetCreditGroup.Kind>()
    var nextTaken = false
    var kept: [MobileUsageResetCreditGroup] = []
    for var group in raw where group.count > 0 && !seen.contains(group.kind) {
      seen.insert(group.kind)
      if group.blocked == nil && (availableCount <= 0 || (group.waiting ?? 0) >= group.count) {
        group.blocked = .unavailable
      }
      if group.blocked != nil {
        group.waiting = nil
      } else if let waiting = group.waiting {
        // Below the count, so a spendable kind keeps one to spend.
        group.waiting = waiting > 0 ? min(waiting, group.count - 1) : nil
      }
      let isNext = group.next == true && !nextTaken && group.blocked == nil
      if isNext { nextTaken = true }
      group.next = isNext ? true : nil
      kept.append(group)
    }
    groups = kept
  }
}

/// One kind of banked reset on an account. Mirrors `UsageResetCreditGroup` in
/// `apps/desktop/src/shared/types/usage.ts`.
struct MobileUsageResetCreditGroup: Codable, Equatable, Identifiable {
  enum Kind: String, Codable, Equatable, Hashable {
    case session, weekly, fable, full
  }

  /// Why a banked reset cannot be spent now. A reason this build has never
  /// heard of reads as `unavailable`, never as "usable".
  enum Block: String, Codable, Equatable {
    case cooldown
    case blockedFiveHour = "blocked_five_hour"
    case blockedSevenDay = "blocked_seven_day"
    case blockedModel = "blocked_model"
    case blockedOther = "blocked_other"
    case cannotClear = "cannot_clear"
    case needsLimit = "needs_limit"
    case paused
    case unavailable
  }

  var id: String { kind.rawValue }
  var kind: Kind
  /// Resets of this kind left.
  var count: Int
  /// When the soonest of them lapses.
  var expiresAt: String? = nil
  /// Deprecated: older hosts sent the cleared scope's `percent_used` here;
  /// ignored by clients because for Fable it is Fable's own cap, not a share
  /// of the weekly limit.
  var givesBackPercent: Double? = nil
  var blocked: Block? = nil
  /// For a spendable kind: how many of `count` cannot be spent now.
  var waiting: Int? = nil
  /// The provider's preferred next kind (kept for older clients; newer clients
  /// let the person spend any unblocked kind).
  var next: Bool? = nil
}

extension MobileUsageResetCreditGroup {
  /// An unknown `kind` throws, so the lossy array drops the group; every other
  /// odd field drops alone.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    kind = try c.decode(Kind.self, forKey: .kind)
    if let whole = try? c.decode(Int.self, forKey: .count) {
      count = min(whole, 99)
    } else {
      count = 0
    }
    expiresAt = (try? c.decodeIfPresent(String.self, forKey: .expiresAt)) ?? nil
    if let percent = (try? c.decodeIfPresent(Double.self, forKey: .givesBackPercent)) ?? nil, percent.isFinite {
      givesBackPercent = max(0, min(100, percent.rounded()))
    } else {
      givesBackPercent = nil
    }
    // Present at all, even as null, means "not now", like the desktop's bound.
    if c.contains(.blocked) {
      let rawBlock = (try? c.decode(String.self, forKey: .blocked)) ?? ""
      blocked = Block(rawValue: rawBlock) ?? .unavailable
    } else {
      blocked = nil
    }
    waiting = (try? c.decodeIfPresent(Int.self, forKey: .waiting)) ?? nil
    next = (try? c.decodeIfPresent(Bool.self, forKey: .next)) ?? nil
  }
}

struct MobileUsageProviderStatus: Codable, Equatable {
  var state: String
  var lastSuccessAt: String?
  var source: String?
  var updatedAt: String?
  var lastAttemptAt: String?
  var errorKind: String?
  var nextRetryAt: String?
  var message: String?
  /// Email of the signed-in account these windows belong to. Older hosts omit it.
  var accountEmail: String?
  /// Subscription the account is on, e.g. "ChatGPT Pro". Older hosts omit it.
  var accountPlan: String?
  /// Provider-hosted limits page for this account, supplied by the host so the
  /// URL lives in exactly one place. Older hosts omit it and the link hides.
  var accountUrl: String?
}

struct MobileUsageQuotaSnapshot: Codable, Equatable {
  var windows: [MobileUsageQuotaWindow]
  /// Accounts the windows belong to. Older hosts omit it and the cards fall
  /// back to one unnamed account per provider.
  var accounts: [MobileUsageAccount]?
  var providerStatus: [String: MobileUsageProviderStatus]?
  var lastPolledAt: String
  var errors: [String]
  /// Codex spending cap hit — surfaced from the desktop UsageSnapshot.
  var spendControlReached: Bool?
  /// The account smart balance would give the next new chat, per provider.
  /// Absent while balance is off or skipped, and on older hosts.
  var balanceNext: [MobileUsageBalanceNext]? = nil
}

struct MobileUsageBalanceNext: Codable, Equatable {
  var provider: String
  var instanceId: String
}

// MARK: - Work tools (read-only mirror of the desktop's tools pane)

/// One browser tab as the desktop reports it.
///
/// Everything here is descriptive. The phone cannot open, close, or navigate a
/// tab — the browser is a `WebContentsView` inside ADE Desktop — so this model
/// deliberately carries no identifiers the phone could act on beyond `id`,
/// which exists only to keep `ForEach` stable across refreshes.
struct WorkToolsBrowserTab: Codable, Identifiable, Equatable {
  var id: String
  var title: String?
  var url: String?
  var ownerChatSessionId: String?
  var recording: Bool
  var active: Bool
  /// Why the agent handed this tab to a person on the desktop. Read-only here:
  /// the sign-in has to happen in the real browser, so the phone can only say
  /// that the lane is waiting on it.
  var handoffReason: String?
  /// An HTTP sign-in (Basic auth) the page waits on. Nil from an older host.
  var pendingHttpAuth: WorkToolsHttpAuthChallenge?
}

/// An HTTP sign-in (Basic or Digest auth, or a proxy) a desktop browser tab
/// waits on. Holds no credentials. `id` names this one challenge: the answer
/// (`WorkToolsBrowserTabInputEvent.httpAuth`) must carry it, and the desktop
/// refuses an answer for an older one. The host also sends `requestedAt`;
/// nothing here shows it, so it is not decoded.
struct WorkToolsHttpAuthChallenge: Codable, Equatable, Identifiable {
  var id: String
  var url: String
  var origin: String?
  var host: String
  var port: Int
  var realm: String?
  var scheme: String
  var isProxy: Bool

  /// What the sign-in is for, as a person reads it: the site's host, or the proxy.
  var target: String {
    if isProxy { return "the proxy \(host)" }
    if let origin, let parsed = URL(string: origin), let originHost = parsed.host {
      if let port = parsed.port { return "\(originHost):\(port)" }
      return originHost
    }
    return host
  }

  /// A site (not a proxy) on plain HTTP: the password would cross the network in the clear.
  var isInsecure: Bool {
    !isProxy && url.lowercased().hasPrefix("http:")
  }
}

/// A screenshot the desktop already wrote to disk. `path` is opaque: it is
/// handed straight back to `workTools.readObservationPreview`, which is the
/// only thing allowed to turn it into bytes.
///
/// The host also sends `capturedAt`; nothing on the phone renders a timestamp
/// for a frame, so it is not decoded. Codable ignores unknown keys, so adding
/// it back is a one-line change if a surface ever needs it.
struct WorkToolsObservation: Codable, Equatable {
  var path: String
  var caption: String?
}

/// The host also sends `activeTabId`; the phone marks the active tab from
/// `WorkToolsBrowserTab.active` instead, so it is not decoded.
struct WorkToolsBrowserState: Codable, Equatable {
  var tabs: [WorkToolsBrowserTab]
  var latestObservation: WorkToolsObservation?
}

struct WorkToolsAppControlState: Codable, Equatable {
  var appName: String
  var status: String
  var driver: String
  var latestObservation: WorkToolsObservation?
}

/// A chat in this lane that is using the desktop's browser right now.
///
/// Derived on the Mac from the browser commands themselves — an agent cannot
/// claim it — and it expires about twenty seconds after the last one, which is
/// why the phone renders it as a live indicator and never as a property of the
/// chat. The host also sends `since` and `lastActivityAt`; nothing here shows a
/// duration, so neither is decoded.
struct WorkToolsAgentBrowserPresence: Codable, Equatable {
  var chatSessionId: String
  /// The tab the last command addressed, when it named one.
  var tabId: String?
}

/// One live picture of a desktop browser tab, from
/// `workTools.readBrowserTabFrame`. `dataUrl` is a `data:image/jpeg;base64,…`
/// URL; `width`/`height` are the picture's pixels.
struct WorkToolsBrowserTabFramePicture: Codable, Equatable {
  var dataUrl: String
  var width: Double
  var height: Double
  var capturedAt: String?
}

/// The answer to `workTools.readBrowserTabFrame`. `frame` is nil while the
/// desktop is still starting its capture loop for the tab.
struct WorkToolsBrowserTabFrame: Codable, Equatable {
  var tabId: String
  var url: String?
  var title: String?
  var isLoading: Bool?
  var frame: WorkToolsBrowserTabFramePicture?
  /// Only when the read sent a viewport: whether the page is laid out at it.
  /// Nil from a desktop that predates phone-size watching.
  var viewportApplied: Bool?
  /// Why the desktop keeps the tab at its own size although the phone asked
  /// for phone size (the tab has its own device setting, someone is looking at
  /// it there, it records). A sentence to show as is.
  var viewportNote: String?
  /// An HTTP sign-in the page waits on. The phone shows a sign-in sheet and
  /// answers with `WorkToolsBrowserTabInputEvent.httpAuth`. Nil from an older host.
  var pendingHttpAuth: WorkToolsHttpAuthChallenge?
  /// Why the page did not load. The desktop paints a failed load as a plain
  /// white page, so the card says why instead. Nil from an older host.
  var loadError: WorkToolsBrowserTabLoadError?
}

/// A tab's failed page load, from `WorkToolsBrowserTabFrame.loadError`.
struct WorkToolsBrowserTabLoadError: Codable, Equatable {
  var code: Int?
  var description: String?
}

/// The phone's picture of a tab, in points, and the screen scale. Sent with
/// each `workTools.readBrowserTabFrame` so the desktop lays the page out at
/// phone width while the phone watches; an older desktop ignores it.
struct WorkToolsBrowserViewport: Equatable {
  var width: Int
  var height: Int
  var deviceScaleFactor: Double

  var payload: [String: Any] {
    ["width": width, "height": height, "deviceScaleFactor": deviceScaleFactor]
  }
}

/// One dev server a lane runs on its machine, from `workTools.listDevServers`.
/// The host also sends where it was found (`source`) and when; the list only
/// shows the address.
struct WorkToolsDevServer: Codable, Equatable, Identifiable {
  var port: Int
  var url: String

  var id: String { "\(port)|\(url)" }
}

/// The answer to `workTools.listDevServers`.
struct WorkToolsDevServerList: Codable, Equatable {
  var servers: [WorkToolsDevServer]
}

/// The answer to `workTools.openBrowserTab`. `tabId` is the desktop tab to
/// watch; nil when no desktop runs on the lane's machine and one on another
/// computer (`openedOn`) took the page instead.
struct WorkToolsOpenedBrowserTab: Codable, Equatable {
  var tabId: String?
  var openedOn: String?
  /// That desktop asks its person to allow the tunnel first.
  var awaitingApproval: Bool?
}

/// A person's input for `workTools.sendBrowserTabInput`. `x` and `y` are
/// fractions (0–1) of the frame the person saw, so the picture's size on the
/// phone never matters. `deltaY` is positive to scroll the page down.
enum WorkToolsBrowserTabInputEvent: Equatable {
  case click(x: Double, y: Double)
  case scroll(x: Double, y: Double, deltaY: Double)
  /// One of Enter, Backspace, Tab, Delete, Up, Down, Left, Right.
  case key(String)
  case text(String)
  /// The answer to the tab's pending HTTP sign-in (`challengeId`). The desktop
  /// passes the credentials to the page and never stores or logs them.
  case httpAuth(challengeId: String, username: String, password: String)
  /// Cancels the tab's pending HTTP sign-in: the page shows what the site sends without one.
  case cancelHttpAuth(challengeId: String)

  var payload: [String: Any] {
    switch self {
    case .click(let x, let y):
      return ["type": "click", "x": x, "y": y]
    case .scroll(let x, let y, let deltaY):
      return ["type": "scroll", "x": x, "y": y, "deltaY": deltaY]
    case .key(let key):
      return ["type": "key", "key": key]
    case .text(let text):
      return ["type": "text", "text": text]
    case .httpAuth(let challengeId, let username, let password):
      return ["type": "httpAuth", "challengeId": challengeId, "username": username, "password": password]
    case .cancelHttpAuth(let challengeId):
      return ["type": "httpAuth", "challengeId": challengeId, "cancel": true]
    }
  }
}

/// The host also sends `activeToolUpdatedAt` and `capturedAt`; the phone shows
/// live state rather than "as of" timestamps, so neither is decoded.
struct WorkToolsLaneState: Codable, Equatable {
  var laneId: String
  /// Which pane the desktop has open. Nil when no desktop has published one.
  var activeTool: String?
  /// Every tool the desktop has open as a tab, in strip order, with
  /// `activeTool` among them. Nil from a desktop older than the tab strip;
  /// empty means the pane is on its picker with nothing open.
  var openTools: [String]?
  /// Nil when no desktop is attached to the machine — see `browserUnavailable`.
  var browser: WorkToolsBrowserState?
  /// Why `browser` is nil. Mirrors the desktop's `WorkToolsUnavailableReason`
  /// (`desktop_not_attached` | `desktop_not_attached_for_project` |
  /// `browser_pane_not_opened` | `unsupported` | `error`) and is kept as a raw
  /// string so a newer reason falls back instead of failing to decode.
  var browserUnavailable: String?
  /// Chats in this lane driving the browser right now. Nil from a desktop older
  /// than the field, and empty is the normal state; both read as "nobody".
  var agentBrowserPresence: [WorkToolsAgentBrowserPresence]?
  var appControl: WorkToolsAppControlState?
  /// The lane's macOS desktop seat. Nil from any host without the feature, and
  /// `supported: false` from one that has it on a machine that cannot hold a
  /// display; the sheet hides the card on both.
  var macDesktop: WorkToolsMacDesktopState?
  /// The lane's dev servers the host already knows of. Nil from a host older
  /// than the field; the Browser chip shows for a lane that has one.
  var devServers: [WorkToolsDevServer]?
}

/// A point on the host's global screen plane. `x` and `y` are display points,
/// the same unit `CGEvent` posts in.
struct MacDesktopPoint: Codable, Equatable {
  var x: Double
  var y: Double
}

/// The lane's private macOS screen, as the phone sees it.
///
/// The snapshot is still a description: display, windows, lease, stream, and
/// the last frame. Taking the pointer is a separate set of commands
/// (`macDesktop.takeControl` and the three beside it), announced by
/// `hello_ok.features.macDesktopControl`. The display origin is decoded
/// because a click without it would land on the person's real screen.
///
/// A host with no Mac Desktop service at all omits the whole `macDesktop` key,
/// and a host that has one but cannot hold a display sends `supported: false`.
/// Both hide the tool.
struct WorkToolsMacDesktopDisplay: Codable, Equatable {
  var name: String
  var width: Int
  var height: Int
  /// `virtual` | `offscreen-region` | `unavailable`, kept as a raw string so a
  /// newer mode renders verbatim instead of failing to decode.
  var mode: String
  /// Origin of the display on the host's global plane. Optional because an
  /// older host omits it; a client that clicks without one would post the
  /// event on the person's real screen, so control stays off until it arrives.
  var origin: MacDesktopPoint?
  /// Windows only: `private` (a separate Windows session of the user's
  /// account) or `shared` (the user's main desktop). Nil from a Mac and from an
  /// older Windows host; `windowsDesktopSeat` falls back to `mode` there.
  var seatMode: String? = nil
}

/// One window parked on the lane's display. The host also sends a pid, a frame
/// and a bundle id; nothing on the phone can act on any of them, so only what
/// is shown is decoded.
struct WorkToolsMacDesktopWindow: Codable, Equatable, Identifiable {
  var id: Int
  var appName: String
  var title: String?
  var laneId: String? = nil
  /// `ade_launched`: DAEX opened the app here, and Stop quits it.
  var origin: String? = nil
}

/// Who is driving the lane's screen. `holder` is `agent` or `user`; an unknown
/// value from a newer host reads as neither and falls back to the neutral line.
struct WorkToolsMacDesktopLease: Codable, Equatable {
  var holder: String
  var holderLabel: String?
  /// Present when the host named who holds the lease. The phone compares it
  /// with the id `takeControl` returned, so a poll can tell "still me" from
  /// "someone else took it".
  var holderId: String?
}

/// The lease `macDesktop.takeControl` / `renewLease` / `returnControl` return.
///
/// Separate from `WorkToolsMacDesktopLease` because those replies always carry
/// the holder id the next call has to name, and a missing one is a failed
/// decode rather than "an older snapshot".
struct MacDesktopControlLease: Codable, Equatable {
  var laneId: String
  var holder: String
  var holderId: String
  var holderLabel: String?
  var grantedAt: String
  var expiresAt: String
}

/// Whether frames are flowing, and how hard. Never carries the stream token —
/// the host redacts it before this ever leaves the Mac.
struct WorkToolsMacDesktopStream: Codable, Equatable {
  var running: Bool
  var idle: Bool
  /// The encoder's current rate and bitrate, and the host's own last capture
  /// error. All optional: an older snapshot, or one from a test fixture, may
  /// omit them, and none of them decides whether the tool is shown.
  var fps: Double?
  var bitrateKbps: Double?
  var lastError: String?
}

/// Whether the lane's screen is being recorded right now. The host keeps the
/// file path and caption to itself; `startedAt` is ISO-8601 when present.
struct WorkToolsMacDesktopRecording: Codable, Equatable {
  var running: Bool
  var startedAt: String?
}

/// The newest frame captured on the lane's screen. `screenshotPath` is opaque
/// and goes straight back to `workTools.readObservationPreview`, exactly like a
/// `WorkToolsObservation.path`.
struct WorkToolsMacDesktopObservation: Codable, Equatable {
  var screenshotPath: String
  var caption: String?
  /// Optional on newer hosts; the phone can still show the frame when the
  /// accessibility walk reports that it stopped early.
  var truncatedReason: String?
  var stalledApps: [String]?
}

/// A window the driver could not park, so it stayed on the human's own screen.
///
/// `at` is the host client's clock and is only used for ordering, so it is not
/// decoded here — the host already sends the list newest first.
struct WorkToolsMacDesktopNotParked: Codable, Equatable {
  var windowId: Int
  var reason: String
}

/// Windows-specific host facts. Missing on older hosts and on macOS.
///
/// Only what the phone shows is decoded; the host also sends setup, password
/// and console-session facts and `lastOperation`, which `Codable` ignores.
struct WindowsDesktopHostState: Codable, Equatable {
  var state: String
  /// The seat the requested lane holds, or nil when it holds none.
  var seatMode: String?
  var locked: Bool?
  /// The driver's sign-in phase (`prompt_open` | `verifying` | `starting` |
  /// `cleaning_up`), kept raw so a newer phase decodes. Absent from an older host.
  var phase: String? = nil
  /// The setup / password / private-start step the PC is running now, if any.
  /// Absent from an older host and nil when idle.
  var operation: WindowsDesktopOperationState? = nil
}

/// The interactive step a Windows host is running. Every field is optional so a
/// partial or newer shape still decodes; `kind` is `setup` | `save_password` |
/// `forget_password` | `start_private`, kept raw.
struct WindowsDesktopOperationState: Codable, Equatable {
  var kind: String?
  /// The lane it is for; nil for the host-wide setup steps.
  var laneId: String?
  var startedAt: String?
}

/// An additive Linux host report. Unknown future fields are ignored, and older
/// hosts that omit the field retain the existing macOS presentation.
struct LinuxDesktopHostFacts: Codable, Equatable {
  var missing: [String]?
  var encoder: String?
  var installCommand: String?
}

struct WorkToolsMacDesktopState: Codable, Equatable {
  var windowsDesktop: WindowsDesktopHostState? = nil
  var linuxDesktop: LinuxDesktopHostFacts? = nil
  var supported: Bool
  var display: WorkToolsMacDesktopDisplay?
  /// Absent from a host that sends no list; both nil and empty read as "nothing
  /// is parked here".
  var windows: [WorkToolsMacDesktopWindow]?
  var lease: WorkToolsMacDesktopLease?
  var stream: WorkToolsMacDesktopStream?
  var lastObservation: WorkToolsMacDesktopObservation?
  /// Newest first, at most three. Absent from an older host, which is not the
  /// same as "nothing is stranded" — it is "this host cannot say".
  var notParked: [WorkToolsMacDesktopNotParked]?
  /// Absent from an older host; nil reads as "not recording".
  var recording: WorkToolsMacDesktopRecording?
}

struct WorkToolsObservationPreview: Codable, Equatable {
  var dataUrl: String
  var mimeType: String
}

// MARK: - Mac Desktop live stream (view-only)

/// A redacted `macDesktop.getStatus` reply.
///
/// Only the fields the phone renders are modelled, exactly like
/// `WorkToolsMacDesktopState`: a newer host sends the desktop's full status
/// (driver health, permissions, lanes, recording) and `Codable` ignores what
/// this type does not name. The stream token is deliberately absent — the host
/// redacts it on this method and only `startStream` ever carries it.
struct MacDesktopStatus: Codable, Equatable {
  var windowsDesktop: WindowsDesktopHostState? = nil
  var linuxDesktop: LinuxDesktopHostFacts? = nil
  var supported: Bool
  var display: WorkToolsMacDesktopDisplay?
  var windows: [WorkToolsMacDesktopWindow]?
  var lease: WorkToolsMacDesktopLease?
  var stream: WorkToolsMacDesktopStream?
}

/// An app the lane opened that remained open when the display stopped.
struct MacDesktopAppLeftOpen: Codable, Equatable {
  var pid: Int
  var appName: String
  var message: String
}

/// The phone does not currently expose Stop, but this mirrors the sync reply
/// so older hosts (which omit the new app lists) and newer hosts both decode.
struct MacDesktopStopResult: Codable, Equatable {
  var stopped: Bool
  var releasedWindows: Int
  var quitApps: [String]?
  var appsLeftOpen: [MacDesktopAppLeftOpen]?
}

/// `macDesktop.streamSubscribe` reply: the picture's shape, then records flow.
struct MacDesktopStreamSubscribeResult: Codable, Equatable {
  var ok: Bool
  var width: Int?
  var height: Int?
  var codec: String?
}

/// The `config` record's payload — JSON inside the record's `data` bytes.
struct MacDesktopStreamConfig: Codable, Equatable {
  var codec: String
  var width: Int
  var height: Int
  var annexB: Bool
}

/// A pushed `macDesktop.streamRecord` before its base64 `data` is decoded.
///
/// Split from `MacDesktopStreamRecord` so the whole access unit's base64 can be
/// decoded off the main actor: a keyframe on a 2560-wide display is hundreds of
/// kilobytes of base64, and this lands on the socket's receive path.
struct MacDesktopStreamRecordEnvelope: Equatable {
  enum Kind: String {
    case config
    case frame
  }

  var subscriptionId: String
  var seq: Int
  var kind: Kind
  var keyframe: Bool
  var timestampUs: Int
  var base64Data: String

  init?(_ payload: [String: Any]) {
    guard
      let subscriptionId = payload["subscriptionId"] as? String,
      let kind = (payload["kind"] as? String).flatMap(Kind.init(rawValue:)),
      let encoded = payload["data"] as? String
    else { return nil }
    self.subscriptionId = subscriptionId
    self.seq = (payload["seq"] as? NSNumber)?.intValue ?? 0
    self.kind = kind
    self.keyframe = (payload["keyframe"] as? Bool) ?? false
    self.timestampUs = (payload["timestampUs"] as? NSNumber)?.intValue ?? 0
    self.base64Data = encoded
  }
}

/// One pushed stream record, its access unit decoded.
struct MacDesktopStreamRecord: Equatable {
  var subscriptionId: String
  var seq: Int
  var kind: MacDesktopStreamRecordEnvelope.Kind
  var keyframe: Bool
  var timestampUs: Int
  /// `frame`: one Annex-B access unit. `config`: the `MacDesktopStreamConfig`
  /// JSON object's bytes.
  var data: Data

  init(envelope: MacDesktopStreamRecordEnvelope, data: Data) {
    self.subscriptionId = envelope.subscriptionId
    self.seq = envelope.seq
    self.kind = envelope.kind
    self.keyframe = envelope.keyframe
    self.timestampUs = envelope.timestampUs
    self.data = data
  }
}

/// A pushed `macDesktop.streamEnded`. `reason` stays a raw string so a reason a
/// newer host invents degrades to the generic stopped sentence instead of
/// failing to decode.
struct MacDesktopStreamEnded: Equatable {
  var subscriptionId: String
  var reason: String
  var message: String?

  init?(_ payload: [String: Any]) {
    guard
      let subscriptionId = payload["subscriptionId"] as? String,
      let reason = payload["reason"] as? String
    else { return nil }
    self.subscriptionId = subscriptionId
    self.reason = reason
    self.message = payload["message"] as? String
  }
}

// MARK: - App Control live view

/// An App Control session as the host sends it to a sync client. The launch
/// command, CDP endpoint, pid and terminal ids never leave the Mac. Status
/// strings stay raw so a newer host's value falls back instead of failing.
struct AppControlSyncSession: Codable, Equatable {
  var id: String
  var appKind: String?
  var label: String
  var laneId: String?
  var chatSessionId: String?
  var provider: String?
  var driver: String?
  var status: String
  var cdpTargetId: String?
  var startedAt: String?
  var connectedAt: String?
  var lastError: String?
}

/// Whether the lane's app is sending frames, as the host last saw it.
struct AppControlSyncStreamSummary: Codable, Equatable {
  var live: Bool
  var lastFrameAt: String?
  var width: Int?
  var height: Int?
  var viewerCount: Int?
}

/// The `appControl.status` reply for one lane.
struct AppControlSyncStatus: Codable, Equatable {
  var laneId: String?
  var platform: String?
  var supported: Bool
  var session: AppControlSyncSession?
  var stream: AppControlSyncStreamSummary?
}

/// The `appControl.streamSubscribe` reply.
struct AppControlStreamSubscribeResult: Codable, Equatable {
  var ok: Bool
  var laneId: String?
  var maxFps: Int?
  var session: AppControlSyncSession?
  var width: Int?
  var height: Int?
}

/// A pushed `appControl.streamFrame` before its base64 JPEG is decoded. The
/// decode happens off the main actor; a frame is tens to hundreds of kilobytes.
struct AppControlStreamFrameEnvelope: Equatable {
  var subscriptionId: String
  var laneId: String?
  var seq: Int
  var sessionId: String?
  var mimeType: String
  var width: Int
  var height: Int
  var capturedAt: String?
  /// The frame's own scale and viewport, when the host sends them. A tap on a
  /// frozen frame becomes a CSS viewport point with these; older hosts omit
  /// them and Inspect falls back to the App Control status geometry.
  var scaleX: Double?
  var viewportWidth: Double?
  var viewportHeight: Double?
  var base64Data: String

  init?(_ payload: [String: Any]) {
    guard
      let subscriptionId = payload["subscriptionId"] as? String,
      let encoded = payload["data"] as? String,
      !encoded.isEmpty
    else { return nil }
    self.subscriptionId = subscriptionId
    self.laneId = payload["laneId"] as? String
    self.seq = (payload["seq"] as? NSNumber)?.intValue ?? 0
    self.sessionId = payload["sessionId"] as? String
    self.mimeType = (payload["mimeType"] as? String) ?? "image/jpeg"
    self.width = (payload["width"] as? NSNumber)?.intValue ?? 0
    self.height = (payload["height"] as? NSNumber)?.intValue ?? 0
    self.capturedAt = payload["capturedAt"] as? String
    self.scaleX = (payload["scaleX"] as? NSNumber)?.doubleValue
    self.viewportWidth = (payload["viewportWidth"] as? NSNumber)?.doubleValue
    self.viewportHeight = (payload["viewportHeight"] as? NSNumber)?.doubleValue
    self.base64Data = encoded
  }
}

/// A pushed `appControl.streamEnded`. `reason` stays raw for the same reason
/// as `MacDesktopStreamEnded`.
struct AppControlStreamEnded: Equatable {
  var subscriptionId: String
  var reason: String
  var message: String?

  init?(_ payload: [String: Any]) {
    guard
      let subscriptionId = payload["subscriptionId"] as? String,
      let reason = payload["reason"] as? String
    else { return nil }
    self.subscriptionId = subscriptionId
    self.reason = reason
    self.message = payload["message"] as? String
  }
}

// MARK: - Cross-machine handoff (`chat.*CrossMachineHandoff*`)

/// Where a chat's move to another machine stands. Mirrors
/// `AgentChatCrossMachineHandoffState` in `apps/desktop/src/shared/types/chat.ts`.
/// A state this build does not know decodes as `.other` and renders nothing,
/// so a newer brain can add one without breaking the chat summary.
enum AgentChatCrossMachineHandoffState: Equatable, Hashable {
  case awaitingApproval
  case pending
  case sending
  case continued
  case returned
  case failed
  case cancelled
  case unknown
  case other(String)

  init(wire: String) {
    switch wire {
    case "awaiting_approval": self = .awaitingApproval
    case "pending": self = .pending
    case "sending": self = .sending
    case "continued": self = .continued
    case "returned": self = .returned
    case "failed": self = .failed
    case "cancelled": self = .cancelled
    case "unknown": self = .unknown
    default: self = .other(wire)
    }
  }

  var wire: String {
    switch self {
    case .awaitingApproval: return "awaiting_approval"
    case .pending: return "pending"
    case .sending: return "sending"
    case .continued: return "continued"
    case .returned: return "returned"
    case .failed: return "failed"
    case .cancelled: return "cancelled"
    case .unknown: return "unknown"
    case .other(let raw): return raw
    }
  }
}

/// Where a source chat continues after a move (`continuedOn`).
struct AgentChatCrossMachineContinuation: Codable, Equatable, Hashable {
  var handoffId: String
  var targetMachineKey: String
  var targetMachineName: String
  var targetLaneId: String
  var targetSessionId: String
  var continuedAt: String

  private enum CodingKeys: String, CodingKey {
    case handoffId, targetMachineKey, targetMachineName, targetLaneId, targetSessionId, continuedAt
  }

  init(
    handoffId: String,
    targetMachineKey: String,
    targetMachineName: String,
    targetLaneId: String,
    targetSessionId: String,
    continuedAt: String
  ) {
    self.handoffId = handoffId
    self.targetMachineKey = targetMachineKey
    self.targetMachineName = targetMachineName
    self.targetLaneId = targetLaneId
    self.targetSessionId = targetSessionId
    self.continuedAt = continuedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func string(_ key: CodingKeys) -> String { ((try? c.decodeIfPresent(String.self, forKey: key)) ?? nil) ?? "" }
    self.init(
      handoffId: string(.handoffId),
      targetMachineKey: string(.targetMachineKey),
      targetMachineName: string(.targetMachineName),
      targetLaneId: string(.targetLaneId),
      targetSessionId: string(.targetSessionId),
      continuedAt: string(.continuedAt)
    )
  }
}

/// One chat named in a caller chat's pending batch move approval.
struct AgentChatCrossMachineBatchMoveApprovalChat: Codable, Equatable, Identifiable {
  var id: String { sessionId }
  var sessionId: String
  var title: String?

  init(sessionId: String, title: String? = nil) {
    self.sessionId = sessionId
    self.title = title
  }

  /// Never throws: a wrong-shaped title reads as no title, and a chat without
  /// a session id decodes empty and is dropped by the approval below.
  init(from decoder: Decoder) throws {
    let c = try? decoder.container(keyedBy: CodingKeys.self)
    sessionId = ((try? c?.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil) ?? ""
    title = (try? c?.decodeIfPresent(String.self, forKey: .title)) ?? nil
  }
}

/// A batch approval projected onto the caller chat's summary. The transcript
/// card remains the durable record; this snapshot gives every client one action surface.
/// Decoding never throws, so a malformed approval cannot drop the summary it
/// rides on; one without a `batchId` is treated as absent by the UI.
struct AgentChatCrossMachineBatchMoveApproval: Codable, Equatable {
  var batchId: String
  var machineName: String
  var chats: [AgentChatCrossMachineBatchMoveApprovalChat]
  var laneCount: Int = 0

  init(batchId: String, machineName: String, chats: [AgentChatCrossMachineBatchMoveApprovalChat], laneCount: Int = 0) {
    self.batchId = batchId
    self.machineName = machineName
    self.chats = chats
    self.laneCount = max(0, laneCount)
  }

  init(from decoder: Decoder) throws {
    let c = try? decoder.container(keyedBy: CodingKeys.self)
    batchId = ((try? c?.decodeIfPresent(String.self, forKey: .batchId)) ?? nil) ?? ""
    machineName = ((try? c?.decodeIfPresent(String.self, forKey: .machineName)) ?? nil) ?? ""
    chats = (((try? c?.decodeIfPresent([AgentChatCrossMachineBatchMoveApprovalChat].self, forKey: .chats)) ?? nil) ?? [])
      .filter { !$0.sessionId.isEmpty }
    laneCount = max(0, ((try? c?.decodeIfPresent(Int.self, forKey: .laneCount)) ?? nil) ?? 0)
  }
}

/// A move of this chat to another machine, owned by the SOURCE brain and
/// projected onto the chat's summary (`crossMachineHandoff`). Decoding never
/// throws: a malformed record must not drop the summary it rides on, so a
/// record without a `handoffId` is simply treated as absent by the UI.
struct AgentChatCrossMachineHandoffRecord: Codable, Equatable, Hashable {
  var handoffId: String
  var state: AgentChatCrossMachineHandoffState
  /// Last durable step passed: prepared, destination_ready, accepted, marked
  /// (`workCrossMachineHandoffSteps`).
  var checkpoint: String?
  var targetMachineKey: String
  var targetMachineName: String
  /// "brief" or "fork".
  var mode: String
  var targetModelId: String
  var includeChanges: Bool
  /// "user" or "agent".
  var requestedBy: String
  var requestedAt: String
  var updatedAt: String
  var reason: String?
  var targetLaneId: String?
  var targetSessionId: String?
  /// The permission level the chat runs with there (the source chat's own).
  var targetPermissionLabel: String?
  /// Where the chat last landed, kept across later move attempts.
  var continuedOn: AgentChatCrossMachineContinuation?
  var resumedHere: Bool

  private enum CodingKeys: String, CodingKey {
    case handoffId, state, checkpoint, targetMachineKey, targetMachineName, mode, targetModelId
    case includeChanges, requestedBy, requestedAt, updatedAt, reason, targetLaneId, targetSessionId, targetPermissionLabel, continuedOn, resumedHere
  }

  init(
    handoffId: String,
    state: AgentChatCrossMachineHandoffState,
    checkpoint: String? = nil,
    targetMachineKey: String,
    targetMachineName: String,
    mode: String = "brief",
    targetModelId: String = "",
    includeChanges: Bool = false,
    requestedBy: String = "user",
    requestedAt: String = "",
    updatedAt: String = "",
    reason: String? = nil,
    targetLaneId: String? = nil,
    targetSessionId: String? = nil,
    targetPermissionLabel: String? = nil,
    continuedOn: AgentChatCrossMachineContinuation? = nil,
    resumedHere: Bool = false
  ) {
    self.handoffId = handoffId
    self.state = state
    self.checkpoint = checkpoint
    self.targetMachineKey = targetMachineKey
    self.targetMachineName = targetMachineName
    self.mode = mode
    self.targetModelId = targetModelId
    self.includeChanges = includeChanges
    self.requestedBy = requestedBy
    self.requestedAt = requestedAt
    self.updatedAt = updatedAt
    self.reason = reason
    self.targetLaneId = targetLaneId
    self.targetSessionId = targetSessionId
    self.targetPermissionLabel = targetPermissionLabel
    self.continuedOn = continuedOn
    self.resumedHere = resumedHere
  }

  init(from decoder: Decoder) throws {
    guard let c = try? decoder.container(keyedBy: CodingKeys.self) else {
      self.init(handoffId: "", state: .other(""), targetMachineKey: "", targetMachineName: "")
      return
    }
    func string(_ key: CodingKeys) -> String? {
      (try? c.decodeIfPresent(String.self, forKey: key)) ?? nil
    }
    func bool(_ key: CodingKeys) -> Bool {
      ((try? c.decodeIfPresent(Bool.self, forKey: key)) ?? nil) ?? false
    }
    self.init(
      handoffId: string(.handoffId) ?? "",
      state: AgentChatCrossMachineHandoffState(wire: string(.state) ?? ""),
      checkpoint: string(.checkpoint),
      targetMachineKey: string(.targetMachineKey) ?? "",
      targetMachineName: string(.targetMachineName) ?? "",
      mode: string(.mode) ?? "brief",
      targetModelId: string(.targetModelId) ?? "",
      includeChanges: bool(.includeChanges),
      requestedBy: string(.requestedBy) ?? "user",
      requestedAt: string(.requestedAt) ?? "",
      updatedAt: string(.updatedAt) ?? "",
      reason: string(.reason),
      targetLaneId: string(.targetLaneId),
      targetSessionId: string(.targetSessionId),
      targetPermissionLabel: string(.targetPermissionLabel),
      continuedOn: ((try? c.decodeIfPresent(AgentChatCrossMachineContinuation.self, forKey: .continuedOn)) ?? nil)
        .flatMap { $0.targetSessionId.isEmpty ? nil : $0 },
      resumedHere: bool(.resumedHere)
    )
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(handoffId, forKey: .handoffId)
    try c.encode(state.wire, forKey: .state)
    try c.encodeIfPresent(checkpoint, forKey: .checkpoint)
    try c.encode(targetMachineKey, forKey: .targetMachineKey)
    try c.encode(targetMachineName, forKey: .targetMachineName)
    try c.encode(mode, forKey: .mode)
    try c.encode(targetModelId, forKey: .targetModelId)
    try c.encode(includeChanges, forKey: .includeChanges)
    try c.encode(requestedBy, forKey: .requestedBy)
    try c.encode(requestedAt, forKey: .requestedAt)
    try c.encode(updatedAt, forKey: .updatedAt)
    try c.encodeIfPresent(reason, forKey: .reason)
    try c.encodeIfPresent(targetLaneId, forKey: .targetLaneId)
    try c.encodeIfPresent(targetSessionId, forKey: .targetSessionId)
    try c.encodeIfPresent(targetPermissionLabel, forKey: .targetPermissionLabel)
    try c.encodeIfPresent(continuedOn, forKey: .continuedOn)
    try c.encode(resumedHere, forKey: .resumedHere)
  }

  /// Where the chat continues, if anywhere. Records from before `continuedOn`
  /// existed fall back to a `continued` record's own target (mirrors
  /// `crossMachineContinuation` in shared/crossMachineHandoff.ts).
  var continuation: AgentChatCrossMachineContinuation? {
    guard state != .returned else { return nil }
    if let continuedOn { return continuedOn }
    guard state == .continued, let lane = targetLaneId, let session = targetSessionId,
          !lane.isEmpty, !session.isEmpty else { return nil }
    return AgentChatCrossMachineContinuation(
      handoffId: handoffId,
      targetMachineKey: targetMachineKey,
      targetMachineName: targetMachineName,
      targetLaneId: lane,
      targetSessionId: session,
      continuedAt: updatedAt
    )
  }

  /// A move that is still asking, waiting or in flight. Mirrors
  /// `isCrossMachineHandoffActive` in shared/crossMachineHandoff.ts.
  var isActive: Bool {
    switch state {
    case .awaitingApproval, .pending, .sending: return true
    case .continued, .returned, .failed, .cancelled, .unknown, .other: return false
    }
  }

  /// New messages go to the destination: it continued there, no move is under
  /// way, and the person hasn't chosen to work here instead.
  var sendsElsewhere: AgentChatCrossMachineContinuation? {
    if resumedHere || isActive { return nil }
    return continuation
  }

  /// Which of two records about the same chat to keep. Records arrive from a
  /// live notice, an action's answer and a summary refresh in any order; a
  /// late older one must not replace a newer one. A different move (another
  /// handoffId) wins when it was requested later; the same move by
  /// `updatedAt`. Mirrors `pickNewerCrossMachineHandoffRecord`.
  static func pickNewer(
    current: AgentChatCrossMachineHandoffRecord?,
    incoming: AgentChatCrossMachineHandoffRecord?
  ) -> AgentChatCrossMachineHandoffRecord? {
    guard let incoming else { return current }
    guard let current else { return incoming }
    // A missing or unparseable timestamp falls back to the record's other one.
    func time(_ value: String, _ fallback: String) -> TimeInterval {
      (workParsedDate(value) ?? workParsedDate(fallback))?.timeIntervalSince1970 ?? 0
    }
    if current.handoffId != incoming.handoffId {
      return time(incoming.requestedAt, incoming.updatedAt) >= time(current.requestedAt, current.updatedAt) ? incoming : current
    }
    return time(incoming.updatedAt, incoming.requestedAt) >= time(current.updatedAt, current.requestedAt) ? incoming : current
  }

  /// The machine's display name, falling back to its key.
  var machineLabel: String {
    let name = targetMachineName.trimmingCharacters(in: .whitespacesAndNewlines)
    return name.isEmpty ? targetMachineKey : name
  }
}

/// One machine the chat may move to (`chat.getCrossMachineHandoffOptions`).
struct AgentChatCrossMachineHandoffMachineOption: Decodable, Equatable, Identifiable {
  var id: String { machineKey }
  var machineKey: String
  var name: String
  var online: Bool
  /// Nil when this machine can take the chat now.
  var unavailableReason: String?
  /// False offers a clone; nil means the brain could not tell.
  var hasRepository: Bool?
}

/// Something on the source that blocks the move, with how to clear it.
struct AgentChatCrossMachineHandoffBlocker: Decodable, Equatable, Identifiable {
  var id: String
  var title: String
  var detail: String
  var clearedByIncludeChanges: Bool
  var fixHint: String?
}

struct AgentChatCrossMachineHandoffChanges: Decodable, Equatable {
  var unpushedCommits: Int
  var changedFiles: Int
}

struct AgentChatCrossMachineHandoffOptions: Decodable, Equatable {
  var machines: [AgentChatCrossMachineHandoffMachineOption]
  var blockers: [AgentChatCrossMachineHandoffBlocker]
  var changes: AgentChatCrossMachineHandoffChanges?
  var current: AgentChatCrossMachineHandoffRecord?

  private enum CodingKeys: String, CodingKey { case machines, blockers, changes, current }

  init(
    machines: [AgentChatCrossMachineHandoffMachineOption],
    blockers: [AgentChatCrossMachineHandoffBlocker],
    changes: AgentChatCrossMachineHandoffChanges? = nil,
    current: AgentChatCrossMachineHandoffRecord? = nil
  ) {
    self.machines = machines
    self.blockers = blockers
    self.changes = changes
    self.current = current
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    machines = (try? c.decodeIfPresent([AgentChatCrossMachineHandoffMachineOption].self, forKey: .machines)) ?? []
    blockers = (try? c.decodeIfPresent([AgentChatCrossMachineHandoffBlocker].self, forKey: .blockers)) ?? []
    changes = (try? c.decodeIfPresent(AgentChatCrossMachineHandoffChanges.self, forKey: .changes)) ?? nil
    current = (try? c.decodeIfPresent(AgentChatCrossMachineHandoffRecord.self, forKey: .current)) ?? nil
  }
}

/// Providers whose fork can travel to another machine. Copilot is not here: its SDK
/// session pointer lives on the source machine, so its fork stays there. The desktop's
/// `CROSS_MACHINE_HANDOFF_FORK_PROVIDERS` (shared/types/chat.ts) agrees. droid, cursor
/// and muse are on the desktop list but not here yet, which is a separate change.
func workProviderSupportsCrossMachineHandoffFork(_ provider: String?) -> Bool {
  guard let provider = provider?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return false }
  return ["claude", "codex", "opencode"].contains(provider)
}

// MARK: - Automation rules (auto handoff)

/// The slice of `AutomationRuleSummary` the phone's Auto handoff editor reads.
/// Everything else in the rule is left untouched by decoding — the editor
/// rewrites its own rules wholesale through `automations.saveDraft`.
struct WorkAutomationRuleSummary: Decodable, Equatable, Identifiable {
  struct Trigger: Decodable, Equatable {
    var type: String
    var sessionId: String?
  }
  struct Scope: Decodable, Equatable {
    var sessionId: String?
  }
  struct Action: Decodable, Equatable {
    var type: String
    var handoffMode: String?
    var targetModelId: String?
    var reasoningEffort: String?
    var promptTemplate: String?
    var targetLaneMode: String?
    var targetLaneId: String?
  }
  struct Execution: Decodable, Equatable {
    struct BuiltIn: Decodable, Equatable { var actions: [Action]? }
    var kind: String?
    var builtIn: BuiltIn?
  }

  var id: String
  var name: String?
  var scope: Scope?
  var triggers: [Trigger]?
  var maxRuns: Int?
  var actions: [Action]?
  var execution: Execution?

  private enum CodingKeys: String, CodingKey { case id, name, scope, triggers, maxRuns, actions, execution }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? nil
    scope = (try? c.decodeIfPresent(Scope.self, forKey: .scope)) ?? nil
    triggers = (try? c.decodeIfPresent([Trigger].self, forKey: .triggers)) ?? nil
    maxRuns = (try? c.decodeIfPresent(Int.self, forKey: .maxRuns)) ?? nil
    actions = (try? c.decodeIfPresent([Action].self, forKey: .actions)) ?? nil
    execution = (try? c.decodeIfPresent(Execution.self, forKey: .execution)) ?? nil
  }

  /// The handoff action, read where desktop's `handoffActionOf` reads it:
  /// built-in execution first, then the legacy top-level list.
  var handoffAction: Action? {
    let fromExecution = execution?.kind == "built-in" ? execution?.builtIn?.actions : nil
    let list = (fromExecution?.isEmpty == false ? fromExecution : nil) ?? actions ?? []
    return list.first { $0.type == "handoff" }
  }
}

/// Work a lane delete kept (uncommitted files, commits only that lane held),
/// listed in Recently deleted for 30 days. Mirrors the desktop's
/// `DeletedLaneSnapshot`.
struct DeletedLaneSnapshot: Codable, Identifiable, Equatable {
  var id: String
  var laneId: String
  var laneName: String
  var branchName: String?
  var commit: String
  var baseCommit: String?
  var uncommitted: Bool
  /// "deleted", or "freed" when freeing up space discarded the files and the
  /// lane is still there (archived). Absent from a host that predates it.
  var kind: String?
  var deletedAt: String
  var expiresAt: String

  var isFreed: Bool { kind == "freed" }
}

struct RestoreDeletedLaneResult: Decodable, Equatable {
  var lane: LaneSummary
  var branchName: String
  /// False when the uncommitted files did not apply; they stay saved.
  var restoredUncommitted: Bool
  var warning: String?
  /// Other branches made for commits the lane's branch does not hold.
  var extraBranches: [String]?
  /// The chats the lane's delete put in Recently deleted, reopened into the
  /// restored lane. Absent when the host's restore hook is missing or failed;
  /// the phone then reopens them itself. An older ADE never marks a chat as
  /// gone with its lane, so it has none to reopen.
  var reopenedChats: [RestoredLaneChat]?
  /// How many of those chats could not come back; they stay in Recently deleted.
  var chatsNotReopened: Int?
}

/// One chat a lane restore brought back with the lane.
struct RestoredLaneChat: Codable, Equatable {
  var chatSessionId: String
  var title: String?
}

// MARK: - Recently deleted chats

/// A deleted chat or agent CLI whose conversation its agent still keeps
/// (`chat.listDeleted`). Every field past the id decodes leniently, so a
/// newer or older brain never drops the row.
struct DeletedChat: Codable, Identifiable, Equatable {
  var id: String
  var title: String?
  /// The ADE chat provider it ran on (`claude`, `codex`, `opencode`, …).
  var provider: String
  /// Whose conversation copy Reopen reads.
  var sourceProvider: String
  var modelId: String?
  var laneId: String?
  var laneName: String?
  var laneColor: String?
  /// False when the lane was deleted too: Reopen then asks for a lane.
  var laneExists: Bool
  /// The chat went with its lane's delete; restoring that lane brings it back.
  var withLane: Bool?
  var createdAt: String?
  var lastActiveAt: String?
  var deletedAt: String
  /// `cli` for a deleted agent CLI terminal; absent (a chat) on older hosts.
  var kind: String?
  /// CLI only: the terminal's tool type (`claude`, `codex`, `cursor-cli`, …).
  var toolType: String?
  /// CLI only: Reopen resumes the CLI's own conversation.
  var resumable: Bool?

  var isCli: Bool { kind == "cli" }

  init(
    id: String,
    title: String? = nil,
    provider: String,
    sourceProvider: String? = nil,
    modelId: String? = nil,
    laneId: String? = nil,
    laneName: String? = nil,
    laneColor: String? = nil,
    laneExists: Bool = true,
    withLane: Bool? = nil,
    createdAt: String? = nil,
    lastActiveAt: String? = nil,
    deletedAt: String,
    kind: String? = nil,
    toolType: String? = nil,
    resumable: Bool? = nil
  ) {
    self.id = id
    self.title = title
    self.provider = provider
    self.sourceProvider = sourceProvider ?? provider
    self.modelId = modelId
    self.laneId = laneId
    self.laneName = laneName
    self.laneColor = laneColor
    self.laneExists = laneExists
    self.withLane = withLane
    self.createdAt = createdAt
    self.lastActiveAt = lastActiveAt
    self.deletedAt = deletedAt
    self.kind = kind
    self.toolType = toolType
    self.resumable = resumable
  }

  private enum CodingKeys: String, CodingKey {
    case id, title, provider, sourceProvider, modelId, laneId, laneName, laneColor, laneExists
    case withLane, createdAt, lastActiveAt, deletedAt, kind, toolType, resumable
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try? container.decodeIfPresent(String.self, forKey: .title)
    provider = (try? container.decodeIfPresent(String.self, forKey: .provider)) ?? "unknown"
    sourceProvider = (try? container.decodeIfPresent(String.self, forKey: .sourceProvider)) ?? provider
    modelId = try? container.decodeIfPresent(String.self, forKey: .modelId)
    laneId = try? container.decodeIfPresent(String.self, forKey: .laneId)
    laneName = try? container.decodeIfPresent(String.self, forKey: .laneName)
    laneColor = try? container.decodeIfPresent(String.self, forKey: .laneColor)
    laneExists = (try? container.decodeIfPresent(Bool.self, forKey: .laneExists)) ?? true
    withLane = try? container.decodeIfPresent(Bool.self, forKey: .withLane)
    createdAt = try? container.decodeIfPresent(String.self, forKey: .createdAt)
    lastActiveAt = try? container.decodeIfPresent(String.self, forKey: .lastActiveAt)
    deletedAt = (try? container.decodeIfPresent(String.self, forKey: .deletedAt)) ?? ""
    kind = try? container.decodeIfPresent(String.self, forKey: .kind)
    toolType = try? container.decodeIfPresent(String.self, forKey: .toolType)
    resumable = try? container.decodeIfPresent(Bool.self, forKey: .resumable)
  }
}

/// `chat.listDeleted`: a row this build cannot read drops out alone.
struct DeletedChatListResult: Decodable, Equatable {
  var chats: [DeletedChat]

  private enum CodingKeys: String, CodingKey { case chats }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    chats = (try? container.decodeIfPresent(ADELossyArray<DeletedChat>.self, forKey: .chats))?.wrappedValue ?? []
  }
}

/// `chat.reopenDeleted`: the reopened chat, or for a CLI the terminal session
/// it relaunched in.
struct DeletedChatReopenResult: Decodable, Equatable {
  var chatSessionId: String
  var laneId: String
  /// `continue`, `copy` (into another lane), or `fresh` (a CLI that could not resume).
  var mode: String?
  var kind: String?
  /// CLI only: why the CLI started fresh.
  var notice: String?

  var isCli: Bool { kind == "cli" }
}

// MARK: - Archive

/// One archived lane, chat or shell (`archive.list`). Optional fields decode
/// leniently: an older or newer brain never drops the row.
struct ArchivedItem: Decodable, Identifiable, Equatable {
  /// `lane`, `chat` or `shell`.
  var kind: String
  var id: String
  var title: String
  var laneId: String?
  var laneName: String?
  var laneColor: String?
  var archivedAt: String
  var sizeBytes: Double?
  var toolType: String?
  /// An agent CLI's own name ("Claude Code", "Codex"), shown instead of "Shell".
  var toolLabel: String?
  var parentChatId: String?
  /// Lane: the worktree folder is still on disk.
  var worktreePresent: Bool?
  var branchRef: String?
  var freeUpDue: Bool?
  var freeUpError: String?

  init(
    kind: String,
    id: String,
    title: String,
    laneId: String? = nil,
    laneName: String? = nil,
    laneColor: String? = nil,
    archivedAt: String,
    sizeBytes: Double? = nil,
    toolType: String? = nil,
    toolLabel: String? = nil,
    parentChatId: String? = nil,
    worktreePresent: Bool? = nil,
    branchRef: String? = nil,
    freeUpDue: Bool? = nil,
    freeUpError: String? = nil
  ) {
    self.kind = kind
    self.id = id
    self.title = title
    self.laneId = laneId
    self.laneName = laneName
    self.laneColor = laneColor
    self.archivedAt = archivedAt
    self.sizeBytes = sizeBytes
    self.toolType = toolType
    self.toolLabel = toolLabel
    self.parentChatId = parentChatId
    self.worktreePresent = worktreePresent
    self.branchRef = branchRef
    self.freeUpDue = freeUpDue
    self.freeUpError = freeUpError
  }

  private enum CodingKeys: String, CodingKey {
    case kind, id, title, laneId, laneName, laneColor, archivedAt, sizeBytes, toolType, toolLabel
    case parentChatId, worktreePresent, branchRef, freeUpDue, freeUpError
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    kind = try container.decode(String.self, forKey: .kind)
    id = try container.decode(String.self, forKey: .id)
    title = (try? container.decodeIfPresent(String.self, forKey: .title)) ?? ""
    laneId = try? container.decodeIfPresent(String.self, forKey: .laneId)
    laneName = try? container.decodeIfPresent(String.self, forKey: .laneName)
    laneColor = try? container.decodeIfPresent(String.self, forKey: .laneColor)
    archivedAt = (try? container.decodeIfPresent(String.self, forKey: .archivedAt)) ?? ""
    sizeBytes = try? container.decodeIfPresent(Double.self, forKey: .sizeBytes)
    toolType = try? container.decodeIfPresent(String.self, forKey: .toolType)
    toolLabel = try? container.decodeIfPresent(String.self, forKey: .toolLabel)
    parentChatId = try? container.decodeIfPresent(String.self, forKey: .parentChatId)
    worktreePresent = try? container.decodeIfPresent(Bool.self, forKey: .worktreePresent)
    branchRef = try? container.decodeIfPresent(String.self, forKey: .branchRef)
    freeUpDue = try? container.decodeIfPresent(Bool.self, forKey: .freeUpDue)
    freeUpError = try? container.decodeIfPresent(String.self, forKey: .freeUpError)
  }

  var ref: ArchiveItemRef { ArchiveItemRef(kind: kind, id: id) }
}

struct ArchiveListResult: Decodable, Equatable {
  var items: [ArchivedItem]
  /// Items archived at least this many days ago count as old. Absent on older hosts.
  var staleAfterDays: Int?

  private enum CodingKeys: String, CodingKey { case items, staleAfterDays }

  init(items: [ArchivedItem], staleAfterDays: Int? = nil) {
    self.items = items
    self.staleAfterDays = staleAfterDays
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    items = (try? container.decodeIfPresent(ADELossyArray<ArchivedItem>.self, forKey: .items))?.wrappedValue ?? []
    staleAfterDays = try? container.decodeIfPresent(Int.self, forKey: .staleAfterDays)
  }
}

struct ArchiveItemRef: Codable, Hashable {
  var kind: String
  var id: String
}

/// `archive.restore` / `archive.delete`: what went, and what did not and why.
struct ArchiveActionResult: Decodable, Equatable {
  struct Failure: Decodable, Equatable {
    var kind: String
    var id: String
    var error: String
  }

  var done: [ArchiveItemRef]
  var failed: [Failure]

  private enum CodingKeys: String, CodingKey { case done, failed }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    done = (try? container.decodeIfPresent(ADELossyArray<ArchiveItemRef>.self, forKey: .done))?.wrappedValue ?? []
    failed = (try? container.decodeIfPresent(ADELossyArray<Failure>.self, forKey: .failed))?.wrappedValue ?? []
  }
}

// MARK: - Typing into a running agent CLI

/// What became of a message sent to a running agent CLI (`chat.typeIntoCli`).
enum WorkCliTypeOutcome: Equatable {
  /// Typed at the CLI's prompt.
  case delivered
  /// Typed at once: the computer cannot tell when this CLI's prompt is free.
  case typedAtOnce
  /// The CLI is mid-turn; its computer types it when the prompt is free.
  case heldUntilFree
  /// The phone is offline; the message goes out when it reconnects.
  case queuedOffline
  /// The CLI has ended, so nothing was typed. Resume it to continue.
  case ended
}

/// The `chat.typeIntoCli` arguments. `clientMessageId` names one message: a
/// send repeated after a lost answer carries the same id, and the computer
/// types the message once (it keeps typed and queued answers by this id).
func workCliTypeArgs(sessionId: String, text: String, clientMessageId: String) -> [String: Any] {
  ["sessionId": sessionId, "text": text, "holdUntilFree": true, "clientMessageId": clientMessageId]
}

/// Reads the host's `{ outcome }` answer, or the offline queue's `{ queued }`.
func workCliTypeOutcome(from response: Any) throws -> WorkCliTypeOutcome {
  guard let payload = response as? [String: Any] else {
    throw NSError(domain: "ADE", code: 15, userInfo: [NSLocalizedDescriptionKey: "The computer sent an unreadable answer."])
  }
  if payload["queued"] as? Bool == true { return .queuedOffline }
  switch payload["outcome"] as? String {
  case "delivered": return payload["typedAtOnce"] as? Bool == true ? .typedAtOnce : .delivered
  case "held": return .heldUntilFree
  case "deferred":
    // Only an answer to a send that did not ask the host to hold it.
    throw NSError(domain: "ADE", code: 15, userInfo: [NSLocalizedDescriptionKey: "The CLI is busy. Send it again when its turn ends."])
  case "ended": return .ended
  default:
    throw NSError(domain: "ADE", code: 15, userInfo: [NSLocalizedDescriptionKey: "The computer sent an unreadable answer."])
  }
}

extension LaneSummary {
  /// The name every screen shows: a project's own folder (stored as
  /// "Primary") reads "Main checkout".
  var displayName: String {
    laneType == "primary" ? "Main checkout" : name
  }
}
