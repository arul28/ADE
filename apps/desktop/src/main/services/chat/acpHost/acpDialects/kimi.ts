/**
 * Kimi dialect. `kimi acp`, native binary from the MoonshotAI/kimi-code repo.
 *
 * This is NOT the deprecated Python `kimi-cli`.
 *
 * Captured handshake, verified live 2026-10-05 on both the installed 0.39.1
 * baseline and 2.1.1, again 2026-10-23 on 2.3.1, and 2026-11-28 on the pinned
 * 2.8.1: `loadSession`, list, resume, **and `session/close`** (also
 * delete/fork/additionalDirectories). A dummy `session/close` returns `{}`. All
 * implement the mode/model/thinking `session/set_config_option` dispatcher,
 * which ADE exposes below. Image prompts yes. Audio no. The `initialize`
 * responses are identical apart from `agentInfo.version`, so
 * `fixtures/kimi.initialize.json` (captured from 2.8.1) describes all of them.
 * 2.8.1 resumes and loads a 2.3.1 session in the same home, and 2.3.1 still
 * opens a home 2.8.1 has used.
 *
 * Fork (side chats): `session/fork { sessionId, cwd, mcpServers }` copies the
 * whole session and opens the copy live in the same process. Through 2.3.x it
 * refuses while the source runs a turn (`SESSION_FORK_ACTIVE_TURN`); 2.8.1
 * forks a running session from a history snapshot instead and refuses only
 * during another history operation. ADE still forks between turns only. ACP
 * has no cut point (the engine's `turnIndex` is not on the wire). Since 2.3.0 a
 * session is locked to the process that holds it (`KIMI_CODE_SESSION_LOCK`), so
 * a fork meant for another process is closed in this one first.
 *
 * Usage (code-verified in the 0.39.1 binary; an authenticated turn is not
 * live-verified on either version, because this machine has no usable Kimi
 * login): after every settled turn Kimi pushes one `usage_update { used,
 * size }`, where `used` is the agent's context token count and `size` the bound
 * model's window. It is
 * skipped while the bound model is not in Kimi's catalog, and it arrives AFTER
 * the `session/prompt` result, so the host waits briefly for it (the same code
 * in 2.3.1 and 2.8.1). The prompt result may also carry the ACP `usage` block
 * (`inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`,
 * `thoughtTokens`, `totalTokens`); 2.3.1 and 2.8.1 send only `stopReason`.
 * Both are read when present; absent stays absent, with no banner.
 * `agentCapabilities.auth.logout` is advertised; ADE has no ACP logout action
 * yet.
 *
 * Kimi cannot take a session id at launch. The host reads the id the agent
 * reports at `session/new`, and W4 stores it. The ids are `session_<uuid>`
 * (2.3.1 and 2.8.1).
 *
 * `KIMI_CODE_HOME` names the config directory itself, and it defaults to
 * `~/.kimi-code`. The config file inside is `config.toml`. ADE does not write
 * that file.
 *
 * Auth: `authenticate` method id `login`, type `terminal` (`kimi login` /
 * `kimi acp --login`). Region is `--region global` (kimi.ai) or
 * `mainland-cn` (kimi.com). Unauthenticated `session/new` is `-32000
 * Authentication required` on 0.39.1, 2.1.1, 2.3.1 and 2.8.1.
 *
 * MCP: the ACP `mcpServers` conversion (`acpMcpServersToConfigRecord`) pins
 * stdio entries to the local runtime (`runtime_id: "local"` through 2.3.x,
 * `environment_id: "local"` in 2.8.1). Verified 2026-11-28 on 2.3.1 and 2.8.1
 * with an API-key provider in a scratch home: an injected stdio server is
 * started and answers `initialize` and `tools/list`. 2.8.0+ waits for injected
 * servers to connect before `session/new` answers.
 *
 * Kimi's workspace registry moved from `workspaces.json` to `projects.json` in
 * 2.8 (see `readKimiWorkspaceRoots` in `externalSessions/discoverKimi.ts`).
 *
 * On Windows the native binary needs Git for Windows, because Git Bash is its
 * shell. W4 runs that preflight check and reports a clear error.
 */

