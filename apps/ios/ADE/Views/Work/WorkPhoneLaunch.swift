import SwiftUI

// A start this phone runs itself, step by step, behind the same page a
// host-owned launch (`chat.startLaunch`) opens: the person's message, the
// setup card, then the chat or terminal in place.
//
// It runs every new chat or CLI session the host cannot own: an existing
// lane, a CLI session, attached issues, another machine (its link to this
// phone carries no launch events), a cloud lane's computer that must be woken,
// and a host older than `chat.startLaunch`. Each step is one call and one
// stage on the card. Nothing polls: a stage moves when its own call returns.
//
// The record is a `ChatLaunchSnapshot` with `runByPhone` set, kept in the
// launch store beside the host's launches, so the Work list row, the setup
// card and the pending page need nothing new. No host ever sees its launch
// id. A start on another machine is that machine's data: the account leaving
// drops every record (`removeAll`).

// MARK: - What a start runs, and where

/// What a start runs, fixed at Send. Work's new chat and the Hub build it;
/// every call of the start reads only this (`WorkChatStartCalls`).
struct WorkChatStartRequest {
  var provider: String
  var modelId: String
  /// Trimmed; empty sends none.
  var reasoning: String
  var codexFastMode: Bool
  /// A CLI's Fast, nil when the model has no Fast tier.
  var cliFastMode: Bool?
  /// The access pick. A CLI reads its fields for its own launch profile.
  var runtimeMode: String
  var wire: WorkRuntimeWireFields
  var piMetadata: WorkPiModelMetadata?
  var presetId: String?
  var accountId: String?
  var issues: [WorkLaunchIssue]
  /// The person's words, trimmed: a CLI's first input.
  var rawText: String
  /// The words with the attachment note: titles and lane names.
  var opener: String
  /// The CLI's launch profile (`workCliProviderForStart`); nil for a chat.
  var cliProvider: String?
  var namingSurface: WorkAutoLaneNamingSurface
}

/// The machine and project every call of a start goes to, captured at Send.
/// A later switch of the focused machine or of the open project never moves
/// it: the machine-marked project id routes each call (`syncFleetRoute`).
struct WorkChatStartTarget: Equatable {
  /// Nil only when no machine is linked (an offline start).
  var machineKey: String?
  /// The project on that machine.
  var projectId: String?
  var projectRootPath: String?
  /// Another machine's checkout: its chats take that machine's chat scope.
  var remoteRepo: WorkRemoteMachineRepo?

  init(machineKey: String?, projectId: String?, projectRootPath: String?) {
    self.machineKey = machineKey
    self.projectId = projectId.flatMap { nonEmptyTrimmed($0) }
    self.projectRootPath = projectRootPath
    remoteRepo = nil
  }

  init(repo: WorkRemoteMachineRepo) {
    machineKey = repo.machineKey
    projectId = repo.projectId
    projectRootPath = repo.rootPath
    remoteRepo = repo
  }

  /// The project id and root a command carries.
  var commandScope: WorkProjectCommandScope {
    guard let machineKey, let projectId else {
      return WorkProjectCommandScope(projectId: projectId, projectRootPath: projectRootPath)
    }
    return WorkProjectCommandScope(
      projectId: syncFleetMarkedProjectId(machineKey: machineKey, projectId: projectId),
      projectRootPath: projectRootPath
    )
  }
}

/// How far the phone's clock and a machine's may differ when a start looks
/// for what its lost call made.
private let workChatStartClockSlack: TimeInterval = 120

/// When a lost create could have run on its machine: from Send to the time
/// its step failed, each end widened by the clock slack.
struct WorkChatStartWindow: Equatable {
  let from: Date
  let to: Date

  func contains(_ stamp: String?) -> Bool {
    guard let date = workParsedDate(stamp) else { return false }
    return date >= from.addingTimeInterval(-workChatStartClockSlack)
      && date <= to.addingTimeInterval(workChatStartClockSlack)
  }
}

