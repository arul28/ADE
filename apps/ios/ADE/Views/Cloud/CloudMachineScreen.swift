import OSLog
import SwiftUI

private let cloudLaneDeleteLog = Logger(subsystem: "com.ade.ios", category: "cloud-lane-delete")

// MARK: - One computer

struct CloudMachineScreen: View {
  @ObservedObject var store: CloudPaneStore
  let instanceId: String
  /// False when opened from the lane's own at-rest screen: its work is the page below.
  var showsOpenWork = true
  /// The page closes when its computer moved and is gone with no new one to
  /// show. False in the book layout's right pane, which picks another computer.
  var pops = true
  /// The new computer this one moved to: the page shows it from then on.
  @State private var movedTo: String?
  @Environment(\.dismiss) private var dismiss

  private var shownId: String { movedTo ?? instanceId }

  /// The shown Mac and its phase while it moves; nil once it settles.
  private var macMovingKey: String? {
    guard let phase = store.machine(shownId)?.macPhase, phase.isMoving else { return nil }
    return "\(shownId)#\(phase)"
  }

  var body: some View {
    ScrollView {
      if let machine = store.machine(shownId) {
        VStack(alignment: .leading, spacing: 16) {
          CloudMachineFacts(store: store, machine: machine)
          if let move = store.move(for: machine.instanceId) {
            CloudMoveCard(store: store, move: move)
          }
          CloudDiskParts(store: store, machine: machine)
          CloudMachineSizeCard(store: store, machine: machine)
          CloudMachineControls(store: store, machine: machine, showsOpenWork: showsOpenWork)
        }
        .padding(16)
      } else if store.phase == .loading {
        ProgressView().frame(maxWidth: .infinity).padding(32)
      } else if let move = store.move(for: shownId), move.state != "failed" {
        // The move deleted this computer and hasn't said it's done yet: its card until it does.
        CloudMoveCard(store: store, move: move)
          .padding(16)
      } else {
        ADESettingsNotice(message: "That computer is gone. It was deleted, or its lane moved to a new one.", tone: .neutral)
          .padding(16)
      }
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .refreshable { await store.reload() }
    .navigationTitle(store.machine(shownId)?.displayName ?? "Computer")
    .navigationBarTitleDisplayMode(.inline)
    .onChange(of: instanceId) { _, _ in movedTo = nil }
    // A Mac on its way up or down (queued, starting, stopping) says when it
    // settles only to a new read: read again while the page is open, a few
    // seconds apart at first, then slower, never past the bound.
    .task(id: macMovingKey) {
      guard macMovingKey != nil else { return }
      for delay in CloudMacWords.movingReadDelays {
        do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) } catch { return }
        guard !Task.isCancelled else { return }
        await store.reload()
        guard store.machine(shownId)?.macPhase?.isMoving == true else { return }
      }
    }
    // Freed or deleted from this page (or elsewhere) while it was open: back to
    // the list, not a page about a computer that is gone. A move goes on to
    // its new computer below first.
    .onChange(of: store.machine(shownId) == nil) { wasGone, gone in
      guard gone, !wasGone, store.phase != .loading, store.endedMove(from: shownId) == nil else { return }
      // A move of this computer deletes it before it says it's done, and its
      // ending reads the lists before it is noted as ended: go on to the new
      // computer when the lists have it, else wait for the move's end below.
      if let move = store.move(for: shownId), move.state != "failed", move.sourceInstanceId == shownId {
        if let target = move.targetInstanceId, store.machine(target) != nil {
          if store.selectedId == shownId { store.selectedId = target }
          movedTo = target
        }
        return
      }
      if pops {
        dismiss()
      } else if store.selectedId == shownId {
        store.selectedId = store.machines.first?.instanceId
      }
    }
    // A move of this computer ended well and the lists read again: go on to
    // the new computer, or back to the list when there is none to show.
    .onChange(of: store.endedMove(from: shownId)?.moveId) { _, moveId in
      guard moveId != nil, let ended = store.endedMove(from: shownId) else { return }
      if let target = ended.targetInstanceId, store.machine(target) != nil {
        if store.selectedId == ended.sourceInstanceId { store.selectedId = target }
        movedTo = target
      } else if store.machine(ended.sourceInstanceId) == nil {
        if pops {
          dismiss()
        } else if store.selectedId == ended.sourceInstanceId {
          store.selectedId = store.machines.first?.instanceId
        }
      }
    }
  }
}

/// A move of a computer to the other kind, as the account server runs it:
/// its one sentence, "Approve the new computer" while the new one waits for
/// the person, Cancel until its copy starts, and the reason when it failed.
/// It reads the move every 5 s only while it is on screen and the move runs.
struct CloudMoveCard: View {
  @ObservedObject var store: CloudPaneStore
  let move: CloudServerMove
  @Environment(\.openURL) private var openURL

  private var failed: Bool { move.state == "failed" }

  private var title: String {
    failed ? "Couldn't move to \(move.kindWords)" : "Moving to \(move.kindWords)"
  }

  private var sentence: String {
    cloudPhoneWords(move.message) ?? (move.isFinished ? "The move ended." : "\(Brand.cloudName) is moving this computer.")
  }

  var body: some View {
    ADEKitCard(title: title, symbol: failed ? "exclamationmark.triangle" : "arrow.left.arrow.right", hint: move.sourceName) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          if !move.isFinished { ProgressView().controlSize(.small) }
          Text(sentence)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        if failed {
          ADESettingsNotice(message: cloudPhoneWords(move.error) ?? "\(Brand.cloudName) couldn't finish the move. The computer stays as it was.", tone: .crit, dismiss: {
            store.dismissMove(move.moveId)
          })
        }
        if move.approval != nil || move.canCancel {
          CloudFlowRow {
            if let url = move.approval {
              Button { ADEHaptics.light(); openURL(url) } label: {
                Label("Approve the new computer", systemImage: "checkmark.shield")
              }
              .buttonStyle(ADEKitButtonStyle(prominent: true))
            }
            if move.canCancel {
              let cancelling = store.cancellingMoves.contains(move.moveId)
              Button { Task { await store.cancelMove(move) } } label: {
                Label(cancelling ? "Cancelling…" : "Cancel the move", systemImage: "xmark")
              }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(cancelling)
            }
          }
        }
      }
    }
    // Keyed on the move's id: a newer read of the same move keeps one follow.
    .task(id: move.isFinished ? nil : move.moveId) {
      guard !move.isFinished else { return }
      await store.followMove(move.moveId)
    }
  }
}

struct CloudMachineFacts: View {
  @ObservedObject var store: CloudPaneStore
  let machine: CloudPhoneMachine
  /// Its live facts from the account server (`GET .../status`), read once
  /// each time the page opens or its state changes; never wakes it. Nil
  /// (no rows) on a server older than the route or any failed read.
  @State private var live: CloudComputerLiveStatus?
  /// The phone's own read carries what this computer costs now (Pricing v3).
  @ObservedObject private var accountStore = AccountCloudStore.shared

