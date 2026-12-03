// ---------------------------------------------------------------------------
// Permission ladder — one level, every provider.
// ---------------------------------------------------------------------------
//
// Each agent CLI names its autonomy differently: Claude has `plan` through
// `bypassPermissions`, Codex splits the question into an approval policy AND a
// sandbox, Droid counts from `read-only` to `agi`, OpenCode and ACP each have
// their own words. Switching model family therefore used to drop the user
// wherever that family's default happened to sit — you could be on the most
// permissive Claude mode, switch to Droid, and silently land on the most
// cautious one.
//
// This module states the one thing the user actually means — how much the agent
// may do without asking — as five ordered levels, and maps each level onto every
// provider's own vocabulary. Switching family keeps the level.
//
// Two rules keep it honest:
//   - A family that cannot express the exact level gets the NEAREST LOWER one.
//     Rounding up would hand an agent more freedom than the user chose.
//   - The user's exact per-family choice is remembered separately, so returning
//     to Droid restores `agi` even though the ladder itself only knows
//     "full-auto". The ladder decides what an UNVISITED family starts on.
//
// DELIBERATELY SEPARATE from ADE's generic `AgentChatPermissionMode` words
// (`plan | default | edit | full-auto`), which `ade --permission-mode` and the
// CLI launch path speak and which `droidPermissionModeFromLegacyPermissionMode`
// in types/chat.ts translates. In that vocabulary `edit` is the CAUTIOUS
// editing tier (Droid `auto-low`) by the owner's original intent. The two
// tables therefore look inverted on the middle rungs, and that is fine: the
// ladder reads and writes each family's CONCRETE mode on a model switch, the
// legacy converter maps a generic CLI word to a tier at launch, and no code
// path converts between them. Do not "reconcile" them — doing so would shift
// `ade --permission-mode edit` and every persisted session carrying it.

import type {
  AgentChatAcpPermissionMode,
  AgentChatClaudePermissionMode,
  AgentChatCodexApprovalPolicy,
  AgentChatCodexSandbox,
  AgentChatDevinPermissionMode,
  AgentChatDroidPermissionMode,
  AgentChatCopilotPermissionMode,
  AgentChatMusePermissionMode,
  AgentChatOpenCodePermissionMode,
} from "./types/chat";
import { ACP_PROVIDER_IDS } from "./acpProviderMetadata";
import { devinChatModeFromFields, devinTerminalModeFromFields } from "./modelPermissions";

/**
 * Ordered from most cautious to most autonomous. The order is the contract.
 * `auto` is a provider's own reviewer answering its requests: above `auto-edit`
 * because it also runs commands no person saw, below `full-auto` because it
 * still asks or refuses.
 */
export const PERMISSION_LEVELS = ["plan", "ask", "auto-edit", "auto", "full-auto"] as const;

export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export type PermissionLadderFamily =
  | "claude"
  | "codex"
  | "opencode"
  | "droid"
  | "copilot"
  | "acp"
  | "cursor"
  | "muse";

export function permissionLevelRank(level: PermissionLevel): number {
  return PERMISSION_LEVELS.indexOf(level);
}

export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return typeof value === "string" && (PERMISSION_LEVELS as readonly string[]).includes(value);
}

/**
 * What each family does at each level. A family that genuinely lacks a level
 * maps it to `null`, and `resolvePermissionLevel` then steps DOWN the ladder.
 */
const CLAUDE_BY_LEVEL: Record<PermissionLevel, AgentChatClaudePermissionMode> = {
  "plan": "plan",
  "ask": "default",
  "auto-edit": "acceptEdits",
  "auto": "auto",
  "full-auto": "bypassPermissions",
};

const CODEX_BY_LEVEL: Record<PermissionLevel, { approvalPolicy: AgentChatCodexApprovalPolicy; sandbox: AgentChatCodexSandbox } | null> = {
  "plan": { approvalPolicy: "untrusted", sandbox: "read-only" },
  "ask": { approvalPolicy: "on-request", sandbox: "workspace-write" },
  // Codex removed `on-failure`, the policy this rung used (see
  // `codexApprovalPolicy.ts`). `ask` is the nearest lower rung, and on Codex it
  // already lets the sandbox write in the workspace.
  "auto-edit": null,
  "auto": { approvalPolicy: "auto-review", sandbox: "workspace-write" },
  "full-auto": { approvalPolicy: "never", sandbox: "danger-full-access" },
};

