import type {
  AgentChatClaudePermissionMode,
  AgentChatOpenCodePermissionMode,
  AgentChatPermissionMode,
  AgentChatProvider,
} from "../../shared/types";
import {
  AGENT_CHAT_DROID_PERMISSION_MODE_OPTIONS,
  AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS,
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES,
  DEFAULT_MUSE_PERMISSION_MODE,
  droidPermissionModeFromLegacyPermissionMode,
  legacyPermissionModeFromDroidPermissionMode,
  type AgentChatMusePermissionMode,
} from "../../shared/types/chat";
import type { AgentChatDevinPermissionMode, AgentChatDroidPermissionMode } from "../../shared/types/chat";
import {
  devinChatPermissionMode,
  devinPermissionModeFromLegacyPermissionMode,
  legacyPermissionModeFromDevinPermissionMode,
  legacyPermissionModeFromMusePermissionMode,
  musePermissionModeFromLegacyPermissionMode,
  piPermissionModeFromGeneric,
  type PiPermissionMode,
} from "../../shared/modelPermissions";
import {
  CURSOR_AVAILABLE_MODE_IDS,
  formatCursorModeLabel,
  legacyPermissionModeToCursorModeId,
} from "../../shared/cursorModes";
import {
  getModelById,
  resolveProviderGroupForModel,
  type ModelDescriptor,
} from "../../shared/modelRegistry";
import { offersAutoInOpenCodeWords } from "../../shared/providerCapabilities";
import type { NativeControlState } from "./draftLaunchJobs";
import { resolveModelDescriptorWithRuntimeCatalog } from "../components/shared/ModelPicker/modelCatalog";

type ChatRuntimeProviderKey =
  | "claude"
  | "codex"
  | "muse"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity";
type CliProvider = ChatRuntimeProviderKey;

/**
 * What a new chat starts on when nothing is remembered for its lane: every
 * provider's most permissive mode (Claude bypass, Codex never-ask with full
 * access, Droid auto-high, Copilot/OpenCode/Pi/ACP full-auto, Muse allow-all,
 * Cursor full-auto). That is how almost everyone runs agents in ADE, so the
 * default says so; the composer's picker still offers every narrower level,
 * and a lane's last choice still wins over this.
 */
export function defaultNativeControls(): NativeControlState {
  return {
    interactionMode: "default",
    claudePermissionMode: "bypassPermissions",
    codexApprovalPolicy: "never",
    codexSandbox: "danger-full-access",
    codexConfigSource: "flags",
    opencodePermissionMode: "full-auto",
    droidPermissionMode: "auto-high",
    copilotPermissionMode: "full-auto",
    musePermissionMode: "allowAll",
    cursorModeId: "full-auto",
    cursorConfigValues: {},
  };
}

/**
 * Ask before changing anything, on every provider. Only for launches whose
 * own copy promises that (the Settings health fixes, the project-move check);
 * every other chat starts on `defaultNativeControls`.
 */
export function askFirstNativeControls(): NativeControlState {
  return {
    interactionMode: "default",
    claudePermissionMode: "default",
    codexApprovalPolicy: "on-request",
    codexSandbox: "workspace-write",
    codexConfigSource: "flags",
    opencodePermissionMode: "edit",
    droidPermissionMode: "auto-low",
    musePermissionMode: DEFAULT_MUSE_PERMISSION_MODE,
    cursorModeId: "agent",
    cursorConfigValues: {},
  };
}

function resolveDescriptor(modelId: string): ModelDescriptor | undefined {
  return resolveModelDescriptorWithRuntimeCatalog(modelId) ?? getModelById(modelId);
}

export function resolveChatRuntimeProvider(modelId: string): ChatRuntimeProviderKey {
  const desc = resolveDescriptor(modelId);
  return desc ? resolveProviderGroupForModel(desc) : "opencode";
}

