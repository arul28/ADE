import fs from "node:fs";
import path from "node:path";
import type * as DroidSdkTypes from "@factory/droid-sdk";
import type * as DroidSdkNodeTypes from "@factory/droid-sdk/node";
import type {
  DroidSdkAskUserResponse,
  DroidSdkContextStats,
  DroidSdkPermissionDecision,
  DroidSdkPermissionRequest,
  DroidSdkReady,
  DroidSdkReasoningEffort,
  DroidSdkRewindPreview,
  DroidSdkRunResult,
  DroidSdkSessionReplaced,
  DroidSdkSessionSettings,
  DroidSdkWorkerInit,
  DroidSdkWorkerRequest,
  DroidSdkWorkerResponse,
} from "./droidSdkProtocol";
import {
  abortedBefore,
  droidEditedSpecContentForRequest,
  droidInteractionModeValue,
  droidMcpToolsToDisable,
  normalizeDroidSdkContextStats,
  normalizeDroidSdkTokenUsage,
  rejectAfterDeadline,
  resolveDroidReasoningEffortUpdate,
  type DroidSdkReasoningEffortUpdate,
} from "./droidSdkProtocol";
import { loadDroidSdk } from "../ai/droidSdkLoader";
import { consumeDroidSdkTurnStream } from "./droidSdkTurnStream";
import { droidProjectSlugForCwd } from "../externalSessions/discoverDroid";
import { factoryConfigHome } from "../shared/providerConfigHomes";
import { settleWithin } from "../shared/utils";
import { summarizeDroidAskUser } from "./droidSdkAskUser";
import { ensureDroidSpawnsAreWindowless } from "./droidSdkWindowsHide";
import { materializeWorkerImages, withOmittedImageHints } from "./workerAttachmentImages";
import { cliSignInTransport } from "./droidSdkCliTransport";
import { withDaexEnvAliases } from "../../../shared/envAliases";

// The SDK starts the agent from this process's env: it carries every ADE_X
// also as DAEX_X (envAliases.ts).
withDaexEnvAliases(process.env);

// Must run before the SDK spawns `droid`; see droidSdkWindowsHide.ts.
ensureDroidSpawnsAreWindowless();

// Session APIs live on the `/node` entrypoint (0.9.x through 0.11); handler payload/result and
// content-block types stay on the browser-safe package root.
type DroidSdkModule = typeof DroidSdkNodeTypes;
type DroidSession = Awaited<ReturnType<DroidSdkModule["createSession"]>>;

let sdkModule: DroidSdkModule | null = null;
let initState: DroidSdkWorkerInit | null = null;
let session: DroidSession | null = null;
/**
 * Set when ADE put THIS session into Spec mode — on create, on the
 * resume-failure fallback, or in applySettings. 0.9.x exposes `exitSpecMode()`,
 * but the SDK still cannot tell ADE's Spec from one the user configured in
 * `~/.factory/settings.json`, so this flag is what authorizes leaving it.
 *
 * Known limit: a session resumed into a fresh worker that a PREVIOUS worker had
 * put into Spec starts with the flag false, and there is no way to read the live
 * mode back. Reaching that case needs a plan session, a worker restart, plan
 * turned off, and no chosen permission mode — and the alternative (assuming Spec
 * on every resume) would exit a mode ADE does not own.
 */
let enteredSpecMode = false;
/** ADE's framing this worker's session was created with, when it created it. */
let sessionSystemPromptAppend: string | null = null;
/**
 * The most recent settings ADE pushed. Re-applied when the source branch is
 * re-opened after a `fork()` retired its handle, so the source is not reset to
 * the worker's original init snapshot.
 */
let latestSettings: DroidSdkSessionSettings | null = null;
/**
 * The efforts ADE has stated to the live session: `main` through
 * `reasoningEffort`, `spec` through `specModeReasoningEffort`. Droid keeps a
 * stated effort until another replaces it, so this is what tells an effort the
 * chat cleared (reset to Droid's default) from one ADE never set (left alone).
 */
let statedEffort: { main: DroidSdkReasoningEffort | null; spec: DroidSdkReasoningEffort | null } = { main: null, spec: null };
/** Droid's model catalog, read once per worker and only to reset a cleared effort. */
let droidModelsPromise: Promise<ReadonlyArray<unknown>> | null = null;
/**
 * Source session id to re-open lazily after a `fork()` retired the live handle
 * and the immediate re-open failed. Keeps the source self-healing instead of
 * leaving the pooled worker with no session.
 */
let pendingResumeSessionId: string | null = null;
const activeAborts = new Set<AbortController>();
let waiterSeq = 0;
const permissionWaiters = new Map<string, (decision: DroidSdkPermissionDecision) => void>();
const askUserWaiters = new Map<string, (response: DroidSdkAskUserResponse) => void>();

/**
 * Serializes session acquisition/lifecycle transitions. Worker IPC dispatches
 * requests independently, so a `send`/`settings_update`/`kill_worker` must not
 * use a handle a concurrent `fork` is about to retire. `cancel` is deliberately
 * not gated — it has to interrupt an in-flight turn — and `dispose` flips
 * `disposed` first so a resume that lands after disposal is closed, not adopted.
 */
let disposed = false;
let sessionOpLock: Promise<unknown> = Promise.resolve();

function withSessionOp<T>(op: () => Promise<T>): Promise<T> {
  const next = sessionOpLock.then(op, op);
  sessionOpLock = next.catch(() => undefined);
  return next;
}

function nextWaiterId(prefix: string): string {
  waiterSeq = (waiterSeq + 1) >>> 0;
  return `${prefix}-${Date.now()}-${waiterSeq}`;
}

function post(message: DroidSdkWorkerResponse): void {
  if (process.send) process.send(message);
}

function postSdkEvent(event: unknown): void {
  post({ type: "sdk_event", event });
}

