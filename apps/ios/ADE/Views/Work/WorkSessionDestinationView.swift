import Combine
import SwiftUI
import UIKit
import AVKit

enum WorkSessionNavigationChrome {
  case pushedDetail
  case embedded
  /// A chat shown in a wide display's detail column: the same glass header as a
  /// pushed chat, but Back clears the column's selection and the root tab bar
  /// stays visible.
  case column
}

extension WorkSessionNavigationChrome: Equatable {}

let workSessionEdgeSwipeActivationWidth: CGFloat = 36
let workSessionEdgeSwipeMinimumTranslation: CGFloat = 88
let workSessionEdgeSwipePredictedTranslation: CGFloat = 140

func workSessionShouldDismissForEdgeSwipe(
  startX: CGFloat,
  containerWidth: CGFloat,
  layoutDirection: LayoutDirection,
  translation: CGSize,
  predictedEndTranslation: CGSize
) -> Bool {
  let isRTL = layoutDirection == .rightToLeft
  let leadingEdgeDistance = isRTL ? max(0, containerWidth - startX) : startX
  let horizontalTranslation = isRTL ? -translation.width : translation.width
  let predictedHorizontalTranslation = isRTL ? -predictedEndTranslation.width : predictedEndTranslation.width

  guard leadingEdgeDistance <= workSessionEdgeSwipeActivationWidth else { return false }
  guard horizontalTranslation > 0 else { return false }
  guard abs(translation.height) <= max(48, horizontalTranslation * 0.75) else { return false }
  return horizontalTranslation >= workSessionEdgeSwipeMinimumTranslation
    || predictedHorizontalTranslation >= workSessionEdgeSwipePredictedTranslation
}

func workChatCanSendMessages(
  isLive: Bool,
  hostReachable: Bool,
  chatSendQueueable: Bool
) -> Bool {
  isLive && (hostReachable || chatSendQueueable)
}

func workChatSendWillQueueMessage(
  isLive: Bool,
  hostReachable: Bool,
  chatSendQueueable: Bool
) -> Bool {
  isLive && !hostReachable && chatSendQueueable
}

/// Recovery is the host's capability and nothing else's: a recovery card
/// carries its own source session id, so no view-level state may hide an
/// action the paired host supports.
func workChatCodexRecoveryAvailable(hostSupportsRecovery: Bool) -> Bool {
  hostSupportsRecovery
}

func workChatShouldSteerActiveTurn(
  session: TerminalSessionSummary?,
  summary: AgentChatSessionSummary?
) -> Bool {
  normalizedWorkChatSessionStatus(session: session, summary: summary) == "active"
}

func workChatIsManualCompactCommand(_ text: String) -> Bool {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  let lowered = trimmed.lowercased()
  if lowered == "/compact" { return true }
  guard lowered.hasPrefix("/compact") else { return false }
  let rest = trimmed.dropFirst("/compact".count)
  return rest.first?.isWhitespace == true
}

func workChatBlocksManualCompactSend(
  text: String,
  shouldSteer: Bool,
  turnHintActive: Bool
) -> Bool {
  workChatIsManualCompactCommand(text) && (shouldSteer || turnHintActive)
}

/// Which atomic dispatch modes an already-staged message can be promoted into
/// on this session. Read off `WorkActiveSendCapability` — the hand mirror of
/// the desktop's `ACTIVE_TURN_DISPATCH_MODES` — rather than restated here, so
/// the staged strip and the composer's split send button can never disagree.
/// Claude and Cursor (local and Cloud) can both fold a staged row into the live
/// turn or interrupt with it, so the staged strip matches the composer's split
/// send button. Everything else has nothing to promote into and keeps the
/// plain staged row.
func workChatManualSteerDispatchModes(
  session: TerminalSessionSummary?,
  summary: AgentChatSessionSummary?,
  hostSupportsOpenCodeSteer: Bool,
  hostHasProviderProfiles: Bool = false
) -> [WorkActiveSendMode] {
  let provider = summary?.provider ?? workChatProviderFamilyFromToolType(session?.toolType)
  guard let provider else { return [] }
  let runsInCloud = workChatCursorSessionRunsInCloud(
    provider: provider,
    cursorRuntime: summary?.cursorRuntime ?? session?.cursorRuntime,
    cursorCloudAgentId: summary?.cursorCloudAgentId ?? session?.cursorCloudAgentId
  )
  return WorkActiveSendCapability.forSession(
    provider: provider,
    runsInCloud: runsInCloud,
    hostSupportsOpenCodeSteer: hostSupportsOpenCodeSteer,
    hostHasProviderProfiles: hostHasProviderProfiles
  ).atomicDispatchModes
}

/// iOS half of desktop `queuedSteersCanReorder`: ADE holds the staged queue
/// (and can reorder it) for every provider except Codex, OpenCode and Muse,
/// which keep their own.
func workChatQueuedSteersCanReorder(
  session: TerminalSessionSummary?,
  summary: AgentChatSessionSummary?
) -> Bool {
  guard let provider = summary?.provider ?? workChatProviderFamilyFromToolType(session?.toolType) else {
    return false
  }
  return provider != "codex" && provider != "opencode" && provider != "muse"
}

/// iOS half of desktop `cursorSessionRunsInCloud`.
///
/// `cursorRuntime` wins when the host sent it, including `"local"` over a
/// leftover cloud agent id. Absent runtime plus a non-empty agent id is still
/// cloud, because sessions promoted before that field existed carry only the id.
func workChatCursorSessionRunsInCloud(
  provider: String?,
  cursorRuntime: String? = nil,
  cursorCloudAgentId: String?
) -> Bool {
  guard providerFamilyKey(provider ?? "") == "cursor" else { return false }
  if let runtime = cursorRuntime { return runtime == "cloud" }
  return cursorCloudAgentId?.isEmpty == false
}

/// The `dispatchMode` that rides `chat.steer` itself, so a busy host dispatches
/// the message in the same round-trip instead of staging it and waiting for a
/// second `chat.dispatchSteer` call. This is the desktop contract, and the
/// strings are the desktop's exactly — the host rejects anything else.
///
/// Nil means "stage it", which covers the queue mode, a provider with no
/// mid-turn channel, and a host too old to promote at all. Resolving it once,
/// up front, is what keeps the "turn was already active" resend from quietly
/// downgrading a Send-now tap into a staged message.
func workChatAtomicSteerDispatchMode(
  deliveryMode: WorkActiveSendMode,
  dispatchModes: [WorkActiveSendMode]
) -> String? {
  guard deliveryMode != .queue, dispatchModes.contains(deliveryMode) else { return nil }
  return deliveryMode.rawValue
}

func latestActiveTurnId(from transcript: [WorkChatEnvelope]) -> String? {
  for envelope in sortedWorkChatEnvelopes(transcript).reversed() {
    switch envelope.event {
    case .assistantText(_, let turnId, _),
         .activity(_, _, let turnId),
         .userMessage(_, _, let turnId, _, _, _):
      if let turnId, !turnId.isEmpty { return turnId }
    case .status(_, _, let turnId):
      if let turnId, !turnId.isEmpty { return turnId }
    default:
      continue
    }
  }
  return nil
}

func transcriptContainsResolvedSteer(_ transcript: [WorkChatEnvelope], steer: WorkPendingSteerModel) -> Bool {
  let steerId = steer.id
  let normalizedSteerText = normalizedQueuedSteerText(steer.text)
  for envelope in sortedWorkChatEnvelopes(transcript).reversed() {
    switch envelope.event {
    case .userMessage(_, _, _, let candidate, let deliveryState, _):
      guard candidate == steerId else { continue }
      return deliveryState != "queued"
    case .systemNotice(_, let message, _, _, let candidate):
      guard candidate == steerId else { continue }
      return workSystemNoticeResolvesQueuedSteer(message)
    default:
      continue
    }
  }
  guard !normalizedSteerText.isEmpty else { return false }
  for envelope in sortedWorkChatEnvelopes(transcript).reversed() {
    guard case .userMessage(let text, _, _, let candidate, let deliveryState, _) = envelope.event,
          normalizedQueuedSteerText(text) == normalizedSteerText
    else { continue }
    return candidate != steerId || deliveryState != "queued"
  }
  return false
}

func workChatTranscriptPreferenceStatus(
  sessionStatus: String,
  liveTurnActiveHint: Bool?
) -> String {
  if liveTurnActiveHint == false && sessionStatus == "active" {
    return "idle"
  }
  return sessionStatus
}

func workChatErrorIndicatesActiveTurn(_ error: Error) -> Bool {
  let message = (error as NSError).localizedDescription.lowercased()
  return message.contains("turn already active")
    || message.contains("turn is already active")
    || message.contains("already active")
}

/// True when the host refused the requested `dispatchMode` outright.
///
/// A paired host older than this client advertises `chat.dispatchSteer` but
/// still rejects Cursor's `"inline"`, because the accepted modes come from its
/// own copy of `ACTIVE_TURN_DISPATCH_MODES`. The capability gate cannot see
/// that — it only knows whether the ACTION exists — so the send throws before
/// anything is queued and the two-step fallback, which only runs on a queued
/// reply, never gets a chance. Retrying once without the mode stages the
/// message instead of losing it.
func workChatErrorIndicatesUnsupportedDispatchMode(_ error: Error) -> Bool {
  let message = (error as NSError).localizedDescription.lowercased()
  return message.contains("active-turn dispatch mode")
}

/// True when a rejected `dispatchMode` should be retried as a staged send.
///
/// The CTO surface does not offer queue, so omitting the mode would auto-route
/// to interrupt — a cancel the user did not pick. Fail that send instead.
func workChatShouldStageAfterUnsupportedDispatchMode(liveRedirectOnly: Bool) -> Bool {
  !liveRedirectOnly
}

/// Whether a mounted chat destination owns a lane pull request at all.
///
/// The CTO chat (and any other caller passing `showsLaneActions: false`) reuses
/// this destination with a *synthetic* lane id, so resolving that lane would
/// hand back the project's primary-lane PR and render it as this chat's badge.
/// `showsLaneActions` turns off every lane-owned surface (PR items and issue
/// attach); the lookup and the composer badge read this policy instead.
struct WorkChatLanePrPolicy {
  var showsLaneActions: Bool

  /// Gate for every lane→PR lookup. False means no network or IPC work runs and
  /// the badge state stays empty.
  var resolvesLanePr: Bool { showsLaneActions }

  /// Gate for the PR badge handed to `WorkChatSessionView` above the composer.
  var rendersPrBadge: Bool { resolvesLanePr }
}

