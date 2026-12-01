import { randomUUID } from "node:crypto";
import {
  buildCliIdentityResumeMetadata,
  buildTrackedCliLaunchCommand,
  isLaunchProfile,
  isMusePermissionMode,
  LAUNCH_PROFILE_TITLE,
  LAUNCH_PROFILE_TOOL_TYPE,
} from "../../../shared/cliLaunch";
import {
  isAgentChatDevinPermissionMode,
  isAgentChatDroidPermissionMode,
  type AgentChatLaunchCliArgs,
  type AgentChatLaunchCliResult,
} from "../../../shared/types/chat";
import type { createLaneService } from "../lanes/laneService";
import type { createPtyService } from "../pty/ptyService";
import { awaitCliProviderLogin } from "../providerLogins/providerLoginHooks";
import { resolveProviderInstanceForLaunch } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { resolveTrackedCliPreset } from "./harnessPresetLaunch";
import { readPresetLaunchTarget } from "./chatLaunchRoute";
import { clampEffortToLadder, type HarnessPresetBody } from "../../../shared/harnessPresets";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { prepareHarnessLaunch } from "./harnessLaunchPrepare";
import { resolveCodexComputerUseMcpConfig } from "../../utils/codexComputerUse";
import { resolveTrackedCliUserMcp } from "../mcp/trackedCliUserMcp";
import { markFeatureFound } from "../onboarding/featureFound";

type LaneServiceForCliLaunch = Pick<
  ReturnType<typeof createLaneService>,
  "getLaneWorktreePath" | "getLaneBaseAndBranch"
>;

type PtyServiceForCliLaunch = Pick<ReturnType<typeof createPtyService>, "create">;

type LoggerForCliLaunch = {
  info: (message: string, meta?: Record<string, unknown>) => void;
};

export type AgentChatCliLaunchDeps = {
  laneService: LaneServiceForCliLaunch;
  ptyService: PtyServiceForCliLaunch;
  /** False when this runtime has no RPC endpoint that accepts activity reports. */
  sessionActivityReportingEnabled?: boolean;
  logger?: LoggerForCliLaunch | null;
  /**
   * The account a new session starts on when the launch names none: smart
   * balance's pick, else the default, the same rule a new chat follows
   * (`agentChatService.pickNewCliSessionAccount`). Absent where this runtime
   * has no chat service; the CLI then runs on the machine's own login.
   */
  pickAccount?: (provider: string, modelId: string | null) => string | null | undefined;
};

function resolveLaneWorktreePath(
  laneService: LaneServiceForCliLaunch,
  laneId: string,
): string {
  try {
    const worktreePath = laneService.getLaneWorktreePath(laneId);
    const trimmed = typeof worktreePath === "string" ? worktreePath.trim() : "";
    if (trimmed) return trimmed;
  } catch {
    // Fall through to the row snapshot below for imported/attached lane shapes.
  }

  try {
    const lane = laneService.getLaneBaseAndBranch(laneId);
    const trimmed =
      typeof lane?.worktreePath === "string" ? lane.worktreePath.trim() : "";
    if (trimmed) return trimmed;
  } catch {
    // Surface one clear error below.
  }

  throw new Error(`Unable to resolve worktree path for lane '${laneId}'.`);
}

