import Foundation
import SwiftUI

extension URLSession {
  /// The session for account requests (the account directory, projects,
  /// cloud computers, GitHub and password reads, device sign-in). No answer
  /// is written to disk: no URL cache and no saved cookies, so no account's
  /// computers or projects stay in `Cache.db` after it leaves.
  static let adeAccount: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    return URLSession(configuration: configuration)
  }()
}

/// Bounded, in-memory LRU cache for conditional `If-None-Match` / `304 Not Modified`
/// reads against account endpoints (`/account/machines`, `/cloud/account`,
/// `/cloud/projects/overview`, `/cloud/bootstrap`, `/attention/account/snapshot`).
///
/// Entries are strictly scoped by the bearer JWT's `sub` claim (never the raw
/// token header): when `sub` is absent or unreadable, conditional caching is
/// skipped. Callers capture `Entry` *before* awaiting the network call so LRU
/// eviction mid-flight can never turn a `304` response into an error. Cleared
/// on sign-out and account switch.
final class AccountConditionalETagCache: @unchecked Sendable {
  struct Entry: Sendable {
    let etag: String
    let data: Data
  }

  struct ConditionalLookup: Sendable {
    let subject: String
    let url: String
    let epoch: UInt64
    let cached: Entry?
  }

  static let shared = AccountConditionalETagCache()

  private let lock = NSLock()
  private let maxEntries: Int
  private var clearEpoch: UInt64 = 0
  private var entries: [String: Entry] = [:]
  private var order: [String] = []

  init(maxEntries: Int = 32) {
    self.maxEntries = max(1, maxEntries)
  }

  /// Extracts the JWT `sub` claim from the payload segment (`parts[1]`).
  /// Returns `nil` if the token is malformed or has no non-empty `sub`.
  static func jwtSubjectScope(from token: String) -> String? {
    let parts = token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count >= 2, !parts[1].isEmpty else { return nil }
    var base64 = String(parts[1])
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let remainder = base64.count % 4
    if remainder != 0 {
      base64.append(String(repeating: "=", count: 4 - remainder))
    }
    guard let payloadData = Data(base64Encoded: base64),
          let json = try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any],
          let sub = (json["sub"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !sub.isEmpty
    else { return nil }
    return sub
  }

  private static func cacheKey(subject: String, url: String) -> String {
    "\(subject)\u{0}\(url)"
  }

  func currentEpoch() -> UInt64 {
    lock.withLock { clearEpoch }
  }

  func lookup(subject: String, url: String) -> Entry? {
    let key = Self.cacheKey(subject: subject, url: url)
    return lock.withLock { entries[key] }
  }

  /// Captures the subject, epoch, and any cached entry BEFORE awaiting the
  /// network call, attaching `If-None-Match` when a cached ETag exists.
  func prepare(request: inout URLRequest, bearerToken: String, enabled: Bool) -> ConditionalLookup? {
    guard enabled,
          request.httpMethod?.uppercased() == "GET",
          let urlKey = request.url?.absoluteString,
          let subject = Self.jwtSubjectScope(from: bearerToken)
    else { return nil }
    let key = Self.cacheKey(subject: subject, url: urlKey)
    let (epoch, cached) = lock.withLock { (clearEpoch, entries[key]) }
    if let cached {
      request.setValue(cached.etag, forHTTPHeaderField: "If-None-Match")
    }
    return ConditionalLookup(subject: subject, url: urlKey, epoch: epoch, cached: cached)
  }

  func recordNotModified(_ lookup: ConditionalLookup?) -> Data? {
    guard let lookup, let cached = lookup.cached else { return nil }
    touch(subject: lookup.subject, url: lookup.url, entry: cached, expectedEpoch: lookup.epoch)
    return cached.data
  }

  func recordSuccess(http: HTTPURLResponse, data: Data, lookup: ConditionalLookup?) {
    guard let lookup, let etag = http.value(forHTTPHeaderField: "ETag") else { return }
    store(subject: lookup.subject, url: lookup.url, etag: etag, data: data, expectedEpoch: lookup.epoch)
  }

  func store(subject: String, url: String, etag: String, data: Data, expectedEpoch: UInt64? = nil) {
    let trimmed = etag.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    touch(subject: subject, url: url, entry: Entry(etag: trimmed, data: data), expectedEpoch: expectedEpoch)
  }

  func touch(subject: String, url: String, entry: Entry, expectedEpoch: UInt64? = nil) {
    let key = Self.cacheKey(subject: subject, url: url)
    lock.withLock {
      if let expectedEpoch, expectedEpoch != clearEpoch { return }
      entries[key] = entry
      order.removeAll { $0 == key }
      order.append(key)
      while order.count > maxEntries {
        let oldest = order.removeFirst()
        entries.removeValue(forKey: oldest)
      }
    }
  }

  func removeAll() {
    lock.withLock {
      clearEpoch &+= 1
      entries.removeAll(keepingCapacity: false)
      order.removeAll(keepingCapacity: false)
    }
  }
}

/// A single reachable route advertised by an account machine, mirroring the
/// directory Worker's `ReachableEndpoint` shape (`apps/account-directory`).
struct AccountMachineEndpoint: Codable, Equatable, Hashable {
  enum Kind: String, Codable, Sendable {
    case lan
    case tailnet
    case relay

    /// The route's name in machine rows ("Local network").
    var label: String {
      switch self {
      case .lan: return SyncConnectionRouteKind.lan.label
      case .tailnet: return SyncConnectionRouteKind.tailnet.label
      case .relay: return SyncConnectionRouteKind.relay.label
      }
    }
  }

  let kind: Kind
  let url: String?
  let host: String?
  let port: Int?
}

/// How a machine last said it was powered, mirroring the directory Worker's
/// `MachinePowerState`.
///
/// Every field is independently optional and so is the whole record: a host
/// built before this shipped sends none of it, and a machine with no battery — a
/// Mac Studio, a Linux box — sends a null battery rather than a zero. Rendering
/// "0%" on a desktop would be worse than rendering nothing, so nothing is what
/// the presentation helpers below produce.
struct AccountMachinePower: Codable, Equatable, Hashable {
  let batteryPercent: Int?
  let charging: Bool?
  let onExternalPower: Bool?

  init(batteryPercent: Int?, charging: Bool?, onExternalPower: Bool?) {
    self.batteryPercent = batteryPercent
    self.charging = charging
    self.onExternalPower = onExternalPower
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    // Power is decoration on a record whose job is reachability. A nonsense
    // value degrades to "unknown" rather than dropping a working machine off
    // the roster over a cosmetic field.
    let rawPercent = (try? container.decodeIfPresent(Double.self, forKey: .batteryPercent)) ?? nil
    batteryPercent = rawPercent.flatMap { value in
      guard value.isFinite, value >= 0, value <= 100 else { return nil }
      return Int(value.rounded())
    }
    charging = (try? container.decodeIfPresent(Bool.self, forKey: .charging)) ?? nil
    onExternalPower = (try? container.decodeIfPresent(Bool.self, forKey: .onExternalPower)) ?? nil
  }