struct WorkSessionDestinationView: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  var syncService: SyncService { syncPublishes.service }
  /// Observed so a mute toggled anywhere (Work-list row menu, settings) flows
  /// into `headerMenuModel` and re-renders the equatable-gated header menu.
  @ObservedObject private var pushNotificationService = PushNotificationService.shared
  // The send gate reads the account's access and kept lanes (`cloudNewComputerBlockedReason`).
  @ObservedObject private var accountCloud = AccountCloudStore.shared
  @Environment(\.dismiss) var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.duoLayout) private var duoLayout
  @Environment(\.duoWorkFamily) private var duoWorkFamily
  /// Set on the CTO thread only: its calm rendering and its live state.
  @Environment(\.ctoLiveModel) private var ctoLiveModel
  /// This chat's child chats as the Work list holds them. Chat Info lists a
  /// nested subagent only from here, and opens a child through its lane id.
  @Environment(\.workChatChildRoster) var chatChildRoster

  let sessionId: String
  let initialOpeningPrompt: String?
  var initialOpeningPromptDispatchHandled = false
  var initialOpeningDeliveryState: String? = nil
  var initialOpeningAttachments: [AgentChatFileRef] = []
  let initialSession: TerminalSessionSummary?
  let initialChatSummary: AgentChatSessionSummary?
  let transitionNamespace: Namespace.ID?
  let isLive: Bool
  let navigationChrome: WorkSessionNavigationChrome
  var showsLaneActions = true
  var navigationTitleOverride: String?
  /// Lanes forwarded to the chat composer for `@`-mention autocomplete.
  var lanes: [LaneSummary] = []
  /// Lanes are immutable for this mounted destination. Compute the render
  /// signature once instead of hashing every lane on each streaming update.
  let lanesRenderSignature: Int
  /// Set when this chat is opened from the hub as a cross-project "quick look":
  /// the session lives in a project OTHER than the phone's active one and
  /// streams read-only without a project switch. Nil for the ordinary
  /// same-project path. When set, transcript/streaming/sends route to that
  /// project (via the sync scope registered on appear) and active-project-only
  /// affordances (local DB row observation, lane presence, PR badges, proof
  /// artifacts) are gated off — the existing full-detail path is untouched.
  var crossProjectContext: WorkChatCrossProjectContext?
  /// A deleted ADE Cloud computer's chat that the computer which took its
  /// lane now holds (`followMovedCloudChat`): reads and sends go there.
  @State var followedCloudChat: WorkChatCrossProjectContext?
  /// Where this chat lives now: the computer it moved to, else the route's.
  var chatContext: WorkChatCrossProjectContext? { followedCloudChat ?? crossProjectContext }
  /// Machine-scoped, projectless conversation. Uses the same transcript and
  /// composer as Work while routing every chat operation through
  /// `personalChats.*` and hiding project-only chrome.
  var personalChat = false
  var personalChatMachineKey: String?
  /// CTO uses the Work transcript pipeline with a single-line voice/send
  /// composer. Model, reasoning, fast mode, and identity live in CTO settings.
  var compactComposer = false
  /// CTO again: that session may never queue a message, because the host turns
  /// a queued delivery on it into a live redirect. Kept separate from
  /// `showsLaneActions` and `compactComposer` so none of the three drifts into
  /// standing for the others.
  var liveRedirectOnlySends = false
  /// Set when this destination shows a side chat (`/side`) inside its main
  /// chat's panel: the main chat's id. The side chat is read-only on its main
  /// chat's model, so the composer hides those controls, and it has no lane
  /// chrome of its own.
  var sideChatParentSessionId: String?
  /// The Work tab's tools column, when this chat is shown in a wide display's
  /// detail column. Nil for every pushed chat, so phone layouts never mount it.
  var duoPane: DuoWorkPaneModel?
  /// Mirrors `duoPane?.isOpen` so the equatable gate below re-lays out when the
  /// pane opens or closes (the model itself is not Equatable).
  var duoPaneOpen = false
  /// Wide column only: whether the sessions column is showing beside this chat,
  /// so the header's sidebar toggle can name what it will do.
  var duoShowsSidebar = false
  /// Wide column only: shows or hides the sessions column. This is the header's
  /// leading control; a split has nothing to go back to, so there is no chevron.
  var onDuoToggleSidebar: (() -> Void)?
  /// Wide column only: empties the column when the chat is deleted.
  var onDuoBack: (() -> Void)?

  @MainActor
  init(
    sessionId: String,
    initialOpeningPrompt: String?,
    initialOpeningPromptDispatchHandled: Bool = false,
    initialOpeningDeliveryState: String? = nil,
    initialOpeningAttachments: [AgentChatFileRef] = [],
    initialSession: TerminalSessionSummary?,
    initialChatSummary: AgentChatSessionSummary?,
    transitionNamespace: Namespace.ID?,
    isLive: Bool,
    navigationChrome: WorkSessionNavigationChrome,
    showsLaneActions: Bool = true,
    navigationTitleOverride: String? = nil,
    lanes: [LaneSummary] = [],
    crossProjectContext: WorkChatCrossProjectContext? = nil,
    personalChat: Bool = false,
    personalChatMachineKey: String? = nil,
    compactComposer: Bool = false,
    liveRedirectOnlySends: Bool = false,
    sideChatParentSessionId: String? = nil,
    duoPane: DuoWorkPaneModel? = nil,
    duoPaneOpen: Bool = false,
    duoShowsSidebar: Bool = false,
    onDuoToggleSidebar: (() -> Void)? = nil,
    onDuoBack: (() -> Void)? = nil
  ) {
    let initStart = CACurrentMediaTime()
    defer { ScrollDiagnostics.shared.record(.destinationInit, since: initStart) }
    self.sessionId = sessionId
    self.initialOpeningPrompt = initialOpeningPrompt
    self.initialOpeningPromptDispatchHandled = initialOpeningPromptDispatchHandled
    self.initialOpeningDeliveryState = initialOpeningDeliveryState
    self.initialOpeningAttachments = initialOpeningAttachments
    self.initialSession = initialSession
    self.initialChatSummary = initialChatSummary
    self.transitionNamespace = transitionNamespace
    self.isLive = isLive
    self.navigationChrome = navigationChrome
    self.showsLaneActions = showsLaneActions
    self.navigationTitleOverride = navigationTitleOverride
    self.lanes = lanes
    self.lanesRenderSignature = workLaneListRenderSignature(lanes)
    self.crossProjectContext = crossProjectContext
    self.personalChat = personalChat
    self.personalChatMachineKey = personalChatMachineKey
    self.compactComposer = compactComposer
    self.liveRedirectOnlySends = liveRedirectOnlySends
    self.sideChatParentSessionId = sideChatParentSessionId
    self.duoPane = duoPane
    self.duoPaneOpen = duoPaneOpen
    self.duoShowsSidebar = duoShowsSidebar
    self.onDuoToggleSidebar = onDuoToggleSidebar
    self.onDuoBack = onDuoBack

    _session = State(initialValue: initialSession)
    _chatSummary = State(initialValue: initialChatSummary)
    _lastKnownChatSummary = State(initialValue: initialChatSummary)
    // The thread engine for this chat, synchronously: a warm chat's frame is
    // already there for the first render, a cold one starts its disk load now.
    // The scope is registered first so the key matches the one SyncService
    // routes this chat's frames to. Both calls are idempotent, so a re-init of
    // this struct costs a dictionary lookup.
    if let sync = SyncService.shared {
      // A side chat routes exactly like its main chat (same machine, same
      // project), including a main chat routed by the Work list's row.
      if let sideChatParentSessionId {
        sync.adoptSideChatScope(sideSessionId: sessionId, mainSessionId: sideChatParentSessionId)
      }
      workRegisterChatCommandScope(
        sync,
        sessionId: sessionId,
        personalChat: personalChat,
        personalChatMachineKey: personalChatMachineKey,
        crossProjectContext: crossProjectContext
      )
      if let key = sync.chatThreadKey(for: sessionId) {
        ChatThreadSignposts.beginOpen(sessionId: sessionId)
        _threadKey = State(initialValue: key)
        _threadModel = State(initialValue: sync.chatThreadRegistry.model(for: key))
      }
    }
    #if DEBUG
    // `duo-work*` fixtures: no machine streams this chat, so the wide column
    // shows the preview transcript instead of the connecting frame.
    if WorkRootPreviewFixture.active != nil, DuoWorkPreviewState.sessionId != nil,
       SyncService.shared?.chatThreadKey(for: sessionId) == nil {
      _threadModel = State(initialValue: DuoWorkPreviewState.plain
        ? workPreviewDuoPlainThreadModel(sessionId: sessionId)
        : workPreviewDuoThreadModel(sessionId: sessionId))
      if !DuoWorkPreviewState.plain {
        _artifacts = State(initialValue: workPreviewDuoArtifacts())
      }
    }
    #endif
  }

  /// Whether this view is a cross-project "quick look" (see `crossProjectContext`).
  /// Becomes false once the background Hub activate commits, so Send/approve
  /// and history paging switch to the active-project path without remounting.
  var isCrossProject: Bool {
    // A chat on another machine never becomes "active": its project id can
    // equal a project id on the focused machine (the id hashes the path).
    if isRemoteMachineChat { return true }
    return hubChatIsForeignProject(
      context: chatContext,
      ownerIsActive: chatContext.map {
        syncService.isActiveProject(id: $0.projectId, rootPath: $0.projectRootPath)
      } ?? false
    )
  }
  var isRemoteOnlyChat: Bool { isCrossProject || personalChat }
  /// The chat lives on another paired machine (see `WorkChatCrossProjectContext.machineKey`).
  var isRemoteMachineChat: Bool {
    guard let machineKey = personalChat ? personalChatMachineKey : chatContext?.machineKey else { return false }
    return machineKey != syncService.focusedMachineKey
  }
  /// The other machine the CTO tab's chat lives on. That tab registers the
  /// chat's machine with the sync service (`ensureCtoSession`) and passes no
  /// cross-project context, so `isRemoteMachineChat` reads false there.
  var registeredRemoteMachineKey: String? {
    syncService.routedRemoteMachineChat(sessionId.trimmingCharacters(in: .whitespacesAndNewlines))?.machineKey
  }
  /// Single gate for lane→PR work in this destination. See `WorkChatLanePrPolicy`.
  var resolvesLanePr: Bool {
    WorkChatLanePrPolicy(showsLaneActions: showsLaneActions).resolvesLanePr
  }

  @State var session: TerminalSessionSummary?
  /// The wide chat column's width, in whole points: whether the chat's PR
  /// fits beside its title in the header.
  @State var duoColumnWidth: CGFloat = 0
  @State var chatSummary: AgentChatSessionSummary?
  @State var chatSummaryRefreshGeneration = 0
  /// The live model change (`SyncService.chatLiveModelChanges`) this view's
  /// summary already holds: applied by the reconcile, or older than a fetch.
  @State var appliedLiveModelChangeStamp = 0
  /// The last title another computer's roster gave this chat (see
  /// `followRemoteRosterTitle`).
  @State private var remoteRosterTitleSeen: String?
  /// Pricing v3: the live cloud iPhone this chat holds (`cloudHeldPhoneId`), read
  /// again when the account's live phone changes and after each turn (a turn
  /// is when a chat takes the phone); nil with none.
  @State var sponsoredHeldPhoneId: String?
  /// Counts this chat's finished turns, so the held phone is read again after each.
  @State private var sponsoredTurnsEnded = 0
  // Last non-nil summary this mounted instance ever observed. The composer's
  // model-picker + permission-mode row is gated on `summary.isAvailable`, so a
  // momentary nil summary would blank those controls mid-session. This latch
  // (plus the sync cache) backstops the coalesce in `composerChatSummary` so
  // once the controls have rendered they never disappear while the view stays
  // mounted.
  @State var lastKnownChatSummary: AgentChatSessionSummary?
  /// This chat's thread engine face (see `ChatThreadModel`). Every transcript
  /// the destination reads — echo reconciliation, steer reconciliation, the
  /// subagent roster — comes from its frame. Nil only without a SyncService.
  @State var threadModel: ChatThreadModel?
  @State var threadKey: ChatThreadKey?
  /// Whether this mounted view holds an attach on `threadKey` (keeps the
  /// engine from being evicted while it is on screen).
  @State var threadAttached = false
  @State var threadSubscriptionOpened = false
  /// Count + last id of the transcript the subagent / schedule snapshots were
  /// last derived from. Streaming text deltas do not change it, so the roster
  /// scan runs per new envelope rather than per token.
  @State var chatInfoTranscriptShape = ""
  /// Id and terminal state of the batch-move approval cards near the
  /// transcript's end, so a card that arrives mid-frame or is resolved by
  /// another client refreshes the summary's approval banner.
  @State var crossMachineBatchApprovalCardsSignature = ""
  @State var artifacts: [ComputerUseArtifactSummary] = []
  /// The lane tool chips the chat view polls, handed up for the header's
  /// Tools menus (phone ⋯, Duo rail, iPad toolbar).
  @StateObject var toolsRelay = WorkChatToolsRelay()
  @State var localEchoMessages: [WorkLocalEchoMessage] = []
  /// Picks held while a turn ran (`heldModelPick`).
  @ObservedObject var heldPicks = WorkHeldModelPickStore.shared
  /// Post-send reconciliation runs behind the composer rather than in front of
  /// it, so `sending` can drop the moment the host accepts the message. Chained
  /// rather than fire-and-forget: two quick sends must not interleave two
  /// transcript loads.
  @State var postSendRefreshTask: Task<Void, Never>?
  @State private var hubActivationRebindTask: Task<Void, Never>?
  /// Read by the actions in this file's sibling extension, which must not open
  /// another chat over a screen the person already left.
  @State var chatDestinationVisible = false
  @State var optimisticPendingSteers: [WorkPendingSteerModel] = []
  @State var subagentSnapshots: [WorkSubagentSnapshot] = []
  @State var subagentSnapshotsRenderSignature = 0
  @State var remoteSubagentSnapshots: [WorkSubagentSnapshot] = []
  @State var scheduledWorkSnapshots: [WorkScheduledWorkSnapshot] = []
  @State var scheduledWorkSnapshotsRenderSignature = 0
  @State var chatInfoPresented = false
  /// The ADE Cloud iPhone, from the chat's Tools menu.
  @State var cloudIphonePresented = false
  @State var makeScoutPresented = false
  /// The GitHub issue picker opened from the composer's Issue context menu.
  @State var githubIssueAttachPresented = false
  @State var expandedSubagentDetailIds: Set<String> = []
  @State var remoteSubagentRefreshInFlight = false
  /// Central expansion state for every collapsible transcript card. Lives
  /// here, above the list, so it survives `LazyVStack` recycling and can be
  /// swept in one move when a turn ends.
  @State var cardExpansion = WorkCardExpansionState()
  @State var artifactContent: [String: WorkLoadedArtifactContent] = [:]
  @State var artifactContentRenderSignature = 0
  @State var artifactContentLoadsInFlight = Set<String>()
  /// Ended and replaced when the chat goes away, which stops its downloads.
  @State var artifactLoadScope = WorkArtifactLoadScope()
  /// Cited proof outside this chat's list, found on its host (citations only).
  @State var citedProofArtifacts: [String: ComputerUseArtifactSummary] = [:]
  /// Cited ids already asked about, so a row that reappears does not ask again.
  @State var askedMissingProofIds: Set<String> = []
  @State var artifactRefreshInFlight = false
  @State var artifactRefreshError: String?
  @State var fullscreenImage: WorkFullscreenImage?
  @State var artifactDrawerPresented = false
  @State var sending = false
  @State var errorMessage: String?
  @State var openingDeliveryWarning: String?
  @State var announcedLaneId: String?
  /// Lane→PR resolved asynchronously for the header overflow menu's "Open PR"
  /// item. Nil until resolved (or when the lane has no cached PR), which keeps
  /// that menu item disabled with a "No PR yet" hint.
  @State var laneOpenPr: PullRequestListItem?
  @State var lanePrSummary: PrSummary?
  @State var lanePrTag: LanePrTag?
  /// Every pull request this chat is linked to, primary first. A chat is not
  /// capped at one PR — the lane may own several, and a PR opened on another
  /// lane can be linked to this session explicitly.
  @State var laneChatPrs: [PullRequestListItem] = []
  /// Project-wide PR catalog, used to find GitHub stack siblings that are not
  /// yet linked to this chat.
  @State var chatPrCatalog: [PullRequestListItem] = []
  /// The user's pick from the switcher. Nil means "show what the resolver
  /// chose", which is the primary row.
  @State var selectedChatPrId: String?
  /// "Not now" on a stack offer, keyed by session+stack so it stays hidden.
  @State var dismissedStackOfferKey: String?
  @State var chatPrLinkBusy = false
  /// Lane the last completed PR resolve ran for; lets same-lane re-resolves
  /// keep showing the current PR instead of clearing it first.
  @State var lastResolvedPrLaneId: String?
  @State var prCreateCapabilities: PrCreateCapabilities?
  @State var createPrPresented = false
  @State var createPrAfterDetailsDismiss = false
  @State var prDetailsPresented = false
  @State var prDetailsSnapshot: PullRequestSnapshot?
  @State var prDetailsRefreshing = false
  @State var prDetailsError: String?
  /// Generation of the newest PR-details refresh. `refreshChatPrDetails(force:)`
  /// deliberately bypasses the `prDetailsRefreshing` guard, so two refreshes can
  /// overlap when the user switches PRs quickly; every refresh-state write is
  /// gated on still owning this token, which keeps a slower earlier request from
  /// publishing its error or clearing the spinner for the one still in flight.
  /// The refresh hands the same token to `resolveLaneOpenPr`, so a superseded
  /// request cannot republish its older PR list or clear the newer pick either.
  @State var prDetailsRequestToken = 0
  @State var prLinkCopied = false
  /// PR Watch / Ship for the PR on screen; nil reads as Off.
  @State var prChatWatch: PrChatWatchSummary?
  @State var prChatWatchBusy = false
  @State var prChatWatchError: String?
  @State var prChatWatchUnknown = false
  /// "Restart agent session" was refused mid-turn; asks before stopping it.
  @State var restartStopTurnConfirmPresented = false
  @State var sessionActionRenamePresented = false
  @State var sessionActionRenameText = ""
  @State var sessionIdCopied = false
  @State var sessionDeepLinkCopied = false
  @State var lastSessionRowRefreshAt = Date.distantPast
  @State var lastArtifactRefreshAt = Date.distantPast
  @State var initialLoadCompleted = false
  @State var openingLoadInFlight = false
  @State var handledOpeningPromptKey: String?
  @State var stagedOpeningPromptKey: String?
  @State var composerDraftRestore: WorkChatComposerDraftRestore?
  /// The side-chat panel (`/side`) over this chat, and what it shows.
  @State var sideChatPanelPresented = false
  /// "Move this lane to", opened from the prompt box's machine label.
  @State private var laneMoveSheetSource: LaneMoveSource?
  @State var sideChatPanelState: WorkSideChatPanelState = .closed

  var initialOpeningPromptNeedsManualRetry: Bool {
    initialOpeningPromptDispatchHandled
      && initialOpeningDeliveryState == "failed"
      && !trimmedInitialOpeningPrompt.isEmpty
  }

  /// The engine's folded transcript. Read-only here: the destination never
  /// builds or merges a transcript of its own.
  var transcript: [WorkChatEnvelope] {
    threadModel?.frame?.transcript ?? []
  }

  @MainActor
  func setArtifacts(_ next: [ComputerUseArtifactSummary]) {
    artifacts = next
  }

  @MainActor
  func refreshArtifactContentRenderSignature() {
    artifactContentRenderSignature = workLoadedArtifactContentRenderSignature(artifactContent)
  }

  @MainActor
  func setArtifactContent(_ content: WorkLoadedArtifactContent, for artifactId: String) {
    artifactContent[artifactId] = content
    refreshArtifactContentRenderSignature()
  }

  @MainActor
  func removeArtifactContent(for artifactId: String) {
    artifactContent.removeValue(forKey: artifactId)
    refreshArtifactContentRenderSignature()
  }

  var sessionDestinationNavigationTitle: String {
    if let navigationTitleOverride {
      return navigationTitleOverride
    }
    // A restored chat has no live summary yet; the durable cache and the
    // roster still know its name, so the header never reads "Session" for a
    // chat the phone can name.
    return chatSummary?.title
      ?? session?.title
      ?? syncService.chatSummaryCache[sessionId]?.title
      ?? syncService.remoteMachineRosterChat(sessionId: sessionId)?.title
      ?? "Session"
  }

  /// The machine this chat lives on, for the ADE Cloud wake: another
  /// machine's key, else the focused machine's.
  /// ADE Cloud's model list while this chat's cloud computer is not awake
  /// (asleep, waking, deleted); nil for any other machine and an awake one.
  var restingCloudModelCatalog: CloudModelCatalog? {
    guard let state = cloudLaneState(fleetKey: sessionCloudMachineKey, sync: syncService, store: AccountCloudStore.shared) else { return nil }
    if case .awake = state { return nil }
    return AccountCloudLaunchStore.shared.catalog ?? .pending
  }

  /// The models this chat's own machine runs, for the composer's
  /// newer-version offer (ADE-300): ADE Cloud's list for a cloud chat, the
  /// personal chat's machine for a personal chat, else the focused machine's.
  /// Nil for a chat another machine serves: the phone holds no list for it,
  /// so it is never offered a model its machine may not run.
  var modelUpgradeCandidatesLoader: (@MainActor () async -> [String]?)? {
    let sync = syncService
    if restingCloudModelCatalog != nil || providerSignInIsAdeCloud {
      return {
        let store = AccountCloudLaunchStore.shared
        await store.loadCatalogIfNeeded(using: sync)
        return store.catalog.map { catalog in catalog.providers.flatMap { provider in provider.models.map(\.id) } }
      }
    }
    if personalChat {
      let machineKey = personalChatMachineKey
      return {
        (try? await sync.getPersonalChatModelCatalog(mode: "cached", machineKey: machineKey))
          .map { workAvailableCatalogModelIds($0) }
      }
    }
    guard !isRemoteMachineChat, registeredRemoteMachineKey == nil,
          !sync.isRemoteMachineChat(sessionId: sessionId) else { return nil }
    return { (try? await sync.getChatModelCatalog(mode: "cached")).map { workAvailableCatalogModelIds($0) } }
  }

  /// The account machine key this chat's held messages are filed under:
  /// set only for a chat on an ADE Cloud computer.
  var cloudQueueAccountKey: String? {
    guard let fleetKey = sessionCloudMachineKey, syncService.isCloudFleetKey(fleetKey) else { return nil }
    return syncService.cloudAccountMachineKey(fleetKey: fleetKey)
  }

  /// The messages ADE Cloud holds for this chat, as its thread draws them,
  /// less the ones the transcript already shows (no second copy, even for
  /// the one frame before `retireCloudHeldShownInTranscript` runs). Nil
  /// when there are none. Every action names the chat's own account key.
  func cloudHeldThread(frame: ChatThreadFrame?) -> WorkCloudHeldThread? {
    guard let accountKey = cloudQueueAccountKey else { return nil }
    let held = accountCloud.threadMessages(machineKey: accountKey, chatId: sessionId)
    guard !held.isEmpty else { return nil }
    let shown = cloudHeldMessagesShown(held, in: frame?.transcript ?? [], textMatchedRows: accountCloud.textMatchedTranscriptRows).messageIds
    // The send's own echo can outlive its removal by a frame (the engine
    // takes overlays off the main actor): the held copy of the same text
    // waits until it is gone, so the bubble never shows twice.
    var echoTexts: [String] = (frame?.snapshot.timeline.suffix(8) ?? []).compactMap { entry in
      guard entry.id.hasPrefix("echo-"), case .message(let message) = entry.payload else { return nil }
      return message.markdown.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let messages = held.filter { message in
      guard !shown.contains(message.messageId) else { return false }
      if let text = nonEmptyTrimmed(message.text), let index = echoTexts.firstIndex(of: text) {
        echoTexts.remove(at: index)
        return false
      }
      return true
    }
    guard !messages.isEmpty else { return nil }
    let sync = syncService
    let chatId = sessionId
    return WorkCloudHeldThread(
      messages: messages,
      onCancel: { messageId in
        let store = AccountCloudStore.shared
        guard let failure = await store.cancelQueued(machineKey: accountKey, chatId: chatId, messageId: messageId, using: sync) else {
          return nil
        }
        // The computer may have taken it meanwhile: show its state now.
        await store.reconcile(machineKey: accountKey, chatId: chatId, using: sync)
        return failure
      },
      onPutBack: { message in
        guard let text = nonEmptyTrimmed(message.text) else { return }
        composerDraftRestore = WorkChatComposerDraftRestore(text: text)
        AccountCloudStore.shared.hideFailedMessage(message.messageId)
      },
      onDismiss: { messageId in
        AccountCloudStore.shared.hideFailedMessage(messageId)
      }
    )
  }

  /// The ADE Cloud lane computer this chat runs on, while the account's
  /// sponsored cards may show (the server's `sponsored.ads`, not declined).
  /// Its own machine's key, never the tab's unless the chat lives there; nil
  /// on the person's own machines and for a deleted computer's saved copy.
  var sponsoredInstanceId: String? {
    // Pricing v3: every plan, while ads exist here and are on or the notice is due (`cloudChatAdsMayShow`).
    guard cloudChatAdsMayShow(), !personalChat, providerSignInIsAdeCloud else { return nil }
    return syncService.cloudServerInstance(fleetKey: sessionCloudMachineKey)?.id
  }

  /// The account's ADE Free Models state, while this chat runs an ADE Free
  /// Model the person agreed to: on any machine, any plan. Its cards and the
  /// "someone is watching" reports follow it (`WorkChatSessionView.sponsoredFreeModels`).
  var sponsoredFreeModels: CloudFreeModelsState? {
    guard let state = accountCloud.account?.freeModels, state.available, state.granted,
          let summary = composerChatSummary else { return nil }
    return state.lists(summary.modelId ?? "") || state.lists(summary.model) ? state : nil
  }

  var sessionCloudMachineKey: String? {
    chatContext?.machineKey
      ?? syncService.remoteChatMachineKey(sessionId: sessionId)
      ?? syncService.focusedMachineKey
  }

  /// The machine name under the header title: the host this phone is
  /// connected to. The project is deliberately not repeated here.
  var sessionDestinationNavigationSubtitle: String? {
    workChatHeaderSubtitle(
      machineName: syncService.chatMachineName(sessionId: sessionId)
    )
  }

  /// Summary the composer's model/permission controls render from. Every other
  /// status read coalesces `chatSummary ?? initialChatSummary`, but the composer
  /// context was the lone consumer reading bare `chatSummary` — so a
  /// push/deeplink rebuild (new `.id`, @State reset) that re-seeds from a nil
  /// `initialChatSummary` (the open session can be evicted from the summary
  /// cache by a partial Work-list refresh) blanked the controls. Coalesce
  /// through the seed, the in-view latch, and finally the durable sync cache so
  /// the controls survive both the rebuild and any transient nil.
  var composerChatSummary: AgentChatSessionSummary? {
    let summary = chatSummary
      ?? initialChatSummary
      ?? lastKnownChatSummary
      ?? syncService.chatSummaryCache[sessionId]
    // While this chat's ADE Cloud computer is not awake, the settings it saved
    // at rest are newer than a summary this phone read before it slept
    // (another device may have changed them since). A pick from this phone
    // goes to the computer, so it is awake again before its answer shows.
    let resting = restingCloudModelCatalog != nil
    if summary != nil && !resting { return summary }
    // A chat on another machine has no host summary on this phone, however
    // it was opened (Hub, Work, a notification): its machine's roster row
    // names the provider and model.
    let roster = syncService.remoteMachineRosterChat(sessionId: sessionId)
    guard resting else { return roster?.rosterChatSummary }
    return withSavedCloudSettings(summary ?? roster?.rosterChatSummary, roster: roster)
  }

  /// The summary with the model, preset, thinking level and Fast that the
  /// chat's saved row carries, each only when the row has it.
  private func withSavedCloudSettings(
    _ summary: AgentChatSessionSummary?,
    roster: RemoteRosterChat?
  ) -> AgentChatSessionSummary? {
    guard var summary,
          let settings = roster?.savedSettings, !settings.isEmpty,
          let saved = roster?.rosterChatSummary
    else { return summary }
    if settings["modelId"] != nil, let modelId = saved.modelId {
      summary.modelId = modelId
      if !saved.model.isEmpty { summary.model = saved.model }
    }
    if settings["presetId"] != nil { summary.presetId = saved.presetId }
    if settings["reasoningEffort"] != nil { summary.reasoningEffort = saved.reasoningEffort }
    if settings["fastMode"] != nil { summary.fastMode = saved.fastMode }
    return summary
  }

  var cursorCloudMirrorWatchKey: String {
    let agentId = composerChatSummary?.cursorCloudAgentId?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let active = scenePhase == .active ? "active" : "inactive"
    return "\(sessionId)|\(agentId)|\(active)"
  }

  var subagentProvider: String? {
    chatSummary?.provider ?? workChatProviderFamilyFromToolType((session ?? initialSession)?.toolType)
  }

  var subagentCapability: WorkSubagentCapability {
    workResolveSubagentCapability(provider: subagentProvider)
  }



  var hostReachable: Bool {
    syncService.chatHostIsReachable(sessionId: sessionId)
  }

  /// Live polling/load gates require BOTH the parent's "session is live" flag
  /// AND a reachable host. Using `hostReachable` alone enables chat actions
  /// for sessions the parent considers ended/archived.
  var isLiveAndReachable: Bool {
    isLive && hostReachable
  }

  /// This chat's pending thread comments, or none when the host predates them.
  var sendableThreadComments: [ChatThreadComment] {
    guard syncService.supportsThreadComments(sessionId: sessionId) else { return [] }
    return syncService.threadComments(sessionId: sessionId)
  }

  /// Re-lists comments when the chat opens and whenever it comes back online,
  /// so changes made on the desktop while the phone was away show up.
  var threadCommentsRefreshKey: String {
    "\(sessionId)|\(isLiveAndReachable)|\(syncService.supportsThreadComments(sessionId: sessionId))"
  }

  var canComposeChatMessages: Bool {
    session != nil || initialSession != nil
  }

  /// Why a message can't make a new computer for this chat, whose ADE Cloud
  /// computer was deleted (ADE Cloud refuses work for the account now: read
  /// only, out of hours); nil when it can, and for every other chat. The
  /// chat's state line shows the same sentence.
  var cloudNewComputerBlockedReason: String? {
    guard !personalChat else { return nil }
    return cloudLaneNewComputerProblem(fleetKey: sessionCloudMachineKey, sync: syncService, store: accountCloud)
  }

  var canSendChatMessages: Bool {
    if cloudNewComputerBlockedReason != nil { return false }
    // A chat on a sleeping ADE Cloud computer: the account holds the send and
    // wakes the computer, so there is no live link to require.
    if !personalChat, syncService.chatSendsThroughCloudAccount(sessionId: sessionId) { return true }
    let sendSupported = personalChat
      ? syncService.supportsRemoteAction("personalChats.send")
      : syncService.supportsChatRemoteAction("chat.send", sessionId: sessionId)
    guard sendSupported else { return false }
    return workChatCanSendMessages(
      isLive: isLive,
      hostReachable: hostReachable,
      chatSendQueueable: personalChat
        ? syncService.isRemoteActionQueueable("personalChats.send")
        : syncService.isChatRemoteActionQueueable("chat.send", sessionId: sessionId)
    )
  }

  var sendWillQueueChatMessage: Bool {
    if !personalChat, syncService.chatSendsThroughCloudAccount(sessionId: sessionId) { return true }
    return workChatSendWillQueueMessage(
      isLive: isLive,
      hostReachable: hostReachable,
      chatSendQueueable: personalChat
        ? syncService.isRemoteActionQueueable("personalChats.send")
        : syncService.isChatRemoteActionQueueable("chat.send", sessionId: sessionId)
    )
  }

  /// Deliberately row-authoritative (does NOT consult `liveTurnActiveHint`):
  /// a stale-true hint must never route a fresh message into the steer queue
  /// of an idle session, where it could sit undispatched. During the window
  /// where the hint is true but the row hasn't flipped yet, `sendMessage`'s
  /// "turn already active" error fallback retries the send as a steer.
  var shouldSteerActiveTurn: Bool {
    hostReachable && workChatShouldSteerActiveTurn(session: session, summary: chatSummary)
  }

  /// Live host-side "turn is running" hint (chat_subscribe ack + status/done
  /// events), tracked by the thread engine. Fresher than the synced session
  /// row, which arrives via the slower changeset pump.
  var liveTurnActiveHint: Bool? {
    threadModel?.frame?.hostTurnActiveHint
  }

  /// Host-gated as well as provider-gated. A brain that predates
  /// `chat.dispatchSteer` can neither promote a staged row nor honor an atomic
  /// `dispatchMode`, so the staged strip's buttons and the send path have to
  /// read the same empty list — otherwise the send path would ask for a mode
  /// the strip is hiding the recovery for.
  var manualSteerDispatchModes: [WorkActiveSendMode] {
    guard syncService.supportsChatRemoteAction("chat.dispatchSteer", sessionId: sessionId) else {
      return []
    }
    return workChatManualSteerDispatchModes(
      session: session,
      summary: composerChatSummary ?? chatSummary,
      hostSupportsOpenCodeSteer: syncService.supportsOpenCodeInboxSteer,
      hostHasProviderProfiles: hostHasProviderProfiles
    )
  }

  /// The chat's brain builds its steer table from the provider profiles. Read
  /// as "the chat's own machine advertises `chat.setGoal`", which shipped in
  /// the same brain; an older brain refuses the newer modes.
  var hostHasProviderProfiles: Bool {
    syncService.supportsChatRemoteAction("chat.setGoal", sessionId: sessionId)
  }

  /// Lane id the header menu acts on. Resolved against the loaded lane list so
  /// the PR lookup and lane navigation share one canonical id; empty when no
  /// session is available yet (menu is then hidden).
  var headerMenuLaneId: String {
    guard let session = session ?? initialSession else { return "" }
    return resolvedWorkNavigationLaneId(for: session, lanes: lanes)
  }

  var headerMenuPrLookupKey: String {
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    let githubKey = syncService.laneGithubPrItems
      .map { "\($0.id):\($0.state):\($0.isDraft):\($0.updatedAt):\($0.linkedPrId ?? "")" }
      .joined(separator: "|")
    return "\(laneId)|\(syncService.prsProjectionRevision)|\(githubKey)"
  }

  /// The lane whose sharing the header shows: a lane-backed session of the
  /// project (not a personal chat), on the lane's own machine. Nil for none.
  /// A chat on another machine counts when it is in that machine's copy of
  /// the open project; a quick look into another project never does.
  var chatLaneShareLaneId: String? {
    guard !personalChat, showsLaneActions, let current = session ?? initialSession else { return nil }
    if isRemoteOnlyChat && !isRemoteMachineChatOfOpenProject { return nil }
    let laneId = current.laneId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !laneId.isEmpty else { return nil }
    // A chat another machine serves: its lane is that machine's, never a
    // lane of the focused machine with the same id or name.
    let remoteMachineKey = syncService.remoteChatMachineKey(sessionId: current.id)
      ?? (isRemoteMachineChat ? chatContext?.machineKey : nil)
    if let machineKey = remoteMachineKey {
      if let tagged = workParseRemoteLaneId(laneId) {
        return tagged.machineKey == machineKey ? laneId : nil
      }
      return workRemoteLaneId(machineKey: machineKey, laneId: laneId)
    }
    return laneId
  }

  /// A chat on another machine in that machine's copy of the open project
  /// (the Lanes and Work rows of another machine), not another project.
  var isRemoteMachineChatOfOpenProject: Bool {
    guard isRemoteMachineChat, let context = chatContext, let machineKey = context.machineKey,
          let repo = syncService.remoteLaneRepo(machineKey: machineKey) else { return false }
    if repo.projectId == context.projectId { return true }
    guard let root = context.projectRootPath, !root.isEmpty else { return false }
    return root == repo.rootPath
  }

  /// The chat lane's share mark: nil while the lane is not shared.
  var chatLaneShareState: LaneShareHeaderState? {
    guard let laneId = chatLaneShareLaneId, let current = session ?? initialSession else { return nil }
    return syncService.laneShareHeaderState(laneId: laneId, laneName: current.laneName)
  }

  /// This chat's turn runs now: the header's Sleep asks first without
  /// waiting on the computer's status read, and picks wait for the next send.
  var chatTurnRuns: Bool {
    shouldSteerActiveTurn || liveTurnActiveHint == true
  }

  /// Trailing nav-bar overflow menu for chat sessions: proof drawer plus lane
  /// shortcuts when the session is lane-backed.
  @ViewBuilder
  var sessionHeaderTrailingControls: some View {
    HStack(spacing: 8) {
      // An ADE Cloud chat's computer: asleep, waking or awake. Shown before
      // the chat's row loads too (an asleep chat with nothing cached).
      CloudLaneHeaderStateButton(fleetKey: sessionCloudMachineKey, turnRunning: chatTurnRuns)
      // The chat's machine is short of memory; hidden while it is healthy.
      MachineMemoryStressHeaderButton(fleetKey: sessionCloudMachineKey, machineName: syncService.chatMachineName(sessionId: sessionId))
      // The lane is shared: who has access, filled while a guest is here now.
      if let shareState = chatLaneShareState {
        LaneShareHeaderButton(state: shareState)
      }
      if let session, isChatSession(session) {
        if currentSideChatSessionId != nil {
          WorkSideChatHeaderButton { openSideChatPanel() }
        }
        sessionHeaderMenu(session, toolbarLabel: false)
      }
    }
  }

  /// The same three parts as the ⋯, as rail buttons (the Duo's outer display).
  @ViewBuilder
  var sessionRailControls: some View {
    CloudLaneHeaderStateButton(fleetKey: sessionCloudMachineKey, inToolbar: true, turnRunning: chatTurnRuns)
    MachineMemoryStressHeaderButton(fleetKey: sessionCloudMachineKey, machineName: syncService.chatMachineName(sessionId: sessionId), inToolbar: true)
    if let shareState = chatLaneShareState {
      LaneShareHeaderButton(state: shareState, inToolbar: true)
    }
    if let session, isChatSession(session) {
      WorkChatRailButtons(
        model: headerMenuModel(session),
        session: session,
        onShowChatInfo: { showChatInfo() },
        onOpenTool: { openChatTool($0) },
        onOpenCloudIphone: { cloudIphonePresented = true },
        onCreatePullRequest: { presentCreateLanePr() },
        onOpenLane: { openSessionLane() },
        onRename: { presentSessionRename() },
        onDelete: { Task { await deleteCurrentChatSession() } },
        onCopySessionId: { copyCurrentSessionId() },
        onCopySessionDeepLink: { copyCurrentSessionDeepLink() },
        onTogglePinned: { Task { await toggleCurrentSessionPinned() } },
        onRestartAgent: { Task { await restartAgentSession(stopFirst: false) } }
      )
    }
  }

  /// The phone's ⋯: Chat Info, Tools ▸, then the chat's actions.
  func sessionHeaderMenu(_ session: TerminalSessionSummary, toolbarLabel: Bool) -> some View {
    WorkChatHeaderMenu(
      model: headerMenuModel(session),
      session: session,
      onShowChatInfo: { showChatInfo() },
      onOpenTool: { openChatTool($0) },
      onOpenCloudIphone: { cloudIphonePresented = true },
      onCreatePullRequest: { presentCreateLanePr() },
      onOpenLane: { openSessionLane() },
      onRename: { presentSessionRename() },
      onDelete: { Task { await deleteCurrentChatSession() } },
      onCopySessionId: { copyCurrentSessionId() },
      onCopySessionDeepLink: { copyCurrentSessionDeepLink() },
      onTogglePinned: { Task { await toggleCurrentSessionPinned() } },
      onRestartAgent: { Task { await restartAgentSession(stopFirst: false) } }
    )
    .equatable()
  }

  // MARK: - Wide display: tools beside this chat

  /// Whether this chat can put its tools in the wide display's third column.
  /// True for the whole wide column, open or closed: a menu item opens the pane
  /// on its tab rather than presenting a sheet over the thread.
  private var duoUsesPane: Bool {
    duoPane != nil
  }

  /// The lane every pane tool acts on, resolved the same way the header menu
  /// resolves it.
  private var duoToolLaneId: String {
    session?.laneId ?? initialSession?.laneId ?? ""
  }

  /// The PR badge chip's own condition: a PR the chat can show, not merely a
  /// lane that could have one.
  private var duoHasPullRequest: Bool {
    duoPanePrTag != nil || duoPanePr != nil || duoPanePrSummary != nil
  }

  @ViewBuilder
  private var duoToolsPane: some View {
    if let duoPane {
      DuoToolsPane(model: duoPane) { tab, seed in
        duoToolContent(tab, seed: seed)
      }
    }
  }

  @ViewBuilder
  private func duoToolContent(_ tab: DuoToolTab, seed: DuoToolSeed) -> some View {
    switch tab {
    case .simulator:
      duoLiveStageSlot(.simulator(seed.appleStatus))
    case .android:
      duoLiveStageSlot(.android(seed.androidStatus))
    case .macDesktop:
      if seed.macDesktopStream {
        duoLiveStageSlot(.macDesktop(seed.macDesktop))
      } else {
        duoLaneToolSheet(.macDesktop)
      }
    case .appControl:
      if seed.appControlStream {
        duoLiveStageSlot(.appControl(seed.appControl))
      } else {
        duoLaneToolSheet(.appControl)
      }
    case .browser:
      duoLaneToolSheet(.browser)
    case .pr:
      chatPullRequestView(embedded: true)
    case .createPr:
      chatCreatePrWizard(embedded: true)
    case .proof:
      duoProofContent
    case .chatInfo:
      chatInfoDetailsContent(sections: .all, embedded: true)
    }
  }

  /// The sheet-shaped lane tools, embedded: no Done (the pane closes), same
  /// content and same poll.
  private func duoLaneToolSheet(_ tool: WorkToolsSheet.Tool) -> some View {
    WorkToolsSheet(laneId: duoToolLaneId, tool: tool, embedded: true)
  }

  /// A live stream (the simulator, the Android emulator, the lane's screen,
  /// App Control frames) puts itself on stage over the pane, seeded with the state the chip was
  /// already showing; the pane only holds its place. Watching stays the
  /// default, and Control is the viewer's own deliberate act.
  private func duoLiveStageSlot(_ seed: LiveStage.Seed) -> some View {
    LiveStagePaneSlot(
      laneId: duoToolLaneId,
      chatSessionId: sessionId,
      seed: seed,
      onClose: { [weak pane = duoPane] in pane?.close() },
      preview: Self.fixtureStagePreview(seed.kind)
    )
  }

  /// A fixture chat's stand-in stream; nil outside a fixture (and always in
  /// a release build).
  static func fixtureStagePreview(_ kind: LiveStage.Kind) -> LiveStagePreview? {
    #if DEBUG
    WorkRootPreviewFixture.active != nil ? liveStagePreview(kind) : nil
    #else
    nil
    #endif
  }

  #if DEBUG
  /// A fixture chat's stream: each viewer's drawn stand-in, no sync.
  static func liveStagePreview(_ kind: LiveStage.Kind) -> LiveStagePreview {
    switch kind {
    case .simulator:
      return .simulator(AppleDeviceViewerPreview(status: WorkProofPreviewData.toolChipsAppleStatus, mode: .watching))
    case .macDesktop:
      return .macDesktop(.watching)
    case .appControl:
      return .appControl(AppControlViewerPreview())
    case .android:
      return .android(.running)
    }
  }
  #endif

  private var duoProofContent: some View {
    WorkProofSheet(
      artifacts: artifacts,
      transcript: transcript,
      artifactContent: $artifactContent,
      isRefreshing: artifactRefreshInFlight,
      refreshError: artifactRefreshError,
      onRefresh: { await refreshArtifacts(force: true) },
      onLoadArtifact: { artifact, intent in
        await loadThisChatArtifact(artifact, intent)
      },
      embedded: true
    )
  }

  /// Chat Info over this chat's own transcript snapshot. Shared by the sheet and
  /// the pane so the two can never show different rosters.
  @ViewBuilder
  private var chatInfoDetailsContent: some View {
    chatInfoDetailsContent(sections: .all, embedded: false)
  }

  @ViewBuilder
  private func chatInfoDetailsContent(sections: WorkChatInfoSections, embedded: Bool) -> some View {
    let threadSnapshot = threadModel?.frame?.snapshot ?? .empty
    WorkChatInfoDetailsSheet(
      sections: sections,
      sessionId: sessionId,
      subagentSnapshots: subagentSnapshots,
      scheduledWorkSnapshots: scheduledWorkSnapshots,
      scheduledWorkPaused: composerChatSummary?.scheduledWorkPaused == true,
      nextWakeAt: composerChatSummary?.nextWakeAt,
      provider: subagentProvider,
      expandedTaskIds: $expandedSubagentDetailIds,
      sessionModel: composerChatSummary?.model,
      sourceRefs: threadSnapshot.sourceRefs,
      omittedSourceRefCount: threadSnapshot.omittedSourceRefCount,
      taskList: threadSnapshot.taskList,
      onResolveSourceFavicons: { domains in try await syncService.resolveSourceFavicons(domains: domains) },
      onSelect: handleSubagentSelection,
      onCancelScheduledWork: scheduledWorkCancelAction,
      onSetScheduledWorkPaused: scheduledWorkPauseAction,
      onStopTask: stopTaskAction,
      proof: personalChat ? [] : artifacts,
      onShowProof: personalChat ? nil : {
        if duoUsesPane {
          duoPane?.open(.proof)
        } else {
          // The proof drawer replaces this sheet.
          closeChatInfoThen { artifactDrawerPresented = true }
        }
      },
      embedded: embedded,
      accountFooter: chatAccountFooter,
      onSetGoal: chatInfoSetGoalAction,
      setGoalLockedReason: chatInfoSetGoalLockedReason
    )
  }

  /// A provider whose goal is a `/goal` turn takes a new one between turns
  /// only (desktop `GoalCard` `locked`): the row says so while a turn runs.
  private var chatInfoSetGoalLockedReason: String? {
    guard let summary = composerChatSummary,
          WorkChatGoalControls.forProvider(summary.provider)?.betweenTurns == true
    else { return nil }
    let turnActive = liveTurnActiveHint == true
      || normalizedWorkChatSessionStatus(session: session, summary: chatSummary) == "active"
    guard turnActive else { return nil }
    let name = ADESharedTheme.providerDisplayName(for: summary.provider) ?? "The agent"
    return "\(name) takes a goal between turns."
  }

  /// Chat Info's "Set a goal" (desktop `GoalCard` with no goal): the chat's
  /// provider has goals, the chat's own machine takes `chat.setGoal` (the
  /// brain picks the engine: Codex's goal API, a `/goal` turn, Muse's MSP), and
  /// no goal is in force; a live goal has the composer chip instead.
  private var chatInfoSetGoalAction: ((String) -> Void)? {
    guard let summary = composerChatSummary,
          WorkChatGoalControls.forProvider(summary.provider) != nil,
          syncService.supportsChatRemoteAction("chat.setGoal", sessionId: sessionId)
    else { return nil }
    let frame = threadModel?.frame
    let live = workChatGoalModel(
      provider: summary.provider,
      claudeGoal: frame.map(\.claudeGoal) ?? summary.claudeGoal,
      codexGoal: summary.codexGoal,
      chatGoal: frame.map(\.chatGoal) ?? summary.chatGoal
    )
    guard live == nil else { return nil }
    return { objective in Task { await runChatGoalAction("chat.setGoal", objective: objective) } }
  }

  /// Which login this chat runs on, and the switch to another one, both on the
  /// chat's own machine. Nil before the chat has a summary.
  private var chatAccountFooter: AnyView? {
    guard let summary = composerChatSummary else { return nil }
    let provider = summary.provider.lowercased()
    let status: String = normalizedWorkChatSessionStatus(session: session ?? initialSession, summary: chatSummary ?? initialChatSummary)
    let note = WorkChatAccountNote(
      provider: provider,
      instanceId: summary.instanceId,
      presetId: summary.presetId,
      credentialId: summary.credentialId,
      cacheKey: "\(chatMachineKey)|\(provider)",
      loadAccounts: chatAccountRegistryLoader(provider: provider),
      // The live turn flag wins; the session row lags it after a turn ends.
      busy: liveTurnActiveHint ?? (status == "active"),
      onSwitch: chatAccountSwitchAction
    )
    return AnyView(note)
  }

  /// The chat's pull request, as the PRs tab shows it (Overview / Files /
  /// Checks, merge controls), loaded through the PRs domain exactly as that
  /// tab loads it. The chat's own PR surfaces stay around it: the switcher
  /// between the PRs this chat links, and its PR watch. With no PR yet, the
  /// chat's own page offers to create or link one.
  @ViewBuilder
  private func chatPullRequestView(embedded: Bool) -> some View {
    if let prId = chatPullRequestId {
      if embedded {
        chatPrDetailView(prId: prId, embedded: true)
          .id(prId)
      } else {
        NavigationStack {
          chatPrDetailView(prId: prId, embedded: false)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button("Done") { prDetailsPresented = false }
              }
              ToolbarItem(placement: .topBarTrailing) {
                chatPullRequestAccessory
              }
            }
        }
        .id(prId)
      }
    } else {
      chatPrDetailsContent(embedded: embedded)
    }
  }

  private func chatPrDetailView(prId: String, embedded: Bool) -> PrDetailView {
    let repoOwner = nonEmptyTrimmed(duoPanePr?.repoOwner ?? duoPanePrSummary?.repoOwner)
    let repoName = nonEmptyTrimmed(duoPanePr?.repoName ?? duoPanePrSummary?.repoName)
    let prNumber = duoPanePr?.githubPrNumber ?? duoPanePrSummary?.githubPrNumber ?? duoPanePrTag?.githubPrNumber
    let isRemoteLane = isRemoteMachineChat || isWorkRemoteLaneId(headerMenuLaneId)
    let effectiveRouteId: String = {
      // A chat on another computer or DAEX Cloud holds a PR row UUID from that
      // remote computer, which does not exist in the focused computer's local
      // `pull_requests` table. Route by GitHub coordinates so `PrDetailView`
      // loads its full detail via `prs.getMobileGithubDetail` (and still
      // matches a local row if the focused machine happens to track the PR).
      if isRemoteLane, let repoOwner, let repoName, let prNumber, prNumber > 0 {
        return prSyntheticGitHubId(repoOwner: repoOwner, repoName: repoName, githubPrNumber: prNumber)
      }
      return prId
    }()
    let remoteLink: PrRemoteLaneLink? = {
      guard isRemoteLane,
        let parsed = workParseRemoteLaneId(headerMenuLaneId),
        let repoOwner,
        let repoName,
        let prNumber,
        prNumber > 0
      else { return nil }
      let name = lanes.first(where: { $0.id == headerMenuLaneId })?.name ?? duoPanePr?.laneName ?? duoPanePr?.headBranch ?? duoPanePrSummary?.headBranch
      return PrRemoteLaneLink(
        repoOwner: repoOwner,
        repoName: repoName,
        githubPrNumber: prNumber,
        laneId: headerMenuLaneId,
        laneName: name,
        machineKey: parsed.machineKey,
        machineName: syncService.chatMachineName(sessionId: sessionId) ?? "Remote computer"
      )
    }()
    var detail = PrDetailView(
      prId: effectiveRouteId,
      transitionNamespace: nil,
      requestedRepoOwner: repoOwner,
      requestedRepoName: repoName,
      availableLanes: lanes,
      remoteLaneLink: remoteLink
    )
    detail.embedded = embedded
    detail.embeddedHeaderAccessory = embedded ? AnyView(chatPullRequestAccessory) : nil
    return detail
  }

  /// The id the PRs tab knows the chat's PR by.
  private var chatPullRequestId: String? {
    let id = (duoPanePr?.id ?? duoPanePrSummary?.id)?.trimmingCharacters(in: .whitespacesAndNewlines)
    return id?.isEmpty == false ? id : nil
  }

  /// The chat's own controls beside the PR: which linked PR (when it links
  /// several), and Watch / Ship.
  @ViewBuilder
  private var chatPullRequestAccessory: some View {
    Group {
      if laneChatPrs.count > 1 {
        DuoPaneActionMenu(title: "Switch pull request", systemImage: "arrow.triangle.swap") {
          Picker("Pull request", selection: Binding(
            get: { duoPanePr?.id ?? "" },
            set: { selectChatPr($0) }
          )) {
            ForEach(laneChatPrs) { pr in
              Text("#\(pr.githubPrNumber) \(pr.title)").tag(pr.id)
            }
          }
        }
      }
      if let watch = duoPanePrWatch {
        DuoPaneRowOnly {
          WorkChatPrWatchChip(model: watch) { mode in Task { await setPrChatWatch(mode: mode) } }
        }
      }
    }
  }

  /// The phone's PR sheet: the PRs tab's detail at full height, or the
  /// chat's own create/link page (a medium sheet) when there is no PR yet.
  @ViewBuilder
  private var chatPullRequestSheet: some View {
    if chatPullRequestId != nil {
      chatPullRequestView(embedded: false)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    } else {
      chatPrDetailsContent
        .presentationDetents([.height(500), .large])
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.scrolls)
    }
  }

  /// The PR summary the header menu's "View PR details" shows, shared by its
  /// sheet and the pane.
  private var chatPrDetailsContent: some View {
    chatPrDetailsContent(embedded: false)
  }

  private func chatPrDetailsContent(embedded: Bool) -> some View {
    WorkChatPrDetailsSheet(
      tag: duoPanePrTag,
      pr: duoPanePr,
      summary: duoPanePrSummary,
      snapshot: prDetailsSnapshot,
      laneColor: headerMenuLaneColor,
      canCreate: canCreatePullRequestForHeaderLane,
      createBlockedReason: createPullRequestBlockedReason,
      isRefreshing: prDetailsRefreshing,
      errorMessage: prDetailsError,
      onRefresh: {
        Task { await refreshChatPrDetails(force: true) }
      },
      onCreate: {
        presentCreateLanePr()
      },
      onOpenPrsTab: {
        // The DISPLAYED PR decides, not the lane's resolved one: a PR this
        // chat linked from another lane shows in the switcher while
        // `lanePrTag` stays nil, and branching on the lane tag sent the
        // user to the creation flow instead of to the PR they picked.
        if duoPanePrTag == nil {
          openPrCreationInPrsTab()
        } else {
          openLaneOpenPr()
        }
      },
      onOpenGitHub: openLanePrOnGitHub,
      linkedPrs: laneChatPrs,
      selectedPrId: duoPanePr?.id,
      onSelectPr: { selectChatPr($0) },
      stackOffer: visibleChatStackOffer,
      linkablePrs: chatPrLinkableCatalog,
      canLink: hostReachable && !sessionId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      linkBusy: chatPrLinkBusy,
      onLinkStack: { Task { await linkChatStackOffer() } },
      onDismissStackOffer: {
        if let offer = visibleChatStackOffer {
          dismissedStackOfferKey = "\(sessionId):\(offer.stackNumber)"
        }
      },
      onLinkPr: { prId, allowCrossLane in
        Task { await linkChatPr(prId: prId, allowCrossLane: allowCrossLane) }
      },
      onUnlink: { Task { await unlinkCurrentChatPr() } },
      embedded: embedded,
      prWatch: embedded ? duoPanePrWatch : nil,
      onSetPrWatch: embedded ? { mode in Task { await setPrChatWatch(mode: mode) } } : nil
    )
  }

  /// The PR trio, with the fixture's own PR in DEBUG screenshot runs (the
  /// fixture host has no synced PR rows for the resolver to find).
  private var duoPanePrTag: LanePrTag? {
    #if DEBUG
    if let preview = DuoWorkPreviewState.pr { return preview.tag }
    #endif
    return chatDisplayPrTag
  }

  private var duoPanePr: PullRequestListItem? {
    #if DEBUG
    if let preview = DuoWorkPreviewState.pr { return preview.pr }
    #endif
    return chatDisplayPr
  }

  /// The PR page's Watch / Ship control, with the fixture's own watch in
  /// DEBUG screenshot runs (no host to read the watch from).
  private var duoPanePrWatch: WorkChatPrWatchModel? {
    #if DEBUG
    if let preview = DuoWorkPreviewState.pr, chatPrWatchModel == nil {
      return WorkChatPrWatchModel(
        prNumber: preview.tag.githubPrNumber,
        mode: "watch",
        holding: false,
        lastToldAt: nil,
        lastToldSummary: nil,
        armedByAgent: false,
        busy: false,
        error: nil,
        unknown: false
      )
    }
    #endif
    return chatPrWatchModel
  }

  private var duoPanePrSummary: PrSummary? {
    #if DEBUG
    if DuoWorkPreviewState.pr != nil { return nil }
    #endif
    return chatDisplayPrSummary
  }

  /// Opening a menu item that lives in the pane must not also present its
  /// sheet. `origin` is the corner the pane grows from: the pill row's
  /// (bottom-leading) or the toolbar's (top-trailing).
  private func showChatInfo(origin: UnitPoint = .topTrailing) {
    if duoUsesPane {
      duoPane?.open(.chatInfo, origin: origin)
      refreshChatInfoSnapshots()
      Task { await refreshRemoteSubagentSnapshots() }
    } else {
      Task { await prepareChatInfoPresentation() }
    }
  }

  private func showProof() {
    if duoUsesPane {
      duoPane?.open(.proof)
    } else {
      artifactDrawerPresented = true
    }
  }

  private func showPrDetails(origin: UnitPoint = .topTrailing) {
    if duoUsesPane {
      duoPane?.open(.pr, origin: origin)
      Task { await refreshChatPrDetails(force: true) }
    } else {
      presentChatPrDetails()
    }
  }

  /// A Tools menu item or a tile: the tool beside the thread on a wide
  /// display, its sheet or viewer on the phone (exactly what its pill opens).
  private func openChatTool(_ tab: DuoToolTab, origin: UnitPoint = .topTrailing) {
    switch tab {
    case .pr:
      showPrDetails(origin: origin)
    case .createPr:
      presentCreateLanePr()
    case .chatInfo:
      showChatInfo(origin: origin)
    case .proof:
      showProof()
    case .simulator, .android, .macDesktop, .appControl, .browser:
      if let duoPane {
        duoPane.open(tab, origin: origin)
      } else if let chip = toolsRelay.chips.first(where: { $0.duoToolTab == tab }) {
        toolsRelay.open(chip)
      }
    }
  }

  /// The running tools, as the Tools menus list them.
  private var chatToolMenuItems: [WorkChatToolMenuItem] {
    toolsRelay.chips.map { WorkChatToolMenuItem(tab: $0.duoToolTab, detail: $0.displayLabel) }
  }

  /// What the Chat Info pill says: agents or background work running now,
  /// else the proof filed. Nil when neither, so the pill only shows while
  /// something is going on.
  private var chatInfoPillModel: WorkChatInfoPillModel? {
    let runningAgents = workChatInfoSubagents(subagentSnapshots).filter { $0.status == .running }.count
    let runningBackground = workChatInfoBackgroundItems(scheduledWorkSnapshots).filter {
      $0.status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "running"
    }.count
    return WorkChatInfoPillModel(
      running: runningAgents + runningBackground,
      proof: personalChat ? 0 : artifacts.count
    )
  }

  /// The stacked layout's top half with nothing open: what can open there.
  private var duoToolTiles: some View {
    var tiles = toolsRelay.chips.map { DuoToolTiles.Tile(tab: $0.duoToolTab, detail: $0.displayLabel) }
    let current = session ?? initialSession
    if current.map(isChatSession) ?? false {
      let count = workChatInfoItemCount(subagents: subagentSnapshots, scheduledWork: scheduledWorkSnapshots)
      tiles.append(DuoToolTiles.Tile(tab: .chatInfo, detail: count > 0 ? "\(count) agents and jobs" : nil))
    }
    if showsLaneActions && !personalChat && duoHasPullRequest {
      tiles.append(DuoToolTiles.Tile(
        tab: .pr,
        detail: (duoPanePrTag?.githubPrNumber ?? duoPanePr?.githubPrNumber).map { "#\($0)" }
      ))
    }
    return DuoToolTiles(tiles: tiles) { tab in openChatTool(tab) }
  }

  /// The wide column's subtitle: machine · lane · model, the three facts that
  /// tell two chats with the same title apart. The machine goes first: a
  /// narrow column (the book pose) cuts the end of the line, and the machine
  /// is where a message sent here runs, while the model chip in the prompt
  /// box names the model too.
  private var duoChatSubtitle: String? {
    let current = session ?? initialSession
    var parts: [String] = []
    if let machine = sessionDestinationNavigationSubtitle { parts.append(machine) }
    if let current,
       let lane = nonEmptyTrimmed(workSessionLaneDisplayName(current, lanes: lanes)) {
      parts.append(lane)
    }
    let model = shortModelLabel(composerChatSummary?.model)
    if !model.isEmpty { parts.append(model) }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  /// The wide chat's toolbar: Chat Info, Tools and ⋯, drawn from the same
  /// menu model as the phone's ⋯ (DuoWorkSplit.swift).
  private func duoChatRail(_ pane: DuoWorkPaneModel) -> DuoChatRail {
    let current = session ?? initialSession
    let menu = current.map(headerMenuModel) ?? WorkChatHeaderMenuModel(
      chatInfoCount: 0,
      artifactCount: 0,
      showsLaneActions: false,
      prTag: nil,
      prGitHubUrlAvailable: false,
      prLinkCopied: false,
      laneAvailable: false,
      createPrBlockedReason: nil,
      sessionPinned: false,
      sessionIdCopied: false,
      sessionDeepLinkCopied: false,
      showsProof: false,
      showsPinAction: false,
      showsSessionLink: false
    )
    let isChat = current.map(isChatSession) ?? false
    return DuoChatRail(
      pane: pane,
      model: DuoChatRailModel(
        title: sessionDestinationNavigationTitle,
        subtitle: duoChatSubtitle,
        provider: composerChatSummary?.provider ?? current?.toolType,
        menu: menu,
        session: current,
        isChat: isChat,
        prBadge: duoPrLabelInHeader ? chatPrBadgeModel : nil,
        laneShare: chatLaneShareState
      ),
      showsSidebarButton: !duoShowsSidebar && onDuoToggleSidebar != nil,
      actions: DuoChatRailActions(
        onToggleSidebar: onDuoToggleSidebar,
        onChatInfo: { showChatInfo() },
        onOpenTool: { openChatTool($0) },
        onOpenCloudIphone: { cloudIphonePresented = true },
        onCreatePullRequest: { presentCreateLanePr() },
        onOpenLane: { openSessionLane() },
        onRename: { presentSessionRename() },
        onRestartAgent: { Task { await restartAgentSession(stopFirst: false) } },
        onCopySessionId: { copyCurrentSessionId() },
        onCopySessionDeepLink: { copyCurrentSessionDeepLink() },
        onTogglePinned: { Task { await toggleCurrentSessionPinned() } },
        onDelete: { Task { await deleteCurrentChatSession() } }
      )
    )
  }

  /// The chat's PR as a badge (the pill above the composer, or the header
  /// label), or nil when the chat shows none.
  private var chatPrBadgeModel: WorkChatPrBadgeModel? {
    guard WorkChatLanePrPolicy(showsLaneActions: showsLaneActions).rendersPrBadge else { return nil }
    return workChatPrBadgeModel(
      tag: duoPanePrTag,
      pr: duoPanePr,
      summary: duoPanePrSummary,
      linkedCount: laneChatPrs.count
    )
  }

  /// The PR shows as a label in the chat's header while the chat has the room
  /// for it: held landscape on the Duo, alone on the right (no pane beside
  /// it). Squeezed (pane open, upright, iPad, phone) it is the pill instead.
  private var duoPrLabelInHeader: Bool {
    duoPane != nil && duoLayout.hasEdgeBar && !duoPaneOpen && duoWorkFamily != .tall
      && duoColumnWidth >= DuoWorkMetrics.headerPrMinColumnWidth
  }

  /// DEBUG screenshots only: opens the fixture's tool tab once the chat is up.
  private var duoPanePreviewKey: String {
    #if DEBUG
    "\(sessionId)|\(duoPaneOpen)|\(duoPane?.toolTabs.count ?? 0)"
    #else
    ""
    #endif
  }

  private func openDuoPreviewTabIfNeeded() {
    #if DEBUG
    guard WorkRootPreviewFixture.active != nil,
          let tab = DuoWorkPreviewState.tab,
          DuoWorkPreviewState.openedSessions.insert(sessionId).inserted
    else { return }
    if tab == .chatInfo { refreshChatInfoSnapshots() }
    if duoPane != nil {
      // The lane's screen and App Control stream from drawn stand-ins in a
      // fixture; seeded here because the tab can open before the chips' poll.
      if tab == .macDesktop || tab == .appControl {
        let state = DuoWorkPreviewState.laneTools?.state
        duoPane?.open(tab, seed: DuoToolSeed(
          macDesktop: state?.macDesktop,
          appControl: state?.appControl,
          appControlStream: true,
          macDesktopStream: true
        ))
      } else {
        duoPane?.open(tab)
      }
    } else {
      // The phone layout: the sheet the pill opens, once the push has landed.
      Task { @MainActor in
        try? await Task.sleep(for: .milliseconds(900))
        openChatTool(tab)
      }
    }
    #endif
  }

  private func headerMenuModel(_ session: TerminalSessionSummary) -> WorkChatHeaderMenuModel {
    WorkChatHeaderMenuModel(
      // Chat Info now owns subagents + background + schedule, so its badge count
      // is the sum across all three sections (mirrors desktop's chat-info pane).
      chatInfoCount: workChatInfoItemCount(
        subagents: subagentSnapshots,
        scheduledWork: scheduledWorkSnapshots
      ),
      artifactCount: artifacts.count,
      showsLaneActions: showsLaneActions && !personalChat,
      prTag: lanePrTag,
      prGitHubUrlAvailable: !lanePrGitHubUrlString.isEmpty,
      prLinkCopied: prLinkCopied,
      laneAvailable: !headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      createPrBlockedReason: createPullRequestBlockedReason,
      sessionPinned: session.pinned,
      sessionIdCopied: sessionIdCopied,
      sessionDeepLinkCopied: sessionDeepLinkCopied,
      sessionId: session.id,
      sessionMuted: pushNotificationService.isSessionMuted(session.id),
      showsProof: !personalChat,
      showsPinAction: !personalChat,
      accountPinId: personalChat ? accountChatPinId(sessionId: session.id) : nil,
      showsSessionLink: !personalChat,
      showsRename: !CursorCloudNaming.ownsName(
        composerChatSummary?.cursorCloudAgentId ?? session.cursorCloudAgentId
      ),
      // Optional on mobile: an older host has no restart, and the item hides.
      showsRestartAgent: syncService.supportsChatRemoteAction("chat.restartSession", sessionId: session.id),
      tools: personalChat ? [] : chatToolMenuItems,
      // Only while the account has the ADE Cloud iPhone on (the account
      // server's answer): anyone else sees no button at all.
      showsCloudIphone: !personalChat && AccountCloudStore.shared.account?.phoneOn == true
        && syncService.supportsChatRemoteAction("cloudPhone.status", sessionId: sessionId),
      hasPullRequest: showsLaneActions && !personalChat && duoHasPullRequest,
      canCreatePullRequest: showsLaneActions && !personalChat && !duoHasPullRequest
        && canCreatePullRequestForHeaderLane,
      actionsKey: chatActionsKey(session)
    )
  }

  /// Everything the shared actions list draws from the session, so an open
  /// ⋯ is rebuilt when (and only when) one of its items would change.
  private func chatActionsKey(_ session: TerminalSessionSummary) -> String {
    let summary = composerChatSummary
    let muted = pushNotificationService.prefs.mutedSessionIds.contains(session.id)
    var parts: [String] = [session.id, session.title, session.status]
    parts.append(session.pinned ? "pinned" : "-")
    parts.append(session.isSnoozed() ? "snoozed" : "-")
    parts.append(session.settledAt ?? "-")
    parts.append(session.attentionRequestedAt ?? "-")
    parts.append(String(describing: summary?.spawnKind))
    parts.append(summary?.orchestrationParentSessionId ?? "-")
    parts.append(muted ? "muted" : "-")
    return parts.joined(separator: "|")
  }

  /// Follows the switcher: "Open on GitHub" must open the PR on screen, not the
  /// one the resolver happened to pick first.
  var lanePrGitHubUrlString: String {
    (chatDisplayPrTag?.githubUrl ?? chatDisplayPr?.githubUrl ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var headerMenuLaneColor: Color? {
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !laneId.isEmpty,
          let lane = lanes.first(where: { $0.id == laneId })
    else { return nil }
    return LaneColorPalette.color(forHex: lane.color)
  }

  private var canCreatePullRequestForHeaderLane: Bool {
    guard hostReachable else { return false }
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !laneId.isEmpty else { return false }
    if let eligibility = prCreateCapabilities?.lanes.first(where: { $0.laneId == laneId }) {
      return eligibility.canCreate
    }
    if let capabilities = prCreateCapabilities {
      return capabilities.canCreateAny
    }
    return !lanes.isEmpty
  }

  private var createPullRequestBlockedReason: String? {
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !laneId.isEmpty else { return nil }
    let reason = prCreateCapabilities?
      .lanes
      .first(where: { $0.laneId == laneId })?
      .blockedReason?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard let reason, !reason.isEmpty else { return nil }
    return reason
  }

  @ViewBuilder
  private var chatCreatePrWizardSheet: some View {
    chatCreatePrWizard(embedded: false)
    .presentationDetents([.large])
    .presentationDragIndicator(.visible)
    .presentationContentInteraction(.scrolls)
  }

  /// The create-PR form: a sheet on the phone, the pane on a wide display.
  private func chatCreatePrWizard(embedded: Bool) -> some View {
    let laneId = headerMenuLaneId.trimmingCharacters(in: .whitespacesAndNewlines)
    var wizard = CreatePrWizardView(
      lanes: lanes,
      createCapabilities: prCreateCapabilities,
      initialLaneId: laneId.isEmpty ? nil : laneId,
      onCreateSingle: handleChatCreateSinglePr
    )
    wizard.embedded = embedded
    return wizard
      .environmentObject(syncService)
      .task { await loadPrCreateCapabilitiesIfNeeded() }
  }

  var sessionDestinationZoomTransitionId: String? {
    transitionNamespace == nil ? nil : "work-container-\(sessionId)"
  }

  /// The chrome this destination draws: the wide column's is the rail around the split.
  private var sessionChromeMode: WorkSessionNavigationChrome {
    duoUsesPane || isFullScreenTerminalSession ? .embedded : navigationChrome
  }

  /// Terminal sessions render `TerminalSessionScreen`, which brings its own
  /// slim full-bleed top bar — the shared pushed-detail chrome would stack a
  /// second header on top of it.
  private var isFullScreenTerminalSession: Bool {
    guard let current = session ?? initialSession else { return false }
    return !isChatSession(current)
  }

  private var scheduledWorkCancelAction: (@MainActor (WorkScheduledWorkSnapshot) async -> Void)? {
    guard syncService.canInvokeChatRemoteAction("chat.cancelScheduledWork", sessionId: sessionId) else {
      return nil
    }
    return { item in
      do {
        let result = try await syncService.cancelScheduledWork(sessionId: sessionId, scheduleId: item.id)
        applyScheduledWorkCancellationResult(result)
        await refreshChatSummaryFromHost()
        refreshScheduledWorkSnapshots()
      } catch {
        errorMessage = error.localizedDescription
      }
    }
  }

  private var scheduledWorkPauseAction: (@MainActor (Bool) async -> Void)? {
    guard syncService.canInvokeChatRemoteAction("chat.setScheduledWorkPaused", sessionId: sessionId) else {
      return nil
    }
    return { paused in
      await setScheduledWorkPausedOptimistically(paused)
    }
  }

  private var stopTaskAction: (@MainActor (String) async -> Void)? {
    guard syncService.canInvokeChatRemoteAction("chat.stopTask", sessionId: sessionId) else {
      return nil
    }
    return { taskId in
      await stopChatTask(taskId: taskId)
    }
  }

  @MainActor
  private func setScheduledWorkPausedOptimistically(_ paused: Bool) async {
    let previousSummary = composerChatSummary
    if var optimisticSummary = previousSummary {
      optimisticSummary.scheduledWorkPaused = paused
      chatSummary = optimisticSummary
      lastKnownChatSummary = optimisticSummary
    }

    do {
      let result = try await syncService.setScheduledWorkPaused(sessionId: sessionId, paused: paused)
      if var confirmedSummary = composerChatSummary {
        confirmedSummary.scheduledWorkPaused = result.paused
        confirmedSummary.nextWakeAt = result.nextWakeAt
        chatSummary = confirmedSummary
        lastKnownChatSummary = confirmedSummary
      }
      await refreshChatSummaryFromHost()
      refreshScheduledWorkSnapshots()
    } catch {
      if let previousSummary {
        chatSummary = previousSummary
        lastKnownChatSummary = previousSummary
      }
      errorMessage = error.localizedDescription
    }
  }

  /// The chat column is type-erased in two places on purpose
  /// (`chatColumnBody`, `chatColumnPresentations`). Written as one chain, its
  /// ~40 modifiers are a single nested generic type, and the Swift runtime
  /// builds its metadata on the main thread the first time a chat opens:
  /// seconds on a phone (Sentry ADE-IOS-R/S). `AnyView` breaks the chain into
  /// small types; the identity of each piece is stable.
  var body: some View {
    Group {
      if let duoPane {
        // The wide Work detail column: ONE stack around the thread and the
        // tools pane, so its toolbar is the rail along the Duo's curved edge
        // and nothing inside it declares toolbar items of its own
        // (DuoWorkSplit.swift).
        NavigationStack {
          DuoWorkChatPaneSplit(
            isOpen: duoPaneOpen,
            origin: duoPane.origin,
            showsIdle: true,
            stagePane: duoPane,
            chat: { chatColumnBody },
            tools: { duoToolsPane },
            idle: { duoToolTiles }
          )
          // The fold between thread and pane is empty space; it shows the
          // page, not the stack's default white.
          .background(ADEColor.pageBackground.ignoresSafeArea())
          .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { width in
            if duoColumnWidth != width { duoColumnWidth = width }
          }
          .modifier(duoChatRail(duoPane))
        }
      } else {
        // Every pushed chat, the CTO composer and the hub quick look keep
        // today's hierarchy exactly.
        chatColumnBody
      }
    }
    .task(id: duoPanePreviewKey) { openDuoPreviewTabIfNeeded() }
    // The shell folds its sidebar away while the tools column is up, and only
    // while this chat is the one on screen. The destination's own lifetime is
    // the right clock: leaving the chat or the tab clears it, and coming back
    // re-asserts it from the pane's state.
    .onAppear { syncDuoShellSidebar() }
    .onDisappear { DuoShellChrome.shared.setSidebarPreferredHidden(false) }
    .onChange(of: duoPaneOpen) { _, _ in syncDuoShellSidebar() }
    // A plain chat's ⋯ offers "Make this a scout": made on the chat's own machine.
    .environment(\.workChatMakeScout, personalChat ? { makeScoutPresented = true } : nil)
    // Its ⋯ Pin is the account pin: read the account's pins once if nothing has yet.
    .task(id: personalChat) {
      guard personalChat, !BotsStore.shared.loaded, !BotsStore.shared.loading else { return }
      await BotsStore.shared.reload()
    }
    .sheet(isPresented: $makeScoutPresented) {
      MakeScoutFromChatSheet(
        store: BotsStore.shared,
        sessionId: sessionId,
        chatTitle: composerChatSummary?.title ?? session?.title,
        machineKey: personalChatMachineKey,
        machineName: syncService.chatMachineName(sessionId: sessionId) ?? "this computer",
        // The plain chat is gone: leave it (the Chats list opens the scout).
        onMade: { _ in dismiss() }
      )
    }
  }

  private func syncDuoShellSidebar() {
    DuoShellChrome.shared.setSidebarPreferredHidden(duoUsesPane && duoPaneOpen)
  }

  /// The chat as it has always been: header chrome, transcript, composer, and
  /// the sheets those surfaces present. A wide display only changes where it
  /// sits, never what it is.
  private var chatColumnPresentations: some View {
    AnyView(sessionDestinationRoot)
      // A chat on an ADE Cloud computer: its state shows at the top, and an
      // asleep one reads from the saved copy. Opening it never wakes the
      // computer; a send does.
      .showsCloudLaneState(
        fleetKey: sessionCloudMachineKey,
        // Asleep and waking show on the header's cloud button. Embedded
        // chrome (the Duo's split rail, a side chat, a full-screen terminal)
        // has no header here, so it keeps the lines.
        restingStateInHeader: sessionChromeMode != .embedded,
        // A chat with no cached row loaded nothing while the computer slept:
        // read it now that the computer answers.
        onAwake: { await loadMissingSessionWhenLive() }
      )
      // Messages ADE Cloud holds for this chat until its computer is up:
      // the thread draws them (`cloudHeldThread`); this follows the queue.
      .followsCloudQueue(fleetKey: sessionCloudMachineKey, sessionId: sessionId)
      // The chat's machine's memory, for the header's stress badge: read
      // while this chat shows and its machine is connected (never a wake).
      .watchesMachineMemory(fleetKey: sessionCloudMachineKey)
      // A deleted computer's chat continued on the computer that took its
      // lane: once that one joins, this screen moves to it in place (the
      // draft and the scroll place stay), never while a send is out.
      .onChange(of: syncService.cloudMovedChatContext(sessionId: sessionId, from: chatContext)?.machineKey, initial: true) { _, _ in
        Task { await followMovedCloudChat() }
      }
      // Its computer deleted while this screen shows: the next read moves it
      // to the saved copy (no restart).
      .onChange(of: syncService.cloudDeletedChatContext(sessionId: sessionId, fleetKey: sessionCloudMachineKey, from: chatContext)?.machineKey) { _, _ in
        Task { await followMovedCloudChat() }
      }
      .onChange(of: chatDestinationVisible) { _, _ in
        Task { await followMovedCloudChat() }
      }
      .onChange(of: sending) { _, _ in
        Task { await followMovedCloudChat() }
      }
      // The new computer's machine row can land after the saved chats that
      // name it (its own list read): the move needs both, and this screen
      // does not otherwise redraw for the account's machines.
      .onReceive(AccountService.shared.$machines.map { $0.map(\.machineKey) }.removeDuplicates().dropFirst()) { _ in
        Task { await followMovedCloudChat() }
      }
      // The phone can learn that this chat rests on an ADE Cloud computer
      // only after it opened (the account's computers still loading, a link
      // that just dropped): read the saved copy then, never wait for a wake.
      .onChange(of: savedCloudCopyAccountKey) { _, accountKey in
        guard accountKey != nil, threadModel?.frame?.transcript.isEmpty ?? true,
              let key = syncService.chatThreadKey(for: sessionId) else { return }
        syncService.chatThreadRequestSnapshot(key, reason: "saved copy reachable")
      }
      // The wake can return before this chat's link reads as live.
      .onChange(of: isLiveAndReachable) { _, live in
        guard live, session == nil, initialLoadCompleted else { return }
        Task { await loadMissingSessionWhenLive() }
      }
      .workSessionNavigationChrome(
        // The wide column's chrome is the rail around the split (`body`).
        mode: sessionChromeMode,
        title: sessionDestinationNavigationTitle,
        subtitle: sessionDestinationNavigationSubtitle,
        leadingSymbol: "sidebar.left",
        leadingLabel: duoShowsSidebar ? "Hide chats" : "Show chats",
        leadingIdentifier: "Duo.Work.SidebarToggle",
        // A split column has no stack to pop: the leading control is the
        // sidebar toggle, and only the delete path uses `onDuoBack`.
        onBack: duoUsesPane ? onDuoToggleSidebar : onDuoBack,
        railControls: { AnyView(sessionRailControls) },
        trailingControls: { sessionHeaderTrailingControls }
      )
      // No zoom navigation transition here: a zoom-pushed screen closes on a
      // downward swipe, so pulling down at the top of the thread (to load
      // older messages) closed the chat. Back is the button or the edge swipe.
      .adeAnalyticsScreen(.workSession)
      .sheet(item: $fullscreenImage) { image in
        WorkFullscreenImageView(image: image)
      }
      .sheet(isPresented: $sideChatPanelPresented) {
        sideChatPanel
      }
      .sheet(isPresented: $chatInfoPresented) {
        chatInfoDetailsContent
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
          .task {
            await refreshRemoteSubagentSnapshots()
          }
      }
      .sheet(isPresented: $githubIssueAttachPresented) {
        WorkGitHubIssuePickerSheet(syncService: syncService) { issue, repo in
          githubIssueAttachPresented = false
          Task { await attachGitHubIssueToChat(issue, repo: repo) }
        }
      }
      .sheet(item: $laneMoveSheetSource) { source in
        LaneMoveSheet(source: source)
      }
      .sheet(isPresented: $cloudIphonePresented) {
        CloudIphoneSheet(sessionId: sessionId, syncService: syncService)
          .presentationDetents([.large])
          .presentationDragIndicator(.visible)
      }
      .sheet(isPresented: $createPrPresented) {
        chatCreatePrWizardSheet
      }
      .sheet(isPresented: $prDetailsPresented, onDismiss: {
        if createPrAfterDetailsDismiss {
          createPrAfterDetailsDismiss = false
          createPrPresented = true
        }
      }) {
        chatPullRequestSheet
      }
      .task(id: prChatWatchTaskKey) {
        await refreshPrChatWatch()
      }
      .alert("Stop the turn and restart?", isPresented: $restartStopTurnConfirmPresented) {
        Button("Cancel", role: .cancel) {}
        Button("Stop and restart", role: .destructive) {
          Task { await restartAgentSession(stopFirst: true) }
        }
      } message: {
        Text("The agent is mid-turn. Restarting stops this turn and any background jobs it started. The conversation is kept.")
      }
      .alert("Rename session", isPresented: $sessionActionRenamePresented) {
        TextField("Title", text: $sessionActionRenameText)
        Button("Cancel", role: .cancel) {
          sessionActionRenameText = ""
        }
        Button("Save") {
          let title = sessionActionRenameText
          Task { await submitCurrentSessionRename(title) }
        }
      } message: {
        Text("Give this session a clearer title for search, pinning, and activity tracking.")
      }
  }

  /// Type-erased in two places on purpose (see `body`): written as one chain,
  /// these ~40 modifiers are one nested generic type whose metadata the Swift
  /// runtime builds on the main thread the first time a chat opens.
  private var chatColumnBody: some View {
    AnyView(chatColumnPresentations)
      .onAppear {
        ChatOpenCloseTiming.destinationAppeared(sessionId: sessionId)
        chatDestinationVisible = true
        syncService.noteChatDestinationAppeared(sessionId: sessionId)
        // Install remote routing synchronously with presentation so the first
        // user interaction cannot race the async load task and accidentally
        // fall back to the active project.
        registerChatCommandScope()
        attachThreadModel()
        syncThreadOverlays()
        // Same run-loop turn as the attach: the subscribe (with the engine's
        // durable resume point when the host has one) goes out before the
        // summary/artifact loads below.
        openThreadSubscriptionIfNeeded()
        // The reader is in the chat now; its alerts in Notification Center
        // have done their job.
        let openedSessionId = sessionId
        Task { await PushNotificationService.shared.removeDeliveredNotifications(sessionId: openedSessionId) }
      }
      .onChange(of: isCrossProject) { wasForeign, isForeign in
        switch hubChatActivationScopeTransition(wasForeign: wasForeign, isForeign: isForeign) {
        case .rebindToActive:
          hubActivationRebindTask?.cancel()
          // Drop foreign routing on this turn so Send/approve cannot keep
          // targeting a project that is now the active one.
          syncService.clearCrossProjectChatScope(sessionId: sessionId)
          hubActivationRebindTask = Task { await rebindChatAfterHubActivation() }
        case .restoreForeign:
          hubActivationRebindTask?.cancel()
          if let announcedLaneId {
            syncService.releaseLaneOpen(laneId: announcedLaneId)
            self.announcedLaneId = nil
          }
          // Register before any await. A send can land in the same turn as the
          // rollback; without this, chatCommandScopeBySession is empty and the
          // message routes to the restored active project instead of the owner.
          registerChatCommandScope()
          hubActivationRebindTask = Task { await restoreForeignChatScopeAfterActivationRollback() }
        case .none:
          break
        }
      }
      .task {
        // Cross-project "quick look": register the foreign scope BEFORE load()
        // so every summary/send routes to that project without switching the
        // phone's active project.
        registerChatCommandScope()
        if session == nil {
          session = initialSession
        }
        if chatSummary == nil {
          chatSummary = initialChatSummary
          // A model change heard on an earlier visit is not news to this one:
          // the chat opens on its summary, and only a later change applies.
          appliedLiveModelChangeStamp = syncService.chatLiveModelChanges[sessionId]?.stamp ?? 0
        }
        if lastKnownChatSummary == nil {
          lastKnownChatSummary = initialChatSummary
        }
        if initialOpeningPromptNeedsManualRetry, let initialOpeningPrompt {
          composerDraftRestore = WorkChatComposerDraftRestore(text: initialOpeningPrompt)
          openingDeliveryWarning = SyncRequestTimeout.chatSendMessage
        }
        stageInitialOpeningPromptEchoIfNeeded()
        let wasLiveBeforeLoad = isLiveAndReachable
        await load()
        initialLoadCompleted = true
        // The computer answered while that load ran (a cloud wake): read the
        // chat once more instead of showing it as unavailable.
        if !wasLiveBeforeLoad, session == nil {
          await loadMissingSessionWhenLive()
        }
        await sendInitialOpeningPromptIfNeeded()
        refreshChatInfoSnapshots()
        // Remote subagent probing hits the host; skip the eager pass for a
        // cross-project quick look (the drawer still loads it on demand).
        if !isRemoteOnlyChat {
          await refreshRemoteSubagentSnapshots()
        }
      }
      .onChange(of: threadModel?.frame?.revision) { _, _ in
        handleThreadFrameApplied()
      }
      .onChange(of: threadOverlayInputs) { _, _ in
        syncThreadOverlays()
      }
      .onChange(of: workChatTranscriptPreferenceStatus(
        sessionStatus: normalizedWorkChatSessionStatus(session: session, summary: chatSummary),
        liveTurnActiveHint: liveTurnActiveHint
      )) { previous, current in
        // On the active -> non-active transition, force a canonical refresh so
        // any staged steers the host delivered at turn end stop lingering when
        // their graduation events never reached the phone. Keyed on the effective
        // status (which downgrades a stale-active row to idle via the fresher
        // liveTurnActiveHint) so the belt still fires when the row lags.
        guard previous == "active", current != "active" else { return }
        sponsoredTurnsEnded += 1
        Task { await reconcileOptimisticSteersAfterTurnEnd() }
      }
      .task(id: sessionRowObservationKey) {
        // A cross-project quick look has no local DB row for this session (only
        // the active project is mirrored) — status comes from the streamed
        // chat summary / turn hint instead.
        guard !isRemoteOnlyChat else { return }
        // Session rows arrive through CRDT-backed local DB updates, not chat
        // event streams. Observe work projection changes without also poking
        // proof refresh state on every normal chat revision.
        try? await Task.sleep(nanoseconds: 320_000_000)
        guard !Task.isCancelled else { return }
        // The session row is the status source for the stop button and the
        // poll-loop gate. Without this re-read, a turn started on desktop
        // while this view is open in an idle state never updates the local
        // @State row — the chat streams output but renders as frozen
        // (pollIfNeeded bails on non-active status and nothing else
        // observes the DB).
        guard shouldRefreshSessionRowFromLocalStore() else { return }
        await refreshSessionRowFromLocalStore()
      }
      .task(id: artifactObservationKey) {
        // The key is the phone's replica, which cannot describe a chat of
        // another project or machine; that chat reads its proof on open and
        // when a citation names proof its list lacks.
        guard !isRemoteOnlyChat else { return }
        // Proof rows arrive through their own projection. Keep this separate
        // from work row refreshes so live chat deltas don't churn artifact
        // loading state.
        try? await Task.sleep(nanoseconds: 320_000_000)
        guard !Task.isCancelled else { return }
        await refreshArtifacts(force: false)
      }
      .task(id: session?.laneId ?? initialSession?.laneId ?? "") {
        await syncLanePresence()
      }
      // The lane's share mark in the header: its machine's list, read at
      // most once a minute.
      .laneShareStatusRefresh(laneId: chatLaneShareLaneId, sync: syncService)
      // Pricing v3: whether this chat holds the account's live cloud iPhone (one
      // read per phone and per finished turn; none while the account has no live phone).
      .task(id: "\(sessionId)|\(accountCloud.account?.pricing?.phone?.phoneId ?? "")|\(sponsoredTurnsEnded)") {
        sponsoredHeldPhoneId = await cloudHeldPhoneId(sessionId: sessionId)
      }
      .task(id: headerMenuPrLookupKey) {
        // PR + lane presence lookups read the active project's caches; skip
        // them for a cross-project quick look (the header hides lane/PR actions).
        guard !isRemoteOnlyChat else { return }
        // A chat with no lane PR of its own (CTO) never resolves one — the
        // create-PR capabilities probe backs the same hidden header items.
        guard resolvesLanePr else { return }
        await resolveLaneOpenPr(for: headerMenuLaneId)
        await loadPrCreateCapabilitiesIfNeeded()
      }
      .task(id: pollingKey) {
        await pollIfNeeded()
      }
      .task(id: sessionId) {
        await runEmptyThreadProbe()
      }
      .task(id: threadCommentsRefreshKey) {
        guard isLiveAndReachable, syncService.supportsThreadComments(sessionId: sessionId) else { return }
        // Best effort: the live `session_meta_updated` path keeps it current.
        try? await syncService.refreshThreadComments(sessionId: sessionId)
      }
      .task(id: cursorCloudMirrorWatchKey) {
        let watchId = sessionId
        let agentId = composerChatSummary?.cursorCloudAgentId?
          .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard scenePhase == .active, !agentId.isEmpty else { return }
        await syncService.watchCursorCloudMirror(sessionId: watchId, watching: true)
        await withTaskCancellationHandler {
          while !Task.isCancelled {
            do {
              try await Task.sleep(nanoseconds: 3_600_000_000_000)
            } catch {
              break
            }
          }
        } onCancel: {
          Task {
            await syncService.watchCursorCloudMirror(sessionId: watchId, watching: false)
          }
        }
      }
      .onChange(of: chatSummary) { _, newValue in
        // Latch the last non-nil summary so the composer's model/permission
        // controls survive a transient nil while this view stays mounted.
        if let newValue {
          lastKnownChatSummary = newValue
        }
        refreshScheduledWorkSnapshots()
      }
      .onChange(of: hostPendingInputItemId) { _, _ in
        // The host's open card feeds the subagents' "needs you" marks.
        refreshSubagentSnapshots()
      }
      .onChange(of: chatInfoPresented) { _, presented in
        handleChatInfoPresentationChange(presented)
      }
      .onChange(of: chatChildRoster) { _, _ in
        refreshSubagentSnapshots()
      }
      .onReceive(remoteRosterTitlePublisher) { title in
        followRemoteRosterTitle(title)
      }
      // A model change heard live shows at once. The summary is then read
      // once, for what a model change takes with it (Fast, the preset).
      .onReceive(syncService.chatLiveModelChangeHeard.filter { [sessionId] in $0 == sessionId }) { _ in
        reconcileChatSummaryModeFromCacheIfNeeded()
        Task { await refreshChatSummaryFromHost() }
      }
      // One subscription while the chat has no row; it ends with the first row.
      .task(id: RemoteRosterRowWait(sessionId: sessionId, machineKey: remoteRosterRowMachineKey, waiting: session == nil)) {
        await adoptRemoteRosterRowWhenListed()
      }
      .onDisappear {
        chatDestinationVisible = false
        syncService.noteChatDestinationDisappeared(sessionId: sessionId)
        detachThreadModel()
        // The next appearance re-retains the stream (cancelling the delayed
        // unsubscribe scheduled below) and resumes it if it closed.
        threadSubscriptionOpened = false
        ChatThreadSignposts.cancelOpen(sessionId: sessionId)
        hubActivationRebindTask?.cancel()
        hubActivationRebindTask = nil
        if let announcedLaneId {
          syncService.releaseLaneOpen(laneId: announcedLaneId)
          self.announcedLaneId = nil
        }
        cleanupLoadedArtifactContent()
        postSendRefreshTask?.cancel()
        postSendRefreshTask = nil
        let wasCrossProject = isCrossProject
        let wasPersonalChat = personalChat
        if wasCrossProject || wasPersonalChat {
          Task { @MainActor in
            // The same chat opened again while this screen left (a
            // notification tap, a Hub cover): that screen owns the stream
            // and the routing scope now.
            guard !syncService.chatDestinationIsVisible(sessionId: sessionId) else { return }
            try? await syncService.unsubscribeFromChatEvents(sessionId: sessionId)
            // Preserve routing through the unsubscribe payload, then drop it
            // so a later ordinary project chat with the same id cannot inherit
            // the foreign/runtime scope.
            if wasCrossProject {
              syncService.clearCrossProjectChatScope(sessionId: sessionId)
            } else {
              syncService.clearPersonalChatScope(sessionId: sessionId)
            }
          }
        } else if let currentSession = session ?? initialSession,
                  isChatSession(currentSession),
                  // As above: a screen already showing this chat keeps it.
                  !syncService.chatDestinationIsVisible(sessionId: sessionId) {
          syncService.scheduleChatEventUnsubscribe(sessionId: sessionId)
        }
      }
  }

  /// Foreign Hub open → owning project committed. The switch tears the socket
  /// and clears chat subscriptions; clearing the scope map alone would leave
  /// this session unsubscribed. Rebind onto the active-project stream.
  @MainActor
  func rebindChatAfterHubActivation() async {
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else { return }
    syncService.clearCrossProjectChatScope(sessionId: sessionId)
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else { return }
    guard let currentSession = session ?? initialSession, isChatSession(currentSession) else {
      return
    }
    syncService.retainChatEventSubscription(sessionId: sessionId)
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else {
      syncService.scheduleChatEventUnsubscribe(sessionId: sessionId)
      return
    }
    // The scope changed, so the engine key did too: attach the active-project
    // engine before its snapshot arrives.
    rebindThreadModelIfNeeded()
    _ = try? await syncService.subscribeToChatEvents(sessionId: sessionId, requestSnapshot: true)
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else {
      syncService.scheduleChatEventUnsubscribe(sessionId: sessionId)
      return
    }
    await syncLanePresence()
  }

  /// Activation committed, then `switchToDesktopProject` restored the previous
  /// project. Foreign scope was cleared on the way in; put it back so send and
  /// transcript stay on the chat's owner.
  @MainActor
  func restoreForeignChatScopeAfterActivationRollback() async {
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else { return }
    if let announcedLaneId {
      syncService.releaseLaneOpen(laneId: announcedLaneId)
      self.announcedLaneId = nil
    }
    registerChatCommandScope()
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else { return }
    guard let currentSession = session ?? initialSession, isChatSession(currentSession) else {
      return
    }
    syncService.retainChatEventSubscription(sessionId: sessionId)
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else {
      syncService.scheduleChatEventUnsubscribe(sessionId: sessionId)
      return
    }
    rebindThreadModelIfNeeded()
    _ = try? await syncService.subscribeToChatEvents(sessionId: sessionId, requestSnapshot: true)
    guard hubChatShouldContinueActivationRebind(
      destinationVisible: chatDestinationVisible,
      taskCancelled: Task.isCancelled
    ) else {
      syncService.scheduleChatEventUnsubscribe(sessionId: sessionId)
      return
    }
  }

  func registerChatCommandScope() {
    workRegisterChatCommandScope(
      syncService,
      sessionId: sessionId,
      personalChat: personalChat,
      personalChatMachineKey: personalChatMachineKey,
      crossProjectContext: chatContext
    )
  }

  var sessionDestinationRoot: some View {
    let bodyStart = CACurrentMediaTime()
    defer { ScrollDiagnostics.shared.record(.destinationBody, since: bodyStart) }
    return sessionDestinationRootContent
  }

  /// In the Duo's detail column the terminal has no stack to pop: its
  /// leading control brings the sessions list back, as a chat's does.
  private var terminalLeadingControl: TerminalLeadingControl {
    guard duoUsesPane else { return .back }
    if duoShowsSidebar { return .none }
    guard let onDuoToggleSidebar else { return .none }
    return .showChats {
      ADEHaptics.light()
      onDuoToggleSidebar()
    }
  }

  @ViewBuilder
  private var sessionDestinationRootContent: some View {
    if let session {
      if isChatSession(session) {
        chatSessionDestinationRoot(for: session)
      } else {
        TerminalSessionScreen(
          session: session,
          laneName: workSessionLaneDisplayName(session, lanes: lanes),
          leading: terminalLeadingControl
        )
          .environmentObject(syncService)
      }
    } else {
      if initialLoadCompleted, let held = cloudHeldThread(frame: nil) {
        // A cloud chat with no cached row yet: its held messages still
        // show, with their Cancel or Put back, until it loads.
        WorkChatConnectingFrame(
          machineName: sessionDestinationNavigationSubtitle,
          held: held,
          sessionId: sessionId,
          unavailableNotice: "This chat loads when its \(Brand.cloudName) computer is up."
        )
      } else if initialLoadCompleted {
        ADEEmptyStateView(
          symbol: "bubble.left.and.bubble.right",
          title: "Session unavailable",
          message: "This session is no longer cached on the phone. Reconnect and refresh Work to restore it."
        )
        .adeScreenBackground()
      } else {
        connectingFrame
      }
    }
  }

  @ViewBuilder
  private func chatSessionDestinationRoot(for session: TerminalSessionSummary) -> some View {
    if let threadModel {
      // Keyed on the engine too: a Hub activation moves the chat to another
      // scope's engine, and the transcript view's scroll state belongs to one.
      duoFixtureChatView(makeWorkChatSessionView(for: session, thread: threadModel))
        // The prompt box names the computer the chat runs on.
        .environment(\.workChatComposerMachineName, syncService.chatMachineName(sessionId: sessionId))
        // The label opens "Move this lane to" when the chat's lane can move.
        .environment(\.workChatComposerLaneMove, composerLaneMoveAction(for: session))
        .id("main-\(session.id)-\(threadModel.key.description)")
    } else {
      connectingFrame
    }
  }

  /// The machine label's move: the chat's lane, from wherever it is. A side
  /// chat follows its main chat and moves with it, so its label stays a label.
  private func composerLaneMoveAction(for session: TerminalSessionSummary) -> WorkComposerLaneMoveAction? {
    guard !isSideChatSurface, !personalChat,
          nonEmptyTrimmed(chatSummary?.sideChatParentSessionId) == nil,
          let source = laneMoveSourceForChat(
            sessionId: session.id,
            laneId: session.laneId,
            laneName: session.laneName,
            surface: chatSummary?.surface,
            fleetKey: sessionCloudMachineKey,
            sync: syncService
          )
    else { return nil }
    let sync = syncService
    let summary = chatSummary
    // The chat's own machine, not the focused one: a bare lane id would
    // name the focused computer.
    let fleetKey = sessionCloudMachineKey
    return WorkComposerLaneMoveAction(key: "\(session.id)|\(session.laneId)|\(source.kind.rawValue)") {
      // Read again on the tap: the lane's computer may have woken or gone since.
      laneMoveSheetSource = laneMoveSourceForChat(
        sessionId: session.id,
        laneId: session.laneId,
        laneName: session.laneName,
        surface: summary?.surface,
        fleetKey: fleetKey,
        sync: sync
      )
    }
  }

  /// Shown until the chat loads. Its task resolves the owning machine and,
  /// when the machine stays unreachable for `SyncService.workSessionNavigationTimeout`,
  /// leaves for the Hub with a notice. A slow load over a live connection is
  /// progress, not a failure, so it never times out. The task is cancelled the
  /// moment the real chat replaces the frame.
  private var connectingFrame: some View {
    // No chat view here, so its thread does not draw the held messages:
    // this frame does, until the chat replaces it.
    WorkChatConnectingFrame(
      machineName: sessionDestinationNavigationSubtitle,
      held: cloudHeldThread(frame: nil),
      sessionId: sessionId
    )
      .task(id: sessionId) { await watchChatConnecting() }
  }

  private func watchChatConnecting() async {
    #if DEBUG
    // A fixture chat has no machine to answer; leaving for the Hub after the
    // timeout would close it before it can be looked at.
    if WorkRootPreviewFixture.active != nil { return }
    #endif
    var deadline = Date().addingTimeInterval(SyncService.workSessionNavigationTimeout)
    var ownerResolved = false
    while Date() < deadline {
      try? await Task.sleep(nanoseconds: 500_000_000)
      if Task.isCancelled { return }
      // Same owner lookup an outside link gets, but only once Clerk has
      // restored the account: resolving during the cold launch's own
      // reconnect turned a plain launch into a machine switch.
      if !ownerResolved,
         AccountService.shared.phase == .signedIn,
         syncService.connectionState != .connecting,
         let ownerKey = syncService.navigationMachineKey(rawMachineKey: nil, sessionId: sessionId),
         !syncService.accountMachineIsFocused(ownerKey) {
        ownerResolved = true
        _ = await syncService.ensureAccountMachineForNavigation(ownerKey, sessionId: sessionId)
        if Task.isCancelled { return }
        // The wait above can include the Wake & open prompt, however long the
        // person took. Give the chat a fresh window to load on the machine
        // it just reached.
        deadline = Date().addingTimeInterval(SyncService.workSessionNavigationTimeout)
      }
      // Connected to the chat's own machine: the chat is loading, however
      // slowly. Only an unreachable owner runs the clock down.
      let ownerKey = syncService.navigationMachineKey(rawMachineKey: nil, sessionId: sessionId)
      if syncService.connectionState == .connected,
         ownerKey == nil || syncService.accountMachineIsFocused(ownerKey) {
        deadline = Date().addingTimeInterval(SyncService.workSessionNavigationTimeout)
      }
      // An ADE Cloud computer that is waking is progress too: it gets a
      // fresh window once it answers.
      if syncService.wakingCloudMachineName(fleetKey: sessionCloudMachineKey) != nil {
        deadline = Date().addingTimeInterval(SyncService.workSessionNavigationTimeout)
      }
      // Never time out under the Wake & open prompt; give the open a fresh
      // window once the person has answered.
      if syncService.pendingMachineWake != nil {
        while syncService.pendingMachineWake != nil {
          try? await Task.sleep(nanoseconds: 500_000_000)
          if Task.isCancelled { return }
        }
        deadline = Date().addingTimeInterval(SyncService.workSessionNavigationTimeout)
      }
    }
    guard !Task.isCancelled else { return }
    let machine = sessionDestinationNavigationSubtitle
    syncService.clearOpenWorkSessionRoute()
    dismiss()
    syncService.landOnHub(
      notice: machine.map { "\($0) did not answer. The chat did not open." }
        ?? "The chat did not open."
    )
  }

  /// `duo-work*` fixtures: the chat's lane tools come from the fixture, so its
  /// chips and the pane's live tabs show without a machine.
  private func duoFixtureChatView(_ view: WorkChatSessionView) -> WorkChatSessionView {
    #if DEBUG
    var view = view
    if WorkRootPreviewFixture.active != nil, DuoWorkPreviewState.sessionId != nil, view.previewLaneTools == nil {
      view.previewLaneTools = DuoWorkPreviewState.laneTools
    }
    return view
    #else
    return view
    #endif
  }

  private func makeWorkChatSessionView(
    for session: TerminalSessionSummary,
    thread: ChatThreadModel
  ) -> WorkChatSessionView {
    let artifactsForView: [ComputerUseArtifactSummary] = artifacts
    let sessionStatus = normalizedWorkChatSessionStatus(session: session, summary: chatSummary)
    let shouldSteer = hostReachable && sessionStatus == "active"
    let prPolicy = WorkChatLanePrPolicy(showsLaneActions: showsLaneActions)
    // In the header (held landscape, chat alone on the right) or as the pill
    // above the composer: never both.
    let chatPrBadge: WorkChatPrBadgeModel? = duoPrLabelInHeader ? nil : chatPrBadgeModel
    let openPrDetails: (() -> Void)? = prPolicy.rendersPrBadge ? { showPrDetails(origin: .bottomLeading) } : nil
    // PR watch lives inside the PR view, not as a pill of its own.
    let prWatchModel: WorkChatPrWatchModel? = nil
    let setPrWatchAction: ((String?) -> Void)? = nil
    // Codex goal controls, host-gated per command like desktop's panel.
    let setCodexGoalAction: ((String) -> Void)? = syncService.supportsChatRemoteAction("chat.setCodexGoal", sessionId: session.id)
      ? { objective in Task { await setCodexGoal(objective: objective) } }
      : nil
    let setCodexGoalPausedAction: ((Bool) -> Void)? = syncService.supportsChatRemoteAction("chat.setCodexGoalStatus", sessionId: session.id)
      ? { paused in Task { await setCodexGoalStatus(paused ? "paused" : "active") } }
      : nil
    // Mark it reached (`complete`) or `blocked` by hand (desktop `GoalCard`
    // `onMarkOutcome`, Codex's profile `markOutcome`).
    let markCodexGoalOutcomeAction: ((String) -> Void)? = syncService.supportsChatRemoteAction("chat.setCodexGoalStatus", sessionId: session.id)
      ? { status in Task { await setCodexGoalStatus(status) } }
      : nil
    let clearCodexGoalAction: (() -> Void)? = syncService.supportsChatRemoteAction("chat.clearCodexGoal", sessionId: session.id)
      ? { Task { await clearCodexGoal() } }
      : nil
    // The shared goal actions, one per concept, for every other provider with
    // goals; each gated on the chat's own machine advertising it.
    let editChatGoalAction: ((String) -> Void)? = syncService.supportsChatRemoteAction("chat.editGoal", sessionId: session.id)
      ? { objective in Task { await runChatGoalAction("chat.editGoal", objective: objective) } }
      : nil
    let setChatGoalPausedAction: ((Bool) -> Void)? = syncService.supportsChatRemoteAction("chat.pauseGoal", sessionId: session.id)
      && syncService.supportsChatRemoteAction("chat.resumeGoal", sessionId: session.id)
      ? { paused in Task { await runChatGoalAction(paused ? "chat.pauseGoal" : "chat.resumeGoal") } }
      : nil
    let clearChatGoalAction: (() -> Void)? = syncService.supportsChatRemoteAction("chat.clearGoal", sessionId: session.id)
      ? { Task { await runChatGoalAction("chat.clearGoal") } }
      : nil
    let inputLockMessage: String? = nil
    let openLaneAction: (() -> Void)? = showsLaneActions ? { openSessionLane() } : nil
    // Wired per mode, not per provider, so a provider that gains or loses a
    // mode needs no change here. Matches the desktop pane, which gates each
    // handler on the same table.
    // Also host-gated: a brain that predates `chat.dispatchSteer` cannot
    // promote a staged row at all, so the buttons would only ever produce an
    // error toast. `manualSteerDispatchModes` carries the same gate.
    let activeSendModesAvailable = syncService.supportsChatRemoteAction(
      "chat.dispatchSteer",
      sessionId: session.id
    )
    let manualDispatchModes = manualSteerDispatchModes
    let dispatchSteerInlineAction: (@MainActor (String) async -> Void)?
    if manualDispatchModes.contains(.inline) {
      dispatchSteerInlineAction = { steerId in await dispatchSteerInline(steerId) }
    } else {
      dispatchSteerInlineAction = nil
    }
    let dispatchSteerInterruptAction: (@MainActor (String) async -> Void)?
    if manualDispatchModes.contains(.interrupt) {
      dispatchSteerInterruptAction = { steerId in await dispatchSteerInterrupt(steerId) }
    } else {
      dispatchSteerInterruptAction = nil
    }
    // Host-gated like dispatch: an older brain has no `chat.moveSteer`.
    let moveSteerAction: (@MainActor (String, Int) async -> Void)?
    if syncService.supportsChatRemoteAction("chat.moveSteer", sessionId: session.id),
       workChatQueuedSteersCanReorder(session: session, summary: composerChatSummary ?? chatSummary) {
      moveSteerAction = { steerId, toIndex in await moveSteer(steerId, toIndex: toIndex) }
    } else {
      moveSteerAction = nil
    }
    let resolvedSessionStatus: String? = sessionStatus
    let loadOlderTranscriptAction: (@MainActor () async -> WorkChatOlderHistoryLoadResult)?
    // An ADE Cloud chat whose computer is asleep or deleted pages its saved
    // copy from the account (`AccountCloudStore.olderSavedPage`), with no
    // live link and no wake.
    if isCrossProject
      && !syncService.supportsSubscribedChatHistory(sessionId: sessionId)
      && !syncService.chatSendsThroughCloudAccount(sessionId: sessionId) {
      // Older hosts have no scoped transcript-page envelope. Do not fall back
      // to a foreign project command, which would activate its runtime just to
      // read history; the next host upgrade makes the same cached view pageable.
      loadOlderTranscriptAction = nil
    } else {
      loadOlderTranscriptAction = { await thread.loadOlder() }
    }
    let supportsRecovery = syncService.supportsChatRemoteAction(
      "chat.recoverTurn",
      sessionId: session.id
    ) || syncService.supportsChatRemoteAction(
      "chat.recoverCodexTurn",
      sessionId: session.id
    )
    let supportsUnprocessedResolution = syncService.supportsChatRemoteAction(
      "chat.resolveUnprocessedMessage",
      sessionId: session.id
    )
    let queueAwareStopAvailable = syncService.supportsChatRemoteAction(
      "chat.interruptWithQueueMode",
      sessionId: session.id
    )
    // Host-gated, not permission-gated: a brain that predates
    // `chat.resumeUsageLimitNow` cannot run it at all, so the sheet hides the
    // button rather than offering one that could only ever produce an error.
    // A viewer device or a dropped connection keeps the button — the tap
    // routes through `requireInvokableRemoteAction` and says which of the two
    // it was.
    let resumeUsageLimitNowAction: (@MainActor () async -> Void)?
    if syncService.supportsChatRemoteAction(
      "chat.resumeUsageLimitNow",
      sessionId: session.id
    ) {
      resumeUsageLimitNowAction = { await resumeUsageLimitNow() }
    } else {
      resumeUsageLimitNowAction = nil
    }
    let continueUsageLimitOnAlternateAction: (@MainActor () async -> Void)?
    if syncService.supportsChatRemoteAction(
      "chat.continueUsageLimitOnAlternate",
      sessionId: session.id
    ) {
      continueUsageLimitOnAlternateAction = { await continueUsageLimitOnAlternate() }
    } else {
      continueUsageLimitOnAlternateAction = nil
    }
    let canWriteSpawnKind = syncService.supportsSpawnKindUpdate
    // An older brain advertises no comment commands and the chip never appears.
    let threadCommentsAvailable = syncService.supportsThreadComments(sessionId: session.id)
    let threadCommentsForView = sendableThreadComments
    let updateThreadCommentAction: (@MainActor (String, String?, Bool?) async throws -> Void)?
    let deleteThreadCommentAction: (@MainActor (String) async throws -> Void)?
    if threadCommentsAvailable {
      let commentSessionId = session.id
      let service = syncService
      updateThreadCommentAction = { commentId, body, includeInNextSend in
        try await service.updateThreadComment(
          sessionId: commentSessionId,
          commentId: commentId,
          body: body,
          includeInNextSend: includeInNextSend
        )
      }
      deleteThreadCommentAction = { commentId in
        try await service.deleteThreadComment(sessionId: commentSessionId, commentId: commentId)
      }
    } else {
      updateThreadCommentAction = nil
      deleteThreadCommentAction = nil
    }
    let createThreadCommentAction: (@MainActor (WorkThreadCommentDraft) async throws -> Void)?
    if syncService.supportsCreatingThreadComments(sessionId: session.id) {
      let commentSessionId = session.id
      let service = syncService
      createThreadCommentAction = { draft in
        try await service.createThreadComment(
          sessionId: commentSessionId,
          messageKey: draft.messageKey,
          messageExcerpt: draft.messageExcerpt,
          quote: draft.anchor.quote,
          prefix: draft.anchor.prefix,
          suffix: draft.anchor.suffix,
          body: draft.body,
          clientId: draft.clientId
        )
      }
    } else {
      createThreadCommentAction = nil
    }
    let restoreCancelledQueueAction: (@MainActor (String) async -> Void)?
    if syncService.supportsChatRemoteAction(
      "chat.restoreCancelledQueue",
      sessionId: session.id
    ) {
      restoreCancelledQueueAction = { recoveryId in
        await restoreCancelledQueue(recoveryId: recoveryId)
      }
    } else {
      restoreCancelledQueueAction = nil
    }
    var summaryContext = WorkChatSummaryRenderContext(
      workSummaryShowingHeldPick(composerChatSummary, heldModelPick(for: sessionId)),
      parentTitle: composerChatSummary?.orchestrationParentSessionId.flatMap { parentId in
        syncService.chatSummaryCache[parentId]?.title
      }
    )
    if isSideChatSurface { summaryContext.isSideChat = true }
    summaryContext.offersSideChat = offersSideChat
    let openSideChatAction: (() -> Void)? = currentSideChatSessionId == nil
      ? nil
      : { openSideChatPanel() }
    var chatView = WorkChatSessionView(
      session: WorkChatSessionRenderContext(session),
      chatSummaryContext: summaryContext,
      thread: thread,
      artifacts: artifactsForView,
      cardExpansionSnapshot: cardExpansion,
      cardExpansionRenderSignature: workCardExpansionRenderSignature(cardExpansion),
      artifactContentRenderSignature: artifactContentRenderSignature,
      artifactDrawerPresentedSnapshot: artifactDrawerPresented,
      sendingSnapshot: sending,
      errorMessageSnapshot: errorMessage ?? openingDeliveryWarning,
      cardExpansion: $cardExpansion,
      artifactContent: $artifactContent,
      fullscreenImage: $fullscreenImage,
      artifactDrawerPresented: $artifactDrawerPresented,
      artifactRefreshInFlight: artifactRefreshInFlight,
      artifactRefreshError: artifactRefreshError,
      sending: $sending,
      errorMessage: $errorMessage,
      isLive: isLiveAndReachable,
      hostUnreachable: isRemoteMachineChat
        ? !syncService.chatHostIsReachable(sessionId: sessionId)
        : syncService.connectionState.isHostUnreachable,
      suppressDomainHydrationNotices: syncService.shouldSuppressDomainHydrationNotices,
      canComposeMessages: canComposeChatMessages,
      canSendMessages: canSendChatMessages,
      sendWillQueue: sendWillQueueChatMessage || shouldSteer,
      sendWillQueueIsReconnect: sendWillQueueChatMessage,
      activeSendModesAvailable: activeSendModesAvailable,
      queueAwareStopAvailable: queueAwareStopAvailable,
      transportHealth: syncService.connectionHealth.transport,
      composerDraftRestore: composerDraftRestore,
      inputLockMessage: inputLockMessage,
      transitionNamespace: transitionNamespace,
      onOpenLane: openLaneAction,
      onSend: { text, attachments, mode in
        await sendMessage(text, attachments: attachments, deliveryMode: mode)
      },
      onSendWithCompaction: { text, attachments, mode, enabled in
        await sendMessage(text, attachments: attachments, deliveryMode: mode, compactFirst: enabled)
      },
      onInterrupt: interruptSession,
      onRestoreCancelledQueue: restoreCancelledQueueAction,
      onSetUsageLimitAutoContinue: setUsageLimitAutoContinue,
      onResumeUsageLimitNow: resumeUsageLimitNowAction,
      onContinueUsageLimitOnAlternate: continueUsageLimitOnAlternateAction,
      onStopSubagentTask: stopTaskAction,
      onSelectSubagent: { snapshot in await handleSubagentSelection(snapshot) },
      onOpenRemoteSpawnedChat: { spawn in openRemoteSpawnedChat(spawn) },
      onOpenSubagentDetail: { snapshot in await openSubagentDetail(snapshot) },
      childChatTitle: { childId in childChatTitle(childId) },
      onApproveRequest: approveRequest,
      onImplementPlanInNewChat: implementPlanInNewChat,
      onRespondToQuestion: respondToQuestion,
      onSubmitQuestionAnswers: submitQuestionAnswers,
      onDeclineQuestion: declineQuestion,
      onDismissQuestion: dismissPendingQuestion,
      onRespondToPermission: respondToPermission,
      onRetryLoad: load,
      onOpenFile: openFileReference,
      onOpenPr: openPullRequestReference,
      onLoadArtifact: { artifact, intent in
        await loadThisChatArtifact(artifact, intent)
      },
      onRefreshArtifacts: {
        await refreshArtifacts(force: true)
      },
      citedProofArtifacts: citedProofArtifacts,
      onResolveMissingProof: { artifactId in
        await resolveMissingProof(artifactId)
      },
      onCancelSteer: cancelSteer,
      onEditSteer: editSteer,
      onDispatchSteerInline: dispatchSteerInlineAction,
      onDispatchSteerInterrupt: dispatchSteerInterruptAction,
      onMoveSteer: moveSteerAction,
      onSelectModel: selectModel,
      onSelectRuntimeMode: selectRuntimeMode,
      onSelectEffort: selectReasoningEffort,
      onSelectCodexFastMode: selectCodexFastMode,
      onSelectCopilotTiers: selectCopilotTiers,
      // Memberwise-init argument order follows property declaration order in
      // WorkChatSessionView, where onOpenParentSession sits after the model
      // controls.
      onOpenParentSession: { openParentSession() },
      resolvedSessionStatus: resolvedSessionStatus,
      lanes: lanes,
      lanesRenderSignature: lanesRenderSignature,
      onLoadOlderTranscript: loadOlderTranscriptAction,
      subagentSnapshots: subagentSnapshots,
      subagentSnapshotsRenderSignature: subagentSnapshotsRenderSignature,
      scheduledWorkSnapshots: scheduledWorkSnapshots,
      scheduledWorkSnapshotsRenderSignature: scheduledWorkSnapshotsRenderSignature,
      // One chip, one destination: subagents, background work and schedules
      // all live in the Chat Info sheet. Timeline-row selection stays scoped
      // to the parent chat, so nested transcript state cannot accidentally
      // fetch from itself.
      onOpenChatInfo: { showChatInfo(origin: .bottomLeading) },
      chatInfoPill: chatInfoPillModel,
      onForkChatInLane: {
        let modelId = (composerChatSummary?.modelId ?? composerChatSummary?.model ?? "")
          .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !modelId.isEmpty else {
          errorMessage = "Choose a model before forking this chat."
          return
        }
        do {
          try await syncService.handoffChatSession(
            sourceSessionId: session.id,
            targetModelId: modelId,
            mode: "fork",
            handoffNote: "Continuing after Claude session limit"
          )
        } catch {
          errorMessage = error.localizedDescription
        }
      },
      prBadge: chatPrBadge,
      onOpenPrDetails: openPrDetails,
      prWatch: prWatchModel,
      onSetPrWatch: setPrWatchAction,
      onSetCodexGoal: setCodexGoalAction,
      onSetCodexGoalPaused: setCodexGoalPausedAction,
      onMarkCodexGoalOutcome: markCodexGoalOutcomeAction,
      onClearCodexGoal: clearCodexGoalAction,
      onEditChatGoal: editChatGoalAction,
      onSetChatGoalPaused: setChatGoalPausedAction,
      onClearChatGoal: clearChatGoalAction,
      compactComposer: compactComposer,
      liveRedirectOnlySends: liveRedirectOnlySends,
      hostHasProviderProfiles: hostHasProviderProfiles,
      isPersonalChat: personalChat,
      attachmentsAvailable: personalChat
        ? syncService.supportsViewerRemoteAction("personalChats.saveTempAttachment")
        : syncService.botChatId(for: sessionId) != nil
          || syncService.supportsViewerRemoteAction("chat.saveTempAttachment"),
      personalModelCatalogAvailable: !personalChat
        || syncService.canInvokeChatRemoteAction("chat.modelCatalog", sessionId: sessionId),
      personalSessionUpdatesAvailable: !personalChat
        || syncService.canInvokeChatRemoteAction("chat.updateSession", sessionId: sessionId),
      personalMachineKey: personalChatMachineKey,
      onRecoverCodexTurn: workChatCodexRecoveryAvailable(hostSupportsRecovery: supportsRecovery)
        ? recoverCodexTurn
        : nil,
      onRunUnprocessedMessage: supportsUnprocessedResolution
        ? runUnprocessedMessage
        : nil,
      onEditUnprocessedMessage: editUnprocessedMessage,
      onDismissUnprocessedMessage: supportsUnprocessedResolution
        ? dismissUnprocessedMessage
        : nil,
      transcriptLoadState: transcriptLoadState,
      onRetryTranscript: {
        // Idempotent: puts back a routing scope lost since the chat opened,
        // so the retried subscribe names the chat's project again.
        registerChatCommandScope()
        thread.retry()
      },
      providerSignInAllowed: providerSignInAllowed,
      providerSignInHost: providerSignInHost,
      providerSignInMachineName: providerSignInMachineName,
      providerSignInInstanceId: composerChatSummary?.instanceId,
      providerSignInIsAdeCloud: providerSignInIsAdeCloud,
      adeCloudSignInReadHosts: adeCloudSignInReadHosts,
      onTakeOverSubagent: canWriteSpawnKind ? takeOverSubagent : nil,
      onKeepReportingSubagent: canWriteSpawnKind ? keepReportingSubagent : nil,
      threadComments: threadCommentsForView,
      onUpdateThreadComment: updateThreadCommentAction,
      onDeleteThreadComment: deleteThreadCommentAction,
      onCreateThreadComment: createThreadCommentAction,
      crossMachineHandoffActions: crossMachineHandoffActions,
      crossMachineBatchMoveApprovalActions: crossMachineBatchMoveApprovalActions,
      duoPane: duoPane,
      duoPaneOpen: duoPaneOpen,
      toolsRelay: toolsRelay,
      onAttachIssue: personalChat || isCrossProject || isRemoteMachineChat
        || !showsLaneActions || sideChatParentSessionId != nil
        || !syncService.canInvokeChatRemoteAction("lanes.attachLinearIssueToSession", sessionId: session.id)
        ? nil
        : {
          ADEHaptics.light()
          syncService.linearPaneAttachSessionId = session.id
          syncService.linearPanePresented = true
        },
      onAttachGitHubIssue: personalChat || isCrossProject || isRemoteMachineChat
        || !showsLaneActions || sideChatParentSessionId != nil
        || !syncService.canInvokeChatRemoteAction("lanes.attachGitHubIssueToSession", sessionId: session.id)
        || !syncService.supportsGitHubIssuesPane
        ? nil
        : {
          ADEHaptics.light()
          githubIssueAttachPresented = true
        },
      onOpenSideChat: openSideChatAction
    )
    chatView.ctoLive = ctoLiveModel
    chatView.onReactToAssistantMessage = assistantReactionAction
    chatView.cloudHeld = cloudHeldThread(frame: thread.frame)
    chatView.sponsoredInstanceId = sponsoredInstanceId
    chatView.sponsoredFreeModels = sponsoredFreeModels
    chatView.sponsoredHoldsPhone = sponsoredHeldPhoneId != nil
    chatView.modelPickerCloudCatalog = restingCloudModelCatalog
    chatView.loadModelUpgradeCandidates = modelUpgradeCandidatesLoader
    chatView.sendBlockedReason = cloudNewComputerBlockedReason
    // A sleeping ADE Cloud computer kept the card: an answer wakes it first
    // (`SyncService.respondToChatInput`), so the card stays answerable.
    chatView.answersWakeCloudComputer = !personalChat && savedCloudCopyAccountKey != nil
    return chatView
  }

  /// Extracted from the `.onChange` modifier: the destination's modifier chain
  /// is long enough that an inline closure body pushes the type checker past
  /// its budget for the whole expression.
  @MainActor
  private func handleChatInfoPresentationChange(_ presented: Bool) {
    guard presented else { return }
    // Now, before the host answers: the child rows come from the Work list's
    // copy, which stops rebuilding while a chat covers it on a phone, and
    // `refreshSubagentSnapshots` reads each child's live summary cache first.
    refreshSubagentSnapshots()
    Task { await refreshRemoteSubagentSnapshots() }
  }

  var pollingKey: String {
    let status = normalizedWorkChatSessionStatus(session: session, summary: chatSummary)
    // liveTurnActiveHint participates so a desktop-started turn (session row
    // still idle locally) restarts the poll task the moment the hint flips on.
    return "\(session?.id ?? sessionId)-\(status)-\(isLiveAndReachable)-\(liveTurnActiveHint.map(String.init) ?? "nil")"
  }

  /// What the empty timeline may claim. The engine says `.loading` only while
  /// it has neither disk rows nor a host snapshot; with the host unreachable
  /// that wait would never end, so it becomes the idle "reconnect" state.
  var transcriptLoadState: WorkChatTranscriptLoadState {
    // A sleeping ADE Cloud computer's chat reads its saved copy from the
    // account, which answers with no live link: while that read is out the
    // thread is loading, not waiting for a reconnect.
    workChatTranscriptLoadState(
      frame: threadModel?.frame,
      isLiveAndReachable: isLiveAndReachable || savedCloudCopyAccountKey != nil
    )
  }

  /// The account machine key this chat's saved copy is read under while its
  /// ADE Cloud computer has no live link (asleep, or deleted); nil otherwise.
  var savedCloudCopyAccountKey: String? {
    guard let key = syncService.chatThreadKey(for: sessionId) else { return nil }
    return syncService.savedCloudChatAccountKey(forThreadKey: key)
  }

  var artifactObservationKey: String {
    "\(sessionId)-proof:\(syncService.proofArtifactsProjectionRevision)"
  }

  var sessionRowObservationKey: String {
    "\(sessionId)-work:\(syncService.workProjectionRevision)"
  }

  var trimmedInitialOpeningPrompt: String {
    initialOpeningPrompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  @MainActor
  func syncLanePresence() async {
    // Lane presence is an active-project concern; a cross-project quick look
    // must not announce itself into a foreign project's lane presence.
    guard !isRemoteOnlyChat else { return }
    guard showsLaneActions else { return }
    guard let laneId = session?.laneId ?? initialSession?.laneId else { return }
    guard announcedLaneId != laneId else { return }
    if let announcedLaneId {
      syncService.releaseLaneOpen(laneId: announcedLaneId)
    }
    announcedLaneId = laneId
    syncService.announceLaneOpen(laneId: laneId)
  }

  /// Session row, chat summary and proof artifacts. None of it gates the
  /// transcript: rows come from the thread engine, which was attached and
  /// subscribed before this runs. The summary and artifact loads run side by
  /// side instead of in series.
  @MainActor
  /// Reads a chat that has no session row yet once its computer is live and
  /// reachable, after any load still running ends.
  func loadMissingSessionWhenLive() async {
    // A cross-project quick look reads no session row.
    guard !isRemoteOnlyChat else { return }
    while openingLoadInFlight, !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(200))
    }
    guard !Task.isCancelled, session == nil, isLiveAndReachable else { return }
    await load()
  }

  func load() async {
    guard !openingLoadInFlight else { return }
    openingLoadInFlight = true
    defer { openingLoadInFlight = false }

    async let summaryLoad: Void = refreshChatSummaryFromHost()
    async let artifactLoad: Void = refreshOpeningArtifacts()
    do {
      // Deep links and programmatic navigation do not always carry the Work
      // list's ephemeral roster projection. Seed from the active-project
      // roster before hitting the slower project replica so the destination
      // can render and subscribe as soon as the machine roster announces it.
      if !isRemoteOnlyChat, session == nil {
        session = syncService.activeProjectRosterSession(sessionId: sessionId)
        openThreadSubscriptionIfNeeded()
      }
      if !isRemoteOnlyChat, let fetchedSession = try await syncService.fetchSession(id: sessionId) {
        session = fetchedSession
      } else if !isRemoteOnlyChat, session == nil, initialSession == nil, isLive, hostReachable {
        // A chat opened straight from the hub — e.g. just created into a
        // project activated in place — may not have its local session row yet
        // (created on the host, still in flight over the changeset stream).
        // Hydrate it from the host instead of flashing "Session unavailable".
        if let hydrated = await syncService.ensureSessionRowHydrated(sessionId: sessionId) {
          session = hydrated
        }
      }
      lastSessionRowRefreshAt = Date()
      openThreadSubscriptionIfNeeded()
      errorMessage = nil
    } catch {
      errorMessage = error.localizedDescription
    }
    _ = await (summaryLoad, artifactLoad)
  }

  /// A chat of another project or machine lists its proof from that host
  /// (`refreshArtifacts`).
  @MainActor
  private func refreshOpeningArtifacts() async {
    guard !syncService.prefersReducedSyncLoad else { return }
    await refreshArtifacts(force: true)
  }

  /// Fold a cache-side mode patch (applied by SyncService when a
  /// `session_meta_updated` event arrives from another client) into the live
  /// `chatSummary` so the composer's model/permission pill reflects the change
  /// without a refetch. Runs on the chat-event revision bump the meta event
  /// already triggers. `mergeModeFields` mirrors the cache's cursor fields
  /// wholesale (the cache is authoritative), so an explicit `cursorModeId` /
  /// `cursorConfigValues` clear folded into the cache reaches the live composer
  /// here; the assignment is gated on a real change to avoid needless
  /// re-renders. When `chatSummary` is nil the composer already reads the
  /// patched cache via `composerChatSummary`, so nothing to do here.
  @MainActor
  func reconcileChatSummaryModeFromCacheIfNeeded() {
    guard var current = chatSummary else { return }
    // A model or effort changed on another client, with no turn to refetch
    // the summary. Each change applies once, so neither a stale cache nor an
    // old change can undo a newer fetch. A pick held for the next send is not
    // in the summary; it overlays it (`workSummaryShowingHeldPick`).
    if let change = syncService.chatLiveModelChanges[sessionId],
       change.stamp != appliedLiveModelChangeStamp {
      appliedLiveModelChangeStamp = change.stamp
      current.applyModelChange(change)
    }
    guard let cached = syncService.chatSummaryCache[sessionId],
          cached.sessionId == current.sessionId
    else {
      if current != chatSummary { chatSummary = current }
      return
    }
    current.mergeModeFields(from: cached)
    // The host renames Claude chats shortly after the first turn; that title
    // rides a `session_meta_updated` event that SyncService folds into the
    // cached summary. Mirror it onto the live summary here so the nav title
    // updates without a refetch. Only overwrite from a non-empty cached title so
    // a partial refresh that dropped the title can't blank the live one.
    if let cachedTitle = cached.title?.trimmingCharacters(in: .whitespacesAndNewlines),
       !cachedTitle.isEmpty,
       current.title != cached.title {
      current.title = cached.title
    }
    // A cross-machine move record folded from a live notice (or an action's
    // answer). Newer wins, so a fetched summary is never rolled back by an
    // older cache entry.
    // The brain's explicit clear drops the live record too; a merely absent
    // cached record (an older host) does not.
    // The machines this chat works on, folded from a live event: the cache is
    // the newer answer (a fetched summary also lands there).
    if let cachedRemoteWork = cached.remoteWork, current.remoteWork != cachedRemoteWork {
      current.remoteWork = cachedRemoteWork
    }
    if cached.crossMachineHandoff == nil, syncService.crossMachineHandoffClears[sessionId] != nil {
      current.crossMachineHandoff = nil
    } else {
      current.crossMachineHandoff = AgentChatCrossMachineHandoffRecord.pickNewer(
        current: current.crossMachineHandoff,
        incoming: cached.crossMachineHandoff
      )
    }
    if current != chatSummary {
      chatSummary = current
    }
  }

  /// A chat on another computer: no event reaches this screen when that
  /// computer names the chat after its first turn, or renames it. Its roster
  /// does carry the new title, so a new one reads the summary again.
  /// This chat's title in another computer's roster. A busy computer
  /// publishes its roster each second; only a new title reaches the view.
  private var remoteRosterTitlePublisher: AnyPublisher<String?, Never> {
    guard let fleet = syncService.machineFleet else { return Just(nil).eraseToAnyPublisher() }
    let sessionId = sessionId
    let focusedKey = syncService.focusedMachineKey
    return fleet.$machines
      .map { machines -> String? in
        for machine in machines where machine.machineKey != focusedKey {
          for project in machine.projects {
            if let chat = project.chats.first(where: { $0.id == sessionId }) {
              return chat.title?.trimmingCharacters(in: .whitespacesAndNewlines)
            }
          }
        }
        return nil
      }
      .removeDuplicates()
      .eraseToAnyPublisher()
  }

  /// The computer whose roster can name this chat's row: the route's, when
  /// it is not the focused one. Nil for a chat on the focused computer.
  private var remoteRosterRowMachineKey: String? {
    let routedKey = (personalChat ? personalChatMachineKey : chatContext?.machineKey) ?? registeredRemoteMachineKey
    guard let routedKey, routedKey != syncService.focusedMachineKey else { return nil }
    return routedKey
  }

  /// A chat on another computer opened before any row named it (a link, a
  /// notification, a computer still coming up) takes its row from that
  /// computer's roster when it lists the chat, then opens its stream. Runs
  /// only while the chat has no row, and reads that one computer's roster.
  @MainActor
  private func adoptRemoteRosterRowWhenListed() async {
    guard session == nil, let routedKey = remoteRosterRowMachineKey,
          let fleet = syncService.machineFleet else { return }
    let sessionId = sessionId
    for await machines in fleet.$machines.values {
      guard session == nil else { return }
      guard let machine = machines.first(where: { $0.machineKey == routedKey }) else { continue }
      for project in machine.projects {
        guard let chat = project.chats.first(where: { $0.id == sessionId }) else { continue }
        let laneName = project.lanes.first { $0.id == chat.laneId }?.name ?? "Lane"
        var row = chat.asTerminalSessionSummary(laneName: laneName)
        row.laneId = workRemoteLaneId(machineKey: machine.machineKey, laneId: chat.laneId)
        session = row
        openThreadSubscriptionIfNeeded()
        return
      }
    }
  }

  @MainActor
  private func followRemoteRosterTitle(_ rosterTitle: String?) {
    guard let rosterTitle, !rosterTitle.isEmpty, rosterTitle != remoteRosterTitleSeen else { return }
    remoteRosterTitleSeen = rosterTitle
    guard rosterTitle != chatSummary?.title else { return }
    Task { await refreshChatSummaryFromHost() }
  }

  @MainActor
  func refreshChatSummaryFromHost() async {
    chatSummaryRefreshGeneration &+= 1
    let refreshGeneration = chatSummaryRefreshGeneration
    // A model change heard before this read is in its answer; one heard
    // while it ran is laid over the answer (`settlingLiveModelChange`).
    let liveModelChangeStampAtStart = syncService.chatLiveModelChanges[sessionId]?.stamp ?? 0
    if chatSummary == nil, let cached = syncService.chatSummaryCache[sessionId] {
      chatSummary = cached
    }

    // Cross-project quick look reads come from the chat_subscribe snapshot +
    // live tail, which the brain serves WITHOUT booting the foreign project.
    // The scoped chat.getSummary command routes through the project scope
    // registry and would spin up that project's runtime just to look.
    // A chat on another machine is the exception: the command goes to that
    // machine (where the chat is live), and without it the composer shows no
    // access mode, or a wrong one. A Claude chat is the other one: only its
    // summary says whether its cache expired, so without it the Compact first
    // chip never shows.
    // Resting DAEX Cloud chats read exclusively from the account's saved copy
    // and must never send live RPCs (which could wake or fail on a sleeping box).
    guard savedCloudCopyAccountKey == nil else { return }

    let onOtherMachine = isRemoteMachineChat || syncService.isRemoteMachineChat(sessionId: sessionId)
    guard !isCrossProject || onOtherMachine || subagentProvider == "claude" else { return }

    // On live connected/awake chats, prefer single-RTT `chat.openBundle` to
    // fetch summary + AI status + slash commands together; older brains fall
    // back cleanly to `chat.getSummary`.
    if !personalChat,
       let bundled = await syncService.fetchChatOpenBundle(
         sessionId: sessionId,
         laneId: (session ?? initialSession)?.laneId,
         provider: (chatSummary ?? initialChatSummary)?.provider ?? (session ?? initialSession)?.toolType,
         includeSummary: true,
         includeAiStatus: true,
         includeSlashCommands: true
       ),
       let rawBundledSummary = bundled.summary {
      guard refreshGeneration == chatSummaryRefreshGeneration else { return }
      let fetchedSummary = settlingLiveModelChange(
        heardAfter: liveModelChangeStampAtStart,
        over: syncService.withCrossMachineHandoffClearApplied(rawBundledSummary)
      )
      if chatSummary != fetchedSummary {
        chatSummary = fetchedSummary
      }
      syncService.cacheChatSummary(fetchedSummary)
      return
    }

    if syncService.supportsChatRemoteAction("chat.getSummary", sessionId: sessionId),
       let rawSummary = try? await syncService.fetchChatSummary(sessionId: sessionId) {
      guard refreshGeneration == chatSummaryRefreshGeneration else { return }
      // A fetch that started before the brain cleared the move still carries it.
      let fetchedSummary = settlingLiveModelChange(
        heardAfter: liveModelChangeStampAtStart,
        over: syncService.withCrossMachineHandoffClearApplied(rawSummary)
      )
      if chatSummary != fetchedSummary {
        chatSummary = fetchedSummary
      }
      syncService.cacheChatSummary(fetchedSummary)
      return
    }

    // The lane listing below goes to the focused machine; it cannot find a
    // chat that lives on another one.
    guard !personalChat,
          !onOtherMachine,
          !isCrossProject,
          let laneId = (session ?? initialSession)?.laneId,
          !laneId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          syncService.supportsRemoteAction("chat.listSessions"),
          let summaries = try? await syncService.listChatSessions(laneId: laneId),
          let rawFallback = summaries.first(where: { $0.sessionId == sessionId })
    else { return }
    guard refreshGeneration == chatSummaryRefreshGeneration else { return }
    let fallbackSummary = settlingLiveModelChange(
      heardAfter: liveModelChangeStampAtStart,
      over: syncService.withCrossMachineHandoffClearApplied(rawFallback)
    )

    if chatSummary != fallbackSummary {
      chatSummary = fallbackSummary
    }
    syncService.cacheChatSummary(fallbackSummary)
  }

  /// A summary read's answer, with the model change heard while the read ran
  /// laid over it: that change is as new as the answer or newer, and the
  /// per-frame reconcile may have applied it to the summary this answer
  /// replaces. Every change heard up to now then counts as held.
  @MainActor
  func settlingLiveModelChange(
    heardAfter stampAtStart: Int,
    over answer: AgentChatSessionSummary
  ) -> AgentChatSessionSummary {
    var settled = answer
    let change = syncService.chatLiveModelChanges[sessionId]
    if let change, change.stamp > stampAtStart {
      settled.applyModelChange(change)
    }
    appliedLiveModelChangeStamp = max(appliedLiveModelChangeStamp, change?.stamp ?? 0)
    return settled
  }

  /// Re-read this session's row from the phone's local replicated DB. Cheap
  /// (no network) — keeps the @State row current with changeset-synced status
  /// transitions (idle → running → exited) while the view is open.
  @MainActor
  func sessionRowRefreshMinimumInterval() -> TimeInterval {
    let status = normalizedWorkChatSessionStatus(session: session ?? initialSession, summary: chatSummary ?? initialChatSummary)
    if liveTurnActiveHint == true || status == "active" || status == "awaiting-input" {
      return 0.75
    }
    return syncService.prefersReducedSyncLoad ? 8.0 : 4.0
  }

  @MainActor
  func shouldRefreshSessionRowFromLocalStore(now: Date = Date()) -> Bool {
    now.timeIntervalSince(lastSessionRowRefreshAt) >= sessionRowRefreshMinimumInterval()
  }

  @MainActor
  func refreshSessionRowFromLocalStore() async {
    lastSessionRowRefreshAt = Date()
    guard let refreshed = try? await syncService.fetchSession(id: sessionId) else { return }
    if refreshed != session {
      session = refreshed
    }
  }

  /// After a chat action: summary, session row and proof artifacts. The
  /// transcript is not refetched — whatever the action changed arrives on the
  /// live stream into the thread engine.
  @MainActor
  func refreshChatStateAfterAction(forceRemote: Bool = true) async {
    if forceRemote, !syncService.prefersReducedSyncLoad {
      await refreshArtifacts(force: true)
    }
    await refreshChatSummaryFromHost()
    if !isRemoteOnlyChat, let refreshedSession = try? await syncService.fetchSession(id: sessionId) {
      session = refreshedSession
    }
  }

  @MainActor
  func cleanupLoadedArtifactContent() {
    artifactLoadScope.end()
    artifactLoadScope = WorkArtifactLoadScope()
    artifactContent.values.forEach { workRemoveLoadedArtifactTempFile($0) }
    artifactContent.removeAll()
    refreshArtifactContentRenderSignature()
    artifactContentLoadsInFlight.removeAll()
  }

  /// Reads one of this chat's artifacts from the machine and project that hold
  /// it: a chat on another machine from that machine, a chat of another
  /// project on this one from that project.
  @MainActor
  func loadThisChatArtifact(_ artifact: ComputerUseArtifactSummary, _ intent: WorkArtifactLoadIntent) async {
    if readsProofFromScoutHome {
      await SyncFleetTaskRoute.$botChat.withValue(sessionId) {
        await loadArtifactContent(artifact, intent)
      }
    } else if let remote = syncService.remoteMachineChat(sessionId: sessionId) {
      await SyncFleetTaskRoute.$chat.withValue(remote) {
        await loadArtifactContent(artifact, intent)
      }
    } else if isCrossProject, let projectId = chatContext?.projectId {
      await SyncFleetTaskRoute.$project.withValue(projectId) {
        await loadArtifactContent(artifact, intent)
      }
    } else {
      await loadArtifactContent(artifact, intent)
    }
  }

  /// A scout's chat: its proof is on the scout's home.
  var readsProofFromScoutHome: Bool { syncService.botChatId(for: sessionId) != nil }

  /// A citation names proof this chat's list does not hold. Asked once per id:
  /// a chat of another project or machine asks its host by id (the phone's
  /// replica cannot know), any other chat re-reads its list (throttled).
  @MainActor
  func resolveMissingProof(_ artifactId: String) async {
    // Held while the ask runs, kept once the host finds the proof. A failed
    // or empty ask (a phone offline, a timeout, a row scrolled away, proof not
    // filed yet) is forgotten, so the citation asks again when it next shows.
    guard askedMissingProofIds.insert(artifactId).inserted else { return }
    guard readsProofFromScoutHome || isRemoteOnlyChat, !personalChat else {
      await refreshArtifacts(force: false)
      return
    }
    do {
      if let found = try await syncService.fetchRemoteChatComputerUseArtifact(
        sessionId: sessionId,
        artifactId: artifactId
      ) {
        citedProofArtifacts[artifactId] = found
      } else {
        // Not there yet (filed after this answer was drawn): ask again when
        // the citation next shows. A by-id read is small.
        askedMissingProofIds.remove(artifactId)
      }
    } catch {
      askedMissingProofIds.remove(artifactId)
    }
  }

  @MainActor
  func refreshArtifacts(force: Bool) async {
    // Personal chats file no proof of their own.
    guard !personalChat else { return }
    guard let currentSession = session ?? initialSession,
          isChatSession(currentSession)
    else { return }

    let now = Date()
    // A remote list is a round trip to the chat's host, not a replica read.
    let minimumRefreshInterval = syncService.prefersReducedSyncLoad ? 15.0 : readsProofFromScoutHome || isRemoteOnlyChat ? 4.0 : 0.8
    guard force || now.timeIntervalSince(lastArtifactRefreshAt) >= minimumRefreshInterval else { return }
    guard !artifactRefreshInFlight else { return }

    artifactRefreshInFlight = true
    lastArtifactRefreshAt = now
    defer { artifactRefreshInFlight = false }

    do {
      let previousURIs = Dictionary(uniqueKeysWithValues: artifacts.map { ($0.id, $0.uri) })
      // The phone's replica holds the active project only; a chat of another
      // project or machine asks the host that holds its proof.
      let refreshed: [ComputerUseArtifactSummary]
      if readsProofFromScoutHome || isRemoteOnlyChat {
        guard let remote = try await syncService.fetchRemoteChatComputerUseArtifacts(sessionId: sessionId) else { return }
        refreshed = remote
      } else {
        refreshed = try await syncService.fetchComputerUseArtifacts(ownerKind: "chat_session", ownerId: sessionId)
      }
      // Cited proof found outside the list keeps its loaded picture too.
      let validArtifactIds = Set(refreshed.map(\.id)).union(citedProofArtifacts.keys)

      for (artifactId, content) in artifactContent where !validArtifactIds.contains(artifactId) {
        workRemoveLoadedArtifactTempFile(content)
      }
      artifactContent = artifactContent.filter { validArtifactIds.contains($0.key) }
      refreshArtifactContentRenderSignature()
      artifactContentLoadsInFlight = Set(artifactContentLoadsInFlight.filter { validArtifactIds.contains($0) })

      for artifact in refreshed where previousURIs[artifact.id] != nil && previousURIs[artifact.id] != artifact.uri {
        workRemoveLoadedArtifactTempFile(artifactContent[artifact.id])
        removeArtifactContent(for: artifact.id)
      }

      if artifacts != refreshed {
        setArtifacts(refreshed)
      }
      artifactRefreshError = nil
    } catch {
      artifactRefreshError = error.localizedDescription
    }
  }

  @MainActor
  func sendInitialOpeningPromptIfNeeded() async {
    let prompt = trimmedInitialOpeningPrompt
    guard !prompt.isEmpty else { return }
    guard !sending else { return }
    let promptKey = "\(sessionId)|\(prompt)"
    guard handledOpeningPromptKey != promptKey else { return }
    if initialOpeningPromptDispatchHandled {
      handledOpeningPromptKey = promptKey
      return
    }
    if transcript.contains(where: { envelope in
      if case .userMessage(let text, _, _, _, _, _) = envelope.event {
        return text.trimmingCharacters(in: .whitespacesAndNewlines) == prompt
      }
      return false
    }) {
      handledOpeningPromptKey = promptKey
      return
    }
    copySubmittedWorkPromptToPasteboard(prompt)
    handledOpeningPromptKey = promptKey

    let echo: WorkLocalEchoMessage
    if let existingEcho = localEchoMessages.first(where: {
      $0.text.trimmingCharacters(in: .whitespacesAndNewlines) == prompt
    }) {
      echo = existingEcho
    } else {
      let useSteer = shouldSteerActiveTurn
      let nextEcho = WorkLocalEchoMessage(
        text: prompt,
        timestamp: workDateFormatter.string(from: Date()),
        deliveryState: (sendWillQueueChatMessage || useSteer) ? "queued" : "sending"
      )
      localEchoMessages.append(nextEcho)
      syncThreadOverlays()
      echo = nextEcho
    }
    let useSteer = shouldSteerActiveTurn
    updateLocalEchoDeliveryState(echoId: echo.id, deliveryState: (sendWillQueueChatMessage || useSteer) ? "queued" : "sending")
    do {
      let delivery: SyncChatMessageDelivery
      // No `dispatchMode` on either steer: a launch prompt has no composer
      // behind it, so there is no chosen active-turn mode to carry. Landing on
      // an already-busy session stages it, which is the conservative reading of
      // "run this next" and matches what the desktop launcher does.
      if useSteer {
        delivery = try await syncService.steerChatSession(sessionId: sessionId, text: prompt)
      } else {
        do {
          delivery = try await syncService.sendChatMessage(sessionId: sessionId, text: prompt, clientSendId: echo.id)
        } catch where workChatErrorIndicatesActiveTurn(error) {
          updateLocalEchoDeliveryState(echoId: echo.id, deliveryState: "queued")
          delivery = try await syncService.steerChatSession(sessionId: sessionId, text: prompt)
        }
      }
      switch delivery {
      case .queued(let steerId):
        updateLocalEchoDeliveryState(echoId: echo.id, deliveryState: "queued")
        if let steerId {
          upsertOptimisticPendingSteer(id: steerId, text: prompt, timestamp: echo.timestamp)
        }
      case .sent:
        updateLocalEchoDeliveryState(echoId: echo.id, deliveryState: nil)
        await refreshChatStateAfterAction(forceRemote: true)
        reconcileLocalEchoMessages()
      case .dropped:
        // Opening prompt steered into a full queue; the host dropped it. Remove
        // the optimistic echo and surface the queue-full notice instead of
        // leaving it as if delivered.
        ADEHaptics.error()
        localEchoMessages.removeAll { $0.id == echo.id }
        errorMessage = "Message not sent — the queue is full. Wait for the current turn to finish, then resend."
        return
      case .heldByServer:
        // ADE Cloud holds it: the thread draws the held message as the one copy.
        localEchoMessages.removeAll { $0.id == echo.id }
      }
      errorMessage = nil
      // The opener a person typed on the new-chat screen counts like a composer send.
      noteAdProofSent(echo.id)
    } catch {
      ADEHaptics.error()
      localEchoMessages.removeAll { $0.id == echo.id }
      composerDraftRestore = WorkChatComposerDraftRestore(text: prompt)
      errorMessage = error.localizedDescription
    }
  }

  @MainActor
  func stageInitialOpeningPromptEchoIfNeeded() {
    let prompt = trimmedInitialOpeningPrompt
    guard !prompt.isEmpty else { return }
    let promptKey = "\(sessionId)|\(prompt)"
    guard stagedOpeningPromptKey != promptKey else { return }
    stagedOpeningPromptKey = promptKey
    let useSteer = shouldSteerActiveTurn
    let deliveryState = initialOpeningPromptDispatchHandled
      ? initialOpeningDeliveryState
      : ((sendWillQueueChatMessage || useSteer) ? "queued" : "sending")
    localEchoMessages.append(WorkLocalEchoMessage(
      text: prompt,
      timestamp: workDateFormatter.string(from: Date()),
      deliveryState: deliveryState,
      attachments: initialOpeningAttachments.isEmpty ? nil : initialOpeningAttachments
    ))
    syncThreadOverlays()
  }

  @MainActor
  func upsertOptimisticPendingSteer(
    id: String,
    text: String,
    timestamp: String,
    attachments: [AgentChatFileRef]? = nil
  ) {
    let turnId = latestActiveTurnId(from: transcript)
    let model = WorkPendingSteerModel(id: id, text: text, attachments: attachments, turnId: turnId, timestamp: timestamp)
    if let index = optimisticPendingSteers.firstIndex(where: { $0.id == id }) {
      optimisticPendingSteers[index] = model
    } else {
      optimisticPendingSteers.append(model)
    }
    syncThreadOverlays()
  }

  @MainActor
  func reconcileOptimisticPendingSteers(with transcript: [WorkChatEnvelope]) {
    guard !optimisticPendingSteers.isEmpty else { return }
    // The engine already folded the canonical pending queue for this frame.
    let pendingIds = Set(
      (threadModel?.frame?.snapshot.pendingSteers ?? derivePendingWorkSteers(from: transcript)).map(\.id)
    )
    optimisticPendingSteers.removeAll { steer in
      transcriptContainsResolvedSteer(transcript, steer: steer) || pendingIds.contains(steer.id)
    }
  }

  /// Belt for the case where the host flushed queued steers at turn end
  /// (`deliverNextQueuedSteer`) but the graduation events never reached the
  /// phone, leaving optimistic steers stuck as "Sends after turn" forever.
  /// After an authoritative refresh from a reachable host, any optimistic steer
  /// the host no longer lists as pending has been delivered (or cancelled) — the
  /// steer id is the host-assigned id, so absence is definitive. We never drop
  /// while the host is unreachable or the refresh came back empty.
  ///
  /// The authoritative refresh is a fresh host snapshot into the engine: once
  /// a host-origin frame newer than the request lands, any optimistic steer the
  /// host no longer lists as pending has been delivered or cancelled.
  @MainActor
  func reconcileOptimisticSteersAfterTurnEnd() async {
    guard !optimisticPendingSteers.isEmpty, isLiveAndReachable, let threadModel else { return }
    let requestedAfterRevision = threadModel.frame?.revision ?? 0
    threadModel.retry()
    for _ in 0..<40 {
      try? await Task.sleep(nanoseconds: 200_000_000)
      guard !Task.isCancelled else { return }
      if let frame = threadModel.frame,
         frame.revision > requestedAfterRevision,
         frame.cacheOrigin == .host || frame.cacheOrigin == .mixed {
        break
      }
    }
    guard isLiveAndReachable, !transcript.isEmpty else { return }
    let canonicalPendingIds = Set(derivePendingWorkSteers(from: transcript).map(\.id))
    optimisticPendingSteers.removeAll { !canonicalPendingIds.contains($0.id) }
  }

  @MainActor
  func reconcileLocalEchoMessages() {
    let next = workLocalEchoesRetiredByTranscript(localEchoMessages, transcript: transcript)
    guard next.count != localEchoMessages.count else { return }
    localEchoMessages = next
  }

  @MainActor
  func refreshChatInfoSnapshots() {
    chatInfoTranscriptShape = workChatInfoTranscriptShape(transcript)
    refreshSubagentSnapshots()
    refreshScheduledWorkSnapshots()
  }

  @MainActor
  func refreshSubagentSnapshots() {
    let local = buildWorkSubagentSnapshots(from: transcript)
    let roster = chatChildRoster
    let next = workChatInfoSubagentsWithChildChats(
      mergeWorkSubagentSnapshots(local: local, remote: remoteSubagentSnapshots),
      roster: roster,
      // The live summary cache first: the roster is the list's copy, and the
      // list stops rebuilding while a chat covers it on a phone.
      summary: { id in syncService.chatSummaryCache[id] ?? roster.summaries[id] }
    )
    .map(markingWaitingSubagents(workWaitingSubagentKeys(
      from: transcript,
      hostPendingInputItemId: hostPendingInputItemId
    )))
    if next != subagentSnapshots {
      subagentSnapshots = next
      subagentSnapshotsRenderSignature = workSubagentSnapshotsRenderSignature(next)
    }
  }

  /// An in-thread subagent with an open card in this chat reads "Needs you",
  /// like a waiting child chat.
  private func markingWaitingSubagents(_ keys: Set<String>) -> (WorkSubagentSnapshot) -> WorkSubagentSnapshot {
    { snapshot in
      guard !keys.isEmpty, keys.contains(snapshot.agentId ?? snapshot.taskId) || keys.contains(snapshot.taskId) else {
        return snapshot
      }
      var next = snapshot
      next.needsInput = true
      return next
    }
  }

  @MainActor
  func refreshScheduledWorkSnapshots() {
    let managedWork = chatSummary?.scheduledWork
      ?? lastKnownChatSummary?.scheduledWork
      ?? initialChatSummary?.scheduledWork
    let next = mergeManagedWorkScheduledWorkSnapshots(
      local: buildWorkScheduledWorkSnapshots(from: transcript),
      managedWork: managedWork
    )
    if next != scheduledWorkSnapshots {
      scheduledWorkSnapshots = next
      scheduledWorkSnapshotsRenderSignature = workScheduledWorkSnapshotsRenderSignature(next)
    }
  }

  @MainActor
  func applyScheduledWorkCancellationResult(_ result: AgentChatCancelScheduledWorkResult) {
    guard var summary = chatSummary ?? lastKnownChatSummary ?? initialChatSummary else { return }
    var managedWork = summary.scheduledWork ?? []
    if let index = managedWork.firstIndex(where: { $0.id == result.schedule.id }) {
      managedWork[index] = result.schedule
    } else {
      managedWork.append(result.schedule)
    }
    summary.scheduledWork = managedWork
    chatSummary = summary
    lastKnownChatSummary = summary
    refreshScheduledWorkSnapshots()
  }

  @MainActor
  func refreshRemoteSubagentSnapshots() async {
    guard subagentCapability.canList,
          !remoteSubagentRefreshInFlight
    else { return }
    remoteSubagentRefreshInFlight = true
    defer { remoteSubagentRefreshInFlight = false }
    do {
      let remote = try await syncService.fetchSubagents(sessionId: sessionId)
      let snapshots = remote.map(workSubagentSnapshot(from:))
      if snapshots != remoteSubagentSnapshots {
        remoteSubagentSnapshots = snapshots
        refreshSubagentSnapshots()
      }
    } catch {
      // Drawer hydration is opportunistic; the local transcript-derived roster
      // stays usable when an older desktop build lacks chat.listSubagents.
    }
  }

  /// Present the unified Chat Info sheet (subagents, background, schedule),
  /// derived from the engine's current transcript plus the host's roster.
  @MainActor
  func prepareChatInfoPresentation() async {
    refreshChatInfoSnapshots()
    chatInfoPresented = true
    await refreshRemoteSubagentSnapshots()
  }



  /// Tapping an in-thread subagent expands its card, and nothing more.
  ///
  /// A subagent that runs INSIDE a main thread (a Claude/Codex native Task) is
  /// not a chat: it has no composer, no lane and no life of its own, and its
  /// transcript is the parent's work seen from one level down. Opening it on a
  /// phone replaced the thread the user was reading with a read-only copy they
  /// had to back out of, while the card beside it already carried the label,
  /// model, status, latest summary and final result — everything a phone can
  /// act on. So the card is all there is now, and the drill-in and its
  /// per-second transcript polling are gone.
  ///
  /// A spawned child CHAT (`chat:<id>`) is different: it is a full chat, and
  /// a nested one is listed nowhere but here. Tapping it opens it.
  @MainActor
  func handleSubagentSelection(_ snapshot: WorkSubagentSnapshot) async {
    let childId = workChatInfoRosterChildId(snapshot, roster: chatChildRoster)
      ?? workChatInfoChildSessionId(snapshot)
    if let childId, openChildChat(childId) {
      return
    }
    toggleExpandedSubagentDetail(snapshot.taskId)
  }

  /// Opens a child chat the way `openParentSession()` opens the parent: one
  /// navigation request the Work root resolves. The lane id comes from the
  /// child's own Work row, so a child on another machine carries that
  /// machine's namespaced lane id and the root opens it through that machine.
  /// Without a row, a child opens when both chats are on this machine, or when
  /// the CTO tab's chat is on another machine whose roster lists the child.
  /// Otherwise there is no lane to route by, and false is returned so the row
  /// just expands rather than opening on the wrong machine.
  @MainActor
  func openChildChat(_ childId: String) -> Bool {
    let laneId: String?
    if let rowLaneId = chatChildRoster.childrenById[childId]?.laneId {
      laneId = rowLaneId
    } else if !isRemoteMachineChat, let parentMachineKey = registeredRemoteMachineKey {
      // A chat this one started runs on this chat's machine; that machine's
      // roster names its lane.
      guard let childLaneId = syncService.remoteMachineRosterChat(sessionId: childId)?.laneId else { return false }
      laneId = workRemoteLaneId(machineKey: parentMachineKey, laneId: childLaneId)
    } else if !isRemoteMachineChat,
              syncService.remoteMachineChat(sessionId: sessionId) == nil,
              syncService.remoteMachineChat(sessionId: childId) == nil {
      laneId = nil
    } else {
      return false
    }
    requestWorkNavigation(WorkSessionNavigationRequest(sessionId: childId, laneId: laneId))
    return true
  }

  /// Opens a chat the CTO started on another machine or ADE Cloud (its
  /// "Started a new task … on <machine>" row). A chat the Work list holds for
  /// another machine opens through that machine's namespaced lane id. When
  /// this chat is itself on another machine, the child may be on the one the
  /// phone is focused on, so its plain lane id goes to the Work root, which
  /// says so if the chat is not there. Otherwise the phone cannot tell where
  /// the chat runs: nothing opens rather than the wrong machine, and the chat
  /// says the child is not listed yet.
  @MainActor
  func openRemoteSpawnedChat(_ spawn: CtoRemoteSpawn) {
    guard let childId = spawn.sessionId else { return }
    let laneId: String?
    if let remote = syncService.remoteMachineChat(sessionId: childId) {
      // An ADE Cloud launch result names no lane; the machine's roster does.
      // Without a namespaced lane the Work tab opens the chat on the focused
      // machine, so a chat whose lane is still unknown does not open.
      guard let lane = spawn.laneId ?? syncService.remoteMachineRosterChat(sessionId: childId)?.laneId else {
        errorMessage = remoteSpawnNotListedMessage(spawn)
        return
      }
      laneId = workRemoteLaneId(machineKey: remote.machineKey, laneId: lane)
    } else if isRemoteMachineChat || registeredRemoteMachineKey != nil {
      laneId = spawn.laneId
    } else {
      errorMessage = remoteSpawnNotListedMessage(spawn)
      return
    }
    requestWorkNavigation(WorkSessionNavigationRequest(sessionId: childId, laneId: laneId))
  }

  /// Chat Info, opened on one subagent with its detail (result, last activity) expanded.
  @MainActor
  func openSubagentDetail(_ snapshot: WorkSubagentSnapshot) async {
    expandedSubagentDetailIds.insert(snapshot.taskId)
    await prepareChatInfoPresentation()
  }

  /// A child chat's current title: its Work row, else another machine's roster.
  @MainActor
  func childChatTitle(_ childId: String) -> String? {
    let title = chatChildRoster.childrenById[childId]?.title
      ?? syncService.remoteMachineRosterChat(sessionId: childId)?.title
    let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : trimmed
  }

  private func remoteSpawnNotListedMessage(_ spawn: CtoRemoteSpawn) -> String {
    "The chat on \(spawn.machineName) is not in this phone's list yet. Try again in a moment."
  }

  @MainActor
  private func requestWorkNavigation(_ request: WorkSessionNavigationRequest) {
    if chatInfoPresented {
      // The sheet goes first: the request replaces this chat, and a sheet
      // still up over it would be torn down mid-presentation.
      closeChatInfoThen { syncService.requestedWorkSessionNavigation = request }
    } else {
      syncService.requestedWorkSessionNavigation = request
    }
  }

  /// Dismisses Chat Info, then runs `action` once the sheet's dismissal has
  /// finished: presenting or navigating while it is still animating out tears
  /// it down mid-transition.
  @MainActor
  func closeChatInfoThen(_ action: @escaping @MainActor () -> Void) {
    chatInfoPresented = false
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(350))
      action()
    }
  }

  @MainActor
  func toggleExpandedSubagentDetail(_ taskId: String) {
    if expandedSubagentDetailIds.contains(taskId) {
      expandedSubagentDetailIds.remove(taskId)
    } else {
      expandedSubagentDetailIds.insert(taskId)
    }
  }

  @MainActor
  func updateLocalEchoDeliveryState(echoId: String, deliveryState: String?) {
    guard let index = localEchoMessages.firstIndex(where: { $0.id == echoId }) else { return }
    localEchoMessages[index].deliveryState = deliveryState
  }

  @MainActor
  func updateLocalEchoAttachments(echoId: String, attachments: [AgentChatFileRef]?) {
    guard let index = localEchoMessages.firstIndex(where: { $0.id == echoId }) else { return }
    guard localEchoMessages[index].attachments != attachments else { return }
    localEchoMessages[index].attachments = attachments
  }

  @MainActor
  func pollIfNeeded() async {
    guard isLiveAndReachable,
          let session,
          isChatSession(session)
    else { return }
    // liveTurnActiveHint keeps the loop eligible when a desktop-started turn
    // is streaming but the synced session row hasn't flipped to running yet —
    // the row catches up via refreshSessionRowFromLocalStore / the loop's own
    // summary refresh below.
    let initialStatus = normalizedWorkChatSessionStatus(session: session, summary: chatSummary)
    guard liveTurnActiveHint != false,
          initialStatus == "active" || initialStatus == "awaiting-input" || liveTurnActiveHint == true
    else { return }
    while !Task.isCancelled, isLiveAndReachable,
      {
        guard self.liveTurnActiveHint != false else { return false }
        let status = normalizedWorkChatSessionStatus(session: self.session, summary: self.chatSummary)
        return status == "active" || status == "awaiting-input" || self.liveTurnActiveHint == true
      }() {
      // Transcript updates stream into the thread engine on their own; this
      // loop only keeps the summary, the session row and proof current.
      let now = Date()
      let sessionRefreshInterval = syncService.prefersReducedSyncLoad ? 10.0 : 5.0
      if now.timeIntervalSince(lastSessionRowRefreshAt) >= sessionRefreshInterval {
        lastSessionRowRefreshAt = now
        await refreshChatSummaryFromHost()
        if let refreshedSession = try? await syncService.fetchSession(id: sessionId) {
          self.session = refreshedSession
        }
      }
      let artifactRefreshInterval = syncService.prefersReducedSyncLoad ? 30.0 : 12.0
      if now.timeIntervalSince(lastArtifactRefreshAt) >= artifactRefreshInterval {
        await refreshArtifacts(force: false)
      }
      try? await Task.sleep(nanoseconds: syncService.prefersReducedSyncLoad ? 3_000_000_000 : 1_700_000_000)
    }
  }
}

