import SwiftUI

/// Settings › Sharing on the phone: the lanes of the open project this
/// account shares, read from every live computer with the project (each
/// computer answers for its own lanes, `laneShare.list`), grouped by lane.
/// A lane opens its share sheet (change access, resend, More options); a
/// person's swipe stops sharing with them. Every action goes to the lane's
/// own computer. A computer that is not live is left out, so opening the
/// page never wakes one.
struct SettingsSharingPage: View {
  let syncService: SyncService
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @State private var store: SharingEverywhereStore
  @State private var refreshToken = 0
  @State private var sheetTarget: LaneShareTarget?
  @State private var pendingRevoke: SharingEverywhereStore.Row?
  /// A preview's machines, in place of the live ones.
  private let fixtureMachines: [ProjectCopyMachine]?

  init(syncService: SyncService, store: SharingEverywhereStore? = nil, machines: [ProjectCopyMachine]? = nil) {
    self.syncService = syncService
    _store = State(initialValue: store ?? SharingEverywhereStore())
    fixtureMachines = machines
  }

  private var machines: [ProjectCopyMachine] {
    fixtureMachines ?? ProjectCopyMachine.everyLiveCopy(sync: syncService).filter {
      !syncService.isCloudFleetKey($0.isFocused ? syncService.focusedMachineKey : $0.id)
    }
  }

  var body: some View {
    List {
      Section {
        if let subtitle = SettingsRoute.sharing.subtitle {
          ADESettingsPageIntro(text: subtitle)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
            .listRowSeparator(.hidden)
        }
      }
      EveryMachineStatusRows(
        reads: store.reads,
        syncService: syncService,
        machines: machines,
        style: .settings,
        reloadToken: "\(refreshToken)",
        failedMessage: { "Couldn’t read the shares on \($0.name)." },
        outdatedMessage: { "\($0.name) runs an older \(Brand.name). Update it to see its shares here." },
        noMachinesMessage: "Connect a computer with this project to see its shares.",
        loadingMessage: "Reading shares…"
      ) {
        lanes
      }
    }
    .adeSettingsList()
    .adeSettingsPageTitle(SettingsRoute.sharing.title)
    .refreshable { refreshToken += 1 }
    .sheet(item: $sheetTarget, onDismiss: {
      // A change in the sheet: read the lane's computer again.
      if let machineId = store.lastOpenedMachineId { store.reads.reload(machineId, sync: syncService) }
    }) { target in
      LaneShareSheet(target: target)
    }
    .alert(
      "Stop sharing with \(pendingRevoke?.entry.receiverEmail ?? "this guest")?",
      isPresented: Binding(get: { pendingRevoke != nil }, set: { if !$0 { pendingRevoke = nil } }),
      presenting: pendingRevoke
    ) { row in
      Button("Stop sharing", role: .destructive) {
        pendingRevoke = nil
        Task { await store.revoke(row, sync: syncService) }
      }
      Button("Cancel", role: .cancel) { pendingRevoke = nil }
    } message: { _ in
      Text("They lose access to this lane now. A turn they started keeps running.")
    }
    .adeToast($store.toast)
  }

  @ViewBuilder
  private var lanes: some View {
    let groups = store.groups
    if groups.isEmpty {
      Section {
        ADEEmptyStateView(
          symbol: "person.2",
          title: "No shared lanes",
          message: "Share a lane from its menu or its page. The people you invite show here."
        )
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
      }
    } else {
      ForEach(groups) { group in
        Section {
          ForEach(group.rows) { row in
            Button {
              open(group)
            } label: {
              LaneSharePersonRow(
                entry: row.entry,
                access: row.entry.accessTitle,
                revokePending: LaneShareStatusStore.shared.isRevokePending(row.entry.grantId)
              )
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(store.running != nil)
            .adeSettingsListRow()
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
              if row.entry.isLive && row.entry.local {
                Button(role: .destructive) {
                  pendingRevoke = row
                } label: {
                  Label(
                    LaneShareStatusStore.shared.isRevokePending(row.entry.grantId) ? "Stop again" : "Stop sharing",
                    systemImage: "person.crop.circle.badge.xmark"
                  )
                }
              }
            }
          }
          ADESettingsActionRow(title: "Manage sharing", symbol: "person.2") { open(group) }
            .adeSettingsListRow(insets: EdgeInsets())
        } header: {
          ADESettingsHeader(group.laneName, hint: group.hint)
        }
      }
    }
  }

  private func open(_ group: SharingEverywhereStore.LaneGroup) {
    store.lastOpenedMachineId = group.machine.id
    sheetTarget = syncService.laneShareTarget(
      machine: group.machine,
      laneId: group.laneId,
      navigationLaneId: group.machine.navigationLaneId(group.laneId),
      laneName: group.laneName
    )
  }
}

// MARK: - Store

/// The shares of every live computer with the project, read per computer,
/// grouped by lane. Stop goes to the row's own computer.
@Observable
@MainActor
final class SharingEverywhereStore {
  typealias Read = EveryMachineReads<LaneShareListResult>.Read

