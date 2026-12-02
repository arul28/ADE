import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type * as CursorSdkModuleTypes from "@cursor/sdk";
import type { AgentOptions, ModelSelection, SDKConnectionState, SDKModel, SendOptions } from "@cursor/sdk";
import type {
  CursorSdkAgentMode,
  CursorSdkCloudArtifactDescriptor,
  CursorSdkCloudArtifactDownloadResult,
  CursorSdkErrorDetail,
  CursorSdkCloudFollowupPayload,
  CursorSdkCloudRunStartedResult,
  CursorSdkCloudSendStreamPayload,
  CursorSdkHookDecision,
  CursorSdkHookRequest,
  CursorSdkModelParameterValue,
  CursorSdkPermissionPolicy,
  CursorSdkSendPrompt,
  CursorSdkSteerOutcome,
  CursorSdkUserImage,
  CursorSdkWorkerInit,
  CursorSdkWorkerRequest,
  CursorSdkWorkerResponse,
} from "./cursorSdkProtocol";
import {
  CURSOR_SDK_COMPACT_SKIPPED_KEY,
  CURSOR_SDK_INLINE_MCP_OMITTED_EVENT,
  CURSOR_SDK_SHELL_OUTPUT_EVENT,
  type CursorSdkCompactSkipped,
  type CursorSdkInlineMcpOmittedWireEvent,
  type CursorSdkShellOutputWireEvent,
  cursorSdkOmittedInlineMcpPromptNote,
  sendCursorSdkSkippingBlockedInlineMcp,
  type CursorSdkGoalReading,
  cursorSdkGoalFromCheckpoint,
  isCursorSdkBusyErrorText,
  isCursorSdkNothingToSummarizeText,
  CURSOR_SDK_TURN_TELEMETRY_KEY,
  CURSOR_SDK_USAGE_UNAVAILABLE,
  isCursorSdkBackoffErrorText,
  isCursorSdkFeatureUnavailableText,
  isCursorSdkInlineMcpBlockedText,
  isCursorSdkTransportErrorText,
} from "./cursorSdkProtocol";
import { materializeWorkerImages, withOmittedImageHints } from "./workerAttachmentImages";
import {
  cursorSdkResultWithStreamFailure,
  readCursorSdkRunFailureDetail,
  sdkErrorCode,
  sdkErrorDetail,
} from "./cursorSdkErrors";
import {
  allowCursorHook,
  buildCursorSdkLocalRunOptions,
  cursorSdkLocalAgentMode,
  cursorSdkSettingSources,
  denyCursorHook,
  evaluateCursorSdkHook,
  summarizeCursorHook,
} from "./cursorSdkPolicy";
import { ensureCursorSdkUserHook } from "./cursorSdkHooks";
import { createCursorSdkShellOutputBuffer } from "./cursorSdkShellOutput";
import {
  createCursorSdkRunTelemetry,
  cursorPreCompactHookEnabled,
  isCursorPreCompactHookPayload,
  parseCursorPreCompactHookPayload,
} from "./cursorSdkTelemetry";
import { loadCursorSdk } from "../ai/cursorSdkLoader";
import { buildCursorCloudCreateCloudExtras } from "./cursorCloudCreateOptions";
import {
  CURSOR_SDK_OWNER_POLL_MS,
  createCursorSdkWorkerExit,
  cursorSdkOwnerStillOwns,
  ensureCursorSdkWorkerCommandsAreWindowless,
  ignoreCursorSdkWorkerPipeErrors,
  readCursorSdkOwnerPid,
  sendToCursorSdkParent,
} from "./cursorSdkWorkerGuards";
import {
  processIsAlive,
  startParentDeathWatchdog,
} from "../../../../../ade-cli/src/services/runtime/parentDeathWatchdog";
import { BRAND } from "../../../shared/brand";
import { withDaexEnvAliases } from "../../../shared/envAliases";

// The SDK starts the agent from this process's env: it carries every ADE_X
// also as DAEX_X (envAliases.ts).
withDaexEnvAliases(process.env);

ensureCursorSdkWorkerCommandsAreWindowless();

type CursorSdkModule = typeof CursorSdkModuleTypes;
type SdkAgent = Awaited<ReturnType<CursorSdkModule["Agent"]["create"]>>;
type SdkRun = Awaited<ReturnType<SdkAgent["send"]>>;
type SdkRunResult = Awaited<ReturnType<SdkRun["wait"]>>;
type CursorSdkRunStoreLike = Parameters<typeof readCursorSdkRunFailureDetail>[0]["store"];
type CursorSdkLocalPlatform = Awaited<ReturnType<CursorSdkModule["createAgentPlatform"]>>;
type CursorSdkPlatformOptions = Parameters<CursorSdkModule["createAgentPlatform"]>[0];
type AgentOptionsWithAdeMode = AgentOptions & {
  mode?: CursorSdkAgentMode;
  local?: NonNullable<AgentOptions["local"]> & {
    enableAgentRetries?: boolean;
  };
};
type SendOptionsWithAdeMode = SendOptions & {
  mode?: CursorSdkAgentMode;
};

let sdkModule: CursorSdkModule | null = null;
let initState: CursorSdkWorkerInit | null = null;
let agent: SdkAgent | null = null;
let currentRun: SdkRun | null = null;
let localAgentPlatform: CursorSdkLocalPlatform | null = null;
let localAgentStore: CursorSdkRunStoreLike | null = null;
let hookServer: net.Server | null = null;
const hookWaiters = new Map<string, (decision: CursorSdkHookDecision) => void>();
const cloudRuns = new Map<string, { run: SdkRun; agentId: string }>();
let cloudModelsCache: { at: number; keyHash: string; models: SDKModel[] } | null = null;
const CLOUD_MODEL_VALIDATION_TTL_MS = 120_000;
const activeRequests = new Map<string, CursorSdkWorkerRequest["type"]>();
const reportedRequests = new Set<string>();
let unhandledExitScheduled = false;
let lastLocalPermissionFingerprint: string | null = null;
/**
 * Whether the current local agent has already been given a prompt.
 *
 * A `resetConversation` send only has to replace the agent when there is a
 * conversation to leave behind. The agent `init` just created is already empty,
 * so the first one-shot on a fresh worker skips the close/create round trip.
 */
let localAgentPrompted = false;
/**
 * Inline MCP servers this worker's Cursor team policy blocked. Kept once a
 * turn started without them, so later turns leave them out up front.
 */
const blockedInlineMcpServers = new Set<string>();
/** The local agent last told which inline MCP servers were left out. */
let omittedInlineMcpNoteAgentId: string | null = null;
/** Compaction and account facts for the local run in flight. */
const runTelemetry = createCursorSdkRunTelemetry();
/**
 * `Cursor.me()` for this worker's login: started once, on the first local send,
 * and never awaited by a turn. A turn that ends first carries no email.
 */
let accountEmailLookupStarted = false;
let accountEmail: string | null = null;
/** Each policy update rewrites the hooks, so a failed `preCompact` write is logged once per worker. */
let preCompactInstallErrorLogged = false;

/** Install the tool gate and, when enabled, the `preCompact` reporter; the reporter never blocks the gate. */
function installCursorUserHook(init: CursorSdkWorkerInit): ReturnType<typeof ensureCursorSdkUserHook> {
  const hook = ensureCursorSdkUserHook({
    userHomeDir: init.userHomeDir,
    preCompact: cursorPreCompactHookEnabled(init),
  });
  if (hook.preCompactError && !preCompactInstallErrorLogged) {
    preCompactInstallErrorLogged = true;
    post({
      type: "log",
      level: "warn",
      message: `${BRAND.NAME} could not write the Cursor preCompact hook scripts. The tool gate is installed; ${BRAND.NAME} records no Cursor compactions.`,
      detail: { hookPath: hook.hooksPath, error: hook.preCompactError },
    });
  }
  return hook;
}

function asCursorSdkRunStoreLike(store: unknown): CursorSdkRunStoreLike | null {
  return store && typeof store === "object" ? store as CursorSdkRunStoreLike : null;
}

function post(message: CursorSdkWorkerResponse): void {
  sendToCursorSdkParent(process, message);
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const message = error.message.trim();
  const detailEntries: string[] = [];
  const record = error as Error & {
    code?: unknown;
    status?: unknown;
    operation?: unknown;
    endpoint?: unknown;
    requestId?: unknown;
    toJSON?: () => unknown;
  };
  let jsonRecord: Record<string, unknown> | null = null;
  if (typeof record.toJSON === "function") {
    try {
      const json = record.toJSON();
      if (json && typeof json === "object" && !Array.isArray(json)) {
        jsonRecord = json as Record<string, unknown>;
      }
    } catch {
      jsonRecord = null;
    }
  }
  for (const key of ["code", "status", "operation", "endpoint", "requestId"] as const) {
    const value = record[key] ?? jsonRecord?.[key];
    if (value !== undefined && value !== null && String(value).trim().length) {
      detailEntries.push(`${key}=${String(value)}`);
    }
  }
  const primary = message && message !== "Error"
    ? message
    : error.name && error.name !== "Error"
      ? error.name
      : "Unknown Cursor SDK error";
  return detailEntries.length ? `${primary} (${detailEntries.join(", ")})` : primary;
}