// MARK: - Empty-thread probe

/// Why a chat that is working shows nothing, or nil when it is fine. Field
/// reports showed chats on another machine streaming live activity under
/// "No chat messages yet" until the user sent a message.
func workChatEmptyThreadAnomaly(
  shownTimelineCount: Int,
  isStreamingTurn: Bool,
  sessionDeleted: Bool,
  loadState: WorkChatTranscriptLoadState,
  diagnostics: ChatThreadIngestDiagnostics,
  isLiveAndReachable: Bool
) -> String? {
  // Only the idle empty state claims "No chat messages yet"; loading shows a
  // skeleton and a failure shows Retry, which are different reports.
  guard isLiveAndReachable, !sessionDeleted, shownTimelineCount == 0, loadState == .idle else { return nil }
  guard isStreamingTurn || diagnostics.liveEventCount > 0 else { return nil }
  if diagnostics.awaitingBoundaryPage { return "held_for_boundary_page" }
  if diagnostics.snapshotCount == 0 { return "no_snapshot" }
  if diagnostics.lastSnapshotEventCount == 0 { return "empty_snapshot" }
  return "snapshot_not_rendered"
}

extension WorkSessionDestinationView {
  /// While the chat is open, look every 10 s for the empty-thread state or an
  /// unanswered transcript request, and report it to Sentry once per
  /// appearance with the stream trace that says where the history went.
  /// Reading a frame costs nothing; the report is rare.
  @MainActor
  func runEmptyThreadProbe() async {
    let openedAt = Date()
    while !Task.isCancelled {
      try? await Task.sleep(nanoseconds: 10_000_000_000)
      guard !Task.isCancelled, let threadModel else { continue }
      let shown = threadModel.frame
      let latest = await threadModel.engine.currentFrame
      guard !Task.isCancelled, let reference = latest ?? shown else { continue }
      // The link is up but the machine never answered the transcript request:
      // the pane shows "Couldn't load the transcript". Nothing else reports it.
      if isLiveAndReachable, !reference.sessionDeleted, case .failed(let message) = reference.loadState {
        reportChatStreamAnomaly(
          domain: "ADE.ChatTranscriptUnanswered",
          area: "chat.transcript_unanswered",
          kind: "transcript_unanswered",
          description: "Chat transcript request went unanswered on a live link",
          shown: shown,
          latest: latest,
          openedAt: openedAt,
          extra: ["loadFailure": String(message.prefix(160))]
        )
        return
      }
      guard let kind = workChatEmptyThreadAnomaly(
        shownTimelineCount: shown?.presentation.timelineCount ?? 0,
        isStreamingTurn: shown?.isStreamingTurn ?? reference.isStreamingTurn,
        sessionDeleted: reference.sessionDeleted,
        loadState: reference.loadState,
        diagnostics: reference.ingestDiagnostics,
        isLiveAndReachable: isLiveAndReachable
      ) else { continue }
      reportChatStreamAnomaly(
        domain: "ADE.ChatEmptyThread",
        area: "chat.empty_thread.\(kind)",
        kind: kind,
        description: "Working chat shows no messages (\(kind))",
        shown: shown,
        latest: latest,
        openedAt: openedAt
      )
      return
    }
  }

