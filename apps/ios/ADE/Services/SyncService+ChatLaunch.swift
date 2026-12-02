import Foundation

// MARK: - Chat launches (instant new-lane chats)
//
// One host command reserves the chat's session id and lane id, returns at once,
// and the host then fetches the base, checks out the worktree, applies the
// default lane template, creates the chat and sends the opening message. The
// phone opens the chat the moment the user hits send (the session id is the
// launch id, so there is no placeholder swap) and renders the live snapshot the
// host pushes as `chat_launch_event`. Contract:
// `apps/desktop/src/shared/types/chatLaunch.ts`.
//
// State: host snapshots and the per-launch local state (retry request,
// in-flight start, deferred messages) live in `chatLaunchStore`; only
// `chatLaunchKnownUnsupported`, which is per connected host, stays on the class.

/// A host that predates chat launches answers `chat.startLaunch` with
/// "Unsupported remote command" (or a typed unsupported code).
func syncChatLaunchErrorIsUnsupportedCommand(_ error: Error) -> Bool {
  let nsError = error as NSError
  if let code = nsError.userInfo["ADEErrorCode"] as? String,
     ["unsupported_action", "unknown_action", "unknown_command", "unsupported_command"].contains(code) {
    return true
  }
  return nsError.localizedDescription.localizedCaseInsensitiveContains("unsupported remote command")
}

/// One project a launch lives in, as `chat.listLaunches` is scoped.
struct ChatLaunchProjectScope: Hashable {
  let projectId: String?
  let rootPath: String?
}

/// Projects other than the active one whose launches need a pull refresh.
/// Pushed `chat_launch_event`s only reach peers of the active project, so a
/// launch started from the Hub into another project would otherwise freeze.
/// Only launches the host accepted and that are still moving (running, or a
/// CLI launch awaiting its client) count: a failed launch waits on a user
/// action, a finished one has nothing left to report. Empty when nothing is
/// pending, so callers never refresh for nothing.
func chatLaunchForeignRefreshScopes(
  _ entries: [ChatLaunchEntry],
  isActiveProject: (_ projectId: String?, _ rootPath: String?) -> Bool
) -> [ChatLaunchProjectScope] {
  var seen = Set<String>()
  var scopes: [ChatLaunchProjectScope] = []
  for entry in entries.sorted(by: { $0.launchId < $1.launchId }) {
    guard entry.hostAccepted,
          entry.snapshot.phase == .running || entry.snapshot.phase == .awaitingClient
    else { continue }
    let projectId = chatLaunchNormalizedScope(entry.projectId)
    let rootPath = syncNormalizedProjectRootScope(entry.projectRootPath)
    // No recorded scope means it arrived for the active project.
    guard projectId != nil || rootPath != nil, !isActiveProject(projectId, rootPath) else { continue }
    let key = projectId.map { "id:\($0)" } ?? "root:\(rootPath ?? "")"
    guard seen.insert(key).inserted else { continue }
    scopes.append(ChatLaunchProjectScope(projectId: projectId, rootPath: rootPath))
  }
  return scopes
}

/// Whether a new chat into an auto-created lane should use the host-owned
/// launch instead of the chained lanes.create → chat.create → chat.send flow.
func syncShouldUseChatLaunch(
  hostAdvertisesStartLaunch: Bool,
  knownUnsupported: Bool,
  canSendLiveRequests: Bool
) -> Bool {
  hostAdvertisesStartLaunch && !knownUnsupported && canSendLiveRequests
}

@MainActor
extension SyncService {
  /// True when a new auto-lane chat can go through `chat.startLaunch`. Older
  /// hosts do not advertise it and keep the chained flow unchanged; offline
  /// launches also take the chained flow, which already knows how to queue.
  var canStartChatLaunch: Bool {
    syncShouldUseChatLaunch(
      hostAdvertisesStartLaunch: supportsRemoteAction("chat.startLaunch"),
      knownUnsupported: chatLaunchKnownUnsupported,
      canSendLiveRequests: canSendLiveRequests()
    )
  }

  /// Launches for the active project, newest first.
  func activeProjectChatLaunches() -> [ChatLaunchEntry] {
    chatLaunchStore.entries(
      projectId: activeProjectId,
      projectRootPath: activeProjectRootPath,
      isActiveProject: true
    )
  }

  func chatLaunches(for project: MobileProjectSummary) -> [ChatLaunchEntry] {
    chatLaunchStore.entries(
      projectId: project.id,
      projectRootPath: project.rootPath,
      isActiveProject: isActiveProject(project)
    )
  }

  func chatLaunchEntry(sessionId: String) -> ChatLaunchEntry? {
    chatLaunchStore.entry(sessionId: sessionId)
  }

