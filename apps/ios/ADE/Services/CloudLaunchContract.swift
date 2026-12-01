import Foundation

// The account server's launch contract as the phone reads it
// (`apps/account-directory/src/cloud/contract.ts`): a launch's record, its
// stages, held messages and sign-ins, the catalog, and the client calls.

struct CloudLaunchStage: Decodable, Equatable {
  let id: String
  let status: String
  let detail: String?
  let error: String?

  private enum CodingKeys: String, CodingKey { case id, status, detail, error }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    status = c.lenient(String.self, forKey: .status) ?? "pending"
    detail = c.lenient(String.self, forKey: .detail)
    error = c.lenient(String.self, forKey: .error)
  }
}

/// A message of a chat launch (`GET /cloud/launches/:id/messages`). Row 1 is
/// the first message; the rest are what the person sent before the chat ran.
struct CloudLaunchMessage: Decodable, Equatable, Identifiable {
  var id: String { messageId }
  let messageId: String
  let seq: Int
  let text: String
  /// `queued`, `sending`, `delivered` or `failed`.
  let state: String
  let error: String?
  /// ms since 1970.
  let createdAt: Double?

  private enum CodingKeys: String, CodingKey { case messageId, seq, text, state, error, createdAt }

  init(messageId: String, seq: Int, text: String, state: String, error: String? = nil, createdAt: Double?) {
    self.messageId = messageId
    self.seq = seq
    self.text = text
    self.state = state
    self.error = error
    self.createdAt = createdAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    messageId = try c.decode(String.self, forKey: .messageId)
    seq = c.lenient(Int.self, forKey: .seq) ?? 1
    text = c.lenient(String.self, forKey: .text) ?? ""
    state = c.lenient(String.self, forKey: .state) ?? "queued"
    error = c.lenient(String.self, forKey: .error)
    createdAt = c.lenient(Double.self, forKey: .createdAt)
  }
}

/// What a launch waiting on a provider sign-in shows (`waiting_for_sign_in`).
struct CloudLaunchSignIn: Decodable, Equatable {
  let provider: String
  let label: String
  /// `device`, `url_paste`, `api_key` or `desktop`.
  let kind: String
  let jobId: String?
  let url: String?
  let userCode: String?
  let needsPastedCode: Bool
  let signInId: String?
  /// One sentence from the computer: also why the link or the code changed.
  let reason: String?
  /// When the wait ends (ms since 1970); the launch fails after it. Nil from an older computer.
  let expiresAt: Double?
  /// The server says DAEX Free Models reach this account and the chat can
  /// switch to one: the "Start with … instead" button. Nil hides it.
  let freeModel: FreeModel?
  /// The account has DAEX on a computer of its own: the "Share my sign-ins" line.
  let ownComputer: Bool
  /// The server's line about what the wait costs. Nil, or a nil sentence, shows nothing.
  let charge: Charge?

  struct FreeModel: Decodable, Equatable {
    let modelId: String
    let label: String
  }

  struct Charge: Decodable, Equatable {
    let free: Bool
    let sentence: String?

    private enum CodingKeys: String, CodingKey { case free, sentence }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      free = c.lenient(Bool.self, forKey: .free) ?? false
      sentence = c.lenient(String.self, forKey: .sentence).flatMap { nonEmptyTrimmed($0) }
    }
  }

  private enum CodingKeys: String, CodingKey {
    case provider, label, kind, jobId, url, userCode, needsPastedCode, signInId, reason, expiresAt, freeModel, ownComputer, charge
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    provider = c.lenient(String.self, forKey: .provider) ?? ""
    label = c.lenient(String.self, forKey: .label) ?? ""
    kind = c.lenient(String.self, forKey: .kind) ?? "device"
    jobId = c.lenient(String.self, forKey: .jobId)
    url = c.lenient(String.self, forKey: .url)
    userCode = c.lenient(String.self, forKey: .userCode)
    needsPastedCode = c.lenient(Bool.self, forKey: .needsPastedCode) ?? false
    signInId = c.lenient(String.self, forKey: .signInId)
    reason = c.lenient(String.self, forKey: .reason).flatMap { nonEmptyTrimmed($0) }
    expiresAt = c.lenient(Double.self, forKey: .expiresAt)
    freeModel = c.lenient(FreeModel.self, forKey: .freeModel).flatMap {
      nonEmptyTrimmed($0.modelId) != nil && nonEmptyTrimmed($0.label) != nil ? $0 : nil
    }
    ownComputer = c.lenient(Bool.self, forKey: .ownComputer) ?? false
    charge = c.lenient(Charge.self, forKey: .charge)
  }
}