const OPENCODE_BY_LEVEL: Record<PermissionLevel, AgentChatOpenCodePermissionMode | null> = {
  "plan": "plan",
  "ask": "edit",
  // OpenCode has no separate auto-edit tier and no reviewer; `edit` is the nearest lower rung.
  "auto-edit": null,
  "auto": null,
  "full-auto": "full-auto",
};

const DROID_BY_LEVEL: Record<PermissionLevel, AgentChatDroidPermissionMode | null> = {
  "plan": "read-only",
  "ask": "auto-low",
  "auto-edit": "auto-medium",
  // Droid has no reviewer.
  "auto": null,
  "full-auto": "auto-high",
};

const ACP_BY_LEVEL: Record<PermissionLevel, AgentChatAcpPermissionMode> = {
  "plan": "plan",
  "ask": "default",
  "auto-edit": "auto-edit",
  "auto": "auto",
  "full-auto": "yolo",
};

/**
 * Kimi has no accept-edits tier: its next mode up (`yolo`, DAEX's Auto) runs
 * commands unasked too, and its dialect refuses `auto-edit`. The rung steps
 * down to ask.
 */
const KIMI_ACP_BY_LEVEL: Record<PermissionLevel, AgentChatAcpPermissionMode | null> = {
  "plan": "plan",
  "ask": "default",
  "auto-edit": null,
  "auto": "auto",
  "full-auto": "yolo",
};

const CURSOR_BY_LEVEL: Record<PermissionLevel, string | null> = {
  "plan": "ask",
  "ask": "agent",
  // Cursor's `agent` covers asking, auto-editing and its own reviewer.
  "auto-edit": null,
  "auto": null,
  "full-auto": "full-auto",
};

/**
 * Muse's own approval modes. Plan has no Muse mode of its own: `denyUnmatched`
 * (read-only) plus ADE's plan-mode guidance is the plan rung.
 */
const MUSE_BY_LEVEL: Record<PermissionLevel, AgentChatMusePermissionMode> = {
  "plan": "denyUnmatched",
  "ask": "promptUnmatched",
  "auto-edit": "onRequest",
  "auto": "onRequest",
  "full-auto": "allowAll",
};

/**
 * Devin's own modes. Plan and Ask are both read-only; the ask-before-edits rung
 * is the terminal's `normal`, which a chat runs as Ask (`devinChatPermissionMode`).
 */
const DEVIN_BY_LEVEL: Record<PermissionLevel, AgentChatDevinPermissionMode> = {
  "plan": "plan",
  "ask": "normal",
  "auto-edit": "accept-edits",
  "auto": "smart",
  "full-auto": "bypass",
};

/** Copilot's own levels are the ladder's words; its reviewer is Assisted. */
const COPILOT_BY_LEVEL: Record<PermissionLevel, AgentChatCopilotPermissionMode> = {
  "plan": "plan",
  "ask": "ask",
  "auto-edit": "auto-edit",
  "auto": "assisted",
  "full-auto": "full-auto",
};

function permissionLevelForCopilot(mode: AgentChatCopilotPermissionMode | null | undefined): PermissionLevel {
  return mode === "assisted" ? "auto" : mode ?? "ask";
}

export function permissionLevelForDevin(mode: AgentChatDevinPermissionMode): PermissionLevel {
  switch (mode) {
    case "plan":
    case "ask":
      return "plan";
    case "normal": return "ask";
    case "accept-edits": return "auto-edit";
    case "smart": return "auto";
    case "bypass": return "full-auto";
  }
}

/** The level a given family's concrete mode represents. */
export function permissionLevelForClaude(mode: AgentChatClaudePermissionMode): PermissionLevel {
  switch (mode) {
    case "plan": return "plan";
    case "default": return "ask";
    case "acceptEdits": return "auto-edit";
    case "bypassPermissions": return "full-auto";
    case "auto": return "auto";
  }
}

