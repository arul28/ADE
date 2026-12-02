import Foundation

// Codable mirrors of the all-projects chat roster wire types defined in
// `apps/desktop/src/shared/types/sync.ts` (search `SyncRoster`). The roster is a
// lightweight, machine-wide projection of every project's lanes + chat sessions
// so the mobile hub can render all projects' chats-grouped-by-lane at once
// without activating each project. Transcripts are NOT included — they load on
// demand when a chat is opened. Pushed over `roster_snapshot` / `roster_delta`
// envelopes; see SyncService+Roster.swift for the store + subscribe handshake.

/// Status of a roster chat row. For an un-booted project (no live runtime) the
/// truthful states are `idle` / `ended` / `awaiting` (last persisted to disk);
/// `running` and live `awaiting` are only emitted for a booted scope.
enum RemoteRosterChatStatus: String, Codable, Equatable {
  case running
  case awaiting
  case idle
  case ended
  case failed

  /// Tolerate unknown future status strings by collapsing to `.idle`.
  init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = RemoteRosterChatStatus(rawValue: raw) ?? .idle
  }

  /// Running vs idle is turn liveness, not a lifecycle marker. The host
  /// computes it live; a phone-built row can only derive it from the
  /// phone-only `runtime_state` column, which nothing but a full
  /// `work.listSessions` refresh writes.
  var isTurnLiveness: Bool { self == .running || self == .idle }

  /// A local chat row with this live roster turn state laid over it.
  ///
  /// A chat's `terminal_sessions` row holds `status = "running"` between turns
  /// on purpose, and the host never replicates `runtime_state`, so a turn
  /// starting or finishing changes nothing in the replica: without this the
  /// Work row kept its last pull-to-refresh state ("Done" while the agent was
  /// working). Settle, attention and failure columns DO replicate (and carry
  /// the phone's pending overlays), so `.ended`/`.failed` leave the row alone.
  ///
  /// Returns the row untouched when it already agrees, so the common case (no
  /// turn change) copies nothing.
  func applyingTurnState(to session: TerminalSessionSummary) -> TerminalSessionSummary {
    switch self {
    case .running:
      guard session.status != "running" || session.runtimeState != "running" || session.chatIdleSinceAt != nil
      else { return session }
      var next = session
      next.status = "running"
      next.runtimeState = "running"
      next.chatIdleSinceAt = nil
      return next
    case .awaiting:
      guard session.runtimeState != "waiting-input" || session.chatIdleSinceAt != nil else { return session }
      var next = session
      next.runtimeState = "waiting-input"
      next.chatIdleSinceAt = nil
      return next
    case .idle:
      // Only a live chat can go quiet; an ended row stays ended. The host
      // writes `status` lowercase, so no per-row case folding is needed.
      guard session.status == "running", session.runtimeState != "idle" else { return session }
      var next = session
      next.runtimeState = "idle"
      return next
    case .ended, .failed:
      // The host says this chat is not working: its turn failed, or the row is
      // closed. The replica's `runtime_state` defaults to "running" and is
      // written only by a full `work.listSessions` refresh, so a row last
      // refreshed mid-turn would otherwise claim a live turn here and hide a
      // real failure from the shared derivation (which treats a live turn as
      // Working). Ending states are not liveness.
      guard session.status == "running", session.runtimeState == "running" else { return session }
      var next = session
      next.runtimeState = "idle"
      return next
    }
  }
}

struct RemoteRosterChat: Codable, Equatable, Identifiable {
  var id: String // sessionId
  var laneId: String
  var chatSessionId: String?
  /// Spawn lineage, so a same-lane subagent of a chat on another machine files
  /// under its parent here the way it does on that machine. Older hosts omit
  /// both; an unknown kind decodes as `.legacyUntyped`, which never nests.
  var spawnKind: AgentChatSpawnKind? = nil
  var orchestrationParentSessionId: String? = nil
  var title: String?
  var provider: String?
  var model: String?
  var toolType: String?
  var status: RemoteRosterChatStatus
  var awaitingInput: Bool?
  var pinned: Bool?
  var archived: Bool?
  var lastActivityAt: String?
  /// Latest lifecycle event, excluding agent-authored activity reports.
  var lifecycleUpdatedAt: String? = nil
  var preview: String?
  // Additive settled-lifecycle projection. Defaults preserve decoding and
  // memberwise-call compatibility with hosts/builds that predate the fields.
  var settledAt: String? = nil
  var statusNote: String? = nil
  var activityStatus: SessionActivityReport? = nil
  /// Host timestamp of the latest activity report set or explicit clear.
  var activityStatusChangedAt: String? = nil
  var attentionRequestedAt: String? = nil
  var attentionMessage: String? = nil
  var lastTurnFailedAt: String? = nil
  /// Phone-only: an ADE Cloud saved chat whose running turn ADE stopped when
  /// its computer slept, stopped or was deleted (saved status `interrupted`).
  /// Its Work row reads Stopped, as on desktop. Hosts never send it.
  var stoppedForRest: Bool? = nil
  var exitCode: Int? = nil
  // Settle override + snooze visibility overlay (ADE-125 lifecycle). Same
  // additive contract: hosts that predate the fields simply omit them.
  var settleOverride: String? = nil
  var snoozedUntil: String? = nil
  var snoozedAt: String? = nil
  var wokeAt: String? = nil
  var wokeReason: String? = nil
  /// The chat's next scheduled wake, from a booted host. A finished chat with a
  /// pending wake files under Waiting. Optional: older hosts omit it.
  var nextWakeAt: String? = nil
  /// CTO/identity sessions have a dedicated surface and must not enter the
  /// ordinary project roster. The field is optional so older hosts remain
  /// decodable; clients use it to reject stale or legacy leaked rows.
  var identityKey: String? = nil
  /// This chat's side chat (`/side`) while it has one. Side chats are never
  /// roster rows of their own; this drives the row's side-chat mark and the
  /// chat's Side chat chip. Older hosts omit it.
  var sideChatSessionId: String? = nil
  /// `chatLogV2` hosts: newest durable envelope `sequence` in this chat's log,
  /// so the phone can tell which cached threads are current without asking.
  var maxSequence: Int? = nil
  /// `chatLogV2` hosts: bumped whenever the host rewrites this chat's history
  /// in place; a cached thread with another generation must be dropped.
  var historyGeneration: Int? = nil
  /// Client-only: the setup rail of a chat launch that still owns this row
  /// (`hubRosterOverlayingChatLaunches`). Hosts never send it.
  var launchRail: [ChatLaunchRailSegment]? = nil
  /// Booted chats: the tools the chat uses now (possibly none) and its running
  /// turn's start (`SyncRosterChat.toolUse`), so its row's marks follow the
  /// roster between Work refreshes. Nil when the host does not say (an
  /// unbooted project, an older host). A malformed list decodes as nil and
  /// never drops the row.
  var toolUse: RosterSessionToolUse? = nil
  var currentTurnStartedAt: String? = nil
  /// Client-only: the composer settings an ADE Cloud chat's saved copy
  /// carries (`CloudSavedChatRow.settings`), for its stand-in summary while
  /// its computer rests. Hosts never send it.
  var savedSettings: [String: RemoteJSONValue]? = nil
}

