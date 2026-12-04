import Foundation
import OSLog

// Lanes of the focused repository on the other paired machines, the way the
// desktop shows every machine in every tab (`laneMachineRouting.ts`).
//
// A lane owns its machine. On the phone a lane of another machine keeps a
// namespaced id (`workRemoteLaneId`: `fleet|<machineKey>|<laneId>`) in every
// screen, and every command that names it goes to that machine:
// `routeOrStripFleetTarget` takes the tag off the args, sends the command to
// the lane's machine in the project that machine holds, and tags the lane ids
// of the reply again (`syncTagRemoteLaneIds`). A command for such a lane is
// never queued and never falls through to the focused machine: the same lane
// id can name a different lane there.
//
// Lanes of other machines live in memory only. `ade.db` replicates the focused
// machine's project and has no machine column.

/// A command whose args name lanes of one other machine.
struct SyncRemoteLaneTarget {
  let machineKey: String
  /// The args with the machine tag taken off every lane id.
  let args: [String: Any]
}

/// Keys whose values are lane ids, in command args and in host replies.
private let syncLaneIdKeys: Set<String> = [
  "laneId", "baseLaneId", "sourceLaneId", "targetLaneId",
]
private let syncLaneIdListKeys: Set<String> = ["laneIds"]

/// The machine a command's lane ids name, with the tags taken off. Nil when no
/// arg is a namespaced lane id. Throws when the args name lanes of two
/// machines: no host can serve that.
func syncRemoteLaneTarget(args: [String: Any]) throws -> SyncRemoteLaneTarget? {
  var machineKey: String?
  var replacements: [String: Any] = [:]
  func take(_ value: String) throws -> String {
    guard let parsed = workParseRemoteLaneId(value) else { return value }
    if let machineKey, machineKey != parsed.machineKey {
      throw NSError(domain: "ADE", code: 26, userInfo: [NSLocalizedDescriptionKey: "These lanes are on different machines."])
    }
    machineKey = parsed.machineKey
    return parsed.laneId
  }
  // Looks up the few lane-id keys, never walks the args: every command passes
  // through here on the main thread, and a command can carry a whole file or
  // a long list. Walking and copying those held the main thread for seconds
  // (ADE-IOS-2C). The args are copied only when a lane id loses its tag.
  for key in syncLaneIdKeys {
    if let text = args[key] as? String {
      let plain = try take(text)
      if plain != text { replacements[key] = plain }
    }
  }
  for key in syncLaneIdListKeys {
    if let list = args[key] as? [String] {
      let plain = try list.map(take)
      if plain != list { replacements[key] = plain }
    }
  }
  guard let machineKey else { return nil }
  var stripped = args
  for (key, value) in replacements { stripped[key] = value }
  return SyncRemoteLaneTarget(machineKey: machineKey, args: stripped)
}

/// A host reply with every lane id of `machineKey` namespaced: the lane-id
/// keys everywhere, and the `id` of every lane object (one that has both
/// `laneType` and `worktreePath`). Already namespaced ids stay as they are.
func syncTagRemoteLaneIds(in value: Any, machineKey: String) -> Any {
  func tag(_ id: String) -> String {
    guard !id.isEmpty, workParseRemoteLaneId(id) == nil else { return id }
    return workRemoteLaneId(machineKey: machineKey, laneId: id)
  }
  if let list = value as? [Any] {
    return list.map { syncTagRemoteLaneIds(in: $0, machineKey: machineKey) }
  }
  guard var object = value as? [String: Any] else { return value }
  let isLane = object["laneType"] != nil && object["worktreePath"] != nil
  for (key, child) in object {
    if syncLaneIdKeys.contains(key), let text = child as? String {
      object[key] = tag(text)
    } else if syncLaneIdListKeys.contains(key), let list = child as? [String] {
      object[key] = list.map(tag)
    } else if isLane, key == "id", let text = child as? String {
      object[key] = tag(text)
    } else if child is [Any] || child is [String: Any] {
      object[key] = syncTagRemoteLaneIds(in: child, machineKey: machineKey)
    }
  }
  return object
}

