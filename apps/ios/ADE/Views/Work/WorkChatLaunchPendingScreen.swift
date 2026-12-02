import SwiftUI

// The chat before its agent starts (opening bubble, queued follow-ups, the
// setup card, a composer whose sends queue on the launch), and the gate that
// shows it on a chat route until the launch hands over to the ordinary chat
// destination for the SAME session id.

// MARK: - Pending chat screen

/// The chat before its agent starts. Same session id as the chat it becomes.
struct WorkChatLaunchPendingScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject var store: ChatLaunchStore
  let launchId: String
  var navigationChrome: WorkSessionNavigationChrome = .pushedDetail
  /// Called after the user deleted the launch; the gate pops the screen.
  var onDeleted: () -> Void = {}
  /// Called after the user discarded a start this phone ran.
  var onDiscarded: () -> Void = {}

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var draft = ""
  @State private var sending = false
  @State private var errorMessage: String?
  @State private var busyAction: WorkChatLaunchCardAction?
  @State private var retryingMessageId: String?
  @State private var composerFocused = false

  private var entry: ChatLaunchEntry? { store.entry(launchId: launchId) }

  var body: some View {
    Group {
      if let entry {
        content(entry)
      } else {
        WorkChatOpeningSessionPlaceholder()
      }
    }
    .workSessionNavigationChrome(
      mode: navigationChrome,
      title: navigationTitle,
      trailingControls: { EmptyView() }
    )
    .task(id: launchId) {
      await refreshWhileForeign()
    }
    .onAppear { restoreFailedSends() }
    .onChange(of: store.sendFailures[launchId]) { _, _ in restoreFailedSends() }
  }

  /// Queued messages the host refused: text-only ones go back in the composer
  /// (ahead of anything typed since) with the error. Ones with attachments
  /// stay as failed bubbles with Retry (see `failedSends`) — this composer
  /// cannot hold attachments.
  private func restoreFailedSends() {
    guard let failure = store.takeSendFailure(launchId: launchId) else { return }
    let current = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    draft = (failure.texts + (current.isEmpty ? [] : [draft])).joined(separator: "\n\n")
    errorMessage = failure.message
    ADEHaptics.error()
  }

  private var navigationTitle: String {
    guard let snapshot = entry?.snapshot else { return "New chat" }
    let title = snapshot.title.trimmingCharacters(in: .whitespacesAndNewlines)
    if !title.isEmpty { return title }
    let name = snapshot.laneName.trimmingCharacters(in: .whitespacesAndNewlines)
    return name.isEmpty ? "New chat" : name
  }

  private func content(_ entry: ChatLaunchEntry) -> some View {
    let snapshot = entry.snapshot
    return ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          promptBubble(snapshot)
          // The desktop thread's order (`buildChatLaunchThreadEvents`): the
          // first message, the setup card, then the messages queued after it.
          WorkChatLaunchSetupCard(
            launch: snapshot,
            actions: cardActions,
            busyAction: busyAction,
            wakingName: store.localState(launchId: launchId).wakingName
          )
          .id("launch-card")
          ForEach(snapshot.queuedMessages) { message in
            WorkChatLaunchQueuedMessageView(message: message)
              .transition(.opacity.combined(with: .move(edge: .bottom)))
          }
          if let failure = store.sendFailures[launchId] {
            ForEach(failure.messages) { message in
              WorkChatLaunchFailedSendView(
                message: message,
                error: failure.message,
                busy: retryingMessageId == message.id,
                onRetry: { Task { await retryFailedSend(message.id) } },
                onDiscard: { store.takeFailedSend(launchId: launchId, messageId: message.id) }
              )
              .transition(.opacity)
            }
          }
          if let errorMessage {
            Text(errorMessage)
              .font(.caption)
              .foregroundStyle(ADEColor.warning)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          Color.clear.frame(height: 0).id("launch-end")
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .animation(ADEMotion.standard(reduceMotion: reduceMotion), value: snapshot.queuedMessages)
      }
      // Open at the newest content, as a chat does, and keep it in view while the card grows.
      .defaultScrollAnchor(.bottom, for: .initialOffset)
      .defaultScrollAnchor(.bottom, for: .sizeChanges)
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: snapshot.queuedMessages.count) { _, _ in
        withAnimation(ADEMotion.standard(reduceMotion: reduceMotion)) {
          proxy.scrollTo("launch-end", anchor: .bottom)
        }
      }
    }
    .adeScreenBackground()
    .environment(\.workChatProvider, entry.resolvedProvider)
    .environment(\.workChatModelId, snapshot.modelId)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      composer(snapshot)
    }
  }

  private func promptBubble(_ snapshot: ChatLaunchSnapshot) -> some View {
    VStack(alignment: .trailing, spacing: 4) {
      openingBubble(snapshot)
      WorkChatLaunchIssueChips(issues: snapshot.prompt.contextAttachments)
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func openingBubble(_ snapshot: ChatLaunchSnapshot) -> some View {
    WorkChatMessageBubble(
      message: WorkChatMessage(
        id: "launch-prompt-\(snapshot.launchId)",
        role: "user",
        markdown: snapshot.prompt.bubbleText,
        timestamp: snapshot.startedAt,
        turnId: nil,
        itemId: nil,
        attachments: snapshot.prompt.attachments.isEmpty ? nil : snapshot.prompt.attachments
      ),
      maxUserBubbleWidth: 320,
      onOpenFullOutput: {}
    )
  }

  // MARK: Composer

  private func composer(_ snapshot: ChatLaunchSnapshot) -> some View {
    WorkChatLaunchQueueComposer(
      draft: $draft,
      focused: $composerFocused,
      hint: composerHint(snapshot),
      // A start the phone runs has no host queue to hold a second message.
      canType: snapshot.phase != .cancelled && !snapshot.runByPhone,
      sending: sending,
      dictationTargetId: "chat-launch-\(launchId)",
      onSend: { Task { await sendQueuedMessage() } }
    )
  }

  private func composerHint(_ snapshot: ChatLaunchSnapshot) -> String {
    if snapshot.runByPhone {
      // The chat exists; only its first message is in doubt.
      if snapshot.phase == .failed, snapshot.kind != .cli, snapshot.sessionCreated { return "Open the chat to type." }
      return snapshot.kind == .cli ? "You can type once the CLI starts." : "You can type once the chat starts."
    }
    switch snapshot.phase {
    case .failed:
      return "Setup failed. Messages you send now wait for Retry or Start anyway."
    case .cancelled:
      return "This lane and chat were deleted."
    default:
      return "Messages you send now are queued and go out once the agent starts."
    }
  }

  @MainActor
  private func sendQueuedMessage() async {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !sending else { return }
    sending = true
    errorMessage = nil
    draft = ""
    defer { sending = false }
    do {
      try await syncService.queueChatLaunchMessage(launchId: launchId, text: text)
      ADEHaptics.light()
    } catch {
      ADEHaptics.error()
      draft = workChatLaunchRestoredDraft(text, typedSince: draft)
      errorMessage = "Couldn't send — \(error.localizedDescription)"
    }
  }

  /// Resend a failed message that carries attachments, exactly as typed.
  @MainActor
  private func retryFailedSend(_ messageId: String) async {
    guard retryingMessageId == nil else { return }
    retryingMessageId = messageId
    defer { retryingMessageId = nil }
    do {
      try await syncService.retryFailedChatLaunchMessage(launchId: launchId, messageId: messageId)
      ADEHaptics.light()
    } catch {
      ADEHaptics.error()
      errorMessage = "Couldn't send — \(error.localizedDescription)"
    }
  }

  // MARK: Card actions

  /// What the card's buttons do. A start this phone runs answers from its
  /// own record, with no machine command; a machine's launch asks it.
  private var cardActions: WorkChatLaunchCardActions {
    if let run = WorkPhoneLaunches.shared.run(launchId: launchId) {
      // The card offers no Delete or Start now for a start this phone runs.
      return WorkChatLaunchCardActions(
        onDelete: {},
        onRetry: { run.retry() },
        onStartNow: {},
        onOpenChat: { Task { await perform(.openChat) { await run.openChatAfterFailedSend() } } },
        onDiscard: {
          guard WorkPhoneLaunches.shared.discard(launchId: launchId, store: store) else { return }
          ADEHaptics.medium()
          onDiscarded()
        },
        onOpenLane: { openLane(of: run) }
      )
    }
    return WorkChatLaunchCardActions(
      onDelete: {
        Task {
          await perform(.delete) {
            // A refusal (the agent already started) shows below in the
            // machine's own words; the launch is read again by then.
            try await syncService.cancelChatLaunch(launchId: launchId)
            ADEHaptics.medium()
            onDeleted()
          }
        }
      },
      onRetry: { Task { await perform(.retry) { try await syncService.retryChatLaunch(launchId: launchId) } } },
      onStartNow: { Task { await perform(.startNow) { try await syncService.startChatLaunchNow(launchId: launchId) } } }
    )
  }

  /// Runs one button's work, one at a time, with its spinner.
  @MainActor
  private func perform(_ action: WorkChatLaunchCardAction, _ work: @MainActor () async throws -> Void) async {
    guard busyAction == nil else { return }
    busyAction = action
    errorMessage = nil
    defer { busyAction = nil }
    do {
      try await work()
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  /// The lane a start may have left its agent in, on the start's machine.
  private func openLane(of run: WorkPhoneLaunchRun) {
    guard let laneId = run.openableLaneId(
      focusedMachineKey: syncService.focusedMachineKey,
      target: WorkPhoneLaunches.shared.target(launchId: launchId)
    ) else { return }
    syncService.requestedLaneNavigation = LaneNavigationRequest(laneId: laneId)
  }

  /// Pushed launch events reach peers of the ACTIVE project. A launch started
  /// from the Hub into another project gets a light refresh only while this
  /// screen is on screen; the active project needs none.
  @MainActor
  private func refreshWhileForeign() async {
    // A start this phone runs moves by its own calls: nothing to read.
    if store.snapshot(launchId: launchId)?.runByPhone == true { return }
    while !Task.isCancelled {
      guard let entry = store.entry(launchId: launchId), entry.hostAccepted else {
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        continue
      }
      let scopeIsActive = syncService.isActiveProject(
        id: entry.projectId ?? "",
        rootPath: entry.projectRootPath
      ) || (entry.projectId == nil && entry.projectRootPath == nil)
      guard !scopeIsActive else { return }
      _ = try? await syncService.refreshChatLaunch(launchId: launchId)
      guard let latest = store.snapshot(launchId: launchId), isChatLaunchPending(latest) else { return }
      try? await Task.sleep(nanoseconds: 1_500_000_000)
    }
  }
}

// MARK: - Failed send

/// A queued message with attachments the host refused. The pending composer is
/// text-only, so instead of going back into it the message stays here, whole,
/// until the user resends or discards it.
struct WorkChatLaunchFailedSendView: View {
  let message: ChatLaunchQueuedMessage
  let error: String
  var busy = false
  let onRetry: () -> Void
  let onDiscard: () -> Void

  var body: some View {
    VStack(alignment: .trailing, spacing: 4) {
      WorkChatMessageBubble(
        message: WorkChatMessage(
          id: "launch-failed-\(message.id)",
          role: "user",
          markdown: message.bubbleText,
          timestamp: message.createdAt,
          turnId: nil,
          itemId: nil,
          attachments: message.attachments
        ),
        maxUserBubbleWidth: 320,
        onOpenFullOutput: {}
      )
      .opacity(0.7)
      HStack(spacing: 10) {
        Text(error)
          .font(.caption2)
          .foregroundStyle(ADEColor.warning)
          .lineLimit(2)
          .multilineTextAlignment(.trailing)
        Button(action: onDiscard) {
          Text("Discard")
            .font(.caption.weight(.medium))
            .foregroundStyle(ADEColor.textSecondary)
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityLabel("Discard unsent message")
        Button(action: onRetry) {
          HStack(spacing: 4) {
            if busy {
              ProgressView().controlSize(.mini)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 9, weight: .bold))
            }
            Text("Retry")
          }
          .font(.caption.weight(.semibold))
          .foregroundStyle(WorkChatLaunchTone.running)
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityLabel("Retry sending message")
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

// MARK: - Gate

/// Whether a chat route may lock onto the ordinary chat destination for good.
/// A launch decides once it is known: only after its agent started (or it
/// completed). With no launch held, the route can only be sure once this
/// connection has listed the active project's launches — a relaunch
/// mid-setup starts with an empty store, and locking then would strand the
/// chat without its setup screen, Retry, or Delete.
func workChatLaunchGateCanHandOver(launch: ChatLaunchSnapshot?, launchesHydrated: Bool) -> Bool {
  if let launch {
    return launch.agentStarted || launch.phase == .completed
  }
  return launchesHydrated
}

/// Sits on a chat route. While the launch for `sessionId` still owns the
/// chat's first moments (agent not started), it shows the pending screen; from
/// then on — or when there is no launch at all — the ordinary chat destination
/// for the same session id. Once handed over (see
/// `workChatLaunchGateCanHandOver`) it never flips back.
///
/// A start this phone ran (`WorkPhoneLaunch.swift`) learns its chat's or
/// terminal's id only when the start ends: `content` then gets that hand-over
/// and shows the real chat or terminal in place of the page, with no push.
struct WorkChatLaunchGate<Content: View>: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.dismiss) private var dismiss
  let sessionId: String
  var navigationChrome: WorkSessionNavigationChrome = .pushedDetail
  @ViewBuilder let content: (_ phoneHandOver: WorkPhoneLaunchHandOver?) -> Content

  @State private var handedOver = false
  @State private var deleted = false
  /// Kept once read, so the record going away later never changes the page.
  @State private var phoneHandOver: WorkPhoneLaunchHandOver?

  var body: some View {
    if deleted {
      ADEEmptyStateView(
        symbol: "trash",
        title: "Lane and chat deleted",
        message: "The lane, its branch and worktree, and this chat were removed."
      )
      .adeScreenBackground()
      .workSessionNavigationChrome(mode: navigationChrome, title: "Deleted", trailingControls: { EmptyView() })
    } else if !handedOver, let entry = pendingEntry {
      WorkChatLaunchPendingScreen(
        store: syncService.chatLaunchStore,
        launchId: entry.launchId,
        navigationChrome: navigationChrome,
        onDeleted: {
          deleted = true
          dismiss()
        },
        onDiscarded: { dismiss() }
      )
      .transition(.opacity)
    } else if !handedOver, let entry = syncService.chatLaunchEntry(sessionId: sessionId), entry.snapshot.phase == .cancelled {
      if entry.snapshot.runByPhone {
        ADEEmptyStateView(symbol: "xmark", title: "Discarded", message: "Nothing was started.")
          .adeScreenBackground()
          .workSessionNavigationChrome(mode: navigationChrome, title: "Discarded", trailingControls: { EmptyView() })
      } else {
        ADEEmptyStateView(
          symbol: "trash",
          title: "Lane and chat deleted",
          message: "This launch was cancelled, so its lane and chat were removed."
        )
        .adeScreenBackground()
        .workSessionNavigationChrome(mode: navigationChrome, title: "Deleted", trailingControls: { EmptyView() })
      }
    } else {
      content(phoneHandOver ?? WorkPhoneLaunches.shared.handOver(launchId: sessionId))
        .transition(.opacity)
        .onAppear { lockHandOverIfSettled() }
        .onChange(of: canHandOver) { _, _ in lockHandOverIfSettled() }
    }
  }

  private var canHandOver: Bool {
    workChatLaunchGateCanHandOver(
      launch: syncService.chatLaunchEntry(sessionId: sessionId)?.snapshot,
      launchesHydrated: syncService.chatLaunchStore.activeProjectHydrated
    )
  }

  /// A start this phone ran hands over only on its own page (the route's
  /// id is its launch id); a route under the real chat or terminal id
  /// already is that session. Once shown, its record goes.
  private func lockHandOverIfSettled() {
    if phoneHandOver == nil, let handOver = WorkPhoneLaunches.shared.handOver(launchId: sessionId) {
      phoneHandOver = handOver
      WorkPhoneLaunches.shared.finish(launchId: sessionId, store: syncService.chatLaunchStore)
    }
    if !handedOver && canHandOver { handedOver = true }
  }

  private var pendingEntry: ChatLaunchEntry? {
    guard let entry = syncService.chatLaunchEntry(sessionId: sessionId),
          entry.snapshot.kind == .chat || entry.snapshot.runByPhone,
          isChatLaunchPending(entry.snapshot)
    else { return nil }
    return entry
  }
}
