import Foundation

// A start this phone runs itself, step by step, behind the same page a
// host-owned launch (`chat.startLaunch`) opens: the person's message, the
// setup card, then the chat or terminal in place.
//
// It is used for every new chat or CLI session the host cannot own: an
// existing lane, a CLI session, attached issues, another machine (its link to
// this phone carries no launch events), a cloud lane's computer that must be
// woken, and a host older than `chat.startLaunch`. The steps are the same
// calls the New chat page made before (lanes.create → chat.create → chat.send,
// or terminal start), each one a stage on the card as it runs. Nothing polls:
// a stage moves when its own call returns.
//
// The record is a `ChatLaunchSnapshot` with `runByPhone` set, kept in the
// launch store beside the host's launches, so the Work list row, the setup
// card and the pending page need nothing new. No host ever sees its launch
// id. A start on another machine is that machine's data: the account leaving
// drops every record (`removeAll`).

/// What a start asks its machine at each step. The caller builds it from the
/// sync service with the start's scope captured, so every call of the start
/// (a Retry too) goes to the same machine and project.
struct WorkPhoneLaunchMachine {
  /// Wakes a DAEX Cloud lane's computer and answers its checkout. Nil when
  /// nothing needs waking.
  var wake: (@MainActor () async -> CloudLaneChatRoute)?
  var createLane: @MainActor (WorkPhoneLaunchRun) async throws -> LaneSummary
  /// The lane a failed start made, removed before anything ran in it.
  var deleteLane: @MainActor (WorkPhoneLaunchRun, _ laneId: String) async -> Void
  var saveFiles: @MainActor (WorkPhoneLaunchRun) async throws -> [AgentChatFileRef]
  var createChat: @MainActor (WorkPhoneLaunchRun) async throws -> AgentChatSessionSummary
  /// True when every issue linked; a failed link never stops the start.
  var linkIssues: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) async -> Bool
  /// The first message. Answers the delivery state the chat's echo shows
  /// ("queued", or nil once sent).
  var send: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) async throws -> String?
  var startCli: @MainActor (WorkPhoneLaunchRun) async throws -> TerminalSessionSummary
  /// After the start: lane naming and a list refresh. Never navigates.
  var afterStart: @MainActor (WorkPhoneLaunchRun) async -> Void
}

/// What a start is, fixed at Send.
struct WorkPhoneLaunchPlan {
  var kind: ChatLaunchKind
  /// The person's words, for the bubble.
  var displayText: String
  /// What the chat's first message sends (the words plus any issue block).
  var sentText: String
  var files: [WorkChatInputAttachment]
  var issues: [ChatLaunchIssueContext]
  /// The chat links the picked issues after its create (a CLI start carries
  /// them in its own call).
  var linksIssues: Bool
  var provider: String
  var modelId: String
  /// The lane the start runs in; nil makes a new one named `newLaneName`.
  var existingLane: LaneSummary?
  var newLaneName: String
  /// Another machine's checkout (nil: the focused machine, or the Hub's
  /// picked project). A cloud lane's computer that must wake first sets
  /// `wakeName` and gets its checkout from the wake.
  var remoteRepo: WorkRemoteMachineRepo?
  var wakeName: String?
  /// The machine the card names beside the agent step, when it is not the focused one.
  var machineName: String?
  /// The project the record is listed under (the Work tab's, or the Hub's pick).
  var projectId: String?
  var projectRootPath: String?
  var originClientId: String?
}

/// What the page becomes once the start ends, in place.
struct WorkPhoneLaunchHandOver: Equatable {
  let sessionId: String
  var chat: AgentChatSessionSummary?
  var terminal: TerminalSessionSummary?
  var openingPrompt: String?
  var deliveryState: String?
  var attachments: [AgentChatFileRef] = []
}

/// One start the phone runs. Lives in `WorkPhoneLaunches` until the account
/// leaves or the person discards it, so leaving its page never stops it.
@MainActor
final class WorkPhoneLaunchRun {
  let launchId: String
  let plan: WorkPhoneLaunchPlan
  private let machine: WorkPhoneLaunchMachine
  private weak var store: ChatLaunchStore?

