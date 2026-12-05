import CryptoKit
import Foundation
import SwiftUI
import UIKit

// DAEX Scouts (`bot` in code) on the iPhone.
//
// - The registry is account data: rows `bots.<part>.<id>` in scope `all` of
//   the account settings store (push relay), the same rows the desktop, the
//   brain and the web client read (`apps/desktop/src/shared/botRegistry.ts`).
//   Reads and writes are account calls: no pin, no machine woken.
// - Everything else about a scout (its chat, memory, state) lives on its home
//   only. Every call goes there through `bots.call` (runtime-scoped sync),
//   never to the selected project's machine (CLAUDE.md, "Built for remote
//   machines"). A DAEX Cloud home never reads as asleep or offline: a plain
//   send to a resting one goes to the account's queue, which wakes it.
// - The list reads on appear, on coming to the front and after this phone's
//   own writes. No poll and no timer.

// MARK: - Registry types (desktop `shared/types/bots.ts`)

enum BotKind: String, Codable, Hashable {
  case cto
  case bot
}

enum BotRegistryPart: String, CaseIterable {
  case bot, deleted, project, home, brain, mute, status, read
}

/// Who made a scout.
enum BotCreatedBy: Hashable {
  case person
  case bot(botId: String)

  var json: [String: Any] {
    switch self {
    case .person: return ["kind": "person"]
    case .bot(let botId): return ["kind": "bot", "botId": botId]
    }
  }
}

/// `bots.bot.<id>`: the scout itself.
struct BotRecord: Hashable {
  var id: String
  var kind: BotKind
  var name: String
  var look: BotLook
  var personality: String?
  var createdAt: String
  var createdBy: BotCreatedBy
  var deletedAt: String?

  var json: [String: Any] {
    var out: [String: Any] = [
      "v": 1,
      "id": id,
      "kind": kind.rawValue,
      "name": name,
      "look": look.record,
      "createdAt": createdAt,
      "createdBy": createdBy.json,
    ]
    if let personality { out["personality"] = personality }
    if let deletedAt { out["deletedAt"] = deletedAt }
    return out
  }
}

/// Where a scout lives (`BotHome`).
enum BotHome: Hashable {
  case machine(deviceId: String, name: String, hostname: String?, chosenAt: String)
  case cloud(instanceId: String?, deviceId: String?, machineKey: String?, name: String?, chosenAt: String)

  var isCloud: Bool {
    if case .cloud = self { return true }
    return false
  }

  var chosenAt: String {
    switch self {
    case .machine(_, _, _, let chosenAt), .cloud(_, _, _, _, let chosenAt): return chosenAt
    }
  }

  var json: [String: Any] {
    switch self {
    case let .machine(deviceId, name, hostname, chosenAt):
      var out: [String: Any] = ["kind": "machine", "deviceId": deviceId, "name": name, "chosenAt": chosenAt]
      if let hostname { out["hostname"] = hostname }
      return out
    case let .cloud(instanceId, deviceId, machineKey, name, chosenAt):
      var out: [String: Any] = [
        "kind": "cloud",
        "instanceId": instanceId as Any? ?? NSNull(),
        "deviceId": deviceId as Any? ?? NSNull(),
        "machineKey": machineKey as Any? ?? NSNull(),
        "chosenAt": chosenAt,
      ]
      if let name { out["name"] = name }
      return out
    }
  }
}

/// The scout's project note: the default repository for "start a lane".
struct BotProjectNote: Hashable {
  var origin: String?
  var name: String
  var localDeviceId: String??
  /// A project's CTO only: every address of a renamed repository (`BotProjectNote.addresses`).
  var addresses: [String] = []
  /// When it was made the project's main scout; `.some(nil)`: turned off. Absent: a CTO is main, another scout isn't.
  var mainAt: String??

  var json: [String: Any] {
    var out: [String: Any] = ["origin": origin as Any? ?? NSNull(), "name": name]
    if let localDeviceId { out["localDeviceId"] = localDeviceId as Any? ?? NSNull() }
    if !addresses.isEmpty { out["addresses"] = addresses }
    if let mainAt { out["mainAt"] = mainAt as Any? ?? NSNull() }
    return out
  }
}

struct BotBrain: Hashable {
  var modelId: String?
  var reasoningEffort: String?

  var json: [String: Any] {
    ["modelId": modelId as Any? ?? NSNull(), "reasoningEffort": reasoningEffort as Any? ?? NSNull()]
  }
}

/// `bots.status.<id>`, written by the home brain only.
struct BotStatus: Hashable {
  var homeDeviceId: String
  var sessionId: String?
  var lastReplySeq: Int
  var lastReplyAt: String?
  var needsYou: Bool
  var needsYouSince: String?
  var working: Bool
  var updatedAt: String
  /// What it is doing, in one plain line (at most 80 characters), while it works.
  var activity: String? = nil
}

/// A scout as every list shows it.
struct BotSummary: Identifiable, Hashable {
  var record: BotRecord
  var project: BotProjectNote?
  var home: BotHome?
  var brain: BotBrain?
  var muted: Bool
  var status: BotStatus?
  var readSeq: Int

  var id: String { record.id }
  var name: String { record.name }
  var look: BotLook { record.look }
  var kind: BotKind { record.kind }

  /// The two badges. Mute silences unread (and sound and push), never "needs you".
  var badges: (needsYou: Bool, unread: Bool) {
    (status?.needsYou == true, !muted && (status?.lastReplySeq ?? 0) > readSeq)
  }
}

enum BotRowSkipReason: String {
  case unknownPart = "unknown_part"
  case badId = "bad_id"
  case unreadable
  case idMismatch = "id_mismatch"
  case noBot = "no_bot"
  case deleted
}

struct BotRowSkip: Hashable {
  let key: String
  let reason: BotRowSkipReason
}

struct BotRegistryParse {
  var bots: [BotSummary] = []
  /// `project`: a deleted CTO's, whose addresses still name one repository.
  var deleted: [(id: String, deletedAt: String, project: BotProjectNote?)] = []
  var skipped: [BotRowSkip] = []
  /// The account's pins (`bots.pins`), in order: scout ids and
  /// `chat:<machineKey>:<sessionId>`, without scouts that are gone.
  var pins: [String] = []
  /// CTO ids that stand for another live CTO: a renamed repository has one (`BotRegistryParse.merged`).
  var merged: [String: String] = [:]

  func isDeleted(_ id: String) -> Bool { deleted.contains { $0.id == (merged[id] ?? id) } }
}

/// One account settings row, as the relay returns it.
struct BotRegistryRowInput {
  var scope: String
  var key: String
  var value: Any?
  var updatedAt: String?
  var deleted: Bool = false
}

/// One registry write: a part, a scout and that part's JSON value.
struct BotRegistryWrite {
  var part: BotRegistryPart
  var botId: String
  var value: Any
}

/// One account settings row to write.
struct BotRegistryRowWrite {
  var scope: String
  var key: String
  var value: Any
}

struct BotRegistryRefusal: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

// MARK: - Registry rules (desktop `shared/botRegistry.ts`, `botRegistryWrites.ts`)

enum BotRegistry {
  static let keyPrefix = "bots."
  static let scope = "all"
  static let maxPerAccount = 50
  static let nameMaxChars = 60
  static let personalities: Set<String> = ["focused", "friendly", "playful"]
  private static let idPattern = try! NSRegularExpression(pattern: "^(?:cto_[a-z2-7]{20}|bot_[a-z2-7]{26})$")
  private static let base32Alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")

  static func settingKey(_ part: BotRegistryPart, _ id: String) -> String { "\(keyPrefix)\(part.rawValue).\(id)" }

  // MARK: Pins (desktop `BOT_PINS_SETTING_KEY`, `botChatPinId`, `parseBotPinId`, `parseBotPins`)

  /// The account's pins row: one key, not a part of one scout.
  static let pinsKey = "\(keyPrefix)pins"
  static let maxPins = 20
  private static let chatPinPrefix = "chat:"
  private static let pinPartMax = 200

  private static func hasSpace(_ text: String) -> Bool {
    text.unicodeScalars.contains { CharacterSet.whitespacesAndNewlines.contains($0) }
  }

  private static func isPinPart(_ text: String) -> Bool {
    !text.isEmpty && text.utf16.count <= pinPartMax && !hasSpace(text) && !text.contains(":")
  }

  /// A plain chat's pin id: `chat:<machineKey>:<sessionId>`, where the machine
  /// key is the account directory's key for the chat's machine; nil when
  /// either part can't be one.
  static func chatPinId(machineKey: String?, sessionId: String?) -> String? {
    let key = machineKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let id = sessionId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard isPinPart(key), !id.isEmpty, id.utf16.count <= pinPartMax, !hasSpace(id) else { return nil }
    return "\(chatPinPrefix)\(key):\(id)"
  }

  /// Whether this build can read a pin id: a scout id or a plain chat's.
  static func isPinId(_ value: Any?) -> Bool {
    guard let text = value as? String else { return false }
    if isBotId(text) { return true }
    guard text.hasPrefix(chatPinPrefix) else { return false }
    let rest = text.dropFirst(chatPinPrefix.count)
    guard let colon = rest.firstIndex(of: ":"), colon > rest.startIndex else { return false }
    return chatPinId(machineKey: String(rest[..<colon]), sessionId: String(rest[rest.index(after: colon)...])) == text
  }

  /// The pins a `bots.pins` value holds, read tolerantly: ids this build
  /// can't read are dropped, a repeat keeps its first place, at most 20.
  static func parsePins(_ value: Any?) -> [String] {
    // Only `v: 1` is a pins value; any other version reads as no pins.
    guard let object = value as? [String: Any],
          isOne(object["v"]),
          let ids = object["ids"] as? [Any] else { return [] }
    var out: [String] = []
    for id in ids {
      if out.count >= maxPins { break }
      if isPinId(id), let text = id as? String, !out.contains(text) { out.append(text) }
    }
    return out
  }

  static func isBotId(_ value: Any?) -> Bool {
    guard let value = value as? String else { return false }
    return idPattern.firstMatch(in: value, range: NSRange(location: 0, length: (value as NSString).length)) != nil
  }

  /// RFC 4648 base32, lower case, no padding, most significant bit first.
  static func base32(_ bytes: [UInt8]) -> String {
    var out = ""
    var buffer: UInt32 = 0
    var bits = 0
    for byte in bytes {
      buffer = (buffer << 8) | UInt32(byte)
      bits += 8
      while bits >= 5 {
        out.append(base32Alphabet[Int((buffer >> UInt32(bits - 5)) & 31)])
        bits -= 5
      }
      buffer &= (1 << UInt32(bits)) - 1
    }
    if bits > 0 { out.append(base32Alphabet[Int((buffer << UInt32(5 - bits)) & 31)]) }
    return out
  }

  /// A project's CTO scout id: `"cto_" + base32(sha256(utf8("cto:" + scope)))[0..20]`.
  static func ctoBotId(scope: String) -> String {
    let digest = SHA256.hash(data: Data("cto:\(scope)".utf8))
    return "cto_" + String(base32(Array(digest)).prefix(20))
  }

  /// The scope a project's CTO id is made from: `repo:<host>/<path>` for a
  /// project with an origin, else `local:<deviceId>:<projectId>`, else nil.
  static func ctoScope(origin: String?, deviceId: String?, projectId: String?) -> String? {
    if let repo = accountRepoScopeKey(origin) { return repo }
    let device = deviceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let project = projectId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return device.isEmpty || project.isEmpty ? nil : "local:\(device):\(project)"
  }

  /// A new scout's id: `bot_` + 26 base32 characters of 130 random bits.
  static func newBotId() -> String {
    var bytes = [UInt8](repeating: 0, count: 17)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return "bot_" + String(base32(bytes).prefix(26))
  }

  /// Desktop `normalizeGitRemoteIdentity` (`crossMachineHandoff.ts`).
  static func normalizeGitRemoteIdentity(_ value: String?) -> String? {
    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !trimmed.isEmpty else { return nil }
    func stripSuffix(_ text: String) -> String {
      var out = text
      if let mark = out.firstIndex(where: { $0 == "?" || $0 == "#" }) { out = String(out[..<mark]) }
      if out.lowercased().hasSuffix(".git") { out = String(out.dropLast(4)) }
      return out
    }
    if !trimmed.contains("://") {
      let withoutSuffix = stripSuffix(trimmed)
      // `^(?:[^@/:]+@)?([^:]+):(.+)$`
      let scp = try! NSRegularExpression(pattern: "^(?:[^@/:]+@)?([^:]+):(.+)$")
      let ns = withoutSuffix as NSString
      if let match = scp.firstMatch(in: withoutSuffix, range: NSRange(location: 0, length: ns.length)) {
        let host = ns.substring(with: match.range(at: 1))
        var path = ns.substring(with: match.range(at: 2))
        while path.hasPrefix("/") { path.removeFirst() }
        return "\(host.lowercased())/\(path)".lowercased()
      }
      return withoutSuffix.lowercased()
    }
    if let components = URLComponents(string: trimmed), let host = components.host, components.scheme != nil {
      var path = components.percentEncodedPath
      while path.hasPrefix("/") { path.removeFirst() }
      if path.lowercased().hasSuffix(".git") { path = String(path.dropLast(4)) }
      return "\(host.lowercased())/\(path)".lowercased()
    }
    return stripSuffix(trimmed).lowercased()
  }

