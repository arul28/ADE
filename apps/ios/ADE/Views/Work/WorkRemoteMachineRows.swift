import Foundation

// The Work tab's cross-machine rows: the
// focused project plus the SAME repository's chats on every other paired
// machine, the way the desktop Work board unions machines
// (`crossMachineLanes.ts`). Checkouts match by `fleetProjectsMatch`, the
// same rule as the Hub.

/// One other machine's checkout of the focused repository, as its roster
/// reports it.
struct WorkRemoteMachineRepo: Equatable {
  let machineKey: String
  let machineName: String
  let projectId: String
  let rootPath: String?
  let lanes: [RemoteRosterLane]
  let chats: [RemoteRosterChat]

  /// The project id a command for this checkout carries: routed to its machine.
  var markedProjectId: String {
    syncFleetMarkedProjectId(machineKey: machineKey, projectId: projectId)
  }
}

/// `owner/name`, lowercased, from a git origin URL in any common form:
/// `https://github.com/Owner/Repo.git`, `git@github.com:Owner/Repo.git`,
/// `ssh://git@host/owner/repo`. Nil when the URL has no owner and name.
func workRepoIdentity(originUrl: String?) -> String? {
  guard var value = originUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
    return nil
  }
  if value.hasSuffix("/") { value.removeLast() }
  if value.lowercased().hasSuffix(".git") { value.removeLast(4) }
  // scp-like `user@host:owner/repo`
  if !value.contains("://"), let colon = value.firstIndex(of: ":") {
    value = String(value[value.index(after: colon)...])
  } else if let schemeEnd = value.range(of: "://") {
    let rest = value[schemeEnd.upperBound...]
    guard let slash = rest.firstIndex(of: "/") else { return nil }
    value = String(rest[rest.index(after: slash)...])
  }
  let parts = value.split(separator: "/").map(String.init).filter { !$0.isEmpty }
  guard parts.count >= 2 else { return nil }
  return "\(parts[parts.count - 2])/\(parts[parts.count - 1])".lowercased()
}

func workRepoIdentity(owner: String?, name: String?) -> String? {
  guard let owner = owner?.trimmingCharacters(in: .whitespacesAndNewlines), !owner.isEmpty,
        let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty
  else { return nil }
  return "\(owner)/\(name)".lowercased()
}

/// Whether two checkouts on different machines are the same project. Known
/// origins decide. The folder name decides only when one side has no origin
/// (hosts before the fleet release send none), so two different repositories
/// that share a folder name never merge.
func fleetProjectsMatch(
  identity lhsIdentity: String?,
  folder lhsFolder: String?,
  otherIdentity rhsIdentity: String?,
  otherFolder rhsFolder: String?
) -> Bool {
  if let lhsIdentity, let rhsIdentity { return lhsIdentity == rhsIdentity }
  guard let lhsFolder, let rhsFolder else { return false }
  return lhsFolder == rhsFolder
}

/// Lane ids of another machine live in the list under a namespaced id, so a
/// lane never merges with a focused-machine lane (or another machine's).
func workRemoteLaneId(machineKey: String, laneId: String) -> String {
  "\(workRemoteLaneIdPrefix)\(machineKey)|\(laneId)"
}

private let workRemoteLaneIdPrefix = "fleet|"

/// Whether a lane id is another machine's namespaced lane id.
func isWorkRemoteLaneId(_ laneId: String) -> Bool {
  laneId.hasPrefix(workRemoteLaneIdPrefix)
}

/// The machine and the plain lane id of a namespaced lane id, or nil for a
/// focused-machine lane id.
func workParseRemoteLaneId(_ laneId: String) -> (machineKey: String, laneId: String)? {
  guard laneId.hasPrefix(workRemoteLaneIdPrefix) else { return nil }
  let rest = laneId.dropFirst(workRemoteLaneIdPrefix.count)
  guard let bar = rest.firstIndex(of: "|") else { return nil }
  let machineKey = String(rest[..<bar])
  let plain = String(rest[rest.index(after: bar)...])
  guard !machineKey.isEmpty, !plain.isEmpty else { return nil }
  return (machineKey, plain)
}

