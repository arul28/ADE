import SwiftUI
import UIKit
import AVKit

let workChatBottomAnchorSpacerHeight: CGFloat = 1
let workChatContentBottomGutterHeight: CGFloat = 2
let workChatSubagentActivePopupHeight: CGFloat = 34
/// The composer chip strip. Its capsules declare `minHeight: 44` for the touch
/// target, so the row that holds them has to be 44 too — pinning it to 34 was
/// what squeezed the PR chip's label into an ellipsis.
let workChatComposerChipRowHeight: CGFloat = 32
/// Gap between the floating badge chip row (and the jump-to-latest button in
/// line with it) and the top of the composer.
let workChatFloatingBadgeRowBottomPadding: CGFloat = 6
/// Space between the composer card and the bottom safe-area edge.
let workChatComposerBottomGap: CGFloat = 4

private struct WorkCompactEdgeRailKey: EnvironmentKey {
  static let defaultValue = false
}

extension EnvironmentValues {
  /// The phone layout is on a display with a vertical edge rail (the Duo's
  /// closed outer display, upright): the chat's composer lines up with the
  /// rail's last capsule, as it does on the inner display.
  var workCompactEdgeRail: Bool {
    get { self[WorkCompactEdgeRailKey.self] }
    set { self[WorkCompactEdgeRailKey.self] = newValue }
  }
}
let workChatColumnCoordinateSpace = "work-chat-column"

/// DEBUG screenshots only: `-adePreviewReconnecting` shows the reconnecting
/// notice on a live chat, so its place above the prompt box can be checked
/// without cutting the machine's connection.
#if DEBUG
let workChatPreviewForcesReconnecting = ProcessInfo.processInfo.arguments.contains("-adePreviewReconnecting")
#else
let workChatPreviewForcesReconnecting = false
#endif
/// How much of the transcript's empty tail (tail row + row spacing) may sit
/// under the bottom chrome.
let workChatTranscriptTailTuck: CGFloat = 18

func workChatRectsNearlyEqual(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
  abs(lhs.minX - rhs.minX) <= 0.5 && abs(lhs.minY - rhs.minY) <= 0.5
    && abs(lhs.width - rhs.width) <= 0.5 && abs(lhs.height - rhs.height) <= 0.5
}
let workChatOlderHistoryTriggerDistance: CGFloat = 240
let workChatOlderHistoryRearmDistance: CGFloat = 420
let workChatOlderHistoryScrollableDistance: CGFloat = 1

/// The composer ⋯'s Issue context section, handed down to the composer's menu.
struct WorkChatAttachIssueAction {
  let run: () -> Void
}

private struct WorkChatAttachIssueKey: EnvironmentKey {
  static let defaultValue: WorkChatAttachIssueAction? = nil
}

private struct WorkChatAttachGitHubIssueKey: EnvironmentKey {
  static let defaultValue: WorkChatAttachIssueAction? = nil
}

extension EnvironmentValues {
  var workChatAttachIssue: WorkChatAttachIssueAction? {
    get { self[WorkChatAttachIssueKey.self] }
    set { self[WorkChatAttachIssueKey.self] = newValue }
  }
  var workChatAttachGitHubIssue: WorkChatAttachIssueAction? {
    get { self[WorkChatAttachGitHubIssueKey.self] }
    set { self[WorkChatAttachGitHubIssueKey.self] = newValue }
  }
}

struct WorkChatOlderHistoryLoadResult {
  let succeeded: Bool
  let hasMoreHistory: Bool
  let addedTimelineEntries: Bool

  static let failed = WorkChatOlderHistoryLoadResult(
    succeeded: false,
    hasMoreHistory: false,
    addedTimelineEntries: false
  )

  static func loaded(hasMoreHistory: Bool, addedTimelineEntries: Bool) -> Self {
    WorkChatOlderHistoryLoadResult(
      succeeded: true,
      hasMoreHistory: hasMoreHistory,
      addedTimelineEntries: addedTimelineEntries
    )
  }
}

/// Why the chat timeline is empty. `timeline.isEmpty` alone cannot tell a
/// genuinely empty chat from one whose transcript request is still in flight
/// or was dropped, and rendering "No chat messages yet" for the latter two is
/// a false negative the user cannot distinguish from data loss.
enum WorkChatTranscriptLoadState: Hashable {
  case idle
  case loading
  case failed(String)
}

/// Copy for a failed transcript load. A transport error can arrive empty or as
/// whitespace; falling back keeps the failure state from reading like a blank
/// card, which is the exact ambiguity this state exists to remove.
func workChatTranscriptFailureMessage(_ message: String) -> String {
  let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else {
    return "The machine didn’t answer the transcript request."
  }
  return trimmed
}

/// Chat-shaped loading chrome. Replaces the old spinner inside a glass card,
/// which read as a blank sheet with a throbber in the middle.
struct WorkChatTranscriptSkeleton: View {
  var accessibilityLabelText = "Loading transcript"

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        ADESkeletonView(width: 168, height: 36, cornerRadius: 16)
        Spacer(minLength: 48)
      }
      HStack {
        Spacer(minLength: 64)
        ADESkeletonView(width: 132, height: 28, cornerRadius: 14)
      }
      HStack {
        ADESkeletonView(width: 210, height: 52, cornerRadius: 16)
        Spacer(minLength: 36)
      }
      HStack {
        Spacer(minLength: 80)
        ADESkeletonView(width: 96, height: 24, cornerRadius: 12)
      }
    }
    .padding(.top, 8)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabelText)
    .accessibilityAddTraits(.updatesFrequently)
  }
}

struct WorkChatOpeningSessionPlaceholder: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      WorkChatTranscriptSkeleton()
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 16)
    .padding(.top, 12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .adeScreenBackground()
  }
}

/// The chat's own frame while it connects: the destination's header stays on
/// top (title and machine), a centred "Connecting to <machine>…" line fills the
/// thread, and the composer sits at the bottom, disabled until the chat loads.
/// It replaces a bare top-aligned skeleton that showed no header and no
/// composer, and read as a broken screen.
struct WorkChatConnectingFrame: View {
  let machineName: String?
  /// Messages ADE Cloud holds for the chat: drawn in the thread's place,
  /// with the connecting line above them, until the chat loads.
  var held: WorkCloudHeldThread? = nil
  var sessionId: String = ""
  /// Replaces the connecting line (no spinner): the chat is not on the
  /// phone, so nothing is loading.
  var unavailableNotice: String? = nil

  private var connectingText: String {
    guard let machineName = machineName?.trimmingCharacters(in: .whitespacesAndNewlines),
          !machineName.isEmpty else { return "Connecting…" }
    return "Connecting to \(machineName)…"
  }

