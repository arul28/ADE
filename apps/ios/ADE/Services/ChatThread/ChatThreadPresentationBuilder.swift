import SwiftUI
import UIKit

// Timeline presentation builders (turn folds, visible window, assistant
// previews, render-entry split, row revisions).
//
// Moved out of `WorkChatSessionView.swift` so `ChatThreadEngine` can build the
// presentation off the main actor.

struct WorkTimelinePresentation: Equatable {
  let visibleEntries: [WorkTimelineEntry]
  let renderEntries: [WorkTimelineRenderEntry]
  let timelineCount: Int
  let timelineFirstId: String?
  let timelineLastId: String?
  let hiddenCount: Int
  let signature: Int

  static let empty = WorkTimelinePresentation(
    visibleEntries: [],
    renderEntries: [],
    timelineCount: 0,
    timelineFirstId: nil,
    timelineLastId: nil,
    hiddenCount: 0,
    signature: 0
  )

  static func == (lhs: WorkTimelinePresentation, rhs: WorkTimelinePresentation) -> Bool {
    lhs.signature == rhs.signature
  }
}

/// The presentation `ChatThreadEngine` builds off the main actor.
func makeWorkTimelinePresentation(
  timeline: [WorkTimelineEntry],
  visibleCount: Int,
  assistantPreviewCache: WorkAssistantPreviewCache,
  streamingAssistantMessageId: String?,
  /// Finished turns the reader opened (`turn-fold:<turnId>` card expansion).
  /// Every other finished turn folds into one "Worked for …" row.
  expandedTurnIds: Set<String> = [],
  /// The per-turn tool and file lists the fold rows count.
  toolActivity: WorkTurnToolActivityIndex? = nil
) -> WorkTimelinePresentation {
  let timeline = workApplyingTurnFolds(timeline, expandedTurnIds: expandedTurnIds, toolActivity: toolActivity)
  let rawVisibleEntries = visibleWorkTimelineEntries(from: timeline, visibleCount: visibleCount)
  let visibleEntries = workTimelineEntriesWithAssistantPreviews(
    rawVisibleEntries,
    cache: assistantPreviewCache
  )
  let renderEntries = workTimelineRenderEntries(
    from: visibleEntries,
    streamingAssistantMessageId: streamingAssistantMessageId,
    splitAssistantMessageId: workLatestAssistantMessageId(in: timeline)
  )
  let hiddenCount = max(timeline.count - rawVisibleEntries.count, 0)
  return WorkTimelinePresentation(
    visibleEntries: visibleEntries,
    renderEntries: renderEntries,
    timelineCount: timeline.count,
    timelineFirstId: timeline.first?.id,
    timelineLastId: timeline.last?.id,
    hiddenCount: hiddenCount,
    signature: workTimelinePresentationSignature(
      timelineCount: timeline.count,
      timelineFirstId: timeline.first?.id,
      timelineLastId: timeline.last?.id,
      visibleEntries: visibleEntries,
      renderEntries: renderEntries,
      hiddenCount: hiddenCount
    )
  )
}

func workTimelineVisibleCountAfterHistoryPrepend(
  currentVisibleCount: Int,
  prependedCount: Int
) -> Int {
  max(0, currentVisibleCount) + min(max(0, prependedCount), workTimelinePageSize)
}

private func workTimelinePresentationSignature(
  timelineCount: Int,
  timelineFirstId: String?,
  timelineLastId: String?,
  visibleEntries: [WorkTimelineEntry],
  renderEntries: [WorkTimelineRenderEntry],
  hiddenCount: Int
) -> Int {
  var hasher = Hasher()
  hasher.combine(hiddenCount)
  hasher.combine(timelineCount)
  hasher.combine(timelineFirstId)
  hasher.combine(timelineLastId)
  hasher.combine(visibleEntries.count)
  hasher.combine(visibleEntries.first?.id)
  hasher.combine(visibleEntries.last?.id)
  hasher.combine(renderEntries.count)
  for entry in renderEntries {
    hasher.combine(workChatTranscriptRowRevision(entry))
  }
  return hasher.finalize()
}

