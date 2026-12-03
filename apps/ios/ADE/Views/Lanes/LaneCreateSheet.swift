import SwiftUI

/// Where a new lane is created: a project on another machine.
struct LaneCreateTarget: Equatable {
  /// A machine-marked project id (`syncFleetMarkedProjectId`).
  let projectId: String
  let rootPath: String?
}

/// Machines to create a lane on, least busy first; ties keep the given order
/// (the focused machine first).
func machineChoicesLeastBusyFirst<Choice>(_ choices: [Choice], runningCount: (Choice) -> Int) -> [Choice] {
  choices.enumerated()
    .sorted { (runningCount($0.element), $0.offset) < (runningCount($1.element), $1.offset) }
    .map(\.element)
}

/// A machine choice's second line: its running chats, and "least busy" first.
func machineChoiceSubtitle(runningCount: Int, isLeastBusy: Bool) -> String {
  let running = runningCount == 0 ? "Nothing running" : "\(runningCount) running"
  return isLeastBusy ? "\(running) · least busy" : running
}

/// A lane name as a branch's `{slug}`: lower-case words joined by `-`, at
/// most 60 characters (`laneBranchSlug` in `shared/laneBranchName.ts`).
func laneBranchSlug(_ value: String) -> String {
  var slug = ""
  var pendingDash = false
  for scalar in value.lowercased().unicodeScalars {
    if ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) {
      if pendingDash && !slug.isEmpty { slug.append("-") }
      pendingDash = false
      slug.unicodeScalars.append(scalar)
    } else {
      pendingDash = true
    }
  }
  var capped = String(slug.prefix(60))
  while capped.hasSuffix("-") { capped.removeLast() }
  return capped
}