  private enum CodingKeys: String, CodingKey {
    case batteryPercent, charging, onExternalPower
  }
}

/// Token-free provider/preset counts published on a machine heartbeat.
/// Optional so older directory rows and older hosts decode exactly as before.
struct AccountMachineInventoryProvider: Codable, Equatable, Hashable {
  let provider: String
  let accounts: Int
  let models: Int
}

struct AccountMachineInventorySummary: Codable, Equatable, Hashable {
  let providers: [AccountMachineInventoryProvider]
  let presets: Int
}

/// What a machine last said about being awake.
///
/// `asleep` is a STATED fact — a host announces its suspend in the beat before
/// the screen goes dark — and that is the only thing that reliably separates a
/// sleeping Mac from an unreachable one, because the directory's own `online`
/// flag is still true for as long as the last heartbeat stays fresh.
enum AccountMachineSleepState: String, Codable, Equatable, Hashable, Sendable {
  case awake
  case asleep
}

/// An install a machine announced to the account directory just before its
/// app stopped to update (`MachineUpdateAnnouncementState` on the desktop).
/// Only `installing` exists: a download never stops the machine. Any other
/// word decodes to nil, so an unknown state never masks a lost link.
enum AccountMachineUpdateState: String, Codable, Equatable, Hashable, Sendable {
  case installing
}

/// Which ADE build a machine row belongs to. Tracks `AppPackageChannel` in
/// `apps/desktop/src/shared/packageChannel.ts`. A custom ADE home has none.
enum AccountMachineInstallChannel: String, Codable, Equatable, Hashable, Sendable {
  case stable
  case beta
  case alpha

  /// "ADE", "ADE Beta" or "ADE Alpha", as `appPackageChannelDisplayName`.
  var displayName: String {
    switch self {
    case .stable: return Brand.name
    case .beta: return Brand.betaName
    case .alpha: return "\(Brand.name) Alpha"
    }
  }

  /// The suffix a host adds to the name it publishes, as
  /// `packageChannelNameSuffix`: " · Beta", " · Alpha", or "" for stable.
  var nameSuffix: String {
    switch self {
    case .stable: return ""
    case .beta: return " · Beta"
    case .alpha: return " · Alpha"
    }
  }
}

/// The longest ADE home a row shows, as `MAX_ADE_HOME_DISPLAY_CHARS`.
let accountMachineMaxAdeHomeChars = 120

/// One machine returned by `GET /account/machines`. Field names and types track
/// the Worker's `MachineRecord` plus the computed `online` flag it appends to
/// the list response. Timestamps are epoch-milliseconds (the Worker stores
/// `Date.now()`), so they're decoded as `Double` and converted lazily.
struct AccountMachine: Codable, Equatable, Identifiable, Hashable {
  let machineKey: String
  let deviceId: String?
  let name: String?
  let customName: String?
  /// The ADE install this row belongs to. Two installs on one Mac share a
  /// hostname, so the row shows it beside the name. Absent from a directory
  /// that does not store it yet.
  let channel: AccountMachineInstallChannel?
  /// The install's ADE home as `~/.ade-alpha`, when the directory returns it.
  let adeHome: String?
  let platform: String?
  let deviceType: String?
  /// Stable machine identity key advertised by the directory. Newer records
  /// use `ed25519:<base64 raw 32-byte key>`; older rows omit it and remain
  /// eligible only for the legacy Relay adoption path.
  let pubkey: String?
  let reachableEndpoints: [AccountMachineEndpoint]
  /// Optional and additive: absent from every host built before power reporting
  /// shipped, and the UI must read exactly the same as it did then when it is.
  let power: AccountMachinePower?
  let sleepState: AccountMachineSleepState?
  /// Epoch-milliseconds at which `sleepState` last changed on the machine.
  let sleepStateAt: Double?
  /// The install the machine announced before it stopped to update, stamped
  /// by the server and cleared by its next normal heartbeat. Absent from an
  /// older directory. Read through `resolveSyncMachineUpdatingState`, never alone.
  let updateState: AccountMachineUpdateState?
  let updateTargetVersion: String?
  /// Epoch-milliseconds at which the server stamped `updateState`.
  let updateStateAt: Double?
  let inventory: AccountMachineInventorySummary?
  let lastSeenAt: Double?
  let createdAt: Double?
  let online: Bool

  var id: String { machineKey }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    machineKey = try container.decode(String.self, forKey: .machineKey)
    deviceId = try container.decodeIfPresent(String.self, forKey: .deviceId)
    name = try container.decodeIfPresent(String.self, forKey: .name)
    customName = try container.decodeIfPresent(String.self, forKey: .customName)
    // Tolerant for the same reason as power below: an unknown channel or a
    // malformed home drops the install label, never the machine.
    let rawChannel = (try? container.decodeIfPresent(String.self, forKey: .channel)) ?? nil
    channel = rawChannel.flatMap(AccountMachineInstallChannel.init(rawValue:))
    let rawAdeHome = ((try? container.decodeIfPresent(String.self, forKey: .adeHome)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    adeHome = rawAdeHome.flatMap { !$0.isEmpty && $0.count <= accountMachineMaxAdeHomeChars ? $0 : nil }
    platform = try container.decodeIfPresent(String.self, forKey: .platform)
    deviceType = try container.decodeIfPresent(String.self, forKey: .deviceType)
    pubkey = try container.decodeIfPresent(String.self, forKey: .pubkey)
    reachableEndpoints = try container.decodeIfPresent([AccountMachineEndpoint].self, forKey: .reachableEndpoints) ?? []
    // Tolerant on purpose. A malformed power block, or a sleep word this build
    // has never heard of, must leave the machine listed and connectable — it
    // degrades to the pre-power behavior instead of failing the whole roster.
    power = (try? container.decodeIfPresent(AccountMachinePower.self, forKey: .power)) ?? nil
    let rawSleepState = (try? container.decodeIfPresent(String.self, forKey: .sleepState)) ?? nil
    sleepState = rawSleepState.flatMap(AccountMachineSleepState.init(rawValue:))
    sleepStateAt = (try? container.decodeIfPresent(Double.self, forKey: .sleepStateAt)) ?? nil
    let rawUpdateState = (try? container.decodeIfPresent(String.self, forKey: .updateState)) ?? nil
    updateState = rawUpdateState.flatMap(AccountMachineUpdateState.init(rawValue:))
    updateTargetVersion = ((try? container.decodeIfPresent(String.self, forKey: .updateTargetVersion)) ?? nil)
      .flatMap(nonEmptyTrimmed)
    updateStateAt = (try? container.decodeIfPresent(Double.self, forKey: .updateStateAt)) ?? nil
    inventory = (try? container.decodeIfPresent(AccountMachineInventorySummary.self, forKey: .inventory)) ?? nil
    lastSeenAt = try container.decodeIfPresent(Double.self, forKey: .lastSeenAt)
    createdAt = try container.decodeIfPresent(Double.self, forKey: .createdAt)
    online = try container.decodeIfPresent(Bool.self, forKey: .online) ?? false
  }

  private enum CodingKeys: String, CodingKey {
    case machineKey, deviceId, name, customName, channel, adeHome, platform, deviceType, pubkey, reachableEndpoints
    case power, sleepState, sleepStateAt, updateState, updateTargetVersion, updateStateAt
    case inventory, lastSeenAt, createdAt, online
  }

  /// Human display name — falls back to the platform or a generic label so a
  /// bare row never renders empty.
  var displayName: String {
    if let trimmed = customName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
      return trimmed
    }
    if let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
      return displayLegacyDefaultName(trimmed)
    }
    if let platform, !platform.isEmpty {
      return platform.capitalized
    }
    return "\(Brand.name) machine"
  }

