import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../../desktop/src/main/services/state/durableFile";
import { resolveMachineAdeDir } from "./services/projects/machineLayout";
import { FREE_TEXT_VALUE_FLAGS } from "./cliMachineTargeting";
import {
  CHAT_FALLBACK_VERBS,
  CLI_COMMAND_ALIASES,
  VALUE_CARRIER_FLAGS,
  asString,
  connectMachineRuntimeDaemon,
  firstPositional,
  firstStandalonePositional,
  isRecord,
  readValue,
  renderTable,
  type GlobalOptions,
  type JsonObject,
  type ParsedCli,
  type SocketJsonRpcClient,
} from "./cli";
import { BRAND } from "../../desktop/src/shared/brand";
import { isBotId } from "../../desktop/src/shared/types/bots";

/* ──────────────────────────────────────────────────────────────────────────
   WHERE A CHAT LIVES — a chat id given without `--machine`.

   A chat id is unique across the account, but a chat runs on one machine.
   When a chat command finds no such chat here, this machine's brain is asked
   whether it has the chat anywhere (`chats.locate`: booted scopes, then
   transcripts on disk). If not, every online machine on the account is asked
   the same, once, with a short timeout. Exactly one match: the command runs there, one hop, and the
   target applies its own rules to the caller. No match: the command runs
   here and fails as before, naming the machines that could not be asked.

   The command runs here first; only a "no such chat" here starts the lookup.
   A match is remembered (chatId → machine) so the next lookup asks only
   that machine. The lookup is read-only. Through ADE MCP the CLI does not
   look anywhere else: the MCP layer forwards the call itself, so the target
   checks the app's own token (remoteMcpProtocol.ts).
   ────────────────────────────────────────────────────────────────────────── */

/** Chat subcommands whose session id comes as the first positional or `--session`. */
const CHAT_ID_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "read", "transcript", "messages", "show", "status", "wait", "watch",
  "send", "message", "tell", "steer", "interrupt", "stop", "respond", "answer",
  "pending", "pending-inputs", "resume", "resume-now", "subagents", "list-subagents", "events", "notify",
]);

/** How long one machine gets to answer "do you have it?". */
const LOCATE_TIMEOUT_MS = 5_000;
const CACHE_FILE = "chat-machines.json";
const CACHE_MAX_ENTRIES = 200;
const CACHE_TTL_MS = 24 * 60 * 60_000;

export type ChatLocationScope =
  | { kind: "project"; projectId: string; name: string | null; rootPath: string | null }
  | { kind: "personal" }
  /** A scout's chat (DAEX Scouts). `botId` is null when the brain that has it could not name the scout. */
  | { kind: "bots"; botId: string | null };

export type ChatLocation = {
  machineKey: string | null;
  machineName: string;
  isThisMachine: boolean;
  scope: ChatLocationScope;
};

export type ChatLocateReport = {
  sessionId: string;
  matches: ChatLocation[];
  /** Machines that are offline: not asked, never waited on. */
  offline: string[];
  /**
   * Of `offline`, the ADE Cloud computers that are asleep. A lookup never
   * wakes one (a wake uses credits); the person or agent wakes it, then asks again.
   */
  restingCloud?: Array<{ machine: string; machineKey?: string; instanceId: string }>;
  /** Machines that were asked and did not answer (older ADE, timeout, error). */
  unreachable: Array<{ machine: string; error: string }>;
  /** Why other machines were not asked at all (signed out, no brain). */
  note: string | null;
  /** In Recently deleted on a machine that answered, when no machine has it live. */
  deleted: ChatDeletedInfo | null;
};

export type ChatDeletedInfo = {
  deletedAt: string;
  title: string | null;
  /** Null when its project isn't open here, so ADE hasn't checked. */
  reopenable: boolean | null;
  machineName: string;
  projectId: string | null;
  projectName: string | null;
};