/// What a lookup for a lost create's result found.
enum WorkChatStartFound<Value> {
  /// Nothing in the window: the create never ran, so it runs now.
  case none
  /// Exactly one, with nothing in it yet: this start's.
  case one(Value)
  /// More than one, or one already in use: it can't be told from one
  /// someone else made. Why, for the breadcrumb.
  case unclear(String)
}

/// Whether a first message whose send answer was lost reached its chat.
enum WorkOpenerCheck: Equatable {
  case delivered
  case notDelivered
  /// The chat holds a message this phone can't tell apart. Why, for the breadcrumb.
  case unclear(String)
}

// MARK: - The phone-run machine

/// What a start asks its machine at each step. Every call goes to the
/// start's target, so a Retry, or a step that runs after its page closed,
/// reaches the same machine and project.
struct WorkPhoneLaunchMachine {
  /// Wakes a DAEX Cloud lane's computer and answers its checkout. Nil when
  /// nothing needs waking.
  var wake: (@MainActor () async -> CloudLaneChatRoute)?
  var createLane: @MainActor (WorkPhoneLaunchRun) async throws -> LaneSummary
  /// The lane a lost `lanes.create` answer made inside the window.
  var findLane: @MainActor (WorkPhoneLaunchRun, WorkChatStartWindow) async throws -> WorkChatStartFound<LaneSummary>
  /// Removes a lane this start made (its create answered) before anything ran in it.
  var deleteLane: @MainActor (WorkPhoneLaunchRun, _ laneId: String) async throws -> Void
  var saveFiles: @MainActor (WorkPhoneLaunchRun) async throws -> [AgentChatFileRef]
  var createChat: @MainActor (WorkPhoneLaunchRun) async throws -> AgentChatSessionSummary
  /// The chat a lost `chat.create` answer made inside the window.
  var findChat: @MainActor (WorkPhoneLaunchRun, WorkChatStartWindow) async throws -> WorkChatStartFound<AgentChatSessionSummary>
  /// True when every issue linked.
  var linkIssues: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) async -> Bool
  /// The first message; answers the delivery state its echo shows.
  var send: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) async throws -> String?
  /// Whether a send whose answer was lost reached the chat.
  var openerCheck: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) async throws -> WorkOpenerCheck
  /// A send whose answer was lost did reach the chat: what `send` notes after
  /// its answer (DAEX Cloud's opener proof).
  var openerArrived: @MainActor (WorkPhoneLaunchRun, _ sessionId: String) -> Void
  var startCli: @MainActor (WorkPhoneLaunchRun) async throws -> TerminalSessionSummary
  /// As the page takes the session over: records the chat's machine again
  /// (the focused one may have changed since its create) and answers where
  /// the chat or terminal lives.
  var holdSession: @MainActor (WorkPhoneLaunchRun) -> WorkChatStartTarget?
  /// After the start: lane naming and a list refresh. Never navigates.
  var afterStart: @MainActor (WorkPhoneLaunchRun) async -> Void
}

