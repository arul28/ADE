import type {
  AgentChatCliLaunchProvider,
  AgentChatContextAttachment,
  AgentChatPermissionMode,
  AgentChatProvider,
  AgentChatClaudePermissionMode,
  AgentChatCodexApprovalPolicy,
  AgentChatCodexConfigSource,
  AgentChatCodexSandbox,
  AgentChatCursorConfigValue,
  AgentChatDevinPermissionMode,
  AgentChatDroidPermissionMode,
  AgentChatInteractionMode,
  AgentChatOpenCodePermissionMode,
  AgentChatEventEnvelope,
  ChatLaunchArgs,
  LaneGitHubIssue,
  LaneLinearIssue,
  LaneSummary,
} from "../../shared/types";
import type { LaneJiraIssue, JiraIssueDetail, JiraIssueSummary } from "../../shared/types/jira";
import {
  makeGitHubIssueContextAttachment,
  makeJiraIssueContextAttachment,
  makeLinearIssueContextAttachment,
} from "../../shared/chatContextAttachments";
import { githubIssueId } from "../../shared/laneGitHubIssue";
import { BRAND } from "../../shared/brand";
import { jiraIssueToLaneIssue } from "../../shared/laneJiraIssue";
import { jiraIssueLaneName, jiraIssueBranchName } from "../../shared/jiraIssueBranch";
import { linearIssueLaneName, resolveLinearIssueBranchName, sanitizeLinearIssueBranchName } from "../../shared/linearIssueBranch";
import {
  getModelById,
  getRuntimeModelRefForDescriptor,
  modelSupportsFastMode,
  resolveCursorCliModelVariant,
  resolveProviderGroupForModel,
  type ModelDescriptor,
} from "../../shared/modelRegistry";
import { resolveModelDescriptorWithRuntimeCatalog } from "../components/shared/ModelPicker/modelCatalog";
import type { NativeControlState } from "./draftLaunchJobs";
import { personErrorText } from "./format";
import type { HarnessPresetBody } from "../../shared/harnessPresets";
import { githubIssueDetailToLaneIssue, type GitHubIssueDetail } from "../components/issues/githubIssueStore";
import {
  buildChatLaunchNativePayload,
  cliNativeModeFields,
  cliPermissionModeFromNativeControls,
  defaultNativeControls,
  resolveChatRuntimeProvider,
} from "./nativeLaunchControls";

/** Whether an issue launches the in-process chat SDK or a tracked CLI agent. */
export type BatchLaunchSessionType = "chat" | "cli";

export type LaunchIssueCreateLaneLink =
  | { linearIssue: LaneLinearIssue }
  | { githubIssue: LaneGitHubIssue }
  | { jiraIssue: LaneJiraIssue };

/** Tracker-neutral issue snapshot used by the shared launch configuration and runner. */
export type LaunchIssue = {
  tracker: "linear" | "github" | "jira";
  id: string;
  key: string;
  title: string;
  url: string | null;
  laneName: string;
  branchName: string;
  contextAttachment: AgentChatContextAttachment;
  createLaneLink: LaunchIssueCreateLaneLink;
};

/** Keeps Linear's existing issue-id keys stable and separates other trackers. */
export function launchIssueIdentity(issue: LaunchIssue): string {
  return issue.tracker === "linear" ? issue.id : `${issue.tracker}:${issue.id}`;
}

function normalizeLaunchIssue(issue: LaunchIssue | LaneLinearIssue): LaunchIssue {
  return "tracker" in issue ? issue : buildLinearLaunchIssue(issue);
}

export function buildLinearLaunchIssue(issue: LaneLinearIssue): LaunchIssue {
  return {
    tracker: "linear",
    id: issue.id,
    key: issue.identifier,
    title: issue.title,
    url: issue.url,
    laneName: linearIssueLaneName(issue),
    branchName: resolveLinearIssueBranchName(issue),
    contextAttachment: makeLinearIssueContextAttachment(issue, "lane_link"),
    createLaneLink: { linearIssue: issue },
  };
}

/** `gh-123-short-title`, sanitized using the same Git ref rules as Linear. */
export function githubIssueBranchName(issue: Pick<LaneGitHubIssue, "number" | "title">): string {
  const slug = issue.title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 8)
    .join("-");
  return sanitizeLinearIssueBranchName(slug ? `gh-${issue.number}-${slug}` : `gh-${issue.number}`);
}

