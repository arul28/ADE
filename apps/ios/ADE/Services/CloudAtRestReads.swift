import Foundation
import os

private let cloudAtRestLog = Logger(subsystem: "com.ade.ios", category: "cloud-at-rest")

// What the account server keeps for ADE Cloud lanes while no computer is
// awake (contract.ts, "ADE without a computer"): one project's overview, the
// Git summary of each lane, the copies of its CLI and shell sessions, the
// CTO's account copy, the agent limits, and the Linear reads. The
// phone reads them with its own account sign-in. A read never wakes a
// computer.
//
// Every route here is new. A 404 from an older server means "use today's
// path": the caller keeps what it showed before, never an empty state.
// Every decode is lenient, so a field a newer server adds or changes drops
// alone.

// MARK: - Shapes

/// One changed file in a lane's Git summary.
struct CloudGitChangedFile: Decodable, Equatable, Hashable {
  let path: String
  /// Git's own letter or word (`M`, `A`, `D`, `R`, `??`, `modified`, …).
  let status: String
  let added: Int
  let removed: Int

  private enum CodingKeys: String, CodingKey { case path, status, added, removed }

  init(path: String, status: String, added: Int, removed: Int) {
    self.path = path
    self.status = status
    self.added = added
    self.removed = removed
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    path = try c.decode(String.self, forKey: .path)
    status = c.lenient(String.self, forKey: .status) ?? "M"
    added = c.lenient(Int.self, forKey: .added) ?? 0
    removed = c.lenient(Int.self, forKey: .removed) ?? 0
  }

  /// The kind of change as a person reads it.
  var kind: Kind {
    let value = status.trimmingCharacters(in: .whitespaces).lowercased()
    if value.hasPrefix("a") || value == "??" || value == "untracked" || value == "added" { return .added }
    if value.hasPrefix("d") || value == "deleted" { return .deleted }
    if value.hasPrefix("r") || value == "renamed" { return .renamed }
    return .modified
  }

  enum Kind { case added, modified, deleted, renamed }
}

/// What a lane's computer read of its Git state before it went to sleep
/// (`GET /cloud/git/:m/:lane`). The overview carries the counts only.
struct CloudGitSummary: Decodable, Equatable {
  let machineKey: String
  let laneId: String
  let branch: String?
  let upstream: String?
  let ahead: Int
  let behind: Int
  let headSha: String?
  let dirty: Bool
  @ADELossyArray var changed: [CloudGitChangedFile]
  let truncated: Bool
  /// When the computer read it (ms).
  let checkedAt: Double

  private enum CodingKeys: String, CodingKey {
    case machineKey, laneId, branch, upstream, ahead, behind, headSha, dirty, changed, truncated, checkedAt
  }

  init(
    machineKey: String, laneId: String, branch: String?, upstream: String?, ahead: Int, behind: Int,
    headSha: String?, dirty: Bool, changed: [CloudGitChangedFile], truncated: Bool, checkedAt: Double
  ) {
    self.machineKey = machineKey
    self.laneId = laneId
    self.branch = branch
    self.upstream = upstream
    self.ahead = ahead
    self.behind = behind
    self.headSha = headSha
    self.dirty = dirty
    self._changed = ADELossyArray(wrappedValue: changed)
    self.truncated = truncated
    self.checkedAt = checkedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    machineKey = try c.decode(String.self, forKey: .machineKey)
    laneId = try c.decode(String.self, forKey: .laneId)
    branch = c.lenient(String.self, forKey: .branch)
    upstream = c.lenient(String.self, forKey: .upstream)
    ahead = c.lenient(Int.self, forKey: .ahead) ?? 0
    behind = c.lenient(Int.self, forKey: .behind) ?? 0
    headSha = c.lenient(String.self, forKey: .headSha)
    dirty = c.lenient(Bool.self, forKey: .dirty) ?? false
    _changed = c.lenient(ADELossyArray<CloudGitChangedFile>.self, forKey: .changed) ?? ADELossyArray(wrappedValue: [])
    truncated = c.lenient(Bool.self, forKey: .truncated) ?? false
    checkedAt = c.lenient(Double.self, forKey: .checkedAt) ?? 0
  }

  var addedLines: Int { changed.reduce(0) { $0 + $1.added } }
  var removedLines: Int { changed.reduce(0) { $0 + $1.removed } }
  /// The branch holds work GitHub does not have yet.
  var hasUnpushedWork: Bool { dirty || ahead > 0 || !changed.isEmpty }
}

/// The overview's form of a Git summary: counts, no file list.
struct CloudGitSummaryCounts: Decodable, Equatable {
  let machineKey: String
  let laneId: String
  let branch: String?
  let ahead: Int
  let behind: Int
  let dirty: Bool
  let changedCount: Int
  let added: Int
  let removed: Int
  let checkedAt: Double

  private enum CodingKeys: String, CodingKey {
    case machineKey, laneId, branch, ahead, behind, dirty, changedCount, added, removed, checkedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    machineKey = try c.decode(String.self, forKey: .machineKey)
    laneId = try c.decode(String.self, forKey: .laneId)
    branch = c.lenient(String.self, forKey: .branch)
    ahead = c.lenient(Int.self, forKey: .ahead) ?? 0
    behind = c.lenient(Int.self, forKey: .behind) ?? 0
    dirty = c.lenient(Bool.self, forKey: .dirty) ?? false
    changedCount = c.lenient(Int.self, forKey: .changedCount) ?? 0
    added = c.lenient(Int.self, forKey: .added) ?? 0
    removed = c.lenient(Int.self, forKey: .removed) ?? 0
    checkedAt = c.lenient(Double.self, forKey: .checkedAt) ?? 0
  }
}