  /// The checkout the start runs in (set by the wake for a cloud lane).
  private(set) var remoteRepo: WorkRemoteMachineRepo?
  private(set) var laneId: String?
  /// The lane this start made, while it still exists.
  private(set) var createdLane: LaneSummary?
  private(set) var refs: [AgentChatFileRef] = []
  private(set) var chat: AgentChatSessionSummary?
  private(set) var terminal: TerminalSessionSummary?
  private(set) var handOver: WorkPhoneLaunchHandOver?
  /// One id for the first message, so a Retry after a lost answer is sent
  /// once on a host that keeps send ids.
  let clientSendId = UUID().uuidString.lowercased()
  /// The files as the bubble shows them before they reach the machine.
  private let pendingFileRefs: [AgentChatFileRef]
  private var running = false
  private var deliveryState: String?

  init(launchId: String, plan: WorkPhoneLaunchPlan, machine: WorkPhoneLaunchMachine, store: ChatLaunchStore, pendingFileRefs: [AgentChatFileRef]) {
    self.launchId = launchId
    self.plan = plan
    self.machine = machine
    self.store = store
    self.pendingFileRefs = pendingFileRefs
    self.remoteRepo = plan.remoteRepo
    self.laneId = plan.existingLane?.id
  }

  var laneName: String { createdLane?.name ?? plan.existingLane?.displayName ?? plan.newLaneName }

  /// The stages true for this start, in the order they run.
  static func stages(for plan: WorkPhoneLaunchPlan) -> [ChatLaunchStageId] {
    var stages: [ChatLaunchStageId] = []
    if plan.wakeName != nil { stages.append(.connect) }
    if plan.existingLane == nil { stages.append(.lane) }
    if !plan.files.isEmpty { stages.append(.files) }
    stages.append(.agent)
    if plan.kind == .chat {
      if plan.linksIssues && !plan.issues.isEmpty { stages.append(.issues) }
      stages.append(.send)
    }
    return stages
  }

  // MARK: Run

  /// Runs every stage not yet done, from the first one left. A failure stops
  /// at its stage; `retry` runs again from there.
  func run() async {
    guard !running, let store, let held = store.snapshot(launchId: launchId),
          held.phase == .running || held.phase == .failed
    else { return }
    running = true
    defer { running = false }
    store.update(launchId: launchId) { snapshot in
      snapshot.phase = .running
      snapshot.error = nil
      snapshot.retryBlocked = false
      snapshot.updatedAt = workPhoneLaunchNow()
    }
    for stage in held.stages.map(\.id) {
      guard let current = store.snapshot(launchId: launchId), current.phase == .running else { return }
      let status = current.stages.first { $0.id == stage }?.status
      if status == .done || status == .warning || status == .skipped { continue }
      setStage(stage, status: .running)
      do {
        let warned = try await perform(stage)
        // Discarded, or the account left, while the call ran.
        guard store.snapshot(launchId: launchId)?.phase == .running else { return }
        setStage(stage, status: warned ? .warning : .done)
      } catch {
        await fail(stage, error: error)
        return
      }
    }
    await complete(deliveryState: deliveryState, openingPrompt: plan.sentText)
  }

  /// Answers true when the stage finished with a warning.
  private func perform(_ stage: ChatLaunchStageId) async throws -> Bool {
    switch stage {
    case .connect:
      guard let wake = machine.wake else { return false }
      switch await wake() {
      case .computer(let repo):
        remoteRepo = repo
        store?.update(launchId: launchId) { snapshot in
          if let index = snapshot.stages.firstIndex(where: { $0.id == .agent }) {
            snapshot.stages[index].detail = repo.machineName
          }
        }
      case .noComputer:
        throw workPhoneLaunchError("This lane's computer is gone. Send from New chat to start a new one.")
      case .refused(let sentence):
        throw workPhoneLaunchError(sentence)
      }
    case .lane:
      let lane = try await machine.createLane(self)
      createdLane = lane
      laneId = lane.id
      store?.update(launchId: launchId) { snapshot in
        snapshot.laneId = lane.id
        snapshot.laneName = lane.name
        snapshot.branchRef = lane.branchRef
        snapshot.laneCreated = true
      }
    case .files:
      let saved = try await machine.saveFiles(self)
      refs = saved
      // The phone's own thumbnails move to the machine's paths, so the
      // bubble keeps its images and never loads them again.
      WorkPendingUploadPreviewStore.shared.promote(pendingFileRefs, to: saved)
      store?.update(launchId: launchId) { $0.prompt.attachments = saved }
    case .agent:
      if plan.kind == .cli {
        let session = try await machine.startCli(self)
        terminal = session
        store?.update(launchId: launchId) { snapshot in
          snapshot.sessionId = session.id
          snapshot.sessionCreated = true
        }
      } else {
        let summary = try await machine.createChat(self)
        chat = summary
        store?.update(launchId: launchId) { snapshot in
          snapshot.sessionId = summary.sessionId
          snapshot.sessionCreated = true
        }
      }
    case .issues:
      guard let chat else { return false }
      return !(await machine.linkIssues(self, chat.sessionId))
    case .send:
      guard let chat else { return false }
      deliveryState = try await machine.send(self, chat.sessionId)
    default:
      break
    }
    return false
  }

