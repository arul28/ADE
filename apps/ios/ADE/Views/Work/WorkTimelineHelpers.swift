import SwiftUI
import UIKit
import AVKit

func buildWorkChatTimelineSnapshot(
  transcript: [WorkChatEnvelope],
  fallbackEntries: [AgentChatTranscriptEntry],
  artifacts: [ComputerUseArtifactSummary],
  localEchoMessages: [WorkLocalEchoMessage],
  /// `usageLimitResume.turnId` from the session summary, when a limit is live.
  /// Lets the turn footer read as a pause even when the transcript's own `done`
  /// frame carried no 429.
  usageLimitTurnId: String? = nil
) -> WorkChatTimelineSnapshot {
  // Failures ADE fixed by itself draw nothing (a no-op pass for most chats).
  let transcript = workFoldSelfHealedFailures(transcript).transcript
  let signature = workChatTimelineSnapshotSignature(
    transcript: transcript,
    fallbackEntries: fallbackEntries,
    artifacts: artifacts,
    localEchoMessages: localEchoMessages,
    usageLimitTurnId: usageLimitTurnId
  )
  // Raw derivation. `pendingInputs` is the transcript-only view of it and is
  // what suppresses the originating approval/tool envelopes below; the full
  // queue travels on the snapshot so the view can reconcile a receipt-less
  // sweep against the session summary at read time. See `WorkPendingInputQueue`.
  let pendingInputQueue = deriveWorkPendingInputQueue(from: transcript)
  let pendingInputs = pendingInputQueue.liveItems
  let pendingSteers = derivePendingWorkSteers(from: transcript)
  let suppressedItemIds = Set(pendingInputs.map(\.itemId))
  let suppressedToolItemIds = Set(pendingInputs.map(\.itemId))
  let taskList = buildWorkChatTaskListSnapshot(from: transcript)
  let toolCards = buildWorkMobileTimelineToolCards(from: transcript, suppressedPendingItemIds: suppressedToolItemIds)
    .filter(workMobileShowsToolCardInTimeline)
  var reasoningTiming = WorkReasoningTimingFold()
  for envelope in transcript { reasoningTiming.consume(envelope) }
  let eventCards = workStampReasoningDurations(
    buildWorkEventCards(
      from: transcript,
      suppressedItemIds: suppressedItemIds,
      taskList: taskList
    )
      .filter { $0.kind != "toolUseSummary" },
    timing: reasoningTiming
  )
  let commandCards: [WorkCommandCardModel] = []
  let fileChangeCards: [WorkFileChangeCardModel] = []
  let subagentSnapshots = buildWorkSubagentSnapshots(from: transcript)
  let subagentTimelineRows = buildWorkSubagentTimelineRows(
    from: transcript,
    snapshots: subagentSnapshots
  )
  let scheduledWorkSnapshots = buildWorkScheduledWorkSnapshots(from: transcript)
  let sourceList = buildWorkChatSourceList(from: transcript)
  let transcriptIndicatesActiveTurn = workTranscriptIndicatesActiveTurn(transcript)
  let transcriptLatestTurnEnded = workTranscriptLatestTurnEnded(transcript)
  let transcriptHasInterruptibleActivity = WorkActivityIndicator.derivePresentation(from: transcript) != nil
  let latestTranscriptTimestamp = latestWorkTranscriptTimestamp(transcript)
  let timeline = buildWorkTimeline(
    transcript: transcript,
    fallbackEntries: fallbackEntries,
    toolCards: toolCards,
    commandCards: commandCards,
    fileChangeCards: fileChangeCards,
    subagentRows: subagentTimelineRows,
    eventCards: eventCards,
    pendingInputs: pendingInputs,
    artifacts: artifacts,
    localEchoMessages: localEchoMessages,
    usageLimitTurnId: usageLimitTurnId,
    scheduledWorkSnapshots: scheduledWorkSnapshots,
    sourceCountsByTurn: sourceList.countsByTurn
  )
  return makeWorkChatTimelineSnapshot(
    signature: signature,
    pendingInputQueue: pendingInputQueue,
    pendingSteers: pendingSteers,
    toolCards: toolCards,
    eventCards: eventCards,
    subagentSnapshots: subagentSnapshots,
    scheduledWorkSnapshots: scheduledWorkSnapshots,
    transcriptIndicatesActiveTurn: transcriptIndicatesActiveTurn,
    transcriptLatestTurnEnded: transcriptLatestTurnEnded,
    transcriptHasInterruptibleActivity: transcriptHasInterruptibleActivity,
    latestTranscriptTimestamp: latestTranscriptTimestamp,
    sourceList: sourceList,
    taskList: taskList,
    timeline: timeline
  )
}

/// The snapshot from its parts. Shared by `buildWorkChatTimelineSnapshot` and
/// the thread engine's resumed fold.
func makeWorkChatTimelineSnapshot(
  signature: Int,
  pendingInputQueue: WorkPendingInputQueue,
  pendingSteers: [WorkPendingSteerModel],
  toolCards: [WorkToolCardModel],
  eventCards: [WorkEventCardModel],
  subagentSnapshots: [WorkSubagentSnapshot],
  scheduledWorkSnapshots: [WorkScheduledWorkSnapshot],
  transcriptIndicatesActiveTurn: Bool,
  transcriptLatestTurnEnded: Bool,
  transcriptHasInterruptibleActivity: Bool,
  latestTranscriptTimestamp: String?,
  sourceList: WorkChatSourceList,
  taskList: WorkChatTaskListSnapshot?,
  timeline: [WorkTimelineEntry]
) -> WorkChatTimelineSnapshot {
  let latestAssistantTail = latestWorkTimelineAssistantTail(timeline)
  return WorkChatTimelineSnapshot(
    signature: signature,
    pendingInputs: pendingInputQueue.liveItems,
    pendingInputQueue: pendingInputQueue,
    pendingSteers: pendingSteers,
    toolCards: toolCards,
    eventCards: eventCards,
    commandCards: [],
    fileChangeCards: [],
    subagentSnapshots: subagentSnapshots,
    scheduledWorkSnapshots: scheduledWorkSnapshots,
    sourceRefs: sourceList.refs,
    omittedSourceRefCount: sourceList.omittedCount,
    taskList: taskList,
    transcriptIndicatesActiveTurn: transcriptIndicatesActiveTurn,
    transcriptLatestTurnEnded: transcriptLatestTurnEnded,
    transcriptHasInterruptibleActivity: transcriptHasInterruptibleActivity,
    latestTranscriptTimestamp: latestTranscriptTimestamp,
    latestMessageAssistantId: latestAssistantTail?.id,
    latestMessageAssistantItemId: latestAssistantTail?.itemId,
    latestTurnEndTurnId: workLatestTurnEndTurnId(in: timeline),
    liveTurnEntryIds: workEntryIdsAfterLatestTurnEnd(in: timeline),
    timeline: timeline
  )
}

private func workChatTimelineSnapshotSignature(
  transcript: [WorkChatEnvelope],
  fallbackEntries: [AgentChatTranscriptEntry],
  artifacts: [ComputerUseArtifactSummary],
  localEchoMessages: [WorkLocalEchoMessage],
  /// Part of the signature, not just an input: `WorkChatTimelineSnapshot.==`
  /// compares nothing else, so a rebuild triggered purely by the summary's
  /// resume row would compare equal to the stale snapshot and the turn footer
  /// would never flip between "Failed" and the quiet pause.
  usageLimitTurnId: String?
) -> Int {
  var fold = WorkTimelineSignatureFold()
  for envelope in transcript {
    fold.combine(envelope)
  }
  return fold.finalize(
    fallbackEntries: fallbackEntries,
    artifacts: artifacts,
    localEchoMessages: localEchoMessages,
    usageLimitTurnId: usageLimitTurnId
  )
}

/// The snapshot signature as a left fold over the transcript, so the thread
/// engine can keep the hasher state after a prefix and combine only what came
/// after. Per-envelope content first; the count and every non-transcript input
/// are combined at `finalize`.
struct WorkTimelineSignatureFold {
  private var hasher = Hasher()
  private(set) var count = 0

  mutating func combine(_ envelope: WorkChatEnvelope) {
    count += 1
    hasher.combine(envelope.sessionId)
    hasher.combine(envelope.timestamp)
    hasher.combine(envelope.sequence ?? Int.min)
    combineOptional(envelope.subagentTaskType, into: &hasher)
    combineOptional(envelope.subagentProvider, into: &hasher)
    combineOptional(envelope.subagentCommand, into: &hasher)
    combineOptional(envelope.subagentSpawnKind.map { String(describing: $0) }, into: &hasher)
    hasher.combine(envelope.subagentReadOnly == true)
    combineOptional(envelope.subagentParentAgentId, into: &hasher)
    hasher.combine(envelope.subagentSpawnDepth ?? Int.min)
    hasher.combine(envelope.subagentResourceLinks)
    combineOptional(envelope.stopSource, into: &hasher)
    combineOptional(envelope.stopReason, into: &hasher)
    combineOptional(envelope.textPhase, into: &hasher)
    combineWorkChatEventSignature(envelope.event, into: &hasher)
  }

  func finalize(
    fallbackEntries: [AgentChatTranscriptEntry],
    artifacts: [ComputerUseArtifactSummary],
    localEchoMessages: [WorkLocalEchoMessage],
    usageLimitTurnId: String?
  ) -> Int {
    var hasher = self.hasher
    hasher.combine(count)
    combineOptional(usageLimitTurnId, into: &hasher)

    if count == 0 {
      hasher.combine(fallbackEntries.count)
      for entry in fallbackEntries {
        hasher.combine(entry.role)
        combineLongTextSignature(entry.text, into: &hasher)
        hasher.combine(entry.timestamp)
        combineOptional(entry.turnId, into: &hasher)
        combineOptional(entry.messageId, into: &hasher)
        combineOptional(entry.itemId, into: &hasher)
      }
    } else {
      hasher.combine(0)
    }

    hasher.combine(artifacts.count)
    for artifact in artifacts {
      hasher.combine(artifact.id)
      hasher.combine(artifact.artifactKind)
      hasher.combine(artifact.backendStyle)
      hasher.combine(artifact.backendName)
      combineOptional(artifact.sourceToolName, into: &hasher)
      combineOptional(artifact.originalType, into: &hasher)
      hasher.combine(artifact.title)
      combineOptional(artifact.description, into: &hasher)
      hasher.combine(artifact.uri)
      hasher.combine(artifact.storageKind)
      combineOptional(artifact.mimeType, into: &hasher)
      combineOptional(artifact.metadataJson, into: &hasher)
      hasher.combine(artifact.createdAt)
      hasher.combine(artifact.ownerKind)
      hasher.combine(artifact.ownerId)
      hasher.combine(artifact.relation)
      combineOptional(artifact.reviewState, into: &hasher)
      combineOptional(artifact.workflowState, into: &hasher)
      combineOptional(artifact.reviewNote, into: &hasher)
    }

    hasher.combine(localEchoMessages.count)
    for echo in localEchoMessages {
      hasher.combine(echo.id)
      combineLongTextSignature(echo.text, into: &hasher)
      hasher.combine(echo.timestamp)
      combineOptional(echo.deliveryState, into: &hasher)
      hasher.combine(echo.attachments?.count ?? 0)
      for attachment in echo.attachments ?? [] {
        hasher.combine(attachment.path)
        hasher.combine(attachment.type)
        combineOptional(attachment.url, into: &hasher)
      }
    }

    return hasher.finalize()
  }
}

