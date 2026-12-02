import SwiftUI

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
  await ctoChainReadAccounts(provider, isFixture: isFixture) ?? []
}

/// The same, or nil when the home could not be asked (not connected, a home
/// that lists no accounts to the phone, the read failed).
@MainActor
func ctoChainReadAccounts(_ provider: ProviderAccountProvider, isFixture: Bool) async -> [ProviderAccount]? {
  #if DEBUG
  if isFixture { return ProviderAccountsPreviewData.accounts.filter { $0.provider == provider.rawValue } }
  #endif
  // The home's accounts, not the focused machine's: the chain runs on the home.
  guard let host = SyncService.shared?.ctoProviderAccountsHost(), host.supportsProviderAccounts else { return nil }
  return try? await ProviderAccountsClient(host: host).list(provider)
}

/// The machine the Brain page's pickers read models from: the CTO's home,
/// as `ctoChainLoadAccounts` reads its accounts. None while that home is
/// another machine that is not connected, never the focused one's models.
@MainActor
func ctoModelCatalogMachine() -> WorkFreeModelsMachine {
  guard let sync = SyncService.shared else { return .automatic }
  guard let host = sync.ctoProviderAccountsHost() else { return .unreachable }
  return .host(host)
}

/// The fixture's model list for the Brain page's pickers; nil off the fixture
/// (the picker then asks the CTO's machine).
@MainActor
func ctoFixtureModelCatalog(isFixture: Bool) -> CloudModelCatalog? {
  #if DEBUG
  return isFixture ? CtoPreviewData.modelCatalog : nil
  #else
  return nil
  #endif
}

private func ctoChainDate(_ value: String?) -> Date? {
  guard let value else { return nil }
  let fractional = ISO8601DateFormatter()
  fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
}

