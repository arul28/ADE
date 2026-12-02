import SwiftUI
import UIKit

// DAEX Cloud inside the normal Work flow: the lines a cloud lane's chat
// shows about its computer (asleep, waking, deleted, refused, deleting soon).
// The sign-in step is in `CloudSignInSteps.swift`, the header button and its
// sheet in `CloudLaneStatusSheet.swift`, held messages in
// `CloudQueuedMessages.swift`, and a launch's row, page and setup card in
// `WorkCloudLaunchViews.swift`. Nothing here wakes a computer by being shown.

// MARK: - A cloud lane's computer, as its chats and lane detail show it

/// What a cloud lane's chat or lane detail says about the lane's computer.
/// Read from state only: showing it never wakes anything.
enum CloudLaneState: Equatable {
  /// Up and connected: nothing to say.
  case awake
  /// Resting. The screen shows the saved copy; a send wakes the computer.
  case asleep
  /// A wake is on its way (from this phone, another device, or a timed wake).
  case waking
  /// The computer was deleted; the next send continues on a new computer.
  case deleted
  /// A wake of this computer failed: the server's sentence. The person can close it.
  case wakeFailed(String)
  /// ADE Cloud refuses work for the account now (blocked, out of hours): the
  /// server's sentence. It stays while the account state holds.
  case refused(String)
}

/// The live computer that took over a deleted computer's lane: a computer
/// made for one of the lanes whose saved chats still list under the deleted
/// computer's key (it moves them once it joins the account).
func cloudLaneReplacementInstance(savedAccountKey: String, chats: [CloudSavedChatRow], instances: [CloudServerInstance]) -> CloudServerInstance? {
  let key = savedAccountKey.lowercased()
  let laneIds = Set(chats.filter { $0.machineKey.lowercased() == key }.compactMap { nonEmptyTrimmed($0.laneId) })
  guard !laneIds.isEmpty else { return nil }
  return instances.first { box in
    guard let laneId = box.laneId, !box.isGone else { return false }
    return laneIds.contains(laneId) && box.machineKey?.lowercased() != key
  }
}

/// Where a deleted computer's chat went: the computer that took its lane
/// joined the account and lists the chat now. Its device id (from the
/// account's machine list, lower-cased key → device id) and that copy's
/// project; nil while it still lists under the deleted computer.
func cloudMovedSavedChat(
  chatId: String,
  savedAccountKey: String,
  chats: [CloudSavedChatRow],
  deviceIdByMachineKey: [String: String]
) -> (deviceId: String, projectId: String, projectRoot: String?)? {
  let key = savedAccountKey.lowercased()
  guard !chats.contains(where: { $0.chatId == chatId && $0.machineKey.lowercased() == key }) else { return nil }
  for row in chats where row.chatId == chatId {
    guard let deviceId = deviceIdByMachineKey[row.machineKey.lowercased()],
          let projectId = nonEmptyTrimmed(row.projectId) else { continue }
    return (deviceId, projectId, nonEmptyTrimmed(row.projectRoot))
  }
  return nil
}

/// A follow can stop reading the computer list: the computer that takes the
/// chat is on and joined the account, or its start ended without it (deleted, unavailable, a lost
/// drive, or at rest again after it was seen coming up). No computer yet
/// (the queue hasn't made it): not settled.
func cloudFollowSettled(_ box: CloudServerInstance?, sawComingUp: Bool) -> Bool {
  guard let box else { return false }
  // A new computer reads running before it joins the account; the chat moves to it at the join.
  if box.isAwake { return box.machineKey != nil }
  if box.isGone || box.unavailable != nil || box.macDriveLost { return true }
  return sawComingUp && box.isResting
}

/// The machine keys of live computers the account's machine list doesn't
/// name yet: they joined after it was read.
func cloudJoinedMachineKeys(_ instances: [CloudServerInstance], accountMachineKeys: [String]) -> Set<String> {
  let known = Set(accountMachineKeys.map { $0.lowercased() })
  return Set(instances.filter { !$0.isGone }.compactMap { $0.machineKey?.lowercased() }).subtracting(known)
}