export function permissionLevelForCodex(sandbox: AgentChatCodexSandbox, approvalPolicy: AgentChatCodexApprovalPolicy): PermissionLevel {
  // BOTH axes are required for full autonomy. Codex's approval policy and its
  // sandbox are independent controls, so "never ask" with `workspace-write` is
  // a user who still wants a sandbox. Treating that as `full-auto` would hand
  // Claude `bypassPermissions` on a family switch — unsandboxed, in a family
  // with no sandbox axis at all — which is exactly the rounding up this
  // module promises never to do.
  if (sandbox === "danger-full-access" && approvalPolicy === "never") return "full-auto";
  if (sandbox === "read-only" || approvalPolicy === "untrusted") return "plan";
  if (approvalPolicy === "never") return "auto-edit";
  if (approvalPolicy === "auto-review") return "auto";
  // `on-failure` too: a session that still stores it runs as `on-request`
  // (`codexApprovalPolicy.ts`), so reading it as auto-edit would hand a child
  // or a moved chat more than this session has.
  return "ask";
}

export function permissionLevelForOpenCode(mode: AgentChatOpenCodePermissionMode): PermissionLevel {
  if (mode === "plan") return "plan";
  // Only the ACP agents store it; OpenCode itself runs it as `edit`.
  if (mode === "auto") return "auto";
  if (mode === "full-auto") return "full-auto";
  // `config-toml` defers to the user's own file; treat it as the ask tier
  // rather than claiming a freedom the file may not grant.
  return "ask";
}

export function permissionLevelForDroid(mode: AgentChatDroidPermissionMode): PermissionLevel {
  switch (mode) {
    case "read-only": return "plan";
    case "auto-low": return "ask";
    case "auto-medium": return "auto-edit";
    case "auto-high": return "full-auto";
    case "agi": return "full-auto";
  }
}

export function permissionLevelForAcp(mode: AgentChatAcpPermissionMode): PermissionLevel {
  switch (mode) {
    case "plan": return "plan";
    case "default": return "ask";
    case "auto-edit": return "auto-edit";
    case "auto": return "auto";
    case "yolo": return "full-auto";
  }
}

export function permissionLevelForMuse(mode: AgentChatMusePermissionMode): PermissionLevel {
  switch (mode) {
    case "denyUnmatched": return "plan";
    case "promptUnmatched": return "ask";
    case "onRequest": return "auto-edit";
    case "allowAll": return "full-auto";
  }
}

/** The level a Cursor mode id represents, for carrying a level away from Cursor. */
export function permissionLevelForCursorMode(modeId: string | null | undefined): PermissionLevel {
  if (modeId === "ask") return "plan";
  if (modeId === "full-auto") return "full-auto";
  // Cursor's `agent` spans ask and auto-edit; the cautious rung is the honest
  // reading, because rounding up is what this module forbids.
  return "ask";
}

/** The concrete permission controls a chat surface holds for every family. */
export type PermissionLadderControls = {
  claudePermissionMode: AgentChatClaudePermissionMode;
  codexApprovalPolicy: AgentChatCodexApprovalPolicy;
  codexSandbox: AgentChatCodexSandbox;
  opencodePermissionMode: AgentChatOpenCodePermissionMode;
  droidPermissionMode: AgentChatDroidPermissionMode;
  cursorModeId: string | null | undefined;
  /** Optional so surfaces that never show Muse keep compiling; absent reads as Muse's default. */
  musePermissionMode?: AgentChatMusePermissionMode | null;
  copilotPermissionMode?: AgentChatCopilotPermissionMode | null;
};

/**
 * The level `family` currently sits on. ACP has no control of its own on a chat
 * surface: it rides the in-process mode the OpenCode control owns.
 */
export function permissionLevelForFamily(family: PermissionLadderFamily, controls: PermissionLadderControls): PermissionLevel {
  switch (family) {
    case "claude": return permissionLevelForClaude(controls.claudePermissionMode);
    case "codex": return permissionLevelForCodex(controls.codexSandbox, controls.codexApprovalPolicy);
    case "opencode":
    case "acp": return permissionLevelForOpenCode(controls.opencodePermissionMode);
    case "droid": return permissionLevelForDroid(controls.droidPermissionMode);
    case "copilot": return permissionLevelForCopilot(controls.copilotPermissionMode);
    case "cursor": return permissionLevelForCursorMode(controls.cursorModeId);
    case "muse": return permissionLevelForMuse(controls.musePermissionMode ?? "onRequest");
  }
}

