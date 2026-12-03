/**
 * Grok dialect. `grok agent stdio`, npm package `@xai-official/grok`.
 *
 * There is no `grok acp`. The ACP server is a subcommand of `agent`.
 *
 * ## Spawn flags, and why each one is there
 *
 * `_GROK_CLAUDE_MARKER_OVERRIDE=1 grok --no-auto-update --no-plan
 *  --permission-mode <mode> agent --no-leader stdio`
 *
 * - `--no-auto-update`: auto update replaces the binary while the host holds
 *   an open connection to it.
 * - `--no-plan`: the native plan mode hangs an external host. ADE owns plan UX.
 * - `--no-leader`: leader mode lets one session contaminate another.
 * - `--permission-mode` + `_GROK_CLAUDE_MARKER_OVERRIDE`: the two halves of
 *   the approval neutralization. See rule 1.
 *
 * The flag position matters. `--no-auto-update` and `--no-plan` are global, so
 * they come before `agent`. `--no-leader` is agent scoped, so it sits between
 * `agent` and `stdio`.
 *
 * ## Verified rules
 *
 * 1. Grok merges permission RULES from several sources and evaluates MODE
 *    flags AFTER those rules, so no flag alone can force ask-always. The
 *    source that matters is the USER's `~/.claude/settings.json`
 *    `permissions.defaultMode` — that value, not the handful of allow rules
 *    beside it, is what seeds Grok's auto-classifier and silently approves
 *    writes. `GROK_HOME` does not scope that read. `_meta.autoMode: false` at
 *    `session/new` does NOT switch it off, `startupHints` does not, and
 *    `x.ai/yolo_mode_changed` is method-not-found on 1.0.13. The working kill
 *    switch is `_GROK_CLAUDE_MARKER_OVERRIDE=1` in the child environment, and
 *    it only works together with `--permission-mode`. Both halves and the risk
 *    they carry are documented in `shared/grokSupervision.ts`. Re-checked on
 *    1.0.92 (Windows): with `defaultMode: "bypassPermissions"` in the Claude
 *    settings under `USERPROFILE`, `grok inspect` lists that file as a
 *    permission source without the marker and none with it, and a write and
 *    a delete both still asked.
 * 2. `_meta.clientIdentifier: "ade"` must be stamped at `initialize`.
 * 3. `x.ai/session_notification` with `pending_interaction{kind:"permission"}`
 *    is a spinner hint, not a permission request. Never answer it. The same
 *    method carries Grok's usage, so its reader maps that payload to nothing.
 * 4. Read, Grep, and WebSearch never prompt. They are safe commands. Silence
 *    for reads is correct behavior, not a missing prompt. Grok also runs
 *    commands it judges safe in the workspace (`echo`, `mkdir`) without
 *    asking, on 1.0.46 and 1.0.92 alike; a delete asks.
 * 5. The permission option ids depend on the tool. A write offers
 *    `allow-edits-session`, `allow-once`, and `reject-once`; an execute offers
 *    `always-allow`, `allow-once`, `reject-once`, and `reject-always`
 *    (measured on 1.0.41, 1.0.46 and 1.0.92). The permission bridge classifies
 *    every id it sees, so an unrecognized id still lands on a safe kind.
 * 6. `session/cancel` as a REQUEST answers -32601. Send it as a notification.
 * 7. Usage does not arrive as `usage_update`. Per-response usage, turn totals,
 *    subagents, compaction, and the model catalog ride xAI extension
 *    notifications, and the `session/prompt` result `_meta` repeats the turn
 *    totals. See `grokTelemetry.ts`.
 * 8. Never advertise the client `fs` capability. Grok proxies binary reads
 *    through the text file system and corrupts the bytes.
 * 9. `GROK_HOME` IS a valid config-home override (`xai-dirs` reads it). ADE
 *    passes the resolved value through unchanged so the auth probe, diagnostics,
 *    and session all inspect the same credential directory. ADE never writes it.
 * 10. The model and the effort are session config options (1.0.40). The
 *    `session/new` and `session/resume` results advertise `model` (grok-4.7,
 *    grok-4.7-build-fast, grok-4.6, grok-4.5) and `reasoning_effort` (xhigh,
 *    high, medium, low). `session/set_config_option { configId, value }`
 *    switches the session and answers with the whole option set; an unknown
 *    value is -32602. The spawn flags do not hold: `-m grok-4.7-build-fast`
 *    opened on grok-4.7 and served `grok-4.7-build`, `--reasoning-effort low`
 *    opened at `medium`, and `session/resume` brings back the model and effort
 *    the session last ran with. Set through the config option, the same turn
 *    served `grok-4.7-build-fast`. There is no `mode` option. Builds before
 *    1.0.40 advertise no `reasoning_effort` option, so the spawn flag still
 *    carries the effort for them. The option ids and the model list are the
 *    same on 1.0.41, 1.0.46 and 1.0.92 (1.0.92 opens at `high` effort); no
 *    context-window option reaches ACP.
 * 11. Images (1.0.92 advertises `promptCapabilities.image`; 1.0.46 did not).
 *    An inline PNG reached grok-4.6, grok-4.7 and grok-4.7-build-fast, which
 *    described it correctly. grok-4.5 drops it and answers as if it saw
 *    something else, so the degradation note names it.
 */

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpBackgroundReportTurn,
  type AcpExtensionNotificationReader,
  type AcpRewind,
  type AcpStopAllBackground,
  type AcpSubagentStop,
  type AcpSpawnContext,
  type AcpSpawnPlan,
} from "../acpHostTypes";
import {
  ADE_CLIENT_INFO,
  extensionMethodVariants,
  inlineImagePrompt,
  standardClose,
  standardLoad,
  standardResume,
  standardSetConfigOption,
  transportGatedMcpInjection,
  withOptionalEnv,
} from "./shared";
import { GROK_CONFIG_OVERLAY_ENV, grokConfigOverlay, grokReasoningEffortFlags, resolveGrokReasoningEffort } from "../../../../../shared/cliLaunch";
import { providerMakesImages } from "../../../ai/providerMachineSettings";
import { readGrokAccount } from "./acpAccounts";
import { normalizeGrokSessionUpdate } from "./grokSessionUpdates";
import {
  GROK_MODELS_UPDATE_METHOD,
  GROK_SESSION_NOTIFICATION_METHOD,
  GROK_SESSION_UPDATE_METHOD,
  GROK_TASK_BACKGROUNDED_METHOD,
  readGrokModelsUpdate,
  readGrokPromptUsage,
  readGrokSessionNotification,
  readGrokTaskBackgroundedNotification,
} from "./grokTelemetry";
import { grokSupervisionEnv } from "../../../../../shared/grokSupervision";
import { GROK_NO_AUTO_UPDATE_ARG, pinnedToolSelfUpdateEnv } from "../../../../../shared/pinnedToolSpawnEnv";

