/**
 * Devin dialect. `devin acp` — Cognition's Devin CLI speaking Agent Client
 * Protocol over stdio. Native Rust binary (brew `devin-cli`, install.sh);
 * Windows x86 and arm64 builds exist.
 *
 * Auth: `devin auth login` stores account credentials (browser OAuth, any
 * Devin account — no org required). The only auth method the 3000.11.3 and
 * 3000.15.14 handshakes advertise is `devin-browser`, the browser OAuth flow. ADE still
 * exports the `WINDSURF_API_KEY` a user saved on the Devin provider page, and
 * `devin acp` accepts the ACP `authenticate` request at runtime, so an
 * in-process sign-in path exists — but neither was exercised here.
 *
 * Session ids are the short opaque ids `devin list` shows (e.g.
 * `cliff-watcher`); there is no flag to mint one at launch, and `devin -r <id>`
 * / `devin -c` cover CLI resume. The ACP server reports the id on the wire.
 *
 * Devin's `/handoff` escalates a local chat into a cloud session; ADE's own
 * cloud surface covers that path natively, so no dialect wiring is needed
 * for it here.
 *
 * ## Verified (CLI 3000.15.14, Windows x64, 2026-11-28; first on 3000.11.3, macOS arm64)
 *
 * Handshake and methods that need no prompt; `authenticate` was not called.
 * `--version` is `devin 3000.15.14 (cfa79668e1a5)` and `initialize`
 * `agentInfo` is `affogato` 3000.15.14 (3000.11.3 said `0.0.0-dev`).
 * `fixtures/devin.initialize.json` holds the 3000.15.14 handshake.
 *
 * 1. `session/cancel` as a REQUEST answers -32601. The notification form is
 *    the only one accepted, exactly like Grok, Qwen, and Kimi.
 * 2. `session/close` exists from 3000.13 (advertised under
 *    `sessionCapabilities.close`, with `_meta["cognition.ai/force"]`; 3000.11.3
 *    answered -32601). One process holds several sessions: closing one leaves
 *    the others working, the closed one then answers -32002, and
 *    `session/load` reopens it. So chats in one lane share a process.
 * 3. There is no `session/resume` (-32601). `session/load` exists and returns
 *    the session's modes and config options, and `loadSession` is true, so
 *    rejoin is `load_only`.
 * 4. There is no `session/set_model` (-32601). The model is the `model`
 *    session config option; `session/new` advertises it with a `currentValue`
 *    and, without a login, an empty choice list. ADE sets it through
 *    `session/set_config_option`, like Grok, Qwen, and Kimi.
 * 5. `session/new` succeeds with no login and advertises `mode`
 *    (`accept-edits` "Code", `smart`, `ask`, `plan`, `bypass`) and `model`
 *    config options. An unknown config id is -32002 and an unknown `model`
 *    value is -32602, but an unknown `mode` value is accepted and leaves the
 *    session in `accept-edits` (3000.11.3 and 3000.15.14; `normal` and
 *    `dangerous`, the terminal's words, land there too), so a chat sends only
 *    these five (`nativeModeValue`). Signed in on 3000.15.14, each of the five
 *    reports itself back after it is set, and Ask declined a file edit.
 *    `session/set_mode` returns `{}`.
 * 6. An unauthenticated `session/prompt` is -32000 "Please log in to use
 *    Devin. Use `/login` to authenticate again." `isAcpAuthError` reads that
 *    as auth; the literal `notAuthErrorPatterns` regexes did not, so the
 *    registry carries a pattern for it and for `devin acp --cloud`'s
 *    "Not logged in. Please run `auth login` first.".
 * 7. Image prompts are advertised (`promptCapabilities.image: true`); audio is
 *    not. MCP http and sse are advertised, and the handshake's
 *    `_meta.mcpConfigPath` lands inside Devin's config dir (`%APPDATA%\devin`
 *    on Windows, `$XDG_CONFIG_HOME/devin` elsewhere).
 * 8. 3000.13+ can run sessions in a shared background daemon instead
 *    (`--process-model daemon|in-process`; the default comes from the
 *    account). A daemon ignores the launching process's settings and outlives
 *    it, so ADE passes `--process-model in-process` (`DEVIN_IN_PROCESS_ARGS`).
 *    A signed-in account here defaulted to in-process; with the flag no
 *    daemon started either.
 *
 * Re-checked 2026-11-28 on 3000.15.14 (the pin after Devin deleted 3000.11.3
 * from its CDN), through ADE's host with no login: the same handshake,
 * `session/new` with `mode` and `model`, set mode, and the same -32000 login
 * error on a prompt. New: it advertises and answers `session/close`, which ADE
 * now uses (`closeStyle: "close_request"`, rule 2).
 *
 * Unverified and left alone: `session/prompt` beyond the auth error, usage,
 * compaction, closing a busy session, and `authenticate`.
 */

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpGoalStatus,
  type AcpRewind,
  type AcpSpawnContext,
  type AcpSpawnPlan,
  type AcpSubagentTracker,
  type AcpTelemetrySignal,
} from "../acpHostTypes";
import type { AcpSessionUpdate } from "../acpProtocolTypes";
import {
  ADE_CLIENT_INFO,
  inlineImagePrompt,
  standardAcpUsage,
  standardClose,
  standardLoad,
  standardSetConfigOption,
  transportGatedMcpInjection,
  withOptionalEnv,
} from "./shared";
import { readDevinAccount } from "./acpAccounts";
import { getApiCredentialKey } from "../../../ai/apiKeyStore";
import { DEVIN_IN_PROCESS_ARGS, resolveDevinCliModelForLaunch } from "../../../../../shared/cliLaunch";
import { isAgentChatDevinPermissionMode } from "../../../../../shared/types/chat";
import { devinChatPermissionMode, devinPermissionModeFromAcpPermissionMode } from "../../../../../shared/modelPermissions";