/** The chat id a command names, when it is one that a lookup can route. */
export function chatIdForLookup(parsed: ParsedCli): string | null {
  const typed = parsed.command[0]?.toLowerCase() ?? "";
  if ((CLI_COMMAND_ALIASES[typed] ?? typed) !== "chat") return null;
  const options = parsed.options;
  if (options.machine || options.allMachines || options.headless) return null;
  // Through ADE MCP the MCP layer routes, with the app's own token.
  if (process.env.ADE_REMOTE_MCP_CONNECTION_ID?.trim()) return null;
  // `parsed` comes from machine targeting, which hands on the argv
  // `buildChatPlan` reads, so both agree on the subcommand and the id.
  const args = parsed.command.slice(1);
  const sub = firstPositional(args)?.toLowerCase() ?? "";
  let id: string | null;
  if (sub === "fallback" || sub === "fallback-chain") {
    // `fallback show|set|clear [session]`: the verb, then the session (as `buildChatFallbackPlan` reads it).
    id = readValue(args, ["--session", "--session-id"]);
    const first = id ? null : firstStandalonePositional(args);
    id ??= first && CHAT_FALLBACK_VERBS.has(first.toLowerCase()) ? firstStandalonePositional(args) : first;
  } else {
    if (!CHAT_ID_SUBCOMMANDS.has(sub)) return null;
    id = readValue(args, ["--session", "--session-id"]) ?? firstStandalonePositional(args);
  }
  return id && /^[A-Za-z0-9_-]{8,128}$/.test(id) ? id : null;
}

type CacheEntry = { machineKey: string; machineName: string; at: number };

function cachePath(): string {
  return path.join(resolveMachineAdeDir(), "cache", CACHE_FILE);
}

function readCache(): Record<string, CacheEntry> {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(cachePath(), "utf8"));
    return isRecord(value) ? (value as Record<string, CacheEntry>) : {};
  } catch {
    return {};
  }
}

function writeCache(update: (entries: Record<string, CacheEntry>) => void): void {
  const entries = readCache();
  update(entries);
  const now = Date.now();
  const kept = Object.entries(entries)
    .filter(([, entry]) => isRecord(entry) && typeof entry.at === "number" && now - entry.at < CACHE_TTL_MS)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, CACHE_MAX_ENTRIES);
  try {
    fs.mkdirSync(path.dirname(cachePath()), { recursive: true, mode: 0o700 });
    writeFileAtomic(cachePath(), JSON.stringify(Object.fromEntries(kept)), { mode: 0o600 });
  } catch {
    // A cache that can't be written only costs the next lookup a fan-out.
  }
}

function readScope(value: unknown): ChatLocationScope | null {
  if (!isRecord(value) || value.found !== true || !isRecord(value.scope)) return null;
  const scope = value.scope;
  if (scope.kind === "personal") return { kind: "personal" };
  if (scope.kind === "bots") {
    const botId = asString(scope.botId);
    return { kind: "bots", botId: botId && isBotId(botId) ? botId : null };
  }
  const projectId = asString(scope.projectId);
  if (scope.kind !== "project" || !projectId) return null;
  return { kind: "project", projectId, name: asString(scope.name), rootPath: asString(scope.rootPath) };
}

