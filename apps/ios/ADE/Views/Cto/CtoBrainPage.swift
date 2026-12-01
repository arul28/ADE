import SwiftUI

// MARK: - Brain

struct CtoBrainPage: View {
  @ObservedObject var store: CtoStore
  @ObservedObject var live: CtoLiveModel
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared

  @State private var pickingMain = false
  @State private var editingChain = false
  @State private var modelBusy = false
  @State private var refreshState: String? = nil
  @State private var refreshing = false
  @State private var showingHomeChooser = false
  @State private var accounts: [ProviderAccount] = []
  @State private var accountBusy = false

  private var accent: Color { live.look.ctoAccent }

  /// Claude or Codex: the providers with more than one login per machine.
  private var accountProvider: ProviderAccountProvider? { ProviderAccountProvider(rawValue: currentProvider) }
  /// The accounts that can run the CTO. The row shows only with two or more.
  private var usableAccounts: [ProviderAccount] { accounts.filter(\.canTakeChats) }
  private var currentAccountId: String? {
    store.ctoSession?.instanceId
      ?? store.identity?.modelPreferences?.instanceId
      ?? usableAccounts.first(where: \.isDefault)?.id
  }

  private var currentModelId: String {
    store.ctoSession?.modelId ?? store.ctoSession?.model
      ?? store.identity?.modelPreferences?.modelId ?? store.identity?.modelPreferences?.model ?? ""
  }

  private var currentProvider: String {
    store.ctoSession?.provider ?? store.identity?.modelPreferences?.provider ?? "claude"
  }

