// ---------------------------------------------------------------------------
// Agent chat types
// ---------------------------------------------------------------------------

/** ACP's `ToolKind` (agentclientprotocol.com, tool calls). */
export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

import type { CodexAccessProgram, CodexDaybreakAvailability } from "../codexDaybreak";
import type { HarnessPreset } from "../harnessPresets";
import type { CodexVoicePreferences } from "../codexVoice";
import type { ModelManifest } from "../modelManifest";
import type { OpenCodeFastRoutes } from "../modelRegistry";
import type { AdeCardPayload } from "../adeCard";
import type { ChatErrorPresentation } from "../chatErrorPresentation";
import type { ChatThreadComment, ChatThreadCommentSelection } from "../threadComments";
import type { ClaudePromptCache } from "../claudePromptCache";
import type { ClaudePluginUiSnapshot } from "../claudePluginUi";
import type { CopilotShellAuthPrompt } from "../copilotShellAuth";
import type { SessionActivePrWatch } from "../prWatch";
import type { AgentChatFallbackChain, AgentChatFallbackChainState, AgentChatPortableFallbackPlace } from "../chatFallbackChain";
import type { ModelId, UpdateChatContinueHold } from "./core";
import type { CtoCapabilityMode } from "./cto";
import type { FileDiff } from "./git";
import type { LaneGitHubIssue, LaneLinearIssue, SessionLinearIssueLink } from "./lanes";
import type { LaneJiraIssue } from "./jira";
import type { AdeRecoveryErrorCode } from "./recovery";
import type { SessionBackgroundWork } from "../sessionCanonicalState";
import type { RuntimeProcessSummary, SessionActivityReport } from "./sessions";
import type { SubagentCapability } from "../subagentCapabilities";
import type { ChatGoal } from "../chatGoals";
import { providerDisplayLabel } from "../pendingInputLabels";
import {
  PROFILE_PROVIDER_IDS,
  PROVIDER_PROFILES,
  chatProfileFor,
  isProfileProvider,
  isSupported,
  mapProviderProfiles,
  type ProviderId,
} from "../providerCapabilities";
import type { AgentChatStopMode as CanonicalAgentChatStopMode } from "../chatStopModes";
import type { ClaudeContextCategoryKind } from "../claudeContextUsage";
export type { AgentChatClaudeUsageArgs, ClaudeUsageReport } from "../claudeUsageReport";
import type { AiSettingsStatus, CursorCloudServiceTier, ProjectConfigSnapshot } from "./config";
import type { ExternalSessionProvider } from "./externalSessions";
import { BRAND } from "../brand";
import type { SessionToolUse } from "../sessionToolUse";

/** Plain-language causes the interrupted-turn card renders verbatim. */
export const CHAT_STOP_REASON_BRAIN_RESTARTED = `the ${BRAND.NAME} brain restarted`;
export const CHAT_STOP_REASON_FOREIGN_BRAIN = `another ${BRAND.NAME} brain took over this chat`;
/** The same two causes as stored before the rename; readers compare both. */
export const LEGACY_CHAT_STOP_REASON_BRAIN_RESTARTED = `the ${BRAND.FORMER_NAME} brain restarted`;
export const LEGACY_CHAT_STOP_REASON_FOREIGN_BRAIN = `another ${BRAND.FORMER_NAME} brain took over this chat`;
export const CHAT_STOP_REASON_RUNTIME_EXITED = "the runtime process exited";
export const CHAT_STOP_REASON_PROVIDER_ENDED_TURN = "the provider ended the turn";
/** A workflow reached its end with agent rows still open — nothing crashed. */
export const CHAT_STOP_REASON_WORKFLOW_ENDED = "the workflow ended";
export const CHAT_STOP_REASON_CHAT_HANDED_OFF = "this chat was handed off to another model";

/** The model Claude Code stamps on the messages it fabricates client-side (errors, refused images). Not a real model. */
export const CLAUDE_SYNTHETIC_MODEL = "<synthetic>";

/**
 * Who ended an agent's work, for the one card that has to say it out loud.
 *
 * The stopped-subagent card used to read "N agents stopped when you
 * interrupted" for every `stopped` status, which made an ADE restart and a
 * second brain taking the chat over both read as the user's own doing. Only
 * `user` earns that sentence now.
 *
 * - `user`          — someone pressed Stop on this turn.
 * - `system`        — ADE itself ended it: a brain restart, a runtime teardown.
 * - `foreign-brain` — another ADE brain on this ADE home claimed the chat.
 * - `provider`      — the model runtime ended the turn under the agent.
 * - `unknown`       — an event from a build or client that did not say.
 */
export type AgentChatStopSource =
  | "user"
  | "system"
  | "foreign-brain"
  | "provider"
  | "unknown";

export type AgentChatProvider =
  | "codex"
  | "claude"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity"
  | (string & {});

/** Providers that can own persistent Work chats (some do not have a CLI). */
export const CHAT_PROVIDER_IDS = [
  "claude",
  "codex",
  "cursor",
  "droid",
  "opencode",
  "pi",
  "muse",
  "qwen",
  "kimi",
  "grok",
  "copilot",
  "devin",
  "antigravity",
] as const;
export type ChatProviderId = (typeof CHAT_PROVIDER_IDS)[number];

/**
 * Providers ADE drives over the Agent Client Protocol. They share one host and
 * one session-config shape, so surfaces branch on this list instead of naming
 * the four providers again.
 */
export const ACP_CHAT_PROVIDERS = ["qwen", "kimi", "grok", "devin", "antigravity"] as const;
export type AcpChatProvider = (typeof ACP_CHAT_PROVIDERS)[number];

/**
 * What kind of credential paid for a turn. A router prices a subscription turn
 * against plan headroom, an API-key turn in dollars, and a local turn at zero.
 */
export type AgentChatUsageAccountKind = "subscription" | "api_key" | "local" | "unknown";

/**
 * The login, key, or endpoint that ran a turn. Every field except `provider`
 * and `kind` is optional: a runtime fills what it can read and leaves the rest
 * out rather than guessing. Never carries a secret.
 */
export type AgentChatUsageAccount = {
  /** ADE provider that ran the turn (`claude`, `codex`, `opencode`, `pi`, `grok`, ...). */
  provider: string;
  kind: AgentChatUsageAccountKind;
  /**
   * Upstream model vendor behind a multi-vendor harness, for example
   * `anthropic`, `deepseek`, `openai-codex`, or `lmstudio` under OpenCode or Pi.
   */
  upstream?: string | null;
  /** ADE provider-instance id (the multi-account Claude/Codex logins). */
  instanceId?: string | null;
  email?: string | null;
  /** Provider-side account or org id (ChatGPT account id, Factory org id). */
  accountId?: string | null;
  /** The name the user gave this login (an OpenCode account's label). */
  label?: string | null;
  /** Base URL for a local model server (LM Studio, Ollama). */
  endpoint?: string | null;
  plan?: string | null;
  /**
   * Set when the turn ran on this provider's harness but was paid somewhere
   * else, so it must not count against the provider's plan window: a keyed
   * preset, a redirected endpoint (`ANTHROPIC_BASE_URL`), or a cloud route
   * (Bedrock, Vertex). `upstream` still names the model vendor.
   */
  routedAway?: "preset" | "endpoint" | "cloud" | null;
};

/**
 * How a usage figure was obtained. `measured` comes straight from the
 * provider's own counters for this turn; `derived` is computed from measured
 * parts (a context size from the last request's input side, a turn total summed
 * from per-step counts, a figure read back from the provider's local history
 * after the turn); `estimated` is a heuristic (list-price cost, an inferred
 * compaction, a request count against a published limit).
 */
export type AgentChatUsageConfidence = "measured" | "derived" | "estimated";

/** Token split carried by subagent progress and result events. */
export type AgentChatSubagentTokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  usageConfidence?: AgentChatUsageConfidence;
};

/** Usage carried by subagent progress and result events and by the subagent list. */
export type AgentChatSubagentUsage = {
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
  /** USD cost, when the runtime reports a per-subagent figure (OpenCode). */
  costUsd?: number;
} & AgentChatSubagentTokenUsage;

/**
 * A helper agent's usage that the provider's own ledger reported after the
 * turn (a Copilot subagent row, a Qwen memory extractor). It rides on `done`
 * instead of a subagent event, because a subagent event draws a card and this
 * is usage, not work the user watched.
 */
export type AgentChatDoneSubagentUsage = AgentChatSubagentTokenUsage & {
  agentId: string;
  label?: string | null;
  model?: string | null;
  parentToolUseId?: string | null;
};

/**
 * A charge in the plan's own unit: Copilot premium requests (`amount` = the
 * request multiplier) and AI units, Cursor request cost, Factory credits.
 */
export type AgentChatPlanUsageUnit = "premium_request" | "nano_aiu" | "cursor_request" | "factory_credit";
export type AgentChatPlanUsage = { unit: AgentChatPlanUsageUnit; amount: number };

/** Providers whose compactions ADE records. */
export type AgentChatCompactProvider = "claude" | "codex" | "opencode" | "cursor" | "droid" | "copilot" | "pi" | "muse" | AcpChatProvider;

/**
 * `provider` means the runtime reported the compaction itself. `inferred`
 * means ADE saw the context occupancy drop sharply inside one session with no
 * provider signal (ACP agents that compact silently).
 */
export type AgentChatCompactDetection = "provider" | "inferred";

export function isAcpChatProvider(
  provider: AgentChatProvider | string | null | undefined,
): provider is AcpChatProvider {
  return provider != null && (ACP_CHAT_PROVIDERS as readonly string[]).includes(provider);
}

/** A completed model/provider transition recorded on a chat session. */
export type AgentChatModelHandoff = {
  fromProvider: AgentChatProvider;
  toProvider: AgentChatProvider;
  fromModelId?: ModelId;
  toModelId?: ModelId;
};

export type AgentChatSessionStatus = "active" | "idle" | "ended";
export type AgentChatSessionProfile = "light" | "workflow";

export type DelegationMode = "exclusive" | "bounded_parallel" | "recovery";

export type DelegationIntent =
  | "planner"
  | "implementation"
  | "validation"
  | "specialist"
  | "subagent"
  | "parallel_subtasks"
  | "recovery";

export type DelegationScope = {
  kind: "phase" | "step" | "worker" | "batch";
  key: string;
  label?: string | null;
};

export type DelegationContractStatus =
  | "launching"
  | "active"
  | "completed"
  | "failed"
  | "launch_failed"
  | "recovering"
  | "blocked"
  | "canceled";

export type DelegationLaunchState =
  | "awaiting_context"
  | "fetching_context"
  | "awaiting_worker_launch"
  | "launching_worker"
  | "waiting_on_worker"
  | "recovering"
  | "completed"
  | "blocked";

export type CoordinatorCapability =
  | "observe"
  | "fetch_project_context"
  | "spawn_top_level_worker"
  | "spawn_nested_worker"
  | "spawn_parallel_workers"
  | "read_repo"
  | "message_workers"
  | "ask_user"
  | "run_control"
  | "update_state";

export type DelegationFailureCategory =
  | "run_context_bug"
  | "provider_unreachable"
  | "permission_denied"
  | "tool_schema_error"
  | "native_tool_violation"
  | "unknown";

export type DelegationContract = {
  schemaVersion: 1;
  contractId: string;
  runId: string;
  ownerKind: "coordinator";
  workerIntent: DelegationIntent;
  mode: DelegationMode;
  scope: DelegationScope;
  phaseKey: string | null;
  status: DelegationContractStatus;
  launchState: DelegationLaunchState | null;
  activeWorkerIds: string[];
  coordinatorCapabilities: CoordinatorCapability[];
  launchPolicy: {
    maxLaunchAttempts: number;
  };
  failurePolicy: {
    retryLimit: number;
    escalation: "intervention" | "retry" | "stop";
  };
  batchId?: string | null;
  parentContractId?: string | null;
  failure?: {
    category: DelegationFailureCategory;
    message: string;
    retryAfterMs?: number | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatSurfaceMode = "standard" | "resolver";
export type ChatSurfaceProfile = "standard" | "persistent_identity";

export type ChatSurfaceChipTone = "accent" | "success" | "warning" | "danger" | "info" | "muted";

export type OperatorNavigationSurface = "work" | "lanes" | "cto";

export type OperatorNavigationSuggestion = {
  surface: OperatorNavigationSurface;
  label: string;
  href: string;
  laneId?: string | null;
  sessionId?: string | null;
};

export type ChatSurfaceChip = {
  label: string;
  tone?: ChatSurfaceChipTone;
};

export type ChatSurfacePresentation = {
  mode: ChatSurfaceMode;
  profile?: ChatSurfaceProfile;
  title?: string | null;
  subtitle?: string | null;
  accentColor?: string | null;
  assistantLabel?: string | null;
  messagePlaceholder?: string | null;
  chips?: ChatSurfaceChip[];
  showMcpStatus?: boolean;
};

export type AgentChatApprovalDecision = "accept" | "accept_for_session" | "decline" | "cancel";
export type AgentChatClaudePermissionMode = "default" | "auto" | "plan" | "acceptEdits" | "bypassPermissions";
export const AGENT_CHAT_CLAUDE_PERMISSION_MODE_VALUES = [
  "default", "auto", "plan", "acceptEdits", "bypassPermissions",
] as const satisfies readonly AgentChatClaudePermissionMode[];
export type AgentChatClaudeOutputStyleSource = "builtin" | "user" | "project" | "plugin";
export type AgentChatClaudeOutputStyle = {
  name: string;
  description?: string;
  source: AgentChatClaudeOutputStyleSource;
  filePath?: string;
  pluginPath?: string;
};
export type AgentChatClaudePlugin = {
  name: string;
  path: string;
  source: "local";
  description?: string;
  version?: string;
  /** True when the plugin has a hooks module: a mod, which may draw in the chat. */
  isMod?: boolean;
};
export type AgentChatClaudePluginsArgs = {
  sessionId?: string;
  laneId?: string;
};
export type AgentChatCodexPluginOrigin = "bundled" | "local" | "remote";
export type AgentChatCodexPlugin = {
  id: string;
  name: string;
  enabled: boolean;
  installed: boolean;
  origin: AgentChatCodexPluginOrigin;
  marketplaceName?: string;
};
export type AgentChatCodexPluginsArgs = {
  sessionId?: string;
  laneId?: string;
};
/**
 * One hook Codex loaded (app-server `hooks/list`, 0.172), read-only: what it
 * runs on, where it came from, and whether Codex trusts and runs it.
 */
export type AgentChatCodexHook = {
  key: string;
  eventName: string;
  /** `command`, `mcpTool`, `prompt` or `agent`. */
  handlerType: string;
  /** The command, or `server/tool`, when the handler names one. */
  detail: string | null;
  matcher: string | null;
  /** `user`, `project`, `plugin`, `mdm`, … */
  source: string;
  sourcePath: string;
  enabled: boolean;
  /** `managed`, `trusted`, `untrusted` or `modified`. */
  trustStatus: string;
};
export type AgentChatReloadClaudePluginsArgs = {
  sessionId: string;
};
export type AgentChatReloadClaudePluginsResult = {
  plugins: AgentChatClaudePlugin[];
  commands: Array<{ name: string; description?: string }>;
  agents: Array<{ name: string; description?: string }>;
  errorCount: number;
};
/**
 * `auto-review` is DAEX's own value for Codex's Auto: `on-request` with Codex's
 * reviewer answering the requests (`approvals_reviewer = "auto_review"`). One
 * value, so every copy of a chat's policy carries the reviewer with it; it is
 * split where it reaches Codex (`codexApprovalPolicy.ts`).
 */
export type AgentChatCodexApprovalPolicy = "untrusted" | "on-request" | "on-failure" | "auto-review" | "never";
export type AgentChatCodexSandbox = "read-only" | "workspace-write" | "danger-full-access";
export type AgentChatCodexConfigSource = "flags" | "config-toml";
export type AgentChatCodexCollaborationMode = "default" | "plan";
/**
 * OpenCode's words, shared by the ACP agents. `auto` is theirs alone
 * (`offersAutoInOpenCodeWords`); OpenCode has no reviewer and runs it as `edit`.
 */
export type AgentChatOpenCodePermissionMode = "plan" | "edit" | "auto" | "full-auto" | "config-toml";
export const AGENT_CHAT_OPENCODE_PERMISSION_MODE_VALUES = [
  "plan", "edit", "auto", "full-auto", "config-toml",
] as const satisfies readonly AgentChatOpenCodePermissionMode[];
export type AgentChatDroidPermissionMode = "read-only" | "auto-low" | "auto-medium" | "auto-high" | "agi";
/** GitHub Copilot SDK approval level. Missing values are treated as `ask`. */
export type AgentChatCopilotPermissionMode = "plan" | "ask" | "assisted" | "auto-edit" | "full-auto";
export const AGENT_CHAT_COPILOT_PERMISSION_MODE_VALUES = [
  "plan", "ask", "assisted", "auto-edit", "full-auto",
] as const satisfies readonly AgentChatCopilotPermissionMode[];
export type AgentChatCopilotContextTier = "default" | "long_context";
export const AGENT_CHAT_COPILOT_CONTEXT_TIER_VALUES = [
  "default", "long_context",
] as const satisfies readonly AgentChatCopilotContextTier[];
/** Copilot Fusion's quality tiers (`github.capi.fusionTier`). High and Max depend on the Copilot plan. */
export type AgentChatCopilotFusionTier = "standard" | "high" | "max";
/**
 * Copilot's Auto profile: a Fusion tier, or Intelligence (an Auto preference
 * that is not a Fusion tier). Saved `balance`/`efficiency` and the runtime's
 * `hydrafusion`/`hydrafusion-max` normalize here (`shared/copilotAutoTier.ts`).
 */
export type AgentChatCopilotAutoTier = AgentChatCopilotFusionTier | "intelligence";
/** One Auto profile as the account's Copilot reports it (`auto.tiers[]`). */
export type AgentChatCopilotAutoTierOption = {
  tier: AgentChatCopilotAutoTier;
  label: string;
  description?: string;
  /** False when Copilot lists the tier but refuses it for this account. */
  enabled: boolean;
  /** Copilot's reason when `enabled` is false. */
  reason?: string;
  /** High and Max run several passes, each a billed model request. */
  multiPass: boolean;
};
/**
 * Muse Code's own approval modes (MSP `ApprovalMode`), most cautious first. The
 * value is sent verbatim as `approvalMode` on `session/start` and
 * `session/setApprovalMode`; Muse defines each mode, ADE only selects one.
 */
export type AgentChatMusePermissionMode = "denyUnmatched" | "promptUnmatched" | "onRequest" | "allowAll";
export const AGENT_CHAT_MUSE_PERMISSION_MODE_VALUES = [
  "denyUnmatched",
  "promptUnmatched",
  "onRequest",
  "allowAll",
] as const satisfies readonly AgentChatMusePermissionMode[];
export const DEFAULT_MUSE_PERMISSION_MODE: AgentChatMusePermissionMode = "onRequest";

/** Shared copy for every Muse permission picker (chat, handoff, and CLI launch). */
export const AGENT_CHAT_MUSE_PERMISSION_MODE_DETAILS: Record<
  AgentChatMusePermissionMode,
  { label: string; detail: string }
> = {
  denyUnmatched: { label: "Read-only", detail: "Muse refuses any tool call its rules do not already allow." },
  promptUnmatched: { label: "Ask", detail: "Muse asks before any tool call its rules do not already allow." },
  onRequest: { label: "Auto", detail: "Muse's default: sandboxed work runs, and Muse asks when it needs more." },
  allowAll: { label: "Full access", detail: "No sandbox and no prompts: Muse runs every tool call without asking, and its commands run outside the sandbox." },
};

/**
 * Devin's own modes, sent verbatim. A chat sets Devin's ACP session mode (the
 * five `session/new` advertises); a terminal passes `--permission-mode` for
 * normal / accept-edits / smart / bypass and starts with `/ask` or `/plan` for
 * those two. `normal` (ask before edits) exists only in the terminal.
 */
export type AgentChatDevinPermissionMode = "normal" | "accept-edits" | "smart" | "ask" | "plan" | "bypass";
export const AGENT_CHAT_DEVIN_PERMISSION_MODE_VALUES = [
  "normal",
  "accept-edits",
  "smart",
  "ask",
  "plan",
  "bypass",
] as const satisfies readonly AgentChatDevinPermissionMode[];
/** The chat's modes, in the order Devin's `session/new` lists them (3000.15.14). */
export const AGENT_CHAT_DEVIN_CHAT_PERMISSION_MODE_VALUES = [
  "accept-edits",
  "smart",
  "ask",
  "plan",
  "bypass",
] as const satisfies readonly AgentChatDevinPermissionMode[];
/** The terminal's modes: its `--permission-mode` values, then `/ask` and `/plan`. */
export const AGENT_CHAT_DEVIN_CLI_PERMISSION_MODE_VALUES = [
  "normal",
  "accept-edits",
  "smart",
  "bypass",
  "ask",
  "plan",
] as const satisfies readonly AgentChatDevinPermissionMode[];

/**
 * Devin's names for each mode. Its chat calls accept-edits "Code" and bypass
 * "Bypass Permissions"; its terminal says "accept edits" and "bypass".
 */
export const AGENT_CHAT_DEVIN_PERMISSION_MODE_DETAILS: Record<
  AgentChatDevinPermissionMode,
  { label: string; cliLabel: string; detail: string }
> = {
  normal: { label: "Normal", cliLabel: "Normal", detail: "Devin asks before it edits files or runs commands." },
  "accept-edits": { label: "Code", cliLabel: "Accept edits", detail: "Devin edits files in the workspace without asking." },
  smart: { label: "Smart", cliLabel: "Smart", detail: "Devin runs what a fast model judges safe and asks for the rest." },
  ask: { label: "Ask", cliLabel: "Ask", detail: "Devin answers questions and does not change code." },
  plan: { label: "Plan", cliLabel: "Plan", detail: "Devin plans changes before it implements them." },
  bypass: { label: "Bypass Permissions", cliLabel: "Bypass", detail: "Devin runs every tool without asking, unless your organization requires approval." },
};

export function isAgentChatDevinPermissionMode(value: unknown): value is AgentChatDevinPermissionMode {
  return typeof value === "string"
    && (AGENT_CHAT_DEVIN_PERMISSION_MODE_VALUES as readonly string[]).includes(value);
}

/** Muse's CLI only knows three approval words; the two cautious wire modes share `untrusted`. */
export function museCliApprovalFlag(mode: AgentChatMusePermissionMode): "untrusted" | "on-request" | "never" {
  if (mode === "allowAll") return "never";
  if (mode === "onRequest") return "on-request";
  return "untrusted";
}

/** Public Droid-native permission values accepted by chat creation surfaces. */
export const AGENT_CHAT_DROID_PERMISSION_MODE_VALUES = [
  "read-only",
  "auto-low",
  "auto-medium",
  "auto-high",
  "agi",
] as const satisfies readonly AgentChatDroidPermissionMode[];

/** Shared copy for every Droid permission picker (chat, handoff, and CLI launch). */
export const AGENT_CHAT_DROID_PERMISSION_MODE_DETAILS: Record<
  AgentChatDroidPermissionMode,
  { label: string; detail: string }
> = {
  "read-only": { label: "Plan", detail: "Droid's spec mode: it reads and plans, then builds once you approve the plan." },
  "auto-low": { label: "Auto low", detail: "Passes --auto low for safe file edits and low-risk operations." },
  "auto-medium": { label: "Auto medium", detail: "Passes --auto medium for local development operations such as builds, tests, and package installs." },
  "auto-high": { label: "Auto high", detail: "Full access: --auto high, Droid's top autonomy. In a chat nothing prompts; in a terminal Droid still asks before commands on its own denylist." },
  agi: { label: "AGI (orchestrator)", detail: "Droid decomposes the task into a mission and spawns worker subagents." },
};

export const AGENT_CHAT_DROID_PERMISSION_MODE_OPTIONS = AGENT_CHAT_DROID_PERMISSION_MODE_VALUES.map((value) => ({
  value,
  ...AGENT_CHAT_DROID_PERMISSION_MODE_DETAILS[value],
}));

export function isAgentChatDroidPermissionMode(value: unknown): value is AgentChatDroidPermissionMode {
  return typeof value === "string"
    && (AGENT_CHAT_DROID_PERMISSION_MODE_VALUES as readonly string[]).includes(value);
}

export type AgentChatResumeFailureKind = "thread_missing" | "provider_environment" | "transient" | "unknown";
export const AGENT_CHAT_SPAWN_KIND_VALUES = ["subagent", "peer"] as const;
export type AgentChatSpawnKind = (typeof AGENT_CHAT_SPAWN_KIND_VALUES)[number];

/**
 * Terminal outcome of a spawned child chat, delivered to the spawner. Rides the
 * `subagent` wake message's metadata and the `peer` `spawn_completed` notice
 * detail — one shape both producer and every renderer consumer narrow off.
 */
export type AgentChatSpawnCompletion = {
  childSessionId: string;
  childTitle: string;
  spawnKind: AgentChatSpawnKind;
  /** Child turn whose completion produced this delivery. Enables durable dedupe. */
  childTurnId?: string;
  status: "completed" | "failed" | "stopped";
  summary?: string;
  /**
   * Human messages the user sent to the child during this turn. Present on
   * subagent wakes so the parent can see the two-drivers overlap before it
   * follows up. Omitted when the count is zero.
   */
  humanMessageCount?: number;
  /**
   * The machine the child ran on, when it is not the parent's. Shown on the
   * parent's completion row ("· on Mac mini") with a read hint.
   */
  childMachineName?: string;
  /**
   * Set when a CTO got this report as a quiet line on purpose: the chat was
   * relinked to the CTO because the chat that started it is gone, and this
   * turn neither failed nor carried a PR event. The stall judge counts such a
   * line as told (`ctoChildReports.ts`).
   */
  ctoQuiet?: "orphan";
};

/**
 * The `spawn_completed` notice's message text. One definition so the emitted
 * `message` and the chip that renders it can never drift — the chip re-states
 * the sentence rather than echoing the stored string, because a stored one may
 * be older than the current wording.
 */
export function spawnCompletedNoticeMessage(childTitle: string): string {
  return `Chat "${childTitle}" finished its turn`;
}

/** What a `spawn_completed` notice reports: the child chat, and where it ran. */
export type SpawnCompletedNotice = {
  /** Null when the notice's detail lost its completion (an old or truncated transcript). */
  childSessionId: string | null;
  childTitle: string;
  childMachineName: string | null;
  /** The child turn the notice reports; null when the detail has none. */
  childTurnId: string | null;
  /** How that turn ended; null when the detail lost its completion. */
  status: AgentChatSpawnCompletion["status"] | null;
  /** Whether the child reports back (`subagent`) or not (`peer`); null when the detail lost its completion. */
  spawnKind: AgentChatSpawnKind | null;
  /** Set when the CTO got this line quietly on purpose (`AgentChatSpawnCompletion.ctoQuiet`). */
  ctoQuiet: "orphan" | null;
};

/**
 * `system_notice.status` of the line a chat shows when its agent sent the user
 * a message (`ade notify` from that chat). `message` is "Notified you: <title>",
 * `detail` the body.
 */
export const USER_NOTIFIED_NOTICE_STATUS = "user_notified";

/**
 * `system_notice.status` of the line a chat shows when a subagent's question
 * was answered after the subagent was gone (ADE restarted). `detail` is the
 * answer as a message for the main agent; the row offers to send it, and
 * nothing sends it without that click.
 */
export const SUBAGENT_ANSWER_UNSENT_NOTICE_STATUS = "subagent_answer_unsent";

/**
 * Inverts `spawnCompletedNoticeMessage` for a notice whose detail lost its
 * completion, in EITHER wording: the current sentence, and the pre-rename
 * `Peer "<title>" turn finished` that persisted transcripts still hold and are
 * never re-emitted. One anchored match with a capture group, so a message that
 * is not a completion notice fails to match instead of coming back mangled.
 */
const SPAWN_COMPLETED_TITLE_PATTERN = /^(?:Peer|Chat)\s+"?(.*?)"?\s+(?:turn finished|finished its turn)$/;

/**
 * The one reader of a `spawn_completed` notice, for every surface that draws
 * or groups it. Null for any other event.
 */
export function readSpawnCompletedNotice(event: AgentChatEvent): SpawnCompletedNotice | null {
  if (event.type !== "system_notice" || event.noticeKind !== "info" || event.status !== "spawn_completed") return null;
  const completion = event.detail && typeof event.detail === "object" ? event.detail.spawnCompletion : undefined;
  return {
    childSessionId: completion?.childSessionId?.trim() || null,
    childTitle: completion?.childTitle?.trim()
      || SPAWN_COMPLETED_TITLE_PATTERN.exec(event.message)?.[1]?.trim()
      || "Chat",
    childMachineName: completion?.childMachineName?.trim() || null,
    childTurnId: completion?.childTurnId?.trim() || null,
    status: completion?.status ?? null,
    spawnKind: completion?.spawnKind ?? null,
    ctoQuiet: completion?.ctoQuiet === "orphan" ? "orphan" : null,
  };
}

/**
 * The voice conversation a notice reports, or null. One reader so the chat row,
 * and anything else that wants the numbers, key on the same discriminator the
 * producer sets instead of probing the shape of `detail`.
 */
export function readVoiceSessionNotice(event: AgentChatEvent): AgentChatVoiceSession | null {
  if (event.type !== "system_notice" || event.status !== "voice_session") return null;
  return event.voiceSession ?? null;
}

/** One-line notice when a child can no longer report to a deleted parent chat. */
export function spawnParentGoneNoticeMessage(): string {
  return "This chat used to report back to another chat that was deleted. It will keep working here on its own.";
}

/**
 * One-line notice when a still-reachable parent could not be updated after
 * retries. Recovery commands stay in logs, not in this sentence.
 */
export function spawnCompletionDeliveryFailedNoticeMessage(): string {
  return `${BRAND.NAME} couldn't send this turn's update to the chat that started this one. This chat will keep working here.`;
}

/**
 * The fallback line shown when a chat is blocked on the user and there is no
 * question text to show instead.
 *
 * One definition because this copy is not local to the chat pane: it becomes
 * the Activity row's subtitle, the phone's push body and the lock screen preview.
 * Every provider used to spell its own variant of "<Provider> needs input
 * before it can continue" — a sentence about the agent where the user wanted a
 * sentence about them, and six places to fix when the wording changed.
 *
 * @param count how many answers are outstanding; omit or pass 1 for the
 * singular. Anything above one gets the plural.
 */
export function waitingOnYouDescription(count?: number): string {
  return (count ?? 1) > 1 ? "Waiting on your answers." : "Waiting on your answer.";
}

export type AgentChatSpawnDispatchMetadata = {
  /** Trusted caller session that dispatched this turn to its direct child. */
  parentSessionId: string;
  dispatchedAt: string;
};

export type AgentChatAgentRelayMetadata = {
  /** Trusted caller session, derived from its bound identity. */
  fromSessionId: string;
  /** The sending chat's title when it was sent, for the folded row. Absent on older messages. */
  fromTitle?: string;
};

/** Marks a prompt an automation run sent. Host-stamped; never accepted from a caller. */
export type AgentChatAutomationRunMetadata = {
  automationId: string;
  runId?: string;
  /** The automation's name when it ran. */
  name: string;
  /** Someone is there to answer this run's cards: a Linear delegator. */
  attended?: true;
};

export type AgentChatHostContinuationMetadata = {
  reason:
    | "provider_schedule_cleanup"
    | "plan_followup"
    | "interrupted_turn_recovery"
    | "continuity_recovery"
    | "cto_intro"
    /** ADE asking a CTO thread that is about to be retired for its hand-off note. */
    | "cto_handoff_note"
    /** A chat wait the agent armed fired (`chat.armWait`). */
    | "chat_wait"
    /** A background job the agent was waiting on ended. */
    | "background_work_ended"
    /** Background work the agent was waiting on was lost with its agent process. */
    | "background_work_lost"
    /** A subagent is blocked on a question; ADE relays it to the parent agent. */
    | "subagent_question"
    /** A subagent waits on a card only the user can answer; ADE tells the parent agent. */
    | "subagent_awaiting_user"
    /** The status check the stall card's Nudge sends, in ADE's words. */
    | "stall_nudge"
    /**
     * The CTO's one-line report of a child chat's turn. Its `spawn_completed`
     * notice already shows the line, so clients draw nothing for the wake.
     */
    | "cto_child_report"
    /**
     * ADE's hidden review after the person corrected the CTO: fix the cause
     * (a rule, a skill, a note). Clients draw nothing for it; its text is dropped.
     */
    | "cto_review"
    /** The person answered a card the agent posted (an ADE Cloud size request), or the change it asked for ended. */
    | "card_answer"
    /** ADE's stall judge telling the CTO a chat it started is stuck. */
    | "cto_stall_nudge"
    /** News from chats the CTO follows (`followChat`, `cto/ctoChatFollows.ts`). */
    | "cto_follow"
    /** Autonomous scout turn triggered by the person's 👍 approval or 👎 stop reaction. */
    | "cto_reaction_action"
    /** Silent background wake triggered after the person reacts to a scout message. */
    | "cto_reaction_wake";
  /**
   * The ADE row's one line for `reason` (`HOST_CONTINUATION_REASON_LABEL`),
   * stamped by the host so clients need no table of their own. Older hosts
   * send none; clients then fall back to their own copy.
   */
  label?: string;
  /**
   * `cto_child_report` only: the child turn the wake reports, so a retried
   * delivery finds the wake it already sent (the host's dedupe; clients
   * ignore it).
   */
  childSessionId?: string;
  childTurnId?: string;
};

export type AgentChatHostContinuationReason = AgentChatHostContinuationMetadata["reason"];

/** Why ADE wrote a message into the chat, as the ADE row's one line. The one source. */
export const HOST_CONTINUATION_REASON_LABEL: Readonly<Record<AgentChatHostContinuationReason, string>> = {
  interrupted_turn_recovery: "Resuming your last request after a restart",
  stall_nudge: "Asked for a status check",
  cto_stall_nudge: "A chat it started looks stuck",
  cto_follow: "News from chats it follows",
  cto_reaction_action: "Acted on your reaction",
  cto_reaction_wake: "Noted your reaction",
  continuity_recovery: `Rebuilt this chat's thread from ${BRAND.NAME} history`,
  plan_followup: "Sent your plan decision",
  background_work_ended: "A background job it was waiting on finished",
  background_work_lost: "Background work it was waiting on was lost",
  chat_wait: "A chat it was waiting on is ready",
  subagent_question: "A subagent has a question",
  subagent_awaiting_user: "A subagent is waiting on you",
  provider_schedule_cleanup: "Cleaning up old provider schedules",
  cto_intro: "Started the CTO's introduction",
  cto_handoff_note: "Asked for a hand-off note",
  cto_child_report: "A chat it started reported back",
  cto_review: "Reviewed a correction",
  card_answer: "Told the agent the answer to its request",
};

/** The line for a reason, or null for a reason this build does not know. */
export function hostContinuationReasonLabel(reason: string): string | null {
  const labels: Readonly<Record<string, string>> = HOST_CONTINUATION_REASON_LABEL;
  return Object.hasOwn(labels, reason) ? labels[reason] ?? null : null;
}

export type AgentChatContinuityRecovery = {
  state: "required" | "reconstructed";
  reason: AgentChatResumeFailureKind;
  provider: string;
  originalThreadId: string | null;
  at: string;
  detail?: string;
  reconstructedThreadId?: string;
  supersededBySessionId?: string;
};

export type AgentChatNoticeDetailMetric = {
  label: string;
  value: string;
  tone?: ChatSurfaceChipTone;
};

export type AgentChatNoticeDetailSection = {
  title: string;
  items: Array<string | AgentChatNoticeDetailMetric>;
};

/**
 * A voice conversation that has ended, as the chat's own card reads it.
 *
 * Carried on the notice itself rather than inside `detail`. `detail` is what
 * every other surface prints, and iOS renders an object `detail` as
 * pretty-printed JSON — so `detail` keeps the readable transcript and the
 * structured numbers ride beside it, where a decoder that does not know the
 * field simply ignores it.
 */
export type AgentChatVoiceSession = {
  durationMs: number;
  /** Spoken turns the user took. */
  requests: number;
  /** Requests that actually reached the agent; a refused route is not one. */
  handoffs: number;
  /** True when the user asked for the call to end instead of pressing End. */
  endedByVoice: boolean;
  /** Why the call ended, when it was not the user ending it. */
  error?: string | null;
  transcript: Array<{ role: "user" | "assistant"; text: string }>;
};

/**
 * What a sign-in notice in a chat is about, for the card that reads it (P5,
 * P7). Only names: provider ids, computer names, emails and vault key names
 * (a key name never holds a token). A client that does not know the field
 * ignores it, as it does `voiceSession`.
 * - `owner_off`: on a cloud computer, the computer that renews the sign-in
 *   did not send a fresh one in time, and the turn went ahead.
 * - `renewing`: this cloud computer renews the sign-in for the turn.
 * - `switched`: ADE Cloud's pick for the provider changed (`ade_cloud`), or
 *   the person moved this chat to another account (`chat`).
 * - `first_cloud_chat`: the first turn on this cloud computer after it took
 *   sign-ins from the account; `origins` are the computers they came from.
 */
export type AgentChatProviderLoginNotice =
  | { kind: "owner_off"; provider: string; ownerLabel: string }
  | { kind: "renewing"; provider: string; byLabel: string }
  | {
    kind: "switched";
    place: "ade_cloud" | "chat";
    provider: string;
    from: { key?: string | null; instanceId?: string | null; label: string } | null;
    to: { key?: string | null; instanceId?: string | null; label: string };
  }
  | { kind: "first_cloud_chat"; origins: string[] };

export type AgentChatNoticeDetail = {
  kind?: "continuity_recovery" | "disk_pressure";
  /** `status: "lane_share_moved"`: the lane share move that took this chat to the other person's machine. */
  laneShareMoveId?: string;
  /**
   * The usage-snapshot account id a notice is about (`<provider>:<instanceId>`).
   *
   * Carried by the Codex `reset_credit_available` notice so the "Use reset"
   * control spends the credit belonging to the account that ran out — not
   * whichever account the usage popup happens to have selected.
   */
  accountId?: string;
  state?: "required" | "reconstructed" | "normal" | "warning" | "critical" | "exhausted";
  reason?: AgentChatResumeFailureKind;
  originalThreadId?: string | null;
  reconstructedThreadId?: string;
  /**
   * "Try again" got the same thread back. Nothing resent the failed message,
   * so that turn keeps its failure and Retry (a rebuild answers it instead).
   */
  originalThreadResumed?: boolean;
  supersededBySessionId?: string;
  /**
   * Continuity recovery that ADE runs by itself. `pending` while it rebuilds
   * the thread (the chat shows a quiet "Reconnecting" line, not the choices);
   * `failed` when that did not work and the user has to choose.
   */
  autoRecovery?: "pending" | "failed";
  /** When a `pending` attempt started; one that never reported back reads as failed. */
  autoRecoveryStartedAt?: string;
  title?: string;
  summary?: string;
  metrics?: AgentChatNoticeDetailMetric[];
  sections?: AgentChatNoticeDetailSection[];
  permissionModeTransition?: "entered_plan_mode" | "exited_plan_mode";
  /**
   * Access mode in force after the transition. The renderer applies this
   * directly instead of guessing: on exit it used to hardcode `default`,
   * which silently demoted a session that had been in `bypassPermissions`
   * or `acceptEdits` before it entered plan mode.
   */
  permissionModeAfterTransition?: AgentChatClaudePermissionMode;
  /**
   * Deep-link to a child chat session spawned from this one (the
   * "Subagent spawned" chip on `status: "subagent_spawned"` notices).
   * Desktop navigates to the session; iOS renders
   * the notice message (extra fields are ignored by its decoder).
   */
  spawnedSession?: {
    sessionId: string;
    laneId?: string | null;
    title?: string;
  };
  spawnKind?: AgentChatSpawnKind;
  /**
   * True when an inline spawned-chat card (`subagent_started`) accompanies this
   * `subagent_spawned` notice. The renderer suppresses the quiet pill in that
   * case (the card is the surface). Absent/false → render the pill.
   */
  hasInlineCard?: boolean;
  spawnCompletion?: AgentChatSpawnCompletion;
  spawnTakeover?: {
    childSessionId: string;
    childTitle: string;
  };
  spawnCompletionDeliveryFailure?: {
    childTurnId: string;
    parentSessionId: string;
    error: string;
  };
  spawnParentGone?: {
    parentSessionId: string;
  };
  crossMachineHandoff?: {
    handoffId: string;
    targetMachineName: string;
    targetLaneId: string;
    targetSessionId: string;
  };
  /**
   * The source chat's move record. Carried live-only (status
   * `cross_machine_handoff_state`) so the banner follows it, and durably on the
   * `cross_machine_handoff_ended` notice for a move that failed or was cancelled.
   */
  crossMachineHandoffState?: AgentChatCrossMachineHandoffRecord | null;
  /**
   * Written once on a DESTINATION chat when another machine's chat moved here
   * (status `cross_machine_handoff_arrived`). The arrival banner reads it; it
   * is not rendered as a transcript row.
   */
  crossMachineHandoffArrival?: {
    handoffId: string;
    sourceMachineName: string;
    sourceSessionId: string;
    mode: "brief" | "fork";
    unpushedCommits: number;
    changedFiles: number;
  };
  /** The line a moved chat gets before its first turn: which sign-in it uses here. */
  crossMachineHandoffRoute?: {
    handoffId: string;
  };
  /** Durable notice posted when a moved chat returns to this original chat. */
  crossMachineHandoffReturn?: {
    handoffId: string;
    sourceMachineName: string;
  };
  /**
   * Identity of one host sleep, carried by both halves of the pause/resume
   * chip (`status: "host_asleep"` then `"host_awake"`). The renderer folds the
   * two into a SINGLE transcript row by this id, so a machine that sleeps
   * mid-turn adds one artifact to the transcript and then resolves it in
   * place — never a second banner under the first.
   */
  hostSleep?: {
    sleepId: string;
    /** How long the machine was out. Present on the resumed half when measured. */
    pausedMs?: number;
  };
};

export type AgentChatLocalFileRef = {
  path: string;
  /**
   * `"image"` sends the bytes as an image the model can see; `"file"` sends a
   * path hint the agent opens with its own tools (Codex gets a staged copy).
   * An inbound ref with no usable type is typed from its extension or
   * `mimeType` by `normalizeInboundFileRef`.
   */
  type: "file" | "image";
  /**
   * `false` makes the attachment reference-only: ADE never reads, copies, or
   * stages its bytes, on any provider, and the model receives the path as a
   * hint instead — an image included. For files that must not be downloaded
   * as a side effect of sending, such as a macOS File Provider placeholder.
   * Absent or `true` is the normal behavior.
   */
  hydrate?: boolean;
  /** Optional MIME type from the sender; only consulted to infer `type`. */
  mimeType?: string;
  /** The file is a large plain-text paste whose contents are the user's task. */
  intent?: "user_prompt";
};

export type AgentChatImageUrlRef = {
  path: string;
  type: "image-url";
  url: string;
};

export type AgentChatFileRef = AgentChatLocalFileRef | AgentChatImageUrlRef;

export const DEFAULT_ATTACHMENT_ONLY_PROMPT = "Please review the attached files.";

/** True when the attachment carries prompt text that must be restored before dispatch. */
export function hasPastedTextPromptAttachment(attachments: readonly AgentChatFileRef[]): boolean {
  return attachments.some((attachment) => attachment.type === "file" && attachment.intent === "user_prompt");
}

/**
 * Stage an attachment that already exists on the same machine as the main
 * process, by path. Local-only by construction: `sourcePath` names a file on
 * the client's disk, so this never routes to a remote runtime — a paired host
 * gets the bytes over the attachment upload route (or base64) instead.
 */
export type AgentChatCopyTempAttachmentArgs = {
  /** Absolute path on this machine, from `webUtils.getPathForFile`. */
  sourcePath: string;
  /** Display name; only its extension is used for the staged copy. */
  filename: string;
};

/**
 * How the composer must move an attachment to the machine that owns the chat,
 * and the ceiling that path can carry.
 *
 * - `copy` — same machine. Send the path, the brain copies the file.
 * - `upload` — paired host advertising the streamed HTTP route. Send the path,
 *   the main process streams the bytes.
 * - `base64` — everything else: a host predating the upload route, a
 *   relay-routed socket, or a client with no real path for the file (clipboard
 *   paste, hosted web). Read the bytes and use `saveTempAttachment`, which
 *   keeps the legacy image-only contract capped at
 *   `LEGACY_MAX_CHAT_ATTACHMENT_BYTES`.
 *
 * The cap travels WITH the mode on purpose. A renderer that hardcoded 50 MB
 * would let a user stage a file the chosen transport then rejects halfway.
 */
export type ChatAttachmentStagingMode = {
  mode: "copy" | "upload" | "base64";
  maxBytes: number;
};

/** MIME/extension checks for photos from iPhone and other HEIF-producing cameras. */
const HEIC_MIME_RE = /^image\/hei[cf](?:[-+;]|$)/i;
const HEIC_EXTENSION_RE = /\.(heic|heif)$/i;

export type HeicConversionErrorCode = "unavailable" | "failed";

export type ConvertImageToJpegResult =
  | { ok: true; data: string; filename: string; mimeType: "image/jpeg" }
  | { ok: false; errorCode: HeicConversionErrorCode };

/**
 * Image attachment extensions and their MIME types: the one table every
 * staging route reads. Where a MIME has two extensions, the first listed is
 * the one a renamed file gets.
 */
export const IMAGE_ATTACHMENT_MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tiff": "image/tiff",
  ".tif": "image/tiff",
  ".webp": "image/webp",
};

/** Return the MIME type for a supported image filename/path, if its suffix is known. */
export function getImageAttachmentMediaType(filePath: string): string | null {
  const extension = filePath.match(/\.[^./\\]+$/)?.[0]?.toLowerCase();
  return extension ? IMAGE_ATTACHMENT_MEDIA_TYPES[extension] ?? null : null;
}

export function isImageAttachmentPath(filePath: string): boolean {
  return getImageAttachmentMediaType(filePath) !== null;
}

export function isHeicAttachment(filePath: string, mimeType?: string | null): boolean {
  return HEIC_MIME_RE.test(mimeType ?? "") || HEIC_EXTENSION_RE.test(filePath);
}

export type AgentChatLinearIssueContextAttachment = {
  type: "linear_issue";
  issue: LaneLinearIssue;
  source?: "manual" | "lane_link";
  attachedAt?: string;
};

export type AgentChatGitHubIssueContextAttachment = {
  type: "github_issue";
  issue: LaneGitHubIssue;
  source?: "manual" | "lane_link";
  attachedAt?: string;
};

export type AgentChatJiraIssueContextAttachment = {
  type: "jira_issue";
  issue: LaneJiraIssue;
  source?: "manual" | "lane_link";
  attachedAt?: string;
};

export type AgentChatContextAttachment =
  | AgentChatLinearIssueContextAttachment
  | AgentChatGitHubIssueContextAttachment
  | AgentChatJiraIssueContextAttachment;

/** Max attachments per parallel multi-lane launch (same refs sent to each child session). */
export const PARALLEL_CHAT_MAX_ATTACHMENTS = 12;

/**
 * Infer whether a file path points to an image or a generic file.
 *
 * The canonical image rule: a `mimeType` of `image/*` wins, then the path's
 * extension. Twins that must apply the same rule word for word:
 * `packages/sdk/src/attachments.ts` and the attachment inference in
 * `packages/chat-ui/src/adapters/sdkClient.ts`. Change all three together.
 */
export function inferAttachmentType(
  filePath: string,
  mimeType?: string | null,
): AgentChatLocalFileRef["type"] {
  if (mimeType?.toLowerCase().startsWith("image/")) return "image";
  return isImageAttachmentPath(filePath) ? "image" : "file";
}

/** True when ADE must not read this attachment's bytes (see `AgentChatLocalFileRef.hydrate`). */
export function attachmentIsReferenceOnly(attachment: { type: string; hydrate?: boolean }): boolean {
  return attachment.type !== "image-url" && attachment.hydrate === false;
}

/**
 * An attachment as a caller sent it, made safe to route: path trimmed, a
 * missing or unknown `type` inferred from the extension or `mimeType` (so an
 * image sent without one still reaches the model as an image), and `hydrate`
 * kept only when it is the explicit `false` that changes behavior.
 */
export function normalizeInboundFileRef(attachment: AgentChatFileRef): AgentChatFileRef {
  const pathValue = typeof attachment.path === "string" ? attachment.path.trim() : "";
  if (attachment.type === "image-url") return { ...attachment, path: pathValue };
  const record = attachment as AgentChatLocalFileRef & { type?: unknown; hydrate?: unknown; mimeType?: unknown };
  const mimeType = typeof record.mimeType === "string" && record.mimeType.trim().length
    ? record.mimeType.trim()
    : null;
  const type: AgentChatLocalFileRef["type"] = record.type === "file" || record.type === "image"
    ? record.type
    : inferAttachmentType(pathValue, mimeType);
  const { hydrate: _hydrate, mimeType: _mimeType, intent: _intent, ...rest } = record;
  return {
    ...rest,
    path: pathValue,
    type,
    ...(mimeType ? { mimeType } : {}),
    ...(record.hydrate === false ? { hydrate: false } : {}),
    ...(record.intent === "user_prompt" ? { intent: "user_prompt" as const } : {}),
  };
}

/**
 * The path an agent is told for an attachment: the absolute path ADE resolved
 * and validated. A path relative to the caller's cwd means nothing to the
 * agent's process. Falls back to the raw path only for a ref that was never
 * resolved.
 */
export function attachmentAgentPath(attachment: { path: string; _resolvedPath?: string | null }): string {
  return attachment._resolvedPath || attachment.path;
}

/**
 * The path hint a provider gets for an attachment whose bytes ADE did not send
 * (a `hydrate: false` reference, or a file a provider reads itself).
 */
export function attachmentPathHint(attachment: { path: string; _resolvedPath?: string | null }): string {
  return `[File attached: ${attachmentAgentPath(attachment)}]`;
}

/** Merge two attachment lists, deduplicating by path (last-write wins). */
export function mergeAttachments(
  current: AgentChatFileRef[],
  incoming: AgentChatFileRef[],
): AgentChatFileRef[] {
  const deduped = new Map<string, AgentChatFileRef>();
  for (const attachment of current) deduped.set(attachment.path, attachment);
  for (const attachment of incoming) {
    if (!attachment.path.trim().length) continue;
    deduped.set(attachment.path, attachment);
  }
  return [...deduped.values()];
}

export type AgentChatPlanStep = {
  text: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  /** ACP plan-entry priority, carried through when the agent reports one. */
  priority?: "high" | "medium" | "low";
  /**
   * The provider cancelled this step (Cursor `cancelled`). The wire status is
   * `completed` so clients that predate the flag read it as settled; the task
   * list shows it as skipped.
   */
  cancelled?: true;
};

/**
 * `interrupted`: the turn stopped (Stop, a failure, the process ending) while
 * the plan was still streaming. The text is the partial plan; it is no longer
 * live and was never proposed for approval.
 */
export type CodexPlanState = "active" | "delta" | "updated" | "complete" | "interrupted";

export type CodexWebSearchAction = {
  type: string;
  status?: "pending" | "running" | "completed" | "failed";
  query?: string;
  queries?: string[];
  url?: string;
  title?: string;
  snippet?: string;
};

export type CodexWebSearchResult = {
  url?: string;
  title?: string;
  snippet?: string;
};

/**
 * One source a provider reported using: a web result, a fetched page, a
 * citation in the answer, or a file. Adapters attach these to `tool_result`
 * (web tools) and to `sources` events (answer citations). Renderers derive the
 * Sources list from them with `shared/chatSources.ts`; nothing stores them
 * separately. Optional everywhere, so older clients ignore them.
 */
export type ChatSourceRefKind = "web_search_result" | "fetched_url" | "citation" | "file";

export type ChatSourceRef = {
  kind: ChatSourceRefKind;
  url?: string;
  title?: string;
  snippet?: string;
  path?: string;
  lineStart?: number;
  lineEnd?: number;
  /** The search query that produced this result, when known. */
  query?: string;
  /** True when the answer text cites this source. */
  cited?: boolean;
};

export type AgentChatMcpAppContext = {
  connectorId?: string;
  linkId?: string;
  resourceUri?: string;
  appName?: string;
  templateId?: string;
  actionName?: string;
};

/** Provider-neutral source identity retained from structured MCP tool events. */
export type AgentChatMcpToolSource = {
  server: string;
  tool: string;
  pluginId?: string;
  resourceUri?: string;
  appContext?: AgentChatMcpAppContext;
};

export type CodexSafetyBufferingState = {
  threadId?: string | null;
  turnId?: string | null;
  model?: string | null;
  useCases?: string[];
  reasons?: string[];
  showBufferingUi: boolean;
  fasterModel?: string | null;
};

export type CodexModerationMetadata = {
  threadId?: string | null;
  turnId?: string | null;
  metadata: Record<string, unknown> | null;
};

export type CodexTokenUsageBreakdown = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Codex `reasoningOutputTokens` (reasoning models) — surfaced in the context-usage tooltip. */
  reasoningTokens?: number;
  totalTokens?: number;
};

