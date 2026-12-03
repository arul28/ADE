import SwiftUI

// A provider's access picker: its options, labels and tints, and the fields
// a start or a chat update sends for the pick.

/// A provider's permission family: which access picker it shows and which
/// fields carry the pick. Resolved once per switch, so a provider that joins
/// a family is added here alone.
enum WorkPermissionFamily {
  case claude, codex, opencode, cursor, droid, copilot, muse, pi, devin
  /// Qwen, Kimi, Grok and Antigravity: driven over ACP, on OpenCode's ladder.
  case acp
  case other

  init(_ provider: String) {
    switch provider.lowercased() {
    case "claude": self = .claude
    case "codex": self = .codex
    case "opencode": self = .opencode
    case "cursor": self = .cursor
    case "droid", "factory": self = .droid
    case "copilot": self = .copilot
    case "muse": self = .muse
    case "pi": self = .pi
    case "devin": self = .devin
    case "qwen", "kimi", "grok", "antigravity": self = .acp
    default: self = .other
    }
  }
}

/// Shared menu options for the access-mode pill in both the in-session composer and the
/// New Chat composer. Matches the desktop composer's per-provider set.
struct WorkRuntimeModeOption: Identifiable, Hashable {
  let id: String
  let title: String
}

/// What a start runs: a chat, or the provider's own CLI in a terminal. Only
/// Devin's and Pi's pickers differ between them (a Devin terminal has Normal,
/// a Pi terminal has no Ask first); every other provider offers one list for
/// both, as desktop does.
enum WorkRuntimeModeSurface {
  case chat, cli
}

/// The value a picker shows for a pick on a surface. A Devin pick the surface
/// lacks reads as desktop reads it: Normal is Ask in a chat
/// (`devinChatPermissionMode`), and a chat's pick is the same terminal mode.
/// A Pi terminal runs Ask first read-only, so it shows and sends Read-only.
/// It is also the value the start sends, so the shown pick and the sent mode
/// agree.
func workRuntimeModeShown(provider: String, mode: String, surface: WorkRuntimeModeSurface) -> String {
  switch WorkPermissionFamily(provider) {
  case .devin:
    return surface == .cli ? workDevinCliPermissionMode(mode) : workDevinChatPermissionMode(mode)
  case .pi:
    return surface == .cli && mode == "default" ? "plan" : mode
  default:
    return mode
  }
}

