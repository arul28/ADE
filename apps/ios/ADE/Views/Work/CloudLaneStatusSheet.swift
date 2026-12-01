import SwiftUI

// A cloud lane's computer in a chat's header: the state button, the status
// sheet it opens, and Sleep with its question. Reading it never wakes the
// computer; only its actions do.

// MARK: - Sleep, as every place on the phone asks it

/// What runs where a Sleep was asked for: chats, or the CLI session whose header asked.
enum CloudSleepRunning: Equatable { case chats, session }

/// The question before a Sleep (a Mac: Stop now), desktop's `confirmCloudSleep`
/// in its short form: what stops, nothing else. No lane name in it.
struct CloudSleepQuestion: Equatable, Identifiable {
  let title: String
  let message: String
  let confirmLabel: String
  var id: String { "\(title)|\(message)" }
}

/// Nil when nothing runs there: the Sleep goes without a question. `running`
/// nil: the phone couldn't read what runs (no status answer), so it asks
/// anyway, in words that don't claim a count.
func cloudSleepQuestion(running: Int?, what: CloudSleepRunning = .chats, mac: Bool) -> CloudSleepQuestion? {
  if let running, running <= 0 { return nil }
  let message: String
  if what == .session {
    message = "This session stops."
  } else if let running {
    message = running == 1 ? "1 chat is running. It stops." : "\(running) chats are running. They stop."
  } else {
    message = "Running chats stop."
  }
  return CloudSleepQuestion(
    title: mac ? "Stop this Mac?" : "Sleep this computer?",
    message: message,
    confirmLabel: mac ? "Stop" : "Sleep"
  )
}

/// How many chats run on a computer, from its status read (`activity`, the
/// server's read of the computer): nil when the read gave no answer.
func cloudRunningCount(_ live: CloudComputerLiveStatus?) -> Int? {
  guard let activity = live?.activity else { return nil }
  let agents = max(0, activity.runningAgents ?? 0)
  return activity.busy == true ? max(1, agents) : agents
}

/// The lane status sheet's reads: the computer's status and the account's
/// moves, both account calls that never wake it. Live by default; a fixture
/// injects seeded answers (`CloudLaneStatusFixture`).
struct CloudLaneStatusReader {
  struct Calls {
    var status: @MainActor (_ instanceId: String) async throws -> CloudComputerLiveStatus
    var moves: @MainActor () async throws -> [CloudServerMove]
  }

  /// This open's calls; nil when the phone has no account client.
  var calls: @MainActor (SyncService) async -> Calls?

  static let live = CloudLaneStatusReader { sync in
    sync.refreshCloudServerIfStale()
    guard let client = await sync.cloudServerClient() else { return nil }
    return Calls(
      status: { try await client.computerStatus(instanceId: $0) },
      moves: { try await client.moves() }
    )
  }
}

private struct CloudLaneStatusReaderKey: EnvironmentKey {
  static let defaultValue = CloudLaneStatusReader.live
}

extension EnvironmentValues {
  var cloudLaneStatusReader: CloudLaneStatusReader {
    get { self[CloudLaneStatusReaderKey.self] }
    set { self[CloudLaneStatusReaderKey.self] = newValue }
  }
}

/// The Sleeps this phone asked from a cloud button, by instance id, while
/// they run: the button reads going to sleep from the tap, with no second
/// Sleep. An account call by the computer's id, no machine pin, the same
/// route the machine page's Sleep uses (`POST /cloud/instances/:id/sleep`).
@MainActor
final class CloudLaneSleepRequests: ObservableObject {
  static let shared = CloudLaneSleepRequests()
  @Published private(set) var asked: Set<String> = []

  func isAsked(_ instanceId: String?) -> Bool {
    instanceId.map { asked.contains($0) } ?? false
  }

