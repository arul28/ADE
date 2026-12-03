import SwiftUI
import UIKit
import AVKit

func workChatSourceRefs(from raw: Any?) -> [AgentChatSourceRef]? {
  guard let raw,
        JSONSerialization.isValidJSONObject(raw),
        let data = try? JSONSerialization.data(withJSONObject: raw),
        let refs = try? JSONDecoder().decode([AgentChatSourceRef].self, from: data) else {
    return nil
  }
  return refs
}

func workStableTimelineItemId(itemId: String, logicalItemId: String?) -> String {
  let logical = logicalItemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return logical.isEmpty ? itemId : logical
}

/// Optional-itemId overload for transcript parsing, where the raw event dict
/// may omit `itemId`. Keeps the resolution policy in one place so desktop and
/// transcript code paths stay in sync.
func workStableTimelineItemId(itemId: String?, logicalItemId: String?) -> String? {
  let logical = logicalItemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  if !logical.isEmpty { return logical }
  return itemId
}

/// Assistant text can arrive through both the canonical transcript and the
/// live event stream. `messageId` is the cross-source logical identity used by
/// transcript retractions and desktop rendering; `itemId` is only a fallback
/// for providers that do not emit a message id.
func workAssistantMessageStableId(messageId: String?, itemId: String?) -> String? {
  let normalizedMessageId = messageId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  if !normalizedMessageId.isEmpty { return normalizedMessageId }

  let normalizedItemId = itemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return normalizedItemId.isEmpty ? nil : normalizedItemId
}

private func workNonEmptyImageField(_ value: String?) -> String? {
  let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}

private func workCompactImageResult(_ value: String?) -> String? {
  guard let value = workNonEmptyImageField(value) else { return nil }
  if value.lowercased().hasPrefix("data:") {
    return "Generated image data"
  }
  return value
}

private func workCompactImageReference(_ value: String?) -> String? {
  guard let value = workNonEmptyImageField(value) else { return nil }
  return value.lowercased().hasPrefix("data:") ? "Inline image data" : value
}

private func workOmittedImageDetail(originalBytes: Int?, omittedBytes: Int?) -> String? {
  guard let omittedBytes, omittedBytes > 0 else { return nil }
  let bytes = max(originalBytes ?? omittedBytes, omittedBytes)
  let count: String
  if bytes >= 1024 * 1024 {
    count = String(format: "%.1f MB", Double(bytes) / Double(1024 * 1024))
  } else if bytes >= 1024 {
    count = "\((bytes + 512) / 1024) KB"
  } else {
    count = "\(bytes) bytes"
  }
  return "Inline preview omitted from mobile sync (\(count))"
}

func workCodexImageGenerationEvent(
  itemId: String,
  turnId: String?,
  prompt: String?,
  revisedPrompt: String?,
  result: String?,
  savedPath: String?,
  resultOriginalBytes: Int? = nil,
  resultOmittedBytes: Int? = nil,
  status rawStatus: String
) -> WorkChatEvent {
  let status = toolStatus(from: rawStatus)
  let effectivePrompt = workNonEmptyImageField(revisedPrompt) ?? workNonEmptyImageField(prompt)
  if status == .running {
    return .toolCall(
      tool: "image_generation",
      argsText: effectivePrompt ?? "Generating image",
      itemId: itemId,
      parentItemId: nil,
      turnId: turnId
    )
  }

  var lines: [String] = []
  if let savedPath = workNonEmptyImageField(savedPath) {
    lines.append(savedPath)
  }
  if let result = workCompactImageResult(result), !lines.contains(result) {
    lines.append(result)
  }
  if let omittedDetail = workOmittedImageDetail(
    originalBytes: resultOriginalBytes,
    omittedBytes: resultOmittedBytes
  ) {
    lines.append(omittedDetail)
  }
  if let effectivePrompt {
    lines.append("Prompt: \(effectivePrompt)")
  }
  if lines.isEmpty {
    lines.append(status == .failed ? "Image generation failed" : "Image generated")
  }
  return .toolResult(
    tool: "image_generation",
    resultText: lines.joined(separator: "\n"),
    itemId: itemId,
    parentItemId: nil,
    turnId: turnId,
    status: status,
    sources: nil,
    sourceRefsOmittedForMobile: nil
  )
}

func workCodexImageViewEvent(
  itemId: String,
  turnId: String?,
  path: String?,
  url: String?,
  title: String?,
  urlOriginalBytes: Int? = nil,
  urlOmittedBytes: Int? = nil,
  status rawStatus: String
) -> WorkChatEvent {
  let status = toolStatus(from: rawStatus)
  var fields = [
    workNonEmptyImageField(title),
    workCompactImageReference(path),
    workCompactImageReference(url),
  ].compactMap { $0 }
  if let omittedDetail = workOmittedImageDetail(
    originalBytes: urlOriginalBytes,
    omittedBytes: urlOmittedBytes
  ) {
    fields.append(omittedDetail)
  }
  let detail = fields.isEmpty ? "Image" : fields.joined(separator: "\n")
  if status == .running {
    return .toolCall(
      tool: "image_view",
      argsText: detail,
      itemId: itemId,
      parentItemId: nil,
      turnId: turnId
    )
  }
  return .toolResult(
    tool: "image_view",
    resultText: detail,
    itemId: itemId,
    parentItemId: nil,
    turnId: turnId,
    status: status,
    sources: nil,
    sourceRefsOmittedForMobile: nil
  )
}

private final class WorkANSIAttributedStringCacheBox: NSObject {
  let value: AttributedString

  init(_ value: AttributedString) {
    self.value = value
  }
}

private let workANSIAttributedStringCache: NSCache<NSString, WorkANSIAttributedStringCacheBox> = {
  let cache = NSCache<NSString, WorkANSIAttributedStringCacheBox>()
  cache.countLimit = 128
  return cache
}()


