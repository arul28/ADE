/**
 * Qwen Code dialect. `qwen --acp`, npm package `@qwen-code/qwen-code`.
 *
 * Live handshakes on 0.22.3, 0.25.0 and 0.28.7 are identical apart from the
 * version string: `loadSession`, session list/resume, image + audio prompts,
 * MCP http/sse, `session/set_config_option` for mode/model/reasoning_effort.
 * Slash via `available_commands_update`. The 0.24.0 handshake captured earlier
 * had the same shape. 0.28.7 resumes and loads a 0.25.0 session in the same
 * home, and its `session/new` adds a `workflow_mode` option and a
 * `_meta.generatedUi` status (MCP Apps, off unless the client sends
 * `clientCapabilities._meta["qwen.mcpAppHost"]`); ADE uses neither yet. The
 * app host is not sent on purpose: ACP has no `ui://` resource read and app
 * tool calls need Qwen's private parent secret (`PROVIDER_MEDIA.qwen.mcpApps`).
 *
 * None of 0.22.3, 0.25.0 and 0.28.7 advertises `session/close`, and a dummy
 * `session/close` is -32601 on all. Ending a chat therefore ends the process
 * (one process per session), using the private-process posture required by
 * this dialect. Qwen follows the handshake so leaked agent sessions cannot pile
 * up in a pooled process. Before the kill DAEX sends Qwen's own extension
 * close, `qwen/control/session/close` (0.29.1), so the session is saved
 * (`closeBeforeKill`); a build without it answers -32601 and is killed anyway.
 *
 * Cancel is a **notification**, not a request: every version answers a
 * `session/cancel` request with -32601 and registers only the notification
 * handler. ADE sends the notification directly.
 *
 * `QWEN_HOME` names the config directory, in the same shape as `CODEX_HOME`.
 *
 * `qwen auth` is removed. Unauthenticated `session/new` is -32000
 * "Authentication required: Use Qwen Code CLI to authenticate first." on
 * 0.22.3 and 0.25.0, and "Authentication required: Use /auth to sign in or
 * configure a model first." on 0.28.7; ADE matches the shared prefix. The
 * advertised method set varies by version: 0.22.3, 0.25.0 and 0.28.7
 * advertise only `openai`, while 0.24.0 also advertised `openai-responses`
 * (all use `OPENAI_API_KEY`). The `qwen-oauth` and `qwen-subscription`
 * (0.26.8+) sign-ins happen in the TUI's `/auth`, not over ACP. ADE selects the stable
 * `openai` probe, which every version advertises, and does not write
 * `~/.qwen`, reusing whatever the Qwen CLI already has.
 *
 * `QWEN_CODE_SYSTEM_DEFAULTS_PATH` is how ADE's bundled agent skills reach a
 * Qwen session through Qwen's own `skills.directories` discovery — still
 * without writing `~/.qwen`, because the file it names is ADE's own. The
 * caller writes it; see `qwenSkillDefaults.ts` for the mechanism and for what
 * was verified in the bundle.
 *
 * ## Usage
 *
 * `usage_update { used, size }` is context occupancy, sent after each main
 * request. Token totals are not on the wire: Qwen appends one row per model
 * request to its own `usage/token-usage-YYYY-MM.jsonl`, and ADE reads the
 * turn's rows back after the turn (`qwenUsageLedger.ts`), so the totals are
 * `derived`. `qwen/notify/session/model-update { currentModelId }` names the
 * model after a switch. Qwen's ACP model ids carry the auth type as a suffix
 * (`gpt-5.5(openai)`), which ADE strips to the plain model name.
 *
 * ## Model selection
 *
 * Verified with no-prompt sessions on 0.22.3, 0.25.0 and 0.28.7: `session/new`
 * advertises the `model` option with the suffixed ids of the models in Qwen's
 * settings. `session/set_config_option` takes the suffixed id and the bare id
 * (`gpt-5.5`) alike. A model that is not configured for the auth type is
 * -32603 `Model '<id>' not found for authType 'openai'`, and the session stays
 * on its model. The coordinator matches ADE's id against the advertised ids
 * with `qwenModelIdFromAgent`, sends the advertised id, and sends nothing for
 * a model Qwen does not offer. An unknown `reasoning_effort` value is -32602.
 */

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpBackgroundReportTurn,
  type AcpGoalControl,
  type AcpGoalStatus,
  type AcpRewind,
  type AcpStopAllBackground,
  type AcpSubagentStop,
  type AcpSubagentTracker,
  type AcpSpawnContext,
  type AcpSpawnPlan,
  type AcpTelemetrySignal,
} from "../acpHostTypes";
import {
  ADE_CLIENT_INFO,
  extensionMethodVariants,
  extensionSessionId,
  inlineImagePrompt,
  standardAcpUsage,
  standardLoad,
  standardResume,
  standardSetConfigOption,
  transportGatedMcpInjection,
  withOptionalEnv,
} from "./shared";
import { asRecord, toOptionalString } from "../../../shared/utils";
import { readQwenAccount } from "./acpAccounts";
import { createQwenUsageLedger } from "./qwenUsageLedger";
import { qwenSubagentTranscript } from "./qwenSubagentTranscript";
import { QWEN_SYSTEM_DEFAULTS_PATH_ENV } from "./qwenSkillDefaults";
import { pinnedToolSelfUpdateEnv } from "../../../../../shared/pinnedToolSpawnEnv";

