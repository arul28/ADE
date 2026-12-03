import XCTest
import UIKit
import SwiftUI
@testable import ADE

/// Pure-logic coverage for the cursor-relative trigger detector that mirrors the
/// shared desktop regexes (`(?:^|\s)/([^\s/]*)$` and
/// `(?:^|[ \t\r\n])@([^@\r\n]*)$`).
/// Locks in the boundary rules that keep paths, fractions, and emails from
/// opening the suggestion strip, plus the closest-to-cursor tie-break.
final class WorkComposerTriggerDetectorTests: XCTestCase {
  private func detect(_ text: String, cursor: Int? = nil) -> WorkComposerTriggerMatch? {
    let ns = text as NSString
    return WorkComposerTriggerDetector.detect(in: ns, cursor: cursor ?? ns.length)
  }

  // MARK: Slash

  func testSlashAtStart() {
    let match = detect("/rev")
    XCTAssertEqual(match?.kind, .slash)
    XCTAssertEqual(match?.query, "rev")
    XCTAssertEqual(match?.range, NSRange(location: 0, length: 4))
  }

  func testSlashMidSentenceAfterWhitespace() {
    // "fix this then /pl" — trigger lives after a space, not at index 0.
    let text = "fix this then /pl"
    let match = detect(text)
    XCTAssertEqual(match?.kind, .slash)
    XCTAssertEqual(match?.query, "pl")
    XCTAssertEqual(match?.range, NSRange(location: 14, length: 3))
  }

  func testBareSlashHasEmptyQuery() {
    let match = detect("/")
    XCTAssertEqual(match?.kind, .slash)
    XCTAssertEqual(match?.query, "")
    XCTAssertEqual(match?.range, NSRange(location: 0, length: 1))
  }

  func testSlashInsidePathDoesNotTrigger() {
    // A second `/` breaks the token, so `/usr/bin` never opens the menu.
    XCTAssertNil(detect("cat /usr/bin"))
  }

  func testSlashWithoutBoundaryDoesNotTrigger() {
    // "3/4" — the `/` is glued to a preceding non-space char.
    XCTAssertNil(detect("3/4"))
  }

  // MARK: At

  func testAtFileMidSentence() {
    let text = "look at @src/app.ts"
    let match = detect(text)
    XCTAssertEqual(match?.kind, .at)
    XCTAssertEqual(match?.query, "src/app.ts")
    XCTAssertEqual(match?.range, NSRange(location: 8, length: 11))
  }

  func testAtAllowsSlashesForPaths() {
    let match = detect("@a/b/c")
    XCTAssertEqual(match?.kind, .at)
    XCTAssertEqual(match?.query, "a/b/c")
  }

  func testAtSupportsMultiWordQueries() {
    let match = detect("@a b c")
    XCTAssertEqual(match?.kind, .at)
    XCTAssertEqual(match?.query, "a b c")
    XCTAssertEqual(match?.range, NSRange(location: 0, length: 6))
  }

  func testAtDoesNotCrossNewlinesOrAnotherAtSign() {
    XCTAssertNil(detect("@a\nb"))
    XCTAssertNil(detect("@a@b"))
  }