function errorCode(error: unknown): string | undefined {
  return sdkErrorCode(error);
}

function isAgentBusyError(error: unknown): boolean {
  const code = errorCode(error)?.toLowerCase();
  const record = error && typeof error === "object" ? error as Record<string, unknown> : null;
  const status = typeof record?.status === "number"
    ? record.status
    : typeof record?.statusCode === "number"
      ? record.statusCode
      : undefined;
  const BusyCtor = sdkModule?.AgentBusyError;
  return (BusyCtor != null && error instanceof BusyCtor)
    || code === "agent_busy"
    || status === 409
    || isCursorSdkBusyErrorText(errorMessage(error));
}

/**
 * Starts a `/compact`, or says why it cannot run. `summarize()` has no `force`
 * option, so a run a dead worker left behind blocks it until the next message
 * clears that run.
 */
async function summarizeOrSkip(target: SdkAgent): Promise<CursorSdkCompactSkipped | null> {
  try {
    currentRun = await target.summarize();
    return null;
  } catch (error) {
    const skipped: CursorSdkCompactSkipped | null = isCursorSdkNothingToSummarizeText(errorMessage(error))
      ? "empty"
      : isAgentBusyError(error) ? "cut_off_run" : null;
    if (!skipped) throw error;
    post({
      type: "log",
      level: skipped === "cut_off_run" ? "warn" : "info",
      message: `Cursor SDK compaction skipped: ${skipped}.`,
      detail: { error: errorMessage(error) },
    });
    return skipped;
  }
}

/**
 * Sends a message. Each chat has one worker, so when this one is running
 * nothing, a run the SDK's store still lists as active was left by a worker
 * that died, and no send gets past it until it is expired. The rejected send
 * recorded nothing, so retrying cannot duplicate the message.
 *
 * Since @cursor/sdk 1.5.2 the SDK closes such a run itself on `resume` and on
 * `send`, but only when it can tell the owner is gone. On Windows and macOS it
 * checks no more than whether the recorded pid exists, so a reused pid still
 * reads as busy here and this force retry is still what unblocks the chat.
 */
async function sendExpiringDeadRun(
  target: SdkAgent,
  message: Awaited<ReturnType<typeof cursorSdkSendMessage>>,
  options: SendOptionsWithAdeMode,
): Promise<void> {
  const ownRunActive = currentRun != null;
  try {
    currentRun = await target.send(message, options);
  } catch (error) {
    if (ownRunActive || options.local?.force === true || !isAgentBusyError(error)) throw error;
    post({
      type: "log",
      level: "warn",
      message: "Cursor SDK local agent had a run left by a dead worker; expiring it and resending.",
      detail: { error: errorMessage(error) },
    });
    currentRun = await target.send(message, { ...options, local: { force: true } });
  }
}

type CursorSdkSendMessage = Awaited<ReturnType<typeof cursorSdkSendMessage>>;

function withPromptNote(message: CursorSdkSendMessage, note: string): CursorSdkSendMessage {
  return typeof message === "string"
    ? `${note}

${message}`
    : { ...message, text: `${note}

${message.text}` };
}

/**
 * Sends with the chat's inline MCP servers, minus the ones the Cursor team
 * policy is known to block. When the policy refuses this start, it retries
 * once without the servers it names (`sendCursorSdkSkippingBlockedInlineMcp`),
 * then tells the main process, which shows the chat's one notice. The agent is
 * told which servers it lost once per local agent, so instructions that name
 * their tools do not send it looking for them.
 */
async function sendWithInlineMcpServers(
  target: SdkAgent,
  message: CursorSdkSendMessage,
  options: SendOptionsWithAdeMode,
  skipFromHost: readonly string[] | undefined,
): Promise<void> {
  for (const name of skipFromHost ?? []) blockedInlineMcpServers.add(name);
  const configured = initState?.mcpServers;
  const agentId = target.agentId;
  const { newlyBlocked } = await sendCursorSdkSkippingBlockedInlineMcp({
    servers: configured,
    skip: blockedInlineMcpServers,
    send: async (servers, retry) => {
      if (retry) {
        post({
          type: "log",
          level: "warn",
          message: "Cursor team MCP policy blocked inline MCP servers; retrying the send without them.",
          detail: { servers: retry.omitted },
        });
      }
      const omitted = configured
        ? Object.keys(configured).filter((name) => !servers || !Object.hasOwn(servers, name))
        : [];
      const noted = omitted.length > 0 && omittedInlineMcpNoteAgentId !== agentId;
      await sendExpiringDeadRun(
        target,
        noted ? withPromptNote(message, cursorSdkOmittedInlineMcpPromptNote(omitted)) : message,
        {
          ...options,
          ...(servers ? { mcpServers: servers as SendOptions["mcpServers"] } : {}),
          // A refused start may have kept the first key; a distinct one keeps
          // the retry from being deduped into that failure.
          ...(retry && options.idempotencyKey ? { idempotencyKey: `${options.idempotencyKey}:mcp-policy` } : {}),
        },
      );
      if (noted) omittedInlineMcpNoteAgentId = agentId;
    },
  });
  if (!newlyBlocked.length) return;
  for (const name of newlyBlocked) blockedInlineMcpServers.add(name);
  const event: CursorSdkInlineMcpOmittedWireEvent = {
    type: CURSOR_SDK_INLINE_MCP_OMITTED_EVENT,
    servers: newlyBlocked,
  };
  post({ type: "sdk_event", event, runtime: "local" });
}

function isCursorSdkBackoffError(error: unknown): boolean {
  return isCursorSdkBackoffErrorText(errorMessage(error)) || isCursorSdkBackoffErrorText(errorCode(error));
}

function classifyWorkerError(error: unknown): {
  error: string;
  errorCode?: string;
  errorDetail?: CursorSdkErrorDetail;
} {
  const detailForResponse = sdkErrorDetail(error);
  // Before the text matchers below: the policy's reason is quoted in this
  // error and can read like a busy, rate-limit or network failure.
  if (isCursorSdkInlineMcpBlockedText(errorMessage(error), detailForResponse?.name)) {
    return {
      error: errorMessage(error),
      errorCode: "mcp_policy",
      ...(detailForResponse ? { errorDetail: detailForResponse } : {}),
    };
  }
  if (isAgentBusyError(error)) {
    const detail = errorMessage(error);
    const busyMessage = "Cursor agent is already running another task. Wait for that run to finish or cancel it before sending a follow-up.";
    return {
      error: detail && !detail.toLowerCase().includes("already running")
        ? `${busyMessage} (${detail})`
        : busyMessage,
      errorCode: "agent_busy",
      ...(detailForResponse ? { errorDetail: detailForResponse } : {}),
    };
  }
  if (isCursorSdkBackoffError(error)) {
    const detail = errorMessage(error);
    return {
      error: detail
        ? `Cursor rate limited this request: ${detail}`
        : "Cursor rate limited this request. Wait a moment and retry.",
      errorCode: "rate_limited",
      ...(detailForResponse ? { errorDetail: detailForResponse } : {}),
    };
  }
  const detail = errorMessage(error);
  if (isCursorSdkTransportErrorText(detail) || isCursorSdkTransportErrorText(errorCode(error))) {
    return {
      error: detail,
      errorCode: "network",
      ...(detailForResponse ? { errorDetail: detailForResponse } : {}),
    };
  }
  const code = errorCode(error);
  return {
    error: detail,
    ...(code ? { errorCode: code } : {}),
    ...(detailForResponse ? { errorDetail: detailForResponse } : {}),
  };
}

function isTerminalErrorStatusEvent(event: unknown): boolean {
  const record = event && typeof event === "object" && !Array.isArray(event)
    ? event as Record<string, unknown>
    : null;
  return record?.type === "status" && record?.status === "ERROR";
}

async function getSdk(): Promise<CursorSdkModule> {
  if (!sdkModule) {
    sdkModule = await loadCursorSdk();
  }
  return sdkModule;
}

