import SwiftUI
import UIKit
import AVKit

extension WorkChatSessionView {
  /// Id of the assistant message still receiving streaming deltas, or nil
  /// when no turn is active. Only the LAST message qualifies, and only while
  /// the session is actively streaming — that message's bubble parses its
  /// markdown through the bounded streaming parser; every completed message
  /// keeps the whole-text block cache path.
  var streamingAssistantMessageId: String? {
    frame?.streamingAssistantMessageId
  }

  @ViewBuilder
  func timelineRenderEntryView(
    for entry: WorkTimelineRenderEntry,
    streamingAssistantMessageId: String?,
    maxUserBubbleWidth: CGFloat?
  ) -> some View {
    let isReplyHighlighted = highlightedReplyEntryId == entry.sourceEntryId
    Group {
      switch entry.payload {
      case .entry(let timelineEntry):
        timelineEntryView(
          for: timelineEntry,
          streamingAssistantMessageId: streamingAssistantMessageId,
          maxUserBubbleWidth: maxUserBubbleWidth
        )
      case .assistantMarkdownBlock(let model):
        WorkAssistantMarkdownBlockRow(
          model: withAssistantReactionOverride(model),
          onCopyMessage: { copyAssistantMarkdown(messageId: model.messageId) },
          onOpenFullOutput: { openAssistantMessageFullOutput(messageId: model.messageId) },
          onTapReplyTo: { targetKey in jumpToReplyTarget(targetKey) }
        )
        .equatable()
      case .userSegment(let model):
        WorkChatMessageBubble(
          message: model.message,
          maxUserBubbleWidth: maxUserBubbleWidth,
          userSegment: model.segment,
          onRunUnprocessed: onRunUnprocessedMessage,
          onEditUnprocessed: onEditUnprocessedMessage,
          onDismissUnprocessed: onDismissUnprocessedMessage,
          onOpenFullOutput: {}
        )
        .equatable()
      case .assistantMonospaced(let model):
        WorkAssistantMonospacedRow(
          model: withAssistantReactionOverride(model),
          onCopyMessage: { copyAssistantMarkdown(messageId: model.messageId) },
          onOpenFullOutput: { openAssistantMessageFullOutput(messageId: model.messageId) },
          onTapReplyTo: { targetKey in jumpToReplyTarget(targetKey) }
        )
        .equatable()
      }
    }
    .padding(.vertical, isReplyHighlighted ? 3 : 0)
    .background(
      isReplyHighlighted
        ? RoundedRectangle(cornerRadius: 12, style: .continuous).fill(ADEColor.warning.opacity(0.14))
        : nil
    )
    .animation(.easeOut(duration: 0.25), value: isReplyHighlighted)
  }

  // MARK: - Reply-to jump

  var replyJumpContext: WorkReplyJumpContext {
    WorkReplyJumpContext { targetKey in
      jumpToReplyTarget(targetKey)
    }
  }

  private func replyTargetMatch(for targetKey: String) -> (sourceEntryId: String, rowId: String)? {
    for entry in timelinePresentation.visibleEntries {
      guard case .message(let msg) = entry.payload,
            msg.role == "user",
            msg.userReactionKeys.contains(targetKey) else { continue }
      let rowId = visibleTimelineRenderEntries.first(where: { $0.sourceEntryId == entry.id })?.id ?? entry.id
      return (entry.id, rowId)
    }
    return nil
  }

  private static let maxReplyJumpOlderPages = 12

  @MainActor
  func jumpToReplyTarget(_ targetKey: String) {
    if let match = replyTargetMatch(for: targetKey) {
      pendingReplyJumpTargetKey = nil
      pendingReplyJumpPagesLoaded = 0
      pendingReplyJumpLoading = false
      highlightAndScrollToReplyEntry(sourceEntryId: match.sourceEntryId, rowId: match.rowId)
      return
    }
    pendingReplyJumpTargetKey = targetKey
    pendingReplyJumpPagesLoaded = 0
    pendingReplyJumpLoading = false
    continuePendingReplyJump()
  }

  @MainActor
  func resolvePendingReplyJumpIfLoaded() {
    guard pendingReplyJumpTargetKey != nil else { return }
    continuePendingReplyJump()
  }

  @MainActor
  private func continuePendingReplyJump() {
    guard let targetKey = pendingReplyJumpTargetKey else { return }
    if let match = replyTargetMatch(for: targetKey) {
      pendingReplyJumpTargetKey = nil
      pendingReplyJumpPagesLoaded = 0
      pendingReplyJumpLoading = false
      highlightAndScrollToReplyEntry(sourceEntryId: match.sourceEntryId, rowId: match.rowId)
      return
    }
    // First reveal any already-loaded buffered entries above the current paging window.
    if hiddenTimelineCount > 0 {
      let revealCount = (frame?.visibleTimelineCount ?? workTimelinePageSize) + hiddenTimelineCount
      olderRevealRequestedCount = revealCount
      thread.updateOverlays { $0.visibleTimelineCount = revealCount }
      return
    }
    guard !pendingReplyJumpLoading else { return }
    if frame?.hasOlderHistory == true,
       pendingReplyJumpPagesLoaded < Self.maxReplyJumpOlderPages,
       let loadOlder = onLoadOlderTranscript {
      pendingReplyJumpLoading = true
      pendingReplyJumpPagesLoaded += 1
      let requestedSessionId = session.id
      let requestedTargetKey = targetKey
      Task { @MainActor in
        let result = await loadOlder()
        guard session.id == requestedSessionId, pendingReplyJumpTargetKey == requestedTargetKey else { return }
        pendingReplyJumpLoading = false
        if !result.succeeded {
          pendingReplyJumpTargetKey = nil
          pendingReplyJumpPagesLoaded = 0
          reactionToast = ADEToastMessage(text: "Original message unavailable", kind: .info)
          return
        }
        continuePendingReplyJump()
      }
      return
    }
    pendingReplyJumpTargetKey = nil
    pendingReplyJumpPagesLoaded = 0
    pendingReplyJumpLoading = false
    reactionToast = ADEToastMessage(text: "Original message unavailable", kind: .info)
  }

  @MainActor
  private func highlightAndScrollToReplyEntry(sourceEntryId: String, rowId: String) {
    highlightedReplyEntryId = sourceEntryId
    transcriptScroller.scrollToRow(id: rowId, reason: "reply-to-jump")
    ADEHaptics.light()
    Task { @MainActor in
      try? await Task.sleep(nanoseconds: 2_000_000_000)
      if highlightedReplyEntryId == sourceEntryId {
        highlightedReplyEntryId = nil
      }
    }
  }

