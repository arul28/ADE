import SwiftUI
import UIKit
import AVKit
import OSLog

private let workChatTranscriptLog = Logger(subsystem: "com.ade.ios", category: "WorkChatTranscript")
private let workStreamingMergeMinimumReplayAnchorLength = 24
private let workStreamingMergeMaxScanCharacters = 512
private let workStreamingMergeReplaySearchWindowCharacters = 12_000
private let workStreamingMergeReplayAnchorLengths = [512, 256, 128, 64, 32, workStreamingMergeMinimumReplayAnchorLength]
private let workStreamingMergeMinimumRepeatedTailLength = 24
private let workStreamingMergeRepeatedTailWindowCharacters = 4_096

struct WorkErrorPresentation {
  let title: String
  let icon: String
  let tint: ColorToken
}

func errorPresentation(for category: String) -> WorkErrorPresentation {
  switch category {
  case "auth":
    return WorkErrorPresentation(title: "Authentication issue", icon: "lock.trianglebadge.exclamationmark", tint: .danger)
  case "rate_limit":
    return WorkErrorPresentation(title: "Usage limit reached", icon: "hourglass", tint: .warning)
  case "network":
    return WorkErrorPresentation(title: "Connection issue", icon: "wifi.exclamationmark", tint: .warning)
  case "permission":
    return WorkErrorPresentation(title: "Permission issue", icon: "hand.raised.fill", tint: .warning)
  case "configuration":
    return WorkErrorPresentation(title: "Couldn't start this turn", icon: "exclamationmark.triangle.fill", tint: .warning)
  default:
    // Matches the desktop presenter: only a configuration failure never ran.
    return WorkErrorPresentation(title: "This turn stopped", icon: "exclamationmark.triangle.fill", tint: .danger)
  }
}

func buildWorkChatMessages(from transcript: [WorkChatEnvelope]) -> [WorkChatMessage] {
  var fold = WorkChatMessageFold(hiddenSteerIds: workSteerIdsWithLatestQueuedRow(from: transcript))
  for envelope in transcript {
    fold.consume(envelope)
  }
  let assistantReactions = workAssistantMessageReactionStatesByKey(from: transcript)
  return fold.finished(
    metadataByTurn: workTurnModelMetadataByTurn(from: transcript),
    resolutionBySteerId: workUserMessageResolutionsBySteerId(from: transcript),
    reactionByKey: workUserMessageReactionsByKey(from: transcript),
    assistantReactionByKey: assistantReactions.whole,
    assistantPartReactionsByKey: assistantReactions.parts
  )
}

/// The newest CTO `user_message_reaction` emoji per target key. Applied to
/// the folded messages by `WorkChatMessageFold.finished`.
func workUserMessageReactionsByKey(from transcript: [WorkChatEnvelope]) -> [String: String] {
  workNewestReactionByKey(from: transcript) { event in
    guard case .userMessageReaction(let targetKey, let emoji, _) = event else { return nil }
    return (targetKey, emoji)
  }
}

/// Whole-message and per-part reactions per assistant message target key,
/// honoring removals (`removed == true` or `emoji == nil`).
func workAssistantMessageReactionStatesByKey(
  from transcript: [WorkChatEnvelope]
) -> (whole: [String: String], parts: [String: [WorkAssistantPartReaction]]) {
  var wholeEmojiByKey: [String: String] = [:]
  var wholeOrderByKey: [String: (timestamp: String, sequence: Int)] = [:]
  var partStateByComposite: [String: (targetKey: String, part: WorkChatReactionPart, emoji: String?, order: (timestamp: String, sequence: Int), firstSeen: Int)] = [:]
  var seenIndex = 0
  for envelope in transcript {
    guard case .assistantMessageReaction(let targetKey, let emoji, let removed, let part) = envelope.event else { continue }
    let sequence = envelope.sequence ?? 0
    let effectiveEmoji = removed ? nil : emoji
    if let part {
      let composite = "\(targetKey)\u{0}\(part.id)"
      if let existing = partStateByComposite[composite],
         envelope.timestamp < existing.order.timestamp
          || (envelope.timestamp == existing.order.timestamp && sequence < existing.order.sequence) {
        continue
      }
      let firstSeen = partStateByComposite[composite]?.firstSeen ?? seenIndex
      seenIndex += 1
      partStateByComposite[composite] = (targetKey, part, effectiveEmoji, (envelope.timestamp, sequence), firstSeen)
    } else {
      if let existing = wholeOrderByKey[targetKey],
         envelope.timestamp < existing.timestamp
          || (envelope.timestamp == existing.timestamp && sequence < existing.sequence) {
        continue
      }
      wholeOrderByKey[targetKey] = (envelope.timestamp, sequence)
      if let effectiveEmoji {
        wholeEmojiByKey[targetKey] = effectiveEmoji
      } else {
        wholeEmojiByKey.removeValue(forKey: targetKey)
      }
    }
  }
  var partsByKey: [String: [(firstSeen: Int, reaction: WorkAssistantPartReaction)]] = [:]
  for entry in partStateByComposite.values {
    guard let emoji = entry.emoji else { continue }
    partsByKey[entry.targetKey, default: []].append((
      entry.firstSeen,
      WorkAssistantPartReaction(id: entry.part.id, quote: entry.part.quote, emoji: emoji)
    ))
  }
  let sortedParts = partsByKey.mapValues { list in
    list.sorted { $0.firstSeen < $1.firstSeen }.map(\.reaction)
  }
  return (wholeEmojiByKey, sortedParts)
}

/// The person's newest whole-message `assistant_message_reaction` emoji per target key.
func workAssistantMessageReactionsByKey(from transcript: [WorkChatEnvelope]) -> [String: String] {
  workAssistantMessageReactionStatesByKey(from: transcript).whole
}

/// The newest reaction emoji per target key, by timestamp, then sequence; a
/// later row wins a tie.
private func workNewestReactionByKey(
  from transcript: [WorkChatEnvelope],
  _ reaction: (WorkChatEvent) -> (targetKey: String, emoji: String)?
) -> [String: String] {
  var emojiByKey: [String: String] = [:]
  var orderByKey: [String: (timestamp: String, sequence: Int)] = [:]
  for envelope in transcript {
    guard let (targetKey, emoji) = reaction(envelope.event) else { continue }
    let sequence = envelope.sequence ?? 0
    if let existing = orderByKey[targetKey],
       envelope.timestamp < existing.timestamp
        || (envelope.timestamp == existing.timestamp && sequence < existing.sequence) {
      continue
    }
    emojiByKey[targetKey] = emoji
    orderByKey[targetKey] = (envelope.timestamp, sequence)
  }
  return emojiByKey
}

/// Steer ids whose NEWEST `user_message` row is `queued`. A steer's newest row
/// decides whether its bubble shows: a Cursor or OpenCode steer is shown as
/// `accepted` while the live turn decides, and goes back to `queued` when the
/// turn refuses it; its earlier bubble would then duplicate the queued card
/// until it is sent. Reads only user messages (sparse rows).
func workSteerIdsWithLatestQueuedRow(from transcript: [WorkChatEnvelope]) -> Set<String> {
  var latestDeliveryStateBySteerId: [String: String] = [:]
  for envelope in transcript {
    if case .userMessage(_, _, _, let steerId?, let deliveryState, _) = envelope.event {
      latestDeliveryStateBySteerId[steerId] = deliveryState ?? ""
    }
  }
  return Set(latestDeliveryStateBySteerId.compactMap { $0.value == "queued" ? $0.key : nil })
}

/// The latest `user_message_resolution` per trimmed steer id (timestamp, then
/// sequence). Applied to the folded messages by `WorkChatMessageFold.finished`.
func workUserMessageResolutionsBySteerId(
  from transcript: [WorkChatEnvelope]
) -> [String: WorkUserMessageResolution] {
  var resolutionBySteerId: [String: WorkUserMessageResolution] = [:]
  var resolutionOrderBySteerId: [String: (timestamp: String, sequence: Int)] = [:]
  for envelope in transcript {
    guard case .userMessageResolution(
      let steerId,
      let action,
      let state,
      let resolvedAt,
      let replacementMessageId,
      _
    ) = envelope.event else {
      continue
    }
    let normalizedSteerId = steerId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedSteerId.isEmpty else { continue }
    let sequence = envelope.sequence ?? 0
    if let existing = resolutionOrderBySteerId[normalizedSteerId],
       envelope.timestamp < existing.timestamp
        || (envelope.timestamp == existing.timestamp && sequence <= existing.sequence) {
      continue
    }
    resolutionBySteerId[normalizedSteerId] = WorkUserMessageResolution(
      action: action,
      state: state,
      resolvedAt: resolvedAt,
      replacementMessageId: replacementMessageId
    )
    resolutionOrderBySteerId[normalizedSteerId] = (envelope.timestamp, sequence)
  }
  return resolutionBySteerId
}

/// `buildWorkChatMessages` as a left fold over the transcript. The state after
/// a prefix is a plain value, so a caller that kept it (the thread engine's
/// timeline checkpoint) can resume over only the envelopes that came after.
///
/// Inputs derived from the WHOLE transcript are applied at `finished`, never
/// while folding, so a resumed fold stays valid when they change:
/// - per-turn model metadata (a `done` row). An assistant message's
///   `turnProvider` is the provider of the first of its metadata keys (its
///   creating fragment's turn id, then each stable-item merge's) that has
///   metadata, and `turnModelId` the first non-nil model id among them —
///   exactly what setting them at creation and filling them "if nil" on each
///   merge produces;
/// - user-message resolutions by steer id.
///
/// `hiddenSteerIds` (`workSteerIdsWithLatestQueuedRow`) is a whole-transcript
/// input read WHILE folding: every non-queued row of a hidden steer is
/// skipped. A resumed fold may adopt a new set only when no steer whose
/// membership changed had a non-queued row in the prefix (`canAdopt`);
/// otherwise the caller refolds the messages from index 0.
struct WorkChatMessageFold {
  private(set) var hiddenSteerIds: Set<String>
  /// Steer ids of every non-queued user row consumed so far (hidden or not).
  private var consumedSettledSteerIds: Set<String> = []
  private(set) var messages: [WorkChatMessage] = []
  /// Per message (parallel to `messages`): the trimmed turn ids whose model
  /// metadata the full fold would consult, in order. Empty for user messages.
  private var metadataTurnKeys: [[String?]] = []
  /// Per message (parallel to `messages`): the keys a CTO
  /// `user_message_reaction` can name it by, one per row folded into it
  /// (`workUserMessageReactionKey`). Empty for assistant messages.
  private var reactionKeys: [[String]] = []
  // Tracks whether the previous envelope was assistantText so nil-itemId
  // streaming fragments can merge into it. MUST be reset to false on every
  // non-assistantText branch below — otherwise a subsequent nil-itemId
  // fragment could wrongly merge across an intervening tool call or user
  // message. Any new `WorkChatEvent` case added here must preserve that reset.
  private var previousEnvelopeWasAssistantText = false
  /// Assistant message indices (ascending) by `itemId` trimmed of
  /// whitespace and newlines. A message's role, item id and turn id never
  /// change after it is appended, so only a removal invalidates these.
  private var assistantIndicesByItemId: [String: [Int]] = [:]
  /// Assistant message indices (ascending) by `workStreamingTrimmedView` of
  /// the turn id; messages with a blank turn id are never duplicate targets.
  private var assistantIndicesByTurn: [String: [Int]] = [:]
  /// How many messages came before the newest `done`: a turn's unread
  /// opening message is never looked for past that turn boundary (desktop
  /// `unreadOpeningMessageRowIndex` stops at a `done` row).
  private var messageCountAtLastTurnEnd = 0

  /// Tracks a `cto_stall_nudge` turn in flight so we can stamp a concise
  /// quiet-turn outcome onto its pill once `.done(status: "completed")` lands.
  private struct ActiveStallNudge {
    let messageId: String
    var repliedMessageIds: Set<String> = []
    var flaggedForPerson = false
    var sentFix = false
    var startedTask = false
    var checkedSomething = false
    var pendingToolCalls: [String: (name: String, hasNeedLine: Bool)] = [:]
  }
  private var activeStallNudge: ActiveStallNudge? = nil
  private static let stallSteerTools: Set<String> = [
    "messageChat", "sendToChat", "respondToChat", "steerChat", "approveChat",
  ]

