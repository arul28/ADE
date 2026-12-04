import SwiftUI
import UIKit
import AVKit

func workFallbackItemID(
  sessionId: String,
  timestamp: String,
  sequence: Int?,
  type: String,
  seed: String
) -> String {
  "fallback-\(workStableDigest([sessionId, timestamp, String(sequence ?? -1), type, seed].joined(separator: "|")))"
}

/// The untyped twin of `agentChatApprovalDetail` (RemoteModels.swift), for the
/// path that parses persisted transcript JSON instead of decoding it: the
/// envelope's top-level `requestKind` is authoritative over the embedded
/// `detail.request.kind`, mirroring `approvalRequestKind()` in
/// apps/desktop/src/shared/pendingInputAnswers.ts.
///
/// Same three refusals as the typed version — a blank kind, a payload with no
/// `request` object to write into, and any kind the classifiers do not know all
/// leave the detail exactly as it arrived, which means "approval".
func workApprovalRequestDetail(applying requestKind: String?, to detail: Any?) -> Any? {
  guard let trimmed = agentChatRecognizedRequestKind(requestKind),
        var object = detail as? [String: Any],
        var request = object["request"] as? [String: Any] else {
    return detail
  }
  if let embedded = request["kind"] as? String, embedded.lowercased() == trimmed { return detail }
  request["kind"] = trimmed
  object["request"] = request
  return object
}

func optionalWorkInt(_ value: Any?) -> Int? {
  if let value = value as? Int { return value }
  if let value = value as? NSNumber { return value.intValue }
  if let value = value as? String { return Int(value.trimmingCharacters(in: .whitespacesAndNewlines)) }
  return nil
}

private func parseCodexWebSearchActions(from value: Any?) -> [CodexWebSearchAction]? {
  guard let rawActions = value as? [[String: Any]] else { return nil }
  let actions = rawActions.compactMap { action -> CodexWebSearchAction? in
    guard let type = optionalString(action["type"]) else { return nil }
    let queries = (action["queries"] as? [Any])?.compactMap(optionalString)
    return CodexWebSearchAction(
      type: type,
      status: optionalString(action["status"]),
      query: optionalString(action["query"]),
      queries: queries?.isEmpty == true ? nil : queries,
      url: optionalString(action["url"]),
      title: optionalString(action["title"]),
      snippet: optionalString(action["snippet"])
    )
  }
  return actions.isEmpty ? nil : actions
}

private func parseCodexWebSearchResults(from value: Any?) -> [CodexWebSearchResult]? {
  guard let rawResults = value as? [[String: Any]] else { return nil }
  let results = rawResults.compactMap { result -> CodexWebSearchResult? in
    let url = optionalString(result["url"])
    let title = optionalString(result["title"])
    let snippet = optionalString(result["snippet"])
    guard url != nil || title != nil || snippet != nil else { return nil }
    return CodexWebSearchResult(url: url, title: title, snippet: snippet)
  }
  return results.isEmpty ? nil : results
}

// MARK: - ade_card payload parsing

/// Fold an arbitrary tone string onto the four allowed tones. Red-ish values
/// (`danger`, `error`, `failed`, `red`) become `.warning`: failures are amber in
/// ADE chat, never a red error block. Parity with `normalizeAdeCardTone` in
/// `apps/desktop/src/shared/adeCard.ts`.
func workAdeCardTone(from value: Any?) -> WorkAdeCardTone {
  switch (optionalString(value) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "accent":
    return .accent
  case "success", "passed", "pass":
    return .success
  case "warning", "warn", "danger", "error", "failed", "fail", "red":
    return .warning
  default:
    return .neutral
  }
}

private func workAdeCardIcon(from value: Any?) -> WorkAdeCardIcon? {
  guard let raw = optionalString(value)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
    return nil
  }
  return WorkAdeCardIcon(rawValue: raw)
}

private func workAdeCardMetrics(from value: Any?) -> [WorkAdeCardMetric] {
  guard let array = value as? [[String: Any]] else { return [] }
  return array.compactMap { metric in
    let label = stringValue(metric["label"])
    let metricValue = stringValue(metric["value"])
    guard !label.isEmpty || !metricValue.isEmpty else { return nil }
    return WorkAdeCardMetric(
      label: label,
      value: metricValue,
      tone: workAdeCardTone(from: metric["tone"])
    )
  }
}

private func workAdeCardRows(from value: Any?) -> [WorkAdeCardRow] {
  guard let array = value as? [[String: Any]] else { return [] }
  return array.compactMap { row in
    let text = stringValue(row["text"])
    guard !text.isEmpty else { return nil }
    return WorkAdeCardRow(
      icon: workAdeCardIcon(from: row["icon"]),
      text: text,
      detail: optionalString(row["detail"]),
      tone: workAdeCardTone(from: row["tone"]),
      key: workAdeCardRowKey(row["key"] as? String)
    )
  }
}

private func workAdeCardProgress(from value: Any?) -> WorkAdeCardProgress? {
  guard let dict = value as? [String: Any] else { return nil }
  let progress = WorkAdeCardProgress(
    passed: optionalWorkInt(dict["passed"]) ?? 0,
    failed: optionalWorkInt(dict["failed"]) ?? 0,
    running: optionalWorkInt(dict["running"]) ?? 0,
    queued: optionalWorkInt(dict["queued"]) ?? 0
  )
  return progress.total > 0 ? progress : nil
}

private func workAdeCardActions(from value: Any?) -> [WorkAdeCardAction] {
  guard let array = value as? [[String: Any]] else { return [] }
  return array.compactMap { action in
    let label = stringValue(action["label"])
    guard !label.isEmpty else { return nil }
    let id = optionalString(action["id"]) ?? label
    return WorkAdeCardAction(
      id: id,
      label: label,
      isPrimary: optionalString(action["kind"])?.lowercased() == "primary"
    )
  }
}

/// Map the desktop `AppNavigationTarget` onto the subset iOS can address with an
/// `ade://` URL. Kinds with no URL form — and kinds a newer host invents — return
/// nil so the card degrades to fallback text without a link.
private func workAdeCardNavTarget(from value: Any?) -> WorkAdeCardNavTarget? {
  guard let dict = value as? [String: Any] else { return nil }
  let laneId = optionalString(dict["laneId"])
  switch optionalString(dict["kind"])?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "work", "chat":
    guard let sessionId = optionalString(dict["sessionId"]) else { return nil }
    return .session(sessionId: sessionId, laneId: laneId)
  case "file":
    guard let path = optionalString(dict["path"]) else { return nil }
    return .file(path: path, line: optionalWorkInt(dict["line"]), laneId: laneId)
  case "commit":
    guard let sha = optionalString(dict["sha"]) else { return nil }
    return .commit(sha: sha, laneId: laneId)
  case "artifact":
    guard let artifactId = optionalString(dict["artifactId"]) else { return nil }
    return .artifact(artifactId: artifactId)
  case "lane":
    guard let laneId else { return nil }
    return .lane(laneId: laneId)
  case "pr":
    guard let owner = optionalString(dict["repoOwner"]),
          let repo = optionalString(dict["repoName"]),
          let number = optionalWorkInt(dict["prNumber"])
    else {
      return nil
    }
    let detailTab: PrDetailTab?
    switch optionalString(dict["detailTab"])?.lowercased() {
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
    guard let owner = optionalString(dict["repoOwner"]),
          let repo = optionalString(dict["repoName"]),
          let branch = optionalString(dict["branch"])
    else {
      return nil
    }
    return .branch(
      repoOwner: owner,
      repoName: repo,
      branch: branch,
      prNumber: optionalWorkInt(dict["prNumber"])
    )
  case "linear-issue":
    guard let identifier = optionalString(dict["issueIdentifier"]) else { return nil }
    return .linearIssue(issueIdentifier: identifier, branch: optionalString(dict["branch"]))
  default:
    return nil
  }
}