extension RemoteRosterChat {
  /// Lifecycle data and agent detail have independent clocks. Older hosts only
  /// sent `lastActivityAt`, which could include a non-null activity report; drop
  /// that report timestamp from the fallback when it is the value that won.
  private var lifecycleFreshness: RemoteRosterTimestamp? {
    if let lifecycleUpdatedAt = RemoteRosterTimestamp.parse(lifecycleUpdatedAt) {
      return lifecycleUpdatedAt
    }
    guard let lastActivity = RemoteRosterTimestamp.parse(lastActivityAt) else { return nil }
    if let activity = activityStatusFreshness, lastActivity.date <= activity.date {
      return nil
    }
    return lastActivity
  }

  private var activityStatusFreshness: RemoteRosterTimestamp? {
    RemoteRosterTimestamp.parse(activityStatusChangedAt ?? activityStatus?.updatedAt)
  }

  /// Merge a local roster snapshot without allowing activity detail freshness
  /// to overwrite lifecycle fields. A clear carries `activityStatusChangedAt`
  /// even though `activityStatus` is nil, so it wins over an older report.
  func merging(local: RemoteRosterChat) -> RemoteRosterChat {
    var merged = self
    let localLifecycle = local.lifecycleFreshness
    let remoteLifecycle = lifecycleFreshness
    if let localLifecycle,
       remoteLifecycle.map({ localLifecycle.date >= $0.date }) ?? true {
      // Lifecycle transitions (settle, attention, failure) follow freshness,
      // but running vs idle on both sides is liveness, which only the host
      // knows: the local side read it off a stale `runtime_state`.
      if !(local.status.isTurnLiveness && status.isTurnLiveness) {
        merged.status = local.status
      }
      merged.awaitingInput = local.awaitingInput ?? awaitingInput
      merged.pinned = local.pinned ?? pinned
      merged.archived = local.archived ?? archived
      merged.title = nonEmptyRosterValue(local.title) ?? title
      merged.preview = nonEmptyRosterValue(local.preview) ?? preview
      merged.settledAt = local.settledAt
      merged.statusNote = local.statusNote
      merged.attentionRequestedAt = local.attentionRequestedAt
      merged.attentionMessage = local.attentionMessage
      merged.lastTurnFailedAt = local.lastTurnFailedAt
      merged.exitCode = local.exitCode
      merged.lifecycleUpdatedAt = local.lifecycleUpdatedAt ?? localLifecycle.timestamp
    }

    let localActivity = local.activityStatusFreshness
    let remoteActivity = activityStatusFreshness
    if let localActivity,
       remoteActivity.map({ localActivity.date >= $0.date }) ?? true {
      merged.activityStatus = local.activityStatus
      merged.activityStatusChangedAt = local.activityStatusChangedAt ?? local.activityStatus?.updatedAt
    }

    merged.lastActivityAt = newestRosterTimestamp(
      lastActivityAt,
      local.lastActivityAt,
      activityStatusChangedAt,
      activityStatus?.updatedAt,
      local.activityStatusChangedAt,
      local.activityStatus?.updatedAt
    ) ?? lastActivityAt ?? local.lastActivityAt
    merged.provider = nonEmptyRosterValue(provider) ?? local.provider
    merged.model = nonEmptyRosterValue(model) ?? local.model
    merged.toolType = nonEmptyRosterValue(toolType) ?? local.toolType
    merged.chatSessionId = nonEmptyRosterValue(chatSessionId) ?? local.chatSessionId
    merged.identityKey = nonEmptyRosterValue(identityKey) ?? local.identityKey
    // The roster is authoritative here: every host that sends this field omits
    // it once the side chat ends, and a host too old to send it has none. A
    // local fallback would bring an ended side chat back.
    merged.sideChatSessionId = nonEmptyRosterValue(sideChatSessionId)
    merged.applyLocalSnoozeOverlay(local)
    return merged
  }
}

private struct RemoteRosterTimestamp {
  let timestamp: String
  let date: Date