export type CodexThreadTokenUsage = {
  compactAtTokens?: number;
  compactAtSource?: "setting" | "provider";
  threadId?: string | null;
  turnId?: string | null;
  total?: CodexTokenUsageBreakdown;
  last?: CodexTokenUsageBreakdown;
  modelContextWindow?: number | null;
};

export type CodexThreadGoalStatus =
  | "active"
  | "paused"
  | "blocked"
  | "usage_limited"
  | "budget_limited"
  | "complete"
  | "cancelled"
  | "unknown";

export type CodexThreadGoal = {
  objective?: string | null;
  tokenBudget?: number | null;
  /** Muse sends status strings ADE does not name yet; the card shows those as active. */
  status?: CodexThreadGoalStatus | (string & {});
  tokensUsed?: number | null;
  timeUsedSeconds?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type CodexThreadGoalUpdateKind = "set" | "status" | "sync" | "budget";

export type ClaudeActiveGoal = {
  condition: string;
  iterations: number;
  setAt: number;
  tokensAtStart: number;
  lastReason?: string;
  updatedAt: number;
};

export type AgentChatCompletionArtifact = {
  type: string;
  description: string;
  reference?: string;
};

export type AgentChatCompletionStatus = "completed" | "partial" | "blocked";

export type AgentChatCompletionReport = {
  timestamp: string;
  summary: string;
  status: AgentChatCompletionStatus;
  artifacts: AgentChatCompletionArtifact[];
  blockerDescription?: string | null;
};

export type AgentChatRuntime = "local" | "cloud";

/**
 * A Devin Cloud chat driven live over `devin acp --cloud` (the ACP relay).
 * Present means the chat's turns run on a Devin VM through the ACP host.
 */
export type AgentChatDevinCloudConfig = {
  transport: "acp";
  /** `devin_version` config value: the cloud model (`devin-2-5`, `devin_lite`, `devin-swe-2-low`, …). */
  version: string | null;
  /** VM OS: `linux` | `macos` | `windows`. Null = Devin's default. */
  platform: string | null;
  /** `owner/repo` the session clones. */
  repo: string | null;
  /** The lane branch every turn is pinned to. */
  branch: string | null;
  /**
   * True once the VM stands on `branch`: after the first turn carried the full
   * branch instructions, or when the session was opened from a pull request
   * whose head is the branch. Until then the next turn carries them.
   */
  pinned?: boolean;
};

/**
 * The provider's own label for a piece of assistant text, when it sends one.
 *
 * - `commentary` — mid-turn narration (preamble, progress). Never the answer.
 * - `partial_answer` — stable answer text that more output may follow. This is
 *   *content*, not narration: codex emits it for a result it has finished
 *   stating while it goes on to produce another, so the turn's terminal answer
 *   does not repeat it.
 * - `final_answer` — the turn's declared terminal answer.
 *
 * Only Codex labels these, and not for every model; absent means unknown and
 * the reader falls back to position. See `chatTurnFold.ts` for how each one is
 * treated at turn end.
 */
export type AgentChatTextPhase = "commentary" | "partial_answer" | "final_answer";

/** Any provider the session importer lists can be opened as an ADE chat. */
export type AgentChatImportProvider = ExternalSessionProvider;

export type AgentChatImportedFrom = {
  provider: string;
  sessionId: string;
  importedAt: number;
  /**
   * `fork` when the chat is a copy (native fork or replay). A copy leaves the
   * original session untouched, so the importer keeps listing the original.
   * Absent on chats imported before this field existed: treated as `continue`.
   */
  mode?: "continue" | "fork";
};

export type AgentChatCloudRunStatus =
  | "creating"
  | "running"
  | "finished"
  | "error"
  | "cancelled"
  | "expired";

export type AgentChatScheduledWakeMetadata = {
  scheduleId: string;
  kind: "wakeup" | "cron" | "loop";
  firedAt: string;
  reason?: string;
  late?: boolean;
};

export type AgentChatUnprocessedReplayMetadata = {
  sourceSteerId: string;
  action: "run_next";
  replacementMessageId: string;
};

export type AgentChatUnprocessedMessageResolutionMetadata = {
  action: "run_next" | "dismiss";
  state: "completed";
  resolvedAt: string;
  replacementMessageId?: string;
};

/* ──────────────────────────────────────────────────────────────────────────
   THE WORK-BOARD COLUMN VOCABULARY, declared once.

   Four layers name these columns — this file, the action registry that writes
   them, the renderer that buckets them, and the `ade session move` CLI — and
   every one of them used to spell the union out again. Four copies is four
   chances to add a fifth column to three of them, and the renderer's copy had
   already drifted to `needs-you` with a hand translation at the seam.

   So: the values are snake_case everywhere, including the renderer's bucket
   keys and the board's `data-testid`s. Screen labels come from
   `WORK_BOARD_COLUMN_LABEL` rather than from a ternary per surface.
   ────────────────────────────────────────────────────────────────────────── */

/** Work-board columns a card can be DROPPED on. Waiting is derived (a row sits
 *  there because it is snoozed or its PR is mid-CI) and is never a target. */
export type WorkBoardMoveTarget = "needs_you" | "working" | "done";

/** Every column a card can currently BE in, including the derived one. */
export type WorkBoardColumn = WorkBoardMoveTarget | "waiting";

/** Every column in board order. */
export const WORK_BOARD_COLUMNS = ["needs_you", "working", "waiting", "done"] as const;

export function isWorkBoardColumn(value: unknown): value is WorkBoardColumn {
  return typeof value === "string"
    && (WORK_BOARD_COLUMNS as readonly string[]).includes(value);
}

/**
 * Why a row sits in Waiting. Rendered as the card's reason chip. `scheduled`
 * is a finished chat parked on a wake that has not come due yet
 * (`scheduledWakeState`), so it is out of Done until it runs again. `subagent`
 * is a finished chat whose subagent is still busy (`subagentKeepsParentBusy`):
 * the subagent wakes it when its turn ends, so its Done is still to come.
 */
export type WorkBoardWaitingReason = "snoozed" | "ci" | "review" | "scheduled" | "subagent";

export const WORK_BOARD_WAITING_REASONS = ["snoozed", "ci", "review", "scheduled", "subagent"] as const;

export function isWorkBoardWaitingReason(value: unknown): value is WorkBoardWaitingReason {
  return typeof value === "string"
    && (WORK_BOARD_WAITING_REASONS as readonly string[]).includes(value);
}

/** The three columns a card can be dropped on, in board order. */
export const WORK_BOARD_MOVE_TARGETS = ["needs_you", "working", "done"] as const;

export function isWorkBoardMoveTarget(value: unknown): value is WorkBoardMoveTarget {
  return typeof value === "string"
    && (WORK_BOARD_MOVE_TARGETS as readonly string[]).includes(value);
}

/** How each column is written on screen — board header, toast title, chat divider. */
export const WORK_BOARD_COLUMN_LABEL: Record<WorkBoardColumn, string> = {
  needs_you: "Needs you",
  working: "Working",
  waiting: "Waiting",
  done: "Done",
};

/** How each Waiting reason is written on screen — board card chip, Activity row tag. */
export const WORK_BOARD_WAITING_REASON_LABEL: Record<WorkBoardWaitingReason, string> = {
  snoozed: "Snoozed",
  ci: "CI running",
  review: "Review requested",
  scheduled: "Wake scheduled",
  subagent: "Subagent working",
};

/**
 * Provenance for a message ADE authored because the user dragged the chat's
 * card between Work-board columns. Host-stamped only: `from` is the column the
 * row was actually in when the drop landed, never what the caller claimed.
 */
export type AgentChatBoardMoveMetadata = {
  from: WorkBoardColumn;
  to: WorkBoardMoveTarget;
  at: string;
  /** Correlates the message with the status write, so an undo can reverse both. */
  moveId: string;
};

/**
 * The chat that sent a message, when that chat is not the person. It travels
 * in the message's metadata, so the machine that runs the chat reads it the
 * same way.
 * - `cto`: a project's CTO, from its `sendChatMessage`, `steerChat` and
 *   `spawnChat` tools, on its own machine or another.
 * - `bot`: a bot (`shared/types/bots.ts`): its ask of another bot, or its
 *   answer delivered back (`botReply`).
 * - `chat`: an ordinary chat asking a bot through `@bot` / `daex bots ask`.
 * `requestId` and `hops` are the ask's (`BotAskArgs`); an ask with more than
 * `BOT_ASK_MAX_HOPS` hops is refused. Ids are plain strings here (a bot id is
 * `BotId`) so this file needs no import of the bots types.
 */
export type AgentChatSentByMetadata =
  | {
    kind: "cto";
    /** The CTO thread that sent it, on the CTO's machine. */
    sessionId?: string;
  }
  | {
    kind: "bot";
    botId: string;
    /** The bot's name when it sent this. */
    name: string;
    /** The bot's thread, on its home. */
    sessionId?: string;
    requestId?: string;
    hops?: number;
  }
  | {
    kind: "chat";
    sessionId: string;
    machineKey: string;
    title?: string;
    requestId: string;
    hops: number;
  };

/**
 * Set only by the host on a bot's answer delivered into the chat that asked
 * it (`botAskRelay`): the pane draws it with the bot's look and name, and it
 * wakes that chat's agent. `outcome`: `answered` (its final text), `no_reply`
 * (the turn ended with nothing to say) or `failed`. `look` is a snapshot, so
 * the row draws with no registry read; values a build does not know fall back
 * to the bot's default look.
 */
export type AgentChatBotReplyMetadata = {
  botId: string;
  name: string;
  requestId: string;
  outcome: "answered" | "no_reply" | "failed";
  /** The bot's thread on its home, for "open the bot". */
  sessionId?: string | null;
  look?: { animal: string; color: string } | null;
};

/** The metadata a CTO adds to a message it sends to a chat. */
export function ctoSentByMetadata(ctoSessionId: string): { sentBy: AgentChatSentByMetadata } {
  const sessionId = ctoSessionId.trim();
  return { sentBy: { kind: "cto", ...(sessionId ? { sessionId } : {}) } };
}

/**
 * Who wrote a person-side message, draft or thread comment (lane sharing).
 * The host sets it from what it verified; a client value is always stripped
 * (`messageAuthor.ts`). Absent means the host's own user: every row written
 * before lane sharing reads that way. `name` is null when the host cannot
 * know it without trusting the client.
 */
export type AdeMessageAuthor = {
  kind: "host" | "guest";
  userId: string;
  name: string | null;
};

export type AgentChatEventMetadata = Record<string, unknown> & {
  /** Set only by the host; see `AdeMessageAuthor`. Absent: the host's own user. */
  author?: AdeMessageAuthor;
  /**
   * Set only by the host: a guest sent this over its share. A queued message
   * with it passes the share check again as it starts.
   */
  laneShareGuestSend?: true;
  /** A plain prompt with no guest author (`isPlainPromptMessage`). */
  plainPrompt?: true;
  /** Identifies the outside app that sent this person-side message through ADE MCP. */
  remoteMcp?: { connectionId: string; label: string };
  /**
   * A chat that sent this message on the person's behalf, when it is not the
   * person: the CTO messaging or steering a chat (`AgentChatSentByMetadata`).
   * A claim that only lowers trust: the message stops counting as the
   * person's own, and the agent is told who sent it.
   */
  sentBy?: AgentChatSentByMetadata;
  /** Set only by the host: a bot's answer to an ask this chat made (`AgentChatBotReplyMetadata`). */
  botReply?: AgentChatBotReplyMetadata;
  /** Marks a synthetic unattended turn started by ADE's durable scheduler. */
  scheduledWake?: AgentChatScheduledWakeMetadata;
  /** Rides a `subagent` completion delivery so the renderer can render its
   * typed completion divider whether it steers an active turn or wakes an idle chat. */
  spawnCompletion?: AgentChatSpawnCompletion;
  /** Marks a child turn as parent-dispatched so completion may wake the parent. */
  spawnDispatch?: AgentChatSpawnDispatchMetadata;
  /** Marks a message another bound agent (a grandchild reporting in, a sibling,
   * or the session itself) sent to this chat. Coordination, not a new mission. */
  agentRelay?: AgentChatAgentRelayMetadata;
  /** Marks a host-authored prompt that continues or repairs the chat's own work
   * rather than assigning new work, so it never reassigns ownership of a
   * spawned child's current mission. */
  hostContinuation?: AgentChatHostContinuationMetadata;
  /** Marks a request the user spoke in a Codex voice conversation. */
  voiceInput?: { realtimeSessionId: string };
  /** Marks a message a side chat sent to its main chat because the user asked it to. */
  sideChat?: { sideSessionId: string };
  /** Provenance on the replacement message created by Run next. */
  replayedFromUnprocessedSteer?: AgentChatUnprocessedReplayMetadata;
  /** Renderer-folded terminal state for the original unprocessed bubble. */
  unprocessedMessageResolution?: AgentChatUnprocessedMessageResolutionMetadata;
  /** Renderer-folded: the CTO's newest `user_message_reaction` on this message. */
  ctoReaction?: { emoji: CtoReactionEmoji };
  /**
   * Marks the continue prompt the host sends for Resume now. That path cancels
   * the durable row itself, and AWAITS the cancellation, before dispatching —
   * so the dispatch commit points must not run their own auto-resume sweep for
   * it. A second cancel there moves the epoch the resume captured and turns a
   * failed send into an unrecoverable one.
   */
  usageLimitResume?: "manual";
  /** Marks the host-authored nudge that accompanies a Work-board drag. */
  boardMove?: AgentChatBoardMoveMetadata;
  /** Marks a PR Watch / Ship wake. Renders as its card, never as a user bubble. */
  prWatchWake?: AgentChatPrWatchWakeMetadata;
  /** Marks a prompt an automation run sent. Renders folded, like a relay. */
  automationRun?: AgentChatAutomationRunMetadata;
  /** Marks a terminal watch wake. Renders as its card, never as a user bubble. */
  terminalWatchWake?: AgentChatTerminalWatchWakeMetadata;
  /**
   * Set only by the host: a person's message the CTO got while a turn was
   * running. The model was told to answer it now with `replyNow` if it asks
   * something; the bubble shows what the person typed (`displayText`).
   */
  ctoMidTask?: true;
  /**
   * Set only by the host: ADE sent the person's failed CTO message again on a
   * fresh context. The same words, already shown once. (Older builds also
   * wrote `reason: "model_fallback"`; readers check only that it is set.)
   */
  ctoResend?: { reason: "overflow" };
  /**
   * Set only by the host: a turn started automatically because the person
   * reacted 👍 to a scout question or 👎 to a scout reply. Hidden as a user
   * bubble on the scout thread since the reaction pill already shows the act.
   */
  ctoReactionAction?: {
    emoji: "👍" | "👎";
    targetKey: string;
    partId?: string;
    quote?: string;
  };
};

export type AgentChatTerminalWatchWakeMetadata = {
  watchId: string;
  terminalId: string;
  card: AdeCardPayload;
};

export type AgentChatPrWatchWakeMetadata = {
  watchId: string;
  prId: string;
  githubPrNumber: number;
  mode: "watch" | "ship";
  card: AdeCardPayload;
};

export type AgentChatScheduledWorkKind =
  | "wakeup"
  | "cron"
  | "loop"
  | "remote_trigger"
  | "background_task";

export type AgentChatScheduledWorkStatus =
  | "scheduled"
  | "paused"
  | "running"
  | "fired"
  | "missed"
  | "completed"
  | "cancelled"
  | "failed"
  | "stopped";

export type AgentChatScheduledWorkOrigin =
  | "schedule_wakeup"
  | "cron"
  | "loop"
  | "action"
  | "remote_trigger"
  | "background_task"
  | "sdk";

/**
 * A file or resource a tool pointed at: what a backgrounded MCP task returned
 * on `task_notification`, or an MCP `resource_link` content item in a tool
 * result (`tool_result.resourceLinks`, which always carries `uri`).
 */
export type AgentChatResourceLink = {
  uri?: string;
  name?: string;
  path?: string;
  /** MCP `resource_link.title`, when the server sent one. */
  title?: string;
  /** MCP `resource_link.mimeType`, when the server sent one. */
  mimeType?: string;
};

/**
 * Cumulative progress published by Claude's dynamic Workflow tool. The host
 * keeps this deliberately provider-shaped: the renderer can show the phases
 * and agent roster when Claude supplies it, while other providers continue to
 * use the ordinary subagent lifecycle fields.
 */
export type AgentChatWorkflowPhase = {
  index: number;
  title: string;
};

/** Inclusive bound for provider-derived workflow text crossing client boundaries. */
export const AGENT_CHAT_WORKFLOW_TEXT_MAX_CHARS = 241;

export type AgentChatWorkflowAgent = {
  key: string;
  index: number;
  name: string;
  status: "running" | "completed" | "failed" | "stopped";
  summary: string;
  /** Real SDK agent id when the provider supplies one. */
  agentId?: string;
  agentType?: string;
  model?: string;
  phaseTitle?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  lastToolName?: string;
  /** ISO time of the agent's newest transcript line, when ADE could read it. */
  lastActivityAt?: string;
};

export type AgentChatWorkflowProgress = {
  phases: AgentChatWorkflowPhase[];
  /** Started or finished agents; queued agents are represented by queuedCount. */
  agents: AgentChatWorkflowAgent[];
  queuedCount: number;
  runningCount: number;
  doneCount: number;
  failedCount: number;
};

/**
 * Durable lifecycle of a user message. A steer writes one row per state on
 * the same `steerId`; the newest row is its state.
 *
 * - `queued`: staged, or put back on the queue.
 * - Codex: `accepted` = the server took it into the live turn, then
 *   `processed` (the model read it) or `unprocessed` (the turn ended first).
 * - Cursor local, OpenCode, Pi: `accepted` = offered to the running turn
 *   ("Steering…"), then `inline` (the turn took it), `queued` (refused and
 *   staged), `delivered` (sent as its own turn), or `failed` (went nowhere).
 * - Claude: `inline` only.
 *
 * `queued` and `accepted` are the only unsettled states; see
 * `isSettledSteerDeliveryState` in `shared/chatTranscript.ts`.
 */
export type AgentChatUserMessageDeliveryState =
  | "queued"
  | "accepted"
  | "processed"
  | "unprocessed"
  | "delivered"
  | "inline"
  | "failed";

/** Why a `context_compact` event ended in `state: "failed"`. */
/**
 * Why a compaction did not happen. `nothing_to_compact`: the agent had no
 * conversation to compact yet (OpenCode's `compaction.unavailable`). It reads
 * as a note, not a failure: no warning, no Retry, the row never says failed.
 */
export type ContextCompactFailReason = "interrupted" | "timed_out" | "teardown" | "provider_error" | "quota" | "nothing_to_compact";

/** What a `generated_media` event made. `model` is a 3D model (GLB, glTF, FBX, USDZ). */
export type GeneratedMediaKind = "image" | "video" | "model";

export type AgentChatEvent =
  | {
      type: "user_message";
      text: string;
      displayText?: string;
      metadata?: AgentChatEventMetadata | null | undefined;
      messageId?: string;
      attachments?: AgentChatFileRef[];
      contextAttachments?: AgentChatContextAttachment[];
      turnId?: string;
      steerId?: string;
      deliveryState?: AgentChatUserMessageDeliveryState;
      processed?: boolean;
      runtime?: AgentChatRuntime;
      /**
       * The `clientSendId` of the send that wrote this message (at most 128
       * characters), so a client finds its own message by id, not by text.
       * Only the first person's message a send writes carries it. Absent: an
       * older host, a send without an id, or a message ADE wrote itself.
       */
      clientSendId?: string;
      /**
       * When the person sent it (ISO, the sending client's clock), set only
       * when that was well before the host wrote it: a send held while the
       * chat's computer woke, or while ADE there started. The bubble shows
       * this time; the envelope's `timestamp` stays when the host wrote it,
       * and ordering and turn timing keep reading that.
       */
      sentAt?: string;
    }
  | {
      /**
       * Durable resolution for a terminal accepted-but-unprocessed steer.
       * Keeping this separate from the replacement user message makes
       * Run next and Dismiss idempotent across retries, app restarts, and
       * different ADE surfaces.
       */
      type: "user_message_resolution";
      steerId: string;
      action: "run_next" | "dismiss";
      state: "completed";
      resolvedAt: string;
      replacementMessageId?: string;
      turnId?: string;
    }
  | {
      /**
       * CTO only: an emoji the CTO put on the person's message instead of a
       * written reply. `targetKey` is `userMessageReactionKey` of that
       * message; a newer reaction on the same key replaces the older one.
       */
      type: "user_message_reaction";
      targetKey: string;
      emoji: CtoReactionEmoji;
      /** True when DAEX synthesized this reaction as a silent-turn fallback on `done`. */
      fallback?: true;
      turnId?: string;
    }
  | {
      /**
       * CTO only: what one turn changed in its rules, skills or memory, one
       * row with an Undo per change. An Undo emits the same `learnId` again
       * with that change marked `undone`; clients draw the newest copy in
       * the place of the first.
       */
      type: "cto_learned";
      learnId: string;
      changes: CtoLearnedChange[];
      turnId?: string;
    }
  | {
      /**
       * CTO only: an emoji the person put on (or removed from) one of the CTO's
       * messages, or on one part of it (`part`). `targetKey` is
       * `assistantMessageReactionKey` of that message; a newer reaction on the
       * same `(targetKey, part?.id)` replaces the older one, and `removed: true`
       * (with `emoji: ""` for older readers) clears it.
       */
      type: "assistant_message_reaction";
      targetKey: string;
      /** Empty string when `removed` is true, so older clients that expect a string safely ignore it. */
      emoji: ChatReactionEmoji | "";
      /** Present when the person removed their reaction. */
      removed?: true;
      /** Present when the reaction targets a selected text span or iOS chunk rather than the whole message. */
      part?: ChatReactionPart;
      /** Never set: a reaction belongs to no turn. Here so turn readers type-check. */
      turnId?: string;
    }
  | {
      type: "text";
      text: string;
      messageId?: string;
      /** Provider-origin timestamp. Display-only; transcript ordering remains envelope-based. */
      originTimestamp?: string;
      turnId?: string;
      itemId?: string;
      /**
       * Provider label for interim narration vs the turn's answer. Only Codex
       * sends it today, and not for every model; absent means unknown.
       */
      phase?: AgentChatTextPhase;
      runtime?: AgentChatRuntime;
      /**
       * Which earlier person message this scout reply answers (shown as a small
       * faint `↩ preview` line when it is not simply answering the newest
       * message right above).
       */
      replyTo?: AgentChatReplyTo;
      /** Renderer-folded: the person's newest whole-message `assistant_message_reaction` on this CTO message. */
      userReaction?: ChatReactionEmoji;
      /** Renderer-folded: the person's active reactions on specific parts of this CTO message. */
      partReactions?: ChatAssistantPartReaction[];
    }
  | {
      type: "tool_call";
      tool: string;
      args: unknown;
      /**
       * The provider's own category for this tool, when its protocol has one
       * (ACP `ToolKind`). Lets activity detection read tools whose names are
       * free text.
       */
      toolKind?: AcpToolKind;
      mcp?: AgentChatMcpToolSource;
      itemId: string;
      logicalItemId?: string;
      parentItemId?: string;
      turnId?: string;
      runtime?: AgentChatRuntime;
    }
  | {
      type: "tool_result";
      tool: string;
      result: unknown;
      mcp?: AgentChatMcpToolSource;
      resultOriginalBytes?: number;
      resultOmittedBytes?: number;
      /**
       * Set only on the mobile wire, by `compactChatEventForMobileWire`, when
       * `result` is a head slice rather than the whole thing. It is the row's
       * cue to offer "Show full result" and fetch it through
       * `chat_tool_result`. Never stored, and never sent to a client that did
       * not announce `mobileChatSlimV1`.
       */
      resultTruncatedForMobile?: boolean;
      itemId: string;
      logicalItemId?: string;
      parentItemId?: string;
      turnId?: string;
      status?: "running" | "completed" | "failed" | "interrupted";
      structured?: unknown;
      toolResultMeta?: unknown;
      /** Web results/pages this tool returned (provider web tools). Bounded by the adapter. */
      sources?: ChatSourceRef[];
      /** Additional refs omitted from the mobile-only source preview. Never stored. */
      sourceRefsOmittedForMobile?: number;
      /**
       * MCP `resource_link` content items in this tool's result, as structured
       * data (`uri` always present), so a host can act on them without
       * scraping `result`. Present only when the provider hands ADE the MCP
       * result content: Codex does, and so does Claude for its `mcp__` tools;
       * see `parseMcpResultResourceLinks`.
       */
      resourceLinks?: AgentChatResourceLink[];
      timedOutAfterMs?: number;
      backgroundCwdHint?: string;
      grepTotals?: {
        files?: number;
        lines?: number;
      };
      /** Grep or Glob hit its time limit, so more matches may exist. */
      searchTimedOut?: boolean;
      runtime?: AgentChatRuntime;
    }
  | {
      type: "file_change";
      path: string;
      diff: string;
      diffOriginalBytes?: number;
      diffOmittedBytes?: number;
      kind: "create" | "modify" | "delete";
      itemId: string;
      logicalItemId?: string;
      turnId?: string;
      status?: "running" | "completed" | "failed";
    }
  | {
      type: "command";
      command: string;
      cwd: string;
      output: string;
      outputOriginalBytes?: number;
      outputOmittedBytes?: number;
      /**
       * How a row that already shows output takes this event's `output`.
       * Absent: appended, or taken as a resend when it starts with the row's
       * text. `whole`: the call's whole output, which replaces the row's text
       * (a finished call whose output streamed, so a client that saw only part
       * of the stream still ends right). `tail`: the end of the output so far,
       * which replaces the row's text only when that text is its end (a client
       * that joined mid-command) and is ignored otherwise.
       */
      outputMode?: "whole" | "tail";
      itemId: string;
      logicalItemId?: string;
      turnId?: string;
      exitCode?: number | null;
      durationMs?: number | null;
      status: "running" | "completed" | "failed";
      /** Codex `!` / `/shell` runs unsandboxed via `thread/shellCommand`. */
      source?: "userShell";
      runtime?: AgentChatRuntime;
    }
  | {
      type: "plan";
      steps: AgentChatPlanStep[];
      turnId?: string;
      explanation?: string | null;
      itemId?: string;
      state?: CodexPlanState;
      streamingText?: string;
    }
  | {
      type: "reasoning";
      text: string;
      textOriginalBytes?: number;
      textOmittedBytes?: number;
      turnId?: string;
      itemId?: string;
      summaryIndex?: number;
      runtime?: AgentChatRuntime;
    }
  | {
      type: "approval_request";
      itemId: string;
      logicalItemId?: string;
      kind: "command" | "file_change" | "tool_call";
      description: string;
      turnId?: string;
      detail?: unknown;
      /**
       * What is actually being asked, when this event carries a
       * `PendingInputRequest`.
       *
       * `kind` above describes the *shape* of the thing being confirmed and has
       * no word for "the agent asked you a question" — so Claude's
       * AskUserQuestion rode this event as a `tool_call` approval, and every
       * downstream surface (push, Activity, the lock screen) offered
       * "Approve/Deny" for something that wants prose. The answer branches were
       * unreachable code.
       *
       * Optional and additive: an event without it is an approval, which is
       * exactly what every build before this one meant by sending one.
       */
      requestKind?: PendingInputKind;
    }
  | {
      type: "pending_input_resolved";
      itemId: string;
      resolution: "accepted" | "declined" | "cancelled";
      /**
       * What the user actually sent, so the transcript receipt can read it back
       * after a reload instead of showing a bare "answered".
       *
       * Sanitized by `sanitizeAnswersForTranscript` before it is written: an
       * `isSecret` question contributes no key at all (this event is durable
       * and replicates to every paired device), and the payload is capped so a
       * pasted essay cannot become an oversized synced event.
       */
      answers?: Record<string, string | string[]>;
      turnId?: string;
    }
  | {
      type: "status";
      turnStatus: "started" | "completed" | "interrupted" | "failed";
      turnId?: string;
      message?: string;
      /** True while a silent background wake (e.g. reaction) has not yet produced visible output or work. */
      silentTurn?: boolean;
    }
  | {
      type: "delegation_state";
      contract: DelegationContract;
      message?: string;
      turnId?: string;
    }
  | {
      type: "error";
      message: string;
      detail?: string;
      turnId?: string;
      itemId?: string;
      errorInfo?: string | {
        category: "auth" | "rate_limit" | "budget" | "network" | "busy" | "unknown" | "agent_cli_missing" | "agent_cli_auth";
        code?: AdeRecoveryErrorCode;
        provider?: string;
        model?: string;
        presentation?: ChatErrorPresentation;
        resumeFailure?: {
          kind: AgentChatResumeFailureKind;
          rolloutFileFound: boolean | null;
          detail: string;
        };
        agentCli?: {
          agent: string;
          displayName: string;
          /** `missing`: ADE's pinned copy is not on the chat's machine (the card offers Download/Retry). */
          category: "missing" | "unauthenticated";
          authCommand: string;
          /**
           * The provider inside the agent whose sign-in needs doing again, when
           * it is not the agent's own (Pi's xAI after its refresh was refused).
           */
          signInTarget?: string;
        };
      };
      /**
       * Codex's typed cause (`codexErrorInfo`, normalized), kept when a card
       * replaced it in `errorInfo`, so the failure kind still reads it.
       */
      codexErrorKind?: string;
      runtime?: AgentChatRuntime;
    }
  | {
      type: "done";
      turnId: string;
      status: "completed" | "interrupted" | "failed";
      model?: string;
      modelId?: ModelId;
      /** Canonical model used for provider billing/pricing resolution. */
      canonicalModel?: string;
      /** API route that served the model (firstParty, bedrock, vertex, etc.). */
      modelProvider?: string;
      usage?: {
        inputTokens?: number | null;
        outputTokens?: number | null;
        cacheReadTokens?: number | null;
        cacheCreationTokens?: number | null;
        /** Reasoning/thinking output tokens (Codex/Droid/OpenCode/Claude). */
        reasoningTokens?: number | null;
        /**
         * Claude ModelUsage.thinkingTokens. Already counted inside outputTokens —
         * display-only; never add to a total, sum, or cost.
         */
        thinkingTokens?: number | null;
        /** Effective context window for the model that produced this turn, when the runtime reports one. */
        contextWindow?: number | null;
        /**
         * Context occupancy after the turn: the input side (uncached input +
         * cache read + cache write) of the turn's LAST model request. Unlike the
         * token totals above, which sum every request in the turn, this is what
         * the next request starts from.
         */
        contextTokens?: number | null;
        /** Subset of `cacheCreationTokens` written with a one-hour TTL (Anthropic only). */
        cacheWrite1hTokens?: number | null;
        /** Model requests made during the turn, when the runtime counts them. */
        requestCount?: number | null;
        /** When the turn's last model request started (Claude times its prompt cache from here). */
        lastRequestStartedAt?: string | null;
      };
      costUsd?: number | null;
      /**
       * Where `costUsd` came from: the provider's own billing figure, or ADE's
       * list-price math over the token counts.
       */
      costSource?: "provider" | "list_price";
      /**
       * The model that actually answered, when the runtime reports one that
       * differs from or refines the requested `model` (an "auto" pick, a
       * reroute, a build variant such as `grok-4.5-build`).
       */
      servedModel?: string | null;
      /** The login, key, or local endpoint that paid for the turn. */
      account?: AgentChatUsageAccount;
      /**
       * What the turn cost in the plan's own unit, when the provider reports
       * one. A router prices a subscription turn against plan headroom with
       * this, not dollars.
       */
      planUsage?: AgentChatPlanUsage[];
      /** Helper agents' usage from the provider's ledger, kept apart from `usage`. */
      subagentUsage?: AgentChatDoneSubagentUsage[];
      /** How the usage above was obtained; absent means `measured`. */
      usageConfidence?: AgentChatUsageConfidence;
      /**
       * Which price table priced this Claude turn: list, managed-settings, or
       * unknown (costUsd is then a guess). Recorded only; not used for billing.
       */
      costBasis?: "list" | "managed" | "unknown";
      /** HTTP status attached to an SDK terminal API error (notably 429/529). */
      apiErrorStatus?: number | null;
      /** Why fast mode was disabled for this result, when reported by Claude. */
      fastModeDisabledReason?: string;
      /** Provider UUID of the user message this result acknowledges. */
      userMessageUuid?: string;
      /** Wall-clock timestamp at which the provider request was sent. */
      requestSentWallMs?: number;
      /**
       * User-initiated sends still waiting in Claude's command queue when this
       * result was produced. 0 means none pending. Absent on older CLIs.
       */
      queuedTurnCount?: number;
      // Set only at render time when multiple done events from one cancellation
      // (parent + subagents) are consolidated into a single row.
      subagentStoppedCount?: number;
      terminalReason?: string;
      terminalReasonSource?: "sdk";
      runtime?: AgentChatRuntime;
      /**
       * Stamped by the brain when the turn ended telling the person nothing:
       * the CTO closed it with `noReply`, answered with a reaction only, or it
       * was the hidden review turn. The completion chime stays silent for it.
       */
      quiet?: true;
      /**
       * Stamped by the brain when the chat is a subagent another chat spawned
       * (`spawnKind: "subagent"`). The completion chime skips it unless the
       * person has it open.
       */
      subagent?: true;
    }
  | {
      type: "activity";
      activity: "thinking" | "working" | "editing_file" | "running_command" | "searching" | "reading" | "tool_calling" | "web_searching" | "spawning_agent";
      detail?: string;
      /**
       * The detail is written for people (a Copilot Fusion pass, Muse's
       * reviewer), so the live working line says it instead of the bare verb.
       */
      showDetail?: true;
      /** True only for the host-generated, live-only provider retry status. */
      providerRetry?: true;
      turnId?: string;
      runtime?: AgentChatRuntime;
    }
  | {
      type: "tokens";
      turnId: string;
      itemId?: string;
      runtime?: AgentChatRuntime;
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      /** Reasoning/thinking tokens, a subset of `outputTokens` where the runtime reports them. */
      reasoningTokens?: number;
      contextWindow?: number;
    }
  /**
   * Generic ADE-emitted chat card. One wire contract, three renderers
   * (desktop / iOS); `variant` selects the rich rendering and every
   * surface degrades to `fallbackText` + deeplink for a variant it does not
   * know. `cardId` is identity — a repeat emit MERGES into the row already in
   * the transcript rather than appending a duplicate, so a card can track a
   * long-running thing (CI, a build, an artifact pull) in one chronological
   * row. See `../adeCard.ts` for the payload and its helpers.
   */
  | ({ type: "ade_card" } & AdeCardPayload)
  | {
      type: "cloud_artifact";
      turnId: string;
      itemId: string;
      agentId: string;
      runId: string;
      path: string;
      lanePath: string;
      mimeType?: string | null;
      sizeBytes?: number;
    }
  | {
      type: "cloud_status";
      turnId: string;
      runId: string;
      status: AgentChatCloudRunStatus;
      detail?: string | null;
      gitBranch?: string | null;
      prUrl?: string | null;
    }
  | {
      type: "step_boundary";
      stepNumber: number;
      turnId?: string;
    }
  | {
      type: "todo_update";
      items: Array<{
        id: string;
        description: string;
        status: "pending" | "in_progress" | "completed";
        /** Claude's present-continuous label ("Running tests") for the running item. */
        activeForm?: string;
        /**
         * The provider cancelled this item (OpenCode/Cursor `cancelled`). The
         * wire status stays `completed` because older clients (iOS decodes the
         * status as a closed enum) know no cancelled state.
         */
        cancelled?: true;
      }>;
      turnId?: string;
    }
  | {
      type: "subagent_started";
      taskId: string;
      agentId?: string;
      /** Runtime provider of an ADE chat spawned as this child. Runtime-native
       * agents leave this unset and inherit their host session's provider. */
      provider?: string;
      /** True when a settled spawned child (a tracked CLI or a chat) starts a new run. */
      resumed?: boolean;
      /** Claude SDK parent session that owns this native child transcript. */
      providerSessionId?: string;
      parentAgentId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      parentToolUseId?: string | null;
      description: string;
      background?: boolean;
      taskType?: "subagent" | "background" | "local_workflow" | "cron" | "other";
      spawnKind?: AgentChatSpawnKind;
      /**
       * A spawned ADE chat that started read-only (`permissionMode "plan"`):
       * a background helper, not a task of its own. The CTO thread groups it
       * with native background subagents.
       */
      readOnly?: boolean;
      workflowName?: string;
      workflowProgress?: AgentChatWorkflowProgress;
      /** SDK spawn_depth when the host publishes it; 0 is the top-level agent. */
      spawnDepth?: number;
      resourceLinks?: AgentChatResourceLink[];
      turnId?: string;
    }
  | {
      type: "subagent_progress";
      taskId: string;
      agentId?: string;
      /** Explicit child provider when this lifecycle row belongs to an ADE chat. */
      provider?: string;
      parentAgentId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      parentToolUseId?: string | null;
      description?: string;
      summary: string;
      usage?: AgentChatSubagentUsage;
      lastToolName?: string;
      taskType?: "subagent" | "background" | "local_workflow" | "cron" | "other";
      workflowName?: string;
      workflowProgress?: AgentChatWorkflowProgress;
      spawnDepth?: number;
      resourceLinks?: AgentChatResourceLink[];
      /**
       * Why this subagent is parked, when it is waiting on something the user
       * must resolve (an OpenCode permission card). A progress event without it
       * clears a previously reported blocked state.
       */
      blockedReason?: string | null;
      turnId?: string;
    }
  | {
      type: "subagent_result";
      taskId: string;
      agentId?: string;
      /** Explicit child provider when this lifecycle row belongs to an ADE chat. */
      provider?: string;
      parentAgentId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      parentToolUseId?: string | null;
      status: "completed" | "failed" | "stopped";
      summary: string;
      finalSummary?: string;
      /**
       * WHO stopped this agent. Absent on every event written before this field
       * existed and on every client that does not read it, which is why the
       * card falls back to "unknown" rather than to "you interrupted".
       */
      stopSource?: AgentChatStopSource;
      /** One plain clause naming the cause, for a non-user stop. Distinct from the provider runtime's turn.completed `stopReason`. */
      stopReason?: string;
      usage?: AgentChatSubagentUsage;
      taskType?: "subagent" | "background" | "local_workflow" | "cron" | "other";
      workflowName?: string;
      worktreePath?: string;
      worktreeBranch?: string;
      totalTokens?: number;
      toolUseCount?: number;
      spawnDepth?: number;
      resourceLinks?: AgentChatResourceLink[];
      workflowProgress?: AgentChatWorkflowProgress;
      turnId?: string;
    }
  | {
      type: "subagent.started";
      agentId: string;
      provider?: string;
      parentToolUseId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      description?: string;
      background?: boolean;
      turnId?: string;
    }
  | {
      type: "subagent.progress";
      agentId: string;
      provider?: string;
      parentToolUseId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      text?: string;
      tokens?: number;
      lastToolName?: string;
      turnId?: string;
    }
  | {
      type: "subagent.completed";
      agentId: string;
      provider?: string;
      parentToolUseId?: string | null;
      agentType?: string;
      model?: string | null;
      reasoningEffort?: string | null;
      label?: string | null;
      summary: string;
      status?: "completed" | "failed" | "stopped";
      usage?: {
        totalTokens?: number;
        toolUses?: number;
        durationMs?: number;
      };
      turnId?: string;
    }
  // ── Droid AGI mission events (orchestrator mode) ──────────────────────────
  // Emitted only when a Droid session runs in AGI/orchestrator mode. They drive
  // the Missions tab; non-AGI runtimes never emit them.
  | {
      type: "mission_state";
      state: AgentChatMissionState;
      turnId?: string;
    }
  | {
      type: "mission_features";
      /** The full current feature checklist (replaces, not appends). */
      features: AgentChatMissionFeature[];
      turnId?: string;
    }
  | {
      type: "mission_progress";
      /** The full current progress log (replaces, not appends). */
      entries: AgentChatMissionProgressEntry[];
      turnId?: string;
    }
  | {
      type: "structured_question";
      question: string;
      options?: Array<{ label: string; value: string }>;
      itemId: string;
      turnId?: string;
    }
  | {
      type: "tool_use_summary";
      summary: string;
      toolUseIds: string[];
      turnId?: string;
    }
  | {
      type: "scheduled_work_update";
      id: string;
      kind: AgentChatScheduledWorkKind;
      status: AgentChatScheduledWorkStatus;
      origin?: AgentChatScheduledWorkOrigin;
      title?: string;
      summary?: string;
      accountLabel?: string;
      prompt?: string;
      reason?: string;
      cron?: string;
      nextRunAt?: string;
      lastRunAt?: string;
      firedAt?: string;
      late?: boolean;
      recurring?: boolean;
      durable?: boolean;
      sourceToolUseId?: string;
      sourceTaskId?: string;
      turnId?: string;
      error?: string;
      /**
       * WHO ended this work, for a terminal (`stopped`/`cancelled`) row that
       * nobody asked to end. Same contract as `subagent_result.stopSource`:
       * additive and optional, so an older client that never reads it still
       * renders the terminal status correctly and only loses the attribution.
       * Written by the stale-run reconcile when the process that owned a
       * background command exited without reporting.
       */
      stopSource?: AgentChatStopSource;
      /** One plain clause naming the cause, for a non-user stop. */
      stopReason?: string;
    }
  | {
      type: "transcript_retraction";
      messageIds: string[];
      reason?: "model_refusal_fallback" | "assistant_supersedes" | "provider";
      replacementMessageId?: string;
      turnId?: string;
    }
  | {
      type: "context_compact";
      trigger: "manual" | "auto" | "ade_fallback";
      preTokens?: number;
      postTokens?: number;
      tokensRemoved?: number;
      durationMs?: number;
      provider?: AgentChatCompactProvider;
      detection?: AgentChatCompactDetection;
      /** Stable merge key for started→completed pairs that may land on different turns. */
      compactionId?: string;
      /** After the second compaction in a session, surfaces as "(N× this session)" in the pill. */
      sessionCompactionCount?: number;
      // Lifecycle of the compaction. Runtimes that expose a begin signal (Claude's
      // `compacting` status, OpenCode's compaction part) emit a "started" event when
      // compaction begins and a "completed" event when it ends, so the UI can show a
      // live "compacting…" indicator instead of only the finished result. Omitted by
      // legacy/completion-only sources (treated as "completed"). "failed" covers
      // interrupt, teardown, and a wall-clock stall so the divider cannot spin forever.
      state?: "started" | "completed" | "failed";
      failReason?: ContextCompactFailReason;
      failDetail?: string;
      summary?: string;
      /** No summary could be written, so the provider kept a shortened copy of the chat. */
      fallback?: boolean;
      accountLabel?: string;
      turnId?: string;
    }
  | {
      type: "codex_context_compaction";
      turnId: string;
      state: "started" | "completed" | "failed";
      trigger: "manual" | "auto";
      compactionId?: string;
      failReason?: ContextCompactFailReason;
      failDetail?: string;
      summary?: string;
      accountLabel?: string;
    }
  | {
      type: "codex_safety_buffering";
      state: CodexSafetyBufferingState;
      turnId?: string;
    }
  | {
      type: "codex_moderation_metadata";
      metadata: CodexModerationMetadata;
      turnId?: string;
    }
  | {
      type: "turn_diagnostics";
      turnId?: string;
      moderationChecks?: number;
      optionalIntegrationFailures?: Array<{
        integration: string;
        message?: string | null;
      }>;
    }
  | {
      /** Legacy: only in saved chats. New Codex sleeps are `tool_call`/`tool_result` rows. */
      type: "codex_sleep";
      itemId: string;
      turnId?: string;
      durationMs?: number | null;
      status: "running" | "completed" | "failed";
    }
  | {
      type: "context_usage";
      usage: AgentChatContextUsage;
      origin?: "command" | "live" | "compact" | "snapshot";
      state?: AgentChatContextUsageState;
      /** Monotonic within one Claude runtime; rejects stale async snapshots. */
      sampleId?: number;
      capturedAt?: string;
      turnId?: string;
    }
  | {
      type: "conversation_reset";
      newConversationId: string;
      turnId?: string;
    }
  | {
      type: "interrupt_receipt";
      stillQueuedUuids: string[];
      cancelledUuids?: string[];
      stopMode?: AgentChatStopMode;
      recoveryId?: string;
      known: Array<{ uuid: string; preview: string; steerId?: string }>;
      turnId?: string;
    }
  | {
      type: "queue_recovery";
      recoveryId: string;
      state: "available" | "restored" | "expired";
      messageCount: number;
      expiresAt: string;
      stopMode: AgentChatStopMode;
      restoredSteers?: Array<{
        steerId: string;
        text: string;
        attachments?: AgentChatFileRef[];
        contextAttachments?: AgentChatContextAttachment[];
      }>;
      turnId?: string;
    }
  | {
      /**
       * The staged queue's full order after a reorder. Surfaces that list
       * queued messages sort by it; ids it does not name keep their place after
       * the named ones.
       */
      type: "queue_reordered";
      steerIds: string[];
      turnId?: string;
    }
  | {
      type: "command_lifecycle";
      commandUuid: string;
      status: "queued" | "started" | "completed" | "cancelled" | "discarded";
      preview?: string;
      steerId?: string;
      turnId?: string;
    }
  | {
      type: "claude_goal_updated";
      goal: ClaudeActiveGoal;
      turnId?: string;
    }
  | {
      type: "claude_goal_cleared";
      turnId?: string;
      /** A `goal_reached` / `goal_blocked` notice says how the goal ended, so no chip is drawn for this. */
      announced?: boolean;
    }
  | {
      /**
       * The chat's goal, for every provider that has one (`shared/chatGoals.ts`).
       * Codex, Claude and Copilot still write their own `codex_goal_*` /
       * `claude_goal_*` events; readers go through `reduceChatGoalEvent`.
       */
      type: "goal_updated";
      goal: ChatGoal;
      turnId?: string;
      /** A `goal_reached` / `goal_blocked` notice says this goal ended, so no chip is drawn for this. */
      announced?: boolean;
    }
  | {
      type: "goal_cleared";
      turnId?: string;
    }
  | {
      type: "api_retry";
      attempt: number;
      maxRetries: number;
      retryDelayMs: number;
      errorStatus: number | null;
      turnId?: string;
    }
  | {
      type: "system_notice";
      noticeKind: "auth" | "rate_limit" | "hook" | "file_persist" | "info" | "provider_health" | "thread_error" | "warning" | "error" | "config";
      severity?: "info" | "warning" | "error";
      /**
       * Free-form marker for a notice a surface treats specially, such as
       * `claude_keychain_retry`: Claude's sign-in hit a keychain that was not
       * answering, and ADE is trying that turn once more.
       */
      status?: string;
      message: string;
      /**
       * A chat this notice points at, so every surface can offer to open it
       * (the plan handoff names the chat the approved plan went to). Not a
       * deeplink in the text: a quiet notice line draws its own control.
       */
      openSessionId?: string;
      detail?: string | AgentChatNoticeDetail;
      /** Present only on `status: "voice_session"`; see `AgentChatVoiceSession`. */
      voiceSession?: AgentChatVoiceSession;
      /** A notice about a provider sign-in; see `AgentChatProviderLoginNotice`. */
      providerLogin?: AgentChatProviderLoginNotice;
      /**
       * Present only on `status: "history_row_omitted"`: the transcript row
       * this display-only stand-in replaces. `offset` (the row's byte offset)
       * makes two stand-ins with the same text distinct; `eventType` is absent
       * when the row was too large to parse.
       */
      omittedRow?: { offset: number; bytes: number; eventType?: string };
      steerId?: string;
      turnId?: string;
    }
  | {
      /** A completed provider/model transition in this chat's transcript. */
      type: "model_handoff";
      fromProvider: AgentChatProvider;
      toProvider: AgentChatProvider;
      fromModelId?: ModelId;
      toModelId?: ModelId;
      turnId?: string;
    }
  | {
      type: "completion_report";
      report: AgentChatCompletionReport;
      turnId?: string;
    }
  | {
      /**
       * Data-only: sources an assistant message cited (Claude text-block
       * citations, Codex memory citations, ACP resource links). No transcript
       * row on any surface; Sources, the turn chip, and the fold count read it.
       */
      type: "sources";
      sources: ChatSourceRef[];
      /** Additional refs omitted from the mobile-only source preview. Never stored. */
      sourceRefsOmittedForMobile?: number;
      itemId?: string;
      turnId?: string;
    }
  | {
      type: "web_search";
      query: string;
      action?: string;
      actions?: CodexWebSearchAction[];
      results?: CodexWebSearchResult[];
      resultsTotal?: number;
      itemId: string;
      logicalItemId?: string;
      turnId?: string;
      status: "running" | "completed" | "failed";
    }
  | {
      type: "auto_approval_review";
      targetItemId: string;
      reviewStatus: "started" | "completed";
      /** One line naming what was reviewed (`codexAutoReviewActionSummary`). */
      action?: string;
      /** The reviewer's rationale. */
      review?: string;
      /** Codex's review id; with a denied `verdict`, `codexAutoReviewItemId(reviewId)` approves it anyway. */
      reviewId?: string;
      verdict?: "approved" | "denied" | "timedOut" | "aborted";
      riskLevel?: "low" | "medium" | "high" | "critical";
      /** The person may approve this denied action through Codex (`thread/approveGuardianDeniedAction`). */
      overridable?: boolean;
      /** The core assessment event an "Approve anyway" sends back to Codex; read by the brain only. */
      codexOverride?: { threadId: string; event: Record<string, unknown> };
      turnId?: string;
    }
  | {
      type: "prompt_suggestion";
      suggestion: string;
      turnId?: string;
    }
  | {
      type: "codex_image_generation";
      itemId: string;
      turnId?: string;
      prompt?: string | null;
      revisedPrompt?: string | null;
      result?: string | null;
      /** Local filesystem path if Codex saved the image to disk; null when the result is purely a URL/data URI. */
      savedPath?: string | null;
      /** OpenAI attachment-store id (Codex 0.164+). Not viewable here; set when Codex sent no inline result. */
      fileId?: string | null;
      /** Local images an edit read, in order (Codex 0.164+). */
      inputImagePaths?: string[];
      /** Metadata when a large inline data URI was omitted from durable history or mobile sync. */
      resultOriginalBytes?: number;
      resultOmittedBytes?: number;
      status: "running" | "completed" | "failed";
    }
  | {
      type: "codex_image_view";
      itemId: string;
      turnId?: string;
      path?: string | null;
      url?: string | null;
      title?: string | null;
      /** Metadata when a large inline data URI was omitted from durable history or mobile sync. */
      urlOriginalBytes?: number;
      urlOmittedBytes?: number;
      status: "running" | "completed" | "failed";
    }
  | {
      /**
       * Media an agent generated: an image, a video or a 3D model, from any
       * provider (`shared/generatedMedia.ts`). One card renders it whatever
       * the provider. A later event with the same `itemId` updates it in
       * place, so a background job (OpenCode `generate_video`) settles the
       * card it started even when the result arrives turns later.
       */
      type: "generated_media";
      itemId: string;
      turnId?: string;
      mediaKind: GeneratedMediaKind;
      status: "running" | "completed" | "failed";
      prompt?: string | null;
      /** Files saved on the chat's machine, absolute paths; the first is the media itself. */
      paths?: string[];
      /** An http(s) or data URL the provider gave instead of (or beside) a file. */
      url?: string | null;
      /** An image to show for a video or a model (the provider's preview render). */
      posterPath?: string | null;
      /** The provider's job id for a background generation. */
      jobId?: string | null;
      /** The tool that made it (`generate_video`, `image_generation`), for the label only. */
      tool?: string | null;
      error?: string | null;
      /** Metadata when a large inline data URI was omitted from durable history or mobile sync. */
      urlOriginalBytes?: number;
      urlOmittedBytes?: number;
    }
  | {
      type: "codex_token_usage";
      usage: CodexThreadTokenUsage;
      turnId?: string;
    }
  | {
      type: "codex_turn_stalled";
      turnId: string;
      threadId?: string;
      reason: "no_output" | "no_progress" | "waiting_on_input" | "waiting_on_approval" | "app_server_state_unknown";
      message: string;
      recoveryOptions?: Array<"wait" | "steer" | "interrupt_retry_same_thread" | "restart_resume_thread">;
      sourceSessionId?: string;
      parentSessionId?: string;
      detectedAt?: string;
      turnStartedAt?: string;
      lastProgressAt?: string;
      automaticRecoveryAttempted?: boolean;
      /**
       * The chat's provider when this row was built from a `turn_health` card
       * (the renderer folds both into one card). Absent: Codex.
       */
      provider?: string;
    }
  | {
      /**
       * Provider-neutral turn-health contract. Codex-specific events remain
       * readable for backwards compatibility, while new surfaces should prefer
       * this event when both are present.
       */
      type: "turn_health";
      provider: string;
      turnId: string;
      state: "stalled";
      reason: "no_output" | "no_progress" | "waiting_on_input" | "waiting_on_approval" | "runtime_state_unknown";
      message: string;
      turnStartedAt: string;
      lastProgressAt: string;
      detectedAt: string;
      recoveryCount: number;
      supportedActions: AgentChatTurnRecoveryAction[];
      automaticRecoveryAttempted: boolean;
      /** Owning child chat when this health event is mirrored into a parent. */
      sourceSessionId?: string;
    }
  | {
      type: "codex_turn_recovery";
      turnId: string;
      action: "restart_resume_thread";
      state: "recovering" | "recovered" | "failed";
      message: string;
      automatic: boolean;
      at: string;
    }
  | {
      type: "turn_recovery";
      provider: string;
      turnId: string;
      action: AgentChatTurnRecoveryAction;
      state: "recovering" | "recovered" | "failed";
      message: string;
      automatic: boolean;
      at: string;
      recoveryCount: number;
    }
  | {
      type: "codex_thread_deleted";
      threadId: string;
      turnId?: string;
    }
  | {
      type: "codex_goal_updated";
      goal: CodexThreadGoal | null;
      updateKind?: CodexThreadGoalUpdateKind;
      turnId?: string;
      /** A `goal_reached` / `goal_blocked` notice says this goal ended, so no chip is drawn for this. */
      announced?: boolean;
    }
  | {
      type: "codex_goal_cleared";
      turnId?: string;
    }
  | {
      type: "turn_diff_summary";
      turnId: string;
      beforeSha: string;
      afterSha: string;
      files: TurnDiffFile[];
      totalAdditions: number;
      totalDeletions: number;
      /**
       * Paths in `files` that already had uncommitted changes when the turn
       * started. A file rewind must not restore these from `beforeSha`: that
       * would erase work the turn did not make. Absent on summaries written
       * before ADE recorded it, and when the pre-turn snapshot failed.
       */
      dirtyAtStart?: string[];
    }
  | {
      /**
       * Transient push event signalling a change to a chat session's
       * summary-level metadata (title, manuallyNamed). Not persisted to
       * the transcript — purely a renderer-state patch so the chat header
       * can refresh without a full session list re-fetch.
       */
      type: "session_meta_updated";
      title?: string;
      /** The chat's other-machine work changed (`AgentChatRemoteWorkUse`), whole. */
      remoteWork?: AgentChatRemoteWorkUse[];
      /** The tools the chat uses now changed (`shared/sessionToolUse.ts`), whole; empty when none. */
      toolUse?: SessionToolUse[];
      manuallyNamed?: boolean;
      claudeTag?: string | null;
      /** What Claude mods draw for this chat right now, whole. Never stored. */
      claudePluginUi?: ClaudePluginUiSnapshot;
      /**
       * The shell password prompts open on this chat right now (what asked,
       * never an answer), whole. Never stored or sent to sync clients.
       */
      copilotShellAuth?: CopilotShellAuthPrompt[];
      /** Signals that persisted envelope history changed and open views must refetch. */
      historyInvalidated?: boolean;
      /**
       * The chat's new `historyGeneration`, sent alongside `historyInvalidated`
       * when an in-place rewrite bumped it. A client holding a cache for an
       * older generation must drop it.
       */
      historyGeneration?: number;
      /** A PR watch on this chat started or stopped, so its row must re-read. Not chat activity. */
      prWatchChanged?: true;
      /**
       * The chat's model, preset or effort changed (a person, an agent, the
       * CLI, a fallback, the provider itself). All five come together, so
       * every open copy of the chat shows the chat's own model, not the one it
       * opened with.
       */
      provider?: AgentChatProvider;
      model?: string;
      modelId?: ModelId | null;
      presetId?: string | null;
      reasoningEffort?: string | null;
      // Permission/interaction mode fields — emitted when a client (e.g. iOS)
      // changes the mode via updateSession so other renderers patch their
      // composer state without waiting for a turn-lifecycle event. All optional
      // and backward-compatible; a title-only emit carries none of them.
      permissionMode?: AgentChatPermissionMode;
      interactionMode?: AgentChatInteractionMode | null;
      /** Accepted mode for the active Codex turn; null clears the prior turn's mode. */
      codexEffectiveCollaborationMode?: AgentChatCodexCollaborationMode | null;
      claudePermissionMode?: AgentChatClaudePermissionMode;
      codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
      codexSandbox?: AgentChatCodexSandbox;
      codexConfigSource?: AgentChatCodexConfigSource;
      opencodePermissionMode?: AgentChatOpenCodePermissionMode;
      droidPermissionMode?: AgentChatDroidPermissionMode;
      copilotPermissionMode?: AgentChatCopilotPermissionMode;
      copilotContextTier?: AgentChatCopilotContextTier;
      copilotAutoTier?: AgentChatCopilotAutoTier | null;
      copilotAutoTierPending?: boolean;
      claudeGoal?: ClaudeActiveGoal | null;
      musePermissionMode?: AgentChatMusePermissionMode;
      devinPermissionMode?: AgentChatDevinPermissionMode;
      cursorModeId?: string | null;
      cursorModeSnapshot?: AgentChatCursorModeSnapshot;
      cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
      acpPermissionMode?: AgentChatAcpPermissionMode;
      acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
      /**
       * Usage-limit resume state, patched live on every transition (arm, fire,
       * cancel, pause, opt-out/in, heal). Explicit `null` means the limit is
       * over; the key being absent means this patch is about something else.
       * See `AgentChatUsageLimitResume`.
       */
      usageLimitResume?: AgentChatUsageLimitResume | null;
      /** The chat's fallback chain changed (set, cleared, or removed by a model change); null means none. */
      fallbackChain?: AgentChatFallbackChain | null;
      /** The chain's live state changed (a move, a return, a pending move). */
      fallbackChainState?: AgentChatFallbackChainState | null;
      /** The chat moved to this provider account (a user switch or a usage-limit move). */
      instanceId?: string;
      spawnKind?: AgentChatSpawnKind;
      subagentTakeoverPromptShownAt?: string | null;
      /** The chat's parent changed; null means it no longer has one. */
      orchestrationParentSessionId?: string | null;
      /** This chat's side chat opened (its id) or ended (null). See `shared/sideChat.ts`. */
      sideChatSessionId?: string | null;
      /**
       * The chat's full list of pending thread comments, sent after every
       * change. Absent means this patch is about something else.
       */
      threadComments?: ChatThreadComment[];
      // Accept turnId for uniformity with other variants — ignored by handlers.
      turnId?: string;
    };

/**
 * How a chat session's last settled turn ended, when it ended badly.
 *
 * `context_overflow` is the one failure that describes the CONVERSATION rather
 * than the turn: the thread is too large for its model and every later turn
 * will fail the same way until it gets a fresh thread. Everything else is a
 * single turn's bad luck.
 */
export type AgentChatLastTurnFailure = {
  kind: "context_overflow" | "error";
  message: string;
  at: string;
  turnId?: string | null;
};

/** What the last settled turn said about how full the thread is. */
export type AgentChatSessionContextHealth = {
  /** 0..100 occupancy of the model's context window, when the runtime reports one. */
  occupancyPct: number | null;
  /** Consecutive settled turns at or above the rotation high-water mark. */
  aboveHighWaterTurns: number;
  /** True once a compaction — natural or ADE's fallback — has run in this thread. */
  compactionSeen: boolean;
  updatedAt: string;
};

/**
 * Occupancy above which a settled turn counts toward the high-water streak.
 *
 * 80% is chosen because compaction has usually already run by then and cannot
 * win back much more; the remaining fifth is the margin one large turn can
 * spend. Below this the thread is simply busy, not endangered.
 */
export const AGENT_CHAT_CONTEXT_ROTATION_PCT = 80;

/**
 * Does this failure say the CONVERSATION is too big, rather than that one turn
 * went wrong?
 *
 * The provider sentences are not ours and they are not stable, so this is a
 * pattern rather than an equality — but it is read in exactly one place (the
 * turn-health record written when a turn settles) and never used to choose what
 * the CTO says out loud. The compaction refusal is included because it is the
 * SECOND half of the same event: ADE tried to shrink the thread and could not,
 * which is the strongest possible statement that this thread is finished.
 */
export function isContextOverflowFailureText(value: string | null | undefined): boolean {
  if (typeof value !== "string" || !value.trim().length) return false;
  return /prompt.{0,20}too long|context.{0,30}(?:overflow|window|length)|maximum context|too many tokens|could not be reduced below the context limit/i
    .test(value);
}

/**
 * How a blocking `runSessionTurn` ended.
 *
 * The provider's three terminal statuses, plus `skipped` for the two paths that
 * never reach a provider at all (empty text, and a message the send pipeline
 * declined to prepare). A caller that speaks the answer aloud needs this: a
 * failed turn's `outputText` is its error message, and reading that out is how
 * a CTO ends up saying "Prompt is too long" in its own voice.
 */
export type AgentChatBackgroundTurnStatus = "completed" | "interrupted" | "failed" | "skipped";

/** What a blocking `runSessionTurn` hands back. Named so the collector that
 *  fulfils it and the function that declares it cannot drift apart. */
export type AgentChatBackgroundTurnResult = {
  sessionId: string;
  provider: AgentChatProvider;
  model: string;
  modelId?: string;
  outputText: string;
  status: AgentChatBackgroundTurnStatus;
  /** The provider's own failure sentence, for logs. Never spoken to a user. */
  errorMessage?: string | null;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheCreationTokens?: number | null;
  };
  turnId?: string;
  threadId?: string;
  sdkSessionId?: string | null;
};

