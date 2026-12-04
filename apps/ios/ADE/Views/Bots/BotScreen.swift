import SwiftUI

// One scout's page (desktop `BotPage`): the CTO's calm chat, as quiet as the
// CTO's, under a header pill (its avatar, name and one status phrase). The
// pill opens its profile (Activity, Apps, Memory, Computer); the gear opens
// its settings.
//
// Every call goes to the scout's home (`SyncService.botsCall`), never to the
// project tab's machine:
// - A DAEX Cloud home that is not connected rests. Its chat is the account's
//   saved copy, a send goes to the account's queue and shows as on its way,
//   and nothing says asleep or offline. Opening it wakes nothing.
// - One of the person's own computers that can't be reached: "Machine
//   offline", and nothing is called until it is back.

/// What `bots.call` `computerView` answers. `screen` is its own screen (or a
/// project CTO's lane screen) from homes that know it; `resting` is the
/// answer for a DAEX Cloud home that was not woken to answer.
/// One PR of a scout's chat or a chat it started (`chat.listOutputs`, the desktop's `PrSummary`).
struct BotOutputPr: Decodable, Identifiable, Equatable {
  var id: String
  var title: String?
  var githubPrNumber: Int?
  var githubUrl: String?
  var state: String?
  var updatedAt: String?
}

/// One proof item it filed (`chat.listOutputs`, the desktop's `ComputerUseArtifactView`).
struct BotOutputProof: Decodable, Identifiable, Equatable {
  var id: String
  var title: String?
  var kind: String?
  var uri: String?
  var storageKind: String?
  var description: String?
  var createdAt: String?

  var kindWord: String {
    switch kind {
    case "screenshot": return "Screenshot"
    case "video_recording": return "Recording"
    case "browser_trace": return "Browser trace"
    case "browser_verification": return "Browser check"
    case "console_logs": return "Console log"
    default: return "Proof"
    }
  }
  var symbol: String {
    switch kind {
    case "screenshot": return "photo"
    case "video_recording": return "video"
    default: return "doc.text"
    }
  }
  /// A picture the home can send back (`chat.getImageDataUrl`).
  var isPicture: Bool { kind == "screenshot" && storageKind == "file" && (uri?.isEmpty == false) }
}

/// What `chat.listOutputs` answers: the PRs and proof of the scout's chat and the chats it started.
struct BotOutputs: Decodable, Equatable {
  var prs: [BotOutputPr]
  var proof: [BotOutputProof]

  init(prs: [BotOutputPr] = [], proof: [BotOutputProof] = []) {
    self.prs = prs
    self.proof = proof
  }

  private enum CodingKeys: String, CodingKey { case prs, proof }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    prs = (try? container.decodeIfPresent([BotOutputPr].self, forKey: .prs)) ?? []
    proof = (try? container.decodeIfPresent([BotOutputProof].self, forKey: .proof)) ?? []
  }

  /// Open and draft PRs, as the desktop's Activity lists them.
  var openPrs: [BotOutputPr] { prs.filter { $0.state == "open" || $0.state == "draft" } }
}

struct BotComputerSnapshot: Decodable, Equatable {
  var botId: String
  var sessionId: String?
  var laneId: String?
  var toolUse: [SessionToolUse]
  var screen: BotComputerScreen?
  /// The home names its screen (null or not); an older home leaves it out.
  var knowsScreen: Bool
  var resting: Bool

  private enum CodingKeys: String, CodingKey { case botId, sessionId, laneId, toolUse, screen, resting }

  init(botId: String, sessionId: String?, laneId: String?, toolUse: [SessionToolUse], screen: BotComputerScreen? = nil, knowsScreen: Bool = false, resting: Bool = false) {
    self.botId = botId
    self.sessionId = sessionId
    self.laneId = laneId
    self.toolUse = toolUse
    self.screen = screen
    self.knowsScreen = knowsScreen || screen != nil
    self.resting = resting
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    botId = (try? container.decode(String.self, forKey: .botId)) ?? ""
    sessionId = try? container.decodeIfPresent(String.self, forKey: .sessionId)
    laneId = try? container.decodeIfPresent(String.self, forKey: .laneId)
    toolUse = (try? container.decodeIfPresent([SessionToolUse].self, forKey: .toolUse)) ?? []
    knowsScreen = container.contains(.screen)
    screen = try? container.decodeIfPresent(BotComputerScreen.self, forKey: .screen)
    resting = (try? container.decodeIfPresent(Bool.self, forKey: .resting)) ?? false
  }

  /// The tools open now, less its own screen when that has a section of its own.
  var listedUses: [SessionToolUse] {
    guard knowsScreen else { return toolUse }
    return toolUse.filter { !($0.tool == "desktop" && nonEmptyTrimmed($0.machineKey) == nil) }
  }
}

/// The chat summary from the home's `ensureSession` answer (a summary, or the
/// session itself), with the fields the chat views need filled in.
func botSessionSummary(from raw: Any, bot: BotSummary) -> AgentChatSessionSummary? {
  guard var object = raw as? [String: Any] else { return nil }
  let sessionId = (object["sessionId"] as? String) ?? (object["id"] as? String)
  guard let sessionId = nonEmptyTrimmed(sessionId) else { return nil }
  object["sessionId"] = sessionId
  if !(object["laneId"] is String) { object["laneId"] = "" }
  if !(object["provider"] is String) { object["provider"] = "claude" }
  if !(object["model"] is String) { object["model"] = bot.brain?.modelId ?? "" }
  if !(object["status"] is String) { object["status"] = "idle" }
  if !(object["startedAt"] is String) { object["startedAt"] = (object["createdAt"] as? String) ?? bot.record.createdAt }
  if !(object["lastActivityAt"] is String) { object["lastActivityAt"] = bot.record.createdAt }
  object["botId"] = bot.id
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
  return try? JSONDecoder().decode(AgentChatSessionSummary.self, from: data)
}

/// The chat a scout's account status names, without asking its home: what a
/// resting home shows, and a live one until it answers.
func botRegistrySummary(_ bot: BotSummary, sessionId: String) -> AgentChatSessionSummary {
  AgentChatSessionSummary(
    sessionId: sessionId,
    laneId: "",
    provider: chatLaunchInferredProvider(modelId: bot.brain?.modelId),
    model: bot.brain?.modelId ?? "",
    modelId: bot.brain?.modelId,
    title: bot.name,
    goal: nil,
    reasoningEffort: bot.brain?.reasoningEffort,
    botId: bot.id,
    status: bot.status?.working == true ? "active" : "idle",
    startedAt: bot.record.createdAt,
    lastActivityAt: bot.status?.lastReplyAt ?? bot.record.createdAt
  )
}