  /// Desktop `accountRepoScopeKey`: `repo:<host>/<path>`, or nil for a remote with no path.
  static func accountRepoScopeKey(_ origin: String?) -> String? {
    guard let identity = normalizeGitRemoteIdentity(origin) else { return nil }
    var cleaned = identity
    // `/^[^/@]+@/`: a non-empty user part before the first `@`, with no `/`.
    if let at = cleaned.firstIndex(of: "@"), at != cleaned.startIndex, !cleaned[..<at].contains("/") {
      cleaned = String(cleaned[cleaned.index(after: at)...])
    }
    while cleaned.hasSuffix("/") { cleaned.removeLast() }
    guard cleaned.contains("/") else { return nil }
    return "repo:\(cleaned)"
  }

  /// A name as shown: whitespace folded, cut at 60 characters. Nil when nothing is left.
  static func normalizeName(_ value: Any?) -> String? {
    guard let text = value as? String else { return nil }
    let folded = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard !folded.isEmpty else { return nil }
    return String(String.UnicodeScalarView(folded.unicodeScalars.prefix(nameMaxChars)))
  }

  /// The old CTO avatar an older client reads for a scout's look (`botLookToLegacyAvatar`).
  static func legacyAvatar(for look: BotLook, base: CtoAvatarLook?) -> CtoAvatarLook {
    let shape: String = {
      switch look.animal {
      case .penguin: return "pebble"
      case .frog, .dog: return "bean"
      case .fox, .lion: return "spark"
      case .owl, .monkey: return "chip"
      case .koala, .cat: return "drop"
      case .bunny, .deer: return "cloud"
      case .bear: return "hex"
      }
    }()
    let hex: String = {
      switch look.color {
      case .indigo: return "#7c9cff"
      case .sky: return "#46bdf0"
      case .emerald: return "#3ecf9c"
      case .lime: return "#a8d35a"
      case .amber: return "#f4bf4f"
      case .orange: return "#ff9150"
      case .rose: return "#ff6b7e"
      case .pink: return "#f28ac9"
      case .violet: return "#9a72ff"
      case .slate: return "#556079"
      case .teal: return "#00d5be"
      case .red: return "#ff6467"
      }
    }()
    return CtoAvatarLook(
      shape: shape,
      color: hex,
      eyes: base?.eyes ?? CtoAvatarLook.default.eyes,
      energy: base?.energy ?? CtoAvatarLook.default.energy
    )
  }

  /// The CTO-style look a scout's page draws with (its working line, glow and
  /// state cards): its shape, in the neutral default colour, since a scout's
  /// colour is shown nowhere.
  static func displayAvatar(for look: BotLook) -> CtoAvatarLook {
    var avatar = legacyAvatar(for: look, base: nil)
    avatar.color = CtoAvatarLook.default.color
    return avatar
  }

  /// The old `cto.homeMachine` record written beside a CTO scout's home (`botHomeToCtoHomeRecord`).
  static func ctoHomeRecord(for home: BotHome) -> [String: Any]? {
    switch home {
    case let .machine(deviceId, name, hostname, chosenAt):
      return ["version": 1, "deviceId": deviceId, "name": name, "hostname": hostname as Any? ?? NSNull(), "chosenAt": chosenAt]
    case let .cloud(instanceId, deviceId, _, name, chosenAt):
      guard let instanceId, !instanceId.isEmpty else { return nil }
      let shown = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return [
        "version": 1,
        "deviceId": deviceId as Any? ?? NSNull(),
        "name": shown.isEmpty ? Brand.cloudName : shown,
        "hostname": NSNull(),
        "chosenAt": chosenAt,
        "cloudInstanceId": instanceId,
      ]
    }
  }

  // MARK: Reading the rows

  private static func nonEmpty(_ value: Any?) -> String? {
    guard let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return text
  }

  /// `value === null || typeof value === "string"`; `.some(nil)` is a JSON null.
  private static func stringOrNull(_ value: Any?) -> (ok: Bool, value: String?) {
    if value == nil || value is NSNull { return (true, nil) }
    if let text = value as? String { return (true, text) }
    return (false, nil)
  }

  private static func count(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double >= 0 else { return nil }
    return Int(double.rounded(.down))
  }

  /// `value === 1`: the number one, never `true`.
  private static func isOne(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
    return number.doubleValue == 1
  }

  private static func isBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func stamp(_ row: BotRegistryRowInput) -> Double {
    guard let text = row.updatedAt, let date = parseISODate(text) else { return -Double.infinity }
    return date.timeIntervalSince1970
  }