const CONTEXT_STATS_TIMEOUT_MS = 1_000;
/**
 * Longest a cleared-effort reset waits for Droid's model list. The read runs
 * inside the settings update that starts a send, so an unbounded read could
 * hold the send forever.
 */
const DROID_MODELS_READ_TIMEOUT_MS = 8_000;
const WORKER_SETTINGS_MAX_BYTES = 128 * 1024;
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/u;

async function readBoundedJsonFile(filePath: string): Promise<unknown | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const stat = await handle.stat();
    if (!Number.isFinite(stat.size) || stat.size > WORKER_SETTINGS_MAX_BYTES) return null;
    const buffer = Buffer.alloc(WORKER_SETTINGS_MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      offset += bytesRead;
      if (bytesRead === 0) break;
    }
    if (offset > WORKER_SETTINGS_MAX_BYTES) return null;
    return JSON.parse(buffer.subarray(0, offset).toString("utf8")) as unknown;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readDroidWorkerTokenUsage(workerSessionId: string): Promise<ReturnType<typeof normalizeDroidSdkTokenUsage>> {
  if (!initState || !SAFE_SESSION_ID.test(workerSessionId)) return null;
  const projectSlug = droidProjectSlugForCwd(initState.laneRoot || process.cwd());
  const settingsPath = path.join(
    factoryConfigHome({ env: process.env }),
    "sessions",
    projectSlug,
    `${workerSessionId}.settings.json`,
  );
  return normalizeDroidSdkTokenUsage(await readBoundedJsonFile(settingsPath));
}

/** One bounded `droid.get_context_stats` read; null when absent, slow, or failed. */
async function readContextStats(turnSession: DroidSession): Promise<DroidSdkContextStats | null> {
  const candidate = turnSession as unknown as { getContextStats?: () => Promise<unknown> };
  if (typeof candidate.getContextStats !== "function") return null;
  const raw = await settleWithin(
    Promise.resolve().then(() => candidate.getContextStats!()),
    CONTEXT_STATS_TIMEOUT_MS,
    null,
  );
  return normalizeDroidSdkContextStats(raw);
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const message = error.message.trim();
  return message && message !== "Error" ? message : error.name || "Unknown Droid SDK error";
}

async function getSdk(): Promise<DroidSdkModule> {
  if (!sdkModule) sdkModule = await loadDroidSdk();
  return sdkModule;
}

/**
 * Ensures a live session is present. `DroidSession.fork()` retires the source
 * handle, so after a fork the source branch is re-opened here on demand (or
 * immediately, from `forkSession`) rather than leaving the pooled worker unable
 * to serve the source chat.
 *
 * Worker IPC is dispatched without serialization, so concurrent callers share
 * one in-flight resume; whichever handle resolves first becomes the live
 * session and any later handle is closed rather than leaked.
 */
let pendingResumePromise: Promise<void> | null = null;

async function ensureSession(): Promise<void> {
  if (session) return;
  const resumeId = pendingResumeSessionId;
  const state = initState;
  if (!resumeId || !state) throw new Error("Droid SDK worker is not initialized.");
  if (!pendingResumePromise) {
    pendingResumePromise = (async () => {
      const sdk = await getSdk();
      const resumed = await sdk.resumeSession(resumeId, { ...resumeSessionOptions(state), ...(await cliSignInTransport(sdk, state)) });
      if (disposed || session) {
        // The worker was disposed (or another recovery already adopted a handle)
        // while this resume was in flight; discard it instead of leaking.
        await resumed.close().catch(() => undefined);
        return;
      }
      session = resumed;
      pendingResumeSessionId = null;
      post({
        type: "log",
        level: "info",
        message: "Re-opened the Droid source session after a fork.",
        detail: { sessionId: resumed.id },
      });
    })().finally(() => {
      pendingResumePromise = null;
    });
  }
  await pendingResumePromise;
  if (!session) throw new Error("Droid SDK worker is not initialized.");
}

// Still accepts null: settings cross a process boundary as JSON, so the
// protocol type is a contract with the sender rather than a runtime guarantee.
function coerceReasoning(value: DroidSdkReasoningEffort | null | undefined): DroidSdkNodeTypes.ReasoningEffort | undefined {
  return value?.trim() ? value as DroidSdkNodeTypes.ReasoningEffort : undefined;
}

function loadDroidModels(): Promise<ReadonlyArray<unknown>> {
  if (!droidModelsPromise) {
    const read = (async () => {
      if (!initState) throw new Error("Droid SDK worker is not initialized.");
      const sdk = await getSdk();
      return await sdk.listModels({ execPath: initState.droidPath, cwd: initState.laneRoot, ...(await cliSignInTransport(sdk, initState)) });
    })();
    droidModelsPromise = read;
    // A failed read is retried by the next reset instead of being cached.
    read.catch(() => {
      if (droidModelsPromise === read) droidModelsPromise = null;
    });
  }
  return droidModelsPromise;
}

/**
 * Droid's model list, or a rejection after `DROID_MODELS_READ_TIMEOUT_MS`. A
 * timeout is a reset error like any failed read: the effort stays stated, and
 * the next settings update starts a fresh read.
 */
async function loadDroidModelsWithinDeadline(): Promise<ReadonlyArray<unknown>> {
  const read = loadDroidModels();
  return await rejectAfterDeadline(read, DROID_MODELS_READ_TIMEOUT_MS, () => {
    if (droidModelsPromise === read) droidModelsPromise = null;
    return new Error(`Droid's model list did not load within ${DROID_MODELS_READ_TIMEOUT_MS / 1_000}s.`);
  });
}

