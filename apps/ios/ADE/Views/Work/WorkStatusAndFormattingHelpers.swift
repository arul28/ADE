import SwiftUI
import UIKit
import AVKit

/// Synthetic session-id prefix for an offline "Pending sync" chat-creation row.
/// The row rides the normal optimistic-session machinery but is non-interactive
/// (open is a no-op; only delete/cancel is allowed).
let workPendingChatCreationIdPrefix = "pending-create:"

func workIsPendingChatCreationSession(_ session: TerminalSessionSummary) -> Bool {
  session.id.hasPrefix(workPendingChatCreationIdPrefix)
}

/// The queued `chat.create` command id behind a pending-sync row, recovered
/// from the synthetic session id.
func workPendingChatCreationCommandId(_ session: TerminalSessionSummary) -> String {
  String(session.id.dropFirst(workPendingChatCreationIdPrefix.count))
}

/// Builds the optimistic row for an offline chat creation. Buckets as a running
/// chat (top of the list) and carries the user's chosen title/model/lane.
func workPendingChatCreationOptimisticSession(
  _ creation: PendingChatCreation,
  lane: LaneSummary?
) -> TerminalSessionSummary {
  TerminalSessionSummary(
    id: workPendingChatCreationIdPrefix + creation.id,
    laneId: creation.laneId,
    laneName: lane?.name ?? creation.laneId,
    ptyId: nil,
    tracked: true,
    pinned: false,
    manuallyNamed: nil,
    goal: nil,
    toolType: toolTypeForProvider(creation.provider),
    title: creation.name,
    status: "running",
    startedAt: creation.queuedAt,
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
  )
}

func isChatSession(_ session: TerminalSessionSummary) -> Bool {
  // Single source of truth for the chat-tool predicate (mirrors desktop
  // `isChatToolType`); `isWorkChatToolType` lives in WorkSessionCanonicalState.
  isWorkChatToolType(session.toolType)
}

func isStoppableRuntimeSession(_ session: TerminalSessionSummary, summary: AgentChatSessionSummary? = nil) -> Bool {
  guard !isChatSession(session) else { return false }
  let status = normalizedWorkChatSessionStatus(session: session, summary: summary)
  return isStoppableRuntimeStatus(session, status: status)
}

func isStoppableRuntimeStatus(_ session: TerminalSessionSummary, status: String) -> Bool {
  guard !isChatSession(session) else { return false }
  return status == "active" || status == "awaiting-input" || status == "idle"
}

func workSessionDeepLink(
  sessionId: String,
  laneId: String?,
  envelope: ADEDeeplinkEnvelope? = nil,
  ownership: ADEDeeplinkOwnership? = nil,
  form: ADEDeeplinkForm = .https
) -> String {
  LaneDeeplinkHelpers.sessionLink(
    sessionId: sessionId,
    laneId: laneId,
    envelope: envelope,
    ownership: ownership,
    form: form
  )
}

/// Whether the composer gates freeform typing behind a structured reply. Only a
/// live pending-input card (question / plan / permission) blocks — a bare
/// `awaiting-input` session status with no derived pending input does NOT lock
/// the composer, since that state can transiently lag after a plan is approved
/// (pending inputs clear a beat before the status does) and the user should keep
/// typing normally through it.
func workChatComposerBlocksFreeformInput(pendingInputCount: Int, sessionStatus: String) -> Bool {
  pendingInputCount > 0
}

func workChatComposerPlaceholder(pendingInputCount: Int, sessionStatus: String) -> String {
  if workChatComposerBlocksFreeformInput(pendingInputCount: pendingInputCount, sessionStatus: sessionStatus) {
    return "Answer the prompt above..."
  }
  return "Type to vibecode..."
}

func workChatComposerPlaceholder(pendingInputs: [WorkPendingInputItem], sessionStatus: String) -> String {
  if pendingInputs.count == 1,
     case .planApproval = pendingInputs[0] {
    return "Review the plan above..."
  }
  let blockingCount = pendingInputs.filter(\.blocksComposer).count
  if workChatComposerBlocksFreeformInput(pendingInputCount: blockingCount, sessionStatus: sessionStatus) {
    return "Answer the prompt above..."
  }
  return "Type to vibecode..."
}

/// What the composer may still do while a blocking pending input is open.
///
/// Three answers, not one, because they are not the same question. A pending
/// question locks TEXT and SEND — those replies have to go through the
/// structured card the runtime is awaiting — but it does NOT lock FILES.
/// Attaching while you answer is the one moment you most want it (the agent
/// just asked which of two screenshots to use), and no provider adapter carries
/// a file inside a structured answer, so a staged file rides the NEXT user turn
/// instead. Mirrors the desktop `AskQuestionComposer`, whose paperclip is gated
/// on `canAttach` rather than on the pending-input gate.
///
/// Every other reason composing is unavailable — no host, a subagent transcript
/// being read, a chat that cannot send at all — still closes attaching, because
/// those are facts about the chat rather than about the open question.
struct WorkComposerInputGate: Equatable {
  /// Typing into the main composer field.
  let canCompose: Bool
  /// Staging photos, videos, and files for the next turn.
  let canAttach: Bool
  /// Dispatching the composed message.
  let canSend: Bool
}

func workChatComposerInputGate(
  canComposeMessages: Bool,
  canSendMessages: Bool,
  sending: Bool,
  sendWillQueue: Bool,
  hasPendingInputGate: Bool
) -> WorkComposerInputGate {
  WorkComposerInputGate(
    canCompose: canComposeMessages && !hasPendingInputGate,
    canAttach: canComposeMessages,
    canSend: canSendMessages && (!sending || sendWillQueue) && !hasPendingInputGate
  )
}

/// Note shown over the composer's attach rows when files are still stageable
/// but text is locked — i.e. a blocking question is open. Says where the file
/// goes, because a live paperclip over a dead text field otherwise reads like a
/// bug. Nil whenever typing and attaching agree, which needs no explanation.
func workChatComposerAttachHint(canCompose: Bool, canAttach: Bool) -> String? {
  guard canAttach, !canCompose else { return nil }
  return "Files ride your next message"
}

func workMobileShowsToolCardInTimeline(_: WorkToolCardModel) -> Bool {
  true
}

struct WorkToolActivityPresentation: Equatable {
  let label: String
  let detail: String?
}

/// What this provider's in-thread subagents support on a phone.
///
/// There is only one capability left. Opening an in-thread subagent's
/// transcript was removed (see `handleSubagentSelection`): the phone shows the
/// subagent card — label, model, status, latest summary, result — and never
/// replaces the thread with a read-only copy of the agent's own work. Separate
/// subagent chats (`--type subagent`) are unaffected; they are full chats with
/// their own rows.
struct WorkSubagentCapability: Equatable {
  let canList: Bool

  static let none = WorkSubagentCapability(canList: false)
}

func workResolveSubagentCapability(provider: String?) -> WorkSubagentCapability {
  switch providerFamilyKey(provider ?? "") {
  case "codex", "claude", "opencode", "cursor", "droid", "factory", "muse":
    return WorkSubagentCapability(canList: true)
  default:
    return .none
  }
}

func workSubagentRunningCount(_ snapshots: [WorkSubagentSnapshot]) -> Int {
  snapshots.filter { $0.status == .running }.count
}

/// Desktop's `humanizeAgentIdentity` (chatCardPrimitives.tsx): an agent type is
/// a role, not a path or an id. Keep the last path segment, drop a trailing
/// issue/PR number, and sentence-case the words — `/ROOT/SHIP_POLL_927` reads as
/// "Ship poll", never as a shouted file path.
func workHumanizedAgentType(_ value: String?) -> String? {
  let raw = (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  guard !raw.isEmpty else { return nil }
  // `background` is a flag the roster row renders as its own chip.
  let generic: Set<String> = ["subagent", "opencode-subagent", "background"]
  guard !generic.contains(raw.lowercased()) else { return nil }
  let segments = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init)
  var tail = segments.last ?? raw
  if segments.count == 1, tail.lowercased() == "root" { return nil }
  if let match = tail.range(of: "[_\\-\\s][0-9]{2,}$", options: .regularExpression) {
    tail = String(tail[tail.startIndex..<match.lowerBound])
  }
  let words = tail.split(whereSeparator: { $0 == "_" || $0 == "-" || $0 == " " }).map(String.init)
  guard !words.isEmpty else { return nil }
  let acronyms: [String: String] = [
    "ios": "iOS", "cli": "CLI", "tui": "TUI", "ui": "UI", "ux": "UX",
    "api": "API", "ipc": "IPC", "pr": "PR", "ci": "CI", "sdk": "SDK",
    "mcp": "MCP", "db": "DB", "json": "JSON", "url": "URL", "http": "HTTP",
    "sql": "SQL", "css": "CSS", "html": "HTML", "ai": "AI", "id": "ID",
  ]
  return words.enumerated().map { index, word in
    if let acronym = acronyms[word.lowercased()] { return acronym }
    let lower = word.lowercased()
    guard index == 0 else { return lower }
    return lower.prefix(1).uppercased() + lower.dropFirst()
  }.joined(separator: " ")
}

private func workCleanSubagentName(_ value: String) -> String {
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.replacingOccurrences(
    of: #"\s*\(@agent(?:\s+[^)]+)?\)$"#,
    with: "",
    options: [.regularExpression, .caseInsensitive]
  ).trimmingCharacters(in: .whitespacesAndNewlines)
}

