import SwiftUI

// The live setup card of a chat launch. Primitives: `WorkChatLaunchViews.swift`.

// MARK: - Setup card

struct WorkChatLaunchSetupCard: View {
  let launch: ChatLaunchSnapshot
  /// Nil hides the action row (read-only surfaces).
  var actions: WorkChatLaunchCardActions? = nil
  var busyAction: WorkChatLaunchCardAction? = nil
  /// The ADE Cloud computer this launch waits on while it wakes; nil otherwise.
  var wakingName: String? = nil

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var environmentExpanded = false
  @State private var detailsExpanded = false
  @State private var deleteConfirmationPresented = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      if let wakingName, launch.phase == .running || launch.phase == .awaitingClient {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Waking \(wakingName)…")
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(2)
        }
        .padding(.top, 10)
        .accessibilityElement(children: .combine)
      }
      WorkChatLaunchProgressRail(segments: chatLaunchRailSegments(launch.stages))
        .padding(.top, 12)
        .padding(.bottom, 4)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(launch.stages.enumerated()), id: \.element.id) { index, stage in
          if index > 0 { WorkChatLaunchHairline() }
          stageBlock(stage)
        }
      }
      if let failure = failureText {
        Text(failure)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
          .textSelection(.enabled)
          .padding(.top, 8)
      }
      footer
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    // Past the prompt box's size the steps' names were cut to "Start ag…".
    .dynamicTypeSize(...workComposerMaxDynamicType)
    .adeGlassCard(cornerRadius: 16, padding: 14)
    .overlay {
      if launch.phase == .failed {
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(ADEColor.warning.opacity(0.28), lineWidth: 1)
          .allowsHitTesting(false)
      }
    }
    .animation(ADEMotion.quick(reduceMotion: reduceMotion), value: launch.stages)
    .animation(ADEMotion.quick(reduceMotion: reduceMotion), value: launch.phase)
    .confirmationDialog(
      "Delete this lane and chat?",
      isPresented: $deleteConfirmationPresented,
      titleVisibility: .visible
    ) {
      Button("Delete lane and chat", role: .destructive) {
        actions?.onDelete()
      }
      Button("Keep", role: .cancel) {}
    } message: {
      Text(workChatLaunchDeleteMessage(launch))
    }
    .accessibilityElement(children: .contain)
  }

  // MARK: Header

  private var header: some View {
    HStack(alignment: .top, spacing: 10) {
      WorkChatLaunchStageTile(symbol: headerSymbol, status: WorkChatLaunchTone.phaseStatus(launch), size: 26)
      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(chatLaunchCardTitle(launch))
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(
              launch.phase == .failed || chatLaunchCompletedWithWarnings(launch) ? ADEColor.warning : ADEColor.textPrimary
            )
            // The title wraps rather than cut ("Lane set up in 7m…"); the time beside it never shrinks.
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
            .contentTransition(.opacity)
          Spacer(minLength: 8)
          WorkChatLaunchDurationText(
            startedAt: launch.startedAt,
            endedAt: launch.endedAt,
            isLive: launch.endedAt == nil && (launch.phase == .running || launch.phase == .awaitingClient)
          )
          .accessibilityLabel("Elapsed")
          .layoutPriority(2)
        }
        // Both chips on one line when they fit whole; else the lane gets its own line.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 6) {
            laneChip
            baseChip
          }
          VStack(alignment: .leading, spacing: 6) {
            laneChip
            baseChip
          }
        }
      }
    }
  }

  private var headerSymbol: String {
    switch launch.phase {
    case .failed: return "exclamationmark.triangle.fill"
    case .cancelled: return "minus"
    case .completed: return chatLaunchCompletedWithWarnings(launch) ? "exclamationmark.triangle.fill" : "checkmark"
    // Still working: the lane mark while the lane sets up, then the agent's.
    case .running, .awaitingClient:
      guard chatLaunchLaneIsReady(launch) else { return "arrow.branch" }
      return launch.kind == .cli ? "terminal" : "sparkles"
    }
  }

  @ViewBuilder
  private var laneChip: some View {
    let name = launch.laneName.trimmingCharacters(in: .whitespacesAndNewlines)
    if !name.isEmpty {
      WorkChatLaunchChip {
        WorkLaneLogoMark(color: WorkChatLaunchTone.running, size: 9)
        Text(name)
          .lineLimit(1)
          .truncationMode(.middle)
          .contentTransition(.opacity)
        if launch.laneNaming {
          ProgressView()
            .controlSize(.mini)
            .scaleEffect(0.6)
            .frame(width: 10, height: 10)
            .accessibilityLabel("Naming lane")
        }
      }
      .accessibilityLabel("Lane \(name)")
    }
  }

  @ViewBuilder
  private var baseChip: some View {
    if let base = chatLaunchBaseLabel(launch) {
      WorkChatLaunchChip(mono: true) {
        Image(systemName: "arrow.triangle.branch")
          .font(.system(size: 8, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
        Text(base)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      .accessibilityLabel("Base \(base)")
    }
  }

  // MARK: Stages

  @ViewBuilder
  private func stageBlock(_ stage: ChatLaunchStage) -> some View {
    let steps = stage.steps ?? []
    let autoShowsSteps = stage.status == .running || stage.status == .failed
    let expandable = stage.id == .environment && !steps.isEmpty && !autoShowsSteps
    let showsSteps = stage.id == .environment && !steps.isEmpty && (autoShowsSteps || environmentExpanded)
    VStack(alignment: .leading, spacing: 0) {
      WorkChatLaunchStageRow(
        stage: stage,
        kind: launch.kind,
        templateName: launch.templateName,
        isExpandable: expandable,
        isExpanded: environmentExpanded,
        onToggle: {
          withAnimation(ADEMotion.quick(reduceMotion: reduceMotion)) {
            environmentExpanded.toggle()
          }
        }
      )
      if showsSteps {
        WorkChatLaunchEnvironmentSteps(steps: steps)
          .transition(.opacity.combined(with: .move(edge: .top)))
      }
      if stage.status == .failed || stage.status == .warning,
         let error = stage.error?.trimmingCharacters(in: .whitespacesAndNewlines), !error.isEmpty,
         error != launch.error?.trimmingCharacters(in: .whitespacesAndNewlines) {
        Text(error)
          .font(.caption2)
          .foregroundStyle(ADEColor.warning)
          .lineLimit(3)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 8)
          .padding(.vertical, 5)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(ADEColor.warning.opacity(0.07), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
              .strokeBorder(ADEColor.warning.opacity(0.18), lineWidth: 1)
          )
          .padding(.leading, 32)
          .padding(.bottom, 6)
      }
    }
  }

  // MARK: Failure + details

  private var failureText: String? {
    guard launch.phase == .failed else { return nil }
    let summary = launch.error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !summary.isEmpty { return summary }
    let stageError = launch.stages.first { $0.status == .failed }?.error?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return stageError.isEmpty ? nil : stageError
  }

  private var detailItems: [WorkChatLaunchDetailItem] {
    var items: [WorkChatLaunchDetailItem] = []
    func add(_ label: String, _ value: String?, _ style: WorkChatLaunchDetailItem.Style) {
      let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !trimmed.isEmpty { items.append(WorkChatLaunchDetailItem(label: label, value: trimmed, style: style)) }
    }
    add("Branch", launch.branchRef.map { $0.hasPrefix("refs/heads/") ? String($0.dropFirst("refs/heads/".count)) : $0 }, .mono)
    add("Base", launch.baseRef, .mono)
    add("Worktree", launch.worktreePath, .mono)
    add("Template", launch.templateName, .prose)
    add("Error", launch.phase == .failed ? launch.error : nil, .error)
    return items
  }

  /// Details toggle on the left, text actions on the right, over a hairline.
  @ViewBuilder
  private var footer: some View {
    let items = detailItems
    let available = actions == nil ? [] : availableActions
    if !items.isEmpty || !available.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        if detailsExpanded, !items.isEmpty {
          detailsList(items)
            .padding(.top, 8)
            .transition(.opacity)
        }
        WorkChatLaunchHairline()
          .padding(.top, 8)
        HStack(spacing: 6) {
          if !items.isEmpty {
            Button {
              withAnimation(ADEMotion.quick(reduceMotion: reduceMotion)) {
                detailsExpanded.toggle()
              }
            } label: {
              HStack(spacing: 4) {
                Image(systemName: "chevron.right")
                  .font(.system(size: 8, weight: .bold))
                  .rotationEffect(.degrees(detailsExpanded ? 90 : 0))
                Text("Details")
                  .font(.caption.weight(.medium))
              }
              .foregroundStyle(ADEColor.textMuted)
              .padding(.vertical, 6)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(detailsExpanded ? "Hide details" : "Show details")
          }
          Spacer(minLength: 0)
          if let actions {
            ForEach(available, id: \.self) { action in
              actionButton(action, actions: actions)
            }
          }
        }
        .padding(.top, 6)
      }
    }
  }

  private func detailsList(_ items: [WorkChatLaunchDetailItem]) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(item.label)
            .font(.caption2)
            .foregroundStyle(ADEColor.textMuted)
            .frame(width: 58, alignment: .leading)
          Text(item.value)
            .font(item.style == .mono ? .caption2.monospaced() : .caption2)
            .foregroundStyle(item.style == .error ? ADEColor.warning : ADEColor.textSecondary)
            .lineLimit(item.style == .error ? 6 : 2)
            .truncationMode(.middle)
            .textSelection(.enabled)
        }
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ADEColor.recessedBackground.opacity(0.45), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .strokeBorder(ADEColor.glassBorder, lineWidth: 1)
    )
  }

  // MARK: Actions

  private var availableActions: [WorkChatLaunchCardAction] {
    workChatLaunchCardActions(launch)
  }

  private func actionButton(_ action: WorkChatLaunchCardAction, actions: WorkChatLaunchCardActions) -> some View {
    let isBusy = busyAction == action
    let isPrimary = action == .retry || action == .startNow
    return WorkChatLaunchCapsuleButton(title: action.title, symbol: action.symbol, primary: isPrimary, busy: isBusy) {
      switch action {
      case .cancel, .delete:
        deleteConfirmationPresented = true
      case .discard:
        // Nothing of it is on the machine any more: no question to ask.
        actions.onDiscard()
      case .openChat:
        actions.onOpenChat()
      case .openLane:
        actions.onOpenLane()
      case .retry:
        actions.onRetry()
      case .startNow, .startAnyway:
        actions.onStartNow()
      }
    }
    .disabled(busyAction != nil)
  }
}