func makeWorkChatEvent(from event: AgentChatEvent) -> WorkChatEvent {
  switch event {
  case .userMessage(let text, let attachments, let turnId, let steerId, let deliveryState, let processed):
    return .userMessage(
      text: text,
      attachments: attachments,
      turnId: turnId,
      steerId: steerId,
      deliveryState: deliveryState,
      processed: processed
    )
  case .userMessageResolution(let steerId, let action, let state, let resolvedAt, let replacementMessageId, let turnId):
    return .userMessageResolution(
      steerId: steerId,
      action: action,
      state: state,
      resolvedAt: resolvedAt,
      replacementMessageId: replacementMessageId,
      turnId: turnId
    )
  case .userMessageReaction(let targetKey, let emoji, let turnId):
    return .userMessageReaction(targetKey: targetKey, emoji: emoji, turnId: turnId)
  case .ctoLearned(let learnId, let changes, let turnId):
    return .ctoLearned(learnId: learnId, changes: changes, turnId: turnId)
  case .assistantMessageReaction(let targetKey, let emoji, let removed, let part):
    return .assistantMessageReaction(targetKey: targetKey, emoji: emoji, removed: removed, part: part)
  case .text(let text, let messageId, let turnId, let itemId, _, _):
    return .assistantText(
      text: text,
      turnId: turnId,
      itemId: workAssistantMessageStableId(messageId: messageId, itemId: itemId)
    )
  case .toolCall(let tool, let args, let itemId, let logicalItemId, let parentItemId, let turnId):
    return .toolCall(
      tool: tool,
      argsText: prettyPrintedRemoteJSONValue(args),
      itemId: workStableTimelineItemId(itemId: itemId, logicalItemId: logicalItemId),
      parentItemId: parentItemId,
      turnId: turnId
    )
  case .toolResult(let tool, let result, let itemId, let logicalItemId, let parentItemId, let turnId, let status, let sources, let sourceRefsOmittedForMobile):
    return .toolResult(
      tool: tool,
      resultText: prettyPrintedRemoteJSONValue(result),
      itemId: workStableTimelineItemId(itemId: itemId, logicalItemId: logicalItemId),
      parentItemId: parentItemId,
      turnId: turnId,
      status: toolStatus(from: status ?? "running"),
      sources: sources,
      sourceRefsOmittedForMobile: sourceRefsOmittedForMobile
    )
  case .sources(let refs, _, let turnId, let omittedForMobile):
    return .sources(refs: refs, turnId: turnId, omittedForMobile: omittedForMobile)
  case .activity(let activity, let detail, let turnId):
    return .activity(kind: activity.rawValue, detail: detail, turnId: turnId)
  // Labeled bindings on purpose: AgentChatEvent.plan orders (steps, turnId,
  // explanation) while WorkChatEvent.plan orders (steps, explanation, turnId).
  // A positional match here silently swaps turnId/explanation — the turn id
  // renders as the plan body and per-delta cards stop merging.
  case .plan(steps: let steps, turnId: let turnId, explanation: let explanation, state: let state, streamingText: let streamingText):
    let mapped = steps.map {
      WorkPlanStep(text: $0.text, status: $0.status, priority: $0.priority, cancelled: $0.cancelled ?? false)
    }
    let proposalText = streamingText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if steps.isEmpty && (!proposalText.isEmpty || state == "delta" || state == "complete") {
      return .planProposal(text: proposalText.isEmpty ? (explanation ?? "") : proposalText, turnId: turnId)
    }
    return .plan(steps: mapped, explanation: explanation, turnId: turnId)
  case .subagentStarted(let taskId, let agentId, let agentType, _, let parentAgentId, let parentToolUseId, let description, let background, let label, let model, let reasoningEffort, let turnId):
    return .subagentStarted(
      taskId: taskId,
      agentId: agentId,
      agentType: agentType,
      parentToolUseId: parentToolUseId ?? parentAgentId,
      description: description,
      background: background ?? false,
      label: label,
      model: model,
      reasoningEffort: reasoningEffort,
      turnId: turnId
    )
  case .subagentProgress(let taskId, let agentId, let agentType, let parentAgentId, let parentToolUseId, let description, let summary, _, let lastToolName, let label, let model, let reasoningEffort, let turnId):
    return .subagentProgress(
      taskId: taskId,
      agentId: agentId,
      agentType: agentType,
      parentToolUseId: parentToolUseId ?? parentAgentId,
      description: description,
      summary: summary,
      toolName: lastToolName,
      label: label,
      model: model,
      reasoningEffort: reasoningEffort,
      turnId: turnId
    )
  case .subagentResult(let taskId, let agentId, let agentType, let parentAgentId, let parentToolUseId, let status, let summary, _, let label, let model, let reasoningEffort, let turnId, _, _):
    return .subagentResult(
      taskId: taskId,
      agentId: agentId,
      agentType: agentType,
      parentToolUseId: parentToolUseId ?? parentAgentId,
      status: status.rawValue,
      summary: summary,
      label: label,
      model: model,
      reasoningEffort: reasoningEffort,
      turnId: turnId
    )
  case .scheduledWorkUpdate(let id, let kind, let status, let origin, let title, let summary, let prompt, let reason, let cron, let nextRunAt, let lastRunAt, let firedAt, let late, let recurring, let durable, let sourceToolUseId, let sourceTaskId, let turnId, let error):
    return .scheduledWorkUpdate(
      id: id,
      kind: kind,
      status: status,
      origin: origin,
      title: title,
      summary: summary,
      prompt: prompt,
      reason: reason,
      cron: cron,
      nextRunAt: nextRunAt,
      lastRunAt: lastRunAt,
      firedAt: firedAt,
      late: late,
      recurring: recurring,
      durable: durable,
      sourceToolUseId: sourceToolUseId,
      sourceTaskId: sourceTaskId,
      turnId: turnId,
      error: error
    )
  case .transcriptRetraction(let messageIds, let reason, let replacementMessageId, let turnId):
    return .transcriptRetraction(
      messageIds: messageIds,
      reason: reason,
      replacementMessageId: replacementMessageId,
      turnId: turnId
    )
  case .structuredQuestion(let question, let options, let itemId, let turnId):
    let mapped = (options ?? []).map { opt in
      WorkPendingQuestionOption(
        label: opt.label,
        value: opt.value.isEmpty ? opt.label : opt.value,
        description: opt.description,
        recommended: opt.recommended ?? false,
        preview: opt.preview,
        previewFormat: opt.previewFormat
      )
    }
    return .structuredQuestion(question: question, options: mapped, itemId: itemId, turnId: turnId)
  case .approvalRequest(let itemId, _, _, let description, let turnId, let detail):
    return .approvalRequest(description: description, detail: prettyPrintedRemoteJSONValue(detail), itemId: itemId, turnId: turnId)
  case .pendingInputResolved(let itemId, let resolution, let turnId):
    return .pendingInputResolved(itemId: itemId, resolution: resolution, turnId: turnId)
  case .todoUpdate(let items, let turnId):
    return .taskListUpdate(items: items, turnId: turnId)
  // TODO(subagent-spawn-link): host emits `status: "subagent_spawned"` notices
  // (noticeKind "info") carrying `detail.spawnedSession { sessionId, laneId?, title? }`
  // for CLI/spawnAgent child chats. Desktop renders a tappable "Subagent spawned"
  // chip deep-linking to the child session (see AgentChatMessageList.tsx
  // "subagent_spawned" branch). iOS deliberately falls back to the generic
  // system-notice row for now (message + pretty-printed detail JSON) — a real
  // link row needs cross-session navigation plumbing (resolve child in roster,
  // thread selection up from the transcript), which is out of scope here.
  case .systemNotice(let noticeKind, let message, let detail, let turnId, let steerId):
    return .systemNotice(kind: noticeKind.rawValue, message: message, detail: prettyPrintedRemoteJSONValue(detail), turnId: turnId, steerId: steerId)
  case .error(let message, let detail, let turnId, _, let errorInfo):
    let presented = workPresentedChatFailure(message: message, detail: detail, errorInfo: errorInfo)
    return .error(
      message: presented.body,
      detail: presented.technicalDetail,
      category: presented.category,
      turnId: turnId,
      title: presented.title,
      nextAction: presented.nextAction
    )
  case .done(let turnId, let status, let model, let modelId, let usage, let costUsd, let terminalReason):
    var parts = [status.rawValue.replacingOccurrences(of: "_", with: " ").capitalized]
    if let model, !model.isEmpty {
      parts.append(model)
    }
    if let usage {
      var usageObject: [String: RemoteJSONValue] = [
        "inputTokens": .null,
        "outputTokens": .null,
        "cacheReadTokens": .null,
        "cacheCreationTokens": .null,
        "reasoningTokens": .null,
        "contextWindow": .null,
      ]
      if let inputTokens = usage.inputTokens { usageObject["inputTokens"] = .number(Double(inputTokens)) }
      if let outputTokens = usage.outputTokens { usageObject["outputTokens"] = .number(Double(outputTokens)) }
      if let cacheReadTokens = usage.cacheReadTokens { usageObject["cacheReadTokens"] = .number(Double(cacheReadTokens)) }
      if let cacheCreationTokens = usage.cacheCreationTokens { usageObject["cacheCreationTokens"] = .number(Double(cacheCreationTokens)) }
      if let reasoningTokens = usage.reasoningTokens { usageObject["reasoningTokens"] = .number(Double(reasoningTokens)) }
      if let contextWindow = usage.contextWindow { usageObject["contextWindow"] = .number(Double(contextWindow)) }
      parts.append(prettyPrintedRemoteJSONValue(.object(usageObject)))
    }
    if let costUsd {
      parts.append(String(format: "$%.4f", costUsd))
    }
    return .done(
      status: status.rawValue,
      summary: parts.joined(separator: "\n"),
      usage: makeWorkUsageSummary(
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
        cacheReadTokens: usage?.cacheReadTokens,
        cacheCreationTokens: usage?.cacheCreationTokens,
        reasoningTokens: usage?.reasoningTokens,
        contextWindow: usage?.contextWindow,
        contextTokens: usage?.contextTokens,
        costUsd: costUsd
      ),
      turnId: turnId,
      model: model,
      modelId: modelId,
      terminalReason: terminalReason
    )
  case .tokens(let turnId, let itemId, let inputTokens, let outputTokens, let cacheReadTokens, let cacheWriteTokens, let contextWindow):
    return .tokens(
      usage: makeWorkUsageSummary(
        inputTokens: inputTokens,
        outputTokens: outputTokens,
        cacheReadTokens: cacheReadTokens,
        cacheCreationTokens: cacheWriteTokens,
        reasoningTokens: nil,
        totalTokens: nil,
        contextWindow: contextWindow,
        costUsd: nil
      ) ?? WorkUsageSummary(
        turnCount: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        contextWindow: contextWindow,
        costUsd: 0
      ),
      turnId: turnId,
      itemId: itemId
    )
  case .codexTokenUsage(let usage, let turnId):
    let last = usage.last
    let total = usage.total
    let hasContextOccupancy = last?.inputTokens != nil
    return .tokens(
      usage: makeWorkUsageSummary(
        inputTokens: last?.inputTokens,
        outputTokens: last?.outputTokens ?? total?.outputTokens,
        cacheReadTokens: last?.cacheReadTokens ?? total?.cacheReadTokens,
        cacheCreationTokens: last?.cacheWriteTokens ?? total?.cacheWriteTokens,
        reasoningTokens: last?.reasoningTokens ?? total?.reasoningTokens,
        totalTokens: total?.totalTokens ?? last?.totalTokens,
        contextWindow: usage.modelContextWindow,
        costUsd: nil,
        isContextSnapshot: hasContextOccupancy,
        compactAtTokens: usage.compactAtTokens,
        compactAtSource: usage.compactAtSource
      ) ?? WorkUsageSummary(
        turnCount: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: total?.totalTokens ?? last?.totalTokens ?? 0,
        contextWindow: usage.modelContextWindow,
        costUsd: 0,
        isContextSnapshot: hasContextOccupancy
      ),
      turnId: turnId ?? usage.turnId ?? "",
      itemId: nil
    )
  case .contextUsage(let usage, let turnId, _, let state, let sampleId):
    return .tokens(
      usage: WorkUsageSummary(
        compactAtTokens: usage.compactAtTokens,
        compactAtSource: usage.compactAtSource,
        turnCount: 1,
        inputTokens: usage.totalTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: usage.totalTokens,
        contextWindow: usage.maxTokens,
        costUsd: 0,
        isContextSnapshot: true,
        contextState: state.flatMap(WorkContextUsageState.init(rawValue:)) ?? .measured,
        contextSampleId: sampleId
      ),
      turnId: turnId ?? "",
      itemId: nil
    )
  case .conversationReset:
    return .systemNotice(
      kind: "conversation_reset",
      message: "New conversation",
      detail: nil,
      turnId: nil,
      steerId: nil
    )
  case .queueReordered(let steerIds):
    return .queueReordered(steerIds: steerIds)
  case .interruptReceipt(let stillQueuedUuids, let cancelledUuids):
    let stillQueuedCount = stillQueuedUuids.count
    let cancelledCount = cancelledUuids?.count ?? 0
    let message: String
    if stillQueuedCount > 0 {
      message = "Stopped — \(stillQueuedCount) queued will still run"
    } else if cancelledCount > 0 {
      message = "Stopped — \(cancelledCount) queued cancelled"
    } else {
      message = "Stopped"
    }
    return .systemNotice(
      kind: "interrupt_receipt",
      message: message,
      detail: nil,
      turnId: nil,
      steerId: nil
    )
  case .commandLifecycle(_, let status, let preview, let steerId, let turnId):
    guard status == "cancelled" || status == "discarded" else {
      return .unknown(type: "command_lifecycle")
    }
    let verb = status == "discarded" ? "discarded" : "cancelled"
    return .systemNotice(
      kind: "command_lifecycle",
      message: preview.map { "Queued message \(verb): \($0)" } ?? "Queued message \(verb)",
      detail: nil,
      turnId: turnId,
      steerId: steerId
    )
  case .claudeGoalUpdated(let goal, let turnId):
    return .claudeGoalUpdated(goal: goal, turnId: turnId)
  case .claudeGoalCleared(let turnId):
    return .claudeGoalCleared(turnId: turnId)
  case .goalUpdated(let goal, let turnId):
    return .chatGoalUpdated(goal: goal, turnId: turnId)
  case .goalCleared(let turnId):
    return .chatGoalCleared(turnId: turnId)
  case .promptSuggestion(let suggestion, let turnId):
    return .promptSuggestion(text: suggestion, turnId: turnId)
  case .contextCompact(
    let trigger,
    let preTokens,
    let postTokens,
    let durationMs,
    let provider,
    let sessionCompactionCount,
    let compactionId,
    let state,
    let turnId
  ):
    let isInProgress = state == .started
    let summary = workContextCompactSummary(
      trigger: trigger.rawValue,
      preTokens: preTokens,
      postTokens: postTokens,
      durationMs: durationMs,
      provider: provider,
      sessionCompactionCount: sessionCompactionCount,
      state: state?.rawValue
    )
    return .contextCompact(
      summary: summary,
      isInProgress: isInProgress,
      postTokens: postTokens,
      turnId: turnId,
      compactionId: compactionId ?? turnId
    )
  case .codexContextCompaction(let state, let trigger, let turnId, let compactionId):
    let summary = workContextCompactSummary(trigger: trigger.rawValue, state: state.rawValue)
    return .contextCompact(
      summary: summary,
      isInProgress: state == .started,
      postTokens: nil,
      turnId: turnId,
      compactionId: compactionId ?? turnId
    )
  case .autoApprovalReview(_, let reviewStatus, let action, let review, let turnId, let detail):
    return .autoApprovalReview(
      review: WorkAutoApprovalReview(
        started: reviewStatus == .started,
        verdict: detail?.verdict,
        riskLevel: detail?.riskLevel,
        action: action?.trimmingCharacters(in: .whitespacesAndNewlines),
        rationale: review?.trimmingCharacters(in: .whitespacesAndNewlines),
        reviewId: detail?.reviewId,
        overridable: detail?.overridable == true
      ),
      turnId: turnId
    )
  case .webSearch(let query, let action, let actions, let results, _, let itemId, let logicalItemId, let turnId, let status):
    return .webSearch(query: query, action: action, actions: actions, results: results, status: toolStatus(from: status), itemId: workStableTimelineItemId(itemId: itemId, logicalItemId: logicalItemId), turnId: turnId)
  case .codexImageGeneration(let itemId, let turnId, let prompt, let revisedPrompt, let result, let savedPath, let resultOriginalBytes, let resultOmittedBytes, let status):
    return workCodexImageGenerationEvent(
      itemId: itemId,
      turnId: turnId,
      prompt: prompt,
      revisedPrompt: revisedPrompt,
      result: result,
      savedPath: savedPath,
      resultOriginalBytes: resultOriginalBytes,
      resultOmittedBytes: resultOmittedBytes,
      status: status
    )
  case .codexImageView(let itemId, let turnId, let path, let url, let title, let urlOriginalBytes, let urlOmittedBytes, let status):
    return workCodexImageViewEvent(
      itemId: itemId,
      turnId: turnId,
      path: path,
      url: url,
      title: title,
      urlOriginalBytes: urlOriginalBytes,
      urlOmittedBytes: urlOmittedBytes,
      status: status
    )
  case .codexSafetyBuffering(let state, let turnId):
    let detail = state.fasterModel.map { "Buffering, \($0) ready" } ?? "Buffering"
    return .codexState(title: "Safety", message: detail, icon: "shield.checkered", turnId: turnId ?? state.turnId)
  case .codexModerationMetadata:
    // Routine per-check rows are intentionally absent from the main timeline.
    // New hosts publish a privacy-safe aggregate `turn_diagnostics` event.
    return .unknown(type: "codex_moderation_metadata")
  case .turnDiagnostics(let turnId, let moderationChecks, let optionalIntegrationFailures):
    return .turnDiagnostics(
      moderationChecks: max(0, moderationChecks ?? 0),
      optionalIntegrationFailures: optionalIntegrationFailures ?? [],
      turnId: turnId
    )
  case .codexSleep(_, let turnId, let durationMs, _):
    let duration = durationMs.map { $0 < 1000 ? "\($0)ms" : "\(($0 + 500) / 1000)s" }
    return .codexState(title: "Wait", message: duration.map { "Sleeping \($0)" } ?? "Sleeping", icon: "hourglass", turnId: turnId)
  case .codexThreadDeleted(_, let turnId):
    return .codexState(title: "Thread", message: "Deleted upstream. Next message starts fresh.", icon: "exclamationmark.triangle", turnId: turnId)
  case .codexTurnStalled(
    let turnId,
    _,
    let reason,
    let message,
    let recoveryOptions,
    let sourceSessionId,
    let detectedAt,
    let turnStartedAt,
    let lastProgressAt,
    let automaticRecoveryAttempted
  ):
    return .codexTurnStalled(
      message: message,
      recoveryOptions: recoveryOptions ?? [],
      turnId: turnId,
      sourceSessionId: sourceSessionId,
      context: WorkCodexStallContext(
        reason: reason,
        detectedAt: detectedAt,
        turnStartedAt: turnStartedAt,
        lastProgressAt: lastProgressAt,
        automaticRecoveryAttempted: automaticRecoveryAttempted ?? false
      )
    )
  case .turnHealth(
    let provider,
    let turnId,
    _,
    let reason,
    let message,
    let turnStartedAt,
    let lastProgressAt,
    let detectedAt,
    let recoveryCount,
    let supportedActions,
    let automaticRecoveryAttempted,
    let sourceSessionId
  ):
    return .codexTurnStalled(
      message: message,
      recoveryOptions: supportedActions.compactMap(workLegacyRecoveryAction),
      turnId: turnId,
      sourceSessionId: sourceSessionId,
      context: WorkCodexStallContext(
        reason: reason,
        detectedAt: detectedAt,
        turnStartedAt: turnStartedAt,
        lastProgressAt: lastProgressAt,
        automaticRecoveryAttempted: automaticRecoveryAttempted,
        provider: provider,
        recoveryCount: recoveryCount,
        providerNeutral: true
      )
    )
  case .codexTurnRecovery(let turnId, let action, let state, let message, let automatic, let at):
    return .codexTurnRecovery(
      message: message,
      receipt: WorkCodexRecoveryReceipt(
        action: action,
        state: state,
        automatic: automatic,
        at: at
      ),
      turnId: turnId
    )
  case .turnRecovery(let provider, let turnId, let action, let state, let message, let automatic, let at, let recoveryCount):
    return .codexTurnRecovery(
      message: message,
      receipt: WorkCodexRecoveryReceipt(
        action: action,
        state: state,
        automatic: automatic,
        at: at,
        provider: provider,
        recoveryCount: recoveryCount,
        providerNeutral: true
      ),
      turnId: turnId
    )
  case .planText(let text, let turnId, _):
    return .planText(text: text, turnId: turnId)
  case .toolUseSummary(let summary, _, let turnId):
    return .toolUseSummary(text: summary, turnId: turnId)
  case .status(let turnStatus, let turnId, let message):
    return .status(turnStatus: turnStatus.rawValue, message: message, turnId: turnId)
  case .reasoning(let text, let turnId, let itemId, let summaryIndex):
    return .reasoning(text: text, turnId: turnId, itemId: itemId, summaryIndex: summaryIndex)
  case .completionReport(let report, let turnId):
    return .completionReport(
      summary: report.summary,
      status: report.status,
      artifacts: (report.artifacts ?? []).map { artifact in
        WorkCompletionArtifactModel(type: artifact.type, description: artifact.description, reference: artifact.reference)
      },
      blockerDescription: report.blockerDescription,
      turnId: turnId
    )
  case .command(let command, let cwd, let output, let itemId, let logicalItemId, let turnId, let exitCode, let durationMs, let status):
    return .command(
      command: command,
      cwd: cwd,
      output: output,
      status: toolStatus(from: status),
      itemId: workStableTimelineItemId(itemId: itemId, logicalItemId: logicalItemId),
      exitCode: exitCode,
      durationMs: durationMs,
      turnId: turnId
    )
  case .fileChange(let path, let diff, let kind, let itemId, _, let turnId, let status):
    // File-change events deliberately keep the raw `itemId`: the desktop
    // emitter produces one event per file with a shared `logicalItemId` but
    // distinct raw IDs (see agentChatService `patch` handling). Collapsing to
    // `logicalItemId` would overwrite earlier paths in `buildWorkFileChangeCards`.
    return .fileChange(path: path, diff: diff, kind: kind.rawValue, status: toolStatus(from: status ?? "running"), itemId: itemId, turnId: turnId)
  case .adeCard(let card):
    // `timestamp` is stamped later by `buildWorkAdeCards` from the envelope —
    // this decoder has no envelope context.
    return .adeCard(card)
  case .modelHandoff(let fromProvider, let toProvider, _, _, let turnId):
    // Rides the notice channel, but with its own kind and the provider pair in
    // `detail` so `buildWorkEventCards` can paint the desktop-style
    // logo → logo divider. The message stays the VoiceOver label.
    return .systemNotice(
      kind: AgentChatNoticeKind.modelHandoff.rawValue,
      message: workModelHandoffNoticeMessage(fromProvider: fromProvider, toProvider: toProvider),
      detail: workModelHandoffNoticeDetail(fromProvider: fromProvider, toProvider: toProvider),
      turnId: turnId,
      steerId: nil
    )
  case .stepBoundary:
    return .unknown(type: "step_boundary")
  case .delegationState:
    return .unknown(type: "delegation_state")
  case .unknown(let type):
    return .unknown(type: type)
  }
}