/// One launch (`CloudLaunchRecord`, or the summary `GET /cloud/launches?active=1` lists).
struct CloudLaunchRecord: Decodable, Equatable {
  let launchId: String
  var state: String
  /// `chat`, `lane` or `machine`; nil from an older server.
  let kind: String?
  let projectOrigin: String?
  let laneId: String?
  let laneName: String?
  let instanceId: String?
  let stages: [CloudLaunchStage]
  let sessionId: String?
  let error: String?
  let signIn: CloudLaunchSignIn?
  /// The chat's provider and model: on a summary, or in the record's request.
  let provider: String?
  let modelId: String?
  let prompt: String?
  /// The first message's files by name, as the start sent them: what its
  /// bubble shows on a device that holds no copy of them.
  let requestFiles: [AgentChatFileRef]
  /// The start as the server keeps it: a Retry from any device sends it again.
  let request: RemoteJSONValue?
  /// `needs_approval`: the page that confirms the computer's sign-in to the account.
  let approvalUrl: String?
  /// `mac` while the launch makes a DAEX Cloud Mac; nil on Linux and from an older server.
  let os: String?
  /// While making on a Mac: the queue or the start, with the server's sentence.
  let mac: CloudMacState?
  /// When the server took the start (ms since 1970); nil from an older server.
  let createdAt: Double?
  /// The server's sentence after a launch that failed or was cancelled in its
  /// sign-in step ("Nothing was charged for the wait."). Nil from an older server.
  let endNote: String?
  /// Someone used the launch's computer before its chat started (a terminal,
  /// another chat): a cancel deletes that work too. Nil from an older server.
  let computerInUse: Bool?
  /// A cancel kept the computer because someone used it (`error` says so);
  /// nil when it was deleted, and from an older server.
  let keptComputerId: String?
  /// The size its computer is now (`small`, `medium`, ...): a Medium once the
  /// server started a default Small bigger (`autoSize`). Nil from an older server.
  let sizeId: String?
  /// Why the computer is bigger than the size the start asked for; nil when it isn't.
  let autoSize: CloudLaunchAutoSize?

  private enum CodingKeys: String, CodingKey {
    case launchId, state, kind, projectOrigin, laneId, laneName, instanceId, stages, sessionId, error, signIn, provider, modelId, request, approval, createdAt, endNote, computerInUse, keptComputerId
    case os, mac, sizeId, autoSize
  }
  private struct Approval: Decodable { let url: String? }
  private struct Request: Decodable {
    struct Chat: Decodable {
      struct File: Decodable { let name: String? }
      let provider: String?
      let modelId: String?
      let prompt: String?
      let attachments: [File]?
    }
    let chat: Chat?
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    launchId = try c.decode(String.self, forKey: .launchId)
    state = c.lenient(String.self, forKey: .state) ?? "making"
    kind = c.lenient(String.self, forKey: .kind)
    projectOrigin = c.lenient(String.self, forKey: .projectOrigin)
    laneId = c.lenient(String.self, forKey: .laneId)
    laneName = c.lenient(String.self, forKey: .laneName)
    instanceId = c.lenient(String.self, forKey: .instanceId)
    stages = c.lenient([CloudLaunchStage].self, forKey: .stages) ?? []
    sessionId = c.lenient(String.self, forKey: .sessionId)
    error = c.lenient(String.self, forKey: .error)
    signIn = c.lenient(CloudLaunchSignIn.self, forKey: .signIn)
    // `request` twice: its chat fields for the row, and all of it, as sent, for a Retry.
    let chatRequest = c.lenient(Request.self, forKey: .request)
    provider = c.lenient(String.self, forKey: .provider) ?? chatRequest?.chat?.provider
    modelId = c.lenient(String.self, forKey: .modelId) ?? chatRequest?.chat?.modelId
    prompt = chatRequest?.chat?.prompt
    requestFiles = (chatRequest?.chat?.attachments ?? []).compactMap { file in
      file.name.flatMap { nonEmptyTrimmed($0) }.map { AgentChatFileRef(path: $0, type: "file") }
    }
    request = c.lenient(RemoteJSONValue.self, forKey: .request)
    approvalUrl = c.lenient(Approval.self, forKey: .approval)?.url
    createdAt = c.lenient(Double.self, forKey: .createdAt)
    endNote = c.lenient(String.self, forKey: .endNote).flatMap { nonEmptyTrimmed($0) }
    computerInUse = c.lenient(Bool.self, forKey: .computerInUse)
    keptComputerId = c.lenient(String.self, forKey: .keptComputerId).flatMap { nonEmptyTrimmed($0) }
    os = c.lenient(String.self, forKey: .os)
    mac = os == "mac" ? c.lenient(CloudMacState.self, forKey: .mac) : nil
    sizeId = c.lenient(String.self, forKey: .sizeId).flatMap { nonEmptyTrimmed($0) }
    autoSize = c.lenient(CloudLaunchAutoSize.self, forKey: .autoSize)
  }

