import SwiftUI
import UIKit

// ADE Cloud inside the normal Work flow: the provider sign-in step a launch
// or a woken chat waits on, and the lines a cloud lane's chat shows about its
// computer (asleep, waking, deleted, refused, deleting soon). A launch's row, page and
// setup card are in `WorkCloudLaunchViews.swift`. Nothing here wakes a
// computer by being shown.

/// What a model whose sign-in happens only in ADE desktop says (Antigravity
/// and every `remoteSignIn == "desktop"` provider). The login carries from
/// the desktop to ADE Cloud, so the model stays selectable.
func cloudDesktopSignInSentence(label: String) -> String {
  "Sign in to \(label) in \(Brand.name) on your computer once. \(Brand.cloudName) then uses that sign-in."
}

/// The sentence under the sign-in step's title, by kind (the same on every
/// client): what to do with the link or the code. `api_key` and `desktop`
/// keep their own lines (the computer's `reason`, the desktop sentence).
func cloudSignInLead(_ signIn: CloudLaunchSignIn) -> String? {
  switch signIn.kind {
  case "url_paste":
    return signIn.provider.lowercased() == "claude"
      ? "Open sign-in, then paste the code it shows here. It needs a Claude subscription."
      : "Open sign-in, then paste the code it shows here."
  case "device":
    return signIn.userCode == nil ? nil : "Open the page and type this code:"
  default:
    return nil
  }
}

/// "You have 30 minutes.": the minutes left of the wait, rounded down. Worked
/// out when the step renders for another reason; there is no countdown.
func cloudSignInTimeLine(expiresAt: Double?, now: Date = Date()) -> String? {
  guard let expiresAt else { return nil }
  let minutes = Int(((expiresAt - now.timeIntervalSince1970 * 1000) / 60_000).rounded(.down))
  guard minutes >= 1 else { return nil }
  return "You have \(minutes) \(minutes == 1 ? "minute" : "minutes")."
}

/// What the person does for the provider sign-in a launch or a woken chat
/// waits on (`CloudLaunchSignIn`). The same step on every client. A code or
/// a link is never logged or kept: the field clears once the code is sent.
struct CloudSignInStepDetail: View {
  let signIn: CloudLaunchSignIn
  let instanceId: String?
  /// The launch this step belongs to: it enables "Start with … instead".
  /// Nil for a woken chat's step.
  var launchId: String? = nil
  /// The code or key went through: read the launch or the chat again.
  var onDone: @MainActor () async -> Void = {}

  /// What came of the last code sent.
  enum CodeState: Equatable {
    case idle
    case checking
    case refused(String)
    case accepted
    case sent
  }