/** The effort one update states for `field`; see resolveDroidReasoningEffortUpdate. */
async function planEffortUpdate(
  field: keyof typeof statedEffort,
  requested: DroidSdkReasoningEffort | null | undefined,
  modelId: string,
): Promise<DroidSdkReasoningEffortUpdate> {
  const update = await resolveDroidReasoningEffortUpdate({
    requested,
    stated: statedEffort[field],
    modelId,
    loadModels: loadDroidModelsWithinDeadline,
  });
  if (update.resetError) {
    post({
      type: "log",
      level: "warn",
      message: "Droid kept the reasoning effort the chat cleared: its default could not be read.",
      detail: { modelId, error: update.resetError },
    });
  }
  return update;
}

function sessionOptions(
  sdk: DroidSdkModule,
  init: DroidSdkWorkerInit,
  settings: DroidSdkSessionSettings,
): DroidSdkNodeTypes.CreateSessionOptions {
  const interactionMode = droidInteractionModeValue(sdk.DroidInteractionMode, settings.interactionMode);
  return {
    cwd: init.laneRoot,
    execPath: init.droidPath,
    modelId: settings.modelId,
    // Omitted, not defaulted: both keys are optional in the SDK and each
    // resolves independently from the user's settings.json when absent.
    ...(settings.autonomyLevel ? { autonomyLevel: settings.autonomyLevel as DroidSdkNodeTypes.AutonomyLevel } : {}),
    ...(interactionMode ? { interactionMode } : {}),
    reasoningEffort: coerceReasoning(settings.reasoningEffort),
    specModeModelId: settings.specModeModelId?.trim() || undefined,
    specModeReasoningEffort: coerceReasoning(settings.specModeReasoningEffort),
    ...(init.mcpServers?.length ? { mcpServers: init.mcpServers as DroidSdkNodeTypes.CreateSessionOptions["mcpServers"] } : {}),
    ...(init.systemPromptAppend?.trim()
      ? { systemPrompt: { type: "preset" as const, preset: "droid" as const, append: init.systemPromptAppend } }
      : {}),
    ...(init.disabledToolIds?.length ? { disabledToolIds: init.disabledToolIds } : {}),
    permissionHandler: requestPermission,
    askUserHandler: requestAskUser,
  };
}

function resumeSessionOptions(init: DroidSdkWorkerInit): DroidSdkNodeTypes.ResumeSessionOptions {
  return {
    // 0.9.x `resumeSession` no longer accepts `cwd`: the session's persisted
    // working directory is authoritative, and the spawned CLI runs in this
    // worker's cwd (the lane root) regardless.
    execPath: init.droidPath,
    ...(init.disabledToolIds?.length ? { disabledToolIds: init.disabledToolIds } : {}),
    permissionHandler: requestPermission,
    askUserHandler: requestAskUser,
    ...(init.mcpServers?.length ? { mcpServers: init.mcpServers as DroidSdkNodeTypes.ResumeSessionOptions["mcpServers"] } : {}),
  };
}

// AGI mission proposals (ProposeMission confirmations) carry the orchestrator's
// plan in `details.proposal`, which may be a markdown string or a structured
// object. Render a readable summary so the user approves the mission with full
// context instead of an opaque "propose_mission" prompt.
function renderMissionProposal(proposal: unknown): string {
  if (typeof proposal === "string") return proposal.trim();
  if (proposal && typeof proposal === "object") {
    const record = proposal as Record<string, unknown>;
    const parts = [record.title, record.summary, record.description, record.objective, record.goal]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => value.trim());
    if (parts.length) return parts.join("\n\n");
    try {
      return JSON.stringify(proposal, null, 2);
    } catch {
      return "";
    }
  }
  return "";
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length ? value.trim() : null;
}

/** One call inside a Script confirmation: its tool and the command or file it touches. */
function describeDroidScriptCall(call: unknown): string | null {
  const record = call && typeof call === "object" ? call as Record<string, unknown> : null;
  if (!record) return null;
  const toolName = nonEmptyText(record.toolName) ?? "tool";
  const confirmation = record.confirmation && typeof record.confirmation === "object"
    ? record.confirmation as Record<string, unknown>
    : null;
  const input = record.toolInput && typeof record.toolInput === "object"
    ? record.toolInput as Record<string, unknown>
    : null;
  const target = nonEmptyText(confirmation?.fullCommand)
    ?? nonEmptyText(confirmation?.filePath)
    ?? nonEmptyText(confirmation?.command)
    ?? nonEmptyText(input?.command)
    ?? nonEmptyText(input?.file_path)
    ?? nonEmptyText(input?.path);
  return target ? `${toolName} ${target}` : toolName;
}

const DROID_SCRIPT_CALLS_SHOWN = 6;

/**
 * Title and one-line summary for the confirmations whose details carry no
 * command or file path of their own, so the card says what is being approved:
 * a sandbox block, a Droid Shield flag, or the calls a Script will make.
 */
function summarizeDroidGuardDetails(details: Record<string, unknown> | undefined): { title: string; summary: string } | null {
  const type = nonEmptyText(details?.type);
  if (type === "sandbox_violation") {
    const blockedTool = nonEmptyText(details?.violatingToolName);
    const reason = nonEmptyText(details?.reason);
    const target = nonEmptyText(details?.target);
    const parts = [
      reason,
      target ? `Target: ${target}` : null,
      details?.isOrgDeny === true ? "Your organization's policy blocks this." : null,
    ].filter((part): part is string => Boolean(part));
    return {
      title: blockedTool ? `Sandbox blocked ${blockedTool}` : "Sandbox blocked a tool",
      summary: parts.join(" · ") || "The sandbox blocked this action.",
    };
  }
  if (type === "droid_shield_violation") {
    const reason = nonEmptyText(details?.reason);
    const command = nonEmptyText(details?.command);
    return {
      title: "Droid Shield flagged a command",
      summary: [reason, command].filter((part): part is string => Boolean(part)).join(" · ") || "Droid Shield flagged this command.",
    };
  }
  if (type === "script") {
    const calls = Array.isArray(details?.calls) ? details.calls : [];
    const described = calls.map(describeDroidScriptCall).filter((line): line is string => Boolean(line));
    const shown = described.slice(0, DROID_SCRIPT_CALLS_SHOWN);
    const more = described.length - shown.length;
    const impact = nonEmptyText(details?.impactLevel);
    const count = `${calls.length} tool call${calls.length === 1 ? "" : "s"}`;
    return {
      title: "Run script",
      summary: [
        `Runs ${count}${impact ? ` (${impact} impact)` : ""}`,
        ...shown,
        ...(more > 0 ? [`and ${more} more`] : []),
      ].join(" · "),
    };
  }
  return null;
}