  static func parseISODate(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: text) { return date }
    return ISO8601DateFormatter().date(from: text)
  }

  static func nowISO() -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date())
  }

  private static func readRecord(id: String, value: Any?) -> BotRecord? {
    guard let object = value as? [String: Any], isOne(object["v"]), object["id"] as? String == id else { return nil }
    let kindText = object["kind"] as? String
    let kind: BotKind
    if kindText == "cto", id.hasPrefix("cto_") { kind = .cto }
    else if kindText == "bot", id.hasPrefix("bot_") { kind = .bot }
    else { return nil }
    guard let name = normalizeName(object["name"]), let createdAt = nonEmpty(object["createdAt"]) else { return nil }
    let createdBy: BotCreatedBy = {
      if let by = object["createdBy"] as? [String: Any], by["kind"] as? String == "bot", isBotId(by["botId"]),
         let botId = by["botId"] as? String {
        return .bot(botId: botId)
      }
      return .person
    }()
    let lookObject = object["look"] as? [String: Any]
    let personality = (object["personality"] as? String).flatMap { personalities.contains($0) ? $0 : nil }
    return BotRecord(
      id: id,
      kind: kind,
      name: name,
      look: BotLook(animal: lookObject?["animal"] as? String, color: lookObject?["color"] as? String, skin: lookObject?["skin"] as? String, seed: id),
      personality: personality,
      createdAt: createdAt,
      createdBy: createdBy,
      deletedAt: nonEmpty(object["deletedAt"])
    )
  }

  /// The most addresses of one repository a CTO's project note holds.
  private static let projectAddressesMax = 20

  /// The CTO ids that stand for another CTO (`mergedCtos`). `bots` is oldest
  /// first: of the CTOs one repository's addresses name, the oldest is its CTO.
  /// Notes that share an address are one group.
  private static func mergedCtos(_ bots: [BotSummary]) -> [String: String] {
    var groups: [Set<String>] = []
    for bot in bots where bot.record.kind == .cto {
      guard let addresses = bot.project?.addresses, !addresses.isEmpty else { continue }
      let ids = Set([bot.id] + addresses.map { ctoBotId(scope: $0) })
      let joined = groups.filter { !$0.isDisjoint(with: ids) }
      groups.removeAll { !$0.isDisjoint(with: ids) }
      groups.append(joined.reduce(ids) { $0.union($1) })
    }
    var merged: [String: String] = [:]
    for ids in groups {
      guard let into = bots.first(where: { ids.contains($0.id) })?.id else { continue }
      for id in ids where id != into { merged[id] = into }
    }
    return merged
  }

  // MARK: A project's main scout (desktop `projectMainScout`, `mainScoutNotes`)

  private static func scopes(_ project: BotProjectNote?) -> [String] {
    [accountRepoScopeKey(project?.origin)].compactMap { $0 } + (project?.addresses ?? [])
  }

  /// Only a CTO's note lists a repository's addresses, a deleted one's included.
  private static func addresses(ofProject scope: String, in registry: BotRegistryParse) -> Set<String> {
    let notes = registry.bots.filter { $0.record.kind == .cto }.map(\.project) + registry.deleted.map(\.project)
    let known = notes.first { $0?.addresses.isEmpty == false && scopes($0).contains(scope) } ?? nil
    return Set([scope] + scopes(known))
  }

  /// The scouts of the repository at `scope`, by any of its known addresses.
  private static func scouts(ofProject scope: String, in registry: BotRegistryParse) -> [BotSummary] {
    let known = addresses(ofProject: scope, in: registry)
    return registry.bots.filter { !known.isDisjoint(with: scopes($0.project)) }
  }

  private static func mainStamp(_ bot: BotSummary) -> String? {
    guard let project = bot.project else { return nil }
    if let mainAt = project.mainAt { return mainAt }
    return bot.record.kind == .cto ? "" : nil
  }

  /// The project's main scout. `none`: it has none by the person's choice, not only because its CTO isn't read yet.
  static func mainScout(ofProject scope: String, in registry: BotRegistryParse) -> (scout: BotSummary?, none: Bool) {
    let scouts = scouts(ofProject: scope, in: registry)
    var main: (scout: BotSummary, at: String)?
    for bot in scouts {
      guard let at = mainStamp(bot) else { continue }
      if main.map({ at > $0.at }) ?? true { main = (bot, at) }
    }
    let ctoKnown = scouts.contains { $0.record.kind == .cto }
      || addresses(ofProject: scope, in: registry).contains { registry.isDeleted(ctoBotId(scope: $0)) }
    return (main?.scout, main == nil && ctoKnown)
  }

  /// Makes a scout its project's main scout, or leaves the project with none:
  /// off is written on every scout that would take its place.
  static func mainScoutWrites(_ bot: BotSummary, main: Bool, in registry: BotRegistryParse) -> [BotRegistryWrite] {
    guard let project = bot.project, let scope = accountRepoScopeKey(project.origin) else { return [] }
    func write(_ bot: BotSummary, _ note: BotProjectNote, _ mainAt: String?) -> BotRegistryWrite {
      var note = note
      note.mainAt = .some(mainAt)
      return BotRegistryWrite(part: .project, botId: bot.id, value: note.json)
    }
    if main { return [write(bot, project, nowISO())] }
    return scouts(ofProject: scope, in: registry).compactMap { other in
      guard let note = other.project, mainStamp(other) != nil else { return nil }
      return write(other, note, nil)
    }
  }

  /// `.none`: unreadable. `.some(nil)`: no project.
  private static func readProject(_ value: Any?) -> BotProjectNote?? {
    if value is NSNull { return .some(nil) }
    guard let object = value as? [String: Any], let name = nonEmpty(object["name"]) else { return .none }
    let origin = stringOrNull(object["origin"])
    guard origin.ok else { return .none }
    var note = BotProjectNote(origin: origin.value, name: name.trimmingCharacters(in: .whitespacesAndNewlines))
    if object.keys.contains("localDeviceId") {
      let local = object["localDeviceId"]
      if local is NSNull { note.localDeviceId = .some(nil) } else if let text = local as? String { note.localDeviceId = .some(text) }
    }
    if let addresses = object["addresses"] as? [Any] {
      note.addresses = Array(addresses.compactMap { $0 as? String }.filter { $0.hasPrefix("repo:") }.prefix(projectAddressesMax))
    }
    if let mainAt = nonEmpty(object["mainAt"]) { note.mainAt = .some(mainAt) } else if object["mainAt"] is NSNull { note.mainAt = .some(nil) }
    return .some(note)
  }

  private static func readHome(_ value: Any?) -> BotHome? {
    guard let object = value as? [String: Any], let chosenAt = nonEmpty(object["chosenAt"]) else { return nil }
    switch object["kind"] as? String {
    case "machine":
      guard let deviceId = nonEmpty(object["deviceId"]), let name = nonEmpty(object["name"]) else { return nil }
      let hostname = stringOrNull(object["hostname"])
      return .machine(deviceId: deviceId, name: name, hostname: hostname.ok ? hostname.value : nil, chosenAt: chosenAt)
    case "cloud":
      let instanceId = stringOrNull(object["instanceId"])
      let deviceId = stringOrNull(object["deviceId"])
      let machineKey = stringOrNull(object["machineKey"])
      guard instanceId.ok, deviceId.ok, machineKey.ok else { return nil }
      let name = stringOrNull(object["name"])
      return .cloud(instanceId: instanceId.value, deviceId: deviceId.value, machineKey: machineKey.value, name: name.ok ? name.value : nil, chosenAt: chosenAt)
    default:
      return nil
    }
  }

  private static func readBrain(_ value: Any?) -> BotBrain? {
    guard let object = value as? [String: Any] else { return nil }
    let model = stringOrNull(object["modelId"])
    let effort = stringOrNull(object["reasoningEffort"])
    guard model.ok, effort.ok else { return nil }
    return BotBrain(modelId: model.value, reasoningEffort: effort.value)
  }

  /// The status row's `activity` (desktop `botActivityLine`): spaces folded,
  /// at most 80 characters. Anything but a non-empty string is no line; it
  /// never makes the row unreadable (an older brain writes none).
  static func activityLine(_ value: Any?) -> String? {
    guard let text = value as? String else { return nil }
    let folded = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    guard !folded.isEmpty else { return nil }
    return String(folded.prefix(80))
  }

  private static func readStatus(_ value: Any?) -> BotStatus? {
    guard let object = value as? [String: Any], isOne(object["v"]),
          let homeDeviceId = nonEmpty(object["homeDeviceId"]),
          let lastReplySeq = count(object["lastReplySeq"]),
          let needsYou = isBool(object["needsYou"]),
          let working = isBool(object["working"]),
          let updatedAt = nonEmpty(object["updatedAt"]) else { return nil }
    let sessionId = stringOrNull(object["sessionId"])
    let lastReplyAt = stringOrNull(object["lastReplyAt"])
    let needsYouSince = stringOrNull(object["needsYouSince"])
    guard sessionId.ok, lastReplyAt.ok, needsYouSince.ok else { return nil }
    return BotStatus(
      homeDeviceId: homeDeviceId,
      sessionId: sessionId.value,
      lastReplySeq: lastReplySeq,
      lastReplyAt: lastReplyAt.value,
      needsYou: needsYou,
      needsYouSince: needsYouSince.value,
      working: working,
      updatedAt: updatedAt,
      activity: activityLine(object["activity"])
    )
  }

  /// The scouts on the account, from its settings rows (`parseBotRows`).
  static func parse(_ rows: [BotRegistryRowInput]) -> BotRegistryParse {
    var newest: [String: BotRegistryRowInput] = [:]
    for row in rows where row.scope == scope && row.key.hasPrefix(keyPrefix) {
      if let held = newest[row.key], stamp(row) < stamp(held) { continue }
      newest[row.key] = row
    }

    var skipped: [BotRowSkip] = []
    var parsed: [(key: String, part: BotRegistryPart, id: String, row: BotRegistryRowInput)] = []
    var pinned: [String] = []
    for (key, row) in newest {
      if key == pinsKey {
        pinned = row.deleted ? [] : parsePins(row.value)
        continue
      }
      if row.deleted { continue }
      let rest = key.dropFirst(keyPrefix.count)
      guard let dot = rest.firstIndex(of: "."), dot > rest.startIndex else {
        skipped.append(BotRowSkip(key: key, reason: .unknownPart))
        continue
      }
      guard let part = BotRegistryPart(rawValue: String(rest[..<dot])) else {
        skipped.append(BotRowSkip(key: key, reason: .unknownPart))
        continue
      }
      let id = String(rest[rest.index(after: dot)...])
      guard isBotId(id) else {
        skipped.append(BotRowSkip(key: key, reason: .badId))
        continue
      }
      parsed.append((key, part, id, row))
    }

    var deletedAt: [String: String] = [:]
    var deletedCtoProjects: [String: BotProjectNote] = [:]
    var records: [String: BotRecord] = [:]
    for entry in parsed {
      if entry.part == .deleted {
        let object = entry.row.value as? [String: Any]
        deletedAt[entry.id] = nonEmpty(object?["deletedAt"]) ?? entry.row.updatedAt ?? ""
      } else if entry.part == .bot {
        // `value.id !== undefined && value.id !== key's id` (a JSON null counts).
        if let object = entry.row.value as? [String: Any], object.keys.contains("id"), (object["id"] as? String) != entry.id {
          skipped.append(BotRowSkip(key: entry.key, reason: .idMismatch))
          continue
        }
        guard let record = readRecord(id: entry.id, value: entry.row.value) else {
          skipped.append(BotRowSkip(key: entry.key, reason: .unreadable))
          continue
        }
        records[entry.id] = record
      }
    }
    for (id, record) in records where record.deletedAt != nil && deletedAt[id] == nil {
      deletedAt[id] = record.deletedAt
    }

    var summaries: [String: BotSummary] = [:]
    for (id, record) in records where deletedAt[id] == nil {
      var live = record
      live.deletedAt = nil
      summaries[id] = BotSummary(record: live, project: nil, home: nil, brain: nil, muted: false, status: nil, readSeq: 0)
    }

    for entry in parsed where entry.part != .bot && entry.part != .deleted {
      if deletedAt[entry.id] != nil {
        if entry.part == .project, entry.id.hasPrefix("cto_"), let project = readProject(entry.row.value) {
          deletedCtoProjects[entry.id] = project
        }
        skipped.append(BotRowSkip(key: entry.key, reason: .deleted))
        continue
      }
      guard var summary = summaries[entry.id] else {
        skipped.append(BotRowSkip(key: entry.key, reason: .noBot))
        continue
      }
      let value = entry.row.value
      var readable = true
      switch entry.part {
      case .project:
        if let project = readProject(value) { summary.project = project } else { readable = false }
      case .home:
        if let home = readHome(value) { summary.home = home } else { readable = false }
      case .brain:
        if let brain = readBrain(value) { summary.brain = brain } else { readable = false }
      case .mute:
        if let muted = isBool(value) { summary.muted = muted } else { readable = false }
      case .status:
        if let status = readStatus(value) { summary.status = status } else { readable = false }
      case .read:
        if let object = value as? [String: Any], let seq = count(object["seq"]) { summary.readSeq = seq } else { readable = false }
      case .bot, .deleted:
        break
      }
      summaries[entry.id] = summary
      if !readable { skipped.append(BotRowSkip(key: entry.key, reason: .unreadable)) }
    }

    let live = summaries.values.sorted { a, b in
      if a.record.createdAt != b.record.createdAt { return a.record.createdAt < b.record.createdAt }
      return a.id < b.id
    }
    let merged = mergedCtos(live)
    let bots = live.filter { merged[$0.id] == nil }
    let deleted = deletedAt.map { (id: $0.key, deletedAt: $0.value, project: deletedCtoProjects[$0.key]) }.sorted { $0.id < $1.id }
    var pins: [String] = []
    for id in pinned.map({ merged[$0] ?? $0 }) where !pins.contains(id) && (!isBotId(id) || summaries[id] != nil) { pins.append(id) }
    return BotRegistryParse(bots: bots, deleted: deleted, skipped: skipped.sorted { $0.key < $1.key }, pins: pins, merged: merged)
  }

  // MARK: Writing

  private static func probeRecord(_ botId: String) -> [String: Any] {
    [
      "v": 1, "id": botId, "kind": botId.hasPrefix("cto_") ? "cto" : "bot", "name": "probe",
      "look": ["animal": "lion", "color": "indigo"], "createdAt": "1970-01-01T00:00:00.000Z",
      "createdBy": ["kind": "person"],
    ]
  }

  /// The write, or a plain refusal: a value is accepted only when `parse`
  /// reads it back, so the phone never puts a row on the account another
  /// client drops (`readBotRegistryWrite`).
  static func validate(_ write: BotRegistryWrite) throws -> BotRegistryWrite {
    guard isBotId(write.botId) else { throw BotRegistryRefusal(message: "That isn't a \(Brand.botNoun)'s id.") }
    let key = settingKey(write.part, write.botId)
    let stampText = "1970-01-01T00:00:01.000Z"
    switch write.part {
    case .deleted:
      guard let object = write.value as? [String: Any], isOne(object["v"]),
            let at = nonEmpty(object["deletedAt"]) else {
        throw BotRegistryRefusal(message: "A \(Brand.botNoun)'s delete needs the time it was deleted.")
      }
      return BotRegistryWrite(part: .deleted, botId: write.botId, value: ["v": 1, "deletedAt": at])
    case .bot:
      let parsed = parse([BotRegistryRowInput(scope: scope, key: key, value: write.value, updatedAt: stampText)])
      guard parsed.bots.contains(where: { $0.id == write.botId }) || parsed.isDeleted(write.botId) else {
        throw BotRegistryRefusal(message: "That \(Brand.botNoun) can't be saved: its name, look or id isn't one \(Brand.name) can read.")
      }
      return write
    default:
      let parsed = parse([
        BotRegistryRowInput(scope: scope, key: settingKey(.bot, write.botId), value: probeRecord(write.botId), updatedAt: stampText),
        BotRegistryRowInput(scope: scope, key: key, value: write.value, updatedAt: stampText),
      ])
      if parsed.skipped.contains(where: { $0.key == key }) {
        throw BotRegistryRefusal(message: "That \(write.part.rawValue) can't be saved for a \(Brand.botNoun): \(Brand.name) can't read it back.")
      }
      return write
    }
  }

  static func isDeleteWrite(_ write: BotRegistryWrite) -> Bool {
    if write.part == .deleted { return true }
    guard write.part == .bot, let object = write.value as? [String: Any] else { return false }
    return nonEmpty(object["deletedAt"]) != nil
  }

  /// The rows one write puts on the account, in order (`planBotRegistryWrite`).
  static func plan(_ named: BotRegistryWrite, registry: BotRegistryParse, now: String = nowISO()) throws -> [BotRegistryRowWrite] {
    // A renamed repository's CTO named by another address's id is that one CTO.
    var write = named
    if let botId = registry.merged[named.botId] {
      write.botId = botId
      if named.part == .bot, var record = named.value as? [String: Any] {
        record["id"] = botId
        write.value = record
      }
    }
    let key = settingKey(write.part, write.botId)
    let deleted = registry.isDeleted(write.botId)
    let live = registry.bots.first { $0.id == write.botId }

    if isDeleteWrite(write) {
      let object = write.value as? [String: Any]
      let deletedAt = nonEmpty(object?["deletedAt"]) ?? now
      var rows = [BotRegistryRowWrite(scope: scope, key: settingKey(.deleted, write.botId), value: ["v": 1, "deletedAt": deletedAt])]
      var record: [String: Any]?
      if write.part == .bot {
        record = object
      } else if let live {
        var plain = live.record
        plain.deletedAt = nil
        record = plain.json
      }
      if var record {
        record["deletedAt"] = deletedAt
        rows.append(BotRegistryRowWrite(scope: scope, key: settingKey(.bot, write.botId), value: record))
      }
      // A renamed repository's CTO goes at every address, or the next one would show again.
      for id in registry.merged.filter({ $0.value == write.botId }).keys.sorted() {
        rows.append(BotRegistryRowWrite(scope: scope, key: settingKey(.deleted, id), value: ["v": 1, "deletedAt": deletedAt]))
      }
      return rows
    }

    if deleted { throw BotRegistryRefusal(message: "That \(Brand.botNoun) was deleted, so it can't be changed.") }
    if write.part == .bot, live == nil, registry.bots.count >= maxPerAccount {
      throw BotRegistryRefusal(message: "Your account has \(maxPerAccount) \(Brand.botsNoun), the most it can have. Delete one to make another.")
    }

    var rows = [BotRegistryRowWrite(scope: scope, key: key, value: write.value)]
    if write.part == .home, write.botId.hasPrefix("cto_"),
       let homeObject = write.value as? [String: Any],
       let home = readHome(homeObject),
       let legacy = ctoHomeRecord(for: home) {
      // Each address of a renamed repository, so every reader sees the move.
      var scopes = accountRepoScopeKey(live?.project?.origin).map { [$0] } ?? []
      for address in live?.project?.addresses ?? [] where !scopes.contains(address) { scopes.append(address) }
      for scopeKey in scopes {
        rows.append(BotRegistryRowWrite(scope: scopeKey, key: "cto.homeMachine", value: legacy))
      }
    }
    return rows
  }
}

// MARK: - The relay (account settings store)

/// The registry's two account calls: read every `all` row (paged), write rows.
struct BotRegistryClient {
  enum ClientError: LocalizedError {
    case signedOut, unsupported, refused(String), transport
    var errorDescription: String? {
      switch self {
      case .signedOut: return "Sign in to \(Brand.name) to see your \(Brand.botsNoun)."
      case .unsupported: return "\(Brand.botsName) aren't on this account's server yet."
      case .refused(let message): return message
      case .transport: return "\(Brand.name) couldn't reach your account. Check the connection and try again."
      }
    }
  }

  var session: URLSession = .adeAccount

  @MainActor
  func readAll() async throws -> [BotRegistryRowInput] {
    guard let base = AccountConfig.attentionRelayBaseURL else { throw ClientError.signedOut }
    var rows: [BotRegistryRowInput] = []
    var cursor: String?
    // The relay pages a long list; 5,000 rows per account at most.
    for _ in 0..<40 {
      var components = URLComponents(url: settingsURL(base), resolvingAgainstBaseURL: false)
      var query = [URLQueryItem(name: "scope", value: BotRegistry.scope)]
      if let cursor { query.append(URLQueryItem(name: "since", value: cursor)) }
      components?.queryItems = query
      guard let url = components?.url else { throw ClientError.transport }
      let data = try await send(url: url, method: "GET", body: nil)
      guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw ClientError.transport }
      for row in (object["settings"] as? [[String: Any]]) ?? [] {
        guard let scope = row["scope"] as? String, let key = row["key"] as? String else { continue }
        rows.append(BotRegistryRowInput(
          scope: scope,
          key: key,
          value: row["value"],
          updatedAt: row["updatedAt"] as? String,
          deleted: (row["deleted"] as? Bool) == true
        ))
      }
      let next = object["cursor"] as? String
      guard (object["truncated"] as? Bool) == true, let next, next != cursor else { break }
      cursor = next
    }
    return rows
  }

  @MainActor
  func write(_ rows: [BotRegistryRowWrite]) async throws {
    guard let base = AccountConfig.attentionRelayBaseURL else { throw ClientError.signedOut }
    let changedAt = BotRegistry.nowISO()
    let body = try JSONSerialization.data(withJSONObject: [
      "deviceId": AccountService.shared.attentionDeviceId,
      "settings": rows.map { ["scope": $0.scope, "key": $0.key, "value": $0.value, "changedAt": changedAt] },
    ])
    _ = try await send(url: settingsURL(base), method: "PUT", body: body)
  }

  private func settingsURL(_ base: URL) -> URL {
    base.appendingPathComponent("attention").appendingPathComponent("account").appendingPathComponent("settings")
  }

  /// One request with the account bearer, retried once with a fresh token after a 401.
  @MainActor
  private func send(url: URL, method: String, body: Data?) async throws -> Data {
    let account = AccountService.shared
    guard account.phase == .signedIn, let pairing = await account.pairingSession() else { throw ClientError.signedOut }
    let urlSession = session
    func request(_ token: String) async throws -> (Data, HTTPURLResponse) {
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.httpBody = body
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
      request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-ADE-Correlation-ID")
      request.timeoutInterval = 15
      request.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (data, response) = try await urlSession.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClientError.transport }
        return (data, http)
      } catch let error as ClientError {
        throw error
      } catch {
        throw ClientError.transport
      }
    }
    var (data, http) = try await request(pairing.token)
    if http.statusCode == 401,
       account.isPairingCommitAuthorized(pairing.authorization),
       let refreshed = try? await account.freshRelaySession(expectedAuthorization: pairing.authorization).token {
      (data, http) = try await request(refreshed)
    }
    guard account.isPairingCommitAuthorized(pairing.authorization) else { throw ClientError.signedOut }
    switch http.statusCode {
    case 200..<300: return data
    case 404: throw ClientError.unsupported
    case 400, 409, 413, 507:
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      let message = ((object?["error"] as? [String: Any])?["message"] as? String) ?? (object?["error"] as? String)
      throw ClientError.refused(message ?? "\(Brand.name) couldn't save that \(Brand.botNoun) change.")
    default: throw ClientError.transport
    }
  }
}