export function summarizeNativeControls(
  provider: AgentChatProvider | ChatRuntimeProviderKey,
  controls: NativeControlState,
): Pick<
  import("../../shared/types").AgentChatSessionSummary,
  | "interactionMode"
  | "claudePermissionMode"
  | "codexApprovalPolicy"
  | "codexSandbox"
  | "codexConfigSource"
  | "opencodePermissionMode"
  | "droidPermissionMode"
  | "copilotPermissionMode"
  | "copilotContextTier"
  | "copilotAutoTier"
  | "musePermissionMode"
  | "devinPermissionMode"
  | "permissionMode"
  | "cursorModeId"
> {
  if (provider === "claude") {
    let permissionMode: AgentChatPermissionMode;
    if (controls.interactionMode === "plan") {
      permissionMode = "plan";
    } else if (controls.claudePermissionMode === "bypassPermissions") {
      permissionMode = "full-auto";
    } else if (controls.claudePermissionMode === "acceptEdits") {
      permissionMode = "edit";
    } else {
      permissionMode = controls.claudePermissionMode;
    }
    return {
      interactionMode: controls.interactionMode,
      claudePermissionMode: controls.claudePermissionMode,
      permissionMode,
    };
  }
  if (provider === "codex") {
    const preset = codexPresetFromControls(controls);
    const permissionMode: AgentChatPermissionMode | undefined = preset === "custom" ? undefined : preset;
    return {
      codexApprovalPolicy: controls.codexApprovalPolicy,
      codexSandbox: controls.codexSandbox,
      codexConfigSource: controls.codexConfigSource,
      ...(permissionMode ? { permissionMode } : {}),
    };
  }
  if (provider === "cursor") {
    const modeId = controls.cursorModeId?.trim().toLowerCase() ?? "";
    let permissionMode: AgentChatPermissionMode = "default";
    if (modeId.includes("full") || modeId.includes("auto")) permissionMode = "full-auto";
    else if (modeId.includes("plan")) permissionMode = "plan";
    else if (modeId.includes("ask")) permissionMode = "edit";
    return {
      cursorModeId: controls.cursorModeId,
      permissionMode,
    };
  }
  if (provider === "droid") {
    // AGI's word is `full-auto` (its ladder rung, as `nativePermissionToCliMode`
    // says). Never left out, or a host keeps the word an earlier level left.
    return {
      droidPermissionMode: controls.droidPermissionMode,
      permissionMode: controls.droidPermissionMode === "agi"
        ? "full-auto"
        : legacyPermissionModeFromDroidPermissionMode(controls.droidPermissionMode),
    };
  }
  if (provider === "muse") {
    // Plan mode is `denyUnmatched` plus ADE's plan guidance, so a chat in plan
    // reports `plan` whatever its stored approval mode is. Read-only also says
    // `plan`, the one word every word-only reader runs as `denyUnmatched`; the
    // explicit `default` interaction mode beside it keeps it out of plan mode
    // on the host.
    return {
      interactionMode: controls.interactionMode,
      musePermissionMode: controls.musePermissionMode,
      permissionMode: controls.interactionMode === "plan"
        ? "plan"
        : legacyPermissionModeFromMusePermissionMode(controls.musePermissionMode),
    };
  }
  if (provider === "copilot") {
    const copilotMode = controls.copilotPermissionMode ?? "ask";
    return {
      copilotPermissionMode: copilotMode,
      permissionMode: copilotMode === "plan" ? "plan"
        : copilotMode === "full-auto" ? "full-auto"
          : copilotMode === "auto-edit" ? "edit"
            : copilotMode === "assisted" ? "auto"
              : "default",
      copilotContextTier: controls.copilotContextTier ?? "default",
      copilotAutoTier: controls.copilotAutoTier ?? null,
    };
  }
  if (provider === "devin") {
    const devinMode = devinChatPermissionMode(devinModeFromControls(controls, "chat"));
    return {
      devinPermissionMode: devinMode,
      opencodePermissionMode: openCodePermissionModeForDevin(devinMode),
      permissionMode: legacyPermissionModeFromDevinPermissionMode(devinMode),
    };
  }
  // Pi's native permission field IS `permissionMode` — it has no provider
  // sibling, and the main process deletes `opencodePermissionMode` from a Pi
  // session. Falling through to the OpenCode tail therefore reported whatever
  // that absent field defaulted to, and writing it back silently downgraded a
  // full-auto Pi chat to edit on the first composer interaction.
  if (provider === "pi") {
    return { permissionMode: piPermissionModeFromControls(controls) };
  }
  const opencodePermissionMode = openCodeModeForProvider(provider, controls.opencodePermissionMode);
  return { opencodePermissionMode, permissionMode: opencodePermissionMode };
}