@MainActor
func cloudLaneState(fleetKey: String?, sync: SyncService, store: AccountCloudStore) -> CloudLaneState? {
  guard let fleetKey, sync.isCloudFleetKey(fleetKey) else { return nil }
  if sync.machineFleet?.isLive(fleetKey) == true || (fleetKey == sync.focusedMachineKey && sync.connectionState == .connected) {
    return .awake
  }
  if let failure = sync.cloudWakeFailure(fleetKey: fleetKey) { return .wakeFailed(failure) }
  if sync.wakingCloudMachineKeys.contains(fleetKey) { return .waking }
  if fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix) {
    // A message already made the lane's new computer: it is coming up (it
    // joins the account, then the chat moves to it), not deleted.
    let accountKey = sync.cloudAccountMachineKey(fleetKey: fleetKey) ?? ""
    let replacement = cloudLaneReplacementInstance(savedAccountKey: accountKey, chats: sync.cloudSavedChats, instances: sync.cloudServerInstances)
    return replacement == nil ? .deleted : .waking
  }
  let instance = sync.cloudServerInstance(fleetKey: fleetKey)
  if instance?.isComingUp == true { return .waking }
  // A wake of a Small still runs at 0 credits under Pricing v3; a bigger size or a Mac does not.
  if let refusal = store.startRefusal(cloudStartSize(of: instance, account: store.account)) { return .refused(refusal) }
  // Up with no link from this phone (a send through the account woke it): not asleep.
  if instance?.isAwake == true { return .awake }
  return .asleep
}

/// A cloud lane computer's Mac phase and the sentence the server can't-wake
/// state carries, from its account-server row. Read only; never wakes it.
struct CloudLaneComputerWords: Equatable {
  /// Where the Mac is; nil on Linux.
  var macPhase: CloudMacPhase? = nil
  /// The server's sentence for the Mac's state, or why its start failed.
  var macSentence: String? = nil
  /// The server can't wake or send to it now (`computer_unavailable`).
  var unavailable: String? = nil
  /// A Linux computer going to sleep (`stopping`): no wake until it rests.
  var stopping = false

  init(macPhase: CloudMacPhase? = nil, macSentence: String? = nil, unavailable: String? = nil, stopping: Bool = false) {
    self.macPhase = macPhase
    self.macSentence = macSentence
    self.unavailable = unavailable
    self.stopping = stopping
  }

  init(_ instance: CloudServerInstance?) {
    guard let instance else { return }
    if instance.isMac {
      macPhase = CloudMacPhase(instance.mac, state: cloudPhoneMachineState(serverStatus: instance.status))
      macSentence = CloudMacWords.sentence(instance.mac)
    } else {
      stopping = instance.isStopping
    }
    unavailable = instance.unavailable
  }
}

/// "Deleted in N days" for the idle cleanup's warning, in whole days (at least 1).
func cloudDeletingSoonDays(deletesAt: Double, now: Date = Date()) -> Int {
  let left = deletesAt / 1000 - now.timeIntervalSince1970
  return max(1, Int((left / 86_400).rounded(.up)))
}

/// The lines at the top of a cloud lane's chat or lane detail: the
/// computer's state, and the idle cleanup's "deleting soon" notice with
/// Keep it. Lives in the pane's top inset, never across the fold.
struct CloudLaneStateLines: View {
  let fleetKey: String?
  /// A chat says what its next message does; a lane page what New computer does.
  var context: CloudLaneLineContext = .chat
  /// False where the header shows asleep and waking instead.
  var showsRestingState = true
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var keeping = false
  @State private var keepError: String?
  @State private var deletingHeld = false