extension WorkPhoneLaunchMachine {
  /// The real calls, to `target` (or to the checkout a wake answers).
  @MainActor
  static func live(
    sync: SyncService,
    request: WorkChatStartRequest,
    target: WorkChatStartTarget,
    wake: (@MainActor () async -> CloudLaneChatRoute)?,
    refreshLanes: @escaping @MainActor () async -> Void
  ) -> WorkPhoneLaunchMachine {
    let calls = WorkChatStartCalls(sync: sync, request: request)
    func at(_ run: WorkPhoneLaunchRun) -> WorkChatStartTarget {
      run.remoteRepo.map(WorkChatStartTarget.init(repo:)) ?? target
    }
    return WorkPhoneLaunchMachine(
      wake: wake,
      createLane: { run in
        let lane = try await calls.createLane(name: run.plan.newLaneName, target: at(run), commandId: run.laneCommandId)
        await refreshLanes()
        return lane
      },
      findLane: { run, window in
        try await calls.findLane(name: run.plan.newLaneName, window: window, target: at(run))
      },
      deleteLane: { run, laneId in
        try await calls.deleteLane(laneId, target: at(run))
        await refreshLanes()
      },
      saveFiles: { run in
        try await calls.saveFiles(run.plan.files, target: at(run))
      },
      createChat: { run in
        try await calls.createChat(laneId: try run.requireLaneId(), target: at(run), commandId: run.agentCommandId)
      },
      findChat: { run, window in
        try await calls.findChat(laneId: try run.requireLaneId(), window: window, target: at(run))
      },
      linkIssues: { run, sessionId in
        await calls.linkIssues(sessionId: sessionId, target: at(run))
      },
      send: { run, sessionId in
        try await calls.sendOpener(
          sessionId: sessionId,
          text: run.plan.sentText,
          refs: run.refs,
          clientSendId: run.clientSendId,
          target: at(run)
        )
      },
      openerCheck: { run, sessionId in
        try await calls.openerCheck(sessionId: sessionId, clientSendId: run.clientSendId, target: at(run))
      },
      openerArrived: { run, sessionId in
        calls.noteOpenerSent(sessionId: sessionId, target: at(run))
      },
      startCli: { run in
        try await calls.startCli(
          laneId: try run.requireLaneId(),
          laneName: run.laneName,
          refs: run.refs,
          target: at(run),
          commandId: run.agentCommandId
        )
      },
      holdSession: { run in
        let target = at(run)
        if let chat = run.chat { calls.noteChat(chat.sessionId, target: target) }
        return target
      },
      afterStart: { run in
        if let lane = run.createdLane {
          calls.nameLane(lane, fallbackName: run.plan.newLaneName, refs: run.refs, target: at(run), refreshLanes: refreshLanes)
        }
        await refreshLanes()
      }
    )
  }
}

/// Where a page's starts get their machine. Live everywhere: each answer is
/// the one the page read. A DEBUG fixture puts its fake machine here
/// (`WorkPhoneLaunchPreviewMachine`), and nothing else in a start knows it.
struct WorkPhoneLaunchSource {
  /// The checkout a start goes to, from the one the pick names.
  var checkout: @MainActor (_ picked: WorkRemoteMachineRepo?) -> WorkRemoteMachineRepo?
  /// Whether the machine may own the start (`chat.startLaunch`), from what the page read.
  var machineMayOwnStart: @MainActor (_ read: Bool) -> Bool
  /// Whether the start's machine answers now, from what its link says.
  var answers: @MainActor (_ linkSays: Bool) -> Bool
  var makeMachine: @MainActor (
    _ plan: WorkPhoneLaunchPlan,
    _ sync: SyncService,
    _ request: WorkChatStartRequest,
    _ target: WorkChatStartTarget,
    _ wake: (@MainActor () async -> CloudLaneChatRoute)?,
    _ refreshLanes: @escaping @MainActor () async -> Void
  ) -> WorkPhoneLaunchMachine

  static let live = WorkPhoneLaunchSource(
    checkout: { $0 },
    machineMayOwnStart: { $0 },
    answers: { $0 }
  ) { _, sync, request, target, wake, refreshLanes in
    WorkPhoneLaunchMachine.live(sync: sync, request: request, target: target, wake: wake, refreshLanes: refreshLanes)
  }
}

private struct WorkPhoneLaunchSourceKey: EnvironmentKey {
  static let defaultValue = WorkPhoneLaunchSource.live
}

extension EnvironmentValues {
  var workPhoneLaunchSource: WorkPhoneLaunchSource {
    get { self[WorkPhoneLaunchSourceKey.self] }
    set { self[WorkPhoneLaunchSourceKey.self] = newValue }
  }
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
  var provider: String
  var modelId: String
  /// The lane the start runs in; nil makes a new one named `newLaneName`.
  var existingLane: LaneSummary?
  var newLaneName: String
  /// Another machine's checkout; nil for the start's own target. A cloud
  /// lane's computer that must wake first sets `wakeName` and gets its
  /// checkout from the wake.
  var remoteRepo: WorkRemoteMachineRepo?
  var wakeName: String?
  /// The machine the card names beside the agent step, when it is not the focused one.
  var machineName: String?
  /// The project the record is listed under (the Work tab's, or the Hub's pick).
  var projectId: String?
  var projectRootPath: String?
  var originClientId: String?