/// The machine name of another machine's namespaced lane id, for a picker
/// entry ("main — Studio"). Nil for a focused-machine lane or an unknown
/// machine.
func workRemoteLaneMachineName(_ laneId: String, options: [WorkMachineFilterOption]) -> String? {
  guard let machineKey = workParseRemoteLaneId(laneId)?.machineKey else { return nil }
  return options.first { $0.id == machineKey || $0.machineKeys.contains(machineKey) }?.name
}

/// The computer a Work row's session runs on, for the row's long-press menu.
/// Rows never name it; the menu, the chat header and the prompt box do.
func workSessionMachineName(laneId: String, options: [WorkMachineFilterOption]) -> String? {
  if let remote = workRemoteLaneMachineName(laneId, options: options) { return remote }
  guard workParseRemoteLaneId(laneId) == nil else { return nil }
  return options.first { $0.id == workPrimaryMachineFilterId || $0.machineKeys.contains(workPrimaryMachineFilterId) }?.name
}

/// The Work row of a chat on another machine: its lane's own name, as desktop
/// shows it (a machine name is not part of a title; the chat header and the
/// Machine filter say where it is), under that machine's lane id, so opening
/// it routes to that machine.
func workRemoteChatRow(
  _ chat: RemoteRosterChat,
  in repo: WorkRemoteMachineRepo,
  laneById: [String: RemoteRosterLane]? = nil
) -> TerminalSessionSummary {
  let laneName = (laneById?[chat.laneId] ?? repo.lanes.first { $0.id == chat.laneId })?.name ?? "Lane"
  var session = chat.asTerminalSessionSummary(laneName: laneName)
  session.laneId = workRemoteLaneId(machineKey: repo.machineKey, laneId: chat.laneId)
  return session
}

/// The other machines' checkouts of the repository `identity`, one per machine.
///
/// A machine can register the same repository more than once (a second clone,
/// a sandbox copy). Matching by origin alone took every one of them, so another
/// checkout's chats landed in this Work list under the same machine name. Each
/// machine contributes the ONE checkout desktop routes to for this repository
/// (`pickLiveCheckout` in `apps/desktop/src/shared/crossMachineHandoff.ts`):
/// the most recently opened, roster order on a tie. The roster already leaves
/// out projects ADE registered on its own (`catalogVisibility == "system"`), so
/// that part of desktop's rule is applied on the host. The Hub still lists
/// every project separately.
/// `account` names the folders the account knows as copies of the project:
/// they match even when the computer still names the repository by an old
/// GitHub address. An account copy wins over a folder that matches only by
/// address, and the account's main copy wins over the others, because new
/// lanes go there (Location shows it as "Used for new lanes"). An address
/// match on another GitHub host does not count for an account project.
func workRemoteMachineRepos(
  machines: [MachineFleet.Machine],
  identity: String?,
  folderKey: String? = nil,
  account: WorkAccountCopies? = nil
) -> [WorkRemoteMachineRepo] {
  guard identity != nil || folderKey != nil || account != nil else { return [] }
  var repos: [WorkRemoteMachineRepo] = []
  for machine in machines {
    let copies = account?.onMachine(machine.machineKey) ?? (ids: [], main: nil)
    let matches = machine.projects.filter { project in
      if copies.ids.contains(project.projectId) { return true }
      let otherIdentity = workRepoIdentity(originUrl: project.repoOriginUrl)
      if let account, let otherIdentity {
        if workRepoHost(originUrl: project.repoOriginUrl) != account.host { return false }
        if account.identities.contains(otherIdentity) { return true }
      }
      return fleetProjectsMatch(
        identity: identity,
        folder: folderKey,
        otherIdentity: otherIdentity,
        otherFolder: hubProjectFolderKey(project.rootPath, displayName: project.displayName)
      )
    }
    let accountMatches = matches.filter { copies.ids.contains($0.projectId) }
    let mainCopy = copies.main.flatMap { main in accountMatches.first { $0.projectId == main } }
    guard let project = mainCopy ?? workPickLiveCheckout(accountMatches.isEmpty ? matches : accountMatches) else { continue }
    repos.append(WorkRemoteMachineRepo(
      machineKey: machine.machineKey,
      machineName: machine.name,
      projectId: project.projectId,
      rootPath: project.rootPath,
      lanes: project.lanes,
      chats: project.chats.filter { $0.archived != true && !$0.isIdentityChat }
    ))
  }
  return repos
}