  private func workStallParseJSONObject(_ text: String) -> [String: Any]? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.hasPrefix("{") || trimmed.hasPrefix("["),
          let data = trimmed.data(using: .utf8),
          let parsed = try? JSONSerialization.jsonObject(with: data)
    else { return nil }
    func unwrapBlocks(_ blocks: [[String: Any]]) -> [String: Any]? {
      guard let first = blocks.first(where: { ($0["type"] as? String) == "text" }),
            let inner = first["text"] as? String
      else { return nil }
      return workStallParseJSONObject(inner)
    }
    if let blocks = parsed as? [[String: Any]] { return unwrapBlocks(blocks) }
    guard let object = parsed as? [String: Any] else { return nil }
    if let content = object["content"] as? [[String: Any]], let unwrapped = unwrapBlocks(content) {
      return unwrapped
    }
    return object
  }

  private func workStallToolArgsHaveNonEmptyLine(_ argsText: String) -> Bool {
    guard let object = workStallParseJSONObject(argsText),
          let line = object["line"] as? String
    else { return false }
    return !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private func workStallToolResultFailed(_ resultText: String) -> Bool {
    guard let object = workStallParseJSONObject(resultText) else { return false }
    if (object["success"] as? Bool) == false || (object["isError"] as? Bool) == true {
      return true
    }
    if let err = object["error"] as? String, !err.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return true
    }
    return false
  }

  init(hiddenSteerIds: Set<String> = []) {
    self.hiddenSteerIds = hiddenSteerIds
  }

  /// Whether the prefix folded so far is exactly what a fold started with
  /// `newHiddenSteerIds` would have produced.
  func canAdopt(hiddenSteerIds newHiddenSteerIds: Set<String>) -> Bool {
    hiddenSteerIds.symmetricDifference(newHiddenSteerIds).isDisjoint(with: consumedSettledSteerIds)
  }

  mutating func adopt(hiddenSteerIds newHiddenSteerIds: Set<String>) {
    hiddenSteerIds = newHiddenSteerIds
  }

  mutating func consume(_ envelope: WorkChatEnvelope) {
    switch envelope.event {
    case .userMessage(let text, let attachments, let turnId, let steerId, let deliveryState, let processed):
      previousEnvelopeWasAssistantText = false
      // Queued steers render as inline cards above the composer and do not end an in-flight turn.
      if deliveryState == "queued", steerId != nil {
        return
      }
      // Any non-queued user message starts a new turn; clear any unfinished stall-nudge tracker.
      activeStallNudge = nil
      // ADE's hand-off to a rebuilt thread was never typed by the user.
      if envelope.userMessageIsRecoveryHandOff { return }
      // Nor the message that continues a chat after a restart: the restart
      // notice says so (desktop `isRestartResumeScheduleId`).
      if envelope.userMessageIsRestartResume { return }
      // Nor the CTO's child report: its `spawn_completed` line already shows
      // it (desktop `transcriptEventDrawsNothing`). Nor the hidden review turn
      // the host starts after the person corrects the CTO: its "Learned" card
      // shows what came of it.
      if envelope.userMessageAdeReason == "cto_child_report"
          || envelope.userMessageAdeReason == "cto_review"
          || envelope.userMessageAdeReason == "cto_reaction_action"
          || envelope.userMessageAdeReason == "cto_reaction_wake" { return }
      if let steerId {
        consumedSettledSteerIds.insert(steerId)
        if hiddenSteerIds.contains(steerId) { return }
      }
      // Codex writes a turn's opening message before the turn has an id. A
      // Stop that ends the turn before Codex read it gives the message back
      // as unprocessed on the turn's own id; that takes over the opening
      // bubble (desktop `unreadOpeningMessageRowIndex`).
      if deliveryState == "unprocessed", let steerId, steerId == turnId,
         !messages.contains(where: { $0.role == "user" && $0.steerId == steerId }),
         let openingIndex = workUnreadOpeningMessageIndex(
           in: messages,
           text: text,
           after: messageCountAtLastTurnEnd
         ) {
        messages[openingIndex].steerId = steerId
        mergeWorkUserMessageMetadata(
          into: &messages[openingIndex],
          attachments: attachments,
          deliveryState: deliveryState,
          processed: processed
        )
        return
      }
      var targetMessageId: String? = nil
      if let lastIndex = messages.indices.last,
         messages[lastIndex].role == "user",
         messages[lastIndex].turnId == turnId,
         messages[lastIndex].steerId == steerId,
         messages[lastIndex].timestamp == envelope.timestamp {
        messages[lastIndex].markdown += text
        mergeWorkUserMessageMetadata(
          into: &messages[lastIndex],
          attachments: attachments,
          deliveryState: deliveryState,
          processed: processed
        )
        if envelope.userMessageFromSideChat { messages[lastIndex].fromSideChat = true }
        if let guest = envelope.userMessageGuestAuthorName { messages[lastIndex].guestAuthorName = guest }
        if let bot = envelope.userMessageBotAuthor { messages[lastIndex].botAuthor = bot }
        addReactionKey(envelope.userMessageReactionKey, to: lastIndex)
        targetMessageId = messages[lastIndex].id
      } else if let duplicateIndex = duplicateUserMessageVariantIndex(
        in: messages,
        text: text,
        turnId: turnId,
        steerId: steerId,
        deliveryState: deliveryState
      ) {
        mergeWorkUserMessageMetadata(
          into: &messages[duplicateIndex],
          attachments: attachments,
          deliveryState: deliveryState,
          processed: processed
        )
        if envelope.userMessageFromSideChat { messages[duplicateIndex].fromSideChat = true }
        if let guest = envelope.userMessageGuestAuthorName { messages[duplicateIndex].guestAuthorName = guest }
        if let bot = envelope.userMessageBotAuthor { messages[duplicateIndex].botAuthor = bot }
        addReactionKey(envelope.userMessageReactionKey, to: duplicateIndex)
        targetMessageId = messages[duplicateIndex].id
      } else {
        metadataTurnKeys.append([])
        reactionKeys.append(envelope.userMessageReactionKey.map { [$0] } ?? [])
        messages.append(WorkChatMessage(
          id: envelope.id,
          role: "user",
          markdown: text,
          timestamp: envelope.timestamp,
          turnId: turnId,
          itemId: nil,
          steerId: steerId,
          deliveryState: deliveryState,
          processed: processed,
          writtenByAde: envelope.userMessageWrittenByAde,
          fromSideChat: envelope.userMessageFromSideChat,
          adeReason: envelope.userMessageAdeReason,
          adeReasonLabel: envelope.userMessageAdeReasonLabel,
          guestAuthorName: envelope.userMessageGuestAuthorName,
          botAuthor: envelope.userMessageBotAuthor,
          attachments: attachments
        ))
        targetMessageId = envelope.id
      }
      if envelope.userMessageAdeReason == "cto_stall_nudge", let targetMessageId {
        activeStallNudge = ActiveStallNudge(messageId: targetMessageId)
      }
    case .assistantText(let text, let turnId, let itemId):
      let textPhase = envelope.textPhase
      let text = workStreamingTextByCollapsingRepeatedTailReplay(text)
      let metadataKey = turnId.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      let isLiveFragment = envelope.sequence != nil
      let canMergeWithPreviousAssistant = itemId != nil || (previousEnvelopeWasAssistantText && isLiveFragment)
      var assistantMessageId: String? = nil
      if let itemIndex = assistantFragmentIndexByItemId(turnId: turnId, itemId: itemId, textPhase: textPhase) {
        messages[itemIndex].markdown = mergeWorkStreamingText(messages[itemIndex].markdown, text)
        messages[itemIndex].textPhase = messages[itemIndex].textPhase ?? textPhase
        messages[itemIndex].replyTo = messages[itemIndex].replyTo ?? envelope.assistantReplyTo
        messages[itemIndex].assistantPreview = nil
        metadataTurnKeys[itemIndex].append(metadataKey)
        assistantMessageId = messages[itemIndex].id
      } else if let lastIndex = messages.indices.last,
         messages[lastIndex].role == "assistant",
         messages[lastIndex].turnId == turnId,
         messages[lastIndex].itemId == itemId,
         assistantTextPhasesAllowMerge(messages[lastIndex].textPhase, textPhase),
         canMergeWithPreviousAssistant {
        messages[lastIndex].markdown = mergeWorkStreamingText(messages[lastIndex].markdown, text)
        messages[lastIndex].textPhase = messages[lastIndex].textPhase ?? textPhase
        messages[lastIndex].replyTo = messages[lastIndex].replyTo ?? envelope.assistantReplyTo
        messages[lastIndex].assistantPreview = nil
        assistantMessageId = messages[lastIndex].id
      } else if let duplicate = duplicateAssistantFragment(turnId: turnId, textPhase: textPhase, incoming: text) {
        messages[duplicate.index].markdown = duplicate.merged
        messages[duplicate.index].replyTo = messages[duplicate.index].replyTo ?? envelope.assistantReplyTo
        assistantMessageId = messages[duplicate.index].id
      } else {
        appendAssistant(WorkChatMessage(
          id: envelope.id,
          role: "assistant",
          markdown: text,
          timestamp: envelope.timestamp,
          turnId: turnId,
          itemId: itemId,
          textPhase: textPhase,
          // A merged message keeps its first fragment's key, as on desktop.
          assistantReactionKey: envelope.assistantMessageReactionKey,
          threadCommentKey: envelope.threadCommentMessageKey,
          replyTo: envelope.assistantReplyTo
        ), metadataKey: metadataKey)
        assistantMessageId = envelope.id
      }
      if activeStallNudge != nil,
         let assistantMessageId,
         !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        activeStallNudge?.repliedMessageIds.insert(assistantMessageId)
      }
      previousEnvelopeWasAssistantText = true
    case .toolCall(let tool, let argsText, let itemId, _, _):
      previousEnvelopeWasAssistantText = false
      if activeStallNudge != nil {
        let base = ctoToolBaseName(tool)
        let hasNeedLine = base == "setNeed" && workStallToolArgsHaveNonEmptyLine(argsText)
        activeStallNudge?.pendingToolCalls[itemId] = (name: base, hasNeedLine: hasNeedLine)
      }
    case .toolResult(let tool, let resultText, let itemId, _, _, let status, _, _):
      previousEnvelopeWasAssistantText = false
      if var nudge = activeStallNudge {
        let pending = nudge.pendingToolCalls.removeValue(forKey: itemId)
        let base = pending?.name ?? ctoToolBaseName(tool)
        if status == .completed, !workStallToolResultFailed(resultText) {
          if !base.isEmpty && base != "noReply" {
            nudge.checkedSomething = true
          }
          if base == "setNeed", pending?.hasNeedLine == true {
            nudge.flaggedForPerson = true
          } else if Self.stallSteerTools.contains(base) {
            nudge.sentFix = true
          } else if base == "spawnChat" {
            nudge.startedTask = true
          }
        }
        activeStallNudge = nudge
      }
    case .subagentStarted:
      previousEnvelopeWasAssistantText = false
      if activeStallNudge != nil {
        activeStallNudge?.startedTask = true
      }
    case .userMessageResolution:
      previousEnvelopeWasAssistantText = false
    case .transcriptRetraction(let messageIds, _, _, _):
      previousEnvelopeWasAssistantText = false
      let retractedIds = Set(
        messageIds
          .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
      )
      guard !retractedIds.isEmpty else { return }
      if activeStallNudge != nil {
        for message in messages where message.role == "assistant" {
          let itemId = message.itemId?.trimmingCharacters(in: .whitespacesAndNewlines)
          if retractedIds.contains(message.id) || (itemId.map { retractedIds.contains($0) } ?? false) {
            activeStallNudge?.repliedMessageIds.remove(message.id)
          }
        }
      }
      let retracted = messages.map { message -> Bool in
        guard message.role == "assistant" else { return false }
        if retractedIds.contains(message.id) { return true }
        guard let itemId = message.itemId?.trimmingCharacters(in: .whitespacesAndNewlines), !itemId.isEmpty else {
          return false
        }
        return retractedIds.contains(itemId)
      }
      guard retracted.contains(true) else { return }
      messageCountAtLastTurnEnd = retracted.prefix(messageCountAtLastTurnEnd).filter { !$0 }.count
      messages = messages.indices.filter { !retracted[$0] }.map { messages[$0] }
      metadataTurnKeys = metadataTurnKeys.indices.filter { !retracted[$0] }.map { metadataTurnKeys[$0] }
      reactionKeys = reactionKeys.indices.filter { !retracted[$0] }.map { reactionKeys[$0] }
      rebuildAssistantIndices()
    case .done(let status, _, _, _, _, _, _):
      previousEnvelopeWasAssistantText = false
      messageCountAtLastTurnEnd = messages.count
      if let nudge = activeStallNudge {
        activeStallNudge = nil
        if status == "completed",
           nudge.repliedMessageIds.isEmpty,
           let idx = messages.lastIndex(where: { $0.id == nudge.messageId }) {
          if nudge.flaggedForPerson {
            messages[idx].adeOutcome = "Checked · flagged for you"
          } else if nudge.sentFix {
            messages[idx].adeOutcome = "Checked · sent it a fix"
          } else if nudge.startedTask {
            messages[idx].adeOutcome = "Checked · started a task"
          } else if nudge.checkedSomething {
            messages[idx].adeOutcome = "Checked · still working"
          }
        }
      }
    default:
      previousEnvelopeWasAssistantText = false
    }
  }

  func finished(
    metadataByTurn: [String: WorkTurnModelMetadata],
    resolutionBySteerId: [String: WorkUserMessageResolution],
    reactionByKey: [String: String],
    assistantReactionByKey: [String: String] = [:],
    assistantPartReactionsByKey: [String: [WorkAssistantPartReaction]] = [:]
  ) -> [WorkChatMessage] {
    var result = messages
    if !metadataByTurn.isEmpty {
      for index in result.indices where !metadataTurnKeys[index].isEmpty {
        var provider: String?
        var modelId: String?
        for key in metadataTurnKeys[index] {
          guard let metadata = key.flatMap({ metadataByTurn[$0] }) else { continue }
          if provider == nil { provider = metadata.provider }
          if modelId == nil { modelId = metadata.modelId }
          if provider != nil, modelId != nil { break }
        }
        result[index].turnProvider = provider
        result[index].turnModelId = modelId
      }
    }
    if !resolutionBySteerId.isEmpty {
      for index in result.indices {
        guard let steerId = result[index].steerId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !steerId.isEmpty,
              let resolution = resolutionBySteerId[steerId] else {
          continue
        }
        result[index].unprocessedResolution = resolution
      }
    }
    for index in result.indices where result[index].role == "user" {
      result[index].userReactionKeys = reactionKeys[index]
    }
    if !reactionByKey.isEmpty {
      // Like desktop `attachUserMessageReaction`: each reaction lands on the
      // newest message its key names; one whose message is not here draws nothing.
      var unplaced = reactionByKey
      for index in result.indices.reversed() where result[index].role == "user" {
        guard !unplaced.isEmpty else { break }
        for key in reactionKeys[index] {
          guard let emoji = unplaced.removeValue(forKey: key) else { continue }
          result[index].ctoReaction = emoji
        }
      }
    }
    if !assistantReactionByKey.isEmpty || !assistantPartReactionsByKey.isEmpty {
      // Like desktop `attachAssistantMessageReaction`: each lands on the
      // newest assistant message its key names.
      var unplaced = assistantReactionByKey
      var unplacedParts = assistantPartReactionsByKey
      for index in result.indices.reversed() where result[index].role == "assistant" {
        guard !unplaced.isEmpty || !unplacedParts.isEmpty else { break }
        guard let key = result[index].assistantReactionKey else { continue }
        if let emoji = unplaced.removeValue(forKey: key) {
          result[index].assistantReaction = emoji
        }
        if let parts = unplacedParts.removeValue(forKey: key) {
          result[index].assistantPartReactions = parts
        }
      }
    }
    return result
  }

  private mutating func addReactionKey(_ key: String?, to index: Int) {
    guard let key, !reactionKeys[index].contains(key) else { return }
    reactionKeys[index].append(key)
  }

  private mutating func appendAssistant(_ message: WorkChatMessage, metadataKey: String?) {
    let index = messages.count
    messages.append(message)
    metadataTurnKeys.append([metadataKey])
    reactionKeys.append([])
    registerAssistant(message, at: index)
  }

  private mutating func registerAssistant(_ message: WorkChatMessage, at index: Int) {
    let itemKey = normalizedAssistantItemId(message.itemId)
    if !itemKey.isEmpty {
      assistantIndicesByItemId[itemKey, default: []].append(index)
    }
    if let turnKey = assistantDuplicateTurnKey(message.turnId) {
      assistantIndicesByTurn[turnKey, default: []].append(index)
    }
  }

  private mutating func rebuildAssistantIndices() {
    assistantIndicesByItemId = [:]
    assistantIndicesByTurn = [:]
    for (index, message) in messages.enumerated() where message.role == "assistant" {
      registerAssistant(message, at: index)
    }
  }

  /// The newest assistant message with the same stable item id whose turn id
  /// allows the merge.
  private func assistantFragmentIndexByItemId(turnId: String?, itemId: String?, textPhase: String?) -> Int? {
    let normalizedItemId = normalizedAssistantItemId(itemId)
    guard !normalizedItemId.isEmpty, let candidates = assistantIndicesByItemId[normalizedItemId] else { return nil }
    return candidates.reversed().first { index in
      assistantTextPhasesAllowMerge(messages[index].textPhase, textPhase)
        && assistantTurnIdsAllowStableItemMerge(messages[index].turnId, turnId)
    }
  }

  /// The newest same-turn assistant message the incoming text duplicates, and
  /// the merged text. Only messages of the same non-blank turn qualify.
  private func duplicateAssistantFragment(turnId: String?, textPhase: String?, incoming: String) -> (index: Int, merged: String)? {
    guard let turnKey = assistantDuplicateTurnKey(turnId),
          let candidates = assistantIndicesByTurn[turnKey] else { return nil }
    for index in candidates.reversed() {
      // The full fold skips a phase-incompatible candidate and keeps looking.
      guard assistantTextPhasesAllowMerge(messages[index].textPhase, textPhase) else { continue }
      if let merged = mergedDuplicateAssistantText(existing: messages[index].markdown, incoming: incoming) {
        return (index, merged)
      }
    }
    return nil
  }
}

/// Two assistant turn ids are duplicate-compatible when both are non-blank
/// and equal after trimming whitespace; this is the key that relation hashes by.
private func assistantDuplicateTurnKey(_ turnId: String?) -> String? {
  guard let turnId else { return nil }
  let trimmed = workStreamingTrimmedView(turnId)
  return trimmed.isEmpty ? nil : String(trimmed)
}

private func assistantTextPhasesAllowMerge(_ lhs: String?, _ rhs: String?) -> Bool {
  let left = lhs?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let right = rhs?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return left.isEmpty || right.isEmpty || left == right
}

private func normalizedAssistantItemId(_ itemId: String?) -> String {
  itemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
}

private func assistantTurnIdsAllowStableItemMerge(_ lhs: String?, _ rhs: String?) -> Bool {
  let left = lhs?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let right = rhs?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return left.isEmpty || right.isEmpty || left == right
}

/// The newest person's message with no steer id (steers sent during the turn
/// are skipped) since the last turn ended (index `after` on), when it has
/// the same words.
private func workUnreadOpeningMessageIndex(in messages: [WorkChatMessage], text: String, after boundary: Int) -> Int? {
  let normalizedText = normalizedWorkLocalEchoText(text)
  guard !normalizedText.isEmpty, boundary < messages.count else { return nil }
  guard let index = messages[boundary...].lastIndex(where: { $0.role == "user" && ($0.steerId ?? "").isEmpty }) else {
    return nil
  }
  return normalizedWorkLocalEchoText(messages[index].markdown) == normalizedText ? index : nil
}

private func duplicateUserMessageVariantIndex(
  in messages: [WorkChatMessage],
  text: String,
  turnId: String?,
  steerId: String?,
  deliveryState: String?
) -> Int? {
  guard deliveryState != "queued" else { return nil }
  let normalizedText = normalizedWorkLocalEchoText(text)
  guard !normalizedText.isEmpty else { return nil }
  let normalizedTurnId = turnId?.trimmingCharacters(in: .whitespacesAndNewlines)
  let normalizedSteerId = steerId?.trimmingCharacters(in: .whitespacesAndNewlines)
  guard normalizedTurnId?.isEmpty == false || normalizedSteerId?.isEmpty == false else { return nil }
  return messages.lastIndex { message in
    guard message.role == "user" else { return false }
    guard !(message.deliveryState == "queued" && message.steerId != nil) else { return false }
    let sameTurn = normalizedTurnId?.isEmpty == false && message.turnId == turnId
    let sameSteer = normalizedSteerId?.isEmpty == false && message.steerId == steerId
    guard sameTurn || sameSteer else { return false }
    return normalizedWorkLocalEchoText(message.markdown) == normalizedText
  }
}

private func mergeWorkUserMessageMetadata(
  into message: inout WorkChatMessage,
  attachments: [AgentChatFileRef]?,
  deliveryState: String?,
  processed: Bool?
) {
  if let attachments, !attachments.isEmpty {
    let existing = message.attachments ?? []
    let existingKeys = Set(existing.map { "\($0.type)|\($0.path)|\($0.url ?? "")" })
    let mergedAttachments = existing + attachments.filter { !existingKeys.contains("\($0.type)|\($0.path)|\($0.url ?? "")") }
    message.attachments = mergedAttachments
  }
  if let deliveryState {
    message.deliveryState = deliveryState
  }
  if let processed {
    message.processed = processed
  }
}

private func mergedDuplicateAssistantText(existing: String, incoming: String) -> String? {
  let normalizedExisting = workStreamingTrimmedView(existing)
  let normalizedIncoming = workStreamingTrimmedView(incoming)
  guard !normalizedExisting.isEmpty, !normalizedIncoming.isEmpty else { return nil }
  if normalizedExisting == normalizedIncoming || normalizedExisting.hasSuffix(normalizedIncoming) {
    return existing
  }
  if normalizedIncoming.hasPrefix(normalizedExisting) {
    return incoming
  }

  let merged = mergeWorkStreamingText(existing, incoming)
  return merged == existing + incoming ? nil : merged
}

private enum WorkStreamingMergeResult {
  case unchanged
  case appended(String)
  case replaced(String)
}