func workRuntimeModeOptions(provider: String, surface: WorkRuntimeModeSurface = .chat) -> [WorkRuntimeModeOption] {
  switch WorkPermissionFamily(provider) {
  case .claude:
    return [
      WorkRuntimeModeOption(id: "default", title: "Default"),
      WorkRuntimeModeOption(id: "auto", title: "Auto"),
      WorkRuntimeModeOption(id: "edit", title: "Accept Edits"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "full-auto", title: "Bypass"),
    ]
  case .codex:
    return [
      WorkRuntimeModeOption(id: "default", title: "Default permissions"),
      WorkRuntimeModeOption(id: "edit", title: "Edit mode"),
      WorkRuntimeModeOption(id: "auto", title: "Auto"),
      WorkRuntimeModeOption(id: "plan", title: "Plan mode"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full access"),
      WorkRuntimeModeOption(id: "config-toml", title: "Custom (config.toml)"),
    ]
  case .opencode:
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Edit"),
      WorkRuntimeModeOption(id: "full-auto", title: "Allow"),
      WorkRuntimeModeOption(id: "config-toml", title: "Config"),
    ]
  case .cursor:
    return [
      WorkRuntimeModeOption(id: "default", title: "Agent"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Ask"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full auto"),
    ]
  case .droid:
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
  case .copilot:
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "ask", title: "Ask"),
      WorkRuntimeModeOption(id: "assisted", title: "Assisted"),
      WorkRuntimeModeOption(id: "auto-edit", title: "Auto-edit"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full-auto"),
    ]
  // Muse's own approval modes (`AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS`), plus
  // ADE's plan mode, which runs on `denyUnmatched` with plan guidance.
  case .muse:
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "denyUnmatched", title: "Read-only"),
      WorkRuntimeModeOption(id: "promptUnmatched", title: "Ask"),
      WorkRuntimeModeOption(id: "onRequest", title: "Auto"),
      WorkRuntimeModeOption(id: "allowAll", title: "Full access"),
    ]
  // Pi chats gate bash/edit/write behind an approval card, so `default` is the
  // ask-first tier and `plan` is the read-only one — the same split desktop's
  // `piSdkToolPolicyForPermissionMode` applies. A Pi CLI terminal has no gate
  // to offer (`piToolsForPermissionMode` runs `default` read-only), so a
  // terminal gets no Ask first, as desktop's `PI_CLI_PERMISSION_OPTIONS`.
  case .pi:
    let askFirst = surface == .chat ? [WorkRuntimeModeOption(id: "default", title: "Ask first")] : []
    return [WorkRuntimeModeOption(id: "plan", title: "Read-only")] + askFirst + [
      WorkRuntimeModeOption(id: "edit", title: "Edit access"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full access"),
    ]
  // The ACP providers take the desktop's OpenCode picker
  // (`openCodePermissionOptionsFor`), sent as the generic word, without
  // "Config": none of them has a config-files mode
  // (`PROVIDER_CONFIG_FILE_PERMISSIONS`).
  case .acp:
    return [
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
      WorkRuntimeModeOption(id: "edit", title: "Edit"),
      WorkRuntimeModeOption(id: "auto", title: "Auto"),
      WorkRuntimeModeOption(id: "full-auto", title: "Full auto"),
    ]
  // Devin's modes under Devin's names: a terminal's `--permission-mode` four
  // plus Ask and Plan (`DEVIN_CLI_PERMISSION_OPTIONS`), a chat's five
  // (`DEVIN_CHAT_PERMISSION_OPTIONS`).
  case .devin where surface == .cli:
    return [
      WorkRuntimeModeOption(id: "normal", title: "Normal"),
      WorkRuntimeModeOption(id: "accept-edits", title: "Accept edits"),
      WorkRuntimeModeOption(id: "smart", title: "Smart"),
      WorkRuntimeModeOption(id: "bypass", title: "Bypass"),
      WorkRuntimeModeOption(id: "ask", title: "Ask"),
      WorkRuntimeModeOption(id: "plan", title: "Plan"),
    ]
  case .devin:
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

func workRuntimeModeLabel(provider: String, mode: String, surface: WorkRuntimeModeSurface = .chat) -> String {
  switch WorkPermissionFamily(provider) {
  case .devin where surface == .cli:
    let shown = workDevinCliPermissionMode(mode)
    return workRuntimeModeOptions(provider: provider, surface: .cli).first { $0.id == shown }?.title ?? "Normal"
  case .claude:
    switch mode {
    case "auto": return "Auto"
    case "plan": return "Plan"
    case "edit": return "Accept Edits"
    case "full-auto": return "Bypass"
    default: return "Default"
    }
  case .codex:
    switch mode {
    case "edit": return "Edit mode"
    case "auto": return "Auto"
    case "plan": return "Plan mode"
    case "full-auto": return "Full access"
    case "config-toml": return "Custom"
    default: return "Default permissions"
    }
  case .opencode:
    switch mode {
    case "plan": return "Plan"
    case "edit": return "Edit"
    case "full-auto": return "Allow"
    case "config-toml": return "Config"
    default: return "Edit"
    }
  case .cursor:
    switch mode {
    case "plan": return "Plan"
    case "edit", "ask": return "Ask"
    case "full-auto": return "Full auto"
    default: return "Agent"
    }
  case .droid:
    switch mode {
    case "plan", "read-only": return "Plan"
    case "edit", "auto-low": return "Auto low"
    case "default", "auto-medium": return "Auto medium"
    case "full-auto", "auto-high": return "Auto high"
    case "agi": return "AGI"
    default: return "Auto low"
    }
  case .muse:
    switch mode {
    case "plan": return "Plan"
    case "denyUnmatched", "read-only": return "Read-only"
    case "promptUnmatched", "edit": return "Ask"
    case "allowAll", "full-auto": return "Full access"
    default: return "Auto"
    }
  case .copilot:
    switch mode {
    case "plan": return "Plan"
    case "assisted": return "Assisted"
    case "auto-edit": return "Auto-edit"
    case "full-auto": return "Full-auto"
    default: return "Ask"
    }
  case .pi:
    switch workRuntimeModeShown(provider: provider, mode: mode, surface: surface) {
    case "edit": return "Edit access"
    case "full-auto": return "Full access"
    case "plan", "read-only": return "Read-only"
    default: return "Ask first"
    }
  case .acp:
    switch workNormalizedAcpRuntimeMode(mode) {
    case "plan": return "Plan"
    case "auto": return "Auto"
    case "full-auto": return "Full auto"
    case "config-toml": return "Config"
    default: return "Edit"
    }
  case .devin:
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
  switch WorkPermissionFamily(provider) {
  case .claude:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "auto", "edit": return ADEColor.warning
    default: return ADEColor.success
    }
  case .codex:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "edit", "auto": return ADEColor.warning
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.success
    }
  case .opencode:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.warning
    }
  case .cursor:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    default: return ADEColor.success
    }
  case .droid:
    switch mode {
    case "auto-high", "full-auto": return ADEColor.danger
    case "auto-medium", "default": return ADEColor.warning
    case "agi": return ADEColor.purpleAccent
    default: return ADEColor.success
    }
  case .muse:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "allowAll", "full-auto": return ADEColor.danger
    case "onRequest", "default": return ADEColor.warning
    default: return ADEColor.success
    }
  case .copilot:
    switch mode {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "auto-edit", "assisted": return ADEColor.warning
    default: return ADEColor.success
    }
  case .pi:
    switch mode {
    case "full-auto": return ADEColor.danger
    case "edit": return ADEColor.warning
    case "plan", "read-only": return ADEColor.purpleAccent
    default: return ADEColor.success
    }
  case .acp:
    switch workNormalizedOpenCodeRuntimeMode(mode) {
    case "plan": return ADEColor.purpleAccent
    case "full-auto": return ADEColor.danger
    case "config-toml": return ADEColor.textSecondary
    default: return ADEColor.warning
    }
  case .devin:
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
  switch WorkPermissionFamily(provider) {
  case .claude, .codex, .pi, .opencode, .cursor, .copilot, .acp: return "full-auto"
  case .droid: return "auto-high"
  case .muse: return "allowAll"
  case .devin: return "bypass"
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
  /// A Devin terminal's own mode for the pick. A terminal has Normal, which a
  /// chat reads as Ask, so a CLI start sends this, never `devinPermissionMode`.
  var devinCliPermissionMode: String?
  var cursorModeId: String?

  /// The generic word a create sends. Copilot's travels as its level, and
  /// its word keeps a host older than `copilotPermissionMode` at the pick or
  /// stricter rather than full-auto.
  var permissionWord: String? {
    permissionMode ?? workCopilotPermissionWord(copilotPermissionMode)
  }

  /// The word a CLI start sends beside the provider's own field
  /// (`cliPermissionModeForProvider` on desktop). A host that drops the
  /// field starts the terminal from the word alone, so AGI says Droid's
  /// default rung, never auto-high, and a Devin terminal says its own mode's
  /// word (Normal is `default`, Ask is `plan`).
  var cliPermissionWord: String? {
    if let devinCliPermissionMode { return workDevinCliPermissionWord(devinCliPermissionMode) }
    return droidPermissionMode == "agi" ? "default" : permissionWord
  }
}