  func testAtSelectionRangePreservesTrailingProse() {
    let text = "ask @src/foo.swift about this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:src/foo.swift",
      kind: .at,
      title: "foo.swift",
      subtitle: "src",
      insertText: "@src/foo.swift"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "src/foo.swift ")
    XCTAssertEqual(
      narrowed.range,
      NSRange(location: 4, length: ("@src/foo.swift " as NSString).length)
    )
  }

  /// A resting cloud chat lists files from its saved menu, ranked as the
  /// computer's own index ranks them (`quickOpenScore.ts`), so the menu reads
  /// the same asleep as awake. Expected values are the TypeScript ranker's.
  func testSavedMenuFileRankingMatchesTheComputersIndex() {
    let cases: [(path: String, query: String, fallback: Bool, expected: Double)] = [
      ("src/App.tsx", "", true, 99),
      ("src/app.tsx", "SRC/App.tsx", false, 1000),
      ("apps/desktop/src/app.tsx", "app.tsx", false, 900),
      ("apps/desktop/src/app.tsx", "desk", false, 595),
      ("README.md", "nope", true, -1),
      ("docs/My Notes/plan", "my notes/plan fix this", true, 900.013),
      ("docs/My Notes/plan", "my notes/plan fix this", false, -1),
      ("Makefile", "makefile please", true, 600.008),
      ("docs/🙂/notes.md", "notes", false, 592),
    ]
    for item in cases {
      let score = CloudMentionSnapshotMenu.scoreQuickOpenPath(item.path, query: item.query, allowComposerPrefixFallback: item.fallback)
      XCTAssertEqual(score, item.expected, accuracy: 0.0001, "\(item.path) / \(item.query)")
    }
    let snapshot = CloudMentionSnapshot(
      savedAt: 1,
      rows: [],
      files: ["lane-1": CloudMentionSnapshotFiles(files: ["b/readme.md", "a/readme.md", "readme.md", "x.ts"], directories: ["readme.md.d"], truncated: false)]
    )
    let ranked = CloudMentionSnapshotMenu.files(snapshot, laneId: "lane-1", query: "readme.md", limit: 10)
    XCTAssertEqual(ranked.map(\.path), ["readme.md", "a/readme.md", "b/readme.md", "readme.md.d"])
    XCTAssertEqual(ranked.map(\.isDirectory), [false, false, false, true])
  }

  /// An entity row reads its name, never the file path rules: the filter word
  /// (`@lane up`) is not a path prefix, so the whole query goes, as on desktop.
  func testAtSelectionOfEntityRowReplacesFilterWordAndQuery() {
    let cases: [(text: String, title: String, insertText: String, kind: WorkChatMention.Kind, expected: String)] = [
      ("ask @lane up", "upload-fix", "@lane:f98c22fb", .lane, "ask @lane:f98c22fb "),
      ("ask @chat dep", "Deploy notes", "@chat:96cf2ea7", .chat, "ask @chat:96cf2ea7 "),
      ("ask @Deploy notes about this", "Deploy notes", "@chat:96cf2ea7", .chat, "ask @chat:96cf2ea7 about this"),
      // The title is matched after the filter word, so prose after it stays.
      ("ask @chat Deploy notes about this", "Deploy notes", "@chat:96cf2ea7", .chat, "ask @chat:96cf2ea7 about this"),
      // A title equal to the filter word never eats it and leaves the search behind.
      ("ask @lane up", "lane", "@lane:f98c22fb", .lane, "ask @lane:f98c22fb "),
    ]
    for item in cases {
      let match = try! XCTUnwrap(detect(item.text))
      let suggestion = WorkComposerSuggestion(
        id: "\(item.kind):x", kind: .at, title: item.title, subtitle: nil,
        insertText: item.insertText, mentionKind: item.kind
      )
      let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
      let spliced = (item.text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " ")
      XCTAssertEqual(spliced, item.expected, item.text)
    }
  }

  func testAtSelectionRangePreservesTrailingProseAfterShorthandFileQuery() {
    let text = "ask @foo.swift about this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:src/foo.swift",
      kind: .at,
      title: "foo.swift",
      subtitle: "src",
      insertText: "@src/foo.swift"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "foo.swift ")
    XCTAssertEqual(
      narrowed.range,
      NSRange(location: 4, length: ("@foo.swift " as NSString).length)
    )
  }

  func testAtSelectionRangePreservesTrailingProseAfterExtensionlessPathPrefix() {
    let text = "ask @src/my review this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:src/my folder",
      kind: .at,
      title: "my folder",
      subtitle: "src",
      insertText: "@src/my folder"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "src/my ")
    XCTAssertEqual(
      narrowed.range,
      NSRange(location: 4, length: ("@src/my " as NSString).length)
    )
    XCTAssertEqual(
      (text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " "),
      "ask @src/my folder review this"
    )
  }

  func testAtSelectionRangePreservesTrailingProseAfterRootLevelSpacedFilePrefix() {
    let text = "ask @my review this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:my file",
      kind: .at,
      title: "my file",
      subtitle: nil,
      insertText: "@my file"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "my ")
    XCTAssertEqual(
      narrowed.range,
      NSRange(location: 4, length: ("@my " as NSString).length)
    )
    XCTAssertEqual(
      (text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " "),
      "ask @my file review this"
    )
  }

  func testAtSelectionRangePreservesTrailingProseAfterIntermediatePathComponent() {
    let text = "ask @my review this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:src/my/file",
      kind: .at,
      title: "file",
      subtitle: "src/my",
      insertText: "@src/my/file"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "my ")
    XCTAssertEqual(
      (text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " "),
      "ask @src/my/file review this"
    )
  }

  func testAtSelectionRangePreservesTrailingProseAfterNestedBasenamePrefix() {
    let text = "ask @my review this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:docs/my file",
      kind: .at,
      title: "my file",
      subtitle: "docs",
      insertText: "@docs/my file"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "my ")
    XCTAssertEqual(
      (text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " "),
      "ask @docs/my file review this"
    )
  }

  func testAtSelectionRangePreservesTrailingProseAfterSubstringPathComponent() {
    let text = "ask @ead review this"
    let match = try! XCTUnwrap(detect(text))
    let suggestion = WorkComposerSuggestion(
      id: "file:docs/README",
      kind: .at,
      title: "README",
      subtitle: "docs",
      insertText: "@docs/README"
    )

    let narrowed = WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion)
    XCTAssertEqual(narrowed.query, "ead ")
    XCTAssertEqual(
      (text as NSString).replacingCharacters(in: narrowed.range, with: suggestion.insertText + " "),
      "ask @docs/README review this"
    )
  }

  func testConfirmedFileChipTerminatesBeforeTrailingProse() {
    let text = "ask @src/foo.swift about this" as NSString
    let match = try! XCTUnwrap(detect(text as String))
    let chipRange = NSRange(location: 4, length: ("@src/foo.swift" as NSString).length)

    XCTAssertTrue(
      WorkComposerTriggerDetector.hasConfirmedChipPrefix(
        match,
        in: text,
        chipRanges: [chipRange]
      )
    )
    XCTAssertFalse(
      WorkComposerTriggerDetector.hasConfirmedChipPrefix(
        try! XCTUnwrap(detect("ask @src/foo.swift")),
        in: "ask @src/foo.swift" as NSString,
        chipRanges: [chipRange]
      )
    )
  }

  func testFileSearchQueryPreservesPathBeforeTrailingProse() {
    XCTAssertEqual(
      WorkComposerTriggerDetector.fileSearchQuery(for: "src/foo.ts about this"),
      "src/foo.ts"
    )
    XCTAssertEqual(
      WorkComposerTriggerDetector.fileSearchQuery(for: "src/my file.ts about this"),
      "src/my file.ts"
    )
    XCTAssertEqual(
      WorkComposerTriggerDetector.fileSearchQuery(for: "src/my folder about this"),
      "src/my folder about this"
    )
    XCTAssertEqual(
      WorkComposerTriggerDetector.fileSearchQuery(for: "a b c"),
      "a b c"
    )
  }

  func testComposerQuickOpenRequestEnablesPrefixFallbackWithoutChangingGenericSearch() {
    let generic = syncQuickOpenRequestArgs(
      workspaceId: "workspace-1",
      query: "src/my folder review this",
      limit: 20,
      includeIgnored: true,
      allowComposerPrefixFallback: false
    )
    XCTAssertNil(generic["allowComposerPrefixFallback"])

    let composer = syncQuickOpenRequestArgs(
      workspaceId: "workspace-1",
      query: "src/my folder review this",
      limit: 20,
      includeIgnored: true,
      allowComposerPrefixFallback: true
    )
    XCTAssertEqual(composer["allowComposerPrefixFallback"] as? Bool, true)
  }

  func testEmailDoesNotTrigger() {
    // The `@` is glued to a preceding non-space char, so emails never trigger.
    XCTAssertNil(detect("ping foo@bar"))
  }

  // MARK: Hash

  func testHashOpensThePullRequestMenu() {
    let match = detect("fix #12")
    XCTAssertEqual(match?.kind, .hash)
    XCTAssertEqual(match?.query, "12")
    XCTAssertEqual(match?.range, NSRange(location: 4, length: 3))
  }

  func testBareHashHasEmptyQuery() {
    let match = detect("#")
    XCTAssertEqual(match?.kind, .hash)
    XCTAssertEqual(match?.query, "")
  }

  func testHashTakesNoWhitespaceSoAMarkdownHeadingNeverTriggers() {
    // "# Title" — the space closes the token, so the caret is past it.
    XCTAssertNil(detect("# Title"))
  }

  func testHashInsideAWordDoesNotTrigger() {
    // `owner/repo#12` is already a chip; it must not reopen the menu.
    XCTAssertNil(detect("arul28/ade#12"))
  }

  func testDoubleHashDoesNotTrigger() {
    XCTAssertNil(detect("##"))
  }

  func testHashWinsWhenItIsClosestToTheCursor() {
    let match = detect("look at @a #12")
    XCTAssertEqual(match?.kind, .hash)
    XCTAssertEqual(match?.query, "12")
  }

  func testAtStillWinsWhenTheHashIsFurtherFromTheCursor() {
    let match = detect("#12 then @src/foo.ts")
    XCTAssertEqual(match?.kind, .at)
    XCTAssertEqual(match?.query, "src/foo.ts")
  }

  /// `matchForSelection` narrows only `@` triggers, exactly as the desktop's
  /// `composerTriggerForSelection` returns early for anything but "at". A `#`
  /// selection replaces its whole span.
  func testHashSelectionReplacesTheWholeTriggerSpan() throws {
    let match = try XCTUnwrap(detect("fix #12"))
    let suggestion = WorkComposerSuggestion(
      id: "pr:pr-1",
      kind: .hash,
      title: "arul28/ade#1237",
      subtitle: "A title",
      insertText: "https://github.com/arul28/ade/pull/1237"
    )
    XCTAssertEqual(
      WorkComposerTriggerDetector.matchForSelection(match, suggestion: suggestion).range,
      match.range
    )
  }

  // MARK: Pull-request rows

  private func prItem(
    id: String,
    number: Int,
    title: String,
    state: String = "open",
    githubUrl: String? = nil,
    repoOwner: String = "arul28",
    repoName: String = "ade",
    detached: PrDetachedLane? = nil
  ) -> PullRequestListItem {
    PullRequestListItem(
      id: id,
      laneId: "lane-1",
      laneName: nil,
      projectId: "project-1",
      repoOwner: repoOwner,
      repoName: repoName,
      githubPrNumber: number,
      githubUrl: githubUrl ?? "https://github.com/\(repoOwner)/\(repoName)/pull/\(number)",
      title: title,
      state: state,
      baseBranch: "main",
      headBranch: "feature/a",
      checksStatus: "none",
      reviewStatus: "none",
      additions: 0,
      deletions: 0,
      lastSyncedAt: nil,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
      adeKind: "single",
      linkedGroupId: nil,
      linkedGroupType: nil,
      linkedGroupName: nil,
      linkedGroupPosition: nil,
      linkedGroupCount: 0,
      workflowDisplayState: nil,
      cleanupState: nil,
      detached: detached
    )
  }

  /// The token is the PR's github url, never its label — the same rule the
  /// rest of the chip model follows, and what makes a sent `#` selection draw
  /// an identical pill on the desktop and the phone.
  func testPrSuggestionInsertsTheUrlAndLabelsItRepoHashNumber() {
    let rows = WorkComposerSuggestionController.prSuggestions(
      from: [prItem(id: "pr-1", number: 1237, title: "One chip model")],
      query: ""
    )
    XCTAssertEqual(rows.count, 1)
    XCTAssertEqual(rows[0].kind, .hash)
    XCTAssertEqual(rows[0].insertText, "https://github.com/arul28/ade/pull/1237")
    XCTAssertEqual(rows[0].title, "arul28/ade#1237")
    XCTAssertEqual(rows[0].subtitle, "One chip model")

    // And the inserted token is what the transcript re-reads as a PR chip.
    let chip = WorkChipDetector.chips(in: rows[0].insertText as NSString).first
    XCTAssertEqual(chip?.kind, .pullRequest)
    XCTAssertEqual(chip?.label, "arul28/ade#1237")
  }

  func testNumericQueryPrefixMatchesThePrNumber() {
    let rows = WorkComposerSuggestionController.prSuggestions(
      from: [
        prItem(id: "pr-1", number: 1237, title: "Chips"),
        prItem(id: "pr-2", number: 12, title: "Something else"),
        prItem(id: "pr-3", number: 88, title: "Not a match"),
      ],
      query: "12"
    )
    XCTAssertEqual(rows.map(\.id), ["pr:pr-1", "pr:pr-2"])
  }

  func testTextQueryMatchesTheTitleCaseInsensitively() {
    let rows = WorkComposerSuggestionController.prSuggestions(
      from: [
        prItem(id: "pr-1", number: 1, title: "One CHIP model"),
        prItem(id: "pr-2", number: 2, title: "Unrelated"),
      ],
      query: "chip"
    )
    XCTAssertEqual(rows.map(\.id), ["pr:pr-1"])
  }

  /// Detached rows are history, exactly as they are in the chat's PR list.
  func testDetachedPrsAreNeverOffered() {
    let rows = WorkComposerSuggestionController.prSuggestions(
      from: [
        prItem(
          id: "pr-gone",
          number: 5,
          title: "Gone",
          detached: PrDetachedLane(
            at: "2026-09-01T00:00:00.000Z", laneName: "old", laneColor: nil,
            chats: 0, artifacts: 0, checkpoints: 0
          )
        ),
      ],
      query: ""
    )
    XCTAssertTrue(rows.isEmpty)
  }

  func testPrRowsAreBounded() {
    let many = (1...50).map { prItem(id: "pr-\($0)", number: $0, title: "PR \($0)") }
    XCTAssertEqual(WorkComposerSuggestionController.prSuggestions(from: many, query: "").count, 20)
  }

  /// A row whose `github_url` never synced still addresses the right PR.
  func testMissingGithubUrlIsReconstructed() {
    let rows = WorkComposerSuggestionController.prSuggestions(
      from: [prItem(id: "pr-1", number: 7, title: "T", githubUrl: "")],
      query: ""
    )
    XCTAssertEqual(rows.first?.insertText, "https://github.com/arul28/ade/pull/7")
  }

  // MARK: Cursor relativity

  func testDetectsAtCursorNotEndOfText() {
    // Caret sits right after "/pl"; the trailing " and go" is ignored.
    let text = "/plan and go"
    let match = detect(text, cursor: 3)
    XCTAssertEqual(match?.kind, .slash)
    XCTAssertEqual(match?.query, "pl")
  }

  func testNoTriggerWhenCursorPastCompletedToken() {
    // Caret after the space following "/plan": the token is closed.
    XCTAssertNil(detect("/plan ", cursor: 6))
  }

  // MARK: Tie-break

  func testClosestToCursorWinsWhenBothMatch() {
    // "run /a @b" — the `@` sits closest to the cursor, so it wins.
    let text = "run /a @b"
    let match = detect(text)
    XCTAssertEqual(match?.kind, .at)
    XCTAssertEqual(match?.query, "b")
  }

  func testSlashWinsWhenItIsClosest() {
    // "@a /b" — the `/` is nearest the cursor.
    let match = detect("@a /b")
    XCTAssertEqual(match?.kind, .slash)
    XCTAssertEqual(match?.query, "b")
  }

  // MARK: Bounds

  func testEmptyTextIsNoTrigger() {
    XCTAssertNil(detect(""))
  }

  func testOutOfRangeCursorIsNoTrigger() {
    XCTAssertNil(detect("/rev", cursor: 99))
    XCTAssertNil(detect("/rev", cursor: -1))
  }

  /// An `ade://` link must name what it points at, exactly as its github.com
  /// equivalent does. Both used to collapse to "ADE · pr/owner/repo/1237",
  /// which is why an ADE deeplink looked nothing like the same pull request
  /// pasted as a web URL. Mirrors `chips.test.ts` on the desktop.
  /// Drives the SAME fixture the desktop suite uses
  /// (`apps/desktop/src/shared/__fixtures__/chipCases.json`), read from disk
  /// relative to this file rather than from the test bundle, because the test
  /// target has no resources phase.
  ///
  /// This is the point of the fixture: hand-written twin tests prove today's
  /// parity and nothing about tomorrow's. Adding a row on the desktop now fails
  /// HERE until the Swift side matches.
  func testMatchesSharedChipFixture() throws {
    struct Case: Decodable { let url: String; let kind: String; let label: String }
    struct Fixture: Decodable { let cases: [Case] }

    let fixtureURL = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()   // ADETests
      .deletingLastPathComponent()   // apps/ios
      .deletingLastPathComponent()   // apps
      .appendingPathComponent("desktop/src/shared/__fixtures__/chipCases.json")

    let data = try Data(contentsOf: fixtureURL)
    let fixture = try JSONDecoder().decode(Fixture.self, from: data)
    XCTAssertGreaterThan(fixture.cases.count, 10, "fixture looks empty — parity would silently pass")

    for row in fixture.cases {
      guard let link = WorkSmartLinkDetector.links(in: row.url as NSString).first else {
        XCTFail("no chip for \(row.url)")
        continue
      }
      XCTAssertEqual(swiftKindName(link.kind), row.kind, "kind mismatch for \(row.url)")
      XCTAssertEqual(link.compactLabel, row.label, "label mismatch for \(row.url)")
    }
  }

  /// Maps the Swift enum onto the fixture's shared kind vocabulary.
  private func swiftKindName(_ kind: WorkSmartLink.Kind) -> String {
    switch kind {
    case .pullRequest: return "pr"
    case .issue: return "issue"
    case .repository: return "repo"
    case .commit: return "commit"
    case .branch: return "branch"
    case .actionsRun: return "actions_run"
    case .linearIssue: return "linear_issue"
    case .lane: return "lane"
    case .chat: return "chat"
    case .terminal: return "terminal"
    case .file: return "file"
  case .folder: return "folder"
    case .artifact: return "artifact"
    case .webPage: return "web_page"
    case .model: return "model"
    case .permission: return "permission"
    case .skill: return "skill"
    case .browserTab: return "browser_tab"
    case .adeLink: return "ade_link"
    case .machine: return "machine"
    case .mcp: return "mcp"
    case .bot: return "bot"
    case .image: return "image"
    case .setting: return "setting"
    case .place: return "place"
    }
  }

  func testAdeDeeplinksResolveToTypedKindsAndLabels() {
    func link(_ url: String) -> WorkSmartLink? {
      WorkSmartLinkDetector.links(in: url as NSString).first
    }

    let pr = link("ade://pr/arul28/ade/1237")
    XCTAssertEqual(pr?.kind, .pullRequest)
    XCTAssertEqual(pr?.compactLabel, "#1237")

    let lane = link("ade://lane/25f280a4-1b2c-4d3e-8f90-abcdef123456")
    XCTAssertEqual(lane?.kind, .lane)
    XCTAssertEqual(lane?.compactLabel, "Lane 25f280a4")

    let chat = link("ade://session/9e2315e8ddef")
    XCTAssertEqual(chat?.kind, .chat)
    XCTAssertEqual(chat?.compactLabel, "Chat 9e2315e8")

    let file = link("ade://file/apps/desktop/src/shared/chips.ts")
    XCTAssertEqual(file?.kind, .file)
    XCTAssertEqual(file?.compactLabel, "chips.ts")

    let commit = link("ade://commit/80a6236e6abcdef")
    XCTAssertEqual(commit?.kind, .commit)
    XCTAssertEqual(commit?.compactLabel, "80a6236")

    // A lane id that is not a UUID is not a lane link, exactly as the desktop
    // parser decides. It stays a generic ADE link rather than claiming a type.
    let notALane = link("ade://lane/25f280a4/session/abc")
    XCTAssertEqual(notALane?.kind, .adeLink)
    XCTAssertEqual(notALane?.compactLabel, "DAEX · lane/25f280a4/session/abc")

    let branch = link("ade://repo/arul28/ade/branch/main")
    XCTAssertEqual(branch?.kind, .branch)
    XCTAssertEqual(branch?.compactLabel, "main")

    let artifact = link("ade://artifact/proof12345678")
    XCTAssertEqual(artifact?.kind, .artifact)

    // parseDeeplink REJECTS the number-only PR form, so it must stay a generic
    // ADE link here too. Accepting it made iOS more permissive than the desktop.
    let prNumberOnly = link("ade://pr/1237")
    XCTAssertEqual(prNumberOnly?.kind, .adeLink)

    // `?line=` belongs in the label, exactly as chips.ts renders it.
    let fileWithLine = link("ade://file/apps/desktop/src/shared/chips.ts?line=42")
    XCTAssertEqual(fileWithLine?.kind, .file)
    XCTAssertEqual(fileWithLine?.compactLabel, "chips.ts:42")

    let slashBranch = link("ade://repo/arul28/ade/branch/ade/t3gap-b-composer")
    XCTAssertEqual(slashBranch?.kind, .branch)
    XCTAssertEqual(slashBranch?.compactLabel, "ade/t3gap-b-composer")

    let issue = link("ade://linear-issue/ade-431")
    XCTAssertEqual(issue?.kind, .linearIssue)
    XCTAssertEqual(issue?.compactLabel, "ADE-431")
  }

  /// A github.com pull request and an ade:// pull request are ONE kind, so both
  /// draw the same pill. This is the property the shared chip model exists for.
  func testGithubAndAdePullRequestsShareOneKind() {
    let fromWeb = WorkSmartLinkDetector.links(in: "https://github.com/arul28/ADE/pull/835" as NSString).first
    let fromAde = WorkSmartLinkDetector.links(in: "ade://pr/arul28/ade/835" as NSString).first
    XCTAssertEqual(fromWeb?.kind, .pullRequest)
    XCTAssertEqual(fromAde?.kind, .pullRequest)
    XCTAssertEqual(fromWeb?.kind, fromAde?.kind)
  }

  /// An `ade://` URL a newer ADE minted stays an addressable link rather than
  /// falling back to raw text.
  func testUnparseableAdeLinkStaysAddressable() {
    let unknown = WorkSmartLinkDetector.links(in: "ade://something-new/42" as NSString).first
    XCTAssertEqual(unknown?.kind, .adeLink)
    XCTAssertEqual(unknown?.url, "ade://something-new/42")
  }

  func testSmartLinkCataloguePreservesURLsAndCompactLabels() throws {
    let text = "https://github.com/arul28/ADE/pull/835 https://linear.app/ade/issue/ADE-89/title https://evil.github.com/x/y https://example.com/foo(bar)." as NSString
    let links = WorkSmartLinkDetector.links(in: text)

    guard links.count == 4 else {
      XCTFail("Expected 4 links, got \(links.count)")
      return
    }
    XCTAssertEqual(links[0].url, "https://github.com/arul28/ADE/pull/835")
    XCTAssertEqual(links[0].compactLabel, "arul28/ADE#835")
    XCTAssertEqual(links[1].provider, .linear)
    XCTAssertEqual(links[1].compactLabel, "ADE-89")
    XCTAssertEqual(links[2].provider, .web)
    XCTAssertEqual(links[3].url, "https://example.com/foo(bar)")
    XCTAssertTrue(WorkSmartLinkDetector.links(in: "broken http:// and ade://" as NSString).isEmpty)
  }

  func testSmartLinkCatalogueNormalizesProviderSpecificLabels() {
    let text = "https://github.com/Arul/ADE.git/PULL/835 https://linear.app/ade/ISSUE/ade-89/title https://linear.app/ade/project/roadmap ade://lane/25f280a4/session/abc" as NSString
    let links = WorkSmartLinkDetector.links(in: text)

    guard links.count == 4 else {
      XCTFail("Expected 4 links, got \(links.count)")
      return
    }
    XCTAssertEqual(links[0].provider, .github)
    XCTAssertEqual(links[0].compactLabel, "Arul/ADE#835")
    XCTAssertEqual(links[1].provider, .linear)
    XCTAssertEqual(links[1].compactLabel, "ADE-89")
    XCTAssertEqual(links[2].provider, .web)
    XCTAssertEqual(links[2].compactLabel, "https://linear.app/ade/project/roadmap")
    XCTAssertEqual(links[3].provider, .ade)
    XCTAssertEqual(links[3].compactLabel, "DAEX · lane/25f280a4/session/abc")
  }

  func testSmartLinkDeletionExpandsSingleKeysAndBroaderSelections() throws {
    let text = "before https://example.com/a after" as NSString
    let link = try XCTUnwrap(WorkSmartLinkDetector.links(in: text).first)
    let oneCharacter = NSRange(location: NSMaxRange(link.range) - 1, length: 1)
    let broadSelection = NSRange(location: 3, length: NSMaxRange(link.range) - 3 - 1)

    XCTAssertEqual(
      WorkSmartLinkDetector.atomicDeletionRange(in: text, range: oneCharacter, replacementText: ""),
      link.range
    )
    let expanded = try XCTUnwrap(
      WorkSmartLinkDetector.atomicDeletionRange(in: text, range: broadSelection, replacementText: "")
    )
    XCTAssertEqual(expanded.location, broadSelection.location)
    XCTAssertEqual(NSMaxRange(expanded), NSMaxRange(link.range))
    XCTAssertNil(WorkSmartLinkDetector.atomicDeletionRange(in: text, range: oneCharacter, replacementText: "x"))
  }

  @MainActor
  func testInputImageAttachmentNormalizesToJPEGDataURL() throws {
    let image = UIGraphicsImageRenderer(size: CGSize(width: 24, height: 12)).image { context in
      UIColor.systemBlue.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 24, height: 12))
    }

    let attachment = try XCTUnwrap(workChatInputAttachment(from: image, filename: " pasted.png "))
    XCTAssertEqual(attachment.filename, "pasted.png")
    XCTAssertEqual(attachment.mimeType, "image/jpeg")
    XCTAssertTrue(attachment.isReady)
    XCTAssertTrue((attachment.uploadData?.count ?? 0) > 0)
    XCTAssertTrue(workChatInputAttachmentDataURL(attachment)?.hasPrefix("data:image/jpeg;base64,") == true)
    XCTAssertEqual(workChatOutgoingText("", attachmentCount: 1), "Attached image.")
    XCTAssertEqual(workChatOutgoingText("  hello  ", attachmentCount: 1), "hello")
  }

  func testCliInitialInputIncludesDesktopParityAttachmentManifest() {
    let prompt = workCliInitialInput(
      text: "  Inspect these inputs  ",
      attachments: [
        AgentChatFileRef(path: "/tmp/screenshot.jpg", type: "image"),
        AgentChatFileRef(path: "/tmp/notes.txt", type: "file"),
        AgentChatFileRef(path: "", type: "image-url", url: "https://example.com/reference.png"),
      ]
    )

    XCTAssertEqual(
      prompt,
      """
      Attached files and images:
      1. Image file: /tmp/screenshot.jpg
      2. File: /tmp/notes.txt
      3. Image URL: https://example.com/reference.png

      Inspect these inputs
      """
    )
    XCTAssertEqual(workCliInitialInput(text: "  hello  ", attachments: []), "hello")
    XCTAssertEqual(
      workCliInitialInput(
        text: "",
        attachments: [AgentChatFileRef(path: "/tmp/only-image.jpg", type: "image")]
      ),
      """
      Attached files and images:
      1. Image file: /tmp/only-image.jpg
      """
    )
  }

  @MainActor
  func testOfflinePreparedAttachmentWaitsForReconnectBeforeSend() throws {
    let image = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).image { context in
      UIColor.systemGreen.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
    }
    let attachment = try XCTUnwrap(workChatInputAttachment(from: image))

    XCTAssertFalse(workChatInputCanSend(
      text: "Inspect this",
      attachments: [attachment],
      baseEnabled: true,
      canUploadAttachments: false
    ))
    XCTAssertTrue(workChatInputCanSend(
      text: "Inspect this",
      attachments: [attachment],
      baseEnabled: true,
      canUploadAttachments: true
    ))

    let failed = WorkChatInputAttachment(filename: "bad.jpg", state: .failed("Could not load image."))
    XCTAssertFalse(workChatInputCanSend(
      text: "Send anyway",
      attachments: [failed],
      baseEnabled: true,
      canUploadAttachments: true
    ))
  }

  @MainActor
  func testPastedImagesAreBoundedAndOverflowIsVisible() {
    let image = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image { context in
      UIColor.black.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
    }
    var attachments: [WorkChatInputAttachment] = []
    workChatInputPasteImages(
      Array(repeating: image, count: workChatInputAttachmentLimit + 2),
      into: Binding(get: { attachments }, set: { attachments = $0 })
    )

    XCTAssertEqual(workChatInputReadyAttachments(attachments).count, workChatInputAttachmentLimit)
    XCTAssertEqual(attachments.count, workChatInputAttachmentLimit + 1)
    XCTAssertTrue(workChatInputHasFailedAttachments(attachments))
    XCTAssertEqual(attachments.last?.errorMessage, "You can attach up to 10 images at a time.")

    workChatInputPasteImages(
      Array(repeating: image, count: workChatInputAttachmentLimit),
      into: Binding(get: { attachments }, set: { attachments = $0 })
    )
    XCTAssertEqual(attachments.count, workChatInputAttachmentLimit + 1)
    XCTAssertEqual(
      attachments.filter { $0.errorMessage == "You can attach up to 10 images at a time." }.count,
      1
    )
  }

  @MainActor
  func testImageOnlyClipboardExposesPasteAndDispatchesEveryImage() {
    let first = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).image { context in
      UIColor.systemRed.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
    }
    let second = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).image { context in
      UIColor.systemBlue.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
    }
    let pasteboard = UIPasteboard.general
    let previousItems = pasteboard.items
    defer { pasteboard.items = previousItems }
    pasteboard.images = [first, second]

    let textView = WorkComposerPastingTextView()
    var receivedImages: [UIImage] = []
    textView.onPasteImages = { images in
      receivedImages = images
      return true
    }

    XCTAssertTrue(textView.canPerformAction(
      #selector(UIResponderStandardEditActions.paste(_:)),
      withSender: nil
    ))
    textView.paste(nil)
    XCTAssertEqual(receivedImages.count, 2)
  }

  @MainActor
  func testPlainComposerDefersFocusTransitionsOutsideSwiftUIUpdate() async {
    var text = ""
    var isFocused = false
    var measuredHeight: CGFloat = 28
    let parent = WorkPlainComposerTextView(
      text: Binding(get: { text }, set: { text = $0 }),
      isFocused: Binding(get: { isFocused }, set: { isFocused = $0 }),
      measuredHeight: Binding(get: { measuredHeight }, set: { measuredHeight = $0 }),
      placeholder: "Type to vibecode..."
    )
    let coordinator = WorkPlainComposerTextView.Coordinator(parent)
    let textView = FocusRecordingTextView()
    textView.resetRecording()

    textView.fakeIsFirstResponder = true
    let initialTask = coordinator.applyFocusRequest(false, to: textView)
    await initialTask?.value
    XCTAssertEqual(textView.resignCount, 0)
    XCTAssertTrue(textView.fakeIsFirstResponder)

    textView.fakeIsFirstResponder = false
    let focusTask = coordinator.applyFocusRequest(true, to: textView)
    XCTAssertEqual(textView.becomeCount, 0)
    await focusTask?.value
    XCTAssertEqual(textView.becomeCount, 1)
    XCTAssertTrue(textView.fakeIsFirstResponder)

    let settledFocusTask = coordinator.applyFocusRequest(true, to: textView)
    XCTAssertNil(settledFocusTask)
    XCTAssertEqual(textView.becomeCount, 1)

    coordinator.applyFocusRequest(false, to: textView)
    let dismissTask = coordinator.applyFocusRequest(false, to: textView)
    XCTAssertEqual(textView.resignCount, 0)
    await dismissTask?.value
    XCTAssertEqual(textView.resignCount, 1)
    XCTAssertFalse(textView.fakeIsFirstResponder)
  }

  @MainActor
  func testSendingAndRestoringChatDraftUpdatesTextAndFocus() {
    let draft = WorkChatComposerDraftState()
    draft.text = "  Ship this change  "
    draft.isFocused = true

    XCTAssertEqual(draft.beginPendingSend().text, "Ship this change")
    XCTAssertEqual(draft.text, "")
    XCTAssertFalse(draft.isFocused)

    draft.restoreUnsentText("Ship this change")
    XCTAssertEqual(draft.text, "Ship this change")
    XCTAssertTrue(draft.isFocused)
  }

  @MainActor
  func testAmbiguousOpeningPromptRestoresOnceIntoMountedComposer() {
    let draft = WorkChatComposerDraftState()
    let restore = WorkChatComposerDraftRestore(
      text: "Check whether this already started",
      id: UUID()
    )

    draft.applyRestore(restore)
    XCTAssertEqual(draft.text, "Check whether this already started")
    XCTAssertTrue(draft.isFocused)

    XCTAssertEqual(draft.beginPendingSend().text, "Check whether this already started")
    draft.applyRestore(restore)
    XCTAssertEqual(draft.text, "", "The same restoration token must not refill a draft after the user sends it.")

    draft.applyRestore(WorkChatComposerDraftRestore(
      text: "A later unconfirmed send",
      id: UUID()
    ))
    XCTAssertEqual(draft.text, "A later unconfirmed send")
  }

  @MainActor
  func testChatComposerDefersAndCoalescesRequestedFocusTransitions() async {
    let draft = WorkChatComposerDraftState()
    let controller = WorkComposerSuggestionController()
    var measuredHeight: CGFloat = 24
    let parent = WorkComposerTextView(
      draftState: draft,
      controller: controller,
      canCompose: true,
      placeholder: "Message ADE…",
      measuredHeight: Binding(get: { measuredHeight }, set: { measuredHeight = $0 })
    )
    let coordinator = WorkComposerTextView.Coordinator(parent)
    let textView = FocusRecordingTextView()
    textView.resetRecording()

    let initialTask = coordinator.applyFocusRequest(false, to: textView)
    await initialTask?.value
    XCTAssertEqual(textView.resignCount, 0)

    let focusTask = coordinator.applyFocusRequest(true, to: textView)
    XCTAssertEqual(textView.becomeCount, 0)
    await focusTask?.value
    XCTAssertEqual(textView.becomeCount, 1)
    XCTAssertTrue(textView.fakeIsFirstResponder)

    let settledFocusTask = coordinator.applyFocusRequest(true, to: textView)
    XCTAssertNil(settledFocusTask)
    XCTAssertEqual(textView.becomeCount, 1)

    let dismissTask = coordinator.applyFocusRequest(false, to: textView)
    XCTAssertEqual(textView.resignCount, 0)
    await dismissTask?.value
    XCTAssertEqual(textView.resignCount, 1)
    XCTAssertFalse(textView.fakeIsFirstResponder)

    // A failed send can restore focus before the queued dismissal runs. Only
    // the latest request should win, so the keyboard never flickers closed.
    textView.fakeIsFirstResponder = true
    let refocusTask = coordinator.applyFocusRequest(true, to: textView)
    await refocusTask?.value
    textView.resetRecording(firstResponder: true)

    coordinator.applyFocusRequest(false, to: textView)
    let restoredFocusTask = coordinator.applyFocusRequest(true, to: textView)
    await restoredFocusTask?.value

    XCTAssertEqual(textView.becomeCount, 0)
    XCTAssertEqual(textView.resignCount, 0)
    XCTAssertTrue(textView.fakeIsFirstResponder)
  }
}