/// A cloud computer's state from the server's own rows (`CloudComputerTruth`).
struct CloudComputerTruth: Decodable, Equatable {
  let instanceId: String
  let machineKey: String?
  let laneId: String?
  /// `awake`, `waking`, `asleep`, `stopped`, `updating` or `deleting`.
  let state: String
  let idleSaving: Bool

  private enum CodingKeys: String, CodingKey { case instanceId, machineKey, laneId, state, idleSaving }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    instanceId = try c.decode(String.self, forKey: .instanceId)
    machineKey = c.lenient(String.self, forKey: .machineKey)
    laneId = c.lenient(String.self, forKey: .laneId)
    state = c.lenient(String.self, forKey: .state) ?? "asleep"
    idleSaving = c.lenient(Bool.self, forKey: .idleSaving) ?? false
  }
}

/// One cloud lane in the overview: on a computer, or without one.
struct CloudLaneOverview: Decodable, Equatable {
  let laneId: String
  let laneName: String?
  /// The lane's color (`#rrggbb`) from its saved chats or copies; nil when none says (or an older server).
  let laneColor: String?
  let branch: String?
  /// The machine key its saved chats are under (the computer's, or the former computer's).
  let machineKey: String?
  let computer: CloudComputerTruth?
  /// Set when the lane has no computer now (`reason`: why it was freed).
  let withoutComputerReason: String?
  let prState: String?

  private enum CodingKeys: String, CodingKey { case laneId, laneName, laneColor, branch, machineKey, computer, withoutComputer, prState }
  private struct Without: Decodable { let reason: String? }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    laneId = try c.decode(String.self, forKey: .laneId)
    laneName = c.lenient(String.self, forKey: .laneName)
    laneColor = cloudLaneColor(c.lenient(String.self, forKey: .laneColor))
    branch = c.lenient(String.self, forKey: .branch)
    machineKey = c.lenient(String.self, forKey: .machineKey)
    computer = c.lenient(CloudComputerTruth.self, forKey: .computer)
    withoutComputerReason = c.lenient(Without.self, forKey: .withoutComputer).map { $0.reason ?? "other" }
    prState = c.lenient(String.self, forKey: .prState)
  }
}

/// The saved copy of one CLI or shell session of a cloud computer.
struct CloudSessionRow: Decodable, Equatable, Identifiable {
  let machineKey: String
  let sessionId: String
  /// `cli` (a provider's CLI in an ADE terminal) or `shell`.
  let kind: String
  let title: String?
  let laneId: String?
  let laneName: String?
  /// The CLI's tool type (`claude-code`, `codex`, …); nil for a shell.
  let toolType: String?
  let projectKey: String?
  /// The chat that started it, when an agent did.
  let parentChatId: String?
  /// `running` or `exited`, as the computer last saw it.
  let status: String?
  let lastActivityAt: String?
  let lineCount: Int
  /// When the computer last saved it (ms).
  let updatedAt: Double
  /// The lane's color (`#rrggbb`) as its computer saved it; nil from an older one.
  let laneColor: String?

  var id: String { "\(machineKey)\n\(sessionId)" }
  var isShell: Bool { kind == "shell" }

  private enum CodingKeys: String, CodingKey {
    case machineKey, sessionId, kind, title, laneId, laneName, toolType, projectKey, parentChatId, status, lastActivityAt, lineCount, updatedAt, laneColor
  }

  init(
    machineKey: String, sessionId: String, kind: String, title: String?, laneId: String?, laneName: String?,
    toolType: String?, projectKey: String?, parentChatId: String?, status: String?, lastActivityAt: String?,
    lineCount: Int, updatedAt: Double, laneColor: String? = nil
  ) {
    self.laneColor = laneColor
    self.machineKey = machineKey
    self.sessionId = sessionId
    self.kind = kind
    self.title = title
    self.laneId = laneId
    self.laneName = laneName
    self.toolType = toolType
    self.projectKey = projectKey
    self.parentChatId = parentChatId
    self.status = status
    self.lastActivityAt = lastActivityAt
    self.lineCount = lineCount
    self.updatedAt = updatedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    machineKey = try c.decode(String.self, forKey: .machineKey)
    sessionId = try c.decode(String.self, forKey: .sessionId)
    kind = c.lenient(String.self, forKey: .kind) ?? "cli"
    title = c.lenient(String.self, forKey: .title)
    laneId = c.lenient(String.self, forKey: .laneId)
    laneName = c.lenient(String.self, forKey: .laneName)
    toolType = c.lenient(String.self, forKey: .toolType)
    projectKey = c.lenient(String.self, forKey: .projectKey)?.lowercased()
    parentChatId = c.lenient(String.self, forKey: .parentChatId)
    status = c.lenient(String.self, forKey: .status)
    lastActivityAt = c.lenient(String.self, forKey: .lastActivityAt)
    lineCount = c.lenient(Int.self, forKey: .lineCount) ?? 0
    updatedAt = c.lenient(Double.self, forKey: .updatedAt) ?? 0
    laneColor = cloudLaneColor(c.lenient(String.self, forKey: .laneColor))
  }
}

/// `GET /cloud/sessions/:m/:s`: the copy itself.
struct CloudSessionCopy: Decodable, Equatable {
  let session: CloudSessionRow
  /// `text`: the last lines; `xterm`: a serialized screen with escape codes.
  let format: String
  let text: String

  init(session: CloudSessionRow, format: String, text: String) {
    self.session = session
    self.format = format
    self.text = text
  }
}