/// A lane row built from roster data only (a machine that is not live, or a
/// reply with no snapshots): no sessions are known.
let syncRemoteLaneEmptyRuntime = LaneRuntimeSummary(
  bucket: "none", runningCount: 0, awaitingInputCount: 0, endedCount: 0, sessionCount: 0
)

/// Account computers the open project already tried to pair this app run.
@MainActor private var syncAutoPairedAccountMachines = Set<String>()
/// A computer whose pairing failed: the heartbeat (epoch ms) the account
/// showed then, and how many times in a row it failed. It is tried again
/// only once the account shows a heartbeat at least 1, 2, 4… (at most 15)
/// minutes newer: a computer that came back is paired at its next
/// heartbeat, and one that is up but unreachable costs a dial less and less
/// often, never one per update.
@MainActor private var syncAutoPairFailedHeartbeat: [String: (seen: Double, failures: Int)] = [:]

func syncAutoPairRetryDue(lastSeenAt: Double?, failedAt: (seen: Double, failures: Int)?) -> Bool {
  guard let failedAt else { return true }
  let waitMs = min(15, Double(1 << min(max(failedAt.failures - 1, 0), 4))) * 60_000
  return (lastSeenAt ?? 0) >= failedAt.seen + waitMs
}

/// Account machine keys of awake (or coming-up) DAEX Cloud computers whose
/// lane belongs to the active repository. Keeps order and deduplicates.
func syncActiveProjectAwakeCloudMachineKeys(
  instances: [CloudServerInstance],
  identity: String?,
  accountHost: String? = nil
) -> [String] {
  guard let identity = nonEmptyTrimmed(identity)?.lowercased() else { return [] }
  let normalizedHost = nonEmptyTrimmed(accountHost)?.lowercased()
  var seen = Set<String>()
  var keys: [String] = []
  for box in instances {
    guard !box.isResting, !box.isGone,
          let machineKey = box.machineKey,
          let origin = box.projectOrigin,
          workRepoIdentity(originUrl: origin) == identity
    else { continue }
    if let normalizedHost, let originHost = workRepoHost(originUrl: origin), originHost != normalizedHost {
      continue
    }
    if seen.insert(machineKey.lowercased()).inserted {
      keys.append(machineKey)
    }
  }
  return keys
}

/// Whether a paired machine of the active project should occupy one of the
/// fleet's live connection slots (`projectMachineKeys` / `projectMachineRoom`).
/// Sleeping or deleted DAEX Cloud computers stay listed from their saved copies
/// and must not starve live machines of the 7-slot limit.
func syncCloudMachineConsumesProjectLiveSlot(
  isCloud: Bool,
  instance: CloudServerInstance?,
  isWaking: Bool
) -> Bool {
  guard isCloud else { return true }
  if isWaking { return true }
  if let instance, instance.isResting || instance.isGone { return false }
  return true
}

/// The host whose repository the open project is: the account project's host
/// when the account lists it, else the host of the open checkout's own origin
/// (a repository not yet added to the account project list still has one).
/// `owner/name` alone matches the same names on every Git host, so a nil host
/// must not reach the cloud-lane match.
func syncActiveProjectRepoHost(accountHost: String?, rosterOriginUrl: String?) -> String? {
  nonEmptyTrimmed(accountHost)?.lowercased() ?? workRepoHost(originUrl: rosterOriginUrl)
}
@MainActor private var syncAutoPairRunning = false
private let syncFleetAutoPairLog = Logger(subsystem: "com.ade.ios", category: "fleet")

// MARK: - Lanes of other machines (see SyncService+RemoteLanes.swift)

extension SyncService {
  /// Every other paired machine's checkout of the focused repository, as the
  /// fleet's rosters report it. The same rule the Work tab and the Hub use.
  /// It also picks the machines the open project keeps live, so it covers
  /// machines that are offline now.
  func remoteReposForActiveProject() -> [WorkRemoteMachineRepo] {
    remoteReposForActiveProject(machines: machineFleet?.machines ?? [])
  }