  @MainActor
  private func reportChatStreamAnomaly(
    domain: String,
    area: String,
    kind: String,
    description: String,
    shown: ChatThreadFrame?,
    latest: ChatThreadFrame?,
    openedAt: Date,
    extra: [String: String] = [:]
  ) {
    let ingest = (latest ?? shown)?.ingestDiagnostics ?? ChatThreadIngestDiagnostics()
    var context = syncService.chatStreamDiagnostics(sessionId: sessionId)
    context.merge(extra) { _, new in new }
    context["area"] = area
    context["kind"] = kind
    context["sessionId"] = sessionId
    context["machineKey"] = threadKey?.machineKey ?? "nil"
    // The scope kind only: a cross-project key carries the project's root path.
    context["threadScope"] = threadKey.map {
      switch $0.scope {
      case .project: return "project"
      case .personal: return "personal"
      case .crossProject: return "crossProject"
      }
    } ?? "nil"
    context["isRemoteMachineChat"] = String(isRemoteMachineChat)
    context["isCrossProject"] = String(isCrossProject)
    context["personalChat"] = String(personalChat)
    context["provider"] = composerChatSummary?.provider ?? "nil"
    context["secondsOpen"] = String(Int(Date().timeIntervalSince(openedAt)))
    context["shownRevision"] = shown.map { String($0.revision) } ?? "nil"
    context["engineRevision"] = latest.map { String($0.revision) } ?? "nil"
    context["shownTimeline"] = shown.map { String($0.presentation.timelineCount) } ?? "nil"
    context["engineTimeline"] = latest.map { String($0.presentation.timelineCount) } ?? "nil"
    context["engineTranscript"] = latest.map { String($0.transcript.count) } ?? "nil"
    context["loadState"] = (latest ?? shown).map { String(describing: $0.loadState).prefix(40).description } ?? "nil"
    context["cacheOrigin"] = (latest ?? shown).map { String(describing: $0.cacheOrigin) } ?? "nil"
    context["engineSnapshots"] = String(ingest.snapshotCount)
    context["engineLastSnapshotEvents"] = String(ingest.lastSnapshotEventCount)
    context["engineLastSnapshotResumed"] = String(ingest.lastSnapshotResumed)
    context["engineLastSnapshotResumeKind"] = ingest.lastSnapshotResumeKind ?? "nil"
    context["engineLastSnapshotGap"] = String(ingest.lastSnapshotGap)
    context["engineLastSnapshotTruncated"] = String(ingest.lastSnapshotTruncated)
    context["engineLastSnapshotChatLogV2"] = String(ingest.lastSnapshotHostSupportsChatLogV2)
    context["engineLiveEvents"] = String(ingest.liveEventCount)
    context["engineLiveSinceSnapshot"] = String(ingest.liveEventsSinceSnapshot)
    context["engineDiskRows"] = String(ingest.hasDiskRows)
    context["engineAwaitingBoundaryPage"] = String(ingest.awaitingBoundaryPage)
    CrashReporting.capture(
      NSError(
        domain: domain,
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: description]
      ),
      context: context
    )
  }
}