  /// Still on its way to a running chat.
  var inProgress: Bool {
    ["draft", "making", "joining", "needs_approval", "joined", "waiting_for_sign_in"].contains(state)
  }
  /// Failed, or cancelled from some device.
  var failed: Bool { state == "failed" || state == "cancelled" }
  var cancelled: Bool { state == "cancelled" }
  /// The computer runs it: a chat launch's chat, a lane launch's lane.
  var reachedRunning: Bool { state == "running" || state == "done" }
  /// Waits for the person: the computer's sign-in to confirm, or the provider's.
  var waitsForPerson: Bool { state == "needs_approval" || state == "waiting_for_sign_in" }
  /// The server still keeps messages for its chat (`addLaunchMessage`): no
  /// chat yet, and the launch is open.
  var takesMessages: Bool {
    sessionId == nil && !["draft", "done", "failed", "cancelled", "retrying"].contains(state)
  }
}

/// Why a launch's computer is bigger than the size it asked for
/// (`CloudLaunchAutoSize` in contract.ts).
struct CloudLaunchAutoSize: Decodable, Equatable {
  let from: String
  let to: String
  /// `remembered`: this repo's setup needed more memory before. `setup_memory`: this launch's setup did.
  let why: String

  /// The server's own words for it (`cloudAutoSizeSentence`; change both together).
  var sentence: String { cloudAutoSizeSentence(why) }
}

/// `CLOUD_AUTO_SIZE`: the one step a default-size launch takes on its own.
private let cloudAutoSizeFromMemoryGb = 4
private let cloudAutoSizeToLabel = "Medium"

/// `cloudAutoSizeSentence` in contract.ts: the same words on the server, the
/// computer, the CLI and the apps. `checking` and `moving` are a setup that
/// is moving it now.
func cloudAutoSizeSentence(_ why: String) -> String {
  let gb = cloudAutoSizeFromMemoryGb, to = cloudAutoSizeToLabel
  switch why {
  case "remembered": return "\(to): this repo's setup needed more than \(gb) GB before."
  case "checking": return "Setup needed more than this computer's memory. \(Brand.name) is checking whether it can move it to \(to)…"
  case "moving": return "Setup needed more than \(gb) GB, so \(Brand.name) is moving this computer to \(to), which uses credits. It restarts for a moment, then setup runs again."
  default: return "Setup needed more than \(gb) GB, so \(Brand.name) moved this computer to \(to), which uses credits."
  }
}

struct CloudCatalogModel: Decodable, Equatable, Hashable {
  let id: String
  let displayName: String
  /// The efforts the model takes (`chat.effort`); empty when it has none.
  let reasoningTiers: [String]
  let defaultReasoningEffort: String?
  /// The model has a fast mode (`chat.fast`).
  let fast: Bool
  /// A free model's Free page group and tag (`CloudCatalogModel.free`); nil when the model is not free.
  let free: CloudCatalogFree?

