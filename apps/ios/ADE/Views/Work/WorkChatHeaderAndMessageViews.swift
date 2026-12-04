import SwiftUI
import UIKit
import AVKit

struct WorkSessionHeader: View {
  let session: TerminalSessionSummary
  let chatSummary: AgentChatSessionSummary?
  // transitionNamespace is retained on the init for caller compatibility but
  // intentionally unused in body: navigationTransition(.zoom(sourceID:)) on
  // the container already interpolates child layouts during the push, so
  // this destination must NOT emit per-element matchedGeometryEffect for
  // work-icon/title/status — the list row is the sole isSource=true view
  // in each matched-geometry group.
  let transitionNamespace: Namespace.ID?
  let onOpenLane: (() -> Void)?

  private var status: String {
    normalizedWorkChatSessionStatus(session: session, summary: chatSummary)
  }

  private var statusTint: Color {
    workChatStatusTint(status)
  }

  private var relativeStartLabel: String {
    relativeTimestamp(session.startedAt)
  }

  var body: some View {
    // Compact context row. Lane actions live in the nav bar and on the lane
    // chip, so this row avoids a second anonymous overflow menu.
    HStack(spacing: 8) {
      laneChip
      Text(relativeStartLabel)
        .font(.caption.monospacedDigit())
        .foregroundStyle(ADEColor.textMuted)
        .lineLimit(1)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(chatSummary?.title ?? session.title), \(sessionStatusLabel(session, summary: chatSummary)), lane \(session.laneName)")
  }

  @ViewBuilder
  private var laneChip: some View {
    if let onOpenLane {
      Button(action: onOpenLane) {
        laneChipContent
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Open lane \(session.laneName)")
    } else {
      laneChipContent
        .accessibilityLabel("Context \(session.laneName)")
    }
  }

  private var laneChipContent: some View {
    HStack(spacing: 6) {
      Circle()
        .fill(statusTint)
        .frame(width: 6, height: 6)
      Image(systemName: "arrow.triangle.branch")
        .font(.caption2.weight(.semibold))
        .foregroundStyle(ADEColor.accent)
      Text(session.laneName)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 5)
    .background(ADEColor.surfaceBackground.opacity(0.55), in: Capsule(style: .continuous))
    .overlay(
      Capsule(style: .continuous)
        .stroke(ADEColor.border.opacity(0.22), lineWidth: 0.6)
    )
  }
}

/// Menu-relevant values for the chat header overflow menu, split out so the
/// menu view can be `Equatable`-gated on exactly this data.
struct WorkChatHeaderMenuModel: Equatable {
  /// Combined subagents + background + schedule count — Chat Info is the single
  /// destination for all three now that the standalone Subagents drawer is gone.
  var chatInfoCount: Int
  var artifactCount: Int
  var showsLaneActions: Bool
  var prTag: LanePrTag?
  var prGitHubUrlAvailable: Bool
  var prLinkCopied: Bool
  var laneAvailable: Bool
  var createPrBlockedReason: String?
  var sessionPinned: Bool
  var sessionIdCopied: Bool
  var sessionDeepLinkCopied: Bool
  /// Open chat's session id, used by the Mute item to toggle push prefs.
  /// Defaults to empty so the memberwise init at the call site stays source
  /// compatible; the destination view passes the real id.
  var sessionId: String = ""
  /// Mute state rides the model (not a direct singleton read in the menu body)
  /// so the `.equatable()` gate re-renders the menu when it flips — including
  /// from the Work-list row's context menu while this chat is open.
  var sessionMuted: Bool = false
  var showsProof: Bool = true
  var showsPinAction: Bool = true
  /// A plain chat's account pin id (`bots.pins`, the one pin on every
  /// surface). Set, the pin item is the account Pin/Unpin and reads its own
  /// state from `BotsStore`; nil, it is the per-machine "Pin to front".
  var accountPinId: String?
  var showsSessionLink: Bool = true
  /// False for Cursor Cloud chats — Cursor owns the agent name.
  var showsRename: Bool = true
  /// The host has `chat.restartSession`.
  var showsRestartAgent: Bool = false
  /// The lane tools running now (the same set the pills show), for Tools ▸.
  var tools: [WorkChatToolMenuItem] = []
  /// The chat's machine advertises the ADE Cloud iPhone.
  var showsCloudIphone: Bool = false
  /// The chat has a pull request to show.
  var hasPullRequest: Bool = false
  /// No PR yet, and one can be made for the chat's lane.
  var canCreatePullRequest: Bool = false
  /// Changes whenever something the shared actions list draws changes (pin,
  /// mute, lifecycle, hand off), so the open menu is rebuilt only then.
  var actionsKey: String = ""
}

/// One running lane tool, as the Tools menus list it.
struct WorkChatToolMenuItem: Equatable, Identifiable {
  let tab: DuoToolTab
  /// The pill's own text ("16 Pro", "3 tabs", "App").
  let detail: String?
  var id: DuoToolTab { tab }
}

/// What Tools ▸ (phone ⋯) and the Tools button (Duo rail, iPad) list: the lane
/// tools running now, each marked live, then the chat's ADE Cloud iPhone, then
/// its pull request. Mobile never starts a lane tool; with none running it says
/// how one appears.
struct WorkChatToolsMenuItems: View {
  let tools: [WorkChatToolMenuItem]
  let hasPullRequest: Bool
  let canCreatePullRequest: Bool
  /// The chat's machine has the cloud iPhone commands.
  var showsCloudIphone = false
  /// The tool the pane shows now, checked (wide displays only).
  var selected: DuoToolTab? = nil
  let onOpen: (DuoToolTab) -> Void
  var onOpenCloudIphone: (() -> Void)? = nil
  var onCreatePullRequest: (() -> Void)? = nil

  var body: some View {
    Section {
      if tools.isEmpty {
        Button {} label: {
          Label("No Tools Running", systemImage: "square.dashed")
          Text("Ask the agent to start a simulator, the browser or a desktop.")
        }
        .disabled(true)
      }
      ForEach(tools) { tool in
        Button {
          ADEHaptics.light()
          onOpen(tool.tab)
        } label: {
          Label(tool.tab.title, systemImage: selected == tool.tab ? "checkmark" : tool.tab.symbolName)
          Text(["Running", tool.detail].compactMap { $0 }.joined(separator: " · "))
        }
      }
    }
    if showsCloudIphone, let onOpenCloudIphone {
      Section {
        Button {
          ADEHaptics.light()
          onOpenCloudIphone()
        } label: {
          Label("\(Brand.cloudName) iPhone", systemImage: "iphone.gen3")
          Text("Watch or use the cloud iPhone")
        }
      }
    }
    if hasPullRequest {
      Section {
        Button {
          ADEHaptics.light()
          onOpen(.pr)
        } label: {
          Label("Pull Request", systemImage: selected == .pr ? "checkmark" : DuoToolTab.pr.symbolName)
        }
      }
    } else if canCreatePullRequest, let onCreatePullRequest {
      Section {
        Button {
          ADEHaptics.light()
          onCreatePullRequest()
        } label: {
          Label("Create Pull Request", systemImage: "plus")
        }
      }
    }
  }
}

/// The chat's own actions: the Work list row's long-press menu, minus Select
/// (`WorkSessionActionsMenuContent`), when the chat was opened from Work. A
/// chat opened anywhere else keeps its own short list.
struct WorkChatActionsMenuItems: View {
  let session: TerminalSessionSummary?
  let model: WorkChatHeaderMenuModel
  var onOpenLane: () -> Void
  var onRename: () -> Void
  var onDelete: () -> Void
  var onCopySessionId: () -> Void
  var onCopySessionDeepLink: () -> Void
  var onTogglePinned: () -> Void
  var onRestartAgent: (() -> Void)?
  @Environment(\.workSessionActionsMenu) private var provider

  var body: some View {
    if let provider, let session {
      WorkSessionActionsMenuContent(row: row(provider, session), includesSelect: false)
    } else {
      if model.showsLaneActions, model.laneAvailable {
        Section {
          Button(action: onOpenLane) {
            Label("Go to lane", systemImage: "arrow.triangle.branch")
          }
        }
      }
      Section {
        WorkChatSessionMenuItems(
          model: model,
          deleteLast: true,
          onRename: onRename,
          onDelete: onDelete,
          onCopySessionId: onCopySessionId,
          onCopySessionDeepLink: onCopySessionDeepLink,
          onTogglePinned: onTogglePinned,
          onRestartAgent: onRestartAgent
        )
      }
    }
  }

  /// The list's row, with Rename and Delete taken by the open chat: renaming
  /// asks in place, and deleting also leaves the chat.
  private func row(_ provider: WorkSessionActionsMenuProvider, _ session: TerminalSessionSummary) -> WorkSessionListRow {
    var row = provider.row(session)
    let rename = onRename
    let delete = onDelete
    row.onRename = { _ in rename() }
    row.onDelete = { _ in delete() }
    return row
  }
}

/// The chat's ⋯ on the phone (and any compact width): there is room for one
/// button, so it holds all three of the chat's buckets — Chat info, Tools ▸
/// (the running tools and the PR), then the chat's actions, which are the
/// Work list row's own menu.
///
/// Compared via `.equatable()` on `model` only. The destination re-renders
/// continuously while a chat streams; every re-evaluation of an open `Menu`
/// rebuilds the presented UIMenu, which makes the glass menu flicker and
/// dismisses an open submenu. Gating on `model` rebuilds it only when
/// something the menu displays changed.
struct WorkChatHeaderMenu: View, Equatable {
  var model: WorkChatHeaderMenuModel
  /// The session the actions act on. Not compared: `model.actionsKey` stands
  /// for the parts the menu draws.
  var session: TerminalSessionSummary?
  var onShowChatInfo: () -> Void
  var onOpenTool: (DuoToolTab) -> Void
  var onOpenCloudIphone: () -> Void
  var onCreatePullRequest: () -> Void
  var onOpenLane: () -> Void
  var onRename: () -> Void
  var onDelete: () -> Void
  var onCopySessionId: () -> Void
  var onCopySessionDeepLink: () -> Void
  var onTogglePinned: () -> Void
  /// Fresh provider process, same conversation: picks up new skills, plugins,
  /// and MCP servers (desktop "Restart agent session").
  var onRestartAgent: (() -> Void)? = nil

  static func == (lhs: WorkChatHeaderMenu, rhs: WorkChatHeaderMenu) -> Bool {
    lhs.model == rhs.model
  }

  var body: some View {
    ADEMenu {
      Section {
        Button(action: onShowChatInfo) {
          Label("Chat Info", systemImage: DuoToolTab.chatInfo.symbolName)
          if model.chatInfoCount > 0 {
            Text("\(model.chatInfoCount) agent\(model.chatInfoCount == 1 ? "" : "s") and jobs")
          }
        }
        ADEMenu {
          WorkChatToolsMenuItems(
            tools: model.tools,
            hasPullRequest: model.hasPullRequest,
            canCreatePullRequest: model.canCreatePullRequest,
            showsCloudIphone: model.showsCloudIphone,
            onOpen: onOpenTool,
            onOpenCloudIphone: onOpenCloudIphone,
            onCreatePullRequest: onCreatePullRequest
          )
        } label: {
          Label("Tools", systemImage: "wrench.and.screwdriver")
          if !model.tools.isEmpty {
            Text("\(model.tools.count) running")
          }
        }
      }
      WorkChatActionsMenuItems(
        session: session,
        model: model,
        onOpenLane: onOpenLane,
        onRename: onRename,
        onDelete: onDelete,
        onCopySessionId: onCopySessionId,
        onCopySessionDeepLink: onCopySessionDeepLink,
        onTogglePinned: onTogglePinned,
        onRestartAgent: onRestartAgent
      )
    } label: {
      WorkChatGlassCircleLabel(systemName: "ellipsis", glyphSize: 17)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Chat actions")
  }
}

/// The ⋯ menu's three parts as separate rail buttons: Chat Info, Tools ▸ and ⋯
/// with the chat's actions. The Duo's outer display held upright puts them at
/// the top of its edge rail, as the inner display does, instead of in one ⋯
/// in the header. Same items and actions as `WorkChatHeaderMenu`.
struct WorkChatRailButtons: View {
  var model: WorkChatHeaderMenuModel
  var session: TerminalSessionSummary?
  var onShowChatInfo: () -> Void
  var onOpenTool: (DuoToolTab) -> Void
  var onOpenCloudIphone: () -> Void
  var onCreatePullRequest: () -> Void
  var onOpenLane: () -> Void
  var onRename: () -> Void
  var onDelete: () -> Void
  var onCopySessionId: () -> Void
  var onCopySessionDeepLink: () -> Void
  var onTogglePinned: () -> Void
  var onRestartAgent: (() -> Void)? = nil

  var body: some View {
    Button("Chat Info", systemImage: DuoToolTab.chatInfo.symbolName, action: onShowChatInfo)
      .badge(model.chatInfoCount)
      .accessibilityIdentifier("Work.Chat.Rail.ChatInfo")
    ADEMenu {
      WorkChatToolsMenuItems(
        tools: model.tools,
        hasPullRequest: model.hasPullRequest,
        canCreatePullRequest: model.canCreatePullRequest,
        showsCloudIphone: model.showsCloudIphone,
        onOpen: onOpenTool,
        onOpenCloudIphone: onOpenCloudIphone,
        onCreatePullRequest: onCreatePullRequest
      )
    } label: {
      Label("Tools", systemImage: "wrench.and.screwdriver")
    }
    .badge(model.tools.count)
    .accessibilityIdentifier("Work.Chat.Rail.Tools")
    ADEMenu {
      WorkChatActionsMenuItems(
        session: session,
        model: model,
        onOpenLane: onOpenLane,
        onRename: onRename,
        onDelete: onDelete,
        onCopySessionId: onCopySessionId,
        onCopySessionDeepLink: onCopySessionDeepLink,
        onTogglePinned: onTogglePinned,
        onRestartAgent: onRestartAgent
      )
    } label: {
      Label("Chat actions", systemImage: "ellipsis")
    }
    .accessibilityIdentifier("Work.Chat.Rail.Actions")
  }
}

/// The chat's own items (rename, restart, copy, pin, mute, delete), shared by
/// the phone header's ⋯ menu and the Duo rail's overflow menu so the two can
/// never offer different actions.
extension EnvironmentValues {
  /// "Make this a scout" for the open plain chat (its destination sets it);
  /// nil for every other chat.
  @Entry var workChatMakeScout: (() -> Void)? = nil
}

struct WorkChatSessionMenuItems: View {
  @Environment(\.workChatMakeScout) private var makeScout
  let model: WorkChatHeaderMenuModel
  /// The rail lists Delete last, after a divider, as a toolbar overflow does.
  var deleteLast: Bool
  var onRename: () -> Void
  var onDelete: () -> Void
  var onCopySessionId: () -> Void
  var onCopySessionDeepLink: () -> Void
  var onTogglePinned: () -> Void
  var onRestartAgent: (() -> Void)?

  var body: some View {
    if model.showsRename {
      Button(action: onRename) {
        Label("Rename", systemImage: "pencil")
      }
    }

    if let makeScout {
      Button(action: makeScout) {
        Label { Text("Make this a \(Brand.botNoun)") } icon: { Image(uiImage: BotsIconArt.frontFace(size: 18)) }
      }
    }

    if model.showsRestartAgent, let onRestartAgent {
      Button(action: onRestartAgent) {
        Label("Restart agent session", systemImage: "arrow.clockwise")
      }
      .accessibilityHint("Starts a fresh agent process on the next message, with new skills, plugins, and MCP servers. The conversation is kept.")
    }

    if !deleteLast {
      deleteButton
    }

    Button(action: onCopySessionId) {
      Label(model.sessionIdCopied ? "Copied session ID" : "Copy session ID",
            systemImage: model.sessionIdCopied ? "checkmark" : "doc.on.doc")
    }

    if model.showsSessionLink {
      Button(action: onCopySessionDeepLink) {
        Label(model.sessionDeepLinkCopied ? "Copied session link" : "Copy session link",
              systemImage: model.sessionDeepLinkCopied ? "checkmark" : "link")
      }
    }

    if let accountPinId = model.accountPinId {
      WorkChatAccountPinButton(pinId: accountPinId, action: onTogglePinned)
    } else if model.showsPinAction {
      Button(action: onTogglePinned) {
        Label(model.sessionPinned ? "Unpin from front" : "Pin to front",
              systemImage: model.sessionPinned ? "pin.slash" : "pin")
      }
    }

    if !model.sessionId.isEmpty {
      Button {
        PushNotificationService.shared.setMuted(!model.sessionMuted, sessionId: model.sessionId)
      } label: {
        Label(model.sessionMuted ? "Unmute notifications" : "Mute notifications",
              systemImage: model.sessionMuted ? "bell" : "bell.slash")
      }
    }

    if deleteLast {
      Divider()
      deleteButton
    }
  }

  private var deleteButton: some View {
    Button(role: .destructive, action: onDelete) {
      Label("Delete chat", systemImage: "trash")
    }
  }
}

/// Desktop-shaped message row.
///
/// Assistant messages live inside a dark rounded card with only a small
/// model-badge chip above (no name, no per-message timestamp — that goes into
/// the centered turn separator). User messages stay right-aligned but size to
/// their content so short replies don't look like banner ads, and they drop
/// the per-message timestamp for the same reason.
struct WorkChatMessageBubble: View, Equatable {
  /// Rows are compared, not re-rendered. Closures are excluded on purpose: they
  /// are rebuilt on every parent body pass and never change what is drawn.
  static func == (lhs: WorkChatMessageBubble, rhs: WorkChatMessageBubble) -> Bool {
    lhs.message == rhs.message
      && lhs.isStreaming == rhs.isStreaming
      && lhs.maxUserBubbleWidth == rhs.maxUserBubbleWidth
      && lhs.userSegment == rhs.userSegment
  }

  let message: WorkChatMessage
  /// True only for the assistant message still receiving streaming deltas.
  /// Switches its markdown block parsing to the bounded streaming parser so
  /// each delta re-parses only the visible preview instead of the full message.
  var isStreaming: Bool = false
  /// Computed once by the parent transcript view. Avoids installing one
  /// GeometryReader per user row while preserving the desktop-style max width.
  var maxUserBubbleWidth: CGFloat? = nil
  /// Set when this row draws one piece of a long user message. The pieces are
  /// separate transcript rows that draw as one bubble: only the outer ends are
  /// rounded, the fill runs through the row margins between them, and the
  /// attachments, delivery badge and actions sit under the last piece.
  var userSegment: WorkUserBubbleSegment? = nil
  var onRunUnprocessed: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  var onEditUnprocessed: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  var onDismissUnprocessed: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  /// Opens the whole assistant answer in the full-screen output viewer: a very
  /// long answer is easier to read, search and scroll there than inside the
  /// transcript. Only the assistant row surfaces it; the user bubble ignores it.
  var onOpenFullOutput: () -> Void
  /// Jumps to the earlier user message referenced by `message.replyTo`.
  var onTapReplyTo: (@MainActor (String) -> Void)? = nil
  /// Provider string for the current chat session (e.g. "claude", "codex", "cursor").
  /// Injected via `.environment(\.workChatProvider, ...)` by the session view.
  @Environment(\.workChatProvider) private var sessionProvider
  /// Active session model id, used to resolve the per-model accent for the
  /// model badge chip and card border tint.
  @Environment(\.workChatModelId) private var sessionModelId
  /// The CTO thread: the CTO's own colour, deepened, fills the person's bubbles.
  @Environment(\.workChatAccentHexOverride) private var accentHexOverride
  /// Pretty model label ("Claude Sonnet 5"), injected by the session view
  /// so each bubble doesn't have to recompute the same string.
  @Environment(\.workChatModelLabel) private var sessionModelLabel
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The CTO thread: picks the person's reaction on an answer. Nil elsewhere.
  @Environment(\.workAssistantReactions) private var assistantReactions
  /// The chat's selection sheet: "Select text" in the long-press menu.
  @Environment(\.workMessageTextSelection) private var textSelection

  var body: some View {
    if message.role == "assistant" {
      assistantRow
    } else if let bot = message.botAuthor {
      WorkBotMessageRow(author: bot, text: message.markdown)
    } else if let adeReason = message.adeReason {
      WorkAdeMessageRow(
        reason: adeReason,
        hostLabel: message.adeReasonLabel,
        outcome: message.adeOutcome,
        text: message.markdown
      )
    } else {
      userRow
    }
  }

  private var accent: Color {
    ADEColor.chatSurfaceAccent(
      modelId: message.turnModelId ?? sessionModelId,
      provider: message.turnProvider ?? sessionProvider
    )
  }

  private var isCodexChat: Bool {
    let provider = (message.turnProvider ?? sessionProvider ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    let model = (message.turnModelId ?? sessionModelId ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    return provider == "codex"
      || provider == "openai"
      || model.contains("codex")
      || model.hasPrefix("gpt-")
      || model.hasPrefix("openai/gpt-")
  }

  /// Flat stand-in for the desktop bubble gradient: each branch below is that
  /// gradient's midpoint stop, which is the colour a small mobile bubble reads
  /// as anyway. Kept in step with `CHAT_USER_BUBBLE_GRADIENT_*` in
  /// `apps/desktop/src/renderer/components/chat/chatSurfaceTheme.ts`.
  private var userBubbleFill: Color {
    if let accentHexOverride, let hex = ctoNormalizedHex(accentHexOverride) {
      return workMixColors(ctoColor(hex: hex), Color.black, 0.28)
    }
    // Claude and Codex shipped looking right, so they keep the original stops,
    // which mix toward a fixed violet.
    if ADEColor.chatAccentKeepsOriginalBubble(accent) {
      return isCodexChat
        ? workMixColors(accent, workViolet, 0.44)
        : workMixColors(accent, workViolet, 0.36)
    }
    // Near-black accents (Cursor, Pi) lift toward white instead — mixing them
    // toward violet turned two different runtimes into the same purple, and
    // deepening them would sink the bubble into the transcript background.
    if ADEColor.isDeepChatAccent(accent) {
      return workMixColors(accent, Color.white, 0.14)
    }
    // Everything else shades from its own accent, so a per-provider colour is
    // actually visible as that colour.
    return accent
  }

  private var userBubbleBorder: Color {
    if let accentHexOverride, let hex = ctoNormalizedHex(accentHexOverride) {
      return workMixColors(ctoColor(hex: hex), Color.white, 0.14).opacity(0.45)
    }
    // accent at ~26% over a faint white edge — matches the desktop bubble's
    // `--chat-user-border-accent-mix`.
    return workMixColors(accent, Color.white, 0.14).opacity(0.45)
  }

  private var workViolet: Color { Color(red: 0x7c / 255.0, green: 0x3a / 255.0, blue: 0xed / 255.0) }
  private var workDeepViolet: Color { Color(red: 0x4c / 255.0, green: 0x1d / 255.0, blue: 0x95 / 255.0) }

  @Environment(\.workReplyJump) private var replyJump

  private var assistantRow: some View {
    // Desktop parity: the agent answer is plain markdown prose on the flat
    // canvas — NO card, NO border, NO background. Just left-aligned text that
    // reads like a document. It renders whole: there is no line budget, no
    // "Show more" step, and no summary row counting what is missing, because
    // nothing is missing.
    let preview = assistantPreview
    let reactPicker = assistantReactions?.picker(for: assistantReactionInfo)

    return VStack(alignment: .leading, spacing: 6) {
      if let replyTo = message.replyTo {
        WorkReplyToIndicatorView(replyTo: replyTo) {
          if let onTapReplyTo {
            onTapReplyTo(replyTo.targetKey)
          } else {
            replyJump?.jump(replyTo.targetKey)
          }
        }
      }
      let rendersPerBlockReactions = !preview.usesMonospacedRendering
        && (assistantReactions != nil || !message.assistantPartReactions.isEmpty)
      VStack(alignment: .leading, spacing: 10) {
        if preview.usesMonospacedRendering {
          WorkAssistantMonospacedPreview(text: preview.text)
            .accessibilityLabel(workAssistantMessageAccessibilityLabel(preview))
        } else if rendersPerBlockReactions {
          // On scout chats (and archived messages with part reactions), render
          // each markdown chunk with its own long-press menu and inline
          // Slack-style reaction chips directly underneath the matched chunk.
          let blocks = parseMarkdownBlocks(
            preview.text,
            digest: message.markdownRevision == 0 && preview.text.utf8.count == message.markdown.utf8.count
              ? message.markdownDigest
              : nil
          )
          let partReactionsByBlock = workPartReactionsByBlockIndex(
            parts: message.assistantPartReactions,
            blocks: blocks
          )
          ForEach(Array(blocks.enumerated()), id: \.element.id) { blockIndex, block in
            let blockReaction = WorkAssistantReactionInfo(
              key: message.assistantReactionKey,
              emoji: message.assistantReaction,
              partReactions: partReactionsByBlock[blockIndex] ?? [],
              isLastRow: blockIndex == blocks.count - 1
            )
            WorkMarkdownBlockView(
              block: block,
              isStreamingTail: false,
              isMessageStreaming: isStreaming
            )
            .environment(\.workSceneMessageId, message.id)
            .frame(maxWidth: .infinity, alignment: .leading)
            .workAssistantMessageContextMenu(
              messageId: message.id,
              block: block,
              onCopy: { UIPasteboard.general.string = message.markdown },
              onOpenFullOutput: onOpenFullOutput,
              linkTexts: block.kind.inlineTexts,
              reaction: assistantReactionInfo,
              onReact: reactPicker
            )
            .workAssistantReactionFooter(blockReaction, onReact: reactPicker)
          }
        } else {
          WorkMarkdownRenderer(
            markdown: preview.text,
            streamingCacheKey: isStreaming ? message.id : nil
          )
            .environment(\.workSceneMessageId, message.id)
            // A scene's own controls must stay reachable; prose reads as one label.
            .accessibilityElement(children: workTextMayContainScene(preview.text) ? .contain : .ignore)
            .accessibilityLabel(workAssistantMessageAccessibilityLabel(preview))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .workAssistantMessageContextMenu(
        messageId: message.id,
        onCopy: { UIPasteboard.general.string = message.markdown },
        onOpenFullOutput: onOpenFullOutput,
        linkTexts: [preview.text],
        reaction: assistantReactionInfo,
        onReact: reactPicker
      )
      .workAssistantReactionFooter(
        rendersPerBlockReactions ? WorkAssistantReactionInfo() : assistantReactionInfo,
        onReact: rendersPerBlockReactions ? nil : reactPicker
      )
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .adeInspectable(
      "Work.Chat.MessageBubble.Assistant",
      metadata: [
        "messageId": message.id,
        "role": message.role,
        "turnId": message.turnId ?? "",
        "itemId": message.itemId ?? ""
      ]
    )
  }

  private var userRow: some View {
    // Desktop parity: the user message is the ONLY bubble — right-aligned, an
    // accent→violet 135° gradient, white text, inset top highlight + soft
    // drop shadow. Attachments render inside the same bubble (not below it).
    // Capped at ~92% of the measured column width on mobile so long prompts
    // use more horizontal space and less vertical scroll.
    let segment = userSegment
    let isLastPiece = segment?.isLast ?? true
    let attachments = isLastPiece ? (message.attachments ?? []) : []
    let hasAttachments = !attachments.isEmpty
    let bubbleText = segment?.text ?? message.markdown
    let hasText = !bubbleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let maxBubbleWidth = maxUserBubbleWidth ?? 360
    let shape = WorkUserBubbleShape(segment: segment)

    return HStack(alignment: .top, spacing: 8) {
      Spacer(minLength: 0)
      VStack(alignment: .trailing, spacing: 6) {
        if message.fromSideChat, segment?.isFirst ?? true {
          WorkSideChatFromLabel()
        }
        if let guest = message.guestAuthorName, segment?.isFirst ?? true {
          WorkGuestAuthorLabel(name: guest)
        }
        if hasText || hasAttachments {
          VStack(alignment: .leading, spacing: hasText && hasAttachments ? 8 : 0) {
            if hasText {
              if segment == nil, let parts = workUserMessageParts(bubbleText) {
                // Sent thread comments draw as a card, and desktop quotes as
                // quotes, instead of their raw `<ade-…>` tags.
                WorkUserMessageStructuredBody(parts: parts)
              } else if workUserTextLooksLikeMarkdown(message.markdown) {
                // A handoff brief or pasted spec: render it, don't print raw
                // `###` and `**`. Chat lines keep their exact text.
                WorkMarkdownRenderer(markdown: bubbleText)
                  .environment(\.workMarkdownForeground, .white)
                  .foregroundStyle(.white)
              } else {
                WorkChipMessageText(text: bubbleText, attachments: attachments)
              }
            }
            if hasAttachments {
              WorkChatAttachmentTray(
                attachments: attachments,
                alignment: .leading,
                style: .embeddedInBubble
              )
            }
          }
          .padding(.horizontal, 16)
          .padding(.top, segment?.isFirst == false ? 0 : 8)
          .padding(.bottom, isLastPiece ? 8 : 0)
          // Every piece spans the full bubble width, so a short last
          // paragraph does not leave a ragged edge.
          .frame(maxWidth: segment == nil ? nil : .infinity, alignment: .leading)
          .background(alignment: .top) {
            // Through the row margins at a join (see `WorkUserBubbleShape`).
            shape.fill(userBubbleFill)
              .padding(.top, -shape.extensionAbove)
              .padding(.bottom, -shape.extensionBelow)
          }
          .overlay {
            WorkUserBubbleOutline(segment: segment)
              .stroke(userBubbleBorder, lineWidth: 0.8)
              .padding(.top, -shape.extensionAbove)
              .padding(.bottom, -shape.extensionBelow)
          }
          .accessibilityElement(children: .combine)
          .accessibilityLabel(userMessageAccessibilityLabel)
          // One accessibility element per message: the first piece speaks it.
          .accessibilityHidden(segment.map { !$0.isFirst } ?? false)
          // The CTO's reaction sits on the bubble's top leading corner like an
          // iMessage tapback, taking no layout room (desktop `UserMessageReaction`).
          .overlay(alignment: .topLeading) {
            if segment?.isFirst ?? true, let reaction = message.ctoReaction {
              WorkUserMessageReactionBadge(emoji: reaction)
                // A new emoji is a new badge, so it pops in again.
                .id(reaction)
                .offset(x: -20, y: -10)
                .transition(reduceMotion ? .opacity : .scale(scale: 0.5).combined(with: .opacity))
            }
          }
          .animation(ADEMotion.emphasis(reduceMotion: reduceMotion), value: message.ctoReaction)
          .frame(maxWidth: maxBubbleWidth, alignment: .trailing)
          .fixedSize(horizontal: false, vertical: true)
        }
        // The CTO answers mid-task input on its own, so its thread shows no
        // delivery receipts; only a send that actually failed is worth a word.
        if isLastPiece, let deliveryBadge,
           accentHexOverride == nil || deliveryBadge == .sendFailed || deliveryBadge == .steerFailed || deliveryBadge == .stoppedUnread {
          WorkDeliveryBadge(state: deliveryBadge)
            .frame(maxWidth: maxBubbleWidth, alignment: .trailing)
        }
        if isLastPiece, message.deliveryState == "unprocessed" {
          WorkUnprocessedMessageActions(
            message: message,
            onRun: onRunUnprocessed,
            onEdit: onEditUnprocessed,
            onDismiss: onDismissUnprocessed
          )
          .frame(maxWidth: maxBubbleWidth, alignment: .trailing)
        }
      }
    }
    .frame(maxWidth: .infinity)
    .adeContextMenu {
      Button {
        UIPasteboard.general.string = message.markdown
      } label: {
        Label("Copy message", systemImage: "doc.on.doc")
      }
      // Comment cards and quotes draw as cards, not text, so they have no
      // text to select.
      if let textSelection, !workUserMessageHasStructuredBlocks(message.markdown) {
        Button {
          textSelection.open(messageId: message.id)
        } label: {
          Label("Select text", systemImage: "selection.pin.in.out")
        }
      }
      WorkMessageLinkMenuItems(source: .user(message.markdown, attachments: message.attachments))
    }
    .accessibilityElement(children: .contain)
    .adeInspectable(
      "Work.Chat.MessageBubble.User",
      metadata: [
        "messageId": message.id,
        "role": message.role,
        "turnId": message.turnId ?? "",
        "itemId": message.itemId ?? ""
      ]
    )
  }

  private var assistantReactionInfo: WorkAssistantReactionInfo {
    WorkAssistantReactionInfo(
      key: message.assistantReactionKey,
      emoji: message.assistantReaction,
      partReactions: message.assistantPartReactions
    )
  }

  /// Always the preview the transcript computed for this message. Re-slicing it
  /// here would be a second, disagreeing source of truth — and O(message) on the
  /// main thread for every body pass.
  private var assistantPreview: WorkAssistantMessagePreview {
    message.assistantPreview ?? workAssistantMessagePreview(message.markdown)
  }

  private var userMessageAccessibilityLabel: String {
    var parts = ["Your message."]
    // Comment cards and quotes read as words, not as their raw tags.
    let preview = workChatAccessibilityPreview(workUserMessageAccessibilityText(message.markdown) ?? message.markdown)
    if !preview.isEmpty {
      parts.append(preview)
    }
    if let attachments = message.attachments, !attachments.isEmpty {
      parts.append(workChatAttachmentAccessibilityLabel(attachments))
    }
    return parts.joined(separator: " ")
  }

  var deliveryBadge: WorkDeliveryBadge.State? {
    guard message.role == "user" else { return nil }
    // Muse stamps each message's own turn id as its steer id (so a retracted
    // turn can reclaim the bubble); a message that opened its own turn was
    // not queued behind one.
    let steerId = message.steerId == message.turnId ? nil : message.steerId
    return workDeliveryBadgeState(
      deliveryState: message.deliveryState,
      processed: message.processed,
      steerId: steerId
    )
  }

  @ViewBuilder
  private var modelBadge: some View {
    let provider = sessionProvider?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let label = (sessionModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
      ?? (provider.isEmpty ? nil : providerLabel(provider))
    if let label, !label.isEmpty {
      HStack(spacing: 5) {
        Circle()
          .fill(accent)
          .frame(width: 6, height: 6)
        Text(label)
          .font(.caption2.weight(.semibold))
          .foregroundStyle(accent)
          .lineLimit(1)
      }
      .padding(.horizontal, 7)
      .padding(.vertical, 2)
      .background(accent.opacity(0.10), in: Capsule(style: .continuous))
      .overlay(
        Capsule(style: .continuous)
          .stroke(accent.opacity(0.22), lineWidth: 0.5)
      )
      .accessibilityLabel("Written by \(label)")
    }
  }
}

// MARK: - Inline chips in a sent message

/// Where a chip tap goes. ADE links resolve in-app; everything else is a real
/// web address and goes to the system.
///
/// A terminal mention returns nil on purpose: no `ade://` shape addresses a
/// terminal session on ANY surface, so it stays a readable pointer rather than
/// a tap target that silently does nothing.
func workChipNavigationURL(_ chip: WorkChip) -> URL? {
  switch chip.origin {
  case .link(let link):
    // A setting or a desktop page is changed in ADE on a computer; the pill
    // names where, and a tap here would have nowhere to land.
    if link.kind == .setting || link.kind == .place { return nil }
    return URL(string: link.url)
  case .model, .permission:
    // A model or permission chip names a setting, not a place.
    return nil
  case .skill(let name):
    // Opens the skill's instructions, on a surface that has the sheet.
    return workSkillURL(name: name)
  case .browserTab:
    // The tab is a live host-side resource, not an iOS deeplink target.
    return nil
  case .path:
    // Same reasoning as a terminal mention: the desktop routes a path chip to
    // its in-app Files view, and iOS has no counterpart to navigate to from a
    // chat bubble. A readable pointer beats a tap that silently does nothing.
    return nil
  case .attachment:
    // The attachment's own tile sits in the same bubble and opens it.
    return nil
  case .mention(let mention):
    switch mention.kind {
    case .lane:
      return URL(string: LaneDeeplinkHelpers.laneLink(laneId: mention.id, form: .ade))
    case .chat:
      return URL(string: LaneDeeplinkHelpers.sessionLink(sessionId: mention.id, laneId: nil, form: .ade))
    case .pullRequest:
      // `ade://pr/<prId>`: the router resolves a non-numeric single segment
      // as the PR's internal id, which is exactly what the token carries.
      guard let encoded = mention.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
        return nil
      }
      return URL(string: "ade://pr/\(encoded)")
    case .machine:
      guard let encoded = mention.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
      return URL(string: "ade://machine/\(encoded)")
    case .terminal:
      // No surface navigates to a terminal session from a chat bubble.
      return nil
    case .mcp:
      // MCP server mentions are named pointers, not navigation targets.
      return nil
    case .bot:
      // A scout opens from the Scouts tab; the phone has no scout link route.
      return nil
    }
  }
}

/// Glyph + label, the compact form the desktop's `ChipText` draws. A skill
/// (`/quality`) and a commit hash are their own mark, so they take no glyph.
func workChipInlineLabel(_ chip: WorkChip, label: String? = nil) -> String {
  let text = label ?? chip.label
  switch chip.kind {
  case .skill, .commit: return text
  default: return "\(chip.glyph) \(text)"
  }
}

/// The colour a chip's text takes in a reply: its kind's hue (the desktop's
/// `--chip-hue` in `chipStyles.css`), or a lane's own colour, blended toward
/// the text colour in light and dark alike. Kinds with no hue read as text.
func workChipInk(_ chip: WorkChip, facts: WorkThreadEntityFacts?) -> Color {
  let hue: UIColor
  if let lane = LaneColorPalette.color(forHex: facts?.colorHex) {
    hue = UIColor(lane)
  } else {
    switch chip.kind {
    case .skill: hue = UIColor(red: 0xA7 / 255, green: 0x8B / 255, blue: 0xFA / 255, alpha: 1)
    case .pullRequest, .issue, .repository, .actionsRun: hue = UIColor(red: 0x58 / 255, green: 0xA6 / 255, blue: 0xFF / 255, alpha: 1)
    case .webPage, .browserTab: hue = UIColor(red: 0x38 / 255, green: 0xBD / 255, blue: 0xF8 / 255, alpha: 1)
    case .linearIssue: hue = UIColor(red: 0x7C / 255, green: 0x85 / 255, blue: 0xF2 / 255, alpha: 1)
    case .chat, .machine, .mcp: hue = UIColor(red: 0x2D / 255, green: 0xD4 / 255, blue: 0xBF / 255, alpha: 1)
    default: return ADEColor.textPrimary
    }
  }
  let text = UIColor(ADEColor.textPrimary)
  // Re-blended per trait, so light mode darkens the hue as dark mode lightens it.
  return Color(UIColor { traits in
    workBlendColors(hue.resolvedColor(with: traits), text.resolvedColor(with: traits), 0.42)
  })
}

/// One chip as a styled, tappable run: glyph + label, no fill (the desktop's
/// quiet look). A lane or chat this device knows shows its real name (not
/// "Lane b7ffb312"), and a running or waiting chat carries a live dot. The
/// desktop's dot pulses; a `Text` run cannot animate, so this one is steady.
/// `foreground` nil leaves the run to the surrounding text colour.
func workChipPill(
  _ chip: WorkChip,
  facts: WorkThreadEntityFacts?,
  foreground: Color?,
  font: Font? = nil,
  emphasized: Bool = false
) -> AttributedString {
  let factLabel = facts?.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let label = factLabel.isEmpty ? chip.label : factLabel
  var pill = AttributedString(workChipInlineLabel(chip, label: label))
  if let foreground { pill.foregroundColor = foreground }
  if let live = facts?.live {
    var dot = AttributedString(" ●")
    dot.foregroundColor = live == .running ? ADEColor.success : ADEColor.warning
    pill.append(dot)
  }
  if let font { pill.font = font }
  if emphasized { pill.inlinePresentationIntent = .stronglyEmphasized }
  if let url = workChipNavigationURL(chip) {
    pill.link = url
  }
  return pill
}

/// Where a chip tap lands. A lane opens its section in Work; every other
/// `ade://` target goes through the app's deep-link router; a web address goes
/// to the system.
@MainActor
func workOpenChipURL(_ url: URL) -> OpenURLAction.Result {
  // A skill chip on a surface without the instructions sheet: nothing to
  // open, and the system must never be handed the app-internal scheme.
  if workSkillName(from: url) != nil { return .handled }
  guard ADEDeepLinkURLParsing.isADELinkScheme(url.scheme) else { return .systemAction }
  if url.host?.lowercased() == "lane",
     let laneId = url.pathComponents.first(where: { $0 != "/" })?.removingPercentEncoding,
     UUID(uuidString: laneId) != nil,
     let syncService = SyncService.shared {
    syncService.requestedWorkLaneNavigation = WorkLaneNavigationRequest(laneId: laneId)
    return .handled
  }
  DeepLinkRouter.shared.handle(url)
  return .handled
}

/// Build the message body with its chips as styled, tappable runs.
///
/// A partition of the original string: every character of `text` is either in a
/// plain run or replaced by exactly one chip's display label, so nothing is
/// dropped and nothing is invented.
func workChipAttributedMessage(
  _ text: String,
  chipForeground: Color,
  lookup: WorkThreadEntityLookup = .empty,
  limit: Int = WorkChipDetector.defaultLimit,
  attachments: [AgentChatFileRef]? = nil
) -> AttributedString {
  var out = AttributedString()
  for part in WorkChipDetector.parts(in: text, limit: limit, attachments: attachments) {
    switch part {
    case .text(let run):
      out.append(AttributedString(run))
    case .chip(let chip):
      out.append(
        workChipPill(
          chip,
          facts: lookup.facts(for: chip),
          foreground: chipForeground,
          // Semibold: on the bubble a chip is set apart by weight, not a fill.
          font: .footnote.weight(.semibold)
        )
      )
    }
  }
  return out
}

/// A sent message body, with `@chat:` / `@lane:` / `@term:` mentions and links
/// drawn as compact chips.
///
/// One `Text` over an `AttributedString` rather than a flow layout of pill
/// views. A message is prose with chips *inside* it, so soft wrapping, hard
/// newlines, and drag-selection all have to keep working — and a layout that
/// makes each word its own subview loses every one of them, plus it turns a
/// long prompt into hundreds of views on a scrolling transcript.
///
/// The raw text is never rewritten. "Copy message" in the bubble's context menu
/// still copies `message.markdown` verbatim, which is the canonical token form.
/// The fill of a user bubble, or of one piece of a split user message.
///
/// Transcript rows sit `rowSpacing / 2` (7 pt) inside their cell on each side,
/// so two pieces are 14 pt apart. A piece extends its fill 7 pt into each
/// margin at a join, and the two pieces meet with no gap.
struct WorkUserBubbleShape: Shape {
  static let cornerRadius: CGFloat = 16
  static let joinExtension: CGFloat = 7

  let segment: WorkUserBubbleSegment?

  var extensionAbove: CGFloat { segment.map { $0.isFirst ? 0 : Self.joinExtension } ?? 0 }
  var extensionBelow: CGFloat { segment.map { $0.isLast ? 0 : Self.joinExtension } ?? 0 }

  func path(in rect: CGRect) -> Path {
    let top = segment?.isFirst ?? true ? Self.cornerRadius : 0
    let bottom = segment?.isLast ?? true ? Self.cornerRadius : 0
    return UnevenRoundedRectangle(
      topLeadingRadius: top,
      bottomLeadingRadius: bottom,
      bottomTrailingRadius: bottom,
      topTrailingRadius: top,
      // A split piece uses circular corners, the same arcs its outline draws.
      style: segment == nil ? .continuous : .circular
    ).path(in: rect)
  }
}

/// The border of a user bubble. A piece of a split message leaves its join
/// edges open, so no line crosses the bubble between two pieces.
struct WorkUserBubbleOutline: Shape {
  let segment: WorkUserBubbleSegment?

  func path(in rect: CGRect) -> Path {
    guard let segment, !(segment.isFirst && segment.isLast) else {
      return RoundedRectangle(cornerRadius: WorkUserBubbleShape.cornerRadius, style: .continuous).path(in: rect)
    }
    let r = min(WorkUserBubbleShape.cornerRadius, rect.width / 2, rect.height / 2)
    var path = Path()
    // Leading edge, top to bottom.
    if segment.isFirst {
      path.move(to: CGPoint(x: rect.minX, y: rect.minY + r))
    } else {
      path.move(to: CGPoint(x: rect.minX, y: rect.minY))
    }
    if segment.isLast {
      path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.maxX, y: rect.maxY), radius: r)
      path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY), radius: r)
    } else {
      path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
      path.move(to: CGPoint(x: rect.maxX, y: rect.maxY))
    }
    // Trailing edge, bottom to top.
    if segment.isFirst {
      path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.minX, y: rect.minY), radius: r)
      path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY), radius: r)
    } else {
      path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
    }
    return path
  }
}

