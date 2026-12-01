import SwiftUI

// A launch on ADE Cloud in the normal Work flow. A chat started on ADE Cloud
// has no session id until its new computer runs it. Until then it lists in
// Work as a launch row, and it opens as the launch's own chat page (the
// message, then the setup steps), the same way a chat starting in a new lane
// on a computer of your own does. When the chat runs, the page opens the real
// chat on its computer. A lane launch ("New computer" for a kept lane) shows
// the same setup card, with no message and no composer.

private let workCloudLaunchRoutePrefix = "ade-cloud-launch:"
/// The longest first line the row and the page title show.
private let workCloudLaunchTitleLimit = 72

/// The Work route id of a chat still starting on ADE Cloud. Never saved as the
/// open route or as seen: no machine knows it.
func workCloudLaunchRouteSessionId(_ launchId: String) -> String {
  workCloudLaunchRoutePrefix + launchId
}

/// The launch id behind a Work route id, or nil for a real chat.
func workCloudLaunchId(routeSessionId: String) -> String? {
  guard routeSessionId.hasPrefix(workCloudLaunchRoutePrefix) else { return nil }
  let id = String(routeSessionId.dropFirst(workCloudLaunchRoutePrefix.count))
  return id.isEmpty ? nil : id
}

/// `CLOUD_LAUNCH_IN_USE_CANCEL_NOTE`: a cancel of a launch whose computer someone used.
let workCloudLaunchInUseCancelNote = "Another chat or terminal was used on this computer; that work is deleted too."

/// The cancel confirm of a launch, on its card and its row.
func workCloudLaunchCancelTitle(_ entry: AccountCloudLaunchStore.Entry) -> String {
  entry.isLane ? "Stop making this computer?" : "Cancel this chat?"
}

func workCloudLaunchCancelButton(_ entry: AccountCloudLaunchStore.Entry) -> String {
  entry.isLane ? "Stop it" : "Cancel chat"
}

/// The cancel's warning says the work done on the computer goes too (`computerInUse`):
/// its confirm is the person's yes to delete that computer.
func workCloudLaunchCancelDeletesUsedWork(_ entry: AccountCloudLaunchStore.Entry) -> Bool {
  entry.record?.computerInUse == true
}

/// What a cancel deletes; with the server's `computerInUse`, the work done on it too.
func workCloudLaunchCancelMessage(_ entry: AccountCloudLaunchStore.Entry) -> String {
  let base = entry.isLane
    ? "\(Brand.cloudName) deletes the new computer. The lane stays."
    : "\(Brand.cloudName) deletes the new computer. Your messages are not sent."
  return workCloudLaunchCancelDeletesUsedWork(entry) ? "\(base) \(workCloudLaunchInUseCancelNote)" : base
}

/// The row and page title: the first line of the message, else the lane.
func workCloudLaunchTitle(_ entry: AccountCloudLaunchStore.Entry) -> String {
  let firstLine = entry.prompt
    .split(whereSeparator: \.isNewline)
    .first
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
  if !firstLine.isEmpty {
    return firstLine.count > workCloudLaunchTitleLimit
      ? String(firstLine.prefix(workCloudLaunchTitleLimit)) + "…"
      : firstLine
  }
  if let lane = nonEmptyTrimmed(entry.record?.laneName) ?? entry.laneName { return lane }
  return entry.isLane ? "New computer" : "New chat"
}

/// The provider the launch signs in to, in its own words.
@MainActor
func workCloudLaunchProviderLabel(_ entry: AccountCloudLaunchStore.Entry, catalog: CloudModelCatalog?) -> String {
  if let label = entry.record?.signIn?.label, !label.isEmpty { return label }
  let id = entry.provider ?? entry.record?.provider
  return catalog?.providers.first { $0.provider == id }?.label ?? (id.map { $0.capitalized } ?? "your provider")
}

/// The launch's setup steps; a start that failed failed at the computer.
func workCloudLaunchSteps(_ entry: AccountCloudLaunchStore.Entry) -> CloudSetupStepStates {
  // Following a lost answer (a Retry too): a fresh start, not the old record's steps.
  var states = cloudSetupStepStates(entry.answerLost == nil ? entry.record : nil)
  if entry.startError != nil { states.computer = .failed }
  return states
}

/// The step a launch is at, in the words of the row's status line.
func workCloudLaunchStatusLine(_ entry: AccountCloudLaunchStore.Entry, providerLabel: String) -> String {
  let record = entry.record
  if entry.cancelled {
    let ended = entry.isLane ? "Stopped" : "Cancelled"
    return entry.deleteOwed == nil ? ended : "\(ended) · \(Brand.cloudName) deletes its computer soon"
  }
  if entry.failed { return "Couldn't start" }
  if record?.state == "needs_approval" { return "Confirm the computer's sign-in" }
  if record?.state == "waiting_for_sign_in" { return "Sign in to \(providerLabel)" }
  let steps = workCloudLaunchSteps(entry)
  // A Mac waits for a free one, then starts: its own words while it is made.
  let startingWords: String = {
    guard record?.os == "mac" else { return "Starting the computer" }
    return record?.mac?.state == "queued" ? CloudMacPhase.queued.label : "Starting the Mac"
  }()
  if entry.isLane {
    if record?.reachedRunning == true { return "Lane ready" }
    return steps.computer == .done ? "Checking out the branch" : startingWords
  }
  if record?.sessionId != nil || steps.send == .done { return "Opening the chat" }
  if steps.computer != .done { return startingWords }
  if steps.repo != .done { return "Cloning the repo" }
  return "Starting the agent"
}

/// The launch's steps as the segmented rail a launching row draws.
func workCloudLaunchRail(_ entry: AccountCloudLaunchStore.Entry) -> [ChatLaunchRailSegment] {
  let steps = workCloudLaunchSteps(entry)
  let laneReady = entry.record?.reachedRunning == true
  let states: [(String, CloudSetupStepState)] = entry.isLane
    ? [("computer", steps.computer), ("repo", steps.repo), ("lane", laneReady ? .done : steps.send)]
    : [("computer", steps.computer), ("repo", steps.repo), ("signIn", steps.signIn), ("send", steps.send)]
  return states.map { id, state in
    let status = workCloudStageStatus(state)
    return ChatLaunchRailSegment(id: id, status: status, fill: chatLaunchRailFill(status: status, percent: nil))
  }
}

/// A cloud setup step's state as the launch card's stage status.
func workCloudStageStatus(_ state: CloudSetupStepState) -> ChatLaunchStageStatus {
  switch state {
  case .todo: return .pending
  case .running, .waiting: return .running
  case .done: return .done
  case .failed: return .failed
  }
}

/// ms since 1970 as the ISO time the transcript views read.
func workCloudLaunchIso(ms: Double?) -> String? {
  guard let ms, ms > 0 else { return nil }
  return ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: ms / 1000))
}

/// When the launch started: the server's time, else when this phone first knew it.
func workCloudLaunchStartedAt(_ entry: AccountCloudLaunchStore.Entry) -> String {
  workCloudLaunchIso(ms: entry.record?.createdAt) ?? ISO8601DateFormatter().string(from: entry.startedAt)
}

// MARK: - Work row

/// A chat starting on ADE Cloud as one Work row: the provider mark, the
/// message's first line, the lane and the step it is at, and the setup rail.
struct WorkCloudLaunchRow: View {
  let entry: AccountCloudLaunchStore.Entry
  /// The Duo's (and an iPad's) wide sessions column.
  var duoRow: Bool = false
  var selected: Bool = false
  let onOpen: () -> Void
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var launches = AccountCloudLaunchStore.shared
  /// Cancel asks first when someone used the computer (its work goes too).
  @State private var cancelConfirmationPresented = false
  private var syncService: SyncService { syncPublishes.service }