  private enum CodingKeys: String, CodingKey { case id, displayName, reasoningTiers, defaultReasoningEffort, fast, free }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    displayName = c.lenient(String.self, forKey: .displayName) ?? id
    reasoningTiers = c.lenient([String].self, forKey: .reasoningTiers) ?? []
    defaultReasoningEffort = c.lenient(String.self, forKey: .defaultReasoningEffort)
    fast = c.lenient(Bool.self, forKey: .fast) ?? false
    free = c.lenient(CloudCatalogFree.self, forKey: .free)
  }
}

/// `free` on a `/cloud/models` model: `{ source, badge }`, badge `free` or `ad-supported`.
struct CloudCatalogFree: Decodable, Equatable, Hashable {
  let source: String
  let badge: String

  /// The Free page row; nil for a badge this app doesn't know.
  var entry: WorkFreeModelEntry? {
    WorkFreeModelBadge(rawValue: badge).map { WorkFreeModelEntry(source: source, badge: $0) }
  }
}

struct CloudCatalogProvider: Decodable, Equatable {
  let provider: String
  let label: String
  /// `device`, `url_paste`, `api_key` or `desktop`.
  let remoteSignIn: String
  let defaultModelId: String?
  let models: [CloudCatalogModel]

  private enum CodingKeys: String, CodingKey { case provider, label, remoteSignIn, defaultModelId, models }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    provider = try c.decode(String.self, forKey: .provider)
    label = c.lenient(String.self, forKey: .label) ?? provider
    remoteSignIn = c.lenient(String.self, forKey: .remoteSignIn) ?? "device"
    defaultModelId = c.lenient(String.self, forKey: .defaultModelId)
    models = c.lenient([CloudCatalogModel].self, forKey: .models) ?? []
  }
}

struct CloudModelCatalog: Decodable, Equatable {
  /// Changes with the list; absent from an older server.
  let version: String?
  let providers: [CloudCatalogProvider]

  /// Not read yet: a picker given this reads ADE Cloud's list itself.
  static let pending = CloudModelCatalog(version: nil, providers: [])
}

/// One sign-in the account vault keeps for ADE Cloud. Never its value.
struct CloudAccountSignIn: Decodable, Equatable, Identifiable {
  let id: String
  let label: String
  let providers: [String]
  let keyName: String
  let keyUrl: String?
  let saved: Bool

  private enum CodingKeys: String, CodingKey { case id, label, providers, keyName, keyUrl, saved }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    label = c.lenient(String.self, forKey: .label) ?? id
    providers = c.lenient([String].self, forKey: .providers) ?? []
    keyName = c.lenient(String.self, forKey: .keyName) ?? "API key"
    keyUrl = c.lenient(String.self, forKey: .keyUrl)
    saved = c.lenient(Bool.self, forKey: .saved) ?? false
  }
}

struct CloudAccountSignIns: Decodable, Equatable {
  let signIns: [CloudAccountSignIn]
  /// The vault didn't answer: `saved` may be wrong.
  let unknown: Bool
  /// Provider sign-ins carried from ADE desktop to ADE Cloud, by provider
  /// (`carried.antigravity`). Empty when the server left it out.
  let carried: [String: Bool]
  /// How many Claude passes the account keeps.
  let claudePasses: Int
  /// Of `carried`, what reaches DAEX Cloud (`CloudCarriedSignInsOn`): nil from
  /// a server that leaves it out, which reads every carried sign-in as on.
  let carriedOn: CloudCarriedSignInsOn?

  private enum CodingKeys: String, CodingKey { case signIns, unknown, carried, claudePasses, carriedOn }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    signIns = c.lenient([CloudAccountSignIn].self, forKey: .signIns) ?? []
    unknown = c.lenient(Bool.self, forKey: .unknown) ?? false
    carried = c.lenient([String: Bool].self, forKey: .carried) ?? [:]
    claudePasses = c.lenient(Int.self, forKey: .claudePasses) ?? 0
    carriedOn = c.lenient(CloudCarriedSignInsOn.self, forKey: .carriedOn)
  }
}