  /// The checkouts whose lanes and chats the lists show: only machines whose
  /// work lists (`fleetMachineListsWork`). An offline, parked or disconnected
  /// computer's lanes are not listed.
  func listedRemoteReposForActiveProject() -> [WorkRemoteMachineRepo] {
    remoteReposForActiveProject(machines: machineFleet?.listedMachines ?? [])
  }

  /// A chat another connected computer's roster lists in the tabs' project,
  /// with the checkout that lists it: what the Work list would show, read
  /// from the rosters rather than from the list.
  func listedRemoteChat(sessionId: String) -> (repo: WorkRemoteMachineRepo, chat: RemoteRosterChat)? {
    for repo in listedRemoteReposForActiveProject() {
      if let chat = repo.chats.first(where: { $0.id == sessionId }) { return (repo, chat) }
    }
    return nil
  }

  private func remoteReposForActiveProject(machines: [MachineFleet.Machine]) -> [WorkRemoteMachineRepo] {
    guard !machines.isEmpty, let activeProject else { return [] }
    let rosterOrigin = rosterProject(for: activeProject)?.repoOriginUrl
    let identity = workRepoIdentity(owner: activeProject.repoOwner, name: activeProject.repoName)
      ?? workRepoIdentity(originUrl: rosterOrigin)
    // A repository the account does not list yet still has a host: the open
    // checkout's own origin. Without it `owner/name` would match the same
    // names on another Git host.
    let account = accountCopiesOfActiveProject()
      ?? syncActiveProjectRepoHost(accountHost: nil, rosterOriginUrl: rosterOrigin).map { host in
        WorkAccountCopies(host: host) { _ in (ids: [], main: nil) }
      }
    return workRemoteMachineRepos(
      machines: machines,
      identity: identity,
      folderKey: hubProjectFolderKey(activeProject.rootPath, displayName: activeProject.displayName),
      account: account
    )
  }

  /// The focused project's account project, for `workRemoteMachineRepos`: its
  /// copies match after a GitHub rename, the main copy wins, and an address
  /// on another host does not match. Every caller passes it, so the Work
  /// list, lane links and new lanes use the same folder. Nil for a folder
  /// that is not on the account.
  func accountCopiesOfActiveProject() -> WorkAccountCopies? {
    guard let project = accountProjectForActiveProject() else { return nil }
    let copies = project.copies
    let identities = Set(accountProjectGitHubIdentities(project))
    let account = AccountService.shared
    return WorkAccountCopies(host: project.host, identities: identities) { fleetKey in
      guard let accountKey = account.machine(forFleetKey: fleetKey)?.machineKey else { return (ids: [], main: nil) }
      let onMachine = copies.filter { $0.machineKey == accountKey }
      return (ids: Set(onMachine.map(\.checkoutId)), main: onMachine.first(where: \.isMain)?.checkoutId)
    }
  }

  /// The primary (focused) machine's name for machine lists and chips: the
  /// account's name for it ("windows") when it has one, as Settings shows it,
  /// else the computer's own host name.
  var focusedMachineDisplayName: String {
    isCloudFleetKey(focusedMachineKey) ? ADECloudMachine.name : focusedMachineAccountName ?? "This machine"
  }

  /// `focusedMachineDisplayName` without the placeholder: nil when the phone
  /// knows no name for the primary machine.
  var focusedMachineAccountName: String? {
    accountMachinePresentationName(
      hostIdentity: activeHostProfile?.machineIdentity,
      fallback: nonEmptyTrimmed(hostName) ?? activeHostProfile?.hostName,
      machines: AccountService.shared.machines
    )
  }

  /// The computer a lane lives on, by the name every list shows: whose screen,
  /// simulator or app a live view is.
  func laneMachineName(laneId: String) -> String {
    if let remote = workParseRemoteLaneId(laneId), remote.machineKey != focusedMachineKey {
      return machineFleet?.machine(for: remote.machineKey)?.name ?? "that computer"
    }
    return isCloudFleetKey(focusedMachineKey) ? ADECloudMachine.name : focusedMachineAccountName ?? "your computer"
  }