/// The account project of the focused folder, for `workRemoteMachineRepos`.
struct WorkAccountCopies {
  /// The project's GitHub host (`github.com`, or a GitHub Enterprise host).
  let host: String
  /// Every `owner/name` (lowercased) this repository answers to across renames.
  let identities: Set<String>
  /// Fleet key -> the registry ids of the account's copies on that computer,
  /// and the main one.
  let onMachine: (String) -> (ids: Set<String>, main: String?)

  init(
    host: String,
    identities: Set<String> = [],
    onMachine: @escaping (String) -> (ids: Set<String>, main: String?)
  ) {
    self.host = host
    self.identities = identities
    self.onMachine = onMachine
  }
}

/// Desktop `pickLiveCheckout` over what the roster carries: the most recently
/// opened checkout wins; on a tie the earlier roster entry stays.
/// Desktop's first rule (a checkout present on disk beats a missing one) is not
/// applied: the roster carries no `exists` field.
private func workPickLiveCheckout(_ projects: [RemoteRosterProject]) -> RemoteRosterProject? {
  var best: RemoteRosterProject?
  var bestOpened = Date.distantPast
  for project in projects {
    let opened = workParsedDate(project.lastOpenedAt) ?? .distantPast
    if best == nil || opened > bestOpened {
      best = project
      bestOpened = opened
    }
  }
  return best
}

struct WorkRemoteMachineMerge {
  var sessions: [TerminalSessionSummary]
  var lanes: [LaneSummary]
  /// Session id -> where the session lives, for routing and navigation.
  var remoteChats: [String: SyncRemoteMachineChat]
}