private func workStreamingMergeResult(
  _ existing: String,
  _ incoming: String,
  existingUTF8Length: Int? = nil,
  existingTrailingBacktickRun: Int = 0
) -> WorkStreamingMergeResult {
  if existing.isEmpty { return .appended(incoming) }
  if incoming.isEmpty { return .unchanged }

  // Live events are append fragments. Compare byte lengths before asking
  // `hasPrefix` to inspect either string so the ordinary delta path does not
  // rescan the entire accumulated response. Cumulative snapshots and replay
  // recovery still take the bounded fallback paths below.
  let existingByteCount = existingUTF8Length ?? existing.utf8.count
  let incomingByteCount = incoming.utf8.count
  if existingByteCount == incomingByteCount {
    if existing == incoming { return .unchanged }
  } else if incomingByteCount > existingByteCount, incoming.hasPrefix(existing) {
    return .appended(String(incoming.dropFirst(existing.count)))
  }
  if existingByteCount > incomingByteCount {
    // This is bounded by the incoming delta in the normal path. Reuse the
    // result so replay handling does not perform this scan twice.
    let existingStartsWithIncoming = existing.hasPrefix(incoming)
    if existingStartsWithIncoming,
       workStreamingExistingOnlyAddsRepeatedIncomingTail(existing: existing, incoming: incoming) {
      return .replaced(incoming)
    }
    if existingStartsWithIncoming { return .unchanged }
  }
  // Keep these as views. `trimmingCharacters` creates a second String copy of
  // the complete assistant response even when only its edges are whitespace.
  // The replay checks below only need the trimmed bounds.
  let normalizedExisting = workStreamingTrimmedView(existing)
  let normalizedIncoming = workStreamingTrimmedView(incoming)
  if !normalizedIncoming.isEmpty,
     normalizedExisting.hasSuffix(normalizedIncoming) {
    return .unchanged
  }
  if !normalizedExisting.isEmpty,
     normalizedIncoming.hasPrefix(normalizedExisting) {
    return .replaced(incoming)
  }

  // A provider may split an opening fence between deltas (` `` ` then
  // `` `swift``). The bounded overlap fallback would otherwise treat the
  // shared backtick as replay and drop it, turning a valid fence into prose.
  // Preserve the incoming fragment whenever its leading backticks complete
  // the existing run; cumulative snapshots have already taken the fast
  // prefix path above.
  let incomingLeadingBacktickRun = workMarkdownLeadingBacktickRun(incoming)
  if existingTrailingBacktickRun > 0,
     incomingLeadingBacktickRun > 0,
     existingTrailingBacktickRun + incomingLeadingBacktickRun >= 3,
     incomingLeadingBacktickRun < 3 {
    return .appended(incoming)
  }
  if workStreamingTextHasMultiwordReplayShape(incoming),
     existing.hasSuffix(incoming) {
    return .unchanged
  }
  if let mergedReplay = mergeWorkStreamingReplayText(existing: existing, incoming: incoming) {
    let collapsed = workStreamingTextByCollapsingRepeatedTail(mergedReplay)
    if collapsed == existing { return .unchanged }
    return .replaced(collapsed)
  }

  let existingOverlapWindow = workStreamingSuffix(existing, workStreamingMergeMaxScanCharacters)
  // Character boundaries walked once, in the same directions `suffix(_:)` and
  // `prefix(_:)` walk them: `windowStarts[k - 1]` is the start of the window's
  // last k characters, `incomingEnds[k - 1]` the end of incoming's first k.
  // Asking `suffix(length)`/`prefix(length)` per length re-walked up to 512
  // characters each time, which made this scan quadratic in the window.
  var windowStarts: [Substring.Index] = []
  windowStarts.reserveCapacity(workStreamingMergeMaxScanCharacters)
  var windowCursor = existingOverlapWindow.endIndex
  while windowCursor > existingOverlapWindow.startIndex {
    windowCursor = existingOverlapWindow.index(before: windowCursor)
    windowStarts.append(windowCursor)
  }
  var incomingEnds: [String.Index] = []
  incomingEnds.reserveCapacity(min(windowStarts.count, incoming.utf8.count))
  var incomingCursor = incoming.startIndex
  while incomingEnds.count < windowStarts.count, incomingCursor < incoming.endIndex {
    incomingCursor = incoming.index(after: incomingCursor)
    incomingEnds.append(incomingCursor)
  }
  let maxOverlap = incomingEnds.count
  guard maxOverlap > 0 else {
    return .appended(incoming)
  }

  // The hasPrefix checks above handle the common streaming-duplication cases, so this
  // overlap scan is capped to keep long transcript rebuilds bounded.
  for length in stride(from: maxOverlap, through: 1, by: -1) {
    let existingSuffix = existingOverlapWindow[windowStarts[length - 1]...]
    let incomingPrefix = incoming[..<incomingEnds[length - 1]]
    if existingSuffix == incomingPrefix {
      let suffix = String(incoming[incomingEnds[length - 1]...])
      return suffix.isEmpty ? .unchanged : .appended(suffix)
    }
  }

  return .appended(incoming)
}

/// True only when `needle` provably does not occur in `haystack` under the
/// canonical-equivalence matching `range(of:)` uses, decided on UTF-8 bytes.
///
/// When the needle is ASCII, any haystack range canonically equal to it
/// decomposes to that same ASCII, so it is either the same bytes or contains
/// one of the three characters whose canonical decomposition is ASCII
/// (KELVIN SIGN, GREEK QUESTION MARK, GREEK VARIA). With none of those in the
/// haystack, a byte miss is a canonical miss. Any other shape returns false
/// ("unknown") and the caller runs the real search.
private func workStreamingBytesProveAbsent(_ needle: Substring, in haystack: Substring) -> Bool {
  let proven: Bool? = needle.utf8.withContiguousStorageIfAvailable { needleBytes -> Bool in
    guard !needleBytes.isEmpty, needleBytes.allSatisfy({ $0 < 0x80 }) else { return false }
    return haystack.utf8.withContiguousStorageIfAvailable { haystackBytes -> Bool in
      guard let haystackBase = haystackBytes.baseAddress, let needleBase = needleBytes.baseAddress else {
        return false
      }
      if workStreamingContainsBytes(haystackBase, haystackBytes.count, [0xE2, 0x84, 0xAA])
        || workStreamingContainsBytes(haystackBase, haystackBytes.count, [0xCD, 0xBE])
        || workStreamingContainsBytes(haystackBase, haystackBytes.count, [0xE1, 0xBF, 0xAF]) {
        return false
      }
      return memmem(haystackBase, haystackBytes.count, needleBase, needleBytes.count) == nil
    } ?? false
  }
  return proven ?? false
}

private func workStreamingContainsBytes(_ base: UnsafePointer<UInt8>, _ count: Int, _ pattern: [UInt8]) -> Bool {
  pattern.withUnsafeBufferPointer { patternBytes in
    memmem(base, count, patternBytes.baseAddress!, patternBytes.count) != nil
  }
}

/// `text.suffix(count)` without walking the string when it cannot be longer
/// than `count` characters (a character is at least one UTF-8 byte).
private func workStreamingSuffix(_ text: String, _ count: Int) -> Substring {
  text.utf8.count <= count ? text[...] : text.suffix(count)
}

private func workStreamingTrimmedView(_ text: String) -> Substring {
  var start = text.startIndex
  while start < text.endIndex, text[start].isWhitespace {
    start = text.index(after: start)
  }

  var end = text.endIndex
  while end > start {
    let previous = text.index(before: end)
    guard text[previous].isWhitespace else { break }
    end = previous
  }
  return text[start..<end]
}

func mergeWorkStreamingText(_ existing: String, _ incoming: String) -> String {
  switch workStreamingMergeResult(existing, incoming) {
  case .unchanged:
    return existing
  case .appended(let suffix):
    return existing + suffix
  case .replaced(let text):
    return text
  }
}

/// Applies one live assistant delta while keeping the preview identity cheap.
/// The canonical snapshot fold replaces the revision with a full digest on
/// its next pass; until then, the revision is enough to invalidate the cache
/// without rescanning the whole response on every token batch.
@discardableResult
func workApplyStreamingAssistantText(_ incoming: String, to message: inout WorkChatMessage) -> Bool {
  // Keep the source string scoped to the merge decision. Once the result is
  // known, the append case can mutate `message.markdown` in place instead of
  // retaining an alias and forcing `existing + suffix` to copy the entire
  // response for every token batch.
  let (
    existingCharacterCount,
    existingUTF8Length,
    existingLineCount,
    existingHasCarriageReturn,
    existingContainsFence,
    existingTrailingBacktickRun,
    existingTrailingRegionalIndicatorRun,
    existingLastCharacter,
    mergeResult
  ): (Int, Int, Int, Bool, Bool, Int, Int, Character?, WorkStreamingMergeResult) = {
    let existing = message.markdown
    return (
      message.markdownCharacterCount ?? existing.count,
      message.markdownUTF8Count ?? existing.utf8.count,
      message.markdownLineCount ?? workAssistantMessageLineCount(existing),
      message.markdownHasCarriageReturn ?? existing.contains("\r"),
      message.markdownContainsFence ?? existing.contains("```"),
      message.markdownTrailingBacktickRun ?? workMarkdownTrailingBacktickRun(existing),
      workTrailingRegionalIndicatorRun(existing),
      existing.last,
      workStreamingMergeResult(
        existing,
        incoming,
        existingUTF8Length: message.markdownUTF8Count ?? existing.utf8.count,
        existingTrailingBacktickRun: message.markdownTrailingBacktickRun
          ?? workMarkdownTrailingBacktickRun(existing)
      )
    )
  }()

  switch mergeResult {
  case .unchanged:
    return false
  case .appended(let suffix):
    message.markdown.append(contentsOf: suffix)
  case .replaced(let replacement):
    message.markdown = replacement
  }
  message.markdownRevision &+= 1
  let mergedHasCarriageReturn = existingHasCarriageReturn || incoming.contains("\r")
  message.markdownHasCarriageReturn = mergedHasCarriageReturn
  message.markdownContainsFence = switch mergeResult {
  case .appended:
    existingContainsFence || workStreamingDeltaContainsFence(
      incoming,
      precedingBacktickRun: existingTrailingBacktickRun
    )
  case .replaced:
    message.markdown.contains("```")
  case .unchanged:
    existingContainsFence
  }
  if !mergedHasCarriageReturn, case .appended(let appended) = mergeResult {
    message.markdownUTF8Count = existingUTF8Length + appended.utf8.count
    message.markdownCharacterCount = workStreamingMergedCharacterCount(
      existingLastCharacter: existingLastCharacter,
      existingTrailingRegionalIndicatorRun: existingTrailingRegionalIndicatorRun,
      appended: appended,
      existingCharacterCount: existingCharacterCount
    )
    message.markdownLineCount = existingLineCount + appended.reduce(into: 0) { count, character in
      if character == "\n" { count += 1 }
    }
    if var classifier = message.markdownMonospacedClassifier {
      classifier.append(appended)
      message.markdownMonospacedClassifier = classifier
      message.markdownOpenFenceMarker = classifier.openFenceMarker
    } else {
      let classifier = WorkStreamingMonospacedClassifierState(text: message.markdown)
      message.markdownMonospacedClassifier = classifier
      message.markdownOpenFenceMarker = classifier.openFenceMarker
    }
    message.markdownTrailingBacktickRun = workMarkdownTrailingBacktickRunAfterAppending(
      appended,
      precedingRun: existingTrailingBacktickRun
    )
  } else {
    // Dedup/replay can rewrite rather than append. That path is uncommon, but
    // keeping its counts authoritative is more important than preserving the
    // fast path's assumption.
    let normalized = mergedHasCarriageReturn
      ? message.markdown.replacingOccurrences(of: "\r\n", with: "\n")
      : message.markdown
    message.markdownUTF8Count = message.markdown.utf8.count
    message.markdownCharacterCount = normalized.count
    message.markdownLineCount = workAssistantMessageLineCount(normalized)
    let classifier = WorkStreamingMonospacedClassifierState(text: normalized)
    message.markdownMonospacedClassifier = classifier
    message.markdownOpenFenceMarker = classifier.openFenceMarker
    message.markdownTrailingBacktickRun = workMarkdownTrailingBacktickRun(normalized)
  }
  message.assistantPreview = nil
  return true
}

/// Appending a delta normally makes the grapheme count additive. The only
/// exception is when the first grapheme of that delta joins the previous tail
/// (combining marks, regional-indicator flags, emoji modifiers, or a similar
/// Unicode boundary). Detect that boundary with a tiny string, and pay for a
/// full count only on that uncommon path; the ordinary ASCII stream remains
/// O(delta) with no full-response scan.
private func workStreamingMergedCharacterCount(
  existingLastCharacter: Character?,
  existingTrailingRegionalIndicatorRun: Int,
  appended: String,
  existingCharacterCount: Int
) -> Int {
  guard let existingLast = existingLastCharacter,
        let appendedFirst = appended.first
  else {
    return existingCharacterCount + appended.count
  }

  let existingTail = String(existingLast)
  // `String.first` is a grapheme, not a scalar. A delta beginning with an
  // odd run of regional indicators can therefore start with a paired
  // `Character` even though its first scalar still needs to pair with the
  // previous message tail. Handle that boundary explicitly before the
  // general combining-mark/emoji check below.
  if existingTrailingRegionalIndicatorRun % 2 == 1,
     let appendedFirstScalar = appended.unicodeScalars.first,
     workIsRegionalIndicator(appendedFirstScalar) {
    // Swift groups regional indicators in pairs. When the existing run is
    // odd, the incoming run only reduces the grapheme delta by one when it is
    // odd too; an even incoming run simply pairs with the existing singleton
    // and leaves the incoming grapheme count additive.
    let incomingRegionalIndicatorRun = workLeadingRegionalIndicatorRun(in: appended)
    if incomingRegionalIndicatorRun % 2 == 1 {
      return existingCharacterCount + appended.count - 1
    }
  }

  let appendedHead = String(appendedFirst)
  let detachedBoundaryCount = existingTail.count + appendedHead.count
  let mergedBoundaryCount = (existingTail + appendedHead).count
  guard mergedBoundaryCount < detachedBoundaryCount else {
    return existingCharacterCount + appended.count
  }

  // The prefix is the only part whose grapheme segmentation can change when
  // it is joined to the existing message tail. Preserve the already-counted
  // prefix and replace that one boundary cluster with its authoritative count.
  return existingCharacterCount - 1
    + (existingTail + appended).count
}

private func workTrailingRegionalIndicatorRun(_ text: String) -> Int {
  var count = 0
  for scalar in text.unicodeScalars.reversed() {
    guard workIsRegionalIndicator(scalar) else { break }
    count += 1
  }
  return count
}

private func workLeadingRegionalIndicatorRun(in text: String) -> Int {
  var count = 0
  for scalar in text.unicodeScalars {
    guard workIsRegionalIndicator(scalar) else { break }
    count += 1
  }
  return count
}

private func workIsRegionalIndicator(_ scalar: UnicodeScalar?) -> Bool {
  guard let scalar else { return false }
  return (0x1F1E6...0x1F1FF).contains(scalar.value)
}

private func workMarkdownTrailingBacktickRunAfterAppending(_ appended: String, precedingRun: Int) -> Int {
  var count = precedingRun
  for character in appended {
    if character == "`" {
      count += 1
    } else {
      count = 0
    }
  }
  return count
}

private func workMarkdownLeadingBacktickRun(_ text: String) -> Int {
  var count = 0
  for character in text {
    guard character == "`" else { break }
    count += 1
  }
  return count
}

private func workStreamingDeltaContainsFence(_ incoming: String, precedingBacktickRun: Int) -> Bool {
  var run = precedingBacktickRun
  for character in incoming {
    if character == "`" {
      run += 1
      if run >= 3 { return true }
    } else {
      run = 0
    }
  }
  return false
}

private func workStreamingExistingOnlyAddsRepeatedIncomingTail(existing: String, incoming: String) -> Bool {
  guard existing.count > incoming.count else { return false }
  let extraStart = existing.index(existing.startIndex, offsetBy: incoming.count)
  let extra = String(existing[extraStart...])
  let extraWords = workStreamingNormalizedWords(extra)
  guard !extraWords.isEmpty, extraWords.count <= 24 else { return false }

  let incomingWords = workStreamingNormalizedWords(incoming)
  guard !incomingWords.isEmpty else { return false }

  let maxPhraseLength = min(extraWords.count, incomingWords.count, 12)
  guard maxPhraseLength > 0 else { return false }

  for phraseLength in 1...maxPhraseLength where extraWords.count % phraseLength == 0 {
    let phrase = Array(extraWords.prefix(phraseLength))
    guard phrase.count >= 2 || phrase.first?.count ?? 0 >= 4 else { continue }
    guard Array(incomingWords.suffix(phraseLength)) == phrase else { continue }

    var index = phraseLength
    var repeatsIncomingTail = true
    while index < extraWords.count {
      let end = index + phraseLength
      guard Array(extraWords[index..<end]) == phrase else {
        repeatsIncomingTail = false
        break
      }
      index = end
    }
    if repeatsIncomingTail { return true }
  }

  return false
}

private func workStreamingNormalizedWords(_ text: String) -> [String] {
  text
    .lowercased()
    .split { scalar in
      !scalar.isLetter && !scalar.isNumber
    }
    .map(String.init)
}

private func mergeWorkStreamingReplayText(existing: String, incoming: String) -> String? {
  let incomingCount = incoming.count
  guard incomingCount >= workStreamingMergeMinimumReplayAnchorLength else {
    return nil
  }

  let searchableExisting = workStreamingSuffix(existing, workStreamingMergeReplaySearchWindowCharacters)
  // `min(min(incomingCount, windowCount), 512)` without counting all 12k
  // characters of the window: only whether it reaches the cap matters.
  let anchorCap = min(incomingCount, workStreamingMergeMaxScanCharacters)
  let windowReachesCap = searchableExisting.index(
    searchableExisting.startIndex,
    offsetBy: anchorCap,
    limitedBy: searchableExisting.endIndex
  ) != nil
  let maxAnchorLength = windowReachesCap ? anchorCap : searchableExisting.count
  guard maxAnchorLength >= workStreamingMergeMinimumReplayAnchorLength else { return nil }

  var anchorLengths = [maxAnchorLength]
  anchorLengths.append(contentsOf: workStreamingMergeReplayAnchorLengths.filter {
    $0 < maxAnchorLength && $0 >= workStreamingMergeMinimumReplayAnchorLength
  })

  // Every anchor is a prefix of `incoming`, and a text that contains a longer
  // prefix contains each shorter one at the same position. So when the
  // shortest anchor is absent, none of the longer searches can match: one
  // search instead of up to seven over a 12k-character window.
  if let shortest = anchorLengths.last {
    let shortestAnchor = incoming.prefix(shortest)
    if workStreamingBytesProveAbsent(shortestAnchor, in: searchableExisting)
      || searchableExisting.range(of: shortestAnchor, options: [.backwards]) == nil {
      return nil
    }
  }

  for length in anchorLengths {
    let incomingAnchor = incoming.prefix(length)
    guard let anchorRange = searchableExisting.range(of: incomingAnchor, options: [.backwards]) else {
      continue
    }

    let existingReplayTail = searchableExisting[anchorRange.lowerBound...]
    if incoming.hasPrefix(existingReplayTail) {
      return String(existing[..<anchorRange.lowerBound]) + incoming
    }
    if existingReplayTail.hasPrefix(incoming) {
      return existing
    }
  }

  return nil
}