/// Normalize a decoded `ade_card` wire payload into the render model.
///
/// Deliberately total: anything missing or unrecognized is filled with a safe
/// default rather than rejected, because a card that cannot be understood must
/// still show its fallback text. `cardId` is the one field with real
/// consequences — without it a card cannot merge, so an id-less payload gets a
/// content-derived one and simply renders once.
func makeWorkAdeCardModel(from payload: AgentChatAdeCardPayload) -> WorkAdeCardModel {
  let variant = payload.variant?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let title = payload.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let subtitle = payload.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines)
  let isTerminal = payload.state?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "terminal"

  let metrics: [WorkAdeCardMetric] = (payload.metrics ?? []).compactMap { metric in
    let label = metric.label ?? ""
    let value = metric.value ?? ""
    guard !label.isEmpty || !value.isEmpty else { return nil }
    return WorkAdeCardMetric(label: label, value: value, tone: workAdeCardTone(from: metric.tone))
  }

  let rows: [WorkAdeCardRow] = (payload.rows ?? []).compactMap { row in
    guard let text = row.text, !text.isEmpty else { return nil }
    return WorkAdeCardRow(
      icon: row.icon.flatMap { WorkAdeCardIcon(rawValue: $0.lowercased()) },
      text: text,
      detail: row.detail,
      tone: workAdeCardTone(from: row.tone),
      key: workAdeCardRowKey(row.key)
    )
  }

  let progress: WorkAdeCardProgress? = payload.progress.flatMap { raw in
    let value = WorkAdeCardProgress(
      passed: raw.passed ?? 0,
      failed: raw.failed ?? 0,
      running: raw.running ?? 0,
      queued: raw.queued ?? 0
    )
    return value.total > 0 ? value : nil
  }

  let actions: [WorkAdeCardAction] = (payload.actions ?? []).compactMap { action in
    guard let label = action.label, !label.isEmpty else { return nil }
    return WorkAdeCardAction(
      id: action.id ?? label,
      label: label,
      isPrimary: action.kind?.lowercased() == "primary"
    )
  }

  let fallbackText = workAdeCardFallbackText(
    provided: payload.fallbackText,
    variant: variant,
    title: title,
    subtitle: subtitle,
    metrics: metrics,
    rowCount: rows.count,
    isTerminal: isTerminal
  )

  let cardId = payload.cardId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return WorkAdeCardModel(
    id: cardId.isEmpty
      ? "ade-card-\(workStableDigest([variant, title, fallbackText].joined(separator: "|")))"
      : cardId,
    variant: variant,
    isTerminal: isTerminal,
    title: title.isEmpty ? (variant.isEmpty ? "Card" : variant) : title,
    subtitle: subtitle?.isEmpty == true ? nil : subtitle,
    metrics: metrics,
    rows: rows,
    progress: progress,
    navTarget: makeWorkAdeCardNavTarget(from: payload.navTarget),
    actions: actions,
    durationMs: payload.durationMs,
    degradedReason: optionalString(payload.degradedReason),
    isStale: payload.stale,
    rowsTruncated: payload.rowsTruncated.map { max(0, $0) },
    fallbackText: fallbackText,
    turnId: payload.turnId
  )
}