  /// Which ADE install the row is, as "ADE Alpha", or the ADE home when the
  /// install has no channel. Nil when the directory did not say. Tracks
  /// `accountMachineInstallLabel` on the desktop.
  var installLabel: String? {
    if let channel { return channel.displayName }
    return adeHome
  }

  /// The name a machine row shows: the display name plus the install, as
  /// "MacBook Pro · ADE Alpha". Tracks `accountMachineRowLabel` on the desktop.
  ///
  /// Hosts already add " · Alpha" to the name they publish. The row removes
  /// that suffix when the install label replaces it, so it never reads
  /// "MacBook Pro · Alpha · ADE Alpha". A custom name is kept as typed.
  /// Rename fields and name matching keep using `displayName`.
  var rowLabel: String {
    guard let installLabel else { return displayName }
    let base = baseComputerName
    return base.isEmpty ? installLabel : "\(base) · \(installLabel)"
  }

  /// The computer half of `rowLabel` ("MacBook Pro"), for rows that show the
  /// install on its own line so several installs on one computer stay apart.
  /// Falls back to `displayName`.
  var rowComputerName: String {
    guard installLabel != nil else { return displayName }
    let base = baseComputerName
    return base.isEmpty ? displayName : base
  }

  /// The computer's own name: the custom name, else the reported one without
  /// its channel suffix (" (Beta)"). Empty when neither is known.
  private var baseComputerName: String {
    if let custom = customName?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty { return custom }
    let reported = displayLegacyDefaultName(name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
    let suffix = channel?.nameSuffix ?? ""
    return !suffix.isEmpty && reported.hasSuffix(suffix)
      ? String(reported.dropLast(suffix.count))
      : reported
  }

  /// The endpoint we'd prefer to connect through: a direct LAN route first, then
  /// Tailscale, then the cloud relay — matching the connection-runtime ranking.
  var preferredEndpoint: AccountMachineEndpoint? {
    reachableEndpoints.first(where: { $0.kind == .lan })
      ?? reachableEndpoints.first(where: { $0.kind == .tailnet })
      ?? reachableEndpoints.first(where: { $0.kind == .relay })
      ?? reachableEndpoints.first
  }

  /// Transport-free friendly route word for the row's detail line — the same
  /// vocabulary the pairing surfaces use ("lan" / "tailnet" / "relay"), never a
  /// raw IP or port.
  var routeLabel: String? {
    preferredEndpoint?.kind.label
  }

  /// A best-effort `host` / `port` pair for one-tap connect, parsed from the
  /// preferred **direct** route only — a LAN or Tailscale endpoint's
  /// `host`+`port` (or the host component of a direct websocket URL). A relay
  /// route is a cloud websocket, not a dialable host, so it never yields a
  /// direct target: a machine advertised only through the account's internet
  /// route returns `nil` and the UI falls back to
  /// the pairing/discovery flow (see `ConnectionSettingsView.connectToAccountMachine`).
  var directConnectTarget: (host: String, port: Int)? {
    guard let endpoint = reachableEndpoints.first(where: { $0.kind == .lan })
      ?? reachableEndpoints.first(where: { $0.kind == .tailnet })
    else { return nil }
    if let host = endpoint.host?.trimmingCharacters(in: .whitespacesAndNewlines), !host.isEmpty {
      return (host, endpoint.port ?? SyncDirectHostPorts.defaultPort)
    }
    if let raw = endpoint.url?.trimmingCharacters(in: .whitespacesAndNewlines),
       !raw.isEmpty,
       let components = URLComponents(string: raw),
       let host = components.host,
       !host.isEmpty {
      let port = components.port ?? endpoint.port ?? SyncDirectHostPorts.defaultPort
      return (host, port)
    }
    return nil
  }
}

struct AccountMachinesResponse: Decodable {
  let machines: [AccountMachine]
  /// Computers this account signed out and wiped lately. Empty from an older directory.
  let wipes: [AccountMachineWipe]
  /// Machines someone chose Forget for, newest first. A server that has none
  /// (or sends something unreadable) leaves this empty, never the list.
  let forgotten: [AccountForgottenMachine]
  /// Machines removed from the account (`sign_out = 1`), newest first. Used to
  /// drop stale local pairings for machines removed on another client.
  let removed: [AccountRemovedMachine]

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    machines = try container.decode([AccountMachine].self, forKey: .machines)
    let rawForgotten = (try? container.decodeIfPresent([AccountForgottenMachineWire].self, forKey: .forgotten)) ?? nil
    var seen = Set<String>()
    forgotten = (rawForgotten ?? []).prefix(accountForgottenMachinesMax).compactMap { wire -> AccountForgottenMachine? in
      guard let machine = wire.machine, seen.insert(machine.machineKey).inserted else { return nil }
      return machine
    }
    let rawRemoved = (try? container.decodeIfPresent([AccountRemovedMachineWire].self, forKey: .removed)) ?? nil
    var seenRemoved = Set<String>()
    removed = (rawRemoved ?? []).prefix(accountForgottenMachinesMax).compactMap { wire -> AccountRemovedMachine? in
      guard let machine = wire.machine, seenRemoved.insert(machine.machineKey).inserted else { return nil }
      return machine
    }
    wipes = (try? container.decodeIfPresent([AccountMachineWipe].self, forKey: .wipes)) ?? []
  }

  private enum CodingKeys: String, CodingKey {
    case machines, forgotten, removed, wipes
  }
}

/// One "Sign out and wipe" as the account server holds it
/// (`apps/account-directory/src/machineWipes.ts`). The computer was revoked
/// the moment it was asked; `state` is how far its own wipe got.
struct AccountMachineWipe: Codable, Equatable, Identifiable, Hashable {
  let machineKey: String
  let deviceId: String?
  let name: String?
  let requestedAt: Double
  let deliveredAt: Double?
  let confirmedAt: Double?
  /// `pending`, `delivered` or `wiped`.
  let state: String
  /// What it reported it could not remove (codes, never paths). Absent from an older directory.
  let gaps: [String]?

  /// The same words as the desktop's `MACHINE_WIPE_GAP_LABELS` (`apps/desktop/src/shared/machineWipe.ts`).
  private static let gapLabels: [String: String] = [
    "held_files": "files another program held open",
    "unreadable_folder": "folders it could not read",
    "linked_data_folder": "a project's \(Brand.name) folder kept elsewhere through a link",
    "nested_git": "a git repository inside a \(Brand.name) folder",
    "unverified_project_files": "CTO memory git could not confirm was uncommitted",
    "unsafe_project_root": "a project at the home or disk root",
    "unreachable_project": "projects on a drive or folder it could not reach",
    "home_not_recognised": "a \(Brand.name) home it did not recognise",
    "carried_sign_ins": "provider sign-ins copied from your account",
    "keychain": "keychain items",
    "keychain_shared": "keychain items another \(Brand.name) install on it shares",
    "desktop_window_data": "the in-app browser's sign-ins",
  ]