  /// A chat links the picked issues after its create; a CLI carries them in its own call.
  var linksIssues: Bool { kind == .chat && !issues.isEmpty }
}

/// What the page becomes once the start ends, in place.
struct WorkPhoneLaunchHandOver: Equatable {
  let sessionId: String
  var chat: AgentChatSessionSummary?
  var terminal: TerminalSessionSummary?
  var openingPrompt: String?
  var deliveryState: String?
  var attachments: [AgentChatFileRef] = []
  /// The machine and project the session lives on.
  var home: WorkChatStartTarget?

  /// The terminal streamed from its own machine when that machine is not
  /// the focused one; nil when the focused connection serves it.
  func remoteTerminal(focusedMachineKey: String?) -> WorkRemoteTerminalContext? {
    guard let terminal, let home, let machineKey = home.machineKey, machineKey != focusedMachineKey,
          let projectId = home.projectId
    else { return nil }
    return WorkRemoteTerminalContext(
      machineKey: machineKey,
      projectId: projectId,
      rootPath: home.projectRootPath ?? "",
      session: terminal
    )
  }
}

/// How a terminal a start just made opens: the focused machine's in place,
/// another machine's streamed from it, or (that machine's link can't stream
/// terminals) through its row, which focuses the machine.
enum WorkStartedTerminalOpening {
  case focused
  case streamed(WorkRemoteTerminalContext)
  /// Through its row, under its machine-tagged lane id.
  case throughRow(laneId: String)
}

extension WorkPhoneLaunchHandOver {
  /// How its terminal opens, on Work and in the Hub alike. Its machine is the
  /// one the start ran on, not the one focused now: the focus may have moved.
  /// Nil when it is no terminal, or names no machine.
  @MainActor
  func terminalOpening(sync: SyncService) -> WorkStartedTerminalOpening? {
    guard let terminal, home?.machineKey != nil else { return nil }
    guard let remote = remoteTerminal(focusedMachineKey: sync.focusedMachineKey) else { return .focused }
    if sync.machineFleet?.connection(for: remote.machineKey)?.canStreamTerminals == true {
      return .streamed(remote)
    }
    return .throughRow(laneId: workParseRemoteLaneId(terminal.laneId) == nil
      ? workRemoteLaneId(machineKey: remote.machineKey, laneId: terminal.laneId)
      : terminal.laneId)
  }
}

/// A step whose answer was lost and whose result could not be read back:
/// running it again could do it twice, so the card offers no Retry.
struct WorkPhoneLaunchUncheckedError: LocalizedError {
  let message: String
  /// What could not be read or told apart, for the breadcrumb.
  var cause: String
  var errorDescription: String? { message }
}

/// A read that checks a lost answer failed. Nothing new ran, and the lost
/// answer's flag stays set, so the card keeps Retry, which reads again.
struct WorkPhoneLaunchLookupError: LocalizedError {
  let message: String
  let underlying: Error
  var errorDescription: String? { message }
}

// MARK: - The run

/// One start the phone runs. Lives in `WorkPhoneLaunches` until the account
/// leaves or the person discards it, so leaving its page never stops it.
@MainActor
final class WorkPhoneLaunchRun {
  let launchId: String
  let plan: WorkPhoneLaunchPlan
  private let machine: WorkPhoneLaunchMachine
  private weak var store: ChatLaunchStore?
  let startedAt = Date()

