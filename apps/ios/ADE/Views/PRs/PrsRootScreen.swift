import SwiftUI
import UIKit

struct PRsTabView: View, Equatable {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.duoLayout) private var duoLayout
  /// Deliberately not observed: what the body draws arrives in `inputs`.
  let syncService: SyncService
  let machineFleet: MachineFleet
  /// PR ↔ lane links and lanes of the other machines holding this repository.
  @StateObject private var remotePrs = PrRemoteMachinesModel()
  /// Open PRs read straight from GitHub while the computer is not reachable.
  @StateObject private var directPrs = PrDirectPullsModel()
  @State private var directOpened: GitHubDirectPull?
  /// The repository read from GitHub the last time the tab showed.
  @State private var lastActiveDirectRepo: String?
  let isActive: Bool
  let inputs: PrsRootInputs

  nonisolated static func == (lhs: PRsTabView, rhs: PRsTabView) -> Bool {
    lhs.isActive == rhs.isActive && lhs.inputs == rhs.inputs
  }

  @State private var path = NavigationPath()
  /// The PR the Duo's inner display shows in its detail column. A selection,
  /// not a push: changing it replaces the detail instead of stacking.
  @State var duoSelectedPrId: String?
  @State private var prs: [PullRequestListItem] = []
  @State private var lanes: [LaneSummary] = []
  @State private var mobileSnapshot: PrMobileSnapshot?
  @State private var githubSnapshot: GitHubPrSnapshot?
  @State private var githubExternalHistoryLoaded = false
  @State private var githubHistoryPageLimit = 2
  // Set synchronously on the @MainActor before any awaited fetch so concurrent
  // callers (the `onChange` filter handler and the projection-reload `task`)
  // do not both pass the `!githubExternalHistoryLoaded` guard and issue
  // duplicate `fetchGitHubPullRequestSnapshot(includeExternalClosed: true)`
  // requests.
  @State private var isLoadingExternalHistory = false
  @State private var errorMessage: String?
  @State private var createPresented = false
  @State private var createInitialLaneId: String?
  @State private var refreshFeedbackToken = 0
  @State private var lastPrsLocalProjectionReload = Date.distantPast
  @State private var lastHandledPrsProjectionRevision: Int?
  @State private var lastPrsLiveSnapshotAttempt = Date.distantPast
  @State private var laneContextLaneId: String?
  @State private var prDetailRouteScopes: [String: PrDetailRouteScope] = [:]
  @State private var prDetailInitialTabs: [String: PrDetailTab] = [:]
  /// Memoized GitHub-list derivations (filter/sort/counts). Recomputed only
  /// when the snapshot or a filter input changes — see `recomputeGitHubDerived`
  /// — instead of on every `body` pass.
  @State private var githubDerived: PrGitHubDerivedList = .empty
  @State private var laneLinkRequest: PrGitHubLaneLinkRequest?
  @State private var autoMapRequest: PrAutoMapRequest?
  /// Primary headline selector for the GitHub surface (desktop parity): three
  /// status categories — Open (folds draft), Merged, Closed.
  @SceneStorage("ade.prs.githubCategory") private var githubCategoryRawValue = PrGitHubCategory.open.rawValue
  @SceneStorage("ade.prs.githubScopeFilter") private var githubScopeFilterRawValue = PrGitHubScopeFilter.all.rawValue
  @SceneStorage("ade.prs.githubSort") private var githubSortRawValue = PrGitHubSortOption.updated.rawValue
  @State var searchText = ""
  @State var toast: ADEToastMessage?

  private var hasActiveFilters: Bool {
    // Status is now driven by the always-visible category tabs, so only the
    // secondary scope + sort controls count as "active advanced filters".
    selectedGitHubScopeFilter.wrappedValue != .all
      || selectedGitHubSort.wrappedValue != .updated
  }

  private var prsStatus: SyncDomainStatus {
    syncService.status(for: .prs)
  }

  private var isLive: Bool {
    prsStatus.phase == .ready && syncService.connectionState == .connected && syncService.projectHostIsLive
  }

  /// The repository read straight from GitHub: the computer is not
  /// reachable, so the machine's list cannot update (spec 3.10).
  private var directRepo: GitHubDirectRepoRef? {
    GitHubDirectRepoRef(owner: inputs.directRepoOwner, name: inputs.directRepoName)
  }

  /// Skeletons only stand in for rows the phone has never had: cached rows
  /// show (and refresh in place) while a sync runs.
  var isLoadingSkeleton: Bool {
    (prsStatus.phase == .hydrating || prsStatus.phase == .syncingInitialData)
      && prs.isEmpty && githubSnapshot == nil
  }

  private var selectedGitHubCategory: Binding<PrGitHubCategory> {
    Binding(
      get: { PrGitHubCategory(rawValue: githubCategoryRawValue) ?? .open },
      set: { githubCategoryRawValue = $0.rawValue }
    )
  }

  private var selectedGitHubScopeFilter: Binding<PrGitHubScopeFilter> {
    Binding(
      get: { PrGitHubScopeFilter(rawValue: githubScopeFilterRawValue) ?? .all },
      set: { githubScopeFilterRawValue = $0.rawValue }
    )
  }

  private var selectedGitHubSort: Binding<PrGitHubSortOption> {
    Binding(
      get: { PrGitHubSortOption(rawValue: githubSortRawValue) ?? .updated },
      set: { githubSortRawValue = $0.rawValue }
    )
  }

  /// Total repo-scoped GitHub PR count (pre-filter). Cheap pass-through; the
  /// expensive derivations are memoized in `githubDerived`.
  private var allGitHubPrsCount: Int {
    let counts = githubCategoryCounts
    return counts.open + counts.merged + counts.closed
  }

  private var githubSnapshotNeedsExternalHistory: Bool {
    selectedGitHubCategory.wrappedValue != .open
  }

  private var githubSnapshotShouldIncludeExternalClosed: Bool {
    githubExternalHistoryLoaded || githubSnapshotNeedsExternalHistory
  }

  /// Memoized filtered + sorted GitHub PR list (see `githubDerived`).
  private var filteredGitHubPrs: [GitHubPrListItem] {
    githubDerived.filtered
  }

  private var githubFilterCounts: PrGitHubFilterCounts {
    githubDerived.counts
  }

  private var activeSameRepoIdentities: Set<String> {
    syncService.accountProjectForActiveProject().map { Set(accountProjectGitHubIdentities($0)) } ?? []
  }

  /// Recompute the memoized GitHub-list derivations. Called from `.onChange`
  /// of the snapshot + every filter/search input, so a `body` pass never pays
  /// the filter/sort/count cost.
  private func recomputeGitHubDerived() {
    let sameRepoIdentities = activeSameRepoIdentities
    let next = prComputeGitHubDerivedList(
      // Rows the focused machine does not link take the lane another machine
      // holds for them.
      items: prApplyRemoteLaneLinks(
        prReconcileGitHubPullRequests(
          snapshotItems: repoScopedGitHubPullRequests(from: githubSnapshot),
          mappedPrs: prs,
          sameRepoIdentities: sameRepoIdentities
        ),
        links: remotePrs.links,
        sameRepoIdentities: sameRepoIdentities
      ),
      query: searchText,
      status: .all,
      scope: selectedGitHubScopeFilter.wrappedValue,
      sort: selectedGitHubSort.wrappedValue,
      category: selectedGitHubCategory.wrappedValue
    )
    if githubDerived != next {
      githubDerived = next
    }
  }

  /// Stable registry key for root-level actions (
  /// create / link). These share one in-flight banner, so one key is correct.
  static let rootActionKey = "prs.root"

  /// Label of the in-flight root action, if any. Read from the durable service
  /// registry so the banner survives a tab switch + remount.
  private var rootActionInFlightLabel: String? {
    syncService.prActionLabel(forKey: Self.rootActionKey)
  }

  private var isRootActionInFlight: Bool {
    rootActionInFlightLabel != nil
  }

  private var canLinkGitHubPullRequests: Bool {
    isLive && !isRootActionInFlight && syncService.supportsRemoteAction("prs.linkToLane")
  }

  /// Gate for the auto-map ("Create lane from PR branch") affordance. Mirrors
  /// the link gate but on the auto-map remote action so older hosts that don't
  /// expose it simply hide the button (no crash) and keep the link flow.
  private var canAutoMapGitHubPullRequests: Bool {
    isLive && !isRootActionInFlight && syncService.supportsRemoteAction("prs.createLaneFromPrBranch")
  }

  /// Per-category counts for the three headline tabs, scoped by the active
  /// scope filter (ADE / External / All). Host history counts are a cheap
  /// projection floor; never let them undercount rows already visible on the
  /// phone after local reconciliation.
  private var githubCategoryCounts: PrGitHubCategoryCounts {
    if selectedGitHubScopeFilter.wrappedValue == .all,
      let counts = githubSnapshot?.history?.repoPullRequestCounts
    {
      return PrGitHubCategoryCounts(
        open: max(counts.open, githubDerived.categoryCounts.open),
        merged: max(counts.merged, githubDerived.categoryCounts.merged),
        closed: max(counts.closed, githubDerived.categoryCounts.closed)
      )
    }
    return githubDerived.categoryCounts
  }

  private var canCreatePr: Bool {
    if let createCaps = mobileSnapshot?.createCapabilities {
      return createCaps.canCreateAny && canRunWorkflowActions
    }
    return canRunWorkflowActions && !lanes.isEmpty
  }

  private var canRunWorkflowActions: Bool {
    isLive && !isRootActionInFlight
  }

  private var prsProjectionReloadKey: Int? {
    isActive ? syncService.prsProjectionRevision : nil
  }

  private var prsRemoteReloadKey: Int? {
    isActive ? syncService.prsRemoteRevision : nil
  }

  private var prNavigationRequestKey: String? {
    guard isActive else { return nil }
    return syncService.requestedPrNavigation?.id
  }

  private var remotePrsPollKey: String? {
    guard isActive, let projectId = inputs.activeProjectId else { return nil }
    return "\(projectId)|\(inputs.liveMachineKeys.joined(separator: ","))"
  }

  private var focusedMachineName: String {
    syncService.focusedMachineDisplayName
  }

  /// The machines of the focused repository: names for the lane chips, and
  /// where a lane made from a PR can go (this machine and every live one,
  /// least busy first).
  private var machineContext: PrMachineContext {
    let focusedRunning = syncService.activeProject
      .flatMap { syncService.rosterProject(for: $0) }?.runningCount ?? 0
    var createMachines = [PrLaneMachine(
      id: "",
      name: focusedMachineName,
      target: nil,
      runningCount: focusedRunning
    )]
    for machine in remotePrs.machines where machine.isLive {
      createMachines.append(PrLaneMachine(
        id: machine.machineKey,
        name: machine.name,
        target: LaneCreateTarget(projectId: machine.markedProjectId, rootPath: machine.rootPath),
        runningCount: machine.runningCount
      ))
    }
    createMachines = machineChoicesLeastBusyFirst(createMachines, runningCount: \.runningCount)
    return PrMachineContext(
      focusedName: focusedMachineName,
      remoteNames: Dictionary(
        remotePrs.machines.map { ($0.machineKey, $0.name) },
        uniquingKeysWith: { first, _ in first }
      ),
      createMachines: createMachines
    )
  }

  /// Lanes a PR can be linked to: this machine's and every live machine's
  /// (namespaced ids, so the link is made on the lane's machine).
  private var linkableLanes: [LaneSummary] {
    lanes + remotePrs.machines.flatMap(\.lanes)
  }

  /// The lane another machine holds for a detail route, by the PR's GitHub
  /// coordinates.
  private func remoteLaneLink(forRouteId routeId: String) -> PrRemoteLaneLink? {
    guard let coordinates = prGitHubCoordinates(fromRouteId: routeId) else { return nil }
    return remotePrs.link(
      repoOwner: coordinates.repoOwner,
      repoName: coordinates.repoName,
      githubPrNumber: coordinates.githubPrNumber,
      sameRepoIdentities: activeSameRepoIdentities
    )
  }

  private func refreshRemotePrs() async {
    await remotePrs.refresh(sync: syncService, fleet: machineFleet)
  }

  var body: some View {
    let _ = ScrollDiagnostics.shared.count(.prListBody)
    Group {
      // The Duo's inner display has room for the list beside a PR's detail;
      // every other size keeps the phone's push navigation.
      if duoLayout.isWide {
        duoPrsSplitBody
      } else {
        prsPhoneBody
      }
    }
    .sensoryFeedback(.success, trigger: refreshFeedbackToken)
    .task(id: prsProjectionReloadKey) {
      guard let revision = prsProjectionReloadKey else { return }
      guard lastHandledPrsProjectionRevision != revision || prs.isEmpty else { return }
      let now = Date()
      if !prs.isEmpty || githubSnapshot != nil || mobileSnapshot != nil {
        let elapsed = now.timeIntervalSince(lastPrsLocalProjectionReload)
        if elapsed < 0.35 {
          try? await Task.sleep(for: .milliseconds(max(1, Int((0.35 - elapsed) * 1_000))))
          guard !Task.isCancelled, prsProjectionReloadKey == revision else { return }
        }
      }
      lastPrsLocalProjectionReload = Date()
      await reload()
      guard !Task.isCancelled, prsProjectionReloadKey == revision else { return }
      lastHandledPrsProjectionRevision = revision
    }
    .task(id: prsRemoteReloadKey) {
      guard let revision = prsRemoteReloadKey, revision > 0 else { return }
      // Webhook bursts can contain several related deliveries. Coalesce them
      // into one bounded snapshot read instead of turning each event into a
      // GitHub request from the phone.
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled, prsRemoteReloadKey == revision else { return }
      await reloadGitHubProjection()
    }
    .task(id: prNavigationRequestKey) {
      guard prNavigationRequestKey != nil else { return }
      await handleRequestedPrNavigation()
    }
    .task(id: remotePrsPollKey) {
      guard remotePrsPollKey != nil else { return }
      while !Task.isCancelled {
        await refreshRemotePrs()
        try? await Task.sleep(nanoseconds: PrRemoteMachinesModel.refreshIntervalNanoseconds)
      }
    }
    .onChange(of: syncService.activeProjectId) { _, _ in
      // The tab stays mounted across a project switch: drop the previous
      // project's rows so they never show (or hide the skeleton) while the
      // new project loads.
      remotePrs.reset()
      prs = []
      lanes = []
      mobileSnapshot = nil
      githubSnapshot = nil
      githubExternalHistoryLoaded = false
      githubHistoryPageLimit = 2
      laneContextLaneId = nil
      duoSelectedPrId = nil
      directOpened = nil
      path = NavigationPath()
    }
    // A computer came online (or the repository changed): the PR read from
    // GitHub gives way to the machine's list.
    // A hidden tab's inputs drop the repository, so the check runs when the
    // tab shows again: the same repository keeps the open PR, and a computer
    // that came online meanwhile closes it.
    .onChange(of: "\(isActive)|\(directRepo?.fullName ?? "")", initial: true) { _, _ in
      let repo = directRepo?.fullName
      guard isActive, repo != lastActiveDirectRepo else { return }
      lastActiveDirectRepo = repo
      directOpened = nil
      // The machine's PR beside the list cannot update any more, and it
      // would hide a PR picked from the GitHub list.
      if repo != nil { duoSelectedPrId = nil }
    }
    .onChange(of: remotePrs.machines) { _, _ in recomputeGitHubDerived() }
    .onChange(of: githubCategoryRawValue) { _, _ in
      guard selectedGitHubCategory.wrappedValue != .open else { return }
      Task { await loadGitHubExternalHistoryIfNeeded() }
    }
    // Memoize the GitHub-list derivations: recompute only when the snapshot
    // or a filter/search input actually changes, never inside a body pass.
    .onChange(of: githubSnapshot) { _, _ in recomputeGitHubDerived() }
    .onChange(of: prs) { _, _ in recomputeGitHubDerived() }
    .onChange(of: searchText) { _, _ in recomputeGitHubDerived() }
    .onChange(of: githubCategoryRawValue) { _, _ in recomputeGitHubDerived() }
    .onChange(of: githubScopeFilterRawValue) { _, _ in recomputeGitHubDerived() }
    .onChange(of: githubSortRawValue) { _, _ in recomputeGitHubDerived() }
    .onAppear { recomputeGitHubDerived() }
    .sheet(isPresented: $createPresented, onDismiss: {
      createInitialLaneId = nil
    }) {
      createPrWizardSheet
    }
    .sheet(item: $laneLinkRequest) { request in
      PrLaneLinkSheet(
        item: request.item,
        lanes: linkableLanes,
        canLink: canLinkGitHubPullRequests,
        machineContext: machineContext
      ) { laneId in
        runPrRootAction(
          "Linking pull request",
          operation: {
            try await syncService.linkPullRequestToLane(
              laneId: laneId,
              prUrlOrNumber: request.item.githubUrl.isEmpty ? "\(request.item.githubPrNumber)" : request.item.githubUrl
            )
          },
          onSuccess: {
            laneLinkRequest = nil
            // A link made on another machine shows once that machine is
            // read again.
            if isWorkRemoteLaneId(laneId) { Task { await refreshRemotePrs() } }
          }
        )
      } onOpenGitHub: {
        openGitHub(urlString: request.item.githubUrl)
      }
    }
    .sheet(item: $autoMapRequest) { request in
      PrAutoMapSheet(
        item: request.item,
        machines: machineContext.createMachines,
        canCreate: canAutoMapGitHubPullRequests,
        onCreate: { machine in confirmAutoMap(for: request.item, on: machine) },
        onCancel: { autoMapRequest = nil }
      )
      .environmentObject(syncService)
    }
  }

  /// The phone layout: the PR list, with each PR's detail pushed on top.
  /// The phone, the Duo's closed display and a narrow window: the same list
  /// column the wide layout shows (same header, rows and filters), with a
  /// PR's detail pushed over it.
  private var prsPhoneBody: some View {
    NavigationStack(path: $path) {
      prsListColumnContent(diagnosticsKey: "pr-list")
        // Root PR actions run at the service level (`runDurablePrAction`), so
        // switching tabs never aborts in-flight link work.
        .navigationDestination(for: String.self) { prId in
          duoPrDetail(prId)
        }
    }
  }

  /// One PR's detail with the route wiring both layouts use. The phone pushes
  /// it; the Duo shows it in the split's detail column.
  @ViewBuilder
  func duoPrDetail(_ prId: String) -> some View {
    let routeScope = prDetailRouteScopes[prId]
    PrDetailView(
      prId: prId,
      transitionNamespace: nil,
      requestedRepoOwner: routeScope?.repoOwner,
      requestedRepoName: routeScope?.repoName,
      availableLanes: linkableLanes,
      initialTab: prDetailInitialTabs[prId] ?? .overview,
      remoteLaneLink: remoteLaneLink(forRouteId: prId),
      machineContext: machineContext,
      onRemoteLinksChanged: { await refreshRemotePrs() }
    )
    .environmentObject(syncService)
  }

  // MARK: - Duo split

  /// The PRs tab on the Duo's inner display: the PR list beside the selected
  /// PR's detail (see `DuoSplitScaffold` for how it folds). Pushes made inside
  /// the detail (a thread, a check) stay in its column.
  var duoPrsSplitBody: some View {
    DuoSplitScaffold(
      adaptive: true,
      selection: duoSelectedPrId ?? directOpened.map { "github-direct-\($0.number)" },
      wantsWholeDisplay: duoSelectedPrId != nil || duoDirectPull != nil
    ) { _ in
      duoPrsListColumn
    } detail: {
      duoPrDetailColumn
    }
  }

  /// A PR read from GitHub (no computer online), shown in the detail column
  /// on the inner display.
  private var duoDirectPull: GitHubDirectPull? {
    directRepo == nil ? nil : directOpened
  }

  /// The phone pushes a PR read from GitHub; the inner display shows it
  /// beside the list instead. Unfolding pops the push without dropping the
  /// PR, so the detail column picks it up, and folding pushes it again.
  private var directOpenedPush: Binding<GitHubDirectPull?> {
    Binding(
      get: { duoLayout.isWide ? nil : directOpened },
      set: { pull in
        guard pull != nil || !duoLayout.isWide else { return }
        directOpened = pull
      }
    )
  }

  private func duoRowIsSelected(_ item: GitHubPrListItem) -> Bool {
    guard duoLayout.isWide, let selected = duoSelectedPrId else { return false }
    return selected == item.linkedPrId || selected == prSyntheticGitHubId(for: item)
  }

  /// The list column, under Work's and Lanes' two-row header: ‹ project logo
  /// and "PRs ▾" (GitHub or Workflows, Refresh), then search with the scope
  /// and sort inside it, New pull request and ⋯ (Activity, Settings).
  /// Open / Merged / Closed sits under them. Its own navigation stack, so its
  /// toolbar stays an ordinary bar while the detail beside it owns the edge
  /// bar.
  private var duoPrsListColumn: some View {
    NavigationStack {
      prsListColumnContent(diagnosticsKey: "pr-list-split")
    }
  }

  /// The list with its two-row header, for both layouts. Beside a detail it
  /// ends at the seam; alone (the phone) it is the trailing column, so it
  /// keeps the edge bar's inset where the closed display has one.
  private func prsListColumnContent(diagnosticsKey: String) -> some View {
    List {
      if let directRepo {
        PrDirectPullRows(
          repo: directRepo,
          computerName: inputs.directComputerName,
          model: directPrs,
          searchText: searchText,
          selectedNumber: duoLayout.isWide ? directOpened?.number : nil
        ) { pull in
          // The detail column shows a machine PR first; a PR picked here
          // replaces it.
          duoSelectedPrId = nil
          directOpened = pull
        }
      } else {
        noticeRows
        if isLoadingSkeleton {
          Section {
            ForEach(0..<4, id: \.self) { _ in
              PrRowCardSkeleton().adeFlatRow()
            }
          }
        } else {
          githubSurfaceRows
        }
      }
    }
    .adeFlatList()
    .contentMargins(.bottom, 24, for: .scrollContent)
    .adeScrollDiagnosticsSurface(.prList, key: diagnosticsKey)
    .refreshable {
      if let directRepo {
        await directPrs.load(directRepo, background: false)
      } else {
        await refreshFromPullGesture()
      }
    }
    // The direct reads run only while the tab shows them.
    .background {
      if let directRepo, isActive {
        Color.clear.prDirectPolling(directRepo, model: directPrs)
      }
    }
    .navigationDestination(item: directOpenedPush) { pull in
      if let directRepo {
        PrDirectDetailScreen(
          repo: directRepo,
          pull: pull,
          computerName: inputs.directComputerName
        )
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { duoPrsHeaderRows }
    .modifier(PrListColumnEdgeModifier(isLeadingColumn: duoLayout.isWide))
    // A PR's detail hides the bar held landscape on a phone; the list asks
    // for it again when the detail pops.
    .toolbar(.visible, for: .navigationBar)
    .navigationTitle("")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        HStack(spacing: 6) {
          WorkHeaderProjectButton(iconDataUrl: duoProjectIconDataUrl) { syncService.showProjectHub() }
          duoTitleMenu
        }
        .padding(.horizontal, 4)
      }
      .sharedBackgroundVisibility(.hidden)
    }
    .adeToast($toast)
  }

  /// The project the tab belongs to, for the header's ‹ logo.
  private var duoProjectIconDataUrl: String? {
    syncService.projects.first { $0.id == syncService.activeProjectId }?.iconDataUrl
  }

  /// PR list refresh menu.
  private var duoTitleMenu: some View {
    ADEMenu {
      Section {
        Button {
          Task {
            // With the computer offline the list comes from GitHub.
            if let directRepo {
              await directPrs.load(directRepo, background: false)
              return
            }
            async let remote: Void = refreshRemotePrs()
            await reload(refreshRemote: true)
            await remote
          }
        } label: {
          Label("Refresh", systemImage: "arrow.clockwise")
        }
        .disabled(directRepo == nil && prsStatus.phase == .hydrating)
      }
    } label: {
      PrListTitleLabel(title: "PRs")
    }
    .accessibilityLabel("PRs menu")
  }

  /// The column's second header row (search with the scope and sort inside
  /// it, New pull request, ⋯), then Open / Merged / Closed.
  private var duoPrsHeaderRows: some View {
    PrListHeaderBar(
      searchText: $searchText,
      prompt: "Search PRs",
      filterActive: directRepo == nil && hasActiveFilters,
      canCreate: canCreatePr,
      onCreate: {
        createInitialLaneId = nil
        createPresented = true
      },
      onOpenActivity: { syncService.attentionDrawerPresented = true },
      onOpenSettings: { syncService.settingsPresented = true }
    ) {
      if directRepo == nil {
        Picker("Show", selection: selectedGitHubScopeFilter) {
          ForEach(PrGitHubScopeFilter.allCases) { scope in
            Text(scope.title).tag(scope)
          }
        }
        .pickerStyle(.inline)
        Picker("Sort", selection: selectedGitHubSort) {
          ForEach(PrGitHubSortOption.allCases) { sort in
            Text(sort.title).tag(sort)
          }
        }
        .pickerStyle(.inline)
      } else {
        // The list read from GitHub has open PRs only, newest first.
        Text("Show and Sort work when the computer is online.")
      }
    } category: {
      if directRepo == nil {
        githubCategoryPicker
      }
    }
  }

  /// The selected PR, in a stack of its own: on the Duo held landscape it is
  /// the trailing column, so its toolbar is the vertical edge bar (the PR's
  /// push ticks on top, the five app tabs at the bottom).
  @ViewBuilder
  private var duoPrDetailColumn: some View {
    if let prId = duoSelectedPrId {
      NavigationStack {
        duoPrDetail(prId)
          // Activity and Settings are the list column's ⋯ inside a project,
          // never the rail's: the rail's bottom is the five tabs.
          .toolbar { DuoAppTabsToolbar(includesUtilities: !duoLayout.hasEdgeBar) }
      }
      .id(prId)
    } else if let pull = duoDirectPull, let directRepo {
      NavigationStack {
        PrDirectDetailScreen(
          repo: directRepo,
          pull: pull,
          computerName: inputs.directComputerName
        )
        .toolbar { DuoAppTabsToolbar(includesUtilities: !duoLayout.hasEdgeBar) }
      }
      .id(pull.number)
    } else {
      DuoSplitPlaceholder(
        symbol: "arrow.triangle.pull",
        title: "Select a pull request",
        message: "Choose a pull request to read its description, review threads, files and checks.",
        includesUtilities: !duoLayout.hasEdgeBar
      )
    }
  }

  // MARK: - Notices

  @ViewBuilder
  var noticeRows: some View {
    let hydrationNotice: SyncDomainFailureNotice? = (!syncService.connectionState.isHostUnreachable
      && !syncService.shouldSuppressDomainHydrationNotices)
      ? prsStatus.inlineHydrationFailureNotice(for: .prs) : nil
    let viewError = (prsStatus.phase == .ready && !syncService.connectionState.isHostUnreachable) ? errorMessage : nil
    if hydrationNotice != nil || viewError != nil || rootActionInFlightLabel != nil || laneContextLaneId != nil {
      Section {
        if let hydrationNotice {
          ADEFlatInlineNotice(message: hydrationNotice.title, retry: { Task { await reload(refreshRemote: true) } })
            .adeFlatRow(separator: .hidden)
        }
        if let viewError {
          ADEFlatInlineNotice(message: viewError, tint: ADEColor.danger, retry: { Task { await reload(refreshRemote: true) } })
            .adeFlatRow(separator: .hidden)
        }
        // The in-flight label reads from the durable service registry, so it
        // survives a tab switch and remount.
        if let rootActionInFlightLabel {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(rootActionInFlightLabel).font(.footnote).foregroundStyle(ADEColor.textSecondary)
            Spacer(minLength: 0)
          }
          .adeFlatRow(separator: .hidden)
        }
        if let laneContextLaneId {
          let laneName = lanes.first(where: { $0.id == laneContextLaneId })?.name ?? "a lane"
          HStack(spacing: 8) {
            Image(systemName: "arrow.triangle.branch").font(.system(size: 11, weight: .semibold)).foregroundStyle(ADEColor.accent)
            Text("Opened from \(laneName)").font(.footnote).foregroundStyle(ADEColor.textSecondary)
            Spacer(minLength: 8)
            Button("Clear") { self.laneContextLaneId = nil }
              .font(.footnote.weight(.semibold))
              .foregroundStyle(ADEColor.accent)
              .buttonStyle(.plain)
          }
          .adeFlatRow(separator: .hidden)
        }
      }
    }
  }

  // MARK: - GitHub list

  @ViewBuilder
  var githubSurfaceRows: some View {
    Section {
      if prsStatus.phase == .ready && filteredGitHubPrs.isEmpty && !isLoadingExternalHistory {
        PrFlatEmptyRow(
          title: searchText.isEmpty ? "No pull requests here" : "No PRs match “\(searchText)”",
          message: searchText.isEmpty ? "Pull down to refresh from GitHub." : "Try a branch, an author, or a number."
        )
        .adeFlatRow(separator: .hidden)
      } else if filteredGitHubPrs.isEmpty && isLoadingExternalHistory {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Loading history…").font(.footnote).foregroundStyle(ADEColor.textSecondary)
        }
        .adeFlatRow(separator: .hidden)
      }
    }

    if githubSnapshot != nil || !prs.isEmpty {
      let repoItems = githubDerived.repoItems
      let externalItems = githubDerived.externalItems
      if !repoItems.isEmpty {
        // Merged/closed history reads as a log, so it gets period headers.
        // Open stays flat: a work queue is not chopped up by date.
        if selectedGitHubCategory.wrappedValue == .open {
          Section {
            ForEach(repoItems) { item in
              githubRow(for: item)
            }
          }
        } else {
          let groups = prListPeriodGroups(repoItems)
          ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
            Section {
              ForEach(group.items) { item in
                githubRow(for: item)
              }
            } header: {
              PrListGroupHeader(group: group, isLoading: index == 0 && isLoadingExternalHistory)
            }
          }
        }
      }
      if !externalItems.isEmpty {
        Section {
          ForEach(externalItems) { item in
            githubRow(for: item)
          }
        } header: {
          ADEFlatSectionHeader("External", detail: "\(externalItems.count)")
        }
      }
      if selectedGitHubCategory.wrappedValue != .open,
        githubSnapshot?.history?.repoPullRequestsMayHaveMore == true,
        githubHistoryPageLimit < 10
      {
        Section {
          Button {
            Task { await loadMoreGitHubHistory() }
          } label: {
            HStack(spacing: 8) {
              if isLoadingExternalHistory {
                ProgressView().controlSize(.small)
              }
              Text(isLoadingExternalHistory ? "Loading more…" : "Load older pull requests")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(ADEColor.accent)
              Spacer(minLength: 0)
            }
          }
          .buttonStyle(.plain)
          .disabled(isLoadingExternalHistory)
          .adeFlatRow(separator: .hidden)
        }
      }
    }
  }

  /// Open / Merged / Closed, each with its count.
  /// The counts wait for GitHub's snapshot: before it lands only this
  /// machine's own PRs are known, and their counts (Merged 32) jumped to the
  /// real ones (Merged 1494) a second later.
  var githubCategoryPicker: some View {
    let counts: PrGitHubCategoryCounts? = githubSnapshot == nil ? nil : githubCategoryCounts
    func title(_ name: String, _ count: Int?) -> String {
      count.map { "\(name) \($0)" } ?? name
    }
    return Picker("Status", selection: selectedGitHubCategory) {
      Text(verbatim: title("Open", counts?.open)).tag(PrGitHubCategory.open)
      Text(verbatim: title("Merged", counts?.merged)).tag(PrGitHubCategory.merged)
      Text(verbatim: title("Closed", counts?.closed)).tag(PrGitHubCategory.closed)
    }
    .pickerStyle(.segmented)
  }

  private func linkedPullRequest(for item: GitHubPrListItem) -> PullRequestListItem? {
    guard let linkedPrId = item.linkedPrId else { return nil }
    return prs.first { $0.id == linkedPrId }
  }

  /// The machine a row's lane is on, only when that is not the primary
  /// (focused) machine. Lanes of other machines have namespaced ids.
  private func laneMachineName(for item: GitHubPrListItem) -> String? {
    guard let laneId = item.linkedLaneId ?? linkedPullRequest(for: item)?.laneId,
      let remote = workParseRemoteLaneId(laneId),
      remote.machineKey != syncService.focusedMachineKey
    else { return nil }
    return remotePrs.machines.first { $0.machineKey == remote.machineKey }?.name ?? "another machine"
  }

  private func openRow(_ item: GitHubPrListItem) {
    if let prId = item.linkedPrId {
      if let routeScope = PrDetailRouteScope(repoOwner: item.repoOwner, repoName: item.repoName) {
        prDetailRouteScopes[prId] = routeScope
      }
      openPrDetail(prId)
    } else {
      openGitHubDetail(item)
    }
  }

  /// Shows a PR's detail: pushed on the phone, filled into the Duo's detail
  /// column on its inner display.
  private func openPrDetail(_ prId: String) {
    // Kept in both layouts so folding or unfolding the device keeps the PR
    // the reader was looking at.
    duoSelectedPrId = prId
    if duoLayout.isWide {
      return
    }
    path.append(prId)
  }

  private func openLane(for item: GitHubPrListItem) {
    guard let laneId = item.linkedLaneId ?? linkedPullRequest(for: item)?.laneId, !laneId.isEmpty else { return }
    syncService.requestedLaneNavigation = LaneNavigationRequest(laneId: laneId)
  }

  private func githubRow(for item: GitHubPrListItem) -> some View {
    let linkedPr = linkedPullRequest(for: item)
    let row = PrRowCard(item: item, linkedPr: linkedPr, laneMachineName: laneMachineName(for: item))
    let hasLane = row.data.laneId != nil
    return Button {
      openRow(item)
    } label: {
      row
    }
    .buttonStyle(.plain)
    // Before `adeFlatRow`: the innermost row background wins, and the flat
    // row's clear one hid the selection.
    .listRowBackground(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(duoRowIsSelected(item) ? ADEColor.accent.opacity(0.14) : Color.clear)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
    )
    .adeFlatRow(insets: EdgeInsets(top: 11, leading: 16, bottom: 11, trailing: 16))
    .adeContextMenu {
      if hasLane {
        Button { openLane(for: item) } label: { Label("Open lane", systemImage: "arrow.triangle.branch") }
      } else if item.scope != "external" {
        if canAutoMapGitHubPullRequests {
          Button { presentAutoMap(for: item) } label: { Label("Create lane", systemImage: "plus.square.on.square") }
        }
        if canLinkGitHubPullRequests {
          Button { laneLinkRequest = PrGitHubLaneLinkRequest(item: item) } label: { Label("Link a lane…", systemImage: "link") }
        }
      }
      Button { openGitHub(urlString: item.githubUrl) } label: { Label("Open in GitHub", systemImage: "arrow.up.right.square") }
        .disabled(item.githubUrl.isEmpty)
      Button {
        UIPasteboard.general.string = item.githubUrl
        ADEHaptics.success()
        toast = ADEToastMessage(text: "Link copied")
      } label: { Label("Copy link", systemImage: "link") }
        .disabled(item.githubUrl.isEmpty)
    } preview: {
      PrRowContextPreview(
        data: row.data,
        syncService: syncService,
        snapshotPrId: item.linkedPrId,
        warmKey: item.linkedPrId ?? prSyntheticGitHubId(for: item)
      )
    }
  }

  @MainActor
  private func openGitHubDetail(
    _ item: GitHubPrListItem,
    initialTab: PrDetailTab = .overview
  ) {
    let routeId = prSyntheticGitHubId(for: item)
    prDetailInitialTabs[routeId] = initialTab
    if let routeScope = PrDetailRouteScope(repoOwner: item.repoOwner, repoName: item.repoName) {
      prDetailRouteScopes[routeId] = routeScope
    }
    // Seed the title and identity for an instant transition. `distantPast`
    // deliberately marks this entry stale so detail performs exactly one
    // aggregate live fetch as soon as it appears.
    syncService.storePrDetailWarmEntry(
      PrDetailWarmEntry(
        pr: nil,
        githubItem: item,
        snapshot: nil,
        reviewThreads: [],
        actionRuns: [],
        activityEvents: [],
        deployments: [],
        capabilities: nil,
        unavailableParts: [],
        loadedAt: .distantPast
      ),
      for: routeId
    )
    openPrDetail(routeId)
  }

  @MainActor
  func refreshFromPullGesture() async {
    // The other machines are read now, not on their 30-second beat.
    async let remote: Void = refreshRemotePrs()
    await reload(refreshRemote: true)
    await remote
    if errorMessage == nil {
      withAnimation(ADEMotion.emphasis(reduceMotion: reduceMotion)) {
        refreshFeedbackToken += 1
      }
    }
  }

  @MainActor
  private func reload(refreshRemote: Bool = false) async {
    do {
      var refreshError: Error?
      if refreshRemote {
        async let refreshPrs: Void = syncService.refreshPullRequestSnapshots()
        async let refreshLanes: Void = syncService.refreshLaneSnapshots()
        do {
          _ = try await (refreshPrs, refreshLanes)
        } catch {
          refreshError = error
        }
      }

      async let prsTask = syncService.fetchPullRequestListItems()
      async let lanesTask = syncService.fetchLanes()

      let loadedPrs = try await prsTask
      let loadedLanes = try await lanesTask
      if prs != loadedPrs {
        prs = loadedPrs
      }
      if lanes != loadedLanes {
        lanes = loadedLanes
      }

      let now = Date()
      let missingLiveSnapshot = mobileSnapshot == nil || githubSnapshot == nil
      let shouldAttemptLiveSnapshots = isLive
        && (refreshRemote || missingLiveSnapshot || now.timeIntervalSince(lastPrsLiveSnapshotAttempt) >= 10)

      var nextMobileSnapshot: PrMobileSnapshot?
      if shouldAttemptLiveSnapshots {
        lastPrsLiveSnapshotAttempt = now
        let includeExternalClosed = githubSnapshotShouldIncludeExternalClosed
        // If `loadGitHubExternalHistoryIfNeeded` is already fetching external
        // history, skip the external-closed arm here so we don't issue a
        // duplicate concurrent request. The other task will populate the
        // snapshot.
        let suppressExternalClosed = includeExternalClosed && isLoadingExternalHistory
        let effectiveIncludeExternalClosed = includeExternalClosed && !suppressExternalClosed
        let markLoadingExternal = effectiveIncludeExternalClosed
        if markLoadingExternal { isLoadingExternalHistory = true }
        let mobileSnapshotTask = Task { try? await syncService.fetchPrMobileSnapshot() }
        let githubSnapshotTask = Task {
          try? await syncService.fetchGitHubPullRequestSnapshot(
            force: refreshRemote,
            includeExternalClosed: effectiveIncludeExternalClosed,
            historyPageLimit: effectiveIncludeExternalClosed ? githubHistoryPageLimit : nil,
            includeStateCounts: true
          )
        }
        nextMobileSnapshot = await mobileSnapshotTask.value
        if let nextGithubSnapshot = await githubSnapshotTask.value {
          if effectiveIncludeExternalClosed {
            githubExternalHistoryLoaded = true
          }
          if githubSnapshot != nextGithubSnapshot {
            githubSnapshot = nextGithubSnapshot
          }
        }
        if markLoadingExternal { isLoadingExternalHistory = false }
      }

      if !isLive {
        if mobileSnapshot != nil {
          mobileSnapshot = nil
        }
        if githubSnapshot != nil {
          githubSnapshot = nil
        }
        githubExternalHistoryLoaded = false
        isLoadingExternalHistory = false
      }
      if let nextMobileSnapshot {
        if mobileSnapshot != nextMobileSnapshot {
          mobileSnapshot = nextMobileSnapshot
        }
      }

      let message = refreshError?.localizedDescription
      if errorMessage != message {
        errorMessage = message
      }
    } catch {
      let message = error.localizedDescription
      if errorMessage != message {
        errorMessage = message
      }
    }
  }

  @MainActor
  private func loadGitHubExternalHistoryIfNeeded() async {
    guard isLive, githubSnapshotNeedsExternalHistory, !githubExternalHistoryLoaded else { return }
    // Atomic guard against concurrent fetches: the filter `onChange` and the
    // projection-reload `task` can race here. Setting this synchronously
    // before the first await ensures only one fetch is in flight at a time.
    if isLoadingExternalHistory { return }
    isLoadingExternalHistory = true
    defer { isLoadingExternalHistory = false }
    if let nextGithubSnapshot = try? await syncService.fetchGitHubPullRequestSnapshot(
      includeExternalClosed: true,
      historyPageLimit: githubHistoryPageLimit,
      includeStateCounts: true
    ) {
      githubExternalHistoryLoaded = true
      if githubSnapshot != nextGithubSnapshot {
        githubSnapshot = nextGithubSnapshot
      }
    }
  }

  @MainActor
  private func loadMoreGitHubHistory() async {
    guard isLive, !isLoadingExternalHistory else { return }
    let nextLimit = min(10, githubHistoryPageLimit + 2)
    guard nextLimit > githubHistoryPageLimit else { return }
    isLoadingExternalHistory = true
    defer { isLoadingExternalHistory = false }
    if let nextSnapshot = try? await syncService.fetchGitHubPullRequestSnapshot(
      includeExternalClosed: true,
      historyPageLimit: nextLimit,
      includeStateCounts: true
    ) {
      githubHistoryPageLimit = nextSnapshot.history?.pageLimit ?? nextLimit
      githubExternalHistoryLoaded = true
      if githubSnapshot != nextSnapshot {
        githubSnapshot = nextSnapshot
      }
    }
  }

  @MainActor
  private func reloadGitHubProjection() async {
    guard isLive else { return }
    let includeHistory = githubSnapshotShouldIncludeExternalClosed
    if let nextSnapshot = try? await syncService.fetchGitHubPullRequestSnapshot(
      includeExternalClosed: includeHistory,
      historyPageLimit: includeHistory ? githubHistoryPageLimit : nil,
      revalidate: false,
      includeStateCounts: true
    ), githubSnapshot != nextSnapshot {
      githubSnapshot = nextSnapshot
    }
  }

  @MainActor
  private func handleRequestedPrNavigation() async {
    guard let request = syncService.requestedPrNavigation else { return }
    guard await syncService.ensureAccountMachineForNavigation(
      request.accountMachineKey
    ),
    syncService.requestedPrNavigation?.id == request.id else { return }
    if let createLaneId = request.createLaneId?.trimmingCharacters(in: .whitespacesAndNewlines),
       !createLaneId.isEmpty {
      await reload(refreshRemote: false)
      path = NavigationPath()
      duoSelectedPrId = nil
      laneContextLaneId = createLaneId
      createInitialLaneId = createLaneId
      createPresented = true
      syncService.requestedPrNavigation = nil
      return
    }

    var target = prNavigationTarget(
      for: request,
      pullRequests: prs,
      githubItems: githubDerived.repoItems + githubDerived.externalItems
    )
    if case .unresolved = target {
      await reload(refreshRemote: false)
      recomputeGitHubDerived()
      target = prNavigationTarget(
        for: request,
        pullRequests: prs,
        githubItems: githubDerived.repoItems + githubDerived.externalItems
      )
    }

    path = NavigationPath()
    duoSelectedPrId = nil
    laneContextLaneId = nil

    let destinationResolved: Bool
    switch target {
    case .detail(let prId, let laneId, let repoScope):
      laneContextLaneId = laneId
      prDetailInitialTabs[prId] = request.detailTab ?? .overview
      if let repoScope {
        prDetailRouteScopes[prId] = repoScope
      } else {
        prDetailRouteScopes.removeValue(forKey: prId)
      }
      openPrDetail(prId)
      destinationResolved = true
    case .github(let item):
      openGitHubDetail(item, initialTab: request.detailTab ?? .overview)
      destinationResolved = true
    case .unresolved:
      errorMessage = request.projectName.map { "That pull request isn't in \($0) any more." }
        ?? "That pull request is not available on this phone yet."
      destinationResolved = false
    }

    if destinationResolved {
      await AccountService.shared.acknowledgeAttentionNavigation(
        request.attentionItemId
      )
    }

    syncService.requestedPrNavigation = nil
  }

  @MainActor
  @ViewBuilder
  private var createPrWizardSheet: some View {
    CreatePrWizardView(
      lanes: lanes,
      createCapabilities: mobileSnapshot?.createCapabilities,
      initialLaneId: createInitialLaneId,
      onCreateSingle: handleCreateSinglePr
    )
    .environmentObject(syncService)
    .presentationDetents([.large])
    .presentationDragIndicator(.visible)
    .presentationContentInteraction(.scrolls)
  }

  @MainActor
  private func handleCreateSinglePr(
    laneId: String,
    title: String,
    body: String,
    draft: Bool,
    baseBranch: String,
    labels: [String],
    reviewers: [String],
    strategy: String?
  ) async -> Bool {
    await performPrRootAction(
      "Creating pull request",
      operation: {
        try await syncService.createPullRequest(
          laneId: laneId,
          title: title,
          body: body,
          draft: draft,
          baseBranch: baseBranch,
          labels: labels,
          reviewers: reviewers,
          strategy: strategy
        )
      },
      onSuccess: {
        createInitialLaneId = nil
        createPresented = false
      }
    )
  }

  /// Fire-and-forget root action (link / merge /
  /// rebase). The in-flight entry + Task lifecycle live on `SyncService`, so the
  /// work COMPLETES and the spinner persists even if the user switches tabs and
  /// tears this view down. The view-side closures only run if the view is still
  /// alive — that's fine, they merely surface the ephemeral success/error toast.
  private func runPrRootAction(
    _ label: String,
    operation: @escaping () async throws -> Void,
    onSuccess: @escaping @MainActor () -> Void = {}
  ) {
    let service = syncService
    service.runDurablePrAction(
      key: Self.rootActionKey,
      label: label,
      operation: {
        try await operation()
        // Refresh remote state at the service level so the list reflects the
        // result regardless of whether this view is still mounted.
        try? await service.refreshPullRequestSnapshots()
        try? await service.refreshLaneSnapshots()
      },
      onSuccess: {
        onSuccess()
        Task { await reload() }
        ADEHaptics.success()
        toast = ADEToastMessage(text: "\(label) done")
      },
      onFailure: { error in
        Task { await reload() }
        ADEHaptics.error()
        toast = ADEToastMessage(text: error.localizedDescription, kind: .failure)
      }
    )
  }

  // MARK: - Auto-map (create lane from PR branch)

  /// Open the auto-map confirmation sheet for an unmapped PR. The sheet asks
  /// for the machine when there is more than one and runs the preflight there.
  private func presentAutoMap(for item: GitHubPrListItem) {
    autoMapRequest = PrAutoMapRequest(item: item)
  }

  /// Commit the auto-map: create a lane from the PR's head branch on the
  /// chosen machine via the durable action wrapper (spinner survives a tab
  /// switch), then refresh the list and navigate to the now-mapped PR. A
  /// blocking conflict surfaces its message instead of navigating.
  private func confirmAutoMap(for item: GitHubPrListItem, on machine: PrLaneMachine?) {
    autoMapRequest = nil
    let onRemote = machine?.target != nil
    runPrRootAction(
      "Creating lane from PR branch",
      operation: {
        let result: PrAutoMapCreateResult
        if let machine {
          result = try await syncService.createLaneFromPrBranch(
            repoOwner: item.repoOwner,
            repoName: item.repoName,
            githubPrNumber: item.githubPrNumber,
            on: machine
          )
        } else {
          result = try await syncService.createLaneFromPrBranch(
            repoOwner: item.repoOwner,
            repoName: item.repoName,
            githubPrNumber: item.githubPrNumber
          )
        }
        if let conflict = result.preflight.blockingConflict {
          throw PrAutoMapError.blocked(conflict.message)
        }
      },
      onSuccess: {
        if onRemote {
          // The PR row lives on that machine: read it again, then open the PR.
          Task {
            await refreshRemotePrs()
            openGitHubDetail(item)
          }
        } else {
          // The durable wrapper kicks off a refresh, but it isn't awaited
          // before this fires — so re-pull the list ourselves and only then
          // navigate to the freshly-mapped PR (matched by repo + number).
          Task { await navigateToMappedPr(for: item) }
        }
      }
    )
  }

  /// After an auto-map, refresh the list then locate the now-mapped PR row and
  /// push its detail. Best-effort: silently no-ops if the mapping hasn't
  /// surfaced yet.
  @MainActor
  private func navigateToMappedPr(for item: GitHubPrListItem) async {
    await reload()
    let repoItems = repoScopedGitHubPullRequests(from: githubSnapshot)
    if let mapped = repoItems.first(where: {
      $0.repoOwner == item.repoOwner
        && $0.repoName == item.repoName
        && $0.githubPrNumber == item.githubPrNumber
        && $0.linkedPrId != nil
    }), let prId = mapped.linkedPrId {
      openPrDetail(prId)
    }
  }

  /// Awaitable root action used by the create-PR wizard handlers, which need the
  /// success/failure result to dismiss their sheet. The in-flight entry is
  /// registered on the durable service registry (so the banner survives a tab
  /// switch), but the caller still awaits the outcome here so the sheet can
  /// respond. The underlying remote work is what must not be cancelled — and it
  /// isn't, because the create flows complete their `sendCommand` round-trips
  /// before this returns; this awaits inside a sheet the user is actively in.
  @MainActor
  @discardableResult
  private func performPrRootAction(
    _ label: String,
    operation: @escaping () async throws -> Void,
    onSuccess: @escaping @MainActor () -> Void = {}
  ) async -> Bool {
    let token = syncService.beginPrAction(key: Self.rootActionKey, label: label)
    defer { syncService.endPrAction(key: Self.rootActionKey, token: token) }
    do {
      try await operation()
      onSuccess()
      await reload(refreshRemote: true)
      toast = ADEToastMessage(text: "\(label) done")
      return true
    } catch {
      let message = error.localizedDescription
      await reload(refreshRemote: false)
      toast = ADEToastMessage(text: message, kind: .failure)
      return false
    }
  }

  private func openGitHub(urlString: String) {
    guard let url = URL(string: urlString) else { return }
    UIApplication.shared.open(url)
  }

}