private func workStreamingTextHasMultiwordReplayShape(_ text: String) -> Bool {
  guard text.count >= workStreamingMergeMinimumRepeatedTailLength else { return false }
  return text.range(of: #"\S\s+\S"#, options: .regularExpression) != nil
}

private func workStreamingTextByCollapsingRepeatedTail(_ text: String) -> String {
  guard text.count >= workStreamingMergeMinimumRepeatedTailLength * 2 else { return text }

  let tailWindow = String(text.suffix(workStreamingMergeRepeatedTailWindowCharacters))
  let collapsedTail = workStreamingTextTailRemovingAdjacentRepeats(tailWindow)
  guard collapsedTail.count < tailWindow.count else { return text }

  let prefix = text.dropLast(tailWindow.count)
  return String(prefix) + collapsedTail
}

private func workStreamingTextByCollapsingRepeatedTailReplay(_ text: String) -> String {
  var result = workStreamingTextByCollapsingRepeatedTail(text)
  var changed = true

  while changed {
    changed = false
    // Only the last 24 words are ever compared (12-word phrase, twice), and
    // `min(12, count / 2)` reads the same whether `count` is the total or that
    // capped tail: scanning the whole response for words was O(response).
    let words = workStreamingTrailingWordsWithRanges(result, limit: 24)
    let maxPhraseLength = min(12, words.count / 2)
    guard maxPhraseLength >= 2 else { break }

    for phraseLength in 2...maxPhraseLength {
      let tailStart = words.count - phraseLength
      let previousStart = tailStart - phraseLength
      let tailWords = words[tailStart..<words.count].map(\.word)
      let previousWords = words[previousStart..<tailStart].map(\.word)
      guard tailWords == previousWords else { continue }

      let tailRange = words[tailStart].range.lowerBound..<words[words.count - 1].range.upperBound
      let tailText = String(result[tailRange])
      guard tailText.count >= 12 else { continue }

      var removalStart = tailRange.lowerBound
      while removalStart > result.startIndex {
        let previous = result.index(before: removalStart)
        guard result[previous].isWhitespace else { break }
        removalStart = previous
      }
      result.removeSubrange(removalStart..<result.endIndex)
      changed = true
      break
    }
  }

  return result
}

/// The last `limit` words of `text` in reading order: the same maximal
/// letter/number runs a forward scan finds, found from the end.
private func workStreamingTrailingWordsWithRanges(
  _ text: String,
  limit: Int
) -> [(word: String, range: Range<String.Index>)] {
  var reversedWords: [(word: String, range: Range<String.Index>)] = []
  var cursor = text.endIndex
  func isWordCharacter(_ index: String.Index) -> Bool {
    text[index].isLetter || text[index].isNumber
  }
  while cursor > text.startIndex, reversedWords.count < limit {
    while cursor > text.startIndex, !isWordCharacter(text.index(before: cursor)) {
      cursor = text.index(before: cursor)
    }
    guard cursor > text.startIndex else { break }
    let end = cursor
    while cursor > text.startIndex, isWordCharacter(text.index(before: cursor)) {
      cursor = text.index(before: cursor)
    }
    let range = cursor..<end
    reversedWords.append((word: text[range].lowercased(), range: range))
  }
  return reversedWords.reversed()
}

private func workStreamingTextTailRemovingAdjacentRepeats(_ text: String) -> String {
  var result = text
  var changed = true

  while changed {
    changed = false
    let count = result.count
    let maxLength = min(count / 2, workStreamingMergeMaxScanCharacters)
    guard maxLength >= workStreamingMergeMinimumRepeatedTailLength else { break }

    // `backStarts[k - 1]` is `index(endIndex, offsetBy: -k)`, walked once
    // instead of twice per candidate length. `2 * maxLength <= count`, so
    // every lookup below is in range (the old `limitedBy` never tripped).
    var backStarts: [String.Index] = []
    backStarts.reserveCapacity(maxLength * 2)
    var cursor = result.endIndex
    while backStarts.count < maxLength * 2, cursor > result.startIndex {
      cursor = result.index(before: cursor)
      backStarts.append(cursor)
    }

    for length in stride(from: maxLength, through: workStreamingMergeMinimumRepeatedTailLength, by: -1) {
      let suffixStart = backStarts[length - 1]
      guard 2 * length <= backStarts.count else { continue }
      let previousStart = backStarts[2 * length - 1]
      let previous = result[previousStart..<suffixStart]
      let suffix = result[suffixStart..<result.endIndex]
      guard previous == suffix,
            workStreamingTextHasMultiwordReplayShape(String(suffix))
      else { continue }

      result.removeSubrange(suffixStart..<result.endIndex)
      changed = true
      break
    }
  }

  return result
}

func workChatEnvelopeOrderedBefore(_ lhs: WorkChatEnvelope, _ rhs: WorkChatEnvelope) -> Bool {
  if let lhsSequence = lhs.sequence,
     let rhsSequence = rhs.sequence,
     lhsSequence != rhsSequence {
    return lhsSequence < rhsSequence
  }
  if lhs.timestamp != rhs.timestamp {
    return lhs.timestamp < rhs.timestamp
  }
  return (lhs.sequence ?? 0) < (rhs.sequence ?? 0)
}

func makeWorkChatTranscript(from entries: [AgentChatEventEnvelope]) -> [WorkChatEnvelope] {
  let parentItemIds = workSubagentParentItemIds(from: entries)
  let childItemIds = workSubagentChildItemIds(from: entries, parentItemIds: parentItemIds)
  return entries.compactMap { entry in
    guard !isSubagentTranscriptEnvelope(entry) else { return nil }
    guard !isSubagentChildWorkEvent(entry.event, parentItemIds: parentItemIds, childItemIds: childItemIds) else {
      return nil
    }
    return makeWorkChatEnvelope(from: entry)
  }
  .sorted(by: workChatEnvelopeOrderedBefore)
}

/// One wire envelope as a `WorkChatEnvelope`, with no filtering. Shared by the
/// whole-window builder above and the thread engine's incremental fold.
func makeWorkChatEnvelope(from entry: AgentChatEventEnvelope) -> WorkChatEnvelope {
  var event = makeWorkChatEvent(from: entry.event)
  if case .contextCompact(let summary, let running, let post, let turn, let id) = event {
    // Same flattening as workContextCompactSummary(from:): a failure message must not start a fake structured line.
    let details = [entry.compactionAccountLabel.map { "account:\($0)" }, entry.compactionFailDetail.map { "failure:" + $0.components(separatedBy: .newlines).joined(separator: " ") }, entry.compactionSummary.map { "summary:\($0)" }].compactMap { $0 }
    event = .contextCompact(summary: ([summary].compactMap { $0 } + details).joined(separator: "\n"), isInProgress: running, postTokens: post, turnId: turn, compactionId: id)
  }
  var envelope = WorkChatEnvelope(
    sessionId: entry.sessionId,
    timestamp: entry.timestamp,
    sequence: entry.sequence,
    event: event,
    textPhase: agentChatEventTextPhase(entry.event),
    subagentTaskType: entry.subagentTaskType,
    subagentProvider: entry.subagentProvider,
    subagentCommand: entry.subagentCommand,
    subagentSpawnKind: entry.subagentSpawnKind,
    subagentParentAgentId: entry.subagentParentAgentId,
    subagentSpawnDepth: entry.subagentSpawnDepth,
    subagentResourceLinks: entry.subagentResourceLinks ?? [],
    subagentResumed: entry.subagentResumed,
    subagentReadOnly: entry.subagentReadOnly,
    apiErrorStatus: entry.apiErrorStatus,
    isLegacySubagentCompletedFrame: entry.isLegacySubagentCompletedFrame,
    stopSource: entry.stopSource,
    stopReason: entry.stopReason,
    toolResultFullBytes: entry.toolResultFullBytes,
    commandLifecycleStatus: {
      guard case .commandLifecycle(_, let status, _, _, _) = entry.event else { return nil }
      return status
    }(),
    commandLifecycleSteerId: {
      guard case .commandLifecycle(_, _, _, let steerId, _) = entry.event else { return nil }
      return steerId
    }(),
    sourceOffset: entry.sourceOffset
  )
  envelope.userMessageWrittenByAde = entry.userMessageWrittenByAde
  envelope.userMessageFromSideChat = entry.userMessageFromSideChat
  envelope.userMessageAdeReason = entry.userMessageAdeReason
  envelope.userMessageAdeReasonLabel = entry.userMessageAdeReasonLabel
  envelope.statusSilentTurn = entry.statusSilentTurn
  envelope.userMessageGuestAuthorName = entry.userMessageGuestAuthorName
  envelope.userMessageBotAuthor = entry.userMessageBotAuthor
  envelope.userMessageIsRecoveryHandOff = entry.userMessageIsRecoveryHandOff
  envelope.userMessageIsRestartResume = entry.userMessageIsRestartResume
  envelope.userMessageClientSendId = entry.userMessageClientSendId
  envelope.userMessageReactionKey = entry.userMessageReactionKey
  if case .text(_, let messageId, let turnId, let itemId, let phase, let replyTo) = entry.event {
    envelope.assistantMessageReactionKey = workAssistantMessageReactionKey(messageId: messageId, itemId: itemId, turnId: turnId, phase: phase)
    envelope.assistantReplyTo = replyTo
    envelope.threadCommentMessageKey = workThreadCommentMessageKey(messageId: messageId, turnId: turnId, itemId: itemId)
  }
  envelope.omittedRowOffset = entry.omittedRowOffset
  if case .systemNotice(_, _, let detail, _, _) = entry.event {
    envelope.continuityNotice = workContinuityNotice(from: detail)
  }
  if case .error(_, _, _, _, let errorInfo) = entry.event {
    envelope.signedOutAgent = workSignedOutAgent(errorInfo)
  }
  return envelope
}

/// The subagent filter of `makeWorkChatTranscript`, kept as state so a log can
/// be folded one batch at a time.
///
/// The whole-window builder decides with every event in view: a parent id
/// named anywhere hides every child, including children that arrived first.
/// Folding in batches, a batch can name a parent (or a child item id) that an
/// already-admitted event referenced. `admit` reports that case by returning
/// nil, and the caller refolds the whole log; otherwise the result is exactly
/// what the whole-window builder would have kept for these events.
struct WorkSubagentTranscriptFilter {
  private(set) var parentItemIds: Set<String> = []
  private(set) var childItemIds: Set<String> = []
  /// `parentItemId`s carried by events that were admitted.
  private var admittedParentReferences: Set<String> = []
  /// `itemId`s of events that were admitted.
  private var admittedItemIds: Set<String> = []

  mutating func reset() {
    self = WorkSubagentTranscriptFilter()
  }

  /// Admitted events in input order, or nil when the batch retroactively hides
  /// an event admitted earlier (the caller must refold from scratch).
  mutating func admit(_ entries: [AgentChatEventEnvelope]) -> [AgentChatEventEnvelope]? {
    let batchParents = workSubagentParentItemIds(from: entries)
    let newParents = batchParents.subtracting(parentItemIds)
    if !newParents.isDisjoint(with: admittedParentReferences) { return nil }
    var parents = parentItemIds
    parents.formUnion(newParents)
    let batchChildren = workSubagentChildItemIds(from: entries, parentItemIds: parents)
    let newChildren = batchChildren.subtracting(childItemIds)
    if !newChildren.isDisjoint(with: admittedItemIds) { return nil }
    parentItemIds = parents
    childItemIds.formUnion(newChildren)

    var admitted: [AgentChatEventEnvelope] = []
    admitted.reserveCapacity(entries.count)
    for entry in entries {
      guard !isSubagentTranscriptEnvelope(entry) else { continue }
      guard !isSubagentChildWorkEvent(entry.event, parentItemIds: parentItemIds, childItemIds: childItemIds) else {
        continue
      }
      let ids = workEventItemAndParentIds(entry.event)
      if let parent = ids.parentItemId { admittedParentReferences.insert(parent) }
      if let item = ids.itemId { admittedItemIds.insert(item) }
      admitted.append(entry)
    }
    return admitted
  }
}

private func agentChatEventTextPhase(_ event: AgentChatEvent) -> String? {
  guard case .text(_, _, _, _, let phase, _) = event else { return nil }
  return phase
}

private func isSubagentTranscriptEnvelope(_ entry: AgentChatEventEnvelope) -> Bool {
  let target = entry.provenance?.targetKind?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return target == "codex_subagent" || target == "subagent"
}

private func normalizedWorkEventId(_ value: String?) -> String? {
  let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}

private func workSubagentParentItemId(_ event: AgentChatEvent) -> String? {
  switch event {
  case .subagentStarted(_, _, _, _, let parentAgentId, let parentToolUseId, _, _, _, _, _, _),
       .subagentProgress(_, _, _, let parentAgentId, let parentToolUseId, _, _, _, _, _, _, _, _),
       .subagentResult(_, _, _, let parentAgentId, let parentToolUseId, _, _, _, _, _, _, _, _, _):
    return normalizedWorkEventId(parentToolUseId) ?? normalizedWorkEventId(parentAgentId)
  default:
    return nil
  }
}

private func workSubagentParentItemIds(from entries: [AgentChatEventEnvelope]) -> Set<String> {
  Set(entries.compactMap { entry in
    guard !isSubagentTranscriptEnvelope(entry) else { return nil }
    return workSubagentParentItemId(entry.event)
  })
}

private func workEventItemAndParentIds(_ event: AgentChatEvent) -> (itemId: String?, parentItemId: String?) {
  switch event {
  case .toolCall(_, _, let itemId, _, let parentItemId, _),
       .toolResult(_, _, let itemId, _, let parentItemId, _, _, _, _):
    return (normalizedWorkEventId(itemId), normalizedWorkEventId(parentItemId))
  case .command(_, _, _, let itemId, _, _, _, _, _),
       .fileChange(_, _, _, let itemId, _, _, _),
       .webSearch(_, _, _, _, _, let itemId, _, _, _):
    return (normalizedWorkEventId(itemId), nil)
  case .approvalRequest(let itemId, let logicalItemId, _, _, _, _):
    return (normalizedWorkEventId(itemId) ?? normalizedWorkEventId(logicalItemId), nil)
  case .structuredQuestion(_, _, let itemId, _),
       .pendingInputResolved(let itemId, _, _):
    return (normalizedWorkEventId(itemId), nil)
  default:
    return (nil, nil)
  }
}

private func workSubagentChildItemIds(
  from entries: [AgentChatEventEnvelope],
  parentItemIds: Set<String>
) -> Set<String> {
  guard !parentItemIds.isEmpty else { return [] }
  var childIds = Set<String>()
  for entry in entries where !isSubagentTranscriptEnvelope(entry) {
    let ids = workEventItemAndParentIds(entry.event)
    if let parentItemId = ids.parentItemId,
       let itemId = ids.itemId,
       parentItemIds.contains(parentItemId) {
      childIds.insert(itemId)
    }
  }
  return childIds
}

private func isSubagentChildWorkEvent(
  _ event: AgentChatEvent,
  parentItemIds: Set<String>,
  childItemIds: Set<String>
) -> Bool {
  let ids = workEventItemAndParentIds(event)
  if let parentItemId = ids.parentItemId, parentItemIds.contains(parentItemId) {
    return true
  }
  if let itemId = ids.itemId, childItemIds.contains(itemId) {
    return true
  }
  return false
}

/// Drop stale queued `user_message` rows once the same steerId has graduated
/// to a settled row, been resolved by a steer system notice, or has
/// a non-queued Claude command lifecycle frame.
func pruneResolvedQueuedSteerEnvelopes(_ transcript: [WorkChatEnvelope]) -> [WorkChatEnvelope] {
  guard !transcript.isEmpty else { return transcript }
  var resolvedSteerIds = Set<String>()
  var queuedSteerIdsByText: [String: Set<String>] = [:]
  var awaitingEchoByText: [String: Set<String>] = [:]
  for envelope in sortedWorkChatEnvelopes(transcript) {
    // `status` is required on a `command_lifecycle` frame. An absent one is an
    // off-contract host, and treating "unknown" as "no longer queued" would
    // drop a steer row the user can still see is waiting.
    if let steerId = envelope.commandLifecycleSteerId,
       let status = envelope.commandLifecycleStatus,
       status != "queued" {
      resolvedSteerIds.insert(steerId)
    }
    switch envelope.event {
    case .userMessage(let text, _, _, let steerId, let deliveryState, _):
      if let steerId, deliveryState == "queued" {
        let normalizedText = normalizedQueuedSteerText(text)
        if !normalizedText.isEmpty {
          queuedSteerIdsByText[normalizedText, default: []].insert(steerId)
        }
      } else {
        // A settled row graduates at most ONE queued steer.
        // Prefer the exact steerId match; only fall back to text (consuming a
        // single queued id) so duplicate prompts don't clear multiple pending
        // steers at once.
        if steerId != nil, !isSettledSteerDeliveryState(deliveryState) {
          // Not final: a refused Cursor/OpenCode inline steer comes back as
          // `queued` on the same steerId, and that row must survive.
          continue
        }
        let normalizedText = normalizedQueuedSteerText(text)
        if let steerId {
          let alreadySettled = !resolvedSteerIds.insert(steerId).inserted
          awaitingEchoByText.removeSteerId(steerId)
          if !normalizedText.isEmpty {
            if queuedSteerIdsByText[normalizedText]?.contains(steerId) == true {
              queuedSteerIdsByText[normalizedText]?.remove(steerId)
            } else if !alreadySettled, let consumed = queuedSteerIdsByText[normalizedText]?.first {
              resolvedSteerIds.insert(consumed)
              queuedSteerIdsByText[normalizedText]?.remove(consumed)
            }
          }
        } else if !normalizedText.isEmpty, awaitingEchoByText[normalizedText]?.isEmpty == false {
          awaitingEchoByText[normalizedText]?.removeFirst()
        } else if !normalizedText.isEmpty, let consumed = queuedSteerIdsByText[normalizedText]?.first {
          resolvedSteerIds.insert(consumed)
          queuedSteerIdsByText[normalizedText]?.remove(consumed)
        }
      }
    case .systemNotice(let kind, let message, let detail, _, _) where workIsRestoredQueueRecovery(kind: kind, message: message):
      for steer in workRestoredQueueSteers(from: detail) {
        resolvedSteerIds.remove(steer.steerId)
        let normalizedText = normalizedQueuedSteerText(steer.text)
        if !normalizedText.isEmpty {
          queuedSteerIdsByText[normalizedText, default: []].insert(steer.steerId)
        }
      }
    case .systemNotice(_, let message, _, _, let steerId):
      if let steerId, workSystemNoticeResolvesQueuedSteer(message) {
        resolvedSteerIds.insert(steerId)
        queuedSteerIdsByText.settleSteerId(steerId, message: message, awaitingEcho: &awaitingEchoByText)
      }
    default:
      continue
    }
  }
  guard !resolvedSteerIds.isEmpty else { return transcript }
  return transcript.filter { envelope in
    guard case .userMessage(_, _, _, let steerId, let deliveryState, _) = envelope.event,
          let steerId,
          deliveryState == "queued",
          resolvedSteerIds.contains(steerId)
    else { return true }
    return false
  }
}

func mergeWorkChatTranscripts(base: [WorkChatEnvelope], live: [WorkChatEnvelope]) -> [WorkChatEnvelope] {
  guard !live.isEmpty else { return base }

  var merged: [WorkChatEnvelope] = []
  merged.reserveCapacity(base.count + live.count)
  var indexByKey: [String: Int] = [:]

  for envelope in base + live {
    let key = workChatEnvelopeMergeKey(envelope)
    if let existing = indexByKey[key] {
      merged[existing] = mergedWorkChatEnvelope(existing: merged[existing], incoming: envelope)
    } else {
      indexByKey[key] = merged.count
      merged.append(envelope)
    }
  }

  return merged.sorted { lhs, rhs in
    if lhs.timestamp == rhs.timestamp {
      return (lhs.sequence ?? 0) < (rhs.sequence ?? 0)
    }
    return lhs.timestamp < rhs.timestamp
  }
}

func appendWorkChatTranscripts(base: [WorkChatEnvelope], live: [WorkChatEnvelope]) -> [WorkChatEnvelope] {
  var keyIndex: WorkChatTranscriptKeyIndex?
  return appendWorkChatTranscriptsTracked(base: base, live: live, keyIndex: &keyIndex).transcript
}

/// Merge-key lookup for a transcript, kept across appends by the thread engine
/// so an append does not rebuild the merge key (which embeds full tool output)
/// of every envelope already held. Buckets by key hash; a hit is confirmed by
/// comparing the candidate's full key, so it answers exactly what a
/// `[key: index]` map built in order would (the last index with the key).
struct WorkChatTranscriptKeyIndex {
  private var indicesByHash: [Int: [Int]] = [:]

  init(_ transcript: [WorkChatEnvelope]) {
    indicesByHash.reserveCapacity(transcript.count)
    for (index, envelope) in transcript.enumerated() {
      insert(workChatEnvelopeMergeKey(envelope), at: index)
    }
  }

  mutating func insert(_ key: String, at index: Int) {
    indicesByHash[key.hashValue, default: []].append(index)
  }

  func index(of key: String, in transcript: [WorkChatEnvelope]) -> Int? {
    guard let candidates = indicesByHash[key.hashValue] else { return nil }
    for index in candidates.reversed() where index < transcript.count {
      if workChatEnvelopeMergeKey(transcript[index]) == key { return index }
    }
    return nil
  }
}

/// `appendWorkChatTranscripts`, also reporting the first index whose envelope
/// changed (`base.count` for a pure append, 0 after a re-sort) and keeping
/// `keyIndex` valid for the result (nil after a re-sort; built on demand).
func appendWorkChatTranscriptsTracked(
  base: [WorkChatEnvelope],
  live: [WorkChatEnvelope],
  keyIndex: inout WorkChatTranscriptKeyIndex?
) -> (transcript: [WorkChatEnvelope], firstChangedIndex: Int) {
  guard !live.isEmpty else { return (base, base.count) }

  var merged = base
  merged.reserveCapacity(base.count + live.count)
  var index = keyIndex ?? WorkChatTranscriptKeyIndex(base)
  var firstChangedIndex = base.count

  var needsSort = false
  for envelope in live {
    let key = workChatEnvelopeMergeKey(envelope)
    if let existing = index.index(of: key, in: merged) {
      let previous = merged[existing]
      let next = mergedWorkChatEnvelope(existing: previous, incoming: envelope)
      merged[existing] = next
      firstChangedIndex = min(firstChangedIndex, existing)
      // Only a merge that moved the envelope's ordering key can unsort the
      // transcript. A streaming text delta keeps the earlier fragment's key,
      // and re-sorting an already sorted transcript (a stable sort) returns
      // it unchanged — but cost O(n log n) per delta and reported the whole
      // transcript as changed.
      if next.timestamp != previous.timestamp || next.sequence != previous.sequence {
        needsSort = true
      }
      continue
    }

    if let last = merged.last, !workChatEnvelopeSortPrecedesOrMatches(last, envelope) {
      needsSort = true
    }
    index.insert(key, at: merged.count)
    merged.append(envelope)
  }

  guard needsSort else {
    keyIndex = index
    return (merged, firstChangedIndex)
  }
  keyIndex = nil
  let sorted = merged.sorted { lhs, rhs in
    if lhs.timestamp == rhs.timestamp {
      return (lhs.sequence ?? 0) < (rhs.sequence ?? 0)
    }
    return lhs.timestamp < rhs.timestamp
  }
  return (sorted, 0)
}

private func workChatEnvelopeSortPrecedesOrMatches(_ lhs: WorkChatEnvelope, _ rhs: WorkChatEnvelope) -> Bool {
  if lhs.timestamp == rhs.timestamp {
    return (lhs.sequence ?? 0) <= (rhs.sequence ?? 0)
  }
  return lhs.timestamp <= rhs.timestamp
}

private func mergedWorkChatEnvelope(existing: WorkChatEnvelope, incoming: WorkChatEnvelope) -> WorkChatEnvelope {
  switch (existing.event, incoming.event) {
  case (
    .assistantText(let existingText, let existingTurnId, let existingItemId),
    .assistantText(let incomingText, let incomingTurnId, let incomingItemId)
  ):
    guard assistantTextPhasesAllowMerge(existing.textPhase, incoming.textPhase) else { return incoming }
    // Keep the earlier envelope's ordering key so a stable-key assistant message
    // doesn't jump to the latest fragment position when the transcript is sorted,
    // which would reorder the visible timeline around tool/status events.
    let keepExistingOrder = workChatEnvelopeSortPrecedesOrMatches(existing, incoming)
    var merged = WorkChatEnvelope(
      sessionId: incoming.sessionId,
      timestamp: keepExistingOrder ? existing.timestamp : incoming.timestamp,
      sequence: keepExistingOrder ? existing.sequence : incoming.sequence,
      event: .assistantText(
        text: mergeWorkStreamingText(existingText, incomingText),
        turnId: incomingTurnId ?? existingTurnId,
        itemId: incomingItemId ?? existingItemId
      ),
      textPhase: incoming.textPhase ?? existing.textPhase
    )
    // The reply's first fragment names it, as on desktop.
    merged.assistantMessageReactionKey = existing.assistantMessageReactionKey ?? incoming.assistantMessageReactionKey
    merged.assistantReplyTo = existing.assistantReplyTo ?? incoming.assistantReplyTo
    merged.threadCommentMessageKey = existing.threadCommentMessageKey ?? incoming.threadCommentMessageKey
    return merged
  default:
    return incoming
  }
}

enum WorkPendingInputItem: Identifiable, Equatable {
  case approval(WorkPendingApprovalModel)
  case question(WorkPendingQuestionModel)
  case permission(WorkPendingPermissionModel)
  /// Plan-approval gate — agent finished planning and is waiting for
  /// Approve & Implement or Reject & Revise before acting.
  case planApproval(WorkPendingPlanApprovalModel)
  case modelSelection(WorkPendingModelSelectionModel)

  var id: String {
    switch self {
    case .approval(let model): return "approval:\(model.id)"
    case .question(let model): return "question:\(model.id)"
    case .permission(let model): return "permission:\(model.id)"
    case .planApproval(let model): return "plan-approval:\(model.id)"
    case .modelSelection(let model): return "model-selection:\(model.id)"
    }
  }

  var itemId: String {
    switch self {
    case .approval(let model): return model.id
    case .question(let model): return model.id
    case .permission(let model): return model.id
    case .planApproval(let model): return model.id
    case .modelSelection(let model): return model.id
    }
  }

  /// Codex steering (`blocking: false`) keeps the composer open. Everything else gates it.
  var blocksComposer: Bool {
    switch self {
    case .question(let model):
      return model.blocking
    case .approval, .permission, .planApproval, .modelSelection:
      return true
    }
  }
}

/// Title stated by the host for a plain approval gate, if any. Read from the
/// approval detail's `request.title`, which is where every provider that names
/// its ask puts it. Returns nil (not an empty string) when absent, so the card
/// falls back to its generic "Approval" header.
func workPendingApprovalTitle(detail: String?) -> String? {
  guard let detailObject = workJSONObject(from: detail) else { return nil }
  let request = detailObject["request"] as? [String: Any] ?? [:]
  return optionalString(request["title"]) ?? optionalString(detailObject["title"])
}

/// True when an approval-wrapped question is the host's own ask-user gate, which
/// is the only wrapper that also emits a raw `tool_call` for the same ask. Any
/// other question that happens to share its text is a different gate and must
/// not suppress anything.
func workPendingQuestionWrapsAskUserTool(detail: String?) -> Bool {
  guard let detailObject = workJSONObject(from: detail) else { return false }
  let request = detailObject["request"] as? [String: Any] ?? [:]
  let metadata = request["providerMetadata"] as? [String: Any] ?? [:]
  let sourceId = optionalString(metadata["sourceId"]) ?? optionalString(detailObject["sourceId"])
  guard let sourceId else { return false }
  return isQuestionInputToolName(sourceId)
}

/// Asking provider for a pending gate, when the payload carries one. Only the
/// question and plan-approval kinds do; approval/permission/model-selection fall
/// back to the session provider at the call site.
func workPendingInputProvider(_ item: WorkPendingInputItem) -> String? {
  switch item {
  case .question(let model):
    let source = model.source?.trimmingCharacters(in: .whitespacesAndNewlines)
    return source?.isEmpty == false ? source : nil
  case .planApproval(let model):
    let source = model.source.trimmingCharacters(in: .whitespacesAndNewlines)
    return source.isEmpty ? nil : source
  case .approval, .permission, .modelSelection:
    return nil
  }
}

/// One-line label for the minimized pending-input pill. Must say what is being
/// asked, not just that something is — a generic "1 request" pill is exactly the
/// kind of thing users learn to ignore.
func workPendingInputCollapsedSummary(_ item: WorkPendingInputItem) -> String {
  func firstNonEmpty(_ candidates: [String?]) -> String? {
    for candidate in candidates {
      let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines)
      if let trimmed, !trimmed.isEmpty { return trimmed }
    }
    return nil
  }

  switch item {
  case .question(let model):
    return firstNonEmpty([model.primary.header, model.question, model.title, model.body])
      ?? "Waiting on your answer"
  case .planApproval(let model):
    return firstNonEmpty([model.title]) ?? "Plan ready for review"
  case .approval(let model):
    return firstNonEmpty([model.title, model.description, model.detail]) ?? "Approval requested"
  case .permission(let model):
    let tool = model.tool.trimmingCharacters(in: .whitespacesAndNewlines)
    if !tool.isEmpty { return "Permission: \(tool)" }
    return firstNonEmpty([model.description, model.detail]) ?? "Permission requested"
  case .modelSelection(let model):
    return model.title
  }
}