  // MARK: Start

  /// Starts a launch without waiting for the host: inserts the optimistic
  /// snapshot, returns it so the caller can open the chat immediately, then
  /// stages attachments and sends `chat.startLaunch` in the background. A
  /// failure lands on the snapshot (phase failed + error) for the card's
  /// Retry / Delete.
  @discardableResult
  func beginChatLaunch(
    _ request: ChatLaunchRequest,
    resolveAttachments: @escaping @MainActor () async throws -> [AgentChatFileRef] = { [] }
  ) -> ChatLaunchSnapshot {
    let snapshot = chatLaunchOptimisticSnapshot(request: request)
    let (createArgs, _) = chatSessionCreateArgs(
      laneId: request.laneId,
      provider: request.chat.provider,
      model: request.chat.model,
      reasoningEffort: request.chat.reasoningEffort,
      codexFastMode: request.chat.codexFastMode,
      sessionProfile: nil,
      piProfileId: request.chat.piProfileId,
      piProviderId: request.chat.piProviderId,
      piModelId: request.chat.piModelId,
      permissionMode: request.chat.permissionMode,
      interactionMode: request.chat.interactionMode,
      claudePermissionMode: request.chat.claudePermissionMode,
      codexApprovalPolicy: request.chat.codexApprovalPolicy,
      codexSandbox: request.chat.codexSandbox,
      codexConfigSource: request.chat.codexConfigSource,
      opencodePermissionMode: request.chat.opencodePermissionMode,
      droidPermissionMode: request.chat.droidPermissionMode,
      musePermissionMode: request.chat.musePermissionMode,
      copilotPermissionMode: request.chat.copilotPermissionMode,
      copilotContextTier: request.chat.copilotContextTier,
      copilotAutoTier: request.chat.copilotAutoTier,
      devinPermissionMode: request.chat.devinPermissionMode,
      cursorModeId: request.chat.cursorModeId,
      cursorConfigValues: nil,
      computerUse: nil,
      requestedCwd: nil,
      presetId: request.chat.presetId,
      instanceId: request.chat.instanceId
    )
    chatLaunchStore.updateLocal(launchId: request.launchId) { state in
      state.request = ChatLaunchLocalRequest(
        request: request,
        createArgs: createArgs,
        resolveAttachments: resolveAttachments,
        resolvedAttachments: nil
      )
      state.cancelledWhileStarting = false
    }
    chatLaunchStore.insertOptimistic(
      snapshot,
      projectId: request.projectId ?? activeProjectId,
      projectRootPath: request.projectRootPath ?? activeProjectRootPath,
      provider: request.chat.provider
    )
    Task { @MainActor [weak self] in
      await self?.sendChatLaunchStart(launchId: request.launchId)
    }
    return snapshot
  }

  private func sendChatLaunchStart(launchId: String) async {
    let state = chatLaunchStore.localState(launchId: launchId)
    guard var local = state.request, !state.startInFlight else { return }
    let scope = chatLaunchScope(launchId: launchId)
    chatLaunchStore.updateLocal(launchId: launchId) { state in
      state.startInFlight = true
      state.startScope = ChatLaunchProjectScope(projectId: scope.projectId, rootPath: scope.rootPath)
    }
    defer {
      chatLaunchStore.updateLocal(launchId: launchId) { state in
        state.startInFlight = false
        state.startScope = nil
      }
    }
    do {
      let attachments: [AgentChatFileRef]
      if let resolved = local.resolvedAttachments {
        attachments = resolved
      } else {
        attachments = try await local.resolveAttachments()
        local.resolvedAttachments = attachments
        chatLaunchStore.updateLocal(launchId: launchId) { $0.request = local }
      }
      if !attachments.isEmpty {
        chatLaunchStore.update(launchId: launchId) { $0.prompt.attachments = attachments }
      }
      if chatLaunchTakeCancelledWhileStarting(launchId: launchId) {
        // Deleted while its attachments resolved: nothing reached the host.
        chatLaunchStore.forgetLocalRequest(launchId: launchId)
        return
      }
      let args = chatLaunchCommandArgs(
        request: local.request,
        createArgs: local.createArgs,
        attachments: attachments
      )
      guard let response = try await chatLaunchCommandWakingCloud(launchId: launchId, projectId: scope.projectId, send: {
        try await self.performCommandRequest(
          action: "chat.startLaunch",
          args: args,
          disconnectOnTimeout: false,
          targetProjectId: scope.projectId,
          targetProjectRootPath: scope.rootPath
        )
      }) else {
        // Deleted while it waited for the computer to wake; the wait already
        // deleted it on the computer if a start landed there.
        _ = chatLaunchTakeCancelledWhileStarting(launchId: launchId)
        chatLaunchStore.forgetLocalRequest(launchId: launchId)
        return
      }
      if let snapshot = decodeChatLaunchSnapshotIfPresent(response) {
        chatLaunchStore.apply(snapshot, projectId: scope.projectId, projectRootPath: scope.rootPath)
      }
      await chatLaunchStartDidReachHost(launchId: launchId)
    } catch {
      await chatLaunchStartDidFail(launchId: launchId, error: error)
    }
  }