private let workUserMarkdownHeadingLine = try! NSRegularExpression(pattern: "^#{1,6}\\s+\\S", options: [.anchorsMatchLines])
private let workUserMarkdownFenceLine = try! NSRegularExpression(pattern: "^\\s*(```|~~~)", options: [.anchorsMatchLines])
private let workUserMarkdownListLine = try! NSRegularExpression(
  pattern: "^\\s*(?:[-*+]|\\d+[.)])\\s+\\S",
  options: [.anchorsMatchLines]
)

/// True when a user message is a markdown DOCUMENT (a handoff brief, a pasted
/// spec), not a chat line that happens to contain an asterisk. Mirrors
/// `userTextLooksLikeMarkdown` on the desktop.
func workUserTextLooksLikeMarkdown(_ text: String) -> Bool {
  let ns = text as NSString
  guard ns.length >= 80 else { return false }
  let full = NSRange(location: 0, length: ns.length)
  if workUserMarkdownHeadingLine.firstMatch(in: text, range: full) != nil { return true }
  if workUserMarkdownFenceLine.firstMatch(in: text, range: full) != nil { return true }
  return workUserMarkdownListLine.numberOfMatches(in: text, range: full) >= 3
}

struct WorkChipMessageText: View {
  @Environment(\.workSkillInstructions) private var skillInstructions
  let text: String
  /// The message's attachments. `[Image #k]` / `[File #k: …]` tokens resolve
  /// against these; with none, every such token stays text.
  var attachments: [AgentChatFileRef] = []
  var foreground: Color = .white
  /// Lane names, colours and chat titles for the chips. Republishes only when
  /// one of those changes.
  @ObservedObject private var entities = WorkThreadEntityDirectory.shared
  @State private var machineDetails: AccountMachine?

