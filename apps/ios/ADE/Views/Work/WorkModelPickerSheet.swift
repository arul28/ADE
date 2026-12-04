import SwiftUI

enum WorkModelPickerScope: Equatable {
  case project
  case personal
}

/// Which machine the Free page asks about free models and downloads OpenCode
/// on: the chat's own machine, never a default one.
enum WorkFreeModelsMachine {
  /// The machine the picker's catalog comes from: the primary connection, or
  /// the personal chat's machine.
  case automatic
  case host(ProviderAccountsHost)
  /// No connection to the chat's machine: the Free page lists what the catalog
  /// has and offers no download.
  case unreachable
}

/// Mobile model picker — desktop-shaped Favorites / Recents / Providers layout.
/// Mirrors `apps/desktop/src/renderer/components/shared/ModelPicker/`: a
/// vertical rail on the leading edge picks the section (Favorites, Recents,
/// or a provider family), and the trailing pane shows the matching model
/// rows with a search field on top.
///
/// Favorites live on the ADE account (`/account/model-favorites`), so the same
/// starred models follow the user across the desktop, the web and this app.
/// Recents come from the connected machine (`modelPicker.getRecents` /
/// `pushRecent`).
struct WorkModelPickerSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }

  let currentModelId: String
  let currentProvider: String
  let currentReasoningEffort: String
  let currentCodexFastMode: Bool
  /// False when the account forbids Fast. Rows then draw the bolt toggle
  /// disabled; the composer's bolt already shows the locked glyph.
  let fastModeAllowed: Bool
  let availableModelIds: [String]?
  let cursorAvailabilityMode: WorkCursorAvailabilityMode
  let lanes: [LaneSummary]
  let isBusy: Bool
  let commandScope: WorkModelPickerScope
  let personalMachineKey: String?
  /// Extra per-model gate applied on top of availability scoping. Surfaces with
  /// a narrower contract than "every configured model" pass one — the CTO only
  /// accepts providers that can redirect a live turn.
  let modelFilter: ((WorkModelOption) -> Bool)?
  /// The connected machine's saved Custom harnesses, from
  /// `account.getMachineInventory`. Empty against a host that does not
  /// advertise the action, which also hides the Custom rail entry.
  let harnessPresets: [SyncMachineInventoryPreset]
  /// Launching with a preset is only meaningful where the caller can carry the
  /// id through its create/launch call. Surfaces that cannot pass one leave
  /// this nil and never see the Custom section.
  let onSelectPreset: ((SyncMachineInventoryPreset) -> Void)?
  /// The preset the surface currently runs on, so the Custom list marks the
  /// chosen setup by its id rather than by "some row shares its model".
  let selectedPresetId: String?
  /// Copilot's context tier and Auto profile the chat runs on. Empty for
  /// every other provider. `copilotAutoTierPending` is true while the runtime
  /// holds a profile change until the next message.
  let currentCopilotContextTier: String
  let currentCopilotAutoTier: String?
  let copilotAutoTierPending: Bool
  /// Reports the Copilot tiers with each selection, before `onSelect` fires.
  let onSelectCopilotTiers: ((String, String?) -> Void)?
  let onSelect: (WorkModelOption, String?, String, Bool) -> Void
  /// ADE Cloud's models, when the chat starts on ADE Cloud: the picker lists
  /// these instead of asking the connected machine, which may not exist.
  let cloudCatalog: CloudModelCatalog?
  let freeModelsMachine: WorkFreeModelsMachine
  /// Where a `.project` catalog is read: `.automatic` is the primary
  /// connection; another machine's host reads that machine's models (the
  /// CTO's home); `.unreachable` lists none rather than the primary's.
  let catalogMachine: WorkFreeModelsMachine
  /// The chat reports to its parent (`workChatReportsToParent`), so it never
  /// runs an ADE Free Model: their rows stay listed, greyed with the lock and
  /// the reason, and a tap only says why.
  let adeFreeModelsBlockedInChat: Bool

  init(
    currentModelId: String,
    currentProvider: String,
    currentReasoningEffort: String = "",
    currentCodexFastMode: Bool = false,
    fastModeAllowed: Bool = true,
    availableModelIds: [String]? = nil,
    cursorAvailabilityMode: WorkCursorAvailabilityMode = .chat,
    lanes: [LaneSummary] = [],
    commandScope: WorkModelPickerScope = .project,
    personalMachineKey: String? = nil,
    harnessPresets: [SyncMachineInventoryPreset] = [],
    isBusy: Bool,
    modelFilter: ((WorkModelOption) -> Bool)? = nil,
    onSelectPreset: ((SyncMachineInventoryPreset) -> Void)? = nil,
    selectedPresetId: String? = nil,
    currentCopilotContextTier: String = "default",
    currentCopilotAutoTier: String? = nil,
    copilotAutoTierPending: Bool = false,
    onSelectCopilotTiers: ((String, String?) -> Void)? = nil,
    cloudCatalog: CloudModelCatalog? = nil,
    freeModelsMachine: WorkFreeModelsMachine = .automatic,
    catalogMachine: WorkFreeModelsMachine = .automatic,
    adeFreeModelsBlockedInChat: Bool = false,
    onSelect: @escaping (WorkModelOption, String?, String, Bool) -> Void
  ) {
    self.cloudCatalog = cloudCatalog
    self.freeModelsMachine = freeModelsMachine
    self.catalogMachine = catalogMachine
    self.adeFreeModelsBlockedInChat = adeFreeModelsBlockedInChat
    self.currentModelId = currentModelId
    self.currentProvider = currentProvider
    self.currentReasoningEffort = currentReasoningEffort
    self.currentCodexFastMode = currentCodexFastMode
    self.fastModeAllowed = fastModeAllowed
    self.availableModelIds = availableModelIds
    self.cursorAvailabilityMode = cursorAvailabilityMode
    self.lanes = lanes
    self.commandScope = commandScope
    self.personalMachineKey = personalMachineKey
    self.isBusy = isBusy
    self.modelFilter = modelFilter
    self.harnessPresets = harnessPresets
    self.onSelectPreset = onSelectPreset
    self.selectedPresetId = selectedPresetId
    self.currentCopilotContextTier = workCopilotContextTier(currentCopilotContextTier)
    self.currentCopilotAutoTier = currentCopilotAutoTier
    self.copilotAutoTierPending = copilotAutoTierPending
    self.onSelectCopilotTiers = onSelectCopilotTiers
    self.onSelect = onSelect
    _selectedModelId = State(initialValue: currentModelId)
    _selectedRuntimeProvider = State(initialValue: currentProvider)
    _selectedReasoningEffort = State(initialValue: currentReasoningEffort)
    _selectedCodexFastMode = State(initialValue: currentCodexFastMode)
    _selectedCopilotContextTier = State(initialValue: workCopilotContextTier(currentCopilotContextTier))
    _selectedCopilotAutoTier = State(initialValue: currentCopilotAutoTier)
  }

  @StateObject private var picker = ModelPickerStore()
  /// The account's ADE Free Models answer (`CloudPhoneAccount.freeModels`):
  /// their rows show on any machine, only while it lists them.
  @ObservedObject private var accountStore = AccountCloudStore.shared
  /// ADE Cloud's own free marking of its models, by id.
  @State private var cloudFreeEntries: [String: WorkFreeModelEntry] = [:]
  /// The ADE Free Model the person picked while it is locked or before
  /// agreeing to the sheet: the one sheet shows the lock, then the consent.
  @State private var consentModel: WorkModelOption?
  /// A tap on an ADE Free Model in a chat that reports to its parent: the reason, nothing picked.
  @State private var blockedFreeModelNotice = false
  @State private var selection: ModelPickerRailSelection = .favorites
  @State private var searchText: String = ""
  /// `scopedCatalog` is O(models) and `catalog` is read ~10x per body pass, which
  /// SwiftUI re-runs on every search keystroke, so scope once and read the result.
  ///
  /// The raw groups are retained because scoping also depends on `availableModelIds`
  /// and `cursorAvailabilityMode`. Those are `let`s, but a `let` on a View struct is
  /// not a constant input: the parent replaces the whole struct while `@State`
  /// persists, so both can change under a live cache. `.onChange` below re-scopes
  /// from the raw copy. Write both only through `setHostGroups` so they cannot drift.
  @State private var rawCatalogGroups: [WorkModelCatalogGroup]?
  @State private var scopedCatalogGroups: [WorkModelCatalogGroup]?
  @State private var isLoadingCatalog = false
  /// Why ADE Cloud's model list didn't load (the account server failed).
  @State private var cloudCatalogError: String?
  /// Why another machine's model list didn't load (`catalogMachine`): shown
  /// with a retry instead of the "connect a provider" empty state.
  @State private var machineCatalogError: String?
  /// The `catalogMachineKey` whose models the page lists.
  @State private var loadedCatalogMachineKey: String?
  @State private var didPickInitialSelection = false
  @State private var selectedProviderTabKey: String?
  @State private var selectedModelId: String
  @State private var selectedRuntimeProvider: String
  @State private var selectedReasoningEffort: String
  @State private var selectedCodexFastMode: Bool
  @State private var selectedCopilotContextTier: String
  @State private var selectedCopilotAutoTier: String?
  @State private var fallbackLoginLanes: [LaneSummary] = []
  @State private var claudeLoginBusy = false
  @State private var claudeLoginError: String?
  @State private var piLoginBusy = false
  @State private var piLoginError: String?
  /// The scoped catalog's free models by source, cached with it.
  @State private var scopedFreeGroups: [WorkFreeModelGroup] = []
  /// The chat machine's free-models answer; nil = someone is signed in there.
  @State private var freeStatus: WorkFreeModelsStatus?
  /// The person tapped a rail entry, so a late status never moves them.
  @State private var userPickedRail = false
  @State private var freeCatalogRefreshing = false
  @StateObject private var freeSetup = WorkFreeModelsSetup()
  /// The free machine's own catalog, when it is not the machine the main
  /// catalog comes from (see `separateFreeModelsHost`).
  @State private var freeHostCatalogGroups: [WorkModelCatalogGroup]?
  /// The free machine the page shows now. A late read for another machine
  /// is dropped.
  @State private var freeModelsHostKey: String?

  private var catalog: [WorkModelCatalogGroup] {
    scopedCatalogGroups ?? []
  }

  /// The only writer of the catalog pair.
  @MainActor
  private func setHostGroups(_ groups: [WorkModelCatalogGroup]) {
    rawCatalogGroups = groups
    let scoped = scopedCatalog(groups)
    scopedCatalogGroups = scoped
    scopedFreeGroups = freeGroups(scopedMain: scoped)
  }

  /// Re-scope in place when a scoping input changes without the host catalog changing.
  @MainActor
  private func rescopeCatalog() {
    if let rawCatalogGroups {
      scopedCatalogGroups = scopedCatalog(rawCatalogGroups)
    }
    scopedFreeGroups = freeGroups(scopedMain: catalog)
  }

  /// The Free page lists the free machine's models only. Until that machine
  /// answers, it lists none, never the main catalog's machine's.
  private func freeGroups(scopedMain: [WorkModelCatalogGroup]) -> [WorkFreeModelGroup] {
    // The ADE Free Models come from the account: any machine, never a CLI launch.
    let adeFree = accountStore.account?.freeModels
    let include = cursorAvailabilityMode != .cli
    let fill = modelFilter == nil && availableModelIds == nil
    guard separateFreeModelsHost != nil else {
      return workFreeModelGroups(scopedMain, adeFree: adeFree, cloudFree: cloudFreeEntries, includeAdeFree: include, fillFromAccount: fill)
    }
    return workFreeModelGroups(scopedCatalog(freeHostCatalogGroups ?? []), adeFree: adeFree, includeAdeFree: include, fillFromAccount: fill)
  }

  /// Drops the ADE Free Models the account doesn't list (or that can't run in
  /// a CLI launch) from every page, so none is picked around the account's answer.
  private func gatingAdeFreeModels(_ groups: [WorkModelCatalogGroup]) -> [WorkModelCatalogGroup] {
    let adeFree = accountStore.account?.freeModels
    let allowed = cursorAvailabilityMode != .cli
    return groups.compactMap { group -> WorkModelCatalogGroup? in
      let providers = group.providers.compactMap { provider -> WorkModelProvider? in
        let models = provider.models.filter { !workIsAdeFreeModel($0.id) || (allowed && adeFree?.offers($0.id) == true) }
        guard !models.isEmpty else { return nil }
        guard models.count != provider.models.count else { return provider }
        return WorkModelProvider(key: provider.key, displayName: provider.displayName, models: models)
      }
      guard !providers.isEmpty else { return nil }
      return WorkModelCatalogGroup(key: group.key, displayName: group.displayName, providers: providers)
    }
  }

  /// The machine the Free page reads and downloads on. ADE Cloud's own models
  /// have none: they list the catalog's free models, and never look for
  /// OpenCode on a machine.
  private var freeModelsHost: ProviderAccountsHost? {
    guard cloudCatalog == nil else { return nil }
    switch freeModelsMachine {
    case .host(let host): return host
    case .unreachable: return nil
    case .automatic:
      if commandScope == .personal, let personalMachineKey, personalMachineKey != syncService.focusedMachineKey {
        return syncService.machineFleet?.connection(for: personalMachineKey)
      }
      if catalogOffPrimary {
        if case .host(let host) = catalogMachine { return host }
        return nil
      }
      return syncService
    }
  }

  /// A `.project` catalog read from another machine than the primary
  /// connection, or from none (`catalogMachine`).
  private var catalogOffPrimary: Bool {
    guard commandScope == .project else { return false }
    switch catalogMachine {
    case .automatic: return false
    case .host(let host): return !(host === syncService)
    case .unreachable: return true
    }
  }

  /// Which machine `catalogMachine` names, for the load's identity.
  private var catalogMachineKey: String {
    switch catalogMachine {
    case .automatic: return "auto"
    case .unreachable: return "none"
    case .host(let host): return "host:\(ObjectIdentifier(host))"
    }
  }

  /// The free machine when the main catalog comes from another machine (New
  /// Chat on a machine that is not the focused one, or a chat whose machine
  /// is not the tab's). Its free models are read from it, not from the main
  /// catalog.
  private var separateFreeModelsHost: ProviderAccountsHost? {
    guard cloudCatalog == nil, case .host(let host) = freeModelsMachine else { return nil }
    let catalogMachineKey = commandScope == .personal ? (personalMachineKey ?? syncService.focusedMachineKey) : nil
    if host === syncService {
      let sameMachine = catalogMachineKey == nil || catalogMachineKey == syncService.focusedMachineKey
      return sameMachine ? nil : host
    }
    if let connection = host as? MachineConnection, let catalogMachineKey, connection.machineKey == catalogMachineKey {
      return nil
    }
    return host
  }

  /// The Free entry shows wherever free models are listed, or could be after
  /// a download on the chat's machine. A surface that narrows the models
  /// (a fixed list, a provider filter, ADE Cloud) only shows ones it has.
  /// The Free page works with no main catalog: it lists free models, or a
  /// reachable machine can list or set them up.
  private var showsFreeEntry: Bool {
    if !scopedFreeGroups.isEmpty { return true }
    return cloudCatalog == nil && modelFilter == nil && availableModelIds == nil && freeModelsHost != nil
  }

  /// The Free page's source tab: the one picked, else the one holding the
  /// current model, else the first.
  private var activeFreeSource: String? {
    if let selectedProviderTabKey, scopedFreeGroups.contains(where: { $0.source == selectedProviderTabKey }) {
      return selectedProviderTabKey
    }
    return scopedFreeGroups.first(where: { group in group.models.contains { workModelIdsEquivalent($0.id, selectedModelId) } })?.source
      ?? scopedFreeGroups.first?.source
  }

  private var flattenedModels: [WorkModelOption] {
    var seen = Set<String>()
    var out: [WorkModelOption] = []
    for group in catalog {
      for provider in group.providers {
        for model in provider.models where seen.insert(model.id).inserted {
          out.append(model)
        }
      }
    }
    // Another machine's free models: search and the current-model bar find them too.
    for group in scopedFreeGroups {
      for model in group.models where seen.insert(model.id).inserted {
        out.append(model)
      }
    }
    return out
  }

  private var modelById: [String: WorkModelOption] {
    // Belt-and-braces: `flattenedModels` owns exact-id uniqueness, so no duplicate
    // reaches here today. `Dictionary(uniqueKeysWithValues:)` would *trap* rather
    // than misbehave if that ever changed, so prefer the total constructor.
    Dictionary(flattenedModels.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  /// Rail entries, in the desktop rail's order: Free first (so free models are
  /// the first thing a person sees), then Custom, Favorites and Recents, then
  /// one row per provider with models in the active catalog.
  private var railEntries: [ModelPickerRailEntry] {
    var entries: [ModelPickerRailEntry] = []
    if showsFreeEntry {
      entries.append(.free)
    }
    if !harnessPresets.isEmpty, onSelectPreset != nil {
      entries.append(.custom)
    }
    entries.append(contentsOf: [.favorites, .recents])
    for group in catalog {
      entries.append(.providerGroup(key: group.key, label: groupLabel(group)))
    }
    return entries
  }

  private var customHarnessesAvailable: Bool {
    !harnessPresets.isEmpty && onSelectPreset != nil
  }

  private var visibleHarnessPresets: [SyncMachineInventoryPreset] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return harnessPresets }
    return harnessPresets.filter { preset in
      preset.name.lowercased().contains(needle)
        || preset.model.lowercased().contains(needle)
        || preset.harness.lowercased().contains(needle)
    }
  }

  private var isSearching: Bool {
    !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var hasCatalog: Bool {
    !catalog.isEmpty
  }

  private var cursorCatalogSourceValue: String {
    switch cursorAvailabilityMode {
    case .chat: return "sdk"
    case .cli: return "cli"
    }
  }

  private func cursorCatalogSource(for refreshProvider: String? = nil) -> String? {
    guard refreshProvider == nil || refreshProvider == "cursor" else { return nil }
    return cursorCatalogSourceValue
  }

  private var claudeLoginLane: LaneSummary? {
    let candidateLanes = lanes.isEmpty ? fallbackLoginLanes : lanes
    let activeLanes = candidateLanes.filter { $0.archivedAt == nil }
    return activeLanes.first { $0.laneType == "primary" }
      ?? activeLanes.first
      ?? candidateLanes.first
  }

  private var piLoginLane: LaneSummary? {
    claudeLoginLane
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        topControlBar
        if isLoadingCatalog && catalog.isEmpty && !customHarnessesAvailable {
          loadingState
        } else if let cloudCatalogError, catalog.isEmpty {
          cloudCatalogErrorState(cloudCatalogError)
        } else if let machineCatalogError, catalog.isEmpty {
          catalogErrorState(title: "Couldn't load that computer's models.", message: machineCatalogError)
        } else if catalog.isEmpty && !customHarnessesAvailable && !showsFreeEntry {
          catalogEmptyState
        } else {
          Divider().overlay(ADEKit.rule)
          HStack(spacing: 0) {
            ModelPickerRail(
              entries: railEntries,
              selected: effectiveSelection,
              favoritesCount: picker.favorites.count,
              recentsCount: picker.recents.count,
              onSelect: { next in
                userPickedRail = true
                selection = next
                selectedProviderTabKey = nil
                if case .providerGroup(let key, _) = next {
                  Task { await refreshCatalog(for: key) }
                }
              }
            )
            Divider().overlay(ADEKit.rule)
            if effectiveSelection == .custom {
              customHarnessPane
            } else {
              ModelPickerContentPane(
                selection: effectiveSelection,
                isSearching: isSearching,
                searchText: searchText,
                models: visibleModels,
                groupedRows: groupedRows,
                providerTabs: providerTabs,
                selectedProviderTabKey: selectedProviderTabKey,
                selectedModelId: selectedModelId,
                selectedReasoningEffort: selectedReasoningEffort,
                selectedCodexFastMode: selectedCodexFastMode,
                fastModeAllowed: fastModeAllowed,
                favorites: picker.favorites,
                isBusy: isBusy,
                onSelect: { model in select(model: model) },
                onSelectReasoning: { model, effort in select(reasoningEffort: effort, for: model) },
                onToggleFastMode: { model, enabled in select(fastMode: enabled, for: model) },
                selectedCopilotContextTier: selectedCopilotContextTier,
                selectedCopilotAutoTier: selectedCopilotAutoTier,
                copilotAutoTierPending: copilotAutoTierPending,
                onToggleCopilotContext: { model, tier in select(copilotContextTier: tier, for: model) },
                onSelectCopilotAutoTier: { model, tier in select(copilotAutoTier: tier, for: model) },
                onSelectProviderTab: { selectedProviderTabKey = $0 },
                onToggleFavorite: { modelId in
                  guard commandScope == .project else { return }
                  picker.toggleFavorite(modelId, syncService: syncService)
                },
                // The login terminal opens on the primary machine, so not for another machine's models.
                onClaudeLogin: commandScope == .project && !catalogOffPrimary ? { Task { await openClaudeLoginTerminal() } } : nil,
                isClaudeLoginBusy: claudeLoginBusy,
                claudeLoginError: claudeLoginError,
                onPiLogin: commandScope == .project && !catalogOffPrimary ? { Task { await openPiLoginTerminal() } } : nil,
                isPiLoginBusy: piLoginBusy,
                piLoginError: piLoginError,
                freeSetupPhase: freeSetup.phase,
                freeCatalogRefreshing: freeCatalogRefreshing,
                onGetFreeModels: {
                  Task { await freeSetup.start(host: freeModelsHost, onReady: refreshFreeCatalog) }
                },
                onRefreshFreeModels: { Task { await refreshFreeCatalog() } },
                freeModelsLockLine: { model in
                  // The chat's block wins over the account's lock: unlocking would not let this chat run them.
                  if adeFreeModelsBlockedInChat, workIsAdeFreeModel(model.id) { return workAdeFreeModelsReportingRowLine }
                  guard let state = accountStore.account?.freeModels, state.isLocked(model.id) else { return nil }
                  return state.locked?.rowLine
                },
                freeModelsLockDimmed: adeFreeModelsBlockedInChat
              )
              .task(id: freeSetupTaskKey) { await checkFreeSetupIfNeeded() }
            }
          }
          Divider().overlay(ADEKit.rule)
          currentModelBar
        }
      }
      .adeScreenBackground()
      .toolbar(.hidden, for: .navigationBar)
    }
    .presentationDetents([.large])
    .presentationDragIndicator(.visible)
    .onAppear {
      if commandScope == .project {
        picker.load(syncService: syncService)
      }
    }
    .task(id: "\(currentModelId)\u{0}\(currentProvider)\u{0}\(cloudCatalog.map { "\($0.version ?? "")/\($0.providers.count)" } ?? "")\u{0}\(catalogMachineKey)") {
      // Another machine now (the CTO's home moved): its list replaces the old one's, never joins it.
      if loadedCatalogMachineKey != catalogMachineKey {
        if loadedCatalogMachineKey != nil { setHostGroups([]) }
        loadedCatalogMachineKey = catalogMachineKey
      }
      await loadLiveCatalog()
      pickInitialSelectionIfNeeded()
      if case .providerGroup(let key, _) = selection {
        await refreshCatalog(for: key)
      }
      // The host lists a provider whose models come from its own CLI or a
      // probe (OpenCode, Cursor, Droid, Pi, the ACP providers…) only once it
      // has read them. A group that is not listed has no tile to tap, so its
      // per-group refresh never runs: ask for each missing one here. One at a
      // time, so the last catalog applied is the most complete.
      if cloudCatalog == nil {
        for key in Self.refreshableGroupKeys where rawCatalogGroups?.contains(where: { $0.key == key }) != true {
          guard !Task.isCancelled else { return }
          await refreshCatalog(for: key)
        }
      }
    }
    // The scoped catalog is cached, so a change to either scoping input must
    // re-scope it. Both are `let`s the parent can replace while this `@State`
    // survives, so neither can be assumed constant for the sheet's lifetime.
    .onChange(of: availableModelIds) { _, _ in rescopeCatalog() }
    .onChange(of: cursorAvailabilityMode) { _, _ in rescopeCatalog() }
    // The account's ADE Free Models answer (a consent, a country) moves their rows.
    .onChange(of: accountStore.account?.freeModels) { _, _ in rescopeCatalog() }
    .alert("This model is not available in this chat", isPresented: $blockedFreeModelNotice) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(workAdeFreeModelsReportingChatMessage)
    }
    .sheet(item: $consentModel) { model in
      WorkFreeModelsGateSheet(modelId: model.id, modelName: model.displayName) {
        if let failure = await cloudSaveFreeModelsAnswer(CloudSponsoredState.granted) { return failure }
        consentModel = nil
        select(model: model, consentConfirmed: true)
        return nil
      } onReady: {
        // Unlocked while the sheet was open, and already agreed: picked now.
        // An Agree above already picked it and closed the sheet: nothing twice.
        guard consentModel != nil else { return }
        consentModel = nil
        select(model: model, consentConfirmed: true)
      } onClose: {
        consentModel = nil
      }
    }
    // A machine with nothing signed in opens the picker on the Free page.
    .task(id: freeModelsHost.map { WorkFreeModelsStatusStore.key(for: $0) } ?? "") {
      freeModelsHostKey = freeModelsHost.map { WorkFreeModelsStatusStore.key(for: $0) }
      freeSetup.follow(host: freeModelsHost)
      // Another machine now: drop the last one's free models first.
      if freeHostCatalogGroups != nil {
        freeHostCatalogGroups = nil
        rescopeCatalog()
      }
      await loadFreeStatus()
      await loadSeparateFreeCatalog(mode: "cached")
    }
    .onDisappear { freeSetup.stop() }
  }

  /// Falls back to the first available provider entry only when the user's
  /// last-picked provider group has disappeared from the catalog (e.g. the
  /// host removed it). Favorites/Recents always reflect the user's choice
  /// even when empty — the empty-state hint nudges them to star or pick a
  /// model rather than silently swapping their section.
  private var effectiveSelection: ModelPickerRailSelection {
    if isSearching { return selection }
    switch selection {
    case .favorites, .recents:
      return selection
    case .free:
      return showsFreeEntry ? selection : (firstProviderSelection() ?? .favorites)
    case .custom:
      return customHarnessesAvailable ? selection : (firstProviderSelection() ?? .favorites)
    case .providerGroup(let key, _):
      if catalog.contains(where: { $0.key == key }) {
        return selection
      }
      return firstProviderSelection() ?? .favorites
    }
  }

  private func firstProviderSelection() -> ModelPickerRailSelection? {
    guard let first = catalog.first else { return nil }
    return .providerGroup(key: first.key, label: groupLabel(first))
  }

  private func scopedCatalog(_ groups: [WorkModelCatalogGroup]) -> [WorkModelCatalogGroup] {
    gatingAdeFreeModels(scopedCatalogByAvailability(groups))
  }

  private func scopedCatalogByAvailability(_ groups: [WorkModelCatalogGroup]) -> [WorkModelCatalogGroup] {
    let availabilityScoped = applyModelFilter(
      workFilterCatalogForCursorAvailability(groups, mode: cursorAvailabilityMode)
    )
    guard let availableModelIds else { return availabilityScoped }
    let scopedIds = availableModelIds
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    guard !scopedIds.isEmpty else { return [] }
    let matcher = WorkModelIdMatcher(ids: scopedIds)
    return availabilityScoped.compactMap { group -> WorkModelCatalogGroup? in
      let providers = group.providers.compactMap { provider -> WorkModelProvider? in
        let models = provider.models.filter { matcher.matches($0.id) }
        guard !models.isEmpty else { return nil }
        return WorkModelProvider(key: provider.key, displayName: provider.displayName, models: models)
      }
      guard !providers.isEmpty else { return nil }
      return WorkModelCatalogGroup(key: group.key, displayName: group.displayName, providers: providers)
    }
  }

  /// Drops models the caller's contract excludes, then the providers and groups
  /// that end up empty, so the rail never offers a tab with nothing behind it.
  private func applyModelFilter(_ groups: [WorkModelCatalogGroup]) -> [WorkModelCatalogGroup] {
    guard let modelFilter else { return groups }
    return groups.compactMap { group -> WorkModelCatalogGroup? in
      let providers = group.providers.compactMap { provider -> WorkModelProvider? in
        let models = provider.models.filter(modelFilter)
        guard !models.isEmpty else { return nil }
        return WorkModelProvider(key: provider.key, displayName: provider.displayName, models: models)
      }
      guard !providers.isEmpty else { return nil }
      return WorkModelCatalogGroup(key: group.key, displayName: group.displayName, providers: providers)
    }
  }

  private func pickInitialSelectionIfNeeded() {
    guard hasCatalog, !didPickInitialSelection else { return }
    didPickInitialSelection = true
    // Favorites and Recents are empty for a person with nothing signed in.
    if freeStatus?.nothingSignedIn == true, showsFreeEntry {
      selection = .free
      return
    }
    if let activeGroupKey = catalogGroupContaining(modelId: currentModelId) {
      let label = catalog.first(where: { $0.key == activeGroupKey }).map(groupLabel) ?? activeGroupKey
      selection = .providerGroup(key: activeGroupKey, label: label)
      return
    }
    if !picker.recents.isEmpty {
      selection = .recents
      return
    }
    selection = firstProviderSelection() ?? .favorites
  }

  /// When the user types in the search box every section behaves like a flat
  /// "all models" list; the rail selection becomes informational only.
  private var visibleModels: [WorkModelOption] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let pool: [WorkModelOption]
    if isSearching {
      pool = flattenedModels
    } else {
      switch effectiveSelection {
      case .favorites:
        let lookup = modelById
        pool = picker.favorites.compactMap { lookup[$0] }
      case .recents:
        let lookup = modelById
        pool = picker.recents.compactMap { lookup[$0] }
      case .providerGroup(let key, _):
        let group = catalog.first(where: { $0.key == key })
        let providers = filteredProviders(for: group)
        pool = providers.flatMap { $0.models }
      case .free:
        let source = activeFreeSource
        pool = scopedFreeGroups.first(where: { $0.source == source })?.models ?? []
      case .custom:
        pool = []
      }
    }

    guard !needle.isEmpty else { return pool }
    return pool.filter { model in
      model.displayName.lowercased().contains(needle) ||
        model.id.lowercased().contains(needle) ||
        model.tagline.lowercased().contains(needle) ||
        workFreeModelMatchesSearch(model.id, needle: needle)
    }
  }

  /// For provider sections we split models by sub-provider (Anthropic vs
  /// OpenAI vs Google inside OpenCode, etc.) so the rendered list mirrors the
  /// desktop "sub-header per provider" layout. Search results collapse to a
  /// single flat list to match the desktop's search-active mode.
  private var groupedRows: [ModelPickerRowGroup] {
    if isSearching {
      return [ModelPickerRowGroup(id: "_search", title: nil, models: visibleModels)]
    }
    switch effectiveSelection {
    case .favorites, .recents:
      return [ModelPickerRowGroup(id: "_root", title: nil, models: visibleModels)]
    case .providerGroup, .free:
      return [ModelPickerRowGroup(id: "_root", title: nil, models: visibleModels)]
    case .custom:
      // The Custom pane renders presets, not model rows.
      return []
    }
  }

  private var providerTabs: [WorkModelProvider] {
    guard !isSearching else { return [] }
    if effectiveSelection == .free {
      // Sources are the Free page's tabs; one source needs none.
      guard scopedFreeGroups.count > 1 else { return [] }
      return scopedFreeGroups.map { WorkModelProvider(key: $0.source, displayName: $0.label, models: $0.models) }
    }
    guard case .providerGroup(let key, _) = effectiveSelection else { return [] }
    return catalog.first(where: { $0.key == key })?.providers.filter { !$0.models.isEmpty } ?? []
  }

  private func filteredProviders(for group: WorkModelCatalogGroup?) -> [WorkModelProvider] {
    guard let group else { return [] }
    let providers = group.providers.filter { !$0.models.isEmpty }
    guard providers.count > 1 else { return providers }
    let activeKey = selectedProviderTabKey
      ?? providers.first(where: { provider in provider.models.contains(where: { workModelIdsEquivalent($0.id, selectedModelId) }) })?.key
      ?? providers.first(where: { provider in provider.models.contains(where: { $0.isAvailable }) })?.key
      ?? providers.first?.key
    guard let activeKey else { return providers }
    return providers.filter { $0.key == activeKey }
  }

  private func catalogGroupContaining(modelId: String) -> String? {
    for group in catalog {
      for provider in group.providers {
        if provider.models.contains(where: { workModelIdsEquivalent($0.id, modelId) }) {
          return group.key
        }
      }
    }
    return nil
  }

  private func runtimeProvider(for model: WorkModelOption) -> String {
    if let group = catalog.first(where: { group in
      group.providers.contains { provider in
        provider.models.contains { $0.id == model.id }
      }
    }) {
      if group.key == "lmstudio" || group.key == "ollama" {
        return "opencode"
      }
      return group.key
    }
    let fallback = workModelCatalogGroupKey(for: model.id, currentProvider: currentProvider)
    return fallback == "lmstudio" || fallback == "ollama" ? "opencode" : fallback
  }

  private func groupLabel(_ group: WorkModelCatalogGroup) -> String {
    group.displayName
  }

  // MARK: Subviews

  @ViewBuilder
  private var topControlBar: some View {
    HStack(spacing: 10) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .font(.subheadline)
          .foregroundStyle(ADEColor.textMuted)
        TextField("Search models…", text: $searchText)
          .textFieldStyle(.plain)
          .font(.subheadline)
          .foregroundStyle(ADEColor.textPrimary)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
        if !searchText.isEmpty {
          Button {
            searchText = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
              .font(.subheadline)
              .foregroundStyle(ADEColor.textMuted)
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Clear search")
        }
      }
      .padding(.horizontal, 12)
      .frame(height: 36)
      .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

      Button {
        dismiss()
      } label: {
        ADEKitCircleIcon(systemImage: "xmark")
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 14)
    .padding(.top, 12)
    .padding(.bottom, 8)
  }

  @ViewBuilder
  private var currentModelBar: some View {
    ModelPickerCurrentModelBar(
      model: selectedModel,
      provider: selectedModel.map(runtimeProvider(for:)) ?? selectedRuntimeProvider,
      reasoningEffort: selectedReasoningEffort,
      fastModeEnabled: selectedCodexFastMode
    )
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
  }

  @ViewBuilder
  private var loadingState: some View {
    VStack(spacing: 12) {
      Spacer(minLength: 24)
      ProgressView()
        .tint(ADEColor.accent)
      Text(cloudCatalog == nil ? "Loading models from the paired machine…" : "Loading \(Brand.cloudName)’s models…")
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
      Spacer(minLength: 24)
    }
    .frame(maxWidth: .infinity)
  }

  private func cloudCatalogErrorState(_ message: String) -> some View {
    catalogErrorState(title: "Couldn't load \(Brand.cloudName)'s models.", message: message)
  }

  private func catalogErrorState(title: String, message: String) -> some View {
    VStack(spacing: 12) {
      Spacer(minLength: 24)
      Image(systemName: "exclamationmark.icloud")
        .font(.title3.weight(.semibold))
        .foregroundStyle(ADEColor.textMuted)
      Text(title)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
      Text(message)
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
      Button("Retry") {
        Task { await loadLiveCatalog() }
      }
      .buttonStyle(.bordered)
      .tint(ADEColor.accent)
      Spacer(minLength: 24)
    }
    .frame(maxWidth: .infinity)
  }

  @ViewBuilder
  private var catalogEmptyState: some View {
    let piSelected = providerFamilyKey(currentProvider) == "pi"
    VStack(spacing: 12) {
      Spacer(minLength: 24)
      Image(systemName: piSelected ? "terminal.fill" : "tray")
        .font(.title3.weight(.semibold))
        .foregroundStyle(piSelected ? providerTint("pi") : ADEColor.textMuted)
      Text(piSelected ? "No Pi models are available yet." : "No models are currently available.")
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
      Text(piSelected
        ? "Use Pi’s native /login or configure a Pi provider on the paired machine, then reopen the picker."
        : "Connect a provider on the paired machine or load a local model provider, then reopen the picker.")
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
      Spacer(minLength: 24)
    }
    .frame(maxWidth: .infinity)
  }

  /// The machine's saved Custom harnesses, drawn like model rows. Selecting one
  /// hands the preset id to the caller's launch, which the host resolves
  /// against its own key and config stores — the secret never leaves the
  /// machine.
  @ViewBuilder
  private var customHarnessPane: some View {
    let presets = visibleHarnessPresets
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 6) {
        if presets.isEmpty {
          VStack(spacing: 8) {
            WorkCustomToolMark(size: 22)
              .opacity(0.85)
            Text(isSearching ? "No custom harnesses match." : "No custom harnesses on this machine.")
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(ADEColor.textPrimary)
            Text("Create one on the paired machine in Settings → Custom providers.")
              .font(.footnote)
              .foregroundStyle(ADEColor.textSecondary)
              .multilineTextAlignment(.center)
          }
          .frame(maxWidth: .infinity)
          .padding(.top, 28)
          .padding(.horizontal, 24)
        } else {
          ADESettingsRows {
            ForEach(presets) { preset in
              customHarnessRow(preset)
            }
          }
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  @ViewBuilder
  private func customHarnessRow(_ preset: SyncMachineInventoryPreset) -> some View {
    let harnessLabel = workHarnessPresetBodyLabel(preset.harness)
    let modelLabel = workPrettyModelNameFromId(preset.model) ?? preset.model
    let isSelected = preset.id == selectedPresetId
    Button {
      guard preset.bound else { return }
      onSelectPreset?(preset)
      dismiss()
    } label: {
      HStack(spacing: 10) {
        WorkHarnessPresetMark(logo: preset.logo, accentColor: preset.accentColor, size: 22)
        VStack(alignment: .leading, spacing: 2) {
          Text(preset.name)
            .font(.subheadline.weight(isSelected ? .semibold : .medium))
            .foregroundStyle(preset.bound ? ADEColor.textPrimary : ADEColor.textMuted)
            .lineLimit(1)
          Text("\(harnessLabel) · \(modelLabel)")
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(1)
        }
        Spacer(minLength: 6)
        if !preset.bound {
          Text("Set up on the machine")
            .font(.caption2)
            .foregroundStyle(ADEColor.warning)
            .lineLimit(1)
        } else if isSelected {
          Image(systemName: "checkmark")
            .font(.caption.weight(.bold))
            .foregroundStyle(ADEColor.accent)
        } else {
          Image(systemName: "chevron.right")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isSelected ? ADEColor.accent.opacity(0.08) : Color.clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(ADEKitRowButtonStyle(dimsWhenDisabled: false))
    .disabled(!preset.bound)
    .accessibilityLabel(
      "\(preset.name), \(harnessLabel), \(modelLabel)"
        + (preset.bound ? "" : ", unavailable on this machine")
    )
    .accessibilityHint(preset.bound ? "Starts the chat with this custom harness." : "")
  }

  private var selectedModel: WorkModelOption? {
    modelById.first(where: { workModelIdsEquivalent($0.key, selectedModelId) })?.value
  }

  // MARK: Behavior

  @MainActor
  private func loadLiveCatalog() async {
    if var cloudCatalog {
      if cloudCatalog.providers.isEmpty {
        let launches = AccountCloudLaunchStore.shared
        cloudCatalogError = nil
        isLoadingCatalog = true
        await launches.loadCatalogIfNeeded(using: syncService)
        isLoadingCatalog = false
        guard !Task.isCancelled else { return }
        if let loaded = launches.catalog {
          cloudCatalog = loaded
        } else {
          cloudCatalogError = launches.catalogError ?? "Check your connection, then try again."
        }
      }
      cloudFreeEntries = workCloudFreeEntries(cloudCatalog)
      setHostGroups(workModelCatalogGroups(cloudCatalog: cloudCatalog))
      return
    }
    isLoadingCatalog = true
    defer { isLoadingCatalog = false }

    if commandScope == .project, !catalogOffPrimary, rawCatalogGroups == nil, let cached = syncService.cachedChatModelCatalog() {
      apply(hostCatalog: cached)
    }

    machineCatalogError = nil
    do {
      let hostCatalog = try await modelCatalog(mode: "cached")
      guard !Task.isCancelled else { return }
      apply(hostCatalog: hostCatalog)
    } catch {
      guard !Task.isCancelled else { return }
      if catalogOffPrimary { machineCatalogError = error.localizedDescription }
    }
  }

  /// Reads the chat machine's free-models status. A machine with nothing
  /// signed in moves the picker to the Free page, unless the person already
  /// picked a rail entry.
  @MainActor
  private func loadFreeStatus() async {
    guard let host = freeModelsHost else {
      freeStatus = nil
      return
    }
    let status = await WorkFreeModelsStatusStore.shared.status(for: host)
    guard !Task.isCancelled else { return }
    freeStatus = status
    // Also with no main catalog: the Free page then is the only page.
    if status?.nothingSignedIn == true, !userPickedRail, showsFreeEntry {
      selection = .free
    }
  }

  /// Runs while the Free page shows with nothing listed.
  private var freeSetupTaskKey: String {
    let empty = effectiveSelection == .free && scopedFreeGroups.isEmpty && !isSearching
    return empty ? "free-empty:\(freeModelsHost.map { WorkFreeModelsStatusStore.key(for: $0) } ?? "")" : "free-listed"
  }

  @MainActor
  private func checkFreeSetupIfNeeded() async {
    guard effectiveSelection == .free, scopedFreeGroups.isEmpty, !isSearching else {
      return
    }
    switch freeSetup.phase {
    case .idle, .unsupported:
      await freeSetup.check(host: freeModelsHost, onReady: refreshFreeCatalog)
    default:
      break
    }
  }

  /// OpenCode is ready on the machine: read its models now, not when the
  /// cached catalog next goes stale.
  @MainActor
  private func refreshFreeCatalog() async {
    guard cloudCatalog == nil else { return }
    freeCatalogRefreshing = true
    defer { freeCatalogRefreshing = false }
    if separateFreeModelsHost != nil {
      await loadSeparateFreeCatalog(mode: "force", refreshProvider: "opencode")
    } else if let fresh = try? await modelCatalog(mode: "force", refreshProvider: "opencode") {
      apply(hostCatalog: fresh)
    }
    // The New Chat page tries its free default again with the new list.
    if let host = freeModelsHost {
      WorkFreeModelsStatusStore.shared.freeCatalogDidRefresh(for: host)
    }
  }

  /// Reads the free machine's catalog when it is not the main catalog's
  /// machine. A failed read keeps what the page lists now.
  @MainActor
  private func loadSeparateFreeCatalog(mode: String, refreshProvider: String? = nil) async {
    guard let host = separateFreeModelsHost else {
      freeHostCatalogGroups = nil
      return
    }
    let key = WorkFreeModelsStatusStore.key(for: host)
    guard let hostCatalog = await workModelCatalog(on: host, mode: mode, refreshProvider: refreshProvider),
          !Task.isCancelled, freeModelsHostKey == key else { return }
    freeHostCatalogGroups = workModelCatalogGroups(
      hostCatalog: hostCatalog,
      currentModelId: currentModelId,
      currentProvider: currentProvider
    )
    rescopeCatalog()
  }

  @MainActor
  /// Groups whose models the host reads from the provider itself
  /// (`AgentChatModelCatalogRefreshProvider`); Claude and Codex always list.
  static let refreshableGroupKeys = [
    "opencode", "cursor", "droid", "pi", "muse", "qwen", "kimi", "grok",
    "copilot", "devin", "antigravity", "lmstudio", "ollama",
  ]

  private func refreshCatalog(for groupKey: String) async {
    guard cloudCatalog == nil, Self.refreshableGroupKeys.contains(groupKey) else { return }
    let refreshProvider = groupKey
    do {
      let hostCatalog = try await modelCatalog(mode: "refresh-stale", refreshProvider: refreshProvider)
      guard !Task.isCancelled else { return }
      apply(hostCatalog: hostCatalog)
      if hostCatalog.stale == true {
        let freshCatalog = try await modelCatalog(mode: "force", refreshProvider: refreshProvider)
        guard !Task.isCancelled else { return }
        apply(hostCatalog: freshCatalog)
      }
    } catch {
      // Keep stale catalog visible.
    }
  }

  @MainActor
  private func apply(hostCatalog: AgentChatModelCatalog) {
    setHostGroups(workModelCatalogGroups(
      hostCatalog: hostCatalog,
      currentModelId: currentModelId,
      currentProvider: currentProvider
    ))
  }

  private func modelCatalog(
    mode: String,
    refreshProvider: String? = nil
  ) async throws -> AgentChatModelCatalog {
    let cursorSource = cursorCatalogSource(for: refreshProvider)
    if commandScope == .personal {
      return try await syncService.getPersonalChatModelCatalog(
        mode: mode,
        refreshProvider: refreshProvider,
        cursorSource: cursorSource,
        machineKey: personalMachineKey
      )
    }
    if catalogOffPrimary {
      guard case .host(let host) = catalogMachine else {
        throw NSError(domain: "ADE", code: 14, userInfo: [NSLocalizedDescriptionKey: "That computer isn't connected. Connect it, then try again."])
      }
      guard let catalog = await workModelCatalog(on: host, mode: mode, refreshProvider: refreshProvider) else {
        throw NSError(domain: "ADE", code: 14, userInfo: [NSLocalizedDescriptionKey: "That computer's models could not be read. Try again."])
      }
      return catalog
    }
    return try await syncService.getChatModelCatalog(
      mode: mode,
      refreshProvider: refreshProvider,
      cursorSource: cursorSource
    )
  }

  @MainActor
  private func openClaudeLoginTerminal() async {
    guard !claudeLoginBusy else { return }
    claudeLoginBusy = true
    claudeLoginError = nil
    defer { claudeLoginBusy = false }

    do {
      if claudeLoginLane == nil {
        fallbackLoginLanes = try await syncService.fetchLanes(includeArchived: false)
      }
      guard let lane = claudeLoginLane else {
        claudeLoginError = "No active lane is available."
        return
      }
      let result = try await syncService.startClaudeLoginTerminal(laneId: lane.id)
      let sessionId = result.session?.id ?? result.sessionId
      syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(sessionId: sessionId)
      dismiss()
    } catch {
      claudeLoginError = error.localizedDescription
    }
  }

  @MainActor
  private func openPiLoginTerminal() async {
    guard !piLoginBusy else { return }
    piLoginBusy = true
    piLoginError = nil
    defer { piLoginBusy = false }

    do {
      if piLoginLane == nil {
        fallbackLoginLanes = try await syncService.fetchLanes(includeArchived: false)
      }
      guard let lane = piLoginLane else {
        piLoginError = "No active lane is available."
        return
      }
      // Pi owns its OAuth/device-code exchange. ADE only opens the native Pi
      // CLI and sends `/login` through the paired PTY; credentials stay in
      // the user's Pi profile on the desktop.
      let result = try await syncService.startPiLoginTerminal(laneId: lane.id)
      let sessionId = result.session?.id ?? result.sessionId
      syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(sessionId: sessionId)
      dismiss()
    } catch {
      piLoginError = error.localizedDescription
    }
  }

  /// An ADE Free Model the GitHub rule holds: its sheet opens (the lock,
  /// then the consent once unlocked) and nothing is picked.
  /// In a chat that reports to its parent, an ADE Free Model says why and
  /// opens no sheet.
  private func opensFreeModelsLock(_ model: WorkModelOption) -> Bool {
    if adeFreeModelsBlockedInChat, workIsAdeFreeModel(model.id) {
      blockedFreeModelNotice = true
      return true
    }
    guard workIsAdeFreeModel(model.id), accountStore.account?.freeModels?.isLocked(model.id) == true else { return false }
    consentModel = model
    return true
  }

  private func select(model: WorkModelOption, consentConfirmed: Bool = false) {
    guard model.isAvailable, !opensFreeModelsLock(model) else { return }
    // An ADE Free Model shows sponsored cards in its chats: the one-time sheet
    // comes first, and the model is not picked until the person agrees.
    if workIsAdeFreeModel(model.id), !consentConfirmed, accountStore.account?.freeModels?.granted != true {
      consentModel = model
      return
    }

    selectedModelId = model.id
    selectedRuntimeProvider = runtimeProvider(for: model)

    if commandScope == .project { picker.pushRecent(model.id, syncService: syncService) }
    emitSelection(model)
  }

  private func select(reasoningEffort: String, for model: WorkModelOption) {
    guard model.isAvailable, !opensFreeModelsLock(model) else { return }
    if !workModelIdsEquivalent(model.id, selectedModelId) {
      selectedModelId = model.id
      selectedRuntimeProvider = runtimeProvider(for: model)
    }
    selectedReasoningEffort = reasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if commandScope == .project { picker.pushRecent(model.id, syncService: syncService) }
    emitSelection(model)
  }

  private func select(fastMode enabled: Bool, for model: WorkModelOption) {
    guard model.isAvailable, !opensFreeModelsLock(model) else { return }
    if !workModelIdsEquivalent(model.id, selectedModelId) {
      selectedModelId = model.id
      selectedRuntimeProvider = runtimeProvider(for: model)
    }
    selectedCodexFastMode = enabled
    if commandScope == .project { picker.pushRecent(model.id, syncService: syncService) }
    emitSelection(model)
  }

  private func select(copilotContextTier tier: String, for model: WorkModelOption) {
    guard model.isAvailable else { return }
    if !workModelIdsEquivalent(model.id, selectedModelId) {
      selectedModelId = model.id
      selectedRuntimeProvider = runtimeProvider(for: model)
    }
    selectedCopilotContextTier = workCopilotContextTier(tier)
    emitSelection(model)
  }

  private func select(copilotAutoTier tier: String, for model: WorkModelOption) {
    guard model.isAvailable else { return }
    if !workModelIdsEquivalent(model.id, selectedModelId) {
      selectedModelId = model.id
      selectedRuntimeProvider = runtimeProvider(for: model)
    }
    selectedCopilotAutoTier = tier
    emitSelection(model)
  }

  private func emitSelection(_ model: WorkModelOption) {
    let normalizedEffort = selectedReasoningEffort
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    let effortPayload = normalizedEffort.isEmpty ? nil : normalizedEffort
    // The tiers go out first, so a parent that dismisses on `onSelect` already holds them.
    if providerFamilyKey(runtimeProvider(for: model)) == "copilot" {
      onSelectCopilotTiers?(selectedCopilotContextTier, selectedCopilotAutoTier)
    }
    onSelect(
      model,
      effortPayload,
      runtimeProvider(for: model),
      selectedCodexFastMode
    )
  }
}

// MARK: - Rail

enum ModelPickerRailSelection: Equatable {
  case favorites
  case recents
  /// Every free model on the chat's machine (`WorkFreeModels.swift`).
  case free
  case providerGroup(key: String, label: String)
  /// The machine's saved Custom harnesses (`account.getMachineInventory`).
  /// Only offered when the surface can launch one.
  case custom

  static func == (lhs: ModelPickerRailSelection, rhs: ModelPickerRailSelection) -> Bool {
    switch (lhs, rhs) {
    case (.favorites, .favorites): return true
    case (.recents, .recents): return true
    case (.free, .free): return true
    case (.custom, .custom): return true
    case (.providerGroup(let lk, _), .providerGroup(let rk, _)): return lk == rk
    default: return false
    }
  }
}

enum ModelPickerRailEntry: Identifiable, Equatable {
  case favorites
  case recents
  case free
  case providerGroup(key: String, label: String)
  case custom

  var id: String {
    switch self {
    case .favorites: return "_favorites"
    case .recents: return "_recents"
    case .free: return "_free"
    case .providerGroup(let key, _): return "provider:\(key)"
    case .custom: return "_custom"
    }
  }

  var selection: ModelPickerRailSelection {
    switch self {
    case .favorites: return .favorites
    case .recents: return .recents
    case .free: return .free
    case .providerGroup(let key, let label): return .providerGroup(key: key, label: label)
    case .custom: return .custom
    }
  }

  var isProviderGroup: Bool {
    if case .providerGroup = self { return true }
    return false
  }
}

struct ModelPickerRail: View {
  let entries: [ModelPickerRailEntry]
  let selected: ModelPickerRailSelection
  let favoritesCount: Int
  let recentsCount: Int
  let onSelect: (ModelPickerRailSelection) -> Void

  var body: some View {
    ScrollView(.vertical, showsIndicators: false) {
      VStack(alignment: .center, spacing: 4) {
        ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
          if index > 0, entry.isProviderGroup, !entries[index - 1].isProviderGroup {
            Divider()
              .overlay(ADEColor.glassBorder.opacity(0.8))
              .frame(width: 28)
              .padding(.vertical, 2)
          }
          railButton(entry)
        }
      }
      .padding(.vertical, 8)
      .padding(.horizontal, 5)
    }
    .frame(width: 60)
  }

  @ViewBuilder
  private func railButton(_ entry: ModelPickerRailEntry) -> some View {
    let isActive = entry.selection == selected
    Button {
      onSelect(entry.selection)
    } label: {
      ZStack(alignment: .topTrailing) {
        railIcon(for: entry, isActive: isActive)
          .frame(maxWidth: .infinity, minHeight: 44)
          .background {
            if isActive {
              RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(ADEKit.surface)
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(ADEKit.edge, lineWidth: 0.75))
            }
          }
        if let badge = badgeCount(for: entry), badge > 0 {
          Text("\(badge)")
            .font(.adeMono(9, weight: .medium))
            .foregroundStyle(ADEColor.textMuted)
            .padding(.top, 3)
            .padding(.trailing, 4)
        }
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(accessibilityLabel(for: entry))
    .accessibilityAddTraits(isActive ? .isSelected : [])
  }

  private func badgeCount(for entry: ModelPickerRailEntry) -> Int? {
    switch entry {
    case .favorites: return favoritesCount
    case .recents: return recentsCount
    case .free, .providerGroup, .custom: return nil
    }
  }

  @ViewBuilder
  private func railIcon(for entry: ModelPickerRailEntry, isActive: Bool) -> some View {
    switch entry {
    case .favorites:
      Image(systemName: isActive ? "star.fill" : "star")
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(isActive ? ADEColor.warning : ADEColor.textSecondary)
    case .recents:
      Image(systemName: isActive ? "clock.fill" : "clock")
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(isActive ? ADEColor.textPrimary : ADEColor.textSecondary)
    case .free:
      Image(systemName: isActive ? "gift.fill" : "gift")
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(isActive ? ADEColor.success : ADEColor.textSecondary)
    case .providerGroup(let key, _):
      WorkProviderBareLogo(
        provider: workRailLogoProvider(for: key),
        fallbackSymbol: providerIcon(key),
        tint: providerTint(key),
        size: 18
      )
    case .custom:
      WorkCustomToolMark(size: 18)
        .frame(width: 18, height: 18)
        .opacity(isActive ? 1 : 0.85)
    }
  }

  private func accessibilityLabel(for entry: ModelPickerRailEntry) -> String {
    switch entry {
    case .favorites: return "Favorites (\(favoritesCount))"
    case .recents: return "Recents (\(recentsCount))"
    case .free: return "Free models"
    case .providerGroup(_, let label): return label
    case .custom: return "Custom"
    }
  }
}

// MARK: - Content pane

struct ModelPickerRowGroup: Identifiable {
  let id: String
  let title: String?
  let models: [WorkModelOption]
}

struct ModelPickerContentPane: View {
  let selection: ModelPickerRailSelection
  let isSearching: Bool
  let searchText: String
  let models: [WorkModelOption]
  let groupedRows: [ModelPickerRowGroup]
  let providerTabs: [WorkModelProvider]
  let selectedProviderTabKey: String?
  let selectedModelId: String
  let selectedReasoningEffort: String
  let selectedCodexFastMode: Bool
  let fastModeAllowed: Bool
  let favorites: [String]
  let isBusy: Bool
  let onSelect: (WorkModelOption) -> Void
  let onSelectReasoning: (WorkModelOption, String) -> Void
  let onToggleFastMode: (WorkModelOption, Bool) -> Void
  let selectedCopilotContextTier: String
  let selectedCopilotAutoTier: String?
  let copilotAutoTierPending: Bool
  let onToggleCopilotContext: (WorkModelOption, String) -> Void
  let onSelectCopilotAutoTier: (WorkModelOption, String) -> Void
  let onSelectProviderTab: (String) -> Void
  let onToggleFavorite: (String) -> Void
  let onClaudeLogin: (() -> Void)?
  let isClaudeLoginBusy: Bool
  let claudeLoginError: String?
  let onPiLogin: (() -> Void)?
  let isPiLoginBusy: Bool
  let piLoginError: String?
  /// The Free page's setup, shown while it lists nothing.
  var freeSetupPhase: WorkFreeModelsSetup.Phase = .idle
  var freeCatalogRefreshing = false
  var onGetFreeModels: () -> Void = {}
  var onRefreshFreeModels: () -> Void = {}
  /// A locked ADE Free Model's short line (`CloudFreeModelsLock.rowLine`); nil for every other row.
  var freeModelsLockLine: (WorkModelOption) -> String? = { _ in nil }
  /// Locked rows look unavailable (a chat that reports to its parent), not only locked.
  var freeModelsLockDimmed = false

  private var favoritesSet: Set<String> { Set(favorites) }

  private var catalogGroupKey: String? {
    if case .providerGroup(let key, _) = selection { return key }
    return nil
  }

  private var rowStyle: ModelPickerRowStyle {
    if isSearching { return .compact }
    switch selection {
    case .favorites, .recents:
      return .compact
    case .providerGroup, .free:
      return .detailed
    case .custom:
      return .compact
    }
  }

  private var showsClaudeLoginAction: Bool {
    guard onClaudeLogin != nil else { return false }
    let rows = groupedRows.flatMap(\.models)
    if case .providerGroup(let key, _) = selection {
      // The row's runtime group decides which sign-in fixes it. A Claude login
      // cannot make an OpenCode-routed row available, even when the model's
      // maker is Anthropic — and the brand rewrite made those rows report
      // "claude" as their provider.
      guard providerFamilyKey(key) == "claude" else { return false }
      return rows.contains { !$0.isAvailable }
    }
    return rows.contains { !$0.isAvailable && providerFamilyKey($0.provider) == "claude" }
  }

  private var showsPiLoginAction: Bool {
    guard onPiLogin != nil else { return false }
    let rows = groupedRows.flatMap(\.models)
    if case .providerGroup(let key, _) = selection, key == "pi" {
      return rows.contains { !$0.isAvailable }
    }
    return rows.contains {
      !$0.isAvailable && (providerFamilyKey($0.provider) == "pi" || $0.id.lowercased().hasPrefix("pi/"))
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      providerTabStrip
      if showsClaudeLoginAction {
        claudeLoginBanner
      }
      if showsPiLoginAction {
        piLoginBanner
      }
      Divider().overlay(ADEKit.rule)
      if groupedRows.allSatisfy({ $0.models.isEmpty }) {
        emptyState
      } else {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 14) {
            ForEach(groupedRows) { group in
              VStack(alignment: .leading, spacing: 7) {
                if let title = group.title {
                  ADEEyebrow(title)
                    .padding(.horizontal, 4)
                }
                // One kit panel per group: rows with hairlines, not a card each.
                ADESettingsRows {
                ForEach(group.models) { model in
                  ModelPickerListRow(
                    model: model,
                    style: rowStyle,
                    catalogGroupKey: catalogGroupKey,
                    isSelected: workModelIdsEquivalent(model.id, selectedModelId),
                    isFavorite: favoritesSet.contains(model.id),
                    isBusy: isBusy,
                    selectedReasoningEffort: selectedReasoningEffort,
                    selectedCodexFastMode: selectedCodexFastMode,
                fastModeAllowed: fastModeAllowed,
                    onSelect: { onSelect(model) },
                    onSelectReasoning: { effort in onSelectReasoning(model, effort) },
                    onToggleFastMode: { enabled in onToggleFastMode(model, enabled) },
                    selectedCopilotContextTier: selectedCopilotContextTier,
                    selectedCopilotAutoTier: selectedCopilotAutoTier,
                    copilotAutoTierPending: copilotAutoTierPending,
                    onToggleCopilotContext: { tier in onToggleCopilotContext(model, tier) },
                    onSelectCopilotAutoTier: { tier in onSelectCopilotAutoTier(model, tier) },
                    onToggleFavorite: { onToggleFavorite(model.id) },
                    onClaudeLogin: onClaudeLogin,
                    isClaudeLoginBusy: isClaudeLoginBusy,
                    onPiLogin: onPiLogin,
                    isPiLoginBusy: isPiLoginBusy,
                    lockLine: freeModelsLockLine(model),
                    lockDimmed: freeModelsLockDimmed
                  )
                }
                }
              }
            }
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 10)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  @ViewBuilder
  private var providerTabStrip: some View {
    if providerTabs.count > 1 {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 2) {
          ForEach(providerTabs) { provider in
            let selected = provider.key == activeProviderTabKey
            Button {
              onSelectProviderTab(provider.key)
            } label: {
              Text(provider.displayName)
                .font(.system(size: 12.5, weight: selected ? .semibold : .medium))
                .foregroundStyle(selected ? ADEColor.textPrimary : ADEColor.textSecondary)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(minHeight: 28)
                .background {
                  if selected {
                    ADEKitSegmentThumb()
                  }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
          }
        }
        .adeKitSegmentTrack()
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
      }
    }
  }

  private var activeProviderTabKey: String? {
    selectedProviderTabKey
      ?? providerTabs.first(where: { tab in
        tab.models.contains { workModelIdsEquivalent($0.id, selectedModelId) }
      })?.key
      ?? providerTabs.first(where: { tab in
        tab.models.contains(where: { $0.isAvailable })
      })?.key
      ?? providerTabs.first?.key
  }

  @ViewBuilder
  private var claudeLoginBanner: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .center, spacing: 10) {
        WorkProviderBareLogo(
          provider: "claude",
          fallbackSymbol: providerIcon("claude"),
          tint: providerTint("claude"),
          size: 18
        )
        VStack(alignment: .leading, spacing: 2) {
          Text("Claude is signed out")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text("Finish sign-in in a terminal.")
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 8)
        Button {
          onClaudeLogin?()
        } label: {
          HStack(spacing: 6) {
            if isClaudeLoginBusy {
              ProgressView()
                .controlSize(.small)
                .tint(ADEColor.textPrimary)
            } else {
              Image(systemName: "arrow.right.circle.fill")
                .font(.caption.weight(.bold))
            }
            Text("Login to Claude")
              .font(.caption.weight(.bold))
              .lineLimit(1)
          }
        }
        .buttonStyle(ADEKitButtonStyle(prominent: true))
        .disabled(isClaudeLoginBusy)
        .accessibilityLabel("Login to Claude")
      }
      if let claudeLoginError, !claudeLoginError.isEmpty {
        Text(claudeLoginError)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .adeKitCard(padding: 12)
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
  }

  @ViewBuilder
  private var piLoginBanner: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .center, spacing: 10) {
        WorkProviderBareLogo(
          provider: "pi",
          fallbackSymbol: providerIcon("pi"),
          tint: providerTint("pi"),
          size: 18
        )
        VStack(alignment: .leading, spacing: 2) {
          Text("Pi is signed out")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text("Finish sign-in on the machine.")
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 8)
        Button {
          onPiLogin?()
        } label: {
          HStack(spacing: 6) {
            if isPiLoginBusy {
              ProgressView()
                .controlSize(.small)
                .tint(ADEColor.textPrimary)
            } else {
              Image(systemName: "arrow.right.circle.fill")
                .font(.caption.weight(.bold))
            }
            Text("Open Pi /login")
              .font(.caption.weight(.bold))
              .lineLimit(1)
          }
        }
        .buttonStyle(ADEKitButtonStyle(prominent: true))
        .disabled(isPiLoginBusy)
        .accessibilityLabel("Open Pi native login")
      }
      if let piLoginError, !piLoginError.isEmpty {
        Text(piLoginError)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .adeKitCard(padding: 12)
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
  }

  @ViewBuilder
  private var header: some View {
    ZStack {
      HStack(spacing: 7) {
        headerLeadingIcon
        Text(headerTitle)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
      }

      if !models.isEmpty {
        HStack {
          Spacer()
          Text("\(models.count)")
            .font(.adeMono(11))
            .foregroundStyle(ADEColor.textMuted)
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 10)
    .padding(.bottom, 8)
  }

  @ViewBuilder
  private var headerLeadingIcon: some View {
    if isSearching {
      Image(systemName: "magnifyingglass")
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textSecondary)
    } else {
      switch selection {
      case .favorites:
        Image(systemName: "star.fill")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.warning)
      case .recents:
        Image(systemName: "clock.fill")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textSecondary)
      case .free:
        Image(systemName: "gift.fill")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.success)
      case .providerGroup(let key, _):
        WorkProviderBareLogo(
          provider: workRailLogoProvider(for: key),
          fallbackSymbol: providerIcon(key),
          tint: providerTint(key),
          size: 16
        )
      case .custom:
        Image(systemName: "slider.horizontal.3")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textSecondary)
      }
    }
  }

  private var headerTitle: String {
    if isSearching {
      let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
      return "Search · \"\(trimmed)\""
    }
    switch selection {
    case .favorites: return "Favorites"
    case .recents: return "Recents"
    case .free: return "Free"
    case .providerGroup(_, let label): return label
    case .custom: return "Custom"
    }
  }

  @ViewBuilder
  private var emptyState: some View {
    if selection == .free && !isSearching {
      WorkFreeModelsSetupPane(
        phase: freeSetupPhase,
        isRefreshingCatalog: freeCatalogRefreshing,
        onGet: onGetFreeModels,
        onRefresh: onRefreshFreeModels
      )
    } else {
      plainEmptyState
    }
  }

  @ViewBuilder
  private var plainEmptyState: some View {
    VStack(spacing: 8) {
      Spacer(minLength: 24)
      Image(systemName: emptyImage)
        .font(.title3.weight(.semibold))
        .foregroundStyle(ADEColor.textMuted)
      Text(emptyTitle)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
      Text(emptyHint)
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 24)
      Spacer(minLength: 24)
    }
    .frame(maxWidth: .infinity)
  }

  private var emptyImage: String {
    if isSearching { return "magnifyingglass" }
    switch selection {
    case .favorites: return "star"
    case .recents: return "clock"
    case .free: return "gift"
    case .providerGroup(let key, _): return providerFamilyKey(key) == "pi" ? "terminal.fill" : "cpu"
    case .custom: return "slider.horizontal.3"
    }
  }

  private var emptyTitle: String {
    if isSearching { return "No models match this search." }
    switch selection {
    case .favorites: return "No favorites yet."
    case .recents: return "No recent models."
    case .free: return "No free models."
    case .providerGroup(let key, _):
      return providerFamilyKey(key) == "pi" ? "No Pi models are available." : "No models in this provider."
    case .custom: return "No custom harnesses."
    }
  }

  private var emptyHint: String {
    if isSearching {
      return "Try a different name, family, or model id."
    }
    switch selection {
    case .favorites:
      return "Tap the star on any model to pin it here. Favorites sync across your \(Brand.name) account."
    case .recents:
      return "Models you pick here will appear in the recents list, on every paired surface."
    case .free:
      return "Free models need no account or key."
    case .providerGroup(let key, _):
      if providerFamilyKey(key) == "pi" {
        return "Use Pi’s native /login or configure a local Pi provider on the paired machine, then refresh."
      }
      return "Sign in to this provider on the paired machine to load its models."
    case .custom:
      return "Create a custom harness on the paired machine in Settings → Custom providers."
    }
  }
}