enum WorkChatLaunchCardAction: Hashable {
  case cancel
  case startNow
  case retry
  case startAnyway
  case delete
  /// A start the phone runs that failed before anything ran: drop it.
  case discard
  /// A start the phone runs whose chat exists but whose first message failed.
  case openChat
  /// A start the phone runs that may have made its agent in its lane, but
  /// can't tell: look there instead of starting it twice.
  case openLane

  var title: String {
    switch self {
    case .cancel: return "Cancel"
    case .startNow: return "Start now"
    case .retry: return "Retry"
    case .startAnyway: return "Start anyway"
    case .delete: return "Delete"
    case .discard: return "Discard"
    case .openChat: return "Open chat"
    case .openLane: return "Open lane"
    }
  }

  var symbol: String {
    switch self {
    case .cancel: return "xmark"
    case .startNow: return "bolt.fill"
    case .retry: return "arrow.clockwise"
    case .startAnyway: return "play.fill"
    case .delete: return "trash"
    case .discard: return "xmark"
    case .openChat: return "bubble.left"
    case .openLane: return "rectangle.stack"
    }
  }
}

struct WorkChatLaunchCardActions {
  var onDelete: () -> Void
  var onRetry: () -> Void
  var onStartNow: () -> Void
  var onOpenChat: () -> Void = {}
  var onDiscard: () -> Void = {}
  var onOpenLane: () -> Void = {}
}