/// Register the chat-command routing a destination needs before anything
/// reads or sends for it. Idempotent; shared by `init` (so the engine key is
/// right for the first render) and `onAppear`.
@MainActor
func workRegisterChatCommandScope(
  _ syncService: SyncService,
  sessionId: String,
  personalChat: Bool,
  personalChatMachineKey: String? = nil,
  crossProjectContext: WorkChatCrossProjectContext?
) {
  if personalChat {
    syncService.setPersonalChatScope(sessionId: sessionId, machineKey: personalChatMachineKey)
    return
  }
  if let crossProjectContext,
     let machineKey = crossProjectContext.machineKey,
     machineKey != syncService.focusedMachineKey {
    syncService.setRemoteMachineChatScope(
      sessionId: sessionId,
      machineKey: machineKey,
      projectId: crossProjectContext.projectId,
      projectRootPath: crossProjectContext.projectRootPath
    )
    return
  }
  guard let crossProjectContext,
        hubChatIsForeignProject(
          context: crossProjectContext,
          ownerIsActive: syncService.isActiveProject(
            id: crossProjectContext.projectId,
            rootPath: crossProjectContext.projectRootPath
          )
        )
  else { return }
  syncService.setCrossProjectChatScope(
    sessionId: sessionId,
    projectId: crossProjectContext.projectId,
    projectRootPath: crossProjectContext.projectRootPath
  )
}

