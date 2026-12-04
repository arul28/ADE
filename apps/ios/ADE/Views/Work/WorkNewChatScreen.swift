import CryptoKit
import Foundation
import SwiftUI
import os

private let workAutoLaneNamingLog = Logger(subsystem: "com.ade.ios", category: "AutoLaneNaming")

struct WorkAutoLaneNameSuggestion {
  let name: String
  let hostApplied: Bool
}

func workCursorCloudLaunchFingerprint(
  projectId: String?,
  laneId: String,
  promptText: String,
  repoUrl: String,
  startingRef: String?,
  modelId: String?,
  serviceTier: String?,
  autoCreatePR: Bool,
  secretNames: [String]
) -> String {
  let material = [
    projectId ?? "",
    laneId,
    promptText,
    repoUrl,
    startingRef ?? "",
    modelId ?? "",
    serviceTier ?? "",
    autoCreatePR ? "1" : "0",
    secretNames.sorted().joined(separator: "\u{1f}"),
  ].joined(separator: "\u{1e}")
  return SHA256.hash(data: Data(material.utf8))
    .map { String(format: "%02x", $0) }
    .joined()
}

@MainActor
protocol WorkAutoLaneNamingClient: AnyObject {
  func supportsRemoteAction(_ action: String) -> Bool

  func suggestLaneName(
    laneId: String,
    prompt: String,
    modelId: String,
    fallbackName: String,
    temporaryBranch: String?,
    attachments: [AgentChatFileRef],
    targetProjectId: String?,
    targetProjectRootPath: String?
  ) async throws -> WorkAutoLaneNameSuggestion

  func renameLane(
    _ laneId: String,
    name: String,
    targetProjectId: String?,
    targetProjectRootPath: String?
  ) async throws
}

extension SyncService: WorkAutoLaneNamingClient {}

enum WorkAutoLaneNamingSurface: String {
  case workNewChat = "work_new_chat"
  case hubComposer = "hub_composer"
}

enum WorkAutoLaneNamingOutcome: Equatable {
  case missingModel
  case keptFallback
  case renamed(String)
  case suggestFailed(String)
  case renameFailed(String)
}

struct WorkProjectCommandScope: Equatable {
  let projectId: String?
  let projectRootPath: String?
}

private func workNonEmptyScopeValue(_ value: String?) -> String? {
  let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return trimmed.isEmpty ? nil : trimmed
}

private func workShellProjectRootCandidate(from path: String?) -> String? {
  guard let normalized = syncNormalizedProjectRootScope(path) else { return nil }
  if let range = normalized.range(of: "/.daex/worktrees/") ?? normalized.range(of: "/.ade/worktrees/") {
    return String(normalized[..<range.lowerBound])
  }
  return normalized
}

private func workUniqueRoots(_ roots: [String?]) -> [String] {
  var seen = Set<String>()
  return roots.compactMap { root in
    guard let root, !seen.contains(root) else { return nil }
    seen.insert(root)
    return root
  }
}

private func workAutoLaneNamingErrorIsTransient(_ message: String) -> Bool {
  let value = message.lowercased()
  let permanentMarkers = [
    "disabled", "not authenticated", "no authenticated", "unsupported",
    "capability", "invalid structured", "invalid output", "manual",
    "branch safety",
  ]
  if permanentMarkers.contains(where: { value.contains($0) }) {
    return false
  }
  return ["timeout", "timed out", "temporar", "rate limit", "connection", "unavailable"]
    .contains { value.contains($0) }
}

func workShellProjectScope(
  for lane: LaneSummary,
  projects: [MobileProjectSummary]
) -> WorkProjectCommandScope {
  let laneProjectId = workNonEmptyScopeValue(lane.projectId)
  let projectById = laneProjectId.flatMap { id in projects.first { $0.id == id } }
  let expectedRoots = workUniqueRoots([
    workShellProjectRootCandidate(from: lane.attachedRootPath),
    workShellProjectRootCandidate(from: lane.worktreePath),
  ])

  let projectByLanePath = projects.first { project in
    guard let root = syncNormalizedProjectRootScope(project.rootPath) else { return false }
    return expectedRoots.contains(root)
  }

  let project = laneProjectId == nil ? projectByLanePath : projectById
  let projectId = laneProjectId ?? project?.id
  let rootPath = syncNormalizedProjectRootScope(project?.rootPath)

  return WorkProjectCommandScope(projectId: projectId, projectRootPath: rootPath)
}

@discardableResult
@MainActor
func workRunAutoLaneAiRename(
  laneId: String,
  opener: String,
  fallbackName: String,
  modelId: String,
  temporaryBranch: String? = nil,
  attachments: [AgentChatFileRef] = [],
  syncService: WorkAutoLaneNamingClient,
  surface: WorkAutoLaneNamingSurface,
  targetProjectId: String? = nil,
  targetProjectRootPath: String? = nil,
  maxAttempts: Int = 2,
  retryDelayNanoseconds: UInt64 = 750_000_000,
  refreshLanes: (@MainActor () async -> Void)? = nil
) async -> WorkAutoLaneNamingOutcome {
  let trimmedModelId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmedModelId.isEmpty else {
    workAutoLaneNamingLog.error(
      "auto_lane_naming_skipped_missing_model surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public)"
    )
    return .missingModel
  }

  let actionAdvertised = syncService.supportsRemoteAction("lanes.suggestName")
  workAutoLaneNamingLog.notice(
    "auto_lane_naming_start surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) model=\(trimmedModelId, privacy: .public) targetProject=\(targetProjectId ?? "active", privacy: .public) advertised=\(actionAdvertised, privacy: .public)"
  )

  let attempts = max(1, maxAttempts)
  for attempt in 1...attempts {
    do {
      workAutoLaneNamingLog.notice(
        "auto_lane_naming_suggest_attempt surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) attempt=\(attempt, privacy: .public)"
      )
      let suggestion = try await syncService.suggestLaneName(
        laneId: laneId,
        prompt: opener,
        modelId: trimmedModelId,
        fallbackName: fallbackName,
        temporaryBranch: temporaryBranch,
        attachments: attachments,
        targetProjectId: targetProjectId,
        targetProjectRootPath: targetProjectRootPath
      )
      let suggested = suggestion.name.trimmingCharacters(in: .whitespacesAndNewlines)

      if suggestion.hostApplied {
        if let refreshLanes {
          await refreshLanes()
        }
        return suggested.isEmpty || suggested == fallbackName
          ? .keptFallback
          : .renamed(suggested)
      }

      guard !suggested.isEmpty, suggested != fallbackName else {
        workAutoLaneNamingLog.notice(
          "auto_lane_naming_kept_fallback surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) attempt=\(attempt, privacy: .public)"
        )
        return .keptFallback
      }

      do {
        try await syncService.renameLane(
          laneId,
          name: suggested,
          targetProjectId: targetProjectId,
          targetProjectRootPath: targetProjectRootPath
        )
        workAutoLaneNamingLog.notice(
          "auto_lane_naming_renamed surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) name=\(suggested, privacy: .public)"
        )
        if let refreshLanes {
          await refreshLanes()
        }
        return .renamed(suggested)
      } catch {
        let message = error.localizedDescription
        workAutoLaneNamingLog.error(
          "auto_lane_naming_rename_failed surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) error=\(message, privacy: .public)"
        )
        return .renameFailed(message)
      }
    } catch {
      let message = error.localizedDescription
      if attempt < attempts && workAutoLaneNamingErrorIsTransient(message) {
        workAutoLaneNamingLog.warning(
          "auto_lane_naming_suggest_retrying surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) attempt=\(attempt, privacy: .public) error=\(message, privacy: .public)"
        )
        if retryDelayNanoseconds > 0 {
          try? await Task.sleep(nanoseconds: retryDelayNanoseconds)
        }
        continue
      }
      workAutoLaneNamingLog.error(
        "auto_lane_naming_suggest_failed surface=\(surface.rawValue, privacy: .public) lane=\(laneId, privacy: .public) attempts=\(attempt, privacy: .public) error=\(message, privacy: .public)"
      )
      return .suggestFailed(message)
    }
  }

  return .suggestFailed("Auto lane naming did not complete.")
}

enum WorkNewSessionMode: String, CaseIterable, Identifiable {
  case chat
  case cli

  var id: String { rawValue }

  var title: String {
    switch self {
    case .chat: return "Chat"
    case .cli: return "CLI"
    }
  }

  var systemImage: String {
    switch self {
    case .chat: return "bubble.left.and.bubble.right"
    case .cli: return "chevron.left.forwardslash.chevron.right"
    }
  }

  var accessibilityDescription: String {
    switch self {
    case .chat: return "In-app chat agent"
    case .cli: return "Terminal CLI agent"
    }
  }
}

func workQueuedNewSessionConsumesOpeningDraft(_ mode: WorkNewSessionMode) -> Bool {
  // CLI start is atomic: its queued payload already contains initialInput.
  // Chat creation queues only the empty session, so its separate opener must
  // remain in the composer until the real session materializes.
  mode == .cli
}

extension WorkNewSessionMode {
  /// The access picker's surface for this start.
  var runtimeModeSurface: WorkRuntimeModeSurface { self == .cli ? .cli : .chat }
}

/// Per-project "last explicitly chosen" Chat vs CLI interface for the new-session
/// composers. Restored as the default when the composer opens so the choice
/// survives app restarts, project switches, and launching a session — desktop
/// keeps the same choice per project in `WorkProjectViewState.draftKind`.
/// Written ONLY on an explicit tap of the Chat/CLI switcher, never by
/// programmatic model-availability fallbacks, so a stored CLI choice that a
/// restored chat-only model can't honor drops to chat for that session without
/// discarding the preference. Shared between the in-project New Chat screen and
/// the all-projects hub composer.
enum WorkNewSessionModePreferences {
  /// Versioned map of projectId → mode raw value, so a future field change can
  /// migrate rather than mis-decode.
  private static let storageKey = "ade.work.newSessionModeByProject.v1"
  private static var defaults: UserDefaults { ADESharedContainer.defaults }

  private static func normalizedProjectId(_ projectId: String?) -> String? {
    let trimmed = projectId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : trimmed
  }

  /// The last explicitly chosen interface for this project, or nil when the user
  /// has not picked one yet (the caller then defaults to `.chat`).
  static func load(projectId: String?) -> WorkNewSessionMode? {
    guard let key = normalizedProjectId(projectId) else { return nil }
    let map = defaults.dictionary(forKey: storageKey) as? [String: String]
    guard let raw = map?[key] else { return nil }
    return WorkNewSessionMode(rawValue: raw)
  }

  /// Persists the user's explicit interface choice for this project. No-op when
  /// the project id is unknown so a nil-scope session can't clobber a good record.
  static func save(_ mode: WorkNewSessionMode, projectId: String?) {
    guard let key = normalizedProjectId(projectId) else { return }
    var map = (defaults.dictionary(forKey: storageKey) as? [String: String]) ?? [:]
    map[key] = mode.rawValue
    defaults.set(map, forKey: storageKey)
  }

  /// Resolves the interface to actually use for a session given a stored choice
  /// and the current model: honors the stored choice but drops a CLI preference
  /// to chat when the model can't run in CLI. Pure — reads and writes no store —
  /// so it is safe to reuse from init and from live per-project switches without
  /// ever overwriting an explicit switcher choice.
  static func resolvedMode(
    stored: WorkNewSessionMode?,
    modelId: String,
    provider: String
  ) -> WorkNewSessionMode {
    guard let stored else { return .chat }
    if stored == .cli,
       !workModelAllowedForAvailabilityMode(modelId: modelId, provider: provider, mode: .cli) {
      return .chat
    }
    return stored
  }
}

/// Desktop `ModeSwitcherPills` parity: compact Chat/CLI toggle for the nav bar.
struct WorkSessionTypeSwitcher: View {
  @Binding var selection: WorkNewSessionMode
  /// Fired only on an explicit user tap that changes the selection (never on a
  /// programmatic seed/restore), so callers can persist the choice without a
  /// restore or availability fallback overwriting the stored preference.
  var onUserSelect: ((WorkNewSessionMode) -> Void)? = nil