  var id: String { machineKey }
  var displayName: String { name?.isEmpty == false ? name! : "Unnamed computer" }

  var statusLine: String {
    func ago(_ ms: Double) -> String {
      let date = Date(timeIntervalSince1970: ms / 1000)
      return RelativeDateTimeFormatter().localizedString(for: date, relativeTo: Date())
    }
    if state == "wiped", let confirmedAt {
      let left = (gaps ?? []).compactMap { Self.gapLabels[$0] }
      return left.isEmpty
        ? "Signed out and wiped \(ago(confirmedAt))"
        : "Signed out and wiped \(ago(confirmedAt)) · not removed: \(left.joined(separator: "; "))"
    }
    if state == "delivered", let deliveredAt { return "Signed out · wiping since \(ago(deliveredAt)), waiting for its receipt" }
    return "Signed out \(ago(requestedAt)) · wipe waits until it is online"
  }
}

/// Most forgotten machines a list answer may carry (the server sends up to 100).
let accountForgottenMachinesMax = 100

/// A machine someone chose Forget for (`GET /account/machines` `forgotten`).
/// It left the machine list on every device but is still signed in; "Show
/// again" lists it once more. Tracks `AdeAccountForgottenMachine` on desktop.
struct AccountForgottenMachine: Equatable, Identifiable, Hashable {
  let machineKey: String
  var deviceId: String? = nil
  let name: String?
  /// Epoch milliseconds.
  let forgottenAt: Double

  var id: String { machineKey }

  /// The name its row shows; a missing name reads "this computer".
  var displayName: String { name ?? "this computer" }

  var forgottenDate: Date { Date(timeIntervalSince1970: forgottenAt / 1000) }
}