  /// Whether the lane lives on a DAEX Cloud computer.
  func isCloudLane(_ laneId: String) -> Bool {
    isCloudFleetKey(workParseRemoteLaneId(laneId)?.machineKey ?? focusedMachineKey)
  }

  /// A person watches one of the lane's screens on this phone. Only a DAEX
  /// Cloud computer counts it, to stay awake; it never wakes one. A lost one is
  /// followed by the next, a minute later.
  func noteLaneWatching(laneId: String) async {
    guard isCloudLane(laneId),
      laneCommandDescriptor("workTools.noteWatching", laneId: laneId)?.policy.allowsPhone == true
    else { return }
    _ = try? await sendCommand(
      action: "workTools.noteWatching",
      args: ["laneId": laneId],
      disconnectOnTimeout: false,
      timeoutNanoseconds: Self.workToolsRequestTimeoutNanoseconds
    )
  }

  private func activeProjectRepoIdentity() -> String? {
    guard let activeProject else { return nil }
    return workRepoIdentity(owner: activeProject.repoOwner, name: activeProject.repoName)
      ?? workRepoIdentity(originUrl: rosterProject(for: activeProject)?.repoOriginUrl)
  }

  /// Account machine keys that belong to the open project: its account copies
  /// (main copy first) plus any awake/starting DAEX Cloud lane computers for
  /// this repository (which may not be in `project.copies` yet, or may belong
  /// to a newly created repository not yet added to the account project list).
  private func activeProjectCandidateAccountMachineKeys() -> [String] {
    guard activeProject != nil else { return [] }
    let accountProject = accountProjectForActiveProject()
    var keys: [String] = []
    var seen = Set<String>()
    if let project = accountProject {
      let copies = project.copies.filter(\.isMain) + project.copies.filter { !$0.isMain }
      for copy in copies where seen.insert(copy.machineKey.lowercased()).inserted {
        keys.append(copy.machineKey)
      }
    }
    let cloudKeys = syncActiveProjectAwakeCloudMachineKeys(
      instances: cloudServerInstances,
      identity: activeProjectRepoIdentity(),
      accountHost: syncActiveProjectRepoHost(
        accountHost: accountProject?.host,
        rosterOriginUrl: activeProject.flatMap { rosterProject(for: $0)?.repoOriginUrl }
      )
    )
    for key in cloudKeys where seen.insert(key.lowercased()).inserted {
      keys.append(key)
    }
    return keys
  }

  /// The paired machines (fleet keys) with a copy of the open project: the
  /// account's copies first (the main copy first), awake DAEX Cloud lane
  /// computers for this repository, then every machine whose roster lists the
  /// repository. The focused machine and sleeping/deleted cloud computers are
  /// left out so resting cloud lanes never starve live machines of fleet slots.
  func activeProjectCopyMachineKeys() -> [String] {
    // An account project open with no computer's copy counts too: its
    // online copies on other computers still serve its lanes.
    guard activeProject != nil, machineFleet != nil else { return [] }
    let focused = focusedMachineKey
    let machines = AccountService.shared.machines
    let waking = wakingCloudMachineKeys
    var keys: [String] = []
    for machineKey in activeProjectCandidateAccountMachineKeys() {
      guard let machine = machines.first(where: { $0.machineKey.lowercased() == machineKey.lowercased() }),
            let key = startOnPhoneKey(for: machine), key != focused else { continue }
      keys.append(key)
    }
    keys += remoteReposForActiveProject().map(\.machineKey).filter { $0 != focused }
    var seen = Set<String>()
    return keys.filter { key in
      guard seen.insert(key).inserted else { return false }
      return syncCloudMachineConsumesProjectLiveSlot(
        isCloud: isCloudFleetKey(key),
        instance: cloudServerInstance(fleetKey: key),
        isWaking: waking.contains(key)
      )
    }
  }