// MARK: - Where a scout lives, as a screen needs it

/// The view of one scout's home from this phone (desktop `resolveBotHome`).
struct BotHomeView: Equatable {
  enum Kind: Equatable { case machine, cloud, none }
  var kind: Kind
  /// The computer's name, or "DAEX Cloud".
  var label: String
  /// The fleet key every call goes to; nil while there is none (no home, or a
  /// cloud scout whose computer is not made yet).
  var fleetKey: String?
  /// Live calls reach the home now.
  var live: Bool
  /// One of the person's own computers that cannot be reached. Never true for a cloud home.
  var offline: Bool
  /// A cloud home whose computer is not connected: read from the account, queue sends.
  var resting: Bool
  /// The home's account machine key, when known.
  var accountMachineKey: String?

  static let none = BotHomeView(kind: .none, label: "No home yet", fleetKey: nil, live: false, offline: false, resting: false, accountMachineKey: nil)
}

extension SyncService {
  /// Where `bot` lives and whether it can be reached now. Reads only this
  /// phone's own connection state: no call.
  func botHomeView(_ bot: BotSummary) -> BotHomeView {
    guard let home = bot.home else { return .none }
    switch home {
    case let .machine(deviceId, name, _, _):
      let fleetKey = HiddenMachineStore.fleetKey(deviceId: deviceId)
      let live = botFleetKeyIsLive(fleetKey)
      let shownName = machineFleet?.machine(for: fleetKey)?.name ?? (fleetKey == focusedMachineKey ? focusedMachineDisplayName : name)
      return BotHomeView(
        kind: .machine,
        label: nonEmptyTrimmed(shownName) ?? name,
        fleetKey: fleetKey,
        live: live,
        offline: !live,
        resting: false,
        accountMachineKey: AccountService.shared.machine(forFleetKey: fleetKey)?.machineKey
      )
    case let .cloud(_, deviceId, machineKey, _, _):
      let accountKey = nonEmptyTrimmed(machineKey)
        ?? deviceId.flatMap { id in AccountService.shared.machine(forFleetKey: HiddenMachineStore.fleetKey(deviceId: id))?.machineKey }
      let fleetKey: String? = {
        if let deviceId = nonEmptyTrimmed(deviceId) { return HiddenMachineStore.fleetKey(deviceId: deviceId) }
        if let accountKey { return cloudFleetKey(accountMachineKey: accountKey) }
        return nil
      }()
      let live = fleetKey.map(botFleetKeyIsLive) ?? false
      return BotHomeView(kind: .cloud, label: Brand.cloudName, fleetKey: fleetKey, live: live, offline: false, resting: !live, accountMachineKey: accountKey)
    }
  }

  private func botFleetKeyIsLive(_ fleetKey: String) -> Bool {
    if fleetKey == focusedMachineKey { return connectionState == .connected }
    return machineFleet?.isLive(fleetKey) == true
  }

  /// One machine's sentence when a scout's own computer can't be reached.
  func botOfflineMessage(_ bot: BotSummary) -> String {
    let view = botHomeView(bot)
    return "\(view.label) is offline. \(bot.name) lives there, so it answers once that computer is back."
  }

  // MARK: bots.call

  /// Sends one `bots.call` to the scout's home and answers what it answered.
  ///
  /// - Its own computer, connected: runtime-scoped sync to that machine (the
  ///   focused one, or another machine's live link). Not connected: "<name>
  ///   is offline", never a call somewhere else.
  /// - DAEX Cloud: a plain-text `chat.send` to a resting computer goes to the
  ///   account's queue (it wakes the computer); anything else wakes it, waits
  ///   for its link, then goes there. A cloud home never reads as offline.
  /// - A new cloud scout with no computer yet: only `chat.startScout`, which
  ///   any live brain takes (it queues the message and starts the computer).
  func botsCall(_ bot: BotSummary, method: String, args: [String: Any] = [:], timeoutNanoseconds: UInt64? = nil) async throws -> Any {
    let payload: [String: Any] = ["botId": bot.id, "method": method, "args": args]
    let view = botHomeView(bot)
    switch view.kind {
    case .none:
      throw BotRegistryRefusal(message: "\(Brand.name) doesn't know which computer \(bot.name) lives on, so it sent nothing. Choose its home in its settings.")
    case .machine:
      guard let fleetKey = view.fleetKey, view.live else { throw BotRegistryRefusal(message: botOfflineMessage(bot)) }
      return try await sendBotsCall(payload, fleetKey: fleetKey, timeoutNanoseconds: timeoutNanoseconds)
    case .cloud:
      if let fleetKey = view.fleetKey, view.live {
        return try await sendBotsCall(payload, fleetKey: fleetKey, timeoutNanoseconds: timeoutNanoseconds)
      }
      if method == "chat.send", let queued = try await queueBotCloudSend(bot, view: view, args: args) {
        return queued
      }
      if let fleetKey = view.fleetKey {
        // Wakes it and waits: a cloud home answers, it is never "offline".
        let connected: Bool
        if fleetKey == focusedMachineKey {
          connected = await wakeFocusedCloudMachineIfAsleep()
        } else {
          connected = await machineFleet?.connect(machineKey: fleetKey, timeout: cloudWakeWait(fleetKey: fleetKey)) ?? false
        }
        if connected || botFleetKeyIsLive(fleetKey) {
          return try await sendBotsCall(payload, fleetKey: fleetKey, timeoutNanoseconds: timeoutNanoseconds)
        }
        throw BotRegistryRefusal(message: "\(bot.name)'s \(Brand.cloudName) computer is starting. Try again in a minute.")
      }
      // No computer yet: the first message starts it through any live brain.
      if method == "chat.startScout", let brainKey = anyLiveBotsBrain() {
        return try await sendBotsCall(payload, fleetKey: brainKey, timeoutNanoseconds: timeoutNanoseconds)
      }
      throw BotRegistryRefusal(message: "\(bot.name)'s \(Brand.cloudName) computer is starting. Its chat opens once it's up.")
    }
  }

  /// Decodes a `bots.call` answer.
  func botsCall<T: Decodable>(_ bot: BotSummary, method: String, args: [String: Any] = [:], as type: T.Type) async throws -> T {
    let raw = try await botsCall(bot, method: method, args: args)
    let data = try JSONSerialization.data(withJSONObject: raw, options: [.fragmentsAllowed])
    return try JSONDecoder().decode(T.self, from: data)
  }

  private func sendBotsCall(_ payload: [String: Any], fleetKey: String, timeoutNanoseconds: UInt64?) async throws -> Any {
    if fleetKey == focusedMachineKey {
      return try await sendCommand(
        action: "bots.call",
        args: payload,
        timeoutNanoseconds: timeoutNanoseconds,
        attemptedLiveFailurePolicy: .preserveForManualRetry,
        queueWhenOffline: false
      )
    }
    return try await sendCommand(
      action: "bots.call",
      args: payload,
      timeoutNanoseconds: timeoutNanoseconds,
      targetProjectId: syncFleetMarkedProjectId(machineKey: fleetKey, projectId: ""),
      attemptedLiveFailurePolicy: .preserveForManualRetry,
      queueWhenOffline: false
    )
  }

  /// Whether any connected brain can take a new cloud scout's first message
  /// (it queues the message and starts the scout's computer).
  var hasLiveBotsBrain: Bool { anyLiveBotsBrain() != nil }

  /// The machine key a scout's chat is filed under on this phone: its home's
  /// live link, or for a resting DAEX Cloud home the key the saved-copy reads
  /// know as a cloud computer (so the transcript comes from the account and a
  /// send goes to the account's queue). Nil while there is no computer.
  func botChatFleetKey(_ view: BotHomeView) -> String? {
    guard let fleetKey = view.fleetKey else {
      return view.accountMachineKey.map { cloudSavedFleetKey(accountMachineKey: $0) }
    }
    if view.kind == .cloud, !view.live, !isCloudFleetKey(fleetKey), let accountKey = view.accountMachineKey {
      return cloudSavedFleetKey(accountMachineKey: accountKey)
    }
    return fleetKey
  }

  /// A live brain that serves `bots.call`: the focused machine first.
  private func anyLiveBotsBrain() -> String? {
    if let focused = focusedMachineKey, connectionState == .connected, supportsRemoteAction("bots.call") { return focused }
    return machineFleet?.liveMachineKeys.first { machineFleet?.connection(for: $0)?.supportsAction("bots.call") == true }
  }

  /// A plain send for a resting cloud scout, through the account's queue.
  /// Nil when the queue can't carry it (attachments, options, no chat yet).
  private func queueBotCloudSend(_ bot: BotSummary, view: BotHomeView, args: [String: Any]) async throws -> Any? {
    guard let accountKey = view.accountMachineKey,
          let chatId = nonEmptyTrimmed(bot.status?.sessionId),
          let text = args["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    let extras = args.filter { $0.key != "text" && $0.key != "sessionId" && $0.key != "clientSendId" && !($0.value is NSNull) }
    guard extras.isEmpty else { return nil }
    let messageId = (args["clientSendId"] as? String) ?? UUID().uuidString
    switch await AccountCloudStore.shared.queueSend(machineKey: accountKey, chatId: chatId, messageId: messageId, text: text, using: self) {
    case .queued:
      return ["queued": true, "messageId": messageId, "wake": ["state": "waking", "launchId": NSNull()]]
    case .refused(let message), .failed(let message):
      throw BotRegistryRefusal(message: message)
    case .routeMissing:
      return nil
    }
  }

  /// Starts a cloud scout's own computer from the phone (`POST /cloud/launches`,
  /// `kind: "bot"`) when no brain is connected to do it. One live computer per
  /// scout: the server answers the scout's live launch for a second start.
  func startBotCloudComputer(_ bot: BotSummary) async throws {
    guard let client = await cloudServerClient() else {
      throw BotRegistryRefusal(message: "Sign in to \(Brand.name) to start \(bot.name)'s \(Brand.cloudName) computer.")
    }
    var botBody: [String: RemoteJSONValue] = ["botId": .string(bot.id), "name": .string(bot.name)]
    if let origin = bot.project?.origin { botBody["projectOrigin"] = .string(origin) }
    _ = try await client.startLaunch(.object([
      "launchId": .string(UUID().uuidString.lowercased()),
      "kind": .string("bot"),
      "bot": .object(botBody),
    ]))
  }

  // MARK: The project's CTO

  /// The open project's CTO scout id (`ctoBotIdFor(ctoBotScopeFor(...))`), or
  /// nil when neither an origin nor this machine's ids are known.
  var activeProjectCtoBotId: String? {
    let deviceId = focusedMachineKey.flatMap { HiddenMachineStore.identity(fromFleetKey: $0) }
    guard let scope = BotRegistry.ctoScope(origin: activeProjectGitOriginUrl, deviceId: deviceId, projectId: activeProjectId) else { return nil }
    return BotRegistry.ctoBotId(scope: scope)
  }
}

// MARK: - Choices for a new scout

/// One "where it lives" choice: one of the person's computers, or DAEX Cloud.
struct BotHomeChoice: Identifiable, Equatable {
  var id: String
  var name: String
  var symbol: String
  var live: Bool
  var isCloud: Bool
  /// The computer's account identity; nil for DAEX Cloud.
  var deviceId: String?
  /// Why it can't be picked now (the server's sentence for DAEX Cloud), or nil.
  var refusal: String?