export function buildChatLaunchNativePayload(
  modelId: string,
  controls: NativeControlState,
): ReturnType<typeof summarizeNativeControls> & { cursorConfigValues?: NativeControlState["cursorConfigValues"] } {
  const provider = resolveChatRuntimeProvider(modelId);
  return {
    ...summarizeNativeControls(provider, controls),
    ...(provider === "cursor" ? { cursorConfigValues: controls.cursorConfigValues } : {}),
  };
}

/**
 * A tracked CLI launch's generic word for `provider`. Send it with
 * `cliNativeModeFields`, which carries what the word cannot (Droid AGI, a
 * Devin terminal mode).
 */
export function cliPermissionModeForProvider(
  provider: AgentChatProvider | ChatRuntimeProviderKey,
  controls: NativeControlState,
): AgentChatPermissionMode {
  // A Devin terminal has Normal, which a chat reads as Ask.
  if (provider === "devin") {
    return legacyPermissionModeFromDevinPermissionMode(devinModeFromControls(controls, "cli")) ?? "default";
  }
  // A terminal launched from this word alone cannot run AGI; it keeps the
  // narrower rung it always had rather than becoming Droid's auto-high.
  if (provider === "droid" && controls.droidPermissionMode === "agi") return "default";
  return summarizeNativeControls(provider, controls).permissionMode ?? "default";
}

export function cliPermissionModeFromNativeControls(
  modelId: string,
  controls: NativeControlState,
): AgentChatPermissionMode {
  return cliPermissionModeForProvider(resolveChatRuntimeProvider(modelId) as CliProvider, controls);
}

/**
 * The provider's own mode a tracked CLI launch carries beside the word, so the
 * terminal runs what was picked: Droid's level (AGI has no word) and Devin's
 * terminal mode (Normal, Ask and Smart have none). Empty for every other provider.
 */
export function cliNativeModeFields(
  provider: AgentChatProvider | ChatRuntimeProviderKey,
  controls: NativeControlState,
): { droidPermissionMode?: AgentChatDroidPermissionMode; devinPermissionMode?: AgentChatDevinPermissionMode } {
  if (provider === "droid" && controls.droidPermissionMode) return { droidPermissionMode: controls.droidPermissionMode };
  if (provider === "devin") return { devinPermissionMode: devinModeFromControls(controls, "cli") };
  return {};
}