  /// Pairs, next to the primary, each online account computer that holds a
  /// copy of the open project (or an awake DAEX Cloud lane for it) and that
  /// this phone never paired: the same silent account pairing Start on uses.
  /// Once per computer per app run, one at a time, and only while the live
  /// limit has room. The fleet then keeps it live with the other copies while
  /// the project is open; it does not join the user's connected set. A failure
  /// stays quiet: the computer is listed in Settings with its state.
  /// The open project has a copy on an account computer this phone has no
  /// pairing for yet: the account list tells when it can be paired.
  var activeProjectHasUnpairedCopies: Bool {
    let candidateKeys = activeProjectCandidateAccountMachineKeys()
    guard !candidateKeys.isEmpty else { return false }
    let machines = AccountService.shared.machines
    return candidateKeys.contains { machineKey in
      guard let machine = machines.first(where: { $0.machineKey.lowercased() == machineKey.lowercased() }),
            let deviceId = syncNonEmpty(machine.deviceId),
            !HiddenMachineStore.shared.isHidden(identity: deviceId.lowercased()) else { return false }
      return startOnPhoneKey(for: machine) == nil
    }
  }

  /// Forgets which account computers this app run tried to pair. Call it
  /// when an account leaves: its pairings are deleted, so the computers must
  /// be paired again when that account (or another) signs in.
  func forgetAccountAutoPairAttempts() {
    syncAutoPairedAccountMachines.removeAll()
    syncAutoPairFailedHeartbeat.removeAll()
  }

  func connectActiveProjectAccountCopies() {
    guard !syncAutoPairRunning,
          activeProject != nil,
          let fleet = machineFleet,
          let authorization = AccountService.shared.currentPairingAuthorization
    else { return }
    let candidateKeys = activeProjectCandidateAccountMachineKeys()
    guard !candidateKeys.isEmpty else { return }
    let machines = AccountService.shared.machines
    var seen = Set<String>()
    let candidates = candidateKeys.compactMap { machineKey -> AccountMachine? in
      guard let machine = machines.first(where: { $0.machineKey.lowercased() == machineKey.lowercased() }),
            machine.online,
            let deviceId = syncNonEmpty(machine.deviceId),
            !HiddenMachineStore.shared.isHidden(identity: deviceId.lowercased()),
            !fleet.isDisconnectedByUser(HiddenMachineStore.fleetKey(deviceId: deviceId)),
            startOnPhoneKey(for: machine) == nil,
            !syncAutoPairedAccountMachines.contains(machine.machineKey),
            syncAutoPairRetryDue(lastSeenAt: machine.lastSeenAt, failedAt: syncAutoPairFailedHeartbeat[machine.machineKey]),
            seen.insert(machine.machineKey).inserted
      else { return nil }
      return machine
    }
    guard !candidates.isEmpty else { return }
    // Counted down here: a pairing joins the project's machines only at the
    // fleet's next update, so re-reading the room would pair past the limit.
    let initialRoom = fleet.projectMachineRoom
    guard initialRoom > 0 else { return }
    syncAutoPairRunning = true
    Task { @MainActor in
      defer { syncAutoPairRunning = false }
      var room = initialRoom
      for machine in candidates {
        guard room > 0 else { break }
        syncAutoPairedAccountMachines.insert(machine.machineKey)
        switch await pairAccountMachineAlongsidePrimary(machine, authorization: authorization, keepConnected: false) {
        case .success:
          syncAutoPairFailedHeartbeat[machine.machineKey] = nil
          // Only a pairing that worked takes a slot; a failed one leaves it.
          room -= 1
          // The new pairing is a copy's machine now: the project keeps it live.
          fleet.scheduleProjectMachinesUpdate()
        case .failure(let failure):
          syncFleetAutoPairLog.notice("auto pair of a project copy's computer failed: \(failure.message, privacy: .public)")
          syncAutoPairedAccountMachines.remove(machine.machineKey)
          syncAutoPairFailedHeartbeat[machine.machineKey] = (
            seen: machine.lastSeenAt ?? 0,
            failures: (syncAutoPairFailedHeartbeat[machine.machineKey]?.failures ?? 0) + 1
          )
        }
      }
      // A project change during this batch found it running and did nothing.
      // This update runs after the flag clears and pairs that project's
      // copies; each computer above is already marked as tried.
      fleet.scheduleProjectMachinesUpdate()
    }
  }

