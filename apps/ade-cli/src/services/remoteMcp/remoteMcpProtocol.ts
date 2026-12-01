import { AsyncLocalStorage } from "node:async_hooks";
import os from "node:os";
import { adeDeprecatedAgentSkillAliases } from "../../../../desktop/src/shared/adeCliGuidance";
import { getErrorMessage } from "../../../../desktop/src/main/services/shared/utils";
import type {
  RemoteMcpActivityEntry,
  RemoteMcpActivityOutcome,
  RemoteMcpConnectionSummary,
  RemoteMcpScope,
} from "../../../../desktop/src/shared/types/remoteMcp";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { listAgentSkills, readAgentSkill } from "../skills/agentSkillCatalogService";
import { adeWithheldAgentSkills, isAgentSkillNamed } from "../../../../desktop/src/shared/agentSkillRoots";
import { remoteMcpAdeVersion } from "./remoteMcpAccount";
import { createRemoteMcpProjects, type RemoteMcpProject, type ResolvedProject } from "./remoteMcpProjects";
import { checkRemoteAdeCommand, redactedCommandForLog, splitCommandLine } from "./remoteMcpCommandPolicy";
import { createRunSlots } from "./remoteMcpRunSlots";
import {
  DEFAULT_TIMEOUT_MS,
  MAX_STDIN_BYTES,
  MAX_TIMEOUT_MS,
  runAdeForRemote,
  type RemoteRunResult,
} from "./remoteMcpRunner";
import {
  buildTypedToolResult,
  EVERY_PROJECT_INPUT,
  explicitTargetRefusal,
  findTypedTool,
  MACHINES_TOOL_NAME,
  nonEmptyString,
  parseTypedRun,
  printsAgentOutput,
  shapedToolResult,
  sweepsEveryProject,
  withToolImage,
  toolText,
  TYPED_TOOLS,
  type TypedShapeContext,
  type TypedTool,
} from "./remoteMcpTools";
import {
  REMOTE_MCP_DEFAULT_PROTOCOL_VERSION,
  rosterStateWords,
  servingStateKnown,
  toolError,
  withMachineLabel,
  type RemoteMcpCallContext,
  type RemoteMcpMachineRouter,
  type RemoteMcpRosterMachine,
  type RemoteMcpToolResult,
} from "./remoteMcpForward";
import { adeAppResourceListing, appDrawsViews, readAdeAppResource, withAppUi } from "./remoteMcpApps";
import { chatIdOf, createChatRouter, type ChatCall } from "./remoteMcpChatRouting";
import { redactOutgoingChatText } from "../../../../desktop/src/main/utils/redaction";
import {
  EVENTS_EXTENSION_ID,
  EVENTS_HERE_TOOL_NAME,
  EVENTS_POLL_TOOL_NAME,
  eventsPollToolDefinition,
} from "./remoteMcpEventCatalog";
import type { RemoteMcpEvents } from "./remoteMcpEvents";
import { FOLLOW_TOOL_NAME, followToolDefinition } from "./remoteMcpFollow";
import { discardPictures, STAGED_PICTURES_INPUT, stagePictures, type StagedPicture } from "./remoteMcpImages";

/** `run` over every item, at most `limit` at a time; results in the items' order. */
async function mapWithLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * ADE MCP's protocol: the JSON-RPC methods an authenticated connection may
 * call (tools, resources, prompts), and running its commands. The HTTP
 * routes, sign-in and token checks stay in remoteMcpService.ts; this answers
 * one message for a connection that already passed them.
 */

export type { RemoteMcpProject } from "./remoteMcpProjects";

export type JsonRpcMessage = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

type ActivityBase = Pick<RemoteMcpActivityEntry, "connectionId" | "label" | "scope" | "tool">;

/** The pictures one call saved, and whether its message may have gone with them. */
type SavedPictures = { staged: StagedPicture[]; sent: boolean };

const MAX_CONCURRENT_REMOTE_RUNS = 4;
/** One connection's share, so a long `chat_wait` cannot shut every other app out. */
const MAX_CONCURRENT_RUNS_PER_CONNECTION = 3;
/**
 * A call over either cap waits this long in line for a slot, then is refused.
 * The run's own timeout starts once it has a slot; a forwarded call's budget
 * (`FORWARD_EXTRA_MS`) and a run on every machine (`FAN_OUT_TIMEOUT_MS`) leave room for it.
 */
const RUN_SLOT_WAIT_MS = 10_000;
/**
 * At most this many calls wait at once; past it a call is refused at once. The
 * relay lets 16 calls into one machine at a time (mcpMachineForwarding.ts), 4 of them running.
 */
const MAX_RUN_SLOT_WAITERS = 12;
const MIN_TIMEOUT_SECONDS = 5;
/** List-shaped tools that take `machine: "all"`. */
const FAN_OUT_TOOL_NAMES = TYPED_TOOLS.filter((tool) => tool.fanOut).map((tool) => tool.name);
const MAX_FAN_OUT = 6;
/**
 * Each machine's budget when a list runs on every machine: 20 s to answer (a
 * forwarded list answers in a few seconds even on Windows with a cold CLI
 * start, and a run past `SLOW_RUN_MS`, the same 20 s, is already logged as
 * slow), plus the time a busy machine may keep the call in line for a run
 * slot. A machine that looks online but sleeps holds the whole call no longer
 * than this, under the 60 s many MCP clients give one request.
 */
const FAN_OUT_TIMEOUT_MS = 20_000 + RUN_SLOT_WAIT_MS;
const FORWARD_EXTRA_MS = 30_000;
const MAX_FORWARD_MS = 10 * 60_000;
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const TOOL_NAME = "daex";
/**
 * The tool's name before the DAEX rename. Still answered (never listed), so an
 * app holding an older tool list keeps working, and forwarded run-tool calls
 * are sent under it (`forwardedCall`); keep it until the `ade` alias is dropped.
 */
const LEGACY_TOOL_NAME = "ade";
const COMMANDS_RESOURCE_URI = "daex://commands";
/** The commands resource's address before the DAEX rename, still readable. */
const LEGACY_COMMANDS_RESOURCE_URI = "ade://commands";
const MAX_PROMPTS = 200;
const MAX_PROMPT_DESCRIPTION_CHARS = 1_024;
/** How long the command catalog is reused before it is read again. */
const CATALOG_TTL_MS = 5 * 60_000;
/** Projects an every-project sweep reads at once. */
const EVERY_PROJECT_PARALLEL = 2;
/** A run longer than this is logged with where its time went (unless the tool waits on purpose). */
const SLOW_RUN_MS = 20_000;

/** A call the HTTP layer said nothing about: no bearer to forward, not forwarded, the per-machine address. */
const NO_CALL_CONTEXT: RemoteMcpCallContext = { bearer: null, via: null, protocolVersion: null, accountMount: false };