  var body: some View {
    let instance = syncService.cloudServerInstance(fleetKey: fleetKey)
    let deleting = store.deletingSoon(instanceId: instance?.id)
    // Kept after a failed save: its own words, never "deleted in N days … saved first".
    let held = deleting.flatMap { CloudIdleHeldWords($0, now: Date().timeIntervalSince1970 * 1000) }
    let state = cloudLaneState(fleetKey: fleetKey, sync: syncService, store: store)
    // A chat's next message makes the new computer: its line offers the size,
    // once the account's sizes are known (no menu with nothing in it).
    let tiers = cloudPhoneTiers(store.account?.catalog)
    let deleted = state == .deleted
      ? cloudDeletedComputerFacts(fleetKey: fleetKey, sync: syncService, store: store) ?? .unknown
      : .unknown
    // A kept Mac lane offers the sizes too, so the person can leave the Mac.
    let sizeKey = state == .deleted && context == .chat && !tiers.isEmpty
      ? fleetKey.flatMap { syncService.cloudAccountMachineKey(fleetKey: $0)?.lowercased() }
      : nil
    CloudLaneStateLinesContent(
      state: state,
      showsRestingState: showsRestingState,
      deletingDays: held == nil ? deleting.map { cloudDeletingSoonDays(deletesAt: $0.deletesAt) } : nil,
      held: held,
      deletingSizeLabel: cloudQueueSizeLabel(account: store.account),
      deleted: deleted,
      computer: CloudLaneComputerWords(instance),
      context: context,
      sizePick: sizeKey.map { key in
        CloudNewComputerSizePick(
          tiers: tiers,
          picked: store.newComputerSizes[key],
          pick: { store.pickNewComputerSize(machineKey: key, sizeId: $0) },
          laneSizeId: deleted.laneSizeId,
          words: CloudBalanceWords(store.account),
          leftMilli: store.account?.hoursLeftMilli
        )
      },
      keeping: keeping || deletingHeld,
      keepError: keepError,
      onDismissFailure: {
        if let fleetKey { syncService.clearCloudWakeFailure(fleetKey: fleetKey) }
      },
      onKeep: {
        guard let instanceId = instance?.id else { return }
        keeping = true
        keepError = nil
        Task {
          keepError = await store.keep(instanceId: instanceId, using: syncService)
          keeping = false
          if keepError == nil { ADEHaptics.success() }
        }
      },
      onDeleteHeld: {
        guard let instanceId = instance?.id, let held else { return }
        deletingHeld = true
        keepError = nil
        Task {
          keepError = await store.deleteHeld(instanceId: instanceId, keepLane: held.hasLane, using: syncService)
          deletingHeld = false
          if keepError == nil { ADEHaptics.success() } else { ADEHaptics.error() }
        }
      }
    )
  }
}

/// The drawn part of `CloudLaneStateLines`, from plain values.
struct CloudLaneStateLinesContent: View {
  let state: CloudLaneState?
  /// Asleep and waking take a line; false where the header shows them.
  var showsRestingState = true
  /// Days until the idle cleanup deletes the computer; nil when none is due.
  let deletingDays: Int?
  /// The idle cleanup kept the computer because its save failed: the hold's
  /// words, Keep it and Delete anyway (as the desktop chat's hold banner).
  var held: CloudIdleHeldWords? = nil
  /// The size a message after that delete starts the new computer at ("Small").
  var deletingSizeLabel: String? = nil
  /// What the `.deleted` line says: what happened and what makes the new
  /// computer, or why ADE can't make one.
  var deleted: CloudDeletedComputerFacts = .unknown
  /// The computer's Mac phase and can't-wake sentence; empty on Linux.
  var computer = CloudLaneComputerWords()
  var context: CloudLaneLineContext = .chat
  /// The `.deleted` chat line's size menu for the new computer; nil shows none.
  var sizePick: CloudNewComputerSizePick? = nil
  var keeping = false
  var keepError: String?
  var onDismissFailure: () -> Void = {}
  var onKeep: () -> Void = {}
  var onDeleteHeld: () -> Void = {}
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var whyOpen = false
  @State private var heldWhyOpen = false
  @State private var confirmingDelete = false