function summarizePermission(params: DroidSdkTypes.RequestPermissionRequestParams): DroidSdkPermissionRequest {
  const toolUses = Array.isArray(params.toolUses) ? params.toolUses : [];
  const first = toolUses[0];
  const toolUse = first?.toolUse;
  const details = first?.details as Record<string, unknown> | undefined;
  const detailType = typeof details?.type === "string" ? details.type : "";
  const optionList = (params.options ?? []).map((option) => ({
    label: option.label,
    value: String(option.value),
  }));
  const toolUseIdList = toolUses
    .map((entry) => entry.toolUse?.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  // Mission-proposal confirmation: surface the actual plan.
  if (detailType === "propose_mission") {
    const proposalText = renderMissionProposal(details?.proposal);
    const truncated = proposalText.length > 2000 ? `${proposalText.slice(0, 2000)}…` : proposalText;
    return {
      id: toolUse?.id ?? `droid-mission-${Date.now()}`,
      title: typeof details?.title === "string" && details.title.trim().length
        ? details.title.trim()
        : "Droid mission proposal",
      summary: truncated || "Droid proposed a mission. Approve to let it decompose the work and run worker subagents.",
      toolName: "propose_mission",
      toolInput: details?.proposal,
      toolUseIds: toolUseIdList,
      options: optionList,
      raw: params,
    };
  }

  // Start-mission-run confirmation: explain what approving begins.
  if (detailType === "start_mission_run") {
    const running = typeof details?.runningMissionCount === "number" ? details.runningMissionCount : 0;
    return {
      id: toolUse?.id ?? `droid-mission-run-${Date.now()}`,
      title: "Start mission run",
      summary: running > 0
        ? `Begin executing the approved mission (${running} mission${running === 1 ? "" : "s"} already running).`
        : "Begin executing the approved mission.",
      toolName: "start_mission_run",
      toolInput: details,
      toolUseIds: toolUseIdList,
      options: optionList,
      raw: params,
    };
  }

  const toolName = typeof toolUse?.name === "string" && toolUse.name.trim().length
    ? toolUse.name.trim()
    : detailType.length
      ? detailType
      : "tool";
  const guard = summarizeDroidGuardDetails(details);
  const title = guard?.title
    ?? (typeof details?.title === "string" && details.title.trim().length
      ? details.title.trim()
      : toolName);
  const summary = guard?.summary
    ?? (typeof details?.fullCommand === "string" && details.fullCommand.trim().length
      ? details.fullCommand.trim()
      : typeof details?.filePath === "string" && details.filePath.trim().length
        ? details.filePath.trim()
        : title);
  return {
    id: toolUse?.id ?? `droid-permission-${Date.now()}`,
    title,
    summary,
    toolName,
    toolInput: toolUse?.input,
    toolUseIds: toolUseIdList,
    options: optionList,
    raw: params,
  };
}

async function requestPermission(
  params: DroidSdkTypes.RequestPermissionRequestParams,
): Promise<DroidSdkTypes.RequestPermissionHandlerResult> {
  const request = summarizePermission(params);
  const waiterId = nextWaiterId("droid-permission");
  const requestWithId = { ...request, id: waiterId };
  const decision = await new Promise<DroidSdkPermissionDecision>((resolve) => {
    permissionWaiters.set(waiterId, resolve);
    post({ type: "permission_request", requestId: waiterId, request: requestWithId });
  });
  permissionWaiters.delete(waiterId);
  const comment = decision.comment?.trim();
  if (decision.selectedOption === "proceed_edit") {
    const editedSpecContent = droidEditedSpecContentForRequest(params.toolUses);
    if (editedSpecContent != null) {
      return {
        selectedOption: "proceed_edit",
        ...(comment ? { comment } : {}),
        editedSpecContent,
      } as DroidSdkTypes.RequestPermissionHandlerResult;
    }
    return {
      selectedOption: "cancel",
      comment: comment ?? "DAEX has no plan editor for this confirmation; the request was cancelled.",
    } as DroidSdkTypes.RequestPermissionHandlerResult;
  }
  return {
    selectedOption: decision.selectedOption as DroidSdkTypes.RequestPermissionSelection,
    ...(comment ? { comment } : {}),
  } as DroidSdkTypes.RequestPermissionHandlerResult;
}

async function requestAskUser(params: DroidSdkTypes.AskUserRequestParams): Promise<DroidSdkTypes.AskUserResult> {
  const request = summarizeDroidAskUser(params);
  const waiterId = nextWaiterId("droid-ask-user");
  const requestWithId = { ...request, id: waiterId };
  const response = await new Promise<DroidSdkAskUserResponse>((resolve) => {
    askUserWaiters.set(waiterId, resolve);
    post({ type: "ask_user_request", requestId: waiterId, request: requestWithId });
  });
  askUserWaiters.delete(waiterId);
  return response as DroidSdkTypes.AskUserResult;
}

/**
 * An effort ADE stated to the session and has not reset yet, for the pool to
 * hand to the chat's next worker. A reset that failed keeps it here.
 */
function statedReasoningEffort(): DroidSdkReasoningEffort | null {
  return statedEffort.main ?? statedEffort.spec;
}

/**
 * The model Droid resolved for this session.
 *
 * `DroidSession` in @factory/droid-sdk 0.9.x through 0.11 exposes the live settings through
 * `session.settings` (and the session id through `session.id`); the old
 * `initResult.currentModelId`/`initResult.availableModels` surface is gone. The
 * model *list* is discovered separately via the CLI (`droidModelsDiscovery`), so
 * `availableModels` is intentionally empty here.
 */
function buildReady(): DroidSdkReady {
  if (!session) throw new Error("Droid SDK worker is not initialized.");
  // `modelId` is required on the SDK's `SessionSettings`.
  const modelId = session.settings.modelId.trim();
  return {
    sessionId: session.id,
    currentModelId: modelId.length ? modelId : null,
    availableModels: [],
    statedReasoningEffort: statedReasoningEffort(),
    systemPromptAppend: sessionSystemPromptAppend,
  };
}

/**
 * DroidSession exposes MCP enumeration publicly, but @factory/droid-sdk 0.11.x
 * still exposes the per-tool enable switch (`toggleMcpTool`) only on its
 * low-level client. Keep the private-field bridge in one place and fail closed
 * if a future SDK removes it.
 *
 * `DroidClient.toggleMcpTool(serverName, toolName, enabled)` is positional, and
 * Droid's refusal comes back as a response `error`, not a throw. Verified
 * against SDK 0.11.0 and droid 1.23.0: an object argument was refused with
 * -32602 and left the tool enabled.
 */
async function disableUnmanagedMcpTools(): Promise<void> {
  const allowedServerNames = initState?.allowedMcpServerNames;
  if (!session || !allowedServerNames) return;
  // `listMcpTools()` returns `McpToolInfo[]` directly (0.2 wrapped it in
  // `{ tools }`).
  const listed = await session.listMcpTools();
  if (!Array.isArray(listed)) {
    throw new Error("Droid did not return a valid MCP tool list for the strict MCP sweep.");
  }
  const toDisable = droidMcpToolsToDisable(listed, allowedServerNames);
  if (!toDisable.length) return;
  const client = (session as unknown as {
    _client?: {
      toggleMcpTool?: (serverName: string, toolName: string, enabled: boolean) => Promise<unknown>;
    };
  })._client;
  if (!client || typeof client.toggleMcpTool !== "function") {
    throw new Error("This Droid SDK build does not expose session-scoped toggleMcpTool.");
  }
  for (const tool of toDisable) {
    const response = await client.toggleMcpTool(tool.serverName, tool.toolName, false);
    const refusal = (response as { error?: { message?: unknown } } | null)?.error;
    if (refusal) {
      const reason = typeof refusal.message === "string" && refusal.message.trim() ? `: ${refusal.message.trim()}` : ".";
      throw new Error(`Droid did not turn off the MCP tool ${tool.serverName}/${tool.toolName}${reason}`);
    }
  }
  post({
    type: "log",
    level: "debug",
    message: "Disabled unmanaged Droid MCP tools.",
    detail: { disabledCount: toDisable.length },
  });
}

async function applySettings(settings: DroidSdkSessionSettings): Promise<void> {
  await ensureSession();
  if (!session) throw new Error("Droid SDK worker is not initialized.");
  latestSettings = settings;
  const sdk = await getSdk();
  await disableUnmanagedMcpTools();
  if (settings.interactionMode === "spec") {
    const specModeModelId = settings.specModeModelId?.trim() || settings.modelId;
    const specEffort = await planEffortUpdate(
      "spec",
      settings.specModeReasoningEffort ?? settings.reasoningEffort,
      specModeModelId,
    );
    await session.enterSpecMode({
      specModeModelId,
      specModeReasoningEffort: coerceReasoning(specEffort.effort),
    });
    statedEffort.spec = specEffort.stated;
    enteredSpecMode = true;
    return;
  }
  // Omitting the mode leaves Droid's own setting alone, which is the point.
  // 0.9.x exposes `exitSpecMode()`, so a Spec ADE itself entered is left
  // explicitly instead of restating Auto over whatever the user configured.
  const statedInteractionMode = droidInteractionModeValue(sdk.DroidInteractionMode, settings.interactionMode);
  if (enteredSpecMode && !statedInteractionMode) {
    // Clear the flag only on success so a failed exit is retried by the next
    // settings push instead of leaving ADE believing the session left Spec.
    try {
      await session.exitSpecMode();
      enteredSpecMode = false;
    } catch (error) {
      post({
        type: "log",
        level: "warn",
        message: "Droid exitSpecMode failed; leaving the session in its current mode.",
        detail: { error: errorMessage(error) },
      });
    }
  } else if (statedInteractionMode) {
    enteredSpecMode = false;
  }
  const effort = await planEffortUpdate("main", settings.reasoningEffort, settings.modelId);
  await session.updateSettings({
    modelId: settings.modelId,
    ...(settings.autonomyLevel ? { autonomyLevel: settings.autonomyLevel as DroidSdkNodeTypes.AutonomyLevel } : {}),
    ...(statedInteractionMode ? { interactionMode: statedInteractionMode } : {}),
    reasoningEffort: coerceReasoning(effort.effort),
  });
  statedEffort.main = effort.stated;
}

/** What a new session was created with: exactly the efforts its options stated. */
function recordCreatedSessionEfforts(settings: DroidSdkSessionSettings): void {
  statedEffort = {
    main: coerceReasoning(settings.reasoningEffort) ?? null,
    spec: coerceReasoning(settings.specModeReasoningEffort) ?? null,
  };
}

async function initWorker(init: DroidSdkWorkerInit): Promise<DroidSdkReady> {
  initState = init;
  enteredSpecMode = false;
  disposed = false;
  latestSettings = init.settings;
  pendingResumeSessionId = null;
  // A resumed session keeps the system prompt it was created with, which this
  // worker cannot see; only a session it creates is known to carry ADE's.
  sessionSystemPromptAppend = null;
  const sdk = await getSdk();
  const resumeId = init.resumeSessionId?.trim();
  // A resumed session still carries whatever an earlier worker stated.
  const inherited = resumeId ? coerceReasoning(init.statedReasoningEffort) ?? null : null;
  statedEffort = { main: inherited, spec: inherited };
  if (resumeId) {
    try {
      // 0.9.x `resumeSession` no longer accepts `cwd`: the session's persisted
      // working directory is authoritative, and the spawned CLI runs in this
      // worker's cwd (the lane root) regardless.
      session = await sdk.resumeSession(resumeId, { ...resumeSessionOptions(init), ...(await cliSignInTransport(sdk, init)) });
      // Deliberately NOT seeded from the mode Droid reports here. That reading
      // cannot tell a Spec this ADE entered from one the user configured in
      // ~/.factory/settings.json, and exiting the latter would be exactly the
      // override this branch removes. applySettings below sets the flag when ADE
      // itself restates Spec, which covers every resume ADE drives.
      await applySettings(init.settings);
    } catch (error) {
      post({
        type: "log",
        level: "warn",
        message: "Droid SDK resume failed; creating a new session.",
        detail: { resumeSessionId: resumeId, error: errorMessage(error) },
      });
      session = await sdk.createSession({ ...sessionOptions(sdk, init, init.settings), ...(await cliSignInTransport(sdk, init)) });
      sessionSystemPromptAppend = init.systemPromptAppend?.trim() ? init.systemPromptAppend : null;
      enteredSpecMode = init.settings.interactionMode === "spec";
      recordCreatedSessionEfforts(init.settings);
    }
  } else {
    session = await sdk.createSession({ ...sessionOptions(sdk, init, init.settings), ...(await cliSignInTransport(sdk, init)) });
    sessionSystemPromptAppend = init.systemPromptAppend?.trim() ? init.systemPromptAppend : null;
    enteredSpecMode = init.settings.interactionMode === "spec";
    recordCreatedSessionEfforts(init.settings);
  }
  await disableUnmanagedMcpTools();
  const ready = buildReady();
  post({ type: "ready", ready });
  return ready;
}

async function sendPrompt(payload: DroidSdkWorkerRequest & { type: "send" }): Promise<DroidSdkRunResult> {
  if (!initState) throw new Error("Droid SDK worker is not initialized.");
  // Registered before the settings step, so a Stop during that step (an
  // effort reset can wait on Droid's model list) ends the send at once.
  const controller = new AbortController();
  activeAborts.add(controller);
  try {
    // Acquire/refresh the session under the lifecycle gate; the long stream
    // itself runs outside it so `cancel` can still interrupt the turn.
    const settings = withSessionOp(() => applySettings(payload.payload.settings));
    // A Stop can leave the step running under the gate; its failure then
    // belongs to no send.
    settings.catch(() => undefined);
    if (await abortedBefore(settings, controller.signal)) {
      return {
        sessionId: session?.id ?? "",
        success: false,
        statedReasoningEffort: statedReasoningEffort(),
      };
    }
    if (!session) throw new Error("Droid SDK worker is not initialized.");
    const { images: materialized, omittedHints } = await materializeWorkerImages(payload.payload.images, {
      label: "Droid SDK",
    });
    const images = materialized.map((image) => {
      if (!("data" in image)) {
        throw new Error("Droid SDK image URLs are not supported.");
      }
      return {
        type: "base64" as const,
        data: image.data,
        mediaType: image.mimeType as DroidSdkTypes.Base64ImageSource["mediaType"],
      };
    });
    // `includePartialMessages` is required to keep receiving assistant/thinking
    // text deltas, `tool_progress`, `working_state_changed`, `token_usage_update`,
    // and the mission events — the default 0.9.x stream yields only complete
    // messages. The terminal event is `result` (0.2's `turn_complete` is gone).
    // The literal `true` selects the `DroidStreamEvent` overload, so `event` is
    // discriminated and needs no casts.
    const streamOptions: {
      images?: DroidSdkTypes.Base64ImageSource[];
      abortSignal: AbortSignal;
      includePartialMessages: true;
    } = {
      abortSignal: controller.signal,
      includePartialMessages: true,
      ...(images.length ? { images } : {}),
    };
    const turnSession = session;
    watchBackgroundProcesses();
    // Droid's id for this prompt (its first `user` message), the point a
    // rewind restores to.
    let promptMessageId: string | null = null;
    const outcome = await consumeDroidSdkTurnStream({
      stream: turnSession.stream(withOmittedImageHints(payload.payload.promptText, omittedHints), streamOptions),
      postSdkEvent: (event) => {
        if (!promptMessageId) {
          const record = event as { type?: unknown; message?: { id?: unknown } } | null;
          if (record?.type === "user" && typeof record.message?.id === "string" && record.message.id.trim()) {
            promptMessageId = record.message.id.trim();
          }
        }
        postSdkEvent(event);
      },
      readContextStats: () => readContextStats(turnSession),
      readWorkerTokenUsage: readDroidWorkerTokenUsage,
      turnId: payload.payload.turnId ?? null,
    });
    const { tokenUsage, firstError } = outcome;
    const liveSettings = (session as unknown as { settings?: { modelId?: unknown } }).settings;
    const modelId = typeof liveSettings?.modelId === "string" && liveSettings.modelId.trim().length
      ? liveSettings.modelId
      : undefined;
    return {
      sessionId: session.id,
      tokenUsage,
      success: firstError == null && outcome.resultSuccess,
      ...(modelId ? { modelId } : {}),
      ...(firstError ? { error: firstError } : {}),
      statedReasoningEffort: statedReasoningEffort(),
      promptMessageId,
    };
  } finally {
    activeAborts.delete(controller);
  }
}

// Terminate a single AGI mission worker. killWorkerSession lives only on the
// low-level DroidClient — DroidSession (what createSession/resumeSession return)
// exposes no public getter through @factory/droid-sdk 0.11 — so reach the underlying
// client via its (TS-private, runtime-present) `_client` field.
async function killWorker(workerSessionId: string): Promise<void> {
  return withSessionOp(() => killWorkerLocked(workerSessionId));
}

async function killWorkerLocked(workerSessionId: string): Promise<void> {
  await ensureSession();
  if (!session) throw new Error("Droid SDK worker is not initialized.");
  const id = workerSessionId?.trim();
  if (!id) return;
  const client = (session as unknown as {
    _client?: { killWorkerSession?: (params: { workerSessionId: string }) => Promise<unknown> };
  })._client;
  if (!client || typeof client.killWorkerSession !== "function") {
    throw new Error("This Droid SDK build does not expose killWorkerSession.");
  }
  await client.killWorkerSession({ workerSessionId: id });
}

/** The low-level client of the live session, for calls `DroidSession` does not expose (0.11). */
function sessionClient<T extends string>(name: T): Record<T, (...args: unknown[]) => Promise<unknown>> {
  const client = (session as unknown as { _client?: Record<string, unknown> } | null)?._client;
  if (!client || typeof client[name] !== "function") {
    throw new Error(`This Droid SDK build does not expose ${name}.`);
  }
  return client as Record<T, (...args: unknown[]) => Promise<unknown>>;
}

/** A Droid answer that came back as a response `error` instead of a throw. */
function throwOnRefusal(response: unknown, what: string): void {
  const refusal = (response as { error?: { message?: unknown } } | null)?.error;
  if (!refusal) return;
  const reason = typeof refusal.message === "string" && refusal.message.trim() ? `: ${refusal.message.trim()}` : ".";
  throw new Error(`Droid refused ${what}${reason}`);
}

/**
 * The background processes the live session reports, from its
 * `background_processes_changed` snapshots (droid-sdk 0.11). Watched from the
 * first send on each session handle; a new handle (resume, compact, rewind)
 * starts a new watch.
 */
const backgroundProcessIds = new Set<string>();
let watchedSession: DroidSession | null = null;
let stopWatchingBackground: (() => void) | null = null;

function watchBackgroundProcesses(): void {
  if (!session || watchedSession === session) return;
  stopWatchingBackground?.();
  backgroundProcessIds.clear();
  watchedSession = session;
  stopWatchingBackground = session.onNotification((raw) => {
    const params = (raw as { params?: { notification?: { processes?: unknown } } }).params;
    const processes = Array.isArray(params?.notification?.processes) ? params.notification.processes : [];
    backgroundProcessIds.clear();
    for (const entry of processes) {
      const id = (entry as { id?: unknown } | null)?.id;
      if (typeof id === "string" && id.trim()) backgroundProcessIds.add(id.trim());
    }
  }, { type: "background_processes_changed" });
}

/** Stop's "background" choice: kill each process the session last reported. */
async function killBackgroundProcesses(): Promise<{ killed: number }> {
  if (!session || !backgroundProcessIds.size) return { killed: 0 };
  const client = sessionClient("killBackgroundProcess");
  let killed = 0;
  for (const id of [...backgroundProcessIds]) {
    try {
      const response = await client.killBackgroundProcess(id);
      throwOnRefusal(response, `to stop background process ${id}`);
      if ((response as { result?: { killed?: unknown } } | null)?.result?.killed === true) killed += 1;
      backgroundProcessIds.delete(id);
    } catch (error) {
      post({ type: "log", level: "warn", message: "Droid background process stop failed.", detail: { id, error: errorMessage(error) } });
    }
  }
  return { killed };
}

/**
 * A message into the running loop. Droid's daemon folds a message added
 * while it streams into the turn ("steering"); `end_of_loop` would queue it
 * after the loop instead. Only while a send runs: an idle session would start
 * a turn no stream reads.
 */
async function steerRunningTurn(text: string): Promise<{ delivered: boolean }> {
  if (!session || activeAborts.size === 0) return { delivered: false };
  const client = sessionClient("addUserMessage");
  const response = await client.addUserMessage({ text, queuePlacement: "end_of_turn" });
  throwOnRefusal(response, "the mid-turn message");
  return { delivered: true };
}

/** Compaction: Droid's summary moves the conversation to a new session. */
async function compactSessionLocked(customInstructions: string | undefined): Promise<DroidSdkSessionReplaced> {
  await ensureSession();
  if (!session || !initState) throw new Error("Droid SDK worker is not initialized.");
  const outcome = await session.compact(customInstructions?.trim() ? { customInstructions: customInstructions.trim() } : undefined);
  const next = outcome.session;
  const newSessionId = typeof next?.id === "string" ? next.id.trim() : "";
  if (!newSessionId) throw new Error("Droid compaction returned no session.");
  session = next;
  await applySettings(latestSettings ?? initState.settings);
  return { newSessionId, removedCount: outcome.removedCount };
}

/**
 * Rewind to before one of Droid's messages: its file snapshots restored, the
 * files it created deleted, and the conversation forked from that point. A
 * dry run reads `getRewindInfo` only.
 */
async function rewindSessionLocked(messageId: string, dryRun: boolean): Promise<DroidSdkRewindPreview | DroidSdkSessionReplaced> {
  await ensureSession();
  if (!session || !initState) throw new Error("Droid SDK worker is not initialized.");
  const id = messageId.trim();
  if (!id) throw new Error("A Droid message id is required to rewind.");
  const info = await session.getRewindInfo({ messageId: id });
  if (dryRun) {
    return {
      restoreFiles: info.availableFiles.map((file) => file.filePath),
      deleteFiles: info.createdFiles.map((file) => file.filePath),
      evictedFiles: info.evictedFiles.map((file) => ({ path: file.filePath, reason: file.reason })),
    };
  }
  const outcome = await session.rewind({
    messageId: id,
    filesToRestore: info.availableFiles,
    filesToDelete: info.createdFiles,
    forkTitle: "Rewind",
  });
  const next = outcome.session;
  const newSessionId = typeof next?.id === "string" ? next.id.trim() : "";
  if (!newSessionId) throw new Error("Droid rewind returned no session.");
  session = next;
  await applySettings(latestSettings ?? initState.settings);
  return {
    newSessionId,
    restoredFiles: info.availableFiles.map((file) => file.filePath),
    deletedFiles: info.createdFiles.map((file) => file.filePath),
    failedCount: outcome.failedRestoreCount + outcome.failedDeleteCount,
  };
}

async function forkSession(): Promise<{ newSessionId: string }> {
  return withSessionOp(forkSessionLocked);
}

async function forkSessionLocked(): Promise<{ newSessionId: string }> {
  await ensureSession();
  if (!session || !initState) throw new Error("Droid SDK worker is not initialized.");
  const sdk = await getSdk();
  const sourceSessionId = session.id;
  // 0.9.x `fork()` returns the forked session and retires the source handle —
  // any later use of the source throws `SessionReplacedError`. ADE keeps the
  // source chat open after a fork, so once the fork id is captured, close the
  // fork handle and re-open the original branch to keep the source usable. The
  // new chat resumes the fork id in its own worker.
  const forked = await session.fork();
  const newSessionId = typeof forked?.id === "string" ? forked.id.trim() : "";
  await forked.close().catch(() => undefined);
  if (!newSessionId) {
    // The SDK may already have retired the source handle even if it gave us an
    // unusable fork result. Let the next request reopen the source rather than
    // leaving this worker stuck on a replaced session.
    session = null;
    pendingResumeSessionId = sourceSessionId;
    throw new Error("Droid fork returned no session id.");
  }
  let resumed: DroidSession | null = null;
  try {
    resumed = await sdk.resumeSession(sourceSessionId, { ...resumeSessionOptions(initState), ...(await cliSignInTransport(sdk, initState)) });
    session = resumed;
    // Re-apply the LATEST settings, not the worker's init snapshot: the source
    // may have changed model, left Spec, or stopped stating a mode since then.
    await applySettings(latestSettings ?? initState.settings);
  } catch (error) {
    // Close a handle that never became the live session so a lazy retry does not
    // leak a process; the source re-opens on the next request.
    if (resumed) await resumed.close().catch(() => undefined);
    // `fork()` retired the source handle. Retry the re-open lazily on the next
    // source request so the pooled worker self-heals instead of failing every
    // later turn with "not initialized".
    session = null;
    pendingResumeSessionId = sourceSessionId;
    post({
      type: "log",
      level: "warn",
      message: "Droid fork succeeded but the source session re-open failed; it retries on next use.",
      detail: { sourceSessionId, error: errorMessage(error) },
    });
  }
  return { newSessionId };
}

async function cancelRun(): Promise<void> {
  for (const [, resolve] of permissionWaiters) resolve({ selectedOption: "cancel" });
  permissionWaiters.clear();
  for (const [, resolve] of askUserWaiters) resolve({ cancelled: true, answers: [] });
  askUserWaiters.clear();
  for (const controller of activeAborts) controller.abort();
  activeAborts.clear();
  await session?.interrupt().catch(() => undefined);
}

async function dispose(): Promise<void> {
  disposed = true;
  await cancelRun().catch(() => undefined);
  await session?.close().catch(() => undefined);
  session = null;
  stopWatchingBackground?.();
  stopWatchingBackground = null;
  watchedSession = null;
  backgroundProcessIds.clear();
  enteredSpecMode = false;
  latestSettings = null;
  statedEffort = { main: null, spec: null };
  droidModelsPromise = null;
  pendingResumeSessionId = null;
  initState = null;
}

async function dispatch(req: DroidSdkWorkerRequest): Promise<unknown> {
  switch (req.type) {
    case "init":
      return initWorker(req.payload);
    case "send":
      return sendPrompt(req);
    case "settings_update":
      await withSessionOp(() => applySettings(req.payload));
      return buildReady();
    case "cancel":
      await cancelRun();
      return {};
    case "kill_worker":
      await killWorker(req.payload.workerSessionId);
      return {};
    case "fork_session":
      return await forkSession();
    // Not under the session gate: a send holds the session through its
    // stream, and these act on that running turn.
    case "kill_background":
      return await killBackgroundProcesses();
    case "steer":
      return await steerRunningTurn(req.payload.text);
    case "compact":
      return await withSessionOp(() => compactSessionLocked(req.payload.customInstructions));
    case "rewind":
      return await withSessionOp(() => rewindSessionLocked(req.payload.messageId, req.payload.dryRun));
    case "dispose":
      await dispose();
      return {};
    case "permission_response": {
      permissionWaiters.get(req.requestId)?.(req.payload);
      return {};
    }
    case "ask_user_response": {
      askUserWaiters.get(req.requestId)?.(req.payload);
      return {};
    }
    default:
      throw new Error(`Unsupported Droid SDK worker request ${(req as { type?: string }).type}`);
  }
}

process.on("message", (raw: unknown) => {
  const req = raw as DroidSdkWorkerRequest;
  if (!req || typeof req !== "object" || typeof req.requestId !== "string") return;
  void dispatch(req)
    .then((result) => {
      post({ type: "response", requestId: req.requestId, ok: true, result });
    })
    .catch((error) => {
      post({ type: "response", requestId: req.requestId, ok: false, error: errorMessage(error) });
    });
});

process.once("disconnect", () => {
  void dispose().finally(() => process.exit(0));
});