  var body: some View {
    VStack(spacing: 0) {
      if let held {
        heldStatusLine
        // No composer here yet to take a failed message back: Put back waits
        // for the chat to load (Dismiss and Cancel still work).
        CloudHeldMessagesStandalone(thread: { var thread = held; thread.onPutBack = nil; return thread }(), sessionId: sessionId)
      } else {
        centredConnectingLine
      }
      disabledComposer
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .adeScreenBackground()
    .adeInspectable("Work.Chat.Connecting")
  }

  private var heldStatusLine: some View {
    HStack(spacing: 8) {
      if unavailableNotice == nil {
        ProgressView()
          .controlSize(.small)
      }
      Text(unavailableNotice ?? connectingText)
        .font(.footnote.weight(.medium))
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder
  private var centredConnectingLine: some View {
    Spacer(minLength: 0)
    VStack(spacing: 10) {
      ProgressView()
        .controlSize(.regular)
      Text(connectingText)
        .font(.subheadline.weight(.medium))
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
    }
    .padding(.horizontal, 32)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.updatesFrequently)
    Spacer(minLength: 0)
  }

  /// The composer's shape with nothing live in it: you cannot send until the
  /// chat has loaded, and the frame says so instead of hiding the field.
  private var disabledComposer: some View {
    HStack(spacing: 8) {
      Text("Message")
        .font(.body)
        .foregroundStyle(ADEColor.textMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
      Image(systemName: "arrow.up")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(ADEColor.textMuted)
        .frame(width: 32, height: 32)
        .background(ADEColor.textMuted.opacity(0.15), in: Circle())
    }
    .padding(.leading, 16)
    .padding(.trailing, 6)
    .padding(.vertical, 6)
    .frame(minHeight: 44)
    .workChatGlass(in: Capsule(style: .continuous))
    .opacity(0.6)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Message field")
    .accessibilityValue("Unavailable while connecting")
  }
}

/// The line at the top of a screen while the ADE Cloud computer its work
/// lives on wakes: the computer starts, and its chats and lanes answer once
/// it is up.
struct CloudComputerWakeBanner: View {
  let machineName: String

  var body: some View {
    HStack(spacing: 10) {
      ProgressView()
        .controlSize(.small)
      VStack(alignment: .leading, spacing: 1) {
        Text("Waking \(machineName)…")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
        Text("A cloud computer can take a minute to start.")
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(2)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .padding(.horizontal, 12)
    .padding(.top, 6)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.updatesFrequently)
    .adeInspectable("CloudComputer.Waking")
  }
}

/// The line at the top of a screen when a wake of the ADE Cloud computer
/// its work lives on failed: what went wrong, and one action. The rows stay
/// listed; the person tries again or closes the line.
struct CloudComputerWakeFailedBanner: View {
  enum Action {
    case retry(() -> Void)
    case dismiss(() -> Void)
    /// A state the person can't close (the account can't start work now).
    case none
  }

  let message: String
  let action: Action
  /// False inside a list that already insets its cards (the Hub).
  var insetsFromEdges = true

  var body: some View {
    HStack(alignment: .center, spacing: 10) {
      Image(systemName: "exclamationmark.icloud")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(ADEColor.warning)
        .accessibilityHidden(true)
      Text(message)
        .font(.subheadline)
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(3)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      switch action {
      case .retry(let retry):
        Button("Try again", action: retry)
          .font(.subheadline.weight(.semibold))
          .buttonStyle(.borderless)
          .foregroundStyle(ADEColor.accent)
          .adeInspectable("CloudComputer.WakeFailed.Retry")
      case .none:
        EmptyView()
      case .dismiss(let dismiss):
        Button(action: dismiss) {
          Image(systemName: "xmark")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(ADEColor.textSecondary)
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Close")
        .adeInspectable("CloudComputer.WakeFailed.Close")
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
    .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .padding(.horizontal, insetsFromEdges ? 12 : 0)
    .padding(.top, insetsFromEdges ? 6 : 0)
    .accessibilityElement(children: .contain)
    .adeInspectable("CloudComputer.WakeFailed")
  }
}

/// The top line of the Work list, which belongs to no single machine: the
/// last failed wake with a Close button. A wake in progress is not listed
/// here; the chat it opens says so.
struct CloudComputerWakeStatusLine: View {
  let failure: (fleetKey: String, message: String)?
  let onDismissFailure: (String) -> Void

  var body: some View {
    if let failure {
      CloudComputerWakeFailedBanner(message: failure.message, action: .dismiss { onDismissFailure(failure.fleetKey) })
    }
  }
}

extension View {
  /// Shows work that lives on an ADE Cloud computer without waking it:
  /// the computer's state (asleep, waking, deleted, refused) and the idle
  /// cleanup's "deleting soon" notice sit at the top. Reading never wakes a
  /// computer; only doing (a send, a terminal, a Git action) does. A
  /// computer the server lists awake is connected with no wake, and
  /// `onAwake` runs once it answers. Any other machine changes nothing.
  /// `context` says what a deleted computer's line offers: a chat's next
  /// message, or a lane page's New computer.
  /// `restingStateInHeader`: the screen's header shows asleep and waking
  /// (`CloudLaneHeaderStateButton`), so only a failed wake, a refusal, a
  /// deleted computer and the deleting-soon notice take a line here.
  func showsCloudLaneState(
    fleetKey: String?,
    context: CloudLaneLineContext = .chat,
    restingStateInHeader: Bool = false,
    onAwake: (() async -> Void)? = nil
  ) -> some View {
    modifier(CloudLaneStateModifier(fleetKey: fleetKey, context: context, restingStateInHeader: restingStateInHeader, onAwake: onAwake))
  }
}

private struct CloudLaneStateModifier: ViewModifier {
  let fleetKey: String?
  let context: CloudLaneLineContext
  let restingStateInHeader: Bool
  let onAwake: (() async -> Void)?
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared

  /// The server's word on the computer: the connect below runs again when it changes.
  private var serverStatus: String {
    syncPublishes.service.cloudServerInstance(fleetKey: fleetKey)?.status ?? ""
  }

  func body(content: Content) -> some View {
    content
      .safeAreaInset(edge: .top, spacing: 0) {
        if syncPublishes.service.isCloudFleetKey(fleetKey) {
          CloudLaneStateLines(fleetKey: fleetKey, context: context, showsRestingState: !restingStateInHeader)
        }
      }
      .task(id: "\(fleetKey ?? "")#\(serverStatus)") {
        guard let fleetKey, let sync = SyncService.shared, sync.isCloudFleetKey(fleetKey),
              fleetKey != sync.focusedMachineKey,
              let fleet = sync.machineFleet, !fleet.isLive(fleetKey),
              // Awake by the server's word: connect, never wake.
              sync.cloudServerInstance(fleetKey: fleetKey)?.isAwake == true
        else { return }
        if await fleet.connect(machineKey: fleetKey, timeout: .seconds(10), wake: false), !Task.isCancelled {
          await onAwake?()
        }
      }
  }
}


/// `distanceFromTop` is how far the reader has scrolled from the first row, so
/// it grows downward — the inverse of the geometry-probe `topY` this used to
/// take, which was published from a per-frame `GeometryReader` riding the
/// header row.
///
/// `hasError` scopes to the host page that failed, not to scroll-back as a
/// whole. Buffered entries are already on the phone and cost no network, so a
/// dropped history page must not strand the reader on top of history they
/// already have — that combination is what turned one timed-out page into a
/// transcript that would not scroll again.
/// Cap on back-to-back older pages that add no rows, so a transcript of one
/// enormous turn cannot pull its whole history in one burst.
let workChatOlderHistoryEmptyPageChainLimit = 8

func workChatShouldRequestOlderHistory(
  distanceFromTop: CGFloat,
  triggerArmed: Bool,
  loading: Bool,
  hasError: Bool,
  hasBufferedEntries: Bool,
  hasHostHistory: Bool,
  triggerDistance: CGFloat = workChatOlderHistoryTriggerDistance
) -> Bool {
  guard distanceFromTop <= triggerDistance,
        triggerArmed,
        !loading
  else { return false }
  if hasBufferedEntries { return true }
  return !hasError && hasHostHistory
}

/// Keeps pulling while the transcript is still too short to scroll.
///
/// The buffered-entry bypass matters more here than at the scroll trigger: a
/// transcript that fits the viewport cannot be scrolled, so the reader has no
/// way to re-arm anything. Letting a failed host page block the local reveal
/// there leaves buffered history unreachable by any gesture at all.
func workChatShouldContinueAutomaticOlderHistory(
  distanceFromBottom: CGFloat,
  contentFitsViewport: Bool,
  loading: Bool,
  hasError: Bool,
  hasBufferedEntries: Bool,
  hasHostHistory: Bool
) -> Bool {
  guard contentFitsViewport,
        distanceFromBottom <= workChatOlderHistoryScrollableDistance,
        !loading
  else { return false }
  if hasBufferedEntries { return true }
  return !hasError && hasHostHistory
}

struct WorkChatSummaryRenderContext: Equatable {
  let compactionIdleMode: String
  /// Idle time after which the chat's prompt cache is gone: the lifetime Claude wrote, or an hour when unknown.
  let compactFirstIdleSeconds: TimeInterval
  /// When the cache lifetime started, when the host reported it; the turn end stands in otherwise.
  let promptCacheSince: Date?
  let compactFirstMinTokens: Int
  let compactFirstSupported: Bool
  let manualCompactAvailable: Bool
  let isAvailable: Bool
  let provider: String
  let model: String
  let modelId: String?
  let reasoningEffort: String
  let effectiveFastMode: Bool
  /// The account's Fast permission, from the host. False locks the bolt.
  let fastModeAllowed: Bool
  let runtimeMode: String
  /// False while the summary is a roster stand-in: its access mode is unknown.
  let accessModeKnown: Bool
  /// Set once a Cursor chat has been promoted to a cloud agent. A cloud run
  /// refuses every inline steer, so the send capability withholds that mode.
  let cursorCloudAgentId: String?
  /// Host pin for local vs cloud. When present it wins over a leftover agent id.
  let cursorRuntime: String?
  let fastModeSupported: Bool
  let idleSinceAt: String?
  let endedAt: String?
  let lastOutputPreview: String?
  let requestedCwd: String?
  let modelLabel: String
  let contextWindowFallback: Int?
  let claudeGoal: AgentChatClaudeGoal?
  let codexGoal: AgentChatCodexGoal?
  /// The shared goal record (`ChatGoal`) of every other provider with goals.
  var chatGoal: ChatGoal? = nil
  /// Copilot's context tier, Auto profile, and whether a profile change is still pending.
  let copilotContextTier: String
  let copilotAutoTier: String?
  let copilotAutoTierPending: Bool
  let spawnKind: AgentChatSpawnKind?
  let orchestrationParentSessionId: String?
  let subagentTakeoverPromptShownAt: String?
  let parentTitle: String?
  /// The host's own count of what is still blocking this chat. The only thing
  /// that can rescue a pending-input card the transcript swept without a
  /// `pending_input_resolved` receipt — see `WorkPendingInputQueue.resolved(_:)`.
  let pendingInputItemId: String?
  let activeBackgroundTaskCount: Int?
  /// "Effort pending" / "Fast mode pending" / "Settings pending" while the host
  /// holds a setting change until background work ends; nil otherwise.
  let pendingSettings: WorkPendingSettingsChipModel?
  /// Live usage-limit resume state, already normalized (and back-filled from the
  /// deprecated `usageLimitParkedUntil` mirror for older hosts). Non-nil is the
  /// one and only reason the resume pill renders.
  let usageLimitResume: WorkUsageLimitResumeModel?
  /// This chat's move to another machine, when there is one (drives the card
  /// above the composer and the first-send confirmation).
  let crossMachineHandoff: AgentChatCrossMachineHandoffRecord?
  /// Batch move waiting for approval in this chat, projected by the host.
  let crossMachineBatchApproval: AgentChatCrossMachineBatchMoveApproval?
  /// This chat is a side chat (`/side`): read-only on its main chat's model,
  /// so the composer shows no model or access controls.
  var isSideChat = false
  /// The composer offers `/side` (a Work chat on a provider that can fork).
  var offersSideChat = false
  /// The chat's work copies on other machines whose simulator, emulator or
  /// screen it drives (`workRemoteWorkDevices`): their pills sit beside the
  /// lane's own tools.
  var remoteDevices: [WorkRemoteWorkDevice] = []

  init(_ summary: AgentChatSessionSummary?, parentTitle: String? = nil) {
    guard let summary else {
      self.compactionIdleMode = "ask"
      self.compactFirstIdleSeconds = 3600
      self.promptCacheSince = nil
      self.compactFirstMinTokens = 200_000
      self.compactFirstSupported = false
      self.manualCompactAvailable = false
      self.isAvailable = false
      self.provider = ""
      self.model = ""
      self.modelId = nil
      self.reasoningEffort = ""
      self.effectiveFastMode = false
      self.fastModeAllowed = true
      self.accessModeKnown = false
      self.runtimeMode = ""
      self.cursorCloudAgentId = nil
      self.cursorRuntime = nil
      self.fastModeSupported = false
      self.idleSinceAt = nil
      self.endedAt = nil
      self.lastOutputPreview = nil
      self.requestedCwd = nil
      self.modelLabel = "Model"
      self.contextWindowFallback = nil
      self.claudeGoal = nil
      self.codexGoal = nil
      self.copilotContextTier = "default"
      self.copilotAutoTier = nil
      self.copilotAutoTierPending = false
      self.spawnKind = nil
      self.orchestrationParentSessionId = nil
      self.subagentTakeoverPromptShownAt = nil
      self.parentTitle = nil
      self.pendingInputItemId = nil
      self.activeBackgroundTaskCount = nil
      self.pendingSettings = nil
      self.usageLimitResume = nil
      self.crossMachineHandoff = nil
      self.crossMachineBatchApproval = nil
      return
    }

    self.compactionIdleMode = summary.compactionIdleMode ?? "ask"
    // The brain resolves the window (Claude's measured 5m/1h, OpenAI's 30m, an
    // hour when the model's vendor is unknown); older brains send only the cache.
    self.compactFirstIdleSeconds = summary.compactFirstIdleMs.map { TimeInterval($0) / 1000 }
      ?? (summary.promptCache?.ttl == "5m" ? 300 : 3600)
    self.promptCacheSince = summary.promptCache?.since.flatMap(workParsedDate)
    self.compactFirstMinTokens = summary.compactFirstMinTokens ?? 200_000
    self.compactFirstSupported = summary.compactionIdleMode != nil
    self.manualCompactAvailable = summary.manualCompactAvailable == true
    self.isAvailable = true
    self.provider = summary.provider
    self.model = summary.model
    self.modelId = summary.modelId
    self.reasoningEffort = summary.reasoningEffort ?? ""
    self.effectiveFastMode = summary.effectiveFastMode
    self.fastModeAllowed = summary.effectiveFastModeAllowed
    self.accessModeKnown = summary.rosterDerived != true
    self.runtimeMode = workInitialRuntimeMode(summary)
    self.cursorCloudAgentId = summary.cursorCloudAgentId
    self.cursorRuntime = summary.cursorRuntime
    self.fastModeSupported = workChatComposerSupportsFastMode(summary)
    self.idleSinceAt = summary.idleSinceAt
    self.endedAt = summary.endedAt
    self.lastOutputPreview = summary.lastOutputPreview
    self.requestedCwd = summary.requestedCwd
    self.modelLabel = prettyWorkChatModelName(summary.model)
    self.contextWindowFallback = workContextWindowFallback(modelId: summary.modelId, model: summary.model)
    self.claudeGoal = summary.claudeGoal
    self.codexGoal = summary.codexGoal
    self.chatGoal = summary.chatGoal
    self.copilotContextTier = workCopilotContextTier(summary.copilotContextTier)
    self.copilotAutoTier = summary.copilotAutoTier
    self.copilotAutoTierPending = summary.copilotAutoTierPending == true
    self.spawnKind = summary.spawnKind
    self.orchestrationParentSessionId = summary.orchestrationParentSessionId
    self.subagentTakeoverPromptShownAt = summary.subagentTakeoverPromptShownAt
    self.parentTitle = parentTitle
    self.pendingInputItemId = summary.pendingInputItemId
    self.activeBackgroundTaskCount = summary.activeBackgroundTaskCount
    self.pendingSettings = workPendingSettingsChip(
      effortChange: summary.reasoningEffortChange,
      heldSettings: summary.pendingSettingsAfterBackground
    )
    self.usageLimitResume = workUsageLimitResumeModel(for: summary)
    self.crossMachineHandoff = summary.crossMachineHandoff
    self.crossMachineBatchApproval = summary.crossMachineBatchApproval
    self.isSideChat = summary.sideChatParentSessionId?
      .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    self.remoteDevices = workRemoteWorkDevices(summary.remoteWork)
  }

  var currentModelId: String {
    modelId ?? model
  }
}

struct WorkChatSessionRenderContext: Equatable {
  let id: String
  let laneId: String
  let providerFallback: String?
  let chatIdleSinceAt: String?
  let endedAt: String?
  let lastOutputPreview: String?
  let normalizedStatus: String
  /// Session-row fallback for the chat summary's `pendingInputItemId`, used the
  /// same way `workSessionCanonicalState` already prefers the summary and falls
  /// back to the row.
  let pendingInputItemId: String?

  init(_ session: TerminalSessionSummary) {
    self.id = session.id
    self.laneId = session.laneId
    self.providerFallback = workChatProviderFamilyFromToolType(session.toolType)
    self.chatIdleSinceAt = session.chatIdleSinceAt
    self.endedAt = session.endedAt
    self.lastOutputPreview = session.lastOutputPreview
    self.normalizedStatus = normalizedWorkChatSessionStatus(session: session, summary: nil)
    self.pendingInputItemId = session.pendingInputItemId
  }
}

/// Injects SyncService as an environment object when one exists, for the
/// sheets a transcript cell presents. The chat view holds only a
/// non-observing reference, so it cannot use `.environmentObject` directly.
private struct WorkOptionalSyncServiceObject: ViewModifier {
  let service: SyncService?

  func body(content: Content) -> some View {
    if let service {
      content.environmentObject(service)
    } else {
      content
    }
  }
}

/// Optimistic reaction overrides for one assistant message key before the host event lands.
struct WorkAssistantReactionOverride: Equatable, Hashable {
  /// `nil` = no whole-message override; `.some(nil)` = optimistic removal; `.some(emoji)` = optimistic emoji.
  var whole: String?? = nil
  /// Per-part overrides by part id (`nil` value = optimistic removal).
  var parts: [String: WorkAssistantPartReaction?] = [:]

  var isEmpty: Bool { whole == nil && parts.isEmpty }
}

/// Live values a transcript row reads beyond its own render entry. Each one
/// is folded only into the revisions of the rows that draw it, so a streaming
/// flip, an in-flight action or a keyboard resize reconfigures those rows and
/// leaves every other row's cell and cached height alone.
struct WorkChatTranscriptRowInputs: Equatable {
  var streamingAssistantMessageId: String?
  var isStreamingTurn: Bool
  var liveTurnEntryIds: Set<String>
  var latestReasoningCardId: String?
  var latestTurnEndTurnId: String?
  var viewportHeightBucket: Int
  /// The reader's card open/closed overrides. Each row folds in only the
  /// overrides for ids it draws (see `workTimelineEntryExpansionSignature`),
  /// so opening one card re-measures that card's row and nothing else.
  var cardExpansion = WorkCardExpansionState()
  /// The person's reactions not yet in the transcript, by reaction key. Each
  /// row folds in only the one for its own answer.
  var assistantReactionOverrides: [String: WorkAssistantReactionOverride] = [:]
  /// Row briefly highlighted after tapping a scout's `↩ <preview>` reply-to link.
  var highlightedReplyEntryId: String? = nil
}

/// The optimistic reaction a row draws for its answer, if there is one.
private func workAssistantReactionOverride(
  _ entry: WorkTimelineRenderEntry,
  overrides: [String: WorkAssistantReactionOverride]
) -> WorkAssistantReactionOverride? {
  guard !overrides.isEmpty else { return nil }
  let key: String?
  switch entry.payload {
  case .assistantMarkdownBlock(let model): key = model.reaction.key
  case .assistantMonospaced(let model): key = model.reaction.key
  case .entry(let timelineEntry):
    if case .message(let message) = timelineEntry.payload, message.role == "assistant" {
      key = message.assistantReactionKey
    } else {
      key = nil
    }
  case .userSegment: key = nil
  }
  return key.flatMap { overrides[$0] }
}

/// The part of the reader's expansion overrides that one timeline entry
/// draws: the entry's own id, its card's id, for the grouped panels its
/// members' and files' ids, and for a turn line its proof and tools/files lists
/// (plus the rows opened inside them). Nil when none apply, so an untouched
/// row's revision is exactly its base.
func workTimelineEntryExpansionSignature(
  _ entry: WorkTimelineEntry,
  expansion: WorkCardExpansionState
) -> Int? {
  guard !expansion.expandedIds.isEmpty || !expansion.collapsedIds.isEmpty else { return nil }
  var owned: Set<String> = [entry.id]
  var ownedPrefix: String?
  func ownTurnWork(_ turnKey: String) {
    owned.insert(workTurnWorkExpansionId(.tools, turnKey: turnKey))
    owned.insert(workTurnWorkExpansionId(.files, turnKey: turnKey))
    ownedPrefix = workTurnWorkItemExpansionPrefix(turnKey: turnKey)
  }
  switch entry.payload {
  case .toolCard(let card): owned.insert(card.id)
  case .commandCard(let card): owned.insert(card.id)
  case .fileChangeCard(let card): owned.insert(card.id)
  case .subagentStoppedGroup(let model): owned.insert(model.id)
  case .eventCard(let card): owned.insert(card.id)
  case .adeCard(let card): owned.insert(card.id)
  case .backgroundJobRun(let run): owned.insert(run.id)
  case .turnFold(let model):
    owned.insert(model.id)
    ownTurnWork(model.turnEndTurnId ?? model.turnId)
  case .turnEndMarker(let marker):
    ownTurnWork(marker.turnId)
  case .toolGroup(let group):
    owned.insert(group.id)
    for member in group.members { owned.insert(member.id) }
  case .changedFiles(let group):
    owned.insert(group.id)
    for file in group.files { owned.insert(file.id) }
  default:
    break
  }
  var expanded = expansion.expandedIds.intersection(owned)
  if let ownedPrefix {
    for id in expansion.expandedIds where id.hasPrefix(ownedPrefix) { expanded.insert(id) }
  }
  let collapsed = expansion.collapsedIds.intersection(owned)
  guard !expanded.isEmpty || !collapsed.isEmpty else { return nil }
  var hasher = Hasher()
  for id in expanded.sorted() { hasher.combine(id) }
  hasher.combine(0)
  for id in collapsed.sorted() { hasher.combine(id) }
  return hasher.finalize()
}

/// A row's full revision: the engine's content revision (`base`) plus only
/// the live inputs this row's view actually reads.
func workChatTranscriptRowRevision(
  _ entry: WorkTimelineRenderEntry,
  base: Int,
  inputs: WorkChatTranscriptRowInputs
) -> Int {
  var hasher = Hasher()
  var touched = false
  if let reaction = workAssistantReactionOverride(entry, overrides: inputs.assistantReactionOverrides) {
    // A pick not yet in the transcript adds/updates/removes pills under its answer.
    hasher.combine("reaction")
    hasher.combine(reaction)
    touched = true
  }
  if inputs.highlightedReplyEntryId == entry.sourceEntryId {
    hasher.combine("reply-highlight")
    touched = true
  }
  guard case .entry(let timelineEntry) = entry.payload else {
    // Assistant markdown/monospace rows carry their own streaming flag in the
    // model, which is already in `base`.
    guard touched else { return base }
    hasher.combine(base)
    return hasher.finalize()
  }
  if let expansion = workTimelineEntryExpansionSignature(timelineEntry, expansion: inputs.cardExpansion) {
    hasher.combine("expansion")
    hasher.combine(expansion)
    touched = true
  }
  if inputs.liveTurnEntryIds.contains(timelineEntry.id) {
    // Keep-open-while-live cards (plans, ADE cards) change with the turn.
    hasher.combine("live")
    touched = true
  }
  switch timelineEntry.payload {
  case .message(let message):
    if message.id == inputs.streamingAssistantMessageId {
      hasher.combine("streaming")
      touched = true
    }
  case .eventCard(let card):
    if card.kind == "reasoning", card.id == inputs.latestReasoningCardId, inputs.isStreamingTurn {
      hasher.combine("reasoning-live")
      touched = true
    }
  case .pendingQuestion:
    // An in-flight action is an interaction change (see
    // `transcriptInteractionRevision`), not part of this row's revision.
    hasher.combine(inputs.viewportHeightBucket)
    touched = true
  default:
    break
  }
  guard touched else { return base }
  hasher.combine(base)
  return hasher.finalize()
}

struct WorkChatSessionView: View {
  @Environment(\.accessibilityReduceMotion) var reduceMotion
  /// A non-observing handle, NOT `@EnvironmentObject`: SyncService publishes
  /// ~15 times a second on a connected phone, and observing it here re-ran
  /// this body — and rebuilt every transcript row — on each publish. The one
  /// SyncService value this view draws arrives as
  /// `suppressDomainHydrationNotices` from the destination, which observes it.
  @Environment(\.workSyncService) private var syncServiceReference

  let session: WorkChatSessionRenderContext
  let chatSummaryContext: WorkChatSummaryRenderContext
  /// The thread engine's main-actor face. Every transcript-derived value this
  /// view draws (timeline, presentation, pending inputs, streaming state) is a
  /// field of `thread.frame`, folded off the main actor.
  let thread: ChatThreadModel
  let artifacts: [ComputerUseArtifactSummary]
  let cardExpansionSnapshot: WorkCardExpansionState
  let cardExpansionRenderSignature: Int
  let artifactContentRenderSignature: Int
  let artifactDrawerPresentedSnapshot: Bool
  let sendingSnapshot: Bool
  let errorMessageSnapshot: String?
  @Binding var cardExpansion: WorkCardExpansionState
  @Binding var artifactContent: [String: WorkLoadedArtifactContent]
  @Binding var fullscreenImage: WorkFullscreenImage?
  @Binding var artifactDrawerPresented: Bool
  let artifactRefreshInFlight: Bool
  let artifactRefreshError: String?
  @Binding var sending: Bool
  @Binding var errorMessage: String?
  @State var actionInFlight = false
  @State var isNearBottom = true
  @State var unreadBelowCount = 0
  @State var lastTimelineTailId: String?
  /// The CTO thread's drawn row ids at the last timeline change: its "new
  /// messages below" counts only rows it newly draws, not the hidden work
  /// (and not a page shift that drops an old row as a new one arrives).
  @State var lastCtoDrawnRowIds: Set<String> = []
  /// The digest line's height, grown with Dynamic Type like its caption.
  @ScaledMetric(relativeTo: .caption) var ctoDigestHeight: CGFloat = ctoDigestLineHeight
  @State var scrollViewportHeight: CGFloat = 0
  @State var scrollViewportWidth: CGFloat = 0
  /// The transcript's frame in the chat column's space. It extends under the
  /// header and the composer; the insets are derived from how far.
  @State var transcriptFrameInColumn: CGRect = .zero
  /// A sign-in card the person dismissed, by the failed turn (or the
  /// before-send reason) it was for.
  @State var dismissedSignInFailureId: String?
  /// The machine and provider (`providerSignInStatusKey`) whose agent the
  /// machine says has no login, read when the chat opens (desktop reads the
  /// same status for its before-send card). Keyed, so another provider's or
  /// machine's answer never stands in while a new read runs.
  @State var providerSignedOutBeforeSendKey: String?
  /// The account's answer on Claude for a chat on an ADE Cloud computer
  /// (`adeCloudClaudeKey`), kept only when it is definite.
  @State var adeCloudClaudeRead: WorkAdeCloudClaudeReadState?
  /// Bumped when the Claude pass page closes, so the account is read again.
  @State var adeCloudClaudeRecheck = 0
  @State var adeCloudClaudePassPageShown = false
  /// The machine that gave `adeCloudClaudeRead`: the pass page reads there too.
  @State var adeCloudClaudeReadHost: ProviderAccountsHost?
  /// A "Send again" from the pass card is on its way.
  @State var adeCloudClaudeResending = false
  /// The free model the sign-in card offers a brand-new person on the chat's
  /// machine, or nil (someone signed in there before, or no free models).
  @State var signInFreeModelId: String?
  /// A "Use a free model" switch is running: another tap does nothing, so a
  /// stopped turn is sent once.
  @State var signInFreeModelSwitching = false
  @State var bottomChromeMinY: CGFloat = 0
  @State var transcriptSafeInsets = EdgeInsets()
  /// The transcript's handle on its own `UICollectionView`. Replaces the
  /// `ScrollViewProxy` that used to be threaded through every row builder.
  @State var transcriptScroller = WorkChatTranscriptScroller()
  /// What the scenes in this transcript reach the chat through: the timeline,
  /// to see whether the reader answered, and the prompt box.
  @State var sceneBridge = WorkSceneChatBridge()
  @State var contextUsageViewModelCache = WorkContextUsageViewModelCache()
  /// One presentation host for every box in this transcript. Boxes reach it
  /// through `\.workOutputViewer` rather than each carrying its own cover.
  @StateObject var outputViewer = WorkOutputViewerModel()
  /// The one text-selection sheet for this chat's transcript rows.
  @StateObject var textSelection = WorkMessageTextSelectionModel()
  /// The skill chip sheet: one per chat surface, asked for by chips in cells.
  @StateObject var skillInstructions = WorkSkillInstructionsModel()
  @State var composerSettingMutationInFlight = false
  @State var composerSettingMutationGeneration = 0
  @State var pendingCodexFastMode: Bool?
  @State var scrollStateSessionId: String?
  @State var olderHistoryLoadInFlight = false
  @State var olderHistoryLoadError: String?
  @State var olderHistoryTriggerArmed = true
  /// Consecutive older pages that added no timeline rows (see
  /// `requestEarlierTimelineEntries`).
  @State var olderHistoryEmptyPageChain = 0
  /// The visible row count a reveal of buffered history asked for; cleared
  /// when a frame with at least that many rows lands.
  @State var olderRevealRequestedCount: Int?
  @State var olderHistoryAutomaticContinuationPending = false
  @State var olderHistoryLoadTask: Task<Void, Never>?
  let isLive: Bool
  /// The chat's ADE Cloud computer sleeps with its card kept: an answer goes
  /// through and wakes it, so cards stay answerable with no live link.
  var answersWakeCloudComputer = false
  /// A waiting card (question, approval, permission) can take an answer now.
  var pendingInputAnswerable: Bool { isLive || answersWakeCloudComputer }
  let hostUnreachable: Bool
  /// `SyncService.shouldSuppressDomainHydrationNotices`, read by the caller.
  var suppressDomainHydrationNotices = false
  let canComposeMessages: Bool
  let canSendMessages: Bool
  let sendWillQueue: Bool
  let sendWillQueueIsReconnect: Bool
  let activeSendModesAvailable: Bool
  let queueAwareStopAvailable: Bool
  let transportHealth: SyncTransportHealth
  let composerDraftRestore: WorkChatComposerDraftRestore?
  var inputLockMessage: String? = nil
  /// Why a send can't go now, from the chat's host screen (an ADE Cloud
  /// chat whose deleted computer ADE can't make again). The composer can't
  /// send and says this; the same sentence is the line above the chat.
  var sendBlockedReason: String? = nil
  let transitionNamespace: Namespace.ID?
  let onOpenLane: (() -> Void)?
  let onSend: @MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode) async -> Bool
  var onSendWithCompaction: (@MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode, Bool) async -> Bool)? = nil
  let onInterrupt: @MainActor (AgentChatStopMode) async -> Void
  let onRestoreCancelledQueue: (@MainActor (String) async -> Void)?
  /// `chat.updateSession { autoContinueAtUsageLimit: }` — false for Don't
  /// continue, true for Try again / Turn on.
  var onSetUsageLimitAutoContinue: (@MainActor (Bool) async -> Void)? = nil
  /// `chat.resumeUsageLimitNow` — sends the continue prompt immediately.
  var onResumeUsageLimitNow: (@MainActor () async -> Void)? = nil
  /// `chat.continueUsageLimitOnAlternate` — starts the task on another account.
  var onContinueUsageLimitOnAlternate: (@MainActor () async -> Void)? = nil
  var onStopSubagentTask: (@MainActor (String) async -> Void)? = nil
  /// Opens a spawned child chat on its machine; the CTO thread's spawn rows use it.
  var onSelectSubagent: (@MainActor (WorkSubagentSnapshot) async -> Void)? = nil
  /// Opens a chat the CTO started on another machine or ADE Cloud.
  var onOpenRemoteSpawnedChat: (@MainActor (CtoRemoteSpawn) -> Void)? = nil
  /// Opens Chat Info on a native subagent's detail (its result); the CTO's background-tasks row uses it.
  var onOpenSubagentDetail: (@MainActor (WorkSubagentSnapshot) async -> Void)? = nil
  /// A spawned child chat's current title (renamed or auto-titled), when a list knows it.
  var childChatTitle: (@MainActor (String) -> String?)? = nil
  let onApproveRequest: @MainActor (String, AgentChatApprovalDecision, String?) async -> Void
  /// Approve a Codex plan and implement it in a chat of its own. Nil when this
  /// screen's host cannot offer it; the plan card then shows Approve alone.
  var onImplementPlanInNewChat: (@MainActor (String) async -> Void)? = nil
  let onRespondToQuestion: @MainActor (String, String, AgentChatInputAnswerValue?, String?) async -> Void
  let onSubmitQuestionAnswers: @MainActor (String, [String: AgentChatInputAnswerValue], String?) async -> Void
  let onDeclineQuestion: @MainActor (String) async -> Void
  /// Dismiss a question the host marked dismissible. Absent on hosts/screens
  /// that cannot dismiss, which is why the card hides the button when it is nil.
  var onDismissQuestion: (@MainActor (String) async -> Void)? = nil
  let onRespondToPermission: @MainActor (String, AgentChatApprovalDecision) async -> Void
  let onRetryLoad: @MainActor () async -> Void
  let onOpenFile: @MainActor (String) async -> Void
  let onOpenPr: @MainActor (Int) async -> Void
  let onLoadArtifact: WorkArtifactLoader
  let onRefreshArtifacts: @MainActor () async -> Void
  /// Cited proof the chat's list does not hold, found on the chat's host by id.
  var citedProofArtifacts: [String: ComputerUseArtifactSummary] = [:]
  /// Asks the chat's host once about a cited id its list does not hold.
  var onResolveMissingProof: (@MainActor (String) async -> Void)? = nil
  let onCancelSteer: @MainActor (String) async -> Void
  let onEditSteer: @MainActor (String, String) async -> Void
  let onDispatchSteerInline: (@MainActor (String) async -> Void)?
  let onDispatchSteerInterrupt: (@MainActor (String) async -> Void)?
  /// Moves a staged message to a new position; nil when the provider keeps
  /// its own queue or the host predates `chat.moveSteer`.
  let onMoveSteer: (@MainActor (String, Int) async -> Void)?
  /// True when the chat now runs on the model.
  /// The model id, and its provider when the picker named it.
  let onSelectModel: @MainActor (String, String?) async -> Bool
  let onSelectRuntimeMode: @MainActor (String) async -> Bool
  let onSelectEffort: @MainActor (String) async -> Void
  let onSelectCodexFastMode: @MainActor (Bool) async -> Bool
  let onSelectCopilotTiers: @MainActor (String, String?) async -> Bool

  /// Opens the parent chat for a standalone spawned child session. The nested
  /// transcript viewer uses its own back control and leaves this unset.
  var onOpenParentSession: (() -> Void)? = nil

  var resolvedSessionStatus: String? = nil
  /// Set while the chat's ADE Cloud computer is not awake: the picker lists
  /// ADE Cloud's models instead of asking a machine the chat is not on.
  var modelPickerCloudCatalog: CloudModelCatalog? = nil
  /// The models this chat's own machine runs, for the newer-version offer
  /// (ADE-300). Nil when the phone holds no list for that machine: no offer.
  var loadModelUpgradeCandidates: (@MainActor () async -> [String]?)? = nil
  var lanes: [LaneSummary] = []
  var lanesRenderSignature: Int = 0
  // Host-side scroll-back: the engine reports whether older history exists
  // (disk or host); the callback pulls the next page.
  var onLoadOlderTranscript: (@MainActor () async -> WorkChatOlderHistoryLoadResult)? = nil
  var subagentSnapshots: [WorkSubagentSnapshot] = []
  var subagentSnapshotsRenderSignature: Int = 0
  var scheduledWorkSnapshots: [WorkScheduledWorkSnapshot] = []
  var scheduledWorkSnapshotsRenderSignature: Int = 0
  var onOpenChatInfo: (() -> Void)? = nil
  /// What the Chat info pill says, or nil when it should not show: only while
  /// a subagent or background work is running, or proof was filed.
  var chatInfoPill: WorkChatInfoPillModel? = nil
  /// Fork the current Claude thread in this lane (session-quota card).
  var onForkChatInLane: (@MainActor () async -> Void)? = nil
  var prBadge: WorkChatPrBadgeModel? = nil
  var onOpenPrDetails: (() -> Void)? = nil
  /// PR Watch / Ship for the chat's open PR. Nil hides the chip (no open PR,
  /// or a host without `prs.setChatWatch`).
  var prWatch: WorkChatPrWatchModel? = nil
  var onSetPrWatch: ((String?) -> Void)? = nil
  /// Codex goal controls. Nil when the host lacks the command; Claude goals go
  /// through `/goal` as a message and need none of these.
  var onSetCodexGoal: ((String) -> Void)? = nil
  var onSetCodexGoalPaused: ((Bool) -> Void)? = nil
  /// Codex only: mark the goal `complete` (reached) or `blocked` by hand.
  var onMarkCodexGoalOutcome: ((String) -> Void)? = nil
  var onClearCodexGoal: (() -> Void)? = nil
  /// Goal controls for every other provider with goals (`chat.editGoal`,
  /// `pauseGoal` / `resumeGoal`, `clearGoal`), sent to the chat's machine. Nil
  /// when that brain lacks the command.
  var onEditChatGoal: ((String) -> Void)? = nil
  var onSetChatGoalPaused: ((Bool) -> Void)? = nil
  var onClearChatGoal: (() -> Void)? = nil
  var compactComposer = false
  /// The CTO identity session, which may never queue: the host rewrites a
  /// queued delivery on that session into the provider's first live-redirect
  /// mode, so a "send after turn" entry in the composer menu would promise a
  /// wait the brain never honors. Deliberately its own flag rather than a
  /// second meaning for `showsLaneActions`, which only governs lane/PR chrome.
  var liveRedirectOnlySends = false
  /// The chat's brain takes every steer mode its provider profile lists
  /// (`WorkActiveSendCapability.forProfileHost`).
  var hostHasProviderProfiles = false
  var isPersonalChat: Bool = false
  var attachmentsAvailable: Bool = true
  var personalModelCatalogAvailable: Bool = true
  var personalSessionUpdatesAvailable: Bool = true
  /// The machine that owns a personal chat; nil for the focused machine.
  var personalMachineKey: String? = nil
  /// Present only when the paired host advertises provider-neutral
  /// `chat.recoverTurn` or the legacy Codex-specific recovery action.
  /// Keeping this optional prevents a new phone build from offering controls
  /// that an older ADE brain cannot execute.
  var onRecoverCodexTurn: (@MainActor (String, String, String) async throws -> String)? = nil
  var onRunUnprocessedMessage: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  var onEditUnprocessedMessage: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  var onDismissUnprocessedMessage: (@MainActor (WorkChatMessage) async throws -> Void)? = nil
  /// Whether the transcript this chat is showing has actually arrived. An empty
  /// timeline is the same shape for a brand-new chat, a transcript request still
  /// in flight, and a `chat_subscribe` that was dropped and will never be
  /// answered — only this tells the empty state which of the three it is.
  /// Defaults to `.idle` so callers that have not wired a real load state keep
  /// today's behaviour instead of silently claiming a chat is loading.
  var transcriptLoadState: WorkChatTranscriptLoadState = .idle
  /// Re-requests the transcript after a failed load. When nil the failure state
  /// renders without a Retry button rather than offering a dead control.
  var onRetryTranscript: (() -> Void)? = nil
  /// False for a read-only quick look: no sign-in card there.
  var providerSignInAllowed: Bool = true
  /// The connection to the chat's machine, where a signed-out agent signs in
  /// again. Nil when the phone cannot reach that machine.
  var providerSignInHost: ProviderAccountsHost? = nil
  /// The chat's machine, by name, for the sign-in card.
  var providerSignInMachineName: String = "this computer"
  /// The Claude or Codex account the chat runs as; nil is the machine's default.
  var providerSignInInstanceId: String? = nil
  /// The chat's machine is an ADE Cloud computer. Claude there runs on the
  /// account's Claude pass, never on a sign-in on that one computer.
  var providerSignInIsAdeCloud: Bool = false
  /// Where the account's sign-ins are read, in order: the chat machine's own
  /// live connection, then the machine the phone drives. The answer is
  /// account-wide, so either says the same; neither read wakes a computer.
  var adeCloudSignInReadHosts: [ProviderAccountsHost] = []
  var onTakeOverSubagent: (@MainActor () async -> Void)? = nil
  var onKeepReportingSubagent: (@MainActor () async -> Void)? = nil
  /// The chat's pending thread comments. Empty on a host that predates them.
  var threadComments: [ChatThreadComment] = []
  /// `chat.updateThreadComment` (comment id, new body, new send flag). Nil
  /// hides the comments chip, which is how an older host shows nothing new.
  var onUpdateThreadComment: (@MainActor (String, String?, Bool?) async throws -> Void)? = nil
  var onDeleteThreadComment: (@MainActor (String) async throws -> Void)? = nil
  /// `chat.createThreadComment` for a text quote. Nil on a host that cannot
  /// take one from the phone; the selection sheet then offers copy only.
  var onCreateThreadComment: (@MainActor (WorkThreadCommentDraft) async throws -> Void)? = nil
  /// Cross-machine handoff card actions and the send gate (where new messages
  /// go). Nil hides the card's buttons and sends without asking (an older host
  /// has no record).
  var crossMachineHandoffActions: WorkCrossMachineHandoffActions? = nil
  /// Approve or deny a pending batch move projected onto this caller chat.
  var crossMachineBatchMoveApprovalActions: WorkCrossMachineBatchMoveApprovalActions? = nil
  /// The wide display's tools column. When set, a lane tool chip opens the
  /// chip's tool as a pane tab instead of a full-screen cover, and the chip's
  /// own poll is the pane's only state source. Nil on every pushed chat.
  var duoPane: DuoWorkPaneModel? = nil
  /// A book-folded Duo chat keeps its composer to the trailing page.
  @Environment(\.duoComposerLeadingInset) private var duoComposerLeadingInset
  @Environment(\.workCompactEdgeRail) private var workCompactEdgeRail
  @Environment(\.duoLayout) private var composerDuoLayout
  /// A short window (a phone or the Duo's outer display held landscape): the
  /// chrome under the thread takes one row less (the send notice joins the
  /// pill row instead of standing on its own above it).
  @Environment(\.verticalSizeClass) private var composerVerticalSizeClass
  /// The tools pane is open beside this chat. Its tools are then in the pane's
  /// toolbar, so the composer drops its lane tool chips (never the chat's own).
  var duoPaneOpen = false
  /// Hands the lane tool chips up to the destination's header menus.
  var toolsRelay: WorkChatToolsRelay? = nil
  /// Attach a Linear issue to this chat, from the composer's ⋯ (as on
  /// desktop). Nil when the host cannot.
  var onAttachIssue: (() -> Void)? = nil
  /// Attaches a GitHub issue to this chat, when the host can take one. The
  /// Linear twin above; both draw under the composer's Issue context section.
  var onAttachGitHubIssue: (() -> Void)? = nil
  /// Opens this chat's side chat. Set only while the chat has one; the badge
  /// row then shows a Side chat chip (never otherwise).
  var onOpenSideChat: (() -> Void)? = nil
  /// Set on the CTO thread only. Its turns draw calm: quiet chips for state
  /// changes instead of the turn-end line, one working line while it runs.
  /// Every other chat leaves it nil and renders exactly as before.
  var ctoLive: CtoLiveModel? = nil
  /// Set on the CTO thread only, while its chat takes reactions (not
  /// archived, and its machine knows `chat.reactToMessage`): sends the
  /// person's emoji for one answer, by its reaction key. Nil elsewhere.
  var onReactToAssistantMessage: (@MainActor (_ targetKey: String, _ emoji: String?, _ part: WorkChatReactionPart?) async throws -> Void)? = nil
  /// The person's reactions shown before their machine's event arrives, by
  /// reaction key. Pruned once the transcript shows the same state.
  @State var assistantReactionOverrides: [String: WorkAssistantReactionOverride] = [:]
  /// Briefly highlighted entry id after tapping a scout's `↩ <preview>` link.
  @State var highlightedReplyEntryId: String? = nil
  /// Pending reply-to target while older history is loading.
  @State var pendingReplyJumpTargetKey: String? = nil
  /// Bounded number of older transcript pages fetched while seeking a reply-to target.
  @State var pendingReplyJumpPagesLoaded = 0
  /// Guards against overlapping older-page loads during a reply-to jump.
  @State var pendingReplyJumpLoading = false
  /// A refused reaction says why here.
  @State var reactionToast: ADEToastMessage?
  /// The CTO thread's "Waiting on you" card shows (it stands above the pill
  /// row, so the jump-to-latest button keeps a row of its own).
  @State var ctoNeedsShown = false
  /// The "Waiting on you" card is open (the digest line at the top opens it).
  @State var ctoNeedsOpen = false
  /// The digest line ("1 needs you · 2 working") shows at the top.
  @State var ctoDigestShown = false
  @State var ctoVisibleEntriesCache = CtoVisibleEntriesCache()
  /// Messages ADE Cloud holds for this chat while its computer is asleep:
  /// drawn after the transcript as the person's own messages, with the
  /// working line while the server moves them. Nil for any other chat.
  var cloudHeld: WorkCloudHeldThread? = nil
  /// The ADE Cloud lane computer this chat runs on, when the account's
  /// sponsored cards may show (`AccountCloudStore` `sponsored.ads`, not
  /// declined). Nil for a chat on the person's own machines, and wherever
  /// the host doesn't set it. Read through `sponsoredChatInstanceId`.
  var sponsoredInstanceId: String? = nil
  /// The account's ADE Free Models state, when this chat runs an ADE Free
  /// Model the person agreed to (on any machine). Nil otherwise, and wherever
  /// the host doesn't set it. Read through `sponsoredChatFreeModels`.
  var sponsoredFreeModels: CloudFreeModelsState? = nil
  /// Pricing v3: this chat holds the live cloud iPhone (`cloudHeldPhoneId`), so
  /// it shows ads on any machine. False wherever the host doesn't set it.
  var sponsoredHoldsPhone = false
  /// Where the place under the last reply sits on screen. `@State`, not
  /// observed: only the slot redraws when it moves.
  @State var sponsoredSlot = WorkSponsoredSlotModel()
  /// The card the sponsored slot last placed, as a key: the reply row an
  /// inline line ends is re-measured (a new row revision) when it changes.
  @State var sponsoredPlacedKey: String?
  /// What the slot under the reply draws, as a key: its row is re-measured when it changes.
  @State var sponsoredShownKey: String?
  /// What the inline line at the reply's end draws, as a key: that reply row is re-measured when it changes.
  @State var sponsoredInlineShownKey: String?
  /// The CTO greeting's starters: fills the composer with the text.

  @State private var threadCommentsSheetPresented = false
  /// Compact first for the next send: nil follows the offer's own default.
  /// Lives here, not in the composer, so its pill can ride the one pill row.
  @State private var compactFirstChoice: Bool? = nil
  /// A thread link ("3 proof filed") opens the proof drawer narrowed to the
  /// records it counted. Dismissing the drawer clears it, so every other way
  /// in opens on everything.
  @State var proofDrawerFocus: WorkProofDrawerFocus?
  @StateObject var handoffSendGate = WorkHandoffSendGate()
  @State var steerEditDrafts: [String: String] = [:]
  @State var modelPickerPresented = false
  /// The Copilot tiers the picker reported for the selection in progress.
  @State var pickedCopilotTiers: (String, String?)? = nil
  @State var toolActivitySheet: WorkToolActivitySheetSelection?
  @State var modelUpdateInFlight = false
  /// A newer version of the chat's model its machine runs (ADE-300), and
  /// that machine's models, read with it. Only suggested: an open chat keeps
  /// its model until the person switches.
  @State var modelUpgradeOffer: WorkModelUpgrade?
  @State var modelUpgradeAvailable: [String] = []
  /// An older version picked by hand in the picker: its pair is turned down
  /// once the chat's machine's list is read (`refreshModelUpgradeOffer`).
  @State var modelUpgradeHandPicked: String?
  /// Bumped each time a NEW blocking pending input arrives so the body can fire
  /// a single light haptic — keeps a question/plan gate from being missed.
  @State var blockingPendingHapticToken = 0
  /// Last blocking pending-input id we reacted to, so re-renders that keep the
  /// same gate open don't re-fire the haptic or re-scroll.
  @State var lastBlockingPendingInputId: String?
  /// Light haptic when a Claude session-quota card first appears.
  @State var quotaCardHapticToken = 0
  @State var lastLiveQuotaCardId: String?
  /// Id of the pending input the user minimized, if any.
  ///
  /// Derived, not synchronized: a minimize applies to the gate the user chose to
  /// defer, so it has to expire on its own the moment a different gate becomes
  /// primary. Storing the id and computing the Bool from it makes that
  /// impossible to get wrong; a Bool reset from an observer would be one more
  /// thing that can fall out of step and leave a fresh question hidden.
  @State var collapsedPendingInputId: String?
  /// The lane's tool chips (simulator, browser, App Control) for the badge row.
  /// Publishes only when the chips themselves change, so its 10 s poll does not
  /// re-render the chat on every tick.
  @StateObject private var laneTools = WorkLaneToolsModel()
  #if DEBUG
  /// Fixture seam: installs these chips instead of polling the sync socket.
  var previewLaneTools: WorkLaneToolsPreview? = nil
  #endif

  var sessionStatus: String {
    resolvedSessionStatus ?? session.normalizedStatus
  }

  private var transcriptModelId: String {
    chatSummaryContext.currentModelId
  }

  private var transcriptModelLabel: String {
    chatSummaryContext.modelLabel
  }

  /// The newest frame the engine applied. Nil only before the first fold of a
  /// chat with nothing on disk.
  /// Tracked everywhere except inside the transcript's row apply: cells are
  /// configured (and row content built) synchronously inside
  /// `updateUIViewController`, where SwiftUI records every observable read as
  /// a dependency of the representable itself. Tracking `frame` there made
  /// each new frame update the representable twice — once through `body`,
  /// once through that stray dependency — for a second `apply` with nothing
  /// to do. `body` already depends on `frame`, and new rows carry new
  /// revisions, so the rows lose nothing.
  var frame: ChatThreadFrame? {
    WorkChatTranscriptCollectionView.isApplyingRows ? thread.untrackedFrame : thread.frame
  }

  var timelineSnapshot: WorkChatTimelineSnapshot { frame?.snapshot ?? .empty }

  var timelinePresentation: WorkTimelinePresentation { frame?.presentation ?? .empty }

  var turnToolActivity: WorkTurnToolActivityIndex { frame?.turnToolActivity ?? .empty }

  /// Read-only: the engine's folded transcript, for the few surfaces that
  /// still scan it (queue recovery, context usage, the activity clock).
  var transcript: [WorkChatEnvelope] { frame?.transcript ?? [] }

  /// Single source of truth for "the assistant is generating right now",
  /// computed by the engine from the transcript, the host's turn hint, and the
  /// session row (all fed in as overlays). Drives the activity indicator, the
  /// composer stop button, and the streaming-markdown fast path.
  var isStreamingTurn: Bool { frame?.isStreamingTurn ?? false }

  private func handleSessionIdChange() {
    handoffSendGate.answer(.cancel)
    providerSignedOutBeforeSendKey = nil
    adeCloudClaudeRead = nil
  }

  /// The sign-in card to show, keyed so a dismissed one stays hidden until a
  /// new reason brings it back: the failed turn whose signed-out agent it is
  /// for, else the machine's word that the agent has no login yet.
  /// The CTO greeting's starters need a prompt box on screen to land in.
  var ctoStartersEnabled: Bool { canComposeMessages && shownProviderSignIn == nil }

  var shownProviderSignIn: (key: String, reason: WorkProviderSignInReason)? {
    guard providerSignInAllowed, !isStreamingTurn, !isPersonalChat else { return nil }
    let shown: (key: String, reason: WorkProviderSignInReason)
    if let id = workLatestSignInFailure(transcript, provider: chatSummaryContext.provider) {
      shown = (id, .failedTurn)
    } else if case .needsPass(let need)? = adeCloudClaudeReadNow, let key = adeCloudClaudeKey {
      // ADE Cloud has no Claude pass that works: hold the send before it fails.
      shown = ("\(key):pass:\(need)", .noLogin)
    } else if let key = providerSignedOutBeforeSendKey, key == providerSignInStatusKey {
      shown = ("\(key):no-login", .noLogin)
    } else {
      return nil
    }
    return shown.key == dismissedSignInFailureId ? nil : shown
  }

  /// What the before-send read depends on: the provider and the machine's
  /// connection, so a connection that comes up after the chat opened reads
  /// again. Nil where no card could show.
  var providerSignInStatusKey: String? {
    // Claude on ADE Cloud asks the account (`adeCloudClaudeKey`), not the computer.
    guard providerSignInAllowed, !isPersonalChat, !usesAdeCloudPassCard, let host = providerSignInHost,
          workProviderSignInKind(chatSummaryContext.provider) != .settings else { return nil }
    return "\(ObjectIdentifier(host)):\(chatSummaryContext.provider):\(host.providerAccountsConnected)"
  }

  /// Reads the agent's login on the chat's machine, once per chat and machine.
  /// Best effort: an older or unreachable machine shows no card before a send,
  /// and the card still comes after a send that fails.
  func refreshProviderSignedOutBeforeSend() async {
    // Switching to a resting DAEX Cloud chat (or any chat without a live host)
    // skips live AI status probes AND clears any previous machine's auth state
    // so a stale "no-login" never blocks Send on a sleeping cloud chat.
    guard !answersWakeCloudComputer,
          let key = providerSignInStatusKey,
          let host = providerSignInHost,
          host.providerAccountsConnected else {
      providerSignedOutBeforeSendKey = nil
      return
    }
    let provider = chatSummaryContext.provider
    let generation = WorkFreeModelsStatusStore.shared.generation(for: host)
    let status: Any?
    if let bundled = syncServiceReference.service?.cachedBundledAiStatus(for: host, sessionId: session.id) {
      status = bundled
    } else {
      status = try? await host.runProviderAccountsCommand("ai.getStatus", args: [:])
    }
    guard !Task.isCancelled else { return }
    // The same answer carries the machine's free models; keep it for the card.
    if let status { WorkFreeModelsStatusStore.shared.record(aiStatus: status, for: host, readAtGeneration: generation) }
    let signedOut = status.map { workProviderSignedOutBeforeSend($0, provider: provider) } ?? false
    providerSignedOutBeforeSendKey = signedOut ? key : nil
  }

  /// A Claude chat on an ADE Cloud computer, where the account's Claude pass
  /// decides whether a send can work. Nil for any other chat.
  var adeCloudClaudeKey: String? {
    guard providerSignInAllowed, !isPersonalChat, providerSignInIsAdeCloud,
          chatSummaryContext.provider.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "claude"
    else { return nil }
    // A chat on a named account that is not a pass (a login made on that
    // computer) runs on that login: the computer's own sign-in card applies.
    if let account = providerSignInInstanceId?.trimmingCharacters(in: .whitespacesAndNewlines), !account.isEmpty,
       workClaudePassKey(ofAccountId: account) == nil {
      return nil
    }
    // The chat's account is part of the key: a switch to another pass drops
    // the old answer and reads again.
    let account = providerSignInInstanceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return "ade-cloud-claude:\(session.id):\(account)"
  }

  /// The account's answer for this chat, never another chat's.
  var adeCloudClaudeReadNow: WorkAdeCloudClaudeRead? {
    guard let key = adeCloudClaudeKey, let read = adeCloudClaudeRead, read.key == key else { return nil }
    return read.read
  }

  /// The sign-in card here is the Claude pass card. Sign-ins switched off
  /// for ADE Cloud mean the person signs in on each cloud computer, so the
  /// computer's own card stays.
  var usesAdeCloudPassCard: Bool {
    adeCloudClaudeKey != nil && adeCloudClaudeReadNow != .signInsOff
  }

  /// What the account read depends on: the chat, which read hosts are up,
  /// and a recheck after the pass page closes.
  var adeCloudClaudeReadTaskKey: String? {
    guard let key = adeCloudClaudeKey else { return nil }
    let live = adeCloudSignInReadHosts.map { $0.providerAccountsConnected ? "1" : "0" }.joined()
    return "\(key):\(live):\(adeCloudClaudeRecheck)"
  }

  /// Reads the account's Claude passes on open, again whenever the account's
  /// sign-ins change (`provider_logins_changed`), and after a reconnect.
  /// No timer, no poll.
  func watchAdeCloudClaudeRead() async {
    guard adeCloudClaudeKey != nil else { return }
    guard let service = syncServiceReference.service else {
      await refreshAdeCloudClaudeRead()
      return
    }
    // The first value is the current one: it reads at once.
    for await _ in service.$providerLoginsRevision.removeDuplicates().values {
      guard !Task.isCancelled else { return }
      await refreshAdeCloudClaudeRead()
    }
  }

  /// One read of the account, on the first host that can answer. A failed or
  /// unknown read keeps the last definite answer: only a definite "no pass
  /// works" holds a send, and a blip never drops a card that is right.
  func refreshAdeCloudClaudeRead() async {
    guard let key = adeCloudClaudeKey else { return }
    for host in adeCloudSignInReadHosts
    where host.providerAccountsConnected && host.supportsProviderAccountsAction("providerLogins.status") {
      guard let status = try? await ProviderLoginsPhoneStatus.read(on: host) else { continue }
      guard !Task.isCancelled, key == adeCloudClaudeKey else { return }
      guard let read = workAdeCloudClaudeRead(status, accountId: providerSignInInstanceId) else { continue }
      adeCloudClaudeRead = WorkAdeCloudClaudeReadState(key: key, read: read, status: status)
      adeCloudClaudeReadHost = host
      return
    }
  }

  /// Settings › Providers › ADE Cloud › Claude, where the pass card points.
  @ViewBuilder
  var adeCloudClaudePassPage: some View {
    if let host = adeCloudClaudeReadHost {
      // The machine that answered the card's read: it can show the same passes.
      WorkAdeCloudClaudePassSheet(readHost: host, status: adeCloudClaudeRead?.status, changes: syncServiceReference.service)
    } else if let service = syncServiceReference.service {
      WorkAdeCloudClaudePassSheet(syncService: service)
    } else {
      #if DEBUG
      if let status = adeCloudClaudeRead?.status {
        // Fixture screens have no machine: the page shows the status the card read.
        WorkAdeCloudClaudePassSheet(fixture: status)
      }
      #endif
    }
  }

  /// A brand-new person's sign-in card also offers the chat machine's free
  /// default. Read for the card on screen, on the chat's own machine.
  /// The card, its machine and that machine's connection: a reconnect reads
  /// the offer again.
  var signInFreeModelOfferKey: String? {
    guard let signIn = shownProviderSignIn else { return nil }
    let machine = providerSignInHost.map { WorkFreeModelsStatusStore.key(for: $0) } ?? ""
    return "\(signIn.key)|\(machine)|\(providerSignInHost?.providerAccountsConnected == true)"
  }

  func refreshSignInFreeModelOffer() async {
    guard shownProviderSignIn != nil, let host = providerSignInHost, host.providerAccountsConnected,
          let status = await WorkFreeModelsStatusStore.shared.status(for: host), status.isNewPerson else {
      signInFreeModelId = nil
      return
    }
    let id = await workFreeDefaultModelId(on: host, status: status)
    guard !Task.isCancelled else { return }
    signInFreeModelId = id
  }

  /// "Use a free model": the chat moves to the free model, the card goes,
  /// and a turn that stopped on the sign-in sends again on it.
  func useFreeModelFromSignIn(_ modelId: String, signIn: (key: String, reason: WorkProviderSignInReason)) {
    guard !signInFreeModelSwitching else { return }
    signInFreeModelSwitching = true
    Task { @MainActor in
      defer { signInFreeModelSwitching = false }
      // A switch that failed shows its error and keeps the card: a resend
      // would run on the signed-out model again.
      guard await onSelectModel(modelId, nil) else { return }
      dismissedSignInFailureId = signIn.key
      providerSignedOutBeforeSendKey = nil
      if signIn.reason == .failedTurn { resendAfterSignIn() }
    }
  }

  /// The turn that stopped on the sign-in sends again by itself, with the
  /// files it carried (the machine still holds them).
  /// `onFinished` gets whether the host took the message; a failed send keeps
  /// the card that offered it, so the person can try again.
  func resendAfterSignIn(onFinished: ((Bool) -> Void)? = nil) {
    let last = transcript.reversed().lazy.compactMap { envelope -> (String, [AgentChatFileRef])? in
      guard case .userMessage(let text, let attachments, _, _, _, _) = envelope.event,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || attachments?.isEmpty == false
      else { return nil }
      return (text, attachments ?? [])
    }.first
    guard let last else {
      onFinished?(false)
      return
    }
    let (text, refs) = last
    let attachments = refs.map { ref in
      WorkChatInputAttachment(
        filename: workChatAttachmentDisplayName(ref),
        mimeType: ref.type == "image" ? "image/jpeg" : "application/octet-stream",
        kind: workChatAttachmentRefKind(ref),
        hostRef: ref,
        state: .ready
      )
    }
    Task { @MainActor in
      let delivered = await onSend(text, attachments, .queue)
      onFinished?(delivered)
    }
  }

  var shouldShowInterruptControl: Bool {
    isStreamingTurn && timelineSnapshot.transcriptHasInterruptibleActivity
  }

  /// Canonical pending inputs, reconciled by the engine against the host's own
  /// pending-input id (summary first, session row fallback). Without that join
  /// a blocking gate whose asker outlived its turn vanishes from the strip while
  /// the host still counts it. Desktop parity: `resolvedPendingInputsBySession`.
  var canonicalPendingInputs: [WorkPendingInputItem] {
    frame?.canonicalPendingInputs ?? []
  }

  /// Canonical open pending inputs minus the ones the user just answered
  /// (`ChatThreadOverlays.optimisticallyAnsweredInputIds`), so the strip
  /// advances to the next request without waiting for the host round-trip.
  var pendingInputs: [WorkPendingInputItem] {
    frame?.pendingInputs ?? []
  }

  /// Number of still-open requests in the consolidated strip; drives the
  /// "Request 1 of N" header and whether "Accept all" is offered.
  var pendingInputCount: Int {
    pendingInputs.count
  }

  /// Order-sensitive fingerprint of the CANONICAL (host-derived) pending queue,
  /// ignoring optimistic hides. Changes only when the host adds/removes/reorders
  /// a request, which is exactly when `reconcileOptimisticallyAnsweredInputs`
  /// should prune resolved optimistic entries.
  var canonicalPendingInputSignature: String {
    canonicalPendingInputs.map(\.itemId).joined(separator: "\u{1F}")
  }

  var pendingSteers: [WorkPendingSteerModel] {
    frame?.pendingSteers ?? []
  }

  /// The same per-provider table the composer's send-mode picker uses, read
  /// once here for the staged-message strip's detail sheet so the two surfaces
  /// can never disagree about what this provider can do with a staged message.
  var stagedSteerCapability: WorkActiveSendCapability {
    workChatActiveSendCapability(
      provider: chatSummaryContext.provider,
      liveRedirectOnly: liveRedirectOnlySends,
      runsInCloud: workChatCursorSessionRunsInCloud(
        provider: chatSummaryContext.provider,
        cursorRuntime: chatSummaryContext.cursorRuntime,
        cursorCloudAgentId: chatSummaryContext.cursorCloudAgentId
      ),
      hostSupportsOpenCodeSteer: syncServiceReference.service?.supportsOpenCodeInboxSteer ?? false,
      hostHasProviderProfiles: hostHasProviderProfiles
    )
  }

  var primaryPendingInput: WorkPendingInputItem? {
    pendingInputs.first
  }

  /// The strip is minimized only while the deferred gate is still the primary
  /// one. Blocking gates keep the composer locked either way; Codex steering
  /// does not. Only the card is swapped for a one-line pill.
  var pendingInputCollapsed: Bool {
    get {
      guard let collapsedPendingInputId, let primaryPendingInput else { return false }
      return collapsedPendingInputId == primaryPendingInput.id
    }
    nonmutating set {
      collapsedPendingInputId = newValue ? primaryPendingInput?.id : nil
    }
  }

  /// Total height available to the chat surface, keyboard already subtracted.
  ///
  /// The transcript and the composer inset split the surface between them, so
  /// their measured heights always sum back to it — and unlike either half on
  /// its own, the sum does NOT move when the pending-input card grows. That
  /// matters: sizing the card off `scrollViewportHeight` alone (what this used
  /// to do) was self-referential, because a taller card shrank the transcript,
  /// which shrank the budget, which... The floor is the 240 the transcript
  /// reports before its first real measurement.
  var chatSurfaceHeight: CGFloat {
    max(240, scrollViewportHeight - transcriptTopInset)
  }

  var pendingInputMaxHeight: CGFloat {
    workPendingInputMaxHeight(chatSurfaceHeight: chatSurfaceHeight)
  }

  /// Open approval / permission gates that "Accept all" can sweep. Question,
  /// plan-approval, and model-selection kinds are never auto-answered.
  var acceptAllSweepableInputs: [WorkPendingInputItem] {
    pendingInputs.filter { item in
      switch item {
      case .approval, .permission: return true
      case .question, .planApproval, .modelSelection: return false
      }
    }
  }

  /// "Accept all" is only offered when more than one request is queued and the
  /// current (primary) request is itself an approval/permission gate — matching
  /// desktop, where accepting-all flips session auto-approve for the current
  /// item then accepts the remaining approval/permission requests.
  var canAcceptAllPendingInputs: Bool {
    guard pendingInputCount > 1, let primary = primaryPendingInput else { return false }
    switch primary {
    case .approval, .permission:
      return acceptAllSweepableInputs.count > 1
    case .question, .planApproval, .modelSelection:
      return false
    }
  }

  var hasPendingInputGate: Bool {
    workChatComposerBlocksFreeformInput(
      pendingInputCount: pendingInputs.filter(\.blocksComposer).count,
      sessionStatus: sessionStatus
    )
  }

  var composerPlaceholderText: String {
    // A scout's thread names the scout, unless a prompt above is waiting.
    if let named = ctoLive?.composerPlaceholder, !hasPendingInputGate, pendingInputs.isEmpty { return named }
    return workChatComposerPlaceholder(pendingInputs: pendingInputs, sessionStatus: sessionStatus)
  }

  /// Stable id of the first blocking pending input awaiting a reply, or nil when
  /// none is open. Drives the arrival haptic + elevate-into-view so a blocking
  /// question/plan gate can't be silently missed. Only fires when the session is
  /// live (an offline read-only card isn't actionable, so no haptic).
  var blockingPendingInputId: String? {
    guard isLive else { return nil }
    return pendingInputs.first(where: { $0.blocksComposer })?.id
  }

  var liveClaudeQuotaCardId: String? {
    guard isLive else { return nil }
    // Suppressed card, suppressed haptic: the pill is not an arrival to buzz for.
    guard chatSummaryContext.usageLimitResume == nil else { return nil }
    for entry in timelineSnapshot.timeline {
      if case .adeCard(let card) = entry.payload,
         card.variant == "claude_session_quota",
         !card.isTerminal {
        return card.id
      }
    }
    return nil
  }

  @MainActor
  func handleLiveQuotaCardChange(_ id: String?) {
    guard id != lastLiveQuotaCardId else { return }
    lastLiveQuotaCardId = id
    guard id != nil else { return }
    quotaCardHapticToken &+= 1
  }

  /// React to a newly-arrived blocking pending input: fire one light haptic.
  /// All pending inputs now render in the consolidated strip pinned above the
  /// composer, so none require a transcript scroll. No-ops when the same gate is
  /// already open.
  @MainActor
  func handleBlockingPendingInputChange(_ id: String?) {
    guard id != lastBlockingPendingInputId else { return }
    lastBlockingPendingInputId = id
    guard id != nil else { return }
    blockingPendingHapticToken &+= 1
  }

  @MainActor
  private func runComposerSettingMutation(
    onFailure: @MainActor @escaping () -> Void = {},
    operation: @MainActor @escaping () async -> Bool
  ) {
    let generation = composerSettingMutationGeneration + 1
    composerSettingMutationGeneration = generation
    composerSettingMutationInFlight = true

    Task { @MainActor in
      let succeeded = await operation()
      guard generation == composerSettingMutationGeneration else { return }
      composerSettingMutationInFlight = false
      if !succeeded {
        onFailure()
      }
    }
  }

  var toolCards: [WorkToolCardModel] {
    timelineSnapshot.toolCards
  }

  var eventCards: [WorkEventCardModel] {
    timelineSnapshot.eventCards
  }

  var commandCards: [WorkCommandCardModel] {
    timelineSnapshot.commandCards
  }

  var fileChangeCards: [WorkFileChangeCardModel] {
    timelineSnapshot.fileChangeCards
  }

  var timeline: [WorkTimelineEntry] {
    timelineSnapshot.timeline
  }

  var visibleTimeline: [WorkTimelineEntry] {
    timelinePresentation.visibleEntries
  }

  var ctoTurnTrackedSpawns: CtoTurnTrackedSpawns {
    guard ctoLive != nil else { return .empty }
    return ctoDeriveTurnTrackedSpawns(entries: visibleTimeline, activity: turnToolActivity)
  }

  var visibleTimelineRenderEntries: [WorkTimelineRenderEntry] {
    let entries = timelinePresentation.renderEntries
    guard ctoLive != nil else { return entries }
    // The CTO thread shows its replies, not its work: drop the rows here, not
    // in the row view, so they leave no empty row (and its spacing) behind.
    return ctoVisibleEntriesCache.entries(key: frame.map { "\(session.id)#\($0.revision)" }) {
      ctoThreadEntries(entries, activity: turnToolActivity, spawns: ctoTurnTrackedSpawns)
    }
  }

  var latestScrollTargetId: String {
    // The bottom sentinel is the same view used for scroll metrics. Pinning to a
    // markdown block or streaming row can leave the sentinel below the viewport,
    // which looks like a blank tail and keeps the Latest pill stale.
    "chat-end"
  }

  var hiddenTimelineCount: Int {
    timelinePresentation.hiddenCount
  }

  /// Set once per chat while its first page came reduced on a weak link and
  /// older history waits on the host; drives the background prefetch.
  var weakLinkPrefetchKey: String? {
    guard syncServiceReference.service?.chatFirstPageIsReducedForWeakLink == true,
          frame?.hasOlderHistory == true,
          (frame?.presentation.timelineCount ?? 0) > 0
    else { return nil }
    return session.id
  }

  var canRequestOlderTranscriptHistory: Bool {
    (frame?.hasOlderHistory ?? false) && onLoadOlderTranscript != nil
  }

  /// One derivation for all three composer gates. See `WorkComposerInputGate`
  /// for why attaching is NOT the same question as typing.
  var composerInputGate: WorkComposerInputGate {
    workChatComposerInputGate(
      canComposeMessages: canComposeMessages,
      canSendMessages: canSendMessages,
      sending: sending,
      sendWillQueue: sendWillQueue,
      hasPendingInputGate: hasPendingInputGate
    )
  }

  var canCompose: Bool {
    // Typing stays available so users can draft while disconnected or while
    // a turn is running, except when a blocking pending-input card is open —
    // those replies must go through the structured card the runtime is awaiting.
    composerInputGate.canCompose
  }

  /// Attaching survives a blocking question; the staged files ride the next
  /// user turn rather than the structured answer.
  var canAttach: Bool {
    composerInputGate.canAttach
  }

  var canSend: Bool {
    // Existing chats accept messages while live, and can still accept them
    // during reconnects when desktop advertised chat.send as queueable. Pending
    // input is gated separately so the host receives a structured answer.
    sendBlockedReason == nil && composerInputGate.canSend
  }

  var composerFeedback: String? {
    if let inputLockMessage {
      return inputLockMessage
    }
    if let sendBlockedReason {
      return sendBlockedReason
    }
    if sending && !sendWillQueue {
      return "Sending message to machine..."
    }
    // A sleeping ADE Cloud computer isn't reconnecting: the banner above says
    // a send wakes it, and the account holds the message until then.
    if syncServiceReference.service?.chatSendsThroughCloudAccount(sessionId: session.id) == true {
      return nil
    }
    if sendWillQueueIsReconnect, pendingSteers.isEmpty {
      return "Machine is reconnecting. Send will queue until it is back."
    }
    if transportHealth == .connecting || workChatPreviewForcesReconnecting {
      return "Reconnecting… Your draft is safe."
    }
    if !canSendMessages {
      return "Waiting for the machine before sending."
    }
    let blockingPendingInputs = pendingInputs.filter(\.blocksComposer)
    if blockingPendingInputs.count <= 1 {
      return nil
    }
    return "Answer the waiting prompt above, or decline it before sending another message."
  }

  /// The Chat info pill: shown only while something is going on (a subagent
  /// or background work running, or proof filed), not for every chat that
  /// ever had a subagent. Never on the CTO thread: its spawn rows and digest
  /// line say what runs, and its proof stays in Chat Info (header button).
  var showsComposerChatInfoBadge: Bool {
    ctoLive == nil && inputLockMessage == nil && chatInfoPill != nil && onOpenChatInfo != nil
  }

  var showsComposerPrBadge: Bool {
    inputLockMessage == nil && prBadge != nil && onOpenPrDetails != nil
  }

  /// Lane tool chips: the lane's running simulator, browser tabs and App
  /// Control on the Mac. Lane chrome, so a personal chat (no lane) has none.
  var showsComposerLaneToolChips: Bool {
    inputLockMessage == nil && !isPersonalChat && !chatSummaryContext.isSideChat && !laneTools.chips.isEmpty
  }

  /// The thread-comments chip: only while the chat has at least one comment
  /// and the host can edit and delete them.
  var showsComposerThreadCommentsChip: Bool {
    inputLockMessage == nil
      && !threadComments.isEmpty
      && onUpdateThreadComment != nil
      && onDeleteThreadComment != nil
  }

  /// True when a send would carry comments, so an empty field may still send.
  var hasSendableThreadComments: Bool {
    showsComposerThreadCommentsChip && workThreadCommentsHaveSendable(threadComments)
  }

  /// Whether the floating pill row is on screen. The row is part of the
  /// bottom chrome, so the transcript's bottom inset covers it.
  var showsComposerBadgeChips: Bool {
    showsComposerChatInfoBadge || showsComposerPrBadge || showsComposerLaneToolChips
      || showsComposerThreadCommentsChip || showsComposerCompactFirstPill || showsComposerSideChatChip
  }

  /// The Side chat chip: only for a chat that has a side chat.
  var showsComposerSideChatChip: Bool {
    inputLockMessage == nil && onOpenSideChat != nil
  }

  /// Compact first, once the prompt cache has expired (desktop's chip).
  var showsComposerCompactFirstPill: Bool {
    guard inputLockMessage == nil, onSendWithCompaction != nil,
          let offer = composerCompactFirstOffer else { return false }
    return offer.isEligible(at: Date())
  }

  /// The floating pills (desktop's floating previews), one row directly above
  /// the composer, on every device: a pill per running lane tool, Chat info
  /// while something is going on, the chat's PR, and its thread comments.
  /// A pill opens exactly what the matching ⋯ item opens; on a wide display
  /// that is the tools pane beside the thread, and the pill of what the pane
  /// shows renders selected. The row scrolls sideways when it overflows and
  /// never narrows the prompt box.
  @ViewBuilder
  var composerBadgeChipRow: some View {
    DuoPaneReader(pane: duoPane, read: { $0.isOpen ? $0.tab : nil }, fallback: nil) { selected in
      let chips = HStack(spacing: 8) {
        // First: the chips that change what the next send carries.
        if showsComposerCompactFirstPill, let offer = composerCompactFirstOffer {
          WorkCompactFirstPill(offer: offer, choice: $compactFirstChoice, inRow: true)
        }
        if showsComposerSideChatChip, let onOpenSideChat {
          WorkSideChatChip(onOpen: onOpenSideChat)
        }
        if showsComposerThreadCommentsChip {
          WorkThreadCommentsChip(comments: threadComments) {
            ADEHaptics.light()
            threadCommentsSheetPresented = true
          }
        }
        if showsComposerLaneToolChips {
          ForEach(laneTools.chips) { chip in
            WorkLaneToolChipView(chip: chip, isSelected: toolChipSelection(chip, selected)) {
              ADEHaptics.light()
              if chip.remote != nil {
                laneTools.open(chip, macDesktopStream: true)
              } else if let duoPane {
                // Wide display: the tool opens beside the thread, seeded from
                // the state this chip is already showing; tapped again, away.
                if selected == chip.duoToolTab {
                  duoPane.close()
                } else {
                  duoPane.open(
                    chip: chip,
                    tools: laneTools,
                    macDesktopStream: syncServiceReference.service?.supportsMacDesktopStream(laneId: session.laneId) ?? false,
                    origin: .bottomLeading
                  )
                }
              } else {
                laneTools.open(chip, macDesktopStream: syncServiceReference.service?.supportsMacDesktopStream(laneId: session.laneId) ?? false)
              }
            }
          }
        }
        if showsComposerChatInfoBadge, let chatInfoPill, let onOpenChatInfo {
          WorkChatInfoActivePopup(model: chatInfoPill, isSelected: pillSelection(.chatInfo, selected)) {
            if selected == .chatInfo { duoPane?.close() } else { onOpenChatInfo() }
          }
        }
        if showsComposerPrBadge, let prBadge, let onOpenPrDetails {
          WorkChatPrActivePopup(badge: prBadge, isSelected: pillSelection(.pr, selected)) {
            if selected == .pr { duoPane?.close() } else { onOpenPrDetails() }
          }
        }
      }
      // The common case fits, and a plain HStack leaves the rest of the
      // row non-interactive — important now that the row floats over the
      // transcript, since a full-width horizontal ScrollView would swallow
      // vertical drags in that band. A row that overflows gets the scroller,
      // and then the band is genuinely its own.
      ViewThatFits(in: .horizontal) {
        chips
        ScrollView(.horizontal, showsIndicators: false) {
          chips.padding(.trailing, 40)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        // More pills past the edge fade out rather than being cut mid-pill.
        .mask {
          HStack(spacing: 0) {
            Color.black
            // Wide enough that the cut pill reads as fading, not clipped.
            LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
              .frame(width: 48)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .frame(height: workChatComposerChipRowHeight, alignment: .leading)
    }
  }

  /// Nil on the phone (a pill opens a sheet); on a wide display, whether the
  /// pane shows this pill's surface.
  private func pillSelection(_ tab: DuoToolTab, _ selected: DuoToolTab?) -> Bool? {
    duoPane == nil ? nil : selected == tab
  }

  /// A lane tool pill's selection. A device on another machine is never the
  /// pane's tab: it opens on the live stage from every layout.
  private func toolChipSelection(_ chip: WorkToolChip, _ selected: DuoToolTab?) -> Bool? {
    guard chip.remote == nil else { return duoPane == nil ? nil : false }
    return pillSelection(chip.duoToolTab, selected)
  }

  var maxUserBubbleWidth: CGFloat? {
    guard scrollViewportWidth > 32 else { return nil }
    return (scrollViewportWidth - 32) * 0.92
  }

  @ViewBuilder
  var sessionOverviewSection: some View {
    // When live, approval_request cards (tool approval gates) render at the
    // top — structured questions, permission gates, and plan approvals get
    // their inline treatment in the timeline instead.
    //
    // When offline, we no longer stack "Reconnect to respond" banners here.
    // The top bar already signals "Offline" and the
    // pending cards themselves stay visible in the timeline in a read-only
    // state, so duplicating the reconnect nag at the top added noise
    // without new information.
    // Tool/file-change approval gates now render as a pinned badge directly
    // above the composer (see `composerInset`), mirroring the plan-ready badge,
    // so the Accept / Decline actions are always in reach instead of scrolled
    // off the top of the transcript.

    if let parentId = chatSummaryContext.orchestrationParentSessionId?
      .trimmingCharacters(in: .whitespacesAndNewlines),
       !parentId.isEmpty,
       parentId != session.id,
       let onOpenParentSession {
      WorkSubagentLineageBreadcrumb(
        parentTitle: chatSummaryContext.parentTitle,
        onOpen: onOpenParentSession
      )
    }

    // Connection-caused failures are communicated via the top-right gear, but
    // cached/offline chat actions still need their own visible errors.
    if let errorMessageSnapshot, !hostUnreachable, !suppressDomainHydrationNotices {
      ADEInstructionErrorCard(
        title: "Couldn't load this chat",
        message: errorMessageSnapshot,
        retryTitle: "Retry",
        retry: { Task { await onRetryLoad() } }
      )
    }
  }

  var olderHistoryHeaderRowVisible: Bool {
    hiddenTimelineCount > 0 || canRequestOlderTranscriptHistory
  }

  /// The earlier-messages affordance that leads the transcript: a spinner
  /// while a page is in flight, a retry row when one failed, and an invisible
  /// 1pt placeholder otherwise so the row's identity — and therefore its cell
  /// and its measured height — survives the state changing under it.
  @ViewBuilder
  var olderHistoryHeaderRow: some View {
    Group {
      if olderHistoryLoadInFlight {
        HStack(spacing: 8) {
          ProgressView()
            .controlSize(.small)
          Text("Loading earlier messages…")
        }
        .frame(maxWidth: .infinity, minHeight: 28)
      } else if let olderHistoryLoadError {
        Button {
          requestEarlierTimelineEntries(
            automatically: olderHistoryAutomaticContinuationPending
          )
        } label: {
          Label("Couldn’t load earlier messages · Retry", systemImage: "arrow.clockwise")
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(ADEColor.accent)
        .accessibilityHint(olderHistoryLoadError)
      } else {
        Color.clear
          .frame(height: 1)
          .accessibilityHidden(true)
      }
    }
    .font(.footnote.weight(.semibold))
  }

  /// Whether the overview band above the transcript has anything to say. It is
  /// a row in the collection view, so "renders nothing" has to be decided
  /// before the row exists rather than by an `EmptyView` occupying a cell.
  var sessionOverviewHasContent: Bool {
    let parentId = chatSummaryContext.orchestrationParentSessionId?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let hasBreadcrumb = !parentId.isEmpty
      && parentId != session.id
      && onOpenParentSession != nil
    let hasError = errorMessageSnapshot != nil
      && !hostUnreachable
      && !suppressDomainHydrationNotices
    return hasBreadcrumb || hasError
  }

  /// The chips and the composer are reserved by the transcript's bottom
  /// content inset (see `transcriptBottomInset`), not by this row.
  var tailGutterHeight: CGFloat {
    workChatContentBottomGutterHeight
      + workChatBottomAnchorSpacerHeight
  }

  /// The transcript, as rows. Identity here is the collection view's identity:
  /// a row keeps its cell, and therefore its measured height and the reader's
  /// place, for as long as this id is in the list.
  var transcriptRows: [WorkChatTranscriptRow] {
    var rows: [WorkChatTranscriptRow] = []
    let sponsoredTurn = sponsoredSlotTurn
    let sponsoredInlineHost = sponsoredTurn.flatMap { self.sponsoredInlineHost(for: $0) }
    // A cache for the cells this apply configures, not state: nothing observes it.
    sponsoredSlot.inlineHost = sponsoredInlineHost
    if sessionOverviewHasContent {
      var hasher = Hasher()
      hasher.combine(errorMessageSnapshot)
      hasher.combine(chatSummaryContext.parentTitle)
      hasher.combine(hostUnreachable)
      hasher.combine(suppressDomainHydrationNotices)
      rows.append(
        WorkChatTranscriptRow(id: "chat-overview", kind: .overview, revision: hasher.finalize())
      )
    }
    if olderHistoryHeaderRowVisible {
      var hasher = Hasher()
      hasher.combine(olderHistoryLoadInFlight)
      hasher.combine(olderHistoryLoadError)
      rows.append(
        WorkChatTranscriptRow(id: "chat-older-history", kind: .olderHistory, revision: hasher.finalize())
      )
    }
    if timelinePresentation.timelineCount == 0 {
      // A held message drawn below is the chat's first message: no
      // "No chat messages yet" above it (loading and a failed load still show).
      let heldIsTheFirstMessage: Bool = {
        guard case .idle = transcriptLoadState else { return false }
        return !(cloudHeld?.messages.isEmpty ?? true)
      }()
      if !heldIsTheFirstMessage {
        var hasher = Hasher()
        hasher.combine(transcriptLoadState)
      hasher.combine(isLive)
        hasher.combine(ctoLive != nil && ctoStartersEnabled)
        rows.append(
          WorkChatTranscriptRow(id: "chat-empty-state", kind: .emptyState, revision: hasher.finalize())
        )
      }
    } else {
      let entries = visibleTimelineRenderEntries
      let rowRevisions = frame?.rowRevisions ?? [:]
      let inputs = transcriptRowInputs
      rows.reserveCapacity(entries.count + 4)
      for index in entries.indices {
        let entry = entries[index]
        let base = rowRevisions[entry.id] ?? workChatTranscriptRowRevision(entry)
        var revision = workChatTranscriptRowRevision(entry, base: base, inputs: inputs)
        if let highlighted = highlightedReplyEntryId,
           entry.id == highlighted || entry.sourceEntryId == highlighted {
          var hasher = Hasher()
          hasher.combine(revision)
          hasher.combine("reply-highlight")
          revision = hasher.finalize()
        }
        let carriesInlineAd = entry.id == sponsoredInlineHost?.rowId
        if carriesInlineAd {
          // The reply that ends the finished turn carries the inline sponsored line's place.
          var hasher = Hasher()
          hasher.combine(revision)
          hasher.combine("sponsored-inline")
          hasher.combine(sponsoredPlacedKey)
          hasher.combine(sponsoredInlineShownKey)
          revision = hasher.finalize()
        }
        rows.append(
          WorkChatTranscriptRow(
            id: entry.id,
            kind: .entry(index: index),
            revision: revision,
            // Its inline sponsored line draws and goes with the card's place.
            measuresLive: carriesInlineAd && sponsoredPlacedKey != nil
          )
        )
      }
    }
    for message in cloudHeld?.messages ?? [] {
      rows.append(
        WorkChatTranscriptRow(
          id: "cloud-held-\(message.messageId)",
          kind: .cloudHeld(messageId: message.messageId),
          revision: WorkCloudHeldThread.revision(message)
        )
      )
    }
    if let sponsored = sponsoredTurn {
      var hasher = Hasher()
      hasher.combine(sponsored.turnId)
      // Where the card can draw besides under the reply.
      hasher.combine(sponsoredDockAvailable)
      hasher.combine(sponsoredInlineHost?.rowId)
      hasher.combine(sponsoredShownKey)
      rows.append(
        // Its card draws and goes with the app's one card place, ahead of this revision.
        WorkChatTranscriptRow(id: "chat-sponsored", kind: .sponsored, revision: hasher.finalize(), measuresLive: true)
      )
    }
    if showsStreamingStatus {
      var hasher = Hasher()
      hasher.combine(isStreamingTurn)
      hasher.combine(turnToolActivity.active?.count ?? 0)
      // A step finishing changes the working line's step words without
      // changing the count.
      for member in turnToolActivity.active?.members ?? [] {
        switch member {
        case .tool(let card): hasher.combine(card.status)
        case .command(let card): hasher.combine(card.status)
        case .fileChange(let card): hasher.combine(card.status)
        }
      }
      hasher.combine(frame?.activityPresentation?.label)
      hasher.combine(frame?.activityPresentation?.detail)
      // The held working line's clock: cancelling the oldest held message
      // moves it to the next one with no turn running.
      hasher.combine(cloudHeld?.workingSince)
      rows.append(
        WorkChatTranscriptRow(
          id: "chat-streaming-status",
          kind: .streamingStatus,
          revision: hasher.finalize()
        )
      )
    }
    rows.append(
      WorkChatTranscriptRow(
        id: "chat-end",
        kind: .tail,
        revision: Int(tailGutterHeight.rounded())
      )
    )
    return rows
  }

  /// Everything a row draws that is not in its own revision: shared state the
  /// whole transcript reads. A change here reconfigures every row, so it is
  /// deliberately made of values that change rarely. Streaming state, an
  /// in-flight action and the viewport height are NOT here: they are per-row
  /// inputs (`transcriptRowInputs`), so only the rows that draw them change.
  ///
  /// Card expansion is per-row (`transcriptRowInputs.cardExpansion`), and the
  /// host/action state rows draw as enabled or disabled is the separate
  /// `transcriptInteractionRevision`, which never touches a height key.
  ///
  /// The chat's proof list is here because an answer's `ade-proof://` citation
  /// renders once its artifact arrives: a new artifact must reconfigure the
  /// rows that draw citations.
  var artifactsRenderSignature: Int {
    var hasher = Hasher()
    hasher.combine(artifacts.count)
    for artifact in artifacts {
      hasher.combine(artifact.id)
      hasher.combine(artifact.artifactKind)
      hasher.combine(artifact.title)
      hasher.combine(artifact.uri)
      hasher.combine(artifact.createdAt)
    }
    return hasher.finalize()
  }

  var transcriptContentRevision: Int {
    var hasher = Hasher()
    hasher.combine(artifactContentRenderSignature)
    // An answer's proof citation shows once its artifact is in the list, or
    // once the chat's host has named a cited proof the list does not hold.
    hasher.combine(artifactsRenderSignature)
    for id in citedProofArtifacts.keys.sorted() {
      hasher.combine(id)
      hasher.combine(citedProofArtifacts[id]?.uri)
    }
    hasher.combine(maxUserBubbleWidth ?? 0)
    hasher.combine(chatSummaryContext.provider)
    hasher.combine(chatSummaryContext.usageLimitResume != nil)
    return hasher.finalize()
  }

  /// Live interaction state rows draw as enabled/disabled or busy: a change
  /// reconfigures the visible cells without re-measuring any row.
  var transcriptInteractionRevision: Int {
    var hasher = Hasher()
    hasher.combine(isLive)
    hasher.combine(hostUnreachable)
    hasher.combine(actionInFlight)
    // Whether an answer's long press and pill can react.
    hasher.combine(onReactToAssistantMessage != nil)
    return hasher.finalize()
  }

  /// The live values individual rows read beyond their own content.
  var transcriptRowInputs: WorkChatTranscriptRowInputs {
    WorkChatTranscriptRowInputs(
      streamingAssistantMessageId: streamingAssistantMessageId,
      isStreamingTurn: isStreamingTurn,
      liveTurnEntryIds: isStreamingTurn ? timelineSnapshot.liveTurnEntryIds : [],
      latestReasoningCardId: frame?.latestReasoningCardId,
      latestTurnEndTurnId: timelineSnapshot.latestTurnEndTurnId,
      viewportHeightBucket: Int(transcriptVisibleHeight.rounded()),
      cardExpansion: cardExpansionSnapshot,
      assistantReactionOverrides: assistantReactionOverrides,
      highlightedReplyEntryId: highlightedReplyEntryId
    )
  }

  @ViewBuilder
  func transcriptRowView(_ row: WorkChatTranscriptRow) -> some View {
    switch row.kind {
    case .overview:
      sessionOverviewSection
    case .olderHistory:
      olderHistoryHeaderRow
    case .emptyState:
      transcriptEmptyStateSection
    case .entry(let index):
      let entries = visibleTimelineRenderEntries
      if index < entries.count {
        let entry = entries[index]
        if let host = sponsoredSlot.inlineHost, host.rowId == entry.id {
          // The finished turn's last reply: an inline sponsored line may end it.
          VStack(alignment: .leading, spacing: 0) {
            timelineRenderEntryView(
              for: entry,
              streamingAssistantMessageId: streamingAssistantMessageId,
              maxUserBubbleWidth: maxUserBubbleWidth
            )
            WorkSponsoredInlineOutlet(sessionId: session.id, turnId: host.turnId, slot: sponsoredSlot, freeModels: sponsoredChatFreeModels)
          }
        } else {
          timelineRenderEntryView(
            for: entry,
            streamingAssistantMessageId: streamingAssistantMessageId,
            maxUserBubbleWidth: maxUserBubbleWidth
          )
        }
      }
    case .cloudHeld(let messageId):
      if let cloudHeld, let message = cloudHeld.messages.first(where: { $0.messageId == messageId }) {
        CloudHeldMessageRow(message: message, maxUserBubbleWidth: maxUserBubbleWidth, thread: cloudHeld)
      }
    case .streamingStatus:
      streamingStatusSection
    case .sponsored:
      if sponsoredChatShowsCards, let turn = sponsoredSlotTurn {
        // An ADE Free Models chat asks on its own state and names no computer.
        let freeModels = sponsoredChatFreeModels
        WorkSponsoredReplySlot(
          instanceId: freeModels == nil ? sponsoredChatInstanceId : nil,
          sessionId: session.id,
          turn: turn,
          slot: sponsoredSlot,
          dockAvailable: sponsoredDockAvailable,
          inlineHostRowId: sponsoredSlot.inlineHost?.rowId,
          freeModels: freeModels
        )
      }
    case .tail:
      Color.clear
        .frame(height: tailGutterHeight)
        .accessibilityHidden(true)
    }
  }

  /// The ADE Cloud computer of a chat that may show a sponsored card: never
  /// a subagent's view or a personal chat.
  var sponsoredChatInstanceId: String? {
    // Until the chat's summary is read, its lineage is unknown: no card yet.
    guard let sponsoredInstanceId, !isPersonalChat, chatSummaryContext.isAvailable,
          chatSummaryContext.spawnKind != .subagent, chatSummaryContext.orchestrationParentSessionId == nil else { return nil }
    return sponsoredInstanceId
  }

  /// The ADE Free Models state of a chat that shows their cards: a chat of
  /// its own, also one under a parent it does not report to (the desktop's
  /// rule, `chatReportsToParent`). Never a chat that reports to its parent:
  /// the brain refuses its turns, so it sends no "seen" report and shows no
  /// card. Personal chats count: they are on any machine too.
  var sponsoredChatFreeModels: CloudFreeModelsState? {
    guard let sponsoredFreeModels, chatSummaryContext.isAvailable,
          !workChatReportsToParent(
            spawnKind: chatSummaryContext.spawnKind,
            parentSessionId: chatSummaryContext.orchestrationParentSessionId
          ) else { return nil }
    return sponsoredFreeModels
  }

  /// A chat that may show sponsored cards: an ADE Cloud Free chat, or one
  /// running an ADE Free Model.
  var sponsoredChatShowsCards: Bool { sponsoredChatFreeModels != nil || sponsoredChatInstanceId != nil || sponsoredChatHoldsPhone }

  /// A chat on any machine holding the cloud iPhone shows ads (Pricing v3): never a subagent's view.
  var sponsoredChatHoldsPhone: Bool {
    sponsoredHoldsPhone && chatSummaryContext.isAvailable && chatSummaryContext.spawnKind != .subagent
      && chatSummaryContext.orchestrationParentSessionId == nil && cloudPricing() != nil && cloudChatAdsMayShow()
  }

  /// The prompt box is on screen (no sign-in card stands in for it), so a
  /// sponsored card can dock above it.
  var sponsoredDockAvailable: Bool { shownProviderSignIn == nil }

  /// The transcript row whose reply ends the finished turn: the inline
  /// sponsored line goes at its end. Scans back from the last row only to
  /// that turn's last reply; nil when the turn's last text isn't a reply row.
  func sponsoredInlineHost(for turn: CloudSponsoredTurn) -> (rowId: String, turnId: String)? {
    func own(_ turnId: String?) -> Bool {
      let id = turnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return id.isEmpty || id == turn.turnId
    }
    for entry in visibleTimelineRenderEntries.reversed() {
      switch entry.payload {
      case .assistantMarkdownBlock(let model):
        return own(model.turnId) ? (entry.id, turn.turnId) : nil
      case .assistantMonospaced(let model):
        return own(model.turnId) ? (entry.id, turn.turnId) : nil
      case .userSegment:
        return nil
      case .entry(let timelineEntry):
        guard case .message(let message) = timelineEntry.payload else { continue }
        if message.role == "assistant" { return own(message.turnId) ? (entry.id, turn.turnId) : nil }
        if message.role == "user" { return nil }
      }
    }
    return nil
  }

  /// The finished turn the sponsored slot goes under, scanned only between
  /// turns and only in a chat that can show one: nil while a turn streams,
  /// while ADE Cloud holds a message, after a failed or stopped turn, and
  /// while the chat waits on the person (a question, approval or permission
  /// is open). A turn can end with its prompt still open: a Claude
  /// background turn (`claude-idle-…`) ended by a sleep and a wake keeps the
  /// card, and the composer says "Answer the prompt above".
  var sponsoredSlotTurn: CloudSponsoredTurn? {
    guard sponsoredChatShowsCards, !showsStreamingStatus, cloudHeld?.messages.isEmpty ?? true, pendingInputs.isEmpty,
          let turn = cloudSponsoredLastFinishedTurn(
            transcript,
            pausedRecovery: sponsoredFreeModels != nil,
            historyBefore: frame?.hasOlderHistory == true
          ), turn.isFresh() else { return nil }
    return turn
  }

  /// What an empty timeline is allowed to claim.
  ///
  /// "No chat messages yet" is an assertion about the host's state, so it may
  /// only be shown once the transcript has actually been answered. While the
  /// request is in flight — or after it failed or was dropped — the pane says
  /// so instead, because a confident empty state there is indistinguishable
  /// from data loss to the person holding the phone.
  @ViewBuilder
  var transcriptEmptyStateSection: some View {
    switch transcriptLoadState {
    case .loading:
      WorkChatTranscriptSkeleton()
        .frame(maxWidth: .infinity)
        .adeInspectable("Work.Chat.Transcript.Loading")
    case .failed(let message):
      ADEEmptyStateView(
        symbol: "exclamationmark.triangle",
        title: "Couldn’t load the transcript",
        message: workChatTranscriptFailureMessage(message)
      ) {
        if let onRetryTranscript {
          Button {
            onRetryTranscript()
          } label: {
            Label("Retry", systemImage: "arrow.clockwise")
              .font(.subheadline.weight(.semibold))
              .frame(minHeight: 44)
              .padding(.horizontal, 18)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .foregroundStyle(ADEColor.accent)
          .accessibilityLabel("Retry loading the transcript")
        }
      }
      .adeInspectable("Work.Chat.Transcript.LoadFailed")
    case .idle:
      // Offline, the empty thread means "not loaded", not "no history": the
      // reconnect copy below says so, not the greeting.
      if let ctoLive, isLive {
        // The CTO's empty thread: it says hi and offers a start.
        // A starter goes into the prompt box once, like a scene's reply: an
        // event, not held state, so a composer that remounts later (after a
        // sign-in card) keeps whatever the person typed since.
        CtoGreetingView(live: ctoLive, onPick: ctoStartersEnabled ? { [sessionId = session.id] text in
          WorkSceneReplyCenter.replies.send(WorkSceneReplyRequest(sessionId: sessionId, text: text))
        } : nil)
      } else {
      ADEEmptyStateView(
        symbol: "bubble.left.and.bubble.right",
        title: "No chat messages yet",
        message: isLive
          ? "Send a message to start streaming the transcript."
          : "Reconnect to load the latest chat history from the machine."
      )
      }
    }
  }

  /// The CTO thread's live facts, for its header pill and profile.
  var ctoLiveFacts: WorkCtoLiveFacts? {
    guard ctoLive != nil else { return nil }
    let active = isStreamingTurn
    return WorkCtoLiveFacts(
      active: active,
      streaming: active && streamingAssistantMessageId != nil,
      awaiting: !pendingInputs.isEmpty,
      step: active ? ctoLatestStepWords(turnToolActivity.active?.members ?? []) : nil
    )
  }

  /// The working line shows: a turn runs, or a held message is on its way.
  var showsStreamingStatus: Bool {
    isStreamingTurn || cloudHeld?.isWorking == true
  }

  /// No turn runs yet, but a message DAEX Cloud holds is on its way (the
  /// computer wakes for it): the composer offers Stop, as the desktop's
  /// starting state does.
  var cloudHeldStartingOnly: Bool {
    !isStreamingTurn && cloudHeld?.isWorking == true
  }

  /// Stop. While only held messages are on their way, it takes back the ones
  /// still queued; when one already reached the computer, it also stops the
  /// turn that message starts (none started yet is not an error).
  @MainActor
  func interruptOrTakeBackCloudHeld(_ mode: AgentChatStopMode) async {
    guard cloudHeldStartingOnly, let held = cloudHeld else {
      await onInterrupt(mode)
      return
    }
    let priorError = errorMessage
    let takeBack = await held.takeBackQueued()
    if !takeBack.nothingReachedComputer {
      await onInterrupt(mode)
      if let nextError = errorMessage, nextError != priorError,
         nextError.range(of: #"no active turn|nothing to (stop|interrupt)|not running"#, options: [.regularExpression, .caseInsensitive]) != nil {
        $errorMessage.wrappedValue = priorError
      }
    }
    if let failure = takeBack.failure, errorMessage == priorError {
      $errorMessage.wrappedValue = "\(Brand.name) couldn't take the message back. \(failure)"
    }
  }

  /// One stand-in user message at the held send's time, so the working
  /// line's clock starts at the send, not at the transcript's last row.
  var cloudHeldWorkingAnchor: [WorkChatEnvelope] {
    cloudHeld?.workingAnchor(sessionId: session.id) ?? []
  }

  @ViewBuilder
  var streamingStatusSection: some View {
    if isStreamingTurn, let ctoLive {
      CtoWorkingLine(
        look: ctoLive.look,
        members: turnToolActivity.active?.members ?? [],
        streamingText: streamingAssistantMessageId != nil,
        startedAt: ctoLive.turnStartedAt,
        onOpenSteps: turnToolActivity.active.map { _ in
          { toolActivitySheet = .active }
        }
      )
      .id("chat-streaming-status")
      .frame(maxWidth: .infinity, alignment: .leading)
    } else if !isStreamingTurn, cloudHeld?.isWorking == true {
      // A message ADE Cloud holds is on its way: the same working line a
      // send to an awake computer shows, timed from the send.
      WorkActivityIndicator(
        transcript: cloudHeldWorkingAnchor,
        precomputedPresentation: WorkActivityIndicator.Presentation(label: "Working", detail: nil, tint: ADEColor.accent),
        isStreaming: true
      )
      .id("chat-streaming-status")
      .frame(maxWidth: .infinity, alignment: .leading)
    } else if isStreamingTurn {
      WorkActivityIndicator(
        transcript: transcript,
        precomputedPresentation: frame?.activityPresentation,
        isStreaming: true,
        toolCount: turnToolActivity.active?.count ?? 0,
        onOpenActivity: turnToolActivity.active.map { _ in
          { toolActivitySheet = .active }
        }
      )
      .id("chat-streaming-status")
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  /// The composer's context meter (desktop `ContextUsageDial`). Recomputed
  /// only when the engine's `usageRevision` moves (a `tokens`, `done` or
  /// compaction row), never per streamed delta.
  var composerContextMeter: WorkComposerContextMeterModel? {
    guard let usage = contextUsageViewModelCache.value(
      sessionId: session.id,
      transcript: transcript,
      transcriptRenderSignature: frame?.usageRevision ?? 0,
      provider: chatSummaryContext.provider,
      fallbackContextWindow: chatSummaryContext.contextWindowFallback
    ) else { return nil }
    let compact = workResolveContextCompactControl(
      provider: chatSummaryContext.provider,
      usageState: usage.state,
      canSend: canSendMessages,
      pendingInput: hasPendingInputGate,
      turnBusy: sending || sendingSnapshot || actionInFlight || isStreamingTurn || sessionStatus == "active",
      compactAvailableOnChat: chatSummaryContext.manualCompactAvailable
    )
    return WorkComposerContextMeterModel(
      usage: usage,
      modelLabel: chatSummaryContext.modelLabel,
      compact: compact,
      sessionId: session.id
    )
  }

  var composerCompactFirstOffer: WorkCompactFirstOffer? {
    // The CTO never offers: its brain moves it to a fresh thread on its own.
    guard ctoLive == nil,
          chatSummaryContext.compactFirstSupported, chatSummaryContext.compactionIdleMode != "never",
          // OpenCode only offers `/compact` when its server lists the command, Cursor only on local chats.
          !workManualCompactDependsOnChat(chatSummaryContext.provider) || chatSummaryContext.manualCompactAvailable,
          !hasPendingInputGate, !isStreamingTurn, sessionStatus != "active",
          // A queued message is about to send on its own; the offer would only flash.
          pendingSteers.isEmpty,
          let usage = composerContextMeter?.usage, usage.state == .measured,
          let context = usage.usedTokens, context >= chatSummaryContext.compactFirstMinTokens,
          let lastDoneIndex = transcript.lastIndex(where: { if case .done = $0.event { return true }; return false }),
          let ended = workParsedDate(transcript[lastDoneIndex].timestamp) else { return nil }
    let post = transcript.reversed().compactMap { entry -> Int? in
      guard case .contextCompact(let summary, false, let tokens, _, _) = entry.event,
            !workCompactSummaryHeader(summary).contains("state:failed") else { return nil }
      return tokens
    }.first
    // A `since` older than the last turn's start is from an earlier turn (the
    // summary has not caught up); that turn restarted the cache, so its end is nearer.
    // The start of the turn that `lastDoneIndex` ended, as desktop's `lastFinishedTurnMs`.
    let started = transcript[..<lastDoneIndex].last(where: { if case .status("started", _, _) = $0.event { return true }; return false })
      .flatMap { workParsedDate($0.timestamp) }
    var since = chatSummaryContext.promptCacheSince ?? ended
    if let started, since < started { since = ended }
    return WorkCompactFirstOffer(endedAt: since, contextTokens: context, estimatedPostTokens: post ?? max(5_000, Int(Double(context) * 0.02)), mode: chatSummaryContext.compactionIdleMode, idleSeconds: chatSummaryContext.compactFirstIdleSeconds)
  }

  /// The chat's goal for the composer chip: the transcript's live Claude goal
  /// wins over the summary's, and a Codex chat reads its `thread/goal`.
  var composerGoal: WorkChatGoalModel? {
    let claude: AgentChatClaudeGoal? = frame.map(\.claudeGoal) ?? chatSummaryContext.claudeGoal
    let shared: ChatGoal? = frame.map(\.chatGoal) ?? chatSummaryContext.chatGoal
    return workChatGoalModel(
      provider: chatSummaryContext.provider,
      claudeGoal: claude,
      codexGoal: chatSummaryContext.codexGoal,
      chatGoal: shared
    )
  }

  /// The goal chip's controls per engine: Claude's `/goal` message, Codex's
  /// `thread/goal` actions, or the shared `chat.*Goal` actions gated by the
  /// provider's goal row.
  func goalEditAction(_ goal: WorkChatGoalModel) -> ((String) -> Void)? {
    switch goal.provider {
    case .claude: return { condition in sendClaudeGoalCommand(condition) }
    case .codex: return onSetCodexGoal
    case .chat: return goal.controls?.edit == true ? onEditChatGoal : nil
    }
  }

  func goalClearAction(_ goal: WorkChatGoalModel) -> (() -> Void)? {
    switch goal.provider {
    case .claude: return { sendClaudeGoalCommand("clear") }
    case .codex: return onClearCodexGoal
    case .chat: return goal.controls?.clear == true ? onClearChatGoal : nil
    }
  }

  func goalPauseAction(_ goal: WorkChatGoalModel) -> ((Bool) -> Void)? {
    switch goal.provider {
    case .claude: return nil
    case .codex: return onSetCodexGoalPaused
    case .chat: return goal.controls?.pauseResume == true ? onSetChatGoalPaused : nil
    }
  }

  /// Marking the goal reached or blocked by hand: Codex's `markOutcome` only.
  func goalOutcomeAction(_ goal: WorkChatGoalModel) -> ((String) -> Void)? {
    goal.provider == .codex ? onMarkCodexGoalOutcome : nil
  }

  /// Claude's goal lives in its own `/goal` command, sent like a typed one
  /// between turns (desktop `sendClaudeGoalCommand`).
  func sendClaudeGoalCommand(_ argument: String) {
    Task { @MainActor in
      if await !onSend("/goal \(argument)", [], .queue), $errorMessage.wrappedValue == nil {
        $errorMessage.wrappedValue = "Couldn't send the goal change to the chat."
      }
    }
  }

  /// After a move the work lives on the other machine, so a send here asks
  /// where it goes: "Continue on <machine>" copies the message and opens that
  /// chat; "Work here instead" records `resumedHere` (acknowledge) and sends
  /// here, after which sends go straight through.
  var crossMachineSendGate: (@MainActor (String) async -> Bool)? {
    let record = chatSummaryContext.crossMachineHandoff
    guard let actions = crossMachineHandoffActions,
          let record,
          workCrossMachineHandoffNeedsSendConfirmation(record)
    else { return nil }
    let gate = handoffSendGate
    let branch = lanes.first { $0.id == session.laneId }?.branchRef
      .replacingOccurrences(of: "refs/heads/", with: "")
    let machine = record.sendsElsewhere?.targetMachineName ?? record.machineLabel
    return { text in
      switch await gate.ask(machine: machine, branch: branch) {
      case .workHere:
        // Sending here proceeds only once "working here" is recorded.
        return await actions.acknowledge()
      case .continueThere:
        // This phone can't send to a chat on another machine from here, so
        // the words travel by clipboard into the chat that opens; the draft
        // stays put too.
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { UIPasteboard.general.string = trimmed }
        actions.open()
        return false
      case .cancel:
        return false
      }
    }
  }

  /// Single desktop-shaped composer card: text field on top, chip strip and
  /// send button on the bottom, everything wrapped in one rounded container
  /// with clear contrast against the chat background.
  var composerInset: some View {
    let queueRecovery = workAvailableQueueRecovery(from: transcript)
    let pillRow = composerPillRowContent(hasBannersAbove: composerHasBanners(queueRecovery: queueRecovery))
    return VStack(spacing: 10) {
      // The redundant ENDED/RUNNING status pill row has been retired. Chat
      // lifecycle controls live outside the composer; this space is reserved
      // for pending input and send feedback.
      if let goal = composerGoal {
        WorkChatGoalChip(
          goal: goal,
          turnActive: sessionStatus == "active" || isStreamingTurn,
          onEdit: goalEditAction(goal),
          onClear: goalClearAction(goal),
          onSetPaused: goalPauseAction(goal),
          onMarkOutcome: goalOutcomeAction(goal)
        )
        .workChatGlass(in: Capsule(style: .continuous))
        .frame(maxWidth: .infinity, alignment: .leading)
      }

      if !pendingSteers.isEmpty {
        WorkQueuedSteerStrip(
          steers: pendingSteers,
          drafts: $steerEditDrafts,
          busy: actionInFlight,
          isLive: isLive,
          capability: stagedSteerCapability,
          turnActive: sessionStatus == "active",
          onCancel: { steerId in
            await runSessionAction {
              await onCancelSteer(steerId)
              steerEditDrafts.removeValue(forKey: steerId)
            }
          },
          onSaveEdit: { steerId, text in
            await runSessionAction {
              await onEditSteer(steerId, text)
              steerEditDrafts.removeValue(forKey: steerId)
            }
          },
          onDispatchInline: onDispatchSteerInline.map { dispatch in
            { steerId in
              await runSessionAction {
                await dispatch(steerId)
                steerEditDrafts.removeValue(forKey: steerId)
                transcriptScroller.scrollToLatest(animated: true, reason: "steer-dispatched")
                unreadBelowCount = 0
              }
            }
          },
          onDispatchInterrupt: onDispatchSteerInterrupt.map { dispatch in
            { steerId in
              await runSessionAction {
                await dispatch(steerId)
                steerEditDrafts.removeValue(forKey: steerId)
                transcriptScroller.scrollToLatest(animated: true, reason: "steer-dispatched")
                unreadBelowCount = 0
              }
            }
          },
          onMove: onMoveSteer.map { move in
            { steerId, toIndex in
              await runSessionAction { await move(steerId, toIndex) }
            }
          }
        )
      }

      // With pills to show, a notice sits above their row; without, it is the
      // row's leading end. Either way the jump-to-latest button keeps its
      // place directly above the prompt box.
      if pillRow.noticeAbove, let composerFeedback {
        composerFeedbackNotice(composerFeedback)
      }

      consolidatedPendingStripSection

      if let recovery = queueRecovery,
         let onRestoreCancelledQueue {
        WorkQueueRecoveryBanner(
          recovery: recovery,
          restoring: actionInFlight,
          enabled: !hostUnreachable && !actionInFlight,
          onRestore: {
            await runSessionAction {
              await onRestoreCancelledQueue(recovery.recoveryId)
            }
          }
        )
        .workChatGlass(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }

      if let usageLimitResume = chatSummaryContext.usageLimitResume {
        WorkUsageLimitResumePill(
          model: usageLimitResume,
          enabled: !hostUnreachable && !actionInFlight,
          onResumeNow: onResumeUsageLimitNow.map { resume in
            { await runSessionAction { await resume() } }
          },
          onContinueOnAccount: onContinueUsageLimitOnAlternate.map { continueOnAccount in
            { await runSessionAction { await continueOnAccount() } }
          },
          onFork: onForkChatInLane.map { fork in
            { await runSessionAction { await fork() } }
          },
          onSetAutoContinue: onSetUsageLimitAutoContinue.map { set in
            { enabled in await runSessionAction { await set(enabled) } }
          }
        )
        .workChatGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

      if let record = chatSummaryContext.crossMachineHandoff,
         let model = workCrossMachineHandoffCardModel(record) {
        WorkCrossMachineHandoffCard(
          record: record,
          model: model,
          enabled: !hostUnreachable,
          actions: crossMachineHandoffActions
        )
        .workChatGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

      if let approval = chatSummaryContext.crossMachineBatchApproval, !approval.batchId.isEmpty {
        WorkCrossMachineBatchMoveApprovalBanner(
          approval: approval,
          enabled: !hostUnreachable,
          actions: crossMachineBatchMoveApprovalActions
        )
        .workChatGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

      if chatSummaryContext.spawnKind == .subagent,
         let parentId = chatSummaryContext.orchestrationParentSessionId,
         !parentId.isEmpty,
         chatSummaryContext.subagentTakeoverPromptShownAt == nil,
         onTakeOverSubagent != nil || onKeepReportingSubagent != nil {
        WorkSubagentTakeoverBanner(
          parentTitle: chatSummaryContext.parentTitle,
          takeOverEnabled: onTakeOverSubagent != nil && !actionInFlight && !hostUnreachable,
          keepReportingEnabled: onKeepReportingSubagent != nil && !actionInFlight && !hostUnreachable,
          onTakeOver: {
            guard let onTakeOverSubagent else { return }
            await runSessionAction { await onTakeOverSubagent() }
          },
          onKeepReporting: {
            guard let onKeepReportingSubagent else { return }
            await runSessionAction { await onKeepReportingSubagent() }
          }
        )
        .workChatGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

      if ctoLive != nil {
        // The CTO's children that need the person ("Waiting on you").
        CtoWaitingOnYouSlot(open: ctoNeedsOpen)
      }

      if pillRow.shown {
        composerPillRow(noticeInline: pillRow.noticeInline)
          .transition(.opacity)
      }

      if let signIn = shownProviderSignIn, usesAdeCloudPassCard {
        // Claude on an ADE Cloud computer: what fixes it is the account's
        // Claude pass, so the card points there instead of a sign-in on the
        // computer.
        let read = adeCloudClaudeReadNow
        WorkAdeCloudClaudePassCard(
          need: { if case .needsPass(let need)? = read { return need } else { return nil } }(),
          reason: signIn.reason,
          // Only a pass the account still has: a removed one runs on the "New chats" pass.
          ownPass: workClaudePassKey(ofAccountId: providerSignInInstanceId).map { key in
            adeCloudClaudeRead?.status.claudePasses?.contains { $0.key == key } == true
          } ?? false,
          passWorks: read == .passWorks,
          onOpenPass: { adeCloudClaudePassPageShown = true },
          onSendAgain: {
            // The card stays until the host takes the message: a failed
            // send can go again from here. One send at a time.
            guard !adeCloudClaudeResending else { return }
            adeCloudClaudeResending = true
            resendAfterSignIn { delivered in
              adeCloudClaudeResending = false
              if delivered { dismissedSignInFailureId = signIn.key }
            }
          },
          onDismiss: { dismissedSignInFailureId = signIn.key }
        )
        .id(signIn.key)
      } else if let signIn = shownProviderSignIn {
        // The chat's agent is signed out on its machine: the sign-in card
        // takes the composer's place until the machine reads the login back.
        WorkProviderSignInCard(
          provider: chatSummaryContext.provider,
          machineName: providerSignInMachineName,
          host: providerSignInHost,
          instanceId: providerSignInInstanceId,
          reason: signIn.reason,
          onSignedIn: {
            dismissedSignInFailureId = signIn.key
            providerSignedOutBeforeSendKey = nil
            // Nothing was sent before a no-login card, so nothing sends again.
            if signIn.reason == .failedTurn { resendAfterSignIn() }
          },
          onDismiss: { dismissedSignInFailureId = signIn.key },
          onUseFreeModel: signInFreeModelId.map { modelId in
            { useFreeModelFromSignIn(modelId, signIn: signIn) }
          }
        )
        .id(signIn.key)
      } else {
        VStack(spacing: 0) {
          // An ADE Cloud chat's sponsored card docked above the prompt box
          // (the `above_prompt` format); takes no room otherwise.
          WorkSponsoredDockSlot(
            instanceId: sponsoredChatFreeModels == nil ? sponsoredChatInstanceId : nil,
            sessionId: session.id,
            turnActive: showsStreamingStatus,
            waitingOnPerson: !pendingInputs.isEmpty,
            turn: sponsoredSlotTurn,
            slot: sponsoredSlot,
            freeModels: sponsoredChatFreeModels
          )
          // An ADE Free Models chat whose account is locked or throttled: one calm line.
          if let freeModels = sponsoredChatFreeModels {
            WorkFreeModelsChatNotice(state: freeModels)
          }
          if let upgrade = shownModelUpgradeOffer {
            // A tab on the prompt box, inset from its sides.
            WorkModelUpgradeStrip(
              upgrade: upgrade,
              isBusy: modelUpdateInFlight,
              onSwitch: switchToNewerModelVersion,
              onDismiss: dismissModelUpgradeOffer
            )
            .padding(.horizontal, 18)
            .transition(.opacity)
          }
          WorkChatComposerCard(
            chatSummary: chatSummaryContext,
            contextMeter: composerContextMeter,
            compactFirstOffer: composerCompactFirstOffer,
            compactFirstChoice: $compactFirstChoice,
            onCompactContext: { [onSend, $errorMessage] in
              Task { @MainActor in
                // Most send failures set their own message; the rest (a send
                // already in flight) would otherwise fail silently.
                if await !onSend("/compact", [], .queue), $errorMessage.wrappedValue == nil {
                  $errorMessage.wrappedValue = "Couldn’t start compacting. Try again."
                }
              }
            },
            sessionId: session.id,
            isPersonalChat: isPersonalChat,
            laneId: session.laneId,
            dictationTargetId: "work-chat:\(session.id)",
            awaitingInputGate: hasPendingInputGate,
            composerPlaceholder: composerPlaceholderText,
            canCompose: canCompose,
            canAttach: canAttach,
            canSend: canSend && !composerSettingMutationInFlight,
            attachmentsAvailable: attachmentsAvailable,
            // A chat on a sleeping ADE Cloud computer takes files too: they go
            // to the account with the held message.
            canUploadAttachments: (isLive && attachmentsAvailable)
              || syncServiceReference.service?.chatSendsThroughCloudAccount(sessionId: session.id) == true,
            sending: sending && !sendWillQueue,
            settingsMutationInFlight: composerSettingMutationInFlight,
            codexFastModeOverride: pendingCodexFastMode,
            composerDraftRestore: composerDraftRestore,
            draftPersistenceKey: WorkComposerDraftStore.chatKey(sessionId: session.id),
            compact: compactComposer,
            liveRedirectOnlySends: liveRedirectOnlySends,
            // Show Stop while a live turn has current transcript activity. The
            // broader live hint can lag after `done`; this stricter gate keeps the
            // composer from showing Stop after the completed-turn separator appears.
            showInterrupt: shouldShowInterruptControl || cloudHeldStartingOnly,
            activeSendModesAvailable: activeSendModesAvailable,
            queueAwareStopAvailable: queueAwareStopAvailable,
            interruptInFlight: actionInFlight,
            onInterrupt: { mode in
              await runSessionAction {
                await interruptOrTakeBackCloudHeld(mode)
              }
            },
            onOpenModelPicker: !chatSummaryContext.isAvailable
              || chatSummaryContext.isSideChat
              || (isPersonalChat && (
                !personalModelCatalogAvailable || !personalSessionUpdatesAvailable
              ))
              ? nil
              : { modelPickerPresented = true },
            onSelectRuntimeMode: !chatSummaryContext.isAvailable
              || chatSummaryContext.isSideChat
              || (isPersonalChat && !personalSessionUpdatesAvailable)
              ? nil
              : { mode in
              runComposerSettingMutation {
                await onSelectRuntimeMode(mode)
              }
            },
            onSend: onSend,
            onSendWithCompaction: onSendWithCompaction,
            onSent: {
              transcriptScroller.scrollToLatest(animated: true, reason: "composer-sent")
            },
            hasSendableThreadComments: hasSendableThreadComments,
            sendGate: crossMachineSendGate,
            hostHasProviderProfiles: hostHasProviderProfiles
          )
        }
        .overlay(alignment: .topTrailing) {
          // No row to sit in: the button floats where the row would be, over
          // the thread, without reserving the band.
          if !pillRow.shown, jumpToLatestVisible {
            // An explicit offset rather than an alignment guide: the guide was
            // dropped through the conditional overlay content and left the
            // button sitting on top of the composer's send button.
            jumpToLatestButton
              .offset(y: -(WorkJumpToLatestPill.diameter + 10))
          }
        }
      }
    }
    .padding(.horizontal, compactComposer ? 12 : 16)
    // CTO thread only (no-op elsewhere): keeps "Waiting on you" fresh.
    .ctoNeedsFeed(
      sessionId: session.id,
      turnActive: isStreamingTurn,
      eventToken: transcript.count,
      open: ctoNeedsOpen,
      shown: $ctoNeedsShown
    )
    // Whether the sign-in card stands in for the composer before a send.
    .task(id: providerSignInStatusKey) {
      await refreshProviderSignedOutBeforeSend()
    }
    .task(id: signInFreeModelOfferKey) {
      await refreshSignInFreeModelOffer()
    }
    // Claude on ADE Cloud: whether the account's Claude pass works.
    .task(id: adeCloudClaudeReadTaskKey) {
      await watchAdeCloudClaudeRead()
    }
    .sheet(isPresented: $adeCloudClaudePassPageShown, onDismiss: { adeCloudClaudeRecheck += 1 }) {
      adeCloudClaudePassPage
    }
    // A prompt left open when the chat goes away would strand its send
    // forever; answer it for the person.
    .onDisappear { handoffSendGate.answer(.cancel) }
    .onChange(of: session.id) { _, _ in handleSessionIdChange() }
    .confirmationDialog(
      "This chat continues on \(handoffSendGate.prompt?.machine ?? "another machine")",
      isPresented: Binding(
        get: { handoffSendGate.prompt != nil },
        set: { if !$0 { handoffSendGate.answer(.cancel) } }
      ),
      titleVisibility: .visible
    ) {
      Button("Continue on \(handoffSendGate.prompt?.machine ?? "the other machine")") {
        handoffSendGate.answer(.continueThere)
      }
      Button("Work here instead") { handoffSendGate.answer(.workHere) }
      Button("Cancel", role: .cancel) { handoffSendGate.answer(.cancel) }
    } message: {
      Text(
        "Continue there takes your message to that chat (it's copied, paste it there). "
          + (handoffSendGate.prompt?.branch.map { "Working here instead means both machines may change \($0)." }
            ?? "Working here instead means both machines may change the same branch.")
      )
    }
  }

  /// The transcript.
  ///
  /// A `UICollectionView` behind `WorkChatTranscriptCollectionView`, not a
  /// `ScrollView` + `LazyVStack`: UIKit compensates its own content offset
  /// when a cell self-sizes away from its estimate, so a row re-measuring
  /// above the viewport does not move the row the reader is looking at.
  /// The chat's proof, for `ade-proof://` citations in its answers.
  private var proofCitationContext: WorkProofCitationContext {
    WorkProofCitationContext(
      artifactsById: Dictionary(artifacts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }),
      lookup: { [syncServiceReference, citedProofArtifacts] id in
        citedProofArtifacts[id] ?? syncServiceReference.service?.fetchComputerUseArtifact(id: id)
      },
      content: artifactContent,
      load: onLoadArtifact,
      resolveMissing: onResolveMissingProof,
      savedProof: { [syncServiceReference, sessionId = session.id] id, fresh in
        await syncServiceReference.service?.savedCloudChatProof(sessionId: sessionId, artifactId: id, fresh: fresh)
      },
      wakeComputer: { [syncServiceReference, sessionId = session.id] in
        // The person's own "Wake to play": Pricing v3 counts it as use (at most 1.5 s).
        if let service = syncServiceReference.service {
          await cloudNotePersonStart(fleetKey: service.chatThreadKey(for: sessionId)?.machineKey, sync: service)
        }
        await syncServiceReference.service?.wakeSavedCloudChatComputer(sessionId: sessionId)
      },
      // Live and reachable: a link that drops turns this false, and the citations ask the account again.
      linkLive: isLive
    )
  }

  @ViewBuilder
  private var transcriptView: some View {
    WorkChatTranscriptCollectionView(
      rows: transcriptRows,
      contentRevision: transcriptContentRevision,
      interactionRevision: transcriptInteractionRevision,
      topInset: transcriptTopInset,
      bottomInset: transcriptBottomInset,
      scroller: transcriptScroller,
      rowContent: { requested in
        // A layout pass can dequeue a cell after the thread published a new
        // frame but before `apply` has the rows for it, so the row's index may
        // point at another entry by now (a prepend, a fold). Resolve by id;
        // nil (the row is gone) draws nothing and is reconfigured by the
        // next apply rather than measured into the height cache.
        sceneBridge.sessionId = session.id
        sceneBridge.canReply = canComposeMessages
        sceneBridge.timeline = { [thread] in thread.untrackedFrame?.snapshot.timeline ?? [] }
        var row = requested
        if case .entry(let index) = requested.kind {
          let entries = visibleTimelineRenderEntries
          if index >= entries.count || entries[index].id != requested.id {
            guard let actual = entries.firstIndex(where: { $0.id == requested.id }) else {
              return nil
            }
            row = WorkChatTranscriptRow(
              id: requested.id,
              kind: .entry(index: actual),
              revision: requested.revision
            )
          }
        }
        return AnyView(
          transcriptRowView(row)
            // Cells read SyncService through this non-observing reference, so
            // a publish never re-renders a cell mid-scroll. The object is still
            // injected, but only for sheets a cell presents (the attachment
            // preview); no view inside a cell declares `@EnvironmentObject`.
            .environment(\.workSyncService, WorkSyncServiceReference(syncServiceReference.service))
            .modifier(WorkOptionalSyncServiceObject(service: syncServiceReference.service))
            .environment(\.workOutputViewer, outputViewer)
            .environment(\.workMessageTextSelection, textSelection)
            .environment(\.workSkillInstructions, skillInstructions)
            .environment(\.workProofCitations, proofCitationContext)
            .environment(\.workSceneBridge, sceneBridge)
            .environment(\.workChatAccentHexOverride, ctoLive.map { CtoResolvedLook($0.look).hex })
            .environment(\.workCtoDisplayName, ctoLive?.name)
            .environment(\.workAssistantReactions, assistantReactionContext)
            .environment(\.workReplyJump, replyJumpContext)
            .modifier(
              WorkChatTranscriptEnvironmentModifier(
                provider: chatSummaryContext.provider,
                modelId: transcriptModelId,
                modelLabel: transcriptModelLabel,
                laneId: session.laneId,
                requestedCwd: chatSummaryContext.requestedCwd,
                isPersonalChat: isPersonalChat,
                sessionId: session.id
              )
            )
        )
      },
      onFollowChange: { following in
        guard isNearBottom != following else { return }
        isNearBottom = following
      },
      onGeometryChange: { geometry in
        handleTranscriptGeometry(geometry)
      },
      onViewportChange: { size in
        if size.height > 0, abs(scrollViewportHeight - size.height) > 1 {
          scrollViewportHeight = size.height
        }
        if size.width > 0, abs(scrollViewportWidth - size.width) > 1 {
          scrollViewportWidth = size.width
          thread.updateOverlays { $0.viewportWidth = size.width }
        }
      },
      onRowsApplied: { _ in
        ChatThreadSignposts.noteRowsOnScreen(
          sessionId: session.id,
          hasTimelineRows: timelinePresentation.timelineCount > 0
        )
      }
    )
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  /// Product-level reactions to where the reader is. Never decides a scroll
  /// write — that authority belongs to the follow latch inside the collection
  /// view, and to the one function there that performs them.
  @MainActor
  private func handleTranscriptGeometry(_ geometry: WorkChatTranscriptGeometry) {
    continueAutomaticOlderHistoryIfNeeded(
      distanceFromBottom: geometry.distanceFromBottom,
      contentFitsViewport: geometry.contentFitsViewport
    )
    requestOlderHistoryIfScrolledNearTop(distanceFromTop: geometry.distanceFromTop)
    if sponsoredChatShowsCards {
      sponsoredSlot.update(
        distanceFromBottom: geometry.distanceFromBottom,
        // Below the card: its cell's bottom margin, then the gutter cell with both of its margins.
        tail: tailGutterHeight + WorkChatTranscriptController.rowSpacing * 1.5,
        visibleHeight: transcriptVisibleHeight
      )
      // The end of the reply an inline line goes at: its row's bottom, less the cell's margin.
      let inlineBelow = sponsoredSlot.inlineHost.flatMap { transcriptScroller.contentBelowRow(id: $0.rowId) }
      sponsoredSlot.updateInline(
        distanceFromBottom: geometry.distanceFromBottom,
        below: inlineBelow.map { $0 + WorkChatTranscriptController.rowSpacing / 2 },
        visibleHeight: transcriptVisibleHeight
      )
    }
  }

  /// Layout half of the chat column (structure + geometry preferences).
  /// Split from `body` so the type-checker sees bounded expressions; the
  /// behavior chain (onChange/sheet/task) stays in `body`.
  ///
  /// The thread is the whole surface and every control floats on top of it:
  /// the transcript runs under the glass header (it ignores the top safe area,
  /// which the header's inset is part of) and under the composer, and gets the
  /// covered bands back as content insets measured from the real chrome — so
  /// the first and last messages can still scroll fully clear.
  @ViewBuilder
  private var chatColumn: some View {
    ZStack(alignment: .bottom) {
      transcriptView
        // Keyboard included: the transcript always spans the screen, and the
        // keyboard (like the composer) is just more bottom inset. A keyboard
        // show/hide is then an inset change, which re-pins a following reader
        // and leaves everyone else's offset untouched.
        // In the Duo's wide column the header is the rail's glass title
        // capsule, and the thread scrolls under it the same way.
        .ignoresSafeArea(edges: [.top, .bottom])
        // The top's soft scroll edge: the thread fades out under the floating
        // header capsules instead of sliding under them at full strength, and
        // is fully clear where the first message rests.
        .mask {
          VStack(spacing: 0) {
            LinearGradient(
              stops: [
                .init(color: .clear, location: 0),
                .init(color: .clear, location: transcriptTopMaskClearEnd),
                .init(color: .black, location: 1),
              ],
              startPoint: .top,
              endPoint: .bottom
            )
            .frame(height: transcriptTopInset)
            Color.black
          }
          .ignoresSafeArea()
        }
        // A readable line length on a wide window (an iPad without a second
        // column, CTO): the thread and its composer stay one centred column.
        .frame(maxWidth: workChatReadableWidth)
        .frame(maxWidth: .infinity)
        // The proxy reports the layout frame; the bands the transcript was
        // allowed to grow into (header + status bar above, home indicator or
        // keyboard below) come back as its safe-area insets.
        .onGeometryChange(for: CGRect.self) { proxy in
          proxy.frame(in: .named(workChatColumnCoordinateSpace))
        } action: { frame in
          if !workChatRectsNearlyEqual(transcriptFrameInColumn, frame) {
            transcriptFrameInColumn = frame
          }
        }
        .onGeometryChange(for: EdgeInsets.self) { proxy in
          proxy.safeAreaInsets
        } action: { insets in
          if abs(insets.top - transcriptSafeInsets.top) > 0.5
            || abs(insets.bottom - transcriptSafeInsets.bottom) > 0.5 {
            transcriptSafeInsets = insets
          }
        }

      bottomChrome
        .frame(maxWidth: workChatReadableWidth)
        .onGeometryChange(for: CGFloat.self) { proxy in
          proxy.frame(in: .named(workChatColumnCoordinateSpace)).minY
        } action: { minY in
          if abs(bottomChromeMinY - minY) > 0.5 {
            bottomChromeMinY = minY
          }
        }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .overlay(alignment: .top) {
      if let ctoLive {
        // The CTO thread's digest ("1 needs you · 2 working"), right under the
        // header; the thread's top inset makes room for it.
        CtoDigestSlot(
          live: ctoLive,
          open: ctoNeedsOpen,
          onToggle: { withAnimation(.snappy(duration: 0.2)) { ctoNeedsOpen.toggle() } },
          shown: $ctoDigestShown
        )
        // The thread's own leading edge.
        .padding(.horizontal, 16)
        .frame(maxWidth: workChatReadableWidth, alignment: .leading)
        .padding(.top, max(0, transcriptHeaderInset - transcriptSafeInsets.top - 2))
      }
    }
    .coordinateSpace(.named(workChatColumnCoordinateSpace))
    .background(workChatCanvasBackground.ignoresSafeArea())
    .adeNavigationGlass()
    #if DEBUG
    .task { await benchScrollBackIfRequested() }
    .onChange(of: transcriptBottomInset) { _, inset in
      WorkChatScrollTrace.note(
        "chrome insets top=\(Int(transcriptTopInset)) bottom=\(Int(inset)) safeTop=\(Int(transcriptSafeInsets.top)) safeBottom=\(Int(transcriptSafeInsets.bottom)) chromeMinY=\(Int(bottomChromeMinY))"
      )
    }
    #endif
  }

  #if DEBUG
  /// Scroll-bench fixture: `-adeBenchScrollBack <n>` drags the reader about
  /// n×80pt up from the tail once the opening pin has settled, so the
  /// "not following" chrome (the jump-to-latest button) can be captured.
  @MainActor
  private func benchScrollBackIfRequested() async {
    let arguments = ProcessInfo.processInfo.arguments
    guard let index = arguments.firstIndex(of: "-adeBenchScrollBack"),
          arguments.index(after: index) < arguments.endIndex,
          let rowsBack = Int(arguments[arguments.index(after: index)]) else { return }
    try? await Task.sleep(for: .milliseconds(3000))
    transcriptScroller.benchSimulateUserScroll(by: CGFloat(rowsBack) * 80)
  }
  #endif

  /// Everything that floats over the bottom of the thread: the composer
  /// stack, whose last rows are the pill row (with the jump-to-latest button
  /// at its trailing end) and the prompt box.
  private var bottomChrome: some View {
    composerInset
      .fixedSize(horizontal: false, vertical: true)
      .padding(.bottom, workChatComposerBottomGap)
      .padding(.leading, duoComposerLeadingInset)
      // Held landscape on the Duo, the prompt box's bottom lines up with the
      // bottom of the edge bar's last capsule.
      .duoEdgeBarAlignedBottom(contentBottomPadding: workChatComposerBottomGap)
      // The closed outer display's rail: the same line, from the window's
      // bottom edge rather than the home indicator's safe area.
      .padding(.bottom, compactRailAligned ? DuoEdgeBar.bottomInset - workChatComposerBottomGap : 0)
      .ignoresSafeArea(.container, edges: compactRailAligned ? .bottom : [])
      .animation(.easeInOut(duration: 0.18), value: showsComposerBadgeChips)
      .animation(.snappy(duration: 0.22), value: jumpToLatestVisible)
      // A soft scroll edge under the floating chrome: the thread fades out
      // above the pills and is gone behind and below the prompt box, instead
      // of reading through the glass (no slab, no hard line).
      .background(alignment: .bottom) {
        LinearGradient(
          stops: [
            .init(color: workChatCanvasBackground.opacity(0), location: 0),
            .init(color: workChatCanvasBackground.opacity(0.82), location: 0.3),
            .init(color: workChatCanvasBackground, location: 0.6),
          ],
          startPoint: .top,
          endPoint: .bottom
        )
        .padding(.top, -28)
        .ignoresSafeArea(.container, edges: .bottom)
        .allowsHitTesting(false)
      }
  }

  private var compactRailAligned: Bool {
    workCompactEdgeRail && !composerDuoLayout.hasEdgeBar
  }

  var jumpToLatestVisible: Bool {
    unreadBelowCount > 0 || !isNearBottom
  }

  private var jumpToLatestButton: some View {
    WorkJumpToLatestPill(count: unreadBelowCount) {
      unreadBelowCount = 0
      transcriptScroller.scrollToLatest(animated: true, reason: "jump-to-latest-pill")
    }
    .transition(.scale(scale: 0.6).combined(with: .opacity))
  }

  /// What the row directly above the prompt box carries.
  struct ComposerPillRowContent {
    /// The row is on screen (it is part of the bottom chrome, so the
    /// transcript's bottom inset covers it).
    var shown: Bool
    /// The send notice is the row's leading end (no pills to show).
    var noticeInline: Bool
    /// The send notice sits above the row (the pills take it).
    var noticeAbove: Bool
  }

  /// The row holds the pills, or the send notice when there are none, and
  /// always the jump-to-latest button at its trailing end. With neither
  /// pills nor a notice the button floats in the row's place over the
  /// thread — unless banners (a question, queued steers) stand there, which
  /// it must not cover, so the row is kept for it.
  func composerPillRowContent(hasBannersAbove: Bool) -> ComposerPillRowContent {
    let hasNotice = composerFeedback != nil
    let chips = showsComposerBadgeChips
    let short = composerVerticalSizeClass == .compact
    return ComposerPillRowContent(
      shown: chips || hasNotice || (jumpToLatestVisible && hasBannersAbove),
      noticeInline: (!chips || short) && hasNotice,
      noticeAbove: chips && hasNotice && !short
    )
  }

  /// Something stands between the thread and the pill row.
  func composerHasBanners(queueRecovery: WorkQueueRecoveryModel?) -> Bool {
    if composerGoal != nil || !pendingSteers.isEmpty || primaryPendingInput != nil { return true }
    if ctoNeedsShown { return true }
    if queueRecovery != nil && onRestoreCancelledQueue != nil { return true }
    let context = chatSummaryContext
    if context.usageLimitResume != nil { return true }
    if let record = context.crossMachineHandoff, workCrossMachineHandoffCardModel(record) != nil { return true }
    if let approval = context.crossMachineBatchApproval, !approval.batchId.isEmpty { return true }
    return context.spawnKind == .subagent
      && !(context.orchestrationParentSessionId ?? "").isEmpty
      && context.subagentTakeoverPromptShownAt == nil
      && (onTakeOverSubagent != nil || onKeepReportingSubagent != nil)
  }

  /// The pills (or the send notice), then the jump-to-latest button.
  @ViewBuilder
  func composerPillRow(noticeInline: Bool) -> some View {
    HStack(alignment: .center, spacing: 8) {
      if showsComposerBadgeChips {
        // Short windows: the notice leads the pills on their one row.
        if noticeInline, let composerFeedback {
          composerFeedbackNotice(composerFeedback, inline: true)
        }
        composerBadgeChipRow
      } else if noticeInline, let composerFeedback {
        composerFeedbackNotice(composerFeedback)
      } else {
        Spacer(minLength: 0)
      }
      if jumpToLatestVisible {
        jumpToLatestButton
      }
    }
    .frame(minHeight: workChatComposerChipRowHeight)
  }

  /// "Reconnecting… Your draft is safe." and the other send notices: a small
  /// glass caption at the leading edge.
  func composerFeedbackNotice(_ text: String, inline: Bool = false) -> some View {
    Text(text)
      .font(.caption2)
      .lineLimit(inline ? 1 : nil)
      // Stops with the prompt box under it, not at twice its size.
      .dynamicTypeSize(...workComposerMaxDynamicType)
      .foregroundStyle(sessionStatus == "awaiting-input" ? ADEColor.warning : ADEColor.textMuted)
      .multilineTextAlignment(.leading)
      .padding(.horizontal, 10)
      .padding(.vertical, sessionStatus == "awaiting-input" ? 7 : 5)
      .background(
        Group {
          if sessionStatus == "awaiting-input" {
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(ADEColor.warning.opacity(0.08))
          }
        }
      )
      // Floats over the thread like every other control: its own glass,
      // no band behind the composer stack.
      .workChatGlass(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .frame(maxWidth: inline ? 260 : .infinity, alignment: .leading)
      .layoutPriority(inline ? 1 : 0)
  }

  /// Band the header covers at the top of the transcript: the status bar and
  /// header the transcript grew under.
  var transcriptTopInset: CGFloat {
    transcriptHeaderInset + (ctoLive != nil && ctoDigestShown ? ctoDigestHeight : 0)
  }

  /// Where the top fade turns from clear: under the CTO digest line the
  /// thread stays clear, so the line never sits over a message.
  var transcriptTopMaskClearEnd: CGFloat {
    guard ctoLive != nil, ctoDigestShown, transcriptTopInset > 0 else { return 0.45 }
    return max(0.45, (transcriptTopInset - 4) / transcriptTopInset)
  }

  /// The header's part of `transcriptTopInset`; the CTO digest line sits
  /// right under it.
  var transcriptHeaderInset: CGFloat {
    // The Duo column's thread starts under a native bar, whose scroll-edge
    // effect softens the first few points; the first message starts clear of it.
    // A phone held landscape reports no top band, yet the header's capsules
    // still float there: start the thread below them so the first message
    // can scroll clear (it sat under the title).
    let floatingHeader: CGFloat = duoPane == nil && transcriptSafeInsets.top < 30 ? 62 : 0
    return max(duoPane == nil ? 9 : 22, transcriptSafeInsets.top.rounded() + 6, floatingHeader)
  }

  /// Band the composer stack (chips included) covers at the bottom: the
  /// home-indicator or keyboard band the transcript grew under, plus the
  /// chrome above it.
  var transcriptBottomInset: CGFloat {
    guard transcriptFrameInColumn.height > 0, bottomChromeMinY > 0 else { return 9 }
    let chromeHeight = max(0, transcriptFrameInColumn.maxY - bottomChromeMinY)
    // The tail row and the list's own row spacing already put ~17pt under the
    // last row; letting that band tuck under the chips keeps the working row
    // (or the last message) a small, even gap above them instead of a hole.
    // With no chips the prompt box is next: the band stays, so the last line
    // keeps its distance from the box and clear of the fade above it.
    let tuck = showsComposerBadgeChips ? workChatTranscriptTailTuck : 0
    return max(9, (transcriptSafeInsets.bottom + chromeHeight).rounded() - tuck)
  }

  /// The part of the transcript viewport that is not under chrome.
  var transcriptVisibleHeight: CGFloat {
    max(0, scrollViewportHeight - transcriptTopInset - transcriptBottomInset)
  }

  /// Older-history scroll-back trigger, driven by the shared scroll sample.
  @MainActor
  private func requestOlderHistoryIfScrolledNearTop(distanceFromTop: CGFloat) {
    // On a weak link a host page takes a second or more, so loading starts
    // about one and a half screens before the top instead of 240 pt, and
    // re-arms the same distance further out.
    let weakLink = syncServiceReference.service?.chatFirstPageIsReducedForWeakLink == true
    let triggerDistance = weakLink
      ? max(workChatOlderHistoryTriggerDistance, scrollViewportHeight * 1.5)
      : workChatOlderHistoryTriggerDistance
    let rearmDistance = triggerDistance + (workChatOlderHistoryRearmDistance - workChatOlderHistoryTriggerDistance)
    if distanceFromTop > rearmDistance {
      if !olderHistoryTriggerArmed {
        olderHistoryTriggerArmed = true
      }
      // Scrolling back down past the re-arm distance retires the previous
      // failure. A dropped history page is almost always a transient host
      // timeout, and latching it until someone finds the retry row means the
      // next approach to the top does nothing at all — the transcript reads as
      // frozen. Clearing it here keeps the retry gesture the same one the
      // reader already makes, and cannot spin: a fresh attempt still costs a
      // full round trip past `workChatOlderHistoryRearmDistance`.
      if olderHistoryLoadError != nil {
        olderHistoryLoadError = nil
      }
    }
    // Revealing buffered history is scroll-back, and a reader glued to the live
    // tail is not scrolling back. Without this the first geometry frames — which
    // report the top, and a content height that trivially "fits", because the
    // opening pin has not landed and the transcript has one row in it — spent
    // the whole buffered page before anything was on screen. A transcript too
    // short to scroll continues through `continueAutomaticOlderHistoryIfNeeded`.
    guard !isNearBottom else { return }
    guard workChatShouldRequestOlderHistory(
      distanceFromTop: distanceFromTop,
      triggerArmed: olderHistoryTriggerArmed,
      loading: olderHistoryLoadInFlight,
      hasError: olderHistoryLoadError != nil,
      hasBufferedEntries: hiddenTimelineCount > 0,
      hasHostHistory: canRequestOlderTranscriptHistory,
      triggerDistance: triggerDistance
    ) else { return }
    olderHistoryTriggerArmed = false
    requestEarlierTimelineEntries(automatically: true)
  }

  /// Timeline/scroll change handlers, split from `body` for type-checker budget.
  private func timelineScrollHandlers<V: View>(_ content: V) -> some View {
    content
        // A weak link's first page is about the last turn (see
        // `syncWeakLinkChatSubscriptionMaxBytes`). Once it is on screen, the next
        // older page loads in the background into the paging buffer, so scrolling
        // up reveals rows that are already here: no wait, no jump, no gap.
        .task(id: weakLinkPrefetchKey) {
          guard weakLinkPrefetchKey != nil else { return }
          try? await Task.sleep(nanoseconds: 600_000_000)
          guard !Task.isCancelled,
                canRequestOlderTranscriptHistory,
                !olderHistoryLoadInFlight,
                let onLoadOlderTranscript
          else { return }
          olderHistoryLoadInFlight = true
          _ = await onLoadOlderTranscript()
          olderHistoryLoadInFlight = false
        }
        .onChange(of: timelinePresentation.timelineCount) { oldCount, newCount in
          let previousTailId = lastTimelineTailId
          let nextTailId = timelinePresentation.timelineLastId
          lastTimelineTailId = nextTailId
          var delta = newCount - oldCount
          if ctoLive != nil {
            let drawn = Set(visibleTimelineRenderEntries.map(\.id))
            delta = min(delta, drawn.subtracting(lastCtoDrawnRowIds).count)
            lastCtoDrawnRowIds = drawn
          }
          guard delta > 0 else { return }
          // Older-page prepends grow the timeline above the viewport — the
          // newest entry stays put. Don't autoscroll to the bottom or flag
          // the prepended entries as "new messages below".
          if let previousTailId, previousTailId == nextTailId {
            return
          }
          if isNearBottom {
            // Following: the collection view pins to the tail after the
            // snapshot that carries these rows. Nothing to do here.
          } else {
            let nextCount = unreadBelowCount + delta
            if unreadBelowCount == 0 {
              withAnimation(ADEMotion.standard(reduceMotion: reduceMotion)) {
                unreadBelowCount = nextCount
              }
            } else {
              unreadBelowCount = nextCount
            }
          }
        }
        .onChange(of: timelinePresentation.timelineLastId) { oldTailId, newTailId in
          guard oldTailId != newTailId else { return }
          lastTimelineTailId = newTailId
          // A new message may be the reader answering a scene on screen.
          sceneBridge.timelineChanged()
        }
        .onChange(of: isNearBottom) { _, nearBottom in
          guard nearBottom, unreadBelowCount > 0 else { return }
          withAnimation(ADEMotion.quick(reduceMotion: reduceMotion)) {
            unreadBelowCount = 0
          }
        }
        // The turn ending is the single collapse trigger. Dropping every
        // override here is what makes the finished turn fold to one line each,
        // and what stops a "keep this shut while it runs" tap from outliving
        // the run it was about.
        .onChange(of: isStreamingTurn) { wasStreaming, isStreaming in
          guard wasStreaming, !isStreaming else { return }
          cardExpansion.clearForTurnEnd()
        }
        // A card finished opening or closing. The latch re-reads where the
        // reader ended up; it never moves them on its own.
        // A fold opening or closing reaches the engine as an overlay change
        // (`expandedTurnIds`), which rebuilds the presentation off-main.
        .onChange(of: cardExpansionRenderSignature) { _, _ in
          transcriptScroller.noteDisclosureSettled()
        }
  }

  /// Session lifecycle handlers, split from `body` for type-checker budget.
  /// The timeline itself has no handlers here any more: it is a field of the
  /// engine frame, so nothing on this side rebuilds it.
  private func sessionLifecycleHandlers<V: View>(_ content: V) -> some View {
    content
        .onAppear {
          prepareScrollStateForCurrentSessionIfNeeded(reason: "appear")
          // Seed the blocking-input tracker so an already-open gate on first
          // render doesn't re-fire the haptic, but a gate that arrives later does.
          lastBlockingPendingInputId = blockingPendingInputId
        }
        .onDisappear {
          olderHistoryLoadTask?.cancel()
          olderHistoryLoadTask = nil
          olderHistoryLoadInFlight = false
          olderHistoryLoadError = nil
          olderHistoryAutomaticContinuationPending = false
          olderHistoryTriggerArmed = true
        }
        .onChange(of: frame?.revision) { _, _ in
          handleFrameApplied()
        }
        .onChange(of: chatSummaryContext.effectiveFastMode) { _, newValue in
          if let pendingCodexFastMode, pendingCodexFastMode == newValue {
            self.pendingCodexFastMode = nil
          }
        }
        .onChange(of: session.id) { _, _ in
          pendingCodexFastMode = nil
          modelUpgradeHandPicked = nil
          lastBlockingPendingInputId = nil
          blockingPendingHapticToken = 0
          lastLiveQuotaCardId = nil
          quotaCardHapticToken = 0
          collapsedPendingInputId = nil
          composerSettingMutationInFlight = false
          composerSettingMutationGeneration &+= 1
          resetScrollStateForCurrentSession(reason: "session-change")
          toolActivitySheet = nil
        }
        .onChange(of: blockingPendingInputId) { _, newId in
          handleBlockingPendingInputChange(newId)
        }
        .onChange(of: liveClaudeQuotaCardId) { _, newId in
          handleLiveQuotaCardChange(newId)
        }
        .onChange(of: ctoLiveFacts, initial: true) { _, facts in
          publishCtoLiveFacts(facts)
        }
        .modifier(WorkModelUpgradeRefreshTask(key: modelUpgradeTaskKey) { await refreshModelUpgradeOffer() })
  }

  /// Hands the CTO thread's turn facts to its live model (header pill,
  /// profile). The turn's start is read off the transcript once, when the
  /// turn begins, never per streamed delta.
  @MainActor
  private func publishCtoLiveFacts(_ facts: WorkCtoLiveFacts?) {
    guard let ctoLive, let facts else { return }
    if facts.active {
      if ctoLive.turnStartedAt == nil {
        ctoLive.turnStartedAt = WorkActivityIndicator.activeTurnStartTimestamp(from: transcript)
          .flatMap(workActivityTimestamp) ?? Date()
      }
    } else if ctoLive.turnStartedAt != nil {
      ctoLive.turnStartedAt = nil
    }
    ctoLive.applyTurn(active: facts.active, streaming: facts.streaming, awaiting: facts.awaiting, step: facts.step, failed: false)
  }

  /// Per-frame bookkeeping that is not rendering: a history reset (generation
  /// change, invalidation) drops the reader's anchor and pins to the tail.
  @MainActor
  private func handleFrameApplied() {
    guard let frame else { return }
    if frame.didResetHistory {
      transcriptScroller.scrollToLatest(animated: false, reason: "history-reset")
      unreadBelowCount = 0
    }
    // A reveal of buffered (already loaded) history is on screen: arm the
    // trigger again, the way a finished host page does. Without this a long
    // thread, whose older rows are mostly already in memory, stopped at the
    // top after the first reveal.
    if let requested = olderRevealRequestedCount, frame.visibleTimelineCount >= requested {
      olderRevealRequestedCount = nil
      olderHistoryTriggerArmed = true
      ScrollDiagnostics.shared.event("thread.olderReveal", [
        "visible": frame.visibleTimelineCount,
        "prepended": frame.prependedTimelineCount,
        "hidden": hiddenTimelineCount,
        "hasMore": frame.hasOlderHistory,
      ])
      // Revealed rows that added nothing above (they joined a folded turn)
      // leave the reader parked at the top: continue, capped.
      if frame.prependedTimelineCount == 0,
         hiddenTimelineCount > 0 || canRequestOlderTranscriptHistory,
         olderHistoryEmptyPageChain < workChatOlderHistoryEmptyPageChainLimit {
        olderHistoryEmptyPageChain += 1
        olderHistoryTriggerArmed = false
        requestEarlierTimelineEntries(automatically: true)
      } else {
        olderHistoryEmptyPageChain = 0
      }
    }
  }

  /// Skill chips in this chat open their instructions from this chat's own
  /// machine, so the capability is asked of that machine, per chat.
  private func bindSkillInstructions() {
    let sessionId = session.id
    let reference = syncServiceReference
    skillInstructions.isSupported = { reference.service?.supportsSkillInstructions(sessionId: sessionId) ?? false }
  }

  /// Haptics and sheet presenters, split from `body` for type-checker budget.
  private func feedbackAndSheets<V: View>(_ content: V) -> some View {
    content
        .sensoryFeedback(.impact(weight: .light), trigger: blockingPendingHapticToken)
        .sensoryFeedback(.impact(weight: .light), trigger: quotaCardHapticToken)
        .environment(\.workOutputViewer, outputViewer)
        .fullScreenCover(item: $outputViewer.request) { request in
          WorkOutputViewerScreen(request: request)
        }
        .environment(\.workSkillInstructions, skillInstructions)
        .adeToast($reactionToast)
        .onChange(of: timelinePresentation.signature) { _, _ in
          pruneAssistantReactionOverrides()
          resolvePendingReplyJumpIfLoaded()
        }
        .onChange(of: session.id) { _, _ in
          assistantReactionOverrides = [:]
          highlightedReplyEntryId = nil
          pendingReplyJumpTargetKey = nil
          pendingReplyJumpPagesLoaded = 0
          pendingReplyJumpLoading = false
        }
        .onAppear { bindSkillInstructions() }
        .onChange(of: session.id) { _, _ in bindSkillInstructions() }
        .sheet(item: $skillInstructions.request) { request in
          WorkSkillInstructionsSheet(
            sessionId: session.id,
            name: request.name,
            service: syncServiceReference.service
          )
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $artifactDrawerPresented, onDismiss: { proofDrawerFocus = nil }) {
          WorkProofSheet(
            artifacts: artifacts,
            transcript: transcript,
            artifactContent: $artifactContent,
            isRefreshing: artifactRefreshInFlight,
            refreshError: artifactRefreshError,
            onRefresh: onRefreshArtifacts,
            onLoadArtifact: onLoadArtifact,
            focus: proofDrawerFocus,
            onClearFocus: { proofDrawerFocus = nil }
          )
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
        }
        .onAppear { textSelection.canComment = onCreateThreadComment != nil }
        .onChange(of: onCreateThreadComment != nil) { _, available in textSelection.canComment = available }
        .onChange(of: session.id) { _, _ in textSelection.intent = nil }
        .sheet(item: $textSelection.intent) { intent in
          messageTextSelectionSheet(intent)
        }
        .sheet(isPresented: $threadCommentsSheetPresented) {
          WorkThreadCommentsSheet(
            comments: threadComments,
            onUpdate: onUpdateThreadComment,
            onDelete: onDeleteThreadComment
          )
        }
        .sheet(isPresented: $modelPickerPresented) {
          let currentModelId = chatSummaryContext.currentModelId
          WorkModelPickerSheet(
            currentModelId: currentModelId,
            currentProvider: chatSummaryContext.provider,
            currentReasoningEffort: chatSummaryContext.reasoningEffort,
            currentCodexFastMode: chatSummaryContext.effectiveFastMode,
            fastModeAllowed: chatSummaryContext.fastModeAllowed,
            lanes: lanes,
            commandScope: isPersonalChat ? .personal : .project,
            personalMachineKey: personalMachineKey,
            isBusy: modelUpdateInFlight,
            currentCopilotContextTier: chatSummaryContext.copilotContextTier,
            currentCopilotAutoTier: chatSummaryContext.copilotAutoTier,
            copilotAutoTierPending: chatSummaryContext.copilotAutoTierPending,
            onSelectCopilotTiers: { context, auto in pickedCopilotTiers = (context, auto) },
            cloudCatalog: modelPickerCloudCatalog,
            // The chat's own machine: a chat elsewhere never downloads here.
            freeModelsMachine: isPersonalChat ? .automatic : (providerSignInHost.map { WorkFreeModelsMachine.host($0) } ?? .unreachable),
            adeFreeModelsBlockedInChat: workChatReportsToParent(
              spawnKind: chatSummaryContext.spawnKind,
              parentSessionId: chatSummaryContext.orchestrationParentSessionId
            ),
            onSelect: { option, pickedReasoning, pickedProvider, pickedFastMode in
              Task { @MainActor in
                modelUpdateInFlight = true
                defer { modelUpdateInFlight = false }
                let wasCurrentModel = workModelIdsEquivalent(option.id, currentModelId)
                if !wasCurrentModel {
                  // An older version picked by hand turns its newer-version pair down.
                  noteModelHandPicked(option.id)
                  // A change the machine refused is no answer.
                  if await !onSelectModel(option.id, pickedProvider) { modelUpgradeHandPicked = nil }
                } else if (pickedReasoning ?? "") == chatSummaryContext.reasoningEffort,
                          pickedFastMode == chatSummaryContext.effectiveFastMode {
                  // The current older version picked again, no setting changed:
                  // the same answer, with no model update to send. The picker
                  // also reports effort and Fast changes; those decline nothing.
                  dismissModelUpgradeOffer()
                }
                guard !Task.isCancelled else { return }
                let currentReasoning = chatSummaryContext.reasoningEffort
                let nextReasoning = pickedReasoning ?? ""
                if nextReasoning != currentReasoning {
                  await onSelectEffort(nextReasoning)
                }
                guard !Task.isCancelled else { return }
                if chatSummaryContext.effectiveFastMode != pickedFastMode {
                  _ = await onSelectCodexFastMode(pickedFastMode)
                }
                guard !Task.isCancelled else { return }
                // Apply Copilot's tiers only when they differ from what the chat already runs on.
                if let picked = pickedCopilotTiers,
                   picked.0 != chatSummaryContext.copilotContextTier || picked.1 != chatSummaryContext.copilotAutoTier {
                  _ = await onSelectCopilotTiers(picked.0, picked.1)
                }
                pickedCopilotTiers = nil
              }
            }
          )
        }
        .sheet(item: $toolActivitySheet) { selection in
          let tools = toolActivityGroup(for: selection)
          let files = toolActivityFiles(for: selection)
          if tools != nil || files != nil {
            WorkTurnActivitySheet(group: tools, files: files)
              .presentationDetents([.medium, .large])
              .presentationDragIndicator(.visible)
          }
        }
  }

  var body: some View {
    let _ = ScrollDiagnostics.shared.count(.threadViewBody)
    feedbackAndSheets(
      sessionLifecycleHandlers(
        timelineScrollHandlers(chatColumn)
      )
      .modifier(laneToolsPresenter)
      .environment(\.workChatAttachIssue, onAttachIssue.map(WorkChatAttachIssueAction.init))
      .environment(\.workChatAttachGitHubIssue, onAttachGitHubIssue.map(WorkChatAttachIssueAction.init))
      // Someone watches this ADE Cloud chat: the Index may answer its agent.
      .background(WorkSponsoredViewerBeacon(
        instanceId: sponsoredChatInstanceId,
        slot: sponsoredSlot,
        freeModelsChatId: sponsoredChatFreeModels == nil ? nil : session.id
      ))
      .onReceive(sponsoredSlot.$placed) { placed in
        let key = placed?.key
        if sponsoredPlacedKey != key { sponsoredPlacedKey = key }
      }
      .onReceive(sponsoredSlot.$shownKey) { key in
        if sponsoredShownKey != key { sponsoredShownKey = key }
      }
      .onReceive(sponsoredSlot.$inlineShownKey) { key in
        if sponsoredInlineShownKey != key { sponsoredInlineShownKey = key }
      }
    )
  }

  /// The lane tool chips' poll and the two surfaces they open.
  private var laneToolsPresenter: WorkLaneToolsPresenter {
    var presenter = WorkLaneToolsPresenter(
      model: laneTools,
      laneId: session.laneId,
      chatSessionId: session.id,
      // A side chat's lane tools are its main chat's, already polled there.
      enabled: !isPersonalChat && !chatSummaryContext.isSideChat,
      remoteDevices: chatSummaryContext.remoteDevices,
      duoPane: duoPane,
      relay: toolsRelay
    )
    #if DEBUG
    presenter.preview = previewLaneTools
    #endif
    return presenter
  }
}

/// Lightweight identity passed to SwiftUI's `ForEach` for the transcript.
///
/// `WorkTimelineRenderEntry` intentionally carries the render payload, which
/// can include an entire assistant response and its streaming classifier. If
/// `ForEach` iterates that value type directly, SwiftUI copies the payload just
/// to read `Identifiable.id` while reconciling rows. A long chat can therefore
/// spend its layout budget copying markdown instead of drawing the viewport.
/// Keep the heavy array captured once and reconcile only these tiny references.
private struct WorkTimelineRenderRowReference: Identifiable {
  let id: String
  let index: Int
}

private extension WorkChatSessionView {
  func toolActivityGroup(for selection: WorkToolActivitySheetSelection) -> WorkToolGroupModel? {
    switch selection {
    case .active:
      return turnToolActivity.active
    case .completed(let turnId):
      return turnToolActivity.completedByTurnId[turnId]
    }
  }

  func toolActivityFiles(for selection: WorkToolActivitySheetSelection) -> WorkChangedFilesGroupModel? {
    switch selection {
    case .active:
      return nil
    case .completed(let turnId):
      return turnToolActivity.completedFilesByTurnId[turnId]
    }
  }
}

func workLoadedArtifactContentRenderSignature(_ content: [String: WorkLoadedArtifactContent]) -> Int {
  var hasher = Hasher()
  hasher.combine(content.count)
  for key in content.keys.sorted() {
    hasher.combine(key)
    guard let value = content[key] else { continue }
    switch value {
    case .image(let image):
      hasher.combine("image")
      hasher.combine(Int(image.size.width.rounded()))
      hasher.combine(Int(image.size.height.rounded()))
      hasher.combine(Int(image.scale.rounded()))
    case .video(let url):
      hasher.combine("video")
      hasher.combine(url.absoluteString)
    case .videoOnDemand(let sizeBytes):
      hasher.combine("videoOnDemand")
      hasher.combine(sizeBytes)
    case .remoteURL(let url):
      hasher.combine("remoteURL")
      hasher.combine(url.absoluteString)
    case .text(let text):
      hasher.combine("text")
      hasher.combine(text.utf8.count)
      hasher.combine(text.hashValue)
    case .error(let message):
      hasher.combine("error")
      hasher.combine(message)
    }
  }
  return hasher.finalize()
}

func workSubagentSnapshotsRenderSignature(_ snapshots: [WorkSubagentSnapshot]) -> Int {
  var hasher = Hasher()
  hasher.combine(snapshots.count)
  for snapshot in snapshots {
    hasher.combine(snapshot.taskId)
    hasher.combine(snapshot.agentId)
    hasher.combine(snapshot.agentType)
    hasher.combine(snapshot.parentToolUseId)
    hasher.combine(snapshot.description)
    hasher.combine(snapshot.background)
    hasher.combine(snapshot.status)
    hasher.combine(snapshot.lastToolName)
    hasher.combine(snapshot.latestSummary)
    hasher.combine(snapshot.turnId)
    hasher.combine(snapshot.startedAt)
    hasher.combine(snapshot.updatedAt)
    hasher.combine(snapshot.spawnKind.map { String(describing: $0) })
    hasher.combine(snapshot.parentAgentId)
    hasher.combine(snapshot.spawnDepth ?? Int.min)
    hasher.combine(snapshot.resourceLinks)
    hasher.combine(snapshot.stopSource)
    hasher.combine(snapshot.stopReason)
    hasher.combine(snapshot.resultLanded)
    hasher.combine(snapshot.lastActivity)
    hasher.combine(snapshot.needsInput)
  }
  return hasher.finalize()
}

func workScheduledWorkSnapshotsRenderSignature(_ snapshots: [WorkScheduledWorkSnapshot]) -> Int {
  var hasher = Hasher()
  hasher.combine(snapshots.count)
  for snapshot in snapshots {
    hasher.combine(snapshot.id)
    hasher.combine(snapshot.kind)
    hasher.combine(snapshot.status)
    hasher.combine(snapshot.origin)
    hasher.combine(snapshot.title)
    hasher.combine(snapshot.summary)
    hasher.combine(snapshot.prompt)
    hasher.combine(snapshot.reason)
    hasher.combine(snapshot.cron)
    hasher.combine(snapshot.nextRunAt)
    hasher.combine(snapshot.lastRunAt)
    hasher.combine(snapshot.recurring)
    hasher.combine(snapshot.durable)
    hasher.combine(snapshot.sourceToolUseId)
    hasher.combine(snapshot.sourceTaskId)
    hasher.combine(snapshot.turnId)
    hasher.combine(snapshot.error)
    hasher.combine(snapshot.createdAt)
    hasher.combine(snapshot.updatedAt)
  }
  return hasher.finalize()
}

func workLaneListRenderSignature(_ lanes: [LaneSummary]) -> Int {
  var hasher = Hasher()
  hasher.combine(lanes.count)
  for lane in lanes {
    hasher.combine(lane.id)
    hasher.combine(lane.name)
    hasher.combine(lane.color)
    hasher.combine(lane.icon)
    hasher.combine(lane.status.dirty)
    hasher.combine(lane.status.ahead)
    hasher.combine(lane.status.behind)
  }
  return hasher.finalize()
}

/// Hard ceiling for a pending-input card, given the height available to the
/// whole chat surface. Always leaves room for the composer plus a slice of
/// transcript — a gate that covers the entire screen reads as a modal takeover
/// and hides the Send button. Long content scrolls inside the card instead of
/// growing it.
///
/// If a card's irreducible chrome still exceeds this on a small phone with the
/// keyboard up, the overflow is absorbed by the transcript, not the composer:
/// the composer inset is `fixedSize(vertical:)` and the transcript scroll view
/// is the flexible sibling, so Send/Decline stay on screen either way. That
/// ordering is the actual guarantee — this number just keeps the common case
/// from getting there.
///
/// A free function rather than a view property so previews exercise the same
/// arithmetic the app uses; the numbers had drifted into three hand-copied
/// literals otherwise.
func workPendingInputMaxHeight(chatSurfaceHeight: CGFloat) -> CGFloat {
  // Roughly the composer card's own height in its resting single-line state.
  // Measuring it for real is not an option: the measured composer band includes the
  // strip we are sizing, so reading it here would be circular.
  let composerReserve: CGFloat = 110
  let available = max(0, chatSurfaceHeight - composerReserve)
  return max(160, min(available * 0.82, chatSurfaceHeight * 0.62))
}

/// Budget for the inline-in-transcript question card, which is bounded by the
/// transcript viewport rather than the whole surface (the composer sits below
/// that viewport either way, so there is nothing to reserve for it). Kept beside
/// `workPendingInputMaxHeight` so the two rules' divergence is deliberate and
/// visible instead of an inline literal drifting on its own.
func workInlinePendingInputMaxHeight(transcriptViewportHeight: CGFloat) -> CGFloat {
  max(240, transcriptViewportHeight * 0.62)
}

/// Flat transcript canvas. Desktop parity: a single dark #0f0f11 fill behind
/// the agent prose — no card, no gradient. Light mode keeps the app's warm
/// paper tone so the chat doesn't look out of place there.
/// The widest the thread and composer get: past it, lines are too long to
/// read (desktop caps its chat column the same way).
let workChatReadableWidth: CGFloat = 760

let workChatCanvasBackground = Color(uiColor: UIColor { traits in
  traits.userInterfaceStyle == .dark
    ? UIColor(red: 0x0f / 255.0, green: 0x0f / 255.0, blue: 0x11 / 255.0, alpha: 1)
    : UIColor(red: 0xf5 / 255.0, green: 0xf3 / 255.0, blue: 0xf0 / 255.0, alpha: 1)
})



func mergeWorkPendingSteers(
  optimistic: [WorkPendingSteerModel],
  canonical: [WorkPendingSteerModel]
) -> [WorkPendingSteerModel] {
  guard !optimistic.isEmpty else { return canonical }
  guard !canonical.isEmpty else { return optimistic }
  var seen = Set<String>()
  var result: [WorkPendingSteerModel] = []
  for steer in optimistic + canonical {
    guard seen.insert(steer.id).inserted else { continue }
    result.append(steer)
  }
  return result
}

/// The send-mode capability a composer renders, with the CTO's no-queue rule
/// applied. Hand mirror of the desktop's `activeTurnSendModesForProvider` in
/// `AgentChatComposer.tsx`: the per-provider table stays untouched and the
/// filter is presentation only.
///
/// `liveRedirectOnly` is the CTO identity session. Every CTO-eligible provider
/// (see `ctoLiveRedirectProviders`) has at least one live-redirect mode, so the
/// filtered list is never empty there; if some other caller ever reaches this
/// path queue-only, keep its real menu rather than render an empty one. Mode
/// order is preserved, and `defaultMode` is `modes.first`, so dropping queue
/// also moves the default onto the first remaining mode.
func workChatActiveSendCapability(
  provider: String,
  liveRedirectOnly: Bool,
  runsInCloud: Bool = false,
  hostSupportsOpenCodeSteer: Bool,
  hostHasProviderProfiles: Bool = false
) -> WorkActiveSendCapability {
  let capability = WorkActiveSendCapability.forSession(
    provider: provider,
    runsInCloud: runsInCloud,
    hostSupportsOpenCodeSteer: hostSupportsOpenCodeSteer,
    hostHasProviderProfiles: hostHasProviderProfiles
  )
  guard liveRedirectOnly else { return capability }
  let liveRedirectModes = capability.modes.filter { $0 != .queue }
  guard !liveRedirectModes.isEmpty else { return capability }
  return WorkActiveSendCapability(
    modes: liveRedirectModes,
    agentLabel: capability.agentLabel,
    interruptContinues: capability.interruptContinues,
    inlineCarriesAttachments: capability.inlineCarriesAttachments
  )
}

private struct WorkChatComposerCard: View {
  let chatSummary: WorkChatSummaryRenderContext
  /// The context meter rides the composer, as on desktop.
  let contextMeter: WorkComposerContextMeterModel?
  var compactFirstOffer: WorkCompactFirstOffer? = nil
  @Binding var compactFirstChoice: Bool?
  let onCompactContext: () -> Void
  let sessionId: String
  let isPersonalChat: Bool
  let laneId: String
  let dictationTargetId: String
  let awaitingInputGate: Bool
  let composerPlaceholder: String
  let canCompose: Bool
  /// Staging files stays live while `canCompose` is false for a pending
  /// question. See `WorkComposerInputGate`.
  let canAttach: Bool
  let canSend: Bool
  let attachmentsAvailable: Bool
  let canUploadAttachments: Bool
  let sending: Bool
  let settingsMutationInFlight: Bool
  let codexFastModeOverride: Bool?
  let composerDraftRestore: WorkChatComposerDraftRestore?
  let draftPersistenceKey: String
  let compact: Bool
  let liveRedirectOnlySends: Bool
  /// True while the assistant is streaming a response. Swaps the Send button
  /// Desktop parity: red bordered stop control in the composer while a turn is
  /// active (`border-red-500/25 bg-red-500/[0.08] text-red-400/80`).
  /// old full-width yellow slab that used to sit under the header.
  let showInterrupt: Bool
  let activeSendModesAvailable: Bool
  let queueAwareStopAvailable: Bool
  let interruptInFlight: Bool
  let onInterrupt: @MainActor (AgentChatStopMode) async -> Void
  let onOpenModelPicker: (() -> Void)?
  let onSelectRuntimeMode: ((String) -> Void)?
  let onSend: @MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode) async -> Bool
  var onSendWithCompaction: (@MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode, Bool) async -> Bool)? = nil
  let onSent: () -> Void
  /// Pending thread comments will ride the next send, so an empty field may
  /// still send.
  var hasSendableThreadComments = false
  /// Asked BEFORE the field is emptied (a chat that continues on another
  /// machine asks where the message goes). False keeps the draft untouched
  /// and shows no failure, because nothing was sent.
  var sendGate: (@MainActor (String) async -> Bool)? = nil
  /// See `WorkChatSessionView.hostHasProviderProfiles`.
  var hostHasProviderProfiles = false

  var body: some View {
    WorkChatComposerDraftInput(
      chatSummary: chatSummary,
      contextMeter: contextMeter,
      compactFirstOffer: compactFirstOffer,
      compactFirstChoice: $compactFirstChoice,
      onCompactContext: onCompactContext,
      sessionId: sessionId,
      isPersonalChat: isPersonalChat,
      laneId: laneId,
      dictationTargetId: dictationTargetId,
      awaitingInputGate: awaitingInputGate,
      composerPlaceholder: composerPlaceholder,
      canCompose: canCompose,
      canAttach: canAttach,
      canSend: canSend,
      attachmentsAvailable: attachmentsAvailable,
      canUploadAttachments: canUploadAttachments,
      sending: sending,
      settingsMutationInFlight: settingsMutationInFlight,
      codexFastModeOverride: codexFastModeOverride,
      composerDraftRestore: composerDraftRestore,
      draftPersistenceKey: draftPersistenceKey,
      compact: compact,
      liveRedirectOnlySends: liveRedirectOnlySends,
      showInterrupt: showInterrupt,
      activeSendModesAvailable: activeSendModesAvailable,
      queueAwareStopAvailable: queueAwareStopAvailable,
      interruptInFlight: interruptInFlight,
      onInterrupt: onInterrupt,
      onOpenModelPicker: onOpenModelPicker,
      onSelectRuntimeMode: onSelectRuntimeMode,
      onSend: onSend,
      onSendWithCompaction: onSendWithCompaction,
      onSent: onSent,
      hasSendableThreadComments: hasSendableThreadComments,
      sendGate: sendGate,
      hostHasProviderProfiles: hostHasProviderProfiles
    )
  }
}

private struct WorkChatComposerDraftInput: View {
  @Environment(\.workChatAttachIssue) private var onAttachIssue
  @Environment(\.workChatAttachGitHubIssue) private var onAttachGitHubIssue
  @Environment(\.workChatComposerMachineName) private var machineName
  @Environment(\.workChatComposerLaneMove) private var laneMove
  @Environment(\.verticalSizeClass) private var verticalSizeClass
  let chatSummary: WorkChatSummaryRenderContext
  let contextMeter: WorkComposerContextMeterModel?
  var compactFirstOffer: WorkCompactFirstOffer? = nil
  @Binding var compactFirstChoice: Bool?
  let onCompactContext: () -> Void
  let sessionId: String
  let isPersonalChat: Bool
  let laneId: String
  let dictationTargetId: String
  let awaitingInputGate: Bool
  let composerPlaceholder: String
  let canCompose: Bool
  /// Files are not text: a blocking question leaves this true so the user can
  /// attach while answering. See `WorkComposerInputGate`.
  let canAttach: Bool
  let canSend: Bool
  let attachmentsAvailable: Bool
  let canUploadAttachments: Bool
  let sending: Bool
  let settingsMutationInFlight: Bool
  let codexFastModeOverride: Bool?
  let composerDraftRestore: WorkChatComposerDraftRestore?
  /// Key this chat's unsent text is persisted under, so leaving and coming back
  /// restores it (matching desktop). Empty disables persistence.
  let draftPersistenceKey: String
  let compact: Bool
  /// CTO session: the queue mode is filtered out of this composer's menu. See
  /// `workChatActiveSendCapability`.
  let liveRedirectOnlySends: Bool
  let showInterrupt: Bool
  let activeSendModesAvailable: Bool
  let queueAwareStopAvailable: Bool
  let interruptInFlight: Bool
  let onInterrupt: @MainActor (AgentChatStopMode) async -> Void
  let onOpenModelPicker: (() -> Void)?
  let onSelectRuntimeMode: ((String) -> Void)?
  let onSend: @MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode) async -> Bool
  var onSendWithCompaction: (@MainActor (String, [WorkChatInputAttachment], WorkActiveSendMode, Bool) async -> Bool)? = nil
  let onSent: () -> Void
  /// Pending thread comments will ride the next send, so an empty field may
  /// still send.
  var hasSendableThreadComments = false
  /// Asked BEFORE the field is emptied (a chat that continues on another
  /// machine asks where the message goes). False keeps the draft untouched
  /// and shows no failure, because nothing was sent.
  var sendGate: (@MainActor (String) async -> Bool)? = nil
  /// See `WorkChatSessionView.hostHasProviderProfiles`.
  var hostHasProviderProfiles = false

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.colorScheme) private var colorScheme
  @StateObject private var draftState = WorkChatComposerDraftState()
  @StateObject private var suggestionController = WorkComposerSuggestionController()
  @StateObject private var dictationCoordinator = DictationInsertionCoordinator()
  @State private var isDictating = false
  @State private var inputAttachments: [WorkChatInputAttachment] = []
  /// Set by a tap on an image or file pill; the tray opens that preview.
  @State private var attachmentPreviewRequest: UUID?
  @State private var presentedPicker: WorkComposerPicker?
  /// Collapsed composer: the keyboard is down and the card is one capsule —
  /// [⋯ menu] [one-line field] [send / stop]. It follows focus: the field
  /// losing focus folds the card, gaining it unfolds it to the full composer
  /// with its controls row. A view mode only — nothing is unstaged. The
  /// compact (CTO) composer keeps its own single-row layout and only folds on
  /// the swipe.
  @State private var composerCollapsed = true
  /// Refs restored from the persisted draft are adopted once, not on every
  /// re-render of the same key.
  @State private var restoredDraftKey = ""
  /// The key whose saved attachments are being brought back right now. The
  /// tray is not that draft's yet, so nothing may be persisted over it.
  @State private var restoringDraftKey: String?
  /// The newest `restoreDraftAttachments` run. A run that finishes after a
  /// newer one started (for the same chat, too) touches neither key above.
  @State private var restoreAttemptToken: UUID?
  /// Set when `unresolvedRestoreKey`'s restore brought a ref back that the
  /// host could not answer. While the tray still matches the restored set
  /// (`unresolvedRestoreSignature`), no autosave rewrites that stored entry:
  /// it is the copy that still names every slot. Any change to the tray, a
  /// send, or leaving the chat ends the hold.
  @State private var unresolvedRestoreKey: String?
  @State private var unresolvedRestoreSignature: String?
  @State private var stopMode: AgentChatStopMode = .stopAndClear
  @State private var stopHapticToken = 0
  @State private var activeSendMode: WorkActiveSendMode = .inline
  /// Set when a send came back unsent. Drives the one retry row above the
  /// field; cleared by the next attempt and by a chat switch.
  @State private var sendFailureNotice: String?
  /// Mode the failed send used, so Retry repeats that send rather than
  /// silently downgrading an interrupt to a staged message.
  @State private var lastSendMode: WorkActiveSendMode = .queue
  /// True while this composer is the one on screen. An inspect handoff with no
  /// session id (a viewer opened outside a chat) goes to the visible chat of
  /// its lane, and only that one.
  @State private var isOnScreen = false

  /// Answers one Live Inspect request against this draft. Nothing is sent:
  /// an insert appends its text block and attaches its picture (all or
  /// nothing), a remove takes back exactly what an insert added, and a
  /// replace swaps the picture for the marked-up one. The first matching
  /// composer claims the request and replies; see `LiveInspectComposerHandoff`.
  private func acceptLiveInspectHandoff(_ handoff: LiveInspectComposerHandoff) {
    let chatId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    let handoffChatId = handoff.sessionId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let matchesChat = !handoffChatId.isEmpty && handoffChatId == chatId
    let matchesVisibleLane = handoffChatId.isEmpty
      && isOnScreen
      && !laneId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && handoff.laneId == laneId
    guard matchesChat || matchesVisibleLane, handoff.claim() else { return }

    switch handoff.request {
    case .insert(let text, let image, let attachmentId):
      var next = inputAttachments
      next.removeAll { $0.filename == "attachment-limit" }
      if let image {
        guard attachmentsAvailable, !restoringThisDraft else { return handoff.reply(.attachmentsUnavailable) }
        guard next.count < workChatInputAttachmentLimit else { return handoff.reply(.attachmentLimit) }
        guard let attachment = liveInspectAttachment(image, id: attachmentId ?? UUID()) else {
          return handoff.reply(.attachmentsUnavailable)
        }
        next.append(attachment)
        inputAttachments = next
      }
      let block = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if !block.isEmpty {
        draftState.text = draftState.trimmedText.isEmpty ? block : draftState.text + "\n\n" + block
      }
      if composerCollapsed { applyFold(.expand) }
      handoff.reply(.attached)

    case .remove(let text, let attachmentId):
      if let attachmentId {
        inputAttachments.removeAll { $0.id == attachmentId }
      }
      if let block = text?.trimmingCharacters(in: .whitespacesAndNewlines), !block.isEmpty {
        draftState.text = liveInspectTextRemovingBlock(block, from: draftState.text)
      }
      handoff.reply(.removed)

    case .replaceImage(let replacing, let image, let attachmentId):
      guard attachmentsAvailable else { return handoff.reply(.attachmentsUnavailable) }
      var next = inputAttachments
      next.removeAll { $0.filename == "attachment-limit" }
      let index = next.firstIndex { $0.id == replacing }
      guard index != nil || next.count < workChatInputAttachmentLimit else {
        return handoff.reply(.attachmentLimit)
      }
      guard let attachment = liveInspectAttachment(image, id: attachmentId) else {
        return handoff.reply(.attachmentsUnavailable)
      }
      if let index {
        next[index] = attachment
      } else {
        next.append(attachment)
      }
      inputAttachments = next
      handoff.reply(.attached)
    }
  }

  private func liveInspectAttachment(_ image: UIImage, id: UUID) -> WorkChatInputAttachment? {
    workChatInputAttachment(from: image, filename: "inspect-\(id.uuidString.prefix(8)).jpg", id: id)
  }

  private var hasSendableDraftOrAttachment: Bool {
    draftState.hasSendableText || !workChatInputReadyAttachments(inputAttachments).isEmpty
      || hasSendableThreadComments
  }

  /// One capability lookup for the whole active-turn send affordance. See
  /// `WorkActiveSendCapability` for the table it mirrors, and
  /// `workChatActiveSendCapability` for the CTO's no-queue filter.
  private var activeSendCapability: WorkActiveSendCapability {
    workChatActiveSendCapability(
      provider: chatSummary.provider,
      liveRedirectOnly: liveRedirectOnlySends,
      runsInCloud: workChatCursorSessionRunsInCloud(
        provider: chatSummary.provider,
        cursorRuntime: chatSummary.cursorRuntime,
        cursorCloudAgentId: chatSummary.cursorCloudAgentId
      ),
      hostSupportsOpenCodeSteer: syncService.supportsOpenCodeInboxSteer,
      hostHasProviderProfiles: hostHasProviderProfiles
    )
    // A draft the live turn cannot carry (Cursor with attachments) is not
    // offered "Send during turn"; the default falls to "Send after turn".
    .withholdingInline(forAttachmentTypes: inputAttachmentTypes)
  }

  private var inputAttachmentTypes: [String] {
    inputAttachments.map { $0.kind.rawValue }
  }

  /// Why this draft cannot be sent during the turn, shown in the send hint.
  private var draftInlineBlockedReason: String? {
    guard showInterrupt else { return nil }
    return WorkActiveSendCapability.forProvider(chatSummary.provider)
      .inlineAttachmentBlockReason(attachmentTypes: inputAttachmentTypes)
  }

  /// Derived rather than stored, so switching providers can never leave a mode
  /// selected that the new provider cannot honor.
  private var effectiveActiveSendMode: WorkActiveSendMode {
    activeSendCapability.modes.contains(activeSendMode)
      ? activeSendMode
      : activeSendCapability.defaultMode
  }

  /// A single mode is not a choice: queue-only providers get the plain send
  /// button, matching the desktop composer.
  private var activeSendModePickerVisible: Bool {
    // A CTO Cursor draft with attachments is left with interrupt alone. It
    // still needs the split button: the plain button stages, which the CTO
    // turns into the inline send its attachments cannot take.
    activeSendModesAvailable
      && (activeSendCapability.modes.count > 1
        || (draftInlineBlockedReason != nil && !activeSendCapability.modes.contains(.queue)))
  }

  /// Where this chat's remembered send mode lives. Blank for the projectless
  /// "new chat" composers, which have no session to remember against.
  private var activeSendModeStorageKey: String {
    WorkActiveSendModeStore.chatKey(sessionId: sessionId)
  }

  /// Restores the remembered mode for this chat, falling back to the provider
  /// default when nothing is stored or the stored mode is one this provider
  /// cannot honor.
  private func restoreActiveSendMode() {
    let remembered = WorkActiveSendModeStore.load(activeSendModeStorageKey)
    activeSendMode = remembered.flatMap { mode in
      activeSendCapability.modes.contains(mode) ? mode : nil
    } ?? activeSendCapability.defaultMode
  }

  private var activeSendAgentLabel: String { activeSendCapability.agentLabel }

  private var activeSendInterruptContinues: Bool { activeSendCapability.interruptContinues }

  private func activeSendModeTitle(_ mode: WorkActiveSendMode) -> String {
    switch mode {
    case .queue: return "Send after turn"
    case .interrupt: return activeSendInterruptContinues ? "Interrupt & continue" : "Interrupt & send"
    case .inline: return "Send during turn"
    }
  }

  private func activeSendModeIcon(_ mode: WorkActiveSendMode) -> String {
    switch mode {
    case .queue: return "clock"
    case .interrupt: return "bolt.fill"
    case .inline: return "arrow.turn.down.right"
    }
  }

  private var draftsAvailable: Bool {
    !isPersonalChat && syncService.canInvokeRemoteAction("chat.listDrafts")
  }

  /// The fold is a gesture, not a control: a downward swipe anywhere on the
  /// card puts the keyboard away and folds the field to one line, and an upward
  /// swipe (or a tap into the field, or on the compact tray) brings both back.
  /// The old dedicated button cost the composer a whole row above the field,
  /// and a keyboard toolbar item cannot work here at all — a toolbar is scoped
  /// to the view that mounts it, and it disappears with the keyboard, which is
  /// exactly when the user needs the way back.
  private var foldState: WorkComposerFoldState {
    WorkComposerFoldState(collapsed: composerCollapsed, focused: draftState.isFocused)
  }

  /// Applies a fold intent. The height change rides one spring; the focus
  /// change is deliberately outside it, because the keyboard runs its own
  /// animation and driving it from here animates the fold twice.
  private func applyFold(_ intent: WorkComposerFoldIntent) {
    let next = workComposerFoldTransition(foldState, intent: intent, canCompose: canCompose)
    if next.collapsed != composerCollapsed {
      withAnimation(workComposerFoldAnimation) {
        composerCollapsed = next.collapsed
      }
    }
    if next.focused != draftState.isFocused {
      draftState.isFocused = next.focused
    }
  }

  /// Whether a big text paste may become a file here: the host must take the
  /// chunked file route, and personal chats are images-only.
  private var acceptsPastedFiles: Bool {
    canAttachNow
      && attachmentsAvailable
      && !isPersonalChat
      && syncService.supportsViewerRemoteAction(workChatFileAttachmentHostAction)
  }

  /// The folded one-line capsule. The CTO (compact) composer folds the same
  /// way now.
  private var showsFoldedCapsule: Bool {
    composerCollapsed
  }

  /// This chat's saved attachments are still coming back. The field may
  /// already show the saved text, but the tray is not the draft's yet.
  private var restoringThisDraft: Bool {
    restoringDraftKey != nil && restoringDraftKey == draftPersistenceKey
  }

  /// No send (or retry) while the draft restores: it would send the
  /// half-restored tray and write that over the saved draft.
  private var canSendNow: Bool {
    canSend && !restoringThisDraft
  }

  /// No new attachment while the draft restores: a tile staged now would be
  /// numbered against the empty tray, so its `[Image #k]` would collide with
  /// the saved text's, and it could push a saved slot past the limit.
  private var canAttachNow: Bool {
    canAttach && !restoringThisDraft
  }

  private var sendEnabled: Bool {
    workChatInputCanSend(
      text: draftState.text,
      attachments: inputAttachments,
      baseEnabled: canSendNow,
      canUploadAttachments: canUploadAttachments,
      hasSendableThreadComments: hasSendableThreadComments
    )
  }

  /// The composer's one send path, shared by the send button and the retry row.
  ///
  /// Order matters: the outgoing text and attachments are written to this
  /// chat's stored draft BEFORE the field and tray are emptied, and only
  /// released once the host confirms. A send that hangs or fails therefore
  /// leaves the message recoverable — leaving the chat mid-send used to discard
  /// it entirely.
  @MainActor
  private func performSend(mode: WorkActiveSendMode) {
    guard sendEnabled else { return }
    // The keyboard can hold an autocorrect it has not applied. Ending editing
    // applies it and publishes the text, so the send reads the final words.
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    if let sendGate {
      let text = draftState.text
      Task { @MainActor in
        guard await sendGate(text) else { return }
        sendNow(mode: mode)
      }
      return
    }
    sendNow(mode: mode)
  }

  @MainActor
  private func sendNow(mode: WorkActiveSendMode) {
    guard sendEnabled else { return }
    let key = draftPersistenceKey
    let pendingSend = draftState.beginPendingSend()
    let originalText = pendingSend.text
    let outgoingAttachments = workChatInputReadyAttachments(inputAttachments)
    let text = workChatOutgoingText(originalText, attachmentCount: outgoingAttachments.count)
    let restoredAttachments = inputAttachments
    // A send writes the tray it sends, so an unresolved restore's hold ends.
    clearUnresolvedRestoreHold()
    // The text was numbered against the whole tray; text and numbering go in
    // one write so a restore after a failed send renumbers correctly.
    workChatPersistComposerAttachments(
      outgoingAttachments,
      numberedAs: restoredAttachments,
      text: originalText,
      for: key
    )
    inputAttachments.removeAll()
    sendFailureNotice = nil
    lastSendMode = mode
    Task { @MainActor in
      let sent: Bool
      if let offer = compactFirstOffer, offer.isEligible(at: Date()), let onSendWithCompaction {
        let enabled = compactFirstChoice ?? (offer.mode == "always")
        compactFirstChoice = nil
        sent = await onSendWithCompaction(text, outgoingAttachments, mode, enabled)
      } else {
        sent = await onSend(text, outgoingAttachments, mode)
      }
      // Drops the stored draft only on a confirmed send; a failure keeps it, so
      // the composer copy below and the stored copy stay the same message.
      draftState.finishPendingSend(pendingSend, sent: sent)
      if sent {
        // The refs were consumed by the send; drop the upload tracking so a
        // later attachment can never reuse a sent message's ref.
        WorkComposerAttachmentUploads.shared.release(restoredAttachments.map(\.id))
        WorkImageAnnotationOriginals.shared.forget(restoredAttachments.map(\.id))
        onSent()
      } else {
        inputAttachments = restoredAttachments
        draftState.restoreUnsentText(originalText)
        sendFailureNotice = workChatAttachmentUploadTimedOutMessage
      }
    }
  }

  /// One plain sentence and a tap target, directly above the field the message
  /// was just restored into.
  @ViewBuilder
  private var sendFailureRow: some View {
    if let sendFailureNotice {
      Button {
        performSend(mode: lastSendMode)
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill")
            .font(.caption2)
          Text(sendFailureNotice)
            .font(.caption)
          Spacer(minLength: 0)
        }
        .foregroundStyle(ADEColor.danger)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          ADEColor.danger.opacity(0.12),
          in: RoundedRectangle(cornerRadius: 8, style: .continuous)
        )
      }
      .buttonStyle(.plain)
      .disabled(!canSendNow)
      .accessibilityIdentifier("Work.Chat.Composer.SendFailure")
      .accessibilityLabel(sendFailureNotice)
      .accessibilityHint("Sends this message again")
    }
  }

  private var attachmentTray: some View {
    WorkChatInputAttachmentTray(
      attachments: $inputAttachments,
      compact: composerCollapsed,
      onExpand: { applyFold(.expand) },
      chatSessionId: sessionId.isEmpty ? nil : sessionId,
      openRequest: $attachmentPreviewRequest,
      draftKey: draftPersistenceKey.isEmpty ? nil : draftPersistenceKey
    )
  }

  /// Text lines the field may grow to.
  ///
  /// Deliberately NOT tied to the fold: re-measuring the `UITextView` mid-fold
  /// re-lays the whole draft out on a background hop that lands outside the
  /// animation, which is what made a long draft fold in steps. The folded card
  /// clips the same measured field instead (`collapsed:` below).
  /// Fewer lines before the field scrolls in a short window, so a long
  /// draft never takes the thread's whole height.
  private var composerMaxLines: Int { verticalSizeClass == .compact ? 3 : 6 }

  /// The app's one prompt box (`ADEGlassComposerCard`): folded to
  /// [⋯][one-line field][send/stop], unfolded on focus to the field plus the
  /// model/access controls row. The CTO's composer is this same card.
  var body: some View {
    // Spacing 0: the pill carries its own gap, so a pill that is not yet
    // eligible (its timeline draws nothing) leaves no band above the card.
    VStack(alignment: .leading, spacing: 0) {
      // Compact first is a pill in the chat's one pill row above this box
      // (`composerBadgeChipRow`).
      if !isDictating, let pendingSettings = chatSummary.pendingSettings {
        WorkPendingSettingsChip(model: pendingSettings)
      }

      ADEGlassComposerCard(
        collapsed: showsFoldedCapsule,
        isDictating: isDictating,
        // No send-mode hint under the draft: the mode lives in "Stop and send
        // settings", and the line only took room from the prompt.
        hint: nil,
        onFold: applyFold,
        accessory: {
          sendFailureRow

          if !composerCollapsed {
            WorkComposerSuggestionStrip(controller: suggestionController)
              .animation(.smooth(duration: 0.16), value: suggestionController.isVisible)
          }

          attachmentTray
        },
        field: {
          WorkChatComposerTextField(
            draftState: draftState,
            controller: suggestionController,
            canCompose: canCompose,
            placeholder: composerPlaceholder,
            acceptsPastedImages: canCompose && attachmentsAvailable && !restoringThisDraft,
            onPasteImages: { images in
              workChatInputPasteImages(images, into: $inputAttachments)
            },
            attachments: $inputAttachments,
            acceptsPastedFiles: acceptsPastedFiles,
            onOpenAttachment: { attachmentPreviewRequest = $0 },
            maxLines: composerMaxLines,
            collapsed: composerCollapsed,
            onFoldSwipeDown: { applyFold(.collapse) }
          )
        },
        menu: {
          composerOverflowMenu()
        },
        controls: {
          // A side chat is fixed: read-only, on its main chat's model.
          if !chatSummary.isSideChat {
            WorkComposerChipStrip(
              chatSummary: chatSummary,
              settingsMutationInFlight: settingsMutationInFlight,
              codexFastModeOverride: codexFastModeOverride,
              onOpenModelPicker: onOpenModelPicker,
              onSelectRuntimeMode: onSelectRuntimeMode
            )
          }

          DictationRawUndoChip(coordinator: dictationCoordinator, draft: $draftState.text)

          if !isDictating, let machineName {
            WorkComposerMachineTag(name: machineName, onMove: laneMove?.open)
          }
        },
        trailing: {
          if !isDictating, let contextMeter {
            WorkComposerContextMeter(
              model: contextMeter,
              onCompact: contextMeter.compact == .ready ? onCompactContext : nil
            )
          }

          composerDictationControl

          if !isDictating {
            sendOrInterruptControls()
          }
        }
      )
    }
    .onAppear {
      configureSuggestionController()
    }
    #if DEBUG
    // Scroll-bench fixture: `-adeBenchFocusComposer` raises the keyboard once
    // the thread has settled, so the expanded composer can be captured.
    .task {
      guard ProcessInfo.processInfo.arguments.contains("-adeBenchFocusComposer") else { return }
      try? await Task.sleep(for: .milliseconds(3500))
      applyFold(.expand)
    }
    #endif
    // Bind before applying a restore: `bind` only seeds an empty field, so a
    // failed-send restore that runs first would be preserved either way, but
    // binding first keeps the persisted key correct for the very first autosave.
    .task(id: draftPersistenceKey) {
      stopMode = AgentChatStopMode(rawValue: UserDefaults.standard.string(forKey: "\(draftPersistenceKey).stopMode") ?? "")
        ?? WorkChatStopCapability.defaultMode
      restoreActiveSendMode()
      draftState.bind(persistenceKey: draftPersistenceKey)
    }
    .task(id: composerDraftRestore?.id) {
      draftState.applyRestore(composerDraftRestore)
    }
    // A keystroke in a chat on an ADE Cloud computer keeps that computer
    // awake (`SyncService.noteChatTyping`). Only a focused field counts: a
    // restored or seeded draft is not typing, and a chat left open sends nothing.
    .onReceive(draftState.$text.dropFirst()) { text in
      guard draftState.isFocused, !isPersonalChat, let composerChatSessionId,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
      syncService.noteChatTyping(sessionId: composerChatSessionId, modelId: chatSummary.currentModelId)
    }
    // A scene's button put a reply in this chat's prompt box. Never sent here.
    .onReceive(WorkSceneReplyCenter.replies) { request in
      guard request.sessionId == sessionId else { return }
      draftState.applySceneReply(request.text)
    }
    // Live Inspect's "Add to chat" (and its Undo, and Done's marked-up
    // picture) land here: this chat's composer answers when the handoff names
    // this chat, or when it names only this lane and this is the chat on screen.
    .onReceive(NotificationCenter.default.publisher(for: .liveInspectComposerHandoff)) { notification in
      guard let handoff = notification.object as? LiveInspectComposerHandoff else { return }
      acceptLiveInspectHandoff(handoff)
    }
    .onAppear { isOnScreen = true }
    .onDisappear { isOnScreen = false }
    // The 400ms autosave debounce can't survive a navigation pop; flush here so
    // backing out of a chat mid-sentence keeps the sentence.
    .onDisappear { draftState.flushDraft() }
    // A provider change is: the new runtime may have no inline channel at all,
    // so anything it cannot honor snaps back to that provider's default.
    .onChange(of: chatSummary.provider) { _, _ in
      if !activeSendCapability.modes.contains(activeSendMode) {
        activeSendMode = activeSendCapability.defaultMode
      }
      configureSuggestionController()
    }
    .onChange(of: laneId) { _, _ in configureSuggestionController() }
    .onChange(of: chatSummary.offersSideChat) { _, _ in configureSuggestionController() }
    // Focus goes back to the composer field only when it is actually editable.
    // While a question is open the field is locked, so pushing focus there would
    // raise a keyboard over a field that rejects every keystroke; the tray and
    // the question card keep the screen instead.
    .workChatAttachmentPicker(
      isPresented: $presentedPicker.isPresenting(.photos),
      attachments: $inputAttachments,
      onDismiss: { applyFold(.expand) }
    )
    .workChatFileAttachmentPickers(
      presentedPicker: $presentedPicker,
      attachments: $inputAttachments,
      onDismiss: { applyFold(.expand) }
    )
    // Typing is the escape from the collapsed state, so it is never a mode the
    // user has to work out how to leave.
    .onChange(of: draftState.isFocused) { _, focused in
      // The full composer is the keyboard-up state; putting the keyboard away
      // (a scroll, a sheet, the swipe) folds it back to the capsule.
      let collapsed = !focused
      guard collapsed != composerCollapsed else { return }
      withAnimation(workComposerFoldAnimation) { composerCollapsed = collapsed }
    }
    // Stage every ready attachment on the host the moment it lands, then persist
    // the refs. Uploading on attach is what makes the draft persistable (refs,
    // not bytes) and what lets the send button stay live while bytes are still
    // moving.
    .task(id: attachmentSignature) {
      beginAttachmentUploads()
      // Persist now, before any upload lands: a new tile keeps its place and
      // id on disk (as cached bytes) even if the app dies mid-upload. The
      // write below swaps in the host ref under the same id.
      persistDraftAttachments(for: draftPersistenceKey)
      for attachment in inputAttachments where attachment.isReady && attachment.hostRef == nil {
        _ = await WorkComposerAttachmentUploads.shared.resolve(attachment.id)
      }
      guard !Task.isCancelled else { return }
      persistDraftAttachments(for: draftPersistenceKey)
    }
    .task(id: draftPersistenceKey) {
      // A failure notice belongs to the chat it happened in.
      sendFailureNotice = nil
      await restoreDraftAttachments()
    }
    // A navigation pop beats the upload wait above; write what is known now so
    // backing out mid-upload still keeps the attachment.
    .onDisappear { persistDraftAttachments(for: draftPersistenceKey) }
  }

  /// Changes when an attachment is added, removed, or finishes preparing —
  /// the three moments an upload or a re-persist is owed.
  private var attachmentSignature: String { workChatAttachmentSignature(inputAttachments) }

  private var composerChatSessionId: String? {
    sessionId.isEmpty ? nil : sessionId
  }

  @MainActor
  private func beginAttachmentUploads() {
    guard canUploadAttachments else { return }
    // No live link to upload to: the send carries the bytes to the account.
    if let composerChatSessionId, syncService.chatSendsThroughCloudAccount(sessionId: composerChatSessionId) { return }
    for attachment in inputAttachments where attachment.isReady && attachment.hostRef == nil {
      WorkComposerAttachmentUploads.shared.begin(
        attachment,
        syncService: syncService,
        chatSessionId: composerChatSessionId,
        projectId: nil,
        projectRootPath: nil
      )
    }
  }

  /// Writes refs for everything the host already holds, and bytes (to the
  /// purgeable cache) only for what it does not — the offline leg.
  ///
  /// Skipped while a send for this key is still in flight: the send already
  /// wrote the outgoing set and then emptied the tray, so running this again
  /// would persist that emptiness over the very payload the user must get back
  /// if the send never confirms.
  ///
  /// Also skipped while the tray does not hold `key`'s draft yet (before its
  /// restore ran, or while it is still running): persisting the empty tray of
  /// a freshly mounted composer would wipe the very draft about to come back.
  /// And skipped while an unresolved restore's hold stands for `key`
  /// (`unresolvedRestoreHolds`): the stored entry still names the slots the
  /// host could not answer, and rewriting it from the tray would drop them.
  ///
  /// The text goes in the same write when this composer's text is `key`'s.
  @MainActor
  private func persistDraftAttachments(for key: String) {
    guard !draftState.isSendInFlight(for: key),
          restoredDraftKey == key,
          restoringDraftKey != key,
          !unresolvedRestoreHolds(for: key) else { return }
    // The one place annotation originals are dropped (besides a confirmed
    // send): this chat's originals whose image is no longer staged here.
    // Behind the same guards, so an unconfirmed send's emptied tray does not
    // cost its images their revert; scoped to `key`, so another chat's
    // originals are never touched.
    WorkImageAnnotationOriginals.shared.retain(only: Set(inputAttachments.map(\.id)), forOwner: key)
    workChatPersistComposerAttachments(
      inputAttachments,
      text: draftState.boundPersistenceKey == key ? draftState.text : nil,
      for: key
    )
  }

  /// Restores the staged attachments for this chat one slot at a time, in the
  /// order they were staged and under the ids they had: each slot from its
  /// host ref, or from its own cached bytes when that one ref is gone, or as a
  /// ref-only tile when the host could not be reached. Tokens in the text
  /// follow (`[Image #k]` is renumbered around a slot saved nowhere), and the
  /// result is written back at once so the stored text and numbering agree
  /// again — unless a ref went unresolved, when the stored entry is left
  /// exactly as it was for the host to answer next time.
  ///
  /// A cancelled restore (the key changed, the view went away) touches
  /// nothing: the stored entry stays whole and the next run starts over.
  @MainActor
  private func restoreDraftAttachments() async {
    let key = draftPersistenceKey
    guard restoredDraftKey != key else { return }
    let attemptToken = UUID()
    restoreAttemptToken = attemptToken
    let previousKey = restoredDraftKey
    if !previousKey.isEmpty, previousKey != key {
      // The visible attachments belong to the chat we just left. Flush them
      // under that key and clear, exactly as `bind` does for the text. Not the
      // text: the field may already show the new chat's.
      if !draftState.isSendInFlight(for: previousKey),
         restoringDraftKey != previousKey,
         !unresolvedRestoreHolds(for: previousKey) {
        workChatPersistComposerAttachments(inputAttachments, for: previousKey)
      }
      // Keep upload entries alive across navigation. Cancelling this local
      // Task does not abort the host's chunked command, so releasing here
      // would let the restored draft start a duplicate upload under the same
      // bytes. The persisted id lets the next composer reuse the entry; the
      // bounded tracker drops old entries when it reaches its cap.
      inputAttachments = []
    }
    // A hold belongs to the tray that was restored; this tray is another.
    clearUnresolvedRestoreHold()
    // Any older run is superseded by this one's token and will not clear its
    // own marker, so this run drops it once the old tray is flushed.
    restoringDraftKey = nil
    restoredDraftKey = key
    guard !key.isEmpty, inputAttachments.isEmpty,
          let entry = WorkComposerDraftStore.loadEntry(key),
          !entry.attachments.isEmpty || !entry.localFiles.isEmpty || !entry.attachmentOrder.isEmpty
    else { return }
    restoringDraftKey = key
    let service = syncService
    let chatSessionId = composerChatSessionId
    let owner = entry.attachmentOwner
    let restore: WorkChatDraftAttachmentRestore
    do {
      restore = try await workChatRestoreDraftAttachments(entry, for: key) { ref, id in
        try await workChatInputAttachment(
          fromRef: ref,
          id: id,
          syncService: service,
          chatSessionId: chatSessionId,
          projectId: owner?.projectId,
          projectRootPath: owner?.rootPath
        )
      }
    } catch {
      // Only cancellation reaches here. Mark `key` as never restored (not
      // `previousKey`: that tray was already flushed and cleared, and naming
      // it again would flush the empty tray over its draft), so no autosave
      // can write over the stored entry and the next run restores it again.
      abandonDraftRestore(key, attemptToken: attemptToken)
      return
    }
    // A newer run owns the keys and the tray now.
    guard restoreAttemptToken == attemptToken else { return }
    if restoringDraftKey == key { restoringDraftKey = nil }
    guard !Task.isCancelled else {
      abandonDraftRestore(key, attemptToken: attemptToken)
      return
    }
    guard draftPersistenceKey == key, restoredDraftKey == key else { return }
    // Attaching is off while the restore runs (`canAttachNow`), so `current`
    // is normally empty. Anything that still arrived stays, after the
    // restored tiles; past the limit, the newest arrivals give way to the
    // saved slots and the limit notice says so, rather than dropping either
    // silently.
    let current = inputAttachments.filter { !workChatInputAttachmentIsLimitNotice($0) }
    let currentIds = Set(current.map(\.id))
    let combined = restore.attachments.filter { !currentIds.contains($0.id) } + current
    var merged = Array(combined.prefix(workChatInputAttachmentLimit))
    if combined.count > workChatInputAttachmentLimit {
      merged.append(WorkChatInputAttachment(
        filename: "attachment-limit",
        state: .failed("You can attach up to \(workChatInputAttachmentLimit) attachments at a time.")
      ))
    }
    // The saved text was numbered against the saved slots. If the field does
    // not hold it yet, the store's copy is renumbered and `bind` picks it up.
    // A field that gained tiles meanwhile also holds their tokens, numbered
    // against a different tray; renumbering by the saved numbering would move
    // those onto saved slots, so that text is left exactly as written.
    let textIsBound = draftState.boundPersistenceKey == key
    let previousText = textIsBound ? draftState.text : entry.text
    let renumbered: String
    if textIsBound {
      renumbered = current.isEmpty ? restore.renumberedText(draftState.text, against: merged) : draftState.text
      if renumbered != draftState.text {
        draftState.text = renumbered
      }
    } else {
      renumbered = restore.renumberedText(entry.text, against: merged)
    }
    if merged.map(\.id) != inputAttachments.map(\.id) {
      inputAttachments = merged
    }
    // An unresolved ref came back as a ref-only tile, so the tray still names
    // every saved slot; but the stored entry is the copy that must survive,
    // so it is not rewritten from a restore that could not reach the host,
    // now or by the autosave the new tray signature starts. Exception: when a
    // cache-only slot was dropped and the text was renumbered, save the
    // renumbered text with its matching ordinal map and the preserved ref-only
    // tiles in one write, so the text autosave cannot pair new ordinals with
    // the stale map on the next reopen.
    if restore.hasUnresolvedRefs {
      unresolvedRestoreKey = key
      unresolvedRestoreSignature = workChatAttachmentSignature(merged)
      if (renumbered != entry.text || renumbered != previousText), !draftState.isSendInFlight(for: key) {
        workChatPersistComposerAttachments(
          merged,
          text: renumbered,
          owner: entry.attachmentOwner,
          for: key
        )
      }
      return
    }
    guard !draftState.isSendInFlight(for: key) else { return }
    workChatPersistComposerAttachments(merged, text: renumbered, owner: entry.attachmentOwner, for: key)
  }

  /// Whether `key`'s stored entry must not be rewritten from the tray yet:
  /// an unresolved restore for `key` is on screen and the tray is still
  /// exactly what it brought back. The first change to the tray ends the
  /// hold, and that change is persisted as usual.
  @MainActor
  private func unresolvedRestoreHolds(for key: String) -> Bool {
    guard let holdKey = unresolvedRestoreKey, holdKey == key else { return false }
    if workChatAttachmentSignature(inputAttachments) == unresolvedRestoreSignature { return true }
    clearUnresolvedRestoreHold()
    return false
  }

  @MainActor
  private func clearUnresolvedRestoreHold() {
    unresolvedRestoreKey = nil
    unresolvedRestoreSignature = nil
  }

  @MainActor
  private func abandonDraftRestore(_ key: String, attemptToken: UUID) {
    // A late cancelled run must not undo a newer run for the same key.
    guard restoreAttemptToken == attemptToken else { return }
    if restoringDraftKey == key { restoringDraftKey = nil }
    if restoredDraftKey == key { restoredDraftKey = "" }
  }

  private func composerOverflowMenu() -> some View {
    WorkComposerOverflowButton(
      presentedPicker: $presentedPicker,
      draft: $draftState.text,
      attachments: $inputAttachments,
      canCompose: canCompose && !settingsMutationInFlight,
      canAttach: canAttachNow && !settingsMutationInFlight,
      attachHint: workChatComposerAttachHint(canCompose: canCompose, canAttach: canAttachNow),
      attachmentsAvailable: attachmentsAvailable,
      onDictate: { dictationCoordinator.requestStart() },
      draftsAvailable: draftsAvailable,
      scheduleAvailable: syncService.canInvokeRemoteAction("chat.createDraft"),
      scope: WorkDraftScope(chatSessionId: sessionId),
      provider: chatSummary.provider,
      modelId: chatSummary.currentModelId,
      // The render context already carries this: its `runtimeMode` is
      // `workInitialRuntimeMode` of the summary it was built from.
      runtimeMode: chatSummary.runtimeMode,
      extraMenuContent: AnyView(composerExtraMenuContent)
    )
  }

  @ViewBuilder
  private var composerExtraMenuContent: some View {
    stopAndSendSettingsMenu
    if onAttachIssue != nil || onAttachGitHubIssue != nil {
      Section("Issue context") {
        if let onAttachIssue {
          Button(action: onAttachIssue.run) {
            Label("Linear issue…", systemImage: "circle.dashed")
          }
        }
        if let onAttachGitHubIssue {
          Button(action: onAttachGitHubIssue.run) {
            Label("GitHub issue…", systemImage: "smallcircle.filled.circle")
          }
        }
      }
    }
  }

  /// Mirrors `providerSupportsStopModeChoice` on desktop: every provider gets
  /// the choice menu, which disables what that provider cannot honour and says
  /// why (`WorkChatStopCapability.unsupportedReason`). Host-gated on
  /// `chat.interruptWithQueueMode`, since an older brain only knows one stop.
  private var queueAwareStop: Bool {
    !chatSummary.provider.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && queueAwareStopAvailable
  }

  private var stopJobCount: Int { chatSummary.activeBackgroundTaskCount ?? 0 }

  /// This chat's spawned chats that are working now, read off the summary
  /// cache the Work list fills. The child-chat Stop choices appear only while
  /// there is one to stop, and only on a host that knows them: an older host
  /// reads an unknown mode as the default and would leave the children running.
  /// Child-chat stop modes shipped with `chat.restartSession`.
  private var activeChildChatCount: Int {
    let parentId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !parentId.isEmpty, syncService.supportsRemoteAction("chat.restartSession") else { return 0 }
    return syncService.chatSummaryCache.values.reduce(into: 0) { count, summary in
      if summary.orchestrationParentSessionId == parentId && summary.status == "active" { count += 1 }
    }
  }

  /// The mode one tap of Stop uses: the remembered choice, unless this chat
  /// cannot honour it right now (desktop `effectiveStopMode`).
  private var effectiveStopMode: AgentChatStopMode {
    guard queueAwareStop else { return .stopAndClear }
    return WorkChatStopCapability.effectiveMode(
      stopMode,
      provider: chatSummary.provider,
      childChatCount: activeChildChatCount
    )
  }

  /// Send modes this chat can choose between. A single mode is still listed
  /// (checked), so the submenu always says what a send during a turn does.
  private var stopAndSendSettingsSendModes: [WorkActiveSendMode] {
    activeSendModePickerVisible ? activeSendCapability.modes : [effectiveActiveSendMode]
  }

  /// Stop modes this chat lists: the full table (child-chat modes only while a
  /// child chat is working) when the host takes a stop mode, otherwise the one
  /// plain stop. Modes the provider cannot honour stay listed, disabled.
  private var stopAndSendSettingsStopModes: [AgentChatStopMode] {
    queueAwareStop ? WorkChatStopCapability.visibleModes(childChatCount: activeChildChatCount) : [.stopAndClear]
  }

  private var stopAndSendSettingsCurrentStopMode: AgentChatStopMode {
    effectiveStopMode
  }

  /// The last thing in the "⋯" menu, active turn or not: one "Stop and send
  /// settings" submenu holding a Send and a Stop submenu. Each lists only the
  /// modes this chat supports (the same capability gates the send and stop
  /// buttons use) with a checkmark on the current choice. Model and access are
  /// not here — they live in the expanded composer's controls row.
  ///
  /// The overflow menu opens upward from the composer and iOS lays menu items
  /// out nearest-first, so leading this content puts it at the menu's bottom.
  @ViewBuilder
  private var stopAndSendSettingsMenu: some View {
    Section {
      ADEMenu {
        // Written bottom-up: the menu opens upward from the composer and iOS
        // lays items out nearest-first, so this reads Send, then Stop, each
        // listing its modes in table order.
        // Buttons, not a Picker: a mode the provider cannot honour is listed
        // disabled with the reason under it, as on desktop.
        ADEMenu {
          let current = stopAndSendSettingsCurrentStopMode
          let childCount = activeChildChatCount
          ForEach(stopAndSendSettingsStopModes.reversed(), id: \.self) { mode in
            let copy = WorkChatStopCapability.copy(mode: mode, jobCount: stopJobCount, childChatCount: childCount)
            let reason = WorkChatStopCapability.unsupportedReason(provider: chatSummary.provider, mode: mode)
            Button {
              if queueAwareStop { rememberStopMode(mode) }
            } label: {
              Label {
                Text(copy.title)
                if let reason { Text(reason) }
              } icon: {
                Image(systemName: mode == current ? "checkmark" : WorkChatStopCapability.systemImage(for: mode))
              }
            }
            .disabled(queueAwareStop && reason != nil)
          }
        } label: {
          Label("Stop", systemImage: "stop.circle")
        }
        .accessibilityIdentifier("Work.Chat.Composer.StopSettings")

        Picker(selection: Binding(
          get: { effectiveActiveSendMode },
          set: { mode in
            activeSendMode = mode
            WorkActiveSendModeStore.save(mode, for: activeSendModeStorageKey)
          }
        )) {
          ForEach(stopAndSendSettingsSendModes.reversed(), id: \.self) { mode in
            Label(activeSendModeTitle(mode), systemImage: activeSendModeIcon(mode)).tag(mode)
          }
        } label: {
          Label("Send", systemImage: "paperplane")
        }
        .pickerStyle(.menu)
        .accessibilityIdentifier("Work.Chat.Composer.SendSettings")
      } label: {
        Label("Stop and send settings", systemImage: "slider.horizontal.3")
      }
      .accessibilityIdentifier("Work.Chat.Composer.StopAndSendSettings")
    }
  }

  private func rememberStopMode(_ mode: AgentChatStopMode) {
    stopMode = mode
    UserDefaults.standard.set(mode.rawValue, forKey: "\(draftPersistenceKey).stopMode")
  }

  private var composerDictationControl: some View {
    DictationMicButton(
      draft: $draftState.text,
      coordinator: dictationCoordinator,
      targetId: dictationTargetId,
      showsIdleButton: false,
      onRecordingChange: { isDictating = $0 }
    )
    .frame(maxWidth: isDictating ? .infinity : nil)
  }

  @ViewBuilder
  private func sendOrInterruptControls() -> some View {
    if showInterrupt {
      if hasSendableDraftOrAttachment {
        stopButton()
        if activeSendModePickerVisible {
          activeTurnSendButton()
        } else {
          WorkChatComposerSendButton(
            draftState: draftState,
            attachments: $inputAttachments,
            canSend: canSendNow,
            canUploadAttachments: canUploadAttachments,
            sending: sending,
            accessibilityLabelText: "Stage message",
            hasSendableThreadComments: hasSendableThreadComments,
            action: { performSend(mode: .queue) }
          )
        }
      } else {
        stopButton()
      }
    } else {
      WorkChatComposerSendButton(
        draftState: draftState,
        attachments: $inputAttachments,
        canSend: canSendNow,
        canUploadAttachments: canUploadAttachments,
        sending: sending,
        hasSendableThreadComments: hasSendableThreadComments,
        action: { performSend(mode: .queue) }
      )
    }
  }

  /// The send button during a turn: its glyph says which mode it will use.
  /// The mode itself is chosen in the "⋯" menu's "Stop and send settings".
  private func activeTurnSendButton() -> some View {
    WorkChatComposerSendButton(
      draftState: draftState,
      attachments: $inputAttachments,
      canSend: canSendNow,
      canUploadAttachments: canUploadAttachments,
      sending: sending,
      accessibilityLabelText: activeSendModeTitle(effectiveActiveSendMode),
      systemImageName: activeSendModeIcon(effectiveActiveSendMode),
      hasSendableThreadComments: hasSendableThreadComments,
      action: { performSend(mode: effectiveActiveSendMode) }
    )
  }

  private func configureSuggestionController() {
    suggestionController.provider = chatSummary.provider
    suggestionController.offersSideChat = chatSummary.offersSideChat
    suggestionController.laneId = laneId.isEmpty ? nil : laneId
    suggestionController.syncService = syncService
    suggestionController.sessionId = sessionId.isEmpty ? nil : sessionId
  }

  /// Red stop circle, the desktop's colour
  /// (`border-red-500/25 bg-red-500/[0.08] text-red-400`). One tap stops with
  /// the remembered mode; the mode is chosen in the "⋯" menu's "Stop and send
  /// settings".
  @ViewBuilder
  private func stopButton() -> some View {
    let mode: AgentChatStopMode = effectiveStopMode
    let title = queueAwareStop
      ? WorkChatStopCapability.copy(mode: mode, jobCount: stopJobCount, childChatCount: activeChildChatCount).title
      : (interruptInFlight ? "Interrupting turn" : "Stop turn")
    Button {
      stopHapticToken &+= 1
      Task { await onInterrupt(mode) }
    } label: {
      ZStack {
        if interruptInFlight {
          ProgressView()
            .controlSize(.mini)
            .tint(ADEColor.danger)
        } else {
          Image(systemName: "stop.fill")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(ADEColor.danger)
        }
      }
      .frame(width: 32, height: 32)
      .background(ADEColor.danger.opacity(0.14), in: Circle())
      .overlay(Circle().stroke(ADEColor.danger.opacity(0.35), lineWidth: 1))
      .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .disabled(interruptInFlight)
    .accessibilityLabel(title)
    .sensoryFeedback(.impact(weight: .medium), trigger: stopHapticToken)
    .adeInspectable(
      "Work.Chat.Composer.StopButton",
      metadata: [
        "label": title,
        "role": "button"
      ]
    )
  }
}

private struct WorkSubagentTakeoverBanner: View {
  let parentTitle: String?
  let takeOverEnabled: Bool
  let keepReportingEnabled: Bool
  let onTakeOver: @MainActor () async -> Void
  let onKeepReporting: @MainActor () async -> Void

  private var line: String {
    if let named = parentTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !named.isEmpty {
      return "This chat reports back to \"\(named)\". Take it over?"
    }
    return "This chat reports back to its parent. Take it over?"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Take over this chat?")
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
      Text(line)
        .font(.caption)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 8) {
        Button {
          Task { await onTakeOver() }
        } label: {
          Text("Take over")
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .disabled(!takeOverEnabled)
        Button {
          Task { await onKeepReporting() }
        } label: {
          Text("Keep reporting")
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
        .buttonStyle(.bordered)
        .disabled(!keepReportingEnabled)
        Spacer(minLength: 0)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(ADEColor.accent.opacity(0.08))
    )
    .accessibilityElement(children: .contain)
  }
}

private struct WorkSubagentLineageBreadcrumb: View {
  let parentTitle: String?
  let onOpen: () -> Void

  private var sourceLabel: String {
    let trimmed = parentTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? "another chat" : trimmed
  }

  var body: some View {
    Button(action: onOpen) {
      HStack(spacing: 8) {
        Image(systemName: "arrow.turn.up.left")
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.accent)

        VStack(alignment: .leading, spacing: 1) {
          Text("Started by")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.accent)
          Text(sourceLabel)
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(1)
            .truncationMode(.tail)
        }

        Spacer(minLength: 4)

        Image(systemName: "chevron.right")
          .font(.caption2.weight(.bold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .background(ADEColor.cardBackground.opacity(0.62), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .stroke(ADEColor.accent.opacity(0.18), lineWidth: 1)
      )
      .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Started by \(sourceLabel)")
    .accessibilityHint("Opens the chat that started this one.")
  }
}

private struct WorkQueueRecoveryBanner: View {
  let recovery: WorkQueueRecoveryModel
  let restoring: Bool
  let enabled: Bool
  let onRestore: @MainActor () async -> Void

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: "arrow.uturn.backward.circle.fill")
        .font(.body)
        .foregroundStyle(ADEColor.warning)

      Text("\(recovery.messageCount) queued message\(recovery.messageCount == 1 ? "" : "s") cancelled")
        .font(.caption)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)

      Spacer(minLength: 4)

      Button {
        Task { await onRestore() }
      } label: {
        Group {
          if restoring {
            ProgressView()
              .controlSize(.small)
          } else {
            Text("Undo")
              .font(.caption.weight(.semibold))
          }
        }
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .foregroundStyle(ADEColor.accent)
      .disabled(!enabled)
      .accessibilityLabel(
        restoring
          ? "Restoring cancelled queue"
          : (enabled ? "Undo queue cancellation" : "Queue restoration unavailable")
      )
      .accessibilityHint("Restores the cancelled messages to Claude’s queue")
    }
    .padding(.leading, 12)
    .padding(.trailing, 4)
    .background(ADEColor.warning.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(ADEColor.warning.opacity(0.18), lineWidth: 1)
    }
  }
}

struct WorkChatComposerDraftRestore: Equatable, Identifiable {
  let id: UUID
  let text: String
  let replacesExistingDraft: Bool

  init(
    text: String,
    id: UUID = UUID(),
    replacesExistingDraft: Bool = false
  ) {
    self.id = id
    self.text = text
    self.replacesExistingDraft = replacesExistingDraft
  }
}

/// One send's claim on a composer's persisted draft.
///
/// Queued steering lets a second message leave the composer while the first is
/// still unconfirmed, so "there is a send in flight for this key" is not enough
/// to decide who may clear the stored text and attachments. The token names the
/// individual send; `finishPendingSend` only releases the store when the token
/// that settled is the newest one for its key.
///
/// `token` is nil when the composer had no persistence key at send time — that
/// send stored nothing, so it has nothing to release.
struct WorkChatComposerPendingSend: Equatable {
  let token: UUID?
  let key: String
  let text: String
}

final class WorkChatComposerDraftState: ObservableObject {
  @Published var text = "" {
    didSet {
      guard text != oldValue else { return }
      scheduleAutosave()
    }
  }
  @Published var isFocused = false
  private var appliedRestoreId: UUID?
  private var lastSceneReply: String?
  /// Surface this composer's draft is persisted under. Empty means "don't
  /// persist" (the key is unresolved), which is the safe default.
  private var persistenceKey = ""
  /// The draft key the visible text belongs to. An attachment write that also
  /// carries the text checks this first, so it never stores one chat's text
  /// under another chat's key.
  var boundPersistenceKey: String { persistenceKey }
  private var autosaveTask: Task<Void, Never>?
  /// Sends that have left the composer but have not been confirmed by the host
  /// yet, oldest first. While a key appears here the stored draft belongs to a
  /// send — autosave must not overwrite it with the emptied field.
  ///
  /// This is a list rather than one key because queued steering lets the
  /// composer accept a second message while the first is still unconfirmed.
  /// Both sends would otherwise share one marker, and whichever settled first
  /// would clear the other's persisted text and attachments.
  private var pendingSends: [WorkChatComposerPendingSend] = []

  /// True while any send still owns this composer's stored draft.
  private var hasPendingSendForCurrentKey: Bool {
    !persistenceKey.isEmpty && pendingSends.contains { $0.key == persistenceKey }
  }

  var trimmedText: String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Point this composer at a chat's stored draft. The composer view is reused
  /// across session switches, so the outgoing chat's text is flushed under its
  /// own key before the new one is loaded — otherwise switching chats would
  /// either lose a draft or write it into the wrong conversation.
  @MainActor
  func bind(persistenceKey key: String) {
    guard persistenceKey != key else { return }
    // A blank previous key means this is the first bind of a freshly mounted
    // composer; anything else is the view being reused for a different chat.
    let isFirstBind = persistenceKey.isEmpty
    flushDraft()
    persistenceKey = key
    lastSceneReply = nil
    let stored = key.isEmpty ? "" : WorkComposerDraftStore.load(key)

    guard !isFirstBind else {
      // First mount: whatever is already in the field wins. A failed send
      // restores its text here, and that is fresher than anything on disk.
      guard trimmedText.isEmpty, !stored.isEmpty else { return }
      text = stored
      return
    }

    // Session switch: the visible text belongs to the chat we just left, and it
    // has already been flushed under that chat's key. It must NOT survive into
    // this one — leaving it would show one conversation's draft in another,
    // autosave it over the destination's own stored draft on the next
    // keystroke, and put the wrong message one tap from being sent.
    if text != stored {
      text = stored
    }
  }

  /// Write the draft now, cancelling any pending debounce. Called when the chat
  /// is torn down — the case the debounce would otherwise miss.
  @MainActor
  func flushDraft() {
    autosaveTask?.cancel()
    autosaveTask = nil
    guard !persistenceKey.isEmpty, !hasPendingSendForCurrentKey else { return }
    WorkComposerDraftStore.save(text, for: persistenceKey)
  }

  /// Keystroke debounce: each edit restarts the timer, so a burst of typing
  /// costs one write instead of one per character.
  private func scheduleAutosave() {
    // Only the key whose send is unconfirmed stands down; another chat's
    // composer must keep autosaving normally.
    guard !persistenceKey.isEmpty, !hasPendingSendForCurrentKey else { return }
    autosaveTask?.cancel()
    let key = persistenceKey
    let value = text
    autosaveTask = Task { @MainActor in
      try? await Task.sleep(for: workDraftAutosaveDebounce)
      guard !Task.isCancelled else { return }
      WorkComposerDraftStore.save(value, for: key)
    }
  }

  var hasSendableText: Bool {
    !trimmedText.isEmpty
  }

  /// Takes the text out of the field and hands ownership of the stored draft to
  /// the send.
  ///
  /// The stored copy is deliberately NOT dropped here. A send can hang (an
  /// attachment upload that never lands, a host that never answers) or fail,
  /// and clearing at tap time meant leaving the chat in that window destroyed
  /// the message — text and attachments — with nothing on screen to show for
  /// it. It is dropped in `finishPendingSend(sent:)` once the host has actually
  /// taken the message. The cost is the reverse case: a force-quit between the
  /// host accepting and this returning restores an already-sent message as a
  /// draft, which is what `SyncRequestTimeout.chatSendMessage` already tells
  /// the user to check the transcript for.
  func beginPendingSend() -> WorkChatComposerPendingSend {
    let value = trimmedText
    isFocused = false
    // The pick goes out with this message; the next draft starts with none.
    lastSceneReply = nil
    autosaveTask?.cancel()
    autosaveTask = nil
    var issued = WorkChatComposerPendingSend(token: nil, key: "", text: value)
    if !persistenceKey.isEmpty {
      issued = WorkChatComposerPendingSend(token: UUID(), key: persistenceKey, text: value)
      pendingSends.append(issued)
      WorkComposerDraftStore.save(value, for: persistenceKey)
    }
    text = ""
    return issued
  }

  /// Releases the stored draft back to the composer — dropping it when the host
  /// took the message, keeping it when it did not.
  func finishPendingSend(_ send: WorkChatComposerPendingSend, sent: Bool) {
    guard let token = send.token,
          let index = pendingSends.firstIndex(where: { $0.token == token })
    else { return }
    let key = pendingSends[index].key
    // Only the newest send for a key owns that key's stored payload. An older
    // send settling first must leave the newer one's text and attachments
    // alone — clearing them is exactly how a back-to-back send used to lose the
    // second message when the first one confirmed.
    let ownsStoredDraft = !pendingSends[(index + 1)...].contains { $0.key == key }
    pendingSends.remove(at: index)
    guard ownsStoredDraft, sent else { return }
    WorkComposerDraftStore.clear(key)
    // Anything typed while the send was in flight was held out of the store by
    // the guard above; write it now that the key is free again.
    if key == persistenceKey, !hasPendingSendForCurrentKey, !trimmedText.isEmpty {
      WorkComposerDraftStore.save(text, for: persistenceKey)
    }
  }

  /// Whether an unconfirmed send owns this key's stored draft.
  func isSendInFlight(for key: String) -> Bool {
    !key.isEmpty && pendingSends.contains { $0.key == key }
  }

  func restoreUnsentText(_ value: String) {
    let currentDraft = trimmedText
    if currentDraft != value {
      if currentDraft.isEmpty {
        text = value
      } else {
        text = "\(value)\n\(text)"
      }
    }
    isFocused = true
  }

  /// A reply a scene offered. It joins the draft and is never sent: the reader
  /// can add to it. Picking another option swaps the earlier pick for the new
  /// one, and anything the reader typed stays (desktop: `handleSceneReply`).
  func applySceneReply(_ reply: String) {
    let previous = lastSceneReply
    lastSceneReply = reply
    // The pick was added at the end, so look for it from the end.
    if let previous, let range = text.range(of: previous, options: .backwards) {
      text.replaceSubrange(range, with: reply)
    } else if trimmedText.isEmpty {
      text = reply
    } else {
      text += (text.hasSuffix("\n") ? "" : "\n") + reply
    }
  }

  func applyRestore(_ restore: WorkChatComposerDraftRestore?) {
    guard let restore, appliedRestoreId != restore.id else { return }
    appliedRestoreId = restore.id
    if restore.replacesExistingDraft {
      text = restore.text
      isFocused = true
    } else {
      restoreUnsentText(restore.text)
    }
  }
}

private struct WorkChatComposerTextField: View {
  @ObservedObject var draftState: WorkChatComposerDraftState
  @ObservedObject var controller: WorkComposerSuggestionController
  let canCompose: Bool
  let placeholder: String
  var acceptsPastedImages = true
  var onPasteImages: (([UIImage]) -> Void)? = nil
  var attachments: Binding<[WorkChatInputAttachment]>? = nil
  var acceptsPastedFiles = false
  var onOpenAttachment: ((UUID) -> Void)? = nil
  var maxLines = 6
  /// Folded composer. The field keeps its measured height and is clipped to one
  /// line from the top, so folding a long draft animates one frame height
  /// instead of re-laying the text out.
  var collapsed = false
  /// The field's own downward scroll pan asks the composer to fold.
  var onFoldSwipeDown: (() -> Void)? = nil
  @State private var measuredHeight: CGFloat = 24

  /// Exactly one whole line of body text. Deliberately without the 8pt slack
  /// `WorkComposerTextView` adds to its own clamp: that slack is what sliced
  /// the next line across the bottom of the folded card.
  private var foldedHeight: CGFloat {
    workComposerFoldedFieldHeight(
      lineHeight: workComposerBodyFont().lineHeight
    )
  }

  private var displayHeight: CGFloat {
    collapsed ? min(measuredHeight, foldedHeight) : measuredHeight
  }

  var body: some View {
    WorkComposerTextView(
      draftState: draftState,
      controller: controller,
      canCompose: canCompose,
      placeholder: placeholder,
      measuredHeight: $measuredHeight,
      acceptsPastedImages: acceptsPastedImages,
      onPasteImages: onPasteImages,
      attachments: attachments,
      acceptsPastedFiles: acceptsPastedFiles,
      onOpenAttachment: onOpenAttachment,
      maxLines: maxLines,
      collapsed: collapsed,
      onFoldSwipeDown: onFoldSwipeDown
    )
    .frame(height: measuredHeight)
    .frame(height: displayHeight, alignment: .top)
    .clipped()
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct WorkChatComposerSendButton: View {
  @ObservedObject var draftState: WorkChatComposerDraftState
  @Binding var attachments: [WorkChatInputAttachment]
  let canSend: Bool
  let canUploadAttachments: Bool
  let sending: Bool
  var accessibilityLabelText = "Send message"
  var systemImageName = "arrow.up"
  var minimumTapTargetSize: CGFloat = 34
  /// The disc. 34pt in the chat composer; the active-turn split control keeps
  /// it at its 32pt row height.
  var diameter: CGFloat = 34
  var hasSendableThreadComments = false
  /// The send itself lives on the composer, not here: the retry row runs the
  /// exact same action, and two copies of "clear the field, stage, restore on
  /// failure" is how the two drift apart.
  let action: @MainActor () -> Void

  private var sendEnabled: Bool {
    workChatInputCanSend(
      text: draftState.text,
      attachments: attachments,
      baseEnabled: canSend,
      canUploadAttachments: canUploadAttachments,
      hasSendableThreadComments: hasSendableThreadComments
    )
  }

  var body: some View {
    ADEComposerSendButton(
      enabled: sendEnabled,
      sending: sending,
      accessibilityLabelText: accessibilityLabelText,
      systemImageName: systemImageName,
      minimumTapTargetSize: minimumTapTargetSize,
      diameter: diameter
    ) {
      action()
    }
    .adeInspectable(
      "Work.Chat.Composer.SendButton",
      metadata: [
        "label": sending ? "Sending message" : accessibilityLabelText,
        "role": "button"
      ]
    )
  }
}

/// "Move this lane to" from the open chat's machine label. Two actions with
/// the same key are the same, so a chat update that rebuilds the closure
/// does not redraw the prompt box.
struct WorkComposerLaneMoveAction: Equatable {
  let key: String
  let open: () -> Void

  static func == (lhs: WorkComposerLaneMoveAction, rhs: WorkComposerLaneMoveAction) -> Bool {
    lhs.key == rhs.key
  }
}

extension EnvironmentValues {
  /// The computer the open chat runs on, for its prompt box. Nil elsewhere.
  @Entry var workChatComposerMachineName: String? = nil
  /// Opens the move of the open chat's lane. Nil when its lane can't move.
  @Entry var workChatComposerLaneMove: WorkComposerLaneMoveAction? = nil
}

/// The open chat's computer, quiet in the prompt box's control row: where a
/// message sent here runs. When the chat's lane can move, a tap opens "Move
/// this lane to"; otherwise it is only a label (the chat header names it too).
struct WorkComposerMachineTag: View {
  let name: String
  var onMove: (() -> Void)? = nil

  var body: some View {
    if let onMove {
      Button {
        ADEHaptics.light()
        onMove()
      } label: {
        label(movable: true)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint("Moves this lane to another computer")
      .adeInspectable("Work.Chat.Composer.MachineTag")
    } else {
      label(movable: false)
    }
  }

  private func label(movable: Bool) -> some View {
    // The model chip keeps its room first. A narrow composer shows only the
    // computer icon; its label still names the computer.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 4) {
        icon
        Text(name)
          .font(.system(size: 12, weight: .medium))
          .lineLimit(1)
          .fixedSize()
        if movable {
          Image(systemName: "chevron.up.chevron.down")
            .font(.system(size: 9, weight: .semibold))
        }
      }
      icon
    }
    .foregroundStyle(ADEColor.textMuted)
    .padding(.horizontal, 4)
    .frame(minHeight: 28)
    .layoutPriority(-1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Runs on \(name)")
  }

  private var icon: some View {
    Image(systemName: "desktopcomputer")
      .font(.system(size: 12, weight: .medium))
  }
}