function envFlag(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

function shouldUseHttp1ForAgent(env: NodeJS.ProcessEnv = process.env): boolean {
  return envFlag(env.ADE_CURSOR_SDK_USE_HTTP1_FOR_AGENT) ?? true;
}

function localPermissionFingerprint(policy: CursorSdkPermissionPolicy): string {
  const local = buildCursorSdkLocalRunOptions(policy);
  return JSON.stringify({
    mode: local.mode,
    tools: local.tools ?? null,
    disallowedTools: local.disallowedTools ?? null,
    autoReview: local.autoReview,
  });
}

/** The SDK's transport retry state, for ADE's quiet watchdog and activity row. */
function postConnectionState(state: SDKConnectionState): void {
  const run = currentRun;
  post({
    type: "connection_state",
    runtime: "local",
    state: state.state,
    ...(state.state === "reconnecting" ? { attempt: state.attempt } : {}),
    ...(run ? { runId: run.id, agentId: run.agentId } : {}),
  });
}

function buildLocalAgentOptions(init: CursorSdkWorkerInit): AgentOptionsWithAdeMode {
  const local = buildCursorSdkLocalRunOptions(init.policy);
  return {
    apiKey: init.apiKey?.trim() || undefined,
    model: buildCursorModelSelection(init.modelSdkId, init.modelParams),
    mode: local.mode,
    name: init.agentName ?? undefined,
    ...(local.tools !== undefined ? { tools: local.tools as AgentOptions["tools"] } : {}),
    ...(local.disallowedTools !== undefined ? { disallowedTools: local.disallowedTools as AgentOptions["disallowedTools"] } : {}),
    local: {
      cwd: init.laneRoot,
      // Cursor merges `dirs` with `cwd` (cwd first, duplicates dropped) and
      // scans `<dir>/.agents/skills/<name>/SKILL.md` in each one. This is how
      // ADE's bundled skills reach a Cursor chat through Cursor's own
      // discovery instead of a prompt pointer. The main process only sets it
      // when the session is allowed to have them and the shim materialized:
      // `settingSources` without `project` (orchestration leads) turns
      // `includeProjectExtensibility` off and these roots would load nothing.
      ...(init.agentSkillDirs?.length ? { dirs: [...init.agentSkillDirs] } : {}),
      settingSources: cursorSdkSettingSources(init.policy),
      // ADE never requests Cursor-native sandbox, including agent inherit of
      // ~/.cursor/sandbox.json. ADE hook denials remain the permission guard.
      sandboxOptions: { enabled: false },
      autoReview: local.autoReview,
      enableAgentRetries: true,
      // Not saved by the SDK; this builder serves create and resume alike.
      onConnectionStateChange: postConnectionState,
    },
    // No `mcpServers` here: they go with each send (`sendWithInlineMcpServers`).
    // Cursor checks an agent's own servers against the team MCP policy on every
    // run, even when a send replaces them, so one left on the agent could never
    // be dropped after the policy refused it.
  };
}

/**
 * Release an SDK agent, whichever teardown method this SDK build exposes.
 *
 * `agent?.[Symbol.asyncDispose]?.()` evaluates to `undefined` when the method
 * is absent instead of throwing, so a catch-fallback can never reach `close()`.
 * Test for the method instead.
 */
async function closeSdkAgent(target: SdkAgent | null): Promise<void> {
  if (!target) return;
  try {
    if (typeof (target as { [Symbol.asyncDispose]?: unknown })[Symbol.asyncDispose] === "function") {
      await target[Symbol.asyncDispose]!();
      return;
    }
    target.close?.();
  } catch {
    // The replacement matters more than an orderly close of the old agent.
  }
}

/**
 * Close the current local agent and create an empty replacement.
 *
 * `createOrResumeLocalAgent` resumes whatever id it can find, so both the live
 * agent and the init's resume id have to be cleared first, or the "new" agent
 * is the old thread again. The permission fingerprint is cleared with them so
 * `applyLocalAgentOptions` does not short-circuit on an unchanged policy.
 *
 * `localAgentPrompted` is the fourth piece of that same state, so it is cleared
 * here rather than by the caller: a second caller would otherwise leave the
 * flag set and the next `resetConversation` send would reset a fresh agent.
 */
async function resetLocalAgent(): Promise<void> {
  const previous = agent;
  agent = null;
  localAgentPrompted = false;
  omittedInlineMcpNoteAgentId = null;
  lastLocalPermissionFingerprint = null;
  if (initState) initState.agentId = null;
  await closeSdkAgent(previous);
  await applyLocalAgentOptions();
}

async function createOrResumeLocalAgent(options: AgentOptionsWithAdeMode): Promise<SdkAgent> {
  if (!localAgentPlatform || !initState) {
    throw new Error("Cursor SDK worker is not initialized.");
  }
  const existingId = agent?.agentId?.trim() || initState.agentId?.trim() || "";
  return existingId
    ? await localAgentPlatform.resumeAgent(existingId, options)
    : await localAgentPlatform.createAgent(options);
}

async function applyLocalAgentOptions(): Promise<AgentOptionsWithAdeMode> {
  if (!initState) throw new Error("Cursor SDK worker is not initialized.");
  const fingerprint = localPermissionFingerprint(initState.policy);
  const options = buildLocalAgentOptions(initState);
  if (agent && fingerprint === lastLocalPermissionFingerprint) return options;
  agent = await createOrResumeLocalAgent(options);
  lastLocalPermissionFingerprint = fingerprint;
  return options;
}


function cursorRunRequestId(run: unknown): string | undefined {
  const value = run && typeof run === "object" ? (run as { requestId?: unknown }).requestId : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function removeSocketIfNeeded(socketPath: string): void {
  if (process.platform === "win32") return;
  // Instance-specific path: unlinking here cannot delete a replacement worker's
  // hook socket, which lives under a different instance directory.
  try {
    fs.rmSync(socketPath, { force: true });
  } catch {
    // ignore
  }
}

function readJsonLine(socket: net.Socket, onLine: (line: string) => void): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      onLine(line);
    }
  });
}

async function startHookServer(init: CursorSdkWorkerInit): Promise<void> {
  if (hookServer) return;
  removeSocketIfNeeded(init.socketPath);
  hookServer = net.createServer((socket) => {
    readJsonLine(socket, (line) => {
      void handleHookSocketLine(init, socket, line);
    });
  });
  await new Promise<void>((resolve, reject) => {
    hookServer!.once("error", reject);
    hookServer!.listen(init.socketPath, () => {
      hookServer!.off("error", reject);
      resolve();
    });
  });
}

async function handleHookSocketLine(init: CursorSdkWorkerInit, socket: net.Socket, line: string): Promise<void> {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(line);
    parsed = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch (error) {
    parsed = { payload: { parseError: errorMessage(error), rawText: line } };
  }

  const raw = parsed?.payload ?? {};
  runTelemetry.noteHookPayload(raw);
  if (parsed?.adeHook === "preCompact" || isCursorPreCompactHookPayload(raw)) {
    // Answer first: the hook must never hold up or block a compaction.
    socket.end("{}\n");
    handlePreCompactHook(init, raw);
    return;
  }
  const request = summarizeCursorHook(raw, init.laneRoot);
  request.id = randomUUID();
  const localDecision = evaluateCursorSdkHook({
    request,
    policy: init.policy,
    laneRoot: init.laneRoot,
    projectRoot: init.projectRoot,
    userHomeDir: init.userHomeDir,
    // The shim root sits outside the lane, so without this the model would be
    // shown ADE's skill paths and then denied when it read one.
    ...(init.agentSkillDirs?.length ? { agentSkillDirs: init.agentSkillDirs } : {}),
  });
  if (localDecision === "allow") {
    socket.end(`${JSON.stringify(allowCursorHook())}\n`);
    return;
  }
  if (localDecision === "deny") {
    socket.end(`${JSON.stringify(denyCursorHook(request.reason ?? `${BRAND.NAME} denied this Cursor tool call.`))}\n`);
    return;
  }

  const decision = await requestHookDecision(request, socket);
  if (!socket.destroyed) socket.end(`${JSON.stringify(decision)}\n`);
}

function handlePreCompactHook(init: CursorSdkWorkerInit, raw: unknown): void {
  if (!cursorPreCompactHookEnabled(init)) return;
  const payload = parseCursorPreCompactHookPayload({ ...(raw as Record<string, unknown>), hook_event_name: "preCompact" });
  if (!payload) return;
  const run = currentRun;
  post({
    type: "sdk_event",
    event: runTelemetry.preCompactStarted(payload),
    runtime: "local",
    ...(run ? { runId: run.id, agentId: run.agentId } : {}),
  });
}

