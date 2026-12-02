import SwiftUI
import UIKit
import AVKit

/// Mirrors desktop `shared/webClientUrl.ts`: the web client serves the same
/// https deeplinks `ade-app.dev/open` does, from its own origin. Kept as a
/// string swap on an existing link rather than a second URL builder so the two
/// forms cannot drift.
private let workWebClientHost = "app.ade-app.dev"

func workWebClientURL(for link: String) -> URL? {
  guard var components = URLComponents(string: link) else { return nil }
  components.scheme = "https"
  components.host = workWebClientHost
  components.port = nil
  return components.url
}

private struct WorkPersistedProjectionLoad {
  let sessions: [TerminalSessionSummary]
  let lanes: [LaneSummary]
  let pullRequests: [PullRequestListItem]
  let archivedLanes: [LaneSummary]
}

extension WorkRootListScreen {
  @MainActor
  func scheduleSessionPresentationRebuild() {
    sessionPresentationRebuildTask?.cancel()
    sessionPresentationRebuildGeneration += 1
    let generation = sessionPresentationRebuildGeneration
    let activeProjectId = syncService.activeProjectId
    let localProjectionIsCurrent = activeProjectId != nil
      && loadedProjectionProjectId == activeProjectId
    let localSessions = localProjectionIsCurrent ? sessions : []
    let localLanes = localProjectionIsCurrent ? lanes : []
    var chatSummariesSnapshot = localProjectionIsCurrent ? chatSummaries : [:]
    let knownChatSummaries = syncService.chatSummaryCache.merging(chatSummariesSnapshot) { _, current in current }
    var identitySessionIds = Set<String>(knownChatSummaries.compactMap { sessionId, summary in
      guard let identityKey = summary.identityKey?.trimmingCharacters(in: .whitespacesAndNewlines),
            !identityKey.isEmpty else { return nil }
      return sessionId
    })
    var identityDescendantAdded = true
    while identityDescendantAdded {
      identityDescendantAdded = false
      for session in localSessions {
        guard let parentId = session.chatSessionId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !parentId.isEmpty,
              identitySessionIds.contains(parentId) else { continue }
        if identitySessionIds.insert(session.id).inserted {
          identityDescendantAdded = true
        }
      }
    }
    // The all-project roster usually learns about a newly-created chat before
    // the active project's CRDT replica does. Overlay only the active roster
    // here, at the detached presentation boundary: local hydrated rows win,
    // while missing roster rows make Work live immediately without adding a
    // second database or per-lane network fan-out.
    let activeRoster = syncService.activeProject.flatMap { syncService.rosterProject(for: $0) }
    let activeRosterProjection = overlayActiveProjectRoster(
      localSessions: localSessions,
      localLanes: localLanes,
      roster: activeRoster,
      identitySessionIds: identitySessionIds
    )
    // The same repository's chats on the other paired machines (the desktop
    // Work board's union). Their row actions route to their own machine.
    // The focused machine off past its reconnect window (or disconnected):
    // its chats, sessions and lanes are not listed until it is back.
    let focusedListed = inputs.primaryListsWork
    // The account view (no computer's copy open) has no local projection; its
    // rows are all other computers' (ADE Cloud lanes asleep or awake), taken
    // while `inputs` still names the open project (a rebuild that resumes
    // after a switch must not list the old project's rows).
    let remoteRowsAreCurrent = (localProjectionIsCurrent || syncService.isAccountProjectScope)
      && inputs.remoteMachineReposProjectId == syncService.activeProject?.id
    let remoteMerge = workMergeRemoteMachineRows(
      sessions: focusedListed ? activeRosterProjection.sessions : [],
      lanes: focusedListed ? activeRosterProjection.lanes : [],
      remote: remoteRowsAreCurrent ? inputs.remoteMachineRepos : [],
      focused: activeRoster
    )
    syncService.setWorkListRemoteChats(remoteMerge.remoteChats)
    // A chat started here on another computer: once that computer's roster
    // lists it, its roster row is the live one. The row and summary kept from
    // its start go, because nothing refreshes them (summaries are read from
    // the focused computer's lanes): the row kept the first title, such as
    // "Claude Chat", for minutes after the chat was named.
    let startedElsewhere = optimisticSessions.keys.filter { remoteMerge.remoteChats[$0] != nil }
    if !startedElsewhere.isEmpty {
      for sessionId in startedElsewhere {
        optimisticSessions[sessionId] = nil
        chatSummaries[sessionId] = nil
        chatSummariesSnapshot[sessionId] = nil
      }
    }
    let rosterProjection = (sessions: remoteMerge.sessions, lanes: remoteMerge.lanes)
    // Chats launched into a lane that is still being set up: a row under the
    // launch's lane until the real session row lands, then only the status line.
    let launchProjection = workOverlayChatLaunches(
      sessions: rosterProjection.sessions,
      lanes: rosterProjection.lanes,
      launches: localProjectionIsCurrent && focusedListed ? syncService.activeProjectChatLaunches() : []
    )
    // Side chats live inside their main chat: never a row, and the main
    // chat's row wears the side-chat mark while it has one.
    let sideChatSessions = workApplySideChats(
      sessions: launchProjection.sessions,
      chatSummaries: knownChatSummaries,
      rosterPointers: workRosterSideChatPointers(activeRoster),
      overrides: syncService.sideChatPointerOverrides,
      knownSideChatIds: syncService.knownSideChatSessionIds
    )
    let deletingLaneIds = syncService.pendingLaneDeletionIds
    // Rows whose lane no computer has: filed under an archived lane by name,
    // or left out once the focused computer's live roster says the lane is
    // gone (see `workFileSessionsWithoutLane`).
    let laneFiling = workFileSessionsWithoutLane(
      sessions: sideChatSessions,
      lanes: launchProjection.lanes,
      rosterLanes: activeRoster?.lanes.map { $0.asLaneSummary() } ?? [],
      archivedLanes: localProjectionIsCurrent ? archivedLanes : [],
      deletingLaneIds: deletingLaneIds,
      // Live: a roster this connection received, not the copy saved at launch
      // or kept from before a reconnect.
      focusedRosterLive: localProjectionIsCurrent && focusedListed && activeRoster != nil
        && syncService.connectionState == .connected && syncService.rosterLiveOnConnection
    )
    let sessionsSnapshot = laneFiling.sessions
    let lanesSnapshot = laneFiling.lanes.filter { !deletingLaneIds.contains($0.id) }
    let archivedLanesSnapshot = laneFiling.archivedLanes
    let pullRequestsSnapshot = localProjectionIsCurrent ? pullRequests : []
    let githubPrsSnapshot = localProjectionIsCurrent ? syncService.laneGithubPrItems : []
    // Fold offline "Pending sync" chat-creation rows into the optimistic set so
    // they render through the same machinery; committed rows win on id collision.
    let optimisticSessionsSnapshot = localProjectionIsCurrent && focusedListed
      ? optimisticSessions.merging(pendingChatCreationOptimisticSessions) { current, _ in current }
      : [:]
    let archivedSessionIdsSnapshot = resolvedWorkArchivedSessionIds(
      localStorage: archivedSessionIdsStorage,
      chatSummaries: chatSummariesSnapshot,
      sessions: sessionsSnapshot + Array(optimisticSessionsSnapshot.values)
    )
    let selectedStatusSnapshot = selectedStatus
    let selectedLaneIdSnapshot = selectedLaneId
    let machineFilterSnapshot = workExpandMachineFilter(
      workParseMachineFilter(machineFilterStorage),
      options: inputs.machineFilterOptions
    )
    let searchTextSnapshot = searchText
    let outputSearchBySessionId = workSessionOutputSearchIndexBySessionId(
      buffers: searchTextSnapshot.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? [:] : syncService.terminalBuffers
    )
    // `.byLane` is the real default (`WorkProjectViewState.organization`); an
    // unparseable value must land on the same one the filter chip shows, or the
    // rendered groups and the chip disagree until the next write.
    let organization = WorkSessionOrganization(rawValue: sessionOrganizationRaw) ?? .byLane
    // A pin is an explicit "keep this where I can see it": it lifts the lane to
    // the top tier and keeps its header, singleton or not. Same store the Lanes
    // tab writes, so one pin means one thing across both surfaces.
    let pinnedLaneIdsSnapshot = workPinnedLaneIds
    let foldBusyLanesSnapshot = foldBusyLanes
    let seenAtSnapshot = WorkSeenStore.load()
    let laneReturnStateSnapshot = bookkeeping.laneReturnState

    sessionPresentationRebuildTask = Task.detached(priority: .utility) {
      try? await Task.sleep(for: .milliseconds(40))
      guard !Task.isCancelled else { return }
      let nextPresentation = buildWorkRootSessionPresentation(
        sessions: sessionsSnapshot,
        optimisticSessions: optimisticSessionsSnapshot,
        chatSummaries: chatSummariesSnapshot,
        archivedSessionIds: archivedSessionIdsSnapshot,
        selectedStatus: selectedStatusSnapshot,
        selectedLaneId: selectedLaneIdSnapshot,
        machineFilter: machineFilterSnapshot,
        searchText: searchTextSnapshot,
        outputSearchBySessionId: outputSearchBySessionId,
        organization: organization,
        orderedLanes: lanesSnapshot,
        archivedLanes: archivedLanesSnapshot,
        pullRequests: pullRequestsSnapshot,
        githubPrs: githubPrsSnapshot,
        deletingLaneIds: deletingLaneIds,
        pinnedLaneIds: pinnedLaneIdsSnapshot,
        foldBusyLanes: foldBusyLanesSnapshot,
        seenAtBySessionId: seenAtSnapshot,
        laneReturnState: laneReturnStateSnapshot
      )
      await MainActor.run {
        guard generation == sessionPresentationRebuildGeneration, !Task.isCancelled else { return }
        bookkeeping.laneReturnState = nextPresentation.laneReturnState
        if sessionPresentation != nextPresentation {
          sessionPresentation = nextPresentation
        }
        pruneSelection(toVisible: nextPresentation.mergedSessions)
        prefetchChatThreads(for: nextPresentation.displaySessions)
        pruneStaleQuietOpenMarkers(sessions: nextPresentation.mergedSessions)
        sessionPresentationRebuildTask = nil
        // Re-arm unconditionally, even when the presentation was unchanged: the
        // deadline this rebuild just crossed is gone, and the next one has to be
        // scheduled off the rows that are actually on screen.
        armSnoozeRegroupRefresh(
          sessions: nextPresentation.mergedSessions,
          chatSummaries: chatSummariesSnapshot
        )
      }
    }
  }