private func makeWorkAdeCardNavTarget(from target: AgentChatAdeCardNavTarget?) -> WorkAdeCardNavTarget? {
  guard let target else { return nil }
  let laneId = target.laneId
  switch target.kind?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "work", "chat":
    guard let sessionId = target.sessionId, !sessionId.isEmpty else { return nil }
    return .session(sessionId: sessionId, laneId: laneId)
  case "file":
    guard let path = target.path, !path.isEmpty else { return nil }
    return .file(path: path, line: target.line, laneId: laneId)
  case "commit":
    guard let sha = target.sha, !sha.isEmpty else { return nil }
    return .commit(sha: sha, laneId: laneId)
  case "artifact":
    guard let artifactId = target.artifactId, !artifactId.isEmpty else { return nil }
    return .artifact(artifactId: artifactId)
  case "lane":
    guard let laneId, !laneId.isEmpty else { return nil }
    return .lane(laneId: laneId)
  case "pr":
    guard let owner = target.repoOwner, !owner.isEmpty,
          let repo = target.repoName, !repo.isEmpty,
          let number = target.prNumber
    else {
      return nil
    }
    let detailTab: PrDetailTab?
    switch target.detailTab?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "overview", "activity": detailTab = .overview
    case "files": detailTab = .files
    case "checks": detailTab = .checks
    default: detailTab = nil
    }
    return .pr(
      repoOwner: owner,
      repoName: repo,
      prNumber: number,
      detailTab: detailTab
    )
  case "branch":
    guard let owner = target.repoOwner, !owner.isEmpty,
          let repo = target.repoName, !repo.isEmpty,
          let branch = target.branch, !branch.isEmpty
    else {
      return nil
    }
    return .branch(repoOwner: owner, repoName: repo, branch: branch, prNumber: target.prNumber)
  case "linear-issue":
    guard let identifier = target.issueIdentifier, !identifier.isEmpty else { return nil }
    return .linearIssue(issueIdentifier: identifier, branch: target.branch)
  default:
    // `route` / `files-external` and anything a newer host invents have no URL
    // form: the card keeps its fallback text, just without a link.
    return nil
  }
}