export { GROK_CLAUDE_MARKER_OVERRIDE_ENV, grokSupervisionEnv } from "../../../../../shared/grokSupervision";

/** Extension notification that switches Grok's auto-approve mode off. */
export const GROK_YOLO_MODE_CHANGED_METHOD = "x.ai/yolo_mode_changed";

/** Every xAI extension method, under both spellings (1.0.40 adds the underscore). */
const GROK_EXTENSION_NOTIFICATIONS: Record<string, AcpExtensionNotificationReader> = {
  ...extensionMethodVariants(GROK_SESSION_NOTIFICATION_METHOD, readGrokSessionNotification),
  ...extensionMethodVariants(GROK_SESSION_UPDATE_METHOD, readGrokSessionNotification),
  ...extensionMethodVariants(GROK_MODELS_UPDATE_METHOD, readGrokModelsUpdate),
  ...extensionMethodVariants(GROK_TASK_BACKGROUNDED_METHOD, readGrokTaskBackgroundedNotification),
};

/**
 * Grok's `--permission-mode` is a process-global spawn flag.
 *
 * It is one of the two halves of the neutralization: it overrides the user's
 * `~/.grok/config.toml [ui] permission_mode`. On its own it is not enough,
 * because Grok evaluates mode flags AFTER the rules it merged from the user's
 * Claude settings — which is why `grokSupervisionEnv` rides alongside it.
 * `--no-plan` already disables Grok's native plan mode, so ADE's plan posture
 * maps onto `default` rather than Grok's hanging `plan` value. Full access
 * also passes `--sandbox off` (1.0.92): the flag outranks `GROK_SANDBOX` and
 * the user's config, so no sandbox profile confines a Full access chat.
 */