/// `carriedOn` of `GET /cloud/sign-ins`: `enabled` false when all of DAEX
/// Cloud's sign-ins are switched off; `providers` the providers with a carried
/// sign-in still on for DAEX Cloud.
struct CloudCarriedSignInsOn: Decodable, Equatable {
  let enabled: Bool
  let providers: [String: Bool]

  private enum CodingKeys: String, CodingKey { case enabled, providers }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    enabled = c.lenient(Bool.self, forKey: .enabled) ?? true
    providers = c.lenient([String: Bool].self, forKey: .providers) ?? [:]
  }
}

private struct CloudSignInCodeStatus: Decodable {
  let state: String?
  let reason: String?
  /// `refused` or `accepted`; nil from an older server.
  let verdict: String?
}

/// What came of a code sent for a sign-in on the computer.
enum CloudSignInCodeOutcome: Equatable {
  /// The provider refused it: the sentence to show.
  case refused(String)
  /// The provider took it and DAEX finishes the sign-in, or it is done.
  case accepted
  /// Sent, with no verdict yet (an older server): the chat starts when the sign-in is done.
  case sent
}

// MARK: - Client

extension CloudServerClient {
  private struct LaunchList: Decodable { let launches: [CloudLaunchRecord] }

  /// The query field `CLOUD_LAUNCH_ZEN_QUERY` in the server's contract.
  static let cloudLaunchZenQuery = "zenFreeModel"

  /// A launch call's query: every launch call says this app knows OpenCode
  /// Zen's free model at the sign-in step (`cloudLaunchZenQuery`), so the
  /// server may offer it there.
  private static func launchQuery(_ extra: URLQueryItem...) -> [URLQueryItem] {
    extra + [URLQueryItem(name: cloudLaunchZenQuery, value: "1")]
  }

  func modelCatalog() async throws -> CloudModelCatalog {
    // This app knows free models (their Free page and consent): the server lists them only for an app that says so.
    try decode(CloudModelCatalog.self, from: try await send("GET", "cloud/models", query: [URLQueryItem(name: "freeModels", value: "1")]))
  }

  /// A file the first message names, sent before the start (raw bytes). The
  /// same `fileId` again replaces it.
  func uploadLaunchFile(launchId: String, fileId: String, data: Data, contentType: String) async throws -> Int {
    struct Uploaded: Decodable { let sizeBytes: Int }
    let answer = try await send(
      "PUT",
      "cloud/launches/\(segment(launchId))/files/\(segment(fileId))",
      body: data,
      contentType: contentType,
      timeout: 120
    )
    return try decode(Uploaded.self, from: answer).sizeBytes
  }

  /// 201 for a new launch; the same `launchId` again answers the same launch.
  func startLaunch(_ body: RemoteJSONValue) async throws -> CloudLaunchRecord {
    let data = try JSONEncoder().encode(body)
    // A Small start takes 30 to 60 s, a slow provider longer (the web waits 120 s too).
    return try decode(CloudLaunchRecord.self, from: try await send("POST", "cloud/launches", query: Self.launchQuery(), body: data, timeout: 120, resendOnLostConnection: true))
  }

  /// Stops a launch before its agent starts; the server refuses once it has (`launch_started`).
  /// A computer someone used stays (`keptComputerId`) unless `deleteComputer`: sent only after
  /// the person confirmed a cancel whose warning said that work goes too.
  func cancelLaunch(_ launchId: String, deleteComputer: Bool = false) async throws -> CloudLaunchRecord {
    let query = deleteComputer ? Self.launchQuery(URLQueryItem(name: "deleteComputer", value: "1")) : Self.launchQuery()
    return try decode(CloudLaunchRecord.self, from: try await send("DELETE", "cloud/launches/\(segment(launchId))", query: query))
  }

  func launch(_ launchId: String) async throws -> CloudLaunchRecord {
    try decode(CloudLaunchRecord.self, from: try await send("GET", "cloud/launches/\(launchId)", query: Self.launchQuery()))
  }

  /// A chat launch's messages, in order (row 1 is the first message).
  func launchMessages(_ launchId: String) async throws -> [CloudLaunchMessage] {
    struct List: Decodable { let messages: [CloudLaunchMessage] }
    return try decode(List.self, from: try await send("GET", "cloud/launches/\(segment(launchId))/messages")).messages
  }