function startAccountEmailLookup(): void {
  if (accountEmailLookupStarted || !initState) return;
  accountEmailLookupStarted = true;
  const apiKey = initState.apiKey?.trim() || undefined;
  void getSdk()
    .then((sdk) => sdk.Cursor.me(apiKey ? { apiKey } : undefined))
    .then((me) => {
      const email = me?.userEmail?.trim();
      if (email && email.includes("@")) accountEmail = email;
    })
    .catch((error: unknown) => {
      post({
        type: "log",
        level: "debug",
        message: "Cursor SDK account lookup failed; turns carry no account email.",
        detail: { error: errorMessage(error) },
      });
    });
}

function requestHookDecision(request: CursorSdkHookRequest, socket: net.Socket): Promise<CursorSdkHookDecision> {
  return new Promise((resolve) => {
    const waiter = (decision: CursorSdkHookDecision) => {
      socket.off("close", onClose);
      resolve(decision);
    };
    // The gate script gives up on its own deadline, and Cursor kills a hook
    // that outlives `hooks.json`'s timeout. Either way the decision has no one
    // to go to, so tell ADE to retire the card rather than wait on it forever.
    const onClose = () => {
      if (hookWaiters.get(request.id) !== waiter) return;
      hookWaiters.delete(request.id);
      post({ type: "hook_abandoned", requestId: request.id });
      resolve(denyCursorHook(`The Cursor tool hook stopped waiting for ${BRAND.NAME}'s approval.`));
    };
    hookWaiters.set(request.id, waiter);
    socket.once("close", onClose);
    post({ type: "hook_request", requestId: request.id, request });
  });
}

function normalizeCursorModelParams(params: CursorSdkModelParameterValue[] | undefined): CursorSdkModelParameterValue[] | undefined {
  const out: CursorSdkModelParameterValue[] = [];
  const seen = new Set<string>();
  for (const param of params ?? []) {
    const id = param.id.trim();
    const value = param.value.trim();
    if (!id || !value || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, value });
  }
  return out.length ? out : undefined;
}

function buildCursorModelSelection(
  modelSdkId: string | null | undefined,
  params?: CursorSdkModelParameterValue[],
): { id: string; params?: CursorSdkModelParameterValue[] } | undefined {
  const id = modelSdkId?.trim();
  if (!id) return undefined;
  const normalizedParams = normalizeCursorModelParams(params);
  return normalizedParams ? { id, params: normalizedParams } : { id };
}