  struct Row: Identifiable, Equatable {
    let machine: ProjectCopyMachine
    let entry: LaneShareGivenEntry
    var id: String { "\(machine.id)\n\(entry.grantId)" }
  }

  struct LaneGroup: Identifiable, Equatable {
    let machine: ProjectCopyMachine
    let laneId: String
    let laneName: String
    let rows: [Row]
    var id: String { "\(machine.id)\n\(laneId)" }

    /// "Mac Studio, 2 people, 1 here now".
    var hint: String {
      let live = rows.filter { $0.entry.isLive }
      var parts = [machine.name, live.count == 1 ? "1 person" : "\(live.count) people"]
      let present = live.filter { $0.entry.isHereNow }.count
      if present > 0 { parts.append("\(present) here now") }
      return parts.joined(separator: ", ")
    }
  }

  let reads: EveryMachineReads<LaneShareListResult>
  private(set) var groups: [LaneGroup] = []
  var running: String?
  var toast: ADEToastMessage?
  /// The computer whose lane's sheet opened last, read again when it closes.
  @ObservationIgnored var lastOpenedMachineId: String?

  init(machines: [ProjectCopyMachine] = [], reads: [String: Read] = [:], frozen: Bool = false) {
    self.reads = EveryMachineReads(machines: machines, reads: reads, frozen: frozen, fetch: Self.fetch)
    rebuild()
    self.reads.onChange = { [weak self] in self?.rebuild() }
  }

  private static func fetch(_ machine: ProjectCopyMachine, sync: SyncService) async -> (Read?) -> Read {
    guard sync.supportsLaneShareList(on: machine) else {
      return { _ in Read(value: LaneShareListResult(shares: []), done: true, outdated: true) }
    }
    let storeKey = LaneShareStatusStore.key(machine, sync: sync)
    do {
      let result = try await sync.listLaneShares(on: machine)
      if LaneShareStatusStore.key(machine, sync: sync) == storeKey {
        LaneShareStatusStore.shared.store(result, forKey: storeKey)
      }
      return { _ in Read(value: result, done: true) }
    } catch let failure as LaneShareFailure where failure.code == "old_host" {
      return { _ in Read(value: LaneShareListResult(shares: []), done: true, outdated: true) }
    } catch {
      let message = (error as? LaneShareFailure)?.message ?? SyncUserFacingError.message(for: error)
      // A failed re-read keeps the rows it had.
      return { previous in Read(value: previous?.value ?? LaneShareListResult(shares: []), done: true, error: message) }
    }
  }

  private func rebuild() {
    var next: [LaneGroup] = []
    for machine in reads.machines {
      let shares = reads.byMachine[machine.id]?.value.shares ?? []
      var order: [String] = []
      var byLane: [String: [LaneShareGivenEntry]] = [:]
      for entry in shares where entry.isLive || entry.state == "expired" {
        if byLane[entry.laneId] == nil { order.append(entry.laneId) }
        byLane[entry.laneId, default: []].append(entry)
      }
      for laneId in order {
        let rows = byLane[laneId] ?? []
        let name = rows.compactMap(\.laneLabel).first ?? "Lane"
        next.append(LaneGroup(machine: machine, laneId: laneId, laneName: name, rows: rows.map { Row(machine: machine, entry: $0) }))
      }
    }
    if next != groups { groups = next }
  }

  /// Stops a share on its computer. The row goes only once the account
  /// directory records the revoke; until then it stays as "Removed here",
  /// and its swipe stops it again on the same computer.
  func revoke(_ row: Row, sync: SyncService) async {
    guard running == nil else { return }
    running = row.id
    defer { running = nil }
    do {
      let result = try await sync.revokeLaneShare(grantId: row.entry.grantId, on: row.machine)
      ADEHaptics.success()
      let recorded = result.directoryRevoked != false
      LaneShareStatusStore.shared.markRevokePending(row.entry.grantId, !recorded)
      toast = !recorded
        ? ADEToastMessage(text: "Stopped on \(row.machine.name)", kind: .info, detail: "The account directory did not record it yet. Stop sharing again to finish.")
        : ADEToastMessage(text: "Stopped sharing with \(row.entry.receiverEmail ?? "this guest")", kind: .success)
      if recorded {
        reads.update(row.machine.id) { list in list.shares.removeAll { $0.grantId == row.entry.grantId } }
      }
    } catch {
      ADEHaptics.error()
      let message = (error as? LaneShareFailure)?.message ?? SyncUserFacingError.message(for: error)
      toast = ADEToastMessage(text: "Couldn’t stop sharing", kind: .failure, detail: message)
    }
    reads.reload(row.machine.id, sync: sync)
  }
}

#if DEBUG
#Preview("Sharing") {
  let (store, machines) = LaneSharePreviewFixtures.sharingPage()
  return NavigationStack {
    SettingsSharingPage(syncService: SyncMenuSafePublisher.shared.service, store: store, machines: machines)
  }
}
#endif