  var body: some View {
    VStack(spacing: 6) {
      switch state {
      case .asleep? where computer.unavailable != nil:
        // The server can't wake or send to it now: its sentence, with no wake.
        line(symbol: "exclamationmark.icloud", title: CloudMacWords.unavailableLabel, detail: computer.unavailable ?? CloudMacWords.unavailableSentence)
      case .asleep? where computer.macPhase == .startFailed || computer.macPhase == .driveLost:
        line(
          symbol: "exclamationmark.triangle",
          title: computer.macPhase?.label ?? "",
          detail: computer.macSentence ?? CloudMacWords.stateSentence("stopped") ?? ""
        )
      case .waking? where showsRestingState && computer.macPhase != nil:
        line(
          symbol: "hourglass",
          title: computer.macPhase == .queued ? CloudMacPhase.queued.label : "Starting the Mac",
          detail: computer.macSentence ?? CloudMacWords.stateSentence(computer.macPhase == .queued ? "queued" : "starting") ?? ""
        )
      case .asleep? where showsRestingState && computer.macPhase == .stopping:
        line(
          symbol: "hourglass",
          title: "Stopping the Mac",
          detail: computer.macSentence ?? CloudMacWords.stateSentence("stopping") ?? ""
        )
      case .asleep? where showsRestingState && computer.macPhase != nil:
        line(
          symbol: "stop.circle",
          title: "Mac stopped",
          detail: "You're reading the saved copy. Sending a message starts the Mac again \(CloudMacWords.startWords)."
        )
      case .asleep? where showsRestingState && computer.stopping:
        // On its way to sleep: no wake yet. A message waits on DAEX Cloud and wakes it after.
        line(
          symbol: "moon",
          title: "Going to sleep",
          detail: "You're reading the saved copy. Sending a message wakes this lane's computer."
        )
      case .waking? where showsRestingState:
        CloudComputerWakeBanner(machineName: "your \(Brand.cloudName) computer")
      case .wakeFailed(let message)?:
        CloudComputerWakeFailedBanner(message: message, action: .dismiss(onDismissFailure))
      case .refused(let message)?:
        CloudComputerWakeFailedBanner(message: message, action: .none)
      case .asleep? where showsRestingState:
        line(
          symbol: "moon.zzz",
          title: "Asleep on \(Brand.cloudName)",
          detail: "You're reading the saved copy. Sending a message wakes this lane's computer."
        )
      case .deleted?:
        deletedLine
      case .awake?, .asleep?, .waking?, nil:
        EmptyView()
      }
      if let held {
        heldLine(held)
      } else if let deletingDays {
        deletingSoonLine(days: deletingDays)
      }
    }
  }