  static func parse(_ raw: String?) -> RemoteRosterTimestamp? {
    guard let timestamp = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !timestamp.isEmpty else {
      return nil
    }
    if let date = RemoteRosterTimestampFormatters.fractional.date(from: timestamp) {
      return RemoteRosterTimestamp(timestamp: timestamp, date: date)
    }
    guard let date = RemoteRosterTimestampFormatters.wholeSeconds.date(from: timestamp) else { return nil }
    return RemoteRosterTimestamp(timestamp: timestamp, date: date)
  }
}

private func nonEmptyRosterValue(_ value: String?) -> String? {
  guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
  return value
}

private func newestRosterTimestamp(_ values: String?...) -> String? {
  var newest: RemoteRosterTimestamp?
  for value in values {
    guard let candidate = RemoteRosterTimestamp.parse(value) else { continue }
    if newest == nil || candidate.date > newest!.date { newest = candidate }
  }
  return newest?.timestamp
}

private enum RemoteRosterTimestampFormatters {
  static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()

  static let wholeSeconds: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
  }()
}

struct RemoteRosterLane: Codable, Equatable, Identifiable {
  var id: String
  var name: String
  var color: String?
  var icon: String?
  var emoji: String? = nil
  var laneType: String?
  var branchRef: String?
  /// Why a running chat in this lane waits rather than works: the lane's open
  /// PR has CI running (`ci`) or a review requested (`review`). Older hosts
  /// omit it.
  var prWaitingReason: String? = nil
}

struct RemoteRosterProject: Codable, Equatable, Identifiable {
  var projectId: String
  var rootPath: String?
  var displayName: String
  var iconDataUrl: String?
  var lastOpenedAt: String?
  var booted: Bool
  var runningCount: Int
  var attentionCount: Int
  var lanes: [RemoteRosterLane]
  var chats: [RemoteRosterChat]
  /// Normalized git origin of the project's repository (newer hosts). The
  /// Work tab matches the same repository across machines on it.
  var repoOriginUrl: String? = nil
  /// The account project this folder is a copy of (newer hosts, signed in to
  /// the same account). The Hub joins on it first.
  var accountProjectId: String? = nil
  var githubRepoId: Int? = nil
  /// How many chats the host has for this project (`rosterChatPagesV1`):
  /// `chats` then holds only the head rows, and `roster_chats_request` returns
  /// the rest. Nil from hosts that send every chat.
  var chatTotal: Int? = nil

  var id: String { projectId }
}

/// `roster_chats`: chats of one project beyond its head rows.
struct RemoteRosterChatsPayload: Codable, Equatable {
  var projectId: String
  var chats: [RemoteRosterChat]
  var hasMore: Bool
  var next: RemoteRosterChatsCursor? = nil
  var total: Int
}

/// Where the next `roster_chats_request` page starts.
struct RemoteRosterChatsCursor: Codable, Equatable {
  var lastActivityAt: String?
  var id: String

  var payload: [String: Any] {
    ["lastActivityAt": lastActivityAt ?? NSNull(), "id": id]
  }
}

/// Older chats of one project that the user loaded on demand. Kept apart from
/// the roster's own rows, which deltas replace and reorder.
struct RosterOlderChats: Equatable {
  var chats: [RemoteRosterChat] = []
  /// Nil before the first page; then the next page's start, or nil at the end.
  var next: RemoteRosterChatsCursor? = nil
  var reachedEnd = false
  var loading = false
}

extension RemoteRosterProject {
  /// Chats the host has that this app does not hold yet.
  var unloadedChatCount: Int {
    guard let chatTotal else { return 0 }
    return max(0, chatTotal - chats.count)
  }

  /// This project with the older chats the user loaded after its own rows. A
  /// row the roster carries wins over a loaded copy of the same chat.
  func mergingOlderChats(_ older: RosterOlderChats?) -> RemoteRosterProject {
    guard let older, !older.chats.isEmpty else { return self }
    let rosterIds = Set(chats.map(\.id))
    let extra = older.chats.filter { !rosterIds.contains($0.id) && !$0.isIdentityChat }
    guard !extra.isEmpty else { return self }
    var next = self
    next.chats.append(contentsOf: extra)
    return next
  }
}

extension RosterOlderChats {
  /// `older` after one `roster_chats` page: new rows added, a known row
  /// replaced by the newer copy.
  func adding(_ page: RemoteRosterChatsPayload, isIdRequest: Bool) -> RosterOlderChats {
    var next = self
    var indexById: [String: Int] = [:]
    for (index, chat) in next.chats.enumerated() { indexById[chat.id] = index }
    for chat in page.chats {
      if let index = indexById[chat.id] {
        next.chats[index] = chat
      } else {
        indexById[chat.id] = next.chats.count
        next.chats.append(chat)
      }
    }
    if !isIdRequest {
      next.next = page.hasMore ? page.next : nil
      next.reachedEnd = !page.hasMore || page.next == nil
    }
    next.loading = false
    return next
  }
}

struct RosterSessionNavigationTarget: Equatable {
  let project: MobileProjectSummary
  let lane: RemoteRosterLane?
  let chat: RemoteRosterChat
}

/// SwiftUI task identity for repository-scoped session routing. Catalog rows
/// often arrive first without origin coordinates and are then upgraded in
/// place by the live host; include every field that can change resolution so
/// Hub retries even when the project id/root are unchanged.
func rosterNavigationCatalogRevisionKey(
  _ projects: [MobileProjectSummary]
) -> String {
  projects.map { project in
    [
      project.id,
      project.rootPath ?? "",
      project.displayName,
      project.repoOwner ?? "",
      project.repoName ?? "",
    ].map { "\($0.utf8.count):\($0)" }.joined()
  }.joined(separator: "|")
}