/**
 * Step down from `level` until `table` can express it. Returns the exact level
 * when supported, otherwise the nearest lower one, and the most cautious rung
 * as the floor.
 */
function nearestSupported<T>(table: Record<PermissionLevel, T | null>, level: PermissionLevel): { level: PermissionLevel; value: T } {
  for (let rank = permissionLevelRank(level); rank >= 0; rank -= 1) {
    const candidate = PERMISSION_LEVELS[rank]!;
    const value = table[candidate];
    if (value !== null && value !== undefined) return { level: candidate, value };
  }
  // Every table defines "plan", so this is unreachable in practice; returning
  // the most cautious rung is still the right failure direction.
  return { level: "plan", value: table.plan as T };
}

/**
 * The OpenCode word an ACP agent's picker shows at `level`. OpenCode itself has
 * no reviewer, so its own table steps Auto down; the ACP agents have one.
 */
export function acpPickerModeForLevel(level: PermissionLevel): AgentChatOpenCodePermissionMode {
  return level === "auto" ? "auto" : nearestSupported(OPENCODE_BY_LEVEL, level).value;
}

export type ResolvedPermission = {
  /** The level actually applied, after any downgrade. */
  level: PermissionLevel;
  /** True when the family could not express the requested level. */
  downgraded: boolean;
  claudePermissionMode: AgentChatClaudePermissionMode;
  codexApprovalPolicy: AgentChatCodexApprovalPolicy;
  codexSandbox: AgentChatCodexSandbox;
  opencodePermissionMode: AgentChatOpenCodePermissionMode;
  droidPermissionMode: AgentChatDroidPermissionMode;
  acpPermissionMode: AgentChatAcpPermissionMode;
  cursorModeId: string;
  musePermissionMode: AgentChatMusePermissionMode;
};

/** Map one level onto every provider, applying the nearest-lower rule. */
export function resolvePermissionLevel(level: PermissionLevel, family?: PermissionLadderFamily): ResolvedPermission {
  const opencode = nearestSupported(OPENCODE_BY_LEVEL, level);
  const cursor = nearestSupported(CURSOR_BY_LEVEL, level);
  const codex = nearestSupported(CODEX_BY_LEVEL, level);
  const droid = nearestSupported(DROID_BY_LEVEL, level);

  // Only the family being switched TO can be downgraded; the other tables are
  // filled in for whatever the surface reads.
  const downgradable: Partial<Record<PermissionLadderFamily, { level: PermissionLevel }>> = { opencode, cursor, codex, droid };
  const appliedLevel = (family ? downgradable[family]?.level : undefined) ?? level;
  const downgraded = appliedLevel !== level;

  return {
    level: appliedLevel,
    downgraded,
    claudePermissionMode: CLAUDE_BY_LEVEL[level],
    codexApprovalPolicy: codex.value.approvalPolicy,
    codexSandbox: codex.value.sandbox,
    opencodePermissionMode: opencode.value,
    droidPermissionMode: droid.value,
    acpPermissionMode: ACP_BY_LEVEL[level],
    cursorModeId: cursor.value,
    musePermissionMode: MUSE_BY_LEVEL[level],
  };
}

// ---------------------------------------------------------------------------
// Parent ceiling — a spawned chat never runs with more freedom than its parent.
// ---------------------------------------------------------------------------
//
// An agent that may only ask before editing must not escape that by spawning a
// `full-auto` child, in any provider. The comparison runs on the ladder, so a
// Claude parent and a Codex child compare like for like. A field this module
// cannot read is resolved in the SAFE direction for its side: an unreadable
// parent counts as `ask` (it grants no extra headroom), an unreadable child
// counts as `full-auto` (so it is clamped to an explicit, known mode rather
// than left to a config file the ceiling cannot see).

/** Every field a session's permission posture can live in. */
export type SessionPermissionFields = {
  provider?: string | null;
  permissionMode?: string | null;
  claudePermissionMode?: AgentChatClaudePermissionMode | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
  codexSandbox?: AgentChatCodexSandbox | null;
  codexConfigSource?: string | null;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode | null;
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  copilotPermissionMode?: AgentChatCopilotPermissionMode | null;
  acpPermissionMode?: AgentChatAcpPermissionMode | null;
  devinPermissionMode?: AgentChatDevinPermissionMode | null;
  cursorModeId?: string | null;
  musePermissionMode?: AgentChatMusePermissionMode | null;
  interactionMode?: string | null;
};