  /// One cheap scan before any regex runs. The overwhelming majority of
  /// messages contain no chip at all, and this view is rebuilt for every
  /// visible bubble on every transcript pass.
  private var mayContainChip: Bool {
    text.contains("@") || text.contains("://") || (!attachments.isEmpty && text.contains("["))
  }

  /// Image tokens get a real thumbnail, which needs the composed-`Text` path.
  private var hasImageTokens: Bool {
    text.contains("[Image #") && attachments.contains(where: workChatAttachmentIsImage)
  }

  var body: some View {
    Group {
      if hasImageTokens {
        WorkChipMessageThumbnailText(
          text: text,
          attachments: attachments,
          foreground: foreground
        )
        .environment(\.openURL, chipOpenURLAction)
      } else if mayContainChip {
        Text(
          workChipAttributedMessage(
            text,
            chipForeground: foreground,
            lookup: entities.lookup,
            attachments: attachments.isEmpty ? nil : attachments
          )
        )
        .environment(\.openURL, chipOpenURLAction)
      } else {
        Text(text)
      }
    }
    .font(WorkChatTypography.body)
    .foregroundStyle(foreground)
    .lineSpacing(5)
    .multilineTextAlignment(.leading)
    .fixedSize(horizontal: false, vertical: true)
    .textSelection(.enabled)
    .sheet(item: $machineDetails) { machine in
      WorkMachineChipFactsSheet(machine: machine)
        .presentationDetents([.height(230)])
        .presentationDragIndicator(.visible)
    }
  }