/// One project's whole ADE Cloud view with no computer awake.
struct CloudProjectOverview: Decodable, Equatable {
  struct DeletingSoon: Decodable, Equatable {
    let instanceId: String
    let laneId: String?
    let deletesAt: Double
  }

  @ADELossyArray var lanes: [CloudLaneOverview]
  @ADELossyArray var sessions: [CloudSessionRow]
  @ADELossyArray var git: [CloudGitSummaryCounts]
  @ADELossyArray var deletingSoon: [DeletingSoon]
  let checkedAt: Double

  private enum CodingKeys: String, CodingKey { case lanes, sessions, git, deletingSoon, checkedAt }

  init(lanes: [CloudLaneOverview] = [], sessions: [CloudSessionRow], checkedAt: Double) {
    _lanes = ADELossyArray(wrappedValue: lanes)
    _sessions = ADELossyArray(wrappedValue: sessions)
    _git = ADELossyArray(wrappedValue: [])
    _deletingSoon = ADELossyArray(wrappedValue: [])
    self.checkedAt = checkedAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    _lanes = c.lenient(ADELossyArray<CloudLaneOverview>.self, forKey: .lanes) ?? ADELossyArray(wrappedValue: [])
    _sessions = c.lenient(ADELossyArray<CloudSessionRow>.self, forKey: .sessions) ?? ADELossyArray(wrappedValue: [])
    _git = c.lenient(ADELossyArray<CloudGitSummaryCounts>.self, forKey: .git) ?? ADELossyArray(wrappedValue: [])
    _deletingSoon = c.lenient(ADELossyArray<DeletingSoon>.self, forKey: .deletingSoon) ?? ADELossyArray(wrappedValue: [])
    checkedAt = c.lenient(Double.self, forKey: .checkedAt) ?? 0
  }
}

/// The CTO's account copy (`GET /cloud/cto?origin=`): what its home saved
/// after its last turn.
struct CloudCtoCopy: Decodable, Equatable {
  struct Routine: Decodable, Equatable {
    let title: String
    let cron: String
    let paused: Bool
    /// The command that gates it: it wakes the CTO only when its output changes.
    let check: String?

    private enum CodingKeys: String, CodingKey { case title, cron, paused, check }

    init(title: String, cron: String, paused: Bool, check: String? = nil) {
      self.title = title
      self.cron = cron
      self.paused = paused
      self.check = check
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      title = c.lenient(String.self, forKey: .title) ?? "Routine"
      cron = c.lenient(String.self, forKey: .cron) ?? ""
      paused = c.lenient(Bool.self, forKey: .paused) ?? false
      check = c.lenient(String.self, forKey: .check).flatMap { nonEmptyTrimmed($0) }
    }
  }

  /// A skill by name and its one-line description; the how-to stays in the copy.
  struct Skill: Decodable, Equatable {
    let name: String
    let description: String

    private enum CodingKeys: String, CodingKey { case name, description }

    init(name: String, description: String) {
      self.name = name
      self.description = description
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      name = try c.decode(String.self, forKey: .name)
      description = c.lenient(String.self, forKey: .description) ?? ""
    }
  }

  let ownerName: String?
  let savedAt: String?
  let projectNotes: String
  let userNotes: String
  let openWork: String?
  /// `.ade/cto/RULES.md`; "" when it has none or the copy is from an older build.
  let rules: String
  @ADELossyArray var skills: [Skill]
  @ADELossyArray var routines: [Routine]
  let tail: String
  let tailTruncated: Bool
  let storySummary: String?

  private enum CodingKeys: String, CodingKey { case ownerName, savedAt, projectNotes, userNotes, openWork, rules, skills, routines, tail, tailTruncated, story }
  private struct Story: Decodable { let summary: String? }

  init(
    ownerName: String?, savedAt: String?, projectNotes: String, userNotes: String, openWork: String?,
    rules: String = "", skills: [Skill] = [],
    routines: [Routine], tail: String, tailTruncated: Bool, storySummary: String?
  ) {
    self.ownerName = ownerName
    self.savedAt = savedAt
    self.projectNotes = projectNotes
    self.userNotes = userNotes
    self.openWork = openWork
    self.rules = rules
    _skills = ADELossyArray(wrappedValue: skills)
    _routines = ADELossyArray(wrappedValue: routines)
    self.tail = tail
    self.tailTruncated = tailTruncated
    self.storySummary = storySummary
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    ownerName = c.lenient(String.self, forKey: .ownerName)
    savedAt = c.lenient(String.self, forKey: .savedAt)
    projectNotes = c.lenient(String.self, forKey: .projectNotes) ?? ""
    userNotes = c.lenient(String.self, forKey: .userNotes) ?? ""
    openWork = c.lenient(String.self, forKey: .openWork)
    rules = c.lenient(String.self, forKey: .rules) ?? ""
    _skills = c.lenient(ADELossyArray<Skill>.self, forKey: .skills) ?? ADELossyArray(wrappedValue: [])
    _routines = c.lenient(ADELossyArray<Routine>.self, forKey: .routines) ?? ADELossyArray(wrappedValue: [])
    tail = c.lenient(String.self, forKey: .tail) ?? ""
    tailTruncated = c.lenient(Bool.self, forKey: .tailTruncated) ?? false
    storySummary = c.lenient(Story.self, forKey: .story)?.summary.flatMap { nonEmptyTrimmed($0) }
  }
}

struct CloudCtoCopySummary: Decodable, Equatable {
  /// False: no copy for this repository yet, or one this ADE can't read.
  let available: Bool
  let copy: CloudCtoCopy?