struct WorkPendingSteerModel: Identifiable, Equatable {
  let id: String
  var text: String
  var attachments: [AgentChatFileRef]? = nil
  let turnId: String?
  let timestamp: String
}

func workJSONObject(from text: String?) -> [String: Any]? {
  guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines),
        !text.isEmpty,
        let data = text.data(using: .utf8),
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  else {
    return nil
  }
  return object
}

func workBoolValue(_ value: Any?) -> Bool? {
  if let bool = value as? Bool {
    return bool
  }
  if let number = value as? NSNumber {
    return number.boolValue
  }
  if let string = value as? String {
    switch string.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "true", "1", "yes": return true
    case "false", "0", "no": return false
    default: return nil
    }
  }
  return nil
}

/// `providerMetadata.dismissible` on the first object that carries a request.
/// Absent means "not dismissible", which is what every older host means too.
func workReadIsDismissible(_ objects: [[String: Any]?]) -> Bool {
  for object in objects {
    guard let object else { continue }
    let metadata = object["providerMetadata"] as? [String: Any] ?? [:]
    if let value = workBoolValue(metadata["dismissible"]) {
      return value
    }
  }
  return false
}

func workReadIsBlocking(_ objects: [[String: Any]?]) -> Bool {
  for object in objects {
    guard let object else { continue }
    if let value = workBoolValue(object["blocking"] ?? object["isBlocking"] ?? object["is_blocking"]) {
      return value
    }
  }
  return true
}

func workPendingQuestionOption(from value: Any?) -> WorkPendingQuestionOption? {
  guard let object = value as? [String: Any] else { return nil }
  let label = optionalString(object["label"]) ?? optionalString(object["value"]) ?? ""
  let rawValue: String
  if object.keys.contains("value") {
    let text = stringValue(object["value"])
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    rawValue = text
  } else {
    rawValue = label
  }
  guard !label.isEmpty else { return nil }
  return WorkPendingQuestionOption(
    label: label,
    value: rawValue,
    description: optionalString(object["description"]),
    recommended: workBoolValue(object["recommended"]) ?? false,
    preview: optionalString(object["preview"]),
    previewFormat: optionalString(object["previewFormat"])
  )
}

func workStringArrayValue(_ value: Any?) -> [String]? {
  guard let array = value as? [Any] else { return nil }
  let strings = array.compactMap { optionalString($0) }
  return strings.isEmpty ? nil : strings
}

/// Map a single question dictionary (one entry in the request's `questions` array,
/// or a flat ask_user tool-call args blob) into the structured question model.
/// Falls back onto outer scope (`request` / args root) for flags/metadata so the
/// parent card retains legacy single-question behavior.
func workPendingQuestionEntry(
  from object: [String: Any],
  fallback: [String: Any],
  index: Int,
  fallbackQuestionText: String? = nil
) -> WorkPendingQuestion {
  let questionId = optionalString(object["id"])
    ?? optionalString(fallback["id"])
    ?? (index == 0 ? "response" : "response-\(index)")
  let questionText = optionalString(object["question"])
    ?? optionalString(fallback["description"])
    ?? optionalString(fallback["title"])
    ?? fallbackQuestionText
    ?? ""
  let header = optionalString(object["header"]) ?? optionalString(object["label"])
  let rawOptions = (object["options"] as? [Any]) ?? (fallback["options"] as? [Any]) ?? []
  let options = rawOptions.compactMap { workPendingQuestionOption(from: $0) }
  let allowsFreeform = workBoolValue(object["allowsFreeform"])
    ?? workBoolValue(fallback["allowsFreeform"])
    ?? options.isEmpty
  let multiSelect = workBoolValue(object["multiSelect"])
    ?? workBoolValue(fallback["multiSelect"])
    ?? false
  let isSecret = workBoolValue(object["isSecret"])
    ?? workBoolValue(fallback["isSecret"])
    ?? false
  let defaultAssumption = optionalString(object["defaultAssumption"])
    ?? optionalString(fallback["defaultAssumption"])
  let impact = optionalString(object["impact"]) ?? optionalString(fallback["impact"])
  return WorkPendingQuestion(
    questionId: questionId,
    question: questionText,
    options: options,
    allowsFreeform: allowsFreeform,
    header: header,
    defaultAssumption: defaultAssumption,
    impact: impact,
    multiSelect: multiSelect,
    isSecret: isSecret
  )
}

/// Is this approval envelope actually a question, and if so, what card does it
/// render?
///
/// `request.kind` read below is the RESOLVED kind, not merely the embedded one:
/// both producers of this event — `agentChatApprovalDetail` on the decoded path
/// and `workApprovalRequestDetail` on the persisted-transcript path — apply the
/// envelope's top-level `requestKind` over it first, the same precedence
/// `approvalRequestKind()` applies in
/// apps/desktop/src/shared/pendingInputAnswers.ts. An absent or unrecognised
/// kind falls through every branch here and reads as an approval, which is the
/// safer of the two words to be wrong with.
/// Parses `providerMetadata.adeCloudLaneApproval` when present on a cloud lane-start request.
func workReadIsCloudApproval(_ request: [String: Any]) -> Bool {
  guard let metadata = request["providerMetadata"] as? [String: Any] else { return false }
  return workBoolValue(metadata["adeCloudApproval"]) == true
}