  private var chipOpenURLAction: OpenURLAction {
    OpenURLAction { url in
      if let name = workSkillName(from: url) {
        skillInstructions?.present(name: name)
        return .handled
      }
      if ADEDeepLinkURLParsing.isADELinkScheme(url.scheme), url.host?.lowercased() == "machine",
         let key = url.pathComponents.dropFirst().first?.removingPercentEncoding,
         let machine = AccountService.shared.machines.first(where: { workMachineMentionId($0) == key })
           ?? AccountService.shared.machines.first(where: { $0.machineKey == key })
           ?? AccountService.shared.machines.first(where: { $0.deviceId == key }) {
        machineDetails = machine
        return .handled
      }
      return workOpenChipURL(url)
    }
  }
}

private struct WorkMachineChipFactsSheet: View {
  let machine: AccountMachine

  private var status: String {
    if let updating = machine.directoryUpdatingVerdict() { return updating.statusLine }
    let lastSeenAt = machineLastSeenDate(epochMilliseconds: machine.lastSeenAt)
    let presence = syncMachinePresence(
      connected: false,
      online: machine.online,
      sleepState: machine.sleepState,
      sleepStateAt: machineLastSeenDate(epochMilliseconds: machine.sleepStateAt),
      lastSeenAt: lastSeenAt
    )
    switch presence {
    case .connected, .online:
      return "Online"
    case .asleep:
      return "Asleep"
    case .offline:
      if let lastSeenAt {
        return "Offline · last seen \(lastSeenAt.formatted(.relative(presentation: .named)))"
      }
      return "Offline"
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Label(machine.presentedName, systemImage: "desktopcomputer").font(.headline)
      Text(status).font(.subheadline).foregroundStyle(.secondary)
      if let install = machine.installLabel { Text(install).font(.caption).foregroundStyle(.secondary) }
      if let endpoint = machine.preferredEndpoint {
        Text("\(endpoint.host):\(endpoint.port)").font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
      } else {
        Text("via \(Brand.name) relay").font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
    }
    .padding(20)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private func workMachineMentionId(_ machine: AccountMachine) -> String {
  let key = machine.machineKey.trimmingCharacters(in: .whitespacesAndNewlines)
  if workChatMentionIdIsValid(key) { return key }
  let deviceId = machine.deviceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  if workChatMentionIdIsValid(deviceId) { return deviceId }
  let encoded = key.utf16.map { unit in
    let hex = String(unit, radix: 16)
    return String(repeating: "0", count: max(0, 4 - hex.count)) + hex
  }.joined()
  return "x.\(encoded)"
}

private func workChatMentionIdIsValid(_ id: String) -> Bool {
  !id.isEmpty && id.utf16.allSatisfy { unit in
    (48...57).contains(unit) || (65...90).contains(unit) || (97...122).contains(unit)
      || unit == 46 || unit == 95 || unit == 45
  }
}

@MainActor
private var workChipOpenURLAction: OpenURLAction {
  OpenURLAction { url in
    guard ADEDeepLinkURLParsing.isADELinkScheme(url.scheme) else { return .systemAction }
    DeepLinkRouter.shared.handle(url)
    return .handled
  }
}

/// A sent message whose text names images: each `[Image #k]` chip leads with a
/// 16pt thumbnail of that image, resolved from the message's own attachments.
/// Observes the thumbnail store so a chip upgrades from the glyph to the
/// picture once the bubble's tile has loaded it — only bubbles that name an
/// image pay for that observation.
private struct WorkChipMessageThumbnailText: View {
  let text: String
  let attachments: [AgentChatFileRef]
  let foreground: Color
  @ObservedObject private var thumbnails = WorkChatAttachmentThumbnailStore.shared

  var body: some View {
    var composed = Text(verbatim: "")
    for part in WorkChipDetector.parts(in: text, attachments: attachments) {
      switch part {
      case .text(let run):
        composed = Text("\(composed)\(Text(verbatim: run))")
      case .chip(let chip):
        if case .attachment(let token, let ref) = chip.origin, token.kind == .image,
           let thumbnail = thumbnails.inlineThumbnail(forPath: ref.path) {
          var label = AttributedString(" \(chip.label)")
          label.foregroundColor = foreground
          label.font = .body.weight(.semibold)
          composed = Text("\(composed)\(Text(Image(uiImage: thumbnail)).baselineOffset(-2))\(Text(label))")
        } else {
          var pill = AttributedString(workChipInlineLabel(chip))
          pill.foregroundColor = foreground
          pill.font = .body.weight(.semibold)
          if let url = workChipNavigationURL(chip) {
            pill.link = url
          }
          composed = Text("\(composed)\(Text(pill))")
        }
      }
    }
    return composed
  }
}

struct WorkAssistantMonospacedPreview: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(.caption, design: .monospaced))
      .foregroundStyle(ADEColor.textPrimary)
      .lineSpacing(3)
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .textSelection(.enabled)
      .padding(.vertical, 2)
    .tint(ADEColor.accent)
  }
}

/// Linearly blend two colors in sRGB. `fraction` is the weight of `other`
/// (0 → all `base`, 1 → all `other`), matching CSS `color-mix` semantics where
/// `mix(base X%, other …)` means `other` gets `1 - X` weight. Resolves both
/// colors against the dark trait so the violet base stays consistent.
func workMixColors(_ base: Color, _ other: Color, _ fraction: Double) -> Color {
  let traits = UITraitCollection(userInterfaceStyle: .dark)
  return Color(workBlendColors(
    UIColor(base).resolvedColor(with: traits),
    UIColor(other).resolvedColor(with: traits),
    fraction
  ))
}

/// `workMixColors` on two resolved colours; `fraction` is the weight of `other`.
func workBlendColors(_ a: UIColor, _ b: UIColor, _ fraction: Double) -> UIColor {
  var (ar, ag, ab, aa): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  var (br, bg, bb, ba): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  a.getRed(&ar, green: &ag, blue: &ab, alpha: &aa)
  b.getRed(&br, green: &bg, blue: &bb, alpha: &ba)
  let t = CGFloat(max(0, min(1, fraction)))
  return UIColor(red: ar + (br - ar) * t, green: ag + (bg - ag) * t, blue: ab + (bb - ab) * t, alpha: 1)
}

/// Ceiling on the text an accessibility label carries for one message.
let workChatAccessibilityPreviewLimit = 800

/// The whole assistant message plus the facts the rows render from.
///
/// There is no "visible vs total" axis and no anchor: assistant answers render
/// whole, so `text` IS the message. (Tool output still truncates — that lives in
/// `WorkOutputViewerScreen`/`WorkChatRichCardViews` and is a separate path.)
struct WorkAssistantMessagePreview: Equatable {
  let text: String
  /// Classification of the complete authoritative message. Cached with the
  /// preview so streaming rows do not rescan a growing answer several times
  /// per render.
  let usesMonospacedRendering: Bool
  let totalLineCount: Int
  let totalCharacterCount: Int
}

/// Previews for the visible assistant messages, keyed by message id.
///
/// Every entry is invalidated by identity, never by re-hashing: the message's
/// stamped `markdownDigest` (a short string) decides a hit, so a cache HIT costs
/// nothing proportional to the message. The previous version recomputed
/// `markdown.utf8.count` and `markdown.hashValue` on every lookup, so the hot
/// path — presentation refresh, several times a second, over every visible
/// message — was O(total visible text) even when nothing had changed.
///
/// One preview per message identity: the preview is the whole message, so
/// there is nothing else that could key a second entry.
final class WorkAssistantPreviewCache {
  private final class Entry {
    var identity: String
    var preview: WorkAssistantMessagePreview?

    init(identity: String) {
      self.identity = identity
    }
  }

  private var entries: [String: Entry] = [:]
  /// Cheap stand-in for the message text. Prefers the digest stamped by the
  /// snapshot fold; messages built outside it use their streaming revision or
  /// a raw fallback only until the next snapshot fold.
  private func identity(for message: WorkChatMessage) -> String {
    if let digest = message.markdownDigest {
      return "\(digest):revision=\(message.markdownRevision)"
    }
    if message.markdownRevision > 0 {
      // Incremental messages have not gone through the snapshot fold yet. Do
      // not interpolate the growing markdown here: the revision already gives
      // this cache a unique content identity for the current message.
      return "streaming:\(message.id):revision=\(message.markdownRevision)"
    }
    return "raw:\(message.markdown.utf8.count):\(message.markdown.hashValue)"
  }

  func preview(
    for message: WorkChatMessage,
    classification: Bool? = nil
  ) -> WorkAssistantMessagePreview {
    let identity = identity(for: message)
    let entry: Entry
    if let existing = entries[message.id], existing.identity == identity {
      entry = existing
      if let cached = entry.preview { return cached }
    } else {
      entry = Entry(identity: identity)
      entries[message.id] = entry
    }

    let preview = workAssistantMessagePreview(
      message.markdown,
      classification: classification ?? message.markdownMonospacedClassifier?.usesMonospacedRendering,
      knownLineCount: message.markdownLineCount,
      knownCharacterCount: message.markdownCharacterCount,
      knownMarkdownHasCarriageReturn: message.markdownHasCarriageReturn
    )
    entry.preview = preview
    return preview
  }

  func prune(keeping messageIds: Set<String>) {
    entries = entries.filter { messageIds.contains($0.key) }
  }
}

/// The whole assistant message, plus the counts and the monospaced
/// classification the rows render from.
///
/// There is no line/character budget and no anchor: assistant answers render
/// whole, however long they are. Tool output still truncates; that lives in
/// `WorkOutputViewerScreen`/`WorkChatRichCardViews` and is a separate path.
func workAssistantMessagePreview(
  _ markdown: String,
  classification: Bool? = nil,
  knownLineCount: Int? = nil,
  knownCharacterCount: Int? = nil,
  knownMarkdownHasCarriageReturn: Bool? = nil
) -> WorkAssistantMessagePreview {
  // A side chat's `<send_to_main>` blocks draw as a "Sent to the main chat"
  // note, never as raw tags (desktop `sideChatSendBlocksToMarkdown`). The
  // counts the caller knew describe the raw text, so they are recomputed.
  var markdown = markdown
  var classification = classification
  var knownLineCount = knownLineCount
  var knownCharacterCount = knownCharacterCount
  var knownMarkdownHasCarriageReturn = knownMarkdownHasCarriageReturn
  if workSideChatTextHasSendBlock(markdown) {
    markdown = workSideChatSendBlocksToMarkdown(markdown)
    classification = nil
    knownLineCount = nil
    knownCharacterCount = nil
    knownMarkdownHasCarriageReturn = nil
  }
  // `replacingOccurrences` allocates a second copy of the whole message even
  // when there is nothing to replace, which is the overwhelmingly common case
  // (host transcripts are LF). Scan first, copy only when it would change
  // something.
  let normalized = (knownMarkdownHasCarriageReturn ?? markdown.utf8.contains(0x0D))
    ? markdown.replacingOccurrences(of: "\r\n", with: "\n")
    : markdown
  guard !normalized.isEmpty else {
    return WorkAssistantMessagePreview(
      text: markdown,
      usesMonospacedRendering: false,
      totalLineCount: 0,
      totalCharacterCount: 0
    )
  }

  let usesMonospacedPreview = classification ?? workAssistantMessageUsesMonospacedPreview(normalized)
  let totalLineCount = knownLineCount ?? workAssistantMessageLineCount(normalized)
  let totalCharacterCount = knownCharacterCount ?? normalized.count
  return WorkAssistantMessagePreview(
    text: markdown,
    usesMonospacedRendering: usesMonospacedPreview,
    totalLineCount: totalLineCount,
    totalCharacterCount: totalCharacterCount
  )
}