// MARK: - Row

enum ModelPickerRowStyle {
  case compact
  case detailed
}

// Deliberately NOT `Equatable` / `.equatable()`. Rows render inside a `LazyVStack`,
// so only the handful of visible rows ever diff and skipping that work saves close
// to nothing. It is not free, either: when `EquatableView`'s `==` returns true
// SwiftUI keeps the installed view value, including its captured closures, and those
// close over this view's `let`s (`currentModelId`, `lanes`, `onSelect`) and, through
// `onSelect`, over the presenting view's state. A sync update arriving while the
// sheet is open would then be invisible to a tapped row.
struct ModelPickerListRow: View {
  let model: WorkModelOption
  let style: ModelPickerRowStyle
  let catalogGroupKey: String?
  let isSelected: Bool
  let isFavorite: Bool
  let isBusy: Bool
  let selectedReasoningEffort: String
  let selectedCodexFastMode: Bool
  var fastModeAllowed: Bool = true
  let onSelect: () -> Void
  let onSelectReasoning: (String) -> Void
  let onToggleFastMode: (Bool) -> Void
  var selectedCopilotContextTier: String = "default"
  var selectedCopilotAutoTier: String? = nil
  var copilotAutoTierPending: Bool = false
  var onToggleCopilotContext: (String) -> Void = { _ in }
  var onSelectCopilotAutoTier: (String) -> Void = { _ in }
  let onToggleFavorite: () -> Void
  let onClaudeLogin: (() -> Void)?
  let isClaudeLoginBusy: Bool
  let onPiLogin: (() -> Void)?
  let isPiLoginBusy: Bool
  /// A locked ADE Free Model: a small lock and this line under its name.
  /// Still tappable: the tap opens the lock sheet, never picks it.
  var lockLine: String? = nil
  /// The locked row is not offered in this chat: greyed and read as
  /// unavailable, and still tappable so the tap can say why.
  var lockDimmed = false