/// The row title, in the order a reader actually wants it: the human-chosen
/// spawn `label` (Agent tool `name`), else what the agent was asked to do, else
/// its humanized type. Type last so the title never just repeats the type chip
/// the roster row already prints next to it — desktop titles by description for
/// the same reason.
func workSubagentMeaningfulName(_ snapshot: WorkSubagentSnapshot) -> String {
  if let label = snapshot.label.map(workCleanSubagentName),
     !label.isEmpty {
    return label
  }
  let description = workCleanSubagentName(snapshot.description)
  if !description.isEmpty, description.lowercased() != "subagent" {
    return description
  }
  if let humanized = workHumanizedAgentType(snapshot.agentType) {
    return humanized
  }
  if let agentId = snapshot.agentId.map(workCleanSubagentName),
     !agentId.isEmpty {
    return agentId
  }
  return snapshot.taskId
}

func workSubagentIdentity(_ snapshot: WorkSubagentSnapshot) -> String {
  let agentId = snapshot.agentId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return agentId.isEmpty ? snapshot.taskId : agentId
}

func workSubagentTreeDepth(_ snapshot: WorkSubagentSnapshot, in snapshots: [WorkSubagentSnapshot], cap: Int = 3) -> Int {
  if let spawnDepth = snapshot.spawnDepth {
    return min(cap, max(0, spawnDepth))
  }
  var byId: [String: WorkSubagentSnapshot] = [:]
  for candidate in snapshots {
    byId[workSubagentIdentity(candidate)] = candidate
  }
  var depth = 0
  var seen = Set<String>()
  var current: WorkSubagentSnapshot? = snapshot
  while let node = current, depth < cap {
    let parentId = node.parentAgentId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if parentId.isEmpty { break }
    let id = workSubagentIdentity(node)
    if seen.contains(id) { break }
    seen.insert(id)
    guard let parent = byId[parentId], parent.taskId != node.taskId else { break }
    depth += 1
    current = parent
  }
  return depth
}

func workSubagentTreePrefix(depth: Int) -> String {
  if depth <= 0 { return "" }
  return String(repeating: "   ", count: max(0, depth - 1)) + "└ "
}

struct WorkSubagentTreeAnnotation: Equatable {
  var depth: Int
  var prefix: String
  var glyph: String
  var isLastSibling: Bool
}

/// Connector-glyph prefix matching desktop `annotateSubagentTree`: newest
/// siblings first, `├` / `└` / `│`, SDK `spawnDepth` winning over a parent walk.
func workSubagentTreeAnnotation(
  _ snapshot: WorkSubagentSnapshot,
  in snapshots: [WorkSubagentSnapshot],
  cap: Int = 3
) -> WorkSubagentTreeAnnotation {
  func identity(_ node: WorkSubagentSnapshot) -> String { workSubagentIdentity(node) }
  func parentId(_ node: WorkSubagentSnapshot) -> String? {
    let parent = node.parentAgentId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return parent.isEmpty ? nil : parent
  }
  func spawnOrder(_ node: WorkSubagentSnapshot) -> TimeInterval {
    guard let stamp = node.startedAt, let date = workParsedDate(stamp) else { return 0 }
    return date.timeIntervalSince1970
  }

  var byId: [String: WorkSubagentSnapshot] = [:]
  for node in snapshots {
    byId[identity(node)] = node
  }
  var childrenByParent: [String: [String]] = [:]
  for node in snapshots {
    if let parent = parentId(node), byId[parent] != nil, parent != identity(node) {
      childrenByParent[parent, default: []].append(identity(node))
    }
  }
  var lastChildByParent: [String: String] = [:]
  for parent in Array(childrenByParent.keys) {
    let children = (childrenByParent[parent] ?? []).sorted { left, right in
      guard let leftNode = byId[left], let rightNode = byId[right] else { return false }
      return spawnOrder(leftNode) > spawnOrder(rightNode)
    }
    childrenByParent[parent] = children
    if let last = children.last {
      lastChildByParent[parent] = last
    }
  }

  let depth = workSubagentTreeDepth(snapshot, in: snapshots, cap: cap)
  let id = identity(snapshot)
  let parent = parentId(snapshot)
  let isLastSibling = parent.flatMap { lastChildByParent[$0] } == id
  let glyph = depth <= 0 ? "" : (isLastSibling ? "└" : "├")
  var ancestorBars: [String] = []
  if depth > 0 {
    var chain: [Bool] = []
    var seen = Set<String>()
    var current: WorkSubagentSnapshot? = snapshot
    while let node = current, chain.count < depth {
      let nodeId = identity(node)
      if seen.contains(nodeId) { break }
      seen.insert(nodeId)
      guard let currentParentId = parentId(node), let parentNode = byId[currentParentId] else { break }
      chain.append(lastChildByParent[currentParentId] == nodeId)
      current = parentNode
    }
    chain.reverse()
    if chain.count > 1 {
      for index in 0..<(chain.count - 1) {
        ancestorBars.append(chain[index] ? "   " : "│  ")
      }
    }
  }
  let prefix = depth <= 0 ? "" : ancestorBars.joined() + glyph + " "
  return WorkSubagentTreeAnnotation(
    depth: depth,
    prefix: prefix,
    glyph: glyph,
    isLastSibling: depth > 0 && isLastSibling
  )
}

func workSubagentTreePrefix(_ snapshot: WorkSubagentSnapshot, in snapshots: [WorkSubagentSnapshot]) -> String {
  workSubagentTreeAnnotation(snapshot, in: snapshots).prefix
}

func workSubagentResourcePaths(_ snapshot: WorkSubagentSnapshot) -> [String] {
  var seen = Set<String>()
  var paths: [String] = []
  for link in snapshot.resourceLinks {
    let path = link.copyPath?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if path.isEmpty || seen.contains(path) { continue }
    seen.insert(path)
    paths.append(path)
  }
  return paths
}

func workSubagentSelection(from snapshot: WorkSubagentSnapshot) -> WorkSubagentSelection {
  WorkSubagentSelection(
    taskId: snapshot.taskId,
    agentId: snapshot.agentId,
    name: workSubagentMeaningfulName(snapshot),
    status: snapshot.status,
    background: snapshot.background
  )
}

func workToolActivityPresentation(tool: String, argsText: String?) -> WorkToolActivityPresentation {
  let normalized = tool.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let label: String
  if normalized.contains("grep") || normalized.contains("search") {
    label = "Grepping"
  } else if normalized.contains("read") {
    label = "Reading"
  } else if normalized.contains("write") {
    label = "Writing"
  } else if normalized.contains("edit") {
    label = "Editing"
  } else if normalized.contains("bash") || normalized.contains("shell") || normalized.contains("command") {
    label = "Running command"
  } else if normalized.contains("web") || normalized.contains("browser") {
    label = "Browsing"
  } else if normalized.contains("list") || normalized.contains("ls") {
    label = "Listing"
  } else {
    let display = toolDisplayName(tool).trimmingCharacters(in: .whitespacesAndNewlines)
    label = display.isEmpty || display == "Tool" ? "Working" : display
  }
  return WorkToolActivityPresentation(
    label: label,
    detail: workToolArgPreview(tool: tool, argsText: argsText)
  )
}

func workToolArgPreview(tool: String, argsText: String?) -> String? {
  guard let argsText else { return nil }
  let trimmed = workMaskShellCommandArgsText(tool: tool, argsText: argsText).trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return nil }

  if let object = workJSONObject(from: trimmed) {
    let keys = ["file_path", "path", "pattern", "query", "command", "cmd", "url", "status", "server", "duration"]
    for key in keys {
      if let value = object[key] as? String,
         let text = nonEmptyWorkToolArgPreview(value) {
        return text
      }
    }
  }

  let firstLine = trimmed.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? trimmed
  return nonEmptyWorkToolArgPreview(firstLine)
}

private func nonEmptyWorkToolArgPreview(_ value: String) -> String? {
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return nil }
  if trimmed.count <= 72 { return trimmed }
  return "...\(trimmed.suffix(69))"
}

func terminalSessionHasResumeTarget(_ session: TerminalSessionSummary) -> Bool {
  if session.resumeMetadata != nil {
    return true
  }
  return session.resumeCommand?
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .isEmpty == false
}

func defaultWorkChatTitle(provider: String) -> String {
  switch provider.lowercased() {
  case "codex":
    return "Codex chat"
  case "pi":
    return "Pi chat"
  case "muse":
    return "Muse chat"
  case "opencode":
    return "OpenCode chat"
  case "cursor":
    return "Cursor chat"
  default:
    return "Claude chat"
  }
}

func toolTypeForProvider(_ provider: String) -> String {
  switch provider.lowercased() {
  case "codex": return "codex-chat"
  case "pi": return "pi-chat"
  case "muse": return "muse-chat"
  case "opencode": return "opencode-chat"
  case "cursor": return "cursor"
  default: return "claude-chat"
  }
}

/// The harness's display name on a Custom harness row, mirroring
/// `HARNESS_PRESET_BODY_LABELS` in `shared/harnessPresets.ts`.
func workHarnessPresetBodyLabel(_ harness: String) -> String {
  switch harness.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "claude": return "Claude Code"
  case "codex": return "Codex CLI"
  case "opencode": return "OpenCode"
  case "droid": return "Droid"
  case "pi": return "Pi"
  case "qwen": return "Qwen Code"
  case "kimi": return "Kimi"
  case "grok": return "Grok"
  case "copilot": return "GitHub Copilot"
  case "cursor": return "Cursor"
  default: return harness.isEmpty ? "Custom" : harness
  }
}

func providerLabel(_ provider: String) -> String {
  switch providerFamilyKey(provider) {
  case "codex": return "Codex"
  case "openai": return "OpenAI"
  case "claude": return "Claude"
  case "anthropic": return "Anthropic"
  case "opencode": return "OpenCode"
  case "cursor": return "Cursor Composer"
  case "droid", "factory": return "Droid"
  case "pi": return "Pi"
  case "muse": return "Muse"
  case "google": return "Google"
  case "ollama": return "Ollama"
  case "lmstudio": return "LM Studio"
  case "qwen": return "Qwen"
  case "kimi": return "Kimi"
  case "deepseek": return "DeepSeek"
  case "grok": return "Grok"
  case "copilot": return "GitHub Copilot"
  case "devin": return "Devin"
  case "antigravity": return "Antigravity"
  default: return provider.capitalized
  }
}