function normalizeId(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

function apiKeyHash(apiKey: string | null | undefined): string {
  return createHash("sha256").update(String(apiKey ?? "")).digest("hex").slice(0, 16);
}

function trimIdempotencyKey(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function buildSendOptions(
  model: ModelSelection | undefined,
  idempotencyKey?: string | null,
  mode?: CursorSdkAgentMode,
): SendOptions | undefined {
  const key = trimIdempotencyKey(idempotencyKey);
  if (!model && !key && !mode) return undefined;
  return {
    ...(model ? { model } : {}),
    ...(key ? { idempotencyKey: key } : {}),
    ...(mode ? { mode } : {}),
  };
}

async function listCloudModelsForValidation(apiKey: string | undefined): Promise<SDKModel[]> {
  const keyHash = apiKeyHash(apiKey);
  const now = Date.now();
  if (cloudModelsCache && cloudModelsCache.keyHash === keyHash && now - cloudModelsCache.at < CLOUD_MODEL_VALIDATION_TTL_MS) {
    return cloudModelsCache.models;
  }
  const { Cursor } = await getSdk();
  const models = await Cursor.models.list({ apiKey });
  cloudModelsCache = { at: now, keyHash, models };
  return models;
}

async function validateCloudModelSelection(apiKey: string | undefined, model: ModelSelection | undefined): Promise<void> {
  const id = model?.id.trim();
  if (!id) return;
  let models: SDKModel[];
  try {
    models = await listCloudModelsForValidation(apiKey);
  } catch (error) {
    post({
      type: "log",
      level: "warn",
      message: "Cursor SDK cloud model validation skipped.",
      detail: { modelId: id, error: errorMessage(error) },
    });
    return;
  }

  const wanted = normalizeId(id);
  const matched = models.some((entry) =>
    normalizeId(entry.id) === wanted
    || (entry.aliases ?? []).some((alias) => normalizeId(alias) === wanted),
  );
  if (!matched) {
    throw new Error(`Cursor Cloud model "${id}" is not available for this API key.`);
  }
}

async function initWorker(init: CursorSdkWorkerInit): Promise<{ agentId: string; modelSdkId: string }> {
  initState = init;
  process.env.HOME = init.userHomeDir;
  process.env.USERPROFILE = init.userHomeDir;
  process.env.ADE_CURSOR_SDK_SOCKET = init.socketPath;
  process.env.ADE_CURSOR_SDK_LANE_ROOT = init.laneRoot;
  process.env.ADE_CURSOR_SDK_SESSION_ID = init.sessionId;
  process.env.ADE_CURSOR_SDK_STATE_ROOT = init.stateRoot;
  if (init.apiKey?.trim()) {
    process.env.CURSOR_API_KEY = init.apiKey.trim();
  } else {
    delete process.env.CURSOR_API_KEY;
  }
  withDaexEnvAliases(process.env);
  fs.mkdirSync(init.userHomeDir, { recursive: true });
  fs.mkdirSync(init.stateRoot, { recursive: true });
  const hook = installCursorUserHook(init);
  if (hook.preCompactSkipped) {
    post({
      type: "log",
      level: "warn",
      message: `Cursor hooks.json has a preCompact value that is not an array; ${BRAND.NAME} left it alone and records no Cursor compactions.`,
      detail: { hookPath: hook.hooksPath },
    });
  }
  await startHookServer(init);
  const sdk = await getSdk();
  const platformOptions: CursorSdkPlatformOptions = {
    workspaceRef: init.laneRoot,
    stateRoot: init.stateRoot,
  };
  localAgentPlatform = await sdk.createAgentPlatform(platformOptions);
  localAgentStore = asCursorSdkRunStoreLike(localAgentPlatform.store);
  const useHttp1ForAgent = shouldUseHttp1ForAgent();
  // Local-only: tools/disallowedTools/autoReview/sandboxOptions live on this
  // create/resume path. The SDK does not persist tools — pass them again on
  // resume. Never put tools on cloud create (ConfigurationError).
  const agentOptions = await applyLocalAgentOptions();
  if (!agent) throw new Error("Cursor SDK worker failed to create a local agent.");
  post({
    type: "log",
    level: "debug",
    message: "Cursor SDK local runtime initialized.",
    detail: {
      laneRoot: init.laneRoot,
      userHomeDir: init.userHomeDir,
      stateRoot: init.stateRoot,
      hookPath: hook.hooksPath,
      hookChanged: hook.changed,
      preCompactHook: hook.preCompactCommand !== null,
      localStore: "platform",
      useHttp1ForAgent,
      mode: agentOptions.mode ?? null,
      autoReview: agentOptions.local?.autoReview === true,
      tools: agentOptions.tools ?? null,
      disallowedTools: agentOptions.disallowedTools ?? null,
    },
  });
  post({ type: "ready", agentId: agent.agentId, modelSdkId: init.modelSdkId, transport: "sdk" });
  return { agentId: agent.agentId, modelSdkId: init.modelSdkId };
}

async function cursorSdkSendMessage(
  promptText: string,
  images: CursorSdkUserImage[] | undefined,
) {
  const { images: materialized, omittedHints } = await materializeWorkerImages(images, {
    label: "Cursor SDK",
  });
  const text = withOmittedImageHints(promptText, omittedHints);
  return materialized.length ? { text, images: materialized } : text;
}

async function sendPrompt(payload: CursorSdkSendPrompt): Promise<unknown> {
  if (!initState) throw new Error("Cursor SDK worker is not initialized.");
  if (payload.resetConversation && localAgentPrompted) {
    await resetLocalAgent();
  }
  // `applyLocalAgentOptions` already means "create the agent if it is missing,
  // otherwise reuse it", so this one call also rebuilds an agent that a failed
  // reset left null on an otherwise healthy worker. Its failure is only fatal
  // when no agent survives it, and then the caller gets the real cause: a
  // generic "not initialized" is a fault no pool eviction rule can act on, and
  // it is what wedged the warm one-shot worker.
  let applyError: unknown = null;
  try {
    await applyLocalAgentOptions();
  } catch (error) {
    applyError = error;
    post({
      type: "log",
      level: "warn",
      message: `Cursor SDK local permission options could not be reapplied; continuing with ${BRAND.NAME} hooks.`,
      detail: { error: errorMessage(error) },
    });
  }
  if (!agent) {
    throw applyError instanceof Error
      ? applyError
      : new Error("Cursor SDK worker is not initialized.");
  }
  const summarize = payload.summarize === true;
  const message = summarize ? null : await cursorSdkSendMessage(payload.promptText, payload.images);
  const mode = payload.mode ?? cursorSdkLocalAgentMode(initState.policy);
  const idempotencyKey = trimIdempotencyKey(payload.idempotencyKey);
  // A running shell call's output, live. The run is known once `send` returns;
  // a chunk posted before that has no run id, which the main process reads as
  // the active turn's, as it does for every local event.
  let shellOutputRun: { id: string; agentId: string } | null = null;
  const shellOutput = createCursorSdkShellOutputBuffer((callId, text) => {
    const event: CursorSdkShellOutputWireEvent = { type: CURSOR_SDK_SHELL_OUTPUT_EVENT, call_id: callId, text };
    post({
      type: "sdk_event",
      event,
      runtime: "local",
      ...(shellOutputRun ? { runId: shellOutputRun.id, agentId: shellOutputRun.agentId } : {}),
    });
  });
  const sendOptions: SendOptionsWithAdeMode = {
    model: buildCursorModelSelection(payload.modelSdkId, payload.modelParams),
    mode,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    onDelta: ({ update }) => shellOutput.onDelta(update),
    // `local.force` expires a stuck active persisted run before starting this
    // message as a new follow-up. ADE's recovery re-send sets it after a run
    // went silent or died on the wire. A normal send must not expire a run that
    // may still be working; `sendExpiringDeadRun` covers the one proven dead.
    local: { force: payload.forceExpireActiveRun === true },
  };
  startAccountEmailLookup();
  runTelemetry.beginRun(payload.modelSdkId ?? initState.modelSdkId, summarize ? "manual" : "auto");
  if (message === null) {
    const skipped = await summarizeOrSkip(agent);
    if (skipped) return { status: "finished", [CURSOR_SDK_COMPACT_SKIPPED_KEY]: skipped };
  } else {
    await sendWithInlineMcpServers(agent, message, sendOptions, payload.skipInlineMcpServers);
  }
  if (!currentRun) throw new Error("Cursor SDK run did not start.");
  localAgentPrompted = true;
  const runModelParams = normalizeCursorModelParams(payload.modelParams ?? initState.modelParams);
  const sdkRequestId = cursorRunRequestId(currentRun);
  post({
    type: "run_started",
    agentId: currentRun.agentId,
    runId: currentRun.id,
    modelSdkId: payload.modelSdkId ?? initState.modelSdkId,
    ...(runModelParams ? { modelParams: runModelParams } : {}),
    runtime: "local",
    ...(sdkRequestId ? { sdkRequestId } : {}),
  });
  const run = currentRun;
  shellOutputRun = { id: run.id, agentId: run.agentId };
  // Hold a terminal ERROR status until after `wait()` so we can enrich it with
  // the run result/store detail (the streamed status often carries no detail).
  let heldErrorEvent: Record<string, unknown> | null = null;
  let streamErrorDetail: CursorSdkErrorDetail | undefined;
  try {
    for await (const event of run.stream()) {
      // Output a shell call printed goes out before the event that follows it.
      shellOutput.flushBefore(event);
      if (!heldErrorEvent && isTerminalErrorStatusEvent(event)) {
        heldErrorEvent = { ...(event as unknown as Record<string, unknown>) };
        continue;
      }
      const tracked = runTelemetry.beforeStreamEvent(event);
      if (tracked.compaction) {
        post({ type: "sdk_event", event: tracked.compaction, runtime: "local", runId: run.id, agentId: run.agentId });
      }
      if (tracked.event === null) continue;
      post({
        type: "sdk_event",
        event: tracked.event,
        runtime: "local",
        runId: run.id,
        agentId: run.agentId,
        ...(sdkRequestId ? { sdkRequestId } : {}),
      });
    }
  } catch (streamError) {
    streamErrorDetail = sdkErrorDetail(streamError) ?? { message: errorMessage(streamError) };
    post({
      type: "log",
      level: "warn",
      message: "Cursor SDK local stream errored mid-iteration.",
      detail: {
        runId: run.id,
        agentId: run.agentId,
        ...(sdkRequestId ? { sdkRequestId } : {}),
        error: errorMessage(streamError),
        errorDetail: streamErrorDetail,
      },
    });
  }
  shellOutput.flush();
  const settled: SdkRunResult = cursorSdkResultWithStreamFailure(await run.wait(), streamErrorDetail, "local");
  // `wait()` can settle after a last delta the stream no longer carried.
  shellOutput.flush();
  const settledStatus = settled && typeof settled === "object" ? (settled as { status?: unknown }).status : undefined;
  const errored = heldErrorEvent != null || settledStatus === "error";
  const compactionEnd = runTelemetry.endRun(
    heldErrorEvent != null || streamErrorDetail ? "error" : typeof settledStatus === "string" ? settledStatus : null,
  );
  if (compactionEnd) {
    post({ type: "sdk_event", event: compactionEnd, runtime: "local", runId: run.id, agentId: run.agentId });
  }
  const turnTelemetry = runTelemetry.turnTelemetry(accountEmail);
  const result: SdkRunResult = settled && typeof settled === "object" && Object.keys(turnTelemetry).length
    ? { ...settled, [CURSOR_SDK_TURN_TELEMETRY_KEY]: turnTelemetry } as SdkRunResult
    : settled;
  const runFailure = errored
    ? await readCursorSdkRunFailureDetail({
        run,
        result,
        extraDetail: streamErrorDetail,
        store: localAgentStore,
        onStoreReadError: (error, failedRun) => {
          post({
            type: "log",
            level: "warn",
            message: "Cursor SDK run store error detail read failed.",
            detail: {
              runId: failedRun.id,
              agentId: failedRun.agentId,
              error: errorMessage(error),
            },
          });
        },
      })
    : {};
  if (heldErrorEvent) {
    if (runFailure.errorCode) heldErrorEvent.adeErrorCode = runFailure.errorCode;
    if (runFailure.errorDetail) heldErrorEvent.adeErrorDetail = runFailure.errorDetail;
    post({
      type: "sdk_event",
      event: heldErrorEvent,
      runtime: "local",
      runId: run.id,
      agentId: run.agentId,
      ...(sdkRequestId ? { sdkRequestId } : {}),
      ...(runFailure.errorDetail ? { errorDetail: runFailure.errorDetail } : {}),
    });
  } else if (streamErrorDetail) {
    post({
      type: "sdk_event",
      event: {
        type: "status",
        status: "ERROR",
        message: streamErrorDetail.message ?? "Cursor SDK local stream failed.",
        ...(runFailure.errorCode ? { adeErrorCode: runFailure.errorCode } : {}),
        adeErrorDetail: runFailure.errorDetail ?? streamErrorDetail,
      },
      runtime: "local",
      runId: run.id,
      agentId: run.agentId,
      ...(sdkRequestId ? { sdkRequestId } : {}),
      ...(runFailure.errorDetail ? { errorDetail: runFailure.errorDetail } : {}),
    });
  }
  // One-shot callers (titles, commit messages) have no goal card.
  const goal = payload.resetConversation ? undefined : await readLocalGoal(run.agentId);
  post({
    type: "run_result",
    result,
    runtime: "local",
    runId: run.id,
    agentId: run.agentId,
    ...(sdkRequestId ? { sdkRequestId } : {}),
    ...(runFailure.errorCode ? { errorCode: runFailure.errorCode } : {}),
    ...(runFailure.errorDetail ? { errorDetail: runFailure.errorDetail } : {}),
    ...(goal !== undefined ? { goal } : {}),
  });
  currentRun = null;
  return result;
}

/** A checkpoint read slower than this leaves the goal unread for the turn. */
const LOCAL_GOAL_READ_TIMEOUT_MS = 2_000;
const TIMED_OUT = Symbol("timed_out");

/**
 * The agent's goal after a run, from the latest checkpoint the SDK saved
 * (`checkpointStore.loadLatest`, one local store read per turn end). Cursor's
 * stream drops `create_goal` / `update_goal`, so this is how DAEX sees a goal
 * and its status. Undefined when the read fails or is slow: the host then
 * leaves the goal as it is.
 */
async function readLocalGoal(agentId: string): Promise<CursorSdkGoalReading | null | undefined> {
  const checkpoints = localAgentPlatform?.checkpointStore;
  if (!checkpoints || typeof checkpoints.loadLatest !== "function") return undefined;
  const timeout: { timer: NodeJS.Timeout | null } = { timer: null };
  try {
    const checkpoint = await Promise.race([
      checkpoints.loadLatest(agentId),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timeout.timer = setTimeout(() => resolve(TIMED_OUT), LOCAL_GOAL_READ_TIMEOUT_MS);
      }),
    ]);
    if (checkpoint === TIMED_OUT) return undefined;
    return cursorSdkGoalFromCheckpoint(checkpoint);
  } catch (error) {
    post({
      type: "log",
      level: "debug",
      message: "Cursor SDK goal read from the latest checkpoint failed.",
      detail: { agentId, error: errorMessage(error) },
    });
    return undefined;
  } finally {
    if (timeout.timer) clearTimeout(timeout.timer);
  }
}

