#if DEBUG
import SwiftUI

@MainActor
private enum WorkPreviewData {
  // The lane mirrors the local .ade database in this worktree. This checkout
  // does not currently have saved chat sessions, so the chat transcript below
  // is representative data attached to that real lane.
  static let timestamp = iso(minutesAgo: 13)
  static let threeHoursAgo = iso(minutesAgo: 180)
  static let twoDaysAgo = iso(minutesAgo: 60 * 48)
  static let syncService = SyncService()
  static let dictationController = DictationController()

  static let lane = LaneSummary(
    id: "558f15ec-b705-4f7c-9db5-c8a930343f4f",
    name: "Primary",
    description: "Main repository workspace",
    laneType: "primary",
    baseRef: "main",
    branchRef: "ade/mobile-droid-attempt-bbdcd095",
    worktreePath: "/Users/admin/Projects/ADE/.ade/worktrees/mobile-droid-attempt-bbdcd095",
    attachedRootPath: nil,
    isEditProtected: false,
    status: LaneStatus(dirty: true, ahead: 1, behind: 0, remoteBehind: 0, rebaseInProgress: false),
    color: "blue",
    icon: .bolt,
    tags: ["mobile", "work"],
    folder: nil,
    createdAt: timestamp,
    archivedAt: nil,
    devicesOpen: [
      DeviceMarker(deviceId: "desktop", displayName: "Mac", platform: "desktop"),
      DeviceMarker(deviceId: "ios", displayName: "iPhone", platform: "ios"),
    ]
  )

  static let chatSummary = AgentChatSessionSummary(
    sessionId: "preview-chat-session",
    laneId: lane.id,
    provider: "claude",
    model: "claude-sonnet-5",
    modelId: "anthropic/claude-sonnet-5",
    sessionProfile: nil,
    title: "Fix iOS Work tab lag",
    goal: "Make the Work tab responsive on iPhone",
    reasoningEffort: nil,
    codexFastMode: nil,
    fastMode: nil,
    executionMode: nil,
    permissionMode: "edit",
    interactionMode: "default",
    claudePermissionMode: "default",
    codexApprovalPolicy: nil,
    codexSandbox: nil,
    codexConfigSource: nil,
    opencodePermissionMode: nil,
    droidPermissionMode: nil,
    cursorModeSnapshot: nil,
    cursorModeId: nil,
    cursorConfigValues: nil,
    identityKey: nil,
    surface: "mobile",
    automationId: nil,
    automationRunId: nil,
    capabilityMode: nil,
    computerUse: nil,
    completion: nil,
    status: "active",
    idleSinceAt: nil,
    startedAt: timestamp,
    endedAt: nil,
    lastActivityAt: timestamp,
    lastOutputPreview: "Tracing TabView eager work, chat transcript churn, and keyboard focus latency.",
    summary: "Investigating mobile Work tab performance.",
    awaitingInput: false,
    threadId: nil,
    requestedCwd: lane.worktreePath
  )

  static let terminalSession = TerminalSessionSummary(
    id: chatSummary.sessionId,
    laneId: lane.id,
    laneName: lane.name,
    ptyId: nil,
    tracked: true,
    pinned: true,
    manuallyNamed: true,
    goal: chatSummary.goal,
    toolType: "claude-chat",
    title: chatSummary.title ?? "Work chat",
    status: "running",
    startedAt: timestamp,
    endedAt: nil,
    exitCode: nil,
    transcriptPath: ".ade/transcripts/chat/preview-chat-session.jsonl",
    headShaStart: "abc1234",
    headShaEnd: nil,
    lastOutputPreview: chatSummary.lastOutputPreview,
    summary: chatSummary.summary,
    runtimeState: "active",
    resumeCommand: nil,
    resumeMetadata: nil,
    chatIdleSinceAt: nil
  )

  static let iosSimLane = LaneSummary(
    id: "lane-ios-sim-editor",
    name: "ios sim editor",
    description: "Simulator and preview workflow lane",
    laneType: "worktree",
    baseRef: "main",
    branchRef: "ios-sim-editor-b0e2801b",
    worktreePath: "/Users/admin/Projects/ADE/.ade/worktrees/ios-sim-editor-b0e2801b",
    attachedRootPath: nil,
    isEditProtected: false,
    status: LaneStatus(dirty: false, ahead: 0, behind: 0, remoteBehind: 0, rebaseInProgress: false),
    color: "purple",
    icon: .bolt,
    tags: ["ios", "preview"],
    folder: nil,
    createdAt: twoDaysAgo,
    archivedAt: nil,
    devicesOpen: [
      DeviceMarker(deviceId: "ios", displayName: "iPhone", platform: "ios")
    ]
  )

  static let rootLanes = [lane, iosSimLane]

  static let bumpBuildSummary = chatSummaryFixture(
    sessionId: "preview-bump-build",
    lane: lane,
    title: "Bump mobile build and publish iOS TestFlight",
    goal: "Create a fresh mobile build, upload it, and distribute it to beta testers.",
    status: "active",
    startedAt: timestamp,
    lastActivityAt: timestamp,
    preview: "Archiving ADE and waiting for App Store Connect processing."
  )

  static let automationSummary = chatSummaryFixture(
    sessionId: "preview-automation-github",
    lane: lane,
    title: "Automations GitHub Issue Workflow",
    goal: "Repair the GitHub issue automation flow.",
    status: "ended",
    startedAt: twoDaysAgo,
    endedAt: twoDaysAgo,
    lastActivityAt: twoDaysAgo,
    preview: "Session closed: Failed to authenticate. API Error: 401 {...",
    summary: "Session closed: Failed to authenticate. API Error: 401 {..."
  )

  static let rootSessions: [TerminalSessionSummary] = [
    sessionFixture(
      id: bumpBuildSummary.sessionId,
      lane: lane,
      title: bumpBuildSummary.title ?? "Bump mobile build and publish iOS TestFlight",
      toolType: "claude-chat",
      status: "running",
      runtimeState: "active",
      startedAt: timestamp,
      preview: bumpBuildSummary.lastOutputPreview,
      summary: bumpBuildSummary.summary
    ),
    sessionFixture(
      id: "preview-shell-session",
      lane: lane,
      title: "ADE shell session",
      toolType: "shell",
      status: "ended",
      runtimeState: "exited",
      startedAt: threeHoursAgo,
      endedAt: threeHoursAgo,
      preview: "The user is asking me to rewrite a terminal session summary.",
      summary: "The user is asking me to rewrite a terminal session summary."
    ),
    sessionFixture(
      id: automationSummary.sessionId,
      lane: lane,
      title: automationSummary.title ?? "Automations GitHub Issue Workflow",
      toolType: "claude-chat",
      status: "ended",
      runtimeState: "exited",
      startedAt: twoDaysAgo,
      endedAt: twoDaysAgo,
      preview: automationSummary.lastOutputPreview,
      summary: automationSummary.summary
    ),
    sessionFixture(id: "preview-ios-sim-1", lane: iosSimLane, title: "iOS sim editor", startedAt: timestamp),
    sessionFixture(id: "preview-ios-sim-2", lane: iosSimLane, title: "Simulator inspector polish", startedAt: threeHoursAgo),
    sessionFixture(id: "preview-ios-sim-3", lane: iosSimLane, title: "Preview target wiring", startedAt: twoDaysAgo),
    sessionFixture(id: "preview-ios-sim-4", lane: iosSimLane, title: "Files tab navigation", startedAt: twoDaysAgo),
    sessionFixture(id: "preview-ios-sim-5", lane: iosSimLane, title: "GitHub logo asset", startedAt: twoDaysAgo),
    sessionFixture(id: "preview-ios-sim-6", lane: iosSimLane, title: "Socket controls", startedAt: twoDaysAgo),
    sessionFixture(
      id: "preview-snoozed-session",
      lane: lane,
      title: "Rename the lane picker",
      status: "running",
      runtimeState: "active",
      startedAt: threeHoursAgo,
      preview: "Deferred until tomorrow morning.",
      snoozedUntil: "2099-01-01T00:00:00.000Z"
    ),
  ]

  /// A live PR whose checks are still running, on `iosSimLane`'s branch: the
  /// second half of the Waiting chip, and the reason those rows read as blocked
  /// on CI rather than as working.
  static let rootPullRequests: [PullRequestListItem] = [
    PullRequestListItem(
      id: "preview-pr-1",
      laneId: iosSimLane.id,
      laneName: iosSimLane.name,
      projectId: "preview-project",
      repoOwner: "arul",
      repoName: "ade",
      githubPrNumber: 1240,
      githubUrl: "https://github.com/arul/ade/pull/1240",
      title: "iOS sim editor polish",
      state: "open",
      baseBranch: iosSimLane.baseRef,
      headBranch: iosSimLane.branchRef,
      checksStatus: "pending",
      reviewStatus: "none",
      additions: 128,
      deletions: 24,
      lastSyncedAt: nil,
      createdAt: twoDaysAgo,
      updatedAt: timestamp,
      adeKind: "single",
      linkedGroupId: nil,
      linkedGroupType: nil,
      linkedGroupName: nil,
      linkedGroupPosition: nil,
      linkedGroupCount: 0,
      workflowDisplayState: nil,
      cleanupState: nil
    )
  ]

  static let rootChatSummaries: [String: AgentChatSessionSummary] = [
    bumpBuildSummary.sessionId: bumpBuildSummary,
    automationSummary.sessionId: automationSummary,
  ]

  /// The preview transcript plus two subagents (one running, one done), for
  /// the Duo fixtures' Agents tab.
  static var duoTranscript: [WorkChatEnvelope] {
    let base = transcript
    let next = (base.compactMap(\.sequence).max() ?? 0) + 1
    return base + [
      envelope(sequence: next, event: .subagentStarted(
        taskId: "duo-agent-1", agentId: "agent-1", agentType: "general-purpose",
        parentToolUseId: "tool-agent-1", description: "Profile the Work tab's tab-switch path",
        background: false, label: "Profiler", model: "claude-opus-5", reasoningEffort: nil, turnId: "turn-1"
      )),
      envelope(sequence: next + 1, event: .subagentProgress(
        taskId: "duo-agent-1", agentId: "agent-1", agentType: "general-purpose",
        parentToolUseId: "tool-agent-1", description: "Profile the Work tab's tab-switch path",
        summary: "Tracing body counts while switching from Work to Lanes and back.",
        toolName: "Bash", label: "Profiler", model: "claude-opus-5", reasoningEffort: nil, turnId: "turn-1"
      )),
      envelope(sequence: next + 2, event: .subagentStarted(
        taskId: "duo-agent-2", agentId: "agent-2", agentType: "Explore",
        parentToolUseId: "tool-agent-2", description: "Find every reload keyed on the database revision",
        background: false, label: "Explorer", model: "claude-sonnet-5", reasoningEffort: nil, turnId: "turn-1"
      )),
      envelope(sequence: next + 3, event: .subagentResult(
        taskId: "duo-agent-2", agentId: "agent-2", agentType: "Explore",
        parentToolUseId: "tool-agent-2", status: "completed",
        summary: "Four tabs reload on every revision; Lanes and Files ignore isTabActive.",
        label: "Explorer", model: "claude-sonnet-5", reasoningEffort: nil, turnId: "turn-1"
      )),
    ]
  }

  static let transcript: [WorkChatEnvelope] = [
    envelope(
      sequence: 1,
      event: .userMessage(
        text: "The iOS Work tab is lagging when I switch tabs and focus the chat input.",
        attachments: nil,
        turnId: "turn-1",
        steerId: nil,
        deliveryState: "delivered",
        processed: true
      )
    ),
    envelope(
      sequence: 2,
      event: .reasoning(
        text: "The root TabView is mounting every tab and several inactive tabs are doing reload work on local database revisions.",
        turnId: "turn-1",
        itemId: "reasoning-1",
        summaryIndex: nil
      )
    ),
    envelope(
      sequence: 3,
      event: .command(
        command: "rg -n \"TabView|localStateRevision\" apps/ios/ADE/Views",
        cwd: lane.worktreePath,
        output: "ContentView.swift:24: TabView(selection: $selectedTab)\nWorkRootScreen.swift:361: .task(id: localStateRevision)",
        status: .completed,
        itemId: "cmd-1",
        exitCode: 0,
        durationMs: 842,
        turnId: "turn-1"
      )
    ),
    envelope(
      sequence: 4,
      event: .fileChange(
        path: "apps/ios/ADE/App/ContentView.swift",
        diff: "+ WorkTabView(isActive: selectedTab == .work)",
        kind: "modified",
        status: .completed,
        itemId: "file-1",
        turnId: "turn-1"
      )
    ),
    envelope(
      sequence: 5,
      event: .assistantText(
        text: "I'm gating inactive tab reloads and removing input-path animation so the keyboard can appear without waiting on unrelated work.",
        turnId: "turn-1",
        itemId: "msg-1"
      )
    ),
    envelope(
      sequence: 6,
      event: .done(
        status: "completed",
        summary: "Performance pass applied.",
        usage: WorkUsageSummary(
          turnCount: 1,
          inputTokens: 18420,
          outputTokens: 3120,
          cacheReadTokens: 9200,
          cacheCreationTokens: 430,
          costUsd: 0.0842
        ),
        turnId: "turn-1",
        model: "claude-sonnet-5",
        modelId: "anthropic/claude-sonnet-5"
      )
    ),
  ]

  static let artifact = ComputerUseArtifactSummary(
    id: "artifact-preview",
    artifactKind: "screenshot",
    backendStyle: "local",
    backendName: "ios-preview",
    sourceToolName: "simulator",
    originalType: "image",
    title: "Work tab screenshot",
    description: "Preview artifact row using local ADE-like data.",
    uri: "ade://artifact/artifact-preview",
    storageKind: "inline",
    mimeType: "image/png",
    metadataJson: nil,
    createdAt: timestamp,
    ownerKind: "chat_session",
    ownerId: chatSummary.sessionId,
    relation: "evidence",
    reviewState: nil,
    workflowState: nil,
    reviewNote: nil
  )

  static func envelope(sequence: Int, event: WorkChatEvent) -> WorkChatEnvelope {
    WorkChatEnvelope(sessionId: chatSummary.sessionId, timestamp: timestamp, sequence: sequence, event: event)
  }

  static func iso(minutesAgo: Int) -> String {
    let date = Date().addingTimeInterval(TimeInterval(-minutesAgo * 60))
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  static func chatSummaryFixture(
    sessionId: String,
    lane: LaneSummary,
    title: String,
    goal: String,
    status: String,
    startedAt: String,
    endedAt: String? = nil,
    lastActivityAt: String,
    preview: String,
    summary: String? = nil
  ) -> AgentChatSessionSummary {
    AgentChatSessionSummary(
      sessionId: sessionId,
      laneId: lane.id,
      provider: "claude",
      model: "claude-sonnet-5",
      modelId: "anthropic/claude-sonnet-5",
      sessionProfile: nil,
      title: title,
      goal: goal,
      reasoningEffort: nil,
      codexFastMode: nil,
      fastMode: nil,
      executionMode: nil,
      permissionMode: "edit",
      interactionMode: "default",
      claudePermissionMode: "default",
      codexApprovalPolicy: nil,
      codexSandbox: nil,
      codexConfigSource: nil,
      opencodePermissionMode: nil,
      droidPermissionMode: nil,
      cursorModeSnapshot: nil,
      cursorModeId: nil,
      cursorConfigValues: nil,
      identityKey: nil,
      surface: "mobile",
      automationId: nil,
      automationRunId: nil,
      capabilityMode: nil,
      computerUse: nil,
      completion: nil,
      status: status,
      idleSinceAt: nil,
      startedAt: startedAt,
      endedAt: endedAt,
      lastActivityAt: lastActivityAt,
      lastOutputPreview: preview,
      summary: summary ?? preview,
      awaitingInput: false,
      threadId: nil,
      requestedCwd: lane.worktreePath
    )
  }

  static func sessionFixture(
    id: String,
    lane: LaneSummary,
    title: String,
    toolType: String = "claude-chat",
    status: String = "ended",
    runtimeState: String = "exited",
    startedAt: String,
    endedAt: String? = nil,
    preview: String? = nil,
    summary: String? = nil,
    /// Set to park the row in the Waiting chip / Snoozed shelf. Applied after
    /// construction because the snooze columns are a later overlay on the model
    /// and the memberwise init would have to be spelled out in full to reach
    /// them from here.
    snoozedUntil: String? = nil
  ) -> TerminalSessionSummary {
    var session = TerminalSessionSummary(
      id: id,
      laneId: lane.id,
      laneName: lane.name,
      ptyId: nil,
      tracked: true,
      pinned: false,
      manuallyNamed: true,
      goal: summary,
      toolType: toolType,
      title: title,
      status: status,
      startedAt: startedAt,
      endedAt: endedAt,
      exitCode: status == "ended" ? 0 : nil,
      transcriptPath: ".ade/transcripts/chat/\(id).jsonl",
      headShaStart: "abc1234",
      headShaEnd: nil,
      lastOutputPreview: preview,
      summary: summary,
      runtimeState: runtimeState,
      resumeCommand: nil,
      resumeMetadata: nil,
      chatIdleSinceAt: status == "ended" ? endedAt : nil
    )
    session.snoozedUntil = snoozedUntil
    session.snoozedAt = snoozedUntil == nil ? nil : startedAt
    return session
  }
}

#Preview("Work tab root") {
  WorkRootPreviewHarness()
    .preferredColorScheme(.dark)
}

#Preview("Work tab root - light") {
  WorkRootPreviewHarness()
    .preferredColorScheme(.light)
}

#Preview("Work session list") {
  WorkPreviewSessionListScreen()
}

/// The session id of the fixture chat `workPreviewChatSessionView` renders.
let workPreviewChatSessionId = WorkPreviewData.chatSummary.sessionId

/// The fixture chat every chat preview renders. `laneTools`, when given, fills
/// the badge row's lane tool chips instead of polling a brain. `compactFirst`
/// turns it into an idle Claude chat whose 5-minute cache has expired, so the
/// composer offers Compact first.
@MainActor
func workPreviewChatSessionView(
  laneTools: WorkLaneToolsPreview? = nil,
  compactFirst: Bool = false,
  pendingSettingsAfterBackground: [String]? = nil,
  reasoningEffortChange: AgentChatReasoningEffortChange? = nil,
  transcript: [WorkChatEnvelope] = WorkPreviewData.transcript,
  isSideChat: Bool = false,
  onOpenSideChat: (() -> Void)? = nil,
  provider: String? = nil,
  providerSignInHost: ProviderAccountsHost? = nil,
  providerSignInMachineName: String? = nil,
  isStreaming: Bool = false,
  ctoLive: CtoLiveModel? = nil,
  modelUpgradeCandidates: [String]? = nil,
  chatGoal: ChatGoal? = nil,
  codexGoal: AgentChatCodexGoal? = nil,
  artifacts: [ComputerUseArtifactSummary] = [WorkPreviewData.artifact],
  artifactContent: [String: WorkLoadedArtifactContent] = [:],
  hasOlderHistory: Bool = false,
  isLive: Bool = true
) -> WorkChatSessionView {
  var summary = WorkPreviewData.chatSummary
  if let provider {
    summary.provider = provider
    summary.model = provider
    summary.modelId = nil
  }
  summary.chatGoal = chatGoal
  summary.codexGoal = codexGoal
  if isSideChat {
    summary.sessionId = "preview-side-chat"
    summary.title = "Side chat"
    summary.sideChatParentSessionId = WorkPreviewData.chatSummary.sessionId
  }
  summary.pendingSettingsAfterBackground = pendingSettingsAfterBackground
  summary.reasoningEffortChange = reasoningEffortChange
  if let next = reasoningEffortChange?.next { summary.reasoningEffort = next }
  if compactFirst {
    summary.compactionIdleMode = "ask"
    summary.compactFirstMinTokens = 1_000
    summary.promptCache = AgentChatPromptCache(ttl: "5m", since: nil)
  }
  var summaryContext = WorkChatSummaryRenderContext(summary)
  summaryContext.offersSideChat = !isSideChat
  var view = WorkChatSessionView(
    session: WorkChatSessionRenderContext(WorkPreviewData.terminalSession),
    chatSummaryContext: summaryContext,
    thread: workPreviewThreadModel(
      sessionId: WorkPreviewData.terminalSession.id,
      transcript: transcript,
      artifacts: artifacts,
      provider: WorkPreviewData.chatSummary.provider,
      isStreaming: isStreaming,
      chatGoal: chatGoal,
      hasOlderHistory: hasOlderHistory
    ),
    artifacts: artifacts,
    cardExpansionSnapshot: WorkCardExpansionState(expandedIds: ["cmd-1"]),
    cardExpansionRenderSignature: workCardExpansionRenderSignature(
      WorkCardExpansionState(expandedIds: ["cmd-1"])
    ),
    artifactContentRenderSignature: workLoadedArtifactContentRenderSignature(artifactContent),
    artifactDrawerPresentedSnapshot: false,
    sendingSnapshot: false,
    errorMessageSnapshot: nil,
    cardExpansion: .constant(WorkCardExpansionState(expandedIds: ["cmd-1"])),
    artifactContent: .constant(artifactContent),
    fullscreenImage: Binding<WorkFullscreenImage?>.constant(nil),
    artifactDrawerPresented: .constant(false),
    artifactRefreshInFlight: false,
    artifactRefreshError: nil,
    sending: .constant(false),
    errorMessage: .constant(nil),
    isLive: isLive,
    hostUnreachable: false,
    canComposeMessages: true,
    canSendMessages: true,
    sendWillQueue: false,
    sendWillQueueIsReconnect: false,
    activeSendModesAvailable: true,
    queueAwareStopAvailable: true,
    transportHealth: .connected,
    composerDraftRestore: nil,
    transitionNamespace: nil,
    onOpenLane: {},
    onSend: { _, _, _ in true },
    onSendWithCompaction: compactFirst ? { _, _, _, _ in true } : nil,
    onInterrupt: { _ in },
    onRestoreCancelledQueue: nil,
    onApproveRequest: { _, _, _ in },
    onRespondToQuestion: { _, _, _, _ in },
    onSubmitQuestionAnswers: { _, _, _ in },
    onDeclineQuestion: { _ in },
    onRespondToPermission: { _, _ in },
    onRetryLoad: {},
    onOpenFile: { _ in },
    onOpenPr: { _ in },
    onLoadArtifact: { _, _ in },
    onRefreshArtifacts: {},
    onCancelSteer: { _ in },
    onEditSteer: { _, _ in },
    onDispatchSteerInline: nil,
    onDispatchSteerInterrupt: nil,
    onMoveSteer: nil,
    onSelectModel: { _, _ in true },
    onSelectRuntimeMode: { _ in true },
    onSelectEffort: { _ in },
    onSelectCodexFastMode: { _ in true },
    onSelectCopilotTiers: { _, _ in true },
    resolvedSessionStatus: compactFirst ? "idle" : normalizedWorkChatSessionStatus(
      session: WorkPreviewData.terminalSession,
      summary: WorkPreviewData.chatSummary
    ),
    lanesRenderSignature: workLaneListRenderSignature([]),
    subagentSnapshotsRenderSignature: workSubagentSnapshotsRenderSignature([]),
    scheduledWorkSnapshotsRenderSignature: workScheduledWorkSnapshotsRenderSignature([]),
    previewLaneTools: laneTools
  )
  view.onOpenSideChat = onOpenSideChat
  view.ctoLive = ctoLive
  view.providerSignInHost = providerSignInHost
  if let providerSignInMachineName { view.providerSignInMachineName = providerSignInMachineName }
  if let modelUpgradeCandidates { view.loadModelUpgradeCandidates = { modelUpgradeCandidates } }
  if chatGoal != nil {
    // The machine advertises the shared goal actions, so the sheet shows them.
    view.onEditChatGoal = { _ in }
    view.onSetChatGoalPaused = { _ in }
    view.onClearChatGoal = {}
  }
  if codexGoal != nil {
    // The machine advertises Codex's goal actions, so the sheet shows them.
    view.onSetCodexGoal = { _ in }
    view.onSetCodexGoalPaused = { _ in }
    view.onMarkCodexGoalOutcome = { _ in }
    view.onClearCodexGoal = {}
  }
  return view
}

/// Fixtures for `chat-goal` and `chat-auto-review`.
@MainActor
enum WorkProviderRowsPreviewData {
  static let goal = ChatGoal(
    objective: "Every Work row reads the same state on the phone and the desktop",
    status: "active",
    checks: 2,
    lastReason: "Two rows still read Done after a stop."
  )