/**
 * Every field that sets a chat's access, `provider` aside: what a caller
 * reads a chat's access from, and what a caller that set any of them chose.
 */
export const SESSION_PERMISSION_FIELDS = [
  "permissionMode", "interactionMode", "claudePermissionMode", "codexApprovalPolicy", "codexSandbox", "codexConfigSource",
  "opencodePermissionMode", "droidPermissionMode", "copilotPermissionMode", "acpPermissionMode", "devinPermissionMode",
  "musePermissionMode", "cursorModeId",
] as const satisfies ReadonlyArray<Exclude<keyof SessionPermissionFields, "provider">>;

const ACP_LADDER_PROVIDERS: ReadonlySet<string> = new Set(ACP_PROVIDER_IDS);

/** ADE's generic composer word, read as a level; null when it defers to a file. */
function levelForGenericMode(mode: string | null | undefined): PermissionLevel | null {
  switch (mode) {
    case "plan": return "plan";
    case "edit": return "auto-edit";
    case "auto": return "auto";
    case "full-auto": return "full-auto";
    case "config-toml": return null;
    default: return "ask";
  }
}

/**
 * The ladder level a session's fields grant. `unknown` is what an unreadable
 * posture counts as: callers pass `ask` for a parent and `full-auto` for a child.
 */
export function sessionPermissionLevel(
  fields: SessionPermissionFields,
  unknown: PermissionLevel,
  /** A tracked terminal's launch fields read as that terminal runs them (Devin's differ from its chat's). */
  options: { surface?: "chat" | "terminal" } = {},
): PermissionLevel {
  const provider = fields.provider ?? "";
  if (provider === "claude") {
    const stored = fields.claudePermissionMode
      ? permissionLevelForClaude(fields.claudePermissionMode)
      : levelForGenericMode(fields.permissionMode) ?? unknown;
    // Plan mode with ask-level access behind it is the plan rung. With more
    // behind it, leaving plan mode restores that access, so it reads as such.
    if (fields.interactionMode === "plan" && permissionLevelRank(stored) <= permissionLevelRank("ask")) return "plan";
    return stored;
  }
  if (provider === "codex") {
    if (fields.codexConfigSource === "config-toml") return unknown;
    if (fields.codexSandbox && fields.codexApprovalPolicy) {
      return permissionLevelForCodex(fields.codexSandbox, fields.codexApprovalPolicy);
    }
    return levelForGenericMode(fields.permissionMode) ?? unknown;
  }
  if (provider === "cursor") {
    const mode = fields.cursorModeId?.trim().toLowerCase();
    if (mode === "full-auto") return "full-auto";
    if (mode === "ask" || mode === "plan") return "plan";
    if (fields.permissionMode === "full-auto" && !mode) return "full-auto";
    if (fields.permissionMode === "plan" && !mode) return "plan";
    // Cursor's terminal has its own Auto (`--auto-review`); its chat's is Agent.
    if (fields.permissionMode === "auto" && options.surface === "terminal") return "auto";
    // `agent` reads as `ask` on both sides: it is what the ceiling writes for
    // `ask` (CURSOR_BY_LEVEL), so a clamped Cursor child must read back at the
    // level it was clamped to, or every later check would refuse it.
    return "ask";
  }
  if (provider === "droid") {
    return fields.droidPermissionMode ? permissionLevelForDroid(fields.droidPermissionMode) : unknown;
  }
  if (provider === "copilot") {
    return permissionLevelForCopilot(fields.copilotPermissionMode);
  }
  if (provider === "opencode") {
    if (!fields.opencodePermissionMode || fields.opencodePermissionMode === "config-toml") {
      return levelForGenericMode(fields.permissionMode) ?? unknown;
    }
    if (fields.opencodePermissionMode === "auto") return "ask";
    return permissionLevelForOpenCode(fields.opencodePermissionMode);
  }
  if (provider === "devin") {
    // The mode Devin runs, read in the runtime's own order (its own mode, the
    // ACP value, the generic word), so the level judged is the level run: a
    // chat's `default` runs as Code, not as an ask-first mode.
    if (options.surface === "terminal") {
      const mode = devinTerminalModeFromFields(fields);
      // No mode at all: the terminal runs Devin's own config, which ADE cannot read.
      return mode ? permissionLevelForDevin(mode) : unknown;
    }
    return permissionLevelForDevin(devinChatModeFromFields(fields));
  }
  if (ACP_LADDER_PROVIDERS.has(provider)) {
    return fields.acpPermissionMode
      ? permissionLevelForAcp(fields.acpPermissionMode)
      : levelForGenericMode(fields.permissionMode) ?? unknown;
  }
  if (provider === "muse") {
    const stored = fields.musePermissionMode
      ? permissionLevelForMuse(fields.musePermissionMode)
      : levelForGenericMode(fields.permissionMode) ?? unknown;
    // Plan mode is `denyUnmatched` plus guidance; plan mode on a looser mode
    // still restores that mode when the user leaves plan, so it reads as such.
    if (fields.interactionMode === "plan" && permissionLevelRank(stored) <= permissionLevelRank("ask")) return "plan";
    return stored;
  }
  if (provider === "pi") {
    // Pi reads `auto` like `default`: every workspace change is offered.
    if (fields.permissionMode === "auto") return "ask";
    return levelForGenericMode(fields.permissionMode ?? "default") ?? unknown;
  }
  return unknown;
}