  private func chatLaunchStartDidReachHost(launchId: String) async {
    if chatLaunchTakeCancelledWhileStarting(launchId: launchId) {
      // Deleted while the start was on the wire: the host now owns a lane the
      // user already threw away. Delete it there too — in the project the
      // start went to: the entry is gone, so `chatLaunchScope` would fall back
      // to the active project, which may have changed since.
      let scope = chatLaunchStore.localState(launchId: launchId).startScope
        .map { (projectId: $0.projectId, rootPath: $0.rootPath) }
        ?? chatLaunchScope(launchId: launchId)
      _ = try? await performCommandRequest(
        action: "chat.cancelLaunch",
        args: ["launchId": launchId],
        disconnectOnTimeout: false,
        targetProjectId: scope.projectId,
        targetProjectRootPath: scope.rootPath
      )
      chatLaunchStore.remove(launchId: launchId)
      chatLaunchStore.forgetLocalRequest(launchId: launchId)
      return
    }
    // The host's snapshot may not have arrived as a command result (older
    // result shape); a pushed event marks it accepted too. Mark it here so
    // retry/cancel use the host commands from now on.
    if let entry = chatLaunchStore.entry(launchId: launchId), !entry.hostAccepted {
      chatLaunchStore.apply(entry.snapshot)
    }
    await flushDeferredChatLaunchMessages(launchId: launchId)
  }

  /// Send the messages typed before the host accepted the launch, in order.
  /// Each stays visible until the host answers for it. On the first failure
  /// it and everything typed after it go back to the composer with the error
  /// (sending later ones would reorder the conversation).
  private func flushDeferredChatLaunchMessages(launchId: String) async {
    guard !chatLaunchStore.localState(launchId: launchId).flushing else { return }
    chatLaunchStore.updateLocal(launchId: launchId) { $0.flushing = true }
    defer { chatLaunchStore.updateLocal(launchId: launchId) { $0.flushing = false } }
    while let message = chatLaunchStore.localState(launchId: launchId).deferredMessages.first {
      do {
        try await deliverChatLaunchMessage(launchId: launchId, message: message)
      } catch {
        let unsent = [message] + chatLaunchStore.localState(launchId: launchId).deferredMessages
          .filter { $0.id != message.id }
        chatLaunchStore.updateLocal(launchId: launchId) { $0.deferredMessages = [] }
        // Whole messages, attachments included: the pending screen restores
        // text to its composer and keeps attachment-bearing ones as failed
        // bubbles with Retry.
        chatLaunchStore.recordSendFailure(
          launchId: launchId,
          messages: unsent,
          message: chatLaunchSendFailureMessage(error)
        )
        return
      }
    }
  }

  private func chatLaunchStartDidFail(launchId: String, error: Error) async {
    // Deleted while the start was on the wire and no answer came back (a
    // timeout or a dropped connection): the start may still have landed, so
    // cancel it where it was sent (a cancel for a launch the host never saw is
    // a harmless no-op there). Only an answer from the host rules that out.
    if chatLaunchStore.entry(launchId: launchId) == nil {
      if chatLaunchTakeCancelledWhileStarting(launchId: launchId), !isRemoteCommandApplicationError(error) {
        if let scope = chatLaunchStore.localState(launchId: launchId).startScope {
          _ = try? await performCommandRequest(
            action: "chat.cancelLaunch",
            args: ["launchId": launchId],
            disconnectOnTimeout: false,
            targetProjectId: scope.projectId,
            targetProjectRootPath: scope.rootPath
          )
        }
      }
      chatLaunchStore.forgetLocalRequest(launchId: launchId)
      return
    }
    if chatLaunchTakeCancelledWhileStarting(launchId: launchId) {
      chatLaunchStore.updateLocal(launchId: launchId) { $0.request = nil }
      return
    }
    if isSyncRequestTimeoutError(error), let recovered = try? await refreshChatLaunch(launchId: launchId) {
      // The start reached the host; only its answer was lost.
      if recovered.launchId == launchId {
        await chatLaunchStartDidReachHost(launchId: launchId)
        return
      }
    }
    let message: String
    if syncChatLaunchErrorIsUnsupportedCommand(error) {
      chatLaunchKnownUnsupported = true
      message = "This machine's \(Brand.name) can't set up lanes for new chats yet. Delete this and send the message again, or update \(Brand.name) on the machine."
    } else if isSyncRequestTimeoutError(error) || isSyncConnectionRetiredError(error) {
      // No answer came: it timed out, or the link went down under it (a cloud
      // computer that slept). The teardown's words belong to the link, not to
      // this launch.
      message = "The machine didn't answer. Retry to try again."
    } else {
      message = SyncUserFacingError.message(for: error)
    }
    chatLaunchStore.update(launchId: launchId) { snapshot in
      snapshot.phase = .failed
      snapshot.error = message
      snapshot.updatedAt = chatLaunchTimestampFormatter.string(from: Date())
    }
  }