/// Compact sidebar label for a session's tool type. Mirrors
/// the desktop `shortToolTypeLabel` helper so iOS rows read the same as the desktop sidebar.
func shortProviderLabel(_ toolType: String?) -> String {
  let raw = toolType?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
  if raw.isEmpty { return "Shell" }
  switch raw {
  case "shell": return "Shell"
  case "cursor": return "Cursor"
  case "aider": return "Aider"
  case "continue": return "Continue"
  default: break
  }
  if raw.hasPrefix("claude") { return "Claude" }
  if raw.hasPrefix("codex") { return "Codex" }
  if raw == "pi" || raw.hasPrefix("pi-") || raw.hasPrefix("pi/") { return "Pi" }
  if raw.hasPrefix("muse") { return "Muse" }
  if raw.hasPrefix("opencode") { return "OpenCode" }
  return raw.replacingOccurrences(of: "-", with: " ").capitalized
}

/// Compact model label for a session meta line. Strips the vendor prefix and the
/// date suffix a model id carries — `anthropic/claude-sonnet-4-5-20250929` reads
/// as `claude-sonnet-4-5` — because on a phone row the version is the only part
/// that distinguishes two rows on the same provider.
func shortModelLabel(_ model: String?) -> String {
  let raw = model?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  guard !raw.isEmpty else { return "" }
  let withoutVendor = raw.split(separator: "/").last.map(String.init) ?? raw
  let parts = withoutVendor.split(separator: "-")
  // A trailing 8-digit build date is noise; anything else is part of the name.
  if let last = parts.last, last.count == 8, last.allSatisfy(\.isNumber) {
    return parts.dropLast().joined(separator: "-")
  }
  return withoutVendor
}

func providerIcon(_ provider: String) -> String {
  switch providerFamilyKey(provider) {
  case "codex", "openai":
    return "sparkle"
  case "opencode":
    return "hammer.fill"
  case "pi":
    return "terminal.fill"
  case "muse":
    return "sparkles"
  case "cursor":
    return "cursorarrow"
  case "droid", "factory":
    return "cpu"
  case "ollama":
    return "hare.fill"
  case "lmstudio":
    return "desktopcomputer"
  case "google":
    return "g.circle.fill"
  case "qwen":
    return "square.on.square"
  case "kimi":
    return "moon.stars.fill"
  case "grok":
    return "bolt.fill"
  case "copilot":
    return "chevron.left.forwardslash.chevron.right"
  default:
    return "brain.head.profile"
  }
}

/// Returns the bundled branded-logo asset name for a provider family when one
/// exists, so the session row and chat header can render the real Claude /
/// Codex / Cursor / OpenCode mark instead of a generic SF Symbol. Matches the
/// desktop `ToolLogo` palette (LobeHub static SVGs copied into the iOS asset
/// catalog). Returns nil for unknown providers so callers can fall back to
/// `providerIcon(_:)`.
func providerAssetName(_ provider: String?) -> String? {
  guard let provider, !provider.isEmpty else { return nil }
  switch providerFamilyKey(provider) {
  case "claude":
    return "ProviderClaude"
  case "anthropic":
    return "ProviderAnthropic"
  case "codex":
    return "ProviderCodex"
  case "openai":
    return "ProviderOpenAI"
  case "cursor":
    return "ProviderCursor"
  case "opencode":
    return "ProviderOpenCode"
  case "droid", "factory":
    return "ProviderDroid"
  case "muse":
    return "ProviderMuse"
  case "qwen":
    return "ProviderQwen"
  case "kimi":
    return "ProviderKimi"
  case "deepseek":
    return "ProviderDeepSeek"
  case "grok":
    return "ProviderXAI"
  case "copilot":
    // GitHub's Copilot mark is the one already bundled for the GitHub surfaces.
    return "ProviderGitHub"
  default:
    return nil
  }
}

/// Provider key for the model-picker rail icons. Mirrors desktop
/// `ProviderLogo` family marks (Anthropic/OpenAI company logos for Claude/Codex
/// groups, not the product marks used on model rows).
func workRailLogoProvider(for catalogGroupKey: String) -> String {
  switch catalogGroupKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "claude", "anthropic":
    return "anthropic"
  case "codex", "openai":
    return "openai"
  case "cursor":
    return "cursor"
  case "droid", "factory":
    return "droid"
  case "opencode":
    return "opencode"
  case "pi":
    return "pi"
  case "muse":
    return "muse"
  case "ollama":
    return "ollama"
  case "lmstudio":
    return "lmstudio"
  case "qwen":
    return "qwen"
  case "kimi", "moonshot":
    return "kimi"
  case "grok", "xai":
    return "grok"
  case "copilot", "github-copilot":
    return "copilot"
  default:
    return catalogGroupKey
  }
}

/// Maps a lowercased model id to its upstream brand logo key by substring,
/// or nil when the id doesn't name a known upstream vendor model.
func workUpstreamBrand(modelId: String) -> String? {
  if modelId.contains("gemini") {
    return "google"
  }
  if modelId.contains("claude") || modelId.contains("fable") || modelId.contains("sonnet")
    || modelId.contains("opus") || modelId.contains("haiku") {
    return "claude"
  }
  if modelId.contains("gpt") || modelId.contains("codex") {
    return "codex"
  }
  return nil
}

/// Upstream maker families a model row or composer chip can wear a mark for.
/// A gateway provider (OpenCode Go, OpenCode Zen, a custom endpoint) fronts
/// models from many makers, so the route key alone would brand every row with
/// the gateway.
let workKnownUpstreamBrandKeys: Set<String> = [
  "claude", "codex", "google", "xai", "grok", "deepseek", "kimi", "moonshot",
  "qwen", "mistral", "groq", "openrouter", "together", "meta", "minimax",
  "zai", "perplexity", "nvidia", "cohere", "huggingface", "cerebras",
  "baseten", "fireworks", "xiaomi", "cursor", "droid", "copilot",
]

/// The maker named by a model id, for a route whose provider key names the
/// gateway rather than the maker (`opencode-go/deepseek-v4.1-flash`). The
/// shared table answers first; the rest is ordered so a compound id
/// (`gpt-5-codex`, `claude-opus`) lands on one brand.
func workUpstreamBrandInModelId(_ raw: String) -> String? {
  let id = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  guard !id.isEmpty else { return nil }
  if let shared = workUpstreamBrand(modelId: id) { return shared }
  let checks: [(needle: String, brand: String)] = [
    ("deepseek", "deepseek"),
    ("kimi", "kimi"),
    ("moonshot", "kimi"),
    ("qwen", "qwen"),
    ("glm", "zai"),
    ("minimax", "minimax"),
    ("mistral", "mistral"),
    ("codestral", "mistral"),
    ("llama", "meta"),
    ("grok", "grok"),
  ]
  for check in checks where id.contains(check.needle) {
    return check.brand
  }
  return nil
}

/// Per-model row logo key. Mirrors desktop `ModelRowLogo` so Cursor/Droid/OpenCode
/// rows show the upstream brand (Claude, OpenAI, Gemini, etc.) instead of the
/// runtime group logo.
func workModelRowLogoProvider(for model: WorkModelOption, catalogGroupKey: String?) -> String {
  let modelId = model.id.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let group = catalogGroupKey?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""

  if group == "cursor" || modelId.contains("cursor/") || modelId.contains("composer") {
    if modelId == "auto" || modelId.contains("composer") {
      return "cursor"
    }
    if let brand = workUpstreamBrand(modelId: modelId) {
      return brand
    }
    if modelId.contains("grok") {
      return "xai"
    }
    return "cursor"
  }

  if group == "droid" || group == "factory" || modelId.hasPrefix("droid/") {
    if let brand = workUpstreamBrand(modelId: modelId) {
      return brand
    }
    if modelId.hasPrefix("glm-") || modelId.hasPrefix("kimi-") || modelId.hasPrefix("minimax-")
      || modelId.hasPrefix("custom:") {
      return "factory"
    }
    return "droid"
  }

  // Copilot resells other vendors' models, so its rows show the upstream mark
  // for the same reason Cursor and Droid rows do.
  if group == "copilot" || modelId.hasPrefix("github-copilot/") {
    if let brand = workUpstreamBrand(modelId: modelId) {
      return brand
    }
    return "copilot"
  }

  if group == "opencode" || modelId.hasPrefix("opencode/") {
    // The catalog has already resolved the upstream maker for a gateway route
    // (OpenCode Go's DeepSeek); prefer it over the route segment, which names
    // the gateway rather than the model's maker.
    let resolvedBrand = providerFamilyKey(model.provider)
    if workKnownUpstreamBrandKeys.contains(resolvedBrand) {
      return resolvedBrand
    }
    if modelId.hasPrefix("opencode/") {
      let parts = modelId.split(separator: "/", omittingEmptySubsequences: true)
      if parts.count >= 3 {
        switch String(parts[1]) {
        case "anthropic":
          return "claude"
        case "openai":
          return "codex"
        case "google":
          return "google"
        case "xai":
          return "xai"
        case "deepseek":
          return "deepseek"
        default:
          return String(parts[1])
        }
      }
    }
    return "opencode"
  }

  // Pi is a runtime group, but its model rows retain the upstream provider
  // brand from the canonical `pi/<profile>/<provider>/<model>` id. Keep the
  // Pi rail distinct while still making OpenAI/Anthropic/Google models easy to
  // recognize in the detailed row.
  if group == "pi" || modelId.hasPrefix("pi/") {
    let piProvider = model.piProviderId
      ?? workPiModelMetadata(for: model.id)?.providerId
    if let piProvider {
      switch providerFamilyKey(piProvider) {
      case "claude": return "claude"
      case "codex": return "codex"
      case "google": return "google"
      default: break
      }
    }
    let parts = modelId.split(separator: "/", omittingEmptySubsequences: true)
    if parts.count >= 3 {
      switch String(parts[2]) {
      case "anthropic": return "claude"
      case "openai", "openai-codex": return "codex"
      case "google", "google-gemini-cli", "google-antigravity": return "google"
      default: break
      }
    }
    switch providerFamilyKey(model.provider) {
    case "claude": return "claude"
    case "codex": return "codex"
    case "google": return "google"
    default: return "pi"
    }
  }

  return model.provider
}

