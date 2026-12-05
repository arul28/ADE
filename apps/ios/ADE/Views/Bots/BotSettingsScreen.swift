import SwiftUI

// A scout's settings (desktop `BotSettings`): Look, Brain, Memory, Routines,
// Instructions, then Project, Notifications and Delete.
//
// - The name, the look, the brain, the project, mute and delete are registry
//   rows: account calls with no pin, saved from anywhere, also while its home
//   rests or is off.
// - What lives on the home (memory, routines, instructions, the live model)
//   is read and written through `bots.call` to that home. While the home
//   can't answer, the page says where those are in one sentence.

enum BotSettingsRoute: Hashable {
  case look, brain, memory, routines, instructions, home, project, notifications
}

struct BotSettingsScreen: View {
  let botId: String
  @ObservedObject var model: BotPageModel
  var fixture: BotScreenFixture? = nil
  var initialRoute: BotSettingsRoute? = nil
  let onDeleted: () -> Void

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject private var store = BotsStore.shared
  @Environment(\.dismiss) private var dismiss
  @State private var path: [BotSettingsRoute] = []
  @State private var pendingDelete: BotSummary?
  @State private var deleteError: String?

  private var bot: BotSummary? { fixture?.bot ?? store.bot(botId) }

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        if let bot {
          home(bot)
            .navigationDestination(for: BotSettingsRoute.self) { route in
              BotSettingsPage(route: route, botId: botId, model: model, fixture: fixture)
            }
        } else {
          Text("This \(Brand.botNoun) was deleted.")
            .foregroundStyle(ADEColor.textSecondary)
        }
      }
      .toolbar {
        // A look saved as its picker closes says so here.
        ToolbarItem(placement: .topBarLeading) { BotSavedBadge(model: model) }
          .sharedBackgroundVisibility(.hidden)
        ToolbarItem(placement: .topBarTrailing) {
          Button("Done") { dismiss() }
        }
      }
    }
    .onAppear {
      if let initialRoute, path.isEmpty { path = [initialRoute] }
    }
    .task {
      guard let bot, fixture == nil else { return }
      if model.identity == nil { await model.loadIdentity(bot, sync: syncService) }
    }
  }

  private func home(_ bot: BotSummary) -> some View {
    let view = fixture?.home ?? syncService.botHomeView(bot)
    let tint = bot.look.tintColor
    let statusLabel = view.offline
      ? "\(view.label) · Offline"
      : view.kind == .cloud
        ? (view.resting ? "\(Brand.cloudName) · Resting" : Brand.cloudName)
        : view.kind == .none
          ? "No computer yet"
          : view.label
    return List {
      Section {
        HStack(spacing: 16) {
          ZStack {
            Circle()
              .fill(RadialGradient(colors: [tint.opacity(0.28), tint.opacity(0)], center: .center, startRadius: 0, endRadius: 40))
              .frame(width: 76, height: 76)
            BotAvatarView(look: bot.look, size: 60, state: .still, offline: view.offline)
          }
          VStack(alignment: .leading, spacing: 4) {
            Text(bot.name)
              .font(.system(.title3, design: .rounded).weight(.semibold))
              .foregroundStyle(ADEColor.textPrimary)
              .lineLimit(1)
            Text("\(bot.look.animal.label) · \(bot.look.animal.trait)")
              .font(.caption)
              .foregroundStyle(ADEColor.textMuted)
              .lineLimit(1)
            HStack(spacing: 5) {
              Image(systemName: view.kind == .cloud ? "cloud.fill" : "desktopcomputer")
                .font(.system(size: 10, weight: .semibold))
              Text(statusLabel)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
            }
            .foregroundStyle(view.offline ? ADEColor.warning : tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background((view.offline ? ADEColor.warning : tint).opacity(0.13), in: Capsule())
          }
          Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
        .listRowBackground(
          ZStack {
            ADEColor.surfaceBackground
            LinearGradient(
              colors: [tint.opacity(0.12), tint.opacity(0.02)],
              startPoint: .topLeading,
              endPoint: .bottomTrailing
            )
          }
        )
      }
      Section {
        row(.look, title: "Look", symbol: "paintpalette", value: bot.look.animal.label, bot: bot)
        row(.brain, title: "Brain", symbol: "cpu", value: brainValue(bot), bot: bot)
        row(.memory, title: "Memory", symbol: "bookmark", value: nil, bot: bot)
        row(.routines, title: "Routines", symbol: "arrow.triangle.2.circlepath", value: nil, bot: bot)
        row(.instructions, title: "Instructions", symbol: "text.alignleft", value: nil, bot: bot)
      }
      Section {
        row(.home, title: "Computer", symbol: view.kind == .cloud ? "cloud" : "desktopcomputer", value: view.kind == .cloud ? Brand.cloudName : view.label, bot: bot)
        row(.project, title: "Project", symbol: "folder", value: bot.project?.name ?? "None", bot: bot)
        row(.notifications, title: "Notifications", symbol: "bell", value: bot.muted ? "Muted" : "On", bot: bot)
      }
      Section {
        Button(role: .destructive) {
          pendingDelete = bot
        } label: {
          Label("Delete \(bot.name)", systemImage: "trash")
            .foregroundStyle(ADEColor.danger)
        }
      } footer: {
        Text("Its chat, memory and routines go for good.")
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .navigationTitle("Settings")
    .navigationBarTitleDisplayMode(.inline)
    .botDeleteConfirmation(bot: $pendingDelete, store: store, error: $deleteError, onDeleted: onDeleted)
  }

  private func brainValue(_ bot: BotSummary) -> String? {
    let id = bot.brain?.modelId ?? model.identity?.modelPreferences?.modelId ?? model.identity?.modelPreferences?.model
    guard let id, !id.isEmpty else { return nil }
    return workKnownModelDisplayName(id) ?? prettyWorkChatModelName(id)
  }

  private func row(_ route: BotSettingsRoute, title: String, symbol: String, value: String?, bot: BotSummary) -> some View {
    let tint = bot.look.tintColor
    return NavigationLink(value: route) {
      HStack(spacing: 12) {
        ZStack {
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(tint.opacity(0.13))
            .frame(width: 28, height: 28)
          Image(systemName: symbol)
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(tint)
        }
        Text(title)
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        Spacer(minLength: 8)
        if let value {
          Text(value)
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
        }
      }
    }
    .accessibilityIdentifier("Bot.Settings.\(title)")
  }
}

/// "Saved" for a moment after each write.
struct BotSavedBadge: View {
  @ObservedObject var model: BotPageModel
  @State private var showing = false
  @State private var tick = 0

  var body: some View {
    Text("Saved")
      .font(.footnote.weight(.medium))
      .foregroundStyle(ADEColor.textMuted)
      .opacity(showing ? 1 : 0)
      .animation(.easeOut(duration: 0.2), value: showing)
      .onChange(of: model.savedTick) { _, next in
        tick = next
        showing = true
      }
      .task(id: tick) {
        guard tick > 0 else { return }
        try? await Task.sleep(nanoseconds: 1_400_000_000)
        if !Task.isCancelled { showing = false }
      }
      .accessibilityHidden(!showing)
  }
}

/// One settings page.
struct BotSettingsPage: View {
  let route: BotSettingsRoute
  let botId: String
  @ObservedObject var model: BotPageModel
  var fixture: BotScreenFixture? = nil

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject private var store = BotsStore.shared

  private var bot: BotSummary? { fixture?.bot ?? store.bot(botId) }

  var body: some View {
    Group {
      if let bot {
        let view = fixture?.home ?? syncService.botHomeView(bot)
        switch route {
        case .look: BotLookPage(bot: bot, model: model)
        case .brain: BotBrainPage(bot: bot, home: view, model: model)
        case .memory: BotMemoryPage(bot: bot, home: view, model: model)
        case .routines: BotRoutinesPage(bot: bot, home: view, model: model)
        case .instructions: BotInstructionsPage(bot: bot, home: view, model: model)
        case .home:
          #if DEBUG
          BotMovePage(bot: bot, model: model, fixtureHomes: fixture == nil ? nil : BotsPreviewData.homeChoices)
          #else
          BotMovePage(bot: bot, model: model)
          #endif
        case .project: BotProjectPage(bot: bot, model: model)
        case .notifications: BotNotificationsPage(bot: bot, model: model)
        }
      } else {
        Text("This \(Brand.botNoun) was deleted.").foregroundStyle(ADEColor.textSecondary)
      }
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) { BotSavedBadge(model: model) }
        .sharedBackgroundVisibility(.hidden)
    }
  }
}

/// The one sentence a page shows for what lives on a home that can't answer.
@MainActor
private func botHomePartsLine(_ bot: BotSummary, home: BotHomeView) -> String? {
  if home.offline { return "These live on \(home.label). They open once that computer is back." }
  if home.kind == .none { return "Choose where \(bot.name) lives first." }
  if home.resting && home.fleetKey == nil { return "These open once its \(Brand.cloudName) computer starts, with its first message." }
  return nil
}

/// A resting cloud home's parts: one tap wakes it (a call wakes it).
private struct BotWakeLine: View {
  let bot: BotSummary
  let onAwake: () async -> Void
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @State private var waking = false
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("These live on its \(Brand.cloudName) computer, which is resting.")
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
      Button {
        Task { @MainActor in
          waking = true
          error = nil
          defer { waking = false }
          do {
            _ = try await syncPublishes.service.botsCall(bot, method: "getState")
            await onAwake()
          } catch let failure {
            error = failure.localizedDescription
          }
        }
      } label: {
        HStack(spacing: 6) {
          if waking { ProgressView().controlSize(.small) }
          Text(waking ? "Waking…" : "Wake it")
        }
      }
      .buttonStyle(ADEKitButtonStyle())
      .disabled(waking)
      if let error {
        Text(error).font(.footnote).foregroundStyle(ADEColor.danger)
      }
    }
    .padding(.vertical, 8)
  }
}

