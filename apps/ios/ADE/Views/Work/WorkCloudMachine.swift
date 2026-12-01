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
          switch await cloudSaveFreeModelsConsent(CloudSponsoredState.granted) {
          case .success(let state):
            guard state.granted else { return "\(Brand.name) couldn't save that. Try again." }
            consentOpen = false
            startOnFreeModel(afterConsent: true)
            return nil
          case .failure(let failure):
            return failure.message
          }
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
        line("The model is free with ads. The computer is charged as usual, from when this wait started.", muted: true)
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

// MARK: - The cloud button's state and its sheet

/// The cloud button's mark (`CloudLanePower` in desktop's `cloudLaneStatus.ts`).
enum CloudLanePower: Equatable {
  case awake, asleep, waking, stopping, trouble

  /// The mark's words (`cloudLanePowerText`). A DAEX Cloud Mac never sleeps:
  /// it stops (only its drive is kept) and starts again, or waits for a free Mac.
  func text(macPhase: CloudMacPhase?) -> String {
    guard let macPhase else {
      switch self {
      case .awake: return "Awake"
      case .asleep: return "Asleep"
      case .waking: return "Waking"
      case .stopping: return "Going to sleep"
      case .trouble: return "Needs a look"
      }
    }
    switch self {
    case .awake: return CloudMacPhase.running.label
    case .waking: return macPhase == .queued ? CloudMacPhase.queued.label : CloudMacPhase.starting.label
    case .stopping: return CloudMacPhase.stopping.label
    case .asleep: return CloudMacPhase.stopped.label
    case .trouble: return macPhase == .startFailed || macPhase == .driveLost ? macPhase.label : "Needs a look"
    }
  }

  var tone: ADEKitTone {
    switch self {
    case .awake: return .ok
    case .waking, .stopping: return .warn
    case .asleep: return .neutral
    case .trouble: return .crit
    }
  }
}

/// The mark for a cloud lane's computer, from what the phone reads (never a
/// wake). Nil where the lines at the top say it instead: a deleted computer,
/// a failed wake, a refusal. `stopAsked`: a Sleep from this phone is on its
/// way, so it reads going to sleep from the tap (desktop's pending power).
func cloudLanePower(state: CloudLaneState?, computer: CloudLaneComputerWords, stopAsked: Bool) -> CloudLanePower? {
  switch state {
  case nil, .deleted?, .wakeFailed?, .refused?:
    return nil
  case .waking?:
    return .waking
  case .awake?:
    // A Mac saving its drive reads stopped on the server while its link may still be up: still stopping.
    return stopAsked || computer.macPhase == .stopping ? .stopping : .awake
  case .asleep?:
    if stopAsked || computer.macPhase == .stopping || computer.stopping { return .stopping }
    if computer.unavailable != nil { return .trouble }
    if computer.macPhase == .startFailed || computer.macPhase == .driveLost { return .trouble }
    if computer.macPhase == .queued || computer.macPhase == .starting { return .waking }
    return .asleep
  }
}

/// One line of the cloud sheet: its text, a quieter detail after it, a tone.
struct CloudLaneStatusLine: Equatable, Identifiable {
  enum Tone: Equatable { case ok, warn, crit }
  let key: String
  let text: String
  var tone: Tone? = nil
  var detail: String? = nil
  var id: String { key }
}

/// One labelled fact of a running computer: "This run", "Credits left", "When work stops".
struct CloudLaneStatusFact: Equatable, Identifiable {
  let key: String
  let label: String
  let text: String
  var tone: CloudLaneStatusLine.Tone? = nil
  var id: String { key }
}

/// The price now: the rate, the other price beside it, and one sentence why.
struct CloudLaneStatusPrice: Equatable {
  let text: String
  var other: String? = nil
  var why: String? = nil
  /// The price with ads (true), the full price beside a cheaper one (false), one price (nil).
  var reduced: Bool? = nil
}