/// A branch name as the user would type it: no `refs/heads/`, `refs/remotes/<remote>/`
/// or `origin/` prefix (`plainLaneStartBranch` in `shared/laneStart.ts`).
func plainLaneStartBranch(_ value: String?) -> String {
  var name = (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  if name.hasPrefix("refs/heads/") {
    name = String(name.dropFirst("refs/heads/".count))
  } else if name.hasPrefix("refs/remotes/") {
    name = String(name.dropFirst("refs/remotes/".count))
    if let slash = name.firstIndex(of: "/") {
      name = String(name[name.index(after: slash)...])
    }
  } else if name.hasPrefix("origin/") {
    name = String(name.dropFirst("origin/".count))
  }
  return name
}

/// The branches a new lane can start from, once each by plain name: local
/// branches first, then remote ones with no local copy.
func laneStartBranchChoices(_ branches: [GitBranchSummary]) -> [(name: String, branch: GitBranchSummary)] {
  var seen = Set<String>()
  var choices: [(name: String, branch: GitBranchSummary)] = []
  for branch in branches.filter({ !$0.isRemote }) + branches.filter(\.isRemote) {
    let plain = plainLaneStartBranch(branch.name)
    guard !plain.isEmpty, !(branch.isRemote && plain == "HEAD"), seen.insert(plain).inserted else { continue }
    choices.append((plain, branch))
  }
  return choices
}

// MARK: - Branch patterns (mirror of `shared/laneBranchName.ts`)

/// One piece of a branch pattern: fixed text, `{slug}`, `{user}`, or a custom `{name}`.
enum LaneBranchPatternPart: Equatable {
  case text(String)
  case slug
  case user
  case variable(String)
}

/// `[a-z][a-z0-9_-]*`: the shape of every `{token}` name.
private func isLaneBranchVarName(_ name: String) -> Bool {
  guard let first = name.unicodeScalars.first, ("a"..."z").contains(first) else { return false }
  return name.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" || $0 == "-" }
}

/// The pattern split into text and `{tokens}`, or nil when a brace or a name is malformed.
func parseLaneBranchPattern(_ pattern: String) -> [LaneBranchPatternPart]? {
  var parts: [LaneBranchPatternPart] = []
  var rest = Substring(pattern)
  while !rest.isEmpty {
    let open = rest.firstIndex(of: "{")
    let close = rest.firstIndex(of: "}")
    guard let open else {
      if close != nil { return nil }
      parts.append(.text(String(rest)))
      break
    }
    if let close, close < open { return nil }
    if open > rest.startIndex { parts.append(.text(String(rest[rest.startIndex..<open]))) }
    guard let close else { return nil }
    let name = String(rest[rest.index(after: open)..<close])
    guard isLaneBranchVarName(name) else { return nil }
    parts.append(name == "slug" ? .slug : name == "user" ? .user : .variable(name))
    rest = rest[rest.index(after: close)...]
  }
  return parts
}

/// The custom variables a pattern uses, in order, once each (never `slug` or `user`).
func extractCustomBranchVars(_ pattern: String) -> [String] {
  var names: [String] = []
  for part in parseLaneBranchPattern(pattern.trimmingCharacters(in: .whitespaces)) ?? [] {
    if case .variable(let name) = part, !names.contains(name) { names.append(name) }
  }
  return names
}

/// Only `{user}` before a final `{slug}`: its prefix names every branch, and
/// the host's `branchPrefix` says it all.
func isSimpleLaneBranchPattern(_ pattern: String) -> Bool {
  guard let parts = parseLaneBranchPattern(pattern.trimmingCharacters(in: .whitespaces)) else { return false }
  return parts.last == .slug
    && parts.filter({ $0 == .slug }).count == 1
    && !parts.contains(where: { if case .variable = $0 { return true } else { return false } })
}

/// Fixed pattern text git and every OS take as part of a branch name.
private func laneBranchPatternTextIsClean(_ text: String) -> Bool {
  let refused = CharacterSet(charactersIn: "\\~^:?*[]<>\"| \t\n").union(.controlCharacters)
  if text.unicodeScalars.contains(where: { refused.contains($0) }) { return false }
  if text.contains("..") || text.contains("@{") || text.contains("//") { return false }
  if text.hasPrefix("/") || text.hasPrefix("-") || text.hasPrefix(".") { return false }
  if text.hasSuffix("/") || text.hasSuffix(".") || text.hasSuffix(".lock") { return false }
  return !text.split(separator: "/").contains { $0.hasPrefix(".") || $0.hasSuffix(".lock") }
}

/// Why a branch name pattern can't be saved, or nil (`laneBranchPatternProblem`
/// on the desktop). The machine also refuses a prefix that clashes with a branch.
func laneBranchPatternProblem(_ pattern: String) -> String? {
  let trimmed = pattern.trimmingCharacters(in: .whitespaces)
  if trimmed.isEmpty { return "Enter a pattern with {slug}, the lane name." }
  guard trimmed.count <= 120 else { return "Keep the pattern under 120 characters." }
  guard let parts = parseLaneBranchPattern(trimmed) else {
    return "Write each variable as {name}: lower-case letters, digits, - and _, starting with a letter."
  }
  let slugs = parts.filter { $0 == .slug }.count
  if slugs == 0 { return "Put {slug}, the lane name, in the pattern." }
  if slugs > 1 { return "Use {slug} only once in the pattern." }
  if extractCustomBranchVars(trimmed).count > 8 { return "Use at most 8 variables in the pattern." }
  let sample = parts.map { part -> String in
    switch part {
    case .text(let text): return text
    case .slug: return "x"
    case .user: return "user"
    case .variable: return "v"
    }
  }.joined()
  return laneBranchPatternTextIsClean(sample) ? nil : "The pattern has characters a branch name can't contain."
}

/// One variable's value as it goes into a branch name: lower case, `[a-z0-9._-]`,
/// at most 40 characters (`sanitizeBranchVarValue` on the desktop).
func sanitizeBranchVarValue(_ value: String?) -> String {
  let folded = (value ?? "").folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).lowercased()
  var out = ""
  var pendingDash = false
  for scalar in folded.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars {
    let keep = ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) || scalar == "." || scalar == "_" || scalar == "-"
    if keep {
      if pendingDash { out.append("-") }
      pendingDash = false
      out.unicodeScalars.append(scalar)
    } else {
      pendingDash = true
    }
  }
  while out.contains("..") { out = out.replacingOccurrences(of: "..", with: "-") }
  while out.contains("--") { out = out.replacingOccurrences(of: "--", with: "-") }
  let ends = CharacterSet(charactersIn: ".-")
  out = out.trimmingCharacters(in: ends)
  if out.hasSuffix(".lock") { out = String(out.dropLast(5)).trimmingCharacters(in: ends) }
  return String(out.prefix(40)).trimmingCharacters(in: ends)
}

/// The value a variable takes from the person: sanitized, and empty when it is
/// not one of the variable's allowed values.
func acceptBranchVarValue(_ config: LaneBranchVarConfig?, _ raw: String?) -> String {
  let value = sanitizeBranchVarValue(raw)
  guard !value.isEmpty else { return "" }
  let allowed = config?.allowedValues ?? []
  return allowed.isEmpty || allowed.contains(where: { sanitizeBranchVarValue($0) == value }) ? value : ""
}

/// Every custom variable's value with no AI: a typed value, else the config's
/// default (fixed, manual, and agent and issue until something fills them).
func resolveLaneBranchVarValues(
  pattern: String,
  vars: [String: LaneBranchVarConfig]?,
  typed: [String: String]
) -> [String: String] {
  var values: [String: String] = [:]
  for name in extractCustomBranchVars(pattern) {
    let config = vars?[name]
    let value = acceptBranchVarValue(config, typed[name]).nonEmpty ?? acceptBranchVarValue(config, config?.defaultValue)
    if !value.isEmpty { values[name] = value }
  }
  return values
}

