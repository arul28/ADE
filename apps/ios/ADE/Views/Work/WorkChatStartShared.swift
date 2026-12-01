import SwiftUI

// What Work's new chat and the Hub's composer share when Send starts
// something: the request they build, the calls a start makes (the phone-run
// machine's and the start in one go's, when a machine's link is down), and
// DAEX Cloud's checks before a start through the account.
// Each screen maps the answers to its own page, toast and draft.

// MARK: - The request

extension WorkChatStartRequest {
  /// A start's request from a new-chat composer, fixed at Send. Throws when
  /// a CLI start has no launch profile for the model.
  @MainActor
  static func composer(
    provider: String,
    modelId: String,
    reasoningEffort: String,
    codexFastMode: Bool,
    fastModeSupported: Bool,
    runtimeMode: String,
    copilotContextTier: String?,
    copilotAutoTier: String?,
    modelOption: WorkModelOption?,
    presetId: String?,
    accountId: String?,
    issues: [WorkLaunchIssue],
    rawText: String,
    opener: String,
    cli: Bool,
    namingSurface: WorkAutoLaneNamingSurface
  ) throws -> WorkChatStartRequest {
    let cliProvider: String? = try cli ? workCliProviderForStart(modelId: modelId, provider: provider) : nil
    return WorkChatStartRequest(
      provider: provider,
      modelId: modelId,
      reasoning: reasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines),
      codexFastMode: codexFastMode,
      cliFastMode: fastModeSupported ? codexFastMode : nil,
      runtimeMode: runtimeMode,
      wire: workRuntimeWireFields(
        provider: provider,
        mode: runtimeMode,
        copilotContextTier: copilotContextTier,
        copilotAutoTier: copilotAutoTier
      ),
      piMetadata: workResolvedPiModelMetadata(
        modelId: modelId,
        profileId: modelOption?.piProfileId,
        providerId: modelOption?.piProviderId,
        piModelId: modelOption?.piModelId
      ),
      presetId: presetId,
      accountId: accountId,
      issues: issues,
      rawText: rawText,
      opener: opener,
      cliProvider: cliProvider,
      namingSurface: namingSurface
    )
  }
}

// MARK: - The calls

/// The calls of one start: the phone-run machine below and the offline
/// starts of Work and the Hub make the same ones, each to its `target`.
@MainActor
struct WorkChatStartCalls {
  let sync: SyncService
  let request: WorkChatStartRequest

  /// `commandId`: the start's id for this create, sent again on its Retry
  /// (`WorkPhoneLaunchRun.laneCommandId`); nil makes a new one.
  func createLane(name: String, target: WorkChatStartTarget, commandId: String? = nil) async throws -> LaneSummary {
    let scope = target.commandScope
    return try await sync.createLane(
      name: name,
      description: request.opener.isEmpty ? "" : String(request.opener.prefix(280)),
      autoNamedBranch: true,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath,
      setUpLane: true,
      commandId: commandId
    )
  }

  func deleteLane(_ laneId: String, target: WorkChatStartTarget) async throws {
    let scope = target.commandScope
    try await sync.deleteLane(laneId, targetProjectId: scope.projectId, targetProjectRootPath: scope.projectRootPath)
  }