  var body: some View {
    // Desktop's start-mode switch (`ModeSwitcherPills`): a capsule track with
    // a capsule thumb under the selection.
    HStack(spacing: 4) {
      ForEach(WorkNewSessionMode.allCases) { mode in
        let isSelected = selection == mode
        Button {
          guard !isSelected else { return }
          withAnimation(.snappy(duration: 0.16)) {
            selection = mode
          }
          onUserSelect?(mode)
        } label: {
          HStack(spacing: 6) {
            Image(systemName: mode.systemImage)
              .font(.system(size: 11.5, weight: .medium))
            Text(mode.title)
              .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
          }
          .foregroundStyle(isSelected ? ADEColor.textPrimary : ADEColor.textSecondary)
          .padding(.horizontal, 14)
          .frame(minHeight: 30)
          .background {
            if isSelected {
              Capsule(style: .continuous)
                .fill(ADEKit.surface)
                .overlay(Capsule(style: .continuous).strokeBorder(ADEKit.edge, lineWidth: 0.75))
            }
          }
          .contentShape(Capsule(style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(mode.title)
        .accessibilityHint(mode.accessibilityDescription)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
      }
    }
    .padding(3)
    .background(ADEKit.track, in: Capsule(style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Session type")
  }
}

/// `yyyyMMdd-HHmmss` stamp for generic auto-created lane fallback names.
private let workAutoLaneNameFormatter: DateFormatter = {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.dateFormat = "yyyyMMdd-HHmmss"
  return formatter
}()

private let workGenericLaneFallbackName = "parallel-task"

private let workLaneFallbackStopwords: Set<String> = [
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but",
  "can", "chat", "context", "could", "did", "do", "does", "for", "from",
  "had", "has", "have", "help", "how", "i", "if", "im", "in", "into",
  "is", "it", "just", "let", "make", "me", "my", "of", "on", "please",
  "pls", "prompt", "the", "this", "though", "thought", "to", "use", "we",
  "with", "wrong", "you",
]

private let workNamingTlds: Set<String> = [
  "com", "org", "io", "net", "dev", "app", "co", "ai", "gov", "edu", "sh", "xyz", "me",
]

private let workBareDomainPattern = "\\b([a-z0-9][a-z0-9-]*)\\.(?:" +
  workNamingTlds.sorted().map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|") +
  ")\\b"

func workAutoLaneGenericSuffix(date: Date = Date()) -> String {
  workAutoLaneNameFormatter.string(from: date)
}

func workDeterministicAutoLaneName(from prompt: String, genericSuffix: String? = nil) -> String {
  let collapsed = workCleanPromptForNaming(prompt)
  guard !collapsed.isEmpty else {
    return "New Development Lane"
  }
  let priorityWords = workPriorityLaneNamingWords(cleanedPrompt: collapsed)
  if !priorityWords.isEmpty {
    return workReadableLaneTitle(words: priorityWords)
  }
  let tokens = workRegexMatches(
    in: collapsed.lowercased(),
    pattern: #"[a-z0-9]+"#
  )
  let meaningfulWords = Array(tokens
    .filter { $0.count > 1 && !workLaneFallbackStopwords.contains($0) }
    .prefix(5))
  let fallbackWords = Array(tokens
    .filter { $0.count > 1 }
    .prefix(4))
  let words = meaningfulWords.isEmpty ? fallbackWords : meaningfulWords
  let slug = workSlugify(words.joined(separator: "-"))
  if !slug.isEmpty {
    return workReadableLaneTitle(words: Array(slug.split(separator: "-").map(String.init).prefix(6)))
  }
  return "New Development Lane"
}

private func workReadableLaneTitle(words: [String]) -> String {
  let preserved = [
    "ade": "ADE", "github": "GitHub", "ios": "iOS", "macos": "macOS",
    "codex": "Codex", "openai": "OpenAI", "oauth": "OAuth",
  ]
  return words.map { word in
    preserved[word] ?? word.prefix(1).uppercased() + String(word.dropFirst())
  }.joined(separator: " ")
}

private func workCleanPromptForNaming(_ prompt: String) -> String {
  var value = WorkAttachmentTokenGrammar.stripTokens(in: prompt)
  value = value.replacingOccurrences(of: #"```[\s\S]*?```"#, with: " ", options: .regularExpression)
  value = value.replacingOccurrences(of: #"`([^`]+)`"#, with: "$1", options: .regularExpression)
  value = workReplacingRegexMatches(in: value, pattern: #"\b[a-z][a-z0-9+.-]*://\S+"#) { match in
    " \(workNamingTokens(fromURLText: match)) "
  }
  value = value.replacingOccurrences(
    of: workBareDomainPattern,
    with: " $1 ",
    options: [.regularExpression, .caseInsensitive]
  )
  value = value.replacingOccurrences(
    of: #"\b(?:ok so|okay so|correct me if i'?m wrong|correct me if im wrong|correct if i'?m wrong|correct if im wrong|if i'?m wrong|if im wrong|please|pls|kindly|can you|could you|would you|will you|help me|i need(?: you)? to|i want(?: you)? to|i'?d like(?: you)? to|let'?s|lets|we need to|take a look at|have a look at|take a look|look at|look into|check out|go over|show me|give me|tell me about|use context skill|use the context skill)\b"#,
    with: " ",
    options: [.regularExpression, .caseInsensitive]
  )
  value = value.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
  return value.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func workNamingTokens(fromURLText urlText: String) -> String {
  let withoutScheme = urlText.replacingOccurrences(
    of: #"^[a-z][a-z0-9+.-]*://"#,
    with: "",
    options: [.regularExpression, .caseInsensitive]
  )
  let segments = withoutScheme
    .components(separatedBy: CharacterSet(charactersIn: "/?#&="))
    .filter { !$0.isEmpty }
  guard let host = segments.first else { return "" }
  let hostLabels = host
    .split(separator: ".")
    .map(String.init)
    .filter { label in
      let normalized = label.lowercased()
      return !normalized.isEmpty && normalized != "www" && !workNamingTlds.contains(normalized)
    }
  let pathLabels = segments.dropFirst().filter { !$0.isEmpty && $0.count <= 24 }
  return (hostLabels + pathLabels).joined(separator: " ")
}

private func workPriorityLaneNamingWords(cleanedPrompt: String) -> [String] {
  let normalized = cleanedPrompt
    .lowercased()
    .replacingOccurrences(of: #"[^a-z0-9]+"#, with: " ", options: .regularExpression)
    .trimmingCharacters(in: .whitespacesAndNewlines)
  guard !normalized.isEmpty else { return [] }
  let provider = ["claude", "codex", "muse", "cursor", "droid", "opencode", "pi"].first {
    workRegexContains(normalized, pattern: #"\b\#($0)\b"#)
  } ?? (workRegexContains(normalized, pattern: #"\bopen code\b"#) ? "opencode" : nil)
  guard let provider else { return [] }
  let mentionsAuth = workRegexContains(
    normalized,
    pattern: #"\b(auth|authenticate|authentication|credential|credentials|creds|oauth)\b"#
  )
  let mentionsLogin = workRegexContains(normalized, pattern: #"\b(log\s+in|login(?!\s+history)|signin|sign\s*in)\b"#)
  let mentionsUiControl = workRegexContains(normalized, pattern: #"\b(button|cta|call to action|chip|banner)\b"#)
  guard mentionsAuth || mentionsLogin else { return [] }
  guard mentionsLogin || mentionsUiControl else { return [] }
  var words = [provider, "auth"]
  if mentionsLogin {
    words.append("login")
  }
  if mentionsUiControl {
    words.append("button")
  }
  var seen: Set<String> = []
  return words.filter { seen.insert($0).inserted }.prefix(5).map { $0 }
}

private func workGenericLaneFallback(genericSuffix: String?) -> String {
  guard let suffix = workNormalizeGenericLaneSuffix(genericSuffix) else {
    return workGenericLaneFallbackName
  }
  return "\(workGenericLaneFallbackName)-\(suffix)"
}

private func workNormalizeGenericLaneSuffix(_ raw: String?) -> String? {
  let normalized = workSlugify((raw ?? "").lowercased())
  let clipped = String(normalized.prefix(24))
    .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
  return clipped.isEmpty ? nil : clipped
}

private func workSlugify(_ value: String) -> String {
  value
    .replacingOccurrences(of: #"[^a-z0-9-]+"#, with: "-", options: .regularExpression)
    .replacingOccurrences(of: #"-+"#, with: "-", options: .regularExpression)
    .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
}

private func workRegexContains(_ value: String, pattern: String) -> Bool {
  guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
  let range = NSRange(value.startIndex..<value.endIndex, in: value)
  return regex.firstMatch(in: value, range: range) != nil
}

private func workRegexMatches(in value: String, pattern: String) -> [String] {
  guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
  let range = NSRange(value.startIndex..<value.endIndex, in: value)
  return regex.matches(in: value, range: range).compactMap { match in
    guard let tokenRange = Range(match.range, in: value) else { return nil }
    return String(value[tokenRange])
  }
}

private func workReplacingRegexMatches(
  in value: String,
  pattern: String,
  transform: (String) -> String
) -> String {
  guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
    return value
  }
  let nsValue = value as NSString
  let matches = regex.matches(in: value, range: NSRange(location: 0, length: nsValue.length))
  guard !matches.isEmpty else { return value }
  var result = ""
  var cursor = 0
  for match in matches {
    let range = match.range
    if range.location > cursor {
      result += nsValue.substring(with: NSRange(location: cursor, length: range.location - cursor))
    }
    result += transform(nsValue.substring(with: range))
    cursor = range.location + range.length
  }
  if cursor < nsValue.length {
    result += nsValue.substring(from: cursor)
  }
  return result
}

/// Progressive-disclosure tiers for the new-chat header. The screen picks one
/// from the measured height left for the scrollable header after the pinned
/// lane picker and the (growable) composer have taken their space — never from
/// keyboard notifications, so composer growth and the keyboard collapse the
/// header the same way.
enum WorkNewChatHeaderTier: Int, Comparable {
  /// Nothing but the pinned rows fit.
  case hidden = 0
  /// Action chips only.
  case minimal = 1
  /// Action chips + usage carousel.
  case compact = 2
  /// Word-mark, tagline, chips, usage carousel.
  case full = 3

  static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }

  var showsBranding: Bool { self == .full }
  var showsUsageCarousel: Bool { self >= .compact }
  var showsActionChips: Bool { self >= .minimal }

  /// Minimum scroll-area height each tier needs, richest first.
  private static let thresholds: [(tier: Self, minHeight: CGFloat)] = [
    (.full, 300),
    (.compact, 190),
    (.minimal, 96),
  ]

  /// Extra height required to step *up* a tier, so revealing content that then
  /// re-consumes the height cannot flip the tier back and forth.
  private static let hysteresis: CGFloat = 24

  static func resolve(available: CGFloat, current: Self) -> Self {
    for entry in thresholds {
      let bound = entry.tier > current ? entry.minHeight + hysteresis : entry.minHeight
      if available >= bound { return entry.tier }
    }
    return .hidden
  }
}

/// Full-screen "Start a new conversation" composer. Mirrors the desktop welcome screen: big ADE word-mark,
/// one-line tagline, a minimal workspace pill users can change inline, and a
/// prominent composer anchored at the bottom. Sending fires the host create
/// call and immediately pushes the new session route on top of the current
/// navigation path so the screen flows straight into the live chat instead
/// of bouncing back to the sidebar.
struct WorkNewChatScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject var machineFleet: MachineFleet
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  /// Where a start this page runs gets its machine (`WorkPhoneLaunchSource`).
  @Environment(\.workPhoneLaunchSource) var phoneLaunchSource

  let lanes: [LaneSummary]
  let preferredLaneId: String?
  /// Project scope for the per-project Chat/CLI interface preference. Captured at
  /// construction (the screen is pushed for the active project) so it is stable
  /// while shown.
  let activeProjectId: String?
  let activeProjectRootPath: String?
  let onStarted: @MainActor (AgentChatSessionSummary, String, Bool, String?, [AgentChatFileRef]) async -> Void
  let onCliStarted: @MainActor (TerminalSessionSummary) async -> Void
  let onChatImported: @MainActor (AgentChatSessionSummary) async -> Void
  let onRefreshLanes: @MainActor () async -> Void
  /// A new chat into an auto-created lane went through the host-owned launch:
  /// open the chat (session id = launch id) right away; the host is still
  /// setting the lane up.
  let onLaunchStarted: @MainActor (ChatLaunchSnapshot) async -> Void
  /// A chat started on ADE Cloud: open its page (its launch id), which shows
  /// the setup steps and becomes the chat once its computer runs it.
  let onCloudLaunchStarted: @MainActor (String) async -> Void

  @State var selectedLaneId: String = ""
  @ObservedObject var cloudLaunches = AccountCloudLaunchStore.shared
  @ObservedObject var cloudStore = AccountCloudStore.shared
  /// The machine the chat starts on. Nil = the primary (focused) machine.
  @State var selectedMachineKey: String?
  /// Mac picked for a new cloud lane (`CloudComputerSegment`); Linux each time the screen opens.
  @State private var cloudMac = false
  /// The Linux size a new cloud lane asks for (`CloudComputerSegment`), Small each time the screen opens.
  @State private var cloudSizeId = cloudDefaultStartSizeId
  /// The person chose `cloudSizeId` in the menu: the start says `picked`, so
  /// the server keeps it as chosen.
  @State private var cloudSizePicked = false
  /// The New computer sheet is open. Held here, not in the pill, so an
  /// iPhone Duo unfold that draws the pill again keeps it open.
  @State private var cloudComputerMenuOpen = false
  /// That machine's lanes (namespaced ids), when it is not the primary one.
  @State private var remoteLanes: [LaneSummary] = []
  @State private var remoteLanesLoading = false
  /// Set when the chosen model has no account on the chosen machine.
  @State private var machineModelHint: String?
  @State var provider: String = "claude"
  @State var modelId: String = "claude-sonnet-5"
  @State var busy: Bool = false
  @State var errorMessage: String?
  @State private var modelPickerPresented = false
  /// The DAEX Free Models sheet the first message of a DAEX Cloud chat opened.
  @State private var cloudFreeModelsAsk: WorkCloudFreeModelsAsk?
  /// The page is on a display with a vertical edge bar (see `body`).
  @State private var displayHasEdgeRail = false
  @State var runtimeMode: String = "full-auto"
  @State var reasoningEffort: String = ""
  @State var codexFastMode: Bool = false
  /// The account's Fast permission, from the host's launch defaults. False
  /// leaves the picker's toggle disabled; this screen never edits the account.
  @State private var fastModeAllowed: Bool = false
  /// Copilot's context tier and Auto profile for the chat about to be created.
  @State var copilotContextTier: String = "default"
  @State var copilotAutoTier: String? = nil
  /// The catalog option the picker handed us, kept so fast-tier support is read
  /// from the live host-advertised model (its `serviceTiers`) rather than
  /// re-derived from the curated iOS catalog — which can miss a freshly
  /// advertised fast model and wrongly hide the toggle.
  @State var selectedModelOption: WorkModelOption?
  /// The connected machine's saved Custom harnesses
  /// (`account.getMachineInventory`). Empty against a host that does not
  /// advertise the action, which hides the picker's Custom section.
  @State private var harnessPresets: [SyncMachineInventoryPreset] = []
  /// The Custom harness the next launch runs under, when the user picked one
  /// from the Custom section. Cleared by any manual model choice.
  @State var selectedPreset: SyncMachineInventoryPreset?
  /// The selected provider's real accounts on the chosen machine, from the
  /// account commands (Claude and Codex only). Not the machine inventory's
  /// sign-in rows: those include a provider's own logins (OpenCode's Anthropic,
  /// OpenAI…), which no launch can switch to.
  @State private var launchAccountState = WorkLaunchAccountState()
  /// The account the next launch runs on; nil = the machine picks its default.
  @State var selectedLaunchAccountId: String?
  /// Issues the next launch starts with, from the menu's issue-context section.
  @State var launchIssues: [WorkLaunchIssue] = []
  @State private var linearIssuePickerPresented = false
  @State private var githubIssuePickerPresented = false
  /// The preset id the persisted composer preference last sent with. Resolved
  /// against the connected machine's list once it arrives, then dropped, so a
  /// relaunch keeps the harness the user chose instead of silently falling back
  /// to the machine's default sign-in.
  @State private var restoredPresetId: String?
  @State var sessionMode: WorkNewSessionMode = .chat
  /// Pricing v3's CLI start notice while it is up, and the launch waiting on its answer.
  @State var cliPriceNotice: String?
  @State var cliPriceChoice: CheckedContinuation<WorkNewSessionMode?, Never>?
  @State var shellLaunchBusy: Bool = false
  @State private var queuedShellLaneIds = Set<String>()
  @State private var usageRefreshRevision = 0
  /// Progressive header collapse driven by the measured height left for the
  /// scroll area, not by keyboard notifications, so a grown composer collapses
  /// the header exactly like the keyboard does.
  @State private var headerTier: WorkNewChatHeaderTier = .full
  /// Full scroll-view height and the floating controls' height; the header
  /// tier is chosen from what is left between them.
  @State private var scrollAreaHeight: CGFloat = 0
  @State private var bottomControlsHeight: CGFloat = 0
  /// Word-mark + action chips, as laid out.
  @State private var headerContentHeight: CGFloat = 0
  /// Composer keyboard focus, hoisted out of the composer bar so presenting the
  /// lane sheet can park it and restore it on dismiss (mirrors
  /// `HubComposerDrawer`'s destination-picker focus restore).
  @State private var composerFocused: Bool = false
  @State private var composerFocusedBeforeLaneSheet: Bool = false
  /// Where "New lane" starts ("from origin/main"), read the first time the
  /// lane sheet opens, never on page load.
  @State private var newLaneStartDetail: String?
  @State private var newLaneStartDetailRequested = false
  /// The selection the screen opened on, so the host's launch defaults only
  /// replace it while the user has not picked anything here yet.
  private let openingSelection: WorkComposerPreferences.Selection
  @State private var hostLaunchDefaultsChecked = false
  /// A newer version of the composer's model the chosen machine runs
  /// (ADE-300), and that machine's models, read with it. Only suggested:
  /// ADE never changes the model itself.
  @State private var modelUpgrade: WorkModelUpgrade?
  @State private var modelUpgradeAvailable: [String] = []
  /// An older version picked by hand: its pair is turned down once the
  /// machine's list is read (`refreshModelUpgrade`).
  @State private var modelUpgradeHandPicked: String?
  @State private var modelUpgradeHandPickedScope: String?
  /// The machine and mode the offer was read for (`modelUpgradeScope`): a
  /// suggestion from one list never shows, or switches, on another.
  @State private var modelUpgradeReadScope: String?
  /// The free model ADE started this chat on because nothing is signed in on
  /// the chosen machine. ADE chose it, not the person, so it is never saved as
  /// the remembered model; any pick here clears it.
  @State private var freeDefaultSelection: WorkComposerPreferences.Selection?
  /// The person picked a model or a harness on this page.
  @State private var modelPickedByPerson = false
  /// The chosen machine's free-models answer, and the free model it would
  /// start on (for the "Use a free model" action beside the account hint).
  @State private var freeModelsStatus: WorkFreeModelsStatus?
  @State private var freeDefaultModelId: String?
  /// Tells the page when a machine's free models were read again.
  @ObservedObject private var freeModelsStore = WorkFreeModelsStatusStore.shared

  init(
    lanes: [LaneSummary],
    preferredLaneId: String?,
    activeProjectId: String?,
    activeProjectRootPath: String?,
    onStarted: @escaping @MainActor (AgentChatSessionSummary, String, Bool, String?, [AgentChatFileRef]) async -> Void,
    onCliStarted: @escaping @MainActor (TerminalSessionSummary) async -> Void,
    onChatImported: @escaping @MainActor (AgentChatSessionSummary) async -> Void = { _ in },
    onRefreshLanes: @escaping @MainActor () async -> Void,
    onLaunchStarted: @escaping @MainActor (ChatLaunchSnapshot) async -> Void = { _ in },
    // Required: a host that drops it would clear the composer and open nothing.
    onCloudLaunchStarted: @escaping @MainActor (String) async -> Void
  ) {
    self.lanes = lanes
    self.preferredLaneId = preferredLaneId
    self.activeProjectId = activeProjectId
    self.activeProjectRootPath = activeProjectRootPath
    self.onStarted = onStarted
    self.onCliStarted = onCliStarted
    self.onChatImported = onChatImported
    self.onRefreshLanes = onRefreshLanes
    self.onLaunchStarted = onLaunchStarted
    self.onCloudLaunchStarted = onCloudLaunchStarted
    // Restore the last-used model + access mode so a fresh New Chat screen opens
    // on the user's most recent choices. Seeding the @State initial values here
    // (rather than assigning in onAppear) avoids the provider/model onChange
    // handlers firing and resetting runtimeMode back to the provider default.
    var restoredProvider = "claude"
    var restoredModelId = "claude-sonnet-5"
    if let saved = WorkComposerPreferences.load() {
      restoredProvider = saved.provider
      restoredModelId = saved.modelId
      _provider = State(initialValue: saved.provider)
      _modelId = State(initialValue: saved.modelId)
      _runtimeMode = State(initialValue: saved.runtimeMode)
      _reasoningEffort = State(initialValue: saved.reasoningEffort)
      _codexFastMode = State(initialValue: saved.codexFastMode)
      _restoredPresetId = State(initialValue: saved.presetId)
    }
    // Restore the last explicitly chosen Chat/CLI interface for this project so
    // the choice survives app restarts, project switches, and launching a
    // session. Seeding the initial @State here (not onAppear) keeps the
    // sessionMode onChange from firing and resetting runtimeMode to the provider
    // default. A stored CLI choice is only honored when the restored model can
    // actually run in CLI; otherwise the session opens on chat WITHOUT rewriting
    // the stored preference (a later switcher tap overwrites it).
    _sessionMode = State(initialValue: WorkNewSessionModePreferences.resolvedMode(
      stored: WorkNewSessionModePreferences.load(projectId: activeProjectId),
      modelId: restoredModelId,
      provider: restoredProvider
    ))
    let saved = WorkComposerPreferences.load()
    openingSelection = WorkComposerPreferences.Selection(
      provider: restoredProvider,
      modelId: restoredModelId,
      runtimeMode: saved?.runtimeMode ?? workDefaultRuntimeMode(provider: restoredProvider),
      reasoningEffort: saved?.reasoningEffort ?? "",
      codexFastMode: saved?.codexFastMode ?? false
    )
  }

  /// Open a new chat on what this machine used last, from any client. Only a
  /// chat on the focused machine, and only before the user picks anything here.
  @MainActor
  private func applyHostLaunchDefaults() async {
    guard !hostLaunchDefaultsChecked else { return }
    hostLaunchDefaultsChecked = true
    // Permission is independent of whether the launch defaults apply to this
    // composer (CLI mode, another machine, a preset, a changed selection).
    fastModeAllowed = await syncService.getFastModeEnabled()
    guard let defaults = await syncService.fetchChatLaunchDefaults() else { return }
    guard sessionMode == .chat, selectedMachineKey == nil, composerSelection == openingSelection else { return }
    // A persisted Custom harness is the user's own last choice and outranks the
    // machine's launch defaults. Hold the defaults until that preset has been
    // resolved or proven gone (which clears `restoredPresetId`), so the two
    // async loads cannot fight over the composer.
    guard restoredPresetId == nil else { return }
    selectedModelOption = nil
    provider = workNormalizedChatProvider(defaults.provider)
    modelId = defaults.modelId
    reasoningEffort = defaults.reasoningEffort ?? ""
    copilotContextTier = workCopilotContextTier(defaults.copilotContextTier)
    copilotAutoTier = defaults.copilotAutoTier
    // Fast is opt-in per chat. The host's launch defaults no longer carry it,
    // and an older host that still does must not seed it here.
    codexFastMode = false
    fastModeAllowed = defaults.fastModeAllowed ?? fastModeAllowed
    let mode = workRuntimeMode(
      provider: defaults.provider,
      interactionMode: defaults.interactionMode,
      permissionMode: defaults.permissionMode,
      claudePermissionMode: defaults.claudePermissionMode,
      codexConfigSource: defaults.codexConfigSource,
      codexApprovalPolicy: defaults.codexApprovalPolicy,
      codexSandbox: defaults.codexSandbox,
      opencodePermissionMode: defaults.opencodePermissionMode,
      cursorModeId: defaults.cursorModeId,
      droidPermissionMode: defaults.droidPermissionMode,
      musePermissionMode: defaults.musePermissionMode,
      copilotPermissionMode: defaults.copilotPermissionMode,
      devinPermissionMode: defaults.devinPermissionMode
    )
    runtimeMode = mode.isEmpty ? workDefaultRuntimeMode(provider: provider) : mode
    checkModelOnMachine()
  }

  /// The live composer selection. Persisted as the app-wide "last used" choice
  /// whenever it changes (see `.onChange` in `body`) so the next New Chat —
  /// chat or CLI — restores it.
  var composerSelection: WorkComposerPreferences.Selection {
    WorkComposerPreferences.Selection(
      provider: provider,
      modelId: modelId,
      runtimeMode: runtimeMode,
      reasoningEffort: reasoningEffort,
      codexFastMode: codexFastMode,
      presetId: selectedPreset?.id
    )
  }

  /// Whether the synthetic "New lane" entry is the current selection.
  var isAutoCreateLane: Bool {
    selectedLaneId == workAutoCreateLaneSentinelId
  }

  /// Whether the chat starts on ADE Cloud (through the account server).
  var isCloudSelected: Bool { selectedMachineKey == ADECloudMachine.id }

  /// What DAEX Cloud's pick means for this start (`NewChatCloudPick`).
  var cloudPick: NewChatCloudPick {
    NewChatCloudPick(
      isCloud: isCloudSelected,
      isNewLane: isAutoCreateLane,
      cli: sessionMode == .cli,
      provider: provider,
      mac: $cloudMac,
      sizeId: $cloudSizeId,
      sizePicked: $cloudSizePicked,
      menuOpen: $cloudComputerMenuOpen,
      cloudStore: cloudStore,
      cloudLaunches: cloudLaunches
    )
  }

  /// The model ADE Cloud runs, from the server's catalog.
  var cloudProviderEntry: CloudCatalogProvider? {
    cloudLaunches.catalog?.providers.first { $0.provider == provider }
  }

  /// Where a chat on this cloud lane starts, when that is known without a
  /// wake; nil when its computer must wake first (the start's page does it).
  func cloudLaneRouteWithoutWake(_ lane: LaneSummary) -> CloudLaneChatRoute? {
    let parsed = workParseRemoteLaneId(lane.id)
    return syncService.routeNewChatToCloudLaneWithoutWake(
      fleetKey: parsed?.machineKey,
      laneId: parsed?.laneId ?? lane.id,
      laneName: lane.name,
      origin: cloudLaneOrigin
    )
  }

  /// Wakes the cloud lane's computer and answers its checkout; the first
  /// step of a start on a sleeping cloud lane.
  func wakeCloudLaneComputer(_ lane: LaneSummary) -> @MainActor () async -> CloudLaneChatRoute {
    let parsed = workParseRemoteLaneId(lane.id)
    let origin = cloudLaneOrigin
    let syncService = syncService
    return {
      await syncService.routeNewChatToCloudLane(
        fleetKey: parsed?.machineKey,
        laneId: parsed?.laneId ?? lane.id,
        laneName: lane.name,
        origin: origin
      )
    }
  }

  private var cloudLaneOrigin: String? {
    syncService.activeAccountProjectForCloud.map { "\($0.host)/\($0.owner)/\($0.name)".lowercased() }
  }

  /// Fast on ADE Cloud is the catalog model's own flag, never this
  /// computer's Fast setting: the cloud computer runs it, not this one.
  var cloudModelRunsFast: Bool {
    cloudProviderEntry?.models.contains { $0.id == modelId && $0.fast } == true
  }

  /// The footnote under the composer while ADE Cloud is picked: why it
  /// can't start work now, what a model that signs in on the desktop needs,
  /// or that only a Small still runs at 0 credits. `warns` draws it orange.
  private var cloudFootnote: (text: String, warns: Bool)? {
    guard isCloudSelected else { return nil }
    let pick = cloudPick
    if let refusal = cloudStore.startRefusal(pick.startSize) { return (refusal, true) }
    if let refusal = pick.sendRefusal { return (refusal, true) }
    if let entry = cloudProviderEntry, entry.remoteSignIn == "desktop" {
      // The desktop's sign-in already reached ADE Cloud: nothing to do.
      return ("Uses your \(entry.label) sign-in from \(Brand.name) desktop.", false)
    }
    if cloudLaunches.catalog != nil, cloudProviderEntry?.models.contains(where: { $0.id == modelId }) != true {
      return ("Pick a model \(Brand.cloudName) runs.", false)
    }
    if let line = cloudStore.account.flatMap(cloudSmallStillRunsLine) { return (line, true) }
    return nil
  }

  /// The lanes of the chosen machine. A focused cloud lane computer exists
  /// for its one lane: its main checkout is only the clone that lane came
  /// from, so it is left out (the desktop's rule, `crossMachineLanes.ts`).
  var visibleLanes: [LaneSummary] {
    guard selectedMachineKey == nil else { return remoteLanes }
    return focusedIsCloudComputer ? lanes.filter { $0.laneType != "primary" } : lanes
  }

  private var focusedIsCloudComputer: Bool {
    syncService.isCloudFleetKey(syncService.focusedMachineKey)
  }

  private var defaultNewSessionLane: LaneSummary? {
    if let preferredLaneId, let lane = visibleLanes.first(where: { $0.id == preferredLaneId }) {
      return lane
    }
    // A cloud lane computer has no main checkout listed: its own lane.
    return workNewChatPrimaryLane(visibleLanes) ?? (focusedIsCloudComputer && selectedMachineKey == nil ? visibleLanes.first : nil)
  }

  private var selectedConcreteLane: LaneSummary? {
    guard !isAutoCreateLane else { return nil }
    return visibleLanes.first(where: { $0.id == selectedLaneId })
  }

  private var machineOptions: [WorkNewChatMachineOption] {
    workNewChatMachineOptions(syncService: syncService, fleet: machineFleet)
  }

  private var selectedMachineOption: WorkNewChatMachineOption {
    let options = machineOptions
    return options.first { $0.machineKey == selectedMachineKey } ?? options[0]
  }

  /// The chosen machine's checkout of the focused repository (nil = primary).
  var selectedRemoteRepo: WorkRemoteMachineRepo? {
    selectedMachineKey.flatMap { syncService.remoteLaneRepo(machineKey: $0) }
  }

  /// ADE Cloud takes files through the account server, so it needs no
  /// connected machine; any other target stages them on its machine.
  private var attachmentsAvailable: Bool {
    isCloudSelected || syncService.supportsViewerRemoteAction("chat.saveTempAttachment")
  }

  var canUploadAttachments: Bool {
    isCloudSelected || (attachmentsAvailable && syncService.connectionState == .connected)
  }

  /// Fast mode only applies to in-app chat sessions on fast-tier models. The
  /// picker owns the control, but launch still gates the submitted value on the
  /// resolved session interface and model support.
  var fastModeSupported: Bool {
    guard sessionMode == .chat else { return false }
    if let option = selectedModelOption,
       workModelIdsEquivalent(option.id, modelId),
       option.supportsServiceTier("fast") {
      return true
    }
    return workComposerSupportsFastMode(modelId: modelId, provider: provider)
  }

  var body: some View {
    screenBody
      // Pricing v3: starting an agent CLI on a DAEX Cloud computer while ads are on.
      .confirmationDialog(
        cliPriceNotice ?? "",
        isPresented: Binding(get: { cliPriceNotice != nil }, set: { if !$0 { resolveCliPriceNotice(nil) } }),
        titleVisibility: .visible
      ) {
        Button(CloudAdPriceWords.openAsChat) { resolveCliPriceNotice(.chat) }
        Button(CloudAdPriceWords.startCli) { resolveCliPriceNotice(.cli) }
      }
      // A screen closed while the notice is up starts nothing, and the waiting submit returns.
      .onDisappear { resolveCliPriceNotice(nil) }
  }

  /// Answers the CLI start notice: chat, CLI, or nil (dismissed: nothing starts).
  private func resolveCliPriceNotice(_ mode: WorkNewSessionMode?) {
    let choice = cliPriceChoice
    cliPriceChoice = nil
    cliPriceNotice = nil
    choice?.resume(returning: mode)
  }

  /// The CLI start notice is due: a person starts an agent CLI on a DAEX Cloud
  /// computer while ads are on. The CLI uses the full price. Never
  /// for an agent's or an automation's CLI: only this composer asks.
  var cliPriceNoticeText: String? {
    guard sessionMode == .cli, isCloudSelected || syncService.isCloudFleetKey(selectedMachineKey ?? syncService.focusedMachineKey) else { return nil }
    return CloudAdPriceWords(AccountCloudStore.shared.account)?.cliStartNotice
  }

  /// Pricing v3: the opening message a person sent here is that new chat's
  /// proof, like a message from its composer (`noteAdProofSent`), when the
  /// chat runs on a DAEX Cloud computer. Only where this screen sends the
  /// opener itself: an opener left for the chat screen counts there.
  func noteOpeningMessageSent(chatId: String, machineKey: String? = nil) {
    cloudNoteOpeningMessageSent(machineKey: machineKey ?? selectedMachineKey ?? syncService.focusedMachineKey, chatId: chatId, sync: syncService)
  }

  private var screenBody: some View {
    // The header scrolls edge to edge; the lane bubble and the composer float
    // over it in a bottom safe-area inset that draws no background of its own,
    // so nothing paints an opaque band behind the floating controls.
    ScrollView {
      // Outer stack is unspaced so the collapsed carousel below contributes
      // neither height nor inter-item spacing.
      VStack(spacing: 0) {
        VStack(spacing: 18) {
          if headerTier.showsBranding {
            brandMark
          }

          if headerTier.showsActionChips {
            sessionActionChips
          }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerContentHeight = $0 }

        // The carousel stays mounted at every tier and collapses to nothing
        // when the tier hides it: it owns `@State` stats behind a
        // `.task(id:)`, so removing it from the tree would refetch and flash
        // an empty card every time the header tier stepped back up.
        WorkUsageActivityCarousel(refreshRevision: usageRefreshRevision, maxHeight: usagePanelMaxHeight)
          .environmentObject(syncService)
          .padding(.top, usageCarouselTopPadding)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxHeight: headerTier.showsUsageCarousel ? nil : 0)
          .clipped()
          .opacity(headerTier.showsUsageCarousel ? 1 : 0)
          .allowsHitTesting(headerTier.showsUsageCarousel)
          .accessibilityHidden(!headerTier.showsUsageCarousel)
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 16)
      .padding(.top, headerTier.showsBranding ? 12 : 8)
      .padding(.bottom, 16)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.interactively)
    .refreshable {
      await MobileUsageQuotaStore.shared.load(using: syncService, refresh: true)
      usageRefreshRevision &+= 1
    }
    .animation(.smooth(duration: 0.2), value: headerTier)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 8) {
        // Pinned: the lane picker must stay reachable no matter how tall the
        // composer grows or whether the keyboard is up.
        // Left-aligned in one row, on the prompt box's own left edge.
        laneSelector
          .padding(.horizontal, 10)

        if let choice = cloudPick.choice {
          CloudComputerLine(choice: choice)
            .padding(.horizontal, 14)
            .animation(.snappy(duration: 0.2), value: cloudSizeId)
            .animation(.snappy(duration: 0.2), value: cloudMac)
        }

        if let cloudFootnote {
          Text(cloudFootnote.text)
            .font(.caption)
            .foregroundStyle(cloudFootnote.warns ? ADEColor.warning : ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .adeInspectable("Work.NewChat.CloudFootnote")
          if let account = cloudStore.account, cloudAdsLetSmallRun(account, size: cloudPick.startSize) {
            CloudTurnOnAdsButton()
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 14)
          }
        }

        launchSelectionRow

        if let errorMessage {
          Text(errorMessage)
            .font(.caption)
            .foregroundStyle(ADEColor.danger)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(ADEKit.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(ADEKit.edge, lineWidth: 0.75))
            .padding(.horizontal, 20)
        }

        VStack(spacing: 0) {
          if let upgrade = shownModelUpgrade {
            // A tab on the prompt box, inset from its sides.
            WorkModelUpgradeStrip(
              upgrade: upgrade,
              isBusy: busy,
              onSwitch: { switchToNewerModelVersion(upgrade) },
              onDismiss: {
                WorkModelUpgradeMemory.dismiss(upgrade)
                modelUpgrade = nil
              }
            )
            .padding(.horizontal, 26)
            .transition(.opacity)
          }
          composerBar
        }
      }
      .animation(.smooth(duration: 0.2), value: shownModelUpgrade)
      .padding(.bottom, 4)
      // Held landscape on the Duo, the prompt box's bottom lines up with the
      // edge bar's last capsule.
      .duoEdgeBarAlignedBottom(contentBottomPadding: 4)
      .onGeometryChange(for: CGFloat.self) { proxy in
        proxy.size.height
      } action: { height in
        bottomControlsHeight = height
        applyHeaderHeight()
      }
    }
    // Measured outside the inset, so this is the full height the page has;
    // the floating controls' own height is subtracted in `applyHeaderHeight`.
    .onGeometryChange(for: CGFloat.self) { proxy in
      proxy.size.height
    } action: { height in
      scrollAreaHeight = height
      applyHeaderHeight()
    }
    .adeScreenBackground()
    .adeNavigationGlass()
    .navigationTitle("")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .adeRootTabBarHidden()
    .adeAnalyticsScreen(.workNewChat)
    // On a display whose bar runs down a curved edge (the Duo's closed outer
    // display), the system back button lands in that strip beside the prompt
    // box; Back belongs at the top. Every other phone keeps the system button.
    .onGeometryChange(for: Bool.self) { proxy in
      workDisplayHasEdgeRail(proxy)
    } action: { hasRail in
      if displayHasEdgeRail != hasRail { displayHasEdgeRail = hasRail }
    }
    .navigationBarBackButtonHidden(displayHasEdgeRail)
    .modifier(WorkNewChatTopBackButton(shown: displayHasEdgeRail) { dismiss() })
    .toolbar {
      // The busy spinner rides beside the switcher, in the same item: a
      // trailing item declared only while busy left an empty glass circle
      // over the composer when it went away (the edge bar does not drop a
      // removed item), and an always-declared empty one draws the circle too.
      ToolbarItem(placement: .principal) {
        WorkSessionTypeSwitcher(selection: $sessionMode, onUserSelect: { mode in
          WorkNewSessionModePreferences.save(mode, projectId: activeProjectId)
        })
        .overlay(alignment: .trailing) {
          if busy {
            ProgressView()
              .controlSize(.small)
              .offset(x: 28)
          }
        }
      }
    }
    .onAppear {
      // A sign-in or key may have changed since the last read: DAEX Cloud's next load reads them again.
      cloudLaunches.signInsMayHaveChanged()
      // No computer of the person's own serves this project: start on ADE Cloud.
      if selectedMachineKey == nil, workNewChatPrefersCloud(syncService: syncService) {
        selectMachine(workNewChatCloudOption())
        // Opened from a lane of the focused cloud computer: that lane stays picked.
        if focusedIsCloudComputer, let preferredLaneId, let key = syncService.focusedMachineKey {
          let ids = [preferredLaneId, workRemoteLaneId(machineKey: key, laneId: preferredLaneId)]
          if let id = ids.first(where: { id in remoteLanes.contains { $0.id == id } }) { selectedLaneId = id }
        }
      }
      // A lane of another machine opens the page on that machine.
      if selectedMachineKey == nil,
         let preferredLaneId,
         let remote = workParseRemoteLaneId(preferredLaneId),
         remote.machineKey != syncService.focusedMachineKey {
        selectedMachineKey = remote.machineKey
        selectedLaneId = preferredLaneId
        Task { await loadRemoteLanes(keepSelection: true) }
      }
      if selectedLaneId.isEmpty {
        selectedLaneId = defaultNewSessionLane?.id ?? ""
      }
      #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("-adePreviewFocusComposer") {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { composerFocused = true }
      }
      #endif
      if runtimeMode.isEmpty {
        runtimeMode = workDefaultRuntimeMode(provider: provider)
      }
    }
    .onChange(of: composerSelection) { _, newValue in
      // Persist the full selection without deriving one setting from another.
      // A free model ADE picked is not the person's choice: never remember it,
      // also after a change to another setting such as the access mode.
      guard !isOnFreeDefault else { return }
      WorkComposerPreferences.save(newValue)
    }
    // A machine with nothing signed in starts the chat on a free model.
    .task(id: freeDefaultTaskKey) { await applyFreeDefaultIfNeeded() }
    .onChange(of: sessionMode) { _, mode in
      guard mode == .cli else { return }
      // The CLI start records Linear links only. A GitHub choice made in chat
      // mode must not ride the prompt with no session link behind it.
      launchIssues.removeAll { issue in
        if case .github = issue { return true }
        return false
      }
    }
    .onChange(of: launchAccountProvider) { _, _ in
      // An id belongs to one provider. The read failure path may keep a valid
      // same-provider pick, but a provider switch must never forward the old id
      // (the host would treat it as an explicit choice and skip Smart balance).
      selectedLaunchAccountId = nil
    }
    .task { await applyHostLaunchDefaults() }
    // "A newer version is out" for the composer's model on the chosen machine.
    .modifier(WorkModelUpgradeRefreshTask(key: modelUpgradeTaskKey) { await refreshModelUpgrade() })
    .task(id: launchAccountsTaskKey) { await loadLaunchAccounts() }
    .cloudComputerMenuSheet(isPresented: $cloudComputerMenuOpen, choice: cloudPick.choice)
    .workCloudFreeModelsAsk($cloudFreeModelsAsk)
    .sheet(isPresented: $linearIssuePickerPresented) {
      WorkLinearIssuePickerSheet(syncService: syncService, onPick: addLinearLaunchIssue)
    }
    .sheet(isPresented: $githubIssuePickerPresented) {
      WorkGitHubIssuePickerSheet(syncService: syncService, onPick: addGitHubLaunchIssue)
    }
    .sheet(isPresented: $modelPickerPresented) {
      WorkModelPickerSheet(
        currentModelId: modelId,
        currentProvider: provider,
        currentReasoningEffort: reasoningEffort,
        currentCodexFastMode: codexFastMode,
        // On ADE Cloud the catalog's flag decides at the start, not this computer's setting.
        fastModeAllowed: isCloudSelected ? true : fastModeAllowed,
        cursorAvailabilityMode: sessionMode == .cli ? .cli : .chat,
        lanes: visibleLanes,
        // Custom harnesses are the connected host's own; another machine's list
        // (or ADE Cloud) would offer a preset this launch cannot resolve.
        harnessPresets: selectedMachineKey == nil ? harnessPresets : [],
        isBusy: false,
        onSelectPreset: { preset in
          modelPickedByPerson = true
          freeDefaultSelection = nil
          selectedPreset = preset
          selectedModelOption = nil
          modelId = preset.model
          provider = sessionMode == .chat
            ? workNormalizedChatProvider(preset.harness)
            : preset.harness
          if !reasoningEffort.isEmpty { reasoningEffort = "" }
          if codexFastMode { codexFastMode = false }
          machineModelHint = nil
        },
        selectedPresetId: selectedPreset?.id,
        currentCopilotContextTier: copilotContextTier,
        currentCopilotAutoTier: copilotAutoTier,
        onSelectCopilotTiers: { context, auto in
          copilotContextTier = context
          copilotAutoTier = auto
        },
        // ADE Cloud lists its own models; an empty list until it arrives, never
        // the connected machine's.
        cloudCatalog: isCloudSelected ? (cloudLaunches.catalog ?? .pending) : nil,
        // Free models are read and downloaded on the chosen machine only.
        freeModelsMachine: selectedMachineHost.map { WorkFreeModelsMachine.host($0) } ?? .unreachable,
        onSelect: { option, pickedReasoning, runtimeProvider, pickedFastMode in
          modelPickedByPerson = true
          // An older version picked by hand turns its newer-version pair down.
          // The picker also reports effort and Fast changes on the current
          // model; those are not a pick and decline nothing.
          if option.id != modelId
            || ((pickedReasoning ?? "") == reasoningEffort && pickedFastMode == codexFastMode) {
            noteModelHandPicked(option.id)
          }
          freeDefaultSelection = nil
          selectedPreset = nil
          selectedModelOption = option
          modelId = option.id
          provider = sessionMode == .chat
            ? workNormalizedChatProvider(runtimeProvider)
            : workResolveCliProvider(for: option.id, provider: runtimeProvider) ?? runtimeProvider
          let nextReasoning = pickedReasoning ?? ""
          if nextReasoning != reasoningEffort { reasoningEffort = nextReasoning }
          if pickedFastMode != codexFastMode { codexFastMode = pickedFastMode }
        }
      )
    }
    .task(id: syncService.focusedHostInventoryMachineKey ?? "") {
      await loadHarnessPresets()
    }
  }

  /// The chosen machine's connection: the primary one, or the roster
  /// connection to another machine. Nil for ADE Cloud and for a machine the
  /// phone has no connection to.
  private var selectedMachineHost: ProviderAccountsHost? {
    guard !isCloudSelected else { return nil }
    guard let selectedMachineKey else { return syncService }
    return machineFleet.connection(for: selectedMachineKey)
  }

  private var freeDefaultTaskKey: String {
    let phase = selectedMachineKey
      .flatMap { machineFleet.connection(for: $0) }
      .map { String(describing: $0.phase) }
      ?? String(describing: syncService.connectionState)
    // A new free list (OpenCode finished downloading), a sign-in on this
    // machine and the end of a launch all run the free default again.
    // The machine itself, too: the primary connection can move to another one.
    let host = selectedMachineHost
    let machine = host.map { WorkFreeModelsStatusStore.key(for: $0) } ?? (isCloudSelected ? "cloud" : "none")
    let generation = host.map { freeModelsStore.generation(for: $0) } ?? 0
    // DAEX Cloud: the account's answer arriving (sign-ins, the model list) runs it again.
    let cloud = isCloudSelected ? (cloudFreeDefaultModelId ?? "-") : ""
    return "\(machine)|\(phase)|\(sessionMode)|\(generation)|\(busy)|\(cloud)"
  }

  /// DAEX Cloud's free default for a new chat (`NewChatCloudPick.freeDefaultModelId`), while DAEX Cloud is picked.
  private var cloudFreeDefaultModelId: String? {
    isCloudSelected ? NewChatCloudPick.freeDefaultModelId(cloudStore: cloudStore, cloudLaunches: cloudLaunches) : nil
  }

  /// Nothing signed in on the chosen machine: start on its free default (the
  /// manifest's preferred free model it lists, else its first), unless the
  /// person already picked something here. A machine with a provider signed
  /// in, or an older one, leaves the page as it always was, and takes back a
  /// free model ADE chose for another machine.
  @MainActor
  private func applyFreeDefaultIfNeeded() async {
    guard let host = selectedMachineHost else {
      freeModelsStatus = nil
      freeDefaultModelId = nil
      // DAEX Cloud with nothing on the account to run a chat: its free default.
      if let pick = cloudFreeDefaultModelId {
        guard takesFreeDefault(pick) else { return }
        let selection = freeModelSelection(pick)
        freeDefaultSelection = selection
        applyFreeModelSelection(selection)
        return
      }
      revertFreeDefaultUnlessBusy()
      return
    }
    let status = await WorkFreeModelsStatusStore.shared.status(for: host)
    guard !Task.isCancelled else { return }
    freeModelsStatus = status
    guard let status, status.nothingSignedIn else {
      freeDefaultModelId = nil
      revertFreeDefaultUnlessBusy()
      return
    }
    // A launch reads the composer, so nothing changes while one runs, and the
    // free list is not read either. The task runs again when it ends.
    guard !busy else { return }
    let pick = await workFreeDefaultModelId(on: host, status: status)
    guard !Task.isCancelled else { return }
    freeDefaultModelId = pick
    // This machine has no free model to start on.
    guard let pick else {
      revertFreeDefaultUnlessBusy()
      return
    }
    guard takesFreeDefault(pick) else { return }
    let selection = freeModelSelection(pick)
    // Set before the fields change, so the save on change sees it.
    freeDefaultSelection = selection
    applyFreeModelSelection(selection)
  }

  /// The free default's rule, shared with the Hub (`NewChatCloudPick.takesFreeDefault`).
  private func takesFreeDefault(_ pick: String) -> Bool {
    NewChatCloudPick.takesFreeDefault(
      pick, modelId: modelId, onFreeDefault: isOnFreeDefault, pickedByPerson: modelPickedByPerson,
      hasHarness: selectedPreset != nil, busy: busy, sessionMode: sessionMode
    )
  }

  // MARK: Newer model version (ADE-300)

  private var modelUpgradeTaskKey: String {
    [modelId, modelUpgradeMachineKey, "\(sessionMode)", selectedPreset?.id ?? ""].joined(separator: "|")
  }

  /// The machine the chat launches on, by its key: the chosen one, else the
  /// focused one, so a focus that moves to another host reads that host's list.
  private var modelUpgradeMachineKey: String {
    selectedMachineKey ?? syncService.focusedMachineKey ?? "primary"
  }

  /// ADE Cloud starts chats only in Chat mode: no suggestion for a CLI start there.
  private var modelUpgradeSupported: Bool {
    !(isCloudSelected && sessionMode == .cli)
  }

  /// The machine (the primary one, another, ADE Cloud) and mode the
  /// composer launches on now.
  private var modelUpgradeScope: String {
    "\(modelUpgradeMachineKey)|\(isCloudSelected ? "cloud" : "local")|\(sessionMode)"
  }

  /// The suggestion while the composer is still on the older version, read
  /// from the list of the machine and mode it launches on now.
  private var shownModelUpgrade: WorkModelUpgrade? {
    guard modelUpgradeSupported, let modelUpgrade, modelUpgrade.fromModelId == modelId, selectedPreset == nil,
          modelUpgradeReadScope == modelUpgradeScope else { return nil }
    return modelUpgrade
  }

  /// Reads the chosen machine's models and suggests the newest version of
  /// the composer's model it runs, unless that pair was turned down. Chat
  /// and CLI alike: the CLI launches with the composer's model too.
  @MainActor
  private func refreshModelUpgrade() async {
    let from = modelId
    let scope = modelUpgradeScope
    guard modelUpgradeSupported, selectedPreset == nil, workModelNewerVersionName(from) != nil else {
      modelUpgrade = nil
      return
    }
    guard let available = await modelUpgradeCandidates(), !Task.isCancelled,
          modelId == from, modelUpgradeScope == scope else {
      if !Task.isCancelled { modelUpgrade = nil }
      return
    }
    modelUpgradeAvailable = available
    if let picked = modelUpgradeHandPicked {
      if picked != from || modelUpgradeHandPickedScope != scope {
        // Another model or machine since the pick: it no longer answers this one.
        modelUpgradeHandPicked = nil
      } else if WorkModelUpgradeMemory.notePicked(from, available: available) {
        // Kept until a newer version is listed and the answer recorded.
        modelUpgradeHandPicked = nil
      }
    }
    modelUpgrade = WorkModelUpgradeMemory.suggestion(for: from, available: available)
    modelUpgradeReadScope = scope
  }

  /// A model picked by hand: when it is an older version, its pair is turned
  /// down, now if it is the one the strip offers for, else once the list is read.
  private func noteModelHandPicked(_ pickedId: String) {
    guard workModelNewerVersionName(pickedId) != nil else {
      modelUpgradeHandPicked = nil
      return
    }
    if let shown = shownModelUpgrade, shown.fromModelId == pickedId {
      WorkModelUpgradeMemory.dismiss(shown)
      modelUpgrade = nil
      modelUpgradeHandPicked = nil
    } else {
      modelUpgradeHandPicked = pickedId
      modelUpgradeHandPickedScope = modelUpgradeScope
    }
  }

  /// The models the chosen machine runs, from its own list. Nil for another
  /// machine: the phone holds no list for it, so nothing is suggested there.
  @MainActor
  private func modelUpgradeCandidates() async -> [String]? {
    if isCloudSelected {
      await cloudLaunches.loadCatalogIfNeeded(using: syncService)
      return cloudProviderEntry?.models.map(\.id)
    }
    guard selectedMachineKey == nil,
          let catalog = try? await syncService.getChatModelCatalog(mode: "cached") else { return nil }
    return workAvailableCatalogModelIds(catalog, mode: sessionMode == .cli ? .cli : .chat)
  }

  /// Switch: the same change a pick in the picker makes.
  private func switchToNewerModelVersion(_ upgrade: WorkModelUpgrade) {
    guard !busy, modelId == upgrade.fromModelId, shownModelUpgrade == upgrade else { return }
    modelPickedByPerson = true
    modelUpgradeHandPicked = nil
    // A saved Custom harness still loading must not land over the switch.
    restoredPresetId = nil
    freeDefaultSelection = nil
    selectedPreset = nil
    selectedModelOption = nil
    modelId = upgrade.toModelId
    // Keep the thinking level when the newer version has it, read from the
    // list the successor came from: ADE Cloud's, or the machine's.
    if !reasoningEffort.isEmpty {
      if isCloudSelected {
        if let cloudModel = cloudProviderEntry?.models.first(where: { $0.id == upgrade.toModelId }),
           !cloudModel.reasoningTiers.contains(reasoningEffort) {
          reasoningEffort = cloudModel.defaultReasoningEffort ?? ""
        }
      } else if let entry = WorkModelMentionDirectory.shared.entry(for: upgrade.toModelId),
                !entry.reasoningTiers.isEmpty, !entry.reasoningTiers.contains(reasoningEffort) {
        reasoningEffort = entry.defaultEffort ?? ""
      }
    }
    modelUpgrade = nil
  }

  /// A free model's composer selection: OpenCode, its default mode, no effort.
  private func freeModelSelection(_ id: String) -> WorkComposerPreferences.Selection {
    WorkComposerPreferences.Selection(
      provider: "opencode",
      modelId: id,
      runtimeMode: workDefaultRuntimeMode(provider: "opencode"),
      reasoningEffort: "",
      codexFastMode: false
    )
  }

  /// Before a DAEX Cloud send: the DAEX Free Models question when the
  /// message is the first on one (`NewChatCloudPick.askFreeModelsIfNeeded`).
  /// A no moves the composer to OpenCode Zen's free model, as the person's
  /// pick. False: send nothing (the draft stays), with the sentence if any.
  @MainActor
  func askCloudFreeModelsIfNeeded() async -> Bool {
    let name = cloudProviderEntry?.models.first { $0.id == modelId }?.displayName ?? modelId
    busy = true
    let answer = await NewChatCloudPick.askFreeModelsIfNeeded(
      modelId: modelId, modelName: name, cloudStore: cloudStore, cloudLaunches: cloudLaunches, into: $cloudFreeModelsAsk
    )
    busy = false
    switch answer {
    case .send:
      return true
    case .sendOn(let zen):
      modelPickedByPerson = true
      freeDefaultSelection = nil
      selectedPreset = nil
      applyFreeModelSelection(freeModelSelection(zen))
      return true
    case .stop(let message):
      if let message { errorMessage = message }
      return false
    }
  }

  private func applyFreeModelSelection(_ selection: WorkComposerPreferences.Selection) {
    selectedModelOption = nil
    provider = selection.provider
    modelId = selection.modelId
    runtimeMode = selection.runtimeMode
    reasoningEffort = selection.reasoningEffort
    codexFastMode = selection.codexFastMode
    machineModelHint = nil
  }

  /// The composer still runs the free model ADE chose. Another setting (the
  /// access mode) can change; the model stays ADE's choice until the person
  /// picks a model or a harness, which clears `freeDefaultSelection`.
  var isOnFreeDefault: Bool {
    guard let freeDefaultSelection, selectedPreset == nil else { return false }
    return provider == freeDefaultSelection.provider && modelId == freeDefaultSelection.modelId
  }

  /// Puts back what the page opened on when the free model ADE chose no
  /// longer applies (another machine, no machine, someone signed in).
  private func revertFreeDefault() {
    guard isOnFreeDefault else {
      freeDefaultSelection = nil
      return
    }
    freeDefaultSelection = nil
    provider = openingSelection.provider
    modelId = openingSelection.modelId
    runtimeMode = openingSelection.runtimeMode
    reasoningEffort = openingSelection.reasoningEffort
    codexFastMode = openingSelection.codexFastMode
    checkModelOnMachine()
  }

  /// A launch reads the composer: the revert waits until it ends.
  private func revertFreeDefaultUnlessBusy() {
    guard !busy else { return }
    revertFreeDefault()
  }

  /// A brand-new person whose chosen model has no account here: the hint
  /// offers the machine's free model instead.
  private var freeModelOfferId: String? {
    guard freeModelsStatus?.isNewPerson == true, sessionMode == .chat,
          let freeDefaultModelId, !workIsFreeModel(modelId) else { return nil }
    return freeDefaultModelId
  }

  private func useFreeModel(_ id: String) {
    // A launch in progress keeps the model it started with.
    guard !busy else { return }
    modelPickedByPerson = true
    freeDefaultSelection = nil
    selectedPreset = nil
    applyFreeModelSelection(freeModelSelection(id))
  }

  @ViewBuilder
  private var brandMark: some View {
    Image("BrandMark")
      .resizable()
      .renderingMode(.original)
      .interpolation(.high)
      .aspectRatio(contentMode: .fit)
      .frame(width: 88, height: 88)
    .padding(.top, 0)
    .accessibilityLabel(Brand.name)
  }

  @ViewBuilder
  private var laneSelector: some View {
    VStack(alignment: .leading, spacing: 6) {
      // Neither pill may be `fixedSize()`: the machine name and the lane name
      // + branch are user data, and an ideal width larger than the screen
      // made the whole page — usage card and composer included — lay out
      // wider than the viewport until some later interaction forced a
      // relayout. The machine pill keeps its width; the lane pill absorbs the
      // squeeze and its own label truncates, or (large text) starts a row of
      // its own. A new lane on DAEX Cloud joins the computer to the machine
      // pill (`WorkNewChatMachineDropdown`'s `computer`).
      WorkPillWrapLayout(wrapsBeforeCutting: dynamicTypeSize.isAccessibilitySize) {
        WorkNewChatMachineDropdown(
          options: machineOptions,
          selected: selectedMachineOption,
          onSelect: selectMachine,
          computer: cloudPick.choice
        )
        .disabled(busy)
        if remoteLanesLoading {
          ProgressView().controlSize(.small)
        } else {
          WorkLanePickerDropdown(
            lanes: visibleLanes,
            selectedLaneId: $selectedLaneId,
            onMenuPresentationChange: handleLaneSheetPresentation,
            floatingGlass: true,
            newLaneStartDetail: newLaneStartDetail
          )
        }
      }
      // A hard clamp: however wide the pills' ideal sizes are, the row reports
      // the container's width, so nothing above it can grow.
      .frame(maxWidth: .infinity, alignment: .leading)
      if let machineModelHint {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Text(machineModelHint)
            .font(.caption)
            .foregroundStyle(ADEColor.warning)
            .lineLimit(2)
          if let freeId = freeModelOfferId {
            Button("Use a free model") { useFreeModel(freeId) }
              .font(.caption.weight(.semibold))
              .foregroundStyle(ADEColor.accent)
              .buttonStyle(.plain)
              .fixedSize()
              .disabled(busy)
              .accessibilityIdentifier("Work.NewChat.UseFreeModel")
          }
        }
        .padding(.horizontal, 4)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// A new machine: its lanes and accounts. A machine that is not connected is
  /// reconnected; its lanes load once it is live.
  private func selectMachine(_ option: WorkNewChatMachineOption) {
    // A send in flight has already read its machine, account and issues.
    guard !busy else { return }
    errorMessage = nil
    guard option.machineKey != selectedMachineKey else { return }
    selectedMachineKey = option.machineKey
    // The account id and issue links name things on the previous machine;
    // neither may ride along to the next launch.
    selectedLaunchAccountId = nil
    launchIssues.removeAll()
    launchAccountState.clear()
    let keepsAutoCreate = isAutoCreateLane
    if option.isCloud {
      // ADE Cloud: a new cloud lane by default, or one of the project's
      // cloud lanes. Its models come from the server's catalog.
      selectedPreset = nil
      remoteLanes = workNewChatCloudLanes(
        listed: syncService.cloudLanesForActiveProject(),
        focusedCloudKey: focusedIsCloudComputer ? syncService.focusedMachineKey : nil,
        focusedLanes: lanes
      )
      selectedLaneId = workAutoCreateLaneSentinelId
      machineModelHint = nil
      Task {
        await cloudLaunches.loadCatalogIfNeeded(using: syncService)
        pickCloudModelIfNeeded()
      }
      return
    }
    if option.machineKey == nil {
      remoteLanes = []
      selectedLaneId = keepsAutoCreate ? workAutoCreateLaneSentinelId : (workNewChatPrimaryLane(lanes)?.id ?? "")
    } else {
      // A saved Custom harness resolves against the machine that owns its key
      // and sign-in. Another machine's picker hides presets for exactly that
      // reason, so a selection made on the primary host must not ride along.
      selectedPreset = nil
      selectedLaneId = keepsAutoCreate ? workAutoCreateLaneSentinelId : ""
      Task { await loadRemoteLanes(keepSelection: keepsAutoCreate) }
    }
    checkModelOnMachine()
  }

  /// Keeps the model on one ADE Cloud runs: the last cloud pick, else the
  /// catalog's default.
  private func pickCloudModelIfNeeded() {
    guard isCloudSelected, cloudProviderEntry?.models.contains(where: { $0.id == modelId }) != true,
          let pick = cloudLaunches.defaultModel() else { return }
    provider = pick.provider
    modelId = pick.modelId
    reasoningEffort = ""
    codexFastMode = false
  }

  @MainActor
  private func loadRemoteLanes(keepSelection: Bool) async {
    guard let key = selectedMachineKey, key != ADECloudMachine.id else { return }
    remoteLanesLoading = true
    defer { remoteLanesLoading = false }
    // A machine that is not connected is connected now (a pick reconnects it).
    let live = await machineFleet.connect(machineKey: key)
    guard selectedMachineKey == key else { return }
    guard let repo = syncService.remoteLaneRepo(machineKey: key) else {
      errorMessage = "That machine has no checkout of this project."
      return
    }
    guard live else {
      errorMessage = "Can’t reach \(repo.machineName) right now."
      return
    }
    do {
      let snapshots = try await syncService.fetchRemoteLaneSnapshots(
        repo: repo,
        timeoutNanoseconds: LaneRemoteMachinesModel.readTimeoutNanoseconds
      )
      guard selectedMachineKey == key else { return }
      remoteLanes = snapshots.map(\.lane).filter { $0.archivedAt == nil }
      if !keepSelection || !remoteLanes.contains(where: { $0.id == selectedLaneId }) && !isAutoCreateLane {
        selectedLaneId = workNewChatPrimaryLane(remoteLanes)?.id ?? ""
      }
    } catch {
      guard selectedMachineKey == key else { return }
      errorMessage = "Can’t read \(repo.machineName)’s lanes: \(error.localizedDescription)"
    }
  }

  /// The connected machine's saved Custom harnesses. Silent on any failure:
  /// a host that does not advertise the action, or is offline, simply shows no
  /// Custom section.
  @MainActor
  private func loadHarnessPresets() async {
    guard syncService.supportsRemoteAction("account.getMachineInventory"),
          let machineKey = syncService.focusedHostInventoryMachineKey,
          !machineKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      harnessPresets = []
      return
    }
    do {
      let detail = try await syncService.fetchMachineInventory(machineKey: machineKey)
      harnessPresets = detail.presets
      resolveRestoredPreset()
      if let selectedPreset, !detail.presets.contains(where: { $0.id == selectedPreset.id }) {
        self.selectedPreset = nil
      }
    } catch {
      harnessPresets = []
    }
  }

  /// The account provider the chosen model runs on, when that provider keeps
  /// real accounts. A Custom harness names its own sign-in, so it has no account
  /// to pick.
  private var launchAccountProvider: ProviderAccountProvider? {
    guard selectedPreset == nil else { return nil }
    guard let cliProvider = workResolveCliProvider(for: modelId, provider: provider) else { return nil }
    return ProviderAccountProvider(rawValue: cliProvider.lowercased())
  }

  /// The signed-in accounts the chosen machine can run this model on. The
  /// choice appears when there is a real one: more than one, or one that is
  /// not the machine's default.
  private var launchAccountChoices: [ProviderAccount] {
    launchAccountState.choices
  }

  private var selectedLaunchAccount: ProviderAccount? {
    guard let selectedLaunchAccountId else { return nil }
    return launchAccountChoices.first { $0.id == selectedLaunchAccountId }
  }

  private var launchAccountsScope: String {
    WorkLaunchAccountState.scope(
      provider: launchAccountProvider,
      machineKey: selectedMachineKey
    )
  }

  private var launchAccountsTaskKey: String {
    let hostPhase = selectedMachineKey
      .flatMap { machineFleet.connection(for: $0) }
      .map { String(describing: $0.phase) } ?? "none"
    return "\(launchAccountsScope)|\(hostPhase)"
  }

  /// Adds a picked issue to the launch, once per issue. Split out of the
  /// sheet closures so the screen's modifier chain stays checkable.
  private func addLinearLaunchIssue(_ issue: NormalizedLinearIssue) {
    let picked = WorkLaunchIssue.linear(issue)
    if !launchIssues.contains(where: { $0.id == picked.id }) {
      launchIssues.append(picked)
    }
    linearIssuePickerPresented = false
  }

  private func addGitHubLaunchIssue(_ issue: GitHubIssueRow, repo: GitHubRepoRefDTO) {
    let picked = WorkLaunchIssue.github(issue, owner: repo.owner, repo: repo.name)
    if !launchIssues.contains(where: { $0.id == picked.id }) {
      launchIssues.append(picked)
    }
    githubIssuePickerPresented = false
  }

  /// The chosen machine's real accounts for the model's provider. Read from the
  /// account commands, not the machine inventory: the inventory also lists a
  /// provider's own CLI logins (OpenCode's Anthropic, OpenAI…), which are not
  /// accounts any launch can switch to.
  @MainActor
  private func loadLaunchAccounts() async {
    await launchAccountState.load(
      provider: launchAccountProvider,
      machineKey: selectedMachineKey,
      machineFleet: machineFleet,
      syncService: syncService
    )
    guard !launchAccountState.error,
          launchAccountState.loadedScope == launchAccountsScope else { return }
    // A pick that is no longer a choice (signed out, or now the only working
    // login, which is the machine default) is dropped, so the Account row and
    // pill always name what the launch sends.
    if let selectedLaunchAccountId,
       !launchAccountChoices.contains(where: { $0.id == selectedLaunchAccountId }) {
      self.selectedLaunchAccountId = nil
    }
  }

  /// A new-chat issue row calls a host attach command, not just the tracker
  /// reader. An older host that can list Linear/GitHub cannot record the link,
  /// so the row must be absent rather than silently pretend it worked.
  /// On DAEX Cloud the issues ride the first message
  /// (`contextAttachments`), and the chat's computer links them; Linear reads
  /// through the account when no computer answers for the project.
  private var canAttachLinearLaunchIssue: Bool {
    if isCloudSelected { return true }
    return selectedMachineKey == nil
      && syncService.canInvokeRemoteAction("lanes.attachLinearIssueToSession")
  }

  private var canAttachGitHubLaunchIssue: Bool {
    guard sessionMode == .chat else { return false }
    if isCloudSelected { return true }
    return selectedMachineKey == nil
      && syncService.canInvokeRemoteAction("lanes.attachGitHubIssueToSession")
  }

  /// GitHub issues are read through this phone's computer for the project:
  /// on DAEX Cloud with none online, the menu says so.
  private var cloudGitHubIssuesNeedComputer: Bool {
    isCloudSelected && sessionMode == .chat && !githubIssuesAvailable
  }

  private var githubIssuesAvailable: Bool {
    // The issue pickers read the focused machine's project. A chat on another
    // machine would show that machine's repo, so the phone offers no issue
    // context there until its pickers are machine-scoped.
    guard canAttachGitHubLaunchIssue,
          syncService.supportsGitHubIssuesPane,
          let projectId = activeProjectId
    else { return false }
    return syncService.githubIssuesMenuProjectIds.contains(projectId)
  }

  /// What the next launch carries beyond the lane and the prompt: the account
  /// it runs on and the issues it starts with. Only the picks that are set draw
  /// a pill; the controls themselves live in the composer's ⋯ menu.
  @ViewBuilder
  private var launchSelectionRow: some View {
    if selectedLaunchAccount != nil || !launchIssues.isEmpty {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          if let account = selectedLaunchAccount {
            Button {
              selectedLaunchAccountId = nil
            } label: {
              launchOptionPill(systemImage: "person.crop.circle", title: account.displayName)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Account: \(account.displayName)")
            .accessibilityHint("Removes the pick; the machine's default account is used.")
            .accessibilityIdentifier("Work.NewChat.Account")
          }
          ForEach(launchIssues) { issue in
            Button {
              launchIssues.removeAll { $0.id == issue.id }
            } label: {
              launchOptionPill(systemImage: issue.symbolName, title: issue.identifier)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(issue.providerLabel) issue \(issue.identifier)")
          }
        }
        .padding(.horizontal, 10)
      }
    }
  }

  /// The account the launch runs on, as one row that opens a submenu: the
  /// full email addresses would otherwise fill the ⋯ menu.
  @ViewBuilder
  private var launchAccountMenu: some View {
    let accounts = launchAccountChoices
    // ADE Cloud signs its computer in with your logins; there is no machine
    // account list to pick from.
    if !isCloudSelected, launchAccountState.error || !accounts.isEmpty {
      Section {
        ADEMenu {
          Button {
            selectedLaunchAccountId = nil
          } label: {
            launchMenuRow(
              "Machine default",
              subtitle: "Picked by the machine",
              checked: selectedLaunchAccountId == nil
            )
          }
          Section {
            if let failure = launchAccountState.failure {
              if failure == .retryable {
                Button {
                  Task { await loadLaunchAccounts() }
                } label: {
                  Label("Couldn't load accounts. Retry", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("Work.NewChat.AccountRetry")
              } else {
                Text("Accounts aren't available on this machine.")
              }
            } else {
              ForEach(accounts) { account in
                Button {
                  selectedLaunchAccountId = account.id
                } label: {
                  launchAccountMenuRow(account, checked: selectedLaunchAccount?.id == account.id)
                }
              }
            }
          }
        } label: {
          Label {
            Text("Account")
            Text(selectedLaunchAccount?.displayName ?? "Machine default")
          } icon: {
            Image(systemName: "person.crop.circle")
          }
        }
        .accessibilityIdentifier("Work.NewChat.AccountMenu")
      }
    }
  }

  /// The launch options, drawn by the composer's ⋯ menu: which account the run
  /// starts on, and the issues it starts with.
  @ViewBuilder
  private var launchOptionsMenu: some View {
    launchAccountMenu
    WorkLaunchIssueMenuSection(
      linearAvailable: canAttachLinearLaunchIssue && syncService.linearConnected,
      githubAvailable: githubIssuesAvailable,
      githubNeedsComputer: cloudGitHubIssuesNeedComputer,
      issues: $launchIssues,
      identifierPrefix: "Work.NewChat",
      onPickLinear: { linearIssuePickerPresented = true },
      onPickGitHub: { githubIssuePickerPresented = true }
    )
  }

  @ViewBuilder
  private func launchMenuRow(_ title: String, subtitle: String? = nil, checked: Bool) -> some View {
    if checked {
      Label(title, systemImage: "checkmark")
    } else {
      Text(title)
    }
    if let subtitle { Text(subtitle) }
  }

  /// An email reads as its name with the domain beneath it, so a long
  /// address no longer wraps mid-word in a narrow menu.
  private func launchAccountMenuRow(_ account: ProviderAccount, checked: Bool) -> some View {
    let (title, domain) = account.menuNameParts
    var details = [domain].compactMap { $0 }
    if account.isDefault { details.append("machine default") }
    return launchMenuRow(
      title,
      subtitle: details.isEmpty ? nil : details.joined(separator: " · "),
      checked: checked
    )
  }

  private func launchOptionPill(systemImage: String, title: String) -> some View {
    HStack(spacing: 5) {
      Image(systemName: systemImage)
        .font(.system(size: 11, weight: .semibold))
      Text(title)
        .font(.system(size: 12, weight: .semibold))
        .lineLimit(1)
    }
    .foregroundStyle(ADEColor.textSecondary)
    .padding(.horizontal, 11)
    .frame(minHeight: 30)
    .adeKitPill()
  }

  /// Re-adopt the harness the last send ran under, once the machine's list
  /// proves the preset still exists and is bound. A manual pick already made
  /// while the fetch was in flight wins, and a preset only belongs to the
  /// primary host — the picker hides them for any other machine for the same
  /// reason.
  @MainActor
  private func resolveRestoredPreset() {
    guard selectedMachineKey == nil,
          selectedPreset == nil,
          selectedModelOption == nil,
          let restoredPresetId else { return }
    self.restoredPresetId = nil
    guard let preset = harnessPresets.first(where: { $0.id == restoredPresetId && $0.bound }) else { return }
    selectedPreset = preset
    modelId = preset.model
    provider = sessionMode == .chat
      ? workNormalizedChatProvider(preset.harness)
      : preset.harness
    machineModelHint = nil
  }

  /// The chosen model needs an account on the chosen machine. When that
  /// machine has none for the model's provider, pick its first provider's
  /// default model and say so.
  private func checkModelOnMachine() {
    machineModelHint = nil
    // A free model needs no account: it runs in the machine's OpenCode.
    if workIsFreeModel(modelId) { return }
    let machineName = selectedMachineOption.name
    let mode: WorkCursorAvailabilityMode = sessionMode == .cli ? .cli : .chat
    switch workNewChatModelCheck(
      machineKey: selectedMachineKey ?? syncService.focusedMachineKey,
      provider: provider,
      mode: mode
    ) {
    case .fits:
      return
    case .noAccount:
      machineModelHint = "\(machineName) has no account for this model."
    case .fallback(let fallbackModelId, let fallbackProvider):
      let previous = prettyNewChatModelName(modelId)
      // The machine cannot run the preset's model; a preset whose model no
      // longer matches must not ride along with the launch.
      selectedPreset = nil
      selectedModelOption = nil
      modelId = fallbackModelId
      provider = sessionMode == .chat ? workNormalizedChatProvider(fallbackProvider) : fallbackProvider
      machineModelHint = "\(machineName) has no account for \(previous). Using \(prettyNewChatModelName(fallbackModelId))."
    }
  }

  /// Parks composer focus while the lane sheet is up and restores it after the
  /// sheet has finished dismissing, so the flow stays continuous (same pattern
  /// as HubComposerDrawer's destination picker) — but only if it had focus.
  private func handleLaneSheetPresentation(_ presented: Bool) {
    if presented {
      composerFocusedBeforeLaneSheet = composerFocused
      composerFocused = false
      loadNewLaneStartDetailIfNeeded()
    } else if composerFocusedBeforeLaneSheet {
      composerFocusedBeforeLaneSheet = false
      composerFocused = true
    }
  }

  /// The project's new-lane start, read once per page and only while the host
  /// answers. A slow answer never drops the connection: the line is a hint.
  private func loadNewLaneStartDetailIfNeeded() {
    guard !newLaneStartDetailRequested, syncService.canSendLiveRequests() else { return }
    newLaneStartDetailRequested = true
    Task { @MainActor in
      let snapshot = try? await syncService.loadNewLaneDefaults(
        targetProjectId: activeProjectId,
        targetProjectRootPath: activeProjectRootPath,
        disconnectOnTimeout: false
      )
      if let snapshot {
        newLaneStartDetail = workNewLaneStartDetail(snapshot)
      } else {
        // Ask again on the next open.
        newLaneStartDetailRequested = false
      }
    }
  }

  /// Gap above the usage carousel. Matches what the old `VStack(spacing: 14)`
  /// plus its 2pt top padding produced: 16pt below whatever precedes it, 2pt
  /// when it is the only header content, nothing at all when it is collapsed.
  private var usageCarouselTopPadding: CGFloat {
    guard headerTier.showsUsageCarousel else { return 0 }
    // The chips row only renders for a concrete lane, so key off what is
    // actually drawn rather than off the tier flag alone.
    let chipsRendered = headerTier.showsActionChips && selectedConcreteLane != nil
    return (headerTier.showsBranding || chipsRendered) ? 16 : 2
  }

  /// The page never scrolls: the usage panel gets exactly the height left
  /// between the header and the floating lane bubble (content taller than that
  /// scrolls inside the panel), so the panel can no longer run under the
  /// bubble. Nil until the page has been measured.
  private var usagePanelMaxHeight: CGFloat? {
    guard scrollAreaHeight > 0, bottomControlsHeight > 0 else { return nil }
    let pagePadding: CGFloat = (headerTier.showsBranding ? 12 : 8) + 16
    let remaining = scrollAreaHeight - bottomControlsHeight - headerContentHeight
      - usageCarouselTopPadding - pagePadding - 1
    return max(120, remaining)
  }

  /// Steps the header tier from the height left above the floating controls,
  /// with a small deadband so freeing height by hiding content cannot
  /// immediately re-show it and start an oscillation.
  private func applyHeaderHeight() {
    let available = scrollAreaHeight - bottomControlsHeight
    guard scrollAreaHeight > 0, available > 0 else { return }
    let next = WorkNewChatHeaderTier.resolve(available: available, current: headerTier)
    if next != headerTier { headerTier = next }
  }

  /// Shell and Import session, as quiet neutral pills (desktop's launch-shelf
  /// ghost buttons). Only offered for a concrete lane — both act on an
  /// existing worktree.
  @ViewBuilder
  private var sessionActionChips: some View {
    if selectedMachineKey == nil, let lane = selectedConcreteLane {
      let chipsDisabled = busy || shellLaunchBusy
      let shellQueued = queuedShellLaneIds.contains(lane.id)
      let shellDisabled = chipsDisabled || shellQueued
      HStack(spacing: 8) {
        Button {
          Task { await launchShell(in: lane) }
        } label: {
          shellSessionAffordance(isBusy: shellLaunchBusy, isQueued: shellQueued, disabled: shellDisabled)
        }
        .buttonStyle(.plain)
        .disabled(shellDisabled)

        NavigationLink {
          WorkImportSessionScreen(
            lane: lane,
            lanes: visibleLanes,
            onCliImported: onCliStarted,
            onChatImported: onChatImported
          )
          .environmentObject(syncService)
        } label: {
          importSessionAffordance(disabled: chipsDisabled)
        }
        .buttonStyle(.plain)
        .disabled(chipsDisabled)
      }
    }
  }

  private func quietChip(
    systemImage: String?,
    title: String,
    disabled: Bool,
    showsProgress: Bool = false
  ) -> some View {
    HStack(spacing: 6) {
      if showsProgress {
        ProgressView()
          .controlSize(.mini)
      } else if let systemImage {
        Image(systemName: systemImage)
          .font(.system(size: 12, weight: .medium))
      }
      Text(title)
        .font(.system(size: 13, weight: .medium))
    }
    .foregroundStyle(ADEColor.textSecondary)
    .padding(.horizontal, 12)
    .frame(minHeight: 32)
    .background(ADEKit.track, in: Capsule(style: .continuous))
    .contentShape(Capsule(style: .continuous))
    .opacity(disabled && !showsProgress ? 0.5 : 1)
    .frame(minHeight: 44)
  }

  private func shellSessionAffordance(isBusy: Bool, isQueued: Bool, disabled: Bool) -> some View {
    quietChip(
      systemImage: isQueued ? "clock.badge.checkmark" : "terminal",
      title: isBusy ? "Starting shell" : (isQueued ? "Shell queued" : "Shell"),
      disabled: disabled,
      showsProgress: isBusy
    )
    .accessibilityLabel(isBusy ? "Starting shell" : (isQueued ? "Shell queued" : "Open shell"))
  }

  private func importSessionAffordance(disabled: Bool) -> some View {
    quietChip(systemImage: "square.and.arrow.down", title: "Import session", disabled: disabled)
  }

  @ViewBuilder
  private var composerBar: some View {
    WorkNewChatComposerBar(
      draftScopeProjectId: activeProjectId,
      draftScopeProjectRootPath: activeProjectRootPath,
      sessionMode: sessionMode,
      provider: $provider,
      modelId: modelId,
      modelName: selectedPreset?.name ?? prettyNewChatModelName(modelId),
      modelBrandKey: modelBrandKey,
      preset: selectedPreset,
      busy: busy,
      // Send stays off while ADE Cloud can't take this start (the web's rule).
      canStart: !busy && !shellLaunchBusy && (isAutoCreateLane || !selectedLaneId.isEmpty) && !modelId.isEmpty && cloudPick.sendRefusal == nil,
      attachmentsAvailable: attachmentsAvailable,
      canUploadAttachments: canUploadAttachments,
      runtimeMode: $runtimeMode,
      reasoningEffort: $reasoningEffort,
      codexFastMode: $codexFastMode,
      fastModeAllowed: isCloudSelected ? cloudModelRunsFast : fastModeAllowed,
      composerFocused: $composerFocused,
      onOpenModelPicker: {
        modelPickerPresented = true
      },
      launchMenu: AnyView(launchOptionsMenu),
      onSubmit: submit(openingMessage:attachments:)
    )
  }

  private func prettyNewChatModelName(_ model: String) -> String {
    let trimmed = model.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "Model" }
    // The live host catalog names the model the same way the desktop picker
    // does ("DeepSeek V4.1 Flash"). Only when it has never been seen does the
    // label fall back to a prettified id — never the raw route.
    if let entry = WorkModelMentionDirectory.shared.entry(for: trimmed) {
      let title = entry.title.trimmingCharacters(in: .whitespacesAndNewlines)
      if !title.isEmpty { return title }
    }
    if let option = selectedModelOption, workModelIdsEquivalent(option.id, trimmed) {
      let name = option.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
      if !name.isEmpty { return name }
    }
    if let known = workKnownModelDisplayName(trimmed) {
      return known
    }
    if let pretty = workPrettyModelNameFromId(trimmed) {
      return pretty
    }
    return trimmed
  }

  /// The mark the composer's model pill wears. A gateway model (OpenCode Go's
  /// DeepSeek) is branded by its maker, not by the runtime that routes it; the
  /// catalog directory carries that resolution once the picker has loaded.
  private var modelBrandKey: String {
    if let entry = WorkModelMentionDirectory.shared.entry(for: modelId) {
      return entry.brandKey
    }
    return provider
  }

  @MainActor
  private func launchShell(in lane: LaneSummary) async {
    guard !busy && !shellLaunchBusy else { return }
    shellLaunchBusy = true
    errorMessage = nil
    defer { shellLaunchBusy = false }

    do {
      let scope = workShellProjectScope(
        for: lane,
        projects: syncService.projects
      )
      let result = try await syncService.startShellSession(
        laneId: lane.id,
        targetProjectId: scope.projectId,
        targetProjectRootPath: scope.projectRootPath
      )
      if let session = result.session {
        await onCliStarted(session)
      } else {
        await onCliStarted(TerminalSessionSummary(
          id: result.sessionId,
          laneId: lane.id,
          laneName: lane.name,
          ptyId: result.ptyId,
          tracked: true,
          pinned: false,
          manuallyNamed: nil,
          goal: nil,
          toolType: "shell",
          title: "Shell",
          status: "running",
          startedAt: workDateFormatter.string(from: Date()),
          endedAt: nil,
          exitCode: nil,
          transcriptPath: "",
          headShaStart: nil,
          headShaEnd: nil,
          lastOutputPreview: nil,
          summary: nil,
          runtimeState: "running",
          resumeCommand: nil,
          resumeMetadata: nil,
          chatIdleSinceAt: nil
        ))
      }
    } catch is QueuedRemoteCommandError {
      ADEHaptics.medium()
      queuedShellLaneIds.insert(lane.id)
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }
}

private struct WorkNewChatComposerBar: View {
  /// The project the drafts this composer opens belong to, so a draft listed
  /// or scheduled here targets the project the user is looking at.
  let draftScopeProjectId: String?
  let draftScopeProjectRootPath: String?
  let sessionMode: WorkNewSessionMode
  @Binding var provider: String
  let modelId: String
  let modelName: String
  /// The model pill's mark, resolved upstream of the gateway route.
  let modelBrandKey: String
  /// A selected Custom harness, whose own mark and accent replace the provider
  /// mark while the composer runs on it.
  let preset: SyncMachineInventoryPreset?
  let busy: Bool
  let canStart: Bool
  let attachmentsAvailable: Bool
  let canUploadAttachments: Bool
  @Binding var runtimeMode: String
  @Binding var reasoningEffort: String
  @Binding var codexFastMode: Bool
  /// The account's Fast permission; false draws the muted bolt and disables the
  /// picker's switch without offering a dead toggle.
  let fastModeAllowed: Bool
  /// Owned by the screen so the lane sheet can park and restore keyboard focus.
  @Binding var composerFocused: Bool
  let onOpenModelPicker: () -> Void
  /// Launch options the ⋯ menu draws (account, issue context), owned by the
  /// screen so the picks survive the composer's own state.
  var launchMenu: AnyView? = nil
  let onSubmit: @MainActor (String, [WorkChatInputAttachment]) async -> Bool

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var draft: String = ""
  @State private var attachments: [WorkChatInputAttachment] = []
  /// Set by a tap on an image or file pill; the tray opens that preview.
  @State private var attachmentPreviewRequest: UUID?
  @State private var presentedPicker: WorkComposerPicker?
  private let dictationTargetId = "work-new-chat-screen"

  private var canSend: Bool {
    workChatInputCanSend(
      text: draft,
      attachments: attachments,
      baseEnabled: canStart,
      canUploadAttachments: canUploadAttachments
    )
  }

  private var runtimeOptions: [WorkRuntimeModeOption] {
    workRuntimeModeOptions(provider: provider, surface: sessionMode.runtimeModeSurface)
  }

  /// The pick as this start shows and sends it (Devin's Normal is Ask in a chat).
  private var shownRuntimeMode: String {
    workRuntimeModeShown(provider: provider, mode: runtimeMode, surface: sessionMode.runtimeModeSurface)
  }

  private var placeholder: String {
    "Type to vibecode…"
  }

  @MainActor
  private func dispatch() {
    let outgoingAttachments = workChatInputReadyAttachments(attachments)
    guard canSend else { return }
    let restoredDraft = draft
    let restoredAttachments = attachments
    composerFocused = false
    draft = ""
    attachments.removeAll()
    // Drop the persisted draft synchronously — navigating into the new chat must
    // not race the 400ms autosave debounce and leave the just-sent text behind.
    WorkComposerDraftStore.clear(WorkComposerDraftStore.workNewChatKey)
    Task {
      let started = await onSubmit(restoredDraft, outgoingAttachments)
      if !started {
        draft = restoredDraft
        attachments = restoredAttachments
      }
    }
  }

  var body: some View {
    ADEPlainGlassComposer(
      text: $draft,
      isFocused: $composerFocused,
      attachments: $attachments,
      placeholder: placeholder,
      acceptsPastedImages: attachmentsAvailable,
      sendEnabled: canSend && !busy,
      sending: busy,
      dictationTargetId: dictationTargetId,
      onSend: { dispatch() },
      menu: { startDictation in
        WorkComposerOverflowButton(
          presentedPicker: $presentedPicker,
          draft: $draft,
          attachments: $attachments,
          canCompose: !busy,
          attachmentsAvailable: attachmentsAvailable,
          onDictate: startDictation,
          draftsAvailable: syncService.canInvokeRemoteAction("chat.listDrafts"),
          scheduleAvailable: syncService.canInvokeRemoteAction("chat.createDraft"),
          scope: WorkDraftScope(
            projectId: draftScopeProjectId,
            projectRootPath: draftScopeProjectRootPath
          ),
          provider: provider,
          modelId: modelId,
          runtimeMode: runtimeMode,
          extraMenuContent: launchMenu
        )
      },
      controls: {
        // No scroll: a long model name ends in "…" beside Send, never cut.
        WorkComposerControlsRow(
          provider: provider,
          modelDisplayName: modelName,
          modelBrandKey: modelBrandKey,
          preset: preset,
          reasoningEffort: reasoningEffort,
          currentMode: shownRuntimeMode,
          modeOptions: runtimeOptions,
          modeLabel: workRuntimeModeLabel(provider: provider, mode: runtimeMode, surface: sessionMode.runtimeModeSurface),
          fastModeEnabled: codexFastMode,
          fastModeAllowed: fastModeAllowed,
          onOpenModelPicker: onOpenModelPicker,
          onSelectMode: { runtimeMode = $0 }
        )
        .layoutPriority(-1)
      }
    )
    .padding(.horizontal, 10)
    .workChatAttachmentPicker(
      isPresented: $presentedPicker.isPresenting(.photos),
      attachments: $attachments,
      onDismiss: { composerFocused = true }
    )
    .workPersistedDraft($draft, key: WorkComposerDraftStore.workNewChatKey)
    .workPersistedDraftAttachments($attachments, key: WorkComposerDraftStore.workNewChatKey)
    .workChatFileAttachmentPickers(
      presentedPicker: $presentedPicker,
      attachments: $attachments,
      onDismiss: {}
    )
  }

  /// Primary foreground launch button — the compact arrow-in-circle send glyph
  /// shared with the in-session composer (desktop parity), navigating into the
  /// new live chat.
  private var foregroundSendButton: some View {
    ADEComposerSendButton(
      enabled: canSend && !busy,
      sending: busy,
      accessibilityLabelText: "Send",
      disabledAccessibilityLabel: "Enter a message to send"
    ) {
      dispatch()
    }
  }

}

/// Back as a top-leading item that stays in the top row (never moves into a
/// vertical edge bar). Only where the system back button would land there.
private struct WorkNewChatTopBackButton: ViewModifier {
  let shown: Bool
  let action: () -> Void

  func body(content: Content) -> some View {
    if !shown {
      content
    } else {
      #if compiler(>=6.4) && !ADE_IOS_SDK_27_0
      if #available(iOS 27.1, *) {
        content.toolbar {
          ToolbarItem(placement: .topBarLeading) { button }
            .axisBehavior(.horizontalOnly)
        }
      } else {
        content.toolbar {
          ToolbarItem(placement: .topBarLeading) { button }
        }
      }
      #else
      content.toolbar {
        ToolbarItem(placement: .topBarLeading) { button }
      }
      #endif
    }
  }

  private var button: some View {
    Button("Back", systemImage: "chevron.left", action: action)
      .accessibilityIdentifier("Work.NewChat.Back")
  }
}

struct WorkNewChatRoute: Hashable {
  let preferredLaneId: String?
}

/// A machine's Primary lane, else its first lane.
func workNewChatPrimaryLane(_ lanes: [LaneSummary]) -> LaneSummary? {
  lanes.first { $0.laneType == "primary" }
    ?? lanes.first { $0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "primary" }
    ?? lanes.first
}