/** DAEX's generic word for each level. */
export type GenericPermissionWord = "plan" | "default" | "edit" | "auto" | "full-auto";
export const GENERIC_BY_LEVEL: Record<PermissionLevel, GenericPermissionWord> = {
  "plan": "plan",
  "ask": "default",
  "auto-edit": "edit",
  "auto": "auto",
  "full-auto": "full-auto",
};

/** Concrete fields a ceiling writes; each is a value the provider accepts. */
export type PermissionFieldsPatch = {
  permissionMode?: GenericPermissionWord;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: "flags";
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  cursorModeId?: string;
  musePermissionMode?: AgentChatMusePermissionMode;
  interactionMode?: "plan" | "default";
};

/**
 * The ladder family whose missing rungs apply to `provider`, for the `family`
 * argument of `resolvePermissionLevel`. Undefined for a provider that can
 * express every level.
 */
export function downgradeFamilyForProvider(provider: string | null | undefined): PermissionLadderFamily | undefined {
  return provider === "opencode" || provider === "cursor" || provider === "codex" ? provider : undefined;
}

/**
 * The fields that put a `provider` session at exactly `level` (or the nearest
 * lower level it can express). Only the fields that provider reads are set.
 */
export function permissionFieldsForLevel(
  provider: string | null | undefined,
  level: PermissionLevel,
): PermissionFieldsPatch {
  const resolved = resolvePermissionLevel(level, downgradeFamilyForProvider(provider));
  switch (provider) {
    case "claude":
      // The generic word too: Claude's normalization rebuilds the access mode
      // from `permissionMode`, so a stale `full-auto` there would undo the clamp.
      return {
        claudePermissionMode: resolved.claudePermissionMode,
        interactionMode: level === "plan" ? "plan" : "default",
        permissionMode: GENERIC_BY_LEVEL[level],
      };
    case "codex":
      return { codexApprovalPolicy: resolved.codexApprovalPolicy, codexSandbox: resolved.codexSandbox, codexConfigSource: "flags" };
    case "cursor":
      return { cursorModeId: resolved.cursorModeId, permissionMode: GENERIC_BY_LEVEL[resolved.level] };
    case "droid":
      return { droidPermissionMode: resolved.droidPermissionMode, interactionMode: level === "plan" ? "plan" : "default" };
    case "copilot":
      return { copilotPermissionMode: COPILOT_BY_LEVEL[level] };
    case "opencode":
      return { opencodePermissionMode: resolved.opencodePermissionMode };
    case "muse":
      return { musePermissionMode: resolved.musePermissionMode, interactionMode: level === "plan" ? "plan" : "default" };
    case "pi":
      // Pi has no reviewer (it reads `auto` as ask first), so Auto is its edit tier.
      return { permissionMode: level === "auto" ? "edit" : GENERIC_BY_LEVEL[level] };
    case "devin":
      return { devinPermissionMode: DEVIN_BY_LEVEL[level], acpPermissionMode: resolved.acpPermissionMode };
    case "kimi":
      return { acpPermissionMode: nearestSupported(KIMI_ACP_BY_LEVEL, level).value, opencodePermissionMode: acpPickerModeForLevel(level) };
    default:
      return ACP_LADDER_PROVIDERS.has(provider ?? "")
        ? { acpPermissionMode: resolved.acpPermissionMode, opencodePermissionMode: acpPickerModeForLevel(level) }
        : { permissionMode: GENERIC_BY_LEVEL[level] };
  }
}