func workLegacyRecoveryAction(_ action: String) -> String? {
  switch action {
  case "wait": return "wait"
  case "nudge": return "steer"
  case "retry_same_runtime": return "interrupt_retry_same_thread"
  case "restart_resume": return "restart_resume_thread"
  default: return nil
  }
}

private func workStructuredErrorCategory(from errorInfo: RemoteJSONValue?) -> String? {
  guard case .object(let fields)? = errorInfo,
        case .string(let rawCategory)? = fields["category"]
  else { return nil }

  let category = rawCategory.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  switch category {
  case "auth", "rate_limit", "network", "permission", "general", "busy", "unknown", "configuration":
    return category
  default:
    return nil
  }
}

/// Body text for a chat failure that arrived with nothing to say, when not even
/// the provider is known. Mirrors the desktop fallback in
/// `shared/chatErrorPresentation.ts`, which stopped naming Cursor once
/// provider-agnostic call sites began reaching it — a Droid failure must not
/// tell the user Cursor stopped the turn.
let workUnfinishedTurnFallbackBody = "This turn stopped before it could finish."

/// The same sentence once the host told us which provider failed.
func workUnfinishedTurnBody(provider: String?) -> String {
  guard let provider = provider?.trimmingCharacters(in: .whitespacesAndNewlines),
        !provider.isEmpty else {
    return workUnfinishedTurnFallbackBody
  }
  return "\(provider) stopped this turn before it could finish."
}