  private var waitsForPerson: Bool { entry.record?.waitsForPerson == true }
  private var laneName: String {
    nonEmptyTrimmed(entry.record?.laneName) ?? entry.laneName ?? "New lane"
  }
  private var statusLine: String {
    workCloudLaunchStatusLine(entry, providerLabel: workCloudLaunchProviderLabel(entry, catalog: launches.catalog))
  }

  var body: some View {
    Button(action: onOpen) {
      HStack(alignment: .top, spacing: 10) {
        WorkProviderBareLogo(
          provider: entry.shownProvider,
          fallbackSymbol: entry.isLane ? "cloud" : "bubble.left.and.bubble.right",
          tint: ADEColor.accent,
          size: 20
        )
        .fixedSize()
        .padding(.top, 1)
        VStack(alignment: .leading, spacing: 3) {
          Text(workCloudLaunchTitle(entry))
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(duoRow ? 2 : 1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
          HStack(spacing: 6) {
            HStack(spacing: 4) {
              Image(systemName: "cloud")
                .font(.caption2.weight(.semibold))
              Text(laneName)
                .font(.caption2)
                .lineLimit(1)
                .truncationMode(.tail)
            }
            .foregroundStyle(ADEColor.textMuted)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 4) {
              if entry.failed || entry.cancelled || waitsForPerson {
                // A cancel is the person's choice: the card header's "minus", never a warning.
                Image(systemName: entry.cancelled ? "minus" : entry.failed ? "exclamationmark.triangle.fill" : "hand.raised.fill")
                  .font(.caption2)
              } else {
                ProgressView().controlSize(.mini)
              }
              Text(statusLine)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
            }
            .foregroundStyle((entry.failed && !entry.cancelled) || waitsForPerson ? ADEColor.warning : ADEColor.textSecondary)
            .fixedSize()
          }
          if !entry.failed {
            WorkChatLaunchRowRail(segments: workCloudLaunchRail(entry))
          }
        }
      }
      .padding(.horizontal, duoRow ? 10 : 4)
      .padding(.vertical, duoRow ? 11 : 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        selected ? ADEColor.accent.opacity(duoRow ? 0.14 : 0.12) : .clear,
        in: RoundedRectangle(cornerRadius: duoRow ? 14 : 12, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .adeContextMenu {
      if entry.failed {
        if !entry.cancelled && !launches.isReplaced(entry.launchId, instances: syncService.cloudServerInstances) {
          Button {
            Task { await launches.retry(entry.launchId, using: syncService) }
          } label: {
            Label("Retry", systemImage: "arrow.clockwise")
          }
          .disabled(entry.body == nil && entry.record?.request == nil)
        }
        Button {
          launches.hide(entry.launchId)
        } label: {
          Label("Hide", systemImage: "eye.slash")
        }
      } else if entry.record?.reachedRunning == true || entry.record?.sessionId != nil {
        Button {
          launches.hide(entry.launchId)
        } label: {
          Label("Hide", systemImage: "eye.slash")
        }
      } else if entry.record != nil {
        Button(role: .destructive) {
          if workCloudLaunchCancelDeletesUsedWork(entry) {
            cancelConfirmationPresented = true
          } else {
            Task { _ = await launches.cancel(entry.launchId, using: syncService) }
          }
        } label: {
          Label("Cancel", systemImage: "xmark.circle")
        }
      }
    }
    .confirmationDialog(workCloudLaunchCancelTitle(entry), isPresented: $cancelConfirmationPresented, titleVisibility: .visible) {
      Button(workCloudLaunchCancelButton(entry), role: .destructive) {
        // The warning on screen named the used computer's work: this yes deletes it.
        let deleteComputer = workCloudLaunchCancelDeletesUsedWork(entry)
        Task { _ = await launches.cancel(entry.launchId, deleteComputer: deleteComputer, using: syncService) }
      }
      Button("Keep", role: .cancel) {}
    } message: {
      Text(workCloudLaunchCancelMessage(entry))
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(workCloudLaunchTitle(entry)), \(Brand.cloudName), \(laneName), \(statusLine)")
    .accessibilityHint("Opens the chat's setup")
    .adeInspectable("Work.CloudLaunch.Row", metadata: ["launchId": entry.launchId])
  }
}

// MARK: - Launch page

/// The page of a chat starting on ADE Cloud. It is the same page as a chat
/// starting in a new lane of your own (`WorkChatLaunchPendingScreen`): the
/// message as your bubble, the messages you add meanwhile, the setup card,
/// and a composer whose sends wait for the agent. When the chat runs, it
/// opens the real chat on its computer in this page's place.
struct WorkCloudLaunchPendingScreen: View {
  let launchId: String
  var navigationChrome: WorkSessionNavigationChrome = .pushedDetail
  /// The Duo's column: Back clears the column's selection.
  var onBack: (() -> Void)? = nil
  /// Opens the running chat on its computer (`wake`: the person tapped
  /// Wake), and says how the open ended when it could not.
  let onChatReady: @MainActor (_ chatId: String, _ wake: Bool) async -> CloudLaunchConnectOutcome

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var launches = AccountCloudLaunchStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dismiss) private var dismiss
  @State private var draft = ""
  @State private var sending = false
  @State private var composerFocused = false
  @State private var errorMessage: String?
  @State private var opening = false
  /// Why the last open did not open the chat; nil while it runs or after it opened.
  @State private var openProblem: CloudLaunchConnectOutcome?

  private var entry: AccountCloudLaunchStore.Entry? { launches.entries.first { $0.launchId == launchId } }
  /// The chat to open: a chat launch the computer runs.
  private var readyChatId: String? {
    guard let entry, !entry.isLane else { return nil }
    return entry.record?.sessionId
  }
  private var laterMessages: [CloudLaunchMessage] { launches.laterMessages[launchId] ?? [] }

  var body: some View {
    Group {
      if let entry {
        content(entry)
      } else {
        WorkChatOpeningSessionPlaceholder()
      }
    }
    .workSessionNavigationChrome(
      mode: navigationChrome,
      title: entry.map(workCloudLaunchTitle) ?? "New chat",
      subtitle: "\(Brand.cloudName)",
      onBack: onBack,
      trailingControls: { EmptyView() }
    )
    .task(id: readyChatId) { await openChat() }
    // The messages again when the launch moves on (the computer claims them).
    // Not before the start returns: the server has no launch to read yet.
    .task(id: "\(launchId)|\(entry?.record?.state ?? "")|\(entry?.record?.stages.count ?? 0)") {
      guard entry?.isLane == false, entry?.record != nil else { return }
      await launches.loadMessages(launchId, using: syncService)
    }
    // Hide, here or on the launch's row: the page goes with it.
    .onChange(of: launches.isHidden(launchId)) { _, hidden in
      guard hidden else { return }
      if let onBack { onBack() } else { dismiss() }
    }
  }

  private func content(_ entry: AccountCloudLaunchStore.Entry) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if !entry.prompt.isEmpty {
            WorkChatMessageBubble(
              message: WorkChatMessage(
                id: "cloud-launch-prompt-\(entry.launchId)",
                role: "user",
                markdown: entry.prompt,
                timestamp: workCloudLaunchStartedAt(entry),
                turnId: nil,
                itemId: nil,
                attachments: workCloudLaunchBubbleFiles(entry)
              ),
              maxUserBubbleWidth: 320,
              onOpenFullOutput: {}
            )
          }
          // The desktop thread's order (`buildChatLaunchThreadEvents`): the
          // first message, the setup card, then the messages queued after it.
          // A problem row carries its own buttons, so the card's Open chat steps aside.
          WorkCloudLaunchSetupCard(entry: entry, opening: opening, showsOpen: openProblem == nil) {
            Task { await openChat() }
          }
          .id("cloud-launch-card")
          if let openProblem {
            openProblemRow(openProblem, entry: entry)
          }
          ForEach(laterMessages) { message in
            WorkChatLaunchQueuedMessageView(message: ChatLaunchQueuedMessage(
              id: message.messageId,
              text: message.text,
              createdAt: workCloudLaunchIso(ms: message.createdAt) ?? workCloudLaunchStartedAt(entry),
              deliveryError: message.state == "failed" ? (message.error ?? "\(Brand.cloudName) couldn't send it.") : nil
            ), retries: false, deliveryState: message.state == AccountCloudLaunchStore.sendingState ? "sending" : "queued")
            .transition(.opacity.combined(with: .move(edge: .bottom)))
          }
          if launches.messageReadFailed.contains(launchId) {
            HStack(spacing: 8) {
              Text("Couldn't read the messages you queued.")
                .font(.caption)
                .foregroundStyle(ADEColor.warning)
                .fixedSize(horizontal: false, vertical: true)
              Spacer(minLength: 4)
              WorkChatLaunchCapsuleButton(title: "Try again", symbol: "arrow.clockwise") {
                Task { await launches.loadMessages(launchId, using: syncService) }
              }
            }
          }
          if let errorMessage {
            Text(errorMessage)
              .font(.caption)
              .foregroundStyle(ADEColor.warning)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          Color.clear.frame(height: 0).id("cloud-launch-end")
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .animation(ADEMotion.standard(reduceMotion: reduceMotion), value: laterMessages)
      }
      // Open at the newest content, as a chat does, and keep it in view while the card grows.
      .defaultScrollAnchor(.bottom, for: .initialOffset)
      .defaultScrollAnchor(.bottom, for: .sizeChanges)
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: laterMessages.count) { _, _ in
        withAnimation(ADEMotion.standard(reduceMotion: reduceMotion)) {
          proxy.scrollTo("cloud-launch-end", anchor: .bottom)
        }
      }
    }
    .adeScreenBackground()
    .environment(\.workChatProvider, entry.shownProvider)
    .environment(\.workChatModelId, entry.shownModelId)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if !entry.isLane {
        WorkChatLaunchQueueComposer(
          draft: $draft,
          focused: $composerFocused,
          hint: composerHint(entry),
          // Locked while the chat opens: the text already went to the chat as its draft.
          canType: entry.canQueueMessages && !opening,
          sending: sending,
          dictationTargetId: "cloud-launch-\(launchId)",
          onSend: { Task { await sendQueuedMessage() } }
        )
      }
    }
  }

  private func composerHint(_ entry: AccountCloudLaunchStore.Entry) -> String {
    if entry.cancelled { return "This chat was cancelled." }
    if entry.failed { return "Setup failed. Retry it to send your messages." }
    if entry.record?.sessionId != nil {
      switch launches.connectPhases[launchId] {
      case .reading?: return "Finding the chat's computer…"
      case .pairing?: return "Connecting this phone to the chat's computer…"
      case .connecting?: return "Waiting for the chat's computer to answer…"
      case .listing?: return "Connected. Waiting for the chat to list…"
      case nil: return opening ? "Opening the chat…" : "The chat is running."
      }
    }
    return "Messages send when the agent starts. You can close the app."
  }

  @MainActor
  private func sendQueuedMessage() async {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !sending, !opening else { return }
    sending = true
    errorMessage = nil
    draft = ""
    if let refusal = await launches.addMessage(launchId, text: text, using: syncService) {
      ADEHaptics.error()
      draft = workChatLaunchRestoredDraft(text, typedSince: draft)
      errorMessage = "Couldn't send — \(refusal)"
    } else {
      ADEHaptics.light()
    }
    sending = false
    // The chat may have started during the send (a `chat_ready` refusal
    // reads the launch again): open it now, with the restored text as its draft.
    if readyChatId != nil { await openChat() }
  }

  /// Opens the running chat. A message still in the composer goes with it:
  /// the chat's composer starts with it, as its own saved draft. `wake`: the
  /// person tapped Wake.
  @MainActor
  private func openChat(wake: Bool = false) async {
    // A send still out may hand its text back: the send opens the chat after it.
    guard let chatId = readyChatId, !opening, !sending else { return }
    opening = true
    openProblem = nil
    let unsent = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let chatDraftKey = WorkComposerDraftStore.chatKey(sessionId: chatId)
    if !unsent.isEmpty { WorkComposerDraftStore.save(draft, for: chatDraftKey) }
    let outcome = await onChatReady(chatId, wake)
    let opened = outcome == .ready
    if !unsent.isEmpty {
      if opened { draft = "" } else { WorkComposerDraftStore.clear(chatDraftKey) }
    }
    opening = false
    // A cancelled open says so too: the page never sits waiting with no way on.
    openProblem = opened ? nil : (Task.isCancelled ? .cancelled : outcome)
  }

  private func leavePage() {
    if let onBack { onBack() } else { dismiss() }
  }

  /// Why the chat did not open, and the way on.
  private func openProblemRow(_ problem: CloudLaunchConnectOutcome, entry: AccountCloudLaunchStore.Entry) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(openProblemMessage(problem))
        .font(.caption)
        .foregroundStyle(ADEColor.warning)
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 6) {
        Spacer(minLength: 0)
        switch problem {
        case .computerGone:
          WorkChatLaunchCapsuleButton(title: "Back to Work", symbol: "chevron.left", primary: true) { leavePage() }
        case .otherProject(let project):
          WorkChatLaunchCapsuleButton(title: "Open \(project.name)", symbol: "folder", primary: true) {
            guard let instanceId = nonEmptyTrimmed(entry.record?.instanceId) else { return }
            syncService.openProjectOfLaunchedChat(accountProjectId: project.accountProjectId, instanceId: instanceId)
            Task { await openChat() }
          }
        case .notAnswering:
          WorkChatLaunchCapsuleButton(title: "Wake", symbol: "power") { Task { await openChat(wake: true) } }
          WorkChatLaunchCapsuleButton(title: "Try again", symbol: "arrow.clockwise", primary: true) { Task { await openChat() } }
        case .notListed:
          WorkChatLaunchCapsuleButton(title: "Show in Work", symbol: "list.bullet") { leavePage() }
          WorkChatLaunchCapsuleButton(title: "Try again", symbol: "arrow.clockwise", primary: true) { Task { await openChat() } }
        case .ready, .accountUnread, .answersAsAnother, .pairingFailed, .cancelled:
          WorkChatLaunchCapsuleButton(title: "Try again", symbol: "arrow.clockwise", primary: true) { Task { await openChat() } }
        }
      }
    }
  }

  private func openProblemMessage(_ problem: CloudLaunchConnectOutcome) -> String {
    switch problem {
    case .ready: return ""
    case .accountUnread:
      return "Couldn't read your \(Brand.cloudName) computers. Check your connection, then try again."
    case .computerGone:
      return "This chat's computer was deleted on \(Brand.cloudName), so the chat can't open here. Its lane and saved chats stay in Work."
    case .answersAsAnother:
      return "This chat's computer answers as another computer, so this phone can't open the chat on it."
    case .pairingFailed(let reason):
      return "Couldn't connect this phone to the chat's computer. \(reason)"
    case .notAnswering:
      return "The chat's computer isn't answering yet. If it's resting, wake it."
    case .notListed:
      return "Connected to the chat's computer, but the chat hasn't listed yet."
    case .otherProject(let project):
      return "This chat is in \(project.name). Open that project to see it."
    case .cancelled:
      return "The chat didn't open. Try again to open it."
    }
  }
}