  private static func at(_ minutesAgo: Int, _ sequence: Int, _ event: WorkChatEvent) -> WorkChatEnvelope {
    WorkChatEnvelope(
      sessionId: WorkPreviewData.chatSummary.sessionId,
      timestamp: WorkPreviewData.iso(minutesAgo: minutesAgo),
      sequence: sequence,
      event: event
    )
  }

  static let goalTranscript: [WorkChatEnvelope] = [
    at(12, 1, .userMessage(text: "/goal Every Work row reads the same state on the phone and the desktop", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
    at(12, 2, .chatGoalUpdated(goal: goal, turnId: "turn-1")),
    at(3, 3, .assistantText(text: "I matched Stopped and Ready on the phone's rows. Two rows still read Done after a stop, so I'm checking the restart path next.", turnId: "turn-1", itemId: "a1")),
  ]

  /// `chat-goal-codex`: a manual compact that found nothing to compact yet
  /// (a note, no Retry), then the agent's reply under the live goal.
  static let codexGoalTranscript: [WorkChatEnvelope] = [
    at(12, 1, .userMessage(text: "/compact", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
    at(12, 2, .contextCompact(summary: "state:failed\nfailReason:nothing_to_compact", isInProgress: false, postTokens: nil, turnId: "turn-1", compactionId: "compact-1")),
    at(3, 3, .assistantText(text: "I matched Stopped and Ready on the phone's rows. Two rows still read Done after a stop, so I'm checking the restart path next.", turnId: "turn-2", itemId: "a1")),
  ]

  static let autoReviewTranscript: [WorkChatEnvelope] = [
    at(9, 1, .userMessage(text: "Clean the build folder and rerun the iOS tests", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
    at(8, 2, .autoApprovalReview(review: WorkAutoApprovalReview(
      started: false,
      verdict: "denied",
      riskLevel: "high",
      action: "rm -rf ~/Library/Developer/Xcode/DerivedData",
      rationale: "The command deletes a folder outside the workspace that other projects share. The request named only this project's build folder.",
      reviewId: "review-1",
      overridable: true
    ), turnId: "turn-1")),
    at(7, 3, .autoApprovalReview(review: WorkAutoApprovalReview(
      started: false,
      verdict: "approved",
      riskLevel: "low",
      action: "rm -rf build",
      rationale: "Deletes this project's build folder only.",
      reviewId: "review-2"
    ), turnId: "turn-1")),
    at(6, 4, .assistantText(text: "Auto-review blocked deleting the shared DerivedData folder, so I removed this project's build folder instead and started the tests.", turnId: "turn-1", itemId: "a1")),
    at(1, 5, .autoApprovalReview(review: WorkAutoApprovalReview(
      started: true,
      action: "xcodebuild test -scheme ADE"
    ), turnId: "turn-1")),
  ]
}

#Preview("Work chat") {
  NavigationStack {
    workPreviewChatSessionView()
  }
  .environmentObject(WorkPreviewData.syncService)
  .environmentObject(WorkPreviewData.dictationController)
}

/// The Work preview transcript as a thread, for the Duo's `duo-work*`
/// fixtures, which mount the real destination rather than the bare chat view.
@MainActor
func workPreviewDuoThreadModel(sessionId: String) -> ChatThreadModel {
  workPreviewThreadModel(
    sessionId: sessionId,
    transcript: WorkPreviewData.duoTranscript,
    artifacts: [WorkPreviewData.artifact],
    provider: WorkPreviewData.chatSummary.provider
  )
}

/// The `duo-work*` chat's filed proof.
@MainActor
func workPreviewDuoArtifacts() -> [ComputerUseArtifactSummary] {
  [WorkPreviewData.artifact]
}

/// `duo-work-plain`: a quiet chat, the opening exchange only and no proof.
@MainActor
func workPreviewDuoPlainThreadModel(sessionId: String) -> ChatThreadModel {
  workPreviewThreadModel(
    sessionId: sessionId,
    transcript: Array(WorkPreviewData.duoTranscript.prefix(2)),
    artifacts: [],
    provider: WorkPreviewData.chatSummary.provider
  )
}

/// A thread model holding one frame folded from a fixed transcript, for
/// previews that have no host to stream from.
@MainActor
func workPreviewThreadModel(
  sessionId: String,
  transcript: [WorkChatEnvelope],
  artifacts: [ComputerUseArtifactSummary],
  provider: String,
  isStreaming: Bool = false,
  chatGoal: ChatGoal? = nil,
  hasOlderHistory: Bool = false
) -> ChatThreadModel {
  let key = ChatThreadKey(machineKey: "preview", sessionId: sessionId, scope: .project("preview"))
  let model = ChatThreadModel(key: key, engine: ChatThreadEngine(key: key, store: nil), registry: nil)
  let snapshot = buildWorkChatTimelineSnapshot(
    transcript: transcript,
    fallbackEntries: [],
    artifacts: artifacts,
    localEchoMessages: [],
    usageLimitTurnId: nil
  )
  let toolActivity = workTurnToolActivityIndex(from: snapshot.timeline)
  let presentation = makeWorkTimelinePresentation(
    timeline: workPresentedTimelineEntries(snapshot.timeline, provider: provider, toolActivity: toolActivity),
    visibleCount: workTimelinePageSize,
    assistantPreviewCache: WorkAssistantPreviewCache(),
    streamingAssistantMessageId: nil,
    toolActivity: toolActivity
  )
  let pending = snapshot.pendingInputQueue.resolved(hostPendingInputItemId: nil)
  model.receive(ChatThreadFrame(
    revision: 1,
    snapshot: snapshot,
    presentation: presentation,
    turnToolActivity: toolActivity,
    rowRevisions: Dictionary(
      presentation.renderEntries.map { ($0.id, workChatTranscriptRowRevision($0)) },
      uniquingKeysWith: { first, _ in first }
    ),
    changedRowIds: [],
    canonicalPendingInputs: pending,
    pendingInputs: pending,
    pendingSteers: snapshot.pendingSteers,
    isStreamingTurn: isStreaming,
    streamingAssistantMessageId: nil,
    activityPresentation: nil,
    claudeGoal: nil,
    chatGoal: chatGoal,
    latestReasoningCardId: nil,
    isReasoningLive: false,
    transcriptIndicatesActiveTurn: snapshot.transcriptIndicatesActiveTurn,
    hostTurnActiveHint: nil,
    hasOlderHistory: hasOlderHistory,
    olderHistoryState: hasOlderHistory ? .idle : .exhausted,
    loadState: .idle,
    cacheOrigin: .host,
    sessionDeleted: false,
    visibleTimelineCount: workTimelinePageSize,
    prependedTimelineCount: 0,
    didResetHistory: false,
    isUrgent: true,
    resumePoint: nil,
    cardExpansionSignature: 0,
    viewportWidth: 0,
    usageRevision: 0,
    transcript: transcript
  ))
  return model
}

/// A deliberately oversized AskUserQuestion payload: four paged questions, long
/// prompts, and eight options each. This is the shape that used to push the
/// composer off the bottom of the screen — the card must stay inside
/// `maxCardHeight` with Send/Decline visible, scrolling the options internally.
private func workPreviewOversizedQuestion() -> WorkPendingQuestionModel {
  func options(_ prefix: String) -> [WorkPendingQuestionOption] {
    (1...8).map { index in
      WorkPendingQuestionOption(
        label: "\(prefix) option \(index)",
        value: "\(prefix.lowercased())-\(index)",
        description: "A per-option description long enough to wrap onto a second line on a phone-width card.",
        recommended: index == 2,
        preview: index == 3 ? "┌────────────┐\n│  wireframe │\n└────────────┘" : nil,
        previewFormat: index == 3 ? "html" : nil
      )
    }
  }
  return WorkPendingQuestionModel(
    id: "preview-question-oversized",
    questions: [
      WorkPendingQuestion(
        questionId: "approach",
        question: "Which approach should the refactor take, given that the existing service already owns retry and backoff and we do not want to duplicate that logic in the new call path?",
        options: options("Approach"),
        allowsFreeform: true,
        header: "Approach",
        defaultAssumption: "Extend the existing service rather than adding a parallel one.",
        impact: "Changes the public surface of the sync layer.",
        multiSelect: false
      ),
      WorkPendingQuestion(
        questionId: "scope",
        question: "Which surfaces should ship in the first pass?",
        options: options("Scope"),
        allowsFreeform: true,
        header: "Scope",
        multiSelect: true
      ),
      WorkPendingQuestion(
        questionId: "rollout",
        question: "How should this roll out?",
        options: options("Rollout"),
        allowsFreeform: false,
        header: "Rollout"
      ),
      WorkPendingQuestion(
        questionId: "notes",
        question: "Anything else worth capturing before I start?",
        options: [],
        allowsFreeform: true,
        header: "Notes"
      )
    ],
    title: "Plan round 1",
    body: "Four questions before I start on the plan.",
    source: "claude"
  )
}

#Preview("Question card - oversized, phone budget") {
  // 720pt ≈ an iPhone chat surface with no keyboard; the card is capped at the
  // same fraction `pendingInputMaxHeight` uses so the preview matches the app.
  VStack {
    Spacer()
    WorkStructuredQuestionCard(
      question: workPreviewOversizedQuestion(),
      busy: false,
      onSelectOption: { _, _ in true },
      onSubmitAll: { _, _ in true },
      onDecline: { true },
      fallbackProvider: "claude",
      maxCardHeight: workPendingInputMaxHeight(chatSurfaceHeight: 720)
    )
    .padding(16)
  }
  .frame(maxWidth: .infinity, maxHeight: .infinity)
  .background(ADEColor.pageBackground)
  .preferredColorScheme(.dark)
}

#Preview("Question card - oversized, keyboard up") {
  // ~340pt of surface left once the keyboard is showing. Send must still be
  // on screen; the option list absorbs the loss.
  VStack {
    Spacer()
    WorkStructuredQuestionCard(
      question: workPreviewOversizedQuestion(),
      busy: false,
      onSelectOption: { _, _ in true },
      onSubmitAll: { _, _ in true },
      onDecline: { true },
      fallbackProvider: "claude",
      maxCardHeight: workPendingInputMaxHeight(chatSurfaceHeight: 340)
    )
    .padding(16)
  }
  .frame(maxWidth: .infinity, maxHeight: .infinity)
  .background(ADEColor.pageBackground)
  .preferredColorScheme(.dark)
}

#Preview("Question card - short, natural height") {
  // Regression guard for the other direction: a two-option question must not
  // grow to fill the budget or gain a scroll indicator.
  VStack {
    Spacer()
    WorkStructuredQuestionCard(
      question: WorkPendingQuestionModel(
        id: "preview-question-short",
        questions: [
          WorkPendingQuestion(
            questionId: "confirm",
            question: "Rebase onto main before opening the PR?",
            options: [
              WorkPendingQuestionOption(label: "Rebase", value: "rebase", description: nil, recommended: true),
              WorkPendingQuestionOption(label: "Leave it", value: "skip", description: nil)
            ],
            allowsFreeform: false
          )
        ],
        source: "claude"
      ),
      busy: false,
      onSelectOption: { _, _ in true },
      onSubmitAll: { _, _ in true },
      onDecline: { true },
      fallbackProvider: "claude",
      maxCardHeight: workPendingInputMaxHeight(chatSurfaceHeight: 720)
    )
    .padding(16)
  }
  .frame(maxWidth: .infinity, maxHeight: .infinity)
  .background(ADEColor.pageBackground)
  .preferredColorScheme(.dark)
}

#Preview("New chat") {
  NavigationStack {
    WorkNewChatScreen(
      lanes: [WorkPreviewData.lane],
      preferredLaneId: WorkPreviewData.lane.id,
      activeProjectId: nil,
      activeProjectRootPath: nil,
      onStarted: { _, _, _, _, _ in },
      onCliStarted: { _ in },
      onRefreshLanes: {},
      onCloudLaunchStarted: { _ in }
    )
    .environmentObject(WorkPreviewData.syncService)
    .environmentObject(WorkPreviewData.dictationController)
  }
}

#Preview("Lane picker sheet") {
  WorkLanePickerMenuPreviewHost()
    .preferredColorScheme(.dark)
}

private struct WorkLanePickerMenuPreviewHost: View {
  @State private var searchQuery = ""

  var body: some View {
    WorkLanePickerMenu(
      lanes: [WorkPreviewData.lane],
      allLanesEmpty: false,
      selectedLaneId: WorkPreviewData.lane.id,
      showsAutoCreateOption: true,
      searchQuery: $searchQuery,
      onSelect: { _ in },
      newLaneStartDetail: "from origin/main"
    )
  }
}

#Preview("Model picker") {
  WorkModelPickerSheet(
    currentModelId: WorkPreviewData.chatSummary.model,
    currentProvider: WorkPreviewData.chatSummary.provider,
    currentReasoningEffort: WorkPreviewData.chatSummary.reasoningEffort ?? "",
    currentCodexFastMode: WorkPreviewData.chatSummary.effectiveFastMode,
    isBusy: false,
    onSelect: { _, _, _, _ in }
  )
  .environmentObject(WorkPreviewData.syncService)
}

#Preview("Session settings") {
  WorkSessionSettingsSheet(
    sessionId: WorkPreviewData.chatSummary.sessionId,
    laneName: WorkPreviewData.lane.name,
    summary: WorkPreviewData.chatSummary,
    onSaved: {}
  )
  .environmentObject(WorkPreviewData.syncService)
}

/// Two chats a person took over from a parent chat. Long-press each row: the
/// one on a DAEX Free Model shows "Report back to …" grey, with its reason.
private struct WorkReportBackMenuPreviewHost: View {
  @State private var selectedSessionId: String?

  private static func takenOverChat(id: String, title: String, provider: String, modelId: String) -> (TerminalSessionSummary, AgentChatSessionSummary) {
    var summary = WorkPreviewData.chatSummary
    summary.sessionId = id
    summary.title = title
    summary.provider = provider
    summary.model = modelId
    summary.modelId = modelId
    summary.spawnKind = .peer
    summary.orchestrationParentSessionId = "preview-parent-chat"
    var session = WorkPreviewData.terminalSession
    session.id = id
    session.title = title
    return (session, summary)
  }

  var body: some View {
    let chats = [
      Self.takenOverChat(id: "preview-free-chat", title: "Write the tests", provider: "opencode", modelId: "opencode/ade-free/deepseek-v4.1-flash"),
      Self.takenOverChat(id: "preview-paid-chat", title: "Review the app", provider: "claude", modelId: "anthropic/claude-sonnet-5"),
    ]
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(chats, id: \.0.id) { session, summary in
          WorkSessionListRow(
            session: session,
            lane: WorkPreviewData.lane,
            chatSummary: summary,
            isArchived: false,
            transitionNamespace: nil,
            selectedSessionId: $selectedSessionId,
            isSelecting: false,
            isChecked: false,
            onLongPressSelect: { _ in },
            onToggleSelect: { _ in },
            onOpen: { _ in },
            onPin: { _ in },
            onRename: { _ in },
            onStopRuntime: { _ in },
            onDelete: { _ in },
            onCopyId: { _ in },
            onCopyDeepLink: { _ in },
            onGoToLane: { _ in },
            parentChatTitle: "Fix checkout and write tests",
            spawnKindUpdateAvailable: true
          )
        }
      }
      .padding(20)
    }
    .background(ADEColor.pageBackground)
  }
}

private struct WorkPreviewSessionListScreen: View {
  @State private var selectedSessionId: String?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          VStack(alignment: .leading, spacing: 6) {
            Text("Work")
              .font(.largeTitle.weight(.bold))
              .foregroundStyle(ADEColor.textPrimary)
            Text("Primary lane - ade/mobile-droid-attempt-bbdcd095")
              .font(.subheadline)
              .foregroundStyle(ADEColor.textSecondary)
          }

          WorkSessionListRow(
            session: WorkPreviewData.terminalSession,
            lane: WorkPreviewData.lane,
            chatSummary: WorkPreviewData.chatSummary,
            isArchived: false,
            transitionNamespace: nil,
            selectedSessionId: $selectedSessionId,
            isSelecting: false,
            isChecked: false,
            onLongPressSelect: { _ in },
            onToggleSelect: { _ in },
            onOpen: { selectedSessionId = $0.id },
            onPin: { _ in },
            onRename: { _ in },
            onStopRuntime: { _ in },
            onDelete: { _ in },
            onCopyId: { _ in },
            onCopyDeepLink: { _ in },
            onGoToLane: { _ in }
          )
        }
        .padding(20)
      }
      .background(ADEColor.pageBackground)
    }
  }
}

private struct WorkRootPreviewHarness: View {
  @State private var searchText = ""
  @State private var selectedLaneId = "all"
  @State private var selectedStatus: WorkSessionStatusFilter = .all
  @State private var organization: WorkSessionOrganization = .byLane
  @State private var filterOpen = false
  @State private var selectedSessionId: String?
  @State private var collapsedSectionIds: Set<String> = ["lane:\(WorkPreviewData.iosSimLane.id)"]

  private var presentation: WorkRootSessionPresentation {
    buildWorkRootSessionPresentation(
      sessions: WorkPreviewData.rootSessions,
      optimisticSessions: [:],
      chatSummaries: WorkPreviewData.rootChatSummaries,
      archivedSessionIds: [],
      selectedStatus: selectedStatus,
      selectedLaneId: selectedLaneId,
      searchText: searchText,
      organization: organization,
      orderedLanes: WorkPreviewData.rootLanes,
      pullRequests: WorkPreviewData.rootPullRequests
    )
  }

  var body: some View {
    NavigationStack {
      ScrollViewReader { proxy in
        List {
          WorkFiltersSection(
            searchText: $searchText,
            selectedLaneId: $selectedLaneId,
            selectedStatus: $selectedStatus,
            organization: $organization,
            filterOpen: filterOpen,
            activeFilterCount: (selectedStatus != .all ? 1 : 0) + (selectedLaneId != "all" ? 1 : 0),
            lanes: WorkPreviewData.rootLanes,
            onClear: clearFilters
          )
          .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 8, trailing: 16))
          .listRowBackground(Color.clear)
          .listRowSeparator(.hidden)

          ForEach(presentation.sessionGroups) { group in
            WorkSidebarSectionHeader(
              group: group,
              collapsed: collapsedSectionIds.contains(group.id),
              onToggle: { toggleCollapsed(group.id) }
            )
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 2, trailing: 16))

            if !collapsedSectionIds.contains(group.id) {
              ForEach(group.sessions) { session in
                WorkSessionListRow(
                  session: session,
                  lane: WorkPreviewData.rootLanes.first(where: { $0.id == session.laneId }),
                  chatSummary: WorkPreviewData.rootChatSummaries[session.id],
                  isArchived: false,
                  transitionNamespace: nil,
                  selectedSessionId: $selectedSessionId,
                  isSelecting: false,
                  isChecked: false,
                  onLongPressSelect: { _ in },
                  onToggleSelect: { _ in },
                  onOpen: { selectedSessionId = $0.id },
                  onPin: { _ in },
                  onRename: { _ in },
                  onStopRuntime: { _ in },
                  onDelete: { _ in },
                  onCopyId: { _ in },
                  onCopyDeepLink: { _ in },
                  onGoToLane: { _ in }
                )
                .id(session.id)
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
              }
            }
          }
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .scrollContentBackground(.hidden)
        .contentMargins(.bottom, 72, for: .scrollContent)
        .adeScreenBackground()
        .adeNavigationGlass()
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
          // No count pill: the attention rollup is the bell, once, and nowhere
          // else. See the note where `WorkLiveCountPill` used to be defined.
          ADERootTopBar(title: "Work") {
            EmptyView()
          }
        }
      }
    }
    .environmentObject(WorkPreviewData.syncService)
  }

  private func clearFilters() {
    searchText = ""
    selectedLaneId = "all"
    selectedStatus = .all
  }

  private func toggleCollapsed(_ id: String) {
    if collapsedSectionIds.contains(id) {
      collapsedSectionIds.remove(id)
    } else {
      collapsedSectionIds.insert(id)
    }
  }
}

// MARK: - Proof + Tools fixtures

/// Fixture data for the Proof sheet, its full-screen viewer, and the Work Tools
/// sheet. Everything here is synthesised in-process: no sync socket, no brain,
/// no network, no files on disk. That is what makes these screens renderable in
/// an Xcode preview and on a bare simulator (see `ADEPreviewScreenHost`).
@MainActor
enum WorkProofPreviewData {
  static let laneId = WorkPreviewData.lane.id

  /// A plausible captured page, drawn rather than bundled so the fixture adds
  /// no binary assets to the app.
  static func pageImage(
    host: String,
    heading: String,
    accent: UIColor,
    dark: Bool = false
  ) -> UIImage {
    let size = CGSize(width: 1_180, height: 820)
    let renderer = UIGraphicsImageRenderer(size: size)
    return renderer.image { context in
      let cg = context.cgContext
      let page = dark ? UIColor(white: 0.09, alpha: 1) : UIColor.white
      page.setFill()
      cg.fill(CGRect(origin: .zero, size: size))

      // Browser chrome.
      let chromeHeight: CGFloat = 92
      (dark ? UIColor(white: 0.16, alpha: 1) : UIColor(white: 0.94, alpha: 1)).setFill()
      cg.fill(CGRect(x: 0, y: 0, width: size.width, height: chromeHeight))
      for (index, dotColor) in [UIColor.systemRed, .systemOrange, .systemGreen].enumerated() {
        dotColor.setFill()
        cg.fillEllipse(in: CGRect(x: 26 + CGFloat(index) * 26, y: 34, width: 16, height: 16))
      }
      let field = CGRect(x: 120, y: 26, width: size.width - 176, height: 40)
      (dark ? UIColor(white: 0.24, alpha: 1) : UIColor.white).setFill()
      UIBezierPath(roundedRect: field, cornerRadius: 12).fill()
      draw(
        host,
        at: CGPoint(x: field.minX + 16, y: field.minY + 10),
        font: .systemFont(ofSize: 19, weight: .regular),
        color: dark ? UIColor(white: 0.75, alpha: 1) : UIColor(white: 0.35, alpha: 1)
      )

      // Page body: a heading, a rule, and a couple of content blocks.
      draw(
        heading,
        at: CGPoint(x: 64, y: chromeHeight + 60),
        font: .systemFont(ofSize: 46, weight: .bold),
        color: dark ? .white : UIColor(white: 0.1, alpha: 1)
      )
      accent.setFill()
      UIBezierPath(
        roundedRect: CGRect(x: 64, y: chromeHeight + 132, width: 150, height: 8),
        cornerRadius: 4
      ).fill()

      let line = dark ? UIColor(white: 0.22, alpha: 1) : UIColor(white: 0.9, alpha: 1)
      for row in 0..<5 {
        line.setFill()
        let width = [820.0, 700.0, 780.0, 540.0, 660.0][row]
        UIBezierPath(
          roundedRect: CGRect(x: 64, y: chromeHeight + 190 + CGFloat(row) * 34, width: width, height: 14),
          cornerRadius: 7
        ).fill()
      }

      accent.withAlphaComponent(0.16).setFill()
      UIBezierPath(
        roundedRect: CGRect(x: 64, y: chromeHeight + 400, width: size.width - 128, height: 220),
        cornerRadius: 20
      ).fill()
      accent.setFill()
      UIBezierPath(
        roundedRect: CGRect(x: 96, y: chromeHeight + 440, width: 232, height: 52),
        cornerRadius: 14
      ).fill()
      draw(
        "Continue",
        at: CGPoint(x: 148, y: chromeHeight + 454),
        font: .systemFont(ofSize: 21, weight: .semibold),
        color: .white
      )
    }
  }

  private static func draw(_ text: String, at point: CGPoint, font: UIFont, color: UIColor) {
    (text as NSString).draw(
      at: point,
      withAttributes: [.font: font, .foregroundColor: color]
    )
  }

  static func artifact(
    id: String,
    kind: String,
    title: String,
    minutesAgo: Int,
    mimeType: String
  ) -> ComputerUseArtifactSummary {
    ComputerUseArtifactSummary(
      id: id,
      artifactKind: kind,
      backendStyle: "local",
      backendName: "ade-browser",
      sourceToolName: "browser",
      originalType: kind == "video_recording" ? "video" : "image",
      title: title,
      description: nil,
      uri: "ade://artifact/\(id)",
      storageKind: "file",
      mimeType: mimeType,
      metadataJson: nil,
      laneId: laneId,
      createdAt: WorkPreviewData.iso(minutesAgo: minutesAgo),
      ownerKind: "chat_session",
      ownerId: WorkPreviewData.chatSummary.sessionId,
      relation: "evidence",
      reviewState: nil,
      workflowState: nil,
      reviewNote: nil
    )
  }