export type AgentChatEventEnvelope = {
  sessionId: string;
  timestamp: string;
  event: AgentChatEvent;
  sequence?: number;
  /**
   * Set only on a folded replay row (a run of adjacent streaming deltas
   * collapsed into one envelope by the snapshot fold): the `sequence` of the
   * first delta in the run. `sequence` carries the last one, so the row covers
   * `[sequenceStart, sequence]`. Absent means the row covers `sequence` alone.
   */
  sequenceStart?: number;
  provenance?: {
    messageId?: string;
    providerMessageId?: string;
    providerParentAgentId?: string | null;
    providerOrigin?: string | null;
    providerSupersedes?: string[];
    providerRetractedMessageIds?: string[];
    threadId?: string | null;
    role?: "user" | "orchestrator" | "worker" | "agent" | null;
    targetKind?: string | null;
    sourceSessionId?: string | null;
    /** Source-side sequence and handoff id make imported transcript appends retry-safe. */
    sourceSequence?: number;
    crossMachineHandoffId?: string;
    /**
     * True when the fork that imported this envelope carried the conversation
     * as a transcript replay rather than a provider-side fork. A native fork
     * keeps its own history on the provider, so the source transcript is NOT a
     * safe thing to re-seed it from.
     */
    replayFork?: boolean;
    attemptId?: string | null;
    stepKey?: string | null;
    laneId?: string | null;
    runId?: string | null;
    /**
     * True when `timestamp` is a deterministic ordering placeholder rather than
     * a provider or local wall-clock time. Set by the subagent transcript
     * builder when the provider handed back no real time for the row. Clients
     * still ORDER by `timestamp`; they must not display it.
     */
    timestampSynthetic?: boolean;
  };
  /**
   * Set by the renderer on a row read from an ADE Cloud chat's saved copy,
   * which redacts and cuts what it stores. Such a row gives way to the live
   * row it was copied from (`reconcileAgentChatSavedCopies`). Never on the wire.
   */
  savedCopy?: true;
};