  init(available: Bool, copy: CloudCtoCopy?) {
    self.available = available
    self.copy = copy
  }

  private enum CodingKeys: String, CodingKey { case available, copy }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    copy = c.lenient(CloudCtoCopy.self, forKey: .copy)
    available = (c.lenient(Bool.self, forKey: .available) ?? false) && copy != nil
  }
}

/// One saved always-allow rule for starting DAEX Cloud lane computers without asking.
struct CloudAgentAlwaysAllowRule: Codable, Equatable, Identifiable {
  let id: String
  let scope: String
  let os: String
  let target: String?
  let label: String?
  let createdAt: Double

  private enum CodingKeys: String, CodingKey { case id, scope, os, target, label, createdAt }

  init(id: String, scope: String, os: String, target: String?, label: String?, createdAt: Double = 0) {
    self.id = id
    self.scope = scope
    self.os = os
    self.target = target
    self.label = label
    self.createdAt = createdAt
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    scope = c.lenient(String.self, forKey: .scope) ?? "all"
    os = c.lenient(String.self, forKey: .os) ?? "linux"
    target = c.lenient(String.self, forKey: .target)
    label = c.lenient(String.self, forKey: .label)
    createdAt = c.lenient(Double.self, forKey: .createdAt) ?? 0
    if let rawId = c.lenient(String.self, forKey: .id), !rawId.isEmpty {
      id = rawId
    } else if let target, !target.isEmpty {
      id = "\(scope):\(os):\(target)"
    } else {
      id = "\(scope):\(os)"
    }
  }

  var isMac: Bool { os == "mac" }
  var isIphone: Bool { os == "iphone" }
  var osLabel: String {
    if isMac { return "Mac lanes" }
    if isIphone { return "Cloud iPhone" }
    return "Linux lanes"
  }

  var displayTitle: String {
    switch scope {
    case "all":
      return "All agents in \(Brand.name)"
    case "project":
      let shortRepo: String = {
        if let label, !label.isEmpty { return label }
        if let target {
          let parts = target.split(separator: "/")
          if parts.count >= 3 { return parts.dropFirst().joined(separator: "/") }
          return target
        }
        return "This project"
      }()
      return "Any agent in \(shortRepo)"
    case "scout":
      if let label, !label.isEmpty { return label }
      return "Saved scout"
    default:
      if let label, !label.isEmpty { return label }
      return "Saved chat"
    }
  }

  var displaySubtitle: String {
    switch scope {
    case "all": return "Any chat or scout on any machine"
    case "project": return "On all machines"
    case "scout": return "Scout on all machines"
    default: return "This chat only"
    }
  }

  var symbolName: String {
    switch scope {
    case "all": return "globe"
    case "project": return "point.3.connected.trianglepath.dotted"
    case "scout": return "cpu"
    default: return "bubble.left"
    }
  }

  var jsonDictionary: [String: Any] {
    var dict: [String: Any] = [
      "id": id,
      "scope": scope,
      "os": os,
      "createdAt": Int(createdAt),
    ]
    dict["target"] = target ?? NSNull()
    dict["label"] = label ?? NSNull()
    return dict
  }
}

/// What an unattended agent may spend (`GET /cloud/limits`), with the
/// revision a write names in `ifRevision`.
struct CloudAgentLimitsState: Decodable, Equatable {
  struct Limits: Decodable, Equatable {
    let unattendedSpend: Bool
    let machinesPerDay: Int
    let maxShape: String
    let extraDiskMonthCents: Int?
    /// "May they start a Mac?": with `unattendedSpend` on, an unattended agent may start a
    /// DAEX Cloud Mac with no card. False when unset (every preset) and from an older server.
    let allowMacStart: Bool
    /// Saved always-allow rules for starting DAEX Cloud lane computers. Empty from an older server.
    let alwaysAllow: [CloudAgentAlwaysAllowRule]

    private enum CodingKeys: String, CodingKey { case unattendedSpend, machinesPerDay, maxShape, extraDiskMonthCents, allowMacStart, alwaysAllow }

    init(
      unattendedSpend: Bool,
      machinesPerDay: Int,
      maxShape: String,
      extraDiskMonthCents: Int?,
      allowMacStart: Bool = false,
      alwaysAllow: [CloudAgentAlwaysAllowRule] = []
    ) {
      self.unattendedSpend = unattendedSpend
      self.machinesPerDay = machinesPerDay
      self.maxShape = maxShape
      self.extraDiskMonthCents = extraDiskMonthCents
      self.allowMacStart = allowMacStart
      self.alwaysAllow = alwaysAllow
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      unattendedSpend = c.lenient(Bool.self, forKey: .unattendedSpend) ?? true
      machinesPerDay = c.lenient(Int.self, forKey: .machinesPerDay) ?? 3
      maxShape = c.lenient(String.self, forKey: .maxShape) ?? "4x16"
      extraDiskMonthCents = c.lenient(Int.self, forKey: .extraDiskMonthCents)
      allowMacStart = c.lenient(Bool.self, forKey: .allowMacStart) ?? false
      alwaysAllow = (try? c.decodeIfPresent([CloudAgentAlwaysAllowRule].self, forKey: .alwaysAllow)) ?? []
    }
  }

  let limits: Limits
  let revision: String?

  private enum CodingKeys: String, CodingKey { case limits, revision }

  init(limits: Limits, revision: String?) {
    self.limits = limits
    self.revision = revision
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    limits = try c.decode(Limits.self, forKey: .limits)
    revision = c.lenient(String.self, forKey: .revision)
  }