  /// A message for a chat launch whose chat doesn't run yet. The same
  /// `messageId` again is the same message; once the chat runs the server
  /// refuses with `chat_ready`.
  func addLaunchMessage(_ launchId: String, messageId: String, text: String) async throws -> CloudLaunchMessage {
    let data = try JSONSerialization.data(withJSONObject: ["messageId": messageId, "text": text])
    return try decode(
      CloudLaunchMessage.self,
      from: try await send("POST", "cloud/launches/\(segment(launchId))/messages", body: data, resendOnLostConnection: true)
    )
  }

  /// The account's launches still in progress, and failures of the last day.
  func activeLaunches() async throws -> [CloudLaunchRecord] {
    try decode(LaunchList.self, from: try await send("GET", "cloud/launches", query: Self.launchQuery(URLQueryItem(name: "active", value: "1")))).launches
  }

  func accountSignIns() async throws -> CloudAccountSignIns {
    try decode(CloudAccountSignIns.self, from: try await send("GET", "cloud/sign-ins"))
  }

  func saveAccountSignIn(_ signInId: String, key: String) async throws -> CloudAccountSignIns {
    let data = try JSONSerialization.data(withJSONObject: ["key": key])
    return try decode(CloudAccountSignIns.self, from: try await send("PUT", "cloud/sign-ins/\(segment(signInId))", body: data))
  }

  func removeAccountSignIn(_ signInId: String) async throws -> CloudAccountSignIns {
    try decode(CloudAccountSignIns.self, from: try await send("DELETE", "cloud/sign-ins/\(segment(signInId))"))
  }

  /// A code pasted from the provider's page, for a sign-in on the computer:
  /// an account call by the launch's computer and the sign-in's job, with no
  /// pin. The server waits a few seconds for the provider's verdict.
  func sendSignInCode(instanceId: String, jobId: String, code: String) async throws -> CloudSignInCodeOutcome {
    let data = try JSONSerialization.data(withJSONObject: ["code": code])
    let status = try decode(
      CloudSignInCodeStatus.self,
      from: try await send("POST", "cloud/instances/\(segment(instanceId))/sign-ins/\(segment(jobId))/code", body: data, timeout: 100)
    )
    if status.state == "failed" || status.verdict == "refused" {
      return .refused(status.reason.flatMap { nonEmptyTrimmed($0) } ?? "The code didn't work. Open the page again for a new one.")
    }
    return status.state == "done" || status.verdict == "accepted" ? .accepted : .sent
  }

  /// "Start with … instead": the launch waiting on a sign-in starts its chat
  /// on the free model the server offered (a DAEX Free Model, else OpenCode
  /// Zen's), on the same computer (`POST /cloud/launches/:id/free-model`).
  /// An account call, with no pin.
  /// Refusals: `launch_not_waiting`, `free_models_unavailable`, `free_models_consent`.
  func startLaunchOnFreeModel(_ launchId: String) async throws -> CloudLaunchRecord {
    try decode(CloudLaunchRecord.self, from: try await send("POST", "cloud/launches/\(segment(launchId))/free-model", query: Self.launchQuery(), body: Data("{}".utf8)))
  }

}

/// One plain sentence for a failed account-server call.
func cloudServerFailureMessage(_ error: Error) -> String {
  switch error as? CloudServerClient.Failure {
  case .noAccess: return "\(Brand.cloudName) isn't open for this account."
  case .unauthorized: return "Sign in to \(Brand.name) again, then try again."
  case .refused(let code, let message): return cloudFreeGithubHoldRefusal(code: code) ?? message
  case .computerLimit(let limit): return limit.headline
  case .server(_, let message?): return message
  case .server(let status, nil): return "\(Brand.cloudName) answered with an error (\(status)). Try again soon."
  case .transport: return "\(Brand.cloudName) didn't answer. Check the connection, then try again."
  case .unreadable: return "\(Brand.cloudName) sent an answer this app can't read. Update \(Brand.name), then try again."
  case nil: return error.localizedDescription
  }
}