function readDeleted(value: unknown, machineName: string): ChatDeletedInfo | null {
  const deleted = isRecord(value) && isRecord(value.deleted) ? value.deleted : null;
  const deletedAt = deleted ? asString(deleted.deletedAt) : null;
  if (!deleted || !deletedAt) return null;
  return {
    deletedAt,
    title: asString(deleted.title),
    reopenable: typeof deleted.reopenable === "boolean" ? deleted.reopenable : null,
    machineName,
    projectId: asString(deleted.projectId),
    projectName: asString(deleted.projectName),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms / 1000}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function askMachine(client: SocketJsonRpcClient, machineKey: string, name: string, sessionId: string) {
  const answer = await withTimeout(client.request("machines.call", {
    machine: machineKey,
    scope: { kind: "machine" },
    request: { method: "chats.locate", params: { sessionId } },
    timeoutMs: LOCATE_TIMEOUT_MS,
  }), LOCATE_TIMEOUT_MS + 1_000, name);
  const value = isRecord(answer) && "result" in answer ? answer.result : answer;
  return { scope: readScope(value), deleted: readDeleted(value, name) };
}

/**
 * Where `sessionId` lives: this machine first, then the remembered machine,
 * then every other online machine at once. With `includeThisMachine: false`
 * this machine is not asked (the caller already knows it is not here).
 */
export async function locateChatOnAccount(
  options: GlobalOptions,
  sessionId: string,
  settings: { includeThisMachine?: boolean; onlyThisMachine?: boolean } = {},
): Promise<ChatLocateReport> {
  const report: ChatLocateReport = { sessionId, matches: [], offline: [], unreachable: [], restingCloud: [], note: null, deleted: null };
  let client: SocketJsonRpcClient;
  try {
    client = await connectMachineRuntimeDaemon(options, options.socketPath?.trim() || null, { allowSpawn: false });
  } catch (error) {
    report.note = `Couldn't reach this machine's ${BRAND.NAME} brain, so no other machine was asked (${errorText(error)}).`;
    return report;
  }
  try {
    if (settings.includeThisMachine !== false) {
      const answer = await client.request("chats.locate", { sessionId }).catch(() => null);
      const here = readScope(answer);
      if (here) {
        report.matches.push({ machineKey: null, machineName: "this machine", isThisMachine: true, scope: here });
        return report;
      }
      report.deleted = readDeleted(answer, "this machine");
    }
    if (settings.onlyThisMachine) return report;
    const roster = await client.request("machines.list", {}).catch((error: unknown) => ({ state: "unavailable", message: errorText(error) }));
    if (!isRecord(roster) || roster.state !== "ok") {
      report.note = asString(isRecord(roster) ? roster.message : null) ?? "Other machines are unavailable.";
      return report;
    }
    const others = (Array.isArray(roster.machines) ? roster.machines.filter(isRecord) : [])
      .filter((machine) => machine.isThisMachine !== true)
      .map((machine) => ({
        key: asString(machine.machineKey),
        name: asString(machine.name) ?? asString(machine.machineKey) ?? "machine",
        online: machine.online === true,
      }))
      .filter((machine): machine is { key: string; name: string; online: boolean } => machine.key !== null);
    for (const machine of others) if (!machine.online) report.offline.push(machine.name);
    const online = others.filter((machine) => machine.online);

    // The remembered machine first: one question instead of all of them.
    const cached = readCache()[sessionId];
    const remembered = cached ? online.find((machine) => machine.key === cached.machineKey) : undefined;
    let asked: string | null = null;
    if (remembered) {
      let scope: ChatLocationScope | null = null;
      try {
        const answer = await askMachine(client, remembered.key, remembered.name, sessionId);
        scope = answer.scope;
        report.deleted ??= answer.deleted;
      } catch (error) {
        // No answer is not "not there": say so, and do not wait on it twice.
        report.unreachable.push({ machine: remembered.name, error: errorText(error) });
        asked = remembered.key;
      }
      if (scope) {
        report.matches.push({ machineKey: remembered.key, machineName: remembered.name, isThisMachine: false, scope });
        writeCache((entries) => { entries[sessionId] = { machineKey: remembered.key, machineName: remembered.name, at: Date.now() }; });
        return report;
      }
      // It answered, and the chat is no longer there.
      if (!asked) writeCache((entries) => { delete entries[sessionId]; });
    }

    const answers = await Promise.all(online.filter((machine) => machine.key !== asked).map(async (machine) => {
      try {
        return { machine, ...await askMachine(client, machine.key, machine.name, sessionId), error: null };
      } catch (error) {
        return { machine, scope: null, deleted: null, error: errorText(error) };
      }
    }));
    for (const answer of answers) {
      report.deleted ??= answer.deleted;
      if (answer.scope) {
        report.matches.push({ machineKey: answer.machine.key, machineName: answer.machine.name, isThisMachine: false, scope: answer.scope });
      } else if (answer.error) {
        report.unreachable.push({ machine: answer.machine.name, error: answer.error });
      }
    }
    const only = report.matches.length === 1 ? report.matches[0]! : null;
    if (only?.machineKey) {
      const key = only.machineKey;
      writeCache((entries) => { entries[sessionId] = { machineKey: key, machineName: only.machineName, at: Date.now() }; });
    }
    if (!report.matches.length && report.offline.length) {
      report.restingCloud = await restingCloudComputers(client, others.filter((machine) => !machine.online));
    }
    return report;
  } finally {
    client.close();
  }
}

/**
 * Which of the offline machines are ADE Cloud computers at rest, from the
 * account's computer list (a read: it wakes nothing). Empty when that list
 * can't be read; the plain "offline" line then stands.
 */
async function restingCloudComputers(
  client: SocketJsonRpcClient,
  offline: ReadonlyArray<{ key: string; name: string }>,
): Promise<Array<{ machine: string; machineKey: string; instanceId: string }>> {
  const answer = await Promise.race([
    client.request("cloud.call", { action: "list", args: {} }).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), 8_000).unref?.(); }),
  ]);
  const body = isRecord(answer) && isRecord(answer.result) ? answer.result : answer;
  const machines = isRecord(body) && Array.isArray(body.machines) ? body.machines.filter(isRecord) : [];
  const resting: Array<{ machine: string; machineKey: string; instanceId: string }> = [];
  for (const machine of offline) {
    const box = machines.find((entry) => asString(entry.machineKey) === machine.key);
    const instanceId = box ? asString(box.instanceId) : null;
    const state = box ? asString(box.state) : null;
    // Only a computer that sleeps: one that is starting (an update, a restart) answers soon by itself.
    if (instanceId && (state === "asleep" || state === "stopped")) resting.push({ machine: machine.name, machineKey: machine.key, instanceId });
  }
  return resting;
}