func workReadCloudLaneApproval(_ request: [String: Any]) -> WorkCloudLaneApprovalCardModel? {
  guard let metadata = request["providerMetadata"] as? [String: Any],
        let raw = metadata["adeCloudLaneApproval"] as? [String: Any] else { return nil }
  let version = (raw["v"] as? NSNumber)?.intValue ?? (raw["v"] as? Int)
  guard version == 1 else { return nil }
  guard let os = optionalString(raw["os"]), (os == "linux" || os == "mac" || os == "iphone"),
        let question = optionalString(raw["question"]),
        let confirmLabel = optionalString(raw["confirmLabel"]) else { return nil }
  let specsLine = optionalString(raw["specsLine"]) ?? ""
  let detailLine = optionalString(raw["detailLine"])
  let limitNotice = optionalString(raw["limitNotice"])
  let alwaysAllowNote = optionalString(raw["alwaysAllowNote"]) ?? ""
  let rawOptions = raw["alwaysAllowOptions"] as? [[String: Any]] ?? []
  let allowedValues: Set<String> = ["always_agent", "always_project", "always_all"]
  let alwaysAllowOptions: [WorkCloudLaneApprovalOption] = rawOptions.compactMap { entry in
    guard let value = optionalString(entry["value"]), allowedValues.contains(value),
          let label = optionalString(entry["label"]) else { return nil }
    return WorkCloudLaneApprovalOption(
      value: value,
      label: label,
      hint: optionalString(entry["hint"])
    )
  }
  return WorkCloudLaneApprovalCardModel(
    os: os,
    question: question,
    specsLine: specsLine,
    detailLine: detailLine,
    confirmLabel: confirmLabel,
    limitNotice: limitNotice,
    alwaysAllowOptions: alwaysAllowOptions,
    alwaysAllowNote: alwaysAllowNote
  )
}

func pendingWorkQuestionFromApproval(
  description: String,
  detail: String?,
  itemId: String
) -> WorkPendingQuestionModel? {
  guard let detailObject = workJSONObject(from: detail) else { return nil }
  if let request = detailObject["request"] as? [String: Any] {
    let kind = optionalString(request["kind"])?.lowercased() ?? ""
    let rawQuestions = request["questions"] as? [[String: Any]] ?? []
    // An `approval` request whose questions offer nothing to pick is a verdict,
    // not a question: Pi's bash/edit/write gate ships exactly one freeform entry
    // and expects accept / accept-for-session / decline back. Rendering it as a
    // question card would replace those controls with a text field where any
    // typed answer submits as `accept` — an allow the user never chose. Claude's
    // approvals carry Allow / Allow for Session / Deny as options and keep the
    // question card, which is where those controls come from.
    let hasSelectableOptions = rawQuestions.contains { ($0["options"] as? [Any])?.isEmpty == false }
      || (request["options"] as? [Any])?.isEmpty == false
    if kind == "approval", !hasSelectableOptions { return nil }
    guard kind == "question" || kind == "structured_question" || !rawQuestions.isEmpty else {
      return nil
    }
    let source: [[String: Any]] = rawQuestions.isEmpty ? [[:]] : rawQuestions
    let questions = source.enumerated().map { index, raw in
      workPendingQuestionEntry(
        from: raw,
        fallback: request,
        index: index,
        fallbackQuestionText: description
      )
    }
    return WorkPendingQuestionModel(
      id: itemId,
      questions: questions,
      title: optionalString(request["title"]),
      body: optionalString(request["body"]) ?? optionalString(request["description"]),
      source: optionalString(request["source"]) ?? optionalString(detailObject["source"]),
      blocking: workReadIsBlocking([request]),
      dismissible: workReadIsDismissible([request]),
      isCloudApproval: workReadIsCloudApproval(request),
      cloudLaneApproval: workReadCloudLaneApproval(request)
    )
  }

  let request = detailObject["request"] as? [String: Any] ?? [:]
  let tool = optionalString(detailObject["tool"])
    ?? optionalString(request["tool"])
    ?? optionalString(request["toolName"])
    ?? ""
  let questionText = optionalString(detailObject["question"]) ?? description
  guard isQuestionInputToolName(tool), !questionText.isEmpty else {
    return nil
  }
  let options = (detailObject["options"] as? [Any] ?? [])
    .compactMap { workPendingQuestionOption(from: $0) }
  let single = WorkPendingQuestion(
    questionId: "response",
    question: questionText,
    options: options,
    allowsFreeform: true,
    defaultAssumption: optionalString(detailObject["defaultAssumption"]),
    impact: optionalString(detailObject["impact"]),
    multiSelect: workBoolValue(detailObject["multiSelect"]) ?? false,
    isSecret: workBoolValue(detailObject["isSecret"]) ?? false
  )
  return WorkPendingQuestionModel(
    id: itemId,
    questions: [single],
    title: optionalString(detailObject["title"]),
    body: optionalString(detailObject["body"]) ?? optionalString(detailObject["description"]),
    source: optionalString(request["source"])
      ?? optionalString(detailObject["source"]),
    blocking: workReadIsBlocking([request, detailObject]),
    dismissible: workReadIsDismissible([request, detailObject])
  )
}

/// Fallback parser for ask_user invocations that arrive as raw `tool_call` envelopes
/// without a wrapping `approval_request`. Returns nil unless the call is still pending
/// (no matching tool_result yet).
func pendingWorkQuestionFromAskUserToolCall(
  argsText: String,
  itemId: String
) -> WorkPendingQuestionModel? {
  guard let object = workJSONObject(from: argsText) else { return nil }
  // Modern protocol payloads can wrap ask input under a `request` object
  // (same shape as desktop approval detail), so read both legacy flat shape
  // and the nested shape used by current request handlers.
  let request = object["request"] as? [String: Any] ?? [:]
  let sourceObject = !request.isEmpty ? request : object
  let rawQuestions = sourceObject["questions"] as? [[String: Any]] ?? []
  let source: [[String: Any]] = rawQuestions.isEmpty ? [sourceObject] : rawQuestions
  let fallbackQuestionText =
    optionalString(sourceObject["question"])
    ?? optionalString(object["question"])
    ?? optionalString(object["title"])
    ?? optionalString(request["description"])
  // The raw-args legacy shape needs a question string to be valid at all.
  if rawQuestions.isEmpty, fallbackQuestionText == nil { return nil }
  let questions = source.enumerated().map { index, raw in
    workPendingQuestionEntry(
      from: raw,
      fallback: request.isEmpty ? object : sourceObject,
      index: index,
      fallbackQuestionText: fallbackQuestionText
    )
  }
  guard questions.contains(where: { !$0.question.isEmpty }) else { return nil }
  return WorkPendingQuestionModel(
    id: itemId,
    questions: questions,
    title: optionalString(sourceObject["title"]) ?? optionalString(object["title"]),
    body: optionalString(sourceObject["body"]) ?? optionalString(request["description"]) ?? optionalString(object["body"]),
    source: optionalString(sourceObject["source"]) ?? optionalString(object["source"]),
    blocking: workReadIsBlocking([sourceObject, object])
  )
}

/// When `pendingWorkQuestionFromApproval` returns nil for an approval, check whether
/// it's a generic MCP permission gate (other than auto-allowed `ask_user`) that the
/// UI should surface as an Allow / Allow-for-session / Decline card.
func pendingWorkPermissionFromApproval(
  description: String,
  detail: String?,
  itemId: String
) -> WorkPendingPermissionModel? {
  guard let detailObject = workJSONObject(from: detail) else { return nil }
  let request = detailObject["request"] as? [String: Any] ?? detailObject
  let kind = optionalString(request["kind"])?.lowercased() ?? ""
  guard kind == "permissions" || kind == "permission" else { return nil }
  let tool = optionalString(request["tool"])
    ?? optionalString(request["toolName"])
    ?? optionalString(detailObject["tool"])
    ?? ""
  // Question tools should be routed through the structured-question path. If one
  // slips through this branch, avoid double-rendering a redundant permission card.
  if isQuestionInputToolName(tool) {
    return nil
  }
  return WorkPendingPermissionModel(
    id: itemId,
    tool: tool.isEmpty ? "tool" : tool,
    description: description,
    detail: optionalString(request["description"]) ?? optionalString(detailObject["description"])
  )
}

/// Parse an `approval_request` detail blob whose `request.kind == "plan_approval"` into the
/// dedicated plan-approval model. Returns nil for anything that isn't a plan-approval gate.
func pendingWorkPlanApprovalFromApproval(
  description: String,
  detail: String?,
  itemId: String
) -> WorkPendingPlanApprovalModel? {
  // The plan text lives in one of several places depending on the provider:
  //   detail.request.kind == "plan_approval"
  //   detail.request.description or detail.request.questions[0].question (plan body)
  //   detail.planContent (raw plan text emitted by the codex path)
  guard let detailObject = workJSONObject(from: detail) else {
    return nil
  }
  let request = detailObject["request"] as? [String: Any] ?? [:]
  let kind = (optionalString(request["kind"]) ?? "").lowercased()
  guard kind == "plan_approval" else { return nil }
  let source = optionalString(request["source"])
    ?? optionalString(detailObject["tool"])?.lowercased() ?? ""
  let planText: String = {
    // Prefer the plan text from providerMetadata.planContent, then the
    // question text, then the description field, then fall back to the
    // outer approval_request description so the card always has something
    // to show.
    if let meta = request["providerMetadata"] as? [String: Any],
       let content = optionalString(meta["planContent"] ?? meta["plan"]) {
      return content
    }
    if let questions = request["questions"] as? [[String: Any]],
       let firstQuestion = questions.first,
       let q = optionalString(firstQuestion["question"]) {
      return q
    }
    if let reqDesc = optionalString(request["description"]) {
      return reqDesc
    }
    if let planContent = optionalString(detailObject["planContent"]) {
      return planContent
    }
    return description
  }()
  let title = optionalString(request["title"]) ?? "Plan Ready for Review"
  // The host names which approvals can start a chat of their own; a brain that
  // predates the option, a personal chat and a share guest all say nothing.
  let providerMetadata = request["providerMetadata"] as? [String: Any]
  let canImplementInNewChat = workBoolValue(providerMetadata?["planHandoffSupported"]) == true
  return WorkPendingPlanApprovalModel(
    id: itemId,
    source: source,
    planText: planText,
    title: title,
    canImplementInNewChat: canImplementInNewChat
  )
}

func workModelSelectionChoice(from value: Any?) -> WorkModelSelectionChoice? {
  guard let object = value as? [String: Any] else { return nil }
  guard let provider = optionalString(object["provider"]),
        let modelId = optionalString(object["modelId"])
  else { return nil }
  return WorkModelSelectionChoice(
    provider: provider,
    modelId: modelId,
    reasoningEffort: optionalString(object["reasoningEffort"]),
    fastMode: workBoolValue(object["fastMode"]) ?? workBoolValue(object["codexFastMode"])
  )
}

func pendingWorkModelSelectionFromApproval(
  description: String,
  detail: String?,
  itemId: String
) -> WorkPendingModelSelectionModel? {
  guard let detailObject = workJSONObject(from: detail) else { return nil }
  let request = detailObject["request"] as? [String: Any] ?? [:]
  let kind = (optionalString(request["kind"]) ?? "").lowercased()
  guard kind == "model_selection" else { return nil }
  let metadata = request["providerMetadata"] as? [String: Any] ?? [:]
  let role = optionalString(metadata["role"]) ?? "worker"
  let tag = optionalString(metadata["tag"]) ?? ""
  let workDescription = (optionalString(metadata["workDescription"])
    ?? optionalString(request["description"])
    ?? description)
    .trimmingCharacters(in: .whitespacesAndNewlines)
  return WorkPendingModelSelectionModel(
    id: itemId,
    role: role,
    tag: tag,
    workDescription: workDescription.isEmpty ? nil : workDescription,
    filesHint: workStringArrayValue(metadata["filesHint"]) ?? [],
    dependsOn: workStringArrayValue(metadata["dependsOn"]) ?? [],
    availableModelIds: workStringArrayValue(metadata["availableModels"])
  )
}

/// Raw pending-input derivation: every gate the transcript still implies, in the
/// order it was requested, together with the subset that was swept at a turn
/// boundary (or by its tool resolving) WITHOUT a `pending_input_resolved`
/// receipt to prove it.
///
/// Mirrors the desktop `DerivedPendingInput.sweptWithoutReceipt` split in
/// `pendingInput.ts`. Nothing renders this directly — every reader goes through
/// `resolved(hostPendingInputItemId:)`, because only the session summary can say
/// whether a receipt-less sweep was right. See "Pending input derivation" in
/// `docs/features/chat/README.md`.
/// Who raised a card inside a chat: one of its provider-native subagents. The
/// card still belongs to the chat and is answered there. Desktop parity:
/// `PendingInputSubagent` in `shared/types/chat.ts`.
struct WorkPendingSubagent: Equatable {
  let key: String
  let name: String
}

func workPendingSubagent(detail: String?) -> WorkPendingSubagent? {
  guard let detailObject = workJSONObject(from: detail),
        let request = detailObject["request"] as? [String: Any],
        let subagent = request["subagent"] as? [String: Any],
        let key = optionalString(subagent["key"]), !key.isEmpty,
        let name = optionalString(subagent["name"]), !name.isEmpty
  else { return nil }
  return WorkPendingSubagent(key: key, name: name)
}

/// Row keys of the in-thread subagents whose card is still open in this chat
/// (agent id, else task id — `subagentAgentKey` on desktop). The queue is only
/// derived when some card names a subagent, so a chat without one pays a scan.
func workWaitingSubagentKeys(
  from transcript: [WorkChatEnvelope],
  hostPendingInputItemId: String? = nil
) -> Set<String> {
  let namesSubagent = transcript.contains { envelope in
    if case .approvalRequest(_, let detail, _, _) = envelope.event {
      return detail?.contains("\"subagent\"") == true
    }
    return false
  }
  guard namesSubagent else { return [] }
  let queue = deriveWorkPendingInputQueue(from: transcript)
  // The host may still hold a card the transcript sweep closed (a background
  // subagent's card after its parent's turn ended); `resolved` keeps it.
  let open = queue.resolved(hostPendingInputItemId: hostPendingInputItemId)
  return Set(open.compactMap { queue.subagentByItemId[$0.itemId]?.key })
}

struct WorkPendingInputQueue: Equatable {
  var items: [WorkPendingInputItem]
  var sweptItemIds: Set<String>
  /// The provider-native subagent that raised each card (`detail.request.subagent`),
  /// by item id. A card missing here is the chat's own agent's.
  var subagentByItemId: [String: WorkPendingSubagent] = [:]

  static let empty = WorkPendingInputQueue(items: [], sweptItemIds: [])

  /// What the transcript alone can prove is open. Used for transcript-only
  /// surfaces (event-card suppression, the widget snapshot) that have no
  /// session summary to reconcile against.
  var liveItems: [WorkPendingInputItem] {
    guard !sweptItemIds.isEmpty else { return items }
    return items.filter { !sweptItemIds.contains($0.itemId) }
  }

  /// Reconcile the sweep against the host's own count of what is still blocking.
  ///
  /// Desktop parity: `resolvePendingInputs` in `pendingInput.ts`. Only
  /// `pendingInputItemId` can rescue a card swept without a receipt, so a gate
  /// the host has stopped claiming stays swept — that is what keeps a genuinely
  /// stale provider approval (its tool resolved, leaving no receipt) out of the
  /// strip. The host names at most one item, so two live-at-once swept cards
  /// reveal one at a time; harmless, because the strip draws `first` and the
  /// "needs you" row badge reads the session's own pending/attention state.
  func resolved(hostPendingInputItemId: String?) -> [WorkPendingInputItem] {
    guard !sweptItemIds.isEmpty else { return items }
    let trimmed = hostPendingInputItemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    // Collapse "no id" and "blank id" into one sentinel no real itemId equals.
    let rescuedItemId: String? = trimmed.isEmpty ? nil : trimmed
    return items.filter { !sweptItemIds.contains($0.itemId) || $0.itemId == rescuedItemId }
  }
}

/// Ordered list of still-open pending inputs (approvals + structured questions + permission
/// gates) in the order they were requested. Mirrors the desktop `derivePendingInputRequests`
/// helper — resolved items are filtered out using the same predicate as `pendingWorkInputItemIds`.
func derivePendingWorkInputs(from transcript: [WorkChatEnvelope]) -> [WorkPendingInputItem] {
  deriveWorkPendingInputQueue(from: transcript).liveItems
}