/**
 * A Windsurf API key saved on the Devin provider page files under the
 * `devin-cli` credential id — the spawn has to export it or the key a user
 * saved never reaches the CLI. An explicit env var wins over the store.
 */
function storedDevinCliApiKey(baseEnv: NodeJS.ProcessEnv): string | null {
  if (baseEnv.WINDSURF_API_KEY?.trim()) return null;
  try {
    return getApiCredentialKey("devin-cli")?.trim() || null;
  } catch {
    // The store is Electron-main scoped; spawns elsewhere keep env-only auth.
    return null;
  }
}

/**
 * A command's output arrives twice on 3000.15.14: a running update marked
 * `_meta["cognition.ai/terminalPreview"]`, then one with the same text and
 * `_meta.terminal_exit` (verified 2026-11-28, `echo probe-devin`). ADE appends
 * each update's text, so the row printed it twice. The preview's text is
 * dropped, and the exit code goes where the row reads it. The opening
 * `tool_call` also carries the command itself as a resource marked
 * `cognition.ai/preview_is_shell_command`; the row already shows the command,
 * so that block is dropped too.
 */
function normalizeDevinSessionUpdate(update: AcpSessionUpdate): AcpSessionUpdate {
  if (update.sessionUpdate === "tool_call" && update.content?.length) {
    const content = update.content.filter((item) => {
      if (item.type !== "content" || item.content.type !== "resource") return true;
      const blockMeta = item.content._meta as Record<string, unknown> | null | undefined;
      return blockMeta?.["cognition.ai/preview_is_shell_command"] !== true;
    });
    return content.length === update.content.length ? update : { ...update, content };
  }
  if (update.sessionUpdate !== "tool_call_update") return update;
  const meta = update._meta && typeof update._meta === "object" ? update._meta as Record<string, unknown> : null;
  if (!meta) return update;
  if (meta["cognition.ai/terminalPreview"] === true && update.content?.length) {
    return { ...update, content: [] };
  }
  const exit = meta.terminal_exit && typeof meta.terminal_exit === "object" ? meta.terminal_exit as Record<string, unknown> : null;
  if (exit && typeof exit.exit_code === "number" && update.rawOutput === undefined) {
    return { ...update, rawOutput: { exit_code: exit.exit_code } };
  }
  return update;
}

const devinRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const devinText = (...values: unknown[]): string | null => {
  for (const value of values) if (typeof value === "string" && value.trim()) return value.trim();
  return null;
};

/**
 * Devin's goal record (`_cognition.ai/goal/get { sessionId }`, one of the
 * goal extensions Devin's SDK 0.0.1-beta.9 lists). Local 3000.15.14 answers it
 * (`{}` on a session with no goal, checked 2026-11-29); a set goal's field
 * names were not captured, so the reader takes the common ones, and an answer
 * that names no objective leaves DAEX's own record as it is. No goal
 * notification is known, so DAEX reads it after each turn.
 */
