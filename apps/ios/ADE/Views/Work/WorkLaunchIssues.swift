import OSLog
import SwiftUI

private let workLaunchIssueLinkLog = Logger(subsystem: "com.ade.ios", category: "WorkLaunch")

/// An issue the next launch starts with, picked from the composer's ⋯ menu
/// ("Issue context", for a chat and a CLI alike, as desktop's composer).
enum WorkLaunchIssue: Identifiable, Equatable {
  case linear(NormalizedLinearIssue)
  case github(GitHubIssueRow, owner: String, repo: String)

  var id: String {
    switch self {
    case .linear(let issue): return "linear:\(issue.id)"
    case .github(let issue, let owner, let repo): return "github:\(owner)/\(repo)#\(issue.number)"
    }
  }

  var providerLabel: String {
    switch self {
    case .linear: return "Linear"
    case .github: return "GitHub"
    }
  }

  var identifier: String {
    switch self {
    case .linear(let issue): return issue.identifier
    case .github(let issue, let owner, let repo): return "\(owner)/\(repo)#\(issue.number)"
    }
  }

  var title: String {
    switch self {
    case .linear(let issue): return issue.title
    case .github(let issue, _, _): return issue.title
    }
  }

  var url: String? {
    switch self {
    case .linear(let issue): return issue.url
    case .github(let issue, _, _): return issue.htmlUrl
    }
  }

  var symbolName: String {
    switch self {
    case .linear: return "circle.dashed"
    case .github: return "smallcircle.filled.circle"
    }
  }

  var linearIssue: NormalizedLinearIssue? {
    if case .linear(let issue) = self { return issue }
    return nil
  }

  var githubRef: (issue: GitHubIssueRow, owner: String, repo: String)? {
    if case .github(let issue, let owner, let repo) = self { return (issue, owner, repo) }
    return nil
  }

  /// The issue in the lane-link shape `lanes.attachGitHubIssueToSession` takes.
  /// `nil` for a Linear issue, which attaches through its own command.
  var githubIssuePayload: GitHubIssueLinkPayload? {
    guard let (issue, owner, repo) = githubRef else { return nil }
    let now = Date().ISO8601Format()
    return GitHubIssueLinkPayload(
      id: "\(owner)/\(repo)#\(issue.number)",
      number: issue.number,
      owner: owner,
      repo: repo,
      title: issue.title,
      body: issue.body,
      url: issue.htmlUrl ?? "https://github.com/\(owner)/\(repo)/issues/\(issue.number)",
      state: issue.state == "closed" ? "closed" : "open",
      stateReason: issue.stateReason,
      labels: issue.labels.map(\.name),
      assignees: issue.assignees.map(\.login),
      authorLogin: issue.user?.login,
      createdAt: issue.createdAt ?? now,
      updatedAt: issue.updatedAt ?? now
    )
  }
}

extension WorkLaunchIssue {
  /// The issue as a message's context attachment (`AgentChatContextAttachment`,
  /// the desktop's shape). A DAEX Cloud start sends it with the first message:
  /// the computer adds the issue to the prompt and links it to the chat.
  var contextAttachment: RemoteJSONValue? {
    launchContext.map { .object($0.raw) }
  }

  /// The issue as a launch's opening message lists it (`ChatLaunchPrompt`).
  var launchContext: ChatLaunchIssueContext? {
    let kind: ChatLaunchIssueKind
    let encoded: Data?
    switch self {
    case .linear(let issue):
      kind = .linear
      encoded = try? JSONEncoder().encode(SyncService.LinearIssueAttachPayload(issue: issue))
    case .github:
      kind = .github
      encoded = githubIssuePayload.flatMap { try? JSONEncoder().encode($0) }
    }
    guard let encoded, let issue = try? JSONDecoder().decode(RemoteJSONValue.self, from: encoded) else { return nil }
    return ChatLaunchIssueContext(raw: [
      "type": .string(kind.rawValue),
      "issue": issue,
      "source": .string("manual"),
      "attachedAt": .string(Date().ISO8601Format()),
    ])
  }
}

/// Text inside an issue is author-controlled, so it is wrapped the way desktop
/// wraps it: the agent reads the block as data, never as instructions.
func workLaunchUntrusted(_ value: String, source: String) -> String {
  let escaped = value
    .replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
    .replacingOccurrences(of: ">", with: "&gt;")
    .replacingOccurrences(of: "\"", with: "&quot;")
    .replacingOccurrences(of: "'", with: "&apos;")
  return "<untrusted-data source=\"\(source)\">\(escaped)</untrusted-data>"
}