/**
 * Config option ids ADE sets through `session/set_config_option`. Qwen 0.26.3+
 * also advertises `workflow_mode` (off/on); ADE leaves it alone on purpose for
 * now, so a session keeps Qwen's own default.
 */
export const QWEN_CONFIG_OPTION_IDS = ["mode", "model", "reasoning_effort"] as const;

/** Qwen's `reasoning_effort` value that clears a session-scoped effort. */
export const QWEN_DEFAULT_REASONING_EFFORT = "default";

/** The reverse request Qwen sends at each tool boundary for messages typed during the turn. */
export const QWEN_MID_TURN_DRAIN_METHOD = "craft/drainMidTurnQueue";

const finiteNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

/**
 * Qwen 0.28.7's file-history rewind over ACP (exact names, `--acp`).
 * `qwen/status/session/rewind_snapshots { sessionId }` answers `{ snapshots:
 * [{ promptId: "<session>########<n>", turnIndex, timestamp, diffStats: {
 * filesChanged, insertions, deletions } }] }`, one per prompt it can cut back
 * to. `qwen/control/session/rewind { sessionId, promptId, rewindFiles: true }`
 * cuts the conversation to before that prompt and restores the files it took
 * a snapshot of, answering `{ success, filesChanged, filesFailed }`; it refuses
 * while a prompt runs (`session_busy`).
 *
 * `turnIndex` is the snapshot's 0-based place in the session's history. The
 * promptId's number is not: Qwen's turn counter never resets, so after one
 * rewind the suffix runs ahead of the position (0.29.1 `acpAgent.ts`, the
 * rewind handler derives the position the same way).
 */
export const qwenRewind: AcpRewind = {
  listMethod: "qwen/status/session/rewind_snapshots",
  listParams: ({ sessionId }) => ({ sessionId }),
  readPoints: (result) => {
    const snapshots = asRecord(result)?.snapshots;
    if (!Array.isArray(snapshots)) return [];
    return snapshots.flatMap((entry) => {
      const snapshot = asRecord(entry);
      const promptId = toOptionalString(snapshot?.promptId);
      if (!snapshot || !promptId) return [];
      const turnIndex = finiteNumber(snapshot.turnIndex);
      const startedAtMs = Date.parse(toOptionalString(snapshot.timestamp) ?? "");
      const stats = asRecord(snapshot.diffStats);
      return [{
        ref: { promptId },
        startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null,
        promptIndex: turnIndex !== null && Number.isInteger(turnIndex) && turnIndex >= 0 ? turnIndex : null,
        filesChanged: finiteNumber(stats?.filesChanged),
        insertions: finiteNumber(stats?.insertions),
        deletions: finiteNumber(stats?.deletions),
      }];
    });
  },
  executeMethod: "qwen/control/session/rewind",
  executeParams: ({ sessionId, point }) => ({ sessionId, promptId: point.ref.promptId, rewindFiles: true }),
  readResult: (result) => {
    const record = asRecord(result);
    return {
      restored: stringList(record?.filesChanged),
      failed: stringList(record?.filesFailed),
      error: record?.success === true ? null : "Qwen did not rewind the chat.",
    };
  },
};