func workAssistantMessageLineCount(_ text: String) -> Int {
  text.reduce(1) { count, character in
    character == "\n" ? count + 1 : count
  }
}

func workAssistantMessageAccessibilityLabel(_ preview: WorkAssistantMessagePreview) -> String {
  let trimmed = preview.text.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else {
    return "Assistant response."
  }
  if trimmed.count <= 500 {
    return "Assistant response. \(trimmed)"
  }
  return "Assistant response preview. \(trimmed.prefix(500))"
}

func workChatAccessibilityPreview(_ markdown: String) -> String {
  guard markdown.count > workChatAccessibilityPreviewLimit else { return markdown }
  return "\(markdown.prefix(workChatAccessibilityPreviewLimit))..."
}

/// Provider handoff divider: the transcript's "a different agent picked this
/// thread up" marker. Mirrors desktop `AgentChatMessageList` — hairline, the
/// outgoing provider's logo, a small uppercase "handoff" label, an arrow, the
/// incoming provider's logo, hairline. Takes the two providers directly; the
/// same-provider filter and the `metadata` unpack live in `eventCard` and the
/// timeline call site, not here.
struct WorkModelHandoffDivider: View {
  let fromProvider: String
  let toProvider: String
  let accessibilityLabel: String

  var body: some View {
    HStack(spacing: 10) {
      hairline
      HStack(spacing: 8) {
        providerMark(fromProvider)
        Text("Handoff")
          .font(.system(size: 10, weight: .semibold))
          .textCase(.uppercase)
          .tracking(1.4)
          .foregroundStyle(ADEColor.textMuted)
        Image(systemName: "arrow.right")
          .font(.system(size: 10, weight: .bold))
          .foregroundStyle(ADEColor.textMuted)
        providerMark(toProvider)
      }
      hairline
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabel)
  }

  private func providerMark(_ provider: String) -> some View {
    WorkProviderBareLogo(
      provider: provider,
      fallbackSymbol: "terminal.fill",
      tint: ADEColor.textMuted,
      size: 15
    )
    .opacity(0.9)
  }

  private var hairline: some View {
    Rectangle()
      .fill(ADEColor.glassBorder)
      .frame(height: 0.6)
  }
}

/// "Codex hit its limit. A reset credit is banked." — with the way to spend it.
///
/// Desktop parity with `ResetCreditNoticeRow` in `AgentChatMessageList.tsx`:
/// the credit is the one usage notice with something to DO, so the action rides
/// the notice instead of living only in the Limits module a tab away. A reset
/// is scarce and spending it is final, so the button asks first, like the
/// Limits module. The outcome REPLACES the button rather than sitting beside
/// it — the credit is gone either way, and a live button invites a second spend.
struct WorkResetCreditNoticeView: View {
  let card: WorkEventCardModel

  /// Not `@EnvironmentObject`: renders inside a transcript cell (see
  /// `WorkSyncServiceReference`).
  @Environment(\.workSyncService) private var syncReference
  #if DEBUG
  /// Previews only: skips the live capability check. Not in Release builds.
  @Environment(\.adeResetCreditPreviewCanSpend) private var canSpendOverride
  #endif
  @State private var spending = false
  @State private var confirming = false
  @State private var outcome: String?

  private var canSpend: Bool {
    #if DEBUG
    if let canSpendOverride { return canSpendOverride }
    #endif
    return syncReference.service?.canInvokeRemoteAction("usage.consumeResetCredit") == true
  }

  /// Absent when the host omitted `detail.accountId`. The sentence is still
  /// worth reading; there is simply no account to spend against.
  private var accountId: String? { card.metadata.first }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: card.icon)
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(card.tint.color)
      Text(card.title)
        .font(.caption)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 6)
      if let outcome {
        Text(outcome)
          .font(.caption)
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      } else if let accountId, canSpend {
        Button("Use reset") {
          confirming = true
        }
        .buttonStyle(.plain)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .disabled(spending)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityHint("Asks before it uses a reset.")
        // The Codex notice is about a full reset (`parseCodexResetCredits`).
        .alert(ResetCreditKindText.confirmTitle(.full), isPresented: $confirming) {
          Button("Use now") {
            Task { await spend(accountId: accountId) }
          }
          Button("Save for later", role: .cancel) {}
        } message: {
          Text(ResetCreditKindText.effect(.full))
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(ADEColor.warning.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(ADEColor.warning.opacity(0.18), lineWidth: 0.8)
    )
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The host names the outcome; the phone only phrases it. A failure is never
  /// dressed up as a reset — see `workResetCreditOutcomeText`.
  @MainActor
  private func spend(accountId: String) async {
    guard let syncService = syncReference.service else { return }
    spending = true
    defer { spending = false }
    do {
      outcome = workResetCreditOutcomeText(
        try await syncService.consumeUsageResetCredit(accountId: accountId, kind: .full),
        kind: .full
      )
    } catch {
      ADEHaptics.error()
      outcome = error.localizedDescription
    }
  }
}

/// "Claude doesn't allow Full access as root here", with the way out: allow it
/// for the chat's machine, after the same warning desktop shows.
struct WorkRootFullAccessNoticeView: View {
  let card: WorkEventCardModel
  let sessionId: String

  /// Not `@EnvironmentObject`: renders inside a transcript cell (see
  /// `WorkSyncServiceReference`).
  @Environment(\.workSyncService) private var syncReference
  @State private var confirming = false
  @State private var working = false
  @State private var outcome: String?

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: card.icon)
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(card.tint.color)
      Text(card.title)
        .font(.caption)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 6)
      if let outcome {
        Text(outcome)
          .font(.caption)
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      } else if syncReference.service?.canAllowRootFullAccess(sessionId: sessionId) == true {
        Button("Allow") { confirming = true }
          .buttonStyle(.plain)
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .disabled(working)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
          .accessibilityHint("Allows Full access for every chat on this computer.")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(ADEColor.warning.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(ADEColor.warning.opacity(0.18), lineWidth: 0.8)
    )
    .frame(maxWidth: .infinity, alignment: .leading)
    .confirmationDialog("Allow Full access on this machine?", isPresented: $confirming, titleVisibility: .visible) {
      Button("Allow on this machine", role: .destructive) {
        Task { await allow() }
      }
      Button("Keep Accept edits", role: .cancel) {}
    } message: {
      Text("\(Brand.name) runs as root on this computer. Allowing Full access covers every chat on it, and agents there can then change anything on it without asking.")
    }
  }

  @MainActor
  private func allow() async {
    guard let syncService = syncReference.service else { return }
    working = true
    defer { working = false }
    do {
      outcome = try await syncService.allowRootFullAccess(sessionId: sessionId)
        ? "Allowed. The next message runs with Full access."
        : "The computer didn't allow it."
    } catch {
      ADEHaptics.error()
      outcome = error.localizedDescription
    }
  }
}

/// Desktop `formatTurnTokenParts`: `12.3k`, `1.2M`; nil for zero.
func workTurnTokenCount(_ value: Int) -> String? {
  guard value > 0 else { return nil }
  if value >= 1_000_000 { return String(format: "%.1fM", Double(value) / 1_000_000) }
  if value >= 1_000 { return String(format: "%.1fk", Double(value) / 1_000) }
  return String(value)
}

/// Desktop `formatDoneTurnTokenLine`: the usage-limit footer's details line.
func workDoneTurnTokenLine(_ usage: WorkUsageSummary?) -> String? {
  guard let usage else { return nil }
  var segments: [String] = []
  if let value = workTurnTokenCount(usage.inputTokens) { segments.append("in \(value)") }
  if let value = workTurnTokenCount(usage.outputTokens) { segments.append("out \(value)") }
  if let value = workTurnTokenCount(usage.cacheReadTokens) { segments.append("cached \(value) ✶") }
  if let value = workTurnTokenCount(usage.cacheCreationTokens) { segments.append("cache write \(value)") }
  if let value = workTurnTokenCount(usage.reasoningTokens) { segments.append("reasoning \(value)") }
  return segments.isEmpty ? nil : segments.joined(separator: " · ")
}

/// The turn-end line (desktop `DoneTurnDivider` + `ChatTurnWorkSummary`): one
/// row that never wraps —
/// `🕐 ran 4m 30s · 02:15 AM  2 proof filed › [3 sources] · ↑IN 12k/↓OUT 3k/~40k   🔧 4 tools ›  ± 3 files ›`.
/// A failed or interrupted turn leads with the model and reads the status in
/// place of the time. A turn that folded keeps only time, usage, proof and
/// sources (its tools and files moved up to the fold row). A usage-limit turn
/// collapses to one quiet `Paused · usage limit · 4m` line with its token
/// usage behind a details toggle. The tools and files toggles open the turn's
/// lists inline, and "N proof filed ›" opens the proof drawer narrowed to the
/// turn's proof, as on desktop.
/// The context meter lives in the composer (desktop parity).
struct WorkTurnEndMarkerView: View {
  let marker: WorkTurnEndMarker
  var work: WorkTurnWorkDisclosure = .none
  var onToggleWork: (WorkTurnWorkSection) -> Void = { _ in }
  var onToggleWorkItem: (String) -> Void = { _ in }
  /// Opens the proof drawer narrowed to this turn's proof.
  var onOpenProof: (() -> Void)? = nil

  @State private var usageLimitDetailsExpanded = false

  private var status: String {
    marker.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  private var completed: Bool {
    status.isEmpty || status == "completed" || status == "complete" || status == "succeeded" || status == "success"
  }

  private var statusTint: Color {
    status == "failed" ? ADEColor.danger : ADEColor.warning
  }

  private var ranFor: String? { marker.workedDurationLabel.map { "ran \($0)" } }

  private var showsWorkToggles: Bool { !marker.workSummaryInFold }

  private var usageLimitLine: String {
    marker.workedDurationLabel.map { "Paused · usage limit · \($0)" } ?? "Paused · usage limit"
  }

  private var tokenLine: String? { workDoneTurnTokenLine(marker.usage) }

  private var markerAccessibilityLabel: String {
    if marker.usageLimitPaused { return usageLimitLine }
    var parts: [String] = []
    if completed {
      parts.append("Turn ended at \(workTurnSeparatorTimeLabel(marker.time))")
    } else {
      parts.append(contentsOf: [marker.modelLabel, "Turn \(status)", marker.terminalReasonLabel].compactMap { $0?.isEmpty == false ? $0 : nil })
    }
    if let ranFor { parts.append(ranFor) }
    if let tokenLine { parts.append(tokenLine) }
    if marker.proofCount > 0 { parts.append("\(marker.proofCount) proof filed") }
    if marker.sourceCount > 0 { parts.append(workPluralCount(marker.sourceCount, "source")) }
    if showsWorkToggles, let summary = workFormatTurnWorkSummaryLabel(toolCount: work.toolCount, fileCount: work.fileStat?.count ?? 0) {
      parts.append(summary)
    }
    return parts.joined(separator: ". ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        HStack(spacing: 8) {
          if marker.usageLimitPaused {
            usageLimitLead
            chips
          } else {
            lead
            chips
            if let usage = marker.usage, workTurnTokenCount(usage.inputTokens) != nil
                || workTurnTokenCount(usage.outputTokens) != nil
                || workTurnTokenCount(usage.cacheReadTokens) != nil {
              separator
              tokens(usage)
            }
          }
        }
        .lineLimit(1)
        // Desktop keeps the line on one row and lets the time/usage side clip
        // (`overflow-hidden`) so the toggles always fit; laid out at its ideal
        // width, pinned leading, and clipped to what the toggles leave.
        .fixedSize(horizontal: true, vertical: false)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .clipped()
        if showsWorkToggles {
          WorkTurnWorkToggles(disclosure: work, filesLabelSuffix: "", onToggle: onToggleWork)
        }
      }
      .font(.caption2)
      .foregroundStyle(ADEColor.textMuted)
      .frame(minHeight: 44)
      if marker.usageLimitPaused, usageLimitDetailsExpanded, let tokenLine {
        Text(tokenLine)
          .font(.caption2.monospacedDigit())
          .foregroundStyle(ADEColor.textMuted)
          .padding(.leading, 12)
          .overlay(alignment: .leading) {
            Rectangle().fill(ADEColor.glassBorder).frame(width: 0.6)
          }
          .padding(.bottom, 6)
      }
      if showsWorkToggles, work.open != nil {
        WorkTurnWorkInlineDetails(disclosure: work, onToggleItem: onToggleWorkItem)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(markerAccessibilityLabel)
  }

  @ViewBuilder
  private var lead: some View {
    HStack(spacing: 6) {
      if !completed, !marker.modelLabel.isEmpty {
        HStack(spacing: 4) {
          runtimeGlyph
          Text(marker.modelLabel).fontWeight(.medium)
        }
      }
      if let ranFor {
        HStack(spacing: 3) {
          Image(systemName: "clock").font(.system(size: 9, weight: .bold))
          Text(ranFor)
        }
        separator
      }
      if completed {
        Text(workTurnSeparatorTimeLabel(marker.time))
      } else {
        Text(status.adeSentenceCased).fontWeight(.medium)
        if let reason = marker.terminalReasonLabel {
          separator
          Text(reason)
        }
      }
    }
    .font(.caption2.monospacedDigit())
    .foregroundStyle(completed ? ADEColor.textMuted : statusTint.opacity(0.9))
    .fixedSize(horizontal: true, vertical: false)
  }

  private var usageLimitLead: some View {
    Button {
      usageLimitDetailsExpanded.toggle()
    } label: {
      HStack(spacing: 5) {
        Text(usageLimitLine)
        if tokenLine != nil {
          Image(systemName: usageLimitDetailsExpanded ? "chevron.down" : "chevron.right")
            .font(.system(size: 8, weight: .bold))
            .opacity(0.55)
        }
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(tokenLine == nil)
    .accessibilityHint(tokenLine == nil ? "" : "Shows this turn's token usage.")
  }

  @ViewBuilder
  private var chips: some View {
    WorkProofCountLink(count: marker.proofCount, onOpen: onOpenProof)
    if marker.sourceCount > 0 {
      chip(icon: "globe", text: workPluralCount(marker.sourceCount, "source"))
    }
  }

  private func chip(icon: String, text: String) -> some View {
    HStack(spacing: 3) {
      Image(systemName: icon).font(.system(size: 8, weight: .bold))
      Text(text).font(.caption2.monospacedDigit())
    }
    .padding(.horizontal, 5)
    .padding(.vertical, 1)
    .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).stroke(ADEColor.glassBorder, lineWidth: 0.6))
    .fixedSize()
  }

  /// `↑IN 12k / ↓OUT 3k / ~40k`, in desktop's amber / red / emerald.
  private func tokens(_ usage: WorkUsageSummary) -> some View {
    let input = workTurnTokenCount(usage.inputTokens)
    let output = workTurnTokenCount(usage.outputTokens)
    let cached = workTurnTokenCount(usage.cacheReadTokens)
    return HStack(spacing: 3) {
      if let input {
        HStack(spacing: 1) {
          Image(systemName: "arrow.up").font(.system(size: 7, weight: .bold))
          Text("IN").font(.system(size: 8, weight: .semibold))
          Text(input)
        }
        .foregroundStyle(ADEColor.warning.opacity(0.9))
      }
      if input != nil, output != nil || cached != nil { Text("/").opacity(0.4) }
      if let output {
        HStack(spacing: 1) {
          Image(systemName: "arrow.down").font(.system(size: 7, weight: .bold))
          Text("OUT").font(.system(size: 8, weight: .semibold))
          Text(output)
        }
        .foregroundStyle(ADEColor.danger.opacity(0.9))
      }
      if output != nil, cached != nil { Text("/").opacity(0.4) }
      if let cached {
        Text("~\(cached)").foregroundStyle(ADEColor.success.opacity(0.9))
      }
    }
    .font(.caption2.monospacedDigit())
    .fixedSize(horizontal: true, vertical: false)
    .layoutPriority(-1)
  }

  private var separator: some View {
    Text("·").opacity(0.45)
  }

  @ViewBuilder
  private var runtimeGlyph: some View {
    if let asset = providerAssetName(marker.provider) {
      ADEProviderMark(assetName: asset, size: 11)
        .opacity(0.9)
    } else {
      Circle()
        .fill(ADEColor.chatSurfaceAccent(modelId: marker.modelId, provider: marker.provider).opacity(0.75))
        .frame(width: 5, height: 5)
    }
  }
}

/// What the goal card offers on a provider whose profile has goals: hand
/// mirror of desktop `GoalControls` (the `goals` rows of
/// `shared/providerCapabilities.ts`). Used for the shared goal record
/// (`ChatGoal`); Codex and Claude keep their own paths.
struct WorkChatGoalControls: Equatable {
  var edit: Bool
  var pauseResume: Bool
  var clear: Bool
  /// Changes wait for the running turn to end (the engine is a `/goal` message).
  var betweenTurns: Bool
  /// Pause, resume and clear still work during a turn (Qwen's `goal/control`).
  var controlsDuringTurn: Bool = false
  /// False when the provider reports no goal status back (`status: "sent"`).
  var reportsStatus: Bool = true