export function buildGitHubLaunchIssue(issue: GitHubIssueDetail | LaneGitHubIssue): LaunchIssue | null {
  if ("isPullRequest" in issue && issue.isPullRequest) return null;
  const laneIssue = "isPullRequest" in issue ? githubIssueDetailToLaneIssue(issue) : issue;
  const key = `#${laneIssue.number}`;
  return {
    tracker: "github",
    id: laneIssue.id || githubIssueId(laneIssue.owner, laneIssue.repo, laneIssue.number),
    key,
    title: laneIssue.title,
    url: laneIssue.url,
    laneName: `${key} ${laneIssue.title}`.trim().slice(0, 120),
    branchName: githubIssueBranchName(laneIssue),
    contextAttachment: makeGitHubIssueContextAttachment(laneIssue),
    createLaneLink: { githubIssue: laneIssue },
  };
}

export function buildJiraLaunchIssue(
  issue: JiraIssueSummary | JiraIssueDetail | LaneJiraIssue,
  siteUrl?: string,
): LaunchIssue | null {
  const laneIssue = "siteUrl" in issue ? issue : siteUrl ? jiraIssueToLaneIssue(issue, siteUrl) : null;
  if (!laneIssue) return null;
  return {
    tracker: "jira",
    id: laneIssue.id,
    key: laneIssue.key,
    title: laneIssue.title,
    url: laneIssue.url,
    laneName: jiraIssueLaneName(laneIssue),
    branchName: jiraIssueBranchName(laneIssue),
    contextAttachment: makeJiraIssueContextAttachment(laneIssue),
    createLaneLink: { jiraIssue: laneIssue },
  };
}

export function defaultIssueKickoffPrompt(issue: LaunchIssue): string {
  if (issue.tracker === "linear") return defaultKickoffPrompt();
  if (issue.tracker === "github") return githubIssueKickoffPrompt();
  return (
    `Resolve Jira issue ${issue.key}: ${issue.title}. Its details are attached to this session. `
    + "Verify that it still applies against the latest remote main, then make the change it describes. "
    + `Use \`${BRAND.CLI} jira issue\` to read it, \`${BRAND.CLI} jira comment\` to report progress, and \`${BRAND.CLI} jira transition\` to update its status.`
  );
}

export function githubIssueKickoffPrompt(): string {
  return (
    "Resolve the GitHub issue attached to this session. Its full details are in your context — work on THAT issue. "
    + "Start by checking that the issue still applies against the latest remote main. "
    + "Then make the change the issue describes, keeping your work scoped to it. "
    + `Read and comment on the issue with \`${BRAND.CLI} github issue view\` and \`${BRAND.CLI} github issue comment\`; the pull request you open closes it.`
  );
}

function cliIssueKickoffPrompt(issue: LaunchIssue, customPrompt: string): string {
  if (issue.tracker === "linear") return customPrompt.trim() || defaultKickoffIntro();
  const prompt = customPrompt.trim() || defaultIssueKickoffPrompt(issue);
  const cliCommands = issue.tracker === "github"
    ? `Use \`${BRAND.CLI} github issue view\` and \`${BRAND.CLI} github issue comment\` for issue updates.`
    : `Use \`${BRAND.CLI} jira issue\`, \`${BRAND.CLI} jira comment\`, and \`${BRAND.CLI} jira transition\` for issue work.`;
  return `${prompt}\n\nIssue: ${issue.key} — ${issue.title}\nURL: ${issue.url ?? "(no URL)"}\n${cliCommands}`;
}