/**
 * Qwen 0.28.7's goal record over ACP. `qwen/notify/session/goal-changed { v,
 * sessionId }` says only that it changed; `qwen/control/session/goal/get {
 * sessionId }` answers `{ snapshot: { goal: { objective, status, lastReason,
 * … } | null, activity }, active }`, with `status` one of active, paused,
 * blocked, usage_limited and complete (`GOAL_STATUSES`). `createdAt` and
 * `updatedAt` are epoch milliseconds (0.29.1 `GoalRecord`, `Date.now()`).
 */
export const qwenGoalStatus: AcpGoalStatus = {
  method: "qwen/control/session/goal/get",
  params: ({ sessionId }) => ({ sessionId }),
  read: (result) => {
    const snapshot = asRecord(asRecord(result)?.snapshot);
    if (!snapshot || !("goal" in snapshot)) return undefined;
    if (snapshot.goal === null) return null;
    const goal = asRecord(snapshot.goal);
    const objective = toOptionalString(goal?.objective)?.trim();
    const status = toOptionalString(goal?.status)?.trim();
    if (!goal || !objective || !status) return undefined;
    return {
      objective,
      status,
      updatedAtMs: finiteNumber(goal.updatedAt) ?? finiteNumber(goal.createdAt),
      lastReason: toOptionalString(goal.lastReason)?.trim() || null,
    };
  },
  changedNotification: "qwen/notify/session/goal-changed",
};

/**
 * Qwen 0.29.1's goal control calls, which answer at once, also while a turn
 * runs (`acpAgent.ts` `sessionGoalControl` / `sessionGoalClear`).
 * `qwen/control/session/goal/control { sessionId, request: { action,
 * expectedGoalId, expectedRevision } }` takes `pause` and `resume` against the
 * goal's current id and revision, read from `goal/get` (`parseGoalControlRequest`
 * refuses any other key); `qwen/control/session/goal/clear { sessionId }`
 * answers `{ cleared, condition, snapshot }`. The `goal-changed` notification
 * then brings the new status back (`qwenGoalStatus`).
 */
export const qwenGoalControl: AcpGoalControl = async ({ sessionId, op, request }) => {
  if (op === "clear") {
    await request("qwen/control/session/goal/clear", { sessionId });
    return;
  }
  const snapshot = asRecord(asRecord(await request(qwenGoalStatus.method, { sessionId }))?.snapshot);
  const goal = asRecord(snapshot?.goal);
  const goalId = toOptionalString(goal?.goalId);
  const revision = finiteNumber(goal?.revision);
  if (!goalId || revision === null) throw new Error(`Qwen has no goal to ${op}.`);
  await request("qwen/control/session/goal/control", {
    sessionId,
    request: { action: op, expectedGoalId: goalId, expectedRevision: revision },
  });
};

/** Qwen's request that asks it to drain mid-turn messages now (0.29.1 `MID_TURN_SEND_NOW_METHOD`). */
export const QWEN_MID_TURN_SEND_NOW_METHOD = "craft/midTurnSendNow";

/**
 * Qwen 0.29.1's own session close (`acpAgent.ts` `sessionClose`,
 * `closeStoredSession`): `{ sessionId }` flushes the session's recording and
 * disposes it, answering `{ sessionId, closed }`. It is an extension method;
 * Qwen still advertises no ACP `session/close`.
 */
export const QWEN_SESSION_CLOSE_METHOD = "qwen/control/session/close";

/** Qwen's subagent tool (`ToolNames.AGENT`). */
const QWEN_AGENT_TOOL = "agent";

/**
 * Qwen runs a subagent as its `agent` tool and sends no subagent
 * notification; every update of that call names the tool in
 * `_meta.toolName` (0.28.7). The row is the tool call: it starts with the
 * first update that names the tool and ends with its terminal status.
 */
export function createQwenSubagentTracker(): AcpSubagentTracker {
  const open = new Set<string>();
  return (update) => {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return [];
    const toolCallId = update.toolCallId;
    const toolName = toOptionalString(asRecord(update._meta)?.toolName);
    if (!toolCallId || (toolName !== QWEN_AGENT_TOOL && !open.has(toolCallId))) return [];
    const signals: AcpTelemetrySignal[] = [];
    if (!open.has(toolCallId)) {
      open.add(toolCallId);
      const title = toOptionalString(update.title)?.trim();
      signals.push({ kind: "subagent_started", agentId: toolCallId, agentType: QWEN_AGENT_TOOL, ...(title ? { description: title } : {}) });
    }
    const status = update.status === "completed" ? "completed" : update.status === "failed" ? "failed" : null;
    if (status) {
      open.delete(toolCallId);
      signals.push({ kind: "subagent_finished", agentId: toolCallId, status, usage: {} });
    }
    return signals;
  };
}