  /// The checkout the start runs in (set by the wake for a cloud lane).
  private(set) var remoteRepo: WorkRemoteMachineRepo?
  private(set) var laneId: String?
  /// The lane this start made, while it still exists.
  private(set) var createdLane: LaneSummary?
  /// The lane was found after a lost create answer, not answered to this
  /// phone: it may be someone else's, so the start never deletes it.
  private var laneAdopted = false
  private(set) var refs: [AgentChatFileRef] = []
  private(set) var chat: AgentChatSessionSummary?
  private(set) var terminal: TerminalSessionSummary?
  private(set) var handOver: WorkPhoneLaunchHandOver?
  /// One id for the first message, so a Retry after a lost answer is sent
  /// once on a host that keeps send ids.
  let clientSendId = UUID().uuidString.lowercased()
  /// The command ids of this start's creates: `lanes.create`, and
  /// `chat.create` or the CLI start. A machine keeps each id's answer (30
  /// minutes), and a repeat with the same args waits for or replays it, so a
  /// Retry after a lost answer sends the same id and gets the first create's
  /// lane or chat, never a second. Renewed when the machine answered the
  /// create with an error (it would replay that error), and both when the
  /// lane is dropped (the next lane is new, and the chat names it).
  private(set) var laneCommandId = UUID().uuidString.lowercased()
  private(set) var agentCommandId = UUID().uuidString.lowercased()
  /// The files as the bubble shows them now: the phone's own copies until
  /// they are on the machine.
  private var shownFileRefs: [AgentChatFileRef]
  private var running = false
  private var deliveryState: String?
  /// A step's answer was lost: the step may have happened. Its Retry looks
  /// for what it made, between Send and this time, before doing it again.
  private var laneAnswerLostAt: Date?
  private var chatAnswerLostAt: Date?
  private var sendAnswerLost = false

  init(launchId: String, plan: WorkPhoneLaunchPlan, machine: WorkPhoneLaunchMachine, store: ChatLaunchStore, pendingFileRefs: [AgentChatFileRef]) {
    self.launchId = launchId
    self.plan = plan
    self.machine = machine
    self.store = store
    self.shownFileRefs = pendingFileRefs
    self.remoteRepo = plan.remoteRepo
    self.laneId = plan.existingLane?.id
  }

  var laneName: String { createdLane?.name ?? plan.existingLane?.displayName ?? plan.newLaneName }

  func requireLaneId() throws -> String {
    guard let laneId else { throw workPhoneLaunchError("The lane isn't ready.") }
    return laneId
  }