func providerTint(_ provider: String?) -> Color {
  guard let provider else { return ADEColor.accent }
  switch providerFamilyKey(provider) {
  case "claude":
    return .orange
  case "codex":
    return .blue
  case "opencode":
    return .teal
  case "pi":
    return .orange
  case "muse":
    return ADESharedTheme.brandMuse
  case "cursor":
    return .indigo
  case "droid":
    return .gray
  case "ollama":
    return .green
  case "lmstudio":
    return .orange
  case "google":
    return .yellow
  case "factory":
    return .gray
  case "qwen":
    return .purple
  case "kimi":
    return .primary
  case "deepseek":
    return Color(red: 0.30, green: 0.42, blue: 1.0)
  case "grok":
    return .red
  case "copilot":
    return .cyan
  default:
    return ADEColor.accent
  }
}

func providerFamilyKey(_ provider: String) -> String {
  let raw = provider
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased()
  if raw == "anthropic" || raw.hasPrefix("claude") {
    return "claude"
  }
  if raw == "openai" || raw.hasPrefix("codex") {
    return "codex"
  }
  if raw == "openai-codex" {
    return "codex"
  }
  if raw == "pi" || raw.hasPrefix("pi/") || raw.hasPrefix("pi-") {
    return "pi"
  }
  if raw.hasPrefix("muse") {
    return "muse"
  }
  if raw.hasPrefix("opencode") {
    return "opencode"
  }
  if raw == "cursor" || raw.hasPrefix("cursor") {
    return "cursor"
  }
  if raw == "droid" || raw == "factory" || raw.hasPrefix("droid") {
    return "droid"
  }
  // Qwen, Kimi, Grok and Copilot each fold their brand aliases onto the ADE
  // provider id, so a
  // session labelled "moonshot" and one labelled "kimi-chat" resolve to one
  // family and cannot draw different marks for the same runtime.
  if raw.hasPrefix("qwen") { return "qwen" }
  if raw == "moonshot" || raw == "moonshotai" || raw.hasPrefix("kimi") { return "kimi" }
  if raw == "xai" || raw.hasPrefix("grok") { return "grok" }
  if raw == "github-copilot" || raw == "githubcopilot" || raw.hasPrefix("copilot") { return "copilot" }
  // `antigravity` (its terminal) and `antigravity-chat` resolve to its provider id.
  if raw.hasPrefix("antigravity") { return "antigravity" }
  return raw
}

/// Resolve a terminal session's tool type through the canonical provider-family
/// mapping used by the rest of the Work surface. Empty tool types stay unknown
/// so a missing summary cannot accidentally opt into a provider-specific UI.
func workChatProviderFamilyFromToolType(_ toolType: String?) -> String? {
  let raw = toolType?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
  guard !raw.isEmpty else { return nil }
  return providerFamilyKey(raw)
}

/// Collapse a free-form provider key to a chat-capable runtime family.
/// Routed Pi models must stay on Pi rather than falling through to Claude.
func workNormalizedChatProvider(_ provider: String) -> String {
  let family = providerFamilyKey(provider)
  return ["claude", "codex", "muse", "cursor", "opencode", "droid", "pi", "qwen", "kimi", "grok", "copilot", "devin", "antigravity"].contains(family)
    ? family
    : "claude"
}

func sessionSymbol(_ session: TerminalSessionSummary, provider: String?) -> String {
  if isChatSession(session) {
    return providerIcon(provider ?? session.toolType ?? "")
  }
  return "terminal.fill"
}

func normalizedWorkChatSessionStatus(session: TerminalSessionSummary?, summary: AgentChatSessionSummary?) -> String {
  let raw = rawWorkChatSessionStatus(session: session, summary: summary)
  // Stale-session guard: a chat that's been "active" or "idle" but hasn't
  // moved in over 7 days is almost certainly never going to resume. Keep
  // explicit awaiting-input sessions visible until they are resolved or closed.
  if raw == "active" || raw == "idle" {
    let lastActivityRaw = summary?.lastActivityAt ?? session?.lastActivityAt ?? session?.chatIdleSinceAt ?? session?.startedAt
    if let last = lastActivityRaw,
       let date = workChatLastActivityDate(last),
       Date().timeIntervalSince(date) > workChatStaleAfterSeconds {
      return "ended"
    }
  }
  return raw
}

private let workChatStaleAfterSeconds: TimeInterval = 7 * 24 * 60 * 60

private func workChatLastActivityDate(_ raw: String) -> Date? {
  workParsedDate(raw)
}

private func rawWorkChatSessionStatus(session: TerminalSessionSummary?, summary: AgentChatSessionSummary?) -> String {
  if summary?.awaitingInput == true {
    return "awaiting-input"
  }
  if let session {
    let sessionStatus = session.status.lowercased()
    let runtimeState = session.runtimeState.lowercased()
    if sessionStatus == "awaiting-input" || sessionStatus == "awaiting_input" || runtimeState == "waiting-input" {
      return "awaiting-input"
    }
    switch runtimeState {
    case "idle":
      return "idle"
    case "running":
      return "active"
    case "stopped", "exited", "completed", "failed", "interrupted":
      return "ended"
    default:
      if sessionStatus == "running" {
        return "active"
      }
      if sessionStatus == "idle" || sessionStatus == "paused" {
        return "idle"
      }
      if sessionStatus == "ended" || sessionStatus == "completed" || sessionStatus == "failed" || sessionStatus == "interrupted" || sessionStatus == "exited" {
        return "ended"
      }
    }
  }
  if let status = summary?.status.lowercased() {
    switch status {
    case "active", "running":
      return "active"
    case "idle", "paused":
      return "idle"
    case "ended", "completed", "failed", "interrupted":
      return "ended"
    default:
      break
    }
  }

  guard let session else { return "ended" }
  return session.status.lowercased() == "running" ? "active" : "ended"
}

func normalizedRuntimeState(for summary: AgentChatSessionSummary) -> String {
  if summary.awaitingInput == true {
    return "waiting-input"
  }
  switch summary.status.lowercased() {
  case "idle", "paused":
    return "idle"
  case "ended", "completed", "failed", "interrupted":
    return "exited"
  default:
    return "running"
  }
}

func workChatStatusSortRank(_ status: String) -> Int {
  switch status {
  case "awaiting-input": return 0
  case "active": return 1
  case "idle": return 2
  default: return 3
  }
}

/// Tone for the coarse four-value chat status string, for the surfaces that only
/// ever hold that string (the hub roster, personal chats, the session settings
/// sheet). Rows that hold a real session read
/// `workSessionRowPresentation(...).tone` instead, which derives from the
/// canonical phase.
///
/// Both route through `ActivityTone`, which is what enforces the one-hue rule:
/// amber is "your move" and nothing else. That rule moved two colours here — an
/// active chat is blue (work is happening) rather than the green that now means
/// "finished", and an idle chat is neutral rather than the amber it used to
/// borrow, which made resting chats shout as loudly as blocked ones.
func workChatStatusTone(_ status: String) -> ActivityTone {
  switch status {
  case "awaiting-input": return .amber
  case "active": return .blue
  case "idle": return .neutral
  default: return .neutral
  }
}

func workChatStatusTint(_ status: String) -> Color {
  activityToneColor(workChatStatusTone(status))
}

func workChatStatusIcon(_ status: String) -> String {
  switch status {
  case "awaiting-input": return "exclamationmark.bubble.fill"
  case "active": return "waveform.path.ecg"
  case "idle": return "pause.circle"
  default: return "checkmark.circle"
  }
}

/// Shared menu options for the access-mode pill in both the in-session composer and the
/// New Chat composer. Matches the desktop composer's per-provider set.
struct WorkRuntimeModeOption: Identifiable, Hashable {
  let id: String
  let title: String
}