  // MARK: - The person's reactions on CTO answers

  /// The reaction context the CTO thread's cells read; nil on every other chat.
  var assistantReactionContext: WorkAssistantReactionContext? {
    guard onReactToAssistantMessage != nil else { return nil }
    return WorkAssistantReactionContext { targetKey, current, emoji, part in
      reactToAssistantMessage(targetKey: targetKey, current: current, emoji: emoji, part: part)
    }
  }

  /// Shows the pick (or removal) at once, sends it to the chat's machine, and
  /// reverts if the machine refuses.
  @MainActor
  func reactToAssistantMessage(targetKey: String, current: String?, emoji: String?, part: WorkChatReactionPart?) {
    guard let send = onReactToAssistantMessage else { return }
    let existingOverride = assistantReactionOverrides[targetKey]
    let shown: String?
    if let part {
      if let entry = existingOverride?.parts[part.id] {
        shown = entry?.emoji
      } else {
        shown = current
      }
    } else {
      if let wholeOverride = existingOverride?.whole {
        shown = wholeOverride
      } else {
        shown = current
      }
    }
    guard shown != emoji else { return }
    var nextOverride = existingOverride ?? WorkAssistantReactionOverride()
    if let part {
      nextOverride.parts[part.id] = emoji.map { WorkAssistantPartReaction(id: part.id, quote: part.quote, emoji: $0) }
    } else {
      nextOverride.whole = .some(emoji)
    }
    assistantReactionOverrides[targetKey] = nextOverride
    ADEHaptics.light()
    Task { @MainActor in
      do {
        try await send(targetKey, emoji, part)
      } catch {
        // Only undo our own pick: a newer one may have replaced it meanwhile.
        if var live = assistantReactionOverrides[targetKey] {
          if let part {
            if live.parts[part.id]??.emoji == emoji {
              if let prev = existingOverride?.parts[part.id] {
                live.parts[part.id] = prev
              } else {
                live.parts.removeValue(forKey: part.id)
              }
            }
          } else if live.whole == .some(emoji) {
            live.whole = existingOverride?.whole
          }
          assistantReactionOverrides[targetKey] = live.isEmpty ? nil : live
        }
        ADEHaptics.error()
        reactionToast = ADEToastMessage(
          text: emoji == nil ? "Couldn't remove your reaction" : "Couldn't add your reaction",
          kind: .failure,
          detail: error.localizedDescription
        )
      }
    }
  }

  /// Drops each optimistic pick the transcript now shows itself.
  func pruneAssistantReactionOverrides() {
    guard !assistantReactionOverrides.isEmpty else { return }
    var remaining = assistantReactionOverrides
    for entry in timelinePresentation.visibleEntries {
      guard case .message(let message) = entry.payload,
            message.role == "assistant",
            let key = message.assistantReactionKey,
            var override = remaining[key] else { continue }
      if let whole = override.whole, message.assistantReaction == whole {
        override.whole = nil
      }
      for (partId, expected) in override.parts {
        let actual = message.assistantPartReactions.first(where: { $0.id == partId })?.emoji
        if actual == expected?.emoji {
          override.parts.removeValue(forKey: partId)
        }
      }
      remaining[key] = override.isEmpty ? nil : override
    }
    if remaining != assistantReactionOverrides {
      assistantReactionOverrides = remaining
    }
  }

  private func mergedPartReactions(
    _ base: [WorkAssistantPartReaction],
    overrides: [String: WorkAssistantPartReaction?]
  ) -> [WorkAssistantPartReaction] {
    guard !overrides.isEmpty else { return base }
    var result = base
    for (partId, overrideEntry) in overrides {
      if let overrideEntry {
        if let idx = result.firstIndex(where: { $0.id == partId }) {
          result[idx] = overrideEntry
        } else {
          result.append(overrideEntry)
        }
      } else {
        result.removeAll { $0.id == partId }
      }
    }
    return result
  }

  func withAssistantReactionOverride(_ message: WorkChatMessage) -> WorkChatMessage {
    guard !assistantReactionOverrides.isEmpty, message.role == "assistant",
          let key = message.assistantReactionKey,
          let override = assistantReactionOverrides[key] else { return message }
    var message = message
    if let whole = override.whole {
      message.assistantReaction = whole
    }
    if !override.parts.isEmpty {
      message.assistantPartReactions = mergedPartReactions(message.assistantPartReactions, overrides: override.parts)
    }
    return message
  }

  func withAssistantReactionOverride<Row: WorkAssistantReactionRow>(_ row: Row) -> Row {
    guard let override = row.reaction.key.flatMap({ assistantReactionOverrides[$0] }) else { return row }
    var row = row
    if let whole = override.whole {
      row.reaction.emoji = whole
    }
    if !override.parts.isEmpty && row.reaction.isLastRow {
      row.reaction.partReactions = mergedPartReactions(row.reaction.partReactions, overrides: override.parts)
    }
    return row
  }

  /// The whole answer on its own screen, via "Open full response" in the
  /// assistant message context menu. Assistant messages render whole in the
  /// transcript, so this is not a "see what was cut" affordance — it is the
  /// searchable, independently scrollable surface for a very long answer.
  @MainActor
  /// The CTO's background-tasks row stops a native helper the way its card would.
  var ctoStopHelper: (@MainActor (WorkSubagentSnapshot) async -> Void)? {
    onStopSubagentTask.map { stop in { snapshot in await stop(snapshot.taskId) } }
  }

  func openAssistantMessageFullOutput(messageId: String) {
    guard let markdown = assistantMarkdown(messageId: messageId) else { return }
    outputViewer.present(
      WorkOutputViewerRequest(title: "Response", text: markdown, kind: .text)
    )
  }

  func copyAssistantMarkdown(messageId: String) {
    guard let markdown = assistantMarkdown(messageId: messageId) else { return }
    UIPasteboard.general.string = markdown
  }

  private func assistantMarkdown(messageId: String) -> String? {
    timelineMessage(id: messageId)?.markdown
  }

  /// The transcript message with this id, from what is shown first.
  func timelineMessage(id messageId: String) -> WorkChatMessage? {
    for entry in visibleTimeline.reversed() {
      if case .message(let message) = entry.payload,
         message.id == messageId {
        return message
      }
    }
    for entry in timelineSnapshot.timeline.reversed() {
      if case .message(let message) = entry.payload,
         message.id == messageId {
        return message
      }
    }
    return nil
  }