  /// The row for `provider`, or nil when its chats have no goals.
  static func forProvider(_ provider: String) -> WorkChatGoalControls? {
    switch providerFamilyKey(provider) {
    case "claude", "copilot", "devin":
      return WorkChatGoalControls(edit: true, pauseResume: false, clear: true, betweenTurns: true)
    case "codex", "muse", "opencode":
      return WorkChatGoalControls(edit: true, pauseResume: true, clear: true, betweenTurns: false)
    case "cursor":
      return WorkChatGoalControls(edit: true, pauseResume: true, clear: true, betweenTurns: true)
    case "qwen":
      return WorkChatGoalControls(edit: true, pauseResume: true, clear: true, betweenTurns: true, controlsDuringTurn: true)
    case "grok":
      return WorkChatGoalControls(edit: true, pauseResume: true, clear: true, betweenTurns: true, reportsStatus: false)
    case "antigravity":
      return WorkChatGoalControls(edit: true, pauseResume: false, clear: true, betweenTurns: true, reportsStatus: false)
    default:
      // Droid, Pi and Kimi chats have no goal mechanism DAEX drives.
      return nil
    }
  }
}

/// The chat's goal as the composer chip (desktop `GoalChip` / `GoalCard`):
/// Codex `thread/goal`, Claude's native `/goal`, or the shared goal record
/// every other provider with goals sends. Goals that finished drop it.
struct WorkChatGoalModel: Equatable {
  enum Provider: Equatable { case claude, codex, chat }
  let provider: Provider
  let objective: String
  /// Codex goal status, the shared record's status, or `active` for Claude.
  let status: String
  let iterations: Int?
  let tokensUsed: Double?
  let lastReason: String?
  var statusReported: Bool = true
  var percentComplete: Double? = nil
  var timeUsedSeconds: Double? = nil
  var currentWork: String? = nil
  var providerStatus: String? = nil
  /// `.chat` goals only: what the provider lets the person change.
  var controls: WorkChatGoalControls? = nil
  /// "Grok", "OpenCode": named in the lock and status-not-reported lines.
  var providerLabel: String = ""

  var paused: Bool { provider != .claude && status == "paused" }

  var statusLabel: String {
    if provider == .chat {
      // Desktop `GoalCard` `statusTag`.
      switch status {
      case "reached": return "reached"
      case "blocked": return "blocked"
      case "paused":
        let word = providerStatus?.replacingOccurrences(of: "_", with: " ") ?? ""
        return word.localizedCaseInsensitiveContains("limit") ? word : "paused"
      default: return statusReported ? "active" : "sent"
      }
    }
    switch status {
    case "usage_limited": return "waiting on usage limit"
    case "budget_limited": return "budget reached"
    case "complete": return "reached"
    default: return status.replacingOccurrences(of: "_", with: " ")
    }
  }

  var progressLabel: String? {
    if let iterations, iterations > 0 {
      return provider == .chat ? (iterations == 1 ? "1 check" : "\(iterations) checks") : "iteration \(iterations)"
    }
    var facts: [String] = []
    if let percentComplete, percentComplete > 0 { facts.append("\(Int(percentComplete.rounded()))% done") }
    if let tokensUsed, tokensUsed.isFinite, tokensUsed > 0 {
      if tokensUsed >= 1_000_000 { facts.append(String(format: "%.1fM tokens", tokensUsed / 1_000_000)) }
      else if tokensUsed >= 1_000 { facts.append("\(Int((tokensUsed / 1_000).rounded()))k tokens") }
      else { facts.append("\(Int(tokensUsed)) tokens") }
    }
    if let timeUsedSeconds, timeUsedSeconds >= 60 { facts.append("\(Int(timeUsedSeconds / 60))m") }
    return facts.isEmpty ? nil : facts.joined(separator: " · ")
  }

  /// The card's line when the status is what DAEX sent, not what the provider said.
  var notReportedNote: String? {
    guard provider == .chat, !statusReported else { return nil }
    let name = providerLabel.isEmpty ? "The agent" : providerLabel
    return controls?.reportsStatus == false
      ? "\(name) doesn't report goal status; this is what \(Brand.name) sent."
      : "\(name) hasn't confirmed this goal yet; this is what \(Brand.name) sent."
  }
}

/// Desktop's pick, in its order: a live Codex goal on a Codex chat, else a
/// Claude `/goal` condition, else the shared goal record (desktop
/// `chatGoalFromSnapshot` and the latest `goal_updated` event). A reached goal
/// drops the chip, as it drops the Work row's goal.
func workChatGoalModel(
  provider: String,
  claudeGoal: AgentChatClaudeGoal?,
  codexGoal: AgentChatCodexGoal?,
  chatGoal: ChatGoal? = nil
) -> WorkChatGoalModel? {
  let family = provider.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if family == "codex", let codexGoal, codexGoal.isLive {
    return WorkChatGoalModel(
      provider: .codex,
      objective: codexGoal.objective?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
      status: codexGoal.status ?? "active",
      iterations: nil,
      tokensUsed: codexGoal.tokensUsed,
      lastReason: nil
    )
  }
  if let claudeGoal {
    let condition = claudeGoal.condition.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !condition.isEmpty else { return nil }
    return WorkChatGoalModel(
      provider: .claude,
      objective: condition,
      status: "active",
      iterations: claudeGoal.iterations,
      tokensUsed: nil,
      lastReason: claudeGoal.lastReason?.trimmingCharacters(in: .whitespacesAndNewlines)
    )
  }
  if let chatGoal, chatGoal.isLive, chatGoal.status != "reached" {
    return WorkChatGoalModel(
      provider: .chat,
      objective: chatGoal.objective,
      status: chatGoal.status,
      iterations: chatGoal.checks,
      tokensUsed: chatGoal.tokensUsed,
      lastReason: chatGoal.lastReason,
      statusReported: chatGoal.statusReported,
      percentComplete: chatGoal.percentComplete,
      timeUsedSeconds: chatGoal.timeUsedSeconds,
      currentWork: chatGoal.currentWork,
      providerStatus: chatGoal.providerStatus,
      controls: WorkChatGoalControls.forProvider(provider),
      providerLabel: workChatGoalProviderLabel(provider)
    )
  }
  return nil
}

private func workChatGoalProviderLabel(_ provider: String) -> String {
  switch providerFamilyKey(provider) {
  case "claude": return "Claude"
  case "codex": return "Codex"
  case "cursor": return "Cursor"
  case "opencode": return "OpenCode"
  case "muse": return "Muse"
  case "qwen": return "Qwen"
  case "grok": return "Grok"
  case "copilot": return "GitHub Copilot"
  case "devin": return "Devin"
  case "antigravity": return "Antigravity"
  default: return "The agent"
  }
}

/// One-line goal chip above the composer. Tap opens a sheet with the full
/// objective and the controls the provider has: Codex goals pause and resume;
/// Claude goals (its `/goal`) can only be changed or cleared, between turns.
/// A nil closure hides its button (the host lacks that command).
struct WorkChatGoalChip: View {
  let goal: WorkChatGoalModel
  /// Claude takes `/goal` only between turns.
  let turnActive: Bool
  var onEdit: ((String) -> Void)? = nil
  var onClear: (() -> Void)? = nil
  var onSetPaused: ((Bool) -> Void)? = nil
  /// Codex only: mark the goal `complete` (reached) or `blocked` by hand.
  var onMarkOutcome: ((String) -> Void)? = nil

  @State private var sheetPresented = false
  @State private var pulse = false

  /// Tall enough to open on every control the sheet offers (and the goal's
  /// last-check line), so Clear is never below the fold.
  private var sheetHeight: CGFloat {
    var rows = 0
    if onEdit != nil { rows += 1 }
    if onSetPaused != nil, goal.provider != .claude { rows += 1 }
    if onMarkOutcome != nil { rows += goal.status == "blocked" ? 1 : 2 }
    if onClear != nil { rows += 1 }
    let hasDetail = goal.currentWork?.isEmpty == false || goal.lastReason?.isEmpty == false || goal.notReportedNote != nil
    return 240 + (hasDetail ? 56 : 0) + CGFloat(rows) * 58
  }

  /// Amber while working toward the goal, grey when paused.
  private var dotColor: Color { goal.paused ? ADEColor.textMuted : ADEColor.warning }

  var body: some View {
    Button {
      ADEHaptics.light()
      sheetPresented = true
    } label: {
      HStack(spacing: 5) {
        Image(systemName: "target")
          .font(.caption2.weight(.bold))
          .foregroundStyle(ADEColor.warning)
        Text("Goal")
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.textSecondary)
        Circle()
          .fill(dotColor)
          .frame(width: 5, height: 5)
          .opacity(!goal.paused && pulse ? 0.35 : 1)
          .animation(goal.paused ? nil : .easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: pulse)
          .onAppear { pulse = true }
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(ADEColor.warning.opacity(0.07), in: Capsule(style: .continuous))
      .overlay(Capsule(style: .continuous).stroke(ADEColor.warning.opacity(0.18), lineWidth: 0.5))
      .contentShape(Capsule(style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Goal, \(goal.statusLabel): \(goal.objective)")
    .accessibilityHint("Opens goal controls")
    .accessibilityIdentifier("Work.Chat.GoalChip")
    #if DEBUG
    // `-adePreviewScreen chat-goal -adePreviewOpenGoal`: open the sheet for a screenshot.
    .onAppear {
      if ProcessInfo.processInfo.arguments.contains("-adePreviewOpenGoal") {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { sheetPresented = true }
      }
    }
    #endif
    .sheet(isPresented: $sheetPresented) {
      WorkChatGoalSheet(
        goal: goal,
        turnActive: turnActive,
        onEdit: onEdit,
        onClear: onClear,
        onSetPaused: onSetPaused,
        onMarkOutcome: onMarkOutcome
      )
      .presentationDetents([.height(sheetHeight), .large])
      .presentationDragIndicator(.visible)
    }
  }
}

private struct WorkChatGoalSheet: View {
  let goal: WorkChatGoalModel
  let turnActive: Bool
  let onEdit: ((String) -> Void)?
  let onClear: (() -> Void)?
  let onSetPaused: ((Bool) -> Void)?
  let onMarkOutcome: ((String) -> Void)?

  @Environment(\.dismiss) private var dismiss
  @State private var editing = false
  @State private var draft = ""

  /// Setting or editing the objective waits for the turn to end: Claude's
  /// `/goal`, and every shared-record provider whose row says `betweenTurns`.
  private var editLocked: Bool {
    guard turnActive else { return false }
    switch goal.provider {
    case .claude: return true
    case .codex: return false
    case .chat: return goal.controls?.betweenTurns == true
    }
  }

  /// Pause, resume and clear: as `editLocked`, except where the provider
  /// takes them during a turn (Qwen's `goal/control`).
  private var controlsLocked: Bool {
    editLocked && !(goal.provider == .chat && goal.controls?.controlsDuringTurn == true)
  }

  private var lockedProviderLabel: String {
    goal.provider == .claude ? "Claude" : (goal.providerLabel.isEmpty ? "The agent" : goal.providerLabel)
  }

  /// Pause/resume, where the provider has it: Codex, and a shared-record
  /// goal whose row offers it. Resume also restarts a blocked goal.
  private var pauseResumeOffered: Bool {
    switch goal.provider {
    case .claude: return false
    case .codex: return true
    case .chat:
      guard goal.controls?.pauseResume == true else { return false }
      return goal.status == "active" || goal.status == "paused" || goal.status == "blocked"
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(goal.objective)
            .font(.body)
            .textSelection(.enabled)
          if let currentWork = goal.currentWork, !currentWork.isEmpty {
            Text(currentWork)
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          } else if let lastReason = goal.lastReason, !lastReason.isEmpty {
            Text("Last check: \(lastReason)")
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          }
          if let note = goal.notReportedNote {
            Text(note)
              .font(.footnote)
              .foregroundStyle(ADEColor.textMuted)
          }
        } header: {
          Text(["Goal · \(goal.statusLabel)", goal.progressLabel].compactMap { $0 }.joined(separator: " · "))
        } footer: {
          if editLocked {
            Text("\(lockedProviderLabel) takes goal changes between turns.")
          }
        }

        if editing, let onEdit {
          Section("Edit goal") {
            TextField("Goal", text: $draft, axis: .vertical)
              .lineLimit(2...6)
            let normalizedDraft = draft
              .replacingOccurrences(of: "\\s*[\\r\\n]+\\s*", with: " ", options: .regularExpression)
              .trimmingCharacters(in: .whitespacesAndNewlines)
            Button("Set goal") {
              guard !normalizedDraft.isEmpty, normalizedDraft != goal.objective else { return }
              onEdit(normalizedDraft)
              dismiss()
            }
            .disabled(editLocked || normalizedDraft.isEmpty || normalizedDraft == goal.objective)
          }
        } else {
          Section {
            if onEdit != nil {
              Button {
                draft = goal.objective
                editing = true
              } label: {
                Label("Edit", systemImage: "pencil")
              }
              .disabled(editLocked)
            }
            if pauseResumeOffered, let onSetPaused {
              // A blocked goal resumes too (desktop `GoalCard`).
              let resumes = goal.paused || goal.status == "blocked"
              Button {
                onSetPaused(!resumes)
                dismiss()
              } label: {
                Label(resumes ? "Resume" : "Pause", systemImage: resumes ? "play.fill" : "pause.fill")
              }
              .disabled(controlsLocked)
            }
            // Desktop `GoalCard`: blocked or reached by hand, until it is reached.
            if let onMarkOutcome, goal.status != "complete", goal.status != "reached" {
              if goal.status != "blocked" {
                Button {
                  onMarkOutcome("blocked")
                  dismiss()
                } label: {
                  Label("Mark blocked", systemImage: "exclamationmark.circle")
                }
                .disabled(editLocked)
              }
              Button {
                onMarkOutcome("complete")
                dismiss()
              } label: {
                Label("Mark reached", systemImage: "checkmark.circle")
              }
              .disabled(editLocked)
            }
            if let onClear {
              Button(role: .destructive) {
                onClear()
                dismiss()
              } label: {
                Label("Clear", systemImage: "xmark")
              }
              .disabled(controlsLocked)
            }
          }
        }
      }
      .navigationTitle("Goal")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Done") { dismiss() }
        }
      }
    }
  }
}