export const devinGoalStatus: AcpGoalStatus = {
  method: "_cognition.ai/goal/get",
  params: ({ sessionId }) => ({ sessionId }),
  read: (result) => {
    const record = devinRecord(result);
    const goal = devinRecord(record?.goal) ?? record;
    const objective = devinText(goal?.objective, goal?.condition, goal?.text, goal?.goal);
    if (!goal || !objective) return undefined;
    const at = devinText(goal.updatedAt, goal.updated_at, goal.createdAt, goal.created_at);
    const atMs = at ? Date.parse(at) : Number.NaN;
    return {
      objective,
      status: devinText(goal.status, goal.state) ?? "active",
      updatedAtMs: Number.isFinite(atMs) ? atMs : null,
      lastReason: devinText(goal.lastReason, goal.reason),
    };
  },
  changedNotification: null,
};

/**
 * The client capabilities that turn on Devin's revert engine over ACP. Devin
 * 3000.15.14 lists them in its own `initialize` answer only when the client
 * sends them, and its `_cognition.ai/revert/*` methods answer either way.
 */
export const DEVIN_CLIENT_CAPABILITY_META = {
  "cognition.ai/revert": true,
  "cognition.ai/revertByUserMessageId": true,
  "cognition.ai/revertHistoryRewound": true,
} as const;

const devinCount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Devin's revert engine, the `/revert` its TUI runs, over ACP (3000.15.14).
 * Probed 2026-11-30 outside DAEX, signed in, with one prompt that wrote a file:
 *
 * - `_cognition.ai/revert/listSteps { sessionId }` → `{ steps: [{ stepId,
 *   stepNumber, kind: "prompt" | "questionAnswer", userMessageId,
 *   revertTargetNodeId, forkTargetNodeId, summary }] }`, `[]` before the first
 *   prompt. A prompt's `stepId` is its `userMessageId`, the
 *   `_meta["cognition.ai/userMessageId"]` of its `session/prompt` answer. No
 *   times and no file counts, so a point is matched by its place among the
 *   prompts.
 * - `_cognition.ai/revert/preview { sessionId, stepId }` → `{ fileActions:
 *   [{ path, kind: { type: "delete" | "restore" | "recreate" }, diffStats:
 *   { insertions, deletions }, currentContent }], irreversibleWarnings,
 *   conflicts }`, with absolute paths.
 * - `_cognition.ai/revert/execute { sessionId, stepId }` → `{ forkedSessionId,
 *   outcomes: [{ status: "success", path }] }`. The file was deleted and the
 *   step list was empty again: Devin rolls back the conversation and the
 *   files. `forkedSessionId` was the chat's own id. A step not on the current
 *   chain is -32602 "Target step is no longer on the current chain".
 *
 * An answered question is a step of its own (`questionAnswer`), not a prompt.
 */
export const devinRewind: AcpRewind = {
  listMethod: "_cognition.ai/revert/listSteps",
  listParams: ({ sessionId }) => ({ sessionId }),
  readPoints: (result) => {
    const steps = devinRecord(result)?.steps;
    if (!Array.isArray(steps)) return [];
    const prompts = steps.flatMap((entry, order) => {
      const step = devinRecord(entry);
      const stepId = devinText(step?.stepId);
      if (!step || !stepId || step.kind !== "prompt") return [];
      return [{ stepId, rank: typeof step.stepNumber === "number" ? step.stepNumber : order }];
    }).sort((a, b) => a.rank - b.rank);
    return prompts.map(({ stepId }, index) => ({
      ref: { stepId },
      startedAtMs: null,
      promptIndex: index,
      filesChanged: null,
      insertions: null,
      deletions: null,
    }));
  },
  preview: {
    method: "_cognition.ai/revert/preview",
    params: ({ sessionId, point }) => ({ sessionId, stepId: point.ref.stepId }),
    read: (result) => {
      const actions = devinRecord(result)?.fileActions;
      if (!Array.isArray(actions)) return null;
      const files: string[] = [];
      let insertions = 0;
      let deletions = 0;
      for (const entry of actions) {
        const action = devinRecord(entry);
        const path = devinText(action?.path);
        if (!action || !path) continue;
        files.push(path);
        // Devin counts the revert's own edit (a file the turn wrote reads as
        // deletions); the dialog counts what the revert undoes, as its rows do.
        const stats = devinRecord(action.diffStats);
        insertions += devinCount(stats?.deletions);
        deletions += devinCount(stats?.insertions);
      }
      return { files, insertions, deletions };
    },
  },
  executeMethod: "_cognition.ai/revert/execute",
  executeParams: ({ sessionId, point }) => ({ sessionId, stepId: point.ref.stepId }),
  readResult: (result) => {
    const outcomes = devinRecord(result)?.outcomes;
    if (!Array.isArray(outcomes)) return { restored: [], failed: [], error: "Devin did not rewind the chat." };
    const restored: string[] = [];
    const failed: string[] = [];
    for (const entry of outcomes) {
      const outcome = devinRecord(entry);
      const path = devinText(outcome?.path);
      if (!path) continue;
      (outcome?.status === "success" ? restored : failed).push(path);
    }
    return { restored, failed, error: null };
  },
};