  var body: some View {
    let tier = cloudPhoneTier(of: machine, in: store.tiers)
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        ADEKitDot(tone: cloudStateTone(machine), size: 8)
        Text(machine.stateLabel).font(.headline)
        if let mark = cloudMachineMark(machine, idle: store.account?.dueForDeletion.first { $0.instanceId == machine.instanceId }, now: store.now) {
          ADEKitTag(text: mark.text, tone: mark.tone)
        }
      }
      Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
        if let lane = machine.lane {
          fact("Lane", lane.laneName)
          if let origin = lane.projectOrigin { fact("Repository", origin) }
        }
        if machine.isMac {
          fact("Size", cloudMachineLine(machine, tier: nil, now: store.now, words: store.words))
          // Time left on it, as a Linux size says it; the rate's home is the Sizes card.
          if let offer = store.account?.macOffer, let left = store.hoursLeftMilli {
            fact(store.words.title, "Your \(store.words.unit) last \(CloudMacWords.timeAt(offer, leftMilli: left, ad: CloudAdPriceWords(accountStore.account))) on it")
          }
          if let drive = CloudMacWords.driveText(machine.mac) { fact("Drive", drive) }
          if let hint = CloudMacWords.driveSlowWakeHint(machine.mac) { note(hint) }
        } else if let tier {
          fact("Size", "\(tier.label)\(tier.full ? ", full computer" : "") · \(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB")
          // At the price this computer pays now (the ad price while ads are on).
          // A size that uses credits, free now only for its ad window: free in its
          // chats with ads, while a wake from here (no message) pays the full price.
          let priceNow = tier.atComputerPriceNow(cloudPricing(), instanceId: machine.instanceId)
          fact(store.words.title, tier.isFreeOnlyWithAds(now: priceNow)
            ? "Free in chats with ads; a wake from here uses \(store.words.unit)"
            : priceNow.hoursLine(leftMilli: store.hoursLeftMilli, words: store.words))
        } else if let size = machine.size {
          fact("Size", size)
        }
        // Pricing v3: what it costs now while awake, and why it has the full price while ads are on.
        // A Mac's row comes an hour from the server and reads a minute.
        if machine.isAwake, let adWords = CloudAdPriceWords(accountStore.account), let listed = adWords.pricing.computer(machine.instanceId) {
          let price = CloudShownPrice(computer: listed, mac: machine.isMac)
          fact("Price", adWords.priceNow(price))
          if let reason = adWords.reasonLine(price) { note(reason) }
        }
        if let used = machine.usedMilli { fact("Used this period", store.words.amount(used)) }
        let lastRun = cloudLastRun(machine, now: store.now)
        if !lastRun.isEmpty { fact("Last run", lastRun) }
        if machine.pastDue == true { fact("State", "Suspended") }
        if let live, machine.isAwake {
          if let since = live.awakeSince { fact("Awake for", cloudAwakeFor(since, now: store.now)) }
          if let agents = cloudLiveAgentsLine(live.activity, now: store.now) { fact("Agents", agents) }
          if let restarts = live.restarts, restarts > 0 {
            fact("Restarts", "\(restarts) since it woke")
          }
        }
      }
      .font(.subheadline)
      if let unavailable = machine.unavailable, !machine.isAwake {
        ADESettingsNotice(message: unavailable, tone: .warn)
      } else if let phase = machine.macPhase, let sentence = CloudMacWords.sentence(machine.mac, stoppedByYou: store.stoppedByYou.contains(machine.instanceId)) {
        // The server's sentence for where the Mac is, or why its start failed.
        ADESettingsNotice(message: sentence, tone: phase == .startFailed || phase == .driveLost ? .crit : .neutral)
      }
      if machine.isMac, let keeps = store.account?.macOffer?.keeps {
        Text(keeps)
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let live, machine.isAwake, let memory = cloudLiveMemoryWarning(live) {
        ADESettingsNotice(message: memory, tone: .warn)
      }
      if machine.noLane {
        Text("Made before each lane had its own computer. It still counts toward your cloud computers.")
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let full = cloudPhoneWords(machine.diskFull) {
        ADESettingsNotice(message: full, tone: .warn)
      }
    }
    .adeKitCard()
    .task(id: "\(machine.instanceId)#\(machine.state)") {
      guard machine.isAwake else { live = nil; return }
      guard let client = await SyncService.shared?.cloudServerClient() else { live = nil; return }
      // A 404 (an older server) or any other failure: today's facts, no rows added.
      let read = try? await client.computerStatus(instanceId: machine.instanceId)
      guard !Task.isCancelled else { return }
      live = read
    }
  }

  private func fact(_ label: String, _ value: String) -> some View {
    GridRow {
      Text(label).foregroundStyle(ADEColor.textMuted)
      Text(value).foregroundStyle(ADEColor.textPrimary).lineLimit(2).truncationMode(.middle)
    }
  }

  /// A quiet line under the fact above it.
  private func note(_ text: String) -> some View {
    GridRow {
      Color.clear.frame(width: 1, height: 1)
      Text(text).foregroundStyle(ADEColor.textSecondary).fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// "2 h 5 min", "12 min": how long this stretch awake has lasted.
func cloudAwakeFor(_ sinceMs: Double, now: Date) -> String {
  let minutes = max(0, Int((now.timeIntervalSince1970 - sinceMs / 1000) / 60))
  if minutes < 60 { return "\(max(1, minutes)) min" }
  let rest = minutes % 60
  return rest == 0 ? "\(minutes / 60) h" : "\(minutes / 60) h \(rest) min"
}

/// "2 running", else "None · sleeps in ~N min" when it will sleep on its own.
func cloudLiveAgentsLine(_ activity: CloudComputerLiveStatus.Activity?, now: Date) -> String? {
  guard let activity else { return nil }
  if let running = activity.runningAgents, running > 0 { return "\(running) running" }
  if let sleepsAt = activity.sleepsAt {
    let minutes = max(1, Int(((sleepsAt / 1000 - now.timeIntervalSince1970) / 60).rounded(.up)))
    return "None · sleeps in ~\(minutes) min"
  }
  // Busy with no agent: someone used it lately, setup, a command or a timer due soon; the report names none.
  return activity.busy == true ? "None · in use" : nil
}

/// The memory warning to show, or nil when memory is fine or unknown.
func cloudLiveMemoryWarning(_ live: CloudComputerLiveStatus) -> String? {
  if live.outOfMemory == true {
    return "It ran out of memory and restarted. A bigger size gives it more."
  }
  switch live.memory {
  case "critical": return "Its memory is nearly full. A bigger size gives it more."
  case "pressure": return "Its memory is running high."
  default: return nil
  }
}

/// What uses the disk, as the computer last measured itself while awake.
/// ADE doesn't wake it to look. Parts marked safe to clear can be cleared from
/// here (the desktop's Look inside › Clear caches).
struct CloudDiskParts: View {
  @ObservedObject var store: CloudPaneStore
  let machine: CloudPhoneMachine
  @State private var confirmClear = false

  private var clearableGb: Double {
    (machine.diskUsage?.items ?? []).filter { $0.clearable == true }.reduce(0) { $0 + $1.gb }
  }

  private var canClear: Bool {
    clearableGb > 0 && store.canManage && (machine.isAwake || machine.isAsleep)
  }

  var body: some View {
    // A Mac's drive shows in its facts; this card only once the Mac has measured it.
    if machine.resources != nil, !machine.isMac || machine.diskUsage != nil {
      let busy = store.busy.contains(machine.instanceId) || machine.isMoving || store.isMoving(machine.instanceId)
      ADEKitCard(
        title: machine.isMac ? "What uses the drive" : "What uses the disk",
        symbol: "internaldrive",
        hint: machine.diskUsage.map { "Measured \(cloudAgo($0.measuredAt, now: store.now))" }
      ) {
        if let usage = machine.diskUsage, !usage.items.isEmpty {
          VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(usage.items.enumerated()), id: \.offset) { _, part in
              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(part.label).font(.system(size: 13.5)).foregroundStyle(ADEColor.textPrimary).lineLimit(1)
                  if part.clearable == true { ADEKitTag(text: "Safe to clear", tone: .ok) }
                  Spacer(minLength: 4)
                  Text(cloudGb(part.gb)).font(.adeMono(12)).foregroundStyle(ADEColor.textSecondary)
                }
                ADEKitMeter(fraction: usage.totalGb > 0 ? part.gb / usage.totalGb : 0)
              }
            }
            Text("\(cloudGb(usage.totalGb)) used of \(cloudGb(machine.resources?.diskGb ?? 0))\(machine.isAwake ? "" : machine.isMac ? ". Stopped: its last measure." : ". Asleep: its last measure.")")
              .font(.system(size: 12))
              .foregroundStyle(ADEColor.textMuted)
            if canClear {
              Button { confirmClear = true } label: {
                Label("Clear \(cloudGb(clearableGb)) of caches", systemImage: "sparkles")
              }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(busy)
            }
          }
        } else {
          Text("The computer measures its disk while it's awake and idle, at most every few hours. Its first measure shows here then.")
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .confirmationDialog("Clear caches on \(machine.displayName)?", isPresented: $confirmClear, titleVisibility: .visible) {
        Button("Clear caches") { Task { await store.clearCaches(machine) } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("\(machine.isAwake ? "\(Brand.name) deletes" : "\(Brand.name) wakes the computer, then deletes") package and build caches. Repositories, dependencies, images and emulators stay. It measures its disk again when it's next idle.")
      }
    }
  }
}

/// The computer's size: the sizes of its own kind, each with how fast it uses
/// hours (never a price). A change restarts it now, so running chats and
/// terminals stop; their chats are saved first. A size of the other kind
/// (standard ↔ full computer) is a move the account server runs: a new
/// computer, the files copied over, this one deleted. On a server too old for
/// moves it shows why (a move needs ADE on a computer) and stays off.
struct CloudMachineSizeCard: View {
  @ObservedObject var store: CloudPaneStore
  let machine: CloudPhoneMachine
  @State private var ask: CloudPhoneTier?

  var body: some View {
    let tiers = store.tiers
    if store.canManage, machine.allows("resize"), !machine.isMac, let current = cloudPhoneTier(of: machine, in: tiers) {
      let busy = store.busy.contains(machine.instanceId) || machine.isMoving || store.isMoving(machine.instanceId)
      let otherKind = store.movesUnsupported ? tiers.first { $0.type != current.type } : nil
      ADEKitCard(title: "Size", symbol: "cpu", hint: "More CPU and memory use \(store.words.unit) faster.", flush: true) {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(tiers.enumerated()), id: \.element.id) { index, tier in
            if index > 0 { ADESettingsHairline() }
            row(tier, current: current, busy: busy)
          }
          if let otherKind {
            Text(cloudPhoneKindChangeReason(to: otherKind))
              .font(.system(size: 12))
              .foregroundStyle(ADEColor.textMuted)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, ADEKit.inset)
              .padding(.top, 4)
              .padding(.bottom, 12)
          }
        }
      }
      .confirmationDialog(
        confirmTitle(current: current),
        isPresented: Binding(get: { ask != nil }, set: { if !$0 { ask = nil } }),
        titleVisibility: .visible,
        presenting: ask
      ) { tier in
        if tier.type == current.type {
          Button("Change to \(tier.label)") { Task { await store.changeSize(machine, to: tier) } }
        } else {
          Button("Move to \(tier.label)") { Task { await store.startMove(machine, to: tier) } }
        }
        Button("Cancel", role: .cancel) {}
      } message: { tier in
        if tier.type == current.type {
          Text("It restarts on the new size, so running chats and terminals stop. Their chats are saved first. \(rates(current: current, tier: tier))")
        } else {
          Text("\(Brand.name) copies its files to a new computer and deletes this one. Its lane and chats come along. It takes a few minutes and uses \(store.words.unit) on both while it copies. \(rates(current: current, tier: tier))")
        }
      }
    }
  }

  /// "4 credits an hour now → 1 credit an hour on Medium. 418 credits last about 418 h on Medium."
  private func rates(current: CloudPhoneTier, tier: CloudPhoneTier) -> String {
    // Pricing v3: this computer's own price now, and both prices of the new size.
    let pricing = cloudPricing()
    let hours = store.hoursLeftMilli.flatMap { store.words.hoursOn(tier.atPriceNow(pricing), leftMilli: $0) }
    let line = CloudAdPriceWords(AccountCloudStore.shared.account)?
      .changeRates(nowMilli: pricing?.computer(machine.id)?.rateMilli, to: tier, words: store.words)
      ?? store.words.changeRates(from: current.atPriceNow(pricing), to: tier.atPriceNow(pricing))
    return "\(line).\(hours.map { " \($0)" } ?? "")"
  }

  private func confirmTitle(current: CloudPhoneTier) -> String {
    guard let ask else { return "Change \(machine.displayName)?" }
    if ask.type == current.type { return "Change \(machine.displayName) to \(ask.label)?" }
    return "Move \(machine.displayName) to a \(ask.full ? "Full" : "Standard") computer?"
  }

  @ViewBuilder
  private func tierTags(_ tier: CloudPhoneTier, isCurrent: Bool) -> some View {
    if tier.full { ADEKitTag(text: "Full computer") }
    if isCurrent { ADEKitTag(text: "Current", tone: .ok) }
  }

  private func row(_ tier: CloudPhoneTier, current: CloudPhoneTier, busy: Bool) -> some View {
    let isCurrent = tier.id == current.id
    // Time left at each size, at the price paid now (Free's Small with ads: Unlimited).
    let now = tier.atPriceNow(cloudPricing())
    let sameKind = tier.type == current.type
    return Button { ask = tier } label: {
      HStack(spacing: 12) {
        CloudSizeIcon(tierId: tier.id, height: 11)
          .frame(width: 28, height: 28)
          .background(CloudBrandColor.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        VStack(alignment: .leading, spacing: 2) {
          // The name never breaks: its tags go under it when they don't fit
          // beside it, and on a very narrow row the tags stack and the name
          // truncates instead of pushing the rate off the card.
          let name = Text(tier.label).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { name.fixedSize(); HStack(spacing: 6) { tierTags(tier, isCurrent: isCurrent) }.fixedSize() }
            VStack(alignment: .leading, spacing: 4) { name.fixedSize(); HStack(spacing: 6) { tierTags(tier, isCurrent: isCurrent) }.fixedSize() }
            VStack(alignment: .leading, spacing: 4) { name; VStack(alignment: .leading, spacing: 4) { tierTags(tier, isCurrent: isCurrent) } }
          }
          Text("\(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB memory")
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 8)
        Text(tier.isFreeOnlyWithAds(now: now) ? "Free with ads" : store.hoursLeftMilli.map { now.hoursLeftLabel($0) } ?? (now.usesHours ? "Uses \(store.words.unit)" : "Unlimited"))
          .font(.system(size: 13, weight: .semibold))
          .monospacedDigit()
          .foregroundStyle(CloudBrandColor.mark)
          .fixedSize()
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .buttonStyle(ADEKitRowButtonStyle(dimsWhenDisabled: !isCurrent))
    .disabled(isCurrent || (!sameKind && store.movesUnsupported) || busy)
    .accessibilityHint(
      isCurrent ? "Its size now."
        : sameKind ? "\(now.hoursLine(leftMilli: store.hoursLeftMilli, words: store.words)). It restarts on the new size."
        : store.movesUnsupported ? cloudPhoneKindChangeReason(to: tier)
        : "\(now.hoursLine(leftMilli: store.hoursLeftMilli, words: store.words)). \(Brand.name) moves it to a new computer."
    )
  }
}

/// What the phone can do with a computer, with or without a computer of the
/// person's own: open its work (an asleep one opens what ADE Cloud keeps for
/// its lane, with no wake), sleep or wake it, keep it from the idle cleanup,
/// update it, free its computer (the lane stays), delete its lane (the
/// computer goes with it) or a computer that holds no lane, and download the
/// lane's saved work. Its size and caches are the cards above.
struct CloudMachineControls: View {
  @ObservedObject var store: CloudPaneStore
  /// The phone's own account read: a connected machine's copy (`store.account`)
  /// carries that machine's country, so ads are never read from it.
  @ObservedObject private var accountStore = AccountCloudStore.shared
  let machine: CloudPhoneMachine
  /// False when this page was opened from the lane's own at-rest screen.
  var showsOpenWork = true
  @State private var confirmDelete = false
  @State private var confirmFree = false
  @State private var confirmDeleteHeld = false
  @State private var confirmDeleteUnsaved = false
  /// Sleep's question while work runs there (desktop's `confirmCloudSleep`).
  @State private var sleepAsk: CloudSleepQuestion?
  /// Sleep reads what runs on the computer before it asks: its button waits.
  @State private var checkingSleep = false

  private var working: Bool { store.busy.contains(machine.instanceId) }
  private var busy: Bool { working || machine.isMoving || store.isMoving(machine.instanceId) }
  private var idle: CloudPhoneAccount.IdleCleanup? {
    store.account?.dueForDeletion.first { $0.instanceId == machine.instanceId }
  }
  private var heldWords: CloudIdleHeldWords? {
    idle.flatMap { CloudIdleHeldWords($0, now: store.now.timeIntervalSince1970 * 1000) }
  }
  /// Why Wake can't run now (no credits for its full price); nil when it can.
  private var wakeRefusal: String? {
    cloudManualWakeRefusal(accountStore.account ?? store.account, tier: cloudPhoneTier(of: machine, in: store.tiers), isMac: machine.isMac)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ADEEyebrow("Actions")
      CloudFlowRow {
        if showsOpenWork, let key = machine.machineKey {
          if machine.isAwake {
            Button {
              ADEHaptics.light()
              store.syncService.cloudPanePresented = false
              // Opened from Settings the page is in Settings' own stack;
              // closing Settings closes it too, so the work shows.
              store.syncService.settingsPresented = false
              // Opened from a lane's "Manage computer" sheet: it closes too.
              CloudLaneActions.shared.closeAllManage()
              Task { _ = await store.syncService.ensureAccountMachineForNavigation(key) }
            } label: {
              Label("Open its work", systemImage: "arrow.up.forward.app")
            }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .disabled(busy)
          } else if let subject = cloudLaneAtRestSubject(machine: machine, sync: store.syncService) {
            // Asleep: what the account keeps for the lane. Reading never wakes
            // the computer; its own Wake button does.
            NavigationLink {
              CloudLaneAtRestScreen(subject: subject, onAwake: {
                store.syncService.cloudPanePresented = false
                store.syncService.settingsPresented = false
                CloudLaneActions.shared.closeAllManage()
                _ = await store.syncService.ensureAccountMachineForNavigation(key)
              })
            } label: {
              Label("Open its work", systemImage: "arrow.up.forward.app")
            }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
          }
        }
        if store.canManage {
          if idle != nil {
            Button { ADEHaptics.light(); Task { await store.keep(machine) } } label: { Label("Keep it", systemImage: "clock.arrow.circlepath") }
              .buttonStyle(ADEKitButtonStyle(tone: .warn))
              .disabled(busy)
          }
          // Kept because its work isn't saved (ADE-223): delete it anyway, behind one confirm.
          if heldWords != nil {
            Button(role: .destructive) { confirmDeleteHeld = true } label: { Label("Delete anyway", systemImage: "trash") }
              .buttonStyle(ADEKitButtonStyle(tone: .crit))
              .disabled(busy)
          }
          // A Mac starts and stops (its stop keeps only the drive); one the server
          // can't wake now, or whose drive is gone, offers no start.
          if machine.isAwake {
            Button { ADEHaptics.light(); Task { await askSleep() } } label: {
              Label(machine.isMac ? "Stop now" : "Sleep now", systemImage: machine.isMac ? "stop.circle" : "moon")
            }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(busy || checkingSleep)
          } else if machine.isAsleep, machine.unavailable == nil, machine.macPhase != .driveLost, machine.macPhase != .stopping {
            Button { ADEHaptics.light(); Task { await store.wake(machine) } } label: {
              Label(machine.isMac ? "Start" : "Wake", systemImage: machine.isMac ? "play.circle" : "sun.max")
            }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(busy || wakeRefusal != nil)
          }
          if machine.allows("update"), store.serverInstance(machine.instanceId)?.updateBehind == true {
            Button { ADEHaptics.light(); Task { await store.update(machine) } } label: { Label("Update", systemImage: "arrow.triangle.2.circlepath") }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(busy)
          }
          if machine.lane != nil, machine.macPhase != .driveLost {
            Button { confirmFree = true } label: { Label(machine.isMac ? "Delete the Mac" : "Free computer", systemImage: "shippingbox") }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(busy)
          }
          // Its free failed (the work couldn't be pushed): the plain delete,
          // behind one confirm that says the work not on GitHub is lost.
          if heldWords == nil, store.freeFailures[machine.instanceId] != nil {
            Button(role: .destructive) { confirmDeleteUnsaved = true } label: { Label("Delete anyway", systemImage: "trash") }
              .buttonStyle(ADEKitButtonStyle(tone: .crit))
              .disabled(busy)
          }
          if machine.noLane {
            Button(role: .destructive) { confirmDelete = true } label: { Label("Delete computer", systemImage: "trash") }
              .buttonStyle(ADEKitButtonStyle(tone: .crit))
              .disabled(busy)
          }
        }
        // An account delete: no wake, so it works on an asleep computer too.
        if let target = CloudLaneDeleteTarget(machine: machine, onDeleted: { await store.reload() }) {
          Button(role: .destructive) { CloudLaneActions.shared.delete(target) } label: { Label("Delete lane", systemImage: "trash") }
            .buttonStyle(ADEKitButtonStyle(tone: .crit))
            .disabled(busy)
        }
      }
      if store.canManage, machine.isAsleep, let wakeRefusal {
        Text(wakeRefusal)
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
      }
      if working {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("\(Brand.cloudName) is on it. This can take a few minutes.")
            .font(.system(size: 12))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      if let error = store.actionError {
        ADESettingsNotice(message: error, tone: .crit, dismiss: { store.actionError = nil })
      }
      if let lane = machine.lane {
        CloudSavedWorkRow(syncService: store.syncService, laneId: lane.laneId, machineKey: machine.machineKey)
      }
      // The note explains Free computer, so it shows only with that button.
      if machine.noLane || store.canManage {
        Text(machine.noLane
          ? "Deleting it removes everything on its disk for good."
          : machine.isMac
            ? "Keep the lane, delete the Mac and its drive: \(Brand.name) pushes the lane's work to GitHub first. The lane and its chats stay; your next message starts a new Mac."
            : "Free computer pushes the lane's work to GitHub, then removes the computer. The lane and its chats stay; your next message makes a new computer.")
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .alert(sleepAsk?.title ?? "", isPresented: Binding(get: { sleepAsk != nil }, set: { if !$0 { sleepAsk = nil } }), presenting: sleepAsk) { ask in
      Button(ask.confirmLabel) { Task { await store.sleep(machine) } }
      Button("Cancel", role: .cancel) {}
    } message: { ask in
      Text(ask.message)
    }
    .confirmationDialog("Delete \(machine.displayName)?", isPresented: $confirmDelete, titleVisibility: .visible) {
      Button("Delete it", role: .destructive) { Task { await store.deleteComputer(machine) } }
    } message: {
      Text("Everything on its disk is gone for good: repos, lanes, and any work not pushed.")
    }
    .alert(machine.isMac ? "Delete the Mac and its drive without saving?" : "Delete the computer without saving?", isPresented: $confirmDeleteUnsaved) {
      Button(machine.isMac ? "Delete the Mac" : "Delete computer", role: .destructive) { Task { await store.deleteWithoutSaving(machine) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      // The free's own reason first, when it gave one.
      let reason = nonEmptyTrimmed(store.freeFailures[machine.instanceId]).map { $0.last.map(".!?".contains) == true ? $0 : $0 + "." }
        ?? "\(Brand.name) couldn't push the lane's work to GitHub."
      Text("\(reason) The lane and its chats stay, with the work already on GitHub; anything else on the \(machine.isMac ? "drive" : "disk") is gone for good. \(machine.isMac ? "Your next message starts a new Mac." : "Your next message makes a new computer.")")
    }
    .alert(heldWords?.confirmTitle ?? "", isPresented: $confirmDeleteHeld) {
      Button(CloudIdleHeldWords.confirmLabel, role: .destructive) {
        guard let words = heldWords else { return }
        Task { await store.deleteHeld(machine, words: words) }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(heldWords?.confirmBody ?? "")
    }
    .confirmationDialog(
      machine.isMac ? "Delete the Mac of \(machine.displayName) and its drive?" : "Free the computer of \(machine.displayName)?",
      isPresented: $confirmFree,
      titleVisibility: .visible
    ) {
      Button(machine.isMac ? "Delete the Mac" : "Free the computer") { Task { await store.freeComputer(machine) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      if machine.isMac {
        // The desktop's Mac confirm: what costs credits and what is lost.
        Text("\(machine.isAwake ? "\(Brand.name) pushes" : "\(Brand.name) starts the Mac (this uses credits for a few minutes), pushes") the lane's work to its branch on GitHub, then deletes the Mac and its drive. The lane, its chats and the work it pushed stay; anything else on the drive is gone. Your next message starts a new Mac.")
      } else {
        Text("\(Brand.name) pushes its work to GitHub, then removes the computer. The lane and its chats stay. Your next message makes a new computer.")
      }
    }
  }

  /// Sleep (a Mac: Stop now) asks first while chats run there, as every
  /// Sleep does. What runs comes from the computer's status read (an account
  /// call that never wakes it); with no answer it asks anyway.
  private func askSleep() async {
    guard !checkingSleep else { return }
    checkingSleep = true
    defer { checkingSleep = false }
    var running: Int?
    if let client = await store.syncService.cloudServerClient() {
      do {
        running = cloudRunningCount(try await client.computerStatus(instanceId: machine.instanceId))
      } catch {
        CrashReporting.breadcrumb("cloud.machine", message: "status_read_failed", data: ["error": CrashReporting.redactedErrorDescription(error)])
      }
    }
    if let question = cloudSleepQuestion(running: running, mac: machine.isMac) {
      sleepAsk = question
    } else {
      await store.sleep(machine)
    }
  }
}

/// What a dashboard computer's lane needs to open at rest. Nil for a computer
/// with no lane or no machine key.
@MainActor
func cloudLaneAtRestSubject(machine: CloudPhoneMachine, sync: SyncService) -> CloudLaneAtRestSubject? {
  guard let accountKey = machine.machineKey, let lane = machine.lane else { return nil }
  let fleetKey = sync.cloudMachineFleetKeys.first {
    AccountService.shared.machine(forFleetKey: $0)?.machineKey.caseInsensitiveCompare(accountKey) == .orderedSame
  } ?? sync.cloudSavedFleetKey(accountMachineKey: accountKey)
  let instance = sync.cloudServerInstances.first { $0.id == machine.instanceId }
  return CloudLaneAtRestSubject(
    fleetKey: fleetKey,
    accountMachineKey: accountKey,
    laneId: lane.laneId,
    laneName: lane.laneName,
    branchHint: instance?.laneBranch,
    repo: cloudGitHubRepo(origin: lane.projectOrigin) ?? sync.cloudProjectRepo
  )
}

/// `github.com/owner/repo` as a repository GitHub can be read from.
func cloudGitHubRepo(origin: String?) -> GitHubDirectRepoRef? {
  guard let origin else { return nil }
  let parts = origin.lowercased().split(separator: "/").map(String.init)
  guard parts.count == 3, parts[0] == "github.com" else { return nil }
  return GitHubDirectRepoRef(owner: parts[1], name: parts[2])
}

/// "Get this lane's work" on the phone: the lane's saved work at rest, as a
/// patch to share or save (`laneBackups.ts`). It needs no wake and no hours,
/// so it works at 0 hours, and from the account alone, so it still works once
/// the lane's computer was deleted. One read when it shows; nothing shows
/// with no saved work.
struct CloudSavedWorkRow: View {
  let syncService: SyncService
  let laneId: String
  /// The computer whose lane this shows (account machine key): its own
  /// backup wins over another computer's copy of the same lane.
  var machineKey: String? = nil
  /// In its own card (a lane's page); bare inside another card.
  var framed = false
  @State private var backup: CloudLaneBackupRow?

  var body: some View {
    Group {
      if let backup {
        if framed {
          ADEKitCard(title: "Saved work", symbol: "arrow.down.doc") {
            CloudSavedWorkDownload(syncService: syncService, backup: backup)
          }
        } else {
          CloudSavedWorkDownload(syncService: syncService, backup: backup)
        }
      }
    }
    .task(id: laneId) { await load() }
  }

  private func load() async {
    guard let client = await syncService.cloudServerClient() else { return }
    let rows = (try? await client.laneBackups(laneId: laneId))?.filter { $0.laneId == laneId } ?? []
    let own = machineKey.map { key in rows.filter { $0.machineKey.lowercased() == key.lowercased() } } ?? []
    backup = (own.isEmpty ? rows : own).max { $0.savedAt < $1.savedAt }
  }
}

/// One saved lane work: what it holds, and its download as a patch.
struct CloudSavedWorkDownload: View {
  let syncService: SyncService
  let backup: CloudLaneBackupRow
  @State private var file: URL?
  @State private var loading = false
  @State private var failure: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(backup.sentence)
        .font(.system(size: 12))
        .foregroundStyle(ADEColor.textMuted)
        .fixedSize(horizontal: false, vertical: true)
      if let file {
        ShareLink(item: file) { Label("Share the patch", systemImage: "square.and.arrow.up") }
          .buttonStyle(ADEKitButtonStyle())
      } else if backup.patchParts > 0 {
        Button {
          Task { await download() }
        } label: {
          Label(loading ? "Downloading…" : "Download saved work", systemImage: "arrow.down.doc")
        }
        .buttonStyle(ADEKitButtonStyle())
        .disabled(loading)
      }
      if let failure {
        Text(failure).font(.system(size: 12)).foregroundStyle(ADEColor.textMuted)
      }
    }
    // The downloaded patch is a copy of the person's code: it leaves the phone with the row.
    .onDisappear {
      if let file { try? FileManager.default.removeItem(at: file) }
      file = nil
    }
  }

  private func download() async {
    guard let client = await syncService.cloudServerClient() else {
      failure = "Sign in to \(Brand.name) to download this lane's work."
      return
    }
    loading = true
    defer { loading = false }
    do {
      file = try await client.laneBackupPatchFile(backup)
      failure = nil
    } catch {
      failure = "\(Brand.name) couldn't download this lane's work. Try again in a moment."
    }
  }
}

/// The dashboard's "Saved lane work": what ADE Cloud keeps for lanes whose
/// computer is gone (`GET /cloud/backups`), each with its download and its
/// delete. One read when the page shows, its computers change or it is
/// pulled to refresh.
struct CloudSavedLaneWorkCard: View {
  @ObservedObject var store: CloudPaneStore
  @ObservedObject private var cloudStore = AccountCloudStore.shared
  @State private var backups: [CloudLaneBackupRow] = []
  /// The last read failed: a notice with a retry, not an empty page.
  @State private var loadFailed = false
  @State private var forgetAsk: CloudLaneBackupRow?
  @State private var forgetting: String?

  /// Backups whose machine key no computer of the account holds now.
  private var withoutComputer: [CloudLaneBackupRow] {
    let live = Set(
      (store.machines.compactMap(\.machineKey) + store.syncService.cloudServerInstances.compactMap(\.machineKey))
        .map { $0.lowercased() }
    )
    return backups.filter { !live.contains($0.machineKey.lowercased()) }.sorted { $0.savedAt > $1.savedAt }
  }

  private func name(_ backup: CloudLaneBackupRow) -> String {
    nonEmptyTrimmed(backup.laneName)
      ?? cloudStore.lanesWithoutComputer.first { $0.laneId == backup.laneId }?.laneName
      ?? nonEmptyTrimmed(backup.branchRef)
      ?? "Cloud lane"
  }

  var body: some View {
    let rows = withoutComputer
    Group {
      if loadFailed, rows.isEmpty {
        ADESettingsNotice(message: "Couldn't read your saved lane work.", actionTitle: "Try again") {
          Task { await load() }
        }
      } else if !rows.isEmpty {
        ADEKitCard(title: "Saved lane work", symbol: "arrow.down.doc", count: "\(rows.count)", hint: "Lanes whose computer is gone") {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(rows) { backup in
              VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                  Text(name(backup))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(ADEColor.textPrimary)
                    .lineLimit(1)
                  Spacer(minLength: 4)
                  Button(role: .destructive) { forgetAsk = backup } label: {
                    if forgetting == backup.id { ProgressView().controlSize(.small) } else { Image(systemName: "trash") }
                  }
                  .buttonStyle(.plain)
                  .foregroundStyle(ADEColor.danger)
                  .disabled(forgetting != nil)
                  .accessibilityLabel("Delete the saved work of \(name(backup))")
                }
                CloudSavedWorkDownload(syncService: store.syncService, backup: backup)
              }
              if backup.id != rows.last?.id { Divider().opacity(0.5) }
            }
          }
        }
      }
    }
    .task(id: ReadKey(machineIds: store.machines.map(\.instanceId), refreshes: store.refreshes)) { await load() }
    .confirmationDialog(
      "Delete the saved work of \(forgetAsk.map(name) ?? "this lane")?",
      isPresented: Binding(get: { forgetAsk != nil }, set: { if !$0 { forgetAsk = nil } }),
      titleVisibility: .visible,
      presenting: forgetAsk
    ) { backup in
      Button("Delete saved work", role: .destructive) { Task { await forget(backup) } }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("\(Brand.cloudName)'s copy of this work is gone for good. Download it first if you need it.")
    }
  }

  private struct ReadKey: Equatable {
    let machineIds: [String]
    let refreshes: Int
  }

  private func load() async {
    guard let client = await store.syncService.cloudServerClient() else { return }
    do {
      backups = try await client.allLaneBackups()
      loadFailed = false
    } catch {
      // A cancelled read was replaced by a newer one.
      if !Task.isCancelled { loadFailed = true }
    }
  }

  private func forget(_ backup: CloudLaneBackupRow) async {
    let laneName = name(backup)
    guard let client = await store.syncService.cloudServerClient() else {
      CloudLaneActions.shared.toast = ADEToastMessage(text: "Couldn't delete the saved work", kind: .failure, detail: "Sign in to \(Brand.name), then try again.")
      return
    }
    forgetting = backup.id
    defer { forgetting = nil }
    do {
      try await client.forgetLaneBackup(backup)
      backups.removeAll { $0.id == backup.id }
      ADEHaptics.success()
      CloudLaneActions.shared.toast = ADEToastMessage(text: "Deleted the saved work of \(laneName)")
    } catch CloudServerClient.Failure.server(let status, _) where status == 409 {
      ADEHaptics.error()
      CloudLaneActions.shared.toast = ADEToastMessage(
        text: "Kept the saved work of \(laneName)",
        kind: .failure,
        detail: "Its computer still has this work. Delete the lane to remove it."
      )
    } catch {
      ADEHaptics.error()
      CloudLaneActions.shared.toast = ADEToastMessage(text: "Couldn't delete the saved work", kind: .failure, detail: cloudServerFailureMessage(error))
    }
  }
}

// MARK: - Deleting a cloud lane

/// One cloud lane's account delete: its computer goes, and the lane, its
/// saved work and its chats with it. No wake.
struct CloudLaneDeleteTarget: Identifiable {
  let instanceId: String
  /// The account machine key its saved chats are under.
  let accountMachineKey: String?
  /// The lane's own id on its computer.
  let laneId: String
  let laneName: String
  /// Whether its computer last read work that isn't on GitHub; nil before its first read.
  let unpushed: Bool?
  /// Runs after a delete that worked (a list read, a screen closing).
  var onDeleted: (@MainActor () async -> Void)?

  var id: String { instanceId }
}

extension CloudLaneDeleteTarget {
  /// The delete of a dashboard computer's lane. Nil for a computer with no lane.
  init?(machine: CloudPhoneMachine, onDeleted: (@MainActor () async -> Void)? = nil) {
    guard let lane = machine.lane else { return nil }
    self.init(
      instanceId: machine.instanceId,
      accountMachineKey: machine.machineKey,
      laneId: lane.laneId,
      laneName: lane.laneName,
      unpushed: machine.laneWork?.unpushed,
      onDeleted: onDeleted
    )
  }
}

/// The "Manage computer" page of a cloud lane, opened from a lane menu.
struct CloudComputerManageTarget: Identifiable, Equatable {
  let instanceId: String
  var showsOpenWork = true
  var id: String { instanceId }
}

/// Where a cloud lane's delete and its computer's page open from, and where
/// their result shows as a toast. Any screen asks; the frontmost host (the
/// app's root, or a sheet that hosts with `cloudLaneActionsHost()`) presents.
/// Nothing polls: each ask sets one value and the sheet clears it.
@MainActor
final class CloudLaneActions: ObservableObject {
  static let shared = CloudLaneActions()

  @Published private(set) var deleteTarget: CloudLaneDeleteTarget?
  /// Each host's "Manage computer" sheet. One per host, so a computer page
  /// asked from inside another one opens over it and the first stays open.
  @Published private(set) var manageTargets: [UUID: CloudComputerManageTarget] = [:]
  /// The result of a delete; the frontmost host shows it.
  @Published var toast: ADEToastMessage?
  /// Hosts on screen, the frontmost last.
  @Published private(set) var hosts: [UUID] = []
  private var deletePresenter: UUID?
  /// The computer-limit card (`computer_limit`), on the host frontmost when it was asked.
  @Published private(set) var computerLimit: CloudComputerLimit?
  private var limitPresenter: UUID?
  /// Computers the limit card is freeing or deleting now (a free takes
  /// minutes; the card may close meanwhile). Only `freeUp` and
  /// `deleteComputerWithoutLane` (CloudComputerLimitSheet.swift) write it,
  /// through `markFreeing`.
  @Published private(set) var freeing: Set<String> = []

  /// Marks a computer the limit card is freeing (`on`), or done with.
  func markFreeing(_ instanceId: String, _ on: Bool) {
    if on { freeing.insert(instanceId) } else { freeing.remove(instanceId) }
  }

  /// Asks before deleting a cloud lane. `fromMenu`: a context menu is still
  /// closing, and a sheet presented into that is dropped.
  func delete(_ target: CloudLaneDeleteTarget, fromMenu: Bool = false) {
    present(fromMenu) { [self] in
      deletePresenter = hosts.last
      deleteTarget = target
    }
  }

  func manageComputer(instanceId: String, showsOpenWork: Bool = true, fromMenu: Bool = false) {
    present(fromMenu) { [self] in
      guard let host = hosts.last else { return }
      manageTargets[host] = CloudComputerManageTarget(instanceId: instanceId, showsOpenWork: showsOpenWork)
    }
  }

  private func present(_ fromMenu: Bool, _ show: @escaping @MainActor () -> Void) {
    guard fromMenu else { return show() }
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(450))
      show()
    }
  }

  /// Every cloud computer of the plan is taken (a refused new lane, chat or
  /// message): one card with the ways out. A second refusal replaces it.
  func showComputerLimit(_ limit: CloudComputerLimit) {
    limitPresenter = hosts.last
    computerLimit = limit
  }

  func computerLimit(for host: UUID) -> CloudComputerLimit? { limitPresenter == host ? computerLimit : nil }

  func closeComputerLimit() {
    computerLimit = nil
    limitPresenter = nil
  }

  func deleteTarget(for host: UUID) -> CloudLaneDeleteTarget? { deletePresenter == host ? deleteTarget : nil }
  func manageTarget(for host: UUID) -> CloudComputerManageTarget? { manageTargets[host] }

  func closeDelete() {
    deleteTarget = nil
    deletePresenter = nil
  }

  func closeManage(host: UUID) {
    manageTargets[host] = nil
  }

  /// Every computer page closes: the person opened a lane's work, which
  /// shows under them.
  func closeAllManage() {
    manageTargets.removeAll()
  }

  /// A deleted lane's computer pages have nothing left to show: they close too.
  func deleted(instanceId: String) {
    closeDelete()
    manageTargets = manageTargets.filter { $0.value.instanceId != instanceId }
  }

  func attach(_ host: UUID) {
    hosts.removeAll { $0 == host }
    hosts.append(host)
  }

  func detach(_ host: UUID) {
    hosts.removeAll { $0 == host }
    if limitPresenter == host { closeComputerLimit() }
    // A host gone from screen leaves no sheet waiting to reopen.
    manageTargets[host] = nil
  }
}

private struct CloudLaneActionsHost: ViewModifier {
  @ObservedObject private var actions = CloudLaneActions.shared
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .sheet(item: Binding(
        get: { actions.manageTarget(for: id) },
        set: { if $0 == nil { actions.closeManage(host: id) } }
      )) { target in
        CloudLaneManageSheet(syncService: SyncMenuSafePublisher.shared.service, instanceId: target.instanceId, showsOpenWork: target.showsOpenWork)
      }
      .sheet(item: Binding(
        get: { actions.deleteTarget(for: id) },
        set: { if $0 == nil { actions.closeDelete() } }
      )) { target in
        CloudLaneDeleteSheet(target: target)
      }
      .sheet(item: Binding(
        get: { actions.computerLimit(for: id) },
        set: { if $0 == nil { actions.closeComputerLimit() } }
      )) { limit in
        CloudComputerLimitSheet(limit: limit)
      }
      .adeToast(Binding(
        get: { actions.hosts.last == id ? actions.toast : nil },
        set: { if $0 == nil { actions.toast = nil } }
      ))
      .onAppear { actions.attach(id) }
      .onDisappear { actions.detach(id) }
  }
}