  /// Oldest first — the host appends, and the sheet reverses for display.
  static let artifacts: [ComputerUseArtifactSummary] = [
    artifact(
      id: "proof-6",
      kind: "screenshot",
      title: "Browser tool · example.com",
      minutesAgo: 61 * 24 * 3,
      mimeType: "image/png"
    ),
    artifact(
      id: "proof-5",
      kind: "screenshot",
      title: "Checkout total updates after promo code",
      minutesAgo: 260,
      mimeType: "image/png"
    ),
    artifact(
      id: "proof-4",
      kind: "video_recording",
      title: "Sign-in flow · docs.example.com",
      minutesAgo: 47,
      mimeType: "video/mp4"
    ),
    artifact(
      id: "proof-3",
      kind: "screenshot",
      title: "Browser tool · settings.example.com",
      minutesAgo: 18,
      mimeType: "image/png"
    ),
    artifact(
      id: "proof-2",
      kind: "screenshot",
      title: "Empty state after clearing every filter",
      minutesAgo: 4,
      mimeType: "image/png"
    ),
    artifact(
      id: "proof-1",
      kind: "screenshot",
      title: "Browser tool · app.example.com",
      minutesAgo: 0,
      mimeType: "image/png"
    ),
  ]

  static let content: [String: WorkLoadedArtifactContent] = [
    "proof-1": .image(
      pageImage(host: "app.example.com/dashboard", heading: "Dashboard", accent: .systemIndigo)
    ),
    "proof-2": .image(
      pageImage(host: "app.example.com/inbox?q=", heading: "Nothing here yet", accent: .systemTeal)
    ),
    "proof-3": .image(
      pageImage(host: "settings.example.com/profile", heading: "Profile", accent: .systemPink, dark: true)
    ),
    // A capture whose bytes never arrived. The row falls back to the warning
    // glyph and the viewer prints the reason instead of a blank page.
    "proof-4": .video(URL(fileURLWithPath: "/tmp/ade-preview-recording.mp4")),
    "proof-5": .error("Couldn't load this artifact."),
    "proof-6": .image(
      pageImage(host: "example.com", heading: "Example Domain", accent: .systemBlue)
    ),
  ]

  /// Proof tagged with the turn that filed it, for the grouped sheet and the
  /// answer fixture.
  static let turnArtifacts: [ComputerUseArtifactSummary] = artifacts.map { artifact in
    var tagged = artifact
    let turn = ["proof-1", "proof-2", "proof-3"].contains(artifact.id) ? "turn-2" : "turn-1"
    tagged.metadataJson = "{\"turnId\":\"\(turn)\",\"proofSource\":\"ade-capture\"}"
    return tagged
  }

  /// The second turn's answer, citing proof the way an agent writes it.
  static let answerMarkdown = """
  The dashboard loads, and the empty inbox now explains itself.

  ![The dashboard after sign-in](ade-proof://proof-1)

  ![Signing in, start to finish](ade-proof://proof-4)

  ```proof-compare
  before: proof-3 Profile page before the change
  after: proof-2 Inbox with every filter cleared
  caption: The empty state now names the filters to clear. The preview data has no messages.
  ```

  The export screen did not come through this time:

  ![The export screen](ade-proof://proof-5)
  """

  /// `chat-links`: an answer with a web link, an ADE chat link and a skill
  /// chip, for the long-press link menu and the skill sheet.
  static let linksMarkdown = """
  Fixed it. The root cause is described in [Apple's TabView notes](https://developer.apple.com/documentation/swiftui/tabview), and the follow-up lives in [the phone perf chat](ade://session/preview-chat-2).

  Run `/quality` next to review the change.
  """

  @MainActor static let linksTranscript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let stamp = ISO8601DateFormatter().string(from: Date())
    return [
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 1, event: .userMessage(text: "Why does the Work tab lag?", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 2, event: .assistantText(text: linksMarkdown, turnId: "turn-1", itemId: "a1")),
    ]
  }()

  static let commentsMarkdown = """
  ## What changed

  The Work tab lagged because every transcript row re-parsed its markdown on each refresh. Rows now keep their parsed blocks and only the streaming tail is parsed again.

  Three things moved:

  - The block cache is keyed by the message digest, not the text.
  - A long reply is split into one cell per block, so a cell stays small.
  - Inline code keeps its own font run instead of a pill.

  ```swift
  let blocks = parseMarkdownBlocks(preview.text, digest: message.markdownDigest)
  ```

  | Surface | Before | After |
  | --- | --- | --- |
  | Scroll | 41 fps | 60 fps |
  | Open | 380 ms | 120 ms |

  Next I would measure the Lanes tab the same way, since it shares the row cache.
  """

  @MainActor static let commentsTranscript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let stamp = ISO8601DateFormatter().string(from: Date())
    var reply = WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 2, event: .assistantText(text: commentsMarkdown, turnId: "turn-1", itemId: "a1"))
    reply.threadCommentMessageKey = "item:turn-1:a1"
    return [
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 1, event: .userMessage(text: "Why does the Work tab lag?", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
      reply,
    ]
  }()

  static let skillInstructions = WorkSkillInstructions(
    status: "ready",
    name: "quality",
    description: "Make the code correct, clean, and current before it ships.",
    source: "project",
    path: "/Users/you/Projects/ADE/.claude/skills/quality/SKILL.md",
    body: """
    # Quality

    Run once the change works.

    1. **Review** the branch for correctness and security.
    2. **Fix** every verified finding.
    3. **Check** typecheck and the touched tests once, at the end.
    """,
    truncated: false
  )

  @MainActor static let transcript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    func at(_ minutesAgo: Int, _ sequence: Int, _ event: WorkChatEvent) -> WorkChatEnvelope {
      WorkChatEnvelope(
        sessionId: sessionId,
        timestamp: formatter.string(from: Date().addingTimeInterval(TimeInterval(-minutesAgo * 60))),
        sequence: sequence,
        event: event
      )
    }
    return [
      at(50, 1, .userMessage(text: "Record the sign-in flow on docs.example.com", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
      at(46, 2, .assistantText(text: "I recorded the sign-in flow.", turnId: "turn-1", itemId: "a1")),
      at(20, 3, .userMessage(text: "Check the dashboard and the empty inbox", attachments: nil, turnId: "turn-2", steerId: nil, deliveryState: nil, processed: true)),
      at(1, 4, .assistantText(text: answerMarkdown, turnId: "turn-2", itemId: "a2")),
    ]
  }()

  static let toolsFrame = pageImage(
    host: "app.example.com/dashboard",
    heading: "Dashboard",
    accent: .systemIndigo
  )

  static let toolsState = WorkToolsLaneState(
    laneId: laneId,
    activeTool: "browser",
    openTools: ["terminal", "browser", "git"],
    browser: WorkToolsBrowserState(
      tabs: [
        WorkToolsBrowserTab(
          id: "tab-1",
          title: "Dashboard · Example",
          url: "https://app.example.com/dashboard",
          ownerChatSessionId: nil,
          recording: false,
          active: true,
          handoffReason: nil
        ),
        WorkToolsBrowserTab(
          id: "tab-2",
          title: "Sign in to Example",
          url: "https://accounts.example.com/sign-in?redirect=/dashboard",
          ownerChatSessionId: WorkPreviewData.chatSummary.sessionId,
          recording: true,
          active: false,
          handoffReason: nil
        ),
        WorkToolsBrowserTab(
          id: "tab-3",
          title: "Settings",
          url: "https://settings.example.com/profile",
          ownerChatSessionId: nil,
          recording: false,
          active: false,
          handoffReason: nil
        ),
      ],
      latestObservation: WorkToolsObservation(
        path: "/preview/observation.png",
        caption: "app.example.com/dashboard"
      )
    ),
    browserUnavailable: nil,
    agentBrowserPresence: [
      WorkToolsAgentBrowserPresence(
        chatSessionId: WorkPreviewData.chatSummary.sessionId,
        tabId: "tab-2"
      )
    ],
    appControl: nil
  )

  /// The badge row's lane tool chips: the lane's simulator is up, the desktop
  /// browser has two tabs (one driven by an agent), and App Control is attached.
  static let toolChipsState = WorkToolsLaneState(
    laneId: laneId,
    activeTool: "ios",
    browser: WorkToolsBrowserState(tabs: Array(toolsState.browser?.tabs.prefix(2) ?? [])),
    agentBrowserPresence: toolsState.agentBrowserPresence,
    appControl: WorkToolsAppControlState(appName: "Ghost", status: "attached", driver: "cdp")
  )

  static let toolChipsAppleStatus = AppleDeviceStatus(
    laneId: laneId,
    device: AppleDeviceStatusDevice(
      udid: "preview-udid",
      name: "iPhone 16 Pro",
      family: "iphone",
      runtime: "iOS 26.0",
      state: "Booted"
    ),
    stream: AppleDeviceStatusStream(running: true),
    laneDevice: AppleDeviceStatusLaneDevice(udid: "preview-udid")
  )
}

/// A fixture screen selectable from the command line, so a screenshot of a
/// design change needs a simulator and nothing else:
///
///     xcrun simctl launch <udid> com.ade.ios -adePreviewScreen proof
///
/// DEBUG-only on both sides — the launch argument is ignored by a release
/// build because `ADEApp` never reads it there.
enum ADEPreviewScreen: String, CaseIterable {
  case proofList = "proof"
  case proofEmpty = "proof-empty"
  case proofViewer = "proof-viewer"
  case tools = "tools"
  /// A reply with links and a skill chip (long-press for the link menu, tap
  /// the chip for its instructions).
  case chatLinks = "chat-links"
  /// A long reply to select, copy and comment on (long-press a part, then
  /// Select text or Comment on this part). Comments are kept on the phone.
  case chatComments = "chat-comments"
  /// The skill instructions sheet on its own.
  case skillInstructions = "skill-instructions"
  /// The browser card with each tab's × (close with undo).
  case toolsClose = "tools-close"
  /// The same, opened with one tab's close waiting on Undo.
  case toolsClosePending = "tools-close-pending"
  case toolsLive = "tools-live"
  /// The live card when the tab's page did not load (a stopped dev server).
  case toolsLiveLoadError = "tools-live-load-error"
  /// The real chat with the lane tool chips (simulator, browser, App Control)
  /// in its floating badge row.
  case toolChips = "tool-chips"
  /// The simulator viewer, watching and controlling, over a drawn stand-in
  /// picture. See `AppleDeviceViewerPreview`.
  case appleViewer = "apple-viewer"
  case appleViewerControl = "apple-viewer-control"
  /// The lane's screen and App Control on the live stage, full screen, over
  /// drawn stand-ins. See `MacDesktopViewerPreview`, `AppControlViewerPreview`.
  case linuxDesktopCard = "linux-desktop-card"
  case macDesktopViewer = "mac-desktop-viewer"
  case macDesktopViewerControl = "mac-desktop-viewer-control"
  case appControlViewer = "app-control-viewer"
  /// The real chat, idle past its prompt cache, with the Compact first chip
  /// floating above the composer.
  case compactFirst = "compact-first"
  /// The real chat with an effort change held until background work ends: the
  /// "Effort pending" chip floating above the composer.
  case pendingSettings = "pending-settings"
  /// Scroll benchmark over a real transcript file. See `WorkChatScrollBench.swift`.
  case chatScroll = "chat-scroll"
  case queuedSteerDetail = "queued-steer"
  /// The real Work root with one offline machine seeded into the activity model,
  /// to screenshot that the list does NOT banner it. See
  /// `WorkConnectivityBannerPreviewHost`.
  case connectivityBanner = "connectivity-banner"
  /// The real chat with a seeded draft: image, pasted-file, PR, machine and
  /// link pills in the composer, and a sent bubble naming `[Image #1]`. See
  /// `WorkComposerPillsPreviewHost`.
  case composerPills = "composer-pills"
  /// The real chat with a model tag in the draft and a seeded model catalog,
  /// so the `@` menu's Models section and the tag's part editor can be driven.
  case composerModelChips = "composer-model-chips"
  /// The real chat routed to an ADE Cloud computer with no live link, with its
  /// saved chats and lanes and the account's machines seeded, so the `@` menu
  /// built with no computer to ask can be driven.
  case composerCloudRestingMentions = "composer-cloud-resting-mentions"
  /// An answer that cites proof inline and as a before/after pair.
  case proofAnswer = "proof-answer"
  /// The real Work tab list seeded with lanes, subagents, CLI rows and PR
  /// badges. See `WorkListPreviewHost`.
  case workList = "work-list"
  /// The Work list's row states from the provider work: Stopped, Ready, Sign
  /// in needed, a CLI's own failure, and a goal on an OpenCode row. See
  /// `WorkListPreviewData.statesFixture`.
  case workListStates = "work-list-states"
  /// An OpenCode chat with a goal (the shared `ChatGoal` record) in the
  /// composer's goal chip. `-adePreviewOpenGoal` opens its sheet.
  case chatGoal = "chat-goal"
  /// A Codex chat with a live `thread/goal` and a compact that had nothing to
  /// compact yet; `-adePreviewOpenGoal` opens the goal sheet with Pause, Mark
  /// blocked, Mark reached and Clear.
  case chatGoalCodex = "chat-goal-codex"
  /// A Codex chat with auto-review rows: blocked with "Approve anyway" and
  /// "Why" open (`-adePreviewOpenWhy`), approved, and still checking.
  case chatAutoReview = "chat-auto-review"
  /// Every What's new page, in the sheet that opens on the Hub.
  case whatsNew = "whats-new"
  /// The New Chat page with fixture lanes and Claude/Codex limits. See
  /// `WorkNewChatPreviewHost` in `WorkNewChatScreen.swift`.
  case newChat = "new-chat"
  /// Banked limit resets: a usable Fable reset and a blocked weekly reset.
  /// See `ADEResetCreditRowsPreviewHost` in `ADEResetCreditRows.swift`.
  case limitResets = "limit-resets"
  /// The New Chat page started on a gateway-routed model
  /// (`opencode/opencode-go/deepseek-v4.1-flash`) and the long-branch lane, so
  /// the model chip's name/mark and the lane-selector layout are screenshotable
  /// with no pairing.
  case newChatDeepSeek = "new-chat-deepseek"
  case newChatDevin = "new-chat-devin"
  /// The New Chat page remembered on Fable 5.1 on a machine that lists 5.2:
  /// it opens on 5.2 with the "newer version" notice (ADE-300).
  case newChatModelUpgrade = "new-chat-model-upgrade"
  /// The real New Chat page with a Pro DAEX Cloud account seeded (its sizes,
  /// the Mac offered, credits, the cloud model list): pick DAEX Cloud in the
  /// machine menu for the joined pill and the computer sheet.
  case newChatCloud = "new-chat-cloud"
  /// The real Work tab whose New chat sends to a fake, slow machine
  /// (`WorkPhoneLaunchPreviewMachine`): Send opens the start's page at once,
  /// its steps move about once a second, then the chat shows in place.
  /// `-fail` fails the agent step once (Retry then works); `-cli` starts a
  /// CLI on this phone's own machine. `-lost-retry` loses the chat create's
  /// answer once, and its Retry's repeat answers the chat; `-lost-unclear`
  /// loses the first message's answer, and its Retry's check can't tell
  /// whether it arrived (no Retry after that).
  case newChatLaunch = "new-chat-launch"
  case newChatLaunchFail = "new-chat-launch-fail"
  case newChatLaunchCli = "new-chat-launch-cli"
  case newChatLaunchLostUnclear = "new-chat-launch-lost-unclear"
  case newChatLaunchLostRetry = "new-chat-launch-lost-retry"
  /// The real chat on Sonnet 5 on a machine that lists Sonnet 5.5: the
  /// composer offers the switch (ADE-300).
  case chatModelUpgrade = "chat-model-upgrade"
  /// The real model picker with fixture Custom harnesses. See
  /// `WorkModelPickerPreviewHost`.
  case modelPicker = "model-picker"
  /// A Copilot chat on Auto with the account's reported tiers (`copilotAutoTiers`).
  case modelPickerCopilot = "model-picker-copilot"
  /// The picker on a machine with nothing signed in: it opens on the Free
  /// page listing OpenCode Zen's free models. See `WorkFreeModelsPreviewHost`.
  case modelPickerFree = "model-picker-free"
  /// The Free page on a machine without OpenCode: "Get free models".
  case modelPickerFreeSetup = "model-picker-free-setup"
  /// The Free page while OpenCode downloads: "Getting free models…".
  case modelPickerFreeDownloading = "model-picker-free-downloading"
  /// Two chats taken over from a parent chat. Long-press a row for "Report
  /// back to …": grey with its reason on the DAEX Free Model one.
  case workReportBack = "work-report-back"
  /// New Chat on a machine with nothing signed in: it starts on the free
  /// default.
  case newChatFree = "new-chat-free"
  /// A new person's sign-in card before a send, with "Use a free model".
  case chatSignInFree = "chat-signin-free"
  /// The Hub's glass composer over a scrolling list; `-adePreviewFocusComposer`
  /// opens it. See `HubComposerPreviewHost` in `WorkNewChatScreen.swift`.
  case hubComposer = "hub-composer"
  /// The real new personal chat page (its machine pill and model button in
  /// the shared prompt box), with no machine behind it.
  case personalNewChat = "personal-new-chat"
  /// The real "Schedule send" sheet over a blank page, with its machine pill.
  case draftSchedule = "draft-schedule"
  /// The Chat Info sheet built from a real transcript file
  /// (`-adeBenchTranscript <path>`). See `WorkChatInfoPreviewHost`.
  case chatInfo = "chat-info"
  /// The Lanes list across machines. See `LanesAcrossMachinesPreviewHost`.
  case lanesMachines = "lanes-machines"
  /// The Archived filter's Recently deleted rows and the kept-work notice.
  /// See `LanesRecentlyDeletedPreviewHost`.
  case lanesRecentlyDeleted = "lanes-recently-deleted"
  /// The connected-machines card and MACHINES rows. See
  /// `SettingsMachinesPreviewHost`.
  case settingsMachines = "settings-machines"
  /// Settings › Integrations ("Connect apps") with fixture connected apps.
  case settingsIntegrations = "settings-integrations"
  /// One machine's page. See `SettingsMachinesPreviewHost`.
  case settingsMachinePage = "settings-machine-page"
  /// A machine page whose last connect failed: one status, one action.
  case settingsMachinePageFailing = "settings-machine-page-failing"
  /// Machines behind on their track: Update on each row, "Update all", and
  /// the ask before a restart. See `SettingsMachinesPreviewHost`.
  case settingsMachineUpdates = "settings-machine-updates"
  /// The Mac Studio's page with its ADE card and Update & restart.
  case settingsMachineUpdatePage = "settings-machine-update-page"
  /// Settings › Agents with three spend caps and spend so far. See
  /// `SpendCapPreviewHost` (`SettingsSpendCapPage.swift`).
  case settingsSpendCap = "settings-spend-cap"
  /// The Work list's slim "Couldn't load your chats" notice. See
  /// `WorkLoadNoticePreviewHost`.
  case workLoadNotice = "work-load-notice"
  /// Every kind of toast pill. See `ADEToastPreviewHost`.
  case toasts = "toasts"
  /// The Files workspace sheet. See `FilesWorkspacePickerPreviewHost`.
  case filesPicker = "files-picker"
  /// The flat PR list, detail tabs and diff page. See `PrFlatPreviews.swift`.
  case prsList = "prs-list"
  case prDetail = "pr-detail"
  /// Open PR with reactions and an editable own comment.
  case prConversation = "pr-conversation"
  case prFiles = "pr-files"
  case prDiff = "pr-diff"
  /// A PR description with a before/after pair, a picture and a video.
  case prMedia = "pr-media"
  case prChecks = "pr-checks"
  /// The Activity surfaces on the four board columns. See
  /// `ActivityDrawerSheet.swift` (fixture screens).
  case activityHub = "activity-hub"
  case activityDrawer = "activity-drawer"
  case chatConnecting = "chat-connecting"
  case liveActivity = "live-activity"
  /// AI accounts. See `SettingsProviderAccountsPreviews.swift`.
  case accounts = "accounts"
  case accountsOtherMachine = "accounts-other-machine"
  case accountDetail = "account-detail"
  case accountSignInClaude = "account-signin-claude"
  case accountSignInCodex = "account-signin-codex"
  case accountSignInDone = "account-signin-done"
  /// "Continue on another machine" with fixture machines and blockers. See
  /// `WorkCrossMachineHandoffPreviewHost`.
  case handoffSheet = "handoff-sheet"
  /// Every in-chat handoff card state stacked, plus the send gate's prompt
  /// (where new messages go).
  case handoffCard = "handoff-card"
  /// The main chat with its Side chat chip and a message from its side chat,
  /// under the side-chat panel slid up over it. See `WorkSideChatPreviewHost`.
  case sideChat = "side-chat"
  /// The same main chat with the panel down: the chip and the label.
  case sideChatMain = "side-chat-main"
  /// A chat ADE continued after a restart: one restart line with its time;
  /// no "Woke at" line and no resume message. A later ordinary wake keeps
  /// its look. Read through the saved-transcript parser. See
  /// `WorkRestartResumePreviewData`.
  case chatRestart = "chat-restart"
  /// The same events read through the live event decoder.
  case chatRestartLive = "chat-restart-live"
  /// A Muse chat whose turn stopped because Muse is signed out on its
  /// machine: the sign-in card in the composer's place. See
  /// `WorkProviderSignInPreviewMachine`.
  case chatSignIn = "chat-signin"
  /// The same chat after the sign-in: the message went again and was answered.
  case chatSignInRecovered = "chat-signin-recovered"
  /// A Muse chat before anything is sent: the machine says Muse has no login,
  /// so the card shows before a send.
  case chatSignInBeforeSend = "chat-signin-before-send"
  /// A Claude chat on an ADE Cloud computer whose turn stopped because Claude
  /// ended the account's pass: the pass card, not a sign-in on the computer.
  /// See `WorkCloudClaudePassPreviewMachine`.
  case chatSignInCloudPass = "chat-signin-cloud-pass"
  /// The same chat before anything is sent: the pass card holds the send.
  case chatSignInCloudPassBeforeSend = "chat-signin-cloud-pass-before-send"
  /// Settings › Account signed in, with three account machines. See
  /// `SettingsAccountPreviewHost`.
  case settingsAccount = "settings-account"
  /// The real Hub over a seeded account project list
  /// (`-adeHubAccountState <state>`). See `HubAccountPreviews.swift`.
  case hubAccount = "hub-account"
  /// Every Hub status line and empty grid of the account project list.
  case hubAccountStates = "hub-account-states"
  /// Settings › Account › Passwords over fixture items. See `PasswordsPreviewHost`.
  case passwords = "passwords"
  /// One fixture login's detail, with its live authenticator code.
  case passwordDetail = "password-detail"
  /// The CTO v2 surfaces. See `CtoPreviews.swift`.
  case ctoAvatar = "cto-avatar"
  case ctoWelcome = "cto-welcome"
  case ctoThread = "cto-thread"
  /// The CTO thread after it started work: task rows and the background tasks row.
  case ctoSpawns = "cto-spawns"
  case ctoProfile = "cto-profile"
  case ctoProfileLibrary = "cto-profile-library"
  case ctoSettingsLook = "cto-settings-look"
  case ctoSettingsBrain = "cto-settings-brain"
  case ctoSettingsMemory = "cto-settings-memory"
  case ctoSettingsRoutines = "cto-settings-routines"
  case ctoOffline = "cto-offline"
  /// A scout's avatar: the twelve animals at 24, 40 and 120 pt, and one playing each clip. See `BotAvatarView.swift`.
  case botAvatar = "bot-avatar"
  /// The Scouts tab and a scout's screens over fixture rows. See `BotsPreviews.swift`.
  case botsList = "bots-list"
  case botsListEmpty = "bots-list-empty"
  /// The Scouts tab while the person's own computer (the focused one) is off.
  case botsListOwnOff = "bots-list-own-off"
  case botsNew = "bots-new"
  case botsNewLook = "bots-new-look"
  /// "Make this a scout" on a plain chat, and the machine's refusal.
  case botsMakeScout = "bots-make-scout"
  case botsMakeScoutRefused = "bots-make-scout-refused"
  case botScreen = "bot-screen"
  case botScreenOffline = "bot-screen-offline"
  case botScreenFirst = "bot-screen-first"
  case botScreenAsk = "bot-screen-ask"
  case botProfileComputer = "bot-profile-computer"
  case botProfileComputerResting = "bot-profile-computer-resting"
  case botProfileApps = "bot-profile-apps"
  case botProfileActivity = "bot-profile-activity"
  case botSettings = "bot-settings"
  case botSettingsLook = "bot-settings-look"
  case botSettingsBrain = "bot-settings-brain"
  case botSettingsMemory = "bot-settings-memory"
  case botSettingsComputer = "bot-settings-computer"
  case botSettingsOffline = "bot-settings-offline"
  /// The launch update gate: the phone's cover (App Store, TestFlight) and a
  /// machine's card (from the phone, too old, ADE Cloud). See `UpdateGateViews.swift`.
  case updateGatePhone = "update-gate-phone"
  case updateGatePhoneTestFlight = "update-gate-phone-testflight"
  case updateGatePhoneBeta = "update-gate-phone-beta"
  case updateGateMachine = "update-gate-machine"
  case updateGateMachineOld = "update-gate-machine-old"
  case updateGateCloud = "update-gate-cloud"
  case activityIndicators = "activity-indicators"