  /// Drawn and read as available: neither unavailable nor a dimmed lock.
  private var looksAvailable: Bool {
    model.isAvailable && !(lockDimmed && lockLine != nil)
  }

  private var isHighlighted: Bool {
    isSelected
  }

  private var rowLogoProvider: String {
    workModelRowLogoProvider(for: model, catalogGroupKey: catalogGroupKey)
  }

  private var supportedTiers: [String] {
    var seen = Set<String>()
    return model.reasoningEfforts.compactMap { effort in
      let tier = effort.effort.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      guard !tier.isEmpty, seen.insert(tier).inserted else { return nil }
      return tier
    }
  }

  private var showsClaudeLoginAction: Bool {
    !model.isAvailable && providerFamilyKey(model.provider) == "claude" && onClaudeLogin != nil
  }

  private var showsPiLoginAction: Bool {
    !model.isAvailable
      && (providerFamilyKey(model.provider) == "pi" || model.id.lowercased().hasPrefix("pi/"))
      && onPiLogin != nil
  }

  /// The caption under the name: a Pi model's context, or Copilot's facts.
  private var modelCaption: String? {
    workPiModelContextLabel(for: model) ?? model.copilotFacts
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        onSelect()
      } label: {
        Group {
          switch style {
          case .compact:
            compactHeaderRow
          case .detailed:
            detailedHeaderRow
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(isBusy || !model.isAvailable)

      if isHighlighted && shouldShowSelectedControls {
        VStack(alignment: .leading, spacing: 8) {
          if isCopilotAutoRow {
            copilotAutoProfilePills
          } else if !supportedTiers.isEmpty {
            reasoningPills(tiers: supportedTiers)
            if selectedReasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "ultra" {
              ultraReasoningWarning
            }
          }
          if supportsCopilotContextToggle {
            copilotContextToggle
          }
          if model.supportsCodexFastMode {
            fastModeToggle
          }
        }
        .padding(.top, style == .detailed ? 8 : 6)
      }

      if showsClaudeLoginAction {
        claudeLoginButton
          .padding(.top, style == .detailed ? 7 : 5)
      }
      if showsPiLoginAction {
        piLoginButton
          .padding(.top, style == .detailed ? 7 : 5)
      }
    }
    .padding(.leading, style == .compact ? 6 : 12)
    .padding(.trailing, style == .compact ? 12 : 6)
    .padding(.vertical, 8)
    // A row in the group's panel; the accent tints only the selected one.
    .background(isHighlighted ? ADEColor.accent.opacity(0.08) : Color.clear)
    .contentShape(Rectangle())
  }

  private var shouldShowSelectedControls: Bool {
    !supportedTiers.isEmpty || model.supportsCodexFastMode || isCopilotAutoRow || supportsCopilotContextToggle
  }

  private var isCopilotAutoRow: Bool {
    workCopilotIsAutoModel(modelId: model.id, provider: model.provider)
  }

  /// A Copilot model whose catalog lists the long tier gets the context toggle.
  private var supportsCopilotContextToggle: Bool {
    providerFamilyKey(model.provider) == "copilot" && model.contextTiers.contains("long_context")
  }

  @ViewBuilder
  private var compactHeaderRow: some View {
    HStack(alignment: .center, spacing: 8) {
      favoriteButton
      WorkProviderBareLogo(
        provider: rowLogoProvider,
        fallbackSymbol: providerIcon(rowLogoProvider),
        tint: providerTint(rowLogoProvider),
        size: 18
      )
      VStack(alignment: .leading, spacing: 1) {
        WorkModelNameWithFreeBadge(modelId: model.id) {
          Text(model.displayName)
            .font(.system(size: 14.5, weight: isSelected ? .semibold : .medium))
            .foregroundStyle(looksAvailable ? ADEColor.textPrimary : ADEColor.textMuted)
            .lineLimit(1)
          if newerVersionName != nil {
            previousVersionTag
          }
        }
        if let modelCaption {
          Text(modelCaption)
            .font(.caption2.weight(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
        }
        if let lockLine {
          lockLineView(lockLine)
        }
      }
      Spacer(minLength: 4)
    }
    .accessibilityLabel(modelAccessibilityLabel)
  }

  @ViewBuilder
  private var detailedHeaderRow: some View {
    HStack(alignment: .center, spacing: 9) {
      WorkProviderBareLogo(
        provider: rowLogoProvider,
        fallbackSymbol: providerIcon(rowLogoProvider),
        tint: providerTint(rowLogoProvider),
        size: 20
      )
      VStack(alignment: .leading, spacing: 1) {
        WorkModelNameWithFreeBadge(modelId: model.id) {
          Text(model.displayName)
            .font(.system(size: 14.5, weight: isSelected ? .semibold : .medium))
            .foregroundStyle(looksAvailable ? ADEColor.textPrimary : ADEColor.textMuted)
            .lineLimit(1)
          if newerVersionName != nil {
            previousVersionTag
          }
        }
        if let modelCaption {
          Text(modelCaption)
            .font(.caption2.weight(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
        }
        if let lockLine {
          lockLineView(lockLine)
        }
      }
      Spacer(minLength: 6)
      favoriteButton
    }
    .accessibilityLabel(modelAccessibilityLabel)
  }

  private func lockLineView(_ line: String) -> some View {
    HStack(spacing: 4) {
      Image(systemName: "lock.fill")
        .font(.system(size: 9, weight: .semibold))
        .accessibilityHidden(true)
      Text(line)
        .lineLimit(1)
    }
    .font(.caption2.weight(.medium))
    .foregroundStyle(ADEColor.textSecondary)
  }

  /// An older version of a model the provider has replaced (ADE-300).
  private var newerVersionName: String? {
    workModelNewerVersionName(model.id)
  }

  /// The quiet tag beside an older version's name.
  private var previousVersionTag: some View {
    ADEKitTag(text: "Previous", tone: .neutral, keepsCase: true)
      .layoutPriority(1)
      .accessibilityHidden(true)
  }

  /// A free model's badge, wherever the row shows.
  private var freeEntry: WorkFreeModelEntry? {
    workFreeModelEntry(modelId: model.id)
  }

  private var modelAccessibilityLabel: String {
    [
      model.displayName,
      freeEntry?.badge.label,
      newerVersionName.map { "Previous version. \($0) is the newer version" },
      modelCaption,
      lockLine,
      looksAvailable ? "Available" : "Unavailable",
      isSelected ? "Selected" : nil,
    ]
      .compactMap { $0 }
      .joined(separator: ". ")
  }

  @ViewBuilder
  private var claudeLoginButton: some View {
    Button {
      onClaudeLogin?()
    } label: {
      HStack(spacing: 6) {
        if isClaudeLoginBusy {
          ProgressView()
            .controlSize(.small)
            .tint(ADEColor.textPrimary)
        } else {
          Image(systemName: "terminal.fill")
            .font(.caption.weight(.semibold))
        }
        Text("Login to Claude")
          .font(.caption.weight(.bold))
          .lineLimit(1)
      }
    }
    .buttonStyle(ADEKitButtonStyle())
    .disabled(isClaudeLoginBusy)
    .accessibilityLabel("Login to Claude")
  }

  @ViewBuilder
  private var piLoginButton: some View {
    Button {
      onPiLogin?()
    } label: {
      HStack(spacing: 6) {
        if isPiLoginBusy {
          ProgressView()
            .controlSize(.small)
            .tint(ADEColor.textPrimary)
        } else {
          Image(systemName: "terminal.fill")
            .font(.caption.weight(.semibold))
        }
        Text("Open Pi /login")
          .font(.caption.weight(.bold))
          .lineLimit(1)
      }
    }
    .buttonStyle(ADEKitButtonStyle())
    .disabled(isPiLoginBusy)
    .accessibilityLabel("Open Pi native login")
  }

  @ViewBuilder
  private var favoriteButton: some View {
    Button {
      onToggleFavorite()
    } label: {
      Image(systemName: isFavorite ? "star.fill" : "star")
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(isFavorite ? ADEColor.warning : ADEColor.textMuted.opacity(0.7))
        .frame(width: 30, height: 30)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(isFavorite ? "Remove from favorites" : "Add to favorites")
  }

  @ViewBuilder
  private func reasoningPills(tiers: [String]) -> some View {
    let normalizedCurrent = selectedReasoningEffort
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 2) {
        ForEach(tiers, id: \.self) { tier in
          let normalized = tier.lowercased()
          let isActiveTier = normalized == normalizedCurrent
          Button {
            onSelectReasoning(normalized)
          } label: {
            Text(reasoningLabel(for: tier))
              .font(.system(size: 12.5, weight: isActiveTier ? .semibold : .medium))
              .foregroundStyle(isActiveTier ? ADEColor.textPrimary : ADEColor.textSecondary)
              .lineLimit(1)
              .padding(.horizontal, 11)
              .frame(minHeight: 28)
              .background {
                if isActiveTier {
                  ADEKitSegmentThumb()
                }
              }
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(isBusy || !model.isAvailable)
          .accessibilityLabel("\(model.displayName) · reasoning \(reasoningLabel(for: tier))")
          .accessibilityAddTraits(isActiveTier ? .isSelected : [])
        }
      }
      .adeKitSegmentTrack()
    }
  }

  @ViewBuilder
  /// Copilot's Auto profiles, in place of the effort pills. Only one profile is
  /// active; a change the runtime has not confirmed yet says so under it.
  private var copilotAutoProfilePills: some View {
    let options = workCopilotAutoTierOptions(reported: model.copilotAutoTiers, selected: selectedCopilotAutoTier)
    let active = options.first { workCopilotAutoTierMatches(selectedCopilotAutoTier, $0.tier) }
    VStack(alignment: .leading, spacing: 4) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(options, id: \.tier) { option in
            let isActiveTier = option.tier == active?.tier
            Button {
              onSelectCopilotAutoTier(option.tier)
            } label: {
              Text(option.label)
                .font(.system(size: 12.5, weight: isActiveTier ? .semibold : .medium))
                .foregroundStyle(isActiveTier ? ADEColor.textPrimary : ADEColor.textSecondary)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .frame(minHeight: 28)
                .background(isActiveTier ? ADEColor.accent.opacity(0.14) : Color.clear, in: Capsule())
                .opacity(option.enabled ? 1 : 0.4)
            }
            .buttonStyle(.plain)
            .disabled(!option.enabled)
            .accessibilityLabel("\(model.displayName) · Auto profile \(option.label)")
            .accessibilityHint(option.enabled ? (option.multiPass ? "Several passes per message." : "") : (option.reason ?? "Not on this Copilot plan."))
            .accessibilityAddTraits(isActiveTier ? .isSelected : [])
          }
        }
      }
      if copilotAutoTierPending, selectedCopilotAutoTier != nil {
        Text("applies from the next message")
          .font(.system(size: 11.5))
          .foregroundStyle(ADEColor.textMuted)
      } else if active?.multiPass == true {
        Text("Several passes per message")
          .font(.system(size: 11.5))
          .foregroundStyle(ADEColor.textMuted)
      } else if let refused = options.first(where: { !$0.enabled }) {
        Text("\(refused.label): \(refused.reason ?? "not on this plan")")
          .font(.system(size: 11.5))
          .foregroundStyle(ADEColor.textMuted)
          .lineLimit(2)
      }
    }
  }

  /// The long-context toggle: the default window on one side, the long window on
  /// the other. Long context costs more per token, so the hint says so.
  private var copilotContextToggle: some View {
    HStack(spacing: 8) {
      ForEach(["default", "long_context"], id: \.self) { tier in
        let isActiveTier = selectedCopilotContextTier == tier
        Button {
          onToggleCopilotContext(tier)
        } label: {
          Text(workCopilotContextTierLabel(
            tier,
            contextWindow: model.contextWindow,
            longContextWindow: model.longContextWindow
          ))
            .font(.system(size: 12.5, weight: isActiveTier ? .semibold : .medium))
            .foregroundStyle(isActiveTier ? ADEColor.textPrimary : ADEColor.textSecondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(isActiveTier ? ADEColor.accent.opacity(0.14) : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(model.displayName) · context \(workCopilotContextTierLabel(tier, contextWindow: model.contextWindow, longContextWindow: model.longContextWindow))")
        .accessibilityHint(tier == "long_context" ? "Long context costs more per token." : "Default context window.")
        .accessibilityAddTraits(isActiveTier ? .isSelected : [])
      }
    }
  }

  private var fastModeToggle: some View {
    Toggle(isOn: Binding(
      get: { selectedCodexFastMode },
      set: { onToggleFastMode($0) }
    )) {
      HStack(spacing: 7) {
        Image(systemName: "bolt.fill")
          .font(.caption.weight(.bold))
          .foregroundStyle(selectedCodexFastMode ? ADEColor.warning : ADEColor.textMuted)
        Text("Fast mode")
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(ADEColor.textPrimary)
      }
    }
    .toggleStyle(.switch)
    .controlSize(.mini)
    .tint(ADEColor.accent)
    .disabled(isBusy || !model.isAvailable || !fastModeAllowed)
    .accessibilityLabel("Fast mode \(selectedCodexFastMode ? "on" : "off")")
  }

  private var ultraReasoningWarning: some View {
    Label {
      Text("Ultra delegates to multiple agents and can use limits faster.")
        .font(.caption2)
        .foregroundStyle(ADEColor.textMuted)
    } icon: {
      Image(systemName: "person.3.fill")
        .font(.caption2.weight(.semibold))
        .foregroundStyle(ADEColor.warning)
    }
    .accessibilityLabel("Ultra delegates to multiple agents and can use limits faster")
  }

  private func reasoningLabel(for tier: String) -> String {
    workReasoningEffortDisplayName(tier)
  }
}

struct ModelPickerCurrentModelBar: View {
  let model: WorkModelOption?
  let provider: String
  let reasoningEffort: String
  let fastModeEnabled: Bool

  private var logoProvider: String {
    model?.provider ?? provider
  }

  private var reasoningLabel: String {
    let effort = reasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines)
    return effort.isEmpty ? "Default" : workReasoningEffortDisplayName(effort)
  }

  var body: some View {
    HStack(spacing: 9) {
      WorkProviderBareLogo(
        provider: logoProvider,
        fallbackSymbol: providerIcon(logoProvider),
        tint: providerTint(logoProvider),
        size: 18
      )

      VStack(alignment: .leading, spacing: 2) {
        ADEEyebrow("Current model")
        WorkModelNameWithFreeBadge(modelId: model?.id) {
          Text(model?.displayName ?? "Pick a model")
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
        }
        if let model, let modelCaption = workPiModelContextLabel(for: model) ?? model.copilotFacts {
          Text(modelCaption)
            .font(.caption2.weight(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
        }
      }

      Spacer(minLength: 6)

      HStack(spacing: 6) {
        Text(reasoningLabel)
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)

        HStack(spacing: 3) {
          Image(systemName: "bolt.fill")
            .font(.system(size: 9, weight: .bold))
            .foregroundStyle(fastModeEnabled ? ADEColor.warning : ADEColor.textMuted)
          Text(fastModeStatusLabel)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(fastModeEnabled ? ADEColor.warning : ADEColor.textMuted)
        }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(
      [
        "Current model \(model?.displayName ?? "none")",
        model.flatMap { workPiModelContextLabel(for: $0) ?? $0.copilotFacts },
        "reasoning \(reasoningLabel)",
        fastModeAccessibilityLabel,
      ]
      .compactMap { $0 }
      .joined(separator: ", ")
    )
  }

  private var fastModeStatusLabel: String {
    if fastModeEnabled { return "Fast on" }
    if model?.supportsCodexFastMode == true { return "Fast off" }
    return "No fast"
  }

  private var fastModeAccessibilityLabel: String {
    if fastModeEnabled { return "fast mode on" }
    if model?.supportsCodexFastMode == true { return "fast mode off" }
    return "fast mode unavailable"
  }
}
