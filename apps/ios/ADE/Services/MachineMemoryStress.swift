import Combine
import Foundation
import UIKit

// The early memory-stress warning for one machine, the phone's twin of the
// desktop's `machineStress/MachineStressHeaderButton.tsx` and
// `state/machineStats.ts`. Wire contract:
// `apps/desktop/src/shared/types/machineStats.ts`.
//
// Privacy: process and app names leave the machine only in these answers, to
// the machine's owner. They are drawn on screen and never logged, reported to
// crash reporting or analytics, or saved to disk.

let machineMemoryPressureRemoteAction = "machine_stats.getMemoryPressure"
let machineMemoryHogsRemoteAction = "machine_stats.listMemoryHogs"
let machineStopProcessGroupRemoteAction = "machine_stats.stopProcessGroup"

// MARK: - Wire models

enum MachineMemoryStressLevel: String, Decodable {
  case ok, warn, critical
}

/// How short of memory one machine is, as its own brain reads it. A reading
/// that could not be taken is nil, never zero.
struct MachineMemoryPressure: Decodable, Equatable {
  let at: Double
  let platform: String?
  let level: MachineMemoryStressLevel
  /// `commit`, `available`, `os`, `swap`; kept as strings so a newer reason
  /// from a newer brain still decodes.
  let reasons: [String]
  let totalBytes: Double
  let availableBytes: Double?
  let commitUsedBytes: Double?
  let commitLimitBytes: Double?
  let swapUsedBytes: Double?
  let swapTotalBytes: Double?

  private enum CodingKeys: String, CodingKey {
    case at, platform, level, reasons, totalBytes, availableBytes, commitUsedBytes, commitLimitBytes, swapUsedBytes, swapTotalBytes
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    at = try container.decodeIfPresent(Double.self, forKey: .at) ?? 0
    platform = try container.decodeIfPresent(String.self, forKey: .platform)
    // An unknown level from a newer brain reads as healthy: no false alarm.
    level = (try? container.decode(MachineMemoryStressLevel.self, forKey: .level)) ?? .ok
    reasons = (try? container.decode([String].self, forKey: .reasons)) ?? []
    totalBytes = try container.decodeIfPresent(Double.self, forKey: .totalBytes) ?? 0
    availableBytes = try container.decodeIfPresent(Double.self, forKey: .availableBytes)
    commitUsedBytes = try container.decodeIfPresent(Double.self, forKey: .commitUsedBytes)
    commitLimitBytes = try container.decodeIfPresent(Double.self, forKey: .commitLimitBytes)
    swapUsedBytes = try container.decodeIfPresent(Double.self, forKey: .swapUsedBytes)
    swapTotalBytes = try container.decodeIfPresent(Double.self, forKey: .swapTotalBytes)
  }

  var isStressed: Bool { level != .ok }

  /// "94% of commit used · 4.2 GB of 64 GB free" (desktop `memoryPressureSummary`).
  var summary: String {
    var parts: [String] = []
    if let used = commitUsedBytes, let limit = commitLimitBytes, limit > 0 {
      parts.append("\(Int((used / limit * 100).rounded()))% of commit used")
    }
    if let available = availableBytes {
      parts.append("\(machineMemoryBytes(available)) of \(machineMemoryBytes(totalBytes)) free")
    }
    if reasons.contains("swap"), let swapped = swapUsedBytes, swapped > 0 {
      parts.append("\(machineMemoryBytes(swapped)) swapped")
    }
    return parts.joined(separator: " · ")
  }
}

/// One app's processes on a machine, summed.
struct MachineMemoryHogGroup: Decodable, Equatable, Identifiable {
  let groupKey: String
  let displayName: String
  let processCount: Int
  let memoryBytes: Double
  let commitBytes: Double?
  let category: String?
  let canStop: Bool
  let cannotStopReason: String?

  var id: String { groupKey }

  /// The bigger of resident memory and Windows' private commit.
  var shownBytes: Double { max(memoryBytes, commitBytes ?? 0) }

  var processCountText: String { machineMemoryProcessCount(processCount) }
}

struct MachineMemoryHogs: Decodable, Equatable {
  let at: Double?
  let groups: [MachineMemoryHogGroup]
}

struct MachineStopProcessGroupResult: Decodable, Equatable {
  let groupKey: String
  let displayName: String
  let notFound: Bool
  let stoppedCount: Int
  let remainingCount: Int
  let stillRunning: Bool
  let freedBytesEstimate: Double
  let memoryAfter: MachineMemoryPressure?
}

/// "9.4 GB", kept on one line: a wrapped summary never splits a number from its unit.
func machineMemoryBytes(_ bytes: Double) -> String {
  ByteCountFormatter.string(fromByteCount: Int64(max(0, bytes)), countStyle: .memory)
    .replacingOccurrences(of: " ", with: "\u{00A0}")
}

func machineMemoryProcessCount(_ count: Int) -> String {
  count == 1 ? "1 process" : "\(count) processes"
}

// MARK: - Sync commands