@ViewBuilder
func ctoChainNoteRow(_ text: String, systemImage: String) -> some View {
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
  /// The account the CTO runs its main model on (nil: the default one).
  let mainAccountId: String?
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
  /// Providers whose accounts the home answered for, and whether the reads still run.
  @State private var accountsRead: Set<String> = []
  @State private var accountsLoading = true

  init(
    view: AgentChatFallbackChainView,
    accent: Color,
    isFixture: Bool,
    mainAccountId: String? = nil,
    onSave: @escaping (AgentChatFallbackChain?) async -> String?
  ) {
    self.view = view
    self.accent = accent
    self.isFixture = isFixture
    self.mainAccountId = mainAccountId
    self.onSave = onSave
    let chain = view.fallbackChain
    _rows = State(initialValue: (chain?.steps ?? []).map { DraftStep(step: $0) })
    _end = State(initialValue: chain?.end ?? "wait")
    _returnWhenReset = State(initialValue: chain?.returnWhenReset ?? false)
    _triggers = State(initialValue: Set(chain?.triggers ?? [.usageLimit]))
  }

  /// What the home lists for the CTO's steps; an older home lists none, so
  /// the CTO's own providers.
  private var allowedProviders: [String] {
    let listed: [String]
    if let providers = view.allowedStepProviders, !providers.isEmpty {
      listed = providers
    } else {
      listed = ctoLiveRedirectProviders
    }
    return listed.map(providerFamilyKey)
  }

  /// The top of the chain: the model the chain moved the CTO away from while
  /// it is on a backup, else the model it runs on.
  private var topModelId: String? {
    if view.activeStepIndex != nil, let origin = view.fallbackChainState?.origin?.modelId { return origin }
    return view.modelId
  }

  /// Why a picked model cannot be added, as the host would refuse it: the
  /// CTO's own model, or a step already in the chain (same model, no account rule).
  /// The CTO's own model on another Claude or Codex account is a backup
  /// (`ownModelOnOtherAccount`), so it is refused only with no such account.
  private func refusal(for option: WorkModelOption) -> String? {
    let name = ctoChainModelName(option.id)
    if workModelIdsEquivalent(option.id, topModelId) {
      guard let provider = ProviderAccountProvider(rawValue: providerFamilyKey(option.provider)) else {
        return "\(name) is the CTO's own model. The chain holds only the models after it."
      }
      if ownModelOnOtherAccount(option) != nil { return nil }
      // No answer about the other accounts yet: not a reason to sign in to one.
      if !accountsRead.contains(provider.rawValue) {
        return accountsLoading
          ? "The CTO's accounts are still loading. Try again in a moment."
          : "Couldn't read the CTO's \(provider.title) accounts, so \(name) can't be added on another account now."
      }
      return "\(name) is the CTO's own model. Sign in to another \(provider.title) account on the CTO's computer to use it as a backup."
    }
    if rows.contains(where: { $0.step.account == nil && workModelIdsEquivalent($0.step.modelId, option.id) }) {
      return "\(name) is already a backup."
    }
    return nil
  }

  /// The first usable account of the CTO's own model's provider that is not
  /// the account the CTO runs it on, nor one a step of that model already names.
  private func ownModelOnOtherAccount(_ option: WorkModelOption) -> ProviderAccount? {
    let usable = (accounts[providerFamilyKey(option.provider)] ?? []).filter(\.canTakeChats)
    let ownAccountId = mainAccountId ?? usable.first(where: \.isDefault)?.id
    return usable.first { account in
      account.id != ownAccountId
        && !rows.contains { workModelIdsEquivalent($0.step.modelId, option.id) && $0.step.account == .account(instanceId: account.id) }
    }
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
          cloudCatalog: ctoFixtureModelCatalog(isFixture: isFixture),
          catalogMachine: ctoModelCatalogMachine(),
          onSelect: { option, reasoning, _, _ in
            // One pick adds one backup; the picker closes either way.
            adding = false
            guard rows.count < fallbackChainMaxSteps else { return }
            if let refused = refusal(for: option) {
              errorText = refused
              ADEHaptics.error()
              return
            }
            let effort = nonEmptyTrimmed(reasoning)
            var step = AgentChatFallbackStep(modelId: option.id, provider: providerFamilyKey(option.provider), reasoningEffort: effort)
            // The CTO's own model goes in on another account (the row's menu changes it).
            if workModelIdsEquivalent(option.id, topModelId), let account = ownModelOnOtherAccount(option) {
              step.account = .account(instanceId: account.id)
              step.accountLabel = account.displayName
            }
            rows.append(DraftStep(step: step))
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
            .foregroundStyle(accent)
            .frame(minHeight: 44, alignment: .leading)
        }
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
        // The host's list describes the saved chain; a backup added in this
        // draft can report more (only "CLI missing" depends on the provider:
        // Cursor and Pi run in an SDK worker and never report it).
        let draftReports = trigger == .cliMissing
          && rows.contains { !["cursor", "pi"].contains(providerFamilyKey($0.step.provider)) }
        let undetectable = !locked && !draftReports && view.detectableTriggers.map { !$0.contains(trigger) } == true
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
    let providerAccounts = accounts[providerFamilyKey(step.provider)] ?? []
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
    let takesAccount = ProviderAccountProvider(rawValue: providerFamilyKey(step.provider)) != nil
    // A backup of the CTO's own model never runs on the CTO's own account
    // (the host refuses it): that account, and Default when it is that one, are left out.
    let ownModel = workModelIdsEquivalent(step.modelId, topModelId)
    let defaultId = usable.first(where: \.isDefault)?.id
    let ownAccountId = ownModel ? (mainAccountId ?? defaultId) : nil
    let defaultIsOwn = ownModel && (ownAccountId == nil || ownAccountId == defaultId)
    let pickable = usable.filter { $0.id != ownAccountId }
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
          if !defaultIsOwn {
            accountButton(row: row, rule: nil, title: "Default account", checked: step.account == nil)
          }
          accountButton(row: row, rule: .mostRoom, title: "Most room left", checked: step.account == .mostRoom)
          ForEach(pickable) { account in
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
      if let read = await ctoChainReadAccounts(provider, isFixture: isFixture) {
        accounts[provider.rawValue] = read
        accountsRead.insert(provider.rawValue)
      }
    }
    accountsLoading = false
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