/// `fallbackText` if the emitter supplied one, otherwise a generated
/// description. Parity with `adeCardFallbackText`; guarantees the degradation
/// path can never render a blank row.
func workAdeCardFallbackText(
  provided: String?,
  variant: String,
  title: String,
  subtitle: String?,
  metrics: [WorkAdeCardMetric],
  rowCount: Int,
  isTerminal: Bool
) -> String {
  let trimmed = provided?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  if !trimmed.isEmpty { return trimmed }
  return workAdeCardGeneratedFallback(
    variant: variant.isEmpty ? "Card" : variant,
    title: title,
    subtitle: subtitle?.isEmpty == true ? nil : subtitle,
    metrics: metrics,
    rowCount: rowCount,
    isTerminal: isTerminal
  )
}

/// Generated one-line description, used when an emitter sends a blank
/// `fallbackText`. Parity with `describeAdeCard`.
private func workAdeCardGeneratedFallback(
  variant: String,
  title: String,
  subtitle: String?,
  metrics: [WorkAdeCardMetric],
  rowCount: Int,
  isTerminal: Bool
) -> String {
  let head = [title, subtitle]
    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .joined(separator: " — ")
  let metricParts = metrics
    .map { "\($0.value) \($0.label)".trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
  var parts: [String] = [head.isEmpty ? variant : head]
  parts.append(contentsOf: metricParts)
  if metricParts.isEmpty && rowCount > 0 {
    parts.append("\(rowCount) \(rowCount == 1 ? "item" : "items")")
  }
  if !isTerminal {
    parts.append("in progress")
  }
  return parts.filter { !$0.isEmpty }.joined(separator: " · ")
}

/// Parse an `ade_card` event body. Never fails: a malformed payload still
/// produces a card carrying whatever text could be recovered, because the
/// contract's whole point is that an unrecognized or broken card degrades to
/// fallback text rather than to a blank transcript row.
func workAdeCardModel(
  from eventDict: [String: Any],
  sessionId: String,
  timestamp: String,
  sequence: Int?,
  turnId: String?
) -> WorkAdeCardModel {
  let variant = optionalString(eventDict["variant"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let title = stringValue(eventDict["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
  let subtitle = optionalString(eventDict["subtitle"])?.trimmingCharacters(in: .whitespacesAndNewlines)
  let metrics = workAdeCardMetrics(from: eventDict["metrics"])
  let rows = workAdeCardRows(from: eventDict["rows"])
  let isTerminal = optionalString(eventDict["state"])?.lowercased() == "terminal"
  let fallbackText = workAdeCardFallbackText(
    provided: optionalString(eventDict["fallbackText"]),
    variant: variant,
    title: title,
    subtitle: subtitle,
    metrics: metrics,
    rowCount: rows.count,
    isTerminal: isTerminal
  )
  let cardId = optionalString(eventDict["cardId"])?.trimmingCharacters(in: .whitespacesAndNewlines)
  return WorkAdeCardModel(
    // A payload without a usable `cardId` gets a deterministic per-envelope id:
    // it can't merge with anything, but it still renders exactly once.
    id: (cardId?.isEmpty == false ? cardId : nil) ?? workFallbackItemID(
      sessionId: sessionId,
      timestamp: timestamp,
      sequence: sequence,
      type: "ade_card",
      seed: [turnId ?? "", variant, title, fallbackText].joined(separator: "|")
    ),
    variant: variant,
    isTerminal: isTerminal,
    title: title.isEmpty ? (variant.isEmpty ? "Card" : variant) : title,
    subtitle: subtitle?.isEmpty == true ? nil : subtitle,
    metrics: metrics,
    rows: rows,
    progress: workAdeCardProgress(from: eventDict["progress"]),
    navTarget: workAdeCardNavTarget(from: eventDict["navTarget"]),
    actions: workAdeCardActions(from: eventDict["actions"]),
    durationMs: optionalWorkInt(eventDict["durationMs"]),
    degradedReason: optionalString(eventDict["degradedReason"]),
    isStale: eventDict["stale"] as? Bool,
    rowsTruncated: optionalWorkInt(eventDict["rowsTruncated"]).map { max(0, $0) },
    fallbackText: fallbackText,
    turnId: turnId,
    timestamp: timestamp
  )
}

private func workTranscriptToolName(from eventDict: [String: Any]) -> String {
  let fallback = stringValue(eventDict["tool"])
  guard let mcp = eventDict["mcp"] as? [String: Any] else { return fallback }
  let appContext = mcp["appContext"] as? [String: Any]
  let source = optionalString(appContext?["appName"])
    ?? optionalString(mcp["server"])
  let action = optionalString(mcp["tool"])
  guard let source, let action else { return fallback }
  return "\(source):\(action)"
}

func workContextCompactSummary(
  trigger: String,
  preTokens: Int? = nil,
  postTokens: Int? = nil,
  durationMs: Int? = nil,
  provider: String? = nil,
  sessionCompactionCount: Int? = nil,
  state: String? = nil
) -> String {
  var lines: [String] = []
  if state == "failed" { lines.append("state:failed") }
  if let provider {
    lines.append("provider:\(provider)")
  }
  if let sessionCount = sessionCompactionCount, sessionCount >= 2 {
    lines.append("sessionCount:\(sessionCount)")
  }
  let triggerLabel = trigger.replacingOccurrences(of: "_", with: " ").capitalized
  lines.append(triggerLabel)
  if let pre = preTokens, let post = postTokens {
    lines.append("\(workAbbreviateCount(pre)) → \(workAbbreviateCount(post))")
  } else if let pre = preTokens {
    lines.append("Pre-compact tokens: \(pre)")
  }
  if let durationMs {
    lines.append("duration:\(durationMs)ms")
  }
  return lines.joined(separator: "\n")
}

func workContextCompactSummary(from eventDict: [String: Any]) -> String {
  let header = workContextCompactSummary(
    trigger: stringValue(eventDict["trigger"]),
    preTokens: optionalWorkInt(eventDict["preTokens"]),
    postTokens: optionalWorkInt(eventDict["postTokens"]),
    durationMs: optionalWorkInt(eventDict["durationMs"]),
    provider: optionalString(eventDict["provider"]),
    sessionCompactionCount: optionalWorkInt(eventDict["sessionCompactionCount"]),
    state: optionalString(eventDict["state"])
  )
  // The reader matches each field as a line prefix. A failure message is
  // flattened to one line so it cannot start a fake line, and `summary:` stays
  // last because the provider text after it can run to many lines.
  let trailer: [String?] = [
    optionalString(eventDict["accountLabel"]).map { "account:\($0)" },
    optionalString(eventDict["failReason"]).map { "failReason:\($0)" },
    optionalString(eventDict["failDetail"]).map { "failure:" + $0.components(separatedBy: .newlines).joined(separator: " ") },
    eventDict["fallback"] as? Bool == true ? "fallback:true" : nil,
    optionalString(eventDict["summary"]).map { "summary:\($0)" },
  ]
  return header + trailer.compactMap { $0 }.map { "\n" + $0 }.joined()
}

/// The structured fields of a compaction summary: the text before the
/// provider's own summary, which follows a line-anchored `summary:` header.
/// Field checks read only this part, so provider text cannot spoof them.
func workCompactSummaryHeader(_ summary: String) -> String {
  let lines = summary.components(separatedBy: "\n")
  let end = lines.firstIndex(where: { $0.hasPrefix("summary:") }) ?? lines.count
  return lines[..<end].joined(separator: "\n")
}

func workContextCompactMergeId(from eventDict: [String: Any], turnId: String?) -> String? {
  if let compactionId = optionalString(eventDict["compactionId"]) {
    return compactionId
  }
  return turnId
}

func parseWorkChatTranscript(_ raw: String) -> [WorkChatEnvelope] {
  extractLooseJSONObjects(from: raw)
    .compactMap { chunk -> WorkChatEnvelope? in
      let normalizedChunk = sanitizeLooseJSONControlCharacters(in: chunk)
      guard let data = normalizedChunk.data(using: .utf8),
            let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let sessionId = envelope["sessionId"] as? String,
            let timestamp = envelope["timestamp"] as? String,
            let eventDict = envelope["event"] as? [String: Any],
            let type = eventDict["type"] as? String
      else {
        return nil
      }

      let sequence = envelope["sequence"] as? Int
      let turnId = eventDict["turnId"] as? String
      let itemId = eventDict["itemId"] as? String
      let logicalItemId = eventDict["logicalItemId"] as? String
      let stableToolItemId = workStableTimelineItemId(itemId: itemId, logicalItemId: logicalItemId)
      let parentItemId = eventDict["parentItemId"] as? String
      let subagentTaskType = optionalString(eventDict["taskType"])
        ?? optionalString(eventDict["task_type"])
      let subagentProvider = optionalString(eventDict["provider"])
      let subagentCommand = optionalString(eventDict["command"])
      let subagentSpawnKind = optionalString(eventDict["spawnKind"])
        .map(AgentChatSpawnKind.init(wireValue:))
      let subagentParentAgentId = optionalString(eventDict["parentAgentId"])
      let subagentSpawnDepth = eventDict["spawn_depth"] as? Int
        ?? eventDict["spawnDepth"] as? Int
      let subagentResourceLinks = parseAgentChatResourceLinksFromEvent(eventDict)
      let stopSource = optionalString(eventDict["stopSource"])
      let stopReason = optionalString(eventDict["stopReason"])
      let subagentResumed = eventDict["resumed"] as? Bool
      let subagentReadOnly = eventDict["readOnly"] as? Bool
      // Host-attached HTTP status on a terminal SDK API error (429 = usage
      // limit). The only limit signal the transcript itself carries; never
      // inferred from assistant prose (`.specs/CONTRACT.md`).
      // Both spellings, exactly like the sync decoder's `EventRawFields`: a raw
      // transcript that used the snake-case key would otherwise lose its 429 and
      // render the turn as failed instead of paused on a limit.
      // Each key is coerced on its own: `??` on the raw values would treat an
      // explicit `"apiErrorStatus": null` (an `NSNull`, not a missing key) as
      // present and swallow a real snake-case status sitting beside it.
      let apiErrorStatus = optionalWorkInt(eventDict["apiErrorStatus"])
        ?? optionalWorkInt(eventDict["api_error_status"])
      let event: WorkChatEvent

      switch type {
      case "user_message":
        event = workSpawnCompletionEvent(from: eventDict["metadata"], fallbackTurnId: turnId)
          ?? workBoardMoveEvent(from: eventDict, fallbackTurnId: turnId)
          ?? workPrWatchWakeEvent(
            from: eventDict,
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            turnId: turnId
          )
          ?? .userMessage(
            text: userMessageDisplayText(from: eventDict),
            attachments: parseAgentChatFileRefs(from: eventDict["attachments"]),
            turnId: turnId,
            steerId: optionalString(eventDict["steerId"]),
            deliveryState: optionalString(eventDict["deliveryState"]),
            processed: eventDict["processed"] as? Bool
          )
      case "user_message_resolution":
        event = .userMessageResolution(
          steerId: stringValue(eventDict["steerId"]),
          action: stringValue(eventDict["action"]),
          state: optionalString(eventDict["state"]) ?? "completed",
          resolvedAt: optionalString(eventDict["resolvedAt"]) ?? timestamp,
          replacementMessageId: optionalString(eventDict["replacementMessageId"]),
          turnId: turnId
        )
      case "user_message_reaction":
        // A missing key or an emoji outside the fixed set is dropped: nothing draws.
        if let targetKey = nonEmptyTrimmed(optionalString(eventDict["targetKey"])),
           let emoji = eventDict["emoji"] as? String,
           ctoReactionMeanings[emoji] != nil {
          event = .userMessageReaction(targetKey: targetKey, emoji: emoji, turnId: turnId)
        } else {
          event = .unknown(type: type)
        }
      case "cto_learned":
        // Changes this build can't read are dropped; a row with none draws nothing.
        let changes = ((eventDict["changes"] as? [Any]) ?? []).compactMap { item in
          (item as? [String: Any]).flatMap(CtoLearnedChange.init(json:))
        }
        if let learnId = nonEmptyTrimmed(optionalString(eventDict["learnId"])), !changes.isEmpty {
          event = .ctoLearned(learnId: learnId, changes: changes, turnId: turnId)
        } else {
          event = .unknown(type: type)
        }
      case "assistant_message_reaction":
        // Same rule as the sync decoder: a missing key or an unrecognised non-removal emoji draws nothing.
        if let targetKey = nonEmptyTrimmed(optionalString(eventDict["targetKey"])) {
          let removed = (eventDict["removed"] as? Bool) ?? false
          let rawEmoji = eventDict["emoji"] as? String
          let emoji = removed ? nil : normalizedChatReactionEmoji(rawEmoji)
          let isRemoval = removed || (rawEmoji?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
          if isRemoval || emoji != nil {
            let partDict = eventDict["part"] as? [String: Any]
            let part = partDict.flatMap {
              workNormalizedChatReactionPart(id: optionalString($0["id"]), quote: optionalString($0["quote"]))
            }
            event = .assistantMessageReaction(targetKey: targetKey, emoji: emoji, removed: isRemoval, part: part)
          } else {
            event = .unknown(type: type)
          }
        } else {
          event = .unknown(type: type)
        }
      case "text":
        event = .assistantText(
          text: stringValue(eventDict["text"]),
          turnId: turnId,
          itemId: workAssistantMessageStableId(
            messageId: optionalString(eventDict["messageId"]),
            itemId: optionalString(eventDict["itemId"])
          )
        )
      case "tool_call":
        event = .toolCall(
          tool: workTranscriptToolName(from: eventDict),
          argsText: prettyPrintedJSONString(eventDict["args"]),
          itemId: stableToolItemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "tool_call",
              turnId ?? "",
              parentItemId ?? "",
              stringValue(eventDict["tool"]),
              prettyPrintedJSONString(eventDict["args"]),
            ].joined(separator: "|")
          ),
          parentItemId: parentItemId,
          turnId: turnId
        )
      case "tool_result":
        event = .toolResult(
          tool: workTranscriptToolName(from: eventDict),
          resultText: prettyPrintedJSONString(eventDict["result"]),
          itemId: stableToolItemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "tool_result",
              turnId ?? "",
              parentItemId ?? "",
              stringValue(eventDict["tool"]),
              stringValue(eventDict["status"]),
              prettyPrintedJSONString(eventDict["result"]),
            ].joined(separator: "|")
          ),
          parentItemId: parentItemId,
          turnId: turnId,
          status: toolStatus(from: stringValue(eventDict["status"])),
          sources: workChatSourceRefs(from: eventDict["sources"]),
          sourceRefsOmittedForMobile: eventDict["sourceRefsOmittedForMobile"] as? Int
        )
      case "sources":
        event = .sources(
          refs: workChatSourceRefs(from: eventDict["sources"]) ?? [],
          turnId: turnId,
          omittedForMobile: eventDict["sourceRefsOmittedForMobile"] as? Int
        )
      case "activity":
        event = .activity(kind: stringValue(eventDict["activity"]), detail: optionalString(eventDict["detail"]), turnId: turnId)
      case "plan":
        let steps = (eventDict["steps"] as? [[String: Any]] ?? []).map { step in
          WorkPlanStep(
            text: optionalString(step["text"]) ?? stringValue(step["description"]),
            status: stringValue(step["status"]),
            priority: optionalString(step["priority"]),
            cancelled: step["cancelled"] as? Bool ?? false
          )
        }
        let proposalText = optionalString(eventDict["streamingText"])
        let state = optionalString(eventDict["state"])
        if steps.isEmpty && (proposalText != nil || state == "delta" || state == "complete") {
          event = .planProposal(text: proposalText ?? optionalString(eventDict["explanation"]) ?? "", turnId: turnId)
        } else {
          event = .plan(steps: steps, explanation: optionalString(eventDict["explanation"]), turnId: turnId)
        }
      case "subagent_started":
        event = .subagentStarted(
          taskId: stringValue(eventDict["taskId"]),
          agentId: optionalString(eventDict["agentId"]),
          agentType: optionalString(eventDict["agentType"]),
          parentToolUseId: optionalString(eventDict["parentToolUseId"]) ?? optionalString(eventDict["parentAgentId"]),
          description: stringValue(eventDict["description"]),
          background: (eventDict["background"] as? Bool) ?? false,
          label: optionalString(eventDict["label"]),
          model: optionalString(eventDict["model"]),
          reasoningEffort: optionalString(eventDict["reasoningEffort"]),
          turnId: turnId
        )
      case "subagent_progress":
        event = .subagentProgress(
          taskId: stringValue(eventDict["taskId"]),
          agentId: optionalString(eventDict["agentId"]),
          agentType: optionalString(eventDict["agentType"]),
          parentToolUseId: optionalString(eventDict["parentToolUseId"]) ?? optionalString(eventDict["parentAgentId"]),
          description: optionalString(eventDict["description"]),
          summary: stringValue(eventDict["summary"]),
          toolName: optionalString(eventDict["lastToolName"]),
          label: optionalString(eventDict["label"]),
          model: optionalString(eventDict["model"]),
          reasoningEffort: optionalString(eventDict["reasoningEffort"]),
          turnId: turnId
        )
      // The legacy `subagent.completed` twin decodes to the same case here for
      // the same reason it does in `AgentChatEvent.init(from:)`: it IS a result,
      // it carries only an `agentId` (which doubles as the task id), and leaving
      // it `.unknown` stranded `isLegacySubagentCompletedFrame` below — the flag
      // was set, but `collapseLegacyWorkSubagentResultEnvelopes` only ever looks
      // at `.subagentResult`, so the twin never collapsed.
      case "subagent_result", "subagent.completed":
        let subagentAgentId = optionalString(eventDict["agentId"])
        let isLegacyTwin = type == "subagent.completed"
        if isLegacyTwin, let legacyAgentId = subagentAgentId {
          // Field-for-field with the typed decoder's `subagent.completed` case:
          // `agentId` is required and doubles as the task id, `parentAgentId` is
          // pinned to nil rather than folded into `parentToolUseId`, and an
          // absent status/summary defaults to completed.
          event = .subagentResult(
            taskId: legacyAgentId,
            agentId: legacyAgentId,
            agentType: optionalString(eventDict["agentType"]),
            parentToolUseId: optionalString(eventDict["parentToolUseId"]),
            status: optionalString(eventDict["status"]) ?? "completed",
            summary: optionalString(eventDict["summary"]) ?? "Completed",
            label: optionalString(eventDict["label"]),
            model: optionalString(eventDict["model"]),
            reasoningEffort: optionalString(eventDict["reasoningEffort"]),
            turnId: turnId
          )
        } else if isLegacyTwin {
          // The typed decoder throws this frame away (`decode`, not
          // `decodeIfPresent`), and so must this one: a legacy twin with no
          // agent id has no identity to collapse on, and minting a row keyed by
          // the empty string would put a phantom subagent on the timeline that
          // the sync path never shows.
          event = .unknown(type: type)
        } else {
          event = .subagentResult(
            taskId: optionalString(eventDict["taskId"]) ?? "",
            agentId: subagentAgentId,
            agentType: optionalString(eventDict["agentType"]),
            parentToolUseId: optionalString(eventDict["parentToolUseId"]) ?? optionalString(eventDict["parentAgentId"]),
            status: optionalString(eventDict["status"]) ?? "",
            summary: optionalString(eventDict["summary"]) ?? "",
            label: optionalString(eventDict["label"]),
            model: optionalString(eventDict["model"]),
            reasoningEffort: optionalString(eventDict["reasoningEffort"]),
            turnId: turnId
          )
        }
      case "scheduled_work_update":
        event = .scheduledWorkUpdate(
          id: stringValue(eventDict["id"]),
          kind: stringValue(eventDict["kind"]),
          status: stringValue(eventDict["status"]),
          origin: optionalString(eventDict["origin"]),
          title: optionalString(eventDict["title"]),
          summary: optionalString(eventDict["summary"]),
          prompt: optionalString(eventDict["prompt"]),
          reason: optionalString(eventDict["reason"]),
          cron: optionalString(eventDict["cron"]),
          nextRunAt: optionalString(eventDict["nextRunAt"]),
          lastRunAt: optionalString(eventDict["lastRunAt"]),
          firedAt: optionalString(eventDict["firedAt"]),
          late: workBoolValue(eventDict["late"]),
          recurring: workBoolValue(eventDict["recurring"]),
          durable: workBoolValue(eventDict["durable"]),
          sourceToolUseId: optionalString(eventDict["sourceToolUseId"]),
          sourceTaskId: optionalString(eventDict["sourceTaskId"]),
          turnId: turnId,
          error: optionalString(eventDict["error"])
        )
      case "transcript_retraction":
        let messageIds = (eventDict["messageIds"] as? [Any] ?? []).compactMap(optionalString)
        event = .transcriptRetraction(
          messageIds: messageIds,
          reason: optionalString(eventDict["reason"]),
          replacementMessageId: optionalString(eventDict["replacementMessageId"]),
          turnId: turnId
        )
      case "status":
        event = .status(turnStatus: stringValue(eventDict["turnStatus"]), message: optionalString(eventDict["message"]), turnId: turnId)
      case "reasoning":
        event = .reasoning(
          text: stringValue(eventDict["text"]),
          turnId: turnId,
          itemId: itemId,
          summaryIndex: eventDict["summaryIndex"] as? Int
        )
      case "approval_request":
        event = .approvalRequest(
          description: stringValue(eventDict["description"]),
          // Same precedence the decoded path applies in
          // `agentChatApprovalDetail`: the envelope's `requestKind` wins over
          // the embedded `detail.request.kind`, because this parser feeds the
          // same classifiers. The fallback id seed below deliberately keeps
          // reading the RAW detail — it is an identity, and it must not shift
          // for events that already have one on disk.
          detail: optionalString(prettyPrintedJSONString(workApprovalRequestDetail(
            applying: eventDict["requestKind"] as? String,
            to: eventDict["detail"]
          ))),
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "approval_request",
              turnId ?? "",
              stringValue(eventDict["description"]),
              prettyPrintedJSONString(eventDict["detail"]),
            ].joined(separator: "|")
          ),
          turnId: turnId
        )
      case "pending_input_resolved":
        event = .pendingInputResolved(
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "pending_input_resolved",
              turnId ?? "",
              stringValue(eventDict["resolution"]),
            ].joined(separator: "|")
          ),
          resolution: stringValue(eventDict["resolution"]),
          turnId: turnId
        )
      case "structured_question":
        let rawOptions = eventDict["options"] as? [[String: Any]] ?? []
        let options = rawOptions.compactMap { workPendingQuestionOption(from: $0) }
        event = .structuredQuestion(
          question: stringValue(eventDict["question"]),
          options: options,
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "structured_question",
              turnId ?? "",
              stringValue(eventDict["question"]),
              options.map(\.label).joined(separator: "|"),
            ].joined(separator: "|")
          ),
          turnId: turnId
        )
      case "todo_update":
        let items = (eventDict["items"] as? [[String: Any]] ?? []).enumerated().compactMap { index, item -> AgentChatTodoItem? in
          let description = stringValue(item["description"])
          guard !description.isEmpty else { return nil }
          return AgentChatTodoItem(
            id: stringValue(item["id"]).isEmpty ? "todo-\(index)" : stringValue(item["id"]),
            description: description,
            status: AgentChatTodoStatus(rawValue: stringValue(item["status"])) ?? .pending,
            activeForm: optionalString(item["activeForm"]),
            cancelled: item["cancelled"] as? Bool
          )
        }
        event = .taskListUpdate(items: items, turnId: turnId)
      case "system_notice":
        event = workSpawnCompletionEvent(
          from: eventDict["detail"],
          fallbackTurnId: turnId,
          includePeer: false
        ) ?? .systemNotice(
          // A host-sleep half is identified by `status`, not `noticeKind` —
          // see `normalizedSystemNoticeKind(from:)`. Normalize here too so a chat
          // opened from persisted history folds its sleep chip exactly like a
          // live one does.
          kind: normalizedSystemNoticeKind(from: optionalString(eventDict["status"]))?.rawValue
            ?? stringValue(eventDict["noticeKind"]),
          message: stringValue(eventDict["message"]),
          detail: systemNoticeStatusHidesDetail(optionalString(eventDict["status"]))
            ? nil
            : optionalString(prettyPrintedJSONString(eventDict["detail"])),
          turnId: turnId,
          steerId: optionalString(eventDict["steerId"])
        )
      case "queue_reordered":
        event = .queueReordered(
          steerIds: (eventDict["steerIds"] as? [Any] ?? []).compactMap { $0 as? String }
        )
      case "queue_recovery":
        var recoveryDetail: [String: Any] = [
          "messageCount": eventDict["messageCount"] ?? 0,
          "expiresAt": eventDict["expiresAt"] ?? "",
          "stopMode": eventDict["stopMode"] ?? "",
        ]
        if let restoredSteers = eventDict["restoredSteers"] { recoveryDetail["restoredSteers"] = restoredSteers }
        event = .systemNotice(
          kind: "queue_recovery",
          message: stringValue(eventDict["state"]),
          detail: optionalString(prettyPrintedJSONString(recoveryDetail)),
          turnId: turnId,
          steerId: optionalString(eventDict["recoveryId"])
        )
      case "error":
        // A persisted row keeps the host's `errorInfo`, presentation included,
        // so reopening a chat must read it exactly like the live mapper does —
        // otherwise the same failed turn changes its title and next step on
        // reload. `prettyPrintedRemoteJSONValue` folding of a legacy payload
        // lives in the helper, so no `errorInfo` text is assembled here.
        let presented = workPresentedChatFailure(
          message: stringValue(eventDict["message"]),
          detail: optionalString(eventDict["detail"]),
          errorInfo: remoteJSONValue(from: eventDict["errorInfo"])
        )
        event = .error(
          message: presented.body,
          detail: presented.technicalDetail,
          category: presented.category,
          turnId: turnId,
          title: presented.title,
          nextAction: presented.nextAction
        )
      case "done":
        let usage = prettyPrintedJSONString(eventDict["usage"])
        let cost = eventDict["costUsd"] as? NSNumber
        let usageDict = eventDict["usage"] as? [String: Any]
        var summaryParts: [String] = []
        if let status = optionalString(eventDict["status"]) {
          summaryParts.append(status.replacingOccurrences(of: "_", with: " ").capitalized)
        }
        if let model = optionalString(eventDict["model"]) {
          summaryParts.append(model)
        }
        if !usage.isEmpty {
          summaryParts.append(usage)
        }
        if let cost {
          summaryParts.append(String(format: "$%.4f", cost.doubleValue))
        }
        let usageSummary = makeWorkUsageSummary(
          inputTokens: optionalWorkInt(usageDict?["inputTokens"]),
          outputTokens: optionalWorkInt(usageDict?["outputTokens"]),
          cacheReadTokens: optionalWorkInt(usageDict?["cacheReadTokens"]),
          cacheCreationTokens: optionalWorkInt(usageDict?["cacheCreationTokens"]),
          reasoningTokens: optionalWorkInt(usageDict?["reasoningTokens"]),
          totalTokens: optionalWorkInt(usageDict?["totalTokens"]),
          contextWindow: optionalWorkInt(usageDict?["contextWindow"]),
          contextTokens: optionalWorkInt(usageDict?["contextTokens"]),
          costUsd: cost?.doubleValue
        )
        event = .done(
          status: stringValue(eventDict["status"]),
          summary: summaryParts.joined(separator: "\n"),
          usage: usageSummary,
          turnId: stringValue(eventDict["turnId"]),
          model: optionalString(eventDict["model"]),
          modelId: optionalString(eventDict["modelId"])
        )
      case "tokens":
        event = .tokens(
          usage: makeWorkUsageSummary(
            inputTokens: optionalWorkInt(eventDict["inputTokens"]),
            outputTokens: optionalWorkInt(eventDict["outputTokens"]),
            cacheReadTokens: optionalWorkInt(eventDict["cacheReadTokens"]),
            cacheCreationTokens: optionalWorkInt(eventDict["cacheWriteTokens"]),
            reasoningTokens: nil,
            totalTokens: optionalWorkInt(eventDict["totalTokens"]),
            contextWindow: optionalWorkInt(eventDict["contextWindow"]),
            costUsd: nil
          ) ?? WorkUsageSummary(
            turnCount: 1,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            totalTokens: optionalWorkInt(eventDict["totalTokens"]) ?? 0,
            contextWindow: optionalWorkInt(eventDict["contextWindow"]),
            costUsd: 0
          ),
          turnId: stringValue(eventDict["turnId"]),
          itemId: itemId
        )
      case "codex_token_usage":
        let usageDict = eventDict["usage"] as? [String: Any] ?? [:]
        let lastUsage = usageDict["last"] as? [String: Any]
        let totalUsage = usageDict["total"] as? [String: Any]
        let contextWindow = optionalWorkInt(usageDict["modelContextWindow"])
        let hasContextOccupancy = optionalWorkInt(lastUsage?["inputTokens"]) != nil
        event = .tokens(
          usage: makeWorkUsageSummary(
            inputTokens: optionalWorkInt(lastUsage?["inputTokens"]),
            outputTokens: optionalWorkInt(lastUsage?["outputTokens"]) ?? optionalWorkInt(totalUsage?["outputTokens"]),
            cacheReadTokens: optionalWorkInt(lastUsage?["cacheReadTokens"]) ?? optionalWorkInt(totalUsage?["cacheReadTokens"]),
            cacheCreationTokens: optionalWorkInt(lastUsage?["cacheWriteTokens"]) ?? optionalWorkInt(totalUsage?["cacheWriteTokens"]),
            reasoningTokens: optionalWorkInt(lastUsage?["reasoningTokens"]) ?? optionalWorkInt(totalUsage?["reasoningTokens"]),
            totalTokens: optionalWorkInt(totalUsage?["totalTokens"]) ?? optionalWorkInt(lastUsage?["totalTokens"]),
            contextWindow: contextWindow,
            costUsd: nil,
            isContextSnapshot: hasContextOccupancy,
            compactAtTokens: optionalWorkInt(usageDict["compactAtTokens"]),
            compactAtSource: optionalString(usageDict["compactAtSource"])
          ) ?? WorkUsageSummary(
            turnCount: 1,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            totalTokens: optionalWorkInt(totalUsage?["totalTokens"]) ?? optionalWorkInt(lastUsage?["totalTokens"]) ?? 0,
            contextWindow: contextWindow,
            costUsd: 0,
            isContextSnapshot: hasContextOccupancy
          ),
          turnId: turnId ?? optionalString(usageDict["turnId"]) ?? "",
          itemId: nil
        )
      case "context_usage":
        let usageDict = eventDict["usage"] as? [String: Any] ?? [:]
        let totalTokens = optionalWorkInt(usageDict["totalTokens"]) ?? 0
        let contextState = optionalString(eventDict["state"])
          .flatMap(WorkContextUsageState.init(rawValue:)) ?? .measured
        event = .tokens(
          usage: WorkUsageSummary(
            compactAtTokens: optionalWorkInt(usageDict["compactAtTokens"]),
            compactAtSource: optionalString(usageDict["compactAtSource"]),
            turnCount: 1,
            inputTokens: totalTokens,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            totalTokens: totalTokens,
            contextWindow: optionalWorkInt(usageDict["maxTokens"]),
            costUsd: 0,
            isContextSnapshot: true,
            contextState: contextState,
            contextSampleId: optionalWorkInt(eventDict["sampleId"])
          ),
          turnId: turnId ?? "",
          itemId: nil
        )
      case "codex_moderation_metadata":
        event = .unknown(type: "codex_moderation_metadata")
      case "turn_diagnostics":
        let integrationFailures = (eventDict["optionalIntegrationFailures"] as? [[String: Any]] ?? [])
          .compactMap { failure -> AgentChatOptionalIntegrationFailure? in
            guard let integration = optionalString(failure["integration"]) else { return nil }
            return AgentChatOptionalIntegrationFailure(
              integration: integration,
              message: optionalString(failure["message"])
            )
          }
        event = .turnDiagnostics(
          moderationChecks: max(0, optionalWorkInt(eventDict["moderationChecks"]) ?? 0),
          optionalIntegrationFailures: integrationFailures,
          turnId: turnId
        )
      case "codex_turn_stalled":
        event = .codexTurnStalled(
          message: stringValue(eventDict["message"]),
          recoveryOptions: eventDict["recoveryOptions"] as? [String] ?? [],
          turnId: turnId,
          sourceSessionId: optionalString(eventDict["sourceSessionId"]),
          context: WorkCodexStallContext(
            reason: optionalString(eventDict["reason"]) ?? "no_output",
            detectedAt: optionalString(eventDict["detectedAt"]),
            turnStartedAt: optionalString(eventDict["turnStartedAt"]),
            lastProgressAt: optionalString(eventDict["lastProgressAt"]),
            automaticRecoveryAttempted: eventDict["automaticRecoveryAttempted"] as? Bool ?? false
          )
        )
      case "turn_health":
        let supportedActions = eventDict["supportedActions"] as? [String] ?? []
        event = .codexTurnStalled(
          message: stringValue(eventDict["message"]),
          recoveryOptions: supportedActions.compactMap(workLegacyRecoveryAction),
          turnId: turnId,
          sourceSessionId: optionalString(eventDict["sourceSessionId"]),
          context: WorkCodexStallContext(
            reason: optionalString(eventDict["reason"]) ?? "runtime_state_unknown",
            detectedAt: optionalString(eventDict["detectedAt"]),
            turnStartedAt: optionalString(eventDict["turnStartedAt"]),
            lastProgressAt: optionalString(eventDict["lastProgressAt"]),
            automaticRecoveryAttempted: eventDict["automaticRecoveryAttempted"] as? Bool ?? false,
            provider: optionalString(eventDict["provider"]),
            recoveryCount: max(0, optionalWorkInt(eventDict["recoveryCount"]) ?? 0),
            providerNeutral: true
          )
        )
      case "codex_turn_recovery":
        event = .codexTurnRecovery(
          message: stringValue(eventDict["message"]),
          receipt: WorkCodexRecoveryReceipt(
            action: optionalString(eventDict["action"]) ?? "restart_resume_thread",
            state: optionalString(eventDict["state"]) ?? "recovering",
            automatic: eventDict["automatic"] as? Bool ?? false,
            at: optionalString(eventDict["at"]) ?? timestamp
          ),
          turnId: turnId
        )
      case "turn_recovery":
        event = .codexTurnRecovery(
          message: stringValue(eventDict["message"]),
          receipt: WorkCodexRecoveryReceipt(
            action: optionalString(eventDict["action"]) ?? "restart_resume_thread",
            state: optionalString(eventDict["state"]) ?? "recovering",
            automatic: eventDict["automatic"] as? Bool ?? false,
            at: optionalString(eventDict["at"]) ?? timestamp,
            provider: optionalString(eventDict["provider"]),
            recoveryCount: max(0, optionalWorkInt(eventDict["recoveryCount"]) ?? 0),
            providerNeutral: true
          ),
          turnId: turnId
        )
      case "completion_report":
        let report = eventDict["report"] as? [String: Any] ?? [:]
        let artifacts = (report["artifacts"] as? [[String: Any]] ?? []).map { artifact in
          WorkCompletionArtifactModel(
            type: stringValue(artifact["type"]),
            description: stringValue(artifact["description"]),
            reference: optionalString(artifact["reference"])
          )
        }
        event = .completionReport(
          summary: stringValue(report["summary"]),
          status: stringValue(report["status"]),
          artifacts: artifacts,
          blockerDescription: optionalString(report["blockerDescription"]),
          turnId: turnId
        )
      case "prompt_suggestion":
        event = .promptSuggestion(text: stringValue(eventDict["suggestion"]), turnId: turnId)
      case "context_compact":
        let isInProgress = optionalString(eventDict["state"]) == "started"
        event = .contextCompact(
          summary: workContextCompactSummary(from: eventDict),
          isInProgress: isInProgress,
          postTokens: optionalWorkInt(eventDict["postTokens"]),
          turnId: turnId,
          compactionId: workContextCompactMergeId(from: eventDict, turnId: turnId)
        )
      case "codex_context_compaction":
        let isInProgress = optionalString(eventDict["state"]) == "started"
        event = .contextCompact(
          summary: workContextCompactSummary(from: eventDict),
          isInProgress: isInProgress,
          postTokens: nil,
          turnId: turnId,
          compactionId: workContextCompactMergeId(from: eventDict, turnId: turnId)
        )
      case "auto_approval_review":
        event = .autoApprovalReview(
          review: WorkAutoApprovalReview(
            started: optionalString(eventDict["reviewStatus"]) == "started",
            verdict: optionalString(eventDict["verdict"]),
            riskLevel: optionalString(eventDict["riskLevel"]),
            action: optionalString(eventDict["action"]),
            rationale: optionalString(eventDict["review"]),
            reviewId: optionalString(eventDict["reviewId"]),
            overridable: (eventDict["overridable"] as? Bool) == true
          ),
          turnId: turnId
        )
      case "web_search":
        event = .webSearch(
          query: stringValue(eventDict["query"]),
          action: optionalString(eventDict["action"]),
          actions: parseCodexWebSearchActions(from: eventDict["actions"]),
          results: parseCodexWebSearchResults(from: eventDict["results"]),
          status: toolStatus(from: stringValue(eventDict["status"])),
          itemId: stableToolItemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "web_search",
              turnId ?? "",
              stringValue(eventDict["query"]),
              optionalString(eventDict["action"]) ?? "",
              stringValue(eventDict["status"]),
            ].joined(separator: "|")
          ),
          turnId: turnId
        )
      case "codex_image_generation", "image_generation":
        event = workCodexImageGenerationEvent(
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: ["image_generation", turnId ?? "", optionalString(eventDict["prompt"]) ?? ""].joined(separator: "|")
          ),
          turnId: turnId,
          prompt: optionalString(eventDict["prompt"]),
          revisedPrompt: optionalString(eventDict["revisedPrompt"] ?? eventDict["revised_prompt"]),
          result: optionalString(eventDict["result"]),
          savedPath: optionalString(eventDict["savedPath"] ?? eventDict["saved_path"]),
          resultOriginalBytes: optionalWorkInt(eventDict["resultOriginalBytes"] ?? eventDict["result_original_bytes"]),
          resultOmittedBytes: optionalWorkInt(eventDict["resultOmittedBytes"] ?? eventDict["result_omitted_bytes"]),
          status: stringValue(eventDict["status"])
        )
      case "codex_image_view", "image_view":
        event = workCodexImageViewEvent(
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: ["image_view", turnId ?? "", optionalString(eventDict["path"]) ?? "", optionalString(eventDict["url"]) ?? ""].joined(separator: "|")
          ),
          turnId: turnId,
          path: optionalString(eventDict["path"]),
          url: optionalString(eventDict["url"]),
          title: optionalString(eventDict["title"]),
          urlOriginalBytes: optionalWorkInt(eventDict["urlOriginalBytes"] ?? eventDict["url_original_bytes"]),
          urlOmittedBytes: optionalWorkInt(eventDict["urlOmittedBytes"] ?? eventDict["url_omitted_bytes"]),
          status: stringValue(eventDict["status"])
        )
      case "plan_text":
        event = .planText(text: stringValue(eventDict["text"]), turnId: turnId)
      case "tool_use_summary":
        event = .toolUseSummary(text: stringValue(eventDict["summary"]), turnId: turnId)
      case "command":
        event = .command(
          command: stringValue(eventDict["command"]),
          cwd: stringValue(eventDict["cwd"]),
          output: stringValue(eventDict["output"]),
          status: toolStatus(from: stringValue(eventDict["status"])),
          itemId: stableToolItemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "command",
              turnId ?? "",
              stringValue(eventDict["command"]),
              stringValue(eventDict["cwd"]),
              stringValue(eventDict["output"]),
              stringValue(eventDict["status"]),
            ].joined(separator: "|")
          ),
          exitCode: eventDict["exitCode"] as? Int,
          durationMs: eventDict["durationMs"] as? Int,
          turnId: turnId
        )
      case "file_change":
        // Keep raw `itemId` here — the desktop emitter produces one event per
        // file with a shared `logicalItemId`, so collapsing would overwrite
        // earlier paths in `buildWorkFileChangeCards`.
        event = .fileChange(
          path: stringValue(eventDict["path"]),
          diff: stringValue(eventDict["diff"]),
          kind: stringValue(eventDict["kind"]),
          status: toolStatus(from: stringValue(eventDict["status"])),
          itemId: itemId ?? workFallbackItemID(
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            type: type,
            seed: [
              "file_change",
              turnId ?? "",
              stringValue(eventDict["path"]),
              stringValue(eventDict["kind"]),
              stringValue(eventDict["diff"]),
              stringValue(eventDict["status"]),
            ].joined(separator: "|")
          ),
          turnId: turnId
        )
      case "ade_card":
        // Identity rides on `cardId`, not on the envelope: repeat emits stay
        // separate envelopes here and collapse into one row in
        // `buildWorkAdeCards`, the same shape as `buildWorkFileChangeCards`.
        event = .adeCard(
          workAdeCardModel(
            from: eventDict,
            sessionId: sessionId,
            timestamp: timestamp,
            sequence: sequence,
            turnId: turnId
          )
        )
      case "command_lifecycle":
        let status = optionalString(eventDict["status"])
        // Per key, never `?? ` on the raw values: an explicit `"steerId": null`
        // arrives as `NSNull`, wins the coalesce, and hides a snake_case
        // `steer_id` beside it — the steer id is then lost and its queued row
        // never graduates. Same rule this file states for `apiErrorStatus`.
        let steerId = optionalString(eventDict["steerId"]) ?? optionalString(eventDict["steer_id"])
        if status == "cancelled" || status == "discarded" {
          let verb = status == "discarded" ? "discarded" : "cancelled"
          event = .systemNotice(
            kind: "command_lifecycle",
            message: optionalString(eventDict["preview"]).map { "Queued message \(verb): \($0)" } ?? "Queued message \(verb)",
            detail: nil,
            turnId: turnId,
            steerId: steerId
          )
        } else {
          // The lifecycle still matters to the pending-steer fold, but it is
          // not a visible timeline card for queued/started/completed states.
          event = .unknown(type: type)
        }
      case "model_handoff":
        // Must produce the exact same shape as the live path in
        // `WorkEventMapping` — a replayed transcript and a streamed event have
        // to render the identical divider.
        let handoffFrom = stringValue(eventDict["fromProvider"])
        let handoffTo = stringValue(eventDict["toProvider"])
        event = .systemNotice(
          kind: AgentChatNoticeKind.modelHandoff.rawValue,
          message: workModelHandoffNoticeMessage(fromProvider: handoffFrom, toProvider: handoffTo),
          detail: workModelHandoffNoticeDetail(fromProvider: handoffFrom, toProvider: handoffTo),
          turnId: turnId,
          steerId: nil
        )
      default:
        event = .unknown(type: type)
      }

      var parsed = WorkChatEnvelope(
        sessionId: sessionId,
        timestamp: timestamp,
        sequence: sequence,
        event: event,
        textPhase: type == "text" ? optionalString(eventDict["phase"]) : nil,
        subagentTaskType: subagentTaskType,
        subagentProvider: subagentProvider,
        subagentCommand: subagentCommand,
        subagentSpawnKind: subagentSpawnKind,
        subagentParentAgentId: subagentParentAgentId,
        subagentSpawnDepth: subagentSpawnDepth,
        subagentResourceLinks: subagentResourceLinks,
        subagentResumed: subagentResumed,
        subagentReadOnly: subagentReadOnly,
        apiErrorStatus: apiErrorStatus,
        isLegacySubagentCompletedFrame: type == "subagent.completed",
        stopSource: stopSource,
        stopReason: stopReason,
        commandLifecycleStatus: type == "command_lifecycle" ? optionalString(eventDict["status"]) : nil,
        commandLifecycleSteerId: type == "command_lifecycle"
          ? optionalString(eventDict["steerId"]) ?? optionalString(eventDict["steer_id"])
          : nil
      )
      if type == "text" {
        parsed.assistantMessageReactionKey = workAssistantMessageReactionKey(
          messageId: eventDict["messageId"] as? String,
          itemId: eventDict["itemId"] as? String,
          turnId: turnId,
          phase: optionalString(eventDict["phase"])
        )
        if let replyDict = eventDict["replyTo"] as? [String: Any],
           let replyTargetKey = nonEmptyTrimmed(optionalString(replyDict["targetKey"])) {
          parsed.assistantReplyTo = WorkChatReplyTo(
            targetKey: replyTargetKey,
            preview: optionalString(replyDict["preview"]) ?? ""
          )
        }
        parsed.threadCommentMessageKey = workThreadCommentMessageKey(
          messageId: eventDict["messageId"] as? String,
          turnId: turnId,
          itemId: eventDict["itemId"] as? String
        )
      }
      if type == "user_message" {
        parsed.userMessageReactionKey = workUserMessageReactionKey(
          steerId: eventDict["steerId"] as? String,
          messageId: eventDict["messageId"] as? String,
          turnId: turnId
        )
      }
      if type == "user_message", let metadata = eventDict["metadata"] as? [String: Any] {
        parsed.userMessageWrittenByAde = agentChatAdeAuthoredMetadataKeys.contains { name in
          guard let value = metadata[name] else { return false }
          return !(value is NSNull)
        }
        if let sideChat = metadata[agentChatSideChatMetadataKey], !(sideChat is NSNull) {
          parsed.userMessageFromSideChat = true
        }
        if let continuation = metadata["hostContinuation"] as? [String: Any] {
          parsed.userMessageAdeReason = (continuation["reason"] as? String) ?? ""
          parsed.userMessageAdeReasonLabel = continuation["label"] as? String
        }
        if let bot = WorkBotAuthor(metadata: metadata) {
          parsed.userMessageBotAuthor = bot
        }
        if let author = metadata["author"] as? [String: Any], (author["kind"] as? String) == "guest" {
          parsed.userMessageGuestAuthorName = ((author["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if (metadata["kind"] as? String) == "continuity_recovery" {
          parsed.userMessageIsRecoveryHandOff = true
        }
        if let wake = metadata["scheduledWake"] as? [String: Any],
           workIsRestartResumeScheduleId(wake["scheduleId"] as? String) {
          parsed.userMessageIsRestartResume = true
        }
      }
      if type == "status" {
        parsed.statusSilentTurn = eventDict["silentTurn"] as? Bool
      }
      if type == "system_notice" {
        parsed.continuityNotice = workContinuityNotice(from: remoteJSONValue(from: eventDict["detail"]))
      }
      if type == "error" {
        parsed.signedOutAgent = workSignedOutAgent(remoteJSONValue(from: eventDict["errorInfo"]))
      }
      return parsed
    }
    .sorted(by: workChatEnvelopeOrderedBefore)
}

private func workSpawnCompletionEvent(
  from value: Any?,
  fallbackTurnId: String?,
  includePeer: Bool = true
) -> WorkChatEvent? {
  guard let container = value as? [String: Any],
        let completion = container["spawnCompletion"] as? [String: Any],
        let childSessionId = optionalString(completion["childSessionId"])
  else { return nil }
  let spawnKind = optionalString(completion["spawnKind"])
  if !includePeer, spawnKind == "peer" { return nil }
  let status = optionalString(completion["status"]) ?? "completed"
  let summary = optionalString(completion["summary"])
    ?? (status == "stopped" ? "Stopped before finishing." : status == "failed" ? "Turn failed." : "Subagent turn finished.")
  return .subagentResult(
    taskId: "chat:\(childSessionId)",
    agentId: childSessionId,
    agentType: nil,
    parentToolUseId: nil,
    status: status,
    summary: summary,
    label: optionalString(completion["childTitle"]).map { title in
      spawnCompletionDisplayLabel(title: title, machineName: optionalString(completion["childMachineName"]))
    },
    model: nil,
    reasoningEffort: nil,
    turnId: optionalString(completion["childTurnId"]) ?? fallbackTurnId
  )
}

/// A board drag, which arrives as a `user_message` the HOST wrote.
///
/// It must not render as a user bubble: the user moved a card, they did not
/// type this sentence, and a bubble would put words in their mouth. Lifting it
/// to a `systemNotice` here — the same hook `spawnCompletion` uses one line up —
/// is what routes it to the timeline's quiet event card instead.
///
/// `from` and `to` are passed through RAW in `detail` and are turned into
/// labels at the card, so the wire ids never reach a screen and a fifth column
/// added host-side needs no change here. Mirrors the `boardMove` branch of
/// desktop's `AgentChatMessageList`.
private func workBoardMoveEvent(
  from eventDict: [String: Any],
  fallbackTurnId: String?
) -> WorkChatEvent? {
  guard let container = eventDict["metadata"] as? [String: Any],
        let boardMove = container["boardMove"] as? [String: Any],
        let to = optionalString(boardMove["to"])
  else { return nil }
  let from = optionalString(boardMove["from"])
  return .systemNotice(
    kind: "board_move",
    message: userMessageDisplayText(from: eventDict),
    detail: from.map { "\($0)|\(to)" } ?? to,
    turnId: fallbackTurnId,
    steerId: nil
  )
}

/// A PR Watch / Ship wake (or a terminal watch wake), which arrives as a
/// `user_message` ADE wrote.
///
/// Like a board move it must not render as a user bubble: the user did not
/// type it. It becomes the ADE card the host attached (`metadata.prWatchWake.card`),
/// carrying the exact text the agent read so the card can fold it underneath.
/// Mirrors the `prWatchWake` branch of desktop's `AgentChatMessageList`.
private func workPrWatchWakeEvent(
  from eventDict: [String: Any],
  sessionId: String,
  timestamp: String,
  sequence: Int?,
  turnId: String?
) -> WorkChatEvent? {
  guard let metadata = eventDict["metadata"] as? [String: Any],
        let wake = (metadata["prWatchWake"] as? [String: Any]) ?? (metadata["terminalWatchWake"] as? [String: Any]),
        let cardDict = wake["card"] as? [String: Any]
  else { return nil }
  var card = workAdeCardModel(
    from: cardDict,
    sessionId: sessionId,
    timestamp: timestamp,
    sequence: sequence,
    turnId: turnId
  )
  card.wakeText = stringValue(eventDict["text"])
  return .adeCard(card)
}

private func parseAgentChatResourceLinksFromEvent(_ eventDict: [String: Any]) -> [AgentChatResourceLink] {
  let direct = parseAgentChatResourceLinks(
    from: eventDict["resourceLinks"] ?? eventDict["resource_links"]
  )
  if !direct.isEmpty { return direct }
  let toolResult = eventDict["tool_use_result"] ?? eventDict["toolUseResult"]
  guard let dict = toolResult as? [String: Any] else { return [] }
  return parseAgentChatResourceLinks(from: dict["resourceLinks"] ?? dict["resource_links"])
}

private func parseAgentChatResourceLinks(from value: Any?) -> [AgentChatResourceLink] {
  guard let array = value as? [Any], !array.isEmpty else { return [] }
  return array.compactMap { entry -> AgentChatResourceLink? in
    if let path = entry as? String {
      let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : AgentChatResourceLink(uri: trimmed, name: nil, path: trimmed)
    }
    guard let dict = entry as? [String: Any] else { return nil }
    let uri = optionalString(dict["uri"])
    let name = optionalString(dict["name"])
    let path = optionalString(dict["path"]) ?? optionalString(dict["filePath"])
    if uri == nil && name == nil && path == nil { return nil }
    return AgentChatResourceLink(uri: uri, name: name, path: path)
  }
}

private func parseAgentChatFileRefs(from value: Any?) -> [AgentChatFileRef]? {
  guard let array = value as? [[String: Any]], !array.isEmpty else { return nil }
  let refs = array.compactMap { dict -> AgentChatFileRef? in
    guard let path = optionalString(dict["path"]), !path.isEmpty else { return nil }
    let type = optionalString(dict["type"]) ?? "file"
    return AgentChatFileRef(path: path, type: type, url: optionalString(dict["url"]))
  }
  return refs.isEmpty ? nil : refs
}

private func userMessageDisplayText(from eventDict: [String: Any]) -> String {
  if let displayText = optionalString(eventDict["displayText"])?.trimmingCharacters(in: .whitespacesAndNewlines),
     !displayText.isEmpty {
    return displayText
  }
  return stringValue(eventDict["text"])
}

func extractLooseJSONObjects(from raw: String) -> [String] {
  var objects: [String] = []
  var buffer = ""
  var depth = 0
  var insideString = false
  var escaping = false

  for character in raw {
    if depth == 0 {
      guard character == "{" else { continue }
      depth = 1
      buffer = "{" 
      insideString = false
      escaping = false
      continue
    }

    buffer.append(character)

    if insideString {
      if escaping {
        escaping = false
      } else if character == "\\" {
        escaping = true
      } else if character == "\"" {
        insideString = false
      }
      continue
    }

    if character == "\"" {
      insideString = true
    } else if character == "{" {
      depth += 1
    } else if character == "}" {
      depth -= 1
      if depth == 0 {
        objects.append(buffer)
        buffer = ""
      }
    }
  }

  return objects
}

func sanitizeLooseJSONControlCharacters(in raw: String) -> String {
  var sanitized = ""
  var insideString = false
  var escaping = false

  for character in raw {
    if insideString {
      if escaping {
        sanitized.append(character)
        escaping = false
        continue
      }

      switch character {
      case "\\":
        sanitized.append(character)
        escaping = true
      case "\"":
        sanitized.append(character)
        insideString = false
      case "\n":
        sanitized.append("\\n")
      case "\r":
        sanitized.append("\\r")
      case "\t":
        sanitized.append("\\t")
      default:
        if let scalar = character.unicodeScalars.first, scalar.value < 0x20 {
          sanitized.append(String(format: "\\u%04X", scalar.value))
        } else {
          sanitized.append(character)
        }
      }
      continue
    }

    sanitized.append(character)
    if character == "\"" {
      insideString = true
    }
  }

  return sanitized
}