  /// Sleeps (a Mac: stops) the computer, says how it went in a toast, then
  /// reads the account's computers again so every mark moves.
  func sleep(instanceId: String, name: String, mac: Bool, using sync: SyncService) async {
    guard !asked.contains(instanceId) else { return }
    asked.insert(instanceId)
    defer { asked.remove(instanceId) }
    let actions = CloudLaneActions.shared
    let failed = mac ? "Couldn't stop \(name)'s Mac" : "Couldn't put \(name)'s computer to sleep"
    guard let client = await sync.cloudServerClient() else {
      ADEHaptics.error()
      actions.toast = ADEToastMessage(text: failed, kind: .failure, detail: "Sign in to \(Brand.name), then try again.")
      return
    }
    do {
      try await client.sleep(instanceId: instanceId)
      ADEHaptics.success()
      actions.toast = ADEToastMessage(text: mac ? "\(name)'s Mac is stopping. Its drive is saved." : "\(name)'s computer is going to sleep.", kind: .info)
    } catch {
      CrashReporting.breadcrumb("cloud.lane_status", message: "sleep_failed", data: ["error": CrashReporting.redactedErrorDescription(error)])
      ADEHaptics.error()
      actions.toast = ADEToastMessage(text: failed, kind: .failure, detail: cloudPhoneWords(cloudServerFailureMessage(error)) ?? "\(Brand.cloudName) couldn't do that.")
    }
    await sync.refreshCloudServerInstances()
  }
}

/// A cloud lane's computer in a chat's or terminal's header, as the desktop
/// header's cloud button shows it: its mark says awake, asleep, waking, going
/// to sleep or needs a look, with a warning dot while the idle cleanup plans
/// to delete it. A tap opens `CloudLaneStatusSheet`. Reading it never wakes
/// anything; a failed wake, a refusal or a deleted computer stay lines at the
/// top (`CloudLaneStateLines`), so this shows nothing for those, except in a
/// terminal, where no such lines show.
struct CloudLaneHeaderStateButton: View {
  let fleetKey: String?
  /// On the side rail's toolbar (a labelled item), not the glass header.
  var inToolbar = false
  /// In a terminal's top bar: a message there doesn't wake the computer, and
  /// no state lines show a failed wake or a refusal, so the button does.
  var inTerminal = false
  /// This chat's turn runs now, so Sleep asks first. Nil: the caller can't
  /// tell; the computer's status read decides, and with no answer it asks.
  var turnRunning: Bool? = nil
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  @ObservedObject private var sleeps = CloudLaneSleepRequests.shared
  @State private var open = false
  private var syncService: SyncService { syncPublishes.service }

  private struct Shown {
    let word: String
    let symbol: String
    let dim: Bool
    let mac: Bool
    /// An awake Linux computer: the brand's cloud, its window lit.
    var lit = false
    /// The server's sentence for a failed wake or a refusal (terminal only).
    var problem: String? = nil
    var retry = false
  }

  private var shown: Shown? {
    let state = cloudLaneState(fleetKey: fleetKey, sync: syncService, store: store)
    let instance = syncService.cloudServerInstance(fleetKey: fleetKey)
    let computer = CloudLaneComputerWords(instance)
    let mac = computer.macPhase != nil
    if inTerminal {
      switch state {
      case .wakeFailed(let message)?:
        return Shown(word: "Couldn't wake", symbol: "exclamationmark.icloud", dim: false, mac: mac, problem: message, retry: true)
      case .refused(let message)?:
        return Shown(word: "Refused", symbol: "exclamationmark.icloud", dim: false, mac: mac, problem: message)
      default: break
      }
    }
    guard let power = cloudLanePower(state: state, computer: computer, stopAsked: sleeps.isAsked(instance?.id)) else { return nil }
    let symbol: String
    switch power {
    case .awake: symbol = mac ? "apple.logo" : "icloud"
    case .asleep: symbol = mac ? "stop.circle" : "moon.zzz"
    case .waking: symbol = mac ? "hourglass" : "sun.horizon"
    case .stopping: symbol = "hourglass"
    case .trouble: symbol = "exclamationmark.icloud"
    }
    let word = computer.unavailable != nil && power == .trouble ? CloudMacWords.unavailableLabel : power.text(macPhase: computer.macPhase)
    return Shown(word: word, symbol: symbol, dim: power == .asleep || power == .stopping, mac: mac, lit: power == .awake && !mac)
  }