/** Per-issue launch configuration captured in the batch launch modal. */
export type BatchLaunchIssueConfig = {
  modelId: string;
  reasoningEffort: string | null;
  fastMode: boolean;
  /** Editable kickoff prompt; when blank, a default issue-derived prompt is used. */
  kickoffPrompt: string;
  /** Editable branch name; when blank, derived from the issue identifier/title. */
  branchOverride: string;
  /** Chat (in-process SDK) vs CLI (tracked terminal agent). Defaults to "chat". */
  sessionType?: BatchLaunchSessionType;
  /**
   * Unified permission mode for CLI launches; chat launches default the mode
   * server-side and ignore this. When null the CLI launch uses its default.
   * @deprecated Prefer `nativeControls`, which mirrors the Work new-chat composer.
   */
  permissionMode?: AgentChatPermissionMode | null;
  /** Provider-native permission controls (same shape as the Work composer). */
  nativeControls?: NativeControlState;
  /** When launching into an existing lane (skips lane creation). */
  existingLaneId?: string | null;
  /** When true the launcher only creates the lane (no agent kickoff). */
  laneOnly?: boolean;
  /** A Custom pick from the picker: a saved preset id or an ad-hoc route id. */
  presetId?: string | null;
  /**
   * What `presetId` launches, resolved by the caller against the account's
   * preset list at submit time. It names the harness, so its provider wins
   * over the family `modelId` belongs to, and its model is what the harness
   * receives.
   */
  presetLaunch?: { presetId: string; harness: HarnessPresetBody; model: string } | null;
};

export type BatchLaunchItemStatus =
  | "pending"
  | "creating-lane"
  | "launching-agent"
  | "initializing-agent"
  | "agent-error"
  | "done"
  | "failed";

export type BatchLaunchItemState = {
  issue: LaunchIssue;
  status: BatchLaunchItemStatus;
  laneId: string | null;
  sessionId: string | null;
  error: string | null;
};

export type BatchLaunchResult = {
  /** Lane ids created during this run, in completion order. */
  createdLaneIds: string[];
  /** Chat session ids launched during this run, in completion order. */
  createdSessionIds: string[];
  /** Issue ids that failed (lane create or agent launch). */
  failedIssueIds: string[];
};

/** Concurrency cap — keep the daemon git-worktree mutations and warmups bounded. */
export const BATCH_LAUNCH_CONCURRENCY = 3;

/** A launch that ended badly: the lane or agent failed, or the agent needs attention. */
export function isBatchLaunchProblem(status: BatchLaunchItemStatus): boolean {
  return status === "failed" || status === "agent-error";
}

export function isBatchLaunchInFlight(status: BatchLaunchItemStatus): boolean {
  return status === "pending"
    || status === "creating-lane"
    || status === "launching-agent"
    || status === "initializing-agent";
}

export type BatchLaunchAgentOutcome =
  | { status: "done"; error: null }
  | { status: "agent-error"; error: string };

type BatchLaunchAgentSignal = {
  outcome: BatchLaunchAgentOutcome;
  terminal: boolean;
};

function batchLaunchAgentSignal(
  envelope: AgentChatEventEnvelope,
): BatchLaunchAgentSignal | null {
  if (
    envelope.event.type === "user_message"
    || (envelope.event.type === "status" && envelope.event.turnStatus === "started")
  ) {
    return { outcome: { status: "done", error: null }, terminal: false };
  }
  if (envelope.event.type === "error") {
    return {
      outcome: { status: "agent-error", error: envelope.event.message },
      terminal: true,
    };
  }
  if (envelope.event.type === "status" && envelope.event.turnStatus === "failed") {
    return {
      outcome: {
        status: "agent-error",
        error: envelope.event.message?.trim() || "The session was created, but its kickoff turn failed.",
      },
      terminal: true,
    };
  }
  if (envelope.event.type === "done") {
    return envelope.event.status === "failed"
      ? {
          outcome: {
            status: "agent-error",
            error: "The session was created, but its kickoff turn failed.",
          },
          terminal: true,
        }
      : { outcome: { status: "done", error: null }, terminal: true };
  }
  return null;
}

/**
 * Reconciles headless kickoff events that can arrive before the launch IPC
 * resolves with its durable session id. Unknown events are buffered only while
 * the current batch is registering sessions, so unrelated ADE chats cannot
 * accumulate in component state.
 */
export class BatchLaunchAgentReadinessTracker {
  private bufferingUnknownSessions = false;
  private readonly issueIdBySessionId = new Map<string, string>();
  private readonly earlySignalBySessionId = new Map<string, BatchLaunchAgentSignal>();

  beginBatch(): void {
    this.bufferingUnknownSessions = true;
    this.issueIdBySessionId.clear();
    this.earlySignalBySessionId.clear();
  }

  finishRegistration(): void {
    this.bufferingUnknownSessions = false;
    this.earlySignalBySessionId.clear();
  }