  /// Drops selected rows that are no longer in the list. Runs where the
  /// presentation is replaced, instead of an `.onChange` over every session id
  /// that the body had to map and compare on each evaluation.
  @MainActor
  func pruneSelection(toVisible sessions: [TerminalSessionSummary]) {
    guard !selectedSessionIds.isEmpty else { return }
    let pruned = selectedSessionIds.intersection(sessions.map(\.id))
    guard pruned.count != selectedSessionIds.count else { return }
    selectedSessionIds = pruned
    if pruned.isEmpty && isSelecting {
      withAnimation(.snappy) { isSelecting = false }
    }
  }

  /// Work list prefetch (thread engine I6): warm the engines for the chats the
  /// list shows first and every chat with a live turn, at utility priority, so a
  /// tap paints from a folded frame. Fires only when that set changes.
  @MainActor
  func prefetchChatThreads(for displaySessions: [TerminalSessionSummary]) {
    let ids = workChatPrefetchSessionIds(displaySessions)
    guard ids != bookkeeping.lastPrefetchSessionIds else { return }
    bookkeeping.lastPrefetchSessionIds = ids
    guard !ids.isEmpty else { return }
    syncService.warmChatThreads(sessionIds: ids)
  }

  /// Snooze expiry is DERIVED from the clock (`isSessionSnoozed`) — there is no
  /// scheduler and no persisted wake event, on any surface. But this screen
  /// CACHES the grouped output in `sessionPresentation`, so a lapsed deadline
  /// would otherwise leave the row parked in the Snoozed tail until some
  /// unrelated change forced a rebuild. Mirrors the desktop `useWorkSessions`
  /// fix: exactly one pending wait, armed only while something is snoozed,
  /// fired at the NEAREST deadline, clamped so the ~100-year "Until I'm asked"
  /// preset can't be scheduled literally. Not a fixed-interval poll.
  @MainActor
  func armSnoozeRegroupRefresh(
    sessions: [TerminalSessionSummary],
    chatSummaries: [String: AgentChatSessionSummary]
  ) {
    snoozeRegroupTask?.cancel()
    snoozeRegroupTask = nil
    guard let delay = workSnoozeRegroupDelay(sessions: sessions, chatSummaries: chatSummaries) else { return }
    snoozeRegroupTask = Task { @MainActor in
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled else { return }
      snoozeRegroupTask = nil
      // Feeds `sessionPresentationTaskKey`, which re-runs the rebuild against a
      // fresh `Date()` and re-arms the next wait from there.
      snoozeEpoch &+= 1
    }
  }

  @MainActor
  func cancelSnoozeRegroupRefresh() {
    snoozeRegroupTask?.cancel()
    snoozeRegroupTask = nil
  }

  @MainActor
  /// `keepOpenPage`: the project id changed under the same account project,
  /// so the open chat or launch page stays; the list data still reloads.
  func resetWorkProjectionForProjectChange(_ projectId: String?, keepOpenPage: Bool = false) {
    guard loadedProjectionProjectId != projectId
      || !sessions.isEmpty
      || !lanes.isEmpty
      || !chatSummaries.isEmpty
      || !pullRequests.isEmpty
    else { return }
    sessionPresentationRebuildTask?.cancel()
    sessionPresentationRebuildTask = nil
    sessionPresentationRebuildGeneration += 1
    cancelSnoozeRegroupRefresh()
    loadedProjectionProjectId = nil
    sessions = []
    lanes = []
    archivedLanes = []
    chatSummaries = [:]
    pullRequests = []
    optimisticSessions = [:]
    sessionPresentation = .empty
    selectedSessionIds = []
    isSelecting = false
    if !keepOpenPage {
      selectedSessionTransitionId = nil
      path = NavigationPath()
      cloudLaunchPageOpen = false
    }
    lastWorkProjectionReloadRevision = nil
    lastWorkLocalProjectionReload = .distantPast
    lastCoalescedChatSummaryRefresh = .distantPast
    bookkeeping.summaryLaneSignatures = [:]
    bookkeeping.lastFullChatSummarySweep = .distantPast
  }

  @MainActor
  func hydrateSearchOutputBuffersIfNeeded() async {
    guard isLive, isWorkRootActive else { return }
    guard !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    // Another machine's terminal rows are left out: the focused machine
    // cannot serve their output.
    let candidates = mergedSessions
      .filter { session in
        !workIsRemoteMachineTerminalRow(session)
          && syncService.terminalBuffers[session.id] == nil
          && normalizedWorkChatSessionStatus(session: session, summary: chatSummaries[session.id]) != "ended"
      }
      .prefix(8)
    guard !candidates.isEmpty else { return }

    for session in candidates {
      guard isLive, !Task.isCancelled else { return }
      try? await syncService.subscribeTerminal(sessionId: session.id)
    }
    scheduleSessionPresentationRebuild()
  }

  @MainActor
  func refreshFromPullGesture() async {
    // A computer made since the last look (from the web, another phone or a
    // New computer) lists its chats once the account's machines and ADE Cloud
    // computers are read again.
    async let cloud = syncService.readCloudForPull()
    await reload(refreshRemote: true)
    let cloudRead = await cloud
    if cloudReadFailed == cloudRead { cloudReadFailed = !cloudRead }
    if errorMessage == nil {
      withAnimation(ADEMotion.emphasis(reduceMotion: reduceMotion)) {
        refreshFeedbackToken += 1
      }
    }
  }

  #if DEBUG
  /// `-adePreviewScreen work-list`: installs the fixture rows in place of the
  /// replicated database, which is empty on a simulator with no machine. Returns
  /// true when a fixture is active so the caller skips its database read.
  @MainActor
  func installPreviewFixtureIfActive() -> Bool {
    guard let fixture = WorkRootPreviewFixture.active else { return false }
    loadedProjectionProjectId = syncService.activeProjectId
    if sessions != fixture.sessions { sessions = fixture.sessions }
    if lanes != fixture.lanes { lanes = fixture.lanes }
    if pullRequests != fixture.pullRequests { pullRequests = fixture.pullRequests }
    if chatSummaries != fixture.chatSummaries { chatSummaries = fixture.chatSummaries }
    if let sessionId = fixture.pushChatSessionId, let delay = fixture.pushChatAfter {
      fixture.pushChatSessionId = nil
      Task { @MainActor in
        try? await Task.sleep(for: .seconds(delay))
        path.append(WorkSessionRoute(sessionId: sessionId))
      }
    }
    return true
  }
  #endif