export type AgentChatEventHistorySnapshot = {
  sessionId: string;
  events: AgentChatEventEnvelope[];
  /**
   * True when any history was omitted from this snapshot, either because the
   * transcript tail was bounded or because maxEvents windowed the result.
   */
  truncated: boolean;
  transcriptTruncated?: boolean;
  windowTruncated?: boolean;
  /**
   * Authoritative answer to "is there older history to page back to?".
   * Derived from the transcript tail read and the merge window rather than
   * from cursor bookkeeping, so it stays correct when the snapshot was served
   * from the in-memory ring buffer. Clients must gate any "load earlier
   * messages" affordance on this instead of on `tailStartOffset > 0`, which
   * can hold a conservative end-of-file cursor. Optional for compatibility
   * with older desktop/runtime pairs.
   */
  hasOlderHistory?: boolean;
  /**
   * Explicitly false means the session id did not resolve in this project
   * runtime. Optional for compatibility with older desktop/runtime pairs.
   */
  sessionFound?: boolean;
  /**
   * True when the bound runtime could not be reached, so no history could be
   * read. This is NOT an authoritative "session does not exist" answer —
   * clients must not clear or tombstone the chat on it.
   */
  unavailable?: boolean;
  /**
   * Byte offset in the transcript file where the hydrated tail window began.
   * Pass it as `beforeOffset` to `getChatEventHistoryPage` to page older
   * history. Null/undefined when the session had no transcript file or the
   * transcript was not truncated at the file level (nothing older on disk).
   * A resting ADE Cloud chat's saved copy answers a part cursor here instead
   * (`savedCopyHistoryCursor`), never a byte offset.
   */
  tailStartOffset?: number | null;
  /**
   * Byte offset of the end of the transcript this snapshot read, and the chat's
   * history generation (a rewind or import rewrites the file and moves it).
   * A client that keeps the events can pass both back as `afterOffset` and
   * `historyGeneration` to receive only what came after. Optional: older hosts
   * omit them.
   */
  tailEndOffset?: number;
  historyGeneration?: number;
  /**
   * Set when the host honored `afterOffset`: `events` then holds the last
   * transcript event before that offset (for the client to join on) and
   * everything after it, not a full window. Absent means a full snapshot.
   */
  resumedFromOffset?: number;
  /**
   * Unresolved `approval_request` envelopes older than the window, reported
   * separately instead of re-admitted into `events`. Only set when the caller
   * asked for `separatePinnedEvents`.
   */
  pinnedEvents?: AgentChatEventEnvelope[];
};

export type AgentChatEventHistoryPage = {
  sessionId: string;
  events: AgentChatEventEnvelope[];
  /** Byte offset in the transcript where this page begins (a saved copy's part cursor when `savedCopy`). Pass as the next request's beforeOffset. 0 = head reached. */
  startOffset: number;
  /** Read from the account's saved copy of an ADE Cloud chat, not from its computer. */
  savedCopy?: boolean;
  /**
   * Byte offset of each row in `events`, positionally aligned with it.
   *
   * Lets a client hand a later `chat_tool_result` the exact location of the
   * row it wants instead of asking the host to scan for it: a truncated result
   * the reader paged back to can sit far outside that lookup's bounded
   * tail window, and without a location it reads as "no longer in the
   * transcript". Optional so older hosts simply omit it, and a client whose
   * event array lost an element to a lossy decode must compare lengths before
   * zipping — a mismatched hint is only ever a missed hint, never a wrong row,
   * because the host still matches the row's own sequence and timestamp.
   */
  envelopeStartOffsets?: number[];
  hasMore: boolean;
  sessionFound: boolean;
  /**
   * True when the bound runtime could not be reached, so no page could be
   * read. This is NOT an authoritative "session does not exist" answer —
   * clients must not clear or tombstone the chat on it.
   */
  unavailable?: boolean;
  /**
   * The chat's `historyGeneration` when this page was read. A page whose
   * generation differs from the client's cached one belongs to a rewritten
   * history. Omitted by hosts that predate it and for scopes that do not track
   * one (personal and cross-project quick looks).
   */
  historyGeneration?: number;
  /**
   * Byte offset just past the page's last row: the next NEWER page's
   * `afterOffset`. Set only on an answer to `aroundSequence` or `afterOffset`
   * (see {@link AgentChatEventHistoryPageArgs}). A host that predates them
   * omits it and answers with the plain older page before `beforeOffset`, so
   * a client tells the two apart by this field.
   */
  endOffset?: number;
  /** Whole rows exist past `endOffset`. Set with `endOffset`. */
  hasNewer?: boolean;
};

/**
 * One history page request. Exactly one direction applies, in this order:
 *
 * - `aroundSequence`: a bounded window around the row with that persisted
 *   sequence, read without paging from the tail. The answer's
 *   `startOffset`/`hasMore` page older and `endOffset`/`hasNewer` page newer.
 * - `afterOffset`: the page of rows starting at that byte offset (newer).
 * - otherwise the page of rows ending before `beforeOffset` (older).
 *
 * Send `beforeOffset` with every request: a host that predates the first two
 * ignores them and answers the older page before it.
 */
export type AgentChatEventHistoryPageArgs = {
  sessionId: string;
  beforeOffset: number;
  maxBytes?: number;
  aroundSequence?: number;
  afterOffset?: number;
};

/**
 * Freshness of a chat's persisted event log. `historyGeneration` starts at 1
 * and increases whenever the persisted history is rewritten in place, so
 * sequences from an older generation cannot be trusted. `maxSequence` is the
 * chat's durable envelope `sequence` high-water.
 */
export type AgentChatLogState = {
  historyGeneration: number;
  maxSequence: number;
};

export type AgentChatPermissionMode = "default" | "auto" | "plan" | "edit" | "full-auto" | "config-toml";
/** Runtime vocabulary shared by chat creation, CLI launches, and CTO tools. */
export const AGENT_CHAT_PERMISSION_MODE_VALUES = [
  "default",
  "auto",
  "plan",
  "edit",
  "full-auto",
  "config-toml",
] as const satisfies readonly AgentChatPermissionMode[];

/** `value` as a permission mode, or null when it is not one. */
export function readAgentChatPermissionMode(value: unknown): AgentChatPermissionMode | null {
  return typeof value === "string" && (AGENT_CHAT_PERMISSION_MODE_VALUES as readonly string[]).includes(value)
    ? value as AgentChatPermissionMode
    : null;
}

/** Convert ADE's generic permission ladder to Droid's native autonomy tier. */
export function droidPermissionModeFromLegacyPermissionMode(
  mode: AgentChatPermissionMode | null | undefined,
): AgentChatDroidPermissionMode | undefined {
  switch (mode) {
    case "plan":
      return "read-only";
    case "edit":
      return "auto-low";
    case "default":
    // Droid has no reviewer; a carried-over Auto is its nearest level below.
    case "auto":
      return "auto-medium";
    case "full-auto":
      return "auto-high";
    default:
      return undefined;
  }
}

/** Convert a Droid tier back to ADE's generic label when a legacy field is needed. */
export function legacyPermissionModeFromDroidPermissionMode(
  mode: AgentChatDroidPermissionMode | null | undefined,
): AgentChatPermissionMode | undefined {
  switch (mode) {
    case "read-only":
      return "plan";
    case "auto-low":
      return "edit";
    case "auto-medium":
      return "default";
    case "auto-high":
      return "full-auto";
    default:
      return undefined;
  }
}
export type AgentChatExecutionMode = "focused" | "parallel" | "subagents" | "teams";
export type AgentChatInteractionMode =
  | "default"
  | "plan";
/**
 * Optional spawn-lineage fields persisted on chat sessions/summaries. All
 * fields are optional for migration tolerance — older sessions deserialise
 * cleanly with these absent.
 */
export type SpawnLineageSessionFields = {
  orchestrationParentSessionId?: string;
  /**
   * The agent chat that launched this session, recorded only when the launch
   * has no `orchestrationParentSessionId` (a parented spawn already carries its
   * parent). A passive fact: it does not nest the session under the launcher,
   * wake the launcher, or change permissions. Absent when unknown or parented.
   */
  launchedBySessionId?: string;
  /**
   * An agent started this chat as a separate top-level chat (`--no-parent`):
   * it records no launcher (`launchedBySessionId`), so nothing links it to the
   * agent's chat, but it keeps the permission rules of a chat an agent
   * started (no Codex full-access promotion on a cloud computer).
   */
  agentLaunched?: boolean;
  spawnKind?: AgentChatSpawnKind;
  /** Original machine/session/lane address, retained across later moves. */
  crossMachineOrigin?: AgentChatCrossMachineHandoffOrigin | null;
  /** Imported prefix boundary used to send only new transcript events on return. */
  crossMachineArrival?: AgentChatCrossMachineArrival | null;
  /**
   * When the takeover banner was dismissed or Take over was chosen. Brain-side
   * so desktop and iOS do not re-show it. Absent means not shown yet.
   */
  subagentTakeoverPromptShownAt?: string | null;
  /**
   * False when the parent is gone, or is neither a chat nor a tracked agent
   * CLI (a CLI parent is woken at its prompt). Renderers hide
   * the takeover banner instead of resurrecting it against a dead parent.
   */
  orchestrationParentReachable?: boolean;
  /**
   * Set on a side chat: the main chat it was opened from. A side chat is a
   * read-only fork that lives inside its main chat (`shared/sideChat.ts`); it
   * is never listed on its own and is not a spawned child.
   */
  sideChatParentSessionId?: string;
  /** Set on a main chat while it has a side chat: that side chat's id. */
  sideChatSessionId?: string;
};
export type AgentChatIdentityKey = "cto";
export type AgentChatSurface = "work" | "automation" | "personal";
/**
 * What a personal (project-less) chat is for.
 *
 * - `assistant`: a chat started from ADE's own UI or CLI. A normal ADE chat
 *   that is just not tied to a git project: ADE agent skills (minus the
 *   lane-only ones), the user's own Claude settings and MCP servers, approval
 *   cards, and a prompt that says it may use the shell, files, the ADE browser,
 *   computer use and app control.
 * - `embedded`: the SDK-host surface (`ade runtime run --profile embedded`,
 *   packages/sdk). Neutral general-assistant prompt, no ADE skills, no user
 *   settings unless the host asks. Exactly what personal chats did before
 *   profiles existed.
 *
 * Absent means `embedded`, everywhere, legacy rows included. Only an explicit
 * `assistant` turns the richer surface on, so an SDK host (which never sends
 * the field) cannot gain skills or user MCP servers by omission. Meaningless
 * on work and automation chats.
 */
export type AgentChatPersonalProfile = "assistant" | "embedded";
export type AgentChatCursorConfigValue = string | boolean | number;
export type AgentChatCursorConfigSelectOption = {
  value: string;
  label: string;
  description?: string | null;
  groupId?: string | null;
  groupLabel?: string | null;
};
export type AgentChatCursorConfigOption = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: "select" | "boolean";
  currentValue: AgentChatCursorConfigValue | null;
  options?: AgentChatCursorConfigSelectOption[];
};
export type AgentChatCursorModeSnapshot = {
  modeConfigId?: string | null;
  currentModeId: string | null;
  availableModeIds: string[];
  modelConfigId?: string | null;
  currentModelId?: string | null;
  availableModelIds?: string[];
  configOptions?: AgentChatCursorConfigOption[];
};
/**
 * ACP session configuration, shared by every ACP provider.
 *
 * One shape, not four. The protocol exposes session settings through
 * `session/set_config_option`, whose option list is opaque and provider-owned,
 * so ADE records what a dialect advertised rather than modelling each vendor's
 * vocabulary. Mirrors the Cursor snapshot pattern
 * (`AgentChatCursorModeSnapshot` / `AgentChatCursorConfigValue`), which is the
 * only other runtime whose session controls are discovered at runtime.
 */
export type AgentChatAcpConfigValue = string | boolean | number;
export type AgentChatAcpConfigSelectOption = {
  value: string;
  label: string;
  description?: string | null;
};
export type AgentChatAcpConfigOption = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: "select" | "boolean";
  currentValue: AgentChatAcpConfigValue | null;
  options?: AgentChatAcpConfigSelectOption[];
};
export type AgentChatAcpConfigSnapshot = {
  /** Provider-native session modes, when the dialect advertises them. */
  currentModeId?: string | null;
  availableModeIds?: string[];
  /** Provider-native model ids, when the dialect advertises them. */
  currentModelId?: string | null;
  availableModelIds?: string[];
  /** Everything else the dialect exposed, with its current value. */
  configOptions?: AgentChatAcpConfigOption[];
};

/**
 * The abstract permission posture ADE applies to an ACP session. Written once
 * for all four providers; each dialect maps it to its own native flags (and
 * rejects the modes it cannot honor) at the launch/spawn boundary.
 */
export type AgentChatAcpPermissionMode = "plan" | "default" | "auto-edit" | "auto" | "yolo";
export const AGENT_CHAT_ACP_PERMISSION_MODE_VALUES = [
  "plan", "default", "auto-edit", "auto", "yolo",
] as const satisfies readonly AgentChatAcpPermissionMode[];

/**
 * `"acp"` is one source for all four ACP providers: the permission round-trip
 * is `session/request_permission` in every dialect, so a card cannot tell them
 * apart and does not need to.
 */
export type PendingInputSource = "claude" | "codex" | "cursor" | "droid" | "opencode" | "pi" | "muse" | "acp" | "ade";
export type PendingInputKind = "approval" | "question" | "structured_question" | "permissions" | "plan_approval" | "model_selection";

export type PendingInputOption = {
  label: string;
  value: string;
  description?: string;
  recommended?: boolean;
  preview?: string;
  previewFormat?: "markdown" | "html";
};

export type PendingInputQuestion = {
  id: string;
  header?: string;
  question: string;
  options?: PendingInputOption[] | null;
  multiSelect?: boolean;
  allowsFreeform?: boolean;
  isSecret?: boolean;
  defaultAssumption?: string | null;
  impact?: string | null;
};

export type PendingInputRequest = {
  requestId: string;
  itemId?: string;
  source: PendingInputSource;
  kind: PendingInputKind;
  title?: string | null;
  description?: string | null;
  questions: PendingInputQuestion[];
  allowsFreeform: boolean;
  blocking: boolean;
  canProceedWithoutAnswer: boolean;
  options?: PendingInputOption[];
  providerMetadata?: Record<string, unknown>;
  autoResolutionMs?: number | null;
  turnId?: string | null;
  /**
   * The provider-native subagent that asked, when it was not the main agent.
   * The card still belongs to the parent chat and is answered there (parent
   * session id + item id, the parent's machine); this only names who waits.
   */
  subagent?: PendingInputSubagent;
};

/** Who raised a card inside a chat: one of its provider-native subagents. */
export type PendingInputSubagent = {
  /** The subagent row's key in the parent chat (`subagentAgentKey`: agent id, else task id). */
  key: string;
  /** The row's display name (`deriveSubagentCardName`), so every client names it alike. */
  name: string;
  /** Runs in the background: the default Stop leaves it, and its cards, running. */
  background?: boolean;
};

/**
 * The six fields an embedder's session configuration is made of.
 *
 * The three requests — `permissionPolicy`, `instructions`, `settingSources` —
 * and the three reports of what the provider did with them. They travel
 * together everywhere, so they are declared once here and intersected into
 * every shape that carries them: the live session, the summary an embedder
 * reads, and the persisted record. A seventh field added here reaches all
 * three at once, which is what stops a field being written to the session and
 * then silently dropped on persist.
 *
 * `hostSessionConfig.ts` re-exports this and owns the helpers that copy the
 * set at runtime, `pickHostSessionConfig` and `mergeHostSessionConfig`.
 */
export type HostSessionConfigFields = {
  /** Structured tool-permission policy the caller supplied at create time. */
  permissionPolicy?: AgentChatPermissionPolicy;
  /**
   * Host instructions, normalized. Persisted so a resumed chat re-applies the
   * same prompt without the embedder resending it — a thread that is reopened
   * by key sends no first message, so nothing else would carry the persona.
   */
  instructions?: AgentChatHostInstructions;
  /** Which on-disk configuration layers the provider loads. Absent means "none". */
  settingSources?: AgentChatSettingSources;
  /**
   * What the chat's provider could actually do with the caller's instructions.
   * Present only when instructions were supplied.
   */
  instructionsCapability?: AgentChatInstructionsCapability;
  /**
   * What the chat's provider could actually do with `settingSources`. Present
   * only when the caller named a value.
   */
  settingSourcesCapability?: AgentChatSettingSourcesCapability;
  /**
   * What the chat's provider can enforce of the caller's permission policy.
   * Present only when a policy was supplied.
   */
  permissionCapability?: AgentChatPermissionCapability;
};

/**
 * The attachment roots of a personal (SDK) chat, shared by the session, its
 * summary and the create arguments.
 */
export type PersonalAttachmentRootsField = {
  /**
   * Personal (SDK) chats only: extra directories an absolute attachment path
   * may point into, besides the runtime's attachment store and the chat's
   * working directory. The chat service validates and canonicalizes them when
   * they are set (`validatePersonalAttachmentRoots`) and refuses them on any
   * other chat.
   */
  attachmentRoots?: string[];
};

export type AgentChatSession = PersonalAttachmentRootsField & {
  id: string;
  laneId: string;
  provider: AgentChatProvider;
  /** Runtime-facing model token (CLI shortId or direct API model id), persisted as a plain string for compatibility. */
  model: string;
  modelId?: ModelId;
  /** Completed model/provider transitions, oldest first. */
  modelHandoffHistory?: AgentChatModelHandoff[];
  sessionProfile?: AgentChatSessionProfile;
  goal?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /**
   * The faster tier Fast asks for: "ultrafast" (Codex, on accounts whose
   * catalog offers it) or absent/null for plain Fast. Only read when fastMode
   * is on and the model lists the tier; otherwise Fast is plain Fast.
   */
  fastTier?: "ultrafast" | null;
  /** Cursor Cloud service tier; absent/null means let Cursor choose. */
  cursorCloudServiceTier?: CursorCloudServiceTier | null;
  /** Effective service tier reported by the Codex app-server, when known. */
  codexServiceTier?: string | null;
  /**
   * Codex only: ask for Daybreak (OpenAI's broader access for authorized
   * cybersecurity work) on this chat's turns. Applied only where the model's
   * catalog offers it for the signed-in account (`shared/codexDaybreak.ts`).
   */
  codexDaybreak?: boolean;
  executionMode?: AgentChatExecutionMode | null;
  permissionMode?: AgentChatPermissionMode;
  interactionMode?: AgentChatInteractionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  /**
   * Access mode in force before the session entered plan mode, so leaving
   * plan mode restores it.
   *
   * Entering plan mode sets `claudePermissionMode` to `"plan"`, which is not
   * an access mode — `normalizeClaudeAccessMode` strips it. Without this
   * stash, exiting plan mode would resolve through the fallback and silently
   * demote a full-auto session to `default`.
   */
  claudePrePlanAccessMode?: Exclude<AgentChatClaudePermissionMode, "plan"> | null;
  claudeOutputStyle?: string | null;
  claudeBackgroundJobShort?: string | null;
  claudeBackgroundResumeSessionId?: string | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  /**
   * Provider account ("instance") this chat launched under, for `claude` and
   * `codex` only. Absent means the provider's default account. Resolved
   * through the machine instance store at launch, so an id that no longer
   * names an account silently falls back to that default.
   */
  instanceId?: string;
  /**
   * Saved harness preset this chat launched under (`shared/harnessPresets.ts`).
   *
   * A preset names the body, the brain, the model, the permission mode and the
   * subagent pins as one value, so it is the id that has to survive a resume —
   * re-deriving the launch from the individual fields would lose whichever of
   * them the preset set and the session does not carry. A preset that has since
   * been deleted resolves to `unsupported` at launch, and the chat's turns fail
   * with the reason rather than run on the harness's native sign-in.
   */
  presetId?: string;
  /**
   * API credential this chat launched under, when the model was chosen from a
   * provider-card key rather than from a preset. Mutually exclusive with
   * `presetId` in practice; both are ids into stores, never the secret.
   */
  credentialId?: string;
  piProfileId?: string | null;
  piProviderId?: string | null;
  piModelId?: string | null;
  /** Native Pi JSONL session pointer used for SDK resume and CLI handoff. */
  piSessionId?: string | null;
  piSessionFile?: string | null;
  /** Muse Code MSP session id (UUIDv7) used for `session/resume` and CLI handoff. */
  museSessionId?: string | null;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  copilotAutoTierPending?: boolean;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  cursorModeSnapshot?: AgentChatCursorModeSnapshot;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue>;
  /**
   * MCP servers injected by an external embedder at chat creation. Persisted so
   * a resumed chat rebuilds the same tool surface it started with — an SDK
   * caller that reconnects to an existing chat does not resend them.
   */
  mcpServers?: Record<string, AgentChatMcpServerConfig>;
  /**
   * Set only when the caller stated a preference: `true` withholds the user's
   * own MCP config, `false` asks for it even on a lightweight session that
   * would otherwise be strict. Absent means the session profile decides.
   */
  strictMcpConfig?: boolean;
  /**
   * What this chat's provider could actually do with the caller's MCP request.
   * Present only when a caller asked for injected servers or strict mode, so an
   * embedder learns "Pi ignored your servers" instead of assuming they landed.
   */
  mcpCapability?: AgentChatMcpCapability;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
  /**
   * Wait out a claude.ai usage-limit reset and continue. Default on; explicit
   * `false` is the per-chat opt-out. Subscription limits only, not API billing.
   */
  autoContinueAtUsageLimit?: boolean;
  /**
   * Backup models this chat moves down at a usage limit (`shared/chatFallbackChain.ts`).
   * Absent or null: no chain, today's behaviour. Set with `chat.setFallbackChain`;
   * a model change by a person or an agent removes it.
   */
  fallbackChain?: AgentChatFallbackChain | null;
  /** The chain's live state: the step the chat is on, the model it returns to and when. */
  fallbackChainState?: AgentChatFallbackChainState | null;
  /** Durable Cursor Cloud agent id once this session has been promoted to cloud. */
  cursorCloudAgentId?: string;
  /** Default runtime for new turns in this session (set on promotion). */
  cursorRuntime?: AgentChatRuntime;
  /** Turn id at which the session was first promoted to cloud (renders the system bubble). */
  cursorPromotedTurnId?: string;
  /** Durable Devin cloud session id once this session has been promoted to cloud. */
  devinSessionId?: string;
  /** Default runtime for new turns in this session (set on promotion). */
  devinRuntime?: AgentChatRuntime;
  /** Set on Devin Cloud chats driven over the ACP relay. */
  devinCloud?: AgentChatDevinCloudConfig | null;
  identityKey?: AgentChatIdentityKey;
  /**
   * The bot this identity chat is (`identityKey: "cto"` means "a bot's
   * never-ending chat"). Set on bots-scope sessions; left out on a project's
   * CTO session, which its runtime maps to `ctoBotIdFor(<project scope>)`.
   */
  botId?: string;
  surface?: AgentChatSurface;
  personalProfile?: AgentChatPersonalProfile;
  automationId?: string | null;
  automationRunId?: string | null;
  capabilityMode?: CtoCapabilityMode;
  completion?: AgentChatCompletionReport | null;
  codexGoal?: CodexThreadGoal | null;
  claudeGoal?: ClaudeActiveGoal | null;
  /** The goal of a provider with no goal record of its own (Muse, OpenCode, the ACP agents); see `chatGoalFromSnapshot`. */
  chatGoal?: ChatGoal | null;
  codexTokenUsage?: CodexThreadTokenUsage | null;
  protocolCapabilities?: string[];
  runtimeMode?: AgentChatRuntimeMode;
  status: AgentChatSessionStatus;
  /** Start of the currently active provider turn; live-only and cleared when idle. */
  currentTurnStartedAt?: string | null;
  idleSinceAt?: string | null;
  /** Claude only. The chat's prompt cache after its last turn; absent until a turn writes one. */
  promptCache?: ClaudePromptCache | null;
  archivedAt?: string | null;
  threadId?: string;
  continuityRecovery?: AgentChatContinuityRecovery;
  recoveredFromSessionId?: string;
  importedFrom?: AgentChatImportedFrom;
  /** Subdirectory or absolute path under the lane worktree used as cwd; persisted for relaunch/resume. */
  requestedCwd?: string | null;
  createdAt: string;
  lastActivityAt: string;
} & HostSessionConfigFields & SpawnLineageSessionFields;

/**
 * Usage-limit resume state, computed on the host from the durable
 * `auto-resume:<sessionId>` scheduled-work row plus the opt-out flag.
 *
 * - `armed`: a durable row exists and fires at `fireAt`.
 * - `resuming`: the row is due; delivery waits for the next turn boundary.
 * - `paused`: two arms hit the limit again; ADE waits for a human.
 * - `opted_out`: the user chose Don't continue while a limit is live.
 * - `no_reset`: a limit is live but the provider published no reset instant.
 */
export type AgentChatUsageLimitResumeState =
  | "armed"
  | "resuming"
  | "paused"
  | "opted_out"
  | "no_reset";

/**
 * Another signed-in account that still has room while this chat is limited.
 * Present only when the host has a real quota reading for it. The client
 * does not choose the account — Continue uses the one the host published.
 */
export type AgentChatUsageLimitAlternateAccount = {
  instanceId: string;
  label: string;
};

export type AgentChatUsageLimitResume = {
  state: AgentChatUsageLimitResumeState;
  provider: AgentChatProvider;
  /** ISO instant the resume prompt is sent (reset + buffer). Null when unknown. */
  fireAt: string | null;
  /** ISO instant the provider published as the reset. Null when unknown. */
  resetAt: string | null;
  /** Durable scheduled-work id, `auto-resume:<sessionId>`, when a row exists. */
  scheduleId: string | null;
  /** Consecutive arms in the current streak, 0 to 2. */
  attempts: number;
  /** Raw provider text in the host time zone. Shown only behind a details toggle. */
  providerDetail: string | null;
  /** Turn that hit the limit. Anchors the state to the failure in the transcript. */
  turnId: string | null;
  /** ISO instant this state was computed. Clients use it for the countdown. */
  updatedAt: string;
  /**
   * Another account that can take the interrupted task. Absent when this
   * provider has no second login, or that login has no readable room.
   */
  alternateAccount?: AgentChatUsageLimitAlternateAccount | null;
};

/** The brain that holds a chat's provider process, as a client can reach it. */
export type AgentChatRuntimeOwnerRef = {
  pid: number;
  /** Its control socket (a named pipe on Windows), when it has one. */
  socketPath?: string;
};

/**
 * Another machine this chat ran commands on (`ade shell start --machine`):
 * the project there and the shells it started. Live only, kept by the chat's
 * own brain; a restart forgets it.
 */
export type AgentChatRemoteWorkUse = {
  machineKey: string;
  machineName: string;
  /** The account directory's platform for that machine ("darwin", "windows", …). */
  machinePlatform: string | null;
  /** The project on that machine the commands ran in. */
  projectId: string | null;
  projectRootPath: string | null;
  /** Terminal ids there, newest last (at most a few). */
  terminalIds: string[];
  /** The work copy's lane id there (`remote-work-…`); what its simulator and emulator are keyed by. */
  workCopyLaneId: string | null;
  /** The chat drove a simulator there through its work copy. */
  usesSimulator: boolean;
  /** The chat drove an Android emulator there through its work copy (`ade android … --machine`). */
  usesAndroidEmulator?: boolean;
  /** The chat drove that machine's desktop screen (Mac, Windows or Linux Desktop) through its work copy (`ade screen … --machine`). */
  usesDesktop?: boolean;
  /** The chat drove an App Control session there through its work copy (`ade app-control … --machine`). */
  usesAppControl?: boolean;
  lastStartedAt: string;
};