  /// The selection sheet for one message: select any range, copy it, or (on
  /// a finished agent reply whose host takes comments) comment on it.
  @ViewBuilder
  func messageTextSelectionSheet(_ intent: WorkMessageTextSelectionIntent) -> some View {
    if let message = timelineMessage(id: intent.messageId) {
      let isAssistant = message.role == "assistant"
      let preview = isAssistant
        ? (message.assistantPreview ?? workAssistantMessagePreview(message.markdown))
        : nil
      let isStreaming = message.id == streamingAssistantMessageId
      let createComment = isAssistant ? onCreateThreadComment : nil
      let commentKey = createComment != nil && !isStreaming ? message.threadCommentKey : nil
      let unavailableReason: String? = {
        guard createComment != nil else { return nil }
        if isStreaming { return "You can comment once the reply finishes." }
        if message.threadCommentKey == nil { return "This reply can't take comments." }
        return nil
      }()
      WorkMessageTextSelectionSheet(
        intent: intent,
        markdown: preview?.text ?? workTextWithoutLeadingThreadReview(message.markdown),
        monospaced: preview?.usesMonospacedRendering ?? false,
        commentKey: commentKey,
        commentUnavailableReason: unavailableReason,
        onCreateComment: createComment,
        onCommentAdded: {
          reactionToast = ADEToastMessage(
            text: "Comment added",
            kind: .success,
            detail: "It goes with your next message."
          )
        }
      )
      .presentationDragIndicator(.visible)
    } else {
      ContentUnavailableView(
        "Message not found",
        systemImage: "text.badge.xmark",
        description: Text("This message is no longer in the thread.")
      )
      .presentationDetents([.medium])
    }
  }