/**
 * The asleep ADE Cloud computer that saved the report's chat, as a location a
 * `--machine` call can reach (that call wakes it). Read from the account's
 * copy: it wakes nothing. Null when none of them saved it or it can't be read.
 */
export async function restingCloudChatLocation(options: GlobalOptions, report: ChatLocateReport): Promise<ChatLocation | null> {
  const resting = (report.restingCloud ?? []).filter((entry): entry is { machine: string; machineKey: string; instanceId: string } => Boolean(entry.machineKey));
  if (!resting.length) return null;
  let client: SocketJsonRpcClient;
  try {
    client = await connectMachineRuntimeDaemon(options, options.socketPath?.trim() || null, { allowSpawn: false });
  } catch {
    return null;
  }
  try {
    const answer = await Promise.race([
      client.request("cloud.call", { action: "saved_chat_machine", args: { chatId: report.sessionId, machineKeys: resting.map((entry) => entry.machineKey) } }).catch(() => null),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), LOCATE_TIMEOUT_MS).unref?.(); }),
    ]);
    const body = isRecord(answer) && "result" in answer ? answer.result : answer;
    const machineKey = isRecord(body) ? asString(body.machineKey) : null;
    const projectId = isRecord(body) ? asString(body.projectId) : null;
    const entry = machineKey ? resting.find((candidate) => candidate.machineKey === machineKey) : undefined;
    if (!entry) return null;
    return {
      machineKey: entry.machineKey,
      machineName: entry.machine,
      isThisMachine: false,
      // A saved chat with no project id is a personal chat on that computer.
      scope: projectId
        ? { kind: "project", projectId, name: null, rootPath: isRecord(body) ? asString(body.projectRoot) : null }
        : { kind: "personal" },
    };
  } finally {
    client.close();
  }
}

function restingCloudSentence(resting: ReadonlyArray<{ machine: string; instanceId: string }>): string | null {
  if (!resting.length) return null;
  const wakes = resting.map((entry) => `\`daex cloud wake ${entry.instanceId}\` (${entry.machine})`).join(", ");
  return `asleep on ${BRAND.CLOUD_NAME}, not asked: ${resting.map((entry) => entry.machine).join(", ")}. `
    + `If the chat is there, wake its computer with ${wakes} (a wake uses credits), then run this again`;
}