func workRuntimeModeOptions(provider: String) -> [WorkRuntimeModeOption] {
  switch provider.lowercased() {
  case "claude":
    return [
      WorkRuntimeModeOption(id: "default", title: "Default"),
      WorkRuntimeModeOption(id: "auto", title: "Auto"),
      WorkRuntimeModeOption(id: "edit", title: "Accept Edits"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "full-auto", title: "Bypass"),
    ]
  case "codex":
    return [
      WorkRuntimeModeOption(id: "default", title: "Default permissions"),
      WorkRuntimeModeOption(id: "edit", title: "Edit mode"),
      WorkRuntimeModeOption(id: "plan", title: "Plan mode"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full access"),
      WorkRuntimeModeOption(id: "config-toml", title: "Custom (config.toml)"),
    ]
  case "opencode":
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Edit"),
      WorkRuntimeModeOption(id: "full-auto", title: "Allow"),
      WorkRuntimeModeOption(id: "config-toml", title: "Config"),
    ]
  case "cursor":
    return [
      WorkRuntimeModeOption(id: "default", title: "Agent"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Ask"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full auto"),
    ]
  case "droid", "factory":
    return [
      WorkRuntimeModeOption(id: "read-only", title: "Plan"),
      WorkRuntimeModeOption(id: "auto-low", title: "Auto low"),
      WorkRuntimeModeOption(id: "auto-medium", title: "Auto medium"),
      WorkRuntimeModeOption(id: "auto-high", title: "Auto high"),
      WorkRuntimeModeOption(id: "agi", title: "AGI"),
    ]
  // Copilot runs on ADE's permission ladder (`PERMISSION_LEVELS` in the desktop
  // shared permissionLadder). Auto edit approves reads and writes in the lane
  // worktree and asks for the rest; Full access approves without asking unless
  // managed policy requires a decision.
  case "copilot":
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "ask", title: "Ask"),
      WorkRuntimeModeOption(id: "assisted", title: "Assisted"),
      WorkRuntimeModeOption(id: "auto-edit", title: "Auto-edit"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full-auto"),
    ]
  // Muse's own approval modes (`AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS`), plus
  // ADE's plan mode, which runs on `denyUnmatched` with plan guidance.
  case "muse":
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "denyUnmatched", title: "Read-only"),
      WorkRuntimeModeOption(id: "promptUnmatched", title: "Ask"),
      WorkRuntimeModeOption(id: "onRequest", title: "Auto"),
      WorkRuntimeModeOption(id: "allowAll", title: "Full access"),
    ]
  // Pi chats gate bash/edit/write behind an approval card, so `default` is the
  // ask-first tier and `plan` is the read-only one — the same split desktop's
  // `piSdkToolPolicyForPermissionMode` applies. A Pi CLI terminal launched with
  // either mode stays read-only (`piToolsForPermissionMode` has no gate to
  // offer), so the labels never promise a CLI session more than it can do.
  case "pi":
    return [
      WorkRuntimeModeOption(id: "plan", title: "Read-only"),
      WorkRuntimeModeOption(id: "default", title: "Ask first"),
      WorkRuntimeModeOption(id: "edit", title: "Edit access"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full access"),
    ]
  // The ACP providers take the desktop's OpenCode picker
  // (`OPENCODE_PERMISSION_OPTIONS`), sent as the generic word.
  case "qwen", "kimi", "grok", "antigravity":
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Edit"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full auto"),
      WorkRuntimeModeOption(id: "config-toml", title: "Config"),
    ]
  // Devin's chat modes under Devin's names (`DEVIN_CHAT_PERMISSION_OPTIONS`).
  case "devin":
    return [
      WorkRuntimeModeOption(id: "accept-edits", title: "Code"),
      WorkRuntimeModeOption(id: "smart", title: "Smart"),
      WorkRuntimeModeOption(id: "ask", title: "Ask"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "bypass", title: "Bypass Permissions"),
    ]
  default:
    return []
  }
}

/// A Devin chat mode from a picked or stored value. A chat has no `normal`
/// (the terminal's), which reads as read-only Ask (`devinChatPermissionMode`);
/// a generic word reads as the mode it always ran as
/// (`devinPermissionModeFromLegacyPermissionMode`, chat surface).
func workDevinChatPermissionMode(_ mode: String?) -> String {
  switch mode {
  case "accept-edits", "smart", "ask", "plan", "bypass": return mode ?? "accept-edits"
  case "normal": return "ask"
  case "auto": return "smart"
  case "full-auto": return "bypass"
  default: return "accept-edits"
  }
}

func workRuntimeModeLabel(provider: String, mode: String) -> String {
  switch provider.lowercased() {
  case "claude":
    switch mode {
    case "auto": return "Auto"
    case "plan": return "Plan"
    case "edit": return "Accept Edits"
    case "full-auto": return "Bypass"
    default: return "Default"
    }
  case "codex":
    switch mode {
    case "edit": return "Edit mode"
    case "plan": return "Plan mode"
    case "full-auto": return "Full access"
    case "config-toml": return "Custom"
    default: return "Default permissions"
    }
  case "opencode":
    switch mode {
    case "plan": return "Plan"
    case "edit": return "Edit"
    case "full-auto": return "Allow"
    case "config-toml": return "Config"
    default: return "Edit"
    }
  case "cursor":
    switch mode {
    case "plan": return "Plan"
    case "edit", "ask": return "Ask"
    case "full-auto": return "Full auto"
    default: return "Agent"
    }
  case "droid", "factory":
    switch mode {
    case "plan", "read-only": return "Plan"
    case "edit", "auto-low": return "Auto low"
    case "default", "auto-medium": return "Auto medium"
    case "full-auto", "auto-high": return "Auto high"
    case "agi": return "AGI"
    default: return "Auto low"
    }
  case "muse":
    switch mode {
    case "plan": return "Plan"
    case "denyUnmatched", "read-only": return "Read-only"
    case "promptUnmatched", "edit": return "Ask"
    case "allowAll", "full-auto": return "Full access"
    default: return "Auto"
    }
  case "copilot":
    switch mode {
    case "plan": return "Plan"
    case "assisted": return "Assisted"
    case "auto-edit": return "Auto-edit"
    case "full-auto": return "Full-auto"
    default: return "Ask"
    }
  case "pi":
    switch mode {
    case "edit": return "Edit access"
    case "full-auto": return "Full access"
    case "plan", "read-only": return "Read-only"
    default: return "Ask first"
    }
  case "qwen", "kimi", "grok", "antigravity":
    switch workNormalizedOpenCodeRuntimeMode(mode) {
    case "plan": return "Plan"
    case "full-auto": return "Full auto"
    case "config-toml": return "Config"
    default: return "Edit"
    }
  case "devin":
    switch workDevinChatPermissionMode(mode) {
    case "smart": return "Smart"
    case "ask": return "Ask"
    case "plan": return "Plan"
    case "bypass": return "Bypass"
    default: return "Code"
    }
  default:
    return mode.isEmpty ? "Access" : mode.capitalized
  }
}

func workRuntimeModeTint(provider: String, mode: String) -> Color {
  switch provider.lowercased() {
  case "claude":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "auto", "edit": return ADEColor.warning
    default: return ADEColor.success
    }
  case "codex":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "edit": return ADEColor.warning
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.success
    }
  case "opencode":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.warning
    }
  case "cursor":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    default: return ADEColor.success
    }
  case "droid", "factory":
    switch mode {
    case "auto-high", "full-auto": return ADEColor.danger
    case "auto-medium", "default": return ADEColor.warning
    case "agi": return ADEColor.purpleAccent
    default: return ADEColor.success
    }
  case "muse":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "allowAll", "full-auto": return ADEColor.danger
    case "onRequest", "default": return ADEColor.warning
    default: return ADEColor.success
    }
  case "copilot":
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "auto-edit", "assisted": return ADEColor.warning
    default: return ADEColor.success
    }
  case "pi":
    switch mode {
    case "full-auto": return ADEColor.danger
    case "edit": return ADEColor.warning
    case "plan", "read-only": return ADEColor.purpleAccent
    default: return ADEColor.success
    }
  case "qwen", "kimi", "grok", "antigravity":
    switch workNormalizedOpenCodeRuntimeMode(mode) {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.warning
    }
  case "devin":
    switch workDevinChatPermissionMode(mode) {
    case "plan": return ADEColor.purpleAccent
    case "bypass": return ADEColor.danger
    case "accept-edits", "smart": return ADEColor.warning
    default: return ADEColor.success
    }
  default:
    return workRuntimeModeTint(mode)
  }
}

func workRuntimeModeTint(_ mode: String) -> Color {
  switch mode {
  case "full-auto", "auto-high": return ADEColor.danger
  case "edit", "auto", "ask", "auto-low", "auto-medium", "default": return ADEColor.success
  case "agi": return ADEColor.purpleAccent
  case "plan": return ADEColor.purpleAccent
  case "read-only": return ADEColor.success
  default: return ADEColor.textSecondary
  }
}

/// Default runtime mode for a fresh chat given the provider. Mirrors the
/// desktop defaults: Default for Claude/Codex, Edit for OpenCode, Agent
/// for Cursor, and Auto low for Droid.
/// What a new chat starts on: each provider's most permissive mode, the same
/// default the desktop composer uses (`defaultNativeControls`). The picker
/// still offers every narrower mode, and a saved choice wins over this.
func workDefaultRuntimeMode(provider: String) -> String {
  switch provider.lowercased() {
  case "claude", "codex", "pi", "opencode", "cursor", "copilot", "qwen", "kimi", "grok", "antigravity": return "full-auto"
  case "droid", "factory": return "auto-high"
  case "muse": return "allowAll"
  case "devin": return "bypass"
  default: return ""
  }
}

/// Fields for a new `createChatSession` call derived from the user-picked runtime mode.
struct WorkRuntimeWireFields {
  var permissionMode: String?
  var interactionMode: String?
  var claudePermissionMode: String?
  var codexApprovalPolicy: String?
  var codexSandbox: String?
  var codexConfigSource: String?
  var opencodePermissionMode: String?
  var droidPermissionMode: String?
  var musePermissionMode: String?
  var copilotPermissionMode: String?
  var copilotContextTier: String?
  var copilotAutoTier: String?
  var devinPermissionMode: String?
  var cursorModeId: String?
}

/// A new chat's wire fields from a composer: the access pick, and Copilot's
/// context and Auto tiers, which the pick does not carry. Every start (Work,
/// the Hub, a host-owned launch) reads Copilot's tiers from here.
func workRuntimeWireFields(
  provider: String,
  mode: String,
  copilotContextTier: String?,
  copilotAutoTier: String?
) -> WorkRuntimeWireFields {
  var fields = workRuntimeWireFields(provider: provider, mode: mode)
  if providerFamilyKey(provider) == "copilot" {
    fields.copilotContextTier = copilotContextTier.flatMap { nonEmptyTrimmed($0) }
    fields.copilotAutoTier = copilotAutoTier.flatMap { nonEmptyTrimmed($0) }
  }
  return fields
}

