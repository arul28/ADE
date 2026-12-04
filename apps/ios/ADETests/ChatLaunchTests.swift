import XCTest
@testable import ADE

/// Chat launches (instant new-lane chats): wire decoding, merge-by-sequence,
/// wording parity with `apps/desktop/src/shared/chatLaunch.ts`, the list
/// projection, and the chained-flow fallback gate.
@MainActor
final class ChatLaunchTests: XCTestCase {

  // MARK: - Decoding

  func testSnapshotDecodesFullHostPayload() throws {
    let snapshot = try decodeSnapshot("""
    {
      "launchId": "l-1", "kind": "chat", "mode": "foreground", "sessionId": "l-1",
      "laneId": "lane-1", "laneName": "fix-login", "laneNaming": true,
      "branchRef": "ade/fix-login", "baseRef": "origin/main", "worktreePath": "/w/fix-login",
      "templateName": "Node", "title": "Fix login",
      "prompt": {"text": "Fix the login bug", "displayText": null, "attachments": [{"path": "/tmp/a.png", "type": "image"}]},
      "modelId": "claude-sonnet-5", "phase": "running",
      "stages": [
        {"id": "fetch", "status": "done", "startedAt": "2026-09-22T10:00:00.000Z", "endedAt": "2026-09-22T10:00:00.443Z", "percent": null, "detail": "origin/main at 807fb2c", "error": null},
        {"id": "checkout", "status": "running", "startedAt": "2026-09-22T10:00:00.443Z", "endedAt": null, "percent": 62, "detail": null, "error": null},
        {"id": "environment", "status": "pending", "startedAt": null, "endedAt": null, "percent": null, "detail": null, "error": null,
         "steps": [{"kind": "dependencies", "label": "Install dependencies", "status": "pending"}]},
        {"id": "agent", "status": "pending", "startedAt": null, "endedAt": null, "percent": null, "detail": null, "error": null}
      ],
      "error": null, "laneCreated": false, "sessionCreated": false, "agentStarted": false,
      "queuedMessages": [{"id": "q1", "text": "also check logout", "createdAt": "2026-09-22T10:00:01.000Z"}],
      "originClientId": "phone-1", "startedAt": "2026-09-22T10:00:00.000Z", "endedAt": null,
      "updatedAt": "2026-09-22T10:00:01.000Z", "sequence": 7
    }
    """)
    XCTAssertEqual(snapshot.launchId, "l-1")
    XCTAssertEqual(snapshot.kind, .chat)
    XCTAssertEqual(snapshot.laneName, "fix-login")
    XCTAssertTrue(snapshot.laneNaming)
    XCTAssertEqual(snapshot.baseRef, "origin/main")
    XCTAssertEqual(snapshot.prompt.attachments, [AgentChatFileRef(path: "/tmp/a.png", type: "image")])
    XCTAssertEqual(snapshot.stages.map(\.id), [.fetch, .checkout, .environment, .agent])
    XCTAssertEqual(snapshot.stages[1].percent, 62)
    XCTAssertEqual(snapshot.stages[2].steps?.first?.label, "Install dependencies")
    XCTAssertEqual(snapshot.queuedMessages.map(\.text), ["also check logout"])
    XCTAssertEqual(snapshot.sequence, 7)
    XCTAssertEqual(snapshot.chatSessionId, "l-1")
  }

  func testSnapshotDecodingToleratesUnknownValuesAndMissingFields() throws {
    let snapshot = try decodeSnapshot("""
    {
      "launchId": "l-2", "kind": "hologram", "mode": "sideways", "phase": "teleporting",
      "stages": [
        {"id": "warp", "status": "vibing"},
        {"id": "checkout", "status": "running", "percent": 12.5},
        {"status": "done"}
      ],
      "queuedMessages": [{"text": "no id"}, {"id": "ok", "text": "kept"}]
    }
    """)
    XCTAssertEqual(snapshot.kind, .chat)
    XCTAssertEqual(snapshot.mode, .foreground)
    XCTAssertEqual(snapshot.phase, .running)
    // Unknown stage ids survive; a stage with no id is dropped, not the snapshot.
    XCTAssertEqual(snapshot.stages.map(\.id.rawValue), ["warp", "checkout"])
    XCTAssertEqual(snapshot.stages[0].status, .pending)
    XCTAssertEqual(snapshot.queuedMessages.map(\.id), ["ok"])
    XCTAssertEqual(snapshot.laneId, "")
    XCTAssertEqual(snapshot.prompt.text, "")
    XCTAssertFalse(snapshot.agentStarted)
    XCTAssertNil(snapshot.sessionId)
    XCTAssertEqual(snapshot.chatSessionId, "l-2")
    XCTAssertEqual(snapshot.sequence, 0)
    XCTAssertEqual(chatLaunchStatusLine(snapshot), "Checking out files · 12.5%")
    XCTAssertEqual(chatLaunchStageLabel(ChatLaunchStageId(rawValue: "warp_drive"), kind: .chat, templateName: nil), "Warp drive")
  }