/// The agent an error says is signed out: `errorInfo.agentCli` with category
/// `unauthenticated` (the host's classification, the same the desktop reads).
func workSignedOutAgent(_ errorInfo: RemoteJSONValue?) -> String? {
  guard case .object(let fields)? = errorInfo,
        case .object(let cli)? = fields["agentCli"],
        case .string(let category)? = cli["category"], category == "unauthenticated",
        case .string(let agent)? = cli["agent"] else { return nil }
  let trimmed = agent.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

/// `errorInfo.provider` is the label the host already attaches when it knows
/// which provider failed.
func workErrorInfoProvider(_ errorInfo: RemoteJSONValue?) -> String? {
  guard case .object(let fields)? = errorInfo,
        case .string(let provider)? = fields["provider"] else { return nil }
  let trimmed = provider.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

struct WorkPresentedChatFailure {
  var title: String
  var body: String
  var category: String
  var nextAction: String
  var technicalDetail: String?
}

/// Shown when neither the host presentation nor the category derivation has a
/// more specific recovery step.
private let workFailureDefaultNextAction = "Retry, or switch model."

/// The technical fold never repeats the body, and never renders blank.
private func workFailureTechnicalDetail(_ detail: String?, body: String) -> String? {
  guard let trimmed = detail?.trimmingCharacters(in: .whitespacesAndNewlines),
        !trimmed.isEmpty,
        trimmed != body else { return nil }
  return trimmed
}

func workPresentedChatFailure(
  message: String,
  detail: String?,
  errorInfo: RemoteJSONValue?
) -> WorkPresentedChatFailure {
  let category = workStructuredErrorCategory(from: errorInfo)
    ?? workErrorCategory(message: message, detail: detail)
  if case .object(let fields)? = errorInfo,
     case .object(let presentation)? = fields["presentation"],
     case .string(let title)? = presentation["title"],
     case .string(let body)? = presentation["body"] {
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedBody = body.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedTitle.isEmpty, !trimmedBody.isEmpty {
      var next: String?
      if case .string(let action)? = presentation["nextAction"] {
        let trimmedAction = action.trimmingCharacters(in: .whitespacesAndNewlines)
        next = trimmedAction.isEmpty ? nil : trimmedAction
      }
      let technical: String?
      if case .string(let detailText)? = presentation["technicalDetail"] {
        technical = detailText
      } else {
        technical = detail
      }
      return WorkPresentedChatFailure(
        title: trimmedTitle,
        body: trimmedBody,
        category: category,
        nextAction: next ?? workFailureDefaultNextAction,
        technicalDetail: workFailureTechnicalDetail(technical, body: trimmedBody)
      )
    }
  }
  let style = errorPresentation(for: category)
  let body = message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    ? workUnfinishedTurnBody(provider: workErrorInfoProvider(errorInfo))
    : message
  // An older host sends `errorInfo` with no presentation and no `detail`. Its
  // provider codes stay recoverable in the technical fold — never in the body.
  let legacyDetail: String?
  if let detail, !detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    legacyDetail = detail
  } else {
    legacyDetail = prettyPrintedRemoteJSONValue(errorInfo)
  }
  return WorkPresentedChatFailure(
    title: style.title,
    body: body,
    category: category,
    nextAction: workFailureDefaultNextAction,
    technicalDetail: workFailureTechnicalDetail(legacyDetail, body: body)
  )
}

func ansiAttributedString(_ text: String) -> AttributedString {
  let key = text as NSString
  if let cached = workANSIAttributedStringCache.object(forKey: key) {
    return cached.value
  }

  var attributed = AttributedString("")
  for segment in parseANSISegments(text) {
    var piece = AttributedString(segment.text)
    piece.font = segment.bold ? .system(.footnote, design: .monospaced).bold() : .system(.footnote, design: .monospaced)
    piece.foregroundColor = ansiColor(segment.foreground)
    attributed.append(piece)
  }
  workANSIAttributedStringCache.setObject(WorkANSIAttributedStringCacheBox(attributed), forKey: key)
  return attributed
}

func ansiColor(_ color: WorkANSIColor?) -> Color {
  switch color {
  case .red: return ADEColor.outputRed
  case .green: return ADEColor.syntaxString
  case .yellow: return ADEColor.outputYellow
  case .blue: return ADEColor.syntaxType
  case .magenta: return ADEColor.syntaxKeyword
  case .cyan: return ADEColor.outputCyan
  case .white: return ADEColor.outputWhite
  case .black: return .black
  case .none: return ADEColor.textPrimary
  }
}

func toolStatus(from raw: String) -> WorkToolCardStatus {
  switch raw.lowercased() {
  case "failed", "interrupted", "cancelled": return .failed
  case "completed", "success", "succeeded": return .completed
  default: return .running
  }
}

func icon(for status: WorkToolCardStatus) -> String {
  switch status {
  case .running: return "ellipsis.circle"
  case .completed: return "checkmark.circle.fill"
  case .failed: return "xmark.circle.fill"
  }
}

func color(for status: WorkToolCardStatus) -> Color {
  switch status {
  case .running: return ADEColor.warning
  case .completed: return ADEColor.success
  case .failed: return ADEColor.danger
  }
}

/// Returns `nil` when `value` is empty or whitespace-only. Useful for
/// normalizing the output of `prettyPrintedJSONString` (which returns "" for
/// nil/empty JSON) into an optional that downstream UI checks treat as
/// genuinely absent rather than "present but empty".
func nonEmpty(_ value: String) -> String? {
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : value
}

/// True when `diff` is a compaction wrapper rather than a whole diff.
///
/// Both wordings are matched on purpose, exactly as the desktop's
/// `summarizeDiffStats` does. The notice became user-facing when phones started
/// receiving the same compacted events, so its text changed from "for stored
/// chat history" to "to keep this chat fast" — but transcripts already on disk
/// carry the old wording and must keep being recognized.
func workDiffWasShortened(_ diff: String) -> Bool {
  // Anchored at the start, mirroring desktop: an unanchored search matched a
  // real diff whose own changed lines quoted the notice.
  // "[ADE]" before the rename, "[DAEX]" after.
  guard diff.hasPrefix("[DAEX] Large file diff was shortened")
    || diff.hasPrefix("[ADE] Large file diff was shortened") else { return false }
  return diff.contains("bytes were left out.")
    || diff.contains("bytes omitted from stored chat history.")
}

/// Counts unified-diff `+` / `-` lines, ignoring file-header (`+++ `, `--- `)
/// and hunk-header (`@@`) lines. Mirrors the desktop `summarizeDiffStats` so
/// inline file-row stats stay consistent across platforms.
///
/// A shortened diff reports nothing rather than a wrong number. Its wrapper
/// contains `----- BEGIN FIRST PREVIEW -----` style separators, which start
/// with `-` and were being counted as deletions, and the previews themselves
/// hold only the head and tail of the real diff — so any count derived from
/// them is both inflated by markers and missing the omitted middle, while
/// being presented as an exact `+N / -N`.
func aggregateDiffStats(_ diff: String) -> (additions: Int, deletions: Int) {
  if workDiffWasShortened(diff) { return (0, 0) }
  var additions = 0
  var deletions = 0
  diff.enumerateLines { line, _ in
    if line.isEmpty { return }
    if line.hasPrefix("+++ ") || line.hasPrefix("--- ") || line.hasPrefix("@@") { return }
    if line.hasPrefix("+") { additions += 1 }
    else if line.hasPrefix("-") { deletions += 1 }
  }
  return (additions, deletions)
}

func prettyPrintedJSONString(_ value: Any?) -> String {
  guard let value else { return "" }
  if let string = value as? String {
    return string
  }
  if JSONSerialization.isValidJSONObject(value),
     let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys]),
     let string = String(data: data, encoding: .utf8) {
    return string
  }
  return String(describing: value)
}