  var body: some View {
    if let shown, let fleetKey {
      let instance = syncService.cloudServerInstance(fleetKey: fleetKey)
      let due = store.deletingSoon(instanceId: instance?.id) != nil
      let noun = shown.mac ? CloudMacWords.name : "\(Brand.cloudName) computer"
      Group {
        if inToolbar {
          // The side rail's toolbar draws its own item.
          Button { ADEHaptics.light(); open = true } label: {
            Label("\(Brand.cloudName): \(shown.word)", systemImage: shown.symbol)
          }
        } else {
          Button { ADEHaptics.light(); open = true } label: {
            Group {
              if shown.lit {
                CloudLogo(size: 16)
                  .frame(width: 44, height: 44)
                  .contentShape(Circle())
                  .workChatGlass(in: Circle(), interactive: true)
              } else {
                WorkChatGlassCircleLabel(systemName: shown.symbol, glyphSize: 16, tint: shown.dim ? ADEColor.textSecondary : ADEColor.textPrimary)
              }
            }
              .overlay(alignment: .topTrailing) {
                if due {
                  Circle().fill(ADEColor.warning).frame(width: 8, height: 8).offset(x: -6, y: 6).accessibilityHidden(true)
                }
              }
          }
          .buttonStyle(.plain)
        }
      }
      .accessibilityLabel("\(noun), \(shown.word.lowercased())\(due ? ". Deleted soon because it isn't used" : "")")
      .accessibilityHint("Shows this computer's state and actions.")
      .accessibilityIdentifier("Work.Chat.Header.CloudState")
      .sheet(isPresented: $open) {
        CloudLaneStatusSheet(
          fleetKey: fleetKey,
          inTerminal: inTerminal,
          turnRunning: turnRunning,
          problem: shown.problem,
          problemRetry: shown.retry
        )
      }
    }
  }
}

/// The cloud button's sheet: desktop's cloud lane menu on the phone. On top,
/// what the computer is and its state; while on, the price now and why, this
/// run, credits left and what happens when work stops; asleep or stopped, a
/// few short lines; trouble always, the rest behind Details. Under it, what
/// can be done: wake or start it, keep it, change its size (its page), sleep
/// or stop it, turn off ads, the DAEX Cloud page, delete the lane.
///
/// Account level, by the computer's DAEX Cloud id: no machine pin. Reading
/// never wakes it (the account's list, one status read and one moves read
/// when it opens). Only Wake (the chat's own wake path), Sleep, Keep and
/// Delete act on it. A host for the computer page and the delete it opens.
struct CloudLaneStatusSheet: View {
  let fleetKey: String
  var inTerminal = false
  var turnRunning: Bool? = nil
  /// A failed wake or a refusal the terminal's button shows.
  var problem: String? = nil
  var problemRetry = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  @ObservedObject private var sleeps = CloudLaneSleepRequests.shared
  @ObservedObject private var launches = AccountCloudLaunchStore.shared
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private var syncService: SyncService { syncPublishes.service }

  private enum LiveRead: Equatable { case reading, read, failed, unsupported }
  @State private var live: CloudComputerLiveStatus?
  @State private var liveRead: LiveRead = .reading
  @State private var liveAttempt = 0
  @State private var move: CloudServerMove?
  @State private var detailsOpen = false
  @State private var sleepAsk: PendingSleep?
  @State private var keeping = false
  /// A computer kept after a failed save, waiting on its Delete anyway confirm.
  @State private var heldDeleteAsk: (instanceId: String, words: CloudIdleHeldWords)?
  @State private var deletingHeld = false
  @State private var savingAds = false
  @State private var adsError: String?
  @State private var cloudPageOpen = false

  /// A Sleep waiting on its question, with the computer it was asked for.
  private struct PendingSleep: Identifiable {
    let question: CloudSleepQuestion
    let instanceId: String
    let name: String
    let mac: Bool
    var id: String { "\(instanceId)|\(question.id)" }
  }

  private var instance: CloudServerInstance? { syncService.cloudServerInstance(fleetKey: fleetKey) }
  private var laneName: String { instance?.laneName ?? "this lane" }

  @Environment(\.cloudLaneStatusReader) private var statusReader