  func home(now: String = BotRegistry.nowISO()) -> BotHome {
    if isCloud { return .cloud(instanceId: nil, deviceId: nil, machineKey: nil, name: nil, chosenAt: now) }
    return .machine(deviceId: deviceId ?? "", name: name, hostname: nil, chosenAt: now)
  }
}

/// One "project" choice: the repository a scout starts lanes in by default.
struct BotProjectChoice: Identifiable, Equatable {
  var id: String
  var name: String
  var origin: String?
}

extension SyncService {
  /// The computers a scout can live on: this tab's machine, then the fleet's
  /// (connected first), then DAEX Cloud. A machine with no account identity
  /// can't be a home, so it is left out. Reads local state only.
  func botHomeChoices(fleet: MachineFleet) -> [BotHomeChoice] {
    var choices: [BotHomeChoice] = []
    var seen = Set<String>()
    if let focused = focusedMachineKey, !isCloudFleetKey(focused),
       let deviceId = HiddenMachineStore.identity(fromFleetKey: focused)
        ?? nonEmptyTrimmed(activeHostProfile?.hostIdentity ?? activeHostProfile?.lastHostDeviceId) {
      seen.insert(deviceId.lowercased())
      choices.append(BotHomeChoice(
        id: "machine:\(deviceId.lowercased())",
        name: focusedMachineDisplayName,
        symbol: machineSymbol(machineKey: focused, name: focusedMachineDisplayName),
        live: connectionState == .connected,
        isCloud: false,
        deviceId: deviceId
      ))
    }
    let others = fleet.machines.compactMap { machine -> BotHomeChoice? in
      guard !isCloudFleetKey(machine.machineKey),
            let deviceId = HiddenMachineStore.identity(fromFleetKey: machine.machineKey),
            !seen.contains(deviceId.lowercased()) else { return nil }
      return BotHomeChoice(
        id: "machine:\(deviceId.lowercased())",
        name: machine.name,
        symbol: machineSymbol(machineKey: machine.machineKey, name: machine.name),
        live: fleet.isLive(machine.machineKey),
        isCloud: false,
        deviceId: deviceId
      )
    }
    choices += others.filter(\.live) + others.filter { !$0.live }
    let cloud = workNewChatCloudOption()
    choices.append(BotHomeChoice(
      id: "cloud",
      name: Brand.cloudName,
      symbol: "cloud",
      live: true,
      isCloud: true,
      deviceId: nil,
      refusal: cloud.refusal
    ))
    return choices
  }

  /// The projects a scout can default to: the open one first, then the rest
  /// with a known origin. Local state only.
  var botProjectChoices: [BotProjectChoice] {
    var out: [BotProjectChoice] = []
    var seen = Set<String>()
    let ordered = projects.sorted { lhs, rhs in
      if lhs.id == activeProjectId { return true }
      if rhs.id == activeProjectId { return false }
      return lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName) == .orderedAscending
    }
    for project in ordered {
      let origin = nonEmptyTrimmed(rosterProject(for: project)?.repoOriginUrl)
        ?? {
          guard let owner = nonEmptyTrimmed(project.repoOwner), let name = nonEmptyTrimmed(project.repoName) else { return nil }
          return "https://github.com/\(owner)/\(name)"
        }()
      guard let origin, let key = BotRegistry.accountRepoScopeKey(origin), !seen.contains(key) else { continue }
      seen.insert(key)
      out.append(BotProjectChoice(id: key, name: project.displayName, origin: origin))
    }
    return out
  }
}

// MARK: - The store

/// A new cloud scout's first message, held on this phone until its computer is up.
struct HeldFirstMessage: Codable, Equatable {
  var owner: String
  var botId: String
  var text: String
  var heldAt: String
}

/// The account's scouts, read from the relay. Account data: dropped on a
/// sign-out or a change of account (`SyncService.clearCloudServerCache`).
@MainActor
final class BotsStore: ObservableObject {
  static let shared = BotsStore()

  @Published private(set) var registry = BotRegistryParse()
  @Published private(set) var loaded = false
  @Published private(set) var loading = false
  @Published private(set) var lastError: String?
  /// First messages of new cloud scouts whose computer was not up yet. Kept on
  /// disk so an app quit loses none, tagged with the account that wrote them.
  @Published private(set) var heldFirstMessages: [HeldFirstMessage] = BotsStore.readHeld()
  /// First messages a connected brain took for a new cloud scout (that brain
  /// keeps and sends them, not this phone), kept only to show them "on its
  /// way" until the scout's chat exists, so a reopened page never asks again.
  @Published private(set) var sentFirstMessages: [HeldFirstMessage] = BotsStore.readHeld(key: BotsStore.sentKey)

  private var rows: [BotRegistryRowInput] = []
  private var generation = 0
  private var readTask: Task<Void, Never>?
  private let client = BotRegistryClient()

  var bots: [BotSummary] { registry.bots }

  func bot(_ id: String) -> BotSummary? {
    let own = registry.merged[id] ?? id
    return registry.bots.first { $0.id == own }
  }

  /// Short note when a person is about to remove a computer that hosts one or
  /// more scouts. Matches desktop `scoutsLivingOnDeviceWarning`.
  func scoutsLivingOnDeviceWarning(_ deviceId: String?) -> String? {
    guard let id = deviceId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty else {
      return nil
    }
    var count = 0
    for bot in registry.bots {
      if case let .machine(homeDeviceId, _, _, _) = bot.home,
         homeDeviceId.trimmingCharacters(in: .whitespacesAndNewlines) == id {
        count += 1
      }
    }
    if count == 0 { return nil }
    let singular = Brand.botNoun.lowercased()
    let plural = Brand.botsNoun.lowercased()
    return count == 1
      ? "1 \(singular) lives on this computer and will pause until you move it."
      : "\(count) \(plural) live on this computer and will pause until you move them."
  }

  /// Scouts with a badge: what the tab counts.
  var attentionCount: Int { registry.bots.filter { $0.badges.needsYou || $0.badges.unread }.count }
  var needsYouCount: Int { registry.bots.filter { $0.badges.needsYou }.count }

  // MARK: Opening a scout's chat

  private struct Opening {
    let fleetKey: String
    let task: Task<AgentChatSessionSummary, Error>
  }
  private var openings: [String: Opening] = [:]

  /// Opens the scout's chat on its live home. It runs on when its page closes:
  /// a message sent meanwhile waits for it.
  func openChat(_ bot: BotSummary, fleetKey: String, sync: SyncService) async throws -> AgentChatSessionSummary {
    if let running = openings[bot.id], running.fleetKey == fleetKey { return try await running.task.value }
    let task = Task { @MainActor () throws -> AgentChatSessionSummary in
      defer { if openings[bot.id]?.fleetKey == fleetKey { openings[bot.id] = nil } }
      var args: [String: Any] = [:]
      if let modelId = bot.brain?.modelId { args["modelId"] = modelId }
      if let effort = bot.brain?.reasoningEffort { args["reasoningEffort"] = effort }
      var tries = 0
      while true {
        do {
          let raw = try await sync.botsCall(bot, method: "ensureSession", args: args)
          guard let summary = botSessionSummary(from: raw, bot: bot) else {
            throw BotRegistryRefusal(message: "The \(Brand.botNoun)'s chat didn't open.")
          }
          return summary
        } catch {
          tries += 1
          if tries >= 4 { throw error }
          try? await Task.sleep(nanoseconds: 800_000_000)
        }
      }
    }
    openings[bot.id] = Opening(fleetKey: fleetKey, task: task)
    return try await task.value
  }

  /// Waits while the scout's chat is being opened; returns at once otherwise.
  func chatOpening(_ botId: String) async {
    _ = try? await openings[botId]?.task.value
  }

  /// Reads the registry. One read at a time; a read for an older account lands nowhere.
  func reload() async {
    #if DEBUG
    if fixtureMode { return }
    #endif
    if let readTask { await readTask.value; return }
    let started = generation
    let task = Task { @MainActor in
      loading = true
      defer {
        loading = false
        // Cleared before anyone awaiting it resumes, so a read asked for
        // after this one ends always starts a new one.
        if started == generation { readTask = nil }
      }
      do {
        let fresh = try await client.readAll()
        guard started == generation else { return }
        apply(rows: fresh)
        lastError = nil
      } catch {
        guard started == generation else { return }
        lastError = error.localizedDescription
      }
      loaded = true
    }
    readTask = task
    await task.value
  }

  // MARK: Live changes (`bots_event`)

  private var eventReadTask: Task<Void, Never>?

  /// A `bots_event` from any machine the phone is connected to. `status`
  /// (from a scout that machine hosts) updates that one row in place;
  /// `registry` (or a status for a scout this phone does not know yet) reads
  /// the list again, debounced. The reads on appear and foreground stay.
  func handleEvent(_ payload: Any) {
    guard let event = payload as? [String: Any], let kind = event["kind"] as? String else { return }
    #if DEBUG
    if fixtureMode { return }
    #endif
    // Never read yet (the Scouts tab was not opened): its first read covers it.
    guard loaded || readTask != nil else { return }
    if kind == "status",
       let botId = event["botId"] as? String,
       let status = event["status"] as? [String: Any],
       applyStatus(botId: botId, status: status) {
      return
    }
    guard kind == "registry" || kind == "status" else { return }
    scheduleEventRead()
  }

  /// Puts one scout's new status row in place. False when the row can't be
  /// placed (an unknown scout, an unreadable status): the caller reads again.
  private func applyStatus(botId: String, status: [String: Any]) -> Bool {
    guard loaded, BotRegistry.isBotId(botId), let held = bot(botId) else { return false }
    let incomingAt = (status["updatedAt"] as? String).flatMap(BotRegistry.parseISODate)
    // A status older than the one shown (events from two sockets can cross) changes nothing.
    if let heldStatus = held.status, let heldAt = BotRegistry.parseISODate(heldStatus.updatedAt),
       let incomingAt, incomingAt < heldAt {
      return true
    }
    let key = BotRegistry.settingKey(.status, botId)
    let next = rows.filter { $0.key != key } + [BotRegistryRowInput(
      scope: BotRegistry.scope,
      key: key,
      value: status,
      updatedAt: (status["updatedAt"] as? String) ?? BotRegistry.nowISO()
    )]
    let parsed = BotRegistry.parse(next)
    guard parsed.bots.first(where: { $0.id == botId })?.status != nil else { return false }
    rows = next
    registry = parsed
    return true
  }