  private func line(symbol: String, title: String, detail: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: symbol)
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(ADEColor.textSecondary)
        .frame(width: 18)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(title)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
        Text(detail)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
    }
    .stateLineChrome()
    .accessibilityElement(children: .combine)
    .adeInspectable("CloudLane.State")
  }

  /// The computer was deleted: what happened and what the next message (or
  /// New computer) does, with a "Why?" that opens two lines in place. When
  /// ADE can't make a new computer, the reason instead, in the warning tone.
  private var deletedLine: some View {
    let blocked = deleted.blocked != nil
    return VStack(alignment: .leading, spacing: 8) {
      deletedText(blocked: blocked)
      // Also beside a refusal: a size that can't start now is refused as a new start of it
      // is, and another size may go.
      if let sizePick {
        // Its own control, outside the combined text: VoiceOver reaches it on its own.
        CloudNewComputerSizeMenu(pick: sizePick)
          .padding(.leading, 28)
      }
    }
    .stateLineChrome()
    .adeInspectable(blocked ? "CloudLane.Blocked" : "CloudLane.Deleted")
  }

  private func deletedText(blocked: Bool) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: blocked ? "exclamationmark.icloud" : "icloud.slash")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(blocked ? ADEColor.warning : ADEColor.textSecondary)
        .frame(width: 18)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(deleted.title)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        Text(deleted.detail(context))
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        if !blocked {
          Button {
            if reduceMotion {
              whyOpen.toggle()
            } else {
              withAnimation(.snappy(duration: 0.2)) { whyOpen.toggle() }
            }
          } label: {
            Text("Why?")
              .font(.caption.weight(.semibold))
              .padding(.vertical, 4)
              .contentShape(Rectangle())
          }
          .buttonStyle(.borderless)
          .tint(ADEColor.accent)
          .accessibilityValue(whyOpen ? "Open" : "Closed")
          .adeInspectable("CloudLane.Why")
          if whyOpen {
            Text(deleted.whySentence)
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
              .transition(.opacity)
          }
        }
      }
      Spacer(minLength: 0)
    }
    // One element: the title and what happened, then Why? (activating it
    // opens the two lines, which then read as part of it).
    .accessibilityElement(children: .combine)
  }

  private func heldLine(_ words: CloudIdleHeldWords) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: "exclamationmark.triangle.fill")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(ADEColor.warning)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 6) {
        Text(words.title)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        Text(words.action)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        Button {
          if reduceMotion {
            heldWhyOpen.toggle()
          } else {
            withAnimation(.snappy(duration: 0.2)) { heldWhyOpen.toggle() }
          }
        } label: {
          Text("Why?")
            .font(.caption.weight(.semibold))
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .tint(ADEColor.accent)
        .accessibilityValue(heldWhyOpen ? "Open" : "Closed")
        if heldWhyOpen {
          ForEach(Array(words.why.enumerated()), id: \.offset) { _, line in
            Text(line)
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
          }
          .transition(.opacity)
        }
        if let keepError {
          Text(keepError)
            .font(.caption)
            .foregroundStyle(ADEColor.danger)
            .fixedSize(horizontal: false, vertical: true)
        }
        HStack(spacing: 8) {
          Button(action: onKeep) {
            if keeping { ProgressView().controlSize(.small) } else { Text("Keep it") }
          }
          .buttonStyle(ADEKitButtonStyle())
          .adeInspectable("CloudLane.HeldKeepIt")
          // Delete anyway loses work, so it is always behind one confirm.
          Button(role: .destructive) { confirmingDelete = true } label: {
            Text("Delete anyway")
          }
          .buttonStyle(ADEKitButtonStyle(tone: .crit))
          .adeInspectable("CloudLane.HeldDelete")
        }
        .disabled(keeping)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .stateLineChrome()
    .accessibilityElement(children: .contain)
    .adeInspectable("CloudLane.Held")
    .alert(words.confirmTitle, isPresented: $confirmingDelete) {
      Button(CloudIdleHeldWords.confirmLabel, role: .destructive, action: onDeleteHeld)
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(words.confirmBody)
    }
  }

  private func deletingSoonLine(days: Int) -> some View {
    HStack(alignment: .center, spacing: 10) {
      Image(systemName: "clock.badge.exclamationmark")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(ADEColor.warning)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text("This lane's cloud computer is deleted in \(days) \(days == 1 ? "day" : "days") because it is unused. Its work that isn't on GitHub is saved in \(Brand.cloudName) first, and the lane and its chats stay. Files git ignores, such as .env, aren't saved. After that, your next message makes a new computer\(deletingSizeLabel.map { " at \($0)" } ?? "").")
          .font(.subheadline)
          .foregroundStyle(ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        if let keepError {
          Text(keepError)
            .font(.caption)
            .foregroundStyle(ADEColor.danger)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button(action: onKeep) {
        if keeping { ProgressView().controlSize(.small) } else { Text("Keep it") }
      }
      .buttonStyle(ADEKitButtonStyle())
      .disabled(keeping)
      .adeInspectable("CloudLane.KeepIt")
    }
    .stateLineChrome()
    .accessibilityElement(children: .contain)
    .adeInspectable("CloudLane.DeletingSoon")
  }
}

private extension View {
  /// One state line's glass card, inset from the pane's edges.
  func stateLineChrome() -> some View {
    padding(.horizontal, 14)
      .padding(.vertical, 10)
      .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .padding(.horizontal, 12)
      .padding(.top, 6)
  }
}