  @MainActor
  func reload(refreshRemote: Bool = false) async {
    #if DEBUG
    if installPreviewFixtureIfActive() { return }
    #endif
    guard let requestedProjectId = syncService.activeProjectId else {
      resetWorkProjectionForProjectChange(nil)
      return
    }
    do {
      if refreshRemote {
        try? await syncService.refreshWorkSessions()
        guard requestedProjectId == syncService.activeProjectId else { return }
      }
      guard var projection = try await loadPersistedWorkProjection(for: requestedProjectId) else { return }
      if refreshRemote, projection.lanes.filter({ $0.archivedAt == nil }).isEmpty {
        try? await syncService.refreshLaneSnapshots()
        guard requestedProjectId == syncService.activeProjectId else { return }
        guard let refreshed = try await loadPersistedWorkProjection(for: requestedProjectId) else { return }
        projection = refreshed
      }
      guard installPersistedWorkProjection(projection, for: requestedProjectId) else { return }
      // Layer in GitHub PRs opened outside ADE (matched by branch). Best-effort,
      // non-blocking, internally throttled; pull-to-refresh forces a fresh fetch.
      Task { await syncService.refreshLaneGithubPrItems(force: refreshRemote) }
      if isLive {
        lastCoalescedChatSummaryRefresh = Date()
        bookkeeping.lastFullChatSummarySweep = Date()
        bookkeeping.summaryLaneSignatures = workLaneSessionSignatures(projection.sessions)
        await refreshChatSummaries(for: projection.lanes, projectId: requestedProjectId)
      }
      if errorMessage != nil {
        errorMessage = nil
      }
    } catch {
      guard requestedProjectId == syncService.activeProjectId else { return }
      let message = error.localizedDescription
      if errorMessage != message {
        errorMessage = message
      }
    }
  }

  @MainActor
  private func loadPersistedWorkProjection(
    for projectId: String
  ) async throws -> WorkPersistedProjectionLoad? {
    // Read off the main actor (see `fetchWorkListProjection`); the result
    // lands in one install below.
    let rows = await syncService.fetchWorkListProjection()
    guard projectId == syncService.activeProjectId else { return nil }
    return WorkPersistedProjectionLoad(
      sessions: rows.sessions,
      lanes: rows.lanes,
      pullRequests: rows.pullRequests,
      archivedLanes: rows.archivedLanes
    )
  }

  @MainActor
  private func installPersistedWorkProjection(
    _ projection: WorkPersistedProjectionLoad,
    for projectId: String
  ) -> Bool {
    guard projectId == syncService.activeProjectId else { return false }
    if loadedProjectionProjectId != projectId {
      chatSummaries = [:]
      optimisticSessions = [:]
    }
    loadedProjectionProjectId = projectId
    if sessions != projection.sessions {
      sessions = projection.sessions
    }
    let activeLanes = projection.lanes.filter { $0.archivedAt == nil }
    if lanes != activeLanes {
      lanes = activeLanes
    }
    if pullRequests != projection.pullRequests {
      pullRequests = projection.pullRequests
    }
    if archivedLanes != projection.archivedLanes {
      archivedLanes = projection.archivedLanes
    }
    var nextOptimisticSessions = optimisticSessions
    for session in projection.sessions where nextOptimisticSessions[session.id] != nil {
      nextOptimisticSessions[session.id] = nil
    }
    if optimisticSessions != nextOptimisticSessions {
      optimisticSessions = nextOptimisticSessions
    }
    return true
  }

  /// Applies replicated SQLite rows to the Work list without fanning out per-lane host `listChatSessions` on every CRDT tick.
  @MainActor
  func reloadFromPersistedProjection() async {
    #if DEBUG
    if installPreviewFixtureIfActive() { return }
    #endif
    guard let requestedProjectId = syncService.activeProjectId else {
      resetWorkProjectionForProjectChange(nil)
      return
    }
    do {
      guard let projection = try await loadPersistedWorkProjection(for: requestedProjectId) else { return }
      // Main-thread time only: the reads above no longer run here, and the
      // chat-summary refresh below awaits the network.
      let installStart = CACurrentMediaTime()
      let installed = installPersistedWorkProjection(projection, for: requestedProjectId)
      ScrollDiagnostics.shared.record(.workListReload, since: installStart)
      guard installed else { return }
      Task { await syncService.refreshLaneGithubPrItems() }
      if isLive {
        let now = Date()
        let minimumSummaryRefreshInterval = syncService.prefersReducedSyncLoad ? 8.0 : 2.6
        if now.timeIntervalSince(lastCoalescedChatSummaryRefresh) >= minimumSummaryRefreshInterval {
          lastCoalescedChatSummaryRefresh = now
          // A CRDT tick only needs the lanes whose chats changed. Most ticks
          // are other tables (lanes, PRs, state snapshots): asking every lane
          // for its chat list on each of them was ~1 request every 4 s idle.
          let fullSweep = now.timeIntervalSince(bookkeeping.lastFullChatSummarySweep) >= workChatSummaryFullSweepInterval
          let signatures = workLaneSessionSignatures(projection.sessions)
          let changed = workLanesNeedingSummaryRefresh(
            signatures: signatures,
            previous: bookkeeping.summaryLaneSignatures,
            sessions: projection.sessions,
            summaries: chatSummaries
          )
          if fullSweep || !changed.isEmpty {
            if fullSweep { bookkeeping.lastFullChatSummarySweep = now }
            bookkeeping.summaryLaneSignatures = signatures
            ScrollDiagnostics.shared.event("work.summaryRefresh", [
              "lanes": fullSweep ? projection.lanes.count : changed.count,
              "full": fullSweep,
            ])
            await refreshChatSummaries(
              for: fullSweep ? projection.lanes : projection.lanes.filter { changed.contains($0.id) },
              projectId: requestedProjectId
            )
          }
        }
      }
      if errorMessage != nil {
        errorMessage = nil
      }
    } catch {
      guard requestedProjectId == syncService.activeProjectId else { return }
      let message = error.localizedDescription
      if errorMessage != message {
        errorMessage = message
      }
    }
  }

  @MainActor
  func refreshChatSummaries(for lanes: [LaneSummary], projectId: String) async {
    let lanesToRefresh: [LaneSummary] = {
      let activeLanes = lanes.filter { $0.archivedAt == nil }
      guard syncService.prefersReducedSyncLoad else { return activeLanes }
      let relevantLaneIds = Set((sessions + Array(optimisticSessions.values)).map(\.laneId))
      let candidates = activeLanes.filter { relevantLaneIds.contains($0.id) }
      // prefix(6) without prioritization can drop the lane the user is
      // looking at OR a lane currently awaiting input. Order so the selected
      // lane is first, then lanes with awaiting-input / live sessions, then
      // the remainder, before truncating.
      let allSessions = sessions + Array(optimisticSessions.values)
      let priorityLaneIds: Set<String> = Set(allSessions.compactMap { session in
        let status = normalizedWorkChatSessionStatus(session: session, summary: chatSummaries[session.id])
        return (status == "awaiting-input" || status == "active") ? session.laneId : nil
      })
      let selected = selectedLaneId
      let prioritized = candidates.sorted { lhs, rhs in
        let lhsRank = laneRefreshPriorityRank(laneId: lhs.id, selectedLaneId: selected, priorityLaneIds: priorityLaneIds)
        let rhsRank = laneRefreshPriorityRank(laneId: rhs.id, selectedLaneId: selected, priorityLaneIds: priorityLaneIds)
        return lhsRank < rhsRank
      }
      return Array(prioritized.prefix(6))
    }()
    var updated: [String: AgentChatSessionSummary] = [:]
    await withTaskGroup(of: [(String, AgentChatSessionSummary)].self) { group in
      for lane in lanesToRefresh {
        group.addTask {
          do {
            let summaries = try await syncService.listChatSessions(laneId: lane.id)
            return summaries.map { ($0.sessionId, $0) }
          } catch {
            return []
          }
        }
      }
      for await pairs in group {
        for (sessionId, summary) in pairs {
          updated[sessionId] = summary
        }
      }
    }
    guard projectId == syncService.activeProjectId,
          loadedProjectionProjectId == projectId
    else { return }

    // Keep the currently-open session(s) in the relevant set even when this
    // partial refresh (prefix(6) lanes, or a lane whose listChatSessions threw)
    // didn't return them. `subscribedChatSessionIds` reflects the open
    // WorkSessionDestinationView(s); without this the open chat's summary is
    // filtered out of `nextSummaries`, which reseeds a nil `initialChatSummary`
    // on the next navigation rebuild and blanks the composer controls.
    let relevantSessionIds = Set((sessions + Array(optimisticSessions.values)).map(\.id))
      .union(updated.keys)
      .union(syncService.subscribedChatSessionIds)
    var nextSummaries = chatSummaries.filter { relevantSessionIds.contains($0.key) }
    for (sessionId, summary) in updated {
      nextSummaries[sessionId] = summary
    }
    if chatSummaries != nextSummaries {
      chatSummaries = nextSummaries
    }
    syncService.cacheChatSummaries(nextSummaries)
  }