import fs from "node:fs";
import path from "node:path";

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpSpawnContext,
  type AcpSpawnPlan,
  type AcpSubagentTracker,
  type AcpTelemetrySignal,
  type AcpTurnFailure,
  type AcpTurnOutcomeCheck,
} from "../acpHostTypes";
import type { AcpPromptResponse } from "../acpProtocolTypes";
import { kimiCodeConfigHome } from "../../../shared/providerConfigHomes";
import {
  ADE_CLIENT_INFO,
  inlineImagePrompt,
  standardAcpUsage,
  standardClose,
  standardLoad,
  standardResume,
  standardSetConfigOption,
  transportGatedMcpInjection,
  withOptionalEnv,
} from "./shared";
import { readKimiAccount } from "./acpAccounts";
import { pinnedToolSelfUpdateEnv } from "../../../../../shared/pinnedToolSpawnEnv";
import { BRAND } from "../../../../../shared/brand";
import type { AcpSessionUpdate } from "../acpProtocolTypes";
import { ADE_COMPACTION_TOKENS_META } from "../acpTelemetryReaders";

export const KIMI_WINDOWS_DEGRADATION_NOTE =
  "Kimi needs Git for Windows on this machine, because Git Bash is its shell.";

/** Config option ids Kimi Code exposes through `session/set_config_option`. */
export const KIMI_CONFIG_OPTION_IDS = ["mode", "model", "thinking"] as const;

/**
 * Kimi's whole compaction report, `formatCompactionCompleted` in 2.3.1 and
 * 2.8.1: one `agent_message_chunk` of exactly these four lines, with en-US
 * grouped integers. Anchored on the full shape so no streamed reply matches.
 */
const KIMI_COMPACTION_COMPLETED =
  /^Compaction completed\.\n- Messages compacted: \d{1,3}(?:,\d{3})*\n- Tokens before: (\d{1,3}(?:,\d{3})*)\n- Tokens after: (\d{1,3}(?:,\d{3})*)$/;

/**
 * Kimi reports a finished compaction as assistant text, not as a
 * `compaction_update`. That one chunk becomes a completed `compaction_update`
 * carrying the before and after context, so ADE shows a compaction divider
 * instead of the text. Every other update passes through unchanged.
 */
export function normalizeKimiSessionUpdate(update: AcpSessionUpdate): AcpSessionUpdate {
  if (update.sessionUpdate !== "agent_message_chunk" || update.content.type !== "text") return update;
  const match = KIMI_COMPACTION_COMPLETED.exec(update.content.text);
  if (!match) return update;
  const count = (value: string) => Number(value.replaceAll(",", ""));
  return {
    sessionUpdate: "compaction_update",
    status: "completed",
    _meta: { [ADE_COMPACTION_TOKENS_META]: { preTokens: count(match[1]!), postTokens: count(match[2]!) } },
  };
}

/**
 * The title Kimi 2.8.1 gives a subagent tool call over ACP. Its ACP server
 * sends no tool name (`toolCallStartToSessionUpdate`: `title` is the tool's
 * execution description, else its name, and `kind` is `other`), so the call
 * is known by that title: `Agent` and `AgentSwarm` while the arguments stream
 * (`toolCallLazyCreateToSessionUpdate`), then "Launching [background] <type>
 * agent: <description>" or "Launching agent swarm: <description>".
 */
const KIMI_SUBAGENT_TITLE = /^(?:Launching (?:background )?\S+ agent: |Launching agent swarm: )/;
const KIMI_SUBAGENT_TOOLS = new Set(["Agent", "AgentSwarm"]);

const kimiRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const kimiText = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * Kimi runs a subagent as its `Agent` tool and a group of them as
 * `AgentSwarm`, and sends no subagent update over ACP (2.8.1). The row is the
 * tool call, as for Qwen: it opens with the first update that names one of
 * those tools and ends with the call's terminal status. A swarm is one row
 * (ACP carries no per-child events). A background `Agent` call
 * (`run_in_background`) ends its tool call once the child starts, and Kimi
 * reports no later end over ACP, so its row ends there and says so.
 */