  registerSession(issueId: string, sessionId: string): BatchLaunchAgentOutcome | null {
    const earlySignal = this.earlySignalBySessionId.get(sessionId) ?? null;
    this.earlySignalBySessionId.delete(sessionId);
    if (earlySignal) {
      if (!earlySignal.terminal) this.issueIdBySessionId.set(sessionId, issueId);
      return earlySignal.outcome;
    }
    this.issueIdBySessionId.set(sessionId, issueId);
    return null;
  }

  observe(envelope: AgentChatEventEnvelope): {
    issueId: string;
    outcome: BatchLaunchAgentOutcome;
  } | null {
    const signal = batchLaunchAgentSignal(envelope);
    if (!signal) return null;
    const issueId = this.issueIdBySessionId.get(envelope.sessionId);
    if (issueId) {
      if (signal.terminal) this.issueIdBySessionId.delete(envelope.sessionId);
      return { issueId, outcome: signal.outcome };
    }
    if (this.bufferingUnknownSessions) {
      const existing = this.earlySignalBySessionId.get(envelope.sessionId);
      if (!existing || !existing.terminal || signal.outcome.status === "agent-error") {
        this.earlySignalBySessionId.set(envelope.sessionId, signal);
      }
    }
    return null;
  }
}

/**
 * Generic kickoff instruction — intentionally does NOT name a specific issue.
 * The concrete issue is carried per-session by the attached Linear context and
 * the `ADE_LINEAR_ISSUE_IDS` env var, so a single instruction is safe to share
 * across a batch (and "apply to all" can never cross-wire agents onto the wrong
 * ticket). Each agent reads ITS attached issue, not whatever the text names.
 */
export function defaultKickoffIntro(): string {
  return (
    "Resolve the Linear issue attached to this session. Its full details are in your context, and its identifier is in the `ADE_LINEAR_ISSUE_IDS` environment variable — work on THAT issue. " +
    "Start by verifying the issue is still relevant against the latest remote main — confirm it reproduces or still applies. " +
    "Then make the change the ticket describes (bug fix, implementation, or whatever it specifies), keeping your work scoped to that issue. " +
    `Read and update the issue with the \`${BRAND.CLI} linear\` CLI (issue, comment, set-state, assign, label) — see the daex-linear skill; prefer it over any Linear MCP.`
  );
}

/**
 * The kickoff prompt sent to a freshly launched agent. Generic by design (see
 * defaultKickoffIntro) — the issue itself rides on the per-session context
 * attachment, so this same text is correct for every issue in a batch.
 */
export function defaultKickoffPrompt(): string {
  return defaultKickoffIntro();
}

function resolveDescriptor(modelId: string): ModelDescriptor | undefined {
  return resolveModelDescriptorWithRuntimeCatalog(modelId) ?? getModelById(modelId);
}

/** Maps a registry model id to the chat-runtime provider + runtime-facing model id. */
export function resolveLaunchProviderAndModel(modelId: string): {
  provider: AgentChatProvider;
  model: string;
  descriptor: ModelDescriptor | undefined;
} {
  const descriptor = resolveDescriptor(modelId);
  if (!descriptor) {
    return { provider: "opencode" as AgentChatProvider, model: modelId, descriptor };
  }
  const group = resolveProviderGroupForModel(descriptor);
  const model = group === "opencode" ? modelId : getRuntimeModelRefForDescriptor(descriptor, group);
  return { provider: group as AgentChatProvider, model, descriptor };
}

export function batchLaunchSupportsFastMode(modelId: string): boolean {
  return modelSupportsFastMode(resolveDescriptor(modelId));
}

/**
 * Maps a registry model id to the CLI launch provider + runtime model ref for a
 * tracked-terminal launch. The provider-group set
 * (claude|codex|cursor|droid|opencode) is identical to the CLI launch provider
 * set, so the group doubles as the CLI profile; unknown models fall back to
 * OpenCode with the raw model id.
 */
export function resolveCliLaunchProviderAndModel(
  modelId: string,
  options?: {
    reasoningEffort?: string | null;
    fastMode?: boolean | null;
  },
): {
  provider: AgentChatCliLaunchProvider;
  model: string;
} {
  const descriptor = resolveDescriptor(modelId);
  if (!descriptor) {
    return { provider: "opencode", model: modelId };
  }
  const group = resolveProviderGroupForModel(descriptor);
  const model = group === "cursor"
    ? resolveCursorCliModelVariant(descriptor, {
        reasoningEffort: options?.reasoningEffort,
        fastMode: options?.fastMode,
      })
    : group === "opencode"
      ? modelId
      : getRuntimeModelRefForDescriptor(descriptor, group);
  return { provider: group as AgentChatCliLaunchProvider, model };
}