/// Everything about one render row that can change what it draws.
///
/// Shared by the presentation signature (which asks "did the list change") and
/// by the transcript's per-row revision (which asks "does this cell have to be
/// reconfigured, and is its measured height still valid"). One function so the
/// two answers cannot drift apart — a row whose height changed but whose
/// revision did not would be restored from the height cache at the wrong size.
func workChatTranscriptRowRevision(_ entry: WorkTimelineRenderEntry) -> Int {
  var hasher = Hasher()
  hasher.combine(entry.id)
  hasher.combine(entry.sourceEntryId)
  hasher.combine(entry.timestamp)
  switch entry.payload {
  case .entry(let timelineEntry):
    workCombineTimelineEntryRowSignature(timelineEntry, into: &hasher)
  case .userSegment(let model):
    workCombineTimelineEntryRowSignature(model.entry, into: &hasher)
    hasher.combine(model.segment.index)
    hasher.combine(model.segment.count)
    hasher.combine(model.segment.text.utf8.count)
  case .assistantMarkdownBlock(let model):
    hasher.combine(model.id)
    hasher.combine(model.messageId)
    hasher.combine(model.block.id)
    // The block's own precomputed digest, not a rebuilt `kind.cacheKey`:
    // building that key allocates a full copy of the block's text, once per
    // block, on every presentation refresh.
    hasher.combine(model.block.digest)
    hasher.combine(model.isStreamingTail)
    hasher.combine(model.replyTo)
    workCombineAssistantReactionSignature(model.reaction, into: &hasher)
  case .assistantMonospaced(let model):
    hasher.combine(model.id)
    hasher.combine(model.messageId)
    // Digest of the source message plus the size of the slice taken from it:
    // together these change whenever the rendered text does, without hashing
    // the (potentially very long) slice itself.
    hasher.combine(model.sourceDigest)
    hasher.combine(model.text.utf8.count)
    hasher.combine(model.accessibilityLabel)
    hasher.combine(model.replyTo)
    workCombineAssistantReactionSignature(model.reaction, into: &hasher)
  }
  return hasher.finalize()
}

/// The person's reaction pill draws under an answer's last row, so the emoji
/// changes what every row's menu offers and the last row's height. Which row
/// is last matters only once there is an emoji to draw.
private func workCombineAssistantReactionSignature(_ reaction: WorkAssistantReactionInfo, into hasher: inout Hasher) {
  hasher.combine(reaction.emoji)
  if reaction.emoji != nil { hasher.combine(reaction.isLastRow) }
  hasher.combine(reaction.partReactions)
}

/// The row signature of one timeline entry. Shared by a whole entry row and
/// by each piece of a split user message, so both reconfigure on the same
/// changes.
private func workCombineTimelineEntryRowSignature(_ timelineEntry: WorkTimelineEntry, into hasher: inout Hasher) {
  hasher.combine(timelineEntry.id)
  hasher.combine(timelineEntry.timestamp)
  hasher.combine(timelineEntry.rank)
  // Messages take the digest-based fast path below; every other card kind
  // hashes its whole model, so an in-place update (a tool card gaining its
  // result, a subagent card gaining a summary, a pending-input card gaining
  // a resolution) reconfigures the cell and re-measures its height instead
  // of leaving a stale card on screen.
  guard case .message(let message) = timelineEntry.payload else {
    hasher.combine(timelineEntry.payload)
    return
  }
  hasher.combine(message.id)
  hasher.combine(message.role)
  hasher.combine(message.steerId)
  hasher.combine(message.deliveryState)
  hasher.combine(message.processed)
  hasher.combine(message.unprocessedResolution?.action)
  hasher.combine(message.unprocessedResolution?.state)
  hasher.combine(message.unprocessedResolution?.resolvedAt)
  // The CTO's reaction badge on the bubble, and the person's reaction pill
  // under a CTO answer (which adds height).
  hasher.combine(message.ctoReaction)
  hasher.combine(message.assistantReaction)
  hasher.combine(message.assistantPartReactions)
  hasher.combine(message.replyTo)
  workTimelineCombineMessageTextSignature(message, into: &hasher)
  if let preview = message.assistantPreview {
    // A preview is a pure function of the message text, and the text is
    // already in this hash. Its shape is enough to separate two previews of
    // the same message — no need to hash the rendered text, which is
    // O(message) on every refresh.
    hasher.combine(preview.totalLineCount)
    hasher.combine(preview.usesMonospacedRendering)
  }
}