/// What the cloud sheet says about a lane's computer (`CloudLaneStatusModel`).
struct CloudLaneStatusModel: Equatable {
  var isMac: Bool
  /// "Mac · 6 CPU · 8 GB", "Linux · Medium · 4 CPU · 8 GB" ("now …" while a move runs).
  var identity: String
  /// "Awake", "Setting up", "Stopped", "Waking…".
  var stateText: String
  /// The lane's setup while a launch still sets it up, else nil.
  var setup: String?
  /// The lane's move while it runs, else nil.
  var job: CloudLaneStatusLine?
  /// A move runs now: no sleep or size change starts meanwhile.
  var changing: Bool
  /// Stopped or asleep with nothing wrong: the short lines instead of the running facts.
  var resting: Bool
  var price: CloudLaneStatusPrice?
  var facts: [CloudLaneStatusFact]
  var restingLines: [CloudLaneStatusLine]
  /// Trouble and the server's sentences, always shown.
  var alerts: [CloudLaneStatusLine]
  /// The rest, behind "Details".
  var details: [CloudLaneStatusLine]
  /// The title's short form at the largest text sizes, so it stays on one
  /// line: "Linux · Medium", "Mac"; the CPU and memory move under it (`specs`).
  var kindAndSize: String? = nil
  /// "4 CPU · 8 GB" ("now …" while a move runs and there is no size word).
  var specs: String? = nil
}

/// "42m", "3h 5m", "2d 4h": how long it has been awake (`formatUptime`).
func cloudUptimeText(_ ms: Double) -> String {
  let minutes = max(0, Int((ms / 60_000).rounded(.down)))
  if minutes < 60 { return "\(max(1, minutes))m" }
  let hours = minutes / 60
  if hours < 24 { return minutes % 60 > 0 ? "\(hours)h \(minutes % 60)m" : "\(hours)h" }
  let days = hours / 24
  return hours % 24 > 0 ? "\(days)d \(hours % 24)h" : "\(days)d"
}

/// "Renews Dec 13", "Ends Dec 13", "Plus from Dec 13", "Payment failed",
/// "Resets Dec 13" (`heroPeriodChip`, in its order); nil before billing is read.
func cloudPeriodChipText(_ account: CloudPhoneAccount) -> String? {
  guard let billing = account.billing else { return nil }
  let end = cloudDate(billing.periodEnd)
  if billing.cancelAtPeriodEnd == true { return "Ends \(end)" }
  if billing.notice == "past_due" { return "Payment failed" }
  if let next = billing.nextPlanId, next != account.currentPlanId { return "\(cloudPlanLabel(next)) from \(end)" }
  return account.plan == "paid" ? "Renews \(end)" : "Resets \(end)"
}

/// A quota's tone by the percent left (`usageLeftLevel`).
private func cloudUsageLeftTone(_ percentLeft: Double) -> CloudLaneStatusLine.Tone? {
  if percentLeft <= 5 { return .crit }
  if percentLeft <= 20 { return .warn }
  return nil
}

/// "7.5", "18": a disk figure as the desktop menu writes it.
private func cloudLaneGbText(_ gb: Double) -> String {
  let shown = gb >= 10 ? gb.rounded() : (gb * 10).rounded() / 10
  return shown.formatted(.number.precision(.fractionLength(0...1)).grouping(.never))
}

private func cloudMinutesWords(_ minutes: Int) -> String {
  minutes == 1 ? "1 minute" : "\(minutes) minutes"
}

/// The lane's running move as the desktop menu titles it, with the server's
/// sentence after it. Nil with no running move.
func cloudLaneMoveLine(_ move: CloudServerMove?, laneName: String, tiers: [CloudPhoneTier]) -> CloudLaneStatusLine? {
  guard let move, !move.isFinished else { return nil }
  let to = move.sizeId.flatMap { id in tiers.first { $0.id == id }?.label }
  let title = to.map { "Moving \(laneName) to \(cloudSizeArticle($0)) \($0) computer" } ?? "Moving \(laneName) to \(move.kindWords)"
  return CloudLaneStatusLine(key: "job", text: title, detail: cloudPhoneWords(move.message))
}