export type AgentChatSessionSummary = PersonalAttachmentRootsField & {
  /** True while a silent background wake (e.g. reaction) is running with no visible output or work yet. */
  silentTurn?: boolean;
  /** The chat's Compact first mode. Sent for Claude, Codex, Pi and OpenCode. */
  compactionIdleMode?: "ask" | "always" | "never";
  /** The Compact first floor for this chat; lowered by a brain started with `ADE_COMPACT_FIRST_MIN_TOKENS`. */
  compactFirstMinTokens?: number;
  /**
   * How long this chat's prompt cache lives, in ms (Claude's measured 5m/1h,
   * OpenAI's 30m, an hour when the model's vendor is unknown). A client with no
   * cache table of its own — iOS — reads this.
   */
  compactFirstIdleMs?: number;
  manualCompactAvailable?: boolean;
  sessionId: string;
  laneId: string;
  provider: AgentChatProvider;
  model: string;
  modelId?: ModelId;
  /** Completed model/provider transitions, oldest first. */
  modelHandoffHistory?: AgentChatModelHandoff[];
  /** This chat's latest move to another machine, if any. */
  crossMachineHandoff?: AgentChatCrossMachineHandoffRecord | null;
  /** A batch move waiting for the person to approve it in this caller chat. */
  crossMachineBatchApproval?: AgentChatCrossMachineBatchMoveApproval | null;
  sessionProfile?: AgentChatSessionProfile;
  title?: string | null;
  /**
   * Pinned to the top of the personal Chats rail. Set only on rows returned by
   * `personalChats.list` / `setPinned`; Work pins live on the terminal session.
   */
  pinned?: boolean;
  /**
   * The agent's Chats-row reports, read from the session row. Set only on rows
   * returned by `personalChats.list`; a Work row reads them from its terminal
   * session summary instead.
   */
  activityStatus?: SessionActivityReport | null;
  /** The agent's status line (`ade chat note`), from the session row; absent when it set none. */
  statusNote?: string | null;
  attentionRequestedAt?: string | null;
  attentionMessage?: string | null;
  goal?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /**
   * Whether this ADE account allows Fast mode at all, as the brain that owns
   * the chat reports it. Absent on an older host (which cannot enforce the
   * permission), so clients treat absence as allowed. False locks every Fast
   * affordance for this chat and leads to Settings → Chat → Fast mode.
   */
  fastModeAllowed?: boolean;
  /**
   * The faster tier Fast asks for: "ultrafast" (Codex, on accounts whose
   * catalog offers it) or absent/null for plain Fast. Only read when fastMode
   * is on and the model lists the tier; otherwise Fast is plain Fast.
   */
  fastTier?: "ultrafast" | null;
  cursorCloudServiceTier?: CursorCloudServiceTier | null;
  /** Effective service tier reported by the Codex app-server, when known. */
  codexServiceTier?: string | null;
  /** Codex only: Daybreak is on for this chat (`AgentChatSession.codexDaybreak`). */
  codexDaybreak?: boolean;
  /** Collaboration mode accepted with the active Codex app-server turn/start. */
  codexEffectiveCollaborationMode?: AgentChatCodexCollaborationMode;
  /** True when a live Codex runtime confirms there is no accepted turn mode. */
  codexEffectiveCollaborationModeWasCleared?: boolean;
  executionMode?: AgentChatExecutionMode | null;
  permissionMode?: AgentChatPermissionMode;
  interactionMode?: AgentChatInteractionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  /** The access mode a Claude chat in plan mode returns to when its plan is approved. */
  claudePrePlanAccessMode?: Exclude<AgentChatClaudePermissionMode, "plan"> | null;
  claudeOutputStyle?: string | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  instanceId?: string;
  /** Saved harness preset this row's session launched under, when there is one. */
  presetId?: string;
  /** API credential this row's session launched under, when there is one. */
  credentialId?: string;
  piProfileId?: string | null;
  piProviderId?: string | null;
  piModelId?: string | null;
  piSessionId?: string | null;
  piSessionFile?: string | null;
  /** Muse Code MSP session id (UUIDv7) used for `session/resume` and CLI handoff. */
  museSessionId?: string | null;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  copilotAutoTierPending?: boolean;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  cursorModeSnapshot?: AgentChatCursorModeSnapshot;
  cursorModeId?: string | null;
  /** True when the host explicitly cleared Cursor's mode with `null`. */
  cursorModeIdWasCleared?: boolean;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  /** Caller-injected MCP servers, echoed back so an embedder can confirm them. */
  mcpServers?: Record<string, AgentChatMcpServerConfig>;
  strictMcpConfig?: boolean;
  /** What the provider could actually honor. Absent when no MCP was requested. */
  mcpCapability?: AgentChatMcpCapability;
  /**
   * True while an `updateSession({ mcpServers })` that arrived mid-turn waits
   * for the turn to end. `mcpServers` and `mcpCapability` still describe the
   * servers the running turn has; the queued ones replace them at the turn
   * boundary. Absent otherwise. In memory only: a runtime restart drops the
   * queued update, and the host re-sends its servers as it does after any
   * restart.
   */
  mcpServersPending?: boolean;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
  autoContinueAtUsageLimit?: boolean;
  /** See AgentChatSession.fallbackChain. */
  fallbackChain?: AgentChatFallbackChain | null;
  /** See AgentChatSession.fallbackChainState. */
  fallbackChainState?: AgentChatFallbackChainState | null;
  /**
   * ISO instant this chat is parked waiting for a usage-limit reset. Distinct
   * from `nextWakeAt` (any scheduled wake) so the session list can read Parked
   * instead of Waiting / Done.
   */
  usageLimitParkedUntil?: string | null;
  /**
   * Host-computed usage-limit resume state. This is the ONLY source every
   * client renders the resume pill from. Absent or null when no usage limit
   * is live for this chat. See `AgentChatUsageLimitResume`.
   */
  usageLimitResume?: AgentChatUsageLimitResume | null;
  cursorCloudAgentId?: string;
  cursorRuntime?: AgentChatRuntime;
  cursorPromotedTurnId?: string;
  devinSessionId?: string;
  devinRuntime?: AgentChatRuntime;
  devinCloud?: AgentChatDevinCloudConfig | null;
  identityKey?: AgentChatIdentityKey;
  /** The bot this identity chat is; see `AgentChatSession.botId`. */
  botId?: string;
  /** The bot whose chat started this one, when a bot did (`parentIdentityKey` is then `cto`). */
  parentBotId?: string | null;
  /**
   * The spawning chat's identity, when it had one — `"cto"` for work the CTO
   * started. Lets a roster badge a chat's origin without resolving the parent
   * summary first.
   */
  parentIdentityKey?: string | null;
  surface?: AgentChatSurface;
  personalProfile?: AgentChatPersonalProfile;
  automationId?: string | null;
  automationRunId?: string | null;
  capabilityMode?: CtoCapabilityMode;
  completion?: AgentChatCompletionReport | null;
  codexGoal?: CodexThreadGoal | null;
  claudeGoal?: ClaudeActiveGoal | null;
  /** The goal of a provider with no goal record of its own (Muse, OpenCode, the ACP agents); see `chatGoalFromSnapshot`. */
  chatGoal?: ChatGoal | null;
  codexTokenUsage?: CodexThreadTokenUsage | null;
  protocolCapabilities?: string[];
  status: AgentChatSessionStatus;
  /** Start of the currently active provider turn; null when no turn is running. */
  currentTurnStartedAt?: string | null;
  /** Other machines this chat ran commands on; see `AgentChatRemoteWorkUse`. */
  remoteWork?: AgentChatRemoteWorkUse[] | null;
  /** The tools this chat uses now (`shared/sessionToolUse.ts`); the header's marks. Absent when none. */
  toolUse?: SessionToolUse[];
  /**
   * The brain accepted a turn that has not started yet: the provider runtime is
   * still coming up, so `status` stays "idle" for a moment after the send. Set
   * from acceptance until the turn starts, ends, or fails, or until the start
   * has gone on for too long to be a slow start. Absent otherwise.
   */
  turnAcceptedAt?: string | null;
  idleSinceAt?: string | null;
  /** The resting chat's last turn was stopped (ended `interrupted`); kept across a restart. Absent otherwise. */
  lastTurnInterrupted?: boolean;
  /** Claude only. The chat's prompt cache after its last turn; absent until a turn writes one. */
  promptCache?: ClaudePromptCache | null;
  startedAt: string;
  endedAt: string | null;
  archivedAt?: string | null;
  lastActivityAt: string;
  lastOutputPreview: string | null;
  summary: string | null;
  /** First tag mirrored from the backing Claude SDK session pointer. */
  claudeTag?: string | null;
  awaitingInput?: boolean;
  pendingInputItemId?: string | null;
  /**
   * True when the card the chat waits on is one only the user may answer (a
   * real-input lease, a shared-desktop consent, a secret): no agent can answer
   * or decline it, so a coordinator should wait or tell the user, not start a
   * second chat. Absent when nothing waits or an agent may answer.
   */
  pendingInputUserOnly?: boolean;
  /**
   * Live-only Codex non-blocking `requestUserInput` (Astra steering).
   * Never persisted; must not set awaitingInput / pendingInputItemId.
   */
  steeringInput?: boolean;
  /**
   * Live-only Codex async question (`agentMessage` with `delivery: "async"`).
   *
   * The same split as `steeringInput` and for the same reason: the card is real
   * and the session is NOT blocked by it, so `awaitingInput` and
   * `pendingInputItemId` must stay unset or the composer locks and the row
   * reads "Needs you" for a question the user may ignore. Never persisted --
   * the durable record is the `approval_request` event plus the persisted
   * `asyncQuestions` entry the host rehydrates from.
   */
  asyncQuestion?: boolean;
  /** Earliest armed, unpaused schedule for this chat. */
  nextWakeAt: string | null;
  /**
   * The chat's live PR watches, from the machine that runs them. Absent when no
   * watch is live, or from an older host; such a row reads as it did before.
   */
  activePrWatch?: SessionActivePrWatch;
  /**
   * When the turn-end check (Jev) read this chat's last reply as waiting on
   * its own work (subagents, CI, a watcher it started) rather than finished
   * or asking the user. Cleared when the next turn starts or the user writes.
   * Live only, in the brain that runs the chat; absent otherwise.
   */
  awaitingOwnWorkAt?: string | null;
  /**
   * A Claude `--bg` job this session started, when one is still recorded.
   *
   * A RECORD, not a liveness signal: it survives the job finishing and survives
   * teardown stopping it, so a reader that needs liveness has to ask the daemon.
   * Distinct from `activeBackgroundTaskCount` below, which is derived from the
   * LIVE managed runtime and therefore reads zero after a restart even while
   * the daemon job is still running — which is why settle teardown consults
   * both.
   */
  claudeBackgroundJobShort?: string | null;
  /**
   * Work the live turn still has open (running commands, tool calls,
   * foreground subagents, pending approvals), from the host's per-turn fold.
   * Present (zero included) while a turn is live, omitted otherwise. An older
   * host never sends it, so a missing count means unknown, not zero. A silent
   * turn with open work is waiting on it; a silent turn with none may be stuck.
   */
  turnOpenWorkCount?: number;
  /** Authoritative provider-reported background tasks still running after the foreground turn. */
  activeBackgroundTaskCount?: number;
  /** The same live work split into working vs monitoring (`classifyBackgroundWorkKind`). */
  backgroundWork?: SessionBackgroundWork;
  /**
   * Settings the user changed that wait for the chat's background work: applying
   * them restarts the agent process, which would stop that work. They apply on
   * the first turn after the work ends. Live only; absent when nothing waits.
   */
  pendingSettingsAfterBackground?: AgentChatPendingSettingAfterBackground[];
  /**
   * The effort the user picked has not reached the running work yet: the live
   * turn (or, for Claude, the live process kept for background work) still
   * runs at `current`. Absent when the work already runs at the picked effort,
   * which includes a change applied live and an idle chat whose next turn
   * starts on it. Live only.
   */
  reasoningEffortChange?: AgentChatReasoningEffortChange;
  /**
   * ISO instant this session's live background work began — the anchor for the
   * "Background work ×N 2h" elapsed. Omitted when the runtime cannot say
   * (nothing live, or a provider that does not track a background level), in
   * which case surfaces fall back to `lastActivityAt` as before.
   */
  backgroundWorkSince?: string | null;
  /**
   * Agent SDK processes this chat currently owns, as tracked by the subprocess
   * reaper. In-memory and host-local: empty after a restart, and never a
   * liveness claim about work that escaped ADE's process tree.
   *
   * Exists so "this chat is holding a warm agent process open" is answerable
   * from `ade session show` and the diagnostics surfaces instead of only from
   * `ps`. One entry per SDK process; each owns MCP children of its own.
   */
  runtimeProcesses?: RuntimeProcessSummary[];
  /**
   * Whether the host still holds a provider runtime for this chat.
   *
   * Provider-agnostic, unlike `runtimeProcesses` (Claude subprocess reaper
   * only) and unlike `activeBackgroundTaskCount` (live bookkeeping that reads
   * zero for several providers). `false` is a positive statement — there is no
   * runtime — which is what lets the chat-actions pane stop rendering subagent
   * and background rows as "running" once the process that owned them is gone.
   * Absent means an older host that cannot say, and readers must treat that as
   * unknown rather than as dead.
   */
  runtimeAlive?: boolean;
  /**
   * Set when another live ADE brain on the same ADE home holds this chat's
   * provider process. This host cannot see that brain's turn, so its own
   * `status` for the chat is not the truth: ask the owner (`socketPath`).
   */
  runtimeOwnedElsewhere?: AgentChatRuntimeOwnerRef;
  /** True when this chat's durable schedules are paused. */
  scheduledWorkPaused?: boolean;
  /** KV-backed durable schedules. This is the management source of truth. */
  scheduledWork?: AgentChatScheduledWorkItem[];
  threadId?: string;
  continuityRecovery?: AgentChatContinuityRecovery;
  recoveredFromSessionId?: string;
  importedFrom?: AgentChatImportedFrom;
  requestedCwd?: string | null;
  /**
   * Linear issues attached to this session (chat or CLI), independent of any
   * lane link. Populated from `session_linear_issues`; empty/omitted when the
   * session has no attached issues.
   */
  linearIssueLinks?: SessionLinearIssueLink[];
} & HostSessionConfigFields & SpawnLineageSessionFields;

/**
 * What `chat.getSessionSummary` returns over the ADE action surface.
 *
 * Every instant on the summary is a UTC ISO string, and a CLI caller reading
 * `usageLimitResume.fireAt` or `nextWakeAt` has no way to know which zone the
 * brain actually schedules in. The action adds the host zone; it is NOT on
 * `AgentChatSessionSummary` itself, so the per-row list payload does not repeat
 * the same constant N times.
 *
 * Declared here rather than inferred at each call site so the action registry
 * and the CLI that formats the result cannot drift on the field's name or type.
 */
export type AdeChatSessionSummaryActionResult = AgentChatSessionSummary & {
  timeZone: string;
  activityStatus?: SessionActivityReport | null;
};

export type AgentChatTranscriptEntry = {
  role: "user" | "assistant";
  text: string;
  displayText?: string;
  timestamp: string;
  turnId?: string;
  messageId?: string;
  itemId?: string;
  /** Codex narration/final label, kept separate through transcript flattening. */
  phase?: AgentChatTextPhase;
  /**
   * The pictures a user message carries, as saved on the chat's machine (at
   * most `MAX_TRANSCRIPT_ENTRY_ATTACHMENTS`). `files_read` with the path reads
   * one from the project's attachment folder.
   */
  attachments?: AgentChatTranscriptAttachment[];
};

/** Why `chat.readToolOutput` found nothing to return. */
export type AgentChatToolOutputMissingReason = "chat_not_found" | "not_in_transcript" | "no_output";

/**
 * One tool call's or command's stored output, read back by the transcript
 * sequence a compact replay prints after `#` (`chat.readToolOutput`).
 */
export type AgentChatToolOutputRead =
  | {
    sessionId: string;
    sequence: number;
    found: true;
    kind: "tool" | "command";
    /** The tool's name, or the command line. */
    tool: string;
    status?: string;
    exitCode?: number;
    output: string;
    /** The stored output's length before `maxChars` cut it. */
    outputChars: number;
    truncated: boolean;
    /** Bytes the transcript's storage cap already dropped when the row was written. */
    storedOmittedBytes?: number;
  }
  | {
    sessionId: string;
    sequence: number;
    found: false;
    reason: AgentChatToolOutputMissingReason;
    tool?: string;
  };

/** One picture on a transcript entry: where it is saved, never its bytes. */
export type AgentChatTranscriptAttachment = { path: string; type: "image" };

/** The most pictures one transcript entry lists. */
export const MAX_TRANSCRIPT_ENTRY_ATTACHMENTS = 10;

/**
 * A turn that ended failed, with the error that ended it. A failed turn often
 * has no assistant text at all, so a transcript read reports these beside its
 * entries: without them a caller sees only the prompt and cannot tell a
 * failure from a turn that is still running.
 */
export type AgentChatTranscriptTurnFailure = {
  turnId?: string;
  status: "failed";
  /** The turn's last error, or the failed status's own message. */
  message: string;
  detail?: string;
  timestamp: string;
};

export type AgentChatSubagentSnapshot = {
  taskId: string;
  agentId?: string;
  parentAgentId?: string | null;
  /** Explicit runtime for a spawned ADE chat; null for runtime-native tasks. */
  provider?: string | null;
  agentType?: string;
  label?: string | null;
  parentToolUseId?: string | null;
  description: string;
  /**
   * The task as the subagent was started with it. `description` follows its
   * progress ("Running …"); this stays, so a card names the subagent the way
   * its row does.
   */
  title?: string;
  status: "running" | "completed" | "failed" | "stopped";
  /**
   * Set while the child is parked on a pending user answer (an OpenCode
   * permission or question card). The status stays "running" — the child is
   * still an active member of the tree — but clients can present it as
   * "blocked" from this field; the session-level `awaitingInput` state is the
   * authority for `ade chat status`.
   */
  blockedReason?: string | null;
  turnId?: string;
  startTimestamp?: string;
  endTimestamp?: string;
  summary?: string;
  finalSummary?: string;
  lastToolName?: string;
  background?: boolean;
  usage?: AgentChatSubagentUsage;
  workflowProgress?: AgentChatWorkflowProgress;
  spawnDepth?: number;
  resourceLinks?: AgentChatResourceLink[];
};

export type AgentChatSubagentListArgs = {
  sessionId: string;
};

// ── Droid AGI mission types ────────────────────────────────────────────────
// Mirror @factory/droid-sdk 0.2.0 MissionState / FeatureStatus / MissionFeature.
export type AgentChatMissionState =
  | "awaiting_input"
  | "initializing"
  | "running"
  | "paused"
  | "orchestrator_turn"
  | "completed"
  | (string & {});

export type AgentChatMissionFeatureStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "cancelled"
  | (string & {});

export type AgentChatMissionFeature = {
  id: string;
  description: string;
  status: AgentChatMissionFeatureStatus;
  skillName?: string | null;
  milestone?: string | null;
  /** Worker session currently executing this feature (maps to a subagent row). */
  currentWorkerSessionId?: string | null;
  workerSessionIds?: string[];
  completedWorkerSessionId?: string | null;
};

export type AgentChatMissionProgressEntry = {
  /** ProgressLogEntryType, e.g. "worker_started" | "worker_completed" | ... */
  type: string;
  text?: string | null;
  workerSessionId?: string | null;
  featureId?: string | null;
  timestamp?: string | null;
};

/** Args for killing an individual Droid AGI mission worker. */
export type AgentChatKillDroidWorkerArgs = {
  sessionId: string;
  workerSessionId: string;
};

export type AgentChatSessionCapabilities = {
  supportsSubagentInspection: boolean;
  supportsSubagentControl: boolean;
  supportsReviewMode: boolean;
  /**
   * Per-runtime subagent capability descriptor — the single source of truth the
   * renderer branches on (list vs takeover vs inline-drawer, which stat fields
   * to show). See `shared/subagentCapabilities.ts`.
   */
  subagent: SubagentCapability;
};

export type AgentChatSessionCapabilitiesArgs = {
  sessionId: string;
};

export type AgentChatContextUsageCategory = {
  name: string;
  tokens: number;
  percentage: number;
  color?: string;
  isDeferred?: boolean;
  /** SDK `categories[].kind`. Classify by this, never by matching the name "free". */
  kind?: ClaudeContextCategoryKind;
  mcpServers?: Array<{ name: string; tokens: number }>;
};

export type AgentChatContextUsage = {
  categories: AgentChatContextUsageCategory[];
  totalTokens: number;
  /** The model's maximum context window. The meter fills against this. */
  maxTokens: number;
  /**
   * Claude SDK `raw_max_tokens`: the resolved auto-compact window (a setting,
   * or the provider's policy window), not the model maximum.
   */
  rawMaxTokens?: number;
  compactAtTokens?: number;
  compactAtSource?: "setting" | "provider";
  percentage: number;
  model?: string;
  // Typed per-turn breakdown for the composer meter's hover. The `categories`
  // array is display-oriented (provider-shaped names) and drives the inline
  // `/context` card; these fields let consumers read the breakdown without
  // reparsing display strings. Present on automatic "live" Claude snapshots;
  // absent on the SDK `/context` command payload (which has different categories).
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
};

export type AgentChatContextUsageState =
  | "measured"
  | "compacting"
  | "recalculating"
  | "unknown";

export type AgentChatContextUsageArgs = {
  sessionId: string;
};

export type AgentChatRewindFilesArgs = {
  sessionId: string;
  userMessageId: string;
  dryRun?: boolean;
};

export type AgentChatRewindFilesResult = {
  canRewind: boolean;
  error?: string;
  filesChanged: string[];
  insertions: number;
  deletions: number;
  dryRun: boolean;
  conversationRollback?: boolean;
  /** Links the SDK could not restore while otherwise completing the rewind. */
  skippedLinks?: number;
  /**
   * Files the turn changed that the rewind leaves as they are, because
   * restoring them could erase work the turn did not make.
   */
  skippedFiles?: AgentChatRewindSkippedFile[];
  /**
   * When DAEX restores the files from Git (Codex, Grok): each file it will
   * restore, with its net change from the state it goes back to (`beforeSha`,
   * the start of the first turn that changed it) to the working tree now.
   * `insertions` and `deletions` are their sums. Absent from an older brain.
   */
  fileStats?: AgentChatRewindFileStat[];
  /**
   * The agent's own snapshots decide the files and it names no paths before
   * the rewind (Qwen, Grok): `fileChanges` is the count of file changes it
   * recorded from this point on (null when it does not say), `restoresFiles`
   * whether the rewind puts them back. Grok's rewind is conversation only:
   * DAEX restores its files from Git and lists them in `filesChanged` with no
   * `agentFiles`; this is set for Grok only when DAEX has no record of them,
   * and then those files stay as they are.
   */
  agentFiles?: AgentChatRewindAgentFiles;
  /**
   * A files-only rewind (Cursor, Kimi, Antigravity): the agent cannot forget
   * messages, so DAEX restores the files only and the agent still remembers
   * what came after. `conversationRollback` is false. Absent from an older brain.
   */
  filesOnly?: AgentChatRewindFilesOnly;
};

export type AgentChatRewindFilesOnly = {
  /** The agent's name as the chat shows it ("Cursor", "Kimi"). */
  agentName: string;
};

export type AgentChatRewindFileStat = TurnDiffFile & {
  /** The commit the restore reads the file from; a diff of it against the working tree is what the restore undoes. */
  beforeSha: string;
};

export type AgentChatRewindAgentFiles = {
  agentName: string;
  fileChanges: number | null;
  restoresFiles: boolean;
};

export type AgentChatRewindSkippedFile = {
  path: string;
  /**
   * `dirty_before_turn`: the file had uncommitted changes before the turn.
   * `other_chat`: another chat in the same worktree changed it since.
   * `unknown_start_state`: the turn was recorded before ADE kept its
   * pre-turn state, so a restore cannot be shown to be safe.
   */
  reason: "dirty_before_turn" | "other_chat" | "unknown_start_state";
};

/**
 * Run the chat's last user turn again: roll the provider conversation back to
 * just before that turn, cut the turn out of the durable transcript, and send
 * the message again. With `text`, the message is replaced first (edit last).
 * Files the turn changed are not restored.
 */
export type AgentChatRerunLastTurnArgs = {
  sessionId: string;
  /** Replacement text. Omit to send the original message again. */
  text?: string;
  /** What the transcript shows for `text`, when it differs. Ignored without `text`. */
  displayText?: string;
  /** Replacement attachments. Omit to keep the original message's attachments. */
  attachments?: AgentChatFileRef[];
};

export type AgentChatRerunLastTurnResult = {
  /** The first `sequence` removed from the history. Every event at or after it is gone. */
  retractedFromSequence: number;
  /** The history generation after the cut. A cached history of an older generation is stale. */
  historyGeneration: number;
  /**
   * How the provider conversation went back. `not_delivered`: the turn never
   * reached the provider, so only the transcript changed.
   */
  conversationRollback:
    | "claude_fork"
    | "claude_new_session"
    | "codex_thread"
    | "not_delivered";
};

export type AgentChatClaudeSessionListArgs = {
  laneId?: string | null;
  limit?: number | null;
  offset?: number | null;
  includeWorktrees?: boolean | null;
};

export type AgentChatClaudeSessionInfoArgs = {
  sessionId: string;
  laneId?: string | null;
};

export type AgentChatClaudeSessionMessagesArgs = {
  sessionId: string;
  laneId?: string | null;
  limit?: number | null;
  offset?: number | null;
  includeSystemMessages?: boolean | null;
};

export type AgentChatClaudeSessionInfo = {
  sessionId: string;
  laneId: string | null;
  laneName: string | null;
  chatSessionId: string | null;
  summary: string;
  title: string | null;
  customTitle?: string | null;
  firstPrompt?: string | null;
  tag?: string | null;
  cwd?: string | null;
  gitBranch?: string | null;
  createdAt?: string | null;
  lastModifiedAt: string | null;
  fileSize?: number | null;
};

export type AgentChatClaudeSessionMessage = {
  type: "user" | "assistant" | "system";
  uuid: string;
  sessionId: string;
  parentToolUseId: string | null;
  parentAgentId?: string | null;
  message: unknown;
  text?: string | null;
  /**
   * The provider's real time for this message, ISO-8601, when the runtime
   * exposes one (OpenCode `info.time.created`, Codex turn/item time). Absent
   * when the provider does not publish a per-message time — the subagent
   * transcript then suppresses the clock instead of rendering a placeholder.
   */
  timestamp?: string | null;
  subagentMetadata?: AgentChatSubagentMetadata | null;
};

export type AgentChatSubagentMetadata = {
  threadId?: string | null;
  parentThreadId?: string | null;
  label?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  name?: string | null;
  preview?: string | null;
  prompt?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
};

export type AgentChatSubagentTranscriptArgs = {
  sessionId: string;
  agentId: string;
  /** Optional task id from the legacy `system:task_*` path; the SDK keys on agentId. */
  taskId?: string | null;
  laneId?: string | null;
  limit?: number | null;
  offset?: number | null;
};

export type AgentChatMainTranscriptArgs = {
  /** ADE chat session id; the service resolves the backing Claude SDK session. */
  sessionId: string;
  limit?: number | null;
  offset?: number | null;
};

/**
 * One subagent transcript entry. Shape mirrors AgentChatClaudeSessionMessage
 * (the SDK's `SessionMessage` is identical for parent sessions and subagent
 * transcripts). Returns null for runtimes that don't surface subagent
 * transcripts (LM Studio, Droid).
 */
export type AgentChatSubagentTranscriptMessage = AgentChatClaudeSessionMessage;

export type AgentChatModelInfo = {
  id: string;
  displayName: string;
  description?: string | null;
  isDefault: boolean;
  reasoningEfforts?: Array<{ effort: string; description: string }>;
  defaultReasoningEffort?: string | null;
  serviceTiers?: string[];
  /**
   * Codex `model/list` `availableAccessPrograms.cyber` for the signed-in
   * account (camelCase program names). Absent: the catalog said nothing.
   */
  cyberAccessPrograms?: CodexAccessProgram[];
  /** Codex 0.172 `availableAccessPrograms.daybreakAvailability` for the signed-in account. */
  daybreakAvailability?: CodexDaybreakAvailability;
  aliases?: string[];
  maxThinkingTokens?: number | null;
  // OpenCode-backed model metadata
  modelId?: ModelId;
  family?: string;
  supportsReasoning?: boolean;
  supportsTools?: boolean;
  color?: string;
  cursorAvailability?: {
    cli: boolean;
    sdk: boolean;
  };
  /** Copilot SDK context-window options advertised by its live model catalog. */
  supportedContextTiers?: string[];
  /** Default Copilot context window in tokens. */
  contextWindow?: number;
  /** Copilot long-context window in tokens, when advertised. */
  longContextWindow?: number;
  /** Copilot Auto only: the profiles this machine's Copilot account may pick. */
  copilotAutoTiers?: AgentChatCopilotAutoTierOption[];
  /** Copilot's picker group, price band and retirement notice for the model. */
  copilotCategory?: "lightweight" | "versatile" | "powerful";
  costTier?: "low" | "medium" | "high" | "very_high";
  retiringNote?: string;
  cursorCliVariants?: Array<{
    modelId: string;
    reasoningEffort?: string;
    fastMode?: boolean;
  }>;
  /** Cursor rows: every catalog variant only runs in max mode (see `ModelDescriptor.cursorMaxModeOnly`). */
  cursorMaxModeOnly?: boolean;
  /** OpenCode rows: how Fast runs and which efforts it keeps (see `ModelDescriptor.openCodeFast`). */
  openCodeFast?: OpenCodeFastRoutes;
};

export type AgentChatModelCatalogModel = AgentChatModelInfo & {
  /** Canonical ADE registry id used for update/create calls. */
  id: ModelId;
  /** Provider/runtime model ref ADE sends under the hood. */
  runtimeModelId: string;
  provider: AgentChatProvider;
  providerKey: string;
  groupKey: AgentChatProvider;
  isAvailable: boolean;
  connected?: boolean;
  requiresConfiguration?: boolean;
  sourceRuntime?: AgentChatProvider;
  providerId?: string;
  providerName?: string;
  stale?: boolean;
  /**
   * Set on rows a stored API key makes reachable. The launch carries this id so
   * the runtime resolves the same key the row came from — two keys on one
   * provider can declare the same model id against different endpoints.
   */
  credentialId?: string;
};

export type AgentChatModelCatalogSubsection = {
  key: string;
  label: string;
  models: AgentChatModelCatalogModel[];
};

export type AgentChatModelCatalogProvider = {
  key: string;
  displayName: string;
  badgeColor: string;
  modelCount: number;
  subsections: AgentChatModelCatalogSubsection[];
};

export type AgentChatModelCatalogGroup = {
  key: AgentChatProvider;
  displayName: string;
  providers: AgentChatModelCatalogProvider[];
};

export type AgentChatModelCatalog = {
  groups: AgentChatModelCatalogGroup[];
  fetchedAt: string;
  stale?: boolean;
  /** The host's model directory, so clients overlay the same models and defaults. */
  modelManifest?: { manifest: ModelManifest; adeVersion: string | null };
};

/** The providers a chat model catalog can re-read on their own (`refreshProvider`); the rest come with any rebuild. */
export const MODEL_CATALOG_REFRESH_PROVIDERS = [
  "opencode",
  "pi",
  "muse",
  "cursor",
  "droid",
  "lmstudio",
  "ollama",
  "qwen",
  "kimi",
  "grok",
  "copilot",
  "devin",
  "antigravity",
] as const;

export type AgentChatModelCatalogRefreshProvider = (typeof MODEL_CATALOG_REFRESH_PROVIDERS)[number];

export type AgentChatModelCatalogMode = "cached" | "refresh-stale" | "force";

/**
 * Which cursor discovery source the requesting surface needs synchronously.
 * Chat surfaces run models through the Cursor SDK ("sdk"); Work-tab CLI lane
 * drafts run the cursor-agent CLI ("cli"). "all" (default) probes both, which
 * makes the refresh wait on the slower CLI spawn — surfaces that know their
 * flavor should pass it so the other source revalidates in the background.
 */
export type AgentChatCursorModelSource = "sdk" | "cli" | "all";

export type AgentChatModelCatalogArgs = {
  mode?: AgentChatModelCatalogMode;
  refreshProvider?: AgentChatModelCatalogRefreshProvider;
  cursorSource?: AgentChatCursorModelSource;
  /**
   * A person pressed Refresh (or Retry) for `refreshProvider`. Only then does
   * the host check a cached "not signed in" verdict again and ask the agent
   * past its failure backoff; a `force` the host or the picker schedules
   * itself (a stale catalog) does neither. A host that does not know it
   * ignores it.
   */
  userRefresh?: boolean;
};

/**
 * An MCP server an external embedder injects into a single chat.
 *
 * This is ADE's own provider-neutral shape, not a re-export of any one SDK's
 * type: every provider adapter translates it into that provider's native
 * config (Claude SDK `mcpServers`, Codex `config.mcp_servers`, Cursor inline
 * servers, Droid server list, OpenCode `mcp`). Keep it to the fields every
 * adapter can actually express — a field only one provider honors belongs on
 * that provider's own args, not here. The per-server tool filters are the one
 * exception, and they are refused at create/update on a provider that cannot
 * enforce them (`CALLER_MCP_SUPPORT[provider].toolFilters`), never ignored.
 */
export type AgentChatMcpToolFilter = {
  /**
   * Only these tools of the server reach the model. Bare tool names as the
   * server lists them (`search`, not `mcp__docs__search`). Never empty.
   */
  allowedTools?: string[];
  /** These tools of the server never reach the model. Bare tool names. */
  disallowedTools?: string[];
};

export type AgentChatMcpServerConfig =
  | ({
    type: "http" | "sse";
    url: string;
    headers?: Record<string, string>;
    /**
     * The names of headers the host supplied, without their values.
     *
     * Header values are credentials (a Bearer token, typically), so ADE never
     * writes them to durable chat state: the persisted record keeps the names
     * here and drops `headers`. A chat reloaded after a runtime restart
     * therefore comes back with `headerNames` and no `headers` until the host
     * sends the servers again through `updateSession({ mcpServers })`, and the
     * provider starts without those headers in the meantime (ADE says so in a
     * `system_notice`). Ignored on input when `headers` is present.
     */
    headerNames?: string[];
  } & AgentChatMcpToolFilter)
  | ({
    type: "stdio";
    command: string;
    args?: string[];
    env?: Record<string, string>;
  } & AgentChatMcpToolFilter);

/**
 * Honest report of what a provider did with a caller's MCP request. `level` and
 * `residual` mirror `CALLER_MCP_SUPPORT`.
 *
 * Branch on `level`, never on the presence of this object. `"enforced"` is the
 * ONLY level that means "the caller's servers plus ADE's are the whole surface";
 * `"best-effort"` means the servers were delivered but something of the user's
 * still loads, and `residual` says what. Treating any report as success
 * overpromises on four of six providers.
 *
 * `level` and `residual` describe strict mode, so they only make a claim when
 * `strictRequested` is true. Read `strictRequested` first: when it is false the
 * caller asked for delivery only, the user's own MCP config loads by design,
 * `residual` is null, and `mechanism` describes how the servers were delivered
 * rather than any enforcement — reporting a strict mechanism there would
 * describe an isolation ADE was never asked to perform.
 *
 * `delivered` means "nothing the caller asked for was dropped". It is false only
 * for a provider with no MCP surface. `createSession` refuses that combination
 * when servers were injected, rather than handing back a chat missing the tools
 * it was asked for — but a strict-mode request with NO servers is reported, not
 * refused, so a live session can carry `delivered: false` (strict mode asked of
 * a provider that has nothing to enforce it on). Check `delivered`, then branch
 * on `level`.
 */
export type AgentChatMcpCapability = {
  level: "enforced" | "best-effort" | "unsupported";
  mechanism: string;
  residual: string | null;
  delivered: boolean;
  /** Whether the caller asked ADE to withhold the user's own MCP config. */
  strictRequested: boolean;
};

/**
 * How completely a provider honored a host configuration request.
 *
 * "applied" — the provider received exactly what the caller asked for.
 * "best-effort" — ADE used the strongest mechanism the provider exposes, and
 *   the capability's `detail` names what is different about it.
 * "ignored" — the request did not reach the provider at all.
 *
 * Deliberately a different word set from `AgentChatMcpCapability["level"]`.
 * That one grades an *isolation* claim, where "enforced" means a thing provably
 * does not happen; this one grades a *delivery* claim.
 */
export type AgentChatHostConfigLevel = "applied" | "best-effort" | "ignored";

/**
 * Host instructions for one chat.
 *
 * `append` keeps ADE's own personal-chat prompt and adds the host text after
 * it. `replace` uses the host text alone, which is what a chat branded as the
 * host's own assistant wants — ADE's text names ADE.
 *
 * One field with a mode rather than two optional fields, because "system
 * prompt" plus "append system prompt" has a four-state matrix and two of those
 * states are somebody's bug.
 */
export type AgentChatHostInstructions = {
  mode: "append" | "replace";
  text: string;
};

/**
 * What the provider actually did with `instructions`.
 *
 * Present only when a caller supplied instructions, mirroring `mcpCapability`:
 * absent means never requested, not "ignored". Only two of six providers have
 * no real instruction channel, and on those the text rides the prompt ADE
 * already injects, which `detail` says plainly.
 */
export type AgentChatInstructionsCapability = {
  level: AgentChatHostConfigLevel;
  mode: "append" | "replace";
  /** The channel the text travelled on, or why it did not travel. */
  mechanism: string;
  /** Non-null when the level is not "applied": what an embedder should know. */
  detail: string | null;
};

/**
 * Which on-disk configuration layers a provider loads for this chat.
 *
 * "none" is the default for a personal/SDK chat and is today's behavior.
 * "project" loads files in the chat's own working directory (CLAUDE.md,
 * AGENTS.md); "user" loads the user's own global config; "all" loads both plus
 * the local layer. A host that ships its own CLAUDE.md in `requestedCwd` wants
 * "project" — "all" pulls the user's personal config into a host-branded
 * assistant, which an embedder should have to ask for explicitly.
 */
export type AgentChatSettingSources = "none" | "project" | "user" | "all";

/**
 * What the provider actually did with `settingSources`.
 *
 * The level is per requested value, because a provider can honor one value and
 * not another: Codex always reads AGENTS.md from the thread cwd and has no
 * switch, so "project" describes what it already does while "none" cannot be
 * honored at all.
 */
export type AgentChatSettingSourcesCapability = {
  level: AgentChatHostConfigLevel;
  value: AgentChatSettingSources;
  mechanism: string;
  detail: string | null;
};

/**
 * What the provider can enforce of a structured permission policy.
 *
 * Same word set as `AgentChatMcpCapability["level"]` on purpose: this is an
 * enforcement claim, not a delivery one. "unsupported" is also what a session
 * that carries no policy reports, so an embedder never reads an enforcement
 * claim for rules it did not write.
 */
export type AgentChatPermissionCapability = {
  level: "enforced" | "best-effort" | "unsupported";
  mechanism: string;
  /**
   * The clauses of the policy that are not applied as written, or null when
   * every clause is.
   *
   * Non-null does NOT imply "best-effort". A clause can go unapplied while the
   * level stays "enforced", because what replaced it is STRICTER than what was
   * asked for: `sandboxRoot` is never applied on Claude under `fallback:
   * "deny"`, and the reason is that every mutating built-in the policy did not
   * name is denied outright instead. Read `level` for the enforcement claim and
   * this field for what was traded to make it.
   */
  residual: string | null;
};

/**
 * A structured tool-permission policy supplied by an embedder at create time.
 *
 * Tool names are provider-neutral. An MCP tool is named `mcp:<server>:<tool>`,
 * and `mcp:<server>:*` names every tool of that server. Any other string is
 * matched against the provider's own tool name, case-insensitively, with an
 * optional trailing `*` for a prefix match. Built-in tool names are
 * provider-specific, so `Bash` is a Claude name and does not exist on Codex.
 *
 * Precedence on Claude, highest first: `deniedTools`, then `allowedTools` and
 * `autoApproveMcpServers`, then `sandboxRoot` containment (which applies to
 * commands and file writes only), then `fallback`.
 *
 * On Codex only the last two rungs exist: the three tool fields are read by the
 * Claude tool-list builder and the Claude `canUseTool` hook and by nothing
 * else, so a Codex decision is containment and then `fallback`, with the
 * command text never consulted.
 *
 * `fallback` is required. A policy with no fallback has no obvious default, and
 * defaulting to "ask" would park a turn for an embedder that renders no
 * approval card.
 *
 * What each provider does with this object is reported on the session as
 * `permissionCapability`. `PERMISSION_POLICY_SUPPORT` in
 * `shared/hostSessionConfig.ts` is the source of truth.
 */
export type AgentChatPermissionPolicy = {
  /** Tools that run without asking. */
  allowedTools?: string[];
  /** Tools that are refused outright and never asked about. Wins over `allowedTools`. */
  deniedTools?: string[];
  /** Every tool of these MCP servers is allowed. Equivalent to `mcp:<server>:*`. */
  autoApproveMcpServers?: string[];
  /**
   * Absolute path. Commands and file writes inside it are allowed; outside it
   * they follow `fallback`.
   */
  sandboxRoot?: string;
  /** What happens to anything the rules above do not match. */
  fallback: "ask" | "deny";
};