/**
 * Devin's subagent runs, from the `_meta` of its session updates. Devin's SDK
 * (`@cognition-ai/sdk` 0.0.1-beta.9, generated ACP types) lets any update
 * carry `cognition.ai/subagent_started { agentId, title?, task?, profile?,
 * depth?, isBackground?, model?, runId? }`, `cognition.ai/subagent_completed
 * { agentId, success?, summary?, runId? }` and `cognition.ai/subagent_paused
 * { agentId, paused }`; the 3000.15.14 binary holds the same structs (8 and 5
 * fields). Not yet seen in a signed-in turn. A pause is not an end, so it
 * opens and closes nothing. `_cognition.ai/subagents/list` is not this: it
 * lists the custom subagent profiles on disk (`{ subagents: [{ name,
 * description, path, provider, … }] }`, `{ subagents: [] }` locally).
 */
export function createDevinSubagentTracker(): AcpSubagentTracker {
  const open = new Set<string>();
  return (update) => {
    const meta = devinRecord((update as { _meta?: unknown })._meta);
    if (!meta) return [];
    const signals: AcpTelemetrySignal[] = [];
    const started = devinRecord(meta["cognition.ai/subagent_started"]);
    const startedId = devinText(started?.agentId);
    if (started && startedId && !open.has(startedId)) {
      open.add(startedId);
      const description = devinText(started.title, started.task);
      const agentType = devinText(started.profile);
      const model = devinText(started.model);
      signals.push({
        kind: "subagent_started",
        agentId: startedId,
        ...(agentType ? { agentType } : {}),
        ...(model ? { model } : {}),
        ...(description ? { description } : {}),
      });
    }
    const completed = devinRecord(meta["cognition.ai/subagent_completed"]);
    const completedId = devinText(completed?.agentId);
    if (completed && completedId && open.delete(completedId)) {
      const summary = devinText(completed.summary);
      signals.push({
        kind: "subagent_finished",
        agentId: completedId,
        status: completed.success === false ? "failed" : "completed",
        ...(summary ? { summary } : {}),
        usage: {},
      });
    }
    return signals;
  };
}

function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  // `devin acp --model <name>` sets the default model for every ACP session the
  // server opens; the per-session `model` config option still overrides it. The
  // CLI accepts the same fuzzy family names ADE's registry rows carry.
  const model = resolveDevinCliModelForLaunch(context.modelId);
  // In-process, so this spawn's key and model apply and closing it ends its sessions (rule 8).
  const args = ["acp", ...DEVIN_IN_PROCESS_ARGS, ...(model ? ["--model", model] : [])];
  return {
    command: context.binaryPath,
    args,
    cwd: context.cwd,
    env: withOptionalEnv(context.baseEnv, {
      WINDSURF_API_KEY: storedDevinCliApiKey(context.baseEnv),
    }),
  };
}