/// Prefers the digest the snapshot fold stamped on the message; only messages
/// built outside the fold pay to hash their text here.
private func workTimelineCombineMessageTextSignature(_ message: WorkChatMessage, into hasher: inout Hasher) {
  hasher.combine(message.markdownRevision)

  // Live assistant deltas already carry a monotonic revision and exact
  // character metadata. Do not count or hash the growing response here: this
  // helper runs as part of the presentation signature on every streaming
  // refresh. The revision is the authoritative invalidation token; the count
  // only keeps the signature useful when a caller inspects it while a message
  // is being assembled.
  if message.markdownRevision > 0 {
    hasher.combine(message.markdownCharacterCount)
    return
  }

  if let digest = message.markdownDigest {
    hasher.combine(digest)
    hasher.combine(message.markdownCharacterCount)
    hasher.combine(message.markdownLineCount)
  } else {
    hasher.combine(message.markdown.utf8.count)
    hasher.combine(message.markdown.hashValue)
  }
}

/// Attach each visible assistant message's preview.
///
/// Assistant answers render whole, so a preview is a pure function of the
/// message: there is no budget to resolve, no anchor to pick, and no floor to
/// carry.
private func workTimelineEntriesWithAssistantPreviews(
  _ entries: [WorkTimelineEntry],
  cache: WorkAssistantPreviewCache
) -> [WorkTimelineEntry] {
  var visibleAssistantMessageIds = Set<String>()
  let hydratedEntries = entries.map { entry -> WorkTimelineEntry in
    guard case .message(var message) = entry.payload,
          message.role == "assistant"
    else { return entry }

    visibleAssistantMessageIds.insert(message.id)
    message.assistantPreview = cache.preview(for: message)
    return WorkTimelineEntry(
      id: entry.id,
      timestamp: entry.timestamp,
      rank: entry.rank,
      payload: .message(message),
      turnId: entry.turnId
    )
  }
  cache.prune(keeping: visibleAssistantMessageIds)
  return hydratedEntries
}

private func workLatestAssistantMessageId(in timeline: [WorkTimelineEntry]) -> String? {
  for entry in timeline.reversed() {
    guard case .message(let message) = entry.payload,
          message.role == "assistant"
    else { continue }
    return message.id
  }
  return nil
}

/// A user message at least this long renders as several rows, split at
/// paragraph breaks into pieces of about `workUserSegmentTargetCharacters`.
/// A pasted 5,000–7,000 pt prompt cost up to 59 ms to measure as one row. The
/// pieces draw as one bubble (`WorkChatMessageBubble.userSegment`).
let workUserSplitCharacterThreshold = 2_000
let workUserSegmentTargetCharacters = 1_200

private final class WorkUserSegmentsCacheBox: NSObject {
  let value: [WorkUserBubbleSegment]
  init(_ value: [WorkUserBubbleSegment]) { self.value = value }
}

private let workUserSegmentsCache: NSCache<NSString, WorkUserSegmentsCacheBox> = {
  let cache = NSCache<NSString, WorkUserSegmentsCacheBox>()
  cache.countLimit = 64
  return cache
}()

/// The pieces of a long user message, or nil when it renders as one row.
/// Splits only at blank lines, so no paragraph (and no fenced block written
/// without blank lines) is cut. A message with no usable break stays whole.
func workUserMessageSegments(_ message: WorkChatMessage) -> [WorkUserBubbleSegment]? {
  // ADE's own message is one folded row, never pieces of a bubble.
  guard message.adeReason == nil else { return nil }
  let text = message.markdown
  guard text.utf8.count >= workUserSplitCharacterThreshold else { return nil }
  // A comment card or a quote is drawn whole: cutting at a blank line would
  // split the block it is parsed from.
  guard !workUserMessageHasStructuredBlocks(text) else { return nil }
  let key = (message.markdownDigest ?? workStableDigest(text)) as NSString
  if let cached = workUserSegmentsCache.object(forKey: key) {
    return cached.value.count > 1 ? cached.value : nil
  }
  var pieces: [String] = []
  var current = ""
  for paragraph in text.components(separatedBy: "\n\n") {
    if !current.isEmpty, current.utf8.count >= workUserSegmentTargetCharacters {
      pieces.append(current)
      current = ""
    }
    current = current.isEmpty ? paragraph : current + "\n\n" + paragraph
  }
  if !current.isEmpty { pieces.append(current) }
  pieces = pieces
    .map { $0.trimmingCharacters(in: .newlines) }
    .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  let segments = pieces.enumerated().map { index, piece in
    WorkUserBubbleSegment(index: index, count: pieces.count, text: piece)
  }
  workUserSegmentsCache.setObject(WorkUserSegmentsCacheBox(segments), forKey: key)
  return segments.count > 1 ? segments : nil
}