  /// `machineKey`'s checkout of the focused repository, if it has one.
  func remoteLaneRepo(machineKey: String) -> WorkRemoteMachineRepo? {
    remoteReposForActiveProject().first { $0.machineKey == machineKey }
  }

  /// `remoteLaneRepo`, or the error every lane route of another machine
  /// fails closed with.
  func requireRemoteLaneRepo(machineKey: String) throws -> WorkRemoteMachineRepo {
    guard let repo = remoteLaneRepo(machineKey: machineKey) else {
      throw NSError(domain: "ADE", code: 14, userInfo: [NSLocalizedDescriptionKey: "This lane's machine no longer lists this project."])
    }
    return repo
  }

  /// The lane snapshots of one other machine's checkout, with namespaced
  /// ids. Throws when that machine is not live.
  func fetchRemoteLaneSnapshots(repo: WorkRemoteMachineRepo, timeoutNanoseconds: UInt64) async throws -> [LaneListSnapshot] {
    let args: [String: Any] = [
      "includeArchived": true,
      "includeStatus": true,
      "includeConflictStatus": true,
    ]
    let raw = try await sendCommand(
      action: "lanes.refreshSnapshots",
      args: args,
      timeoutNanoseconds: timeoutNanoseconds,
      targetProjectId: repo.markedProjectId,
      targetProjectRootPath: repo.rootPath,
      fallbackToActiveProjectScope: false
    )
    // The router tagged the reply's lane ids (a `lanes.*` reply from another
    // machine).
    let payload = try decodeHydrationPayload(raw, as: LaneRefreshPayload.self, domainLabel: "lane", decoder: decoder)
    if let snapshots = payload.snapshots { return snapshots }
    return payload.lanes.map { LaneListSnapshot(lane: $0, runtime: syncRemoteLaneEmptyRuntime) }
  }
}

// MARK: - A chat's work copies on other machines

/// The project each work copy lane the phone has named lives in on its
/// machine, keyed by the namespaced lane id (`registerRemoteWorkCopyLane`).
///
/// A work copy (`remote-work-…`) is not a lane of the focused repository's
/// checkout there: it belongs to the project the chat's brain resolved for the
/// call (`AgentChatRemoteWorkUse.projectId`). `routeOrStripFleetTarget` reads
/// this so the copy's `apple.*`, `android.*` and `workTools.*` calls reach that
/// project, never the checkout `requireRemoteLaneRepo` would pick.
final class SyncRemoteWorkCopyProjects: @unchecked Sendable {
  static let shared = SyncRemoteWorkCopyProjects()

  struct Project: Equatable {
    let projectId: String
    let rootPath: String?
  }

  private let lock = NSLock()
  private var projects: [String: Project] = [:]

  func note(laneId: String, project: Project) {
    lock.lock()
    defer { lock.unlock() }
    projects[laneId] = project
  }

  func project(laneId: String) -> Project? {
    lock.lock()
    defer { lock.unlock() }
    return projects[laneId.trimmingCharacters(in: .whitespacesAndNewlines)]
  }
}

extension SyncService {
  /// The lane id this phone uses for a chat's work copy on another machine:
  /// the copy's lane namespaced to that machine's fleet key, so every
  /// lane-routed call (`apple.*`, `android.*`, `workTools.*`, `macDesktop.*`)
  /// goes to that machine and its live sockets dial it. Also namespaced when
  /// that machine is the focused one; the router strips it there.
  ///
  /// Nil when the phone cannot reach the machine: the account does not list it
  /// (its `machineKey` is the account directory's), or it is not paired with
  /// this phone. Nothing is sent then; the call never falls back to the
  /// focused machine, where the same lane id means nothing.
  func registerRemoteWorkCopyLane(_ device: WorkRemoteWorkDevice) -> String? {
    guard let deviceId = AccountService.shared.machines
      .first(where: { $0.machineKey == device.machineKey })?.deviceId
      .flatMap(nonEmptyTrimmed)
    else { return nil }
    let fleetKey = HiddenMachineStore.fleetKey(deviceId: deviceId)
    guard fleetKey == focusedMachineKey || machineFleet?.connection(for: fleetKey) != nil else { return nil }
    let laneId = workRemoteLaneId(machineKey: fleetKey, laneId: device.workCopyLaneId)
    SyncRemoteWorkCopyProjects.shared.note(
      laneId: laneId,
      project: .init(projectId: device.projectId, rootPath: device.projectRootPath)
    )
    return laneId
  }
}