// MARK: - Look

struct BotLookPage: View {
  let bot: BotSummary
  @ObservedObject var model: BotPageModel
  @ObservedObject private var store = BotsStore.shared
  @State private var nameDraft = ""
  @State private var look: BotLook
  @State private var lookSave: Task<Void, Never>?
  @State private var error: String?

  init(bot: BotSummary, model: BotPageModel) {
    self.bot = bot
    self.model = model
    _look = State(initialValue: bot.look)
  }

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        BotLookEditor(
          look: Binding(get: { look }, set: { next in
            look = next
            saveLookSoon(next)
          }),
          name: $nameDraft,
          namePlaceholder: bot.name,
          onNameCommit: { Task { await save(name: nameDraft) } })
        if let error {
          ADESettingsNotice(message: error, tone: .crit).padding(.top, 16)
        }
        Color.clear.frame(height: 28)
      }
      .padding(.horizontal, 20)
    }
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle("Look")
    .onAppear { nameDraft = bot.name }
    .onDisappear {
      // Leaving the picker saves what is on screen now; "Saved" shows on the list behind.
      guard lookSave != nil else { return }
      lookSave?.cancel()
      lookSave = nil
      let final = look
      Task { await save(look: final) }
    }
  }

  /// One write once the person stops picking, not one per tap.
  private func saveLookSoon(_ next: BotLook) {
    lookSave?.cancel()
    lookSave = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 900_000_000)
      guard !Task.isCancelled else { return }
      lookSave = nil
      await save(look: next)
    }
  }

  /// The record with a new name or look: the registry draws them everywhere.
  @MainActor
  private func save(name: String? = nil, look newLook: BotLook? = nil) async {
    guard !model.isFixture, var record = store.bot(bot.id)?.record else { return }
    if let name {
      guard let clean = BotRegistry.normalizeName(name), clean != record.name else { return }
      record.name = clean
    }
    if let newLook {
      guard newLook != record.look else { return }
      record.look = newLook
    }
    do {
      try await store.write(BotRegistryWrite(part: .bot, botId: bot.id, value: record.json))
      error = nil
      model.noteSaved()
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}

// MARK: - Brain

struct BotBrainPage: View {
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject private var store = BotsStore.shared
  @ObservedObject private var cloudLaunches = AccountCloudLaunchStore.shared
  @State private var picking = false
  @State private var busy = false
  @State private var error: String?

  /// A DAEX Cloud home whose computer rests or is not made yet: the pick is the
  /// account's brain row alone, from DAEX Cloud's own list; the computer reads
  /// it when it starts (or wakes), so nothing is woken for it.
  private var cloudAtRest: Bool { home.kind == .cloud && !home.live }

  private var modelId: String {
    bot.brain?.modelId ?? model.identity?.modelPreferences?.modelId ?? model.identity?.modelPreferences?.model ?? ""
  }

  private var provider: String { model.identity?.modelPreferences?.provider ?? "claude" }

  /// The stored model its home won't run: one sentence, and the home's default runs meanwhile.
  private var brainNotice: String? { botBrainNotice(bot.brain) }

  var body: some View {
    List {
      if let brainNotice {
        Section {
          Label {
            Text(brainNotice)
              .font(.subheadline)
              .foregroundStyle(ADEColor.textPrimary)
              .fixedSize(horizontal: false, vertical: true)
          } icon: {
            Image(systemName: "exclamationmark.circle")
              .foregroundStyle(ADEColor.warning)
          }
        }
      }
      Section {
        Button {
          picking = true
        } label: {
          HStack(spacing: 12) {
            WorkProviderBareLogo(provider: provider, fallbackSymbol: providerIcon(provider), tint: providerTint(provider), size: 17)
              .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
              Text(modelId.isEmpty ? "Pick a model" : (workKnownModelDisplayName(modelId) ?? prettyWorkChatModelName(modelId)))
                .foregroundStyle(ADEColor.textPrimary)
              if let effort = bot.brain?.reasoningEffort ?? model.identity?.reasoningEffort, !effort.isEmpty {
                Text("Thinking: \(effort.capitalized)")
                  .font(.footnote)
                  .foregroundStyle(ADEColor.textMuted)
              }
            }
            Spacer()
            if busy { ProgressView() } else {
              Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(ADEColor.textMuted)
            }
          }
        }
        .disabled(!(home.live || cloudAtRest) || busy || model.isFixture)
      } header: {
        Text("Main model")
      } footer: {
        Text(footer)
      }
      if let error {
        Section { Text(error).foregroundStyle(ADEColor.danger) }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .navigationTitle("Brain")
    .task(id: cloudAtRest) {
      if cloudAtRest { await cloudLaunches.loadCatalogIfNeeded(using: syncService) }
    }
    .sheet(isPresented: $picking) {
      WorkModelPickerSheet(
        currentModelId: modelId,
        currentProvider: provider,
        currentReasoningEffort: bot.brain?.reasoningEffort ?? "",
        currentCodexFastMode: false,
        cursorAvailabilityMode: .chat,
        lanes: [],
        commandScope: .personal,
        // The scout's home's own catalog: the models that machine can run.
        personalMachineKey: cloudAtRest || home.fleetKey == syncService.focusedMachineKey ? nil : home.fleetKey,
        isBusy: busy,
        // The providers this scout can run on where it runs (a project's CTO in its project, the rest in the bots scope).
        modelFilter: { botProviderAllowed($0.provider) },
        // A resting or unmade DAEX Cloud computer is never asked: DAEX Cloud's own list.
        cloudCatalog: cloudAtRest ? (cloudLaunches.catalog ?? .pending) : nil,
        onSelect: { option, reasoning, runtimeProvider, _ in
          picking = false
          Task { await choose(option: option, reasoning: reasoning, provider: workNormalizedChatProvider(runtimeProvider)) }
        }
      )
      .environmentObject(syncService)
    }
  }

  private var footer: String {
    if home.offline { return "The models live on \(home.label). You can pick one once that computer is back." }
    if cloudAtRest { return "Saved to your account now. Its \(Brand.cloudName) computer starts its next turn on this, without being woken for it." }
    return "\(bot.name) uses this model on every computer it lives on."
  }

  @MainActor
  private func choose(option: WorkModelOption, reasoning: String?, provider: String) async {
    busy = true
    error = nil
    defer { busy = false }
    do {
      // The registry's brain is the scout's main model everywhere.
      try await store.write(BotRegistryWrite(
        part: .brain,
        botId: bot.id,
        value: BotBrain(modelId: option.id, reasoningEffort: reasoning).json
      ))
      // A resting or unmade cloud computer reads the row when it starts: nothing to call.
      guard home.live, let current = store.bot(bot.id) else { return }
      var patch = CtoIdentityPatch()
      patch.modelPreferences = CtoModelPreferences(provider: provider, model: option.id, reasoningEffort: reasoning, modelId: option.id)
      try await model.updateIdentity(patch, bot: current, sync: syncService)
      var args: [String: Any] = ["modelId": option.id]
      if let reasoning { args["reasoningEffort"] = reasoning }
      // The next ensure applies the saved preference when this one fails.
      _ = try? await syncService.botsCall(current, method: "chat.updateSession", args: args)
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}

// MARK: - Memory

struct BotMemoryPage: View {
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var editing: BotNotesFile?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let line = botHomePartsLine(bot, home: home) {
          Text(line).font(.subheadline).foregroundStyle(ADEColor.textSecondary).padding(.top, 16)
        } else if home.resting {
          BotWakeLine(bot: bot) { await model.loadMemory(bot, sync: syncService) }
        } else if model.memory == nil, let readError = model.errors["memory"] {
          BotReadFailedLine(what: "memory", error: readError) { await model.loadMemory(bot, sync: syncService) }
            .padding(.top, 12)
        } else {
          ForEach(BotNotesFile.allCases) { file in
            CtoSectionTitle(title: file.title) {
              Button("Edit") { editing = file }
                .font(.footnote.weight(.semibold))
                .disabled(model.memory == nil)
            }
            let text = file.text(in: model.memory)
            Text(text.isEmpty ? file.empty : text)
              .font(.subheadline)
              .foregroundStyle(text.isEmpty ? ADEColor.textMuted : ADEColor.textPrimary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(12)
              .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          if let error = model.errors["memory"] {
            ADESettingsNotice(message: error, tone: .crit).padding(.top, 12)
          }
        }
        Color.clear.frame(height: 28)
      }
      .padding(.horizontal, 20)
    }
    .navigationTitle("Memory")
    .task { await model.loadMemory(bot, sync: syncService) }
    .sheet(item: $editing) { file in
      BotNotesEditor(bot: bot, file: file, model: model)
        .environmentObject(syncService)
    }
  }
}

enum BotNotesFile: String, CaseIterable, Identifiable {
  case project, user, rules
  var id: String { rawValue }
  var title: String {
    switch self {
    case .project: return "Notes"
    case .user: return "About you"
    case .rules: return "Rules"
    }
  }
  var empty: String {
    switch self {
    case .project: return "No notes yet"
    case .user: return "Nothing about you yet"
    case .rules: return "No rules yet"
    }
  }
  func text(in memory: CtoMemory?) -> String {
    switch self {
    case .project: return memory?.memory ?? ""
    case .user: return memory?.userNotes ?? ""
    case .rules: return memory?.rules ?? ""
    }
  }
  func hash(in memory: CtoMemory?) -> String? {
    switch self {
    case .project: return memory?.memoryHash
    case .user: return memory?.userNotesHash
    case .rules: return memory?.rulesHash
    }
  }
}

private struct BotNotesEditor: View {
  let bot: BotSummary
  let file: BotNotesFile
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @Environment(\.dismiss) private var dismiss
  @State private var draft = ""
  @State private var saving = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 8) {
        TextEditor(text: $draft)
          .font(.body)
          .scrollContentBackground(.hidden)
          .padding(8)
          .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        if let error {
          Text(error).font(.footnote).foregroundStyle(ADEColor.danger)
        }
      }
      .padding(16)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle(file.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .topBarTrailing) {
          if saving { ProgressView() } else {
            Button("Save") { Task { await save() } }.fontWeight(.semibold)
          }
        }
      }
      .onAppear { draft = file.text(in: model.memory) }
    }
  }

  @MainActor
  private func save() async {
    saving = true
    error = nil
    defer { saving = false }
    do {
      // The hash refuses the write when the file changed since it was read.
      try await model.updateNotes(scope: file.rawValue, text: draft, baseHash: file.hash(in: model.memory), bot: bot, sync: syncPublishes.service)
      dismiss()
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}

// MARK: - Routines

struct BotRoutinesPage: View {
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var error: String?

  var body: some View {
    List {
      if let line = botHomePartsLine(bot, home: home) {
        Section { Text(line).foregroundStyle(ADEColor.textSecondary) }
      } else if home.resting {
        Section { BotWakeLine(bot: bot) { await model.loadRoutines(bot, sync: syncService) } }
      } else if model.routines.isEmpty, let readError = model.errors["routines"] {
        Section {
          BotReadFailedLine(what: "routines", error: readError) { await model.loadRoutines(bot, sync: syncService) }
        }
      } else if model.routines.isEmpty {
        Section {
          Text(model.loading.contains("routines") ? "Loading…" : "No routines yet. Ask \(bot.name) in its chat to do something on a schedule.")
            .foregroundStyle(ADEColor.textSecondary)
        }
      } else {
        Section {
          ForEach(model.routines) { item in
            Toggle(isOn: Binding(
              get: { item.status != "paused" },
              set: { on in Task { await setPaused(item, paused: !on) } }
            )) {
              VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                  .foregroundStyle(ADEColor.textPrimary)
                  .lineLimit(2)
                if let next = item.nextRunAt {
                  Text("Next \(relativeTimestamp(next))")
                    .font(.footnote)
                    .foregroundStyle(ADEColor.textMuted)
                }
              }
            }
          }
        } footer: {
          Text("New routines are made by asking \(bot.name) in its chat.")
        }
      }
      if let error {
        Section { Text(error).foregroundStyle(ADEColor.danger) }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .navigationTitle("Routines")
    .task { await model.loadRoutines(bot, sync: syncService) }
  }

  @MainActor
  private func setPaused(_ item: AgentChatScheduledWorkItem, paused: Bool) async {
    do {
      try await model.setRoutinePaused(item, paused: paused, bot: bot, sync: syncService)
      error = nil
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}

// MARK: - Instructions

struct BotInstructionsPage: View {
  let bot: BotSummary
  let home: BotHomeView
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var draft = ""
  @State private var hydrated = false
  @State private var dirty = false
  @State private var error: String?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let line = botHomePartsLine(bot, home: home) {
          Text(line).font(.subheadline).foregroundStyle(ADEColor.textSecondary).padding(.top, 16)
        } else if home.resting {
          BotWakeLine(bot: bot) { await hydrate(force: true) }
        } else {
          CtoSectionTitle(title: "Standing instructions") {
            Text("Read on every turn")
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          }
          ZStack(alignment: .topLeading) {
            if draft.isEmpty {
              Text("Post a summary in the chat every Friday.")
                .font(.body)
                .foregroundStyle(ADEColor.textMuted.opacity(0.7))
                .padding(.horizontal, 13)
                .padding(.vertical, 16)
                .allowsHitTesting(false)
            }
            TextEditor(text: $draft)
              .font(.body)
              .scrollContentBackground(.hidden)
              .padding(8)
              .frame(minHeight: 260)
              .accessibilityLabel("Standing instructions")
          }
          .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
          .disabled(model.identity == nil)
          if let error {
            ADESettingsNotice(message: error, tone: .crit).padding(.top, 12)
          }
        }
        Color.clear.frame(height: 32)
      }
      .padding(.horizontal, 20)
    }
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle("Instructions")
    .task { await hydrate(force: false) }
    .onChange(of: draft) { _, next in
      if hydrated, next != (model.identity?.systemPromptExtension ?? "") { dirty = true }
    }
    .task(id: draft) {
      guard dirty else { return }
      try? await Task.sleep(nanoseconds: 1_200_000_000)
      guard !Task.isCancelled else { return }
      await save()
    }
    .onDisappear {
      guard dirty else { return }
      Task { await save() }
    }
  }

  @MainActor
  private func hydrate(force: Bool) async {
    if model.identity == nil || force { await model.loadIdentity(bot, sync: syncService) }
    guard !hydrated || force, let identity = model.identity else { return }
    draft = identity.systemPromptExtension ?? ""
    hydrated = true
  }

  @MainActor
  private func save() async {
    guard dirty else { return }
    dirty = false
    var patch = CtoIdentityPatch()
    patch.systemPromptExtension = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      try await model.updateIdentity(patch, bot: bot, sync: syncService)
      error = nil
    } catch let failure {
      dirty = true
      error = failure.localizedDescription
    }
  }
}