  // MARK: Actions

  /// Retry a failed launch. A launch the host never saw replays
  /// `chat.startLaunch` (idempotent by launch id); otherwise `chat.retryLaunch`.
  func retryChatLaunch(launchId: String) async throws {
    guard let entry = chatLaunchStore.entry(launchId: launchId) else { return }
    if !entry.hostAccepted {
      guard chatLaunchStore.localState(launchId: launchId).request != nil else {
        throw NSError(domain: "ADE", code: 44, userInfo: [NSLocalizedDescriptionKey: "This launch can't be retried from here. Delete it and send the message again."])
      }
      guard !chatLaunchKnownUnsupported else {
        throw NSError(domain: "ADE", code: 44, userInfo: [NSLocalizedDescriptionKey: "Update \(Brand.name) on the machine to set up lanes for new chats."])
      }
      chatLaunchStore.update(launchId: launchId) { snapshot in
        snapshot.phase = .running
        snapshot.error = nil
      }
      await sendChatLaunchStart(launchId: launchId)
      return
    }
    try await sendChatLaunchAction("chat.retryLaunch", launchId: launchId)
  }

  /// Start the agent now: skip the remaining template steps, or "Start anyway"
  /// after an environment failure.
  func startChatLaunchNow(launchId: String) async throws {
    try await sendChatLaunchAction("chat.startLaunchNow", launchId: launchId)
  }

  /// Delete the launch: the host removes the lane (local + remote branch,
  /// worktree) and the chat. A launch the host never saw is dropped locally.
  func cancelChatLaunch(launchId: String) async throws {
    guard let entry = chatLaunchStore.entry(launchId: launchId) else { return }
    if !entry.hostAccepted {
      chatLaunchStore.updateLocal(launchId: launchId) { state in
        if state.startInFlight {
          state.cancelledWhileStarting = true
        } else {
          state.request = nil
        }
        state.deferredMessages = []
      }
      chatLaunchStore.remove(launchId: launchId)
      return
    }
    // A Retry waiting for its computer to wake reads this before it sends
    // again, and deletes the launch where a Retry landed meanwhile: a cancel
    // to a computer still going to sleep is refused, and must not let the
    // Retry it was meant to stop run the turn.
    if chatLaunchStore.localState(launchId: launchId).wakeWaiting {
      chatLaunchStore.updateLocal(launchId: launchId) { $0.cancelledWhileWaking = true }
    }
    do {
      try await sendChatLaunchAction("chat.cancelLaunch", launchId: launchId)
    } catch {
      // The host refuses once the agent started ("This chat already started —
      // delete its lane from the lane menu instead."), or did not answer.
      // Re-read the launch so the screen shows where it really is, then let
      // the caller show the host's message.
      _ = try? await refreshChatLaunch(launchId: launchId)
      throw error
    }
    // The host answers with the cancelled snapshot (or null once the record is
    // gone). Either way this device is done with it.
    chatLaunchStore.update(launchId: launchId) { $0.phase = .cancelled }
    chatLaunchStore.forgetLocalRequest(launchId: launchId)
  }