/** What the lookup could not cover, for a "not found" message. */
export function describeUnasked(report: ChatLocateReport): string | null {
  const parts: string[] = [];
  if (report.note) parts.push(report.note);
  const resting = report.restingCloud ?? [];
  const plainOffline = report.offline.filter((name) => !resting.some((entry) => entry.machine === name));
  if (plainOffline.length) parts.push(`offline, not asked: ${plainOffline.join(", ")}`);
  const restingLine = restingCloudSentence(resting);
  if (restingLine) parts.push(restingLine);
  if (report.unreachable.length) {
    parts.push(`no answer from: ${report.unreachable.map((entry) => `${entry.machine} (${entry.error})`).join(", ")}`);
  }
  return parts.length ? parts.join("; ") : null;
}

/**
 * Where `--personal` stands as a flag in `command` (never as the value of
 * `--text` and the like), and where flags end (`--` or the end).
 */
function personalFlagPositions(command: readonly string[]): { at: number[]; end: number } {
  const at: number[] = [];
  for (let index = 0; index < command.length; index += 1) {
    const token = command[index]!;
    if (token === "--") return { at, end: index };
    if (token === "--personal") at.push(index);
    else if (!token.includes("=") && (FREE_TEXT_VALUE_FLAGS.has(token) || VALUE_CARRIER_FLAGS.has(token))) index += 1;
  }
  return { at, end: command.length };
}

/** The parsed command, sent to where the chat is: its machine, its project, personal or not. */
export function routedToLocation(parsed: ParsedCli, location: ChatLocation): ParsedCli {
  const personal = location.scope.kind === "personal";
  const { at, end } = personalFlagPositions(parsed.command);
  const command = personal && !at.length
    ? [...parsed.command.slice(0, end), "--personal", ...parsed.command.slice(end)]
    : !personal && at.length ? parsed.command.filter((_, index) => !at.includes(index)) : parsed.command;
  return {
    command,
    options: {
      ...parsed.options,
      machine: location.machineKey,
      machineProject: location.scope.kind === "project" ? location.scope.projectId : null,
    },
  };
}

/**
 * A chat command for a scout's chat, as `daex scouts chat <scout> <verb> …`:
 * the scout's chat lives in no project, and the brain's router sends the call
 * to the scout's home, wherever that is (`bots.route`), so the command runs
 * on this machine with no `--machine`. The session id is dropped: the scout
 * names its own chat.
 */
export function routedToScout(parsed: ParsedCli, botId: string, sessionId: string): ParsedCli {
  const args = parsed.command.slice(1);
  const sub = firstPositional(args) ?? "";
  const rest: string[] = [];
  let droppedSub = false;
  let droppedId = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (!droppedSub && token === sub) { droppedSub = true; continue; }
    if (!droppedId && (token === "--session" || token === "--session-id") && args[index + 1] === sessionId) {
      droppedId = true;
      index += 1;
      continue;
    }
    if (!droppedId && (token === sessionId || token === `--session=${sessionId}` || token === `--session-id=${sessionId}`)) {
      droppedId = true;
      continue;
    }
    rest.push(token);
  }
  return {
    command: ["scouts", "chat", botId, sub, ...rest.filter((token) => token !== "--personal")],
    options: { ...parsed.options, machine: null, machineProject: null },
  };
}

/** The `ade chat read` that reaches the chat where it is: its machine, and its project or personal scope. */
function readCommandFor(sessionId: string, location: ChatLocation): string {
  if (location.scope.kind === "bots") {
    return location.scope.botId ? `daex scouts chat ${location.scope.botId} read` : "daex scouts list";
  }
  const words = ["ade", "chat", "read", sessionId];
  if (!location.isThisMachine) words.push("--machine", JSON.stringify(location.machineName));
  if (location.scope.kind === "personal") words.push("--personal");
  else if (!location.isThisMachine) words.push("--project", location.scope.projectId);
  else if (location.scope.rootPath) words.push("--project-root", JSON.stringify(location.scope.rootPath));
  return words.join(" ");
}

