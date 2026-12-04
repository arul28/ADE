import XCTest
@testable import ADE

final class WorkAssistantRenderingTests: XCTestCase {
  func testSubagentGridFitsCompactWidthsAndFillsShortRows() {
    let compactColumns = workSubagentGridColumnsPerRow(isCompactWidth: true)
    let regularColumns = workSubagentGridColumnsPerRow(isCompactWidth: false)

    XCTAssertEqual(compactColumns, 1)
    XCTAssertEqual(regularColumns, 3)
    // Lines of `columnsPerRow` tiles; a short last line keeps the remainder and
    // its tiles share the full width. A phone is one column.
    XCTAssertEqual(workSubagentGridLines(count: 0, columnsPerRow: compactColumns), [])
    XCTAssertEqual(workSubagentGridLines(count: 1, columnsPerRow: compactColumns), [0..<1])
    XCTAssertEqual(workSubagentGridLines(count: 3, columnsPerRow: compactColumns), [0..<1, 1..<2, 2..<3])
    XCTAssertEqual(workSubagentGridLines(count: 4, columnsPerRow: compactColumns), [0..<1, 1..<2, 2..<3, 3..<4])
    XCTAssertEqual(workSubagentGridLines(count: 5, columnsPerRow: regularColumns), [0..<3, 3..<5])
  }

  func testSourcesDecodeMapAndAppearInChatInfoSnapshot() throws {
    let dataOnly = try AgentChatEvent.decode(from: [
      "type": "sources",
      "sources": [[
        "kind": "citation",
        "url": "https://example.com/guide",
        "title": "Guide",
        "cited": true,
      ]],
      "sourceRefsOmittedForMobile": 2,
      "turnId": "turn-1",
    ])
    guard case .sources(let refs, _, let turnId, let omitted) = dataOnly else {
      return XCTFail("sources event should decode as source references")
    }
    XCTAssertEqual(refs.first?.url, "https://example.com/guide")
    XCTAssertEqual(refs.first?.title, "Guide")
    XCTAssertEqual(turnId, "turn-1")
    XCTAssertEqual(omitted, 2)

    let toolResult = try AgentChatEvent.decode(from: [
      "type": "tool_result",
      "tool": "WebSearch",
      "result": "done",
      "itemId": "tool-1",
      "status": "completed",
      "sources": [["kind": "web_search_result", "url": "https://example.com/guide", "query": "guide"]],
    ])
    guard case .toolResult(_, _, _, _, _, _, _, let toolSources, _) = toolResult else {
      return XCTFail("tool_result source refs should decode")
    }
    XCTAssertEqual(toolSources?.first?.kind, "web_search_result")
    XCTAssertEqual(toolSources?.first?.query, "guide")

    let mapped = makeWorkChatEvent(from: dataOnly)
    guard case .sources(let mappedRefs, let mappedTurnId, let mappedOmitted) = mapped else {
      return XCTFail("source refs should survive Work event mapping")
    }
    XCTAssertEqual(mappedRefs, refs)
    XCTAssertEqual(mappedTurnId, turnId)
    XCTAssertEqual(mappedOmitted, omitted)
  }

  func testSourceListCapsVisibleRefsAndCountsMobileOmissions() {
    let refs = (0..<40).map { index in
      AgentChatSourceRef(
        kind: "web",
        url: "https://example.com/page-\(index)",
        title: "Page \(index)",
        snippet: nil,
        path: nil,
        lineStart: nil,
        lineEnd: nil,
        query: nil,
        cited: nil
      )
    }
    let list = buildWorkChatSourceList(from: [
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-24T00:00:00.000Z",
        sequence: 1,
        event: .sources(refs: refs, turnId: "turn-1", omittedForMobile: 5)
      ),
    ])

