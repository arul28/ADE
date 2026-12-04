import { randomUUID } from "node:crypto";
import type * as CopilotSdk from "@microsoft/copilot-sdk";
import type {
  CopilotSdkMcpAppsRequest,
  CopilotSdkMcpAppsTools,
  CopilotSdkQueueRequest,
  CopilotSdkQueueResult,
  CopilotSdkSessionConfig,
  CopilotSdkTaskControl,
  CopilotSdkTaskControlResult,
  CopilotSdkWorkerInit,
  CopilotSdkWorkerRequest,
  CopilotSdkWorkerResponse,
  CopilotSdkWaiterType,
} from "./copilotSdkProtocol";
import { COPILOT_PERSON_ATTRIBUTED_WAITERS, COPILOT_SDK_WAITERS } from "./copilotSdkProtocol";
import { loadCopilotSdk } from "../ai/copilotSdkLoader";
import { BRAND } from "../../../shared/brand";
import { copilotFusionTierOf } from "../../../shared/copilotAutoTier";
import { withDaexEnvAliases } from "../../../shared/envAliases";

// The SDK starts the agent from this process's env: it carries every ADE_X
// also as DAEX_X (envAliases.ts).
withDaexEnvAliases(process.env);

type Client = InstanceType<typeof CopilotSdk.CopilotClient>;
type Session = Awaited<ReturnType<Client["createSession"]>>;
type ReasoningEffort = NonNullable<CopilotSdk.SessionInferenceOptions["reasoningEffort"]>;
type SessionOptions = CopilotSdk.CreateSessionOptions & CopilotSdk.ResumeSessionOptions;
/** How a person's answer on ADE's card is labeled (SDK createAttributedResult). */
const PERSON_DECISION: CopilotSdk.PermissionDecisionContext = {
  source: "human_response",
  responseCapability: "interactive",
  surface: "sdk",
  outcome: "prompted_user",
};

/**
 * Efforts are the model's own strings since SDK 1.0.34 (`none`, `minimal`, a
 * BYOK provider's levels). The chat already holds only a level its model
 * lists (validateSessionReasoningEffort), so any non-empty one is passed on.
 */
function reasoningEffort(value: string | null | undefined): ReasoningEffort | undefined {
  const effort = value?.trim();
  return effort ? effort : undefined;
}
type UserInputResponse = { answer: string; wasFreeform: boolean };
type McpAuthResult = { kind: "cancelled" } | { kind: "token"; accessToken: string; expiresIn: number };
let client: Client | null = null;

/** The named connection a Custom provider's sessions route through. Cannot contain `/`. */
const CUSTOM_PROVIDER_NAME = "ade-route";
type CustomRoute = { provider: CopilotSdk.NamedProviderConfig; model?: CopilotSdk.ProviderModelConfig };
/**
 * A Custom provider's endpoint for this runtime's sessions, from the
 * `COPILOT_PROVIDER_*` env its preset set (harnessRouteLaunch.ts). The Copilot
 * CLI reads those itself; the SDK runtime does not (it still asks for a GitHub
 * login), so every session it creates or resumes names the provider instead.
 * SDK 2 takes a named connection plus a model definition that owns the
 * limits; CAPI is switched off so the route never falls back to GitHub's
 * models, and the connection is the default for the route's bare model name.
 */
let customRoute: CustomRoute | undefined;

function customRouteFromEnv(env: Record<string, string | undefined>): CustomRoute | undefined {
  const baseUrl = env.COPILOT_PROVIDER_BASE_URL?.trim();
  if (!baseUrl) return undefined;
  const type = env.COPILOT_PROVIDER_TYPE === "anthropic" || env.COPILOT_PROVIDER_TYPE === "azure" ? env.COPILOT_PROVIDER_TYPE : "openai";
  const maxPrompt = Number(env.COPILOT_PROVIDER_MAX_PROMPT_TOKENS);
  const maxOutput = Number(env.COPILOT_PROVIDER_MAX_OUTPUT_TOKENS);
  const modelId = env.COPILOT_MODEL?.trim();
  const wireModel = env.COPILOT_PROVIDER_WIRE_MODEL?.trim() || modelId;
  return {
    provider: {
      name: CUSTOM_PROVIDER_NAME,
      type,
      baseUrl,
      ...(env.COPILOT_PROVIDER_API_KEY ? { apiKey: env.COPILOT_PROVIDER_API_KEY } : {}),
      ...(type !== "anthropic" ? { wireApi: env.COPILOT_PROVIDER_WIRE_API === "responses" ? "responses" as const : "completions" as const } : {}),
    },
    ...(modelId ? {
      model: {
        provider: CUSTOM_PROVIDER_NAME,
        id: modelId,
        ...(wireModel ? { wireModel } : {}),
        ...(Number.isFinite(maxPrompt) && maxPrompt > 0 ? { maxPromptTokens: maxPrompt } : {}),
        ...(Number.isFinite(maxOutput) && maxOutput > 0 ? { maxOutputTokens: maxOutput } : {}),
      },
    } : {}),
  };
}
const sessions = new Map<string, Session>();
const waiters = new Map<string, { chatId: string; type: CopilotSdkWaiterType; resolve: (value: unknown) => void }>();
let disposed = false;
/**
 * The runtime refused Auto-mode recovery once ("does not support
 * autoModeRecovery"), so this worker's later sessions open without it.
 */