/// The page's reads of the scout's home: identity, memory, activity, its
/// computer. Each one runs only while the home is live (a read never wakes a
/// resting cloud computer); a write wakes it, as on desktop.
@MainActor
final class BotPageModel: ObservableObject {
  let botId: String
  @Published var identity: CtoIdentity?
  @Published var memory: CtoMemory?
  @Published var children: [AgentChatSessionSummary] = []
  @Published var needs: [CtoNeed] = []
  /// Its PRs and proof (`chat.listOutputs`); nil until read.
  @Published var outputs: BotOutputs?
  @Published var computer: BotComputerSnapshot?
  /// A resting cloud scout's last saved tools (the account copy); nil until read.
  @Published var savedToolUse: [SessionToolUse]?
  @Published var routines: [AgentChatScheduledWorkItem] = []
  @Published var loading: Set<String> = []
  @Published var errors: [String: String] = [:]
  /// Bumped after each saved write: the settings pages say "Saved".
  @Published var savedTick = 0
  /// The preview screens: no host.
  var isFixture = false

  init(botId: String) { self.botId = botId }

  private func read<T>(_ key: String, _ body: () async throws -> T, apply: (T) -> Void) async {
    guard !isFixture else { return }
    loading.insert(key)
    defer { loading.remove(key) }
    do {
      apply(try await body())
      errors.removeValue(forKey: key)
    } catch {
      errors[key] = error.localizedDescription
    }
  }

  func loadIdentity(_ bot: BotSummary, sync: SyncService) async {
    guard sync.botHomeView(bot).live else { return }
    await read("identity", { try await sync.botsCall(bot, method: "getState", as: CtoSnapshot.self) }) { identity = $0.identity }
  }

  func loadMemory(_ bot: BotSummary, sync: SyncService) async {
    guard sync.botHomeView(bot).live else { return }
    await read("memory", { try await sync.botsCall(bot, method: "getMemory", as: CtoMemory.self) }) { memory = $0 }
  }

  func loadActivity(_ bot: BotSummary, sync: SyncService) async {
    guard sync.botHomeView(bot).live else { return }
    await read("children", { try await sync.botsCall(bot, method: "chat.listChildren", as: [AgentChatSessionSummary].self) }) { children = $0 }
    await read("needs", { try await sync.botsCall(bot, method: "getNeeds", as: CtoNeedsSnapshot.self) }) { needs = $0.needs }
    await read("outputs", { try await sync.botsCall(bot, method: "chat.listOutputs", as: BotOutputs.self) }) { outputs = $0 }
  }

  func loadComputer(_ bot: BotSummary, sync: SyncService) async {
    let view = sync.botHomeView(bot)
    if view.resting {
      await loadSavedToolUse(bot, sync: sync)
      return
    }
    guard view.live else { return }
    await read("computer", { try await sync.botsCall(bot, method: "computerView", as: BotComputerSnapshot.self) }) { computer = $0 }
    // A home that answers for a computer it did not wake: what the copy saved.
    if computer?.resting == true { await loadSavedToolUse(bot, sync: sync) }
  }

  /// What a resting cloud scout last had open, from the account copy. Never wakes it.
  private func loadSavedToolUse(_ bot: BotSummary, sync: SyncService) async {
    guard !isFixture else { return }
    await read("saved", {
      guard let client = await sync.cloudServerClient() else { return [SessionToolUse]() }
      let origin = bot.kind == .cto ? bot.project?.origin : nil
      let summary = try await client.botCopyToolUse(botId: bot.id, origin: origin)
      return summary.available ? (summary.copy?.toolUse ?? []) : []
    }) { savedToolUse = $0 }
  }

  func loadRoutines(_ bot: BotSummary, sync: SyncService) async {
    guard sync.botHomeView(bot).live else { return }
    await read("routines", { try await sync.botsCall(bot, method: "chat.listScheduledWork", as: [AgentChatScheduledWorkItem].self) }) { routines = $0 }
  }

  func setRoutinePaused(_ item: AgentChatScheduledWorkItem, paused: Bool, bot: BotSummary, sync: SyncService) async throws {
    _ = try await sync.botsCall(bot, method: "chat.setScheduledWorkItemPaused", args: ["scheduleId": item.id, "paused": paused])
    savedTick += 1
    await loadRoutines(bot, sync: sync)
  }

  func updateIdentity(_ patch: CtoIdentityPatch, bot: BotSummary, sync: SyncService) async throws {
    let data = try JSONEncoder().encode(patch)
    let patchArgs = (try JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    let snapshot = try await sync.botsCall(bot, method: "updateIdentity", args: ["patch": patchArgs], as: CtoSnapshot.self)
    identity = snapshot.identity
    savedTick += 1
  }

  func updateNotes(scope: String, text: String, baseHash: String?, bot: BotSummary, sync: SyncService) async throws {
    var args: [String: Any] = ["scope": scope, "text": text]
    if let baseHash { args["baseHash"] = baseHash }
    memory = try await sync.botsCall(bot, method: "updateNotes", args: args, as: CtoMemory.self)
    savedTick += 1
  }

  func noteSaved() { savedTick += 1 }
}

/// A read of the scout's home that failed: says which one, and reads it again.
/// An empty list shows only after a read that worked.
struct BotReadFailedLine: View {
  let what: String
  let error: String
  let retry: () async -> Void
  @State private var retrying = false

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text("Couldn't load \(what)")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
        Text(error)
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 8)
      Button(retrying ? "Retrying…" : "Retry") {
        Task {
          retrying = true
          await retry()
          retrying = false
        }
      }
      .font(.subheadline.weight(.semibold))
      .disabled(retrying)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, 10)
  }
}

/// The page's state that a call decides. Home states (none, offline) are
/// read from the registry and the connection, never stored here.
enum BotScreenPhase: Equatable {
  case loading
  case chat(AgentChatSessionSummary)
  /// A cloud scout with no chat yet: its first message makes its computer.
  case firstMessage
  /// The first message is on its way to a computer that is starting.
  case starting
  case failed(String)
}

/// Fixture input for the preview screens.
struct BotScreenFixture {
  var bot: BotSummary
  var phase: BotScreenPhase
  var home: BotHomeView
  /// The thread drawn for `.chat` (no host to read it from).
  var thread: AnyView? = nil
  /// Page reads already answered.
  var model: BotPageModel? = nil
  /// Opens the profile sheet on this tab.
  var profileTab: BotProfileTab? = nil
}

struct BotScreen: View {
  let botId: String
  var fixture: BotScreenFixture? = nil
  /// Set in a wide display's detail column: the page is a column beside the
  /// Scouts list, with nothing to go back to. Called when the scout is gone.
  let onCloseColumn: (() -> Void)?

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject private var machineFleet: MachineFleet
  @ObservedObject private var store = BotsStore.shared
  @Environment(\.dismiss) private var dismiss
  @StateObject private var live = CtoLiveModel()
  @StateObject private var model: BotPageModel
  @State private var phase: BotScreenPhase = .loading
  @State private var attempt = 0
  /// The home that answered for the chat on screen (its fleet key).
  @State private var openedHome: String?
  /// A wake for a held first message is running (one at a time).
  @State private var heldWaking = false
  @State private var profileOpen = false
  @State private var settingsOpen = false
  @State private var headerClip: BotAvatarState = .signature
  @State private var headerPlayKey = 0
  @State private var firstDraft = ""
  @State private var firstFocused = false
  @State private var firstAttachments: [WorkChatInputAttachment] = []
  @State private var firstSending = false
  @State private var firstError: String?
  @State private var carriedTailTurns: [BotCopyTailTurn] = []
  @State private var carriedFromName: String?