extension SyncService {
  /// Whether the machine behind `fleetKey` is reachable right now. A resting
  /// DAEX Cloud computer is not, and nothing here ever wakes or dials one.
  func machineMemoryStressReachable(fleetKey: String) -> Bool {
    if fleetKey == focusedMachineKey { return canSendLiveRequests() }
    return machineFleet?.isLive(fleetKey) == true
  }

  /// The machine advertises the memory-pressure read to phones. An older brain
  /// does not, and the badge stays hidden there (never a false "healthy").
  func machineSupportsMemoryStress(fleetKey: String) -> Bool {
    machineAllowsPhoneAction(machineMemoryPressureRemoteAction, onMachine: fleetKey)
  }

  func fetchMachineMemoryPressure(fleetKey: String) async throws -> MachineMemoryPressure {
    let raw = try await sendMachineStatsCommand(machineMemoryPressureRemoteAction, args: [:], fleetKey: fleetKey)
    return try decode(raw, as: MachineMemoryPressure.self)
  }

  func fetchMachineMemoryHogs(fleetKey: String, limit: Int = 6) async throws -> MachineMemoryHogs {
    let raw = try await sendMachineStatsCommand(machineMemoryHogsRemoteAction, args: ["limit": limit], fleetKey: fleetKey)
    return try decode(raw, as: MachineMemoryHogs.self)
  }

  /// Asks one app on the machine to quit (`force: false`), or ends it after
  /// the person confirmed Force close. The machine checks again on every stop.
  func stopMachineProcessGroup(fleetKey: String, groupKey: String, force: Bool) async throws -> MachineStopProcessGroupResult {
    let raw = try await sendMachineStatsCommand(
      machineStopProcessGroupRemoteAction,
      args: ["groupKey": groupKey, "force": force],
      fleetKey: fleetKey,
      timeoutNanoseconds: 30_000_000_000
    )
    return try decode(raw, as: MachineStopProcessGroupResult.self)
  }

  /// A live-only command on exactly this machine: never queued (a stop must
  /// not replay later), never sent to another machine, never a wake.
  private func sendMachineStatsCommand(
    _ action: String,
    args: [String: Any],
    fleetKey: String,
    timeoutNanoseconds: UInt64 = 15_000_000_000
  ) async throws -> Any {
    guard machineAllowsPhoneAction(action, onMachine: fleetKey) else {
      throw NSError(domain: "ADE", code: 17, userInfo: [
        NSLocalizedDescriptionKey: "This machine's version of \(Brand.name) doesn't report memory use.",
        "ADEErrorCode": "unsupported_action",
      ])
    }
    guard machineMemoryStressReachable(fleetKey: fleetKey) else {
      throw NSError(domain: "ADE", code: 14, userInfo: [
        NSLocalizedDescriptionKey: "That computer is not connected right now.",
      ])
    }
    if fleetKey != focusedMachineKey {
      return try await sendMachineCommand(action: action, args: args, timeoutNanoseconds: timeoutNanoseconds, onMachine: fleetKey)
    }
    return try await sendCommand(
      action: action,
      args: args,
      disconnectOnTimeout: false,
      timeoutNanoseconds: timeoutNanoseconds,
      queueWhenOffline: false
    )
  }
}

// MARK: - Store

/// One read per machine, shared by every chat header and machine page that
/// shows it: ten chats on one machine poll once. It polls once a minute, only
/// while something showing it is on screen, the app is active and the machine
/// is connected. Answers live in memory only and go on a sign-out or a change
/// of account.
@MainActor
final class MachineMemoryStressStore: ObservableObject {
  static let shared = MachineMemoryStressStore()

  static let pollInterval: Duration = .seconds(60)
  /// A newly shown reader reads at once when the answer is older than this.
  static let staleInterval: TimeInterval = 30
  /// Healthy this long ends an incident a person hid; the next stress shows again.
  static let quietInterval: TimeInterval = 10 * 60

  struct Reading: Equatable {
    /// Nil before the first answer, or when the machine can't answer (older brain).
    var pressure: MachineMemoryPressure?
    /// The machine does not report memory pressure.
    var unsupported = false
    /// The last read failed (offline, timeout).
    var failed = false
    /// A person hid the badge for this incident.
    var hidden = false

    static let empty = Reading()

    /// The header badge shows: stressed, known, not hidden.
    var showsBadge: Bool { (pressure?.isStressed ?? false) && !hidden }
  }

  @Published private(set) var readings: [String: Reading] = [:]

  private var watchers: [String: Int] = [:]
  private var pollTasks: [String: Task<Void, Never>] = [:]
  private var readAt: [String: Date] = [:]
  private var requests: [String: Int] = [:]
  /// Set by Hide: since when the machine has been healthy (nil while stressed).
  private var hiddenIncidents: [String: Date?] = [:]
  /// Moves on a change of account: a read started before it is dropped.
  private var generation = 0
  private var subscriptions: Set<AnyCancellable> = []