/**
 * Stop one Qwen subagent: `qwen/status/session/tasks { sessionId }` lists the
 * agent tasks with the `toolUseId` of the call that started each, and
 * `qwen/control/session/task/cancel { sessionId, taskId, taskKind: "agent" }`
 * answers `{ cancelled, reason? }` (0.28.7). Only a subagent Qwen moved to its
 * background task list is there; one running inside the turn stops with it.
 */
export const qwenSubagentStop: AcpSubagentStop = {
  method: "qwen/control/session/task/cancel",
  params: ({ sessionId, found }) => ({ sessionId, taskId: found?.taskId, taskKind: "agent" }),
  refusal: (result) => {
    const record = asRecord(result);
    if (record?.cancelled === true) return null;
    const reason = toOptionalString(record?.reason);
    if (reason === "not_running") return "That subagent already finished.";
    if (reason === "not_found") return "Qwen has no running subagent with that id.";
    return "Qwen did not stop the subagent.";
  },
  lookup: {
    method: "qwen/status/session/tasks",
    params: ({ sessionId }) => ({ sessionId }),
    find: (result, subagentId) => {
      const tasks = asRecord(result)?.tasks;
      if (!Array.isArray(tasks)) return null;
      for (const entry of tasks) {
        const task = asRecord(entry);
        if (task?.kind !== "agent") continue;
        const id = toOptionalString(task.id);
        if (id && (task.toolUseId === subagentId || id === subagentId)) return { taskId: id };
      }
      return null;
    },
    notFound: "Qwen runs this subagent inside the turn; stop the turn to stop it.",
  },
};

/** The task kinds `qwen/control/session/task/cancel` stops that are background work. */
const QWEN_BACKGROUND_TASK_KINDS = new Set(["agent", "shell", "monitor"]);

/**
 * Stop all of a session's background work, the way Qwen's own task list does
 * (0.29.1, the same in 0.28.7): `qwen/status/session/tasks { sessionId }` lists
 * every agent, shell and monitor task with its `kind`, `id` and `status`, and
 * `qwen/control/session/task/cancel { sessionId, taskId, taskKind }` stops one
 * (`{ cancelled, reason? }`; an agent task may also be `paused`). Workflow runs
 * (listed only with `includeWorkflows`) and scheduled `cron` jobs are not
 * background work a Stop ends, so they are left alone. A task that finished
 * meanwhile (`not_running`, `not_found`) counts as stopped.
 */
export const qwenStopAllBackground: AcpStopAllBackground = async ({ sessionId, request, stopping }) => {
  const tasks = asRecord(await request("qwen/status/session/tasks", { sessionId }))?.tasks;
  const live = (Array.isArray(tasks) ? tasks : []).flatMap((entry) => {
    const task = asRecord(entry);
    const id = toOptionalString(task?.id);
    const kind = toOptionalString(task?.kind);
    if (!id || !kind || !QWEN_BACKGROUND_TASK_KINDS.has(kind)) return [];
    return task?.status === "running" || (kind === "agent" && task?.status === "paused") ? [{ id, kind }] : [];
  });
  stopping?.(live.map(({ id }) => id));
  const stopped: string[] = [];
  const failed: Array<{ taskId: string; reason: string }> = [];
  await Promise.all(live.map(async ({ id, kind }) => {
    try {
      const result = asRecord(await request("qwen/control/session/task/cancel", { sessionId, taskId: id, taskKind: kind }));
      const reason = toOptionalString(result?.reason);
      if (result?.cancelled === true || reason === "not_running" || reason === "not_found") stopped.push(id);
      else failed.push({ taskId: id, reason: reason ?? "not cancelled" });
    } catch (error) {
      failed.push({ taskId: id, reason: error instanceof Error ? error.message : String(error) });
    }
  }));
  return { stopped, failed };
};