let autoModeRecoveryUnsupported = false;
/**
 * The runtime refused `hooks.enableHostHooks` (it came in runtime 1.0.118; an
 * older runtime still runs while the pinned one downloads), so utility
 * sessions open without it from then on.
 */
let hostHooksOptionUnsupported = false;
/** A title or summary call; the SDK default (60 s) is too tight for a cold runtime. */
const UTILITY_TIMEOUT_MS = 120_000;

function post(message: CopilotSdkWorkerResponse): void {
  if (process.send) process.send(message);
}

function postLog(level: "debug" | "info" | "warn" | "error", message: string, detail?: unknown): void {
  post({ type: "log", level, message, ...(detail === undefined ? {} : { detail }) });
}

function settleWaiters(chatId?: string): void {
  for (const [waiterId, waiter] of waiters) {
    if (chatId && waiter.chatId !== chatId) continue;
    waiter.resolve(COPILOT_SDK_WAITERS[waiter.type].fallback);
    waiters.delete(waiterId);
    if (waiter.type === "shell_auth_request") post({ type: "shell_auth_cancelled", chatId: waiter.chatId, waiterId });
  }
}

function waitFor<T>(type: CopilotSdkWaiterType, chatId: string, request: unknown): Promise<T> {
  const waiterId = randomUUID();
  return new Promise<T>((resolve) => {
    waiters.set(waiterId, { chatId, type, resolve: resolve as (value: unknown) => void });
    post({ type, chatId, waiterId, request } as CopilotSdkWorkerResponse);
  });
}

/**
 * A shell command's password prompt, sent to ADE as what asked (never an
 * answer). Copilot's `signal` aborts once it no longer needs the answer (the
 * command ended or timed out): the prompt is then cancelled and ADE told to
 * close its card. Nothing here logs the prompt or the answer.
 */
function waitForShellAuth(
  chatId: string,
  request: CopilotSdk.ShellAuthenticationRequest,
  signal: AbortSignal,
): Promise<CopilotSdk.ShellAuthenticationResponse> {
  if (signal.aborted) return Promise.resolve({ action: "cancel" });
  const waiterId = randomUUID();
  return new Promise((resolve) => {
    const onAbort = () => {
      if (!waiters.delete(waiterId)) return;
      resolve({ action: "cancel" });
      post({ type: "shell_auth_cancelled", chatId, waiterId });
    };
    waiters.set(waiterId, {
      chatId,
      type: "shell_auth_request",
      resolve: (value) => {
        signal.removeEventListener("abort", onAbort);
        const answer = value as CopilotSdk.ShellAuthenticationResponse | null;
        resolve(answer?.action === "accept" && typeof answer.value === "string" ? { action: "accept", value: answer.value } : { action: "cancel" });
      },
    });
    signal.addEventListener("abort", onAbort, { once: true });
    post({
      type: "shell_auth_request",
      chatId,
      waiterId,
      request: { program: request.program, prompt: request.prompt, inputKind: request.inputKind, command: request.command, cwd: request.cwd },
    });
  });
}

type ForkTarget = { throughEventId?: string; throughMessageText?: string; throughMessageOrdinal?: number };

/**
 * The fork boundary that keeps one user turn and everything it produced:
 * the next top-level `user.message` (the fork excludes the boundary event).
 * Undefined keeps the whole history, when the selected turn is the last one.
 * The turn is found by Copilot's event id, or for older chats by its text: the
 * prompt Copilot recorded can carry ADE's context ahead of what the user typed,
 * so it is matched by suffix, and the ordinal counts the same way.
 */
function forkBoundaryAfterTurn(events: readonly unknown[], target: ForkTarget): string | undefined {
  const roots = events.flatMap((raw, index) => {
    const event = raw as { id?: unknown; type?: unknown; agentId?: unknown; ephemeral?: unknown; checkpoint?: unknown; data?: { content?: unknown; isAutopilotContinuation?: unknown; source?: unknown } };
    // Only prompts start a turn. Autopilot continuations, hidden injections
    // (`source`, e.g. a loaded skill) and ephemeral messages belong to the turn
    // before them, and a journal checkpoint's replayed copy (`checkpoint`,
    // runtime 1.0.112) is not a turn; the same rule picks the turn's id in agentChatService.
    return event.type === "user.message" && !event.agentId && typeof event.id === "string"
      && event.data?.isAutopilotContinuation !== true && !event.data?.source && event.ephemeral !== true && event.checkpoint !== true
      ? [{ index, id: event.id, text: typeof event.data?.content === "string" ? event.data.content.trim() : "" }]
      : [];
  });
  const wanted = target.throughMessageText?.trim();
  const selected = target.throughEventId
    ? roots.find((root) => root.id === target.throughEventId)
    : wanted ? roots.filter((root) => root.text.endsWith(wanted))[target.throughMessageOrdinal ?? 0] : undefined;
  if (!selected) throw new Error(`Could not map the selected ${BRAND.NAME} turn to a Copilot user event; fork the full chat instead.`);
  return roots.find((root) => root.index > selected.index)?.id;
}

