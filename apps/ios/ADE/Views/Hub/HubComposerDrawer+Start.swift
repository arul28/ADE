import SwiftUI

// How the Hub's composer starts what Send asks for, as Work's new chat does
// (`WorkNewChatScreen+Start.swift`): through DAEX Cloud's account, by the
// machine itself, step by step on this phone, or offline in one go.

extension HubInlineComposer {
  /// Where a Hub start goes once DAEX Cloud's pick is read.
  enum StartRoute {
    /// Handled here (a start through the account, or a refusal); its answer.
    case done(Bool)
    /// The picked machine and project.
    case picked
    /// A cloud lane's computer: known now, or woken as the start's first step.
    case cloudLane(RemoteRosterLane, repo: WorkRemoteMachineRepo?, wake: (@MainActor () async -> CloudLaneChatRoute)?)
  }

  @MainActor
  func submit(
    opener rawOpener: String,
    attachments inputAttachments: [WorkChatInputAttachment],
    issues: [WorkLaunchIssue]
  ) async -> Bool {
    let files = workChatInputReadyAttachments(inputAttachments)
    let rawText = rawOpener.trimmingCharacters(in: .whitespacesAndNewlines)
    let opener = workChatOutgoingText(rawOpener, attachmentCount: files.count)
    guard canStart, !opener.isEmpty, !modelId.isEmpty else { return false }
    let availabilityMode: WorkCursorAvailabilityMode = sessionMode == .cli ? .cli : .chat
    guard workModelAllowedForAvailabilityMode(modelId: modelId, provider: provider, mode: availabilityMode) else {
      errorMessage = sessionMode == .cli
        ? "This model is available for chat only. Choose a CLI-capable model."
        : "This model is available for CLI only. Choose a chat-capable model."
      return false
    }
    var cloudLane: (lane: RemoteRosterLane, repo: WorkRemoteMachineRepo?, wake: (@MainActor () async -> CloudLaneChatRoute)?)?
    switch await routeCloudPick(opener: opener, rawText: rawText, files: files, issues: issues) {
    case .done(let started): return started
    case .picked: break
    case .cloudLane(let lane, let repo, let wake): cloudLane = (lane, repo, wake)
    }
    guard files.isEmpty || canUploadAttachments else {
      errorMessage = "Reconnect to attach images."
      return false
    }
    guard let project = pickedProject else {
      errorMessage = "Pick a project first."
      return false
    }
    let existingLane: LaneSummary?
    if let cloudLane {
      // The lane id names its computer, so every call goes there.
      var lane = cloudLane.lane.asLaneSummary()
      if let repo = cloudLane.repo { lane.id = workRemoteLaneId(machineKey: repo.machineKey, laneId: lane.id) }
      existingLane = lane
    } else {
      existingLane = isAutoCreateLane ? nil : lanesForPickedProject.first { $0.id == selectedLaneId }?.asLaneSummary()
      if !isAutoCreateLane, existingLane == nil {
        errorMessage = "Pick a lane."
        return false
      }
    }
    let request: WorkChatStartRequest
    do {
      request = try WorkChatStartRequest.composer(
        provider: provider,
        modelId: modelId,
        reasoningEffort: reasoningEffort,
        codexFastMode: codexFastMode,
        fastModeSupported: fastModeSupported,
        runtimeMode: runtimeMode,
        copilotContextTier: copilotContextTier,
        copilotAutoTier: copilotAutoTier,
        modelOption: selectedModelOption,
        presetId: nil,
        accountId: nil,
        issues: issues,
        rawText: rawText,
        opener: opener,
        cli: sessionMode == .cli,
        namingSurface: .hubComposer
      )
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
    let cliProvider = request.cliProvider
    // The picked machine is focused by now (`dispatch`): it and the picked
    // project hold for every step, Retry and cleanup.
    let target = cloudLane?.repo.map(WorkChatStartTarget.init(repo:))
      ?? WorkChatStartTarget(machineKey: syncService.focusedMachineKey, projectId: project.id, projectRootPath: project.rootPath)
    WorkComposerPreferences.save(composerSelection)
    busy = true
    errorMessage = nil
    defer { busy = false }

    // A new lane and a plain chat: the machine owns the whole start in the
    // picked project (`chat.startLaunch`), and the Hub reports it at once.
    if let launch = ChatLaunchRequest(
      composerOpener: opener,
      laneName: workDeterministicAutoLaneName(from: opener, genericSuffix: workAutoLaneGenericSuffix()),
      provider: provider,
      modelId: modelId,
      reasoningEffort: reasoningEffort,
      codexFastMode: codexFastMode,
      piMetadata: request.piMetadata,
      wire: request.wire,
      projectId: project.id,
      projectRootPath: project.rootPath,
      originClientId: syncService.pairingDeviceId,
      isAutoCreateLane: isAutoCreateLane,
      isChatSession: sessionMode == .chat,
      cursorCloudMode: false,
      // Issue links need a call after the create; the machine's start has none.
      hostCanStartLaunch: cloudLane == nil && syncService.canStartChatLaunch && issues.isEmpty
    ) {
      let calls = WorkChatStartCalls(sync: syncService, request: request)
      let snapshot = syncService.beginChatLaunch(launch) {
        try await calls.saveFiles(files, target: target)
      }
      saveLastDestination(projectId: project.id, laneId: workAutoCreateLaneSentinelId)
      // Pricing v3: the opener is that chat's proof on a DAEX Cloud computer, as on Work's new chat.
      if sessionMode == .chat {
        cloudNoteOpeningMessageSent(machineKey: target.machineKey, chatId: snapshot.chatSessionId, sync: syncService)
      }
      ADEHaptics.success()
      collapse()
      onCreated(HubCreatedChat(
        projectId: project.id,
        projectRootPath: project.rootPath,
        projectName: project.displayName,
        laneName: launch.laneName,
        sessionId: snapshot.chatSessionId,
        isCli: false,
        provider: provider
      ))
      return true
    }

    let reachable = cloudLane?.wake != nil
      || (target.remoteRepo.map { machineFleet.isLive($0.machineKey) } ?? syncService.canSendLiveRequests())
    guard reachable else {
      return await runChainedStart(request: request, target: target, project: project, files: files, existingLane: existingLane)
    }
    // Every other start: this phone runs it step by step behind its page
    // (`WorkPhoneLaunch.swift`), which the toast opens at once. A cloud
    // lane's start is listed under the open project, as Work lists it.
    let listedProjectId = cloudLane == nil ? project.id : (syncService.activeProjectId ?? project.id)
    let listedRootPath = cloudLane == nil ? project.rootPath : syncService.activeProjectRootPath
    let plan = WorkPhoneLaunchPlan(
      kind: cliProvider == nil ? .chat : .cli,
      displayText: opener,
      sentText: workLaunchChatOpener(opener, issues: issues),
      files: files,
      issues: issues.compactMap(\.launchContext),
      provider: provider,
      modelId: modelId,
      existingLane: existingLane,
      newLaneName: workDeterministicAutoLaneName(from: opener, genericSuffix: workAutoLaneGenericSuffix()),
      remoteRepo: target.remoteRepo,
      wakeName: cloudLane?.wake == nil ? nil : cloudLane?.lane.displayName,
      machineName: target.remoteRepo?.machineName,
      projectId: listedProjectId,
      projectRootPath: listedRootPath,
      originClientId: syncService.pairingDeviceId
    )
    let syncService = syncService
    let machine = WorkPhoneLaunchMachine.live(
      sync: syncService,
      request: request,
      target: target,
      wake: cloudLane?.wake,
      refreshLanes: { syncService.requestRosterSnapshot() }
    )
    let snapshot = WorkPhoneLaunches.shared.begin(plan, machine: machine, target: target, store: syncService.chatLaunchStore)
    // A cloud lane's start keeps the destination the person picked (DAEX Cloud).
    if cloudLane == nil {
      saveLastDestination(projectId: project.id, laneId: isAutoCreateLane ? workAutoCreateLaneSentinelId : selectedLaneId)
    }
    ADEHaptics.success()
    collapse()
    // The start's page, under its launch id: it paints at once, and a CLI
    // start becomes its terminal there.
    onCreated(HubCreatedChat(
      projectId: listedProjectId,
      projectRootPath: listedRootPath,
      projectName: project.displayName,
      laneName: snapshot.laneName,
      sessionId: snapshot.launchId,
      isCli: cliProvider != nil,
      provider: provider,
      opensLaunchPage: true
    ))
    return true
  }

  /// DAEX Cloud picked: a new lane, or a cloud lane with no computer, starts
  /// through the account; a cloud lane's computer runs the chat like any
  /// other machine, woken first when it sleeps (as on Work's new chat).
  @MainActor
  func routeCloudPick(
    opener: String,
    rawText: String,
    files: [WorkChatInputAttachment],
    issues: [WorkLaunchIssue]
  ) async -> StartRoute {
    guard pickedAccountCloud else { return .picked }
    guard !isAutoCreateLane,
          let lane = lanesForPickedProject.first(where: { $0.id == selectedLaneId }),
          let cloudProject = accountCloudProject else {
      return .done(await submitOnCloud(opener: opener, rawText: rawText, attachments: files, issues: issues))
    }
    let origin = "\(cloudProject.host)/\(cloudProject.owner)/\(cloudProject.name)".lowercased()
    switch syncService.routeNewChatToCloudLaneWithoutWake(fleetKey: nil, laneId: lane.id, laneName: lane.displayName, origin: origin) {
    case nil:
      let syncService = syncService
      return .cloudLane(lane, repo: nil, wake: {
        await syncService.routeNewChatToCloudLane(fleetKey: nil, laneId: lane.id, laneName: lane.displayName, origin: origin)
      })
    case .computer(let repo):
      return .cloudLane(lane, repo: repo, wake: nil)
    case .noComputer:
      return .done(await submitOnCloud(opener: opener, rawText: rawText, attachments: files, issues: issues))
    case .refused(let sentence):
      ADEHaptics.error()
      errorMessage = sentence
      return .done(false)
    }
  }

  /// A start on the focused machine while its link is down: the calls go in
  /// one go, and the sync queue keeps what it can't send yet. Another
  /// machine keeps no queue for this phone, so a start there is refused.
  @MainActor
  func runChainedStart(
    request: WorkChatStartRequest,
    target: WorkChatStartTarget,
    project: MobileProjectSummary,
    files: [WorkChatInputAttachment],
    existingLane: LaneSummary?
  ) async -> Bool {
    if let repo = target.remoteRepo {
      ADEHaptics.error()
      errorMessage = "Can’t reach \(repo.machineName) right now."
      return false
    }
    let syncService = syncService
    let outcome = await WorkChatStartCalls(sync: syncService, request: request).runInOneGo(
      files: files,
      existingLane: existingLane,
      laneName: workDeterministicAutoLaneName(from: request.opener, genericSuffix: workAutoLaneGenericSuffix()),
      target: target,
      area: "hub.start",
      refreshLanes: { syncService.requestRosterSnapshot() }
    )
    func created(_ sessionId: String, lane: LaneSummary, isCli: Bool) -> HubCreatedChat {
      HubCreatedChat(
        projectId: project.id,
        projectRootPath: project.rootPath,
        projectName: project.displayName,
        laneName: lane.name,
        sessionId: sessionId,
        isCli: isCli,
        provider: request.provider
      )
    }
    func opened(_ chat: HubCreatedChat) {
      saveLastDestination(projectId: project.id, laneId: isAutoCreateLane ? workAutoCreateLaneSentinelId : selectedLaneId)
      ADEHaptics.success()
      collapse()
      onCreated(chat)
    }
    switch outcome {
    case .chat(let chat, let lane, _, _, _):
      opened(created(chat.sessionId, lane: lane, isCli: false))
      return true
    case .cli(let terminal, let lane):
      opened(created(terminal.id, lane: lane, isCli: true))
      return true
    case .queued(let error, let consumesDraft):
      ADEHaptics.medium()
      // A queued CLI start owns its first input; the draft would send it
      // twice. A queued chat's opener was not sent: the lane and the draft
      // stay until the pending chat shows after the reconnect.
      errorMessage = consumesDraft ? nil : error.localizedDescription
      return consumesDraft
    case .maybeCreated(let error):
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    case .chatSendFailed(let chat, let lane, _, let error):
      // The chat may already run the message: the toast opens it, and the
      // draft comes back without being sent again.
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      onCreated(created(chat.sessionId, lane: lane, isCli: false))
      return false
    case .failed(let error):
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  /// A chat on ADE Cloud through the account server (as the Work screen
  /// starts one): a new cloud lane, or an existing one. The project's Work
  /// tab opens on the launch's page as soon as the launch has its id.
  @MainActor
  func submitOnCloud(
    opener: String,
    rawText: String,
    attachments: [WorkChatInputAttachment],
    issues: [WorkLaunchIssue]
  ) async -> Bool {
    // A Mac always uses credits, and so does a bigger size picked for a new
    // lane; otherwise the server picks the size and refuses one that needs credits itself.
    // Before anything starts: the time left, a CLI, or a sign-in only the desktop can make.
    if let refusal = cloudPick.refusal(opener: opener, cloudStore: cloudStore) {
      errorMessage = refusal
      return false
    }
    guard let project = accountCloudProject else {
      errorMessage = "Pick a project first."
      return false
    }
    // The first message on a DAEX Free Model asks about its ads first; a no sends it on OpenCode Zen's.
    let modelName = cloudLaunches.catalog?.providers.first { $0.provider == provider }?.models.first { $0.id == modelId }?.displayName ?? modelId
    // An open question is kept with its message for the next layout (a pose
    // change), which asks again; only this layout's answer clears it.
    let live = HubComposerLiveSelection.shared
    let question = HubComposerLiveSelection.FreeModelsQuestion(
      owner: layoutId, text: rawText, attachments: attachments, issues: issues
    )
    let ask = Binding<WorkCloudFreeModelsAsk?>(
      get: { cloudFreeModelsAsk },
      set: { opened in
        cloudFreeModelsAsk = opened
        if opened != nil { live.freeModelsQuestion = question }
      }
    )
    busy = true
    let answer = await NewChatCloudPick.askFreeModelsIfNeeded(
      modelId: modelId, modelName: modelName, cloudStore: cloudStore, cloudLaunches: cloudLaunches, into: ask
    )
    if live.freeModelsQuestion?.owner == question.owner { live.freeModelsQuestion = nil }
    busy = false
    switch answer {
    case .send: break
    case .sendOn(let zen):
      // As the person's pick (Work's rule): the free default leaves it alone.
      modelPickedByPerson = true
      cloudFreeDefaultPick = nil
      useCloudModel(provider: "opencode", modelId: zen)
    case .stop(let message):
      if let message { errorMessage = message }
      return false
    }
    // A no to the ads moved the model: the Mac's refusal reads the one that sends.
    let pick = cloudPick
    guard let entry = cloudLaunches.catalog?.providers.first(where: { $0.provider == provider }),
          entry.models.contains(where: { $0.id == modelId }) else {
      errorMessage = "Pick a model \(Brand.cloudName) runs."
      return false
    }
    let files: [CloudLaunchUploadFile]
    switch NewChatCloudPick.uploadFiles(attachments) {
    case .success(let read): files = read
    case .failure(let refusal):
      errorMessage = refusal.message
      return false
    }
    let pickedLane = isAutoCreateLane ? nil : lanesForPickedProject.first { $0.id == selectedLaneId }
    let existingLane: (id: String, name: String)? = pickedLane.map { (id: $0.id, name: $0.name) }
    if !isAutoCreateLane, existingLane == nil {
      errorMessage = "Pick a lane."
      return false
    }
    // A lane the project has: only a lane whose computer was deleted gets
    // here (`submit` sends a lane with a computer to that computer through
    // `routeNewChatToCloudLane`), and starts on a new computer on its branch.
    var existingBranch: String?
    if let pickedLane {
      guard let branch = cloudLaneExistingBranchRef(pickedLane.branchRef) else {
        errorMessage = NewChatCloudPick.unknownBranchRefusal
        return false
      }
      existingBranch = branch
    }
    if let refusal = pick.macRefusal {
      errorMessage = refusal
      return false
    }
    if !isOnCloudFreeDefault { WorkComposerPreferences.save(composerSelection) }
    busy = true
    errorMessage = nil
    // The issues go with the message in the desktop's shape; one that can't
    // be built stays in the text (Work's rule).
    let issueAttachments = issues.compactMap(\.contextAttachment)
    let launchId = await cloudLaunches.start(
      accountProjectId: project.id,
      origin: "\(project.host)/\(project.owner)/\(project.name)",
      prompt: workLaunchChatOpener(opener, issues: issues.filter { $0.contextAttachment == nil }),
      provider: entry.provider,
      modelId: modelId,
      effort: reasoningEffort,
      fast: codexFastMode && entry.models.contains { $0.id == modelId && $0.fast },
      runtimeMode: runtimeMode,
      copilotContextTier: copilotContextTier,
      copilotAutoTier: copilotAutoTier,
      // The person's own words when the sent text adds the picked issues.
      displayText: opener,
      contextAttachments: issueAttachments,
      files: files,
      existingLane: existingLane,
      existingBranch: existingBranch,
      newLaneName: existingLane == nil
        ? workDeterministicAutoLaneName(from: rawText, genericSuffix: workAutoLaneGenericSuffix())
        : nil,
      os: pick.os,
      sizeId: pick.sizeId,
      sizeChoice: pick.sizeChoice,
      shownFiles: workCloudLaunchShownFiles(attachments),
      using: syncService,
      onCreated: { launchId in
        // The launch's page opens at once, in the project's Work tab: the
        // start can take a minute, and the page shows it, then the chat. A
        // start that fails says so there, with Retry.
        syncService.openAccountProjectScope(project.id)
        cloudLaunches.requestPage(launchId, accountProjectId: project.id)
      }
    )
    busy = false
    if cloudLaunches.entries.first(where: { $0.launchId == launchId })?.startError == nil {
      ADEHaptics.success()
    } else {
      ADEHaptics.error()
    }
    return true
  }
}