// MARK: - Project

// MARK: - Computer (Move)

/// Moves a scout to another home, as the desktop's Computer tab does: the
/// registry's `home` row (account data; the old home refuses its turns from
/// then on), then the new home takes notes, routines and recent chat from the
/// account copy (`adoptAccountCopy`). A computer that hasn't caught up is
/// asked a few times; a DAEX Cloud home takes the copy when it starts.
struct BotMovePage: View {
  let bot: BotSummary
  @ObservedObject var model: BotPageModel
  /// Preview screens: fixed choices; nil reads this phone's state.
  var fixtureHomes: [BotHomeChoice]? = nil
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = BotsStore.shared
  @EnvironmentObject private var machineFleet: MachineFleet
  @Environment(\.dismiss) private var dismiss
  @State private var pickedId: String?
  @State private var busy = false
  @State private var error: String?
  @State private var note: String?

  private var choices: [BotHomeChoice] {
    fixtureHomes ?? syncPublishes.service.botHomeChoices(fleet: machineFleet).filter { $0.live || $0.isCloud }
  }

  /// Where it lives now, by the computer's identity (or DAEX Cloud).
  private func isCurrent(_ choice: BotHomeChoice) -> Bool {
    switch bot.home {
    case .machine(let deviceId, _, _, _):
      return !choice.isCloud && choice.deviceId?.lowercased() == deviceId.lowercased()
    case .cloud: return choice.isCloud
    case nil: return false
    }
  }