extension View {
  /// Presents a cloud lane's delete and its computer's page when this is the
  /// frontmost host, and shows their results as toasts. The app's root hosts;
  /// so does each sheet a cloud lane's delete can be asked from.
  func cloudLaneActionsHost() -> some View {
    modifier(CloudLaneActionsHost())
  }
}

/// The steps of a cloud lane's account delete once the person (or a checked
/// lane move) decided it: the computer goes, then its row on the account,
/// then the lane's saved chats. No wake and no work check. The delete sheet
/// and the move after a lane moved off ADE Cloud both run it; the move
/// deletes only the saved copies of the chats that moved (`onlyChats`).
enum CloudLaneComputerDelete {
  struct Outcome {
    /// Why the computer is still there; nil when it is gone.
    let failure: String?
    /// The computer is gone but some of its saved chats are not.
    let chatsLeft: Bool
    /// Nothing broke: the computer was used or woke since its work was read
    /// (`CloudRefusalCode.deleteWaits`), so it stays and the person checks
    /// again. `failure` holds the server's sentence.
    var checkAgain = false
  }

  @MainActor
  static func run(
    client: CloudServerClient,
    instanceId: String,
    accountMachineKey: String?,
    laneId: String,
    onlyChats: Set<String>? = nil,
    onlyIfRestedAt: Double? = nil,
    sync: SyncService
  ) async -> Outcome {
    do {
      // Waits until ADE Cloud confirms the computer is gone.
      // A move (`onlyChats != nil`) keeps unmoved chats on the server and deletes only the moved ones below.
      guard try await client.deleteInstanceConfirmed(instanceId, keepChats: onlyChats != nil, onlyIfRestedAt: onlyIfRestedAt) else {
        return Outcome(failure: "\(Brand.cloudName) took the delete but the computer is still there. Check again in a minute; if it stays, delete it again.", chatsLeft: true)
      }
    } catch CloudServerClient.Failure.refused(let code, let message) where CloudRefusalCode.deleteWaits.contains(code) {
      return Outcome(failure: message, chatsLeft: true, checkAgain: true)
    } catch {
      return Outcome(failure: cloudServerFailureMessage(error), chatsLeft: true)
    }
    // The account server takes a deleted computer off the account's machines
    // itself (else the lane stays in Lanes and Work from the machine list).
    // Drop this phone's copy of the row and read the list again.
    let account = AccountService.shared
    if let key = accountMachineKey {
      account.dropMachineLocally(machineKey: key)
    }
    await account.loadMachines()
    // The chats go after the computer, so a last saved part can't bring one back.
    // No machine key: its saved chats can't be named, so none were deleted.
    var chatsLeft = accountMachineKey == nil
    if let machineKey = accountMachineKey {
      if let onlyChats {
        // A move: the chats it left (Done, archived, another surface) stay
        // readable from ADE Cloud. Its chats are all under this key.
        for chatId in onlyChats.sorted() {
          do {
            try await client.deleteSavedChat(machineKey: machineKey, chatId: chatId)
          } catch {
            chatsLeft = true
          }
        }
      } else {
        do {
          try await client.deleteSavedChats(machineKey: machineKey, laneId: laneId)
        } catch {
          chatsLeft = true
        }
      }
    }
    // The lists drop the lane and its chats now (after a move, only the chats
    // it carried); an older read can't bring them back.
    sync.noteCloudLaneDeleted(laneId, onlyChats: onlyChats, machineKey: accountMachineKey)
    return Outcome(failure: nil, chatsLeft: chatsLeft)
  }
}

