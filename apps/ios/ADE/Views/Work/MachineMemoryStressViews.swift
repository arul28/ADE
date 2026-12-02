import SwiftUI

// The phone's memory-stress badge, sheet and machine-page section (desktop
// `machineStress/MachineStressHeaderButton.tsx`). Reads go through
// `MachineMemoryStressStore`, addressed by the machine's fleet key, so a chat
// on another machine reads that machine. App names are drawn here only:
// never logged, reported or saved.

private func machineMemoryLabel(_ name: String?) -> String {
  nonEmptyTrimmed(name) ?? "this computer"
}

/// Watches one machine's memory while it is on screen and connected. A
/// resting or offline machine is not watched, so it is never woken.
private struct MachineMemoryWatch: ViewModifier {
  let fleetKey: String?
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared

  init(fleetKey: String?) {
    self.fleetKey = fleetKey
  }

  private var reachable: Bool {
    guard let fleetKey else { return false }
    return syncPublishes.service.machineMemoryStressReachable(fleetKey: fleetKey)
  }

  func body(content: Content) -> some View {
    content.task(id: "\(fleetKey ?? "")|\(reachable)") {
      guard let fleetKey, reachable else { return }
      await MachineMemoryStressStore.shared.watch(fleetKey: fleetKey)
    }
  }
}

extension View {
  /// Reads one machine's memory pressure while this view shows (once a
  /// minute, shared by every view watching that machine). Put it on a view
  /// that is always there: the badge itself is absent while healthy.
  func watchesMachineMemory(fleetKey: String?) -> some View {
    modifier(MachineMemoryWatch(fleetKey: fleetKey))
  }
}

/// The badge in a chat's header, beside its other status buttons. Hidden
/// while the machine is healthy, unknown, or hidden for this incident.
struct MachineMemoryStressHeaderButton: View {
  let fleetKey: String?
  var machineName: String?
  /// On the side rail's toolbar (a labelled item), not the glass header.
  var inToolbar = false
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = MachineMemoryStressStore.shared
  @State private var open = false

  var body: some View {
    let reading = store.reading(fleetKey)
    Group {
      // Kept while its sheet is open: a Close that ends the stress must not
      // pull the sheet away mid-flow (its outcome, a Force close ask).
      if let fleetKey, let pressure = reading.pressure, open || (reading.showsBadge && reachable(fleetKey)) {
        let critical = pressure.level == .critical
        let tint = critical ? ADEColor.danger : ADEColor.warning
        let symbol = critical ? "memorychip.fill" : "memorychip"
        let title = "Memory pressure on \(machineMemoryLabel(machineName))"
        Group {
          if inToolbar {
            Button { ADEHaptics.light(); open = true } label: {
              Label(title, systemImage: symbol)
            }
            .tint(tint)
          } else {
            Button { ADEHaptics.light(); open = true } label: {
              WorkChatGlassCircleLabel(systemName: symbol, glyphSize: 16, tint: tint)
            }
            .buttonStyle(.plain)
          }
        }
        .accessibilityLabel(title)
        .accessibilityValue(pressure.summary)
        .accessibilityHint("Shows what uses memory there.")
        .accessibilityIdentifier("Work.Chat.Header.MemoryStress")
        .sheet(isPresented: $open) {
          MachineMemoryPressureSheet(fleetKey: fleetKey, machineName: machineName)
        }
      }
    }
  }

  /// The last answer is not shown for a machine that went offline.
  private func reachable(_ fleetKey: String) -> Bool {
    syncPublishes.service.machineMemoryStressReachable(fleetKey: fleetKey)
  }
}

/// How full the machine's memory is, the apps using the most, Close on the
/// ones a person may close, and Hide.
struct MachineMemoryPressureSheet: View {
  let fleetKey: String
  var machineName: String?
  @ObservedObject private var store = MachineMemoryStressStore.shared
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let label = machineMemoryLabel(machineName)
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if let pressure = store.reading(fleetKey).pressure {
            MachineMemorySummary(pressure: pressure, machineLabel: label)
          }
          MachineMemoryHogList(fleetKey: fleetKey, machineLabel: label)
          Text("Hide keeps the badge out of the way until memory recovers. The machine's page in Settings shows it any time.")
            .font(.footnote)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          Button {
            store.hide(fleetKey: fleetKey)
            dismiss()
          } label: {
            Text("Hide").frame(maxWidth: .infinity)
          }
          .buttonStyle(.bordered)
          .accessibilityIdentifier("MachineMemory.Hide")
        }
        .padding(16)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .background(ADEColor.pageBackground.ignoresSafeArea())
      // Short, so it never truncates beside Close; the text below names the machine.
      .navigationTitle("Memory pressure")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(role: .close) { dismiss() }
            .accessibilityLabel("Close")
        }
      }
    }
    .modifier(MachineMemorySheetBars())
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }
}