  /// A message typed while the lane is still being set up. It shows as a
  /// queued bubble at once and stays shown until the host echoes it. Before
  /// the host has the launch it waits and goes out, in order, once it does.
  /// Throws only when the launch is gone. A send the host refuses puts it and
  /// every later message back in the composer via `recordSendFailure`.
  func queueChatLaunchMessage(
    launchId: String,
    text: String,
    displayText: String? = nil,
    attachments: [AgentChatFileRef] = []
  ) async throws {
    guard let entry = chatLaunchStore.entry(launchId: launchId) else {
      throw NSError(domain: "ADE", code: 44, userInfo: [NSLocalizedDescriptionKey: "This chat's lane setup is gone. Send the message from a new chat."])
    }
    let message = ChatLaunchQueuedMessage(
      id: "\(chatLaunchLocalMessageIdPrefix)\(chatLaunchNewId())",
      text: text,
      displayText: displayText,
      attachments: attachments.isEmpty ? nil : attachments,
      createdAt: chatLaunchTimestampFormatter.string(from: Date())
    )
    // Every send goes through the launch's single, ordered send loop. Before
    // the host has the launch (or while its start is still on the wire) the
    // message waits; the start's completion runs the loop.
    chatLaunchStore.updateLocal(launchId: launchId) { $0.deferredMessages.append(message) }
    let local = chatLaunchStore.localState(launchId: launchId)
    guard entry.hostAccepted, !local.startInFlight else { return }
    await flushDeferredChatLaunchMessages(launchId: launchId)
  }

  /// Resend a message the host refused earlier, attachments and all. It goes
  /// back through the ordered send loop; a second refusal records it again.
  func retryFailedChatLaunchMessage(launchId: String, messageId: String) async throws {
    guard let failed = chatLaunchStore.takeFailedSend(launchId: launchId, messageId: messageId) else { return }
    do {
      try await queueChatLaunchMessage(
        launchId: launchId,
        text: failed.text,
        displayText: failed.displayText,
        attachments: failed.attachments ?? []
      )
    } catch {
      chatLaunchStore.recordSendFailure(
        launchId: launchId,
        messages: [failed],
        message: chatLaunchSendFailureMessage(error)
      )
      throw error
    }
  }

  /// Send one queued message, keeping it on the launch as in flight until the
  /// host answers; the host's snapshot then carries its own copy.
  private func deliverChatLaunchMessage(launchId: String, message: ChatLaunchQueuedMessage) async throws {
    chatLaunchStore.updateLocal(launchId: launchId) { state in
      state.deferredMessages.removeAll { $0.id == message.id }
      if !state.inFlightMessages.contains(where: { $0.id == message.id }) {
        state.inFlightMessages.append(message)
      }
    }
    defer {
      chatLaunchStore.updateLocal(launchId: launchId) { state in
        state.inFlightMessages.removeAll { $0.id == message.id }
      }
    }
    try await sendChatLaunchQueuedMessage(launchId: launchId, message: message)
  }

  private func sendChatLaunchQueuedMessage(launchId: String, message: ChatLaunchQueuedMessage) async throws {
    var args: [String: Any] = ["launchId": launchId, "text": message.text]
    if let displayText = message.displayText, !displayText.isEmpty {
      args["displayText"] = displayText
    }
    if let attachments = message.attachments, !attachments.isEmpty {
      args["attachments"] = chatAttachmentArgs(attachments)
    }
    let scope = chatLaunchScope(launchId: launchId)
    let response = try await performCommandRequest(
      action: "chat.queueLaunchMessage",
      args: args,
      disconnectOnTimeout: false,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.rootPath
    )
    if let snapshot = decodeChatLaunchSnapshotIfPresent(response) {
      chatLaunchStore.apply(snapshot, projectId: scope.projectId, projectRootPath: scope.rootPath)
    }
  }

  /// One-shot `chat.getLaunch`. Returns nil when the host no longer knows the
  /// launch (and drops the local copy of a launch it had accepted).
  @discardableResult
  func refreshChatLaunch(launchId: String) async throws -> ChatLaunchSnapshot? {
    guard supportsRemoteAction("chat.getLaunch") else { return chatLaunchStore.snapshot(launchId: launchId) }
    let scope = chatLaunchScope(launchId: launchId)
    let response = try await performCommandRequest(
      action: "chat.getLaunch",
      args: ["launchId": launchId],
      disconnectOnTimeout: false,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.rootPath
    )
    guard let snapshot = decodeChatLaunchSnapshotIfPresent(response) else {
      if chatLaunchStore.entry(launchId: launchId)?.hostAccepted == true {
        chatLaunchStore.remove(launchId: launchId)
      }
      return nil
    }
    chatLaunchStore.apply(snapshot, projectId: scope.projectId, projectRootPath: scope.rootPath)
    return chatLaunchStore.snapshot(launchId: launchId)
  }