/// What the empty timeline may claim for a thread frame (edge case 21). The
/// engine reports `.loading` only while it has neither disk rows nor a host
/// snapshot; offline, that wait cannot end, so it becomes the idle "reconnect"
/// state. A frame with cached rows is `.idle` and shows them, offline or not.
func workChatTranscriptLoadState(
  frame: ChatThreadFrame?,
  isLiveAndReachable: Bool
) -> WorkChatTranscriptLoadState {
  guard let frame else {
    return isLiveAndReachable ? .loading : .idle
  }
  if frame.sessionDeleted {
    return .failed("This chat was deleted on the machine.")
  }
  if case .loading = frame.loadState, !isLiveAndReachable {
    return .idle
  }
  return frame.loadState
}

/// Envelope count + newest id: changes when an envelope is added, not when a
/// streaming delta grows the last one. Gates the Chat Info roster scans.
func workChatInfoTranscriptShape(_ transcript: [WorkChatEnvelope]) -> String {
  "\(transcript.count)|\(transcript.last.map(workChatEnvelopeMergeKey) ?? "")"
}

/// Everything the destination feeds the thread engine as overlays. Equatable
/// so a single `onChange` pushes a new value only when one of them moved.
struct WorkChatThreadOverlayInputs: Equatable {
  var localEchoMessages: [WorkLocalEchoMessage]
  var optimisticPendingSteers: [WorkPendingSteerModel]
  var artifacts: [ComputerUseArtifactSummary]
  var cardExpansionSignature: Int
  var expandedTurnIds: Set<String>
  var summary: ChatThreadSummaryContext
  var sessionStatus: String
}