export function applyUnifiedPermissionToNativeControls(
  modelId: string,
  mode: AgentChatPermissionMode,
  current: NativeControlState,
): NativeControlState {
  const provider = resolveChatRuntimeProvider(modelId);
  const next = { ...current, cursorConfigValues: { ...current.cursorConfigValues } };

  if (provider === "claude") {
    if (mode === "plan") {
      return { ...next, interactionMode: "plan", claudePermissionMode: "plan" };
    }
    const claudePermissionMode: AgentChatClaudePermissionMode =
      mode === "full-auto"
        ? "bypassPermissions"
        : mode === "edit"
          ? "acceptEdits"
          : mode === "auto"
            ? "auto"
            : "default";
    return { ...next, interactionMode: "default", claudePermissionMode };
  }

  if (provider === "codex") return applyCodexPresetToControls(mode, next);

  if (provider === "cursor") {
    const cursorModeId = legacyPermissionModeToCursorModeId(mode) ?? "agent";
    return { ...next, cursorModeId };
  }

  if (provider === "droid") {
    const droidPermissionMode = droidPermissionModeFromLegacyPermissionMode(mode) ?? "auto-high";
    return { ...next, droidPermissionMode };
  }

  if (provider === "copilot") {
    const copilotPermissionMode: NonNullable<NativeControlState["copilotPermissionMode"]> =
      mode === "plan" ? "plan" : mode === "edit" ? "auto-edit" : mode === "auto" ? "assisted" : mode === "full-auto" ? "full-auto" : "ask";
    return { ...next, copilotPermissionMode };
  }

  if (provider === "muse") {
    const musePermissionMode = musePermissionModeFromLegacyPermissionMode(mode) ?? DEFAULT_MUSE_PERMISSION_MODE;
    return { ...next, interactionMode: mode === "plan" ? "plan" : "default", musePermissionMode };
  }

  if (provider === "devin") {
    const devinPermissionMode = devinPermissionModeFromLegacyPermissionMode(mode, "chat") ?? "accept-edits";
    return { ...next, devinPermissionMode, opencodePermissionMode: openCodePermissionModeForDevin(devinPermissionMode) };
  }

  if (provider === "pi") {
    return { ...next, opencodePermissionMode: openCodePermissionModeForPi(piPermissionModeFromGeneric(mode) ?? "default") };
  }

  const opencodePermissionMode: AgentChatOpenCodePermissionMode =
    mode === "plan"
      ? "plan"
      : mode === "full-auto"
        ? "full-auto"
        : mode === "config-toml"
          ? "config-toml"
          : mode === "auto"
            ? openCodeModeForProvider(provider, "auto")
            : "edit";
  return { ...next, opencodePermissionMode };
}

/**
 * The Devin mode a control set holds. One saved before Devin had its own
 * modes holds only the OpenCode word, read as the mode it ran as (the default
 * full-auto is Bypass). A terminal reads the plain default as Normal.
 */
export function devinModeFromControls(
  controls: Pick<NativeControlState, "devinPermissionMode" | "opencodePermissionMode">,
  surface: "chat" | "cli",
): AgentChatDevinPermissionMode {
  return controls.devinPermissionMode
    ?? devinPermissionModeFromLegacyPermissionMode(controls.opencodePermissionMode, surface)
    ?? (surface === "chat" ? "accept-edits" : "normal");
}

/**
 * The OpenCode word that matches a Devin mode, kept beside it so every reader
 * of the shared ACP control (the ladder, handoff, older clients) agrees.
 */
export function openCodePermissionModeForDevin(mode: AgentChatDevinPermissionMode): AgentChatOpenCodePermissionMode {
  if (mode === "plan" || mode === "ask") return "plan";
  if (mode === "bypass") return "full-auto";
  return "edit";
}

/**
 * Pi's tier, carried in the control set's OpenCode word (Pi has no field of
 * its own there). Ask first rides as `config-toml`, the word Pi's backend
 * already runs as ask first, so all four tiers round-trip through drafts,
 * remembered launches and parallel slots without a new field.
 */
export function piPermissionModeFromControls(
  controls: Pick<NativeControlState, "opencodePermissionMode">,
): PiPermissionMode {
  return piPermissionModeFromGeneric(controls.opencodePermissionMode) ?? "full-auto";
}

/** The OpenCode word that carries a Pi tier; the inverse of `piPermissionModeFromControls`. */
export function openCodePermissionModeForPi(mode: PiPermissionMode): AgentChatOpenCodePermissionMode {
  return mode === "default" ? "config-toml" : mode;
}

export function readUnifiedPermissionFromNativeControls(
  modelId: string,
  controls: NativeControlState,
): AgentChatPermissionMode {
  const provider = resolveChatRuntimeProvider(modelId);
  return summarizeNativeControls(provider, controls).permissionMode ?? "default";
}

export function defaultUnifiedPermissionForModel(modelId: string): AgentChatPermissionMode {
  const defaults = defaultNativeControls();
  return readUnifiedPermissionFromNativeControls(modelId, defaults);
}

export function cursorModeChoices(): string[] {
  return [...CURSOR_AVAILABLE_MODE_IDS];
}

export function cursorModeLabel(modeId: string): string {
  return formatCursorModeLabel(modeId);
}

