import Foundation
import OSLog
import SwiftUI

private let cloudLaunchLog = Logger(subsystem: "com.ade.ios", category: "cloud-launches")

// A chat on ADE Cloud started from the phone with no computer of the
// person's own: `POST /cloud/launches` on the account server, with the
// account project's id. The server makes the computer, clones the repo, waits
// for the provider sign-in and sends the first message, which it keeps, so
// the app may close. The web app sends the same request
// (`apps/desktop/src/renderer/state/accountCloudLaunches.ts`); the contract
// is `apps/account-directory/src/cloud/contract.ts` (read in
// `CloudLaunchContract.swift`; start args in `CloudLaunchArgs.swift`, setup
// steps in `CloudSetupSteps.swift`).

// MARK: - Store

/// When a sign-in read or save started: the account and the sign-in revision
/// then (`AccountCloudLaunchStore.signInsStamp()`).
struct AccountSignInsStamp: Equatable {
  fileprivate let account: Int
  fileprivate let revision: Int
}

/// The phone's ADE Cloud chat launches: the ones it started, and the
/// account's active ones from any device (`GET /cloud/launches?active=1`), so
/// a launch started on the web shows here too. While a launch is in
/// progress and the app is in front, each is read again with a backoff from
/// 3 s to 10 s; nothing is read while none is in progress.
@MainActor
final class AccountCloudLaunchStore: ObservableObject {
  static let shared = AccountCloudLaunchStore()

  struct Entry: Identifiable, Equatable {
    var id: String { launchId }
    let launchId: String
    /// `github.com/owner/repo`, lowercased.
    var origin: String?
    var prompt: String
    var provider: String?
    var modelId: String?
    var record: CloudLaunchRecord?
    /// The start itself failed: the server refused, or it never got the start.
    var startError: String?
    /// Cancelled, but its computer's delete is owed: the server's sentence
    /// (it deletes it later, every minute, and charges nothing from the cancel).
    var deleteOwed: String?
    /// The start got no clear answer (a timeout, a gateway error, a dropped
    /// connection), so the launch is followed by its id: the server may have
    /// kept it and made the computer anyway. The message is the one to show if
    /// the server turns out not to have it (a 404) or sent it back to `draft`.
    var answerLost: String?
    /// The start surely did not reach ADE Cloud as a launch (signed out, a
    /// file upload failed, or the server refused it), so nothing runs under
    /// this id. With no answer at all it may have: the launch stays, with Retry.
    var startNeverReached = false
    /// The start this phone sent; a launch found from another device uses its record's `request`.
    var body: RemoteJSONValue?
    /// `chat` (a chat and its first message) or `lane` (a lane alone, as "New
    /// computer" for a lane kept without one starts it).
    var kind: String = "chat"
    var laneId: String?
    var laneName: String?
    /// When this phone first knew the launch: its message's time on the launch's chat page.
    var startedAt = Date()
    /// This phone started it (not read from the account's list): its new
    /// computer connects on its own once it runs (`connectWhenReady`).
    var startedHere = false
    /// The files sent with the first message, as its bubble shows them on
    /// this phone (`workCloudLaunchShownFiles`): an image by its thumbnail, a
    /// file by its name. A launch read from another device uses the names in
    /// its record's request (`requestFiles`).
    var shownFiles: [AgentChatFileRef] = []

    var isLane: Bool { kind == "lane" }
    /// The model the chat answers with: the server's record once it names a
    /// free model (a "Start with … instead" from any device, also after a
    /// failed setup), else this phone's pick at Send.
    var shownModelId: String? {
      if let recorded = record?.modelId, workIsFreeModel(recorded) { return recorded }
      return modelId ?? record?.modelId
    }
    /// The provider of `shownModelId`.
    var shownProvider: String? {
      if let recorded = record?.modelId, workIsFreeModel(recorded) { return record?.provider ?? provider }
      return provider ?? record?.provider
    }
    /// A start whose answer was lost is followed as in progress, even over an
    /// older failed record (a Retry): the server may run it already.
    var inProgress: Bool { startError == nil && (answerLost != nil || (record?.inProgress ?? true)) }
    /// The start failed, the launch failed, or it was cancelled.
    var failed: Bool { startError != nil || (answerLost == nil && record?.failed == true) }
    var cancelled: Bool { record?.cancelled == true }
    /// The launch's page can queue a message now.
    var canQueueMessages: Bool { !isLane && startError == nil && record?.takesMessages == true }
    /// Still worth reading again: in progress, a lane launch whose computer
    /// runs its checkout and setup (it ends `done` or `failed`), or a chat
    /// launch running before the server has named its chat (the card's Open
    /// chat needs that id).
    var awaitsChat: Bool {
      guard startError == nil else { return false }
      if answerLost != nil { return true }
      guard let record else { return false }
      return record.inProgress || (record.state == "running" && (isLane || record.sessionId == nil))
    }
  }

  /// A file the first message carries: uploaded to the launch before its start.
  struct LaunchFile: Equatable {
    let fileId: String
    let name: String
    let contentType: String
    let data: Data
  }

