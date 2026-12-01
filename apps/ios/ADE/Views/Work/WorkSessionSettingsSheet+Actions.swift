import SwiftUI
import UIKit
import AVKit

extension WorkSessionSettingsSheet {
  @MainActor
  func loadModels() async {
    do {
      let loadedModels = workPrioritizeGPT56ChatModels(
        try await syncService.listChatModels(provider: summary.provider),
        provider: summary.provider
      )
      let scopedModels = summary.provider == "cursor"
        ? workFilterChatModelsForCursorAvailability(loadedModels, mode: .chat)
        : loadedModels
      models = scopedModels

      func modelId(matching candidate: String?) -> String? {
        scopedModels.first { model in
          workModelIdsEquivalent(model.id, candidate)
            || workModelIdsEquivalent(model.modelId, candidate)
        }?.id
      }

      let selectedMatch = modelId(matching: selectedModelId)
      let storedIdMatch = modelId(matching: summary.modelId)
      let storedNameMatch = modelId(matching: summary.model)
      let displayNameMatch = scopedModels.first(where: { $0.displayName == summary.model })?.id
      let defaultMatch = scopedModels.first(where: \.isDefault)?.id
      let firstMatch = scopedModels.first?.id
      let matchedModelId = selectedMatch
        ?? storedIdMatch
        ?? storedNameMatch
        ?? displayNameMatch
        ?? (selectedModelId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (defaultMatch ?? firstMatch ?? "") : selectedModelId)

      selectedModelId = matchedModelId
      errorMessage = nil
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      models = []
    }
  }

  @MainActor
  func submit() async {
    let cursorOwnsName = CursorCloudNaming.ownsName(summary.cursorCloudAgentId)
    let trimmedTitle = titleText.trimmingCharacters(in: .whitespacesAndNewlines)
    if !cursorOwnsName {
      guard !trimmedTitle.isEmpty else {
        ADEHaptics.error()
        errorMessage = "Chat title cannot be empty."
        return
      }
    }

    let titleChanged = !cursorOwnsName && trimmedTitle != resolvedInitialTitle
    let modelChanged = !workModelIdsEquivalent(selectedModelId, resolvedInitialModelId)
    let normalizedReasoning = selectedReasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines)
    let reasoningPayload = normalizedReasoning.isEmpty ? "" : normalizedReasoning
    let reasoningChanged = reasoningPayload != resolvedInitialReasoningEffort
    let effectiveCodexFastMode = selectedCodexFastMode
    let codexFastModeChanged = effectiveCodexFastMode != resolvedInitialCodexFastMode
    let initialRuntimeMode = workInitialRuntimeMode(summary)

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
    var runtimeChanged = false

    switch summary.provider {
    case "claude":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        permissionMode = wire.permissionMode
        interactionMode = wire.interactionMode
        claudePermissionMode = wire.claudePermissionMode
      }
    case "codex":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        permissionMode = wire.permissionMode
        codexApprovalPolicy = wire.codexApprovalPolicy
        codexSandbox = wire.codexSandbox
        codexConfigSource = wire.codexConfigSource
      }
    case "opencode":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        opencodePermissionMode = wire.opencodePermissionMode
        permissionMode = wire.permissionMode
      }
    case "droid", "factory":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: "droid", mode: selectedRuntimeMode)
        droidPermissionMode = wire.droidPermissionMode
        permissionMode = wire.permissionMode
      }
    case "muse":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        musePermissionMode = wire.musePermissionMode
        interactionMode = wire.interactionMode
        permissionMode = wire.permissionMode
      }
    case "copilot":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        copilotPermissionMode = wire.copilotPermissionMode
      }
    case "cursor":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        permissionMode = wire.permissionMode
        cursorModeId = wire.cursorModeId
      }
    case "pi":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        permissionMode = wire.permissionMode
      }
    case "qwen", "kimi", "grok", "antigravity", "devin":
      if selectedRuntimeMode != initialRuntimeMode {
        runtimeChanged = true
        let wire = workRuntimeWireFields(provider: summary.provider, mode: selectedRuntimeMode)
        opencodePermissionMode = wire.opencodePermissionMode
        devinPermissionMode = wire.devinPermissionMode
        permissionMode = wire.permissionMode
      }
    default:
      break
    }

    guard titleChanged || modelChanged || reasoningChanged || runtimeChanged || codexFastModeChanged else {
      dismiss()
      return
    }

    do {
      busy = true
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        title: titleChanged ? trimmedTitle : nil,
        modelId: modelChanged ? selectedModelId : nil,
        reasoningEffort: reasoningChanged ? reasoningPayload : nil,
        codexFastMode: codexFastModeChanged ? effectiveCodexFastMode : nil,
        permissionMode: permissionMode,
        interactionMode: interactionMode,
        claudePermissionMode: claudePermissionMode,
        codexApprovalPolicy: codexApprovalPolicy,
        codexSandbox: codexSandbox,
        codexConfigSource: codexConfigSource,
        opencodePermissionMode: opencodePermissionMode,
        droidPermissionMode: droidPermissionMode,
        musePermissionMode: musePermissionMode,
        copilotPermissionMode: copilotPermissionMode,
        copilotContextTier: copilotContextTier,
        copilotAutoTier: copilotAutoTier,
        devinPermissionMode: devinPermissionMode,
        cursorModeId: cursorModeId,
        manuallyNamed: titleChanged ? true : nil
      )
      if titleChanged {
        try await syncService.updateSessionMeta(
          sessionId: sessionId,
          title: trimmedTitle,
          manuallyNamed: true
        )
      }
      // Mirror a model / access-mode change into the app-wide "last used"
      // selection so the next New Chat restores it (a title-only edit doesn't).
      if modelChanged || runtimeChanged || reasoningChanged || codexFastModeChanged {
        WorkComposerPreferences.save(
          provider: summary.provider,
          modelId: selectedModelId,
          runtimeMode: selectedRuntimeMode,
          reasoningEffort: reasoningPayload,
          codexFastMode: effectiveCodexFastMode
        )
      }
      await onSaved()
      dismiss()
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
    busy = false
  }

  func runtimeCard(option: WorkRuntimeOption, isSelected: Bool) -> some View {
    let tint = workRuntimeModeTint(provider: summary.provider, mode: option.id)
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 4) {
          Text(option.title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text(option.subtitle)
            .font(.caption)
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(2)
        }

        Spacer(minLength: 8)

        if isSelected {
          Image(systemName: "checkmark.circle.fill")
            .foregroundStyle(tint)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .fill(isSelected ? tint.opacity(0.14) : ADEColor.surfaceBackground.opacity(0.55))
    )
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(isSelected ? tint.opacity(0.42) : ADEColor.border.opacity(0.18), lineWidth: isSelected ? 1.3 : 0.8)
    )
    .glassEffect(in: .rect(cornerRadius: 16))
  }
}