export function createKimiSubagentTracker(): AcpSubagentTracker {
  /** Calls seen only by their bare tool name so far; `true` for a swarm. */
  const named = new Map<string, boolean>();
  const open = new Map<string, { background: boolean }>();
  return (update) => {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return [];
    const toolCallId = update.toolCallId;
    if (!toolCallId) return [];
    const title = kimiText(update.title);
    const input = kimiRecord(update.rawInput);
    const status = update.status === "completed" ? "completed" : update.status === "failed" ? "failed" : null;
    if (title && KIMI_SUBAGENT_TOOLS.has(title) && !open.has(toolCallId)) named.set(toolCallId, title === "AgentSwarm");
    const signals: AcpTelemetrySignal[] = [];
    let row = open.get(toolCallId);
    // The row opens once the call is described (its "Launching …" title or its
    // arguments), so it carries the description; a call that ends first opens
    // and closes at once.
    const described = (title != null && KIMI_SUBAGENT_TITLE.test(title)) || (named.has(toolCallId) && (input != null || status != null));
    if (!row && described) {
      const swarm = named.get(toolCallId) === true || title?.startsWith("Launching agent swarm: ") === true;
      named.delete(toolCallId);
      row = { background: input?.run_in_background === true || title?.startsWith("Launching background ") === true };
      open.set(toolCallId, row);
      const description = kimiText(input?.description)
        ?? (title && KIMI_SUBAGENT_TITLE.test(title) ? title.replace(KIMI_SUBAGENT_TITLE, "") : null);
      const agentType = swarm ? "swarm" : kimiText(input?.subagent_type) ?? "coder";
      const model = kimiText(input?.model);
      signals.push({
        kind: "subagent_started",
        agentId: toolCallId,
        agentType,
        ...(model ? { model } : {}),
        ...(description ? { description } : {}),
      });
    }
    if (!row) return signals;
    if (input?.run_in_background === true) row.background = true;
    if (status) {
      open.delete(toolCallId);
      signals.push({
        kind: "subagent_finished",
        agentId: toolCallId,
        status,
        ...(row.background && status === "completed"
          ? { summary: "Moved to the background; Kimi reports no later end over ACP." }
          : {}),
        usage: {},
      });
    }
    return signals;
  };
}

/** Kimi's session ids are `session_<uuid>`; anything else is never turned into a path. */
const KIMI_NATIVE_SESSION_ID = /^[\w-]+$/;
/** The most of a turn's appended log read back; `turn.ended` is near its end. */
const KIMI_WIRE_TAIL_BYTES = 65_536;
/**
 * Kimi answers the prompt from its `turn.ended` event and writes the journal
 * line while it flushes (`TurnProjection.endTurn` awaits
 * `dispatcher.flush()` after dispatching; the wire writer persists
 * asynchronously), so the line can land just after the answer. One late
 * read covers that; T3 Code polls for the same reason.
 */
const KIMI_WIRE_LATE_READ_MS = 250;
const KIMI_FAILURE_MESSAGE_LIMIT = 600;
const KIMI_FAILURE_FALLBACK = "Kimi stopped this turn because of an error.";

/** A main-agent `turn.ended` wire record: `reason` is completed, cancelled, failed or blocked. */
type KimiTurnEnded ={ reason: string; error: Record<string, unknown> | null };

/** `<KIMI_CODE_HOME>/sessions/<workspace>/<id>/agents/main/wire.jsonl` (the layout `discoverKimi.ts` reads). */
async function findKimiWireFile(sessionsDir: string, sessionId: string): Promise<string | null> {
  let workspaces: fs.Dirent[];
  try {
    workspaces = await fs.promises.readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue;
    const file = path.join(sessionsDir, workspace.name, sessionId, "agents", "main", "wire.jsonl");
    try {
      // A link or anything else Kimi did not write is not read.
      if ((await fs.promises.lstat(file)).isFile()) return file;
    } catch {
      // Not in this workspace.
    }
  }
  return null;
}