func prettyPrintedRemoteJSONValue(_ value: RemoteJSONValue?) -> String {
  guard let value else { return "" }
  let foundationObject = foundationObject(from: value)
  return prettyPrintedJSONString(foundationObject)
}

/// Inverse of `foundationObject(from:)`. Replayed transcript rows arrive as
/// `JSONSerialization` values, so lifting them back into `RemoteJSONValue` lets
/// the replay path reuse the structured readers the live decode path uses
/// instead of parsing the host presentation a second time.
func remoteJSONValue(from value: Any?) -> RemoteJSONValue? {
  guard let value, !(value is NSNull) else { return nil }
  if let string = value as? String {
    return .string(string)
  }
  if let number = value as? NSNumber {
    // `as? Bool` also succeeds for the numbers 0 and 1, so the CoreFoundation
    // type is the only way to tell a real boolean apart from an integer.
    if CFGetTypeID(number as CFTypeRef) == CFBooleanGetTypeID() {
      return .bool(number.boolValue)
    }
    return .number(number.doubleValue)
  }
  if let bool = value as? Bool {
    return .bool(bool)
  }
  if let object = value as? [String: Any] {
    return .object(object.mapValues { remoteJSONValue(from: $0) ?? .null })
  }
  if let array = value as? [Any] {
    return .array(array.map { remoteJSONValue(from: $0) ?? .null })
  }
  return nil
}

func foundationObject(from value: RemoteJSONValue) -> Any {
  switch value {
  case .string(let string):
    return string
  case .number(let number):
    return number
  case .bool(let bool):
    return bool
  case .object(let object):
    return object.mapValues { foundationObject(from: $0) }
  case .array(let array):
    return array.map { foundationObject(from: $0) }
  case .null:
    return NSNull()
  }
}

func stringValue(_ value: Any?) -> String {
  if let string = value as? String {
    return string
  }
  if let number = value as? NSNumber {
    return number.stringValue
  }
  return ""
}

func optionalString(_ value: Any?) -> String? {
  let text = stringValue(value).trimmingCharacters(in: .whitespacesAndNewlines)
  return text.isEmpty ? nil : text
}

/// A card row's wire `key`, trimmed; nil when absent, blank, or not a string.
func workAdeCardRowKey(_ raw: String?) -> String? {
  let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}