  private init() {
    AccountService.shared.$identity
      .map { $0?.userId }
      .removeDuplicates()
      .dropFirst()
      .sink { [weak self] _ in
        Task { @MainActor in self?.resetForAccountChange() }
      }
      .store(in: &subscriptions)
    NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)
      .sink { [weak self] _ in
        Task { @MainActor in self?.readStaleWatched() }
      }
      .store(in: &subscriptions)
  }

  func reading(_ fleetKey: String?) -> Reading {
    guard let fleetKey else { return .empty }
    return readings[fleetKey] ?? .empty
  }

  /// Watches one machine while the caller's task runs (a SwiftUI `.task`):
  /// the first watcher starts the poll, the last one leaving stops it.
  func watch(fleetKey: String) async {
    retain(fleetKey)
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3_600))
    }
    release(fleetKey)
  }

  func refresh(fleetKey: String) {
    read(fleetKey)
  }

  /// Hides the badge until the machine has been healthy for the quiet period.
  func hide(fleetKey: String) {
    hiddenIncidents[fleetKey] = .some(nil)
    update(fleetKey) { $0.hidden = true }
  }

  func showAgain(fleetKey: String) {
    hiddenIncidents[fleetKey] = nil
    update(fleetKey) { $0.hidden = false }
  }

  /// A stop answered with the machine's memory afterwards: show it now.
  func note(_ pressure: MachineMemoryPressure, fleetKey: String) {
    readAt[fleetKey] = Date()
    requests[fleetKey, default: 0] += 1
    apply(pressure, fleetKey: fleetKey)
  }

  private func retain(_ fleetKey: String) {
    watchers[fleetKey, default: 0] += 1
    guard watchers[fleetKey] == 1 else { return }
    if isStale(fleetKey) { read(fleetKey) }
    pollTasks[fleetKey] = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: Self.pollInterval)
        guard !Task.isCancelled else { return }
        self?.read(fleetKey)
      }
    }
  }

  private func release(_ fleetKey: String) {
    let count = max(0, (watchers[fleetKey] ?? 0) - 1)
    watchers[fleetKey] = count == 0 ? nil : count
    guard count == 0 else { return }
    pollTasks.removeValue(forKey: fleetKey)?.cancel()
  }

  private func isStale(_ fleetKey: String) -> Bool {
    guard let at = readAt[fleetKey] else { return true }
    return Date().timeIntervalSince(at) >= Self.staleInterval
  }

  private func readStaleWatched() {
    for fleetKey in watchers.keys where isStale(fleetKey) {
      read(fleetKey)
    }
  }

  private func read(_ fleetKey: String) {
    guard UIApplication.shared.applicationState != .background,
          let sync = SyncService.shared,
          // Offline or resting: nothing is asked, so nothing wakes.
          sync.machineMemoryStressReachable(fleetKey: fleetKey) else { return }
    guard sync.machineSupportsMemoryStress(fleetKey: fleetKey) else {
      update(fleetKey) { view in
        view.pressure = nil
        view.unsupported = true
        view.failed = false
      }
      return
    }
    requests[fleetKey, default: 0] += 1
    let request = requests[fleetKey] ?? 0
    let readGeneration = generation
    readAt[fleetKey] = Date()
    Task { [weak self] in
      do {
        let pressure = try await sync.fetchMachineMemoryPressure(fleetKey: fleetKey)
        guard let self, self.generation == readGeneration, self.requests[fleetKey] == request else { return }
        self.apply(pressure, fleetKey: fleetKey)
      } catch {
        guard let self, self.generation == readGeneration, self.requests[fleetKey] == request else { return }
        if syncChatLaunchErrorIsUnsupportedCommand(error) {
          self.update(fleetKey) { view in
            view.pressure = nil
            view.unsupported = true
            view.failed = false
          }
        } else {
          // Keep the last answer on screen; say the read failed.
          self.update(fleetKey) { $0.failed = true }
        }
      }
    }
  }

  private func apply(_ pressure: MachineMemoryPressure, fleetKey: String) {
    if let incident = hiddenIncidents[fleetKey] {
      if pressure.isStressed {
        hiddenIncidents[fleetKey] = .some(nil)
      } else if let healthySince = incident {
        if Date().timeIntervalSince(healthySince) >= Self.quietInterval { hiddenIncidents[fleetKey] = nil }
      } else {
        hiddenIncidents[fleetKey] = .some(Date())
      }
    }
    let hidden = hiddenIncidents[fleetKey] != nil
    update(fleetKey) { view in
      view.pressure = pressure
      view.unsupported = false
      view.failed = false
      view.hidden = hidden
    }
  }

  private func update(_ fleetKey: String, _ change: (inout Reading) -> Void) {
    var view = readings[fleetKey] ?? .empty
    change(&view)
    if readings[fleetKey] != view { readings[fleetKey] = view }
  }

  /// Another machine's answer belongs to the account: a sign-out or a new
  /// account drops every answer and Hide, and watched machines read again.
  private func resetForAccountChange() {
    generation += 1
    readings = [:]
    readAt = [:]
    hiddenIncidents = [:]
    for fleetKey in watchers.keys { read(fleetKey) }
  }
}