export function grokPermissionModeFlags(permissionMode: string | null | undefined): string[] {
  switch (permissionMode) {
    case "yolo":
      return ["--permission-mode", "bypassPermissions", "--sandbox", "off"];
    case "auto":
      return ["--permission-mode", "auto"];
    case "auto-edit":
      return ["--permission-mode", "acceptEdits"];
    default:
      return ["--permission-mode", "default"];
  }
}

const grokRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const grokNumber = (...values: unknown[]): number | null => {
  for (const value of values) if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
};
const grokString = (...values: unknown[]): string | null => {
  for (const value of values) if (typeof value === "string" && value.trim()) return value.trim();
  return null;
};

/**
 * Stop one background task: `_x.ai/task/kill { sessionId, taskId }` (1.0.92;
 * the bare `x.ai/` spelling is -32601). Probed 2026-11-29 on a fresh session
 * with an unknown id: `{ result: { taskId, outcome: "not_found" } }`; the
 * binary's outcome words are `killed`, `already_exited` and `not_found`. The
 * id is the `task_id` of Grok's `task_backgrounded` (`grokTelemetry.ts`). An
 * answer in another shape is a refusal that says so, never a claimed stop.
 */
const grokTaskKillOutcome = (result: unknown): string | null => {
  const outer = grokRecord(result);
  return grokString(grokRecord(outer?.result)?.outcome, outer?.outcome);
};

export const grokBackgroundTaskStop: AcpSubagentStop = {
  method: "_x.ai/task/kill",
  params: ({ sessionId, subagentId }) => ({ sessionId, taskId: subagentId }),
  refusal: (result) => {
    const outcome = grokTaskKillOutcome(result);
    if (outcome === "killed") return null;
    if (outcome === "already_exited") return "That command already finished.";
    if (outcome === "not_found") return "Grok has no running background task with that id.";
    return outcome
      ? `Grok did not stop the task (${outcome}).`
      : "Grok answered the stop in an unknown shape, so the task may still be running.";
  },
};

/**
 * Stop every command Grok moved to the background: `_x.ai/task/kill` for each
 * task this chat saw backgrounded (`task_backgrounded`) and not finished. Grok
 * has no "list tasks" or "kill all" call over ACP, so a task it backgrounded
 * before this runtime started is not reached. A task that already exited or is
 * unknown has nothing left running, so it counts as stopped.
 */
export const grokStopAllBackground: AcpStopAllBackground = async ({ sessionId, trackedTaskIds, request, stopping }) => {
  stopping?.(trackedTaskIds);
  const stopped: string[] = [];
  const failed: Array<{ taskId: string; reason: string }> = [];
  await Promise.all(trackedTaskIds.map(async (taskId) => {
    try {
      const result = await request(
        grokBackgroundTaskStop.method,
        grokBackgroundTaskStop.params({ sessionId, subagentId: taskId, found: null }),
      );
      const outcome = grokTaskKillOutcome(result);
      if (outcome === "killed" || outcome === "already_exited" || outcome === "not_found") stopped.push(taskId);
      else failed.push({ taskId, reason: grokBackgroundTaskStop.refusal(result) ?? "not stopped" });
    } catch (error) {
      failed.push({ taskId, reason: error instanceof Error ? error.message : String(error) });
    }
  }));
  return { stopped, failed };
};

/**
 * Grok's turn of its own for a finished background task (auto-wake, on by
 * default; `GROK_AUTO_WAKE` / `features.auto_wake` turns off every wake, so
 * DAEX leaves it on). Captured on 1.0.92 over stdio (2026-11-30): a
 * `_x.ai/task/kill` on an idle session is followed about 2 s later by
 * `_x.ai/queue/changed { runningPromptId: "task-completed-<taskId>",
 * runningKind: "prompt", runningText: "<system-reminder> Background task …
 * killed by the user — do not restart it." }`, then `task_completed
 * { will_wake: true, task_snapshot.explicitly_killed: true }`, and the model
 * answers. The kill takes no parameter that spares the wake (unknown fields
 * are ignored). A `session/cancel` sent on that `queue/changed` ended the turn
 * before any model output (`turn_completed { stop_reason: "cancelled",
 * elapsed_ms: 0 }`).
 */