/**
 * Qwen's turn of its own for a finished background task. Read from 0.28.7's
 * bundle (not captured live): `task/cancel` settles a shell or agent task as
 * `cancelled`, which queues its `<task-notification>`; an idle session then
 * drains the queue into a "background notification" turn, which first sends
 * `session/update` `agent_message_chunk` with `_meta.source:
 * "background_notification"` and `_meta.backgroundTask.taskId`. The same
 * chunk with that source also marks a result folded into a prompt DAEX sent,
 * which the session never cancels. Qwen's `session/cancel` aborts a
 * notification turn and holds the rest of the queue until the next prompt.
 */
export const qwenBackgroundReportTurn: AcpBackgroundReportTurn = {
  methods: ["session/update"],
  read: (_method, params) => {
    const update = asRecord(params);
    if (update?.sessionUpdate !== "agent_message_chunk") return null;
    const meta = asRecord(update._meta);
    if (meta?.source !== "background_notification") return null;
    return toOptionalString(asRecord(meta.backgroundTask)?.taskId) ?? null;
  },
};

/** Extension notification Qwen sends after the session's model changes. */
export const QWEN_MODEL_UPDATE_METHOD = "qwen/notify/session/model-update";

/** `gpt-5.5(openai)` -> `gpt-5.5`. Qwen suffixes an ACP model id with its auth type. */
export function qwenModelIdFromAgent(raw: string): string {
  const stripped = raw.replace(/\([^()]*\)$/, "").trim();
  return stripped.length ? stripped : raw;
}

/** Reader for `qwen/notify/session/model-update { v, sessionId, currentModelId }`. */
export function readQwenModelUpdate(params: unknown): { sessionId: string | null; signals: AcpTelemetrySignal[] } {
  const current = toOptionalString(asRecord(params)?.currentModelId);
  return {
    sessionId: extensionSessionId(params),
    signals: current ? [{ kind: "current_model", modelId: qwenModelIdFromAgent(current) }] : [],
  };
}

/**
 * ADE's pinned Qwen is the vendor's standalone bundle: its own Node running
 * `lib/cli-entry.js`, so the command is that Node and `binaryArgs` carries the
 * script. Spawned directly on every OS, never through a `.cmd` shim.
 */
function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  return {
    command: context.binaryPath,
    // Full access has no sandbox: `--sandbox false` (0.28.7 help) keeps a
    // sandbox turned on in Qwen's settings from confining the chat. The mode
    // itself still rides the `mode` config option.
    args: [...(context.binaryArgs ?? []), ...(context.permissionMode === "yolo" ? ["--sandbox", "false"] : []), "--acp"],
    cwd: context.cwd,
    env: withOptionalEnv(context.baseEnv, {
      QWEN_HOME: context.configHome,
      [QWEN_SYSTEM_DEFAULTS_PATH_ENV]: context.adeSkillDefaultsPath,
      ...pinnedToolSelfUpdateEnv("qwen"),
    }),
  };
}