function requireSession(chatId: string): Session {
  const session = sessions.get(chatId);
  if (!session) throw new Error("Copilot session is not open.");
  return session;
}

/**
 * One MCP Apps request on a live session (`session.rpc.mcp.apps`). The app's
 * own server is its origin: Copilot rejects a call whose origin differs.
 */
async function runCopilotMcpApps(session: Session, request: CopilotSdkMcpAppsRequest): Promise<unknown> {
  const apps = session.rpc.mcp.apps;
  if (request.op === "readResource") {
    return apps.readResource({ serverName: request.serverName, uri: request.uri });
  }
  if (request.op === "callTool") {
    return apps.callTool({
      serverName: request.serverName,
      originServerName: request.serverName,
      toolName: request.toolName,
      arguments: request.arguments as Record<string, CopilotSdk.JsonValue>,
    });
  }
  const servers = (await session.rpc.mcp.list()).servers ?? [];
  const listed: CopilotSdkMcpAppsTools = [];
  for (const server of servers) {
    if (server.status !== "connected") continue;
    try {
      const result = await apps.listTools({ serverName: server.name, originServerName: server.name });
      listed.push({ server: server.name, tools: (result.tools ?? []) as Array<Record<string, unknown>> });
    } catch (error) {
      postLog("debug", "Copilot MCP Apps tool list failed", { server: server.name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return listed;
}

/**
 * Strict MCP for one chat: every server Copilot would load on its own (its
 * user config, the workspace's `.mcp.json`, plugins) except the ones the
 * caller supplied, as `mcp.disabledServers`. Copilot's built-in servers stay.
 * Config discovery alone is not isolation (the runtime still loads
 * `mcp-config.json`), so both lists are read; a failed read fails the open.
 */
async function strictMcpDisabledServers(copilot: Client, config: CopilotSdkSessionConfig): Promise<string[]> {
  const supplied = new Set(Object.keys(config.mcpServers ?? {}));
  let names: string[];
  try {
    const [configured, discovered] = await Promise.all([
      copilot.rpc.mcp.config.list(),
      copilot.rpc.mcp.discover({ workingDirectory: config.cwd }),
    ]);
    names = [
      ...Object.keys(configured?.servers ?? {}),
      ...(discovered.servers ?? []).filter((server) => server.source !== "builtin").map((server) => server.name),
    ];
  } catch (error) {
    throw new Error(`Could not list Copilot's own MCP servers, so this chat's strict MCP setting cannot be applied: ${error instanceof Error ? error.message : String(error)}`);
  }
  const disabled = [...new Set(names)].filter((name) => !supplied.has(name));
  postLog("debug", "Copilot strict MCP", { chatId: config.chatId, disabled });
  return disabled;
}

/** Copilot's predicted AI-credit limit for this session, as one line; null when it has none (Auto not resolved yet, no model). */
async function copilotLimitPredictionLine(session: Session): Promise<string | null> {
  try {
    const predicted = await session.rpc.limitPrediction.predict({});
    if (predicted.kind !== "available") return null;
    const { prediction } = predicted;
    const tiers = prediction.tiers
      .map((tier) => `${tier.tier.replace(/_/g, " ")} ${tier.cap}`)
      .join(", ");
    return `Predicted session limit for ${prediction.modelId}: ${prediction.recommendedCap} AI credits recommended${tiers ? ` (${tiers})` : ""}.`;
  } catch (error) {
    postLog("debug", "Copilot limit prediction failed", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** Change one message on Copilot's own queue, found by its message id. */
async function changeCopilotQueue(session: Session, request: CopilotSdkQueueRequest): Promise<CopilotSdkQueueResult> {
  const queue = session.rpc.queue;
  const order = async () => ((await queue.pendingItems()).items ?? [])
    .flatMap((item) => (item.kind === "message" && item.messageId ? [item.messageId] : []));
  const item = ((await queue.pendingItems()).items ?? []).find((entry) => entry.messageId === request.messageId);
  if (!item) return { queued: false, done: false, order: await order() };
  let done: boolean;
  if (request.op === "move") done = (await queue.moveItem({ id: item.id, toPosition: request.toPosition })).changed;
  else if (request.op === "remove") done = (await queue.removeAt({ id: item.id })).removed;
  else if (request.op === "sendNow") done = (await queue.sendNow({ id: item.id })).steered;
  else done = (await queue.updateText({ id: item.id, prompt: request.text })).updated;
  return { queued: true, done, order: await order() };
}

/**
 * Stop or message one background task. DAEX's subagent row carries the
 * `subagent.*` event's agent id, which is the task id or, on some builds, the
 * tool call that started it, so the task is looked up by either in
 * `tasks.list` first.
 */
async function controlCopilotTask(session: Session, control: CopilotSdkTaskControl): Promise<CopilotSdkTaskControlResult> {
  const tasks = (await session.rpc.tasks.list()).tasks ?? [];
  const task = tasks.find((entry) => entry.id === control.taskId)
    ?? tasks.find((entry) => "toolCallId" in entry && entry.toolCallId === control.taskId);
  if (!task) return { done: false, reason: "Copilot is not tracking that task." };
  if (control.action === "cancel") {
    const result = await session.rpc.tasks.cancel({ id: task.id });
    return result.cancelled ? { done: true } : { done: false, reason: "Copilot did not cancel the task." };
  }
  if (task.type !== "agent") return { done: false, reason: "Only a Copilot agent task can take a message." };
  const result = await session.rpc.tasks.sendMessage({ id: task.id, message: control.message });
  return result.sent ? { done: true } : { done: false, reason: result.error ?? "Copilot did not deliver the message." };
}

/**
 * Put a session at one of ADE's Copilot levels and report the permission mode
 * Copilot actually holds. Plan is a session mode, not a permission mode: it
 * also drops approvals to manual (a chat that was at Full-auto would otherwise
 * plan under allow-all and never ask), and leaving it restores the
 * interactive session. Assisted that the plan refuses falls back to manual.
 */
/** Copilot's permission mode for one of ADE's levels; Plan asks for everything. */
function copilotPermissionMode(level: string | undefined): NonNullable<CopilotSdk.SessionPermissionOptions["mode"]> {
  return level === "assisted" ? "assisted" : level === "full-auto" ? "allow-all" : "manual";
}

async function applyPermissionMode(session: Session, chatId: string, level: string | undefined): Promise<{ mode: string; error: string | null }> {
  const plan = level === "plan";
  await session.rpc.mode.set({ mode: plan ? "plan" : "interactive" });
  const requested = copilotPermissionMode(level);
  let error: string | null = null;
  try {
    await session.rpc.permissions.setMode({ mode: requested });
  } catch (cause) {
    if (requested !== "assisted") throw cause;
    error = cause instanceof Error ? cause.message : String(cause);
    await session.rpc.permissions.setMode({ mode: "manual" });
  }
  const mode = (await session.rpc.permissions.getMode()).mode;
  postLog(error ? "warn" : "info", error ? "Copilot Assisted mode rejected; using Ask" : "Copilot permission mode applied", { chatId, requested, mode, ...(error ? { sdkError: error } : {}) });
  return { mode, error };
}

/**
 * Where a session's models come from. A Custom provider's chat uses only its
 * route (CAPI off, the route's connection as default). Any other chat uses
 * GitHub's models; a resume says so explicitly, because routing persists with
 * the session and a chat opened once on a route must not keep it.
 */
function sessionRouting(config: CopilotSdkSessionConfig, resume: boolean): Pick<SessionOptions, "model" | "inference" | "github"> {
  const selected = config.model && config.model !== "auto" ? config.model : undefined;
  if (customRoute) {
    return {
      // With CAPI off the runtime needs a model named; the route's own is the fallback.
      model: selected ?? customRoute.model?.id,
      inference: {
        providers: [customRoute.provider],
        models: customRoute.model ? [customRoute.model] : [],
        defaultProvider: CUSTOM_PROVIDER_NAME,
      },
      github: { capi: { enabled: false } },
    };
  }
  // Auto with a tier: a Fusion tier is `model: "fusion"` plus `fusionTier`
  // (the CLI's `--model fusion --fusion-tier`; the stored model id stays
  // `auto`); Intelligence is an Auto preference, `autoTier`. The two options
  // cannot be combined. Auto without a tier is still `model: "auto"`: no
  // model at all is the account's default model (Claude Sonnet 5.5 on a live
  // Enterprise seat, runtime 1.0.120), not Auto, and a later tier switch
  // then fails ("requires the selected model to be `auto`").
  const auto = !selected;
  const fusionTier = auto ? copilotFusionTierOf(config.autoTier) : null;
  const capi: CopilotSdk.CapiSessionOptions = {
    ...(resume ? { enabled: true } : {}),
    ...(fusionTier ? { fusionTier } : auto && config.autoTier ? { autoTier: config.autoTier } : {}),
  };
  return {
    model: fusionTier ? "fusion" : auto ? "auto" : selected,
    ...(resume ? { inference: { defaultProvider: null } } : {}),
    ...(Object.keys(capi).length ? { github: { capi } } : {}),
  };
}

function sessionConfig(config: CopilotSdkSessionConfig, resume = false, autoModeRecovery = false): SessionOptions {
  const routing = sessionRouting(config, resume);
  const interactive = !config.utility;
  const effort = reasoningEffort(config.reasoningEffort);
  return {
    sessionId: config.sessionId,
    // Recorded as `client_name` in the session's `workspace.yaml` (on create
    // only; a resume keeps the CLI's own name), which is how session import
    // tells ADE's chats apart from the user's CLI sessions in the shared store.
    clientName: "ade",
    workingDirectory: config.cwd,
    model: routing.model,
    systemMessage: config.systemMessage ? { mode: "append", content: config.systemMessage } : undefined,
    // Interactive chats inherit workspace `.mcp.json` like the Copilot CLI.
    // Utility sessions must remain isolated from user/workspace/plugin MCP.
    enableConfigDiscovery: interactive,
    inference: {
      ...routing.inference,
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(config.contextTier ? { contextTier: config.contextTier } : {}),
    },
    ...(routing.github ? { github: routing.github } : {}),
    events: { streaming: true },
    ...(config.skillDirectories ? { skills: { directories: config.skillDirectories } } : {}),
    mcp: {
      ...(config.mcpServers ? { servers: config.mcpServers } : {}),
      ...(config.disabledMcpServers ? { disabledServers: config.disabledMcpServers } : {}),
      // MCP Apps: DAEX renders `ui://` pages (`mcpAppHost.ts`). The runtime
      // keeps the opt-in only behind its `MCP_APPS` flag; the open result
      // says whether it did (`capabilities.ui.mcpApps`).
      ...(interactive ? { enableApps: true } : {}),
      onAuthRequest: interactive
        ? (request) => waitFor<McpAuthResult>("mcp_auth_request", config.chatId, request)
        : async () => ({ kind: "cancelled" as const }),
    },
    // Rewind needs Copilot to snapshot file changes per turn.
    filesystem: { trackFileChanges: interactive },
    state: {
      infiniteSessions: interactive
        ? { enabled: true, ...(config.backgroundCompactionThreshold ? { backgroundCompactionThreshold: config.backgroundCompactionThreshold } : {}) }
        : { enabled: false },
    },
    // Image generation is on in Copilot's own CLI (its `imageGeneration`
    // setting defaults to true) but off unless an SDK host opts in. Its
    // `image_generation` tool saves each image and names it in a `saved_to:`
    // line, which the chat's media card reads (`generatedMediaFromToolResult`).
    // The opt-in is not persisted, so a resume supplies it again (off is sent
    // too, so a resumed session drops it). Copilot has no image generation on
    // a custom (BYOK) route. The machine's provider settings can turn it off.
    //
    // `change_session_directory` (the user's `sessionDirectoryTool` setting in
    // the shared ~/.copilot, honored by SDK sessions since runtime 1.0.119)
    // would move the agent out of its lane's worktree, so it is never offered.
    // Utility sessions also skip the user's and plugins' hooks and startup
    // prompts, as they skip their MCP servers.
    ...(interactive
      ? {
        tools: {
          ...(customRoute ? {} : { imageGeneration: { enabled: config.imageGeneration !== false } }),
          excludedTools: ["change_session_directory"],
        },
      }
      : {
        tools: { availableTools: [] },
        instructions: { skipCustomInstructions: true },
        ...(hostHooksOptionUnsupported ? {} : { hooks: { enableHostHooks: false } }),
      }),
    permissions: {
      onRequest: interactive
        // The safety judge's recommendation (`assistedApproval`), managed policy
        // and the session-approval data live on the invocation's `promptRequest`.
        ? (request, invocation) => waitFor<CopilotSdk.PermissionRequestResult>(
          "permission_request",
          config.chatId,
          invocation.promptRequest ? { ...request, promptRequest: invocation.promptRequest } : request,
        )
        : () => ({ kind: "reject" as const }),
      // The level's permission mode is in place before the first turn, so a
      // resumed session never runs in the mode it was saved with (runtime
      // 1.0.112+). Plan mode, and the check of what Copilot accepted, still
      // follow after open (applyPermissionMode).
      ...(interactive && config.permissionMode ? { mode: copilotPermissionMode(config.permissionMode) } : {}),
    },
    ...(interactive ? {
      interaction: {
        onUserInputRequest: (request) => waitFor<UserInputResponse>("user_input_request", config.chatId, request),
        // An eligible rate limit asks whether to continue on Auto instead of
        // waiting for the limit to reset.
        onAutoModeSwitchRequest: (request) => waitFor<CopilotSdk.AutoModeSwitchResponse>("auto_mode_switch_request", config.chatId, request),
        // MCP servers can ask the user for structured input (form or URL).
        onElicitationRequest: (request) => waitFor<CopilotSdk.ElicitationResult>("elicitation_request", config.chatId, request),
        onExitPlanModeRequest: (request) => waitFor("exit_plan_request", config.chatId, request),
        // A command's password prompt (`sudo -A`, `ssh`, git over HTTPS) goes
        // to the person instead of failing for lack of a terminal. ADE cancels
        // it when nobody can answer.
        onShellAuthenticationRequest: (request, { signal }) => waitForShellAuth(config.chatId, request, signal),
        // A request that hits a rate limit mid-turn can continue on Auto in the
        // same turn once the person agrees on the auto-mode-switch card. Only
        // where the runtime acknowledges it (see `create`/`resume` below).
        ...(autoModeRecovery ? { autoModeRecovery: true } : {}),
      },
    } : {}),
  };
}

function watchSession(chatId: string, session: Session): void {
  session.on((event) => {
    if (event.type === "session.task_complete") {
      postLog("info", "Copilot task completion event", {
        chatId,
        success: event.data.success,
        hasSummary: typeof event.data.summary === "string" && event.data.summary.length > 0,
      });
    }
    post({ type: "event", chatId, event });
    if (event.type === "session.todos_changed") {
      void session.rpc.plan.readSqlTodos().then((todos) => post({ type: "event", chatId, event: { type: "ade.todos", data: todos } }))
        .catch((error) => postLog("warn", "Could not read Copilot todos", { error: error instanceof Error ? error.message : String(error) }));
    }
  });
}

async function initialize(payload: CopilotSdkWorkerInit): Promise<unknown> {
  const sdk = await loadCopilotSdk();
  customRoute = customRouteFromEnv(payload.baseEnv);
  client = new sdk.CopilotClient({
    // CLI-like tools and defaults; SDK 2 has no default mode, and 1.x behaved like this.
    mode: "coding-agent",
    // A child process, never SDK 2's default of hosting the runtime inside this
    // worker: ADE runs its own pinned runtime with its own env and home.
    runtime: sdk.RuntimeConnection.forSpawnedStdio({
      path: payload.cliPath,
      env: withDaexEnvAliases(Object.fromEntries(Object.entries(payload.baseEnv).filter((entry): entry is [string, string] => typeof entry[1] === "string"))),
      baseDirectory: payload.baseDirectory,
    }),
    github: { useLoggedInUser: true },
    observability: { logLevel: "error" },
  });
  try {
    await client.start();
  } catch (error) {
    // ADE's pinned runtime matches its SDK; only a COPILOT_EXECUTABLE override
    // can speak another protocol, and the SDK's own message does not say so.
    const message = error instanceof Error ? error.message : String(error);
    if (/protocol version mismatch/i.test(message)) throw new Error(`${message} COPILOT_EXECUTABLE names a Copilot that does not match ${BRAND.NAME}'s Copilot SDK.`);
    throw error;
  }
  const status = await client.getStatus();
  disposed = false;
  return status;
}

async function dispatch(req: CopilotSdkWorkerRequest): Promise<unknown> {
  if (req.type === "respond_permission" || req.type === "respond_user_input" || req.type === "respond_mcp_auth" || req.type === "respond_exit_plan"
    || req.type === "respond_auto_mode_switch" || req.type === "respond_elicitation" || req.type === "respond_shell_auth") {
    const waiter = waiters.get(req.payload.waiterId);
    if (waiter) {
      const result = req.type === "respond_user_input" ? req.payload.response : req.payload.result;
      waiters.delete(req.payload.waiterId);
      const byPerson = "byPerson" in req.payload && req.payload.byPerson === true && COPILOT_PERSON_ATTRIBUTED_WAITERS.has(waiter.type);
      waiter.resolve(byPerson ? (await loadCopilotSdk()).createAttributedResult(result as never, PERSON_DECISION) : result);
    }
    return {};
  }
  if (req.type === "init") return initialize(req.payload);
  if (req.type === "dispose") {
    disposed = true;
    settleWaiters();
    for (const session of sessions.values()) await session.disconnect().catch(() => undefined);
    sessions.clear();
    await client?.stop().catch(() => undefined);
    client = null;
    if (process.connected) process.disconnect();
    return {};
  }
  if (!client || disposed) throw new Error("Copilot SDK worker is not initialized.");
  if (req.type === "auth") return client.getAuthStatus();
  if (req.type === "models") {
    // The same `models.list` the SDK's listModels reads, kept whole: its
    // `auto` metadata says which Auto profiles (Fusion tiers) this account
    // may pick, which listModels drops.
    const list = await client.rpc.models.list({});
    return { models: list.models ?? [], auto: list.auto ?? null };
  }
  // The account this runtime signs in with (an env token, Copilot's own login,
  // else the GitHub CLI's), with its Copilot user record: plan and quota.
  if (req.type === "current_auth") return client.rpc.account.getCurrentAuth();
  if (req.type === "account_logout") return client.rpc.account.logout({ authInfo: { type: "user", ...req.payload } });
  if (req.type === "create" || req.type === "resume") {
    const resume = req.type === "resume" && Boolean(req.payload.sessionId);
    const payload = req.payload.strictMcp && !req.payload.utility
      ? { ...req.payload, disabledMcpServers: [...new Set([...(req.payload.disabledMcpServers ?? []), ...await strictMcpDisabledServers(client, req.payload)])] }
      : req.payload;
    const opener = client;
    const open = (withRecovery: boolean) => {
      const config = sessionConfig(payload, resume, withRecovery);
      return resume && payload.sessionId
        ? opener.resumeSession(payload.sessionId, { ...config, continuePendingWork: false })
        : opener.createSession(config);
    };
    // Auto-mode recovery is enrolled only where the runtime acknowledges it:
    // an unsupported enrollment rejects the open (the SDK detaches the
    // session), so that answer reopens without it, once per worker.
    let recovery = !payload.utility && !customRoute && !autoModeRecoveryUnsupported;
    let session: Session;
    try {
      session = await open(recovery);
    } catch (error) {
      if (!recovery || !/does not support autoModeRecovery/i.test(error instanceof Error ? error.message : String(error))) throw error;
      autoModeRecoveryUnsupported = true;
      recovery = false;
      postLog("info", "Copilot runtime does not support Auto-mode recovery; opening without it", { chatId: payload.chatId });
      session = await open(false);
    }
    const autoModeRecovery = recovery && session.capabilities.ui?.autoModeRecovery === true;
    const { mode: permissionMode, error: permissionError } = await applyPermissionMode(session, req.payload.chatId, req.payload.permissionMode);
    sessions.set(req.payload.chatId, session);
    watchSession(req.payload.chatId, session);
    postLog("debug", "Copilot session options applied", {
      chatId: req.payload.chatId,
      contextTier: req.payload.contextTier ?? "default",
      autoTier: req.payload.autoTier ?? null,
      autoModeRecovery,
      resumed: req.type === "resume",
    });
    return {
      sessionId: session.sessionId,
      events: await session.getEvents(),
      permissionMode,
      permissionError,
      autoModeRecovery,
      mcpApps: session.capabilities.ui?.mcpApps === true,
    };
  }
  if (req.type === "send") {
    const session = requireSession(req.payload.chatId);
    return {
      result: await session.send({
        prompt: req.payload.prompt,
        attachments: req.payload.attachments,
        mode: req.payload.mode,
        ...(req.payload.agentMode ? { agentMode: req.payload.agentMode } : {}),
        ...(req.payload.displayPrompt ? { displayPrompt: req.payload.displayPrompt } : {}),
      }),
    };
  }
  if (req.type === "set_model") {
    const session = requireSession(req.payload.chatId);
    const effort = reasoningEffort(req.payload.reasoningEffort);
    // Auto on a Fusion tier is `setModel("fusion", { fusionTier })`.
    const auto = req.payload.model === "auto";
    const fusionTier = auto ? copilotFusionTierOf(req.payload.autoTier) : null;
    await session.setModel(fusionTier ? "fusion" : req.payload.model, {
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(req.payload.contextTier ? { contextTier: req.payload.contextTier } : {}),
      ...(fusionTier ? { fusionTier } : auto && req.payload.autoTier !== undefined ? { autoTier: req.payload.autoTier } : {}),
    });
    postLog("debug", "Copilot model options applied", {
      chatId: req.payload.chatId,
      model: req.payload.model,
      contextTier: req.payload.contextTier ?? "default",
      autoTier: req.payload.autoTier ?? null,
    });
    return {};
  }
  if (req.type === "set_auto_tier") {
    const session = requireSession(req.payload.chatId);
    const fusionTier = copilotFusionTierOf(req.payload.autoTier);
    const result = fusionTier ? await session.setFusionTier(fusionTier) : await session.setAutoTier(req.payload.autoTier);
    postLog("debug", "Copilot Auto tier selection", { chatId: req.payload.chatId, requested: req.payload.autoTier, status: result.status });
    return result;
  }
  if (req.type === "set_permission_mode") {
    const session = requireSession(req.payload.chatId);
    return applyPermissionMode(session, req.payload.chatId, req.payload.permissionMode);
  }
  if (req.type === "fork_session") {
    const session = requireSession(req.payload.chatId);
    const throughTurn = req.payload.throughEventId || req.payload.throughMessageText !== undefined;
    const toEventId = throughTurn ? forkBoundaryAfterTurn(await session.getEvents(), req.payload) : undefined;
    const result = await client.rpc.sessions.fork({ sessionId: req.payload.sessionId, ...(toEventId ? { toEventId } : {}) });
    const forkedId = result.sessionId?.trim();
    if (!forkedId) throw new Error("Copilot fork did not return a new session id.");
    return forkedId;
  }
  if (req.type === "ephemeral_query") {
    // Copilot's own quick question: answered from the conversation with no
    // tools, and never added to the session's history.
    const session = requireSession(req.payload.chatId);
    return session.rpc.ui.ephemeralQuery({ question: req.payload.question });
  }
  if (req.type === "import_conversation") {
    const session = requireSession(req.payload.chatId);
    await session.rpc.history.importConversation({
      events: req.payload.messages.map((message, index) => message.role === "user"
        ? { type: "user.message" as const, data: { content: message.text } }
        : { type: "assistant.message" as const, data: { messageId: `daex-imported-${Date.now()}-${index}`, content: message.text } }),
    });
    return {};
  }
  if (req.type === "rewind") {
    const session = requireSession(req.payload.chatId);
    if (req.payload.action === "list") return session.rpc.history.listRewindPoints();
    if (!req.payload.eventId) throw new Error("Copilot rewind requires an event id.");
    if (req.payload.action === "preview") return session.rpc.history.previewRewind({ eventId: req.payload.eventId });
    return session.rpc.history.rewind({ eventId: req.payload.eventId, mode: "conversation-and-files" });
  }
  if (req.type === "commands") {
    // Copilot's own slash commands and the skills it loaded, as its CLI lists them.
    const session = requireSession(req.payload.chatId);
    return session.rpc.commands.list({ includeBuiltins: true, includeSkills: true, includeClientCommands: false });
  }
  if (req.type === "command") {
    const session = requireSession(req.payload.chatId);
    const result = await session.rpc.commands.invoke({ name: req.payload.name, ...(req.payload.input ? { input: req.payload.input } : {}) });
    // `/usage` also says how many AI credits Copilot predicts this session
    // needs (`limitPrediction.predict`, SDK 2.0.4), what its own CLI offers
    // when it sets a session limit.
    if (req.payload.name === "usage" && result && typeof result === "object" && (result as { kind?: unknown }).kind === "text") {
      const line = await copilotLimitPredictionLine(session);
      if (line) return { ...result, text: `${(result as { text: string }).text}\n\n${line}` };
    }
    return result;
  }
  if (req.type === "usage_metrics") {
    const session = requireSession(req.payload.chatId);
    return session.rpc.usage.getMetrics();
  }
  if (req.type === "task_control") {
    return controlCopilotTask(requireSession(req.payload.chatId), req.payload);
  }
  if (req.type === "mcp_apps") {
    return runCopilotMcpApps(requireSession(req.payload.chatId), req.payload);
  }
  if (req.type === "abort") {
    settleWaiters(req.payload.chatId);
    const session = sessions.get(req.payload.chatId);
    // Keeping the queue: Copilot runs what it holds as the next turn once
    // the interrupted one unwinds (DAEX follows that turn). A plain abort
    // clears the queue.
    const kept = session && req.payload.keepQueue
      ? await session.rpc.interruptMainTurn({ flushQueued: true }).then(() => true, (error: unknown) => {
        postLog("warn", "Copilot interruptMainTurn failed; aborting instead", { chatId: req.payload.chatId, error: error instanceof Error ? error.message : String(error) });
        return false;
      })
      : false;
    if (!kept) await session?.abort().catch(() => undefined);
    // Background agents (task-registry subagents, sidekicks, and the shells
    // they attached) can outlive the turn; this stops them too.
    if (session && req.payload.stopBackground) {
      const stopped = await session.rpc.cancelAllBackgroundAgents().catch((error: unknown) => {
        postLog("warn", "Copilot background agents could not be stopped", { chatId: req.payload.chatId, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      if (stopped !== null) postLog("debug", "Copilot background agents stopped", { chatId: req.payload.chatId, cancelled: stopped });
    }
    return {};
  }
  if (req.type === "schedule_stop") {
    return requireSession(req.payload.chatId).rpc.schedule.stop({ id: req.payload.id });
  }
  if (req.type === "queue") {
    return changeCopilotQueue(requireSession(req.payload.chatId), req.payload);
  }
  if (req.type === "subagent_events") {
    // A subagent's own events carry its id on the envelope; root events have none.
    const events = await requireSession(req.payload.chatId).getEvents();
    return events.filter((event) => (event as { agentId?: unknown }).agentId === req.payload.agentId);
  }
  if (req.type === "disconnect") { settleWaiters(req.payload.chatId); await sessions.get(req.payload.chatId)?.disconnect().catch(() => undefined); sessions.delete(req.payload.chatId); return {}; }
  if (req.type === "utility") {
    const id = `ade-utility-${randomUUID()}`;
    // Config discovery is not sufficient isolation: the CLI still materializes
    // servers from COPILOT_HOME/mcp-config.json when discovery is disabled.
    // Read the server-level config before creating a session and explicitly
    // disable every user-configured server. If the read fails, fail closed.
    const userMcpConfig = await client.rpc.mcp.config.list();
    const configuredServers = userMcpConfig?.servers;
    if (!configuredServers || typeof configuredServers !== "object" || Array.isArray(configuredServers)) {
      throw new Error("Could not safely enumerate Copilot user MCP servers for a utility session.");
    }
    const configuredNames = Object.keys(configuredServers);
    const owner = client;
    const open = () => owner.createSession(sessionConfig({
      chatId: id,
      sessionId: id,
      cwd: req.payload.cwd,
      model: req.payload.model,
      reasoningEffort: req.payload.model && req.payload.model !== "auto" ? req.payload.reasoningEffort : undefined,
      systemMessage: req.payload.systemMessage,
      disabledMcpServers: configuredNames,
      utility: true,
    }));
    let session: Session;
    // Utility requests overlap: another one can set the flag while this opens,
    // so retry by whether this open sent the option.
    const sentHostHooks = !hostHooksOptionUnsupported;
    try {
      session = await open();
    } catch (error) {
      if (!sentHostHooks || !/Unknown session option 'hooks\.enableHostHooks'/i.test(error instanceof Error ? error.message : String(error))) throw error;
      hostHooksOptionUnsupported = true;
      postLog("info", "Copilot runtime does not take hooks.enableHostHooks; utility sessions open without it");
      session = await open();
    }
    try {
      const materialized = await session.rpc.mcp.list();
      postLog("debug", "Copilot utility MCP isolation", {
        configuredNames,
        serverStates: (materialized.servers ?? []).map((server) => ({ name: server.name, status: server.status })),
      });
      return await session.sendAndWait(req.payload.prompt, UTILITY_TIMEOUT_MS);
    } finally {
      await client.deleteSession(session.sessionId).catch(() => undefined);
    }
  }
  throw new Error(`Unsupported Copilot SDK worker request: ${(req as { type: string }).type}`);
}

process.on("message", (raw: unknown) => {
  const req = raw as CopilotSdkWorkerRequest;
  if (!req || typeof req !== "object" || typeof req.requestId !== "string") return;
  void dispatch(req).then(
    (result) => post({ type: "response", requestId: req.requestId, ok: true, result }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      // The parent gets the failure in the response and shows or handles it; only
      // crashes are errors here (they become Sentry issues in the pool).
      postLog("warn", "Copilot SDK worker request failed", { type: req.type, error: message });
      post({ type: "response", requestId: req.requestId, ok: false, error: message });
    },
  );
});

process.once("disconnect", () => { settleWaiters(); void dispatch({ type: "dispose", requestId: "disconnect" }); });
process.on("unhandledRejection", (reason) => { postLog("error", "Unhandled rejection in Copilot SDK worker", { error: reason instanceof Error ? reason.message : String(reason) }); process.exit(1); });
process.on("uncaughtException", (error) => { postLog("error", "Uncaught exception in Copilot SDK worker", { error: error.message, stack: error.stack }); process.exit(1); });