/// Resolve a session deeplink against the machine roster. Session id is the
/// primary identity unless the link names a repository, in which case that
/// repository is a hard project boundary. Lane ids and branch names are only
/// fallback hints inside that boundary. A synthetic non-chat row intentionally
/// forces project activation + real row hydration when the roster has not
/// announced the session yet.
func resolveRosterSessionNavigationTarget(
  projects: [MobileProjectSummary],
  rosterProjects: [RemoteRosterProject],
  sessionId: String,
  laneId: String?,
  repoOwner: String?,
  repoName: String?,
  branch: String?
) -> RosterSessionNavigationTarget? {
  let normalizedLaneId = laneId?.trimmingCharacters(in: .whitespacesAndNewlines)
  let normalizedBranch = branch?.trimmingCharacters(in: .whitespacesAndNewlines)
  let normalizedRepoOwner = repoOwner?.trimmingCharacters(in: .whitespacesAndNewlines)
  let normalizedRepoName = repoName?.trimmingCharacters(in: .whitespacesAndNewlines)
  let safeRosterProjects = rosterProjects.map { $0.excludingIdentityChats() }

  func catalogProjects(owner: String?, named name: String) -> [MobileProjectSummary] {
    projects.filter { project in
      if let owner, !owner.isEmpty {
        guard let projectOwner = project.repoOwner?.trimmingCharacters(in: .whitespacesAndNewlines),
              !projectOwner.isEmpty,
              projectOwner.caseInsensitiveCompare(owner) == .orderedSame,
              let projectRepoName = project.repoName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !projectRepoName.isEmpty,
              projectRepoName.caseInsensitiveCompare(name) == .orderedSame else {
          return false
        }
        return true
      }
      let displayMatches = project.displayName.caseInsensitiveCompare(name) == .orderedSame
      let rootName = project.rootPath.map {
        let component = URL(fileURLWithPath: $0).lastPathComponent
        return component.lowercased().hasSuffix(".git")
          ? String(component.dropLast(4))
          : component
      }
      return displayMatches || rootName?.caseInsensitiveCompare(name) == .orderedSame
    }
  }

  let scopedCatalogProject: MobileProjectSummary? = {
    guard let normalizedRepoName, !normalizedRepoName.isEmpty else { return nil }
    let matches = catalogProjects(owner: normalizedRepoOwner, named: normalizedRepoName)
    return matches.count == 1 ? matches[0] : nil
  }()
  // A named repository must resolve unambiguously. Never let a globally
  // unique branch (often `main`) override an explicit repository envelope.
  if normalizedRepoName?.isEmpty == false, scopedCatalogProject == nil {
    return nil
  }

  let candidateRosterProjects: [RemoteRosterProject] = {
    guard let scopedCatalogProject else { return safeRosterProjects }
    let catalogRoot = syncNormalizedProjectRootScope(scopedCatalogProject.rootPath)
    let exactMatches = safeRosterProjects.filter { project in
      if project.projectId == scopedCatalogProject.id { return true }
      guard let catalogRoot else { return false }
      return syncNormalizedProjectRootScope(project.rootPath) == catalogRoot
    }
    if !exactMatches.isEmpty { return exactMatches }

    // Cached/older catalog payloads can use different derived ids and omit the
    // root. A unique display-name match is the final compatibility bridge only
    // for legacy name-only links. Once an owner was supplied and verified by
    // the catalog, a same-named roster from another owner is never safe.
    if normalizedRepoOwner?.isEmpty == false { return [] }
    guard let normalizedRepoName else { return [] }
    let nameMatches = safeRosterProjects.filter {
      $0.displayName.caseInsensitiveCompare(normalizedRepoName) == .orderedSame
    }
    return nameMatches.count == 1 ? nameMatches : []
  }()

  var rosterProject = candidateRosterProjects.first { project in
    project.chats.contains { $0.id == sessionId && !$0.isIdentityChat }
  }
  if rosterProject == nil, let normalizedLaneId, !normalizedLaneId.isEmpty {
    rosterProject = candidateRosterProjects.first { project in
      project.lanes.contains { $0.id == normalizedLaneId }
    }
  }
  if rosterProject == nil, let normalizedBranch, !normalizedBranch.isEmpty {
    let matches = candidateRosterProjects.filter { project in
      project.lanes.contains {
        $0.branchRef?.caseInsensitiveCompare(normalizedBranch) == .orderedSame
      }
    }
    if matches.count == 1 { rosterProject = matches[0] }
  }
  if rosterProject == nil, scopedCatalogProject != nil, candidateRosterProjects.count == 1 {
    rosterProject = candidateRosterProjects[0]
  }

  let catalogProject: MobileProjectSummary? = {
    if let scopedCatalogProject { return scopedCatalogProject }
    if let rosterProject {
      if let direct = projects.first(where: { $0.id == rosterProject.projectId }) {
        return direct
      }
      let rosterRoot = syncNormalizedProjectRootScope(rosterProject.rootPath)
      if let rosterRoot,
         let rootMatch = projects.first(where: {
           syncNormalizedProjectRootScope($0.rootPath) == rosterRoot
         }) {
        return rootMatch
      }
    }
    return nil
  }()
  guard let catalogProject else { return nil }

  let resolvedRoster = rosterProject ?? safeRosterProjects.first { project in
    project.projectId == catalogProject.id
      || (
        syncNormalizedProjectRootScope(project.rootPath) != nil
          && syncNormalizedProjectRootScope(project.rootPath)
            == syncNormalizedProjectRootScope(catalogProject.rootPath)
      )
  }
  let rosterChat = resolvedRoster?.chats.first { $0.id == sessionId && !$0.isIdentityChat }
  let resolvedLane: RemoteRosterLane? = {
    guard let resolvedRoster else { return nil }
    // Once the authoritative chat exists, its lane owns the relationship.
    // Envelope hints may be stale and must only guide a synthetic fallback.
    if let rosterChat {
      return resolvedRoster.lanes.first { $0.id == rosterChat.laneId }
    }
    return resolvedRoster.lanes.first { lane in
      if let normalizedLaneId, !normalizedLaneId.isEmpty, lane.id == normalizedLaneId { return true }
      if let normalizedBranch, !normalizedBranch.isEmpty {
        return lane.branchRef?.caseInsensitiveCompare(normalizedBranch) == .orderedSame
      }
      return false
    }
  }()
  let chat = rosterChat ?? RemoteRosterChat(
    id: sessionId,
    laneId: resolvedLane?.id ?? normalizedLaneId ?? "",
    chatSessionId: nil,
    title: nil,
    provider: nil,
    model: nil,
    toolType: nil,
    status: .idle,
    awaitingInput: nil,
    pinned: nil,
    archived: nil,
    lastActivityAt: nil,
    preview: nil
  )
  return RosterSessionNavigationTarget(project: catalogProject, lane: resolvedLane, chat: chat)
}