export type AgentChatCreateArgs = PersonalAttachmentRootsField & {
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
  /**
   * `false`: this launch does not become the machine's remembered launch
   * defaults (`chat-launch-defaults.json`). For launches ADE configured rather
   * than the person, such as the onboarding tour's first chat. Absent: remember.
   */
  rememberLaunchDefaults?: boolean;
  laneId: string;
  provider: AgentChatProvider;
  model: string;
  modelId?: ModelId;
  title?: string | null;
  sessionProfile?: AgentChatSessionProfile;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /**
   * The faster tier Fast asks for: "ultrafast" (Codex, on accounts whose
   * catalog offers it) or absent/null for plain Fast. Only read when fastMode
   * is on and the model lists the tier; otherwise Fast is plain Fast.
   */
  fastTier?: "ultrafast" | null;
  cursorCloudServiceTier?: CursorCloudServiceTier | null;
  /** Codex Daybreak; see `AgentChatSession.codexDaybreak`. */
  codexDaybreak?: boolean;
  /**
   * Start a Devin Cloud chat driven over the ACP relay. The chat's turns run on
   * a Devin VM; `provider` must be `devin`.
   */
  devinCloud?: AgentChatDevinCloudConfig | null;
  /** @deprecated Use fastMode. Accepted for older renderer/IPC callers. */
  codexFastMode?: boolean;
  permissionMode?: AgentChatPermissionMode;
  interactionMode?: AgentChatInteractionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  claudeOutputStyle?: string | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  instanceId?: string;
  /**
   * Launch this chat from a saved harness preset. The runtime resolves it
   * against the account-scoped preset list and the machine's own stores; an id
   * that no longer names a preset fails the chat's turns with the reason, not
   * the create.
   */
  presetId?: string;
  /**
   * The launching machine's copy of the preset `presetId` names. The chat may
   * run on another machine whose synced copy of the list is behind; that
   * machine adds this one to its list when it has no newer copy. Ids into the
   * key and sign-in stores only, never a secret.
   */
  presetSnapshot?: HarnessPreset;
  /**
   * Launch this chat on a specific stored API credential, for a model chosen
   * from a provider-card key rather than from a preset.
   */
  credentialId?: string;
  piProfileId?: string | null;
  piProviderId?: string | null;
  piModelId?: string | null;
  piSessionId?: string | null;
  piSessionFile?: string | null;
  /** Muse Code MSP session id (UUIDv7) used for `session/resume` and CLI handoff. */
  museSessionId?: string | null;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
  identityKey?: AgentChatIdentityKey;
  /**
   * The bot this identity chat is (`shared/types/bots.ts`), for a chat made
   * in a bots scope. Left out on a project's CTO session: its runtime maps
   * that one session to `ctoBotIdFor(<project scope>)`.
   */
  botId?: string;
  surface?: AgentChatSurface;
  personalProfile?: AgentChatPersonalProfile;
  automationId?: string | null;
  automationRunId?: string | null;
  openInUi?: boolean;
  requestedCwd?: string;
  runtimeMode?: AgentChatRuntimeMode;
  goal?: string | null;
  recoveredFromSessionId?: string;
  /**
   * Predetermined session id. Used so a Cursor Cloud Agent.create can stamp
   * ade_session_id before the ADE chat row exists.
   */
  sessionId?: string;
  // Spawn lineage — set when one chat spawns another.
  orchestrationParentSessionId?: string;
  spawnKind?: AgentChatSpawnKind;
  /**
   * `--no-parent`: the calling agent asked for a separate top-level chat, so
   * its chat is not recorded as the launcher. Only removes a link; the link
   * itself still comes only from the RPC-stamped `runtimeActor`.
   */
  noParent?: boolean;
  /**
   * MCP servers injected by the caller for this chat only. Merged with (never
   * replacing) the ADE-managed servers a session already receives — the CTO
   * leases keep working alongside them. Providers that cannot
   * accept injected servers report it through `mcpCapability` on the session
   * rather than dropping them silently.
   */
  mcpServers?: Record<string, AgentChatMcpServerConfig>;
  /**
   * Ask ADE to withhold the user's own MCP configuration from this chat.
   *
   * This is a request, not a guarantee, and it is fully honored on exactly one
   * provider. Only Claude has a real switch; everywhere else ADE applies the
   * strongest mechanism the provider exposes and something still gets through:
   *
   * | provider | strict mode | what still loads anyway                    |
   * |----------|-------------|--------------------------------------------|
   * | claude   | enforced    | nothing (MCP-wise)                         |
   * | codex    | best-effort | servers contributed by a Codex *plugin*    |
   * | cursor   | best-effort | user-layer servers                         |
   * | droid    | best-effort | tools appearing only after the first sweep |
   * | opencode | best-effort | the global OpenCode config dir (for auth)  |
   * | pi       | unsupported | n/a — no MCP surface at all                |
   *
   * Even on Claude, "enforced" scopes to MCP only: the user's rules, commands,
   * and output styles still load. That is deliberate — they are not MCP, and
   * withholding them is not what this flag asks for.
   *
   * Read `mcpCapability` on the created session for the machine-readable
   * version, including each provider's exact residual. `CALLER_MCP_SUPPORT`
   * in `shared/callerMcpServers.ts` is the source of truth this table mirrors.
   *
   * Absent means today's behavior: the user's MCP config loads as it always has,
   * except on the lightweight session profile every SDK/personal chat uses,
   * which is strict by default to stay lean. An explicit `false` is not the same
   * as absent — it overrides that default and asks for the user's MCP config,
   * which is how an embedder gets `loadUserMcpServers: true` on a personal chat.
   */
  strictMcpConfig?: boolean;
  /**
   * Structured tool-permission policy. The presence of this object is a third
   * accepted form of the SDK's `permissions` field, alongside the two presets.
   *
   * Honored differently per provider — Claude enforces it through
   * `allowedTools`/`disallowedTools` plus a `canUseTool` gate, Codex applies
   * only `sandboxRoot` and `fallback` because it raises no approval for a plain
   * MCP call. Read `permissionCapability` on the created session for the
   * machine-readable version.
   */
  permissionPolicy?: AgentChatPermissionPolicy;
  /**
   * Host instructions for this chat, replacing or extending ADE's own
   * personal-chat prompt.
   *
   * A bare string is accepted and means `{ mode: "append", text }`. Every
   * provider carries the text, but only four carry it on a real instruction
   * channel; on Cursor and Droid it joins the prompt ADE already prefixes into
   * the turn. Read `instructionsCapability` on the created session for the
   * per-provider truth. `INSTRUCTIONS_SUPPORT` in `shared/hostSessionConfig.ts`
   * is the source that report is computed from.
   */
  instructions?: AgentChatHostInstructions | string;
  /**
   * Which on-disk configuration layers this chat's provider loads.
   *
   * Defaults to "none" for a personal chat, which is the behavior every
   * existing caller already gets. Honored fully on Claude only; Codex reports
   * "project" and "all" as best-effort because it always reads AGENTS.md from
   * the chat's working directory and offers no switch, and the remaining four
   * providers report "ignored". Read `settingSourcesCapability` on the created
   * session rather than assuming the value took effect.
   */
  settingSources?: AgentChatSettingSources;
};

/**
 * A draft composer's warmup request (`agentChat.prewarmDraft`): the same
 * fields its `create` will send, plus the chat id the draft reserved. The
 * `create` that sends that id and resolves to the same settings adopts the
 * warm provider instead of starting a new one.
 */
export type AgentChatPrewarmDraftArgs = AgentChatCreateArgs & {
  sessionId: string;
  /** Cursor's runtime pick for the first send; a cloud agent is not warmed. */
  cursorRuntime?: AgentChatRuntime;
};

export type AgentChatPrewarmDraftResult = {
  warming: boolean;
  /** Why nothing was warmed. Informational only. */
  reason?:
    | "unsupported_launch"
    | "chat_exists"
    | "unavailable"
    | "invalid_settings"
    | "provider_not_supported";
};

export type AgentChatImportExternalSessionArgs = {
  provider: AgentChatImportProvider;
  externalSessionId: string;
  laneId: string;
  cwd: string | null;
  fork: boolean;
  title?: string;
  /** Catalog model id for the imported ADE chat. Cross-family values replay the transcript. */
  model?: string;
  /**
   * The model the source session last ran on, as the provider recorded it.
   * Picks the model when `model` is absent; ignored when it does not resolve
   * to a model of the source provider's family.
   */
  sourceModel?: string | null;
  /** The thinking level the source session ran with; kept when the model is. */
  sourceReasoningEffort?: string | null;
  /**
   * The provider account the imported ADE chat should run on, when the user
   * picked one. Omitted keeps the chat on ADE's default account for the
   * provider; the transcript is moved into whichever account the chat uses.
   */
  instanceId?: string | null;
  /**
   * The config home the source transcript was found in, when the host knows it.
   * A source outside the default home (an ADE account) is read from there
   * instead of being looked up under `~/.claude` / `~/.codex`.
   */
  configHome?: string | null;
};

export type AgentChatImportExternalSessionResult = {
  chatSessionId: string;
  chatSummary: AgentChatSessionSummary;
  /**
   * The provider-native id the imported chat is actually bound to. It differs
   * from the requested external id whenever the import copied the session — a
   * Codex fork thread, or a transplanted Claude transcript — and the caller
   * needs it to record that copy as ADE-created rather than a new session to
   * import. A continue-in-place import binds to the source thread and returns
   * the requested external id, so every import can name its target: required,
   * because an unnamed fork target is a copy nothing marks as ADE-created.
   */
  providerTargetId: string;
  replayFork?: AgentChatReplayForkDisclosure;
};

/**
 * Args for headlessly launching an agent in a lane with no mounted chat pane.
 * Creates the session and fires the first turn off without awaiting it, so a
 * caller (e.g. the multi-lane Linear launch flow) can spin up N lanes that each
 * start working immediately. The kickoff text drives the first turn; optional
 * context attachments (Linear issues) are forwarded
 * to that turn the same way an interactive send would.
 */
export type AgentChatLaunchArgs = AgentChatCreateArgs & {
  kickoffText: string;
  kickoffDisplayText?: string;
  contextAttachments?: AgentChatContextAttachment[];
};

/** CLI provider profiles a headless CLI launch can target. */
export type AgentChatCliLaunchProvider =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity";

/**
 * Launch a tracked CLI/terminal agent (not the in-process chat SDK) with one or
 * more Linear issues attached before the process spawns, so the agent inherits
 * `ADE_LINEAR_ISSUE_IDS` + `ADE_LINEAR_CONTEXT_FILE` and can read/update its
 * issue through `ade linear`. The kickoff prompt is submitted to the agent on
 * launch. Provider/model/permission build the startup command server-side.
 */
export type AgentChatLaunchCliArgs = {
  /** Codex only: "ultrafast" asks for Ultrafast when Fast is on. */
  fastTier?: "ultrafast" | null;
  laneId: string;
  provider: AgentChatCliLaunchProvider;
  /** Runtime model ref for the provider's fresh-launch CLI flags. */
  model?: string | null;
  reasoningEffort?: string | null;
  /** Fast-mode override for runtimes that expose a fast tier. */
  fastMode?: boolean | null;
  /** @deprecated Use fastMode. Accepted for older renderer/IPC callers. */
  codexFastMode?: boolean | null;
  permissionMode?: AgentChatPermissionMode;
  /** Droid's own level; wins over `permissionMode` (the word cannot carry AGI). */
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  /** Muse's own approval mode; wins over `permissionMode`. */
  musePermissionMode?: AgentChatMusePermissionMode | null;
  /** Devin's own terminal mode; wins over `permissionMode` (the word cannot carry Ask). */
  devinPermissionMode?: AgentChatDevinPermissionMode | null;
  /** Prompt submitted to the CLI agent once it starts. */
  kickoffPrompt: string;
  /** Linear issues to attach to the new session before spawn. */
  linearIssues?: LaneLinearIssue[];
  title?: string;
  /**
   * Which Claude/Codex provider account the CLI launches as. Absent means the
   * provider's default. Ignored for every other provider, which has one
   * identity per machine.
   */
  instanceId?: string | null;
  /**
   * Saved harness preset the CLI launches under. The preset's env is applied to
   * the spawned process and its model id reaches the CLI unrewritten. The CLI
   * gate still applies: a preset on a harness whose CLI cannot take an outside
   * key launches the native CLI instead.
   */
  presetId?: string | null;
  /** Stored API credential the CLI launches under, when no preset is named. */
  credentialId?: string | null;
  /** Foreground opens/focuses the session; background leaves focus alone. */
  disposition?: "foreground" | "background";
  /** Who made the call; see `AgentChatRuntimeActor`. Stamped by the RPC server only. */
  runtimeActor?: AgentChatRuntimeActor;
};

export type AgentChatLaunchCliResult = {
  sessionId: string;
  ptyId: string;
  pid: number | null;
  /** Identifiers of the issues attached to the launched session. */
  attachedLinearIssueIds: string[];
};

export type AgentChatRuntimeMode = "interactive" | "print";

/**
 * Providers ADE can fork into a new local chat: Claude (SDK `resume` +
 * `forkSession`), Codex (app-server `thread/fork`), OpenCode
 * (`POST /session/{id}/fork`), Droid (SDK `droid.fork_session`), and Cursor.
 *
 * Cursor is the odd one out: `@cursor/sdk` has no fork/clone surface at all and
 * a thread cannot be resumed twice, so ADE forks it at the ADE layer instead —
 * the new chat starts on a fresh Cursor agent with the source conversation
 * replayed into it verbatim (bounded by the target model's context window),
 * the same replay used when an agent rotates. Fork requires source and target
 * on the same provider; the model may still change within that provider.
 *
 * Pi forks with its own `createBranchedSession` (the worker's `fork`), also
 * from an earlier turn. Kimi forks with ACP `session/fork`, whole sessions
 * only: ACP carries no cut point, so "Fork from here" on Kimi replays the kept
 * turns instead.
 *
 * The other ACP providers (qwen, grok, devin, antigravity) are absent: they
 * advertise no `session/fork`, so a fork from one of them replays the
 * transcript.
 */
export const HANDOFF_FORK_PROVIDERS = ["claude", "codex", "opencode", "droid", "copilot", "cursor", "muse", "pi", "kimi"] as const;