/**
 * A move onto another provider that names no permission fields (the fallback
 * chain, an agent, the CLI) runs at most at the level the chat has now. Each
 * provider keeps its own fields across a switch, so without this a chain that
 * moved back to Codex ran with the full access set there before, after the
 * person had lowered the chat on Claude. Fields at or below the level are kept,
 * so a return restores the person's own pick there. Kimi has no auto-edit
 * mode (its dialect refuses one): an auto-edit carried from another ACP agent
 * runs as Kimi's ask mode, the same fail-closed mapping as the generic word.
 * `session.provider` is the provider the chat moves to.
 */
export function capPermissionsForProviderSwitch(session: SessionPermissionFields, previousProvider: string): void {
  const current = sessionPermissionLevel({ ...session, provider: previousProvider }, "ask");
  const carried = sessionPermissionLevel(session, "full-auto");
  if (permissionLevelRank(carried) > permissionLevelRank(current)) {
    Object.assign(session, permissionFieldsForLevel(session.provider, current));
  }
  if (session.provider === "kimi" && session.acpPermissionMode === "auto-edit") {
    session.acpPermissionMode = "default";
  }
}

/**
 * The level a chat may give the chats it starts. The same as its own, except
 * where its everyday mode already has a reviewer that the ladder rounds down:
 * Cursor's Agent and Muse's Auto. Those may start Auto chats, or their workers
 * stop on prompts nobody sees. Only for a chat a person started: an agent's
 * child at `ask` runs Cursor's Agent too, and must not climb back to Auto.
 */
export function sessionGrantLevel(fields: SessionPermissionFields, startedByPerson: boolean): PermissionLevel {
  const level = sessionPermissionLevel(fields, "ask");
  if (!startedByPerson || fields.interactionMode === "plan") return level;
  const ownReviewer = fields.provider === "cursor" ? level === "ask"
    : fields.provider === "muse" && (fields.musePermissionMode ?? "onRequest") === "onRequest" && level === "auto-edit";
  return ownReviewer ? "auto" : level;
}

/** Human label for a ladder level, for notices and errors. */
export function permissionLevelLabel(level: PermissionLevel): string {
  switch (level) {
    case "plan": return "plan only";
    case "ask": return "ask before changes";
    case "auto-edit": return "auto-accept edits";
    case "auto": return "auto";
    case "full-auto": return "full auto";
  }
}

/**
 * The clamp a ceiling puts on a session: null when `fields` already sit at or
 * below `ceiling`, otherwise the level asked for and the fields that bring the
 * session down to the ceiling in its own provider's vocabulary.
 */
export function permissionCeilingClamp(
  fields: SessionPermissionFields,
  ceiling: PermissionLevel,
): { requested: PermissionLevel; level: PermissionLevel; patch: PermissionFieldsPatch } | null {
  const requested = sessionPermissionLevel(fields, "full-auto");
  if (permissionLevelRank(requested) <= permissionLevelRank(ceiling)) return null;
  return { requested, level: ceiling, patch: permissionFieldsForLevel(fields.provider, ceiling) };
}

/** The provider's own modes a tracked CLI launch carries beside the generic word. */
export type CliNativePermissionModes = {
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  musePermissionMode?: AgentChatMusePermissionMode | null;
  /** Devin's terminal mode. */
  devinPermissionMode?: AgentChatDevinPermissionMode | null;
};

/**
 * An agent's CLI launch modes capped at `ceiling`, the rule
 * `clampGenericPermissionMode` applies to the word: a mode above the ceiling
 * becomes its provider's mode for the ceiling, one at or under it stays, and
 * an absent one stays absent. These modes win over the word when the CLI
 * starts (`buildTrackedCliLaunchCommand`), so capping the word alone is not enough.
 */
