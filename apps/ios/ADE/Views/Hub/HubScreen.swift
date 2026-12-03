import SwiftUI
import OSLog

// The all-projects hub — the mobile app's main surface once a machine is
// connected. Every project on every paired machine as a grid of cards with
// their agents' status counts (from the live roster feed); tapping a card
// opens the project, the only way to its lanes and chats. One compact row of
// status counts filters the grid (All / Needs you / Working / Waiting / Done).
// The bottom "type to vibecode" box is the inline new-chat composer — focusing
// it expands the full controls above the keyboard (see HubInlineComposer).
//
// Replaces the connected-state layout of the old `project hub`; the
// no-machine / connecting states are preserved here.
/// Why a launch did or did not connect the phone by itself.
private let hubAutoConnectLog = Logger(subsystem: "com.ade.sync", category: "connect")

struct HubScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject var machineFleet: MachineFleet
  @ObservedObject var bots = BotsStore.shared
  // Every other machine's projects, lanes and chats folded into this one list
  // (one list of projects, chats from all machines inside).
  @State var fleetMerge = HubFleetMerge()
  /// A project that lives only on another machine while the phone focuses it.
  @State private var switchingRemoteProjectId: String?
  @State private var addProjectSheetPresented = false
  /// The machine whose saved project order `projectOrder` holds.
  @State private var layoutConnectionKey: String?
  // User's manual project order (drag-to-reorder). Persisted per machine so the
  // hub looks identical after opening a project and coming back — mobile-only,
  // never touches desktop ordering.
  @State private var projectOrder: [String] = []
  // Whether the bottom composer is expanded (keyboard/session controls up).
  // Owned here so taps on the list behind it collapse it.
  @State var composerExpanded = false
  @State private var composerSwitchingMachine = false
  @State var projectOpenFailureToast: ADEToastMessage?
  @State private var locationTarget: HubAccountHomeTarget?
  /// The Hub notice waiting for a covering pane to close.
  @State private var heldHubNoticeId: UUID?
  /// The What's new pages that opened by themselves.
  @State private var whatsNew: WhatsNewShowing?
  // Set when a hub chat row is tapped — drives the chat cover (wired in
  // HubScreen+ChatNavigation).
  @State var openChatTarget: HubChatTarget?
  /// A chat open that waits on a connection. A newer open, or any change of
  /// the open chat, clears it, so a late connect never replaces that choice.
  @State private var pendingHubChatOpen: UUID?
  // "Created in <project> · <lane>" toast shown after a drawer send (the chat is
  // created in place and does NOT auto-open; the toast offers an Open shortcut).
  @State private var createdToast: HubCreatedChat?
  @State private var toastDismissTask: Task<Void, Never>?
  // The active project's chats come straight from the phone's already-synced
  // local DB (authoritative + instant), independent of the cross-project roster
  // feed — so the active card is never stuck on "Loading chats…".
  @State private var activeRoster: RemoteRosterProject?
  // The project id `activeRoster` was built for. `hubPresentationKey` can rebuild
  // before `rebuildKey` refreshes `activeRoster` after a project switch, so we
  // only overlay the local roster when it still matches the project being rendered.
  @State private var activeRosterProjectId: String?
  @State var hubProjectPresentations: [HubProjectPresentation] = []
  @State private var personalChatsPresented = false
  // Brief success checkmark shown after a quick-connect from the no-machine
  // home (haptic fires at the same moment).
  @State private var showConnectBeat = false
  @State private var connectBeatTask: Task<Void, Never>?
  // Avoid repeatedly requesting the same roster snapshot while a scoped deep
  // link waits for its project/session to appear. Roster revisions still retry
  // local resolution without creating a request loop.
  @State private var requestedRosterLookupRequestId: String?
  @State private var rosterFilter: HubRosterFilter = .all
  // The account's project list: which projects exist, with or without a
  // computer. `accountJoin` matches the machines' cards to it.
  @ObservedObject var accountProjects = AccountProjectStore.shared
  @ObservedObject var account = AccountService.shared
  @State var accountJoin = HubAccountJoin()
  /// Account projects no reachable machine shows, by card id (the project id).
  @State var accountOnlyProjects: [String: AccountProject] = [:]
  /// The live account projects by id, for each card's computer chip.
  @State var accountProjectById: [String: AccountProject] = [:]
  /// The saved order came from the per-machine layout and still names that
  /// machine's ids; the next rebuild maps them to account project ids.
  @State private var legacyOrderPending = false
  /// Projects and folders the user hid on this phone (phone only).
  @ObservedObject var hiddenList = HubPhoneHiddenList.shared
  /// Folders on reachable computers that are not account projects, one
  /// section per computer ("Only on <computer>").
  @State var localSections: [HubLocalSectionModel] = []
  /// The search over the project list: names and `owner/name`, never paths.
  @State var projectSearch = ""
  /// Card id -> the line under a local folder's name.
  @State var gitHubIdentityByCard: [String: String] = [:]
  /// Second folders of a project another card shows. Not listed; their
  /// agents still show on the agent page.
  @State var duplicatePresentations: [HubProjectPresentation] = []
  /// What this phone hides that the Hub would otherwise show, by name, for
  /// the header's "N hidden" menu.
  @State var hiddenEntries: [HubHiddenEntry] = []
  /// Select mode: the ticked card ids.
  @State var selecting = false
  @State var selectedIds: Set<String> = []
  @State var removalTarget: HubRemovalSheetTarget?
  @Environment(\.scenePhase) private var scenePhase
  /// The inner display is wide enough for the two-page Home.
  @Environment(\.duoLayout) private var duo

  private var isNoMachineBlankState: Bool {
    // A send switching machines keeps the hub (and its composer) up through
    // the reconnect, so its draft and any error stay on screen.
    // Saved projects never hide behind it: the account's list, or a machine's
    // cached projects, keep the grid up with a status line above it.
    !composerSwitchingMachine
      && (syncService.connectionState == .disconnected || syncService.connectionState == .error)
      && fleetMerge.extraProjects.isEmpty
      && !accountProjects.governsHub
      && syncService.projects.isEmpty
  }

  private var canShowProjects: Bool {
    syncService.connectionState == .connected
  }

  /// Set after the one automatic connect a launch makes.
  static var autoConnectAttempted = false

  /// The computer a signed-in phone with none connects to by itself: an
  /// online computer of the person's own (never ADE Cloud), most recently
  /// seen first. Nil once tried, while anything is attached or connecting, or
  /// when the phone has a pairing of its own (that reconnects as before) or
  /// the user disconnected.
  private var hubAutoConnectAllowed: Bool {
    !HubScreen.autoConnectAttempted
      && account.identity != nil
      && (syncService.connectionState == .disconnected || syncService.connectionState == .error)
      && !syncService.canReconnectToSavedHost
      && !syncService.hasPairedHost
      && !syncService.primaryDisconnectedByUser
      && machineFleet.machines.isEmpty
  }

  private var hubAutoConnectCandidate: AccountMachine? {
    // Until the account's ADE Cloud computers are known, an online cloud
    // computer looks like the person's own and could take the one attempt.
    guard hubAutoConnectAllowed, syncService.cloudServerReadFinished else { return nil }
    let ownMachines = account.machines.filter { machine in
      machine.online && syncService.accountHasOwnComputer([machine])
    }
    // An awake computer before one that reports sleep (a closed lid can
    // still list online), then the newest.
    return ownMachines.max { lhs, rhs in
      let lhsAwake = lhs.sleepState != .asleep, rhsAwake = rhs.sleepState != .asleep
      if lhsAwake != rhsAwake { return rhsAwake }
      return (lhs.lastSeenAt ?? 0) < (rhs.lastSeenAt ?? 0)
    }
  }

  /// Re-checks the candidate when the account's computers or the
  /// connection change.
  private var hubAutoConnectKey: String {
    let online = account.machines.filter(\.online).map(\.machineKey).sorted().joined(separator: ",")
    return "\(account.identity?.userId ?? "")|\(online)|\(syncService.connectionState)|\(machineFleet.machines.count)|\(syncService.cloudServerReadFinished)"
  }

  /// A computer is on its way: the focused one or any in the fleet.
  private var hubComputerConnecting: Bool {
    let inputs = accountStatusInputs
    return inputs.focusedState == .connecting || inputs.anyFleetMachineConnecting
  }

  /// The Hub is in front and the person is not in the middle of something.
  private var whatsNewCanOpen: Bool {
    hubIsActive && scenePhase == .active && account.identity != nil
      && !syncService.hubIsCoveredBySheet && !syncService.settingsPresented
      && !syncService.attentionDrawerPresented
      && !composerExpanded && !selecting && !addProjectSheetPresented && !personalChatsPresented
      && locationTarget == nil && removalTarget == nil
  }

  /// Opens What's new after the Hub has been still for a moment. Anything the
  /// person opens first cancels the wait.
  private func openWhatsNewIfDue() async {
    guard whatsNewCanOpen else { return }
    try? await Task.sleep(for: .seconds(3))
    // Some pages depend on the account: give a slow read a little longer.
    for _ in 0..<7 where AccountCloudStore.shared.account == nil && !syncService.cloudServerReadFinished {
      try? await Task.sleep(for: .seconds(1))
    }
    guard !Task.isCancelled, whatsNewCanOpen else { return }
    let due = WhatsNewSeen.due()
    guard !due.isEmpty else { return }
    WhatsNewSeen.markOpened()
    whatsNew = WhatsNewShowing(pages: due)
  }

  private var hubIsActive: Bool {
    syncService.shouldShowProjectHub && openChatTarget == nil
  }

  var body: some View {
    hubRoot
    .overlay {
      if showConnectBeat { ConnectSuccessBeat() }
    }
    // A project opened on an ADE Cloud computer that is asleep opens once the
    // computer is awake; the Hub says so meanwhile.
    .overlay(alignment: .top) {
      if openChatTarget == nil, let name = syncService.anyWakingCloudMachineName {
        CloudComputerWakeBanner(machineName: name)
          .padding(.top, 52)
          .transition(.move(edge: .top).combined(with: .opacity))
      }
    }
    .sheet(isPresented: $addProjectSheetPresented) {
      RemoteProjectAddSheet().environmentObject(syncService)
    }
    .sheet(item: $whatsNew) { WhatsNewSheet(pages: $0.pages) }
    .task(id: whatsNewCanOpen) { await openWhatsNewIfDue() }
    .hubAccountProjectSheets(location: $locationTarget)
    .sheet(item: $removalTarget) { target in
      HubRemoveProjectsSheet(items: target.items, fleet: machineFleet, onFinished: handleRemovalFinish)
        .hubAccountPageDetents()
    }
    .task(id: hiddenListScope) { hiddenList.use(scope: hiddenListScope) }
    .onChange(of: hiddenList.keys) { _, _ in rebuildHubProjectPresentations() }
    .hubChatCover(target: $openChatTarget)
    // Here, not on the project list: the list leaves the tree while a chat is
    // open, and every change of the open chat must cancel a waiting open.
    .onChange(of: openChatTarget?.id) { _, _ in pendingHubChatOpen = nil }
    .overlay(alignment: .bottom) {
      if let toast = createdToast {
        HubCreatedToast(toast: toast, onOpen: { openCreated(toast) }, onDismiss: { dismissToast() })
          .padding(.horizontal, 16)
          .padding(.bottom, 78)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .animation(.spring(response: 0.35, dampingFraction: 0.85), value: createdToast)
    // A project the machine refused to open says why, instead of the tap
    // looking like it hung on the hub.
    // Above the composer, as the created-chat toast is.
    .adeToast($projectOpenFailureToast, bottomInset: 66)
    // A tap from outside the app that could not land where it pointed lands
    // here and says why ("Arul's Mac Studio is offline.").
    .onChange(of: syncService.hubNotice, initial: true) { _, _ in
      showHubNoticeIfVisible()
    }
    // A notice that arrived while a pane covered the Hub waits for it to close.
    .onChange(of: syncService.hubIsCoveredBySheet) { _, _ in
      showHubNoticeIfVisible()
    }
    .onChange(of: syncService.projectOpenFailure) { _, failure in
      guard let failure else { return }
      let project = failure.project
      projectOpenFailureToast = ADEToastMessage(
        text: "Couldn’t open \(failure.projectName)",
        kind: .failure,
        action: ADEToastAction(title: "Retry") { [syncService] in
          syncService.selectProject(project)
        },
        detail: failure.message
      )
      syncService.projectOpenFailure = nil
    }
    .task(id: hubLayoutKey) {
      loadHubLayoutForConnection(hubLayoutKey)
    }
    // A connect past the live limit dropped the oldest computer: say which.
    .onChange(of: machineFleet.autoDisconnectNotice) { _, notice in
      guard let notice else { return }
      projectOpenFailureToast = ADEToastMessage(text: notice.message, kind: .info)
      machineFleet.autoDisconnectNotice = nil
    }
    .task(id: workSessionDeepLinkKey) {
      handleRequestedWorkSessionNavigation()
    }
  }

  /// The inner display's Home is two pages, each its own navigation stack (the
  /// trailing one's toolbar is the edge bar), so it cannot sit inside the
  /// phone's single stack: a stack nested in another merges into its bar.
  private var usesWideHome: Bool {
    duo.isWide && openChatTarget == nil && !isNoMachineBlankState
  }

  @ViewBuilder
  private var hubRoot: some View {
    if usesWideHome {
      connectedHub
    } else {
      NavigationStack {
        ZStack(alignment: .top) {
          ADEColor.pageBackground.ignoresSafeArea()
          if openChatTarget != nil {
            HubCoverParkingSurface()
          } else if isNoMachineBlankState {
            HubNoMachineState(onConnectSuccess: triggerConnectBeat)
          } else {
            connectedHub
          }
        }
        .navigationDestination(isPresented: $personalChatsPresented) {
          PersonalChatsScreen(scouts: true)
        }
      }
      // `daex://bot/<id>` with no project open: the Scouts list (it opens the scout).
      .onChange(of: bots.openRequest?.id) { _, _ in openScoutsForLink() }
      .onAppear { openScoutsForLink() }
      .hubHeaderStaysOnTop()
    }
  }

  private func openScoutsForLink() {
    guard bots.openRequest?.target == .hub else { return }
    bots.openRequest = nil
    personalChatsPresented = true
  }

  /// Shows the pending Hub notice as a toast, once the Hub is what the user
  /// sees. While the Linear, Cursor Cloud or GitHub Issues pane is up (it may
  /// hold a draft, so it is never closed for this), the notice is held and
  /// shown when the pane closes, however long that takes.
  private func showHubNoticeIfVisible() {
    guard let notice = syncService.hubNotice else { return }
    if syncService.hubIsCoveredBySheet {
      heldHubNoticeId = notice.id
      return
    }
    let wasHeld = heldHubNoticeId == notice.id
    heldHubNoticeId = nil
    syncService.hubNotice = nil
    // A notice raised while the Hub could not show at all (signed out, still
    // launching) is about a tap the user has long moved past.
    guard wasHeld || notice.isFresh() else { return }
    openChatTarget = nil
    projectOpenFailureToast = ADEToastMessage(text: notice.message, kind: .info)
  }

  private func handleCreated(_ created: HubCreatedChat) {
    createdToast = created
    // Nudge a fresh roster so the new chat surfaces under its project promptly,
    // even if the create routed into a project that wasn't the active one.
    syncService.requestRosterSnapshot()
    toastDismissTask?.cancel()
    toastDismissTask = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 5_000_000_000)
      if !Task.isCancelled { dismissToast() }
    }
  }

  private func dismissToast() {
    toastDismissTask?.cancel()
    createdToast = nil
  }

  private func triggerConnectBeat() {
    connectBeatTask?.cancel()
    withAnimation(.spring(response: 0.3, dampingFraction: 0.7)) { showConnectBeat = true }
    connectBeatTask = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 750_000_000)
      guard !Task.isCancelled else { return }
      withAnimation(.easeOut(duration: 0.2)) { showConnectBeat = false }
    }
  }

  private func openCreated(_ created: HubCreatedChat) {
    dismissToast()
    let chat = RemoteRosterChat(
      id: created.sessionId, laneId: "", chatSessionId: nil, title: nil, provider: created.provider, model: nil,
      toolType: created.stubToolType,
      status: .running, awaitingInput: nil, pinned: nil, archived: nil, lastActivityAt: nil, preview: nil
    )
    // A chat on another machine (a cloud lane's computer) opens through that machine.
    if let machineKey = created.machineKey {
      guard let project = machineFleet.machine(for: machineKey)?.projects.first(where: { $0.projectId == created.projectId }) else { return }
      openChatTarget = HubChatTarget(project: project.asRemoteMachineProjectSummary, lane: nil, chat: chat, machineKey: machineKey)
      return
    }
    guard let project = syncService.projects.first(where: { $0.id == created.projectId }) else { return }
    openChatTarget = HubChatTarget(project: project, lane: nil, chat: chat)
  }

  @MainActor
  private func handleRequestedWorkSessionNavigation() {
    guard let request = syncService.requestedWorkSessionNavigation else { return }
    // A chat already open here yields to a tap from outside the app (a push, a
    // widget, the Live Activity): that tap names the chat the user wants now.
    // An in-app request never replaces the open chat.
    guard openChatTarget == nil || request.origin == .external else { return }
    if request.origin == .external, let fleetTarget = syncService.fleetChatTarget(for: request) {
      openChatTarget = HubChatTarget(
        project: fleetTarget.project.asRemoteMachineProjectSummary,
        lane: fleetTarget.lane,
        chat: fleetTarget.chat,
        machineKey: fleetTarget.machineKey
      )
      if request.attentionItemId != nil {
        Task { await AccountService.shared.acknowledgeAttentionNavigation(request.attentionItemId) }
      }
      syncService.requestedWorkSessionNavigation = nil
      return
    }
    // ContentView and Work observe the same request concurrently during a root
    // transition. Hub only consumes requests assigned to Hub by the shared
    // decision table; active-project rows remain for Work to open.
    guard syncService.navigationDestination(request) == .hub else {
      // Hub is also the cold-launch root. An active/legacy request may already
      // exist before ContentView installs its onChange observer, so hand it to
      // the newly mounted Work root instead of leaving both surfaces waiting.
      syncService.closeProjectHub()
      return
    }
    guard let target = syncService.rosterNavigationTarget(for: request) else {
      if !canShowProjects {
        requestedRosterLookupRequestId = nil
      } else if requestedRosterLookupRequestId != request.id {
        requestedRosterLookupRequestId = request.id
        syncService.requestRosterSnapshot()
        // A paged roster may hold the chat only on the host: ask for it by id.
        // Its arrival moves the roster revision, which runs this again.
        let sessionId = request.sessionId
        Task { await syncService.loadOlderRosterChatForNavigation(sessionId: sessionId) }
      }
      return
    }
    requestedRosterLookupRequestId = nil
    openChatTarget = HubChatTarget(
      project: target.project,
      lane: target.lane,
      chat: target.chat
    )
    if request.attentionItemId != nil {
      Task {
        await AccountService.shared.acknowledgeAttentionNavigation(
          request.attentionItemId
        )
      }
    }
    syncService.requestedWorkSessionNavigation = nil
  }

  private var chatsAttentionCount: Int {
    syncService.personalChatSessions.filter {
      $0.archivedAt == nil && ($0.awaitingInput == true || $0.status == "awaiting-input")
    }.count
  }

  private var connectedHub: some View {
    hubContent
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    // Rebuild the active project's local roster whenever its sessions/lanes
    // change or the active project switches.
    .task(id: rebuildKey) {
      guard rebuildKey != nil else { return }
      activeRoster = syncService.buildActiveProjectLocalRoster()
      activeRosterProjectId = syncService.activeProjectId
      rebuildHubProjectPresentations()
    }
    .task(id: hubPresentationKey) {
      guard hubPresentationKey != nil else { return }
      rebuildHubProjectPresentations()
    }
    .task(id: rosterRequestKey) {
      guard rosterRequestKey != nil, canShowProjects else { return }
      syncService.requestRosterSnapshot()
    }
    .task(id: personalChatsRefreshKey) {
      guard personalChatsRefreshKey != nil else { return }
      _ = try? await syncService.refreshPersonalChats(includeArchived: true)
    }
    // Launches set up in other projects get no pushes. While the Hub is on
    // screen and one is still moving, pull those projects every few seconds;
    // the loop ends as soon as nothing is pending.
    .task(id: foreignLaunchRefreshActive) {
      guard foreignLaunchRefreshActive else { return }
      while !Task.isCancelled {
        await syncService.refreshForeignProjectChatLaunches()
        guard !syncService.foreignChatLaunchRefreshScopes().isEmpty else { return }
        try? await Task.sleep(nanoseconds: 3_000_000_000)
      }
    }
    .task(id: machineFleet.machines) { rebuildHubProjectPresentations() }
    .onChange(of: machineFleet.restingCloudMachines) { _, _ in rebuildHubProjectPresentations() }
    .onChange(of: syncService.focusedMachineListsWork) { _, _ in rebuildHubProjectPresentations() }
    .onChange(of: switchingRemoteProjectId) { _, _ in rebuildHubProjectPresentations() }
    .task(id: accountRebuildKey) {
      guard accountRebuildKey != nil else { return }
      rebuildHubProjectPresentations()
    }
    // A signed-in phone with no computer of its own yet (a new install, a
    // fresh sign-in) connects to the person's most recently active online
    // computer by itself, once per launch, instead of waiting on a tap.
    .task(id: hubAutoConnectKey) {
      guard hubAutoConnectAllowed else { return }
      // Nothing else reads the account's computers on a plain launch.
      if account.machines.isEmpty { await account.loadMachines() }
      // Tells the account's own computers from its ADE Cloud ones; the key
      // re-runs this task when that read lands.
      syncService.refreshCloudServerIfStale()
      guard !Task.isCancelled, let machine = hubAutoConnectCandidate else { return }
      // The sign-in can still be settling: wait briefly for its pairing
      // authorization rather than spend the one attempt without it.
      var authorization = AccountService.shared.currentPairingAuthorization
      for _ in 0..<20 where authorization == nil {
        try? await Task.sleep(nanoseconds: 500_000_000)
        guard !Task.isCancelled else { return }
        authorization = AccountService.shared.currentPairingAuthorization
      }
      guard let authorization else { return }
      hubAutoConnectLog.notice("hub_auto_connect start machine=\(machine.displayName, privacy: .private)")
      HubScreen.autoConnectAttempted = true
      // Its own task: this one is keyed on the connection state, which the
      // connect itself changes, and that would cancel the connect.
      Task { @MainActor [syncService] in
        _ = await syncService.pairWithAccountMachine(machine, authorization: authorization)
      }
    }
    // The Hub coming into view reads the account list (at most once a minute).
    .task(id: hubIsActive) {
      if hubIsActive { accountProjects.refreshIfStale() }
    }
  }

  /// The inner display gets the two-page Home; every other iPhone (and the
  /// Duo's outer display) keeps today's single roster, unchanged.
  @ViewBuilder
  private var hubContent: some View {
    if duo.isWide {
      wideHome
    } else {
      phoneHub
    }
  }

  /// The toolbar's actions, shared by every form of the Hub.
  private var hubToolbarActions: HubToolbarActions {
    HubToolbarActions(
      // Scouts live on the account, so the entry shows with or without a
      // machine that has personal chats.
      chatsAvailable: syncService.supportsPersonalChats || AccountService.shared.isSignedIn,
      chatsAttentionCount: chatsAttentionCount + bots.attentionCount,
      onAdd: { addProjectSheetPresented = true },
      onOpenChats: { personalChatsPresented = true },
      onOpenActivity: { syncService.attentionDrawerPresented = true },
      onOpenSettings: { syncService.settingsPresented = true }
    )
  }

  /// Two pages: every project, and the agents across them by status (see
  /// `DuoHomeWide`); Chats pushes on the projects page.
  private var wideHome: some View {
    DuoHomeWide(
      presentations: hubOverviewPresentations,
      actions: hubToolbarActions,
      // Local folders of other reachable computers have agents too. Only a
      // computer that is really connecting says so; with none (an account
      // that runs on ADE Cloud, or a machine that dropped) the list shows
      // its empty state instead of "Connecting" forever.
      showsOverview: canShowProjects || !hubOverviewPresentations.isEmpty
        || !hubComputerConnecting,
      onOpenAgent: { item in
        openHubChat(item.row.chat, lane: item.lane, project: item.project)
      },
      chatsPresented: $personalChatsPresented,
      title: { HubLiveConnectionMenu() },
      projects: { rosterList },
      composer: { composerBar },
      chatsDestination: { PersonalChatsScreen(scouts: true) }
    )
  }

  private var phoneHub: some View {
    HubPhoneLayout(
      composerExpanded: $composerExpanded,
      actions: hubToolbarActions,
      title: { HubLiveConnectionMenu() },
      filterBar: { rosterFilterBar },
      roster: { rosterList },
      composer: { composerBar }
    )
  }

  @ViewBuilder
  private var rosterFilterBar: some View {
    // The local folders follow the filter too, so it stays while only they
    // are left.
    if !hubProjectPresentations.isEmpty || !localSections.isEmpty {
      HubRosterFilterBar(counts: hubRosterFilterCounts, selection: $rosterFilter)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }
  }

  @ViewBuilder
  private var composerBar: some View {
    // Kept while a send switches machines: the primary is reconnecting, and the
    // draft and any error belong to this composer.
    // Select mode puts its own bar under the list instead.
    // Signed in, it stays while the primary is unreachable: ADE Cloud and the
    // other machines still take a chat.
    if (canShowProjects || composerSwitchingMachine || account.isSignedIn) && !selecting {
      // The list ends above it: the composer is the screen's footer, never a
      // layer over the last rows.
      HubInlineComposer(
        expanded: $composerExpanded,
        onCreated: handleCreated,
        onMachineSwitch: { composerSwitchingMachine = $0 }
      )
    }
  }

  private var rosterList: some View {
    ScrollView {
      // The grid sizes its own columns to the width, so it fills the page
      // edge to edge (with the usual margins) at any width.
      LazyVStack(spacing: 8) {
        rosterRows
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 16)
      .padding(.top, 8)
      .padding(.bottom, 16)
    }
    .scrollIndicators(.hidden)
    .scrollDismissesKeyboard(.interactively)
    // While selecting, Select all, the count and Remove… sit under the list
    // they act on, on every form of the Hub.
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if selecting {
        HubSelectionBar(
          selected: selectedPresentations.count,
          total: selectableIds.count,
          onSelectAll: toggleSelectAll,
          onHide: hideSelected,
          onRemove: removeSelected
        )
        .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    // Pull to refresh: the account list, the computers, and the live rosters.
    .refreshable {
      await reloadAccount()
      if canShowProjects { syncService.requestRosterSnapshot() }
    }
  }

  @ViewBuilder
  private var rosterRows: some View {
    // Keep the project catalog mounted while a switch is in flight: only fall
    // back to the connecting card when there's nothing to show yet. The
    // switching row carries its own spinner and the others disable, so the list
    // never blanks to a full-screen connecting swap (M12).
    let statusInputs = accountStatusInputs
    // A failed wake of an ADE Cloud computer stays until it is closed, so it
    // sits in the list and covers nothing (the wake itself is the overlay).
    if syncService.anyWakingCloudMachineName == nil, let failure = syncService.anyCloudWakeFailure {
      CloudComputerWakeFailedBanner(
        message: failure.message,
        action: .dismiss { syncService.clearCloudWakeFailure(fleetKey: failure.fleetKey) },
        insetsFromEdges: false
      )
    }
    if let notice = hubAccountNotice(statusInputs) {
      HubAccountStatusCard(
        notice: notice,
        onRetryList: { Task { await reloadAccount() } },
        onReconnect: { Task { await syncService.reconnectIfPossible(userInitiated: true) } },
        onConnectComputer: { syncService.presentSettings(.machines) },
        onOpenSettings: { syncService.settingsPresented = true }
      )
    }
    // While selecting, the header stays so Done can end select mode, also
    // when the last row went away.
    if selecting || !hubProjectPresentations.isEmpty || !localSections.isEmpty || !hiddenEntries.isEmpty {
      HubProjectsHeader(
        title: "Projects",
        count: hubListCount,
        hidden: hiddenEntries,
        selecting: selecting,
        canSelect: !hubProjectPresentations.isEmpty || !localSections.isEmpty,
        onToggleSelect: toggleSelecting,
        onShowHidden: { hiddenList.show($0) }
      )
    }
    if !selecting, !hubProjectPresentations.isEmpty || !localSections.isEmpty {
      WorkInlineSearchField(text: $projectSearch, prompt: "Search projects")
        .accessibilityIdentifier("hub-project-search")
    }
    if hubProjectPresentations.isEmpty, hiddenEntries.contains(where: { $0.computerKey == nil }) {
      // Every project is hidden on this phone: say so, not "no projects".
      Text("Every project is hidden on this iPhone. Use \u{201C}hidden\u{201D} above to show them again.")
        .font(.system(size: 13))
        .foregroundStyle(ADEColor.textMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 2)
        .padding(.vertical, 8)
    } else if hubProjectPresentations.isEmpty {
      HubAccountEmptyCard(
        kind: hubAccountEmptyKind(statusInputs),
        onRetryList: { Task { await reloadAccount() } },
        onConnectComputer: { syncService.presentSettings(.machines) },
        onAddProject: { addProjectSheetPresented = true }
      )
    } else if filteredHubProjectPresentations.isEmpty, hubSearching {
      if filteredLocalSections.isEmpty {
        Text("Nothing matches \u{201C}\(projectSearch.trimmingCharacters(in: .whitespaces))\u{201D}. The search looks at project names and repositories.")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.textMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 2)
          .padding(.vertical, 8)
      }
    } else if filteredHubProjectPresentations.isEmpty {
      HubRosterFilterEmptyState(filter: effectiveRosterFilter)
    } else {
      LazyVGrid(columns: HubProjectGridMetrics.columns, spacing: HubProjectGridMetrics.spacing) {
      ForEach(filteredHubProjectPresentations) { presentation in
        projectTile(presentation)
      }
      }
    }
    ForEach(filteredLocalSections) { section in
      HubLocalFolderSection(
        computerName: section.computerName,
        searching: hubSearching,
        presentations: section.presentations,
        gitHubIdentities: gitHubIdentityByCard,
        selectedIds: selecting ? selectedIds : nil,
        onOpen: { openLocalFolder($0.project) },
        onToggle: { toggleSelection($0.project.id) },
        onHide: { hideOnPhone([$0]) },
        onRemove: { presentRemoval([$0]) }
      )
      .padding(.top, 14)
    }
  }

  private func projectTile(_ presentation: HubProjectPresentation) -> some View {
    let project = presentation.project
    let orderKey = hubOrderKey(project.id)
    let accountOnly = accountOnlyProjects[project.id]
    let accountId = accountJoin.accountIdByCardId[project.id] ?? accountOnly?.id
    let chip = hubComputerChip(for: project, accountOnly: accountOnly)
    return HubProjectTile(
      presentation: presentation,
      machineLabel: chip.label,
      machineCount: chip.total,
      machineLive: chip.live,
      subtitle: hubTileSubtitle(project, accountId: accountId),
      selection: selecting ? selectedIds.contains(project.id) : nil,
      canChangeIcon: accountOnly == nil && hubCanChangeIcon(for: project),
      canMoveToTop: projectOrder.first != orderKey,
      canShowLocation: accountProjects.governsHub && accountId != nil,
      accountProjectId: accountId,
      otherFolders: otherFolders(ofCard: project.id, accountProject: accountId),
      onOpenProject: {
        if selecting {
          toggleSelection(project.id)
        } else if let accountOnly {
          // No computer shows this project: its tabs open with ADE Cloud
          // and GitHub, the same tabs as with a computer.
          syncService.openAccountProjectScope(accountOnly.id)
        } else {
          openHubProject(project)
        }
      },
      onOpenFolder: { folder in
        if let machineKey = folder.machineKey {
          openFleetCopy(folder.project, onMachine: machineKey)
        } else {
          openHubProject(folder.project)
        }
      },
      onChangeIcon: { png in changeHubProjectIcon(project, png: png) },
      onMoveToTop: { moveProjectToTop(orderKey) },
      onHide: { hideOnPhone([presentation]) },
      onRemove: { presentRemoval([presentation]) },
      onLocation: {
        guard let accountId else { return }
        locationTarget = HubAccountHomeTarget(id: accountId)
      }
    )
    .equatable()
    .draggable(orderKey)
    .dropDestination(for: String.self) { items, _ in
      guard let draggedId = items.first else { return false }
      moveProject(draggedId, onto: orderKey)
      return true
    }
    // While one project is switching in, the tapped row shows its own
    // spinner and every other row is disabled + dimmed so the catalog
    // stays visible but non-interactive (M12).
    .disabled(syncService.isProjectSwitching && !presentation.isSwitching)
    .opacity(syncService.isProjectSwitching && !presentation.isSwitching ? 0.55 : 1)
  }

  /// The line under a tile's name: the account project's GitHub address, or
  /// the folder's own `owner/name`. Never a folder path.
  private func hubTileSubtitle(_ project: MobileProjectSummary, accountId: String?) -> String? {
    if let accountId, let accountProject = accountProjectById[accountId] ?? accountOnlyProjects[accountId] {
      return accountProject.addressLabel
    }
    return gitHubIdentityByCard[project.id]
  }

  // MARK: Other machines, folded in

  private func openHubProject(_ project: MobileProjectSummary) {
    // The user chose a project: a chat open still waiting on its machine
    // must not move the phone to that machine later.
    pendingHubChatOpen = nil
    guard let owner = preferredFleetOwner(project.id) else {
      if focusedMachineLeftAccount(cardId: project.id) {
        // Its machine left the account (a deleted ADE Cloud lane): open a
        // connected computer's copy, else the project's account view, else
        // any other copy; never the gone machine ("ADE Cloud is offline").
        let others = (fleetMerge.projectLocations[project.id] ?? []).filter { $0.machineKey != syncService.focusedMachineKey }
        if let live = others.first(where: { machineFleet.machine(for: $0.machineKey)?.state == .live }) {
          openFleetCopy(live.project, onMachine: live.machineKey, cardId: project.id)
          return
        }
        if let accountId = accountJoin.accountIdByCardId[project.id] {
          syncService.openAccountProjectScope(accountId)
          return
        }
        if let copy = others.first {
          openFleetCopy(copy.project, onMachine: copy.machineKey, cardId: project.id)
          return
        }
      }
      syncService.selectProject(project, accountProjectId: accountJoin.accountIdByCardId[project.id])
      return
    }
    // Lives only on another machine: focus that machine, then open it there.
    switch hubCardOpenAvoidingGoneComputers(
      preferred: owner,
      locations: fleetMerge.projectLocations[project.id] ?? [],
      accountProjectId: accountJoin.accountIdByCardId[project.id],
      isGone: computerLeftAccount,
      isLive: { machineFleet.machine(for: $0)?.state == .live }
    ) {
    case .copy(let copy):
      openFleetCopy(copy.project, onMachine: copy.machineKey, cardId: project.id)
    case .accountProject(let accountId):
      syncService.openAccountProjectScope(accountId)
    case .unavailable:
      projectOpenFailureToast = ADEToastMessage(
        text: "Couldn’t open \(project.displayName)",
        kind: .failure,
        detail: "Its \(Brand.cloudName) computers were deleted, and this account doesn't list the project. Its chats are still in Activity, saved."
      )
    }
  }

  /// A computer the account no longer has: a deleted ADE Cloud computer (its
  /// saved copies' key, or a cloud key the server lists gone or not at all).
  private func computerLeftAccount(_ machineKey: String) -> Bool {
    if machineKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix) { return true }
    guard syncService.isCloudFleetKey(machineKey) else { return false }
    return syncService.cloudComputerLeftAccount(fleetKey: machineKey)
  }

  /// The copy a card opens on when the focused computer has none: a
  /// connected computer first, then one that is connecting, then an ADE
  /// Cloud computer (opening it wakes it, which costs money, so only when no
  /// connected copy can serve), then the rest. Ties keep the card's own order.
  /// A card on the focused machine, when the account no longer has that
  /// machine (an ADE Cloud lane deleted with its computer): an unconnected
  /// focus the phone can't reach again.
  private func focusedMachineLeftAccount(cardId: String) -> Bool {
    let account = AccountService.shared
    guard fleetMerge.projectOwners[cardId] == nil,
          syncService.connectionState != .connected,
          let focusedKey = syncService.focusedMachineKey
    else { return false }
    // An ADE Cloud computer: the server's word decides (a sleeping one is
    // still the account's), even while the account's machine list still
    // names a deleted one.
    if syncService.isCloudFleetKey(focusedKey) { return syncService.cloudComputerLeftAccount(fleetKey: focusedKey) }
    return account.machinesState == .loaded && account.machine(forFleetKey: focusedKey) == nil
  }

  private func preferredFleetOwner(_ cardId: String) -> HubRemoteOwner? {
    guard let owner = fleetMerge.projectOwners[cardId] else { return nil }
    let candidates = [owner] + (fleetMerge.projectLocations[cardId] ?? []).filter { $0.machineKey != owner.machineKey }
    func rank(_ location: HubRemoteOwner) -> Int {
      let state = machineFleet.machine(for: location.machineKey)?.state
      let isCloud = syncService.cloudMachineFleetKeys.contains(location.machineKey)
      if state == .live { return 0 }
      // A computer the account shows awake, or an ADE Cloud computer that is
      // running, serves it without waking (and paying for) a sleeping one.
      // A computer the phone keeps dialing but the account shows asleep or
      // gone does not answer: it ranks after a cloud copy.
      // A cloud computer's own row says whether it runs; a paired one that
      // sleeps is not in the resting list.
      let cloudAwake = isCloud && (syncService.cloudServerInstance(fleetKey: location.machineKey)?.isAwake
        ?? !machineFleet.restingCloudMachines.contains { $0.machineKey == location.machineKey })
      if isCloud ? cloudAwake : machineFleet.accountShowsAwake(location.machineKey) { return 1 }
      if isCloud { return 2 }
      return 3
    }
    var best = owner
    var bestRank = rank(owner)
    for location in candidates.dropFirst() where rank(location) < bestRank {
      best = location
      bestRank = rank(location)
    }
    return best
  }

  /// A local folder opens on its own computer, or on another reachable
  /// computer that holds it when that one is offline.
  private func openLocalFolder(_ project: MobileProjectSummary) {
    let owner = cardComputer(project.id)
    guard !owner.reachable,
          let holder = reachableHolders(project.id).first,
          let machineKey = holder.phoneKey,
          machineKey != syncService.focusedMachineKey
    else {
      openHubProject(project)
      return
    }
    openFleetCopy(holder.project, onMachine: machineKey, cardId: project.id)
  }

  /// Focuses `machineKey` and opens its own `project` there.
  private func openFleetCopy(_ project: MobileProjectSummary, onMachine machineKey: String, cardId: String? = nil) {
    pendingHubChatOpen = nil
    let switching = cardId ?? project.id
    switchingRemoteProjectId = switching
    Task { @MainActor in
      await syncService.openProject(project, onMachine: machineKey)
      if switchingRemoteProjectId == switching { switchingRemoteProjectId = nil }
    }
  }

  private func openHubChat(_ chat: RemoteRosterChat, lane: RemoteRosterLane?, project: MobileProjectSummary) {
    pendingHubChatOpen = nil
    guard let owner = fleetMerge.chatOwners[chat.id] else {
      openChatTarget = HubChatTarget(project: project, lane: lane, chat: chat)
      return
    }
    // The chat's own lane id on its machine, not the Hub's namespaced one.
    var ownChat = chat
    if let ownLane = owner.lane { ownChat.laneId = ownLane.id }
    let state = machineFleet.machine(for: owner.machineKey)?.state
    // An ADE Cloud chat opens at once, also while its computer is asleep or
    // deleted: it reads its saved copy, and reading never wakes the computer.
    if state == .live || state == .connecting || syncService.isCloudFleetKey(owner.machineKey) {
      openChatTarget = HubChatTarget(project: owner.project, lane: owner.lane, chat: ownChat, machineKey: owner.machineKey)
      return
    }
    // No live roster connection to that machine (paused or offline): connect
    // it next to the others and open the chat there. Only when that fails (an
    // older ADE there, or it stays unreachable) does the phone make it the
    // home machine, keeping the previous one connected.
    let request = UUID()
    pendingHubChatOpen = request
    Task { @MainActor in
      if state != .needsUpdate, await machineFleet.connect(machineKey: owner.machineKey, timeout: .seconds(8)) {
        guard pendingHubChatOpen == request else { return }
        openChatTarget = HubChatTarget(project: owner.project, lane: owner.lane, chat: ownChat, machineKey: owner.machineKey)
        return
      }
      guard pendingHubChatOpen == request,
            await syncService.switchFocusKeepingPrevious(toMachineKey: owner.machineKey),
            pendingHubChatOpen == request
      else { return }
      openChatTarget = HubChatTarget(project: owner.project, lane: owner.lane, chat: ownChat)
    }
  }

  // MARK: Project card actions

  /// Every other machine that has this project, with its own id and root.
  private func hubProjectLocations(_ project: MobileProjectSummary) -> [HubRemoteOwner] {
    fleetMerge.projectLocations[project.id] ?? []
  }

  /// The card's machine chip: one machine's name, or "N machines". Nil while
  /// the phone knows a single machine, where it would only repeat itself.
  private func hubMachineLabel(for project: MobileProjectSummary) -> String? {
    guard machineFleet.machines.contains(where: \.isWanted) else { return nil }
    let others = hubProjectLocations(project)
    let onFocused = fleetMerge.projectOwners[project.id] == nil
    let count = others.count + (onFocused ? 1 : 0)
    if count > 1 { return "\(count) computers" }
    if onFocused { return syncService.focusedMachineDisplayName }
    guard let key = others.first?.machineKey else { return nil }
    return machineFleet.machine(for: key)?.name ?? "Another computer"
  }

  private func hubMachineCount(for project: MobileProjectSummary) -> Int {
    hubProjectLocations(project).count + (fleetMerge.projectOwners[project.id] == nil ? 1 : 0)
  }

  /// A card's computer chip: an account project's counts every computer
  /// with a copy and how many are connected (`hubAccountProjectChip`); any
  /// other card keeps the machine count.
  private func hubComputerChip(for project: MobileProjectSummary, accountOnly: AccountProject?) -> HubComputerChip {
    if let accountOnly { return hubAccountOnlyChip(accountOnly, machines: account.machines) }
    guard let accountId = accountJoin.accountIdByCardId[project.id],
          let accountProject = accountProjectById[accountId] else {
      return HubComputerChip(label: hubMachineLabel(for: project), total: hubMachineCount(for: project), live: nil)
    }
    func accountKey(_ fleetKey: String) -> String {
      account.accountMachineKey(forFleetKey: fleetKey) ?? fleetKey
    }
    var holders: [HubChipHolder] = []
    if fleetMerge.projectOwners[project.id] == nil, let focusedKey = syncService.focusedMachineKey {
      holders.append(HubChipHolder(
        accountKey: accountKey(focusedKey),
        name: syncService.focusedMachineDisplayName,
        isLive: syncService.connectionState == .connected
      ))
    }
    for location in hubProjectLocations(project) {
      let machine = machineFleet.machine(for: location.machineKey)
      holders.append(HubChipHolder(accountKey: accountKey(location.machineKey), name: machine?.name, isLive: machine?.state == .live))
    }
    return hubAccountProjectChip(accountProject, holders: holders, machines: account.machines)
  }

  /// Reads the account's projects and computers again (pull to refresh and
  /// Try again): a failed read lost both, so a retry needs both.
  private func reloadAccount() async {
    async let list: Void = accountProjects.refresh()
    async let machines: Void = account.loadMachines()
    _ = await (list, machines)
  }

  /// The key the saved order uses: the account project id when the card shows
  /// one (the same on every machine), else the card's own id.
  private func hubOrderKey(_ cardId: String) -> String {
    accountJoin.accountIdByCardId[cardId] ?? cardId
  }

  /// Change icon… shows when a machine the project is on can store one.
  private func hubCanChangeIcon(for project: MobileProjectSummary) -> Bool {
    if fleetMerge.projectOwners[project.id] == nil, syncService.supportsProjectIcon { return true }
    return hubProjectLocations(project).contains { location in
      machineFleet.connection(for: location.machineKey)?.supportsProjectIcon == true
    }
  }

  /// Sends a picked icon to every machine the project is on, each with its
  /// own project id and root (a project on several machines shows the same
  /// icon on all of them). A machine that is offline or too old is named in
  /// the toast; the others still change.
  private func changeHubProjectIcon(_ project: MobileProjectSummary, png: Data) {
    let onFocused = fleetMerge.projectOwners[project.id] == nil
    let locations = hubProjectLocations(project)
    Task { @MainActor in
      let failures = await hubSendProjectIcon(
        project, png: png, onFocused: onFocused, locations: locations, sync: syncService, fleet: machineFleet
      )
      projectOpenFailureToast = failures.isEmpty
        ? ADEToastMessage(text: "Changed the icon for \(project.displayName).", kind: .info)
        : ADEToastMessage(text: "Couldn’t change the icon on \(failures.joined(separator: "; "))", kind: .failure)
    }
  }

  /// The order a move starts from: the saved one, else the cards as shown.
  private var currentHubOrder: [String] {
    projectOrder.isEmpty ? hubProjectPresentations.map { hubOrderKey($0.project.id) } : projectOrder
  }

  /// Move to top: the phone's own project order (desktop's "Pin to top"
  /// lives in its recents; the Hub's order is this phone's).
  private func moveProjectToTop(_ projectId: String) {
    applyHubOrder(hubOrderMovingToTop(currentHubOrder, id: projectId))
  }

  /// Drag-reorder: drop `draggedId` onto `targetId`, moving it into that slot.
  /// Purely local — desktop ordering is untouched.
  private func moveProject(_ draggedId: String, onto targetId: String) {
    guard let order = hubOrderMoving(currentHubOrder, draggedId, onto: targetId) else { return }
    applyHubOrder(order)
  }

  private func applyHubOrder(_ order: [String]) {
    ADEHaptics.light()
    withAnimation(.easeInOut(duration: 0.22)) {
      projectOrder = order
      rebuildHubProjectPresentations()
    }
    persistHubLayout()
  }

  private var foreignLaunchRefreshActive: Bool {
    hubIsActive
      && canShowProjects
      && scenePhase == .active
      && !syncService.foreignChatLaunchRefreshScopes().isEmpty
  }

  /// Composite key that changes whenever the active project's local chat/lane
  /// data does, driving an `activeRoster` rebuild.
  private var rebuildKey: String? {
    guard hubIsActive else { return nil }
    return "\(syncService.activeProjectId ?? "-")|\(syncService.workProjectionRevision)|\(syncService.lanesProjectionRevision)"
  }

  private var workSessionDeepLinkKey: String? {
    // An outside tap (push, widget, Live Activity) is handled even while a chat
    // is open here, because it replaces that chat; an in-app request waits.
    guard syncService.shouldShowProjectHub,
          let request = syncService.requestedWorkSessionNavigation,
          openChatTarget == nil || request.origin == .external else { return nil }
    return [
      request.id,
      String(syncService.rosterRevision),
      rosterNavigationCatalogRevisionKey(syncService.projects),
      String(describing: syncService.connectionState),
    ].joined(separator: "|")
  }

  /// Display order: the user's persisted manual order first, with any project
  /// not yet placed falling back to alphabetical. Stable so viewing a project
  /// never reorders the hub.
  private var hubProjects: [MobileProjectSummary] {
    let projects = syncService.projects
    guard !projectOrder.isEmpty else {
      return projects.sorted {
        $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending
      }
    }
    let rankById = Dictionary(projectOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
    return projects.sorted { lhs, rhs in
      switch (rankById[hubOrderKey(lhs.id)], rankById[hubOrderKey(rhs.id)]) {
      case let (l?, r?): return l < r
      case (.some, .none): return true
      case (.none, .some): return false
      case (.none, .none):
        return lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName) == .orderedAscending
      }
    }
  }

  private var hubRosterFilterCounts: [HubRosterFilter: Int] {
    Dictionary(uniqueKeysWithValues: HubRosterFilter.allCases.map { filter in
      // The local folders are filtered too, so their chats count.
      // A project's second folders are folded into its tile; their chats count.
      (filter, hubRosterFilterCount(hubProjectPresentations + shownDuplicateFolders + localSections.flatMap(\.presentations), filter: filter))
    })
  }

  /// The second folders whose project has a tile on the list; a hidden
  /// project's folders count nowhere.
  var shownDuplicateFolders: [HubProjectPresentation] {
    let shown = Set(hubProjectPresentations.compactMap { accountJoin.accountIdByCardId[$0.project.id] })
    return duplicatePresentations.filter { accountJoin.duplicateCardIds[$0.project.id].map(shown.contains) ?? false }
  }

  /// A search is typed: the lists show only what matches it.
  var hubSearching: Bool { !projectSearch.trimmingCharacters(in: .whitespaces).isEmpty }

  /// A card matches the search by its name or its `owner/name`.
  func hubCardMatchesSearch(_ project: MobileProjectSummary) -> Bool {
    let accountId = accountJoin.accountIdByCardId[project.id] ?? accountOnlyProjects[project.id]?.id
    return hubProjectMatchesSearch(projectSearch, name: project.displayName, address: hubTileSubtitle(project, accountId: accountId))
  }

  var filteredHubProjectPresentations: [HubProjectPresentation] {
    let filter = effectiveRosterFilter
    let searched = hubSearching ? hubProjectPresentations.filter { hubCardMatchesSearch($0.project) } : hubProjectPresentations
    return searched.compactMap { tile in
      if let shown = hubProjectPresentation(tile, matching: filter) { return shown }
      // A second folder of the project, folded into this tile, matches: the
      // tile stays. Its chats open from the agent page, on their own folder.
      let folders = accountJoin.accountIdByCardId[tile.project.id].map { accountId in
        duplicatePresentations.filter { accountJoin.duplicateCardIds[$0.project.id] == accountId }
      } ?? []
      return folders.contains { hubProjectPresentation($0, matching: filter) != nil } ? tile : nil
    }
  }

  /// The "Only on" sections under the status filter; a section with no
  /// matching folder is left out.
  var filteredLocalSections: [HubLocalSectionModel] {
    localSections.compactMap { section in
      let shown = section.presentations
        .filter { !hubSearching || hubProjectMatchesSearch(projectSearch, name: $0.project.displayName, address: gitHubIdentityByCard[$0.project.id]) }
        .compactMap { hubProjectPresentation($0, matching: effectiveRosterFilter) }
      guard !shown.isEmpty else { return nil }
      return HubLocalSectionModel(computerKey: section.computerKey, computerName: section.computerName, presentations: shown)
    }
  }

  /// The filter the project list honours. On the inner display the status
  /// filters choose the agent list beside it, and the projects page always
  /// shows every project.
  private var effectiveRosterFilter: HubRosterFilter {
    duo.isWide ? .all : rosterFilter
  }

  private var hubPresentationKey: String? {
    guard hubIsActive else { return nil }
    let projectKey = syncService.projects.map { project in
      [
        project.id,
        project.displayName,
        project.rootPath ?? "",
        project.lastOpenedAt ?? "",
        String(project.laneCount),
        String(project.isOpen ?? false),
      ].joined(separator: ":")
    }.joined(separator: "|")
    return [
      projectKey,
      String(syncService.rosterRevision),
      String(syncService.chatLaunchRevision),
      syncService.activeProjectId ?? "",
      String(syncService.isProjectSwitching),
      // "Only on <computer>" shows only while that computer is reachable.
      String(describing: syncService.connectionState),
    ].joined(separator: "#")
  }

  private var rosterRequestKey: String? {
    guard hubIsActive else { return nil }
    return [
      String(describing: syncService.connectionState),
      String(syncService.projects.count),
      syncService.projects.map(\.id).joined(separator: ",")
    ].joined(separator: "|")
  }

  /// Refresh badges when the Hub becomes visible on a compatible live host.
  /// The key intentionally excludes `personalChatsRevision`: the refresh
  /// mutates that revision, so including it would create a request loop.
  private var personalChatsRefreshKey: String? {
    guard hubIsActive,
          !personalChatsPresented,
          syncService.supportsPersonalChats,
          syncService.canInvokeRemoteAction("personalChats.list")
    else { return nil }
    // Keyed on the host, not on connection or hydration progress: a stable host
    // key avoids redundant refreshes while normal sync batches flow.
    return hubCollapseDefaultsConnectionKey ?? "machine"
  }

  /// Machine identity used to scope the persisted hub layout. Keyed on the host
  /// name (not the address) so a reconnect that drifts the port doesn't drop the
  /// user's saved order and expand/collapse state.
  private var hubCollapseDefaultsConnectionKey: String? {
    guard canShowProjects else { return nil }
    let host = (syncService.hostName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let key = host.isEmpty ? (syncService.currentAddress ?? "") : host
    return key.isEmpty ? nil : key
  }

  /// The saved order's scope: the account when the account list decides the
  /// projects (one order for every machine), else the machine as before.
  private var hubLayoutKey: String? {
    if accountProjects.governsHub, let userId = account.identity?.userId {
      return HubLayoutStore.accountKey(userId: userId)
    }
    return hubCollapseDefaultsConnectionKey
  }

  /// What the status line and the empty grid are decided from.
  private var accountStatusInputs: HubAccountStatusInputs {
    hubAccountStatusInputs(
      sync: syncService,
      account: account,
      list: accountProjects,
      fleetMachines: machineFleet.machines,
      hasCards: !hubProjectPresentations.isEmpty,
      // The account list adds a GitHub project with no computer connected.
      canAddProject: canShowProjects || accountProjects.governsHub
    )
  }

  /// Rebuilds the cards when the account list or the account's computers change.
  private var accountRebuildKey: String? {
    guard hubIsActive else { return nil }
    let machines = account.machines.map { "\($0.machineKey):\($0.online)" }.joined(separator: ",")
    return "\(accountProjects.revision)|\(machines)|\(account.identity?.userId ?? "")"
  }

  /// Prefer the machine-wide roster for shape (all lanes/chats). For the active
  /// project, merge in the phone's local cache as a live overlay instead of
  /// replacing the roster; otherwise opening Versic collapses it to whichever
  /// small subset has hydrated locally and makes ADE's rows appear to vanish.
  private func rosterEntry(for project: MobileProjectSummary) -> RemoteRosterProject? {
    // Chats still being launched into a new lane show under that lane before
    // the roster (or the lane) knows about them.
    hubRosterOverlayingChatLaunches(
      baseRosterEntry(for: project),
      project: project,
      launches: syncService.chatLaunches(for: project)
    )
  }

  private func baseRosterEntry(for project: MobileProjectSummary) -> RemoteRosterProject? {
    let remoteRoster = syncService.rosterProject(for: project)
    guard syncService.isActiveProject(project),
          activeRosterProjectId == project.id,
          let activeRoster
    else {
      return remoteRoster
    }
    guard let remoteRoster else {
      return activeRoster
    }
    return hubMergedRoster(remote: remoteRoster, local: activeRoster)
  }

  private func rebuildHubProjectPresentations() {
    let focusedProjects = hubProjects
    // A machine whose work is not listed (offline past its reconnect window,
    // parked, disconnected) keeps its project cards but adds no chats or
    // lanes: the counts follow what the lists show.
    let focusedListed = syncService.focusedMachineListsWork
    let focusedRosters = focusedProjects.map { project in
      let roster = rosterEntry(for: project)
      guard !focusedListed else { return (project: project, roster: roster) }
      // No roster: the card falls back to the project's saved lane count,
      // which must not show while its work is not listed.
      var unlisted = project
      unlisted.laneCount = 0
      return (project: unlisted, roster: roster.map(hubRosterWithoutWork))
    }
    // Only machines that are connected (the user's set or the open project's):
    // a disconnected machine's last roster would keep its projects on the hub
    // (and hide the no-machine state).
    // Signed in, the account decides which folders are one project.
    let resolver: HubAccountResolver? = accountProjects.governsHub
      ? hubAccountResolver(
          live: accountProjects.liveProjects,
          removed: accountProjects.removedProjects,
          merged: accountProjects.mergedTargets,
          accountMachineKey: { [account] fleetKey in account.machine(forFleetKey: fleetKey)?.machineKey }
        )
      : nil
    let merge = hubMergeFleetRosters(
      focused: focusedRosters,
      // An asleep ADE Cloud computer lists its saved work too, also when this
      // phone never connected to it, when no other computer is connected, and
      // when it was paired for a project that is no longer open.
      machines: (machineFleet.machines.filter { $0.isWanted || $0.isCloud } + machineFleet.restingCloudMachines)
        .map(hubMachineWithListedWork),
      resolver: resolver,
      focusedMachineKey: syncService.focusedMachineKey
    )
    if merge != fleetMerge { fleetMerge = merge }
    var nextPresentations = focusedRosters.map { entry in
      buildHubProjectPresentation(
        project: entry.project,
        roster: merge.mergedRosters[entry.project.id] ?? entry.roster,
        isActive: syncService.isActiveProject(entry.project),
        isSwitching: syncService.isSwitchingProject(entry.project)
      )
    }
    nextPresentations += merge.extraProjects.map { extra in
      buildHubProjectPresentation(
        project: extra.summary,
        roster: extra.roster,
        isActive: false,
        isSwitching: switchingRemoteProjectId == extra.summary.id
      )
    }

    // The account list: match each card to its account project, hide cards of
    // removed projects, and add a card for every project no machine shows.
    var join = HubAccountJoin()
    var accountOnly: [String: AccountProject] = [:]
    var local: [HubProjectPresentation] = []
    var duplicates: [HubProjectPresentation] = []
    var hiddenMatched: [HubHiddenEntry] = []
    let hidden = hiddenList.keys
    // The stored keys that hide a folder row: any folder behind it (a merged
    // row has one per computer), under either key form.
    func folderHiddenKeys(_ cardId: String) -> Set<String> {
      hubFolderHideKeySet(cardId, merge: merge).intersection(hidden)
    }
    let cards = hubAccountJoinCards(
      focused: focusedRosters,
      merge: merge,
      focusedAccountKey: account.machine(forFleetKey: syncService.focusedMachineKey)?.machineKey,
      accountMachineKey: { [account] fleetKey in account.machine(forFleetKey: fleetKey)?.machineKey }
    )
    // Each card's GitHub `owner/name`: the folder's own, else its roster's
    // origin (a card from another computer's roster has only that).
    var identities: [String: String] = [:]
    for card in cards { if let identity = card.gitHubIdentity { identities[card.cardId] = identity } }
    for presentation in nextPresentations {
      if let slug = presentation.project.hubRepositorySlug { identities[presentation.project.id] = slug }
    }
    if identities != gitHubIdentityByCard { gitHubIdentityByCard = identities }
    if accountProjects.governsHub {
      // The account list is the one source of the main list: one card per
      // project, whatever the machines show. Folders that are no account
      // project go to "Only on <computer>".
      let pass = hubAccountCardPass(
        presentations: nextPresentations,
        cards: cards,
        live: accountProjects.liveProjects,
        removed: accountProjects.removedProjects,
        merged: accountProjects.mergedTargets,
        display: accountProjects.display,
        machines: account.machines,
        hiddenOnPhone: hidden,
        hasOwnComputer: syncService.accountHasOwnComputer(account.machines)
      )
      nextPresentations = pass.presentations
      duplicates = pass.duplicatePresentations
      join = pass.join
      accountOnly = pass.accountOnly
      for project in accountProjects.liveProjects where hidden.contains(hubHiddenAccountKey(project.id)) {
        hiddenMatched.append(HubHiddenEntry(key: hubHiddenAccountKey(project.id), name: project.name, computerKey: nil))
      }
      for presentation in pass.localPresentations {
        // A throwaway folder in a temp location is no project anyone returns to.
        if hubIsSystemTempPath(presentation.project.rootPath) { continue }
        let keys = folderHiddenKeys(presentation.project.id)
        if let key = keys.sorted().first {
          // Listed while any computer that holds it is reachable, as the
          // "Only on" row is.
          if let computer = reachableHolders(presentation.project.id, merge: merge).first {
            hiddenMatched.append(HubHiddenEntry(key: key, name: "\(presentation.project.displayName) on \(computer.name)", computerKey: computer.key, keys: keys))
          }
        } else {
          local.append(presentation)
        }
      }
      if !pass.icons.isEmpty { accountProjects.recordDisplay(pass.icons) }
      accountProjects.noteUnknownRepositories(join.unknownIdentities)
    } else {
      // The machine-only Hub (signed out, or an older server): every folder
      // is a card, less the ones removed from this list.
      nextPresentations = nextPresentations.filter { presentation in
        let keys = folderHiddenKeys(presentation.project.id)
        guard let key = keys.sorted().first else { return true }
        hiddenMatched.append(HubHiddenEntry(key: key, name: presentation.project.displayName, computerKey: nil, keys: keys))
        return false
      }
    }
    if join != accountJoin { accountJoin = join }
    if duplicates != duplicatePresentations { duplicatePresentations = duplicates }
    hiddenMatched.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    if hiddenMatched != hiddenEntries { hiddenEntries = hiddenMatched }
    let sections = hubLocalSections(local, merge: merge)
    if sections != localSections { localSections = sections }
    // A ticked card that left the list is no longer selected.
    let selectable = Set(nextPresentations.map(\.project.id) + sections.flatMap { $0.presentations.map(\.project.id) })
    if !selectedIds.isSubset(of: selectable) { selectedIds.formIntersection(selectable) }
    let byId = accountProjects.governsHub
      ? Dictionary(accountProjects.liveProjects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
      : [:]
    if byId != accountProjectById { accountProjectById = byId }
    if accountOnly != accountOnlyProjects { accountOnlyProjects = accountOnly }
    // A project merged into another on the account keeps its place as the
    // project it became.
    if let redirected = hubRedirectedOrder(projectOrder, through: accountProjects.mergedTargets) {
      projectOrder = redirected
      persistHubLayout()
    }
    if legacyOrderPending, !join.accountIdByCardId.isEmpty {
      // The order saved per machine names that machine's ids: move it to the
      // account project ids once, keeping every other id where it was.
      legacyOrderPending = false
      projectOrder = hubRedirectedOrder(projectOrder, through: join.accountIdByCardId) ?? projectOrder
      persistHubLayout()
    }
    nextPresentations = hubOrderedPresentations(nextPresentations, order: projectOrder) { cardId in
      join.accountIdByCardId[cardId] ?? cardId
    }
    if nextPresentations != hubProjectPresentations {
      hubProjectPresentations = nextPresentations
    }
    placeNewProjects(nextPresentations)
    publishActivityHiddenChats(
      cards: focusedRosters.map { ($0.project.id, merge.mergedRosters[$0.project.id] ?? $0.roster, true) }
        + merge.extraProjects.map { ($0.summary.id, Optional($0.roster), false) },
      merge: merge
    )
  }

  /// Activity counts what the Hub counts: a chat in a roster that no shown card
  /// lists (its project is hidden on this phone or removed from the account)
  /// leaves Activity, the widgets and the Live Activity too.
  /// A card none of whose chats is listed, or with no chats and not shown, is
  /// hidden: its projects on every computer go too
  /// (`SyncService.activityProjectKey`), so a chat that starts there while the
  /// Hub is not on screen stays out of Activity.
  private func publishActivityHiddenChats(
    cards: [(id: String, roster: RemoteRosterProject?, isFocused: Bool)],
    merge: HubFleetMerge
  ) {
    var listed = Set<String>()
    func collect(_ rows: [HubChatRowPresentation]) {
      for row in rows {
        listed.insert(row.chat.id)
        collect(row.childRows)
      }
    }
    for presentation in hubProjectPresentations + shownDuplicateFolders + localSections.flatMap(\.presentations) {
      for lane in presentation.lanes { collect(lane.rows) }
    }
    let shownCardIds = Set(
      (hubProjectPresentations + shownDuplicateFolders + localSections.flatMap(\.presentations)).map(\.project.id)
    )
    var hiddenChats = Set<String>()
    var hiddenProjects = Set<String>()
    for card in cards {
      let chats = card.roster?.chats ?? []
      for chat in chats where !listed.contains(chat.id) { hiddenChats.insert(chat.id) }
      // A shown card is never hidden, also when each of its chats is
      // archived: a new chat in it belongs in Activity.
      let cardHidden = !shownCardIds.contains(card.id) && !chats.contains { listed.contains($0.id) }
      guard cardHidden else { continue }
      if card.isFocused {
        hiddenProjects.insert(SyncService.activityProjectKey(machineKey: syncService.focusedMachineKey, projectId: card.id))
      }
      for location in merge.projectLocations[card.id] ?? [] {
        hiddenProjects.insert(SyncService.activityProjectKey(machineKey: location.machineKey, projectId: location.project.id))
      }
    }
    syncService.setActivityHidden(chatIds: hiddenChats, projectKeys: hiddenProjects)
  }

  private func loadHubLayoutForConnection(_ connectionKey: String?) {
    guard let connectionKey else {
      layoutConnectionKey = nil
      return
    }
    guard layoutConnectionKey != connectionKey else { return }
    layoutConnectionKey = connectionKey
    // Restore the last-known order, then place any project we've never seen.
    projectOrder = HubLayoutStore.load(connectionKey).order
    legacyOrderPending = false
    if projectOrder.isEmpty, HubLayoutStore.isAccountKey(connectionKey),
       let machineKey = hubCollapseDefaultsConnectionKey {
      // The first account-wide order starts from this machine's saved one.
      projectOrder = HubLayoutStore.load(machineKey).order
      legacyOrderPending = !projectOrder.isEmpty
    }
    placeNewProjects(hubProjectPresentations)
  }

  private func placeNewProjects(_ presentations: [HubProjectPresentation]) {
    guard layoutConnectionKey != nil else { return }
    // Append newly seen projects (`hubNewOrderIds`). While the order still
    // names one machine's ids, wait for the mapping.
    guard !legacyOrderPending else { return }
    let newProjectIds = hubNewOrderIds(
      order: projectOrder,
      cards: presentations.map { (key: hubOrderKey($0.project.id), name: $0.project.displayName) }
    )
    guard !newProjectIds.isEmpty else { return }
    projectOrder.append(contentsOf: newProjectIds)
    persistHubLayout()
  }

  private func persistHubLayout() {
    guard let connectionKey = layoutConnectionKey else { return }
    HubLayoutStore.save(HubLayoutState(order: projectOrder), for: connectionKey)
  }
}