private func workTurnSeparatorTimeLabel(_ iso: String) -> String {
  // Matches desktop's "01:34 AM" turn separator format. Falls back to the raw
  // string when the input isn't an ISO date so we never crash on host quirks.
  if let date = turnSeparatorIsoFormatter.date(from: iso) {
    return shortClockFormatter.string(from: date)
  }
  if let date = turnSeparatorIsoFallbackFormatter.date(from: iso) {
    return shortClockFormatter.string(from: date)
  }
  return iso
}

private let turnSeparatorIsoFormatter: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

private let turnSeparatorIsoFallbackFormatter: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime]
  return formatter
}()

private let shortClockFormatter: DateFormatter = {
  let f = DateFormatter()
  f.dateFormat = "hh:mm a"
  f.amSymbol = "AM"
  f.pmSymbol = "PM"
  return f
}()

/// Environment injection for the active chat session's provider/model context.
/// The session view wraps the transcript in `.environment(\.workChatProvider, …)`,
/// `.workChatModelId`, and `.workChatModelLabel` so message bubbles can render
/// the model badge tinted to the chat's accent without threading the values
/// through each call site.
private struct WorkChatProviderEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

private struct WorkChatModelIdEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

private struct WorkChatModelLabelEnvironmentKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

extension EnvironmentValues {
  var workChatProvider: String? {
    get { self[WorkChatProviderEnvironmentKey.self] }
    set { self[WorkChatProviderEnvironmentKey.self] = newValue }
  }

  var workChatModelId: String? {
    get { self[WorkChatModelIdEnvironmentKey.self] }
    set { self[WorkChatModelIdEnvironmentKey.self] = newValue }
  }

  var workChatModelLabel: String? {
    get { self[WorkChatModelLabelEnvironmentKey.self] }
    set { self[WorkChatModelLabelEnvironmentKey.self] = newValue }
  }

  /// Set on the CTO thread only: its accent (the avatar colour) as `#rrggbb`.
  var workChatAccentHexOverride: String? {
    get { self[WorkChatAccentHexOverrideKey.self] }
    set { self[WorkChatAccentHexOverrideKey.self] = newValue }
  }
}

private struct WorkChatAccentHexOverrideKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

struct WorkDeliveryBadge: View {
  enum State: Equatable {
    case sending, steering, steered, sentAfterTurn, notSteered, stoppedUnread, steerFailed, sendFailed

    var label: String {
      switch self {
      case .sending: return "Sending"
      case .steering: return "Steering…"
      case .steered: return "Steered"
      case .sentAfterTurn: return "Sent after turn"
      case .notSteered: return "Not steered — turn ended first"
      case .stoppedUnread: return "Stopped before the agent read it"
      case .steerFailed: return "Steer failed"
      case .sendFailed: return "Couldn't send"
      }
    }

    var icon: String {
      switch self {
      case .sending: return "arrow.up.circle"
      case .steering, .steered, .notSteered, .steerFailed: return "steeringwheel"
      case .sentAfterTurn: return "clock"
      case .stoppedUnread, .sendFailed: return "exclamationmark.triangle"
      }
    }

    var tint: Color {
      switch self {
      case .sending: return ADEColor.accent
      case .steering: return ADEColor.accent
      case .steered: return ADEColor.textMuted
      case .sentAfterTurn: return ADEColor.textMuted
      case .notSteered, .stoppedUnread: return ADEColor.warning
      case .steerFailed, .sendFailed: return ADEColor.warning
      }
    }
  }

  let state: State

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: state.icon)
      Text(state.label)
    }
    .font(.caption2.weight(.semibold))
    .foregroundStyle(state.tint)
    .padding(.horizontal, 2)
    .padding(.top, 1)
    .accessibilityLabel(state.label)
  }
}

private struct WorkUnprocessedMessageActions: View {
  let message: WorkChatMessage
  let onRun: (@MainActor (WorkChatMessage) async throws -> Void)?
  let onEdit: (@MainActor (WorkChatMessage) async throws -> Void)?
  let onDismiss: (@MainActor (WorkChatMessage) async throws -> Void)?

  @State private var pendingAction: String?
  @State private var optimisticResolution: String?
  @State private var errorMessage: String?

  private var settledAction: String? {
    message.unprocessedResolution?.action ?? optimisticResolution
  }