  @ViewBuilder
  func timelineEntryView(
    for entry: WorkTimelineEntry,
    streamingAssistantMessageId: String?,
    maxUserBubbleWidth: CGFloat?
  ) -> some View {
    switch entry.payload {
    case .message(let message):
      WorkChatMessageBubble(
        message: withAssistantReactionOverride(message),
        isStreaming: message.id == streamingAssistantMessageId,
        maxUserBubbleWidth: maxUserBubbleWidth,
        onRunUnprocessed: onRunUnprocessedMessage,
        onEditUnprocessed: onEditUnprocessedMessage,
        onDismissUnprocessed: onDismissUnprocessedMessage,
        onOpenFullOutput: { openAssistantMessageFullOutput(messageId: message.id) },
        onTapReplyTo: { targetKey in jumpToReplyTarget(targetKey) }
      )
      .equatable()
    case .toolCard(let toolCard):
      timelineToolCard(toolCard, entryId: entry.id)
    case .eventCard(let card) where ctoLive != nil && ctoThreadHidesCard(card):
      // The CTO thread keeps its plumbing out of sight (as on desktop).
      EmptyView()
    case .eventCard(let card):
      timelineEventCard(card, entryId: entry.id)
    case .adeCard(let card):
      // The resume pill owns the usage-limit story once the host computes one.
      // Leaving the quota card up beside it would state the same fact twice, in
      // two different tones, with two different sets of buttons.
      if card.isHiddenAfterDismiss
        || (card.variant == "claude_session_quota" && chatSummaryContext.usageLimitResume != nil) {
        EmptyView()
      } else if card.variant == WorkMcpAppLimits.cardVariant {
        // An MCP App: the page a server ships with a tool, run in a web view
        // of its own. Where this phone cannot run it, its fallback text stands.
        WorkMcpAppCardView(card: card)
      } else if card.variant == cloudTierRequestVariant {
        // An agent's size request: the person answers it here, on the chat's own machine.
        // A same-machine quick look at another project's chat reads it only, as its sign-in card.
        WorkCloudTierRequestCard(card: card, sessionId: session.id, canAct: providerSignInAllowed)
      } else if card.variant == "lane_setup", let launchStore = SyncService.shared?.chatLaunchStore {
        // The instant-lane setup record. Rendered from the live launch snapshot
        // while this device holds one, from the card's own rows otherwise.
        WorkLaneSetupTranscriptCard(card: card, store: launchStore)
      } else {
        WorkAdeCardView(
          card: card,
          // Live for its own turn, one line ("CI · PR #490  18✓ 3✕") after.
          isExpanded: cardIsExpanded(card.id, entryId: entry.id, keepsOpenWhileLive: true),
          onToggle: { toggleCard(card.id, entryId: entry.id, keepsOpenWhileLive: true) },
          onAction: card.variant == "claude_session_quota"
            ? { action in
              if action.id == "fork-local" {
                Task { await onForkChatInLane?() }
              }
            }
            : nil
        )
        .equatable()
      }
    case .commandCard(let commandCard):
      WorkCommandCardView(
        card: commandCard,
        isExpanded: cardIsExpanded(commandCard.id, entryId: entry.id),
        onToggle: { toggleCard(commandCard.id, entryId: entry.id) }
      )
      .equatable()
    case .fileChangeCard(let fileChangeCard):
      WorkFileChangeCardView(
        card: fileChangeCard,
        isExpanded: cardIsExpanded(fileChangeCard.id, entryId: entry.id),
        onToggle: { toggleCard(fileChangeCard.id, entryId: entry.id) }
      )
      .equatable()
    case .subagent(let row) where ctoLive != nil && row.kind != .backgroundCommand:
      // The CTO thread draws what it started as quiet rows, not cards (as on desktop).
      let tracked = row.snapshot.turnId.flatMap { ctoTurnTrackedSpawns.trackedByTurnAndSession[$0] } ?? [:]
      CtoSpawnRowsView(rows: [row], sessionProvider: chatSummaryContext.provider, onOpen: onSelectSubagent, onStop: ctoStopHelper, onOpenDetail: onOpenSubagentDetail, childTitle: childChatTitle, trackedBySessionId: tracked, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent)
    case .subagentGrid(let model) where ctoLive != nil:
      let tracked = model.rows.first?.snapshot.turnId.flatMap { ctoTurnTrackedSpawns.trackedByTurnAndSession[$0] } ?? [:]
      CtoSpawnRowsView(rows: model.rows, sessionProvider: chatSummaryContext.provider, onOpen: onSelectSubagent, onStop: ctoStopHelper, onOpenDetail: onOpenSubagentDetail, childTitle: childChatTitle, trackedBySessionId: tracked, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent)
    case .subagentStoppedGroup(let model) where ctoLive != nil:
      // A run of stopped children stays spawn rows, not a "N agents stopped" card.
      let tracked = model.rows.first?.snapshot.turnId.flatMap { ctoTurnTrackedSpawns.trackedByTurnAndSession[$0] } ?? [:]
      CtoSpawnRowsView(rows: model.rows, sessionProvider: chatSummaryContext.provider, onOpen: onSelectSubagent, onStop: ctoStopHelper, onOpenDetail: onOpenSubagentDetail, childTitle: childChatTitle, trackedBySessionId: tracked, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent)
    case .subagent(let row):
      WorkSubagentTimelineRowView(
        row: row,
        onStop: onStopSubagentTask.map { stop in
          { snapshot in await stop(snapshot.taskId) }
        }
      )
    case .subagentGrid(let model):
      WorkSubagentTimelineGridView(
        model: model,
        onStop: onStopSubagentTask.map { stop in
          { snapshot in await stop(snapshot.taskId) }
        }
      )
    case .subagentStoppedGroup(let model):
      WorkSubagentStoppedGroupCardView(
        model: model,
        isExpanded: cardIsExpanded(model.id, entryId: entry.id),
        onToggle: { toggleCard(model.id, entryId: entry.id) }
      )
    case .toolGroup(let group) where ctoLive != nil:
      // The CTO thread draws its state changes as chips; every other tool
      // call stays behind the working line and the activity sheet. A group
      // with no chip is not a row at all (`ctoThreadEntries`).
      let suppressed = group.turnId.flatMap { ctoTurnTrackedSpawns.suppressedSessionIdsByTurn[$0] }
      let tracked = group.turnId.flatMap { ctoTurnTrackedSpawns.trackedByTurnAndSession[$0] } ?? [:]
      let chips = ctoChips(for: group.members, suppressedTrackedSessionIds: suppressed)
      if !chips.isEmpty {
        CtoToolChipsRow(chips: chips, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent, onOpenRemote: onOpenRemoteSpawnedChat, trackedBySessionId: tracked)
      }
    case .toolGroup(let group):
      timelineToolGroup(group, entryId: entry.id)
    case .changedFiles(let group):
      timelineChangedFiles(group, entryId: entry.id)
    case .proof(let artifacts):
      timelineProof(artifacts)
    case .turnEndMarker(let marker) where ctoLive != nil:
      // The CTO thread: no time or token line, only what changed.
      let suppressed = ctoTurnTrackedSpawns.suppressedSessionIdsByTurn[marker.turnId]
      let tracked = ctoTurnTrackedSpawns.trackedByTurnAndSession[marker.turnId] ?? [:]
      let chips = ctoChips(for: turnToolActivity.completedByTurnId[marker.turnId]?.members ?? [], suppressedTrackedSessionIds: suppressed)
      if !chips.isEmpty {
        CtoToolChipsRow(chips: chips, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent, onOpenRemote: onOpenRemoteSpawnedChat, trackedBySessionId: tracked)
      }
    case .turnEndMarker(let marker):
      WorkTurnEndMarkerView(
        marker: marker,
        work: marker.workSummaryInFold ? .none : turnWorkDisclosure(turnKey: marker.turnId),
        onToggleWork: { toggleTurnWork($0, turnKey: marker.turnId) },
        onToggleWorkItem: { toggleTurnWorkItem($0, turnKey: marker.turnId) },
        onOpenProof: { openProofDrawer(.turn(marker.proofArtifacts)) }
      )
    case .turnFold(let model):
      let activityKey = model.turnEndTurnId ?? model.turnId
      WorkTurnFoldRow(
        model: ctoLive != nil ? ctoFoldModel(model, activity: turnToolActivity.completedByTurnId[activityKey]) : model,
        work: model.isExpanded ? turnWorkDisclosure(turnKey: activityKey) : .none,
        onToggleWork: { toggleTurnWork($0, turnKey: activityKey) },
        onToggleWorkItem: { toggleTurnWorkItem($0, turnKey: activityKey) },
        onOpenProof: { openProofDrawer(.turn(ids: model.proofArtifactIds)) }
      ) {
        toggleCard(model.id, entryId: entry.id)
      }
    case .backgroundJob(let job):
      WorkBackgroundJobLineView(job: job)
    case .backgroundJobRun(let run):
      WorkBackgroundJobRunView(
        model: run,
        isExpanded: cardIsExpanded(run.id, entryId: entry.id),
        onToggle: { toggleCard(run.id, entryId: entry.id) }
      )
    case .scheduledWork(let snapshot):
      WorkScheduledWorkLineView(snapshot: snapshot)
    case .ctoNotes(let notes):
      CtoNotesLine(model: notes, accent: ctoLive?.look.ctoAccent ?? ADEColor.ctoAccent, live: ctoLive)
    case .pendingQuestion(let question):
      // When offline, still render the card in a disabled (busy) state so the
      // transcript keeps its full context; the top-right gear icon already
      // communicates that the host is unreachable, so an extra "Reconnect to
      // respond" banner here would be redundant noise.
      WorkStructuredQuestionCard(
        question: question,
        busy: actionInFlight || !pendingInputAnswerable,
        onSelectOption: { option, freeform in
          await runSessionAction { () async -> Bool in
            await onRespondToQuestion(
              question.id,
              question.questionId,
              .string(option.value),
              freeform
            )
            return errorMessage == nil
          }
        },
        onSubmitAll: { answers, freeform in
          await runSessionAction { () async -> Bool in
            await onSubmitQuestionAnswers(question.id, answers, freeform)
            return errorMessage == nil
          }
        },
        onDecline: {
          await runSessionAction { () async -> Bool in
            await onDeclineQuestion(question.id)
            return errorMessage == nil
          }
        },
        onDismiss: timelineQuestionDismissHandler(question.id, dismissible: question.dismissible),
        onFreeformFocusChange: { focused in
          guard focused else { return }
          // Wait for the keyboard to start animating in so the transcript's
          // bottom inset is updated before we ask it to bring the focused card
          // above the keyboard.
          Task { @MainActor in
            try? await Task.sleep(nanoseconds: 300_000_000)
            transcriptScroller.scrollRowIntoView(
              id: entry.id,
              reason: "question-freeform-focus"
            )
          }
        },
        fallbackProvider: chatSummaryContext.provider,
        maxCardHeight: workInlinePendingInputMaxHeight(
          transcriptViewportHeight: transcriptVisibleHeight
        )
      )
      .id("pending-question-\(question.id)")
    case .pendingPermission(let permission):
      WorkPermissionCard(
        permission: permission,
        busy: actionInFlight || !pendingInputAnswerable,
        onDecision: { decision in
          await runSessionAction {
            await onRespondToPermission(permission.id, decision)
          }
        }
      )
    case .pendingPlanApproval:
      EmptyView()
    case .pendingModelSelection(let request):
      WorkModelSelectionPendingCard(
        request: request,
        busy: actionInFlight || !pendingInputAnswerable,
        onConfirm: { selectionJSON in
          await runSessionAction {
            await onSubmitQuestionAnswers(
              request.id,
              ["selection": .string(selectionJSON)],
              nil
            )
          }
        },
        onCancel: {
          await runSessionAction {
            await onDeclineQuestion(request.id)
          }
        }
      )
    }
  }