  var body: some View {
    NavigationStack {
      TimelineView(.periodic(from: .now, by: 30)) { context in
        ScrollView {
          content(now: context.date)
            .padding(16)
            // A readable measure on the wide inner display; the sheet's own width on a phone.
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
      }
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle(instance?.isMac == true ? CloudMacWords.name : "\(Brand.cloudName) computer")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(role: .close) { dismiss() }
            .accessibilityLabel("Close")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .task(id: "\(instance?.id ?? "")#\(liveAttempt)") { await read() }
    .alert(
      sleepAsk?.question.title ?? "",
      isPresented: Binding(get: { sleepAsk != nil }, set: { if !$0 { sleepAsk = nil } }),
      presenting: sleepAsk
    ) { ask in
      Button(ask.question.confirmLabel) { sleepNow(instanceId: ask.instanceId, name: ask.name, mac: ask.mac) }
      Button("Cancel", role: .cancel) {}
    } message: { ask in
      Text(ask.question.message)
    }
    // Delete anyway loses work, so it is always behind one confirm (desktop's `cloudIdleHeld`).
    .alert(
      heldDeleteAsk?.words.confirmTitle ?? "",
      isPresented: Binding(get: { heldDeleteAsk != nil }, set: { if !$0 { heldDeleteAsk = nil } }),
      presenting: heldDeleteAsk?.words
    ) { words in
      Button(CloudIdleHeldWords.confirmLabel, role: .destructive) {
        if let ask = heldDeleteAsk { deleteHeld(instanceId: ask.instanceId, words: words) }
      }
      Button("Cancel", role: .cancel) {}
    } message: { words in
      Text(words.confirmBody)
    }
    .sheet(isPresented: $cloudPageOpen) {
      CloudPaneSheet(syncService: syncService)
    }
    // Change size and Delete lane open over this sheet; their toasts show here.
    .cloudLaneActionsHost()
  }

  // MARK: Reads

  /// Once per open (and per Try again): the account's list if stale, the
  /// status read and the account's moves. None of them wakes the computer.
  private func read() async {
    guard let instanceId = instance?.id else { return }
    guard let calls = await statusReader.calls(syncService) else {
      liveRead = .failed
      return
    }
    liveRead = .reading
    do {
      live = try await calls.status(instanceId)
      liveRead = .read
    } catch CloudServerClient.Failure.noAccess {
      // An older server has no status route: today's facts, no failure line.
      liveRead = .unsupported
    } catch {
      if Task.isCancelled { return }
      CrashReporting.breadcrumb("cloud.lane_status", message: "status_read_failed", data: ["error": CrashReporting.redactedErrorDescription(error)])
      liveRead = .failed
    }
    do {
      move = try await calls.moves().first { $0.involves(instanceId) && !$0.isFinished }
    } catch {
      CrashReporting.breadcrumb("cloud.lane_status", message: "moves_read_failed", data: ["error": CrashReporting.redactedErrorDescription(error)])
    }
  }

  /// The lane's setup while a launch still sets it up: the step it is on, in
  /// the launch page's words (an account read, no pin, no wake); nil
  /// otherwise. Desktop adds the checkout's percent; the account's launch
  /// record carries no percent, so the phone names the step only.
  private func setupLine(_ instance: CloudServerInstance) -> String? {
    let entry = launches.entries.first { entry in
      guard entry.inProgress, entry.record?.reachedRunning != true else { return false }
      if entry.record?.instanceId == instance.id { return true }
      guard let laneId = instance.laneId else { return false }
      return (entry.laneId ?? entry.record?.laneId) == laneId
    }
    guard let entry else { return nil }
    return workCloudLaunchStatusLine(entry, providerLabel: workCloudLaunchProviderLabel(entry, catalog: launches.catalog))
  }

  // MARK: Content

  @ViewBuilder
  private func content(now: Date) -> some View {
    let instance = instance
    let state = cloudLaneState(fleetKey: fleetKey, sync: syncService, store: store)
    let computer = CloudLaneComputerWords(instance)
    let power = cloudLanePower(state: state, computer: computer, stopAsked: sleeps.isAsked(instance?.id))
    VStack(alignment: .leading, spacing: 14) {
      if let problem {
        VStack(alignment: .leading, spacing: 0) {
          lineView(CloudLaneStatusLine(key: "problem", text: problem, tone: .warn))
            .padding(ADEKit.inset)
          if problemRetry {
            ADESettingsHairline()
            actionRow("Try again", symbol: "arrow.clockwise") { wake() }
          }
        }
        .adeKitCard(padding: nil)
      } else if let power, let instance {
        let model = cloudLaneStatusModel(
          power: power,
          instance: instance,
          live: live,
          account: store.account,
          adWords: CloudAdPriceWords(store.account),
          now: now.timeIntervalSince1970 * 1000,
          job: cloudLaneMoveLine(move, laneName: laneName, tiers: cloudPhoneTiers(store.account?.catalog)),
          setup: setupLine(instance),
          timeText: { Date(timeIntervalSince1970: $0 / 1000).formatted(date: .omitted, time: .shortened) },
          inChat: !inTerminal
        )
        statusCard(model, power: power, powerAction: powerAction(model, power: power, instance: instance, macPhase: computer.macPhase))
        actions(model, power: power, instance: instance)
      } else {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Reading its status…").font(.subheadline).foregroundStyle(ADEColor.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(ADEKit.inset)
        .adeKitCard(padding: nil)
      }
    }
  }

  private func statusCard(_ model: CloudLaneStatusModel, power: CloudLanePower, powerAction: PowerAction?) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .center, spacing: 10) {
          identity(model)
          Spacer(minLength: 8)
          statePill(model, power: power)
        }
        VStack(alignment: .leading, spacing: 8) {
          identity(model)
          statePill(model, power: power)
        }
      }
      // Under the state it changes, so the sheet at half height shows it.
      if let powerAction { powerButton(powerAction) }
      if let setup = model.setup { lineView(CloudLaneStatusLine(key: "setup", text: setup)) }
      if let job = model.job { lineView(job) }
      if let price = model.price { priceView(price) }
      if !model.facts.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(model.facts) { fact in
            VStack(alignment: .leading, spacing: 1) {
              Text(fact.label)
                .font(.caption)
                .foregroundStyle(ADEColor.textMuted)
              Text(fact.text)
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(toneColor(fact.tone) ?? ADEColor.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
          }
        }
      }
      if !model.restingLines.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(model.restingLines) { line in
            VStack(alignment: .leading, spacing: 1) {
              Text(line.text)
                .font(.subheadline)
                .foregroundStyle(toneColor(line.tone) ?? ADEColor.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
              if let detail = line.detail {
                Text(detail)
                  .font(.caption)
                  .foregroundStyle(ADEColor.textSecondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .accessibilityElement(children: .combine)
          }
        }
      }
      ForEach(model.alerts) { lineView($0) }
      if liveRead == .failed {
        HStack(spacing: 6) {
          Text("Couldn't load this computer's status")
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
          Button("Try again") { liveAttempt += 1 }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(ADEColor.accent)
        }
      }
      if !model.details.isEmpty {
        Button {
          if reduceMotion { detailsOpen.toggle() } else { withAnimation(.snappy(duration: 0.2)) { detailsOpen.toggle() } }
        } label: {
          HStack(spacing: 5) {
            Image(systemName: "chevron.right")
              .font(.caption2.weight(.bold))
              .rotationEffect(.degrees(detailsOpen ? 90 : 0))
              .accessibilityHidden(true)
            Text("Details").font(.caption.weight(.semibold))
          }
          .padding(.vertical, 4)
          .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .tint(ADEColor.textSecondary)
        .accessibilityValue(detailsOpen ? "Open" : "Closed")
        if detailsOpen {
          ForEach(model.details) { lineView($0) }
            .transition(.opacity)
        }
      }
    }
    .adeKitCard()
    .adeInspectable("CloudLane.Status")
  }

  private func identity(_ model: CloudLaneStatusModel) -> some View {
    // The largest text sizes: no tile, the short title on one line, the CPU
    // and memory on a line of their own.
    let large = dynamicTypeSize.isAccessibilitySize
    return HStack(spacing: 10) {
      if !large {
        CloudKindLogo(mac: model.isMac, size: 16)
          .foregroundStyle(CloudBrandColor.mark)
          .frame(width: 32, height: 32)
          .background(CloudBrandColor.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 1) {
        if large, let kindAndSize = model.kindAndSize {
          Text(kindAndSize)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
          if let specs = model.specs {
            Text(specs)
              .font(.caption.monospacedDigit())
              .foregroundStyle(ADEColor.textSecondary)
          }
        } else {
          Text(model.identity)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
        }
        Text(laneName)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func statePill(_ model: CloudLaneStatusModel, power: CloudLanePower) -> some View {
    HStack(spacing: 6) {
      ADEKitDot(tone: model.setup != nil ? .warn : power.tone, size: 7)
      Text(model.stateText)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
    }
    .padding(.horizontal, 10)
    .frame(minHeight: 26)
    .adeKitPill()
    .fixedSize()
    .accessibilityElement(children: .combine)
    .accessibilityLabel("State: \(model.stateText)")
  }

  private func priceView(_ price: CloudLaneStatusPrice) -> some View {
    let now = Text(price.text)
      .font(.headline)
      .foregroundStyle(price.reduced == true ? ADEColor.success : ADEColor.textPrimary)
    return VStack(alignment: .leading, spacing: 3) {
      // The other price runs on after the price now, quieter, and wraps with it.
      Group {
        if let other = price.other {
          Text("\(now)  \(Text(other).font(.footnote).foregroundStyle(ADEColor.textSecondary))")
        } else {
          now
        }
      }
      .monospacedDigit()
      .fixedSize(horizontal: false, vertical: true)
      if let why = price.why {
        Text(why)
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func lineView(_ line: CloudLaneStatusLine) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: lineSymbol(line))
        .font(.caption.weight(.semibold))
        .foregroundStyle(toneColor(line.tone) ?? ADEColor.textMuted)
        .frame(width: 16)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(line.text)
          .font(.subheadline)
          .foregroundStyle(ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        if let detail = line.detail {
          Text(detail)
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// A line's mark: trouble first, then the lane's move or setup, its work on GitHub, the disk, credits.
  private func lineSymbol(_ line: CloudLaneStatusLine) -> String {
    if line.tone == .warn || line.tone == .crit { return "exclamationmark.triangle.fill" }
    switch line.key {
    case "job", "setup": return "icloud"
    case "work": return "checkmark.circle.fill"
    case "disk": return "internaldrive"
    case "credits": return "circle.hexagongrid"
    default: return "waveform.path.ecg"
    }
  }

  private func toneColor(_ tone: CloudLaneStatusLine.Tone?) -> Color? {
    switch tone {
    case .ok?: return ADEColor.success
    case .warn?: return ADEColor.warning
    case .crit?: return ADEColor.danger
    case nil: return nil
    }
  }

  // MARK: Actions

  /// Wake, start, sleep or stop: the one action that changes the state.
  private struct PowerAction {
    let title: String
    let symbol: String
    var busy = false
    let run: () -> Void
  }

  private func powerAction(_ model: CloudLaneStatusModel, power: CloudLanePower, instance: CloudServerInstance, macPhase: CloudMacPhase?) -> PowerAction? {
    let mac = instance.isMac
    // A Mac starts again with its drive; a lost drive can't, and one the server can't start now offers no start.
    let startable = mac
      ? (power == .asleep || (macPhase == .startFailed && power == .trouble)) && instance.unavailable == nil
      : power == .asleep
    if startable {
      let title = mac ? (macPhase == .startFailed ? "Couldn't start · Try again" : "Start the Mac") : "Wake now"
      return PowerAction(title: title, symbol: mac ? "play.circle" : "sun.max") { wake() }
    }
    if power == .waking {
      return PowerAction(title: mac ? "\(power.text(macPhase: macPhase))…" : "Waking…", symbol: "sun.horizon", busy: true) {}
    }
    // A Mac also stops on its own a few minutes after work ends; "Stop now" saves its drive at once.
    if power == .awake, !model.changing {
      return PowerAction(title: mac ? "Stop now" : "Sleep now", symbol: mac ? "stop.circle" : "moon") { askSleep(instance) }
    }
    return nil
  }

  private func powerButton(_ action: PowerAction) -> some View {
    Button(action: action.run) {
      Label(action.title, systemImage: action.symbol)
        .font(.body.weight(.semibold))
        .frame(maxWidth: .infinity, minHeight: 32)
    }
    .buttonStyle(.bordered)
    .controlSize(.large)
    .tint(ADEColor.accent)
    .disabled(action.busy)
  }

  @ViewBuilder
  private func actions(_ model: CloudLaneStatusModel, power: CloudLanePower, instance: CloudServerInstance) -> some View {
    let mac = instance.isMac
    let idle = store.deletingSoon(instanceId: instance.id)
    let rows: [AnyView] = {
      var rows: [AnyView] = []
      if idle != nil {
        let days = idle.map { cloudDeletingSoonDays(deletesAt: $0.deletesAt) } ?? 1
        rows.append(AnyView(actionRow(keeping ? "Keeping…" : "Keep this computer", symbol: "clock.arrow.circlepath", hint: "Otherwise it is deleted in \(days) \(days == 1 ? "day" : "days") because it isn't used.", disabled: keeping || deletingHeld) { keep(instance) }))
      }
      // Kept after a failed save: desktop's "Delete anyway" (an account call, no wake).
      if let idle, let held = CloudIdleHeldWords(idle, now: Date().timeIntervalSince1970 * 1000) {
        rows.append(AnyView(actionRow(deletingHeld ? "Deleting…" : "Delete anyway", symbol: "trash", tone: .crit, hint: held.title, disabled: keeping || deletingHeld) {
          heldDeleteAsk = (instance.id, held)
        }))
      }
      if !mac, instance.allows("resize"), !model.changing {
        rows.append(AnyView(actionRow("Change size", symbol: "cpu", hint: "Opens this computer's page with its sizes.") {
          CloudLaneActions.shared.manageComputer(instanceId: instance.id)
        }))
      }
      if store.account?.pricing?.ads.on == true {
        rows.append(AnyView(actionRow(CloudAdPriceWords.turnOffAds, symbol: "megaphone", disabled: savingAds) { turnOffAds() }))
      }
      rows.append(AnyView(actionRow("\(Brand.cloudName) page", symbol: "arrow.up.forward.app", hint: "Disk, credits and more on the \(Brand.cloudName) page.") {
        cloudPageOpen = true
      }))
      return rows
    }()
    VStack(alignment: .leading, spacing: 14) {
      VStack(spacing: 0) {
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          if index > 0 { ADESettingsHairline() }
          row
        }
      }
      .adeKitCard(padding: nil)
      if let adsError {
        Text(adsError)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
      // An account delete: no wake, so it works on an asleep computer too.
      if let laneId = instance.laneId {
        actionRow("Delete lane", symbol: "trash", tone: .crit) {
          CloudLaneActions.shared.delete(CloudLaneDeleteTarget(
            instanceId: instance.id,
            accountMachineKey: instance.machineKey,
            laneId: laneId,
            laneName: laneName,
            unpushed: instance.laneWork?.unpushed,
            onDeleted: { dismiss() }
          ))
        }
        .adeKitCard(padding: nil)
      }
    }
  }

  private func actionRow(_ title: String, symbol: String, tone: ADEKitTone = .neutral, hint: String? = nil, disabled: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: symbol)
          .font(.body.weight(.medium))
          .foregroundStyle(tone == .neutral ? ADEColor.textSecondary : tone.color)
          .frame(width: 24)
          .accessibilityHidden(true)
        Text(title)
          .font(.body)
          .foregroundStyle(tone == .crit ? ADEColor.danger : ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
    }
    .buttonStyle(ADEKitRowButtonStyle())
    .disabled(disabled)
    .accessibilityHint(hint ?? "")
  }

  /// A doing action: wakes the lane's computer through the chat's own path
  /// (it also connects the chat). A failure shows as the wake-failed line.
  private func wake() {
    ADEHaptics.light()
    let sync = syncService
    let fleetKey = fleetKey
    dismiss()
    Task { @MainActor in
      // The person's own Wake, Start or Try again: Pricing v3 counts it as use (at most 1.5 s).
      await cloudNotePersonStart(fleetKey: fleetKey, sync: sync)
      if fleetKey == sync.focusedMachineKey {
        // The phone's own link wakes and comes back through its own path; the fleet never dials it.
        _ = await sync.wakeFocusedCloudMachineIfAsleep()
      } else {
        _ = await sync.machineFleet?.connect(machineKey: fleetKey, timeout: .seconds(150))
      }
    }
  }

  /// Sleep asks first while work runs there (desktop's `confirmCloudSleep`):
  /// this chat's turn, or what the computer's status read says runs on it. A
  /// terminal asks while its session is open. The count is known only when
  /// the status read answered: with no answer, another chat may run there,
  /// so it is 1 while this chat's turn runs and unknown (it asks) otherwise.
  private func askSleep(_ instance: CloudServerInstance) {
    let mac = instance.isMac
    let turn = turnRunning == true ? 1 : 0
    let running: Int?
    if inTerminal {
      running = 1
    } else if liveRead == .read, let agents = cloudRunningCount(live) {
      running = max(agents, turn)
    } else {
      running = turn == 1 ? 1 : nil
    }
    if let question = cloudSleepQuestion(running: running, what: inTerminal ? .session : .chats, mac: mac) {
      sleepAsk = PendingSleep(question: question, instanceId: instance.id, name: laneName, mac: mac)
    } else {
      sleepNow(instanceId: instance.id, name: laneName, mac: mac)
    }
  }

  /// The sheet closes; the mark reads going to sleep from now, and the toast says how it went.
  private func sleepNow(instanceId: String, name: String, mac: Bool) {
    ADEHaptics.light()
    let sync = syncService
    dismiss()
    Task { @MainActor in
      await CloudLaneSleepRequests.shared.sleep(instanceId: instanceId, name: name, mac: mac, using: sync)
    }
  }

  /// "Delete anyway": the account deletes a computer kept after a failed
  /// save, with no wake; the sheet closes on success.
  private func deleteHeld(instanceId: String, words: CloudIdleHeldWords) {
    guard !deletingHeld else { return }
    deletingHeld = true
    Task { @MainActor in
      let failure = await store.deleteHeld(instanceId: instanceId, keepLane: words.hasLane, using: syncService)
      deletingHeld = false
      if let failure {
        ADEHaptics.error()
        CloudLaneActions.shared.toast = ADEToastMessage(text: "Couldn't delete \(words.subject)", kind: .failure, detail: failure)
      } else {
        ADEHaptics.success()
        CloudLaneActions.shared.toast = ADEToastMessage(text: words.deletedTitle, kind: .success, detail: words.deletedDetail)
        dismiss()
      }
    }
  }

  /// "Keep this computer": the server restarts its idle clock, with no wake.
  private func keep(_ instance: CloudServerInstance) {
    guard !keeping else { return }
    keeping = true
    let instanceId = instance.id
    let name = laneName
    Task { @MainActor in
      let failure = await store.keep(instanceId: instanceId, using: syncService)
      keeping = false
      if let failure {
        ADEHaptics.error()
        CloudLaneActions.shared.toast = ADEToastMessage(text: "Couldn't keep \(name)'s computer", kind: .failure, detail: failure)
      } else {
        ADEHaptics.success()
        CloudLaneActions.shared.toast = ADEToastMessage(text: "Kept \(name)'s computer", kind: .success, detail: "It stays. Its unused days start over.")
      }
    }
  }

  /// While ads are on, one tap turns them off, saved as the Settings ›
  /// DAEX Cloud switch saves it (the account's answer, every price read again).
  private func turnOffAds() {
    guard !savingAds else { return }
    ADEHaptics.light()
    savingAds = true
    adsError = nil
    let generation = AccountCloudStore.shared.generation
    Task { @MainActor in
      switch await cloudSaveSponsoredConsent(CloudSponsoredState.declined, since: generation, noticeSeen: true) {
      case .failure(let failure): adsError = failure.message
      case .success:
        if generation == AccountCloudStore.shared.generation { CloudSponsoredStore.shared.noteAdsNoticeAnswered() }
      }
      savingAds = false
    }
  }
}