/// "Delete <lane>?": the account delete of a cloud lane, the desktop's
/// `deleteCloudLane.tsx` on the phone. It deletes the lane's computer through
/// the account server (no wake, so it works on an asleep computer too), then
/// the lane's saved chats. When the lane's work may not all be on GitHub it
/// warns, with the saved work's download in the sheet.
struct CloudLaneDeleteSheet: View {
  let target: CloudLaneDeleteTarget
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var deleting = false
  /// Why the last delete didn't go through; it stays in the sheet, not only in a toast.
  @State private var failure: String?
  /// The computer as the sheet read it when it opened: the work it warns
  /// about and the rest the delete sends (`savedRestStamp`), from one read so
  /// they can't disagree. The delete goes only while the computer still rests
  /// from that read, so work added since, from any device, can't go unseen.
  /// Nil until the read answers; Delete waits for it.
  @State private var opened: OpenedRead?

  struct OpenedRead {
    let unpushed: Bool?
    let restedAt: Double?
  }

  /// The work the sheet warns about: the opening read's, else (that read
  /// failed or hasn't answered) the list's.
  private var unpushed: Bool? {
    if let opened { return opened.unpushed }
    return target.unpushed
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if let failure {
            ADESettingsNotice(message: failure, tone: .crit, dismiss: { self.failure = nil })
          }
          Text("\(Brand.name) deletes the lane, its computer and its chats.")
            .font(.subheadline)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          if unpushed != false {
            ADESettingsNotice(
              message: unpushed == true
                ? "This lane has work that isn't on GitHub. Deleting the lane deletes \(Brand.cloudName)'s saved copy too."
                : "\(Brand.name) can't tell whether all of this lane's work is on GitHub. Deleting the lane deletes \(Brand.cloudName)'s saved copy too.",
              tone: .warn
            )
            CloudSavedWorkRow(syncService: syncService, laneId: target.laneId, machineKey: target.accountMachineKey)
          }
          Button(role: .destructive) {
            Task { await delete() }
          } label: {
            if deleting {
              HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Deleting…")
              }
            } else {
              Label("Delete lane", systemImage: "trash")
            }
          }
          .buttonStyle(ADEKitButtonStyle(tone: .crit, wide: true))
          .disabled(deleting || opened == nil)
          .adeInspectable("CloudLane.Delete.Confirm")
        }
        .padding(16)
      }
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle("Delete \(target.laneName)?")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { CloudLaneActions.shared.closeDelete() }
            .disabled(deleting)
        }
      }
    }
    .presentationDetents([.medium, .large])
    .interactiveDismissDisabled(deleting)
    // One read as the sheet opens: what the person looks at is that rest's work.
    .task {
      if opened == nil { opened = await readOpened() }
    }
    // A failure shows here, over the sheet that stays open.
    .cloudLaneActionsHost()
  }

  /// The computer's work and rest as the sheet opened, with no wake. A read
  /// that failed keeps the list's work and sends no stamp (the delete then
  /// goes as before); an awake computer, or one whose work isn't all saved,
  /// has no stamp either.
  private func readOpened() async -> OpenedRead {
    guard let client = await syncService.cloudServerClient(),
          let instance = try? await client.instance(target.instanceId)
    else { return OpenedRead(unpushed: target.unpushed, restedAt: nil) }
    return OpenedRead(unpushed: instance.laneWork?.unpushed, restedAt: instance.savedRestStamp)
  }

  private func delete() async {
    guard !deleting else { return }
    // Set before the client read, which can wait on a token refresh: a
    // second tap or a Cancel meanwhile does nothing.
    deleting = true
    defer { deleting = false }
    let actions = CloudLaneActions.shared
    guard let client = await syncService.cloudServerClient() else {
      ADEHaptics.error()
      actions.toast = ADEToastMessage(text: "Couldn't delete \(target.laneName)", kind: .failure, detail: "Sign in to \(Brand.name), then try again.")
      return
    }
    func fail(_ why: String) {
      ADEHaptics.error()
      failure = why
      actions.toast = ADEToastMessage(text: "Couldn't delete \(target.laneName)", kind: .failure, detail: why)
    }
    failure = nil
    // The server answers "not found" both for a computer already gone and for
    // one on another account; only the first is a delete that worked.
    do {
      _ = try await client.instance(target.instanceId)
    } catch CloudServerClient.Failure.noAccess {
      if (try? await client.instances())?.contains(where: { $0.id == target.instanceId && !$0.isGone }) != true {
        fail("This computer isn't on the \(Brand.name) account this phone is signed in to, so \(Brand.name) can't delete it from here. Sign in with the account that owns it, then try again.")
        return
      }
    } catch {
      // A read that didn't answer: the delete below says whether it worked.
    }
    let outcome = await CloudLaneComputerDelete.run(
      client: client,
      instanceId: target.instanceId,
      accountMachineKey: target.accountMachineKey,
      laneId: target.laneId,
      onlyIfRestedAt: opened?.restedAt,
      sync: syncService
    )
    if outcome.checkAgain {
      // Used or woken since its work was read: nothing broke and nothing was
      // deleted. A plain notice; the sheet closes, and opening it again reads
      // the work again.
      actions.closeDelete()
      actions.toast = ADEToastMessage(
        text: "\(target.laneName) isn't deleted",
        kind: .info,
        detail: outcome.failure ?? "This computer was used after \(Brand.name) checked its work. Check again, then delete."
      )
      await syncService.refreshCloudServerInstances()
      return
    }
    if let why = outcome.failure {
      fail(why)
      return
    }
    let chatsLeft = outcome.chatsLeft
    ADEHaptics.success()
    actions.deleted(instanceId: target.instanceId)
    actions.toast = ADEToastMessage(
      text: "Deleted \(target.laneName)",
      kind: chatsLeft ? .info : .success,
      detail: chatsLeft
        ? "The lane and its computer are gone. \(Brand.name) couldn't delete all its chats; remove the rest in Work."
        : "The lane, its computer and its chats are gone."
    )
    await syncService.refreshCloudServerInstances()
    await target.onDeleted?()
  }
}