/// The cloud sheet's model: desktop's `cloudLaneStatusModel`, line for line.
/// Every fact is from a read in hand (the account's computer list, the
/// account, the status read, the lane's launch and move); a missing one is
/// left out. The server decides every price, count and reason: this only
/// words them. `now` in ms; `timeText` words a time of day ("3:40 PM").
func cloudLaneStatusModel(
  power: CloudLanePower,
  instance: CloudServerInstance?,
  live: CloudComputerLiveStatus?,
  account: CloudPhoneAccount?,
  adWords: CloudAdPriceWords?,
  now: Double,
  job: CloudLaneStatusLine? = nil,
  setup: String? = nil,
  timeText: (Double) -> String
) -> CloudLaneStatusModel {
  let isMac = instance?.isMac == true
  let macPhase: CloudMacPhase? = isMac ? CloudMacPhase(instance?.mac, state: instance.map { cloudPhoneMachineState(serverStatus: $0.status) }) : nil
  let offer = isMac ? account?.macOffer : nil
  let words = CloudBalanceWords(account)
  let scale = words.scale
  let ads = adWords?.pricing.ads
  // A move that runs: the computer won't sleep on its idle clock, so that line is left out; the move's line says what happens.
  let changing = job != nil
  let tier: CloudPhoneTier? = isMac ? nil : instance?.resources.flatMap {
    cloudPhoneTier(type: instance?.type, cpu: $0.cpu, memoryGb: $0.memory, in: cloudPhoneTiers(account?.catalog))
  }

  // What it is.
  let cpu = isMac ? (instance?.resources?.cpu ?? offer?.cpu) : instance?.resources?.cpu
  let memory = isMac ? (instance?.resources?.memory ?? offer?.memoryGb) : instance?.resources?.memory
  let shape = [tier?.label, cpu.map { "\($0) CPU" }, memory.map { "\(cloudGbText($0)) GB" }].compactMap { $0 }.joined(separator: " · ")
  let identity = [isMac ? "Mac" : "Linux", shape.isEmpty ? nil : (changing ? "now \(shape)" : shape)].compactMap { $0 }.joined(separator: " · ")
  let kindAndSize = [isMac ? "Mac" : "Linux", tier.map { changing ? "now \($0.label)" : $0.label }].compactMap { $0 }.joined(separator: " · ")
  let specsText = [cpu.map { "\($0) CPU" }, memory.map { "\(cloudGbText($0)) GB" }].compactMap { $0 }.joined(separator: " · ")
  let specs: String? = specsText.isEmpty ? nil : (changing && tier == nil ? "now \(specsText)" : specsText)

  // Its state, with the setup: a computer that is on but still cloning is not ready yet.
  let shownSetup = power == .awake || power == .waking ? setup : nil
  let unavailable = instance?.unavailable
  let powerWord = unavailable != nil ? CloudMacWords.unavailableLabel : power.text(macPhase: macPhase)
  let stateText = shownSetup != nil ? "Setting up" : power == .waking ? "\(powerWord)…" : powerWord

  var alerts: [CloudLaneStatusLine] = []
  var details: [CloudLaneStatusLine] = []
  // The server's sentence for a computer it can't wake now; nothing here can start it.
  if let unavailable { alerts.append(.init(key: "unavailable", text: unavailable, tone: .warn)) }
  if isMac, let macPhase, macPhase != .running, macPhase != .stopped, let sentence = CloudMacWords.sentence(instance?.mac) {
    // Where the Mac is (waiting, starting, saving its drive), or why its start failed.
    let bad = macPhase == .startFailed || macPhase == .driveLost
    alerts.append(.init(key: "mac", text: sentence, tone: bad ? .warn : nil))
  }
  if power == .awake, let live {
    if let restarts = live.restarts, restarts > 0 {
      let since = isMac ? "started" : "woke"
      alerts.append(.init(key: "restarts", text: restarts == 1 ? "Restarted once since it \(since)" : "Restarted \(restarts) times since it \(since)", tone: .warn))
    }
    if live.outOfMemory == true || live.memory == "critical" {
      alerts.append(.init(key: "memory", text: "It ran out of memory", tone: .crit, detail: isMac ? nil : "A bigger size has more memory."))
    } else if live.memory == "pressure" {
      alerts.append(.init(key: "memory", text: "Memory is running low", tone: .warn, detail: isMac ? nil : "A bigger size has more memory."))
    }
  }

  // Its disk (a Mac's drive, as its last stop saved it), behind Details unless it runs low.
  let gib = 1024.0 * 1024 * 1024
  let limitGb = instance?.resources?.disk ?? live?.disk?.limitBytes.map { $0 / gib }
  let usedGb = live?.disk?.usedBytes.map { $0 / gib } ?? instance?.diskUsage?.totalGb
  var disk: CloudLaneStatusLine?
  if isMac {
    disk = CloudMacWords.driveText(instance?.mac).map { CloudLaneStatusLine(key: "disk", text: "Drive \($0)") }
  } else if let usedGb, let limitGb, limitGb > 0 {
    disk = CloudLaneStatusLine(
      key: "disk",
      text: "Disk \(cloudLaneGbText(min(usedGb, limitGb))) of \(cloudLaneGbText(limitGb)) GB used",
      tone: cloudUsageLeftTone(max(0, 100 - usedGb / limitGb * 100))
    )
  }
  if let disk {
    if disk.tone == .warn || disk.tone == .crit { alerts.append(disk) } else { details.append(disk) }
  }

  // Its work on GitHub: not there yet is always shown; all there goes behind Details. Unknown says nothing.
  if let work = instance?.laneWork, let unpushed = work.unpushed {
    let checked = work.checkedAt.map { "Checked \(cloudAgo($0, now: Date(timeIntervalSince1970: now / 1000)))" }
    if unpushed {
      alerts.append(.init(key: "work", text: "Some work isn't on GitHub yet", tone: .warn, detail: checked))
    } else {
      details.append(.init(key: "work", text: work.prState == "merged" ? "All work on GitHub · pull request merged" : "All work on GitHub", tone: .ok, detail: checked))
    }
  }

  let credits: CloudLaneStatusFact? = account.map { account in
    let left = account.hoursLeftMilli
    let included = max(1, account.hours.includedMilli)
    return CloudLaneStatusFact(
      key: "credits",
      label: "Credits left",
      text: [words.amount(left), cloudPeriodChipText(account)].compactMap { $0 }.joined(separator: " · "),
      tone: cloudUsageLeftTone(Double(left) / Double(included) * 100)
    )
  }

  // What it costs when on, from the catalog's prices (both under Pricing v3), for a computer that isn't on now:
  // "4 credits a minute with ads · 5 with no ads", "Free with ads · 5 credits an hour with no ads", "Free", "2.5 credits an hour".
  let rateWhenOn: String? = isMac
    ? offer.flatMap { $0.creditMilliPerMinute > 0 ? cloudRateText(fullMilli: $0.creditMilliPerMinute, adMilli: $0.adCreditMilliPerMinute, ads: ads, scale: scale, unit: .minute) : nil }
    : tier.map { cloudRateText(fullMilli: Double($0.multiplierMilli), adMilli: $0.adMultiplierMilli.map(Double.init), ads: ads, scale: scale) }
  let whenOn: (String) -> String = { "When on: \($0)" }

  // Stopped or asleep with nothing wrong: four short lines at most.
  if power == .asleep && unavailable == nil {
    let driveGb = instance?.mac?.drive?.sizeGb ?? offer?.driveGb
    var restingLines: [CloudLaneStatusLine] = [
      // The state pill above already says Asleep or Stopped.
      .init(key: "state", text: "Not using credits."),
      .init(
        key: "kept",
        text: !isMac ? "Its files are kept."
          : driveGb.map { "Its \(cloudGbText($0)) GB drive is kept." } ?? "Its drive is kept."
      ),
      .init(
        key: "start",
        text: isMac ? "Your next message starts it." : "Your next message wakes it.",
        detail: rateWhenOn.map(whenOn)
      ),
    ]
    if let unpushed = alerts.firstIndex(where: { $0.key == "work" }) { restingLines.append(alerts.remove(at: unpushed)) }
    if let credits { details.insert(.init(key: "credits", text: "\(credits.label): \(credits.text)", tone: credits.tone), at: 0) }
    return CloudLaneStatusModel(isMac: isMac, identity: identity, stateText: stateText, setup: nil, job: job, changing: changing, resting: true, price: nil, facts: [], restingLines: restingLines, alerts: alerts, details: details, kindAndSize: kindAndSize, specs: specs)
  }

  // The price now. Pricing v3: the server's price for this computer and its reason. Before it: the size's rate.
  var price: CloudLaneStatusPrice?
  if power == .awake {
    if let adWords, let listed = adWords.pricing.computer(instance?.id) {
      // A Mac's price comes an hour from the server; it reads a minute.
      let now = CloudLanePriceNow(listed, perMinute: isMac)
      let unit: CloudRateUnit = isMac ? .minute : .hour
      let other = adWords.otherPrice(now, unit: unit)
      price = CloudLaneStatusPrice(
        text: adWords.priceNowRate(now.rateMilli, unit: unit),
        other: other,
        why: adWords.whyLine(now, timeText: timeText),
        reduced: other == nil ? nil : now.isAd
      )
    } else if adWords == nil, let rateWhenOn {
      price = CloudLaneStatusPrice(text: rateWhenOn)
    }
  } else if isMac {
    // A Mac costs something only while it is on: waiting, starting, stopping or a failed start say so.
    let idlePhase: CloudMacPhase? = power == .waking ? (macPhase == .queued ? .queued : .starting) : macPhase == .running ? .stopping : macPhase
    if let idle = cloudMacIdlePriceText(idlePhase) { price = CloudLaneStatusPrice(text: idle, why: rateWhenOn.map(whenOn)) }
  }

  var facts: [CloudLaneStatusFact] = []
  if power == .awake {
    let activity = live?.activity
    var run: [String] = []
    if let since = live?.awakeSince, since <= now { run.append("On for \(cloudUptimeText(now - since))") }
    if activity?.busy == true {
      let agents = activity?.runningAgents ?? 0
      run.append(agents > 0 ? (agents == 1 ? "1 agent running" : "\(agents) agents running") : "Working")
    }
    if !run.isEmpty { facts.append(.init(key: "run", label: "This run", text: run.joined(separator: " · "))) }
    if let credits { facts.append(credits) }
    if !changing {
      let stops: String
      if let activity, activity.busy != true, let sleepsAt = activity.sleepsAt {
        let minutes = Int(((sleepsAt - now) / 60_000).rounded())
        stops = isMac
          ? (minutes >= 1 ? "Idle. Stops in \(cloudMinutesWords(minutes))." : "Idle. Stopping soon.")
          : (minutes >= 1 ? "Idle. Sleeps in \(cloudMinutesWords(minutes))." : "Idle. Going to sleep soon.")
      } else if isMac {
        // An older server's offer has no `stopAfterIdleMinutes`: desktop's words for it.
        stops = offer?.stopAfterIdleMinutes.map { "Stops \(cloudMinutesWords($0)) after work ends." }
          ?? "Stops a few minutes after work ends."
      } else {
        stops = "Sleeps soon after work ends."
      }
      facts.append(.init(key: "stops", label: "When work stops", text: stops))
    }
  } else if let credits, power != .trouble {
    details.insert(.init(key: "credits", text: "\(credits.label): \(credits.text)", tone: credits.tone), at: 0)
  }

  return CloudLaneStatusModel(isMac: isMac, identity: identity, stateText: stateText, setup: shownSetup, job: job, changing: changing, resting: false, price: price, facts: facts, restingLines: [], alerts: alerts, details: details, kindAndSize: kindAndSize, specs: specs)
}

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
      .accessibilityHint("Shows this computer's state and what you can do with it")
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

  #if DEBUG
  /// The status a fixture screen shows (`duo-cloud-status-*`); nil in the app.
  static var previewLive: CloudComputerLiveStatus?
  #endif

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
    #if DEBUG
    // A fixture's status read: no account server answers there.
    if let preview = Self.previewLive {
      live = preview
      liveRead = .read
      return
    }
    #endif
    syncService.refreshCloudServerIfStale()
    guard let client = await syncService.cloudServerClient() else {
      liveRead = .failed
      return
    }
    liveRead = .reading
    do {
      live = try await client.computerStatus(instanceId: instanceId)
      liveRead = .read
    } catch CloudServerClient.Failure.noAccess {
      // An older server has no status route: today's facts, no failure line.
      liveRead = .unsupported
    } catch {
      if Task.isCancelled { return }
      liveRead = .failed
    }
    if let moves = try? await client.moves() {
      move = moves.first { $0.involves(instanceId) && !$0.isFinished }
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
          timeText: { Date(timeIntervalSince1970: $0 / 1000).formatted(date: .omitted, time: .shortened) }
        )
        statusCard(model, power: power)
        actions(model, power: power, instance: instance, macPhase: computer.macPhase)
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

  private func statusCard(_ model: CloudLaneStatusModel, power: CloudLanePower) -> some View {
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

  @ViewBuilder
  private func actions(_ model: CloudLaneStatusModel, power: CloudLanePower, instance: CloudServerInstance, macPhase: CloudMacPhase?) -> some View {
    let mac = instance.isMac
    let idle = store.deletingSoon(instanceId: instance.id)
    // A Mac starts again with its drive; a lost drive can't, and one the server can't start now offers no start.
    let startable = mac
      ? (power == .asleep || (macPhase == .startFailed && power == .trouble)) && instance.unavailable == nil
      : power == .asleep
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
      if startable {
        let title = mac ? (macPhase == .startFailed ? "Couldn't start · Try again" : "Start the Mac") : "Wake now"
        rows.append(AnyView(actionRow(title, symbol: mac ? "play.circle" : "sun.max") { wake() }))
      }
      if power == .waking {
        rows.append(AnyView(actionRow(mac ? "\(power.text(macPhase: macPhase))…" : "Waking…", symbol: "sun.horizon", disabled: true) {}))
      }
      if !mac, instance.allows("resize"), !model.changing {
        rows.append(AnyView(actionRow("Change size", symbol: "cpu", hint: "Opens this computer's page with its sizes.") {
          CloudLaneActions.shared.manageComputer(instanceId: instance.id)
        }))
      }
      // A Mac also stops on its own a few minutes after work ends; "Stop now" saves its drive at once.
      if power == .awake, !model.changing {
        rows.append(AnyView(actionRow(mac ? "Stop now" : "Sleep now", symbol: mac ? "stop.circle" : "moon") { askSleep(instance) }))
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
  /// terminal asks while its session is open. With no answer it asks anyway.
  private func askSleep(_ instance: CloudServerInstance) {
    let mac = instance.isMac
    let running: Int?
    if inTerminal {
      running = 1
    } else {
      let agents = liveRead == .read ? cloudRunningCount(live) : nil
      running = agents == nil && turnRunning == nil ? nil : max(agents ?? 0, turnRunning == true ? 1 : 0)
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

  /// "Keep this computer": the server restarts its idle clock, with no wake.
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
        CloudLaneActions.shared.toast = ADEToastMessage(text: "Kept \(name)'s computer", kind: .success, detail: "\(Brand.cloudName) won't delete it. Its unused days count again from now.")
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