  /// Several changes in a row become one read.
  private func scheduleEventRead() {
    eventReadTask?.cancel()
    let started = generation
    eventReadTask = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 750_000_000)
      guard let self, !Task.isCancelled, started == self.generation else { return }
      self.eventReadTask = nil
      // A read that started before the change may not hold it: wait for it, then read.
      if let running = self.readTask { await running.value }
      guard started == self.generation else { return }
      await self.reload()
    }
  }

  /// A sign-out or another account: the last account's scouts go, on screen too.
  func reset() {
    generation &+= 1
    readTask?.cancel()
    readTask = nil
    eventReadTask?.cancel()
    eventReadTask = nil
    rows = []
    registry = BotRegistryParse()
    loaded = false
    lastError = nil
    pinError = nil
    heldFirstMessages = []
    Self.writeHeld([])
    sentFirstMessages = []
    Self.writeHeld([], key: Self.sentKey)
  }

  private func apply(rows next: [BotRegistryRowInput]) {
    rows = next.filter { $0.scope == BotRegistry.scope && $0.key.hasPrefix(BotRegistry.keyPrefix) }
      + next.filter { $0.key == "cto.homeMachine" }
    registry = BotRegistry.parse(rows)
  }

  /// One registry write with the desktop's rules, then the rows written are
  /// shown at once (their stamp is now, so they read as the newest).
  func write(_ raw: BotRegistryWrite) async throws {
    let started = generation
    let write = try BotRegistry.validate(raw)
    // A plan that checks the registry reads it fresh first.
    if write.part == .bot || write.part == .deleted || (write.part == .home && write.botId.hasPrefix("cto_")) {
      await reload()
    }
    let planned = try BotRegistry.plan(write, registry: registry)
    // In order: a delete's tombstone lands before its record.
    for row in planned {
      #if DEBUG
      if !fixtureMode { try await client.write([row]) }
      #else
      try await client.write([row])
      #endif
      guard started == generation else { return }
      rows.append(BotRegistryRowInput(scope: row.scope, key: row.key, value: row.value, updatedAt: BotRegistry.nowISO()))
    }
    registry = BotRegistry.parse(rows)
  }

  // MARK: Opening a scout from a link (`daex://bot/<id>`, a scout's push)

  enum OpenTarget: Equatable {
    /// The open project's Scouts tab.
    case projectTab
    /// The Hub's Scouts list (no project open).
    case hub
  }

  struct OpenRequest: Equatable {
    let id = UUID()
    let target: OpenTarget
  }

  /// A link asked for the Scouts list; the surface named by `target` shows it.
  @Published var openRequest: OpenRequest?
  /// The scout that link named, for the Scouts list to open once it shows.
  @Published private(set) var pendingScoutId: String?

  func requestOpen(botId: String?, target: OpenTarget) {
    pendingScoutId = botId.flatMap { BotRegistry.isBotId($0) ? $0 : nil }
    openRequest = OpenRequest(target: target)
  }

  /// The scout a link named, once: nil when it is unknown or deleted (the
  /// list shows, with no error). Reads the registry first when it isn't listed yet.
  func takePendingScout() async -> String? {
    guard let id = pendingScoutId else { return nil }
    pendingScoutId = nil
    if bot(id) == nil { await reload() }
    return bot(id) != nil ? id : nil
  }

  // MARK: Pins (`bots.pins`)

  /// The account's pins, in order (scouts that are gone already dropped).
  var pins: [String] { registry.pins }
  /// The last pin change the account refused, as one line; cleared by the next one that lands.
  @Published private(set) var pinError: String?

  func isPinned(_ id: String) -> Bool { registry.pins.contains(id) }

  /// Pins one item (to the end of the list) or unpins it.
  func setPinned(_ id: String, _ pinned: Bool) async {
    await updatePins { ids in pinned ? ids.filter { $0 != id } + [id] : ids.filter { $0 != id } }
  }

  /// Replaces the account's pins (the whole list; last writer wins). Shown at
  /// once; a refused write puts the old pins back and says why in one line.
  /// Pinned scouts that are gone are dropped on the way; a chat's pin stays
  /// while its machine is away.
  func updatePins(_ update: ([String]) -> [String]) async {
    let started = generation
    let held = registry.pins
    let next = BotRegistry.parsePins(["v": 1, "ids": update(held).filter { !BotRegistry.isBotId($0) || bot($0) != nil }])
    guard next != held else { return }
    let heldRows = rows.filter { $0.key == BotRegistry.pinsKey }
    let row = BotRegistryRowWrite(scope: BotRegistry.scope, key: BotRegistry.pinsKey, value: ["v": 1, "ids": next])
    rows = rows.filter { $0.key != BotRegistry.pinsKey }
      + [BotRegistryRowInput(scope: row.scope, key: row.key, value: row.value, updatedAt: BotRegistry.nowISO())]
    registry = BotRegistry.parse(rows)
    do {
      #if DEBUG
      if !fixtureMode { try await client.write([row]) }
      #else
      try await client.write([row])
      #endif
      guard started == generation else { return }
      pinError = nil
    } catch {
      guard started == generation else { return }
      // Only when nothing newer replaced this list meanwhile.
      if registry.pins == next {
        rows = rows.filter { $0.key != BotRegistry.pinsKey } + heldRows
        registry = BotRegistry.parse(rows)
      }
      let adding = next.count > held.count
      pinError = "Couldn't \(adding ? "pin" : "unpin") that: \(error.localizedDescription)"
    }
  }

  /// Opening a scout marks its replies read (`bots.read.<id>`). Muting never
  /// affects this; nothing is written when nothing is new.
  func markRead(_ bot: BotSummary) async {
    guard let seq = bot.status?.lastReplySeq, seq > bot.readSeq else { return }
    try? await write(BotRegistryWrite(part: .read, botId: bot.id, value: ["seq": seq]))
  }

  /// Holds a new cloud scout's first message until its computer is up.
  func holdFirstMessage(_ text: String, for botId: String) {
    guard let owner = AccountService.shared.identity?.userId else { return }
    var next = heldFirstMessages.filter { $0.botId != botId }
    next.append(HeldFirstMessage(owner: owner, botId: botId, text: text, heldAt: BotRegistry.nowISO()))
    heldFirstMessages = next
    Self.writeHeld(next)
  }

  func hasHeldFirstMessage(for botId: String) -> Bool {
    guard let owner = AccountService.shared.identity?.userId else { return false }
    return heldFirstMessages.contains { $0.botId == botId && $0.owner == owner }
  }

  /// Takes the held message off disk before it is sent, so it is sent once
  /// and never twice: a send that fails is held again only when nothing left
  /// the phone (`holdFirstMessage`); a quit mid-send drops it rather than
  /// risk a second copy.
  func takeFirstMessage(for botId: String) -> String? {
    guard let owner = AccountService.shared.identity?.userId,
          let held = heldFirstMessages.first(where: { $0.botId == botId && $0.owner == owner }) else { return nil }
    let next = heldFirstMessages.filter { $0.botId != botId }
    heldFirstMessages = next
    Self.writeHeld(next)
    return held.text
  }

  /// Notes a first message a connected brain took (display only: nothing here sends it).
  func noteFirstMessageSent(_ text: String, for botId: String) {
    guard let owner = AccountService.shared.identity?.userId else { return }
    let dayAgo = Date().addingTimeInterval(-24 * 60 * 60)
    var next = sentFirstMessages.filter { entry in
      entry.botId != botId && (Self.heldDate(entry.heldAt).map { $0 > dayAgo } ?? false)
    }
    next.append(HeldFirstMessage(owner: owner, botId: botId, text: text, heldAt: BotRegistry.nowISO()))
    sentFirstMessages = next
    Self.writeHeld(next, key: Self.sentKey)
  }

  /// The first message on its way to a new cloud scout: held on this phone,
  /// or taken by a connected brain (until the scout's chat exists, a day at most).
  func firstMessageOnItsWay(for botId: String) -> String? {
    guard let owner = AccountService.shared.identity?.userId else { return nil }
    if let held = heldFirstMessages.first(where: { $0.botId == botId && $0.owner == owner }) { return held.text }
    guard let sent = sentFirstMessages.first(where: { $0.botId == botId && $0.owner == owner }),
          let at = Self.heldDate(sent.heldAt), at > Date().addingTimeInterval(-24 * 60 * 60) else { return nil }
    // Its chat exists (or answered): the chat itself shows the message from here.
    if let bot = bot(botId), nonEmptyTrimmed(bot.status?.sessionId) != nil || (bot.status?.lastReplySeq ?? 0) > 0 { return nil }
    return sent.text
  }

  /// `BotRegistry.nowISO()` writes fractional seconds.
  private static func heldDate(_ text: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
  }

  private static let heldKey = "daex.bots.heldFirstMessages.v1"
  private static let sentKey = "daex.bots.sentFirstMessages.v1"

  private static func readHeld(key: String = heldKey) -> [HeldFirstMessage] {
    guard let data = UserDefaults.standard.data(forKey: key),
          let held = try? JSONDecoder().decode([HeldFirstMessage].self, from: data) else { return [] }
    return held
  }

  private static func writeHeld(_ held: [HeldFirstMessage], key: String = heldKey) {
    #if DEBUG
    // The preview screens never touch this phone's saved state.
    if ADEPreviewScreen.requested != nil { return }
    #endif
    if held.isEmpty {
      UserDefaults.standard.removeObject(forKey: key)
    } else if let data = try? JSONEncoder().encode(held) {
      UserDefaults.standard.set(data, forKey: key)
    }
  }

  #if DEBUG
  /// Fixtures for the preview screens only.
  /// Preview screens only: reads and writes stay on this phone.
  private var fixtureMode = false
  var inFixtureMode: Bool { fixtureMode }
  /// The preview screens' home states by scout id (no machine connects there).
  private(set) var fixtureHomeViews: [String: BotHomeView] = [:]

  func loadFixtureRows(_ fixture: [BotRegistryRowInput], homes: [String: BotHomeView] = [:]) {
    fixtureMode = true
    fixtureHomeViews = homes
    apply(rows: fixture)
    loaded = true
  }
  #endif
}

// MARK: - A scout's chat stream

/// One live link to a machine, as a scout's chat stream needs it. A new
/// socket is a new `generation`: what was subscribed on the old one is gone.
struct BotChatLink: Equatable {
  let machineKey: String
  let generation: UInt64
  let chatStreaming: Bool
  let chatLogV2: Bool
}

extension SyncService {
  /// The live link to `machineKey` (the focused machine's, or another
  /// machine's roster link); nil while it is not live.
  func botChatLink(machineKey: String) -> BotChatLink? {
    if machineKey == focusedMachineKey { return focusedBotChatLink }
    return machineFleet?.connection(for: machineKey)?.botChatLink
  }

  /// Sends one chat envelope on `link`, only while that same socket is up.
  func sendBotChatEnvelope(_ type: String, payload: [String: Any], link: BotChatLink) -> Bool {
    guard botChatLink(machineKey: link.machineKey) == link else { return false }
    if link.machineKey == focusedMachineKey {
      return sendFocusedBotChatEnvelope(type: type, payload: payload)
    }
    return machineFleet?.connection(for: link.machineKey)?.send(type: type, requestId: nil, payload: payload) ?? false
  }
}

/// A scout's chat lives in its home's scouts scope, not in a project. While it
/// is on screen it follows the home's live stream: `chat_subscribe` with
/// `chatScope: "bot"` on the scout's home, resumed from the thread's last
/// sequence after a reconnect. A home whose DAEX does not serve that scope
/// (it answers `unavailable`, never answers, or answers an empty snapshot for
/// a chat that has rows) is read the old way instead: the history once, then
/// `chat.streamEvents` through `bots.call` while the app is in front. One way
/// at a time per chat, so no row arrives twice. Nothing runs for a closed chat.
@MainActor
final class BotChatStreams {
  static let shared = BotChatStreams()

  enum Mode: Equatable {
    /// The home is not live (a resting cloud scout shows its saved copy).
    case waiting
    /// `chat_subscribe` went out on this link; its answer decides.
    case subscribing(BotChatLink)
    /// The home streams the chat on this link.
    case live(BotChatLink)
    /// Read through `bots.call` on this link.
    case polling(BotChatLink)
  }

  private struct Stream {
    let botId: String
    var mode: Mode = .waiting
    /// The wait for the home, the polling loop or the subscribe watchdog.
    var task: Task<Void, Never>?
    var cursor = 0
    var stalled = false
    /// Polling's history read is in; a resumed poll only drains what is new.
    var historyDone = false
    /// Stopped because the app left the front; it starts again when it is back.
    var paused = false
    /// The transport `seq` of the last live row (older hosts' resume point).
    var legacySeq: Int?
    /// The link whose answer showed it does not serve the scouts scope.
    var scopeUnsupportedOn: BotChatLink?
    /// The last subscribe answered an empty snapshot: the home had nothing
    /// to follow yet. Polling subscribes again once it sees a row; an empty
    /// answer then means the home does not serve the scope.
    var resubscribeOnActivity = false
  }

  private var streams: [String: Stream] = [:]
  private weak var sync: SyncService?
  private var activeObserver: NSObjectProtocol?
  private static let subscribeAnswerWaitNanoseconds: UInt64 = 10_000_000_000