private let laneBranchSeparators = CharacterSet(charactersIn: "-_./")

/// The pattern rendered, an empty variable taking one separator next to it with it.
private func renderLaneBranchParts(
  _ parts: [LaneBranchPatternPart],
  slug: String,
  userSlug: String,
  values: [String: String]
) -> String {
  var out = ""
  var collapse = false
  for part in parts {
    var text: String
    switch part {
    case .text(let value): text = value
    case .slug: text = slug
    case .user: text = userSlug
    case .variable(let name):
      text = values[name] ?? ""
      if text.isEmpty {
        collapse = true
        continue
      }
    }
    if collapse, case .text = part {
      let lead = String(text.unicodeScalars.prefix { laneBranchSeparators.contains($0) })
      let trailCount = out.unicodeScalars.reversed().prefix { laneBranchSeparators.contains($0) }.count
      let trail = String(out.unicodeScalars.suffix(trailCount))
      if !lead.isEmpty && out.isEmpty {
        text = String(text.dropFirst(lead.count))
      } else if !lead.isEmpty && !trail.isEmpty {
        // `/` is a folder and outranks `_` or `-`.
        let keep = trail.contains("/") || lead.contains("/") ? "/" : trail
        out = String(out.dropLast(trail.count)) + keep
        text = String(text.dropFirst(lead.count))
      }
    }
    collapse = false
    out += text
  }
  if collapse {
    while let last = out.unicodeScalars.last, laneBranchSeparators.contains(last) { out.unicodeScalars.removeLast() }
  }
  while out.hasPrefix("/") { out.removeFirst() }
  return out
}

/// A new lane's branch from the project's pattern (`renderBranchPattern` on the
/// desktop): the lane name as `{slug}`, the variables' values, the fallback.
func renderLaneBranchPattern(
  _ pattern: String,
  laneName: String,
  user: String?,
  values: [String: String],
  fallback: LaneBranchFallbackConfig? = nil
) -> String {
  let slug = laneBranchSlug(laneName).nonEmpty ?? "lane"
  let userSlug = laneBranchSlug(user ?? "").nonEmpty ?? "user"
  let trimmed = pattern.trimmingCharacters(in: .whitespaces)
  let usable = laneBranchPatternProblem(trimmed) == nil ? trimmed : "daex/{slug}"
  let missing = extractCustomBranchVars(usable).contains { (values[$0] ?? "").isEmpty }
  var source = usable
  if missing, fallback?.mode == "fallback-pattern" {
    let fallbackPattern = fallback?.fallbackPattern?.trimmingCharacters(in: .whitespaces) ?? ""
    source = !fallbackPattern.isEmpty && laneBranchPatternProblem(fallbackPattern) == nil ? fallbackPattern : "daex/{slug}"
  }
  let rendered = renderLaneBranchParts(parseLaneBranchPattern(source) ?? [], slug: slug, userSlug: userSlug, values: values)
  return String(rendered.prefix(100)).trimmingCharacters(in: laneBranchSeparators.union(.whitespaces))
}

/// "ade/fix-login-bug": the branch a pattern gives a sample lane name, with a
/// believable value for each custom variable.
func laneBranchPatternExample(_ pattern: String, user: String?, vars: [String: LaneBranchVarConfig]? = nil) -> String {
  var values = resolveLaneBranchVarValues(pattern: pattern, vars: vars, typed: [:])
  for name in extractCustomBranchVars(pattern) where values[name] == nil {
    values[name] = sanitizeBranchVarValue(vars?[name]?.allowedValues?.first).nonEmpty
      ?? (name.contains("version") || name.contains("release") ? "v1.6.0" : name.contains("issue") ? "eng-123" : name)
  }
  return renderLaneBranchPattern(pattern, laneName: "Fix login bug", user: user, values: values)
}

private extension String {
  /// Nil for an empty string, for `??` chains.
  var nonEmpty: String? { isEmpty ? nil : self }
}

/// The lane that has `branch` checked out: the folder "Local + uncommitted"
/// copies from, and the lane an existing branch is already open in.
func laneHoldingBranch(_ branch: String, lanes: [LaneSummary]) -> LaneSummary? {
  guard !branch.isEmpty else { return nil }
  return lanes.first { $0.archivedAt == nil && plainLaneStartBranch($0.branchRef) == branch }
}

/// How a lane reads in a sentence: the primary lane is "Primary".
func laneHolderLabel(_ lane: LaneSummary) -> String {
  lane.displayName
}

/// Match the lane start sentence shown on desktop.
func laneStartSentence(_ on: LaneStart.On, sourceBranch: String, subject: String = "Lane") -> String {
  switch on {
  case .remote: return "\(subject) will be created from the latest \(sourceBranch) on the remote."
  case .local: return "\(subject) will be created from local \(sourceBranch), including commits you haven't pushed."
  case .uncommitted: return "\(subject) will be created from local \(sourceBranch), and uncommitted work will be copied over."
  }
}