  /// The note under "Start with … instead" (`cloudSignInStepWords` on the desktop):
  /// a DAEX Free Model shows ads, OpenCode Zen's none.
  static let daexFreeModelNote = "The model is free with ads. The computer is charged as usual, from when this wait started."
  static let zenFreeModelNote = "The model is free. The computer is charged as usual, from when this wait started."

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var launches = AccountCloudLaunchStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.openURL) private var openURL
  @State private var value = ""
  @State private var error: String?
  @State private var codeState: CodeState
  @State private var freeModelBusy = false
  @State private var freeModelError: String?
  @State private var consentOpen = false
  /// Dropped on send: the keyboard would hide the answer under the field.
  @FocusState private var fieldFocused: Bool

  init(signIn: CloudLaunchSignIn, instanceId: String?, launchId: String? = nil, codeState: CodeState = .idle, consentOpen: Bool = false, onDone: @escaping @MainActor () async -> Void = {}) {
    self.signIn = signIn
    self.instanceId = instanceId
    self.launchId = launchId
    self.onDone = onDone
    _codeState = State(initialValue: codeState)
    _consentOpen = State(initialValue: consentOpen)
  }

  private var isKey: Bool { signIn.kind == "api_key" }
  private var needsInput: Bool { isKey || signIn.kind == "url_paste" || signIn.needsPastedCode }
  private var busy: Bool { codeState == .checking }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if signIn.kind == "desktop" {
        line(cloudDesktopSignInSentence(label: signIn.label))
      } else {
        if let lead = cloudSignInLead(signIn) {
          line(lead)
          if signIn.kind == "device", let code = signIn.userCode {
            HStack(spacing: 8) {
              Text(code)
                .font(.system(size: 17, weight: .semibold, design: .monospaced))
                .foregroundStyle(ADEColor.textPrimary)
                .textSelection(.enabled)
                .accessibilityLabel("Sign-in code \(code)")
              Button {
                UIPasteboard.general.string = code
              } label: {
                Image(systemName: "doc.on.doc")
              }
              .buttonStyle(ADEKitButtonStyle())
              .accessibilityLabel("Copy the code")
            }
          }
        }
        // url_paste and device: set only for a change of the link or the
        // code, or a start error. api_key: the instruction, as before.
        if let reason = signIn.reason {
          line(reason)
        }
        if let time = cloudSignInTimeLine(expiresAt: signIn.expiresAt) {
          line(time, muted: true)
        }
        if let link = signIn.url.flatMap(URL.init(string:)) {
          Button {
            openURL(link)
          } label: {
            Label("Open sign-in", systemImage: "arrow.up.right.square")
          }
          .buttonStyle(ADEKitButtonStyle())
        }
        if needsInput {
          HStack(spacing: 8) {
            SecureField(isKey ? "API key" : "Code from the page", text: $value)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .font(.system(size: 14))
              .padding(.horizontal, 10)
              .frame(minHeight: 36)
              .background(ADEColor.recessedBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
              .focused($fieldFocused)
              .onSubmit(submit)
            Button(isKey ? "Save" : "Send code", action: submit)
              .buttonStyle(ADEKitButtonStyle(prominent: true))
              .disabled(busy || value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
          // A code or a key is short: the open pose keeps the field near it.
          .frame(maxWidth: 480, alignment: .leading)
          codeLine
        }
        if let error {
          line(error, tone: ADEColor.danger)
        }
        waysOut
      }
    }
    // A new link, job or code from the computer: the last code's result is over.
    .onChange(of: "\(signIn.jobId ?? "")|\(signIn.url ?? "")|\(signIn.userCode ?? "")") { _, _ in
      if codeState != .checking { codeState = .idle }
    }
    .sheet(isPresented: $consentOpen) {
      if let freeModel = signIn.freeModel {
        WorkFreeModelsGateSheet(modelId: freeModel.modelId, modelName: freeModel.label) {
          if let failure = await cloudSaveFreeModelsAnswer(CloudSponsoredState.granted) { return failure }
          consentOpen = false
          startOnFreeModel(afterConsent: true)
          return nil
        } onReady: {
          guard consentOpen else { return }
          consentOpen = false
          startOnFreeModel(afterConsent: true)
        } onClose: {
          consentOpen = false
        }
      }
    }
  }

  /// What came of the code (or key) sent; the field stays for another try.
  @ViewBuilder private var codeLine: some View {
    switch codeState {
    case .idle:
      EmptyView()
    case .checking:
      HStack(spacing: 6) {
        ProgressView().controlSize(.mini)
        line(isKey ? "Saving the key…" : "Checking the code…")
      }
    case .refused(let reason):
      line(reason, tone: ADEColor.danger)
    case .accepted:
      line("Code accepted. Starting the chat…")
    case .sent:
      line(isKey ? "Key saved. The chat starts when the computer reads it." : "Code sent. The chat starts when the sign-in is done.")
    }
  }

  /// The ways past the step, each only when the server says so, and what the wait costs.
  @ViewBuilder private var waysOut: some View {
    if let freeModel = signIn.freeModel, launchId != nil {
      VStack(alignment: .leading, spacing: 3) {
        Button { startOnFreeModel() } label: {
          HStack(spacing: 6) {
            if freeModelBusy { ProgressView().controlSize(.mini) }
            Text("Start with \(freeModel.label) instead")
          }
        }
        .buttonStyle(ADEKitButtonStyle())
        .disabled(freeModelBusy)
        // The server names a DAEX Free Model (ads) or OpenCode Zen's (none): `cloudSignInStepWords`.
        line(workIsAdeFreeModel(freeModel.modelId) ? Self.daexFreeModelNote : Self.zenFreeModelNote, muted: true)
        if let freeModelError {
          line(freeModelError, tone: ADEColor.danger)
        }
      }
      .padding(.top, 2)
    }
    if signIn.ownComputer {
      line("Signed in on your own computer? Turn on Share my sign-ins in Settings › \(Brand.cloudName), and this step goes away.", muted: true)
    }
    if let sentence = signIn.charge?.sentence {
      line(sentence, muted: true)
    }
  }

  private func line(_ text: String, muted: Bool = false, tone: Color? = nil) -> some View {
    Text(text)
      .font(.system(size: muted ? 11.5 : 12.5))
      .foregroundStyle(tone ?? (muted ? ADEColor.textMuted : ADEColor.textSecondary))
      .fixedSize(horizontal: false, vertical: true)
  }

  /// One request per tap. A consent refusal opens the sheet only when a fresh
  /// read of the account says there is no yes yet; a refusal right after a
  /// yes, or with the account still agreeing, shows a sentence and stops.
  private func startOnFreeModel(afterConsent: Bool = false) {
    guard let launchId, let freeModel = signIn.freeModel, !freeModelBusy else { return }
    freeModelBusy = true
    freeModelError = nil
    Task {
      defer { freeModelBusy = false }
      switch await launches.startOnFreeModel(launchId, freeModel: freeModel, using: syncService) {
      case .started: break
      case .failed(let message): freeModelError = message
      case .needsConsent(let message):
        // Refused again right after a yes: the server's sentence, and stop.
        guard !afterConsent else { freeModelError = message; return }
        let stuck = "\(Brand.name) couldn't start \(freeModel.label). Try again in a moment."
        if let client = await syncService.cloudServerClient(), let owner = AccountService.shared.currentPairingAuthorization {
          await AccountCloudStore.shared.refresh(client: client, owner: owner)
        }
        guard let state = AccountCloudStore.shared.account?.freeModels, state.lists(freeModel.modelId) else {
          freeModelError = "\(Brand.name) Free Models aren't open for this account right now."
          return
        }
        guard !state.granted else { freeModelError = stuck; return }
        consentOpen = true
      }
    }
  }

  private func submit() {
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !busy else { return }
    codeState = .checking
    error = nil
    fieldFocused = false
    Task {
      guard let client = await syncService.cloudServerClient() else {
        codeState = .idle
        error = "Sign in to \(Brand.name) again, then try again."
        return
      }
      do {
        if isKey {
          guard let signInId = signIn.signInId else {
            codeState = .idle
            error = "\(Brand.cloudName) didn't say which key to save."
            return
          }
          _ = try await client.saveAccountSignIn(signInId, key: text)
          codeState = .sent
        } else {
          guard let instanceId, let jobId = signIn.jobId else {
            codeState = .idle
            error = "The computer isn't ready for the code yet. Try again in a moment."
            return
          }
          switch try await client.sendSignInCode(instanceId: instanceId, jobId: jobId, code: text) {
          case .refused(let reason):
            codeState = .refused(reason)
            return
          case .accepted: codeState = .accepted
          case .sent: codeState = .sent
          }
        }
        value = ""
        await onDone()
      } catch {
        codeState = .idle
        self.error = cloudServerFailureMessage(error)
      }
    }
  }
}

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

  init(macPhase: CloudMacPhase? = nil, macSentence: String? = nil, unavailable: String? = nil) {
    self.macPhase = macPhase
    self.macSentence = macSentence
    self.unavailable = unavailable
  }

  init(_ instance: CloudServerInstance?) {
    guard let instance else { return }
    if instance.isMac {
      macPhase = CloudMacPhase(instance.mac, state: cloudPhoneMachineState(serverStatus: instance.status))
      macSentence = CloudMacWords.sentence(instance.mac)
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

/// A cloud lane's computer in a chat's or terminal's header: asleep, waking
/// or awake, as the desktop header's cloud button shows it. Its menu says the state and,
/// while asleep, offers Wake now. Reading it never wakes anything; a failed
/// wake, a refusal or a deleted computer stay lines at the top
/// (`CloudLaneStateLines`), so this shows nothing for those.
struct CloudLaneHeaderStateButton: View {
  let fleetKey: String?
  /// On the side rail's toolbar (a labelled item), not the glass header.
  var inToolbar = false
  /// In a terminal's top bar: a message there doesn't wake the computer, and
  /// no state lines show a failed wake or a refusal, so the button does.
  var inTerminal = false
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  @State private var savingAds = false
  @State private var adsError: String?
  private var syncService: SyncService { syncPublishes.service }

  private struct Shown {
    let word: String
    let symbol: String
    /// Offers Wake now.
    let asleep: Bool
    /// The server's sentence for a failed wake or a refusal (terminal only).
    var problem: String? = nil
  }

  private var computer: CloudLaneComputerWords {
    CloudLaneComputerWords(syncService.cloudServerInstance(fleetKey: fleetKey))
  }

  private var shown: Shown? {
    let state = cloudLaneState(fleetKey: fleetKey, sync: syncService, store: store)
    let computer = computer
    // Can't wake now, or a Mac whose start failed: the lines at the top say it.
    if state == .asleep, computer.unavailable != nil { return nil }
    if let phase = computer.macPhase {
      switch state {
      case .asleep? where phase == .startFailed || phase == .driveLost: return nil
      // Still saving its drive: no Start until it has stopped.
      case .asleep? where phase == .stopping: return Shown(word: phase.label, symbol: "hourglass", asleep: false)
      case .asleep?: return Shown(word: CloudMacPhase.stopped.label, symbol: "stop.circle", asleep: true)
      case .waking?: return Shown(word: phase == .queued ? phase.label : CloudMacPhase.starting.label, symbol: "hourglass", asleep: false)
      case .awake?: return Shown(word: CloudMacPhase.running.label, symbol: "apple.logo", asleep: false)
      default: return nil
      }
    }
    switch state {
    case .asleep?: return Shown(word: "Asleep", symbol: "moon.zzz", asleep: true)
    case .waking?: return Shown(word: "Waking", symbol: "sun.horizon", asleep: false)
    case .awake?: return Shown(word: "Awake", symbol: "icloud", asleep: false)
    case .wakeFailed(let message)? where inTerminal:
      return Shown(word: "Couldn't wake", symbol: "exclamationmark.icloud", asleep: true, problem: message)
    case .refused(let message)? where inTerminal:
      return Shown(word: "Refused", symbol: "exclamationmark.icloud", asleep: false, problem: message)
    default: return nil
    }
  }

  var body: some View {
    if let shown, let fleetKey {
      if inToolbar {
        menu(shown, fleetKey: fleetKey)
      } else {
        menu(shown, fleetKey: fleetKey).buttonStyle(.plain)
      }
    }
  }

  private func menu(_ shown: Shown, fleetKey: String) -> some View {
    let mac = computer.macPhase != nil
    return ADEMenu {
      if let problem = shown.problem {
        Section(problem) {
          if shown.asleep {
            Button {
              ADEHaptics.light()
              wake(fleetKey)
            } label: {
              Label("Try again", systemImage: "arrow.clockwise")
            }
          }
        }
      } else if shown.asleep, mac {
        Section(inTerminal ? "Stopped · start it to use this terminal." : "Stopped · you're reading the saved copy. Sending a message starts the Mac \(CloudMacWords.startWords).") {
          Button {
            ADEHaptics.light()
            wake(fleetKey)
          } label: {
            Label("Start now", systemImage: "play.circle")
          }
        }
        Section { adsOff }
      } else if mac {
        Section("\(CloudMacWords.name): \(shown.word)") {
          Text(computer.macSentence ?? (shown.word == CloudMacPhase.running.label ? "The Mac is on." : shown.word))
        }
        // Pricing v3: what this Mac costs now (a minute), and why it has the full price while ads are on.
        if computer.macPhase == .running, let price = priceNow(fleetKey, mac: true) {
          Section {
            Label(price.line, systemImage: "gauge.with.dots.needle.33percent")
            if let reason = price.reason { Text(reason) }
            adsOff
          }
        } else {
          Section { adsOff }
        }
      } else if shown.asleep {
        Section(inTerminal ? "Asleep · wake it to use this terminal." : "Asleep · you're reading the saved copy. Sending a message wakes it too.") {
          Button {
            ADEHaptics.light()
            wake(fleetKey)
          } label: {
            Label("Wake now", systemImage: "sun.max")
          }
        }
        Section { adsOff }
      } else {
        Section("\(shown.word) on \(Brand.cloudName)") {
          Label(shown.word == "Waking" ? "Waking this lane's computer…" : "This lane's computer is up", systemImage: shown.symbol)
        }
        // Pricing v3: what this chat's computer costs now, and why it has the full price while ads are on.
        if let price = priceNow(fleetKey) {
          Section {
            Label(price.line, systemImage: "gauge.with.dots.needle.33percent")
            if let reason = price.reason { Text(reason) }
            adsOff
          }
        } else {
          Section { adsOff }
        }
      }
    } label: {
      if inToolbar {
        Label("\(Brand.cloudName): \(shown.word)", systemImage: shown.symbol)
      } else {
        WorkChatGlassCircleLabel(systemName: shown.symbol, glyphSize: 16, tint: shown.asleep ? ADEColor.textSecondary : ADEColor.textPrimary)
      }
    }
    .accessibilityLabel("\(mac ? CloudMacWords.name : "\(Brand.cloudName) computer"), \(shown.word.lowercased())")
    .accessibilityHint(shown.asleep ? (mac ? "Shows Start now" : "Shows Wake now") : "Shows the computer's state")
    .accessibilityIdentifier("Work.Chat.Header.CloudState")
  }

  /// While ads are on, one tap turns them off from the chat, saved as the
  /// Settings › DAEX Cloud switch saves it (the account's answer, every price read again).
  @ViewBuilder private var adsOff: some View {
    if store.account?.pricing?.ads.on == true {
      Button {
        ADEHaptics.light()
        turnOffAds()
      } label: {
        Label(CloudAdPriceWords.turnOffAds, systemImage: "megaphone")
      }
      .disabled(savingAds)
      .accessibilityIdentifier("Work.Chat.Header.TurnOffAds")
    }
    if let adsError { Text(adsError) }
  }

  private func turnOffAds() {
    guard !savingAds else { return }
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

  /// What this chat's own computer costs now (its machine's instance, never the tab's).
  /// A Mac (`mac`) reads its price a minute; the server's row carries it an hour.
  private func priceNow(_ fleetKey: String, mac: Bool = false) -> (line: String, reason: String?)? {
    guard let adWords = CloudAdPriceWords(store.account),
          let listed = adWords.pricing.computer(syncService.cloudServerInstance(fleetKey: fleetKey)?.id) else { return nil }
    let price = mac ? CloudMacWords.pricePerMinute(listed) : listed
    let unit: CloudRateUnit = mac ? .minute : .hour
    return (adWords.priceNow(price, unit: unit), adWords.reasonLine(price, chatUnit: inTerminal ? nil : unit))
  }

  /// A doing action: wakes the lane's computer. A failure shows as the
  /// wake-failed line (`cloudWakeFailure`), the only banner left in a chat.
  private func wake(_ fleetKey: String) {
    let sync = syncService
    Task { @MainActor in
      if fleetKey == sync.focusedMachineKey {
        // The phone's own link wakes and comes back through its own path; the fleet never dials it.
        _ = await sync.wakeFocusedCloudMachineIfAsleep()
      } else {
        _ = await sync.machineFleet?.connect(machineKey: fleetKey, timeout: .seconds(150))
      }
    }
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

/// A queued message waits behind an earlier message of the chat that waits
/// for a sign-in: the computer sends a chat's messages one at a time, so it
/// waits for that sign-in, not for a wake (the desktop's `heldBySignIn`).
func cloudQueuedHeldBySignIn(_ message: CloudChatQueuedMessage, in messages: [CloudChatQueuedMessage]) -> Bool {
  guard message.state == "queued", let index = messages.firstIndex(where: { $0.messageId == message.messageId }) else { return false }
  return messages[..<index].contains { $0.state == "waiting_for_sign_in" }
}

/// A failed held message's sentence. The server's ending for a new computer
/// deleted before it finished names a launch's Retry, which a held message
/// doesn't have: say what this row offers instead.
func cloudHeldMessageFailure(_ error: String, canPutBack: Bool) -> String {
  let launchDeleted = [
    "This launch's \(Brand.cloudName) computer was deleted before it finished. Retry makes a new one.",
    "This launch's ADE Cloud computer was deleted before it finished. Retry makes a new one.",
  ]
  guard launchDeleted.contains(error) else { return error }
  let again = canPutBack ? "Put it back and send it again to make a new one." : "Send it again to make a new one."
  return "The new \(Brand.cloudName) computer for this chat was deleted before it finished. \(again)"
}

/// The messages ADE Cloud holds for a CLI copy whose computer was deleted,
/// above its composer, read from the server so a send from another device
/// shows too. Each one says where it is; one waiting on a provider sign-in
/// shows that step. A chat draws its held messages in its thread instead
/// (`CloudHeldMessageRow`).
struct CloudQueuedMessagesView: View {
  /// The account machine key the chat is saved under, and the chat id.
  let accountMachineKey: String
  let chatId: String
  /// Puts a failed message's text back in the composer. Nil: no "Put back".
  var onPutBack: ((String) -> Void)? = nil
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var cancelling: String?
  /// Why the last Cancel did not work, by message id (the server's sentence).
  @State private var cancelError: (messageId: String, message: String)?

  var body: some View {
    let messages = store.visibleMessages(machineKey: accountMachineKey, chatId: chatId)
    if !messages.isEmpty {
      VStack(alignment: .trailing, spacing: 8) {
        ForEach(messages, id: \.messageId) { message in
          row(message, heldBySignIn: cloudQueuedHeldBySignIn(message, in: messages))
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      // The transcript scrolls under this inset: keep the rows readable.
      .background(ADEColor.pageBackground.opacity(0.94))
      .adeInspectable("CloudLane.Queued")
    }
  }

  private func row(_ message: CloudChatQueuedMessage, heldBySignIn: Bool) -> some View {
    VStack(alignment: .trailing, spacing: 6) {
      if let text = message.text, !text.isEmpty {
        Text(text)
          .font(.body)
          .foregroundStyle(ADEColor.textPrimary)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(ADEColor.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
          .frame(maxWidth: .infinity, alignment: .trailing)
      }
      HStack(spacing: 6) {
        if message.state == "queued" || message.state == "sending" {
          ProgressView().controlSize(.mini)
        }
        Text(statusText(message, heldBySignIn: heldBySignIn))
          .font(.caption)
          .foregroundStyle(message.state == "failed" ? ADEColor.danger : ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        if message.state == "queued" {
          Button(cancelling == message.messageId ? "Cancelling…" : "Cancel") {
            cancelling = message.messageId
            cancelError = nil
            Task {
              if let failure = await store.cancelQueued(machineKey: accountMachineKey, chatId: chatId, messageId: message.messageId, using: syncService) {
                cancelError = (message.messageId, failure)
                // The computer may have taken it meanwhile: show its state now.
                await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
              }
              cancelling = nil
            }
          }
          .font(.caption.weight(.semibold))
          .buttonStyle(.borderless)
          .tint(ADEColor.accent)
          .disabled(cancelling != nil)
        }
        if message.state == "failed" {
          if let onPutBack, let text = message.text, !text.isEmpty {
            Button("Put back") {
              onPutBack(text)
              store.hideFailedMessage(message.messageId)
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(ADEColor.accent)
            .adeInspectable("CloudLane.Queued.PutBack")
          }
          Button("Dismiss") { store.hideFailedMessage(message.messageId) }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(ADEColor.accent)
            .adeInspectable("CloudLane.Queued.Dismiss")
        }
      }
      if let cancelError, cancelError.messageId == message.messageId {
        Text(cancelError.message)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
      if message.state == "waiting_for_sign_in", let signIn = message.signIn {
        CloudSignInStepDetail(signIn: signIn, instanceId: syncService.cloudServerInstances.first { $0.machineKey?.lowercased() == accountMachineKey.lowercased() }?.id) {
          await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
        }
        .padding(12)
        .adeKitCard(padding: nil)
      }
    }
  }

  private func statusText(_ message: CloudChatQueuedMessage, heldBySignIn: Bool) -> String {
    switch message.state {
    case "queued":
      return heldBySignIn ? "Queued · waits for a sign-in on the computer" : "Queued · waking your \(Brand.cloudName) computer…"
    case "sending": return "Sending to the agent…"
    case "waiting_for_sign_in": return "Waiting for a sign-in"
    case "failed":
      guard let error = message.error else { return "Not sent. \(Brand.cloudName) didn't say why." }
      return cloudHeldMessageFailure(error, canPutBack: onPutBack != nil && nonEmptyTrimmed(message.text) != nil)
    default: return "Waiting"
    }
  }
}

/// The messages ADE Cloud holds for a chat, as the chat's thread draws them:
/// each one as the person's own message at the end of the thread, the way
/// a send to an awake computer looks, with the thread's working line while
/// the server moves it. Only a message that needs the person says so: a
/// failed one (with Put back and Dismiss) and one waiting for a sign-in.
/// Every action goes to the chat's own account machine key.
struct WorkCloudHeldThread {
  /// `AccountCloudStore.threadMessages` less the ones the transcript shows.
  var messages: [CloudChatQueuedMessage]
  /// Cancels a queued message; nil when it worked, else the server's sentence.
  var onCancel: @MainActor (String) async -> String?
  /// Puts a failed message's text back in the composer. Nil: no "Put back".
  var onPutBack: (@MainActor (CloudChatQueuedMessage) -> Void)?
  var onDismiss: @MainActor (String) -> Void

  /// The agent is on it: a message the server still moves, or one it just
  /// delivered that the transcript does not show yet.
  var isWorking: Bool {
    messages.contains { $0.isMoving || $0.state == "delivered" }
  }

  /// When the oldest of those was sent, for the working line's clock.
  var workingSince: Date? {
    messages.first { $0.isMoving || $0.state == "delivered" }?.createdAt
      .map { Date(timeIntervalSince1970: $0 / 1000) }
  }

  /// One stand-in user message at the held send's time, so the working
  /// line's clock starts at the send, not at the transcript's last row.
  func workingAnchor(sessionId: String) -> [WorkChatEnvelope] {
    [WorkChatEnvelope(
      sessionId: sessionId,
      timestamp: workDateFormatter.string(from: workingSince ?? Date()),
      sequence: nil,
      event: .userMessage(text: "", attachments: nil, turnId: nil, steerId: nil, deliveryState: nil, processed: nil)
    )]
  }

  /// What a row draws, for its revision: a change reconfigures that row only.
  static func revision(_ message: CloudChatQueuedMessage) -> Int {
    var hasher = Hasher()
    hasher.combine(message.state)
    hasher.combine(message.text)
    hasher.combine(message.error)
    return hasher.finalize()
  }
}

/// The held messages on their own, for a chat the phone cannot draw yet
/// (no cached row, or its thread still loading): the same rows and working
/// line the thread draws, so a queued send keeps its bubble and Cancel and a
/// failed one its Put back and Dismiss. Only the destination's loading and
/// unavailable states use it; once the chat view shows, its thread owns them.
struct CloudHeldMessagesStandalone: View {
  let thread: WorkCloudHeldThread
  let sessionId: String

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(thread.messages, id: \.messageId) { message in
          CloudHeldMessageRow(message: message, maxUserBubbleWidth: nil, thread: thread)
        }
        if thread.isWorking {
          WorkActivityIndicator(
            transcript: thread.workingAnchor(sessionId: sessionId),
            precomputedPresentation: WorkActivityIndicator.Presentation(label: "Working", detail: nil, tint: ADEColor.accent),
            isStreaming: true
          )
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
    }
    .defaultScrollAnchor(.bottom)
    .adeInspectable("Work.Chat.CloudHeldStandalone")
  }
}

/// One held message in a chat's thread: the person's own bubble, as any
/// sent message. Under it, only what the person can do: a quiet Cancel
/// while it waits for the computer, the server's sentence with Put back and
/// Dismiss when it failed, a short line while it waits for a sign-in (the
/// sign-in step itself sits above the composer, `CloudQueueSignInSteps`).
struct CloudHeldMessageRow: View {
  let message: CloudChatQueuedMessage
  var maxUserBubbleWidth: CGFloat?
  let thread: WorkCloudHeldThread
  @State private var cancelling = false
  @State private var cancelError: String?

  private var bubble: WorkChatMessage {
    WorkChatMessage(
      id: "cloud-held-\(message.messageId)",
      role: "user",
      markdown: message.text ?? "",
      timestamp: message.createdAt.map { workDateFormatter.string(from: Date(timeIntervalSince1970: $0 / 1000)) } ?? "",
      turnId: nil,
      itemId: nil,
      // A failed one wears the thread's own "Couldn't send" mark.
      deliveryState: message.state == "failed" ? "failed" : nil
    )
  }

  var body: some View {
    VStack(alignment: .trailing, spacing: 2) {
      WorkChatMessageBubble(message: bubble, maxUserBubbleWidth: maxUserBubbleWidth, onOpenFullOutput: {})
      footer
        .frame(maxWidth: maxUserBubbleWidth ?? 360, alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
    .adeInspectable("Work.Chat.CloudHeldMessage", metadata: ["state": message.state])
  }

  /// The state's line, then a failed Cancel's sentence (the message may
  /// have moved on while the Cancel was out), unless the message failed
  /// since: its own sentence, Put back and Dismiss say what happened then.
  private var footer: some View {
    VStack(alignment: .trailing, spacing: 0) {
      stateFooter
      if let cancelError, message.state != "failed" {
        errorText(cancelError)
      }
    }
  }

  @ViewBuilder
  private var stateFooter: some View {
    switch message.state {
    case "queued":
      if cloudQueuedHeldBySignIn(message, in: thread.messages) {
        Text("Waits for a sign-in on the computer")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 2)
          .padding(.top, 1)
      }
      Button {
        cancel()
      } label: {
        Text(cancelling ? "Cancelling…" : "Cancel")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 4)
          .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(cancelling)
      .accessibilityLabel("Cancel this message")
      .accessibilityHint("\(Brand.cloudName) won't send it.")
      .adeInspectable("CloudLane.Queued.Cancel")
    case "failed":
      VStack(alignment: .trailing, spacing: 0) {
        errorText(message.error.map { cloudHeldMessageFailure($0, canPutBack: thread.onPutBack != nil && nonEmptyTrimmed(message.text) != nil) }
          ?? "\(Brand.cloudName) didn't say why.")
        HStack(spacing: 4) {
          if let onPutBack = thread.onPutBack, nonEmptyTrimmed(message.text) != nil {
            actionButton("Put back", hint: "Puts the text back in the message field.") { onPutBack(message) }
              .adeInspectable("CloudLane.Queued.PutBack")
          }
          actionButton("Dismiss", hint: "Removes it from the chat.") { thread.onDismiss(message.messageId) }
            .adeInspectable("CloudLane.Queued.Dismiss")
        }
      }
    case "waiting_for_sign_in":
      Text("Waiting for a sign-in")
        .font(.caption2.weight(.semibold))
        .foregroundStyle(ADEColor.textMuted)
        .padding(.horizontal, 2)
        .padding(.top, 1)
    default:
      EmptyView()
    }
  }

  private func errorText(_ text: String) -> some View {
    Text(text)
      .font(.caption2)
      .foregroundStyle(ADEColor.danger)
      .multilineTextAlignment(.trailing)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 2)
      .padding(.top, 2)
  }

  private func actionButton(_ title: String, hint: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.accent)
        .padding(.horizontal, 6)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint(hint)
  }

  private func cancel() {
    guard !cancelling else { return }
    cancelling = true
    cancelError = nil
    Task { @MainActor in
      cancelError = await thread.onCancel(message.messageId)
      cancelling = false
    }
  }
}

/// The sign-in a held message waits for, above the chat's composer: the
/// step to finish (`CloudSignInStepDetail`), nothing else. The message
/// itself is in the thread.
struct CloudQueueSignInSteps: View {
  let accountMachineKey: String
  let chatId: String
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  private var syncService: SyncService { syncPublishes.service }

  var body: some View {
    let waiting = store.threadMessages(machineKey: accountMachineKey, chatId: chatId)
      .filter { $0.state == "waiting_for_sign_in" && $0.signIn != nil }
    if !waiting.isEmpty {
      VStack(spacing: 8) {
        ForEach(waiting, id: \.messageId) { message in
          if let signIn = message.signIn {
            CloudSignInStepDetail(signIn: signIn, instanceId: syncService.cloudServerInstances.first { $0.machineKey?.lowercased() == accountMachineKey.lowercased() }?.id) {
              await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
            }
            .padding(12)
            .adeKitCard(padding: nil)
          }
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .adeInspectable("CloudLane.Queued.SignIn")
    }
  }
}

extension View {
  /// Follows the messages ADE Cloud holds for a cloud chat while the chat is
  /// open and the app is in front (the thread draws them, see
  /// `WorkCloudHeldThread`), and shows the sign-in step one waits for above
  /// the composer. When one leaves the queue the chat reads again: from the
  /// computer once it is up, else from the saved copy.
  func followsCloudQueue(fleetKey: String?, sessionId: String) -> some View {
    modifier(CloudQueueFollowModifier(fleetKey: fleetKey, sessionId: sessionId))
  }
}

private struct CloudQueueFollowModifier: ViewModifier {
  let fleetKey: String?
  let sessionId: String
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  @Environment(\.scenePhase) private var scenePhase

  private var accountKey: String? {
    let sync = syncPublishes.service
    guard let fleetKey, sync.isCloudFleetKey(fleetKey) else { return nil }
    return sync.cloudAccountMachineKey(fleetKey: fleetKey)
  }

  func body(content: Content) -> some View {
    content
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if let accountKey {
          CloudQueueSignInSteps(accountMachineKey: accountKey, chatId: sessionId)
        }
      }
      // Runs again when a send queues a message, when a sign-in lets one
      // move again, and when the app comes back.
      .task(id: "\(accountKey ?? "")|\(sessionId)|\(scenePhase == .active)|\(store.movingMessageCount(machineKey: accountKey ?? "", chatId: sessionId))") {
        guard let accountKey, let fleetKey, scenePhase == .active else { return }
        let sync = syncPublishes.service
        await AccountCloudStore.shared.followQueue(machineKey: accountKey, chatId: sessionId, using: sync) {
          // A message left the queue: the computer is up. Read the server's
          // list, connect with no wake, and read the chat again.
          sync.refreshCloudServerIfStale(force: true)
          await sync.cloudServerReadTask?.value
          if sync.cloudServerInstance(fleetKey: fleetKey)?.isAwake == true {
            if fleetKey == sync.focusedMachineKey {
              // The phone's own link: the fleet never dials it. The person's
              // send asked for it, so an automatic reconnect turned off for
              // this session (after a pairing or a disconnect) doesn't refuse it.
              await sync.dialFocusedLinkForPerson()
            } else {
              _ = await sync.machineFleet?.connect(machineKey: fleetKey, timeout: .seconds(20), wake: false)
            }
          }
          if let key = sync.chatThreadKey(for: sessionId) {
            sync.chatThreadRequestSnapshot(key, reason: "cloud queue delivered")
          }
        }
      }
  }
}