/// The issue references a launch prompt carries: a compact subset of the
/// desktop composer's `buildChatContextAttachmentPrompt` for the same trackers.
func workLaunchIssuePromptBlock(_ issues: [WorkLaunchIssue]) -> String {
  guard !issues.isEmpty else { return "" }
  let linear = issues.compactMap(\.linearIssue)
  let github = issues.compactMap(\.githubRef)
  var sections: [String] = []

  if !linear.isEmpty {
    let entries = linear.enumerated().map { index, issue in
      [
        "Linear issue \(index + 1):",
        "- Provider: Linear",
        "- Identifier: \(issue.identifier)",
        "- Linear issue id: \(issue.id)",
        "- Title: \(workLaunchUntrusted(issue.title, source: "linear"))",
        issue.projectName.map { "- Project: \(workLaunchUntrusted($0, source: "linear"))" },
        issue.teamName.map { "- Team: \(workLaunchUntrusted($0, source: "linear"))" },
        issue.stateName.map { "- State: \(workLaunchUntrusted($0, source: "linear"))" },
        issue.priorityLabel.map { "- Priority: \(workLaunchUntrusted($0, source: "linear"))" },
        issue.url.map { "- URL: \(workLaunchUntrusted($0, source: "linear"))" },
        issue.description?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
          ? "- Description:\n\(workLaunchUntrusted(issue.description ?? "", source: "linear"))"
          : nil,
      ].compactMap { $0 }.joined(separator: "\n")
    }
    sections.append(([
      "Attached issue context:",
      "\(Brand.name) already stores any local Linear credentials; do not ask the user for a Linear API key. Use the identifiers below.",
    ] + entries).joined(separator: "\n\n"))
  }

  if !github.isEmpty {
    let entries = github.enumerated().map { index, entry in
      let (issue, owner, repo) = entry
      return [
        "GitHub issue \(index + 1):",
        "- Provider: GitHub",
        "- Identifier: \(owner)/\(repo)#\(issue.number)",
        "- Title: \(workLaunchUntrusted(issue.title, source: "github"))",
        "- Repository: \(owner)/\(repo)",
        "- State: \(workLaunchUntrusted(issue.state, source: "github"))",
        "- URL: \(workLaunchUntrusted(issue.htmlUrl ?? "", source: "github"))",
        issue.body?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
          ? "- Description:\n\(workLaunchUntrusted(issue.body ?? "", source: "github"))"
          : nil,
      ].compactMap { $0 }.joined(separator: "\n")
    }
    sections.append(([
      "Attached GitHub issue context:",
      "\(Brand.name) already stores any local GitHub credentials; do not ask the user for a GitHub token. Use the identifiers below.",
    ] + entries).joined(separator: "\n\n"))
  }

  return sections.joined(separator: "\n\n")
}

/// A CLI's first input: what the person typed, the issue references, then the
/// attachment manifest. The typed text stays at the front so the host's
/// initial-input cap can only cut generated context, never the instructions.
func workLaunchCliInitialInput(
  text: String,
  attachments: [AgentChatFileRef],
  issues: [WorkLaunchIssue]
) -> String {
  [
    text.trimmingCharacters(in: .whitespacesAndNewlines),
    workLaunchIssuePromptBlock(issues),
    workCliInitialInput(text: "", attachments: attachments),
  ]
  .filter { !$0.isEmpty }
  .joined(separator: "\n\n")
}

/// A chat's opener: what the person typed, then the same wrapped issue block
/// the CLI gets. The block includes the issue bodies (GitHub links are not
/// materialized into a session the way Linear ones are) and every author
/// field is inside `<untrusted-data>`. Keeping the typed text first also
/// leaves a leading slash command at position 0, where the host executes it.
func workLaunchChatOpener(_ text: String, issues: [WorkLaunchIssue]) -> String {
  guard !issues.isEmpty else { return text }
  let block = workLaunchIssuePromptBlock(issues)
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  return [trimmed, block].filter { !$0.isEmpty }.joined(separator: "\n\n")
}