/// A Devin terminal's mode for a picked or stored value: its own modes as
/// they are, a generic word as the terminal mode it always ran as
/// (`devinPermissionModeFromLegacyPermissionMode`, CLI surface), and Normal,
/// Devin's own terminal default, for anything else.
func workDevinCliPermissionMode(_ mode: String?) -> String {
  switch mode {
  case "normal", "accept-edits", "smart", "bypass", "ask", "plan": return mode ?? "normal"
  case "edit": return "accept-edits"
  case "auto": return "smart"
  case "full-auto": return "bypass"
  default: return "normal"
  }
}

/// A Devin terminal mode's generic word (`legacyPermissionModeFromDevinPermissionMode`).
func workDevinCliPermissionWord(_ mode: String) -> String {
  switch mode {
  case "accept-edits": return "edit"
  case "smart": return "auto"
  case "bypass": return "full-auto"
  case "ask", "plan": return "plan"
  default: return "default"
  }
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
  switch WorkPermissionFamily(provider) {
  case .claude:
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
  case .codex:
    switch mode {
    case "edit":
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "untrusted"
      fields.codexSandbox = "workspace-write"
      fields.permissionMode = "edit"
    case "auto":
      fields.codexConfigSource = "flags"
      fields.codexApprovalPolicy = "auto-review"
      fields.codexSandbox = "workspace-write"
      fields.permissionMode = "auto"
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
  case .opencode:
    let normalizedMode = workNormalizedOpenCodeRuntimeMode(mode)
    fields.opencodePermissionMode = normalizedMode
    fields.permissionMode = normalizedMode
  case .cursor:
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
  case .droid:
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
  case .copilot:
    // The ladder level the desktop reads from `copilotPermissionMode`. Only the
    // level travels; the generic permissionMode stays empty for Copilot.
    fields.copilotPermissionMode = workCopilotPermissionLevel(mode)
  case .muse:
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
  case .pi:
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
  case .acp:
    // As the desktop sends them: the OpenCode field and the same word, which
    // the host maps onto the ACP ladder (`acpPermissionModeFromLegacyPermissionMode`).
    let normalizedMode = workNormalizedAcpRuntimeMode(mode)
    fields.opencodePermissionMode = normalizedMode
    fields.permissionMode = normalizedMode
  case .devin:
    // `summarizeNativeControls` for Devin: its own mode, plus the OpenCode
    // field and the generic word an older host reads. Ask is read-only, so
    // its word is `plan`.
    let devinMode = workDevinChatPermissionMode(mode)
    fields.devinPermissionMode = devinMode
    fields.devinCliPermissionMode = workDevinCliPermissionMode(mode)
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
  switch WorkPermissionFamily(providerFamilyKey(provider)) {
  case .claude:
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
  case .codex:
    if codexConfigSource == "config-toml" || permissionMode == "config-toml" {
      return "config-toml"
    }
    if (codexApprovalPolicy == "on-request" || codexApprovalPolicy == "untrusted") && codexSandbox == "read-only" {
      return "plan"
    }
    if codexApprovalPolicy == "untrusted" && codexSandbox == "workspace-write" {
      return "edit"
    }
    if codexApprovalPolicy == "auto-review" && codexSandbox == "workspace-write" {
      return "auto"
    }
    if codexApprovalPolicy == "never" && codexSandbox == "danger-full-access" {
      return "full-auto"
    }
    return "default"
  case .opencode:
    return workNormalizedOpenCodeRuntimeMode(opencodePermissionMode ?? permissionMode)
  case .cursor:
    switch cursorModeId {
    case "plan": return "plan"
    case "ask": return "edit"
    case "full-auto": return "full-auto"
    default: return "default"
    }
  case .droid:
    return workDroidRuntimeMode(
      droidPermissionMode: droidPermissionMode,
      permissionMode: permissionMode
    ) ?? "auto-low"
  case .muse:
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
  case .copilot:
    return workCopilotPermissionLevel(copilotPermissionMode ?? "")
  case .pi:
    switch permissionMode {
    case "edit": return "edit"
    case "full-auto": return "full-auto"
    // A desktop-set plan session must not read back as the ask-first tier;
    // `plan` is Pi's read-only mode and is selectable on mobile too.
    case "plan", "read-only": return "plan"
    default: return "default"
    }
  case .acp:
    return workNormalizedAcpRuntimeMode(opencodePermissionMode ?? permissionMode)
  case .devin:
    // A terminal's Normal stays Normal for a CLI start; a chat shows and
    // sends it as Ask (`workRuntimeModeShown`). A chat never stores it.
    if devinPermissionMode == "normal" { return "normal" }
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

/// The ACP agents share OpenCode's words and add their own reviewer, Auto.
func workNormalizedAcpRuntimeMode(_ mode: String?) -> String {
  mode == "auto" ? "auto" : workNormalizedOpenCodeRuntimeMode(mode)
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