  var body: some View {
    List {
      Section {
        Button { if !store.isFixture { pickingMain = true } } label: {
          modelRow(provider: currentProvider, modelId: currentModelId, placeholder: "Pick a model", trailing: modelBusy ? AnyView(ProgressView().controlSize(.small)) : AnyView(chevron))
        }
        .buttonStyle(.plain)
        .disabled(modelBusy)
        .accessibilityLabel("Main model, \(currentModelId.isEmpty ? "none" : ctoChainModelName(currentModelId))")
        if usableAccounts.count >= 2 {
          accountRow
        }
      } header: {
        Text("Main model")
      } footer: {
        Text("Claude, Codex, Cursor, OpenCode or Copilot")
          .lineLimit(1)
      }

      fallbackChainSection

      if store.canRefreshContext {
        Section {
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text("Refresh context").foregroundStyle(ADEColor.textPrimary)
              Text(refreshState ?? "Keeps notes and recent messages")
                .font(.footnote)
                .foregroundStyle(ADEColor.textMuted)
                .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button(refreshing ? "Refreshing…" : "Refresh") {
              Task {
                refreshing = true
                refreshState = await store.refreshContext()
                refreshing = false
              }
            }
            .buttonStyle(.bordered)
            .disabled(refreshing)
          }
        }
      }

      Section {
        homeMachineRow
      } header: {
        Text("Home machine")
      } footer: {
        if !store.isFixture, syncPublishes.service.activeProjectGitOriginUrl == nil {
          Text(ctoHomeNeedsGitOriginMessage)
        }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .ctoSettingsPage(title: "Brain", store: store)
    .task(id: currentProvider) { await loadAccounts() }
    // Read again when the home changes, or comes online, or learns the calls.
    .task(id: "\(store.fallbackChainAvailability)|\(store.ctoSession?.sessionId ?? "")") { await store.loadFallbackChain() }
    .sheet(isPresented: $pickingMain) {
      WorkModelPickerSheet(
        currentModelId: currentModelId,
        currentProvider: currentProvider,
        currentReasoningEffort: store.ctoSession?.reasoningEffort ?? "",
        currentCodexFastMode: store.ctoSession?.effectiveFastMode ?? false,
        lanes: [],
        commandScope: .project,
        isBusy: modelBusy,
        modelFilter: { providerSupportsLiveRedirect($0.provider) },
        onSelect: { option, reasoning, _, fastMode in
          Task { @MainActor in await setMain(option, reasoning: reasoning, fastMode: fastMode) }
        }
      )
      .environmentObject(syncPublishes.service)
    }
    .sheet(isPresented: $editingChain) {
      if let view = store.fallbackChainView {
        CtoFallbackChainEditor(
          view: view,
          accent: accent,
          isFixture: store.isFixture,
          onSave: { draft in await store.saveFallbackChain(draft) }
        )
        .environmentObject(syncPublishes.service)
      }
    }
  }

  // MARK: Fallback chain

  @ViewBuilder
  private var fallbackChainSection: some View {
    Section {
      switch store.fallbackChainAvailability {
      case .needsUpdate:
        ctoChainNoteRow(SyncService.fallbackChainNeedsUpdateMessage, systemImage: "arrow.down.circle")
      case .offline:
        ctoChainNoteRow("Connect the CTO's home machine to see its fallback chain.", systemImage: "wifi.slash")
      case .available:
        if let view = store.fallbackChainView {
          if !view.supported {
            ctoChainNoteRow(view.unsupportedReason ?? "This chat can't use a fallback chain.", systemImage: "nosign")
          } else {
            CtoFallbackChainStatus(view: view, accent: accent)
            ForEach(Array((view.fallbackChain?.steps ?? []).enumerated()), id: \.offset) { index, step in
              CtoFallbackStepSummaryRow(step: step, index: index, isActive: view.activeStepIndex == index, accent: accent)
            }
            Button { editingChain = true } label: {
              Label(view.fallbackChain == nil ? "Add a backup" : "Edit the chain", systemImage: view.fallbackChain == nil ? "plus" : "slider.horizontal.3")
                .foregroundStyle(accent)
                .frame(minHeight: 44, alignment: .leading)
            }
          }
        } else if let error = store.fallbackChainError {
          HStack(spacing: 12) {
            Text(error)
              .font(.subheadline)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Button("Retry") { Task { await store.loadFallbackChain() } }
              .buttonStyle(.bordered)
              .frame(minHeight: 44)
          }
        } else {
          HStack {
            Spacer()
            ProgressView().accessibilityLabel("Loading the fallback chain")
            Spacer()
          }
          .frame(minHeight: 44)
        }
      }
    } header: {
      Text("Fallback chain")
    } footer: {
      if let chain = store.fallbackChainView?.fallbackChain, store.fallbackChainAvailability == .available {
        Text(ctoChainEndSummary(chain))
      } else if store.fallbackChainAvailability == .available, store.fallbackChainView?.supported == true {
        Text("Backups the CTO moves to, in order, when its model stops at a limit.")
      }
    }
  }

  private var chevron: some View {
    Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(ADEColor.textMuted)
  }

  private func modelRow(provider: String, modelId: String, placeholder: String, trailing: AnyView) -> some View {
    HStack(spacing: 12) {
      WorkProviderLogo(provider: provider, size: 30)
      Text(modelId.isEmpty ? placeholder : ctoChainModelName(modelId))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
      Spacer(minLength: 8)
      trailing
    }
    .frame(minHeight: 44)
    .contentShape(Rectangle())
  }

  /// Which account runs the main model. Same conversation on every account:
  /// the host moves the thread, it does not start a new one.
  private var accountRow: some View {
    let current = usableAccounts.first { $0.id == currentAccountId }
    return ADEMenu {
      ForEach(usableAccounts) { account in
        Button {
          Task { await setAccount(account) }
        } label: {
          if account.id == currentAccountId {
            Label(account.displayName, systemImage: "checkmark")
          } else {
            Text(account.displayName)
          }
        }
      }
    } label: {
      HStack(spacing: 12) {
        Image(systemName: "person.crop.circle")
          .font(.system(size: 18))
          .foregroundStyle(ADEColor.textMuted)
          .frame(width: 30)
        Text("Account").foregroundStyle(ADEColor.textPrimary)
        Spacer(minLength: 8)
        if accountBusy {
          ProgressView().controlSize(.small)
        } else {
          Text(current?.displayName ?? "Default")
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .truncationMode(.middle)
          Image(systemName: "chevron.up.chevron.down")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .disabled(accountBusy || modelBusy)
    .accessibilityLabel("Account, \(current?.displayName ?? "default")")
  }

  @MainActor
  private func loadAccounts() async {
    guard let provider = accountProvider else { accounts = []; return }
    accounts = await ctoChainLoadAccounts(provider, isFixture: store.isFixture)
  }

  @MainActor
  private func setAccount(_ account: ProviderAccount) async {
    guard account.id != currentAccountId, var preferences = store.identity?.modelPreferences else { return }
    accountBusy = true
    defer { accountBusy = false }
    preferences.instanceId = account.id
    var patch = CtoIdentityPatch()
    patch.modelPreferences = preferences
    guard await store.updateIdentity(patch) else { return }
    if !store.isFixture, let sync = SyncService.shared {
      // The host moves the thread on ensure, or when the next turn starts if one is running.
      if let session = try? await sync.ensureCtoSession() { store.ctoSession = session }
      await store.reloadIdentity()
    }
    ADEHaptics.light()
  }

  @MainActor
  private func setMain(_ option: WorkModelOption, reasoning: String?, fastMode: Bool) async {
    guard let sync = store.isFixture ? nil : SyncService.shared else { return }
    modelBusy = true
    defer { modelBusy = false }
    do {
      let session: AgentChatSessionSummary
      if let existing = store.ctoSession { session = existing } else { session = try await sync.ensureCtoSession() }
      let nextReasoning = reasoning ?? ""
      _ = try await sync.updateChatSession(
        sessionId: session.sessionId,
        modelId: option.id,
        reasoningEffort: nextReasoning == (session.reasoningEffort ?? "") ? nil : nextReasoning,
        codexFastMode: fastMode == session.effectiveFastMode ? nil : fastMode
      )
      store.ctoSession = try await sync.ensureCtoSession()
      await store.reloadIdentity()
      // A model change can drop a step that names the new model; read the chain again.
      await store.loadFallbackChain()
      store.savedTick += 1
      ADEHaptics.light()
    } catch {
      store.errorText = ctoShortError(error, fallback: "Couldn't switch the model")
      ADEHaptics.error()
    }
  }

  @ViewBuilder
  private var homeMachineRow: some View {
    if store.isFixture {
      HStack(spacing: 12) {
        Image(systemName: "desktopcomputer").foregroundStyle(ADEColor.textSecondary).frame(width: 30)
        Text("This Mac").foregroundStyle(ADEColor.textPrimary)
        Spacer()
      }
    } else {
      let sync = syncPublishes.service
      let canChoose = sync.supportsRemoteAction("cto.setHomeMachine")
      Button { showingHomeChooser = true } label: {
        HStack(spacing: 12) {
          Image(systemName: sync.ctoHomeIsCloudComputer ? "cloud" : "desktopcomputer")
            .foregroundStyle(ADEColor.textSecondary)
            .frame(width: 30)
          VStack(alignment: .leading, spacing: 2) {
            Text(ctoHomeRowName(sync))
              .foregroundStyle(ADEColor.textPrimary)
              .lineLimit(1)
            if sync.ctoHomeIsCloudComputer {
              Text(Brand.cloudName)
                .font(.footnote)
                .foregroundStyle(ADEColor.textMuted)
                .lineLimit(1)
            }
          }
          Spacer(minLength: 8)
          if canChoose {
            Image(systemName: "chevron.up.chevron.down")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(ADEColor.textMuted)
          }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!canChoose)
      .accessibilityLabel("Home machine, \(ctoHomeRowName(sync))")
      .sheet(isPresented: $showingHomeChooser) {
        CtoHomeChooserSheet(
          look: live.look,
          name: live.name,
          currentName: sync.ctoHomeNeedsChoice ? nil : ctoHomeRowName(sync),
          blockedReason: sync.activeProjectGitOriginUrl == nil ? ctoHomeNeedsGitOriginMessage : nil,
          onChoose: { option in
            let note = try await ctoChooseHome(option, sync: sync)
            await store.reloadIdentity()
            store.savedTick += 1
            return note
          }
        )
      }
    }
  }
}

// MARK: - Chain helpers

/// A model's name as the catalog has it, else a readable form of its id.
func ctoChainModelName(_ modelId: String) -> String {
  if let title = WorkModelMentionDirectory.shared.entry(for: modelId)?.title, !title.isEmpty { return title }
  return prettyWorkChatModelName(modelId)
}

/// "At the end: wait for the reset · goes back when it resets".
func ctoChainEndSummary(_ chain: AgentChatFallbackChain) -> String {
  var parts = [chain.end == "stop" ? "At the end it stops and waits for you" : "At the end it waits for the limit to reset"]
  if chain.returnWhenReset { parts.append("it goes back to its own model once that resets") }
  let extra = chain.triggers.filter { $0 != .usageLimit }
  if !extra.isEmpty {
    parts.append("also moves on for: " + extra.map { $0.title.lowercased() }.joined(separator: ", "))
  }
  return parts.joined(separator: "; ") + "."
}

/// The named account a step runs on, as people read it.
func ctoChainAccountName(_ rule: AgentChatFallbackAccountRule?, label: String?, accounts: [ProviderAccount]) -> String? {
  switch rule {
  case nil: return nil
  case .mostRoom: return "Most room left"
  case let .account(instanceId):
    if let account = accounts.first(where: { $0.id == instanceId }) { return account.displayName }
    if let label = nonEmptyTrimmed(label) { return label }
    if instanceId.hasPrefix("missing:") {
      let email = String(instanceId.dropFirst("missing:".count))
      return email.isEmpty ? "An account not on this computer" : "\(email) (not on this computer)"
    }
    return "A named account"
  }
}

/// The CTO home's logins of one provider (preview data in a fixture).
@MainActor
func ctoChainLoadAccounts(_ provider: ProviderAccountProvider, isFixture: Bool) async -> [ProviderAccount] {
  #if DEBUG
  if isFixture { return ProviderAccountsPreviewData.accounts.filter { $0.provider == provider.rawValue } }
  #endif
  // The home's accounts, not the focused machine's: the chain runs on the home.
  guard let host = SyncService.shared?.ctoProviderAccountsHost(), host.supportsProviderAccounts else { return [] }
  return (try? await ProviderAccountsClient(host: host).list(provider)) ?? []
}

private func ctoChainDate(_ value: String?) -> Date? {
  guard let value else { return nil }
  let fractional = ISO8601DateFormatter()
  fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
}

@ViewBuilder
private func ctoChainNoteRow(_ text: String, systemImage: String) -> some View {
  HStack(alignment: .firstTextBaseline, spacing: 12) {
    Image(systemName: systemImage)
      .foregroundStyle(ADEColor.textMuted)
      .frame(width: 30)
      .accessibilityHidden(true)
    Text(text)
      .font(.subheadline)
      .foregroundStyle(ADEColor.textSecondary)
      .fixedSize(horizontal: false, vertical: true)
  }
  .frame(minHeight: 44)
  .accessibilityElement(children: .combine)
}

/// "On backup 1" while the chain has moved the CTO, or the live limit on its own model.
struct CtoFallbackChainStatus: View {
  let view: AgentChatFallbackChainView
  let accent: Color

  var body: some View {
    if let index = view.activeStepIndex, let step = view.fallbackChain?.steps[index] {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        Image(systemName: "arrow.uturn.down.circle.fill")
          .foregroundStyle(accent)
          .frame(width: 30)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text("On backup \(index + 1): \(ctoChainModelName(step.modelId))")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
          if let detail {
            Text(detail)
              .font(.footnote)
              .foregroundStyle(ADEColor.textSecondary)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      .frame(minHeight: 44)
      .accessibilityElement(children: .combine)
    } else if view.limitedNow {
      ctoChainNoteRow("Its own model is at a usage limit now.", systemImage: "hourglass")
    }
  }

  private var detail: String? {
    var parts: [String] = []
    if let origin = view.fallbackChainState?.origin {
      let name = origin.label ?? origin.modelId.map(ctoChainModelName) ?? origin.model
      if let name { parts.append("Moved from \(name)") }
    }
    if view.fallbackChain?.returnWhenReset == true, let back = ctoChainDate(view.fallbackChainState?.returnAt) {
      parts.append("goes back \(back.formatted(.relative(presentation: .named)))")
    }
    return parts.isEmpty ? nil : parts.joined(separator: "; ")
  }
}

/// One step on the Brain page (read-only).
struct CtoFallbackStepSummaryRow: View {
  let step: AgentChatFallbackStep
  let index: Int
  let isActive: Bool
  let accent: Color

  var body: some View {
    HStack(spacing: 12) {
      WorkProviderLogo(provider: step.provider, size: 30)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(ctoChainModelName(step.modelId))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        if let detail = ctoChainStepDetail(step, accounts: []) {
          Text(detail)
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .truncationMode(.middle)
        }
      }
      Spacer(minLength: 8)
      if isActive {
        Text("Now")
          .font(.caption.weight(.semibold))
          .foregroundStyle(accent)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(accent.opacity(0.14), in: Capsule())
      } else {
        Text("\(index + 1)")
          .font(.footnote.monospacedDigit())
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .frame(minHeight: 44)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("Backup \(index + 1), \(ctoChainModelName(step.modelId))\(ctoChainStepDetail(step, accounts: []).map { ", \($0)" } ?? "")\(isActive ? ", in use now" : "")")
  }
}

/// "High · work@example.com": a step's effort and account rule.
func ctoChainStepDetail(_ step: AgentChatFallbackStep, accounts: [ProviderAccount]) -> String? {
  var parts: [String] = []
  if let effort = step.reasoningEffort { parts.append(workReasoningEffortDisplayName(effort)) }
  if let account = ctoChainAccountName(step.account, label: step.accountLabel, accounts: accounts) { parts.append(account) }
  return parts.isEmpty ? nil : parts.joined(separator: " · ")
}

// MARK: - Editor

/// Edits the CTO chat's fallback chain: the backups in order, each one's effort
/// and (Claude, Codex) account, what happens at the end, the return, and what
/// moves it on. Saved through `chat.setFallbackChain` on the CTO's home.
struct CtoFallbackChainEditor: View {
  let view: AgentChatFallbackChainView
  let accent: Color
  let isFixture: Bool
  /// Answers the host's sentence when it refuses, else nil.
  let onSave: (AgentChatFallbackChain?) async -> String?

  private struct DraftStep: Identifiable, Equatable {
    let id = UUID()
    var step: AgentChatFallbackStep
  }

  @Environment(\.dismiss) private var dismiss
  @State private var rows: [DraftStep]
  @State private var end: String
  @State private var returnWhenReset: Bool
  @State private var triggers: Set<AgentChatFallbackTrigger>
  @State private var saving = false
  @State private var errorText: String?
  @State private var adding = false
  @State private var accounts: [String: [ProviderAccount]] = [:]

  init(view: AgentChatFallbackChainView, accent: Color, isFixture: Bool, onSave: @escaping (AgentChatFallbackChain?) async -> String?) {
    self.view = view
    self.accent = accent
    self.isFixture = isFixture
    self.onSave = onSave
    let chain = view.fallbackChain
    _rows = State(initialValue: (chain?.steps ?? []).map { DraftStep(step: $0) })
    _end = State(initialValue: chain?.end ?? "wait")
    _returnWhenReset = State(initialValue: chain?.returnWhenReset ?? false)
    _triggers = State(initialValue: Set(chain?.triggers ?? [.usageLimit]))
  }

  private var allowedProviders: [String] {
    (view.allowedStepProviders?.isEmpty == false ? view.allowedStepProviders! : ctoLiveRedirectProviders).map(providerFamilyKey)
  }

  private var draft: AgentChatFallbackChain {
    AgentChatFallbackChain(
      steps: rows.map(\.step),
      end: end,
      returnWhenReset: returnWhenReset,
      updatedAt: view.fallbackChain?.updatedAt,
      triggers: AgentChatFallbackTrigger.allCases.filter { triggers.contains($0) }
    )
  }

  private var changed: Bool {
    let next = draft
    guard let original = view.fallbackChain else { return !next.steps.isEmpty }
    return original.steps != next.steps || original.end != next.end
      || original.returnWhenReset != next.returnWhenReset || original.triggers != next.triggers
  }

  var body: some View {
    NavigationStack {
      List {
        if let errorText {
          Section {
            Label {
              Text(errorText).fixedSize(horizontal: false, vertical: true)
            } icon: {
              Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            }
            .font(.subheadline)
          }
        }

        if view.activeStepIndex != nil || view.limitedNow {
          Section { CtoFallbackChainStatus(view: view, accent: accent) }
        }

        stepsSection
        endSection
        if let supported = view.supportedTriggers {
          triggersSection(supported)
        }
      }
      .listStyle(.insetGrouped)
      .scrollContentBackground(.hidden)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle("Fallback chain")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
            .disabled(saving)
        }
        ToolbarItem(placement: .confirmationAction) {
          if saving {
            ProgressView().accessibilityLabel("Saving")
          } else {
            Button("Save") { Task { await save() } }
              .fontWeight(.semibold)
              .disabled(!changed)
          }
        }
      }
      .interactiveDismissDisabled(changed || saving)
      .task { await loadAccounts() }
      .sheet(isPresented: $adding) {
        WorkModelPickerSheet(
          currentModelId: "",
          currentProvider: view.provider,
          lanes: [],
          commandScope: .project,
          isBusy: false,
          modelFilter: { allowedProviders.contains(providerFamilyKey($0.provider)) },
          onSelect: { option, reasoning, _, _ in
            let effort = nonEmptyTrimmed(reasoning)
            rows.append(DraftStep(step: AgentChatFallbackStep(modelId: option.id, provider: providerFamilyKey(option.provider), reasoningEffort: effort)))
            errorText = nil
          }
        )
        .environmentObject(SyncMenuSafePublisher.shared.service)
      }
    }
    .tint(accent)
  }

  // MARK: Sections

  private var stepsSection: some View {
    Section {
      ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
        stepRow(index: index, row: row)
      }
      .onMove { from, to in rows.move(fromOffsets: from, toOffset: to) }
      .onDelete { offsets in rows.remove(atOffsets: offsets) }

      if rows.count < fallbackChainMaxSteps {
        Button { adding = true } label: {
          Label(rows.isEmpty ? "Add a backup" : "Add another", systemImage: "plus")
            .foregroundStyle(isFixture ? ADEColor.textMuted : accent)
            .frame(minHeight: 44, alignment: .leading)
        }
        // A fixture has no catalog to pick from.
        .disabled(isFixture)
      }
    } header: {
      HStack {
        Text("Backups, in order")
        Spacer()
        if rows.count > 1 {
          EditButton()
            .font(.subheadline)
            .textCase(nil)
            .frame(minHeight: 44)
        }
      }
    } footer: {
      VStack(alignment: .leading, spacing: 6) {
        if rows.isEmpty {
          Text("With no backups, the CTO waits at a usage limit as usual.")
        } else {
          Text("Up to \(fallbackChainMaxSteps). The CTO moves down the list when its model stops.")
        }
        ForEach(view.notes, id: \.self) { note in
          Text(note)
        }
      }
    }
  }

  private var endSection: some View {
    Section {
      Picker("When every backup is used", selection: $end) {
        Text("Wait for the limit to reset").tag("wait")
        Text("Stop and wait for me").tag("stop")
      }
      .pickerStyle(.inline)
      .labelsHidden()

      Toggle(isOn: $returnWhenReset) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Go back when it resets")
          Text("Between turns, once its own model has room again")
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .frame(minHeight: 44)
    } header: {
      Text("When every backup is used")
    }
  }

  private func triggersSection(_ supported: [AgentChatFallbackTrigger]) -> some View {
    Section {
      ForEach(AgentChatFallbackTrigger.allCases.filter { $0 == .usageLimit || supported.contains($0) }) { trigger in
        let locked = trigger == .usageLimit
        let undetectable = !locked && view.detectableTriggers.map { !$0.contains(trigger) } == true
        Toggle(isOn: Binding(
          get: { locked || triggers.contains(trigger) },
          set: { on in
            if on { triggers.insert(trigger) } else { triggers.remove(trigger) }
          }
        )) {
          VStack(alignment: .leading, spacing: 2) {
            Text(trigger.title)
            if locked {
              Text("Always on")
                .font(.footnote)
                .foregroundStyle(ADEColor.textMuted)
            } else if undetectable {
              Text("None of these models report it")
                .font(.footnote)
                .foregroundStyle(ADEColor.textMuted)
            }
          }
        }
        .frame(minHeight: 44)
        // A trigger no model here can notice stays off, unless it is on and being turned off.
        .disabled(locked || (undetectable && !triggers.contains(trigger)))
      }
    } header: {
      Text("Move on when…")
    }
  }

  // MARK: Rows

  private func stepRow(index: Int, row: DraftStep) -> some View {
    let step = row.step
    let providerAccounts = accounts[step.provider] ?? []
    return HStack(spacing: 12) {
      WorkProviderLogo(provider: step.provider, size: 30)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(ctoChainModelName(step.modelId))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        if let detail = ctoChainStepDetail(step, accounts: providerAccounts) {
          Text(detail)
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .truncationMode(.middle)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Backup \(index + 1), \(ctoChainModelName(step.modelId))\(ctoChainStepDetail(step, accounts: providerAccounts).map { ", \($0)" } ?? "")\(view.activeStepIndex == index && view.fallbackChain?.steps[index] == step ? ", in use now" : "")")
      Spacer(minLength: 8)
      stepMenu(index: index, row: row, providerAccounts: providerAccounts)
    }
    .frame(minHeight: 44)
  }

  private func stepMenu(index: Int, row: DraftStep, providerAccounts: [ProviderAccount]) -> some View {
    let step = row.step
    let tiers = effortTiers(for: step)
    let usable = providerAccounts.filter(\.canTakeChats)
    let takesAccount = ProviderAccountProvider(rawValue: step.provider) != nil
    return ADEMenu {
      if !tiers.isEmpty {
        ADEMenu {
          effortButton(row: row, effort: nil, title: "Model default", checked: step.reasoningEffort == nil)
          ForEach(tiers, id: \.self) { tier in
            effortButton(row: row, effort: tier, title: workReasoningEffortDisplayName(tier), checked: step.reasoningEffort == tier)
          }
        } label: {
          Label("Effort", systemImage: "brain")
        }
      }
      if takesAccount && (usable.count >= 2 || step.account != nil) {
        ADEMenu {
          accountButton(row: row, rule: nil, title: "Default account", checked: step.account == nil)
          accountButton(row: row, rule: .mostRoom, title: "Most room left", checked: step.account == .mostRoom)
          ForEach(usable) { account in
            accountButton(row: row, rule: .account(instanceId: account.id), title: account.displayName, checked: step.account == .account(instanceId: account.id))
          }
        } label: {
          Label("Account", systemImage: "person.crop.circle")
        }
      }
      if index > 0 {
        Button { rows.swapAt(index, index - 1) } label: { Label("Move up", systemImage: "arrow.up") }
      }
      if index < rows.count - 1 {
        Button { rows.swapAt(index, index + 1) } label: { Label("Move down", systemImage: "arrow.down") }
      }
      Button(role: .destructive) { rows.removeAll { $0.id == row.id } } label: { Label("Remove", systemImage: "trash") }
    } label: {
      Image(systemName: "ellipsis.circle")
        .font(.system(size: 18, weight: .regular))
        .foregroundStyle(ADEColor.textMuted)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .accessibilityLabel("Backup \(index + 1) options")
  }

  private func effortButton(row: DraftStep, effort: String?, title: String, checked: Bool) -> some View {
    Button {
      update(row) { $0.reasoningEffort = effort }
    } label: {
      if checked { Label(title, systemImage: "checkmark") } else { Text(title) }
    }
  }

  private func accountButton(row: DraftStep, rule: AgentChatFallbackAccountRule?, title: String, checked: Bool) -> some View {
    Button {
      update(row) { step in
        step.account = rule
        // The name people read; the host's answer replaces it on save.
        if case .account = rule { step.accountLabel = title } else { step.accountLabel = nil }
      }
    } label: {
      if checked { Label(title, systemImage: "checkmark") } else { Text(title) }
    }
  }

  private func update(_ row: DraftStep, _ change: (inout AgentChatFallbackStep) -> Void) {
    guard let index = rows.firstIndex(where: { $0.id == row.id }) else { return }
    change(&rows[index].step)
  }

  /// The efforts the catalog lists for this model, plus the step's own.
  private func effortTiers(for step: AgentChatFallbackStep) -> [String] {
    var tiers = WorkModelMentionDirectory.shared.entry(for: step.modelId)?.reasoningTiers ?? []
    if let effort = step.reasoningEffort, !tiers.contains(effort) { tiers.append(effort) }
    return tiers
  }

  @MainActor
  private func loadAccounts() async {
    for provider in ProviderAccountProvider.allCases where allowedProviders.contains(provider.rawValue) {
      accounts[provider.rawValue] = await ctoChainLoadAccounts(provider, isFixture: isFixture)
    }
  }

  @MainActor
  private func save() async {
    saving = true
    defer { saving = false }
    if let message = await onSave(rows.isEmpty ? nil : draft) {
      errorText = message
      return
    }
    dismiss()
  }
}