  func toggleArchive(_ session: TerminalSessionSummary) {
    Task {
      do {
        if isChatSession(session) {
          if archivedSessionIds.contains(session.id) {
            try await syncService.unarchiveChatSession(sessionId: session.id)
            applyArchivedSessionOverride(sessionIds: [session.id], archived: false)
          } else {
            try await syncService.archiveChatSession(sessionId: session.id)
            applyArchivedSessionOverride(sessionIds: [session.id], archived: true)
          }
          await reload(refreshRemote: true)
          return
        }
        var archived = archivedSessionIds
        if archived.contains(session.id) {
          archived.remove(session.id)
        } else {
          archived.insert(session.id)
        }
        archivedSessionIdsStorage = archived.sorted().joined(separator: "\n")
      } catch {
        ADEHaptics.error()
        errorMessage = error.localizedDescription
      }
    }
  }

  func togglePin(_ session: TerminalSessionSummary) {
    Task {
      do {
        try await syncService.setSessionPinned(sessionId: session.id, pinned: !session.pinned)
        await reload()
      } catch {
        ADEHaptics.error()
        errorMessage = error.localizedDescription
      }
    }
  }

  // MARK: - Session lifecycle (ADE-125)
  //
  // Every one of these is a host command: the phone is a controller and never
  // runs agents, so it never owns a lifecycle column. `SyncService` shows the
  // change immediately — a local pending overlay for the host-authoritative
  // settle columns, an optimistic write for the snooze overlay — drops or rolls
  // that back if the host rejects, and `reload()` reconciles against the
  // replicated truth.

  private func runSessionLifecycle(_ work: @escaping () async throws -> Void) {
    Task {
      do {
        try await work()
        await reload()
      } catch {
        ADEHaptics.error()
        let message = error.localizedDescription
        // Reconcile against replicated truth first — `SyncService` has already
        // dropped the pending settle overlay / rolled the optimistic snooze
        // column back — and only then surface the
        // failure. This must NOT go through `errorMessage`: every successful
        // projection load clears that (`reload()` here, and
        // `reloadFromPersistedProjection()` on the very next CRDT tick, which
        // the rollback write itself schedules), so a host rejection would
        // leave nothing but a haptic. `actionErrorMessage` is the surface
        // bulk actions already use for exactly this.
        await reload()
        actionErrorMessage = message
      }
    }
  }