  @Published private(set) var entries: [Entry] = []
  /// Files not yet on the server, per launch: a retried start sends the rest.
  private var pendingFiles: [String: [LaunchFile]] = [:]
  /// Launches whose start (uploads, then the start call) is running.
  private var startingLaunchIds: Set<String> = []
  /// Launches whose start was sent and got no clear answer (a lost
  /// response, a timeout): the launch may exist on ADE Cloud, so a later
  /// refusal never makes it discardable.
  private var startsMaybeMade: Set<String> = []
  /// Finished or failed launches the person hid on this phone, kept per
  /// account for two weeks (the server lists a failure for a day), as the
  /// desktop keeps them (`accountCloudLaunches.ts`). Never shared between accounts.
  @Published private var hiddenIds: Set<String> = []
  /// The account whose hidden ids `hiddenIds` holds; nil before the first read.
  private var hiddenIdsUserId: String?
  /// Launches this app run already connected on its own (`connectWhenReady`).
  private var autoConnectedLaunchIds: Set<String> = []
  /// The connect of a launch's new computer still out: the automatic one and
  /// the launch page's share it (`connectComputer`).
  private var connectTasks: [String: Task<CloudLaunchConnectOutcome, Never>] = [:]
  /// What each launch's connect waits on now (the page's progress line);
  /// cleared when it ends.
  @Published private(set) var connectPhases: [String: CloudLaunchConnectPhase] = [:]
  /// A launch whose page Work opens next, asked from outside Work (the Hub's
  /// send). Work takes it once the account project it names shows.
  @Published private(set) var pageRequest: CloudLaunchPageRequest?
  /// A message whose send got no clear answer, per launch: sending the same
  /// text again reuses its id, so a send that did reach ADE Cloud is not kept twice.
  private var unconfirmedMessages: [String: (text: String, messageId: String)] = [:]
  /// Each chat launch's messages after the first, as the server last listed
  /// them: the launch's page shows them as queued bubbles.
  @Published private(set) var laterMessages: [String: [CloudLaunchMessage]] = [:]
  /// Launches whose last message read got no answer: the page says so, with Try again.
  @Published private(set) var messageReadFailed: Set<String> = []
  /// Sends that went through, per launch: a message read out during one may
  /// predate it and is dropped, so it can't hide the message just sent.
  private var messageSends: [String: Int] = [:]
  @Published private(set) var catalog: CloudModelCatalog?
  @Published private(set) var catalogError: String?
  /// Provider sign-ins ADE desktop carried to ADE Cloud (`carried` of
  /// `GET /cloud/sign-ins`), read with the catalog. Empty until read.
  @Published private(set) var carriedSignIns: [String: Bool] = [:]
  /// The whole answer of that read, for the new chat's free default
  /// (`workCloudNothingSignedIn`). Nil until read.
  @Published private(set) var accountSignIns: CloudAccountSignIns?

  private var pollTask: Task<Void, Never>?
  /// Bumped for each poll loop and by `reset`: a loop clears the handle only while it is still the current one.
  private var pollGeneration = 0
  /// Bumped by `reset`: an answer to a read the last account made lands nowhere.
  private var accountGeneration = 0
  /// The account generation whose ADE Cloud sign-ins were read: a read that
  /// failed or was cancelled leaves it behind, so the next load reads again.
  private var signInsReadGeneration: Int?
  /// Bumped when a save's answer lands or the sign-ins may have changed: a
  /// read that started before it is older than what the store knows.
  private var signInsRevision = 0
  private var activeReadAt: Date?
  private static let lastModelKey = "ade.cloudChat.lastModel.v1"

  func entries(forOrigin origin: String, instances: [CloudServerInstance] = []) -> [Entry] {
    let key = origin.lowercased()
    return entries.filter {
      $0.origin == key && $0.record?.state != "cancelled" && !hiddenIds.contains($0.launchId)
        && !isReplaced($0.launchId, instances: instances)
    }
  }

  /// A failed launch whose lane runs on another computer now: a later launch
  /// replaced it, so it is nothing to retry (a Retry would give the lane a
  /// second computer). The web's rule (`WebCloudSetupCards`).
  func isReplaced(_ launchId: String, instances: [CloudServerInstance]) -> Bool {
    guard let record = entries.first(where: { $0.launchId == launchId })?.record,
          record.state == "failed",
          let laneId = record.laneId.flatMap({ nonEmptyTrimmed($0) }) else { return false }
    return instances.contains { instance in
      instance.laneId == laneId && instance.id != record.instanceId && !instance.isGone && instance.status != "deleting"
    }
  }

  /// Hide: a finished or failed launch's card leaves this phone's project page.
  func hide(_ launchId: String) {
    loadHiddenIfNeeded()
    hiddenIds.insert(launchId)
    guard let userId = hiddenIdsUserId else { return }
    var saved = Self.savedHidden(userId)
    saved[launchId] = Date().timeIntervalSince1970
    let kept = saved.sorted { $0.value > $1.value }.prefix(Self.hiddenMax)
    UserDefaults.standard.set(Dictionary(uniqueKeysWithValues: kept.map { ($0.key, $0.value) }), forKey: Self.hiddenKey(userId))
  }

  private static let hiddenKeepSeconds: TimeInterval = 14 * 24 * 60 * 60
  private static let hiddenMax = 200

  private static func hiddenKey(_ userId: String) -> String {
    "ade.cloudLaunches.hidden.v1.\(userId)"
  }

  /// The account's hidden launch ids with when each was hidden, the old ones left out.
  private static func savedHidden(_ userId: String) -> [String: Double] {
    let raw = UserDefaults.standard.dictionary(forKey: hiddenKey(userId)) ?? [:]
    let now = Date().timeIntervalSince1970
    return raw.compactMapValues { $0 as? Double }.filter { now - $0.value < hiddenKeepSeconds }
  }

  /// Reads the signed-in account's hidden ids once per account.
  private func loadHiddenIfNeeded() {
    let userId = AccountService.shared.identity?.userId
    guard userId != hiddenIdsUserId else { return }
    hiddenIdsUserId = userId
    hiddenIds = userId.map { Set(Self.savedHidden($0).keys) } ?? []
  }

  func isHidden(_ launchId: String) -> Bool {
    hiddenIds.contains(launchId)
  }