struct LaneCreateSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }

  let primaryLane: LaneSummary?
  let lanes: [LaneSummary]
  let showsModePicker: Bool
  /// The project on another machine that a new lane goes to (a machine-marked
  /// project id). Nil for the focused machine.
  let target: LaneCreateTarget?
  let onComplete: @MainActor (String) async -> Void

  @State private var name = ""
  /// The branch the user typed; nil while it follows the lane name.
  @State private var editedBranchName: String?
  /// Values typed for the branch pattern's custom variables (`{version}`).
  @State private var typedBranchVars: [String: String] = [:]
  @State private var description = ""
  @State private var createMode: LaneCreateMode
  /// New branch: where it starts and what it brings. Pre-filled from the
  /// project's saved defaults unless the caller passed a start.
  @State private var start: LaneStart
  @State private var startIsPreset: Bool
  @State private var defaults: NewLaneDefaultsSnapshot?
  @State private var showsBranchList = false
  @State private var branchQuery = ""
  /// Existing branch: the branch the lane works on.
  @State private var selectedImportBranch = ""
  @State private var autoNameFromBranch: String?
  @State private var templates: [LaneTemplate] = []
  @State private var selectedTemplateId: String?
  @State private var branches: [GitBranchSummary] = []
  @State private var errorMessage: String?
  @State private var queuedNotice: String?
  @State private var busy = false
  @State private var envProgress: LaneEnvInitProgress?
  @State private var envPhase: EnvSetupPhase = .form
  @State private var envPolling = false
  @State private var envPollTask: Task<Void, Never>?
  @State private var selectedColorHex: String?

  private enum EnvSetupPhase {
    case form
    case progress
  }

  init(
    primaryLane: LaneSummary?,
    lanes: [LaneSummary],
    initialMode: LaneCreateMode = .newBranch,
    initialStart: LaneStart? = nil,
    showsModePicker: Bool = true,
    target: LaneCreateTarget? = nil,
    onComplete: @escaping @MainActor (String) async -> Void
  ) {
    self.primaryLane = primaryLane
    self.lanes = lanes
    self.showsModePicker = showsModePicker
    self.target = target
    self.onComplete = onComplete
    _createMode = State(initialValue: initialMode)
    _start = State(initialValue: initialStart ?? .builtInDefault)
    _startIsPreset = State(initialValue: initialStart != nil)
    _showsBranchList = State(initialValue: initialStart?.from == .branch)
  }

  var body: some View {
    Group {
      if showsModePicker {
        NavigationStack {
          content
        }
      } else {
        content
      }
    }
  }

  @ViewBuilder
  private var content: some View {
    if envPhase == .progress {
      envProgressContent
    } else {
      formContent
    }
  }

  @ViewBuilder
  private var envProgressContent: some View {
    ScrollView {
      VStack(spacing: 14) {
        LaneEnvInitProgressPanel(
          progress: envProgress,
          isPolling: envPolling,
          onDone: {
            envPollTask?.cancel()
            envPollTask = nil
            dismiss()
          }
        )
      }
      .padding(16)
    }
    .adeScreenBackground()
    .adeNavigationGlass()
    .navigationTitle("Setting up lane")
    .navigationBarTitleDisplayMode(.inline)
    .interactiveDismissDisabled(envProgress?.overallStatus == "running")
    .onDisappear {
      envPollTask?.cancel()
      envPollTask = nil
    }
  }

  @ViewBuilder
  private var formContent: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        LaneFormSection(title: "Create lane", subtitle: createMode.help) {
          VStack(alignment: .leading, spacing: 10) {
            if showsModePicker {
              ADEKitSegmented(
                selection: $createMode,
                options: LaneCreateMode.allCases.map { (value: $0, title: $0.title) }
              )
            }
            LaneTextField("Lane name", text: $name)
            if createMode == .newBranch {
              if !customBranchVarNames.isEmpty {
                branchVarFields
              }
              LaneTextField("Branch name", text: branchNameBinding)
            }
            LaneTextField("Description", text: $description)
          }
        }

        switch createMode {
        case .newBranch:
          startFromSection
          onSection
        case .existingBranch:
          existingBranchSection
        }

        LaneFormSection(title: "Color") {
          VStack(alignment: .leading, spacing: 8) {
            if let hex = selectedColorHex, let name = LaneColorPalette.name(forHex: hex) {
              Text(name)
                .font(.system(size: 12.5))
                .foregroundStyle(ADEColor.textSecondary)
            }
            LaneColorSwatchPicker(
              selectedHex: selectedColorHex,
              usedColors: LaneColorPalette.colorsInUse(amongLanes: lanes)
            ) { next in
              selectedColorHex = next
            }
          }
        }

        LaneFormSection(title: "Template") {
          VStack(spacing: 0) {
            templateRow(id: nil, name: "None", description: "Skip environment setup.")
            ForEach(templates) { template in
              Rectangle().fill(ADEKit.rule).frame(height: 0.75)
              templateRow(id: template.id, name: template.name, description: template.description)
            }
          }
        }

        if let notice = queuedNotice {
          ADENoticeCard(
            title: "Queued on machine",
            message: notice,
            icon: "arrow.trianglehead.2.clockwise.rotate.90",
            tint: ADEColor.warning,
            actionTitle: "Dismiss",
            action: { self.queuedNotice = nil }
          )
        }

        if let errorMessage {
          ADESettingsNotice(message: errorMessage, tone: .crit)
        }
      }
      .padding(16)
    }
    .adeScreenBackground()
    .adeNavigationGlass()
    .navigationTitle(showsModePicker ? "New lane" : createMode.title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        Button("Cancel") { dismiss() }
          .disabled(busy)
      }
      ToolbarItem(placement: .confirmationAction) {
        Button("Create") {
          Task { await submit() }
        }
        .disabled(!canSubmit || busy)
      }
    }
    .task {
      await loadOptions()
    }
  }

  // MARK: - New branch

  /// The branch the start points at right now: the project's default branch,
  /// the primary lane's branch, or the one picked.
  private var startSourceBranch: String {
    switch start.from {
    case .branch:
      return plainLaneStartBranch(start.branch)
    case .primary:
      if let defaults { return plainLaneStartBranch(defaults.primaryBranch) }
      return plainLaneStartBranch(primaryLane?.branchRef)
    case .default:
      if let defaults { return plainLaneStartBranch(defaults.defaultBranch) }
      return plainLaneStartBranch(primaryLane?.baseRef)
    }
  }

  /// The lane whose uncommitted changes "Local + uncommitted" copies.
  private var startHolder: LaneSummary? {
    laneHoldingBranch(startSourceBranch, lanes: lanes)
  }

  private var uncommittedBlocked: Bool { startHolder == nil }

  private var uncommittedBlockedReason: String {
    let source = startSourceBranch
    return "\(source.isEmpty ? "This branch" : source) isn't open in any lane, so there are no uncommitted changes to copy."
  }

  private var startFromSection: some View {
    LaneFormSection(title: "Start from") {
      VStack(alignment: .leading, spacing: 10) {
        LaneChoiceRow(
          title: "Default branch",
          subtitle: defaultBranchLabel,
          systemImage: "arrow.triangle.branch",
          isSelected: start.from == .default
        ) {
          chooseStart(.default)
        }
        Rectangle().fill(ADEKit.rule).frame(height: 0.75)
        LaneChoiceRow(
          title: "Primary lane's branch",
          subtitle: primaryBranchLabel,
          systemImage: "house",
          isSelected: start.from == .primary
        ) {
          chooseStart(.primary)
        }
        Rectangle().fill(ADEKit.rule).frame(height: 0.75)
        LaneChoiceRow(
          title: "A specific branch",
          subtitle: start.from == .branch ? plainLaneStartBranch(start.branch) : nil,
          systemImage: "list.bullet",
          isSelected: start.from == .branch
        ) {
          showsBranchList = true
          if start.from != .branch {
            start = LaneStart(from: .branch, branch: start.branch, on: start.on)
          }
        }
        if showsBranchList && start.from == .branch {
          branchSearchField
          branchOptionList(
            items: startBranchItems,
            emptyText: branches.isEmpty ? "No branches found." : "No branches match.",
            selected: plainLaneStartBranch(start.branch)
          ) { item in
            start = LaneStart(from: .branch, branch: item.id, on: start.on)
          }
        }
      }
    }
  }

  private var defaultBranchLabel: String? {
    let branch = defaults.map { plainLaneStartBranch($0.defaultBranch) } ?? plainLaneStartBranch(primaryLane?.baseRef)
    return branch.isEmpty ? nil : branch
  }

  private var primaryBranchLabel: String {
    let branch = defaults.map { plainLaneStartBranch($0.primaryBranch) } ?? plainLaneStartBranch(primaryLane?.branchRef)
    return branch.isEmpty ? "no branch checked out" : branch
  }

  private func chooseStart(_ from: LaneStart.From) {
    showsBranchList = false
    start = LaneStart(from: from, on: start.on)
  }

  private var onSection: some View {
    LaneFormSection(title: "On") {
      VStack(alignment: .leading, spacing: 8) {
        ADEKitSegmented(
          selection: Binding(
            get: { start.on },
            set: { on in
              // "Local + uncommitted" needs a lane with this branch open.
              if on == .uncommitted && uncommittedBlocked {
                ADEHaptics.warning()
                return
              }
              start.on = on
            }
          ),
          options: LaneStart.On.allCases.map { (value: $0, title: $0.title) }
        )
        if start.on == .uncommitted && uncommittedBlocked {
          hintText(uncommittedBlockedReason, warn: true)
        } else {
          hintText(laneStartSentence(start.on, sourceBranch: startSourceBranch), warn: false)
          if uncommittedBlocked {
            hintText("Local + uncommitted is off: \(uncommittedBlockedReason)", warn: false)
          }
        }
      }
    }
  }

  // MARK: - Existing branch

  /// A branch already open in a lane is that lane; it cannot get a second one.
  private var importHolder: LaneSummary? {
    laneHoldingBranch(plainLaneStartBranch(selectedImportBranch), lanes: lanes)
  }

  private var existingBranchSection: some View {
    LaneFormSection(title: "Branch") {
      VStack(alignment: .leading, spacing: 10) {
        branchSearchField
        branchOptionList(
          items: importBranchItems,
          emptyText: branches.isEmpty ? "No branches found." : "No branches match.",
          selected: selectedImportBranch
        ) { item in
          chooseImportBranch(item.id)
        }
        if let importHolder, !selectedImportBranch.isEmpty {
          hintText(
            "\(plainLaneStartBranch(selectedImportBranch)) is already open in \(laneHolderLabel(importHolder)). A branch can only be open in one lane at a time.",
            warn: true
          )
        } else if !selectedImportBranch.isEmpty {
          hintText("No new branch is made. The lane's commits go onto \(plainLaneStartBranch(selectedImportBranch)).", warn: false)
        } else {
          hintText("The lane works directly on the branch you pick.", warn: false)
        }
      }
    }
  }

  /// Picking a branch names the lane after it, until the user types a name.
  private func chooseImportBranch(_ branch: String) {
    selectedImportBranch = branch
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed == autoNameFromBranch {
      let next = plainLaneStartBranch(branch)
      name = next
      autoNameFromBranch = next
    }
  }

  // MARK: - Branch lists

  private struct BranchItem: Identifiable {
    /// The value the choice stores: a plain name (new branch) or the ref (existing branch).
    let id: String
    let title: String
    let subtitle: String?
    let isRemote: Bool
  }

  /// Every branch a lane can start from, once each: local branches, plus
  /// remote branches with no local copy, by plain name.
  private var startBranchItems: [BranchItem] {
    filteredBranchItems(laneStartBranchChoices(branches).map { plain, branch in
      branch.isRemote
        ? BranchItem(id: plain, title: plain, subtitle: "remote only", isRemote: true)
        : BranchItem(id: plain, title: plain, subtitle: branchSubtitle(plain: plain, isCurrent: branch.isCurrent), isRemote: false)
    })
  }

  /// Every branch as git lists it, local first.
  private var importBranchItems: [BranchItem] {
    let ordered = branches.filter { !$0.isRemote } + branches.filter(\.isRemote)
    let items = ordered
      .filter { !$0.name.hasSuffix("/HEAD") }
      .map { branch in
        BranchItem(
          id: branch.name,
          title: branch.name,
          subtitle: branch.isRemote ? "remote" : branchSubtitle(plain: plainLaneStartBranch(branch.name), isCurrent: branch.isCurrent),
          isRemote: branch.isRemote
        )
      }
    return filteredBranchItems(items)
  }

  private func branchSubtitle(plain: String, isCurrent: Bool) -> String? {
    if let holder = laneHoldingBranch(plain, lanes: lanes) {
      return "in \(laneHolderLabel(holder))"
    }
    return isCurrent ? "current" : nil
  }

  private func filteredBranchItems(_ items: [BranchItem]) -> [BranchItem] {
    let query = branchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return items }
    return items.filter { $0.title.localizedCaseInsensitiveContains(query) }
  }

  @ViewBuilder
  private var branchSearchField: some View {
    if branches.count > 6 {
      LaneTextField("Search branches", text: $branchQuery)
    }
  }

  @ViewBuilder
  private func branchOptionList(
    items: [BranchItem],
    emptyText: String,
    selected: String,
    onSelect: @escaping (BranchItem) -> Void
  ) -> some View {
    if items.isEmpty {
      Text(emptyText)
        .font(.caption)
        .foregroundStyle(ADEColor.textMuted)
    } else if items.count > 4 {
      ScrollView {
        branchOptionStack(items: items, selected: selected, onSelect: onSelect)
      }
      .frame(maxHeight: 320)
      .scrollBounceBehavior(.basedOnSize)
    } else {
      branchOptionStack(items: items, selected: selected, onSelect: onSelect)
    }
  }

  private func branchOptionStack(
    items: [BranchItem],
    selected: String,
    onSelect: @escaping (BranchItem) -> Void
  ) -> some View {
    LaneChoiceList(items: items) { item in
      LaneChoiceRow(
        title: item.title,
        subtitle: item.subtitle,
        systemImage: item.isRemote ? "cloud" : "arrow.triangle.branch",
        isSelected: selected == item.id
      ) {
        onSelect(item)
      }
    }
  }

  private func hintText(_ text: String, warn: Bool) -> some View {
    Text(text)
      .font(.system(size: 12.5))
      .foregroundStyle(warn ? ADEColor.warning : ADEColor.textSecondary)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Load and submit

  /// The lane whose checkout lists the branches: the primary lane, else any
  /// lane of the same machine.
  private var branchListLaneId: String? {
    primaryLane?.id ?? lanes.first { $0.archivedAt == nil }?.id
  }

  @MainActor
  private func loadOptions() async {
    if selectedColorHex == nil {
      selectedColorHex = LaneColorPalette.nextAvailableColor(amongLanes: lanes)
    }
    // An older brain has no saved defaults: keep the built-in start.
    let snapshot = await syncService.fetchNewLaneDefaults(
      targetProjectId: target?.projectId,
      targetProjectRootPath: target?.rootPath
    )
    defaults = snapshot
    if let snapshot, !startIsPreset {
      start = snapshot.defaults.start
      showsBranchList = snapshot.defaults.start.from == .branch
    }
    do {
      let loadedTemplates = try await syncService.fetchLaneTemplates()
      templates = loadedTemplates
      let defaultTemplateId: String?
      if let snapshot {
        defaultTemplateId = snapshot.defaults.templateId
      } else {
        defaultTemplateId = try? await syncService.fetchDefaultLaneTemplateId()
      }
      if let defaultTemplateId, loadedTemplates.contains(where: { $0.id == defaultTemplateId }) {
        selectedTemplateId = defaultTemplateId
      } else {
        selectedTemplateId = nil
      }
      if let branchListLaneId {
        branches = try await syncService.listBranches(laneId: branchListLaneId)
      }
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  private func submit() async {
    do {
      busy = true
      errorMessage = nil
      let created: LaneSummary
      switch createMode {
      case .newBranch:
        // Only a typed name is sent; a followed one is the host's to make
        // unique (it adds the lane's id when the name is taken).
        let typedBranch = editedBranchName?.trimmingCharacters(in: .whitespacesAndNewlines)
        created = try await syncService.createLane(
          name: name,
          description: description,
          start: start,
          branchName: typedBranch?.isEmpty == false ? typedBranch : nil,
          branchVars: typedBranchVarValues,
          targetProjectId: target?.projectId,
          targetProjectRootPath: target?.rootPath
        )
      case .existingBranch:
        created = try await syncService.importBranch(
          branchRef: selectedImportBranch,
          name: name,
          description: description,
          targetProjectId: target?.projectId,
          targetProjectRootPath: target?.rootPath
        )
      }

      if let hex = selectedColorHex, !hex.isEmpty {
        do {
          try await syncService.updateLaneAppearance(created.id, color: hex)
        } catch {
          // Non-fatal: lane was created, color failed (likely uniqueness collision).
        }
      }

      await onComplete(created.id)

      if let templateId = selectedTemplateId {
        envProgress = nil
        envPhase = .progress
        busy = false
        startEnvProgress(laneId: created.id, templateId: templateId)
        return
      }

      dismiss()
    } catch let queuedError as QueuedRemoteCommandError {
      queuedNotice = queuedError.errorDescription
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
    busy = false
  }

  /// The project's branch pattern on the lane's machine, with the lane name
  /// as `{slug}`, until the user edits it; clearing it follows the name again.
  private var branchNameBinding: Binding<String> {
    Binding(
      get: { editedBranchName ?? followedBranchName },
      set: { next in editedBranchName = next.trimmingCharacters(in: .whitespaces).isEmpty ? nil : next }
    )
  }

  private var followedBranchName: String {
    let slug = laneBranchSlug(name)
    guard !slug.isEmpty else { return "" }
    // A pattern with variables or text after `{slug}` renders here as the
    // host renders it; the host still has the last word on the name.
    if let pattern = defaults?.defaults.branchPattern, defaults?.branchPrefix != nil,
       laneBranchPatternProblem(pattern) == nil, !isSimpleLaneBranchPattern(pattern) {
      return renderLaneBranchPattern(
        pattern,
        laneName: name,
        user: defaults?.branchUser,
        values: resolveLaneBranchVarValues(pattern: pattern, vars: defaults?.defaults.branchVars, typed: typedBranchVars),
        fallback: defaults?.defaults.branchFallback
      )
    }
    // Older hosts send no prefix and name branches `ade/<slug>-<id>` themselves.
    return (defaults?.branchPrefix ?? "ade/") + slug
  }

  /// The custom variables of the project's pattern; empty for older hosts and simple patterns.
  private var customBranchVarNames: [String] {
    guard defaults?.branchPrefix != nil, let pattern = defaults?.defaults.branchPattern else { return [] }
    return extractCustomBranchVars(pattern)
  }

  /// Only what the person typed goes to the host; it fills the rest from the
  /// saved config itself (and an agent variable left alone stays its to fill).
  private var typedBranchVarValues: [String: String]? {
    var out: [String: String] = [:]
    for name in customBranchVarNames {
      let value = acceptBranchVarValue(defaults?.defaults.branchVars?[name], typedBranchVars[name])
      if !value.isEmpty { out[name] = value }
    }
    return out.isEmpty ? nil : out
  }

  /// One compact row per custom variable: a menu for a list of allowed
  /// values, else a field. A value the config gives shows as the hint.
  @ViewBuilder
  private var branchVarFields: some View {
    VStack(spacing: 6) {
      ForEach(customBranchVarNames, id: \.self) { name in
        let config = defaults?.defaults.branchVars?[name]
        let saved = acceptBranchVarValue(config, config?.defaultValue)
        HStack(spacing: 10) {
          Text("{\(name)}")
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(1)
            .frame(minWidth: 72, alignment: .leading)
          if let allowed = config?.allowedValues, !allowed.isEmpty {
            Menu {
              Button("None") { typedBranchVars[name] = "" }
              ForEach(allowed, id: \.self) { value in
                Button(value) { typedBranchVars[name] = value }
              }
            } label: {
              HStack(spacing: 6) {
                let current = typedBranchVars[name]?.isEmpty == false ? typedBranchVars[name]! : saved
                Text(current.isEmpty ? "Choose" : current)
                  .font(.system(size: 13, design: .monospaced))
                  .foregroundStyle(current.isEmpty ? ADEColor.textSecondary : ADEColor.textPrimary)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                  .font(.system(size: 10, weight: .semibold))
                  .foregroundStyle(ADEColor.textSecondary)
              }
              .padding(.horizontal, 12)
              .frame(minHeight: 40)
              .frame(maxWidth: .infinity)
              .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .accessibilityLabel("{\(name)}")
          } else {
            TextField(
              branchVarPlaceholder(config, saved: saved),
              text: Binding(
                get: { typedBranchVars[name] ?? "" },
                set: { typedBranchVars[name] = $0 }
              )
            )
            .textFieldStyle(.plain)
            .font(.system(size: 13, design: .monospaced))
            .foregroundStyle(ADEColor.textPrimary)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled(true)
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityLabel("{\(name)}")
          }
        }
      }
    }
  }

  private func branchVarPlaceholder(_ config: LaneBranchVarConfig?, saved: String) -> String {
    if !saved.isEmpty { return saved }
    switch config?.source {
    case "issue": return "From the issue"
    case "agent": return "AI fills it"
    default: return "Type a value"
    }
  }

  private var canSubmit: Bool {
    guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
    switch createMode {
    case .newBranch:
      if start.from == .branch && plainLaneStartBranch(start.branch).isEmpty { return false }
      if start.on == .uncommitted && uncommittedBlocked { return false }
      return true
    case .existingBranch:
      return !selectedImportBranch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && importHolder == nil
    }
  }

  @ViewBuilder
  private func templateRow(id: String?, name: String, description: String?) -> some View {
    let isSelected = (selectedTemplateId ?? "") == (id ?? "")
    Button {
      selectedTemplateId = id
    } label: {
      HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 4) {
          Text(name)
            .font(.system(size: 14.5, weight: isSelected ? .semibold : .regular))
            .foregroundStyle(ADEColor.textPrimary)
          if let description, !description.isEmpty {
            Text(description)
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textSecondary)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        Spacer(minLength: 8)
        if isSelected {
          Image(systemName: "checkmark")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(ADEColor.accent)
            .padding(.top, 2)
        }
      }
      .padding(.vertical, 9)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isSelected ? [.isSelected, .isButton] : [.isButton])
  }

  private func startEnvProgress(laneId: String, templateId: String) {
    envPollTask?.cancel()
    envPolling = true
    let task = Task { @MainActor in
      do {
        envProgress = try await syncService.applyLaneTemplate(laneId: laneId, templateId: templateId)
      } catch let queuedError as QueuedRemoteCommandError {
        queuedNotice = queuedError.errorDescription
        envPolling = false
        return
      } catch {
        ADEHaptics.error()
        errorMessage = error.localizedDescription
        envPolling = false
        return
      }

      while !Task.isCancelled {
        if let progress = envProgress, progress.overallStatus != "running" {
          break
        }
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        if Task.isCancelled { break }
        do {
          if let next = try await syncService.fetchLaneEnvStatus(laneId: laneId) {
            envProgress = next
            if next.overallStatus != "running" { break }
          }
        } catch is CancellationError {
          break
        } catch {
          if Task.isCancelled { break }
          ADEHaptics.error()
          errorMessage = error.localizedDescription
          break
        }
      }
      envPolling = false
    }
    envPollTask = task
  }
}