/// Which buttons the card offers. Running: Start now (while the environment
/// runs) and Cancel. Failed: Retry, Start anyway (lane exists and the
/// environment is what failed), Delete. A start the phone runs offers nothing
/// while it runs (its calls cannot be taken back mid-way). When it failed:
/// Retry (unless a step may have happened and can't be checked), then Open
/// chat once its chat exists, Open lane when its agent may run there, or
/// Discard.
func workChatLaunchCardActions(_ launch: ChatLaunchSnapshot) -> [WorkChatLaunchCardAction] {
  guard !launch.agentStarted else { return [] }
  if launch.runByPhone {
    guard launch.phase == .failed else { return [] }
    if launch.sessionCreated { return launch.retryBlocked ? [.openChat] : [.retry, .openChat] }
    if launch.retryBlocked { return launch.laneCreated ? [.openLane, .discard] : [.discard] }
    return [.retry, .discard]
  }
  switch launch.phase {
  case .running, .awaitingClient:
    return chatLaunchCanStartNow(launch) ? [.startNow, .cancel] : [.cancel]
  case .failed:
    return chatLaunchCanStartAnyway(launch) ? [.retry, .startAnyway, .delete] : [.retry, .delete]
  case .completed, .cancelled:
    return []
  }
}

/// One row of the setup card's Details panel; `style` (not the label text) decides how it renders.
struct WorkChatLaunchDetailItem {
  enum Style { case mono, prose, error }
  let label: String
  let value: String
  let style: Style
}

/// What deleting a launch removes. A DAEX Cloud launch deletes its computer
/// too, and the work someone did on it (`computerInUse`).
func workChatLaunchDeleteMessage(_ launch: ChatLaunchSnapshot) -> String {
  guard launch.cloud?.instanceId != nil else { return "The lane's branch, worktree, and this chat are removed." }
  let base = "The lane's branch, worktree, this chat and its \(Brand.cloudName) computer are removed."
  return launch.cloud?.computerInUse == true ? "\(base) \(workCloudLaunchInUseCancelNote)" : base
}