  func loadCatalogIfNeeded(using sync: SyncService) async {
    let generation = accountGeneration
    let needsCatalog = catalog == nil
    let needsSignIns = signInsReadGeneration != generation
    guard needsCatalog || needsSignIns else { return }
    guard let client = await sync.cloudServerClient() else { return }
    // Told only after both reads, and only for this account: the bump
    // restarts the suggestion's task, which would cancel the sign-in read
    // below while it waits on this.
    var catalogRead = false
    defer { if catalogRead && generation == accountGeneration { WorkModelCatalogRevision.shared.bump() } }
    if needsCatalog {
      do {
        let read = try await client.modelCatalog()
        guard generation == accountGeneration else { return }
        catalog = read
        catalogError = nil
        catalogRead = true
      } catch {
        guard generation == accountGeneration else { return }
        catalogError = cloudServerFailureMessage(error)
      }
    }
    guard needsSignIns else { return }
    // Whether a desktop-only sign-in (Antigravity) already reached ADE Cloud.
    guard generation == accountGeneration else { return }
    let stamp = signInsStamp()
    do {
      noteAccountSignIns(try await client.accountSignIns(), readAt: stamp)
    } catch {
      cloudLaunchLog.notice("cloud_launches read=sign_ins failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    }
  }

  /// The new chat screen opened: its next load (when DAEX Cloud is picked)
  /// reads the account's sign-ins again, so a sign-in or key saved or removed
  /// elsewhere since reaches the free default. Reads nothing by itself.
  func signInsMayHaveChanged() {
    signInsReadGeneration = nil
    signInsRevision &+= 1
  }

  /// Take this when a sign-in read or save starts, and pass it back with its answer.
  func signInsStamp() -> AccountSignInsStamp {
    AccountSignInsStamp(account: accountGeneration, revision: signInsRevision)
  }

  /// The answer of a sign-in read (`GET /cloud/sign-ins`). The store keeps it
  /// only while the account is the same and no save or change came after
  /// the read started.
  func noteAccountSignIns(_ answer: CloudAccountSignIns, readAt stamp: AccountSignInsStamp) {
    guard stamp == signInsStamp() else { return }
    keepSignIns(answer)
  }

  /// The answer of a key save or removal. The store keeps it while the
  /// account is the same, and drops every read that started before it.
  func noteAccountSignIns(_ answer: CloudAccountSignIns, savedAt stamp: AccountSignInsStamp) {
    guard stamp.account == accountGeneration else { return }
    signInsRevision &+= 1
    keepSignIns(answer)
  }

  private func keepSignIns(_ answer: CloudAccountSignIns) {
    carriedSignIns = answer.carried
    accountSignIns = answer
    signInsReadGeneration = accountGeneration
  }

  /// The model the picker starts on: the last one used, when the list still
  /// has it, else the first provider that signs in on the computer.
  func defaultModel() -> (provider: String, modelId: String)? {
    guard let catalog else { return nil }
    if let saved = UserDefaults.standard.dictionary(forKey: Self.lastModelKey) as? [String: String],
       let provider = saved["provider"], let modelId = saved["modelId"],
       catalog.providers.first(where: { $0.provider == provider })?.models.contains(where: { $0.id == modelId }) == true {
      return (provider, modelId)
    }
    let first = catalog.providers.first { $0.remoteSignIn == "device" || $0.remoteSignIn == "url_paste" } ?? catalog.providers.first
    guard let first else { return nil }
    let modelId = first.models.contains(where: { $0.id == first.defaultModelId }) ? first.defaultModelId : first.models.first?.id
    return modelId.map { (first.provider, $0) }
  }

  /// Reads the account's active launches, at most every 20 s unless forced.
  func refreshActive(using sync: SyncService, force: Bool = false) async {
    // Before the first list shows: a launch hidden on an earlier run stays off the page.
    loadHiddenIfNeeded()
    if !force, let at = activeReadAt, Date().timeIntervalSince(at) < 20 { return }
    activeReadAt = Date()
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return }
    // Each known launch's state before the read: a Retry or a poll that moves it meanwhile is newer than this list.
    let statesBefore = Dictionary(entries.map { ($0.launchId, $0.record?.state) }, uniquingKeysWith: { first, _ in first })
    let list: [CloudLaunchRecord]
    do {
      list = try await client.activeLaunches()
    } catch {
      guard generation == accountGeneration else { return }
      // The next look (a page that opens, or 20 s later) tries again.
      activeReadAt = nil
      Self.noteReadFailed("active", error)
      return
    }
    guard generation == accountGeneration else { return }
    for summary in list {
      if let index = entries.firstIndex(where: { $0.launchId == summary.launchId }) {
        // A launch this phone knows: another device may have retried it. The
        // full record (with its request) stays while the state is the same.
        if entries[index].record?.state != summary.state,
           statesBefore[summary.launchId].map({ $0 == entries[index].record?.state }) ?? true {
          Self.take(summary, into: &entries[index])
        }
        continue
      }
      entries.append(Entry(
        launchId: summary.launchId,
        origin: summary.projectOrigin?.lowercased(),
        prompt: summary.prompt ?? "",
        provider: summary.provider,
        modelId: summary.modelId,
        record: summary,
        kind: summary.kind ?? "chat",
        laneId: summary.laneId,
        laneName: summary.laneName
      ))
    }
    // The list's summaries carry no request: read each failed launch in full, so Retry has it.
    for entry in entries where entry.record?.state == "failed" && entry.body == nil && entry.record?.request == nil {
      guard let record = try? await client.launch(entry.launchId), generation == accountGeneration else { continue }
      patch(entry.launchId) { $0.record = record }
    }
    guard generation == accountGeneration else { return }
    connectWhenReady(using: sync)
    poll(using: sync)
  }

  /// Starts a chat on ADE Cloud for one of the account's projects: on a new
  /// cloud lane named from the prompt, or on an existing cloud lane
  /// (`existingLane`, its lane id and name), with or without a computer.
  /// Answers the launch id.
  @discardableResult
  func start(
    accountProjectId: String,
    origin: String,
    prompt: String,
    provider: String,
    modelId: String,
    effort: String? = nil,
    fast: Bool = false,
    runtimeMode: String? = nil,
    copilotContextTier: String? = nil,
    copilotAutoTier: String? = nil,
    displayText: String? = nil,
    contextAttachments: [RemoteJSONValue] = [],
    files: [(name: String, contentType: String, data: Data)] = [],
    existingLane: (id: String, name: String)? = nil,
    existingBranch: String? = nil,
    newLaneName: String? = nil,
    os: String? = nil,
    sizeId: String? = nil,
    sizeChoice: String? = nil,
    shownFiles: [AgentChatFileRef] = [],
    using sync: SyncService,
    onCreated: (@MainActor (String) -> Void)? = nil
  ) async -> String {
    UserDefaults.standard.set(["provider": provider, "modelId": modelId], forKey: Self.lastModelKey)
    let launchId = UUID().uuidString.lowercased()
    let messageId = Self.newMessageId()
    // The access mode the composer shows, never a fixed `default` (a Bypass
    // pick started a chat that asked for every edit).
    let permission = runtimeMode.map {
      cloudLaunchPermissionFields(provider: provider, runtimeMode: $0, copilotContextTier: copilotContextTier, copilotAutoTier: copilotAutoTier)
    } ?? (permissions: "default", create: [:])
    var chat: [String: RemoteJSONValue] = [
      "provider": .string(provider),
      "modelId": .string(modelId),
      "permissions": .string(permission.permissions),
      "prompt": .string(prompt),
      "messageId": .string(messageId),
    ]
    if let effort = effort.flatMap({ nonEmptyTrimmed($0) }) { chat["effort"] = .string(effort) }
    if fast { chat["fast"] = .bool(true) }
    // The server takes the files first, then a start that names each by id and size.
    let launchFiles = files.enumerated().map { index, file in
      LaunchFile(fileId: "f\(index)-\(launchId.prefix(8))", name: file.name, contentType: file.contentType, data: file.data)
    }
    if !launchFiles.isEmpty {
      chat["attachments"] = .array(launchFiles.map { file in
        .object([
          "fileId": .string(file.fileId),
          "name": .string(file.name),
          "contentType": .string(file.contentType),
          "sizeBytes": .number(Double(file.data.count)),
        ])
      })
      pendingFiles[launchId] = launchFiles
    }
    var fields: [String: RemoteJSONValue] = [
      "launchId": .string(launchId),
      "kind": .string("chat"),
      // The server reads the origin from the account's project.
      "project": .object(["accountProjectId": .string(accountProjectId)]),
      "chat": .object(chat),
      "madeBy": .object(["kind": .string("person")]),
    ]
    // The app's launch args (`cloudLaunchAppArgs`), which the computer lays
    // under the facts above (`launchPayloadOf`): the provider's own access
    // fields and the message's shown text. The first message's text travels
    // once, in `chat.prompt`. Ids into one machine's stores (a provider
    // account, a preset, a stored key) stay out, as on the web.
    var message: [String: RemoteJSONValue] = ["text": .string("")]
    if let displayText = displayText.flatMap({ nonEmptyTrimmed($0) }), displayText != prompt.trimmingCharacters(in: .whitespacesAndNewlines) {
      message["displayText"] = .string(displayText)
    }
    // Issues ride the message as the desktop sends them: the computer adds
    // them to the prompt and links them to the chat.
    if !contextAttachments.isEmpty { message["contextAttachments"] = .array(contextAttachments) }
    // Kept within the server's cap, so a long issue or shown text never
    // refuses the whole start; Retry sends this same body. Without them the
    // chat would lose its issue or run looser than the pick, so a start
    // whose own settings are over the cap is refused here, never sent bare.
    guard let appArgs = cloudLaunchAppArgs(create: permission.create, message: message) else {
      pendingFiles[launchId] = nil
      entries.insert(Entry(
        launchId: launchId,
        origin: origin.lowercased(),
        prompt: prompt,
        provider: provider,
        modelId: modelId,
        startError: cloudLaunchTooBigMessage,
        startNeverReached: true,
        startedHere: true,
        shownFiles: shownFiles
      ), at: 0)
      onCreated?(launchId)
      return launchId
    }
    fields["launch"] = appArgs
    // A DAEX Cloud Mac, only for a new lane the person picked it for (Linux is left out).
    if os == "mac", existingLane == nil { fields["os"] = .string("mac") }
    // A new Linux lane's size, as the desktop sends it: `picked` when the
    // person chose it, `default` (the server may start a bigger one when
    // this project's setup needed it before) when the phone kept its default.
    if os != "mac", existingLane == nil, let sizeId = sizeId.flatMap({ nonEmptyTrimmed($0) }) {
      fields["sizeId"] = .string(sizeId)
      if let sizeChoice { fields["sizeChoice"] = .string(sizeChoice) }
    }
    if let existingLane {
      // Only a lane whose computer was deleted starts here (a lane with a
      // computer starts its chat on that computer): its new computer checks
      // out the lane's branch, not a fresh one from the default branch.
      var lane: [String: RemoteJSONValue] = ["id": .string(existingLane.id), "name": .string(existingLane.name)]
      if let existingBranch = existingBranch.flatMap({ nonEmptyTrimmed($0) }) { lane["existingBranch"] = .string(existingBranch) }
      fields["lane"] = .object(lane)
    } else {
      // A new lane's color: the first one no lane the phone lists for this
      // project uses (its computer holds only this lane, so it can't tell).
      let color = LaneColorPalette.nextAvailableColor(amongLanes: await sync.listedLanes(forOrigin: origin))
      var lane: [String: RemoteJSONValue] = [:]
      if let color { lane["color"] = .string(color) }
      if let newLaneName = newLaneName.flatMap({ nonEmptyTrimmed($0) }) {
        // The computer's brain renames the lane and its branch with the AI name.
        lane["name"] = .string(newLaneName)
        lane["autoName"] = .bool(true)
      }
      if !lane.isEmpty { fields["lane"] = .object(lane) }
    }
    let body: RemoteJSONValue = .object(fields)
    entries.insert(Entry(
      launchId: launchId,
      origin: origin.lowercased(),
      prompt: prompt,
      provider: provider,
      modelId: modelId,
      body: body,
      startedHere: true,
      shownFiles: shownFiles
    ), at: 0)
    // The launch is listed from here on, so its page can show the start itself.
    onCreated?(launchId)
    await runStart(launchId, body: body, using: sync)
    return launchId
  }

  /// Asks Work to open `launchId`'s page once `accountProjectId` shows there.
  func requestPage(_ launchId: String, accountProjectId: String) {
    pageRequest = CloudLaunchPageRequest(launchId: launchId, accountProjectId: accountProjectId)
  }

  /// Work took the request (or it no longer applies).
  func clearPageRequest(_ request: CloudLaunchPageRequest) {
    if pageRequest == request { pageRequest = nil }
  }

  /// "New computer" for a lane ADE kept without one, as the desktop's
  /// (`useStartLaneOnNewComputer`): a lane launch for the same lane id, on its
  /// branch on GitHub, at the old computer's size when today's sizes still
  /// have it (else ADE Cloud's default). No chat and no first message; the
  /// computer brings back the lane's saved chats. Answers the launch id.
  @discardableResult
  func startLaneOnNewComputer(_ lane: CloudLaneWithoutComputer, sizeId: String?, os: String? = nil, using sync: SyncService) async -> String? {
    guard let origin = lane.projectOrigin.flatMap({ nonEmptyTrimmed($0) }), let branch = lane.branchName else { return nil }
    let launchId = UUID().uuidString.lowercased()
    var fields: [String: RemoteJSONValue] = [
      "launchId": .string(launchId),
      "kind": .string("lane"),
      "project": .object(["origin": .string(origin)]),
      // The desktop's `cloudLaneRestartBranchRef`: the branch as GitHub has it.
      "lane": .object([
        "id": .string(lane.laneId),
        "name": .string(lane.laneName),
        "existingBranch": .string("origin/\(branch)"),
      ]),
      "madeBy": .object(["kind": .string("person")]),
    ]
    // The lane keeps the color its saved chats carry, else the one the
    // project overview gives it (its CLI and shell copies count there too).
    let savedColor = sync.cloudSavedChats.first(where: { $0.laneId == lane.laneId && $0.laneColor != nil })?.laneColor
      ?? CloudAtRestStore.shared.lane(machineKey: lane.formerMachineKey, laneId: lane.laneId)?.laneColor
    if let color = savedColor,
       case .object(var laneFields)? = fields["lane"] {
      laneFields["color"] = .string(color)
      fields["lane"] = .object(laneFields)
    }
    if let sizeId { fields["sizeId"] = .string(sizeId) }
    // A kept Mac lane starts on a Mac again (only while the catalog offers one).
    if os == "mac" { fields["os"] = .string("mac") }
    let body: RemoteJSONValue = .object(fields)
    entries.insert(Entry(
      launchId: launchId,
      origin: origin.lowercased(),
      prompt: "",
      body: body,
      kind: "lane",
      laneId: lane.laneId,
      laneName: lane.laneName,
      startedHere: true
    ), at: 0)
    await runStart(launchId, body: body, using: sync)
    return launchId
  }

  /// The newest lane launch for a lane that this phone shows (not hidden).
  /// This kept lane's launch from "New computer", while the phone shows it.
  /// One that made the lane's former computer is over: that computer was
  /// freed since, and the lane may get another.
  ///
  /// Only the newest launch for the lane counts: when it made the former
  /// computer, every older one is over too. A hidden one that is still on its
  /// way keeps holding New computer, so a second computer can't start.
  func laneLaunch(for lane: CloudLaneWithoutComputer) -> Entry? {
    guard let newest = entries.first(where: { $0.isLane && $0.laneId == lane.laneId && $0.record?.state != "cancelled" }) else { return nil }
    if let former = lane.formerInstanceId, newest.record?.instanceId == former { return nil }
    if hiddenIds.contains(newest.launchId) && !newest.awaitsChat { return nil }
    return newest
  }

  /// Lane launches still on their way, or failed and not hidden: `origin`'s, or every project's.
  func openLaneLaunches(origin: String?) -> [Entry] {
    let key = origin?.lowercased()
    return entries.filter { entry in
      entry.isLane && (key == nil || entry.origin == key) && entry.record?.state != "cancelled"
        && !hiddenIds.contains(entry.launchId)
    }
  }

  /// Starts again a launch whose start failed, or whose computer failed
  /// before its agent started (the same id, `retry`).
  func retry(_ launchId: String, using sync: SyncService) async {
    // A launch another computer replaced never starts again.
    guard !isReplaced(launchId, instances: sync.cloudServerInstances) else { return }
    guard let index = entries.firstIndex(where: { $0.launchId == launchId }),
          case .object(var fields)? = entries[index].body ?? entries[index].record?.request else { return }
    if entries[index].record != nil { fields["retry"] = .bool(true) }
    entries[index].startError = nil
    entries[index].answerLost = nil
    await runStart(launchId, body: .object(fields), using: sync)
  }

  private func runStart(_ launchId: String, body: RemoteJSONValue, using sync: SyncService) async {
    // One start per launch at a time: two cards retrying it would upload and
    // drop each other's files.
    guard !startingLaunchIds.contains(launchId) else { return }
    startingLaunchIds.insert(launchId)
    defer { startingLaunchIds.remove(launchId) }
    let generation = accountGeneration
    let maybeMade = startsMaybeMade.contains(launchId)
    guard let client = await sync.cloudServerClient() else {
      patch(launchId) {
        $0.startError = "Sign in to \(Brand.name) to start a chat on \(Brand.cloudName)."
        $0.startNeverReached = !maybeMade
      }
      return
    }
    // Each file goes once; a failed upload stops here and Retry sends the rest.
    while let file = pendingFiles[launchId]?.first {
      do {
        _ = try await client.uploadLaunchFile(launchId: launchId, fileId: file.fileId, data: file.data, contentType: file.contentType)
        // Signed out or another account meanwhile: start nothing for it.
        guard generation == accountGeneration else { return }
        pendingFiles[launchId]?.removeAll { $0.fileId == file.fileId }
      } catch {
        guard generation == accountGeneration else { return }
        let reason = cloudServerFailureMessage(error)
        patch(launchId) {
          $0.startError = "\(Brand.name) couldn't send \(file.name) to \(Brand.cloudName). \(reason)"
          // The start goes after the files: this one was not sent (an
          // earlier attempt may still have made the launch).
          $0.startNeverReached = !maybeMade
        }
        return
      }
    }
    pendingFiles[launchId] = nil
    do {
      let record = try await client.startLaunch(body)
      guard generation == accountGeneration else { return }
      patch(launchId) {
        $0.record = record
        $0.startError = nil
        $0.answerLost = nil
        $0.startNeverReached = false
      }
      startsMaybeMade.remove(launchId)
      poll(using: sync)
      // A resend of the same id can answer with a launch that already runs.
      connectWhenReady(using: sync)
    } catch {
      guard generation == accountGeneration else { return }
      let message = cloudServerFailureMessage(error)
      // A 409 (`create_in_progress`) means a start under this id is still
      // making the computer: the launch exists, so its page stays and Retry
      // sends the same id. A new id would make a second computer.
      let conflict: Bool = {
        if case .server(409, _)? = error as? CloudServerClient.Failure { return true }
        return false
      }()
      let refused = Self.isClearRefusal(error) && !conflict
      if !refused { startsMaybeMade.insert(launchId) }
      // No clear answer: the server may have kept the start and makes the
      // computer without this phone, so the launch is read by its id. Only a
      // 404 there (or a launch back in `draft`) shows the error with Retry.
      if !Self.isClearRefusal(error) {
        patch(launchId) {
          $0.answerLost = message
          $0.startError = nil
          $0.startNeverReached = false
        }
        poll(using: sync)
        return
      }
      let neverReached = refused && !startsMaybeMade.contains(launchId)
      patch(launchId) {
        $0.startError = message
        $0.answerLost = nil
        $0.startNeverReached = neverReached
      }
      // Every cloud computer of the plan is taken: the card with the ways out.
      if case .computerLimit(let limit)? = error as? CloudServerClient.Failure {
        CloudLaneActions.shared.showComputerLimit(limit)
      }
    }
  }

  /// The server answered no, so it kept nothing under the id. Not a lost
  /// answer, an unreadable one or a server error: those may have gone through.
  private static func isClearRefusal(_ error: Error) -> Bool {
    switch error as? CloudServerClient.Failure {
    case .refused?, .computerLimit?, .noAccess?, .unauthorized?: return true
    case .server(let status, _)?: return (400..<500).contains(status)
    default: return false
    }
  }

  /// Cancels a launch still on its way. Answers the server's reason when it refused.
  /// `deleteComputer`: the person confirmed a warning that the work done on its computer goes too.
  func cancel(_ launchId: String, deleteComputer: Bool = false, using sync: SyncService) async -> String? {
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return "Sign in to \(Brand.name) to cancel this chat." }
    do {
      let record = try await client.cancelLaunch(launchId, deleteComputer: deleteComputer)
      if generation == accountGeneration {
        patch(launchId) { entry in
          Self.take(record, into: &entry)
          entry.deleteOwed = nil
        }
      }
      return nil
    } catch CloudServerClient.Failure.refused(code: Self.deleteOwedCode, let message) {
      // The cancel went through; only its computer's delete waits, and the
      // server keeps trying. Say so on the launch until a cancel sent again
      // finds the computer gone.
      if generation == accountGeneration {
        patch(launchId) { entry in
          entry.record?.state = "cancelled"
          entry.deleteOwed = message
        }
      }
      return nil
    } catch {
      return cloudServerFailureMessage(error)
    }
  }