const GROK_REPORT_PROMPT_PREFIX = "task-completed-";
export const grokBackgroundReportTurn: AcpBackgroundReportTurn = {
  methods: ["_x.ai/queue/changed", "x.ai/queue/changed"],
  read: (_method, params) => {
    const running = grokString(grokRecord(params)?.runningPromptId);
    return running?.startsWith(GROK_REPORT_PROMPT_PREFIX)
      ? running.slice(GROK_REPORT_PROMPT_PREFIX.length) || null
      : null;
  },
};

/** A Grok rewind time: RFC 3339 text or epoch seconds/milliseconds. */
const grokTimeMs = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** The path of one changed or conflicting file in a Grok rewind answer. */
const grokFilePaths = (...values: unknown[]): string[] => {
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    return value.flatMap((entry) => {
      if (typeof entry === "string") return entry.trim() ? [entry.trim()] : [];
      const file = grokRecord(entry);
      const path = grokString(file?.path, file?.file, file?.filePath, file?.file_path);
      return path ? [path] : [];
    });
  }
  return [];
};

/**
 * Grok's rewind on the stdio route (1.0.92; `initialize` `_meta.cancelRewind`),
 * the same `/rewind` its own TUI runs. Shapes read from the 1.0.92 binary's
 * serde tables (`xai-grok-shell/src/extensions/rewind.rs`):
 *
 * - `_x.ai/rewind/points { sessionId }` → `RewindPointsResponse
 *   { rewind_points: [RewindPointInfo { prompt_index, created_at,
 *   num_file_snapshots, has_file_changes, prompt_preview, messageId }] }`.
 *   Snapshots are per file, so `num_file_snapshots` is the file count; Grok
 *   reports no line counts.
 * - `_x.ai/rewind/execute { sessionId, targetPromptIndex | targetResponseId,
 *   messageId?, force? }`. `targetResponseId` is for chat/bridge sessions
 *   only ("use targetPromptIndex for local"), so DAEX's local session sends
 *   the prompt index. → `RewindResponse { success, targetPromptIndex,
 *   revertedFiles, cleanFiles, conflicts: [{ path, conflict_type }], mode,
 *   promptText, error }`. A conflict is a file Grok left alone.
 *
 * Captured live from 1.0.92 over stdio (2026-11-30, two prompts that each
 * wrote a file): without `force` the execute answers `{ success: false,
 * mode: "conversation_only", reverted_files: [], error: null }` and changes
 * nothing; with `force: true` it answers `success: true` and cuts the
 * conversation, but still `mode: "conversation_only"` with no reverted files,
 * and the file stays as the later prompt left it. Grok's own docs say the
 * same ("`/rewind` does not restore files on disk"). So the rewind is
 * conversation only (`restoresFiles: false`): DAEX sends `force`, then
 * restores the files itself from Git, as it does after a Codex rewind
 * (`rewindAcpChat`, `planGitFileRewind`), and its confirm dialog lists them.
 *
 * Each field is read under its camelCase and snake_case names, since the
 * binary carries both spellings.
 */
export const grokRewind: AcpRewind = {
  restoresFiles: false,
  listMethod: "_x.ai/rewind/points",
  listParams: ({ sessionId }) => ({ sessionId }),
  readPoints: (result) => {
    const record = grokRecord(result);
    const list = Array.isArray(result) ? result : record?.rewind_points ?? record?.rewindPoints ?? record?.points;
    if (!Array.isArray(list)) return [];
    return list.flatMap((entry) => {
      const point = grokRecord(entry);
      if (!point) return [];
      const promptIndex = grokNumber(point.prompt_index, point.promptIndex, point.targetPromptIndex);
      if (promptIndex == null) return [];
      const fileCount = grokNumber(point.num_file_snapshots, point.numFileSnapshots);
      const hasFileChanges = point.has_file_changes ?? point.hasFileChanges;
      return [{
        ref: { targetPromptIndex: promptIndex },
        startedAtMs: grokTimeMs(point.created_at ?? point.createdAt),
        promptIndex,
        filesChanged: fileCount ?? (hasFileChanges === false ? 0 : null),
        insertions: null,
        deletions: null,
      }];
    });
  },
  executeMethod: "_x.ai/rewind/execute",
  executeParams: ({ sessionId, point }) => ({ sessionId, ...point.ref, force: true }),
  readResult: (result) => {
    const record = grokRecord(result);
    const error = grokString(record?.error, record?.reason, record?.message);
    const failed = grokFilePaths(record?.conflicts);
    return {
      restored: grokFilePaths(record?.revertedFiles, record?.reverted_files),
      failed,
      error: record?.success !== true || error
        ? error ?? (failed.length
          ? `Grok did not rewind: ${failed.length} file${failed.length === 1 ? "" : "s"} changed since then.`
          : "Grok did not rewind the chat and gave no reason.")
        : null,
    };
  },
};