async function cancelRun(): Promise<void> {
  for (const [, resolve] of hookWaiters) {
    resolve(denyCursorHook("Run cancelled."));
  }
  hookWaiters.clear();
  await currentRun?.cancel();
}

/**
 * Push a message into the live run.
 *
 * Without `cloudRunId` only `currentRun` (the local run) is eligible. With it,
 * the Cursor Cloud run of that id in `cloudRuns` is steered (SDK 1.5.2:
 * `client.steerRun`), see `steerCloudRun`.
 *
 * `Run.steer` is declared optional by the SDK, so a build without the method
 * reports `unsupported` too. Never throw for a missing channel: the caller's
 * fallback is a normal follow-up message, and an exception here would lose text
 * the user already typed.
 */
async function steerRun(text: string, cloudRunId?: string | null): Promise<{ outcome: CursorSdkSteerOutcome }> {
  if (cloudRunId) return steerCloudRun(text, cloudRunId);
  const run = currentRun;
  if (!run || typeof run.steer !== "function") return { outcome: "unsupported" };
  const outcome = await run.steer(text);
  // The SDK's union is the two terminal values; anything else is treated as a
  // refusal so the host keeps ownership of the message.
  return { outcome: outcome === "complete_delivered" ? "complete_delivered" : "revert_to_followup" };
}

/**
 * Steer a running Cursor Cloud run (SDK 1.5.2: `Run.steer` calls
 * `client.steerRun(agentId, { prompt, delivery: "steer", runId })`).
 *
 * - `steered` → `complete_delivered`: the running turn has the message.
 * - `queued` (the server made it a follow-up run instead): DAEX tracks only the
 *   run it started, so the queued run is cancelled and the host sends the
 *   message itself (`revert_to_followup`). If that cancel fails, or the server
 *   named no run, the server still owns the message, so it is reported as
 *   delivered rather than sent a second time.
 * - An account without cloud steering (`FeatureUnavailableError`,
 *   `feature_unavailable`) or any other error → `unsupported`: the host
 *   stages the message and says so.
 */
async function steerCloudRun(text: string, cloudRunId: string): Promise<{ outcome: CursorSdkSteerOutcome }> {
  const run = cloudRuns.get(cloudRunId)?.run;
  if (!run || typeof run.steer !== "function") return { outcome: "unsupported" };
  let outcome: Awaited<ReturnType<NonNullable<SdkRun["steer"]>>>;
  try {
    outcome = await run.steer(text);
  } catch (error) {
    const unavailable = isCursorSdkFeatureUnavailableText(errorMessage(error), errorCode(error))
      || (error instanceof Error && error.name === "FeatureUnavailableError");
    post({
      type: "log",
      level: unavailable ? "info" : "warn",
      message: unavailable ? "Cursor Cloud steering is not available for this account" : "Cursor Cloud steer failed",
      detail: { runId: cloudRunId, error: errorMessage(error), code: errorCode(error) ?? null },
    });
    return { outcome: "unsupported" };
  }
  if (outcome === "complete_delivered") return { outcome };
  if (outcome === "revert_to_followup") return { outcome };
  const queuedRun = outcome.run;
  if (!queuedRun) {
    post({ type: "log", level: "warn", message: "Cursor Cloud queued a steer as a follow-up run it did not name", detail: { runId: cloudRunId } });
    return { outcome: "complete_delivered" };
  }
  try {
    await queuedRun.cancel();
    return { outcome: "revert_to_followup" };
  } catch (error) {
    post({
      type: "log",
      level: "warn",
      message: "Cursor Cloud queued a steer as a follow-up run and it could not be cancelled",
      detail: { runId: cloudRunId, queuedRunId: queuedRun.id, error: errorMessage(error) },
    });
    return { outcome: "complete_delivered" };
  }
}

async function updatePolicy(policy: CursorSdkPermissionPolicy): Promise<void> {
  if (!initState) throw new Error("Cursor SDK worker is not initialized.");
  initState.policy = policy;
  installCursorUserHook(initState);
  if (currentRun) return;
  try {
    await applyLocalAgentOptions();
  } catch (error) {
    post({
      type: "log",
      level: "warn",
      message: "Cursor SDK policy updated hooks but local agent options could not be reapplied.",
      detail: { error: errorMessage(error) },
    });
  }
}

async function dispose(): Promise<void> {
  try {
    await currentRun?.cancel();
  } catch {
    // ignore
  }
  currentRun = null;
  for (const [, entry] of cloudRuns) {
    try {
      await entry.run.cancel();
    } catch {
      // ignore
    }
  }
  cloudRuns.clear();
  for (const [, resolve] of hookWaiters) {
    resolve(denyCursorHook("Cursor SDK worker disposed before tool approval completed."));
  }
  hookWaiters.clear();
  await closeSdkAgent(agent);
  agent = null;
  localAgentPlatform = null;
  localAgentStore = null;
  lastLocalPermissionFingerprint = null;
  localAgentPrompted = false;
  if (hookServer) {
    await new Promise<void>((resolve) => hookServer!.close(() => resolve())).catch(() => {});
    hookServer = null;
  }
  if (initState) removeSocketIfNeeded(initState.socketPath);
}

async function handleCatalogModels(apiKey?: string | null): Promise<unknown> {
  const { Cursor } = await getSdk();
  return Cursor.models.list({ apiKey: apiKey?.trim() || undefined });
}

async function handleCatalogRepositories(apiKey?: string | null): Promise<unknown> {
  const { Cursor } = await getSdk();
  return Cursor.repositories.list({ apiKey: apiKey?.trim() || undefined });
}

function buildCloudCreateOptions(payload: CursorSdkCloudSendStreamPayload): AgentOptionsWithAdeMode {
  const repo: { url: string; startingRef?: string; prUrl?: string } = { url: payload.repoUrl };
  if (payload.startingRef?.trim()) repo.startingRef = payload.startingRef.trim();
  if (payload.prUrl?.trim()) repo.prUrl = payload.prUrl.trim();

  const extras = buildCursorCloudCreateCloudExtras({
    envVars: payload.envVars,
  });

  const cloud: NonNullable<AgentOptions["cloud"]> = {
    repos: [repo],
    workOnCurrentBranch: payload.workOnCurrentBranch,
    autoCreatePR: payload.autoCreatePR === true,
    skipReviewerRequest: payload.skipReviewerRequest !== false,
    ...extras,
  };
  if (payload.envType) {
    cloud.env = payload.envName?.trim()
      ? ({ type: payload.envType, name: payload.envName.trim() } as NonNullable<AgentOptions["cloud"]>["env"])
      : ({ type: payload.envType } as NonNullable<AgentOptions["cloud"]>["env"]);
  }

  const options: AgentOptionsWithAdeMode = {
    apiKey: payload.apiKey?.trim() || undefined,
    cloud,
  };
  const idempotencyKey = trimIdempotencyKey(payload.idempotencyKey);
  if (idempotencyKey) options.idempotencyKey = idempotencyKey;
  const modelSelection = buildCursorModelSelection(payload.modelSdkId, payload.modelParams);
  if (modelSelection) options.model = modelSelection;
  if (payload.mode) options.mode = payload.mode;
  return options;
}

function buildCloudResumeOptions(payload: CursorSdkCloudFollowupPayload): Partial<AgentOptionsWithAdeMode> {
  const options: Partial<AgentOptionsWithAdeMode> = {
    apiKey: payload.apiKey?.trim() || undefined,
  };
  const idempotencyKey = trimIdempotencyKey(payload.idempotencyKey);
  if (idempotencyKey) options.idempotencyKey = idempotencyKey;
  const modelSelection = buildCursorModelSelection(payload.modelSdkId, payload.modelParams);
  if (modelSelection) options.model = modelSelection;
  if (payload.mode) options.mode = payload.mode;
  return options;
}

