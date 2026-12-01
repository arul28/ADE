import SwiftUI
import UIKit
import AVKit

/// A plan approval the host accepted without naming the chat it started.
///
/// Presenting that as success would answer the card and leave the person with
/// no chat to look at, so it is refused like any other failed action.
enum WorkPlanHandoffError: LocalizedError {
  case noChatStarted

  var errorDescription: String? {
    "The computer did not confirm the new implementation chat. The plan is still here, so you can implement it in this chat."
  }
}

func workFilteredQuestionAnswersForSubmit(
  _ answers: [String: AgentChatInputAnswerValue]
) -> [String: AgentChatInputAnswerValue] {
  answers.reduce(into: [:]) { acc, pair in
    switch pair.value {
    case .string(let raw):
      if !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        acc[pair.key] = .string(raw)
      }
    case .strings(let values):
      let filtered = values.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      if !filtered.isEmpty { acc[pair.key] = .strings(filtered) }
    }
  }
}

extension WorkSessionDestinationView {
  @MainActor
  func sendMessage(
    _ text: String,
    attachments inputAttachments: [WorkChatInputAttachment] = [],
    deliveryMode: WorkActiveSendMode = .queue,
    compactFirst: Bool? = nil
  ) async -> Bool {
    var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    // `/side` is ADE's, not the provider's: it opens (or writes to) this
    // chat's side chat and never reaches the main chat. Inside the side chat
    // itself the command just means "send this here".
    if let side = workParseSideSlashCommand(text) {
      if isSideChatSurface {
        guard !side.prompt.isEmpty else { return true }
        text = side.prompt
      } else {
        guard inputAttachments.isEmpty else {
          errorMessage = "A side chat takes text only. Remove the attachments, or send them to this chat."
          return false
        }
        return await openSideChatFromComposer(prompt: side.prompt)
      }
    }
    let useSteer = shouldSteerActiveTurn
    guard !sending || useSteer else { return false }
    // Pending thread comments marked for the next send ride this message. A
    // manual `/compact` is a command, not a reply, so it never takes them.
    let includeThreadComments = !workChatIsManualCompactCommand(text)
      && workThreadCommentsHaveSendable(sendableThreadComments)
    // With comments to carry, an empty field is a real send: the host builds
    // the message from the comments alone.
    guard !text.isEmpty || includeThreadComments else { return false }
    guard canSendChatMessages else { return false }
    if workChatBlocksManualCompactSend(
      text: text,
      shouldSteer: useSteer,
      turnHintActive: liveTurnActiveHint == true
    ) {
      errorMessage = "Wait for this turn to finish before compacting."
      return false
    }

    // The echo goes up before the upload, not after it. Saving attachments is a
    // per-image round-trip to the host; waiting for it left the tap with no
    // visible result for seconds. Placeholder refs render the composer's own
    // downscaled image with an uploading state, then get swapped for the real
    // host paths before anything is sent.
    let pendingUploadRefs = WorkPendingUploadPreviewStore.shared.register(
      workChatInputReadyAttachments(inputAttachments)
    )
    // Desktop parity: the chosen active-turn mode rides the steer itself, so a
    // host that can honor it dispatches in one round-trip and the message never
    // enters the staged queue. Resolved before the send, not after it, so the
    // "turn is already active" resend below carries the same mode — that is
    // where a Send-now tap used to be silently downgraded to a staged message.
    let atomicDispatchMode = workChatAtomicSteerDispatchMode(
      deliveryMode: deliveryMode,
      dispatchModes: manualSteerDispatchModes
    )
    let willStage = sendWillQueueChatMessage || (useSteer && atomicDispatchMode == nil)
    let initialDeliveryState = willStage ? "queued" : "sending"
    let echo = WorkLocalEchoMessage(
      text: text,
      timestamp: workDateFormatter.string(from: Date()),
      deliveryState: initialDeliveryState,
      attachments: pendingUploadRefs.isEmpty ? nil : pendingUploadRefs
    )
    let echoId = echo.id
    // A comments-only send has no typed text, so its echo would have no dedupe
    // key and could never be retired by the host's row. Skip it; the host's
    // own row (with the comment card) arrives instead. A send with typed text
    // keeps its echo: the dedupe key ignores the leading review block.
    let showsEcho = !text.isEmpty || !pendingUploadRefs.isEmpty
    if showsEcho {
      localEchoMessages.append(echo)
    }
    // The staged-steer chip needs some words even when the user typed none.
    let pendingSteerText = text.isEmpty ? "Your comments" : text
    // Before the first await: the echo rides this turn's overlays, so the
    // bubble is in the frame that follows the tap.
    syncThreadOverlays()
    sending = true

    // A model picked during a turn goes to the chat now, before the message
    // that starts the next turn, as the desktop's Send does. A message sent
    // into a running turn leaves it held.
    if !useSteer, !(await writeHeldModelPickBeforeSend()) {
      sending = false
      WorkPendingUploadPreviewStore.shared.release(pendingUploadRefs)
      localEchoMessages.removeAll { $0.id == echoId }
      return false
    }

    let attachmentRefs: [AgentChatFileRef]
    // A chat on a sleeping ADE Cloud computer: its files go to the account
    // with the held message (the computer has no live link to upload to).
    var cloudFiles: [CloudQueuedFile] = []
    let sendsThroughCloudAccount = !useSteer && syncService.chatSendsThroughCloudAccount(sessionId: sessionId)
    do {
      if sendsThroughCloudAccount {
        attachmentRefs = []
        cloudFiles = try workChatCloudQueuedFiles(inputAttachments)
      } else {
        attachmentRefs = try await workChatSaveInputAttachments(
          inputAttachments,
          syncService: syncService,
          chatSessionId: sessionId
        )
      }
    } catch {
      sending = false
      WorkPendingUploadPreviewStore.shared.release(pendingUploadRefs)
      localEchoMessages.removeAll { $0.id == echoId }
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
    // Swap placeholders for host paths before the send: the echo's dedupe key
    // (text + attachment refs) has to match the transcript row that comes back,
    // or reconciliation would leave a duplicate bubble behind.
    updateLocalEchoAttachments(echoId: echoId, attachments: attachmentRefs.isEmpty ? nil : attachmentRefs)
    // Promote rather than release: the swap replaces the chip, and dropping the
    // in-memory image here would flash the generic placeholder while the fresh
    // chip fetched the copy we just uploaded.
    WorkPendingUploadPreviewStore.shared.promote(pendingUploadRefs, to: attachmentRefs)

    defer { sending = false }
    do {
      let delivery: SyncChatMessageDelivery
      if useSteer {
        do {
          delivery = try await syncService.steerChatSession(
            sessionId: sessionId,
            text: text,
            attachments: attachmentRefs.isEmpty ? nil : attachmentRefs,
            dispatchMode: atomicDispatchMode,
            includeThreadComments: includeThreadComments
          )
        } catch where workChatErrorIndicatesUnsupportedDispatchMode(error) {
          // An older host rejects a mode this client offers. On a normal chat,
          // omit the mode so the message stages instead of failing the send.
          // On the CTO surface queue is not offered: omitting the mode would
          // auto-route to interrupt, cancelling the running agent for a tap
          // that said Send during turn. Fail instead and keep the draft.
          if workChatShouldStageAfterUnsupportedDispatchMode(liveRedirectOnly: liveRedirectOnlySends) {
            updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
            delivery = try await syncService.steerChatSession(
              sessionId: sessionId,
              text: text,
              attachments: attachmentRefs.isEmpty ? nil : attachmentRefs,
              dispatchMode: nil,
              includeThreadComments: includeThreadComments
            )
          } else {
            ADEHaptics.error()
            localEchoMessages.removeAll { $0.id == echoId }
            WorkPendingUploadPreviewStore.shared.release(pendingUploadRefs)
            errorMessage = "This computer’s \(Brand.name) cannot send during the turn. Update it, or pick Interrupt & continue."
            return false
          }
        }
      } else {
        do {
          let carriedPick = sendsThroughCloudAccount ? heldModelPick(for: sessionId) : nil
          delivery = try await syncService.sendChatMessage(
            sessionId: sessionId,
            text: text,
            attachments: attachmentRefs.isEmpty ? nil : attachmentRefs,
            includeThreadComments: includeThreadComments,
            compactFirst: compactFirst,
            cloudFiles: cloudFiles,
            cloudPicks: carriedPick.map { cloudPicksForSend($0) },
            clientSendId: echoId
          )
          // The queue (or the woken computer) took the picks with the message.
          if let carriedPick, heldModelPick == carriedPick { heldModelPick = nil }
        } catch is CloudChatFilesNeedLiveLink {
          // A sleeping ADE Cloud chat with files whose computer runs an older
          // ADE with no queue: it was just woken. Upload the files over its
          // live link and send.
          let liveRefs = try await workChatSaveInputAttachments(
            inputAttachments,
            syncService: syncService,
            chatSessionId: sessionId
          )
          updateLocalEchoAttachments(echoId: echoId, attachments: liveRefs.isEmpty ? nil : liveRefs)
          do {
            delivery = try await syncService.sendChatMessage(
              sessionId: sessionId,
              text: text,
              attachments: liveRefs.isEmpty ? nil : liveRefs,
              includeThreadComments: includeThreadComments,
              compactFirst: compactFirst,
              clientSendId: echoId
            )
          } catch where workChatErrorIndicatesActiveTurn(error) {
            // The woken computer is mid-turn: steer, as below.
            if atomicDispatchMode == nil {
              updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
            }
            delivery = try await syncService.steerChatSession(
              sessionId: sessionId,
              text: text,
              attachments: liveRefs.isEmpty ? nil : liveRefs,
              dispatchMode: atomicDispatchMode,
              includeThreadComments: includeThreadComments
            )
          }
        } catch where workChatErrorIndicatesActiveTurn(error) {
          if workChatIsManualCompactCommand(text) {
            ADEHaptics.error()
            localEchoMessages.removeAll { $0.id == echoId }
            WorkPendingUploadPreviewStore.shared.release(pendingUploadRefs)
            errorMessage = "Wait for this turn to finish before compacting."
            return false
          }
          // The row said idle but the runtime is busy. Resend as a steer — with
          // the mode attached, so an atomic send stays an atomic send and the
          // echo keeps its "sending" state instead of flashing "queued".
          if atomicDispatchMode == nil {
            updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
          }
          delivery = try await syncService.steerChatSession(
            sessionId: sessionId,
            text: text,
            attachments: attachmentRefs.isEmpty ? nil : attachmentRefs,
            dispatchMode: atomicDispatchMode,
            includeThreadComments: includeThreadComments
          )
        }
      }
      switch delivery {
      case .queued(let steerId):
        // Two hosts land here. An old one predates `dispatchMode` on
        // `chat.steer` (it shipped later than `chat.dispatchSteer`, which is
        // what the capability gate checks). A current one staged the row on
        // purpose because the live run refused an inline steer. The two-step
        // promotion is right for the first and harmless for the second, but only
        // the host can say whether it landed — so read the result rather than
        // assuming a non-throwing call delivered.
        if let steerId, let atomicDispatchMode {
          do {
            let dispatched = try await syncService.dispatchChatSteer(
              sessionId: sessionId,
              steerId: steerId,
              mode: atomicDispatchMode
            )
            if !dispatched {
              // Still staged on the host. Keep the queued echo and the chip so
              // the message stays visible until the turn boundary sends it.
              updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
              upsertOptimisticPendingSteer(
                id: steerId,
                text: pendingSteerText,
                timestamp: echo.timestamp,
                attachments: attachmentRefs.isEmpty ? nil : attachmentRefs
              )
              schedulePostSendReconciliation(reconcileLocalEchoes: false)
              // The send succeeded — the message is staged, not failed — so the
              // shared tail's cleanup has to run here too. Returning without it
              // leaves a stale error banner over a send that worked.
              openingDeliveryWarning = nil
              errorMessage = nil
              noteAdProofSent(echoId)
              return true
            }
          } catch {
            // Staging already succeeded on the host. Keep the single queued
            // message and clear the composer instead of restoring a duplicate
            // draft when the requested immediate dispatch fails.
            ADEHaptics.error()
            updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
            upsertOptimisticPendingSteer(
              id: steerId,
              text: pendingSteerText,
              timestamp: echo.timestamp,
              attachments: attachmentRefs.isEmpty ? nil : attachmentRefs
            )
            schedulePostSendReconciliation(reconcileLocalEchoes: false)
            errorMessage = "Couldn’t send immediately. The message is still queued."
            noteAdProofSent(echoId)
            return true
          }
          updateLocalEchoDeliveryState(echoId: echoId, deliveryState: nil)
          schedulePostSendReconciliation()
          break
        }
        updateLocalEchoDeliveryState(echoId: echoId, deliveryState: "queued")
        if let steerId {
          upsertOptimisticPendingSteer(
            id: steerId,
            text: pendingSteerText,
            timestamp: echo.timestamp,
            attachments: attachmentRefs.isEmpty ? nil : attachmentRefs
          )
        }
      case .sent:
        updateLocalEchoDeliveryState(echoId: echoId, deliveryState: nil)
        schedulePostSendReconciliation()
      case .dropped:
        // The steer queue is full; the host dropped the message (and emitted its
        // own transcript notice). Pull the optimistic echo so it doesn't linger
        // as if delivered, and return false so the composer restores the text
        // for a resend — matching desktop.
        ADEHaptics.error()
        localEchoMessages.removeAll { $0.id == echoId }
        errorMessage = "Message not sent — the queue is full. Wait for the current turn to finish, then resend."
        return false
      case .heldByServer:
        // ADE Cloud holds it until the chat's computer is up. The thread
        // draws the held message itself (`cloudHeldThread`), as a normal
        // sent message with the working line: one copy, so no echo as well.
        localEchoMessages.removeAll { $0.id == echoId }
      }
      openingDeliveryWarning = nil
      errorMessage = nil
      noteAdProofSent(echoId)
      return true
    } catch {
      ADEHaptics.error()
      localEchoMessages.removeAll { echo in
        echo.id == echoId
      }
      errorMessage = error.localizedDescription
      return false
    }
  }

  /// The chat's deleted ADE Cloud computer was replaced, and the new one
  /// joined the account holding this chat: route reads and sends to it and
  /// read its copy, in place. Waits for a send in flight to settle (the
  /// `sending` change runs it again).
  @MainActor
  func followMovedCloudChat() async {
    guard !sending, chatDestinationVisible else { return }
    // Its computer was deleted while this screen showed: the saved copy, as
    // after a restart (the deleted line, and a send that continues the chat).
    if let deleted = syncService.cloudDeletedChatContext(sessionId: sessionId, fleetKey: sessionCloudMachineKey, from: chatContext) {
      followedCloudChat = deleted
      registerChatCommandScope()
      rebindThreadModelIfNeeded()
    }
    guard let moved = syncService.cloudMovedChatContext(sessionId: sessionId, from: chatContext) else { return }
    followedCloudChat = moved
    registerChatCommandScope()
    syncService.retainChatEventSubscription(sessionId: sessionId)
    rebindThreadModelIfNeeded()
    _ = try? await syncService.subscribeToChatEvents(sessionId: sessionId, requestSnapshot: true)
  }

  /// Pricing v3: a person sent this message from the chat's composer, so the
  /// chat's DAEX Cloud computer (or the cloud iPhone it holds) is in use. The
  /// computer is this chat's own machine, never the tab's (`sessionCloudMachineKey`).
  /// Only the composer calls it: never a CLI session, an automation or an outside agent.
  func noteAdProofSent(_ messageId: String) {
    let instanceId = personalChat ? nil : syncService.cloudServerInstance(fleetKey: sessionCloudMachineKey)?.id
    cloudNoteMessageSent(instanceId: instanceId, sessionId: sessionId, messageId: messageId)
  }

  /// Runs the post-send refresh cascade (transcript → artifacts → summary →
  /// session) behind the composer instead of in front of it.
  ///
  /// The host has already accepted the message at this point; holding `sending`
  /// through four serial round-trips kept the spinner up and the composer gated
  /// for the whole cascade. Chained onto the previous post-send refresh so two
  /// quick sends can't interleave two transcript loads.
  @MainActor
  func schedulePostSendReconciliation(reconcileLocalEchoes: Bool = true) {
    let previous = postSendRefreshTask
    postSendRefreshTask = Task { @MainActor in
      await previous?.value
      guard !Task.isCancelled else { return }
      await refreshChatStateAfterAction(forceRemote: true)
      guard !Task.isCancelled else { return }
      if reconcileLocalEchoes {
        reconcileLocalEchoMessages()
      }
    }
  }

  @MainActor
  func interruptSession(mode: AgentChatStopMode = .stopAndClear) async {
    do {
      try await syncService.interruptChatSession(sessionId: sessionId, mode: mode)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func restoreCancelledQueue(recoveryId: String) async {
    do {
      let result = try await syncService.restoreCancelledChatQueue(
        sessionId: sessionId,
        recoveryId: recoveryId
      )
      guard result.restored else {
        errorMessage = "The cancelled queue can no longer be restored."
        return
      }
      ADEHaptics.success()
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = "Couldn’t restore the cancelled queue. \(error.localizedDescription)"
    }
  }

  /// Don't continue (`enabled: false`) and Try again / Turn on (`enabled: true`)
  /// are the same host call — `chat.updateSession { autoContinueAtUsageLimit }`.
  /// Re-enabling clears a `paused` streak host-side and arms once more.
  @MainActor
  func setUsageLimitAutoContinue(_ enabled: Bool) async {
    do {
      // Only an opt-out has a pending row to cancel; re-enabling asks the host
      // to arm a fresh one, so cancelling here would race its own replacement.
      if !enabled,
         let schedule = WorkUsageLimitOptOut.pendingSchedule(composerChatSummary?.scheduledWork),
         syncService.canInvokeChatRemoteAction("chat.cancelScheduledWork", sessionId: sessionId) {
        _ = try? await syncService.cancelScheduledWork(sessionId: sessionId, scheduleId: schedule.id)
      }
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        autoContinueAtUsageLimit: enabled
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// Resume now — send the continue prompt immediately instead of waiting for
  /// the scheduled fire.
  ///
  /// Host support is not re-checked here. The sheet's only caller already nils
  /// the button out when the host predates `chat.resumeUsageLimitNow`, so an
  /// unsupported host has nothing to tap. Viewer devices and offline hosts fall
  /// through to `SyncService.resumeUsageLimitNow`, whose
  /// `requireInvokableRemoteAction` gate names the actual cause — telling a
  /// viewer to update the host would be a lie.
  @MainActor
  func resumeUsageLimitNow() async {
    do {
      let result = try await syncService.resumeUsageLimitNow(sessionId: sessionId)
      // A refusal answers normally with `ok: false` — the host declined to send
      // because there is nothing live to resume, or a resume is already in
      // flight. Nothing was sent, so this must not read as a success: show the
      // host's sentence verbatim (the desktop popover shows the same one) and
      // keep the failure haptic. Still refresh, because the refusal itself
      // means this client's view of the limit is stale.
      if let refusal = result.refusalMessage {
        ADEHaptics.error()
        await refreshChatStateAfterAction(forceRemote: true)
        errorMessage = refusal
        return
      }
      ADEHaptics.success()
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// Continue the interrupted task on another signed-in account. The original
  /// thread stays parked; the host starts a new chat.
  @MainActor
  func continueUsageLimitOnAlternate() async {
    do {
      let result = try await syncService.continueUsageLimitOnAlternate(sessionId: sessionId)
      if let refusal = result.refusalMessage {
        ADEHaptics.error()
        await refreshChatStateAfterAction(forceRemote: true)
        errorMessage = refusal
        return
      }
      ADEHaptics.success()
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// The machine this chat lives on: a roster machine for a chat on another
  /// machine, else the focused one.
  var chatMachineKey: String {
    syncService.routedRemoteMachineChat(sessionId)?.machineKey ?? syncService.focusedMachineKey ?? "focused"
  }

  /// The sign-in card may run here: a same-machine quick look at another
  /// project's chat stays read-only until it activates, like its composer.
  var providerSignInAllowed: Bool {
    !(isCrossProject && !isRemoteMachineChat)
  }

  /// The chat machine's connection, where a signed-out agent signs in again;
  /// nil for a chat on a machine the phone has no connection to, which must
  /// never sign in this one instead.
  var providerSignInHost: ProviderAccountsHost? {
    let remote = syncService.remoteChatConnection(for: sessionId)
    if remote == nil && syncService.isRemoteMachineChat(sessionId: sessionId) { return nil }
    return remote ?? syncService
  }

  /// The chat's own machine is an ADE Cloud computer (its key, never the
  /// tab's machine unless the chat lives there).
  var providerSignInIsAdeCloud: Bool {
    syncService.isCloudFleetKey(sessionCloudMachineKey)
  }

  /// Where the chat reads the account's sign-ins: the chat machine's live
  /// connection, then the machine the phone drives. Account-wide, so either
  /// answers the same; a read only uses a connection that is already up, so
  /// it never wakes a cloud computer.
  var adeCloudSignInReadHosts: [ProviderAccountsHost] {
    guard providerSignInIsAdeCloud else { return [] }
    var hosts: [ProviderAccountsHost] = []
    if let remote = syncService.remoteChatConnection(for: sessionId) { hosts.append(remote) }
    hosts.append(syncService)
    return hosts
  }

  /// The chat's machine, by name, for the sign-in card.
  var providerSignInMachineName: String {
    if let remote = syncService.remoteChatConnection(for: sessionId) { return remote.hostName ?? "its computer" }
    // Another machine's chat with no connection to it: never this one's name.
    if syncService.isRemoteMachineChat(sessionId: sessionId) { return "its computer" }
    return syncService.hostName ?? "this computer"
  }

  /// Reads the chat machine's accounts for the account row, or nil when the
  /// provider has one identity per machine or the machine cannot list them.
  func chatAccountRegistryLoader(provider: String) -> (@MainActor () async throws -> WorkChatAccountRegistry)? {
    let remote = syncService.remoteChatConnection(for: sessionId)
    // A chat on a machine with no connection must not read this machine's accounts.
    if remote == nil && syncService.isRemoteMachineChat(sessionId: sessionId) { return nil }
    let host: ProviderAccountsHost = remote ?? syncService
    guard let accountProvider = ProviderAccountProvider(rawValue: provider), host.supportsProviderAccounts else { return nil }
    return {
      let client = ProviderAccountsClient(host: host)
      let accounts = try await client.list(accountProvider)
      // Room left beside each account is a nicety; the list stands without it.
      let quota = try? await client.quotaSnapshot(refresh: false)
      return WorkChatAccountRegistry(accounts: accounts, quota: quota)
    }
  }

  /// The account row's switch, when this device may move the chat.
  var chatAccountSwitchAction: (@MainActor (String) async -> String?)? {
    // A same-machine quick look at another project's chat stays read-only
    // until it activates, like its composer.
    if isCrossProject && !isRemoteMachineChat { return nil }
    guard syncService.canInvokeChatRemoteAction("chat.switchAccount", sessionId: sessionId) else { return nil }
    return { instanceId in await switchChatAccount(to: instanceId) }
  }

  /// Move this chat to another signed-in account on its machine. Returns the
  /// sentence the account row shows when the chat did not move.
  @MainActor
  func switchChatAccount(to instanceId: String) async -> String? {
    do {
      let result = try await syncService.switchChatAccount(sessionId: sessionId, instanceId: instanceId)
      await refreshChatStateAfterAction(forceRemote: true)
      if let refusal = result.refusalMessage {
        ADEHaptics.error()
        return refusal
      }
      ADEHaptics.success()
      return nil
    } catch {
      ADEHaptics.error()
      return error.localizedDescription
    }
  }

  /// Records a GitHub issue the composer's Issue context menu picked on this
  /// chat, through the same lane link the desktop composer writes.
  @MainActor
  func attachGitHubIssueToChat(_ issue: GitHubIssueRow, repo: GitHubRepoRefDTO) async {
    guard let payload = WorkLaunchIssue
      .github(issue, owner: repo.owner, repo: repo.name)
      .githubIssuePayload else { return }
    do {
      try await syncService.attachGitHubIssueToChat(chatSessionId: sessionId, issues: [payload])
      await refreshChatStateAfterAction(forceRemote: true)
      ADEHaptics.success()
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func stopChatTask(taskId: String) async {
    do {
      try await syncService.stopChatTask(sessionId: sessionId, taskId: taskId)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func recoverCodexTurn(sessionId targetSessionId: String, turnId: String, action: String) async throws -> String {
    let result = try await syncService.recoverCodexTurn(
      sessionId: targetSessionId,
      turnId: turnId,
      action: action
    )
    await refreshChatStateAfterAction(forceRemote: true)
    errorMessage = nil
    return workTurnRecoveryFeedback(status: result.status)
  }

  /// The CTO thread's reaction send, while the chat takes one: the CTO chat,
  /// not archived, on a machine that knows `chat.reactToMessage`. Asked of and
  /// sent to the chat's own machine (`SyncService.reactToMessage`).
  var assistantReactionAction: (@MainActor (_ targetKey: String, _ emoji: String) async throws -> Void)? {
    guard let summary = composerChatSummary,
          summary.identityKey == "cto",
          summary.archivedAt == nil,
          syncService.supportsChatRemoteAction("chat.reactToMessage", sessionId: sessionId) else { return nil }
    let sessionId = sessionId
    let syncService = syncService
    return { targetKey, emoji in
      _ = try await syncService.reactToMessage(sessionId: sessionId, targetKey: targetKey, emoji: emoji)
    }
  }

  @MainActor
  func runUnprocessedMessage(_ message: WorkChatMessage) async throws {
    guard liveTurnActiveHint != true && !shouldSteerActiveTurn else {
      throw NSError(
        domain: "ADE",
        code: 28,
        userInfo: [NSLocalizedDescriptionKey: "A turn is already active. Wait for it to finish, then run this message."]
      )
    }
    guard !sending else {
      throw NSError(
        domain: "ADE",
        code: 27,
        userInfo: [NSLocalizedDescriptionKey: "Another message is already being sent."]
      )
    }
    let steerId = message.steerId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !steerId.isEmpty else {
      throw NSError(
        domain: "ADE",
        code: 25,
        userInfo: [NSLocalizedDescriptionKey: "This message is missing its durable delivery identifier."]
      )
    }
    sending = true
    defer { sending = false }
    _ = try await syncService.resolveUnprocessedMessage(
      sessionId: sessionId,
      steerId: steerId,
      action: "run_next"
    )
    await refreshChatStateAfterAction(forceRemote: true)
    errorMessage = nil
  }

  @MainActor
  func editUnprocessedMessage(_ message: WorkChatMessage) async throws {
    let text = message.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      throw NSError(
        domain: "ADE",
        code: 26,
        userInfo: [NSLocalizedDescriptionKey: "This message has no editable text."]
      )
    }
    composerDraftRestore = WorkChatComposerDraftRestore(
      text: text,
      replacesExistingDraft: true
    )
    errorMessage = nil
  }

  @MainActor
  func dismissUnprocessedMessage(_ message: WorkChatMessage) async throws {
    let steerId = message.steerId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !steerId.isEmpty else {
      throw NSError(
        domain: "ADE",
        code: 25,
        userInfo: [NSLocalizedDescriptionKey: "This message is missing its durable delivery identifier."]
      )
    }
    _ = try await syncService.resolveUnprocessedMessage(
      sessionId: sessionId,
      steerId: steerId,
      action: "dismiss"
    )
    await refreshChatStateAfterAction(forceRemote: true)
    errorMessage = nil
  }

  @MainActor
  func approveRequest(itemId: String, decision: AgentChatApprovalDecision, responseText: String? = nil) async {
    do {
      let responseValue = responseText?.trimmingCharacters(in: .whitespacesAndNewlines)
      try await syncService.approveChatSession(
        sessionId: sessionId,
        itemId: itemId,
        decision: decision,
        responseText: responseValue?.isEmpty == true ? nil : responseValue
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// "Implement in a new chat": approve the plan and let the host start a chat
  /// of its own for it, then open that chat. The planning chat keeps the plan
  /// and its whole conversation, so this is a fork of the work, not a move.
  ///
  /// A host that answers without a chat id is not a success — the plan was not
  /// implemented anywhere the person can see — so it is reported rather than
  /// leaving the card optimistically answered.
  @MainActor
  func implementPlanInNewChat(itemId: String) async {
    do {
      let result = try await syncService.respondToChatInput(
        sessionId: sessionId,
        itemId: itemId,
        decision: .accept,
        planAction: "new_chat"
      )
      guard let implementationSessionId = result.implementationSessionId?
        .trimmingCharacters(in: .whitespacesAndNewlines),
        !implementationSessionId.isEmpty
      else {
        throw WorkPlanHandoffError.noChatStarted
      }
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      // The handoff stands — the chat exists and holds the plan — but the open
      // is the person's to see: if they left the planning screen while the call
      // ran, do not push the implementation chat over whatever they moved to.
      guard chatDestinationVisible else { return }
      syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(
        sessionId: implementationSessionId,
        laneId: (session ?? initialSession)?.laneId
      )
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func cancelSteer(_ steerId: String) async {
    do {
      try await syncService.cancelChatSteer(sessionId: sessionId, steerId: steerId)
      optimisticPendingSteers.removeAll { $0.id == steerId }
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func moveSteer(_ steerId: String, toIndex: Int) async {
    do {
      try await syncService.moveChatSteer(sessionId: sessionId, steerId: steerId, toIndex: toIndex)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func editSteer(_ steerId: String, _ text: String) async {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    do {
      try await syncService.editChatSteer(sessionId: sessionId, steerId: steerId, text: trimmed)
      if let index = optimisticPendingSteers.firstIndex(where: { $0.id == steerId }) {
        optimisticPendingSteers[index] = WorkPendingSteerModel(
          id: steerId,
          text: trimmed,
          attachments: optimisticPendingSteers[index].attachments,
          turnId: optimisticPendingSteers[index].turnId,
          timestamp: workDateFormatter.string(from: Date())
        )
      }
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func dispatchSteerInline(_ steerId: String) async {
    await dispatchSteer(steerId, mode: "inline")
  }

  @MainActor
  func dispatchSteerInterrupt(_ steerId: String) async {
    await dispatchSteer(steerId, mode: "interrupt")
  }

  /// Promote a staged row into the live turn.
  ///
  /// The chip is cleared only when the host reports it actually dispatched. Both
  /// modes can answer `dispatchedAt: null` without throwing — an inline steer the
  /// run refuses, or a promotion whose row already left the queue — and clearing
  /// the chip there makes the message vanish from view before it is sent.
  @MainActor
  private func dispatchSteer(_ steerId: String, mode: String) async {
    do {
      let dispatched = try await syncService.dispatchChatSteer(
        sessionId: sessionId,
        steerId: steerId,
        mode: mode
      )
      if dispatched { optimisticPendingSteers.removeAll { $0.id == steerId } }
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// A model pick waits on the phone while a turn runs, as on the desktop
  /// (`AgentChatPane`'s `turnActive` guard): on most providers the machine
  /// restarts the chat's runtime on a model change, which stops the turn. A
  /// chat stopped at a usage limit takes the pick at once, since the switch is
  /// what sends its held queue on.
  var holdsModelPicks: Bool {
    // A resting cloud chat holds every pick for its next send, which carries
    // them: a pick never wakes the computer on its own.
    if picksRideCloudSend { return true }
    let turnRuns = shouldSteerActiveTurn || liveTurnActiveHint == true
    guard turnRuns else { return false }
    return composerChatSummary.map { workUsageLimitResumeModel(for: $0) == nil } ?? true
  }

  /// The chat runs on a resting cloud computer: its next send goes to the
  /// account's queue, which carries the held picks.
  var picksRideCloudSend: Bool {
    !personalChat && syncService.chatSendsThroughCloudAccount(sessionId: sessionId)
  }

  /// The held pick of this chat; nil when there is none (or it was another chat's).
  func heldModelPick(for sessionId: String) -> WorkHeldModelPick? {
    heldModelPick?.sessionId == sessionId ? heldModelPick : nil
  }

  /// The held pick as a queued message carries it. The provider is the held
  /// model's own: the one the picker named at the pick, else DAEX Cloud's
  /// list, else the model id, so the computer waits on that provider's
  /// sign-in; with no new model, the chat's own.
  func cloudPicksForSend(_ pick: WorkHeldModelPick) -> CloudChatPicks {
    let current = composerChatSummary?.provider
    let provider = pick.modelId.flatMap { modelId in
      nonEmptyTrimmed(
        pick.provider
          ?? AccountCloudLaunchStore.shared.catalog?.providers.first { $0.models.contains { $0.id == modelId } }?.provider
          ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: current ?? "")
      )
    } ?? current
    return CloudChatPicks(
      provider: provider,
      modelId: pick.modelId,
      reasoningEffort: pick.reasoningEffort,
      fastMode: pick.fastMode
    )
  }

  /// Writes the held pick before a send that starts a turn, to the chat's
  /// own machine like every chat update. Answers false when the machine
  /// refused it: the pick stays held and the message is not sent.
  @MainActor
  func writeHeldModelPickBeforeSend() async -> Bool {
    guard let pick = heldModelPick(for: sessionId) else { return true }
    // The account's queue carries it with the message (`cloudPicksForSend`).
    if picksRideCloudSend { return true }
    let summary = composerChatSummary
    let modelChanged = pick.modelId.map { !workModelIdsEquivalent($0, summary?.modelId ?? summary?.model) } ?? false
    let effortChanged = pick.reasoningEffort.map { $0 != (summary?.reasoningEffort ?? "") } ?? false
    let fastChanged = pick.fastMode.map { $0 != summary?.effectiveFastMode } ?? false
    guard modelChanged || effortChanged || fastChanged else {
      heldModelPick = nil
      return true
    }
    do {
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        modelId: modelChanged ? pick.modelId : nil,
        reasoningEffort: effortChanged ? pick.reasoningEffort : nil,
        codexFastMode: fastChanged ? pick.fastMode : nil
      )
      if heldModelPick == pick { heldModelPick = nil }
      return true
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  /// True when the chat now runs on the model, or holds it for the next send.
  @MainActor
  @discardableResult
  func selectModel(_ modelId: String, provider pickedProvider: String? = nil) async -> Bool {
    let pickedProvider = pickedProvider.flatMap { nonEmptyTrimmed($0) }
    if holdsModelPicks {
      let current = composerChatSummary.map { $0.modelId ?? $0.model }
      if workModelIdsEquivalent(modelId, current) {
        // Back to the model the chat runs on: no model waits any more. A
        // resting cloud chat keeps a level or Fast picked on its own.
        if picksRideCloudSend, var pick = heldModelPick(for: sessionId), pick.reasoningEffort != nil || pick.fastMode != nil {
          pick.modelId = nil
          pick.provider = nil
          heldModelPick = pick
        } else {
          heldModelPick = nil
        }
      } else {
        heldModelPick = WorkHeldModelPick(sessionId: sessionId, modelId: modelId, provider: pickedProvider)
      }
      errorMessage = nil
      if let summary = chatSummary {
        WorkComposerPreferences.save(
          provider: pickedProvider ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: summary.provider),
          modelId: modelId,
          runtimeMode: workInitialRuntimeMode(summary),
          reasoningEffort: summary.reasoningEffort ?? "",
          codexFastMode: summary.effectiveFastMode
        )
      }
      ADEHaptics.light()
      return true
    }
    // A pick made while no turn runs replaces any held one.
    heldModelPick = nil
    do {
      _ = try await syncService.updateChatSession(sessionId: sessionId, modelId: modelId)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      // Persist as the app-wide "last used" model so the next New Chat opens on
      // it. The inline picker is cross-provider (a Claude chat can pick e.g. a
      // Codex model), so re-derive the provider from the picked model rather
      // than persisting the chat's old provider — otherwise restore would seed a
      // mismatched provider/model pair the New Chat init does not reconcile.
      // Keep the independent composer settings when the model changes provider.
      if let summary = chatSummary {
        let resolvedProvider = pickedProvider ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: summary.provider)
        WorkComposerPreferences.save(
          provider: resolvedProvider,
          modelId: modelId,
          runtimeMode: workInitialRuntimeMode(summary),
          reasoningEffort: summary.reasoningEffort ?? "",
          codexFastMode: summary.effectiveFastMode
        )
      }
      ADEHaptics.light()
      return true
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  @MainActor
  func takeOverSubagent() async {
    do {
      let updated = try await syncService.updateChatSession(sessionId: sessionId, spawnKind: "peer")
      applySpawnKindSessionUpdate(updated, spawnKind: updated.spawnKind ?? .peer)
      errorMessage = nil
      ADEHaptics.light()
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func keepReportingSubagent() async {
    do {
      let updated = try await syncService.updateChatSession(
        sessionId: sessionId,
        subagentTakeoverPromptShown: true
      )
      applySpawnKindSessionUpdate(updated)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func applySpawnKindSessionUpdate(
    _ updated: AgentChatSession,
    spawnKind: AgentChatSpawnKind? = nil
  ) {
    let shownAtFallback = ISO8601DateFormatter().string(from: Date())
    guard let summary = workApplyingSpawnKindUpdate(
      current: chatSummary,
      fallback: lastKnownChatSummary ?? initialChatSummary,
      spawnKind: spawnKind ?? updated.spawnKind,
      subagentTakeoverPromptShownAt: updated.subagentTakeoverPromptShownAt,
      shownAtFallback: shownAtFallback
    ) else { return }
    chatSummary = summary
    lastKnownChatSummary = summary
    syncService.cacheChatSummary(summary)
  }

  @MainActor
  func selectReasoningEffort(_ effort: String) async {
    let trimmed = effort.trimmingCharacters(in: .whitespacesAndNewlines)
    // A level for a held model waits with it: it belongs to that model, and
    // the chat still runs the old one.
    if var pick = heldModelPick(for: sessionId) {
      pick.reasoningEffort = trimmed
      heldModelPick = pick
      ADEHaptics.light()
      return
    }
    // A resting cloud chat: the level waits for the next send, which carries it.
    if picksRideCloudSend {
      heldModelPick = WorkHeldModelPick(sessionId: sessionId, modelId: nil, reasoningEffort: trimmed)
      ADEHaptics.light()
      return
    }
    do {
      _ = try await syncService.updateChatSession(sessionId: sessionId, reasoningEffort: trimmed)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      // Mirror into the app-wide "last used" selection so the next New Chat
      // restores it. Persisting from here (not only from selectModel) covers a
      // combined model+effort inline change, where selectModel ran first with the
      // prior effort and would otherwise leave the stored effort stale.
      if let summary = chatSummary {
        WorkComposerPreferences.save(
          provider: summary.provider,
          modelId: summary.modelId ?? summary.model,
          runtimeMode: workInitialRuntimeMode(summary),
          reasoningEffort: trimmed,
          codexFastMode: summary.effectiveFastMode
        )
      }
      ADEHaptics.light()
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  /// Applies a Copilot context tier and Auto profile to this chat. The runtime
  /// answers a profile change as pending until the next message; the chat state
  /// refresh shows that through `copilotAutoTierPending`.
  func selectCopilotTiers(_ contextTier: String, _ autoTier: String?) async -> Bool {
    do {
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        copilotContextTier: contextTier,
        copilotAutoTier: autoTier
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      ADEHaptics.light()
      return true
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  func selectCodexFastMode(_ enabled: Bool) async -> Bool {
    // Fast for a held model waits with it, as the level does.
    if var pick = heldModelPick(for: sessionId) {
      pick.fastMode = enabled
      heldModelPick = pick
      ADEHaptics.light()
      return true
    }
    // A resting cloud chat: Fast waits for the next send, which carries it.
    if picksRideCloudSend {
      heldModelPick = WorkHeldModelPick(sessionId: sessionId, modelId: nil, fastMode: enabled)
      ADEHaptics.light()
      return true
    }
    do {
      _ = try await syncService.updateChatSession(sessionId: sessionId, codexFastMode: enabled)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      // Mirror the fast-mode change into the app-wide "last used" selection (the
      // model / effort are unchanged by a fast-mode toggle) so a combined inline
      // change persists the final fast-mode value rather than selectModel's stale one.
      if let summary = chatSummary {
        WorkComposerPreferences.save(
          provider: summary.provider,
          modelId: summary.modelId ?? summary.model,
          runtimeMode: workInitialRuntimeMode(summary),
          reasoningEffort: summary.reasoningEffort ?? "",
          codexFastMode: enabled
        )
      }
      ADEHaptics.light()
      return true
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  @MainActor
  func selectRuntimeMode(_ modeId: String) async -> Bool {
    guard let summary = chatSummary else { return false }
    let wire = workRuntimeWireFields(provider: summary.provider, mode: modeId)
    guard wire.permissionMode != nil
      || wire.interactionMode != nil
      || wire.claudePermissionMode != nil
      || wire.codexApprovalPolicy != nil
      || wire.codexSandbox != nil
      || wire.codexConfigSource != nil
      || wire.opencodePermissionMode != nil
      || wire.droidPermissionMode != nil
      || wire.musePermissionMode != nil
      || wire.copilotPermissionMode != nil
      || wire.devinPermissionMode != nil
      || wire.copilotContextTier != nil
      || wire.copilotAutoTier != nil
      || wire.cursorModeId != nil
    else { return false }

    do {
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        permissionMode: wire.permissionMode,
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
        cursorModeId: wire.cursorModeId
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
      // Persist as the app-wide "last used" access mode so the next New Chat
      // opens on it (the model / sub-settings are unchanged by a mode change).
      WorkComposerPreferences.save(
        provider: summary.provider,
        modelId: summary.modelId ?? summary.model,
        runtimeMode: modeId,
        reasoningEffort: summary.reasoningEffort ?? "",
        codexFastMode: summary.effectiveFastMode
      )
      ADEHaptics.light()
      return true
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }

  @MainActor
  func submitQuestionAnswers(
    itemId: String,
    answers: [String: AgentChatInputAnswerValue],
    responseText: String?
  ) async {
    do {
      let responseValue = responseText?.trimmingCharacters(in: .whitespacesAndNewlines)
      let filtered = workFilteredQuestionAnswersForSubmit(answers)
      try await syncService.respondToChatInput(
        sessionId: sessionId,
        itemId: itemId,
        decision: .accept,
        answers: filtered.isEmpty ? nil : filtered,
        responseText: (responseValue?.isEmpty ?? true) ? nil : responseValue
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func respondToQuestion(
    itemId: String,
    questionId: String,
    answer: AgentChatInputAnswerValue?,
    responseText: String?
  ) async {
    do {
      let responseValue = responseText?.trimmingCharacters(in: .whitespacesAndNewlines)
      let answers: [String: AgentChatInputAnswerValue]? = {
        guard let answer else { return nil }
        let filtered = workFilteredQuestionAnswersForSubmit([questionId: answer])
        return filtered.isEmpty ? nil : filtered
      }()
      try await syncService.respondToChatInput(
        sessionId: sessionId,
        itemId: itemId,
        decision: .accept,
        answers: answers,
        responseText: responseValue?.isEmpty == true ? nil : responseValue
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func declineQuestion(itemId: String) async {
    do {
      try await syncService.respondToChatInput(
        sessionId: sessionId,
        itemId: itemId,
        decision: .decline,
        answers: nil,
        responseText: nil
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// Throw a dismissible question away. Distinct from `declineQuestion`
  /// because it is a different host command with a different refusal — a card
  /// the provider is still waiting on comes back as an error the user sees.
  @MainActor
  func dismissPendingQuestion(itemId: String) async {
    do {
      try await syncService.dismissChatPendingInput(sessionId: sessionId, itemId: itemId)
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func respondToPermission(itemId: String, decision: AgentChatApprovalDecision) async {
    do {
      try await syncService.respondToChatInput(
        sessionId: sessionId,
        itemId: itemId,
        decision: decision,
        answers: nil,
        responseText: nil
      )
      await refreshChatStateAfterAction(forceRemote: true)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// Loads one artifact's preview. A stored video larger than
  /// `workArtifactEagerVideoMaxBytes` is only sized on `.preview` (rows and
  /// cards show a play placeholder) and downloads on `.play`.
  @MainActor
  func loadArtifactContent(_ artifact: ComputerUseArtifactSummary, _ intent: WorkArtifactLoadIntent) async {
    switch artifactContent[artifact.id] {
    case .none: break
    case .videoOnDemand where intent == .play: break
    case .error where intent == .retry: break
    default: return
    }
    guard !artifactContentLoadsInFlight.contains(artifact.id) else { return }
    let scope = artifactLoadScope
    artifactContentLoadsInFlight.insert(artifact.id)
    defer {
      // A load that outlived its chat leaves the next chat's bookkeeping alone.
      if scope.isActive { artifactContentLoadsInFlight.remove(artifact.id) }
    }
    func publish(_ content: WorkLoadedArtifactContent) {
      guard scope.isActive else {
        workRemoveLoadedArtifactTempFile(content)
        return
      }
      setArtifactContent(content, for: artifact.id)
    }

    let cacheKey = "work-artifact::\(artifact.id)::\(artifact.uri)"
    let isVideo = workArtifactIsVideo(artifact)

    if !isVideo, let cached = ADEImageCache.shared.cachedData(for: cacheKey),
       let cachedImage = workDecodedProofImage(cached) {
      publish(.image(cachedImage))
      return
    }

    if let directURL = URL(string: artifact.uri), directURL.scheme?.hasPrefix("http") == true {
      if isVideo {
        publish(.remoteURL(directURL))
      } else if let image = try? await ADEImageCache.shared.loadRemoteImage(from: directURL, cacheKey: cacheKey) {
        publish(.image(image))
      } else {
        publish(.error("The machine returned an unreadable image preview."))
      }
      return
    }

    let videoURL = workArtifactVideoTempURL(
      artifactId: artifact.id,
      fileExtension: fileExtension(for: artifact.mimeType, fallback: "mp4")
    )

    if isVideo {
      // Pulled in slices: a long recording is larger than the whole-file read
      // allows. A host on an older build does not know the slice read, so that
      // one case falls through to the whole-file read below, which the host
      // caps at 8 MiB.
      do {
        if intent == .preview {
          let size = try await syncService.artifactSize(artifactId: artifact.id, uri: artifact.uri)
          if workArtifactVideoWaitsForPlay(intent: intent, sizeBytes: size) {
            publish(.videoOnDemand(sizeBytes: size))
            return
          }
        }
        try await syncService.downloadArtifact(
          artifactId: artifact.id,
          uri: artifact.uri,
          to: videoURL,
          shouldContinue: { scope.isActive }
        )
        publish(.video(videoURL))
        return
      } catch {
        switch workArtifactVideoLoadFailure(error) {
        case .retryLater:
          return
        case .useWholeFileRead:
          break
        case .show:
          publish(.error(artifactLoadErrorMessage(error)))
          return
        }
      }
    }

    do {
      let blob = try await syncService.readArtifact(artifactId: artifact.id, uri: artifact.uri)
      let data: Data?
      if blob.isBinary {
        data = Data(base64Encoded: blob.content)
      } else {
        data = blob.content.data(using: .utf8)
      }

      guard let data else {
        publish(.error("The machine returned an artifact payload that could not be decoded."))
        return
      }

      if isVideo {
        try data.write(to: videoURL, options: .atomic)
        publish(.video(videoURL))
      } else if let image = workDecodedProofImage(data) {
        ADEImageCache.shared.store(data, for: cacheKey)
        publish(.image(image))
      } else {
        publish(.text(blob.content))
      }
    } catch is CancellationError {
      return
    } catch where workArtifactIsImage(artifact) && workArtifactHostRefusedWholeFileRead(error) {
      do {
        publish(.image(try await loadLargeProofImage(artifact, cacheKey: cacheKey, scope: scope)))
      } catch is CancellationError {
        return
      } catch {
        publish(.error(artifactLoadErrorMessage(error)))
      }
    } catch {
      publish(.error(artifactLoadErrorMessage(error)))
    }
  }

  /// A picture larger than the host's whole-file read (8 MiB; a Retina
  /// screenshot can be more) is pulled in slices the way a video is. A host
  /// too old for slices answers that it does not know the read, which shows.
  @MainActor
  private func loadLargeProofImage(
    _ artifact: ComputerUseArtifactSummary,
    cacheKey: String,
    scope: WorkArtifactLoadScope
  ) async throws -> UIImage {
    let file = FileManager.default.temporaryDirectory
      .appendingPathComponent("ade-proof-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: file) }
    try await syncService.downloadArtifact(
      artifactId: artifact.id,
      uri: artifact.uri,
      to: file,
      shouldContinue: { scope.isActive }
    )
    let data = try Data(contentsOf: file)
    guard let image = workDecodedProofImage(data) else {
      throw NSError(domain: "ADE", code: 8, userInfo: [NSLocalizedDescriptionKey: "The machine returned an unreadable image preview."])
    }
    ADEImageCache.shared.store(data, for: cacheKey)
    return image
  }

  private func artifactLoadErrorMessage(_ error: Error) -> String {
    let raw = error.localizedDescription
    if raw.contains("must resolve within")
      || raw.contains("Remote artifact URLs are not supported")
      || raw.contains("file URL is invalid") {
      return "Preview isn't available on this device."
    }
    // Older hosts send only the message text for these.
    if workArtifactHostRefusedWholeFileRead(error) {
      return "This recording is too large for the machine's \(Brand.name) version. Update \(Brand.name) there to play it."
    }
    let nsError = error as NSError
    if nsError.domain == "ADE", nsError.code == SyncService.fileRequestOfflineErrorCode {
      return "The machine that holds this proof is offline."
    }
    return "Preview unavailable."
  }

  @MainActor
  func openFileReference(_ path: String) async {
    guard !personalChat else {
      errorMessage = "Files are not attached to projectless chats."
      return
    }
    guard !isRemoteMachineChat else {
      // The Files tab shows the focused machine only.
      let machine = syncService.chatMachineName(sessionId: sessionId) ?? "that machine"
      errorMessage = "Open \(machine)'s projects from the Hub to browse its files."
      return
    }
    guard let session else { return }

    do {
      let workspaces = try await syncService.listWorkspaces()
      guard let workspace = workFilesWorkspace(for: session.laneId, in: workspaces) else {
        errorMessage = "This lane does not have a matching Files workspace on this phone yet. Refresh Files and try again."
        return
      }

      let relativePath = normalizeWorkFileReference(
        path,
        workspaceRoot: workspace.rootPath,
        requestedCwd: chatSummary?.requestedCwd
      )
      guard !relativePath.isEmpty else {
        errorMessage = "\(Brand.name) could not resolve that file path into the current workspace."
        return
      }

      // Agents write a bare filename far more often than a full path, and the
      // purely textual normalisation above assumes any such name sits at the
      // workspace root. Ask the file index what it really is first.
      //
      // Only for a bare name. A reference that already carries a directory is
      // either found (same path back) or missing (opened anyway, just below),
      // so probing it would buy nothing and cost a sync round trip on the most
      // common tap of all — the full paths on tool-result file chips.
      let probe = workIndexNormalizedPath(relativePath).contains("/")
        ? WorkFileReferenceProbe.file(relativePath)
        : await probeWorkFileReference(workspaceId: workspace.id, path: relativePath)
      switch probe {
      case .file(let resolvedPath):
        syncService.requestedFilesNavigation = FilesNavigationRequest(
          workspaceId: workspace.id,
          laneId: session.laneId,
          relativePath: resolvedPath
        )
      case .directory(let resolvedPath):
        syncService.requestedFilesNavigation = FilesNavigationRequest(
          workspaceId: workspace.id,
          laneId: session.laneId,
          relativePath: resolvedPath,
          pathKind: .directory
        )
      case .ambiguous(let name):
        syncService.requestedFilesNavigation = FilesNavigationRequest(
          workspaceId: workspace.id,
          laneId: session.laneId,
          relativePath: nil,
          searchQuery: name
        )
      case .missing:
        // The index is stale by design — it skips ignored files and is only
        // refreshed by a watcher — so a reference that already carries a
        // directory is still worth opening; a real read error says more than a
        // guess. Only a bare name is a miss the index can speak to.
        if relativePath.contains("/") {
          syncService.requestedFilesNavigation = FilesNavigationRequest(
            workspaceId: workspace.id,
            laneId: session.laneId,
            relativePath: relativePath
          )
        } else {
          errorMessage = "There's no file named \(relativePath) in \(workspace.name)."
        }
      }
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  /// Asks the workspace file index what a chat-written reference points at.
  /// A failed probe must not swallow the tap, so it falls back to the path the
  /// agent reported and lets the file read report whatever it hits.
  private func probeWorkFileReference(
    workspaceId: String,
    path: String
  ) async -> WorkFileReferenceProbe {
    do {
      let items = try await syncService.quickOpen(
        workspaceId: workspaceId,
        query: path,
        limit: 60,
        includeIgnored: false
      )
      return resolveWorkFileReferenceProbe(path: path, indexedPaths: items.map(\.path))
    } catch {
      return .file(path)
    }
  }

  @MainActor
  func openPullRequestReference(_ number: Int) async {
    guard !personalChat else {
      errorMessage = "Pull requests are not attached to projectless chats."
      return
    }
    do {
      let pullRequests = try await syncService.fetchPullRequestListItems()
      let laneScoped = pullRequests.first { $0.githubPrNumber == number && $0.laneId == session?.laneId }
      let target = laneScoped ?? pullRequests.first { $0.githubPrNumber == number }

      guard let target else {
        errorMessage = "PR #\(number) is not cached on this phone yet. Refresh PRs and try again."
        return
      }

      syncService.requestedPrNavigation = PrNavigationRequest(prId: target.id)
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  func openSessionLane() {
    guard let currentSession = session ?? initialSession else { return }
    let laneId = resolvedWorkNavigationLaneId(for: currentSession, lanes: lanes)
    syncService.requestedLaneNavigation = LaneNavigationRequest(laneId: laneId)
  }

  /// Routes a standalone spawned chat back to its parent through the same
  /// Work navigation request used by deeplinks and cross-surface opens.
  func openParentSession() {
    guard let parentId = composerChatSummary?.orchestrationParentSessionId?
      .trimmingCharacters(in: .whitespacesAndNewlines),
      !parentId.isEmpty
    else { return }
    syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(
      sessionId: parentId,
      laneId: (session ?? initialSession)?.laneId
    )
  }

  @MainActor
  func presentSessionRename() {
    if CursorCloudNaming.ownsName(composerChatSummary?.cursorCloudAgentId)
      || CursorCloudNaming.ownsName(session?.cursorCloudAgentId)
      || CursorCloudNaming.ownsName(initialSession?.cursorCloudAgentId)
    {
      ADEHaptics.error()
      errorMessage = CursorCloudNaming.renameBlockedMessage
      return
    }
    sessionActionRenameText = (chatSummary?.title ?? session?.title ?? initialSession?.title ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    sessionActionRenamePresented = true
  }

  @MainActor
  func submitCurrentSessionRename(_ title: String) async {
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedTitle.isEmpty else {
      ADEHaptics.error()
      errorMessage = "Session title cannot be empty."
      return
    }
    if CursorCloudNaming.ownsName(composerChatSummary?.cursorCloudAgentId)
      || CursorCloudNaming.ownsName(session?.cursorCloudAgentId)
      || CursorCloudNaming.ownsName(initialSession?.cursorCloudAgentId)
    {
      ADEHaptics.error()
      errorMessage = CursorCloudNaming.renameBlockedMessage
      return
    }
    do {
      if personalChat {
        _ = try await syncService.updateChatSession(
          sessionId: sessionId,
          title: trimmedTitle,
          manuallyNamed: true
        )
      } else {
        try await syncService.updateSessionMeta(
          sessionId: sessionId,
          title: trimmedTitle,
          manuallyNamed: true
        )
        _ = try? await syncService.updateChatSession(
          sessionId: sessionId,
          title: trimmedTitle,
          manuallyNamed: true
        )
      }
      if var currentSession = session {
        currentSession.title = trimmedTitle
        currentSession.manuallyNamed = true
        session = currentSession
      }
      if var summary = chatSummary {
        summary.title = trimmedTitle
        chatSummary = summary
        syncService.cacheChatSummary(summary)
      }
      sessionActionRenameText = ""
      if personalChat {
        _ = try? await syncService.refreshPersonalChats(includeArchived: true, sessionId: sessionId)
      }
      await refreshChatStateAfterAction(forceRemote: false)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func deleteCurrentChatSession() async {
    do {
      try await syncService.deleteChatSession(sessionId: sessionId)
      if personalChat {
        syncService.removePersonalChatFromCache(sessionId: sessionId)
      }
      errorMessage = nil
      // A column chat has nothing to dismiss: hand the empty column back to the
      // wide layout, which is what Back does.
      if let onDuoBack {
        onDuoBack()
      } else {
        dismiss()
      }
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func copyCurrentSessionId() {
    UIPasteboard.general.string = sessionId
    sessionIdCopied = true
    Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      guard !Task.isCancelled else { return }
      sessionIdCopied = false
    }
  }

  @MainActor
  func copyCurrentSessionDeepLink() {
    let laneId = (session ?? initialSession).map {
      resolvedWorkNavigationLaneId(for: $0, lanes: lanes)
    }
    let lane = laneId.flatMap { id in lanes.first(where: { $0.id == id }) }
    // A personal chat belongs to a machine, not a project: no owner pair.
    let ownership = personalChat
      ? nil
      : syncService.deeplinkOwnership(
        fleetMachineKey: chatContext?.machineKey,
        projectId: chatContext?.projectId
      )
    // Another machine's lane is listed under a namespaced id. A link that
    // names its machine names the plain lane, as that machine knows it; one
    // without an owner keeps the namespaced id, which is what tells this phone
    // the chat lives on another machine.
    UIPasteboard.general.string = workSessionDeepLink(
      sessionId: sessionId,
      laneId: ownership == nil ? laneId : laneId.map { workParseRemoteLaneId($0)?.laneId ?? $0 },
      envelope: LaneDeeplinkHelpers.envelope(lane: lane, pullRequest: laneOpenPr),
      ownership: ownership
    )
    sessionDeepLinkCopied = true
    Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      guard !Task.isCancelled else { return }
      sessionDeepLinkCopied = false
    }
  }

  @MainActor
  func toggleCurrentSessionPinned() async {
    guard let current = session ?? initialSession else { return }
    let nextPinned = !current.pinned
    do {
      try await syncService.setSessionPinned(sessionId: sessionId, pinned: nextPinned)
      if var currentSession = session {
        currentSession.pinned = nextPinned
        session = currentSession
      }
      await refreshSessionRowFromLocalStore()
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// Resolve the lane's primary cached PR for the header overflow menu. Runs
  /// inside a `.task(id: headerMenuPrLookupKey)`, so SwiftUI cancels and
  /// replaces it whenever the lane or the PR projection changes. Re-resolves
  /// are stale-while-revalidate: the current PR is only cleared up front when
  /// the *lane* changed (so a slow lookup for a previous lane can never surface
  /// its PR on a new lane), never on same-lane projection refreshes — clearing
  /// there collapses the header menu's PR section to the "no PR" branch for a
  /// frame and rebuilds the open liquid-glass menu mid-interaction. Final
  /// assignments are equality-guarded for the same reason. No-ops entirely when
  /// this destination resolves no lane PR (`WorkChatLanePrPolicy`).
  ///
  /// Pass `ownershipToken` when the caller owns a `prDetailsRequestToken`
  /// generation: the lane check below cannot tell two overlapping SAME-lane
  /// resolves apart, so without it a superseded resolve can resume last and
  /// republish its older PR list — and then clear the user's newer pick,
  /// because that older list does not contain it.
  @MainActor
  func resolveLaneOpenPr(
    for laneId: String,
    forceGithubRefresh: Bool = false,
    clearBeforeLoad: Bool = true,
    ownershipToken: Int? = nil
  ) async {
    // Chats that own no lane PR (CTO) must not touch the PR projection at all:
    // their lane id is synthetic, so a lookup would resolve the project's
    // primary-lane PR and badge this chat with it. Bail before any network or
    // IPC work and leave the badge state empty.
    guard resolvesLanePr else {
      if lastResolvedPrLaneId != nil { lastResolvedPrLaneId = nil }
      if laneOpenPr != nil { laneOpenPr = nil }
      if lanePrSummary != nil { lanePrSummary = nil }
      if lanePrTag != nil { lanePrTag = nil }
      if !laneChatPrs.isEmpty { laneChatPrs = [] }
      if !chatPrCatalog.isEmpty { chatPrCatalog = [] }
      if selectedChatPrId != nil { selectedChatPrId = nil }
      return
    }
    let trimmed = laneId.trimmingCharacters(in: .whitespacesAndNewlines)
    let laneChanged = trimmed != lastResolvedPrLaneId
    if clearBeforeLoad, laneChanged {
      laneOpenPr = nil
      lanePrSummary = nil
      lanePrTag = nil
      laneChatPrs = []
    }
    // A pick belongs to one lane. Carrying it across would show lane A's PR on
    // lane B for as long as the id happened to stay resolvable.
    if laneChanged, selectedChatPrId != nil { selectedChatPrId = nil }
    guard !trimmed.isEmpty else {
      lastResolvedPrLaneId = trimmed
      laneOpenPr = nil
      lanePrSummary = nil
      lanePrTag = nil
      laneChatPrs = []
      chatPrCatalog = []
      selectedChatPrId = nil
      return
    }

    let items = (try? await syncService.fetchPullRequestListItems(laneId: trimmed)) ?? []
    // Lane surfaces and chat surfaces need two different lists, exactly as on
    // the desktop. The BADGE stays lane-strict (`items`), but a chat can be
    // linked to a PR that lives on another lane, and `selectChatPrs` only sees
    // such a row if it is in the list it is handed — a lane-filtered list makes
    // its cross-lane arm dead code.
    let projectItems = (try? await syncService.fetchPullRequestListItems()) ?? items
    let remoteSummary: PrSummary?
    if hostReachable && syncService.supportsRemoteAction("prs.getForLane") {
      remoteSummary = try? await syncService.fetchPullRequestForLane(laneId: trimmed)
    } else {
      remoteSummary = nil
    }

    if hostReachable {
      await syncService.refreshLaneGithubPrItems(force: forceGithubRefresh)
    }

    let resolution = workChatResolveLanePr(
      lane: lanes.first(where: { $0.id == trimmed }),
      pullRequests: items,
      remoteSummary: remoteSummary,
      githubPrs: syncService.laneGithubPrItems
    )

    let stillCurrent = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed
    // Every write below this line happens after the awaits above, which suspend
    // the main actor and let a newer refresh for the SAME lane run to
    // completion first. Cancellation and the lane check both pass for that
    // older task, so it needs its own claim to be told apart.
    let ownsWrites = ownershipToken == nil || ownershipToken == prDetailsRequestToken
    guard !Task.isCancelled, stillCurrent, ownsWrites else { return }
    lastResolvedPrLaneId = trimmed
    if lanePrSummary != resolution.summary { lanePrSummary = resolution.summary }
    if lanePrTag != resolution.tag { lanePrTag = resolution.tag }
    if laneOpenPr != resolution.mappedPr { laneOpenPr = resolution.mappedPr }

    // Every PR this chat is linked to, not just the one the badge shows.
    let chatPrs = workChatPullRequests(
      lane: lanes.first(where: { $0.id == trimmed }),
      pullRequests: projectItems,
      sessionId: sessionId
    )
    if laneChatPrs != chatPrs { laneChatPrs = chatPrs }
    if chatPrCatalog != projectItems { chatPrCatalog = projectItems }
    // A pick that no longer exists (PR merged away, link removed) must fall
    // back to the primary rather than blanking the badge.
    if let picked = selectedChatPrId, !chatPrs.contains(where: { $0.id == picked }) {
      selectedChatPrId = nil
    }
  }

  /// The pull request every chat PR surface is currently showing: the user's
  /// pick from the switcher when they made one, otherwise whatever
  /// `resolveLaneOpenPr` chose. One accessor so the badge, the sheet, and the
  /// snapshot fetch can never disagree about which PR they are describing.
  var chatDisplayPr: PullRequestListItem? {
    if let selectedChatPrId,
       let picked = laneChatPrs.first(where: { $0.id == selectedChatPrId }) {
      return picked
    }
    return laneOpenPr
  }

  var chatDisplayPrTag: LanePrTag? {
    if let selectedChatPrId,
       let picked = laneChatPrs.first(where: { $0.id == selectedChatPrId }) {
      return workChatPrTag(from: picked)
    }
    return lanePrTag
  }

  /// The remote summary describes the lane's resolved PR only. Once the user
  /// switches rows it is about a DIFFERENT pull request, so it must not be
  /// allowed to caption the one on screen.
  var chatDisplayPrSummary: PrSummary? {
    selectedChatPrId == nil ? lanePrSummary : nil
  }

  @MainActor
  func selectChatPr(_ prId: String) {
    let trimmed = prId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, laneChatPrs.contains(where: { $0.id == trimmed }) else { return }
    guard selectedChatPrId != trimmed else { return }
    selectedChatPrId = trimmed
    // The snapshot on screen belongs to the previous row; drop it before the
    // refresh so no check count is ever read against the wrong PR.
    prDetailsSnapshot = nil
    prDetailsError = nil
    Task { await refreshChatPrDetails(force: true) }
  }

  /// The GitHub stack offer for the PR on screen, unless the user chose
  /// "Not now" for this session+stack.
  var visibleChatStackOffer: WorkChatStackOffer? {
    guard let selected = chatDisplayPr else { return nil }
    guard let offer = workChatStackOffer(
      selected: selected,
      catalog: chatPrCatalog,
      sessionId: sessionId
    ) else { return nil }
    if dismissedStackOfferKey == "\(sessionId):\(offer.stackNumber)" { return nil }
    return offer
  }

  /// PRs the "Link another PR" picker may offer for this chat.
  var chatPrLinkableCatalog: [PullRequestListItem] {
    workChatLinkableCatalog(catalog: chatPrCatalog, linked: laneChatPrs, sessionId: sessionId)
  }

  @MainActor
  func withChatPrLinkBusy(_ work: () async throws -> Void) async {
    guard !chatPrLinkBusy else { return }
    chatPrLinkBusy = true
    defer { chatPrLinkBusy = false }
    do {
      try await work()
      await resolveLaneOpenPr(for: headerMenuLaneId, forceGithubRefresh: false, clearBeforeLoad: false)
      await refreshChatPrDetails(force: false)
    } catch {
      prDetailsError = SyncUserFacingError.message(for: error)
    }
  }

  // MARK: - PR Watch / Ship

  /// The open PR on screen, when the host can watch it. Merged and closed PRs
  /// have nothing left to watch, matching desktop `PrWatchPill`.
  var chatPrWatchTarget: PullRequestListItem? {
    guard syncService.supportsPrChatWatch, let pr = chatDisplayPr else { return nil }
    let state = pr.state.lowercased()
    guard state != "merged", state != "closed" else { return nil }
    return pr
  }

  /// Reload key: the chat, the PR on screen, and the PR projection revision, so
  /// a PR update (when Watch / Ship tells the agent something) refreshes it.
  var prChatWatchTaskKey: String {
    "\(sessionId)|\(chatPrWatchTarget?.id ?? "")|\(syncService.prsProjectionRevision)"
  }

  var chatPrWatchModel: WorkChatPrWatchModel? {
    guard let pr = chatPrWatchTarget else { return nil }
    let watch = prChatWatch.flatMap { $0.prId == pr.id && $0.isLive ? $0 : nil }
    return WorkChatPrWatchModel(
      prNumber: pr.githubPrNumber,
      mode: watch?.mode,
      holding: watch?.holding ?? false,
      lastToldAt: watch?.lastToldAt,
      lastToldSummary: watch?.lastToldSummary,
      armedByAgent: watch?.armedBy == "agent",
      busy: prChatWatchBusy,
      error: prChatWatchError,
      unknown: prChatWatchUnknown
    )
  }

  /// A failed read cannot claim Off: the control shows it could not read the
  /// watch, and Off still sends.
  @MainActor
  func refreshPrChatWatch() async {
    guard let pr = chatPrWatchTarget else {
      prChatWatch = nil
      prChatWatchUnknown = false
      return
    }
    let session = sessionId
    let watches: [PrChatWatchSummary]
    do {
      // nil: an older host with no PR Watch, which reads as Off.
      watches = try await syncService.fetchPrChatWatches(sessionId: session) ?? []
    } catch {
      guard session == sessionId, chatPrWatchTarget?.id == pr.id else { return }
      prChatWatchUnknown = true
      return
    }
    guard session == sessionId, chatPrWatchTarget?.id == pr.id else { return }
    prChatWatchUnknown = false
    prChatWatch = watches.first { $0.prId == pr.id && $0.isLive }
  }

  @MainActor
  func setPrChatWatch(mode: String?) async {
    guard let pr = chatPrWatchTarget, !prChatWatchBusy else { return }
    prChatWatchBusy = true
    prChatWatchError = nil
    defer { prChatWatchBusy = false }
    let session = sessionId
    do {
      let next = try await syncService.setPrChatWatch(prId: pr.id, sessionId: session, mode: mode)
      // The chat's PR may have changed while this was in flight; its own
      // refresh owns what the control shows now.
      guard session == sessionId, chatPrWatchTarget?.id == pr.id else { return }
      prChatWatch = next.flatMap { $0.isLive ? $0 : nil }
      prChatWatchUnknown = false
      ADEHaptics.success()
    } catch {
      ADEHaptics.error()
      guard session == sessionId, chatPrWatchTarget?.id == pr.id else { return }
      let message = SyncUserFacingError.message(for: error)
      prChatWatchError = message
      // The menu is closed by now; say it where the chat shows its errors.
      errorMessage = "Couldn't change the PR watch: \(message)"
    }
  }

  // MARK: - Restart agent session

  /// Restart the chat's provider process, keeping the conversation. A running
  /// turn is never stopped silently: the host refuses with "turn is running",
  /// and the user confirms before the retry with `stopFirst`.
  @MainActor
  func restartAgentSession(stopFirst: Bool) async {
    do {
      _ = try await syncService.restartChatSession(sessionId: sessionId, stopFirst: stopFirst)
      ADEHaptics.success()
      errorMessage = nil
      await refreshChatStateAfterAction(forceRemote: true)
    } catch {
      if !stopFirst, error.localizedDescription.range(of: "turn is running", options: .caseInsensitive) != nil {
        restartStopTurnConfirmPresented = true
        return
      }
      ADEHaptics.error()
      errorMessage = "Couldn’t restart the agent session. \(error.localizedDescription)"
    }
  }

  // MARK: - Codex goal

  @MainActor
  func setCodexGoal(objective: String) async {
    await runCodexGoalAction { try await syncService.setCodexGoal(sessionId: sessionId, objective: objective) }
  }

  @MainActor
  func setCodexGoalStatus(_ status: String) async {
    await runCodexGoalAction { try await syncService.setCodexGoalStatus(sessionId: sessionId, status: status) }
  }

  @MainActor
  func clearCodexGoal() async {
    await runCodexGoalAction {
      try await syncService.clearCodexGoal(sessionId: sessionId)
      return nil
    }
  }

  @MainActor
  private func runCodexGoalAction(_ body: () async throws -> AgentChatCodexGoal?) async {
    do {
      _ = try await body()
      errorMessage = nil
      // The summary carries the goal; refetch it so the chip follows.
      await refreshChatStateAfterAction(forceRemote: true)
    } catch {
      ADEHaptics.error()
      errorMessage = "Couldn’t update the goal. \(error.localizedDescription)"
    }
  }

  @MainActor
  func linkChatPr(prId: String, allowCrossLane: Bool) async {
    await withChatPrLinkBusy {
      try await syncService.linkPullRequestChatSession(
        prId: prId,
        sessionId: sessionId,
        allowCrossLane: allowCrossLane
      )
    }
  }

  @MainActor
  func unlinkCurrentChatPr() async {
    guard let prId = chatDisplayPr?.id else { return }
    await withChatPrLinkBusy {
      try await syncService.unlinkPullRequestChatSession(prId: prId, sessionId: sessionId)
      selectedChatPrId = nil
    }
  }

  @MainActor
  func linkChatStackOffer() async {
    guard let offer = visibleChatStackOffer, let focus = chatDisplayPr else { return }
    await withChatPrLinkBusy {
      try await syncService.linkPullRequestChatStack(
        sessionId: sessionId,
        stackNumber: offer.stackNumber,
        prId: focus.id,
        siblingPrIds: offer.siblings.map(\.id)
      )
      dismissedStackOfferKey = "\(sessionId):\(offer.stackNumber)"
    }
  }

  /// Navigate to the resolved lane PR. No-op (rather than crash) if the PR was
  /// cleared between menu render and tap.
  func openLaneOpenPr() {
    guard let tag = chatDisplayPrTag else { return }
    prDetailsPresented = false
    if let prId = tag.prId ?? chatDisplayPr?.id, !prId.isEmpty {
      let laneId = (chatDisplayPr?.laneId ?? headerMenuLaneId).trimmingCharacters(in: .whitespacesAndNewlines)
      syncService.requestedPrNavigation = PrNavigationRequest(
        prId: prId,
        prNumber: tag.githubPrNumber,
        laneId: laneId.isEmpty ? nil : laneId
      )
    } else {
      syncService.requestedPrNavigation = PrNavigationRequest(prNumber: tag.githubPrNumber)
    }
  }

  func openLanePrOnGitHub() {
    guard !lanePrGitHubUrlString.isEmpty,
          let url = URL(string: lanePrGitHubUrlString) else { return }
    UIApplication.shared.open(url)
  }

  @MainActor
  func openPrCreationInPrsTab() {
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !laneId.isEmpty else { return }
    prDetailsPresented = false
    createPrPresented = false
    syncService.requestedPrNavigation = PrNavigationRequest(createLaneId: laneId)
  }

  @MainActor
  func presentChatPrDetails() {
    prDetailsPresented = true
    Task { await refreshChatPrDetails(force: true) }
  }

  @MainActor
  func refreshChatPrDetails(force: Bool = false) async {
    guard force || !prDetailsRefreshing else { return }
    // `force` skips the in-flight guard on purpose, so B→C selection overlaps
    // two refreshes. Claim a generation and gate EVERY later state write on
    // still owning it: without this, B's error or B's `prDetailsRefreshing =
    // false` landed on top of C's still-loading state.
    prDetailsRequestToken += 1
    let token = prDetailsRequestToken
    prDetailsRefreshing = true
    prDetailsError = nil
    defer {
      if prDetailsRequestToken == token { prDetailsRefreshing = false }
    }

    await resolveLaneOpenPr(
      for: headerMenuLaneId,
      forceGithubRefresh: force,
      clearBeforeLoad: false,
      ownershipToken: token
    )
    guard prDetailsRequestToken == token else { return }

    guard let prId = chatDisplayPr?.id ?? chatDisplayPrSummary?.id else {
      prDetailsSnapshot = nil
      await loadPrCreateCapabilitiesIfNeeded()
      return
    }

    if hostReachable {
      do {
        try await syncService.refreshPullRequestSnapshots(prId: prId)
        let items = (try? await syncService.fetchPullRequestListItems(laneId: headerMenuLaneId)) ?? []
        // Same split as the initial load: the badge maps against the lane's own
        // rows, the chat list is selected from the project's.
        let projectItems = (try? await syncService.fetchPullRequestListItems()) ?? items
        let refreshedChatPrs = workChatPullRequests(
          lane: lanes.first(where: { $0.id == headerMenuLaneId }),
          pullRequests: projectItems,
          sessionId: sessionId
        )
        guard prDetailsRequestToken == token else { return }
        laneOpenPr = workChatMappedPullRequest(for: lanePrTag, in: items)
        if laneChatPrs != refreshedChatPrs { laneChatPrs = refreshedChatPrs }
      } catch {
        guard prDetailsRequestToken == token else { return }
        prDetailsError = SyncUserFacingError.message(for: error)
      }
    }

    do {
      let snapshot = try await syncService.fetchPullRequestSnapshot(prId: prId)
      // Switching PRs while this await is in flight used to publish the OLD
      // PR's details under the new PR's header: pick B, then C, and B's
      // snapshot lands last and wins. The id we fetched must still be the id
      // on screen. Same shape as the `stillCurrent` guard in
      // `resolveLaneOpenPr` above.
      guard prDetailsRequestToken == token,
            (chatDisplayPr?.id ?? chatDisplayPrSummary?.id) == prId else { return }
      prDetailsSnapshot = snapshot
    } catch {
      guard prDetailsRequestToken == token,
            (chatDisplayPr?.id ?? chatDisplayPrSummary?.id) == prId else { return }
      prDetailsSnapshot = nil
      prDetailsError = SyncUserFacingError.message(for: error)
    }
  }

  @MainActor
  func copyLanePrLink() {
    let urlString = lanePrGitHubUrlString
    guard !urlString.isEmpty else { return }
    UIPasteboard.general.string = urlString
    prLinkCopied = true
    Task {
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      guard !Task.isCancelled else { return }
      prLinkCopied = false
    }
  }

  @MainActor
  func copySubmittedWorkPromptToPasteboard(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    UIPasteboard.general.string = trimmed
  }

  func presentCreateLanePr() {
    // Wide: in the pane, where the PR will show once it exists (desktop).
    if let duoPane {
      duoPane.open(.createPr)
      return
    }
    if prDetailsPresented {
      createPrAfterDetailsDismiss = true
      prDetailsPresented = false
      return
    }
    createPrPresented = true
  }

  @MainActor
  func loadPrCreateCapabilitiesIfNeeded() async {
    guard hostReachable else {
      prCreateCapabilities = nil
      return
    }
    do {
      let snapshot = try await syncService.fetchPrMobileSnapshot()
      guard !Task.isCancelled else { return }
      if prCreateCapabilities != snapshot.createCapabilities {
        prCreateCapabilities = snapshot.createCapabilities
      }
    } catch {
      guard !Task.isCancelled else { return }
      prCreateCapabilities = nil
    }
  }

  @MainActor
  func handleChatCreateSinglePr(
    laneId: String,
    title: String,
    body: String,
    draft: Bool,
    baseBranch: String,
    labels: [String],
    reviewers: [String],
    strategy: String?
  ) async -> Bool {
    guard hostReachable else {
      errorMessage = "Connect to your desktop to create a pull request."
      return false
    }
    do {
      try await syncService.createPullRequest(
        laneId: laneId,
        title: title,
        body: body,
        draft: draft,
        baseBranch: baseBranch,
        labels: labels,
        reviewers: reviewers,
        strategy: strategy,
        sessionId: sessionId
      )
      createPrPresented = false
      // In the pane: the new PR replaces the form.
      if duoPane?.tab == .createPr { duoPane?.open(.pr) }
      try? await syncService.refreshPullRequestSnapshots()
      await syncService.refreshLaneGithubPrItems(force: true)
      await resolveLaneOpenPr(for: headerMenuLaneId, forceGithubRefresh: true)
      if prDetailsPresented {
        await refreshChatPrDetails(force: false)
      }
      await loadPrCreateCapabilitiesIfNeeded()
      return true
    } catch {
      errorMessage = error.localizedDescription
      return false
    }
  }
}

func workTurnRecoveryFeedback(status: String) -> String {
  switch status {
  case "waiting": return "Waiting for runtime output…"
  case "nudged": return "Status nudge sent."
  case "retrying": return "Retry started in this thread."
  case "resumed": return "Runtime restarted and the thread resumed."
  default: return "Recovery action sent."
  }
}

struct WorkChatPrResolution {
  var tag: LanePrTag?
  var mappedPr: PullRequestListItem?
  var summary: PrSummary?
}

func workChatResolveLanePr(
  lane: LaneSummary?,
  pullRequests: [PullRequestListItem],
  remoteSummary: PrSummary?,
  githubPrs: [GitHubPrListItem]
) -> WorkChatPrResolution {
  let tag: LanePrTag?
  if let remoteSummary {
    tag = workChatLanePrTag(from: remoteSummary)
  } else if let lane {
    tag = selectLaneTabPrTag(lane: lane, pullRequests: pullRequests, githubPrs: githubPrs)
  } else if let pr = pullRequests.sorted(by: lanePrTagPrecedes).first {
    tag = workChatLanePrTag(from: pr)
  } else {
    tag = nil
  }
  return WorkChatPrResolution(
    tag: tag,
    mappedPr: workChatMappedPullRequest(for: tag, in: pullRequests),
    summary: remoteSummary
  )
}

func workChatLanePrTag(from pr: PullRequestListItem) -> LanePrTag {
  LanePrTag(
    source: .ade,
    prId: pr.id,
    githubPrNumber: pr.githubPrNumber,
    githubUrl: pr.githubUrl,
    title: pr.title,
    state: pr.state,
    headBranch: pr.headBranch,
    updatedAt: pr.updatedAt,
    stack: pr.stack
  )
}

func workChatLanePrTag(from pr: PrSummary) -> LanePrTag {
  LanePrTag(
    source: .ade,
    prId: pr.id,
    githubPrNumber: pr.githubPrNumber,
    githubUrl: pr.githubUrl,
    title: pr.title,
    state: pr.state,
    headBranch: pr.headBranch,
    updatedAt: pr.updatedAt,
    stack: pr.stack
  )
}

func workChatMappedPullRequest(
  for tag: LanePrTag?,
  in pullRequests: [PullRequestListItem]
) -> PullRequestListItem? {
  guard let tag else { return nil }
  if let prId = tag.prId,
     let match = pullRequests.first(where: { $0.id == prId }) {
    return match
  }
  return pullRequests.first { pr in
    pr.githubPrNumber == tag.githubPrNumber || pr.githubUrl == tag.githubUrl
  }
}

// MARK: - Cross-machine handoff (in-chat card + send gate)

extension WorkSessionDestinationView {
  /// The card's calls, each the `chat.*CrossMachineHandoff` command desktop's
  /// banner makes. Nil when the host has none of them, which hides the card's
  /// buttons and lifts the send gate.
  var crossMachineHandoffActions: WorkCrossMachineHandoffActions? {
    guard syncService.crossMachineHandoffActionAvailable("chat.cancelCrossMachineHandoff", sessionId: sessionId)
      || syncService.crossMachineHandoffActionAvailable("chat.acknowledgeCrossMachineHandoff", sessionId: sessionId)
    else { return nil }
    let sessionId = sessionId
    return WorkCrossMachineHandoffActions(
      keepHere: {
        await runCrossMachineHandoffAction("Couldn't keep the chat here") {
          try await syncService.cancelCrossMachineHandoff(sourceSessionId: sessionId)
        }
      },
      dismiss: {
        await runCrossMachineHandoffAction("Couldn't dismiss the move") {
          try await syncService.cancelCrossMachineHandoff(sourceSessionId: sessionId)
        }
      },
      resolveApproval: { approve in
        guard let record = composerChatSummary?.crossMachineHandoff else { return }
        await runCrossMachineHandoffAction(approve ? "Couldn't approve the move" : "Couldn't deny the move") {
          try await syncService.resolveCrossMachineHandoffApproval(
            sourceSessionId: sessionId,
            handoffId: record.handoffId,
            approve: approve
          )
        }
      },
      acknowledge: {
        guard let record = composerChatSummary?.crossMachineHandoff else { return true }
        do {
          // Keyed by the move that landed the chat, not a later attempt.
          let next = try await syncService.acknowledgeCrossMachineHandoff(
            sourceSessionId: sessionId,
            handoffId: record.continuation?.handoffId ?? record.handoffId
          )
          applyCrossMachineHandoffResult(next)
          // The send that asked goes ahead now; the summary catches up behind it.
          Task { @MainActor in await refreshChatStateAfterAction(forceRemote: true) }
          return true
        } catch {
          ADEHaptics.error()
          errorMessage = "Couldn't switch to working here: \(error.localizedDescription)"
          return false
        }
      },
      retry: {
        // The same move again (same handoff id): the brain reconciles an
        // `unknown` one through the destination's record, never a second chat.
        await runCrossMachineHandoffAction("Couldn't retry the move") {
          try await syncService.retryCrossMachineHandoff(sourceSessionId: sessionId)
        }
      },
      open: {
        guard let record = composerChatSummary?.crossMachineHandoff else { return }
        syncService.openCrossMachineHandoffDestination(record)
      }
    )
  }

  /// The batch approval is sourced from this caller chat's summary and routed
  /// to the same machine that owns the chat.
  var crossMachineBatchMoveApprovalActions: WorkCrossMachineBatchMoveApprovalActions? {
    guard syncService.crossMachineHandoffActionAvailable(
      "chat.resolveCrossMachineBatchMoveApproval",
      sessionId: sessionId
    ) else { return nil }
    let sessionId = sessionId
    return WorkCrossMachineBatchMoveApprovalActions(resolveApproval: { batchId, approve in
      do {
        try await syncService.resolveCrossMachineBatchMoveApproval(
          sourceSessionId: sessionId,
          batchId: batchId,
          approve: approve
        )
        ADEHaptics.success()
        if var summary = composerChatSummary,
           summary.crossMachineBatchApproval?.batchId == batchId {
          summary.crossMachineBatchApproval = nil
          chatSummary = summary
          syncService.cacheChatSummary(summary)
        }
        await refreshChatStateAfterAction(forceRemote: true)
      } catch {
        ADEHaptics.error()
        errorMessage = "Couldn't \(approve ? "approve" : "deny") the batch move: \(error.localizedDescription)"
      }
    })
  }

  @MainActor
  private func runCrossMachineHandoffAction(
    _ failure: String,
    _ operation: () async throws -> AgentChatCrossMachineHandoffRecord?
  ) async {
    do {
      let next = try await operation()
      ADEHaptics.success()
      applyCrossMachineHandoffResult(next)
      await refreshChatStateAfterAction(forceRemote: true)
    } catch {
      ADEHaptics.error()
      errorMessage = "\(failure): \(error.localizedDescription)"
    }
  }

  /// Folds the record an action answered with into the cache and the live
  /// summary at once, so the card and the send gate move before the refresh.
  @MainActor
  func applyCrossMachineHandoffResult(_ record: AgentChatCrossMachineHandoffRecord?) {
    guard let record, !record.handoffId.isEmpty else { return }
    syncService.applyCrossMachineHandoffActionResult(record, sessionId: sessionId)
    if var current = chatSummary {
      current.crossMachineHandoff = AgentChatCrossMachineHandoffRecord.pickNewer(
        current: current.crossMachineHandoff,
        incoming: record
      )
      if current != chatSummary { chatSummary = current }
    }
  }
}

/// A model picked while the chat's turn ran (`heldModelPick`), with the level
/// and Fast picked for it after. Nil fields were not picked: the chat keeps its own.
struct WorkHeldModelPick: Equatable {
  let sessionId: String
  /// Nil: only a level or Fast waits (a resting cloud chat holds those too).
  var modelId: String?
  /// The held model's provider as the picker knew it at the pick, so a send
  /// never guesses it from the id. Nil when the pick came from elsewhere
  /// (an upgrade offer, a free model): then the list, then the id, decide.
  var provider: String?
  var reasoningEffort: String?
  var fastMode: Bool?
}

/// The summary the composer shows while a pick is held: the held model,
/// level and Fast in place of the ones the chat runs now.
func workSummaryShowingHeldPick(_ summary: AgentChatSessionSummary?, _ pick: WorkHeldModelPick?) -> AgentChatSessionSummary? {
  guard var summary, let pick else { return summary }
  if let modelId = pick.modelId {
    summary.provider = pick.provider ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: summary.provider)
    summary.modelId = modelId
    summary.model = modelId
  }
  if let effort = pick.reasoningEffort { summary.reasoningEffort = effort }
  if let fast = pick.fastMode {
    summary.fastMode = fast
    summary.codexFastMode = fast
  }
  return summary
}