  /// The three levels the desktop names (`CLOUD_LIMITS_PRESETS` in `shared/adeCloud.ts`).
  static let presets: [String: Limits] = [
    "ask": Limits(unattendedSpend: false, machinesPerDay: 1, maxShape: "4x8", extraDiskMonthCents: nil),
    "balanced": Limits(unattendedSpend: true, machinesPerDay: 3, maxShape: "4x16", extraDiskMonthCents: nil),
    "hands_off": Limits(unattendedSpend: true, machinesPerDay: 10, maxShape: "4x32", extraDiskMonthCents: nil),
  ]

  /// The level these limits match, or `custom` (`cloudLimitsPresetOf`).
  var preset: String {
    Self.presets.first { _, candidate in
      candidate.unattendedSpend == limits.unattendedSpend
        && candidate.machinesPerDay == limits.machinesPerDay
        && candidate.maxShape == limits.maxShape
        && candidate.allowMacStart == limits.allowMacStart
    }?.key ?? "custom"
  }

  /// The limits as the Settings screen shows them.
  var phoneLimits: CloudPhoneLimits {
    CloudPhoneLimits(
      unattendedSpend: limits.unattendedSpend,
      machinesPerDay: limits.machinesPerDay,
      maxShape: limits.maxShape,
      preset: preset,
      extraDiskMonthCents: limits.extraDiskMonthCents,
      allowMacStart: limits.allowMacStart,
      alwaysAllow: limits.alwaysAllow
    )
  }
}

/// A Linear answer the server read with the project's own Linear connection.
/// One lane's file and folder names in a saved `@` menu, as its file index lists them.
struct CloudMentionSnapshotFiles: Decodable, Equatable {
  let files: [String]
  let directories: [String]
  /// The lane had more files than were saved: the shallowest were kept.
  let truncated: Bool

  private enum CodingKeys: String, CodingKey { case files, directories, truncated }

  init(files: [String], directories: [String], truncated: Bool) {
    self.files = files
    self.directories = directories
    self.truncated = truncated
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    files = c.lenient(ADELossyArray<String>.self, forKey: .files)?.wrappedValue ?? []
    directories = c.lenient(ADELossyArray<String>.self, forKey: .directories)?.wrappedValue ?? []
    truncated = c.lenient(Bool.self, forKey: .truncated) ?? false
  }
}

/// The `@` menu an ADE Cloud computer saved before it rested
/// (`cloudMentionSnapshot.ts`): every kind's rows but machines, and each
/// lane's file names. Another version is not read (the caller keeps today's
/// rows).
struct CloudMentionSnapshot: Decodable, Equatable {
  static let version = 1
  let savedAt: Double
  let rows: [ChatMentionSuggestionRow]
  let files: [String: CloudMentionSnapshotFiles]

  private enum CodingKeys: String, CodingKey { case version, savedAt, rows, files }

  init(savedAt: Double, rows: [ChatMentionSuggestionRow], files: [String: CloudMentionSnapshotFiles]) {
    self.savedAt = savedAt
    self.rows = rows
    self.files = files
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    guard c.lenient(Int.self, forKey: .version) == Self.version, let savedAt = c.lenient(Double.self, forKey: .savedAt) else {
      throw DecodingError.dataCorruptedError(forKey: .version, in: c, debugDescription: "unknown mention snapshot")
    }
    self.savedAt = savedAt
    rows = c.lenient(ADELossyArray<ChatMentionSuggestionRow>.self, forKey: .rows)?.wrappedValue ?? []
    files = c.lenient([String: CloudMentionSnapshotFiles].self, forKey: .files) ?? [:]
  }
}

/// `GET /cloud/mentions/:machine`: the saved copy, or "unchanged" when the
/// caller already holds the copy saved at `since`.
struct CloudMentionSnapshotAnswer: Decodable, Equatable {
  let unchanged: Bool
  let snapshot: CloudMentionSnapshot?

  private enum CodingKeys: String, CodingKey { case unchanged, snapshot }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    unchanged = c.lenient(Bool.self, forKey: .unchanged) ?? false
    snapshot = c.lenient(CloudMentionSnapshot.self, forKey: .snapshot)
  }
}

/// A saved `@` menu answering one query, ranked as the computer ranks its own
/// menu awake: rows by `WorkChatMentionMenuRanker` (the twin of
/// `rankChatMentionMenu`), files by `scoreQuickOpenPath`
/// (`apps/desktop/src/shared/quickOpenScore.ts`).
enum CloudMentionSnapshotMenu {
  /// The copy's rows (the chat itself and any machine row left out) and the
  /// account's machines.
  static func rows(
    _ snapshot: CloudMentionSnapshot,
    excludeSessionId: String?,
    machines: [ChatMentionSuggestionRow]
  ) -> [ChatMentionSuggestionRow] {
    snapshot.rows.filter { row in
      row.kind != "machine" && !(row.kind == "chat" && row.id == excludeSessionId)
    } + machines.filter { $0.kind == "machine" }
  }

  /// One lane's files and folders for a composer `@` query, best first.
  static func files(
    _ snapshot: CloudMentionSnapshot,
    laneId: String,
    query: String,
    limit: Int
  ) -> [(path: String, isDirectory: Bool)] {
    guard let lane = snapshot.files[laneId] else { return [] }
    var scored: [(path: String, isDirectory: Bool, score: Double)] = []
    for path in lane.files {
      let score = scoreQuickOpenPath(path, query: query, allowComposerPrefixFallback: true)
      if score >= 0 { scored.append((path, false, score)) }
    }
    for path in lane.directories {
      let score = scoreQuickOpenPath(path, query: query, allowComposerPrefixFallback: true)
      if score >= 0 { scored.append((path, true, score)) }
    }
    scored.sort { lhs, rhs in
      lhs.score != rhs.score ? lhs.score > rhs.score : lhs.path.localizedCompare(rhs.path) == .orderedAscending
    }
    return scored.prefix(max(0, limit)).map { ($0.path, $0.isDirectory) }
  }