/// The PR list's trailing edge: beside a detail the column ends at the seam
/// (the edge bar's inset iOS reports there belongs to the detail); alone it is
/// the screen's trailing column and keeps it.
private struct PrListColumnEdgeModifier: ViewModifier {
  let isLeadingColumn: Bool

  func body(content: Content) -> some View {
    if isLeadingColumn {
      content.duoLeadingColumnContent()
    } else {
      content
    }
  }
}

/// "PRs ▾": the list column's title, the label of its view menu.
struct PrListTitleLabel: View {
  let title: String

  var body: some View {
    HStack(spacing: 5) {
      Text(title)
        .font(.system(size: 22, weight: .heavy, design: .rounded))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
        .fixedSize()
      Image(systemName: "chevron.down")
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(ADEColor.textMuted)
    }
    .accessibilityAddTraits(.isHeader)
  }
}

/// The PR list's second header row, Work's and Lanes' grammar: search with
/// the scope and sort inside it, New pull request and ⋯ (Activity,
/// Settings); then Open / Merged / Closed. One header on every display.
struct PrListHeaderBar<Filters: View, Category: View>: View {
  @Binding var searchText: String
  let prompt: String
  let filterActive: Bool
  let canCreate: Bool
  let onCreate: () -> Void
  let onOpenActivity: () -> Void
  let onOpenSettings: () -> Void
  @ViewBuilder var filters: () -> Filters
  @ViewBuilder var category: () -> Category

  var body: some View {
    VStack(spacing: 8) {
      HStack(spacing: 8) {
        LaneHeaderSearchField(
          searchText: $searchText,
          prompt: prompt,
          filterLabel: "PR filters",
          menuContent: filters,
          filterActive: { filterActive }
        )
        Button(action: onCreate) {
          Image(systemName: "plus")
            .font(.system(size: 18, weight: .medium))
            .foregroundStyle(canCreate ? ADEColor.textPrimary : ADEColor.textMuted)
            .frame(width: 32, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canCreate)
        .accessibilityLabel("New pull request")
        WorkHeaderOverflowMenu(
          showsLinear: false,
          showsCursorCloud: false,
          actions: WorkRootHeaderActions(
            onOpenActivity: onOpenActivity,
            onOpenSettings: onOpenSettings
          )
        )
      }
      category()
    }
    .padding(.horizontal, 16)
    .padding(.bottom, 8)
    .background(ADEColor.pageBackground.opacity(0.94))
  }
}