extension WorkSessionDestinationView {
  /// The card the host still holds open: the chat summary's, else the session row's.
  var hostPendingInputItemId: String? {
    let summaryPendingId = composerChatSummary?.pendingInputItemId?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return summaryPendingId.isEmpty ? (session ?? initialSession)?.pendingInputItemId : summaryPendingId
  }

  var threadOverlayInputs: WorkChatThreadOverlayInputs {
    let summary = composerChatSummary
    let currentSession = session ?? initialSession
    let usageLimitResume = summary.flatMap { workUsageLimitResumeModel(for: $0) }
    return WorkChatThreadOverlayInputs(
      localEchoMessages: localEchoMessages,
      optimisticPendingSteers: optimisticPendingSteers,
      // Proof artifacts render in the thread; a quick look has none.
      artifacts: artifacts,
      cardExpansionSignature: workCardExpansionRenderSignature(cardExpansion),
      expandedTurnIds: workExpandedTurnFoldIds(cardExpansion),
      summary: ChatThreadSummaryContext(
        provider: summary?.provider ?? "",
        providerFallback: workChatProviderFamilyFromToolType(currentSession?.toolType),
        model: summary?.model ?? "",
        modelId: summary?.modelId,
        usageLimitTurnId: usageLimitResume?.turnId,
        hasUsageLimitResume: usageLimitResume != nil,
        pendingInputItemId: hostPendingInputItemId,
        claudeGoal: summary?.claudeGoal,
        chatGoal: summary?.chatGoal,
        orchestrationParentSessionId: summary?.orchestrationParentSessionId,
        rowEndedAtCandidates: [
          summary?.idleSinceAt,
          summary?.endedAt,
          currentSession?.chatIdleSinceAt,
          currentSession?.endedAt,
        ].compactMap { $0 },
        isLive: isLiveAndReachable
      ),
      sessionStatus: normalizedWorkChatSessionStatus(session: currentSession, summary: chatSummary)
    )
  }