/** Pre-launch conflict classification for the duplicate guard. */
export type IssueConflict = {
  /** A lane already attaches this exact issue (primary attachment or a chat/CLI session link). */
  laneId: string | null;
  laneName: string | null;
  /** Whether the existing attachment is the lane's primary issue or a session attachment. */
  reason: "lane" | "session";
};

/**
 * Flags issues that already have a lane or an attached chat/CLI session, per the
 * locked duplicate-guard spec. A lane's primary `linearIssue` is the strongest
 * signal; session attachments mirror into `lane.linearIssueLinks` (source
 * `chat_attach`) so we catch session-only links without an extra IPC round-trip.
 */
export function findIssueConflicts(
  issues: Array<LaunchIssue | LaneLinearIssue>,
  lanes: LaneSummary[],
): Map<string, IssueConflict> {
  const conflicts = new Map<string, IssueConflict>();
  const conflictByKey = new Map<string, IssueConflict>();
  const addConflict = (tracker: LaunchIssue["tracker"], issueId: string | undefined, lane: LaneSummary, reason: IssueConflict["reason"]) => {
    if (!issueId) return;
    const key = `${tracker}:${issueId}`;
    const current = conflictByKey.get(key);
    if (!current || (current.reason === "session" && reason === "lane")) {
      conflictByKey.set(key, { laneId: lane.id, laneName: lane.name, reason });
    }
  };
  for (const lane of lanes) {
    const primary = lane.linearIssue;
    addConflict("linear", primary?.id, lane, "lane");
    for (const link of lane.linearIssueLinks ?? []) {
      addConflict("linear", link.issue?.id, lane, link.source === "chat_attach" ? "session" : "lane");
    }
    for (const link of lane.githubIssueLinks ?? []) {
      addConflict("github", link.issue?.id, lane, link.source === "chat_attach" ? "session" : "lane");
    }
    for (const link of lane.jiraIssueLinks ?? []) {
      addConflict("jira", link.issue?.id, lane, link.source === "chat_attach" ? "session" : "lane");
    }
  }
  for (const rawIssue of issues) {
    const issue = normalizeLaunchIssue(rawIssue);
    const conflict = conflictByKey.get(`${issue.tracker}:${issue.id}`);
    if (conflict) conflicts.set(launchIssueIdentity(issue), conflict);
  }
  return conflicts;
}

export type BatchLaunchCreateLaneArgs = {
  name: string;
  branchName?: string;
  linearIssue?: LaneLinearIssue;
  githubIssue?: LaneGitHubIssue;
  jiraIssue?: LaneJiraIssue;
};

export type BatchLaunchDeps = {
  /** Create a worktree lane for an issue. */
  createLane(args: BatchLaunchCreateLaneArgs): Promise<{ id: string }>;
  /**
   * Create the agent chat session AND run the kickoff turn headlessly in a single
   * call — no mounted chat pane is required to drive the turn. Maps to
   * `window.ade.agentChat.launch`, which defaults the permission mode to an
   * autonomous-runnable mode, so callers do not pass `permissionMode`.
   */
  launch: (args: {
    laneId: string;
    provider: AgentChatProvider;
    model: string;
    modelId: string;
    reasoningEffort: string | null;
    fastMode?: boolean;
    permissionMode?: AgentChatPermissionMode | null;
    interactionMode?: AgentChatInteractionMode | null;
    claudePermissionMode?: AgentChatClaudePermissionMode;
    codexApprovalPolicy?: AgentChatCodexApprovalPolicy;
    codexSandbox?: AgentChatCodexSandbox;
    codexConfigSource?: AgentChatCodexConfigSource;
    opencodePermissionMode?: AgentChatOpenCodePermissionMode;
    droidPermissionMode?: AgentChatDroidPermissionMode;
    cursorModeId?: string | null;
    cursorConfigValues?: Record<string, AgentChatCursorConfigValue> | null;
    kickoffText: string;
    contextAttachments: AgentChatContextAttachment[];
    presetId?: string;
  }) => Promise<{ id: string }>;
  /**
   * Launch a tracked CLI agent (terminal pty) for the lane. Linear issues also
   * inject `ADE_LINEAR_*`; GitHub and Jira details travel in the kickoff prompt.
   * Optional: only required when an entry's config requests `sessionType: "cli"`.
   */
  launchCli?: (args: {
    laneId: string;
    provider: AgentChatCliLaunchProvider;
    model: string;
    reasoningEffort: string | null;
    fastMode?: boolean;
    permissionMode?: AgentChatPermissionMode | null;
    droidPermissionMode?: AgentChatDroidPermissionMode;
    devinPermissionMode?: AgentChatDevinPermissionMode;
    kickoffPrompt: string;
    linearIssues?: LaneLinearIssue[];
    presetId?: string;
  }) => Promise<{ sessionId: string }>;
  /** Roll back a lane created in this run when the agent launch fails. */
  deleteLane?: (args: {
    laneId: string;
    deleteBranch?: boolean;
    deleteRemoteBranch?: boolean;
    requireRemoteBranchDelete?: boolean;
    remoteName?: string;
    force?: boolean;
  }) => Promise<void>;
};