/// Full roster snapshot — `roster_snapshot` envelope payload.
struct RemoteRosterSnapshotPayload: Codable, Equatable {
  var seq: Int
  var projects: [RemoteRosterProject]
}

/// Incremental roster update — `roster_delta` envelope payload.
struct RemoteRosterDeltaPayload: Codable, Equatable {
  var seq: Int
  var changed: [RemoteRosterProject]?
  var removed: [String]?
  /// Per-chat updates (`rosterChatDeltaV1`): sent only to an app that declares
  /// the capability. Older hosts never send it.
  var patched: [RemoteRosterProjectPatch]? = nil
}

extension RemoteRosterDeltaPayload {
  /// Every project id this delta changes, removes or patches.
  var touchedProjectIds: Set<String> {
    Set((changed ?? []).map(\.projectId))
      .union(removed ?? [])
      .union((patched ?? []).map(\.projectId))
  }

  /// The chat rows this delta carries, as projects (whole changed projects,
  /// and each patched project with only its upserted chats). `projects` is the
  /// store after the delta was applied.
  func deliveredChatRows(in projects: [RemoteRosterProject]) -> [RemoteRosterProject] {
    var rows = changed ?? []
    for patch in patched ?? [] {
      guard var project = projects.first(where: { $0.projectId == patch.projectId }) else { continue }
      project.chats = patch.chats ?? []
      rows.append(project)
    }
    return rows
  }
}

/// Every roster project field except `chats`.
struct RemoteRosterProjectHead: Codable, Equatable {
  var projectId: String
  var rootPath: String?
  var displayName: String
  var iconDataUrl: String?
  var lastOpenedAt: String?
  var booted: Bool
  var runningCount: Int
  var attentionCount: Int
  var lanes: [RemoteRosterLane]
  var repoOriginUrl: String? = nil
  var accountProjectId: String? = nil
  var githubRepoId: Int? = nil
  var chatTotal: Int? = nil
}

/// A per-chat change to a project the app already holds. Apply the head, then
/// upsert `chats` by id, drop `removedChatIds`, then reorder by `order`.
struct RemoteRosterProjectPatch: Codable, Equatable {
  var projectId: String
  var head: RemoteRosterProjectHead?
  var chats: [RemoteRosterChat]?
  var removedChatIds: [String]?
  /// Every chat id in display order; absent when the order did not change.
  var order: [String]?
}

extension RemoteRosterProject {
  mutating func apply(head: RemoteRosterProjectHead) {
    rootPath = head.rootPath
    displayName = head.displayName
    iconDataUrl = head.iconDataUrl
    lastOpenedAt = head.lastOpenedAt
    booted = head.booted
    runningCount = head.runningCount
    attentionCount = head.attentionCount
    lanes = head.lanes
    repoOriginUrl = head.repoOriginUrl
    accountProjectId = head.accountProjectId
    githubRepoId = head.githubRepoId
    chatTotal = head.chatTotal
  }

  /// This project with `patch` applied, or nil when the patch is for another
  /// project.
  func applying(_ patch: RemoteRosterProjectPatch) -> RemoteRosterProject? {
    guard patch.projectId == projectId else { return nil }
    var next = self
    if let head = patch.head { next.apply(head: head) }
    var rows = next.chats
    if let upserts = patch.chats, !upserts.isEmpty {
      var indexById: [String: Int] = [:]
      for (index, chat) in rows.enumerated() { indexById[chat.id] = index }
      for chat in upserts {
        if let index = indexById[chat.id] {
          rows[index] = chat
        } else {
          indexById[chat.id] = rows.count
          rows.append(chat)
        }
      }
    }
    if let removed = patch.removedChatIds, !removed.isEmpty {
      let removedIds = Set(removed)
      rows.removeAll { removedIds.contains($0.id) }
    }
    if let order = patch.order {
      var byId: [String: RemoteRosterChat] = [:]
      for chat in rows { byId[chat.id] = chat }
      // The host's order is authoritative. An id this app does not hold is an
      // identity chat it filtered out, so it is skipped.
      rows = order.compactMap { byId[$0] }
    }
    next.chats = rows
    return next
  }
}

/// Result of applying a `roster_delta` against the current store. Kept as a pure
/// value (no SyncService dependency) so the resync-correctness logic is unit
/// testable — see `RosterDeltaTests`.
enum RosterDeltaOutcome: Equatable {
  /// Apply these projects and advance the watermark to `seq`.
  case applied(projects: [RemoteRosterProject], seq: Int)
  /// Duplicate / out-of-order replay — ignore.
  case dropped
  /// No baseline or a seq gap — must request a fresh snapshot before applying.
  case needsSnapshot
}

