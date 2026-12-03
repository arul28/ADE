import SwiftUI

private struct LinearLaunchKickoffAccessibilityMarker: UIViewRepresentable {
  func makeUIView(context: Context) -> UIView {
    UIView()
  }

  func updateUIView(_ marker: UIView, context: Context) {
    markEditor(near: marker, attemptsRemaining: 4)
  }

  private func markEditor(near marker: UIView, attemptsRemaining: Int) {
    var ancestor = marker.superview
    while let container = ancestor {
      if let textView = firstTextView(in: container) {
        textView.accessibilityIdentifier = linearLaunchKickoffAccessibilityIdentifier
        return
      }
      ancestor = container.superview
    }
    guard attemptsRemaining > 0 else { return }
    DispatchQueue.main.async { [weak marker] in
      guard let marker else { return }
      markEditor(near: marker, attemptsRemaining: attemptsRemaining - 1)
    }
  }

  private func firstTextView(in view: UIView) -> UITextView? {
    if let textView = view as? UITextView {
      return textView
    }
    for subview in view.subviews {
      if let textView = firstTextView(in: subview) {
        return textView
      }
    }
    return nil
  }
}

/// Streamlined launch config for a single Linear issue: session type + model +
/// permission mode + editable kickoff prompt, then create-lane → launch-agent →
/// navigate to the new session. Model/permission controls reuse the Work
/// composer's catalog + wire-field helpers so provider-native mapping matches.
struct LinearLaunchScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }

  let issue: NormalizedLinearIssue
  /// "Link to new lane" entry — locks to lane-only (no agent config).
  let laneOnly: Bool

  @State private var sessionType: LinearLaunchSessionType = .chat
  @State private var provider: String
  @State private var modelId: String
  @State private var modelName: String
  @State private var reasoningEffort: String
  @State private var codexFastMode: Bool
  /// The account's Fast permission, read with the host's launch defaults. False
  /// disables the picker's Fast switch; this screen never edits the account.
  @State private var fastModeAllowed = true
  @State private var runtimeMode: String
  @State private var kickoff: String
  @State private var selectedModelOption: WorkModelOption?
  @State private var modelPickerPresented = false
  @State private var busy = false
  @State private var errorMessage: String?

  init(issue: NormalizedLinearIssue, laneOnly: Bool = false) {
    self.issue = issue
    self.laneOnly = laneOnly
    _sessionType = State(initialValue: laneOnly ? .laneOnly : .chat)
    let saved = WorkComposerPreferences.load()
    var initialProvider = saved?.provider ?? "claude"
    var initialModelId = saved?.modelId ?? ""
    if initialModelId.isEmpty,
       let fallback = workDefaultModelIdForAvailabilityMode(preferredProvider: initialProvider, mode: .chat) {
      initialModelId = fallback.modelId
      initialProvider = fallback.provider
    }
    let initialRuntime = (saved?.runtimeMode).flatMap { $0.isEmpty ? nil : $0 }
      ?? workDefaultRuntimeMode(provider: initialProvider)
    _provider = State(initialValue: initialProvider)
    _modelId = State(initialValue: initialModelId)
    _modelName = State(initialValue: linearPrettyModelName(initialModelId))
    _reasoningEffort = State(initialValue: saved?.reasoningEffort ?? "")
    _codexFastMode = State(initialValue: saved?.codexFastMode ?? false)
    _runtimeMode = State(initialValue: initialRuntime)
    _kickoff = State(initialValue: linearDefaultKickoff(for: issue))
  }

  private var fastModeSupported: Bool {
    guard sessionType == .chat else { return false }
    if let option = selectedModelOption,
       workModelIdsEquivalent(option.id, modelId),
       option.supportsServiceTier("fast") {
      return true
    }
    return workComposerSupportsFastMode(modelId: modelId, provider: provider)
  }

  private var canLaunch: Bool {
    guard !busy else { return false }
    if sessionType == .laneOnly { return true }
    return !modelId.isEmpty && !kickoff.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        issueSummary
        if !laneOnly { sessionTypePicker }
        if sessionType.needsAgentConfig {
          agentConfig
          kickoffEditor
        } else {
          laneOnlyNote
        }
        if let errorMessage {
          Text(errorMessage)
            .font(.caption)
            .foregroundStyle(ADEColor.danger)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(16)
    }
    .scrollContentBackground(.hidden)
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .task {
      if let defaults = await syncService.fetchChatLaunchDefaults() {
        fastModeAllowed = defaults.fastModeAllowed ?? true
      }
    }
    .navigationTitle(laneOnly ? "New lane · \(issue.identifier)" : "Launch \(issue.identifier)")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button(action: { Task { await performLaunch() } }) {
          if busy {
            ProgressView().controlSize(.small).tint(LinearBrand.primaryBright)
          } else {
            Text(laneOnly ? "Create" : "Launch").font(.body.weight(.semibold))
          }
        }
        .disabled(!canLaunch)
      }
    }
    .sheet(isPresented: $modelPickerPresented) {
      WorkModelPickerSheet(
        currentModelId: modelId,
        currentProvider: provider,
        currentReasoningEffort: reasoningEffort,
        currentCodexFastMode: codexFastMode,
        fastModeAllowed: fastModeAllowed,
        cursorAvailabilityMode: sessionType == .cli ? .cli : .chat,
        isBusy: false,
        onSelect: { option, pickedReasoning, runtimeProvider, pickedFastMode in
          selectedModelOption = option
          modelId = option.id
          modelName = option.displayName
          provider = sessionType == .cli
            ? workResolveCliProvider(for: option.id, provider: runtimeProvider) ?? runtimeProvider
            : runtimeProvider
          let nextReasoning = pickedReasoning ?? ""
          if nextReasoning != reasoningEffort { reasoningEffort = nextReasoning }
          if pickedFastMode != codexFastMode { codexFastMode = pickedFastMode }
        }
      )
    }
  }

  // MARK: Sections

  private var issueSummary: some View {
    HStack(spacing: 10) {
      LinearStateIcon(stateType: issue.stateType, size: 16)
      Text(issue.title)
        .font(.subheadline.weight(.medium))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(2)
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .adeKitCard(padding: 16)
  }

  private var sessionTypePicker: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Session").font(.caption.weight(.semibold)).foregroundStyle(ADEColor.textSecondary)
      HStack(spacing: 6) {
        ForEach([LinearLaunchSessionType.chat, .cli]) { type in
          let isSelected = sessionType == type
          Button {
            withAnimation(.snappy(duration: 0.16)) { sessionType = type }
          } label: {
            HStack(spacing: 6) {
              Image(systemName: type.systemImage).font(.system(size: 12, weight: isSelected ? .semibold : .regular))
              Text(type.title).font(.caption.weight(.semibold))
            }
            .foregroundStyle(isSelected ? .white : ADEColor.textSecondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .background(isSelected ? LinearBrand.primary : ADEKit.track, in: Capsule())
            .overlay(Capsule().stroke(isSelected ? Color.clear : ADEKit.edge, lineWidth: 1))
          }
          .buttonStyle(.plain)
        }
      }
    }
  }

  private var agentConfig: some View {
    VStack(spacing: 0) {
      Button { modelPickerPresented = true } label: {
        LinearConfigRow(label: "Model", value: modelName.isEmpty ? "Choose model" : modelName)
      }
      .buttonStyle(.plain)

      Divider().overlay(ADEKit.edge.opacity(0.5))

      let surface: WorkRuntimeModeSurface = sessionType == .cli ? .cli : .chat
      let shown = workRuntimeModeShown(provider: provider, mode: runtimeMode, surface: surface)
      ADEMenu {
        ForEach(workRuntimeModeOptions(provider: provider, surface: surface)) { option in
          Button {
            runtimeMode = option.id
          } label: {
            Label(option.title, systemImage: shown == option.id ? "checkmark" : "")
          }
        }
      } label: {
        LinearConfigRow(label: "Permissions", value: workRuntimeModeLabel(provider: provider, mode: runtimeMode, surface: surface))
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 4)
    .adeKitCard(padding: 16)
  }

  private var kickoffEditor: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Kickoff prompt").font(.caption.weight(.semibold)).foregroundStyle(ADEColor.textSecondary)
      TextEditor(text: $kickoff)
        .font(.subheadline)
        .foregroundStyle(ADEColor.textPrimary)
        .adePromptInputTraits()
        .accessibilityIdentifier(linearLaunchKickoffAccessibilityIdentifier)
        .background(LinearLaunchKickoffAccessibilityMarker())
        .frame(minHeight: 120)
        .scrollContentBackground(.hidden)
        .padding(10)
        .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(ADEKit.edge, lineWidth: 1))
    }
  }

  private var laneOnlyNote: some View {
    ADENoticeCard(
      title: "Create a lane only",
      message: "A lane will be created and attached to \(issue.identifier). No agent is launched \u{2014} start one whenever you\u{2019}re ready.",
      icon: "square.stack.3d.up",
      tint: LinearBrand.primary,
      actionTitle: nil,
      action: nil
    )
  }

  // MARK: Launch

  private func performLaunch() async {
    guard !busy else { return }
    if sessionType.needsAgentConfig {
      let availabilityMode: WorkCursorAvailabilityMode = sessionType == .cli ? .cli : .chat
      guard workModelAllowedForAvailabilityMode(modelId: modelId, provider: provider, mode: availabilityMode) else {
        errorMessage = sessionType == .cli
          ? "This model is available for chat only. Choose a CLI-capable model."
          : "This model is available for CLI only. Choose a chat-capable model."
        return
      }
    }
    busy = true
    errorMessage = nil
    ADEHaptics.light()

    let fastSupported = fastModeSupported
    let config = LinearLaunchConfig(
      sessionType: sessionType,
      provider: provider,
      modelId: modelId,
      reasoningEffort: reasoningEffort,
      codexFastMode: fastModeAllowed && codexFastMode,
      runtimeMode: runtimeMode,
      kickoff: kickoff.trimmingCharacters(in: .whitespacesAndNewlines)
    )

    let sync = syncService
    let deps = LinearLaunchDeps(
      createLane: { laneIssue, name, description in
        try await sync.createLane(name: name, description: description, linearIssue: laneIssue, setUpLane: true).id
      },
      launchChat: { laneId, cfg in
        let wire = workRuntimeWireFields(provider: cfg.provider, mode: cfg.runtimeMode)
        let summary = try await sync.launchChatSession(
          laneId: laneId,
          provider: cfg.provider,
          model: cfg.modelId,
          kickoffText: cfg.kickoff,
          reasoningEffort: cfg.reasoningEffort.isEmpty ? nil : cfg.reasoningEffort,
          codexFastMode: cfg.codexFastMode,
          permissionMode: wire.permissionWord,
          interactionMode: wire.interactionMode,
          claudePermissionMode: wire.claudePermissionMode,
          codexApprovalPolicy: wire.codexApprovalPolicy,
          codexSandbox: wire.codexSandbox,
          codexConfigSource: wire.codexConfigSource,
          opencodePermissionMode: wire.opencodePermissionMode,
          droidPermissionMode: wire.droidPermissionMode,
          musePermissionMode: wire.musePermissionMode,
          copilotPermissionMode: wire.copilotPermissionMode,
          copilotContextTier: wire.copilotContextTier,
          copilotAutoTier: wire.copilotAutoTier,
          devinPermissionMode: wire.devinPermissionMode,
          cursorModeId: wire.cursorModeId,
          pendingDisplayName: cfg.kickoff
        )
        return summary.sessionId
      },
      launchCli: { laneId, cfg in
        let cliProvider = try workCliProviderForStart(modelId: cfg.modelId, provider: cfg.provider)
        let wire = workRuntimeWireFields(provider: cliProvider, mode: cfg.runtimeMode)
        let result = try await sync.startCliSession(
          laneId: laneId,
          provider: cliProvider,
          permissionMode: wire.cliPermissionWord,
          droidPermissionMode: wire.droidPermissionMode,
          musePermissionMode: wire.musePermissionMode,
          devinPermissionMode: wire.devinCliPermissionMode,
          title: "\(issue.identifier)",
          initialInput: cfg.kickoff,
          modelId: cfg.modelId,
          reasoningEffort: cfg.reasoningEffort.isEmpty ? nil : cfg.reasoningEffort,
          fastMode: fastSupported && fastModeAllowed ? cfg.codexFastMode : nil,
          cols: 48,
          rows: 24
        )
        return result.sessionId
      },
      deleteLane: { laneId in
        try await sync.deleteLane(laneId)
      }
    )

    do {
      let outcome = try await runLinearLaunch(issue: issue, config: config, deps: deps)
      ADEHaptics.success()
      switch outcome {
      case let .session(_, sessionId):
        WorkComposerPreferences.save(
          provider: provider,
          modelId: modelId,
          runtimeMode: runtimeMode,
          reasoningEffort: reasoningEffort,
          codexFastMode: codexFastMode
        )
        syncService.requestedWorkSessionNavigation = WorkSessionNavigationRequest(sessionId: sessionId)
      case let .laneOnly(laneId):
        syncService.requestedLaneNavigation = LaneNavigationRequest(laneId: laneId)
      }
      syncService.linearPanePresented = false
    } catch is LinearQueuedAgentLaunchError {
      // Offline after lane creation: both chat and CLI launches queue with
      // their initial input, so this handoff is complete from the sheet's view.
      ADEHaptics.medium()
      syncService.linearPanePresented = false
    } catch let error as LinearAmbiguousAgentLaunchError {
      ADEHaptics.error()
      errorMessage = "\(Brand.name) kept the new lane because the agent may already have started. \(error.localizedDescription)"
      busy = false
    } catch is QueuedRemoteCommandError {
      if config.sessionType.needsAgentConfig {
        ADEHaptics.error()
        errorMessage = "Lane creation was queued, but the agent was not launched yet. Reconnect your machine, wait for the lane to appear, then launch the agent again."
        busy = false
      } else {
        ADEHaptics.medium()
        syncService.linearPanePresented = false
      }
    } catch {
      ADEHaptics.error()
      errorMessage = SyncUserFacingError.message(for: error)
      busy = false
    }
  }
}

// MARK: - Config row

struct LinearConfigRow: View {
  let label: String
  let value: String

  var body: some View {
    HStack {
      Text(label).font(.subheadline).foregroundStyle(ADEColor.textSecondary)
      Spacer()
      Text(value).font(.subheadline.weight(.medium)).foregroundStyle(ADEColor.textPrimary).lineLimit(1)
      Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(ADEColor.textMuted)
    }
    .padding(.vertical, 11)
    .contentShape(Rectangle())
  }
}

// MARK: - Model name prettifier

/// Human label for a model id, reusing the Work catalog's known-name table and
/// its canonical route-aware prettifier (`workPrettyModelNameFromId`), so a
/// gateway id reads as its model rather than as a path.
func linearPrettyModelName(_ modelId: String) -> String {
  let trimmed = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return "Choose model" }
  if let known = workKnownModelDisplayName(trimmed) { return known }
  return workPrettyModelNameFromId(trimmed) ?? trimmed
}