  /// `scoreQuickOpenPath`: negative when the path does not match. Offsets
  /// count UTF-16 units, as JavaScript's do.
  static func scoreQuickOpenPath(_ path: String, query: String, allowComposerPrefixFallback: Bool) -> Double {
    let normalized = path.lowercased()
    let needle = query.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if needle.isEmpty {
      let depth = normalized.reduce(0) { $1 == "/" || $1 == "\\" ? $0 + 1 : $0 }
      return Double(max(1, 100 - depth))
    }
    let direct = score(normalized, needle: needle)
    if direct >= 0 { return direct }
    guard allowComposerPrefixFallback else { return -1 }
    // Prose after an extensionless path: try shorter space-delimited
    // prefixes, longest match wins.
    let isRootLevel = !normalized.contains("/") && !normalized.contains("\\")
    let words = needle.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
    var best = -1.0
    var end = words.count - 1
    while end > 0 {
      let prefix = words[0..<end].joined(separator: " ")
      let hit = isRootLevel ? (normalized.hasPrefix(prefix) ? 600 : -1) : score(normalized, needle: prefix)
      if hit >= 0 { best = max(best, hit + Double(min(prefix.utf16.count, 999)) / 1000) }
      end -= 1
    }
    return best
  }

  private static func score(_ normalized: String, needle: String) -> Double {
    if normalized == needle { return 1000 }
    if normalized.hasSuffix("/\(needle)") || normalized.hasSuffix("\\\(needle)") { return 900 }
    guard let range = normalized.range(of: needle, options: .literal) else { return -1 }
    return Double(600 - range.lowerBound.utf16Offset(in: normalized))
  }
}

struct CloudLinearAnswer {
  /// Linear's own `data` for the op's document.
  let data: [String: Any]
  let authMode: String?
}

// MARK: - Client

extension CloudServerClient {
  private func jsonObject(_ data: Data) throws -> [String: Any] {
    guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw Failure.unreadable }
    return object
  }

  /// One project's ADE Cloud view (`github.com/owner/repo`). Never wakes.
  func projectOverview(origin: String) async throws -> CloudProjectOverview {
    try decode(
      CloudProjectOverview.self,
      from: try await send(
        "GET",
        "cloud/projects/overview",
        query: [URLQueryItem(name: "origin", value: origin)],
        timeout: 20,
        conditional: true
      )
    )
  }

  /// One lane's Git summary, with its changed files.
  func gitSummary(machineKey: String, laneId: String) async throws -> CloudGitSummary {
    try decode(CloudGitSummary.self, from: try await send("GET", "cloud/git/\(segment(machineKey))/\(segment(laneId))"))
  }

  /// The `@` menu one computer saved for a project; `since` is the saved
  /// time the caller holds. Throws `.noAccess` when none is saved (or an older server).
  func mentionSnapshot(machineKey: String, projectKey: String, laneId: String?, since: Double?) async throws -> CloudMentionSnapshotAnswer {
    var query = [URLQueryItem(name: "project", value: projectKey)]
    if let laneId { query.append(URLQueryItem(name: "lane", value: laneId)) }
    if let since { query.append(URLQueryItem(name: "since", value: String(format: "%.0f", since))) }
    return try decode(CloudMentionSnapshotAnswer.self, from: try await send("GET", "cloud/mentions/\(segment(machineKey))", query: query))
  }

  /// The copy of one CLI or shell session.
  func sessionCopy(machineKey: String, sessionId: String) async throws -> CloudSessionCopy {
    try decode(
      CloudSessionCopy.self,
      from: try await send("GET", "cloud/sessions/\(segment(machineKey))/\(segment(sessionId))", timeout: 30)
    )
  }

  /// The project's CTO account copy.
  func ctoCopy(origin: String) async throws -> CloudCtoCopySummary {
    try decode(CloudCtoCopySummary.self, from: try await send("GET", "cloud/cto", query: [URLQueryItem(name: "origin", value: origin)]))
  }

  func agentLimits() async throws -> CloudAgentLimitsState {
    try decode(CloudAgentLimitsState.self, from: try await send("GET", "cloud/limits"))
  }

  /// Changes only the fields sent. A write that names an older revision is
  /// refused with `limits_changed` (409): another device changed them first.
  func setAgentLimits(_ changes: [String: Any], ifRevision: String?) async throws -> CloudAgentLimitsState {
    let body = try JSONSerialization.data(withJSONObject: ["limits": changes, "ifRevision": ifRevision.map { $0 as Any } ?? NSNull()])
    return try decode(CloudAgentLimitsState.self, from: try await send("PUT", "cloud/limits", body: body))
  }

  /// One fixed Linear read (`CLOUD_LINEAR_OPS`) with the project's Linear connection.
  func linearQuery(origin: String, op: String, vars: [String: Any] = [:]) async throws -> CloudLinearAnswer {
    let body = try JSONSerialization.data(withJSONObject: ["origin": origin, "op": op, "vars": vars])
    let object = try jsonObject(try await send("POST", "cloud/integrations/linear/query", body: body, timeout: 20))
    guard let data = object["data"] as? [String: Any] else { throw Failure.unreadable }
    return CloudLinearAnswer(data: data, authMode: object["authMode"] as? String)
  }
}

// MARK: - Store