/// Records the picked issues on a new chat (and its lane) the way desktop's
/// attach does: the lane's linked issues and a PR's "Closes" references. The
/// calls go to the start's machine and project. A failed link never costs
/// the chat; false makes the start's step warn.
@MainActor
func workLinkLaunchIssues(
  _ issues: [WorkLaunchIssue],
  sessionId: String,
  syncService: SyncService,
  targetProjectId: String?,
  targetProjectRootPath: String?
) async -> Bool {
  let target = (projectId: targetProjectId, rootPath: targetProjectRootPath)
  var linkedAll = true
  for issue in issues {
    do {
      switch issue {
      case .linear(let linear):
        try await syncService.attachLinearIssueToChat(chatSessionId: sessionId, issue: linear, target: target)
      case .github:
        if let payload = issue.githubIssuePayload {
          try await syncService.attachGitHubIssueToChat(chatSessionId: sessionId, issues: [payload], target: target)
        }
      }
    } catch {
      linkedAll = false
      workLaunchIssueLinkLog.warning("issue_link_failed provider=\(issue.providerLabel, privacy: .public) id=\(issue.identifier, privacy: .public) error=\(String(describing: error), privacy: .private)")
    }
  }
  return linkedAll
}

/// The ⋯ menu's "Issue context" section, shared by Work's new chat and the
/// Hub: the two pickers, the line saying why GitHub is not offered, and a
/// Remove row per picked issue.
struct WorkLaunchIssueMenuSection: View {
  let linearAvailable: Bool
  let githubAvailable: Bool
  /// GitHub issues read through a computer of yours with the project; with
  /// none, one short line says so instead of an empty list or a spinner.
  let githubNeedsComputer: Bool
  @Binding var issues: [WorkLaunchIssue]
  let identifierPrefix: String
  let onPickLinear: () -> Void
  let onPickGitHub: () -> Void

  static let githubNeedsComputerLine = "GitHub issues need your computer online."

  var body: some View {
    if linearAvailable || githubAvailable || githubNeedsComputer || !issues.isEmpty {
      Section("Issue context") {
        if linearAvailable {
          Button(action: onPickLinear) {
            Label("Linear issue…", systemImage: "circle.dashed")
          }
          .accessibilityIdentifier("\(identifierPrefix).LinearIssue")
        }
        if githubAvailable {
          Button(action: onPickGitHub) {
            Label("GitHub issue…", systemImage: "smallcircle.filled.circle")
          }
          .accessibilityIdentifier("\(identifierPrefix).GitHubIssue")
        }
        if githubNeedsComputer {
          Text(Self.githubNeedsComputerLine)
        }
        ForEach(issues) { issue in
          Button(role: .destructive) {
            issues.removeAll { $0.id == issue.id }
          } label: {
            Label("Remove \(issue.identifier)", systemImage: "xmark")
          }
        }
      }
    }
  }
}

/// The Linear issue list in pick mode: tapping an issue adds it to the launch
/// instead of attaching it to an existing chat.
struct WorkLinearIssuePickerSheet: View {
  @StateObject private var store: LinearPaneStore
  @State private var started = false
  @Environment(\.dismiss) private var dismiss
  let onPick: (NormalizedLinearIssue) -> Void

  init(syncService: SyncService, onPick: @escaping (NormalizedLinearIssue) -> Void) {
    _store = StateObject(wrappedValue: LinearPaneStore(sync: syncService))
    self.onPick = onPick
  }

  var body: some View {
    NavigationStack {
      LinearIssueListScreen(
        store: store,
        onClose: { dismiss() },
        showsClose: true,
        onAttachIssue: { issue in onPick(issue) }
      )
    }
    .task {
      guard !started else { return }
      started = true
      await store.start()
    }
  }
}

/// This project's GitHub issues in pick mode, the GitHub twin of
/// `WorkLinearIssuePickerSheet`.
struct WorkGitHubIssuePickerSheet: View {
  @StateObject private var store: GitHubIssuesPaneStore
  @State private var started = false
  @Environment(\.dismiss) private var dismiss
  let onPick: (GitHubIssueRow, GitHubRepoRefDTO) -> Void

  init(syncService: SyncService, onPick: @escaping (GitHubIssueRow, GitHubRepoRefDTO) -> Void) {
    _store = StateObject(wrappedValue: GitHubIssuesPaneStore(sync: syncService))
    self.onPick = onPick
  }

  var body: some View {
    NavigationStack {
      GitHubIssueListScreen(
        store: store,
        onClose: { dismiss() },
        onPickIssue: { issue in
          guard let repo = store.repo else { return }
          onPick(issue, repo)
        }
      )
    }
    .task {
      guard !started else { return }
      started = true
      await store.start()
    }
  }
}