/// One `forgotten` entry as sent. Every field is optional so one malformed
/// entry is skipped instead of failing the whole machine list.
private struct AccountForgottenMachineWire: Decodable {
  let machine: AccountForgottenMachine?

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let key = ((try? container.decodeIfPresent(String.self, forKey: .machineKey)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let deviceId = ((try? container.decodeIfPresent(String.self, forKey: .deviceId)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let name = ((try? container.decodeIfPresent(String.self, forKey: .name)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let forgottenAt = (try? container.decodeIfPresent(Double.self, forKey: .forgottenAt)) ?? nil
    guard let key, !key.isEmpty, key.count <= 200, let forgottenAt, forgottenAt.isFinite else {
      machine = nil
      return
    }
    machine = AccountForgottenMachine(
      machineKey: key,
      deviceId: deviceId.flatMap { !$0.isEmpty && $0.count <= 200 ? $0 : nil },
      name: name.flatMap { !$0.isEmpty && $0.count <= 120 ? $0 : nil },
      forgottenAt: forgottenAt
    )
  }

  private enum CodingKeys: String, CodingKey {
    case machineKey, deviceId, name, forgottenAt
  }
}

/// A computer removed from the account (`GET /account/machines` `removed`).
/// Tracks `AdeAccountRemovedMachine` on desktop.
struct AccountRemovedMachine: Equatable, Identifiable, Hashable {
  let machineKey: String
  let deviceId: String?
  /// Epoch milliseconds.
  let revokedAt: Double

  var id: String { machineKey }
}

private struct AccountRemovedMachineWire: Decodable {
  let machine: AccountRemovedMachine?

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let key = ((try? container.decodeIfPresent(String.self, forKey: .machineKey)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let deviceId = ((try? container.decodeIfPresent(String.self, forKey: .deviceId)) ?? nil)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let revokedAt = (try? container.decodeIfPresent(Double.self, forKey: .revokedAt)) ?? nil
    guard let key, !key.isEmpty, key.count <= 200, let revokedAt, revokedAt.isFinite else {
      machine = nil
      return
    }
    machine = AccountRemovedMachine(
      machineKey: key,
      deviceId: deviceId.flatMap { !$0.isEmpty && $0.count <= 200 ? $0 : nil },
      revokedAt: revokedAt
    )
  }

  private enum CodingKeys: String, CodingKey {
    case machineKey, deviceId, revokedAt
  }
}

/// The machine list returned by the directory.
struct AccountMachineList: Equatable {
  let machines: [AccountMachine]
  let forgotten: [AccountForgottenMachine]
  /// Computers removed from the account (`sign_out = 1`), newest first.
  var removed: [AccountRemovedMachine] = []
  /// Computers this account signed out and wiped lately.
  var wipes: [AccountMachineWipe] = []
}

/// "Remove from account" signs a computer out of DAEX; "Forget" only hides it
/// from the machine list. The copy for both, mirroring the desktop's helpers in
/// apps/desktop/src/shared/accountDirectory.ts (change both together). Names
/// come from the row; a missing name reads "this computer".
enum AccountMachineActionCopy {
  static let removeMenuLabel = "Remove from account…"
  static let forgetMenuLabel = "Forget…"

  static func removeConfirmTitle(_ name: String?) -> String {
    "Remove \(subject(name)) from your \(Brand.name) account?"
  }

  /// One short line saying what happens when a computer is removed.
  static func removeConfirmBody(_ name: String?, online _: Bool) -> String {
    "Removes \(subject(name)) from your \(Brand.name) account on every device, signs it out, and clears your account data there — your repos and local logins stay."
  }

  static func localRemoveConfirmTitle(_ name: String?) -> String {
    "Remove \(subject(name))?"
  }

  static func localRemoveConfirmBody(_ name: String?) -> String {
    "Removes \(subject(name)) from your list of computers here — nothing on that server is deleted."
  }

  static let removeConfirmLabel = "Remove and sign out"

  static func forgetConfirmTitle(_ name: String?) -> String {
    "Forget \(subject(name))?"
  }

  static func forgetConfirmBody(_ name: String?) -> String {
    "\(capitalized(subject(name))) leaves your machine list on every device. It stays signed in to \(Brand.name). To see it again, choose Show again under Forgotten computers, or reconnect it from that computer."
  }

  static let forgetConfirmLabel = "Forget"

  static func removedToast(_ name: String?) -> String {
    "Removed \(subject(name)) and signed it out"
  }

  static func forgottenToast(_ name: String?) -> String {
    "Forgot \(subject(name)). It's still signed in."
  }

  static func shownAgainToast(_ name: String?) -> String {
    "\(capitalized(subject(name))) is back in your list"
  }

  static func forgottenHeading(_ count: Int) -> String {
    "Forgotten computers (\(count))"
  }

  static let showAgainLabel = "Show again"

  /// 409 `cloud_computer` from Remove or Forget.
  static let cloudComputerError = "This is a \(Brand.cloudName) computer. Delete it to remove it from your account."

  private static func subject(_ name: String?) -> String {
    let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? "this computer" : trimmed
  }

  private static func capitalized(_ text: String) -> String {
    text.prefix(1).uppercased() + text.dropFirst()
  }
}

/// The power half of a machine row's second line, or nil when the machine said
/// nothing usable about power.
///
/// Returning nil is the important case: a Mac Studio has no battery, and a row
/// that renders an empty slot — or "0%" — for it is worse than a row that says
/// only where the machine is. Lowercase so it reads correctly appended after a
/// state word ("Online · plugged in"); `accountMachineDetailLine` sentence-cases
/// it when it leads.
///
/// Battery wins over wall power, following `machinePowerPhrase` in
/// `apps/desktop/src/shared/machinePresence.ts`: "82% battery" tells the reader
/// how long they have, "plugged in" only tells them nothing is running down. A
/// docked MacBook at 82% used to say "plugged in" here and "82% battery" on the
/// desktop, which is two answers to one question. A machine with no battery has
/// no percentage to show and says where its power comes from instead.
///
/// Two deliberate differences from the desktop, both about not stating what was
/// never reported:
/// - The desktop treats a missing `onExternalPower` as "on battery", because
///   its field is a plain boolean. Here it is optional, and a machine that told
///   us nothing about power gets no clause at all rather than a guess. An
///   explicit `false` is a real answer and does say "on battery".
/// - `charging` counts as wall power. It cannot be true off the wall, and it is
///   the only signal left when a battery read fails.
func accountMachinePowerClause(_ power: AccountMachinePower?) -> String? {
  guard let power else { return nil }
  if let percent = power.batteryPercent { return "\(percent)% battery" }
  if power.onExternalPower == true || power.charging == true {
    return "plugged in"
  }
  if power.onExternalPower == false { return "on battery" }
  return nil
}

/// The whole second line of a machine row: what the machine is doing, then how
/// it is powered.
///
/// The state word is dropped for the attached machine because the CONNECTED
/// pill beside its name already says it, and spending the only line on a
/// repeat wastes the one place power can appear. A stale machine keeps its
/// "last seen" line with no power clause at all — a battery level from three
/// days ago is a number, not a fact.
///
/// That freshness rule is applied once, above the branch, on purpose. It used
/// to sit only on the disconnected path, so being ATTACHED exempted a reading
/// from having to be recent — and attachment is not evidence of freshness,
/// because the power figure rides the account directory's heartbeat, not the
/// channel the phone holds. A Mac reachable over the LAN with its internet down
/// stops heartbeating while staying perfectly connected, and the row went on
/// stating an hours-old battery percentage as fact.
func accountMachineDetailLine(
  isConnected: Bool,
  isAsleep: Bool,
  directoryOnline: Bool,
  lastSeenAt: Date?,
  power: AccountMachinePower?,
  now: Date = Date()
) -> String {
  // Freshness, not the sleep word and not the connection, is what makes a power
  // reading a fact. An announced suspend does not refresh the heartbeat that
  // carried the reading, so gating on `isAsleep` kept rendering a charge for a
  // machine that announced a suspend and then lost power days ago.
  let clause = syncMachinePowerReadingIsFresh(
    directoryOnline: directoryOnline,
    lastSeenAt: lastSeenAt,
    now: now
  ) ? accountMachinePowerClause(power) : nil
  if isConnected {
    return clause.map(accountMachineSentenceCased) ?? "Connected"
  }
  let state = isAsleep
    ? "Asleep"
    : machineReachabilityText(
      isConnected: false,
      directoryOnline: directoryOnline,
      lastSeenAt: lastSeenAt,
      now: now
    )
  guard let clause else { return state }
  return "\(state) · \(clause)"
}

func accountMachineSentenceCased(_ value: String) -> String {
  guard let first = value.first else { return value }
  return first.uppercased() + value.dropFirst()
}

func accountMachinePresentationName(
  hostIdentity: String?,
  fallback: String?,
  machines: [AccountMachine]
) -> String? {
  let identity = hostIdentity?
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased()
  if let identity, !identity.isEmpty,
     let machine = machines.first(where: {
       $0.machineKey.lowercased() == identity
         || $0.deviceId?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == identity
     }) {
    return machine.presentedName
  }
  guard let fallback = fallback?.trimmingCharacters(in: .whitespacesAndNewlines),
        !fallback.isEmpty else {
    return nil
  }
  // A cloud lane computer's host name is its instance id: it shows as "ADE Cloud" instead.
  return CloudLaneComputerLabels.present(fallback, machineKey: identity, hostName: fallback)
}

/// Thin HTTP client for the account-directory Worker. The official Worker URL
/// ships in the app build settings and can be overridden by another build;
/// when it's absent or unreachable, callers degrade to a quiet empty state and
/// the local pairing flow keeps working.
struct AccountDirectoryClient {
  enum DirectoryError: LocalizedError, Equatable {
    case notConfigured
    case unauthorized
    case server(Int)
    case transport(String)

    var errorDescription: String? {
      switch self {
      case .notConfigured:
        return "Machine directory isn't available yet."
      case .unauthorized:
        return "Your session expired. Sign in again."
      case .server(let code):
        return "Directory error (\(code))."
      case .transport(let message):
        return message
      }
    }
  }

  var session: URLSession = .adeAccount

  /// Fetch the caller's machines. `baseURL` is the Worker origin (e.g.
  /// `https://ade-account-directory.example.workers.dev`); `token` is the
  /// ClerkKit session JWT presented as `Authorization: Bearer <jwt>`.
  func fetchMachines(
    baseURL: URL,
    token: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> [AccountMachine] {
    try await fetchMachineList(baseURL: baseURL, token: token, refreshToken: refreshToken).machines
  }

  /// The machine list with its forgotten machines (`GET /account/machines`).
  func fetchMachineList(
    baseURL: URL,
    token: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountMachineList {
    let correlationID = UUID().uuidString.lowercased()
    let url = baseURL.appendingPathComponent("account/machines")

    func request(using accessToken: String) async throws -> (
      data: Data,
      http: HTTPURLResponse,
      conditionalLookup: AccountConditionalETagCache.ConditionalLookup?
    ) {
      var request = URLRequest(url: url)
      request.httpMethod = "GET"
      request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      request.setValue(correlationID, forHTTPHeaderField: "X-ADE-Correlation-ID")
      let conditionalLookup = AccountConditionalETagCache.shared.prepare(
        request: &request,
        bearerToken: accessToken,
        enabled: true
      )
      request.timeoutInterval = 12
      request.cachePolicy = .reloadIgnoringLocalCacheData

      let data: Data
      let response: URLResponse
      do {
        (data, response) = try await session.data(for: request)
      } catch {
        throw DirectoryError.transport("Couldn't reach the machine directory.")
      }

      guard let http = response as? HTTPURLResponse else {
        throw DirectoryError.transport("The directory returned an unexpected response.")
      }
      return (data, http, conditionalLookup)
    }

    var attempt = try await request(using: token)
    if attempt.http.statusCode == 401,
       let refreshToken,
       let refreshedToken = await refreshToken()?.trimmingCharacters(in: .whitespacesAndNewlines),
       !refreshedToken.isEmpty {
      attempt = try await request(using: refreshedToken)
    }

    let payloadData: Data
    switch attempt.http.statusCode {
    case 304:
      guard let cachedData = AccountConditionalETagCache.shared.recordNotModified(attempt.conditionalLookup) else {
        throw DirectoryError.server(304)
      }
      payloadData = cachedData
    case 200:
      payloadData = attempt.data
    case 401, 403:
      throw DirectoryError.unauthorized
    default:
      throw DirectoryError.server(attempt.http.statusCode)
    }

    do {
      let decoded = try JSONDecoder().decode(AccountMachinesResponse.self, from: payloadData)
      if attempt.http.statusCode == 200 {
        AccountConditionalETagCache.shared.recordSuccess(
          http: attempt.http,
          data: payloadData,
          lookup: attempt.conditionalLookup
        )
      }
      return AccountMachineList(
        machines: decoded.machines,
        forgotten: decoded.forgotten,
        removed: decoded.removed,
        wipes: decoded.wipes
      )
    } catch {
      throw DirectoryError.transport("The directory returned unreadable data.")
    }
  }

  func renameMachine(
    baseURL: URL,
    token: String,
    machineKey: String,
    customName: String?,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountMachine {
    let key = machineKey.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = customName?.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, (name?.count ?? 0) <= 80 else {
      throw DirectoryError.transport("Machine names can be up to 80 characters.")
    }
    let encodedName: Any = name?.isEmpty == false ? (name ?? "") : NSNull()
    let url = baseURL
      .appendingPathComponent("account/machines")
      .appendingPathComponent(key)
    let body = try JSONSerialization.data(
      withJSONObject: ["customName": encodedName]
    )
    let (data, response) = try await sendMachineRequest(
      method: "PATCH",
      url: url,
      body: body,
      token: token,
      refreshToken: refreshToken
    )
    switch response.statusCode {
    case 200:
      do {
        return try JSONDecoder().decode(AccountMachine.self, from: data)
      } catch {
        throw DirectoryError.transport("The directory returned unreadable data.")
      }
    case 401, 403:
      throw DirectoryError.unauthorized
    default:
      throw DirectoryError.server(response.statusCode)
    }
  }
}

extension AccountDirectoryClient {
  /// Removes a machine from the account (`DELETE /account/machines/<key>`), as
  /// the desktop's "Remove from account" does: the server signs that computer
  /// out of DAEX and takes it off every device's list. It comes back only when
  /// someone signs in on it. A DAEX Cloud computer is refused (delete it
  /// instead).
  func deleteMachine(
    baseURL: URL,
    token: String,
    machineKey: String,
    wipe: Bool = false,
    refreshToken: (() async -> String?)? = nil
  ) async throws {
    let key = machineKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else { throw DirectoryError.transport("No machine to remove.") }
    var url = baseURL
      .appendingPathComponent("account/machines")
      .appendingPathComponent(key)
    // "Sign out and wipe": the same removal, plus a wipe the computer runs
    // the next time it is online. The phone is not a machine, so no `from`.
    if wipe, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
      components.queryItems = [URLQueryItem(name: "wipe", value: "1")]
      url = components.url ?? url
    }
    let (data, response) = try await sendMachineRequest(
      method: "DELETE",
      url: url,
      body: nil,
      token: token,
      refreshToken: refreshToken
    )
    switch response.statusCode {
    case 200...299:
      return
    case 401, 403:
      throw DirectoryError.unauthorized
    case 404 where wipe:
      throw DirectoryError.transport("That computer is no longer on your \(Brand.name) account.")
    case 409 where wipe:
      // The server says why it refused (a DAEX Cloud computer).
      let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
      throw DirectoryError.transport(said ?? AccountMachineActionCopy.cloudComputerError)
    case 409:
      throw DirectoryError.transport(AccountMachineActionCopy.cloudComputerError)
    case 502 where ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["machineRemoved"] as? Bool == true:
      // Removed and signed out; only clearing its Activity failed, which the
      // server reports and does not undo.
      return
    default:
      throw DirectoryError.server(response.statusCode)
    }
  }

  /// Forgets a machine for the whole account
  /// (`POST /account/machines/<key>/forget`): it leaves the machine list on
  /// every device and stays signed in. Answers when it was forgotten (epoch
  /// ms); a second call answers the first time.
  @discardableResult
  func forgetMachine(
    baseURL: URL,
    token: String,
    machineKey: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> Double? {
    let key = machineKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else { throw DirectoryError.transport("No machine to forget.") }
    let url = baseURL
      .appendingPathComponent("account/machines")
      .appendingPathComponent(key)
      .appendingPathComponent("forget")
    let (data, response) = try await sendMachineRequest(
      method: "POST",
      url: url,
      body: nil,
      token: token,
      refreshToken: refreshToken
    )
    switch response.statusCode {
    case 200...299:
      let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      return (payload?["forgottenAt"] as? NSNumber)?.doubleValue
    case 502 where ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["machineForgotten"] as? Bool == true:
      // Hidden; only clearing its Activity failed. A later Forget retries that.
      let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      return (payload?["forgottenAt"] as? NSNumber)?.doubleValue
    case 401, 403:
      throw DirectoryError.unauthorized
    case 404:
      throw DirectoryError.transport("This computer is no longer on your account.")
    case 409:
      throw DirectoryError.transport(AccountMachineActionCopy.cloudComputerError)
    default:
      throw DirectoryError.server(response.statusCode)
    }
  }

  /// "Show again" for a forgotten machine
  /// (`DELETE /account/machines/<key>/forget`). Idempotent; the machine is
  /// listed again from its next heartbeat.
  func unforgetMachine(
    baseURL: URL,
    token: String,
    machineKey: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws {
    let key = machineKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else { throw DirectoryError.transport("No machine to show.") }
    let url = baseURL
      .appendingPathComponent("account/machines")
      .appendingPathComponent(key)
      .appendingPathComponent("forget")
    let (_, response) = try await sendMachineRequest(
      method: "DELETE",
      url: url,
      body: nil,
      token: token,
      refreshToken: refreshToken
    )
    switch response.statusCode {
    case 200...299:
      return
    case 401, 403:
      throw DirectoryError.unauthorized
    default:
      throw DirectoryError.server(response.statusCode)
    }
  }

  /// One authenticated request to `account/machines/<key>`, retried once with
  /// a refreshed token on 401. The caller maps the status.
  private func sendMachineRequest(
    method: String,
    url: URL,
    body: Data?,
    token: String,
    refreshToken: (() async -> String?)?
  ) async throws -> (Data, HTTPURLResponse) {
    let correlationID = UUID().uuidString.lowercased()
    func send(using accessToken: String) async throws -> (Data, HTTPURLResponse) {
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.httpBody = body
      request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      if body != nil {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      }
      request.setValue(correlationID, forHTTPHeaderField: "X-ADE-Correlation-ID")
      request.timeoutInterval = 12
      request.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
          throw DirectoryError.transport("The directory returned an unexpected response.")
        }
        return (data, http)
      } catch let error as DirectoryError {
        throw error
      } catch {
        CrashReporting.capture(error, context: ["area": "account.directory"])
        throw DirectoryError.transport("Couldn't reach the machine directory.")
      }
    }
    var result = try await send(using: token)
    if result.1.statusCode == 401,
       let refreshToken,
       let refreshed = await refreshToken()?.trimmingCharacters(in: .whitespacesAndNewlines),
       !refreshed.isEmpty {
      result = try await send(using: refreshed)
    }
    return result
  }
}

/// Authenticated client for the account-wide Attention API hosted by the push
/// relay. It intentionally shares Clerk session semantics with the account
/// directory but stores the resulting snapshot in the App Group so widgets
/// never need network or authentication access.
struct AccountAttentionAcknowledgmentResult: Equatable, Sendable {
  let applied: [String]
  let stale: [String]
}

struct AccountAttentionDeliveryPreferences: Sendable {
  let mutedSessionIds: [String]
  let notificationsPaused: Bool
}

struct AccountAttentionRelayClient {
  enum RelayError: LocalizedError, Equatable {
    case unauthorized
    case staleOwnership
    case server(Int)
    case transport
    case invalidSnapshot

    var errorDescription: String? {
      switch self {
      case .unauthorized: return "Your session expired. Sign in again."
      case .staleOwnership: return "A newer device owner has already been registered."
      case .server(let status): return "Activity service error (\(status))."
      case .transport: return "Couldn't reach the Activity service."
      case .invalidSnapshot: return "The Activity service returned unreadable data."
      }
    }
  }

  var session: URLSession = .adeAccount

  func fetchSnapshot(
    baseURL: URL,
    token: String,
    since revision: Int,
    streamId: String? = nil,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountAttentionSnapshot {
    var components = URLComponents(
      url: endpoint(baseURL, "snapshot"),
      resolvingAgainstBaseURL: false
    )
    var queryItems = [URLQueryItem(name: "since", value: "\(max(0, revision))")]
    if let streamId = streamId?.trimmingCharacters(in: .whitespacesAndNewlines),
       !streamId.isEmpty {
      queryItems.append(URLQueryItem(name: "streamId", value: streamId))
    }
    // Item kinds beyond agent and pull_request are opt-in: the relay leaves
    // them out for older builds, whose decoders would file them as agents.
    queryItems.append(URLQueryItem(name: "include", value: "message"))
    components?.queryItems = queryItems
    guard let url = components?.url else { throw RelayError.invalidSnapshot }
    let data = try await perform(
      url: url,
      method: "GET",
      token: token,
      body: nil,
      refreshToken: refreshToken,
      conditional: true
    )
    guard let snapshot = ADESharedContainer.decodeAttentionSnapshot(from: data),
          snapshot.contractVersion == ADEAttentionContractVersion else {
      throw RelayError.invalidSnapshot
    }
    return snapshot
  }

  func acknowledge(
    baseURL: URL,
    token: String,
    itemIds: [String],
    dismiss: Bool,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountAttentionAcknowledgmentResult {
    let now = Date()
    return try await acknowledge(
      baseURL: baseURL,
      token: token,
      itemIds: itemIds,
      seenAt: now,
      dismissedAt: dismiss ? now : nil,
      sourceRevisions: nil,
      expectedAccountOwnerId: nil,
      refreshToken: refreshToken
    )
  }

  func acknowledge(
    baseURL: URL,
    token: String,
    itemIds: [String],
    seenAt: Date,
    dismissedAt: Date?,
    sourceRevisions: [String: Int]?,
    expectedAccountOwnerId: String?,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountAttentionAcknowledgmentResult {
    let ids = Array(itemIds.prefix(64))
    guard !ids.isEmpty else {
      return AccountAttentionAcknowledgmentResult(applied: [], stale: [])
    }
    let formatter = ISO8601DateFormatter()
    var payload: [String: Any] = [
      "itemIds": ids,
      "seenAt": formatter.string(from: seenAt),
    ]
    if let dismissedAt {
      payload["dismissedAt"] = formatter.string(from: dismissedAt)
    }
    if let sourceRevisions {
      payload["sourceRevisions"] = sourceRevisions
    }
    if let expectedAccountOwnerId {
      payload["expectedAccountOwnerId"] = expectedAccountOwnerId
    }
    let body = try JSONSerialization.data(withJSONObject: payload)
    let data = try await perform(
      url: endpoint(baseURL, "ack"),
      method: "POST",
      token: token,
      body: body,
      refreshToken: refreshToken
    )
    // Older relays returned no applied/stale arrays. Treat a successful legacy
    // response as applying every requested id so this additive client remains
    // compatible during a staggered rollout.
    guard !data.isEmpty else {
      return AccountAttentionAcknowledgmentResult(applied: ids, stale: [])
    }
    struct Response: Decodable {
      let applied: [String]?
      let stale: [String]?
    }
    guard let response = try? JSONDecoder().decode(Response.self, from: data) else {
      throw RelayError.invalidSnapshot
    }
    return AccountAttentionAcknowledgmentResult(
      applied: response.applied ?? ids,
      stale: response.stale ?? []
    )
  }

  func updatePresence(
    baseURL: URL,
    token: String,
    deviceId: String,
    deviceName: String,
    foreground: Bool,
    attentionVisible: Bool,
    visibleItemIds: [String],
    refreshToken: (() async -> String?)? = nil
  ) async throws {
    let payload: [String: Any] = [
      "deviceId": deviceId,
      "deviceName": deviceName,
      "platform": "iOS",
      "appForeground": foreground,
      "ambientSurfaceVisible": attentionVisible,
      "visibleItemIds": Array(visibleItemIds.prefix(64)),
      "observedAt": ISO8601DateFormatter().string(from: Date()),
    ]
    let body = try JSONSerialization.data(withJSONObject: payload)
    _ = try await perform(
      url: endpoint(baseURL, "presence"),
      method: "POST",
      token: token,
      body: body,
      refreshToken: refreshToken
    )
  }

  func updateDevicePreferences(
    baseURL: URL,
    token: String,
    deviceId: String,
    devicePreferences: [String: Any],
    refreshToken: (() async -> String?)? = nil
  ) async throws {
    guard !deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          JSONSerialization.isValidJSONObject(devicePreferences) else {
      throw RelayError.transport
    }
    let body = try JSONSerialization.data(withJSONObject: devicePreferences)
    let url = endpoint(baseURL, "preferences")
      .appendingPathComponent("devices")
      .appendingPathComponent(deviceId)
    _ = try await perform(
      url: url,
      method: "PATCH",
      token: token,
      body: body,
      refreshToken: refreshToken
    )
  }

  /// Account settings that affect notifications on this device.
  func fetchDeliveryPreferences(
    baseURL: URL,
    token: String,
    deviceId: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> AccountAttentionDeliveryPreferences {
    let data = try await perform(
      url: endpoint(baseURL, "preferences"),
      method: "GET",
      token: token,
      body: nil,
      refreshToken: refreshToken
    )
    let preferences = try Self.parsePreferencesResponse(data)
    let account = preferences["account"] as? [String: Any]
    let devices = preferences["devices"] as? [String: Any]
    let device = devices?[deviceId] as? [String: Any]
    return AccountAttentionDeliveryPreferences(
      mutedSessionIds: Self.mutedSessionIds(from: preferences),
      notificationsPaused: (account?["notificationsEnabled"] as? Bool) == false
        || (device?["deviceDeliveryEnabled"] as? Bool) == false
    )
  }

  /// Mutes or unmutes one chat on every device. This route is the only writer
  /// of the account list; a whole-document save leaves it alone. Returns the
  /// list as the relay holds it after the change.
  func setSessionMuted(
    baseURL: URL,
    token: String,
    sessionId: String,
    muted: Bool,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> [String] {
    let normalized = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalized.isEmpty else { throw RelayError.transport }
    let body = try JSONSerialization.data(withJSONObject: ["muted": muted])
    let url = endpoint(baseURL, "preferences")
      .appendingPathComponent("sessions")
      .appendingPathComponent(normalized)
    let data = try await perform(
      url: url,
      method: "PATCH",
      token: token,
      body: body,
      refreshToken: refreshToken
    )
    return Self.mutedSessionIds(from: try Self.parsePreferencesResponse(data))
  }

  private static func parsePreferencesResponse(_ data: Data) throws -> [String: Any] {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw RelayError.invalidSnapshot
    }
    return object["preferences"] as? [String: Any] ?? [:]
  }

  private static func mutedSessionIds(from preferences: [String: Any]) -> [String] {
    let list = preferences["mutedSessionIds"] as? [Any] ?? []
    return list.compactMap { entry in
      guard let id = (entry as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !id.isEmpty else { return nil }
      return id
    }
  }

  /// Returns the device key Relay issued with this registration, if any. The
  /// caller stores it: Relay keeps only its hash and asks for it when this
  /// install later moves to another account.
  @discardableResult
  func registerDevice(
    baseURL: URL,
    token: String,
    deviceId: String,
    ownershipEpoch: Int,
    apnsToken: String?,
    pushToStartToken: String?,
    clearPushToStartToken: Bool = false,
    bundleId: String,
    apsEnvironment: String,
    deviceName: String,
    preferences: [String: Any],
    deviceKey: String? = nil,
    refreshToken: (() async -> String?)? = nil
  ) async throws -> String? {
    guard !deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          ownershipEpoch > 0,
          ownershipEpoch <= AccountDeviceOwnershipState.maximumSafeEpoch,
          !(clearPushToStartToken && pushToStartToken != nil) else {
      throw RelayError.transport
    }
    var payload: [String: Any] = [
      "ownershipEpoch": ownershipEpoch,
      "bundleId": bundleId,
      "apsEnvironment": apsEnvironment,
      "platform": "iOS",
      "deviceName": deviceName,
      "preferences": preferences,
    ]
    if let apnsToken, !apnsToken.isEmpty { payload["apnsToken"] = apnsToken }
    if let pushToStartToken, !pushToStartToken.isEmpty {
      payload["pushToStartToken"] = pushToStartToken
    }
    if clearPushToStartToken {
      payload["clearPushToStartToken"] = true
    }
    // Registrations run one at a time, so only they ask Relay for a key.
    payload["deviceKeySupported"] = true
    if let deviceKey, !deviceKey.isEmpty { payload["deviceKey"] = deviceKey }
    let body = try JSONSerialization.data(withJSONObject: payload)
    let data = try await perform(
      url: endpoint(baseURL, "devices").appendingPathComponent(deviceId),
      method: "PUT",
      token: token,
      body: body,
      refreshToken: refreshToken
    )
    return Self.issuedDeviceKey(fromResponse: data)
  }

  func unregisterDevice(
    baseURL: URL,
    token: String,
    deviceId: String,
    ownershipEpoch: Int,
    deviceKey: String? = nil,
    timeoutInterval: TimeInterval = 2
  ) async throws {
    let normalizedDeviceId = deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedDeviceId.isEmpty,
          ownershipEpoch > 0,
          ownershipEpoch <= AccountDeviceOwnershipState.maximumSafeEpoch else {
      throw RelayError.transport
    }
    // The key proves this install; `deviceKeySupported` is left out on
    // purpose. A sign-out DELETE can run while a registration is still in
    // flight, and two requests that both get a new key could leave this phone
    // holding the one Relay did not keep.
    var payload: [String: Any] = ["ownershipEpoch": ownershipEpoch]
    if let deviceKey, !deviceKey.isEmpty { payload["deviceKey"] = deviceKey }
    let body = try JSONSerialization.data(withJSONObject: payload)
    _ = try await perform(
      url: endpoint(baseURL, "devices").appendingPathComponent(normalizedDeviceId),
      method: "DELETE",
      token: token,
      body: body,
      refreshToken: nil,
      timeoutInterval: timeoutInterval
    )
  }

  func reportActivityToken(
    baseURL: URL,
    token accessToken: String,
    deviceId: String,
    activityId: String,
    activityToken: String,
    refreshToken: (() async -> String?)? = nil
  ) async throws {
    let normalizedDeviceId = deviceId.trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedActivityId = activityId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !normalizedDeviceId.isEmpty, !normalizedActivityId.isEmpty else {
      throw RelayError.transport
    }
    let url = endpoint(baseURL, "devices")
      .appendingPathComponent(normalizedDeviceId)
      .appendingPathComponent("activities")
      .appendingPathComponent(normalizedActivityId)
    let normalized = activityToken.trimmingCharacters(in: .whitespacesAndNewlines)
    let body = normalized.isEmpty
      ? nil
      : try JSONSerialization.data(withJSONObject: ["token": normalized])
    _ = try await perform(
      url: url,
      method: normalized.isEmpty ? "DELETE" : "PUT",
      token: accessToken,
      body: body,
      refreshToken: refreshToken
    )
  }

  /// Relay mints 32 random bytes as unpadded base64url; anything else is ignored.
  private static func issuedDeviceKey(fromResponse data: Data) -> String? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let key = object["deviceKey"] as? String,
          key.count == 43,
          key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else {
      return nil
    }
    return key
  }

  private func endpoint(_ baseURL: URL, _ leaf: String) -> URL {
    baseURL
      .appendingPathComponent("attention")
      .appendingPathComponent("account")
      .appendingPathComponent(leaf)
  }

  private func perform(
    url: URL,
    method: String,
    token: String,
    body: Data?,
    refreshToken: (() async -> String?)?,
    timeoutInterval: TimeInterval = 12,
    conditional: Bool = false
  ) async throws -> Data {
    func request(using accessToken: String) async throws -> (
      data: Data,
      response: HTTPURLResponse,
      conditionalLookup: AccountConditionalETagCache.ConditionalLookup?
    ) {
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.httpBody = body
      request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      let conditionalLookup = AccountConditionalETagCache.shared.prepare(
        request: &request,
        bearerToken: accessToken,
        enabled: conditional
      )
      if body != nil {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      }
      request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-ADE-Correlation-ID")
      request.timeoutInterval = timeoutInterval
      request.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
          throw RelayError.transport
        }
        return (data, http, conditionalLookup)
      } catch let error as RelayError {
        throw error
      } catch {
        CrashReporting.capture(error, context: ["area": "attention.relay"])
        throw RelayError.transport
      }
    }

    var attempt = try await request(using: token)
    if attempt.response.statusCode == 401,
       let refreshToken,
       let refreshed = await refreshToken()?.trimmingCharacters(in: .whitespacesAndNewlines),
       !refreshed.isEmpty {
      attempt = try await request(using: refreshed)
    }
    switch attempt.response.statusCode {
    case 304:
      guard let cachedData = AccountConditionalETagCache.shared.recordNotModified(attempt.conditionalLookup) else {
        throw RelayError.server(304)
      }
      return cachedData
    case 200..<300:
      AccountConditionalETagCache.shared.recordSuccess(
        http: attempt.response,
        data: attempt.data,
        lookup: attempt.conditionalLookup
      )
      return attempt.data
    case 401, 403: throw RelayError.unauthorized
    case 409: throw RelayError.staleOwnership
    default: throw RelayError.server(attempt.response.statusCode)
    }
  }
}