/** Config option ids Grok 1.0.40 advertises at `session/new` and `session/resume`. */
export const GROK_CONFIG_OPTION_IDS = ["model", "reasoning_effort"] as const;

function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  const args = [
    GROK_NO_AUTO_UPDATE_ARG,
    "--no-plan",
    ...grokPermissionModeFlags(context.permissionMode),
    "agent",
    "--no-leader",
  ];
  // `-m` only sets the process default, and only for some ids: on 1.0.40
  // `-m grok-4.6` opened on grok-4.6, but `-m grok-4.7-build-fast` opened on
  // grok-4.7. A resumed session ignores it. The coordinator therefore also
  // sets the model through `session/set_config_option` after every entry;
  // this flag stays as the process default.
  //
  // `--reasoning-effort` is for builds before 1.0.40, whose session does not
  // advertise a `reasoning_effort` option. On 1.0.40 the flag never reached
  // the session (`--reasoning-effort low` opened at `medium`), so there the
  // effort rides `session/set_config_option`, and a change to this flag alone
  // does not restart a session that advertises the option (`spawnFlag`).
  if (context.modelId?.length) args.push("-m", context.modelId);
  args.push(...grokReasoningEffortFlags(context.reasoningEffort));
  args.push("stdio");
  return {
    command: context.binaryPath,
    args,
    cwd: context.cwd,
    // `GROK_HOME` is vendor-supported. Passing the resolved path keeps an
    // explicit override and the default ~/.grok path consistent with the
    // diagnostics/auth-probe surfaces. The supervision marker must travel
    // alongside --permission-mode or neither half works.
    env: withOptionalEnv(context.baseEnv, {
      GROK_HOME: context.configHome,
      ...grokSupervisionEnv(),
      ...(providerMakesImages("grok") ? {} : grokConfigOverlay(context.baseEnv[GROK_CONFIG_OVERLAY_ENV], "features", { image_gen: false })),
      ...pinnedToolSelfUpdateEnv("grok"),
    }),
  };
}