func workRuntimeWireFields(provider: String, mode: String) -> WorkRuntimeWireFields {
  var fields = WorkRuntimeWireFields()
  switch provider.lowercased() {
  case "claude":
    switch mode {
    case "auto":
      fields.interactionMode = "default"
      fields.claudePermissionMode = "auto"
      fields.permissionMode = "auto"
    case "plan":
      fields.interactionMode = "plan"
      fields.claudePermissionMode = "default"
      fields.permissionMode = "plan"
    case "edit":
      fields.interactionMode = "default"
      fields.claudePermissionMode = "acceptEdits"
      fields.permissionMode = "edit"
    case "full-auto":
      fields.interactionMode = "default"
      fields.claudePermissionMode = "bypassPermissions"
      fields.permissionMode = "full-auto"
    default:
      fields.interactionMode = "default"
      fields.claudePermissionMode = "default"
      fields.permissionMode = "default"
    }
  case "codex":
    switch mode {
    case "edit":
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "untrusted"
      fields.codexSandbox = "workspace-write"
      fields.permissionMode = "edit"
    case "plan":
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "on-request"
      fields.codexSandbox = "read-only"
      fields.permissionMode = "plan"
    case "full-auto":
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "never"
      fields.codexSandbox = "danger-full-access"
      fields.permissionMode = "full-auto"
    case "config-toml":
      fields.codexConfigSource = "config-toml"
      fields.permissionMode = "config-toml"
    default:
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "on-request"
      fields.codexSandbox = "workspace-write"
      fields.permissionMode = "default"
    }
  case "opencode":
    let normalizedMode = workNormalizedOpenCodeRuntimeMode(mode)
    fields.opencodePermissionMode = normalizedMode
    fields.permissionMode = normalizedMode
  case "cursor":
    let normalizedMode = mode.isEmpty ? "default" : mode
    switch normalizedMode {
    case "plan":
      fields.cursorModeId = "plan"
      fields.permissionMode = "plan"
    case "edit":
      fields.cursorModeId = "ask"
      fields.permissionMode = "edit"
    case "full-auto":
      fields.cursorModeId = "full-auto"
      fields.permissionMode = "full-auto"
    default:
      fields.cursorModeId = "agent"
      fields.permissionMode = "default"
    }
  case "droid", "factory":
    let normalizedMode = mode.isEmpty ? "auto-low" : mode
    switch normalizedMode {
    case "read-only", "plan":
      fields.droidPermissionMode = "read-only"
      fields.permissionMode = "plan"
    case "auto-low", "edit":
      fields.droidPermissionMode = "auto-low"
      fields.permissionMode = "edit"
    case "auto-medium", "default":
      fields.droidPermissionMode = "auto-medium"
      fields.permissionMode = "default"
    case "auto-high", "full-auto":
      fields.droidPermissionMode = "auto-high"
      fields.permissionMode = "full-auto"
    case "agi":
      // The host reads a generic `plan` as plan mode, and AGI is Droid's
      // widest level: its word is `full-auto` (`nativePermissionToCliMode`).
      // Never left out, or a chat leaving read-only keeps its old `plan`.
      fields.droidPermissionMode = "agi"
      fields.permissionMode = "full-auto"
    default:
      fields.droidPermissionMode = "auto-low"
      fields.permissionMode = "edit"
    }
  case "copilot":
    // The ladder level the desktop reads from `copilotPermissionMode`. Only the
    // level travels; the generic permissionMode stays empty for Copilot.
    fields.copilotPermissionMode = workCopilotPermissionLevel(mode)
  case "muse":
    // Mirrors `musePermissionModeFromLegacyPermissionMode` in
    // shared/modelPermissions.ts, and plan rides interactionMode the way the
    // desktop composer sends it (`summarizeNativeControls`). Read-only says
    // `plan` too, with interactionMode `default` beside it: a host that keeps
    // the Muse field runs Read-only, and one that drops it runs plan mode,
    // never the looser `onRequest` a `default` word reads as.
    switch mode {
    case "plan":
      fields.interactionMode = "plan"
      fields.musePermissionMode = "denyUnmatched"
      fields.permissionMode = "plan"
    case "denyUnmatched", "read-only":
      fields.interactionMode = "default"
      fields.musePermissionMode = "denyUnmatched"
      fields.permissionMode = "plan"
    case "promptUnmatched", "edit":
      fields.interactionMode = "default"
      fields.musePermissionMode = "promptUnmatched"
      fields.permissionMode = "edit"
    case "allowAll", "full-auto":
      fields.interactionMode = "default"
      fields.musePermissionMode = "allowAll"
      fields.permissionMode = "full-auto"
    default:
      fields.interactionMode = "default"
      fields.musePermissionMode = "onRequest"
      fields.permissionMode = "default"
    }
  case "pi":
    switch mode {
    case "edit":
      fields.permissionMode = "edit"
    case "full-auto":
      fields.permissionMode = "full-auto"
    case "plan":
      fields.permissionMode = "plan"
    default:
      // Pi's default SDK tool allowlist is read-only. Keep the generic
      // permission field so older hosts can apply the same policy without a
      // provider-specific iOS wire field.
      fields.permissionMode = "default"
    }
  case "qwen", "kimi", "grok", "antigravity":
    // As the desktop sends them: the OpenCode field and the same word, which
    // the host maps onto the ACP ladder (`acpPermissionModeFromLegacyPermissionMode`).
    let normalizedMode = workNormalizedOpenCodeRuntimeMode(mode)
    fields.opencodePermissionMode = normalizedMode
    fields.permissionMode = normalizedMode
  case "devin":
    // `summarizeNativeControls` for Devin: its own mode, plus the OpenCode
    // field and the generic word an older host reads. Ask is read-only, so
    // its word is `plan`.
    let devinMode = workDevinChatPermissionMode(mode)
    fields.devinPermissionMode = devinMode
    switch devinMode {
    case "plan", "ask":
      fields.opencodePermissionMode = "plan"
      fields.permissionMode = "plan"
    case "smart":
      fields.opencodePermissionMode = "edit"
      fields.permissionMode = "auto"
    case "bypass":
      fields.opencodePermissionMode = "full-auto"
      fields.permissionMode = "full-auto"
    default:
      fields.opencodePermissionMode = "edit"
      fields.permissionMode = "edit"
    }
  default:
    break
  }
  return fields
}

/// Does a model accept a `reasoningEffort` knob? Covers Codex GPT-5 and Anthropic
/// "thinking" / opus / sonnet variants. Used to gate the reasoning pill in the composer.
func modelSupportsReasoning(modelId: String, provider: String) -> Bool {
  let lower = modelId.lowercased()
  if lower.contains("thinking") { return true }
  if lower.contains("gpt-5") { return true }
  if lower.contains("opus") || lower.contains("sonnet") { return true }
  switch provider.lowercased() {
  case "codex": return true
  // Every Muse model takes Muse's full effort ladder.
  case "muse": return true
  case "claude":
    return lower.contains("opus") || lower.contains("sonnet")
  case "pi":
    // Pi exposes the complete thinking-level menu through its SDK/CLI runtime;
    // the picker still limits the visible values to the host-advertised tiers.
    return true
  default:
    return false
  }
}

func workInitialRuntimeMode(_ summary: AgentChatSessionSummary) -> String {
  workRuntimeMode(
    provider: summary.provider,
    interactionMode: summary.interactionMode,
    permissionMode: summary.permissionMode,
    claudePermissionMode: summary.claudePermissionMode,
    codexConfigSource: summary.codexConfigSource,
    codexApprovalPolicy: summary.codexApprovalPolicy,
    codexSandbox: summary.codexSandbox,
    opencodePermissionMode: summary.opencodePermissionMode,
    cursorModeId: summary.cursorModeIdWasCleared == true
      ? nil
      : (summary.cursorModeId ?? workCursorCurrentModeId(summary.cursorModeSnapshot)),
    droidPermissionMode: summary.droidPermissionMode,
    musePermissionMode: summary.musePermissionMode,
    copilotPermissionMode: summary.copilotPermissionMode,
    devinPermissionMode: summary.devinPermissionMode
  )
}

/// The picker's access mode for a provider's permission fields. Shared by a
/// live session and the host's launch defaults, so both read the same way.
func workRuntimeMode(
  provider: String,
  interactionMode: String?,
  permissionMode: String?,
  claudePermissionMode: String?,
  codexConfigSource: String?,
  codexApprovalPolicy: String?,
  codexSandbox: String?,
  opencodePermissionMode: String?,
  cursorModeId: String?,
  droidPermissionMode: String?,
  musePermissionMode: String? = nil,
  copilotPermissionMode: String? = nil,
  devinPermissionMode: String? = nil
) -> String {
  switch providerFamilyKey(provider) {
  case "claude":
    if interactionMode == "plan" || permissionMode == "plan" {
      return "plan"
    }
    if claudePermissionMode == "auto" || permissionMode == "auto" {
      return "auto"
    }
    if claudePermissionMode == "bypassPermissions" || permissionMode == "full-auto" {
      return "full-auto"
    }
    if claudePermissionMode == "acceptEdits" || permissionMode == "edit" {
      return "edit"
    }
    return "default"
  case "codex":
    if codexConfigSource == "config-toml" || permissionMode == "config-toml" {
      return "config-toml"
    }
    if (codexApprovalPolicy == "on-request" || codexApprovalPolicy == "untrusted") && codexSandbox == "read-only" {
      return "plan"
    }
    if codexApprovalPolicy == "untrusted" && codexSandbox == "workspace-write" {
      return "edit"
    }
    if codexApprovalPolicy == "never" && codexSandbox == "danger-full-access" {
      return "full-auto"
    }
    return "default"
  case "opencode":
    return workNormalizedOpenCodeRuntimeMode(opencodePermissionMode ?? permissionMode)
  case "cursor":
    switch cursorModeId {
    case "plan": return "plan"
    case "ask": return "edit"
    case "full-auto": return "full-auto"
    default: return "default"
    }
  case "droid", "factory":
    return workDroidRuntimeMode(
      droidPermissionMode: droidPermissionMode,
      permissionMode: permissionMode
    ) ?? "auto-low"
  case "muse":
    if interactionMode == "plan" { return "plan" }
    switch musePermissionMode {
    case "denyUnmatched", "promptUnmatched", "onRequest", "allowAll":
      return musePermissionMode ?? "onRequest"
    default:
      switch permissionMode {
      case "plan": return "denyUnmatched"
      case "edit": return "promptUnmatched"
      case "full-auto": return "allowAll"
      default: return "onRequest"
      }
    }
  case "copilot":
    return workCopilotPermissionLevel(copilotPermissionMode ?? "")
  case "pi":
    switch permissionMode {
    case "edit": return "edit"
    case "full-auto": return "full-auto"
    // A desktop-set plan session must not read back as the ask-first tier;
    // `plan` is Pi's read-only mode and is selectable on mobile too.
    case "plan", "read-only": return "plan"
    default: return "default"
    }
  case "qwen", "kimi", "grok", "antigravity":
    return workNormalizedOpenCodeRuntimeMode(opencodePermissionMode ?? permissionMode)
  case "devin":
    return workDevinChatPermissionMode(devinPermissionMode ?? permissionMode)
  default:
    return ""
  }
}

