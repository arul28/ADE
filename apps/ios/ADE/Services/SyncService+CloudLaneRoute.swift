import Foundation

// MARK: - A new chat on a cloud lane that has a computer

/// Where a new chat for a DAEX Cloud lane the project already has goes (the
/// desktop's `resolveAdeCloudLaneBinding`): the lane's own computer, never a
/// second one. A start through the account would make a new computer and a
/// fresh lane under the same id.
enum CloudLaneChatRoute: Equatable {
  /// The lane's computer is connected: the chat starts on this checkout, by its pin.
  case computer(WorkRemoteMachineRepo)
  /// The lane's computer was deleted: a new one comes from the account, on the lane's branch.
  case noComputer
  /// Why the chat can't start there now, in a sentence.
  case refused(String)
}

@MainActor
extension SyncService {
  /// The account's computer of a cloud lane: by its fleet key (a lane a
  /// computer's roster lists), else by its lane id in the project.
  func cloudLaneInstance(fleetKey: String?, laneId: String, origin: String?) -> CloudServerInstance? {
    if let fleetKey,
       let byKey = cloudServerInstances.first(where: { instance in
         instance.machineKey.map { cloudFleetKey(accountMachineKey: $0) == fleetKey } ?? false
       }) {
      return byKey
    }
    let candidates = cloudServerInstances.filter { instance in
      instance.laneId == laneId && (origin == nil || instance.projectOrigin == origin?.lowercased())
    }
    // A lane that got a new computer keeps its deleted one in the list too.
    return candidates.first { !$0.isGone } ?? candidates.first
  }

  /// The route of `routeNewChatToCloudLane` when it is known without a wake:
  /// the computer is live, gone, or refused. Nil when it must be woken.
  func routeNewChatToCloudLaneWithoutWake(
    fleetKey: String?,
    laneId: String,
    laneName: String,
    origin: String?
  ) -> CloudLaneChatRoute? {
    // Live and listing the project already: nothing to wake.
    if let fleetKey, machineFleet?.isLive(fleetKey) == true, let repo = remoteLaneRepo(machineKey: fleetKey) {
      return .computer(repo)
    }
    guard let instance = cloudLaneInstance(fleetKey: fleetKey, laneId: laneId, origin: origin) else {
      return .refused(cloudLaneComputerNotFound(laneName))
    }
    if instance.isGone { return .noComputer }
    if let unavailable = instance.unavailable { return .refused(unavailable) }
    return nil
  }

  /// Connects the lane's computer for a new chat there, waking it when it
  /// rests, and answers its checkout of the tabs' project. The checkout's
  /// machine is the pin every call of the new chat keeps.
  func routeNewChatToCloudLane(
    fleetKey: String?,
    laneId: String,
    laneName: String,
    origin: String?
  ) async -> CloudLaneChatRoute {
    if let route = routeNewChatToCloudLaneWithoutWake(fleetKey: fleetKey, laneId: laneId, laneName: laneName, origin: origin) {
      return route
    }
    guard let instance = cloudLaneInstance(fleetKey: fleetKey, laneId: laneId, origin: origin) else {
      return .refused(cloudLaneComputerNotFound(laneName))
    }
    let outcome = await connectLaunchedCloudComputer(instanceId: instance.id, chatId: nil, origin: origin, wake: true)
    switch outcome {
    case .ready:
      let key = fleetKey ?? instance.machineKey.map { cloudFleetKey(accountMachineKey: $0) }
      guard let key, let repo = remoteLaneRepo(machineKey: key) else {
        return .refused("The computer of \(laneName) doesn't list this project.")
      }
      return .computer(repo)
    case .computerGone:
      return .noComputer
    case .cancelled:
      return .refused("Send cancelled.")
    case .pairingFailed(let message):
      return .refused(message)
    case .accountUnread:
      return .refused("\(Brand.name) couldn't read your \(Brand.cloudName) computers. Check the connection, then try again.")
    case .answersAsAnother, .notAnswering, .notListed, .otherProject:
      return .refused("\(Brand.name) couldn't wake \(laneName). Try again in a minute.")
    }
  }
}

private func cloudLaneComputerNotFound(_ laneName: String) -> String {
  "\(Brand.name) can't find the computer of \(laneName) yet. Try again in a minute."
}

/// A cloud lane's branch as a start on a new computer names it (the
/// desktop's `cloudLaneRestartBranchRef`): `origin/<branch>`, nil without one.
func cloudLaneExistingBranchRef(_ branchRef: String?) -> String? {
  guard var branch = branchRef.flatMap({ nonEmptyTrimmed($0) }) else { return nil }
  for prefix in ["refs/heads/", "refs/remotes/origin/", "origin/"] where branch.hasPrefix(prefix) {
    branch = String(branch.dropFirst(prefix.count))
  }
  return branch.isEmpty ? nil : "origin/\(branch)"
}