  static let deleteOwedCode = "computer_delete_owed"

  /// What came of "Start with … instead".
  enum FreeModelAnswer: Equatable {
    case started
    /// The account hasn't agreed to DAEX Free Models yet: the sheet once,
    /// then one more call. The server's sentence, for when that call is refused too.
    case needsConsent(String)
    case failed(String)
  }

  /// "Start with … instead" on a launch waiting on a sign-in: the server
  /// starts its chat on the offered DAEX Free Model, on the same computer.
  func startOnFreeModel(_ launchId: String, freeModel: CloudLaunchSignIn.FreeModel, using sync: SyncService) async -> FreeModelAnswer {
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return .failed("Sign in to \(Brand.name) again, then try again.") }
    do {
      let record = try await client.startLaunchOnFreeModel(launchId)
      guard generation == accountGeneration else { return .started }
      patch(launchId) {
        Self.take(record, into: &$0)
        Self.moveToFreeModel(freeModel, into: &$0)
      }
      // The answer can already be a running chat: connect it as a start does.
      connectWhenReady(using: sync)
      poll(using: sync)
      return .started
    } catch CloudServerClient.Failure.refused(let code, let message) {
      switch code {
      case "free_models_consent": return .needsConsent(message)
      case "launch_not_waiting":
        // The step is over: the launch as it is now.
        await refresh(launchId, using: sync)
        return .started
      default: return .failed(message)
      }
    } catch {
      return .failed(cloudServerFailureMessage(error))
    }
  }

  /// After "Start with … instead": the page and a later Retry name the free
  /// model, never the provider the person chose to skip. A server record that
  /// already names it is the truth (the saved start goes, Retry sends the
  /// server's); one that still names the first provider gets its chat
  /// rewritten for the Retry.
  private static func moveToFreeModel(_ model: CloudLaunchSignIn.FreeModel, into entry: inout Entry) {
    let freeProvider = "opencode"
    entry.modelId = model.modelId
    if entry.record?.modelId == model.modelId {
      entry.body = nil
      entry.provider = entry.record?.provider ?? freeProvider
      return
    }
    entry.provider = freeProvider
    if case .object(var fields)? = entry.record?.request ?? entry.body, case .object(var chat)? = fields["chat"] {
      chat["provider"] = .string(freeProvider)
      chat["modelId"] = .string(model.modelId)
      fields["chat"] = .object(chat)
      entry.body = .object(fields)
    }
  }

  /// Reads one launch again now (after a sign-in step).
  func refresh(_ launchId: String, using sync: SyncService) async {
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return }
    let record: CloudLaunchRecord
    do {
      record = try await client.launch(launchId)
    } catch {
      Self.noteReadFailed("status", error)
      return
    }
    guard generation == accountGeneration else { return }
    patch(launchId) { Self.take(record, into: &$0) }
    connectWhenReady(using: sync)
    poll(using: sync)
  }

  private func patch(_ launchId: String, _ change: (inout Entry) -> Void) {
    guard let index = entries.firstIndex(where: { $0.launchId == launchId }) else { return }
    change(&entries[index])
  }

  /// Reads a chat launch's messages again (its page shows the later ones).
  func loadMessages(_ launchId: String, using sync: SyncService) async {
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return }
    let sendsBefore = messageSends[launchId, default: 0]
    let messages: [CloudLaunchMessage]
    do {
      messages = try await client.launchMessages(launchId)
    } catch {
      Self.noteReadFailed("messages", error)
      if generation == accountGeneration { messageReadFailed.insert(launchId) }
      return
    }
    guard generation == accountGeneration else { return }
    messageReadFailed.remove(launchId)
    // A launch from another device lists with no message: the first one is row 1.
    if let first = messages.first(where: { $0.seq == 1 }),
       entries.first(where: { $0.launchId == launchId })?.prompt.isEmpty == true {
      patch(launchId) { $0.prompt = first.text }
    }
    guard messageSends[launchId, default: 0] == sendsBefore else { return }
    var later = messages.filter { $0.seq > 1 }.sorted { $0.seq < $1.seq }
    // A message still on its way stays at the end until its send answers.
    later += (laterMessages[launchId] ?? []).filter { optimistic in
      optimistic.state == Self.sendingState && !later.contains { $0.messageId == optimistic.messageId }
    }
    if laterMessages[launchId] != later { laterMessages[launchId] = later }
  }

  /// Sends a message to a chat launch whose chat doesn't run yet: ADE Cloud
  /// keeps it and the computer sends it after the first one. Answers the
  /// sentence to show when the server refused it.
  func addMessage(_ launchId: String, text: String, using sync: SyncService) async -> String? {
    let generation = accountGeneration
    guard let client = await sync.cloudServerClient() else { return "Sign in to \(Brand.name) to send this message." }
    let messageId = unconfirmedMessages[launchId].flatMap { $0.text == text ? $0.messageId : nil } ?? Self.newMessageId()
    unconfirmedMessages[launchId] = (text, messageId)
    // Shown at once as "Sending", as the desktop does; the server's row replaces it.
    var shown = laterMessages[launchId] ?? []
    if !shown.contains(where: { $0.messageId == messageId }) {
      shown.append(CloudLaunchMessage(
        messageId: messageId,
        seq: (shown.map(\.seq).max() ?? 1) + 1,
        text: text,
        state: Self.sendingState,
        createdAt: Date().timeIntervalSince1970 * 1000
      ))
      laterMessages[launchId] = shown
    }
    do {
      let message = try await client.addLaunchMessage(launchId, messageId: messageId, text: text)
      guard generation == accountGeneration else { return nil }
      unconfirmedMessages[launchId] = nil
      messageSends[launchId, default: 0] += 1
      var later = (laterMessages[launchId] ?? []).filter { $0.messageId != message.messageId }
      later.append(message)
      laterMessages[launchId] = later.sorted { $0.seq < $1.seq }
      return nil
    } catch {
      // The draft gets the text back: the bubble goes.
      if generation == accountGeneration {
        laterMessages[launchId]?.removeAll { $0.messageId == messageId && $0.state == Self.sendingState }
      }
      cloudLaunchLog.warning("cloud_launch message=add failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
      CrashReporting.breadcrumb("cloud_launch", message: "message_add_failed", data: [:])
      guard generation == accountGeneration else { return cloudServerFailureMessage(error) }
      let failure = error as? CloudServerClient.Failure
      // A clear answer: the server kept nothing under this id.
      if Self.isClearRefusal(error) { unconfirmedMessages[launchId] = nil }
      // `chat_ready` or `launch_closed`: the launch moved on. Read it now, so
      // the page opens the chat (with this message as its draft) or shows
      // why, without waiting for the next poll.
      if case .server(409, _)? = failure {
        await refresh(launchId, using: sync)
      }
      return cloudServerFailureMessage(error)
    }
  }

  /// The state of a message shown before its send answered (never a server state).
  static let sendingState = "phone_sending"

  /// A launch message id the server takes (`^[A-Za-z0-9_-]{1,64}$`).
  private static func newMessageId() -> String {
    "msg_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(24)
  }

  /// Connects a launch's new computer so its chat or lane lists in Work
  /// (`connectLaunchedCloudComputer`). One connect at a time per launch: the
  /// automatic one and the page's Open chat share it. `wake`: the person
  /// tapped Wake on the page.
  @discardableResult
  func connectComputer(_ launchId: String, wake: Bool = false, using sync: SyncService) async -> CloudLaunchConnectOutcome {
    if let running = connectTasks[launchId] { return await running.value }
    guard let entry = entries.first(where: { $0.launchId == launchId }),
          let instanceId = entry.record?.instanceId.flatMap({ nonEmptyTrimmed($0) }) else { return .computerGone }
    let origin = entry.origin ?? entry.record?.projectOrigin
    let chatId = entry.isLane ? nil : entry.record?.sessionId.flatMap { nonEmptyTrimmed($0) }
    let generation = accountGeneration
    let task = Task { @MainActor [weak self] in
      await sync.connectLaunchedCloudComputer(instanceId: instanceId, chatId: chatId, origin: origin, wake: wake) { phase in
        guard let self, generation == self.accountGeneration else { return }
        self.connectPhases[launchId] = phase
      }
    }
    connectTasks[launchId] = task
    // The page that started it owns it: leaving the page ends it.
    let outcome = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    if generation == accountGeneration {
      connectTasks[launchId] = nil
      connectPhases[launchId] = nil
    }
    return outcome
  }

  /// Once a launch this phone started runs (its chat exists, or a lane
  /// launch's computer has the lane), the phone connects that new computer,
  /// so the chat lists in Work while the app stays open. One try, and one
  /// more 10 s later; after that the launch page's Open chat tries again. A
  /// launch from another device connects only when its page opens: a
  /// connect keeps the computer live, and that is the person's choice.
  private func connectWhenReady(using sync: SyncService) {
    for entry in entries where entry.startedHere
      && !autoConnectedLaunchIds.contains(entry.launchId)
      && !hiddenIds.contains(entry.launchId) {
      guard entry.startError == nil, let record = entry.record, record.instanceId != nil else { continue }
      let ready = entry.isLane ? record.reachedRunning : record.sessionId != nil
      guard ready else { continue }
      autoConnectedLaunchIds.insert(entry.launchId)
      let launchId = entry.launchId
      let generation = accountGeneration
      Task { @MainActor [weak self] in
        for attempt in 0..<2 {
          guard let self, generation == self.accountGeneration else { return }
          switch await self.connectComputer(launchId, using: sync) {
          // Final answers: a second try would say the same.
          case .ready, .computerGone, .otherProject, .answersAsAnother: return
          case .accountUnread, .pairingFailed, .notAnswering, .notListed, .cancelled: break
          }
          if attempt == 0 { try? await Task.sleep(for: .seconds(10)) }
        }
      }
    }
  }

  /// One loop for every launch in progress; it ends when none is left.
  private func poll(using sync: SyncService) {
    guard pollTask == nil, entries.contains(where: { $0.awaitsChat && !hiddenIds.contains($0.launchId) }) else { return }
    pollGeneration += 1
    let generation = pollGeneration
    pollTask = Task { @MainActor [weak self] in
      var delay: UInt64 = 3
      while let self, !Task.isCancelled {
        try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
        if Task.isCancelled { break }
        // Paused while the app is in the background.
        if UIApplication.shared.applicationState != .active { delay = 10; continue }
        let open = self.entries.filter { $0.awaitsChat && !self.hiddenIds.contains($0.launchId) }
        if open.isEmpty { break }
        guard let client = await sync.cloudServerClient() else { break }
        var changed = false
        for entry in open {
          let record: CloudLaunchRecord
          do {
            record = try await client.launch(entry.launchId)
          } catch {
            if Task.isCancelled || self.pollGeneration != generation { break }
            // A start whose answer was lost, and the server has no launch under
            // its id: it never got the start. The error and Retry (same id) now.
            if case .noAccess? = error as? CloudServerClient.Failure, let lost = entry.answerLost {
              changed = true
              self.patch(entry.launchId) {
                $0.startError = lost
                $0.answerLost = nil
              }
              continue
            }
            // The last record stays; the next tick reads it again.
            Self.noteReadFailed("status", error)
            continue
          }
          // A reset while this read was out: the loop is cancelled, and its answer is the last account's.
          if Task.isCancelled || self.pollGeneration != generation { break }
          if record != entry.record || entry.answerLost != nil {
            changed = true
            self.patch(entry.launchId) { Self.take(record, into: &$0) }
          }
        }
        if changed { self.connectWhenReady(using: sync) }
        delay = changed ? 3 : min(delay + 2, 10)
      }
      // After a reset a newer loop may own the handle: clear only this one's.
      if let self, self.pollGeneration == generation { self.pollTask = nil }
    }
  }

  /// A launch read from the server. Following a lost answer, a launch back in
  /// `draft` (a start with files the server refused with a 5xx) ends with the
  /// kept error and Retry; any other state goes on as a normal start.
  private static func take(_ record: CloudLaunchRecord, into entry: inout Entry) {
    entry.record = record
    guard let lost = entry.answerLost else { return }
    entry.answerLost = nil
    if record.state == "draft" { entry.startError = lost }
  }

  /// A read failed; the last record stays and the next read tries again.
  private static func noteReadFailed(_ read: String, _ error: Error) {
    cloudLaunchLog.warning("cloud_launch read=\(read, privacy: .public) failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    CrashReporting.breadcrumb("cloud_launch", message: "read_failed", data: ["read": read])
  }

  /// An account change: the last account's launches go.
  #if DEBUG
  /// Fixture screens only: a model list (or a failed read) and launches, with no account server.
  func seedPreview(catalog: CloudModelCatalog?, catalogError: String?, entries: [Entry]) {
    self.catalog = catalog
    self.catalogError = catalogError
    self.entries = entries
    activeReadAt = Date.distantFuture
  }
  #endif

  func reset() {
    pollTask?.cancel()
    pollTask = nil
    pollGeneration += 1
    carriedSignIns = [:]
    accountSignIns = nil
    accountGeneration += 1
    entries = []
    pendingFiles = [:]
    // The next account reads its own on its first look.
    hiddenIds = []
    hiddenIdsUserId = nil
    autoConnectedLaunchIds = []
    startsMaybeMade = []
    connectTasks = [:]
    connectPhases = [:]
    pageRequest = nil
    unconfirmedMessages = [:]
    messageSends = [:]
    messageReadFailed = []
    laterMessages = [:]
    activeReadAt = nil
  }
}

/// A launch page Work opens for a send made outside Work (`requestPage`).
struct CloudLaunchPageRequest: Equatable {
  let launchId: String
  let accountProjectId: String
}