  @ViewBuilder
  func timelineToolGroup(_ group: WorkToolGroupModel, entryId: String) -> some View {
    if !group.computerUseActions.isEmpty {
      WorkComputerUseRunView(
        actions: group.computerUseActions,
        compactAll: group.computerUseCompact
      )
    } else {
      toolCallsPanel(group, entryId: entryId)
    }
  }

  @ViewBuilder
  private func toolCallsPanel(_ group: WorkToolGroupModel, entryId: String) -> some View {
    WorkToolCallsPanelView(
      group: group,
      isExpanded: cardIsExpanded(group.id, entryId: entryId),
      onToggle: { toggleCard(group.id, entryId: entryId) },
      expandedMemberIds: cardExpansion.expandedIds,
      onToggleMember: { memberId in toggleNestedCard(memberId) }
    )
  }

  @ViewBuilder
  func timelineChangedFiles(_ group: WorkChangedFilesGroupModel, entryId: String) -> some View {
    WorkChangedFilesPanelView(
      group: group,
      isExpanded: cardIsExpanded(group.id, entryId: entryId),
      onToggle: { toggleCard(group.id, entryId: entryId) },
      expandedFileIds: cardExpansion.expandedIds,
      onToggleFile: { fileId in toggleNestedCard(fileId) },
      onUndo: nil
    )
  }

  @ViewBuilder
  func timelineToolCard(_ toolCard: WorkToolCardModel, entryId: String) -> some View {
    WorkToolCardView(
      toolCard: toolCard,
      isExpanded: cardIsExpanded(toolCard.id, entryId: entryId),
      onToggle: { toggleCard(toolCard.id, entryId: entryId) },
      onOpenFile: { path in
        Task { await onOpenFile(path) }
      },
      onOpenPr: { prNumber in
        Task { await onOpenPr(prNumber) }
      }
    )
    .equatable()
  }

  @ViewBuilder
  func timelineEventCard(_ card: WorkEventCardModel, entryId: String) -> some View {
    if card.kind == "reasoning" {
      WorkReasoningCard(
        card: card,
        isLive: isReasoningLive(card),
        isExpanded: cardIsExpanded(card.id, entryId: entryId),
        onToggle: { toggleCard(card.id, entryId: entryId) }
      )
    } else if card.kind == "plan" {
      WorkProposedPlanCard(
        card: card,
        // A plan being written is the one thing the reader is watching, so it
        // stays open for its own turn and folds to `Plan · 4/7` after.
        isExpanded: cardIsExpanded(card.id, entryId: entryId, keepsOpenWhileLive: true),
        onToggle: { toggleCard(card.id, entryId: entryId, keepsOpenWhileLive: true) }
      )
    } else if card.kind == "taskList" {
      WorkTaskListCard(
        card: card,
        isExpanded: cardIsExpanded(card.id, entryId: entryId),
        onToggle: { toggleCard(card.id, entryId: entryId) }
      )
    } else if card.kind == "question" {
      WorkResolvedQuestionCard(card: card, fallbackProvider: chatSummaryContext.provider)
    } else if card.kind == "planApproval" {
      WorkResolvedPlanCard(card: card, fallbackProvider: chatSummaryContext.provider)
    } else if card.kind == "approval" {
      WorkResolvedApprovalChip(card: card, fallbackProvider: chatSummaryContext.provider)
    } else if card.kind == "autoApproval", let review = card.autoReview {
      WorkAutoReviewRow(
        review: review,
        approveEnabled: pendingInputAnswerable,
        onApproveAnyway: { itemId in
          await runSessionAction {
            await onApproveRequest(itemId, .accept, nil)
          }
        }
      )
    } else if card.kind == "codexRecovery" {
      WorkCodexRecoveryCardView(
        card: card,
        sessionId: card.recoverySessionId ?? session.id,
        enabled: isLive,
        onRecover: onRecoverCodexTurn
      )
    } else if card.kind == "modelHandoff", card.metadata.count == 2 {
      WorkModelHandoffDivider(
        fromProvider: card.metadata[0],
        toProvider: card.metadata[1],
        // The card title doubles as the divider's accessibility label.
        accessibilityLabel: card.title
      )
    } else if card.kind == "ctoFresh" {
      CtoFreshContextDivider()
    } else if card.kind == "ctoLearned", let learned = card.ctoLearned {
      CtoNotesLine(model: CtoNotesModel(learned: [learned]), accent: ctoLive?.look.ctoAccent ?? ADEColor.accent, live: ctoLive)
    } else if card.kind == "resetCredit" {
      WorkResetCreditNoticeView(card: card)
    } else if card.kind == "rootFullAccess" {
      WorkRootFullAccessNoticeView(card: card, sessionId: session.id)
    } else if card.kind == "turnDiagnostics" {
      WorkTurnDiagnosticsDisclosureView(
        card: card,
        isExpanded: cardIsExpanded(card.id, entryId: entryId),
        onToggle: { toggleCard(card.id, entryId: entryId) }
      )
    } else {
      WorkEventCardView(
        card: card,
        onOpenFile: { path in Task { await onOpenFile(path) } },
        onOpenPr: { number in Task { await onOpenPr(number) } },
        onCompact: { Task {
          if await onSend("/compact", [], .queue) {
            errorMessage = nil
          } else if errorMessage == nil {
            errorMessage = "Couldn’t start compacting. Try again."
          }
        } }
      )
      .equatable()
    }
  }

  /// Reasoning is "live" when the session is streaming AND this is the most
  /// recent reasoning entry in the transcript. Everything older collapses.
  func isReasoningLive(_ card: WorkEventCardModel) -> Bool {
    guard frame?.isReasoningLive == true else { return false }
    return card.id == frame?.latestReasoningCardId
  }