  /// Hydrate the active project's launches once per connection (project
  /// switches reconnect, so this also covers them), then pull the other
  /// projects that hold moving launches. After this, pushed
  /// `chat_launch_event`s keep the active project current.
  func hydrateChatLaunchesIfSupported() {
    chatLaunchStore.setActiveProjectHydrated(false)
    guard supportsRemoteAction("chat.listLaunches"), canSendLiveRequests() else {
      // Nothing to wait for: this host has no launches to list.
      chatLaunchStore.setActiveProjectHydrated(!supportsRemoteAction("chat.listLaunches"))
      return
    }
    let projectId = activeProjectId
    let rootPath = activeProjectRootPath
    Task { @MainActor [weak self] in
      guard let self else { return }
      guard let response = try? await self.performCommandRequest(
        action: "chat.listLaunches",
        args: [:],
        disconnectOnTimeout: false
      ) else { return }
      // A project switch during the request would file these under the wrong
      // project; the switch's own connection hydrates the new one.
      guard self.activeProjectId == projectId else { return }
      let snapshots = ((try? self.decode(response, as: [ChatLaunchLossy<ChatLaunchSnapshot>].self)) ?? [])
        .compactMap(\.value)
      self.chatLaunchStore.replaceProject(projectId: projectId, projectRootPath: rootPath, with: snapshots)
      self.chatLaunchStore.setActiveProjectHydrated(true)
      self.flushAcceptedChatLaunchMessages()
      await self.refreshForeignProjectChatLaunches()
    }
  }

  /// Projects other than the active one with launches still setting up.
  func foreignChatLaunchRefreshScopes() -> [ChatLaunchProjectScope] {
    chatLaunchForeignRefreshScopes(Array(chatLaunchStore.entries.values)) { [self] projectId, rootPath in
      isActiveProject(id: projectId ?? "", rootPath: rootPath)
    }
  }

  /// Pull `chat.listLaunches` for each non-active project that holds a moving
  /// launch (pushes only cover the active project). A no-op when none does.
  /// Called on connect, on foreground, and on a bounded tick while the Hub is
  /// on screen.
  func refreshForeignProjectChatLaunches() async {
    let scopes = foreignChatLaunchRefreshScopes()
    guard !scopes.isEmpty, supportsRemoteAction("chat.listLaunches"), canSendLiveRequests() else { return }
    for scope in scopes {
      guard let response = try? await performCommandRequest(
        action: "chat.listLaunches",
        args: [:],
        disconnectOnTimeout: false,
        targetProjectId: scope.projectId,
        targetProjectRootPath: scope.rootPath
      ) else { continue }
      let snapshots = ((try? decode(response, as: [ChatLaunchLossy<ChatLaunchSnapshot>].self)) ?? [])
        .compactMap(\.value)
      chatLaunchStore.replaceProject(projectId: scope.projectId, projectRootPath: scope.rootPath, with: snapshots)
    }
    flushAcceptedChatLaunchMessages()
  }

  /// Send any messages still waiting on launches the host now knows about.
  /// A start that failed or timed out locally can still have reached the host;
  /// its later snapshot (a push or a list) is what reveals that, so every path
  /// that applies host snapshots runs this. The send loop's guard makes a
  /// repeat call harmless.
  func flushAcceptedChatLaunchMessages() {
    for (launchId, entry) in chatLaunchStore.entries where entry.hostAccepted {
      let local = chatLaunchStore.localState(launchId: launchId)
      guard !local.deferredMessages.isEmpty, !local.startInFlight, !local.flushing else { continue }
      Task { await self.flushDeferredChatLaunchMessages(launchId: launchId) }
    }
  }

  func applyChatLaunchEventEnvelope(_ envelope: ChatLaunchEventEnvelope) {
    switch envelope.event {
    case .launchUpdated(let snapshot):
      // The host names the launch's project; older hosts do not, and then the
      // push can only be for the active project.
      let hostScoped = envelope.projectId != nil || envelope.projectRootPath != nil
      chatLaunchStore.apply(
        snapshot,
        projectId: hostScoped ? envelope.projectId : activeProjectId,
        projectRootPath: hostScoped ? envelope.projectRootPath : activeProjectRootPath,
        scopeFromHost: hostScoped
      )
      if isChatLaunchTerminal(snapshot.phase) {
        chatLaunchStore.forgetLocalRequest(
          launchId: snapshot.launchId,
          keepMessages: snapshot.phase == .completed
        )
      }
      flushAcceptedChatLaunchMessages()
    case .launchRemoved(let launchId):
      chatLaunchStore.remove(launchId: launchId)
      chatLaunchStore.forgetLocalRequest(launchId: launchId)
    case nil:
      break
    }
  }

  // MARK: Helpers

  /// Reads and clears the "deleted while starting" mark.
  private func chatLaunchTakeCancelledWhileStarting(launchId: String) -> Bool {
    guard chatLaunchStore.localState(launchId: launchId).cancelledWhileStarting else { return false }
    chatLaunchStore.updateLocal(launchId: launchId) { $0.cancelledWhileStarting = false }
    return true
  }