export const devinDialect = defineAcpDialect({
  providerId: "devin",
  displayName: "Devin",
  tier: "preview",
  binaryNames: ["devin"],
  buildSpawnPlan,

  // A chat picks one of Devin's own modes (`devinPermissionMode`) and ADE
  // sends it as is. Devin takes any `mode` value and stays in `accept-edits`
  // for one it does not know (rule 5), so a chat saved before that, which
  // holds only ADE's ladder word, is mapped to the mode it ran as.
  nativeModeValue: (mode) => {
    if (isAgentChatDevinPermissionMode(mode)) return devinChatPermissionMode(mode);
    return devinPermissionModeFromAcpPermissionMode(mode) ?? "accept-edits";
  },
  // A refused Plan or Ask would leave the session in `accept-edits`, which edits.
  modeSetupRequired: (nativeMode) => nativeMode === "plan" || nativeMode === "ask",

  // `session/cancel` as a request answers -32601; only the notification form
  // is accepted (verified 3000.11.3 and 3000.15.14, like the other four CLIs).
  cancelStyle: "notification",
  // 3000.15.14 advertises `_meta["cognition.ai/midTurnPrompts"]: true` at
  // initialize (3000.11.3 did not). Devin's own SDK sends a message typed
  // during a turn as a concurrent `session/prompt` that "folds the message
  // into the running turn" and settles with that turn (`AcpSession.postMessage`,
  // docs.devin.ai/sdk). Not yet checked against a signed-in live turn.
  midTurnMessage: {
    style: "prompt",
    advertised: (initialize) => initialize?.agentCapabilities?._meta?.["cognition.ai/midTurnPrompts"] === true,
  },
  // DAEX's bundled skills as workspace skills. 3000.15.14 advertises
  // `sessionCapabilities.additionalDirectories` and
  // `_meta["cognition.ai/multiRootWorkspace"]`; a `session/new` with a folder
  // there loads that folder's `.agents/skills` and lists each skill as its own
  // `/<name>` command (category "Skills"), and one without it does not
  // (checked 2026-11-29 with a probe skill and no login). The folder is the
  // lane's skill shim (`cursorAgentSkillShim.ts`). Sent on `session/new` only;
  // whether `session/load` keeps it is unchecked. Not for Devin Cloud.
  goalStatus: devinGoalStatus,
  // Rows from the updates' `_meta` (`createDevinSubagentTracker`). No Stop:
  // `_cognition.ai/subagent/cancel` is -32601 locally and `initialize` does
  // not advertise `cognition.ai/subagentControl` (3000.15.14, 2026-11-29).
  subagentTracker: createDevinSubagentTracker,
  // Devin's own revert: conversation and files (`devinRewind`). Not for
  // Devin Cloud, whose dialect has none.
  rewind: devinRewind,
  nativeSkillDirs: {
    mechanism: "devin-additional-directories",
    params: (dirs) => ({ additionalDirectories: [...dirs] }),
  },
  poolEnvKeys: ["WINDSURF_API_KEY"],
  // `session/close` ends one session and leaves the process's others
  // running (rule 2), so chats share a process.
  oneProcessPerSession: false,
  advertiseFsCapability: false,
  advertiseTerminalCapability: false,
  initializeMeta: null,
  // Opts in to Devin's revert engine (`devinRewind`).
  clientCapabilityMeta: DEVIN_CLIENT_CAPABILITY_META,
  clientInfo: ADE_CLIENT_INFO,
  postSessionNewNotifications: () => [],
  includeSlashCommand: () => true,

  sessionIdPersistence: {
    assignableAtLaunch: false,
    sessionsDirName: null,
    idShape: "opaque",
  },

  authProbe: {
    // `devin acp` advertises its own authenticate methods; defer to them.
    methodId: null,
    loginCommand: "devin auth login",
    apiKeyEnvVars: ["WINDSURF_API_KEY"],
  },

  normalizeSessionUpdate: normalizeDevinSessionUpdate,

  degradationNotes: [
    "Devin CLI does not yet expose account Knowledge, Playbooks, or Secrets to local sessions.",
  ],

  extensionNotifications: {},
  usage: capability(standardAcpUsage),
  // Devin keeps no local usage ledger of its own.
  localUsage: capabilityAbsent,
  readAccount: readDevinAccount,
  // Unverified without a login: Devin is expected to report context size via
  // `usage_update` and never a compaction itself, so the host infers one from a
  // sharp drop in `used`.
  inferCompaction: true,
  usageUpdateAfterTurn: false,

  // `session/close` (3000.13+, rule 2).
  closeStyle: "close_request",
  closeSession: capability(standardClose),

  // `session/resume` is -32601 and absent from the handshake; `session/load`
  // works and `loadSession` is true.
  loadPolicy: "load_only",
  resumeSession: capabilityAbsent,
  loadSession: capability(standardLoad),

  sessionConfig: capability(standardSetConfigOption),
  // The model is the `model` config option; `session/set_model` is -32601.
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: ["mode", "model"],
});