  /// Proof filed mid-turn, as one quiet count line (desktop's inline
  /// `ChatProofCount`). The pictures live on the rows that filed them and in
  /// the drawer, which the line opens narrowed to these records.
  func timelineProof(_ artifacts: [ComputerUseArtifactSummary]) -> some View {
    HStack(spacing: 0) {
      WorkProofCountLink(count: artifacts.count, onOpen: { openProofDrawer(.turn(artifacts)) })
      Spacer(minLength: 0)
    }
    // The link keeps a 44pt tap target; drawn on its own row that target
    // plus the thread's row gap left the line ~60pt under the turn's meta
    // line, reading as orphaned. Let the target overlap the gap instead.
    .padding(.vertical, -16)
  }

  /// Opens the proof drawer, narrowed to `focus` when a thread link names the
  /// records it counted. Dismissing the drawer clears the focus.
  func openProofDrawer(_ focus: WorkProofDrawerFocus? = nil) {
    proofDrawerFocus = focus
    artifactDrawerPresented = true
  }
}

/// `3 files changed +12 −4` for a turn's files row.
func workTurnFileStat(_ files: WorkChangedFilesGroupModel?) -> (count: Int, additions: Int, deletions: Int)? {
  guard let files, !files.files.isEmpty else { return nil }
  return (
    files.files.count,
    files.files.reduce(0) { $0 + $1.additions },
    files.files.reduce(0) { $0 + $1.deletions }
  )
}

struct WorkTurnToolActivityIndex: Equatable {
  let completedByTurnId: [String: WorkToolGroupModel]
  let completedFilesByTurnId: [String: WorkChangedFilesGroupModel]
  /// Timeline row ids (`.toolGroup` / `.changedFiles`) flushed into a
  /// turn-end sheet. Presentation hides those exact rows, never a global
  /// member-id or path set that would also swallow an orphan cluster.
  let claimedInlineGroupIds: Set<String>
  /// Row ids of the tool rows after the last turn end: the running turn's,
  /// hidden while the chat streams (the working indicator lists them).
  var activeInlineGroupIds: Set<String> = []
  let active: WorkToolGroupModel?

  static let empty = WorkTurnToolActivityIndex(
    completedByTurnId: [:],
    completedFilesByTurnId: [:],
    claimedInlineGroupIds: [],
    active: nil
  )
}

enum WorkToolActivitySheetSelection: Identifiable, Equatable {
  case active
  case completed(String)

  var id: String {
    switch self {
    case .active:
      return "active"
    case .completed(let turnId):
      return "completed:\(turnId)"
    }
  }
}

func workTurnToolActivityIndex(from entries: [WorkTimelineEntry]) -> WorkTurnToolActivityIndex {
  var completed: [String: WorkToolGroupModel] = [:]
  var completedFiles: [String: WorkChangedFilesGroupModel] = [:]
  var claimedInlineGroupIds = Set<String>()
  var pendingMembers: [WorkToolGroupMember] = []
  var pendingFiles: [WorkChangedFileEntry] = []
  var pendingGroupIds: [String] = []
  var currentUserTurnId: String?

  func mergedGroup(id: String, members: [WorkToolGroupMember]) -> WorkToolGroupModel? {
    var seen = Set<String>()
    let unique = members.filter { seen.insert($0.id).inserted }
    guard !unique.isEmpty else { return nil }
    return WorkToolGroupModel(id: id, members: unique)
  }

  func mergedFiles(id: String, files: [WorkChangedFileEntry]) -> WorkChangedFilesGroupModel? {
    var byPath: [String: WorkChangedFileEntry] = [:]
    var order: [String] = []
    for file in files {
      if let existing = byPath[file.path] {
        let richerDiff = file.diff.count > existing.diff.count ? file.diff : existing.diff
        let status: WorkToolCardStatus = (file.status == .running || existing.status == .running)
          ? .running
          : file.status
        byPath[file.path] = WorkChangedFileEntry(
          id: existing.id,
          path: existing.path,
          kind: file.kind,
          additions: existing.additions + file.additions,
          deletions: existing.deletions + file.deletions,
          diff: richerDiff,
          status: status
        )
      } else {
        order.append(file.path)
        byPath[file.path] = file
      }
    }
    let unique = order.compactMap { byPath[$0] }
    guard !unique.isEmpty else { return nil }
    return WorkChangedFilesGroupModel(id: id, files: unique)
  }

  func clearPending() {
    pendingMembers.removeAll(keepingCapacity: true)
    pendingFiles.removeAll(keepingCapacity: true)
    pendingGroupIds.removeAll(keepingCapacity: true)
  }

  for entry in entries {
    switch entry.payload {
    case .message(let message) where message.role.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "user":
      let turnId = message.turnId?.trimmingCharacters(in: .whitespacesAndNewlines)
      let normalizedTurnId = turnId.flatMap { $0.isEmpty ? nil : $0 }
      let steerId = message.steerId?.trimmingCharacters(in: .whitespacesAndNewlines)
      let isFollowUp = steerId?.isEmpty == false
      if normalizedTurnId != currentUserTurnId || (normalizedTurnId == nil && !isFollowUp) {
        clearPending()
      }
      currentUserTurnId = normalizedTurnId
    case .toolGroup(let group):
      pendingMembers.append(contentsOf: group.members)
      pendingGroupIds.append(entry.id)
    case .changedFiles(let group):
      pendingFiles.append(contentsOf: group.files)
      pendingGroupIds.append(entry.id)
    case .turnEndMarker(let marker):
      if let group = mergedGroup(id: "turn-activity:\(marker.turnId)", members: pendingMembers) {
        completed[marker.turnId] = group
      }
      if let files = mergedFiles(id: "turn-files:\(marker.turnId)", files: pendingFiles) {
        completedFiles[marker.turnId] = files
      }
      claimedInlineGroupIds.formUnion(pendingGroupIds)
      clearPending()
      currentUserTurnId = nil
    default:
      continue
    }
  }

  return WorkTurnToolActivityIndex(
    completedByTurnId: completed,
    completedFilesByTurnId: completedFiles,
    claimedInlineGroupIds: claimedInlineGroupIds,
    activeInlineGroupIds: Set(pendingGroupIds),
    active: mergedGroup(id: "turn-activity:active", members: pendingMembers)
  )
}

struct WorkAssistantMarkdownBlockRow: View, Equatable {
  let model: WorkAssistantMarkdownBlockRenderModel
  let onCopyMessage: () -> Void
  let onOpenFullOutput: () -> Void
  var onTapReplyTo: (@MainActor (String) -> Void)? = nil
  /// The CTO thread: picks the person's reaction on this answer. Nil elsewhere.
  @Environment(\.workAssistantReactions) private var assistantReactions
  @Environment(\.workReplyJump) private var replyJump