private final class FocusRecordingTextView: UITextView {
  var fakeIsFirstResponder = false
  var becomeCount = 0
  var resignCount = 0

  override var isFirstResponder: Bool {
    fakeIsFirstResponder
  }

  override func becomeFirstResponder() -> Bool {
    becomeCount += 1
    fakeIsFirstResponder = true
    return true
  }

  override func resignFirstResponder() -> Bool {
    resignCount += 1
    fakeIsFirstResponder = false
    return true
  }

  func resetRecording(firstResponder: Bool = false) {
    becomeCount = 0
    resignCount = 0
    fakeIsFirstResponder = firstResponder
  }
}

/// Coverage for mapping the host's discovered slash-command registry
/// (`chat.getSlashCommands`) onto composer rows, and for the static fallback
/// that keeps the `/` trigger usable on an older host or offline.
final class WorkComposerSlashRegistryTests: XCTestCase {
  private func command(
    _ name: String,
    description: String? = nil,
    argumentHint: String? = nil,
    source: String? = "sdk"
  ) -> HostSlashCommand {
    HostSlashCommand(name: name, description: description, argumentHint: argumentHint, source: source)
  }

  func testMapsNameDescriptionAndArgumentHint() {
    let suggestion = WorkComposerSlashRegistry.suggestion(
      for: command("/review", description: "Review the current diff.", argumentHint: "<path>")
    )
    XCTAssertEqual(suggestion?.title, "/review")
    XCTAssertEqual(suggestion?.kind, .slash)
    XCTAssertEqual(suggestion?.subtitle, "Review the current diff. · <path>")
  }