private func combineWorkChatEventSignature(_ event: WorkChatEvent, into hasher: inout Hasher) {
  hasher.combine(event.typeKey)
  switch event {
  case .userMessage(let text, let attachments, let turnId, let steerId, let deliveryState, let processed):
    combineLongTextSignature(text, into: &hasher)
    combineAgentChatFileRefs(attachments, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptional(steerId, into: &hasher)
    combineOptional(deliveryState, into: &hasher)
    combineOptional(processed, into: &hasher)
  case .userMessageResolution(let steerId, let action, let state, let resolvedAt, let replacementMessageId, let turnId):
    hasher.combine(steerId)
    hasher.combine(action)
    hasher.combine(state)
    hasher.combine(resolvedAt)
    combineOptional(replacementMessageId, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .userMessageReaction(let targetKey, let emoji, let turnId):
    hasher.combine(targetKey)
    hasher.combine(emoji)
    combineOptional(turnId, into: &hasher)
  case .ctoLearned(let learnId, let changes, let turnId):
    hasher.combine(learnId)
    hasher.combine(changes)
    combineOptional(turnId, into: &hasher)
  case .assistantMessageReaction(let targetKey, let emoji, let removed, let part):
    hasher.combine(targetKey)
    combineOptional(emoji, into: &hasher)
    hasher.combine(removed)
    combineOptional(part?.id, into: &hasher)
    combineOptional(part?.quote, into: &hasher)
  case .assistantText(let text, let turnId, let itemId):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptional(itemId, into: &hasher)
  case .toolCall(let tool, let argsText, let itemId, let parentItemId, let turnId):
    hasher.combine(tool)
    combineLongTextSignature(argsText, into: &hasher)
    hasher.combine(itemId)
    combineOptional(parentItemId, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .toolResult(let tool, let resultText, let itemId, let parentItemId, let turnId, let status, let sources, let sourceRefsOmittedForMobile):
    hasher.combine(tool)
    combineLongTextSignature(resultText, into: &hasher)
    hasher.combine(itemId)
    combineOptional(parentItemId, into: &hasher)
    combineOptional(turnId, into: &hasher)
    hasher.combine(status.rawValue)
    hasher.combine(sources ?? [])
    hasher.combine(sourceRefsOmittedForMobile ?? 0)
  case .sources(let refs, let turnId, let omittedForMobile):
    hasher.combine(refs)
    combineOptional(turnId, into: &hasher)
    hasher.combine(omittedForMobile ?? 0)
  case .activity(let kind, let detail, let turnId):
    hasher.combine(kind)
    combineOptionalText(detail, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .plan(let steps, let explanation, let turnId):
    combinePlanSteps(steps, into: &hasher)
    combineOptionalText(explanation, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .planProposal(let text, let turnId):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .taskListUpdate(let items, let turnId):
    hasher.combine(items.count)
    for item in items {
      hasher.combine(item.id)
      combineLongTextSignature(item.description, into: &hasher)
      hasher.combine(item.status.rawValue)
      combineOptionalText(item.activeForm, into: &hasher)
      hasher.combine(item.cancelled ?? false)
    }
    combineOptional(turnId, into: &hasher)
  case .subagentStarted(let taskId, let agentId, let agentType, let parentToolUseId, let description, let background, let label, let model, let reasoningEffort, let turnId):
    hasher.combine(taskId)
    combineOptional(agentId, into: &hasher)
    combineOptional(agentType, into: &hasher)
    combineOptional(parentToolUseId, into: &hasher)
    hasher.combine(description)
    hasher.combine(background)
    combineOptionalText(label, into: &hasher)
    combineOptionalText(model, into: &hasher)
    combineOptionalText(reasoningEffort, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .subagentProgress(let taskId, let agentId, let agentType, let parentToolUseId, let description, let summary, let toolName, let label, let model, let reasoningEffort, let turnId):
    hasher.combine(taskId)
    combineOptional(agentId, into: &hasher)
    combineOptional(agentType, into: &hasher)
    combineOptional(parentToolUseId, into: &hasher)
    combineOptionalText(description, into: &hasher)
    combineLongTextSignature(summary, into: &hasher)
    combineOptional(toolName, into: &hasher)
    combineOptionalText(label, into: &hasher)
    combineOptionalText(model, into: &hasher)
    combineOptionalText(reasoningEffort, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .subagentResult(let taskId, let agentId, let agentType, let parentToolUseId, let status, let summary, let label, let model, let reasoningEffort, let turnId):
    hasher.combine(taskId)
    combineOptional(agentId, into: &hasher)
    combineOptional(agentType, into: &hasher)
    combineOptional(parentToolUseId, into: &hasher)
    hasher.combine(status)
    combineLongTextSignature(summary, into: &hasher)
    combineOptionalText(label, into: &hasher)
    combineOptionalText(model, into: &hasher)
    combineOptionalText(reasoningEffort, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .scheduledWorkUpdate(let id, let kind, let status, let origin, let title, let summary, let prompt, let reason, let cron, let nextRunAt, let lastRunAt, let firedAt, let late, let recurring, let durable, let sourceToolUseId, let sourceTaskId, let turnId, let error):
    hasher.combine(id)
    hasher.combine(kind)
    hasher.combine(status)
    combineOptional(origin, into: &hasher)
    combineOptionalText(title, into: &hasher)
    combineOptionalText(summary, into: &hasher)
    combineOptionalText(prompt, into: &hasher)
    combineOptionalText(reason, into: &hasher)
    combineOptional(cron, into: &hasher)
    combineOptional(nextRunAt, into: &hasher)
    combineOptional(lastRunAt, into: &hasher)
    combineOptional(firedAt, into: &hasher)
    combineOptional(late, into: &hasher)
    combineOptional(recurring, into: &hasher)
    combineOptional(durable, into: &hasher)
    combineOptional(sourceToolUseId, into: &hasher)
    combineOptional(sourceTaskId, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptionalText(error, into: &hasher)
  case .transcriptRetraction(let messageIds, let reason, let replacementMessageId, let turnId):
    hasher.combine(messageIds.count)
    for messageId in messageIds {
      hasher.combine(messageId)
    }
    combineOptionalText(reason, into: &hasher)
    combineOptional(replacementMessageId, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .structuredQuestion(let question, let options, let itemId, let turnId):
    combineLongTextSignature(question, into: &hasher)
    combineQuestionOptions(options, into: &hasher)
    hasher.combine(itemId)
    combineOptional(turnId, into: &hasher)
  case .approvalRequest(let description, let detail, let itemId, let turnId):
    combineLongTextSignature(description, into: &hasher)
    combineOptionalText(detail, into: &hasher)
    hasher.combine(itemId)
    combineOptional(turnId, into: &hasher)
  case .pendingInputResolved(let itemId, let resolution, let turnId):
    hasher.combine(itemId)
    combineLongTextSignature(resolution, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .todoUpdate(let items, let turnId):
    hasher.combine(items.count)
    for item in items {
      combineLongTextSignature(item, into: &hasher)
    }
    combineOptional(turnId, into: &hasher)
  case .systemNotice(let kind, let message, let detail, let turnId, let steerId):
    hasher.combine(kind)
    combineLongTextSignature(message, into: &hasher)
    combineOptionalText(detail, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptional(steerId, into: &hasher)
  case .error(let message, let detail, let category, let turnId, let title, let nextAction):
    combineLongTextSignature(message, into: &hasher)
    combineOptionalText(detail, into: &hasher)
    hasher.combine(category)
    combineOptional(turnId, into: &hasher)
    hasher.combine(title)
    hasher.combine(nextAction)
  case .done(let status, let summary, let usage, let turnId, let model, let modelId, let terminalReason):
    hasher.combine(status)
    combineLongTextSignature(summary, into: &hasher)
    combineUsageSummary(usage, into: &hasher)
    hasher.combine(turnId)
    combineOptional(model, into: &hasher)
    combineOptional(modelId, into: &hasher)
    combineOptional(terminalReason, into: &hasher)
  case .claudeGoalUpdated(let goal, let turnId):
    combineLongTextSignature(goal.condition, into: &hasher)
    hasher.combine(goal.iterations)
    hasher.combine(goal.setAt)
    hasher.combine(goal.tokensAtStart)
    combineOptionalText(goal.lastReason, into: &hasher)
    hasher.combine(goal.updatedAt)
    combineOptional(turnId, into: &hasher)
  case .claudeGoalCleared(let turnId):
    combineOptional(turnId, into: &hasher)
  case .chatGoalUpdated(let goal, let turnId):
    hasher.combine(goal)
    combineOptional(turnId, into: &hasher)
  case .chatGoalCleared(let turnId):
    combineOptional(turnId, into: &hasher)
  case .tokens(let usage, let turnId, let itemId):
    combineUsageSummary(usage, into: &hasher)
    hasher.combine(turnId)
    combineOptional(itemId, into: &hasher)
  case .promptSuggestion(let text, let turnId):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .contextCompact(let summary, let isInProgress, let postTokens, let turnId, let compactionId):
    combineLongTextSignature(summary, into: &hasher)
    hasher.combine(isInProgress)
    combineOptional(postTokens, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptional(compactionId, into: &hasher)
  case .autoApprovalReview(let review, let turnId):
    hasher.combine(review)
    combineOptional(turnId, into: &hasher)
  case .webSearch(let query, let action, let actions, _, let status, let itemId, let turnId):
    combineLongTextSignature(query, into: &hasher)
    combineOptionalText(action, into: &hasher)
    actions?.forEach { combineOptionalText($0.url ?? $0.title ?? $0.query ?? $0.queries?.first, into: &hasher) }
    hasher.combine(status.rawValue)
    hasher.combine(itemId)
    combineOptional(turnId, into: &hasher)
  case .codexState(let title, let message, let icon, let turnId):
    combineLongTextSignature(title, into: &hasher)
    combineLongTextSignature(message, into: &hasher)
    hasher.combine(icon)
    combineOptional(turnId, into: &hasher)
  case .turnDiagnostics(let moderationChecks, let integrationFailures, let turnId):
    hasher.combine(moderationChecks)
    for failure in integrationFailures {
      hasher.combine(failure.integration)
      combineOptionalText(failure.message, into: &hasher)
    }
    combineOptional(turnId, into: &hasher)
  case .codexTurnStalled(let message, let recoveryOptions, let turnId, let sourceSessionId, let context):
    combineLongTextSignature(message, into: &hasher)
    recoveryOptions.forEach { hasher.combine($0) }
    hasher.combine(turnId)
    hasher.combine(sourceSessionId)
    hasher.combine(context.reason)
    combineOptional(context.detectedAt, into: &hasher)
    combineOptional(context.turnStartedAt, into: &hasher)
    combineOptional(context.lastProgressAt, into: &hasher)
    hasher.combine(context.automaticRecoveryAttempted)
    combineOptional(context.provider, into: &hasher)
    hasher.combine(context.recoveryCount)
    hasher.combine(context.providerNeutral)
  case .codexTurnRecovery(let message, let receipt, let turnId):
    combineLongTextSignature(message, into: &hasher)
    hasher.combine(receipt.action)
    hasher.combine(receipt.state)
    hasher.combine(receipt.automatic)
    hasher.combine(receipt.at)
    combineOptional(receipt.provider, into: &hasher)
    hasher.combine(receipt.recoveryCount)
    hasher.combine(receipt.providerNeutral)
    combineOptional(turnId, into: &hasher)
  case .planText(let text, let turnId):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .toolUseSummary(let text, let turnId):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .status(let turnStatus, let message, let turnId):
    hasher.combine(turnStatus)
    combineOptionalText(message, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .reasoning(let text, let turnId, let itemId, let summaryIndex):
    combineLongTextSignature(text, into: &hasher)
    combineOptional(turnId, into: &hasher)
    combineOptional(itemId, into: &hasher)
    combineOptional(summaryIndex, into: &hasher)
  case .completionReport(let summary, let status, let artifacts, let blockerDescription, let turnId):
    combineLongTextSignature(summary, into: &hasher)
    hasher.combine(status)
    combineCompletionArtifacts(artifacts, into: &hasher)
    combineOptionalText(blockerDescription, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .command(let command, let cwd, let output, let status, let itemId, let exitCode, let durationMs, let turnId):
    combineLongTextSignature(command, into: &hasher)
    hasher.combine(cwd)
    combineLongTextSignature(output, into: &hasher)
    hasher.combine(status.rawValue)
    hasher.combine(itemId)
    combineOptional(exitCode, into: &hasher)
    combineOptional(durationMs, into: &hasher)
    combineOptional(turnId, into: &hasher)
  case .fileChange(let path, let diff, let kind, let status, let itemId, let turnId):
    hasher.combine(path)
    combineLongTextSignature(diff, into: &hasher)
    hasher.combine(kind)
    hasher.combine(status.rawValue)
    hasher.combine(itemId)
    combineOptional(turnId, into: &hasher)
  case .adeCard(let card):
    hasher.combine(card.id)
    combineLongTextSignature(workAdeCardContentMergeKey(card), into: &hasher)
    combineOptional(card.turnId, into: &hasher)
  case .queueReordered(let steerIds):
    hasher.combine("queue_reordered")
    hasher.combine(steerIds)
  case .unknown(let type):
    hasher.combine(type)
  }
}

private func combineOptional<Value: Hashable>(_ value: Value?, into hasher: inout Hasher) {
  hasher.combine(value != nil)
  if let value {
    hasher.combine(value)
  }
}

private func combineOptionalText(_ value: String?, into hasher: inout Hasher) {
  hasher.combine(value != nil)
  if let value {
    combineLongTextSignature(value, into: &hasher)
  }
}

private func combineLongTextSignature(_ text: String, into hasher: inout Hasher) {
  let utf8Count = text.utf8.count
  hasher.combine(utf8Count)
  guard utf8Count > 1_024 else {
    hasher.combine(text)
    return
  }
  // The incremental path uses WorkChatMessage.markdownRevision, but this is
  // the full snapshot fold. Prefix/suffix sampling can collide when a host
  // replaces the middle of a same-length response, leaving the old timeline
  // snapshot in place. The exact digest is linear in the text and runs off the
  // main actor during a full rebuild, where correctness is more important than
  // the bounded live-delta shortcut.
  hasher.combine(workStableDigest(text))
}

private func combineAgentChatFileRefs(_ refs: [AgentChatFileRef]?, into hasher: inout Hasher) {
  hasher.combine(refs?.count ?? -1)
  for ref in refs ?? [] {
    hasher.combine(ref.path)
    hasher.combine(ref.type)
    combineOptional(ref.url, into: &hasher)
  }
}

private func combinePlanSteps(_ steps: [WorkPlanStep], into hasher: inout Hasher) {
  hasher.combine(steps.count)
  for step in steps {
    combineLongTextSignature(step.text, into: &hasher)
    hasher.combine(step.status)
    combineOptionalText(step.priority, into: &hasher)
    hasher.combine(step.cancelled)
  }
}

private func combineQuestionOptions(_ options: [WorkPendingQuestionOption], into hasher: inout Hasher) {
  hasher.combine(options.count)
  for option in options {
    combineLongTextSignature(option.label, into: &hasher)
    combineLongTextSignature(option.value, into: &hasher)
    combineOptionalText(option.description, into: &hasher)
    hasher.combine(option.recommended)
    combineOptionalText(option.preview, into: &hasher)
    combineOptionalText(option.previewFormat, into: &hasher)
  }
}

private func combineUsageSummary(_ usage: WorkUsageSummary?, into hasher: inout Hasher) {
  hasher.combine(usage != nil)
  guard let usage else { return }
  hasher.combine(usage.turnCount)
  hasher.combine(usage.inputTokens)
  hasher.combine(usage.outputTokens)
  hasher.combine(usage.cacheReadTokens)
  hasher.combine(usage.cacheCreationTokens)
  hasher.combine(usage.reasoningTokens)
  hasher.combine(usage.totalTokens)
  combineOptional(usage.compactAtTokens, into: &hasher)
  combineOptional(usage.compactAtSource, into: &hasher)
  combineOptional(usage.contextWindow, into: &hasher)
  hasher.combine(usage.costUsd)
  hasher.combine(usage.isContextSnapshot)
  combineOptional(usage.contextState?.rawValue, into: &hasher)
  combineOptional(usage.contextSampleId, into: &hasher)
}

private func combineCompletionArtifacts(_ artifacts: [WorkCompletionArtifactModel], into hasher: inout Hasher) {
  hasher.combine(artifacts.count)
  for artifact in artifacts {
    hasher.combine(artifact.type)
    combineLongTextSignature(artifact.description, into: &hasher)
    combineOptional(artifact.reference, into: &hasher)
  }
}

private func latestWorkTranscriptTimestamp(_ transcript: [WorkChatEnvelope]) -> String? {
  var latest: String?
  for envelope in sortedWorkChatEnvelopes(transcript) {
    latest = workLatestTranscriptTimestamp(latest, envelope.timestamp)
  }
  return latest
}

/// One step of `latestWorkTranscriptTimestamp`: the later non-empty timestamp.
func workLatestTranscriptTimestamp(_ latest: String?, _ timestamp: String) -> String? {
  guard !timestamp.isEmpty else { return latest }
  return latest.map({ timestamp > $0 }) ?? true ? timestamp : latest
}

private struct WorkTimelineAssistantTail {
  let id: String?
  let itemId: String?
}

private func latestWorkTimelineAssistantTail(_ timeline: [WorkTimelineEntry]) -> WorkTimelineAssistantTail? {
  for entry in timeline.reversed() {
    guard case .message(let message) = entry.payload else { continue }
    return WorkTimelineAssistantTail(
      id: message.role == "assistant" ? message.id : nil,
      itemId: message.role == "assistant" ? message.itemId : nil
    )
  }
  return nil
}

func workTranscriptIndicatesActiveTurn(_ transcript: [WorkChatEnvelope]) -> Bool {
  var activeTurnIds = Set<String>()
  var bootstrapStartOpen = false
  for envelope in transcript {
    switch envelope.event {
    case .status(let turnStatus, _, let turnId):
      switch turnStatus.lowercased() {
      case "started", "active", "running", "inprogress", "in_progress", "in-progress":
        if envelope.statusSilentTurn == true {
          break
        }
        if let turnId, !turnId.isEmpty {
          activeTurnIds.insert(turnId)
          bootstrapStartOpen = false
        } else {
          bootstrapStartOpen = true
        }
      case "completed", "failed", "interrupted", "cancelled", "canceled", "ended":
        if let turnId, !turnId.isEmpty {
          activeTurnIds.remove(turnId)
        } else {
          bootstrapStartOpen = false
        }
      default:
        break
      }
    case .done(_, _, _, let turnId, _, _, _):
      activeTurnIds.remove(turnId)
      bootstrapStartOpen = false
    default:
      break
    }
  }
  return bootstrapStartOpen || !activeTurnIds.isEmpty
}

func workTranscriptLatestTurnEnded(_ transcript: [WorkChatEnvelope]) -> Bool {
  for envelope in sortedWorkChatEnvelopes(transcript).reversed() {
    switch envelope.event {
    case .done:
      return true
    case .userMessage:
      if envelope.userMessageAdeReason == "cto_reaction_wake" {
        continue
      }
      return false
    case .status(let turnStatus, _, _):
      switch turnStatus.lowercased() {
      case "completed", "failed", "interrupted", "cancelled", "canceled", "ended":
        return true
      case "started", "active", "running", "inprogress", "in_progress", "in-progress":
        if envelope.statusSilentTurn == true {
          continue
        }
        return false
      default:
        continue
      }
    default:
      continue
    }
  }
  return false
}

func workChatIsStreaming(
  sessionStatus: String,
  isLive: Bool,
  transcriptIndicatesActiveTurn: Bool,
  liveTurnActiveHint: Bool? = nil,
  transcriptLatestTurnEnded: Bool = false,
  rowEndedAfterLatestTranscript: Bool = false
) -> Bool {
  guard isLive else { return false }
  if sessionStatus == "ended" { return false }
  if rowEndedAfterLatestTranscript { return false }
  if liveTurnActiveHint == false { return false }
  if transcriptIndicatesActiveTurn { return true }
  if liveTurnActiveHint == true { return true }
  if transcriptLatestTurnEnded { return false }
  return sessionStatus == "active"
}

/// Mirrors desktop `chatSubagents.ts` `isBackgroundShellCommand` exactly: a
/// background task type plus an absent or literal background agent type. The
/// service only preserves `local_bash` on historical/background-shell lifecycle
/// rows after the SDK background level proved membership; ordinary foreground
/// Bash never enters this lifecycle projection.
func isBackgroundShellCommand(taskType: String?, agentType: String?) -> Bool {
  let normalizedTaskType = nonEmptyWorkTimelineText(taskType)?.lowercased()
  let normalizedAgentType = nonEmptyWorkTimelineText(agentType)?.lowercased()
  return (normalizedTaskType == "background" || normalizedTaskType == "local_bash")
    && (normalizedAgentType == nil || normalizedAgentType == "background")
}

/// Mirrors desktop `chatSubagents.ts` `isRealSubagent`: a real subagent carries
/// a non-background agentType, or an explicit `subagent`/`local_workflow` task
/// type. Bare lifecycle events (no agentType, no taskType) are NOT real
/// subagents and never produce spawn/result timeline rows — the timeline reads
/// raw event fields, so unlike the roster it does not default agentType.
func isRealSubagentTimelineRow(taskType: String?, agentType: String?) -> Bool {
  if isBackgroundShellCommand(taskType: taskType, agentType: agentType) { return false }
  let normalizedTaskType = nonEmptyWorkTimelineText(taskType)?.lowercased()
  let normalizedAgentType = nonEmptyWorkTimelineText(agentType)?.lowercased()
  if let normalizedAgentType, normalizedAgentType != "background" { return true }
  return normalizedTaskType == "subagent" || normalizedTaskType == "local_workflow"
}

/// Mirrors desktop `chatSubagents.ts` placeholder-summary preference so a
/// low-signal lifecycle tick never replaces a real result description.
func isWorkSubagentPlaceholderSummary(_ value: String?) -> Bool {
  guard let value = nonEmptyWorkTimelineText(value) else { return false }
  // The pattern reads at most the first ~8 characters (`status:` + one
  // whitespace), and its `task updated$` branch only matches a string of at
  // most 13 characters, so a 32-character prefix answers exactly what the
  // whole string would, and keeps memo keys short.
  let key = value.utf8.count <= 32 ? value : String(value.prefix(32))
  return workSubagentPlaceholderSummaryMemo(key)
}

/// Called for every subagent progress/result row on every timeline rebuild;
/// the regex compile was most of `buildWorkSubagentSnapshots`.
private let workSubagentPlaceholderSummaryMemo = WorkPureStringMemo<Bool>(capacity: 4_096) { value in
  value.range(
    of: #"^(status:\s|task updated$)"#,
    options: [.regularExpression, .caseInsensitive]
  ) != nil
}

func preferredWorkSubagentSummary(_ existing: String?, incoming: String?) -> String? {
  let current = nonEmptyWorkTimelineText(existing)
  let next = nonEmptyWorkTimelineText(incoming)
  guard let current else { return next }
  guard let next else { return current }

  let currentIsPlaceholder = isWorkSubagentPlaceholderSummary(current)
  let nextIsPlaceholder = isWorkSubagentPlaceholderSummary(next)
  if currentIsPlaceholder != nextIsPlaceholder {
    return currentIsPlaceholder ? next : current
  }
  if currentIsPlaceholder { return next }
  return next.count >= current.count ? next : current
}

/// Progress summaries sometimes echo the task description verbatim. Keep that
/// out of the stopped row's last-activity line, matching the desktop guard.
private func filteredWorkSubagentLastActivity(_ value: String?, description: String?) -> String? {
  guard let activity = nonEmptyWorkTimelineText(value),
        let task = nonEmptyWorkTimelineText(description),
        activity.caseInsensitiveCompare(task) == .orderedSame
  else { return value }
  return nil
}

private func longerWorkSubagentText(_ existing: String?, _ incoming: String?) -> String? {
  let current = nonEmptyWorkTimelineText(existing)
  let next = nonEmptyWorkTimelineText(incoming)
  guard let current else { return next }
  guard let next else { return current }
  return next.count > current.count ? next : current
}

struct WorkBackgroundCommandPresentation: Equatable {
  let label: String
  let cwd: String?
}

/// Mirrors desktop `chatScheduledWork.ts` `backgroundCommandLabel`, with cwd
/// extraction from the same leading `cd <path> &&` prefix for the iOS detail.
func workBackgroundCommandPresentation(_ command: String) -> WorkBackgroundCommandPresentation {
  let original = workRedactCommandLine(command)
    .split(whereSeparator: { $0.isNewline })
    .map(String.init)
    .map(workCollapsedCommandWhitespace)
    .first(where: { !$0.isEmpty }) ?? ""
  guard !original.isEmpty else {
    return WorkBackgroundCommandPresentation(label: "", cwd: nil)
  }

  var label = original
  var cwd: String?
  let cdPattern = #"^cd\s+(?:\"((?:\\.|[^\"])*)\"|'((?:\\.|[^'])*)'|((?:\\.|[^\s&])+?))\s*&&\s*"#
  let environmentPattern = #"^(?:[A-Za-z_][A-Za-z0-9_]*=(?:\"(?:\\.|[^\"])*\"|'(?:\\.|[^'])*'|[^\s]*)\s+)+"#
  let wrapperPattern = #"^(?:nohup|exec)\s+"#

  for _ in 0..<32 {
    let before = label
    if let match = workRegexPrefixMatch(cdPattern, in: label) {
      if cwd == nil {
        cwd = (1...3).compactMap { capture -> String? in
          guard capture < match.numberOfRanges,
                let range = Range(match.range(at: capture), in: label)
          else { return nil }
          return String(label[range])
        }.first
      }
      if let range = Range(match.range, in: label) {
        label.removeSubrange(range)
      }
    }
    label = workRemovingRegexPrefix(environmentPattern, from: label)
    label = workRemovingRegexPrefix(wrapperPattern, from: label)
    label = workCollapsedCommandWhitespace(label)
    if label == before || label.isEmpty { break }
  }

  return WorkBackgroundCommandPresentation(
    label: label.isEmpty ? original : label,
    cwd: nonEmptyWorkTimelineText(cwd)
  )
}

private func workCollapsedCommandWhitespace(_ value: String) -> String {
  value
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
}

private func workRegexPrefixMatch(_ pattern: String, in value: String) -> NSTextCheckingResult? {
  guard let expression = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
    return nil
  }
  return expression.firstMatch(
    in: value,
    range: NSRange(value.startIndex..<value.endIndex, in: value)
  )
}

private func workRemovingRegexPrefix(_ pattern: String, from value: String) -> String {
  guard let match = workRegexPrefixMatch(pattern, in: value),
        let range = Range(match.range, in: value)
  else { return value }
  var result = value
  result.removeSubrange(range)
  return result
}

/// Drop the legacy `subagent.completed` twin of a canonical `subagent_result`.
///
/// Old hosts emitted BOTH frames for one finished subagent: the canonical
/// `subagent_result` (a `taskId`, sometimes an `agentId`) and the SDK-shaped
/// `subagent.completed` (an `agentId` only, which the decoder also uses as the
/// `taskId`). When the canonical frame carried no `agentId` the two keyed
/// differently, folded into two snapshots, and drew two result cards for one
/// agent — most visibly as a doubled wall of failures. The host now emits one
/// frame; this keeps old transcripts honest.
///
/// Desktop parity, and deliberately a DROP rather than a merge. Merging read
/// the two frames field by field and could not tell the legacy twin apart from
/// two genuine results for one agent — a `completed` frame followed by a
/// `stopped` one when the user interrupts, which must stay two rows. The wire
/// type is the only honest signal, so the decoder carries it here as
/// `isLegacySubagentCompletedFrame` and this pass drops flagged frames whose
/// identity a canonical frame already claims. It does nothing else: a legacy
/// frame with no canonical twin is kept verbatim, and the canonical frame is
/// never rewritten.
func collapseLegacyWorkSubagentResultEnvelopes(_ transcript: [WorkChatEnvelope]) -> [WorkChatEnvelope] {
  var canonicalKeys: Set<String> = []
  var hasLegacyFrame = false
  for envelope in transcript {
    guard case .subagentResult(let taskId, let agentId, _, _, _, _, _, _, _, _) = envelope.event else {
      continue
    }
    guard !envelope.isLegacySubagentCompletedFrame else {
      hasLegacyFrame = true
      continue
    }
    if let key = normalizedWorkSubagentAgentId(taskId) { canonicalKeys.insert(key) }
    if let key = normalizedWorkSubagentAgentId(agentId) { canonicalKeys.insert(key) }
  }
  guard hasLegacyFrame, !canonicalKeys.isEmpty else { return transcript }

  return transcript.filter { envelope in
    guard envelope.isLegacySubagentCompletedFrame,
          case .subagentResult(let taskId, let agentId, _, _, _, _, _, _, _, _) = envelope.event
    else { return true }
    let keys = [
      normalizedWorkSubagentAgentId(taskId),
      normalizedWorkSubagentAgentId(agentId),
    ].compactMap { $0 }
    return !keys.contains(where: canonicalKeys.contains)
  }
}

/// Collapse `subagent_*` events into one snapshot per runtime subagent. Codex
/// can first emit a parent-tool placeholder keyed by `parentToolUseId`, then a
/// real agent row keyed by `agentId`; mirror desktop by adopting that placeholder
/// into the real row instead of rendering both.
func buildWorkSubagentSnapshots(from rawTranscript: [WorkChatEnvelope]) -> [WorkSubagentSnapshot] {
  let transcript = collapseLegacyWorkSubagentResultEnvelopes(rawTranscript)
  struct Entry {
    var snapshot: WorkSubagentSnapshot
    var order: Int
  }
  var entries: [String: Entry] = [:]
  var next = 0

  func identityKey(taskId: String, agentId: String?) -> String {
    normalizedWorkSubagentAgentId(agentId) ?? taskId
  }

  let resolvedKeysByParent = buildResolvedWorkSubagentKeysByParent(from: transcript)

  func isParentPlaceholder(_ snapshot: WorkSubagentSnapshot, parentToolUseId: String) -> Bool {
    snapshot.agentId == nil
      && snapshot.taskId == parentToolUseId
      && snapshot.parentToolUseId == parentToolUseId
  }

  func resolve(
    taskId: String,
    agentId: String?,
    parentToolUseId rawParentToolUseId: String?
  ) -> (key: String, existing: WorkSubagentSnapshot?, order: Int?, adoptedPlaceholder: Bool) {
    let key = identityKey(taskId: taskId, agentId: agentId)
    let direct = entries[key]
    let parentToolUseId = normalizedWorkSubagentAgentId(rawParentToolUseId)
    let parentEntry = parentToolUseId.flatMap { entries[$0] }
    let parentResolvedKeys = parentToolUseId.flatMap { resolvedKeysByParent[$0] }
    let canAdoptParentPlaceholder = parentToolUseId.flatMap { parent in
      guard let parentEntry,
            isParentPlaceholder(parentEntry.snapshot, parentToolUseId: parent),
            parentResolvedKeys?.count == 1,
            parentResolvedKeys?.contains(key) == true
      else { return false }
      return true
    } ?? false

    let taskAliasEntry = key != taskId ? entries[taskId] : nil
    let taskAliasIsParentPlaceholder = taskAliasEntry.flatMap { entry in
      parentToolUseId.flatMap { parent in
        taskId == parent && isParentPlaceholder(entry.snapshot, parentToolUseId: parent)
      }
    } ?? false
    let taskAlias = (taskAliasEntry != nil && (!taskAliasIsParentPlaceholder || canAdoptParentPlaceholder))
      ? taskAliasEntry
      : nil
    let adoptParentEntry = taskAlias == nil && canAdoptParentPlaceholder ? parentEntry : nil
    let adoptedPlaceholder = adoptParentEntry != nil || (taskAlias != nil && taskAliasIsParentPlaceholder)

    if taskAlias != nil, key != taskId {
      entries.removeValue(forKey: taskId)
    }
    if adoptParentEntry != nil, let parentToolUseId {
      entries.removeValue(forKey: parentToolUseId)
    } else if let parentToolUseId,
              let parentEntry,
              isParentPlaceholder(parentEntry.snapshot, parentToolUseId: parentToolUseId),
              let parentResolvedKeys,
              parentResolvedKeys.count > 1 {
      entries.removeValue(forKey: parentToolUseId)
    }

    let adopted = direct ?? taskAlias ?? adoptParentEntry
    return (key, adopted?.snapshot, adopted?.order, adoptedPlaceholder)
  }

  func place(_ key: String, _ snapshot: WorkSubagentSnapshot, order preferredOrder: Int? = nil) {
    if let existing = entries[key] {
      entries[key] = Entry(snapshot: snapshot, order: existing.order)
    } else {
      entries[key] = Entry(snapshot: snapshot, order: preferredOrder ?? next)
      if preferredOrder == nil {
        next += 1
      }
    }
  }

  for envelope in transcript {
    switch envelope.event {
    case .subagentStarted(let taskId, let agentId, let agentType, let parentToolUseId, let description, let background, let label, let model, let reasoningEffort, let turnId):
      let resolved = resolve(taskId: taskId, agentId: agentId, parentToolUseId: parentToolUseId)
      let existing = resolved.existing
      let resumed = envelope.subagentResumed == true
      place(resolved.key, WorkSubagentSnapshot(
        taskId: taskId,
        agentId: normalizedWorkSubagentAgentId(agentId) ?? existing?.agentId,
        agentType: normalizedWorkSubagentAgentId(agentType) ?? existing?.agentType,
        provider: trimmedWorkSubagentText(envelope.subagentProvider) ?? existing?.provider,
        parentToolUseId: normalizedWorkSubagentAgentId(parentToolUseId) ?? existing?.parentToolUseId,
        description: longerWorkSubagentText(existing?.description, description) ?? "Subagent",
        background: background || (existing?.background ?? false),
        label: trimmedWorkSubagentText(label) ?? existing?.label,
        model: trimmedWorkSubagentText(model) ?? existing?.model,
        reasoningEffort: trimmedWorkSubagentText(reasoningEffort) ?? existing?.reasoningEffort,
        status: .running,
        lastToolName: resumed ? nil : existing?.lastToolName,
        latestSummary: resumed ? nil : existing?.latestSummary,
        turnId: turnId ?? existing?.turnId,
        startedAt: resumed ? envelope.timestamp : existing?.startedAt ?? envelope.timestamp,
        updatedAt: envelope.timestamp,
        taskType: trimmedWorkSubagentText(envelope.subagentTaskType) ?? existing?.taskType,
        command: longerWorkSubagentText(existing?.command, envelope.subagentCommand),
        spawnKind: envelope.subagentSpawnKind ?? existing?.spawnKind,
        readOnly: envelope.subagentReadOnly == true || existing?.readOnly == true,
        parentAgentId: trimmedWorkSubagentText(envelope.subagentParentAgentId) ?? existing?.parentAgentId,
        spawnDepth: envelope.subagentSpawnDepth ?? existing?.spawnDepth,
        resourceLinks: envelope.subagentResourceLinks.isEmpty ? (existing?.resourceLinks ?? []) : envelope.subagentResourceLinks,
        stopSource: resumed ? nil : existing?.stopSource,
        stopReason: resumed ? nil : existing?.stopReason,
        resultLanded: resumed ? false : existing?.resultLanded ?? false,
        lastActivity: resumed ? nil : existing?.lastActivity,
        startNotLoaded: existing?.startNotLoaded ?? resumed
      ), order: resolved.order)
    case .subagentProgress(let taskId, let agentId, let agentType, let parentToolUseId, let description, let summary, let toolName, let label, let model, let reasoningEffort, let turnId):
      let resolved = resolve(taskId: taskId, agentId: agentId, parentToolUseId: parentToolUseId)
      let existing = resolved.existing
      place(resolved.key, WorkSubagentSnapshot(
        taskId: resolved.adoptedPlaceholder ? taskId : existing?.taskId ?? taskId,
        agentId: normalizedWorkSubagentAgentId(agentId) ?? existing?.agentId,
        agentType: normalizedWorkSubagentAgentId(agentType) ?? existing?.agentType,
        provider: existing?.provider,
        parentToolUseId: normalizedWorkSubagentAgentId(parentToolUseId) ?? existing?.parentToolUseId,
        // Keep the first task description as the card name. Progress text often
        // contains the current activity and should remain status detail.
        description: existing?.description ?? longerWorkSubagentText(nil, description) ?? "Subagent",
        background: existing?.background ?? false,
        label: trimmedWorkSubagentText(label) ?? existing?.label,
        model: trimmedWorkSubagentText(model) ?? existing?.model,
        reasoningEffort: trimmedWorkSubagentText(reasoningEffort) ?? existing?.reasoningEffort,
        status: .running,
        lastToolName: toolName ?? existing?.lastToolName,
        latestSummary: preferredWorkSubagentSummary(existing?.latestSummary, incoming: summary),
        turnId: turnId ?? existing?.turnId,
        startedAt: existing?.startedAt ?? envelope.timestamp,
        updatedAt: envelope.timestamp,
        taskType: trimmedWorkSubagentText(envelope.subagentTaskType) ?? existing?.taskType,
        command: longerWorkSubagentText(existing?.command, envelope.subagentCommand),
        spawnKind: envelope.subagentSpawnKind ?? existing?.spawnKind,
        readOnly: envelope.subagentReadOnly == true || existing?.readOnly == true,
        parentAgentId: trimmedWorkSubagentText(envelope.subagentParentAgentId) ?? existing?.parentAgentId,
        spawnDepth: envelope.subagentSpawnDepth ?? existing?.spawnDepth,
        resourceLinks: envelope.subagentResourceLinks.isEmpty ? (existing?.resourceLinks ?? []) : envelope.subagentResourceLinks,
        stopSource: existing?.stopSource,
        stopReason: existing?.stopReason,
        resultLanded: existing?.resultLanded ?? false,
        lastActivity: preferredWorkSubagentSummary(existing?.lastActivity, incoming: summary),
        startNotLoaded: existing?.startNotLoaded ?? true
      ), order: resolved.order)
    case .subagentResult(let taskId, let agentId, let agentType, let parentToolUseId, let status, let summary, let label, let model, let reasoningEffort, let turnId):
      let normalized = workSubagentStatus(from: status)
      let resolved = resolve(taskId: taskId, agentId: agentId, parentToolUseId: parentToolUseId)
      let existing = resolved.existing
      let description = existing?.description ?? "Subagent"
      let resultLanded = existing?.resultLanded == true || normalized == .succeeded
      place(resolved.key, WorkSubagentSnapshot(
        taskId: resolved.adoptedPlaceholder ? taskId : existing?.taskId ?? taskId,
        agentId: normalizedWorkSubagentAgentId(agentId) ?? existing?.agentId,
        agentType: normalizedWorkSubagentAgentId(agentType) ?? existing?.agentType,
        provider: existing?.provider,
        parentToolUseId: normalizedWorkSubagentAgentId(parentToolUseId) ?? existing?.parentToolUseId,
        description: description,
        background: existing?.background ?? false,
        label: trimmedWorkSubagentText(label) ?? existing?.label,
        model: trimmedWorkSubagentText(model) ?? existing?.model,
        reasoningEffort: trimmedWorkSubagentText(reasoningEffort) ?? existing?.reasoningEffort,
        status: normalized,
        lastToolName: existing?.lastToolName,
        latestSummary: preferredWorkSubagentSummary(existing?.latestSummary, incoming: summary),
        turnId: turnId ?? existing?.turnId,
        startedAt: existing?.startedAt ?? envelope.timestamp,
        updatedAt: envelope.timestamp,
        taskType: trimmedWorkSubagentText(envelope.subagentTaskType) ?? existing?.taskType,
        command: longerWorkSubagentText(existing?.command, envelope.subagentCommand),
        spawnKind: envelope.subagentSpawnKind ?? existing?.spawnKind,
        readOnly: envelope.subagentReadOnly == true || existing?.readOnly == true,
        parentAgentId: trimmedWorkSubagentText(envelope.subagentParentAgentId) ?? existing?.parentAgentId,
        spawnDepth: envelope.subagentSpawnDepth ?? existing?.spawnDepth,
        resourceLinks: envelope.subagentResourceLinks.isEmpty ? (existing?.resourceLinks ?? []) : envelope.subagentResourceLinks,
        stopSource: trimmedWorkSubagentText(envelope.stopSource) ?? existing?.stopSource,
        stopReason: trimmedWorkSubagentText(envelope.stopReason) ?? existing?.stopReason,
        resultLanded: resultLanded,
        lastActivity: filteredWorkSubagentLastActivity(existing?.lastActivity, description: description),
        startNotLoaded: existing?.startNotLoaded ?? true
      ), order: resolved.order)
    default:
      break
    }
  }

  return entries.values
    .sorted { $0.order < $1.order }
    .map { $0.snapshot }
}

/// Mirrors desktop `chatSubagents.ts` `deriveSubagentTimelineRows`: lifecycle
/// progress enriches the folded snapshot but never creates a timeline row.
func buildWorkSubagentTimelineRows(
  from rawTranscript: [WorkChatEnvelope],
  snapshots: [WorkSubagentSnapshot]? = nil
) -> [WorkSubagentTimelineRow] {
  // Same collapse the snapshot fold runs, so the row scan sees exactly one
  // result frame per agent and `firstResult` lands on the real one.
  let transcript = collapseLegacyWorkSubagentResultEnvelopes(rawTranscript)
  let foldedSnapshots = snapshots ?? buildWorkSubagentSnapshots(from: transcript)
  let resolvedKeysByParent = buildResolvedWorkSubagentKeysByParent(from: transcript)
  var positionedRows: [(index: Int, row: WorkSubagentTimelineRow)] = []

  for snapshot in foldedSnapshots {
    let snapshotKeys = Set([
      normalizedWorkSubagentAgentId(snapshot.taskId),
      normalizedWorkSubagentAgentId(snapshot.agentId),
    ].compactMap { $0 })
    let resolvedKey = normalizedWorkSubagentAgentId(snapshot.agentId) ?? snapshot.taskId
    let parent = normalizedWorkSubagentAgentId(snapshot.parentToolUseId)
    let canAdoptParentPlaceholder = parent.flatMap { parent in
      let resolved = resolvedKeysByParent[parent]
      return resolved?.count == 1 && resolved?.contains(resolvedKey) == true
    } ?? false

    var firstStarted: (index: Int, timestamp: String)?
    var firstResult: (index: Int, timestamp: String)?
    var resultSummary: String?

    for (index, envelope) in transcript.enumerated() {
      let taskId: String
      let agentId: String?
      let parentToolUseId: String?
      let isStarted: Bool
      let isResult: Bool
      let summary: String?

      switch envelope.event {
      case .subagentStarted(let value, let agent, _, let parentValue, _, _, _, _, _, _):
        taskId = value
        agentId = agent
        parentToolUseId = parentValue
        isStarted = true
        isResult = false
        summary = nil
      case .subagentProgress:
        continue
      case .subagentResult(let value, let agent, _, let parentValue, _, let valueSummary, _, _, _, _):
        taskId = value
        agentId = agent
        parentToolUseId = parentValue
        isStarted = false
        isResult = true
        summary = valueSummary
      default:
        continue
      }

      let eventKeys = Set([
        normalizedWorkSubagentAgentId(taskId),
        normalizedWorkSubagentAgentId(agentId),
      ].compactMap { $0 })
      let directMatch = !snapshotKeys.isDisjoint(with: eventKeys)
      let normalizedParent = normalizedWorkSubagentAgentId(parentToolUseId)
      let parentPlaceholderMatch = canAdoptParentPlaceholder
        && normalizedWorkSubagentAgentId(agentId) == nil
        && normalizedWorkSubagentAgentId(taskId) == parent
        && normalizedParent == parent
      guard directMatch || parentPlaceholderMatch else { continue }

      if isStarted {
        if envelope.subagentResumed == true {
          firstStarted = (index, envelope.timestamp)
          firstResult = nil
          resultSummary = nil
        } else if firstStarted == nil {
          firstStarted = (index, envelope.timestamp)
        }
      }
      if isResult {
        if firstResult == nil {
          firstResult = (index, envelope.timestamp)
        }
        resultSummary = preferredWorkSubagentSummary(resultSummary, incoming: summary)
      }
    }

    if isBackgroundShellCommand(taskType: snapshot.taskType, agentType: snapshot.agentType) {
      guard snapshot.status != .running, let firstResult else { continue }
      let presentation = workBackgroundCommandPresentation(snapshot.command ?? snapshot.description)
      positionedRows.append((
        firstResult.index,
        WorkSubagentTimelineRow(
          kind: .backgroundCommand,
          snapshot: snapshot,
          timestamp: firstResult.timestamp,
          summary: nil,
          commandLabel: presentation.label.isEmpty ? "Background command" : presentation.label,
          exitLabel: workBackgroundCommandExitLabel(summary: resultSummary, status: snapshot.status)
        )
      ))
      continue
    }

    // Only real subagents (non-background agentType, or subagent/local_workflow
    // task type) produce spawn/result rows. Bare lifecycle events stay in the
    // Chat Info roster but do not clutter the timeline. Mirrors desktop
    // `deriveSubagentTimelineRows` gating on `isRealSubagent`.
    guard isRealSubagentTimelineRow(taskType: snapshot.taskType, agentType: snapshot.agentType) else {
      continue
    }

    if let firstStarted, firstResult == nil {
      positionedRows.append((
        firstStarted.index,
        WorkSubagentTimelineRow(
          kind: .spawn,
          snapshot: snapshot,
          timestamp: firstStarted.timestamp,
          summary: nil,
          commandLabel: nil,
          exitLabel: nil
        )
      ))
    }
    if let firstResult {
      let visibleSummary = isWorkSubagentPlaceholderSummary(resultSummary) ? nil : resultSummary
      // The result replaces the running card where the agent started (desktop
      // keeps the card's row), so a card never jumps down to its completion.
      // Only a result whose spawn is not loaded sits at the result itself.
      let anchor = firstStarted ?? firstResult
      positionedRows.append((
        anchor.index,
        WorkSubagentTimelineRow(
          kind: .result,
          snapshot: snapshot,
          timestamp: anchor.timestamp,
          summary: visibleSummary,
          commandLabel: nil,
          exitLabel: nil
        )
      ))
    }
  }

  return positionedRows
    .sorted { lhs, rhs in
      if lhs.index == rhs.index { return lhs.row.id < rhs.row.id }
      return lhs.index < rhs.index
    }
    .map(\.row)
}

private func workBackgroundCommandExitLabel(
  summary: String?,
  status: WorkSubagentSnapshot.Status
) -> String {
  if let summary,
     let match = workRegexPrefixMatch(
       #".*?exit(?:ed)?(?:\s+with)?(?:\s+code)?\s*[:=]?\s*(-?\d+)"#,
       in: summary
     ),
     match.numberOfRanges > 1,
     let range = Range(match.range(at: 1), in: summary) {
    return "exit \(summary[range])"
  }
  switch status {
  case .running: return "running"
  case .succeeded: return "completed"
  case .failed: return "failed"
  case .stopped: return "stopped"
  }
}

private func workSubagentLifecycleIds(from transcript: [WorkChatEnvelope]) -> Set<String> {
  var ids: Set<String> = []
  for envelope in transcript {
    let taskId: String
    let agentId: String?
    let agentType: String?
    switch envelope.event {
    case .subagentStarted(let value, let agent, let type, _, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      agentType = type
    case .subagentProgress(let value, let agent, let type, _, _, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      agentType = type
    case .subagentResult(let value, let agent, let type, _, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      agentType = type
    default:
      continue
    }
    if !isRealSubagentTimelineRow(taskType: envelope.subagentTaskType, agentType: agentType) {
      continue
    }
    if let task = normalizedWorkSubagentAgentId(taskId) { ids.insert(task) }
    if let agent = normalizedWorkSubagentAgentId(agentId) { ids.insert(agent) }
  }
  return ids
}

func buildWorkScheduledWorkSnapshots(from transcript: [WorkChatEnvelope]) -> [WorkScheduledWorkSnapshot] {
  struct Entry {
    var snapshot: WorkScheduledWorkSnapshot
    var order: Int
  }

  var entries: [String: Entry] = [:]
  var nextOrder = 0
  let subagentIds = workSubagentLifecycleIds(from: transcript)

  for envelope in transcript {
    guard case .scheduledWorkUpdate(
      let id,
      let kind,
      let status,
      let origin,
      let title,
      let summary,
      let prompt,
      let reason,
      let cron,
      let nextRunAt,
      let lastRunAt,
      let firedAt,
      let late,
      let recurring,
      let durable,
      let sourceToolUseId,
      let sourceTaskId,
      let turnId,
      let error
    ) = envelope.event else {
      continue
    }

    let key = id.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else { continue }
    let normalizedKind = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if normalizedKind == "background_task",
       let sourceId = normalizedWorkSubagentAgentId(sourceTaskId),
       subagentIds.contains(sourceId) {
      continue
    }
    let existing = entries[key]
    let displayTitle = nonEmptyWorkTimelineText(title)
      ?? existing?.snapshot.title
      ?? workScheduledWorkDefaultTitle(kind: kind)

    entries[key] = Entry(
      snapshot: WorkScheduledWorkSnapshot(
        id: key,
        kind: kind,
        status: status,
        origin: origin,
        title: displayTitle,
        summary: nonEmptyWorkTimelineText(summary) ?? existing?.snapshot.summary,
        prompt: nonEmptyWorkTimelineText(prompt) ?? existing?.snapshot.prompt,
        reason: nonEmptyWorkTimelineText(reason) ?? existing?.snapshot.reason,
        cron: nonEmptyWorkTimelineText(cron) ?? existing?.snapshot.cron,
        nextRunAt: nonEmptyWorkTimelineText(nextRunAt) ?? existing?.snapshot.nextRunAt,
        lastRunAt: nonEmptyWorkTimelineText(lastRunAt) ?? existing?.snapshot.lastRunAt,
        firedAt: nonEmptyWorkTimelineText(firedAt) ?? existing?.snapshot.firedAt,
        late: late ?? existing?.snapshot.late,
        recurring: recurring ?? existing?.snapshot.recurring,
        durable: durable ?? existing?.snapshot.durable,
        cancellable: existing?.snapshot.cancellable,
        sourceToolUseId: nonEmptyWorkTimelineText(sourceToolUseId) ?? existing?.snapshot.sourceToolUseId,
        sourceTaskId: nonEmptyWorkTimelineText(sourceTaskId) ?? existing?.snapshot.sourceTaskId,
        turnId: nonEmptyWorkTimelineText(turnId) ?? existing?.snapshot.turnId,
        error: nonEmptyWorkTimelineText(error) ?? existing?.snapshot.error,
        createdAt: existing?.snapshot.createdAt ?? envelope.timestamp,
        updatedAt: envelope.timestamp
      ),
      order: existing?.order ?? nextOrder
    )
    if existing == nil {
      nextOrder += 1
    }
  }

  return entries.values
    .sorted { lhs, rhs in
      if lhs.snapshot.updatedAt == rhs.snapshot.updatedAt {
        return lhs.order < rhs.order
      }
      return lhs.snapshot.updatedAt > rhs.snapshot.updatedAt
    }
    .map(\.snapshot)
}

func workBackgroundJobEntryId(taskId: String?) -> String? {
  let key = taskId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return key.isEmpty ? nil : "background-job:\(key)"
}

func buildWorkBackgroundJobs(from snapshots: [WorkScheduledWorkSnapshot]) -> [WorkBackgroundJobModel] {
  snapshots.compactMap { snapshot in
    guard snapshot.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "background_task" else {
      return nil
    }
    let id = workBackgroundJobEntryId(taskId: snapshot.sourceTaskId) ?? "background-job:\(snapshot.id)"
    return WorkBackgroundJobModel(
      id: id,
      taskId: snapshot.sourceTaskId,
      title: snapshot.title,
      status: snapshot.status,
      startedAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
      durationLabel: formattedSessionDuration(startedAt: snapshot.createdAt, endedAt: snapshot.updatedAt),
      turnId: snapshot.turnId
    )
  }
  .sorted { lhs, rhs in
    if lhs.startedAt == rhs.startedAt { return lhs.id < rhs.id }
    return lhs.startedAt < rhs.startedAt
  }
}

/// Reconciles transcript presentation events with the host's durable management
/// store. A nil or empty managed list keeps transcript behavior so a transient
/// empty host snapshot cannot hide still-live provider work; once the host has
/// managed rows, that list is authoritative for active durable schedules.
func mergeManagedWorkScheduledWorkSnapshots(
  local: [WorkScheduledWorkSnapshot],
  managedWork: [AgentChatScheduledWorkItem]?
) -> [WorkScheduledWorkSnapshot] {
  guard let managedWork else { return local }

  let activeDurableStatuses: Set<String> = ["scheduled", "paused", "running", "fired"]
  let managedIds = Set(managedWork.map(\.id))
  let hasManagedRows = !managedWork.isEmpty
  var snapshots = Dictionary(
    uniqueKeysWithValues: local
      .filter { snapshot in
        let status = snapshot.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return !(hasManagedRows
          && snapshot.durable == true
          && activeDurableStatuses.contains(status)
          && !managedIds.contains(snapshot.id))
      }
      .map { ($0.id, $0) }
  )

  for item in managedWork {
    let origin: String
    switch item.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "cron": origin = "cron"
    case "loop": origin = "loop"
    default: origin = "schedule_wakeup"
    }
    snapshots[item.id] = WorkScheduledWorkSnapshot(
      id: item.id,
      kind: item.kind,
      status: item.status,
      origin: origin,
      title: item.title,
      summary: item.outcomeSummary,
      prompt: item.prompt,
      reason: item.reason,
      cron: item.cron,
      nextRunAt: item.nextRunAt,
      lastRunAt: item.lastRunAt,
      firedAt: nil,
      late: item.late,
      recurring: item.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "cron",
      durable: item.durable,
      cancellable: item.cancellable,
      sourceToolUseId: nil,
      sourceTaskId: nil,
      turnId: nil,
      error: nil,
      createdAt: item.createdAt,
      updatedAt: item.lastRunAt ?? item.createdAt
    )
  }

  return snapshots.values.sorted { lhs, rhs in
    if lhs.updatedAt == rhs.updatedAt { return lhs.id < rhs.id }
    return lhs.updatedAt > rhs.updatedAt
  }
}

private func workScheduledWorkDefaultTitle(kind: String) -> String {
  switch kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "wakeup":
    return "Scheduled wakeup"
  case "cron":
    return "Scheduled task"
  case "loop":
    return "Loop wakeup"
  case "remote_trigger":
    return "Remote trigger"
  case "background_task":
    return "Background work"
  default:
    return "Scheduled work"
  }
}

/// Mirrors desktop `chatScheduledWork.ts` schedule/background partitioning.
func workChatInfoScheduleItems(
  _ snapshots: [WorkScheduledWorkSnapshot]
) -> [WorkScheduledWorkSnapshot] {
  let scheduleKinds: Set<String> = ["wakeup", "cron", "loop", "remote_trigger"]
  // A restart resume is no scheduled work the user set up: the desktop
  // leaves it out of every schedule listing and the next-wake time, and the
  // restart notice already says the agent continues.
  return snapshots.filter {
    scheduleKinds.contains($0.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
      && !workIsRestartResumeScheduleId($0.id)
  }
}

func workChatInfoBackgroundItems(
  _ snapshots: [WorkScheduledWorkSnapshot]
) -> [WorkScheduledWorkSnapshot] {
  snapshots.filter {
    $0.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "background_task"
  }
}

func workSubagentIsEarlier(_ snapshot: WorkSubagentSnapshot) -> Bool {
  // A child chat waiting on the user is live work, whatever its spawn result.
  guard !snapshot.needsInput else { return false }
  return snapshot.status == .succeeded || snapshot.status == .stopped
}

func workBackgroundItemIsEarlier(_ snapshot: WorkScheduledWorkSnapshot) -> Bool {
  let status = snapshot.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return status == "completed" || status == "cancelled" || status == "stopped"
}

func workScheduleItemIsFiredOneShotWakeup(_ snapshot: WorkScheduledWorkSnapshot) -> Bool {
  let kind = snapshot.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let status = snapshot.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return (kind == "wakeup" || kind == "loop")
    && snapshot.recurring != true
    && (status == "fired" || status == "completed")
}

func workScheduleItemIsEarlier(_ snapshot: WorkScheduledWorkSnapshot) -> Bool {
  if workScheduleItemIsFiredOneShotWakeup(snapshot) { return true }
  let status = snapshot.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return status == "completed" || status == "cancelled" || status == "stopped"
}

func workChatInfoSubagents(
  _ snapshots: [WorkSubagentSnapshot]
) -> [WorkSubagentSnapshot] {
  snapshots.filter {
    !isBackgroundShellCommand(taskType: $0.taskType, agentType: $0.agentType)
  }
}

func workChatInfoItemCount(
  subagents: [WorkSubagentSnapshot],
  scheduledWork: [WorkScheduledWorkSnapshot]
) -> Int {
  workChatInfoSubagents(subagents).count
    + workChatInfoBackgroundItems(scheduledWork).count
    + workChatInfoScheduleItems(scheduledWork).count
}

func workBackgroundCommandSource(_ snapshot: WorkScheduledWorkSnapshot) -> String {
  nonEmptyWorkTimelineText(snapshot.prompt)
    ?? nonEmptyWorkTimelineText(snapshot.title)
    ?? nonEmptyWorkTimelineText(snapshot.summary)
    ?? nonEmptyWorkTimelineText(snapshot.reason)
    ?? "Background work"
}

private func buildResolvedWorkSubagentKeysByParent(from transcript: [WorkChatEnvelope]) -> [String: Set<String>] {
  var keysByParent: [String: Set<String>] = [:]
  for envelope in transcript {
    let taskId: String
    let agentId: String?
    let parentToolUseId: String?
    switch envelope.event {
    case .subagentStarted(let value, let agent, _, let parent, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      parentToolUseId = parent
    case .subagentProgress(let value, let agent, _, let parent, _, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      parentToolUseId = parent
    case .subagentResult(let value, let agent, _, let parent, _, _, _, _, _, _):
      taskId = value
      agentId = agent
      parentToolUseId = parent
    default:
      continue
    }
    guard let parent = normalizedWorkSubagentAgentId(parentToolUseId) else { continue }
    let key = normalizedWorkSubagentAgentId(agentId) ?? taskId
    guard key != parent else { continue }
    keysByParent[parent, default: []].insert(key)
  }
  return keysByParent
}

private func normalizedWorkSubagentAgentId(_ value: String?) -> String? {
  let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}

private func trimmedWorkSubagentText(_ value: String?) -> String? {
  let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}

func workSubagentStatus(from raw: String) -> WorkSubagentSnapshot.Status {
  switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "running", "started", "in_progress": return .running
  case "failed", "error", "cancelled", "canceled": return .failed
  case "stopped", "halted", "interrupted": return .stopped
  default: return .succeeded
  }
}

func workSubagentSnapshot(from remote: SyncService.AgentChatSubagentSnapshot) -> WorkSubagentSnapshot {
  let startedAt = remote.startTimestamp ?? remote.endTimestamp
  let updatedAt = remote.endTimestamp ?? remote.startTimestamp
  return WorkSubagentSnapshot(
    taskId: remote.taskId,
    agentId: normalizedWorkSubagentAgentId(remote.agentId),
    agentType: normalizedWorkSubagentAgentId(remote.agentType),
    provider: trimmedWorkSubagentText(remote.provider),
    parentToolUseId: normalizedWorkSubagentAgentId(remote.parentToolUseId),
    description: remote.description,
    background: remote.background ?? false,
    label: trimmedWorkSubagentText(remote.label),
    model: trimmedWorkSubagentText(remote.model),
    reasoningEffort: trimmedWorkSubagentText(remote.reasoningEffort),
    status: workSubagentStatus(from: remote.status),
    lastToolName: remote.lastToolName,
    latestSummary: remote.finalSummary ?? remote.summary,
    turnId: remote.turnId,
    startedAt: startedAt,
    updatedAt: updatedAt,
    parentAgentId: trimmedWorkSubagentText(remote.parentAgentId),
    spawnDepth: remote.spawnDepth,
    resourceLinks: remote.resourceLinks ?? [],
    resultLanded: workSubagentStatus(from: remote.status) == .succeeded,
    lastActivity: filteredWorkSubagentLastActivity(remote.summary, description: remote.description)
  )
}

func mergeWorkSubagentSnapshots(
  local: [WorkSubagentSnapshot],
  remote: [WorkSubagentSnapshot]
) -> [WorkSubagentSnapshot] {
  guard !remote.isEmpty else { return local }
  guard !local.isEmpty else { return remote }

  var merged = remote
  var indexByKey: [String: Int] = [:]

  func register(_ snapshot: WorkSubagentSnapshot, at index: Int) {
    for key in workSubagentSnapshotLookupKeys(snapshot) {
      indexByKey[key] = index
    }
  }

  for (index, snapshot) in merged.enumerated() {
    register(snapshot, at: index)
  }

  for snapshot in local {
    let index = workSubagentSnapshotLookupKeys(snapshot)
      .compactMap { indexByKey[$0] }
      .first
    if let index {
      merged[index] = mergedWorkSubagentSnapshot(remote: merged[index], local: snapshot)
      register(merged[index], at: index)
    } else {
      let index = merged.count
      merged.append(snapshot)
      register(snapshot, at: index)
    }
  }

  return merged
}

private func workSubagentSnapshotLookupKeys(_ snapshot: WorkSubagentSnapshot) -> [String] {
  var keys: [String] = []
  for value in [snapshot.agentId, Optional(snapshot.taskId), snapshot.parentToolUseId] {
    guard let key = normalizedWorkSubagentAgentId(value),
          !keys.contains(key)
    else { continue }
    keys.append(key)
  }
  return keys
}

private func mergedWorkSubagentSnapshot(
  remote: WorkSubagentSnapshot,
  local: WorkSubagentSnapshot
) -> WorkSubagentSnapshot {
  WorkSubagentSnapshot(
    taskId: remote.taskId,
    agentId: remote.agentId ?? local.agentId,
    agentType: local.agentType ?? remote.agentType,
    provider: preferredWorkSubagentText(local.provider, fallback: remote.provider),
    parentToolUseId: remote.parentToolUseId ?? local.parentToolUseId,
    description: preferredWorkSubagentText(remote.description, fallback: local.description) ?? "Subagent",
    background: remote.background || local.background,
    label: preferredWorkSubagentText(remote.label, fallback: local.label),
    model: preferredWorkSubagentText(remote.model, fallback: local.model),
    reasoningEffort: preferredWorkSubagentText(remote.reasoningEffort, fallback: local.reasoningEffort),
    status: mergedWorkSubagentStatus(remote: remote.status, local: local.status),
    lastToolName: local.lastToolName ?? remote.lastToolName,
    latestSummary: preferredWorkSubagentSummary(remote.latestSummary, incoming: local.latestSummary),
    turnId: remote.turnId ?? local.turnId,
    startedAt: remote.startedAt ?? local.startedAt,
    updatedAt: latestWorkSubagentTimestamp(remote.updatedAt, local.updatedAt),
    taskType: local.taskType ?? remote.taskType,
    command: longerWorkSubagentText(remote.command, local.command),
    spawnKind: local.spawnKind ?? remote.spawnKind,
    parentAgentId: local.parentAgentId ?? remote.parentAgentId,
    spawnDepth: local.spawnDepth ?? remote.spawnDepth,
    resourceLinks: local.resourceLinks.isEmpty ? remote.resourceLinks : local.resourceLinks,
    stopSource: local.stopSource ?? remote.stopSource,
    stopReason: local.stopReason ?? remote.stopReason,
    resultLanded: remote.resultLanded || local.resultLanded,
    lastActivity: preferredWorkSubagentSummary(remote.lastActivity, incoming: local.lastActivity)
  )
}

private func mergedWorkSubagentStatus(
  remote: WorkSubagentSnapshot.Status,
  local: WorkSubagentSnapshot.Status
) -> WorkSubagentSnapshot.Status {
  if remote != .running { return remote }
  if local != .running { return local }
  return .running
}

private func preferredWorkSubagentText(_ primary: String?, fallback: String?) -> String? {
  let primaryTrimmed = primary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  if !primaryTrimmed.isEmpty { return primary }
  let fallbackTrimmed = fallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return fallbackTrimmed.isEmpty ? nil : fallback
}

private func preferredWorkSubagentText(_ primary: String, fallback: String) -> String? {
  preferredWorkSubagentText(Optional(primary), fallback: Optional(fallback))
}

private func latestWorkSubagentTimestamp(_ lhs: String?, _ rhs: String?) -> String? {
  guard let lhs else { return rhs }
  guard let rhs else { return lhs }
  let lhsDate = workParsedDate(lhs) ?? .distantPast
  let rhsDate = workParsedDate(rhs) ?? .distantPast
  return rhsDate >= lhsDate ? rhs : lhs
}

func buildWorkTimeline(
  transcript: [WorkChatEnvelope],
  fallbackEntries: [AgentChatTranscriptEntry],
  toolCards: [WorkToolCardModel],
  commandCards: [WorkCommandCardModel],
  fileChangeCards: [WorkFileChangeCardModel],
  subagentRows: [WorkSubagentTimelineRow] = [],
  eventCards: [WorkEventCardModel],
  pendingInputs: [WorkPendingInputItem] = [],
  artifacts: [ComputerUseArtifactSummary],
  localEchoMessages: [WorkLocalEchoMessage],
  /// See `buildWorkChatTimelineSnapshot`. Anchors the quiet usage-limit footer
  /// to the turn the host's resume row names when the transcript's own `done`
  /// frame carried no 429.
  usageLimitTurnId: String? = nil,
  scheduledWorkSnapshots: [WorkScheduledWorkSnapshot]? = nil,
  sourceCountsByTurn: [String: Int]? = nil
) -> [WorkTimelineEntry] {
  let scheduledSnapshots = scheduledWorkSnapshots ?? buildWorkScheduledWorkSnapshots(from: transcript)
  let messages = transcript.isEmpty && !fallbackEntries.isEmpty
    ? fallbackEntries.map {
        WorkChatMessage(
          id: "fallback-\($0.id)",
          role: $0.role,
          markdown: $0.text,
          timestamp: $0.timestamp,
          turnId: $0.turnId,
          itemId: nil
        )
      }
    : buildWorkChatMessages(from: transcript)
  let turnEndMarkers = workTurnEndMarkers(
    from: transcript,
    usageLimitTurnId: usageLimitTurnId,
    sourceCountsByTurn: sourceCountsByTurn
  )
  return assembleWorkTimeline(
    stampedMessages: messages.map(workTimelineStampedMessage),
    pendingSteers: localEchoMessages.isEmpty ? [] : derivePendingWorkSteers(from: transcript),
    toolCards: toolCards,
    commandCards: commandCards,
    fileChangeCards: fileChangeCards,
    subagentRows: subagentRows,
    scheduledWorkSnapshots: scheduledSnapshots,
    eventCards: eventCards,
    adeCards: buildWorkAdeCards(from: transcript),
    turnEndMarkers: turnEndMarkers,
    artifacts: artifacts,
    localEchoMessages: localEchoMessages
  )
}

/// A folded message with its derived markdown metadata stamped. Stamped at the
/// end of the fold rather than at construction: the builders merge streaming
/// fragments by mutating `markdown` in place, so this is the first point where
/// a message's text is final. A pure function of the message.
func workTimelineStampedMessage(_ message: WorkChatMessage) -> WorkChatMessage {
  var message = message
  message.markdownDigest = workStableDigest(message.markdown)
  message.markdownUTF8Count = message.markdown.utf8.count
  let hasCarriageReturn = message.markdown.utf8.contains(0x0D)
  let normalizedMarkdown = hasCarriageReturn
    ? message.markdown.replacingOccurrences(of: "\r\n", with: "\n")
    : message.markdown
  message.markdownCharacterCount = normalizedMarkdown.count
  message.markdownLineCount = workAssistantMessageLineCount(normalizedMarkdown)
  message.markdownHasCarriageReturn = hasCarriageReturn
  message.markdownContainsFence = normalizedMarkdown.contains("```")
  message.markdownTrailingBacktickRun = workMarkdownTrailingBacktickRun(normalizedMarkdown)
  let classifier = WorkStreamingMonospacedClassifierState(text: normalizedMarkdown)
  message.markdownMonospacedClassifier = classifier
  message.markdownOpenFenceMarker = classifier.openFenceMarker
  return message
}

/// Everything `buildWorkTimeline` does after the per-source builders: ranks,
/// echo suppression, turn-end rows and their proof counts, the sort, the id
/// dedupe and the collapse passes. Shared by the full build and the thread
/// engine's resumed fold so the two cannot drift.
///
/// - `pendingSteers` is only read when `localEchoMessages` is non-empty.
func assembleWorkTimeline(
  stampedMessages messages: [WorkChatMessage],
  pendingSteers: [WorkPendingSteerModel],
  toolCards: [WorkToolCardModel],
  commandCards: [WorkCommandCardModel],
  fileChangeCards: [WorkFileChangeCardModel],
  subagentRows: [WorkSubagentTimelineRow],
  scheduledWorkSnapshots scheduledSnapshots: [WorkScheduledWorkSnapshot],
  eventCards: [WorkEventCardModel],
  adeCards: [WorkAdeCardModel],
  turnEndMarkers: [WorkTurnEndMarker],
  artifacts: [ComputerUseArtifactSummary],
  localEchoMessages: [WorkLocalEchoMessage]
) -> [WorkTimelineEntry] {
  let backgroundJobs = buildWorkBackgroundJobs(from: scheduledSnapshots)
  let backgroundTaskIds = Set(backgroundJobs.compactMap { $0.taskId?.trimmingCharacters(in: .whitespacesAndNewlines) })
  let visibleSubagentRows = subagentRows.filter { row in
    guard row.kind == .backgroundCommand else { return true }
    return !backgroundTaskIds.contains(row.snapshot.taskId)
  }
  var entries: [WorkTimelineEntry] = messages.enumerated().map { index, message in
    WorkTimelineEntry(id: "message-\(message.id)", timestamp: message.timestamp, rank: index, payload: .message(message), turnId: message.turnId)
  }
  // Counted, not set-membership: two identical echoes must not both vanish on
  // one matching row. Built from `messages` rather than the transcript so the
  // fallback-entry path (empty transcript) still suppresses correctly. With no
  // echoes there is nothing to suppress, so the counts are skipped.
  var visibleLocalEchoMessages: [WorkLocalEchoMessage] = []
  if !localEchoMessages.isEmpty {
    var representedEchoKeyCounts: [String: Int] = [:]
    for steer in pendingSteers {
      guard let key = workLocalEchoDedupeKey(text: steer.text, attachments: steer.attachments) else { continue }
      representedEchoKeyCounts[key, default: 0] += 1
    }
    for message in messages where message.role.lowercased() == "user" {
      guard let key = workLocalEchoDedupeKey(text: message.markdown, attachments: message.attachments) else { continue }
      representedEchoKeyCounts[key, default: 0] += 1
    }
    visibleLocalEchoMessages = workUnrepresentedLocalEchoMessages(
      localEchoMessages,
      representedKeyCounts: representedEchoKeyCounts
    )
  }

  entries.append(contentsOf: toolCards.enumerated().map { index, card in
    WorkTimelineEntry(id: "tool-\(card.id)", timestamp: card.startedAt, rank: 1_000 + index, payload: .toolCard(card), turnId: card.turnId)
  })

  entries.append(contentsOf: commandCards.enumerated().map { index, card in
    WorkTimelineEntry(id: "command-\(card.id)", timestamp: card.timestamp, rank: 1_250 + index, payload: .commandCard(card), turnId: card.turnId)
  })

  entries.append(contentsOf: fileChangeCards.enumerated().map { index, card in
    WorkTimelineEntry(id: "file-change-\(card.id)", timestamp: card.timestamp, rank: 1_375 + index, payload: .fileChangeCard(card), turnId: card.turnId)
  })

  // One entry per card; adjacent cards join a grid at presentation, after the
  // rows the thread does not draw are gone (`workGroupingPresentedRuns`).
  entries.append(contentsOf: visibleSubagentRows.enumerated().map { index, row in
    WorkTimelineEntry(id: row.id, timestamp: row.timestamp, rank: 1_450 + index, payload: .subagent(row), turnId: row.snapshot.turnId)
  })

  // A restart resume draws no schedule row: the restart notice says the
  // agent continues (desktop `isRestartResumeScheduleId`). One ADE could not
  // send keeps its row, so the chat says why the agent did not continue.
  let scheduleSnapshots = scheduledSnapshots.filter {
    $0.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() != "background_task"
      && !(workIsRestartResumeScheduleId($0.id) && !workIsUndeliveredSchedule(summary: $0.summary, error: $0.error))
  }
  entries.append(contentsOf: scheduleSnapshots.enumerated().map { index, snapshot in
    WorkTimelineEntry(
      id: "scheduled-work:\(snapshot.id)",
      timestamp: snapshot.createdAt,
      rank: 1_475 + index,
      payload: .scheduledWork(snapshot),
      turnId: snapshot.turnId
    )
  })

  entries.append(contentsOf: backgroundJobs.enumerated().map { index, job in
    WorkTimelineEntry(
      id: job.id,
      timestamp: job.startedAt,
      rank: 1_480 + index,
      payload: .backgroundJob(job),
      turnId: job.turnId
    )
  })

  entries.append(contentsOf: eventCards.enumerated().map { index, card in
    WorkTimelineEntry(id: "event-\(card.id)", timestamp: card.timestamp, rank: 1_500 + index, payload: .eventCard(card), turnId: card.turnId)
  })

  // Derived from the transcript rather than passed in: `ade_card` merges by
  // `cardId`, so there is no per-envelope card list for a caller to hold.
  entries.append(contentsOf: adeCards.enumerated().map { index, card in
    WorkTimelineEntry(
      id: "ade-card-\(card.id)",
      timestamp: card.timestamp,
      rank: 1_600 + index,
      payload: .adeCard(card),
      turnId: card.turnId
    )
  })

  // Pending inputs (approval / question / permission / plan-approval /
  // model-selection) are no longer emitted as inline transcript entries. They
  // render in the single consolidated pending-input strip pinned above the
  // composer (`WorkChatSessionView.consolidatedPendingInputStrip`), matching the
  // desktop approval card. `pendingInputs` still drives `suppressedItemIds`
  // above so the originating tool/approval envelopes stay hidden from the
  // transcript.

  // Usage rides on the turn-end line (desktop `DoneTurnDivider`); there is no
  // standalone usage row. Proof counts are stamped after the sort below.
  entries.append(contentsOf: turnEndMarkers.enumerated().map { index, marker in
    WorkTimelineEntry(
      id: "turn-end-\(marker.turnId)",
      timestamp: marker.time,
      rank: 1_700 + index,
      payload: .turnEndMarker(marker),
      turnId: marker.turnId
    )
  })

  entries.append(contentsOf: artifacts.enumerated().map { index, artifact in
    WorkTimelineEntry(id: "artifact-\(artifact.id)", timestamp: artifact.createdAt, rank: 2_000 + index, payload: .proof([artifact]))
  })

  entries.append(contentsOf: visibleLocalEchoMessages.enumerated().map { index, echo in
    let message = WorkChatMessage(
      id: echo.id,
      role: "user",
      markdown: echo.text,
      markdownDigest: workStableDigest(echo.text),
      timestamp: echo.timestamp,
      turnId: nil,
      itemId: nil,
      deliveryState: echo.deliveryState,
      attachments: echo.attachments
    )
    return WorkTimelineEntry(id: "echo-\(echo.id)", timestamp: echo.timestamp, rank: 3_000 + index, payload: .message(message))
  })

  let sorted = entries.sorted { lhs, rhs in
    if lhs.timestamp == rhs.timestamp {
      return lhs.rank < rhs.rank
    }
    return lhs.timestamp < rhs.timestamp
  }
  // Defensive guard: `ForEach(visibleTimeline)` relies on unique entry ids, and SwiftUI
  // emits a runtime warning and undefined behavior if two rows share one. Dedup by id,
  // keeping the higher-ranked (i.e. later-bucket) entry on collision so completed tool
  // results win over a duplicate running card.
  var seen: [String: Int] = [:]
  var deduped: [WorkTimelineEntry] = []
  deduped.reserveCapacity(sorted.count)
  for entry in sorted {
    if let existing = seen[entry.id] {
      if entry.rank > deduped[existing].rank {
        deduped[existing] = entry
      }
    } else {
      seen[entry.id] = deduped.count
      deduped.append(entry)
    }
  }
  if !artifacts.isEmpty { workStampTurnProofCounts(&deduped) }
  // The spawn-completion folds run FIRST, on raw transcript adjacency. The tool
  // collapse buffers soft-break rows past a cluster, so `notice · tool · notice`
  // comes out of it as `toolGroup · notice · notice` — folding after that would
  // join two runs the parent's own work had separated. Desktop runs the same two
  // steps before any grouping: adjacency while rows are appended, then the stale
  // fold in `filterVisibleTranscriptRows`. The stale fold needs the adjacency
  // runs' counts, so it goes straight after.
  var folded = collapseConsecutiveSpawnCompletionEntries(deduped)
  folded = workFoldStaleSpawnCompletionEntries(folded)
  folded = collapseConsecutiveWorkToolEntries(folded)
  folded = collapseConsecutiveWorkActivityEntries(folded)
  folded = collapseActivityPhaseTimelineEntries(folded)
  if !artifacts.isEmpty { folded = workCollapsingInlineProof(folded) }
  return folded
}

/// Desktop's inline proof count: a run of consecutive proof rows becomes one
/// "N proof filed ›" line, keeping the first row's identity so the line holds
/// its place as it grows. Proof a "Filed proof" action row already pictures is
/// left out; the turn-end count still includes it.
private func workCollapsingInlineProof(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  var shownByActions = Set<String>()
  for entry in entries {
    guard case .toolGroup(let group) = entry.payload else { continue }
    for action in group.computerUseActions {
      shownByActions.formUnion(workComputerUseShownProofIds(action))
    }
  }
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var runIndex: Int?
  for entry in entries {
    guard case .proof(let artifacts) = entry.payload else {
      result.append(entry)
      runIndex = nil
      continue
    }
    let unshown = artifacts.filter { !shownByActions.contains($0.id) }
    guard !unshown.isEmpty else { continue }
    if let runIndex, case .proof(let earlier) = result[runIndex].payload {
      let anchor = result[runIndex]
      result[runIndex] = WorkTimelineEntry(id: anchor.id, timestamp: anchor.timestamp, rank: anchor.rank, payload: .proof(earlier + unshown), turnId: anchor.turnId)
    } else {
      runIndex = result.count
      result.append(WorkTimelineEntry(id: entry.id, timestamp: entry.timestamp, rank: entry.rank, payload: .proof(unshown), turnId: entry.turnId))
    }
  }
  return result
}

/// Stamp each turn-end marker with the proof captured while its turn ran
/// (desktop `turnProofTimeline.byDoneRowKey`): artifacts between the turn's
/// first row (a user message or any row naming a turn) and its `done`. The
/// artifacts themselves stay inline where they were captured; the count is the
/// `N proof` chip on the turn-end line.
private func workStampTurnProofCounts(_ entries: inout [WorkTimelineEntry]) {
  var turnStarted = false
  var proof: [ComputerUseArtifactSummary] = []
  for index in entries.indices {
    let entry = entries[index]
    switch entry.payload {
    case .proof(let artifacts):
      if turnStarted { proof.append(contentsOf: artifacts) }
    case .turnEndMarker(var marker):
      if !proof.isEmpty {
        marker.proofArtifacts = proof
        entries[index] = WorkTimelineEntry(id: entry.id, timestamp: entry.timestamp, rank: entry.rank, payload: .turnEndMarker(marker), turnId: entry.turnId)
      }
      turnStarted = false
      proof.removeAll()
    case .message(let message) where message.role.lowercased() == "user":
      turnStarted = true
    default:
      if entry.turnId != nil { turnStarted = true }
    }
  }
}

/// Fold a run of 2+ ADJACENT `spawn_completed` peer notices for the SAME child
/// chat into one row that counts its turns — desktop parity with the adjacency
/// fold in `collapseTranscriptRows`. The trailing `×N` is stamped by
/// `workFoldStaleSpawnCompletionEntries`, the step after this one, once the
/// child's total is known.
///
/// A parent that spawned a peer gets one notice per sibling TURN, so a chatty
/// child stacks a wall of identical ribbons. Adjacency-only on purpose: anything
/// the parent said or did in between separates the runs, and two different
/// children never share a row. The row keeps the FIRST entry's identity (stable
/// as the run grows) and the LAST entry's timestamp and wording (it reports the
/// most recent completion).
func collapseConsecutiveSpawnCompletionEntries(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var index = 0
  while index < entries.count {
    guard let anchor = workSpawnCompletionEntryCard(entries[index]) else {
      result.append(entries[index])
      index += 1
      continue
    }
    var end = index + 1
    var newest = anchor
    while end < entries.count,
          let next = workSpawnCompletionEntryCard(entries[end]),
          next.childId == anchor.childId {
      newest = next
      end += 1
    }
    let run = Array(entries[index..<end])
    index = end
    guard run.count >= 2 else {
      result.append(contentsOf: run)
      continue
    }
    let anchorCard = anchor.card
    let newestCard = newest.card
    // The wording stays the host's own: iOS re-states nothing, so a legacy
    // transcript's `Peer "X" turn finished` keeps those words through the fold.
    let folded = workSpawnCompletionRow(
      newestCard,
      id: anchorCard.id,
      turnId: anchorCard.turnId ?? newestCard.turnId,
      body: newestCard.body,
      turns: run.count,
      childId: anchor.childId
    )
    result.append(WorkTimelineEntry(
      id: run[0].id,
      timestamp: run[run.count - 1].timestamp,
      rank: run[0].rank,
      payload: .eventCard(folded),
      turnId: run[0].turnId
    ))
  }
  return result
}

/// The stale half of desktop `foldSpawnCompletionLines` (desktop also puts
/// neighbouring children on one line; the phone keeps a row per child): a
/// child's older notices are out of date as
/// soon as a newer one lands, wherever they sit. Only the child's NEWEST notice
/// stays, at its own position with its own timestamp, and it stands for every
/// turn the child has finished in this transcript. Without this a phone keeps a
/// stale "finished its turn" row for each child that spoke again after it.
///
/// Runs right after the adjacency fold, so each entry already carries its run's
/// count. A notice with no child id is never matched: it neither drops nor
/// counts, and keeps its own row. A child with one notice keeps its wording; a
/// child with more than one gets the trailing `×N` stamped here.
func workFoldStaleSpawnCompletionEntries(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  // Newest first: the first notice seen per child is the one that stays, and
  // each older one is dropped after its turns are added to the child's total.
  var turnsByChild: [String: Int] = [:]
  var stale = Set<Int>()
  for index in entries.indices.reversed() {
    guard let completion = workSpawnCompletionEntryCard(entries[index]) else { continue }
    if turnsByChild[completion.childId] != nil { stale.insert(index) }
    turnsByChild[completion.childId, default: 0] += completion.card.spawnCompletionTurns
  }
  guard !turnsByChild.isEmpty else { return entries }

  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count - stale.count)
  for index in entries.indices where !stale.contains(index) {
    let entry = entries[index]
    guard let completion = workSpawnCompletionEntryCard(entry),
          let turns = turnsByChild[completion.childId],
          turns > 1
    else {
      result.append(entry)
      continue
    }
    // The count trails the host's sentence, as the adjacency fold always did.
    let multiplier = "×\(turns)"
    let body = nonEmptyWorkTimelineText(completion.card.body)
      .map { "\($0) \(multiplier)" } ?? multiplier
    let card = workSpawnCompletionRow(
      completion.card,
      id: completion.card.id,
      turnId: completion.card.turnId,
      body: body,
      turns: turns,
      childId: completion.childId
    )
    result.append(WorkTimelineEntry(
      id: entry.id,
      timestamp: entry.timestamp,
      rank: entry.rank,
      payload: .eventCard(card),
      turnId: entry.turnId
    ))
  }
  return result
}

/// A spawn-completion row rebuilt with a new identity, body and turn count. The
/// notice's own fields (kind, timestamp, icon, tint, bullets, metadata and the
/// host's noticeKind) carry over, so the rebuilt row reads like the one it
/// replaces.
private func workSpawnCompletionRow(
  _ source: WorkEventCardModel,
  id: String,
  turnId: String?,
  body: String?,
  turns: Int,
  childId: String
) -> WorkEventCardModel {
  WorkEventCardModel(
    id: id,
    kind: source.kind,
    title: source.title,
    icon: source.icon,
    tint: source.tint,
    timestamp: source.timestamp,
    turnId: turnId,
    body: body,
    bullets: source.bullets,
    metadata: source.metadata,
    noticeKind: source.noticeKind,
    spawnCompletionChildId: childId,
    spawnCompletionTurns: turns
  )
}

/// The spawn-completion notice an entry carries, if it is one: the child chat it
/// reports on AND the card itself.
///
/// Both halves come back together because only the payload can answer either
/// question — asking for the child id and then re-matching the payload for the
/// card left the caller with two `case .eventCard` guards it could never fail,
/// which read like handled cases and were dead branches.
private func workSpawnCompletionEntryCard(
  _ entry: WorkTimelineEntry
) -> (childId: String, card: WorkEventCardModel)? {
  guard case .eventCard(let card) = entry.payload,
        let childId = card.spawnCompletionChildId else { return nil }
  return (childId, card)
}

/// Why a settled subagent result row can be folded away, or nil when it carries
/// a result the user has to read for itself. Mirrors desktop's
/// `stoppedGroupCauseOf`.
///
/// - `.interrupted`: a `.stopped` terminal status is only ever emitted when the
///   user interrupts a turn (the runtime settles every live subagent that way
///   on cancel), so it is always an interrupt casualty carrying no individual
///   summary.
/// - `.usageLimit`: a `.failed` row whose reason is the provider's limit. One
///   limit kills every in-flight agent within the same second with the same
///   sentence; N identical cards say nothing the count does not.
///
/// Every other failure keeps its own card — a real error is exactly the thing
/// that must not be summarized into a number.
func workSubagentStoppedGroupCause(
  _ entry: WorkTimelineEntry
) -> WorkSubagentStoppedGroupModel.Reason? {
  guard case .subagent(let row) = entry.payload, row.kind == .result else { return nil }
  switch row.snapshot.status {
  case .stopped:
    // A stopped agent whose report landed, or that says something beyond
    // "stopped", keeps its own card.
    if row.snapshot.resultLanded { return nil }
    if let summary = trimmedWorkSubagentText(row.summary), !workSubagentStopSentence(summary) { return nil }
    return .interrupted
  case .failed:
    let isUsageLimit = workTextIndicatesUsageLimit(row.summary)
      || workTextIndicatesUsageLimit(row.snapshot.latestSummary)
    return isUsageLimit ? .usageLimit : nil
  default:
    return nil
  }
}

/// The source is part of the desktop fold key. Missing or blank fields are an
/// explicit `unknown`, so an older event never joins a user-interrupt group.
private func normalizedWorkSubagentStopSource(_ value: String?) -> String {
  trimmedWorkSubagentText(value) ?? "unknown"
}

private func workSubagentStoppedGroupSource(_ entry: WorkTimelineEntry) -> String {
  guard case .subagent(let row) = entry.payload else { return "unknown" }
  // Desktop attributes failed usage-limit casualties to the provider even
  // when an older host omitted stopSource. Non-limit failures never reach this
  // fold, while stopped rows keep their wire source (or `unknown`).
  if row.snapshot.status == .failed {
    return "provider"
  }
  return normalizedWorkSubagentStopSource(row.snapshot.stopSource)
}

/// The reason is part of the desktop fold key. Missing or blank fields remain
/// distinct from a named reason so adjacent system stops cannot inherit the
/// wrong headline.
private func normalizedWorkSubagentStopReason(_ value: String?) -> String {
  trimmedWorkSubagentText(value) ?? "unknown"
}

private func workSubagentStoppedGroupReason(_ entry: WorkTimelineEntry) -> String {
  guard case .subagent(let row) = entry.payload else { return "unknown" }
  return normalizedWorkSubagentStopReason(row.snapshot.stopReason)
}

/// Desktop `SUBAGENT_STOP_SENTENCE`: a summary that only says the agent stopped.
private func workSubagentStopSentence(_ text: String) -> Bool {
  text.range(
    of: #"^(interrupted(\s+by\b.*)?|stopped(\s*[:—-].*)?|agent (stopped|interrupted))[.!]*$"#,
    options: [.regularExpression, .caseInsensitive]
  ) != nil
}

/// Fold each run of more than three ADJACENT subagent result rows that share
/// one foldable cause and stop source into a single expandable
/// `.subagentStoppedGroup` entry — desktop parity with
/// `groupStoppedSubagentResultCards`. Three or fewer stay cards in a grid.
///
/// One pass, not one per cause: a run breaks whenever the cause or source
/// changes, so a user interrupt and a system stop can never land in the same
/// group even when they sit next to each other. The group key derives from the
/// source, reason, and FIRST row's agent so it stays stable as the run grows.
func collapseSameCauseSubagentEntries(
  _ entries: [WorkTimelineEntry],
  causeOf: (WorkTimelineEntry) -> WorkSubagentStoppedGroupModel.Reason?
) -> [WorkTimelineEntry] {
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var index = 0
  while index < entries.count {
    guard let cause = causeOf(entries[index]) else {
      result.append(entries[index])
      index += 1
      continue
    }
    let stopSource = workSubagentStoppedGroupSource(entries[index])
    let stopReason = workSubagentStoppedGroupReason(entries[index])
    var end = index
    while end < entries.count,
          causeOf(entries[end]) == cause,
          workSubagentStoppedGroupSource(entries[end]) == stopSource,
          workSubagentStoppedGroupReason(entries[end]) == stopReason {
      end += 1
    }
    let run = Array(entries[index..<end])
    index = end
    guard run.count > workSubagentGridMaxColumns else {
      result.append(contentsOf: run)
      continue
    }
    let rows: [WorkSubagentTimelineRow] = run.compactMap { member in
      if case .subagent(let row) = member.payload { return row }
      return nil
    }
    let firstKey = rows.first.map { $0.snapshot.agentId ?? $0.snapshot.taskId } ?? run[0].id
    let rawStopReason = rows.first?.snapshot.stopReason
    let model = WorkSubagentStoppedGroupModel(
      id: "\(workSubagentStoppedGroupIdPrefix(cause))-\(stopSource)-\(stopReason)-\(firstKey)",
      rows: rows,
      reason: cause,
      stopSource: stopSource,
      stopReason: rawStopReason
    )
    result.append(WorkTimelineEntry(
      id: model.id,
      timestamp: run[run.count - 1].timestamp,
      rank: run[0].rank,
      payload: .subagentStoppedGroup(model),
      turnId: run[0].turnId
    ))
  }
  return result
}

/// Group ids are cause-scoped so a run that changes cause can never collide with
/// the run before it on the same lead agent.
private func workSubagentStoppedGroupIdPrefix(
  _ reason: WorkSubagentStoppedGroupModel.Reason
) -> String {
  switch reason {
  case .interrupted: return "subagent-stopped-group"
  case .usageLimit: return "subagent-usage-limit-group"
  }
}

/// `N tool(s) · M file(s)`: the turn-end line's work toggles, read aloud.
func workFormatTurnWorkSummaryLabel(toolCount: Int, fileCount: Int) -> String? {
  var parts: [String] = []
  if toolCount > 0 {
    parts.append("\(toolCount) \(toolCount == 1 ? "tool" : "tools")")
  }
  if fileCount > 0 {
    parts.append("\(fileCount) \(fileCount == 1 ? "file" : "files")")
  }
  return parts.isEmpty ? nil : parts.joined(separator: " · ")
}

// MARK: - Turn fold (desktop `shared/chatTurnFold.ts`)

/// A row's part in its turn's fold, in the vocabulary of desktop
/// `TurnFoldRowRole`.
private enum WorkTurnFoldRole {
  /// A user message. Starts a new visual response; never folds.
  case boundary
  /// The turn's `done` (its turn-end line).
  case turnEnd
  /// Assistant prose: the answer candidates. Non-answer narration folds;
  /// substantive prose and proof stay (`workTurnFoldProseStaysVisible`).
  case text
  /// Finished work that folds: thoughts, plan proposals, receipts, chips.
  case history
  /// Always visible: errors, subagent cards, proof, the task list, unknowns.
  case keep
  /// Visible only while it was still live when the turn ended.
  case keepIfLive(liveKeys: [String])
}

private struct WorkTurnFoldFacts {
  let role: WorkTurnFoldRole
  let turnId: String?
  /// A status or diagnostics receipt, or a row with no content. A fold that
  /// would hide only trivial rows is not drawn.
  let trivial: Bool
}

private let workTurnFoldHistoryEventKinds: Set<String> = [
  "reasoning", "plan", "planText", "contextCompact", "conversationReset", "autoApproval",
  "autoApprovalReview", "promptSuggestion", "codexState", "codexRecovery", "codexRecoveryReceipt",
  "turnDiagnostics", "turnDetails", "status", "activity", "activityBundle", "toolUseSummary",
  "command_lifecycle", "pendingInputResolved",
  // Resolved approval/question receipts: desktop keeps these only while they
  // still wait on the user, which the pending-input strip owns on the phone.
  "question", "approval", "planApproval", "permission", "todo",
]

private let workTurnFoldTrivialEventKinds: Set<String> = [
  "status", "activity", "activityBundle", "turnDiagnostics", "turnDetails",
]

/// Desktop `classifySystemNotice` for the phone's `notice` card: failures,
/// sign-in and usage limits stay; warnings, info, hooks, spawn chips and host
/// sleep chips are a record of the turn and fold.
private func workTurnFoldNoticeRole(_ card: WorkEventCardModel) -> WorkTurnFoldRole {
  if card.spawnCompletionChildId != nil { return .history }
  if card.tint == .danger { return .keep }
  // The restart line is the one place the chat says ADE restarted and the
  // agent continued (the resume message and its wake line draw nothing).
  if card.kind == "notice", workIsRestartInterruptedNotice(card.title) { return .keep }
  // The card carries the host's raw kind; the metadata label is only the
  // fallback for a card built before it did.
  let kind = card.noticeKind?.lowercased()
    ?? (card.metadata.first ?? "").lowercased().replacingOccurrences(of: " ", with: "_")
  switch kind {
  case "auth", "provider_health", "thread_error", "error", "rate_limit":
    return .keep
  case "warning", "info", "hook", "file_persist", "config", "subagent_spawned", "spawn_completed":
    return .history
  default:
    // Host sleep chips carry no kind label; they are history like on desktop.
    return card.icon == "moon.zzz" || card.icon == "play.circle" ? .history : .keep
  }
}

private func workTurnFoldRow(for entry: WorkTimelineEntry) -> WorkTurnFoldFacts {
  let turnId = normalizedWorkTurnId(entry.turnId)
  switch entry.payload {
  case .message(let message):
    let messageTurnId = normalizedWorkTurnId(message.turnId) ?? turnId
    if message.role.lowercased() == "user" {
      // A queued steer is not a message yet, so it must not split the turn.
      let queued = message.deliveryState?.lowercased() == "queued"
      return WorkTurnFoldFacts(role: queued ? .keep : .boundary, turnId: messageTurnId, trivial: false)
    }
    let empty = message.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return WorkTurnFoldFacts(role: .text, turnId: messageTurnId, trivial: empty)
  case .turnEndMarker:
    return WorkTurnFoldFacts(role: .turnEnd, turnId: turnId, trivial: true)
  case .toolCard, .commandCard, .fileChangeCard, .toolGroup, .changedFiles:
    return WorkTurnFoldFacts(role: .history, turnId: turnId, trivial: false)
  case .eventCard(let card):
    let trivial = workTurnFoldTrivialEventKinds.contains(card.kind)
      || (card.kind == "reasoning" && (card.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    if card.kind == "notice" {
      return WorkTurnFoldFacts(role: workTurnFoldNoticeRole(card), turnId: turnId, trivial: false)
    }
    let role: WorkTurnFoldRole = workTurnFoldHistoryEventKinds.contains(card.kind) ? .history : .keep
    return WorkTurnFoldFacts(role: role, turnId: turnId, trivial: trivial)
  case .backgroundJob(let job):
    return WorkTurnFoldFacts(role: .keepIfLive(liveKeys: [job.id]), turnId: turnId, trivial: false)
  case .backgroundJobRun(let run):
    return WorkTurnFoldFacts(role: .keepIfLive(liveKeys: run.jobs.map(\.id)), turnId: turnId, trivial: false)
  case .scheduledWork, .ctoNotes:
    return WorkTurnFoldFacts(role: .keepIfLive(liveKeys: [entry.id]), turnId: turnId, trivial: false)
  case .adeCard(let card):
    // A new-lane setup record folds once setup finished; every other card stays.
    let role: WorkTurnFoldRole = card.variant == "lane_setup" ? .keepIfLive(liveKeys: [entry.id]) : .keep
    return WorkTurnFoldFacts(role: role, turnId: turnId, trivial: false)
  case .subagent, .subagentGrid, .subagentStoppedGroup, .proof, .turnFold,
       .pendingQuestion, .pendingPermission, .pendingPlanApproval, .pendingModelSelection:
    return WorkTurnFoldFacts(role: .keep, turnId: turnId, trivial: false)
  }
}

/// Distinct subagents a row shows (desktop `subagentIdentity`).
private func workTurnFoldSubagentIds(_ payload: WorkTimelinePayload) -> [String] {
  switch payload {
  case .subagent(let row): return [row.snapshot.agentId ?? row.snapshot.taskId]
  case .subagentGrid(let grid): return grid.rows.map { $0.snapshot.agentId ?? $0.snapshot.taskId }
  case .subagentStoppedGroup(let group): return group.rows.map { $0.snapshot.agentId ?? $0.snapshot.taskId }
  default: return []
  }
}

private func workTurnFoldJobIsFailed(_ status: String) -> Bool {
  ["failed", "error"].contains(status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
}

private func workTurnFoldStatus(_ status: String) -> String {
  switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "interrupted", "stopped", "cancelled", "canceled": return "interrupted"
  case "failed", "error": return "failed"
  default: return "completed"
  }
}

private struct WorkTurnFoldPlan {
  let model: WorkTurnFoldModel
  let spanStart: Int
  let markerIndex: Int
  let hidden: Set<Int>
  let duplicateAnswers: Set<Int>
}

private let workTurnFoldAnswerMinChars = 400
private let workTurnFoldAnswerToPostscriptRatio = 3
private let workTurnFoldPostscriptMaxWorkRows = 3
/// Non-answer prose at least this long is substance, not narration, and stays
/// visible (desktop `TURN_FOLD_SUBSTANTIVE_PROSE_MIN_CHARS`).
private let workTurnFoldSubstantiveProseMinChars = workTurnFoldAnswerMinChars
/// Desktop `PROSE_IMAGE_PATTERN`: a markdown image.
private let workTurnFoldProseImagePattern = #"!\[[^\]\n]*\]\([^)\s][^)]*\)"#
/// Desktop `PROSE_PROOF_PATTERN`: any proof artifact reference.
private let workTurnFoldProseProofPattern = #"(?i)ade-proof://"#
/// Desktop `PROSE_STRUCTURE_PATTERN`: a list item, heading, fence or table separator.
private let workTurnFoldProseStructurePattern = #"(?m)^ {0,3}(?:[-*+] +\S|\d{1,3}[.)] +\S|#{1,6} +\S|```|~~~|\|? *:?-{3,}:? *\|)"#

/// A non-answer prose row that stays visible under the fold row instead of
/// folding (desktop `proseStaysVisible`). Proof always stays; otherwise long or
/// markdown-structured prose stays unless the provider labelled it
/// `commentary`. Short plain narration folds.
private func workTurnFoldProseStaysVisible(_ message: WorkChatMessage) -> Bool {
  let text = message.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !text.isEmpty else { return false }
  if text.range(of: workTurnFoldProseProofPattern, options: .regularExpression) != nil
    || text.range(of: workTurnFoldProseImagePattern, options: .regularExpression) != nil {
    return true
  }
  let phase = message.textPhase?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if phase == "commentary" {
    return false
  }
  // A partial answer is content the terminal answer does not repeat, so it is
  // never narration to fold away — no matter how short it is (desktop
  // `proseStaysVisible`). The length bar governs providers that label nothing.
  if phase == "partial_answer" {
    return true
  }
  // UTF-16 code units, matching desktop `String.length`.
  return text.utf16.count >= workTurnFoldSubstantiveProseMinChars
    || text.range(of: workTurnFoldProseStructurePattern, options: .regularExpression) != nil
}

/// The answer of a turn with no `final_answer` label (desktop
/// `answerBeforePostscript`). The last prose, except when it is a postscript
/// to a much longer text: the model answers in full, runs a cleanup tool (or
/// starts an agent), then writes one more line or a status paragraph. Then the
/// long text is the answer, and the postscript stays visible below it. The
/// postscript has no length cap of its own; the ratio is the test.
private func workTurnFoldAnswerBeforePostscript(
  entries: [WorkTimelineEntry],
  rows: [WorkTurnFoldFacts],
  windowStart: Int,
  lastText: Int,
  turnId: String
) -> Int {
  guard lastText >= 0 else { return lastText }
  func proseLength(_ index: Int) -> Int {
    guard case .message(let message) = entries[index].payload else { return 0 }
    // UTF-16 code units, matching desktop `String.length`. Grapheme-cluster
    // counts (`String.count`) disagree for emoji and combining marks, which
    // would make the two platforms fold the same turn differently.
    return message.markdown.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
  }
  let postscriptLength = proseLength(lastText)
  guard postscriptLength > 0 else { return lastText }
  var workRows = 0
  var index = lastText - 1
  while index >= windowStart {
    let row = rows[index]
    if case .text = row.role {
      if let rowTurnId = row.turnId, rowTurnId != turnId { index -= 1; continue }
      let answerLength = proseLength(index)
      // Empty prose draws nothing; step over it whether or not the surface
      // flagged the row trivial (the phone adapter does; a surface that did not
      // would otherwise let an empty row end the search).
      if row.trivial || answerLength == 0 { index -= 1; continue }
      if case .message(let message) = entries[index].payload,
         message.textPhase?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "commentary" {
        return lastText
      }
      return answerLength >= workTurnFoldAnswerMinChars
        && answerLength >= postscriptLength * workTurnFoldAnswerToPostscriptRatio
        ? index
        : lastText
    }
    if !row.trivial {
      workRows += 1
      if workRows > workTurnFoldPostscriptMaxWorkRows { return lastText }
    }
    index -= 1
  }
  return lastText
}

/// One finished turn's fold, or nil when it does not fold (desktop `foldTurn`).
private func workTurnFoldPlan(
  entries: [WorkTimelineEntry],
  rows: [WorkTurnFoldFacts],
  windowStart: Int,
  markerIndex: Int,
  marker: WorkTurnEndMarker,
  turnId: String,
  deferredTurnId: String?,
  expandedTurnIds: Set<String>,
  toolActivity: WorkTurnToolActivityIndex?
) -> WorkTurnFoldPlan? {
  // The answer: the last prose of this turn, or its last `final_answer` when
  // the provider labelled one. Commentary is never the answer. A turn with no
  // answer (tool-only, interrupted before text) does not fold.
  var lastText = -1
  var lastFinalAnswer = -1
  for index in windowStart..<markerIndex {
    let row = rows[index]
    guard case .text = row.role else { continue }
    if let rowTurnId = row.turnId, rowTurnId != turnId { continue }
    guard case .message(let message) = entries[index].payload else { continue }
    let phase = message.textPhase?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if phase == "commentary" { continue }
    lastText = index
    if phase == "final_answer" { lastFinalAnswer = index }
  }
  let answerIndex = lastFinalAnswer >= 0
    ? lastFinalAnswer
    : workTurnFoldAnswerBeforePostscript(
      entries: entries, rows: rows, windowStart: windowStart, lastText: lastText, turnId: turnId
    )
  guard answerIndex >= 0 else { return nil }

  let answerText: String = {
    guard case .message(let message) = entries[answerIndex].payload else { return "" }
    return message.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
  }()
  var hidden = Set<Int>()
  var duplicates = Set<Int>()
  var hidesContent = false
  var jobCount = 0
  var failedJobCount = 0
  for index in windowStart..<answerIndex {
    let row = rows[index]
    switch entries[index].payload {
    case .backgroundJob(let job):
      jobCount += 1
      if workTurnFoldJobIsFailed(job.status) { failedJobCount += 1 }
    case .backgroundJobRun(let run):
      jobCount += run.jobs.count
      failedJobCount += run.jobs.filter { workTurnFoldJobIsFailed($0.status) }.count
    default:
      break
    }
    if let deferredTurnId, row.turnId == deferredTurnId { continue }
    let folds: Bool
    switch row.role {
    case .history, .turnEnd:
      folds = true
    case .text:
      folds = row.turnId == nil || row.turnId == turnId
    case .keepIfLive(let liveKeys):
      folds = !liveKeys.contains { marker.liveEntryIds.contains($0) }
    case .boundary, .keep:
      folds = false
    }
    guard folds else { continue }
    if case .text = row.role, case .message(let message) = entries[index].payload {
      // A word-for-word repeat of the answer folds however long it is; other
      // substantive prose and proof stay visible.
      if !answerText.isEmpty,
         message.markdown.utf8.count >= answerText.utf8.count,
         message.markdown.trimmingCharacters(in: .whitespacesAndNewlines) == answerText {
        duplicates.insert(index)
      } else if workTurnFoldProseStaysVisible(message) {
        continue
      }
    }
    hidden.insert(index)
    if !row.trivial { hidesContent = true }
  }
  // A fold over nothing but receipts and empty rows is noise: draw the rows.
  guard hidesContent else { return nil }

  var subagentIds = Set<String>()
  for index in windowStart..<markerIndex {
    subagentIds.formUnion(workTurnFoldSubagentIds(entries[index].payload))
  }
  // Tool and file counts cover the whole turn, from the per-turn activity
  // index (desktop `byDoneRowKey`): tool rows are not drawn in the thread, so
  // they cannot be counted from it. Callers without an index count the tool
  // rows still in the window.
  let toolCount: Int
  let fileCount: Int
  if let toolActivity {
    toolCount = toolActivity.completedByTurnId[marker.turnId]?.count ?? 0
    fileCount = toolActivity.completedFilesByTurnId[marker.turnId]?.count ?? 0
  } else {
    var tools = 0
    var files = 0
    for index in windowStart..<markerIndex {
      switch entries[index].payload {
      case .toolCard, .commandCard: tools += 1
      case .fileChangeCard: files += 1
      case .toolGroup(let group): tools += group.count
      case .changedFiles(let group): files += group.count
      default: break
      }
    }
    toolCount = tools
    fileCount = files
  }

  return WorkTurnFoldPlan(
    model: WorkTurnFoldModel(
      id: "turn-fold:\(turnId)",
      turnId: turnId,
      turnEndTurnId: marker.turnId,
      isExpanded: expandedTurnIds.contains(turnId),
      status: workTurnFoldStatus(marker.status),
      durationLabel: marker.workedDurationLabel,
      toolCount: toolCount,
      fileCount: fileCount,
      subagentCount: subagentIds.count,
      jobCount: jobCount,
      failedJobCount: failedJobCount,
      sourceCount: marker.sourceCount,
      proofArtifactIds: marker.proofArtifacts.map(\.id)
    ),
    spanStart: windowStart,
    markerIndex: markerIndex,
    hidden: hidden,
    duplicateAnswers: duplicates
  )
}

/// Every finished turn folds its intermediate work into one
/// `Worked for 4m 12s · 18 tools` row (desktop `deriveTurnFolds` +
/// `applyChatTranscriptTurnFolds`, rules in `shared/chatTurnFold.ts`).
///
/// A turn's window starts after the nearest user message or the previous turn
/// end, so a steer starts a new visual response and a turn with no user
/// message (a wake, a background completion, the first turn of a paged-in
/// window) starts after the previous turn. The fold row takes the place of the
/// window's first row; a closed fold drops its hidden rows; an open fold shows
/// the whole span in order, minus earlier rows that repeat the answer word for
/// word. Rows after the answer never fold. Every other row keeps its entry, so
/// row ids (and measured heights) stay put. One O(n) pass.
func workApplyingTurnFolds(
  _ entries: [WorkTimelineEntry],
  expandedTurnIds: Set<String> = [],
  toolActivity: WorkTurnToolActivityIndex? = nil
) -> [WorkTimelineEntry] {
  let rows = entries.map(workTurnFoldRow(for:))
  var plans: [WorkTurnFoldPlan] = []
  var foldedTurnIds = Set<String>()
  var endedTurnIds = Set<String>()
  var windowStart = 0
  var boundaryTurnId: String?
  var windowTurnIds = Set<String>()
  var deferredBoundary: (index: Int, turnId: String)?
  for index in entries.indices {
    let row = rows[index]
    if case .boundary = row.role {
      // A queued follow-up keeps its original position when delivered. If it
      // names a later turn while this window already names another, it opens
      // the next window instead of truncating the turn still running.
      if let turnId = row.turnId, !windowTurnIds.isEmpty, !windowTurnIds.contains(turnId) {
        if deferredBoundary == nil { deferredBoundary = (index, turnId) }
        continue
      }
      windowStart = index + 1
      boundaryTurnId = row.turnId
      windowTurnIds = row.turnId.map { [$0] } ?? []
      continue
    }
    guard case .turnEnd = row.role, case .turnEndMarker(let marker) = entries[index].payload else {
      // A late row of a turn that already ended (a card that updated after
      // its `done`) does not claim the window: it would make the next turn's
      // user message and `done` look foreign and stop every later fold.
      if let turnId = row.turnId, turnId != deferredBoundary?.turnId, !endedTurnIds.contains(turnId) {
        windowTurnIds.insert(turnId)
      }
      continue
    }
    let explicitTurnId = marker.turnId.hasPrefix("fallback-") ? nil : normalizedWorkTurnId(marker.turnId)
    // A subagent's `done` inside the parent's window neither ends the window
    // nor folds a turn of its own.
    if let explicitTurnId, !windowTurnIds.isEmpty, !windowTurnIds.contains(explicitTurnId) { continue }
    if let explicitTurnId { endedTurnIds.insert(explicitTurnId) }
    let turnId = explicitTurnId
      ?? boundaryTurnId
      ?? (windowStart..<index).reversed().lazy.compactMap { rows[$0].role.isText ? rows[$0].turnId : nil }.first
      ?? marker.turnId
    if !foldedTurnIds.contains(turnId), windowStart < index,
       let plan = workTurnFoldPlan(
         entries: entries,
         rows: rows,
         windowStart: windowStart,
         markerIndex: index,
         marker: marker,
         turnId: turnId,
         deferredTurnId: deferredBoundary?.turnId,
         expandedTurnIds: expandedTurnIds,
         toolActivity: toolActivity
       ) {
      plans.append(plan)
      foldedTurnIds.insert(turnId)
    }
    if let deferred = deferredBoundary {
      windowStart = deferred.index + 1
      boundaryTurnId = deferred.turnId
      windowTurnIds = [deferred.turnId]
      deferredBoundary = nil
    } else {
      windowStart = index + 1
      boundaryTurnId = nil
      windowTurnIds = []
    }
  }
  guard !plans.isEmpty else { return entries }

  var foldByStart: [Int: WorkTurnFoldModel] = [:]
  var foldedMarkerIndices = Set<Int>()
  var skipped = Set<Int>()
  for plan in plans {
    foldByStart[plan.spanStart] = plan.model
    foldedMarkerIndices.insert(plan.markerIndex)
    skipped.formUnion(plan.model.isExpanded ? plan.duplicateAnswers : plan.hidden)
  }
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  for index in entries.indices {
    let entry = entries[index]
    if let model = foldByStart[index] {
      result.append(WorkTimelineEntry(
        id: model.id,
        timestamp: entry.timestamp,
        rank: entry.rank,
        payload: .turnFold(model),
        turnId: model.turnId
      ))
    }
    if skipped.contains(index) { continue }
    if foldedMarkerIndices.contains(index), case .turnEndMarker(var marker) = entry.payload {
      // The tool and file counts moved up to the fold row.
      marker.workSummaryInFold = true
      result.append(WorkTimelineEntry(id: entry.id, timestamp: entry.timestamp, rank: entry.rank, payload: .turnEndMarker(marker), turnId: entry.turnId))
      continue
    }
    result.append(entry)
  }
  return result
}

private extension WorkTurnFoldRole {
  var isText: Bool {
    if case .text = self { return true }
    return false
  }
}

/// The rows the transcript actually draws, from the rows the timeline holds.
///
/// Tool and file-change rows are not drawn (desktop drops `work_log_group`):
/// a finished turn's tools and files live on its fold row and turn-end line,
/// and the running turn's tools on the working indicator. Only the exact rows
/// the activity index attached to a turn — finished, or running while the
/// chat streams — are dropped, so an orphan cluster from a turn that never
/// ended stays inline rather than vanishing. Low-signal activity summaries and
/// the per-turn todo rows (the task list card carries them) are omitted too.
func workPresentedTimelineEntries(
  _ timeline: [WorkTimelineEntry],
  provider: String? = nil,
  /// The caller's already-built index for this exact timeline. Passing it
  /// skips a second full tool-activity walk; nil keeps the old behavior.
  toolActivity: WorkTurnToolActivityIndex? = nil,
  isStreaming: Bool = false
) -> [WorkTimelineEntry] {
  let hidesPromptSuggestions = provider.map { providerFamilyKey($0) == "claude" } == true
  let index = toolActivity ?? workTurnToolActivityIndex(from: timeline)
  let claimedInlineGroupIds = index.claimedInlineGroupIds
  let liveGroupIds = isStreaming ? index.activeInlineGroupIds : []
  let drawn = timeline.compactMap { entry -> WorkTimelineEntry? in
    switch entry.payload {
    case .toolGroup(let group):
      if claimedInlineGroupIds.contains(entry.id) || liveGroupIds.contains(entry.id) {
        // A cluster holding computer-use actions (`ade screen click …`) stays
        // in the thread as those actions (desktop keeps the same
        // `work_log_group` rows); the rest of its tools live on the turn line.
        let actions = workComputerUseActions(from: group.members)
        guard !actions.isEmpty else { return nil }
        var actionGroup = group
        actionGroup.computerUseActions = actions
        return WorkTimelineEntry(
          id: entry.id,
          timestamp: entry.timestamp,
          rank: entry.rank,
          payload: .toolGroup(actionGroup),
          turnId: entry.turnId
        )
      }
    case .changedFiles:
      if claimedInlineGroupIds.contains(entry.id) || liveGroupIds.contains(entry.id) {
        return nil
      }
    default:
      break
    }
    guard case .eventCard(let card) = entry.payload else { return entry }
    switch card.kind {
    case "activity", "activityBundle", "todo":
      return nil
    case "promptSuggestion":
      return hidesPromptSuggestions ? nil : entry
    default:
      return entry
    }
  }
  return workGroupingPresentedRuns(workMarkCompactComputerUseRuns(drawn))
}

/// Only a turn's newest computer-use run draws its newest action in full;
/// every earlier run of that turn draws compact, as on desktop.
func workMarkCompactComputerUseRuns(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  func turnKey(_ entry: WorkTimelineEntry, _ group: WorkToolGroupModel) -> String {
    entry.turnId ?? group.turnId ?? "entry:\(entry.id)"
  }
  var lastIndexByTurn: [String: Int] = [:]
  for (index, entry) in entries.enumerated() {
    if case .toolGroup(let group) = entry.payload, !group.computerUseActions.isEmpty {
      lastIndexByTurn[turnKey(entry, group)] = index
    }
  }
  guard lastIndexByTurn.count > 0 else { return entries }
  return entries.enumerated().map { index, entry in
    guard case .toolGroup(var group) = entry.payload, !group.computerUseActions.isEmpty else { return entry }
    let compact = lastIndexByTurn[turnKey(entry, group)] != index
    guard compact != group.computerUseCompact else { return entry }
    group.computerUseCompact = compact
    return WorkTimelineEntry(id: entry.id, timestamp: entry.timestamp, rank: entry.rank, payload: .toolGroup(group), turnId: entry.turnId)
  }
}

/// Up to three subagent cards side by side on desktop (`SUBAGENT_CARD_GRID_MAX_COLUMNS`).
let workSubagentGridMaxColumns = 3

/// Runs of drawn rows that share one row, in desktop's order and on the rows
/// the thread draws, so a hidden tool row never splits a run:
/// 1. more than three adjacent same-cause stopped cards → one stopped group
///    (`groupStoppedSubagentResultCards`);
/// 2. adjacent subagent cards → one side-by-side grid keyed by its first card
///    (`groupSubagentCardGrids`), so a card joining never moves the others;
/// 3. 2+ adjacent background jobs → one job group keyed by its first job
///    (`groupBackgroundJobRuns`), split where one was still running when its
///    turn ended and the next was not, since the turn fold keeps one and
///    hides the other.
func workGroupingPresentedRuns(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  let grouped = collapseSameCauseSubagentEntries(entries, causeOf: workSubagentStoppedGroupCause)
  var liveAtTurnEnd = Set<String>()
  for entry in grouped {
    if case .turnEndMarker(let marker) = entry.payload { liveAtTurnEnd.formUnion(marker.liveEntryIds) }
  }
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(grouped.count)
  var index = 0
  while index < grouped.count {
    let anchor = grouped[index]
    switch anchor.payload {
    case .subagent(let first) where first.kind != .backgroundCommand:
      var rows = [first]
      var end = index + 1
      while end < grouped.count, case .subagent(let next) = grouped[end].payload, next.kind != .backgroundCommand {
        rows.append(next)
        end += 1
      }
      if rows.count > 1 {
        result.append(WorkTimelineEntry(
          id: anchor.id,
          timestamp: anchor.timestamp,
          rank: anchor.rank,
          payload: .subagentGrid(WorkSubagentTimelineGrid(id: anchor.id, rows: rows)),
          turnId: anchor.turnId
        ))
      } else {
        result.append(anchor)
      }
      index = end
    case .backgroundJob(let first):
      let firstLive = liveAtTurnEnd.contains(first.id)
      var jobs = [first]
      var end = index + 1
      while end < grouped.count, case .backgroundJob(let next) = grouped[end].payload,
            liveAtTurnEnd.contains(next.id) == firstLive {
        jobs.append(next)
        end += 1
      }
      if jobs.count > 1 {
        result.append(WorkTimelineEntry(
          id: anchor.id,
          timestamp: anchor.timestamp,
          rank: anchor.rank,
          payload: .backgroundJobRun(WorkBackgroundJobRunModel(id: anchor.id, jobs: jobs)),
          turnId: anchor.turnId
        ))
      } else {
        result.append(anchor)
      }
      index = end
    default:
      result.append(anchor)
      index += 1
    }
  }
  return result
}

/// Fold tool-like timeline entries (tool cards, commands, file changes) into
/// a single `.toolGroup` entry so the iOS chat mirrors the desktop
/// `work_log_group` behavior — one summary row per cluster instead of N
/// stacked cards that eat the phone viewport.
///
/// Low-signal event cards (status, activity, todo, etc.) do NOT break a tool
/// cluster — Claude and Cursor typically emit reasoning between tool calls, and
/// treating those as soft breaks keeps one tool group per burst. Hard boundaries
/// (messages, turn separators, approvals, pending inputs, usage summaries,
/// turn-end markers, artifacts) flush the cluster so the group never swallows a
/// different turn's work.
func collapseConsecutiveWorkToolEntries(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var cluster: [WorkTimelineEntry] = []
  var buffered: [WorkTimelineEntry] = []

  func flushCluster() {
    if !cluster.isEmpty {
      let members = cluster.compactMap(workToolGroupMember(from:))
      if members.count == cluster.count {
        let anchor = cluster[0]
        var readOnly: [WorkToolGroupMember] = []
        var codeChange: [WorkToolGroupMember] = []
        for member in members {
          if isCodeChangeMember(member) { codeChange.append(member) }
          else { readOnly.append(member) }
        }
        if !readOnly.isEmpty {
          let groupId = "tool-group:\(anchor.id)"
          result.append(WorkTimelineEntry(
            id: groupId,
            timestamp: anchor.timestamp,
            rank: anchor.rank,
            payload: .toolGroup(WorkToolGroupModel(id: groupId, members: readOnly, turnId: anchor.turnId)),
            turnId: anchor.turnId
          ))
        }
        if !codeChange.isEmpty {
          let groupId = "files-group:\(anchor.id)"
          let files = aggregateChangedFiles(from: codeChange)
          if !files.isEmpty {
            result.append(WorkTimelineEntry(
              id: groupId,
              timestamp: anchor.timestamp,
              rank: anchor.rank,
              payload: .changedFiles(WorkChangedFilesGroupModel(id: groupId, files: files, turnId: anchor.turnId)),
              turnId: anchor.turnId
            ))
          } else {
            // Aggregation found no extractable file paths (e.g. all members
            // are tool cards whose argsText didn't include `file_path`). Fall
            // back to a tool-group of the raw code-change members so the
            // activity still surfaces in the timeline rather than vanishing.
            let fallbackId = "tool-group-files:\(anchor.id)"
            result.append(WorkTimelineEntry(
              id: fallbackId,
              timestamp: anchor.timestamp,
              rank: anchor.rank,
              payload: .toolGroup(WorkToolGroupModel(id: fallbackId, members: codeChange, turnId: anchor.turnId)),
              turnId: anchor.turnId
            ))
          }
        }
      } else {
        // A member kind we don't recognise crept in — fall back to the raw
        // entries so we never silently drop transcript content.
        result.append(contentsOf: cluster)
      }
    }
    result.append(contentsOf: buffered)
    cluster.removeAll(keepingCapacity: true)
    buffered.removeAll(keepingCapacity: true)
  }

  for entry in entries {
    if workToolGroupMember(from: entry) != nil {
      // If we had buffered soft-break events between the previous cluster and
      // this new tool entry, flush them now so they land before the new group
      // rather than being absorbed into it.
      if cluster.isEmpty, !buffered.isEmpty {
        result.append(contentsOf: buffered)
        buffered.removeAll(keepingCapacity: true)
      }
      cluster.append(entry)
    } else if workToolGroupSoftBreak(entry) {
      if cluster.isEmpty {
        result.append(entry)
      } else {
        buffered.append(entry)
      }
    } else {
      flushCluster()
      result.append(entry)
    }
  }
  flushCluster()
  return result
}

private func workToolGroupMember(from entry: WorkTimelineEntry) -> WorkToolGroupMember? {
  switch entry.payload {
  case .toolCard(let card): return .tool(card)
  case .commandCard(let card): return .command(card)
  case .fileChangeCard(let card): return .fileChange(card)
  default: return nil
  }
}

/// Code-change membership: file_change events are always code-change; tool
/// cards route by their tool name (Edit / Write / MultiEdit / etc.). Commands
/// are always read-only since they don't directly mutate files in a way the
/// chat surface can attribute.
private func isCodeChangeMember(_ member: WorkToolGroupMember) -> Bool {
  switch member {
  case .tool(let card): return isCodeChangeToolName(card.toolName)
  case .command: return false
  case .fileChange: return true
  }
}

/// Aggregate the code-change members of a cluster into one `WorkChangedFileEntry`
/// per file path. Diff stats sum across every event that touched the same file;
/// the longest diff payload wins as the canonical text shown when the user
/// expands the row to view changes.
private func aggregateChangedFiles(from members: [WorkToolGroupMember]) -> [WorkChangedFileEntry] {
  struct Pending {
    var path: String
    var kind: String
    var additions: Int
    var deletions: Int
    var diff: String
    var status: WorkToolCardStatus
  }
  var byPath: [String: Pending] = [:]
  var order: [String] = []

  func upsert(path: String, kind: String, diff: String, status: WorkToolCardStatus) {
    let stats = aggregateDiffStats(diff)
    if var existing = byPath[path] {
      existing.additions += stats.additions
      existing.deletions += stats.deletions
      if diff.count > existing.diff.count { existing.diff = diff }
      // Promote to a "still running" status if any contributing event hasn't
      // finished — otherwise prefer the most recent terminal status.
      if status == .running { existing.status = .running }
      else if existing.status != .running { existing.status = status }
      byPath[path] = existing
    } else {
      byPath[path] = Pending(
        path: path,
        kind: kind,
        additions: stats.additions,
        deletions: stats.deletions,
        diff: diff,
        status: status
      )
      order.append(path)
    }
  }

  for member in members {
    switch member {
    case .fileChange(let card):
      upsert(path: card.path, kind: card.kind, diff: card.diff, status: card.status)
    case .tool(let card):
      // Code-change tools (Edit/Write/etc.) don't carry a structured file
      // path on iOS today; their `argsText` may include `file_path` JSON. We
      // skip them here unless we can extract a path — falling back to a
      // deterministic placeholder rather than emitting empty rows.
      if let path = extractCodeChangeFilePath(fromArgsText: card.argsText) {
        upsert(path: path, kind: "modify", diff: "", status: card.status)
      }
    case .command:
      continue
    }
  }

  return order.compactMap { path in
    guard let entry = byPath[path] else { return nil }
    return WorkChangedFileEntry(
      id: path,
      path: entry.path,
      kind: entry.kind,
      additions: entry.additions,
      deletions: entry.deletions,
      diff: entry.diff,
      status: entry.status
    )
  }
}

/// Lightweight `file_path` / `path` extractor for code-change tool argsText.
/// The argsText is pretty-printed JSON so a regex over the canonical key form
/// is good enough — we're only using it to surface the path on the row, not
/// for any execution-critical decision.
private let workCodeChangeFilePathRegexes: [NSRegularExpression] = [
  #""file_path"\s*:\s*"([^"]+)""#,
  #""path"\s*:\s*"([^"]+)""#,
].compactMap { try? NSRegularExpression(pattern: $0) }

private func extractCodeChangeFilePath(fromArgsText argsText: String?) -> String? {
  guard let argsText, !argsText.isEmpty else { return nil }
  // Compiled once: this runs for every code-change tool card on every
  // timeline rebuild. `NSRegularExpression` matching is thread-safe.
  let range = NSRange(argsText.startIndex..<argsText.endIndex, in: argsText)
  for regex in workCodeChangeFilePathRegexes {
    if let match = regex.firstMatch(in: argsText, range: range), match.numberOfRanges >= 2,
       let pathRange = Range(match.range(at: 1), in: argsText) {
      let value = String(argsText[pathRange])
      if !value.isEmpty { return value }
    }
  }
  return nil
}

/// Soft-break entries don't end a tool cluster — they get buffered and
/// re-emitted after the cluster so micro-events (reasoning, status pings,
/// todo updates, activity beacons) don't stop grouping. All transcript-level
/// boundaries (messages, turn separators, usage, pending inputs, artifacts,
/// completion reports, plans) are hard breaks too.
private func workToolGroupSoftBreak(_ entry: WorkTimelineEntry) -> Bool {
  guard case .eventCard(let card) = entry.payload else { return false }
  switch card.kind {
  case "reasoning", "status", "activity", "activityBundle", "todo", "notice",
       "autoApproval", "pendingInputResolved",
       "promptSuggestion", "toolUseSummary":
    return true
  default:
    return false
  }
}

private func activityPhaseTurnId(for entry: WorkTimelineEntry) -> String? {
  if case .eventCard(let card) = entry.payload, card.kind == "reasoning" {
    let parts = card.id.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
    if let turnIndex = parts.firstIndex(of: "turn"), turnIndex + 1 < parts.count {
      let candidate = parts[turnIndex + 1].trimmingCharacters(in: .whitespacesAndNewlines)
      if !candidate.isEmpty { return candidate }
    }
  }
  return nil
}

private enum ActivityPhaseMemberKind {
  case reasoning
  case work
}

private func activityPhaseMemberKind(for entry: WorkTimelineEntry) -> ActivityPhaseMemberKind? {
  switch entry.payload {
  case .eventCard(let card) where card.kind == "reasoning":
    return .reasoning
  case .toolGroup, .changedFiles:
    return .work
  default:
    return nil
  }
}

private func shouldCollapseActivityPhaseTimeline(
  totalRows: Int,
  reasoningRows: Int,
  workRows: Int
) -> Bool {
  totalRows >= 3 || reasoningRows >= 2 || workRows >= 2
}

private func mergeReasoningTimelineEntries(_ entries: [WorkTimelineEntry]) -> WorkTimelineEntry {
  let cards = entries.compactMap { entry -> WorkEventCardModel? in
    guard case .eventCard(let card) = entry.payload, card.kind == "reasoning" else { return nil }
    return card
  }
  let first = entries[0]
  let last = entries[entries.count - 1]
  let mergedBody = cards
    .compactMap { $0.body?.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .joined(separator: "\n\n---\n\n")
  let anchor = cards.first ?? WorkEventCardModel(
    id: first.id,
    kind: "reasoning",
    title: "Reasoning",
    icon: "brain.head.profile",
    tint: .secondary,
    timestamp: first.timestamp,
    body: nil,
    bullets: [],
    metadata: []
  )
  let mergedCard = WorkEventCardModel(
    id: "activity-phase-reasoning:\(first.id)",
    kind: anchor.kind,
    title: anchor.title,
    icon: anchor.icon,
    tint: anchor.tint,
    timestamp: last.timestamp,
    turnId: first.turnId,
    body: mergedBody.isEmpty ? anchor.body : mergedBody,
    bullets: anchor.bullets,
    metadata: anchor.metadata,
    planSteps: anchor.planSteps,
    isInProgress: cards.contains(where: \.isInProgress),
    questionModel: anchor.questionModel,
    planApprovalModel: anchor.planApprovalModel,
    resolution: anchor.resolution
  )
  return WorkTimelineEntry(
    id: mergedCard.id,
    timestamp: last.timestamp,
    rank: first.rank,
    payload: .eventCard(mergedCard),
    turnId: first.turnId
  )
}

private func mergeToolGroupTimelineEntries(_ entries: [WorkTimelineEntry]) -> WorkTimelineEntry {
  let groups = entries.compactMap { entry -> WorkToolGroupModel? in
    guard case .toolGroup(let group) = entry.payload else { return nil }
    return group
  }
  let first = entries[0]
  let merged = WorkToolGroupModel(
    id: "activity-phase-tools:\(first.id)",
    members: groups.flatMap(\.members),
    turnId: first.turnId
  )
  return WorkTimelineEntry(
    id: merged.id,
    timestamp: entries[entries.count - 1].timestamp,
    rank: first.rank,
    payload: .toolGroup(merged),
    turnId: first.turnId
  )
}

private func mergeChangedFilesTimelineEntries(_ entries: [WorkTimelineEntry]) -> WorkTimelineEntry {
  let groups = entries.compactMap { entry -> WorkChangedFilesGroupModel? in
    guard case .changedFiles(let group) = entry.payload else { return nil }
    return group
  }
  let first = entries[0]
  let merged = WorkChangedFilesGroupModel(
    id: "activity-phase-files:\(first.id)",
    files: groups.flatMap(\.files),
    turnId: first.turnId
  )
  return WorkTimelineEntry(
    id: merged.id,
    timestamp: entries[entries.count - 1].timestamp,
    rank: first.rank,
    payload: .changedFiles(merged),
    turnId: first.turnId
  )
}

/// Collapse alternating reasoning + tool activity into merged rows, mirroring
/// desktop `collapseGroupedActivityPhaseRows`.
func collapseActivityPhaseTimelineEntries(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var index = entries.startIndex

  while index < entries.endIndex {
    let entry = entries[index]
    guard let memberKind = activityPhaseMemberKind(for: entry) else {
      result.append(entry)
      index = entries.index(after: index)
      continue
    }

    var phaseTurnId = activityPhaseTurnId(for: entry)
    var phase: [WorkTimelineEntry] = [entry]
    var reasoningRows = memberKind == .reasoning ? 1 : 0
    var workRows = memberKind == .work ? 1 : 0
    let workFirst = memberKind == .work
    var cursor = entries.index(after: index)

    while cursor < entries.endIndex {
      let next = entries[cursor]
      guard let nextKind = activityPhaseMemberKind(for: next) else { break }
      let nextTurnId = activityPhaseTurnId(for: next)
      if let existingTurnId = phaseTurnId, let nextTurnId, nextTurnId != existingTurnId { break }
      if phaseTurnId == nil, let nextTurnId { phaseTurnId = nextTurnId }
      phase.append(next)
      if nextKind == .reasoning { reasoningRows += 1 } else { workRows += 1 }
      cursor = entries.index(after: cursor)
    }

    if shouldCollapseActivityPhaseTimeline(
      totalRows: phase.count,
      reasoningRows: reasoningRows,
      workRows: workRows
    ) {
      let reasoningEntries = phase.filter { activityPhaseMemberKind(for: $0) == .reasoning }
      let toolGroupEntries = phase.filter {
        if case .toolGroup = $0.payload { return true }
        return false
      }
      let changedFilesEntries = phase.filter {
        if case .changedFiles = $0.payload { return true }
        return false
      }
      let firstWorkEntry = phase.first {
        if case .toolGroup = $0.payload { return true }
        if case .changedFiles = $0.payload { return true }
        return false
      }

      func appendWorkGroups() {
        if case .changedFiles = firstWorkEntry?.payload {
          if !changedFilesEntries.isEmpty { result.append(mergeChangedFilesTimelineEntries(changedFilesEntries)) }
          if !toolGroupEntries.isEmpty { result.append(mergeToolGroupTimelineEntries(toolGroupEntries)) }
        } else {
          if !toolGroupEntries.isEmpty { result.append(mergeToolGroupTimelineEntries(toolGroupEntries)) }
          if !changedFilesEntries.isEmpty { result.append(mergeChangedFilesTimelineEntries(changedFilesEntries)) }
        }
      }

      if workFirst {
        appendWorkGroups()
        if !reasoningEntries.isEmpty { result.append(mergeReasoningTimelineEntries(reasoningEntries)) }
      } else {
        if !reasoningEntries.isEmpty { result.append(mergeReasoningTimelineEntries(reasoningEntries)) }
        appendWorkGroups()
      }
    } else {
      result.append(contentsOf: phase)
    }
    index = cursor
  }

  return result
}

private func collapseConsecutiveWorkActivityEntries(_ entries: [WorkTimelineEntry]) -> [WorkTimelineEntry] {
  var result: [WorkTimelineEntry] = []
  result.reserveCapacity(entries.count)
  var cluster: [WorkTimelineEntry] = []
  var clusterTurnId: String?
  // A subagent row is its own timeline boundary. It must not be swallowed into
  // the activity bundle, and it must not split same-turn activity that the
  // transcript interleaved around the spawn.
  var heldBoundaries: [WorkTimelineEntry] = []

  func isSubagentBoundary(_ entry: WorkTimelineEntry) -> Bool {
    switch entry.payload {
    case .subagent, .subagentStoppedGroup:
      return true
    default:
      return false
    }
  }

  func flushCluster() {
    defer {
      cluster.removeAll(keepingCapacity: true)
      clusterTurnId = nil
      heldBoundaries.removeAll(keepingCapacity: true)
    }
    let boundaries = heldBoundaries
    guard cluster.count > 1 else {
      result.append(contentsOf: cluster)
      result.append(contentsOf: boundaries)
      return
    }
    let cards = cluster.compactMap(workActivityCard(from:))
    guard cards.count == cluster.count, let anchor = cluster.first, let latest = cards.last else {
      result.append(contentsOf: cluster)
      result.append(contentsOf: boundaries)
      return
    }
    let summaries = cards.map(workActivityCardSummary).filter { !$0.isEmpty }
    let latestSummary = nonEmptyWorkTimelineText(latest.body) ?? summaries.last ?? latest.title
    let body = "\(cards.count) activity updates · \(truncatedWorkTimelineText(latestSummary, limit: 90))"
    let bundle = WorkEventCardModel(
      id: "activity-bundle:\(anchor.id)",
      kind: "activityBundle",
      title: "Activity",
      icon: "sparkles",
      tint: .accent,
      timestamp: latest.timestamp,
      body: body,
      bullets: Array(summaries.prefix(6)),
      metadata: []
    )
    result.append(contentsOf: boundaries)
    result.append(WorkTimelineEntry(
      id: "activity-bundle:\(anchor.id)",
      timestamp: anchor.timestamp,
      rank: anchor.rank,
      payload: .eventCard(bundle),
      turnId: anchor.turnId
    ))
  }

  for entry in entries {
    if let card = workActivityCard(from: entry) {
      let turnId = workActivityCardTurnId(from: card)
      if !cluster.isEmpty && (clusterTurnId == nil || turnId == nil || clusterTurnId != turnId) {
        flushCluster()
      }
      if cluster.isEmpty {
        clusterTurnId = turnId
      }
      cluster.append(entry)
    } else if isSubagentBoundary(entry) {
      heldBoundaries.append(entry)
    } else {
      flushCluster()
      result.append(entry)
    }
  }
  flushCluster()
  return result
}

private func workActivityCard(from entry: WorkTimelineEntry) -> WorkEventCardModel? {
  guard case .eventCard(let card) = entry.payload else { return nil }
  switch card.kind {
  case "activity", "todo": return card
  default: return nil
  }
}

private func workActivityCardId(sessionId: String, turnId: String?, fallback: String) -> String {
  guard let turnId = normalizedWorkTurnId(turnId) else { return fallback }
  return "\(fallback):activityTurn:\(sessionId):\(turnId)"
}

private func workActivityCardTurnId(from card: WorkEventCardModel) -> String? {
  let parts = card.id.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
  guard let markerIndex = parts.firstIndex(of: "activityTurn"), markerIndex + 2 < parts.count else {
    return nil
  }
  return normalizedWorkTurnId(parts[markerIndex + 2])
}

private func workActivityCardSummary(_ card: WorkEventCardModel) -> String {
  let pieces = [card.metadata.first, card.body, card.title]
    .compactMap { nonEmptyWorkTimelineText($0) }
  return pieces.first ?? card.title
}

func normalizedWorkLocalEchoText(_ text: String) -> String {
  // The host puts a sent review block ahead of the typed words; the echo only
  // ever holds the typed words, so the key compares those.
  workTextWithoutLeadingThreadReview(text)
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
}

/// Drops the echoes the transcript already represents, **counting** matches
/// rather than testing set membership.
///
/// Sending the same text twice ("ok", "continue") produces two echoes sharing
/// one dedupe key. A set-membership test removes both the moment a single
/// matching row lands, so the second bubble disappears until the next refresh.
/// Consuming one represented slot per echo keeps the second one on screen.
func workUnrepresentedLocalEchoMessages(
  _ echoes: [WorkLocalEchoMessage],
  representedKeyCounts: [String: Int]
) -> [WorkLocalEchoMessage] {
  guard !representedKeyCounts.isEmpty else { return echoes }
  var remaining = representedKeyCounts
  return echoes.filter { echo in
    guard let key = workLocalEchoDedupeKey(text: echo.text, attachments: echo.attachments),
          let available = remaining[key],
          available > 0
    else { return true }
    remaining[key] = available - 1
    return false
  }
}

/// The echoes still worth keeping after the transcript has caught up.
///
/// Idempotent by construction, which is the requirement: reconciliation runs
/// more than once against the same transcript (`loadTranscript` reconciles, then
/// the post-send pass reconciles again). Consuming a represented count per call
/// is not idempotent — with two identical sends and one canonical row, the first
/// call correctly retires one echo and the second applies the same count to the
/// already-pruned array and retires the survivor.
///
/// Retiring a key only once the transcript holds at least as many rows as there
/// are echoes for it is stable under repetition, and costs nothing in between:
/// `buildWorkTimeline` filters the surplus out of the rendered timeline, and
/// that filter is a pure function of the full echo list.
func workLocalEchoesRetiredByTranscript(
  _ echoes: [WorkLocalEchoMessage],
  transcript: [WorkChatEnvelope]
) -> [WorkLocalEchoMessage] {
  guard !echoes.isEmpty else { return echoes }
  let representedCounts = workRepresentedEchoKeyCounts(from: transcript)
  guard !representedCounts.isEmpty else { return echoes }

  var echoCounts: [String: Int] = [:]
  for echo in echoes {
    guard let key = workLocalEchoDedupeKey(text: echo.text, attachments: echo.attachments) else { continue }
    echoCounts[key, default: 0] += 1
  }

  return echoes.filter { echo in
    guard let key = workLocalEchoDedupeKey(text: echo.text, attachments: echo.attachments),
          let represented = representedCounts[key],
          let outstanding = echoCounts[key]
    else { return true }
    return represented < outstanding
  }
}

/// How many times each echo dedupe key is already represented in the transcript,
/// counting delivered user messages and pending steers.
func workRepresentedEchoKeyCounts(from transcript: [WorkChatEnvelope]) -> [String: Int] {
  var counts: [String: Int] = [:]
  for steer in derivePendingWorkSteers(from: transcript) {
    guard let key = workLocalEchoDedupeKey(text: steer.text, attachments: steer.attachments) else { continue }
    counts[key, default: 0] += 1
  }
  for envelope in transcript {
    guard case .userMessage(let text, let attachments, _, let steerId, let deliveryState, _) = envelope.event else {
      continue
    }
    // A queued steer is already counted above; counting its transcript row too
    // would consume two echo slots for one message.
    if deliveryState == "queued", steerId != nil { continue }
    guard let key = workLocalEchoDedupeKey(text: text, attachments: attachments) else { continue }
    counts[key, default: 0] += 1
  }
  return counts
}

func workLocalEchoDedupeKey(text: String, attachments: [AgentChatFileRef]?) -> String? {
  let normalized = normalizedWorkLocalEchoText(text)
  guard !normalized.isEmpty else { return nil }
  let attachmentKey = (attachments ?? [])
    .map { "\($0.type)|\($0.path)|\($0.url ?? "")" }
    .joined(separator: "\u{1f}")
  return "\(normalized)\u{1e}\(attachmentKey)"
}

func buildWorkCommandCards(from transcript: [WorkChatEnvelope]) -> [WorkCommandCardModel] {
  var byId: [String: WorkCommandCardModel] = [:]
  var order: [String] = []
  for envelope in transcript {
    guard case .command(let command, let cwd, let output, let status, let itemId, let exitCode, let durationMs, let turnId) = envelope.event else {
      continue
    }
    if byId[itemId] == nil { order.append(itemId) }
    byId[itemId] = WorkCommandCardModel(
      id: itemId,
      command: command,
      cwd: cwd,
      output: output,
      status: status,
      timestamp: envelope.timestamp,
      exitCode: exitCode,
      durationMs: durationMs,
      turnId: turnId
    )
  }
  return order.compactMap { byId[$0] }
}

func buildWorkFileChangeCards(from transcript: [WorkChatEnvelope]) -> [WorkFileChangeCardModel] {
  var byId: [String: WorkFileChangeCardModel] = [:]
  var order: [String] = []
  for envelope in transcript {
    guard case .fileChange(let path, let diff, let kind, let status, let itemId, let turnId) = envelope.event else {
      continue
    }
    if byId[itemId] == nil { order.append(itemId) }
    byId[itemId] = WorkFileChangeCardModel(
      id: itemId,
      path: path,
      diff: diff,
      kind: kind,
      status: status,
      timestamp: envelope.timestamp,
      turnId: turnId
    )
  }
  return order.compactMap { byId[$0] }
}

/// Collapse `ade_card` envelopes into one card per `cardId` — the same
/// keyed-upsert shape as `buildWorkFileChangeCards`, except the later emit is
/// MERGED over the earlier one instead of replacing it, so a terse progress
/// ping cannot erase rows an earlier emit established. First-seen order and the
/// first emit's timestamp are preserved so an updating card keeps its place in
/// the conversation.
func buildWorkAdeCards(from transcript: [WorkChatEnvelope]) -> [WorkAdeCardModel] {
  var byId: [String: WorkAdeCardModel] = [:]
  var order: [String] = []
  for envelope in sortedWorkChatEnvelopes(transcript) {
    guard case .adeCard(let card) = envelope.event else { continue }
    if let existing = byId[card.id] {
      byId[card.id] = existing.merging(card)
    } else {
      var seeded = card
      seeded.timestamp = envelope.timestamp
      order.append(card.id)
      byId[card.id] = seeded
    }
  }
  return order.compactMap { byId[$0] }
}

/// Map each resolved pending-input `itemId` to its resolution word so the
/// question / plan / approval cards can render the outcome inline.
///
/// First one wins, matching `resolvedInputStates` in `AgentChatMessageList.tsx`
/// — the two surfaces must not disagree about the same transcript. A second
/// receipt for one itemId is not a re-answer; it is a late click landing after
/// the asker is gone, which `settleUnclaimedPendingInput` records without any
/// runtime having acted on it (downgrading an accept to `cancelled`). Taking
/// the last would show that outcome on iOS for a tool that really ran, while
/// desktop kept showing the real one.
private func workPendingInputResolutions(from transcript: [WorkChatEnvelope]) -> [String: String] {
  var result: [String: String] = [:]
  for envelope in transcript {
    guard case .pendingInputResolved(let itemId, let resolution, _) = envelope.event else { continue }
    let trimmed = resolution.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { continue }
    guard result[itemId] == nil else { continue }
    result[itemId] = trimmed
  }
  return result
}

/// Set of pending-input `itemId`s whose resolution is rendered inline on a
/// question, plan-approval, or generic-approval card. Their standalone "Input
/// resolved" ribbon is folded away in `buildWorkEventCards`. Permission and
/// model-selection gates are excluded — they don't surface the resolution
/// inline, so their ribbon stays.
private func workResolvedInlineItemIds(from transcript: [WorkChatEnvelope]) -> Set<String> {
  var ids = Set<String>()
  for envelope in transcript {
    switch envelope.event {
    case .approvalRequest(let description, let detail, let itemId, _):
      if pendingWorkModelSelectionFromApproval(description: description, detail: detail, itemId: itemId) != nil {
        continue
      }
      if pendingWorkPlanApprovalFromApproval(description: description, detail: detail, itemId: itemId) != nil {
        ids.insert(itemId)
      } else if pendingWorkQuestionFromApproval(description: description, detail: detail, itemId: itemId) != nil {
        ids.insert(itemId)
      } else if pendingWorkPermissionFromApproval(description: description, detail: detail, itemId: itemId) != nil {
        continue
      } else {
        ids.insert(itemId)
      }
    case .structuredQuestion(_, _, let itemId, _):
      ids.insert(itemId)
    default:
      continue
    }
  }
  return ids
}

func buildWorkEventCards(
  from transcript: [WorkChatEnvelope],
  suppressedItemIds: Set<String> = [],
  taskList: WorkChatTaskListSnapshot? = nil,
  /// The session id of the WHOLE transcript, for a caller that passes a
  /// subsequence (the thread engine's sparse fold). Nil reads it from
  /// `transcript`.
  taskListSessionId: String? = nil
) -> [WorkEventCardModel] {
  var byId: [String: WorkEventCardModel] = [:]
  var order: [String] = []
  // Todo cards by session + turn, so a later plan naming every item can drop
  // them (desktop `dropTodoRowsCoveredByPlan`).
  var todoCardIdsByTurn: [String: [String]] = [:]
  let terminalDoneTurnIds = workTerminalDoneTurnIds(from: transcript)
  let recoveredCodexTurnIds = Set(transcript.compactMap { envelope -> String? in
    guard case .codexTurnRecovery(_, let receipt, let turnId) = envelope.event,
          receipt.state.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "recovered"
    else {
      return nil
    }
    return normalizedWorkTurnId(turnId)
  })
  // Join `pending_input_resolved` events onto the question / plan / approval
  // card they resolve so those cards can show the outcome inline. Any resolved
  // itemId that lands on such a card gets its standalone "Input resolved" ribbon
  // folded away (below) to avoid rendering the resolution twice.
  let resolutionByItemId = workPendingInputResolutions(from: transcript)
  let signInRecoveredIds = workSignInRecoveredIds(transcript)
  let deliveredQueueNoticeIds = workDeliveredQueueNoticeIds(transcript)
  let foldedResolutionItemIds = workResolvedInlineItemIds(from: transcript)
  // One ribbon per itemId, first receipt wins — the same rule (and the same
  // unsorted traversal order) as `workPendingInputResolutions` above, so the
  // ribbon can never disagree with the inline outcome. A gate can now carry two
  // receipts: a late click on a card whose asker is gone is settled by the
  // host's `settleUnclaimedPendingInput` with a downgraded `cancelled`, and
  // painting that beside the real outcome would read as two different answers
  // to one question. Only permission / model-selection gates reach here at all;
  // the rest are folded inline above.
  var ribbonedResolutionItemIds = Set<String>()
  // One error card per distinct error of a turn (desktop `errorKeysByTurn` in
  // `chatTranscriptRows.ts`): a provider that reports the same failure twice
  // draws it once. Errors with no turn are never merged.
  var errorKeysByTurn = Set<String>()
  for envelope in transcript {
    if case .error(let message, let detail, let category, let turnId, let title, let nextAction) = envelope.event,
       let turnKey = normalizedWorkTurnId(turnId) {
      let key = [
        turnKey,
        message.trimmingCharacters(in: .whitespacesAndNewlines),
        detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "\u{0}",
        category,
        title,
        nextAction,
      ].joined(separator: "\u{1F}")
      guard errorKeysByTurn.insert(key).inserted else { continue }
    }
    if !suppressedItemIds.isEmpty {
      switch envelope.event {
      case .approvalRequest(_, _, let itemId, _) where suppressedItemIds.contains(itemId):
        continue
      case .structuredQuestion(_, _, let itemId, _) where suppressedItemIds.contains(itemId):
        continue
      default:
        break
      }
    }
    if case .pendingInputResolved(let itemId, _, _) = envelope.event {
      if foldedResolutionItemIds.contains(itemId) { continue }
      guard ribbonedResolutionItemIds.insert(itemId).inserted else { continue }
    }
    if redundantWorkTerminalStatus(envelope.event, terminalDoneTurnIds: terminalDoneTurnIds) {
      continue
    }
    if deliveredQueueNoticeIds.contains(envelope.id) { continue }
    if case .todoUpdate(let items, let turnId) = envelope.event,
       let turnId,
       !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      let planId = workPlanCardId(sessionId: envelope.sessionId, turnId: turnId, fallback: envelope.id)
      if let existing = byId[planId], existing.kind == "plan" {
        let steps = foldingWorkTodoLines(items, into: existing.planSteps)
        byId[planId] = workPlanCard(existing, planSteps: steps)
        continue
      }
    }
    if case .codexTurnStalled(_, _, let turnId, _, _) = envelope.event,
       let turnId = normalizedWorkTurnId(turnId),
       recoveredCodexTurnIds.contains(turnId) {
      continue
    }
    guard var card = eventCard(
      for: envelope,
      resolutionByItemId: resolutionByItemId,
      signInRecovered: signInRecoveredIds.contains(envelope.id)
    ) else { continue }
    card.turnId = card.turnId ?? workTurnId(for: envelope.event)
    if let existing = byId[card.id], let merged = mergedWorkEventCard(existing, with: card) {
      var merged = merged
      merged.turnId = merged.turnId ?? card.turnId ?? existing.turnId
      byId[card.id] = merged
    } else {
      if byId[card.id] == nil { order.append(card.id) }
      byId[card.id] = card
    }
    switch envelope.event {
    case .todoUpdate(_, let turnId) where card.kind == "todo":
      let key = workTodoTurnKey(sessionId: envelope.sessionId, turnId: turnId)
      if todoCardIdsByTurn[key]?.contains(card.id) != true {
        todoCardIdsByTurn[key, default: []].append(card.id)
      }
    case .plan(_, _, let turnId):
      // The plan card is the one that stays; a todo row for the same turn that
      // it fully names would only repeat it.
      let key = workTodoTurnKey(sessionId: envelope.sessionId, turnId: turnId)
      guard let plan = byId[card.id], plan.kind == "plan", let todoIds = todoCardIdsByTurn[key] else { break }
      let covered = todoIds.filter { id in
        guard let todo = byId[id], todo.kind == "todo" else { return false }
        return workTodoLinesCoveredByPlanSteps(todo.bullets, plan.planSteps)
      }
      guard !covered.isEmpty else { break }
      let dropped = Set(covered)
      for id in covered { byId[id] = nil }
      order.removeAll { dropped.contains($0) }
      todoCardIdsByTurn[key] = todoIds.filter { !dropped.contains($0) }
    default:
      break
    }
  }
  var cards = foldingWorkDiagnosticCards(order.compactMap { byId[$0] })
  // The chat's ONE task list sits where the list last changed (desktop
  // `upsertTaskListRow` re-appends it at each plan or todo update), not at
  // the end of the thread.
  if let taskList = taskList ?? buildWorkChatTaskListSnapshot(from: transcript),
     let sessionId = taskListSessionId ?? transcript.last?.sessionId {
    let active = taskList.items.first(where: { $0.status == .running })
      ?? taskList.items.first(where: { $0.status == .pending })
    cards.append(WorkEventCardModel(
      id: "task-list:\(sessionId)",
      kind: "taskList",
      title: taskList.label,
      icon: "checklist",
      tint: .accent,
      timestamp: taskList.timestamp,
      turnId: taskList.turnId,
      body: active?.activeLabel ?? active?.label,
      bullets: taskList.items.map(\.label),
      metadata: ["\(taskList.completedCount)/\(taskList.items.count)"],
      planSteps: taskList.items.map { WorkPlanStep(text: $0.label, status: $0.status.rawValue, priority: $0.priority, cancelled: $0.skipped) },
      taskList: taskList
    ))
  }
  return cards
}

// MARK: - Mobile diagnostics fold

/// A card the diagnostics fold can absorb: a per-turn "Turn details" receipt,
/// or a routine notice — the kinds desktop also files as history (Codex config
/// warnings, hook notices, rate-limit warnings).
///
/// Deliberately narrow. Danger notices (auth, thread errors) and actionable
/// notices (a reset credit, a host sleep, a spawn chip) keep their own rows,
/// because those are what the user acts on next.
func workIsFoldableDiagnosticCard(_ card: WorkEventCardModel) -> Bool {
  if card.kind == "turnDiagnostics" { return true }
  guard card.kind == "notice" else { return false }
  // The could-not-reconnect card is what the user acts on next.
  if card.noticeKind == workContinuityNoticeKind { return false }
  if let noticeKind = card.noticeKind?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
     workRoutineNoticeKinds.contains(noticeKind) {
    return true
  }
  // A host too old to send a kind the phone knows still folds by tint.
  return card.tint == .warning
}

/// Notice kinds desktop folds into a turn's history rather than drawing as an
/// actionable row (`classifySystemNotice` in `chatTurnFold.ts`).
private let workRoutineNoticeKinds: Set<String> = ["warning", "hook", "rate_limit", "config"]

/// Mobile-only consolidation of startup diagnostics.
///
/// A Codex thread's first turns leave a wall of near-identical receipt cards: a
/// config warning, then "Turn details · 2 optional integrations unavailable",
/// then "Turn details · 1 optional integration unavailable". Desktop folds
/// these into its per-turn work summary; the phone has no such summary, so a
/// contiguous run of two or more foldable cards becomes ONE single-line
/// disclosure that expands to the full text. Runs of one are left exactly as
/// they render today — every card here is already a single-line disclosure.
func foldingWorkDiagnosticCards(_ cards: [WorkEventCardModel]) -> [WorkEventCardModel] {
  guard cards.contains(where: workIsFoldableDiagnosticCard) else { return cards }
  var folded: [WorkEventCardModel] = []
  var run: [WorkEventCardModel] = []

  func flushRun() {
    guard !run.isEmpty else { return }
    if run.count < 2 {
      folded.append(contentsOf: run)
    } else {
      folded.append(mergedWorkDiagnosticCards(run))
    }
    run.removeAll(keepingCapacity: true)
  }

  for card in cards {
    if workIsFoldableDiagnosticCard(card) {
      run.append(card)
    } else {
      flushRun()
      folded.append(card)
    }
  }
  flushRun()
  return folded
}

/// One row per distinct sentence, so a host that repeats the same warning in
/// two turns cannot make the disclosure read as two different warnings. Shared
/// by the diagnostics fold and the same-id card merge.
func dedupedWorkDiagnosticWarnings(
  _ warnings: [WorkTurnDiagnosticWarning]
) -> [WorkTurnDiagnosticWarning] {
  var seen = Set<String>()
  return warnings.filter { warning in
    seen.insert("\(warning.title)\u{1F}\(warning.message)").inserted
  }
}

private func mergedWorkDiagnosticCards(_ cards: [WorkEventCardModel]) -> WorkEventCardModel {
  var timestamp = cards.first?.timestamp ?? ""
  var moderationChecks = 0
  var integrationFailures: [AgentChatOptionalIntegrationFailure] = []
  var warnings: [WorkTurnDiagnosticWarning] = []

  for card in cards {
    timestamp = laterWorkTimestamp(timestamp, card.timestamp)
    moderationChecks += card.diagnosticModerationChecks
    integrationFailures += card.diagnosticIntegrationFailures
    warnings += card.diagnosticWarnings
    if card.kind == "notice",
       let message = nonEmptyWorkTimelineText(card.body) {
      warnings.append(WorkTurnDiagnosticWarning(
        title: card.title,
        message: message,
        icon: card.icon
      ))
    }
  }

  // One row per distinct sentence: a host that repeats the same warning in two
  // turns should not make the disclosure read as two different warnings.
  warnings = dedupedWorkDiagnosticWarnings(warnings)
  let normalizedFailures = normalizedWorkIntegrationFailures(integrationFailures)

  return WorkEventCardModel(
    // The first card's id keeps the reader's expansion state across re-renders
    // as later diagnostics arrive at the tail of the run.
    id: "turn-diagnostics-fold:\(cards[0].id)",
    kind: "turnDiagnostics",
    title: "Turn details",
    icon: warnings.isEmpty ? "checkmark.shield" : "exclamationmark.triangle",
    tint: warnings.isEmpty ? .secondary : .warning,
    timestamp: timestamp,
    body: nil,
    bullets: [],
    metadata: [],
    diagnosticModerationChecks: moderationChecks,
    diagnosticIntegrationFailures: normalizedFailures,
    diagnosticWarnings: warnings
  )
}

private func workTodoTurnKey(sessionId: String, turnId: String?) -> String {
  "\(sessionId)|\(normalizedWorkTurnId(turnId) ?? "")"
}

/// Parser stores a todo as `"In Progress: description"`; this is the description.
private func workTodoLineText(_ line: String) -> String {
  let lowered = line.lowercased()
  for prefix in ["in progress: ", "completed: ", "pending: "] where lowered.hasPrefix(prefix) {
    return String(line.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  return line.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// True when a plan names every todo item, so the todo row would only repeat
/// the plan card. An empty todo or an empty plan is never covered. Desktop
/// `todoItemsCoveredByPlanSteps`.
func workTodoLinesCoveredByPlanSteps(_ lines: [String], _ steps: [WorkPlanStep]) -> Bool {
  let texts = Set(steps.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
  guard !texts.isEmpty, !lines.isEmpty else { return false }
  return lines.allSatisfy { texts.contains(workTodoLineText($0)) }
}

func workAvailableQueueRecovery(from transcript: [WorkChatEnvelope]) -> WorkQueueRecoveryModel? {
  var availableById: [String: (model: WorkQueueRecoveryModel, order: Int)] = [:]

  for (order, envelope) in sortedWorkChatEnvelopes(transcript).enumerated() {
    guard case .systemNotice(let kind, let state, let detail, _, let recoveryId) = envelope.event,
          kind == "queue_recovery",
          let recoveryId,
          !recoveryId.isEmpty
    else {
      continue
    }

    let normalizedState = state.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard normalizedState == "available" else {
      availableById.removeValue(forKey: recoveryId)
      continue
    }

    let detailObject: [String: Any] = {
      guard let detail,
            let data = detail.data(using: .utf8),
            let decoded = try? JSONSerialization.jsonObject(with: data),
            let object = decoded as? [String: Any]
      else {
        return [:]
      }
      return object
    }()
    let messageCount = (detailObject["messageCount"] as? NSNumber)?.intValue ?? 0
    let expiresAt = detailObject["expiresAt"] as? String ?? ""
    guard messageCount > 0 else { continue }
    availableById[recoveryId] = (
      WorkQueueRecoveryModel(
        recoveryId: recoveryId,
        messageCount: messageCount,
        expiresAt: expiresAt
      ),
      order
    )
  }

  return availableById.values.max { $0.order < $1.order }?.model
}

private func workTerminalDoneTurnIds(from transcript: [WorkChatEnvelope]) -> Set<String> {
  Set(transcript.compactMap { envelope in
    guard case .done(_, _, _, let turnId, _, _, _) = envelope.event else { return nil }
    return normalizedWorkTurnId(turnId)
  })
}

private func redundantWorkTerminalStatus(
  _ event: WorkChatEvent,
  terminalDoneTurnIds: Set<String>
) -> Bool {
  guard case .status(let turnStatus, let message, let turnId) = event,
        let key = normalizedWorkTurnId(turnId),
        terminalDoneTurnIds.contains(key)
  else {
    return false
  }
  let normalizedStatus = turnStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedMessage = message?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
  return (normalizedMessage.isEmpty || normalizedMessage == normalizedStatus)
    && (normalizedStatus == "interrupted" || normalizedStatus == "failed")
}

func workReasoningCardId(
  sessionId: String,
  turnId: String?,
  itemId: String?,
  summaryIndex: Int?,
  fallback: String
) -> String {
  if let itemId, !itemId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return ["reasoning", sessionId, "item", itemId].joined(separator: ":")
  }
  if let turnId, !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    if let summaryIndex {
      return ["reasoning", sessionId, "turn", turnId, "summary", String(summaryIndex)].joined(separator: ":")
    }
    return ["reasoning", sessionId, "turn", turnId].joined(separator: ":")
  }
  return fallback
}

// MARK: - Reasoning duration

/// Measured thinking time per reasoning card, the desktop `Thought for 12s`
/// (`thoughtDurationSeconds` / `reasoningRowDurationSeconds` in
/// `chatThoughtRuns.ts`), as a left fold over the transcript so the thread
/// engine can checkpoint it like its other folds.
///
/// Desktop measures one Thought row from its first fragment to its last, and a
/// row only grows while nothing else is drawn between fragments; rows that end
/// up next to each other merge with their durations summed, and one member
/// with no timing makes the whole run untimed. An iOS card collects every
/// fragment of one card id, so it is the sum of its runs here: a run is the
/// fragments of the card with no drawn row between them, and it counts
/// `floor(last - first)` seconds when that is at least 1, else it makes the
/// card untimed.
struct WorkReasoningTimingFold: Equatable {
  private struct Timing: Equatable {
    var totalSeconds = 0
    var untimed = false
    var runStart: String?
    var runEnd: String?
  }

  private var timings: [String: Timing] = [:]
  /// Cards whose current run is still open (no drawn row since its last fragment).
  private var openCardIds: [String] = []

  mutating func consume(_ envelope: WorkChatEnvelope) {
    if case .reasoning(let text, let turnId, let itemId, let summaryIndex) = envelope.event {
      // The event-card builder drops these before any merge.
      guard !isLowSignalWorkReasoning(text) else { return }
      let cardId = workReasoningCardId(
        sessionId: envelope.sessionId,
        turnId: turnId,
        itemId: itemId,
        summaryIndex: summaryIndex,
        fallback: envelope.id
      )
      var timing = timings[cardId] ?? Timing()
      if timing.runStart == nil {
        timing.runStart = envelope.timestamp
        openCardIds.append(cardId)
      }
      timing.runEnd = envelope.timestamp
      timings[cardId] = timing
      return
    }
    guard !openCardIds.isEmpty, workReasoningRunEndsAt(envelope.event) else { return }
    for cardId in openCardIds {
      guard var timing = timings[cardId] else { continue }
      Self.close(&timing)
      timings[cardId] = timing
    }
    openCardIds.removeAll(keepingCapacity: true)
  }

  /// Whole seconds for the card, counting a run that is still open. Nil when
  /// any run of it had no measurable span.
  func seconds(forCardId cardId: String) -> Int? {
    guard var timing = timings[cardId] else { return nil }
    Self.close(&timing)
    guard !timing.untimed, timing.totalSeconds >= 1 else { return nil }
    return timing.totalSeconds
  }

  private static func close(_ timing: inout Timing) {
    guard let start = timing.runStart else { return }
    let end = timing.runEnd ?? start
    timing.runStart = nil
    timing.runEnd = nil
    guard let startDate = workParsedDate(start), let endDate = workParsedDate(end) else {
      timing.untimed = true
      return
    }
    let seconds = Int((endDate.timeIntervalSince(startDate)).rounded(.down))
    if seconds >= 1 {
      timing.totalSeconds += seconds
    } else {
      timing.untimed = true
    }
  }
}

/// True when desktop draws a row for this event, which ends a Thought row's
/// run of fragments. The events desktop skips while building rows
/// (`chatTranscriptRows.ts`: activity, token usage, sources, input receipts,
/// turn details, quiet status pings) and queued steers (they draw nothing in
/// the thread) do not.
private func workReasoningRunEndsAt(_ event: WorkChatEvent) -> Bool {
  switch event {
  case .reasoning, .activity, .sources, .tokens, .pendingInputResolved, .turnDiagnostics,
       .userMessageResolution, .userMessageReaction, .assistantMessageReaction, .queueReordered, .unknown:
    return false
  case .status(let turnStatus, let message, _):
    let status = turnStatus.lowercased()
    if status == "failed" || status == "interrupted" { return true }
    let normalized = (message ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return !normalized.isEmpty && normalized != status && normalized != "started" && normalized != "completed"
  case .userMessage(_, _, _, let steerId, let deliveryState, _):
    return !(steerId != nil && deliveryState == "queued")
  default:
    return true
  }
}

/// Stamp each reasoning card with its measured duration.
func workStampReasoningDurations(
  _ cards: [WorkEventCardModel],
  timing: WorkReasoningTimingFold
) -> [WorkEventCardModel] {
  cards.map { card in
    guard card.kind == "reasoning" else { return card }
    let seconds = timing.seconds(forCardId: card.id)
    guard seconds != card.thoughtSeconds else { return card }
    var stamped = card
    stamped.thoughtSeconds = seconds
    return stamped
  }
}

/// Desktop `formatThinkingElapsed`: `12s`, `1m 05s`.
func workFormatThinkingElapsed(_ totalSeconds: Int) -> String {
  let seconds = max(0, totalSeconds)
  if seconds < 60 { return "\(seconds)s" }
  return "\(seconds / 60)m \(String(format: "%02d", seconds % 60))s"
}

/// Stable identity for a context-compaction divider. Both the `started` and
/// `completed` events for one compaction share this id (prefer `compactionId`,
/// then turn) so `buildWorkEventCards` merges them into a single card that flips
/// from the live "Compacting context…" state to "Context compacted" in place.
/// Cross-turn Codex compactions reuse one `compactionId` across turns. Without
/// either key — legacy end-only `context_compact` events — fall back to the
/// envelope id, which preserves the prior one-card-per-event behavior.
private func workContextCompactCardId(
  sessionId: String,
  turnId: String?,
  compactionId: String?,
  fallback: String
) -> String {
  let trimmedCompactionId = compactionId?.trimmingCharacters(in: .whitespacesAndNewlines)
  if let trimmedCompactionId, !trimmedCompactionId.isEmpty {
    return ["context-compact", sessionId, "compaction", trimmedCompactionId].joined(separator: ":")
  }
  if let turnId, !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return ["context-compact", sessionId, "turn", turnId].joined(separator: ":")
  }
  return fallback
}

/// The sleep id both halves of a host-sleep chip carry, read out of the
/// notice's detail JSON (`AgentChatNoticeDetail.hostSleep` in
/// `apps/desktop/src/shared/types/chat.ts`). `detail` reaches iOS as the
/// pretty-printed original object, so the id survives the trip intact.
func workHostSleepId(from detail: String?) -> String? {
  guard let detail,
        let data = detail.data(using: .utf8),
        let decoded = try? JSONSerialization.jsonObject(with: data),
        let object = decoded as? [String: Any],
        let hostSleep = object["hostSleep"] as? [String: Any],
        let sleepId = hostSleep["sleepId"] as? String
  else {
    return nil
  }
  let trimmed = sleepId.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

/// The usage-snapshot account id a `reset_credit_available` notice is about,
/// read out of the notice's `detail` JSON (`AgentChatNoticeDetail.accountId` in
/// `apps/desktop/src/shared/types/chat.ts`).
///
/// Nil when the host omitted it. The card still renders — the sentence is worth
/// reading — but without a spendable account there is no button, which is the
/// same rule desktop applies.
func workResetCreditAccountId(from detail: String?) -> String? {
  guard let detail,
        let data = detail.data(using: .utf8),
        let decoded = try? JSONSerialization.jsonObject(with: data),
        let object = decoded as? [String: Any],
        let accountId = object["accountId"] as? String
  else {
    return nil
  }
  let trimmed = accountId.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

/// The child chat a `spawn_completed` notice reports on, read out of the
/// notice's detail JSON (`AgentChatSpawnCompletion` in
/// `apps/desktop/src/shared/types/chat.ts`), or `nil` for any other notice.
/// Desktop parity: `readSpawnCompletionChildId` in `chatTranscriptRows.ts`.
///
/// The detail shape is the marker, not the notice `status`: iOS drops `status`
/// when it normalizes `AgentChatEvent` into `WorkChatEvent` (only the host-sleep
/// remap survives), so the `spawnCompletion` object — which nothing else emits —
/// is what identifies these notices here. A notice whose detail lost its
/// completion returns `nil`, which is the fold's "keep your own row" answer.
///
/// Peer completions only. A `subagent` completion never reaches this code: both
/// decode paths turn it into a `subagent_result` upstream
/// (`RemoteModels.swift`'s notice branch, `workSpawnCompletionEvent` in
/// `WorkTranscriptParser.swift`), and folding must not disturb that.
func workSpawnCompletionChildId(from detail: String?) -> String? {
  guard let detail,
        let data = detail.data(using: .utf8),
        let decoded = try? JSONSerialization.jsonObject(with: data),
        let object = decoded as? [String: Any],
        let completion = object["spawnCompletion"] as? [String: Any],
        let childSessionId = completion["childSessionId"] as? String
  else {
    return nil
  }
  let trimmed = childSessionId.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

/// `detail.hasInlineCard == true` on a `subagent_spawned` notice.
func workNoticeHasInlineSubagentCard(_ detail: String?) -> Bool {
  guard let detail, detail.contains("hasInlineCard"),
        let data = detail.data(using: .utf8),
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  else { return false }
  return object["hasInlineCard"] as? Bool == true
}

/// Stable identity for ONE host sleep, shared by its paused and resumed halves
/// so `buildWorkEventCards` folds them into a single chip that resolves in
/// place — the host's "one sleep, one artifact" contract, and desktop parity
/// with the `sleepId` fold in `chatTranscriptRows.ts`.
///
/// The id-less fallback is a single constant, matching `hostSleepNoticeMergeKey`
/// in `shared/hostSleepNotice.ts` down to the trade it makes: with no id there
/// is nothing to tell two sleeps apart, and a per-envelope key would stop a
/// matched pair from merging at all, which is the worse of the two. Every
/// notice ADE emits carries a `sleepId`, so only a foreign or pre-`sleepId`
/// event ever reaches it.
private func workHostSleepCardId(sessionId: String, detail: String?) -> String {
  [workHostSleepCardIdPrefix, sessionId, workHostSleepId(from: detail) ?? "host-sleep"]
    .joined(separator: ":")
}

private let workHostSleepCardIdPrefix = "host-sleep"

/// True for either half of a host-sleep chip, which share one card id.
private func workIsHostSleepCardId(_ id: String) -> Bool {
  id.hasPrefix(workHostSleepCardIdPrefix + ":")
}

/// Parser stores a todo as `"In Progress: description"`. Match that back onto
/// the plan step the same way desktop matches `description` and writes status.
private func foldingWorkTodoLines(_ lines: [String], into steps: [WorkPlanStep]) -> [WorkPlanStep] {
  let prefixes: [(String, String)] = [
    ("in progress: ", "in_progress"),
    ("completed: ", "completed"),
    ("pending: ", "pending"),
  ]
  var next = steps
  for line in lines {
    let lowered = line.lowercased()
    guard let match = prefixes.first(where: { lowered.hasPrefix($0.0) }) else { continue }
    let text = String(line.dropFirst(match.0.count)).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { continue }
    if let index = next.firstIndex(where: { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) == text }) {
      next[index] = WorkPlanStep(text: next[index].text, status: match.1)
    } else {
      next.append(WorkPlanStep(text: text, status: match.1))
    }
  }
  return next
}

private func workPlanCard(_ card: WorkEventCardModel, planSteps: [WorkPlanStep]) -> WorkEventCardModel {
  WorkEventCardModel(
    id: card.id,
    kind: card.kind,
    title: card.title,
    icon: card.icon,
    tint: card.tint,
    timestamp: card.timestamp,
    body: card.body,
    bullets: planSteps.map(\.text),
    metadata: card.metadata,
    planSteps: planSteps,
    isInProgress: card.isInProgress,
    questionModel: card.questionModel,
    planApprovalModel: card.planApprovalModel,
    resolution: card.resolution,
    recoveryOptions: card.recoveryOptions,
    recoveryTurnId: card.recoveryTurnId,
    recoverySessionId: card.recoverySessionId,
    recoveryContext: card.recoveryContext,
    recoveryReceipt: card.recoveryReceipt,
    diagnosticModerationChecks: card.diagnosticModerationChecks,
    diagnosticIntegrationFailures: card.diagnosticIntegrationFailures,
    spawnCompletionChildId: card.spawnCompletionChildId,
    technicalDetail: card.technicalDetail,
    nextAction: card.nextAction
  )
}

private func workPlanCardId(
  sessionId: String,
  turnId: String?,
  fallback: String
) -> String {
  if let turnId, !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return ["plan", sessionId, "turn", turnId].joined(separator: ":")
  }
  return fallback
}

private func workPlanTextCardId(
  sessionId: String,
  turnId: String?,
  fallback: String
) -> String {
  if let turnId, !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return ["plan-text", sessionId, "turn", turnId].joined(separator: ":")
  }
  return fallback
}

/// One streamed reasoning fragment folded into the card's text so far.
/// Desktop parity with `mergeReasoningFragment` (shared/chatActivityPhase.ts):
/// fragments append verbatim; a cumulative re-emit replaces the text it
/// extends; a fragment that repeats the text's tail is dropped. Unlike
/// `mergeWorkInlineText`, a fragment is never dropped for appearing earlier in
/// the text and no separator is inserted: streamed pieces such as " minutes."
/// or "x" (after "Linu") are real text. Byte comparisons keep a fragment's
/// cost proportional to the fragment, not to the whole block.
func mergeWorkReasoningFragment(_ existing: String, _ incoming: String) -> String {
  if existing.isEmpty { return incoming }
  if incoming.isEmpty { return existing }
  let old = existing.utf8
  let new = incoming.utf8
  if old.count == new.count, old.elementsEqual(new) { return existing }
  if new.count > old.count, new.prefix(old.count).elementsEqual(old) { return incoming }
  if old.count > new.count, old.prefix(new.count).elementsEqual(new) { return existing }
  let trimmedIncoming = incoming.trimmingCharacters(in: .whitespacesAndNewlines).utf8
  if !trimmedIncoming.isEmpty {
    var end = old.endIndex
    while end > old.startIndex {
      let before = old.index(before: end)
      let byte = old[before]
      // ASCII whitespace, the set JS `trimEnd` covers for model output.
      guard byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D else { break }
      end = before
    }
    let body = old[old.startIndex..<end]
    if body.count >= trimmedIncoming.count,
       body.suffix(trimmedIncoming.count).elementsEqual(trimmedIncoming) {
      return existing
    }
  }
  return existing + incoming
}

func mergeWorkInlineText(_ existing: String, _ incoming: String) -> String {
  if existing.isEmpty { return incoming }
  if incoming.isEmpty { return existing }
  if existing == incoming { return existing }
  if incoming.hasPrefix(existing) { return incoming }
  if existing.hasPrefix(incoming) { return existing }
  if existing.contains(incoming) { return existing }
  if incoming.contains(existing) { return incoming }
  let separator = existing.last?.isWhitespace == false && incoming.first?.isWhitespace == false ? " " : ""
  return "\(existing)\(separator)\(incoming)"
}

func laterWorkTimestamp(_ lhs: String, _ rhs: String) -> String {
  let lhsDate = workParsedDate(lhs)
  let rhsDate = workParsedDate(rhs)

  if let lhsDate, let rhsDate {
    return rhsDate >= lhsDate ? rhs : lhs
  }
  if rhsDate != nil { return rhs }
  return lhs
}

private func approvalRequestEventCard(
  id: String,
  timestamp: String,
  description: String,
  detail: String?,
  itemId: String,
  resolution: String? = nil
) -> WorkEventCardModel {
  if let planApproval = pendingWorkPlanApprovalFromApproval(description: description, detail: detail, itemId: itemId) {
    // The resolved plan card renders a markdown preview + expand-to-sheet from
    // `planApprovalModel`, so we no longer split the plan into per-line bullets.
    return WorkEventCardModel(
      id: id,
      kind: "planApproval",
      title: "Plan approval requested",
      icon: "list.clipboard",
      tint: .warning,
      timestamp: timestamp,
      body: nonEmptyWorkTimelineText(planApproval.title) ?? nonEmptyWorkTimelineText(description),
      bullets: [],
      metadata: nonEmptyWorkTimelineText(planApproval.source).map { [$0] } ?? [],
      planApprovalModel: planApproval,
      resolution: resolution
    )
  }

  if let question = pendingWorkQuestionFromApproval(description: description, detail: detail, itemId: itemId) {
    // The resolved question card renders provider logo + question text + option
    // rows from `questionModel`, so title/body/bullets are only fallbacks for
    // the (now-unused) generic path and accessibility text.
    return WorkEventCardModel(
      id: id,
      kind: "question",
      title: "Question asked",
      icon: "questionmark.circle",
      tint: .warning,
      timestamp: timestamp,
      body: nonEmptyWorkTimelineText(question.body),
      bullets: [],
      metadata: [],
      questionModel: question,
      resolution: resolution
    )
  }

  if let permission = pendingWorkPermissionFromApproval(description: description, detail: detail, itemId: itemId) {
    return WorkEventCardModel(
      id: id,
      kind: "permission",
      title: "Permission requested",
      icon: "hand.raised.fill",
      tint: .warning,
      timestamp: timestamp,
      body: workApprovalRequestBody(primary: permission.description, secondary: permission.detail, fallback: description),
      bullets: [],
      metadata: [permission.tool].compactMap(nonEmptyWorkTimelineText)
    )
  }

  // Resolved generic / file-change approvals collapse to a compact chip
  // (`WorkResolvedApprovalChip`) showing the description once + the outcome, so
  // we drop the redundant detail bullets/metadata that used to print the
  // description three times (title, body, and a bullet).
  return WorkEventCardModel(
    id: id,
    kind: "approval",
    title: "Approval needed",
    icon: "checkmark.shield",
    tint: .warning,
    timestamp: timestamp,
    body: nonEmptyWorkTimelineText(description),
    bullets: [],
    metadata: [],
    resolution: resolution
  )
}

private func workApprovalRequestBody(primary: String?, secondary: String?, fallback: String) -> String? {
  var pieces: [String] = []
  for candidate in [primary, secondary, fallback] {
    guard let text = nonEmptyWorkTimelineText(candidate) else { continue }
    let alreadyIncluded = pieces.contains { existing in
      existing.caseInsensitiveCompare(text) == .orderedSame
    }
    if !alreadyIncluded {
      pieces.append(text)
    }
  }
  guard !pieces.isEmpty else { return nil }
  return pieces.prefix(2).joined(separator: "\n")
}

private func nonEmptyWorkTimelineText(_ value: String?) -> String? {
  guard let value else { return nil }
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

private func strippedWorkActivityStatusPrefix(_ value: String) -> String {
  let prefixes = ["In Progress: ", "Completed: ", "Pending: "]
  for prefix in prefixes where value.hasPrefix(prefix) {
    return String(value.dropFirst(prefix.count))
  }
  return value
}

private func truncatedWorkTimelineText(_ value: String, limit: Int) -> String {
  guard value.count > limit, limit > 3 else { return value }
  return "\(value.prefix(limit - 3))..."
}

private func normalizedWorkIntegrationFailures(
  _ failures: [AgentChatOptionalIntegrationFailure]
) -> [AgentChatOptionalIntegrationFailure] {
  var byIntegration: [String: AgentChatOptionalIntegrationFailure] = [:]
  for failure in failures {
    let integration = failure.integration.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !integration.isEmpty else { continue }
    let message = failure.message?.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedMessage = message?.isEmpty == false ? message : byIntegration[integration]?.message
    byIntegration[integration] = AgentChatOptionalIntegrationFailure(
      integration: integration,
      message: resolvedMessage
    )
  }
  return byIntegration.values.sorted {
    $0.integration.localizedCaseInsensitiveCompare($1.integration) == .orderedAscending
  }
}

private func mergedWorkEventCard(_ existing: WorkEventCardModel, with incoming: WorkEventCardModel) -> WorkEventCardModel? {
  guard existing.kind == incoming.kind else { return nil }
  // ── Host sleep: a resolved chip never goes back to paused ──
  // Both halves share one card id, so this fold is the only thing between a
  // machine that woke up and a chip that still says it is asleep. The fold is
  // otherwise last-wins, which is right only while the halves arrive in order:
  // this builder is the one timeline builder that does NOT sort its input, and
  // the two comparators that produce that input disagree on precedence
  // (`workChatEnvelopeOrderedBefore` is sequence-first, `appendWorkChatTranscripts`
  // is timestamp-first), so neither replay nor the live stream guarantees the
  // paused half is seen first. Ordering the two states instead of trusting
  // arrival order costs nothing and removes "Paused — computer asleep" from a
  // Mac that is demonstrably awake.
  if workIsHostSleepCardId(existing.id), !existing.isInProgress, incoming.isInProgress {
    return existing
  }
  if existing.kind == "turnDiagnostics" {
    let normalizedFailures = normalizedWorkIntegrationFailures(
      existing.diagnosticIntegrationFailures + incoming.diagnosticIntegrationFailures
    )
    let mergedWarnings = dedupedWorkDiagnosticWarnings(
      existing.diagnosticWarnings + incoming.diagnosticWarnings
    )
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: laterWorkTimestamp(existing.timestamp, incoming.timestamp),
      body: nil,
      bullets: [],
      metadata: [],
      diagnosticModerationChecks: max(
        existing.diagnosticModerationChecks,
        incoming.diagnosticModerationChecks
      ),
      diagnosticIntegrationFailures: normalizedFailures,
      diagnosticWarnings: mergedWarnings
    )
  }
  if existing.kind == "codexRecovery",
     existing.recoveryContext?.providerNeutral == true,
     incoming.recoveryContext?.providerNeutral != true {
    return existing
  }
  if existing.kind == "codexRecoveryReceipt",
     existing.recoveryReceipt?.providerNeutral == true,
     incoming.recoveryReceipt?.providerNeutral != true {
    return existing
  }
  if existing.kind == "reasoning" {
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: laterWorkTimestamp(existing.timestamp, incoming.timestamp),
      body: mergeWorkReasoningFragment(existing.body ?? "", incoming.body ?? ""),
      bullets: incoming.bullets.isEmpty ? existing.bullets : incoming.bullets,
      metadata: incoming.metadata.isEmpty ? existing.metadata : incoming.metadata,
      planSteps: incoming.planSteps.isEmpty ? existing.planSteps : incoming.planSteps
    )
  }
  if existing.kind == "plan" {
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: laterWorkTimestamp(existing.timestamp, incoming.timestamp),
      body: nonEmptyWorkTimelineText(incoming.body) ?? existing.body,
      bullets: incoming.bullets.isEmpty ? existing.bullets : incoming.bullets,
      metadata: incoming.metadata.isEmpty ? existing.metadata : incoming.metadata,
      planSteps: incoming.planSteps.isEmpty ? existing.planSteps : incoming.planSteps
    )
  }
  if existing.kind == "planText" {
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: laterWorkTimestamp(existing.timestamp, incoming.timestamp),
      body: mergeWorkInlineText(existing.body ?? "", incoming.body ?? ""),
      bullets: incoming.bullets.isEmpty ? existing.bullets : incoming.bullets,
      metadata: incoming.metadata.isEmpty ? existing.metadata : incoming.metadata,
      planSteps: incoming.planSteps.isEmpty ? existing.planSteps : incoming.planSteps
    )
  }
  if existing.kind == "ctoLearned" {
    // An Undo re-sends the row with the same `learnId`: the newest copy draws
    // in the first one's place (desktop `appendCtoLearnedRow`), so the card
    // keeps the first copy's timestamp and turn.
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: existing.timestamp,
      turnId: existing.turnId ?? incoming.turnId,
      body: nil,
      bullets: incoming.bullets,
      metadata: [],
      ctoLearned: incoming.ctoLearned
    )
  }
  if existing.kind == "contextCompact", existing.isInProgress, incoming.isInProgress {
    // A host that repeats Claude's `compacting` status while one compaction
    // runs emits another "started" under the same card id. Last-wins would
    // move the card's timestamp forward, restarting the "Compacting context ·
    // 42 s" clock mid-run; keep the first start and let the incoming card win
    // everywhere else.
    return WorkEventCardModel(
      id: incoming.id,
      kind: incoming.kind,
      title: incoming.title,
      icon: incoming.icon,
      tint: incoming.tint,
      timestamp: existing.timestamp,
      turnId: incoming.turnId,
      body: incoming.body ?? existing.body,
      bullets: incoming.bullets.isEmpty ? existing.bullets : incoming.bullets,
      metadata: incoming.metadata.isEmpty ? existing.metadata : incoming.metadata,
      isInProgress: incoming.isInProgress
    )
  }
  return incoming
}

func eventCard(
  for envelope: WorkChatEnvelope,
  resolutionByItemId: [String: String] = [:],
  /// A signed-out line whose chat worked again after it (`workSignInRecoveredIds`).
  signInRecovered: Bool = false
) -> WorkEventCardModel? {
  switch envelope.event {
    case .activity:
      // Activity events ("searching_glob", "running_bash", etc.) are pre-tool
      // announcements. The corresponding tool card already represents the
      // work, so persisting them as separate timeline entries just stacks
      // redundant rows under each tool group. Live streaming hints come from
      // WorkActivityIndicator, not the persisted timeline.
      return nil
    case .userMessageResolution, .userMessageReaction, .assistantMessageReaction:
      // Folded into the message it names by `buildWorkChatMessages`.
      return nil
    case .ctoLearned(let learnId, let changes, let turnId):
      // One card per `learnId`; a later copy (an Undo) replaces it in place
      // through `mergedWorkEventCard`.
      return WorkEventCardModel(
        id: "cto-learned:\(learnId)",
        kind: "ctoLearned",
        title: "Learned",
        icon: "lightbulb",
        tint: .secondary,
        timestamp: envelope.timestamp,
        turnId: turnId,
        body: nil,
        bullets: changes.map(\.text),
        metadata: [],
        ctoLearned: WorkCtoLearnedModel(learnId: learnId, changes: changes)
      )
    case .plan:
      // Non-proposal plan events feed the chat's single task-list card below.
      return nil
    case .planProposal(let text, let turnId):
      return WorkEventCardModel(
        id: workPlanCardId(sessionId: envelope.sessionId, turnId: turnId, fallback: envelope.id),
        kind: "plan",
        title: "Plan",
        icon: "list.bullet.clipboard",
        tint: .accent,
        timestamp: envelope.timestamp,
        body: nonEmptyWorkTimelineText(text),
        bullets: [],
        metadata: [],
        planSteps: []
      )
    case .reasoning(let text, let turnId, let itemId, let summaryIndex):
      guard !isLowSignalWorkReasoning(text) else { return nil }
      return WorkEventCardModel(
        id: workReasoningCardId(sessionId: envelope.sessionId, turnId: turnId, itemId: itemId, summaryIndex: summaryIndex, fallback: envelope.id),
        kind: "reasoning",
        title: "Reasoning",
        icon: "brain.head.profile",
        tint: .secondary,
        timestamp: envelope.timestamp,
        body: text,
        bullets: [],
        metadata: []
      )
    case .approvalRequest(let description, let detail, let itemId, _):
      return approvalRequestEventCard(
        id: envelope.id,
        timestamp: envelope.timestamp,
        description: description,
        detail: detail,
        itemId: itemId,
        resolution: resolutionByItemId[itemId]
      )
    case .pendingInputResolved(_, let resolution, _):
      return WorkEventCardModel(
        id: envelope.id,
        kind: "pendingInputResolved",
        title: "Input resolved",
        icon: pendingInputResolutionIcon(for: resolution),
        tint: pendingInputResolutionTint(for: resolution),
        timestamp: envelope.timestamp,
        body: nil,
        bullets: [],
        metadata: [pendingInputResolutionLabel(for: resolution)]
      )
    case .structuredQuestion(let question, let options, let itemId, _):
      let questionModel = WorkPendingQuestionModel(
        id: itemId,
        questions: [
          WorkPendingQuestion(
            questionId: "response",
            question: question,
            options: options,
            allowsFreeform: options.isEmpty
          )
        ]
      )
      return WorkEventCardModel(
        id: envelope.id,
        kind: "question",
        title: "Question",
        icon: "questionmark.circle",
        tint: .warning,
        timestamp: envelope.timestamp,
        body: question,
        bullets: options.map { $0.label },
        metadata: [],
        questionModel: questionModel,
        resolution: resolutionByItemId[itemId]
      )
    case .todoUpdate(let items, let turnId):
      let completed = items.filter { $0.lowercased().hasPrefix("completed:") }.count
      let active = items.first { $0.lowercased().hasPrefix("in progress:") }
        ?? items.first { !$0.lowercased().hasPrefix("completed:") }
        ?? items.last
      let progressLabel = items.isEmpty ? "updated" : "\(completed)/\(items.count) complete"
      return WorkEventCardModel(
        id: workActivityCardId(sessionId: envelope.sessionId, turnId: turnId, fallback: envelope.id),
        kind: "todo",
        title: "Task update",
        icon: "checklist",
        tint: .accent,
        timestamp: envelope.timestamp,
        body: active.map { strippedWorkActivityStatusPrefix($0) },
        bullets: items,
        metadata: ["Tasks · \(progressLabel)"]
      )
    case .taskListUpdate, .sources:
      return nil
    case .subagentStarted, .subagentProgress, .subagentResult:
      // Subagent lifecycle is represented by compact timeline boundaries, the
      // composer badge, and Chat Info. Rendering every lifecycle envelope as a
      // normal event card makes mobile chats look much longer than desktop.
      return nil
    case .scheduledWorkUpdate(let id, let kind, let status, _, let title, let summary, let prompt, let reason, let cron, let nextRunAt, _, _, _, _, _, _, _, let turnId, let error):
      // A restart resume's "Woke at" line: the restart notice already says
      // the agent continues (desktop `isRestartResumeScheduleId`). One ADE
      // could not send still shows, with its reason.
      guard !workIsRestartResumeScheduleId(id) || workIsUndeliveredSchedule(summary: summary, error: error) else { return nil }
      // Background shell commands are owned by the Chat Info pane's Background
      // section (and a compact timeline finish chip).
      //
      // KNOWN DIVERGENCE — desktop no longer drops these. It folds the
      // background_task stream into a single live `background_job_line` in the
      // thread (see `chatTranscriptRows.ts`), anchored at the job's first
      // sighting and mutated in place at exit. Because the live Claude runtime
      // reports a backgrounded shell ONLY through this stream — never as
      // subagent lifecycle events — a running job currently has no mobile
      // timeline presence at all; only legacy `subagent_*` transcripts produce
      // the iOS finish chip.
      //
      // This is unported work, not a deliberate platform difference. Porting it
      // needs a machine that can compile and run the iOS target.
      guard kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() != "background_task" else {
        return nil
      }
      let normalized = status.replacingOccurrences(of: "_", with: " ").capitalized
      return WorkEventCardModel(
        id: workActivityCardId(sessionId: envelope.sessionId, turnId: turnId, fallback: envelope.id),
        kind: "activity",
        title: kind == "cron" ? "Cron \(normalized.lowercased())" : "Scheduled work \(normalized.lowercased())",
        icon: kind == "cron" ? "calendar.badge.clock" : "clock.arrow.circlepath",
        tint: status == "failed" || status == "cancelled" ? .danger
          : status == "running" || status == "fired" ? .accent
          // Paused/stopped schedules read as inactive, not pending (amber).
          : status == "paused" || status == "stopped" ? .secondary
          : .warning,
        timestamp: envelope.timestamp,
        body: nonEmptyWorkTimelineText(summary)
          ?? nonEmptyWorkTimelineText(error)
          ?? nonEmptyWorkTimelineText(title)
          ?? nonEmptyWorkTimelineText(reason)
          ?? nonEmptyWorkTimelineText(prompt)
          ?? nonEmptyWorkTimelineText(cron)
          ?? nonEmptyWorkTimelineText(nextRunAt),
        bullets: [],
        metadata: [kind == "cron" ? "Cron \(normalized.lowercased())" : "Schedule \(normalized.lowercased())"]
      )
    case .systemNotice(let kind, let message, let detail, _, _):
      guard kind != "queue_recovery" else { return nil }
      // ADE rebuilding a lost provider thread: quiet lines, or the one card
      // that says it could not. The detail is plumbing, never printed.
      if let continuity = envelope.continuityNotice {
        return workContinuityNoticeCard(continuity, envelope: envelope)
      }
      // The CTO got a fresh provider thread: one hairline, "Fresh context".
      if kind == AgentChatNoticeKind.ctoContextRefreshed.rawValue {
        return WorkEventCardModel(
          id: envelope.id,
          kind: "ctoFresh",
          title: "Fresh context",
          icon: "sparkles",
          tint: .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: []
        )
      }
      // A Claude turn ADE is running once more: the message is the whole line.
      if kind == AgentChatNoticeKind.claudeKeychainRetry.rawValue {
        return WorkEventCardModel(
          id: envelope.id,
          kind: "notice",
          title: nonEmptyWorkTimelineText(message) ?? "Claude's sign-in was busy — retrying once",
          icon: "arrow.clockwise",
          tint: .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: []
        )
      }
      // A cross-machine move's live state carrier and a destination's arrival
      // marker are state, not conversation (desktop hides both). Their kind is
      // promoted from `status` on the live and replay paths alike.
      guard kind != AgentChatNoticeKind.crossMachineHandoffState.rawValue,
            kind != AgentChatNoticeKind.crossMachineHandoffArrived.rawValue
      else { return nil }
      // Automatic provider retries/reconnects are live working state. Older
      // hosts persisted one notice per attempt; keep replay from rebuilding
      // the same wall of cards that desktop intentionally suppresses.
      guard !isLegacyProviderRetryNotice(kind: kind, message: message, detail: detail) else { return nil }
      // ── Provider handoff ──
      // Its own card kind so the timeline can draw the desktop divider
      // (hairline · from logo · HANDOFF · arrow · to logo · hairline) instead
      // of a text ribbon. A same-provider pair is not a handoff — the desktop
      // no longer emits one, but old transcripts can still hold "Claude →
      // Claude", so drop it here rather than draw a chip that says nothing.
      if kind == AgentChatNoticeKind.modelHandoff.rawValue {
        guard let providers = workModelHandoffProviders(fromDetail: detail),
              providers.from != providers.to
        else { return nil }
        return WorkEventCardModel(
          id: envelope.id,
          kind: "modelHandoff",
          // Doubles as the accessibility label for the logo-only divider.
          title: message,
          icon: "arrow.left.arrow.right",
          tint: .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: [providers.from, providers.to]
        )
      }
      // ── Banked reset credit ──
      // A notice that reports a spendable credit and offers no way to spend it
      // is the state this card exists to remove, so the action rides the notice
      // rather than living only in the usage module a tab away. The account id
      // travels in `metadata` so the card knows WHOSE credit to spend — not
      // whichever account the usage sheet happens to have open.
      if kind == AgentChatNoticeKind.resetCreditAvailable.rawValue {
        return WorkEventCardModel(
          id: envelope.id,
          kind: "resetCredit",
          title: nonEmptyWorkTimelineText(message) ?? "A reset credit is banked.",
          icon: "arrow.clockwise",
          tint: .warning,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: workResetCreditAccountId(from: detail).map { [$0] } ?? []
        )
      }
      // ── Claude's Full access as root ──
      // The way out (allow it for the machine) rides the notice, as the reset
      // credit's does.
      if kind == AgentChatNoticeKind.claudeRootFullAccess.rawValue {
        return WorkEventCardModel(
          id: envelope.id,
          kind: "rootFullAccess",
          title: nonEmptyWorkTimelineText(message) ?? "Claude doesn't allow Full access as root here.",
          icon: "exclamationmark.shield",
          tint: .warning,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: []
        )
      }
      // ── Host sleep: ONE chip per sleep ──
      // The paused half creates the row; the resumed half carries the same
      // sleep id, so it lands on that row and replaces it rather than stacking
      // a second card under it. The host writes both labels ("Paused —
      // computer asleep", then "Resumed · paused 4m"), so the chip reads the
      // same words on both platforms. `detail` is deliberately dropped: the
      // sleep id is plumbing, not something to print at the user.
      if let noticeKind = AgentChatNoticeKind(rawValue: kind),
         noticeKind == .hostAsleep || noticeKind == .hostAwake {
        let resumed = noticeKind == .hostAwake
        return WorkEventCardModel(
          id: workHostSleepCardId(sessionId: envelope.sessionId, detail: detail),
          kind: "notice",
          // The message IS the label. It lands in `title` with an empty body so
          // the ribbon renders it once and VoiceOver reads it once. A host that
          // sent no message still gets a chip that says something.
          title: nonEmptyWorkTimelineText(message)
            ?? (resumed ? "Resumed" : "Paused — computer asleep"),
          icon: resumed ? "play.circle" : "moon.zzz",
          tint: resumed ? .accent : .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: [],
          // The paused half is the live state of a lifecycle chip; the resumed
          // half is it settled. `mergedWorkEventCard` reads this so the settled
          // chip wins no matter which half is folded in last.
          isInProgress: !resumed
        )
      }
      // ── Agent notified the user ──
      // One quiet bell line: the message the user was sent, with its body when
      // there is one. Not folded into the turn's history — it is the one
      // place the chat records that the phone was pinged.
      if kind == AgentChatNoticeKind.userNotified.rawValue {
        let line = nonEmptyWorkTimelineText(message) ?? "Notified you"
        return WorkEventCardModel(
          id: envelope.id,
          kind: "notice",
          title: nonEmptyWorkTimelineText(detail).map { "\(line) · \($0)" } ?? line,
          icon: "bell",
          tint: .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: []
        )
      }
      // ── Board move ──
      // The user dragged this chat's card between columns and the host sent the
      // agent a sentence about it. It renders as a quiet notice rather than a
      // user bubble for the reason desktop states: the user made a state change
      // to the row, they did not write the sentence, and a bubble would put
      // words in their mouth. Deliberately ahead of the low-signal filter —
      // this card is the only place the phone says a move happened at all.
      if kind == "board_move" {
        let columns = (detail ?? "").split(separator: "|", maxSplits: 1).map(String.init)
        let arrow = columns.count == 2
          ? "\(workBoardColumnLabel(columns[0])) → \(workBoardColumnLabel(columns[1]))"
          : columns.first.map(workBoardColumnLabel)
        return WorkEventCardModel(
          id: envelope.id,
          kind: "notice",
          title: "Moved on the board",
          icon: "rectangle.3.group",
          // Identity of an action the user took, not a state to be alarmed
          // about: the same muted treatment the lineage chip gets on the row.
          tint: .secondary,
          timestamp: envelope.timestamp,
          // The exact text the agent received, so what the phone shows and what
          // the agent was told cannot diverge.
          body: nonEmptyWorkTimelineText(message),
          bullets: [],
          metadata: arrow.map { [$0] } ?? []
        )
      }
      guard !isLowSignalWorkSystemNotice(kind: kind, message: message, detail: detail) else { return nil }
      // "ADE restarted while this response was running. …": one quiet line
      // with its clock time, as on the desktop (`isRestartInterruptedNotice`).
      // The turn fold keeps it in view (`workTurnFoldNoticeRole`).
      if workIsRestartInterruptedNotice(message) {
        return WorkEventCardModel(
          id: envelope.id,
          kind: "notice",
          title: message.trimmingCharacters(in: .whitespacesAndNewlines),
          icon: "arrow.clockwise",
          tint: .secondary,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: [],
          noticeKind: kind
        )
      }
      // A spawn notice whose subagent card is inline draws nothing: the card
      // is the announcement (desktop `isInlineCardSpawnNotice`).
      guard !workNoticeHasInlineSubagentCard(detail) else { return nil }
      return WorkEventCardModel(
        id: envelope.id,
        kind: kind == "conversation_reset" ? "conversationReset" : "notice",
        title: noticeTitle(for: kind),
        icon: noticeIcon(for: kind),
        tint: noticeTint(for: kind),
        timestamp: envelope.timestamp,
        body: message,
        // A move's "ended" notice arrives without its detail
        // (`systemNoticeStatusHidesDetail`), so it shows its message only.
        bullets: detail.map { [$0] } ?? [],
        metadata: [kind.replacingOccurrences(of: "_", with: " ").capitalized],
        // The raw kind, so the diagnostics fold can treat a routine kind whose
        // tint is not amber (a Codex `config` notice) as foldable.
        noticeKind: kind,
        // Resolved here, once per card, rather than re-parsed on every timeline
        // rebuild by the fold. The wording stays exactly as the host wrote it —
        // only the child key is lifted out of the detail.
        spawnCompletionChildId: kind == "info" ? workSpawnCompletionChildId(from: detail) : nil
      )
    case .error(let message, let detail, _, _, _, _) where envelope.signedOutAgent != nil:
      // A signed-out agent is not a crash: one calm line, and the sign-in
      // card takes the composer's place below. The provider's own words stay
      // in the technical fold.
      let name = workProviderSignInLabel(envelope.signedOutAgent ?? "")
      if signInRecovered {
        // The chat worked again after it: one quiet line (an "auth" notice,
        // which the diagnostics fold keeps).
        return WorkEventCardModel(
          id: envelope.id,
          kind: "notice",
          title: "\(name) signed in again",
          icon: "checkmark.circle",
          tint: .success,
          timestamp: envelope.timestamp,
          body: nil,
          bullets: [],
          metadata: [],
          noticeKind: "auth"
        )
      }
      return WorkEventCardModel(
        id: envelope.id,
        kind: "error",
        // The card below fixes it: a sign-in on the computer, or on ADE Cloud the account's Claude pass.
        title: "\(name) couldn't sign in",
        icon: "person.crop.circle.badge.exclamationmark",
        tint: .warning,
        timestamp: envelope.timestamp,
        body: "Fix the sign-in below, and your message sends again.",
        bullets: [],
        metadata: [],
        technicalDetail: detail ?? message,
        nextAction: nil
      )
    case .error(let message, let detail, let category, _, let title, let nextAction):
      // Title, next action and the technical fold are already resolved on the
      // event — the host's presentation when it sent one, the per-category
      // derivation when it did not. Only the glyph and tint come from here.
      let errorStyle = errorPresentation(for: category)
      return WorkEventCardModel(
        id: envelope.id,
        kind: "error",
        title: title,
        icon: errorStyle.icon,
        tint: errorStyle.tint,
        timestamp: envelope.timestamp,
        body: message,
        bullets: [],
        metadata: category == "unknown" ? [] : [category.replacingOccurrences(of: "_", with: " ")],
        technicalDetail: detail,
        nextAction: nextAction
      )
    case .done:
      // Usage is drawn on the turn-end line. Avoid a generic event card here
      // because the host summary often contains raw JSON.
      return nil
    case .promptSuggestion(let text, _):
      return WorkEventCardModel(
        id: envelope.id,
        kind: "promptSuggestion",
        title: "Suggested next prompt",
        icon: "lightbulb",
        tint: .accent,
        timestamp: envelope.timestamp,
        body: text,
        bullets: [],
        metadata: []
      )
    case .contextCompact(let summary, let isInProgress, _, let turnId, let compactionId):
      return WorkEventCardModel(
        // Prefer compactionId so started/completed pairs merge even when Codex
        // finishes on a different turn. Falls back to turnId, then envelope id.
        id: workContextCompactCardId(
          sessionId: envelope.sessionId,
          turnId: turnId,
          compactionId: compactionId,
          fallback: envelope.id
        ),
        kind: "contextCompact",
        title: isInProgress ? "Compacting context…" : "Context compacted",
        icon: "rectangle.compress.vertical",
        tint: .secondary,
        timestamp: envelope.timestamp,
        body: summary,
        bullets: [],
        metadata: [],
        isInProgress: isInProgress
      )
    case .autoApprovalReview(let review, _):
      var card = WorkEventCardModel(
        id: envelope.id,
        kind: "autoApproval",
        title: review.headline,
        icon: review.blocked ? "exclamationmark.shield" : "checkmark.shield",
        tint: review.blocked ? .warning : .secondary,
        timestamp: envelope.timestamp,
        body: review.summary,
        bullets: [],
        metadata: [],
        isInProgress: review.started
      )
      card.autoReview = review
      return card
    case .webSearch:
      return nil
    case .codexState(let title, let message, let icon, _):
      return WorkEventCardModel(
        id: envelope.id,
        kind: "codexState",
        title: title,
        icon: icon,
        tint: .secondary,
        timestamp: envelope.timestamp,
        body: message,
        bullets: [],
        metadata: []
      )
    case .turnDiagnostics(let moderationChecks, let integrationFailures, let turnId):
      guard moderationChecks > 0 || !integrationFailures.isEmpty else { return nil }
      let normalizedTurnId = normalizedWorkTurnId(turnId) ?? "session"
      return WorkEventCardModel(
        id: "turn-diagnostics:\(envelope.sessionId):\(normalizedTurnId)",
        kind: "turnDiagnostics",
        title: "Turn details",
        icon: "checkmark.shield",
        tint: .secondary,
        timestamp: envelope.timestamp,
        body: nil,
        bullets: [],
        metadata: [],
        diagnosticModerationChecks: moderationChecks,
        diagnosticIntegrationFailures: normalizedWorkIntegrationFailures(integrationFailures)
      )
    case .codexTurnStalled(let message, let recoveryOptions, let turnId, let sourceSessionId, let context):
      return WorkEventCardModel(
        id: "turn-health:\(envelope.sessionId):\(turnId ?? "unknown")",
        kind: "codexRecovery",
        title: "Recovery",
        icon: "exclamationmark.triangle",
        tint: .warning,
        timestamp: envelope.timestamp,
        body: message,
        bullets: [],
        metadata: [],
        recoveryOptions: recoveryOptions,
        recoveryTurnId: turnId,
        recoverySessionId: sourceSessionId,
        recoveryContext: context
      )
    case .codexTurnRecovery(let message, let receipt, let turnId):
      let normalizedState = receipt.state.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let providerName = receipt.providerNeutral
        ? workChatSurfaceProviderName(receipt.provider)
        : "Codex"
      return WorkEventCardModel(
        id: "codex-recovery-receipt:\(envelope.sessionId):\(turnId ?? "unknown")",
        kind: "codexRecoveryReceipt",
        title: normalizedState == "recovered"
          ? "\(providerName) connection recovered"
          : normalizedState == "failed"
            ? "\(providerName) recovery failed"
            : "Recovering \(providerName) connection",
        icon: normalizedState == "recovered"
          ? "checkmark.circle.fill"
          : normalizedState == "failed"
            ? "exclamationmark.triangle.fill"
            : "arrow.clockwise.circle",
        tint: normalizedState == "recovered"
          ? .success
          : normalizedState == "failed"
            ? .danger
            : .secondary,
        timestamp: receipt.at,
        body: message,
        bullets: [],
        metadata: [receipt.automatic ? "Automatic recovery" : "Manual recovery"],
        recoveryTurnId: turnId,
        recoveryReceipt: receipt
      )
    case .planText(let text, let turnId):
      return WorkEventCardModel(
        id: workPlanTextCardId(sessionId: envelope.sessionId, turnId: turnId, fallback: envelope.id),
        kind: "planText",
        title: "Plan detail",
        icon: "text.alignleft",
        tint: .accent,
        timestamp: envelope.timestamp,
        body: text,
        bullets: [],
        metadata: []
      )
    case .toolUseSummary(let text, _):
      return WorkEventCardModel(
        id: envelope.id,
        kind: "toolUseSummary",
        title: "Tool use summary",
        icon: "hammer.circle",
        tint: .secondary,
        timestamp: envelope.timestamp,
        body: text,
        bullets: [],
        metadata: []
      )
    case .status(let turnStatus, let message, _):
      guard !isLowSignalWorkStatus(turnStatus: turnStatus, message: message) else { return nil }
      return WorkEventCardModel(
        id: envelope.id,
        kind: "status",
        title: "Turn status",
        icon: workChatStatusIcon(turnStatus == "started" ? "active" : turnStatus == "completed" ? "ended" : "idle"),
        tint: turnStatus == "completed" ? .success : turnStatus == "failed" ? .danger : .warning,
        timestamp: envelope.timestamp,
        body: message,
        bullets: [],
        metadata: [turnStatus.replacingOccurrences(of: "_", with: " ").capitalized]
      )
    case .completionReport(let summary, let status, let artifacts, let blockerDescription, _):
      let artifactBullets = artifacts.map { artifact in
        [artifact.type.capitalized, artifact.description, artifact.reference].compactMap { value in
          guard let value, !value.isEmpty else { return nil }
          return value
        }.joined(separator: " · ")
      }
      return WorkEventCardModel(
        id: envelope.id,
        kind: "completionReport",
        title: "Completion report",
        icon: "doc.text.magnifyingglass",
        tint: status == "completed" ? .success : status == "blocked" ? .warning : .secondary,
        timestamp: envelope.timestamp,
        body: [summary, blockerDescription].compactMap { value in
          guard let value, !value.isEmpty else { return nil }
          return value
        }.joined(separator: "\n\n"),
        bullets: artifactBullets,
        metadata: [status.replacingOccurrences(of: "_", with: " ").capitalized]
      )
    default:
      return nil
    }
}

func isLowSignalWorkReasoning(_ text: String) -> Bool {
  let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return normalized.isEmpty || normalized == "thinking through the answer"
}

/// The resume ADE arms after any restart (an update, a crash) has the fixed
/// id `update-resume:<session>`. Same as desktop `isRestartResumeScheduleId`.
func workIsRestartResumeScheduleId(_ scheduleId: String?) -> Bool {
  scheduleId?.hasPrefix("update-resume:") == true
}

/// A scheduled message ADE could not send: the host closes it with
/// "Not delivered: <reason>" in its summary, or with an error.
func workIsUndeliveredSchedule(summary: String?, error: String?) -> Bool {
  if let error, !error.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
  return summary?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("not delivered") == true
}

/// A notice the host's `restartInterruptedNotice` wrote. Same as desktop
/// `isRestartInterruptedNotice`. Hosts from before the rename (and the notices
/// they saved) say the old name.
func workIsRestartInterruptedNotice(_ message: String?) -> Bool {
  guard let message else { return false }
  return message.hasPrefix("\(Brand.name) restarted while ")
    || message.hasPrefix("\(Brand.formerName) restarted while ")
}

func isLowSignalWorkSystemNotice(kind: String, message: String, detail: String?) -> Bool {
  let normalizedKind = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedMessage = message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedDetail = detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return normalizedDetail.isEmpty
    && (normalizedKind.isEmpty || normalizedKind == "info")
    && (normalizedMessage == "session ready" || normalizedMessage == "ready")
}

/// Whether a system notice is the pre-inline-retry representation. Retry
/// metadata is provider-shaped and belongs in the live working indicator; this
/// deliberately recognizes only the legacy shapes ADE itself emitted, rather
/// than hiding arbitrary provider warnings that happen to mention retries.
private let legacyAuthFailurePattern = try? NSRegularExpression(
  pattern: "authentication|authenticate|auth(?:[_\\s-]+(?:failed|failure|error|required))|invalid\\s+(?:api\\s+)?key|invalid\\s+credentials|unauthori[sz]ed|\\b401\\b"
)

func containsLegacyAuthFailureSignal(_ text: String) -> Bool {
  if let regex = legacyAuthFailurePattern {
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    return regex.firstMatch(in: text, options: [], range: range) != nil
  }
  return text.contains("authentication")
    || text.contains("authenticate")
    || text.contains("auth failed")
    || text.contains("auth_failed")
    || text.contains("auth-failed")
    || text.contains("auth failure")
    || text.contains("auth_error")
    || text.contains("auth error")
    || text.contains("auth required")
    || text.contains("invalid api key")
    || text.contains("invalid key")
    || text.contains("invalid credentials")
    || text.contains("unauthorized")
    || text.contains("unauthorised")
    || text.contains("401")
}

func isLegacyProviderRetryNotice(kind: String, message: String, detail: String?) -> Bool {
  let normalizedKind = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedMessage = message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedDetail = detail?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
  let authFailureText = "\(normalizedMessage) \(normalizedDetail)"
  if normalizedKind == "auth" || containsLegacyAuthFailureSignal(authFailureText) {
    return false
  }

  if normalizedMessage.hasPrefix("claude api retry") {
    return true
  }
  if normalizedKind == "provider_health"
      && (normalizedMessage.hasPrefix("codex hit a provider error and is retrying automatically")
        || normalizedMessage.hasPrefix("opencode hit a provider error and is retrying automatically")) {
    return true
  }
  if normalizedKind == "warning"
      && (normalizedMessage.contains("websocket") || normalizedMessage.contains("web socket"))
      && (normalizedMessage.contains("https") || normalizedMessage.contains("transport"))
      && (normalizedMessage.contains("fallback") || normalizedMessage.contains("falling back") || normalizedMessage.contains("timed out") || normalizedMessage.contains("timeout")) {
    return true
  }
  return false
}

func isLowSignalWorkStatus(turnStatus: String, message: String?) -> Bool {
  let normalizedStatus = turnStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let normalizedMessage = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return normalizedMessage.isEmpty && (normalizedStatus == "started" || normalizedStatus == "completed")
}

let workTimelinePageSize = 36

func visibleWorkTimelineEntries(from entries: [WorkTimelineEntry], visibleCount: Int) -> [WorkTimelineEntry] {
  let clampedCount = max(visibleCount, 0)
  guard clampedCount < entries.count else { return entries }
  let suffixStart = entries.count - clampedCount
  let visibleSuffix = Array(entries.suffix(clampedCount))
  let hiddenPendingInputs = entries.prefix(suffixStart).filter(\.isPendingInput)
  return hiddenPendingInputs + visibleSuffix
}

private extension WorkTimelineEntry {
  var isPendingInput: Bool {
    switch payload {
    case .pendingQuestion, .pendingPermission, .pendingPlanApproval, .pendingModelSelection:
      return true
    default:
      return false
    }
  }
}

/// `usageLimitTurnId` is the turn the host's `usageLimitResume` row is anchored
/// to. It is a second, weaker signal than `apiErrorStatus == 429`: a rate-limit
/// event can settle the turn without an API error frame, and the resume row is
/// then the only thing that knows which turn stopped.
func workTurnEndMarkers(
  from transcript: [WorkChatEnvelope],
  usageLimitTurnId: String? = nil,
  sourceCountsByTurn: [String: Int]? = nil
) -> [WorkTurnEndMarker] {
  var fold = WorkTurnEndMarkerFold(usageLimitTurnId: usageLimitTurnId)
  for envelope in sortedWorkChatEnvelopes(transcript) {
    fold.consume(envelope)
  }
  return fold.markers(
    sourceCountsByTurn: sourceCountsByTurn ?? buildWorkChatSourceList(from: transcript).countsByTurn
  )
}

/// `workTurnEndMarkers` as a left fold over the time-sorted transcript, so
/// the thread engine can resume it from a prefix.
///
/// Per-turn source counts are a whole-transcript input, applied at
/// `markers(sourceCountsByTurn:)` rather than while folding.
struct WorkTurnEndMarkerFold {
  let usageLimitTurnId: String?
  private let limitTurnKey: String?
  /// Each turn's `status: started` time: the start of a turn with no user
  /// message (an internal follow-up, a scheduled wake).
  private var statusStartByTurn: [String: String] = [:]
  /// Markers with `sourceCount` still 0.
  private var foldedMarkers: [WorkTurnEndMarker] = []
  private var seenEndedTurns = Set<String>()
  /// The latest user message since the previous `done`: where a turn starts.
  private var userStart: String?
  private var currentTurnKey: String?
  private var unkeyedLiveEntryIds = Set<String>()
  private var turnKeyByLiveEntryId: [String: String] = [:]
  private var liveBackgroundJobsByTurn: [String: Set<String>] = [:]
  private var liveScheduledWorkByTurn: [String: Set<String>] = [:]

  func markers(sourceCountsByTurn: [String: Int]) -> [WorkTurnEndMarker] {
    guard !sourceCountsByTurn.isEmpty else { return foldedMarkers }
    return foldedMarkers.map { marker in
      var marker = marker
      marker.sourceCount = sourceCountsByTurn[marker.turnId] ?? 0
      return marker
    }
  }

  init(usageLimitTurnId: String?) {
    self.usageLimitTurnId = usageLimitTurnId
    self.limitTurnKey = normalizedWorkTurnId(usageLimitTurnId)
  }

  mutating func consume(_ envelope: WorkChatEnvelope) {
    switch envelope.event {
    case .scheduledWorkUpdate(let id, let kind, let status, _, _, _, _, _, _, _, _, _, _, _, _, _, let sourceTaskId, let turnId, _):
      let normalizedKind = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let normalizedStatus = status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if normalizedKind == "background_task" {
        let entryId = workBackgroundJobEntryId(taskId: sourceTaskId)
          ?? "background-job:\(id.trimmingCharacters(in: .whitespacesAndNewlines))"
        let key = normalizedWorkTurnId(turnId) ?? currentTurnKey ?? turnKeyByLiveEntryId[entryId]
        if let key {
          var active = liveBackgroundJobsByTurn[key, default: []]
          if normalizedStatus == "running" { active.insert(entryId) }
          else { active.remove(entryId) }
          liveBackgroundJobsByTurn[key] = active
          turnKeyByLiveEntryId[entryId] = key
        } else if normalizedStatus == "running" {
          unkeyedLiveEntryIds.insert(entryId)
        } else {
          unkeyedLiveEntryIds.remove(entryId)
        }
      } else {
        let entryId = "scheduled-work:\(id.trimmingCharacters(in: .whitespacesAndNewlines))"
        let key = normalizedWorkTurnId(turnId) ?? currentTurnKey ?? turnKeyByLiveEntryId[entryId]
        if let key {
          var active = liveScheduledWorkByTurn[key, default: []]
          if ["scheduled", "paused", "running"].contains(normalizedStatus) { active.insert(entryId) }
          else { active.remove(entryId) }
          liveScheduledWorkByTurn[key] = active
          turnKeyByLiveEntryId[entryId] = key
        } else if ["scheduled", "paused", "running"].contains(normalizedStatus) {
          unkeyedLiveEntryIds.insert(entryId)
        } else {
          unkeyedLiveEntryIds.remove(entryId)
        }
      }
    case .userMessage(_, _, let turnId, _, _, _):
      // Desktop `deriveTurnEndDurations`: a turn runs from the latest user
      // message before its `done`.
      userStart = envelope.timestamp
      currentTurnKey = normalizedWorkTurnId(turnId)
    case .status(let turnStatus, _, let turnId):
      switch turnStatus.lowercased() {
      case "started", "active", "running", "inprogress", "in_progress", "in-progress":
        guard let key = normalizedWorkTurnId(turnId) else { return }
        currentTurnKey = key
        if statusStartByTurn[key] == nil { statusStartByTurn[key] = envelope.timestamp }
      default:
        return
      }
    case .done(let status, _, let usage, let turnId, let model, let modelId, let terminalReason):
      let explicitKey = normalizedWorkTurnId(turnId)
      let key = explicitKey ?? "fallback-\(envelope.id)"
      guard !seenEndedTurns.contains(key) else { return }
      let start = userStart ?? explicitKey.flatMap { statusStartByTurn[$0] }
      seenEndedTurns.insert(key)
      let metadata = workTurnModelMetadata(model: model, modelId: modelId, fallbackProvider: "")
      let usageLimitPaused = envelope.apiErrorStatus == 429
        || (limitTurnKey != nil && explicitKey == limitTurnKey)
      let liveIds = (liveBackgroundJobsByTurn[explicitKey ?? key] ?? [])
        .union(liveScheduledWorkByTurn[explicitKey ?? key] ?? [])
        .union(explicitKey == nil ? unkeyedLiveEntryIds : [])
      foldedMarkers.append(WorkTurnEndMarker(
        turnId: key,
        time: envelope.timestamp,
        workedDurationLabel: start.flatMap { workTurnDurationLabel(startedAt: $0, endedAt: envelope.timestamp) },
        status: status,
        terminalReasonLabel: workTerminalReasonLabel(terminalReason),
        provider: metadata.provider,
        modelLabel: metadata.modelLabel,
        modelId: metadata.modelId,
        usageLimitPaused: usageLimitPaused,
        liveEntryIds: liveIds,
        usage: usage
      ))
      if currentTurnKey == explicitKey { currentTurnKey = nil }
      if explicitKey == nil { unkeyedLiveEntryIds.removeAll(keepingCapacity: true) }
      userStart = nil
    default:
      return
    }
  }
}

/// Desktop `formatTurnDuration` between two ISO stamps: `<1s`, `4.2s`, `12s`,
/// `3m 32s`, `3m`. Nil when either stamp does not parse or no time passed
/// (desktop shows a duration only when it measured one).
func workTurnDurationLabel(startedAt: String, endedAt: String) -> String? {
  guard let start = workParsedDate(startedAt), let end = workParsedDate(endedAt) else { return nil }
  let ms = end.timeIntervalSince(start) * 1000
  guard ms > 0 else { return nil }
  return workFormatTurnDuration(ms: ms)
}

func workFormatTurnDuration(ms: Double) -> String {
  if ms < 1000 { return "<1s" }
  let seconds = ms / 1000
  if seconds < 60 { return seconds < 10 ? String(format: "%.1fs", seconds) : "\(Int(seconds.rounded()))s" }
  let minutes = Int(seconds / 60)
  let remSeconds = Int((seconds - Double(minutes * 60)).rounded())
  return remSeconds > 0 ? "\(minutes)m \(remSeconds)s" : "\(minutes)m"
}

/// Keep this map aligned with the desktop renderer's terse terminal-reason
/// labels. The SDK reason is intentionally an open string; unknown values add
/// no secondary label instead of leaking wire names into the UI.
func workTerminalReasonLabel(_ reason: String?) -> String? {
  switch reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "budget_exhausted": return "budget limit reached"
  case "max_turns": return "max turns reached"
  case "prompt_too_long": return "context window overflow"
  case "image_error": return "attached image rejected"
  case "api_error": return "API error after retries"
  case "malformed_tool_use_exhausted": return "tool-call retries exhausted"
  case "structured_output_retry_exhausted": return "output retries exhausted"
  case "model_error": return "model error"
  case "turn_setup_failed": return "turn setup failed"
  case "tool_deferred_unavailable": return "deferred tool unavailable"
  default: return nil
  }
}

/// Resolve the current Claude goal from the session snapshot, then replay
/// transcript updates in wire order so a newer update/clear wins over a stale
/// summary refresh.
func workClaudeGoal(
  snapshot: AgentChatClaudeGoal?,
  transcript: [WorkChatEnvelope]
) -> AgentChatClaudeGoal? {
  var current = snapshot
  for envelope in sortedWorkChatEnvelopes(transcript) {
    switch envelope.event {
    case .claudeGoalUpdated(let goal, _):
      current = goal
    case .claudeGoalCleared:
      current = nil
    default:
      continue
    }
  }
  return current
}

func normalizedWorkTurnId(_ turnId: String?) -> String? {
  let key = turnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return key.isEmpty ? nil : key
}

func workTurnId(for event: WorkChatEvent) -> String? {
  switch event {
  case .userMessage(_, _, let turnId, _, _, _),
       .userMessageResolution(_, _, _, _, _, let turnId),
       .userMessageReaction(_, _, let turnId),
       .ctoLearned(_, _, let turnId),
       .assistantText(_, let turnId, _),
       .toolCall(_, _, _, _, let turnId),
       .toolResult(_, _, _, _, let turnId, _, _, _),
       .sources(_, let turnId, _),
       .activity(_, _, let turnId),
       .plan(_, _, let turnId),
       .planProposal(_, let turnId),
       .taskListUpdate(_, let turnId),
       .subagentStarted(_, _, _, _, _, _, _, _, _, let turnId),
       .subagentProgress(_, _, _, _, _, _, _, _, _, _, let turnId),
       .subagentResult(_, _, _, _, _, _, _, _, _, let turnId),
       .scheduledWorkUpdate(_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, let turnId, _),
       .transcriptRetraction(_, _, _, let turnId),
       .structuredQuestion(_, _, _, let turnId),
       .approvalRequest(_, _, _, let turnId),
       .pendingInputResolved(_, _, let turnId),
       .todoUpdate(_, let turnId),
       .systemNotice(_, _, _, let turnId, _),
       .error(_, _, _, let turnId, _, _),
       .promptSuggestion(_, let turnId),
       .contextCompact(_, _, _, let turnId, _),
       .autoApprovalReview(_, let turnId),
       .webSearch(_, _, _, _, _, _, let turnId),
       .codexState(_, _, _, let turnId),
       .turnDiagnostics(_, _, let turnId),
       .codexTurnStalled(_, _, let turnId, _, _),
       .codexTurnRecovery(_, _, let turnId),
       .planText(_, let turnId),
       .toolUseSummary(_, let turnId),
       .status(_, _, let turnId),
       .reasoning(_, let turnId, _, _),
       .completionReport(_, _, _, _, let turnId),
       .command(_, _, _, _, _, _, _, let turnId),
       .fileChange(_, _, _, _, _, let turnId),
       .claudeGoalUpdated(_, let turnId),
       .claudeGoalCleared(let turnId),
       .chatGoalUpdated(_, let turnId),
       .chatGoalCleared(let turnId):
    return turnId
  case .tokens(_, let turnId, _):
    return turnId
  case .done(_, _, _, let turnId, _, _, _):
    return turnId
  case .adeCard(let card):
    return card.turnId
  case .assistantMessageReaction, .queueReordered, .unknown:
    // A person's reaction belongs to no turn.
    return nil
  }
}

// MARK: - Self-healed failures

/// A queued turn that ran into a lost provider thread fails with the provider's
/// own text, and transcripts saved before the continuity notice carry nothing
/// else to go on.
private let workLostProviderThreadErrorFragments = [
  "no conversation found with session id",
  "could not resume the original codex thread",
]

/// How long "Reconnecting…" may show before an attempt that never reported back
/// offers the unresolved card instead of spinning forever.
private let workAutoRecoveryPendingMaxSeconds: TimeInterval = 90

/// `workContinuityNotice(from:)` reads a `system_notice` detail object whose
/// `kind` is `continuity_recovery`; any other detail is not one.
func workContinuityNotice(from detail: RemoteJSONValue?) -> WorkContinuityNotice? {
  guard case .object(let object)? = detail, case .string("continuity_recovery")? = object["kind"] else {
    return nil
  }
  func text(_ key: String) -> String? {
    guard case .string(let value)? = object[key] else { return nil }
    return normalizedWorkTurnId(value)
  }
  return WorkContinuityNotice(
    state: text("state") ?? "",
    originalThreadId: text("originalThreadId") ?? "",
    supersededBySessionId: text("supersededBySessionId"),
    autoRecovery: text("autoRecovery"),
    autoRecoveryStartedAt: text("autoRecoveryStartedAt"),
    originalThreadResumed: object["originalThreadResumed"] == .bool(true)
  )
}

/// The transcript with the failures ADE fixed by itself taken out, and the ids
/// of the rows that were. Mirrors desktop `foldSelfHealedFailures`:
/// - only the newest continuity notice about one lost thread stays, so
///   "Reconnecting…", repeats and "Reconnected" do not stack;
/// - once a thread is reconnected (or moved to a new chat), the failed rows of
///   the turns its notices carry draw nothing, nor does a "not found" error
///   whose next notice belongs to such a thread;
/// - a Claude turn retried after the keychain did not answer loses its FAILED
///   rows (its error stays: if the retry fails too, that still draws).
/// The hand-off message ADE sends a rebuilt thread is dropped by the message
/// fold, not here.
struct WorkSelfHealedFold {
  let transcript: [WorkChatEnvelope]
  let hiddenIds: Set<String>
}

func workFoldSelfHealedFailures(_ transcript: [WorkChatEnvelope]) -> WorkSelfHealedFold {
  // Almost every chat has none of this: one cheap pass, no copy.
  var hasContinuity = false
  var hasKeychainRetry = false
  for envelope in transcript {
    if envelope.continuityNotice != nil {
      hasContinuity = true
    } else if workIsKeychainRetryNotice(envelope.event) {
      hasKeychainRetry = true
    }
  }
  guard hasContinuity || hasKeychainRetry else {
    return WorkSelfHealedFold(transcript: transcript, hiddenIds: [])
  }

  /// The rows that draw a turn as failed: its FAILED pill, its failed end and
  /// (optionally) its error.
  func isFailureRow(_ event: WorkChatEvent, in turnIds: Set<String>, withErrors: Bool) -> Bool {
    guard let turnId = normalizedWorkTurnId(workTurnId(for: event)), turnIds.contains(turnId) else { return false }
    switch event {
    case .error: return withErrors
    case .status(let turnStatus, _, _): return turnStatus == AgentChatTurnStatus.failed.rawValue
    case .done(let status, _, _, _, _, _, _): return status == "failed"
    default: return false
    }
  }

  var hidden = Set<Int>()
  if hasContinuity {
    var lastNoticeIndexByThread: [String: Int] = [:]
    for (index, envelope) in transcript.enumerated() {
      if workIsUntaggedReconnectNotice(envelope) {
        lastNoticeIndexByThread = lastNoticeIndexByThread.filter { transcript[$0.value].continuityNotice?.isResolved == true }
      }
      if let notice = envelope.continuityNotice { lastNoticeIndexByThread[notice.originalThreadId] = index }
    }
    let resolvedThreads = Set(lastNoticeIndexByThread.compactMap { thread, index in
      transcript[index].continuityNotice?.hidesFailedTurns == true ? thread : nil
    })
    // Turns that failed because the thread was gone, for threads that came back.
    // A "not found" error belongs to the next notice after it: a thread lost
    // later, and not yet back, keeps its errors.
    var failedTurnIds = Set<String>()
    var nextNoticeThread: String?
    for index in transcript.indices.reversed() {
      let envelope = transcript[index]
      let turnId = normalizedWorkTurnId(workTurnId(for: envelope.event))
      if let notice = envelope.continuityNotice {
        nextNoticeThread = notice.originalThreadId
        if let turnId, resolvedThreads.contains(notice.originalThreadId) { failedTurnIds.insert(turnId) }
        continue
      }
      if let turnId,
         let nextNoticeThread,
         resolvedThreads.contains(nextNoticeThread),
         case .error(let message, _, _, _, _, _) = envelope.event {
        let lowered = message.lowercased()
        if workLostProviderThreadErrorFragments.contains(where: lowered.contains) { failedTurnIds.insert(turnId) }
      }
    }
    for (index, envelope) in transcript.enumerated() {
      if let notice = envelope.continuityNotice {
        if lastNoticeIndexByThread[notice.originalThreadId] != index { hidden.insert(index) }
      } else if isFailureRow(envelope.event, in: failedTurnIds, withErrors: true) {
        hidden.insert(index)
      }
    }
  }
  if hasKeychainRetry {
    var retriedTurnIds = Set<String>()
    for envelope in transcript where workIsKeychainRetryNotice(envelope.event) {
      if let turnId = normalizedWorkTurnId(workTurnId(for: envelope.event)) { retriedTurnIds.insert(turnId) }
    }
    for (index, envelope) in transcript.enumerated() where isFailureRow(envelope.event, in: retriedTurnIds, withErrors: false) {
      hidden.insert(index)
    }
  }
  guard !hidden.isEmpty else { return WorkSelfHealedFold(transcript: transcript, hiddenIds: []) }
  return WorkSelfHealedFold(
    transcript: transcript.enumerated().compactMap { hidden.contains($0.offset) ? nil : $0.element },
    hiddenIds: Set(hidden.map { transcript[$0].id })
  )
}

/// What "Try again" wrote before its receipt carried a continuity detail. It
/// names no thread, so in those saved transcripts it settles every unresolved
/// notice so far.
private func workIsUntaggedReconnectNotice(_ envelope: WorkChatEnvelope) -> Bool {
  guard envelope.continuityNotice == nil, case .systemNotice(_, let message, _, _, _) = envelope.event else { return false }
  return message == "Reconnected to the original thread."
}

private func workIsKeychainRetryNotice(_ event: WorkChatEvent) -> Bool {
  guard case .systemNotice(let kind, _, _, _, _) = event else { return false }
  return kind == AgentChatNoticeKind.claudeKeychainRetry.rawValue
}

/// How a continuity notice draws. Reconnected, moved on and "ADE is trying" are
/// one quiet line each; anything else (required, failed, or an attempt that ran
/// out its time) is the one card that says the chat could not be reconnected.
/// iOS offers no recovery buttons for it today.
func workContinuityNoticeCard(
  _ notice: WorkContinuityNotice,
  envelope: WorkChatEnvelope,
  now: Date = Date()
) -> WorkEventCardModel {
  func quietLine(_ title: String, icon: String) -> WorkEventCardModel {
    WorkEventCardModel(
      id: envelope.id,
      kind: "notice",
      title: title,
      icon: icon,
      tint: .secondary,
      timestamp: envelope.timestamp,
      body: nil,
      bullets: [],
      metadata: []
    )
  }
  if notice.state == "reconstructed" { return quietLine("Reconnected", icon: "arrow.clockwise") }
  if notice.supersededBySessionId != nil {
    return quietLine("Continued in a new chat", icon: "bubble.left.and.bubble.right")
  }
  if notice.autoRecovery == "pending" {
    // A notice written before the start time was recorded gets the full window.
    let startedAt = workParsedDate(notice.autoRecoveryStartedAt)
    if startedAt.map({ now.timeIntervalSince($0) < workAutoRecoveryPendingMaxSeconds }) ?? true {
      return quietLine("Reconnecting…", icon: "arrow.triangle.2.circlepath")
    }
  }
  return WorkEventCardModel(
    id: envelope.id,
    kind: "notice",
    title: "Couldn't reconnect this chat",
    icon: "exclamationmark.triangle",
    tint: .warning,
    timestamp: envelope.timestamp,
    body: "Your messages and files are safe.",
    bullets: [],
    // The ribbon prints the metadata label before the body.
    metadata: ["Couldn't reconnect this chat"],
    noticeKind: workContinuityNoticeKind
  )
}

/// The `noticeKind` of the unresolved continuity card, so the diagnostics fold
/// can leave it on its own row.
let workContinuityNoticeKind = "continuity_recovery"

struct WorkTurnModelMetadata: Equatable {
  let provider: String
  let modelLabel: String
  let modelId: String?
}

func workTurnModelMetadataByTurn(
  from transcript: [WorkChatEnvelope],
  fallback: WorkTurnModelMetadata? = nil
) -> [String: WorkTurnModelMetadata] {
  var metadataByTurn: [String: WorkTurnModelMetadata] = [:]
  for envelope in transcript {
    guard case .done(_, _, _, let turnId, let model, let modelId, _) = envelope.event else { continue }
    let normalizedTurnId = turnId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedTurnId.isEmpty else { continue }
    metadataByTurn[normalizedTurnId] = workTurnModelMetadata(
      model: model,
      modelId: modelId,
      fallbackProvider: fallback?.provider ?? "",
      fallbackModelLabel: fallback?.modelLabel ?? "Model",
      fallbackModelId: fallback?.modelId
    )
  }
  return metadataByTurn
}

/// Claude Code stamps the messages it fabricates client-side (a refused image,
/// an API error) with this model; it names no model, so it never labels a turn.
private let workClaudeSyntheticModel = "<synthetic>"

private func workTurnModelMetadata(
  model rawReportedModel: String?,
  modelId rawReportedModelId: String?,
  fallbackProvider: String,
  fallbackModelLabel: String = "Model",
  fallbackModelId: String? = nil
) -> WorkTurnModelMetadata {
  let model = rawReportedModel == workClaudeSyntheticModel ? nil : rawReportedModel
  let modelId = rawReportedModelId == workClaudeSyntheticModel ? nil : rawReportedModelId
  let rawModel = [model, modelId]
    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
    .first { !$0.isEmpty }
    ?? ""
  let rawModelId = [modelId, model]
    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
    .first { !$0.isEmpty }
  let displayModel = [modelId, model]
    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
    .first { workPiModelMetadata(for: $0) != nil }
    ?? rawModel
  return WorkTurnModelMetadata(
    provider: workModelCatalogGroupKey(for: rawModelId ?? rawModel, currentProvider: fallbackProvider),
    modelLabel: displayModel.isEmpty ? fallbackModelLabel : prettyWorkChatModelName(displayModel),
    modelId: rawModelId ?? fallbackModelId
  )
}

/// Display-only subagent model chip. A reported snapshot model is ground truth;
/// missing model falls back to the parent session and is marked inherited.
struct WorkSubagentModelAttribution: Equatable {
  let label: String
  let inherited: Bool
}

func workSubagentModelAttribution(snapshotModel: String?, sessionModel: String?) -> WorkSubagentModelAttribution? {
  if let model = snapshotModel?.trimmingCharacters(in: .whitespacesAndNewlines), !model.isEmpty {
    return WorkSubagentModelAttribution(label: prettyWorkChatModelName(model), inherited: false)
  }
  if let session = sessionModel?.trimmingCharacters(in: .whitespacesAndNewlines), !session.isEmpty {
    return WorkSubagentModelAttribution(label: prettyWorkChatModelName(session), inherited: true)
  }
  return nil
}

func workSubagentModelChip(snapshotModel: String?, sessionModel: String?) -> String? {
  guard let attribution = workSubagentModelAttribution(snapshotModel: snapshotModel, sessionModel: sessionModel) else {
    return nil
  }
  return attribution.inherited ? "\(attribution.label) · inherited" : attribution.label
}

/// Beautify a host-supplied model id into the label used on chips and turn
/// separators. Mirrors the desktop composer's display: "Claude Sonnet 5",
/// "GPT-5.4", etc., so iOS and desktop read the same.
func prettyWorkChatModelName(_ raw: String) -> String {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return "Model" }
  if let piMetadata = workPiModelMetadata(for: trimmed) {
    return workPiModelDisplayName(piMetadata)
  }
  return prettyWorkChatBaseModelName(trimmed)
}

/// Readable model identity for Pi's routed ids. Keep the runtime visible as
/// "Pi" in the surrounding UI, while this label carries the upstream provider
/// and profile so two profiles never look like the same model.
func workPiModelDisplayName(_ metadata: WorkPiModelMetadata) -> String {
  let modelLabel = prettyWorkChatBaseModelName(metadata.modelId)
  let context = "\(workPiProviderLabel(metadata.providerId)) · \(metadata.profileId)"
  return "\(modelLabel) · \(context)"
}

private func prettyWorkChatBaseModelName(_ trimmed: String) -> String {
  if let known = workKnownModelDisplayName(trimmed) {
    return known
  }
  // The canonical route-aware prettifier: a gateway id renders as its model
  // ("DeepSeek V4.1 Flash"), never as "Opencode/opencode Go/deepseek …".
  return workPrettyModelNameFromId(trimmed) ?? trimmed
}

func makeWorkUsageSummary(
  inputTokens: Int?,
  outputTokens: Int?,
  cacheReadTokens: Int?,
  cacheCreationTokens: Int?,
  reasoningTokens: Int? = nil,
  totalTokens: Int? = nil,
  contextWindow: Int? = nil,
  contextTokens: Int? = nil,
  costUsd: Double?,
  isContextSnapshot: Bool = false,
  compactAtTokens: Int? = nil,
  compactAtSource: String? = nil
) -> WorkUsageSummary? {
  guard inputTokens != nil
    || outputTokens != nil
    || cacheReadTokens != nil
    || cacheCreationTokens != nil
    || reasoningTokens != nil
    || totalTokens != nil
    || contextWindow != nil
    || contextTokens != nil
    || costUsd != nil
  else {
    return nil
  }

  return WorkUsageSummary(
    compactAtTokens: compactAtTokens,
    compactAtSource: compactAtSource,
    turnCount: 1,
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cacheReadTokens: cacheReadTokens ?? 0,
    cacheCreationTokens: cacheCreationTokens ?? 0,
    reasoningTokens: reasoningTokens ?? 0,
    totalTokens: totalTokens ?? 0,
    contextWindow: contextWindow,
    costUsd: costUsd ?? 0,
    isContextSnapshot: isContextSnapshot,
    contextTokens: contextTokens
  )
}

func summarizeWorkSessionUsage(from transcript: [WorkChatEnvelope]) -> WorkUsageSummary? {
  var summary = WorkUsageSummary(
    turnCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: 0
  )

  for envelope in transcript {
    guard case .done(_, _, let usage, _, _, _, _) = envelope.event, let usage else { continue }
    summary.turnCount += usage.turnCount
    summary.inputTokens += usage.inputTokens
    summary.outputTokens += usage.outputTokens
    summary.cacheReadTokens += usage.cacheReadTokens
    summary.cacheCreationTokens += usage.cacheCreationTokens
    summary.reasoningTokens += usage.reasoningTokens
    summary.totalTokens += usage.totalTokens
    summary.contextWindow = usage.contextWindow ?? summary.contextWindow
    summary.costUsd += usage.costUsd
  }

  return summary.turnCount > 0 ? summary : nil
}

func workContextUsageViewModel(
  transcript: [WorkChatEnvelope],
  summary: AgentChatSessionSummary?
) -> WorkContextUsageViewModel? {
  let provider = summary?.provider ?? ""
  let fallbackWindow = workContextWindowFallback(summary: summary)
  return workContextUsageViewModel(
    transcript: transcript,
    provider: provider,
    fallbackContextWindow: fallbackWindow
  )
}

func workContextUsageViewModel(
  transcript: [WorkChatEnvelope],
  provider: String,
  fallbackContextWindow: Int?
) -> WorkContextUsageViewModel? {

  var latestUsage: WorkUsageSummary?
  var usageState: WorkContextUsageState = .measured
  var latestContextSampleId: Int?
  var compactionProtected = false
  var protectedCompactionTurnId: String?
  // Parity with desktop's contextUsageModel: a turn that produced an exact
  // context snapshot keeps it; that turn's summed `done` totals must not win.
  var snapshotTurnIds = Set<String>()

  for envelope in sortedWorkChatEnvelopes(transcript) {
    switch envelope.event {
    case .contextCompact(let summary, let isInProgress, let postTokens, let turnId, _):
      if workCompactSummaryHeader(summary).contains("state:failed") {
        compactionProtected = true
        protectedCompactionTurnId = turnId
        usageState = .measured
        continue
      }
      if isInProgress {
        compactionProtected = true
        protectedCompactionTurnId = turnId
        usageState = .compacting
        continue
      }
      compactionProtected = true
      protectedCompactionTurnId = turnId
      if let postTokens {
        latestUsage = WorkUsageSummary(
          compactAtTokens: latestUsage?.compactAtTokens,
          compactAtSource: latestUsage?.compactAtSource,
          turnCount: 1,
          inputTokens: postTokens,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalTokens: postTokens,
          contextWindow: latestUsage?.contextWindow,
          costUsd: 0,
          isContextSnapshot: true
        )
        usageState = .measured
      } else {
        usageState = .recalculating
      }
    case .tokens(let usage, let tokensTurnId, _):
      if usage.isContextSnapshot && !tokensTurnId.isEmpty {
        snapshotTurnIds.insert(tokensTurnId)
      } else if !tokensTurnId.isEmpty && snapshotTurnIds.contains(tokensTurnId) {
        // The turn already has an exact occupancy; its summed totals do not replace it.
        continue
      }
      if let sampleId = usage.contextSampleId {
        if let latestContextSampleId, sampleId < latestContextSampleId {
          continue
        }
        latestContextSampleId = sampleId
      }
      if compactionProtected && !usage.isContextSnapshot { continue }
      latestUsage = usage
      usageState = usage.contextState ?? .measured
    case .done(_, _, let usage, let doneTurnId, _, _, _):
      if let usage {
        if compactionProtected && !usage.isContextSnapshot { continue }
        if let contextTokens = usage.contextTokens, contextTokens > 0 {
          // The runtime reported the occupancy after the turn; the token
          // fields sum every request in the turn and would overstate it.
          if !doneTurnId.isEmpty { snapshotTurnIds.insert(doneTurnId) }
          latestUsage = WorkUsageSummary(
            compactAtTokens: latestUsage?.compactAtTokens,
            compactAtSource: latestUsage?.compactAtSource,
            turnCount: 1,
            inputTokens: contextTokens,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            totalTokens: contextTokens,
            contextWindow: usage.contextWindow ?? latestUsage?.contextWindow,
            costUsd: 0,
            isContextSnapshot: true
          )
          usageState = .measured
          continue
        }
        if !doneTurnId.isEmpty && snapshotTurnIds.contains(doneTurnId) { continue }
        latestUsage = usage
        usageState = .measured
      }
    case .status(let turnStatus, _, let turnId):
      if turnStatus == "started", compactionProtected, let turnId,
         protectedCompactionTurnId == nil || turnId != protectedCompactionTurnId {
        compactionProtected = false
        protectedCompactionTurnId = nil
      }
    default:
      continue
    }
  }

  guard let latestUsage else { return nil }
  return makeWorkContextUsageViewModel(
    usage: latestUsage,
    provider: provider,
    fallbackContextWindow: fallbackContextWindow,
    state: usageState
  )
}

final class WorkContextUsageViewModelCache {
  private struct Key: Equatable {
    let sessionId: String
    let transcriptRenderSignature: Int
    let provider: String
    let fallbackContextWindow: Int?
  }

  private struct Entry {
    let key: Key
    let value: WorkContextUsageViewModel?
  }

  private var entry: Entry?

  func value(
    sessionId: String,
    transcript: [WorkChatEnvelope],
    transcriptRenderSignature: Int,
    provider: String,
    fallbackContextWindow: Int?
  ) -> WorkContextUsageViewModel? {
    let key = Key(
      sessionId: sessionId,
      transcriptRenderSignature: transcriptRenderSignature,
      provider: provider,
      fallbackContextWindow: fallbackContextWindow
    )
    if entry?.key == key {
      return entry?.value
    }

    let value = workContextUsageViewModel(
      transcript: transcript,
      provider: provider,
      fallbackContextWindow: fallbackContextWindow
    )
    entry = Entry(key: key, value: value)
    return value
  }
}

private func makeWorkContextUsageViewModel(
  usage: WorkUsageSummary,
  provider: String,
  fallbackContextWindow: Int?,
  state: WorkContextUsageState = .measured
) -> WorkContextUsageViewModel? {
  let inputTokens = positiveWorkTokenCount(usage.inputTokens)
  let outputTokens = positiveWorkTokenCount(usage.outputTokens)
  let cacheReadTokens = positiveWorkTokenCount(usage.cacheReadTokens)
  let cacheWriteTokens = positiveWorkTokenCount(usage.cacheCreationTokens)
  let reasoningTokens = positiveWorkTokenCount(usage.reasoningTokens)
  let totalTokens = positiveWorkTokenCount(usage.totalTokens)
  let runtimeWindow = positiveWorkTokenCount(usage.contextWindow)
  let contextWindow = runtimeWindow ?? positiveWorkTokenCount(fallbackContextWindow)
  let usedTokens: Int? = {
    if usage.isContextSnapshot {
      return max(0, usage.inputTokens)
    }
    if workProviderUsesCodexTokenOccupancy(provider) {
      return inputTokens
    }
    let occupancy = (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
    return occupancy > 0 ? occupancy : positiveWorkTokenCount(usage.inputTokens + usage.outputTokens) ?? totalTokens
  }()

  guard usedTokens != nil || inputTokens != nil || outputTokens != nil || totalTokens != nil else { return nil }

  let ratio = contextWindow.flatMap { window -> Double? in
    guard let usedTokens, window > 0 else { return nil }
    return min(1, max(0, Double(usedTokens) / Double(window)))
  }

  return WorkContextUsageViewModel(
    compactAtTokens: usage.compactAtTokens,
    compactAtSource: usage.compactAtSource,
    provider: provider,
    state: state,
    contextWindow: contextWindow,
    usedTokens: usedTokens,
    inputTokens: inputTokens,
    outputTokens: outputTokens,
    cacheReadTokens: cacheReadTokens,
    cacheWriteTokens: cacheWriteTokens,
    reasoningTokens: reasoningTokens,
    totalTokens: totalTokens ?? positiveWorkTokenCount(usage.inputTokens + usage.outputTokens),
    ratio: ratio,
    windowSource: runtimeWindow != nil ? .runtime : (contextWindow != nil ? .registry : nil)
  )
}

private func positiveWorkTokenCount(_ value: Int?) -> Int? {
  guard let value, value > 0 else { return nil }
  return value
}

private func workProviderUsesCodexTokenOccupancy(_ provider: String) -> Bool {
  let normalized = provider.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return normalized == "codex" || normalized == "openai"
}

func workContextWindowFallback(summary: AgentChatSessionSummary?) -> Int? {
  guard let summary else { return nil }
  return workContextWindowFallback(modelId: summary.modelId, model: summary.model)
}

func workContextWindowFallback(modelId: String?, model: String) -> Int? {
  let modelKey = [modelId, Optional(model)]
    .compactMap { $0?.lowercased() }
    .joined(separator: " ")

  if modelKey.contains("1m") || modelKey.contains("1-million") { return 1_000_000 }
  if modelKey.contains("gpt-5") {
    return 258_400
  }
  if modelKey.contains("claude") || modelKey.contains("sonnet") || modelKey.contains("opus") || modelKey.contains("haiku") || modelKey.contains("fable") {
    return 200_000
  }
  if modelKey.contains("gpt-4.1") || modelKey.contains("gpt-4o") {
    return 128_000
  }
  return nil
}

func formattedTokenCount(_ value: Int) -> String {
  let formatter = NumberFormatter()
  formatter.numberStyle = .decimal
  return formatter.string(from: NSNumber(value: value)) ?? String(value)
}

func formattedDuration(milliseconds: Int) -> String {
  if milliseconds < 1_000 {
    return "\(milliseconds) ms"
  }

  let seconds = Double(milliseconds) / 1_000
  if seconds < 60 {
    return String(format: "%.1fs", seconds)
  }

  let minutes = Int(seconds) / 60
  let remainingSeconds = Int(seconds) % 60
  return "\(minutes)m \(remainingSeconds)s"
}

func diffLineColor(for line: String) -> Color {
  if line.hasPrefix("+") && !line.hasPrefix("+++") {
    return ADEColor.successText
  }
  if line.hasPrefix("-") && !line.hasPrefix("---") {
    return ADEColor.dangerText
  }
  return ADEColor.textPrimary
}

func diffLineBackground(for line: String) -> Color {
  if line.hasPrefix("+") && !line.hasPrefix("+++") {
    return ADEColor.success.opacity(0.12)
  }
  if line.hasPrefix("-") && !line.hasPrefix("---") {
    return ADEColor.danger.opacity(0.12)
  }
  return .clear
}

func workErrorCategory(message: String, detail: String?) -> String {
  let haystack = "\(message)\n\(detail ?? "")".lowercased()
  if haystack.contains("auth") || haystack.contains("unauthorized") || haystack.contains("forbidden") || haystack.contains("login") {
    return "auth"
  }
  if haystack.contains("rate limit") || haystack.contains("429") || haystack.contains("quota") || haystack.contains("too many requests") {
    return "rate_limit"
  }
  if haystack.contains("timeout") || haystack.contains("offline") || haystack.contains("network") || haystack.contains("disconnected") {
    return "network"
  }
  if haystack.contains("permission") || haystack.contains("denied") {
    return "permission"
  }
  return "general"
}