  private func fail(_ stage: ChatLaunchStageId, error: Error) async {
    let queued = error is QueuedRemoteCommandError
    // The host may already hold the chat: keep its lane, as before.
    let ambiguous = error is AmbiguousChatCreationError
    let message = queued ? error.localizedDescription : workPhoneLaunchFailureMessage(error)
    // Nothing runs in the lane this start made: it goes, as it did before
    // this page existed. A Retry makes it again.
    if chat == nil, terminal == nil, !queued, !ambiguous, let created = createdLane {
      await machine.deleteLane(self, created.id)
      createdLane = nil
      laneId = nil
      store?.update(launchId: launchId) { snapshot in
        snapshot.laneId = workPhoneLaunchPlaceholderLaneId(launchId)
        snapshot.laneName = self.plan.newLaneName
        snapshot.branchRef = nil
        snapshot.laneCreated = false
        if let index = snapshot.stages.firstIndex(where: { $0.id == .lane }) {
          snapshot.stages[index] = ChatLaunchStage(id: .lane, status: .pending)
        }
      }
    }
    store?.update(launchId: launchId) { snapshot in
      if let index = snapshot.stages.firstIndex(where: { $0.id == stage }) {
        snapshot.stages[index].status = .failed
        snapshot.stages[index].endedAt = workPhoneLaunchNow()
        snapshot.stages[index].error = message
      }
      snapshot.phase = .failed
      snapshot.error = message
      snapshot.retryBlocked = queued
      snapshot.updatedAt = workPhoneLaunchNow()
    }
  }

  private func complete(deliveryState: String?, openingPrompt: String) async {
    guard let store else { return }
    if let terminal {
      handOver = WorkPhoneLaunchHandOver(sessionId: terminal.id, terminal: terminal)
    } else if let chat {
      let trimmed = openingPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
      handOver = WorkPhoneLaunchHandOver(
        sessionId: chat.sessionId,
        chat: chat,
        openingPrompt: trimmed.isEmpty ? nil : trimmed,
        deliveryState: deliveryState,
        attachments: refs
      )
    } else {
      return
    }
    // The hand-over is set first: the page reads it in the same update.
    store.update(launchId: launchId) { snapshot in
      snapshot.phase = .completed
      snapshot.agentStarted = true
      snapshot.endedAt = workPhoneLaunchNow()
      snapshot.updatedAt = workPhoneLaunchNow()
    }
    await machine.afterStart(self)
  }

  // MARK: Actions

  /// Runs again from the failed stage, on the same machine and scope.
  func retry() {
    guard let snapshot = store?.snapshot(launchId: launchId), snapshot.phase == .failed, !snapshot.retryBlocked else { return }
    Task { @MainActor in await self.run() }
  }

  /// The chat exists but its first message failed: open it with the message
  /// marked failed and its words back in the composer (never sent again on
  /// its own).
  func openChatAfterFailedSend() async {
    guard chat != nil, let snapshot = store?.snapshot(launchId: launchId), snapshot.phase == .failed else { return }
    await complete(deliveryState: "failed", openingPrompt: plan.displayText)
  }

  /// Ends the record. Only offered before anything started on the machine
  /// (the lane a failed start made is already gone).
  func discard() {
    store?.update(launchId: launchId) { snapshot in
      snapshot.phase = .cancelled
      snapshot.updatedAt = workPhoneLaunchNow()
    }
    WorkPendingUploadPreviewStore.shared.release(pendingFileRefs)
  }