  private func sendChatLaunchAction(_ action: String, launchId: String) async throws {
    try requireInvokableRemoteAction(action)
    let scope = chatLaunchScope(launchId: launchId)
    let send = {
      try await self.performCommandRequest(
        action: action,
        args: ["launchId": launchId],
        disconnectOnTimeout: false,
        targetProjectId: scope.projectId,
        targetProjectRootPath: scope.rootPath
      )
    }
    // Only a Retry starts work again; the other launch actions keep the
    // computer's sentence.
    let response: Any? = action == "chat.retryLaunch"
      ? try await chatLaunchCommandWakingCloud(launchId: launchId, projectId: scope.projectId, send: send)
      : try await send()
    // Deleted while a Retry waited for the computer to wake: nothing to apply.
    guard let response else { return }
    if let snapshot = decodeChatLaunchSnapshotIfPresent(response) {
      chatLaunchStore.apply(snapshot, projectId: scope.projectId, projectRootPath: scope.rootPath)
    }
  }

  /// How long a launch waits for an ADE Cloud computer that refused it while
  /// going to sleep, and how often it asks. The desktop's limit for the
  /// freeze (`CLOUD_FREEZE_CALL_WAIT_MS`): a Linux wake ends in seconds, while
  /// a Mac's stop saves its drive first. A Mac then needs a new session and
  /// its start (`cloudMacWakeConnectTimeout`) on top.
  static let cloudLaunchWakeWait: TimeInterval = 300
  static let cloudMacLaunchWakeWait: TimeInterval = cloudLaunchWakeWait + 6 * 60
  static let cloudLaunchWakeRetryNanoseconds: UInt64 = 4_000_000_000

  /// Sends a launch command; if its ADE Cloud computer refuses it because it
  /// is going to sleep, or its link drops (a computer in its sleep freeze
  /// pauses its relay link, so no coded refusal arrives), wakes the computer
  /// through the account and sends the same command again
  /// every few seconds until it is taken, for up to `cloudLaunchWakeWait`.
  /// The launch is not marked failed while it waits
  /// (`syncLaunchCommandAfterCloudWake`). Other errors go to the caller as
  /// before. Nil when the launch was deleted during the wait.
  private func chatLaunchCommandWakingCloud(
    launchId: String,
    projectId: String?,
    send: @escaping () async throws -> Any
  ) async throws -> Any? {
    do {
      return try await send()
    } catch where syncLaunchWaitsForCloudWake(error) {
      let fleetKey = syncFleetParseMarkedProjectId(projectId)?.machineKey ?? focusedMachineKey
      guard let fleetKey, isCloudFleetKey(fleetKey),
            let accountKey = cloudAccountMachineKey(fleetKey: fleetKey)
      else { throw error }
      let name = cloudServerInstance(fleetKey: fleetKey)?.name
      // A Delete during the wait marks the launch; the wait reads the mark
      // right before each send and right after one lands.
      chatLaunchStore.updateLocal(launchId: launchId) {
        $0.wakeWaiting = true
        $0.wakingName = name ?? "the \(Brand.cloudName) computer"
      }
      defer {
        chatLaunchStore.updateLocal(launchId: launchId) { state in
          state.wakeWaiting = false
          state.wakingName = nil
          state.cancelledWhileWaking = false
        }
      }
      let scope = chatLaunchScope(launchId: launchId)
      return try await syncLaunchCommandAfterCloudWake(
        refusal: error,
        deadline: Date().addingTimeInterval(cloudComputerIsMac(fleetKey: fleetKey) ? Self.cloudMacLaunchWakeWait : Self.cloudLaunchWakeWait),
        wake: {
          // Through the account server, not the computer itself (it refuses
          // work now). While its sleep is still on the way the server lists it
          // awake and sends nothing; once it sleeps, the next ask starts it. The
          // server never starts one that is already coming up, so asking again
          // each round costs one list read, not a second start.
          guard case .failed(let message) = await self.wakeCloudMachineThroughServer(
            machineKey: accountKey,
            name: name ?? "the \(Brand.cloudName) computer"
          ) else {
            // Listed awake or coming up: a freeze that ended keeps no link of
            // its own coming back on the backoff, so the round tries it now.
            await self.retryCloudLinkDuringFreeze(fleetKey: fleetKey, accountMachineKey: accountKey)
            return nil
          }
          // A Mac still saving its drive refuses a start until that ends: it
          // is on its way, so keep waiting (the wake just re-read the list).
          return self.cloudServerInstance(fleetKey: fleetKey)?.macStopping == true ? nil : message
        },
        pause: { try? await Task.sleep(nanoseconds: Self.cloudLaunchWakeRetryNanoseconds) },
        cancelled: {
          self.chatLaunchStore.entry(launchId: launchId) == nil
            || self.chatLaunchStore.localState(launchId: launchId).cancelledWhileWaking
        },
        send: send,
        cancelWhereItLanded: {
          // The computer that woke may hold the launch now: delete it there,
          // in the project the command went to (a start's entry is gone).
          let target = self.chatLaunchStore.localState(launchId: launchId).startScope
            .map { (projectId: $0.projectId, rootPath: $0.rootPath) } ?? scope
          let cancelled = (try? await self.performCommandRequest(
            action: "chat.cancelLaunch",
            args: ["launchId": launchId],
            disconnectOnTimeout: false,
            targetProjectId: target.projectId,
            targetProjectRootPath: target.rootPath
          )) != nil
          if cancelled, self.chatLaunchStore.entry(launchId: launchId) != nil {
            self.chatLaunchStore.update(launchId: launchId) { $0.phase = .cancelled }
          }
        },
        // Never the sleeping sentence ("Send again in a moment") once the wait
        // is over: say it is not awake yet and that Retry (same launch id)
        // works. The desktop's words.
        notAwakeMessage: "\(name ?? "The \(Brand.cloudName) computer") went to sleep before this launch could start, and it is not awake yet. Nothing was started. Retry once it is awake."
      )
    }
  }