type RunOptions = {
  concurrency?: number;
  onItem: (issueId: string, patch: Partial<BatchLaunchItemState>) => void;
  signal?: { aborted: boolean };
};

/**
 * The agent-chat launch for a lane made for an issue, from a launch config:
 * the provider and model (a custom provider's harness wins), the Work
 * composer's native controls, and the issue as session context. Shared by the
 * Linear batch launch and the GitHub issue launch.
 */
export function issueChatLaunchArgs(args: {
  laneId: string;
  config: BatchLaunchIssueConfig;
  kickoffText: string;
  /** The issue as session context; omitted for a launch with no issue behind it. */
  contextAttachment?: AgentChatContextAttachment | null;
}): Parameters<BatchLaunchDeps["launch"]>[0] {
  const { config } = args;
  const nativeControls = config.nativeControls ?? defaultNativeControls();
  const presetId = config.presetLaunch?.presetId ?? null;
  const { provider, model } = config.presetLaunch
    ? { provider: config.presetLaunch.harness as AgentChatProvider, model: config.presetLaunch.model }
    : resolveLaunchProviderAndModel(config.modelId);
  const nativePayload = config.nativeControls
    ? buildChatLaunchNativePayload(config.modelId, nativeControls)
    : undefined;
  return {
    laneId: args.laneId,
    provider,
    model,
    modelId: config.modelId,
    reasoningEffort: config.reasoningEffort,
    ...(batchLaunchSupportsFastMode(config.modelId) ? { fastMode: config.fastMode } : {}),
    ...(nativePayload ?? {}),
    ...(config.permissionMode != null
      ? { permissionMode: config.permissionMode }
      : nativePayload?.permissionMode != null
        ? { permissionMode: nativePayload.permissionMode }
        : {}),
    kickoffText: args.kickoffText,
    contextAttachments: args.contextAttachment ? [args.contextAttachment] : [],
    ...(presetId ? { presetId } : {}),
  };
}

/**
 * One issue of a batch as an ADE Cloud launch: the lane alone (`lane`), or
 * the lane with its chat (`chat`). The lane gets the issue's name and branch,
 * and the chat gets the issue as its context, as on any other machine. Main
 * makes a new computer for each. A CLI session can't start from a batch on
 * ADE Cloud (the window that starts it after the hand-off is the composer's).
 *
 * `patternNamesBranch`: the project's branch pattern has custom variables, so
 * the lane's computer names the branch with it (as a local batch does) and
 * the issue's own branch name is not sent. A typed branch still wins.
 */