  func settleSession(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      try await syncService.settleSession(sessionId: session.id)
    }
  }

  /// Desktop's "Dismiss & settle": clears the row's pending prompt as part of
  /// settling it. Only ever called for a row the menu resolved as needs-you —
  /// the host rejects the dismiss flag on a row with nothing pending, so it is
  /// a distinct action rather than a flag the caller may guess at.
  func dismissAndSettleSession(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      try await syncService.settleSession(sessionId: session.id, dismissPendingInput: true)
    }
  }

  func unsettleSession(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      try await syncService.unsettleSession(sessionId: session.id)
    }
  }

  /// The explicit keep-active pin. Suppresses settle — derived (a clean exit)
  /// and declared alike — so a finished PTY keeps a real lifecycle action
  /// instead of being stuck in the quiet tier forever.
  func keepSessionActive(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      try await syncService.setSessionSettleOverride(sessionId: session.id, override: .active)
    }
  }

  func snoozeSession(_ session: TerminalSessionSummary, duration: WorkSnoozeDuration) {
    guard let deadline = duration.deadline() else { return }
    runSessionLifecycle { [syncService] in
      try await syncService.snoozeSession(sessionId: session.id, until: deadline)
    }
  }

  func wakeSession(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      try await syncService.wakeSession(sessionId: session.id, reason: .manual)
    }
  }

  func demoteSessionToPeer(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      _ = try await syncService.updateChatSession(sessionId: session.id, spawnKind: "peer")
    }
  }

  func promoteSessionToSubagent(_ session: TerminalSessionSummary) {
    runSessionLifecycle { [syncService] in
      _ = try await syncService.updateChatSession(sessionId: session.id, spawnKind: "subagent")
    }
  }

  /// The woke marker exists to explain why a snoozed row came back. Visiting
  /// the row is the explanation being read, so drop it then — quietly, since a
  /// failure here must never block navigation.
  func clearWokeMarkerOnVisit(_ session: TerminalSessionSummary) {
    // Only a PERSISTED marker needs clearing. A purely derived one (the snooze
    // simply lapsed, so the host never wrote a marker) has nothing to clear.
    let wokeAt = session.wokeAt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !wokeAt.isEmpty else { return }
    Task { [syncService] in
      try? await syncService.clearSessionWokeMarker(sessionId: session.id)
    }
  }

  func beginRename(_ session: TerminalSessionSummary) {
    renameTarget = session
    renameText = session.title
  }

  @MainActor
  func submitRename(target capturedTarget: TerminalSessionSummary? = nil, title capturedTitle: String? = nil) async {
    guard let renameTarget = capturedTarget ?? renameTarget else { return }
    let trimmedTitle = (capturedTitle ?? renameText).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedTitle.isEmpty else {
      ADEHaptics.error()
      errorMessage = "Session title cannot be empty."
      return
    }
    if CursorCloudNaming.ownsName(
      chatSummaries[renameTarget.id]?.cursorCloudAgentId ?? renameTarget.cursorCloudAgentId
    ) {
      ADEHaptics.error()
      errorMessage = CursorCloudNaming.renameBlockedMessage
      return
    }
    do {
      try await syncService.updateSessionMeta(
        sessionId: renameTarget.id,
        title: trimmedTitle,
        manuallyNamed: true
      )
      _ = try? await syncService.updateChatSession(
        sessionId: renameTarget.id,
        title: trimmedTitle,
        manuallyNamed: true
      )
      if var summary = chatSummaries[renameTarget.id] {
        summary.title = trimmedTitle
        chatSummaries[renameTarget.id] = summary
        syncService.cacheChatSummary(summary)
      }
      if var session = optimisticSessions[renameTarget.id] {
        session.title = trimmedTitle
        optimisticSessions[renameTarget.id] = session
      }
      self.renameTarget = nil
      renameText = ""
      await reload()
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  func copySessionId(_ session: TerminalSessionSummary) {
    UIPasteboard.general.string = session.id
  }

  func copySessionDeepLink(_ session: TerminalSessionSummary) {
    let laneId = resolvedWorkNavigationLaneId(for: session, lanes: lanes)
    let lane = lanes.first(where: { $0.id == laneId })
    let pullRequest = pullRequests.first(where: { $0.laneId == laneId })
    let target = syncService.laneDeeplinkTarget(laneId: laneId)
    UIPasteboard.general.string = workSessionDeepLink(
      sessionId: session.id,
      laneId: target.laneId,
      envelope: LaneDeeplinkHelpers.envelope(lane: lane, pullRequest: pullRequest),
      ownership: target.ownership
    )
  }

  func goToLane(_ session: TerminalSessionSummary) {
    let laneId = resolvedWorkNavigationLaneId(for: session, lanes: lanes)
    Task { @MainActor in
      // Context-menu actions fire before iOS fully dismisses the menu. Publish
      // the cross-tab request after that dismissal so Lanes can present detail.
      try? await Task.sleep(for: .milliseconds(450))
      syncService.requestedLaneNavigation = LaneNavigationRequest(laneId: laneId)
    }
  }

  func openPullRequest(_ session: TerminalSessionSummary, tag: LanePrTag) {
    let laneId = resolvedWorkNavigationLaneId(for: session, lanes: lanes)
    Task { @MainActor in
      // Same menu-dismissal wait as goToLane so the cross-tab request isn't
      // published while the context menu is still animating away.
      try? await Task.sleep(for: .milliseconds(450))
      if let prId = tag.prId, !prId.isEmpty {
        syncService.requestedPrNavigation = PrNavigationRequest(
          prId: prId,
          prNumber: tag.githubPrNumber,
          laneId: laneId.isEmpty ? nil : laneId
        )
      } else {
        syncService.requestedPrNavigation = PrNavigationRequest(prNumber: tag.githubPrNumber)
      }
    }
  }

  /// Header-tag variant of `openPullRequest` — navigates straight to a lane
  /// section's primary PR in the PRs tab (no owning session row). Reuses the
  /// same `requestedPrNavigation` cross-tab handoff.
  func openLanePullRequest(tag: LanePrTag, laneId: String?) {
    let trimmedLaneId = laneId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    Task { @MainActor in
      if let prId = tag.prId, !prId.isEmpty {
        syncService.requestedPrNavigation = PrNavigationRequest(
          prId: prId,
          prNumber: tag.githubPrNumber,
          laneId: trimmedLaneId.isEmpty ? nil : trimmedLaneId
        )
      } else {
        syncService.requestedPrNavigation = PrNavigationRequest(prNumber: tag.githubPrNumber)
      }
    }
  }

  func openSession(_ session: TerminalSessionSummary) {
    // A chat replaces a pushed launch page: the list pauses again under it.
    cloudLaunchPageOpen = false
    // A pending-sync row has no synced session to open yet.
    guard !workIsPendingChatCreationSession(session) else { return }
    // The saved copy of an ADE Cloud CLI or shell: read-only, never a terminal.
    if let copy = CloudAtRestStore.shared.session(rowId: session.id) {
      cloudSessionCopyRow = copy
      return
    }
    guard !navigationMutationPending else { return }
    // Wide display: the chat opens in the column beside the list instead of
    // over it. Selecting twice is harmless — the route id only changes when it
    // is a different chat. Another machine's terminal row is decided there.
    if duoLayout.isWide {
      duoSelectSession(session)
      return
    }
    // Another machine's CLI or shell row streams over that machine's light
    // link when it can. Otherwise that machine is focused first.
    if workIsRemoteMachineTerminalRow(session) {
      if let remote = remoteTerminalContextOrOpen(session: session, sessionId: session.id, laneId: session.laneId) {
        navigationMutationPending = true
        selectedSessionTransitionId = session.id
        Task { @MainActor in
          await Task.yield()
          // Not restored at launch: the restore path opens focused-machine sessions.
          path.append(WorkSessionRoute(sessionId: session.id, remoteTerminal: remote))
          navigationMutationPending = false
        }
      }
      return
    }
    navigationMutationPending = true
    clearWokeMarkerOnVisit(session)
    ChatOpenCloseTiming.openTapped(sessionId: session.id)
    selectedSessionTransitionId = session.id
    // A row from another machine opens through that machine; it is not
    // restored at launch (the restore path opens focused-machine chats).
    let remoteChat: WorkChatCrossProjectContext? = isWorkRemoteLaneId(session.laneId)
      ? syncService.remoteMachineChat(sessionId: session.id).map { remote in
        WorkChatCrossProjectContext(
          projectId: remote.projectId,
          projectRootPath: remote.rootPath.isEmpty ? nil : remote.rootPath,
          displayName: "",
          machineKey: remote.machineKey
        )
      }
      : nil
    Task { @MainActor in
      await Task.yield()
      path.append(WorkSessionRoute(sessionId: session.id, remoteChat: remoteChat))
      if remoteChat == nil {
        syncService.persistOpenWorkSessionRoute(sessionId: session.id)
      }
      navigationMutationPending = false
    }
  }

  @MainActor
  func handleRequestedWorkSessionNavigation() async {
    guard let request = syncService.requestedWorkSessionNavigation else { return }
    // Same recovery ContentView does: an EXTERNAL link with no machine key
    // still has a session id, and the session id knows which machine owns it.
    // The request decides whether its session id may be used that way — this
    // handler also runs for the cold-launch restore, where resolving an owner
    // would turn a plain relaunch into a machine transition.
    guard await syncService.ensureAccountMachineForNavigation(for: request),
    syncService.requestedWorkSessionNavigation?.id == request.id else { return }
    // Scoped links are machine-wide identities, not requests against whichever
    // project happens to own this mounted Work view. Leave the request intact
    // and hand it to Hub's roster resolver, including on a cold app launch
    // where ContentView's onChange may not observe the initial value.
    if syncService.navigationDestination(request) == .hub {
      syncService.showProjectHub()
      return
    }
    // A CLI or shell session on another machine (a Lanes dashboard row) opens
    // on that machine, never as a chat route: over its light link when it can,
    // else once that machine is focused (the open then asks again with the
    // session's own lane id).
    if let laneId = request.laneId, isWorkRemoteLaneId(laneId) {
      let row = mergedSessions.first(where: { $0.id == request.sessionId })
      let rosterChat = syncService.remoteMachineRosterChat(sessionId: request.sessionId)
      let isChat = row.map(isChatSession) ?? rosterChat?.isChatTool ?? true
      if !isChat {
        syncService.requestedWorkSessionNavigation = nil
        navigationMutationPending = false
        let session = row ?? rosterChat?.asTerminalSessionSummary(laneName: "")
        guard let remote = remoteTerminalContextOrOpen(
          session: session,
          sessionId: request.sessionId,
          laneId: laneId
        ) else { return }
        selectedSessionTransitionId = request.sessionId
        let route = WorkSessionRoute(sessionId: request.sessionId, remoteTerminal: remote)
        if duoLayout.isWide {
          duoComposeRoute = nil
          duoSelectedRoute = route
          path = NavigationPath()
          cloudLaunchPageOpen = false
        } else {
          var fresh = NavigationPath()
          fresh.append(route)
          path = fresh
          cloudLaunchPageOpen = false
        }
        return
      }
    }
    navigationMutationPending = false
    selectedSessionTransitionId = request.sessionId
    var fresh = NavigationPath()
    // A lane on another machine (the Lanes dashboard's chat rows) opens its
    // chat through that machine, exactly like tapping its Work row does.
    let remoteChat: WorkChatCrossProjectContext? = request.laneId.map(isWorkRemoteLaneId) == true
      ? syncService.remoteMachineChat(sessionId: request.sessionId).map { remote in
        WorkChatCrossProjectContext(
          projectId: remote.projectId,
          projectRootPath: remote.rootPath.isEmpty ? nil : remote.rootPath,
          displayName: "",
          machineKey: remote.machineKey
        )
      }
      : nil
    let route = WorkSessionRoute(sessionId: request.sessionId, remoteChat: remoteChat)
    if duoLayout.isWide {
      duoComposeRoute = nil
      duoSelectedRoute = route
    } else {
      fresh.append(route)
    }
    path = fresh
    cloudLaunchPageOpen = false
    if remoteChat == nil {
      syncService.persistOpenWorkSessionRoute(sessionId: request.sessionId)
    }
    // The chat is open: clear the request now, which also stops the outside-tap
    // watchdog. The acknowledgement below can take as long as the relay's
    // timeout, and holding the request across it let the watchdog close a chat
    // that had already opened.
    if syncService.requestedWorkSessionNavigation?.id == request.id {
      syncService.requestedWorkSessionNavigation = nil
    }
    await AccountService.shared.acknowledgeAttentionNavigation(
      request.attentionItemId
    )
  }

  /// The light-link context of another machine's CLI or shell row, or nil
  /// when that machine has to be focused first. `laneId` is the row's
  /// namespaced lane id; it names the machine.
  func remoteTerminalContext(
    for session: TerminalSessionSummary,
    laneId: String? = nil
  ) -> WorkRemoteTerminalContext? {
    guard let machineKey = workParseRemoteLaneId(laneId ?? session.laneId)?.machineKey else { return nil }
    return workRemoteTerminalContext(session: session, machineKey: machineKey, fleet: syncService.machineFleet)
  }

  /// The light-link context of a CLI session this phone just started on
  /// another machine. That machine's roster does not list the session yet, so
  /// the project is the checkout the start was sent to: the one the session's
  /// namespaced lane id names. Nil when that machine's link cannot stream
  /// terminals; the caller then uses the focus-and-open fallback.
  func startedRemoteTerminalContext(for session: TerminalSessionSummary) -> WorkRemoteTerminalContext? {
    if let listed = remoteTerminalContext(for: session) { return listed }
    guard let machineKey = workParseRemoteLaneId(session.laneId)?.machineKey,
          let repo = syncService.remoteLaneRepo(machineKey: machineKey),
          let connection = syncService.machineFleet?.connection(for: machineKey),
          connection.canStreamTerminals
    else { return nil }
    return WorkRemoteTerminalContext(
      machineKey: machineKey,
      projectId: repo.projectId,
      rootPath: repo.rootPath ?? "",
      session: session
    )
  }

  /// The light-link context of another machine's CLI or shell row. When the
  /// link cannot stream it, this starts the focus-and-open fallback instead and
  /// returns nil, so the caller returns.
  func remoteTerminalContextOrOpen(
    session: TerminalSessionSummary?,
    sessionId: String,
    laneId: String
  ) -> WorkRemoteTerminalContext? {
    if let session, let remote = remoteTerminalContext(for: session, laneId: laneId) {
      return remote
    }
    openRemoteMachineTerminal(sessionId: sessionId, laneId: laneId)
    return nil
  }

  /// Opens a CLI or shell session that lives on another machine.
  ///
  /// The fallback when that machine's light link cannot stream terminals
  /// (the link is down or its ADE is older). This focuses the
  /// session's machine, opens its checkout of the project there, and waits
  /// until that project is active with fresh work rows. Then it asks for the
  /// session through the ordinary navigation request, with the session's own
  /// lane id on that machine. Every step goes to the machine that the
  /// namespaced lane id names.
  @MainActor
  func openRemoteMachineTerminal(sessionId: String, laneId: String) {
    guard !navigationMutationPending else { return }
    guard let lane = workParseRemoteLaneId(laneId) else { return }
    let machineKey = lane.machineKey
    let entry = syncService.remoteMachineChat(sessionId: sessionId).flatMap { $0.machineKey == machineKey ? $0 : nil }
    let projectId = entry?.projectId
      ?? inputs.remoteMachineRepos.first(where: { $0.machineKey == machineKey })?.projectId
    let project = projectId.flatMap { id in
      syncService.machineFleet?.machine(for: machineKey)?.projects
        .first(where: { $0.projectId == id })?
        .asRemoteMachineProjectSummary
    }
    guard let project else {
      ADEHaptics.error()
      actionErrorMessage = "That machine is not paired with this phone any more."
      return
    }
    // Blocks a second tap for the whole wait. A switch that starts shows the
    // Hub with its own connecting state at once.
    navigationMutationPending = true
    Task { @MainActor in
      defer { navigationMutationPending = false }
      let ready = await syncService.openProjectAndWait(project, onMachine: machineKey)
      guard ready else {
        ADEHaptics.error()
        let message: String
        // The machine is focused, but its project did not open: the Hub's
        // own wording for a failed activation.
        if syncService.focusedMachineKey == machineKey,
           case .failed(let reason) = hubChatActivationOutcome(
             projectName: project.displayName,
             isActiveProject: false,
             lastError: syncService.lastError,
             timedOut: false
           ) {
          message = reason
        } else {
          let machineName = syncService.machineFleet?.machine(for: machineKey)?.name ?? "that machine"
          message = syncService.lastConnectAttemptFailure?.message
            ?? syncService.lastError
            ?? "Can’t reach \(machineName) right now."
        }
        // A switch that started shows the Hub in place of Work, so the Hub's
        // notice line carries the failure there.
        if syncService.shouldShowProjectHub {
          syncService.hubNotice = HubNotice(message: message)
        } else {
          actionErrorMessage = message
        }
        return
      }
      // The wait leaves the Hub open. Close it so the Work root opens the
      // session.
      syncService.closeProjectHub()
      syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(
        sessionId: sessionId,
        laneId: lane.laneId
      )
    }
  }

  @MainActor
  func handleRequestedWorkLaneNavigation(proxy: ScrollViewProxy) async {
    guard let request = syncService.requestedWorkLaneNavigation else { return }
    let sectionId = "lane:\(request.laneId)"

    navigationMutationPending = false
    selectedSessionTransitionId = nil
    path = NavigationPath()
    cloudLaunchPageOpen = false
    // Framing for this one navigation, not a new preference: marking it keeps
    // the reset below out of the project's persisted view state.
    if !workViewStateDeeplinkActive {
      workViewStateBeforeDeeplink = currentWorkViewState
    }
    workViewStateDeeplinkActive = true
    searchText = ""
    selectedLaneId = "all"
    selectedStatus = .all
    machineFilterStorage = ""
    sessionOrganizationRaw = WorkSessionOrganization.byLane.rawValue

    collapsedSectionIdsStorage = workSerializeCollapsedSectionIds(
      workCollapsedSectionIdsFramingLane(collapsedSectionIds, laneId: request.laneId)
    )

    if lanes.isEmpty || !lanes.contains(where: { $0.id == request.laneId }) {
      await reload(refreshRemote: isLive)
    }
    scheduleSessionPresentationRebuild()

    // Let the context menu dismiss, the tab switch complete, and the by-lane
    // presentation render before asking the List to reveal the lane header.
    try? await Task.sleep(for: .milliseconds(650))
    // `try? await Task.sleep` returns (not throws) on cancellation, so a cancelled
    // handler could still scroll and clear the request — bail out explicitly.
    guard !Task.isCancelled else { return }
    guard syncService.requestedWorkLaneNavigation?.id == request.id else { return }

    // Every row of the lane may sit on the Snoozed or Settled shelf, which
    // leaves no `lane:` section to scroll to. Open the shelves and land on the
    // first one holding the lane's rows instead.
    var scrollTarget = sectionId
    if !sessionPresentation.sessionGroups.contains(where: { $0.id == sectionId }),
       let shelf = workQuietShelfHoldingLane(sessionPresentation.sessionGroups, laneId: request.laneId)
    {
      collapsedSectionIdsStorage = workSerializeCollapsedSectionIds(
        workCollapsedSectionIdsOpeningQuietShelves(collapsedSectionIds)
      )
      scrollTarget = shelf.id
      // A short wait for the opened shelves' rows to lay out before the scroll.
      try? await Task.sleep(for: .milliseconds(100))
      guard !Task.isCancelled else { return }
      guard syncService.requestedWorkLaneNavigation?.id == request.id else { return }
    }

    withAnimation(.snappy) {
      proxy.scrollTo(scrollTarget, anchor: .top)
    }
    syncService.requestedWorkLaneNavigation = nil
  }

  func deleteChatSession(_ session: TerminalSessionSummary) {
    // Deleting a pending-sync row cancels the queued creation locally.
    if workIsPendingChatCreationSession(session) {
      syncService.cancelPendingChatCreation(id: workPendingChatCreationCommandId(session))
      return
    }
    // A chat whose lane is still being set up: deleting it deletes the launch,
    // which removes the lane (branch + worktree) and the chat on the host.
    if discardPhoneRunLaunch(session) { return }
    if let launch = syncService.chatLaunchEntry(sessionId: session.id), isChatLaunchPending(launch.snapshot) {
      Task {
        do {
          try await syncService.cancelChatLaunch(launchId: launch.launchId)
        } catch {
          ADEHaptics.error()
          errorMessage = error.localizedDescription
        }
      }
      return
    }
    Task {
      do {
        try await syncService.deleteChatSession(sessionId: session.id)
        let localIds = Set(archivedSessionIdsStorage.split(separator: "\n").map(String.init))
        let prunedLocal = localIds.subtracting([session.id])
        archivedSessionIdsStorage = prunedLocal.sorted().joined(separator: "\n")
        await reload(refreshRemote: true)
      } catch {
        ADEHaptics.error()
        errorMessage = error.localizedDescription
      }
    }
  }

  /// A start this phone runs is listed under its launch id, which no machine
  /// knows: Delete ends it as its card's Discard does (deleting nothing on
  /// the machine), and refuses while it runs, since its calls can't be
  /// taken back mid-way. False for any other row.
  private func discardPhoneRunLaunch(_ session: TerminalSessionSummary) -> Bool {
    guard let launch = syncService.chatLaunchEntry(sessionId: session.id), launch.snapshot.runByPhone else { return false }
    if !WorkPhoneLaunches.shared.discard(launchId: launch.launchId, store: syncService.chatLaunchStore) {
      ADEHaptics.error()
      actionErrorMessage = "It’s still starting."
    }
    return true
  }

  /// Delete a CLI or shell session. The host command already stops a live
  /// runtime first (`deleteTerminalSessionWithRuntimeCleanup`), so the same call
  /// serves both "Stop & delete" and "Delete session" — the label differs
  /// because the consequence does, not the transport.
  func deleteWorkSession(_ session: TerminalSessionSummary) {
    if discardPhoneRunLaunch(session) { return }
    Task {
      do {
        try await syncService.deleteWorkSession(sessionId: session.id)
        await reload(refreshRemote: true)
      } catch {
        ADEHaptics.error()
        actionErrorMessage = error.localizedDescription
      }
    }
  }

  // MARK: - Lane submenu actions
  //
  // The lane half of a session row's long-press menu. Every command here is one
  // the Lanes tab already sends; nothing new reaches the host from this menu.

  func startChatInLane(_ lane: LaneSummary) {
    pushNewChatRoute(preferredLaneId: lane.id)
  }

  func openLaneInWeb(_ lane: LaneSummary) {
    let pullRequest = pullRequests.first(where: { $0.laneId == lane.id })
    let target = syncService.laneDeeplinkTarget(laneId: lane.id)
    let link = LaneDeeplinkHelpers.laneLink(
      laneId: target.laneId,
      envelope: LaneDeeplinkHelpers.envelope(lane: lane, pullRequest: pullRequest),
      ownership: target.ownership,
      form: .https
    )
    guard let url = workWebClientURL(for: link) else { return }
    UIApplication.shared.open(url)
  }

  func generateSessionNames(_ session: TerminalSessionSummary, fields: [String]) {
    Task {
      do {
        if let reason = try await syncService.regenerateChatSessionMetadata(sessionId: session.id, fields: fields) {
          ADEHaptics.error()
          actionErrorMessage = "Generate name failed: \(reason)"
        }
      } catch {
        ADEHaptics.error()
        actionErrorMessage = error.localizedDescription
      }
    }
  }

  func copyLaneLink(_ lane: LaneSummary) {
    let pullRequest = pullRequests.first(where: { $0.laneId == lane.id })
    let target = syncService.laneDeeplinkTarget(laneId: lane.id)
    UIPasteboard.general.string = LaneDeeplinkHelpers.laneLink(
      laneId: target.laneId,
      envelope: LaneDeeplinkHelpers.envelope(lane: lane, pullRequest: pullRequest),
      ownership: target.ownership,
      form: .ade
    )
  }

  /// The cross-machine form: a branch link identifies work by repo and branch,
  /// so it resolves on any machine that has the repo. It needs an owner/name,
  /// which only a known PR carries here — without one, desktop falls back to the
  /// lane link rather than copying nothing, and so does this.
  func copyLaneBranchLink(_ lane: LaneSummary) {
    let branch = normalizedPrBranchName(lane.branchRef)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let pullRequest = pullRequests.first(where: { $0.laneId == lane.id })
    guard !branch.isEmpty,
          let owner = pullRequest?.repoOwner, !owner.isEmpty,
          let name = pullRequest?.repoName, !name.isEmpty else {
      copyLaneLink(lane)
      return
    }
    UIPasteboard.general.string = LaneDeeplinkHelpers.branchLink(
      repoOwner: owner,
      repoName: name,
      branch: branch
    )
  }

  func copyLaneLinearLink(_ lane: LaneSummary) {
    guard let url = primaryLaneLinearIssue(for: lane)?.url, !url.isEmpty else { return }
    UIPasteboard.general.string = url
  }

  func copyLanePath(_ lane: LaneSummary) {
    UIPasteboard.general.string = lane.worktreePath
  }

  /// An empty string clears the colour: `lanes.updateAppearance` reads "" as
  /// "unset", which is the same contract the Lanes tab's swatch row uses.
  func setLaneColor(_ lane: LaneSummary, hex: String?) {
    Task {
      do {
        try await syncService.updateLaneAppearance(lane.id, color: hex ?? "")
        await reload(refreshRemote: true)
      } catch {
        ADEHaptics.error()
        actionErrorMessage = error.localizedDescription
      }
    }
  }

  /// Presents the Lanes tab's own manage sheet rather than a Work-local copy, so
  /// rename / archive / delete cannot drift between the two surfaces. The
  /// snapshot it needs carries runtime state the Work projection does not hold,
  /// so it is fetched on demand; the sheet only appears once it resolves.
  func manageLane(_ lane: LaneSummary) {
    // A lane whose ADE Cloud computer is asleep: its computer's page, from
    // the account, with no wake.
    if laneRestsOnCloud(lane.id, sync: syncService) {
      if let instanceId = cloudLaneComputer(lane.id, sync: syncService)?.id {
        CloudLaneActions.shared.manageComputer(instanceId: instanceId, fromMenu: true)
      } else {
        actionErrorMessage = "\(Brand.name) can't find this lane's computer on your account right now. Try again in a moment."
      }
      return
    }
    Task { @MainActor in
      // Context-menu actions fire before iOS finishes dismissing the menu.
      // Presenting a sheet into that dismissal drops it silently.
      try? await Task.sleep(for: .milliseconds(450))
      do {
        let snapshots = try await syncService.fetchLaneListSnapshots(includeArchived: true)
        guard let snapshot = snapshots.first(where: { $0.lane.id == lane.id }) else {
          actionErrorMessage = "That lane is no longer on this machine."
          return
        }
        manageLaneSnapshots = snapshots
        manageLaneTarget = snapshot
      } catch {
        ADEHaptics.error()
        actionErrorMessage = error.localizedDescription
      }
    }
  }

  @MainActor
  func stopRuntime(_ session: TerminalSessionSummary) async {
    defer { stopRuntimeTarget = nil }
    do {
      guard !isChatSession(session) else { return }
      try await syncService.stopWorkRuntime(sessionId: session.id)
      await reload(refreshRemote: true)
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  func makeOptimisticSession(for summary: AgentChatSessionSummary) -> TerminalSessionSummary {
    let lane = lanes.first(where: { $0.id == summary.laneId })
    return TerminalSessionSummary(
      id: summary.sessionId,
      laneId: summary.laneId,
      laneName: lane?.name ?? summary.laneId,
      ptyId: nil,
      tracked: true,
      pinned: false,
      manuallyNamed: nil,
      goal: summary.goal,
      toolType: toolTypeForProvider(summary.provider),
      title: summary.title ?? defaultWorkChatTitle(provider: summary.provider),
      status: summary.endedAt == nil ? "running" : "completed",
      startedAt: summary.startedAt,
      endedAt: summary.endedAt,
      exitCode: nil,
      transcriptPath: "",
      headShaStart: nil,
      headShaEnd: nil,
      lastOutputPreview: summary.lastOutputPreview,
      summary: summary.summary,
      runtimeState: normalizedRuntimeState(for: summary),
      resumeCommand: nil,
      resumeMetadata: nil,
      chatIdleSinceAt: summary.idleSinceAt,
      cursorCloudAgentId: summary.cursorCloudAgentId,
      cursorRuntime: summary.cursorRuntime
    )
  }

}

private func cliProviderForTerminalSession(_ session: TerminalSessionSummary) -> String {
  if let provider = session.resumeMetadata?.provider, !provider.isEmpty {
    return provider
  }
  let toolType = (session.toolType ?? "").lowercased()
  if toolType.hasPrefix("claude") { return "claude" }
  if toolType.hasPrefix("codex") { return "codex" }
  if toolType.hasPrefix("cursor") { return "cursor" }
  if toolType.hasPrefix("droid") { return "droid" }
  if toolType.hasPrefix("muse") { return "muse" }
  if toolType.hasPrefix("opencode") { return "opencode" }
  if toolType.hasPrefix("qwen") { return "qwen" }
  if toolType.hasPrefix("kimi") { return "kimi" }
  if toolType.hasPrefix("grok") { return "grok" }
  if toolType.hasPrefix("copilot") { return "copilot" }
  if toolType.hasPrefix("devin") { return "devin" }
  if toolType.hasPrefix("antigravity") { return "antigravity" }
  return "shell"
}

/// Lower rank = higher priority. Selected lane > priority lanes (live /
/// awaiting-input) > everything else, so reduced-mode prefix(6) keeps the
/// most user-visible refreshes instead of dropping them.
fileprivate func laneRefreshPriorityRank(
  laneId: String,
  selectedLaneId: String,
  priorityLaneIds: Set<String>
) -> Int {
  if selectedLaneId != "all" && laneId == selectedLaneId { return 0 }
  if priorityLaneIds.contains(laneId) { return 1 }
  return 2
}

/// How often the Work list refreshes every lane's chat summaries even when no
/// session row changed (summary-only changes: model, mode, identity).
let workChatSummaryFullSweepInterval: TimeInterval = 60

/// Fingerprint of each lane's session rows, over the fields a chat summary
/// reflects. Streaming output changes `lastOutputPreview`, so a live lane
/// still refreshes on the normal cadence.
func workLaneSessionSignatures(_ sessions: [TerminalSessionSummary]) -> [String: Int] {
  var hashers: [String: Hasher] = [:]
  for session in sessions.sorted(by: { $0.id < $1.id }) {
    var hasher = hashers[session.laneId] ?? Hasher()
    hasher.combine(session.id)
    hasher.combine(session.title)
    hasher.combine(session.status)
    hasher.combine(session.lastActivityAt)
    hasher.combine(session.endedAt)
    hasher.combine(session.archivedAt)
    hasher.combine(session.settledAt)
    hasher.combine(session.settleOverride)
    hasher.combine(session.attentionRequestedAt)
    hasher.combine(session.activityStatusChangedAt)
    hasher.combine(session.lastTurnFailedAt)
    hasher.combine(session.snoozedUntil)
    hasher.combine(session.wokeAt)
    hasher.combine(session.pinned)
    hasher.combine(session.lastOutputPreview)
    hashers[session.laneId] = hasher
  }
  return hashers.mapValues { $0.finalize() }
}

/// Lanes to refresh on a CRDT tick: rows changed, lane is new, or a chat
/// session in it has no summary yet.
func workLanesNeedingSummaryRefresh(
  signatures: [String: Int],
  previous: [String: Int],
  sessions: [TerminalSessionSummary],
  summaries: [String: AgentChatSessionSummary]
) -> Set<String> {
  var lanes = Set(signatures.compactMap { laneId, signature in
    previous[laneId] == signature ? nil : laneId
  })
  for session in sessions where session.archivedAt == nil && summaries[session.id] == nil
    && isChatSession(session) {
    lanes.insert(session.laneId)
  }
  return lanes
}

// MARK: - Session menu: tag, restart, hand off

extension WorkRootListScreen {
  /// Desktop "Set tag…": prefill with the current tag.
  func beginSetTag(_ session: TerminalSessionSummary) {
    tagText = session.claudeTag ?? ""
    tagTarget = session
  }

  func submitTag(_ session: TerminalSessionSummary, tag: String) {
    Task {
      do {
        try await syncService.setChatSessionTag(sessionId: session.id, tag: tag)
        ADEHaptics.success()
      } catch {
        ADEHaptics.error()
        actionErrorMessage = error.localizedDescription
      }
    }
  }

  /// Desktop `restartAgentSession`: try without stopping, and only after the
  /// host says a turn is running ask before retrying with `stopFirst`.
  func restartAgentSession(_ session: TerminalSessionSummary, stopFirst: Bool) {
    Task {
      do {
        _ = try await syncService.restartChatSession(sessionId: session.id, stopFirst: stopFirst)
        ADEHaptics.success()
      } catch {
        if !stopFirst, error.localizedDescription.range(of: "turn is running", options: .caseInsensitive) != nil {
          restartStopTurnTarget = session
          return
        }
        ADEHaptics.error()
        actionErrorMessage = "Couldn’t restart the agent session. \(error.localizedDescription)"
      }
    }
  }

  func handoffSubject(for session: TerminalSessionSummary) -> WorkSessionHandoffSubject {
    let summary = chatSummaries[session.id]
    let provider = summary?.provider
      ?? workChatProviderFamilyFromToolType(session.toolType)
      ?? "claude"
    return WorkSessionHandoffSubject(
      sessionId: session.id,
      laneId: session.laneId,
      title: (summary?.title ?? session.title).trimmingCharacters(in: .whitespacesAndNewlines),
      provider: provider,
      modelId: summary?.modelId ?? summary?.model ?? "",
      reasoningEffort: summary?.reasoningEffort ?? "",
      fastMode: summary?.fastMode == true,
      fastModeAllowed: summary?.effectiveFastModeAllowed ?? true
    )
  }

  func handleSessionHandoff(_ session: TerminalSessionSummary, intent: WorkSessionHandoffIntent) {
    switch intent {
    case .local:
      localHandoffSubject = handoffSubject(for: session)
    case .auto:
      autoHandoffSubject = handoffSubject(for: session)
    case .remote:
      // A chat whose ADE Cloud computer sleeps or was deleted: its computer
      // wakes first, or the next message continues it on a new one.
      if !syncService.crossMachineHandoffAvailable(sessionId: session.id),
         let resting = workCloudRestingMoveTarget(session: session, title: session.title, sync: syncService) {
        cloudRestingMoveTarget = resting
        return
      }
      let subject = handoffSubject(for: session)
      let summary = chatSummaries[session.id]
      let canonicalState = workCanonicalSessionState(session: session, summary: summary)
      let canonical = canonicalState.restingOnPrWatch ? CanonicalSessionPhase.ready : canonicalState.phase
      crossMachineHandoffTarget = WorkCrossMachineHandoffTarget(
        sessionId: subject.sessionId,
        laneId: subject.laneId,
        title: subject.title,
        provider: subject.provider,
        modelId: subject.modelId,
        reasoningEffort: subject.reasoningEffort,
        runtimeMode: summary.map(workInitialRuntimeMode) ?? "",
        busy: canonical == .running || canonical == .starting,
        fastMode: summary?.fastMode == true,
        fastModeAllowed: summary?.effectiveFastModeAllowed ?? true
      )
    case .removeAuto:
      let ids = autoHandoffRuleIdsBySession[session.id] ?? []
      Task {
        var remaining = ids
        do {
          for id in ids {
            try await syncService.deleteAutomationRule(id: id, forSessionId: session.id)
            remaining.removeAll { $0 == id }
          }
          autoHandoffRuleIdsBySession[session.id] = []
          ADEHaptics.success()
        } catch {
          // Keep only what is actually left, so a retry doesn't re-delete
          // rules that are already gone.
          autoHandoffRuleIdsBySession[session.id] = remaining
          ADEHaptics.error()
          actionErrorMessage = error.localizedDescription
        }
      }
    case .keepHere:
      runCrossMachineHandoffMenuAction(session, failure: "Couldn't keep the chat here") {
        try await syncService.cancelCrossMachineHandoff(sourceSessionId: session.id)
      }
    case .retryMove:
      // The same move again (same handoff id): the brain reconciles it through
      // the destination's record and never starts a second chat.
      runCrossMachineHandoffMenuAction(session, failure: "Couldn't retry the move") {
        try await syncService.retryCrossMachineHandoff(sourceSessionId: session.id)
      }
    case .dismissMove:
      runCrossMachineHandoffMenuAction(session, failure: "Couldn't dismiss the move") {
        try await syncService.cancelCrossMachineHandoff(sourceSessionId: session.id)
      }
    case .openDestination:
      if let record = chatSummaries[session.id]?.crossMachineHandoff ?? session.crossMachineHandoff {
        syncService.openCrossMachineHandoffDestination(record)
      }
    }
  }

  /// Runs one move command from the row menu, folds the record it answered
  /// with into the row at once, then re-reads the chat's summary so the row
  /// and an open chat agree with the brain.
  private func runCrossMachineHandoffMenuAction(
    _ session: TerminalSessionSummary,
    failure: String,
    _ operation: @escaping @MainActor () async throws -> AgentChatCrossMachineHandoffRecord?
  ) {
    Task { @MainActor in
      do {
        let record = try await operation()
        ADEHaptics.success()
        if let record, !record.handoffId.isEmpty, var summary = chatSummaries[session.id] {
          summary.crossMachineHandoff = AgentChatCrossMachineHandoffRecord.pickNewer(
            current: summary.crossMachineHandoff,
            incoming: record
          )
          if summary != chatSummaries[session.id] { chatSummaries[session.id] = summary }
        }
        syncService.applyCrossMachineHandoffActionResult(record, sessionId: session.id)
        if syncService.supportsChatRemoteAction("chat.getSummary", sessionId: session.id),
           let fetched = try? await syncService.fetchChatSummary(sessionId: session.id) {
          if fetched != chatSummaries[session.id] { chatSummaries[session.id] = fetched }
          syncService.cacheChatSummary(fetched)
        }
      } catch {
        ADEHaptics.error()
        actionErrorMessage = "\(failure): \(error.localizedDescription)"
      }
    }
  }

  /// Which chats already carry auto-handoff rules. Rules live on the brain
  /// that owns the chat, so the listed chats are grouped by their command
  /// scope (this project, another project, another machine) and each scope is
  /// read once, through the same routing the editor uses. A scope that can't
  /// list rules, or whose read fails, keeps what the map already had for its
  /// chats, so the menu falls back to "Auto handoff…" and the editor does its
  /// own authoritative read.
  func refreshAutoHandoffRuleIds() async {
    var chatsByScope: [String: [String]] = [:]
    for session in sessions where isChatSession(session) {
      let scope = syncService.chatCommandScope(for: session.id)
      chatsByScope["\(scope.projectId ?? "")|\(scope.rootPath ?? "")", default: []].append(session.id)
    }
    var next = autoHandoffRuleIdsBySession
    for sessionIds in chatsByScope.values {
      guard let representative = sessionIds.first,
            syncService.autoHandoffRulesAvailable(sessionId: representative),
            let rules = try? await syncService.listAutomationRules(forSessionId: representative)
      else { continue }
      let members = Set(sessionIds)
      var found: [String: [String]] = [:]
      for rule in rules where rule.handoffAction != nil {
        guard let sessionId = rule.scope?.sessionId, members.contains(sessionId) else { continue }
        found[sessionId, default: []].append(rule.id)
      }
      for sessionId in sessionIds {
        next[sessionId] = found[sessionId] ?? []
      }
    }
    if next != autoHandoffRuleIdsBySession { autoHandoffRuleIdsBySession = next }
  }
}