func workNormalizedOpenCodeRuntimeMode(_ mode: String?) -> String {
  switch mode {
  case "plan", "edit", "full-auto", "config-toml":
    return mode ?? "edit"
  default:
    return "edit"
  }
}

/// Copilot's level as ADE's generic word, for a host that reads only the word
/// (one older than `copilotPermissionMode`, or a cloud start's facts). Never
/// looser than the level: Assisted reads as `default` (Ask on the host), as
/// a host maps the word back (`createSessionInternal`).
func workCopilotPermissionWord(_ level: String?) -> String? {
  switch level {
  case "plan": return "plan"
  case "auto-edit": return "edit"
  case "full-auto": return "full-auto"
  case "ask", "assisted": return "default"
  default: return nil
  }
}

/// Copilot's permission levels, spelled as the desktop's contract: the four ladder
/// words plus `assisted` (Copilot's LLM-reviewed approvals). Anything else,
/// including an empty or unknown value, is the ask tier.
func workCopilotPermissionLevel(_ mode: String) -> String {
  switch mode {
  case "plan", "assisted", "auto-edit", "full-auto": return mode
  default: return "ask"
  }
}

/// The Copilot context tier a chat runs on. Missing or invalid is the default
/// tier; only `long_context` selects the long window.
func workCopilotContextTier(_ raw: String?) -> String {
  raw == "long_context" ? "long_context" : "default"
}

/// Copilot's Auto routing profiles, in the order the effort slot lists them.
/// Copilot retired Efficiency; the brain moves a saved one to `balance`.
let workCopilotAutoTiers = ["balance", "intelligence"]

func workCopilotAutoTierLabel(_ tier: String) -> String {
  switch tier {
  case "efficiency", "balance": return "Standard"
  case "intelligence": return "Intelligence"
  default: return tier.capitalized
  }
}

/// Copilot's Auto model. The catalog id is `github-copilot/auto` (or bare `auto`).
func workCopilotIsAutoModel(modelId: String, provider: String) -> Bool {
  guard providerFamilyKey(provider) == "copilot" else { return false }
  let id = modelId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  return id == "auto" || id.hasSuffix("/auto")
}

/// `300k`, `1M`, `1.5M`: a context window in the form the picker shows.
func workCompactContextWindow(_ tokens: Int) -> String {
  if tokens >= 1_000_000 {
    let millions = Double(tokens) / 1_000_000
    return millions.rounded() == millions ? "\(Int(millions))M" : String(format: "%.1fM", millions)
  }
  return "\(tokens / 1_000)k"
}

/// The label of one Copilot context tier. The default tier shows its catalog
/// window when the catalog gave one; the long tier shows its window, or `Long`
/// when the catalog did not give a long size.
func workCopilotContextTierLabel(_ tier: String, contextWindow: Int?, longContextWindow: Int?) -> String {
  if tier == "long_context" {
    return longContextWindow.map(workCompactContextWindow) ?? "Long"
  }
  return contextWindow.map(workCompactContextWindow) ?? "Default"
}

func workDroidModeFromPermissionMode(_ permissionMode: String?) -> String? {
  switch permissionMode {
  case "plan": return "read-only"
  case "edit": return "auto-low"
  case "default": return "auto-medium"
  case "full-auto": return "auto-high"
  default: return nil
  }
}

func workDroidRuntimeMode(droidPermissionMode: String?, permissionMode: String?) -> String? {
  switch droidPermissionMode {
  case "read-only", "auto-low", "auto-medium", "auto-high", "agi": return droidPermissionMode
  default: return workDroidModeFromPermissionMode(permissionMode)
  }
}

func workInitialCursorModeId(_ summary: AgentChatSessionSummary) -> String {
  if summary.cursorModeIdWasCleared == true {
    return "agent"
  }
  return summary.cursorModeId ?? workCursorCurrentModeId(summary.cursorModeSnapshot) ?? "agent"
}

func workCursorModeIds(_ snapshot: RemoteJSONValue?, fallback: String) -> [String] {
  if case .object(let object) = snapshot,
     case .array(let entries)? = object["availableModeIds"] {
    let ids = entries.compactMap { value -> String? in
      guard case .string(let string) = value else { return nil }
      let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    }
    if !ids.isEmpty {
      return ids
    }
  }
  return [fallback]
}

func workCursorCurrentModeId(_ snapshot: RemoteJSONValue?) -> String? {
  guard case .object(let object)? = snapshot,
        case .string(let currentModeId)? = object["currentModeId"]
  else {
    return nil
  }
  let trimmed = currentModeId.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

func workCursorModeLabel(_ modeId: String) -> String {
  let normalized = modeId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if normalized.isEmpty { return "Agent" }
  switch normalized {
  case "agent": return "Agent"
  case "ask": return "Ask"
  case "manual": return "Manual"
  default:
    return normalized
      .split(whereSeparator: { $0 == "-" || $0 == "_" || $0 == "/" })
      .map { part in
        let word = String(part)
        return word.prefix(1).uppercased() + word.dropFirst()
      }
      .joined(separator: " ")
  }
}

func sessionStatusLabel(_ session: TerminalSessionSummary, summary: AgentChatSessionSummary? = nil) -> String {
  sessionStatusLabel(for: normalizedWorkChatSessionStatus(session: session, summary: summary))
}

func sessionStatusLabel(for status: String) -> String {
  switch status {
  case "awaiting-input": return "Needs input"
  case "active": return "Running"
  case "idle": return "Idle"
  default: return "Ended"
  }
}

private let workDateFormatterFractional: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

private final class WorkParsedDateCacheBox: NSObject {
  let date: Date

  init(_ date: Date) {
    self.date = date
  }
}

private let workParsedDateCache: NSCache<NSString, WorkParsedDateCacheBox> = {
  let cache = NSCache<NSString, WorkParsedDateCacheBox>()
  cache.countLimit = 2_048
  return cache
}()

func workParsedDate(_ value: String?) -> Date? {
  guard let value, !value.isEmpty else { return nil }
  let cacheKey = value as NSString
  if let cached = workParsedDateCache.object(forKey: cacheKey) {
    return cached.date
  }
  // Sync hosts emit timestamps with fractional seconds (`...095Z`); the default
  // ISO8601DateFormatter rejects those, leaving `relativeTimestamp` to fall back
  // to the raw ISO string and leaking it into the UI.
  guard let date = workDateFormatterFractional.date(from: value) ?? workDateFormatter.date(from: value) else {
    return nil
  }
  workParsedDateCache.setObject(WorkParsedDateCacheBox(date), forKey: cacheKey)
  return date
}

func formattedSessionDuration(startedAt: String, endedAt: String?) -> String {
  guard let start = workParsedDate(startedAt) else { return "—" }
  let end = workParsedDate(endedAt) ?? Date()
  let interval = max(0, Int(end.timeIntervalSince(start)))
  if interval == 0 { return "<1s" }
  let hours = interval / 3600
  let minutes = (interval % 3600) / 60
  let seconds = interval % 60
  if hours > 0 {
    return String(format: "%dh %02dm", hours, minutes)
  }
  if minutes > 0 {
    return String(format: "%dm %02ds", minutes, seconds)
  }
  return "\(seconds)s"
}

func relativeTimestamp(_ value: String) -> String {
  guard let date = workParsedDate(value) else { return value }
  return RelativeDateTimeFormatter().localizedString(for: date, relativeTo: Date())
}

/// Ultra-compact relative-time label for sidebar rows: "now", "12m", "3h", "2d". Mirrors
/// the desktop `relativeTimeCompact` (`apps/desktop/src/renderer/lib/format.ts`).
func relativeTimestampCompact(_ value: String) -> String {
  guard let date = workParsedDate(value) else { return value }
  let delta = max(0, Date().timeIntervalSince(date))
  let minutes = Int(delta / 60)
  if minutes < 1 { return "now" }
  if minutes < 60 { return "\(minutes)m" }
  let hours = minutes / 60
  if hours < 24 { return "\(hours)h" }
  return "\(hours / 24)d"
}

func pendingInputResolutionLabel(for resolution: String) -> String {
  switch resolution {
  case "accepted": return "Accepted"
  case "declined": return "Declined"
  case "cancelled": return "Cancelled"
  default: return resolution.replacingOccurrences(of: "_", with: " ").lowercased().adeSentenceCased
  }
}

func pendingInputResolutionIcon(for resolution: String) -> String {
  switch resolution {
  case "accepted": return "checkmark.circle.fill"
  case "declined": return "xmark.circle.fill"
  case "cancelled": return "minus.circle.fill"
  default: return "checkmark.circle"
  }
}

func pendingInputResolutionTint(for resolution: String) -> ColorToken {
  switch resolution {
  case "accepted": return .success
  case "declined": return .danger
  case "cancelled": return .secondary
  default: return .accent
  }
}

func noticeTitle(for kind: String) -> String {
  switch kind {
  case "auth": return "Authentication notice"
  case "rate_limit": return "Rate limit notice"
  case "hook": return "Hook notice"
  case "file_persist": return "File persistence"
  case "provider_health": return "Provider health"
  case "thread_error": return "Thread notice"
  case "warning": return "Warning"
  case "error": return "Error"
  case "config": return "Configuration notice"
  default: return "System notice"
  }
}

func noticeIcon(for kind: String) -> String {
  switch kind {
  case "auth": return "lock.trianglebadge.exclamationmark"
  case "rate_limit": return "speedometer"
  case "hook": return "bolt.badge.clock"
  case "file_persist": return "externaldrive.badge.checkmark"
  case "provider_health": return "waveform.path.ecg"
  case "thread_error": return "exclamationmark.bubble"
  case "warning": return "exclamationmark.triangle"
  case "error": return "xmark.octagon"
  case "config": return "gearshape"
  default: return "info.circle"
  }
}

func noticeTint(for kind: String) -> ColorToken {
  switch kind {
  case "auth", "thread_error", "error": return .danger
  case "rate_limit", "hook", "warning": return .warning
  case "provider_health": return .secondary
  default: return .accent
  }
}

func toolDisplayName(_ tool: String) -> String {
  let trimmed = tool.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return "Tool" }
  switch trimmed.lowercased() {
  case "image_generation": return "Image generation"
  case "image_view": return "Image viewed"
  case "computer_use", "computeruse": return "Computer Use"
  case "mcp_event": return "MCP"
  case "sleep": return "Sleep"
  default: break
  }
  if trimmed.hasPrefix("functions.") {
    return String(trimmed.split(separator: ".").last ?? Substring(trimmed))
  }
  if let separator = trimmed.firstIndex(of: ":") {
    let source = trimmed[..<separator].trimmingCharacters(in: .whitespacesAndNewlines)
    let action = trimmed[trimmed.index(after: separator)...].trimmingCharacters(in: .whitespacesAndNewlines)
    if !source.isEmpty, !action.isEmpty {
      return "\(source) · \(action.replacingOccurrences(of: "_", with: " "))"
    }
  }
  return trimmed
}