function inferMimeType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".txt": return "text/plain";
    case ".md": return "text/markdown";
    case ".json": return "application/json";
    case ".js": case ".mjs": case ".cjs": return "application/javascript";
    case ".ts": case ".tsx": return "application/typescript";
    case ".html": case ".htm": return "text/html";
    case ".css": return "text/css";
    case ".png": return "image/png";
    case ".bmp": return "image/bmp";
    case ".jpg": case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".svg": return "image/svg+xml";
    case ".tif": case ".tiff": return "image/tiff";
    case ".heic": return "image/heic";
    case ".heif": return "image/heif";
    case ".ico": case ".cur": return "image/x-icon";
    case ".avif": return "image/avif";
    case ".webp": return "image/webp";
    case ".pdf": return "application/pdf";
    case ".zip": return "application/zip";
    case ".tar": return "application/x-tar";
    case ".gz": case ".tgz": return "application/gzip";
    case ".csv": return "text/csv";
    case ".xml": return "application/xml";
    case ".yaml": case ".yml": return "application/yaml";
    case ".sh": return "application/x-sh";
    case ".py": return "text/x-python";
    default: return null;
  }
}

async function streamCloudRun(args: {
  requestId: string;
  agentId: string;
  run: SdkRun;
  modelSdkId?: string | null;
  modelParams?: CursorSdkModelParameterValue[];
}): Promise<unknown> {
  const { requestId, agentId, run } = args;
  const runId = run.id;
  const sdkRequestId = cursorRunRequestId(run);
  cloudRuns.set(runId, { run, agentId });
  const statusOff = run.onDidChangeStatus((status) => {
    post({
      type: "run_status",
      runtime: "cloud",
      agentId,
      runId,
      status,
      requestId,
      ...(sdkRequestId ? { sdkRequestId } : {}),
    });
  });
  const runModelParams = normalizeCursorModelParams(args.modelParams);
  post({
    type: "run_started",
    agentId,
    runId,
    modelSdkId: args.modelSdkId ?? null,
    ...(runModelParams ? { modelParams: runModelParams } : {}),
    runtime: "cloud",
    requestId,
    ...(sdkRequestId ? { sdkRequestId } : {}),
  });
  const cloudTelemetry = createCursorSdkRunTelemetry();
  cloudTelemetry.beginRun(args.modelSdkId ?? null);
  const postCloudCompaction = (compaction: unknown): void => {
    post({ type: "sdk_event", event: compaction, runtime: "cloud", runId, agentId, requestId });
  };
  try {
    let streamErrorDetail: CursorSdkErrorDetail | undefined;
    try {
      for await (const event of run.stream()) {
        const tracked = cloudTelemetry.beforeStreamEvent(event);
        if (tracked.compaction) postCloudCompaction(tracked.compaction);
        if (tracked.event === null) continue;
        post({
          type: "sdk_event",
          event: tracked.event,
          runtime: "cloud",
          runId,
          agentId,
          requestId,
          ...(sdkRequestId ? { sdkRequestId } : {}),
        });
      }
    } catch (streamError) {
      streamErrorDetail = sdkErrorDetail(streamError) ?? { message: errorMessage(streamError) };
      post({
        type: "log",
        level: "warn",
        message: "Cursor SDK cloud stream errored mid-iteration",
        detail: {
          runId,
          agentId,
          ...(sdkRequestId ? { sdkRequestId } : {}),
          error: errorMessage(streamError),
          errorDetail: streamErrorDetail,
        },
      });
    }
    const result = cursorSdkResultWithStreamFailure(await run.wait(), streamErrorDetail, "cloud");
    const cloudStatus = result && typeof result === "object" ? (result as { status?: unknown }).status : undefined;
    const cloudCompactionEnd = cloudTelemetry.endRun(streamErrorDetail ? "error" : typeof cloudStatus === "string" ? cloudStatus : null);
    if (cloudCompactionEnd) postCloudCompaction(cloudCompactionEnd);
    const errored = cloudStatus === "error";
    const runFailure = errored
      ? await readCursorSdkRunFailureDetail({
          run,
          result,
          extraDetail: streamErrorDetail,
        })
      : {};
    if (streamErrorDetail) {
      post({
        type: "sdk_event",
        event: {
          type: "status",
          status: "ERROR",
          message: streamErrorDetail.message ?? "Cursor SDK cloud stream failed.",
          ...(runFailure.errorCode ? { adeErrorCode: runFailure.errorCode } : {}),
          adeErrorDetail: runFailure.errorDetail ?? streamErrorDetail,
        },
        runtime: "cloud",
        runId,
        agentId,
        requestId,
        ...(sdkRequestId ? { sdkRequestId } : {}),
        ...(runFailure.errorDetail ? { errorDetail: runFailure.errorDetail } : {}),
      });
    }
    post({
      type: "run_result",
      result,
      runtime: "cloud",
      runId,
      agentId,
      requestId,
      ...(sdkRequestId ? { sdkRequestId } : {}),
      ...(runFailure.errorCode ? { errorCode: runFailure.errorCode } : {}),
      ...(runFailure.errorDetail ? { errorDetail: runFailure.errorDetail } : {}),
    });
    return { agentId, runId, status: result.status, result } satisfies CursorSdkCloudRunStartedResult & { result: unknown };
  } finally {
    statusOff();
    cloudRuns.delete(runId);
  }
}