/// One close button does not earn the side bar on iPhone Duo's outer
/// display: the sheet keeps its full width for the list.
private struct MachineMemorySheetBars: ViewModifier {
  func body(content: Content) -> some View {
    #if compiler(>=6.4) && !ADE_IOS_SDK_27_0
    if #available(iOS 27.1, *) {
      content.toolbarVerticalBehavior(.disabled)
    } else {
      content
    }
    #else
    content
    #endif
  }
}

private struct MachineMemorySummary: View {
  let pressure: MachineMemoryPressure
  let machineLabel: String

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      let summary = pressure.summary
      if !summary.isEmpty {
        Text(summary)
          .font(.adeMono(12))
          .foregroundStyle(ADEColor.textPrimary)
      }
      Text(pressure.level == .critical
        ? "\(machineLabel) is almost out of memory and may stop responding, with its chats. Close something you don't need."
        : "If memory fills up, \(machineLabel) can stop responding, with its chats. Closing an app you don't need frees it.")
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// The biggest memory users on one machine, read when the list shows and on
/// Retry. A read that failed says so with Retry: never an empty list.
struct MachineMemoryHogList: View {
  let fleetKey: String
  let machineLabel: String
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared

  private enum LoadState: Equatable {
    case loading
    case failed
    case ready([MachineMemoryHogGroup])
  }

  private struct ForceAsk: Identifiable {
    let group: MachineMemoryHogGroup
    let remaining: Int
    var id: String { group.groupKey }
  }

  @State private var state: LoadState = .loading
  @State private var request = 0
  @State private var closing: String?
  @State private var confirmClose: MachineMemoryHogGroup?
  @State private var confirmForce: ForceAsk?
  /// What the last Close did, on screen only.
  @State private var outcome: (text: String, failed: Bool)?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      content
      if let outcome {
        Text(outcome.text)
          .font(.footnote)
          .foregroundStyle(outcome.failed ? ADEColor.danger : ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .task(id: fleetKey) { await load() }
    .confirmationDialog(
      confirmClose.map { "Close \($0.displayName)?" } ?? "",
      isPresented: Binding(get: { confirmClose != nil }, set: { if !$0 { confirmClose = nil } }),
      titleVisibility: .visible,
      presenting: confirmClose
    ) { group in
      Button("Close", role: .destructive) { Task { await stop(group, force: false) } }
      Button("Cancel", role: .cancel) {}
    } message: { group in
      Text("\(group.displayName) on \(machineLabel) (\(group.processCountText), about \(machineMemoryBytes(group.shownBytes))) is asked to quit. Unsaved work in \(group.displayName) may be lost.")
    }
    .confirmationDialog(
      confirmForce.map { "\($0.group.displayName) is still running" } ?? "",
      isPresented: Binding(get: { confirmForce != nil }, set: { if !$0 { confirmForce = nil } }),
      titleVisibility: .visible,
      presenting: confirmForce
    ) { ask in
      Button("Force close", role: .destructive) { Task { await stop(ask.group, force: true) } }
      Button("Cancel", role: .cancel) {}
    } message: { ask in
      Text("\(machineMemoryProcessCount(ask.remaining)) didn't quit. Force close ends them now, and anything unsaved in them is lost.")
    }
  }

  @ViewBuilder
  private var content: some View {
    switch state {
    case .loading:
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text("Reading what uses memory…")
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
      }
    case .failed:
      HStack {
        Text("Couldn't load process details")
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
        Spacer(minLength: 8)
        Button("Retry") { Task { await load() } }
          .font(.footnote.weight(.semibold))
          .buttonStyle(.borderless)
          .accessibilityIdentifier("MachineMemory.Retry")
      }
    case .ready(let groups) where groups.isEmpty:
      Text("No processes reported.")
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
    case .ready(let groups):
      ADESettingsRows {
        ForEach(groups) { group in
          row(group)
        }
      }
      .accessibilityLabel("What uses memory on \(machineLabel)")
    }
  }