  init() {
    // A chat still on screen when the app comes back picks up where it stopped.
    activeObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.resumePaused() }
    }
  }

  func isOpen(_ sessionId: String) -> Bool { streams[sessionId] != nil }
  func isStalled(_ sessionId: String) -> Bool { streams[sessionId]?.stalled == true }
  func mode(_ sessionId: String) -> Mode? { streams[sessionId]?.mode }

  func open(sessionId: String, botId: String, sync: SyncService, requestSnapshot: Bool) {
    self.sync = sync
    guard var stream = streams[sessionId] else {
      streams[sessionId] = Stream(botId: botId)
      advance(sessionId)
      return
    }
    guard requestSnapshot else {
      advance(sessionId)
      return
    }
    // A fresh snapshot (Retry, or the screen asked for one).
    stream.stalled = false
    stream.paused = false
    switch stream.mode {
    case .live(let link), .subscribing(let link):
      streams[sessionId] = stream
      subscribe(sessionId, link: link, requestSnapshot: true)
    case .polling(let link):
      stream.historyDone = false
      streams[sessionId] = stream
      startPolling(sessionId, link: link)
    case .waiting:
      streams[sessionId] = stream
      advance(sessionId)
    }
  }

  func close(sessionId: String) {
    guard let stream = streams.removeValue(forKey: sessionId) else { return }
    stream.task?.cancel()
    switch stream.mode {
    case .live(let link), .subscribing(let link):
      sendUnsubscribe(sessionId, botId: stream.botId, link: link)
    case .polling, .waiting:
      break
    }
  }

  /// A link went live or came back (`restoreChatSubscriptions`): every open
  /// scout chat checks its home again and subscribes on the new socket.
  func linksChanged() {
    for sessionId in streams.keys.sorted() { advance(sessionId) }
  }

  private func bot(_ botId: String) -> BotSummary? { BotsStore.shared.bot(botId) }

  /// The live link to the scout's home, or nil. Reads only this phone's
  /// connection state: reading never wakes a computer.
  private func homeLink(_ botId: String) -> BotChatLink? {
    guard let sync, let bot = bot(botId) else { return nil }
    let view = sync.botHomeView(bot)
    guard view.live, let fleetKey = view.fleetKey else { return nil }
    return sync.botChatLink(machineKey: fleetKey)
  }

  /// Puts the chat in the right mode for its home's current link.
  private func advance(_ sessionId: String) {
    guard var stream = streams[sessionId] else { return }
    guard let link = homeLink(stream.botId) else {
      if case .waiting = stream.mode, stream.task != nil || stream.paused { return }
      stream.task?.cancel()
      stream.mode = .waiting
      stream.task = Task { @MainActor [weak self] in await self?.waitForHome(sessionId) }
      streams[sessionId] = stream
      return
    }
    switch stream.mode {
    case .live(let current) where current == link:
      return
    case .subscribing(let current) where current == link:
      return
    case .polling(let current) where current == link:
      if stream.task != nil || stream.paused { return }
      startPolling(sessionId, link: link)
      return
    default:
      break
    }
    if link.chatStreaming, stream.scopeUnsupportedOn != link {
      subscribe(sessionId, link: link, requestSnapshot: false)
    } else {
      startPolling(sessionId, link: link)
    }
  }

  /// Until the home is live, only this phone's own state is checked (a
  /// resting cloud scout shows its saved copy from the account meanwhile).
  private func waitForHome(_ sessionId: String) async {
    while !Task.isCancelled, streams[sessionId] != nil {
      if pauseIfInBackground(sessionId) { return }
      if let botId = streams[sessionId]?.botId, homeLink(botId) != nil {
        streams[sessionId]?.task = nil
        advance(sessionId)
        return
      }
      try? await Task.sleep(nanoseconds: 3_000_000_000)
    }
  }

  private func resumePaused() {
    for (sessionId, stream) in streams where stream.paused && stream.task == nil {
      streams[sessionId]?.paused = false
      advance(sessionId)
    }
  }

  /// In the background nothing polls: the loop ends and waits for the app to come back.
  private func pauseIfInBackground(_ sessionId: String) -> Bool {
    guard UIApplication.shared.applicationState != .active else { return false }
    streams[sessionId]?.task = nil
    streams[sessionId]?.paused = true
    return true
  }

  // MARK: The live stream

  private func subscribe(_ sessionId: String, link: BotChatLink, requestSnapshot: Bool) {
    guard var stream = streams[sessionId], let sync else { return }
    stream.task?.cancel()
    stream.task = nil
    var payload: [String: Any] = [
      "chatScope": "bot",
      "botId": stream.botId,
      "sessionId": sessionId,
      "maxBytes": syncChatSubscriptionMaxBytes,
    ]
    let resumePoint = sync.chatThreadKey(for: sessionId).flatMap { sync.chatThreadRegistry.resumePoint(for: $0) }
    for (field, value) in chatThreadSubscribeResumeFields(
      hostSupportsChatLogV2: link.chatLogV2,
      includeResume: !requestSnapshot,
      resumePoint: resumePoint,
      legacySinceSeq: stream.legacySeq
    ) {
      payload[field] = value
    }
    guard sync.sendBotChatEnvelope("chat_subscribe", payload: payload, link: link) else {
      // The socket just went: the next link (or the wait) takes it from here.
      stream.mode = .waiting
      stream.task = Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        await self?.waitForHome(sessionId)
      }
      streams[sessionId] = stream
      return
    }
    stream.mode = .subscribing(link)
    // No answer at all: the home does not serve the scope.
    stream.task = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: Self.subscribeAnswerWaitNanoseconds)
      guard let self, !Task.isCancelled, self.streams[sessionId]?.mode == .subscribing(link) else { return }
      self.streams[sessionId]?.task = nil
      self.markScopeUnsupported(sessionId, link: link)
    }
    streams[sessionId] = stream
  }

  private func sendUnsubscribe(_ sessionId: String, botId: String, link: BotChatLink) {
    _ = sync?.sendBotChatEnvelope("chat_unsubscribe", payload: [
      "chatScope": "bot",
      "botId": botId,
      "sessionId": sessionId,
    ], link: link)
  }

  private func markScopeUnsupported(_ sessionId: String, link: BotChatLink) {
    guard var stream = streams[sessionId] else { return }
    stream.scopeUnsupportedOn = link
    stream.resubscribeOnActivity = false
    streams[sessionId] = stream
    startPolling(sessionId, link: link)
  }

  /// True when this frame is for an open scout chat on `machineKey`; the
  /// connection then hands it to `receive` and nothing else applies it.
  func claims(_ payload: Any, machineKey: String?) -> Bool {
    guard let machineKey,
          let sessionId = (payload as? [String: Any])?["sessionId"] as? String,
          let stream = streams[sessionId] else { return false }
    switch stream.mode {
    case .live(let link), .subscribing(let link), .polling(let link):
      return link.machineKey == machineKey
    case .waiting:
      return sync?.botChatId(for: sessionId) != nil
    }
  }

  /// A `chat_subscribe` answer or a `chat_event` for a claimed scout chat,
  /// from the socket of `generation` on `machineKey`.
  func receive(type: String, payload: Any, machineKey: String, generation: UInt64) async {
    guard let dict = payload as? [String: Any], let sessionId = dict["sessionId"] as? String,
          let stream = streams[sessionId] else { return }
    switch (type, stream.mode) {
    case ("chat_subscribe", .subscribing(let link)) where link.machineKey == machineKey && link.generation == generation:
      await receiveSnapshot(dict, sessionId: sessionId, link: link)
    case ("chat_event", .live(let link)) where link.machineKey == machineKey && link.generation == generation:
      await receiveEvent(dict, sessionId: sessionId, link: link)
    default:
      // An answer to a subscribe this chat no longer waits on, a row while it
      // polls, or a row from an old socket: never applied twice.
      break
    }
  }

  private func receiveSnapshot(_ dict: [String: Any], sessionId: String, link: BotChatLink) async {
    guard let sync else { return }
    if dict["unavailable"] is [String: Any] {
      markScopeUnsupported(sessionId, link: link)
      return
    }
    let decoded = await Task.detached(priority: .userInitiated) {
      chatThreadDecodeSnapshot(dict, hostSupportsChatLogV2: link.chatLogV2)
    }.value
    guard var stream = streams[sessionId], stream.mode == .subscribing(link) else { return }
    stream.task?.cancel()
    stream.task = nil
    guard let decoded else {
      streams[sessionId] = stream
      markScopeUnsupported(sessionId, link: link)
      return
    }
    if decoded.events.isEmpty && decoded.pinnedEvents.isEmpty {
      // The home keeps no live subscription for an empty answer: there was
      // nothing to follow there (yet), or it did not serve the scope. Never
      // applied: an empty snapshot would blank a chat that has rows.
      if stream.resubscribeOnActivity {
        streams[sessionId] = stream
        markScopeUnsupported(sessionId, link: link)
        return
      }
      stream.resubscribeOnActivity = true
      streams[sessionId] = stream
      startPolling(sessionId, link: link)
      return
    }
    stream.mode = .live(link)
    stream.stalled = false
    stream.resubscribeOnActivity = false
    if !decoded.resumed || decoded.resumeKind == "sequence" { stream.legacySeq = nil }
    streams[sessionId] = stream
    if let key = sync.chatThreadKey(for: sessionId) {
      sync.chatThreadRegistry.routeSnapshot(decoded, key: key)
    }
  }

  private func receiveEvent(_ dict: [String: Any], sessionId: String, link: BotChatLink) async {
    guard let sync else { return }
    let seq = (dict["seq"] as? NSNumber)?.intValue
    if let seq, let last = streams[sessionId]?.legacySeq, seq <= last { return }
    let decoded = await Task.detached(priority: .userInitiated) {
      chatThreadDecodeLiveEvent(dict)
    }.value
    guard let decoded, streams[sessionId]?.mode == .live(link),
          let key = sync.chatThreadKey(for: sessionId) else { return }
    if let seq { streams[sessionId]?.legacySeq = seq }
    sync.chatThreadRegistry.routeLive(decoded, key: key)
    sync.applyChatSessionMetaModeUpdateIfNeeded(envelope: decoded.envelope, rawPayload: dict)
  }

  // MARK: The fallback: `bots.call`

  private func startPolling(_ sessionId: String, link: BotChatLink) {
    guard var stream = streams[sessionId] else { return }
    stream.task?.cancel()
    stream.mode = .polling(link)
    stream.paused = false
    stream.task = Task { @MainActor [weak self] in await self?.poll(sessionId, link: link) }
    streams[sessionId] = stream
  }

  private func poll(_ sessionId: String, link: BotChatLink) async {
    guard let sync, let botId = streams[sessionId]?.botId else { return }
    // Still the chat's way on this link: a newer socket or mode takes over.
    func current() -> BotSummary? {
      guard !Task.isCancelled, streams[sessionId]?.mode == .polling(link) else { return nil }
      return bot(botId)
    }
    if pauseIfInBackground(sessionId) { return }
    // The history first, as a snapshot of the thread.
    if streams[sessionId]?.historyDone != true {
      guard let bot = current() else { return }
      do {
        let raw = try await sync.botsCall(bot, method: "chat.getEventHistory", args: ["maxBytes": syncChatSubscriptionMaxBytes])
        var dict = (raw as? [String: Any]) ?? [:]
        if dict["sessionId"] == nil { dict["sessionId"] = sessionId }
        if dict["events"] == nil, let events = raw as? [Any] { dict["events"] = events }
        let decoded = await Task.detached(priority: .userInitiated) {
          chatThreadDecodeSnapshot(dict, hostSupportsChatLogV2: false)
        }.value
        guard current() != nil else { return }
        if let decoded, let key = sync.chatThreadKey(for: sessionId) {
          sync.chatThreadRegistry.routeSnapshot(decoded, key: key)
        }
      } catch {
        guard current() != nil else { return }
        streams[sessionId]?.stalled = true
        streams[sessionId]?.task = nil
        if let key = sync.chatThreadKey(for: sessionId) {
          sync.chatThreadRegistry.markSnapshotStalled(key, message: error.localizedDescription)
        }
        return
      }
      streams[sessionId]?.historyDone = true
      streams[sessionId]?.stalled = false
    }
    // Then what happens next, while the chat is open and the app is in front.
    var idleRounds = 0
    while current() != nil {
      if pauseIfInBackground(sessionId) { return }
      if homeLink(botId) != link {
        // The home's socket changed or went: subscribe again there, or wait.
        streams[sessionId]?.task = nil
        advance(sessionId)
        return
      }
      guard let bot = current() else { return }
      let cursor = streams[sessionId]?.cursor ?? 0
      if let raw = try? await sync.botsCall(bot, method: "chat.streamEvents", args: ["cursor": cursor, "limit": 200]) as? [String: Any] {
        guard current() != nil else { return }
        let events = (raw["events"] as? [[String: Any]]) ?? []
        if let next = (raw["nextCursor"] as? NSNumber)?.intValue { streams[sessionId]?.cursor = next }
        for event in events {
          guard let payload = event["payload"] as? [String: Any],
                let live = await Task.detached(priority: .userInitiated, operation: { chatThreadDecodeLiveEvent(payload) }).value,
                current() != nil,
                let key = sync.chatThreadKey(for: sessionId) else { continue }
          sync.chatThreadRegistry.routeLive(live, key: key)
        }
        // The home had nothing to follow when it was asked; it has now. The
        // snapshot it answers replaces what polling showed, so no row doubles.
        if !events.isEmpty, streams[sessionId]?.resubscribeOnActivity == true,
           link.chatStreaming, streams[sessionId]?.scopeUnsupportedOn != link {
          streams[sessionId]?.task = nil
          subscribe(sessionId, link: link, requestSnapshot: false)
          return
        }
        idleRounds = events.isEmpty ? idleRounds + 1 : 0
        if (raw["hasMore"] as? Bool) == true { continue }
      }
      // Quick while things happen, slower once the chat is quiet.
      let wait: UInt64 = idleRounds < 5 ? 1_500_000_000 : 4_000_000_000
      try? await Task.sleep(nanoseconds: wait)
    }
  }

  /// One older page of a scout's chat.
  func fetchOlderPage(sessionId: String, request: ChatThreadOlderRequest, sync: SyncService) async throws -> ChatThreadOlderPageInput {
    guard let botId = streams[sessionId]?.botId ?? sync.botChatId(for: sessionId), let bot = bot(botId) else {
      throw NSError(domain: "ADE", code: 27, userInfo: [NSLocalizedDescriptionKey: "Open the chat to load earlier messages."])
    }
    var args: [String: Any] = ["maxBytes": syncChatHistoryTailPageMaxBytes]
    switch request {
    case .beforeSequence(let sequence): args["beforeSequence"] = sequence
    case .beforeOffset(let offset): args["beforeOffset"] = max(0, offset)
    }
    let raw = try await sync.botsCall(bot, method: "chat.getEventHistoryPage", args: args)
    let decoded = await Task.detached(priority: .userInitiated) {
      chatThreadDecodeOlderPage(raw, requestedSessionId: sessionId)
    }.value
    guard let decoded else {
      throw NSError(domain: "ADE", code: 28, userInfo: [NSLocalizedDescriptionKey: "Could not read earlier chat messages."])
    }
    return decoded
  }
}

/// `bots.call:<botId>:<method>`: the action name a scout's chat uses inside
/// the chat pipeline (`SyncService.chatActionName`), rewritten into one
/// `bots.call` at `sendCommand`.
let botsCallPseudoActionPrefix = "bots.call:"

/// The real action behind a scout chat's pseudo action, for capability checks.
func botsCallBaseAction(_ action: String) -> String {
  action.hasPrefix(botsCallPseudoActionPrefix) ? "bots.call" : action
}

/// `bots.call:<botId>:<method>` → (botId, method), else nil.
func botsCallParsePseudoAction(_ action: String) -> (botId: String, method: String)? {
  guard action.hasPrefix(botsCallPseudoActionPrefix) else { return nil }
  let rest = action.dropFirst(botsCallPseudoActionPrefix.count)
  guard let colon = rest.firstIndex(of: ":") else { return nil }
  let botId = String(rest[..<colon])
  let method = String(rest[rest.index(after: colon)...])
  guard BotRegistry.isBotId(botId), !method.isEmpty else { return nil }
  return (botId, method)
}

/// A chat action name as a scout's chat method (`chat.getTranscript` stays,
/// the history reads use the brain's shorter names).
func botsChatMethod(for projectAction: String) -> String {
  switch projectAction {
  case "chat.getChatEventHistory": return "chat.getEventHistory"
  case "chat.getChatEventHistoryPage": return "chat.getEventHistoryPage"
  default: return projectAction
  }
}