  /// The closures are excluded on purpose: they are rebuilt on every parent
  /// body pass and never change what is drawn.
  static func == (lhs: WorkAssistantMarkdownBlockRow, rhs: WorkAssistantMarkdownBlockRow) -> Bool {
    lhs.model == rhs.model
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let replyTo = model.replyTo {
        WorkReplyToIndicatorView(replyTo: replyTo) {
          if let onTapReplyTo {
            onTapReplyTo(replyTo.targetKey)
          } else {
            replyJump?.jump(replyTo.targetKey)
          }
        }
      }
      WorkMarkdownBlockView(
        block: model.block,
        isStreamingTail: model.isStreamingTail,
        isMessageStreaming: model.isMessageStreaming
      )
      .environment(\.workSceneMessageId, model.messageId)
      .frame(maxWidth: .infinity, alignment: .leading)
      .workAssistantMessageContextMenu(
        messageId: model.messageId,
        block: model.block,
        onCopy: onCopyMessage,
        onOpenFullOutput: onOpenFullOutput,
        linkTexts: model.block.kind.inlineTexts,
        reaction: model.reaction,
        onReact: assistantReactions?.picker(for: model.reaction)
      )
      .workAssistantReactionFooter(model.reaction, onReact: assistantReactions?.picker(for: model.reaction))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .adeInspectable(
      "Work.Chat.MessageBubble.Assistant.Block",
      metadata: [
        "messageId": model.messageId,
        "turnId": model.turnId ?? "",
        "itemId": model.itemId ?? "",
        "blockId": model.block.id
      ]
    )
  }
}

struct WorkAssistantMonospacedRow: View, Equatable {
  let model: WorkAssistantMonospacedRenderModel
  let onCopyMessage: () -> Void
  let onOpenFullOutput: () -> Void
  var onTapReplyTo: (@MainActor (String) -> Void)? = nil
  /// The CTO thread: picks the person's reaction on this answer. Nil elsewhere.
  @Environment(\.workAssistantReactions) private var assistantReactions
  @Environment(\.workReplyJump) private var replyJump

  /// The closures are excluded on purpose: they are rebuilt on every parent
  /// body pass and never change what is drawn.
  static func == (lhs: WorkAssistantMonospacedRow, rhs: WorkAssistantMonospacedRow) -> Bool {
    lhs.model == rhs.model
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let replyTo = model.replyTo {
        WorkReplyToIndicatorView(replyTo: replyTo) {
          if let onTapReplyTo {
            onTapReplyTo(replyTo.targetKey)
          } else {
            replyJump?.jump(replyTo.targetKey)
          }
        }
      }
      WorkAssistantMonospacedPreview(text: model.text)
        .accessibilityLabel(model.accessibilityLabel)
        .workAssistantMessageContextMenu(
          messageId: model.messageId,
          onCopy: onCopyMessage,
          onOpenFullOutput: onOpenFullOutput,
          reaction: model.reaction,
          onReact: assistantReactions?.picker(for: model.reaction)
        )
        .workAssistantReactionFooter(model.reaction, onReact: assistantReactions?.picker(for: model.reaction))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .adeInspectable(
      "Work.Chat.MessageBubble.Assistant.Monospace",
      metadata: [
        "messageId": model.messageId,
        "turnId": model.turnId ?? "",
        "itemId": model.itemId ?? ""
      ]
    )
  }
}

// MARK: - Consolidated pending-input strip

extension WorkChatSessionView {
  /// Single consolidated pending-input strip pinned above the composer, matching
  /// the desktop approval card. Replaces the previous split of plan/approval
  /// composer strips plus inline question/permission/model-selection transcript
  /// cards: it renders the current (primary) request, shows a "Request 1 of N"
  /// header and an "Accept all" affordance once more than one request is queued,
  /// and advances to the next request as each is answered (via the optimistic
  /// removal path). Plan-approval keeps its existing compact strip body inside
  /// the switch; only its placement changes.
  /// Composer-anchored section wrapper. Type-erasing the optional pending strip
  /// at a property boundary keeps `composerInset` / `body` under the Swift
  /// type-inference budget (the inline `if let` version tipped `body` over).
  /// The optimistic-answer reconcile also lives here rather than on the giant
  /// `body` VStack — this section is always mounted (it renders empty content
  /// when no request is pending), so the `onChange` stays active while keeping
  /// `body`'s modifier chain small enough to type-check.
  var consolidatedPendingStripSection: some View {
    Group {
      if let primaryPendingInput {
        consolidatedPendingInputStrip(primaryPendingInput)
          .id("pending-strip-\(primaryPendingInput.id)")
      }
    }
    .onChange(of: canonicalPendingInputSignature) { _, _ in
      reconcileOptimisticallyAnsweredInputs()
    }
  }