/// Project ids whose lightweight roster projection changed between two
/// snapshots. Used to invalidate an active Work surface without making
/// unrelated-project agent activity rebuild it.
func rosterChangedProjectIds(
  previous: [RemoteRosterProject],
  next: [RemoteRosterProject]
) -> Set<String> {
  var previousById: [String: RemoteRosterProject] = [:]
  var nextById: [String: RemoteRosterProject] = [:]
  for project in previous { previousById[project.projectId] = project }
  for project in next { nextById[project.projectId] = project }
  return Set(
    Set(previousById.keys).union(nextById.keys).filter {
      previousById[$0] != nextById[$0]
    }
  )
}

/// Pure delta-merge with the same sinceSeq discipline as chat_event: never apply
/// onto an unknown baseline or across a gap (request a snapshot instead), drop
/// duplicates, and upsert `changed` / drop `removed` only for `currentSeq + 1`.
func rosterApplyDelta(
  current: [RemoteRosterProject],
  currentSeq: Int?,
  delta: RemoteRosterDeltaPayload
) -> RosterDeltaOutcome {
  guard let currentSeq else { return .needsSnapshot }
  if delta.seq <= currentSeq { return .dropped }
  if delta.seq > currentSeq + 1 { return .needsSnapshot }
  var byId = [String: RemoteRosterProject]()
  for project in current {
    byId[project.projectId] = project.excludingIdentityChats()
  }
  for projectId in delta.removed ?? [] { byId.removeValue(forKey: projectId) }
  for project in delta.changed ?? [] {
    byId[project.projectId] = project.excludingIdentityChats()
  }
  for patch in delta.patched ?? [] {
    // A patch is relative to a project this app holds; without it the
    // baseline is unknown, so ask for a fresh snapshot.
    guard let patched = byId[patch.projectId]?.applying(patch) else { return .needsSnapshot }
    byId[patch.projectId] = patched.excludingIdentityChats()
  }
  return .applied(projects: Array(byId.values), seq: delta.seq)
}

// MARK: - Convenience

extension RemoteRosterChat {
  /// Identity sessions (currently the per-project CTO) have their own tab and
  /// attention endpoint. They are never ordinary Work or Hub rows.
  var isIdentityChat: Bool {
    guard let identityKey = identityKey?.trimmingCharacters(in: .whitespacesAndNewlines) else {
      return false
    }
    return !identityKey.isEmpty
  }

  /// Only explicit chat tool types stream the chat-event surface. An unknown or
  /// missing toolType must NOT read as a chat: routing a CLI (terminal) session
  /// through the chat transcript path yields a permanently blank screen (CLI
  /// sessions have no chat JSONL). The activation/terminal path handles both
  /// kinds, so it is the safe default.
  var isChatTool: Bool {
    let raw = toolType?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() ?? ""
    guard !raw.isEmpty else { return false }
    return raw == "cursor"
      || raw.hasSuffix("-chat")
      || raw == "chat"
  }

  /// Agent CLI tool types (desktop `isTrackedAgentCliToolType`).
  private static let agentCliToolTypes: Set<String> = [
    "claude", "codex", "cursor-cli", "droid", "opencode", "pi", "muse", "qwen", "kimi",
    "grok", "copilot", "devin", "claude-orchestrated", "codex-orchestrated", "opencode-orchestrated",
  ]

  /// Whether this row should drive an attention bubble on the hub. Chat rows
  /// (and shells attached to a chat) count — attention feeds the hub's
  /// attention-first project sort, and a standalone CLI session that exited
  /// non-zero long ago must not pin its project to the top forever (CLI rows
  /// have no mobile archive/clear affordance). A running agent CLI that waits
  /// on the person (no exit code yet) counts like a chat: that hand is current.
  /// Mirrors the host rosterBuilder.
  var needsAttention: Bool {
    guard awaitingInput == true || status == .awaiting || status == .failed else { return false }
    if isChatTool { return true }
    let parentId = chatSessionId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !parentId.isEmpty && parentId != id { return true }
    let raw = toolType?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    return status == .awaiting && exitCode == nil && Self.agentCliToolTypes.contains(raw)
  }

  var isRunning: Bool {
    status == .running || status == .awaiting
  }

  /// Host `runningCount` rule: live running, not snoozed. Awaiting is
  /// attention (`needsAttention`), not a working tally. A snoozed running
  /// chat is idle on every other Activity surface.
  var countsTowardRunning: Bool {
    status == .running
      && !isSessionSnoozed(SessionSnoozeState(snoozedUntil: snoozedUntil, snoozedAt: snoozedAt))
  }

  /// Snooze is a visibility overlay and does not bump `lastActivityAt`, so the
  /// overlay merge must copy it from local even when remote looks fresher.
  /// A local row with no snooze or wake fields is not an unsnooze: applying
  /// those nils would erase a remote snooze and revive the chat as working.
  mutating func applyLocalSnoozeOverlay(_ local: RemoteRosterChat) {
    let localHasOverlay = local.snoozedUntil != nil
      || local.snoozedAt != nil
      || local.wokeAt != nil
      || local.wokeReason != nil
    guard localHasOverlay else { return }
    snoozedUntil = local.snoozedUntil
    snoozedAt = local.snoozedAt
    wokeAt = local.wokeAt
    wokeReason = local.wokeReason
  }

  /// Provider key for the glyph: prefer the sidecar provider, else derive from
  /// the tool type (e.g. `claude-chat` → `claude`).
  var providerKey: String? {
    if let provider, !provider.isEmpty { return provider }
    guard let toolType, !toolType.isEmpty else { return nil }
    if toolType.hasSuffix("-chat") { return String(toolType.dropLast("-chat".count)) }
    return toolType
  }