  init(botId: String, fixture: BotScreenFixture? = nil, onCloseColumn: (() -> Void)? = nil) {
    self.botId = botId
    self.onCloseColumn = onCloseColumn
    self.fixture = fixture
    let model = fixture?.model ?? BotPageModel(botId: botId)
    model.isFixture = fixture != nil
    _model = StateObject(wrappedValue: model)
    if let fixture { _phase = State(initialValue: fixture.phase) }
  }

  private var bot: BotSummary? { fixture?.bot ?? store.bot(botId) }

  private func homeView(_ bot: BotSummary) -> BotHomeView {
    fixture?.home ?? syncService.botHomeView(bot)
  }

  var body: some View {
    Group {
      if let bot {
        page(bot)
      } else {
        CtoStateCard(
          look: nil,
          name: Brand.botsName,
          state: .idle,
          line: "This \(Brand.botNoun) was deleted",
          actionTitle: "Back",
          action: close
        )
        .navigationTitle("")
        // A column has no other way to the app's tabs.
        .toolbar { if onCloseColumn != nil { ScoutsRailToolbar() } }
      }
    }
    .adeScreenBackground()
  }

  private func close() {
    if let onCloseColumn { onCloseColumn() } else { dismiss() }
  }

  @ViewBuilder
  private func page(_ bot: BotSummary) -> some View {
    let view = homeView(bot)
    stage(bot, view: view)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .modifier(BotPageChrome(
        bot: bot,
        home: view,
        live: live,
        status: statusPhrase(bot, view: view),
        clip: headerClip(bot, view: view),
        playKey: headerPlayKey,
        isColumn: onCloseColumn != nil,
        onBack: { dismiss() },
        onProfile: { profileOpen = true },
        onSettings: { settingsOpen = true }
      ))
      .environment(\.ctoBotAvatar, CtoBotAvatarContext(look: bot.look, cloudHome: view.kind == .cloud, homeOffline: view.offline))
      .environment(\.ctoLiveModel, live)
      .task(id: loadKey(bot, view: view)) {
        wireLive(bot)
        await load(bot, view: view)
      }
      .task(id: bot.status?.lastReplySeq ?? -1) {
        // Opening a scout marks its replies read (`bots.read.<id>`).
        guard fixture == nil else { return }
        await store.markRead(bot)
      }
      .onAppear {
        if fixture?.profileTab != nil { profileOpen = true }
      }
      .onChange(of: live.turnActive) { wasActive, active in
        // The header plays `done` or `failed` once when a turn ends.
        guard wasActive, !active else { return }
        headerClip = live.lastTurnFailed ? .failed : .done
        headerPlayKey += 1
      }
      .sheet(isPresented: $profileOpen) {
        BotProfileSheet(
          bot: bot,
          home: view,
          model: model,
          status: statusPhrase(bot, view: view) ?? (view.kind == .cloud ? Brand.cloudName : view.label),
          working: live.turnActive || (view.resting && bot.status?.working == true),
          liveStep: live.liveStep,
          initialTab: fixture?.profileTab,
          onOpenSettings: {
            profileOpen = false
            settingsOpen = true
          }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(ADEColor.pageBackground)
        .environmentObject(syncService)
        .environmentObject(machineFleet)
      }
      .sheet(isPresented: $settingsOpen) {
        BotSettingsScreen(botId: bot.id, model: model, fixture: fixture, onDeleted: {
          settingsOpen = false
          close()
        })
        .environmentObject(syncService)
        .environmentObject(machineFleet)
      }
  }

  // MARK: Stage

  @ViewBuilder
  private func stage(_ bot: BotSummary, view: BotHomeView) -> some View {
    let legacy = BotRegistry.displayAvatar(for: bot.look)
    if view.kind == .none {
      CtoStateCard(
        look: legacy,
        name: bot.name,
        state: .idle,
        line: "No home yet",
        message: "Choose where this \(Brand.botNoun) lives in its settings.",
        actionTitle: "Settings",
        action: { settingsOpen = true }
      )
    } else if view.offline {
      CtoStateCard(
        look: legacy,
        name: bot.name,
        state: .asleep,
        line: "Machine offline",
        message: "\(bot.name) lives on \(view.label). It answers once that computer is back."
      )
    } else {
      switch phase {
      case .loading:
        CtoStateCard(look: legacy, name: bot.name, state: .thinking, line: "Opening…")
      case .chat(let summary):
        if let thread = fixture?.thread {
          thread
        } else {
          WorkSessionDestinationView(
            sessionId: summary.sessionId,
            initialOpeningPrompt: nil,
            initialSession: makePersonalChatSessionStub(summary),
            initialChatSummary: summary,
            transitionNamespace: nil,
            isLive: view.live || view.resting,
            navigationChrome: .embedded,
            showsLaneActions: false,
            navigationTitleOverride: bot.name,
            compactComposer: true,
            // One never-ending chat: new input redirects the running turn.
            liveRedirectOnlySends: true
          )
          .environmentObject(syncService)
          .id("\(view.fleetKey ?? "none")|\(summary.sessionId)")
        }
      case .firstMessage:
        firstMessagePage(bot, view: view)
      case .starting:
        // The held message itself, from where it is kept (this phone, or the
        // note of what a brain took), so it is there again after a reopen.
        CtoStateCard(
          look: legacy,
          name: bot.name,
          state: .thinking,
          line: "On its way",
          detail: store.firstMessageOnItsWay(for: bot.id).map { "“\(ctoClipWords($0, max: 140))”" },
          message: "\(bot.name)'s \(Brand.cloudName) computer is starting. Your message goes to it as soon as it's up."
        )
      case .failed(let message):
        CtoStateCard(
          look: legacy,
          name: bot.name,
          state: .error,
          line: "Couldn't open the chat",
          detail: message,
          message: "\(Brand.name) tried a few times. Nothing was lost.",
          actionTitle: "Try again",
          action: { attempt += 1 }
        )
      }
    }
  }

  /// A cloud scout with no computer yet: shows its carried conversation if it
  /// moved here from another home, or asks for its first message if brand new.
  private func firstMessagePage(_ bot: BotSummary, view: BotHomeView) -> some View {
    VStack(spacing: 0) {
      GeometryReader { space in
        ScrollView {
          if !carriedTailTurns.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
              HStack(spacing: 8) {
                BotAvatarView(look: bot.look, size: 28, state: .still, label: bot.name)
                Text(carriedFromName.map { "Moved from \($0) · Send a message to wake \(bot.name) on \(Brand.cloudName)." }
                  ?? "Send a message to wake \(bot.name) on \(Brand.cloudName).")
                  .font(.caption)
                  .foregroundStyle(ADEColor.textSecondary)
              }
              .padding(.horizontal, 12)
              .padding(.vertical, 8)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(ADEColor.surfaceBackground.opacity(0.75), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              ForEach(carriedTailTurns) { turn in
                HStack {
                  if turn.isUser { Spacer(minLength: 40) }
                  Text(turn.text)
                    .font(.body)
                    .foregroundStyle(turn.isUser ? Color.white : ADEColor.textPrimary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                      turn.isUser ? ADEColor.accent : ADEColor.surfaceBackground,
                      in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                    )
                  if !turn.isUser { Spacer(minLength: 40) }
                }
              }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
          } else {
            VStack(spacing: 12) {
              BotAvatarView(look: bot.look, size: 112, state: .signature, label: bot.name)
              Text("What should \(bot.name) do?")
                .font(.system(.title2, design: .rounded).weight(.bold))
                .foregroundStyle(ADEColor.textPrimary)
                .multilineTextAlignment(.center)
              Text("Tell it its job. Its \(Brand.cloudName) computer starts with this first message.")
                .font(.subheadline)
                .foregroundStyle(ADEColor.textSecondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity, minHeight: space.size.height)
          }
        }
        .scrollBounceBehavior(.basedOnSize)
      }
      .task(id: "\(bot.id)|\(bot.home?.chosenAt ?? "")") {
        guard fixture == nil else { return }
        guard let client = await syncService.cloudServerClient() else { return }
        let origin = bot.kind == .cto ? bot.project?.origin : nil
        if let summary = try? await client.botCopyToolUse(botId: bot.id, origin: origin), summary.available {
          carriedTailTurns = parseBotCopyTailTurns(summary.copy?.tail)
          carriedFromName = nonEmptyTrimmed(summary.copy?.ownerName)
        } else {
          carriedTailTurns = []
          carriedFromName = nil
        }
      }
      if let firstError {
        Text(firstError)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .padding(.horizontal, 20)
          .padding(.bottom, 8)
      }
      ADEPlainGlassComposer(
        text: $firstDraft,
        isFocused: $firstFocused,
        attachments: $firstAttachments,
        placeholder: "Message \(bot.name)…",
        acceptsPastedImages: false,
        sendEnabled: !firstSending && !firstDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        sending: firstSending,
        sendAccessibilityLabel: "Send to \(bot.name)",
        dictationTargetId: "bot-first-\(bot.id)",
        onSend: { Task { await sendFirstMessage(bot, view: view) } },
        menu: { startDictation in
          ADEMenu {
            if SpeechDictationService.isAvailable {
              Button(action: startDictation) { Label("Dictate", systemImage: "mic") }
            }
          } label: {
            Image(systemName: "ellipsis")
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(ADEColor.textSecondary)
              .frame(width: 36, height: 36)
              .contentShape(Circle())
              .frame(minWidth: 44, minHeight: 44)
          }
          .accessibilityLabel("Composer options")
        },
        controls: { EmptyView() }
      )
      .padding(.horizontal, 16)
      .padding(.bottom, 10)
    }
  }

  // MARK: Loading

  private func loadKey(_ bot: BotSummary, view: BotHomeView) -> String {
    "\(view.kind)|\(view.fleetKey ?? "")|\(view.live)|\(bot.status?.sessionId ?? "")|\(attempt)"
  }

  private func wireLive(_ bot: BotSummary) {
    let legacy = BotRegistry.displayAvatar(for: bot.look)
    if live.look != legacy { live.look = legacy }
    if live.name != bot.name { live.name = bot.name }
    let placeholder = "Message \(bot.name)…"
    if live.composerPlaceholder != placeholder { live.composerPlaceholder = placeholder }
    let sync = syncService
    live.scoutUndoLearned = { learnId, changeId in
      guard let current = BotsStore.shared.bot(bot.id) else { return CtoUndoLearnedResult(undone: false, note: "This \(Brand.botNoun) was deleted.") }
      return try await sync.botsCall(current, method: "undoLearned", args: ["learnId": learnId, "changeId": changeId], as: CtoUndoLearnedResult.self)
    }
  }

  @MainActor
  private func load(_ bot: BotSummary, view: BotHomeView) async {
    guard fixture == nil else { return }
    live.offline = view.offline
    switch view.kind {
    case .none:
      return
    case .machine:
      guard view.live, let fleetKey = view.fleetKey else { return }
      await ensure(bot, fleetKey: fleetKey)
    case .cloud:
      if view.live, let fleetKey = view.fleetKey {
        await ensure(bot, fleetKey: fleetKey)
        return
      }
      if store.hasHeldFirstMessage(for: bot.id) {
        // Its computer exists: wake it (again, after a failed wake or a
        // reopen). One still being made starts on its own.
        if view.fleetKey != nil {
          await wakeForHeldMessage(bot)
        } else {
          phase = .starting
        }
        return
      }
      if nonEmptyTrimmed(bot.status?.sessionId) == nil, store.firstMessageOnItsWay(for: bot.id) != nil {
        // A connected brain took its first message and starts its computer:
        // on its way, never the first-message page again (it would send twice).
        phase = .starting
        return
      }
      if let sessionId = nonEmptyTrimmed(bot.status?.sessionId), let chatKey = syncService.botChatFleetKey(view) {
        // Resting: the saved copy, read from the account. Nothing wakes.
        syncService.setBotChatScope(sessionId: sessionId, botId: bot.id, homeFleetKey: chatKey)
        live.sessionId = sessionId
        phase = .chat(botRegistrySummary(bot, sessionId: sessionId))
        return
      }
      phase = .firstMessage
    }
  }

  /// Opens the scout's never-ending chat on its live home, delivering a held
  /// first message first. A few quick retries cover a home that just woke.
  ///
  /// The chat its status names is on screen at once, with the conversation
  /// this phone has: the home's answer comes in behind it, and a message sent
  /// meanwhile waits for it (`BotsStore.chatOpening`).
  @MainActor
  private func ensure(_ bot: BotSummary, fleetKey: String) async {
    if openedHome == fleetKey, case .chat(let current) = phase, current.botId == bot.id, syncService.botChatId(for: current.sessionId) == bot.id {
      // Already open on this home.
      return
    }
    openedHome = nil
    if !store.hasHeldFirstMessage(for: bot.id), let sessionId = nonEmptyTrimmed(bot.status?.sessionId) {
      show(botRegistrySummary(bot, sessionId: sessionId), bot: bot, fleetKey: fleetKey)
    } else {
      phase = .loading
    }
    if let pending = store.takeFirstMessage(for: bot.id) {
      do {
        _ = try await syncService.botsCall(bot, method: "chat.startScout", args: ["text": pending])
      } catch let refusal as BotRegistryRefusal {
        // Refused on the phone: nothing was sent, so it is held again.
        store.holdFirstMessage(pending, for: bot.id)
        phase = .failed(refusal.message)
        return
      } catch {
        // It may have arrived: never send it twice. The person sees it here.
        phase = .failed("Your first message may not have reached \(bot.name): “\(ctoClipWords(pending, max: 60))”. Open the chat and send it again if it isn't there.")
        return
      }
    }
    do {
      let summary = try await store.openChat(bot, fleetKey: fleetKey, sync: syncService)
      guard !Task.isCancelled else { return }
      show(summary, bot: bot, fleetKey: fleetKey)
      openedHome = fleetKey
    } catch {
      // A chat already on screen stays: it is readable, and a send says why it
      // can't go.
      guard !Task.isCancelled, phase == .loading else { return }
      phase = .failed(error.localizedDescription)
    }
  }

  private func show(_ summary: AgentChatSessionSummary, bot: BotSummary, fleetKey: String) {
    syncService.setBotChatScope(sessionId: summary.sessionId, botId: bot.id, homeFleetKey: fleetKey)
    live.sessionId = summary.sessionId
    if phase != .chat(summary) { phase = .chat(summary) }
  }

  /// A new cloud scout's first message. A connected brain takes it (it
  /// queues the message and starts the computer); with none, the phone
  /// starts the computer itself and holds the message until it is up.
  @MainActor
  private func sendFirstMessage(_ bot: BotSummary, view: BotHomeView) async {
    let text = firstDraft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !firstSending else { return }
    firstSending = true
    firstError = nil
    defer { firstSending = false }
    do {
      var wakeHome = false
      if view.kind == .cloud, view.fleetKey != nil, !view.live {
        // Its computer exists but is not up yet: the message goes on disk
        // first, so a quit while it starts loses nothing, and `ensure`
        // delivers it once the home is live.
        store.holdFirstMessage(text, for: bot.id)
        wakeHome = true
      } else if view.fleetKey == nil && !syncService.hasLiveBotsBrain {
        try await syncService.startBotCloudComputer(bot)
        store.holdFirstMessage(text, for: bot.id)
      } else {
        _ = try await syncService.botsCall(bot, method: "chat.startScout", args: ["text": text])
        // That brain keeps it now; the phone only remembers it to show it.
        store.noteFirstMessageSent(text, for: bot.id)
      }
      firstDraft = ""
      firstFocused = false
      ADEHaptics.success()
      phase = .starting
      // The brain writes the scout's chat and home rows: read them.
      await store.reload()
      if wakeHome { await wakeForHeldMessage(bot) }
    } catch {
      ADEHaptics.error()
      firstError = error.localizedDescription
    }
  }

  /// Wakes a cloud scout's computer for its held first message and waits (a
  /// resting computer never wakes on its own). Once it is up, `load` sees the
  /// live home and `ensure` delivers the message. A refused wake says so, with
  /// Try again (which wakes again); the message stays held on the phone.
  @MainActor
  private func wakeForHeldMessage(_ bot: BotSummary) async {
    guard !heldWaking else { return }
    heldWaking = true
    defer { heldWaking = false }
    phase = .starting
    do {
      _ = try await syncService.botsCall(bot, method: "getState")
    } catch {
      let current = store.bot(bot.id) ?? bot
      guard store.hasHeldFirstMessage(for: bot.id), !syncService.botHomeView(current).live else { return }
      phase = .failed("\(bot.name)'s \(Brand.cloudName) computer didn't start: \(error.localizedDescription) Your first message is saved on this phone and goes as soon as it's up.")
    }
  }

  // MARK: Header

  private func statusPhrase(_ bot: BotSummary, view: BotHomeView) -> String? {
    if view.offline { return "Machine offline" }
    if view.kind == .none { return "No home yet" }
    if live.awaitingInput || bot.status?.needsYou == true { return "Needs you" }
    if live.turnActive || (view.resting && bot.status?.working == true) { return live.liveStep ?? "Working" }
    if phase == .starting || store.firstMessageOnItsWay(for: bot.id) != nil { return "On its way" }
    return nil
  }

  private func headerClip(_ bot: BotSummary, view: BotHomeView) -> BotAvatarState {
    if view.offline { return .still }
    if live.turnActive || (view.resting && bot.status?.working == true) { return .thinking }
    return headerClip
  }
}

/// The page's controls: back, the pill (avatar, name, one status phrase; it
/// opens the profile) and the settings gear. Placed as a Work chat's are:
/// - a phone: one row of glass over the thread;
/// - the Duo's outer display: back and the pill over the thread, the gear on
///   the rail;
/// - a wide display's detail column: the pill on the column's top row, the
///   gear and the app tabs on the rail (or the top bar, where there is none).
struct BotPageChrome: ViewModifier {
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var live: CtoLiveModel
  let status: String?
  let clip: BotAvatarState
  let playKey: Int
  let isColumn: Bool
  let onBack: () -> Void
  let onProfile: () -> Void
  let onSettings: () -> Void

  @Environment(\.duoLayout) private var duo
  @Environment(\.duoRailRetired) private var retired
  @State private var displayHasEdgeRail = false
  @State private var displayHasSideRail = false
  @State private var columnWidth: CGFloat = 0

  private var shownStatus: String { status ?? (home.kind == .cloud ? Brand.cloudName : home.label) }

  func body(content: Content) -> some View {
    if isColumn {
      content
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { columnWidth = $0 }
        .safeAreaInset(edge: .top, spacing: 0) {
          if pillHasRow { pill.padding(.horizontal, 12).padding(.bottom, 6) }
        }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ScoutsRailToolbar()
          if !retired {
            if !pillHasRow { pillItem }
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItem(placement: .topBarTrailing) { settingsItem }
          }
        }
    } else {
      content
        .onGeometryChange(for: [Bool].self) { proxy in
          [workDisplayHasEdgeRail(proxy), workDisplayHasSideRail(proxy)]
        } action: { next in
          if displayHasEdgeRail != next[0] { displayHasEdgeRail = next[0] }
          if displayHasSideRail != next[1] { displayHasSideRail = next[1] }
        }
        .safeAreaInset(edge: .top, spacing: 0) { row }
        .navigationTitle("")
        .navigationBarBackButtonHidden(true)
        // With a rail, the bar's trailing items are the rail's top.
        .toolbar {
          if displayHasSideRail {
            ToolbarItemGroup(placement: .topBarTrailing) {
              Button(action: onProfile) {
                Label("\(bot.name) info", systemImage: "info.circle")
              }
              settingsItem
            }
          }
        }
        // The prompt box lines up with the rail's end, as in the other chats.
        .environment(\.workCompactEdgeRail, displayHasEdgeRail)
        .toolbar(displayHasEdgeRail ? .automatic : .hidden, for: .tabBar)
        .toolbar(displayHasSideRail ? .automatic : .hidden, for: .navigationBar)
        .adeRootTabBarHidden(!displayHasEdgeRail)
    }
  }

  private var settingsItem: some View {
    Button(action: onSettings) {
      Label("\(bot.name) settings", systemImage: "gearshape")
    }
  }

  /// The column's top row keeps the pill; it never turns onto the rail.
  @ToolbarContentBuilder
  private var pillItem: some ToolbarContent {
    #if compiler(>=6.4) && !ADE_IOS_SDK_27_0
    if #available(iOS 27.1, *) {
      columnPill.axisBehavior(.horizontalOnly)
    } else {
      columnPill
    }
    #else
    columnPill
    #endif
  }