  private func row(_ group: MachineMemoryHogGroup) -> some View {
    ADESettingsRow(title: group.displayName, hint: "\(group.processCountText) · \(machineMemoryBytes(group.shownBytes))") {
      if group.canStop && canClose {
        Button {
          outcome = nil
          confirmClose = group
        } label: {
          // At least 44×44 to tap, though the word is narrower.
          Text(closing == group.groupKey ? "Closing…" : "Close")
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .font(.subheadline.weight(.semibold))
        .buttonStyle(.borderless)
        .tint(ADEColor.danger)
        .disabled(closing != nil)
        .accessibilityIdentifier("MachineMemory.Close")
      } else if !group.canStop {
        Label("Protected", systemImage: "lock.fill")
          .font(.caption)
          .foregroundStyle(ADEColor.textMuted)
          .accessibilityHint(group.cannotStopReason ?? "")
      }
    }
  }

  /// The machine takes Close from this phone (an older one lists apps only).
  private var canClose: Bool {
    syncPublishes.service.machineAllowsPhoneAction(machineStopProcessGroupRemoteAction, onMachine: fleetKey)
  }

  private func load() async {
    request += 1
    let mine = request
    state = .loading
    do {
      let hogs = try await syncPublishes.service.fetchMachineMemoryHogs(fleetKey: fleetKey)
      guard mine == request else { return }
      state = .ready(hogs.groups)
    } catch {
      guard mine == request else { return }
      state = .failed
    }
  }

  /// Graceful first; when some of it is still running, Force close behind a
  /// second confirm. Afterwards the machine's memory and the list read again.
  private func stop(_ group: MachineMemoryHogGroup, force: Bool) async {
    closing = group.groupKey
    defer { closing = nil }
    do {
      let result = try await syncPublishes.service.stopMachineProcessGroup(fleetKey: fleetKey, groupKey: group.groupKey, force: force)
      if let after = result.memoryAfter {
        MachineMemoryStressStore.shared.note(after, fleetKey: fleetKey)
      }
      if result.stillRunning && !force {
        confirmForce = ForceAsk(group: group, remaining: result.remainingCount)
      }
      let name = group.displayName
      let headline = result.notFound ? "\(name) had already quit." : result.stillRunning ? "\(name) is still running." : "Closed \(name)."
      let freed = result.freedBytesEstimate > 0 ? " Freed about \(machineMemoryBytes(result.freedBytesEstimate))." : ""
      let free = result.memoryAfter?.availableBytes.map { " \(machineMemoryBytes($0)) free now." } ?? ""
      outcome = (headline + freed + free, false)
      if result.stillRunning { ADEHaptics.warning() } else { ADEHaptics.success() }
      await load()
    } catch {
      ADEHaptics.error()
      // A generic sentence: the error path never carries the app's name anywhere.
      outcome = ("Couldn't close the app. \(error.localizedDescription)", true)
    }
  }
}

/// The machine page's Memory section: the level, the summary, Show again
/// after Hide, and the biggest users with Close. Shown only while the machine
/// is connected and reports memory.
struct SettingsMachineMemorySection: View {
  let fleetKey: String
  var machineName: String?
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = MachineMemoryStressStore.shared

  var body: some View {
    let reading = store.reading(fleetKey)
    let reachable = syncPublishes.service.machineMemoryStressReachable(fleetKey: fleetKey)
    Group {
      if reachable && !reading.unsupported {
        ADESettingsSection("Memory", hint: hint(reading), symbol: "memorychip", tint: .orange) {
          VStack(alignment: .leading, spacing: 12) {
            if let pressure = reading.pressure {
              ADESettingsRows {
                ADESettingsValueRow(
                  title: levelWord(pressure.level),
                  value: pressure.summary,
                  tone: pressure.level == .critical ? .crit : pressure.level == .warn ? .warn : nil
                )
                if reading.failed {
                  // The numbers above are from the last read (desktop's stale banner).
                  ADESettingsActionRow(title: "Retry", symbol: "arrow.clockwise") {
                    store.refresh(fleetKey: fleetKey)
                  }
                }
                if reading.hidden {
                  ADESettingsActionRow(title: "Show the header badge again") {
                    store.showAgain(fleetKey: fleetKey)
                  }
                }
              }
              MachineMemoryHogList(fleetKey: fleetKey, machineLabel: machineMemoryLabel(machineName))
            } else {
              ADESettingsRows {
                if reading.failed {
                  ADESettingsRow(title: "Couldn't read memory.") {
                    Button("Retry") { store.refresh(fleetKey: fleetKey) }
                      .font(.subheadline.weight(.semibold))
                      .buttonStyle(.borderless)
                      .frame(minWidth: 44, minHeight: 44)
                      .accessibilityIdentifier("MachineMemory.ReadRetry")
                  }
                } else {
                  ADESettingsLoadingRow(title: "Reading…")
                }
              }
            }
          }
        }
      }
    }
    .watchesMachineMemory(fleetKey: fleetKey)
  }

  private func hint(_ reading: MachineMemoryStressStore.Reading) -> String? {
    if reading.pressure != nil && reading.failed { return "Couldn't refresh memory. These numbers are from the last read." }
    if reading.hidden { return "The header badge is hidden until memory recovers." }
    return nil
  }

  private func levelWord(_ level: MachineMemoryStressLevel) -> String {
    switch level {
    case .critical: return "Almost full"
    case .warn: return "Running low"
    case .ok: return "Healthy"
    }
  }
}