  /// The stages true for this start, in the order they run.
  static func stages(for plan: WorkPhoneLaunchPlan) -> [ChatLaunchStageId] {
    var stages: [ChatLaunchStageId] = []
    if plan.wakeName != nil { stages.append(.connect) }
    if plan.existingLane == nil { stages.append(.lane) }
    if !plan.files.isEmpty { stages.append(.files) }
    stages.append(.agent)
    if plan.kind == .chat {
      if plan.linksIssues { stages.append(.issues) }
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
        // Discarded, or the account left, while the call ran: a lane this
        // start made with nothing in it goes now, once.
        guard store.snapshot(launchId: launchId)?.phase == .running else {
          if chat == nil, terminal == nil { await dropCreatedLane() }
          return
        }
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
        // A lane named without its computer (the Hub's) is that computer's.
        if let laneId, workParseRemoteLaneId(laneId) == nil {
          self.laneId = workRemoteLaneId(machineKey: repo.machineKey, laneId: laneId)
        }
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
      let (lane, adopted) = try await laneOfThisStart()
      createdLane = lane
      laneAdopted = adopted
      laneId = lane.id
      store?.update(launchId: launchId) { snapshot in
        snapshot.laneId = lane.id
        snapshot.laneName = lane.name
        snapshot.branchRef = lane.branchRef
        snapshot.laneCreated = true
      }
    case .files:
      let saved = try await machine.saveFiles(self)
      // The bubble's images move to the machine's paths, so it never loads
      // them again.
      WorkPendingUploadPreviewStore.shared.move(shownFileRefs, to: saved)
      shownFileRefs = saved
      refs = saved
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
        let summary = try await chatOfThisStart()
        chat = summary
        store?.update(launchId: launchId) { snapshot in
          snapshot.sessionId = summary.sessionId
          snapshot.sessionCreated = true
        }
      }
    case .issues:
      guard let chat else { return false }
      let linked = await machine.linkIssues(self, chat.sessionId)
      if !linked {
        CrashReporting.breadcrumb("work.start", message: "issue link failed", data: ["launch": launchId])
      }
      return !linked
    case .send:
      guard let chat else { return false }
      if sendAnswerLost {
        // Cleared once the check answers: a failed read keeps it, so the
        // Retry checks again before it sends.
        let reached = try await openerReachedChat(chat.sessionId)
        sendAnswerLost = false
        if reached {
          deliveryState = nil
          // What the lost send's answer would have noted.
          machine.openerArrived(self, chat.sessionId)
          return false
        }
      }
      deliveryState = try await machine.send(self, chat.sessionId)
    default:
      break
    }
    return false
  }

  /// A new lane, or the one a lost create answer made (adopted: true).
  private func laneOfThisStart() async throws -> (LaneSummary, adopted: Bool) {
    if let lostAt = laneAnswerLostAt {
      let message = "Couldn't check whether the lane was made."
      let found: WorkChatStartFound<LaneSummary>
      do {
        found = try await machine.findLane(self, WorkChatStartWindow(from: startedAt, to: lostAt))
      } catch {
        throw WorkPhoneLaunchLookupError(message: message, underlying: error)
      }
      switch found {
      case .none:
        laneAnswerLostAt = nil
      case .one(let lane):
        laneAnswerLostAt = nil
        return (lane, true)
      case .unclear(let cause):
        throw WorkPhoneLaunchUncheckedError(message: message, cause: cause)
      }
    }
    return (try await machine.createLane(self), false)
  }

  /// A new chat, or the one a lost create answer made.
  private func chatOfThisStart() async throws -> AgentChatSessionSummary {
    if let lostAt = chatAnswerLostAt {
      let message = "Couldn't check whether the chat was made."
      let found: WorkChatStartFound<AgentChatSessionSummary>
      do {
        found = try await machine.findChat(self, WorkChatStartWindow(from: startedAt, to: lostAt))
      } catch {
        throw WorkPhoneLaunchLookupError(message: message, underlying: error)
      }
      switch found {
      case .none:
        chatAnswerLostAt = nil
      case .one(let chat):
        chatAnswerLostAt = nil
        return chat
      case .unclear(let cause):
        throw WorkPhoneLaunchUncheckedError(message: message, cause: cause)
      }
    }
    return try await machine.createChat(self)
  }

  private func openerReachedChat(_ sessionId: String) async throws -> Bool {
    let message = "Couldn't check whether the message was sent."
    let check: WorkOpenerCheck
    do {
      check = try await machine.openerCheck(self, sessionId)
    } catch {
      throw WorkPhoneLaunchLookupError(message: message, underlying: error)
    }
    switch check {
    case .delivered: return true
    case .notDelivered: return false
    case .unclear(let cause): throw WorkPhoneLaunchUncheckedError(message: message, cause: cause)
    }
  }

  private func fail(_ stage: ChatLaunchStageId, error: Error) async {
    let queued = error is QueuedRemoteCommandError
    let uncheckedError = error as? WorkPhoneLaunchUncheckedError
    let unchecked = uncheckedError != nil
    // A lookup's read failed: the lost answer it checks stays lost.
    let lookupError = error as? WorkPhoneLaunchLookupError
    let lookupFailed = lookupError != nil
    let answerLost = !queued && !lookupFailed && workPhoneLaunchAnswerLost(error)
    if answerLost {
      // The latest lost answer ends the window its Retry looks in.
      switch stage {
      case .lane: laneAnswerLostAt = Date()
      case .agent: chatAnswerLostAt = plan.kind == .chat ? Date() : nil
      case .send: sendAnswerLost = true
      default: break
      }
    } else if !queued, !lookupFailed, !unchecked {
      // The machine answered the create with an error, which its ledger
      // keeps under the id: a Retry is a new create, under a new id.
      switch stage {
      case .lane: laneCommandId = UUID().uuidString.lowercased()
      case .agent: agentCommandId = UUID().uuidString.lowercased()
      default: break
      }
    }
    // A CLI whose start answer was lost may run already: a second start
    // would make a second one, and its lane stays. A chat whose create
    // answer is still lost (its check failed or was unclear) keeps it too.
    let agentMayExist = stage == .agent && (answerLost || unchecked || lookupFailed)
    let blocked = queued || unchecked || (answerLost && stage == .agent && plan.kind == .cli)
    let message = queued || unchecked || lookupFailed ? error.localizedDescription : workPhoneLaunchFailureMessage(error)
    CrashReporting.breadcrumb("work.start", message: "start failed", data: [
      "launch": launchId,
      "stage": stage.rawValue,
      "kind": plan.kind == .cli ? "cli" : "chat",
      "error": String(describing: lookupError?.underlying ?? error),
      "cause": uncheckedError?.cause ?? "",
    ])
    // Nothing runs in the lane this start made: it goes. A Retry makes it again.
    if chat == nil, terminal == nil, !queued, !agentMayExist {
      await dropCreatedLane()
    }
    store?.update(launchId: launchId) { snapshot in
      if let index = snapshot.stages.firstIndex(where: { $0.id == stage }) {
        snapshot.stages[index].status = .failed
        snapshot.stages[index].endedAt = workPhoneLaunchNow()
        snapshot.stages[index].error = message
      }
      snapshot.phase = .failed
      snapshot.error = message
      snapshot.retryBlocked = blocked
      snapshot.updatedAt = workPhoneLaunchNow()
    }
  }

  /// Deletes the lane this start made, and with it every value and stage
  /// that lived in it (saved files, a lost answer's flags): a Retry then
  /// makes the lane and everything after it again. A lane found after a
  /// lost create answer is only forgotten: the phone deletes only a lane
  /// whose create answer it got.
  private func dropCreatedLane() async {
    guard let created = createdLane else { return }
    if !laneAdopted {
      do {
        try await machine.deleteLane(self, created.id)
      } catch {
        CrashReporting.capture(error, context: ["area": "work.start.lane_cleanup", "launch": launchId])
      }
    }
    createdLane = nil
    laneAdopted = false
    // The next lane is a new one, and the chat or CLI names it.
    laneCommandId = UUID().uuidString.lowercased()
    agentCommandId = UUID().uuidString.lowercased()
    laneId = plan.existingLane?.id
    refs = []
    chatAnswerLostAt = nil
    sendAnswerLost = false
    store?.update(launchId: launchId) { snapshot in
      snapshot.laneId = workPhoneLaunchPlaceholderLaneId(launchId)
      snapshot.laneName = self.plan.newLaneName
      snapshot.branchRef = nil
      snapshot.laneCreated = false
      // The cloud computer a wake connected is not in the lane.
      for index in snapshot.stages.indices where snapshot.stages[index].id != .connect {
        snapshot.stages[index] = ChatLaunchStage(id: snapshot.stages[index].id, status: .pending, detail: snapshot.stages[index].detail)
      }
    }
  }

  /// The start ended with its chat or terminal: the page becomes it, and
  /// the record is done, whether or not its page is on screen.
  private func complete(deliveryState: String?, openingPrompt: String) async {
    guard let store, chat != nil || terminal != nil else { return }
    let home = machine.holdSession(self)
    if let terminal {
      handOver = WorkPhoneLaunchHandOver(sessionId: terminal.id, terminal: terminal, home: home)
    } else if let chat {
      let trimmed = openingPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
      handOver = WorkPhoneLaunchHandOver(
        sessionId: chat.sessionId,
        chat: chat,
        openingPrompt: trimmed.isEmpty ? nil : trimmed,
        deliveryState: deliveryState,
        attachments: refs,
        home: home
      )
    }
    // The hand-over is set first: the page reads it in the same update.
    store.update(launchId: launchId) { snapshot in
      snapshot.phase = .completed
      snapshot.agentStarted = true
      snapshot.endedAt = workPhoneLaunchNow()
      snapshot.updatedAt = workPhoneLaunchNow()
    }
    WorkPhoneLaunches.shared.finish(launchId: launchId, store: store)
    await machine.afterStart(self)
  }

  // MARK: Actions

  /// Runs again from the failed stage, on the same machine and project.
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

  /// The lane the card's Open lane shows: another machine's under its
  /// machine-tagged id.
  func openableLaneId(focusedMachineKey: String?, target: WorkChatStartTarget?) -> String? {
    guard let laneId, workParseRemoteLaneId(laneId) == nil else { return laneId }
    guard let machineKey = remoteRepo?.machineKey ?? target?.machineKey, machineKey != focusedMachineKey else { return laneId }
    return workRemoteLaneId(machineKey: machineKey, laneId: laneId)
  }

  /// Ends the record. Offered only once the start stopped.
  func discard() {
    store?.update(launchId: launchId) { snapshot in
      snapshot.phase = .cancelled
      snapshot.updatedAt = workPhoneLaunchNow()
    }
    WorkPendingUploadPreviewStore.shared.release(shownFileRefs)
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

// MARK: - Every start

/// Every start the phone runs, by launch id.
@MainActor
final class WorkPhoneLaunches {
  static let shared = WorkPhoneLaunches()
  private var runs: [String: WorkPhoneLaunchRun] = [:]
  /// Where each run's calls go, for the card's Open lane.
  private var targets: [String: WorkChatStartTarget] = [:]
  /// Hand-overs a page already showed: the record is gone, and a page made
  /// again under the launch id still shows the chat or terminal.
  private var finished: [String: WorkPhoneLaunchHandOver] = [:]

  private init() {}

  /// Lists the start and runs it. Answers the record the caller opens at once.
  @discardableResult
  func begin(_ plan: WorkPhoneLaunchPlan, machine: WorkPhoneLaunchMachine, target: WorkChatStartTarget?, store: ChatLaunchStore) -> ChatLaunchSnapshot {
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
    targets[launchId] = target
    store.insertOptimistic(snapshot, projectId: plan.projectId, projectRootPath: plan.projectRootPath, provider: plan.provider)
    Task { @MainActor in await run.run() }
    return snapshot
  }

  func run(launchId: String) -> WorkPhoneLaunchRun? { runs[launchId] }

  func target(launchId: String) -> WorkChatStartTarget? { targets[launchId] }

  /// What the page under this launch id becomes. Only a launch id names it:
  /// a route under the real chat or terminal id is that session already.
  func handOver(launchId: String) -> WorkPhoneLaunchHandOver? {
    runs[launchId]?.handOver ?? finished[launchId]
  }

  /// The start handed over its chat or terminal: the record has done its
  /// work, and a page under the launch id shows the session from here on.
  func finish(launchId: String, store: ChatLaunchStore) {
    guard let handOver = runs[launchId]?.handOver else { return }
    finished[launchId] = handOver
    runs.removeValue(forKey: launchId)
    targets.removeValue(forKey: launchId)
    store.remove(launchId: launchId)
  }

  /// Ends a start that stopped (the card's Discard, the row's Delete).
  /// Deletes nothing on the machine. False while it still runs: its calls
  /// can't be taken back mid-way.
  @discardableResult
  func discard(launchId: String, store: ChatLaunchStore) -> Bool {
    guard store.snapshot(launchId: launchId)?.phase != .running else { return false }
    targets.removeValue(forKey: launchId)
    if let run = runs.removeValue(forKey: launchId) {
      run.discard()
    } else {
      store.remove(launchId: launchId)
    }
    return true
  }

  /// The account left: its machines' starts go with it, on screen too. A
  /// stage still on the wire finds its record gone and stops there.
  func removeAll(store: ChatLaunchStore) {
    runs = [:]
    targets = [:]
    finished = [:]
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

/// The call may have happened on the machine: its answer never came.
private func workPhoneLaunchAnswerLost(_ error: Error) -> Bool {
  error is AmbiguousChatCreationError || isSyncRequestTimeoutError(error) || isSyncConnectionRetiredError(error)
}

private func workPhoneLaunchError(_ message: String) -> NSError {
  NSError(domain: "ADE", code: 47, userInfo: [NSLocalizedDescriptionKey: message])
}

private func workPhoneLaunchNow() -> String {
  chatLaunchTimestampFormatter.string(from: Date())
}