async function kimiWireSize(file: string): Promise<number | null> {
  try {
    const stat = await fs.promises.lstat(file);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

/** The last main-agent `turn.ended` among the bytes written since `from`; only a bounded tail is read. */
async function readKimiTurnEnded(file: string, from: number): Promise<KimiTurnEnded | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile()) return null;
    // A log that shrank was rewritten: its tail is still the newest record.
    const start = stat.size < from
      ? Math.max(0, stat.size - KIMI_WIRE_TAIL_BYTES)
      : Math.max(from, stat.size - KIMI_WIRE_TAIL_BYTES);
    const length = stat.size - start;
    if (length <= 0) return null;
    handle = await fs.promises.open(file, "r");
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    let ended: KimiTurnEnded | null = null;
    // A line cut at either end does not parse and is skipped.
    for (const line of buffer.subarray(0, bytesRead).toString("utf8").split("\n")) {
      if (!line.includes("\"turn.ended\"")) continue;
      let record: Record<string, unknown> | null;
      try {
        record = kimiRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (record?.type !== "turn.ended" || record.agentId !== "main" || typeof record.reason !== "string") continue;
      ended = { reason: record.reason, error: kimiRecord(record.error) };
    }
    return ended;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function boundedKimiText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > KIMI_FAILURE_MESSAGE_LIMIT ? `${flat.slice(0, KIMI_FAILURE_MESSAGE_LIMIT - 1)}…` : flat;
}

/**
 * The failure a `turn.ended` record describes, if any. Kimi's ACP server
 * answers a failed turn with `end_turn` and no error (2.8.1 `events-map.ts`
 * `turnEndReasonToStopReason`), except a filtered reply (`refusal`) and a
 * sign-in error (rejected). Its error payload is `{ code, message, retryable }`.
 */
function kimiTurnFailure(ended: KimiTurnEnded | null): AcpTurnFailure | null {
  if (ended?.reason !== "failed") return null;
  const code = kimiText(ended.error?.code);
  if (code === "provider.rate_limit") {
    return {
      kind: "usage_limit",
      message: "You have reached Kimi's rate limit.",
      code,
      retryable: true,
      resetAt: null,
    };
  }
  return {
    kind: "provider_error",
    message: boundedKimiText(kimiText(ended.error?.message) ?? "") || KIMI_FAILURE_FALLBACK,
    code,
    retryable: ended.error?.retryable === true,
    resetAt: null,
  };
}

/**
 * Taken before a prompt: finds the session's main wire log and notes where it
 * ends. The check reads what the turn appended, once when the prompt answers
 * (and once more shortly after when the line is not there yet). No polling.
 * Never throws; a log it cannot find leaves the turn to the typed result.
 */
async function watchKimiTurnOutcome(
  { sessionId, env }: { sessionId: string; env?: NodeJS.ProcessEnv },
): Promise<AcpTurnOutcomeCheck | null> {
  if (!KIMI_NATIVE_SESSION_ID.test(sessionId)) return null;
  const sessionsDir = path.join(kimiCodeConfigHome({ env }), "sessions");
  const before = await findKimiWireFile(sessionsDir, sessionId);
  // A new session's log can first appear with its first prompt: all of it is new.
  const startSize = before ? (await kimiWireSize(before)) ?? 0 : 0;
  return async (response: AcpPromptResponse | null) => {
    if (response?.stopReason !== "end_turn") return null;
    const file = before ?? await findKimiWireFile(sessionsDir, sessionId);
    if (!file) return null;
    let ended = await readKimiTurnEnded(file, startSize);
    if (!ended) {
      await new Promise((resolve) => setTimeout(resolve, KIMI_WIRE_LATE_READ_MS));
      ended = await readKimiTurnEnded(file, startSize);
    }
    return kimiTurnFailure(ended);
  };
}

/**
 * DAEX's ACP ladder word as Kimi's ACP mode id (2.8.1 `modes.ts`
 * `acpModeToToggles`: `default` and `plan` are `manual`, `yolo` is `yolo`,
 * `auto` is `auto`). Kimi's ACP mode text calls `auto` "safe operations", but
 * the engine says otherwise: `auto` ("Never Ask") approves every tool with the
 * dangerous-command guard skipped and refuses the agent's questions, while
 * `yolo` ("Ask When Needed") still asks before a dangerous command, a
 * sensitive file or a git control path (`permissionPolicyService.ts`,
 * `dangerous-command-ask.ts`; Kimi #1867). So Full access gets Kimi's `auto`
 * and DAEX's Auto gets Kimi's `yolo`. Accept-edits has no Kimi tier (the spawn
 * refuses it); anything else asks.
 */
function kimiNativeModeValue(mode: string): string {
  switch (mode) {
    case "yolo": return "auto";
    case "auto": return "yolo";
    case "plan": return "plan";
    default: return "default";
  }
}

/**
 * `kimi acp` reads only `--login` and `--region` (2.8.1 `cli/sub/acp.ts`):
 * the top-level `--model`, `--yolo`, `--auto` and `--plan` never reach
 * `runAcpServer`, so the mode and model go through `set_config_option`.
 */
function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  if (context.permissionMode === "auto-edit") {
    throw new Error(
      `Kimi has no accept-edits mode: its next mode up also runs commands without asking. Pick another permission level for this ${BRAND.NAME} chat.`,
    );
  }
  return {
    command: context.binaryPath,
    args: ["acp"],
    cwd: context.cwd,
    env: withOptionalEnv(context.baseEnv, {
      KIMI_CODE_HOME: context.configHome,
      ...pinnedToolSelfUpdateEnv("kimi"),
    }),
  };
}