export function issueAdeCloudLaunchArgs(
  entry: { issue: LaunchIssue; config: BatchLaunchIssueConfig },
  ids: { launchId: string; laneId: string },
  options: { patternNamesBranch?: boolean } = {},
): Omit<ChatLaunchArgs, "cloud" | "originClientId"> & { laneId: string; laneName: string } {
  const { issue, config } = entry;
  const branchName = config.branchOverride.trim() || (options.patternNamesBranch ? "" : issue.branchName);
  const laneConfig = {
    mode: "new" as const,
    ...(branchName ? { branchName } : {}),
    // The issue is a lane link on the computer too, not only the chat's context.
    ...issue.createLaneLink,
  };
  const common = {
    mode: "background" as const,
    launchId: ids.launchId,
    laneId: ids.laneId,
    laneName: issue.laneName,
    title: issue.laneName,
    laneConfig,
  };
  if (config.laneOnly) return { ...common, kind: "lane", prompt: "" };
  const kickoffText = config.kickoffPrompt.trim() || defaultIssueKickoffPrompt(issue);
  const {
    laneId: _laneId,
    kickoffText: _kickoff,
    contextAttachments,
    permissionMode,
    ...create
  } = issueChatLaunchArgs({
    laneId: ids.laneId,
    config,
    kickoffText,
    contextAttachment: issue.contextAttachment,
  });
  return {
    ...common,
    kind: "chat",
    prompt: kickoffText,
    provider: create.provider,
    modelId: create.modelId,
    chat: {
      create: { ...create, ...(permissionMode != null ? { permissionMode } : {}) },
      message: { text: kickoffText, ...(contextAttachments.length ? { contextAttachments } : {}) },
    },
  };
}

/**
 * Delete a lane this launch created after its agent failed to start, so a
 * retry does not pile up orphan lanes.
 *
 * Best-effort cleanup of any branch the lane pushed at create time, but
 * deliberately NOT requireRemoteBranchDelete: a transient remote/network
 * failure must stay non-fatal so the local teardown (worktree + DB row) still
 * completes. A genuinely fatal failure (worktree/DB) is returned, not
 * swallowed: the lane stays visible and the caller says it may need cleanup.
 */
export async function rollBackIssueLane(
  laneId: string,
  deleteLane: NonNullable<BatchLaunchDeps["deleteLane"]>,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await deleteLane({
      laneId,
      force: true,
      deleteBranch: true,
      deleteRemoteBranch: true,
      remoteName: "origin",
    });
    return { ok: true };
  } catch (rollbackError) {
    const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
    console.error("[Issue launch] Lane rollback failed after agent launch failure", { laneId, error: rollbackMessage });
    return { ok: false, message: `lane could not be rolled back and may need manual cleanup (${rollbackMessage})` };
  }
}

/**
 * Bounded-parallel launch over the supplied issues. Each issue runs
 * create-lane → headless launch (session + kickoff turn) with its own model
 * config. Sibling failures never abort the pool: failures are recorded and the
 * remaining issues keep going. Returns the ids created so the caller can
 * reroute + highlight, and the failed ids so it can offer Retry failed.
 */