  func testAddsALeadingSlashWhenTheHostOmitsIt() {
    let suggestions = WorkComposerSlashRegistry.suggestions(
      from: [command("compact", description: "Free tokens.")],
      query: ""
    )
    XCTAssertEqual(suggestions.map(\.title), ["/compact"])
  }

  func testACommandWithNoDescriptionStillRenders() {
    let suggestion = WorkComposerSlashRegistry.suggestion(for: command("/bare"))
    XCTAssertEqual(suggestion?.title, "/bare")
    XCTAssertNil(suggestion?.subtitle)
  }

  func testFiltersByTypedQuery() {
    let registry = [
      command("/review", description: "Review."),
      command("/refactor", description: "Refactor."),
      command("/plan", description: "Plan."),
    ]
    let suggestions = WorkComposerSlashRegistry.suggestions(from: registry, query: "re")
    // Both are prefix hits; the shared ranker breaks the tie by name, like desktop.
    XCTAssertEqual(suggestions.map(\.title), ["/refactor", "/review"])
  }

  func testEmptyQueryReturnsEveryCommand() {
    let registry = [command("/a"), command("/b")]
    XCTAssertEqual(WorkComposerSlashRegistry.suggestions(from: registry, query: "").count, 2)
  }

  func testFallsBackToTheStaticCatalogWhenTheHostHasNoRegistry() {
    let suggestions = WorkComposerSlashRegistry.suggestions(host: nil, provider: "claude", query: "")
    XCTAssertEqual(suggestions.map(\.title), ["/clear", "/compact", "/plan", "/review"])
  }

  func testFallsBackWhenTheHostRegistryIsEmpty() {
    let suggestions = WorkComposerSlashRegistry.suggestions(host: [], provider: "codex", query: "")
    XCTAssertEqual(suggestions.map(\.title), ["/compact", "/explain", "/refactor", "/tests", "/review"])
  }

  func testUsesTheHostRegistryWhenPresent() {
    let suggestions = WorkComposerSlashRegistry.suggestions(
      host: [command("/host-only", description: "From the host.")],
      provider: "claude",
      query: ""
    )
    XCTAssertEqual(suggestions.map(\.title), ["/host-only"])
  }

  func testBoundsTheRegistry() {
    let registry = (0..<(WorkComposerSlashRegistry.maxCommands + 50)).map { command("/cmd\($0)") }
    XCTAssertEqual(
      WorkComposerSlashRegistry.suggestions(from: registry, query: "").count,
      WorkComposerSlashRegistry.maxCommands
    )
  }
}