/// The phone's copies of the at-rest reads, per account. Reads ride the
/// existing triggers (the account server read on sign-in and on the app's
/// return to the front, a screen that opens). No timer.
@MainActor
final class CloudAtRestStore: ObservableObject {
  static let shared = CloudAtRestStore()

  /// A read of a route an older server does not have, or one that failed.
  enum Read<T: Equatable>: Equatable {
    case loaded(T)
    /// 404: an older server, or nothing saved. The screen shows what it showed before.
    case missing
    case failed(String)
  }

  private static let overviewFloor: TimeInterval = 15
  private static let summaryFloor: TimeInterval = 15

  /// The overview of each project the phone read, by origin.
  @Published private(set) var overviews: [String: CloudProjectOverview] = [:]
  /// Lane Git summaries by `machineKey|laneId`.
  @Published private(set) var summaries: [String: Read<CloudGitSummary>] = [:]
  private var overviewReadAt: [String: Date] = [:]
  private var summaryReadAt: [String: Date] = [:]
  /// Saved `@` menus by `machineKey|projectKey|laneId`, and when each was last asked.
  private var mentionMenus: [String: (snapshot: CloudMentionSnapshot?, checkedAt: Date)] = [:]
  private var mentionReads: [String: Task<CloudMentionSnapshot?, Never>] = [:]
  private static let mentionRecheck: TimeInterval = 30
  /// Bumped on an account change: an answer for the last account drops,
  /// also in a caller that awaited it (it compares the value it started with).
  private(set) var generation = 0

  private init() {}

  func reset() {
    generation += 1
    overviews = [:]
    summaries = [:]
    overviewReadAt = [:]
    summaryReadAt = [:]
    mentionMenus = [:]
    mentionReads = [:]
  }

  private static func mentionKey(machineKey: String, projectKey: String, laneId: String?) -> String {
    "\(machineKey.lowercased())|\(projectKey)|\(laneId ?? "")"
  }

  /// The saved `@` menu the phone holds for a resting computer's project, with no read.
  func heldMentionSnapshot(machineKey: String, projectKey: String, laneId: String?) -> CloudMentionSnapshot? {
    mentionMenus[Self.mentionKey(machineKey: machineKey, projectKey: projectKey, laneId: laneId)]?.snapshot
  }

  /// The saved `@` menu of a resting computer's project (`/cloud/mentions`),
  /// asked at most every 30 s while someone types. One download per sleep: a
  /// later read sends the saved time it holds and the server answers
  /// "unchanged". Nil when none is saved (an older computer or server):
  /// the caller keeps today's rows.
  func mentionSnapshot(machineKey: String, projectKey: String, laneId: String?, using sync: SyncService) async -> CloudMentionSnapshot? {
    let key = Self.mentionKey(machineKey: machineKey, projectKey: projectKey, laneId: laneId)
    let held = mentionMenus[key]
    if let held, Date().timeIntervalSince(held.checkedAt) < Self.mentionRecheck { return held.snapshot }
    if let read = mentionReads[key] { return await read.value }
    #if DEBUG
    if isFixture { return held?.snapshot }
    #endif
    let started = generation
    let read = Task { () -> CloudMentionSnapshot? in
      // An answer for the last account (a sign-out meanwhile) never reaches the menu.
      guard let client = await sync.cloudServerClient() else { return started == generation ? held?.snapshot : nil }
      do {
        let answer = try await client.mentionSnapshot(
          machineKey: machineKey, projectKey: projectKey, laneId: laneId, since: held?.snapshot?.savedAt
        )
        guard started == generation else { return nil }
        let snapshot = answer.unchanged ? held?.snapshot : answer.snapshot
        mentionMenus[key] = (snapshot, Date())
        return snapshot
      } catch CloudServerClient.Failure.noAccess {
        guard started == generation else { return nil }
        mentionMenus[key] = (nil, Date())
        return nil
      } catch {
        // A failed read keeps what the phone holds and asks again on the next query.
        cloudAtRestLog.error("cloud_at_rest read=mention_snapshot failed error=\(String(describing: error), privacy: .public)")
        return started == generation ? held?.snapshot : nil
      }
    }
    mentionReads[key] = read
    let snapshot = await read.value
    if started == generation { mentionReads[key] = nil }
    return snapshot
  }

  static func summaryKey(machineKey: String, laneId: String) -> String {
    "\(machineKey.lowercased())|\(laneId)"
  }

  /// Every saved CLI and shell copy of one computer, newest first.
  func sessions(machineKey: String) -> [CloudSessionRow] {
    let key = machineKey.lowercased()
    return overviews.values
      .flatMap(\.sessions)
      .filter { $0.machineKey.lowercased() == key }
      .sorted { $0.updatedAt > $1.updatedAt }
  }

  /// The machine keys with saved CLI or shell copies.
  var sessionMachineKeys: Set<String> {
    Set(overviews.values.flatMap(\.sessions).map(\.machineKey))
  }

  /// The saved copy behind a Work row id (`cloudSessionCopyRowId`).
  func session(rowId: String) -> CloudSessionRow? {
    guard let ref = cloudSessionCopyRef(rowId: rowId) else { return nil }
    return sessions(machineKey: ref.machineKey).first { $0.sessionId == ref.sessionId }
  }

  /// The overview's lane row, when the project was read.
  func lane(machineKey: String?, laneId: String) -> CloudLaneOverview? {
    for overview in overviews.values {
      if let lane = overview.lanes.first(where: {
        $0.laneId == laneId && (machineKey == nil || $0.machineKey?.lowercased() == machineKey?.lowercased())
      }) { return lane }
    }
    return nil
  }