export function providerSupportsHandoffFork(provider: AgentChatProvider | null | undefined): boolean {
  return provider != null && (HANDOFF_FORK_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * True when a provider's fork is an ADE-side transcript replay onto a fresh
 * provider thread rather than a native provider fork, so the UI must not
 * promise a copied provider thread. Cursor is the only one today: its SDK has
 * no fork surface and a thread cannot be resumed twice, so the forked chat
 * starts on a new agent with the whole conversation replayed into it.
 */
export function providerForkReplaysTranscript(provider: AgentChatProvider | null | undefined): boolean {
  return provider === "cursor";
}

/**
 * Droid and Muse fork locally (Muse with MSP `session/fork`), but their
 * session stores are machine-local (Muse's under `<museHome>/sessions`), so the
 * relocated-file resume path is not portable across ADE machines yet. Cursor's
 * fork is an ADE-side transcript replay with no transportable provider artifact
 * at all, so there is nothing to package for another machine. Derived from the
 * local set rather than restated, so adding a provider to one list cannot
 * silently leave the other behind.
 */
// Cross-machine fork now covers every handoff-capable provider: providers
// without a native (portable) session use the ADE-side full-transcript replay
// onto a fresh destination thread, which is machine-independent.
// Copilot's server-level fork belongs to the source CLI's connection and cannot
// be resumed by a different machine's Copilot installation.
export const CROSS_MACHINE_HANDOFF_FORK_PROVIDERS = ["claude", "codex", "opencode", "droid", "cursor", "muse"] as const;

export function providerSupportsCrossMachineHandoffFork(provider: string | null | undefined): boolean {
  return provider != null
    && (CROSS_MACHINE_HANDOFF_FORK_PROVIDERS as readonly string[]).includes(provider);
}

export type AgentChatHandoffArgs = {
  sourceSessionId: string;
  targetModelId: ModelId;
  mode?: "brief" | "fork";
  /**
   * Lane for the new chat. Brief handoffs may target any lane in the same
   * project (the renderer creates a new lane first when the user picks
   * "new lane"). Fork handoffs must stay in the source lane because provider
   * transcripts are keyed to the lane worktree; a differing value is rejected.
   */
  targetLaneId?: string | null;
  /** Optional user-authored note appended to the handoff prompt. Blank notes are ignored. */
  handoffNote?: string | null;
  /**
   * Fork only: keep the conversation through this finished turn and drop the
   * later ones ("Fork from here"). Omitted, or the latest turn, forks the
   * whole chat.
   */
  throughTurnId?: string | null;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
  /**
   * When set (including `null` for "no extra reasoning"), combined with the target
   * model to pick a valid reasoning tier. When omitted, inherits from the source
   * session the same way as a legacy handoff.
   */
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /** "ultrafast" asks for Codex Ultrafast when Fast is on; absent/null is plain Fast. */
  fastTier?: "ultrafast" | null;
  /** @deprecated Use fastMode. Accepted for older renderer/IPC callers. */
  codexFastMode?: boolean;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  permissionMode?: AgentChatPermissionMode;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
};

export type AgentChatHandoffResult = {
  session: AgentChatSession;
  usedFallbackSummary: boolean;
  /**
   * Present when the fork seeded the target via full-transcript replay
   * (cross-provider, or a provider without a native fork such as Cursor) and
   * oldest turns were dropped to fit the target context window or provider
   * input limit.
   */
  replayFork?: AgentChatReplayForkDisclosure;
  /**
   * A handoff from an agent CLI terminal: where the new chat's context came
   * from. `provider_transcript`: the CLI's own conversation file (a fork
   * copies it whole). `terminal_output`: ADE never learned the conversation
   * id, so the brief carries the terminal's last output instead.
   */
  cliContextSource?: "provider_transcript" | "terminal_output";
};

/**
 * Open the chat's side chat with a first message, or send the message to the
 * side chat it already has (a chat has at most one). See `shared/sideChat.ts`.
 */
export type AgentChatStartSideChatArgs = {
  /** The main chat. */
  sessionId: string;
  text: string;
  /** Who made the call; see `AgentChatRuntimeActor`. Stamped by the RPC server only. */
  runtimeActor?: AgentChatRuntimeActor;
};

export type AgentChatStartSideChatResult = {
  /** The side chat. Lives on the main chat's machine, lane and folder. */
  session: AgentChatSession;
  /** False when the message went to the side chat the main chat already had. */
  created: boolean;
};

/** End a side chat for good. Either the side chat's id or its main chat's id. */
export type AgentChatEndSideChatArgs = {
  sessionId: string;
  /**
   * The side chat the caller means to end. When set and the main chat now has
   * a different one (another client replaced it), nothing is ended and the
   * call fails, so a window never deletes a side chat it was not showing.
   */
  expectedSideSessionId?: string | null;
};

export type AgentChatEndSideChatResult = {
  /** The side chat that was ended, or null when there was none. */
  endedSessionId: string | null;
};

export type AgentChatReplayForkDisclosure = {
  truncated: boolean;
  truncatedTurnCount: number;
  keptTurnCount: number;
};

export type AgentChatCrossMachineTargetConfig = {
  targetModelId: ModelId;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /** "ultrafast" asks for Codex Ultrafast when Fast is on; absent/null is plain Fast. */
  fastTier?: "ultrafast" | null;
  /** Codex Daybreak (`AgentChatSession.codexDaybreak`); a destination that does not know it ignores it. */
  codexDaybreak?: boolean;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  permissionMode?: AgentChatPermissionMode;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
};

export type AgentChatCrossMachineHandoffCapsule = {
  version: 1;
  handoffId: string;
  createdAt: string;
  source: {
    machineName: string;
    /** Machine identity stamped by the source brain for return validation. */
    machineKey?: string;
    sessionId: string;
    provider: AgentChatProvider;
    model: string;
    title: string | null;
    laneName: string;
    branchRef: string;
    headSha: string;
    originUrl: string;
    /**
     * The moved chat's parent and spawn kind on the source machine. Absent on
     * older sources and for a chat with no parent. The destination keeps the
     * link only when that parent is a chat it can reach.
     */
    orchestrationParentSessionId?: string;
    spawnKind?: AgentChatSpawnKind;
  };
  /** Original source lane identity. Optional for compatibility with v1 peers. */
  sourceLane?: {
    laneId: string;
    /** Always null. Older peers read the key, so it stays on the wire. */
    parentLaneId?: string | null;
    name: string;
  };
  /** Set only when this chat's parent is also moved by the same batch. */
  parentLink?: {
    destinationParentSessionId: string;
    spawnKind: AgentChatSpawnKind;
  };
  /** Portable durable wakeups/cron jobs attached to this chat. */
  scheduledWork?: Array<{
    id?: string;
    kind: "wakeup" | "cron" | "loop";
    prompt: string;
    reason?: string;
    runAt?: string;
    cron?: string;
    expiresAt?: string;
    paused?: boolean;
  }>;
  /** The first destination chat in the chain owns the return address. */
  origin?: AgentChatCrossMachineHandoffOrigin;
  /** Present when this move returns an arrived chat to its original chat. */
  returnTo?: {
    sessionId: string;
    laneId: string;
    arrivalHandoffId: string;
  };
  /** Batch-only lane and continuation metadata. */
  batchMove?: AgentChatCrossMachineCapsuleBatchMove;
  target: AgentChatCrossMachineTargetConfig;
  /** The source chat's own sign-in route. Older destinations ignore it. */
  route?: AgentChatCrossMachineRoute;
  brief: string;
  artifacts: {
    fileChanges: string[];
    commands: string[];
    errors: string[];
  };
  linearIssues: Array<{
    identifier: string;
    title: string;
    url: string | null;
  }>;
  continuationPrompt: string;
  /**
   * The chat's fallback chain, when the move keeps its model. The destination
   * checks it again there (an account travels by its email in `accountLabel`)
   * and starts its live state fresh, except `fallbackPlace`. Absent from
   * older sources.
   */
  fallbackChain?: AgentChatFallbackChain;
  /**
   * With `fallbackChain`, when the chat moves while on a backup: the step it
   * is on, the model it left (its account by email) and its planned return,
   * so it keeps going down and still goes back. Absent from older sources.
   */
  fallbackPlace?: AgentChatPortableFallbackPlace;
  /**
   * Absent = brief (v1 capsules). Fork capsules carry the provider-native
   * session history in `forkTransport` and the ADE transcript in
   * `transcriptEnvelopes`. Fork is only sent to destinations whose preflight
   * advertised `forkHandoffSupport.supported`, so older ADE builds never
   * silently downgrade a fork to a brief.
   */
  mode?: "brief" | "fork";
  forkTransport?: AgentChatCrossMachineForkTransport;
  transcriptEnvelopes?: {
    /** Gzipped JSONL of AgentChatEventEnvelope lines, base64-encoded. */
    contentBase64Gzip: string;
    uncompressedBytes: number;
    /** True when older events were dropped to fit the transport cap. */
    truncated: boolean;
  };
  /**
   * Work no remote has: unpushed commits plus a snapshot commit of the
   * working tree (tracked edits, deletes and untracked files; ignored files
   * stay behind). Present only when the user opted in (`includeChanges`).
   * The destination applies it into a new worktree with the edits uncommitted.
   * See `handoffGitBundle.ts`.
   */
  gitBundle?: AgentChatCrossMachineGitBundle;
  /**
   * Set when the moved session is a tracked agent CLI (Claude Code, Codex, …)
   * rather than a chat. The destination starts a CLI in the moved lane instead
   * of a chat; `target` then only names a model for the checks, and `brief`
   * is what a fresh CLI is given as its first prompt. Only sent to
   * destinations whose preflight answered `cliMoveSupport: 1`.
   */
  cli?: AgentChatCrossMachineCliMove;
};

/**
 * A tracked agent CLI session moving to another machine. Its launch settings
 * travel as they are (an agent's move never changes them, so it can't widen
 * what the CLI may do), and its own conversation file travels when the agent
 * keeps it in a file ADE can carry (Claude Code, Codex).
 */
export type AgentChatCrossMachineCliMove = {
  /** The source row's tool type ("claude", "codex", "cursor-cli", …). */
  toolType: string;
  /** The CLI's agent, as its launch names it. */
  provider: AgentChatCliLaunchProvider;
  /**
   * `resume`: `conversation` is written where the agent looks on the
   * destination (under the destination lane's path) and the CLI resumes it.
   * `fresh`: a new CLI with the same launch settings, given `brief` as its
   * first prompt; `freshReason` says why.
   */
  continuation: "resume" | "fresh";
  freshReason?: string | null;
  /** The CLI's own conversation file(s), for `resume`. */
  conversation?: AgentChatCrossMachineForkTransport;
  launch: {
    model?: string | null;
    reasoningEffort?: string | null;
    fastMode?: boolean | null;
    fastTier?: "ultrafast" | null;
    permissionMode: AgentChatPermissionMode;
    claudePermissionMode?: AgentChatClaudePermissionMode | null;
    codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
    codexSandbox?: AgentChatCodexSandbox | null;
    droidPermissionMode?: AgentChatDroidPermissionMode | null;
    musePermissionMode?: AgentChatMusePermissionMode | null;
    devinPermissionMode?: AgentChatDevinPermissionMode | null;
    /** A saved harness preset (synced with the account; a missing one falls back to the CLI's own sign-in). */
    presetId?: string | null;
  };
  /** The CLI's account, by its signed-in email (account ids are per machine). */
  accountEmail?: string | null;
  /** The source row's goal (its first prompt), kept on the destination row. */
  goal?: string | null;
};

/** How a moved CLI started on the destination, as the destination reports it. */
export type AgentChatCrossMachineCliArrival = {
  continuation: "resume" | "fresh";
  /** Why it started fresh, or what else the person should know; null when nothing. */
  notice: string | null;
};

/**
 * What a moved chat keeps of its sign-in route (a `--via` route or saved
 * preset, a stored API key, a Claude or Codex account), by the rule a model
 * change follows on one machine: a preset for the same model, a key or an
 * account for the same provider. Ids into stores, never a secret.
 */
export type AgentChatCrossMachineRoute = {
  /** The source route in plain words ("API key · openai"). */
  label: string;
  /** The source had a route this move can't keep (another model or provider). */
  dropped?: boolean;
  presetId?: string;
  /** The source machine's copy of a saved preset, for a list not synced there yet. */
  presetSnapshot?: HarnessPreset;
  credentialId?: string;
  /**
   * A Claude or Codex account. Account ids are per machine ("claude-2" can be
   * another login elsewhere), so it travels as its signed-in email; null when
   * the source never read it.
   */
  account?: { email: string | null };
};

/** What a batch item's capsule says about its batch (`capsule.batchMove`). */
export type AgentChatCrossMachineCapsuleBatchMove = {
  batchId: string;
  laneImportId: string;
  destinationLaneId: string;
  carriedChanges: boolean;
  snapshotSha: string | null;
  note?: string | null;
  modeFallbackReason?: string | null;
};

/**
 * Everything the orchestrator tells prepare about a batch item's move: the
 * capsule's `batchMove`, plus the capsule-level lane and parent fields the
 * destination reads (`sourceLane`, `parentLink`).
 */
export type AgentChatCrossMachineBatchMoveContext = AgentChatCrossMachineCapsuleBatchMove & {
  sourceLane: NonNullable<AgentChatCrossMachineHandoffCapsule["sourceLane"]>;
  parentLink?: NonNullable<AgentChatCrossMachineHandoffCapsule["parentLink"]>;
};

export type AgentChatCrossMachineGitBundle = {
  /** `git bundle` bytes, base64. */
  contentBase64: string;
  bytes: number;
  /** Branch tip the commits end at (equals `source.headSha`). */
  branchHeadSha: string;
  /** Snapshot commit on top of the tip holding the working tree. Null when clean. */
  snapshotSha: string | null;
  /** Commits that no remote has, from oldest to newest, excluding the snapshot. */
  unpushedCommitCount: number;
  changedFileCount: number;
};

export type AgentChatCrossMachineHandoffOrigin = {
  machineKey: string;
  machineName: string;
  sessionId: string;
  laneId: string;
};

/** Imported transcript boundary on a chat that arrived from another machine. */
export type AgentChatCrossMachineArrival = {
  handoffId: string;
  originSessionId: string;
  /** Local sequence before destination work starts, used to package only its transcript suffix. */
  localSequenceAtArrival: number;
};

/** How the agent that asked for a move is related to the chat being moved. */
export type AgentChatCrossMachineMoveRelation = "self" | "descendant" | "other";

/**
 * How a lane a batch imported got its environment setup on the destination.
 * `not_needed`: the batch landed in a lane that already existed there (a
 * return, a reused lane, a primary checkout), so setup did not run again.
 */
export type AgentChatCrossMachineLaneSetupStatus = "running" | "completed" | "failed" | "not_configured" | "not_needed";

export type AgentChatCrossMachineBatchMoveArgs = {
  machine: string;
  sessionIds?: string[];
  includeDescendants?: boolean;
  allWorkOnThisMachine?: boolean;
  mode?: "fork" | "brief";
  includeChanges?: boolean;
  whenBusy?: "wait" | "interrupt";
  note?: string;
  /** Set the repository up on the destination first when it is missing (GitHub only). */
  clone?: boolean;
};

export type AgentChatCrossMachineBatchMoveItemState =
  | "pending"
  | "sending"
  | "awaiting_approval"
  | "continued"
  | "cancelled"
  | "failed"
  | "unknown"
  | "blocked";

type AgentChatCrossMachineBatchMoveItemBase = {
  id: string;
  state: AgentChatCrossMachineBatchMoveItemState;
  dependsOn: string[];
  sourceLaneId: string;
  destinationLaneId?: string | null;
  error?: string | null;
  updatedAt: string;
};

/** A lane the batch imports on the destination before any of its chats. */
export type AgentChatCrossMachineBatchMoveLaneItem = AgentChatCrossMachineBatchMoveItemBase & {
  kind: "lane";
  importId: string;
  /** Origin lane to reuse for a batch return; the lane import applies changes there. */
  returnToLaneId?: string | null;
  carriedChanges?: boolean;
  snapshotSha?: string | null;
  /**
   * The source lane's Git work as the move carried it: its HEAD commit and the
   * tree of its working tree (untracked files in, ignored files out). Set when
   * the lane leaves the source; absent on records from older ADE.
   */
  carriedHeadSha?: string | null;
  carriedTreeSha?: string | null;
  warning?: string | null;
  laneSetupStatus?: AgentChatCrossMachineLaneSetupStatus;
};

/** A chat the batch moves once its lane (and parent chat, if selected) arrived. */
export type AgentChatCrossMachineBatchMoveChatItem = AgentChatCrossMachineBatchMoveItemBase & {
  kind: "chat";
  sourceSessionId: string;
  sourceChatTitle?: string | null;
  handoffId: string;
  mode: "fork" | "brief";
  requestedFor?: AgentChatCrossMachineMoveRelation;
  modeFallbackReason?: string | null;
  destinationSessionId?: string | null;
};

export type AgentChatCrossMachineBatchMoveItem =
  | AgentChatCrossMachineBatchMoveLaneItem
  | AgentChatCrossMachineBatchMoveChatItem;

export type AgentChatCrossMachineBatchMoveRecord = {
  batchId: string;
  state: "awaiting_approval" | "pending" | "running" | "completed" | "partial" | "cancelled";
  machineKey: string;
  machineName: string;
  requestedBy: "user" | "agent";
  requestingSessionId?: string | null;
  approvedByPerson?: boolean;
  requestedAt: string;
  updatedAt: string;
  includeChanges: boolean;
  whenBusy: "wait" | "interrupt";
  note: string | null;
  /** The destination sets the repository up first when it is missing. Absent on older records: no. */
  clone?: boolean;
  items: AgentChatCrossMachineBatchMoveItem[];
};

/** The caller-chat summary of a batch that still needs the person's decision. */
export type AgentChatCrossMachineBatchMoveApproval = {
  batchId: string;
  machineName: string;
  chats: Array<{ sessionId: string; title: string | null }>;
  /** Number of lanes imported alongside the chats, if the host supports lane counts. */
  laneCount?: number;
};

export type AgentChatGetCrossMachineBatchMoveArgs = { batchId: string };
export type AgentChatRetryCrossMachineBatchMoveArgs = { batchId: string };
export type AgentChatCrossMachineBatchSourceChangedArgs = { batchId: string };
/** Whether a batch's source lanes have Git work the move did not carry. */
export type AgentChatCrossMachineBatchSourceChangedResult = {
  changed: boolean;
  /** What changed, for logs. */
  reason?: string | null;
};
export type AgentChatResolveCrossMachineBatchMoveApprovalArgs = { batchId: string; approve: boolean };

/** A branch-only lane import, used for lanes that have no selected chat. */
export type AgentChatCrossMachineLaneImportArgs = {
  importId: string;
  sourceMachineName: string;
  sourceMachineKey?: string;
  sourceLane: {
    laneId: string;
    /** Always null. Older peers read the key, so it stays on the wire. */
    parentLaneId?: string | null;
    name: string;
  };
  /** Existing origin lane for a return; do not create or select another lane. */
  returnToLaneId?: string;
  branchRef: string;
  headSha: string;
  originUrl: string;
  gitBundle?: AgentChatCrossMachineGitBundle;
};

export type AgentChatCrossMachineLaneImportResult = {
  importId: string;
  laneId: string;
  reusedLane: boolean;
  carriedChanges: boolean;
  snapshotSha: string | null;
  warnings: string[];
  setupStatus?: AgentChatCrossMachineLaneSetupStatus;
};

/**
 * What one Claude session already carries: PDF pages, and base64 bytes of the
 * PDFs and images ADE inlined into it. Persisted per chat, and carried by a
 * fork, whose history carries the same documents.
 */
export type ClaudeRetainedMedia = {
  pages: number;
  bytes: number;
};

/** Provider-native session files shipped inside a fork-mode capsule. */
export type AgentChatCrossMachineForkTransport = {
  provider: AgentChatProvider;
  /** Source provider session/thread id the destination forks from. */
  nativeSessionId: string;
  kind: "claude-jsonl" | "codex-rollout" | "opencode-export" | "droid-jsonl";
  mainFile: {
    name: string;
    contentBase64Gzip: string;
    uncompressedBytes: number;
  };
  /** Claude subagent/tool-result sidecars, Droid settings sidecar, etc. */
  sideFiles?: Array<{
    relPath: string;
    contentBase64Gzip: string;
    uncompressedBytes: number;
  }>;
  /** Claude only: what the moved history already carries. Absent from older sources. */
  claudeRetainedMedia?: ClaudeRetainedMedia;
};

export type AgentChatPrepareCrossMachineHandoffArgs = AgentChatCrossMachineTargetConfig & {
  sourceSessionId: string;
  handoffId: string;
  /** Destination identity, used to detect a return to the original machine. */
  destinationMachineKey?: string;
  continuationPrompt?: string | null;
  /** Absent = brief. */
  mode?: "brief" | "fork";
  /**
   * Carry uncommitted and unpushed work as `capsule.gitBundle`. Relaxes the
   * clean/published source requirement; a diverged branch still blocks.
   */
  includeChanges?: boolean;
  /** A batch item's move: prepare writes the capsule's batch and lane fields from it. */
  batchMove?: AgentChatCrossMachineBatchMoveContext;
  /**
   * The origin machine already refused to continue the original chat: move
   * as a new chat there (no `returnTo`), with this chat as the return address.
   */
  omitReturnTo?: boolean;
};

export type AgentChatPrepareCrossMachineHandoffResult = {
  capsule: AgentChatCrossMachineHandoffCapsule;
  capsuleFingerprint: string;
  usedFallbackSummary: boolean;
  sanitizedSensitiveContext: boolean;
};

export type AgentChatValidateCrossMachineSourceArgs = {
  sourceSessionId: string;
  capsule: AgentChatCrossMachineHandoffCapsule;
  capsuleFingerprint: string;
  /**
   * The move's own choice, which may differ from `Boolean(capsule.gitBundle)`:
   * a move that asked for changes but had none to carry has no bundle, yet
   * its source was checked under the relaxed rules. Absent = has a bundle.
   */
  includeChanges?: boolean;
};

export type AgentChatCrossMachineDestinationPreflightArgs = {
  targetModelId: ModelId;
  sourceBranchRef: string;
  sourceHeadSha: string;
  /** Absent = brief (older sources). */
  mode?: "brief" | "fork";
  /** Source chat provider, required for fork-support evaluation. */
  sourceProvider?: AgentChatProvider;
  /**
   * The capsule carries `gitBundle`: the source commit need not be on origin,
   * and an existing lane/branch only has to be clean and at or behind it.
   */
  hasGitBundle?: boolean;
  requireBatchMoveSupport?: boolean;
  batchLaneImportId?: string;
  /** Original lane bound to a return; the accept action performs the final safety check. */
  returnToLaneId?: string;
  /**
   * The moved session is a tracked agent CLI of this tool type: the
   * destination checks it can start that CLI instead of a chat model, and
   * answers `cliMoveSupport`.
   */
  cliToolType?: string;
};

export type AgentChatCrossMachineDestinationPreflightResult = {
  providerAuthorized: boolean;
  modelAvailable: boolean;
  remoteBranchHeadSha: string | null;
  existingLaneId: string | null;
  blockingErrors: string[];
  warnings: string[];
  /**
   * Absent on older ADE destinations — the source must treat that as
   * fork-unsupported ("that machine needs an ADE update").
   */
  forkHandoffSupport?: {
    supported: boolean;
    reason?: string;
  };
  /**
   * Present when the destination's existing lane is clean and a strict ancestor of the
   * source commit, so ADE can safely fast-forward it instead of blocking. Absent on older
   * destinations and whenever a fast-forward would not be safe.
   */
  laneFastForward?: {
    laneId: string;
    laneName: string;
    behindBy: number;
  };
  /**
   * This destination can apply `capsule.gitBundle`. Absent on older
   * destinations, which would silently drop the changes, so the source must
   * refuse a bundle handoff unless this is true.
   */
  gitBundleSupport?: boolean;
  /** Explicit schema/action capability; absent on older ADE destinations. */
  batchMoveSupport?: 1;
  /**
   * This destination starts a moved agent CLI as a CLI (`capsule.cli`).
   * Absent on older destinations, which would open it as a chat, so the
   * source refuses a CLI move unless this is 1.
   */
  cliMoveSupport?: 1;
};

export type AgentChatAcceptCrossMachineHandoffArgs = {
  capsule: AgentChatCrossMachineHandoffCapsule;
  capsuleFingerprint: string;
};

export type AgentChatAcceptCrossMachineHandoffResult = {
  handoffId: string;
  laneId: string;
  session: AgentChatSession;
  reusedLane: boolean;
  reusedSession: boolean;
  warnings?: string[];
  /**
   * The source's scheduled-work ids this destination recreated on the chat.
   * The source cancels exactly these once the move continues; absent on older
   * destinations, which recreate none.
   */
  scheduledWorkIds?: string[];
  /** A moved agent CLI: how it started there. `session` then names the CLI row. */
  cli?: AgentChatCrossMachineCliArrival;
};

export type AgentChatMarkCrossMachineHandoffArgs = {
  sourceSessionId: string;
  handoffId: string;
  targetMachineName: string;
  targetLaneId: string;
  targetSessionId: string;
};

/**
 * A move of this chat to another machine, owned by the SOURCE brain
 * (`crossMachineHandoffOrchestrator`). Persisted with the chat and projected
 * onto its session summary, so every client (desktop banner, iOS, CLI) reads
 * the same state whoever started the move.
 *
 * - `awaiting_approval`: an agent asked to move a chat that is not full-auto;
 *   an Approve/Deny card is in the transcript.
 * - `pending`: waits for the current turn to end. Any newer USER message
 *   cancels it ("new instructions win").
 * - `sending`: in flight; `checkpoint` names the last durable step passed.
 * - `continued`: the destination chat started. The source brain locks turns
 *   and automatic work until the person picks "Work here instead"
 *   (`resumedHere`); the desktop routes new messages to the destination chat.
 *   iOS asks "Continue on <machine> / Work here instead" before a send.
 * - `unknown`: the destination may have accepted but confirmation was lost.
 *   Never auto-replayed; a retry reconciles through the destination record.
 */
export type AgentChatCrossMachineHandoffState =
  | "awaiting_approval"
  | "pending"
  | "sending"
  | "continued"
  | "returned"
  | "failed"
  | "cancelled"
  | "unknown";

export type AgentChatCrossMachineHandoffCheckpoint =
  | "prepared"
  | "destination_ready"
  | "accepted"
  | "marked";

export type AgentChatCrossMachineHandoffRecord = {
  handoffId: string;
  state: AgentChatCrossMachineHandoffState;
  checkpoint: AgentChatCrossMachineHandoffCheckpoint | null;
  targetMachineKey: string;
  targetMachineName: string;
  mode: "brief" | "fork";
  targetModelId: ModelId;
  /** Uncommitted and unpushed work travels as a git bundle. */
  includeChanges: boolean;
  requestedBy: "user" | "agent";
  /** How the requesting agent is related to the chat being moved. Stamped by the RPC host. */
  requestedFor?: AgentChatCrossMachineMoveRelation;
  /** Trusted requester identity for the person's approval card. */
  requestedBySessionId?: string | null;
  requestedByTitle?: string | null;
  /** Target chat title captured with the request, for approval cards. */
  sourceChatTitle?: string | null;
  /**
   * The permission level the destination chat would run with, in words
   * ("ask before changes"). An agent's move runs there at the source chat's
   * own level, mapped to the target model's provider (never broader), so the
   * approval card can say exactly what it grants.
   */
  targetPermissionLabel?: string | null;
  requestedAt: string;
  updatedAt: string;
  /** Plain-sentence reason for `failed`, `cancelled` and `unknown`. */
  reason: string | null;
  targetLaneId: string | null;
  targetSessionId: string | null;
  /** The destination's project id, so a client can open the chat on that machine and project. */
  targetProjectId?: string | null;
  /**
   * Where this chat last landed, kept across later move attempts: a second
   * move that is cancelled or fails must not erase that the work already
   * continues on another machine. Set when a move reaches `continued`.
   */
  continuedOn?: AgentChatCrossMachineContinuation | null;
  /**
   * The person chose to keep working here after the chat continued elsewhere.
   * Until then, the source composer sends to the destination chat.
   */
  resumedHere: boolean;
  /** A moved agent CLI: whether it resumed its conversation there or started fresh, and why. */
  cliArrival?: AgentChatCrossMachineCliArrival | null;
  /**
   * The origin machine definitively refused to continue the original chat
   * (nothing was committed there). Later moves to that machine go as a new
   * chat instead of a return.
   */
  returnRefused?: {
    handoffId: string;
    machineKey: string;
    reason: string;
    at: string;
  } | null;
};

export type AgentChatCrossMachineContinuation = {
  handoffId: string;
  targetMachineKey: string;
  targetMachineName: string;
  targetLaneId: string;
  targetSessionId: string;
  /** Absent on a move made before ADE recorded it. */
  targetProjectId?: string | null;
  continuedAt: string;
};

/** Where the chat may go, and why not when it can't. */
export type AgentChatCrossMachineHandoffMachineOption = {
  machineKey: string;
  name: string;
  online: boolean;
  /** Null when this machine can take the chat now. */
  unavailableReason: string | null;
  /** The repository is already registered there; false offers a clone. */
  hasRepository: boolean | null;
};

/** Something on the source that blocks the move, with how to clear it. */
export type AgentChatCrossMachineHandoffBlocker = {
  id:
    | "dirty"
    | "unpushed"
    | "no_upstream"
    | "diverged"
    | "behind"
    | "rebasing"
    | "merging"
    | "no_origin"
    | "awaiting_input"
    | "move_in_progress"
    /** The last move's answer was lost; retry it, check the other machine, or dismiss it. */
    | "move_unknown"
    | "not_work_chat";
  title: string;
  detail: string;
  /** Moving uncommitted/unpushed work along clears this blocker. */
  clearedByIncludeChanges: boolean;
  /** Text an agent can act on ("run `ade git push --lane …`"). */
  fixHint: string | null;
};

/** Every move action that needs only the source chat. */
export type AgentChatCrossMachineHandoffSessionArgs = {
  sourceSessionId: string;
};

export type AgentChatRetryCrossMachineHandoffArgs = AgentChatCrossMachineHandoffSessionArgs & {
  /**
   * Retry a fork that failed before it was packed as a brief: the same saved
   * choices (machine, model, permissions, prompt, clone), only the mode changes.
   */
  asBrief?: boolean;
};

export type AgentChatCrossMachineHandoffOptionsResult = {
  machines: AgentChatCrossMachineHandoffMachineOption[];
  blockers: AgentChatCrossMachineHandoffBlocker[];
  /** What `includeChanges` would carry, when the branch has any. */
  changes: { unpushedCommits: number; changedFiles: number } | null;
  current: AgentChatCrossMachineHandoffRecord | null;
};

export type AgentChatStartCrossMachineHandoffArgs = AgentChatCrossMachineTargetConfig & {
  sourceSessionId: string;
  /** Machine name or key, as listed by the options call. */
  machine: string;
  mode?: "brief" | "fork";
  continuationPrompt?: string | null;
  includeChanges?: boolean;
  /** Clone the repository there when it is missing (GitHub only). */
  clone?: boolean;
  /** Queue until the current turn ends instead of refusing a busy chat. */
  whenTurnEnds?: boolean;
};

/**
 * What the destination would say about a move, asked through the source
 * brain's own transport before anything is prepared or sent. The setup UI
 * shows this instead of reaching the destination itself, so the review step
 * describes the path the move actually takes.
 */
export type AgentChatPreviewCrossMachineHandoffArgs = {
  sourceSessionId: string;
  machine: string;
  targetModelId: ModelId;
  mode?: "brief" | "fork";
  includeChanges?: boolean;
  batchMove?: boolean;
};

export type AgentChatPreviewCrossMachineHandoffResult = {
  machineKey: string;
  machineName: string;
  /** False: the repository is not there yet; a move needs `clone`. */
  hasRepository: boolean;
  /** Null when the repository is missing (nothing to preflight yet). */
  preflight: AgentChatCrossMachineDestinationPreflightResult | null;
};

export type AgentChatResolveCrossMachineHandoffApprovalArgs = {
  sourceSessionId: string;
  handoffId: string;
  approve: boolean;
};

export type AgentChatAcknowledgeCrossMachineHandoffArgs = {
  sourceSessionId: string;
  handoffId: string;
};

/** Host-side emit of an `ade_card` transcript row. See `agentChatService.emitAdeCard`. */
export type AgentChatEmitAdeCardArgs = {
  sessionId: string;
  card: AdeCardPayload;
};

export type AgentChatListArgs = {
  laneId?: string;
  includeAutomation?: boolean;
  includeArchived?: boolean;
  /** Include identity-bound sessions for dedicated surfaces such as CTO. */
  includeIdentity?: boolean;
  /**
   * Summarize only these chats (of the same 500-row window). A brain that
   * predates this returns the whole list, so a caller must still pick the
   * named chats out of the reply.
   */
  sessionIds?: string[];
};

export type AgentChatSuggestLaneNameArgs = {
  /** Lane the user is launching from (worktree path for the naming model call). */
  laneId: string;
  /** User prompt for the chat launch (used to derive a short lane name prefix). */
  prompt: string;
  /** Optional ADE provider that owns the launching chat (`claude`/`codex`/`cursor`). */
  provider?: string;
  /** Registry model ID used as the session-model fallback after the cheap helper. */
  modelId: string;
  /**
   * Registry model ID the chat itself was launched with. Distinct from `modelId`
   * when the naming call and the chat model differ. The cheap helper runs first;
   * these are the fallbacks if that helper answers unusably.
   */
  chatModelId?: string;
  /** Optional fallback used when model-backed naming is disabled or unavailable. */
  fallbackName?: string;
  /** Exact temporary branch created for this automatic lane. */
  temporaryBranch?: string;
  /** Bounded first-message attachment metadata; image paths use existing chat materialization. */
  attachments?: AgentChatFileRef[];
  /** Values typed for the branch pattern's custom variables; the AI never overwrites them. */
  branchVars?: Record<string, string> | null;
};

export type AutoLaneIdentitySuggestion = {
  laneTitle: string;
  branchFragment: string;
  source: "ai" | "deterministic";
  laneRenameOutcome: "renamed" | "kept" | "skipped" | "failed";
  branchRenameOutcome: "renamed" | "kept" | "skipped" | "failed";
  branchRef: string;
  reason?: string;
};

export type AgentChatParallelLaunchStateStatus =
  | "creating_lanes"
  | "sending"
  | "completed"
  | "cleanup_pending";

export type AgentChatParallelLaunchState = {
  parentLaneId: string;
  createdLaneIds: string[];
  sentLaneIds: string[];
  status: AgentChatParallelLaunchStateStatus;
  updatedAt: string;
  lastError?: string | null;
};

export type AgentChatParallelLaunchStateArgs = {
  projectRoot: string;
  parentLaneId: string;
};

export type AgentChatSetParallelLaunchStateArgs = AgentChatParallelLaunchStateArgs & {
  state: AgentChatParallelLaunchState | null;
};

export type AgentChatGetSummaryArgs = {
  sessionId: string;
};

export type AgentChatCloudOverrides = {
  repoUrl?: string;
  startingRef?: string | null;
  autoCreatePR?: boolean;
  workOnCurrentBranch?: boolean;
  prUrl?: string | null;
  skipReviewerRequest?: boolean;
  /** Cursor Cloud service tier; absent/null leaves the service tier unset. */
  serviceTier?: CursorCloudServiceTier | null;
  /** Linear identifier kept on the ADE session; not sent as cloud.metadata. */
  linearIssueId?: string | null;
  /** Project secret names to inject as cloud.envVars. Values are resolved in main. */
  secretNames?: string[];
  /** Persist secretNames as the next preselection for this lane. */
  rememberSecretNames?: boolean;
};

export type AgentChatSendArgs = {
  /** Compact as a separate turn before this message; false overrides Always for this send. */
  compactFirst?: boolean;
  sessionId: string;
  /**
   * The turn this message may go into: a turn id (that turn must be the one
   * running), or null (no turn may be running; the message starts one). The
   * service checks it right before it routes the message, so a turn that
   * starts or ends after the caller looked cannot take the message. It only
   * refuses more. The lane-sharing host sets it for a guest.
   */
  expectedTurnId?: string | null;
  text: string;
  displayText?: string;
  attachments?: AgentChatFileRef[];
  contextAttachments?: AgentChatContextAttachment[];
  metadata?: AgentChatEventMetadata | null | undefined;
  reasoningEffort?: string | null;
  executionMode?: AgentChatExecutionMode | null;
  interactionMode?: AgentChatInteractionMode | null;
  /** Selected runtime for this send. Omit to use the session default (cloud once promoted). */
  runtime?: AgentChatRuntime;
  /** Cloud-only launch overrides; ignored when runtime !== "cloud". */
  cloudOverrides?: AgentChatCloudOverrides;
  /**
   * True only for a send the user made from a composer that shows pending
   * thread comments. The host then adds every comment marked for the next
   * send to the message, as one review block, and removes them. Automated
   * sends (agents, schedules, the CLI) leave it unset, so they never take a
   * review the user has not sent.
   */
  includeThreadComments?: boolean;
  /**
   * Comments a lane-sharing guest wrote that go with this send too. A guest's
   * comment never goes on its own: the owner names each one here, with the
   * body revision the owner saw, and the agent reads it as written by another
   * person. A comment whose body changed since then stays out.
   */
  includeGuestComments?: ChatThreadCommentSelection[];
  /**
   * Client ids (`ChatThreadComment.clientId`) of comments this send must leave
   * pending: the sender shows them as failed, still saving or being discarded,
   * so a copy whose save landed after all stays on the host (for a later Retry
   * or Discard) instead of riding a send the person did not see it in. Only
   * read with `includeThreadComments`. An older host ignores it.
   */
  excludeThreadCommentClientIds?: string[];
  /**
   * One id per user send, made by the client (desktop composer, phone, web,
   * CLI) or by the host for a launch's queued message. Every retry of that
   * send carries the same id. Once the first copy wrote the message into the
   * transcript, a retry is a no-op that answers with the first copy's result,
   * so a timeout after the provider took the message never sends it twice.
   * Absent (older clients): every call sends.
   */
  clientSendId?: string;
  /**
   * Wall-clock ms when the person pressed Enter in the desktop composer. The
   * host's per-turn timing log (`agent_chat.send_timing`) reads it, and a
   * send that reached the host well after it (held while the computer woke)
   * writes it on the message as `user_message.sentAt`. The host drops it
   * before the send goes anywhere else.
   */
  clientSubmittedAtMs?: number;
  /**
   * A person typed this in a composer (a paired phone or web client over
   * sync). Carried onto the steer when the send lands on a running turn; see
   * `AgentChatSteerArgs.sentByUser`. Agent and CLI senders leave it unset.
   */
  sentByUser?: boolean;
};

/**
 * A new chat and its first message in one call (`agentChat.createAndSend`;
 * the brain's `chat.createSessionAndSend`). `message` is the opening send
 * without the session id. The brain sets its provider-specific fields from the
 * created chat, as the create-then-send path does: `interactionMode` only for
 * a Claude chat (the chat's own mode first, then the message's), and
 * `runtime: "local"` for a Cursor chat. A failed send deletes the new chat.
 */
export type AgentChatCreateAndSendArgs = {
  create: AgentChatCreateArgs;
  message: Omit<AgentChatSendArgs, "sessionId">;
};

export type AgentChatDispatchSteerMode = "inline" | "interrupt";

/**
 * How a message typed during a live turn reaches the agent. "queue" stages it
 * for the next turn (every provider can do that); the other two are the atomic
 * active-turn dispatch modes and map 1:1 to `AgentChatDispatchSteerMode`.
 */
export type ActiveTurnSendMode = "queue" | AgentChatDispatchSteerMode;

/**
 * THE canonical per-provider active-turn delivery matrix, in menu order (the
 * first entry is the provider's default). Every surface reads this rather than
 * restating the rules: the composer's split send button, the chat pane's
 * dispatch wiring, the main service's steer/dispatch guards.
 * iOS mirrors it by hand (it cannot import TS) — keep the two in step.
 *
 * A view of the provider profiles' `steer.inline` / `steer.interrupt` rows
 * (`shared/providerCapabilities.ts`, where each provider's mechanism and each
 * "no" with its reason are written down): "inline" first when the provider
 * has it, then "queue" (every provider can stage the next turn), then
 * "interrupt". All 13 providers have a row, Droid and Devin included.
 *
 * Cursor's inline mode is effectively local-only. A cloud run implements
 * `Run.steer` but refuses every call, so a cloud turn degrades to a follow-up
 * message. This table stays per-provider; the renderer withholds the inline
 * handler for a cloud Cursor session so the default never lands on a mode that
 * always degrades.
 */
export const ACTIVE_TURN_DISPATCH_MODES: Readonly<Record<ProviderId, readonly ActiveTurnSendMode[]>> =
  mapProviderProfiles(({ chat: { steer } }): readonly ActiveTurnSendMode[] => [
    ...(isSupported(steer.inline) ? ["inline" as const] : []),
    "queue",
    ...(isSupported(steer.interrupt) ? ["interrupt" as const] : []),
  ]);

/**
 * True when a Cursor session's turns run in cloud rather than on the local agent.
 *
 * Lives beside the dispatch table because a cloud run differs from a local one:
 * it is steered through the cloud API (SDK 1.5.2 `steerRun`), which an account
 * without cloud steering refuses, so programmatic callers that need an atomic
 * redirect (the CTO, `messageSession`) still pick interrupt there. The table
 * stays per-provider — a session-shaped rule cannot live in a provider-keyed
 * record — so each surface that knows the session reads this.
 *
 * Both fields are checked because `cursorRuntime` is only ever written as
 * "cloud": a session promoted before that field existed carries only
 * `cursorCloudAgentId`, and reading the flag alone would call it local.
 */
export function cursorSessionRunsInCloud(session: {
  provider?: string | null;
  cursorRuntime?: string | null;
  cursorCloudAgentId?: string | null;
} | null | undefined): boolean {
  if (session?.provider !== "cursor") return false;
  return (session.cursorRuntime ?? (session.cursorCloudAgentId ? "cloud" : "local")) === "cloud";
}

/**
 * Whether a session in continuity recovery gets a fresh provider thread in
 * the same chat instead of a "(recovered)" copy: the CTO, which is one chat
 * per project. A CTO on Cursor Cloud keeps its cloud agent and gets no refresh.
 */
export function ctoRecoversContinuityInPlace(session: {
  identityKey?: string | null;
  provider?: string | null;
  cursorRuntime?: string | null;
  cursorCloudAgentId?: string | null;
} | null | undefined): boolean {
  return session?.identityKey === "cto" && !cursorSessionRunsInCloud(session);
}

const QUEUE_ONLY_ACTIVE_TURN_MODES: readonly ActiveTurnSendMode[] = ["queue"];

/** Modes `provider` can honor during a live turn, in menu order. */
export function activeTurnDispatchModes(
  provider: AgentChatProvider | null | undefined,
): readonly ActiveTurnSendMode[] {
  const key = String(provider ?? "").trim().toLowerCase();
  return isProfileProvider(key) ? ACTIVE_TURN_DISPATCH_MODES[key] : QUEUE_ONLY_ACTIVE_TURN_MODES;
}

/**
 * True when ADE itself holds `provider`'s staged queue and can change its
 * order (the profile's `steer.queueReorder`). Codex keeps follow-ups in its
 * app-server queue keyed by message id, OpenCode in its own inbox, and Muse in
 * its host queue (`turn/unqueue`); none has a move operation. iOS mirrors
 * this by hand beside `ACTIVE_TURN_DISPATCH_MODES`.
 */
export function queuedSteersCanReorder(provider: AgentChatProvider | null | undefined): boolean {
  return isSupported(chatProfileFor(provider).steer.queueReorder);
}

/** Pre-selected mode for a fresh session on `provider`. */
export function defaultActiveTurnDispatchMode(
  provider: AgentChatProvider | null | undefined,
): ActiveTurnSendMode {
  return activeTurnDispatchModes(provider)[0] ?? "queue";
}

/** True when `provider` accepts this atomic active-turn dispatch mode. */
export function supportsActiveTurnDispatchMode(
  provider: AgentChatProvider | null | undefined,
  mode: AgentChatDispatchSteerMode,
): boolean {
  return activeTurnDispatchModes(provider).includes(mode);
}

/**
 * True when `provider`'s "inline" channel can carry attachments (files, images,
 * and context items such as browser or simulator captures).
 *
 * Cursor's `Run.steer(text)` takes text only, so a Cursor message with any
 * attachment can never join the running turn: it is staged for after the turn,
 * or sent through interrupt-and-continue, which starts a real turn that carries
 * the attachments. Surfaces offering "inline" read this so they never offer a
 * steer that is certain to be refused. iOS mirrors it by hand beside the table.
 * A provider with no inline mode reads true: there is no inline to refuse.
 */
export function activeTurnInlineCarriesAttachments(provider: AgentChatProvider | null | undefined): boolean {
  const { inline } = chatProfileFor(provider).steer;
  return inline.level === "none" || inline.attachments;
}

/**
 * Why a message cannot be sent during the turn because of what it carries, or
 * null when it can. Cursor's live-run steer takes text only
 * (`activeTurnInlineCarriesAttachments`), so a message with images or other
 * attachments waits for the turn or interrupts it; offering "Send during turn"
 * would only queue it with a notice every time it was pressed.
 */
export function activeTurnInlineAttachmentBlock(
  provider: AgentChatProvider | null | undefined,
  message: { attachments: readonly AgentChatFileRef[]; contextAttachmentCount: number },
): string | null {
  if (activeTurnInlineCarriesAttachments(provider)) return null;
  if (!message.attachments.length && message.contextAttachmentCount === 0) return null;
  const imagesOnly = message.contextAttachmentCount === 0
    && message.attachments.every((attachment) => attachment.type !== "file");
  return `${imagesOnly ? "Images" : "Attachments"} can't join a running ${providerDisplayLabel(provider, "agent")} turn.`;
}

/**
 * True when the provider's "interrupt" cancels the live run and resends on the
 * same thread (so the turn continues from the new message) rather than folding
 * the message into the running query. Lives beside the table because it is the
 * same per-provider fact, and every surface that labels the interrupt affordance
 * needs it. iOS mirrors it by hand alongside the table.
 */
export function activeTurnInterruptContinues(provider: AgentChatProvider | null | undefined): boolean {
  const { interrupt } = chatProfileFor(provider).steer;
  return interrupt.level !== "none" && interrupt.continuesTurn;
}

/**
 * The one rejection message for a mode the provider cannot honor, templated off
 * the table so adding a provider never leaves prose behind that contradicts it.
 */
export function unsupportedActiveTurnDispatchModeMessage(
  provider: AgentChatProvider | null | undefined,
  mode: string,
): string {
  const accepted = activeTurnDispatchModes(provider).filter((entry) => entry !== "queue");
  const name = providerDisplayLabel(provider, "These");
  if (!accepted.length) {
    return `${name} sessions don't support the "${mode}" active-turn dispatch mode; it can only be staged for the next turn.`;
  }
  return `${name} sessions support only the ${
    accepted.map((entry) => `"${entry}"`).join(" and ")
  } active-turn dispatch mode${accepted.length > 1 ? "s" : ""}.`;
}

/**
 * Whether an error message is `unsupportedActiveTurnDispatchModeMessage`'s
 * refusal, which is thrown before anything is delivered. Read from text, since
 * a refusal from another machine arrives as a message string.
 */
export function isUnsupportedActiveTurnDispatchModeError(message: string): boolean {
  return message.includes("active-turn dispatch mode");
}

/**
 * Providers a CTO thread may run on: the ones that can redirect a turn that is
 * already running. The CTO is interrupted constantly — by child reports,
 * scheduled wakes and peer notes — and a provider that can only stage the next
 * turn would hold every one of them until the current turn ends.
 *
 * A view of the provider profiles: the CTO's own eligibility contract is the
 * profile's `steer.liveRedirect` row, which says per provider why it is in or
 * out (Pi, Muse and Kimi redirect in a plain chat but have not passed the live
 * check below). A provider is listed only when that row is supported AND it
 * has a non-queue mode in `ACTIVE_TURN_DISPATCH_MODES`, because the CTO's send
 * falls back to the first non-queue mode. So the composer menu can only take a
 * provider off this list, never put one on it.
 *
 * Cursor qualifies through interrupt-and-resend: the live run is cancelled and
 * the message continues on the same agent thread, which is still a redirect of
 * work in flight rather than a wait for the turn boundary.
 *
 * OpenCode qualifies through its own inbox: an inline message is delivered at
 * the running turn's next step boundary, inside the same execution. It is also
 * what puts every model OpenCode reaches (Zen, OpenRouter, local models) in
 * reach of the CTO.
 *
 * Muse joins the live turn with `turn/steer`, Copilot with `session.send`
 * `mode: "immediate"` (it interjects during an in-progress turn), and Pi
 * through its SDK's `steer`.
 *
 * This is the gate for every CTO and scout, wherever it runs (its project
 * runtime or its home's bots scope). In user copy the list reads "Claude,
 * Codex, Cursor, OpenCode or Copilot" (`CTO_ELIGIBLE_PROVIDERS_COPY`).
 *
 * OpenCode in the bots scope: verified live on 2026-12-03. A scout's own
 * `daex` commands get in by the chat they name, and an OpenCode scout's shell
 * carried `ADE_CHAT_SESSION_ID` and `DAEX_CHAT_SESSION_ID` equal to its own
 * chat id (set per session, `openCodeSession.ts`), so the earlier bots-scope
 * exclusion of OpenCode was lifted.
 */
// Verified live as the CTO on 2026-11-14: a message sent mid-turn joins the
// same turn, the CTO's tools load, its notes reach the model, and `replyNow`
// answers within seconds. Pi and Muse steer in a plain chat but are left out
// until they pass the same check; neither could be signed in to test.
export const CTO_LIVE_REDIRECT_PROVIDERS: readonly ProviderId[] = PROFILE_PROVIDER_IDS.filter((provider) => (
  isSupported(PROVIDER_PROFILES[provider].chat.steer.liveRedirect)
  && ACTIVE_TURN_DISPATCH_MODES[provider].some((mode) => mode !== "queue")
));


/**
 * `system_notice.status` of the quiet row ADE writes when it gives the CTO a
 * fresh provider thread (context nearly full, a compaction, an overflow, or
 * the person's "Refresh context"). The ADE session and its
 * transcript stay the same; only the provider-side thread is new. The CTO page
 * draws it as a hairline divider.
 */
export const CTO_CONTEXT_REFRESHED_STATUS = "cto_context_refreshed";

/**
 * `system_notice.status` of the row ADE writes when a Claude chat asked for
 * Full access on a machine where ADE runs as root and Claude refused it. The
 * row offers "Allow on this machine" (`chat.setRootFullAccess`, sent to the
 * chat's machine).
 */
export const CLAUDE_ROOT_FULL_ACCESS_NOTICE_STATUS = "claude_root_full_access";

/** Whether Claude can run with Full access as root on a machine (`chat.getRootFullAccess`). */
export type AgentChatRootFullAccessState = {
  /** ADE runs as root there, outside a sandbox, so Claude needs the opt-in. */
  applies: boolean;
  /** The person allowed Full access for agents on that machine. */
  allowed: boolean;
};

export type AgentChatSetRootFullAccessArgs = { allowed: boolean };

/**
 * `messageId` prefix of a quick reply the CTO posted with `replyNow` while it
 * kept working: a `text` event with phase `partial_answer` of its own, never
 * merged into the provider's streaming text.
 */
export const CTO_INTERIM_REPLY_ID_PREFIX = "cto-reply:";

/** Reference to an earlier person message that a scout reply is answering. */
export type AgentChatReplyTo = {
  /** Key of the target `user_message` (`userMessageReactionKey`). */
  targetKey: string;
  /** Cleaned single-line preview of what the person typed (never raw quote/review tags or mid-task wrapper). */
  preview: string;
};

/** One specific part (selected span or iOS block) of a scout reply that the person reacted to. */
export type ChatReactionPart = {
  /** Deterministic id for this part within the message (`assistantReactionPartId`). */
  id: string;
  /** The exact snippet the person reacted to (whitespace-collapsed, capped). */
  quote: string;
};

/** Renderer-folded active reaction on one part of a scout reply. */
export type ChatAssistantPartReaction = {
  id: string;
  quote: string;
  emoji: ChatReactionEmoji;
};

export const MAX_CHAT_REACTION_PART_QUOTE_CHARS = 280;

/**
 * The reactions there are, each with what it means: the CTO's on the person's
 * message (`react`) and the person's on the CTO's. Keep in sync with iOS
 * `chatReactionMeanings` / `chatReactionEmojis` in `RemoteModels.swift`.
 */
export const CHAT_REACTION_MEANINGS = {
  "👍": "got it",
  "👀": "looking into it",
  "✅": "done",
  "🎉": "celebrate",
  "❤️": "thanks",
  "😂": "funny",
  "😢": "sorry",
  "👎": "not this",
  "🔥": "fire",
  "🚀": "ship it",
  "💯": "100% agree",
  "🙌": "nice work",
  "👏": "well done",
  "🤔": "thinking",
  "😮": "surprised",
  "🙏": "please",
  "💡": "good idea",
  "⚡": "urgent",
  "🎯": "spot on",
  "🛠️": "needs work",
  "🐛": "bug",
  "⚠️": "careful",
  "❓": "question",
  "🫶": "appreciate it",
} as const;

export type ChatReactionEmoji = keyof typeof CHAT_REACTION_MEANINGS;

/** Primary quick-row emojis, in picker order (kept compact for hover/context/palette bars). */
export const CHAT_REACTION_QUICK_EMOJIS: readonly ChatReactionEmoji[] = [
  "👍", "👎", "❤️", "😂", "🎉", "✅", "👀", "😢",
];

/** Extra emojis offered behind the "+" / "More" control. */
export const CHAT_REACTION_MORE_EMOJIS: readonly ChatReactionEmoji[] = [
  "🔥", "🚀", "💯", "🙌", "👏", "🤔", "😮", "🙏",
  "💡", "⚡", "🎯", "🛠️", "🐛", "⚠️", "❓", "🫶",
];

/** The person's full reaction set, in picker order (quick row first, then more). */
export const CHAT_REACTION_EMOJIS: readonly ChatReactionEmoji[] = [
  ...CHAT_REACTION_QUICK_EMOJIS,
  ...CHAT_REACTION_MORE_EMOJIS,
];

/** The CTO's set: the 7 original tapbacks (excluding 👎 and extra user-only emojis). */
export const CTO_REACTION_EMOJIS = ["👍", "👀", "✅", "🎉", "❤️", "😂", "😢"] as const;
export type CtoReactionEmoji = (typeof CTO_REACTION_EMOJIS)[number];

export const CTO_REACTION_MEANINGS = Object.fromEntries(
  CTO_REACTION_EMOJIS.map((emoji) => [emoji, CHAT_REACTION_MEANINGS[emoji]]),
) as Readonly<Record<CtoReactionEmoji, string>>;

/** Deterministic short id for a reacted part quote (FNV-1a 32-bit over normalized lowercase quote; mirrored in Swift). */
export function assistantReactionPartId(quote: string): string {
  const normalized = quote.trim().replace(/\s+/g, " ").toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    hash ^= code & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    if (code > 0xff) {
      hash ^= (code >>> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `p:${hash.toString(16).padStart(8, "0")}`;
}

/** Normalizes a reaction part payload from IPC/sync/wire; returns null when empty/invalid. */
export function normalizeChatReactionPart(value: unknown): ChatReactionPart | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const rawQuote = typeof raw.quote === "string" ? raw.quote.replace(/\s+/g, " ").trim() : "";
  if (!rawQuote) return null;
  const chars = Array.from(rawQuote);
  const quote = chars.length > MAX_CHAT_REACTION_PART_QUOTE_CHARS
    ? `${chars.slice(0, MAX_CHAT_REACTION_PART_QUOTE_CHARS).join("")}…`
    : rawQuote;
  const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
  const id = rawId && rawId.length <= 128 ? rawId : assistantReactionPartId(quote);
  return { id, quote };
}

/** "👍 got it, 👀 looking into it, …" for the CTO's prompt and tool descriptions. */
export const CTO_REACTION_LEGEND = CTO_REACTION_EMOJIS.map((emoji) => `${emoji} ${CTO_REACTION_MEANINGS[emoji]}`).join(", ");

/** The CTO's `react` tool description, for the in-process tool and the ADE MCP bridge alike. */
export const CTO_REACT_TOOL_DESCRIPTION =
  "Put an emoji on the person's newest message instead of replying, when they wrote and need no words back "
  + `(an "ok", a thanks, a go-ahead, or an instruction/preference that needs only confirmation — react 👍 instead of writing "Got it." or "Noted."). ${CTO_REACTION_LEGEND}. `
  + "A newer reaction replaces the old one. In a turn the person did not start (a helper's report, a wake), "
  + "it swaps the newest 👀 you left on one of their messages, so 👀 can become ✅ once the look is done. "
  + "Any reaction but 👀 ends the turn with no reply: write nothing after it. "
  + "After 👀, end with noReply while a helper looks, or finish the look: react ✅ if all is clear, else reply with what you found.";

export function isCtoReactionEmoji(value: unknown): value is CtoReactionEmoji {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CTO_REACTION_MEANINGS, value);
}

export function isChatReactionEmoji(value: unknown): value is ChatReactionEmoji {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CHAT_REACTION_MEANINGS, value);
}

/**
 * The emoji a model or a keyboard wrote, as the set stores it. A variation
 * selector is ignored on both sides: some keyboards add one to ✅, and ❤
 * without it draws as a text glyph, so the stored ❤️ keeps it. Null for
 * anything outside the set.
 */
export function normalizeChatReactionEmoji(value: unknown): ChatReactionEmoji | null {
  if (typeof value !== "string") return null;
  const bare = value.trim().replace(/\uFE0F/g, "");
  if (!bare) return null;
  return (Object.keys(CHAT_REACTION_MEANINGS) as ChatReactionEmoji[])
    .find((emoji) => emoji.replace(/\uFE0F/g, "") === bare) ?? null;
}

/**
 * The key an `assistant_message_reaction` names the CTO's message by: its
 * message id, else its item id, else its turn, then `#` and the text phase
 * when it has one. Codex can give a commentary and its answer one message id,
 * and every client draws them as two replies, so each takes its own reaction.
 * Null for one with no id. Clients compute the same key for each reply (iOS
 * mirrors this).
 */
export function assistantMessageReactionKey(event: {
  messageId?: string;
  itemId?: string;
  turnId?: string;
  phase?: string;
}): string | null {
  const messageId = event.messageId?.trim();
  const itemId = event.itemId?.trim();
  const turnId = event.turnId?.trim();
  const base = messageId ? `message:${messageId}` : itemId ? `item:${itemId}` : turnId ? `turn:${turnId}` : null;
  const phase = event.phase?.trim();
  return base && phase ? `${base}#${phase}` : base;
}

/**
 * The key a `user_message_reaction` names its message by: its steer id, else
 * its message id, else its turn. Null for a message with none of them.
 * Clients compute the same key for each bubble (iOS mirrors this).
 */
export function userMessageReactionKey(event: {
  messageId?: string;
  steerId?: string;
  turnId?: string;
}): string | null {
  // A steer writes one row per delivery state; its steer id is the one id
  // every row shares.
  const steerId = event.steerId?.trim();
  if (steerId) return `steer:${steerId}`;
  const messageId = event.messageId?.trim();
  if (messageId) return `message:${messageId}`;
  const turnId = event.turnId?.trim();
  return turnId ? `turn:${turnId}` : null;
}

/** Where a lesson went: the rules, a skill, or one of the two notes files. */
export type CtoLearnedArea = "rules" | "skill" | "project_notes" | "user_notes";

export const CTO_LEARNED_AREAS: readonly CtoLearnedArea[] = ["rules", "skill", "project_notes", "user_notes"];

/** One change a CTO turn made to what it keeps (`cto_learned`). */
export type CtoLearnedChange = {
  /** Unique within its `learnId`. */
  id: string;
  area: CtoLearnedArea;
  op: "added" | "changed" | "removed";
  /** The rule or note line as it is now (removed: as it was); a skill's name. */
  text: string;
  /** `changed` rule or note: the line it replaced. */
  previous?: string;
  /** A skill: its one-line description. */
  detail?: string;
  /** The person undid it; ADE refuses the CTO the same change again. */
  undone?: boolean;
};

/** The row's word for an area: "Rule", "Skill", "Note", "About you". */
export const CTO_LEARNED_AREA_LABEL: Readonly<Record<CtoLearnedArea, string>> = {
  rules: "Rule",
  skill: "Skill",
  project_notes: "Note",
  user_notes: "About you",
};

export function isCtoLearnedChange(value: unknown): value is CtoLearnedChange {
  if (!value || typeof value !== "object") return false;
  const change = value as Record<string, unknown>;
  return typeof change.id === "string"
    && typeof change.text === "string"
    && (CTO_LEARNED_AREAS as readonly unknown[]).includes(change.area)
    && (change.op === "added" || change.op === "changed" || change.op === "removed");
}

/** True when `provider` can redirect a turn that is already running. */
export function providerSupportsLiveRedirect(provider: string): boolean {
  return (CTO_LIVE_REDIRECT_PROVIDERS as readonly string[]).includes(
    provider.trim().toLowerCase(),
  );
}

/** True when an identity chat (`identityKey: "cto"`: a project's CTO or any scout) may run on `provider`. */
export function ctoMayRunOn(provider: string): boolean {
  return providerSupportsLiveRedirect(provider);
}

export type AgentChatSteerArgs = {
  sessionId: string;
  /**
   * The turn this message may go into: a turn id (that turn must be the one
   * running), or null (no turn may be running; the message starts one). The
   * service checks it right before it routes the message, so a turn that
   * starts or ends after the caller looked cannot take the message. It only
   * refuses more. The lane-sharing host sets it for a guest.
   */
  expectedTurnId?: string | null;
  text: string;
  displayText?: string;
  attachments?: AgentChatFileRef[];
  contextAttachments?: AgentChatContextAttachment[];
  metadata?: AgentChatEventMetadata | null | undefined;
  reasoningEffort?: string | null;
  executionMode?: AgentChatExecutionMode | null;
  interactionMode?: AgentChatInteractionMode | null;
  /**
   * Atomic active-turn delivery. Omit to stage the message for the next turn.
   * Which providers accept which mode is `ACTIVE_TURN_DISPATCH_MODES` above —
   * never restated here, because a second copy is how the two drift apart.
   * Each provider implements the modes differently (Claude maps "inline" to SDK
   * priority "next" and "interrupt" to "now"; Cursor's "inline" is
   * `Run.steer()` and its "interrupt" is cancel + resend on the same agent
   * thread), so read `activeTurnInterruptContinues` for the labelling fact.
   */
  dispatchMode?: AgentChatDispatchSteerMode;
  /**
   * A person typed this message in a composer (desktop, or a paired phone over
   * sync). Claude only: a person's interrupt keeps a slow WebFetch or
   * WebSearch running and moves a running Bash command to the background,
   * instead of cancelling the fetch or waiting for the command, and a person's
   * inline steer moves a running Bash command to the background too. Agent and
   * CLI senders leave it unset.
   */
  sentByUser?: boolean;
  /** See `AgentChatSendArgs.includeThreadComments`. */
  includeThreadComments?: boolean;
  /** See `AgentChatSendArgs.includeGuestComments`. */
  includeGuestComments?: ChatThreadCommentSelection[];
  /** See `AgentChatSendArgs.excludeThreadCommentClientIds`. */
  excludeThreadCommentClientIds?: string[];
};

export type AgentChatSteerResult = {
  steerId: string;
  queued: boolean;
  reason?: "queue_full";
};

/** A chat setting whose change is held while background work runs. */
export type AgentChatPendingSettingAfterBackground = "reasoningEffort" | "fastMode";

/** An effort change the running work has not picked up yet (`reasoningEffortChange`). */
export type AgentChatReasoningEffortChange = {
  /** The effort the running work uses; null is the model's default. */
  current: string | null;
  /** The effort the user picked; null is the model's default. */
  next: string | null;
  /** When `next` starts: with the next turn, or once background work ends. */
  appliesAfter: "turn" | "background";
};

export type AgentChatMessageSessionKind =
  | "auto"
  | "queue"
  | "wake"
  | "interrupt-replace";

export type AgentChatMessageSessionArgs = {
  sessionId: string;
  text: string;
  kind?: AgentChatMessageSessionKind;
  attachments?: AgentChatFileRef[];
  contextAttachments?: AgentChatContextAttachment[];
  metadata?: AgentChatEventMetadata | null | undefined;
  /** Same contract as `AgentChatSendArgs.clientSendId`: a retry of a message already written is a no-op. */
  clientSendId?: string;
};

export type AgentChatMessageSessionResult = {
  sessionId: string;
  kind: AgentChatMessageSessionKind;
  routedAction: "sendMessage" | "steer" | "interrupt-replace";
  statusBefore: AgentChatSessionStatus;
  awaitingInputBefore: boolean;
  delivery: "sent" | "delivered" | "queued";
  steerId?: string;
  queued?: boolean;
};

export type AgentChatSetScheduledWorkPausedArgs = {
  sessionId: string;
  paused: boolean;
};

export type AgentChatSetScheduledWorkPausedResult = {
  sessionId: string;
  paused: boolean;
  nextWakeAt: string | null;
};

/** Pause or resume one scheduled row, leaving the chat's other rows alone. */
export type AgentChatSetScheduledWorkItemPausedArgs = {
  sessionId: string;
  scheduleId: string;
  paused: boolean;
};

export type AgentChatSetScheduledWorkItemPausedResult = {
  schedule: AgentChatScheduledWorkItem;
};

/**
 * Run one scheduled row now. A recurring row keeps its next occurrence; a
 * one-shot is spent by the run.
 */
export type AgentChatRunScheduledWorkNowArgs = {
  sessionId: string;
  scheduleId: string;
};

export type AgentChatRunScheduledWorkNowResult = {
  fired: boolean;
  /** Why nothing ran (the chat is busy, the row finished), when `fired` is false. */
  reason?: string;
};

export type AgentChatGetScheduledWorkStateArgs = {
  sessionId: string;
};

export type AgentChatScheduledWorkState = {
  sessionId: string;
  paused: boolean;
  nextWakeAt: string | null;
  items: AgentChatScheduledWorkItem[];
};

export type AgentChatScheduledWorkItem = {
  id: string;
  sessionId: string;
  kind: "wakeup" | "cron" | "loop";
  status: "scheduled" | "paused" | "fired" | "completed" | "cancelled";
  title: string;
  prompt: string;
  reason?: string;
  cron?: string;
  /** IANA zone the cron is read in, when it is not the brain machine's local time. */
  timeZone?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  expiresAt?: string;
  createdAt: string;
  durable: boolean;
  /** True when ADE has a durable record that its management API can cancel. */
  cancellable: boolean;
  late?: boolean;
  outcomeSummary?: string;
  /**
   * This row's own pause switch. The row's `status` reads "paused" when this
   * or the chat-wide pause holds it; this field says only the row's switch.
   */
  paused?: boolean;
  /**
   * Provenance for rows ADE armed itself rather than the user or the agent.
   * Additive and optional: older clients simply ignore it.
   *
   * `auto_resume_limit` — armed when a turn died at a provider usage limit.
   * `update_restart` — armed when the user accepted an ADE update while the
   * chat had a live turn. See `shared/chatAutoResume.ts`.
   */
  source?: "auto_resume_limit" | "update_restart";
  /**
   * A shell command run in the project folder before each fire of a cron. The
   * chat wakes only when its output changed since the last run, or the first
   * time it fails. Older hosts omit it.
   */
  check?: string;
  /** When the check last ran (a quiet run included). */
  lastCheckedAt?: string;
  /** The check's last run failed; it wakes the chat again once it passes with new output. */
  checkFailing?: boolean;
};

export type AgentChatListScheduledWorkArgs = {
  sessionId?: string;
  includeTerminal?: boolean;
};

type AgentChatCreateScheduledWorkBaseArgs = {
  sessionId: string;
  prompt: string;
  reason?: string;
  /**
   * IANA zone a cron is read in. Absent: the person's zone for the CTO (its
   * identity's `timeZone`), else the brain machine's local time.
   */
  timeZone?: string;
};

export type AgentChatCreateScheduledWorkArgs = AgentChatCreateScheduledWorkBaseArgs & (
  | {
      /** Five-field cron, read in `timeZone` (see the base args). */
      cron: string;
      runAt?: never;
      delaySeconds?: never;
      recurring?: boolean;
    }
  | {
      /** Absolute one-shot time. Must be ISO 8601 with an explicit offset or Z. */
      runAt: string;
      cron?: never;
      delaySeconds?: never;
      recurring?: false;
    }
  | {
      /** Relative one-shot delay from creation time. */
      delaySeconds: number;
      cron?: never;
      runAt?: never;
      recurring?: false;
    }
);

export type AgentChatCreateScheduledWorkResult = {
  item: AgentChatScheduledWorkItem;
  /** IANA timezone the schedule was resolved in. */
  timeZone: string;
  /** The check's first run, the baseline the next fires compare against. */
  check?: { ok: boolean; exitCode: number | null; output: string };
};

/** One chat whose live turn an ADE restart would stop mid-flight. */
export type AgentChatInterruptedChatRef = {
  sessionId: string;
  title: string;
  /** See `UpdateInterruptedChat.continueHold`; set by `listInterruptedChats`. */
  continueHold?: UpdateChatContinueHold | null;
};

export type AgentChatListInterruptedChatsResult = {
  chats: AgentChatInterruptedChatRef[];
  /** This machine's "Continue chats after restarts". */
  continueAfterRestart?: boolean;
};

/**
 * Why a chat the update asked to resume will not get a continue row, decided
 * for good: the continue rule holds it (`held`), the row exists but scheduled
 * work is paused and fires on resume (`paused`), this brain's own recovery
 * already continued it (`already_continued`), or the session cannot take
 * scheduled work at all (`not_schedulable`). The desktop drops these from the
 * owed list. Anything not armed and not listed is retried.
 */
export type AgentChatUpdateResumeSettledReason = "held" | "paused" | "already_continued" | "not_schedulable";

export type AgentChatArmUpdateResumeResult = {
  /**
   * The chats actually armed, re-read at arm time. A chat that finished its
   * turn while the confirmation dialog was open is absent here.
   */
  chats: AgentChatInterruptedChatRef[];
  /** Requested chats that will not be armed, and why. Absent from older brains. */
  settled?: Array<{ sessionId: string; reason: AgentChatUpdateResumeSettledReason }>;
};

export type AgentChatCancelScheduledWorkArgs = {
  sessionId: string;
  scheduleId: string;
};

export type AgentChatResumeUsageLimitNowArgs = {
  sessionId: string;
};

/**
 * Why a manual Resume now was refused. Both refusals mean "the prompt was NOT
 * sent" — Resume now spends a real turn, so it must never fire on a chat that
 * has nothing to resume or that is already resuming.
 */
export type AgentChatResumeUsageLimitNowRefusal =
  /** No usage limit is live for this chat, so there is nothing to resume. */
  | "no_live_usage_limit"
  /** The durable row is already due and delivering; a manual send would race it. */
  | "resume_in_flight";

export type AgentChatResumeUsageLimitNowResult =
  | {
      ok: true;
      /**
       * The turn the continue prompt started, once the provider has minted one.
       * Null when it has not yet: every provider assigns the turn id itself,
       * some only after the backend answers, so the host has none to report at
       * the moment the send is acknowledged.
       */
      turnId: string | null;
    }
  | {
      ok: false;
      reason: AgentChatResumeUsageLimitNowRefusal;
      /** Ready-to-render sentence; clients show it as-is. */
      message: string;
    };

export type AgentChatContinueUsageLimitOnAlternateArgs = {
  sessionId: string;
};

export type AgentChatContinueUsageLimitOnAlternateRefusal =
  | "no_live_usage_limit"
  | "no_alternate_account"
  | "handoff_in_flight"
  | "handoff_failed";

export type AgentChatContinueUsageLimitOnAlternateResult =
  | { ok: true; sessionId: string }
  | {
      ok: false;
      reason: AgentChatContinueUsageLimitOnAlternateRefusal;
      /** Ready-to-render sentence; clients show it as-is. */
      message: string;
    };

/**
 * What `chat.updateSession` answers: the updated chat, plus
 * `fallbackChainRemoved` when the update changed the chat's model and so
 * removed its fallback chain (the chain as it was). Absent otherwise.
 */
export type AgentChatUpdateSessionResult = AgentChatSession & {
  fallbackChainRemoved?: AgentChatFallbackChain;
};

/** Move a chat to another account of its provider, keeping its thread. */
export type AgentChatSwitchAccountArgs = {
  sessionId: string;
  instanceId: string;
};

export type AgentChatSwitchAccountResult =
  | { ok: true; instanceId: string }
  | {
      ok: false;
      reason: "busy" | "signed_out" | "failed";
      /** Ready-to-render sentence; clients show it as-is. */
      message: string;
    };

export type AgentChatCancelScheduledWorkResult = {
  schedule: AgentChatScheduledWorkItem;
  providerCancellationRequested: boolean;
  providerCancellationConfirmed: boolean;
};

export type AgentChatRecoverContinuityArgs = {
  sessionId: string;
  mode: "retry_original" | "recover_from_history" | "start_new_chat";
};

export type AgentChatContinuityRecoveryResult = {
  ok: boolean;
  mode: AgentChatRecoverContinuityArgs["mode"];
  threadId?: string;
  newSessionId?: string;
  capsulePreview?: string;
  reason?: AgentChatResumeFailureKind | "not_required" | "unsupported_provider" | "missing_original_thread" | "recovery_failed";
};

export type AgentChatCancelSteerArgs = {
  sessionId: string;
  steerId: string;
  /** Reject when the steer already left the queue instead of only clearing stale UI. */
  requireQueued?: boolean;
};

export type AgentChatEditSteerArgs = {
  sessionId: string;
  steerId: string;
  text: string;
};

/**
 * The model and settings this machine last launched or switched a chat to.
 * Kept by the brain, one per machine, so every client (desktop, web, phone)
 * opens a new chat on the same defaults instead of its own local memory.
 */
export type AgentChatLaunchDefaults = {
  version: 1;
  provider: AgentChatProvider;
  modelId: string;
  reasoningEffort: string | null;
  fastMode: boolean;
  /**
   * Whether this ADE account allows Fast mode at all. Not persisted with the
   * defaults; the brain fills it on every read so a phone opening a new chat
   * knows the permission without a settings screen of its own. Absent on an
   * older host, which cannot enforce it — clients treat that as allowed.
   */
  fastModeAllowed?: boolean;
  executionMode?: AgentChatExecutionMode | null;
  interactionMode?: AgentChatInteractionMode | null;
  permissionMode?: AgentChatPermissionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
  codexSandbox?: AgentChatCodexSandbox | null;
  codexConfigSource?: AgentChatCodexConfigSource | null;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode | null;
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  copilotPermissionMode?: AgentChatCopilotPermissionMode | null;
  copilotContextTier?: AgentChatCopilotContextTier | null;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  musePermissionMode?: AgentChatMusePermissionMode | null;
  devinPermissionMode?: AgentChatDevinPermissionMode | null;
  acpPermissionMode?: AgentChatAcpPermissionMode | null;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  updatedAt: string;
};

export type AgentChatMoveSteerArgs = {
  sessionId: string;
  steerId: string;
  /** Destination position in the queue, 0 = delivered next. Clamped to the queue. */
  toIndex: number;
};

export type AgentChatDispatchSteerArgs = {
  sessionId: string;
  steerId: string;
  mode: AgentChatDispatchSteerMode;
};

export type AgentChatDispatchSteerResult = {
  dispatchedAt: number | null;
  /**
   * Set with `dispatchedAt: null` when the message is gone rather than still
   * queued: the live turn refused it and nothing is left to send it.
   */
  reason?: "dropped";
};

export type AgentChatCancelDispatchedSteerArgs = {
  sessionId: string;
  steerId: string;
};

export type AgentChatCancelDispatchedSteerResult = {
  cancelled: boolean;
};

export type AgentChatStopMode = CanonicalAgentChatStopMode;

export type AgentChatInterruptArgs = {
  sessionId: string;
  /**
   * The turn this message may go into: a turn id (that turn must be the one
   * running), or null (no turn may be running; the message starts one). The
   * service checks it right before it routes the message, so a turn that
   * starts or ends after the caller looked cannot take the message. It only
   * refuses more. The lane-sharing host sets it for a guest.
   */
  expectedTurnId?: string | null;
  /** Defaults to stop_and_clear for backward-compatible Stop-means-stop behavior. */
  mode?: AgentChatStopMode;
};

export type AgentChatInterruptResult = {
  mode: AgentChatStopMode;
  cancelledQueuedCount: number;
  /** Spawned chats (and their own children) a "+ child chats" stop interrupted mid-work. */
  stoppedChildChatCount?: number;
  recoveryId?: string;
  recoveryExpiresAt?: string;
};

export type AgentChatRestartSessionArgs = {
  sessionId: string;
  /** Stop a running turn first instead of refusing. */
  stopFirst?: boolean;
  /**
   * Restart once the running turn ends instead of refusing (or stopping it).
   * How an agent restarts its own chat: the turn that asked finishes first.
   * Restarts at once when no turn is running. Ignored with `stopFirst`.
   */
  afterTurn?: boolean;
};

export type AgentChatRestartSessionResult = {
  sessionId: string;
  /** False when no provider process was running; the next message starts one either way. */
  restarted: boolean;
  stoppedTurn: boolean;
  backgroundJobsStopped: number;
  /** True when `afterTurn` deferred the restart to the end of the running turn. */
  scheduled?: boolean;
};

export type AgentChatStopTaskArgs = {
  sessionId: string;
  taskId: string;
};

export type AgentChatStopTaskResult = {
  sessionId: string;
  taskId: string;
  stopped: boolean;
  reason?: string;
};

/**
 * Send a note to one subagent (`taskId` as the subagent row names it). A
 * running subagent folds it in; one that already finished takes it as a
 * follow-up task. Runtimes without per-subagent messaging refuse it.
 */
export type AgentChatMessageSubagentArgs = {
  sessionId: string;
  taskId: string;
  text: string;
};

export type AgentChatMessageSubagentResult = {
  sessionId: string;
  taskId: string;
  delivered: boolean;
  /** `message` for a running subagent, `followup` for one that had finished. */
  mode?: "message" | "followup";
  reason?: string;
};

/**
 * Per-subagent and per-workflow controls beyond Stop (`chat.stopTask`):
 * interrupt the current step, resume, reopen or close a subagent; pause or
 * resume a workflow run; skip or retry one workflow child (`childId` +
 * `attempt`, as the workflow item reports them).
 */
export type AgentChatSubagentControlAction =
  | "interrupt"
  | "resume"
  | "reopen"
  | "close"
  | "pause"
  | "skip_child"
  | "retry_child";

export type AgentChatControlSubagentArgs = {
  sessionId: string;
  taskId: string;
  action: AgentChatSubagentControlAction;
  childId?: string;
  attempt?: number;
  reason?: string;
};

export type AgentChatControlSubagentResult = {
  sessionId: string;
  taskId: string;
  applied: boolean;
  reason?: string;
};

export type AgentChatRestoreCancelledQueueArgs = {
  sessionId: string;
  recoveryId: string;
};

export type AgentChatRestoreCancelledQueueResult = {
  restored: boolean;
  restoredCount: number;
};

export type AgentChatCodexRecoveryAction =
  | "wait"
  | "steer"
  | "interrupt_retry_same_thread"
  | "restart_resume_thread";

export const AGENT_CHAT_TURN_RECOVERY_ACTIONS = [
  "wait",
  "nudge",
  "retry_same_runtime",
  "restart_resume",
] as const;

export type AgentChatTurnRecoveryAction =
  (typeof AGENT_CHAT_TURN_RECOVERY_ACTIONS)[number];

export function isAgentChatTurnRecoveryAction(
  value: unknown,
): value is AgentChatTurnRecoveryAction {
  return typeof value === "string"
    && (AGENT_CHAT_TURN_RECOVERY_ACTIONS as readonly string[]).includes(value);
}

/**
 * `recoverTurn`'s action for each legacy `recoverCodexTurn` action, and back.
 * The quiet card (every provider) speaks the legacy vocabulary on the wire so
 * older hosts still answer it.
 */
export const TURN_RECOVERY_ACTION_BY_CODEX_ACTION: Readonly<Record<AgentChatCodexRecoveryAction, AgentChatTurnRecoveryAction>> = {
  wait: "wait",
  steer: "nudge",
  interrupt_retry_same_thread: "retry_same_runtime",
  restart_resume_thread: "restart_resume",
};

export const CODEX_RECOVERY_ACTION_BY_TURN_ACTION: Readonly<Record<AgentChatTurnRecoveryAction, AgentChatCodexRecoveryAction>> = {
  wait: "wait",
  nudge: "steer",
  retry_same_runtime: "interrupt_retry_same_thread",
  restart_resume: "restart_resume_thread",
};

export function isUnsupportedAgentChatRecoveryActionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\b(?:unsupported|unknown)\s+(?:chat\s+)?(?:method|action|command)\b/i.test(message)
    || /\b(?:method|action|command)\s+(?:is\s+)?not supported\b/i.test(message)
    || /\b(?:recoverTurn|chat\.recoverTurn)\b.*\b(?:not supported|not available|not found)\b/i.test(message)
    || /\b(?:not supported|not available|not found)\b.*\b(?:recoverTurn|chat\.recoverTurn)\b/i.test(message)
  );
}