  /// Normalized status string consumed by `workChatStatusTint` / `workChatStatusIcon`.
  var normalizedStatusString: String {
    if awaitingInput == true || status == .awaiting { return "awaiting-input" }
    switch status {
    case .running: return "active"
    case .idle: return "idle"
    case .ended: return "ended"
    case .failed: return "ended"
    case .awaiting: return "awaiting-input"
    }
  }
}

extension RemoteRosterProject {
  /// Remove identity rows from any roster boundary and repair the derived
  /// counts that older hosts may have computed before filtering them.
  func excludingIdentityChats() -> RemoteRosterProject {
    var identitySessionIds = Set(chats.filter(\.isIdentityChat).map(\.id))
    var identityDescendantAdded = true
    while identityDescendantAdded {
      identityDescendantAdded = false
      for chat in chats {
        guard let parentId = chat.chatSessionId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !parentId.isEmpty,
              identitySessionIds.contains(parentId) else { continue }
        if identitySessionIds.insert(chat.id).inserted {
          identityDescendantAdded = true
        }
      }
    }
    let filteredChats = chats.filter { chat in
      !identitySessionIds.contains(chat.id)
    }
    guard filteredChats.count != chats.count else { return self }

    var sanitized = self
    sanitized.chats = filteredChats
    sanitized.runningCount = filteredChats.filter(\.countsTowardRunning).count
    sanitized.attentionCount = filteredChats.filter(\.needsAttention).count
    return sanitized
  }

  /// Chats for one lane, freshest first. Archived rows are filtered out for the
  /// hub's at-a-glance view.
  func chats(forLaneId laneId: String) -> [RemoteRosterChat] {
    chats
      .filter { $0.laneId == laneId && $0.archived != true && !$0.isIdentityChat }
      .sorted { ($0.lastActivityAt ?? "") > ($1.lastActivityAt ?? "") }
  }

  /// Lanes that actually have at least one non-archived chat, preserving the
  /// brain-provided order (primary lane first).
  var lanesWithChats: [RemoteRosterLane] {
    lanes.filter { lane in
      chats.contains { $0.laneId == lane.id && $0.archived != true && !$0.isIdentityChat }
    }
  }
}

// MARK: - Conversions to existing Work types
//
// Lets the hub reuse the Work tab's lane picker + session rows without a
// bespoke renderer. These are display-only synthesizations — the real synced
// LaneSummary / session is used once the user opens the project or chat.

extension RemoteRosterLane {
  func asLaneSummary() -> LaneSummary {
    LaneSummary(
      id: id,
      name: name,
      description: nil,
      laneType: laneType ?? "primary",
      baseRef: "",
      branchRef: branchRef ?? "",
      worktreePath: "",
      attachedRootPath: nil,
      isEditProtected: false,
      status: LaneStatus(dirty: false, ahead: 0, behind: 0, remoteBehind: 0, rebaseInProgress: false),
      color: color,
      icon: icon.flatMap(LaneIcon.init(rawValue:)),
      emoji: emoji,
      tags: [],
      folder: nil,
      linearIssue: nil,
      linearIssueLinks: nil,
      createdAt: "",
      archivedAt: nil,
      devicesOpen: nil
    )
  }
}

extension RemoteRosterChat {
  /// (session.status, session.runtimeState) pair that drives the Work row's
  /// status dot via `rawWorkChatSessionStatus`.
  private var sessionStatusStrings: (status: String, runtimeState: String) {
    // A shell or CLI row keeps the "running" status for as long as its terminal
    // is open, as on its own machine; only a chat rests with an "idle" status.
    // Without this, an open shell at its prompt reads as ended.
    let terminalRow = !isWorkChatToolType(toolType)
    switch status {
    case .running: return ("running", "running")
    case .awaiting: return terminalRow ? ("running", "waiting-input") : ("awaiting-input", "running")
    case .idle: return terminalRow ? ("running", "idle") : ("idle", "idle")
    case .ended: return ("completed", "exited")
    case .failed: return ("failed", "failed")
    }
  }

  func asTerminalSessionSummary(laneName: String) -> TerminalSessionSummary {
    let strings = sessionStatusStrings
    let lifecycleTimestamp = lifecycleFreshness?.timestamp ?? ""
    var session = TerminalSessionSummary(
      id: id,
      laneId: laneId,
      laneName: laneName,
      ptyId: nil,
      tracked: false,
      pinned: pinned ?? false,
      manuallyNamed: nil,
      goal: nil,
      toolType: toolType,
      title: (title?.isEmpty == false ? title! : "Untitled chat"),
      // "disposed" is the Stopped phase (`workCanonicalSessionState`).
      status: stoppedForRest == true ? "disposed" : strings.status,
      startedAt: lifecycleTimestamp,
      endedAt: status == .ended || stoppedForRest == true ? lifecycleTimestamp : nil,
      lastActivityAt: lifecycleTimestamp.isEmpty ? nil : lifecycleTimestamp,
      archivedAt: archived == true ? lifecycleTimestamp : nil,
      settledAt: settledAt,
      statusNote: statusNote,
      activityStatus: activityStatus,
      activityStatusChangedAt: activityStatusChangedAt,
      attentionRequestedAt: attentionRequestedAt,
      attentionMessage: attentionMessage,
      lastTurnFailedAt: lastTurnFailedAt,
      settleOverride: settleOverride,
      snoozedUntil: snoozedUntil,
      snoozedAt: snoozedAt,
      wokeAt: wokeAt,
      wokeReason: wokeReason,
      exitCode: exitCode,
      transcriptPath: "",
      headShaStart: nil,
      headShaEnd: nil,
      lastOutputPreview: preview,
      summary: nil,
      runtimeState: strings.runtimeState,
      resumeCommand: nil,
      resumeMetadata: nil,
      chatIdleSinceAt: nil,
      chatSessionId: chatSessionId,
      pendingInputItemId: nil,
      sideChatSessionId: nonEmptyRosterValue(sideChatSessionId)
    )
    session.spawnKind = spawnKind
    session.orchestrationParentSessionId = orchestrationParentSessionId
    // The row's tool marks and their VoiceOver names: another computer's rows
    // are built only from here.
    session.toolUse = toolUse?.uses
    session.currentTurnStartedAt = currentTurnStartedAt
    // The roster says "waiting on you" without the pending item the owning
    // machine holds. The provider asked, so the row reads Needs you here as it
    // does on that machine, not as a quiet chat.
    if status == .awaiting, attentionRequestedAt == nil {
      session.attentionSource = "provider_structured"
    }
    return session
  }
}

