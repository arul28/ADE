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

import {
  capability,
  capabilityAbsent,
  defineAcpDialect,
  type AcpSpawnContext,
  type AcpSpawnPlan,
  type AcpSubagentTracker,
  type AcpTelemetrySignal,
} from "../acpHostTypes";
import { resolveKimiCliModelForLaunch } from "../../../../../shared/cliLaunch";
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

function buildSpawnPlan(context: AcpSpawnContext): AcpSpawnPlan {
  const args: string[] = [];
  const model = resolveKimiCliModelForLaunch(context.modelId);
  if (model) args.push("--model", model);
  if (context.permissionMode === "yolo") args.push("--yolo");
  else if (context.permissionMode === "auto") args.push("--auto");
  else if (context.permissionMode === "auto-edit") {
    throw new Error(`Kimi ACP cannot honor ${BRAND.NAME}'s auto-edit permission mode; choose a supported Kimi mode.`);
  }
  else if (context.permissionMode === "plan") args.push("--plan");
  args.push("acp");
  return {
    command: context.binaryPath,
    args,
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

  // 0.39.1, 2.1.1, 2.3.1 and 2.8.1 answer a `session/cancel` REQUEST with -32601:
  // `session_cancel` is registered as a notification, not a request, in these
  // binaries. The spec-form notification is the method they implement.
  cancelStyle: "notification",
  // DAEX's bundled skills as Kimi project skills. 2.8.1's `session/new`
  // passes `additionalDirectories` to `sessions.create({ additionalDirs })`,
  // and Kimi scans `<dir>/.agents/skills` in each workspace folder
  // (`projectRootsForDirs`). The folder is the lane's skill shim, laid out that
  // way (`cursorAgentSkillShim.ts`). `session/load` and `session/resume`
  // ignore the field ("engine merges dirs only on create"); the session keeps
  // the folders it was created with.
  nativeSkillDirs: {
    mechanism: "kimi-additional-directories",
    params: (dirs) => ({ additionalDirectories: [...dirs] }),
  },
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