/// Add the other machines' sessions and lanes to the focused project's rows:
/// chats, CLI sessions and shells. The Work filters then decide which rows
/// show, by the same rules as focused-machine rows.
///
/// Who owns a session decides which row shows. A session the focused
/// machine's live roster lists (by id, or by one of its lanes) is the focused
/// machine's: its row wins, as in the desktop union. Any other row in
/// `sessions` is a copy the phone keeps from another computer, for example
/// from an earlier primary. While that computer is live, its own roster row
/// replaces the copy, and a copy its roster no longer lists is dropped. While
/// it is not live (its reconnect window), the copy stays as the fallback.
/// `focused` is nil while the focused roster has not loaded: then no copy is
/// dropped, and only an id that a live remote roster lists is replaced.
func workMergeRemoteMachineRows(
  sessions: [TerminalSessionSummary],
  lanes: [LaneSummary],
  remote: [WorkRemoteMachineRepo],
  focused: RemoteRosterProject? = nil
) -> WorkRemoteMachineMerge {
  guard !remote.isEmpty else {
    return WorkRemoteMachineMerge(sessions: sessions, lanes: lanes, remoteChats: [:])
  }
  let focusedSessionIds = Set(focused?.chats.map(\.id) ?? [])
  let focusedLaneIds = Set(focused?.lanes.map(\.id) ?? [])
  func ownedByFocused(_ session: TerminalSessionSummary) -> Bool {
    focusedSessionIds.contains(session.id) || focusedLaneIds.contains(session.laneId)
  }
  // Raw lane id -> the live computer whose roster lists that lane.
  var remoteLaneOwner: [String: Int] = [:]
  for (index, repo) in remote.enumerated() {
    for lane in repo.lanes where remoteLaneOwner[lane.id] == nil { remoteLaneOwner[lane.id] = index }
  }
  let remoteSessionIds = Set(remote.flatMap { $0.chats.map(\.id) })
  var mergedSessions = sessions.filter { session in
    if ownedByFocused(session) { return true }
    // Replaced below by its owner's live roster row.
    if remoteSessionIds.contains(session.id) { return false }
    // A copy from a live computer whose roster no longer lists it.
    if focused != nil, remoteLaneOwner[session.laneId] != nil { return false }
    return true
  }
  var seenSessionIds = Set(mergedSessions.map(\.id))
  // A lane copy of a live computer: that computer's roster lanes list it
  // (namespaced below) when one of its rows uses it.
  var mergedLanes = focused == nil ? lanes : lanes.filter { lane in
    focusedLaneIds.contains(lane.id) || remoteLaneOwner[lane.id] == nil
  }
  var seenLaneIds = Set(lanes.map(\.id))
  var remoteChats: [String: SyncRemoteMachineChat] = [:]
  for repo in remote {
    let laneById = Dictionary(repo.lanes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var usedLaneIds: [String] = []
    var usedLaneIdSet = Set<String>()
    for chat in repo.chats {
      guard seenSessionIds.insert(chat.id).inserted else { continue }
      mergedSessions.append(workRemoteChatRow(chat, in: repo, laneById: laneById))
      if usedLaneIdSet.insert(chat.laneId).inserted { usedLaneIds.append(chat.laneId) }
      remoteChats[chat.id] = SyncRemoteMachineChat(
        machineKey: repo.machineKey,
        projectId: repo.projectId,
        rootPath: repo.rootPath ?? ""
      )
    }
    for laneId in usedLaneIds {
      let namespaced = workRemoteLaneId(machineKey: repo.machineKey, laneId: laneId)
      guard seenLaneIds.insert(namespaced).inserted else { continue }
      var summary = (laneById[laneId] ?? RemoteRosterLane(id: laneId, name: "Lane", color: nil, icon: nil, laneType: nil, branchRef: nil)).asLaneSummary()
      summary.id = namespaced
      // Never the focused project's primary lane.
      if summary.laneType == "primary" { summary.laneType = "worktree" }
      mergedLanes.append(summary)
    }
  }
  return WorkRemoteMachineMerge(sessions: mergedSessions, lanes: mergedLanes, remoteChats: remoteChats)
}

// MARK: - Machine filter

/// The Machine filter's id for the focused machine. Other machines use their
/// fleet `machineKey`.
let workPrimaryMachineFilterId = "primary"

/// One choice in the Work filter panel's Machine row.
struct WorkMachineFilterOption: Identifiable, Equatable {
  let id: String
  let name: String
  let isLive: Bool
  /// The machines the choice stands for, beyond `id`: the one "ADE Cloud"
  /// choice (`ADECloudMachine.id`) stands for every ADE Cloud computer.
  var machineKeys: Set<String> = []
}

/// The focused machine first, then every other machine with a checkout of the
/// focused repository: live ones before the ones that are not connected.
func workMachineFilterOptions(
  primaryName: String,
  primaryIsLive: Bool,
  remote: [WorkRemoteMachineRepo],
  isLive: (String) -> Bool,
  /// Whether a machine is an ADE Cloud computer (`SyncService.isCloudFleetKey`).
  isCloud: (String) -> Bool = { _ in false },
  /// True when the focused machine itself is a DAEX Cloud computer: fold it
  /// into the single "DAEX Cloud" choice so DAEX Cloud never shows twice.
  primaryIsCloud: Bool = false,
  /// False in account-only project scope (no own computer's copy).
  includePrimary: Bool = true
) -> [WorkMachineFilterOption] {
  var seen: Set<String> = [workPrimaryMachineFilterId]
  var others: [WorkMachineFilterOption] = []
  // ADE Cloud is one machine to the person: every cloud lane's computer is the
  // one "ADE Cloud" choice (the Lane filter tells its lanes apart). It is never
  // listed as offline: a sleeping computer wakes on a send.
  var cloudKeys: Set<String> = []
  if includePrimary && primaryIsCloud {
    cloudKeys.insert(workPrimaryMachineFilterId)
  }
  for repo in remote where seen.insert(repo.machineKey).inserted {
    if isCloud(repo.machineKey) {
      cloudKeys.insert(repo.machineKey)
      continue
    }
    others.append(WorkMachineFilterOption(id: repo.machineKey, name: repo.machineName, isLive: isLive(repo.machineKey)))
  }
  if !cloudKeys.isEmpty {
    others.append(WorkMachineFilterOption(id: ADECloudMachine.id, name: ADECloudMachine.name, isLive: true, machineKeys: cloudKeys))
  }
  others.sort { lhs, rhs in
    if lhs.isLive != rhs.isLive { return lhs.isLive }
    return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
  }
  if includePrimary && !primaryIsCloud {
    return [WorkMachineFilterOption(id: workPrimaryMachineFilterId, name: primaryName, isLive: primaryIsLive)] + others
  }
  return others
}

/// The Machine filter id of the machine that owns a row in the merged list.
/// Another machine's rows carry a namespaced lane id; every other row is the
/// focused machine's.
func workMachineFilterId(laneId: String) -> String {
  workParseRemoteLaneId(laneId)?.machineKey ?? workPrimaryMachineFilterId
}

/// Maps saved individual DAEX Cloud computer keys (from before cloud computers
/// folded into one choice) to their folded option id (`ADECloudMachine.id`) so
/// saved filters never show a cloud computer as "Unavailable machine" or miss
/// sibling cloud lanes. Unknown non-cloud keys stay unchanged.
func workNormalizeMachineFilter(_ ids: Set<String>, options: [WorkMachineFilterOption]) -> Set<String> {
  var normalized: Set<String> = []
  for id in ids {
    if let owner = options.first(where: { $0.machineKeys.contains(id) }) {
      normalized.insert(owner.id)
    } else {
      normalized.insert(id)
    }
  }
  return normalized
}

/// The machine ids a Machine filter selection matches: a choice that stands
/// for several machines (the one "ADE Cloud") matches each of them.
func workExpandMachineFilter(_ ids: Set<String>, options: [WorkMachineFilterOption]) -> Set<String> {
  let normalized = workNormalizeMachineFilter(ids, options: options)
  var expanded = normalized
  for option in options where normalized.contains(option.id) {
    expanded.formUnion(option.machineKeys)
  }
  return expanded
}

/// Newline-separated, because a fleet machine key is not guaranteed free of
/// commas.
func workParseMachineFilter(_ raw: String) -> Set<String> {
  Set(raw.split(separator: "\n").map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
}

func workSerializeMachineFilter(_ ids: Set<String>) -> String {
  ids.sorted().joined(separator: "\n")
}

/// Whether a merged row is another machine's CLI or shell session. Its
/// terminal streams over that machine's light link when the link can stream
/// terminals. Otherwise the row opens after its machine becomes the focused one.
func workIsRemoteMachineTerminalRow(_ session: TerminalSessionSummary) -> Bool {
  isWorkRemoteLaneId(session.laneId) && !isChatSession(session)
}

/// A CLI or shell session of another machine that streams over that machine's
/// light link. The phone's focused machine and project stay as they are.
struct WorkRemoteTerminalContext: Hashable {
  let machineKey: String
  /// The session's project, as that machine names it.
  let projectId: String
  let rootPath: String
  let session: TerminalSessionSummary

  func hash(into hasher: inout Hasher) {
    hasher.combine(machineKey)
    hasher.combine(projectId)
    hasher.combine(session.id)
  }
}

/// The light-link context of another machine's CLI or shell session. Nil when
/// the terminal needs that machine focused: its link is down, its ADE is
/// older, or its roster does not list the session in an open project.
@MainActor
func workRemoteTerminalContext(
  session: TerminalSessionSummary,
  machineKey: String,
  fleet: MachineFleet?
) -> WorkRemoteTerminalContext? {
  guard let fleet,
        let connection = fleet.connection(for: machineKey),
        connection.canStreamTerminals,
        let machine = fleet.machine(for: machineKey)
  else { return nil }
  // The roster row names the project. Never guess another project.
  guard let project = machine.projects.first(where: { project in
    project.chats.contains { $0.id == session.id }
  }), project.booted else { return nil }
  return WorkRemoteTerminalContext(
    machineKey: machineKey,
    projectId: project.projectId,
    rootPath: project.rootPath ?? "",
    session: session
  )
}

/// The roster row of a chat that lives on another machine's checkout.
func workRemoteMachineRosterChat(sessionId: String, in repos: [WorkRemoteMachineRepo]) -> RemoteRosterChat? {
  for repo in repos {
    if let chat = repo.chats.first(where: { $0.id == sessionId }) { return chat }
  }
  return nil
}