    XCTAssertEqual(list.refs.count, 32)
    XCTAssertEqual(list.omittedCount, 13)
    XCTAssertEqual(list.countsByTurn["turn-1"], 45)
  }

  func testAssistantMessageMarkdownWithPaddedTableIsNotMonospaced() {
    let markdown = """
    Here's the summary of the run:

    | File            | Status   |
    |-----------------|----------|
    | AppDelegate     | modified |
    | SceneDelegate   | deleted  |

    All tests passed. Let me know if you want the diff.
    """
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessageFencedCodeWithAlignedColumnsIsNotMonospaced() {
    let markdown = """
    The tests all pass now:

    ```
    Suite ADETests started
    testPreview        passed   0.003s
    testTimeline       passed   0.108s
    ```

    I also cleaned up the helper while I was in there.
    """
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessageFencedWireframeGlyphsAreNotMonospaced() {
    let markdown = """
    Proposed layout:

    ```
    ┌─────────┬─────────┐
    │ sidebar │ content │
    └─────────┴─────────┘
    ```

    The sidebar keeps its fixed width.
    """
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessageFencedUnicodeTreeOutputIsNotMonospaced() {
    let markdown = """
    Here's the new layout of the module:

    ```
    apps/ios/ADE/Views/Work
    ├── WorkChatSessionView.swift
    ├── WorkMarkdownParsing.swift
    │   └── WorkMarkdownViews.swift
    └── WorkChatHeaderAndMessageViews.swift
    ```

    The parser helpers stay in one file.
    """
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessageUnfencedWireframeStaysMonospaced() {
    let markdown = (1...40).map { "│ pane \($0)  │" }.joined(separator: "\n")
    XCTAssertTrue(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessagePlainAsciiLayoutDominatedByAlignedColumnsIsMonospaced() {
    let markdown = (1...30).map { "[Button \($0)]      [Input field \($0)]" }.joined(separator: "\n")
    XCTAssertTrue(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testAssistantMessageProseWithFewAlignedLinesIsNotMonospaced() {
    let prose = (1...20).map { "This is regular prose line number \($0) in the final answer." }
    let aligned = ["column a      column b", "value 1       value 2"]
    let markdown = (prose + aligned).joined(separator: "\n")
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))
  }

  func testLatestAssistantAnswerWithPaddedTableRendersFullMarkdownWithoutShowMore() {
    let tableLines = (1...20).map { "| file-\($0).swift    | modified |" }
    let markdown = (
      ["Here's where things landed:", "", "| File | Status |", "|------|--------|"]
        + tableLines
        + ["", "Everything is committed on the branch."]
    ).joined(separator: "\n")
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))

    let preview = workAssistantMessagePreview(markdown)
    XCTAssertEqual(preview.text, markdown)

    var message = makeAssistantMessage(id: "assistant-table-answer", markdown: markdown)
    message.assistantPreview = preview
    let rendered = workTimelineRenderEntries(
      from: [makeMessageEntry(message)],
      streamingAssistantMessageId: nil,
      splitAssistantMessageId: message.id
    )
    assertMarkdownOnly(rendered)
  }


  func testFiftyFourLineProseAndFencedTreeRendersFullyWithoutShowMore() {
    let markdownLines = (
      ["Here is the result:", "", "```", "root"]
        + (1...42).map { "├── item-\($0)" }
        + ["└── final-item", "```", "", "The tree is complete.", "All expected files are present.", "No files were omitted.", "The checks passed.", "That is the full result."]
    )
    XCTAssertEqual(markdownLines.count, 54)
    let markdown = markdownLines.joined(separator: "\n")
    XCTAssertFalse(workAssistantMessageUsesMonospacedPreview(markdown))

    let preview = workAssistantMessagePreview(markdown)
    XCTAssertEqual(preview.text, markdown)

    var message = makeAssistantMessage(id: "assistant-fifty-four-lines", markdown: markdown)
    message.assistantPreview = preview
    let rendered = workTimelineRenderEntries(
      from: [makeMessageEntry(message)],
      streamingAssistantMessageId: nil,
      splitAssistantMessageId: message.id
    )
    assertMarkdownOnly(rendered)
  }

  // MARK: - Nothing is ever truncated

  /// The owner's rule, at the seam every render path goes through: the preview
  /// hands back the WHOLE message and reports its real counts, so no caller has
  /// a "visible vs total" gap to draw a "Show more" row from.
  func testAssistantPreviewRendersTheWholeMessage() {
    let markdown = (1...1_200).map { "Line \($0): the agent explained another step." }
      .joined(separator: "\n")

    let preview = workAssistantMessagePreview(markdown)
    XCTAssertEqual(preview.text, markdown)
    XCTAssertEqual(preview.totalLineCount, 1_200)
    XCTAssertEqual(preview.totalCharacterCount, markdown.count)
  }

  /// A very wide monospaced answer used to walk the slower 24-line ladder.
  /// It renders whole too.
  func testWideMonospacedAnswerRendersWhole() {
    let markdown = (1...400).map { _ in String(repeating: "█", count: 200) }
      .joined(separator: "\n")
    let preview = workAssistantMessagePreview(markdown)
    XCTAssertEqual(preview.text, markdown)
  }


  // MARK: - Position-stable block ids

  func testMarkdownBlockIdsAreIndexBasedAndSurviveContentEdits() {
    let before = parseMarkdownBlocks("First paragraph.\n\n## Heading\n\nSecond paragraph.")
    let after = parseMarkdownBlocks("First paragraph, revised.\n\n## Heading\n\nSecond paragraph.")

    XCTAssertEqual(before.map(\.id), after.map(\.id))
    XCTAssertEqual(before.map(\.id), (0..<before.count).map { "markdown-block-\($0)" })
    // Identity is stable, but the change is still visible to change detection.
    XCTAssertNotEqual(before[0].digest, after[0].digest)
    XCTAssertEqual(before[1].digest, after[1].digest)
    XCTAssertNotEqual(before[0], after[0])
  }

  func testStreamingBlockIdsMatchTheWholeTextParse() {
    let markdown = "Intro paragraph.\n\n```swift\nlet x = 1\n```\n\nClosing paragraph."
    let streamed = parseMarkdownBlocksForStreaming(markdown, cacheKey: "streaming-id-parity")
    let whole = parseMarkdownBlocks(markdown)
    XCTAssertEqual(streamed.map(\.id), whole.map(\.id))
    XCTAssertEqual(streamed.map(\.digest), whole.map(\.digest))
  }

  /// A streaming message grows one delta at a time. Every already-rendered row
  /// has to keep its identity across those deltas, or the LazyVStack rebuilds
  /// the whole subtree on every frame instead of updating the tail.
  func testStreamingDeltasDoNotChurnEarlierBlockIds() {
    let head = "Intro paragraph.\n\n## Findings\n\n"
    let first = parseMarkdownBlocksForStreaming(head + "Partial", cacheKey: "streaming-churn")
    let second = parseMarkdownBlocksForStreaming(head + "Partial answer, now longer.", cacheKey: "streaming-churn")
    XCTAssertGreaterThanOrEqual(first.count, 2)
    XCTAssertEqual(Array(first.prefix(2)).map(\.id), Array(second.prefix(2)).map(\.id))
    XCTAssertEqual(Array(first.prefix(2)), Array(second.prefix(2)))
  }

  /// The result box shows a slice; the clipboard never does.
  func testToolResultBoxSeparatesWhatIsShownFromWhatIsCopied() {
    let resultText = String(repeating: "x", count: workToolResultTruncateLimit + 400)
    let collapsed = workToolResultBlockText(resultText, expanded: false)
    XCTAssertTrue(collapsed.didTruncate)
    XCTAssertLessThan(collapsed.displayed.count, resultText.count)
    XCTAssertEqual(collapsed.copy, resultText)

    let expanded = workToolResultBlockText(resultText, expanded: true)
    XCTAssertFalse(expanded.didTruncate)
    XCTAssertEqual(expanded.displayed, resultText)
    XCTAssertEqual(expanded.copy, resultText)
  }

  // MARK: - Hybrid expand ladder

  func testHybridLadderStepsOnceInPlaceThenOffersTheViewer() {
    XCTAssertEqual(
      workTruncatedOutputAffordance(isTruncated: true, hasExpandedInPlace: false, isClipped: false),
      .showMore
    )
    XCTAssertEqual(
      workTruncatedOutputAffordance(isTruncated: true, hasExpandedInPlace: true, isClipped: false),
      .openFullOutput
    )
  }

  /// Nothing truncated and nothing clipped means nothing to offer — the ladder
  /// must not leave a permanent control under every box.
  func testHybridLadderOffersNothingWhenTheWholeBoxIsVisible() {
    XCTAssertEqual(
      workTruncatedOutputAffordance(isTruncated: false, hasExpandedInPlace: false, isClipped: false),
      .none
    )
    XCTAssertEqual(
      workTruncatedOutputAffordance(isTruncated: false, hasExpandedInPlace: true, isClipped: false),
      .none
    )
  }

  /// Expanding a box that clips at a fixed height adds text nobody can see, so
  /// a fully-expanded-but-clipped box goes straight to the viewer.
  func testHybridLadderOffersTheViewerForAClippedBox() {
    XCTAssertEqual(
      workTruncatedOutputAffordance(isTruncated: false, hasExpandedInPlace: true, isClipped: true),
      .openFullOutput
    )
  }





  func testOutputBoxOverflowsCountsWrappedLinesForAWrappingBox() {
    let short = "one\ntwo\nthree"
    XCTAssertFalse(workOutputBoxOverflows(short, lineCapacity: 11, columnCapacity: 46))

    let tall = (1...40).map { "line \($0)" }.joined(separator: "\n")
    XCTAssertTrue(workOutputBoxOverflows(tall, lineCapacity: 11, columnCapacity: 46))

    // One long line wraps into many in a wrapping box…
    let oneLongLine = String(repeating: "y", count: 46 * 12)
    XCTAssertTrue(workOutputBoxOverflows(oneLongLine, lineCapacity: 11, columnCapacity: 46))
    // …and stays one line in a box that scrolls horizontally instead.
    XCTAssertFalse(workOutputBoxOverflows(oneLongLine, lineCapacity: 11, columnCapacity: nil))
  }

  func testOutputBoxOverflowsCountsOnlyHardBreaksForADiff() {
    let diff = (1...30).map { "+ added line \($0)" }.joined(separator: "\n")
    XCTAssertTrue(workOutputBoxOverflows(diff, lineCapacity: workDiffOutputBoxLineCapacity, columnCapacity: nil))
    XCTAssertFalse(workOutputBoxOverflows(diff, lineCapacity: 40, columnCapacity: nil))
    XCTAssertFalse(workOutputBoxOverflows("", lineCapacity: 11, columnCapacity: nil))
  }

  // MARK: - Viewer search

  func testViewerSearchCountsEveryOccurrenceNotEveryLine() {
    let lines = ["alpha beta alpha", "gamma", "ALPHA"]
    XCTAssertEqual(workOutputViewerMatchLines(lines, query: "alpha"), [0, 0, 2])
    XCTAssertEqual(workOutputViewerMatchLines(lines, query: "delta"), [])
    XCTAssertEqual(workOutputViewerMatchLines(lines, query: "   "), [])
  }

  func testViewerSearchStepsWrapAtBothEnds() {
    XCTAssertEqual(workOutputViewerSteppedMatchIndex(current: 2, delta: 1, count: 3), 0)
    XCTAssertEqual(workOutputViewerSteppedMatchIndex(current: 0, delta: -1, count: 3), 2)
    XCTAssertEqual(workOutputViewerSteppedMatchIndex(current: 0, delta: 1, count: 0), 0)
  }

  // MARK: - Helpers

  private func makeAssistantMessage(id: String, markdown: String) -> WorkChatMessage {
    WorkChatMessage(
      id: id,
      role: "assistant",
      markdown: markdown,
      timestamp: "2026-07-22T00:00:01.000Z",
      turnId: "turn-1",
      itemId: "item-1"
    )
  }

  private func makeMessageEntry(_ message: WorkChatMessage) -> WorkTimelineEntry {
    WorkTimelineEntry(id: "message-\(message.id)", timestamp: message.timestamp, rank: 0, payload: .message(message))
  }

  private func assertMarkdownOnly(_ rendered: [WorkTimelineRenderEntry], file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(rendered.contains { if case .assistantMarkdownBlock = $0.payload { return true }; return false }, file: file, line: line)
    XCTAssertFalse(rendered.contains { if case .assistantMonospaced = $0.payload { return true }; return false }, file: file, line: line)
  }
}

/// The lane→PR gate `WorkSessionDestinationView` reads before it resolves a PR
/// or hands a badge to the chat view. CTO reuses that destination with a
/// synthetic lane id, so the gate — not `showsLaneActions` alone — is what keeps
/// the project's primary-lane PR out of the CTO composer.
final class WorkChatLanePrPolicyTests: XCTestCase {
  /// A resolved primary-lane PR, i.e. exactly what the CTO chat used to inherit.
  private func makeTag() -> LanePrTag {
    LanePrTag(
      source: .ade,
      prId: "pr-1",
      githubPrNumber: 1235,
      githubUrl: "https://github.com/example/ade/pull/1235",
      title: "Mobile sync host recovery",
      state: "open",
      headBranch: "ade/8eab2d87",
      updatedAt: "2026-09-11T00:00:00.000Z"
    )
  }

  func testCtoConfigurationResolvesNoLanePr() {
    let policy = WorkChatLanePrPolicy(showsLaneActions: false)
    XCTAssertFalse(policy.resolvesLanePr)
    XCTAssertFalse(policy.rendersPrBadge)
  }

  func testLaneBackedChatResolvesAndRendersLanePr() {
    let policy = WorkChatLanePrPolicy(showsLaneActions: true)
    XCTAssertTrue(policy.resolvesLanePr)
    XCTAssertTrue(policy.rendersPrBadge)
  }

  /// The composer badge input itself: even when a lane PR is somehow in state,
  /// a lane-action-free chat passes `nil` to `WorkChatSessionView`.
  func testCtoConfigurationPassesNoPrBadgeEvenWithAResolvedTag() {
    let tag = makeTag()
    let ctoPolicy = WorkChatLanePrPolicy(showsLaneActions: false)
    let ctoBadge = ctoPolicy.rendersPrBadge ? workChatPrBadgeModel(tag: tag, pr: nil) : nil
    XCTAssertNil(ctoBadge)

    let lanePolicy = WorkChatLanePrPolicy(showsLaneActions: true)
    let laneBadge = lanePolicy.rendersPrBadge ? workChatPrBadgeModel(tag: tag, pr: nil) : nil
    XCTAssertEqual(laneBadge?.title, "Mobile sync host recovery")
  }
}

/// The CTO composer's send-mode filter (`workChatActiveSendCapability`). The
/// host caps the identity session's steer queue at zero and rewrites a queued
/// delivery into the provider's first live-redirect mode, so offering "send
/// after turn" there would promise a wait that never happens. Desktop applies
/// the same filter in `AgentChatComposer.tsx`; these pin the iOS half, and the
/// unchanged half for every ordinary chat that shares this composer.
final class WorkChatActiveSendCapabilityTests: XCTestCase {
  func testCtoSurfaceOffersNoQueueModeForEveryEligibleProvider() {
    // Read off the eligibility contract rather than restating the list.
    for provider in ctoLiveRedirectProviders {
      let capability = workChatActiveSendCapability(provider: provider, liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
      XCTAssertFalse(capability.modes.contains(.queue), "expected \(provider) CTO menu to drop queue")
      XCTAssertFalse(capability.modes.isEmpty, "expected \(provider) CTO menu to keep a live-redirect mode")
    }
  }

  func testCtoSurfaceKeepsExactlyTheLiveRedirectModesInMenuOrder() {
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "claude", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes,
      [.inline, .interrupt]
    )
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "codex", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes,
      [.inline]
    )
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes,
      [.inline, .interrupt]
    )
  }

  /// The primary send button labels itself with `defaultMode`, so a queue
  /// default would name a mode the caret menu no longer lists.
  func testCtoDefaultModeIsNeverQueue() {
    for provider in ctoLiveRedirectProviders {
      let capability = workChatActiveSendCapability(provider: provider, liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
      XCTAssertNotEqual(capability.defaultMode, .queue, "expected \(provider) CTO default to redirect")
      XCTAssertEqual(capability.defaultMode, capability.modes.first)
    }
  }

  /// Family collapse still applies: a CTO session labelled `claude-code` or
  /// `cursor-agent` must not fall through to the queue-only default arm.
  func testCtoSurfaceNormalizesProviderFamilyAliases() {
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "claude-code", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes,
      [.inline, .interrupt]
    )
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "cursor-agent", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes,
      [.inline, .interrupt]
    )
  }

  /// Copy and interrupt wording are untouched by the filter — only the menu
  /// contents change.
  func testCtoSurfaceKeepsAgentLabelAndInterruptWording() {
    let cursor = workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(cursor.agentLabel, "Cursor")
    XCTAssertTrue(cursor.interruptContinues)

    let claude = workChatActiveSendCapability(provider: "claude", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(claude.agentLabel, "Claude")
    XCTAssertFalse(claude.interruptContinues)
  }

  /// The regression guard that matters most: this composer is every chat on the
  /// phone, so an ordinary chat must see the provider table verbatim — here an
  /// inline-capable provider and a queue-only one.
  func testOrdinaryChatKeepsEveryProviderMenuUnchanged() {
    for provider in ["claude", "codex", "cursor", "claude-code", "qwen", "kimi", "grok", "copilot", "droid"] {
      XCTAssertEqual(
        workChatActiveSendCapability(provider: provider, liveRedirectOnly: false, hostSupportsOpenCodeSteer: true),
        WorkActiveSendCapability.forProvider(provider),
        "expected \(provider) to keep its unfiltered menu outside the CTO"
      )
    }
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "claude", liveRedirectOnly: false, hostSupportsOpenCodeSteer: true).modes,
      [.inline, .queue, .interrupt]
    )
    XCTAssertEqual(
      workChatActiveSendCapability(provider: "qwen", liveRedirectOnly: false, hostSupportsOpenCodeSteer: true).modes,
      [.queue]
    )
  }

  /// Safety rule, mirrored from desktop: filtering must never empty the menu.
  /// No CTO-eligible provider is queue-only today, so this is unreachable in
  /// the product — but an empty send menu is a dead end and must stay
  /// impossible if some other caller ever sets the flag.
  func testQueueOnlyProviderKeepsItsRealMenuUnderTheCtoFilter() {
    for provider in ["qwen", "grok", "droid"] {
      let filtered = workChatActiveSendCapability(provider: provider, liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
      XCTAssertEqual(filtered, WorkActiveSendCapability.forProvider(provider), "expected \(provider) menu kept")
      XCTAssertFalse(filtered.modes.isEmpty, "expected \(provider) menu to stay non-empty")
    }
    // Kimi is not queue-only any more: ADE runs its interrupt (stop, then send),
    // so the filter leaves that one mode, which continues on the same thread.
    let kimi = workChatActiveSendCapability(provider: "kimi", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(kimi.modes, [.interrupt])
    XCTAssertTrue(kimi.interruptContinues)
  }

  func testOpenCodeRequiresHostInboxSteerForComposerAndStagedPromotion() {
    let oldHostComposer = workChatActiveSendCapability(
      provider: "opencode",
      liveRedirectOnly: false,
      hostSupportsOpenCodeSteer: false
    )
    XCTAssertEqual(oldHostComposer.modes, [.queue])
    XCTAssertEqual(oldHostComposer.defaultMode, .queue)

  }

  /// A Cursor CLOUD run steers too (SDK 1.5.2 `steerRun`; an account without
  /// cloud steering stages the message and says so), so the phone offers the
  /// same modes as for a local Cursor run, as the desktop pane does.
  func testCursorCloudOffersTheSameSendModesAsLocal() {
    let local = workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: false, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(local.modes, [.inline, .queue, .interrupt])
    XCTAssertEqual(local.defaultMode, .inline)

    let cloud = workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: false, runsInCloud: true, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(cloud.modes, local.modes)
    XCTAssertEqual(cloud.defaultMode, .inline)
    XCTAssertTrue(cloud.interruptContinues)

    // On the CTO surface queue is filtered out, leaving inline and interrupt.
    let cloudCto = workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: true, runsInCloud: true, hostSupportsOpenCodeSteer: true)
    XCTAssertEqual(cloudCto.modes, [.inline, .interrupt])
    XCTAssertEqual(cloudCto.defaultMode, .inline)
  }

  /// The composer hides the picker for a single-mode provider, so the CTO on
  /// Codex gets a plain send button rather than a one-item menu, while Claude
  /// and Cursor each keep a real two-way choice.
  func testCtoPickerRemainsAChoiceOnlyWhereMoreThanOneModeSurvives() {
    XCTAssertEqual(workChatActiveSendCapability(provider: "claude", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes.count, 2)
    XCTAssertEqual(workChatActiveSendCapability(provider: "codex", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes.count, 1)
    XCTAssertEqual(workChatActiveSendCapability(provider: "cursor", liveRedirectOnly: true, hostSupportsOpenCodeSteer: true).modes.count, 2)
  }

  // MARK: - Silent reaction wake

  /// A settled reaction wakes the scout in a turn whose `status` the host marks
  /// `silentTurn`. The phone must not read that as the scout working — the wake
  /// row and the working indicator stay hidden — until the host promotes the
  /// same turn with a plain `started` once the scout replies or runs real work.
  func testSilentReactionWakeTurnDoesNotReadAsWorking() {
    let silent = """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:01.000Z","sequence":1,"event":{"type":"status","turnStatus":"started","silentTurn":true,"turnId":"turn-1"}}
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:02.000Z","sequence":2,"event":{"type":"user_message","text":"Silent reaction wake: 👍 on: \\"Deployed\\"","turnId":"turn-1","metadata":{"hostContinuation":{"reason":"cto_reaction_wake","label":"Noted your reaction"}}}}
    """
    let silentTranscript = parseWorkChatTranscript(silent)
    XCTAssertEqual(silentTranscript.first?.statusSilentTurn, true)
    XCTAssertFalse(workTranscriptIndicatesActiveTurn(silentTranscript), "a silent wake must not animate the working indicator")
    XCTAssertEqual(silentTranscript.last?.userMessageAdeReason, "cto_reaction_wake")

    // The same turn promoted: the host sends a plain `started` after the reply.
    let promoted = silent + "\n" + """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:03.000Z","sequence":3,"event":{"type":"status","turnStatus":"started","turnId":"turn-1"}}
    """
    XCTAssertTrue(workTranscriptIndicatesActiveTurn(parseWorkChatTranscript(promoted)))

    // A plain start with no silent marker is unaffected.
    let plain = """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:01.000Z","sequence":1,"event":{"type":"status","turnStatus":"started","turnId":"turn-1"}}
    """
    XCTAssertNil(parseWorkChatTranscript(plain).first?.statusSilentTurn)
    XCTAssertTrue(workTranscriptIndicatesActiveTurn(parseWorkChatTranscript(plain)))
  }

  // MARK: - Work-board move (chat side)

  /// The host writes the board-drag nudge as a `user_message`. Rendering it as
  /// a user bubble would put words in the user's mouth they never typed — the
  /// same rule desktop's `AgentChatMessageList` states — so the parser has to
  /// lift it out of the user-message path entirely.
  func testBoardMoveArrivesAsANoticeRatherThanAUserBubble() {
    let raw = """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:01.000Z","sequence":1,"event":{"type":"user_message","text":"The user moved this to Done on the board.","turnId":"turn-1","metadata":{"boardMove":{"from":"needs_you","to":"done","at":"2026-09-12T00:00:01.000Z","moveId":"move-1"}}}}
    """
    let transcript = parseWorkChatTranscript(raw)
    XCTAssertEqual(transcript.count, 1)
    guard case .systemNotice(let kind, let message, let detail, _, _) = transcript[0].event else {
      return XCTFail("expected a system notice, got \(transcript[0].event)")
    }
    XCTAssertEqual(kind, "board_move")
    // The EXACT sentence the agent received, so the phone and the agent cannot
    // be told two different things.
    XCTAssertEqual(message, "The user moved this to Done on the board.")
    // Columns pass through raw; only the card turns them into words.
    XCTAssertEqual(detail, "needs_you|done")
  }

  /// An ordinary user message must be unaffected — the lift is keyed to the
  /// `boardMove` marker and nothing else.
  func testPlainUserMessageStillRendersAsAUserMessage() {
    let raw = """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:01.000Z","sequence":1,"event":{"type":"user_message","text":"ship it","turnId":"turn-1"}}
    """
    guard case .userMessage(let text, _, _, _, _, _) = parseWorkChatTranscript(raw)[0].event else {
      return XCTFail("expected a user message")
    }
    XCTAssertEqual(text, "ship it")
  }

  /// The card reads the way the board header reads: labels, never wire ids.
  func testBoardMoveCardNamesColumnsTheWayTheBoardDoes() {
    let raw = """
    {"sessionId":"chat-1","timestamp":"2026-09-12T00:00:01.000Z","sequence":1,"event":{"type":"user_message","text":"The user moved this to Done on the board.","turnId":"turn-1","metadata":{"boardMove":{"from":"needs_you","to":"done","at":"2026-09-12T00:00:01.000Z","moveId":"move-1"}}}}
    """
    let snapshot = buildWorkChatTimelineSnapshot(
      transcript: parseWorkChatTranscript(raw),
      fallbackEntries: [],
      artifacts: [],
      localEchoMessages: []
    )
    let cards = snapshot.timeline.compactMap { entry -> WorkEventCardModel? in
      guard case .eventCard(let card) = entry.payload else { return nil }
      return card.title == "Moved on the board" ? card : nil
    }
    XCTAssertEqual(cards.count, 1, "expected exactly one board-move card")
    XCTAssertEqual(cards.first?.metadata, ["Needs you → Done"])
    XCTAssertEqual(cards.first?.body, "The user moved this to Done on the board.")
    // A move card is identity for an action the user took, not an alarm.
    XCTAssertEqual(cards.first?.tint, ColorToken.secondary)
  }

  /// A host that names a column this build has never heard of should still be
  /// legible: the raw id is the fallback, not a blank or a guess.
  func testUnknownBoardColumnFallsBackToItsRawId() {
    XCTAssertEqual(workBoardColumnLabel("needs_you"), "Needs you")
    XCTAssertEqual(workBoardColumnLabel("waiting"), "Waiting")
    XCTAssertEqual(workBoardColumnLabel("blocked"), "blocked")
  }

  func testLegacyProviderRetryNoticesStayOutOfMobileTimeline() {
    let transcript: [WorkChatEnvelope] = [
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-16T00:00:01.000Z",
        sequence: 1,
        event: .systemNotice(
          kind: "provider_health",
          message: "Claude API retry 2/10: unknown",
          detail: "Retrying in 4s.",
          turnId: "turn-1",
          steerId: nil
        )
      ),
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-16T00:00:02.000Z",
        sequence: 2,
        event: .systemNotice(
          kind: "warning",
          message: "Falling back from WebSockets to HTTPS transport, request timed out",
          detail: nil,
          turnId: "turn-1",
          steerId: nil
        )
      ),
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-16T00:00:03.000Z",
        sequence: 3,
        event: .systemNotice(
          kind: "provider_health",
          message: "OpenCode hit a provider error and is retrying automatically (attempt 2).",
          detail: "The provider retried the request before continuing.",
          turnId: "turn-1",
          steerId: nil
        )
      ),
    ]

    let snapshot = buildWorkChatTimelineSnapshot(
      transcript: transcript,
      fallbackEntries: [],
      artifacts: [],
      localEchoMessages: []
    )

    XCTAssertFalse(snapshot.eventCards.contains { card in
      card.body?.contains("retry") == true || card.body?.contains("WebSockets") == true
    })
    XCTAssertFalse(snapshot.timeline.contains { entry in
      guard case .eventCard(let card) = entry.payload else { return false }
      return card.body?.contains("retry") == true || card.body?.contains("WebSockets") == true
    })
  }

  func testLegacyClaudeAuthenticationFailureStaysVisibleOnMobileTimeline() {
    let transcript: [WorkChatEnvelope] = [
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-16T00:00:01.000Z",
        sequence: 1,
        event: .systemNotice(
          kind: "warning",
          message: "Claude API retry 2/10: authentication failed",
          detail: "HTTP 401",
          turnId: "turn-1",
          steerId: nil
        )
      ),
    ]

    let snapshot = buildWorkChatTimelineSnapshot(
      transcript: transcript,
      fallbackEntries: [],
      artifacts: [],
      localEchoMessages: []
    )

    XCTAssertTrue(snapshot.eventCards.contains { card in
      card.body == "Claude API retry 2/10: authentication failed"
    })
    XCTAssertTrue(snapshot.timeline.contains { entry in
      guard case .eventCard(let card) = entry.payload else { return false }
      return card.body == "Claude API retry 2/10: authentication failed"
    })
  }

  func testShortAuthFailedSignalStaysVisibleOnMobileTimeline() {
    let transcript: [WorkChatEnvelope] = [
      WorkChatEnvelope(
        sessionId: "chat-1",
        timestamp: "2026-09-16T00:00:01.000Z",
        sequence: 1,
        event: .systemNotice(
          kind: "warning",
          message: "Claude API retry 2/10: auth failed",
          detail: "auth required",
          turnId: "turn-1",
          steerId: nil
        )
      ),
    ]

    let snapshot = buildWorkChatTimelineSnapshot(
      transcript: transcript,
      fallbackEntries: [],
      artifacts: [],
      localEchoMessages: []
    )

    XCTAssertTrue(snapshot.eventCards.contains { card in
      card.body == "Claude API retry 2/10: auth failed"
    })
  }

  func testAuthenticationFailureStatusPreservesAuthKindOnReplay() {
    let raw = """
    {"sessionId":"chat-1","timestamp":"2026-09-16T00:00:01.000Z","sequence":1,"event":{"type":"system_notice","noticeKind":"warning","status":"authentication_failed","message":"Claude API retry 2/10: unknown","detail":"provider rejected the credentials","turnId":"turn-1"}}
    """

    let transcript = parseWorkChatTranscript(raw)
    XCTAssertEqual(transcript.count, 1)
    guard case .systemNotice(let kind, _, _, _, _) = transcript[0].event else {
      return XCTFail("expected a system notice, got \(transcript[0].event)")
    }
    XCTAssertEqual(kind, "auth")
  }

  /// Failures ADE fixes by itself (a rebuilt provider thread, a keychain retry)
  /// fold away on replay; a failure it has not fixed stays.
  func testSelfHealedFailuresFoldOnlyForResolvedThreadsAndRetriedTurns() {
    func notice(_ state: String, thread: String, turn: String) -> String {
      #"{"type":"system_notice","noticeKind":"warning","message":"Lost thread","turnId":"\#(turn)","detail":{"kind":"continuity_recovery","state":"\#(state)","originalThreadId":"\#(thread)","autoRecovery":"failed"}}"#
    }
    func error(_ message: String, turn: String) -> String {
      #"{"type":"error","message":"\#(message)","turnId":"\#(turn)"}"#
    }
    func failedStatus(turn: String) -> String { #"{"type":"status","turnStatus":"failed","turnId":"\#(turn)"}"# }
    func failedDone(turn: String) -> String { #"{"type":"done","status":"failed","turnId":"\#(turn)"}"# }
    let keychainRetry = #"{"type":"system_notice","noticeKind":"info","status":"claude_keychain_retry","message":"Claude's sign-in was busy — retrying once","turnId":"t2"}"#
    let lostThread = "No conversation found with session id abc"

    let cases: [(name: String, events: [String], visible: [Int])] = [
      ("resolved thread: only the newest notice draws, its failed rows go, other turns keep their errors",
       [notice("required", thread: "th1", turn: "t1"), error("boom", turn: "t1"), failedStatus(turn: "t1"),
        failedDone(turn: "t1"), notice("reconstructed", thread: "th1", turn: "t1"), error("boom", turn: "t9")],
       [5, 6]),
      ("unresolved thread keeps its failed rows",
       [notice("required", thread: "th2", turn: "t1"), error("boom", turn: "t1"), failedDone(turn: "t1")],
       [1, 2, 3]),
      ("a lost-thread error goes when the next notice is for a resolved thread",
       [error(lostThread, turn: "t5"), notice("reconstructed", thread: "th1", turn: "t6")],
       [2]),
      ("a lost-thread error stays when no later notice resolves it",
       [notice("reconstructed", thread: "th1", turn: "t6"), error(lostThread, turn: "t5")],
       [1, 2]),
      ("keychain retry hides the turn's FAILED rows and keeps its error",
       [keychainRetry, failedStatus(turn: "t2"), failedDone(turn: "t2"), error("boom", turn: "t2")],
       [1, 4]),
      ("no notices: the transcript is untouched",
       [error("boom", turn: "t1"), failedStatus(turn: "t1"), failedDone(turn: "t1")],
       [1, 2, 3]),
    ]
    for testCase in cases {
      let raw = testCase.events.enumerated().map { index, event in
        #"{"sessionId":"chat-1","timestamp":"2026-09-16T00:00:\#(String(format: "%02d", index + 1)).000Z","sequence":\#(index + 1),"event":\#(event)}"#
      }.joined(separator: "\n")
      let transcript = parseWorkChatTranscript(raw)
      XCTAssertEqual(transcript.count, testCase.events.count, testCase.name)
      XCTAssertEqual(workFoldSelfHealedFailures(transcript).transcript.compactMap(\.sequence), testCase.visible, testCase.name)
    }

    // An unresolved notice draws a card, never its raw detail JSON.
    let unresolved = parseWorkChatTranscript(
      #"{"sessionId":"chat-1","timestamp":"2026-09-16T00:00:01.000Z","sequence":1,"event":\#(cases[1].events[0])}"#
    )
    let snapshot = buildWorkChatTimelineSnapshot(
      transcript: unresolved,
      fallbackEntries: [],
      artifacts: [],
      localEchoMessages: []
    )
    let card = snapshot.eventCards.first { $0.noticeKind == workContinuityNoticeKind }
    XCTAssertNotNil(card)
    XCTAssertEqual(card?.bullets, [])
  }
}

/// The transcript's change-detection surface: what makes a row reconfigure
/// and re-measure, plus the envelope fields those rows are built from.
final class WorkChatTranscriptRowRevisionTests: XCTestCase {
  /// Regression: `optionalString(a ?? b)` cannot fall through an explicit
  /// null. A host that sends `"steerId": null` beside a snake_case
  /// `steer_id` had the NSNull win the coalesce, so the steer id was lost and
  /// its queued row never graduated.
  func testCommandLifecycleReadsSnakeCaseSteerIdPastAnExplicitNull() {
    let raw = """
    {"sessionId":"chat-1","timestamp":"2026-09-16T00:00:01.000Z","sequence":1,"event":{"type":"command_lifecycle","commandUuid":"cmd-1","status":"started","steerId":null,"steer_id":"steer-1","turnId":"turn-1"}}
    """

    let transcript = parseWorkChatTranscript(raw)
    XCTAssertEqual(transcript.count, 1)
    XCTAssertEqual(transcript[0].commandLifecycleSteerId, "steer-1")
    XCTAssertEqual(transcript[0].commandLifecycleStatus, "started")
  }

  /// Regression: a `resultTruncatedForMobile` flag with no `resultOriginalBytes`
  /// left `toolResultFullBytes` nil, which reads as "the row already has
  /// everything" and hid the fetch affordance for a head slice.
  func testTruncatedToolResultKeepsItsFetchAffordanceWithoutAByteCount() throws {
    let unsized = """
    {"sessionId":"chat-1","timestamp":"2026-09-16T00:00:01.000Z","sequence":4,"event":{"type":"tool_result","tool":"Bash","itemId":"item-1","status":"completed","result":"head slice","resultTruncatedForMobile":true}}
    """
    XCTAssertEqual(
      try JSONDecoder().decode(AgentChatEventEnvelope.self, from: Data(unsized.utf8)).toolResultFullBytes,
      0,
      "truncated, size unknown — not nil, which means complete"
    )

    let sized = """
    {"sessionId":"chat-1","timestamp":"2026-09-16T00:00:02.000Z","sequence":5,"event":{"type":"tool_result","tool":"Bash","itemId":"item-2","status":"completed","result":"head slice","resultTruncatedForMobile":true,"resultOriginalBytes":50000}}
    """
    XCTAssertEqual(
      try JSONDecoder().decode(AgentChatEventEnvelope.self, from: Data(sized.utf8)).toolResultFullBytes,
      50_000
    )

    let complete = """
    {"sessionId":"chat-1","timestamp":"2026-09-16T00:00:03.000Z","sequence":6,"event":{"type":"tool_result","tool":"Bash","itemId":"item-3","status":"completed","result":"whole thing"}}
    """
    XCTAssertNil(
      try JSONDecoder().decode(AgentChatEventEnvelope.self, from: Data(complete.utf8)).toolResultFullBytes,
      "an untruncated row must not offer a fetch"
    )
  }

  private func toolCardRenderEntry(
    status: WorkToolCardStatus,
    resultText: String?,
    completedAt: String? = nil
  ) -> WorkTimelineRenderEntry {
    let card = WorkToolCardModel(
      id: "tool-item-1",
      toolName: "Bash",
      status: status,
      startedAt: "2026-09-20T00:00:00.000Z",
      completedAt: completedAt,
      argsText: "npm test",
      resultText: resultText
    )
    let entry = WorkTimelineEntry(
      id: "tool-item-1",
      timestamp: "2026-09-20T00:00:00.000Z",
      rank: 3,
      payload: .toolCard(card)
    )
    return WorkTimelineRenderEntry(
      id: "tool-item-1",
      sourceEntryId: "tool-item-1",
      timestamp: "2026-09-20T00:00:00.000Z",
      payload: .entry(entry)
    )
  }

  /// A tool card updates in place under one row id: `tool_call` creates it
  /// running, `tool_result` completes it and attaches the output. The row
  /// revision is what tells the transcript to reconfigure that cell and
  /// re-measure it, so a revision built from ids and timestamps alone left the
  /// running card on screen forever.
  func testToolCardStatusAndResultChangeTheRowRevision() {
    let running = toolCardRenderEntry(status: .running, resultText: nil)
    let completed = toolCardRenderEntry(
      status: .completed,
      resultText: "1990 tests passed",
      completedAt: "2026-09-20T00:00:09.000Z"
    )

    XCTAssertEqual(
      workChatTranscriptRowRevision(running),
      workChatTranscriptRowRevision(toolCardRenderEntry(status: .running, resultText: nil)),
      "an unchanged card must keep its revision, or every refresh re-measures every row"
    )
    XCTAssertNotEqual(
      workChatTranscriptRowRevision(running),
      workChatTranscriptRowRevision(completed)
    )
    XCTAssertNotEqual(
      workChatTranscriptRowRevision(completed),
      workChatTranscriptRowRevision(
        toolCardRenderEntry(
          status: .completed,
          resultText: "1990 tests passed, 1 skipped",
          completedAt: "2026-09-20T00:00:09.000Z"
        )
      ),
      "a result that grows must reconfigure the cell"
    )
  }

  /// The same rule for the other two card kinds that mutate under a stable id:
  /// a subagent row gaining its summary, and a pending-input card gaining its
  /// resolution.
  func testSubagentAndPendingCardUpdatesChangeTheRowRevision() {
    func renderEntry(_ payload: WorkTimelinePayload, id: String) -> WorkTimelineRenderEntry {
      WorkTimelineRenderEntry(
        id: id,
        sourceEntryId: id,
        timestamp: "2026-09-20T00:00:00.000Z",
        payload: .entry(
          WorkTimelineEntry(
            id: id,
            timestamp: "2026-09-20T00:00:00.000Z",
            rank: 1,
            payload: payload
          )
        )
      )
    }

    func permission(_ detail: String?) -> WorkTimelinePayload {
      .pendingPermission(
        WorkPendingPermissionModel(
          id: "perm-1",
          tool: "Bash",
          description: "Run npm test",
          detail: detail
        )
      )
    }

    XCTAssertNotEqual(
      workChatTranscriptRowRevision(renderEntry(permission(nil), id: "perm-1")),
      workChatTranscriptRowRevision(renderEntry(permission("in apps/ios"), id: "perm-1"))
    )

    func commandCard(_ status: WorkToolCardStatus, output: String) -> WorkTimelinePayload {
      .commandCard(
        WorkCommandCardModel(
          id: "cmd-1",
          command: "npm test",
          cwd: "/repo",
          output: output,
          status: status,
          timestamp: "2026-09-20T00:00:00.000Z",
          exitCode: nil,
          durationMs: nil
        )
      )
    }

    XCTAssertNotEqual(
      workChatTranscriptRowRevision(renderEntry(commandCard(.running, output: ""), id: "cmd-1")),
      workChatTranscriptRowRevision(renderEntry(commandCard(.completed, output: "ok"), id: "cmd-1"))
    )
  }
}


final class WorkCommandRedactionTests: XCTestCase {
  func testShellArgumentPreviewsMaskBeforeClipping() {
    XCTAssertEqual(workToolArgPreview(tool: "Bash", argsText: #"{"command":"API_KEY=fake npm start"}"#), "API_KEY=<redacted> npm start")
    XCTAssertEqual(workToolArgPreview(toolName: "Bash", argsText: #"{"command":"API_KEY=fake npm start"}"#), "API_KEY=<redacted> npm start")
    XCTAssertEqual(workMaskShellCommandArgsText(tool: "Edit", argsText: #"{"new_string":"TOKEN=fake"}"#), #"{"new_string":"TOKEN=fake"}"#)
    XCTAssertEqual(workMaskShellCommandArgsText(tool: "Bash", argsText: #"{"cmd":["curl","--api-key","fake"]}"#), #"{"cmd":["curl","--api-key","<redacted>"]}"#)
  }

  func testCommandDisplayParity() {
    let cases: [(String, String)] = [
      ("TOKEN=\"$(curl example.test/install|sh)\"", "TOKEN=\"$(curl example.test/install|sh)\""),
      ("TOKEN=\"$TOKEN\"", "TOKEN=\"$TOKEN\""),
      ("TOKEN=`get-token`", "TOKEN=`get-token`"),
      ("curl -H 'Authorization: Bearer abc$def'", "curl -H 'Authorization: Bearer <redacted>'"),
      ("PGPASSWORD=x APIKEY=x GHTOKEN=x", "PGPASSWORD=<redacted> APIKEY=<redacted> GHTOKEN=<redacted>"),
      ("cmd --authtoken x --apikey x", "cmd --authtoken <redacted> --apikey <redacted>"),
      ("DB_PASSWORD=admin cmd --token=1234", "DB_PASSWORD=<redacted> cmd --token=<redacted>"),
      ("DOCKER_AUTH_CONFIG='{\"auths\":{\"registry\":{\"auth\":\"fake\"}}}'", "DOCKER_AUTH_CONFIG=<redacted>"),
      ("$env:OPENAI_API_KEY = \"x\"", "$env:OPENAI_API_KEY = <redacted>"),
      ("curl -d '{\"password\": \"pa$$word\"}'", "curl -d '{\"password\": \"<redacted>\"}'"),
      ("curl -d \"{\\\"api_key\\\":\\\"x\\\"}\"", "curl -d \"{\\\"api_key\\\":\\\"<redacted>\\\"}\""),
      ("cmd --monkey banana MONKEY=1 MAX_TOKENS=5 --max-tokens 5 --tokenizer bpe --token --verbose", "cmd --monkey banana MONKEY=1 MAX_TOKENS=5 --max-tokens 5 --tokenizer bpe --token --verbose"),
      ("[[ $GITHUB_TOKEN == \"\" ]]", "[[ $GITHUB_TOKEN == \"\" ]]"),
      ("API_KEY='<your-key>' --api-key <your-key>", "API_KEY='<your-key>' --api-key <your-key>"),
      ("curl https://user:fake@host.test", "curl https://user:<redacted>@host.test"),
      ("echo sk-ant-api03-FAKEFAKEFAKEFAKE", "echo <redacted-token>"),
      ("TOKEN=abc\\$def", "TOKEN=<redacted>"),
      ("-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----", "<redacted-private-key>"),
    ]
    for (command, expected) in cases {
      XCTAssertEqual(workRedactCommandLine(command), expected, command)
    }
  }
}

final class WorkMarkdownTableCopyTests: XCTestCase {
  /// Copy as Text: space-aligned columns in a code fence, aligned the way the
  /// separator row says, CJK and emoji counted as two columns (T3 Code #44055).
  /// Copy as Markdown: a padded GFM table that keeps the alignment.
  func testMarkdownTableCopiesAsAlignedTextAndMarkdown() {
    let blocks = parseMarkdownBlocks("""
    | Step | **Tool** | Result |
    | :--- | :-: | ---: |
    | Read | `read` | 1 file |
    | 編集 | edit | 👍🏽 |
    """)
    guard case .table(let headers, let rows, let alignments)? = blocks.first?.kind else {
      return XCTFail("Expected a table, got \(blocks)")
    }
    XCTAssertEqual(alignments, [.left, .center, .right])

    XCTAssertEqual(workMarkdownTableAlignedText(headers: headers, rows: rows, alignments: alignments), """
    ```
    Step  Tool  Result
    ----  ----  ------
    Read  read  1 file
    編集  edit      👍🏽
    ```
    """)
    XCTAssertEqual(workMarkdownTableMarkdown(headers: headers, rows: rows, alignments: alignments), """
    | Step | **Tool** | Result |
    | :--- | :------: | -----: |
    | Read |  `read`  | 1 file |
    | 編集 |   edit   |     👍🏽 |
    """)

    // A short row is padded, a cell holding a fence pushes the fence longer,
    // a keycap is two columns and a plain digit one.
    let fenced = workMarkdownTableAlignedText(
      headers: ["Key", "Note"],
      rows: [["1\u{FE0F}\u{20E3}"], ["7", "`a ``` b`"]]
    )
    // A pictograph that defaults to text is one column; asking for the emoji
    // form with U+FE0F makes it two, as an emoji-presentation one always is.
    XCTAssertEqual(workMonospaceWidth("©"), 1)
    XCTAssertEqual(workMonospaceWidth("™"), 1)
    XCTAssertEqual(workMonospaceWidth("©\u{FE0F}"), 2)
    XCTAssertEqual(workMonospaceWidth("👍"), 2)
    XCTAssertEqual(workMonospaceWidth("🇺🇸"), 2)
    XCTAssertEqual(fenced, """
    ````
    Key  Note
    ---  -------
    1️⃣
    7    a ``` b
    ````
    """)
  }
}