export async function runBatchLaunch(
  entries: Array<{ issue: LaunchIssue | LaneLinearIssue; config: BatchLaunchIssueConfig }>,
  deps: BatchLaunchDeps,
  options: RunOptions,
): Promise<BatchLaunchResult> {
  const concurrency = Math.max(1, options.concurrency ?? BATCH_LAUNCH_CONCURRENCY);
  const result: BatchLaunchResult = {
    createdLaneIds: [],
    createdSessionIds: [],
    failedIssueIds: [],
  };

  const queue = entries.map((entry) => ({ ...entry, issue: normalizeLaunchIssue(entry.issue) }));
  const launchOne = async (entry: { issue: LaunchIssue; config: BatchLaunchIssueConfig }) => {
    const { issue, config } = entry;
    const issueIdentity = launchIssueIdentity(issue);
    if (options.signal?.aborted) return;
    // An existing-lane launch reuses a pre-existing lane: we did not create it
    // this run, so it must never be rolled back on agent-launch failure.
    const existingLaneId = config.existingLaneId?.trim() || null;
    let laneId: string | null = null;
    let createdLane = false;
    try {
      if (existingLaneId) {
        laneId = existingLaneId;
        options.onItem(issueIdentity, { status: "launching-agent", error: null, laneId });
      } else {
        options.onItem(issueIdentity, { status: "creating-lane", error: null });
        const branchOverride = config.branchOverride.trim();
        const createArgs: Parameters<BatchLaunchDeps["createLane"]>[0] = {
          name: issue.laneName,
          ...issue.createLaneLink,
        };
        if (branchOverride) createArgs.branchName = branchOverride;
        const lane = await deps.createLane(createArgs);
        laneId = lane.id;
        createdLane = true;
        result.createdLaneIds.push(lane.id);
        options.onItem(issueIdentity, { laneId: lane.id });

        if (config.laneOnly) {
          options.onItem(issueIdentity, { status: "done" });
          return;
        }
        options.onItem(issueIdentity, { status: "launching-agent" });
      }

      const kickoffText = config.kickoffPrompt.trim() || defaultIssueKickoffPrompt(issue);
      const nativeControls = config.nativeControls ?? defaultNativeControls();

      if (config.sessionType === "cli") {
        // Linear receives structured issue context through ADE_LINEAR_*; the
        // GitHub and Jira issues are carried in the tracker-specific prompt.
        if (!deps.launchCli) {
          throw new Error("CLI session launch requested but no launchCli dependency was provided.");
        }
        const presetLaunch = config.presetLaunch ?? null;
        const presetId = presetLaunch?.presetId ?? null;
        const { provider, model } = presetLaunch
          ? { provider: presetLaunch.harness as AgentChatCliLaunchProvider, model: presetLaunch.model }
          : resolveCliLaunchProviderAndModel(config.modelId, {
            reasoningEffort: config.reasoningEffort,
            fastMode: config.fastMode,
          });
        const session = await deps.launchCli({
          laneId,
          provider,
          model,
          reasoningEffort: config.reasoningEffort,
          ...(batchLaunchSupportsFastMode(config.modelId) ? { fastMode: config.fastMode } : {}),
          permissionMode: config.permissionMode ?? cliPermissionModeFromNativeControls(config.modelId, nativeControls),
          // The provider's own mode, as the Work CLI launch sends it: the word
          // alone starts Droid AGI as auto-medium and Devin Ask as Plan. The
          // form shows the controls of `config.modelId`'s provider, so its mode
          // goes only when that provider is the one that starts. A Custom pick
          // can run another harness, whose own mode the form never showed; its
          // stale default (Droid auto-high) would beat a narrower word.
          ...(config.permissionMode == null && resolveChatRuntimeProvider(config.modelId) === provider
            ? cliNativeModeFields(provider, nativeControls)
            : {}),
          kickoffPrompt: cliIssueKickoffPrompt(issue, config.kickoffPrompt),
          ...("linearIssue" in issue.createLaneLink ? { linearIssues: [issue.createLaneLink.linearIssue] } : {}),
          ...(presetId ? { presetId } : {}),
        });
        result.createdSessionIds.push(session.sessionId);
        options.onItem(issueIdentity, { sessionId: session.sessionId, status: "done" });
        return;
      }

      // Single headless launch: creates the session AND runs the kickoff turn
      // server-side (no mounted pane needed). Persist the issue as session context
      // so the agent reads it and the session→issue link is recorded (reused by
      // PR-open closeout).
      const session = await deps.launch(issueChatLaunchArgs({
        laneId,
        config,
        kickoffText,
        contextAttachment: issue.contextAttachment,
      }));
      result.createdSessionIds.push(session.id);
      // `agentChat.launch` intentionally returns as soon as the durable session
      // exists; its kickoff turn continues in the background. Keep the launch
      // visibly in progress until the renderer observes the first lifecycle
      // event for this session instead of claiming the agent is already ready.
      options.onItem(issueIdentity, { sessionId: session.id, status: "initializing-agent" });
    } catch (error) {
      let detail = personErrorText(error);
      // If the agent launch failed but we created the lane this run, roll the
      // lane back so retries don't pile up orphan lanes for the same issue.
      // Existing-lane launches are left untouched. If the rollback itself fails,
      // do NOT swallow it: keep the lane visible (left in createdLaneIds and in
      // the failed status' laneId) and surface the orphan so the user can
      // open/clean it up, rather than leaving an invisible orphan.
      if (laneId && createdLane && deps.deleteLane) {
        const rollback = await rollBackIssueLane(laneId, deps.deleteLane);
        if (rollback.ok) {
          const idx = result.createdLaneIds.indexOf(laneId);
          if (idx >= 0) result.createdLaneIds.splice(idx, 1);
          laneId = null;
        } else {
          detail = `${detail} — ${rollback.message}`;
        }
      }
      result.failedIssueIds.push(issueIdentity);
      options.onItem(issueIdentity, { status: "failed", error: detail, laneId });
    }
  };

  const workers: Promise<void>[] = [];
  for (let i = 0; i < concurrency; i += 1) {
    workers.push((async () => {
      for (;;) {
        const next = queue.shift();
        if (!next) return;
        await launchOne(next);
      }
    })());
  }
  await Promise.all(workers);
  return result;
}