/// A finished answer at least this long renders as one row per markdown
/// block, like the latest answer. As one row, a 4,000–7,000 pt answer cost
/// 25–60 ms to measure on the main thread when an older page came in; a block
/// row measures one block. Shorter answers stay one row (fewer cells).
let workAssistantSplitCharacterThreshold = 1_500

/// Same rule as desktop `shouldShowReplyToIndicator`: hide when the reply
/// directly answers the newest person message immediately above it.
func workShouldShowReplyToIndicator(
  in entries: [WorkTimelineEntry],
  at entryIndex: Int,
  replyTo: WorkChatReplyTo?
) -> Bool {
  guard let replyTo else { return false }
  let targetKey = replyTo.targetKey.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !targetKey.isEmpty else { return false }
  let currentTurnId: String?
  if case .message(let currentMessage) = entries[entryIndex].payload {
    currentTurnId = currentMessage.turnId
  } else {
    currentTurnId = nil
  }
  var idx = entryIndex - 1
  while idx >= 0 {
    if case .message(let msg) = entries[idx].payload {
      if msg.role == "user" {
        if msg.writtenByAde || msg.adeReason != nil {
          idx -= 1
          continue
        }
        return !msg.userReactionKeys.contains(targetKey)
      }
      if msg.role == "assistant" {
        if let otherTarget = msg.replyTo?.targetKey.trimmingCharacters(in: .whitespacesAndNewlines), !otherTarget.isEmpty {
          if otherTarget != targetKey { return true }
          idx -= 1
          continue
        }
        if let currentTurnId, let otherTurnId = msg.turnId, otherTurnId != currentTurnId {
          return true
        }
      }
    }
    idx -= 1
  }
  return true
}

/// Assigns each per-part reaction to the markdown block whose text matches it,
/// or to the last block as a fallback so no part reaction is ever lost.
private func workNormalizeReactionMatchText(_ raw: String) -> String {
  let stripped = raw
    .replacingOccurrences(of: "**", with: "")
    .replacingOccurrences(of: "__", with: "")
    .replacingOccurrences(of: "`", with: "")
  return stripped
    .split(whereSeparator: { $0.isWhitespace || $0.isNewline })
    .joined(separator: " ")
    .lowercased()
}

func workPartReactionsByBlockIndex(
  parts: [WorkAssistantPartReaction],
  blocks: [WorkMarkdownBlock]
) -> [Int: [WorkAssistantPartReaction]] {
  guard !parts.isEmpty, !blocks.isEmpty else { return [:] }
  let normalizedBlocks = blocks.map { block -> String in
    let raw: String
    switch block.kind {
    case .code(_, let code):
      raw = code
    default:
      raw = block.kind.inlineTexts.joined(separator: " ")
    }
    return workNormalizeReactionMatchText(raw)
  }
  var result: [Int: [WorkAssistantPartReaction]] = [:]
  let lastIndex = blocks.count - 1
  for part in parts {
    let trimmedQuote = part.quote.trimmingCharacters(in: .whitespacesAndNewlines)
    let unclipped = trimmedQuote.hasSuffix("…") ? String(trimmedQuote.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines) : trimmedQuote
    let needle = workNormalizeReactionMatchText(unclipped)
    var matchedIndex: Int?
    if !needle.isEmpty {
      matchedIndex = normalizedBlocks.firstIndex { $0 == needle }
        ?? normalizedBlocks.firstIndex { $0.contains(needle) }
    }
    // Fallback: if the quoted part can no longer be found, place its chip on
    // the message's last block alongside the whole-message chip.
    result[matchedIndex ?? lastIndex, default: []].append(part)
  }
  return result
}