/** What a run that the app cancelled answers (the app no longer reads it) and logs. */
const CANCELLED_TEXT = "The app cancelled this call, so DAEX stopped it.";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isCommandsResourceUri(uri: unknown): boolean {
  return uri === COMMANDS_RESOURCE_URI || uri === LEGACY_COMMANDS_RESOURCE_URI;
}

/**
 * Whether a `usage_limits` answer names any signed-in account. A failed call
 * counts as one: its error is the answer, not a reason to ask every computer.
 */
function hasUsageAccounts(result: RemoteMcpToolResult): boolean {
  if (result.isError) return true;
  const value = asRecord(asRecord(result.structuredContent).result);
  return !Array.isArray(value.accounts) || value.accounts.length > 0;
}

/**
 * This machine's own row of a run on every machine, held to the same budget as
 * a forwarded one: past it, the row says what the forwarder says for a machine
 * that did not answer, and the run goes on to finish (and free its slot) on its
 * own. The timer is cleared when the run answers first and never keeps the
 * process alive.
 */
async function withinDeadline(run: Promise<RemoteMcpToolResult>, timeoutMs: number, machineName: string): Promise<RemoteMcpToolResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<RemoteMcpToolResult>((resolve) => {
    timer = setTimeout(
      () => resolve(toolError(`${machineName} didn't answer within ${Math.round(timeoutMs / 1000)}s. It may still be running the call.`)),
      timeoutMs,
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([run, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** A run that never started, as a failed result, so a sweep reports it beside the others. */
function failedRun(message: string): RemoteRunResult {
  return { exitCode: null, stdout: "", stderr: message, timedOut: false, truncated: false, durationMs: 0 };
}

/** Why a connection kept to one computer can't reach this computer, or the one it named. */
function onlyMachineRefusal(only: NonNullable<RemoteMcpConnectionSummary["onlyMachine"]>): string {
  return `This connection reaches only ${only.name}. `
    + "To reach every machine, connect the app with your account's address from DAEX Settings → DAEX MCP.";
}

export function createRemoteMcpProtocol(deps: {
  machineName: () => string;
  listProjects: () => RemoteMcpProject[];
  /** The account's projects as this computer last read them, or null when signed out or never read. */
  accountProjects?: () => Readonly<Record<string, AccountProjectView>> | null;
  record: (entry: Omit<RemoteMcpActivityEntry, "at">) => void;
  warn?: (event: string, data?: Record<string, unknown>) => void;
  /** The account's computers: every tool takes `machine`, and machines_list lists them. */
  machines: RemoteMcpMachineRouter;
  /** MCP Events (SEP-3415): poll and webhook delivery of chat and PR events. */
  events: RemoteMcpEvents;
}) {
  const runSlots = createRunSlots({
    max: MAX_CONCURRENT_REMOTE_RUNS,
    perConnection: MAX_CONCURRENT_RUNS_PER_CONNECTION,
    waitMs: RUN_SLOT_WAIT_MS,
    maxWaiters: MAX_RUN_SLOT_WAITERS,
  });
  /** Links in a result name this computer and the project it ran in, so they open there from anywhere. */
  const shapeContext = (projectId: string | null | undefined): TypedShapeContext => {
    const accountMachineKey = deps.machines.thisMachine().key;
    return { ownership: accountMachineKey && projectId ? { accountMachineKey, projectId } : null };
  };
  const catalogByScope = new Map<RemoteMcpScope, { at: number; text: Promise<string> }>();

  /**
   * Calls in progress, by connection and JSON-RPC request id, so the app's
   * `notifications/cancelled` stops its run (and frees its run slot) at once.
   * The server is stateless, so the id is the app's own: two clients sharing
   * one token may reuse an id, and a cancel that matches more than one call
   * stops none. The call's signal reaches every run and forward under it
   * through `callSignal`, so no function in between has to pass it on.
   */
  const callsInFlight = new Map<string, AbortController[]>();
  const callSignal = new AsyncLocalStorage<AbortSignal>();
  const inFlightKey = (connectionId: string, requestId: string | number): string => `${connectionId}\u0000${typeof requestId}:${requestId}`;

  const trackCall = (key: string, controller: AbortController): void => {
    callsInFlight.set(key, [...(callsInFlight.get(key) ?? []), controller]);
  };
  const untrackCall = (key: string, controller: AbortController): void => {
    const left = (callsInFlight.get(key) ?? []).filter((entry) => entry !== controller);
    if (left.length) callsInFlight.set(key, left);
    else callsInFlight.delete(key);
  };
  const cancelCall = (connection: RemoteMcpConnectionSummary, params: Record<string, unknown>): void => {
    const requestId = params.requestId;
    if (typeof requestId !== "string" && typeof requestId !== "number") return;
    const matches = callsInFlight.get(inFlightKey(connection.id, requestId)) ?? [];
    if (matches.length !== 1) {
      if (matches.length > 1) deps.warn?.("remote_mcp.cancel_ambiguous", { connectionId: connection.id, calls: matches.length });
      return;
    }
    matches[0]!.abort();
  };

  const { resolveProject, recentProjects, missingFolderMessage, projectChoices, accountCopiesOf, otherHoldersOf } = createRemoteMcpProjects(deps);

  // ── MCP ───────────────────────────────────────────────────────────────────

  // The default rule is stated once, in the instructions.
  // An account id (`ap_…`) is an id and `owner/name` is a name: the old text
  // covers both, and every tool repeats it (remoteMcpContextBudget.json).
  const PROJECT_INPUT = { type: "string", description: "Project id, name or path." };

  const toolDefinition = (scope: RemoteMcpScope) => ({
    name: TOOL_NAME,
    title: "Run a DAEX command",
    description: [
      `Runs the DAEX CLI (\`daex\`, or its alias \`ade\`) on ${deps.machineName()}, when no typed tool fits. Add --text for readable output.`,
      `["help"] or ${COMMANDS_RESOURCE_URI} lists the commands; ["<command>","--help"] explains one.`,
      scope === "read" ? "Read-only: commands that change things are refused." : "Full access, like the person's terminal.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description: "The words after `daex`, e.g. [\"lanes\",\"list\",\"--text\"].",
        },
        command: { type: "string", description: "Or the same as one string. No shell runs it." },
        project: PROJECT_INPUT,
        stdin: {
          type: "string",
          maxLength: MAX_STDIN_BYTES,
          description: "Stdin, for `--stdin` or `--body-file -`.",
        },
        timeout_seconds: {
          type: "integer",
          minimum: MIN_TIMEOUT_SECONDS,
          maximum: MAX_TIMEOUT_MS / 1000,
          description: `Default ${DEFAULT_TIMEOUT_MS / 1000}.`,
        },
      },
    },
    annotations: {
      title: "Run a DAEX command",
      readOnlyHint: scope === "read",
      destructiveHint: scope === "write",
      idempotentHint: false,
      openWorldHint: true,
    },
  });

  /**
   * Compact on purpose: every app pays for this list before it does anything
   * (remoteMcpContextBudget.test.ts). Hints the MCP spec defaults are left out:
   * `destructiveHint` and `idempotentHint` mean nothing on a read-only tool.
   */
  const typedToolDefinition = (tool: TypedTool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: {
      type: "object",
      properties: tool.machineWide ? tool.properties : { ...tool.properties, project: PROJECT_INPUT },
      ...(tool.required?.length || tool.explicitTarget
        ? { required: [...(tool.required ?? []), ...(tool.explicitTarget ? ["project"] : [])] }
        : {}),
    },
    annotations: tool.write
      ? { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      : { readOnlyHint: true, openWorldHint: false },
  });

  /** The typed tools a scope sees: write tools only with full access. */
  const typedToolsFor = (scope: RemoteMcpScope): readonly TypedTool[] =>
    scope === "write" ? TYPED_TOOLS : TYPED_TOOLS.filter((tool) => !tool.write);

  const instructions = (scope: RemoteMcpScope): string => [
    `DAEX on ${deps.machineName()}: coding lanes (git worktrees), agent chats and pull requests.`,
    "Use typed tools; `daex` runs the rest.",
    "`machine` (a machines_list key or name) defaults to this machine, `project` to the last opened (chat_start and lanes_create need it); each result names both. A chat id finds its own.",
    // An app without MCP prompts (Grok Bot) reads the same skill through the `daex` tool.
    "To keep up with chats (\"track this\", \"tell me when it's done\"), call `follow`; chat_wait waits a moment for one turn.",
    "The `daex-mcp-client` prompt (or `skill show daex-mcp-client`) explains the workflow.",
    // Only for an account with ADE Cloud: the same answer that lists the `daex-cloud` prompt.
    ...(isAgentSkillNamed("daex-cloud", adeWithheldAgentSkills()) ? [] : ["Before a DAEX Cloud lane, run `cloud status` and follow the `daex-cloud` prompt."]),
    ...(scope === "read" ? ["This connection is read-only."] : []),
  ].join(" ");

  const projectSummary = (resolved: ResolvedProject) => resolved.project
    ? {
      id: resolved.project.projectId,
      name: resolved.project.displayName,
      path: resolved.project.rootPath,
      // The id the account knows this repository by, the same on every computer.
      ...(resolved.project.accountProjectId ? { accountProjectId: resolved.project.accountProjectId } : {}),
    }
    : null;

  /** The first line of every result: which repo the command touched. */
  const projectLine = (resolved: ResolvedProject): string => {
    const project = resolved.project;
    if (!project) return "[project: none; no project is open on this machine, so this ran in the home folder]";
    return `[project: ${project.displayName} · ${project.projectId} · ${project.rootPath}]`;
  };

  /** What every activity entry of one call shares. */
  const logBaseFor = (connection: RemoteMcpConnectionSummary, name: string): ActivityBase => ({
    connectionId: connection.id,
    label: connection.label,
    scope: connection.scope,
    ...(name && name !== TOOL_NAME ? { tool: name } : {}),
  });

  /** Logs a refusal and answers it; `headLine` (the project line) goes first when the call got that far. */
  const refuse = (
    logBase: ActivityBase,
    reason: string,
    extra: { command?: string; project?: string; headLine?: string } = {},
  ): RemoteMcpToolResult => {
    deps.record({
      ...logBase,
      ...(extra.project ? { project: extra.project } : {}),
      command: extra.command ?? "",
      outcome: "refused",
      exitCode: null,
      durationMs: 0,
      detail: reason,
    });
    return toolError(extra.headLine ? `${extra.headLine}\n${reason}` : reason);
  };

  const clampTimeoutSeconds = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS / 1000;
    return Math.min(MAX_TIMEOUT_MS / 1000, Math.max(MIN_TIMEOUT_SECONDS, Math.round(value)));
  };

  /**
   * Runs one call on this computer. Pictures saved for a call whose command
   * did not run, or failed, are deleted; a run that timed out may still have
   * sent them, so those stay.
   */
  const callTool = async (connection: RemoteMcpConnectionSummary, params: Record<string, unknown>): Promise<RemoteMcpToolResult> => {
    const pictures: SavedPictures = { staged: [], sent: false };
    try {
      return await callToolOnce(connection, params, pictures);
    } finally {
      if (!pictures.sent && pictures.staged.length) await discardPictures(pictures.staged);
    }
  };

  const callToolOnce = async (
    connection: RemoteMcpConnectionSummary,
    params: Record<string, unknown>,
    pictures: SavedPictures,
  ): Promise<RemoteMcpToolResult> => {
    const typed = params.name === TOOL_NAME ? null : findTypedTool(params.name);
    if (params.name !== TOOL_NAME && !typed) {
      const names = [TOOL_NAME, ...typedToolsFor(connection.scope).map((tool) => tool.name)].join(", ");
      return toolError(`Unknown tool "${String(params.name)}". The tools are: ${names}.`);
    }
    // A copy: the protocol adds the pictures it saved, and only it may.
    const input: Record<string, unknown> = { ...asRecord(params.arguments) };
    delete input[STAGED_PICTURES_INPUT];
    const logBase = logBaseFor(connection, typed?.name ?? TOOL_NAME);
    const resolved = await resolveProject(input.project);
    if ("error" in resolved) return refuse(logBase, resolved.error);
    const projectName = resolved.project?.displayName;
    // A refusal still names the project, like every other result.
    const refuseHere = (command: string, reason: string) =>
      refuse(logBase, reason, { command, project: projectName, headLine: projectLine(resolved) });
    // Write tools are not listed for a read-only connection; one that calls
    // one anyway gets the reason, not a policy list.
    if (typed?.write && connection.scope !== "write") {
      return refuseHere("", `This connection is read-only, so it can't run ${typed.name}. The person can give this app full access in DAEX Settings → DAEX MCP.`);
    }
    let words: unknown;
    let stdin: string | null = null;
    if (typed) {
      if (typed.attachments) {
        // Pictures sent inline, saved where the desktop saves a pasted one (callTool deletes them when the call fails).
        const saved = await stagePictures(input, resolved.project?.rootPath ?? null);
        if ("error" in saved) return refuseHere("", saved.error);
        pictures.staged = saved.staged;
        if (saved.staged.length) input[STAGED_PICTURES_INPUT] = saved.staged;
      }
      const built = typed.build(input);
      if ("error" in built) return refuseHere("", built.error);
      words = built.argv;
      stdin = typed.stdin?.(input) ?? null;
      if (stdin !== null && Buffer.byteLength(stdin, "utf8") > MAX_STDIN_BYTES) {
        return refuseHere("", `That is larger than ${MAX_STDIN_BYTES / 1024} KB. Send it in chunks with \`offset\`.`);
      }
    } else {
      words = input.args;
      if (words === undefined && typeof input.command === "string") {
        words = splitCommandLine(input.command);
        if (words === null) return refuseHere("", "The command has an unclosed quote.");
      }
      if (typeof input.stdin === "string") {
        if (Buffer.byteLength(input.stdin, "utf8") > MAX_STDIN_BYTES) {
          return refuseHere("", `\`stdin\` is larger than ${MAX_STDIN_BYTES / 1024} KB.`);
        }
        stdin = input.stdin;
      }
    }
    const verdict = checkRemoteAdeCommand(words, connection.scope, { hasStdin: stdin !== null });
    const loggedCommand = Array.isArray(words) ? redactedCommandForLog(words.filter((w): w is string => typeof w === "string")) : "";
    if (!verdict.ok) return refuseHere(loggedCommand, verdict.reason);
    const logged = { ...logBase, ...(projectName ? { project: projectName } : {}), command: loggedCommand };
    const timeoutMs = typed?.timeoutMs ? typed.timeoutMs(input) : clampTimeoutSeconds(input.timeout_seconds) * 1000;
    // Aborts when the app cancels this call (`notifications/cancelled`).
    const signal = callSignal.getStore();
    const runIn = (cwd: string, project: RemoteMcpProject | null) => runAdeForRemote({
      argv: verdict.args,
      cwd,
      missingCwdMessage: () => missingFolderMessage(project, cwd),
      timeoutMs,
      connectionId: connection.id,
      connectionLabel: connection.label,
      role: connection.scope === "write" ? "cto" : "agent",
      stdin,
      ...(typed?.maxOutputBytes ? { maxOutputBytes: typed.maxOutputBytes } : {}),
      ...(signal ? { signal } : {}),
    });
    const busy = await runSlots.take(connection.id, signal);
    if (busy === "cancelled") {
      deps.record({ ...logged, outcome: "failed", exitCode: null, durationMs: 0, detail: CANCELLED_TEXT });
      return toolError(CANCELLED_TEXT);
    }
    if (busy) {
      deps.record({ ...logged, outcome: "busy", exitCode: null, durationMs: 0 });
      return toolError(busy === "machine"
        ? `This machine is already running ${MAX_CONCURRENT_REMOTE_RUNS} remote commands. Wait for one to finish, then retry.`
        : `This app already has ${MAX_CONCURRENT_RUNS_PER_CONNECTION} commands running. Wait for one to finish, then retry.`);
    }
    let result: RemoteRunResult;
    try {
      // A sweep that must be asked for runs even over one project, so its rows name their project.
      const asked = typed?.everyProject?.onlyWhenAsked === true;
      const sweeps = typed?.everyProject && (asked ? sweepsEveryProject(input) : !nonEmptyString(input.project));
      const everyProject = sweeps ? await recentProjects() : null;
      if (typed && everyProject && everyProject.length > (asked ? 0 : 1)) {
        // One slot for the whole sweep, so a sweep cannot take every run this computer has.
        return await sweepProjects(typed, input, everyProject, runIn, logBase, loggedCommand);
      }
      result = await runIn(resolved.cwd, resolved.project);
    } catch (error) {
      const message = getErrorMessage(error);
      deps.record({ ...logged, outcome: "failed", exitCode: null, durationMs: 0, detail: message });
      return toolError(message);
    } finally {
      runSlots.release(connection.id);
    }
    const answered = (typed?.okExitCodes ?? [0]).includes(result.exitCode ?? -1);
    // A run stopped part way may already have sent the message with them.
    pictures.sent = answered || result.timedOut || result.cancelled === true;
    if (result.cancelled) {
      deps.record({ ...logged, outcome: "failed", exitCode: null, durationMs: result.durationMs, detail: CANCELLED_TEXT });
      return toolError(`${projectLine(resolved)}\n${CANCELLED_TEXT}`);
    }
    const outcome: RemoteMcpActivityOutcome = result.timedOut ? "timeout" : answered ? "ok" : "failed";
    // `ade help` once ran past a minute on a computer where it takes half a
    // second; a slow run says where its time went.
    if (result.timedOut || (result.durationMs > SLOW_RUN_MS && !typed?.timeoutMs)) {
      deps.warn?.("remote_mcp.slow_run", {
        command: loggedCommand,
        durationMs: result.durationMs,
        launchMs: result.launchMs ?? null,
        timedOut: result.timedOut,
        exitCode: result.exitCode,
      });
    }
    deps.record({ ...logged, outcome, exitCode: result.exitCode, durationMs: result.durationMs });
    const headLine = projectLine(resolved);
    if (typed) {
      const { answer, raw } = buildTypedToolResult(typed, input, result, {
        headLine,
        project: projectSummary(resolved),
        context: shapeContext(resolved.project?.projectId),
      });
      // A picture file is read only from inside an open project's folder.
      return typed.image || typed.inlineImage ? await withToolImage(typed, raw, answer, resolved.project?.rootPath ?? null) : answer;
    }
    // What a shell or an agent printed: secrets in it are masked on the way out.
    const shown = printsAgentOutput(verdict.args) ? { ...result, stdout: redactOutgoingChatText(result.stdout) } : result;
    return {
      content: [{ type: "text", text: `${headLine}\n${toolText(shown)}` }],
      isError: result.timedOut || result.exitCode !== 0,
    };
  };

  /**
   * A typed tool with `everyProject`, run in each recent project two at a
   * time and merged into one result. A project whose run fails (or throws) is
   * named as missed; the sweep fails only when none answered.
   */
  const sweepProjects = async (
    tool: TypedTool,
    input: Record<string, unknown>,
    projects: readonly RemoteMcpProject[],
    runIn: (cwd: string, project: RemoteMcpProject) => Promise<RemoteRunResult>,
    logBase: ActivityBase,
    command: string,
  ): Promise<RemoteMcpToolResult> => {
    const parts = await mapWithLimit(projects, EVERY_PROJECT_PARALLEL, async (project) => {
      let run: RemoteRunResult;
      try {
        run = await runIn(project.rootPath, project);
      } catch (error) {
        // Settle like a failed run, so the slot is held until every sibling is done.
        run = failedRun(getErrorMessage(error));
      }
      return { project, run, parsed: parseTypedRun(tool, input, run, shapeContext(project.projectId)) };
    });
    const answered = parts.flatMap((part) => (part.parsed ? [{ project: part.project, value: part.parsed.value }] : []));
    const durationMs = Math.max(0, ...parts.map((part) => part.run.durationMs));
    deps.record({
      ...logBase,
      command,
      outcome: answered.length ? "ok" : "failed",
      exitCode: answered.length ? 0 : null,
      durationMs,
      detail: `${answered.length} of ${parts.length} projects`,
    });
    if (!answered.length) {
      return toolError(`Couldn't read any project on this machine:\n${parts.map((part) => `${part.project.displayName}: ${toolText(part.run, tool.maxOutputBytes)}`).join("\n")}`);
    }
    const { value, more } = tool.everyProject!.merge(answered.map((part) => ({
      project: { id: part.project.projectId, name: part.project.displayName },
      result: part.value,
    })), input);
    const missed = parts.filter((part) => !part.parsed).map((part) => part.project.displayName);
    const headLine = `[projects: ${answered.map((part) => part.project.displayName).join(", ")}${missed.length ? `; couldn't read ${missed.join(", ")}` : ""}]`;
    return shapedToolResult(tool, input, value, { headLine, project: null, ...(more ? { more } : {}) });
  };

  /**
   * `ade help --json` as this scope sees it, read once and kept a few minutes.
   * Callers that arrive while it is being read share that one read.
   */
  const commandCatalog = (scope: RemoteMcpScope): Promise<string> => {
    const cached = catalogByScope.get(scope);
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.text;
    const reading = readCommandCatalog(scope);
    catalogByScope.set(scope, { at: Date.now(), text: reading });
    // A failed read is not kept, so the next call tries again.
    reading.catch(() => {
      if (catalogByScope.get(scope)?.text === reading) catalogByScope.delete(scope);
    });
    return reading;
  };

  const readCommandCatalog = async (scope: RemoteMcpScope): Promise<string> => {
    const resolved = await resolveProject(undefined);
    const result = await runAdeForRemote({
      argv: ["help", "--json"],
      cwd: "error" in resolved ? os.homedir() : resolved.cwd,
      timeoutMs: 30_000,
      connectionId: "catalog",
      connectionLabel: "DAEX MCP",
      role: scope === "write" ? "cto" : "agent",
    });
    if (result.exitCode !== 0 || result.truncated) throw new Error("DAEX could not list its commands right now.");
    return result.stdout;
  };

  const skillUnreadable = (filePath: string, error: unknown): void => {
    deps.warn?.("remote_mcp.skill_unreadable", { path: filePath, error: getErrorMessage(error) });
  };

  // ── Other computers of the account ────────────────────────────────────────

  /**
   * Every call may name a computer (`machine`). This one runs it as before;
   * another one gets the same `tools/call` through the relay (remoteMcpForward.ts)
   * and its answer comes back marked `[machine: …]`. List tools take "all".
   *
   * A connection kept to one computer (`onlyMachine`: made before accounts,
   * or signed in on that computer's own address) reaches only that computer: on the account address its calls go there, and
   * anywhere else they are refused, whatever they name.
   */
  const routeToolCall = async (
    connection: RemoteMcpConnectionSummary,
    params: Record<string, unknown>,
    context: RemoteMcpCallContext,
  ): Promise<RemoteMcpToolResult> => {
    const router = deps.machines;
    const name = typeof params.name === "string" ? params.name : "";
    const input = asRecord(params.arguments);
    // `follow: true` on chat_start / chat_send: made here once the call worked; the call goes on without it.
    if ((name === "chat_start" || name === "chat_send") && "follow" in input) {
      const { follow, ...callInput } = input;
      const result = await routeToolCall(connection, { ...params, arguments: callInput }, context);
      return follow === true && callInput.dry_run !== true ? await deps.events.followAfterChatCall(connection, name, callInput, result) : result;
    }
    const logBase = logBaseFor(connection, name);
    const self = router.thisMachine();
    const only = connection.onlyMachine ?? null;
    const onlyElsewhere = only !== null && only.machineKey !== self.key;
    if (onlyElsewhere && (!context.accountMount || context.via)) return refuse(logBase, onlyMachineRefusal(only));
    if (name === MACHINES_TOOL_NAME) return await machinesListResult(logBase);
    if (name === EVENTS_POLL_TOOL_NAME || name === FOLLOW_TOOL_NAME || (name === EVENTS_HERE_TOOL_NAME && context.via)) {
      return await deps.events.toolCall(connection, name, input, context);
    }
    const { machine: selector, ...rest } = input;
    const localParams = { ...params, arguments: rest };
    const noSelector = selector === undefined || selector === null || selector === "";
    const chatCall = (sessionId: string): ChatCall => ({
      connection, name, params, input: rest, sessionId, context, only, refuse: (reason) => refuse(logBase, reason),
    });
    const explicitTarget = findTypedTool(name)?.explicitTarget && !context.via;
    if (explicitTarget && !nonEmptyString(rest.project)) {
      return refuse(logBase, explicitTargetRefusal(name, await projectChoices()));
    }
    // A project this computer has no copy of goes to a computer that has one.
    if (noSelector && !context.via && !only) {
      const routed = await routeToProjectHolder(connection, name, rest, context, logBase);
      if (routed) return routed;
    }
    // On the account address a new chat or lane needs `machine`, unless this is the one machine with the project.
    if (explicitTarget && noSelector && context.accountMount && !only) {
      const others = await otherHoldersOf(String(rest.project));
      if (others === null) return refuse(logBase, `${name} needs \`machine\`. ${await onlineMachinesSentence()}`);
      if (others.length) return refuse(logBase, `${name} needs \`machine\`: ${others.join(", ")} also ${others.length === 1 ? "has" : "have"} the project. Pass one of them, or ${self.name} (${self.key}), as \`machine\`.`);
    }
    if (noSelector) {
      if (onlyElsewhere) return await forwardToOnlyMachine(connection, name, rest, only, context, logBase);
      const sessionId = chatIdOf(name, rest);
      if (sessionId) return await chats.callAnywhere(chatCall(sessionId), self);
      const result = await callTool(connection, params);
      // Limits are read through each computer's own provider sign-ins. When
      // the computer that answered has none, the others are asked instead of
      // answering "not signed in here".
      if (name === "usage_limits" && context.accountMount && !context.via && !only && !hasUsageAccounts(result)) {
        return await fanOut(connection, name, params, rest, context, null, result);
      }
      // On the account address any computer may answer: say which one did.
      return context.accountMount ? withMachineLabel(result, self) : result;
    }
    if (typeof selector !== "string") return refuse(logBase, "`machine` must be a machine's name or key from machines_list.");
    if (selector.trim().toLowerCase() === "all") {
      if (!findTypedTool(name)?.fanOut) {
        return refuse(logBase, `machine "all" works with ${FAN_OUT_TOOL_NAMES.join(", ")}. Name one machine for ${name}.`);
      }
      if (context.via) return refuse(logBase, `This call came through ${context.via}; DAEX MCP sends a call on one hop only.`);
      return await fanOut(connection, name, localParams, rest, context, only?.machineKey ?? null);
    }
    const resolved = await router.resolve(selector);
    if (resolved.kind === "error") return refuse(logBase, resolved.message);
    const targetKey = resolved.kind === "here" ? resolved.machine.key : resolved.machine.machineKey;
    if (only && targetKey !== only.machineKey) return refuse(logBase, onlyMachineRefusal(only));
    if (resolved.kind === "here") {
      const sessionId = chatIdOf(name, rest);
      // Named this computer: its other projects count, other computers don't.
      const answer = sessionId
        ? await chats.callHere({ ...chatCall(sessionId), params: localParams })
        : await callTool(connection, localParams);
      return withMachineLabel(answer, resolved.machine);
    }
    if (context.via) {
      return refuse(
        logBase,
        `This call came through ${context.via}; DAEX MCP sends a call on one hop only, so it can't reach ${resolved.machine.name} from here.`,
      );
    }
    const reason = router.unavailableReason(resolved.machine);
    if (reason) return refuse(logBase, `${reason} ${await onlineMachinesSentence()}`);
    return await forwardTo(connection, name, rest, resolved.machine, context, forwardTimeoutMs(name, rest));
  };

  const chats = createChatRouter({
    callTool,
    forwardTo: (call, input, machine) => forwardTo(call.connection, call.name, input, machine, call.context, forwardTimeoutMs(call.name, input)),
    machines: deps.machines,
    onlineMachinesSentence: () => onlineMachinesSentence(),
    onlyMachineRefusal,
    relabelProject: async (result, projectId) => {
      const resolved = await resolveProject(projectId);
      if ("error" in resolved || !resolved.project) return result;
      const line = projectLine(resolved);
      const content = result.content.map((item, index) => index === 0 && item.type === "text" && typeof item.text === "string"
        ? { ...item, text: item.text.replace(/^\[project: [^\n]*\]/, line) }
        : item);
      const structured = result.structuredContent && "project" in result.structuredContent
        ? { ...result.structuredContent, project: projectSummary(resolved) }
        : result.structuredContent;
      return { ...result, content, ...(structured ? { structuredContent: structured } : {}) };
    },
    callSignal: () => callSignal.getStore(),
    ...(deps.warn ? { warn: deps.warn } : {}),
  });

  const onlineMachinesSentence = async (): Promise<string> => {
    const online = (await deps.machines.roster()).filter((machine) => machine.online === true && machine.serving && machine.included);
    return online.length
      ? `Online now: ${online.map((machine) => `${machine.name} (${machine.machineKey})`).join(", ")}.`
      : "No machine is online and serving right now.";
  };

  /** A connection from before accounts, on the account address of another computer: its call goes to its own. */
  const forwardToOnlyMachine = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    input: Record<string, unknown>,
    only: NonNullable<RemoteMcpConnectionSummary["onlyMachine"]>,
    context: RemoteMcpCallContext,
    logBase: ActivityBase,
  ): Promise<RemoteMcpToolResult> => {
    const resolved = await deps.machines.resolve(only.machineKey);
    if (resolved.kind !== "remote") return refuse(logBase, onlyMachineRefusal(only));
    const reason = deps.machines.unavailableReason(resolved.machine);
    if (reason) return refuse(logBase, reason);
    return await forwardTo(connection, name, input, resolved.machine, context, forwardTimeoutMs(name, input));
  };

  /**
   * A call that names a `project` and no `machine`, when this computer has no
   * copy of that project: the account's project list says which computers
   * have one, and the call goes there. A read goes to the first that can take
   * it (online and serving first, then by name, then key); a write goes only
   * when exactly one has it, and is refused with their names when several do.
   * Null when this computer has the project or the list can't tell: the call
   * runs here as before. Costs no network call but the roster's directory
   * read (reused 15 s), and only for a project that is not here.
   */
  const routeToProjectHolder = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    input: Record<string, unknown>,
    context: RemoteMcpCallContext,
    logBase: ActivityBase,
  ): Promise<RemoteMcpToolResult | null> => {
    const requested = nonEmptyString(input.project);
    const typed = name === TOOL_NAME ? null : findTypedTool(name);
    if (!requested || typed?.machineWide) return null;
    if (name !== TOOL_NAME && !typed) return null;
    const here = await resolveProject(requested);
    if (!("error" in here) || !here.notHere) return null;
    const copies = accountCopiesOf(requested);
    if (!copies) return null;
    const router = deps.machines;
    const self = router.thisMachine();
    const holders = (await router.roster())
      .filter((machine) => !machine.isThisMachine && machine.included && copies.machineKeys.includes(machine.machineKey));
    if (!holders.length) return null;
    const usable = (machine: RemoteMcpRosterMachine) => router.unavailableReason(machine) === null;
    const ranked = [...holders].sort((left, right) =>
      Number(usable(right)) - Number(usable(left))
      || Number(right.online === true) - Number(left.online === true)
      || left.name.localeCompare(right.name)
      || left.machineKey.localeCompare(right.machineKey));
    const named = (machines: readonly RemoteMcpRosterMachine[]) => machines.map((machine) => `${machine.name} (${machine.machineKey})`).join(", ");
    // The run tool may change anything a full-access connection may.
    const writes = typed ? typed.write === true : connection.scope === "write";
    if (writes && ranked.length > 1) {
      return refuse(
        logBase,
        `${self.name} has no copy of ${copies.name}, and more than one machine has: ${named(ranked)}. `
          + `Pass one of them as \`machine\` for ${name}.`,
      );
    }
    const target = ranked[0]!;
    const reason = router.unavailableReason(target);
    if (reason) {
      return refuse(logBase, `${self.name} has no copy of ${copies.name}; ${named(ranked)} ${ranked.length === 1 ? "has" : "have"} one. ${reason} ${await onlineMachinesSentence()}`);
    }
    const forwarded = { ...input, project: copies.projectForTarget };
    const result = await forwardTo(connection, name, forwarded, target, context, forwardTimeoutMs(name, forwarded));
    const others = ranked.slice(1);
    const note = `[${self.name} has no copy of ${copies.name}, so ${target.name} answered${others.length ? `; also on ${others.map((machine) => machine.name).join(", ")}` : ""}]`;
    const content = result.content.map((item, index) => (index === 0 && item.type === "text" && typeof item.text === "string"
      ? { ...item, text: item.text.replace(/^(\[machine: [^\]\n]*\])/, (label) => `${label}\n${note}`) }
      : item));
    const projectRoute = { project: copies.name, from: self.name, to: target.name, ...(others.length ? { alsoOn: others.map((machine) => machine.name) } : {}) };
    return {
      ...result,
      content,
      ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, projectRoute } } : {}),
    };
  };

  /** The forwarded call's budget: the tool's own timeout plus room for the trip, at most 10 minutes. */
  const forwardTimeoutMs = (name: string, input: Record<string, unknown>): number => {
    const typed = name === TOOL_NAME ? null : findTypedTool(name);
    const toolMs = typed?.timeoutMs ? typed.timeoutMs(input) : clampTimeoutSeconds(input.timeout_seconds) * 1000;
    return Math.min(MAX_FORWARD_MS, toolMs + FORWARD_EXTRA_MS);
  };

  /** The `daex` tool's command for this computer's log; a typed tool's is logged where it runs. */
  const commandForLog = (name: string, input: Record<string, unknown>): string => {
    if (name !== TOOL_NAME) return "";
    const words = Array.isArray(input.args)
      ? input.args
      : typeof input.command === "string" ? splitCommandLine(input.command) : null;
    return Array.isArray(words) ? redactedCommandForLog(words.filter((word): word is string => typeof word === "string")) : "";
  };

  const firstText = (result: RemoteMcpToolResult): string =>
    result.content.find((item) => item?.type === "text" && typeof item.text === "string")?.text ?? "";

  /**
   * The run tool as another machine is sent it. Released machines know only
   * the tool `ade` and strip only a leading `ade` from the command, and brains
   * are not behind the client minimum version, so a forwarded run-tool call
   * goes out as `ade` with a leading `daex` sent as `ade`. New machines map
   * `ade` to `daex`. Keep until the `ade` alias is dropped.
   */
  const forwardedCall = (name: string, input: Record<string, unknown>): { name: string; arguments: Record<string, unknown> } => {
    if (name !== TOOL_NAME) return { name, arguments: input };
    let args = input;
    if (Array.isArray(input.args)) {
      if (input.args[0] === "daex") args = { ...input, args: ["ade", ...input.args.slice(1)] };
    } else if (typeof input.command === "string" && /^\s*daex(?=\s|$)/.test(input.command)) {
      args = { ...input, command: input.command.replace(/^(\s*)daex/, "$1ade") };
    }
    return { name: LEGACY_TOOL_NAME, arguments: args };
  };

  const forwardTo = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    input: Record<string, unknown>,
    machine: RemoteMcpRosterMachine,
    context: RemoteMcpCallContext,
    timeoutMs: number,
  ): Promise<RemoteMcpToolResult> => {
    const started = Date.now();
    // A cancel from the app stops the wait here and goes on to the other computer.
    const signal = callSignal.getStore();
    const result = await deps.machines.forward(machine, forwardedCall(name, input), context, timeoutMs, signal);
    deps.record({
      ...logBaseFor(connection, name),
      command: commandForLog(name, input),
      outcome: result.isError ? "failed" : "ok",
      exitCode: null,
      durationMs: Date.now() - started,
      forwardedTo: machine.name,
      ...(result.isError ? { detail: firstText(result) } : {}),
    });
    return withMachineLabel(result, { key: machine.machineKey, name: machine.name });
  };

  /**
   * A list tool on every included computer at once (or, for a connection
   * from before accounts, on its one computer), at most six in flight, one
   * row per computer.
   */
  const fanOut = async (
    connection: RemoteMcpConnectionSummary,
    name: string,
    callParams: Record<string, unknown>,
    callInput: Record<string, unknown>,
    context: RemoteMcpCallContext,
    onlyMachineKey: string | null,
    /** This machine's answer, when it already gave one. */
    hereResult?: RemoteMcpToolResult,
  ): Promise<RemoteMcpToolResult> => {
    const router = deps.machines;
    // A list whose every-project sweep must be asked for (chat_list) asks for
    // it on every computer when no project is named.
    const sweep = findTypedTool(name)?.everyProject?.onlyWhenAsked === true && !nonEmptyString(callInput.project);
    const input = sweep ? { ...callInput, [EVERY_PROJECT_INPUT]: true } : callInput;
    const localParams = sweep ? { ...callParams, arguments: { ...asRecord(callParams.arguments), [EVERY_PROJECT_INPUT]: true } } : callParams;
    const targets = (await router.roster()).filter((machine) =>
      (machine.isThisMachine || machine.included) && (!onlyMachineKey || machine.machineKey === onlyMachineKey));
    const self = router.thisMachine();
    // One machine asleep or stuck, this one included, must not cost the others' answers.
    const timeoutMs = Math.min(forwardTimeoutMs(name, input), FAN_OUT_TIMEOUT_MS);
    const rows = await mapWithLimit(targets, MAX_FAN_OUT, async (machine) => {
      const ref = machine.isThisMachine ? self : { key: machine.machineKey, name: machine.name };
      const reason = machine.isThisMachine ? null : router.unavailableReason(machine);
      const result = reason
        ? toolError(reason)
        : machine.isThisMachine
          ? hereResult ?? await withinDeadline(callTool(connection, localParams), timeoutMs, self.name)
          : await forwardTo(connection, name, input, machine, context, timeoutMs);
      const text = firstText(result).replace(/^\[machine: [^\]\n]*\]\n?/, "");
      return result.isError
        ? { machine: ref, ok: false, error: text, text }
        : { machine: ref, ok: true, result: result.structuredContent ?? { text }, text };
    });
    return {
      content: [{
        type: "text",
        text: rows.map((row) => `[machine: ${row.machine.name}]${row.ok ? "" : " failed"}\n${row.text}`).join("\n\n")
          || "No machines to ask.",
      }],
      structuredContent: { view: name, machines: rows.map(({ text: _text, ...row }) => row) },
      isError: rows.length > 0 && rows.every((row) => !row.ok),
    };
  };

  const machinesListResult = async (logBase: ActivityBase): Promise<RemoteMcpToolResult> => {
    const started = Date.now();
    const roster = await deps.machines.roster();
    const machines = roster.map((machine) => ({
      name: machine.name,
      key: machine.machineKey,
      ...(machine.hostname ? { hostname: machine.hostname } : {}),
      online: machine.online,
      included: machine.included,
      // null: its ADE never reported, so whether it serves is unknown.
      serving: servingStateKnown(machine) ? machine.serving : null,
      notServingReason: machine.notServingReason,
      reportedAt: machine.reportedAt,
      lastSeenAt: machine.lastSeenAt ?? null,
      supported: machine.supported,
      isThisMachine: machine.isThisMachine,
    }));
    deps.record({ ...logBase, command: "", outcome: "ok", exitCode: null, durationMs: Date.now() - started });
    const describe = (machine: (typeof roster)[number]) => [
      machine.isThisMachine ? `${machine.name} (answering)` : machine.name,
      machine.online === null ? "online unknown" : machine.online ? "online" : "offline",
      rosterStateWords(machine),
    ].join(" · ");
    return {
      content: [{ type: "text", text: roster.map(describe).join("\n") || "No machines found." }],
      structuredContent: { view: MACHINES_TOOL_NAME, machines },
      isError: false,
    };
  };

  const machineInput = (toolName: string) => (findTypedTool(toolName)?.fanOut
    ? { type: "string", description: "Or \"all\"." }
    : { type: "string" });

  const machinesToolDefinition = () => ({
    name: MACHINES_TOOL_NAME,
    title: "List machines",
    description: "The machines on this DAEX account: online, serving or why not, and which one answers.",
    inputSchema: { type: "object", properties: {} as Record<string, unknown> },
    annotations: { readOnlyHint: true, openWorldHint: false },
  });

  /** Adds `machine` to every tool and lists machines_list. */
  const withMachineTools = <T extends { name: string; inputSchema: { properties?: Record<string, unknown> } }>(
    tools: T[],
  ): Array<T | ReturnType<typeof machinesToolDefinition>> => [
    ...tools.map((tool) => ({
      ...tool,
      inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, machine: machineInput(tool.name) } },
    })),
    machinesToolDefinition(),
    eventsPollToolDefinition(),
    followToolDefinition(),
  ];

  const handleRpc = async (
    connection: RemoteMcpConnectionSummary,
    message: JsonRpcMessage | null,
    /** What the HTTP layer knows: the bearer, a forwarding computer, the address used. */
    context: RemoteMcpCallContext = NO_CALL_CONTEXT,
  ): Promise<Record<string, unknown> | null> => {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } };
    }
    const id = message.id;
    const isRequest = id !== undefined && id !== null && (typeof id === "string" || typeof id === "number");
    const method = typeof message.method === "string" ? message.method : "";
    // Notifications and stray responses need no answer. A cancel stops the
    // call it names, when that call runs on this computer (or was forwarded
    // from it: the forward passes the cancel on).
    if (!isRequest) {
      if (method === "notifications/cancelled") cancelCall(connection, asRecord(message.params));
      return null;
    }
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id, error: { code, message: text } });
    if (message.jsonrpc !== "2.0" || !method) return fail(-32600, "Invalid JSON-RPC request.");
    const params = asRecord(message.params);
    // A connection kept to another computer reads none of this one's
    // projects: no skills and no command catalog (the tools refuse it too).
    const only = connection.onlyMachine ?? null;
    if (only && only.machineKey !== deps.machines.thisMachine().key) {
      if (method === "prompts/list") return reply({ prompts: [] });
      if (method === "prompts/get" || (method === "resources/read" && isCommandsResourceUri(params.uri))) {
        return fail(-32602, onlyMachineRefusal(only));
      }
    }
    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        return reply({
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : REMOTE_MCP_DEFAULT_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
            extensions: { [EVENTS_EXTENSION_ID]: {} },
            // Clients built on the draft before SEP-3415 read this key.
            events: {},
          },
          serverInfo: { name: "daex", title: `DAEX on ${deps.machineName()}`, version: remoteMcpAdeVersion() },
          instructions: instructions(connection.scope),
        });
      }
      case "ping":
        return reply({});
      case "tools/list": {
        // MCP Apps: tools with a view carry `_meta.ui.resourceUri` (remoteMcpApps.ts),
        // except for an app that warns on every call to one it can't draw.
        const tools = withMachineTools([toolDefinition(connection.scope), ...typedToolsFor(connection.scope).map(typedToolDefinition)]);
        return reply({ tools: appDrawsViews(connection.app) ? tools.map(withAppUi) : tools });
      }
      case "tools/call": {
        const controller = new AbortController();
        const key = inFlightKey(connection.id, id as string | number);
        trackCall(key, controller);
        try {
          // The tool's old name runs as today's from here on (logs, forwarding).
          return reply(await callSignal.run(controller.signal, () => routeToolCall(
            connection,
            params.name === LEGACY_TOOL_NAME ? { ...params, name: TOOL_NAME } : params,
            context,
          )));
        } finally {
          untrackCall(key, controller);
        }
      }
      case "resources/list":
        return reply({
          resources: [{
            uri: COMMANDS_RESOURCE_URI,
            name: "commands",
            title: "DAEX commands",
            description: "Every daex command this connection can run, with a summary and examples (daex help --json).",
            mimeType: "application/json",
          }, adeAppResourceListing()],
        });
      case "resources/read": {
        const appResource = readAdeAppResource(params.uri);
        if (appResource) return reply(appResource);
        if (!isCommandsResourceUri(params.uri)) return fail(-32002, `Resource not found: ${String(params.uri)}`);
        try {
          const text = await commandCatalog(connection.scope);
          return reply({ contents: [{ uri: String(params.uri), mimeType: "application/json", text }] });
        } catch (error) {
          const message = getErrorMessage(error);
          deps.warn?.("remote_mcp.catalog_failed", { scope: connection.scope, error: message });
          return fail(-32603, message);
        }
      }
      case "prompts/list": {
        // Prompt names must be unique, so the list is the default project's;
        // prompts/get takes `project` for another one.
        const resolved = await resolveProject(undefined);
        const skills = "error" in resolved || !resolved.project
          ? []
          : listAgentSkills({ cwd: resolved.cwd, includeUser: false, onError: skillUnreadable })
            .filter((skill) => !adeDeprecatedAgentSkillAliases.has(skill.name));
        return reply({
          prompts: skills.slice(0, MAX_PROMPTS).map((skill) => ({
            name: skill.name,
            title: skill.name,
            description: skill.description.slice(0, MAX_PROMPT_DESCRIPTION_CHARS),
            arguments: [{ name: "project", description: PROJECT_INPUT.description, required: false }],
            _meta: { "ade/source": skill.source },
          })),
        });
      }
      case "prompts/get": {
        const name = typeof params.name === "string" ? params.name : "";
        const promptArgs = asRecord(params.arguments);
        const resolved = await resolveProject(promptArgs.project);
        if ("error" in resolved) return fail(-32602, resolved.error);
        if (!resolved.project) return fail(-32602, "No project is open on this machine, so it has no skills to show.");
        // Personal skills in the home folder never leave this computer.
        const skill = name ? readAgentSkill(name, { cwd: resolved.cwd, includeUser: false, onError: skillUnreadable }) : null;
        if (!skill) {
          return fail(-32602, `No skill "${name}" in ${resolved.project.displayName}. See ["skill","list","--text"].`);
        }
        const heading = `Skill "${skill.entry.name}" (${skill.entry.source}) from ${resolved.project.displayName} at ${resolved.project.rootPath}.`;
        return reply({
          description: skill.entry.description,
          messages: [{ role: "user", content: { type: "text", text: `${heading}\n\n${skill.body}` } }],
        });
      }
      case "events/list":
      case "events/poll":
      case "events/subscribe":
      case "events/unsubscribe":
      case "events/stream": {
        const answer = await deps.events.rpc(connection, context, method, params);
        return "error" in answer ? { jsonrpc: "2.0", id, error: answer.error } : reply(answer.result);
      }
      default:
        return fail(-32601, `Method not found: ${method}`);
    }
  };

  return { handleRpc };
}