export function clampCliNativePermissionModes(
  modes: CliNativePermissionModes,
  ceiling: PermissionLevel,
): CliNativePermissionModes {
  const above = (level: PermissionLevel) => permissionLevelRank(level) > permissionLevelRank(ceiling);
  const clamped: CliNativePermissionModes = {};
  const { droidPermissionMode: droid, musePermissionMode: muse, devinPermissionMode: devin } = modes;
  if (droid) clamped.droidPermissionMode = above(permissionLevelForDroid(droid)) ? nearestSupported(DROID_BY_LEVEL, ceiling).value : droid;
  if (muse) clamped.musePermissionMode = above(permissionLevelForMuse(muse)) ? MUSE_BY_LEVEL[ceiling] : muse;
  if (devin) clamped.devinPermissionMode = above(permissionLevelForDevin(devin)) ? DEVIN_BY_LEVEL[ceiling] : devin;
  return clamped;
}

/** A permission level from untrusted JSON (a wire claim, a state file), or null. */
export function readPermissionLevel(value: unknown): PermissionLevel | null {
  return typeof value === "string" && (PERMISSION_LEVELS as readonly string[]).includes(value)
    ? value as PermissionLevel
    : null;
}

/** The more cautious of two optional ceilings; null when neither applies. */
export function lowerPermissionCeiling(
  a: PermissionLevel | null,
  b: PermissionLevel | null,
): PermissionLevel | null {
  if (!a) return b;
  if (!b) return a;
  return permissionLevelRank(a) <= permissionLevelRank(b) ? a : b;
}

/**
 * ADE's generic launch word (`ade --permission-mode`, CLI child spawns) capped
 * at `ceiling`: unchanged when it already fits, otherwise the generic word for
 * the ceiling. A word that defers to a config file counts as above any ceiling.
 */
export function clampGenericPermissionMode<T extends string>(
  mode: T | null | undefined,
  ceiling: PermissionLevel,
): T | GenericPermissionWord | null | undefined {
  const level = levelForGenericMode(mode ?? "default") ?? "full-auto";
  return permissionLevelRank(level) <= permissionLevelRank(ceiling) ? mode : GENERIC_BY_LEVEL[ceiling];
}

const CURSOR_MODE_IDS: ReadonlySet<string> = new Set(["agent", "default", "ask", "plan", "full-auto"]);

/**
 * Whether the session carries the field its provider's runtime picks its mode
 * from. Where it does not (a session from an older brain, a mode left to a
 * config file), the ladder would read a default `ask` the chat may not run.
 */
export function runtimePermissionFieldsPresent(session: SessionPermissionFields): boolean {
  switch (session.provider) {
    case "claude": return Boolean(session.claudePermissionMode);
    case "codex": return Boolean(session.codexSandbox && session.codexApprovalPolicy);
    case "cursor": {
      // With no mode of its own, Cursor reads the generic word, else the OpenCode one.
      const mode = session.cursorModeId?.trim().toLowerCase();
      return mode ? CURSOR_MODE_IDS.has(mode) : session.permissionMode != null;
    }
    case "droid": return Boolean(session.droidPermissionMode);
    case "copilot": return Boolean(session.copilotPermissionMode);
    case "opencode": return Boolean(session.opencodePermissionMode) && session.opencodePermissionMode !== "config-toml";
    case "muse": return Boolean(session.musePermissionMode);
    case "pi": return session.permissionMode != null;
    case "devin": return Boolean(session.devinPermissionMode || session.acpPermissionMode || session.permissionMode);
    default:
      // ACP chats: their own mode, else the generic word. Kimi runs `edit` as
      // its default mode, which the ladder would read as auto-edit.
      if (session.acpPermissionMode) return true;
      return session.permissionMode != null && !(session.provider === "kimi" && session.permissionMode === "edit");
  }
}

/**
 * The access a new chat really runs with, read from its native permission
 * fields by the same ladder the permission ceiling uses. "unknown" when the
 * answer depends on something DAEX cannot read (a Codex config.toml, an
 * OpenCode config, Droid's settings, a provider the ladder does not know) or
 * the session lacks the field its runtime reads.
 */
export function spawnedChatAccess(session: SessionPermissionFields): PermissionLevel | "unknown" {
  if (!runtimePermissionFieldsPresent(session)) return "unknown";
  const level = sessionPermissionLevel(session, "plan");
  return level === sessionPermissionLevel(session, "full-auto") ? level : "unknown";
}