func workTimelineRenderEntries(
  from entries: [WorkTimelineEntry],
  streamingAssistantMessageId: String?,
  splitAssistantMessageId: String? = nil
) -> [WorkTimelineRenderEntry] {
  var rendered: [WorkTimelineRenderEntry] = []
  rendered.reserveCapacity(entries.count)

  for (entryIndex, entry) in entries.enumerated() {
    if case .message(let message) = entry.payload,
       message.role == "user",
       let segments = workUserMessageSegments(message) {
      for segment in segments {
        let id = segment.index == 0 ? entry.id : "\(entry.id)-part\(segment.index)"
        rendered.append(WorkTimelineRenderEntry(
          id: id,
          sourceEntryId: entry.id,
          timestamp: entry.timestamp,
          payload: .userSegment(WorkUserSegmentRenderModel(entry: entry, message: message, segment: segment))
        ))
      }
      continue
    }
    guard case .message(let message) = entry.payload,
          message.role == "assistant"
    else {
      rendered.append(WorkTimelineRenderEntry(
        id: entry.id,
        sourceEntryId: entry.id,
        timestamp: entry.timestamp,
        payload: .entry(entry)
      ))
      continue
    }

    let preview = message.assistantPreview ?? workAssistantMessagePreview(message.markdown)
    let shownReplyTo = workShouldShowReplyToIndicator(in: entries, at: entryIndex, replyTo: message.replyTo)
      ? message.replyTo
      : nil
    let shouldSplitAssistantMessage = (
      message.id == streamingAssistantMessageId
      || message.id == splitAssistantMessageId
      || preview.totalCharacterCount >= workAssistantSplitCharacterThreshold
    )
    guard shouldSplitAssistantMessage else {
      var updatedMessage = message
      updatedMessage.replyTo = shownReplyTo
      let updatedEntry = WorkTimelineEntry(
        id: entry.id,
        timestamp: entry.timestamp,
        rank: entry.rank,
        payload: .message(updatedMessage),
        turnId: entry.turnId
      )
      rendered.append(WorkTimelineRenderEntry(
        id: entry.id,
        sourceEntryId: entry.id,
        timestamp: entry.timestamp,
        payload: .entry(updatedEntry)
      ))
      continue
    }

    let accessibilityLabel = workAssistantMessageAccessibilityLabel(preview)

    // A truncated tail can start inside a fenced tree and omit the opening
    // fence. Classify the authoritative full message so markdown prose never
    // flips into the tiny whole-message monospace renderer while paginating.
    if preview.usesMonospacedRendering {
      let model = WorkAssistantMonospacedRenderModel(
        // Keep the first rendered row anchored to the source timeline entry so
        // Show More can restore it after the preview changes anchor.
        id: entry.id,
        messageId: message.id,
        turnId: message.turnId,
        itemId: message.itemId,
        text: preview.text,
        accessibilityLabel: accessibilityLabel,
        sourceDigest: "\(message.markdownDigest ?? ""):\(message.markdownRevision)",
        reaction: WorkAssistantReactionInfo(
          key: message.assistantReactionKey,
          emoji: message.assistantReaction,
          partReactions: message.assistantPartReactions
        ),
        replyTo: shownReplyTo
      )
      rendered.append(WorkTimelineRenderEntry(
        id: model.id,
        sourceEntryId: entry.id,
        timestamp: entry.timestamp,
        payload: .assistantMonospaced(model)
      ))
    } else {
      let blocks = message.id == streamingAssistantMessageId
        ? parseMarkdownBlocksForStreaming(
          preview.text,
          cacheKey: "\(message.id):preview",
          appendOnly: true
        )
        : parseMarkdownBlocks(
          preview.text,
          // The fold's digest hashes `markdown`; it names `preview.text` only
          // when normalizing line endings changed nothing (same length).
          digest: message.markdownRevision == 0 && preview.text.utf8.count == message.markdown.utf8.count
            ? message.markdownDigest
            : nil
        )
      rendered.reserveCapacity(rendered.count + blocks.count)
      let streamingTailBlockId = message.id == streamingAssistantMessageId ? blocks.last?.id : nil
      let partReactionsByBlock = workPartReactionsByBlockIndex(parts: message.assistantPartReactions, blocks: blocks)
      for (blockIndex, block) in blocks.enumerated() {
        let model = WorkAssistantMarkdownBlockRenderModel(
          id: blockIndex == 0 ? entry.id : "\(entry.id)-\(block.id)",
          messageId: message.id,
          turnId: message.turnId,
          itemId: message.itemId,
          block: block,
          isStreamingTail: block.id == streamingTailBlockId,
          isMessageStreaming: message.id == streamingAssistantMessageId,
          reaction: WorkAssistantReactionInfo(
            key: message.assistantReactionKey,
            emoji: message.assistantReaction,
            partReactions: partReactionsByBlock[blockIndex] ?? [],
            isLastRow: blockIndex == blocks.count - 1
          ),
          replyTo: blockIndex == 0 ? shownReplyTo : nil
        )
        rendered.append(WorkTimelineRenderEntry(
          id: model.id,
          sourceEntryId: entry.id,
          timestamp: entry.timestamp,
          payload: .assistantMarkdownBlock(model)
        ))
      }
    }
  }

  return rendered
}