// MARK: - PRs of other machines (see Views/PRs/PrRemoteMachines.swift)

extension SyncService {
  /// One other machine's PR rows for its checkout of the focused repository,
  /// with namespaced lane ids. Throws when that machine is not live.
  func fetchRemotePullRequestRows(repo: WorkRemoteMachineRepo, timeoutNanoseconds: UInt64) async throws -> [PrRemoteSummaryRow] {
    let raw = try await sendCommand(
      action: "prs.list",
      args: [:],
      timeoutNanoseconds: timeoutNanoseconds,
      targetProjectId: repo.markedProjectId,
      targetProjectRootPath: repo.rootPath,
      fallbackToActiveProjectScope: false
    )
    // The router tagged the reply's lane ids (a `prs.*` reply from another
    // machine).
    return try decodeHydrationPayload(raw, as: [PrRemoteSummaryRow].self, domainLabel: "pull request", decoder: decoder)
  }

  /// `preflightCreateLaneFromPrBranch` on the machine the lane would be made on.
  func preflightCreateLaneFromPrBranch(
    repoOwner: String,
    repoName: String,
    githubPrNumber: Int,
    on machine: PrLaneMachine
  ) async throws -> PrAutoMapPreflightResult {
    guard let target = machine.target else {
      return try await preflightCreateLaneFromPrBranch(repoOwner: repoOwner, repoName: repoName, githubPrNumber: githubPrNumber)
    }
    return try await sendDecodableCommand(
      action: "prs.preflightCreateLaneFromPrBranch",
      args: ["repoOwner": repoOwner, "repoName": repoName, "githubPrNumber": githubPrNumber],
      targetProjectId: target.projectId,
      targetProjectRootPath: target.rootPath,
      fallbackToActiveProjectScope: false,
      as: PrAutoMapPreflightResult.self
    )
  }

  /// `createLaneFromPrBranch` on the chosen machine. The new lane and the PR
  /// row live there; the reply's lane ids come back namespaced.
  @discardableResult
  func createLaneFromPrBranch(
    repoOwner: String,
    repoName: String,
    githubPrNumber: Int,
    on machine: PrLaneMachine
  ) async throws -> PrAutoMapCreateResult {
    guard let target = machine.target else {
      return try await createLaneFromPrBranch(repoOwner: repoOwner, repoName: repoName, githubPrNumber: githubPrNumber)
    }
    return try await sendDecodableCommand(
      action: "prs.createLaneFromPrBranch",
      args: ["repoOwner": repoOwner, "repoName": repoName, "githubPrNumber": githubPrNumber],
      targetProjectId: target.projectId,
      targetProjectRootPath: target.rootPath,
      fallbackToActiveProjectScope: false,
      as: PrAutoMapCreateResult.self
    )
  }
}

extension SyncService {
  /// Deletes a lane only when no session (a chat, a CLI, a shell, an
  /// archived one too) ever ran in it. The machine checks and deletes in one
  /// step, now or never: this is never queued, and an older machine refuses
  /// the action and keeps the lane. True when the lane went.
  func deleteLaneIfUnused(laneId: String, targetProjectId: String?, targetProjectRootPath: String?) async throws -> Bool {
    let raw = try await sendCommand(
      action: "lanes.deleteIfUnused",
      args: ["laneId": laneId],
      targetProjectId: targetProjectId,
      targetProjectRootPath: targetProjectRootPath,
      fallbackToActiveProjectScope: false,
      queueWhenOffline: false
    )
    return (raw as? [String: Any])?["deleted"] as? Bool == true
  }
}