  private var hasDurableSteerId: Bool {
    !(message.steerId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
  }

  var body: some View {
    if let settledAction {
      Text(settledAction == "run_next" ? "Started as the next turn" : "Dismissed")
        .font(.caption2)
        .foregroundStyle(ADEColor.textMuted)
        .accessibilityLabel(
          settledAction == "run_next"
            ? "This message started as the next turn."
            : "This message was dismissed."
        )
    } else {
      VStack(alignment: .trailing, spacing: 6) {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 6) { actionButtons }
          VStack(alignment: .trailing, spacing: 6) { actionButtons }
        }
        if let errorMessage {
          Text(errorMessage)
            .font(.caption2)
            .foregroundStyle(ADEColor.danger)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isStaticText)
        }
      }
    }
  }

  @ViewBuilder
  private var actionButtons: some View {
    if hasDurableSteerId, onRun != nil {
      actionButton(
        title: pendingAction == "run_next" ? "Starting…" : "Run next",
        systemImage: "play.fill",
        action: "run_next",
        primary: true,
        accessibilityHint: "Starts this message as a new turn when the current turn is idle."
      )
    }
    if onEdit != nil {
      actionButton(
        title: "Edit",
        systemImage: "pencil",
        action: "edit",
        primary: false,
        accessibilityHint: "Replaces the composer draft with this message for editing."
      )
    }
    if hasDurableSteerId, onDismiss != nil {
      actionButton(
        title: "Dismiss",
        systemImage: "xmark",
        action: "dismiss",
        primary: false,
        accessibilityHint: "Marks this unprocessed message as dismissed."
      )
    }
  }

  private func actionButton(
    title: String,
    systemImage: String,
    action: String,
    primary: Bool,
    accessibilityHint: String
  ) -> some View {
    Button {
      Task { await perform(action) }
    } label: {
      Label(title, systemImage: systemImage)
        .font(.caption.weight(.semibold))
        .foregroundStyle(primary ? Color.white : ADEColor.textSecondary)
        .frame(minWidth: 44, minHeight: 44)
        .padding(.horizontal, 10)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .background(
      primary ? ADEColor.warning : ADEColor.cardBackground.opacity(0.42),
      in: RoundedRectangle(cornerRadius: 10, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(primary ? ADEColor.warning.opacity(0.4) : ADEColor.glassBorder, lineWidth: 0.8)
    )
    .disabled(pendingAction != nil)
    .accessibilityLabel(title)
    .accessibilityHint(accessibilityHint)
  }

  @MainActor
  private func perform(_ action: String) async {
    guard pendingAction == nil else { return }
    let handler: (@MainActor (WorkChatMessage) async throws -> Void)?
    switch action {
    case "run_next": handler = onRun
    case "edit": handler = onEdit
    case "dismiss": handler = onDismiss
    default: return
    }
    guard let handler else { return }
    pendingAction = action
    errorMessage = nil
    defer { pendingAction = nil }
    do {
      try await handler(message)
      if action == "run_next" || action == "dismiss" {
        optimisticResolution = action
      }
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }
}

func workDeliveryBadgeState(
  deliveryState: String?,
  processed: Bool?,
  steerId: String? = nil
) -> WorkDeliveryBadge.State? {
  switch deliveryState {
  case "queued": return nil
  case "accepted": return .steering
  case "processed": return .steered
  case "unprocessed":
    return steerId?.isEmpty == false ? .notSteered : .stoppedUnread
  case "delivered":
    return steerId?.isEmpty == false ? .sentAfterTurn : nil
  case "inline":
    return .steered
  case "failed": return steerId?.isEmpty == false ? .steerFailed : .sendFailed
  case "sending": return .sending
  default:
    return processed == true && steerId?.isEmpty == false ? .steered : nil
  }
}

// MARK: - Shared assistant message context menu

extension View {
  /// The long-press menu every assistant row carries — the whole-message copy
  /// and the full-output viewer. Shared so the bubble and the split markdown /
  /// monospaced rows of the same message cannot drift apart in wording or in
  /// which actions they offer.
  ///
  /// `linkTexts` is the inline text the row draws; its links get a section of
  /// their own (`WorkMessageLinkMenuItems`), found only when the menu opens.
  func workAssistantMessageContextMenu(
    messageId: String,
    block: WorkMarkdownBlock? = nil,
    onCopy: @escaping () -> Void,
    onOpenFullOutput: @escaping () -> Void,
    linkTexts: [String] = [],
    reaction: WorkAssistantReactionInfo? = nil,
    onReact: (@MainActor (String?, WorkChatReactionPart?) -> Void)? = nil
  ) -> some View {
    let chunkPart: WorkChatReactionPart? = block.flatMap { workMarkdownBlockReactionPart($0) }
    let currentPartEmoji: String? = chunkPart.flatMap { part in
      reaction?.partReactions.first(where: { $0.id == part.id })?.emoji
    }
    // A table block's copy items join this menu (`WorkMessageTextMenuItems`),
    // so the table puts no second menu over the reply's.
    return environment(\.workMarkdownTableCopyInHostMenu, block.map(workMarkdownBlockIsTable) ?? false)
    .adeContextMenu {
      // The CTO thread: long-pressing a chunk lets you react to that exact part
      // (or switch to reacting to the whole message).
      if let onReact {
        if let chunkPart {
          WorkAssistantReactionPicker(
            current: currentPartEmoji,
            label: "React to this part",
            onPick: { emoji in onReact(emoji, chunkPart) }
          )
          ADEMenu {
            WorkAssistantReactionPicker(
              current: reaction?.emoji,
              onPick: { emoji in onReact(emoji, nil) }
            )
          } label: {
            Label("React to whole message", systemImage: "face.smiling")
          }
        } else {
          WorkAssistantReactionPicker(
            current: reaction?.emoji,
            onPick: { emoji in onReact(emoji, nil) }
          )
        }
      }
      // Copy the reply, copy the long-pressed part, or select any range of it
      // (and comment on it) in the selection sheet.
      WorkMessageTextMenuItems(messageId: messageId, block: block, onCopyMessage: onCopy)
      Button(action: onOpenFullOutput) {
        Label("Open full response", systemImage: "arrow.up.left.and.arrow.down.right")
      }
      if !linkTexts.isEmpty {
        WorkMessageLinkMenuItems(source: .assistant(linkTexts))
      }
    }
  }
}

/// Extracts a clean reaction quote from a long-pressed markdown chunk on iPhone.
func workMarkdownBlockReactionPart(_ block: WorkMarkdownBlock) -> WorkChatReactionPart? {
  let raw: String
  switch block.kind {
  case .code(_, let code):
    raw = code.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
  case .rule, .proofCitation, .proofCompare:
    return nil
  default:
    raw = block.kind.inlineTexts.joined(separator: " ")
  }
  return workNormalizedChatReactionPart(quote: raw)
}

/// Faint one-line `↩ <preview>` indicator shown above a scout reply when it
/// answers an earlier message rather than the newest message directly above.
struct WorkReplyToIndicatorView: View {
  let replyTo: WorkChatReplyTo
  let onTap: () -> Void

  var body: some View {
    Button(action: onTap) {
      HStack(spacing: 4) {
        Image(systemName: "arrowshape.turn.up.left")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(ADEColor.textSecondary.opacity(0.7))
        Text(replyTo.preview.isEmpty ? "Earlier message" : replyTo.preview)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary.opacity(0.78))
          .lineLimit(1)
          .truncationMode(.tail)
      }
      .frame(minHeight: 32, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(.vertical, -5)
    .accessibilityLabel("Replying to: \(replyTo.preview.isEmpty ? "earlier message" : replyTo.preview)")
    .accessibilityHint("Jumps to the original message")
    .accessibilityIdentifier("Work.Chat.ReplyToIndicator")
  }
}

/// Environment hook for jumping to the user message a scout reply references.
struct WorkReplyJumpContext {
  let jump: @MainActor (_ targetKey: String) -> Void
}

private struct WorkReplyJumpKey: EnvironmentKey {
  static let defaultValue: WorkReplyJumpContext? = nil
}

extension EnvironmentValues {
  var workReplyJump: WorkReplyJumpContext? {
    get { self[WorkReplyJumpKey.self] }
    set { self[WorkReplyJumpKey.self] = newValue }
  }
}

/// The CTO's emoji on the person's message, as an iMessage tapback: a round
/// badge in the page colour with a hairline edge, ringed in the page colour so
/// it reads as cut out of the bubble's corner (desktop `UserMessageReaction`).
struct WorkUserMessageReactionBadge: View {
  let emoji: String
  @Environment(\.workCtoDisplayName) private var ctoName

  var body: some View {
    Text(emoji)
      .font(.system(size: 15))
      .frame(width: 28, height: 28)
      .background(workChatCanvasBackground, in: Circle())
      .overlay(Circle().strokeBorder(ADEColor.border, lineWidth: 1))
      .padding(3)
      .background(workChatCanvasBackground, in: Circle())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(ctoName ?? "CTO") reacted: \(ctoReactionMeanings[emoji] ?? emoji)")
  }
}

/// The CTO thread's reaction actions, injected into its transcript cells. Nil
/// on every other chat and on an archived CTO chat.
struct WorkAssistantReactionContext {
  /// The message's key, current emoji on that target, the person's pick (nil = remove), and optional part.
  let react: @MainActor (_ targetKey: String, _ current: String?, _ emoji: String?, _ part: WorkChatReactionPart?) -> Void

  /// The pick handler for one answer (supporting whole-message and per-part reactions + undo).
  func picker(for info: WorkAssistantReactionInfo) -> (@MainActor (String?, WorkChatReactionPart?) -> Void)? {
    guard let key = info.key else { return nil }
    let wholeCurrent = info.emoji
    let parts = info.partReactions
    let react = react
    return { emoji, part in
      let current = part.flatMap { p in parts.first(where: { $0.id == p.id })?.emoji } ?? (part == nil ? wholeCurrent : nil)
      react(key, current, emoji, part)
    }
  }
}

private struct WorkAssistantReactionsKey: EnvironmentKey {
  static let defaultValue: WorkAssistantReactionContext? = nil
}

private struct WorkCtoDisplayNameKey: EnvironmentKey {
  static let defaultValue: String? = nil
}

extension EnvironmentValues {
  var workAssistantReactions: WorkAssistantReactionContext? {
    get { self[WorkAssistantReactionsKey.self] }
    set { self[WorkAssistantReactionsKey.self] = newValue }
  }

  /// The CTO's name on the CTO thread, for its reaction's spoken label.
  var workCtoDisplayName: String? {
    get { self[WorkCtoDisplayNameKey.self] }
    set { self[WorkCtoDisplayNameKey.self] = newValue }
  }
}

/// The person's reactions as a quick palette row + "More emoji" menu + undo.
/// Tapping the already-active emoji toggles it off (removes the reaction).
struct WorkAssistantReactionPicker: View {
  let current: String?
  var label: String? = nil
  let onPick: @MainActor (String?) -> Void

  var body: some View {
    ControlGroup {
      ForEach(chatReactionQuickEmojis, id: \.self) { emoji in
        Toggle(isOn: Binding(
          get: { emoji == current },
          set: { _ in onPick(emoji == current ? nil : emoji) }
        )) {
          Text(emoji)
        }
        .menuActionDismissBehavior(.enabled)
        .accessibilityLabel(emoji == current ? "Remove \(chatReactionMeanings[emoji] ?? emoji)" : (chatReactionMeanings[emoji] ?? emoji))
      }
    }
    .controlGroupStyle(.palette)
    ADEMenu {
      ForEach(chatReactionMoreEmojis, id: \.self) { emoji in
        Button {
          onPick(emoji == current ? nil : emoji)
        } label: {
          Text("\(emoji)  \((chatReactionMeanings[emoji] ?? "").capitalized)")
        }
      }
    } label: {
      Label(label.map { "More emoji (\($0.lowercased()))" } ?? "More emoji", systemImage: "plus.circle")
    }
    if current != nil {
      Button(role: .destructive) {
        onPick(nil)
      } label: {
        Label("Remove reaction", systemImage: "xmark.circle")
      }
    }
  }
}

extension View {
  /// The person's whole-message and per-part reactions under a CTO answer row.
  func workAssistantReactionFooter(
    _ info: WorkAssistantReactionInfo,
    onReact: (@MainActor (String?, WorkChatReactionPart?) -> Void)?
  ) -> some View {
    modifier(WorkAssistantReactionFooter(info: info, onReact: onReact))
  }
}

/// Always the same stack, so the answer above keeps its identity when a pill
/// arrives; only the pills pop in.
private struct WorkAssistantReactionFooter: ViewModifier {
  let info: WorkAssistantReactionInfo
  let onReact: (@MainActor (String?, WorkChatReactionPart?) -> Void)?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    let wholeEmoji = info.isLastRow ? info.emoji : nil
    let partReactions = info.partReactions
    let hasPills = wholeEmoji != nil || !partReactions.isEmpty
    VStack(alignment: .leading, spacing: 4) {
      content
      if hasPills {
        FlowReactionPillsRow(
          wholeEmoji: wholeEmoji,
          partReactions: partReactions,
          onReact: onReact
        )
        .transition(reduceMotion ? .opacity : .scale(scale: 0.7, anchor: .leading).combined(with: .opacity))
      }
    }
    .animation(ADEMotion.emphasis(reduceMotion: reduceMotion), value: wholeEmoji)
    .animation(ADEMotion.emphasis(reduceMotion: reduceMotion), value: partReactions)
  }
}

private struct FlowReactionPillsRow: View {
  let wholeEmoji: String?
  let partReactions: [WorkAssistantPartReaction]
  let onReact: (@MainActor (String?, WorkChatReactionPart?) -> Void)?

  var body: some View {
    HStack(spacing: 6) {
      if let wholeEmoji {
        WorkAssistantReactionPill(
          emoji: wholeEmoji,
          isPart: false,
          onRemove: onReact.map { handler in { handler(nil, nil) } }
        )
        .id("whole:\(wholeEmoji)")
      }
      ForEach(partReactions) { entry in
        let part = WorkChatReactionPart(id: entry.id, quote: entry.quote)
        WorkAssistantReactionPill(
          emoji: entry.emoji,
          isPart: true,
          onRemove: onReact.map { handler in { handler(nil, part) } }
        )
        .id("part:\(entry.id):\(entry.emoji)")
      }
    }
  }
}

/// Compact Slack-style reaction chip (emoji + 1, no repeated quote text).
/// Tapping removes the reaction directly; long-pressing the block or message
/// opens the emoji picker to add or change reactions.
struct WorkAssistantReactionPill: View {
  let emoji: String
  var isPart: Bool = false
  let onRemove: (@MainActor () -> Void)?

  var body: some View {
    Group {
      if let onRemove {
        Button {
          ADEHaptics.light()
          onRemove()
        } label: {
          label
        }
        .buttonStyle(.plain)
        .accessibilityHint("Removes your reaction")
      } else {
        label
      }
    }
    .accessibilityLabel(
      onRemove != nil
        ? "Remove \(emoji) reaction"
        : "You reacted: \(chatReactionMeanings[emoji] ?? emoji)"
    )
    .accessibilityIdentifier(isPart ? "Work.Chat.AssistantPartReactionPill" : "Work.Chat.AssistantReactionPill")
  }

  private var label: some View {
    HStack(spacing: 4) {
      Text(emoji)
        .font(.system(size: 12))
      Text("1")
        .font(.caption2.weight(.semibold))
        .monospacedDigit()
        .foregroundStyle(ADEColor.accent)
    }
    .padding(.horizontal, 8)
    .frame(height: 22)
    .background(ADEColor.accent.opacity(0.14), in: Capsule(style: .continuous))
    .overlay(Capsule(style: .continuous).strokeBorder(ADEColor.accent.opacity(0.4), lineWidth: 1))
    .contentShape(Capsule(style: .continuous))
  }
}

/// Why ADE wrote a message into the chat (`metadata.hostContinuation.reason`),
/// for an older host that sends no `label`. A current host stamps the line
/// itself (desktop `HOST_CONTINUATION_REASON_LABEL`), so a new reason needs no
/// change here.
func workAdeMessageReasonLabel(_ reason: String) -> String {
  switch reason {
  case "interrupted_turn_recovery": return "Resuming your last request after a restart"
  case "stall_nudge": return "Asked for a status check"
  case "continuity_recovery": return "Rebuilt this chat's thread from \(Brand.name) history"
  case "plan_followup": return "Sent your plan decision"
  case "background_work_ended": return "A background job it was waiting on finished"
  case "background_work_lost": return "Background work it was waiting on was lost"
  case "chat_wait": return "A chat it was waiting on is ready"
  case "subagent_question": return "A subagent has a question"
  case "subagent_awaiting_user": return "A subagent is waiting on you"
  case "cto_stall_nudge": return "A chat it started looks stuck"
  case "cto_follow": return "News from chats it follows"
  case "provider_schedule_cleanup": return "Cleaning up old provider schedules"
  case "cto_intro": return "Started the CTO's introduction"
  case "cto_handoff_note": return "Asked for a hand-off note"
  case "cto_child_report": return "A chat it started reported back"
  case "cto_review": return "Reviewed a correction"
  case "cto_reaction_wake": return "Noted your reaction"
  default: return "Sent a message for you"
  }
}

/// A plain chat's Pin/Unpin in its ⋯: the account pin, the same one as the
/// Chats row's menu and swipe. Observes the store itself so the gated header
/// menu needs no pin state of its own. Hidden until the account's pins are
/// read, so a write never starts from an empty list.
struct WorkChatAccountPinButton: View {
  let pinId: String
  let action: () -> Void
  @ObservedObject private var bots = BotsStore.shared

  var body: some View {
    if bots.loaded {
      BotsPinButton(pinned: bots.isPinned(pinId), action: action)
    }
  }
}

/// A message a scout wrote into this chat: its answer to an ask this chat
/// made, or (on a scout's own page) a scout asking. Drawn as that scout, with
/// its still face and name, never as the reader's bubble (desktop
/// `FoldedMessageRow`, source `bot`).
struct WorkBotMessageRow: View {
  let author: WorkBotAuthor
  let text: String
  @ObservedObject private var bots = BotsStore.shared

  /// The look the host saved with the row, else the registry's, else the one its id gives.
  private var look: BotLook {
    if author.animal != nil || author.color != nil {
      return BotLook(animal: author.animal, color: author.color, skin: author.skin, seed: author.botId)
    }
    return bots.bot(author.botId)?.look ?? defaultBotLookFor(author.botId)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        // A still: nothing in a transcript animates.
        BotAvatarView(look: look, size: 24, state: .still)
        Text(author.displayName)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        Text(author.reply ? "answered" : "asked")
          .font(.caption)
          .foregroundStyle(ADEColor.textMuted)
        Spacer(minLength: 0)
      }
      Text(text)
        .font(.body)
        .foregroundStyle(ADEColor.textPrimary)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(12)
    .background(ADEColor.surfaceBackground.opacity(0.7), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(ADEColor.glassBorder, lineWidth: 0.8)
    )
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(author.displayName) \(author.reply ? "answered" : "asked"): \(text)")
    .adeInspectable("Work.Chat.BotMessageRow", metadata: ["botId": author.botId])
  }
}

/// Strips internal scout-instruction footer from a `cto_stall_nudge` before
/// displaying it to the person (desktop `stripCtoStallNudgeInstructions`).
func workStripCtoStallNudgeInstructions(_ text: String) -> String {
  let pattern = #"\r?\n\r?\nFix what is not the person's call by steering the chat[\s\S]*$"#
  guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
    return text
  }
  let range = NSRange(text.startIndex..<text.endIndex, in: text)
  let cleaned = regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: "")
    .trimmingCharacters(in: .whitespacesAndNewlines)
  return cleaned.isEmpty ? text : cleaned
}

/// A message ADE wrote into the chat (a recovery resume, a status check, a
/// wake). Never the reader's bubble: one quiet "ADE" line with the reason, and
/// a tap opens the words the agent read (desktop `FoldedMessageRow`, source
/// `ade`).
struct WorkAdeMessageRow: View {
  let reason: String
  /// The host's line (`metadata.hostContinuation.label`); nil from an older host.
  var hostLabel: String? = nil
  /// Concise outcome for a completed quiet `cto_stall_nudge` turn (e.g.
  /// "Checked · still working"), rendered right on the existing collapsed pill.
  var outcome: String? = nil
  let text: String
  @State private var isExpanded = false

  var body: some View {
    let label = hostLabel.flatMap { $0.isEmpty ? nil : $0 } ?? workAdeMessageReasonLabel(reason)
    let trimmedOutcome = outcome?.trimmingCharacters(in: .whitespacesAndNewlines)
    let displayOutcome = (trimmedOutcome?.isEmpty == false) ? trimmedOutcome : nil
    let displayText = reason == "cto_stall_nudge" ? workStripCtoStallNudgeInstructions(text) : text
    let accessibilitySummary = displayOutcome.map { "\(label) · \($0)" } ?? label
    VStack(alignment: .leading, spacing: 6) {
      Button {
        withAnimation(.easeOut(duration: 0.15)) { isExpanded.toggle() }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "info.circle")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.textMuted)
          Text(Brand.name)
            .font(.caption.weight(.semibold))
            .foregroundStyle(ADEColor.textSecondary)
          Text(label)
            .font(.caption)
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
          if let displayOutcome {
            Text("·")
              .font(.caption)
              .foregroundStyle(ADEColor.textMuted)
              .accessibilityHidden(true)
            Text(displayOutcome)
              .font(.caption.weight(.medium))
              .foregroundStyle(ADEColor.textSecondary)
              .lineLimit(1)
              .layoutPriority(1)
          }
          Spacer(minLength: 4)
          Image(systemName: "chevron.right")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.textMuted)
            .rotationEffect(.degrees(isExpanded ? 90 : 0))
        }
        .frame(minHeight: 32)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Message \(Brand.name) sent: \(accessibilitySummary)")
      .accessibilityHint(isExpanded ? "Hides what the agent was told." : "Shows what the agent was told.")
      if isExpanded {
        Text(displayText)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(ADEColor.textPrimary.opacity(0.03), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .stroke(ADEColor.textPrimary.opacity(0.08), lineWidth: 0.8)
    )
    .frame(maxWidth: .infinity, alignment: .trailing)
    .adeInspectable("Work.Chat.AdeMessageRow", metadata: ["reason": reason])
  }
}