  private var columnPill: some ToolbarContent {
    ToolbarItem(placement: .topBarLeading) { pill.frame(width: columnPillWidth) }
      .sharedBackgroundVisibility(.hidden)
  }

  /// Held upright, the top row has room for the tabs menu and the gear only:
  /// a pill beside them pushed all three into an overflow menu.
  private var pillHasRow: Bool { !duo.hasEdgeBar && columnWidth < 560 }

  /// Without the edge bar the top row also holds the tabs menu and the gear.
  private var columnPillWidth: CGFloat {
    let reserved: CGFloat = duo.hasEdgeBar ? 84 : (duo.hasFold ? 400 : 240)
    return min(360, max(150, columnWidth - reserved))
  }

  private var row: some View {
    HStack(alignment: .center, spacing: 8) {
      Button(action: onBack) {
        WorkChatGlassCircleLabel(systemName: "chevron.left", glyphSize: 18)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Back")

      pill
        .layoutPriority(1)

      if !displayHasSideRail {
        Button(action: onSettings) {
          WorkChatGlassCircleLabel(systemName: "gearshape", glyphSize: 17)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(bot.name) settings")
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 2)
    .padding(.bottom, 6)
  }

  private var pill: some View {
    Button {
      ADEHaptics.light()
      onProfile()
    } label: {
      HStack(spacing: 9) {
        BotAvatarView(look: bot.look, size: 34, state: clip, playKey: playKey, offline: home.offline)
        VStack(alignment: .leading, spacing: 0) {
          Text(bot.name)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          Text(shownStatus)
            .font(.caption2.weight(.medium))
            .foregroundStyle(status == "Needs you" || home.offline ? ADEColor.warning : ADEColor.textSecondary)
            .lineLimit(1)
        }
        Spacer(minLength: 0)
      }
      .padding(.leading, 5)
      .padding(.trailing, 14)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .dynamicTypeSize(...workComposerMaxDynamicType)
      .workChatGlass(in: Capsule(style: .continuous))
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(bot.name), \(shownStatus)")
    .accessibilityHint("Opens \(bot.name)'s activity, apps, memory and computer.")
    .accessibilityAddTraits(.isHeader)
  }
}

// MARK: - Profile (Activity, Apps, Memory, Computer)

enum BotProfileTab: String, CaseIterable, Hashable {
  case activity, apps, memory, computer
  var title: String {
    switch self {
    case .activity: return "Activity"
    case .apps: return "Apps"
    case .memory: return "Memory"
    case .computer: return "Computer"
    }
  }
}

struct BotProfileSheet: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var model: BotPageModel
  let status: String
  let working: Bool
  let liveStep: String?
  var initialTab: BotProfileTab? = nil
  let onOpenSettings: () -> Void
  @State private var tab: BotProfileTab = .activity
  @State private var previewProof: BotOutputProof?
  @Environment(\.openURL) private var openURL

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        VStack(spacing: 6) {
          BotAvatarView(look: bot.look, size: 96, state: home.offline ? .still : (working ? .thinking : .still), offline: home.offline, label: "\(bot.name), \(status.lowercased())")
          Text(bot.name)
            .font(.system(.title3, design: .rounded).weight(.bold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          Text(status)
            .font(.subheadline)
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(1)
        }
        .padding(.top, 22)
        ADEKitSegmented(selection: $tab, options: BotProfileTab.allCases.map { ($0, $0.title) })
          .padding(.top, 16)
        VStack(alignment: .leading, spacing: 0) {
          switch tab {
          case .activity: activity
          case .apps: BotAppsPart(bot: bot, home: home, isFixture: model.isFixture)
          case .memory: memory
          case .computer: computer
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 8)
        Color.clear.frame(height: 24)
      }
      .padding(.horizontal, 20)
    }
    .scrollBounceBehavior(.basedOnSize)
    .onAppear { if let initialTab { tab = initialTab } }
    .task(id: tab) { await load(tab) }
    .sheet(item: $previewProof) { proof in
      BotProofPreviewSheet(bot: bot, home: home, proof: proof)
    }
  }

  @MainActor
  private func load(_ tab: BotProfileTab) async {
    switch tab {
    case .activity:
      await model.loadActivity(bot, sync: syncService)
      await model.loadMemory(bot, sync: syncService)
    case .memory:
      await model.loadMemory(bot, sync: syncService)
    case .computer:
      await model.loadComputer(bot, sync: syncService)
    case .apps:
      break
    }
  }

  /// One sentence for a part the home has to answer while it can't.
  private var unreachableLine: String? {
    if home.offline { return "Its work is on \(home.label). It shows here once that computer is back." }
    if home.resting { return "Its chats and routines show here while its computer is awake." }
    return nil
  }

  @ViewBuilder
  private var activity: some View {
    if let unreachableLine, home.offline {
      CtoEmptyLine(symbol: "cup.and.saucer", text: unreachableLine)
    } else {
      CtoSectionTitle(title: "Now")
      let open = model.children.filter { $0.endedAt == nil && $0.status != "ended" && ($0.status == "active" || $0.awaitingInput == true) }
      if working {
        HStack(spacing: 10) {
          BotAvatarView(look: bot.look, size: 20)
          Text(liveStep ?? "Working")
            .font(.subheadline)
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
        }
        .frame(minHeight: 36)
      }
      if !open.isEmpty {
        ADESettingsRows {
          ForEach(open.prefix(6), id: \.sessionId) { child in
            HStack(spacing: 10) {
              WorkProviderBareLogo(provider: child.provider, fallbackSymbol: providerIcon(child.provider), tint: providerTint(child.provider), size: 15)
                .frame(width: 24)
              Text(child.title?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmptyOrNil ?? "Untitled chat")
                .font(.subheadline)
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(1)
              Spacer(minLength: 8)
              ADEKitTag(text: child.awaitingInput == true ? "Needs you" : "Working", tone: child.awaitingInput == true ? .warn : .ok)
            }
            .padding(.horizontal, ADEKit.inset)
            .frame(minHeight: 44)
          }
        }
      } else if let readError = model.errors["children"], !working {
        BotReadFailedLine(what: "what's running", error: readError) { await model.loadActivity(bot, sync: syncService) }
      } else if !working {
        CtoEmptyLine(symbol: "cup.and.saucer", text: model.loading.contains("children") ? "Loading…" : "Nothing running")
      }
      if model.needs.isEmpty, model.errors["children"] == nil, let readError = model.errors["needs"] {
        BotReadFailedLine(what: "what's waiting on you", error: readError) { await model.loadActivity(bot, sync: syncService) }
      }
      if !model.needs.isEmpty {
        CtoSectionTitle(title: "Waiting on you", count: model.needs.count)
        ADESettingsRows {
          ForEach(model.needs) { need in
            VStack(alignment: .leading, spacing: 2) {
              Text(need.line)
                .font(.subheadline)
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(2)
              Text(need.childTitle)
                .font(.footnote)
                .foregroundStyle(ADEColor.textMuted)
                .lineLimit(1)
            }
            .padding(.horizontal, ADEKit.inset)
            .padding(.vertical, 9)
          }
        }
      }
      outputs
      if home.live {
        CtoSectionTitle(title: "Open work")
        let items = (model.memory?.openWork ?? []).filter { $0.doneAt == nil }
        if model.memory == nil, let readError = model.errors["memory"] {
          BotReadFailedLine(what: "open work", error: readError) { await model.loadMemory(bot, sync: syncService) }
        } else if items.isEmpty {
          CtoEmptyLine(symbol: "checklist", text: "Nothing open")
        } else {
          ADESettingsRows {
            ForEach(items.prefix(6)) { item in
              Text(item.title ?? item.text)
                .font(.subheadline)
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(2)
                .padding(.horizontal, ADEKit.inset)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }
      } else if let unreachableLine {
        CtoEmptyLine(symbol: "cup.and.saucer", text: unreachableLine)
      }
    }
  }

  /// Its open PRs and its proof, as the desktop's Activity shows them.
  @ViewBuilder
  private var outputs: some View {
    if model.outputs == nil, let readError = model.errors["outputs"] {
      BotReadFailedLine(what: "its PRs and proof", error: readError) { await model.loadActivity(bot, sync: syncService) }
    }
    let openPrs = model.outputs?.openPrs ?? []
    if !openPrs.isEmpty {
      CtoSectionTitle(title: "PRs", count: openPrs.count)
      ADESettingsRows {
        ForEach(openPrs) { pr in
          Button {
            if let link = pr.githubUrl, let url = URL(string: link) { openURL(url) }
          } label: {
            outputRow(
              symbol: "arrow.triangle.pull",
              title: pr.title?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmptyOrNil ?? "PR #\(pr.githubPrNumber ?? 0)",
              detail: "\(pr.state == "draft" ? "Draft" : "Open") · #\(pr.githubPrNumber ?? 0)",
              when: pr.updatedAt)
          }
          .buttonStyle(.plain)
          .disabled(pr.githubUrl == nil)
          .accessibilityHint("Opens the pull request")
        }
      }
    }
    let proof = model.outputs?.proof ?? []
    if !proof.isEmpty {
      CtoSectionTitle(title: "Proof", count: proof.count)
      ADESettingsRows {
        ForEach(proof.prefix(6)) { item in
          Button { previewProof = item } label: {
            outputRow(symbol: item.symbol, title: item.title?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmptyOrNil ?? item.kindWord, detail: item.kindWord, when: item.createdAt)
          }
          .buttonStyle(.plain)
        }
      }
      if proof.count > 6 {
        Text("+\(proof.count - 6) more")
          .font(.footnote)
          .foregroundStyle(ADEColor.textMuted)
          .padding(.top, 6)
      }
    }
  }

  private func outputRow(symbol: String, title: String, detail: String, when: String?) -> some View {
    HStack(spacing: 10) {
      Image(systemName: symbol)
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(ADEColor.accent)
        .frame(width: 24)
      VStack(alignment: .leading, spacing: 1) {
        Text(title)
          .font(.subheadline)
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        Text(detail)
          .font(.footnote)
          .foregroundStyle(ADEColor.textMuted)
          .lineLimit(1)
      }
      Spacer(minLength: 8)
      if let when {
        Text(relativeTimestampCompact(when))
          .font(.footnote)
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .frame(minHeight: 48)
    .contentShape(Rectangle())
  }

  @ViewBuilder
  private var memory: some View {
    if let unreachableLine, !home.live {
      CtoEmptyLine(symbol: "bookmark", text: unreachableLine)
    } else {
      CtoSectionTitle(title: "Notes") {
        Button("Edit", action: onOpenSettings)
          .font(.footnote.weight(.semibold))
      }
      let lines = (model.memory?.memory ?? "")
        .split(separator: "\n")
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty && !$0.hasPrefix("#") }
        .map { $0.hasPrefix("- ") ? String($0.dropFirst(2)) : $0 }
      if model.memory == nil, let readError = model.errors["memory"] {
        BotReadFailedLine(what: "notes", error: readError) { await model.loadMemory(bot, sync: syncService) }
      } else if lines.isEmpty {
        CtoEmptyLine(
          symbol: "bookmark",
          text: model.loading.contains("memory") ? "Loading…" : "No notes yet",
          hint: model.loading.contains("memory") ? nil : "Tell \(bot.name) something worth keeping"
        )
      } else {
        ADESettingsRows {
          ForEach(Array(lines.prefix(30).enumerated()), id: \.offset) { _, line in
            Text(line)
              .font(.subheadline)
              .foregroundStyle(ADEColor.textPrimary)
              .padding(.horizontal, ADEKit.inset)
              .padding(.vertical, 9)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
      if model.memory != nil, let error = model.errors["memory"] {
        ADESettingsNotice(message: error, tone: .crit).padding(.top, 10)
      }
    }
  }

  @ViewBuilder
  private var computer: some View {
    if home.offline {
      CtoEmptyLine(symbol: "display", text: "\(home.label) is offline.")
    } else if home.resting || model.computer?.resting == true {
      savedComputer
    } else if !home.live {
      CtoEmptyLine(symbol: "display", text: "Nothing open", hint: "It shows what \(bot.name) has open while its computer is awake.")
    } else if let error = model.errors["computer"] {
      BotReadFailedLine(what: "what it has open", error: error) { await model.loadComputer(bot, sync: syncService) }
    } else if let snapshot = model.computer {
      let uses = snapshot.listedUses
      if snapshot.screen == nil && uses.isEmpty {
        CtoEmptyLine(symbol: "display", text: "Nothing open")
      } else {
        if let screen = snapshot.screen {
          BotScreenWatchSection(
            bot: bot,
            homeLabel: home.label,
            screen: screen,
            machineKey: syncService.botScreenMachineKey(bot),
            fixture: model.isFixture
          )
          // A rebuilt screen (another owner, a new size) is a new viewer.
          .id("\(screen.ownerId)|\(screen.width)x\(screen.height)")
        }
        if !uses.isEmpty {
          CtoSectionTitle(title: "Open now")
          toolRows(uses, saved: false)
        }
      }
    } else {
      CtoEmptyLine(symbol: "display", text: "Loading…")
    }
  }

  /// A resting DAEX Cloud scout: what its computer had open at its last save,
  /// from the account copy. A record, never live, and it never wakes it.
  @ViewBuilder
  private var savedComputer: some View {
    if let uses = model.savedToolUse, !uses.isEmpty {
      CtoSectionTitle(title: "Last had open")
      toolRows(uses, saved: true)
      Text("Its live view opens while its \(Brand.cloudName) computer works.")
        .font(.footnote)
        .foregroundStyle(ADEColor.textMuted)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 8)
    } else if let readError = model.errors["saved"] {
      BotReadFailedLine(what: "what it last had open", error: readError) { await model.loadComputer(bot, sync: syncService) }
    } else {
      CtoEmptyLine(
        symbol: "display",
        text: model.savedToolUse == nil ? "Loading…" : "Nothing open",
        hint: "What it opens shows here while its \(Brand.cloudName) computer works."
      )
    }
  }

  private func toolRows(_ uses: [SessionToolUse], saved: Bool) -> some View {
    ADESettingsRows {
      ForEach(uses, id: \.self) { use in
        HStack(spacing: 10) {
          Group {
            switch sessionToolUseGlyph(use) {
            case .symbol(let name): Image(systemName: name)
            case .asset(let name): Image(name).renderingMode(.template).resizable().scaledToFit().frame(width: 15, height: 15)
            case .simulator, .cloudPhone: Image(systemName: "iphone")
            }
          }
          .font(.system(size: 14))
          .foregroundStyle(ADEColor.textSecondary)
          .frame(width: 24)
          VStack(alignment: .leading, spacing: 1) {
            Text(sessionToolUseLabel(use))
              .font(.subheadline)
              .foregroundStyle(ADEColor.textPrimary)
              .lineLimit(1)
            Text(!saved && use.held ? "Held now" : "Used \(relativeTimestamp(use.lastUsedAt))")
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, ADEKit.inset)
        .frame(minHeight: 48)
      }
    }
  }
}

/// The scout's screen on its home: its windows, and Watch for the live view.
/// Watching never starts a screen (the home refuses one with none open); the
/// viewer unsubscribes when this leaves the screen or the app goes to the
/// background, and subscribes again when it comes back while still watching.
private struct BotScreenWatchSection: View {
  let bot: BotSummary
  let homeLabel: String
  let screen: BotComputerScreen
  /// The home's live link; nil while it can't be reached.
  let machineKey: String?
  /// The preview screens: Watch shows, nothing is called.
  var fixture = false

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.scenePhase) private var scenePhase
  @State private var watching = false
  @State private var session: MacDesktopLiveSession?
  @State private var subscriptionId = "bot-screen-\(UUID().uuidString.lowercased())"
  @State private var confirmClose = false
  @State private var closeError: String?

  private var canWatch: Bool {
    fixture || (machineKey.map { syncService.supportsBotScreen(machineKey: $0) } ?? false)
  }

  private var stateLine: String {
    var parts = ["\(screen.width) × \(screen.height)"]
    if screen.streaming { parts.append("Live") }
    if screen.recording { parts.append("Recording") }
    return parts.joined(separator: ", ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CtoSectionTitle(title: screen.product) {
        if canWatch {
          Button(watching ? "Stop watching" : "Watch") { toggle() }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.accent)
            .accessibilityHint(watching ? "Stops the live view." : "Shows \(bot.name)'s screen live.")
        }
      }
      Text(stateLine)
        .font(.footnote)
        .foregroundStyle(ADEColor.textMuted)
        .padding(.bottom, 8)
      if watching {
        Group {
          if let session {
            MacDesktopLivePicture(session: session)
          } else {
            // Paused while the app is away; it picks up again on return.
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .fill(Color.black.opacity(0.12))
              .aspectRatio(screen.height > 0 ? CGFloat(screen.width) / CGFloat(screen.height) : 16 / 9, contentMode: .fit)
          }
        }
        .accessibilityLabel("\(bot.name)'s screen")
        .padding(.bottom, 10)
      }
      if screen.windows.isEmpty {
        CtoEmptyLine(symbol: "macwindow", text: "No windows open")
      } else {
        ADESettingsRows {
          ForEach(screen.windows) { window in
            HStack(spacing: 10) {
              Image(systemName: "macwindow")
                .font(.system(size: 14))
                .foregroundStyle(ADEColor.textSecondary)
                .frame(width: 24)
              VStack(alignment: .leading, spacing: 1) {
                Text(window.shownTitle)
                  .font(.subheadline)
                  .foregroundStyle(ADEColor.textPrimary)
                  .lineLimit(1)
                Text(window.minimized ? "\(window.appName), minimized" : window.appName)
                  .font(.footnote)
                  .foregroundStyle(ADEColor.textMuted)
                  .lineLimit(1)
              }
              Spacer(minLength: 0)
            }
            .padding(.horizontal, ADEKit.inset)
            .frame(minHeight: 48)
            .opacity(window.minimized ? 0.7 : 1)
          }
        }
      }
      if !canWatch {
        Text(machineKey == nil
          ? "Its live view opens while \(homeLabel) is connected."
          : "Watching its screen from the phone needs a newer \(Brand.name) on \(homeLabel).")
          .font(.footnote)
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 8)
      } else if watching, !fixture {
        Button("Close its screen", role: .destructive) { confirmClose = true }
          .font(.footnote.weight(.medium))
          .padding(.top, 10)
      }
      if let closeError {
        Text(closeError).font(.footnote).foregroundStyle(ADEColor.danger).padding(.top, 6)
      }
    }
    .confirmationDialog("Close \(bot.name)'s screen?", isPresented: $confirmClose, titleVisibility: .visible) {
      Button("Close screen", role: .destructive) { Task { await closeScreen() } }
    } message: {
      Text("Its windows close on \(homeLabel).")
    }
    .onDisappear {
      watching = false
      stopSession()
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active {
        if watching { startSession() }
      } else if phase == .background {
        stopSession()
      }
    }
    .onChange(of: machineKey) { _, _ in
      // The home's link changed (a new socket or none): watch again on the new one.
      stopSession()
      if watching { startSession() }
    }
  }

  private func toggle() {
    ADEHaptics.light()
    if watching {
      watching = false
      stopSession()
    } else {
      watching = true
      startSession()
    }
  }

  private func startSession() {
    guard !fixture, session == nil, scenePhase == .active, let machineKey else { return }
    let mounted = mountBotScreenLiveSession(
      screen: .init(botId: bot.id, machineKey: machineKey, width: screen.width, height: screen.height),
      ownerId: screen.ownerId,
      subscriptionId: subscriptionId,
      hostName: homeLabel,
      using: syncService
    )
    session = mounted
    Task { await mounted.start(using: syncService) }
  }

  private func stopSession() {
    guard let session else { return }
    session.stop(using: syncService)
    self.session = nil
  }

  @MainActor
  private func closeScreen() async {
    guard let machineKey else { return }
    closeError = nil
    do {
      try await syncService.botScreenStop(botId: bot.id, machineKey: machineKey)
      watching = false
      stopSession()
    } catch {
      closeError = error.localizedDescription
    }
  }
}

private extension String {
  var nonEmptyOrNil: String? { isEmpty ? nil : self }
}

// MARK: - Proof preview

/// One proof item opened in place: a screenshot read from the home that filed
/// it (`chat.getImageDataUrl`, only while that home is live), else what it is.
struct BotProofPreviewSheet: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  let bot: BotSummary
  let home: BotHomeView
  let proof: BotOutputProof
  @State private var image: UIImage?
  @State private var failed = false
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let image {
            Image(uiImage: image)
              .resizable()
              .scaledToFit()
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
              .accessibilityLabel(proof.title ?? "Screenshot")
          } else if proof.isPicture && home.live && !failed {
            ProgressView().frame(maxWidth: .infinity, minHeight: 160)
          } else {
            Text("\(proof.kindWord) filed on \(home.label).")
              .font(.subheadline)
              .foregroundStyle(ADEColor.textSecondary)
          }
          if let description = proof.description?.nonEmptyOrNil {
            Text(description)
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          }
        }
        .padding(20)
      }
      .navigationTitle(proof.title?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmptyOrNil ?? proof.kindWord)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
    .task(id: proof.id) { await loadPicture() }
  }

  @MainActor
  private func loadPicture() async {
    guard proof.isPicture, home.live, let path = proof.uri else { return }
    do {
      let answer = try await syncPublishes.service.botsCall(bot, method: "chat.getImageDataUrl", args: ["path": path])
      guard let dataUrl = (answer as? [String: Any])?["dataUrl"] as? String,
            let data = WorkToolsSheet.decodeDataUrl(dataUrl),
            let decoded = UIImage(data: data) else {
        failed = true
        return
      }
      image = decoded
    } catch {
      failed = true
    }
  }
}