struct CloudMachineChips: View {
  @ObservedObject var store: CloudPaneStore

  var body: some View {
    CloudFlowRow {
      ForEach(store.machines) { machine in
        Button {
          ADEHaptics.light()
          store.selectedId = machine.instanceId
        } label: {
          HStack(spacing: 6) {
            ADEKitDot(tone: cloudStateTone(machine))
            Text(machine.displayName).lineLimit(1)
          }
          .font(.subheadline)
          .padding(.horizontal, 12)
          .frame(minHeight: 44)
          .background(Capsule().fill(store.selected?.instanceId == machine.instanceId ? ADEColor.accent.opacity(0.16) : ADEKit.surface))
          .overlay(Capsule().stroke(ADEKit.edge))
        }
        .buttonStyle(.plain)
      }
    }
  }
}

struct CloudPickPrompt: View {
  var body: some View {
    VStack(spacing: 10) {
      Image(systemName: "cloud").font(.system(size: 30)).foregroundStyle(ADEColor.textMuted)
      Text("Pick a lane or computer").font(.headline)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(ADEColor.pageBackground.ignoresSafeArea())
  }
}

/// Wraps its children onto as many rows as they need.
struct CloudFlowRow: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x > 0 && x + size.width > width {
        y += rowHeight + spacing
        x = 0
        rowHeight = 0
      }
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
      widest = max(widest, x - spacing)
    }
    return CGSize(width: proposal.width ?? widest, height: y + rowHeight)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x > bounds.minX && x + size.width > bounds.maxX {
        y += rowHeight + spacing
        x = bounds.minX
        rowHeight = 0
      }
      view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
    }
  }
}
