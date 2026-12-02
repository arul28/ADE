import Foundation

// A DAEX Cloud launch's four setup steps (computer, repo, sign-in, send) and
// the state of each, read from the server's launch record.

enum CloudSetupStepState: Equatable {
  case todo, running, waiting, done, failed
}

struct CloudSetupStepStates: Equatable {
  var computer: CloudSetupStepState
  var repo: CloudSetupStepState
  var signIn: CloudSetupStepState
  var send: CloudSetupStepState
}

/// Pure: the setup card's four steps from a launch record, the same rules as
/// the desktop and web card (`cloudSetupStepStates` in `CloudSetupCard.tsx`).
/// The computer's boot reports `computer`, `join`, `clone` and `sign_in`; its
/// brain then reports the lane's own (`fetch`, `checkout`, `environment`,
/// `agent`). `environment` is the lane's setup script, part of getting the
/// repo ready. A failure shows on its own step; one no step claims shows on
/// the first step not done, never on the sign-in. A launch the person
/// cancelled marks no step failed: its running or waiting steps read as not done.
func cloudSetupStepStates(_ record: CloudLaunchRecord?) -> CloudSetupStepStates {
  guard let record else { return CloudSetupStepStates(computer: .running, repo: .todo, signIn: .todo, send: .todo) }
  func stagesState(_ ids: [String]) -> CloudSetupStepState? {
    let mine = record.stages.filter { ids.contains($0.id) }
    if mine.isEmpty { return nil }
    if mine.contains(where: { $0.status == "failed" }) { return .failed }
    if mine.allSatisfy({ ["done", "skipped", "warning"].contains($0.status) }) { return .done }
    if mine.contains(where: { $0.status == "running" || $0.status == "done" }) { return .running }
    return .todo
  }
  let afterJoin: Set<String> = ["joined", "waiting_for_sign_in", "running", "done"]
  // Stages only the computer's brain reports: it has the launch, so the sign-in is behind it.
  let handedOffStages: Set<String> = ["fetch", "checkout", "environment", "agent"]
  let agent = record.stages.first { $0.id == "agent" }?.status
  let agentStarted = agent == "running" || agent == "done" || record.state == "running" || record.state == "done"
  let handedOff = agentStarted || record.stages.contains { handedOffStages.contains($0.id) }
  let computer = stagesState(["computer", "join"])
    ?? (afterJoin.contains(record.state) ? .done : record.state == "needs_approval" ? .waiting : .running)
  let repo = stagesState(["clone", "fetch", "checkout", "environment"])
    ?? (handedOff || record.state == "waiting_for_sign_in" ? .done : computer == .done ? .running : .todo)
  let signInStage = stagesState(["sign_in"])
  let signIn: CloudSetupStepState = record.state == "waiting_for_sign_in"
    ? .waiting
    : signInStage == .failed
      ? .failed
      : signInStage == .done || handedOff
        ? .done
        : signInStage == .running ? .running : .todo
  // A failed `agent` stage is a failed send.
  let send: CloudSetupStepState = record.sessionId != nil || record.state == "done" || agent == "done"
    ? .done
    : agent == "failed" ? .failed : agentStarted ? .running : .todo
  var steps = CloudSetupStepStates(computer: computer, repo: repo, signIn: signIn, send: send)
  let order: [WritableKeyPath<CloudSetupStepStates, CloudSetupStepState>] = [\.computer, \.repo, \.signIn, \.send]
  func stopsRunning(after index: Int) {
    for key in order.dropFirst(index + 1) where steps[keyPath: key] == .running || steps[keyPath: key] == .waiting {
      steps[keyPath: key] = .todo
    }
  }
  // The person cancelled it: nothing failed, and nothing runs any more.
  if record.state == "cancelled" {
    for key in order where steps[keyPath: key] == .running || steps[keyPath: key] == .waiting {
      steps[keyPath: key] = .todo
    }
    return steps
  }
  guard record.state == "failed" else { return steps }
  // Nothing after a failed step still runs.
  if let failedIndex = order.firstIndex(where: { steps[keyPath: $0] == .failed }) {
    stopsRunning(after: failedIndex)
    return steps
  }
  // A failure no step claims lands on the first step not done; never on the
  // sign-in unless it was running or waiting.
  guard let index = order.firstIndex(where: { key in
    steps[keyPath: key] != .done && (key != \.signIn || steps[keyPath: key] == .running || steps[keyPath: key] == .waiting)
  }) else { return steps }
  steps[keyPath: order[index]] = .failed
  stopsRunning(after: index)
  return steps
}