// MARK: - Setup card

/// The setup card of a launch on ADE Cloud, drawn with the parts of the launch
/// card a chat starting in a new lane of your own shows
/// (`WorkChatLaunchSetupCard`): the header with its time and lane, the
/// segmented rail, one row per step, and the actions under a hairline. The
/// sign-in step holds what the person does for it. Work's launch page and a
/// kept lane's "New computer" on Lanes both show it.
struct WorkCloudLaunchSetupCard: View {
  let entry: AccountCloudLaunchStore.Entry
  var opening = false
  /// False while the launch page shows why the chat did not open, with its own buttons.
  var showsOpen = true
  var onOpenChat: () -> Void = {}

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var launches = AccountCloudLaunchStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.openURL) private var openURL
  @State private var busy: String?
  @State private var cancelError: String?
  @State private var cancelConfirmationPresented = false

  private var record: CloudLaunchRecord? { entry.record }
  private var steps: CloudSetupStepStates { workCloudLaunchSteps(entry) }
  /// A chat launch is done once its chat exists; a lane launch once its computer has the lane.
  private var running: Bool { record?.sessionId != nil || record?.reachedRunning == true }
  private var providerLabel: String { workCloudLaunchProviderLabel(entry, catalog: launches.catalog) }
  private var laneName: String { nonEmptyTrimmed(record?.laneName) ?? entry.laneName ?? "" }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      WorkChatLaunchProgressRail(segments: workCloudLaunchRail(entry))
        .padding(.top, 12)
        .padding(.bottom, 4)
      VStack(alignment: .leading, spacing: 0) {
        stepLine("cloud", "Start computer", steps.computer, detail: record?.state == "needs_approval" ? "Waiting for you" : nil)
        // A Mac waits for a free one, then starts: the server's sentence while it does.
        if record?.state == "making", record?.os == "mac", let message = nonEmptyTrimmed(record?.mac?.message) {
          Text(message)
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 32)
            .padding(.bottom, 8)
        }
        if record?.state == "needs_approval", let link = record?.approvalUrl.flatMap(URL.init(string:)) {
          HStack(spacing: 8) {
            Text("Confirm the computer's sign-in to your account.")
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            WorkChatLaunchCapsuleButton(title: "Confirm", symbol: "checkmark", primary: true) { openURL(link) }
          }
          .padding(.leading, 32)
          .padding(.bottom, 8)
        }
        WorkChatLaunchHairline()
        if entry.isLane {
          stepLine("arrow.triangle.branch", "Check out the branch", steps.repo)
          WorkChatLaunchHairline()
          stepLine("checkmark", "Lane ready", running ? .done : steps.send)
        } else {
          stepLine("icloud.and.arrow.down", "Clone repository", steps.repo)
          WorkChatLaunchHairline()
          stepLine("person.badge.key", "Sign in to \(providerLabel)", steps.signIn,
                   detail: steps.signIn == .waiting ? "Waiting for you" : nil)
          if steps.signIn == .waiting, let signIn = record?.signIn {
            CloudSignInStepDetail(signIn: signIn, instanceId: record?.instanceId, launchId: entry.launchId) {
              await launches.refresh(entry.launchId, using: syncService)
            }
            .padding(.leading, 32)
            .padding(.bottom, 8)
          }
          WorkChatLaunchHairline()
          stepLine("sparkles", "Start agent", steps.send)
        }
      }
      if let note {
        Text(note)
          .font(.caption)
          .foregroundStyle(entry.failed && !entry.cancelled ? ADEColor.warning : ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
          .textSelection(.enabled)
          .padding(.top, 8)
      }
      if entry.deleteOwed != nil {
        // A cancel sent again tries the delete at once.
        Button {
          busy = "cancel"
          cancelError = nil
          Task {
            cancelError = await launches.cancel(entry.launchId, deleteComputer: workCloudLaunchCancelDeletesUsedWork(entry), using: syncService)
            busy = nil
          }
        } label: {
          Label("Delete it now", systemImage: "trash")
        }
        .buttonStyle(ADEKitButtonStyle())
        .disabled(busy != nil)
        .padding(.top, 8)
      }
      if let cancelError {
        Text("\(entry.isLane ? "The computer wasn't stopped." : "The chat wasn't cancelled.") \(cancelError)")
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 8)
      }
      footer
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .adeGlassCard(cornerRadius: 16, padding: 14)
    .overlay {
      if entry.failed && !entry.cancelled {
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(ADEColor.warning.opacity(0.28), lineWidth: 1)
          .allowsHitTesting(false)
      }
    }
    .animation(ADEMotion.quick(reduceMotion: reduceMotion), value: record)
    .confirmationDialog(
      workCloudLaunchCancelTitle(entry),
      isPresented: $cancelConfirmationPresented,
      titleVisibility: .visible
    ) {
      Button(workCloudLaunchCancelButton(entry), role: .destructive) {
        busy = "cancel"
        cancelError = nil
        let deleteComputer = workCloudLaunchCancelDeletesUsedWork(entry)
        Task {
          cancelError = await launches.cancel(entry.launchId, deleteComputer: deleteComputer, using: syncService)
          busy = nil
        }
      }
      Button("Keep", role: .cancel) {}
    } message: {
      Text(workCloudLaunchCancelMessage(entry))
    }
    .accessibilityElement(children: .contain)
  }

  /// The line under the steps: why it failed or stopped, else what happens
  /// next on a lane launch (a chat launch says it above its composer).
  private var note: String? {
    // The server's note after a wait in the sign-in step ("Nothing was charged for the wait.").
    let endNote = record?.endNote.map { " \($0)" } ?? ""
    if entry.cancelled {
      // Its computer's delete waits; the server tries again by itself.
      if let owed = entry.deleteOwed { return owed + endNote }
      // Someone used its computer, so the cancel kept it: the server's sentence says so.
      if record?.keptComputerId != nil, let kept = record?.error.flatMap({ nonEmptyTrimmed($0) }) { return kept + endNote }
      return (entry.isLane ? "Making this computer was stopped." : "This chat was cancelled. Its messages were not sent.") + endNote
    }
    if entry.failed { return (entry.startError ?? record?.error ?? "\(Brand.cloudName) didn't say why.") + (entry.startError == nil ? endNote : "") }
    guard entry.isLane else { return nil }
    return running
      ? "Back in your lanes, on the same branch."
      : "You can close the app."
  }

  // MARK: Header

  private var phaseStatus: ChatLaunchStageStatus {
    if entry.cancelled { return .skipped }
    if entry.failed { return .failed }
    if running { return .done }
    return .running
  }

  private var title: String {
    if entry.isLane {
      if entry.cancelled { return "Computer stopped" }
      if entry.failed { return "Couldn't make the computer" }
      if running { return "Lane ready" }
      return "Making a new computer"
    }
    if entry.cancelled { return "Chat cancelled" }
    if entry.failed { return "Couldn't start the chat" }
    if record?.sessionId != nil { return "Opening the chat" }
    if record?.state == "needs_approval" { return "Confirm the computer" }
    if record?.state == "waiting_for_sign_in" { return "Sign in to \(providerLabel) to start the chat" }
    return "Setting up \(Brand.cloudName)"
  }

  private var headerSymbol: String {
    if entry.cancelled { return "minus" }
    if entry.failed { return "exclamationmark.triangle.fill" }
    return running ? "checkmark" : "cloud"
  }

  private var header: some View {
    HStack(alignment: .top, spacing: 10) {
      WorkChatLaunchStageTile(symbol: headerSymbol, status: phaseStatus, size: 26)
      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          // The title wraps rather than cut; the time beside it never shrinks.
          Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(entry.failed && !entry.cancelled ? ADEColor.warning : ADEColor.textPrimary)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
            .contentTransition(.opacity)
          Spacer(minLength: 8)
          // Only while it runs: ADE Cloud keeps no end time to measure a finished one to.
          if !entry.failed && !running {
            WorkChatLaunchDurationText(startedAt: workCloudLaunchStartedAt(entry), endedAt: nil, isLive: true)
              .accessibilityLabel("Elapsed")
              .layoutPriority(2)
          }
        }
        // All chips on one line when they fit whole; else the lane gets its
        // own line and the computer's chips go under it.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 6) {
            laneChip
            computerChips
          }
          VStack(alignment: .leading, spacing: 6) {
            laneChip
            HStack(spacing: 6) { computerChips }
          }
        }
        if let autoSize = record?.autoSize {
          Text(autoSize.sentence)
            .font(.caption)
            .foregroundStyle(ADEColor.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  @ViewBuilder
  private var laneChip: some View {
    if !laneName.isEmpty {
      WorkChatLaunchChip {
        WorkLaneLogoMark(color: WorkChatLaunchTone.running, size: 9)
        Text(laneName)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      .accessibilityLabel("Lane \(laneName)")
    }
  }

  @ViewBuilder
  private var computerChips: some View {
    // The pill's grammar: the kind's logo, the size, its cloud gauge.
    if let size = sizeChip {
      WorkChatLaunchChip {
        CloudKindLogo(mac: size.mac, size: 9)
          .foregroundStyle(ADEColor.textSecondary)
        Text(size.label)
          .lineLimit(1)
        if !size.mac {
          CloudSizeIcon(tierId: size.id, height: 7)
        }
      }
      .fixedSize()
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(size.mac ? "Mac" : "Linux, \(size.label)")
    }
    WorkChatLaunchChip {
      CloudLogo(size: 7)
      Text(Brand.cloudName)
        .lineLimit(1)
    }
    .fixedSize()
  }

  /// The computer the server made or is making: a Mac, else the size it
  /// recorded (after its own auto-size rule), not the one the phone asked for.
  private var sizeChip: (label: String, id: String?, mac: Bool)? {
    if record?.os == "mac" { return ("Mac", nil, true) }
    guard let id = record?.sizeId else { return nil }
    let tier = cloudPhoneTiers(AccountCloudStore.shared.account?.catalog).first { $0.id == id }
    guard let label = tier?.label ?? cloudPhoneTierLabel(id: id) else { return nil }
    return (label, id, false)
  }

  // MARK: Steps

  private func stepLine(_ symbol: String, _ label: String, _ state: CloudSetupStepState, detail: String? = nil) -> some View {
    WorkChatLaunchStageLine(symbol: symbol, status: workCloudStageStatus(state), label: label, detail: detail)
      .accessibilityElement(children: .combine)
  }

  // MARK: Actions

  @ViewBuilder
  private var footer: some View {
    let canCancel = !entry.failed && !running && record != nil
    // A failed launch a later one replaced is not retried (a second computer).
    let canRetry = entry.failed && !entry.cancelled && !launches.isReplaced(entry.launchId, instances: syncService.cloudServerInstances)
    let canOpen = showsOpen && running && !entry.isLane && record?.sessionId != nil
    let canHide = entry.failed || (running && entry.isLane)
    if canCancel || canRetry || canOpen || canHide {
      VStack(alignment: .leading, spacing: 0) {
        WorkChatLaunchHairline()
          .padding(.top, 8)
        HStack(spacing: 6) {
          Spacer(minLength: 0)
          if canOpen {
            WorkChatLaunchCapsuleButton(
              title: opening ? "Opening…" : "Open chat",
              symbol: "bubble.left.and.bubble.right",
              primary: true,
              busy: opening,
              action: onOpenChat
            )
          }
          if canRetry {
            WorkChatLaunchCapsuleButton(title: "Retry", symbol: "arrow.clockwise", primary: true, busy: busy == "retry") {
              busy = "retry"
              Task {
                await launches.retry(entry.launchId, using: syncService)
                busy = nil
              }
            }
            .disabled(entry.body == nil && record?.request == nil)
          }
          if canHide {
            WorkChatLaunchCapsuleButton(title: "Hide", symbol: "eye.slash") { launches.hide(entry.launchId) }
          }
          if canCancel {
            WorkChatLaunchCapsuleButton(
              title: entry.isLane ? "Stop" : "Cancel",
              symbol: "xmark",
              busy: busy == "cancel"
            ) {
              cancelConfirmationPresented = true
            }
          }
        }
        .disabled(busy != nil)
        .padding(.top, 6)
      }
    }
  }
}

/// The refs a DAEX Cloud launch's first message shows its files with, from
/// the phone's own attachments at Send: an image under a phone-only path
/// whose thumbnail the pending-upload store holds (no machine has it yet),
/// any other file by its name.
@MainActor
func workCloudLaunchShownFiles(_ attachments: [WorkChatInputAttachment]) -> [AgentChatFileRef] {
  attachments.map { attachment in
    if attachment.kind == .image, attachment.image != nil {
      return WorkPendingUploadPreviewStore.shared.register([attachment])[0]
    }
    return AgentChatFileRef(path: attachment.filename, type: "file")
  }
}

/// The first message's files on its launch page: this phone's own, else the
/// names the server kept with the start (a launch made on another device).
@MainActor
func workCloudLaunchBubbleFiles(_ entry: AccountCloudLaunchStore.Entry) -> [AgentChatFileRef]? {
  let files = entry.shownFiles.isEmpty ? (entry.record?.requestFiles ?? []) : entry.shownFiles
  guard !files.isEmpty else { return nil }
  // Until the server answers the start, its images are still sending; once
  // it holds the launch, they went with it. The phone's own thumbnail moves
  // to a "sent" path (the pending-upload store's `promote`), so the bubble
  // stops drawing the image as uploading.
  guard entry.record != nil else { return files }
  return files.map { ref in
    guard workAttachmentIsPendingUpload(ref) else { return ref }
    let sent = AgentChatFileRef(path: workCloudLaunchSentFilePrefix + ref.path.dropFirst(workPendingUploadPathPrefix.count), type: ref.type)
    WorkPendingUploadPreviewStore.shared.promote([ref], to: [sent])
    return sent
  }
}

/// A launch image the server already holds, drawn from this phone's own thumbnail.
private let workCloudLaunchSentFilePrefix = "ade-cloud-launch-file://"

/// What a send on DAEX Cloud starts, before it starts: Linux and its size, or
/// a Mac. Every number is the server's catalog's. The machine pill's right
/// part (`CloudComputerSegment`) opens the menu (the desktop's
/// `CloudSizeButton`); the line under the pills says only what the pill
/// doesn't: the shape and the price.
struct CloudComputerChoice {
  /// Nil: the account is offered no Mac, so the menu lists only Linux sizes.
  let offer: CloudMacOffer?
  /// The catalog's Linux sizes, smallest first; empty before it is read.
  let tiers: [CloudPhoneTier]
  @Binding var mac: Bool
  /// The Linux size the start asks for (`cloudDefaultStartSizeId` until picked).
  @Binding var sizeId: String
  /// The person chose the size: the start sends `picked`, so the server
  /// never moves it to a bigger one on its own.
  @Binding var sizePicked: Bool
  let words: CloudBalanceWords
  /// Every credit the account can spend now; nil before the account is read.
  let leftMilli: Int?
  /// Why the picked model can't run on the Mac, while the Mac is picked.
  let refusal: String?
  /// Both prices under Pricing v3, as the DAEX Cloud page and the Mac's page read them.
  let ad: CloudAdPriceWords?
  /// The account isn't read yet: the pill holds its place, not pressable.
  var loading = false

  var onMac: CloudMacOffer? { mac ? offer : nil }
  var current: CloudPhoneTier? { tiers.first { $0.id == sizeId } ?? tiers.first { $0.id == cloudDefaultStartSizeId } }
  /// Anything to pick: a size or the Mac.
  var hasChoices: Bool { !tiers.isEmpty || offer != nil }
  /// The pill's word: "Mac", else the size ("Small").
  var label: String { onMac != nil ? "Mac" : current?.label ?? "Small" }
}

/// The right part of the DAEX Cloud machine pill while a new lane is picked:
/// the kind's logo (Tux or Apple), the size word or "Mac", one chevron. A tap
/// opens `CloudComputerMenuSheet`. It draws no capsule of its own: the pill it
/// sits in does (`WorkNewChatMachineDropdown`, the Hub's destination).
struct CloudComputerSegment: View {
  let choice: CloudComputerChoice
  /// The pill's text size and visible height, which follow the text size.
  var textSize: CGFloat = 13
  var pillHeight: CGFloat = 34
  @State private var menuOpen = false

  var body: some View {
    let mac = choice.onMac != nil
    Button {
      menuOpen = true
    } label: {
      HStack(spacing: 4) {
        CloudKindLogo(mac: mac, size: (textSize * (mac ? 0.95 : 1.05)).rounded())
          .foregroundStyle(ADEColor.textPrimary)
          .offset(y: mac ? -0.5 : 0)
          .contentTransition(.opacity)
        Text(choice.label)
          .font(.system(size: textSize, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .fixedSize()
          .contentTransition(.interpolate)
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: (textSize * 0.7).rounded(), weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.leading, 7)
      .padding(.trailing, (textSize * 0.77).rounded())
      // Hit height at least 44 pt; the capsule drawn around it stays `pillHeight`.
      .frame(minHeight: max(44, pillHeight))
      .contentShape(Rectangle())
    }
    .buttonStyle(CloudPillZonePressStyle(edge: .trailing, pillHeight: pillHeight))
    .redacted(reason: choice.loading && !choice.hasChoices ? .placeholder : [])
    .disabled(!choice.hasChoices)
    .accessibilityLabel("Computer")
    .accessibilityValue(choice.loading && !choice.hasChoices ? "Loading" : mac ? "Mac" : "Linux, \(choice.label)")
    .accessibilityHint("Choose Linux or Mac and the size.")
    .adeInspectable("Cloud.ComputerSegment")
    .sheet(isPresented: $menuOpen) {
      CloudComputerMenuSheet(choice: choice)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
  }
}

/// The hairline between the two parts of a joined pill.
struct CloudPillDivider: View {
  var pillHeight: CGFloat = 34

  var body: some View {
    Rectangle()
      .fill(ADEColor.textPrimary.opacity(0.14))
      .frame(width: 1, height: (pillHeight * 0.5).rounded())
      .accessibilityHidden(true)
  }
}

/// One part of a joined pill when pressed: its half of the capsule lights,
/// the other half stays still (`both`: a pill of one part).
struct CloudPillZonePressStyle: ButtonStyle {
  enum Edge { case leading, trailing, both }
  let edge: Edge
  var pillHeight: CGFloat = 34

  func makeBody(configuration: Configuration) -> some View {
    let r = pillHeight / 2
    let shape = UnevenRoundedRectangle(
      topLeadingRadius: edge != .trailing ? r : 0,
      bottomLeadingRadius: edge != .trailing ? r : 0,
      bottomTrailingRadius: edge != .leading ? r : 0,
      topTrailingRadius: edge != .leading ? r : 0,
      style: .continuous
    )
    configuration.label
      .background {
        shape
          .fill(ADEColor.textPrimary.opacity(configuration.isPressed ? 0.09 : 0))
          .frame(height: pillHeight)
      }
      .animation(.easeOut(duration: configuration.isPressed ? 0.05 : 0.2), value: configuration.isPressed)
  }
}

/// The one line under the pills: the computer's shape and price (the pill
/// already says Linux or Mac and the size), or why the model can't run on the Mac.
struct CloudComputerLine: View {
  let choice: CloudComputerChoice

  /// 12 pt at the default size, and no larger than the pills above it (21 pt).
  @ScaledMetric(relativeTo: .caption) private var scaledText: CGFloat = 12
  private var font: Font { .system(size: min(scaledText, 21)).monospacedDigit() }

  var body: some View {
    Group {
      if choice.onMac != nil, let refusal = choice.refusal {
        line(refusal)
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
      } else if let words {
        // One line: the shape and the price when they fit, else the price
        // alone (the sheet still shows the shape); two lines at most.
        ViewThatFits(in: .horizontal) {
          line(words.full).lineLimit(1)
          line(words.price).lineLimit(2)
        }
        .foregroundStyle(ADEColor.textSecondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .adeInspectable("Cloud.StartLine")
  }

  private func line(_ text: String) -> some View {
    Text(text)
      .font(font)
      .contentTransition(.numericText())
  }

  private var words: (full: String, price: String)? {
    if let offer = choice.onMac {
      return (CloudStartWords.mac(offer, words: choice.words, ad: choice.ad), CloudStartWords.macPrice(offer, words: choice.words, ad: choice.ad))
    }
    return choice.current.map {
      (CloudStartWords.linux($0, words: choice.words, ad: choice.ad), CloudStartWords.linuxPrice($0, words: choice.words, ad: choice.ad))
    }
  }
}

/// A press that answers at once: a small scale, springing back.
struct CloudPressStyle: ButtonStyle {
  var scale: CGFloat = 0.98
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !reduceMotion ? scale : 1)
      .opacity(configuration.isPressed && reduceMotion ? 0.7 : 1)
      .animation(.snappy(duration: 0.16), value: configuration.isPressed)
  }
}

/// The computer menu of a new DAEX Cloud lane on the phone: the desktop's
/// size menu (`CloudSizeButton`). On top, what the start gets (its kind, size,
/// shape, price and the time the credits last), on the dusk sky; under it
/// Linux | Mac while a Mac is offered; then a row per Linux size (shape, time
/// left, price; what a Full computer runs) or the Mac. A pick updates the top
/// and the pill at once; the sheet stays open until Done.
struct CloudComputerMenuSheet: View {
  let choice: CloudComputerChoice

  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @ObservedObject private var cloudStore = AccountCloudStore.shared
  @State private var macStopOpen = false
  @Namespace private var selection
  @ScaledMetric(relativeTo: .subheadline) private var rowIcon: CGFloat = 12
  @ScaledMetric(relativeTo: .headline) private var titleLogo: CGFloat = 14

  private var onMac: CloudMacOffer? { choice.onMac }
  private var current: CloudPhoneTier? { choice.current }

  private var pickAnimation: Animation {
    reduceMotion ? .easeInOut(duration: 0.18) : .spring(.snappy(duration: 0.34, extraBounce: 0.06))
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          summary
          if choice.offer != nil { kindSwitch }
          ZStack(alignment: .top) {
            if let offer = onMac {
              macCard(offer)
                .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            } else {
              sizeList
                .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))
            }
          }
          if let footnote {
            Text(footnote)
              .font(.caption)
              .foregroundStyle(ADEColor.textMuted)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, 4)
              .transition(.opacity)
          }
        }
        .padding(16)
        // A readable measure on the wide inner display; the sheet's own width on a phone.
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .scrollBounceBehavior(.basedOnSize)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle(choice.offer == nil ? "Computer size" : "New computer")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
        }
      }
    }
    .sensoryFeedback(.selection, trigger: choice.mac)
    .sensoryFeedback(.selection, trigger: choice.sizeId)
    .adeInspectable("Cloud.ComputerMenu")
  }

  // MARK: Summary

  /// What the start gets, on the sky: the size's cloud (or the Apple logo),
  /// "Linux · Medium", its shape, its price, and how long the credits last.
  private var summary: some View {
    let title = onMac != nil ? (onMac?.label ?? "Mac") : choice.offer == nil ? (current?.label ?? "Small") : "Linux · \(current?.label ?? "Small")"
    let shape = onMac.map(CloudMacWords.shapeText) ?? current.map { "\($0.cpu) CPU · \(cloudGbText($0.memoryGb)) GB" }
    let priceText = onMac.map { Self.capitalized(CloudMacWords.rateText($0, words: choice.words, ad: choice.ad)) } ?? current.map(price)
    let left = timeLeft
    // At accessibility sizes the tile goes and the time left takes its own
    // line, so the title never truncates.
    let large = dynamicTypeSize.isAccessibilitySize
    let leftText: AnyView? = left.map { left in
      // "20 h left"; a size that uses no credits says "Unlimited" alone.
      let value = Text(left).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(CloudBrandColor.lamp)
      return AnyView(
        Group {
          if left == "Unlimited" {
            value
          } else {
            Text("\(value) \(Text("left").font(.caption).foregroundStyle(CloudBrandColor.skyText2))")
          }
        }
        .lineLimit(1)
        .fixedSize()
        .contentTransition(.numericText())
      )
    }
    return HStack(alignment: .center, spacing: 14) {
      if !large {
        ZStack {
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(CloudBrandColor.glass)
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(CloudBrandColor.glassEdge, lineWidth: 1))
          if onMac != nil {
            CloudKindLogo(mac: true, size: 26)
              .foregroundStyle(CloudBrandColor.skyText)
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          } else {
            CloudSizeIcon(tierId: current?.id, height: 26, vivid: true)
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          }
        }
        .frame(width: 58, height: 58)
      }
      VStack(alignment: .leading, spacing: 3) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          if onMac == nil, choice.offer != nil {
            CloudKindLogo(mac: false, size: titleLogo)
              .foregroundStyle(CloudBrandColor.skyText)
              .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
          }
          Text(title)
            .font(.headline)
            .foregroundStyle(CloudBrandColor.skyText)
            .lineLimit(large ? 2 : 1)
            .minimumScaleFactor(0.8)
            .contentTransition(.interpolate)
          if !large {
            Spacer(minLength: 8)
            leftText
          }
        }
        if large { leftText }
        if let shape {
          Text(shape)
            .font(.footnote.monospacedDigit())
            .foregroundStyle(CloudBrandColor.skyText2)
            .contentTransition(.numericText())
        }
        if let priceText {
          Text(priceText)
            .font(.footnote.weight(.medium).monospacedDigit())
            .foregroundStyle(CloudBrandColor.skyText)
            .fixedSize(horizontal: false, vertical: true)
            .contentTransition(.numericText())
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(14)
    .background {
      CloudSky(moon: false, bank: false)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(CloudBrandColor.glassEdge, lineWidth: 1))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([title, shape, priceText, left.map { $0 == "Unlimited" ? $0 : "\($0) left" }].compactMap { $0 }.joined(separator: ", "))
    .adeInspectable("Cloud.ComputerMenu.Summary")
  }

  /// How long the credits left last on the pick, at the price paid now.
  private var timeLeft: String? {
    guard let leftMilli = choice.leftMilli else { return nil }
    if let offer = onMac { return CloudMacWords.timeAt(offer, leftMilli: leftMilli, ad: choice.ad) }
    return current.map { $0.atPriceNow(cloudPricing()).hoursLeftLabel(leftMilli) }
  }

  private func price(_ tier: CloudPhoneTier) -> String {
    choice.ad?.rate(tier.ratePair) ?? choice.words.uses(tier)
  }

  // MARK: Linux | Mac

  private var kindSwitch: some View {
    HStack(spacing: 0) {
      kindSegment(mac: false)
      kindSegment(mac: true)
    }
    .padding(3)
    .background(ADEKit.track, in: Capsule(style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Linux or Mac")
  }

  private func kindSegment(mac: Bool) -> some View {
    let on = choice.mac == mac
    return Button {
      guard !on else { return }
      withAnimation(pickAnimation) { choice.mac = mac }
    } label: {
      HStack(spacing: 6) {
        CloudKindLogo(mac: mac, size: 14)
        Text(mac ? "Mac" : "Linux")
          .font(.subheadline.weight(.semibold))
      }
      .foregroundStyle(on ? ADEColor.textPrimary : ADEColor.textSecondary)
      .frame(maxWidth: .infinity, minHeight: 36)
      .background {
        if on {
          Capsule(style: .continuous)
            .fill(ADEColor.cardBackground)
            .overlay(Capsule(style: .continuous).strokeBorder(CloudBrandColor.mark.opacity(0.35), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.12), radius: 3, y: 1)
            .matchedGeometryEffect(id: "kind", in: selection)
        }
      }
      .contentShape(Capsule(style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
    .adeInspectable(mac ? "Cloud.ComputerMenu.Mac" : "Cloud.ComputerMenu.Linux")
  }

  // MARK: Linux sizes

  @ViewBuilder
  private var sizeList: some View {
    VStack(spacing: 8) {
      if choice.tiers.isEmpty {
        ForEach(0..<3, id: \.self) { _ in
          placeholderRow
        }
      } else {
        ForEach(choice.tiers) { tier in sizeRow(tier) }
      }
    }
  }

  private var placeholderRow: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Medium  4 CPU · 8 GB")
        .font(.subheadline.weight(.semibold))
      Text("8 credits an hour")
        .font(.footnote)
    }
    .foregroundStyle(ADEColor.textSecondary)
    .redacted(reason: .placeholder)
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ADEColor.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityLabel("Loading sizes")
  }

  /// A size this account can't start now while a Small still runs (no
  /// credits for it): the server's sentence. When every size is refused the
  /// composer says why, and the rows stay as they are.
  private func blocked(_ tier: CloudPhoneTier) -> String? {
    guard cloudStore.startRefusal(.small) == nil else { return nil }
    return cloudStore.startRefusal(cloudStartSize(tierId: tier.id))
  }

  private func sizeRow(_ tier: CloudPhoneTier) -> some View {
    let chosen = onMac == nil && tier.id == current?.id
    let refusal = blocked(tier)
    let now = tier.atPriceNow(cloudPricing())
    let lasts = choice.leftMilli.map { now.hoursLeftLabel($0) }
    let shape = "\(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB"
    let stacks = dynamicTypeSize.isAccessibilitySize
    let indent = rowIcon * 1.5 + 10
    return Button {
      withAnimation(pickAnimation) {
        choice.sizeId = tier.id
        choice.sizePicked = true
        choice.mac = false
      }
    } label: {
      // The desktop row: name, shape, time left and the check on one line;
      // the price under it; a Full computer's tag and what it runs last.
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .center, spacing: 10) {
          CloudSizeIcon(tierId: tier.id, height: rowIcon)
          Text(tier.label)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .layoutPriority(1)
          if !stacks {
            Text(shape)
              .font(.footnote.monospacedDigit())
              .foregroundStyle(ADEColor.textMuted)
              .lineLimit(1)
          }
          Spacer(minLength: 6)
          if refusal != nil {
            Text("Needs credits")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(ADEColor.warning)
              .fixedSize()
          } else if let lasts {
            Text(lasts)
              .font(.footnote.weight(.semibold).monospacedDigit())
              .foregroundStyle(chosen ? CloudBrandColor.mark : ADEColor.textPrimary)
              .lineLimit(1)
              .fixedSize()
          }
          Image(systemName: "checkmark.circle.fill")
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(CloudBrandColor.mark)
            .scaleEffect(chosen ? 1 : 0.3)
            .opacity(chosen ? 1 : 0)
            .accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 4) {
          if stacks {
            Text(shape)
              .font(.footnote.monospacedDigit())
              .foregroundStyle(ADEColor.textMuted)
          }
          Text(price(tier))
            .font(.footnote.monospacedDigit())
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          if tier.full {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("Full computer")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(CloudBrandColor.mark)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(CloudBrandColor.violet.opacity(0.14), in: Capsule())
                .fixedSize()
              Text(tier.runs)
                .font(.footnote)
                .foregroundStyle(ADEColor.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.leading, indent)
      }
      .opacity(refusal == nil ? 1 : 0.55)
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { rowPlane(chosen: chosen) }
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
    .buttonStyle(CloudPressStyle())
    .disabled(refusal != nil)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(tier.label), \(shape)")
    .accessibilityValue([lasts.map { "\($0) left" }, price(tier)].compactMap { $0 }.joined(separator: ", "))
    .accessibilityAddTraits(chosen ? .isSelected : [])
    .accessibilityHint(refusal ?? "")
    .adeInspectable("Cloud.ComputerMenu.Size", metadata: ["size": tier.id])
  }

  /// The row's plane; the chosen one's violet highlight slides from row to row.
  private func rowPlane(chosen: Bool) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    return ZStack {
      shape.fill(ADEColor.cardBackground)
      shape.strokeBorder(ADEKit.edge, lineWidth: 0.75)
      if chosen {
        shape
          .fill(CloudBrandColor.violet.opacity(0.12))
          .overlay(shape.strokeBorder(CloudBrandColor.mark.opacity(0.6), lineWidth: 1.25))
          .matchedGeometryEffect(id: "size", in: selection, isSource: true)
          .transition(.opacity)
      }
    }
  }

  /// Only while the size is the unpicked default: the server's rule
  /// (`startSizeOf`) may start a Medium for a project whose setup needed it.
  private var footnote: String? {
    guard onMac == nil, !choice.sizePicked, choice.sizeId == cloudDefaultStartSizeId, !choice.tiers.isEmpty else { return nil }
    let small = choice.tiers.first { $0.id == cloudDefaultStartSizeId }?.label ?? "Small"
    let medium = choice.tiers.first { $0.id == "medium" }?.label ?? "Medium"
    return "Default: \(small). \(Brand.cloudName) starts a \(medium) when this project needed it before."
  }

  // MARK: Mac

  private func macCard(_ offer: CloudMacOffer) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    // As a size row: no credits for it while a Small still runs.
    let needsCredits = cloudStore.startRefusal(.small) == nil && cloudStore.startRefusal(.usesCredits) != nil
    return VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .center, spacing: 10) {
        CloudKindLogo(mac: true, size: rowIcon + 3)
          .foregroundStyle(ADEColor.textPrimary)
        Text(offer.label ?? "Mac")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .layoutPriority(1)
        Spacer(minLength: 4)
        if needsCredits {
          Text("Needs credits")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(ADEColor.warning)
            .fixedSize()
        }
        Image(systemName: "checkmark.circle.fill")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(CloudBrandColor.mark)
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 6) {
        Text("macOS with Xcode and the Simulator.")
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        // Why the picked model can't run on a Mac (the server's sentence).
        if let refused = choice.refusal {
          Text(refused)
            .font(.footnote)
            .foregroundStyle(ADEColor.warning)
            .fixedSize(horizontal: false, vertical: true)
        }
        if let keeps = offer.keeps {
          Button {
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { macStopOpen.toggle() }
          } label: {
            HStack(spacing: 5) {
              Text("What stays when it stops")
                .font(.footnote.weight(.medium))
              Image(systemName: "chevron.down")
                .font(.caption2.weight(.bold))
                .rotationEffect(.degrees(macStopOpen ? 180 : 0))
            }
            .foregroundStyle(ADEColor.textSecondary)
            .padding(.vertical, 2)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityValue(macStopOpen ? "Open" : "Closed")
          if macStopOpen {
            Text(keeps)
              .font(.footnote)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
              .transition(.opacity)
          }
        }
      }
      .padding(.leading, rowIcon * 1.5 + 10)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background {
      ZStack {
        shape.fill(ADEColor.cardBackground)
        shape.fill(CloudBrandColor.violet.opacity(0.12))
        shape.strokeBorder(CloudBrandColor.mark.opacity(0.6), lineWidth: 1.25)
      }
    }
    .accessibilityElement(children: .contain)
    .adeInspectable("Cloud.ComputerMenu.MacCard")
  }

  /// `capitalizeCloudPhrase`: the first letter up, the rest as written.
  private static func capitalized(_ text: String) -> String {
    text.prefix(1).uppercased() + text.dropFirst()
  }
}

/// The start line's words (`CloudComputerLine`): the shape and the price as
/// every price on the phone reads it, the Mac's by the minute and a size's by
/// the hour (the catalog's units). The pill says Linux or Mac and the size.
enum CloudStartWords {
  /// "6 CPU · 8 GB · 20 GB drive · 4 credits a minute with ads · 5 with no ads".
  static func mac(_ offer: CloudMacOffer, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    "\(CloudMacWords.shapeText(offer)) · \(macPrice(offer, words: words, ad: ad))"
  }

  /// The Mac's price alone, for a line too narrow for the shape.
  static func macPrice(_ offer: CloudMacOffer, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    CloudMacWords.rateText(offer, words: words, ad: ad)
  }

  /// "2 CPU · 4 GB · Free with ads · 1 credit an hour with no ads".
  static func linux(_ tier: CloudPhoneTier, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    "\(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB · \(linuxPrice(tier, words: words, ad: ad))"
  }

  /// A size's price alone, for a line too narrow for the shape.
  static func linuxPrice(_ tier: CloudPhoneTier, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    ad?.rate(tier.ratePair) ?? (tier.usesHours ? words.hourly(milli: tier.multiplierMilli) : "Free")
  }
}
