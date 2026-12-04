#if DEBUG
import SwiftUI

// Fixture screens for the CTO v2 surfaces (`-adePreviewScreen cto-…`). Each
// holds its own data and starts no live machinery.

@MainActor
enum CtoPreviewData {
  static let name = "Nova"
  static let look = CtoAvatarLook(shape: "pebble", color: "#7c9cff", eyes: "caret", energy: "lively")

  static func iso(minutesFromNow minutes: Double) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date().addingTimeInterval(minutes * 60))
  }

  /// The next weekday at 9:00, local time.
  static func nextWeekdayNine() -> String {
    let calendar = Calendar.current
    var day = calendar.startOfDay(for: Date())
    for _ in 0..<8 {
      day = calendar.date(byAdding: .day, value: 1, to: day) ?? day
      let weekday = calendar.component(.weekday, from: day)
      if weekday != 1 && weekday != 7 { break }
    }
    let nine = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: nine)
  }

  /// The next Friday at 16:00, local time.
  static func nextFridayFour() -> String {
    let calendar = Calendar.current
    var day = calendar.startOfDay(for: Date())
    for _ in 0..<8 {
      day = calendar.date(byAdding: .day, value: 1, to: day) ?? day
      if calendar.component(.weekday, from: day) == 6 { break }
    }
    let four = calendar.date(bySettingHour: 16, minute: 0, second: 0, of: day) ?? day
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: four)
  }

  static var snapshot: CtoSnapshot {
    CtoSnapshot(
      identity: CtoIdentity(
        name: name,
        version: 4,
        persona: nil,
        systemPromptExtension: "Open PRs as drafts.\nAsk before landing anything on main.",
        onboardingState: nil,
        modelPreferences: CtoModelPreferences(provider: "claude", model: "claude-sonnet-5", reasoningEffort: nil, modelId: "anthropic/claude-sonnet-5"),
        avatar: look,
        personality: "friendly",
        updatedAt: nil
      ),
      recentSessions: nil
    )
  }

  static var memory: CtoMemory {
    CtoMemory(
      memory: "- Deploys go through the release lane\n- Tests run with npm run test:unit\n- Arul reviews PRs in the morning\n- The iOS build needs Xcode 26\n- Staging resets every Sunday",
      memoryBytes: 168,
      memoryLimitBytes: 4096,
      userNotes: "- Prefers short answers\n- Likes proof with every PR",
      userNotesBytes: 48,
      userNotesLimitBytes: 2048,
      memoryHash: "a1",
      userNotesHash: "b2",
      rules: "- Ask before landing a PR — merges to main deploy at once.\n- Use opus for reviews — it catches more than the default.\n- Open PRs as drafts.",
      rulesBytes: 142,
      rulesLimitBytes: 4096,
      rulesHash: "c3",
      skills: [
        CtoSkillSummary(name: "release-desktop", description: "Cut a desktop release: bump, notes, tag, watch the workflow", bytes: 412, updatedAt: iso(minutesFromNow: -60 * 24 * 3)),
        CtoSkillSummary(name: "triage-flaky-test", description: "Find why a test flakes before retrying it", bytes: 318, updatedAt: iso(minutesFromNow: -29)),
      ],
      openWork: [
        CtoOpenWorkItem(
          id: "ow-4", text: "The release lane needs your Apple sign-in before it can notarize the beta.",
          createdAt: iso(minutesFromNow: -15), doneAt: nil, addedBy: "cto",
          title: "Sign in to App Store Connect", owner: "user"
        ),
        CtoOpenWorkItem(
          id: "ow-1", text: "The chat on the desktop is fixing the login race; close this when it lands.",
          createdAt: iso(minutesFromNow: -90), doneAt: nil, addedBy: "cto",
          title: "Land the login race fix", owner: "cto",
          link: CtoOpenWorkLink(kind: "chat", sessionId: "c-1", machineId: "desktop")
        ),
        CtoOpenWorkItem(
          id: "ow-2", text: "Two checks were red after the rebase.",
          createdAt: iso(minutesFromNow: -40), doneAt: nil, addedBy: "cto",
          title: "Watch PR #482 checks", owner: "cto",
          link: CtoOpenWorkLink(kind: "pr", number: 482)
        ),
        CtoOpenWorkItem(
          id: "ow-3", text: "Ship the avatar on iOS", createdAt: iso(minutesFromNow: -300),
          doneAt: iso(minutesFromNow: -20), addedBy: "user",
          title: "Ship the avatar on iOS", owner: "cto",
          link: CtoOpenWorkLink(kind: "pr", number: 479), outcome: "Merged", closedBy: "auto"
        ),
      ]
    )
  }

  static var routines: [AgentChatScheduledWorkItem] {
    [
      AgentChatScheduledWorkItem(
        id: "r-1", sessionId: "fixture-cto", kind: "cron", status: "scheduled",
        title: "Morning check-in", prompt: "Look over open PRs and failing checks.",
        reason: nil, cron: "0 9 * * 1-5", nextRunAt: nextWeekdayNine(), lastRunAt: iso(minutesFromNow: -60 * 24),
        expiresAt: nil, createdAt: iso(minutesFromNow: -60 * 24 * 7), durable: true, cancellable: true,
        late: nil, outcomeSummary: "2 PRs green, 1 waiting on review"
      ),
      AgentChatScheduledWorkItem(
        id: "r-4", sessionId: "fixture-cto", kind: "cron", status: "scheduled",
        title: "Watch PR #482 checks", prompt: "PR #482's checks changed. Say what changed, in a line.",
        reason: nil, cron: "*/30 * * * *", nextRunAt: iso(minutesFromNow: 18), lastRunAt: iso(minutesFromNow: -180),
        expiresAt: nil, createdAt: iso(minutesFromNow: -60 * 24), durable: true, cancellable: true,
        late: nil, outcomeSummary: "Two checks went green.",
        check: "gh pr checks 482 --json state --jq '.[].state'", lastCheckedAt: iso(minutesFromNow: -12)
      ),
      AgentChatScheduledWorkItem(
        id: "r-5", sessionId: "fixture-cto", kind: "cron", status: "scheduled",
        title: "Staging deploy", prompt: "The staging deploy status changed. Tell me if it broke.",
        reason: nil, cron: "0 * * * *", nextRunAt: iso(minutesFromNow: 40), lastRunAt: iso(minutesFromNow: -20),
        expiresAt: nil, createdAt: iso(minutesFromNow: -60 * 24), durable: true, cancellable: true,
        late: nil, outcomeSummary: nil,
        check: "curl -fsS https://staging.example.com/health", lastCheckedAt: iso(minutesFromNow: -20), checkFailing: true
      ),
      AgentChatScheduledWorkItem(
        id: "r-2", sessionId: "fixture-cto", kind: "wakeup", status: "scheduled",
        title: "Recheck PR #482", prompt: "See if CI passed on #482.",
        reason: nil, cron: nil, nextRunAt: iso(minutesFromNow: 25), lastRunAt: nil,
        expiresAt: nil, createdAt: iso(minutesFromNow: -10), durable: true, cancellable: true,
        late: nil, outcomeSummary: nil
      ),
      AgentChatScheduledWorkItem(
        id: "r-3", sessionId: "fixture-cto", kind: "cron", status: "paused",
        title: "Friday release notes", prompt: "Draft release notes from merged PRs.",
        reason: nil, cron: "0 16 * * 5", nextRunAt: nextFridayFour(), lastRunAt: nil,
        expiresAt: nil, createdAt: iso(minutesFromNow: -60 * 24 * 14), durable: true, cancellable: true,
        late: nil, outcomeSummary: nil, source: nil, paused: true
      ),
    ]
  }

  static var children: [CtoChildRow] {
    [
      CtoChildRow(id: "c-1", laneId: "lane-auth", title: "Fix the login race", laneName: "auth-fix", provider: "codex", status: .working, startedAt: iso(minutesFromNow: -12)),
      CtoChildRow(id: "c-2", laneId: "lane-ios", title: "iOS avatar polish", laneName: "cto-ios", provider: "claude", status: .needsYou, startedAt: iso(minutesFromNow: -30)),
      CtoChildRow(id: "c-3", laneId: "lane-docs", title: "Release notes draft", laneName: "docs", provider: "cursor", status: .idle, startedAt: iso(minutesFromNow: -200)),
    ]
  }

  static var library: [CtoLibraryItem] {
    [
      CtoLibraryItem(id: "pr:1", kind: .prs, title: "Fix the login race", detail: "#482 · auth-fix", at: iso(minutesFromNow: -8), prState: "open", prId: "pr-1", prNumber: 482, laneId: "lane-auth", sessionId: nil),
      CtoLibraryItem(id: "lane:1", kind: .lanes, title: "auth-fix", detail: "2 chats · auth-fix", at: iso(minutesFromNow: -9), prState: nil, prId: nil, prNumber: nil, laneId: "lane-auth", sessionId: "c-1"),
      CtoLibraryItem(id: "pr:2", kind: .prs, title: "CTO avatar on iOS", detail: "#479 · cto-ios", at: iso(minutesFromNow: -180), prState: "merged", prId: "pr-2", prNumber: 479, laneId: "lane-ios", sessionId: nil),
      CtoLibraryItem(id: "lane:2", kind: .lanes, title: "cto-ios", detail: "1 chat · cto-ios", at: iso(minutesFromNow: -190), prState: nil, prId: nil, prNumber: nil, laneId: "lane-ios", sessionId: "c-2"),
      CtoLibraryItem(id: "pr:3", kind: .prs, title: "Release notes for 1.4", detail: "#471 · docs", at: iso(minutesFromNow: -60 * 26), prState: "draft", prId: "pr-3", prNumber: 471, laneId: "lane-docs", sessionId: nil),
    ]
  }

  /// Chats waiting on the person, for the "Waiting on you" card.
  static var needs: [CtoNeed] {
    [
      CtoNeed(childSessionId: "c-2", childTitle: "Fix login redirect", laneId: "lane-auth", line: "Approve the merge of PR #12", setAt: iso(minutesFromNow: -18)),
      CtoNeed(childSessionId: "c-4", childTitle: "Billing copy pass", laneId: "lane-billing", line: "Pick the plan name: Pro or Team", setAt: iso(minutesFromNow: -6)),
      CtoNeed(childSessionId: "c-5", childTitle: "Stripe webhook retries", laneId: "lane-billing", line: "Sign in to Stripe in that chat so it can read the webhook logs for the failed retries from last night", setAt: iso(minutesFromNow: -4)),
      CtoNeed(childSessionId: "c-6", childTitle: "Docs refresh", laneId: "lane-docs", line: "Test the new onboarding page on your phone", setAt: iso(minutesFromNow: -2)),
    ]
  }

  static let skillTexts: [String: String] = [
    "release-desktop": "---\nname: release-desktop\ndescription: Cut a desktop release: bump, notes, tag, watch the workflow\n---\n\n1. Bump the patch version in apps/desktop/package.json\n2. Write the release notes from merged PRs\n3. Tag and push; watch the release workflow\n4. Check the download page shows the new build\n",
    "triage-flaky-test": "---\nname: triage-flaky-test\ndescription: Find why a test flakes before retrying it\n---\n\n1. Run the test 50 times on its own\n2. Look for fixed sleeps and shared state\n3. Fix the cause, then run it 50 times again\n",
  ]

  static var archive: CtoArchivePage {
    CtoArchivePage(
      available: true,
      mode: "recent",
      entries: [
        CtoArchiveEntry(id: 7, kind: "fact", scope: nil, text: "PR #482 fixes the login race; branch auth-fix, lane auth-fix.", reason: nil, sourceAt: iso(minutesFromNow: -50), sourceLabel: "Tool result (createPrFromLane)", sourceSessionId: "fixture-cto", archivedAt: iso(minutesFromNow: -40)),
        CtoArchiveEntry(id: 6, kind: "decision", scope: nil, text: "Arul chose squash merges for release PRs.", reason: nil, sourceAt: iso(minutesFromNow: -55), sourceLabel: "Person", sourceSessionId: "fixture-cto", archivedAt: iso(minutesFromNow: -40)),
        CtoArchiveEntry(id: 5, kind: "note", scope: "project", text: "Desktop tests need Node 22 on PATH.", reason: "cold", sourceAt: nil, sourceLabel: nil, sourceSessionId: nil, archivedAt: iso(minutesFromNow: -60 * 5)),
        CtoArchiveEntry(id: 4, kind: "story", scope: nil, text: "## Where things stand\nThe CTO is landing the login race fix; Arul reviews PRs in the morning…", truncated: true, reason: nil, sourceAt: iso(minutesFromNow: -60 * 24), sourceLabel: "anthropic/claude-haiku-5-5", sourceSessionId: nil, archivedAt: iso(minutesFromNow: -60 * 24)),
        CtoArchiveEntry(id: 3, kind: "discovery", scope: nil, text: "Vitest localStorage suites need Node 22 [topic:testing]", reason: "drained", sourceAt: iso(minutesFromNow: -60 * 30), sourceLabel: "Worker discovery", sourceSessionId: nil, archivedAt: iso(minutesFromNow: -60 * 30)),
      ],
      nextBefore: nil,
      counts: ["note": 1, "fact": 1, "decision": 1, "discovery": 1, "story": 1]
    )
  }

  /// The models the Brain page's pickers list in the fixture (no machine to ask).
  static var modelCatalog: CloudModelCatalog {
    try! JSONDecoder().decode(CloudModelCatalog.self, from: Data(#"""
    {"providers":[
      {"provider":"claude","label":"Claude","remoteSignIn":"desktop","defaultModelId":"anthropic/claude-sonnet-5","models":[
        {"id":"anthropic/claude-sonnet-5","displayName":"Claude Sonnet 5","reasoningTiers":["low","medium","high"]},
        {"id":"anthropic/claude-opus-5","displayName":"Claude Opus 5","reasoningTiers":["low","medium","high"]},
        {"id":"anthropic/claude-haiku-5","displayName":"Claude Haiku 5"}]},
      {"provider":"codex","label":"Codex","remoteSignIn":"desktop","defaultModelId":"openai/gpt-5.5","models":[
        {"id":"openai/gpt-5.5","displayName":"GPT-5.5","reasoningTiers":["low","medium","high"]}]},
      {"provider":"cursor","label":"Cursor","remoteSignIn":"desktop","defaultModelId":"cursor/composer-2","models":[
        {"id":"cursor/composer-2","displayName":"Composer 2"}]}
    ]}
    """#.utf8))
  }

  /// The CTO's chain as a home answers it: moved to its first backup, with
  /// the "Move on when" triggers a current brain lists.
  static var fallbackChain: AgentChatFallbackChainView {
    AgentChatFallbackChainView(
      sessionId: "fixture-cto",
      // On backup 1: the chat runs on it now.
      provider: "codex",
      modelId: "openai/gpt-5.5",
      fallbackChain: AgentChatFallbackChain(
        steps: [
          AgentChatFallbackStep(modelId: "openai/gpt-5.5", provider: "codex", reasoningEffort: "high"),
          AgentChatFallbackStep(modelId: "anthropic/claude-opus-5", provider: "claude", account: .mostRoom),
          AgentChatFallbackStep(modelId: "cursor/composer-2", provider: "cursor"),
        ],
        end: "wait",
        returnWhenReset: true,
        triggers: [.usageLimit, .overloaded]
      ),
      fallbackChainState: AgentChatFallbackChainState(
        stepIndex: 0,
        origin: .init(label: "Claude Sonnet 5", provider: "claude", modelId: "anthropic/claude-sonnet-5", model: "claude-sonnet-5"),
        returnAt: iso(minutesFromNow: 42)
      ),
      allowedStepProviders: ctoLiveRedirectProviders,
      supportedTriggers: AgentChatFallbackTrigger.allCases,
      detectableTriggers: [.usageLimit, .overloaded, .modelUnavailable, .access]
    )
  }

  static func store() -> CtoStore {
    CtoStore(fixtureSnapshot: snapshot, fixtureMemory: memory, fixtureSkillTexts: skillTexts, fixtureArchive: archive, routines: routines, children: children, library: library, needs: needs, fallbackChain: fallbackChain)
  }

  static func live(turnActive: Bool = false, step: String? = nil) -> CtoLiveModel {
    let model = CtoLiveModel()
    model.look = look
    model.name = name
    model.turnActive = turnActive
    model.liveStep = step
    model.runningChildren = 1
    model.sessionId = "fixture-cto"
    model.fixtureUndoLearned = { _, _ in
      CtoUndoLearnedResult(undone: false, note: "Preview: nothing to undo here.")
    }
    if turnActive { model.turnStartedAt = Date().addingTimeInterval(-14) }
    return model
  }

  // MARK: Thread

  private static func envelope(_ sequence: Int, _ event: WorkChatEvent, minutesAgo: Double = 2) -> WorkChatEnvelope {
    WorkChatEnvelope(sessionId: "preview-chat-session", timestamp: iso(minutesFromNow: -minutesAgo), sequence: sequence, event: event)
  }


  /// One turn's "Learned" row: a rule added, a note sharpened, a skill added
  /// and a note about the person, which a later copy (an Undo) marks undone.
  static func learnedChanges(undoneLast: Bool) -> [CtoLearnedChange] {
    [
      CtoLearnedChange(id: "ch-1", area: .rules, op: .added, text: "Ask before landing a PR — merges to main deploy at once."),
      CtoLearnedChange(id: "ch-2", area: .projectNotes, op: .changed, text: "Login flake = token refresh race; fixed in #482", previous: "Login flake is a timing issue"),
      CtoLearnedChange(id: "ch-3", area: .skill, op: .added, text: "triage-flaky-test", detail: "Find why a test flakes before retrying it"),
      CtoLearnedChange(id: "ch-4", area: .userNotes, op: .added, text: "Wants proof with every PR", undone: undoneLast),
    ]
  }

  private static func spawnEnvelope(
    _ sequence: Int,
    _ event: WorkChatEvent,
    provider: String? = nil,
    readOnly: Bool = false,
    minutesAgo: Double
  ) -> WorkChatEnvelope {
    WorkChatEnvelope(
      sessionId: "preview-chat-session",
      timestamp: iso(minutesFromNow: -minutesAgo),
      sequence: sequence,
      event: event,
      subagentTaskType: "subagent",
      subagentProvider: provider,
      subagentSpawnKind: provider == nil ? nil : .subagent,
      subagentReadOnly: readOnly ? true : nil
    )
  }

  /// A turn that started work the way the CTO does: two child chats, a chat
  /// on another machine, one on ADE Cloud, a read-only helper chat, a native
  /// subagent and a spawn that failed.
  static var spawnTranscript: [WorkChatEnvelope] {
    let spawn = { (id: String, name: String, args: String, result: String, minutesAgo: Double, sequence: Int) -> [WorkChatEnvelope] in
      [
        envelope(sequence, .toolCall(tool: "mcp__ade__\(name)", argsText: args, itemId: id, parentItemId: nil, turnId: "t1"), minutesAgo: minutesAgo),
        envelope(sequence + 1, .toolResult(tool: "mcp__ade__\(name)", resultText: result, itemId: id, parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: minutesAgo - 0.01),
      ]
    }
    var out: [WorkChatEnvelope] = [
      envelope(1, .userMessage(text: "Fix the flaky checkout test, move the receipt to the new API, and find out why deploys got slow.", attachments: nil, turnId: "t1", steerId: nil, deliveryState: "delivered", processed: true), minutesAgo: 12),
    ]
    out += spawn("sp-1", "spawnChat", #"{"title":"Fix the flaky checkout test"}"#, #"{"success":true,"sessionId":"child-1"}"#, 11.9, 2)
    out.append(spawnEnvelope(4, .subagentStarted(taskId: "chat:child-1", agentId: "child-1", agentType: "codex", parentToolUseId: nil, description: "Fix the flaky checkout test", background: false, label: nil, model: "gpt-6-luna", reasoningEffort: nil, turnId: "t1"), provider: "codex", minutesAgo: 11.85))
    out += spawn("sp-2", "spawnChat", #"{"title":"Move the receipt to the new API"}"#, #"{"success":true,"sessionId":"child-2"}"#, 11.8, 5)
    out.append(spawnEnvelope(7, .subagentStarted(taskId: "chat:child-2", agentId: "child-2", agentType: "claude", parentToolUseId: nil, description: "Move the receipt to the new API", background: false, label: nil, model: "claude-sonnet-5-5", reasoningEffort: nil, turnId: "t1"), provider: "claude", minutesAgo: 11.75))
    out += spawn("sp-3", "spawnChat", #"{"title":"Read the deploy logs","permissionMode":"plan"}"#, #"{"success":true,"sessionId":"helper-1"}"#, 11.7, 8)
    out.append(spawnEnvelope(10, .subagentStarted(taskId: "chat:helper-1", agentId: "helper-1", agentType: "codex", parentToolUseId: nil, description: "Read the deploy logs", background: false, label: nil, model: "gpt-6-luna", reasoningEffort: nil, turnId: "t1"), provider: "codex", readOnly: true, minutesAgo: 11.65))
    out.append(envelope(11, .toolCall(tool: "Agent", argsText: #"{"description":"Profile the deploy pipeline","run_in_background":true}"#, itemId: "ag-1", parentItemId: nil, turnId: "t1"), minutesAgo: 11.6))
    out.append(spawnEnvelope(12, .subagentStarted(taskId: "native-1", agentId: "native-1", agentType: "Explore", parentToolUseId: "ag-1", description: "Profile the deploy pipeline", background: true, label: nil, model: nil, reasoningEffort: nil, turnId: "t1"), minutesAgo: 11.55))
    out.append(envelope(13, .toolResult(tool: "Agent", resultText: "Async agent launched.", itemId: "ag-1", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 11.5))
    out += spawn("sp-4", "spawnChat", #"{"title":"Check the Android build","machine":"Mac Studio"}"#, #"{"success":true,"machineName":"Mac Studio","sessionId":"remote-1","laneId":"lane-android","requestedTitle":"Check the Android build","provider":"codex"}"#, 11.45, 14)
    out += spawn("sp-5", "spawnChat", #"{"title":"Draft the release notes","modelId":"anthropic/claude-sonnet-5-5","machine":"cloud"}"#, #"{"success":true,"adeCloud":true,"launchId":"cloud-1","phase":"starting","laneName":"release-notes","sessionId":"cloud-1","machine":{"name":null}}"#, 11.43, 16)
    out += spawn("sp-6", "spawnChat", #"{"title":"Bump the SDK","modelId":"openai/gpt-6-luna"}"#, #"{"success":false,"error":"No lane named sdk-bump on this machine."}"#, 11.42, 18)
    out.append(envelope(20, .assistantText(text: "On it. I'll tell you when they're done.", turnId: "t1", itemId: "m-1"), minutesAgo: 11.4))
    out.append(envelope(21, .done(status: "completed", summary: "", usage: nil, turnId: "t1", model: "claude-opus-5-5", modelId: "anthropic/claude-opus-5-5"), minutesAgo: 11.35))
    out.append(spawnEnvelope(22, .subagentResult(taskId: "native-1", agentId: "native-1", agentType: "Explore", parentToolUseId: "ag-1", status: "completed", summary: "Deploys wait 4 minutes on a cold Docker layer cache.", label: nil, model: nil, reasoningEffort: nil, turnId: nil), minutesAgo: 6))
    return out
  }

  static var transcript: [WorkChatEnvelope] {
    // The CTO's 👀 on the first question, and the person's 🎉 + part reaction on its answer.
    var firstQuestion = envelope(1, .userMessage(text: "Morning. Where are we on the login flake?", attachments: nil, turnId: "t1", steerId: nil, deliveryState: "delivered", processed: true), minutesAgo: 30)
    firstQuestion.userMessageReactionKey = "turn:t1"
    var firstAnswer = envelope(4, .assistantText(text: "Good news: the flake was a race between the token refresh and the first request.\n\nThe fix is on **auth-fix** as PR #482; checks are running.\n\nOnce checks are green I can merge it and start on the release notes.", turnId: "t1", itemId: "m-1"), minutesAgo: 29.5)
    firstAnswer.assistantMessageReactionKey = "item:m-1"
    let partQuote = "The fix is on auth-fix as PR #482; checks are running."
    let part = WorkChatReactionPart(id: workAssistantReactionPartId(partQuote), quote: partQuote)
    let quotedMidTask = workUserMessageShownText(
      text: workCtoMidTaskWrapperPrefix
        + "<ade-chat-context>\nThe user quoted this from your earlier output. The text that follows this block, up to the next quote, is their reply to it:\nThe fix is on auth-fix as PR #482; checks are running.\n</ade-chat-context>\n\nAlso check if staging is green?"
        + workCtoMidTaskWrapperSuffix,
      displayText: nil
    )
    var midTaskSteer = envelope(18, .userMessage(text: quotedMidTask, attachments: nil, turnId: "t2", steerId: "steer-1", deliveryState: "delivered", processed: true), minutesAgo: 0.6)
    midTaskSteer.userMessageReactionKey = "steer:steer-1"
    var linkedReply = envelope(19, .assistantText(text: "Yes, staging passed at 9:12 and PR #482 checks are green.", turnId: "t2", itemId: "m-2"), minutesAgo: 0.5)
    linkedReply.assistantMessageReactionKey = "item:m-2"
    linkedReply.assistantReplyTo = WorkChatReplyTo(targetKey: "turn:t1", preview: "Morning. Where are we on the login flake?")
    let startedTask = envelope(28, .subagentStarted(taskId: "chat:child-pr-links", agentId: "child-pr-links", agentType: "codex", parentToolUseId: nil, description: "PR links in scout chats open the PR", background: false, label: nil, model: "gpt-6-luna", reasoningEffort: nil, turnId: "t1"), minutesAgo: 29.35)
    var stallCheck = envelope(32, .userMessage(text: "Stall nudge: a chat you started is stuck.\n- \"Fix checkout flaky test\" (child-1) is mid-turn with no output, for 22 min.\n\nFix what is not the person's call by steering the chat (failing checks, conflicts, a branch behind its base, a question you can answer from what the person already said). If it needs the person, setNeed it with one line. Otherwise stay quiet.", attachments: nil, turnId: "t-stall-1", steerId: nil, deliveryState: "delivered", processed: true), minutesAgo: 9.0)
    stallCheck.userMessageWrittenByAde = true
    stallCheck.userMessageAdeReason = "cto_stall_nudge"
    stallCheck.userMessageAdeReasonLabel = "A chat it started looks stuck"
    return [
      firstQuestion,
      envelope(2, .toolCall(tool: "mcp__ade__getPullRequestStatus", argsText: #"{"prNumber":482}"#, itemId: "tc-1", parentItemId: nil, turnId: "t1"), minutesAgo: 29.8),
      envelope(3, .toolResult(tool: "mcp__ade__getPullRequestStatus", resultText: #"{"state":"open"}"#, itemId: "tc-1", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 29.7),
      startedTask,
      firstAnswer,
      envelope(5, .toolCall(tool: "mcp__ade__remember", argsText: #"{"note":"Login flake = token refresh race; fixed in #482"}"#, itemId: "tc-2", parentItemId: nil, turnId: "t1"), minutesAgo: 29.4),
      envelope(6, .toolResult(tool: "mcp__ade__remember", resultText: #"{"success":true}"#, itemId: "tc-2", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 29.4),
      // Same-turn trackWork linked to `child-pr-links`: merges into "Started a new task · … · Tracking".
      envelope(7, .toolCall(tool: "mcp__ade__trackWork", argsText: #"{"title":"PR links in scout chats","text":"A PR link in a scout chat must open the PR tab directly.","chatSessionId":"child-pr-links"}"#, itemId: "tc-3", parentItemId: nil, turnId: "t1"), minutesAgo: 29.3),
      envelope(8, .toolResult(tool: "mcp__ade__trackWork", resultText: #"{"success":true,"title":"PR links in scout chats","text":"A PR link in a scout chat must open the PR tab directly.","link":{"kind":"chat","sessionId":"child-pr-links"}}"#, itemId: "tc-3", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 29.3),
      // Closed to-do item with title + outcome.
      envelope(29, .toolCall(tool: "mcp__ade__finishWork", argsText: #"{"id":"ow-1","outcome":"Moved into the scout chat fixes lane"}"#, itemId: "tc-3b", parentItemId: nil, turnId: "t1"), minutesAgo: 29.25),
      envelope(30, .toolResult(tool: "mcp__ade__finishWork", resultText: #"{"success":true,"id":"ow-1","title":"Scout chat fixes","text":"After Friday's stable, fix desktop, web, and iOS scout chat polish.","outcome":"Moved into the scout chat fixes lane"}"#, itemId: "tc-3b", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 29.25),
      envelope(9, .toolCall(tool: "mcp__ade__scheduleWork", argsText: #"{"reason":"Recheck PR #482","delaySeconds":1500}"#, itemId: "tc-4", parentItemId: nil, turnId: "t1"), minutesAgo: 29.2),
      envelope(10, .toolResult(tool: "mcp__ade__scheduleWork", resultText: #"{"success":true,"item":{"title":"Recheck PR #482"}}"#, itemId: "tc-4", parentItemId: nil, turnId: "t1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 29.2),
      // The schedule that call made: its own row would say it twice.
      envelope(38, .scheduledWorkUpdate(id: "wake-1", kind: "wakeup", status: "scheduled", origin: nil, title: "Recheck PR #482", summary: nil, prompt: nil, reason: nil, cron: nil, nextRunAt: nil, lastRunAt: nil, firedAt: nil, late: nil, recurring: nil, durable: nil, sourceToolUseId: nil, sourceTaskId: nil, turnId: "t1", error: nil), minutesAgo: 29.6),
      envelope(21, .userMessageReaction(targetKey: "turn:t1", emoji: "👀", turnId: "t1"), minutesAgo: 29.9),
      envelope(22, .assistantMessageReaction(targetKey: "item:m-1", emoji: "🎉"), minutesAgo: 28),
      envelope(31, .assistantMessageReaction(targetKey: "item:m-1", emoji: "👍", part: part), minutesAgo: 27.5),
      envelope(11, .ctoLearned(learnId: "learn-t1", changes: learnedChanges(undoneLast: false), turnId: "t1"), minutesAgo: 29.1),
      envelope(12, .done(status: "completed", summary: "", usage: WorkUsageSummary(turnCount: 1, inputTokens: 18_420, outputTokens: 1_120, cacheReadTokens: 9_200, cacheCreationTokens: 0, costUsd: 0.04), turnId: "t1", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5"), minutesAgo: 29),
      envelope(13, .ctoLearned(learnId: "learn-t1", changes: learnedChanges(undoneLast: true), turnId: "t1"), minutesAgo: 12),
      envelope(14, .systemNotice(kind: AgentChatNoticeKind.ctoContextRefreshed.rawValue, message: "Fresh context — notes, open work, the story so far and the newest messages carried over.", detail: nil, turnId: nil, steerId: nil), minutesAgo: 10),
      envelope(36, .ctoLearned(learnId: "learn-note-only", changes: [
        CtoLearnedChange(id: "ch-note-only", area: .projectNotes, op: .changed, text: "Scout chat polish lane keeps 4 separate commits covering quotes, spacing, reactions, noReply, stall pills, and quiet notes.", previous: "Old lane note"),
      ], turnId: "t1"), minutesAgo: 9.5),
      envelope(37, .ctoLearned(learnId: "learn-user-only", changes: [
        CtoLearnedChange(id: "ch-user-only", area: .userNotes, op: .added, text: "Prefers concise summaries with before/after screenshots."),
      ], turnId: "t1"), minutesAgo: 9.4),
      stallCheck,
      envelope(33, .toolCall(tool: "mcp__ade__getChatStatus", argsText: #"{"sessionId":"child-1"}"#, itemId: "tc-stall-1", parentItemId: nil, turnId: "t-stall-1"), minutesAgo: 8.95),
      envelope(34, .toolResult(tool: "mcp__ade__getChatStatus", resultText: #"{"status":"running","summary":"Still running test suite"}"#, itemId: "tc-stall-1", parentItemId: nil, turnId: "t-stall-1", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 8.9),
      envelope(35, .done(status: "completed", summary: "", usage: nil, turnId: "t-stall-1", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5"), minutesAgo: 8.85),
      envelope(15, .userMessage(text: "Land it once checks pass, then start on the release notes.", attachments: nil, turnId: "t2", steerId: nil, deliveryState: "delivered", processed: true), minutesAgo: 1),
      envelope(16, .toolCall(tool: "mcp__ade__listPullRequests", argsText: "{}", itemId: "tc-5", parentItemId: nil, turnId: "t2"), minutesAgo: 0.9),
      envelope(17, .toolResult(tool: "mcp__ade__listPullRequests", resultText: "{}", itemId: "tc-5", parentItemId: nil, turnId: "t2", status: .completed, sources: nil, sourceRefsOmittedForMobile: nil), minutesAgo: 0.85),
      midTaskSteer,
      linkedReply,
      envelope(20, .toolCall(tool: "mcp__ade__getPullRequestStatus", argsText: #"{"prNumber":482}"#, itemId: "tc-6", parentItemId: nil, turnId: "t2"), minutesAgo: 0.3),
      // What the thread keeps out of sight: two routine warnings (one "Turn
      // details" row elsewhere), a finished background command, and a running
      // command whose description names the step on the working line.
      envelope(23, .systemNotice(kind: "warning", message: "The Linear MCP server answered slowly.", detail: nil, turnId: "t2", steerId: nil), minutesAgo: 0.95),
      envelope(24, .systemNotice(kind: "warning", message: "A hook took longer than 5 s.", detail: nil, turnId: "t2", steerId: nil), minutesAgo: 0.94),
      envelope(25, .scheduledWorkUpdate(id: "bg-1", kind: "background_task", status: "running", origin: nil, title: "Fetch all Linear issues and count by state", summary: nil, prompt: nil, reason: nil, cron: nil, nextRunAt: nil, lastRunAt: nil, firedAt: nil, late: nil, recurring: nil, durable: nil, sourceToolUseId: nil, sourceTaskId: "bg-1", turnId: "t2", error: nil), minutesAgo: 0.8),
      envelope(26, .scheduledWorkUpdate(id: "bg-1", kind: "background_task", status: "completed", origin: nil, title: "Fetch all Linear issues and count by state", summary: nil, prompt: nil, reason: nil, cron: nil, nextRunAt: nil, lastRunAt: nil, firedAt: nil, late: nil, recurring: nil, durable: nil, sourceToolUseId: nil, sourceTaskId: "bg-1", turnId: "t2", error: nil), minutesAgo: 0.42),
      envelope(27, .toolCall(tool: "Bash", argsText: #"{"command":"linear issues --json | jq 'group_by(.state)'","description":"Count Linear issues by state"}"#, itemId: "tc-7", parentItemId: nil, turnId: "t2"), minutesAgo: 0.2),
    ]
  }
}

/// Hosts one CTO fixture screen.
struct CtoPreviewHost: View {
  let screen: ADEPreviewScreen

  @StateObject private var store = CtoPreviewData.store()
  @StateObject private var live = CtoPreviewData.live()
  @StateObject private var workingLive = CtoPreviewData.live(turnActive: true, step: "Checking PR #482")

  var body: some View {
    switch screen {
    case .ctoAvatar:
      CtoAvatarFixtureScreen()
    case .ctoWelcome:
      CtoWelcomeFixture()
    case .ctoThread:
      CtoThreadFixture(live: workingLive, store: store)
    case .ctoSpawns:
      CtoThreadFixture(live: live, store: store, transcript: CtoPreviewData.spawnTranscript, isStreaming: false)
    case .ctoProfile:
      CtoThreadFixture(live: workingLive, store: store, presentsProfile: .activity)
    case .ctoProfileLibrary:
      CtoThreadFixture(live: workingLive, store: store, presentsProfile: .library)
    case .ctoSettingsLook:
      CtoSettingsScreen(store: store, live: live, initialRoute: .look)
    case .ctoSettingsBrain:
      CtoSettingsScreen(store: store, live: live, initialRoute: .brain)
    case .ctoSettingsMemory:
      CtoSettingsScreen(store: store, live: live, initialRoute: .memory)
    case .ctoSettingsRoutines:
      CtoSettingsScreen(store: store, live: live, initialRoute: .routines)
    case .ctoOffline:
      NavigationStack {
        CtoStateCard(
          look: CtoPreviewData.look,
          name: CtoPreviewData.name,
          state: .asleep,
          line: "windows is offline",
          message: "Pick another home to keep going; its notes and recent chat come along.",
          actionTitle: "Reconnect",
          action: {},
          secondaryActionTitle: "Pick another home",
          secondaryAction: {}
        )
        .background(ADEColor.pageBackground.ignoresSafeArea())
      }
    default:
      EmptyView()
    }
  }
}

/// Every state animating, then every body in a few colours and every face.
private struct CtoAvatarFixtureScreen: View {
  private let colours = ["#7c9cff", "#3ecf9c", "#ff9150", "#f28ac9", "#556079"]

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        Text("States")
          .font(.subheadline.weight(.semibold))
          .padding(.top, 8)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 8)], spacing: 14) {
          ForEach(CtoAvatarState.allCases) { state in
            VStack(spacing: 4) {
              CtoAvatarView(look: CtoPreviewData.look, state: state, size: 76, motion: .live, label: state.label, blips: false)
                .modifier(CtoFixtureLoop(state: state))
              Text(state.label).font(.caption).foregroundStyle(ADEColor.textSecondary)
            }
          }
        }
        .padding(.top, 10)

        Text("Shapes")
          .font(.subheadline.weight(.semibold))
          .padding(.top, 24)
        VStack(spacing: 10) {
          ForEach(CtoAvatarShape.allCases) { shape in
            HStack(spacing: 0) {
              Text(shape.label)
                .font(.caption)
                .foregroundStyle(ADEColor.textSecondary)
                .frame(width: 52, alignment: .leading)
              ForEach(colours, id: \.self) { hex in
                CtoAvatarView(
                  look: CtoAvatarLook(shape: shape.rawValue, color: hex, eyes: "caret", energy: "lively"),
                  state: .idle, size: 52, motion: .still
                )
                .frame(maxWidth: .infinity)
              }
            }
          }
        }
        .padding(.top, 10)

        Text("Eyes")
          .font(.subheadline.weight(.semibold))
          .padding(.top, 24)
        HStack {
          ForEach(CtoAvatarEyes.allCases) { eyes in
            VStack(spacing: 4) {
              CtoAvatarView(look: CtoAvatarLook(shape: "bean", color: "#f4bf4f", eyes: eyes.rawValue, energy: "lively"), state: .idle, size: 64, motion: .live)
              Text(eyes.label).font(.caption).foregroundStyle(ADEColor.textSecondary)
            }
            .frame(maxWidth: .infinity)
          }
        }
        .padding(.top, 10)
        Color.clear.frame(height: 40)
      }
      .padding(.horizontal, 20)
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
  }
}

/// Replays the one-shot states (happy, error) every few seconds.
private struct CtoFixtureLoop: ViewModifier {
  let state: CtoAvatarState
  @State private var token = 0

  func body(content: Content) -> some View {
    if state == .happy || state == .error {
      content
        .id(token)
        .task {
          while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 2_200_000_000)
            token += 1
          }
        }
    } else {
      content
    }
  }
}

/// The welcome: tap the button to watch it wake.
private struct CtoWelcomeFixture: View {
  @State private var waking = false

  var body: some View {
    NavigationStack {
      CtoWelcomeView(look: CtoPreviewData.look, name: CtoPreviewData.name, waking: waking, onPick: {
        waking = true
        Task {
          try? await Task.sleep(nanoseconds: 2_400_000_000)
          waking = false
        }
      })
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationBarTitleDisplayMode(.inline)
    }
    .tint(CtoPreviewData.look.accent)
  }
}

/// The real chat view over a CTO transcript (a live turn, chips, a fresh
/// context line, a steered question and its quick reply) under the header pill.
private struct CtoThreadFixture: View {
  @ObservedObject var live: CtoLiveModel
  @ObservedObject var store: CtoStore
  var presentsProfile: CtoProfileTab? = nil
  var transcript: [WorkChatEnvelope] = CtoPreviewData.transcript
  var isStreaming = true

  @State private var profile: CtoProfileTab? = nil
  @State private var detent: PresentationDetent = .large

  /// Takes reactions like a live CTO chat; a pick goes nowhere.
  private var reactableThread: WorkChatSessionView {
    var view = workPreviewChatSessionView(transcript: transcript, isStreaming: isStreaming, ctoLive: live)
    view.onReactToAssistantMessage = { _, _, _ in }
    // The chat filed proof: a Work chat would float a "24 proof" pill.
    view.chatInfoPill = WorkChatInfoPillModel(running: 0, proof: 24)
    view.onOpenChatInfo = {}
    return view
  }

  var body: some View {
    NavigationStack {
      reactableThread
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) {
            CtoHeaderPillLabel(model: live)
            .fixedSize()
            .glassEffect(.regular, in: Capsule())
          }
          .sharedBackgroundVisibility(.hidden)
          ToolbarItem(placement: .topBarTrailing) {
            Button {} label: { Label("Settings", systemImage: "gearshape") }
          }
        }
    }
    .tint(live.look.ctoAccent)
    .environment(\.ctoStore, store)
    .onAppear {
      live.onOpenProfile = { profile = .activity }
      if let presentsProfile { profile = presentsProfile }
    }
    .sheet(item: $profile) { tab in
      CtoProfileSheet(live: live, store: store, initialTab: tab)
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .presentationBackground(ADEColor.pageBackground)
    }
  }
}

extension CtoProfileTab: Identifiable {
  var id: String { rawValue }
}
#endif