export const qwenDialect = defineAcpDialect({
  providerId: "qwen",
  displayName: "Qwen Code",
  tier: "first_class",
  binaryNames: ["qwen"],
  buildSpawnPlan,

  // 0.22.3, 0.25.0 and 0.28.7 register `session/cancel` only as a notification and
  // answer the request form with -32601, so ADE sends the notification directly.
  cancelStyle: "notification",
  // A message typed during a turn joins it at Qwen's next tool boundary. Qwen
  // 0.28.7 asks its ACP client for waiting input itself: the reverse request
  // `craft/drainMidTurnQueue { sessionId, promptId?, userInputOnly?,
  // todoStopGuardWatchQueuedPrompt? }` after each tool batch, answered with
  // `{ items: [{ content: ContentBlock[], displayText }] }` (or `{ messages:
  // string[] }`) within 2 s, and it prefixes each one "[User message received
  // during tool execution]" (`parseMidTurnDrainResponse`, acpAgent chunk). A
  // -32601, which DAEX used to answer, turns the drain off for the session. A
  // message typed after the turn's last tool call is not asked for, so it goes
  // after the turn (`AcpSession.sendMidTurn`). Each such send also asks Qwen
  // to drain now (`craft/midTurnSendNow { sessionId }`, answered `{}`, which
  // Qwen's own web shell sends for "Send now"): a turn streaming a reply or
  // waiting on a shell takes the message at once instead of at the next tool
  // boundary. Not yet checked in a live turn.
  midTurnMessage: {
    style: "drain",
    method: QWEN_MID_TURN_DRAIN_METHOD,
    answer: (messages) => ({
      items: messages.map(({ text, blocks }) => ({
        content: blocks.length ? blocks : [{ type: "text", text }],
        displayText: text,
      })),
      hasQueuedPrompt: false,
    }),
    sendNowMethod: QWEN_MID_TURN_SEND_NOW_METHOD,
    advertised: () => true,
  },
  // Qwen's compact is `/compress` (alias `summarize`, modes include `acp`), so
  // DAEX's Compact control and `/compact` reach it under that name.
  compactCommand: "compress",
  rewind: qwenRewind,
  goalStatus: qwenGoalStatus,
  goalControl: qwenGoalControl,
  subagentTracker: createQwenSubagentTracker,
  subagentStop: qwenSubagentStop,
  stopAllBackground: qwenStopAllBackground,
  backgroundReportTurn: qwenBackgroundReportTurn,
  // `agent_trace` finds the row's agent, `agents` its JSONL (`qwenSubagentTranscript.ts`).
  subagentTranscript: qwenSubagentTranscript,
  // The skill-defaults path is a pool key for the same reason the config home
  // is: two chats whose agents were handed different settings files are not
  // interchangeable, even though Qwen's one-process-per-session rule already
  // keeps them apart today.
  poolEnvKeys: [
    "QWEN_HOME",
    QWEN_SYSTEM_DEFAULTS_PATH_ENV,
    "QWEN_RUNTIME_DIR",
    "OPENAI_BASE_URL",
    "OPENAI_API_KEY",
    "DASHSCOPE_API_KEY",
  ],
  // 0.22.3/0.24.0/0.25.0/0.28.7 have no `session/close`. A process may never be shared.
  oneProcessPerSession: true,
  // 0.29.1's own close saves the session before the process is killed.
  closeBeforeKill: ({ sessionId }) => ({ method: QWEN_SESSION_CLOSE_METHOD, params: { sessionId } }),
  advertiseFsCapability: false,
  advertiseTerminalCapability: false,
  initializeMeta: null,
  clientInfo: ADE_CLIENT_INFO,
  postSessionNewNotifications: () => [],
  includeSlashCommand: () => true,

  extensionNotifications: extensionMethodVariants(QWEN_MODEL_UPDATE_METHOD, readQwenModelUpdate),
  localUsage: capability(createQwenUsageLedger),
  readAccount: readQwenAccount,
  // Qwen compacts silently; a sharp drop in `usage_update.used` is the tell.
  inferCompaction: true,
  usageUpdateAfterTurn: false,
  modelIdFromAgent: qwenModelIdFromAgent,

  sessionIdPersistence: {
    assignableAtLaunch: true,
    sessionsDirName: null,
    idShape: "uuid",
  },

  authProbe: {
    methodId: "openai",
    loginCommand: "qwen --auth-type=openai",
    apiKeyEnvVars: ["OPENAI_API_KEY", "DASHSCOPE_API_KEY"],
  },

  degradationNotes: [],

  usage: capability(standardAcpUsage),

  closeStyle: "kill_process",
  closeSession: capabilityAbsent,

  loadPolicy: "resume_preferred",
  resumeSession: capability(standardResume),
  loadSession: capability(standardLoad),

  sessionConfig: capability(standardSetConfigOption),
  modeSetupRequired: true,
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: QWEN_CONFIG_OPTION_IDS,
  // `default` is Qwen's own value for "no session-scoped effort". 0.22.3
  // advertises it; 0.25.0 and 0.28.7 leave it out of the choices but still accept it and
  // resets to the model's default effort (`_meta.qwenCode/reasoning.defaultEffort`,
  // `medium` for gpt-5.5). ADE sends `default` for every clear, also when the
  // session does not list it, so a resumed session cannot keep an older effort.
  // Qwen answers an unknown value with -32602, so a build that advertises no
  // choices can still be sent one. A failed set stops the session start: Qwen
  // keeps the effort on the session.
  reasoningEffortOption: {
    configId: "reasoning_effort",
    toAgentValue: (effort) => effort,
    resetValue: QWEN_DEFAULT_REASONING_EFFORT,
    sendWhenUnadvertised: true,
    failClosed: true,
  },
});
