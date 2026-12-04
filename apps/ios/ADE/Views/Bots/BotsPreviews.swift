#if DEBUG
import SwiftUI

// The Scouts fixture screens (`-adePreviewScreen bots-…`). Everything is
// in-process: the registry rows load through `BotsStore.loadFixtureRows`
// (no relay read or write), and the scout pages take a `BotScreenFixture`
// (no `bots.call`).

@MainActor
enum BotsPreviewData {
  static func iso(minutesAgo: Double) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date().addingTimeInterval(-minutesAgo * 60))
  }

  /// A valid `bot_` id from letters (base32 has no 0, 1, 8 or 9).
  static func botId(_ word: String) -> String {
    "bot_" + String((word + String(repeating: "a", count: 26)).prefix(26))
  }

  static let ctoId = BotRegistry.ctoBotId(scope: "repo:github.com/arul/ade")
  static let releaseId = botId("release")
  static let docsId = botId("docs")
  static let triageId = botId("triage")
  static let depsId = botId("deps")

  static let studio = BotHomeView(kind: .machine, label: "Studio Mac", fleetKey: "fleet-studio", live: true, offline: false, resting: false, accountMachineKey: nil)
  static let laptopOffline = BotHomeView(kind: .machine, label: "MacBook Air", fleetKey: "fleet-air", live: false, offline: true, resting: false, accountMachineKey: nil)
  static let cloudResting = BotHomeView(kind: .cloud, label: Brand.cloudName, fleetKey: nil, live: false, offline: false, resting: true, accountMachineKey: nil)
  static let cloudLive = BotHomeView(kind: .cloud, label: Brand.cloudName, fleetKey: "fleet-cloud", live: true, offline: false, resting: false, accountMachineKey: "cloud-1")

  private struct Spec {
    var id: String
    var kind: String
    var name: String
    var animal: BotAnimal
    var color: BotColorID
    var skin: BotSkinID = .natural
    var home: [String: Any]
    var project: String?
    var seq: Int
    var read: Int
    var needsYou = false
    var working = false
    var muted = false
    var minutesAgo: Double
    var activity: String? = nil
  }

  private static var specs: [Spec] {
    let studioHome: [String: Any] = ["kind": "machine", "deviceId": "dev-studio", "name": "Studio Mac", "chosenAt": iso(minutesAgo: 9_000)]
    let airHome: [String: Any] = ["kind": "machine", "deviceId": "dev-air", "name": "MacBook Air", "chosenAt": iso(minutesAgo: 9_000)]
    let cloudHome: [String: Any] = ["kind": "cloud", "instanceId": NSNull(), "deviceId": NSNull(), "machineKey": NSNull(), "chosenAt": iso(minutesAgo: 9_000)]
    return [
      Spec(id: ctoId, kind: "cto", name: "Nova", animal: .owl, color: .indigo, home: studioHome, project: "ADE", seq: 12, read: 12, working: true, minutesAgo: 3, activity: "Started a lane for the login fix"),
      Spec(id: releaseId, kind: "bot", name: "Release Scout", animal: .fox, color: .orange, skin: .hue180, home: cloudHome, project: "ADE", seq: 4, read: 3, needsYou: true, minutesAgo: 14),
      Spec(id: docsId, kind: "bot", name: "Docs Scout", animal: .koala, color: .teal, home: airHome, project: "ADE", seq: 2, read: 2, minutesAgo: 180),
      Spec(id: triageId, kind: "bot", name: "Triage Scout", animal: .frog, color: .emerald, skin: .hue240, home: cloudHome, project: nil, seq: 9, read: 6, minutesAgo: 22),
      Spec(id: depsId, kind: "bot", name: "Deps Scout", animal: .bear, color: .amber, home: studioHome, project: "ADE", seq: 5, read: 2, muted: true, minutesAgo: 60),
    ]
  }

  static var rows: [BotRegistryRowInput] {
    var rows: [BotRegistryRowInput] = []
    for (index, spec) in specs.enumerated() {
      func row(_ part: String, _ value: Any) {
        rows.append(BotRegistryRowInput(scope: BotRegistry.scope, key: "\(BotRegistry.keyPrefix)\(part).\(spec.id)", value: value, updatedAt: iso(minutesAgo: 1)))
      }
      row("bot", [
        "v": 1, "id": spec.id, "kind": spec.kind, "name": spec.name,
        "look": BotLook(animal: spec.animal, color: spec.color, skin: spec.skin).record,
        "createdAt": iso(minutesAgo: Double(10_000 - index)),
        "createdBy": ["kind": "person"],
      ] as [String: Any])
      row("home", spec.home)
      if let project = spec.project {
        row("project", ["origin": "https://github.com/arul/ade", "name": project])
      }
      row("mute", spec.muted)
      row("read", ["seq": spec.read])
      row("status", [
        "v": 1, "homeDeviceId": (spec.home["deviceId"] as? String) ?? "cloud",
        "sessionId": "chat-\(index)", "lastReplySeq": spec.seq, "lastReplyAt": iso(minutesAgo: spec.minutesAgo),
        "needsYou": spec.needsYou, "needsYouSince": spec.needsYou ? iso(minutesAgo: spec.minutesAgo) as Any : NSNull(),
        "working": spec.working, "updatedAt": iso(minutesAgo: 1),
        "activity": spec.activity as Any? ?? NSNull(),
      ] as [String: Any])
    }
    // Pinned: a scout, a plain chat (by its machine's account key), another scout.
    rows.append(BotRegistryRowInput(scope: BotRegistry.scope, key: BotRegistry.pinsKey, value: [
      "v": 1, "ids": [docsId, "chat:fixture-studio:pc-2", depsId],
    ] as [String: Any], updatedAt: iso(minutesAgo: 1)))
    return rows
  }

  static var homes: [String: BotHomeView] {
    [ctoId: studio, releaseId: cloudResting, docsId: laptopOffline, triageId: cloudResting, depsId: studio]
  }

  static func loadStore() {
    BotsStore.shared.loadFixtureRows(rows, homes: homes)
  }

  static func bot(_ id: String) -> BotSummary {
    BotRegistry.parse(rows).bots.first { $0.id == id }!
  }

  static func chat(_ id: String, _ title: String, provider: String, model: String, minutesAgo: Double, preview: String, awaiting: Bool = false) -> AgentChatSessionSummary {
    var summary = AgentChatSessionSummary(
      sessionId: id,
      laneId: "",
      provider: provider,
      model: model,
      modelId: nil,
      title: title,
      goal: nil,
      reasoningEffort: nil,
      status: awaiting ? "awaiting-input" : "idle",
      startedAt: iso(minutesAgo: minutesAgo + 30),
      lastActivityAt: iso(minutesAgo: minutesAgo)
    )
    summary.lastOutputPreview = preview
    if awaiting { summary.awaitingInput = true }
    return summary
  }

  static var chats: [AgentChatSessionSummary] {
    [
      chat("pc-1", "Trip to Lisbon", provider: "claude", model: "claude-sonnet-5", minutesAgo: 40, preview: "Here's a three-day plan with the tram routes."),
      chat("pc-2", "Rename the invoices folder", provider: "codex", model: "gpt-6", minutesAgo: 300, preview: "Done: 214 files renamed by date."),
      chat("pc-3", "Explain this stack trace", provider: "grok", model: "grok-5", minutesAgo: 1_500, preview: "The crash comes from a nil URL in the share sheet."),
    ]
  }

  /// The scout's thread: the CTO fixture's first turn, then the person asks
  /// another scout and its answer comes back drawn with that scout's face.
  static var transcript: [WorkChatEnvelope] {
    let base = CtoPreviewData.transcript.filter { ($0.sequence ?? 0) <= 14 }
    let sessionId = base.first?.sessionId ?? "fixture-scout"
    func at(_ seq: Int, _ event: WorkChatEvent, _ minutesAgo: Double) -> WorkChatEnvelope {
      WorkChatEnvelope(sessionId: sessionId, timestamp: iso(minutesAgo: minutesAgo), sequence: seq, event: event)
    }
    var answer = at(17, .userMessage(text: "The setup guide now covers signing in on DAEX Cloud, and two old screenshots were replaced.", attachments: nil, turnId: "t2", steerId: nil, deliveryState: "delivered", processed: true), 2)
    answer.userMessageBotAuthor = WorkBotAuthor(botId: docsId, name: "Docs Scout", animal: BotAnimal.koala.rawValue, color: BotColorID.teal.rawValue, reply: true)
    return base + [
      at(15, .userMessage(text: "Ask Docs Scout what changed in the setup guide.", attachments: nil, turnId: "t2", steerId: nil, deliveryState: "delivered", processed: true), 4),
      at(16, .assistantText(text: "Asked Docs Scout. I'll fold its answer into the release notes.", turnId: "t2", itemId: "m-3"), 3.5),
      answer,
      at(18, .assistantText(text: "Thanks. The release notes now mention the new sign-in step.", turnId: "t2", itemId: "m-4"), 1.5),
      at(19, .done(status: "completed", summary: "", usage: nil, turnId: "t2", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5"), 1.4),
    ]
  }

  /// A reply with a cited picture, then the scout's OK card for a change on another computer.
  static var askTranscript: [WorkChatEnvelope] {
    let sessionId = transcript.first?.sessionId ?? "fixture-scout"
    let detail = """
    {"request":{"kind":"question","source":"ade","questions":[{"id":"tool_decision","header":"Needs your OK",\
    "question":"Release Scout wants to restart the dev server on your Mac, because its page stopped loading.",\
    "impact":"On Studio Mac: processes, “restart”.","allowsFreeform":false,\
    "options":[{"label":"Allow","value":"allow"},{"label":"Deny","value":"deny"}]}]}}
    """
    return [
      WorkChatEnvelope(sessionId: sessionId, timestamp: iso(minutesAgo: 4), sequence: 1, event: .userMessage(text: "Is the dashboard back?", attachments: nil, turnId: "t3", steerId: nil, deliveryState: "delivered", processed: true)),
      WorkChatEnvelope(sessionId: sessionId, timestamp: iso(minutesAgo: 3), sequence: 2, event: .assistantText(text: "It loads again:\n\n![The dashboard after sign-in](ade-proof://proof-1)", turnId: "t3", itemId: "a-1")),
      WorkChatEnvelope(sessionId: sessionId, timestamp: iso(minutesAgo: 1), sequence: 3, event: .approvalRequest(description: "Needs your OK", detail: detail, itemId: "ask-1", turnId: "t3")),
    ]
  }

  static var homeChoices: [BotHomeChoice] {
    [
      BotHomeChoice(id: "fleet-studio", name: "Studio Mac", symbol: "desktopcomputer", live: true, isCloud: false, deviceId: "dev-studio", refusal: nil),
      BotHomeChoice(id: "fleet-mini", name: "Mac mini", symbol: "macmini", live: true, isCloud: false, deviceId: "dev-mini", refusal: nil),
      BotHomeChoice(id: "cloud", name: Brand.cloudName, symbol: "cloud", live: false, isCloud: true, deviceId: nil, refusal: nil),
    ]
  }

  static var projectChoices: [BotProjectChoice] {
    [
      BotProjectChoice(id: "repo:github.com/arul/ade", name: "ADE", origin: "https://github.com/arul/ade"),
      BotProjectChoice(id: "repo:github.com/arul/site", name: "site", origin: "https://github.com/arul/site"),
    ]
  }

  static func model(_ id: String) -> BotPageModel {
    let model = BotPageModel(botId: id)
    model.isFixture = true
    model.identity = CtoPreviewData.snapshot.identity
    model.memory = CtoPreviewData.memory
    model.routines = CtoPreviewData.routines
    model.needs = Array(CtoPreviewData.needs.prefix(2))
    model.computer = BotComputerSnapshot(
      botId: id,
      sessionId: "fixture-scout",
      laneId: "lane-release",
      toolUse: [
        SessionToolUse(tool: "browser", since: iso(minutesAgo: 6), lastUsedAt: iso(minutesAgo: 1), held: false),
        SessionToolUse(tool: "ios-simulator", target: "iPhone 17 Pro", since: iso(minutesAgo: 12), lastUsedAt: iso(minutesAgo: 2), held: true),
      ],
      screen: BotComputerScreen(
        ownerId: id,
        ownerKind: "bot",
        projectId: "daex-bots-scope",
        product: "Linux Desktop",
        width: 1600,
        height: 1000,
        windows: [
          .init(id: 1, title: "Release checklist, Google Docs", appName: "Chromium", minimized: false),
          .init(id: 2, title: "Terminal", appName: "xterm", minimized: false),
          .init(id: 3, title: nil, appName: "Files", minimized: true),
        ],
        streaming: false,
        recording: false
      )
    )
    model.outputs = BotOutputs(
      prs: [
        BotOutputPr(id: "pr-1", title: "Release notes for 1.4", githubPrNumber: 2931, githubUrl: nil, state: "open", updatedAt: iso(minutesAgo: 25)),
        BotOutputPr(id: "pr-2", title: "Bump the iOS build number", githubPrNumber: 2928, githubUrl: nil, state: "draft", updatedAt: iso(minutesAgo: 140)),
      ],
      proof: [
        BotOutputProof(id: "proof-1", title: "Release checklist, all green", kind: "screenshot", uri: nil, storageKind: "file", description: nil, createdAt: iso(minutesAgo: 12)),
        BotOutputProof(id: "proof-2", title: "Sign-in on a fresh install", kind: "video_recording", uri: nil, storageKind: "file", description: nil, createdAt: iso(minutesAgo: 48)),
      ]
    )
    // What a resting copy saved (the resting variant reads it).
    model.savedToolUse = [
      SessionToolUse(tool: "desktop", since: iso(minutesAgo: 190), lastUsedAt: iso(minutesAgo: 95), held: false),
      SessionToolUse(tool: "browser", since: iso(minutesAgo: 200), lastUsedAt: iso(minutesAgo: 98), held: false),
    ]
    return model
  }
}

/// The Scouts tab: scouts (badges, an offline own computer, cloud scouts,
/// a muted one) above the plain chats.
struct BotsListPreviewScreen: View {
  @EnvironmentObject private var machineFleet: MachineFleet
  var empty = false
  /// One computer of the person's own, focused, that is off.
  var ownComputerOff = false
  @StateObject private var live = BotScreenPreviewScreen.liveModel()

  var body: some View {
    ScoutsRoot(
      onClose: {},
      fixtureChats: BotsPreviewData.chats,
      fixtureOwnComputerOff: ownComputerOff,
      fixtureScout: { [live] id in BotScreenPreviewScreen.chatFixture(id, live: live) }
    )
    .onAppear {
      if empty { BotsStore.shared.loadFixtureRows([]) } else { BotsPreviewData.loadStore() }
    }
  }
}

/// "Make this a scout" on the "Rename the invoices folder" chat; nothing is sent.
struct MakeScoutPreviewScreen: View {
  var refusal: String? = nil

  var body: some View {
    var sheet = MakeScoutFromChatSheet(
      store: BotsStore.shared,
      sessionId: "pc-2",
      chatTitle: "Rename the invoices folder",
      machineKey: nil,
      machineName: "Studio Mac",
      onMade: { _ in }
    )
    sheet.isFixture = true
    sheet.fixtureRefusal = refusal
    return sheet.onAppear { BotsPreviewData.loadStore() }
  }
}

struct NewBotPreviewScreen: View {
  var lookOpen = false

  var body: some View {
    NewBotSheet(store: BotsStore.shared, onMade: { _ in }, fixtureHomes: BotsPreviewData.homeChoices, fixtureProjects: BotsPreviewData.projectChoices, fixtureLookOpen: lookOpen)
      .onAppear { BotsPreviewData.loadStore() }
  }
}

struct BotScreenPreviewScreen: View {
  enum Variant { case chat, ask, offline, firstMessage, profileComputer, profileComputerResting, profileApps, profileActivity }
  let variant: Variant
  @StateObject private var live: CtoLiveModel

  init(variant: Variant) {
    self.variant = variant
    _live = StateObject(wrappedValue: Self.liveModel())
  }

  static func liveModel() -> CtoLiveModel {
    let live = CtoLiveModel()
    live.composerPlaceholder = "Message Release Scout…"
    live.look = BotRegistry.displayAvatar(for: BotLook(animal: .fox, color: .orange))
    live.name = "Release Scout"
    live.fixtureUndoLearned = { _, _ in CtoUndoLearnedResult(undone: true, note: nil) }
    return live
  }

  static func chatFixture(_ id: String, live: CtoLiveModel, asks: Bool = false) -> BotScreenFixture {
    let bot = BotsPreviewData.bot(id)
    var view = workPreviewChatSessionView(
      transcript: asks ? BotsPreviewData.askTranscript : BotsPreviewData.transcript,
      isStreaming: false,
      ctoLive: live,
      artifacts: WorkProofPreviewData.artifacts,
      artifactContent: WorkProofPreviewData.content
    )
    view.compactComposer = true
    view.liveRedirectOnlySends = true
    return BotScreenFixture(
      bot: bot,
      phase: .chat(botRegistrySummary(bot, sessionId: "fixture-scout")),
      home: BotsPreviewData.cloudLive,
      thread: AnyView(view),
      model: BotsPreviewData.model(bot.id)
    )
  }

  private var fixture: BotScreenFixture {
    switch variant {
    case .ask:
      return Self.chatFixture(BotsPreviewData.releaseId, live: live, asks: true)
    case .chat, .profileComputer, .profileComputerResting, .profileApps, .profileActivity:
      var fixture = Self.chatFixture(BotsPreviewData.releaseId, live: live)
      if variant == .profileComputerResting { fixture.home = BotsPreviewData.cloudResting }
      fixture.profileTab = variant == .profileComputer || variant == .profileComputerResting ? .computer : (variant == .profileApps ? .apps : (variant == .profileActivity ? .activity : nil))
      return fixture
    case .offline:
      return BotScreenFixture(bot: BotsPreviewData.bot(BotsPreviewData.docsId), phase: .loading, home: BotsPreviewData.laptopOffline)
    case .firstMessage:
      return BotScreenFixture(bot: BotsPreviewData.bot(BotsPreviewData.triageId), phase: .firstMessage, home: BotsPreviewData.cloudResting)
    }
  }

  var body: some View {
    NavigationStack {
      BotScreen(botId: fixture.bot.id, fixture: fixture)
    }
    .onAppear { BotsPreviewData.loadStore() }
  }
}

struct BotSettingsPreviewScreen: View {
  var route: BotSettingsRoute? = nil
  var offline = false
  @StateObject private var model = BotsPreviewData.model(BotsPreviewData.releaseId)

  var body: some View {
    let id = offline ? BotsPreviewData.docsId : BotsPreviewData.releaseId
    BotSettingsScreen(
      botId: id,
      model: model,
      fixture: BotScreenFixture(
        bot: BotsPreviewData.bot(id),
        phase: .loading,
        home: offline ? BotsPreviewData.laptopOffline : BotsPreviewData.cloudLive
      ),
      initialRoute: route,
      onDeleted: {}
    )
    .onAppear { BotsPreviewData.loadStore() }
  }
}
#endif