  private func setStage(_ stage: ChatLaunchStageId, status: ChatLaunchStageStatus) {
    store?.update(launchId: launchId) { snapshot in
      guard let index = snapshot.stages.firstIndex(where: { $0.id == stage }) else { return }
      let now = workPhoneLaunchNow()
      if status == .running {
        snapshot.stages[index].startedAt = now
        snapshot.stages[index].endedAt = nil
        snapshot.stages[index].error = nil
      } else {
        snapshot.stages[index].endedAt = now
      }
      snapshot.stages[index].status = status
      snapshot.updatedAt = now
    }
  }
}

/// Every start the phone runs, by launch id.
@MainActor
final class WorkPhoneLaunches {
  static let shared = WorkPhoneLaunches()
  private var runs: [String: WorkPhoneLaunchRun] = [:]

  private init() {}

  /// Lists the start and runs it. Answers the record the caller opens at once.
  @discardableResult
  func begin(_ plan: WorkPhoneLaunchPlan, machine: WorkPhoneLaunchMachine, store: ChatLaunchStore) -> ChatLaunchSnapshot {
    let launchId = chatLaunchNewId()
    // Images show from the phone's own copy until they are on the machine.
    let pendingFileRefs = workCloudLaunchShownFiles(plan.files)
    let now = workPhoneLaunchNow()
    var stages = WorkPhoneLaunchRun.stages(for: plan).map { ChatLaunchStage(id: $0, status: .pending) }
    if let name = plan.machineName, let index = stages.firstIndex(where: { $0.id == .agent }) {
      stages[index].detail = name
    }
    if let name = plan.wakeName, let index = stages.firstIndex(where: { $0.id == .connect }) {
      stages[index].detail = name
    }
    var snapshot = ChatLaunchSnapshot(
      launchId: launchId,
      kind: plan.kind,
      mode: .foreground,
      sessionId: nil,
      laneId: plan.existingLane?.id ?? workPhoneLaunchPlaceholderLaneId(launchId),
      laneName: plan.existingLane?.displayName ?? plan.newLaneName,
      branchRef: plan.existingLane?.branchRef,
      prompt: ChatLaunchPrompt(text: plan.displayText, attachments: pendingFileRefs, contextAttachments: plan.issues),
      modelId: plan.modelId.isEmpty ? nil : plan.modelId,
      phase: .running,
      stages: stages,
      laneCreated: plan.existingLane != nil,
      originClientId: plan.originClientId,
      startedAt: now,
      updatedAt: now,
      sequence: -1
    )
    snapshot.runByPhone = true
    let run = WorkPhoneLaunchRun(launchId: launchId, plan: plan, machine: machine, store: store, pendingFileRefs: pendingFileRefs)
    runs[launchId] = run
    store.insertOptimistic(snapshot, projectId: plan.projectId, projectRootPath: plan.projectRootPath, provider: plan.provider)
    Task { @MainActor in await run.run() }
    return snapshot
  }

  func run(launchId: String) -> WorkPhoneLaunchRun? { runs[launchId] }

  func handOver(launchId: String) -> WorkPhoneLaunchHandOver? { runs[launchId]?.handOver }

  func discard(launchId: String) {
    runs.removeValue(forKey: launchId)?.discard()
  }

  /// The account left: its machines' starts go with it, on screen too. A
  /// stage still on the wire finds its record gone and stops there.
  func removeAll(store: ChatLaunchStore) {
    runs = [:]
    store.removePhoneRunLaunches()
  }
}

/// The Work list files a start's row under this lane until its lane exists.
func workPhoneLaunchPlaceholderLaneId(_ launchId: String) -> String {
  "phone-launch-lane:\(launchId)"
}

func workPhoneLaunchFailureMessage(_ error: Error) -> String {
  if isSyncRequestTimeoutError(error) || isSyncConnectionRetiredError(error) {
    return "The machine didn't answer."
  }
  return SyncUserFacingError.message(for: error)
}

private func workPhoneLaunchError(_ message: String) -> NSError {
  NSError(domain: "ADE", code: 47, userInfo: [NSLocalizedDescriptionKey: message])
}

private func workPhoneLaunchNow() -> String {
  chatLaunchTimestampFormatter.string(from: Date())
}