  func testEventEnvelopeDecodesBareWrappedAndRemoved() throws {
    let updated = try decodeEnvelope(#"{"type":"launch-updated","launch":{"launchId":"a","sequence":2}}"#)
    guard case .launchUpdated(let snapshot)? = updated.event else { return XCTFail("expected update") }
    XCTAssertEqual(snapshot.launchId, "a")

    let wrapped = try decodeEnvelope(#"{"type":"chat_launch_event","projectId":"p1","event":{"type":"launch-removed","launchId":"b"}}"#)
    XCTAssertEqual(wrapped.event, .launchRemoved(launchId: "b"))
    XCTAssertEqual(wrapped.projectId, "p1")

    let unknown = try decodeEnvelope(#"{"type":"launch-exploded","launchId":"c"}"#)
    XCTAssertNil(unknown.event)
  }

  // MARK: - Merge by sequence

  func testMergeKeepsNewerAndAcceptsEqualSequence() {
    let held = ChatLaunchSnapshot(launchId: "x", title: "held", sequence: 5)
    XCTAssertEqual(mergeChatLaunchSnapshot(held, ChatLaunchSnapshot(launchId: "x", title: "old", sequence: 4)).title, "held")
    XCTAssertEqual(mergeChatLaunchSnapshot(held, ChatLaunchSnapshot(launchId: "x", title: "same", sequence: 5)).title, "same")
    XCTAssertEqual(mergeChatLaunchSnapshot(held, ChatLaunchSnapshot(launchId: "x", title: "new", sequence: 6)).title, "new")
    XCTAssertEqual(mergeChatLaunchSnapshot(nil, held).title, "held")
    XCTAssertEqual(mergeChatLaunchSnapshot(held, ChatLaunchSnapshot(launchId: "y", title: "other", sequence: 0)).title, "other")
  }

  func testStoreDropsStaleSnapshotsAndHostBeatsOptimistic() {
    let store = ChatLaunchStore()
    let request = makeRequest()
    let optimistic = chatLaunchOptimisticSnapshot(request: request)
    store.insertOptimistic(optimistic, projectId: "p1", projectRootPath: "/repo", provider: "claude")
    XCTAssertEqual(store.entry(launchId: request.launchId)?.hostAccepted, false)
    XCTAssertEqual(optimistic.sequence, -1)

    XCTAssertTrue(store.apply(ChatLaunchSnapshot(launchId: request.launchId, laneName: "host-name", sequence: 0)))
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.laneName, "host-name")
    XCTAssertEqual(store.entry(launchId: request.launchId)?.hostAccepted, true)
    // Project + provider recorded locally survive host snapshots.
    XCTAssertEqual(store.entry(launchId: request.launchId)?.projectId, "p1")
    XCTAssertEqual(store.entry(launchId: request.launchId)?.provider, "claude")

    store.apply(ChatLaunchSnapshot(launchId: request.launchId, laneName: "v3", sequence: 3))
    XCTAssertFalse(store.apply(ChatLaunchSnapshot(launchId: request.launchId, laneName: "v2", sequence: 2)))
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.laneName, "v3")
    XCTAssertNotNil(store.entry(sessionId: request.launchId))
  }

  func testReplaceProjectDropsAcceptedLaunchesTheHostForgotButKeepsLocalOnes() {
    let store = ChatLaunchStore()
    store.apply(ChatLaunchSnapshot(launchId: "gone", sequence: 1), projectId: "p1")
    store.apply(ChatLaunchSnapshot(launchId: "other-project", sequence: 1), projectId: "p2")
    store.insertOptimistic(ChatLaunchSnapshot(launchId: "local", sequence: -1), projectId: "p1", projectRootPath: nil, provider: nil)
    store.replaceProject(projectId: "p1", projectRootPath: nil, with: [ChatLaunchSnapshot(launchId: "fresh", sequence: 1)])
    XCTAssertNil(store.entry(launchId: "gone"))
    XCTAssertNotNil(store.entry(launchId: "other-project"))
    XCTAssertNotNil(store.entry(launchId: "local"))
    XCTAssertEqual(store.entry(launchId: "fresh")?.projectId, "p1")
    XCTAssertEqual(
      Set(store.entries(projectId: "p1", projectRootPath: nil, isActiveProject: true).map(\.launchId)),
      ["local", "fresh"]
    )
  }

  // MARK: - Wording parity with chatLaunch.ts

  func testStageLabelsMatchDesktop() {
    XCTAssertEqual(chatLaunchStageLabel(.fetch, kind: .chat, templateName: nil), "Fetch base branch")
    XCTAssertEqual(chatLaunchStageLabel(.checkout, kind: .chat, templateName: nil), "Check out files")
    XCTAssertEqual(chatLaunchStageLabel(.environment, kind: .chat, templateName: nil), "Set up environment")
    XCTAssertEqual(chatLaunchStageLabel(.environment, kind: .chat, templateName: ""), "Set up environment")
    XCTAssertEqual(chatLaunchStageLabel(.environment, kind: .chat, templateName: "Node"), "Apply lane template")
    XCTAssertEqual(chatLaunchStageLabel(.agent, kind: .chat, templateName: nil), "Start agent")
    XCTAssertEqual(chatLaunchStageLabel(.agent, kind: .cli, templateName: nil), "Start CLI session")
    XCTAssertEqual(chatLaunchStageActiveLabel(.fetch, kind: .chat, templateName: nil), "Fetching base branch")
    XCTAssertEqual(chatLaunchStageActiveLabel(.checkout, kind: .chat, templateName: nil), "Checking out files")
    XCTAssertEqual(chatLaunchStageActiveLabel(.environment, kind: .chat, templateName: "Node"), "Applying lane template")
    XCTAssertEqual(chatLaunchStageActiveLabel(.environment, kind: .chat, templateName: nil), "Setting up environment")
    XCTAssertEqual(chatLaunchStageActiveLabel(.agent, kind: .chat, templateName: nil), "Starting agent")
    XCTAssertEqual(chatLaunchStageActiveLabel(.agent, kind: .cli, templateName: nil), "Starting CLI session")
    XCTAssertEqual(chatLaunchStageOrder, [.fetch, .checkout, .environment, .agent])
  }

  func testStatusLineMatchesDesktopCases() {
    // The examples in chatLaunch.ts's doc comment, plus every branch.
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [
      stage(.fetch, .done), stage(.checkout, .running, percent: 62), stage(.agent, .pending),
    ])), "Checking out files · 62%")
    XCTAssertEqual(chatLaunchStatusLine(launch(templateName: "Node", stages: [
      stage(.checkout, .done),
      stage(.environment, .running, steps: [
        LaneEnvInitStep(kind: "env-files", label: "Copy env files", status: "completed"),
        LaneEnvInitStep(kind: "dependencies", label: "Install dependencies", status: "running"),
      ]),
    ])), "Applying lane template · Install dependencies")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [
      stage(.environment, .running, steps: [LaneEnvInitStep(kind: "docker", label: "Start Docker", status: "pending")]),
    ])), "Setting up environment")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [stage(.checkout, .running)])), "Checking out files")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [stage(.checkout, .running, percent: 0)])), "Checking out files · 0%")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [stage(.fetch, .done), stage(.agent, .pending)])), "Starting agent")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [])), "Setting up lane")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [stage(.fetch, .done)])), "Setting up lane")
    XCTAssertEqual(chatLaunchStatusLine(launch(phase: .failed, stages: [
      stage(.fetch, .done), stage(.checkout, .failed),
    ])), "Check out files failed")
    XCTAssertEqual(chatLaunchStatusLine(launch(phase: .failed, templateName: "Node", stages: [
      stage(.environment, .failed),
    ])), "Apply lane template failed")
    XCTAssertEqual(chatLaunchStatusLine(launch(phase: .failed, stages: [stage(.fetch, .done)])), "Setup failed")
    XCTAssertEqual(chatLaunchStatusLine(launch(phase: .completed, stages: [])), "Agent started")
    XCTAssertEqual(chatLaunchStatusLine(launch(kind: .cli, phase: .completed, stages: [])), "CLI session started")
    XCTAssertEqual(chatLaunchStatusLine(launch(phase: .cancelled, stages: [stage(.fetch, .running)])), "Cancelled")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [
      ChatLaunchStage(id: .fetch, status: .running, detail: "Fetching latest main (last fetched 2 days ago)"),
    ])), "Fetching latest main (last fetched 2 days ago)")
    XCTAssertEqual(chatLaunchStatusLine(launch(stages: [
      ChatLaunchStage(id: .fetch, status: .running, detail: "  "),
    ])), "Fetching base branch")
    XCTAssertEqual(chatLaunchStatusLine(launch(kind: .cli, phase: .awaitingClient, stages: [
      stage(.checkout, .done), stage(.agent, .running),
    ])), "Starting CLI session")
    // Running wins over failed, failed over pending.
    XCTAssertEqual(chatLaunchActiveStage([stage(.fetch, .failed), stage(.checkout, .running)])?.id, .checkout)
    XCTAssertEqual(chatLaunchActiveStage([stage(.fetch, .pending), stage(.checkout, .failed)])?.id, .checkout)
  }

  func testPendingProgressAndTerminalPredicates() {
    XCTAssertTrue(isChatLaunchPending(phase: .running, agentStarted: false))
    XCTAssertTrue(isChatLaunchPending(phase: .failed, agentStarted: false))
    XCTAssertTrue(isChatLaunchPending(phase: .awaitingClient, agentStarted: false))
    XCTAssertFalse(isChatLaunchPending(phase: .running, agentStarted: true))
    XCTAssertFalse(isChatLaunchPending(phase: .completed, agentStarted: false))
    XCTAssertFalse(isChatLaunchPending(phase: .cancelled, agentStarted: false))
    XCTAssertTrue(isChatLaunchTerminal(.completed))
    XCTAssertTrue(isChatLaunchTerminal(.cancelled))
    XCTAssertFalse(isChatLaunchTerminal(.failed))
  }

  func testDurationFormattingMatchesDesktop() {
    XCTAssertEqual(formatChatLaunchDuration(nil), "")
    XCTAssertEqual(formatChatLaunchDuration(0), "0ms")
    XCTAssertEqual(formatChatLaunchDuration(443), "443ms")
    XCTAssertEqual(formatChatLaunchDuration(999.4), "999ms")
    XCTAssertEqual(formatChatLaunchDuration(1_000), "1.0s")
    XCTAssertEqual(formatChatLaunchDuration(2_340), "2.3s")
    XCTAssertEqual(formatChatLaunchDuration(12_600), "13s")
    XCTAssertEqual(formatChatLaunchDuration(59_400), "59s")
    XCTAssertEqual(formatChatLaunchDuration(60_000), "1m 0s")
    XCTAssertEqual(formatChatLaunchDuration(125_000), "2m 5s")

    XCTAssertEqual(chatLaunchStageDurationMs(startedAt: nil, endedAt: nil, nowMs: 5), nil)
    XCTAssertEqual(chatLaunchStageDurationMs(startedAt: "not a date", endedAt: nil, nowMs: 5), nil)
    XCTAssertEqual(
      chatLaunchStageDurationMs(startedAt: "2026-09-22T10:00:00.000Z", endedAt: "2026-09-22T10:00:00.443Z"),
      443
    )
    let start = chatLaunchParseTimestampMs("2026-09-22T10:00:00Z") ?? 0
    XCTAssertEqual(chatLaunchStageDurationMs(startedAt: "2026-09-22T10:00:00Z", endedAt: nil, nowMs: start + 1_500), 1_500)
    // A clock skew never yields a negative duration.
    XCTAssertEqual(chatLaunchStageDurationMs(startedAt: "2026-09-22T10:00:00Z", endedAt: nil, nowMs: start - 10), 0)
  }

  // MARK: - Setup card presentation

  func testCardTitleMatchesDesktopWording() {
    XCTAssertEqual(chatLaunchCardTitle(launch(stages: [stage(.checkout, .running)])), "Setting up lane…")
    XCTAssertEqual(chatLaunchCardTitle(launch(phase: .failed, stages: [stage(.checkout, .failed)])), "Lane setup failed")
    XCTAssertEqual(chatLaunchCardTitle(launch(phase: .cancelled, stages: [])), "Lane setup cancelled")
    XCTAssertEqual(chatLaunchCardTitle(launch(kind: .cli, phase: .awaitingClient, stages: [])), "Starting CLI session…")
    var done = launch(phase: .completed, stages: [])
    done.endedAt = "2026-09-22T10:00:04.200Z"
    XCTAssertEqual(chatLaunchCardTitle(done), "Lane set up in 4.2s")
    XCTAssertEqual(WorkChatLaunchTone.phaseStatus(done), .done)
    // Start anyway / an environment that failed after Start now: completed,
    // but not a clean setup.
    for status in [ChatLaunchStageStatus.warning, .failed] {
      var warned = launch(phase: .completed, stages: [stage(.checkout, .done), stage(.environment, status), stage(.agent, .done)])
      warned.endedAt = "2026-09-22T10:00:04.200Z"
      XCTAssertTrue(chatLaunchCompletedWithWarnings(warned))
      XCTAssertEqual(chatLaunchCardTitle(warned), "Lane set up with warnings in 4.2s")
      XCTAssertEqual(WorkChatLaunchTone.phaseStatus(warned), .warning)
      XCTAssertEqual(WorkChatLaunchTone.phaseSymbol(WorkChatLaunchTone.phaseStatus(warned)), "exclamationmark.triangle.fill")
      warned.endedAt = nil
      warned.startedAt = ""
      XCTAssertEqual(chatLaunchCardTitle(warned), "Lane set up with warnings")
    }
    XCTAssertFalse(chatLaunchCompletedWithWarnings(launch(phase: .running, stages: [stage(.environment, .warning)])))
    XCTAssertEqual(WorkChatLaunchTone.phaseSymbol(.done), "checkmark")
    let ready = launch(laneCreated: true, stages: [stage(.fetch, .done), stage(.checkout, .done), stage(.agent, .running)])
    XCTAssertTrue(chatLaunchLaneIsReady(ready))
    // Desktop `laneSetupTitle` has no "Lane ready" beat: still setting up until the agent runs.
    XCTAssertEqual(chatLaunchCardTitle(ready), "Setting up lane…")
    XCTAssertFalse(chatLaunchLaneIsReady(launch(phase: .failed, laneCreated: true, stages: [])))
  }

  func testRailSegmentsMirrorDesktopFillScale() {
    let segments = chatLaunchRailSegments([
      stage(.fetch, .done),
      stage(.checkout, .running, percent: 62),
      stage(.environment, .pending),
      stage(.agent, .failed),
    ])
    XCTAssertEqual(segments.map(\.id), ["fetch", "checkout", "environment", "agent"])
    XCTAssertEqual(segments.map(\.fill), [1, 0.62, 0, 1])
    XCTAssertEqual(chatLaunchRailFill(status: .running, percent: 1), 0.04)
    XCTAssertEqual(chatLaunchRailFill(status: .running, percent: 250), 1)
    XCTAssertEqual(chatLaunchRailFill(status: .running, percent: nil), 0)
    XCTAssertEqual(chatLaunchRailFill(status: .skipped, percent: nil), 1)
    XCTAssertEqual(chatLaunchRailFill(status: .warning, percent: nil), 1)
    // Only checkout reports a real percent; a stray one elsewhere is ignored.
    XCTAssertEqual(chatLaunchRailSegments([stage(.environment, .running, percent: 50)]).first?.fill, 0)
  }

  func testStageSymbolsBaseLabelAndLiveDuration() {
    XCTAssertEqual(chatLaunchStageSymbol(.fetch, kind: .chat, templateName: nil), "icloud.and.arrow.down")
    XCTAssertEqual(chatLaunchStageSymbol(.checkout, kind: .chat, templateName: nil), "doc.on.doc")
    XCTAssertEqual(chatLaunchStageSymbol(.environment, kind: .chat, templateName: "Node"), "square.stack.3d.up")
    XCTAssertEqual(chatLaunchStageSymbol(.environment, kind: .chat, templateName: ""), "wrench.and.screwdriver")
    XCTAssertEqual(chatLaunchStageSymbol(.agent, kind: .chat, templateName: nil), "sparkles")
    XCTAssertEqual(chatLaunchStageSymbol(.agent, kind: .cli, templateName: nil), "terminal")
    XCTAssertEqual(chatLaunchEnvStepSymbol("docker"), "shippingbox")
    XCTAssertEqual(chatLaunchEnvStepSymbol("mystery"), "wrench.and.screwdriver")

    var withBase = launch(stages: [])
    withBase.baseRef = "origin/main"
    withBase.branchRef = "refs/heads/ade/fix-login"
    XCTAssertEqual(chatLaunchBaseLabel(withBase), "origin/main")
    withBase.baseRef = "  "
    XCTAssertEqual(chatLaunchBaseLabel(withBase), "ade/fix-login")
    withBase.branchRef = nil
    XCTAssertNil(chatLaunchBaseLabel(withBase))

    XCTAssertEqual(formatChatLaunchLiveDuration(nil), "")
    XCTAssertEqual(formatChatLaunchLiveDuration(400), "0s")
    XCTAssertEqual(formatChatLaunchLiveDuration(2_900), "2s")
    XCTAssertEqual(formatChatLaunchLiveDuration(59_999), "59s")
    XCTAssertEqual(formatChatLaunchLiveDuration(125_000), "2m 5s")
  }

  // MARK: - Card actions

  func testCardActionsFollowPhaseAndStage() {
    XCTAssertEqual(workChatLaunchCardActions(launch(stages: [stage(.checkout, .running)])), [.cancel])
    XCTAssertEqual(
      workChatLaunchCardActions(launch(laneCreated: true, stages: [stage(.checkout, .done), stage(.environment, .running)])),
      [.startNow, .cancel]
    )
    XCTAssertEqual(
      workChatLaunchCardActions(launch(phase: .failed, laneCreated: true, stages: [stage(.environment, .failed)])),
      [.retry, .startAnyway, .delete]
    )
    XCTAssertEqual(
      workChatLaunchCardActions(launch(phase: .failed, laneCreated: false, stages: [stage(.checkout, .failed)])),
      [.retry, .delete]
    )
    XCTAssertEqual(workChatLaunchCardActions(launch(phase: .completed, stages: [])), [])
  }

  // MARK: - Wire args

  func testCommandArgsStripLaneAndSessionFromCreateAndCarryLaneName() throws {
    let request = makeRequest()
    let args = chatLaunchCommandArgs(
      request: request,
      createArgs: ["laneId": "old-lane", "sessionId": "old", "provider": "claude", "model": "claude-sonnet-5"],
      attachments: [AgentChatFileRef(path: "/tmp/a.png", type: "image")]
    )
    XCTAssertEqual(args["kind"] as? String, "chat")
    XCTAssertEqual(args["mode"] as? String, "foreground")
    XCTAssertEqual(args["launchId"] as? String, request.launchId)
    XCTAssertEqual(args["laneId"] as? String, request.laneId)
    XCTAssertEqual(args["laneName"] as? String, "fix-login-bug")
    XCTAssertEqual(args["prompt"] as? String, "Fix the login bug")
    XCTAssertEqual(args["modelId"] as? String, "claude-sonnet-5")
    XCTAssertEqual(args["provider"] as? String, "claude")
    XCTAssertEqual(args["originClientId"] as? String, "phone-1")
    XCTAssertNil(args["title"])
    let chat = try XCTUnwrap(args["chat"] as? [String: Any])
    let create = try XCTUnwrap(chat["create"] as? [String: Any])
    XCTAssertNil(create["laneId"])
    XCTAssertNil(create["sessionId"])
    XCTAssertEqual(create["provider"] as? String, "claude")
    let message = try XCTUnwrap(chat["message"] as? [String: Any])
    XCTAssertEqual(message["text"] as? String, "Fix the login bug")
    XCTAssertNil(message["sessionId"])
    XCTAssertEqual((message["attachments"] as? [[String: Any]])?.first?["path"] as? String, "/tmp/a.png")
    XCTAssertTrue(JSONSerialization.isValidJSONObject(args))
  }

  // MARK: - Fallback to the chained flow

  func testFallbackGateUsesChainedFlowForOlderOrOfflineHosts() {
    XCTAssertTrue(syncShouldUseChatLaunch(hostAdvertisesStartLaunch: true, knownUnsupported: false, canSendLiveRequests: true))
    XCTAssertFalse(syncShouldUseChatLaunch(hostAdvertisesStartLaunch: false, knownUnsupported: false, canSendLiveRequests: true))
    XCTAssertFalse(syncShouldUseChatLaunch(hostAdvertisesStartLaunch: true, knownUnsupported: true, canSendLiveRequests: true))
    XCTAssertFalse(syncShouldUseChatLaunch(hostAdvertisesStartLaunch: true, knownUnsupported: false, canSendLiveRequests: false))
  }

  func testUnsupportedCommandErrorsAreRecognized() {
    let hostReject = NSError(domain: "ADE", code: 6, userInfo: [NSLocalizedDescriptionKey: "Unsupported remote command: chat.startLaunch."])
    XCTAssertTrue(syncChatLaunchErrorIsUnsupportedCommand(hostReject))
    let typed = NSError(domain: "ADE", code: 17, userInfo: [NSLocalizedDescriptionKey: "nope", "ADEErrorCode": "unsupported_action"])
    XCTAssertTrue(syncChatLaunchErrorIsUnsupportedCommand(typed))
    let other = NSError(domain: "ADE", code: 17, userInfo: [NSLocalizedDescriptionKey: "Lane create failed", "ADEErrorCode": "command_failed"])
    XCTAssertFalse(syncChatLaunchErrorIsUnsupportedCommand(other))
  }

  // MARK: - Host compatibility (live SyncService)
  //
  // `chat.*Launch` actions are OPTIONAL in the mobile compatibility contract
  // (MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS), so a new phone must keep the
  // chained lanes.create → chat.create → chat.send flow against an older brain,
  // decide that locally before anything is sent, and never fail the handshake
  // over a missing `features.mobileCompatibility` block.

  private let compatDefaultsKeys = [
    "ade.sync.hostProfile",
    "ade.sync.hostProfiles",
    "ade.sync.connectionDraft",
    "ade.sync.autoReconnectPausedByUser",
    "ade.sync.activeProjectHostIdentity",
    "ade.sync.remoteCommandDescriptors",
  ]

  private func withConnectedService(_ body: (SyncService) async throws -> Void) async throws {
    let defaults = compatDefaultsKeys.reduce(into: [String: Any]()) { snapshot, key in
      if let value = UserDefaults.standard.object(forKey: key) { snapshot[key] = value }
    }
    let baseURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: baseURL, withIntermediateDirectories: true)
    let database = DatabaseService(baseURL: baseURL)
    let service = SyncService(database: database)
    service.beginOutboundEnvelopeCaptureForTesting()
    service.configureConnectedTransportForTesting()
    defer {
      service.endOutboundEnvelopeCaptureForTesting()
      service.disconnect(clearCredentials: false)
      for key in compatDefaultsKeys {
        UserDefaults.standard.removeObject(forKey: key)
        if let value = defaults[key] { UserDefaults.standard.set(value, forKey: key) }
      }
      database.close()
      try? FileManager.default.removeItem(at: baseURL)
    }
    try await body(service)
  }

  private func composerRequest(hostCanStartLaunch: Bool) -> ChatLaunchRequest? {
    ChatLaunchRequest(
      composerOpener: "Fix the login bug",
      laneName: "fix-login-bug",
      provider: "claude",
      modelId: "claude-sonnet-5",
      reasoningEffort: "",
      codexFastMode: nil,
      piMetadata: nil,
      wire: WorkRuntimeWireFields(),
      projectId: nil,
      projectRootPath: nil,
      originClientId: nil,
      isAutoCreateLane: true,
      isChatSession: true,
      cursorCloudMode: false,
      hostCanStartLaunch: hostCanStartLaunch
    )
  }

  func testLegacyHostWithoutLaunchActionsConnectsAndKeepsTheChainedFlow() async throws {
    try await withConnectedService { service in
      // An older brain: routes the chained-flow commands, no launch actions,
      // no mobileCompatibility block.
      try service.applyHelloPayloadForTesting([
        "brain": ["deviceId": "legacy-host", "deviceName": "Mac Studio"],
        "features": [
          "commandRouting": [
            "actions": ["lanes.create", "chat.create", "chat.send"].map {
              ["action": $0, "policy": ["viewerAllowed": true]] as [String: Any]
            },
          ],
        ],
      ])
      XCTAssertEqual(service.connectionState, .connected, "a missing mobileCompatibility block must not fail the handshake")
      XCTAssertEqual(service.hostCompatibilityMode, .limited)
      XCTAssertEqual(service.hostCompatibilityMissingActions, ["mobileCompatibility"])
      XCTAssertTrue(service.supportsRemoteAction("chat.create"))
      XCTAssertFalse(service.canStartChatLaunch)
      XCTAssertNil(composerRequest(hostCanStartLaunch: service.canStartChatLaunch), "composers must take the chained flow")
      XCTAssertTrue(service.chatLaunchStore.activeProjectHydrated, "nothing to list on a host without chat.listLaunches")

      // A launch action the host never advertised is refused locally, before the wire.
      service.resetOutboundEnvelopeCaptureForTesting()
      do {
        try await service.startChatLaunchNow(launchId: "launch-1")
        XCTFail("chat.startLaunchNow must be refused on a host that never advertised it")
      } catch {
        XCTAssertEqual((error as NSError).code, 15)
      }
      XCTAssertEqual(service.capturedOutboundEnvelopeCountForTesting(type: "command"), 0)
    }
  }

  func testHostAdvertisingStartLaunchUsesItUntilItRejectsTheCommand() async throws {
    try await withConnectedService { service in
      let launchActions = [
        "chat.startLaunch", "chat.getLaunch", "chat.listLaunches", "chat.cancelLaunch",
        "chat.retryLaunch", "chat.startLaunchNow", "chat.queueLaunchMessage",
      ]
      try service.applyHelloPayloadForTesting([
        "brain": ["deviceId": "new-host", "deviceName": "Mac Studio"],
        "features": [
          "mobileCompatibility": ["mode": "full", "missingActions": [String]()],
          "commandRouting": [
            "actions": (["lanes.create", "chat.create", "chat.send"] + launchActions).map {
              ["action": $0, "policy": ["viewerAllowed": true]] as [String: Any]
            },
          ],
        ],
      ])
      XCTAssertEqual(service.hostCompatibilityMode, .full)
      XCTAssertTrue(service.canStartChatLaunch)
      XCTAssertNotNil(composerRequest(hostCanStartLaunch: service.canStartChatLaunch))

      // The host advertised it but answered "Unsupported remote command":
      // later sends fall back until the next hello resets the mark.
      service.chatLaunchKnownUnsupported = true
      XCTAssertFalse(service.canStartChatLaunch)
      XCTAssertNil(composerRequest(hostCanStartLaunch: service.canStartChatLaunch))
      try service.applyHelloPayloadForTesting([
        "brain": ["deviceId": "new-host", "deviceName": "Mac Studio"],
        "features": [
          "mobileCompatibility": ["mode": "full", "missingActions": [String]()],
          "commandRouting": [
            "actions": launchActions.map { ["action": $0, "policy": ["viewerAllowed": true]] as [String: Any] },
          ],
        ],
      ])
      XCTAssertTrue(service.canStartChatLaunch, "a reconnect re-reads the host's capabilities")
    }
  }

  /// Deleted while `chat.startLaunch` was on the wire, then the user switched
  /// projects: the compensating `chat.cancelLaunch` must reach the project the
  /// start went to, not the now-active one (the entry, the only other record
  /// of its project, is gone by then).
  func testCancelWhileStartingTargetsTheLaunchProjectAfterAProjectSwitch() async throws {
    try await withConnectedService { service in
      // No chat.listLaunches / chat.getLaunch: the only commands on the wire
      // are the start and its compensating cancel (no hydrate list).
      let launchActions = ["chat.startLaunch", "chat.cancelLaunch", "chat.queueLaunchMessage"]
      try service.applyHelloPayloadForTesting([
        "brain": ["deviceId": "new-host", "deviceName": "Mac Studio"],
        "features": [
          "mobileCompatibility": ["mode": "full", "missingActions": [String]()],
          "commandRouting": [
            "actions": launchActions.map { ["action": $0, "policy": ["viewerAllowed": true]] as [String: Any] },
          ],
        ],
      ])
      service.setActiveProjectForTesting(projectId: "p1", rootPath: "/repo")
      service.resetOutboundEnvelopeCaptureForTesting()
      for _ in 0..<20 { await Task.yield() }
      XCTAssertEqual(service.capturedOutboundEnvelopeCountForTesting(type: "command"), 0)
      let request = makeRequest()
      service.beginChatLaunch(request)

      var startId: String?
      for _ in 0..<50 where startId == nil {
        await Task.yield()
        startId = service.capturedOutboundRequestIdsForTesting(type: "command").first
      }
      let startRequestId = try XCTUnwrap(startId, "chat.startLaunch never went out")
      let start = try XCTUnwrap(service.capturedCommandForTesting(requestId: startRequestId))
      XCTAssertEqual(start.action, "chat.startLaunch")
      XCTAssertEqual(start.projectId, "p1")
      XCTAssertEqual(
        service.chatLaunchStore.localState(launchId: request.launchId).startScope,
        ChatLaunchProjectScope(projectId: "p1", rootPath: "/repo")
      )

      // Delete mid-start (drops the entry), then switch projects.
      try await service.cancelChatLaunch(launchId: request.launchId)
      XCTAssertNil(service.chatLaunchStore.entry(launchId: request.launchId))
      service.setActiveProjectForTesting(projectId: "p2", rootPath: "/other")

      // The start lands (older result shape: no snapshot in the answer).
      service.completeCapturedRequestForTesting(requestId: startRequestId, result: NSNull())
      var cancelId: String?
      for _ in 0..<50 where cancelId == nil {
        await Task.yield()
        cancelId = service.capturedOutboundRequestIdsForTesting(type: "command").first { $0 != startRequestId }
      }
      let cancelRequestId = try XCTUnwrap(cancelId, "the compensating chat.cancelLaunch never went out")
      let cancel = try XCTUnwrap(service.capturedCommandForTesting(requestId: cancelRequestId))
      XCTAssertEqual(cancel.action, "chat.cancelLaunch")
      XCTAssertEqual(cancel.projectId, "p1", "the cancel must reach the project the start went to")
      XCTAssertEqual(cancel.projectRootPath, "/repo")
      service.completeCapturedRequestForTesting(requestId: cancelRequestId, result: NSNull())
      for _ in 0..<200 where !service.chatLaunchStore.localState(launchId: request.launchId).isEmpty {
        try await Task.sleep(nanoseconds: 10_000_000)
      }
      let settled = service.chatLaunchStore.localState(launchId: request.launchId)
      XCTAssertTrue(settled.isEmpty, "settled starts leave no local state: \(settled)")

      // Same delete mid-start, but the connection drops instead of timing out:
      // the start may still have landed, so it is cancelled all the same.
      service.setActiveProjectForTesting(projectId: "p1", rootPath: "/repo")
      service.resetOutboundEnvelopeCaptureForTesting()
      let dropped = makeRequest()
      service.beginChatLaunch(dropped)
      var droppedStartId: String?
      for _ in 0..<50 where droppedStartId == nil {
        await Task.yield()
        droppedStartId = service.capturedOutboundRequestIdsForTesting(type: "command").first
      }
      let droppedStartRequestId = try XCTUnwrap(droppedStartId, "the second chat.startLaunch never went out")
      try await service.cancelChatLaunch(launchId: dropped.launchId)
      service.failCapturedRequestForTesting(
        requestId: droppedStartRequestId,
        error: NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost)
      )
      var droppedCancelId: String?
      for _ in 0..<50 where droppedCancelId == nil {
        await Task.yield()
        droppedCancelId = service.capturedOutboundRequestIdsForTesting(type: "command").first { $0 != droppedStartRequestId }
      }
      let droppedCancelRequestId = try XCTUnwrap(droppedCancelId, "a dropped connection must still send the compensating cancel")
      let droppedCancel = try XCTUnwrap(service.capturedCommandForTesting(requestId: droppedCancelRequestId))
      XCTAssertEqual(droppedCancel.action, "chat.cancelLaunch")
      XCTAssertEqual(droppedCancel.projectId, "p1")
      service.completeCapturedRequestForTesting(requestId: droppedCancelRequestId, result: NSNull())
      for _ in 0..<200 where !service.chatLaunchStore.localState(launchId: dropped.launchId).isEmpty {
        try await Task.sleep(nanoseconds: 10_000_000)
      }
      let droppedSettled = service.chatLaunchStore.localState(launchId: dropped.launchId)
      XCTAssertTrue(droppedSettled.isEmpty, "a dropped start leaves no local state: \(droppedSettled)")
    }
  }

  /// A launch command its ADE Cloud computer refused while going to sleep
  /// waits for the wake and sends again. A Delete during that wait must win:
  /// nothing is sent after it, and a send that lands (or may have landed)
  /// after it is deleted on the computer that woke, or that computer runs the
  /// turn the person deleted.
  func testADeleteDuringTheCloudWakeWaitNeverLetsTheLaunchRun() async throws {
    enum DeleteAt { case never, duringPause, whileSending, afterUnansweredSend }
    struct Row {
      let name: String
      let deleteAt: DeleteAt
      let sends: Int
      let cancels: Int
      let returnsResponse: Bool
    }
    let sleeping = NSError(domain: "ADE", code: 17, userInfo: [NSLocalizedDescriptionKey: "Going to sleep.", "ADEErrorCode": "computer_sleeping"])
    let timeout = NSError(domain: "ADE", code: 23, userInfo: [NSLocalizedDescriptionKey: "No answer."])
    let rows = [
      Row(name: "no delete: the resend's answer comes back", deleteAt: .never, sends: 1, cancels: 0, returnsResponse: true),
      Row(name: "deleted during the pause: nothing more is sent", deleteAt: .duringPause, sends: 0, cancels: 0, returnsResponse: false),
      Row(name: "deleted while the resend was on the wire: deleted where it landed", deleteAt: .whileSending, sends: 1, cancels: 1, returnsResponse: false),
      Row(name: "deleted after a resend that got no answer: it may have landed, so deleted", deleteAt: .afterUnansweredSend, sends: 1, cancels: 1, returnsResponse: false),
    ]
    for row in rows {
      var deleted = false
      var pauses = 0
      var sends = 0
      var cancels = 0
      let response = try await syncLaunchCommandAfterCloudWake(
        refusal: sleeping,
        deadline: Date().addingTimeInterval(60),
        wake: { nil },
        pause: {
          pauses += 1
          if row.deleteAt == .duringPause || (row.deleteAt == .afterUnansweredSend && pauses == 2) { deleted = true }
        },
        cancelled: { deleted },
        send: {
          sends += 1
          if row.deleteAt == .whileSending { deleted = true }
          if row.deleteAt == .afterUnansweredSend { throw timeout }
          return ["launchId": "launch-1"]
        },
        cancelWhereItLanded: { cancels += 1 },
        notAwakeMessage: "not awake"
      )
      XCTAssertEqual(sends, row.sends, "\(row.name): sends")
      XCTAssertEqual(cancels, row.cancels, "\(row.name): cancels on the computer")
      XCTAssertEqual(response != nil, row.returnsResponse, "\(row.name): answer")
    }
  }

  // MARK: - List projection

  func testWorkOverlayAddsPendingRowThenDefersToRealRow() {
    let entry = ChatLaunchEntry(
      snapshot: launch(stages: [stage(.checkout, .running, percent: 40)]),
      projectId: "p1",
      projectRootPath: nil,
      provider: "codex",
      hostAccepted: true
    )
    let synthesized = workOverlayChatLaunches(sessions: [], lanes: [], launches: [entry])
    XCTAssertEqual(synthesized.sessions.map(\.id), ["launch-1"])
    XCTAssertEqual(synthesized.sessions.first?.laneId, "lane-1")
    XCTAssertEqual(synthesized.sessions.first?.toolType, "codex-chat")
    XCTAssertEqual(synthesized.sessions.first?.statusNote, "Checking out files · 40%")
    XCTAssertEqual(synthesized.sessions.first?.launchRail?.map(\.fill), [0.4])
    XCTAssertEqual(synthesized.lanes.map(\.id), ["lane-1"])
    XCTAssertEqual(synthesized.lanes.first?.name, "fix-login")

    var real = workChatLaunchOptimisticSession(entry)
    real.title = "Real title"
    real.statusNote = nil
    real.launchRail = nil
    let merged = workOverlayChatLaunches(sessions: [real], lanes: [], launches: [entry])
    XCTAssertEqual(merged.sessions.count, 1)
    XCTAssertEqual(merged.sessions.first?.title, "Real title")
    XCTAssertEqual(merged.sessions.first?.statusNote, "Checking out files · 40%")
    XCTAssertEqual(merged.sessions.first?.launchRail?.map(\.id), ["checkout"])

    var started = entry
    started.snapshot.agentStarted = true
    let afterStart = workOverlayChatLaunches(sessions: [real], lanes: [], launches: [started])
    XCTAssertNil(afterStart.sessions.first?.statusNote)
    XCTAssertNil(afterStart.sessions.first?.launchRail)

    // A failed setup groups as Failed, never Working: no turn ever started,
    // whether the row is the stand-in or the host's own row.
    var failed = entry
    failed.snapshot.phase = .failed
    for sessions in [[], [real]] {
      let row = workOverlayChatLaunches(sessions: sessions, lanes: [], launches: [failed]).sessions.first
      XCTAssertEqual(row.map { workCanonicalSessionState(session: $0, summary: nil).phase }, .failed)
    }
  }

  // MARK: - Transcript card (lane_setup ade_card)

  func testLaneSetupCardRowsMatchByKeyOnly() throws {
    let payload = try JSONDecoder().decode(AgentChatAdeCardPayload.self, from: Data("""
    {
      "cardId": "lane-setup:launch-1", "variant": "lane_setup", "state": "terminal",
      "title": "", "subtitle": "fix-login from origin/main · Node", "durationMs": 4200,
      "metrics": [{"label": "Template", "value": " Node "}],
      "rows": [
        {"key": "fetch", "icon": "pass", "text": "Fetch base branch", "detail": "origin/main", "tone": "warning"},
        {"key": "checkout", "icon": "pass", "text": "Renamed checkout label"},
        {"key": 42, "icon": "pass", "text": "Apply lane template"},
        {"key": "warp", "icon": "running", "text": "Start CLI session"},
        {"icon": "info", "text": "Start agent", "tone": "warning"}
      ],
      "fallbackText": "Lane fix-login set up."
    }
    """.utf8))
    // A mistyped key drops only that field, not the row (or the rows array).
    XCTAssertEqual(payload.rows?.map(\.key), ["fetch", "checkout", nil, "warp", nil])
    let card = makeWorkAdeCardModel(from: payload)
    XCTAssertEqual(card.rows.map(\.key), ["fetch", "checkout", nil, "warp", nil])
    XCTAssertEqual(workLaneSetupTemplateName(card), "Node")

    // A relabelled row still resolves to its stage by key; the label is never read.
    XCTAssertEqual(chatLaunchStageIdForCardRow(key: "checkout"), .checkout)
    XCTAssertEqual(chatLaunchStageIdForCardRow(key: " agent "), .agent)
    XCTAssertNil(chatLaunchStageIdForCardRow(key: "warp"))
    XCTAssertNil(chatLaunchStageIdForCardRow(key: nil))
    XCTAssertNil(chatLaunchStageIdForCardRow(key: ""))

    let rows = workLaneSetupPayloadRows(card)
    // Unknown or missing keys get the generic glyph even when the label names a stage.
    XCTAssertEqual(rows.map(\.symbol), ["icloud.and.arrow.down", "doc.on.doc", "wrench.and.screwdriver", "wrench.and.screwdriver", "wrench.and.screwdriver"])
    // The Template metric drives the environment glyph.
    let envCard = makeWorkAdeCardModel(from: try JSONDecoder().decode(AgentChatAdeCardPayload.self, from: Data(#"{"cardId":"lane-setup:l","variant":"lane_setup","metrics":[{"label":"Template","value":"Node"}],"rows":[{"key":"environment","icon":"pass","text":"Set up environment"},{"key":"agent","icon":"pass","text":"Start agent"}]}"#.utf8)))
    XCTAssertEqual(workLaneSetupPayloadRows(envCard).map(\.symbol), ["square.stack.3d.up", "sparkles"])
    // pass + warning tone is the host's warning stage; old transcripts used info + warning.
    XCTAssertEqual(rows.map(\.status), [.warning, .done, .done, .running, .warning])
    XCTAssertEqual(rows.map(\.label)[1], "Renamed checkout label")

    // Empty host title → desktop fallback from the card's duration.
    XCTAssertEqual(chatLaunchCardPayloadTitle(title: workLaneSetupHostTitle(card), failed: false, durationMs: card.durationMs), "Lane set up in 4.2s")
    XCTAssertEqual(chatLaunchCardPayloadTitle(title: "", failed: true, durationMs: 4200), "Lane setup failed")
    XCTAssertEqual(chatLaunchCardPayloadTitle(title: "Lane set up in 3s", failed: false, durationMs: nil), "Lane set up in 3s")
    XCTAssertEqual(chatLaunchCardPayloadTitle(title: "", failed: false, warned: true, durationMs: 4200), "Lane set up with warnings in 4.2s")
    XCTAssertEqual(chatLaunchCardPayloadTitle(title: "", failed: false, warned: true, durationMs: nil), "Lane set up with warnings")

    // Header status from the payload: a warning-tone row is not clean.
    XCTAssertEqual(workLaneSetupPayloadPhaseStatus(card), .warning)
    XCTAssertEqual(workLaneSetupPayloadPhaseStatus(envCard), .done)
    let failedCard = makeWorkAdeCardModel(from: try JSONDecoder().decode(AgentChatAdeCardPayload.self, from: Data(#"{"cardId":"lane-setup:l","variant":"lane_setup","rows":[{"key":"checkout","icon":"fail","text":"Check out files","tone":"warning"}]}"#.utf8)))
    XCTAssertEqual(workLaneSetupPayloadPhaseStatus(failedCard), .failed)
    let runningCard = makeWorkAdeCardModel(from: try JSONDecoder().decode(AgentChatAdeCardPayload.self, from: Data(#"{"cardId":"lane-setup:l","variant":"lane_setup","rows":[{"key":"fetch","icon":"pass","text":"Fetch"},{"key":"checkout","icon":"running","text":"Check out files"}]}"#.utf8)))
    XCTAssertEqual(workLaneSetupPayloadPhaseStatus(runningCard), .running)
  }

  func testLaneSetupCardMatchesLiveSnapshotByKeys() {
    func card(_ rows: [AgentChatAdeCardRow]) -> WorkAdeCardModel {
      var payload = AgentChatAdeCardPayload()
      payload.cardId = "lane-setup:launch-1"
      payload.variant = "lane_setup"
      payload.rows = rows
      return makeWorkAdeCardModel(from: payload)
    }
    let live = launch(stages: [stage(.fetch, .done), stage(.checkout, .running)])
    let keyed = [
      AgentChatAdeCardRow(key: "fetch", icon: "pass", text: "Fetch base branch"),
      AgentChatAdeCardRow(key: "checkout", icon: "running", text: "Check out files"),
    ]
    XCTAssertTrue(workLaneSetupCardMatchesSnapshot(card(keyed), live))
    XCTAssertFalse(workLaneSetupCardMatchesSnapshot(card([keyed[1], keyed[0]]), live))
    // Rows without keys never match: lane_setup rows always carry their stage id.
    let unkeyed = keyed.map { AgentChatAdeCardRow(icon: $0.icon, text: $0.text) }
    XCTAssertFalse(workLaneSetupCardMatchesSnapshot(card(unkeyed), live))
    XCTAssertTrue(workLaneSetupCardMatchesSnapshot(card([]), live))
    XCTAssertFalse(workLaneSetupCardMatchesSnapshot(card(keyed), launch(stages: [])))
  }

  // MARK: - Queued-message delivery failures

  func testQueuedMessageDecodesDeliveryErrorAndSurvivesCompletion() throws {
    let snapshot = try decodeSnapshot("""
    {
      "launchId": "l-3", "phase": "completed", "agentStarted": true, "sequence": 1000004,
      "queuedMessages": [
        {"id": "q1", "text": "also this", "createdAt": "2026-09-22T10:00:02.000Z", "deliveryError": " Agent is busy "},
        {"id": "q2", "text": "then this", "createdAt": "2026-09-22T10:00:03.000Z", "deliveryError": null},
        {"id": "q3", "text": "and this", "createdAt": "2026-09-22T10:00:04.000Z", "deliveryError": ""},
        {"id": "q4", "text": "old host"},
        {"id": "q5", "text": "odd", "deliveryError": 7}
      ]
    }
    """)
    XCTAssertEqual(snapshot.queuedMessages.map(\.id), ["q1", "q2", "q3", "q4", "q5"])
    XCTAssertEqual(snapshot.queuedMessages.map(\.deliveryError), ["Agent is busy", nil, nil, nil, nil])
    XCTAssertEqual(snapshot.queuedMessages.filter(\.deliveryFailed).map(\.id), ["q1"])
    XCTAssertEqual(chatLaunchDeliveryFailureTitle, "Couldn't send — retrying")
    // Still pending on the launch even though the agent started.
    XCTAssertFalse(isChatLaunchPending(snapshot))
  }

  func testReloadedSequenceJumpStillMergesByOrder() {
    let store = ChatLaunchStore()
    store.apply(ChatLaunchSnapshot(launchId: "x", title: "before reload", sequence: 12))
    XCTAssertTrue(store.apply(ChatLaunchSnapshot(launchId: "x", title: "after reload", sequence: 1_000_000)))
    XCTAssertFalse(store.apply(ChatLaunchSnapshot(launchId: "x", title: "late pre-reload push", sequence: 13)))
    XCTAssertEqual(store.snapshot(launchId: "x")?.title, "after reload")
  }

  // MARK: - Local state

  func testLocalStateDropsEmptyEntriesAndForgetKeepsInFlight() {
    let store = ChatLaunchStore()
    XCTAssertTrue(store.localState(launchId: "a").isEmpty)
    store.updateLocal(launchId: "a") { $0.deferredMessages.append(ChatLaunchQueuedMessage(id: "m", text: "hi", createdAt: "")) }
    store.updateLocal(launchId: "a") { $0.startInFlight = true }
    XCTAssertEqual(store.localState(launchId: "a").deferredMessages.map(\.id), ["m"])
    store.forgetLocalRequest(launchId: "a")
    XCTAssertTrue(store.localState(launchId: "a").deferredMessages.isEmpty)
    XCTAssertTrue(store.localState(launchId: "a").startInFlight)
    store.updateLocal(launchId: "a") { $0.startInFlight = false }
    XCTAssertNil(store.localStates["a"])
  }

  // MARK: - Composer request builder

  func testComposerRequestBuilderGateNeverLaunchesCursorCloud() {
    var laneNameEvaluations = 0
    func build(
      auto: Bool = true,
      chat: Bool = true,
      cloud: Bool = false,
      host: Bool = true
    ) -> ChatLaunchRequest? {
      var wire = WorkRuntimeWireFields()
      wire.cursorModeId = "agent"
      wire.permissionMode = "edit"
      return ChatLaunchRequest(
        composerOpener: "Fix the login bug",
        laneName: { laneNameEvaluations += 1; return "fix-login-bug" }(),
        provider: "cursor",
        modelId: "cursor/gpt-5",
        reasoningEffort: "  high ",
        codexFastMode: false,
        piMetadata: nil,
        wire: wire,
        projectId: "p1",
        projectRootPath: "/repo",
        originClientId: "phone-1",
        isAutoCreateLane: auto,
        isChatSession: chat,
        cursorCloudMode: cloud,
        hostCanStartLaunch: host
      )
    }
    XCTAssertNil(build(cloud: true), "Cursor Cloud launches must not use chat.startLaunch")
    XCTAssertNil(build(auto: false))
    XCTAssertNil(build(chat: false))
    XCTAssertNil(build(host: false))
    XCTAssertEqual(laneNameEvaluations, 0, "the lane name is only derived for a launch")
    XCTAssertFalse(chatLaunchComposerShouldUseLaunch(isAutoCreateLane: true, isChatSession: true, cursorCloudMode: true, hostCanStartLaunch: true))
    XCTAssertTrue(chatLaunchComposerShouldUseLaunch(isAutoCreateLane: true, isChatSession: true, cursorCloudMode: false, hostCanStartLaunch: true))

    guard let request = build() else { return XCTFail("an eligible plain chat must launch") }
    XCTAssertEqual(laneNameEvaluations, 1)
    XCTAssertEqual(request.laneName, "fix-login-bug")
    XCTAssertEqual(request.prompt, "Fix the login bug")
    XCTAssertEqual(request.chat.provider, "cursor")
    XCTAssertEqual(request.chat.model, "cursor/gpt-5")
    XCTAssertEqual(request.chat.reasoningEffort, "high")
    XCTAssertEqual(request.chat.cursorModeId, "agent")
    XCTAssertEqual(request.chat.permissionMode, "edit")
    XCTAssertEqual(request.projectId, "p1")
    XCTAssertEqual(request.originClientId, "phone-1")
    XCTAssertEqual(request.launchId.count, 36)
    XCTAssertNotEqual(request.launchId, request.laneId)
    XCTAssertEqual(request.launchId, request.launchId.lowercased())
  }

  func testChatAttachmentArgsOmitsEmptyUrl() throws {
    let args = chatAttachmentArgs([
      AgentChatFileRef(path: "/tmp/a.png", type: "image"),
      AgentChatFileRef(path: "/tmp/b.png", type: "image", url: ""),
      AgentChatFileRef(path: "/tmp/c.png", type: "image", url: "https://x/c.png"),
    ])
    XCTAssertEqual(args.map { $0["path"] as? String }, ["/tmp/a.png", "/tmp/b.png", "/tmp/c.png"])
    XCTAssertEqual(args.map { $0["type"] as? String }, ["image", "image", "image"])
    XCTAssertEqual(args.map { $0["url"] as? String }, [nil, nil, "https://x/c.png"])
    XCTAssertEqual(args.map(\.count), [2, 2, 3])
  }

  // MARK: - Round-2 regressions

  /// Launches in a non-active project get no pushes; only those projects with
  /// a launch still moving are pulled, once each, and nothing when idle.
  func testForeignRefreshScopesPickOnlyMovingLaunchesOutsideTheActiveProject() {
    func entry(
      _ id: String,
      project: String?,
      root: String? = nil,
      phase: ChatLaunchPhase = .running,
      accepted: Bool = true
    ) -> ChatLaunchEntry {
      ChatLaunchEntry(
        snapshot: ChatLaunchSnapshot(launchId: id, phase: phase, sequence: 1),
        projectId: project,
        projectRootPath: root,
        provider: nil,
        hostAccepted: accepted
      )
    }
    let isActive: (String?, String?) -> Bool = { id, _ in id == "active" }
    XCTAssertEqual(chatLaunchForeignRefreshScopes([], isActiveProject: isActive), [])
    let scopes = chatLaunchForeignRefreshScopes([
      entry("a1", project: "active"),                       // active project: pushes cover it
      entry("b1", project: "p2"),
      entry("b2", project: "p2", phase: .awaitingClient),   // same project, pulled once
      entry("c1", project: "p3", phase: .failed),           // waits on the user
      entry("d1", project: "p4", phase: .completed),        // nothing left to report
      entry("e1", project: "p5", accepted: false),          // host never saw it
      entry("f1", project: nil),                            // unscoped = active project
      entry("g1", project: nil, root: "/other"),            // root-only scope
    ], isActiveProject: isActive)
    XCTAssertEqual(scopes, [
      ChatLaunchProjectScope(projectId: "p2", rootPath: nil),
      ChatLaunchProjectScope(projectId: nil, rootPath: "/other"),
    ])
    XCTAssertEqual(
      chatLaunchForeignRefreshScopes([entry("c1", project: "p3", phase: .failed), entry("a1", project: "active")], isActiveProject: isActive),
      [],
      "no refresh when nothing outside the active project is pending"
    )
  }

  func testCancelLaunchOutlivesTheCheckoutWaitPlusALaneDelete() {
    XCTAssertEqual(
      SyncRequestTimeout.commandTimeoutNanoseconds(for: "chat.cancelLaunch"),
      300_000_000_000
    )
    XCTAssertGreaterThan(
      SyncRequestTimeout.commandTimeoutNanoseconds(for: "chat.cancelLaunch"),
      SyncRequestTimeout.commandTimeoutNanoseconds(for: "lanes.delete")
    )
    XCTAssertGreaterThan(
      SyncRequestTimeout.commandTimeoutNanoseconds(for: "chat.cancelLaunch"),
      SyncRequestTimeout.defaultTimeoutNanoseconds
    )
  }

  /// A message typed before the host acknowledged it stays on the launch
  /// through host snapshots that do not carry it yet, then gives way to the
  /// host's copy once acknowledged.
  func testUnacknowledgedMessagesSurviveHostSnapshotsUntilAcknowledged() {
    let store = ChatLaunchStore()
    let request = makeRequest()
    store.insertOptimistic(chatLaunchOptimisticSnapshot(request: request), projectId: "p1", projectRootPath: nil, provider: "claude")
    let typed = ChatLaunchQueuedMessage(id: "\(chatLaunchLocalMessageIdPrefix)1", text: "also logout", createdAt: "t1")
    store.updateLocal(launchId: request.launchId) { $0.deferredMessages.append(typed) }
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.queuedMessages.map(\.id), [typed.id])

    // The host's first snapshots know nothing of it; it must not vanish.
    store.apply(ChatLaunchSnapshot(launchId: request.launchId, sequence: 0))
    store.replaceProject(projectId: "p1", projectRootPath: nil, with: [ChatLaunchSnapshot(launchId: request.launchId, sequence: 1)])
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.queuedMessages.map(\.text), ["also logout"])

    // On the wire: still shown exactly once, in typing order.
    let second = ChatLaunchQueuedMessage(id: "\(chatLaunchLocalMessageIdPrefix)2", text: "and signup", createdAt: "t2")
    store.updateLocal(launchId: request.launchId) { state in
      state.deferredMessages.removeAll { $0.id == typed.id }
      state.inFlightMessages.append(typed)
      state.deferredMessages.append(second)
    }
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.queuedMessages.map(\.text), ["also logout", "and signup"])

    // Acknowledged: the host's copy replaces the local one.
    store.apply(ChatLaunchSnapshot(
      launchId: request.launchId,
      queuedMessages: [ChatLaunchQueuedMessage(id: "host-q1", text: "also logout", createdAt: "t1")],
      sequence: 2
    ))
    store.updateLocal(launchId: request.launchId) { $0.inFlightMessages.removeAll { $0.id == typed.id } }
    XCTAssertEqual(store.snapshot(launchId: request.launchId)?.queuedMessages.map(\.id), ["host-q1", second.id])

    // Overlaying is idempotent.
    let held = store.snapshot(launchId: request.launchId)!
    XCTAssertEqual(chatLaunchOverlayUnacknowledged(held, [second]).queuedMessages.map(\.id), ["host-q1", second.id])
  }

  /// A deferred send the host refused is never silent: it waits in the store
  /// until the pending screen puts it back in the composer.
  func testSendFailuresAccumulateUntilTaken() {
    let store = ChatLaunchStore()
    func queued(_ id: String, _ text: String) -> ChatLaunchQueuedMessage {
      ChatLaunchQueuedMessage(id: id, text: text, createdAt: "t")
    }
    XCTAssertNil(store.takeSendFailure(launchId: "l"))
    store.recordSendFailure(launchId: "l", messages: [queued("1", "first"), queued("2", "  ")], message: "Couldn't send — nope")
    store.recordSendFailure(launchId: "l", messages: [queued("3", "second")], message: "Couldn't send — later")
    XCTAssertEqual(store.sendFailures["l"], ChatLaunchSendFailure(messages: [queued("1", "first"), queued("3", "second")], message: "Couldn't send — later"))
    XCTAssertEqual(store.takeSendFailure(launchId: "l")?.texts, ["first", "second"])
    XCTAssertNil(store.takeSendFailure(launchId: "l"))
    store.recordSendFailure(launchId: "l", messages: [queued("4", " ")], message: "x")
    XCTAssertNil(store.sendFailures["l"], "nothing to restore, nothing recorded")
  }

  /// A refused message keeps its attachments: attachment-only and
  /// text-plus-attachment messages stay recorded whole (the pending composer
  /// is text-only) until resent or discarded; text-only ones go to the composer.
  func testFailedSendsKeepAttachmentsUntilResentOrDiscarded() {
    let store = ChatLaunchStore()
    let image = AgentChatFileRef(path: "/tmp/shot.jpg", type: "image")
    let textOnly = ChatLaunchQueuedMessage(id: "1", text: "also logout", createdAt: "t1")
    let withImage = ChatLaunchQueuedMessage(id: "2", text: "like this", displayText: "like this (see image)", attachments: [image], createdAt: "t2")
    let imageOnly = ChatLaunchQueuedMessage(id: "3", text: "", attachments: [image], createdAt: "t3", deliveryError: "host retrying")
    store.recordSendFailure(launchId: "l", messages: [textOnly, withImage, imageOnly], message: "Couldn't send — nope")
    XCTAssertEqual(store.sendFailures["l"]?.messages.map(\.id), ["1", "2", "3"], "an attachment-only message is not blank")

    let restored = store.takeSendFailure(launchId: "l")
    XCTAssertEqual(restored, ChatLaunchSendFailure(messages: [textOnly], message: "Couldn't send — nope"))
    // The attachment-bearing ones stay, whole, as failed bubbles.
    let kept = store.sendFailures["l"]?.messages ?? []
    XCTAssertEqual(kept.map(\.id), ["2", "3"])
    XCTAssertEqual(kept.first?.displayText, "like this (see image)")
    XCTAssertEqual(kept.map(\.attachments), [[image], [image]])
    XCTAssertNil(kept.last?.deliveryError, "a recorded failure waits on the user, not the host's retry loop")
    XCTAssertNil(store.takeSendFailure(launchId: "l"), "nothing more for the composer")

    XCTAssertEqual(store.takeFailedSend(launchId: "l", messageId: "2")?.attachments, [image])
    XCTAssertNil(store.takeFailedSend(launchId: "l", messageId: "2"))
    XCTAssertEqual(store.takeFailedSend(launchId: "l", messageId: "3")?.id, "3")
    XCTAssertNil(store.sendFailures["l"])
  }

  /// A chat route re-opened mid-setup (store still empty) must not lock onto
  /// the plain chat before the launches were listed.
  func testGateHandsOverOnlyOnceTheLaunchStartedOrLaunchesWereListed() {
    XCTAssertFalse(workChatLaunchGateCanHandOver(launch: nil, launchesHydrated: false))
    XCTAssertTrue(workChatLaunchGateCanHandOver(launch: nil, launchesHydrated: true))
    let setup = launch(stages: [stage(.checkout, .running)])
    XCTAssertFalse(workChatLaunchGateCanHandOver(launch: setup, launchesHydrated: true))
    XCTAssertFalse(workChatLaunchGateCanHandOver(launch: launch(phase: .failed, stages: []), launchesHydrated: true))
    XCTAssertFalse(workChatLaunchGateCanHandOver(launch: launch(phase: .cancelled, stages: []), launchesHydrated: true))
    var started = setup
    started.agentStarted = true
    XCTAssertTrue(workChatLaunchGateCanHandOver(launch: started, launchesHydrated: false))
    XCTAssertTrue(workChatLaunchGateCanHandOver(launch: launch(phase: .completed, stages: []), launchesHydrated: false))

    let store = ChatLaunchStore()
    var notified = 0
    store.onChange = { notified += 1 }
    XCTAssertFalse(store.activeProjectHydrated)
    store.setActiveProjectHydrated(true)
    store.setActiveProjectHydrated(true)
    XCTAssertTrue(store.activeProjectHydrated)
    XCTAssertEqual(notified, 1, "gates observe SyncService, which mirrors store changes")
  }

  /// A pushed event that names its project files the launch there, replacing
  /// an earlier guess (the active project); one without scope keeps the guess.
  func testEventScopeFromHostWinsOverTheActiveProjectGuess() throws {
    let wrapped = try decodeEnvelope(#"{"type":"chat_launch_event","event":{"type":"launch-updated","launch":{"launchId":"x","sequence":1},"projectId":" p2 ","projectRootPath":"/repo2"}}"#)
    XCTAssertEqual(wrapped.projectId, "p2")
    XCTAssertEqual(wrapped.projectRootPath, "/repo2")
    let outerWins = try decodeEnvelope(#"{"type":"chat_launch_event","projectId":"p3","event":{"type":"launch-removed","launchId":"x","projectId":"p2"}}"#)
    XCTAssertEqual(outerWins.projectId, "p3")
    let bare = try decodeEnvelope(#"{"type":"launch-updated","launch":{"launchId":"x"},"projectId":""}"#)
    XCTAssertNil(bare.projectId)

    let store = ChatLaunchStore()
    // Filed under the active project by a push from an older host.
    store.apply(ChatLaunchSnapshot(launchId: "x", sequence: 1), projectId: "active", projectRootPath: "/active")
    // An unscoped push keeps the recorded project.
    store.apply(ChatLaunchSnapshot(launchId: "x", sequence: 2), projectId: "active-now", projectRootPath: nil)
    XCTAssertEqual(store.entry(launchId: "x")?.projectId, "active")
    // The host names the real project: it wins.
    store.apply(ChatLaunchSnapshot(launchId: "x", sequence: 3), projectId: "p2", projectRootPath: "/repo2", scopeFromHost: true)
    XCTAssertEqual(store.entry(launchId: "x")?.projectId, "p2")
    XCTAssertEqual(store.entry(launchId: "x")?.projectRootPath, "/repo2")
    XCTAssertEqual(store.entries(projectId: "active", projectRootPath: "/active", isActiveProject: true).map(\.launchId), [])
    XCTAssertEqual(store.entries(projectId: "p2", projectRootPath: nil, isActiveProject: false).map(\.launchId), ["x"])
    // scopeFromHost with no scope at all changes nothing.
    store.apply(ChatLaunchSnapshot(launchId: "x", sequence: 4), projectId: nil, projectRootPath: nil, scopeFromHost: true)
    XCTAssertEqual(store.entry(launchId: "x")?.projectId, "p2")
  }

  // MARK: - A start the phone runs (`WorkPhoneLaunchRun`)

  /// Retry after a lost or refused create, run against a scripted machine.
  /// A lost answer's Retry sends the same create under the same command id
  /// (the machine's ledger replays the first run's answer) and uses its
  /// answer, with no read before it. An answered error renews the id.
  /// A failure deletes a lane whose create answered at once and renews both
  /// ids; it keeps a lane whose answer was lost once. Discard deletes a kept
  /// lane only when no session is in it, naming a lane whose answer never
  /// came by the same create again.
  func testPhoneStartRetryNeverMakesASecondChatOrLaneAndKeepsItsIds() async throws {
    let lost = NSError(domain: "ADE", code: 23, userInfo: [NSLocalizedDescriptionKey: "No answer."])
    let refused = NSError(domain: "ADE", code: 99, userInfo: [NSLocalizedDescriptionKey: "Refused."])
    let chatLost = AmbiguousChatCreationError(underlyingError: lost)
    func lane(_ id: String) throws -> LaneSummary { try phoneDecoded(phoneLaneJSON(id), as: LaneSummary.self) }
    func chat(_ id: String, lane: String = "lane-0") throws -> AgentChatSessionSummary {
      try phoneDecoded(phoneChatJSON(id, laneId: lane), as: AgentChatSessionSummary.self)
    }
    struct Row {
      let name: String
      /// Nil starts in a new lane.
      let existingLane: LaneSummary?
      /// `.cli` starts a tracked CLI instead of a chat.
      var kind: ChatLaunchKind = .chat
      var laneCreates: [Result<LaneSummary, Error>] = []
      var chatCreates: [Result<AgentChatSessionSummary, Error>] = []
      var cliStarts: [Result<TerminalSessionSummary, Error>] = []
      /// The machine's answers to lanes.deleteIfUnused: true when the lane went.
      var laneDeletes: [Result<Bool, Error>] = []
      /// Every call in order (reads too); `idN` is the Nth distinct command id.
      let calls: [String]
      /// The card after Send and after each Retry.
      let states: [String]
      /// Discard after the last state.
      var discards = false
    }
    let lane0 = try lane("lane-0")
    let stillRunning = SyncRequestTimeout.stillRunningError(machineName: "Mac Studio")
    let rows = [
      // A lost chat.create answer.
      Row(name: "lost chat answer: the Retry repeats the create under the same id and uses its answer", existingLane: lane0,
          chatCreates: [.failure(chatLost), .success(try chat("chat-1"))],
          calls: ["chat.create id1 lane-0", "chat.create id1 lane-0", "send chat-1"],
          states: ["failed retry,discard", "completed chat-1"]),
      Row(name: "lost chat answer twice in a new lane: the lane stays, both ids kept", existingLane: nil,
          laneCreates: [.success(try lane("lane-1"))],
          chatCreates: [.failure(chatLost), .failure(chatLost), .success(try chat("chat-1", lane: "lane-1"))],
          calls: ["lanes.create id1", "chat.create id2 lane-1", "chat.create id2 lane-1", "chat.create id2 lane-1", "send chat-1"],
          states: ["failed retry,discard", "failed retry,discard", "completed chat-1"]),
      Row(name: "chat create refused: Retry sends a new id", existingLane: lane0,
          chatCreates: [.failure(refused), .success(try chat("chat-1"))],
          calls: ["chat.create id1 lane-0", "chat.create id2 lane-0", "send chat-1"],
          states: ["failed retry,discard", "completed chat-1"]),
      // A lost lanes.create answer.
      Row(name: "lost lane answer: the Retry repeats the create under the same id and uses its answer", existingLane: nil,
          laneCreates: [.failure(lost), .success(try lane("lane-1"))],
          chatCreates: [.success(try chat("chat-1", lane: "lane-1"))],
          calls: ["lanes.create id1", "lanes.create id1", "chat.create id2 lane-1", "send chat-1"],
          states: ["failed retry,discard", "completed chat-1"]),
      Row(name: "lane create refused: Retry sends a new id", existingLane: nil,
          laneCreates: [.failure(refused), .success(try lane("lane-1"))], chatCreates: [.success(try chat("chat-1", lane: "lane-1"))],
          calls: ["lanes.create id1", "lanes.create id2", "chat.create id3 lane-1", "send chat-1"],
          states: ["failed retry,discard", "completed chat-1"]),
      // What happens to the lane when the chat create is refused.
      Row(name: "a lane that came from a replayed answer is never deleted; Retry runs in it", existingLane: nil,
          laneCreates: [.failure(lost), .success(try lane("lane-1"))],
          chatCreates: [.failure(refused), .success(try chat("chat-1", lane: "lane-1"))],
          calls: ["lanes.create id1", "lanes.create id1", "chat.create id2 lane-1", "chat.create id3 lane-1", "send chat-1"],
          states: ["failed retry,discard", "failed retry,discard", "completed chat-1"]),
      Row(name: "a lane whose create answered here is deleted; Retry makes it again under new ids", existingLane: nil,
          laneCreates: [.success(try lane("lane-1")), .success(try lane("lane-2"))],
          chatCreates: [.failure(refused), .success(try chat("chat-1", lane: "lane-2"))],
          calls: ["lanes.create id1", "chat.create id2 lane-1", "lanes.delete lane-1", "lanes.create id3", "chat.create id4 lane-2", "send chat-1"],
          states: ["failed retry,discard", "completed chat-1"]),
      // What Discard does to a lane the start kept.
      Row(name: "Discard after a lost lane answer: the same create names the lane, which goes when empty", existingLane: nil,
          laneCreates: [.failure(lost), .success(try lane("lane-1"))], laneDeletes: [.success(true)],
          calls: ["lanes.create id1", "lanes.create id1 now", "lanes.deleteIfUnused lane-1"],
          states: ["failed retry,discard"], discards: true),
      Row(name: "Discard keeps a late lane with a session in it", existingLane: nil,
          laneCreates: [.failure(lost), .success(try lane("lane-1"))], chatCreates: [.failure(refused)], laneDeletes: [.success(false)],
          calls: ["lanes.create id1", "lanes.create id1", "chat.create id2 lane-1", "lanes.deleteIfUnused lane-1"],
          states: ["failed retry,discard", "failed retry,discard"], discards: true),
      Row(name: "Discard after a lost chat answer deletes the lane only when no chat is in it", existingLane: nil,
          laneCreates: [.success(try lane("lane-1"))], chatCreates: [.failure(chatLost)], laneDeletes: [.success(true)],
          calls: ["lanes.create id1", "chat.create id2 lane-1", "lanes.deleteIfUnused lane-1"],
          states: ["failed retry,discard"], discards: true),
      Row(name: "Discard keeps a late lane when the machine can't be asked now", existingLane: nil,
          laneCreates: [.failure(lost), .success(try lane("lane-1"))], laneDeletes: [.failure(lost)],
          calls: ["lanes.create id1", "lanes.create id1 now", "lanes.deleteIfUnused lane-1"],
          states: ["failed retry,discard"], discards: true),
      Row(name: "Discard leaves an existing lane alone", existingLane: lane0,
          chatCreates: [.failure(refused)],
          calls: ["chat.create id1 lane-0"],
          states: ["failed retry,discard"], discards: true),
      // A CLI create the machine is still running: Retry must stay blocked
      // and the create id must stay, or the repeat starts a second CLI.
      Row(name: "a CLI create still running keeps its id and blocks Retry", existingLane: lane0, kind: .cli,
          cliStarts: [.failure(stillRunning)],
          calls: ["cli.start id1 lane-0"],
          states: ["failed openLane,discard"]),
    ]
    for row in rows {
      let script = ScriptedPhoneStartMachine()
      script.laneCreates = row.laneCreates
      script.chatCreates = row.chatCreates
      script.cliStarts = row.cliStarts
      script.laneDeletes = row.laneDeletes
      let store = ChatLaunchStore()
      let plan = WorkPhoneLaunchPlan(
        kind: row.kind, displayText: "Fix the login bug", sentText: "Fix the login bug", files: [], issues: [],
        provider: "claude", modelId: "claude-sonnet-5", existingLane: row.existingLane, newLaneName: "fix-login-bug",
        remoteRepo: nil, wakeName: nil, machineName: nil, projectId: "p1", projectRootPath: "/repo", originClientId: nil
      )
      let launchId = WorkPhoneLaunches.shared.begin(plan, machine: script.machine, target: nil, store: store).launchId
      var states: [String] = []
      for round in 0..<row.states.count {
        if round > 0 {
          guard let snapshot = store.snapshot(launchId: launchId), workChatLaunchCardActions(snapshot).contains(.retry),
                let run = WorkPhoneLaunches.shared.run(launchId: launchId)
          else { break }
          await run.run()
        }
        for _ in 0..<500 where store.snapshot(launchId: launchId)?.phase == .running { await Task.yield() }
        states.append(phoneStartState(launchId: launchId, store: store))
      }
      if row.discards {
        XCTAssertTrue(WorkPhoneLaunches.shared.discard(launchId: launchId, store: store), "\(row.name): discard")
        for _ in 0..<500 { await Task.yield() }
      }
      XCTAssertEqual(script.calls, row.calls, "\(row.name): calls")
      XCTAssertEqual(states, row.states, "\(row.name): card")
      WorkPhoneLaunches.shared.removeAll(store: store)
    }
  }

  /// A repeated `lanes.create` or `chat.create` under one command id sends
  /// that id as the request id and the same args (a lane's placeholder
  /// branch comes from the id), so the machine's ledger answers the repeat
  /// with the first call's lane or chat.
  func testRepeatedLaneAndChatCreatesOnTheWire() async throws {
    try await withConnectedService { service in
      try service.applyHelloPayloadForTesting([
        "brain": ["deviceId": "host-1", "deviceName": "Mac Studio"],
        "features": [
          "commandRouting": [
            "actions": ["lanes.create", "chat.create"].map { ["action": $0, "policy": ["viewerAllowed": true]] as [String: Any] },
          ],
        ],
      ])
      let calls = WorkChatStartCalls(sync: service, request: WorkChatStartRequest(
        provider: "claude", modelId: "claude-sonnet-5", reasoning: "", codexFastMode: false, cliFastMode: nil,
        runtimeMode: "full-auto", wire: WorkRuntimeWireFields(), piMetadata: nil, presetId: nil, accountId: nil,
        issues: [], rawText: "Fix the login bug", opener: "Fix the login bug", cliProvider: nil, namingSurface: .workNewChat
      ))
      let target = WorkChatStartTarget(machineKey: nil, projectId: "p1", projectRootPath: "/repo")
      let commandId = "3f2a9c1e-7b4d-4e21-9a6f-0c8d2e5b7a10"
      let creates: [(action: String, answer: [String: Any], id: String, call: @MainActor () async throws -> String)] = [
        ("lanes.create", phoneLaneJSON("lane-1"), "lane-1", { try await calls.createLane(name: "fix-login-bug", target: target, commandId: commandId).id }),
        ("chat.create", phoneChatJSON("chat-1", laneId: "lane-1"), "chat-1", { try await calls.createChat(laneId: "lane-1", target: target, commandId: commandId).sessionId }),
      ]
      for create in creates {
        var sent: [(requestId: String, args: NSDictionary)] = []
        for _ in 0..<2 {
          let served = await serveCommands(service, answers: [create.action: create.answer], create.call)
          XCTAssertEqual(try served.result.get(), create.id, create.action)
          XCTAssertEqual(served.sent.map(\.action), [create.action], "\(create.action): nothing else is sent")
          let first = try XCTUnwrap(served.sent.first)
          sent.append((first.requestId, NSDictionary(dictionary: first.args)))
        }
        XCTAssertEqual(sent.map(\.requestId), [commandId, commandId], "\(create.action): the command id travels as the request id")
        XCTAssertEqual(sent[0].args, sent[1].args, "\(create.action): a repeat sends the same args")
      }
    }
  }

  /// Runs `call` and plays the machine: each command it sends is answered
  /// from `answers` by action as soon as it goes out, and one with no answer
  /// fails at once by name. Paced by yields, never by the clock.
  private func serveCommands<T>(
    _ service: SyncService,
    answers: [String: Any],
    _ call: @escaping @MainActor () async throws -> T
  ) async -> (result: Result<T, Error>, sent: [(action: String, requestId: String, args: [String: Any])]) {
    service.resetOutboundEnvelopeCaptureForTesting()
    let outcome = ServedOutcome<T>()
    let task = Task { @MainActor in
      do { outcome.result = .success(try await call()) } catch { outcome.result = .failure(error) }
    }
    var sent: [(action: String, requestId: String, args: [String: Any])] = []
    for _ in 0..<2_000 where outcome.result == nil {
      await Task.yield()
      for id in service.capturedOutboundRequestIdsForTesting(type: "command") where !sent.contains(where: { $0.requestId == id }) {
        let action = service.capturedCommandForTesting(requestId: id)?.action ?? "?"
        sent.append((action, id, service.capturedCommandArgsForTesting(requestId: id) ?? [:]))
        if let answer = answers[action] {
          service.completeCapturedRequestForTesting(requestId: id, result: answer)
        } else {
          XCTFail("\(action) has no scripted answer")
          service.failCapturedRequestForTesting(requestId: id, error: NSError(domain: "ADETests.unanswered", code: 1))
        }
      }
    }
    guard let result = outcome.result else {
      task.cancel()
      XCTFail("the call never returned; sent \(sent.map(\.action))")
      return (.failure(CancellationError()), sent)
    }
    return (result, sent)
  }

  private func phoneStartState(launchId: String, store: ChatLaunchStore) -> String {
    if let handOver = WorkPhoneLaunches.shared.handOver(launchId: launchId) { return "completed \(handOver.sessionId)" }
    guard let snapshot = store.snapshot(launchId: launchId) else { return "gone" }
    guard snapshot.phase == .failed else { return "\(snapshot.phase)" }
    return "failed " + workChatLaunchCardActions(snapshot).map { "\($0)" }.joined(separator: ",")
  }

  private func phoneLaneJSON(_ id: String) -> [String: Any] {
    [
      "id": id, "name": "fix-login-bug", "laneType": "worktree", "baseRef": "main", "branchRef": "ade/\(id)",
      "worktreePath": "/repo/.ade/worktrees/\(id)", "isEditProtected": false, "tags": [String](), "createdAt": "2026-09-22T10:00:30.000Z",
      "status": ["dirty": false, "ahead": 0, "behind": 0, "remoteBehind": 0, "rebaseInProgress": false],
    ]
  }

  private func phoneChatJSON(_ id: String, laneId: String) -> [String: Any] {
    [
      "sessionId": id, "laneId": laneId, "provider": "claude", "model": "claude-sonnet-5", "status": "idle",
      "startedAt": "2026-09-22T10:00:30.000Z", "lastActivityAt": "2026-09-22T10:00:30.000Z",
    ]
  }

  private func phoneDecoded<T: Decodable>(_ json: [String: Any], as type: T.Type) throws -> T {
    try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: json))
  }

  // MARK: - Helpers

  private func decodeSnapshot(_ json: String) throws -> ChatLaunchSnapshot {
    try JSONDecoder().decode(ChatLaunchSnapshot.self, from: Data(json.utf8))
  }

  private func decodeEnvelope(_ json: String) throws -> ChatLaunchEventEnvelope {
    try JSONDecoder().decode(ChatLaunchEventEnvelope.self, from: Data(json.utf8))
  }

  private func makeRequest() -> ChatLaunchRequest {
    ChatLaunchRequest(
      launchId: "launch-1",
      laneId: "lane-1",
      laneName: "fix-login-bug",
      prompt: "Fix the login bug",
      displayPrompt: nil,
      title: nil,
      chat: ChatLaunchChatConfig(provider: "claude", model: "claude-sonnet-5"),
      projectId: "p1",
      projectRootPath: "/repo",
      originClientId: "phone-1"
    )
  }

  private func stage(
    _ id: ChatLaunchStageId,
    _ status: ChatLaunchStageStatus,
    percent: Double? = nil,
    steps: [LaneEnvInitStep]? = nil
  ) -> ChatLaunchStage {
    ChatLaunchStage(id: id, status: status, percent: percent, steps: steps)
  }

  private func launch(
    kind: ChatLaunchKind = .chat,
    phase: ChatLaunchPhase = .running,
    templateName: String? = nil,
    laneCreated: Bool = false,
    stages: [ChatLaunchStage]
  ) -> ChatLaunchSnapshot {
    ChatLaunchSnapshot(
      launchId: "launch-1",
      kind: kind,
      sessionId: "launch-1",
      laneId: "lane-1",
      laneName: "fix-login",
      templateName: templateName,
      title: "Fix login",
      prompt: ChatLaunchPrompt(text: "Fix the login bug"),
      phase: phase,
      stages: stages,
      laneCreated: laneCreated,
      startedAt: "2026-09-22T10:00:00.000Z",
      updatedAt: "2026-09-22T10:00:01.000Z",
      sequence: 1
    )
  }
}

@MainActor
private final class ServedOutcome<T> {
  var result: Result<T, Error>?
}

/// A machine whose answers a test scripts, one per call, in order; it
/// records each call with the command id the run sent.
@MainActor
private final class ScriptedPhoneStartMachine {
  var laneCreates: [Result<LaneSummary, Error>] = []
  var chatCreates: [Result<AgentChatSessionSummary, Error>] = []
  var cliStarts: [Result<TerminalSessionSummary, Error>] = []
  var laneDeletes: [Result<Bool, Error>] = []
  private(set) var calls: [String] = []
  private var idNames: [String: String] = [:]

  /// `idN`: the Nth distinct command id seen.
  private func named(_ commandId: String) -> String {
    if let name = idNames[commandId] { return name }
    let name = "id\(idNames.count + 1)"
    idNames[commandId] = name
    return name
  }

  private static func next<T>(_ queue: inout [Result<T, Error>], _ call: String) throws -> T {
    guard !queue.isEmpty else {
      throw NSError(domain: "ADETests", code: 1, userInfo: [NSLocalizedDescriptionKey: "unscripted \(call)"])
    }
    return try queue.removeFirst().get()
  }

  var machine: WorkPhoneLaunchMachine {
    WorkPhoneLaunchMachine(
      wake: nil,
      createLane: { run in
        self.calls.append("lanes.create \(self.named(run.laneCommandId))")
        return try Self.next(&self.laneCreates, "lanes.create")
      },
      deleteLane: { _, laneId in self.calls.append("lanes.delete \(laneId)") },
      findLateLane: { run in
        self.calls.append("lanes.create \(self.named(run.laneCommandId)) now")
        return try Self.next(&self.laneCreates, "lanes.create")
      },
      deleteLaneIfUnused: { _, laneId in
        self.calls.append("lanes.deleteIfUnused \(laneId)")
        return try Self.next(&self.laneDeletes, "lanes.deleteIfUnused")
      },
      saveFiles: { _ in [] },
      createChat: { run in
        self.calls.append("chat.create \(self.named(run.agentCommandId)) \(try run.requireLaneId())")
        return try Self.next(&self.chatCreates, "chat.create")
      },
      linkIssues: { _, _ in true },
      send: { _, sessionId in
        self.calls.append("send \(sessionId)")
        return nil
      },
      openerCheck: { _, sessionId in
        self.calls.append("opener.check \(sessionId)")
        return .notDelivered
      },
      openerArrived: { _, _ in },
      startCli: { run in
        self.calls.append("cli.start \(self.named(run.agentCommandId)) \(try run.requireLaneId())")
        return try Self.next(&self.cliStarts, "cli.start")
      },
      holdSession: { _ in nil },
      afterStart: { _ in }
    )
  }
}