  /// Reads one project's overview, unless it was read in the last 15 s. A
  /// 404 (an older server) keeps the last answer and today's reads.
  func refreshOverview(origin: String, client: CloudServerClient, force: Bool = false) async {
    let origin = origin.lowercased()
    if !force, let at = overviewReadAt[origin], Date().timeIntervalSince(at) < Self.overviewFloor { return }
    overviewReadAt[origin] = Date()
    let started = generation
    do {
      let overview = try await client.projectOverview(origin: origin)
      guard started == generation else { return }
      overviews[origin] = overview
    } catch CloudServerClient.Failure.noAccess {
      // An older server: nothing new to show, and nothing taken away.
    } catch {
      cloudAtRestLog.error("cloud_at_rest read=overview failed error=\(String(describing: error), privacy: .public)")
    }
  }

  /// One lane's Git summary, read at most every 15 s.
  func refreshSummary(machineKey: String, laneId: String, using sync: SyncService, force: Bool = false) async {
    let key = Self.summaryKey(machineKey: machineKey, laneId: laneId)
    if !force, let at = summaryReadAt[key], Date().timeIntervalSince(at) < Self.summaryFloor, summaries[key] != nil { return }
    #if DEBUG
    if isFixture { return }
    #endif
    summaryReadAt[key] = Date()
    let started = generation
    guard let client = await sync.cloudServerClient() else {
      summaries[key] = .failed("Sign in to \(Brand.name) to read this lane's saved Git state.")
      return
    }
    do {
      let summary = try await client.gitSummary(machineKey: machineKey, laneId: laneId)
      guard started == generation else { return }
      summaries[key] = .loaded(summary)
    } catch CloudServerClient.Failure.noAccess {
      guard started == generation else { return }
      summaries[key] = .missing
    } catch {
      guard started == generation else { return }
      cloudAtRestLog.error("cloud_at_rest read=git_summary failed error=\(String(describing: error), privacy: .public)")
      if case .loaded = summaries[key] { return }
      summaries[key] = .failed(cloudServerFailureMessage(error))
    }
  }

  func summary(machineKey: String, laneId: String) -> Read<CloudGitSummary>? {
    summaries[Self.summaryKey(machineKey: machineKey, laneId: laneId)]
  }

  #if DEBUG
  private(set) var isFixture = false
  /// Fixture screens hold their data and read nothing.
  func seedPreview(origin: String, overview: CloudProjectOverview, summaries: [CloudGitSummary]) {
    isFixture = true
    overviews[origin.lowercased()] = overview
    for summary in summaries {
      self.summaries[Self.summaryKey(machineKey: summary.machineKey, laneId: summary.laneId)] = .loaded(summary)
    }
  }
  #endif
}

// MARK: - Work row ids of saved copies

private let cloudSessionCopyRowPrefix = "cloud-copy:"

/// The Work row id of a saved CLI or shell copy. Never a live session id,
/// so a tap opens the copy and never a terminal.
func cloudSessionCopyRowId(machineKey: String, sessionId: String) -> String {
  "\(cloudSessionCopyRowPrefix)\(machineKey)|\(sessionId)"
}

func cloudSessionCopyRef(rowId: String) -> (machineKey: String, sessionId: String)? {
  guard rowId.hasPrefix(cloudSessionCopyRowPrefix) else { return nil }
  let rest = rowId.dropFirst(cloudSessionCopyRowPrefix.count)
  guard let bar = rest.firstIndex(of: "|") else { return nil }
  let machineKey = String(rest[..<bar])
  let sessionId = String(rest[rest.index(after: bar)...])
  guard !machineKey.isEmpty, !sessionId.isEmpty else { return nil }
  return (machineKey, sessionId)
}

// MARK: - The project's address on the account server

extension SyncService {
  /// The open project as the account server names it (`github.com/owner/repo`,
  /// lower case): the account project's, else the folder's own repository.
  /// Nil when the project has no GitHub repository.
  var cloudProjectOrigin: String? {
    if let project = activeAccountProjectForCloud {
      return "\(project.host)/\(project.owner)/\(project.name)".lowercased()
    }
    guard let owner = nonEmptyTrimmed(activeProject?.repoOwner), let name = nonEmptyTrimmed(activeProject?.repoName) else { return nil }
    return "github.com/\(owner)/\(name)".lowercased()
  }

  /// The fleet key of an ADE Cloud computer by its account machine key: the
  /// account's machine, else the saved key of one that left the account.
  func cloudFleetKey(accountMachineKey: String) -> String {
    if let machine = AccountService.shared.machines.first(where: { $0.machineKey.lowercased() == accountMachineKey.lowercased() }),
       let deviceId = nonEmptyTrimmed(machine.deviceId) {
      return HiddenMachineStore.fleetKey(deviceId: deviceId)
    }
    return cloudSavedFleetKey(accountMachineKey: accountMachineKey)
  }

  /// Settings › ADE Cloud shows: a connected computer runs the page, or the
  /// phone reads the account server itself with its own sign-in.
  var cloudSettingsOffered: Bool {
    if cloudAvailable && cloudSupported { return true }
    return CloudPaneStore.readsDirect(self) && AccountService.shared.isSignedIn
  }

  /// The open project's GitHub repository, for direct GitHub reads.
  var cloudProjectRepo: GitHubDirectRepoRef? {
    if let project = activeAccountProjectForCloud, project.host == "github.com" {
      return GitHubDirectRepoRef(owner: project.owner, name: project.name)
    }
    return GitHubDirectRepoRef(owner: activeProject?.repoOwner, name: activeProject?.repoName)
  }
}
