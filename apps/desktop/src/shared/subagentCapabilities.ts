import type { AgentChatProvider } from "./types/chat";
import { mapProviderProfiles, type ProviderChatProfile, type ProviderId } from "./providerCapabilities";

/**
 * Per-runtime subagent capability descriptor.
 *
 * ADE's Work-tab subagent system is built on a shared event vocabulary
 * (`subagent_started/progress/result`, `teammate.idle`, `task.completed`) and a
 * shared snapshot builder, but each chat runtime exposes a *different* amount of
 * subagent detail. Codex (app-server) can hand back a full child-thread
 * transcript; OpenCode child sessions are real sessions so their messages are
 * fetchable; Claude persists per-subagent JSONL the SDK can read; Cursor only
 * surfaces a delegation lifecycle with no child transcript; Droid only spawns
 * workers in AGI orchestrator mode.
 *
 * Rather than scattering `provider === "codex"` checks across the service and
 * the renderer, every provider declares what it can do in its profile's
 * `subagents` row (`shared/providerCapabilities.ts`), and both the transcript
 * dispatch and the UI branch on the view of it below. The key
 * rule: only runtimes with `canViewFullTranscript` get Codex's
 * "click a subagent → its transcript replaces the main chat" takeover; everyone
 * else shows whatever they *do* emit in the inline details drawer.
 */
export type SubagentStatField =
  | "tokens"
  | "toolUses"
  | "durationMs"
  | "model"
  | "reasoningEffort"
  | "role"
  | "cost"
  | "diffSummary"
  | "exitCode";

export type SubagentKind =
  | "subagent"
  | "background"
  | "local_workflow"
  | "cron"
  | "teammate"
  | "other";

export type SubagentCapability = {
  /** Runtime emits subagent lifecycle events we can list in the panel. */
  canList: boolean;
  /**
   * A real per-subagent transcript can be pulled → enable the click-to-takeover
   * that replaces the main chat with the subagent's own transcript. When false,
   * clicking a subagent opens the inline details drawer instead.
   */
  canViewFullTranscript: boolean;
  /** Which drawer stat fields this runtime can realistically populate. */
  statsFields: SubagentStatField[];
  /** Distinct subagent kinds this runtime emits (drives consolidation + badges). */
  kinds: SubagentKind[];
  /** Runtime exposes rich per-agent metadata (model / reasoning effort / role). */
  hasRichMetadata: boolean;
  /**
   * A subagent can be sent a message (`chat.messageSubagent`): the composer
   * in its transcript view writes to the subagent instead of staying locked.
   */
  canMessage?: boolean;
};

/**
 * Keys with a subagent row: every profile provider, plus the legacy
 * `lmstudio` key, which has no subagent story.
 */
export type SubagentRuntimeKey = ProviderId | "lmstudio";

export const NO_SUBAGENT_CAPABILITY: SubagentCapability = {
  canList: false,
  canViewFullTranscript: false,
  statsFields: [],
  kinds: [],
  hasRichMetadata: false,
};

/** The descriptor a profile's `subagents` row stands for. */
function subagentCapabilityOf(row: ProviderChatProfile["subagents"]): SubagentCapability {
  if (row.level === "none") return NO_SUBAGENT_CAPABILITY;
  return {
    canList: row.canList,
    canViewFullTranscript: row.canViewFullTranscript,
    statsFields: row.statsFields,
    kinds: row.kinds,
    hasRichMetadata: row.hasRichMetadata,
    ...(row.canMessage ? { canMessage: true } : {}),
  };
}

/**
 * A view of the provider profiles' `subagents` rows
 * (`shared/providerCapabilities.ts`, where each provider's mechanism and gap
 * are written down). Every provider has a row: Copilot, Grok and Antigravity
 * list the subagent events their adapters emit; Pi, Qwen, Kimi and Devin have
 * none.
 */
export const SUBAGENT_CAPABILITIES: Readonly<Record<SubagentRuntimeKey, SubagentCapability>> = {
  ...mapProviderProfiles((profile) => subagentCapabilityOf(profile.chat.subagents)),
  lmstudio: NO_SUBAGENT_CAPABILITY,
};

/**
 * Resolve the subagent capability for a session. Prefers the persisted
 * provider, which names the agent (an ACP chat's runtime kind is `acp` for all
 * five ACP providers); falls back to the live runtime kind for a provider id
 * with no row. Unknown keys get the no-op descriptor.
 */
export function resolveSubagentCapability(
  provider: AgentChatProvider | null | undefined,
  runtimeKind?: string | null,
): SubagentCapability {
  for (const key of [provider, runtimeKind]) {
    if (key && Object.prototype.hasOwnProperty.call(SUBAGENT_CAPABILITIES, key)) {
      return SUBAGENT_CAPABILITIES[key as SubagentRuntimeKey];
    }
  }
  return NO_SUBAGENT_CAPABILITY;
}

/**
 * Runtimes that cannot stop an individual piece of background work at all.
 *
 * A Codex chat has no per-subagent stop, so a settle teardown reports its
 * leftover work as `no_stop_control` rather than as a stop that failed — a
 * different fact, and the reason the residue reason field exists. Declared
 * here with the other per-runtime facts rather than as a `provider === "codex"`
 * check inside the teardown, which is what this module exists to prevent.
 */
export const PROVIDERS_WITHOUT_BACKGROUND_STOP_CONTROL: ReadonlySet<string> = new Set(["codex"]);