  private var currentId: String? { choices.first(where: isCurrent)?.id }

  private var picked: BotHomeChoice? {
    choices.first { $0.id == pickedId && !isCurrent($0) && $0.refusal == nil }
  }

  private var currentName: String {
    choices.first(where: isCurrent)?.name ?? (bot.home?.isCloud == true ? Brand.cloudName : "Current")
  }

  var body: some View {
    let tint = bot.look.tintColor
    return List {
      Section {
        HStack(spacing: 14) {
          ZStack {
            Circle()
              .fill(RadialGradient(colors: [tint.opacity(0.26), tint.opacity(0)], center: .center, startRadius: 0, endRadius: 34))
              .frame(width: 64, height: 64)
            BotAvatarView(look: bot.look, size: 52, state: busy ? .thinking : .still)
          }
          VStack(alignment: .leading, spacing: 6) {
            Text(bot.name)
              .font(.system(.headline, design: .rounded))
              .foregroundStyle(ADEColor.textPrimary)
              .lineLimit(1)
            HStack(spacing: 6) {
              Text(currentName)
                .font(.caption.weight(.medium))
                .foregroundStyle(ADEColor.textSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(ADEKit.track, in: Capsule())
                .lineLimit(1)
              Image(systemName: "arrow.right")
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(ADEColor.textMuted)
              Text(picked?.name ?? "Choose")
                .font(.caption.weight(picked == nil ? .regular : .semibold))
                .foregroundStyle(picked == nil ? ADEColor.textMuted : tint)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(
                  picked == nil ? Color.clear : tint.opacity(0.14),
                  in: Capsule()
                )
                .overlay(
                  Capsule().strokeBorder(
                    picked == nil ? ADEKit.rule : tint.opacity(0.35),
                    style: picked == nil ? StrokeStyle(lineWidth: 1, dash: [3, 2]) : StrokeStyle(lineWidth: 1)
                  )
                )
                .lineLimit(1)
            }
          }
          Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
        .listRowBackground(
          ZStack {
            ADEColor.surfaceBackground
            LinearGradient(
              colors: [tint.opacity(0.12), tint.opacity(0.02)],
              startPoint: .topLeading,
              endPoint: .bottomTrailing
            )
          }
        )
      }
      if bot.status?.working == true {
        Section {
          Label {
            Text("\(bot.name) is working now. Moving stops its current turn and carries its saved history over.")
              .font(.footnote)
              .foregroundStyle(ADEColor.warning)
          } icon: {
            Image(systemName: "exclamationmark.triangle.fill")
              .foregroundStyle(ADEColor.warning)
          }
        }
      }
      Section {
        ForEach(choices) { choice in choiceRow(choice) }
      } header: {
        Text("Where it lives")
      } footer: {
        Text(note ?? "Full conversation, notes, rules and routines move with it. Running child chats stay on the old computer.")
      }
      if let error {
        Section { Text(error).foregroundStyle(ADEColor.danger) }
      }
      if note == nil {
        Section {
          Button {
            Task { await move() }
          } label: {
            HStack(spacing: 8) {
              if busy { ProgressView().controlSize(.small).tint(.white) }
              Text(busy ? "Moving…" : picked.map { "Move to \($0.name)" } ?? "Pick a destination")
                .font(.headline)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 4)
            .foregroundStyle(picked == nil ? ADEColor.textMuted : Color.white)
          }
          .listRowBackground(picked == nil ? ADEColor.surfaceBackground : tint)
          .disabled(picked == nil || busy)
        }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .navigationTitle("Move \(bot.name)")
  }

  private func choiceRow(_ choice: BotHomeChoice) -> some View {
    let current = isCurrent(choice)
    let selected = choice.id == (pickedId ?? currentId)
    let tint = bot.look.tintColor
    return Button {
      pickedId = choice.id
      ADEHaptics.light()
    } label: {
      HStack(spacing: 12) {
        ZStack {
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(selected ? tint.opacity(0.15) : ADEKit.track.opacity(0.7))
            .frame(width: 28, height: 28)
          Image(systemName: choice.symbol)
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(selected ? tint : ADEColor.textSecondary)
        }
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(choice.name).foregroundStyle(ADEColor.textPrimary).lineLimit(1)
            if current {
              Text("Current")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(ADEColor.textSecondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(ADEKit.track, in: Capsule())
            } else if choice.isCloud {
              Text("Always on")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(selected ? tint : ADEColor.textSecondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background((selected ? tint.opacity(0.14) : ADEKit.track), in: Capsule())
            }
          }
          if let refusal = choice.refusal {
            Text(refusal).font(.footnote).foregroundStyle(ADEColor.textMuted)
          }
        }
        Spacer(minLength: 8)
        Image(systemName: selected ? "largecircle.fill.circle" : "circle")
          .foregroundStyle(selected ? tint : ADEColor.textMuted)
      }
      .contentShape(Rectangle())
      .opacity(choice.refusal != nil ? 0.55 : 1)
    }
    .buttonStyle(.plain)
    .disabled(current || choice.refusal != nil || busy)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @MainActor
  private func move() async {
    guard let picked, !busy, !model.isFixture else { return }
    busy = true
    error = nil
    defer { busy = false }
    let next = picked.home()
    let previousHome = bot.home
    let fromHome: [String: Any]? = previousHome.map { prior in
      var dict: [String: Any] = [:]
      switch prior {
      case .machine(let deviceId, _, _, _):
        dict["deviceId"] = deviceId
      case .cloud(let instanceId, let deviceId, let machineKey, _, _):
        if let deviceId { dict["deviceId"] = deviceId }
        if let machineKey { dict["machineKey"] = machineKey }
        if let instanceId { dict["cloudInstanceId"] = instanceId }
      }
      if let sessionId = bot.status?.sessionId { dict["sessionId"] = sessionId }
      return dict
    }
    // Best-effort flush of any debounced notes/turns on an online non-resting old home.
    if let previousHome, !previousHome.isCloud {
      _ = try? await syncPublishes.service.botsCall(bot, method: "flushAccountCopy")
    }
    do {
      try await store.write(BotRegistryWrite(part: .home, botId: bot.id, value: next.json))
    } catch let failure {
      error = failure.localizedDescription
      return
    }
    model.savedTick += 1
    if next.isCloud {
      dismiss()
      return
    }
    // The new home may not have the row yet: ask it a few times.
    var moved = bot
    moved.home = next
    var adoptArgs: [String: Any] = ["home": next.json]
    if let fromHome, !fromHome.isEmpty { adoptArgs["fromHome"] = fromHome }
    for attempt in 0..<3 {
      do {
        _ = try await syncPublishes.service.botsCall(moved, method: "adoptAccountCopy", args: adoptArgs)
        dismiss()
        return
      } catch {
        if attempt < 2 { try? await Task.sleep(nanoseconds: UInt64(1_500_000_000 * (attempt + 1))) }
      }
    }
    note = "\(bot.name) lives on \(picked.name) now. Its notes and conversation come along once that computer catches up."
  }
}

struct BotProjectPage: View {
  let bot: BotSummary
  @ObservedObject var model: BotPageModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = BotsStore.shared
  @State private var error: String?

  private var choices: [BotProjectChoice] {
    var list = syncPublishes.service.botProjectChoices
    // The saved project stays listed even when no machine here has it.
    if let note = bot.project, let key = BotRegistry.accountRepoScopeKey(note.origin), !list.contains(where: { $0.id == key }) {
      list.insert(BotProjectChoice(id: key, name: note.name, origin: note.origin), at: 0)
    }
    return list
  }

  private var selectedId: String? { BotRegistry.accountRepoScopeKey(bot.project?.origin) }
  private var isCto: Bool { bot.record.kind == .cto }
  private var isMain: Bool {
    selectedId.map { BotRegistry.mainScout(ofProject: $0, in: store.registry).scout?.id == bot.id } ?? false
  }

  var body: some View {
    List {
      Section {
        projectRow(id: nil, name: "None")
        ForEach(choices) { choice in projectRow(id: choice.id, name: choice.name) }
      } footer: {
        Text(isCto
          ? "A CTO stays with its project. It can still work anywhere you ask."
          : "\(bot.name) starts lanes in this project unless you say otherwise.")
      }
      if let project = bot.project, selectedId != nil {
        Section {
          Toggle("Main \(Brand.botNoun)", isOn: Binding(get: { isMain }, set: { next in Task { await setMain(next) } }))
        } footer: {
          Text("Shows next to Chat and CLI in \(project.name) on your computers.")
        }
      }
      if let error {
        Section { Text(error).foregroundStyle(ADEColor.danger) }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .navigationTitle("Project")
  }

  private func projectRow(id: String?, name: String) -> some View {
    let selected = id == selectedId && (id != nil || bot.project == nil)
    return Button {
      Task { await choose(id: id) }
    } label: {
      HStack {
        Text(name).foregroundStyle(ADEColor.textPrimary)
        Spacer()
        if selected {
          Image(systemName: "checkmark").foregroundStyle(ADEColor.accent)
        }
      }
    }
    .disabled(isCto)
    .opacity(isCto && !selected ? 0.5 : 1)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @MainActor
  private func setMain(_ main: Bool) async {
    guard !model.isFixture else { return }
    do {
      for write in BotRegistry.mainScoutWrites(bot, main: main, in: store.registry) { try await store.write(write) }
      error = nil
      model.noteSaved()
    } catch let failure {
      error = failure.localizedDescription
    }
  }

  @MainActor
  private func choose(id: String?) async {
    guard !model.isFixture else { return }
    let value: Any
    if let id, let choice = choices.first(where: { $0.id == id }) {
      value = BotProjectNote(origin: choice.origin, name: choice.name, localDeviceId: nil).json
    } else {
      value = NSNull()
    }
    do {
      try await store.write(BotRegistryWrite(part: .project, botId: bot.id, value: value))
      error = nil
      model.noteSaved()
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}

// MARK: - Notifications

struct BotNotificationsPage: View {
  let bot: BotSummary
  @ObservedObject var model: BotPageModel
  @ObservedObject private var store = BotsStore.shared
  @State private var error: String?

  var body: some View {
    List {
      Section {
        Toggle("Mute", isOn: Binding(get: { bot.muted }, set: { muted in Task { await setMuted(muted) } }))
      } footer: {
        Text("Muted: no sound, no notification and no unread mark. \"Needs you\" still shows.")
      }
      if let error {
        Section { Text(error).foregroundStyle(ADEColor.danger) }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .navigationTitle("Notifications")
  }

  @MainActor
  private func setMuted(_ muted: Bool) async {
    guard !model.isFixture else { return }
    do {
      try await store.write(BotRegistryWrite(part: .mute, botId: bot.id, value: muted))
      error = nil
      model.noteSaved()
    } catch let failure {
      error = failure.localizedDescription
    }
  }
}