/// Strips the inline Markdown punctuation a collapsed preview would otherwise
/// show as literal (`**bold**`, `_italic_`, `` `code` ``, `[label](url)`,
/// `~~gone~~`, leading list/heading markers). Mirrors desktop
/// `stripInlineMarkdown` in chatTranscriptRows.ts and is deliberately
/// conservative: paired markers only, `_`/`*` only at word boundaries, so
/// `snake_case` and shell globs survive.
func workStripInlineMarkdown(_ value: String) -> String {
  let hasInlineMarker = value.contains { "*_`[]~#>+-".contains($0) }
  let hasOrderedMarker = value.range(of: #"(?m)^[ \t]{0,3}\d+[.)]\s"#, options: .regularExpression) != nil
  guard hasInlineMarker || hasOrderedMarker else { return value }
  var result = value
  result = result.replacingOccurrences(of: #"!?\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
  result = result.replacingOccurrences(of: #"`+([^`]+)`+"#, with: "$1", options: .regularExpression)
  result = result.replacingOccurrences(of: #"\*\*([^*]+)\*\*"#, with: "$1", options: .regularExpression)
  result = result.replacingOccurrences(of: #"__([^_]+)__"#, with: "$1", options: .regularExpression)
  result = result.replacingOccurrences(of: #"~~([^~]+)~~"#, with: "$1", options: .regularExpression)
  result = result.replacingOccurrences(
    of: #"(^|[^\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?=[^\w*]|$)"#,
    with: "$1$2",
    options: .regularExpression
  )
  result = result.replacingOccurrences(
    of: #"(^|[^\w_])_([^_\s](?:[^_\n]*[^_\s])?)_(?=[^\w_]|$)"#,
    with: "$1$2",
    options: .regularExpression
  )
  result = result
    .components(separatedBy: "\n")
    .map { line in
      line
        .replacingOccurrences(of: #"^\s{0,3}(?:#{1,6}\s+|>\s+)"#, with: "", options: .regularExpression)
        .replacingOccurrences(of: #"^\s{0,3}(?:[-+*]|\d+[.)])\s+"#, with: "", options: .regularExpression)
    }
    .joined(separator: "\n")
  return result
}

/// Collapses whitespace and truncates long inline tool/command previews.
/// Mirrors desktop `summarizeInlineText` in chatTranscriptRows.ts.
func workSummarizeInlineText(_ value: String, maxChars: Int = 120) -> String {
  let collapsed = workStripInlineMarkdown(value)
    .replacingOccurrences(of: "\n", with: " ")
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
  guard collapsed.count > maxChars else { return collapsed }
  return String(collapsed.prefix(max(1, maxChars - 1))) + "…"
}

/// Extracts the human-readable target from tool args JSON — file path, shell
/// command, search pattern, etc. Avoids leaking raw `{` from pretty-printed
/// JSON in collapsed work-log rows (desktop `entryArgText` parity).
func workToolArgPreview(toolName: String, argsText: String?) -> String? {
  let displayArgs = argsText.map { workMaskShellCommandArgsText(tool: toolName, argsText: $0) }
  guard let object = workJSONObject(from: displayArgs) else {
    guard let argsText = displayArgs else { return nil }
    let trimmed = argsText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let preview = workSummarizeInlineText(trimmed, maxChars: 140)
    return preview.isEmpty ? nil : preview
  }

  func stringValue(_ key: String) -> String? {
    guard let value = object[key] as? String else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  let suffix = toolDisplayName(toolName).lowercased()
  let target: String? = {
    switch suffix {
    case "read", "readfile":
      return stringValue("file_path") ?? stringValue("path")
    case "grep", "glob":
      return stringValue("pattern") ?? stringValue("path")
    case "ls", "listdir":
      return stringValue("path")
    case "write", "edit", "multiedit", "editfile", "writefile":
      return stringValue("file_path") ?? stringValue("path")
    case "notebookedit":
      return stringValue("notebook_path")
    case "bash", "exec_command", "shell":
      return stringValue("command") ?? stringValue("cmd")
    case "websearch":
      return stringValue("query")
    case "webfetch":
      return stringValue("url")
    case "gitdiff":
      return stringValue("path") ?? stringValue("ref")
    case "gitlog":
      return stringValue("ref")
    case "askuser":
      return stringValue("question")
    case "computer use", "computer_use":
      if let status = stringValue("status") { return "· \(status)" }
      // Cursor Cloud's typed `computerUse` call: its description, else the actions it ran.
      if let description = stringValue("description") { return description }
      guard let actions = object["actions"] as? [[String: Any]] else { return nil }
      let parts: [String] = actions.compactMap { action in
        guard let type = action["type"] as? String, !type.isEmpty else { return nil }
        if type == "type", let text = action["text"] as? String { return "type \"\(text.prefix(40))\"" }
        if type == "key", let key = action["key"] as? String { return "key \(key)" }
        if let at = action["coordinate"] as? [String: Any],
           let x = at["x"] as? NSNumber, let y = at["y"] as? NSNumber {
          return "\(type) (\(x), \(y))"
        }
        return type
      }
      guard !parts.isEmpty else { return nil }
      return parts.count > 4
        ? parts.prefix(4).joined(separator: " · ") + " · +\(parts.count - 4) more"
        : parts.joined(separator: " · ")
    case "mcp", "mcp_event":
      let joined = [stringValue("server"), stringValue("event")]
        .compactMap { $0 }
        .joined(separator: " · ")
      return joined.isEmpty ? nil : joined
    case "sleep":
      return stringValue("duration")
    case "delegate_parallel":
      if let tasks = object["tasks"] as? [Any] {
        return "\(tasks.count) task(s)"
      }
      return "0 task(s)"
    default:
      for key in ["file_path", "path", "command", "cmd", "query", "url", "pattern", "name"] {
        if let value = stringValue(key) { return value }
      }
      return nil
    }
  }()

  guard let target else { return nil }
  let preview = workSummarizeInlineText(target, maxChars: 140)
  return preview.isEmpty ? nil : preview
}

private func toolNameSuffix(_ tool: String) -> String {
  let normalized = tool.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if let last = normalized.split(separator: ".").last { return String(last) }
  return normalized
}

/// Tools that mutate the workspace. Used to partition adjacent tool/file
/// events between the read-only "Tool calls" panel and the "Files changed"
/// panel on the timeline.
func isCodeChangeToolName(_ tool: String) -> Bool {
  let suffix = toolNameSuffix(tool)
  let writeNames: Set<String> = [
    "edit", "multiedit", "write", "notebookedit",
    "applypatch", "apply_patch",
    "str_replace", "str_replace_based_edit_tool",
    "write_file", "edit_file", "create_file",
    "writefile", "editfile",
  ]
  return writeNames.contains(suffix)
}

func fileExtension(for mimeType: String?, fallback: String) -> String {
  guard let mimeType else { return fallback }
  if mimeType.contains("png") { return "png" }
  if mimeType.contains("jpeg") || mimeType.contains("jpg") { return "jpg" }
  if mimeType.contains("gif") { return "gif" }
  if mimeType.contains("webp") { return "webp" }
  if mimeType.contains("mov") { return "mov" }
  if mimeType.contains("mp4") { return "mp4" }
  return fallback
}

extension Font {
  func bold() -> Font {
    self.weight(.bold)
  }
}