extension RemoteRosterChat {
  /// The provider and model this roster row already carries, as a stand-in
  /// chat summary. A chat on another machine has no summary on this phone
  /// until its own machine answers `chat.getSummary`; this keeps the composer's
  /// model pill and provider colour on screen meanwhile (and when that machine
  /// cannot answer). Its access mode is unknown, so it is marked
  /// `rosterDerived` and the composer shows no mode for it. A row without
  /// a provider falls back to its tool type's family, and a row without a
  /// model shows the provider with a generic "Model" label. Nil only for a row
  /// that names no provider at all.
  var rosterChatSummary: AgentChatSessionSummary? {
    guard let provider = nonEmptyTrimmed(provider) ?? workChatProviderFamilyFromToolType(toolType) else { return nil }
    let model = nonEmptyTrimmed(model) ?? ""
    let at = lastActivityAt ?? lifecycleUpdatedAt ?? ""
    let summaryStatus: String
    switch status {
    case .running, .awaiting: summaryStatus = "active"
    case .idle: summaryStatus = "idle"
    case .ended, .failed: summaryStatus = "ended"
    }
    var payload: [String: Any] = [
      "sessionId": id,
      "laneId": laneId,
      "provider": provider,
      "model": model,
      "status": summaryStatus,
      "startedAt": at,
      "lastActivityAt": at,
    ]
    if let title = nonEmptyTrimmed(title) { payload["title"] = title }
    if let preview = nonEmptyTrimmed(preview) { payload["lastOutputPreview"] = preview }
    if let identityKey { payload["identityKey"] = identityKey }
    if let sideChatSessionId = nonEmptyRosterValue(sideChatSessionId) { payload["sideChatSessionId"] = sideChatSessionId }
    if let spawnKind = spawnKind?.wireValue { payload["spawnKind"] = spawnKind }
    if let parentId = nonEmptyTrimmed(orchestrationParentSessionId) {
      payload["orchestrationParentSessionId"] = parentId
    }
    // A resting ADE Cloud chat's saved settings: its own thinking level and
    // Fast, not the defaults. Only the keys the summary reads as text or a
    // flag, so an unknown or mistyped value never fails the decode.
    for (key, value) in savedSettings ?? [:] where rosterSavedSettingKeys.contains(key) {
      switch value {
      case .string(let text): payload[key] = text
      case .bool(let flag) where key == "fastMode": payload[key] = flag
      case .null: payload[key] = NSNull()
      default: continue
      }
    }
    if let modelId = payload["modelId"] as? String, !modelId.isEmpty, model.isEmpty { payload["model"] = modelId }
    return rosterDerivedChatSummary(payload)
  }
}

/// The saved-row settings a stand-in summary takes: the keys of
/// `CLOUD_CHAT_ROW_TEXT_SETTINGS` (account-directory `contract.ts`, same
/// order) plus `fastMode`, the only flag. Left out: `acpPermissionMode`,
/// `cursorCloudServiceTier` and `fastTier`, which this summary has no field
/// for. Each kept key is a `String?` or `Bool?` on `AgentChatSessionSummary`.
private let rosterSavedSettingKeys: Set<String> = [
  "modelId", "presetId", "reasoningEffort", "fastMode", "executionMode", "interactionMode", "permissionMode",
  "claudePermissionMode", "codexApprovalPolicy", "codexSandbox", "codexConfigSource", "opencodePermissionMode",
  "droidPermissionMode", "copilotPermissionMode", "copilotContextTier", "copilotAutoTier", "musePermissionMode",
  "cursorModeId",
]

/// A chat summary built from what this phone already knows (a roster row, or a
/// side chat's main chat), marked `rosterDerived` so the composer claims no
/// access mode for it. Nil when the payload lacks a required field.
func rosterDerivedChatSummary(_ payload: [String: Any]) -> AgentChatSessionSummary? {
  guard let data = try? JSONSerialization.data(withJSONObject: payload),
        var summary = try? JSONDecoder().decode(AgentChatSessionSummary.self, from: data)
  else { return nil }
  summary.rosterDerived = true
  return summary
}

extension RemoteRosterLane {
  /// The name every screen shows; the primary lane reads "Main checkout".
  var displayName: String {
    laneType == "primary" ? "Main checkout" : name
  }
}

/// `RemoteRosterChat.toolUse`, decoded leniently: a list this build cannot
/// read is nil, never a failed roster row.
struct RosterSessionToolUse: Codable, Equatable {
  var uses: [SessionToolUse]?

  init(uses: [SessionToolUse]?) { self.uses = uses }

  init(from decoder: Decoder) throws {
    uses = try? decoder.singleValueContainer().decode([SessionToolUse].self)
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(uses ?? [])
  }
}