  /// Push the destination-owned overlays into the engine. Synchronous up to
  /// the engine hop: a send handler calls it right after appending its echo,
  /// before any `await`, so the bubble is in the next frame.
  @MainActor
  func syncThreadOverlays() {
    guard let threadModel else { return }
    let inputs = threadOverlayInputs
    threadModel.updateOverlays { overlays in
      overlays.localEchoMessages = inputs.localEchoMessages
      overlays.optimisticPendingSteers = inputs.optimisticPendingSteers
      overlays.artifacts = inputs.artifacts
      overlays.cardExpansionSignature = inputs.cardExpansionSignature
      overlays.expandedTurnIds = inputs.expandedTurnIds
      overlays.summary = inputs.summary
      overlays.sessionStatus = inputs.sessionStatus
    }
  }

  /// Hold this chat's engine while the view is on screen.
  @MainActor
  func attachThreadModel() {
    guard !threadAttached, let key = syncService.chatThreadKey(for: sessionId) else { return }
    let model = syncService.chatThreadRegistry.attach(key)
    threadAttached = true
    if threadKey != key || threadModel !== model {
      threadKey = key
      threadModel = model
    }
  }

  @MainActor
  func detachThreadModel() {
    guard threadAttached, let threadKey else { return }
    threadAttached = false
    syncService.chatThreadRegistry.detach(threadKey)
  }

  /// The chat's routing scope changed (Hub activation or its rollback): move
  /// the attach to the engine SyncService now routes this chat's frames to.
  @MainActor
  func rebindThreadModelIfNeeded() {
    guard let key = syncService.chatThreadKey(for: sessionId), key != threadKey else { return }
    detachThreadModel()
    threadKey = key
    threadModel = syncService.chatThreadRegistry.model(for: key)
    attachThreadModel()
    syncThreadOverlays()
  }

  /// Open the chat's live stream once per appearance, in the same run-loop
  /// turn as the engine attach.
  ///
  /// - Warm engine on a `chatLogV2` host: resume from the engine's durable
  ///   sequence (the subscribe payload carries it); nothing is re-sent when the
  ///   stream never closed.
  /// - Anything else: a full snapshot. Cached rows are already on screen from
  ///   disk; the snapshot is authoritative for its range and extends them.
  @MainActor
  func openThreadSubscriptionIfNeeded() {
    guard !threadSubscriptionOpened,
          let currentSession = session ?? initialSession,
          isChatSession(currentSession)
    else { return }
    threadSubscriptionOpened = true
    let engineWarm = threadKey.flatMap { syncService.chatThreadRegistry.resumePoint(for: $0) } != nil
    let streamLive = syncService.chatSubscriptionIsLive(sessionId: sessionId)
    let requestSnapshot = !engineWarm || (!syncService.chatSupportsLogV2(sessionId: sessionId) && !streamLive)
    syncService.subscribeToChatEventsNow(sessionId: sessionId, requestSnapshot: requestSnapshot)
  }

  /// A held message the transcript now shows is the chat's own message:
  /// the thread stops drawing the held copy, for good. Cheap when nothing
  /// is held (no account key, or no held message).
  @MainActor
  func retireCloudHeldShownInTranscript(_ transcript: [WorkChatEnvelope]) {
    guard let accountKey = cloudQueueAccountKey else { return }
    let held = accountCloud.threadMessages(machineKey: accountKey, chatId: sessionId)
    guard !held.isEmpty else { return }
    accountCloud.retireFromThread(cloudHeldMessagesShown(held, in: transcript, textMatchedRows: accountCloud.textMatchedTranscriptRows))
  }

  /// Per-frame bookkeeping that needs the transcript: echo and steer
  /// reconciliation (cheap, and guarded on having any), the summary-mode
  /// patch from `session_meta_updated`, and the Chat Info roster (only when an
  /// envelope was added).
  @MainActor
  func handleThreadFrameApplied() {
    reconcileChatSummaryModeFromCacheIfNeeded()
    let transcript = self.transcript
    if !optimisticPendingSteers.isEmpty {
      reconcileOptimisticPendingSteers(with: transcript)
    }
    if !localEchoMessages.isEmpty {
      reconcileLocalEchoMessages()
    }
    retireCloudHeldShownInTranscript(transcript)
    if workChatInfoTranscriptShape(transcript) != chatInfoTranscriptShape {
      refreshChatInfoSnapshots()
    }
    // The transcript card is durable; its projected summary is the action
    // surface. When an approval card appears or settles (here or on another
    // client), refresh the summary so an idle caller chat shows or clears the
    // banner without turn polling. Only the tail is scanned, so a long chat
    // pays a constant cost per frame.
    let cards = workCrossMachineBatchApprovalCardsSignature(transcript)
    if cards.signature != crossMachineBatchApprovalCardsSignature {
      let hadCards = !crossMachineBatchApprovalCardsSignature.isEmpty
      crossMachineBatchApprovalCardsSignature = cards.signature
      // A first look at settled cards needs nothing; a live card or a change does.
      if hadCards || cards.hasLiveCard {
        Task { await refreshChatSummaryFromHost() }
      }
    }
  }
}

/// Id and terminal state of the batch-move approval cards in the last 24
/// transcript entries, and whether any of them is still live.
func workCrossMachineBatchApprovalCardsSignature(
  _ transcript: [WorkChatEnvelope]
) -> (signature: String, hasLiveCard: Bool) {
  var parts: [String] = []
  var hasLiveCard = false
  for envelope in transcript.suffix(24) {
    guard case .adeCard(let card) = envelope.event,
          card.variant == "cross_machine_batch_move_approval"
    else { continue }
    if !card.isTerminal { hasLiveCard = true }
    parts.append("\(card.id):\(card.isTerminal ? 1 : 0)")
  }
  return (parts.joined(separator: ","), hasLiveCard)
}

extension WorkSessionDestinationView: Equatable {
  static func == (lhs: WorkSessionDestinationView, rhs: WorkSessionDestinationView) -> Bool {
    lhs.sessionId == rhs.sessionId
      && lhs.initialOpeningPrompt == rhs.initialOpeningPrompt
      && lhs.initialOpeningPromptDispatchHandled == rhs.initialOpeningPromptDispatchHandled
      && lhs.initialOpeningDeliveryState == rhs.initialOpeningDeliveryState
      && lhs.initialOpeningAttachments == rhs.initialOpeningAttachments
      && lhs.initialSession == rhs.initialSession
      && lhs.initialChatSummary == rhs.initialChatSummary
      && (lhs.transitionNamespace == nil) == (rhs.transitionNamespace == nil)
      && lhs.isLive == rhs.isLive
      && lhs.navigationChrome == rhs.navigationChrome
      && lhs.duoPaneOpen == rhs.duoPaneOpen
      && lhs.duoShowsSidebar == rhs.duoShowsSidebar
      && (lhs.onDuoToggleSidebar == nil) == (rhs.onDuoToggleSidebar == nil)
      && (lhs.onDuoBack == nil) == (rhs.onDuoBack == nil)
      && lhs.showsLaneActions == rhs.showsLaneActions
      // `compactComposer` is passed down to the composer like the other two
      // surface flags, so leaving it out let the render gate swallow a change
      // to it.
      && lhs.compactComposer == rhs.compactComposer
      && lhs.navigationTitleOverride == rhs.navigationTitleOverride
      && lhs.lanesRenderSignature == rhs.lanesRenderSignature
      && lhs.crossProjectContext == rhs.crossProjectContext
      && lhs.personalChat == rhs.personalChat
      && lhs.personalChatMachineKey == rhs.personalChatMachineKey
      && lhs.liveRedirectOnlySends == rhs.liveRedirectOnlySends
      && lhs.sideChatParentSessionId == rhs.sideChatParentSessionId
  }
}

private struct WorkSessionNavigationChromeModifier<TrailingControls: View>: ViewModifier {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.layoutDirection) private var layoutDirection
  @State private var contentWidth: CGFloat = 0
  /// The display carries the tabs on a vertical edge rail (the Duo's closed
  /// outer display). Hiding the tab bar there does not hide the rail; it left
  /// an empty glass capsule floating under the composer.
  @State private var displayHasEdgeRail = false
  /// The display has a rail along its trailing edge in either orientation
  /// (the Duo's outer display: upright, or held sideways with its camera
  /// column on the right).
  @State private var displayHasSideRail = false

  let mode: WorkSessionNavigationChrome
  let title: String
  let subtitle: String?
  /// Overrides Back for `.column` and any other mode that supplies one. Nil
  /// keeps the pushed-detail dismiss.
  let onBack: (() -> Void)?
  /// Symbol, spoken label and accessibility id for `.column`'s leading control.
  /// The pushed detail always keeps the back chevron.
  let leadingSymbol: String
  let leadingLabel: String
  let leadingIdentifier: String
  /// The header's trailing controls as separate buttons for the edge rail's
  /// top, used where the display has one (the Duo's outer display, upright).
  let railControls: (() -> AnyView)?
  let trailingControls: () -> TrailingControls

  /// The trailing controls live on the rail, not in the header.
  private var controlsOnRail: Bool { displayHasSideRail && railControls != nil }

  @ViewBuilder
  func body(content: Content) -> some View {
    switch mode {
    case .pushedDetail:
      content
        .background {
          GeometryReader { geometry in
            Color.clear
              .preference(key: WorkSessionNavigationChromeWidthPreferenceKey.self, value: geometry.size.width)
          }
        }
        .onPreferenceChange(WorkSessionNavigationChromeWidthPreferenceKey.self) { width in
          contentWidth = width
        }
        .onGeometryChange(for: Bool.self) { proxy in
          workDisplayHasEdgeRail(proxy)
        } action: { hasRail in
          if displayHasEdgeRail != hasRail { displayHasEdgeRail = hasRail }
        }
        .onGeometryChange(for: Bool.self) { proxy in
          workDisplayHasSideRail(proxy)
        } action: { hasRail in
          if displayHasSideRail != hasRail { displayHasSideRail = hasRail }
        }
        // Keep the edge gesture pass-through: vertical scrolls and row gestures
        // still reach the chat, while the helper only dismisses true edge swipes.
        .simultaneousGesture(edgeSwipeDismissGesture(containerWidth: contentWidth))
        // Floats over the thread rather than sitting on an opaque bar: the
        // transcript extends under this inset (it ignores the top safe area and
        // reads the inset back as its own content inset), so the prose scrolls
        // behind the glass controls.
        .safeAreaInset(edge: .top, spacing: 0) {
          WorkChatGlassHeader(
            title: title,
            subtitle: subtitle,
            onBack: {
              if let onBack {
                onBack()
              } else {
                dismiss()
              }
            },
            trailingControls: { Group { if !controlsOnRail { trailingControls() } } }
          )
        }
        .navigationTitle("")
        .navigationBarBackButtonHidden(true)
        // With a rail, the bar's trailing items are the rail's top (the
        // header keeps back and the title); without one the bar stays hidden.
        .toolbar {
          if controlsOnRail, let railControls {
            ToolbarItemGroup(placement: .topBarTrailing) { railControls() }
          }
        }
        .toolbar(displayHasEdgeRail ? .automatic : .hidden, for: .tabBar)
        .toolbar(controlsOnRail ? .automatic : .hidden, for: .navigationBar)
        // The root applies the tab bar the native `TabView` honors, so it must
        // hear the same edge-rail exemption the line above makes.
        .adeRootTabBarHidden(!displayHasEdgeRail)
    case .column:
      content
        // Floats over the thread exactly as the pushed header does; only the
        // leading control and the tab bar differ. A split has no stack to pop,
        // so the leading control is the sidebar toggle, never a chevron.
        .safeAreaInset(edge: .top, spacing: 0) {
          WorkChatGlassHeader(
            title: title,
            subtitle: subtitle,
            onBack: { onBack?() },
            trailingControls: trailingControls,
            leadingSymbol: leadingSymbol,
            leadingLabel: leadingLabel,
            leadingIdentifier: leadingIdentifier
          )
        }
        .navigationTitle("")
        .toolbar(.hidden, for: .navigationBar)
    case .embedded:
      content
    }
  }

  private func edgeSwipeDismissGesture(containerWidth: CGFloat) -> some Gesture {
    DragGesture(minimumDistance: 16, coordinateSpace: .local)
      .onEnded { value in
        guard containerWidth > 0 else { return }
        guard workSessionShouldDismissForEdgeSwipe(
          startX: value.startLocation.x,
          containerWidth: containerWidth,
          layoutDirection: layoutDirection,
          translation: value.translation,
          predictedEndTranslation: value.predictedEndTranslation
        ) else { return }
        dismiss()
      }
  }
}

private struct WorkSessionNavigationChromeWidthPreferenceKey: PreferenceKey {
  static var defaultValue: CGFloat = 0

  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = nextValue()
  }
}

extension View {
  func workSessionNavigationChrome<TrailingControls: View>(
    mode: WorkSessionNavigationChrome,
    title: String,
    subtitle: String? = nil,
    leadingSymbol: String = "chevron.left",
    leadingLabel: String = "Back",
    leadingIdentifier: String = "Work.Chat.Header.Back",
    onBack: (() -> Void)? = nil,
    railControls: (() -> AnyView)? = nil,
    @ViewBuilder trailingControls: @escaping () -> TrailingControls
  ) -> some View {
    modifier(
      WorkSessionNavigationChromeModifier(
        mode: mode,
        title: title,
        subtitle: subtitle,
        onBack: onBack,
        leadingSymbol: leadingSymbol,
        leadingLabel: leadingLabel,
        leadingIdentifier: leadingIdentifier,
        railControls: railControls,
        trailingControls: trailingControls
      )
    )
  }
}

/// The header's secondary line: the machine name, or nothing when unknown.
func workChatHeaderSubtitle(machineName: String?) -> String? {
  guard let machine = machineName?.trimmingCharacters(in: .whitespacesAndNewlines),
        !machine.isEmpty else { return nil }
  return machine
}

/// The chat thread's header: an independent round glass back button, the
/// title (one line) over the machine name in a glass capsule that takes the
/// width between the back button and the trailing actions. No bar and no
/// scrim behind it — the thread runs edge to edge, up under the status bar,
/// and only the controls themselves are glass.
struct WorkChatGlassHeader<TrailingControls: View>: View {
  let title: String
  let subtitle: String?
  let onBack: () -> Void
  let trailingControls: () -> TrailingControls
  /// The leading control. A pushed chat is a back chevron; a split column swaps
  /// in the sidebar toggle, because there is nothing to go back to.
  var leadingSymbol = "chevron.left"
  var leadingLabel = "Back"
  var leadingIdentifier = "Work.Chat.Header.Back"

  var body: some View {
    HStack(alignment: .center, spacing: 8) {
      Button(action: onBack) {
        WorkChatGlassCircleLabel(systemName: leadingSymbol, glyphSize: 18)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(leadingLabel)
      .accessibilityIdentifier(leadingIdentifier)

      titleCapsule
        .layoutPriority(1)

      trailingControls()
    }
    .padding(.horizontal, 12)
    .padding(.top, 2)
    .padding(.bottom, 6)
  }

  private var trimmedSubtitle: String? {
    guard let subtitle = subtitle?.trimmingCharacters(in: .whitespacesAndNewlines),
          !subtitle.isEmpty else { return nil }
    return subtitle
  }

  private var titleCapsule: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
        .truncationMode(.tail)
      if let trimmedSubtitle {
        Text(trimmedSubtitle)
          .font(.caption2.weight(.medium))
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)
          .truncationMode(.middle)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 4)
    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    // Stops growing where the pills and the prompt box stop, so the largest
    // text sizes keep a title that fits beside the back button.
    .dynamicTypeSize(...workComposerMaxDynamicType)
    .workChatGlass(in: Capsule(style: .continuous))
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

/// What the roster wait of a chat with no row is keyed on: a new chat, a new
/// computer, or a row that arrived restarts or ends it.
private struct RemoteRosterRowWait: Equatable {
  let sessionId: String
  let machineKey: String?
  let waiting: Bool
}