func deriveWorkPendingInputQueue(from transcript: [WorkChatEnvelope]) -> WorkPendingInputQueue {
  let sweepState = workPendingInputSweepState(from: transcript)
  let openIds = sweepState.allItemIds
  var seen = Set<String>()
  var results: [WorkPendingInputItem] = []
  // Question text of every gate that arrived wrapped in an `approval_request` /
  // `structured_question`, and of every one derived from a bare `tool_call`.
  // A host that wraps its ask still emits the raw tool call for it under a
  // DIFFERENT item id — Pi does: the SDK's `tool_execution_start` carries the
  // tool-call id while its UI bridge registers the gate under a fresh request
  // id — so id-based dedupe cannot see they are one ask. The raw card is the
  // unanswerable one (no gate is registered under the tool-call id, so a reply
  // is discarded), and it sorts first, which is why it must be dropped rather
  // than merely deprioritised.
  var wrappedQuestionTexts = Set<String>()
  var rawToolCallQuestionTexts: [String: Set<String>] = [:]
  var subagentByItemId: [String: WorkPendingSubagent] = [:]
  for envelope in sortedWorkChatEnvelopes(transcript) {
    switch envelope.event {
    case .approvalRequest(let description, let detail, let itemId, _):
      guard openIds.contains(itemId), !seen.contains(itemId) else { continue }
      seen.insert(itemId)
      if let subagent = workPendingSubagent(detail: detail) {
        subagentByItemId[itemId] = subagent
      }
      if let modelSelection = pendingWorkModelSelectionFromApproval(description: description, detail: detail, itemId: itemId) {
        results.append(.modelSelection(modelSelection))
      } else if let planApproval = pendingWorkPlanApprovalFromApproval(description: description, detail: detail, itemId: itemId) {
        results.append(.planApproval(planApproval))
      } else if let question = pendingWorkQuestionFromApproval(description: description, detail: detail, itemId: itemId) {
        if workPendingQuestionWrapsAskUserTool(detail: detail) {
          wrappedQuestionTexts.formUnion(workPendingQuestionTexts(question))
        }
        results.append(.question(question))
      } else if let permission = pendingWorkPermissionFromApproval(description: description, detail: detail, itemId: itemId) {
        results.append(.permission(permission))
      } else {
        results.append(.approval(WorkPendingApprovalModel(
          id: itemId,
          description: description,
          detail: detail,
          title: workPendingApprovalTitle(detail: detail)
        )))
      }
    case .structuredQuestion(let question, let options, let itemId, _):
      guard openIds.contains(itemId), !seen.contains(itemId) else { continue }
      seen.insert(itemId)
      let entry = WorkPendingQuestion(
        questionId: "response",
        question: question,
        options: options,
        allowsFreeform: true
      )
      let model = WorkPendingQuestionModel(id: itemId, questions: [entry])
      results.append(.question(model))
    case .toolCall(let tool, let argsText, let itemId, _, _):
      guard openIds.contains(itemId), !seen.contains(itemId) else { continue }
      guard isQuestionInputToolName(tool) else { continue }
      guard let question = pendingWorkQuestionFromAskUserToolCall(argsText: argsText, itemId: itemId) else { continue }
      seen.insert(itemId)
      rawToolCallQuestionTexts[itemId] = workPendingQuestionTexts(question)
      results.append(.question(question))
    default:
      continue
    }
  }
  let items: [WorkPendingInputItem]
  if rawToolCallQuestionTexts.isEmpty || wrappedQuestionTexts.isEmpty {
    items = results
  } else {
    items = results.filter { item in
      guard case .question(let model) = item,
            let rawTexts = rawToolCallQuestionTexts[model.id]
      else {
        return true
      }
      return rawTexts.isDisjoint(with: wrappedQuestionTexts)
    }
  }
  guard !sweepState.sweptItemIds.isEmpty else {
    return WorkPendingInputQueue(items: items, sweptItemIds: [], subagentByItemId: subagentByItemId)
  }
  return WorkPendingInputQueue(
    items: items,
    sweptItemIds: sweepState.sweptItemIds.intersection(items.map(\.itemId)),
    subagentByItemId: subagentByItemId
  )
}

/// Comparable question text for one gate, used to recognise the same ask
/// arriving twice under different item ids. Whitespace-collapsed and lowercased
/// because the two payloads are rendered by different code paths.
func workPendingQuestionTexts(_ model: WorkPendingQuestionModel) -> Set<String> {
  Set(model.questions.compactMap { question in
    let normalized = question.question
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
      .lowercased()
    return normalized.isEmpty ? nil : normalized
  })
}

/// Deliberately does NOT match Claude's own `AskUserQuestion` (which normalizes
/// to `askuserquestion`). The host emits a `tool_call` for the tool-use block
/// AND a separate `approval_request` for the gate, and those carry different
/// item ids — the tool-use id versus a fresh `randomUUID()`. Since
/// `derivePendingWorkInputs` dedupes by item id, matching the tool name here
/// yields two cards for one question, the tool_call-derived one being
/// unanswerable (the host has no approval registered under that id, so it
/// discards the response silently). The `tool_call` branch is only a fallback
/// for hosts that emit a bare ask-user call with no wrapping approval; adding a
/// name the real host always wraps turns that fallback into a duplicate.
func isAskUserToolName(_ tool: String) -> Bool {
  let normalized = normalizedWorkToolIdentity(tool)
  return normalized == "ask_user" || normalized == "askuser" || normalized == "mcp_ade_ask_user"
}

func isRequestUserInputToolName(_ tool: String) -> Bool {
  let normalized = normalizedWorkToolIdentity(tool)
  return normalized == "request_user_input"
    || normalized == "requestuserinput"
    || normalized == "mcp_ade_request_user_input"
}

func isQuestionInputToolName(_ tool: String) -> Bool {
  isAskUserToolName(tool) || isRequestUserInputToolName(tool)
}

/// Memo for pure `String -> Value` functions the timeline builders call once
/// per envelope (a regex per tool call or per subagent progress row added up
/// to milliseconds per rebuild). Exact: it stores the function's own result
/// for the exact input. Bounded by clearing, and lock-guarded because the
/// builders run on thread-engine actors and the main actor alike.
final class WorkPureStringMemo<Value>: @unchecked Sendable {
  private let lock = NSLock()
  private var values: [String: Value] = [:]
  private let capacity: Int
  private let compute: (String) -> Value

  init(capacity: Int = 1_024, _ compute: @escaping (String) -> Value) {
    self.capacity = capacity
    self.compute = compute
  }

  func callAsFunction(_ input: String) -> Value {
    lock.lock()
    if let cached = values[input] {
      lock.unlock()
      return cached
    }
    lock.unlock()
    let value = compute(input)
    lock.lock()
    if values.count >= capacity { values.removeAll(keepingCapacity: true) }
    values[input] = value
    lock.unlock()
    return value
  }
}

private let normalizedWorkToolIdentityMemo = WorkPureStringMemo<String>(computeNormalizedWorkToolIdentity)

private func normalizedWorkToolIdentity(_ tool: String) -> String {
  normalizedWorkToolIdentityMemo(tool)
}