/** `ade chat locate <session>`: where a chat lives on the account. */
export function chatLocateValue(report: ChatLocateReport): JsonObject {
  const only = report.matches.length === 1 ? report.matches[0]! : null;
  return {
    sessionId: report.sessionId,
    found: report.matches.length > 0,
    machine: only ? { key: only.machineKey, name: only.machineName, isThisMachine: only.isThisMachine } : null,
    project: only?.scope.kind === "project" ? { projectId: only.scope.projectId, name: only.scope.name } : null,
    deleted: report.matches.length ? null : report.deleted,
    personal: only?.scope.kind === "personal",
    scout: only?.scope.kind === "bots" ? { botId: only.scope.botId } : null,
    matches: report.matches.map((match) => ({
      machine: match.machineName,
      key: match.machineKey,
      scope: match.scope as unknown as JsonObject,
    })),
    offline: report.offline,
    restingCloud: report.restingCloud ?? [],
    unreachable: report.unreachable,
    note: report.note,
    read: only ? readCommandFor(report.sessionId, only) : null,
  };
}

/** What to tell someone who named a chat that was deleted. */
export function chatDeletedSentence(sessionId: string, deleted: { deletedAt?: unknown; reopenable?: unknown }): string {
  return `Chat ${sessionId} was deleted at ${String(deleted.deletedAt)}. `
    + (deleted.reopenable === false
      ? "Its conversation is gone, so it can't be reopened."
      : `Reopen it with \`daex chat deleted reopen ${sessionId}\`${deleted.reopenable === true ? "" : " (in its project)"}.`);
}

export function formatChatLocate(value: unknown): string {
  const record = isRecord(value) ? value : {};
  const matches = Array.isArray(record.matches) ? record.matches.filter(isRecord) : [];
  const resting = Array.isArray(record.restingCloud)
    ? record.restingCloud.filter(isRecord).flatMap((entry) => {
      const machine = asString(entry.machine);
      const instanceId = asString(entry.instanceId);
      return machine && instanceId ? [{ machine, instanceId }] : [];
    })
    : [];
  const plainOffline = Array.isArray(record.offline)
    ? record.offline.filter((name) => !resting.some((entry) => entry.machine === name))
    : [];
  const unasked = [
    asString(record.note),
    plainOffline.length ? `offline, not asked: ${plainOffline.join(", ")}` : null,
    restingCloudSentence(resting),
    Array.isArray(record.unreachable) && record.unreachable.length
      ? `no answer from: ${record.unreachable.filter(isRecord).map((entry) => entry.machine).join(", ")}`
      : null,
  ].filter(Boolean).join("\n");
  const deleted = isRecord(record.deleted) ? record.deleted : null;
  if (!matches.length && deleted) {
    return `${chatDeletedSentence(String(record.sessionId ?? ""), deleted)}\n`;
  }
  if (!matches.length) {
    return `Chat ${String(record.sessionId ?? "")} was not found on any machine that answered.${unasked ? `\n${unasked}` : ""}\n`;
  }
  const table = renderTable(
    ["machine", "project", "next"],
    matches.map((match) => {
      const scope = isRecord(match.scope) ? match.scope : {};
      const where = scope.kind === "personal"
        ? "(personal)"
        : scope.kind === "bots" ? `(${BRAND.BOT_NOUN}${scope.botId ? ` ${String(scope.botId)}` : ""})` : scope.name ?? scope.projectId ?? "";
      return [match.machine, where, record.read ?? ""];
    }),
    `${BRAND.NAME} chat location`,
    { fullColumns: ["next"] },
  );
  return `${table}\n${matches.length > 1 ? "\nThis id is on more than one machine; pass --machine <name>.\n" : ""}${unasked ? `${unasked}\n` : ""}`;
}