  func saveFiles(_ files: [WorkChatInputAttachment], target: WorkChatStartTarget) async throws -> [AgentChatFileRef] {
    let scope = target.commandScope
    return try await workChatSaveInputAttachments(
      files,
      syncService: sync,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
  }

  func createChat(laneId: String, target: WorkChatStartTarget, commandId: String? = nil) async throws -> AgentChatSessionSummary {
    let scope = target.commandScope
    let wire = request.wire
    let summary = try await sync.createChatSession(
      laneId: laneId,
      provider: request.provider,
      model: request.modelId,
      reasoningEffort: request.reasoning.isEmpty ? nil : request.reasoning,
      // The independent preference; capability checks belong to the host.
      codexFastMode: request.codexFastMode,
      piProfileId: request.piMetadata?.profileId,
      piProviderId: request.piMetadata?.providerId,
      piModelId: request.piMetadata?.modelId,
      permissionMode: wire.permissionWord,
      interactionMode: wire.interactionMode,
      claudePermissionMode: wire.claudePermissionMode,
      codexApprovalPolicy: wire.codexApprovalPolicy,
      codexSandbox: wire.codexSandbox,
      codexConfigSource: wire.codexConfigSource,
      opencodePermissionMode: wire.opencodePermissionMode,
      droidPermissionMode: wire.droidPermissionMode,
      musePermissionMode: wire.musePermissionMode,
      copilotPermissionMode: wire.copilotPermissionMode,
      copilotContextTier: wire.copilotContextTier,
      copilotAutoTier: wire.copilotAutoTier,
      devinPermissionMode: wire.devinPermissionMode,
      cursorModeId: wire.cursorModeId,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath,
      pendingDisplayName: request.opener,
      presetId: request.presetId,
      instanceId: request.accountId,
      commandId: commandId
    )
    noteChat(summary.sessionId, target: target)
    return summary
  }

  /// Records the chat's machine and project, so its page's reads, sends and
  /// stream go there whichever machine is focused later. On the focused
  /// machine, in the open project, this records nothing (the chat is the
  /// focused connection's); in another project there, that project.
  func noteChat(_ sessionId: String, target: WorkChatStartTarget) {
    guard let machineKey = target.machineKey, let projectId = target.projectId else { return }
    sync.setRemoteMachineChatScope(
      sessionId: sessionId,
      machineKey: machineKey,
      projectId: projectId,
      projectRootPath: target.projectRootPath
    )
  }

  /// The chat a lost `chat.create` answer made: the one chat in the lane on
  /// the same provider and model made inside `window`, while no message is
  /// in it yet. Two such chats, or one already in use, can't be told apart
  /// from a chat someone else made: unclear. Throws when a read fails.
  func findChat(laneId: String, window: WorkChatStartWindow, target: WorkChatStartTarget) async throws -> WorkChatStartFound<AgentChatSessionSummary> {
    let scope = target.commandScope
    let chats = try await sync.listChatSessions(
      laneId: laneId,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
    let matches = chats.filter { chat in
      providerFamilyKey(chat.provider) == providerFamilyKey(request.provider)
        && workModelIdsEquivalent(chat.modelId ?? chat.model, request.modelId)
        && window.contains(chat.startedAt)
    }
    guard let only = matches.first else { return .none }
    guard matches.count == 1 else { return .unclear("\(matches.count) chats match") }
    guard only.currentTurnStartedAt == nil, (only.lastOutputPreview ?? "").isEmpty else { return .unclear("the chat has run") }
    let sendIds = try await sync.fetchUserMessageSendIds(
      sessionId: only.sessionId,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
    guard sendIds.isEmpty else { return .unclear("the chat has messages") }
    noteChat(only.sessionId, target: target)
    return .one(only)
  }

  /// The lane a lost `lanes.create` answer made: the one lane named as the
  /// start names it, made inside `window`, while nothing runs in it yet.
  /// Throws when a read fails.
  func findLane(name: String, window: WorkChatStartWindow, target: WorkChatStartTarget) async throws -> WorkChatStartFound<LaneSummary> {
    let scope = target.commandScope
    let lanes = try await sync.fetchLaneSummaries(targetProjectId: scope.projectId, targetProjectRootPath: scope.projectRootPath)
    let matches = lanes.filter { $0.name == name && window.contains($0.createdAt) }
    guard let only = matches.first else { return .none }
    guard matches.count == 1 else { return .unclear("\(matches.count) lanes match") }
    let sessions = try await sync.laneSessionCount(
      laneId: only.id,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
    guard sessions == 0 else { return .unclear("the lane has sessions") }
    return .one(only)
  }

  /// Records the picked issues on the chat (and its lane). A failed link
  /// never costs the chat; false makes the step warn.
  func linkIssues(sessionId: String, target: WorkChatStartTarget) async -> Bool {
    let scope = target.commandScope
    return await workLinkLaunchIssues(
      request.issues,
      sessionId: sessionId,
      syncService: sync,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
  }

  /// The first message. Answers the state the chat's echo shows ("queued",
  /// or nil once sent).
  func sendOpener(
    sessionId: String,
    text: String,
    refs: [AgentChatFileRef],
    clientSendId: String,
    target: WorkChatStartTarget
  ) async throws -> String? {
    let scope = target.commandScope
    let delivery = try await sync.sendChatMessage(
      sessionId: sessionId,
      text: text,
      attachments: refs.isEmpty ? nil : refs,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath,
      clientSendId: clientSendId
    )
    noteOpenerSent(sessionId: sessionId, target: target)
    if case .queued = delivery { return "queued" }
    return nil
  }

  /// Pricing v3: the opener is that chat's proof on a DAEX Cloud computer.
  /// An account call (no pin), under the chat's fixed `<chat>:opening`
  /// message id, which the server counts once.
  func noteOpenerSent(sessionId: String, target: WorkChatStartTarget) {
    cloudNoteOpeningMessageSent(machineKey: target.machineKey, chatId: sessionId, sync: sync)
  }

  /// Whether the chat holds the first message sent under `clientSendId`. A
  /// message with no send id (an older host keeps none) can't be told from
  /// someone else's: unclear, never delivered. Throws when the chat can't be
  /// read.
  func openerCheck(sessionId: String, clientSendId: String, target: WorkChatStartTarget) async throws -> WorkOpenerCheck {
    let scope = target.commandScope
    let sendIds = try await sync.fetchUserMessageSendIds(
      sessionId: sessionId,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath
    )
    if sendIds.contains(where: { $0 == clientSendId }) { return .delivered }
    if sendIds.contains(where: { $0 == nil }) { return .unclear("a message has no send id") }
    return .notDelivered
  }

  func startCli(laneId: String, laneName: String, refs: [AgentChatFileRef], target: WorkChatStartTarget, commandId: String? = nil) async throws -> TerminalSessionSummary {
    let scope = target.commandScope
    let cliProvider = request.cliProvider ?? request.provider
    // The CLI's own launch profile reads the access pick, not the chat's.
    let wire = workRuntimeWireFields(provider: cliProvider, mode: request.runtimeMode)
    let title = workCliInitialSessionTitle(provider: cliProvider, opener: request.opener)
    let result = try await sync.startCliSession(
      laneId: laneId,
      provider: cliProvider,
      permissionMode: wire.cliPermissionWord,
      droidPermissionMode: wire.droidPermissionMode,
      musePermissionMode: wire.musePermissionMode,
      devinPermissionMode: wire.devinCliPermissionMode,
      title: title,
      initialInput: workLaunchCliInitialInput(text: request.rawText, attachments: refs, issues: request.issues),
      modelId: request.modelId,
      reasoningEffort: workCliSupportsReasoningSelection(provider: cliProvider) && !request.reasoning.isEmpty ? request.reasoning : nil,
      fastMode: request.cliFastMode,
      presetId: request.presetId,
      instanceId: request.accountId,
      linearIssues: request.issues.compactMap(\.linearIssue),
      cols: 48,
      rows: 24,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.projectRootPath,
      commandId: commandId
    )
    return result.session ?? TerminalSessionSummary(
      id: result.sessionId,
      laneId: laneId,
      laneName: laneName,
      ptyId: result.ptyId,
      tracked: true,
      pinned: false,
      manuallyNamed: nil,
      goal: request.opener.isEmpty ? nil : request.opener,
      toolType: workCliToolType(provider: cliProvider),
      title: title,
      status: "running",
      startedAt: workDateFormatter.string(from: Date()),
      endedAt: nil,
      exitCode: nil,
      transcriptPath: "",
      headShaStart: nil,
      headShaEnd: nil,
      lastOutputPreview: nil,
      summary: nil,
      runtimeState: "running",
      resumeCommand: nil,
      resumeMetadata: nil,
      chatIdleSinceAt: nil
    )
  }

  /// Desktop-parity naming of a lane the start made: the fallback name now,
  /// the machine's model's name later. Runs on its own; never blocks.
  func nameLane(_ lane: LaneSummary, fallbackName: String, refs: [AgentChatFileRef], target: WorkChatStartTarget, refreshLanes: @escaping @MainActor () async -> Void) {
    let scope = target.commandScope
    let sync = sync
    let request = request
    Task {
      await workRunAutoLaneAiRename(
        laneId: lane.id,
        opener: request.opener,
        fallbackName: fallbackName,
        modelId: request.modelId,
        temporaryBranch: lane.branchRef,
        attachments: refs,
        syncService: sync,
        surface: request.namingSurface,
        targetProjectId: scope.projectId,
        targetProjectRootPath: scope.projectRootPath,
        refreshLanes: refreshLanes
      )
    }
  }
}

// MARK: - In one go

/// What a start that ran in one go ended with.
enum WorkChatStartOutcome {
  /// The chat runs with its first message.
  case chat(AgentChatSessionSummary, lane: LaneSummary, sentText: String, deliveryState: String?, refs: [AgentChatFileRef])
  case cli(TerminalSessionSummary, lane: LaneSummary)
  /// The sync queue holds a step until the link is back. `consumesDraft`: a
  /// queued CLI start carries the first input itself, so the draft goes.
  case queued(QueuedRemoteCommandError, consumesDraft: Bool)
  /// The chat's create answer was lost, so it may exist: its lane and the
  /// draft stay until the list shows it.
  case maybeCreated(AmbiguousChatCreationError)
  /// The chat exists but a later step failed: it opens with the message
  /// marked failed and the words back in the composer, never sent again.
  case chatSendFailed(AgentChatSessionSummary, lane: LaneSummary, refs: [AgentChatFileRef], error: Error)
  /// Nothing started; a lane this start made is gone again.
  case failed(Error)
}

extension WorkChatStartCalls {
  /// A start on the focused machine while its link is down: every call
  /// goes in one go to `target`, and the sync queue keeps what it can't
  /// send yet. A lane this start made is named once something runs in it,
  /// and deleted when nothing does (its create answered here).
  func runInOneGo(
    files: [WorkChatInputAttachment],
    existingLane: LaneSummary?,
    laneName: String,
    target: WorkChatStartTarget,
    area: String,
    refreshLanes: @escaping @MainActor () async -> Void
  ) async -> WorkChatStartOutcome {
    var createdLane: LaneSummary?
    var refs: [AgentChatFileRef] = []
    var started: (chat: AgentChatSessionSummary, lane: LaneSummary)?
    func nameCreatedLane() {
      guard let createdLane else { return }
      nameLane(createdLane, fallbackName: laneName, refs: refs, target: target, refreshLanes: refreshLanes)
    }
    do {
      let lane: LaneSummary
      if let existingLane {
        lane = existingLane
      } else {
        lane = try await createLane(name: laneName, target: target)
        createdLane = lane
        await refreshLanes()
      }
      refs = try await saveFiles(files, target: target)
      if request.cliProvider != nil {
        let terminal = try await startCli(laneId: lane.id, laneName: lane.name, refs: refs, target: target)
        nameCreatedLane()
        return .cli(terminal, lane: lane)
      }
      let chat = try await createChat(laneId: lane.id, target: target)
      started = (chat, lane)
      if !request.issues.isEmpty, !(await linkIssues(sessionId: chat.sessionId, target: target)) {
        CrashReporting.breadcrumb(area, message: "issue link failed", data: ["chat": chat.sessionId])
      }
      let sentText = workLaunchChatOpener(request.opener, issues: request.issues)
      let state = try await sendOpener(
        sessionId: chat.sessionId,
        text: sentText,
        refs: refs,
        clientSendId: UUID().uuidString.lowercased(),
        target: target
      )
      nameCreatedLane()
      return .chat(chat, lane: lane, sentText: sentText, deliveryState: state, refs: refs)
    } catch let error as QueuedRemoteCommandError {
      let consumesDraft = request.cliProvider != nil
      if consumesDraft { nameCreatedLane() }
      return .queued(error, consumesDraft: consumesDraft)
    } catch let error as AmbiguousChatCreationError {
      return .maybeCreated(error)
    } catch {
      CrashReporting.breadcrumb(area, message: "start failed", data: ["error": String(describing: error)])
      if let started {
        nameCreatedLane()
        return .chatSendFailed(started.chat, lane: started.lane, refs: refs, error: error)
      }
      if let createdLane {
        do {
          try await deleteLane(createdLane.id, target: target)
        } catch {
          CrashReporting.capture(error, context: ["area": "\(area).lane_cleanup"])
        }
        await refreshLanes()
      }
      return .failed(error)
    }
  }
}

// MARK: - DAEX Cloud

/// One file a start through the DAEX Cloud account uploads.
typealias CloudLaunchUploadFile = (name: String, contentType: String, data: Data)

extension NewChatCloudPick {
  /// Why a start through the account can't begin, before anything runs: no
  /// time left at its size, a CLI or a sign-in only the desktop can make,
  /// or a prompt the account refuses.
  func refusal(opener: String, cloudStore: AccountCloudStore) -> String? {
    cloudStore.startRefusal(startSize) ?? sendRefusal ?? cloudLaunchPromptRefusal(opener)
  }

  /// The files a start through the account uploads, from the bytes on this
  /// phone, or the sentence for one that lives only on the machine that
  /// saved its draft.
  static func uploadFiles(_ attachments: [WorkChatInputAttachment]) -> Result<[CloudLaunchUploadFile], CloudLaunchFileRefusal> {
    var files: [CloudLaunchUploadFile] = []
    for attachment in attachments {
      guard let data = attachment.uploadData ?? attachment.image?.jpegData(compressionQuality: 0.85) else {
        return .failure(CloudLaunchFileRefusal(
          message: "\(attachment.filename) is on the machine that saved this draft. Remove it and attach it again to send it to \(Brand.cloudName)."
        ))
      }
      files.append((
        name: attachment.filename,
        contentType: attachment.uploadData == nil ? "image/jpeg" : attachment.mimeType,
        data: data
      ))
    }
    return .success(files)
  }
}

struct CloudLaunchFileRefusal: Error {
  let message: String
}