export const kimiDialect = defineAcpDialect({
  providerId: "kimi",
  displayName: "Kimi",
  tier: "first_class",
  binaryNames: ["kimi"],
  buildSpawnPlan,
  nativeModeValue: kimiNativeModeValue,
  // A rate limit, a network or a provider error arrives as `end_turn`; the
  // session's wire log says the turn failed (`watchKimiTurnOutcome`).
  turnOutcome: watchKimiTurnOutcome,

  // 0.39.1, 2.1.1, 2.3.1 and 2.8.1 answer a `session/cancel` REQUEST with -32601:
  // `session_cancel` is registered as a notification, not a request, in these
  // binaries. The spec-form notification is the method they implement.
  cancelStyle: "notification",
  // No `nativeSkillDirs`: Kimi 2.8.1 has no per-session skill folder over ACP.
  // `session/new`'s `additionalDirectories` reach `sessions.create({
  // additionalDirs })` → `mergeAdditionalDirs`, the session's ephemeral
  // folders, and its project skill source (`WorkspaceRootSkillSource.workDirs`)
  // scans only the main folder, the cwd and `sharedAdditionalDirs` (the saved
  // `.kimi-code/local.toml` and `projects.json` folders). `kimi acp` passes no
  // `--skills-dir` to `runAcpServer`. DAEX's skills reach Kimi chats as text
  // (`/daex-*`) and the roots in the guidance, as for Droid and Muse.
  // Subagent rows from the `Agent` and `AgentSwarm` tool calls (`createKimiSubagentTracker`).
  subagentTracker: createKimiSubagentTracker,
  poolEnvKeys: ["KIMI_CODE_HOME", "MOONSHOT_API_KEY"],
  // The 0.39.1 baseline and 2.1.1 both implement `session/close`. Two chats in
  // the same lane may share.
  oneProcessPerSession: false,
  advertiseFsCapability: false,
  // Kimi has no terminal reverse RPC, so advertising the capability would be a
  // claim it never uses.
  advertiseTerminalCapability: false,
  initializeMeta: null,
  clientInfo: ADE_CLIENT_INFO,
  postSessionNewNotifications: () => [],
  includeSlashCommand: () => true,

  extensionNotifications: {},
  localUsage: capabilityAbsent,
  readAccount: readKimiAccount,
  // Kimi has no compaction event: its "Compaction completed." text becomes one
  // (`normalizeKimiSessionUpdate`), and a sharp context drop covers the rest.
  inferCompaction: true,
  normalizeSessionUpdate: normalizeKimiSessionUpdate,
  // `emitUsageUpdate()` runs after the prompt result settles.
  usageUpdateAfterTurn: true,

  sessionIdPersistence: {
    // The launcher cannot choose the id. The agent mints it.
    assignableAtLaunch: false,
    sessionsDirName: "sessions",
    // `session_<uuid>`, not a bare UUID or a ULID.
    idShape: "opaque",
  },

  authProbe: {
    methodId: "login",
    loginCommand: "kimi login",
    apiKeyEnvVars: ["MOONSHOT_API_KEY"],
  },

  degradationNotes: [],

  usage: capability(standardAcpUsage),

  closeStyle: "close_request",
  closeSession: capability(standardClose),

  loadPolicy: "resume_preferred",
  resumeSession: capability(standardResume),
  loadSession: capability(standardLoad),

  // 0.39.1 and 2.1.1 both implement this ACP v1 dispatcher for the `mode`,
  // `model`, and `thinking` options (`buildSessionConfigOptions`). A build that
  // omits a given option returns its normal ACP error, which the runtime
  // already logs and degrades.
  sessionConfig: capability(standardSetConfigOption),
  modelSelection: capabilityAbsent,
  mcpInjection: capability(transportGatedMcpInjection),
  imagePrompts: capability(inlineImagePrompt),
  configOptionIds: KIMI_CONFIG_OPTION_IDS,
  // The `thinking` option lists `off` plus the model's declared effort levels
  // (0.39.1 and 2.1.1 sources; not live-verified, no usable Kimi login). ADE's
  // levels go through unchanged, and only a level the session offers is sent. A
  // clear puts back the level the session opened with. A failed set is
  // logged, and the session keeps running on its own level.
  reasoningEffortOption: { configId: "thinking", toAgentValue: (effort) => effort },
});