// MARK: - A scout's screen

/// A scout's own screen, as `bots.call` `computerView` names it (desktop
/// `BotComputerScreen`). What is open, never a live picture.
struct BotComputerScreen: Decodable, Equatable {
  struct Window: Decodable, Equatable, Identifiable {
    var id: Int
    var title: String?
    var appName: String
    var minimized: Bool

    private enum CodingKeys: String, CodingKey { case id, title, appName, minimized }

    init(id: Int, title: String?, appName: String, minimized: Bool) {
      self.id = id
      self.title = title
      self.appName = appName
      self.minimized = minimized
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      id = try c.decode(Int.self, forKey: .id)
      title = try? c.decodeIfPresent(String.self, forKey: .title)
      appName = (try? c.decode(String.self, forKey: .appName)) ?? "Window"
      minimized = (try? c.decode(Bool.self, forKey: .minimized)) ?? false
    }

    /// What a row says: the window's title, else its app.
    var shownTitle: String { nonEmptyTrimmed(title) ?? appName }
  }

  /// The `laneId` every stream action of this screen takes.
  var ownerId: String
  /// `bot`: the scout's own screen. `lane`: a project CTO's lane screen.
  var ownerKind: String
  var projectId: String
  /// "Linux Desktop", "Mac Desktop" or "Windows Desktop".
  var product: String
  var width: Int
  var height: Int
  var windows: [Window]
  /// Someone is watching it now.
  var streaming: Bool
  var recording: Bool

  private enum CodingKeys: String, CodingKey { case ownerId, ownerKind, projectId, product, width, height, windows, streaming, recording }

  init(ownerId: String, ownerKind: String, projectId: String, product: String, width: Int, height: Int, windows: [Window], streaming: Bool, recording: Bool) {
    self.ownerId = ownerId
    self.ownerKind = ownerKind
    self.projectId = projectId
    self.product = product
    self.width = width
    self.height = height
    self.windows = windows
    self.streaming = streaming
    self.recording = recording
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    ownerId = try c.decode(String.self, forKey: .ownerId)
    ownerKind = (try? c.decode(String.self, forKey: .ownerKind)) ?? "bot"
    projectId = (try? c.decode(String.self, forKey: .projectId)) ?? ""
    product = (try? c.decode(String.self, forKey: .product)) ?? "Desktop"
    width = (try? c.decode(Int.self, forKey: .width)) ?? 0
    height = (try? c.decode(Int.self, forKey: .height)) ?? 0
    windows = (try? c.decode([Window].self, forKey: .windows)) ?? []
    streaming = (try? c.decode(Bool.self, forKey: .streaming)) ?? false
    recording = (try? c.decode(Bool.self, forKey: .recording)) ?? false
  }
}

extension SyncService {
  /// The machine a scout's screen is watched from: its home's live link.
  /// Nil while the home is not live (a resting cloud scout is never woken
  /// to watch it).
  func botScreenMachineKey(_ bot: BotSummary) -> String? {
    let view = botHomeView(bot)
    guard view.live, let fleetKey = view.fleetKey else { return nil }
    return fleetKey
  }

  /// Whether the home serves `bots.screen*` (an older home does not; the
  /// Computer screen then lists the windows without Watch).
  func supportsBotScreen(machineKey: String) -> Bool {
    if machineKey == focusedMachineKey {
      return connectionState == .connected && supportsRemoteAction("bots.screenSubscribe")
    }
    guard let connection = machineFleet?.connection(for: machineKey), connection.isLive else { return false }
    return connection.supportsAction("bots.screenSubscribe")
  }

  /// Starts streaming the scout's screen to this socket. Never starts a
  /// screen: a home with none open answers a sentence.
  func botScreenSubscribe(botId: String, machineKey: String, subscriptionId: String, viewerLabel: String?) async throws -> MacDesktopStreamSubscribeResult {
    guard supportsBotScreen(machineKey: machineKey) else {
      throw BotRegistryRefusal(message: "Watching a \(Brand.botNoun)'s screen needs a newer \(Brand.name) on its computer.")
    }
    var args: [String: Any] = ["botId": botId, "subscriptionId": subscriptionId]
    if let viewerLabel = nonEmptyTrimmed(viewerLabel) { args["viewerLabel"] = viewerLabel }
    return try decode(try await sendBotScreenCommand("bots.screenSubscribe", args: args, machineKey: machineKey), as: MacDesktopStreamSubscribeResult.self)
  }

  /// Ends this viewer's stream. Best effort: a closed socket already ended it.
  func botScreenUnsubscribe(machineKey: String, subscriptionId: String) async {
    guard supportsBotScreen(machineKey: machineKey) else { return }
    _ = try? await sendBotScreenCommand("bots.screenUnsubscribe", args: ["subscriptionId": subscriptionId], machineKey: machineKey)
  }

  /// Stops the scout's screen on its home (windows close).
  func botScreenStop(botId: String, machineKey: String) async throws {
    guard supportsBotScreen(machineKey: machineKey) else {
      throw BotRegistryRefusal(message: "Stopping a \(Brand.botNoun)'s screen needs a newer \(Brand.name) on its computer.")
    }
    _ = try await sendBotScreenCommand("bots.screenStop", args: ["botId": botId], machineKey: machineKey)
  }

  /// Runtime-scoped (no project) on the home's own socket.
  // MARK: Make this a scout (`bots.adoptChat`)

  /// Whether the plain chat's machine (`machineKey`, nil for the focused one)
  /// can make it a scout now: connected, and new enough to have the command.
  func supportsBotAdopt(machineKey: String?) -> Bool {
    guard let key = machineKey ?? focusedMachineKey else { return false }
    if key == focusedMachineKey {
      return connectionState == .connected && supportsRemoteAction("bots.adoptChat")
    }
    guard let connection = machineFleet?.connection(for: key), connection.isLive else { return false }
    return connection.supportsAction("bots.adoptChat")
  }

  /// Whether the chat's machine is connected at all (a connected one without
  /// the command needs an update).
  func botAdoptMachineLive(machineKey: String?) -> Bool {
    guard let key = machineKey ?? focusedMachineKey else { return false }
    if key == focusedMachineKey { return connectionState == .connected }
    return machineFleet?.connection(for: key)?.isLive == true
  }

  /// Makes a plain chat a scout on the chat's own machine (runtime scope, no
  /// project): its history comes along to the scout's new chat, and the plain
  /// chat goes to Recently deleted. Throws the machine's refusal as it is
  /// (a turn running, a project chat, a cloud computer, the account full, a
  /// model a scout can't run on, an older build).
  func botAdoptChat(sessionId: String, name: String, look: BotLook, machineKey: String?) async throws -> (botId: String, sessionId: String) {
    guard let key = machineKey ?? focusedMachineKey else {
      throw BotRegistryRefusal(message: "That chat's computer isn't connected.")
    }
    let raw = try await sendBotScreenCommand(
      "bots.adoptChat",
      args: ["sessionId": sessionId, "name": name, "look": look.record],
      machineKey: key
    )
    guard let object = raw as? [String: Any],
          let botId = object["botId"] as? String, BotRegistry.isBotId(botId) else {
      throw BotRegistryRefusal(message: "That computer answered without the new \(Brand.botNoun).")
    }
    return (botId, (object["sessionId"] as? String) ?? "")
  }

  private func sendBotScreenCommand(_ action: String, args: [String: Any], machineKey: String) async throws -> Any {
    if machineKey == focusedMachineKey {
      return try await sendCommand(
        action: action,
        args: args,
        disconnectOnTimeout: false,
        attemptedLiveFailurePolicy: .preserveForManualRetry,
        queueWhenOffline: false
      )
    }
    return try await sendCommand(
      action: action,
      args: args,
      disconnectOnTimeout: false,
      targetProjectId: syncFleetMarkedProjectId(machineKey: machineKey, projectId: ""),
      attemptedLiveFailurePolicy: .preserveForManualRetry,
      queueWhenOffline: false
    )
  }
}

/// What a resting DAEX Cloud scout last had open, from the account's copy
/// (`GET /cloud/bots/:botId/copy`): a record of its last save, never live.
struct BotCopyToolUse: Decodable {
  struct Copy: Decodable {
    var toolUse: [SessionToolUse]?
    var savedAt: String?
    var ownerName: String?
    var tail: String?
  }
  var available: Bool
  var copy: Copy?
}

struct BotCopyTailTurn: Identifiable, Equatable {
  let id: Int
  let isUser: Bool
  let text: String
}

/// Parses the account copy's `tail` (`User: …` / `Assistant: …` lines, matching
/// the shared TypeScript `ctoTailParser`) so a scout moved onto DAEX Cloud
/// shows its carried conversation on iPhone even before its new cloud computer boots.
func parseBotCopyTailTurns(_ tail: String?) -> [BotCopyTailTurn] {
  guard let raw = tail?.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines),
        !raw.isEmpty
  else { return [] }
  var turns: [BotCopyTailTurn] = []
  var currentIsUser: Bool?
  var currentLines: [String] = []

  func flush() {
    guard let isUser = currentIsUser else { return }
    let text = currentLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.isEmpty {
      turns.append(BotCopyTailTurn(id: turns.count, isUser: isUser, text: text))
    }
    currentIsUser = nil
    currentLines = []
  }

  for rawLine in raw.components(separatedBy: "\n") {
    let trimmedLine = rawLine.trimmingCharacters(in: .whitespaces)
    if trimmedLine.hasPrefix("Earlier, on "), trimmedLine.hasSuffix(":") {
      continue
    }
    if rawLine.hasPrefix("User:") {
      flush()
      currentIsUser = true
      let rest = String(rawLine.dropFirst(5))
      currentLines = [rest.hasPrefix(" ") ? String(rest.dropFirst()) : rest]
      continue
    }
    if rawLine.hasPrefix("Assistant:") {
      flush()
      currentIsUser = false
      let rest = String(rawLine.dropFirst(10))
      currentLines = [rest.hasPrefix(" ") ? String(rest.dropFirst()) : rest]
      continue
    }
    if currentIsUser != nil {
      currentLines.append(rawLine)
    }
  }
  flush()
  return turns
}

extension CloudServerClient {
  /// The scout's account copy's tool list; reads with no wake. A project
  /// CTO's copy is its project's (`origin`).
  func botCopyToolUse(botId: String, origin: String?) async throws -> BotCopyToolUse {
    var query: [URLQueryItem] = []
    if let origin = nonEmptyTrimmed(origin) { query.append(URLQueryItem(name: "origin", value: origin)) }
    return try decode(BotCopyToolUse.self, from: try await send("GET", "cloud/bots/\(segment(botId))/copy", query: query))
  }
}

// MARK: - Which models a scout runs on

/// Whether a scout can run on `provider`: the CTO's providers (one that takes
/// a new message mid-turn), wherever it runs (desktop `botMayRunOnProvider`).
/// OpenCode included: checked live in the bots scope on 2026-12-03.
func botProviderAllowed(_ provider: String) -> Bool {
  providerSupportsLiveRedirect(providerFamilyKey(provider))
}

/// Why a scout can't run on this model, as one plain sentence, or nil when it
/// can (desktop `botBrainRefusal`). An id this build can't place is nil: the
/// home checks it against its own list.
func botBrainRefusal(modelId: String?) -> String? {
  guard let id = nonEmptyTrimmed(modelId) else { return nil }
  let provider = providerFamilyKey(workComposerRuntimeProvider(forModelId: id, currentProvider: ""))
  if botProviderAllowed(provider) { return nil }
  return "A \(Brand.botNoun) runs only on \(botProviderListText(ctoLiveRedirectProviders)) models, which take a new message mid-turn."
}

/// What a screen shows for a scout whose stored model its home won't run, or
/// nil when it is fine: it keeps working on its home's default model until
/// the person picks another.
func botBrainNotice(_ brain: BotBrain?) -> String? {
  botBrainRefusal(modelId: brain?.modelId)
    .map { "\($0) It uses its home's default model until you pick another." }
}

/// "Claude, Codex, Cursor, OpenCode, Copilot or Antigravity" (desktop `fallbackProviderListText`).
func botProviderListText(_ providers: [String]) -> String {
  let labels = providers.map { provider -> String in
    switch provider {
    case "copilot": return "Copilot"
    case "cursor": return "Cursor"
    default: return providerLabel(provider)
    }
  }
  guard labels.count > 1, let last = labels.last else { return labels.first ?? "" }
  return "\(labels.dropLast().joined(separator: ", ")) or \(last)"
}

extension SyncService {
  /// A plain chat's pin id (`chat:<machineKey>:<sessionId>`), named by its
  /// machine's account directory key, the same on every client; nil while
  /// that key isn't known (such a chat can't be pinned or show a pin).
  func chatPinId(fleetKey: String?, sessionId: String) -> String? {
    guard let fleetKey = fleetKey ?? focusedMachineKey else { return nil }
    let accountKey = fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix)
      ? String(fleetKey.dropFirst(ADECloudMachine.savedFleetKeyPrefix.count))
      : AccountService.shared.accountMachineKey(forFleetKey: fleetKey)
    return BotRegistry.chatPinId(machineKey: accountKey, sessionId: sessionId)
  }
}