private func computeNormalizedWorkToolIdentity(_ tool: String) -> String {
  let unqualified = tool.split(separator: ":", omittingEmptySubsequences: true).last.map(String.init) ?? tool
  return unqualified
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased()
    .replacingOccurrences(of: "-", with: "_")
    .replacingOccurrences(of: #"_+"#, with: "_", options: .regularExpression)
}

/// Ordered list of queued steer messages (user messages with `deliveryState == "queued"` and a
/// `steerId`). Removed once a `system_notice` referencing the same steerId arrives (desktop emits
/// one for both "cancelled" and "delivering") or once the event graduates out of the queued state.
func derivePendingWorkSteers(from transcript: [WorkChatEnvelope]) -> [WorkPendingSteerModel] {
  var queue: [String: WorkPendingSteerModel] = [:]
  var order: [String] = []
  var resolved = Set<String>()
  var queuedSteerIdsByText: [String: Set<String>] = [:]
  var awaitingEchoByText: [String: Set<String>] = [:]
  for envelope in sortedWorkChatEnvelopes(transcript) {
    // Same rule as `pruneResolvedQueuedSteerEnvelopes`: only an explicit
    // non-queued status graduates the steer. A missing status is an
    // off-contract host, not evidence the message left the queue.
    if let steerId = envelope.commandLifecycleSteerId,
       let status = envelope.commandLifecycleStatus,
       status != "queued" {
      queue.removeValue(forKey: steerId)
      resolved.insert(steerId)
    }
    switch envelope.event {
    case .userMessage(let text, let attachments, let turnId, let steerId, let deliveryState, _):
      if let steerId, deliveryState == "queued", !resolved.contains(steerId) {
        if queue[steerId] == nil, !order.contains(steerId) { order.append(steerId) }
        queue[steerId] = WorkPendingSteerModel(
          id: steerId,
          text: text,
          attachments: attachments,
          turnId: turnId,
          timestamp: envelope.timestamp
        )
        let normalizedText = normalizedQueuedSteerText(text)
        if !normalizedText.isEmpty {
          queuedSteerIdsByText[normalizedText, default: []].insert(steerId)
        }
      } else {
        // Graduate at most ONE queued steer per delivered row: prefer the exact
        // steerId, then fall back to consuming a single text-matched queued id so
        // a duplicate prompt doesn't clear multiple pending steers at once.
        let normalizedText = normalizedQueuedSteerText(text)
        if let steerId, !isSettledSteerDeliveryState(deliveryState) {
          // Offered to the live turn: off the staging strip, but not final. A
          // refusal brings the same steerId back as `queued`.
          queue.removeValue(forKey: steerId)
          queuedSteerIdsByText[normalizedText]?.remove(steerId)
        } else if let steerId {
          queue.removeValue(forKey: steerId)
          // Already settled (a "Delivering…" notice came first): this row is
          // that steer's own delivery and must not take a same-text twin.
          let alreadySettled = !resolved.insert(steerId).inserted
          awaitingEchoByText.removeSteerId(steerId)
          if !normalizedText.isEmpty {
            if queuedSteerIdsByText[normalizedText]?.contains(steerId) == true {
              queuedSteerIdsByText[normalizedText]?.remove(steerId)
            } else if !alreadySettled, let consumed = queuedSteerIdsByText[normalizedText]?.first {
              queue.removeValue(forKey: consumed)
              resolved.insert(consumed)
              queuedSteerIdsByText[normalizedText]?.remove(consumed)
            }
          }
        } else if !normalizedText.isEmpty, awaitingEchoByText[normalizedText]?.isEmpty == false {
          awaitingEchoByText[normalizedText]?.removeFirst()
        } else if !normalizedText.isEmpty, let consumed = queuedSteerIdsByText[normalizedText]?.first {
          queue.removeValue(forKey: consumed)
          resolved.insert(consumed)
          queuedSteerIdsByText[normalizedText]?.remove(consumed)
        }
      }
    case .systemNotice(let kind, let message, let detail, let turnId, _) where workIsRestoredQueueRecovery(kind: kind, message: message):
      // A restored queue puts its steers back at the end, even after their
      // cancel notices, as `deriveRuntimeState` does on desktop.
      for steer in workRestoredQueueSteers(from: detail) {
        resolved.remove(steer.steerId)
        order.removeAll { $0 == steer.steerId }
        order.append(steer.steerId)
        let normalizedText = normalizedQueuedSteerText(steer.text)
        if !normalizedText.isEmpty {
          queuedSteerIdsByText[normalizedText, default: []].insert(steer.steerId)
        }
        queue[steer.steerId] = WorkPendingSteerModel(
          id: steer.steerId,
          text: steer.text,
          attachments: steer.attachments,
          turnId: turnId,
          timestamp: envelope.timestamp
        )
      }
    case .systemNotice(_, let message, _, _, let steerId):
      if let steerId, workSystemNoticeResolvesQueuedSteer(message) {
        queue.removeValue(forKey: steerId)
        resolved.insert(steerId)
        // "Delivering…" is followed by the turn's own user row with no steer
        // id: that row is this steer's echo, not a twin's delivery.
        queuedSteerIdsByText.settleSteerId(steerId, message: message, awaitingEcho: &awaitingEchoByText)
      }
    case .queueReordered(let steerIds):
      // The host's order after a reorder. Ids it does not name (queued after
      // it) keep their place behind the named ones.
      let named = steerIds.filter { order.contains($0) }
      order = named + order.filter { !named.contains($0) }
    default:
      continue
    }
  }
  return order.compactMap { queue[$0] }
}

private extension Dictionary where Key == String, Value == Set<String> {
  /// Drops a steer from the index, whatever its text.
  mutating func removeSteerId(_ steerId: String) {
    for key in keys where self[key]?.contains(steerId) == true {
      self[key]?.remove(steerId)
    }
  }

  /// Takes a steer a notice settled out of this queued-by-text index. A
  /// "Delivering…" one waits in `awaitingEcho` for its id-less user row.
  mutating func settleSteerId(_ steerId: String, message: String, awaitingEcho: inout [String: Set<String>]) {
    let echoes = message.range(of: "delivering", options: .caseInsensitive) != nil
    for key in keys where self[key]?.contains(steerId) == true {
      self[key]?.remove(steerId)
      if echoes { awaitingEcho[key, default: []].insert(steerId) }
    }
  }
}

func workIsRestoredQueueRecovery(kind: String, message: String) -> Bool {
  kind == "queue_recovery" && message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "restored"
}

/// The steers a restored `queue_recovery` put back (`restoredSteers` in its detail).
func workRestoredQueueSteers(from detail: String?) -> [(steerId: String, text: String, attachments: [AgentChatFileRef]?)] {
  guard let restored = workJSONObject(from: detail)?["restoredSteers"] as? [[String: Any]] else { return [] }
  return restored.compactMap { steer in
    guard let steerId = steer["steerId"] as? String, !steerId.isEmpty else { return nil }
    let attachments = (steer["attachments"] as? [[String: Any]])?.compactMap { ref -> AgentChatFileRef? in
      guard let path = ref["path"] as? String, let type = ref["type"] as? String else { return nil }
      return AgentChatFileRef(path: path, type: type, url: ref["url"] as? String)
    }
    return (steerId, steer["text"] as? String ?? "", attachments?.isEmpty == false ? attachments : nil)
  }
}

/// Mirrors `isSettledSteerDeliveryState` in apps/desktop/src/shared/chatTranscript.ts.
func isSettledSteerDeliveryState(_ state: String?) -> Bool {
  state != "queued" && state != "accepted"
}

func normalizedQueuedSteerText(_ text: String) -> String {
  text
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    .lowercased()
}

/// "Delivering your queued message…" notices whose message row came after
/// them (desktop: `dropDeliveredSteerNotices` in `chatTranscriptRows.ts` for
/// a row on the steer's id, `idlessDeliveredNoticeSteerIds` in
/// `chatHistoryWindow.ts` for an older host's row with none).
/// The line says the message is on its way; left after it went, it reads as
/// pending forever. The row carries the steer's id. An older host wrote it
/// with none, as the next user message after the notice that opened its own
/// turn (no steer id, or Muse's turn id); a turn end or another message first
/// means that delivery failed, and the notice stays. A retried delivery writes
/// another notice for the same steer; its delivery settles them all. Returns
/// the notices' envelope ids.
func workDeliveredQueueNoticeIds(_ transcript: [WorkChatEnvelope]) -> Set<String> {
  var waiting: [String: [String]] = [:]
  var delivered = Set<String>()
  var idlessEchoFor: String?
  for envelope in transcript {
    switch envelope.event {
    case .systemNotice(_, let message, _, _, let steerId):
      let steer = steerId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !steer.isEmpty, workIsQueuedDeliveryNotice(message) else { continue }
      waiting[steer, default: []].append(envelope.id)
      idlessEchoFor = steer
    case .userMessage(_, _, let turnId, let steerId, let deliveryState, _):
      let steer = steerId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !steer.isEmpty && deliveryState == "queued" { continue }
      let opensOwnTurn = steer.isEmpty || steer == turnId?.trimmingCharacters(in: .whitespacesAndNewlines)
      let own = waiting[steer] != nil ? steer : nil
      if let echoOf = own ?? (opensOwnTurn ? idlessEchoFor : nil), let noticeIds = waiting.removeValue(forKey: echoOf) {
        delivered.formUnion(noticeIds)
      }
      idlessEchoFor = nil
    case .done, .error:
      idlessEchoFor = nil
    default:
      continue
    }
  }
  return delivered
}

/// Mirrors `isSteerDeliveringNotice` in apps/desktop/src/shared/chatTranscript.ts.
func workIsQueuedDeliveryNotice(_ message: String) -> Bool {
  message.range(of: #"\bdelivering\b"#, options: [.regularExpression, .caseInsensitive]) != nil
}

func workSystemNoticeResolvesQueuedSteer(_ message: String) -> Bool {
  let normalized = message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return normalized.contains("cancelled")
    || normalized.contains("canceled")
    || normalized.contains("delivering")
    || normalized.contains("no longer queued")
}

/// Ids the transcript still implies are open, split by how sure it is.
///
/// `openItemIds` is proof: nothing in the transcript says the gate is over.
/// `sweptItemIds` is only evidence — a turn boundary passed, or the tool sharing
/// the gate's itemId resolved — with no `pending_input_resolved` receipt to
/// confirm it. A swept id is dead to every transcript-only reader and revivable
/// by exactly one thing: the session summary's `pendingInputItemId`.
struct WorkPendingInputSweepState: Equatable {
  var openItemIds: Set<String>
  var sweptItemIds: Set<String>

  var allItemIds: Set<String> { openItemIds.union(sweptItemIds) }
}

/// Ids of pending inputs the transcript can prove are still open. Swept-without-
/// receipt ids are deliberately excluded: callers with no session summary to
/// reconcile against must not treat mere evidence as proof.
func pendingWorkInputItemIds(from transcript: [WorkChatEnvelope]) -> Set<String> {
  workPendingInputSweepState(from: transcript).openItemIds
}

func workPendingInputSweepState(from transcript: [WorkChatEnvelope]) -> WorkPendingInputSweepState {
  var approvals: [String: String?] = [:]
  var questions: [String: String?] = [:]
  // Recorded, not applied. Cleared by a re-request under the same id (a fresh
  // ask is not a swept one) and by a receipt (which deletes outright).
  var swept = Set<String>()

  func sweep(_ itemId: String) {
    guard approvals.keys.contains(itemId) || questions.keys.contains(itemId) else { return }
    swept.insert(itemId)
  }

  for envelope in sortedWorkChatEnvelopes(transcript) {
    switch envelope.event {
    case .approvalRequest(let description, let detail, let itemId, let turnId):
      if pendingWorkQuestionFromApproval(description: description, detail: detail, itemId: itemId) != nil {
        questions.updateValue(turnId, forKey: itemId)
      } else {
        approvals.updateValue(turnId, forKey: itemId)
      }
      swept.remove(itemId)
    case .structuredQuestion(_, _, let itemId, let turnId):
      questions.updateValue(turnId, forKey: itemId)
      swept.remove(itemId)
    case .toolCall(let tool, let argsText, let itemId, _, let turnId):
      if isQuestionInputToolName(tool),
         pendingWorkQuestionFromAskUserToolCall(argsText: argsText, itemId: itemId) != nil {
        questions.updateValue(turnId, forKey: itemId)
        swept.remove(itemId)
      }
    case .pendingInputResolved(let itemId, _, _):
      // A hard delete, not a sweep: this is an explicit receipt.
      approvals.removeValue(forKey: itemId)
      questions.removeValue(forKey: itemId)
      swept.remove(itemId)
    case .toolResult(_, _, let itemId, _, _, _, _, _),
         .command(_, _, _, _, let itemId, _, _, _),
         .fileChange(_, _, _, _, let itemId, _):
      // A provider approval shares its tool call's itemId, so the tool resolving
      // moots it — but leaves no receipt, so this is evidence and not proof.
      sweep(itemId)
    case .done(let status, _, _, let turnId, _, _, _):
      if status == "completed" {
        // Approvals only, and only this turn's; questions outlive their turn.
        // An id that is ALSO registered as a question keeps that registration —
        // matching the pre-sweep code, which dropped the approvals entry and
        // left the questions one standing.
        //
        // Narrower than desktop's `keepAfterCompletedTurn`, which also spares a
        // `plan_approval` (Codex raises one AFTER its turn completes). Here a
        // plan gate is classified as an approval and so gets swept — which is
        // now safe rather than wrong, because the host naming it in
        // `pendingInputItemId` brings it straight back.
        for (itemId, itemTurnId) in approvals where itemTurnId == turnId {
          guard !questions.keys.contains(itemId) else { continue }
          sweep(itemId)
        }
      } else {
        for itemId in approvals.keys { sweep(itemId) }
        for itemId in questions.keys { sweep(itemId) }
      }
    default:
      continue
    }
  }

  let all = Set(approvals.keys).union(questions.keys)
  return WorkPendingInputSweepState(
    openItemIds: all.subtracting(swept),
    sweptItemIds: swept.intersection(all)
  )
}

func sortedWorkChatEnvelopes(_ transcript: [WorkChatEnvelope]) -> [WorkChatEnvelope] {
  guard transcript.count > 1 else { return transcript }
  let isAlreadySorted = transcript.indices.dropFirst().allSatisfy { index in
    let lhs = transcript[transcript.index(before: index)]
    let rhs = transcript[index]
    if lhs.timestamp == rhs.timestamp {
      return (lhs.sequence ?? 0) <= (rhs.sequence ?? 0)
    }
    return lhs.timestamp <= rhs.timestamp
  }
  guard !isAlreadySorted else { return transcript }

  return transcript.sorted { lhs, rhs in
    if lhs.timestamp == rhs.timestamp {
      return (lhs.sequence ?? 0) < (rhs.sequence ?? 0)
    }
    return lhs.timestamp < rhs.timestamp
  }
}

func workChatEnvelopeMergeKey(_ envelope: WorkChatEnvelope) -> String {
  if let stableKey = workChatEnvelopeStableUpdateKey(envelope) {
    return stableKey
  }
  if let omittedRowOffset = envelope.omittedRowOffset {
    return "\(envelope.sessionId)|omitted-row|\(omittedRowOffset)"
  }
  return "\(envelope.sessionId)|\(envelope.timestamp)|\(workChatEventMergeKey(envelope.event))"
}

private func workChatEnvelopeStableUpdateKey(_ envelope: WorkChatEnvelope) -> String? {
  switch envelope.event {
  case .assistantText(_, let turnId, let itemId):
    let normalizedItemId = itemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !normalizedItemId.isEmpty else { return nil }
    return [
      envelope.sessionId,
      "assistant_text",
      turnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
      normalizedItemId,
    ].joined(separator: "|")
  default:
    return nil
  }
}

func workChatEventMergeKey(_ event: WorkChatEvent) -> String {
  switch event {
  case .userMessage(let text, let attachments, let turnId, let steerId, let deliveryState, let processed):
    // Queued steers are uniquely identified by steerId so that editSteer replaces the existing
    // entry in place instead of spawning a duplicate row whose only difference is the edited text.
    if let steerId, deliveryState == "queued" {
      return ["user_message", turnId ?? "", steerId, "queued"].joined(separator: "|")
    }
    let attachmentDigest = (attachments ?? []).map { "\($0.type):\($0.path)" }.joined(separator: ",")
    return ["user_message", turnId ?? "", steerId ?? "", deliveryState ?? "", processed.map { $0 ? "1" : "0" } ?? "", attachmentDigest, text].joined(separator: "|")
  case .userMessageResolution(let steerId, let action, let state, let resolvedAt, let replacementMessageId, let turnId):
    return [
      "user_message_resolution",
      turnId ?? "",
      steerId,
      action,
      state,
      resolvedAt,
      replacementMessageId ?? "",
    ].joined(separator: "|")
  case .userMessageReaction(let targetKey, let emoji, let turnId):
    return ["user_message_reaction", turnId ?? "", targetKey, emoji].joined(separator: "|")
  case .ctoLearned(let learnId, let changes, let turnId):
    // Each copy keeps its own row (an Undo re-sends the learnId with a change
    // marked undone); the card fold draws the newest in the first one's place.
    let state = changes.map { "\($0.id):\($0.undone ? "1" : "0")" }.joined(separator: ",")
    return ["cto_learned", turnId ?? "", learnId, state].joined(separator: "|")
  case .assistantMessageReaction(let targetKey, let emoji, let removed, let part):
    return ["assistant_message_reaction", targetKey, part?.id ?? "", removed ? "removed" : (emoji ?? "")].joined(separator: "|")
  case .assistantText(let text, let turnId, let itemId):
    let normalizedItemId = itemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !normalizedItemId.isEmpty {
      return ["text", turnId ?? "", normalizedItemId].joined(separator: "|")
    }
    return ["text", turnId ?? "", text].joined(separator: "|")
  case .toolCall(let tool, let argsText, let itemId, let parentItemId, let turnId):
    return ["tool_call", turnId ?? "", itemId, parentItemId ?? "", tool, argsText].joined(separator: "|")
  case .toolResult(let tool, let resultText, let itemId, let parentItemId, let turnId, let status, _, _):
    return ["tool_result", turnId ?? "", itemId, parentItemId ?? "", tool, status.rawValue, resultText].joined(separator: "|")
  case .sources(let refs, let turnId, let omitted):
    let refsKey = refs.map { "\($0.kind):\($0.url ?? $0.path ?? "")" }.joined(separator: ",")
    return ["sources", turnId ?? "", refsKey, String(omitted ?? 0)].joined(separator: "|")
  case .activity(let kind, let detail, let turnId):
    return ["activity", turnId ?? "", kind, detail ?? ""].joined(separator: "|")
  case .plan(let steps, let explanation, let turnId):
    let stepDigest = steps.map { "\($0.status):\($0.text)" }.joined(separator: "\n")
    return ["plan", turnId ?? "", explanation ?? "", stepDigest].joined(separator: "|")
  case .planProposal(let text, let turnId):
    return ["plan_proposal", turnId ?? "", text].joined(separator: "|")
  case .taskListUpdate(let items, let turnId):
    let digest = items.map { "\($0.id):\($0.status.rawValue):\($0.description):\($0.activeForm ?? ""):\($0.cancelled == true)" }.joined(separator: "\n")
    return ["todo_update", turnId ?? "", digest].joined(separator: "|")
  case .subagentStarted(let taskId, let agentId, let agentType, let parentToolUseId, let description, let background, let label, let model, let reasoningEffort, let turnId):
    return ["subagent_started", turnId ?? "", taskId, agentId ?? "", agentType ?? "", parentToolUseId ?? "", description, background ? "1" : "0", label ?? "", model ?? "", reasoningEffort ?? ""].joined(separator: "|")
  case .subagentProgress(let taskId, let agentId, let agentType, let parentToolUseId, let description, let summary, let toolName, let label, let model, let reasoningEffort, let turnId):
    return ["subagent_progress", turnId ?? "", taskId, agentId ?? "", agentType ?? "", parentToolUseId ?? "", description ?? "", summary, toolName ?? "", label ?? "", model ?? "", reasoningEffort ?? ""].joined(separator: "|")
  case .subagentResult(let taskId, let agentId, let agentType, let parentToolUseId, let status, let summary, let label, let model, let reasoningEffort, let turnId):
    return ["subagent_result", turnId ?? "", taskId, agentId ?? "", agentType ?? "", parentToolUseId ?? "", status, summary, label ?? "", model ?? "", reasoningEffort ?? ""].joined(separator: "|")
  case .scheduledWorkUpdate(let id, let kind, let status, let origin, let title, let summary, let prompt, let reason, let cron, let nextRunAt, let lastRunAt, let firedAt, let late, let recurring, let durable, let sourceToolUseId, let sourceTaskId, let turnId, let error):
    var parts = ["scheduled_work_update", id, turnId ?? "", kind, status]
    parts.append(origin ?? "")
    parts.append(title ?? "")
    parts.append(summary ?? "")
    parts.append(prompt ?? "")
    parts.append(reason ?? "")
    parts.append(cron ?? "")
    parts.append(nextRunAt ?? "")
    parts.append(lastRunAt ?? "")
    parts.append(firedAt ?? "")
    parts.append(late.map { $0 ? "1" : "0" } ?? "")
    parts.append(recurring.map { $0 ? "1" : "0" } ?? "")
    parts.append(durable.map { $0 ? "1" : "0" } ?? "")
    parts.append(sourceToolUseId ?? "")
    parts.append(sourceTaskId ?? "")
    parts.append(error ?? "")
    return parts.joined(separator: "|")
  case .transcriptRetraction(let messageIds, let reason, let replacementMessageId, let turnId):
    return ["transcript_retraction", turnId ?? "", replacementMessageId ?? "", reason ?? "", messageIds.joined(separator: ",")].joined(separator: "|")
  case .structuredQuestion(let question, let options, let itemId, let turnId):
    let digest = options.map { "\($0.label)\t\($0.value)\t\($0.description ?? "")\t\($0.recommended ? "1" : "0")" }.joined(separator: "\n")
    return ["structured_question", turnId ?? "", itemId, question, digest].joined(separator: "|")
  case .approvalRequest(let description, let detail, let itemId, let turnId):
    return ["approval_request", turnId ?? "", itemId, description, detail ?? ""].joined(separator: "|")
  case .pendingInputResolved(let itemId, let resolution, let turnId):
    return ["pending_input_resolved", turnId ?? "", itemId, resolution].joined(separator: "|")
  case .todoUpdate(let items, let turnId):
    return ["todo_update", turnId ?? "", items.joined(separator: "\n")].joined(separator: "|")
  case .systemNotice(let kind, let message, let detail, let turnId, let steerId):
    return ["system_notice", turnId ?? "", steerId ?? "", kind, message, detail ?? ""].joined(separator: "|")
  case .error(let message, let detail, let category, let turnId, let title, let nextAction):
    return ["error", turnId ?? "", category, title, message, nextAction, detail ?? ""].joined(separator: "|")
  case .done(let status, let summary, let usage, let turnId, let model, let modelId, let terminalReason):
    return ["done", turnId, status, model ?? "", modelId ?? "", terminalReason ?? "", summary, workUsageSummaryMergeKey(usage)].joined(separator: "|")
  case .claudeGoalUpdated(let goal, let turnId):
    return [
      "claude_goal_updated",
      turnId ?? "",
      goal.condition,
      String(goal.iterations),
      String(goal.updatedAt),
    ].joined(separator: "|")
  case .claudeGoalCleared(let turnId):
    return ["claude_goal_cleared", turnId ?? ""].joined(separator: "|")
  case .chatGoalUpdated(let goal, let turnId):
    return ["goal_updated", turnId ?? "", goal.objective, goal.status, String(goal.updatedAt)].joined(separator: "|")
  case .chatGoalCleared(let turnId):
    return ["goal_cleared", turnId ?? ""].joined(separator: "|")
  case .tokens(let usage, let turnId, let itemId):
    return ["tokens", turnId, itemId ?? "", workUsageSummaryMergeKey(usage)].joined(separator: "|")
  case .promptSuggestion(let text, let turnId):
    return ["prompt_suggestion", turnId ?? "", text].joined(separator: "|")
  case .contextCompact(let summary, let isInProgress, let postTokens, let turnId, let compactionId):
    return ["context_compact", compactionId ?? turnId ?? "", isInProgress ? "started" : "completed", postTokens.map(String.init) ?? "", summary].joined(separator: "|")
  case .autoApprovalReview(let review, let turnId):
    return ["auto_approval_review", turnId ?? "", review.reviewId ?? "", review.summary].joined(separator: "|")
  case .webSearch(let query, let action, let actions, _, let status, let itemId, let turnId):
    let actionKey = actions?.compactMap { $0.url ?? $0.title ?? $0.query ?? $0.queries?.first }.joined(separator: ",") ?? action ?? ""
    return ["web_search", turnId ?? "", itemId, query, actionKey, status.rawValue].joined(separator: "|")
  case .codexState(let title, let message, _, let turnId):
    return ["codex_state", turnId ?? "", title, message].joined(separator: "|")
  case .turnDiagnostics(_, _, let turnId):
    return ["turn_diagnostics", turnId ?? ""].joined(separator: "|")
  case .codexTurnStalled(let message, _, let turnId, let sourceSessionId, let context):
    return [
      "codex_turn_stalled",
      context.providerNeutral ? "provider_neutral" : "legacy",
      sourceSessionId ?? "",
      turnId ?? "",
      message,
    ].joined(separator: "|")
  case .codexTurnRecovery(_, let receipt, let turnId):
    return [
      "codex_turn_recovery",
      receipt.providerNeutral ? "provider_neutral" : "legacy",
      turnId ?? "",
    ].joined(separator: "|")
  case .planText(let text, let turnId):
    return ["plan_text", turnId ?? "", text].joined(separator: "|")
  case .toolUseSummary(let text, let turnId):
    return ["tool_use_summary", turnId ?? "", text].joined(separator: "|")
  case .status(let turnStatus, let message, let turnId):
    return ["status", turnId ?? "", turnStatus, message ?? ""].joined(separator: "|")
  case .reasoning(let text, let turnId, let itemId, let summaryIndex):
    return ["reasoning", turnId ?? "", itemId ?? "", summaryIndex.map(String.init) ?? "", text].joined(separator: "|")
  case .completionReport(let summary, let status, let artifacts, let blockerDescription, let turnId):
    return ["completion_report", turnId ?? "", status, summary, blockerDescription ?? "", workCompletionArtifactsMergeKey(artifacts)].joined(separator: "|")
  case .command(let command, let cwd, let output, let status, let itemId, let exitCode, let durationMs, let turnId):
    return [
      "command",
      turnId ?? "",
      itemId,
      command,
      cwd,
      output,
      status.rawValue,
      exitCode.map { String($0) } ?? "",
      durationMs.map { String($0) } ?? "",
    ].joined(separator: "|")
  case .fileChange(let path, let diff, let kind, let status, let itemId, let turnId):
    return ["file_change", turnId ?? "", itemId, path, kind, status.rawValue, diff].joined(separator: "|")
  case .adeCard(let card):
    // Content-sensitive on purpose: a progress emit for a `cardId` already in
    // the transcript must survive base+live merging as its own envelope so the
    // card builder can fold the newer state over the older one.
    return ["ade_card", card.turnId ?? "", card.id, workAdeCardContentMergeKey(card)].joined(separator: "|")
  case .queueReordered(let steerIds):
    return (["queue_reordered"] + steerIds).joined(separator: "|")
  case .unknown(let type):
    return ["unknown", type].joined(separator: "|")
  }
}

/// Content fingerprint for an `ade_card`. `timestamp` is excluded — the card's
/// chronological anchor is not part of what makes two emits different.
func workAdeCardContentMergeKey(_ card: WorkAdeCardModel) -> String {
  var parts: [String] = [
    card.variant,
    card.isTerminal ? "terminal" : "live",
    card.title,
    card.subtitle ?? "",
    card.durationMs.map(String.init) ?? "",
    card.degradedReason ?? "",
    card.isStale == true ? "stale" : "",
    card.rowsTruncated.map(String.init) ?? "",
    card.fallbackText,
  ]
  parts.append(card.metrics.map { "\($0.label)\t\($0.value)\t\($0.tone.rawValue)" }.joined(separator: "\n"))
  parts.append(card.rows.map { "\($0.icon?.rawValue ?? "")\t\($0.text)\t\($0.detail ?? "")\t\($0.tone.rawValue)" }.joined(separator: "\n"))
  if let progress = card.progress {
    parts.append("\(progress.passed)/\(progress.failed)/\(progress.running)/\(progress.queued)")
  } else {
    parts.append("")
  }
  parts.append(card.actions.map { "\($0.id)\t\($0.label)\t\($0.isPrimary ? "primary" : "default")" }.joined(separator: "\n"))
  parts.append(String(describing: card.navTarget))
  return parts.joined(separator: "|")
}

func workUsageSummaryMergeKey(_ usage: WorkUsageSummary?) -> String {
  guard let usage else { return "" }
  return [
    String(usage.turnCount),
    String(usage.inputTokens),
    String(usage.outputTokens),
    String(usage.cacheReadTokens),
    String(usage.cacheCreationTokens),
    String(usage.reasoningTokens),
    String(usage.totalTokens),
    usage.contextWindow.map(String.init) ?? "",
    String(usage.costUsd),
    String(usage.isContextSnapshot),
  ].joined(separator: "|")
}

func workCompletionArtifactsMergeKey(_ artifacts: [WorkCompletionArtifactModel]) -> String {
  artifacts.map { artifact in
    [artifact.type, artifact.description, artifact.reference ?? ""].joined(separator: "~")
  }.joined(separator: "\n")
}