  @ViewBuilder
  func consolidatedPendingInputStrip(_ item: WorkPendingInputItem) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if pendingInputCollapsed {
        pendingInputCollapsedPill(item)
      } else {
        pendingInputQueueHeader
        pendingInputAskers(primary: item)
        consolidatedPendingInputBody(item)
      }
    }
    .animation(.smooth(duration: 0.22), value: pendingInputCollapsed)
  }

  /// "Request 1 of N" + optional "Accept all" + the minimize control. Previously
  /// this row only rendered for queued requests; it is now always present
  /// because it carries the minimize affordance, which every gate needs.
  @ViewBuilder
  private var pendingInputQueueHeader: some View {
    HStack(spacing: 8) {
      if pendingInputCount > 1 {
        Text("Request 1 of \(pendingInputCount)")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .accessibilityLabel("Request 1 of \(pendingInputCount) pending.")
      }
      Spacer(minLength: 0)
      if canAcceptAllPendingInputs {
        Button {
          Task { await acceptAllPendingInputs() }
        } label: {
          Text("Accept all")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.accent)
        }
        .buttonStyle(.plain)
        .disabled(actionInFlight || !pendingInputAnswerable)
        .accessibilityLabel("Accept all \(acceptAllSweepableInputs.count) pending approvals")
      }
      Button {
        pendingInputCollapsed = true
      } label: {
        Image(systemName: "chevron.down")
          .font(.caption2.weight(.bold))
          .foregroundStyle(ADEColor.textSecondary)
          .frame(width: 26, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Minimize request")
      .accessibilityHint("Keeps the request open so you can scroll the conversation.")
    }
    .padding(.horizontal, 4)
    .frame(minHeight: 22)
  }

  /// Who asks: the open card's subagent ("Reviewer asks"), and with several
  /// cards waiting, everyone waiting — three names, then "+N more". Desktop
  /// parity: `PendingInputStack`.
  @ViewBuilder
  private func pendingInputAskers(primary item: WorkPendingInputItem) -> some View {
    let subagents = timelineSnapshot.pendingInputQueue.subagentByItemId
    let names = pendingInputs.map { subagents[$0.itemId]?.name ?? "Main agent" }
    if let primaryName = subagents[item.itemId]?.name {
      Text("\(primaryName) asks")
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .padding(.horizontal, 4)
        .accessibilityLabel("Subagent \(primaryName) asks")
    }
    if names.count > 1 {
      let shown = names.prefix(3).joined(separator: " · ")
      let more = names.count > 3 ? " +\(names.count - 3) more" : ""
      Text("Waiting: \(shown)\(more)")
        .font(.caption2)
        .foregroundStyle(ADEColor.textMuted)
        .lineLimit(1)
        .padding(.horizontal, 4)
    }
  }

  /// Minimized state: a single tappable line that keeps the gate visible (and
  /// says what it is) while giving the transcript the screen back.
  @ViewBuilder
  private func pendingInputCollapsedPill(_ item: WorkPendingInputItem) -> some View {
    let provider = workPendingInputProvider(item) ?? chatSummaryContext.provider
    let accent = ADEColor.providerChatAccent(for: provider)
    let summary = workPendingInputCollapsedSummary(item)
    Button {
      pendingInputCollapsed = false
    } label: {
      HStack(spacing: 8) {
        WorkProviderBareLogo(
          provider: provider,
          fallbackSymbol: providerIcon(provider),
          tint: accent,
          size: 15
        )
        Text(summary)
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 4)
        if pendingInputCount > 1 {
          Text("\(pendingInputCount)")
            .font(.caption2.weight(.bold))
            .foregroundStyle(accent)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(accent.opacity(0.16), in: Capsule())
        }
        Image(systemName: "chevron.up")
          .font(.caption2.weight(.bold))
          .foregroundStyle(ADEColor.textSecondary)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(ADEColor.surfaceBackground.opacity(0.7), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .stroke(accent.opacity(0.35), lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(summary). Minimized.")
    .accessibilityHint("Expand to answer.")
  }

  /// The Dismiss handler for a question card in the timeline, or nil when the
  /// host did not mark it dismissible or no dismiss action is wired. Built here
  /// rather than as a `cond ? { … } : nil` argument: a multi-statement async
  /// closure inside a ternary, inside a large builder body, is exactly the
  /// expression the type checker gives up on ("failed to produce diagnostic").
  private func timelineQuestionDismissHandler(
    _ questionId: String,
    dismissible: Bool
  ) -> (@MainActor () async -> Bool)? {
    guard dismissible, let dismiss = onDismissQuestion else { return nil }
    return {
      await runSessionAction { () async -> Bool in
        await dismiss(questionId)
        return errorMessage == nil
      }
    }
  }

  /// Same as above for the consolidated pending-input strip, where the answer
  /// goes through the optimistic dispatch path.
  private func pendingQuestionDismissHandler(
    _ itemId: String,
    dismissible: Bool
  ) -> (@MainActor () async -> Bool)? {
    guard dismissible, let dismiss = onDismissQuestion else { return nil }
    return {
      await dispatchPendingInputAnswer(itemId: itemId) {
        await dismiss(itemId)
      }
    }
  }

  @ViewBuilder
  private func consolidatedPendingInputBody(_ item: WorkPendingInputItem) -> some View {
    // The question card budgets itself (its footer has to stay pinned outside
    // the scroll region); every other kind is capped by the shared wrapper.
    if case .question = item {
      pendingInputCard(item)
    } else {
      WorkPendingInputHeightBoundedCard(maxHeight: pendingInputMaxHeight) {
        pendingInputCard(item)
      }
    }
  }

  @ViewBuilder
  private func pendingInputCard(_ item: WorkPendingInputItem) -> some View {
    switch item {
    case .planApproval(let model):
      WorkPlanComposerStrip(
        plan: model,
        busy: actionInFlight || !pendingInputAnswerable,
        fallbackProvider: chatSummaryContext.provider,
        onDecision: { decision, feedback in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onApproveRequest(model.id, decision, feedback)
          }
        },
        onImplementInNewChat: model.canImplementInNewChat && onImplementPlanInNewChat != nil
          ? { startPlanHandoffFromCard(itemId: model.id) }
          : nil
      )
    case .approval(let model):
      WorkApprovalComposerStrip(
        approval: model,
        busy: actionInFlight || !pendingInputAnswerable,
        fallbackProvider: chatSummaryContext.provider,
        onDecision: { decision in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onApproveRequest(model.id, decision, nil)
          }
        }
      )
    case .permission(let model):
      WorkPermissionCard(
        permission: model,
        busy: actionInFlight || !pendingInputAnswerable,
        onDecision: { decision in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onRespondToPermission(model.id, decision)
          }
        }
      )
    case .question(let model):
      WorkStructuredQuestionCard(
        question: model,
        busy: actionInFlight || !pendingInputAnswerable,
        onSelectOption: { option, freeform in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onRespondToQuestion(
              model.id,
              model.questionId,
              .string(option.value),
              freeform
            )
          }
        },
        onSubmitAll: { answers, freeform in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onSubmitQuestionAnswers(model.id, answers, freeform)
          }
        },
        onDecline: {
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onDeclineQuestion(model.id)
          }
        },
        onDismiss: pendingQuestionDismissHandler(model.id, dismissible: model.dismissible),
        fallbackProvider: chatSummaryContext.provider,
        maxCardHeight: pendingInputMaxHeight
      )
    case .modelSelection(let model):
      WorkModelSelectionPendingCard(
        request: model,
        busy: actionInFlight || !pendingInputAnswerable,
        onConfirm: { selectionJSON in
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onSubmitQuestionAnswers(
              model.id,
              ["selection": .string(selectionJSON)],
              nil
            )
          }
        },
        onCancel: {
          await dispatchPendingInputAnswer(itemId: model.id) {
            await onDeclineQuestion(model.id)
          }
        }
      )
    }
  }

  /// The plan card's "Implement in a new chat": one handoff, run as this card's
  /// own action so the optimistic answer, the error line and the action-in-flight
  /// lock behave exactly as they do for Approve.
  private func startPlanHandoffFromCard(itemId: String) {
    guard let handler = onImplementPlanInNewChat else { return }
    Task<Void, Never> { @MainActor in
      _ = await dispatchPendingInputAnswer(itemId: itemId) {
        await handler(itemId)
      }
    }
  }
}