async function handleCloudRequest(req: CursorSdkWorkerRequest): Promise<unknown> {
  const { Agent } = await getSdk();
  if (req.type === "cloud.agents.list") {
    return Agent.list({
      runtime: "cloud",
      apiKey: req.payload.apiKey?.trim() || undefined,
      includeArchived: req.payload.includeArchived,
      limit: req.payload.limit,
      cursor: req.payload.cursor ?? undefined,
    });
  }
  if (req.type === "cloud.runs.list") {
    return Agent.listRuns(req.payload.agentId, {
      runtime: "cloud",
      apiKey: req.payload.apiKey?.trim() || undefined,
      limit: req.payload.limit,
      cursor: req.payload.cursor ?? undefined,
    });
  }
  if (req.type === "cloud.run.get") {
    return Agent.getRun(req.payload.runId, {
      runtime: "cloud",
      agentId: req.payload.agentId,
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
  }
  if (req.type === "cloud.agent.get") {
    return Agent.get(req.payload.agentId, {
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
  }
  if (req.type === "cloud.agent.archive") {
    await Agent.archive(req.payload.agentId, { apiKey: req.payload.apiKey?.trim() || undefined });
    return {};
  }
  if (req.type === "cloud.agent.unarchive") {
    await Agent.unarchive(req.payload.agentId, { apiKey: req.payload.apiKey?.trim() || undefined });
    return {};
  }
  if (req.type === "cloud.agent.delete") {
    await Agent.delete(req.payload.agentId, { apiKey: req.payload.apiKey?.trim() || undefined });
    return {};
  }
  if (req.type === "cloud.send.stream") {
    const modelSelection = buildCursorModelSelection(req.payload.modelSdkId, req.payload.modelParams);
    await validateCloudModelSelection(req.payload.apiKey?.trim() || undefined, modelSelection);
    const cloudAgent = await Agent.create(buildCloudCreateOptions(req.payload));
    const sendOpts = buildSendOptions(modelSelection, req.payload.idempotencyKey, req.payload.mode);
    const run = await cloudAgent.send(
      await cursorSdkSendMessage(req.payload.promptText, req.payload.images),
      sendOpts,
    );
    const result = await streamCloudRun({
      requestId: req.requestId,
      agentId: cloudAgent.agentId,
      run,
      modelSdkId: req.payload.modelSdkId,
      modelParams: req.payload.modelParams,
    });
    try {
      const info = await Agent.get(cloudAgent.agentId, { apiKey: req.payload.apiKey?.trim() || undefined });
      return {
        ...(result && typeof result === "object" ? result as Record<string, unknown> : {}),
        agentName: typeof info.name === "string" ? info.name : null,
      };
    } catch {
      return result;
    }
  }
  if (req.type === "cloud.followup") {
    const cloudAgent = await Agent.resume(req.payload.agentId, buildCloudResumeOptions(req.payload));
    const modelSelection = buildCursorModelSelection(req.payload.modelSdkId, req.payload.modelParams);
    await validateCloudModelSelection(req.payload.apiKey?.trim() || undefined, modelSelection);
    const sendOpts = buildSendOptions(modelSelection, req.payload.idempotencyKey, req.payload.mode);
    const run = await cloudAgent.send(
      await cursorSdkSendMessage(req.payload.promptText, req.payload.images),
      sendOpts,
    );
    const result = await streamCloudRun({
      requestId: req.requestId,
      agentId: cloudAgent.agentId,
      run,
      modelSdkId: req.payload.modelSdkId,
      modelParams: req.payload.modelParams,
    });
    try {
      const info = await Agent.get(cloudAgent.agentId, { apiKey: req.payload.apiKey?.trim() || undefined });
      return {
        ...(result && typeof result === "object" ? result as Record<string, unknown> : {}),
        agentName: typeof info.name === "string" ? info.name : null,
      };
    } catch {
      return result;
    }
  }
  if (req.type === "cloud.run.cancel") {
    const entry = cloudRuns.get(req.payload.runId);
    if (entry) {
      await entry.run.cancel();
      return { ok: true };
    }
    await Agent.cancelRun(req.payload.runId, {
      runtime: "cloud",
      agentId: req.payload.agentId,
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
    return { ok: true, viaCancelRun: true };
  }
  if (req.type === "cloud.run.attach") {
    const run = await Agent.getRun(req.payload.runId, {
      runtime: "cloud",
      agentId: req.payload.agentId,
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
    return streamCloudRun({
      requestId: req.requestId,
      agentId: req.payload.agentId,
      run,
      modelSdkId: null,
    });
  }
  if (req.type === "cloud.run.conversation") {
    const run = await Agent.getRun(req.payload.runId, {
      runtime: "cloud",
      agentId: req.payload.agentId,
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
    return run.conversation();
  }
  if (req.type === "cloud.artifacts.list") {
    const cloudAgent = await Agent.resume(req.payload.agentId, {
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
    try {
      const artifacts = await cloudAgent.listArtifacts();
      const out: CursorSdkCloudArtifactDescriptor[] = artifacts.map((entry) => ({
        path: entry.path,
        sizeBytes: entry.sizeBytes,
        updatedAt: entry.updatedAt,
      }));
      return out;
    } finally {
      try {
        await cloudAgent[Symbol.asyncDispose]?.();
      } catch {
        try { cloudAgent.close(); } catch { /* ignore */ }
      }
    }
  }
  if (req.type === "cloud.artifacts.download") {
    const cloudAgent = await Agent.resume(req.payload.agentId, {
      apiKey: req.payload.apiKey?.trim() || undefined,
    });
    try {
      const buffer = await cloudAgent.downloadArtifact(req.payload.path);
      const body: CursorSdkCloudArtifactDownloadResult = {
        path: req.payload.path,
        contents: Buffer.from(buffer).toString("base64"),
        mimeType: inferMimeType(req.payload.path),
        sizeBytes: buffer.byteLength,
      };
      return body;
    } finally {
      try {
        await cloudAgent[Symbol.asyncDispose]?.();
      } catch {
        try { cloudAgent.close(); } catch { /* ignore */ }
      }
    }
  }
  throw new Error(`Unsupported cloud request ${(req as { type: string }).type}`);
}

async function dispatch(req: CursorSdkWorkerRequest): Promise<unknown> {
  switch (req.type) {
    case "init":
      return initWorker(req.payload);
    case "send":
      return sendPrompt(req.payload);
    case "policy_update":
      await updatePolicy(req.payload);
      return {};
    case "cancel":
      await cancelRun();
      return {};
    case "steer":
      return steerRun(req.payload.text, req.payload.cloudRunId);
    case "dispose":
      await dispose();
      return {};
    case "catalog.models":
      return handleCatalogModels(req.payload.apiKey);
    case "catalog.repositories":
      return handleCatalogRepositories(req.payload.apiKey);
    case "cloud.agents.list":
    case "cloud.runs.list":
    case "cloud.run.get":
    case "cloud.agent.get":
    case "cloud.agent.archive":
    case "cloud.agent.unarchive":
    case "cloud.agent.delete":
    case "cloud.send.stream":
    case "cloud.followup":
    case "cloud.run.cancel":
    case "cloud.run.attach":
    case "cloud.run.conversation":
    case "cloud.artifacts.list":
    case "cloud.artifacts.download":
      return handleCloudRequest(req);
    case "agent.getUsage": {
      const { Agent } = await getSdk();
      try {
        return await Agent.getUsage(req.payload.agentId, {
          apiKey: req.payload.apiKey?.trim() || undefined,
          ...(req.payload.runId?.trim() ? { runId: req.payload.runId.trim() } : {}),
        });
      } catch (error) {
        // A plan without the usage API, not a failure: answer with the marker.
        // It carries no usage, so the service emits no tokens event and
        // records no billed row for the turn.
        if (!isCursorSdkFeatureUnavailableText(errorMessage(error), errorCode(error))) throw error;
        return CURSOR_SDK_USAGE_UNAVAILABLE;
      }
    }
    case "hook_response": {
      const resolve = hookWaiters.get(req.requestId);
      hookWaiters.delete(req.requestId);
      resolve?.(req.payload);
      return {};
    }
    default: {
      const _exhaustive: never = req;
      throw new Error(`Unsupported Cursor SDK worker request ${(_exhaustive as { type: string }).type}`);
    }
  }
}

function reportRequestFailure(requestId: string, error: unknown): void {
  if (reportedRequests.has(requestId)) return;
  reportedRequests.add(requestId);
  post({ type: "response", requestId, ok: false, ...classifyWorkerError(error) });
}

// Every exit trigger goes through here. See cursorSdkWorkerGuards.ts for why
// each path needs a timer deadline and not only `dispose().finally(exit)`.
const exitWorker = createCursorSdkWorkerExit({
  dispose,
  exit: (code) => process.exit(code),
});

function scheduleExitAfterUnhandled(): void {
  if (unhandledExitScheduled) return;
  unhandledExitScheduled = true;
  setTimeout(() => exitWorker(1), 20).unref();
}

/**
 * The SDK's connection wrote after its stream had ended. The run behind it has
 * already finished or failed on its own terms, so it is no reason to take the
 * worker and every other run with it.
 */
function isBenignSdkStreamWriteAfterEnd(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return name === "ConnectError" && cause?.code === "ERR_STREAM_WRITE_AFTER_END";
}

function handleUnhandledWorkerError(error: unknown, origin: "unhandledRejection" | "uncaughtException"): void {
  if (isBenignSdkStreamWriteAfterEnd(error)) {
    post({ type: "log", level: "warn", message: "Cursor SDK wrote after its stream ended.", detail: { origin, error: errorMessage(error) } });
    return;
  }
  // Not re-entrant. The first failure already reports and schedules the exit,
  // and a failure raised while handling one must not start the loop again.
  if (unhandledExitScheduled) return;
  if (!process.connected) {
    // The parent is gone, so there is nobody to report to.
    scheduleExitAfterUnhandled();
    return;
  }
  try {
    post({
      type: "log",
      level: "warn",
      message: "Cursor SDK worker caught an unhandled SDK failure.",
      detail: { origin, error: errorMessage(error) },
    });
    const activeRequest = Array.from(activeRequests.entries())
      .reverse()
      .find(([, type]) => type !== "hook_response" && type !== "dispose");
    if (activeRequest) {
      reportRequestFailure(activeRequest[0], error);
    }
  } finally {
    scheduleExitAfterUnhandled();
  }
}

process.on("message", (raw: unknown) => {
  const req = raw as CursorSdkWorkerRequest;
  if (!req || typeof req !== "object" || !("type" in req)) return;
  void (async () => {
    if (req.type === "hook_response") {
      await dispatch(req);
      return;
    }
    activeRequests.set(req.requestId, req.type);
    try {
      const result = await dispatch(req);
      if (!reportedRequests.has(req.requestId)) {
        post({ type: "response", requestId: req.requestId, ok: true, result });
      }
    } catch (error) {
      reportRequestFailure(req.requestId, error);
    } finally {
      activeRequests.delete(req.requestId);
      reportedRequests.delete(req.requestId);
    }
  })();
});

process.on("unhandledRejection", (error) => {
  handleUnhandledWorkerError(error, "unhandledRejection");
});

process.on("uncaughtException", (error) => {
  handleUnhandledWorkerError(error, "uncaughtException");
});

ignoreCursorSdkWorkerPipeErrors(process, [process.stdout, process.stderr]);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => exitWorker(0));
}

process.on("disconnect", () => exitWorker(0));

// Second guard for the `disconnect` event: poll the owner too. The pool puts
// the owner pid in argv; a worker started some other way falls back to the
// parent it booted under.
const ownerPid = readCursorSdkOwnerPid(process.argv) ?? process.ppid;
startParentDeathWatchdog({
  parentPid: ownerPid,
  intervalMs: CURSOR_SDK_OWNER_POLL_MS,
  isAlive: (pid) => cursorSdkOwnerStillOwns({
    ownerPid: pid,
    proc: process,
    platform: process.platform,
    isAlive: processIsAlive,
  }),
  onParentGone: () => exitWorker(0),
});

post({
  type: "log",
  level: "debug",
  message: `Cursor SDK worker booted in ${process.cwd()} (${os.platform()})`,
});