export type CodexPermissionPreset = "default" | "edit" | "auto" | "plan" | "full-auto" | "config-toml" | "custom";

type CodexPolicyControls = Pick<NativeControlState, "codexApprovalPolicy" | "codexSandbox" | "codexConfigSource">;

const CODEX_PRESET_POLICIES: Record<
  Exclude<CodexPermissionPreset, "custom" | "config-toml">,
  Pick<CodexPolicyControls, "codexApprovalPolicy" | "codexSandbox">
> = {
  default: { codexApprovalPolicy: "on-request", codexSandbox: "workspace-write" },
  edit: { codexApprovalPolicy: "untrusted", codexSandbox: "workspace-write" },
  auto: { codexApprovalPolicy: "auto-review", codexSandbox: "workspace-write" },
  plan: { codexApprovalPolicy: "on-request", codexSandbox: "read-only" },
  "full-auto": { codexApprovalPolicy: "never", codexSandbox: "danger-full-access" },
};

export function codexPresetFromControls(controls: Partial<CodexPolicyControls>): CodexPermissionPreset {
  if (controls.codexConfigSource === "config-toml") return "config-toml";
  if (controls.codexApprovalPolicy === "untrusted" && controls.codexSandbox === "workspace-write") return "edit";
  if (controls.codexApprovalPolicy === "auto-review" && controls.codexSandbox === "workspace-write") return "auto";
  if (
    (controls.codexApprovalPolicy === "on-request" || controls.codexApprovalPolicy === "on-failure")
    && controls.codexSandbox === "workspace-write"
  ) return "default";
  if (
    (controls.codexApprovalPolicy === "on-request" || controls.codexApprovalPolicy === "untrusted")
    && controls.codexSandbox === "read-only"
  ) return "plan";
  if (controls.codexApprovalPolicy === "never" && controls.codexSandbox === "danger-full-access") return "full-auto";
  return "custom";
}

/** The three Codex fields a preset sets; Config keeps `current`'s policy for the way back. */
export function codexPolicyForPreset(
  preset: Exclude<CodexPermissionPreset, "custom">,
  current: Pick<CodexPolicyControls, "codexApprovalPolicy" | "codexSandbox">,
): CodexPolicyControls {
  if (preset === "config-toml") {
    const { codexApprovalPolicy, codexSandbox } = current;
    return { codexApprovalPolicy, codexSandbox, codexConfigSource: "config-toml" };
  }
  return { ...CODEX_PRESET_POLICIES[preset], codexConfigSource: "flags" };
}

export function applyCodexPresetToControls(
  preset: Exclude<CodexPermissionPreset, "custom">,
  current: NativeControlState,
): NativeControlState {
  return { ...current, ...codexPolicyForPreset(preset, current) };
}

/** The OpenCode word `provider` runs: Auto is the ACP agents' own, so OpenCode reads it as Edit. */
export function openCodeModeForProvider(
  provider: string | null | undefined,
  mode: AgentChatOpenCodePermissionMode,
): AgentChatOpenCodePermissionMode {
  return mode === "auto" && !offersAutoInOpenCodeWords(provider) ? "edit" : mode;
}

export const DROID_PERMISSION_OPTIONS = AGENT_CHAT_DROID_PERMISSION_MODE_OPTIONS;

export const MUSE_PERMISSION_OPTIONS: Array<{ value: AgentChatMusePermissionMode; label: string; detail: string }> =
  AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES.map((value) => ({ value, ...AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS[value] }));

export function claudeSelectionMode(controls: NativeControlState): AgentChatClaudePermissionMode {
  return controls.interactionMode === "plan" ? "plan" : controls.claudePermissionMode;
}

export function applyClaudePermissionSelection(
  mode: AgentChatClaudePermissionMode,
  current: NativeControlState,
): NativeControlState {
  if (mode === "plan") {
    return { ...current, interactionMode: "plan", claudePermissionMode: "plan" };
  }
  return { ...current, interactionMode: "default", claudePermissionMode: mode };
}