  /// Project scope for a launch's commands: the project it was started in
  /// (the Hub can launch into a project other than the active one).
  private func chatLaunchScope(launchId: String) -> (projectId: String?, rootPath: String?) {
    let entry = chatLaunchStore.entry(launchId: launchId)
    return (entry?.projectId ?? activeProjectId, entry?.projectRootPath ?? activeProjectRootPath)
  }

  private func chatLaunchSendFailureMessage(_ error: Error) -> String {
    let reason = isSyncRequestTimeoutError(error)
      ? "The machine didn't answer."
      : SyncUserFacingError.message(for: error)
    return "Couldn't send — \(reason)"
  }

  private func decodeChatLaunchSnapshotIfPresent(_ response: Any) -> ChatLaunchSnapshot? {
    guard response is [String: Any] else { return nil }
    return try? decode(response, as: ChatLaunchSnapshot.self)
  }
}

/// While a launch waits for its ADE Cloud computer to wake: the computer still
/// going to sleep, the link down (asleep, waking, the brain starting), or no
/// answer yet. Anything else is a real answer and ends the wait.
func syncLaunchWaitsForCloudWake(_ error: Error) -> Bool {
  let nsError = error as NSError
  return isSyncCloudSleepRefusal(error)
    || isSyncHostUnavailableError(error)
    || isSyncRequestTimeoutError(error)
    || isSyncConnectionRetiredError(error)
    || (nsError.domain == "ADE" && nsError.code == 14)
}

/// The wait of a launch command its ADE Cloud computer refused while going to
/// sleep: wake it, pause, send the same command again (same launch id, so a
/// repeat never makes a second chat or lane), until it is taken or `deadline`
/// passes. Never marks the launch failed while it waits.
///
/// A Delete during the wait wins. It is read right before each send (nothing
/// goes out after it), and right after a send lands (the computer that just
/// woke made the chat the person deleted, so `cancelWhereItLanded` deletes it
/// there). A Delete after a send that got no answer may have landed too, so it
/// is cancelled the same way. Returns nil once deleted.
@MainActor
func syncLaunchCommandAfterCloudWake(
  refusal: Error,
  deadline: Date,
  now: () -> Date = Date.init,
  wake: () async -> String?,
  pause: () async -> Void,
  cancelled: () -> Bool,
  send: () async throws -> Any,
  cancelWhereItLanded: () async -> Void,
  notAwakeMessage: String
) async throws -> Any? {
  var lastError = refusal
  while now() < deadline {
    if let failure = await wake() {
      throw NSError(domain: "ADE", code: 46, userInfo: [NSLocalizedDescriptionKey: failure])
    }
    await pause()
    if cancelled() {
      if !isRemoteCommandApplicationError(lastError) { await cancelWhereItLanded() }
      return nil
    }
    do {
      let response = try await send()
      if cancelled() {
        await cancelWhereItLanded()
        return nil
      }
      return response
    } catch where syncLaunchWaitsForCloudWake(error) {
      lastError = error
    }
  }
  if cancelled() {
    if !isRemoteCommandApplicationError(lastError) { await cancelWhereItLanded() }
    return nil
  }
  throw NSError(domain: "ADE", code: 46, userInfo: [NSLocalizedDescriptionKey: notAwakeMessage])
}