export async function launchAgentChatCli(
  arg: AgentChatLaunchCliArgs,
  deps: AgentChatCliLaunchDeps,
): Promise<AgentChatLaunchCliResult> {
  const laneId = typeof arg?.laneId === "string" ? arg.laneId.trim() : "";
  if (!laneId) throw new Error("agentChat.launchCli requires a laneId.");
  const provider = arg?.provider;
  if (!provider) throw new Error("agentChat.launchCli requires a provider.");
  // Validate at the runtime boundary: the renderer always passes a known CLI
  // provider, but the run_ade_action / IPC surfaces accept raw args. An unknown
  // provider would otherwise fall through to an OpenCode launch with an
  // undefined tool type/title (a silent misclassification or a cryptic DB error).
  // "shell" is a launch profile but not an agent provider, so reject it too.
  const providerKey = String(provider);
  if (!isLaunchProfile(providerKey) || providerKey === "shell") {
    throw new Error(`agentChat.launchCli: unsupported provider '${providerKey}'.`);
  }
  // On a cloud computer, the account's sign-in for this provider is written
  // before the CLI starts (P5 §4.4). Null everywhere else: no await.
  await awaitCliProviderLogin(providerKey, { event: "agentChat.launchCli.provider_login", logger: deps.logger });
  const kickoffPrompt =
    typeof arg?.kickoffPrompt === "string" ? arg.kickoffPrompt : "";
  if (!kickoffPrompt.trim().length) {
    throw new Error("agentChat.launchCli requires a kickoff prompt.");
  }

  const worktreePath = resolveLaneWorktreePath(deps.laneService, laneId);

  // The terminal session id is the Linear link key. For Claude, reuse it as
  // the CLI `--session-id` so resume stays consistent.
  const sessionId = randomUUID();
  const permissionMode = arg.permissionMode ?? "full-auto";
  // A provider's own mode, when the caller picked one the word cannot carry
  // (Droid AGI, Devin Ask). Raw action args are checked here, not trusted.
  const nativeModes = {
    ...(provider === "droid" && isAgentChatDroidPermissionMode(arg.droidPermissionMode)
      ? { droidPermissionMode: arg.droidPermissionMode }
      : {}),
    ...(provider === "muse" && isMusePermissionMode(arg.musePermissionMode)
      ? { musePermissionMode: arg.musePermissionMode }
      : {}),
    ...(provider === "devin" && isAgentChatDevinPermissionMode(arg.devinPermissionMode)
      ? { devinPermissionMode: arg.devinPermissionMode }
      : {}),
  };

  await prepareHarnessLaunch({
    provider: providerKey,
    presetId: arg.presetId ?? null,
    credentialId: arg.credentialId ?? null,
  });
  const trackedPreset = resolveTrackedCliPreset(providerKey, {
    presetId: arg.presetId ?? null,
    credentialId: arg.credentialId ?? null,
  });
  const presetPlan = trackedPreset?.preset;
  if (trackedPreset?.gateReason) {
    deps.logger?.info("agentChat.launchCli.preset_gated", {
      provider: providerKey,
      reason: trackedPreset.gateReason,
    });
  }

  const issues = Array.isArray(arg.linearIssues) ? arg.linearIssues : [];
  const attachedLinearIssueIds = issues
    .map((issue) => issue?.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  // A named account (`--instance`) wins. Otherwise the session starts where a
  // new chat would, and its resume metadata keeps that account until it ends.
  // A harness preset or a stored key brings its own sign-in, so no account is
  // picked for it.
  const namedInstanceId = typeof arg.instanceId === "string" ? arg.instanceId.trim() : "";
  const pickedInstanceId = !namedInstanceId && !presetPlan && !arg.credentialId
    ? deps.pickAccount?.(providerKey, trackedPreset?.model || arg.model || null) ?? null
    : null;
  const instance = resolveProviderInstanceForLaunch(providerKey, namedInstanceId || pickedInstanceId);
  const presetTarget = arg.presetId
    ? readPresetLaunchTarget(arg.presetId, resolveMachineAdeDir())
    : null;
  // An explicit null means "the model default" after the renderer rejected a
  // stale level; only an omitted value takes the preset's saved level.
  const requestedReasoningEffort = arg.reasoningEffort !== undefined
    ? arg.reasoningEffort
    : presetTarget?.reasoningEffort ?? null;
  // A CLI is launched with a level the source model offers AND the harness can
  // send. A stale preset, an old draft, or a route with no saved ladder must
  // not put an unsupported level on the command line.
  const reasoningEffort = clampEffortToLadder(
    requestedReasoningEffort,
    (presetTarget?.harness ?? providerKey) as HarnessPresetBody,
    presetTarget?.reasoningTiers,
  ) ?? null;
  const launch = buildTrackedCliLaunchCommand({
    provider,
    permissionMode,
    ...nativeModes,
    sessionActivityReportingEnabled: deps.sessionActivityReportingEnabled,
    ...(provider === "claude" ? { sessionId } : {}),
    model: trackedPreset?.model || arg.model || null,
    reasoningEffort,
    ...((provider === "codex" || provider === "claude" || provider === "opencode") && (arg.fastMode ?? arg.codexFastMode) !== undefined
      ? { fastMode: arg.fastMode ?? arg.codexFastMode }
      : {}),
    ...(provider === "codex" && arg.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
    initialPrompt: kickoffPrompt,
    laneWorktreePath: worktreePath,
    ...(provider === "codex" ? { codexComputerUse: await resolveCodexComputerUseMcpConfig() } : {}),
    // The user's own MCP servers: the machine login's when this account's
    // config home lacks them, and `npx` ones without npm's launcher.
    userMcp: await resolveTrackedCliUserMcp({
      provider,
      cwd: worktreePath,
      instance,
      presetEnv: presetPlan?.env ?? null,
    }),
    // Handing a chat to a CLI must not also hand it to a different account.
    // Resolution (including the silent fallback for a removed account) lives in
    // `resolveProviderInstanceForLaunch`, so this path cannot drift from the
    // one the PTY service and the sync surface use.
    instance,
    // A harness preset for a tracked CLI. The gate is locked: on a harness
    // whose CLI cannot take a key from outside, ADE launches the NATIVE CLI
    // rather than a half-configured one — the preset is dropped with a reason,
    // not silently ignored and not turned into a launch failure.
    ...(presetPlan ? { preset: presetPlan } : {}),
  });
  // Keep the already-materialized command/env intact (notably Codex Computer
  // Use settings); the structured metadata is the durable identity seam that
  // resume and reattach re-resolve on the machine that owns the lane.
  // Passive lineage: a bound agent that launched this CLI is recorded as its
  // launcher. This launch takes no orchestration parent (the field is not on
  // launchCli), so the launcher is always recorded here. The CTO and the user's
  // clients are not agent launchers and record nothing.
  const launchedBySessionId = arg.runtimeActor?.kind === "agent"
    ? arg.runtimeActor.chatSessionId?.trim() || null
    : null;
  const resumeMetadata = buildCliIdentityResumeMetadata({
    provider,
    targetId: provider === "claude" ? sessionId : null,
    permissionMode,
    ...nativeModes,
    model: trackedPreset?.model || arg.model || null,
    reasoningEffort,
    fastMode: arg.fastMode ?? arg.codexFastMode ?? null,
    ...(provider === "codex" && arg.fastTier === "ultrafast" ? { fastTier: "ultrafast" as const } : {}),
    ...(instance ? { instanceId: instance.id } : {}),
    ...(arg.presetId ? { presetId: arg.presetId } : {}),
    ...(arg.credentialId ? { credentialId: arg.credentialId } : {}),
  });

  const result = await deps.ptyService.create({
    sessionId,
    ...(launchedBySessionId ? { launchedBySessionId } : {}),
    allowNewSessionId: true,
    chatSessionId: sessionId,
    laneId,
    cols: 100,
    rows: 30,
    title: arg.title?.trim() || LAUNCH_PROFILE_TITLE[provider],
    tracked: true,
    toolType: LAUNCH_PROFILE_TOOL_TYPE[provider],
    startupCommand: launch.startupCommand,
    ...(issues.length ? { linearIssues: issues } : {}),
    ...(launch.command !== undefined ? { command: launch.command } : {}),
    ...(launch.args !== undefined ? { args: launch.args } : {}),
    ...(launch.initialInput !== undefined
      ? { initialInput: launch.initialInput }
      : {}),
    ...(launch.initialInputDelayMs !== undefined
      ? { initialInputDelayMs: launch.initialInputDelayMs }
      : {}),
    ...(launch.env ? { env: launch.env } : {}),
    ...(resumeMetadata ? { resumeMetadata } : {}),
  });

  deps.logger?.info("agentChat.launchCli.created", {
    laneId,
    sessionId: result.sessionId,
    provider,
    attachedLinearIssueCount: attachedLinearIssueIds.length,
  });
  markFeatureFound("cli-chats");

  return {
    sessionId: result.sessionId,
    ptyId: result.ptyId,
    pid: result.pid,
    attachedLinearIssueIds,
  };
}