  /// `-adePreviewScreen <value>`. Matches the shape `simctl launch` and the
  /// Xcode scheme editor both use for launch arguments.
  static var requested: ADEPreviewScreen? {
    let arguments = ProcessInfo.processInfo.arguments
    guard let flagIndex = arguments.firstIndex(of: "-adePreviewScreen"),
          arguments.index(after: flagIndex) < arguments.endIndex else {
      return nil
    }
    return ADEPreviewScreen(rawValue: arguments[arguments.index(after: flagIndex)])
  }
}

/// Hosts one fixture screen full-bleed so it can be screenshotted on a
/// simulator with no brain, no pairing, and no network. Selected by a launch
/// argument in `ADEApp`; DEBUG-only, so it cannot exist in a release build.
struct ADEPreviewScreenHost: View {
  let screen: ADEPreviewScreen

  @State private var content = WorkProofPreviewData.content

  var body: some View {
    switch screen {
    case .proofList:
      WorkProofSheet(
        artifacts: WorkProofPreviewData.turnArtifacts,
        transcript: WorkProofPreviewData.transcript,
        artifactContent: $content,
        isRefreshing: false,
        refreshError: nil,
        onRefresh: {},
        onLoadArtifact: { _, _ in }
      )
    case .proofEmpty:
      WorkProofSheet(
        artifacts: [],
        artifactContent: .constant([:]),
        isRefreshing: false,
        refreshError: nil,
        onRefresh: {},
        onLoadArtifact: { _, _ in }
      )
    case .proofAnswer:
      // Hosted the way the transcript hosts a row, so anything a
      // `UIHostingConfiguration` cell cannot draw shows up here too.
      WorkPreviewTranscriptList(rows: [AnyView(
        WorkMarkdownRenderer(markdown: WorkProofPreviewData.answerMarkdown)
          .environment(\.workProofCitations, WorkProofCitationContext(
            artifactsById: Dictionary(uniqueKeysWithValues: WorkProofPreviewData.turnArtifacts.map { ($0.id, $0) }),
            content: content,
            load: { _, _ in }
          ))
      )])
      .background(ADEColor.pageBackground.ignoresSafeArea())
    case .proofViewer:
      WorkProofViewer(
        artifacts: WorkProofPreviewData.artifacts.reversed(),
        artifactContent: WorkProofPreviewData.content,
        initialArtifactId: "proof-1",
        onLoadArtifact: { _, _ in }
      )
    case .appleViewer, .appleViewerControl:
      AppleDeviceViewer(
        laneId: WorkProofPreviewData.laneId,
        preview: AppleDeviceViewerPreview(
          status: WorkProofPreviewData.toolChipsAppleStatus,
          mode: screen == .appleViewerControl ? .controlling : .watching
        )
      )
    case .linuxDesktopCard:
      ScrollView {
        MacDesktopCard(
          laneId: WorkProofPreviewData.laneId,
          macDesktop: {
            var state = MacDesktopViewerPreview.watching.desktop
            state.linuxDesktop = LinuxDesktopHostFacts(missing: [], encoder: "x264", installCommand: nil)
            state.windows = [WorkToolsMacDesktopWindow(id: 1, appName: "Terminal", title: "Linux lane")]
            return state
          }(),
          refreshTick: 0, refreshLane: {},
          macDesktopViewerPresented: .constant(false), macDesktopFrame: .constant(nil),
          loadedMacDesktopFramePath: .constant(nil), isLiveMacDesktopMounted: .constant(false)
        ).padding()
      }.background(ADEColor.pageBackground.ignoresSafeArea())
    case .macDesktopViewer, .macDesktopViewerControl:
      MacDesktopViewer(
        laneId: WorkProofPreviewData.laneId,
        initialState: nil,
        preview: {
          var preview = MacDesktopViewerPreview.watching
          preview.controlling = screen == .macDesktopViewerControl
          return preview
        }()
      )
    case .appControlViewer:
      AppControlViewer(
        laneId: WorkProofPreviewData.laneId,
        initialState: nil,
        preview: AppControlViewerPreview()
      )
    case .lanesMachines:
      LanesAcrossMachinesPreviewHost()
    case .lanesRecentlyDeleted:
      LanesRecentlyDeletedPreviewHost()
    case .settingsMachines:
      SettingsMachinesPreviewHost()
    case .settingsIntegrations:
      SettingsIntegrationsPreviewHost()
    case .settingsSpendCap:
      SpendCapPreviewHost()
    case .settingsMachinePage:
      SettingsMachinesPreviewHost(showsPage: true)
    case .settingsMachinePageFailing:
      SettingsMachinesPreviewHost(showsFailingPage: true)
    case .settingsMachineUpdates:
      SettingsMachinesPreviewHost(showsUpdates: true)
    case .settingsMachineUpdatePage:
      SettingsMachinesPreviewHost(showsPage: true, showsUpdates: true)
    case .workLoadNotice:
      WorkLoadNoticePreviewHost()
    case .toasts:
      ADEToastPreviewHost()
    case .filesPicker:
      FilesWorkspacePickerPreviewHost()
    case .prsList:
      PrsListPreviewHost()
    case .prDetail:
      PrDetailPreviewHost(tab: .overview)
    case .prConversation:
      PrDetailPreviewHost(tab: .overview, state: "open", conversation: true)
    case .prFiles:
      PrDetailPreviewHost(tab: .files)
    case .prMedia:
      PrDescriptionMediaPreviewHost()
    case .prDiff:
      PrDiffPreviewHost()
    case .prChecks:
      PrDetailPreviewHost(tab: .checks, state: "open")
    case .activityHub:
      ActivityHubPreviewHost()
    case .activityDrawer:
      ActivityDrawerPreviewHost()
    case .chatConnecting:
      ChatConnectingPreviewHost()
    case .liveActivity:
      LiveActivityPreviewHost()
    case .accounts:
      ProviderAccountsPreviewHost(screen: .list)
    case .accountsOtherMachine:
      ProviderAccountsPreviewHost(screen: .otherMachine)
    case .accountDetail:
      ProviderAccountsPreviewHost(screen: .detail)
    case .accountSignInClaude:
      ProviderAccountsPreviewHost(screen: .signInClaude)
    case .accountSignInCodex:
      ProviderAccountsPreviewHost(screen: .signInCodex)
    case .accountSignInDone:
      ProviderAccountsPreviewHost(screen: .signInDone)
    case .chatScroll:
      WorkChatScrollBenchScreen(options: .fromLaunchArguments())
    case .chatInfo:
      WorkChatInfoPreviewHost()
    case .tools:
      WorkToolsSheet(
        laneId: WorkProofPreviewData.laneId,
        tool: .browser,
        previewState: WorkProofPreviewData.toolsState,
        previewFrame: WorkProofPreviewData.toolsFrame
      )
    case .toolsClose:
      WorkToolsSheet(
        laneId: WorkProofPreviewData.laneId,
        tool: .browser,
        previewState: WorkProofPreviewData.toolsState,
        previewFrame: WorkProofPreviewData.toolsFrame,
        previewAllowsTabClose: true
      )
    case .toolsClosePending:
      WorkToolsSheet(
        laneId: WorkProofPreviewData.laneId,
        tool: .browser,
        previewState: WorkProofPreviewData.toolsState,
        previewFrame: WorkProofPreviewData.toolsFrame,
        previewAllowsTabClose: true,
        previewPendingCloseTabId: WorkProofPreviewData.toolsState.browser?.tabs.last?.id
      )
    case .toolsLive:
      WorkToolsSheet(
        laneId: WorkProofPreviewData.laneId,
        tool: .browser,
        previewState: WorkProofPreviewData.toolsState,
        previewFrame: WorkProofPreviewData.toolsFrame,
        previewLiveBrowser: true
      )
    case .toolsLiveLoadError:
      WorkToolsSheet(
        laneId: WorkProofPreviewData.laneId,
        tool: .browser,
        previewState: WorkProofPreviewData.toolsState,
        previewFrame: WorkProofPreviewData.toolsFrame,
        previewLiveBrowser: true,
        previewLiveLoadError: "ERR_CONNECTION_REFUSED"
      )
    case .chatLinks:
      NavigationStack {
        workPreviewChatSessionView(transcript: WorkProofPreviewData.linksTranscript)
      }
      .task {
        WorkSkillInstructionsModel.previewSkill = WorkProofPreviewData.skillInstructions
        // After the composer's own reset, which clears the chat's skills.
        try? await Task.sleep(for: .seconds(1))
        WorkThreadEntityDirectory.shared.record(skillNames: ["quality"])
      }
    case .chatComments:
      WorkThreadCommentsPreviewHost()
    case .skillInstructions:
      WorkSkillInstructionsSheet(
        sessionId: WorkPreviewData.chatSummary.sessionId,
        name: "quality",
        service: nil,
        previewState: .ready(WorkProofPreviewData.skillInstructions)
      )
    case .compactFirst:
      NavigationStack {
        workPreviewChatSessionView(compactFirst: true)
      }
    case .pendingSettings:
      NavigationStack {
        workPreviewChatSessionView(
          pendingSettingsAfterBackground: ["reasoningEffort"],
          reasoningEffortChange: AgentChatReasoningEffortChange(current: "high", next: "medium", appliesAfter: "turn")
        )
      }
    case .toolChips:
      NavigationStack {
        workPreviewChatSessionView(
          laneTools: WorkLaneToolsPreview(
            state: WorkProofPreviewData.toolChipsState,
            appleStatus: WorkProofPreviewData.toolChipsAppleStatus
          )
        )
      }
    case .queuedSteerDetail:
      // Presented as a real sheet rather than rendered full-bleed, so the
      // detents and drag indicator the sheet declares are the ones in the
      // screenshot.
      WorkQueuedSteerPreviewHost()
    case .connectivityBanner:
      WorkConnectivityBannerPreviewHost()
    case .composerPills:
      WorkComposerPillsPreviewHost()
    case .composerModelChips:
      WorkComposerModelChipsPreviewHost()
    case .composerCloudRestingMentions:
      WorkComposerCloudRestingMentionsPreviewHost()
    case .workList:
      WorkListPreviewHost()
    case .workListStates:
      WorkListPreviewHost(states: true)
    case .chatGoal:
      NavigationStack {
        workPreviewChatSessionView(
          transcript: WorkProviderRowsPreviewData.goalTranscript,
          provider: "opencode",
          chatGoal: WorkProviderRowsPreviewData.goal
        )
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    case .chatGoalCodex:
      NavigationStack {
        workPreviewChatSessionView(
          transcript: WorkProviderRowsPreviewData.codexGoalTranscript,
          provider: "codex",
          codexGoal: AgentChatCodexGoal(
            objective: "Every Work row reads the same state on the phone and the desktop",
            status: "active",
            tokensUsed: 182_000
          )
        )
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    case .whatsNew:
      Color.clear.sheet(isPresented: .constant(true)) { WhatsNewSheet(pages: WhatsNewPage.all) }
    case .chatAutoReview:
      NavigationStack {
        workPreviewChatSessionView(
          transcript: WorkProviderRowsPreviewData.autoReviewTranscript,
          provider: "codex"
        )
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    case .newChat:
      WorkNewChatPreviewHost()
    case .newChatDeepSeek:
      WorkNewChatPreviewHost(usesGatewayModelFixture: true)
    case .newChatDevin:
      WorkNewChatPreviewHost(devinFixture: true)
    case .newChatModelUpgrade:
      WorkNewChatPreviewHost(modelUpgradeFixture: true)
    case .newChatCloud:
      WorkNewChatPreviewHost(cloudAccountFixture: true)
    case .newChatLaunch:
      WorkPhoneLaunchPreviewHost(onAnotherMachine: true, failsAt: nil)
    case .newChatLaunchFail:
      WorkPhoneLaunchPreviewHost(onAnotherMachine: true, failsAt: .agent)
    case .newChatLaunchCli:
      WorkPhoneLaunchPreviewHost(onAnotherMachine: false, failsAt: nil)
    case .newChatLaunchLostUnclear:
      WorkPhoneLaunchPreviewHost(onAnotherMachine: true, failsAt: nil, lostAnswer: .openerUnclear)
    case .newChatLaunchLostRetry:
      WorkPhoneLaunchPreviewHost(onAnotherMachine: true, failsAt: nil, lostAnswer: .chatCreate)
    case .chatModelUpgrade:
      NavigationStack {
        workPreviewChatSessionView(
          modelUpgradeCandidates: ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5"]
        )
      }
    case .modelPicker:
      WorkModelPickerPreviewHost()
    case .modelPickerCopilot:
      WorkCopilotAutoPickerPreviewHost()
    case .modelPickerFree:
      WorkFreeModelsPickerPreviewHost(opencode: .ready)
    case .modelPickerFreeSetup:
      WorkFreeModelsPickerPreviewHost(opencode: .missing)
    case .modelPickerFreeDownloading:
      WorkFreeModelsPickerPreviewHost(opencode: .downloading)
    case .workReportBack:
      WorkReportBackMenuPreviewHost()
    case .newChatFree:
      WorkNewChatPreviewHost(freeModelsFixture: true)
    case .chatSignInFree:
      WorkFreeModelsSignInPreviewHost()
    case .hubComposer:
      HubComposerPreviewHost()
    case .personalNewChat:
      NavigationStack { PersonalChatNewScreen() }
    case .draftSchedule:
      WorkDraftSchedulePreviewHost()
    case .handoffSheet:
      WorkCrossMachineHandoffSheet(
        target: WorkCrossMachineHandoffPreviewData.target,
        previewOptions: WorkCrossMachineHandoffPreviewData.options
      )
      .environmentObject(WorkPreviewData.syncService)
    case .handoffCard:
      WorkCrossMachineHandoffCardsPreviewHost()
    case .sideChat:
      WorkSideChatPreviewHost(panelPresented: true)
    case .sideChatMain:
      WorkSideChatPreviewHost(panelPresented: false)
    case .chatRestart:
      NavigationStack {
        workPreviewChatSessionView(transcript: WorkRestartResumePreviewData.savedTranscript)
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    case .chatRestartLive:
      NavigationStack {
        workPreviewChatSessionView(transcript: WorkRestartResumePreviewData.liveTranscript)
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    case .chatSignIn:
      WorkProviderSignInPreviewHost()
    case .chatSignInRecovered:
      WorkProviderSignInPreviewHost(recovered: true)
    case .chatSignInBeforeSend:
      WorkProviderSignInPreviewHost(beforeSend: true)
    case .chatSignInCloudPass:
      WorkCloudClaudePassPreviewHost(beforeSend: false)
    case .chatSignInCloudPassBeforeSend:
      WorkCloudClaudePassPreviewHost(beforeSend: true)
    case .settingsAccount:
      SettingsAccountPreviewHost()
    case .hubAccount:
      HubAccountPreviewHost()
    case .hubAccountStates:
      HubAccountStatesPreviewHost()
    case .passwords:
      PasswordsPreviewHost(detail: false)
    case .passwordDetail:
      PasswordsPreviewHost(detail: true)
    case .ctoAvatar, .ctoWelcome, .ctoThread, .ctoSpawns, .ctoProfile, .ctoProfileLibrary,
         .ctoSettingsLook, .ctoSettingsBrain, .ctoSettingsMemory, .ctoSettingsRoutines, .ctoOffline:
      CtoPreviewHost(screen: screen)
    case .botAvatar:
      BotAvatarPreviewScreen()
    case .botsList:
      BotsListPreviewScreen()
    case .botsListEmpty:
      BotsListPreviewScreen(empty: true)
    case .botsListOwnOff:
      BotsListPreviewScreen(ownComputerOff: true)
    case .botsNew:
      NewBotPreviewScreen()
    case .botsNewLook:
      NewBotPreviewScreen(lookOpen: true)
    case .botsMakeScout:
      MakeScoutPreviewScreen()
    case .botsMakeScoutRefused:
      MakeScoutPreviewScreen(refusal: "That chat is working. Wait for its turn to end, then make it a \(Brand.botNoun).")
    case .botScreen:
      BotScreenPreviewScreen(variant: .chat)
    case .botScreenOffline:
      BotScreenPreviewScreen(variant: .offline)
    case .botScreenAsk:
      BotScreenPreviewScreen(variant: .ask)
    case .botScreenFirst:
      BotScreenPreviewScreen(variant: .firstMessage)
    case .botProfileComputer:
      BotScreenPreviewScreen(variant: .profileComputer)
    case .botProfileComputerResting:
      BotScreenPreviewScreen(variant: .profileComputerResting)
    case .botProfileApps:
      BotScreenPreviewScreen(variant: .profileApps)
    case .botProfileActivity:
      BotScreenPreviewScreen(variant: .profileActivity)
    case .botSettings:
      BotSettingsPreviewScreen()
    case .botSettingsLook:
      BotSettingsPreviewScreen(route: .look)
    case .botSettingsBrain:
      BotSettingsPreviewScreen(route: .brain)
    case .botSettingsMemory:
      BotSettingsPreviewScreen(route: .memory)
    case .botSettingsComputer:
      BotSettingsPreviewScreen(route: .home)
    case .botSettingsOffline:
      BotSettingsPreviewScreen(route: .memory, offline: true)
    case .updateGatePhone:
      PhoneUpdateGatePreviewHost()
    case .updateGatePhoneTestFlight:
      PhoneUpdateGatePreviewHost(source: .testFlight)
    case .updateGatePhoneBeta:
      PhoneUpdateGatePreviewHost(source: .betaApp)
    case .updateGateMachine:
      MachineVersionGatePreviewHost()
    case .updateGateMachineOld:
      MachineVersionGatePreviewHost(variant: .tooOld)
    case .updateGateCloud:
      MachineVersionGatePreviewHost(variant: .cloud)
    case .limitResets:
      ADEResetCreditRowsPreviewHost()
    case .activityIndicators:
      let iso = ISO8601DateFormatter()
      let t0 = iso.string(from: Date().addingTimeInterval(-12))
      let t1 = iso.string(from: Date().addingTimeInterval(-8))
      let t2 = iso.string(from: Date().addingTimeInterval(-4))
      NavigationStack {
        workPreviewChatSessionView(
          transcript: [
            WorkChatEnvelope(
              sessionId: WorkPreviewData.chatSummary.sessionId,
              timestamp: t0,
              sequence: 1,
              event: .userMessage(
                text: "Verify the æ-morph activity indicators across thinking, compacting, and live turns.",
                attachments: nil,
                turnId: "turn-live",
                steerId: nil,
                deliveryState: nil,
                processed: nil
              )
            ),
            WorkChatEnvelope(
              sessionId: WorkPreviewData.chatSummary.sessionId,
              timestamp: t1,
              sequence: 2,
              event: .contextCompact(
                summary: "Pre-compact tokens: 128000",
                isInProgress: true,
                postTokens: nil,
                turnId: "turn-live",
                compactionId: "cmp-live"
              )
            ),
            WorkChatEnvelope(
              sessionId: WorkPreviewData.chatSummary.sessionId,
              timestamp: t2,
              sequence: 3,
              event: .reasoning(
                text: "Checking the shared 20 fps cadence and optical alignment across desktop, web, and iOS.",
                turnId: "turn-live",
                itemId: "reason-live",
                summaryIndex: 0
              )
            ),
          ],
          isStreaming: true
        )
      }
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    }
  }
}

/// `settings-account`: seeds a signed-in account and three account machines
/// (online, asleep, offline), then mounts the real Account page. The GitHub
/// notice does not show: it needs a live machine with an open project.
private struct SettingsAccountPreviewHost: View {
  @EnvironmentObject private var fleet: MachineFleet
  @StateObject private var machineController = SettingsMachineController()
  @State private var seeded = false

  var body: some View {
    Group {
      if seeded {
        NavigationStack {
          SettingsAccountPage(
            syncService: WorkPreviewData.syncService,
            machineController: machineController,
            onSignIn: {},
            machinesPage: { AnyView(Text("Machines")) },
            integrationsPage: { AnyView(Text("Integrations")) }
          )
        }
        .environmentObject(WorkPreviewData.syncService)
      } else {
        ADEColor.surfaceBackground.ignoresSafeArea()
      }
    }
    .task {
      SettingsAccountPreviewData.seed()
      machineController.bind(syncService: WorkPreviewData.syncService, fleet: fleet)
      seeded = true
    }
  }
}

private enum SettingsAccountPreviewData {
  static let identity = AccountIdentity(
    userId: "user_2pQx7Lm9RkVa4TfB8cZy1HnE",
    displayName: "Sam Rivera",
    email: "sam.rivera@example.com",
    imageURL: nil,
    providerLabel: "GitHub",
    providerId: "github"
  )

  static var machines: [AccountMachine] {
    let now = Date().timeIntervalSince1970 * 1000
    let rows = [
      #"{"machineKey":"preview-studio","deviceId":"preview-studio-device","name":"Mac Studio","channel":"stable","platform":"darwin","deviceType":"desktop","online":true,"lastSeenAt":\#(now),"power":{"onExternalPower":true}}"#,
      #"{"machineKey":"preview-macbook","deviceId":"preview-macbook-device","name":"MacBook Pro","channel":"beta","platform":"darwin","deviceType":"laptop","online":false,"sleepState":"asleep","sleepStateAt":\#(now - 1_800_000),"lastSeenAt":\#(now - 1_800_000),"power":{"batteryPercent":64,"charging":false}}"#,
      #"{"machineKey":"preview-linux","deviceId":"preview-linux-device","name":"build-box","platform":"linux","deviceType":"server","online":false,"lastSeenAt":\#(now - 259_200_000)}"#,
    ]
    return rows.map { try! JSONDecoder().decode(AccountMachine.self, from: Data($0.utf8)) }
  }

  @MainActor
  static func seed() {
    AccountService.shared.seedPreviewSignedIn(identity)
    AccountService.shared.seedPreviewMachines(machines)
  }
}

/// Seeds the fixture chat's persisted draft — text with grammar tokens, plus an
/// image and a big-paste file in the offline attachment cache — then mounts the
/// real chat, so the composer restores both through its own draft path.
private struct WorkComposerPillsPreviewHost: View {
  @State private var seeded = false

  var body: some View {
    Group {
      if seeded {
        NavigationStack {
          workPreviewChatSessionView(transcript: WorkComposerPillsPreviewData.transcript)
        }
        .environmentObject(WorkPreviewData.syncService)
        .environmentObject(WorkPreviewData.dictationController)
      } else {
        ADEColor.surfaceBackground.ignoresSafeArea()
      }
    }
    .task {
      WorkComposerPillsPreviewData.seedDraft()
      seeded = true
    }
  }
}

/// The fixture chat on an ADE Cloud computer with no live link (the account
/// lists it, this phone holds no connection), seeded with that computer's
/// saved chats and lanes and the account's machines. Typing `@` in the real
/// composer lists them with no host to ask.
private struct WorkComposerCloudRestingMentionsPreviewHost: View {
  @State private var seeded = false

  var body: some View {
    Group {
      if seeded {
        NavigationStack {
          workPreviewChatSessionView()
        }
        .environmentObject(WorkPreviewData.syncService)
        .environmentObject(WorkPreviewData.dictationController)
      } else {
        ADEColor.surfaceBackground.ignoresSafeArea()
      }
    }
    .task {
      let sync = WorkPreviewData.syncService
      let now = Date().timeIntervalSince1970 * 1000
      // The computer's saved key (a deleted computer's): it needs no fleet,
      // and it takes the same menu path as an asleep one (no live link).
      sync.setRemoteMachineChatScope(
        sessionId: WorkPreviewData.chatSummary.sessionId,
        machineKey: ADECloudMachine.savedFleetKeyPrefix + "mk-cloud",
        projectId: "proj-cloud",
        projectRootPath: nil
      )
      let saved = [
        (WorkPreviewData.chatSummary.sessionId, "Fix iOS Work tab lag", "lane-upload", "Upload retries", "claude", now - 60_000),
        ("chat-upload-tests", "Fix flaky upload test", "lane-upload", "Upload retries", "codex", now - 600_000),
        ("chat-sync-banner", "Tidy the reconnect banner", "lane-banner", "Reconnect banner", "claude", now - 7_200_000),
      ]
      sync.cloudSavedChats = saved.map { id, title, laneId, laneName, provider, at in
        let json = #"{"machineKey":"mk-cloud","chatId":"\#(id)","title":"\#(title)","laneId":"\#(laneId)","laneName":"\#(laneName)","status":"idle","toolType":"\#(provider)-chat","provider":"\#(provider)","projectKey":"github.com/ade-dev/ade","projectId":"proj-cloud","lastSeq":1,"updatedAt":\#(at)}"#
        return try! JSONDecoder().decode(CloudSavedChatRow.self, from: Data(json.utf8))
      }
      let machines = [
        #"{"machineKey":"mk-cloud","name":"ADE Cloud","platform":"linux","deviceType":"server","online":false,"sleepState":"asleep","lastSeenAt":\#(now - 3_600_000)}"#,
        #"{"machineKey":"preview-studio","deviceId":"preview-studio-device","name":"Mac Studio","platform":"darwin","deviceType":"desktop","online":true,"lastSeenAt":\#(now)}"#,
      ]
      AccountService.shared.seedPreviewMachines(machines.map { try! JSONDecoder().decode(AccountMachine.self, from: Data($0.utf8)) })
      seeded = true
    }
  }
}

@MainActor
enum WorkCrossMachineHandoffPreviewData {
  static let target = WorkCrossMachineHandoffTarget(
    sessionId: "preview-chat",
    laneId: "preview-lane",
    title: "Fix the sync reconnect",
    provider: "claude",
    modelId: "anthropic/claude-sonnet-5",
    reasoningEffort: "high",
    runtimeMode: "edit",
    busy: true
  )

  static let options = AgentChatCrossMachineHandoffOptions(
    machines: [
      AgentChatCrossMachineHandoffMachineOption(machineKey: "studio", name: "Mac Studio", online: true, unavailableReason: nil, hasRepository: true),
      AgentChatCrossMachineHandoffMachineOption(machineKey: "air", name: "MacBook Air", online: true, unavailableReason: nil, hasRepository: false),
      AgentChatCrossMachineHandoffMachineOption(machineKey: "mini", name: "Mac mini", online: false, unavailableReason: "Offline since yesterday", hasRepository: true),
    ],
    blockers: [
      AgentChatCrossMachineHandoffBlocker(id: "dirty", title: "Uncommitted changes", detail: "4 files changed in this lane are not committed.", clearedByIncludeChanges: true, fixHint: nil),
      AgentChatCrossMachineHandoffBlocker(id: "no_upstream", title: "Branch not published", detail: "ade/sync-reconnect has no upstream on origin.", clearedByIncludeChanges: true, fixHint: "ade git push --lane preview-lane"),
      AgentChatCrossMachineHandoffBlocker(id: "merging", title: "A merge is in progress", detail: "Finish or abort it before moving this chat.", clearedByIncludeChanges: false, fixHint: nil),
    ],
    changes: AgentChatCrossMachineHandoffChanges(unpushedCommits: 2, changedFiles: 4)
  )

  static func record(_ state: AgentChatCrossMachineHandoffState, checkpoint: String? = nil, reason: String? = nil) -> AgentChatCrossMachineHandoffRecord {
    AgentChatCrossMachineHandoffRecord(
      handoffId: "h-\(state.wire)",
      state: state,
      checkpoint: checkpoint,
      targetMachineKey: "studio",
      targetMachineName: "Mac Studio",
      mode: "brief",
      reason: reason,
      targetSessionId: state == .continued || state == .unknown ? "remote-chat" : nil
    )
  }

  static let records: [AgentChatCrossMachineHandoffRecord] = [
    record(.pending),
    record(.awaitingApproval, reason: "The agent asked to move to the machine with the GPU."),
    record(.sending, checkpoint: "destination_ready"),
    record(.continued),
    record(.failed, reason: "Mac Studio does not have Claude signed in."),
    record(.unknown, reason: "The connection dropped after Mac Studio accepted."),
  ]
}

private struct WorkCrossMachineHandoffCardsPreviewHost: View {
  @StateObject private var gate = WorkHandoffSendGate()

  private var actions: WorkCrossMachineHandoffActions {
    WorkCrossMachineHandoffActions(
      keepHere: {},
      dismiss: {},
      resolveApproval: { _ in },
      acknowledge: { true },
      retry: {},
      open: {}
    )
  }

  var body: some View {
    ScrollView {
      VStack(spacing: 10) {
        ForEach(WorkCrossMachineHandoffPreviewData.records, id: \.handoffId) { record in
          if let model = workCrossMachineHandoffCardModel(record) {
            WorkCrossMachineHandoffCard(record: record, model: model, actions: actions)
          }
        }
        Button("Send on a continued chat") {
          Task { _ = await gate.ask(machine: "Mac Studio", branch: "ade/sync-reconnect") }
        }
        .padding(.top, 12)
      }
      .padding(16)
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .confirmationDialog(
      "This chat continues on \(gate.prompt?.machine ?? "another machine")",
      isPresented: Binding(get: { gate.prompt != nil }, set: { if !$0 { gate.answer(.cancel) } }),
      titleVisibility: .visible
    ) {
      Button("Continue on \(gate.prompt?.machine ?? "the other machine")") { gate.answer(.continueThere) }
      Button("Work here instead") { gate.answer(.workHere) }
      Button("Cancel", role: .cancel) { gate.answer(.cancel) }
    } message: {
      // Same copy as the chat's own dialog (`WorkChatSessionView`).
      Text(
        "Continue there takes your message to that chat (it's copied, paste it there). "
          + (gate.prompt?.branch.map { "Working here instead means both machines may change \($0)." }
            ?? "Working here instead means both machines may change the same branch.")
      )
    }
  }
}

/// The real model picker with fixture Custom harnesses, presented as the sheet
/// the phone shows. The host has no catalog, so the Custom rail and pane are
/// what this fixture proves.
/// `model-picker-copilot`: a Copilot chat on Auto, with the machine's
/// account tiers on the Auto row (`copilotAutoTiers`): Standard, High (the
/// pick, several passes), Max refused for the plan, and Intelligence. The
/// model rows carry Copilot's group, price band and a retiring model.
private struct WorkCopilotAutoPickerPreviewHost: View {
  init() {
    let tiers: [[String: Any]] = [
      ["tier": "standard", "label": "Standard", "enabled": true, "multiPass": false],
      ["tier": "high", "label": "High", "enabled": true, "multiPass": true],
      ["tier": "max", "label": "Max", "enabled": false, "multiPass": true, "reason": "Not on this Copilot plan"],
      ["tier": "intelligence", "label": "Intelligence", "enabled": true, "multiPass": false],
    ]
    func model(_ id: String, _ name: String, extra: [String: Any] = [:]) -> [String: Any] {
      [
        "id": id, "runtimeModelId": id.split(separator: "/").last.map(String.init) ?? id,
        "provider": "copilot", "providerKey": "github-copilot", "groupKey": "copilot",
        "displayName": name, "isDefault": id.hasSuffix("/auto"), "family": "github-copilot",
        "supportsTools": true, "isAvailable": true, "connected": true,
      ].merging(extra) { _, new in new }
    }
    let json: [String: Any] = [
      "fetchedAt": "2026-11-30T00:00:00.000Z",
      "groups": [[
        "key": "copilot", "displayName": "GitHub Copilot", "providers": [[
          "key": "github-copilot", "displayName": "GitHub Copilot", "badgeColor": "#8250DF", "modelCount": 5,
          // Copilot's own order (Fusion, Powerful, Versatile, Lightweight,
          // retiring last), not alphabetical: the picker keeps it.
          "subsections": [["key": "github-copilot", "label": "GitHub Copilot", "models": [
            model("github-copilot/auto", "Copilot Fusion", extra: ["copilotAutoTiers": tiers]),
            model("github-copilot/claude-opus-5.5", "Claude Opus 5.5", extra: ["copilotCategory": "powerful", "costTier": "very_high"]),
            model("github-copilot/gpt-6.1-terra", "GPT-6.1 Terra", extra: ["copilotCategory": "versatile", "costTier": "medium"]),
            model("github-copilot/mai-code-2-flash", "MAI Code 2 Flash", extra: ["copilotCategory": "lightweight", "costTier": "low"]),
            model("github-copilot/gpt-5.5", "GPT-5.5", extra: ["copilotCategory": "versatile", "costTier": "high", "retiringNote": "GPT-5.5 retires on 2027-01-15."]),
          ]]],
        ]],
      ]],
    ]
    if let data = try? JSONSerialization.data(withJSONObject: json),
       let catalog = try? JSONDecoder().decode(AgentChatModelCatalog.self, from: data) {
      // The picker reads the environment's service, the fixture one here.
      WorkPreviewData.syncService.seedPreviewChatModelCatalog(catalog)
      SyncMenuSafePublisher.shared.service.seedPreviewChatModelCatalog(catalog)
    } else {
      assertionFailure("The Copilot Auto preview catalog does not decode")
    }
  }

  var body: some View {
    NavigationStack {
      WorkModelPickerSheet(
        currentModelId: "github-copilot/auto",
        currentProvider: "copilot",
        isBusy: false,
        currentCopilotAutoTier: "high",
        onSelectCopilotTiers: { _, _ in },
        onSelect: { _, _, _, _ in }
      )
      .environmentObject(WorkPreviewData.syncService)
    }
  }
}

private struct WorkModelPickerPreviewHost: View {
  var body: some View {
    NavigationStack {
      WorkModelPickerSheet(
        currentModelId: WorkModelPickerPreviewData.currentModelId,
        currentProvider: "opencode",
        cursorAvailabilityMode: .chat,
        harnessPresets: WorkModelPickerPreviewData.presets,
        isBusy: false,
        onSelectPreset: { _ in },
        onSelect: { _, _, _, _ in }
      )
      .environmentObject(WorkPreviewData.syncService)
    }
  }
}

/// Seeds the model catalog the `@` menu and model tags read, plus a draft
/// holding one model tag, then mounts the real chat.
private struct WorkComposerModelChipsPreviewHost: View {
  @State private var seeded = false

  var body: some View {
    Group {
      if seeded {
        NavigationStack {
          workPreviewChatSessionView(transcript: WorkPreviewData.transcript)
        }
        .environmentObject(WorkPreviewData.syncService)
        .environmentObject(WorkPreviewData.dictationController)
      } else {
        ADEColor.surfaceBackground.ignoresSafeArea()
      }
    }
    .task {
      WorkComposerModelChipsPreviewData.seed()
      seeded = true
    }
  }
}

@MainActor
private enum WorkComposerModelChipsPreviewData {
  private static func model(
    _ id: String,
    _ name: String,
    group: String,
    provider: String,
    family: String,
    efforts: [String],
    defaultEffort: String?
  ) -> AgentChatModelCatalogModel {
    AgentChatModelCatalogModel(
      id: id,
      runtimeModelId: id,
      provider: group,
      providerKey: provider,
      groupKey: group,
      displayName: name,
      description: nil,
      isDefault: false,
      reasoningEfforts: efforts.map { AgentChatModelReasoningEffort(effort: $0, description: $0) },
      defaultReasoningEffort: defaultEffort,
      serviceTiers: nil,
      maxThinkingTokens: nil,
      modelId: id,
      family: family,
      supportsReasoning: !efforts.isEmpty,
      supportsTools: true,
      color: nil,
      isAvailable: true,
      connected: true,
      requiresConfiguration: false,
      sourceRuntime: nil,
      providerId: provider,
      providerName: nil,
      stale: false
    )
  }

  private static func group(_ key: String, _ name: String, provider: String, _ models: [AgentChatModelCatalogModel]) -> AgentChatModelCatalogGroup {
    AgentChatModelCatalogGroup(
      key: key,
      displayName: name,
      providers: [
        AgentChatModelCatalogProvider(
          key: provider,
          displayName: name,
          badgeColor: "#888888",
          modelCount: models.count,
          subsections: [AgentChatModelCatalogSubsection(key: provider, label: name, models: models)]
        )
      ]
    )
  }

  static func seed() {
    let claudeTiers = ["low", "medium", "high", "xhigh", "max", "ultracode"]
    let catalog = AgentChatModelCatalog(
      groups: [
        group("claude", "Claude", provider: "anthropic", [
          model("claude-opus-5-5", "Claude Opus 5.5", group: "claude", provider: "anthropic", family: "anthropic", efforts: claudeTiers, defaultEffort: "medium"),
          model("claude-sonnet-5-5", "Claude Sonnet 5.5", group: "claude", provider: "anthropic", family: "anthropic", efforts: claudeTiers, defaultEffort: "medium"),
          model("claude-fable-5-1", "Claude Fable 5.1", group: "claude", provider: "anthropic", family: "anthropic", efforts: claudeTiers, defaultEffort: "high"),
          model("claude-haiku-5-5", "Claude Haiku 5.5", group: "claude", provider: "anthropic", family: "anthropic", efforts: ["low", "medium", "high"], defaultEffort: "low"),
          model("claude-opus-5", "Claude Opus 5", group: "claude", provider: "anthropic", family: "anthropic", efforts: claudeTiers, defaultEffort: "medium"),
        ]),
        group("codex", "Codex", provider: "openai", [
          model("gpt-5.5-codex", "GPT-5.5 Codex", group: "codex", provider: "openai", family: "openai", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium"),
        ]),
        group("opencode", "OpenCode", provider: "opencode-go", [
          model("opencode/opencode-go/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", group: "opencode", provider: "opencode-go", family: "deepseek", efforts: [], defaultEffort: nil),
        ]),
      ],
      fetchedAt: "2026-11-06T00:00:00.000Z",
      stale: false
    )
    WorkModelMentionDirectory.shared.record(catalog: catalog)
    let key = WorkComposerDraftStore.chatKey(sessionId: WorkPreviewData.terminalSession.id)
    WorkComposerDraftStore.save(
      "Let's do just 1 for now, including group c. U can use @model:claude-opus-5-5?effort=medium&perm=default ",
      for: key
    )
  }
}

@MainActor
private enum WorkComposerPillsPreviewData {
  static let machineKey = "0123456789abcdef0123456789abcdef"
  static let machine: AccountMachine = {
    let json = """
      {"machineKey":"\(machineKey)","name":"Mac Studio","channel":"stable","online":true}
      """
    return try! JSONDecoder().decode(AccountMachine.self, from: Data(json.utf8))
  }()

  static let image: UIImage = {
    let size = CGSize(width: 240, height: 160)
    return UIGraphicsImageRenderer(size: size).image { context in
      let colors = [UIColor.systemTeal.cgColor, UIColor.systemIndigo.cgColor] as CFArray
      let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1])!
      context.cgContext.drawLinearGradient(
        gradient,
        start: .zero,
        end: CGPoint(x: size.width, y: size.height),
        options: []
      )
      UIColor.white.withAlphaComponent(0.85).setFill()
      UIBezierPath(roundedRect: CGRect(x: 24, y: 24, width: 120, height: 18), cornerRadius: 9).fill()
      UIBezierPath(roundedRect: CGRect(x: 24, y: 56, width: 190, height: 70), cornerRadius: 12).fill()
    }
  }()

  static let pastedText = (1...212).map { "line \($0): GET /api/lanes 200 in \($0 % 40)ms" }.joined(separator: "\n")

  static func seedDraft() {
    AccountService.shared.seedPreviewMachines([machine])
    let key = WorkComposerDraftStore.chatKey(sessionId: WorkPreviewData.terminalSession.id)
    guard let imageAttachment = workChatInputAttachment(from: image, filename: "screenshot.jpg") else { return }
    var pasted = WorkComposerBigPaste.attachment(for: pastedText, at: Date(timeIntervalSince1970: 1_760_000_000))
    pasted.state = .ready
    workChatPersistComposerAttachments([imageAttachment, pasted], for: key)
    // Left on the clipboard so a Paste in the fixture exercises the real
    // image-paste path (pill at the caret).
    UIPasteboard.general.image = image
    WorkComposerMentionTitleCache.remember(token: "@pr:pr-1318", title: "#1318 Configure a new lane")
    WorkComposerMentionTitleCache.remember(token: "@mac:\(machineKey)", title: "Mac Studio")
    WorkComposerDraftStore.save(
      "Fix [Image #1] like @pr:pr-1318 on @mac:\(machineKey), see [File #1: \(pasted.filename)] and https://linear.app/ade/issue/ADE-42 ",
      for: key
    )
  }

  static let transcript: [WorkChatEnvelope] = {
    let sentImage = WorkPendingUploadPreviewStore.shared.register([
      WorkChatInputAttachment(image: image, filename: "screenshot.jpg", state: .ready)
    ])
    return [
      WorkPreviewData.envelope(
        sequence: 1,
        event: .userMessage(
          text: "Make the header match [Image #1] and check @lane:3f2a9c1e-0000-4000-8000-000000000001 with @mac:\(machineKey) and @mcp:github against [File #1: notes.txt]",
          attachments: sentImage + [AgentChatFileRef(path: "/tmp/notes.txt", type: "file")],
          turnId: "turn-1",
          steerId: nil,
          deliveryState: "delivered",
          processed: true
        )
      ),
    ] + Array(WorkPreviewData.transcript.dropFirst())
  }()
}

@MainActor
private enum WorkModelPickerPreviewData {
  static let currentModelId = "opencode/opencode-go/deepseek-v4.1-flash"

  static let presets: [SyncMachineInventoryPreset] = [
    SyncMachineInventoryPreset(
      id: "hp_deepseek_flash",
      name: "DeepSeek Flash",
      harness: "opencode",
      model: "opencode/opencode-go/deepseek-v4.1-flash",
      logo: SyncMachineInventoryPresetLogo(kind: "provider", providerId: "deepseek"),
      accentColor: "#4d6bfe",
      bound: true
    ),
    SyncMachineInventoryPreset(
      id: "hp_opus_work",
      name: "Opus on work",
      harness: "claude",
      model: "claude-opus-5-5",
      logo: SyncMachineInventoryPresetLogo(kind: "ade", providerId: nil),
      accentColor: "#7c5ce0",
      bound: true
    ),
    SyncMachineInventoryPreset(
      id: "hp_haiku_sweeps",
      name: "Haiku sweeps",
      harness: "claude",
      model: "claude-haiku-5-5",
      logo: SyncMachineInventoryPresetLogo(kind: "provider", providerId: "claude"),
      accentColor: nil,
      bound: false
    ),
  ]
}

/// Backdrop that opens `WorkQueuedSteerDetailSheet` on appear, so the fixture
/// screenshot shows the sheet as the phone presents it.
private struct WorkDraftSchedulePreviewHost: View {
  @State private var presented = false

  var body: some View {
    ADEColor.surfaceBackground
      .ignoresSafeArea()
      .onAppear { presented = true }
      .sheet(isPresented: $presented) {
        WorkDraftScheduleSheet(
          scope: WorkDraftScope(),
          text: "Check the release notes before Friday",
          attachments: [],
          provider: "claude",
          modelId: "claude-sonnet-5",
          runtimeMode: "default",
          onScheduled: { _ in }
        )
        .presentationDetents([.large])
      }
  }
}

private struct WorkQueuedSteerPreviewHost: View {
  @State private var presented = false

  var body: some View {
    ADEColor.surfaceBackground
      .ignoresSafeArea()
      .onAppear { presented = true }
      .sheet(isPresented: $presented) {
        WorkQueuedSteerDetailSheet(
          steer: WorkQueuedSteerPreviewData.steer,
          capability: WorkQueuedSteerPreviewData.capability,
          turnActive: true,
          isLive: true,
          busy: false,
          onDispatchInline: {},
          onDispatchInterrupt: {},
          onBeginEdit: {},
          onCancel: {}
        )
        // The sheet offers [.medium, .large]; the fixture pins the large
        // detent so one screenshot shows every delivery option.
        .presentationDetents([.large])
      }
  }
}

@MainActor
private enum WorkQueuedSteerPreviewData {
  static let steer = WorkPendingSteerModel(
    id: "preview-steer-1",
    text: """
    Before you touch the transcript merge, re-read how the host writes a steered \
    message twice — `deliveryState: "queued"` when it is staged and non-queued \
    once the provider consumes it. Both rows reach the phone, so the prune has to \
    run before the idle filter, not after it.

    Then add the regression test for a still-pending steer: it has no graduating \
    row and must survive both prunes untouched.
    """,
    attachments: [
      AgentChatFileRef(path: "apps/ios/ADE/Views/Work/WorkErrorAndMessageHelpers.swift", type: "file"),
      AgentChatFileRef(path: "docs/features/chat/README.md", type: "file"),
    ],
    turnId: "preview-turn-1",
    timestamp: WorkPreviewData.timestamp
  )

  static let capability = workChatActiveSendCapability(
    provider: "claude",
    liveRedirectOnly: false,
    hostSupportsOpenCodeSteer: true
  )
}

#Preview("Proof sheet") {
  ADEPreviewScreenHost(screen: .proofList)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

#Preview("Proof sheet - empty") {
  ADEPreviewScreenHost(screen: .proofEmpty)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

#Preview("Proof viewer") {
  ADEPreviewScreenHost(screen: .proofViewer)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

#Preview("Queued steer detail") {
  ADEPreviewScreenHost(screen: .queuedSteerDetail)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

#Preview("Work tools sheet") {
  ADEPreviewScreenHost(screen: .tools)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

#Preview("Work chat - lane tool chips") {
  ADEPreviewScreenHost(screen: .toolChips)
    .environmentObject(WorkPreviewData.syncService)
    .preferredColorScheme(.dark)
}

/// Fixture-only render of the real Work tab root with one offline machine in the
/// activity model. It exists so a simulator screenshot can show that the Work
/// list does NOT banner that machine — presence is surfaced per-row in the
/// Activity drawer, not as a list-level banner — without needing a second Mac to
/// actually go offline. Reached with `-adePreviewScreen connectivity-banner`.
///
/// It deliberately mounts `WorkRootScreen` — not a hand-built lookalike — so the
/// screenshot exercises the real list, the real filter row, and the real
/// placement of anything that sits above the lane groups.
struct WorkConnectivityBannerPreviewHost: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @StateObject private var drawer = ActivityDrawerModel()
  @State private var seeded = false

  var body: some View {
    WorkRootScreen(isTabActive: true)
      .environmentObject(drawer)
      .onAppear(perform: seed)
  }

  private func seed() {
    guard !seeded else { return }
    seeded = true

    let projectId = "ade-connectivity-preview"
    syncService.pinActiveProjectForPreview(projectId: projectId)

    let now = Date()
    let offline = AccountAttentionMachine(
      machineKey: "studio-preview",
      name: "Arul’s Mac Studio",
      online: false,
      lastSeenAt: now.addingTimeInterval(-4 * 24 * 60 * 60)
    )
    let item = AccountAttentionItem(
      id: "preview-offline",
      revision: 1,
      fingerprint: "preview-offline:1",
      kind: .agent,
      eventKind: .agentRunning,
      phase: .running,
      activityTier: nil,
      machine: offline,
      project: AccountAttentionProject(projectId: projectId, name: "ADE"),
      title: "Offline preview session",
      preview: "Working",
      privacyPreview: "Agent working",
      destination: .session(sessionId: "preview-offline", itemId: nil, eventId: nil),
      occurredAt: now,
      updatedAt: now,
      seenAt: nil,
      dismissedAt: nil,
      expiresAt: nil
    )
    drawer.rebuild(from: AccountAttentionSnapshot(
      revision: 1,
      generatedAt: now,
      machines: nil,
      items: [item],
      tombstones: nil,
      itemsTruncated: false
    ))
  }
}

#Preview("Connectivity banner") {
  ADEPreviewScreenHost(screen: .connectivityBanner)
    .environmentObject(WorkPreviewData.syncService)
    .environmentObject(WorkPreviewData.dictationController)
    .preferredColorScheme(.light)
}
// MARK: - Work list fixture (`-adePreviewScreen work-list`)

/// DEBUG-only rows for the Work list, installed by `WorkRootScreen` in place of
/// the replicated database (see `installPreviewFixtureIfActive`). A simulator
/// has no machine to replicate from, so without this the list is empty.
@MainActor
final class WorkRootPreviewFixture {
  static var active: WorkRootPreviewFixture?

  let sessions: [TerminalSessionSummary]
  let lanes: [LaneSummary]
  let pullRequests: [PullRequestListItem]
  let chatSummaries: [String: AgentChatSessionSummary]
  /// Shows the list as attached to a live machine, so the header's create
  /// affordance renders enabled.
  let forcesLive = true
  /// `-adeWorkFixturePushChatAfter <s>`: opens the first chat after a delay,
  /// to measure the list while it is hidden behind a thread.
  var pushChatSessionId: String?
  var pushChatAfter: TimeInterval?

  init(
    sessions: [TerminalSessionSummary],
    lanes: [LaneSummary],
    pullRequests: [PullRequestListItem],
    chatSummaries: [String: AgentChatSessionSummary]
  ) {
    self.sessions = sessions
    self.lanes = lanes
    self.pullRequests = pullRequests
    self.chatSummaries = chatSummaries
  }
}

/// Mounts the real `WorkRootScreen` over `WorkListPreviewData`. Launch flags:
///
///     -adeWorkFixtureBurst <hz>          fake SyncService publishes (objectWillChange)
///     -adeWorkFixturePushChatAfter <s>   push the first chat after <s> seconds
///     -adeWorkFixtureUnread 0            no unread Activity item (badge off)
struct WorkListPreviewHost: View {
  /// `work-list-states`: the provider-work row states instead of the usual list.
  var states = false
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @StateObject private var drawer = ActivityDrawerModel()
  @State private var seeded = false
  @State private var burstTimer: Timer?

  var body: some View {
    Group {
      if seeded {
        WorkRootScreen(isTabActive: true)
      } else {
        Color.clear
      }
    }
    .environmentObject(drawer)
    .onAppear(perform: seed)
    // The simulator has no machine, so the connection code clears the project
    // catalog, and with it this fixture's project, which is in no catalog.
    // Keep the fixture's project active, or the list behind an open chat
    // empties and the chat is popped.
    .onReceive(syncService.$activeProjectId) { projectId in
      guard seeded, projectId != WorkListPreviewData.projectId else { return }
      syncService.setActiveProjectForTesting(projectId: WorkListPreviewData.projectId, rootPath: nil)
    }
  }

  private func seed() {
    guard !seeded else { return }
    let defaults = UserDefaults.standard
    syncService.pinActiveProjectForPreview(projectId: WorkListPreviewData.projectId)
    let fixture = states ? WorkListPreviewData.statesFixture() : WorkListPreviewData.fixture()
    let pushAfter = defaults.double(forKey: "adeWorkFixturePushChatAfter")
    if pushAfter > 0 {
      fixture.pushChatSessionId = WorkListPreviewData.parentChatId
      fixture.pushChatAfter = pushAfter
    }
    WorkRootPreviewFixture.active = fixture
    // `-adeWorkFixtureMenuActions 1`: advertise every session-menu command, so
    // the long-press menu renders whole (desktop parity screenshots).
    if defaults.string(forKey: "adeWorkFixtureMenuActions") == "1" {
      syncService.seedRemoteCommandActionsForPreview(WorkListPreviewData.sessionMenuActions)
    }
    WorkSeenStore.stamp(WorkListPreviewData.seenSessionIds)
    if defaults.object(forKey: "adeWorkFixtureUnread") as? String != "0" {
      seedUnreadActivity()
    }
    seeded = true
    let hz = defaults.double(forKey: "adeWorkFixtureBurst")
    if hz > 0 {
      let service = syncService
      burstTimer = Timer.scheduledTimer(withTimeInterval: 1 / hz, repeats: true) { _ in
        MainActor.assumeIsolated { service.objectWillChange.send() }
      }
    }
  }

  private func seedUnreadActivity() {
    let now = Date()
    let machine = AccountAttentionMachine(
      machineKey: "preview-mac",
      name: "Arul’s MacBook Pro",
      online: true,
      lastSeenAt: now
    )
    let item = AccountAttentionItem(
      id: "preview-needs-you",
      revision: 1,
      fingerprint: "preview-needs-you:1",
      kind: .agent,
      eventKind: .agentNeedsYou,
      phase: .needsYou,
      activityTier: nil,
      machine: machine,
      project: AccountAttentionProject(projectId: WorkListPreviewData.projectId, name: "ADE"),
      title: "Approve the migration plan",
      preview: "Waiting for your answer",
      privacyPreview: "Agent needs you",
      destination: .session(sessionId: WorkListPreviewData.needsYouChatId, itemId: nil, eventId: nil),
      occurredAt: now,
      updatedAt: now,
      seenAt: nil,
      dismissedAt: nil,
      expiresAt: nil
    )
    drawer.rebuild(from: AccountAttentionSnapshot(
      revision: 1,
      generatedAt: now,
      machines: nil,
      items: [item],
      tombstones: nil,
      itemsTruncated: false
    ))
  }
}

@MainActor
enum WorkListPreviewData {
  /// Every command the session menu checks for: lifecycle, hand-off, tags and
  /// the lane items. A fixture that advertises these renders the whole menu,
  /// and the sheets it opens can be shown.
  static let sessionMenuActions = [
    "chat.updateSession", "chat.regenerateSessionMetadata", "chat.restartSession", "chat.setSpawnKind",
    "chat.handoff", "chat.getCrossMachineHandoffOptions", "chat.startCrossMachineHandoff",
    "chat.cancelCrossMachineHandoff", "chat.retryCrossMachineHandoff", "automations.list", "automations.saveDraft", "automations.deleteRule",
    "session.settleSessions", "session.unsettleSessions", "session.setSettleOverride",
    "session.snoozeSession", "session.wakeSession", "work.deleteSession", "lanes.rename", "lanes.updateAppearance",
  ]

  static let projectId = "ade-work-list-preview"
  static let parentChatId = "wl-parent-chat"
  static let needsYouChatId = "wl-needs-you"

  private static func iso(_ minutesAgo: Int) -> String { WorkPreviewData.iso(minutesAgo: minutesAgo) }

  private static func lane(
    id: String,
    name: String,
    type: String = "worktree",
    branch: String,
    color: String?,
    icon: LaneIcon? = nil,
    dirty: Bool = false,
    ahead: Int = 0
  ) -> LaneSummary {
    LaneSummary(
      id: id,
      name: name,
      description: nil,
      laneType: type,
      baseRef: "main",
      branchRef: branch,
      worktreePath: "/Users/admin/Projects/ADE/.ade/worktrees/\(branch)",
      attachedRootPath: nil,
      isEditProtected: false,
      status: LaneStatus(dirty: dirty, ahead: ahead, behind: 0, remoteBehind: 0, rebaseInProgress: false),
      color: color,
      icon: icon,
      tags: [],
      folder: nil,
      createdAt: iso(60 * 24 * 3),
      archivedAt: nil,
      devicesOpen: nil
    )
  }

  static let primary = lane(id: "wl-lane-primary", name: "Primary", type: "primary", branch: "main", color: "#60a5fa", icon: .star, dirty: true, ahead: 2)
  static let hub = lane(id: "wl-lane-hub", name: "mobile work hub", branch: "ade/mobile-work-hub", color: "#a78bfa")
  static let perf = lane(id: "wl-lane-perf", name: "sync perf", branch: "ade/sync-perf", color: "#34d399", icon: .bolt)
  static let sim = lane(id: "wl-lane-sim", name: "ios sim editor", branch: "ade/ios-sim-editor", color: "#fb923c")
  static let docs = lane(id: "wl-lane-docs", name: "docs refresh", branch: "ade/docs-refresh", color: "#f472b6")

  private struct Row {
    var id: String
    var lane: LaneSummary
    var title: String
    var provider: String = "claude"
    var model: String = "claude-opus-5"
    /// "running" | "needs-you" | "done" | "snoozed" | "cli-running" | "cli-done"
    var state: String
    var minutesAgo: Int
    var preview: String
    var parentId: String? = nil
    /// The shared goal record on the chat's summary (`chatGoal`).
    var goal: ChatGoal? = nil
  }

  /// `work-list-states`: one lane per new row state from the provider work:
  /// a chat the person stopped ("Stopped"), a chat and a CLI that have run no
  /// turn ("Ready"), a CLI waiting on its sign-in ("Sign in needed"), a CLI
  /// whose turn ended on its own error ("Failed"), and an OpenCode chat with
  /// a goal on its row.
  static func statesFixture() -> WorkRootPreviewFixture {
    let rows: [Row] = [
      Row(id: "wl-state-goal", lane: hub, title: "Ship the Work header redesign", provider: "opencode", model: "opencode/claude-sonnet-5",
          state: "running", minutesAgo: 1, preview: "Moving the overflow menu into the header row.",
          goal: ChatGoal(objective: "The Work header fits on one row on every phone size", status: "active", checks: 2)),
      Row(id: "wl-state-stopped", lane: hub, title: "Rename the lane picker", provider: "droid", model: "droid/claude-sonnet-5",
          state: "stopped", minutesAgo: 6, preview: "Renamed 4 of 9 call sites."),
      Row(id: "wl-state-ready", lane: perf, title: "New chat", provider: "qwen", model: "qwen/qwen3-coder",
          state: "ready", minutesAgo: 2, preview: ""),
      Row(id: "wl-state-cli-ready", lane: perf, title: "devin", provider: "devin", model: "devin",
          state: "cli-ready", minutesAgo: 3, preview: ""),
      Row(id: "wl-state-cli-signin", lane: sim, title: "kimi", provider: "kimi", model: "kimi",
          state: "cli-signin", minutesAgo: 1, preview: "Model: not set"),
      Row(id: "wl-state-cli-failed", lane: sim, title: "pi", provider: "pi", model: "pi",
          state: "cli-failed", minutesAgo: 4, preview: "Error: the model refused the request."),
    ]
    return fixture(rows: rows, lanes: [hub, perf, sim])
  }

  private static let rows: [Row] = [
    Row(id: needsYouChatId, lane: primary, title: "Approve the migration plan", state: "needs-you", minutesAgo: 2,
        preview: "Should I drop the legacy lane_events table or keep it read-only?"),
    Row(id: "wl-primary-running", lane: primary, title: "Bump mobile build and publish TestFlight", provider: "codex", model: "gpt-6",
        state: "running", minutesAgo: 1, preview: "Archiving ADE and waiting for App Store Connect processing."),
    Row(id: "wl-primary-cli", lane: primary, title: "npm run test:desktop", state: "cli-done", minutesAgo: 95,
        preview: "Test Files  412 passed (412) · Duration 3m 41s"),
    Row(id: parentChatId, lane: hub, title: "Condense the Work header into one row", state: "running", minutesAgo: 1,
        preview: "Moving Linear, Cursor Cloud and Settings into the overflow menu."),
    Row(id: "wl-sub-1", lane: hub, title: "Find the desktop Cursor logo", state: "done", minutesAgo: 6,
        preview: "Desktop uses the lobehub Cursor mono glyph.", parentId: parentChatId),
    Row(id: "wl-sub-2", lane: hub, title: "Audit Work list observation", provider: "codex", model: "gpt-6", state: "running", minutesAgo: 1,
        preview: "WorkRootScreen reads 14 SyncService values in body.", parentId: parentChatId),
    Row(id: "wl-sub-3", lane: hub, title: "Screenshot light and dark headers", state: "needs-you", minutesAgo: 3,
        preview: "Which simulator should I boot?", parentId: parentChatId),
    Row(id: "wl-hub-cli", lane: hub, title: "codex", provider: "codex", model: "gpt-6", state: "cli-running", minutesAgo: 4,
        preview: "Running xcodebuild test-without-building…"),
    Row(id: "wl-perf-chat", lane: perf, title: "Coalesce roster publishes", state: "done", minutesAgo: 40,
        preview: "Roster deltas now batch at 60 ms; p95 publish 16 ms."),
    Row(id: "wl-sim-1", lane: sim, title: "Simulator inspector polish", provider: "cursor", model: "composer-2", state: "running", minutesAgo: 8,
        preview: "Tightening the element outline hit test."),
    Row(id: "wl-sim-2", lane: sim, title: "Preview target wiring", state: "done", minutesAgo: 180,
        preview: "Preview targets now resolve per lane."),
    // Only running work: folds into the Working shelf when "Fold busy lanes" is on.
    Row(id: "wl-docs-1", lane: docs, title: "Rewrite the lanes guide", state: "running", minutesAgo: 3,
        preview: "Updating the screenshots for the new lane header."),
    Row(id: "wl-docs-2", lane: docs, title: "Check every docs link", provider: "codex", model: "gpt-6", state: "running", minutesAgo: 5,
        preview: "41 of 120 links checked."),
    // Snoozed for three hours: lands on the Snoozed shelf with "back <time>".
    Row(id: "wl-perf-snoozed", lane: perf, title: "Flaky sync test triage", state: "snoozed", minutesAgo: 30,
        preview: "Parked until the CI runner is upgraded."),
  ]

  /// Rows the fixture marks as left since they finished, so a lane
  /// whose only finished row was read still folds (`workIsRowSeen`).
  static let seenSessionIds = ["wl-sim-2"]

  static func fixture() -> WorkRootPreviewFixture {
    fixture(rows: rows, lanes: [primary, hub, perf, sim, docs])
  }

  // The Duo fixtures' extra volume: the same five lanes plus four more, about
  // three dozen chats, with the long titles real chats get.
  static let release = lane(id: "wl-lane-release", name: "release 1.4 hardening", branch: "ade/release-1-4-hardening", color: "#f87171", dirty: true, ahead: 5)
  static let relay = lane(id: "wl-lane-relay", name: "pairing relay v2", branch: "ade/pairing-relay-v2", color: "#22d3ee")
  static let linear = lane(id: "wl-lane-linear", name: "linear sync", branch: "ade/linear-sync", color: "#818cf8")
  static let windows = lane(id: "wl-lane-windows", name: "windows desktop", branch: "ade/windows-desktop", color: "#facc15")

  private static let duoExtraRows: [Row] = [
    Row(id: "wl-rel-1", lane: release, title: "Investigate the crash when a lane is archived while its chat is still streaming output", state: "needs-you", minutesAgo: 4,
        preview: "Two fixes are possible; which one do you want me to ship in 1.4.2?"),
    Row(id: "wl-rel-2", lane: release, title: "Write release notes for 1.4.2 and the TestFlight changelog", provider: "codex", model: "gpt-6", state: "running", minutesAgo: 2,
        preview: "Drafting the Work tab section from the merged PR titles."),
    Row(id: "wl-rel-3", lane: release, title: "Bisect the sync regression between 1.4.0 and 1.4.1", state: "done", minutesAgo: 75,
        preview: "First bad commit: 3df23fc (coalesce roster deltas)."),
    Row(id: "wl-rel-4", lane: release, title: "pnpm -r test", state: "cli-done", minutesAgo: 120,
        preview: "Test Files  1288 passed (1288) · Duration 6m 02s"),
    Row(id: "wl-relay-1", lane: relay, title: "Move the pairing relay to Durable Objects with hibernation and per-machine rooms", state: "running", minutesAgo: 1,
        preview: "Porting the websocket fan-out; 14 of 22 handlers moved."),
    Row(id: "wl-relay-2", lane: relay, title: "Load test the relay with 500 concurrent phones", provider: "codex", model: "gpt-6", state: "running", minutesAgo: 6,
        preview: "p99 frame latency 41 ms at 350 phones; ramping to 500."),
    Row(id: "wl-relay-3", lane: relay, title: "Audit relay auth token refresh order", state: "needs-you", minutesAgo: 9,
        preview: "The refresh races the reconnect on a cold start. Should I serialize them?"),
    Row(id: "wl-relay-4", lane: relay, title: "Document the relay wire format", state: "done", minutesAgo: 300,
        preview: "docs/relay/wire-format.md is up to date."),
    Row(id: "wl-linear-1", lane: linear, title: "Map Linear workflow states onto ADE lane phases for every team", state: "running", minutesAgo: 3,
        preview: "Engineering and Design teams mapped; Support has a custom Triage state."),
    Row(id: "wl-linear-2", lane: linear, title: "Attach issues to chats from the composer", provider: "cursor", model: "composer-2", state: "done", minutesAgo: 50,
        preview: "Attach issue now lives in the chat menu and the rail."),
    Row(id: "wl-linear-3", lane: linear, title: "Backfill issue links for chats created before the sync existed", state: "snoozed", minutesAgo: 90,
        preview: "Waiting on the migration window."),
    Row(id: "wl-win-1", lane: windows, title: "Port the desktop app's tray menu and global shortcuts to Windows 11", state: "running", minutesAgo: 2,
        preview: "Tray icon renders; the global shortcut conflicts with PowerToys."),
    Row(id: "wl-win-2", lane: windows, title: "Fix ConPTY resize flicker in the Work terminal", provider: "codex", model: "gpt-6", state: "needs-you", minutesAgo: 12,
        preview: "Can you run the repro on the Surface and tell me if the flicker is gone?"),
    Row(id: "wl-win-3", lane: windows, title: "MSVC build of the native SQLite driver", state: "done", minutesAgo: 240,
        preview: "Builds clean with /permissive-; tests pass."),
    Row(id: "wl-win-4", lane: windows, title: "npm run build:win", state: "cli-running", minutesAgo: 5,
        preview: "electron-builder: packaging ADE-1.4.2-x64.exe"),
    Row(id: "wl-hub-2", lane: hub, title: "Make the sessions column fill its width and give titles two lines", state: "done", minutesAgo: 22,
        preview: "Rows now run edge to edge with 16 pt margins."),
    Row(id: "wl-hub-3", lane: hub, title: "Move chat actions into the rail and drop the floating pills on the inner display", provider: "codex", model: "gpt-6", state: "running", minutesAgo: 1,
        preview: "Chat Info, Proof and Pull Request now open in the tools pane."),
    Row(id: "wl-perf-2", lane: perf, title: "Profile the Work tab's tab-switch path and cut body evaluations in half", state: "running", minutesAgo: 7,
        preview: "WorkRootScreen body count down from 38 to 17 per switch."),
    Row(id: "wl-perf-3", lane: perf, title: "Measure cold launch on the iPhone Duo", provider: "codex", model: "gpt-6", state: "done", minutesAgo: 130,
        preview: "Cold launch 1.18 s; warm 0.41 s."),
    Row(id: "wl-sim-3", lane: sim, title: "Inspect mode: let the user draw a box and send the markup to the agent", state: "needs-you", minutesAgo: 15,
        preview: "Should the box snap to the element under it, or stay freehand?"),
    Row(id: "wl-docs-3", lane: docs, title: "Screenshot every Duo posture for the docs site", state: "done", minutesAgo: 400,
        preview: "Open, book, laptop and closed captured for all six tabs."),
    Row(id: "wl-primary-2", lane: primary, title: "Triage the overnight crash reports from TestFlight", provider: "cursor", model: "composer-2", state: "done", minutesAgo: 600,
        preview: "Three crashes, all in the same keyboard dismissal path."),
  ]

  /// The `duo-work*` fixtures' data: every row above plus the extra volume.
  static func duoFixture() -> WorkRootPreviewFixture {
    fixture(
      rows: rows + duoExtraRows,
      lanes: [primary, hub, release, relay, perf, sim, linear, windows, docs]
    )
  }

  private static func fixture(rows: [Row], lanes: [LaneSummary]) -> WorkRootPreviewFixture {
    var sessions: [TerminalSessionSummary] = []
    var summaries: [String: AgentChatSessionSummary] = [:]
    for row in rows {
      let isCli = row.state.hasPrefix("cli")
      let running = row.state == "running" || row.state == "cli-running"
      let needsYou = row.state == "needs-you"
      let snoozed = row.state == "snoozed"
      // A CLI at its prompt: its process runs, its turn does not.
      let cliAtPrompt = row.state == "cli-ready" || row.state == "cli-failed" || row.state == "cli-signin"
      let at = iso(row.minutesAgo)
      let preview: String? = row.preview.isEmpty ? nil : row.preview
      var session = WorkPreviewData.sessionFixture(
        id: row.id,
        lane: row.lane,
        title: row.title,
        toolType: isCli ? row.provider : "\(row.provider)-chat",
        status: running || needsYou || cliAtPrompt ? "running" : "ended",
        runtimeState: needsYou ? "waiting-input" : (running ? "active" : (cliAtPrompt ? "idle" : "exited")),
        startedAt: at,
        endedAt: running || needsYou || cliAtPrompt ? nil : at,
        preview: preview,
        summary: preview
      )
      session.lastActivityAt = at
      if snoozed {
        session.snoozedAt = at
        session.snoozedUntil = iso(-180)
      }
      switch row.state {
      case "stopped": session.lastTurnInterrupted = true
      case "ready", "cli-ready": session.awaitingFirstPrompt = true
      case "cli-failed": session.lastTurnFailedAt = at
      case "cli-signin":
        session.attentionRequestedAt = at
        session.signInNeeded = TerminalSignInNeed(provider: row.provider, reason: "signed-out-screen")
      default: break
      }
      if let parentId = row.parentId {
        session.spawnKind = .subagent
        session.orchestrationParentSessionId = parentId
      }
      sessions.append(session)
      guard !isCli else { continue }
      var summary = WorkPreviewData.chatSummaryFixture(
        sessionId: row.id,
        lane: row.lane,
        title: row.title,
        goal: row.title,
        status: running || needsYou ? "active" : "ended",
        startedAt: at,
        endedAt: running || needsYou ? nil : at,
        lastActivityAt: at,
        preview: row.preview
      )
      summary.provider = row.provider
      summary.model = row.model
      summary.awaitingInput = needsYou
      summary.chatGoal = row.goal
      if row.state == "stopped" { summary.lastTurnInterrupted = true }
      if row.state == "ready" {
        summary.status = "idle"
        summary.lastOutputPreview = nil
      }
      if let parentId = row.parentId {
        summary.spawnKind = .subagent
        summary.orchestrationParentSessionId = parentId
      }
      summaries[row.id] = summary
    }
    return WorkRootPreviewFixture(
      sessions: sessions,
      lanes: lanes,
      pullRequests: [
        pullRequest(id: "wl-pr-hub", lane: hub, number: 1304, title: "Work tab header in one row", state: "open", checks: "success"),
        pullRequest(id: "wl-pr-perf", lane: perf, number: 1298, title: "Coalesce roster publishes", state: "merged", checks: "success"),
        pullRequest(id: "wl-pr-sim", lane: sim, number: 1240, title: "iOS sim editor polish", state: "open", checks: "pending"),
        pullRequest(id: "wl-pr-release", lane: release, number: 1311, title: "1.4.2 hardening", state: "open", checks: "failure"),
        pullRequest(id: "wl-pr-relay", lane: relay, number: 1302, title: "Pairing relay v2", state: "draft", checks: "pending"),
      ].filter { pr in lanes.contains { $0.id == pr.laneId } },
      chatSummaries: summaries
    )
  }

  private static func pullRequest(
    id: String,
    lane: LaneSummary,
    number: Int,
    title: String,
    state: String,
    checks: String
  ) -> PullRequestListItem {
    PullRequestListItem(
      id: id,
      laneId: lane.id,
      laneName: lane.name,
      projectId: projectId,
      repoOwner: "arul",
      repoName: "ade",
      githubPrNumber: number,
      githubUrl: "https://github.com/arul/ade/pull/\(number)",
      title: title,
      state: state,
      baseBranch: lane.baseRef,
      headBranch: lane.branchRef,
      checksStatus: checks,
      reviewStatus: "none",
      additions: 212,
      deletions: 64,
      lastSyncedAt: nil,
      createdAt: iso(60 * 24),
      updatedAt: iso(10),
      adeKind: "single",
      linkedGroupId: nil,
      linkedGroupType: nil,
      linkedGroupName: nil,
      linkedGroupPosition: nil,
      linkedGroupCount: 0,
      workflowDisplayState: nil,
      cleanupState: nil
    )
  }
}

/// Chat Info over a real transcript, derived with the app's own builders, so a
/// simulator screenshot shows the sheet as a real chat fills it.
struct WorkChatInfoPreviewHost: View {
  @State private var expanded: Set<String> = []
  /// The fixture chat's bound account; the footer's switch moves it.
  @State private var instanceId = "claude"

  private struct Derived {
    var sessionId = "preview"
    var subagents: [WorkSubagentSnapshot] = []
    var scheduled: [WorkScheduledWorkSnapshot] = []
    var taskList: WorkChatTaskListSnapshot?
    var sources: WorkChatSourceList?
  }

  private static let derived: Derived = {
    let options = WorkChatScrollBenchOptions.fromLaunchArguments()
    guard let path = options.transcriptPath else { return Derived() }
    let events = WorkChatScrollBenchLoader.load(path: path, limit: options.limit)
    var filter = WorkSubagentTranscriptFilter()
    let admitted = filter.admit(events.map(\.envelope)) ?? []
    let transcript = admitted.map(makeWorkChatEnvelope(from:)).sorted(by: workChatEnvelopeOrderedBefore)
    return Derived(
      sessionId: transcript.first?.sessionId ?? "preview",
      subagents: buildWorkSubagentSnapshots(from: transcript),
      scheduled: buildWorkScheduledWorkSnapshots(from: transcript),
      taskList: buildWorkChatTaskListSnapshot(from: transcript),
      sources: buildWorkChatSourceList(from: transcript)
    )
  }()

  var body: some View {
    let data = Self.derived
    WorkChatInfoDetailsSheet(
      sessionId: data.sessionId,
      subagentSnapshots: data.subagents,
      scheduledWorkSnapshots: data.scheduled,
      scheduledWorkPaused: false,
      nextWakeAt: nil,
      provider: "claude",
      expandedTaskIds: $expanded,
      sessionModel: "claude-opus-5",
      sourceRefs: data.sources?.refs ?? [],
      omittedSourceRefCount: data.sources?.omittedCount ?? 0,
      taskList: data.taskList,
      onSelect: { _ in },
      onCancelScheduledWork: { _ in },
      onSetScheduledWorkPaused: { _ in },
      onStopTask: { _ in },
      proof: WorkProofPreviewData.turnArtifacts,
      onShowProof: {},
      accountFooter: AnyView(
        WorkChatAccountNote(
          provider: "claude",
          instanceId: instanceId,
          presetId: nil,
          credentialId: nil,
          cacheKey: "preview|claude",
          loadAccounts: {
            WorkChatAccountRegistry(
              accounts: ProviderAccountsPreviewData.accounts,
              quota: ProviderAccountsPreviewData.snapshot()
            )
          },
          onSwitch: { id in
            try? await Task.sleep(for: .milliseconds(600))
            instanceId = id
            return nil
          }
        )
      ),
      // No goal yet, and the machine takes `chat.setGoal`.
      onSetGoal: { _ in }
    )
  }
}

/// `-adePreviewScreen side-chat | side-chat-main`: the main chat with its Side
/// chat chip and a message its side chat sent it, and (for `side-chat`) the
/// side-chat panel slid up over it with a sent and a still-sending block.
private struct WorkSideChatPreviewHost: View {
  @State var panelPresented: Bool

  var body: some View {
    NavigationStack {
      workPreviewChatSessionView(
        transcript: WorkSideChatPreviewData.mainTranscript,
        onOpenSideChat: { panelPresented = true }
      )
    }
    .environmentObject(WorkPreviewData.syncService)
    .environmentObject(WorkPreviewData.dictationController)
    .sheet(isPresented: $panelPresented) {
      WorkSideChatPanel(
        state: .open(sideSessionId: "preview-side-chat", created: nil),
        mainSessionId: WorkPreviewData.chatSummary.sessionId,
        mainSession: WorkPreviewData.terminalSession,
        mainSummary: WorkPreviewData.chatSummary,
        crossProjectContext: nil,
        lanes: [WorkPreviewData.lane],
        isLive: true,
        onEnd: {},
        previewContent: AnyView(
          workPreviewChatSessionView(
            transcript: WorkSideChatPreviewData.sideTranscript,
            isSideChat: true
          )
        )
      )
      .environmentObject(WorkPreviewData.syncService)
      .environmentObject(WorkPreviewData.dictationController)
    }
  }
}

@MainActor
private enum WorkSideChatPreviewData {
  static var mainTranscript: [WorkChatEnvelope] {
    var fromSide = WorkPreviewData.envelope(
      sequence: 40,
      event: .userMessage(
        text: "Before you ship, also gate the Files tab reload: it does the same work on every revision.",
        attachments: nil,
        turnId: "turn-side-1",
        steerId: nil,
        deliveryState: "delivered",
        processed: true
      )
    )
    fromSide.userMessageFromSideChat = true
    return WorkPreviewData.transcript + [fromSide]
  }

  static var sideTranscript: [WorkChatEnvelope] {
    func envelope(_ sequence: Int, _ event: WorkChatEvent) -> WorkChatEnvelope {
      WorkChatEnvelope(
        sessionId: "preview-side-chat",
        timestamp: WorkPreviewData.timestamp,
        sequence: sequence,
        event: event
      )
    }
    return [
      envelope(1, .userMessage(
        text: "Does the Files tab have the same reload problem?",
        attachments: nil, turnId: "s-1", steerId: nil, deliveryState: "delivered", processed: true
      )),
      envelope(2, .assistantText(
        text: "Yes. `FilesRootScreen` reloads on every `localStateRevision`, even while the tab is hidden, so it pays the same cost the Work tab did.",
        turnId: "s-1", itemId: "s-a1"
      )),
      envelope(3, .userMessage(
        text: "Tell the main chat to fix that too.",
        attachments: nil, turnId: "s-2", steerId: nil, deliveryState: "delivered", processed: true
      )),
      envelope(4, .assistantText(
        text: "Sending it over.\n\n<send_to_main>\nBefore you ship, also gate the Files tab reload: it does the same work on every revision.\n</send_to_main>",
        turnId: "s-2", itemId: "s-a2"
      )),
      envelope(5, .userMessage(
        text: "And the Lanes tab?",
        attachments: nil, turnId: "s-3", steerId: nil, deliveryState: "delivered", processed: true
      )),
      envelope(6, .assistantText(
        text: "Lanes is fine. Sending a note anyway:\n\n<send_to_main>\nLanes already gates its reload; no change needed",
        turnId: "s-3", itemId: "s-a3"
      )),
    ]
  }
}

/// `chat-restart`: the events a host writes when ADE restarts during a turn
/// and continues the chat (desktop `restartInterruptedNotice`, the
/// `update-resume:` wake), then an ordinary wake-up later.
@MainActor
enum WorkRestartResumePreviewData {
  static var lines: [String] {
    let session = WorkPreviewData.chatSummary.sessionId
    func at(_ minutesAgo: Int) -> String { WorkPreviewData.iso(minutesAgo: minutesAgo) }
    let events: [(Int, String)] = [
      (40, #"{"type":"user_message","text":"Make the Hub list come from the account only.","turnId":"t-1"}"#),
      (39, #"{"type":"text","text":"Reading `HubScreen.swift` and the account store first.","turnId":"t-1","itemId":"a-1"}"#),
      (31, #"{"type":"system_notice","noticeKind":"info","message":"ADE restarted while this response was running. The agent picks up where it stopped.","turnId":"t-1"}"#),
      (31, #"{"type":"scheduled_work_update","id":"update-resume:\#(session)","kind":"wakeup","status":"fired","reason":"Resume after ADE restart","prompt":"ADE restarted, so your last turn ended early. Continue the task from where it stopped; do not restart work that already completed.","firedAt":"\#(at(31))","late":true,"durable":true,"turnId":"t-2"}"#),
      (31, #"{"type":"user_message","text":"ADE restarted, so your last turn ended early. Continue the task from where it stopped; do not restart work that already completed.","metadata":{"scheduledWake":{"scheduleId":"update-resume:\#(session)","kind":"wakeup","firedAt":"\#(at(31))","reason":"Resume after ADE restart","late":true}},"turnId":"t-2"}"#),
      (30, #"{"type":"text","text":"Continuing: the main list now reads the account projects only.","turnId":"t-2","itemId":"a-2"}"#),
      (30, #"{"type":"done","turnId":"t-2","status":"completed"}"#),
      (12, #"{"type":"scheduled_work_update","id":"wake-ci","kind":"wakeup","status":"fired","reason":"Check CI","prompt":"Check whether CI passed.","firedAt":"\#(at(12))","turnId":"t-3"}"#),
      (12, #"{"type":"user_message","text":"Check whether CI passed.","metadata":{"scheduledWake":{"scheduleId":"wake-ci","kind":"wakeup","firedAt":"\#(at(12))","reason":"Check CI"}},"turnId":"t-3"}"#),
      (11, #"{"type":"text","text":"CI passed on all shards.","turnId":"t-3","itemId":"a-3"}"#),
      (11, #"{"type":"done","turnId":"t-3","status":"completed"}"#),
    ]
    return events.enumerated().map { index, entry in
      #"{"sessionId":"\#(session)","timestamp":"\#(at(entry.0))","sequence":\#(index + 1),"event":\#(entry.1)}"#
    }
  }

  /// Through `parseWorkChatTranscript`, as a chat opened from history.
  static var savedTranscript: [WorkChatEnvelope] {
    parseWorkChatTranscript(lines.joined(separator: "\n"))
  }

  /// Through the wire decoder, as a live chat.
  static var liveTranscript: [WorkChatEnvelope] {
    let decoder = JSONDecoder()
    let entries = lines.compactMap { try? decoder.decode(AgentChatEventEnvelope.self, from: Data($0.utf8)) }
    return makeWorkChatTranscript(from: entries)
  }
}

/// Rows hosted the way `WorkChatTranscriptCollectionView` hosts them: a
/// collection view whose cells carry a `UIHostingConfiguration`.
struct WorkPreviewTranscriptList: UIViewRepresentable {
  let rows: [AnyView]

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> UICollectionView {
    var list = UICollectionLayoutListConfiguration(appearance: .plain)
    list.showsSeparators = false
    list.backgroundColor = .clear
    let view = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout.list(using: list))
    view.backgroundColor = .clear
    view.register(UICollectionViewCell.self, forCellWithReuseIdentifier: "row")
    view.dataSource = context.coordinator
    return view
  }

  func updateUIView(_ view: UICollectionView, context: Context) {
    context.coordinator.rows = rows
    view.reloadData()
  }

  final class Coordinator: NSObject, UICollectionViewDataSource {
    var rows: [AnyView] = []

    func collectionView(_ view: UICollectionView, numberOfItemsInSection section: Int) -> Int { rows.count }

    func collectionView(_ view: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
      let cell = view.dequeueReusableCell(withReuseIdentifier: "row", for: indexPath)
      let row = rows[indexPath.item]
      cell.backgroundConfiguration = .clear()
      cell.contentConfiguration = UIHostingConfiguration { row }.margins(.horizontal, 16)
      return cell
    }
  }
}
/// `chat-signin`: the turn stopped on Muse's sign-in, so the card stands in
/// for the composer. Continue runs the sign-in on a stand-in machine that
/// hands out a device code and reads the login back after a while.
private struct WorkProviderSignInPreviewHost: View {
  let recovered: Bool
  let beforeSend: Bool
  @StateObject private var machine: WorkProviderSignInPreviewMachine

  init(recovered: Bool = false, beforeSend: Bool = false) {
    self.recovered = recovered
    self.beforeSend = beforeSend
    _machine = StateObject(wrappedValue: WorkProviderSignInPreviewMachine(signedIn: recovered))
  }

  private static let recoveredTranscript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let stamp = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60))
    return transcript + [
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 3, event: .userMessage(text: "Tidy up the onboarding copy on the welcome screen", attachments: nil, turnId: "turn-2", steerId: nil, deliveryState: nil, processed: true)),
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 4, event: .assistantText(text: "I shortened the welcome headline and cut the second paragraph.", turnId: "turn-2", itemId: "a2")),
    ]
  }()

  private static let transcript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let stamp = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-180))
    var failure = WorkChatEnvelope(
      sessionId: sessionId,
      timestamp: stamp,
      sequence: 2,
      event: .error(
        message: "Muse is not signed in. Run `muse login` to sign in.",
        detail: nil,
        category: "auth",
        turnId: "turn-1",
        title: "Authentication issue",
        nextAction: ""
      )
    )
    failure.signedOutAgent = "muse"
    return [
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 1, event: .userMessage(text: "Tidy up the onboarding copy on the welcome screen", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
      failure,
    ]
  }()

  var body: some View {
    NavigationStack {
      workPreviewChatSessionView(
        transcript: beforeSend ? [] : recovered ? Self.recoveredTranscript : Self.transcript,
        provider: "muse",
        providerSignInHost: machine,
        providerSignInMachineName: "Studio Mac"
      )
    }
  }
}

/// `chat-signin-cloud-pass`: a Claude chat on an ADE Cloud computer after
/// Claude ended the account's pass. The card points at the pass, and its
/// button opens Settings › Providers › ADE Cloud › Claude.
private struct WorkCloudClaudePassPreviewHost: View {
  let beforeSend: Bool
  @StateObject private var machine = WorkCloudClaudePassPreviewMachine()

  private static let transcript: [WorkChatEnvelope] = {
    let sessionId = WorkPreviewData.chatSummary.sessionId
    let stamp = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
    var failure = WorkChatEnvelope(
      sessionId: sessionId,
      timestamp: stamp,
      sequence: 2,
      event: .error(
        message: "Claude Code is not signed in.",
        detail: nil,
        category: "auth",
        turnId: "turn-1",
        title: "Authentication issue",
        nextAction: ""
      )
    )
    failure.signedOutAgent = "claude"
    return [
      WorkChatEnvelope(sessionId: sessionId, timestamp: stamp, sequence: 1, event: .userMessage(text: "Add a dark mode switch to the settings screen", attachments: nil, turnId: "turn-1", steerId: nil, deliveryState: nil, processed: true)),
      failure,
    ]
  }()

  var body: some View {
    NavigationStack {
      cloudChat
    }
  }

  private var cloudChat: WorkChatSessionView {
    var view = workPreviewChatSessionView(
      transcript: beforeSend ? [] : Self.transcript,
      provider: "claude",
      providerSignInHost: machine,
      providerSignInMachineName: "ADE Cloud"
    )
    view.providerSignInIsAdeCloud = true
    view.adeCloudSignInReadHosts = [machine]
    return view
  }
}

/// The account as an ADE Cloud computer reads it: sign-ins shared with ADE
/// Cloud, and one Claude pass that Claude ended two days ago.
@MainActor
private final class WorkCloudClaudePassPreviewMachine: ObservableObject, ProviderAccountsHost {
  var supportsProviderAccounts: Bool { true }
  var canChangeProviderAccounts: Bool { true }
  var providerAccountsConnected: Bool { true }

  func runProviderAccountsCommand(_ action: String, args: [String: Any]) async throws -> Any {
    guard action == "providerLogins.status" else { return [String: Any]() }
    let endedAt = Date().addingTimeInterval(-2 * 86_400).timeIntervalSince1970 * 1000
    return [
      "thisComputer": ["capture": "on", "reason": NSNull(), "message": NSNull(), "label": "ADE Cloud", "cloudComputer": true],
      "cloud": ["enabled": true, "inUse": [String: String]()],
      "signIns": [Any](),
      "providers": [Any](),
      "claudePasses": [[
        "key": "claude-pass/0123456789ab",
        "unreadable": false,
        "label": "Claude pass",
        "email": "sam@example.com",
        "on": true,
        "newChats": true,
        "endsInDays": 0,
        "state": "ended",
        "endedAt": endedAt,
      ]],
    ]
  }
}

/// A machine that answers the CLI sign-in commands the way `muse login` does:
/// a device code at once, then signed in about 25 seconds after the start.
@MainActor
private final class WorkProviderSignInPreviewMachine: ObservableObject, ProviderAccountsHost {
  private var startedAt: Date?
  private let signedInAtStart: Bool

  init(signedIn: Bool) { signedInAtStart = signedIn }

  var supportsProviderAccounts: Bool { true }
  var canChangeProviderAccounts: Bool { true }
  var providerAccountsConnected: Bool { true }

  func runProviderAccountsCommand(_ action: String, args: [String: Any]) async throws -> Any {
    switch action {
    case "ai.cliLoginStart":
      startedAt = Date()
      return login(state: "running")
    case "ai.cliLoginStatus":
      let elapsed = startedAt.map { Date().timeIntervalSince($0) } ?? 0
      return login(state: elapsed > 25 ? "succeeded" : "running")
    case "ai.cliLoginCancel":
      startedAt = nil
      return login(state: "cancelled")
    case "ai.getStatus":
      // Muse is installed with no login until a sign-in here finishes.
      let signedIn = signedInAtStart || (startedAt.map { Date().timeIntervalSince($0) > 25 } ?? false)
      return ["providerConnections": ["muse": ["runtimeDetected": true, "authAvailable": signedIn, "runtimeAvailable": signedIn]]]
    default:
      return [String: Any]()
    }
  }

  private func login(state: String) -> [String: Any] {
    [
      "loginId": "preview-muse-login",
      "state": state,
      "url": "https://auth.meta.com/oauth/device/?code=JGGQ-JHCT",
      "deviceCode": "JGGQ-JHCT",
      "awaitingCode": false,
    ]
  }
}

// MARK: - Free models fixtures

/// A machine with nothing signed in, as a new person's first computer:
/// `ai.getStatus` carries the free-models block, the catalog lists OpenCode
/// Zen's free models, and OpenCode is ready, missing or downloading.
@MainActor
final class WorkFreeModelsPreviewMachine: ObservableObject, ProviderAccountsHost {
  enum OpenCode { case ready, missing, downloading }

  private var opencode: OpenCode
  private var received: Double = 18_400_000
  private let total: Double = 52_600_000

  init(opencode: OpenCode) { self.opencode = opencode }

  var supportsProviderAccounts: Bool { true }
  var canChangeProviderAccounts: Bool { true }
  var providerAccountsConnected: Bool { true }

  func runProviderAccountsCommand(_ action: String, args: [String: Any]) async throws -> Any {
    switch action {
    case "ai.getStatus":
      return [
        "providerConnections": [
          "claude": ["runtimeDetected": true, "authAvailable": false, "runtimeAvailable": false],
          "muse": ["runtimeDetected": true, "authAvailable": false, "runtimeAvailable": false],
        ],
        "freeModels": WorkFreeModelsPreviewData.statusBlock,
      ]
    case "ai.pinnedToolDownload":
      if opencode == .missing { opencode = .downloading }
      return pinnedStatus()
    case "ai.pinnedToolStatus":
      if opencode == .downloading { received = min(received + 1_900_000, total - 1) }
      return pinnedStatus()
    case "personalChats.modelCatalog":
      // As the seed: free models only once OpenCode is on the machine.
      return WorkFreeModelsPreviewData.catalogJSON(includeFree: opencode == .ready)
    default:
      return [String: Any]()
    }
  }

  private func pinnedStatus() -> [String: Any] {
    var status: [String: Any] = [
      "provider": "opencode", "tool": "opencode", "label": "OpenCode",
      "version": "1.4.2", "fetchAllowed": true,
    ]
    switch opencode {
    case .ready:
      status["state"] = "ready"
      status["downloading"] = false
    case .missing:
      status["state"] = "missing"
      status["downloading"] = false
    case .downloading:
      status["state"] = "downloading"
      status["downloading"] = true
      status["receivedBytes"] = received
      status["totalBytes"] = total
    }
    return status
  }
}

@MainActor
enum WorkFreeModelsPreviewData {
  static let defaultFreeModelId = "opencode/opencode/big-pickle"

  static var statusBlock: [String: Any] {
    ["nothingSignedIn": true, "everSignedIn": false, "preferredDefaultModelIds": [defaultFreeModelId]]
  }

  static let status = WorkFreeModelsStatus(
    nothingSignedIn: true,
    everSignedIn: false,
    preferredDefaultModelIds: [defaultFreeModelId]
  )

  static let freeModelIds = [
    "opencode/opencode/big-pickle",
    "opencode/opencode/nemotron-3-ultra-free",
    "opencode/opencode/minimax-m3-free",
    "opencode/opencode/grok-code-fast-free",
  ]

  /// The host's `chat.modelCatalog` for that machine, in the wire's JSON
  /// shape: Claude and Codex not signed in, OpenCode's Zen and Go providers.
  static func catalogJSON(includeFree: Bool) -> Any {
    func model(_ id: String, _ name: String, provider: String, providerKey: String, group: String, available: Bool) -> [String: Any] {
      [
        "id": id, "runtimeModelId": id.split(separator: "/").last.map(String.init) ?? id,
        "provider": provider, "providerKey": providerKey, "groupKey": group,
        "displayName": name, "isDefault": false, "family": provider,
        "supportsTools": true, "isAvailable": available,
      ]
    }
    let free: [[String: Any]] = includeFree ? [
      model("opencode/opencode/big-pickle", "Big Pickle", provider: "opencode", providerKey: "opencode", group: "opencode", available: true),
      model("opencode/opencode/nemotron-3-ultra-free", "Nemotron 3 Ultra", provider: "opencode", providerKey: "opencode", group: "opencode", available: true),
      model("opencode/opencode/minimax-m3-free", "MiniMax M3", provider: "opencode", providerKey: "opencode", group: "opencode", available: true),
      model("opencode/opencode/grok-code-fast-free", "Grok Code Fast", provider: "opencode", providerKey: "opencode", group: "opencode", available: true),
    ] : []
    var opencodeProviders: [[String: Any]] = []
    if !free.isEmpty {
      opencodeProviders.append([
        "key": "opencode", "displayName": "OpenCode Zen", "badgeColor": "#22C55E", "modelCount": free.count,
        "subsections": [["key": "opencode", "label": "OpenCode Zen", "models": free]],
      ])
    }
    opencodeProviders.append([
      "key": "opencode-go", "displayName": "OpenCode Go", "badgeColor": "#4D6BFE", "modelCount": 1,
      "subsections": [["key": "opencode-go", "label": "OpenCode Go", "models": [
        model("opencode/opencode-go/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", provider: "opencode", providerKey: "opencode-go", group: "opencode", available: false),
      ]]],
    ])
    return [
      "fetchedAt": "2026-11-20T00:00:00.000Z",
      "groups": [
        ["key": "claude", "displayName": "Claude", "providers": [[
          "key": "anthropic", "displayName": "Anthropic", "badgeColor": "#D97757", "modelCount": 2,
          "subsections": [["key": "anthropic", "label": "Anthropic", "models": [
            model("claude-sonnet-5", "Claude Sonnet 5", provider: "claude", providerKey: "anthropic", group: "claude", available: false),
            model("claude-opus-5-5", "Claude Opus 5.5", provider: "claude", providerKey: "anthropic", group: "claude", available: false),
          ]]],
        ]]],
        ["key": "opencode", "displayName": "OpenCode", "providers": opencodeProviders],
      ],
    ]
  }

  static func catalog(includeFree: Bool) -> AgentChatModelCatalog? {
    do {
      let data = try JSONSerialization.data(withJSONObject: catalogJSON(includeFree: includeFree))
      return try JSONDecoder().decode(AgentChatModelCatalog.self, from: data)
    } catch {
      // A fixture that no longer decodes would show empty previews.
      assertionFailure("The free-models preview catalog does not decode: \(error)")
      return nil
    }
  }
}

/// The real picker on the fixture machine. `.ready` lists the free models;
/// `.missing` and `.downloading` list none, so the Free page shows its setup.
private struct WorkFreeModelsPickerPreviewHost: View {
  @StateObject private var machine: WorkFreeModelsPreviewMachine

  init(opencode: WorkFreeModelsPreviewMachine.OpenCode) {
    _machine = StateObject(wrappedValue: WorkFreeModelsPreviewMachine(opencode: opencode))
    if let catalog = WorkFreeModelsPreviewData.catalog(includeFree: opencode == .ready) {
      SyncMenuSafePublisher.shared.service.seedPreviewChatModelCatalog(catalog)
    }
  }

  var body: some View {
    NavigationStack {
      WorkModelPickerSheet(
        currentModelId: "claude-sonnet-5",
        currentProvider: "claude",
        isBusy: false,
        freeModelsMachine: .host(machine),
        onSelect: { _, _, _, _ in }
      )
      .environmentObject(WorkPreviewData.syncService)
    }
  }
}

/// A Claude chat on a new person's machine before anything is sent: Claude
/// has no login there, so the sign-in card shows, with the free model offer.
private struct WorkFreeModelsSignInPreviewHost: View {
  @StateObject private var machine = WorkFreeModelsPreviewMachine(opencode: .ready)

  var body: some View {
    NavigationStack {
      workPreviewChatSessionView(
        transcript: [],
        provider: "muse",
        providerSignInHost: machine,
        providerSignInMachineName: "MacBook Air"
      )
    }
  }
}

/// `-adePreviewScreen chat-comments`: the real chat over a long reply, with
/// thread comments kept in memory so select, copy and comment can be driven
/// with no computer.
struct WorkThreadCommentsPreviewHost: View {
  @State private var comments: [ChatThreadComment] = []

  var body: some View {
    var view = workPreviewChatSessionView(transcript: WorkProofPreviewData.commentsTranscript)
    view.threadComments = comments
    view.onUpdateThreadComment = { id, body, include in
      guard let index = comments.firstIndex(where: { $0.id == id }) else { return }
      if let body { comments[index].body = body }
      if let include { comments[index].includeInNextSend = include }
    }
    view.onDeleteThreadComment = { id in comments.removeAll { $0.id == id } }
    view.onCreateThreadComment = { draft in
      let stamp = ISO8601DateFormatter().string(from: Date())
      comments.append(ChatThreadComment(
        id: "preview-comment-\(comments.count + 1)",
        sessionId: WorkPreviewData.chatSummary.sessionId,
        messageKey: draft.messageKey,
        messageExcerpt: draft.messageExcerpt,
        anchor: .text(quote: draft.anchor.quote, prefix: draft.anchor.prefix, suffix: draft.anchor.suffix),
        body: draft.body,
        includeInNextSend: true,
        createdAt: stamp,
        updatedAt: stamp
      ))
    }
    return NavigationStack { view }
  }
}

// MARK: - Phone-run launch fixture (`-adePreviewScreen new-chat-launch[-fail|-cli]`)

/// A slow machine that answers each step of a start after about a second,
/// with made-up lanes, chats and terminals. `failsAt` fails that step once;
/// a Retry then goes through. `lostAnswer` loses one answer once instead.
@MainActor
final class WorkPhoneLaunchPreviewMachine {
  /// Which answer the machine loses once.
  enum LostAnswer {
    /// The chat create's: the Retry's repeat answers the chat.
    case chatCreate
    /// The first message's: the Retry's check can't tell whether it arrived.
    case openerUnclear
  }

  let remoteRepo: WorkRemoteMachineRepo?
  let failsAt: ChatLaunchStageId?
  let lostAnswer: LostAnswer?
  private var failed = false
  private var answerLost = false

  init(remoteRepo: WorkRemoteMachineRepo?, failsAt: ChatLaunchStageId?, lostAnswer: LostAnswer? = nil) {
    self.remoteRepo = remoteRepo
    self.failsAt = failsAt
    self.lostAnswer = lostAnswer
  }

  /// The fixture's `workPhoneLaunchSource`: every start runs on this machine.
  var source: WorkPhoneLaunchSource {
    let repo = remoteRepo
    return WorkPhoneLaunchSource(
      checkout: { picked in repo ?? picked },
      machineMayOwnStart: { _ in false },
      answers: { _ in true }
    ) { [self] plan, _, _, _, _, refreshLanes in
      machine(plan, refreshLanes: refreshLanes)
    }
  }

  func machine(_ plan: WorkPhoneLaunchPlan, refreshLanes: @escaping @MainActor () async -> Void) -> WorkPhoneLaunchMachine {
    let now = ISO8601DateFormatter().string(from: Date())
    func chat(_ run: WorkPhoneLaunchRun) -> AgentChatSessionSummary {
      var chat = WorkPreviewData.chatSummary
      chat.sessionId = "phone-preview-chat-\(run.launchId.prefix(8))"
      chat.laneId = run.laneId ?? ""
      chat.provider = run.plan.provider
      chat.model = run.plan.modelId
      chat.modelId = run.plan.modelId
      chat.title = String(run.plan.displayText.prefix(60))
      chat.startedAt = now
      chat.lastActivityAt = now
      chat.lastOutputPreview = nil
      chat.summary = nil
      return chat
    }
    return WorkPhoneLaunchMachine(
      wake: nil,
      createLane: { [self] run in
        try await step(.lane)
        var lane = WorkListPreviewData.hub
        lane.id = "phone-preview-lane-\(run.launchId.prefix(8))"
        lane.name = run.plan.newLaneName
        lane.branchRef = "ade/\(run.plan.newLaneName.lowercased().replacingOccurrences(of: " ", with: "-"))"
        return lane
      },
      deleteLane: { _, _ in },
      findLateLane: { run in
        var lane = WorkListPreviewData.hub
        lane.id = "phone-preview-lane-\(run.launchId.prefix(8))"
        lane.name = run.plan.newLaneName
        return lane
      },
      deleteLaneIfUnused: { _, _ in true },
      saveFiles: { [self] run in
        try await step(.files)
        return workCloudLaunchShownFiles(run.plan.files)
      },
      createChat: { [self] run in
        try await step(.agent)
        if lostAnswer == .chatCreate, !answerLost {
          answerLost = true
          throw AmbiguousChatCreationError(underlyingError: URLError(.timedOut))
        }
        return chat(run)
      },
      linkIssues: { _, _ in true },
      send: { [self] _, _ in
        try await step(.send)
        if lostAnswer == .openerUnclear, !answerLost {
          answerLost = true
          throw NSError(domain: "ADE", code: 23, userInfo: [NSLocalizedDescriptionKey: "The machine didn't answer in time."])
        }
        return nil
      },
      openerCheck: { [self] _, _ in
        try await Task.sleep(nanoseconds: 1_100_000_000)
        return lostAnswer == .openerUnclear ? .unclear("a message has no send id") : .notDelivered
      },
      openerArrived: { _, _ in },
      startCli: { [self] run in
        try await step(.agent)
        var session = WorkPreviewData.terminalSession
        session.id = "phone-preview-cli-\(run.launchId.prefix(8))"
        session.laneId = run.laneId ?? ""
        session.laneName = run.laneName
        session.toolType = workCliToolType(provider: run.plan.provider)
        session.title = run.plan.displayText
        session.status = "running"
        session.startedAt = now
        session.lastOutputPreview = nil
        session.summary = nil
        return session
      },
      holdSession: { _ in nil },
      afterStart: { run in
        // The list lists what the start made, as a machine's would.
        guard let fixture = WorkRootPreviewFixture.active, let chat = run.chat else { return }
        var row = WorkPreviewData.terminalSession
        row.id = chat.sessionId
        row.laneId = chat.laneId
        row.laneName = run.laneName
        row.toolType = toolTypeForProvider(chat.provider)
        row.title = chat.title ?? ""
        row.status = "running"
        row.startedAt = now
        row.lastOutputPreview = nil
        row.summary = nil
        var summaries = fixture.chatSummaries
        summaries[chat.sessionId] = chat
        WorkRootPreviewFixture.active = WorkRootPreviewFixture(
          sessions: [row] + fixture.sessions,
          lanes: fixture.lanes + (run.createdLane.map { [$0] } ?? []),
          pullRequests: fixture.pullRequests,
          chatSummaries: summaries
        )
        await refreshLanes()
      }
    )
  }

  private func step(_ stage: ChatLaunchStageId) async throws {
    try await Task.sleep(nanoseconds: 1_100_000_000)
    if stage == failsAt, !failed {
      failed = true
      throw NSError(domain: "ADE", code: 1, userInfo: [NSLocalizedDescriptionKey: "Claude didn't start on Arul’s Mac Studio."])
    }
  }
}

/// Mounts the real `WorkRootScreen` over the Work list fixture with the fake
/// machine in its environment, so New chat → Send runs the real page, the
/// real setup card and the real chat or terminal destination.
struct WorkPhoneLaunchPreviewHost: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @StateObject private var drawer = ActivityDrawerModel()
  @State private var seeded = false
  @State private var machine: WorkPhoneLaunchPreviewMachine

  init(onAnotherMachine: Bool, failsAt: ChatLaunchStageId?, lostAnswer: WorkPhoneLaunchPreviewMachine.LostAnswer? = nil) {
    let repo = onAnotherMachine
      ? WorkRemoteMachineRepo(
          machineKey: "studio-preview",
          machineName: "Arul’s Mac Studio",
          projectId: WorkListPreviewData.projectId,
          rootPath: "/Users/arul/Projects/ADE",
          lanes: [],
          chats: []
        )
      : nil
    _machine = State(initialValue: WorkPhoneLaunchPreviewMachine(remoteRepo: repo, failsAt: failsAt, lostAnswer: lostAnswer))
  }

  var body: some View {
    Group {
      if seeded {
        WorkRootScreen(isTabActive: true)
      } else {
        Color.clear
      }
    }
    .environment(\.workPhoneLaunchSource, machine.source)
    .environmentObject(drawer)
    .onAppear(perform: seed)
    .onReceive(syncService.$activeProjectId) { projectId in
      guard seeded, projectId != WorkListPreviewData.projectId else { return }
      syncService.setActiveProjectForTesting(projectId: WorkListPreviewData.projectId, rootPath: nil)
    }
  }

  private func seed() {
    guard !seeded else { return }
    syncService.pinActiveProjectForPreview(projectId: WorkListPreviewData.projectId)
    WorkRootPreviewFixture.active = WorkListPreviewData.fixture()
    WorkSeenStore.stamp(WorkListPreviewData.seenSessionIds)
    seeded = true
  }
}

#endif

#if DEBUG
/// Fixture render of the real New Chat page — two lanes, Claude + Codex limits
/// across several accounts, and a month of activity — so a simulator can
/// screenshot it with no pairing. Reached with `-adePreviewScreen new-chat`.
/// `-adePreviewFocusComposer` opens it with the composer expanded.
struct WorkNewChatPreviewHost: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }

  /// `new-chat-deepseek`: start the composer on a gateway-routed model
  /// (`opencode/opencode-go/deepseek-v4.1-flash`), seed the live catalog that
  /// names it, and open on the long-branch lane — the inputs the model-chip and
  /// layout fixes are about, provable with no pairing.
  let usesGatewayModelFixture: Bool

  init(usesGatewayModelFixture: Bool = false, freeModelsFixture: Bool = false, modelUpgradeFixture: Bool = false, cloudAccountFixture: Bool = false, devinFixture: Bool = false) {
    self.usesGatewayModelFixture = usesGatewayModelFixture
    if devinFixture {
      // `new-chat-devin`: a machine that lists a Devin model, picked, so the
      // access picker shows Devin's chat and CLI modes.
      WorkComposerPreferences.save(
        provider: "devin",
        modelId: WorkNewChatPreviewFixtures.devinModelId,
        runtimeMode: "bypass",
        reasoningEffort: "",
        codexFastMode: false
      )
      if let catalog = WorkNewChatPreviewFixtures.devinCatalog() {
        SyncMenuSafePublisher.shared.service.seedPreviewChatModelCatalog(catalog)
        WorkModelMentionDirectory.shared.record(catalog: catalog)
      }
    }
    if cloudAccountFixture {
      // `new-chat-cloud`: a Pro account offered the Mac, with ads on (both
      // prices), and the server's cloud model list, read from no server.
      _ = CloudPreviews.view("duo-cloud-v3-pro-on-sizes-mac")
      AccountCloudLaunchStore.shared.seedPreview(catalog: CloudNoComputerFixtureData.catalog, catalogError: nil, entries: [])
    }
    if modelUpgradeFixture {
      // `new-chat-model-upgrade`: remembered on Fable 5.1 while the machine
      // also lists Fable 5.2, so the page suggests 5.2.
      WorkComposerPreferences.save(
        provider: "claude",
        modelId: "anthropic/claude-fable-5-1",
        runtimeMode: "default",
        reasoningEffort: "high",
        codexFastMode: false
      )
      if let catalog = WorkNewChatPreviewFixtures.fableCatalog() {
        SyncMenuSafePublisher.shared.service.seedPreviewChatModelCatalog(catalog)
        WorkModelMentionDirectory.shared.record(catalog: catalog)
      }
    }
    if freeModelsFixture {
      // A new person's computer: nothing signed in, so the page starts on the
      // free default and never saves it as the remembered model.
      WorkFreeModelsStatusStore.shared.pinPreview(
        status: WorkFreeModelsPreviewData.status,
        freeModelIds: WorkFreeModelsPreviewData.freeModelIds
      )
      if let catalog = WorkFreeModelsPreviewData.catalog(includeFree: true) {
        SyncMenuSafePublisher.shared.service.seedPreviewChatModelCatalog(catalog)
        WorkModelMentionDirectory.shared.record(catalog: catalog)
      }
    }
    MobileUsageQuotaStore.shared.pinPreviewSnapshot(WorkNewChatPreviewFixtures.quotaSnapshot())
    WorkUsageActivityCarousel.previewStats = WorkNewChatPreviewFixtures.stats()
    if usesGatewayModelFixture {
      WorkComposerPreferences.save(
        provider: "opencode",
        modelId: WorkNewChatPreviewFixtures.gatewayModelId,
        runtimeMode: "default",
        reasoningEffort: "",
        codexFastMode: false
      )
      if let catalog = WorkNewChatPreviewFixtures.gatewayCatalog() {
        WorkModelMentionDirectory.shared.record(catalog: catalog)
      }
    }
  }

  var body: some View {
    NavigationStack {
      WorkNewChatScreen(
        lanes: WorkNewChatPreviewFixtures.lanes,
        preferredLaneId: usesGatewayModelFixture
          ? WorkNewChatPreviewFixtures.lanes[1].id
          : WorkNewChatPreviewFixtures.lanes.first?.id,
        activeProjectId: "preview-project",
        activeProjectRootPath: "/Users/preview/Projects/ADE",
        onStarted: { _, _, _, _, _ in },
        onCliStarted: { _ in },
        onRefreshLanes: {},
        onCloudLaunchStarted: { _ in }
      )
    }
  }
}

@MainActor
enum WorkNewChatPreviewFixtures {
  static let lanes: [LaneSummary] = [
    lane(id: "preview-lane-primary", name: "Primary", type: "primary", branch: "main", color: "blue"),
    lane(id: "preview-lane-glass", name: "Glass composer", type: "worktree", branch: "ade/glass-composer-4c06a9a3", color: "purple"),
    lane(id: "preview-lane-usage", name: "Usage panel", type: "worktree", branch: "ade/usage-panel-19ab22", color: "green"),
  ]

  /// The gateway-routed model the chip fixture starts on: OpenCode Go fronts
  /// DeepSeek, so the route names the gateway and the maker is the model.
  static let gatewayModelId = "opencode/opencode-go/deepseek-v4.1-flash"

  /// The host's `chat.modelCatalog` row for `gatewayModelId`, decoded from the
  /// same JSON shape the wire carries so the fixture cannot drift from the
  /// contract.
  static func gatewayCatalog() -> AgentChatModelCatalog? {
    let raw = """
    {"fetchedAt":"2026-10-02T00:00:00.000Z","groups":[{"key":"opencode","displayName":"OpenCode","providers":[{"key":"opencode-go","displayName":"OpenCode Go","badgeColor":"#4D6BFE","modelCount":1,"subsections":[{"key":"opencode-go","label":"OpenCode Go","models":[{"id":"opencode/opencode-go/deepseek-v4.1-flash","runtimeModelId":"deepseek-v4.1-flash","provider":"opencode","providerKey":"opencode-go","groupKey":"opencode","displayName":"DeepSeek V4.1 Flash","description":"DeepSeek V4.1 Flash (OpenCode)","isDefault":false,"family":"opencode","supportsReasoning":true,"supportsTools":true,"isAvailable":true}]}]}]}]}
    """
    return try? JSONDecoder().decode(AgentChatModelCatalog.self, from: Data(raw.utf8))
  }

  /// A machine listing Fable 5.1 and Fable 5.2, in the wire's JSON shape.
  static let devinModelId = "devin/swe-1.6"

  /// One Devin model, as a machine with Devin signed in lists it.
  static func devinCatalog() -> AgentChatModelCatalog? {
    let row = #"{"id":"devin/swe-1.6","runtimeModelId":"swe-1.6","provider":"devin","providerKey":"devin","groupKey":"devin","displayName":"Devin SWE-1.6","isDefault":true,"family":"devin","reasoningEfforts":[],"isAvailable":true}"#
    let raw = ##"{"fetchedAt":"2026-12-01T00:00:00.000Z","groups":[{"key":"devin","displayName":"Devin","providers":[{"key":"devin","displayName":"Devin","badgeColor":"#3B82F6","modelCount":1,"subsections":[{"key":"devin","label":"Devin","models":["##
      + row + "]}]}]}]}"
    return try? JSONDecoder().decode(AgentChatModelCatalog.self, from: Data(raw.utf8))
  }

  static func fableCatalog() -> AgentChatModelCatalog? {
    func row(_ id: String, _ name: String) -> String {
      #"{"id":"anthropic/\#(id)","runtimeModelId":"\#(id)","provider":"claude","providerKey":"anthropic","groupKey":"claude","displayName":"\#(name)","isDefault":false,"family":"anthropic","reasoningEfforts":[{"effort":"low","description":""},{"effort":"medium","description":""},{"effort":"high","description":""}],"isAvailable":true}"#
    }
    let raw = ##"{"fetchedAt":"2026-11-28T00:00:00.000Z","groups":[{"key":"claude","displayName":"Claude","providers":[{"key":"anthropic","displayName":"Anthropic","badgeColor":"#D97757","modelCount":2,"subsections":[{"key":"anthropic","label":"Anthropic","models":["##
      + row("claude-fable-5-2", "Claude Fable 5.2") + "," + row("claude-fable-5-1", "Claude Fable 5.1")
      + "]}]}]}]}"
    return try? JSONDecoder().decode(AgentChatModelCatalog.self, from: Data(raw.utf8))
  }

  private static func lane(id: String, name: String, type: String, branch: String, color: String) -> LaneSummary {
    LaneSummary(
      id: id,
      name: name,
      description: nil,
      laneType: type,
      baseRef: "main",
      branchRef: branch,
      worktreePath: "/Users/preview/Projects/ADE/.ade/worktrees/\(id)",
      attachedRootPath: nil,
      isEditProtected: false,
      status: LaneStatus(dirty: false, ahead: 0, behind: 0, remoteBehind: 0, rebaseInProgress: false),
      color: color,
      icon: .bolt,
      tags: [],
      folder: nil,
      createdAt: iso(Date().addingTimeInterval(-86_400)),
      archivedAt: nil,
      devicesOpen: []
    )
  }

  private static func iso(_ date: Date) -> String {
    ISO8601DateFormatter().string(from: date)
  }

  private static func window(
    _ provider: String,
    _ type: String,
    used: Double,
    resetsIn seconds: TimeInterval,
    duration: TimeInterval,
    account: String
  ) -> MobileUsageQuotaWindow {
    MobileUsageQuotaWindow(
      provider: provider,
      windowType: type,
      percentUsed: used,
      resetsAt: iso(Date().addingTimeInterval(seconds)),
      resetsInMs: seconds * 1000,
      windowDurationMs: duration * 1000,
      accountId: account
    )
  }

  static func quotaSnapshot() -> MobileUsageQuotaSnapshot {
    let fiveHours: TimeInterval = 5 * 3_600
    let week: TimeInterval = 7 * 86_400
    let machine = [MobileUsageAccountMachine(machineKey: "mac", label: "Arul's MacBook Pro", checkedAt: iso(Date()))]
    return MobileUsageQuotaSnapshot(
      windows: [
        window("claude", "five_hour", used: 54, resetsIn: 1 * 3_600 + 49 * 60, duration: fiveHours, account: "claude-personal"),
        window("claude", "weekly", used: 31, resetsIn: 3 * 86_400 + 5 * 3_600, duration: week, account: "claude-personal"),
        window("claude", "five_hour", used: 12, resetsIn: 3 * 3_600 + 10 * 60, duration: fiveHours, account: "claude-work"),
        window("claude", "weekly", used: 78, resetsIn: 1 * 86_400 + 2 * 3_600, duration: week, account: "claude-work"),
        window("codex", "five_hour", used: 22, resetsIn: 4 * 3_600 + 2 * 60, duration: fiveHours, account: "codex-personal"),
        window("codex", "weekly", used: 93, resetsIn: 2 * 86_400 + 7 * 3_600, duration: week, account: "codex-personal"),
      ],
      accounts: [
        MobileUsageAccount(id: "claude-personal", provider: "claude", email: "arul@example.com", plan: "Claude Max", machines: machine, url: "https://claude.ai/settings/usage"),
        MobileUsageAccount(id: "claude-work", provider: "claude", email: "arul@versic.dev", plan: "Claude Team", machines: machine, url: "https://claude.ai/settings/usage"),
        MobileUsageAccount(id: "codex-personal", provider: "codex", email: "arul@example.com", plan: "ChatGPT Pro", machines: machine, url: "https://chatgpt.com/codex/settings/usage"),
      ],
      providerStatus: [
        "claude": MobileUsageProviderStatus(state: "ok", lastSuccessAt: iso(Date()), source: "oauth", updatedAt: iso(Date()), accountUrl: "https://claude.ai/settings/usage"),
        "codex": MobileUsageProviderStatus(state: "ok", lastSuccessAt: iso(Date()), source: "oauth", updatedAt: iso(Date()), accountUrl: "https://chatgpt.com/codex/settings/usage"),
      ],
      lastPolledAt: iso(Date().addingTimeInterval(-40)),
      errors: [],
      spendControlReached: false
    )
  }

  /// `-adeUsageFixtureDays <n>`: a short history (a new install), one client.
  static func stats() -> MobileAdeUsageStats? {
    let calendar = Calendar(identifier: .gregorian)
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    let fixtureDays = UserDefaults.standard.integer(forKey: "adeUsageFixtureDays")
    let sparse = fixtureDays > 0
    var daily: [[String: Any]] = []
    for offset in stride(from: (sparse ? fixtureDays : 70) - 1, through: 0, by: -1) {
      guard let day = calendar.date(byAdding: .day, value: -offset, to: Date()) else { continue }
      let seed = (offset * 37 + 11) % 100
      let quiet = seed < 18
      let input = quiet ? 0 : 40_000 + seed * 5_200
      let output = quiet ? 0 : 12_000 + seed * 1_700
      let cached = quiet ? 0 : 180_000 + seed * 21_000
      daily.append([
        "date": formatter.string(from: day),
        "inputTokens": input,
        "outputTokens": output,
        "cachedTokens": cached,
        "totalTokens": input + output + cached,
        "sessions": quiet ? 0 : 1 + seed % 6,
        "interactions": quiet ? 0 : 4 + seed % 30,
        "commits": quiet ? 0 : seed % 5,
        "insertions": quiet ? 0 : 60 + seed * 9,
        "deletions": quiet ? 0 : 20 + seed * 4,
        "filesChanged": quiet ? 0 : 2 + seed % 12,
      ])
    }
    let activeDaily = daily.filter { ($0["totalTokens"] as? Int ?? 0) > 0 }
    let summary: [String: Any] = sparse
      ? [
        "totalTokens": activeDaily.reduce(0) { $0 + ($1["totalTokens"] as? Int ?? 0) },
        "chatSessions": activeDaily.reduce(0) { $0 + ($1["sessions"] as? Int ?? 0) },
        "terminalSessions": 0,
        "activeDays": activeDaily.count,
        "totalInteractions": activeDaily.reduce(0) { $0 + ($1["interactions"] as? Int ?? 0) },
      ]
      : [
        "totalTokens": 48_200_000,
        "chatSessions": 212,
        "terminalSessions": 41,
        "activeDays": 57,
        "totalInteractions": 1_930,
      ]
    let payload: [String: Any] = [
      "generatedAt": iso(Date()),
      "summary": summary,
      "clients": sparse
        ? [["client": "desktop", "interactions": 46, "activeDays": activeDaily.count, "sessions": 5]]
        : [
          ["client": "desktop", "interactions": 1_240, "activeDays": 55, "sessions": 180],
          ["client": "mobile", "interactions": 410, "activeDays": 31, "sessions": 52],
          ["client": "cli", "interactions": 280, "activeDays": 18, "sessions": 21],
        ],
      "daily": daily,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
    return try? JSONDecoder().decode(MobileAdeUsageStats.self, from: data)
  }
}

/// The Hub composer floating over a list, for `-adePreviewScreen hub-composer`.
struct HubComposerPreviewHost: View {
  @State private var expanded = ProcessInfo.processInfo.arguments.contains("-adePreviewFocusComposer")

  var body: some View {
    NavigationStack {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 10) {
          ForEach(0..<14, id: \.self) { index in
            VStack(alignment: .leading, spacing: 4) {
              Text(["Glass composer", "Usage panel port", "Lane picker bubble", "Hub drawer"][index % 4])
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ADEColor.textPrimary)
              Text("Claude Opus 5 · \(index + 2)m ago")
                .font(.caption)
                .foregroundStyle(ADEColor.textSecondary)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(ADEColor.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
          }
        }
        .padding(16)
      }
      .adeScreenBackground()
      .navigationTitle("Hub")
      .safeAreaInset(edge: .bottom, spacing: 0) {
        HubInlineComposer(expanded: $expanded, onCreated: { _ in })
      }
    }
  }
}
#endif