export type AgentChatRecoverTurnArgs = {
  sessionId: string;
  turnId: string;
  action: AgentChatTurnRecoveryAction;
};

export type AgentChatRecoverTurnResult = {
  action: AgentChatTurnRecoveryAction;
  turnId: string;
  status: "waiting" | "nudged" | "retrying" | "resumed";
};

/**
 * The legacy `recoverCodexTurn` wire contract. Its name and action vocabulary
 * stay as old clients send them, though the quiet card it answers now serves
 * every provider (`recoverTurn` is the provider-neutral call).
 */
export type AgentChatRecoverCodexTurnArgs = {
  sessionId: string;
  turnId: string;
  action: AgentChatCodexRecoveryAction;
};

export type AgentChatRecoverCodexTurnResult = {
  action: AgentChatCodexRecoveryAction;
  turnId: string;
  status: "waiting" | "nudged" | "retrying" | "resumed";
};

/** The person's emoji on one of the CTO's messages (`assistantMessageReactionKey`), or on one part of it (`part`). Pass `emoji: null` to remove. */
export type AgentChatReactToMessageArgs = {
  sessionId: string;
  targetKey: string;
  emoji: ChatReactionEmoji | null;
  part?: ChatReactionPart | null;
};

export type AgentChatReactToMessageResult = {
  targetKey: string;
  emoji: ChatReactionEmoji | null;
  removed?: boolean;
  part?: ChatReactionPart | null;
  /** False when that emoji (or removal) was already the state: nothing changed and the CTO was not told. */
  changed: boolean;
};

export type AgentChatResolveUnprocessedMessageArgs = {
  sessionId: string;
  steerId: string;
  action: "run_next" | "dismiss";
};

export type AgentChatResolveUnprocessedMessageResult = {
  steerId: string;
  action: "run_next" | "dismiss";
  status: "completed" | "already_completed";
  replacementMessageId?: string;
};

export type AgentChatCodexGetGoalArgs = {
  sessionId: string;
};

export type AgentChatCodexSetGoalArgs = {
  sessionId: string;
  objective: string;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
};

/**
 * Experimental Codex voice: the renderer's WebRTC offer for a realtime
 * session on this chat's Codex thread. Audio flows between the renderer and
 * OpenAI; ADE only relays the SDP and tracks the session's transcript.
 */
export type AgentChatCodexRealtimeStartArgs = {
  sessionId: string;
  sdp: string;
  /** The user's voice settings; the brain normalizes whatever arrives. */
  preferences?: CodexVoicePreferences | null;
};

export type AgentChatCodexRealtimeStartResult = {
  threadId: string;
  /** The remote SDP answer to apply with `setRemoteDescription`. */
  sdp: string;
  /** Names this voice session; later reads and stops carry it. */
  token: string;
};

export type AgentChatCodexRealtimeStopArgs = {
  sessionId: string;
  /** When set, stop only if this session is still the chat's current one. */
  token?: string;
};

export type AgentChatCodexRealtimeStateArgs = {
  sessionId: string;
  token: string;
};

export type AgentChatCodexRealtimeCaption = {
  id: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
};

export type AgentChatCodexRealtimeState = {
  /** `ended` once the session is gone: stopped, closed by OpenAI, or replaced. */
  status: "live" | "ended";
  /** True while Codex runs a turn on this chat, e.g. work handed off by voice. */
  working: boolean;
  /** The latest few spoken lines, oldest first. */
  captions: AgentChatCodexRealtimeCaption[];
  handoffs: number;
  error: string | null;
};

export type AgentChatCodexSetGoalStatusArgs = {
  sessionId: string;
  status: Extract<CodexThreadGoalStatus, "active" | "paused" | "blocked" | "complete">;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
};

export type AgentChatCodexClearGoalArgs = {
  sessionId: string;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
};

/**
 * `chat.setGoal` / `editGoal` / `pauseGoal` / `resumeGoal` / `clearGoal`: one
 * action per goal concept, for every provider whose profile has goals. The
 * brain picks the engine; `objective` is required by set and edit only.
 */
export type AgentChatGoalArgs = {
  sessionId: string;
  objective?: string;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
};

export type AgentChatCodexResetMemoryArgs = {
  sessionId: string;
};

export type AgentChatCodexTerminateBackgroundTerminalArgs = {
  sessionId: string;
  processId: string;
};

export type AgentChatApproveArgs = {
  sessionId: string;
  itemId: string;
  decision: AgentChatApprovalDecision;
  responseText?: string | null;
};

/**
 * Drop a non-blocking provider question without answering it.
 *
 * Only a request whose `providerMetadata.dismissible` is true may be dismissed:
 * a card the provider is actually waiting on has no local "never mind", and
 * pretending otherwise would strand the turn. The host rejects the rest.
 */
export type AgentChatDismissPendingInputArgs = {
  sessionId: string;
  itemId: string;
};

export type AgentChatRespondToInputResult = { implementationSessionId: string };

export type AgentChatRespondToInputArgs = {
  /** Only an approved, main-thread Codex plan can start a new implementation chat. */
  planAction?: "new_chat";
  /** Stamped by trusted ingress; an agent cannot approve its own handoff. */
  runtimeActor?: AgentChatRuntimeActor;
  /**
   * Stamped by trusted ingress: the answer came from a caller that may be an
   * agent (a plain `ade` shell). It is delivered, never labeled the person's.
   */
  unattributed?: boolean;
  sessionId: string;
  itemId: string;
  decision?: AgentChatApprovalDecision;
  answers?: Record<string, string | string[]>;
  responseText?: string | null;
};

export type AgentChatModelsArgs = {
  provider?: AgentChatProvider;
  activateRuntime?: boolean;
  cursorSource?: AgentChatCursorModelSource;
};

export type AgentChatDisposeArgs = {
  sessionId: string;
};

export type AgentChatDeleteArgs = {
  sessionId: string;
};

/** A chat's (or a tracked CLI's) name, lane, and the chat that started it: what a deleted chat leaves behind. */
export type AgentChatIdentity = { title: string | null; laneId: string | null; parentSessionId: string | null };

export type AgentChatDeleteResult = {
  /**
   * Settings › Recently deleted holds the chat, so Undo can bring it back.
   * False for a chat that never reached its agent (nothing to reopen).
   * An older machine returns nothing: treat that as recoverable.
   */
  recoverable: boolean;
};

export type AgentChatArchiveArgs = {
  sessionId: string;
};

export type AgentChatSetSpawnKindArgs = {
  sessionId: string;
  spawnKind: AgentChatSpawnKind;
};

/**
 * Point a chat at a new parent, or detach it (`parentSessionId: null`). The
 * parent must be a chat this machine can reach. `spawnKind` defaults to the
 * chat's current kind, or `subagent` when it had no parent.
 */
export type AgentChatSetParentArgs = {
  sessionId: string;
  parentSessionId: string | null;
  spawnKind?: AgentChatSpawnKind;
  /**
   * Stamped by the runtime when a chat-bound agent acts on another chat. That
   * agent may only release a chat that reports to it, or adopt one whose
   * parent is gone. Never taken from the caller.
   */
  actingAgentSessionId?: string;
};

export type AgentChatDismissSubagentTakeoverPromptArgs = {
  sessionId: string;
};

/**
 * Who asked for a chat create, update or fork, stamped by the runtime's RPC
 * layer for every caller that is not one of the user's own clients. Whatever a
 * caller sends in this field is discarded first, so it can only come from the
 * runtime. Absent means a person (desktop, web, phone).
 *
 * An `agent` actor can never give any chat more permission than its own chat
 * has, and a spawned chat is also capped at its parent; an agent's chats and
 * settings never move the machine's launch defaults. The CTO is trusted with
 * permissions but, like an agent, does not move the launch defaults.
 */
export type AgentChatRuntimeActor =
  | { kind: "agent"; chatSessionId: string | null }
  | { kind: "cto" };

export type AgentChatUpdateSessionArgs = {
  sessionId: string;
  /** Who made the call; see `AgentChatRuntimeActor`. Absent means a person. */
  runtimeActor?: AgentChatRuntimeActor;
  title?: string | null;
  tag?: string | null;
  manuallyNamed?: boolean;
  spawnKind?: AgentChatSpawnKind;
  /** Persist that the takeover banner was shown and answered or dismissed. */
  subagentTakeoverPromptShown?: boolean;
  modelId?: ModelId;
  /**
   * Move the chat onto a saved preset (its harness and its model; `modelId` is
   * then ignored), or `null` to leave the one it runs on. A `modelId` alone
   * leaves a preset only when it names another model.
   */
  presetId?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  /**
   * The faster tier Fast asks for: "ultrafast" (Codex, on accounts whose
   * catalog offers it) or absent/null for plain Fast. Only read when fastMode
   * is on and the model lists the tier; otherwise Fast is plain Fast.
   */
  fastTier?: "ultrafast" | null;
  cursorCloudServiceTier?: CursorCloudServiceTier | null;
  /** Codex Daybreak; see `AgentChatSession.codexDaybreak`. */
  codexDaybreak?: boolean;
  /** @deprecated Use fastMode. Accepted for older renderer/IPC callers. */
  codexFastMode?: boolean;
  permissionMode?: AgentChatPermissionMode;
  interactionMode?: AgentChatInteractionMode | null;
  claudePermissionMode?: AgentChatClaudePermissionMode;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
  codexSandbox?: AgentChatCodexSandbox;
  codexConfigSource?: AgentChatCodexConfigSource;
  opencodePermissionMode?: AgentChatOpenCodePermissionMode;
  droidPermissionMode?: AgentChatDroidPermissionMode;
  copilotPermissionMode?: AgentChatCopilotPermissionMode;
  copilotContextTier?: AgentChatCopilotContextTier;
  copilotAutoTier?: AgentChatCopilotAutoTier | null;
  musePermissionMode?: AgentChatMusePermissionMode;
  devinPermissionMode?: AgentChatDevinPermissionMode;
  cursorModeId?: string | null;
  cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
  acpPermissionMode?: AgentChatAcpPermissionMode;
  acpConfigSnapshot?: AgentChatAcpConfigSnapshot | null;
  autoContinueAtUsageLimit?: boolean;
  /**
   * Replace the caller-injected MCP servers of a PERSONAL chat, wholesale.
   *
   * Validated exactly like create (`parseCallerMcpServers`: names, reserved
   * names, the 32-server cap, transport per provider). `{}` or `null` removes
   * every caller server. Refused on any other surface and while a turn is in
   * flight. The provider process is restarted so the next turn dials the new
   * url and headers; the conversation resumes where it was. This is also how a
   * host re-supplies header values after a runtime restart, since ADE never
   * stores them (see `AgentChatMcpServerConfig.headerNames`).
   */
  mcpServers?: Record<string, AgentChatMcpServerConfig> | null;
  /**
   * Personal (SDK) chats only: replaces the chat's `attachmentRoots`. `null` or
   * an empty list clears them. Refused on any other chat.
   */
  attachmentRoots?: string[] | null;
};

export const AGENT_CHAT_SESSION_METADATA_FIELDS = ["title", "laneName", "statusLine"] as const;
export type AgentChatSessionMetadataField = (typeof AGENT_CHAT_SESSION_METADATA_FIELDS)[number];

export function isAgentChatSessionMetadataField(value: unknown): value is AgentChatSessionMetadataField {
  return AGENT_CHAT_SESSION_METADATA_FIELDS.some((field) => field === value);
}

export function normalizeAgentChatSessionMetadataFields(
  fields?: readonly unknown[] | null,
): AgentChatSessionMetadataField[] {
  return Array.from(new Set(
    (fields ?? AGENT_CHAT_SESSION_METADATA_FIELDS).filter(isAgentChatSessionMetadataField),
  ));
}

export type AgentChatRegenerateSessionMetadataArgs = {
  sessionId: string;
  /** Defaults to all three fields when omitted. Duplicate fields are ignored. */
  fields?: AgentChatSessionMetadataField[];
};

export type AgentChatRegenerateSessionMetadataResult = {
  sessionId: string;
  applied: AgentChatSessionMetadataField[];
  skipped: AgentChatSessionMetadataField[];
  modelId: string | null;
  /**
   * Why nothing was generated, when no model produced usable names.
   *
   * Generation then keeps the current values and reports this rather than
   * throwing, so a caller that only sees `applied: []` can tell an auth or
   * usage-limit failure from a concurrent rename. Null when a model answered.
   */
  generationError?: string | null;
};

export type AgentChatSlashCommand = {
  name: string;
  description: string;
  argumentHint?: string;
  source: "sdk" | "local";
  /** Menu classification. Providers that know it set it; else the menu infers. */
  kind?: "command" | "skill" | "mcp";
  origin?: "project" | "user" | "plugin" | "provider";
  /** MCP server a prompt belongs to. */
  server?: string;
};

export type AgentChatSlashCommandsArgs = {
  sessionId?: string;
  laneId?: string | null;
  provider?: AgentChatProvider | null;
  projectRoot?: string | null;
};

export type AgentChatClaudeOutputStylesArgs = {
  sessionId?: string;
  laneId?: string;
};

export type AgentChatSetClaudeOutputStyleArgs = {
  sessionId: string;
  outputStyle: string;
};

export type AgentChatFileSearchArgs = {
  sessionId: string;
  query: string;
};

export type AgentChatFileSearchResult = {
  path: string;
  score?: number;
};

/**
 * Drafts replaced the old "prompt stash". A draft is unsent composer state that
 * survives across machines; a *scheduled* draft additionally carries a fire
 * time and is delivered as a real user turn by whichever machine owns the
 * target chat. `prompt_stashes` remains the physical table name on purpose:
 * cr-sqlite forbids renaming a CRR wholesale (kvDb's `crsql_begin_alter`
 * path only supports added columns), and the table replicates to every paired
 * machine, so a rename would strand peers on the old schema.
 */
export type DraftKind = "draft" | "scheduled";

export type DraftStatus =
  /** A plain draft; nothing is armed. */
  | "draft"
  /** Armed and waiting for its fire time. */
  | "scheduled"
  /** Claimed by the owning machine; the send is in flight. */
  | "sending"
  /** Delivered. */
  | "sent"
  /** The fire time passed and the policy refused to deliver late. */
  | "missed"
  /** Delivery cannot proceed until the user acts (target chat gone, images not yet on the target). */
  | "blocked"
  /** Cancelled by the user or an agent. */
  | "cancelled";

/** What happens when the fire time arrives and the send cannot go out. */
export type DraftDeliveryPolicy = "wait" | "strict" | "grace";

export type DraftTargetKind = "existing" | "new";

/** Who armed the send. Agents are first-class here (see actionPolicy). */
export type DraftScheduledBy = "user" | "agent";

export type DraftEntry = {
  id: string;
  text: string;
  /** Set only by the host (lane sharing). Absent or null: the host's own user. */
  author?: AdeMessageAuthor | null;
  /** Absent when talking to a pre-attachment ADE runtime. */
  attachments?: AgentChatFileRef[];
  /** Includes images that exist only on the originating ADE runtime. */
  attachmentCount?: number;
  /** False when this synced runtime does not own the draft's image files. */
  attachmentsAvailable?: boolean;
  provider: string | null;
  modelId: string | null;
  /** The runtime-facing model string the composer would launch with. */
  model?: string | null;
  createdAt: string;
  updatedAt?: string;
  /** Absent on a pre-scheduling ADE runtime — treat as "draft". */
  kind?: DraftKind;
  status?: DraftStatus;
  /** ISO fire time, meaning the *target machine's* local time. */
  scheduledAt?: string | null;
  deliveryPolicy?: DraftDeliveryPolicy;
  /** Only meaningful with `deliveryPolicy: "grace"`. */
  graceSeconds?: number;
  targetKind?: DraftTargetKind;
  /** Existing-chat target. */
  targetSessionId?: string | null;
  /** New-chat target. */
  targetLaneId?: string | null;
  /** The machine/runtime whose local time and chat the send belongs to. */
  targetMachineKey?: string | null;
  /** The chat this draft was written in, used as a default target hint. */
  originSessionId?: string | null;
  permissionMode?: string | null;
  thinking?: string | null;
  scheduledBy?: DraftScheduledBy;
  /** Set only when `scheduledBy` is "agent". */
  scheduledBySessionId?: string | null;
  firedAt?: string | null;
  /** Why a scheduled draft is blocked or missed, for the Needs-you row. */
  lastError?: string | null;
  /** When this send first paused because its target chat continued on another machine. */
  moveAwayHeldAt?: string | null;
  /**
   * Set only by the host: the person wrote this draft on a person's surface
   * (the desktop, a paired phone or web client) and nothing else has edited
   * it since, so its delivery counts as sent by the person (`sentByUser`).
   * Never read from a caller.
   */
  createdByPerson?: boolean;
};

/** Plain drafts keep the original 20-row ceiling. */
export const MAX_DRAFTS = 20;
/** Scheduled drafts are exempt from the draft prune and capped separately. */
export const MAX_SCHEDULED_DRAFTS = 50;
export const MAX_DRAFT_ATTACHMENTS = 10;
/** A schedule may be armed at most a year ahead. */
export const MAX_DRAFT_SCHEDULE_LEAD_MS = 365 * 24 * 60 * 60 * 1000;
/** A "grace" policy may not hold a send longer than a day. */
export const MAX_DRAFT_GRACE_SECONDS = 24 * 60 * 60;

export type DraftCreateArgs = {
  text: string;
  attachments?: AgentChatFileRef[];
  provider?: string | null;
  modelId?: string | null;
  /** Runtime-facing model string; carried through to a new-chat schedule. */
  model?: string | null;
  originSessionId?: string | null;
  /** Supply to arm a schedule in the same call. */
  schedule?: DraftScheduleInput;
};

/** Read one draft by id, without the list's retention window. */
export type DraftGetArgs = DraftIdArgs;

export type DraftScheduleInput = {
  /** ISO-8601 with an explicit offset or Z. Must be in the future. */
  scheduledAt: string;
  targetKind: DraftTargetKind;
  targetSessionId?: string | null;
  targetLaneId?: string | null;
  targetMachineKey?: string | null;
  deliveryPolicy?: DraftDeliveryPolicy;
  graceSeconds?: number;
  provider?: string | null;
  modelId?: string | null;
  /** Runtime-facing model string; required when `targetKind` is "new". */
  model?: string | null;
  permissionMode?: string | null;
  thinking?: string | null;
  scheduledBy?: DraftScheduledBy;
  scheduledBySessionId?: string | null;
};

/**
 * Every draft operation that names exactly one row — get, claim, delete, send
 * now — takes this shape, so a send is not typed as a delete.
 */
export type DraftIdArgs = {
  id: string;
};

export type DraftDeleteArgs = DraftIdArgs;

/**
 * Claim a draft before putting it in a composer. The runtime deletes the row
 * and only the caller that wins the claim is allowed to fill its composer, so
 * two machines can never both hold the same text.
 */
export type DraftClaimArgs = DraftIdArgs;

/** Update a draft in place: edit its text, or retime/reconfigure a schedule. */
export type DraftUpdateArgs = {
  id: string;
  text?: string;
  schedule?: DraftScheduleInput | null;
  /** Drop an armed schedule, returning the row to a plain draft. */
  unschedule?: boolean;
};

export type TurnDiffFile = {
  path: string;
  additions: number;
  deletions: number;
  status: "A" | "M" | "D" | "R" | "C" | string;
};

export type TurnDiffSummary = {
  turnId: string;
  beforeSha: string;
  afterSha: string;
  files: TurnDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
};

export type AgentChatGetTurnFileDiffArgs = {
  sessionId: string;
  beforeSha: string;
  afterSha: string;
  filePath: string;
};

export type AgentChatTurnFileDiff = FileDiff;

/** One turning point of a chat, for a caller that polls (`ade chat events`, ADE MCP's `chat_events`). */
export type ChatLifecycleEvent = {
  sequence: number;
  at: string;
  kind: "turn_started" | "turn_completed" | "turn_failed" | "turn_interrupted" | "input_needed" | "input_resolved" | "error";
  turnId?: string;
  message?: string;
};

/** `chat.getChatEvents`: what happened since a cursor. */
export type ChatEventsResult = {
  sessionId: string;
  /** Pass back as `since`. */
  cursor: number;
  phase: string;
  events: ChatLifecycleEvent[];
  /** More events follow: call again with `cursor`. */
  truncated: boolean;
  /** Events between `since` and the first one returned were too far back to read. */
  gap?: true;
};

/**
 * Arguments for `chat.openBundle`: fetches a chat's recent event history along
 * with optional session metadata, AI status, project config, and slash commands
 * in one remote round trip. Older brains that lack `chat.openBundle` fall back
 * to the individual read actions.
 */
export type AgentChatOpenBundleArgs = {
  sessionId: string;
  laneId?: string;
  maxEvents?: number;
  maxBytes?: number;
  afterOffset?: number;
  historyGeneration?: number;
  includeSummary?: boolean;
  includeSessions?: boolean;
  includeAiStatus?: boolean;
  includeProjectConfig?: boolean;
  includeSlashCommands?: boolean;
  provider?: AgentChatProvider;
};

export type AgentChatOpenBundleResult = {
  history: AgentChatEventHistorySnapshot;
  summary?: AgentChatSessionSummary | null;
  sessions?: AgentChatSessionSummary[];
  aiStatus?: AiSettingsStatus;
  projectConfig?: ProjectConfigSnapshot;
  slashCommands?: AgentChatSlashCommand[];
};