export const grokDialect = defineAcpDialect({
  providerId: "grok",
  displayName: "Grok",
  tier: "first_class",
  binaryNames: ["grok"],
  buildSpawnPlan,

  // A `session/cancel` REQUEST answers -32601. The notification form works.
  cancelStyle: "notification",
  // Grok's TUI "interject" over its undocumented ACP extension. Not
  // advertised at initialize; the shape `{ sessionId, text }` was read from
  // 1.0.92's own param errors ("missing field `sessionId`", then "`text`").
  // Grok delivers it at the running turn's next safe point. Tried once per
  // message; any error stages the message, and "method not found" stops the
  // tries for the session (`AcpSession.sendMidTurn`).
  midTurnMessage: {
    style: "ext",
    method: "_x.ai/interject",
    params: ({ sessionId, text }) => ({ sessionId, text }),
    advertised: () => true,
  },
  // `_x.ai/subagent/cancel { sessionId, subagentId }` answers
  // `{ subagentId, cancelled, outcome: { kind } }` (1.0.92, probed with an
  // unknown id: `cancelled: false, outcome.kind: "not_found"`). The id is the
  // `subagent_id` of the spawn update (`grokTelemetry.ts`). Grok has no
  // request to message a subagent from the client (`_x.ai/subagent/message`
  // is "method not found").
  subagentStop: {
    method: "_x.ai/subagent/cancel",
    params: ({ sessionId, subagentId }) => ({ sessionId, subagentId }),
    refusal: (result) => {
      const record = result && typeof result === "object" ? result as Record<string, unknown> : null;
      if (record?.cancelled === true) return null;
      const outcome = record?.outcome && typeof record.outcome === "object" ? record.outcome as Record<string, unknown> : null;
      const kind = typeof outcome?.kind === "string" ? outcome.kind : null;
      if (kind === "not_found") return "Grok has no running subagent with that id.";
      if (kind === "already_finished") return "That subagent already finished.";
      return kind ? `Grok did not stop the subagent (${kind}).` : "Grok did not stop the subagent.";
    },
  },
  backgroundTaskStop: grokBackgroundTaskStop,
  stopAllBackground: grokStopAllBackground,
  backgroundReportTurn: grokBackgroundReportTurn,
  rewind: grokRewind,
  // DAEX's bundled skills as a plugin for this session only. Grok 1.0.92's
  // plugin guide: "`_meta.pluginDirs` (`session/new`, and `session/load` on
  // the native shell route) | Session, that session only | Trusted
  // automatically"; a plugin folder may carry `.claude-plugin/plugin.json`,
  // whose `skills` path the bundled root sets to `./`. DAEX runs Grok as a
  // `--no-leader` stdio agent, which is that native route.
  nativeSkillDirs: {
    mechanism: "grok-plugin-dirs",
    meta: (dirs) => ({ pluginDirs: [...dirs] }),
  },
  poolEnvKeys: ["GROK_HOME", "XAI_API_KEY"],
  oneProcessPerSession: false,
  // Grok corrupts binary assets when it proxies reads through the client text
  // file system. This must stay false.
  advertiseFsCapability: false,
  advertiseTerminalCapability: false,
  initializeMeta: { clientIdentifier: "ade" },
  clientInfo: ADE_CLIENT_INFO,

  postSessionNewNotifications: () => [
    // Kept as a best-effort extra. Grok 1.0.13 answers this with
    // "Method not found"; the spawn `--permission-mode` flag plus
    // `_GROK_CLAUDE_MARKER_OVERRIDE=1` are what actually defeat the
    // Claude-settings leak. Older builds may still honor this.
    {
      method: GROK_YOLO_MODE_CHANGED_METHOD,
      params: { auto_mode: false, permission_mode: "ask" },
    },
  ],

  // Grok re-sends its command list repeatedly. The translator dedupes; nothing
  // needs filtering here.
  includeSlashCommand: () => true,

  // The spinner hint rides the session-notification method, whose telemetry
  // reader maps it to nothing. It never reaches the permission bridge.
  extensionNotifications: GROK_EXTENSION_NOTIFICATIONS,
  localUsage: capabilityAbsent,
  readAccount: readGrokAccount,
  // Grok reports its own compactions (`auto_compact_*`), and it sends no
  // `usage_update` to infer one from.
  inferCompaction: false,
  usageUpdateAfterTurn: false,

  sessionIdPersistence: {
    assignableAtLaunch: true,
    sessionsDirName: null,
    idShape: "uuid",
  },

  authProbe: {
    methodId: null,
    loginCommand: "grok login",
    // A stored session token outranks the environment key.
    apiKeyEnvVars: ["XAI_API_KEY"],
  },

  // Tool kinds from `_meta`, command output as text (`grokSessionUpdates.ts`).
  normalizeSessionUpdate: normalizeGrokSessionUpdate,

  degradationNotes: [],
  // Only on a send that carries an audio file: Grok takes no audio prompt.
  audioAttachmentNote: "Grok does not accept audio attachments.",
  // Only grok-4.5 drops images (rule 11); 4.6 and newer see them, so the note
  // shows only on a chat that runs 4.5, from the first send on it.
  degradationNoteForModel: (modelToken) => (
    modelToken === "grok-4.5" || modelToken?.startsWith("grok-4.5-")
      ? "Grok 4.5 cannot see images. Use Grok 4.6 or newer for images."
      : null
  ),

  usage: capability(({ promptResponse }) =>
    readGrokPromptUsage((promptResponse?._meta ?? null) as Record<string, unknown> | null),
  ),

  closeStyle: "close_request",
  closeSession: capability(standardClose),

  loadPolicy: "resume_preferred",
  resumeSession: capability(standardResume),
  loadSession: capability(standardLoad),

  // Model and effort only. The permission posture rides spawn flags (rule 1),
  // so there is no `mode` option and the coordinator sends no mode call.
  sessionConfig: capability(standardSetConfigOption),
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  // Inline images (1.0.92, rule 11). No audio.
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: GROK_CONFIG_OPTION_IDS,
  // A clear puts back the effort the session opened with. A failed set is
  // logged, and the session keeps running on its own effort.
  reasoningEffortOption: {
    configId: "reasoning_effort",
    toAgentValue: resolveGrokReasoningEffort,
    spawnFlag: "--reasoning-effort",
  },
});
