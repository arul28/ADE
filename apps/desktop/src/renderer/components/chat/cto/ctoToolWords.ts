import type { ChatTranscriptGroupedEnvelope, ChatWorkLogEntry } from "../chatTranscriptRows";
import { humanizeProvider } from "../../usage/usageProviderNames";
import { BRAND } from "../../../../shared/brand";

/**
 * Plain words for what the CTO is doing, read off its tool calls.
 *
 * Pure: the CTO thread's calm rendering (the working line and the quiet
 * chips) and the CTO page's "Now" line read the same words.
 */

/**
 * The bare tool name, whatever namespace the provider wrapped it in:
 * `mcp__ade__scheduleWork` (Claude), `ade.scheduleWork` / `ade_cto.scheduleWork`
 * (Codex and the ACP hosts), `ade/scheduleWork`, or plain `scheduleWork`.
 */
export function ctoToolBaseName(toolName: string | null | undefined, mcpTool?: string | null): string {
  const fromMcp = mcpTool?.trim();
  if (fromMcp) return fromMcp;
  const raw = (toolName ?? "").trim();
  if (!raw) return "";
  const parts = raw.split(/__|[./:]/).filter(Boolean);
  return parts[parts.length - 1] ?? raw;
}

function entryToolName(entry: ChatWorkLogEntry): string {
  return ctoToolBaseName(entry.toolName, entry.mcp?.tool ?? null);
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Tool results arrive as objects or as JSON text, depending on the provider. */
export function ctoToolResultRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      return ctoToolResultRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  // MCP content blocks, bare (`[{ type: "text", text }]`) or wrapped in
  // `{ content: [...] }`: the JSON result is the first text block.
  if (Array.isArray(value)) return mcpTextRecord(value);
  const direct = record(value);
  if (!direct) return null;
  return (Array.isArray(direct.content) ? mcpTextRecord(direct.content) : null) ?? direct;
}

function mcpTextRecord(blocks: readonly unknown[]): Record<string, unknown> | null {
  const text = record(blocks.find((part) => record(part)?.type === "text"))?.text;
  return typeof text === "string" ? ctoToolResultRecord(text) : null;
}

/** A finished call that did not do what it was asked: it errored, was stopped, or said `success: false`. */
function isFailedToolEntry(entry: ChatWorkLogEntry): boolean {
  if (entry.status === "failed" || entry.status === "interrupted") return true;
  const result = ctoToolResultRecord(entry.result);
  return result?.success === false || (typeof result?.error === "string" && result.error.trim().length > 0);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]!.trim();
}

export function clipWords(text: string, max = 48): string {
  const line = firstLine(text).replace(/^[-*]\s+/, "");
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The provider id a model id runs on (`anthropic/…` is `claude`), or null. */
function providerIdFromModelId(modelId: unknown): string | null {
  const id = str(modelId);
  if (!id) return null;
  const slash = id.indexOf("/");
  const prefix = slash > 0 ? id.slice(0, slash) : null;
  if (!prefix) return null;
  const known: Record<string, string> = { anthropic: "claude", openai: "codex" };
  return known[prefix] ?? prefix;
}

function providerFromModelId(modelId: unknown): string | null {
  const provider = providerIdFromModelId(modelId);
  return provider ? humanizeProvider(provider) : null;
}

export type CtoChipKind = "scheduled" | "cancelled" | "paused" | "resumed" | "tracking" | "done" | "started";

export type CtoToolChip = {
  /** The entry it came from; stable key for the row. */
  id: string;
  kind: CtoChipKind;
  /** "Scheduled", "Tracking", "Closed to-do", … */
  verb: string;
  /** Short title or clipped description. Null when the call named nothing readable. */
  text: string | null;
  /** Optional secondary detail (e.g. a closed to-do item's outcome). */
  detail?: string | null;
  /** Full untruncated hover text for the chip. */
  tooltip?: string | null;
  /** The call failed: the chip says it did not happen. */
  failed: boolean;
  /**
   * `started` only: a chat `spawnChat` started on another machine or on ADE
   * Cloud. No subagent card lands here for it, so the call draws the
   * "Started a new task" row itself.
   */
  remote?: CtoRemoteSpawn;
};

/** Metadata for a `trackWork` call linked to a chat session, used to merge into a same-turn spawn row. */
export type CtoTrackedChatInfo = {
  sessionId: string;
  title: string | null;
  text: string | null;
};

/** Where a chat `spawnChat` started on another machine or ADE Cloud runs. */
export type CtoRemoteSpawn = {
  sessionId: string | null;
  laneId: string | null;
  machineName: string;
  provider: string | null;
};

/**
 * A successful `spawnChat` that ran on another machine or ADE Cloud, read off
 * its result; null for a local spawn (its subagent card draws the row), a
 * failure, or anything else.
 */
export function ctoRemoteSpawnForEntry(entry: ChatWorkLogEntry): { remote: CtoRemoteSpawn; title: string | null } | null {
  if (entry.entryKind !== "tool" || entryToolName(entry) !== "spawnChat" || entry.status !== "completed") return null;
  const result = ctoToolResultRecord(entry.result);
  if (!result || result.success === false) return null;
  const cloud = result.adeCloud === true;
  // Every ADE Cloud lane has its own computer, but the person sees one machine: ADE Cloud.
  const machineName = cloud ? BRAND.CLOUD_NAME : str(result.machineName);
  if (!machineName) return null;
  const args = record(entry.args) ?? {};
  return {
    remote: {
      sessionId: str(result.sessionId),
      laneId: str(result.laneId),
      machineName,
      // An ADE Cloud launch result names no provider; the model the CTO asked for does.
      provider: str(result.provider) ?? providerIdFromModelId(result.modelId) ?? providerIdFromModelId(args.modelId),
    },
    title: spawnTitle(args, result),
  };
}

function spawnTitle(args: Record<string, unknown>, result: Record<string, unknown> | null): string | null {
  const prompt = str(args.initialPrompt);
  return str(result?.requestedTitle) ?? str(args.title) ?? str(result?.laneName) ?? (prompt ? clipWords(prompt) : null);
}

/**
 * State-changing CTO tools that draw a chip instead of hiding in the tools
 * toggle. Notes, rules and skills draw none: the turn's "Learned" row lists
 * each of those changes with its Undo.
 */
const CHIP_TOOL_NAMES: ReadonlySet<string> = new Set([
  "scheduleWork",
  "cancelScheduledWork",
  "setScheduledWorkPaused",
  "trackWork",
  "finishWork",
  // Only a remote or ADE Cloud spawn (`ctoRemoteSpawnForEntry`) or a failed one draws.
  "spawnChat",
]);

export function isCtoChipEntry(entry: ChatWorkLogEntry): boolean {
  return entry.entryKind === "tool" && CHIP_TOOL_NAMES.has(entryToolName(entry));
}

export function hasCtoChipEntries(entries: readonly ChatWorkLogEntry[]): boolean {
  return entries.some(isCtoChipEntry);
}

/**
 * If a finished, succeeded `trackWork` call linked a chat session, returns that
 * chat's sessionId and the item's title/description; otherwise null (PR links,
 * unlinked items, running calls, or failed/declined calls stay separate chips).
 */
export function ctoTrackedChatForEntry(entry: ChatWorkLogEntry): CtoTrackedChatInfo | null {
  if (entry.entryKind !== "tool" || entryToolName(entry) !== "trackWork" || entry.status === "running") return null;
  if (isFailedToolEntry(entry)) return null;
  const result = ctoToolResultRecord(entry.result);
  if (result?.declined === true || result?.cancelled === true) return null;
  const args = record(entry.args) ?? {};
  const payload = record(result?.result) ?? record(result?.item) ?? result;
  const link = record(payload?.link);
  const linkKind = str(link?.kind);
  if (linkKind && linkKind !== "chat") return null;
  const sessionId = str(link?.sessionId) ?? str(args.chatSessionId);
  if (!sessionId) return null;
  return {
    sessionId,
    title: str(payload?.title) ?? str(args.title),
    text: str(payload?.text) ?? str(args.text),
  };
}

function rowTurnId(row: ChatTranscriptGroupedEnvelope): string | null {
  const event = row.event;
  if (event.type === "work_log_group") return event.turnId ?? event.entries[0]?.turnId ?? null;
  if (event.type === "subagent_card_grid") {
    for (const member of event.members) {
      if ("turnId" in member.event && typeof member.event.turnId === "string" && member.event.turnId) {
        return member.event.turnId;
      }
    }
    return null;
  }
  return "turnId" in event && typeof event.turnId === "string" && event.turnId ? event.turnId : null;
}

/**
 * Matches `trackWork` calls to chats started in the SAME turn by chat session id
 * (`chatSessionId` / `link.sessionId`), across both local spawns (`subagent_spawn_anchor` /
 * `subagent_result_card` / `subagent_card_grid`) and remote/DAEX Cloud spawns (`spawnChat` entries).
 *
 * Rows are segmented into turns chronologically (delimited by `done` rows and
 * explicit `turnId` changes) because `subagent_spawn_anchor` / `subagent_result_card`
 * rows do not carry `turnId` directly.
 */
export function deriveCtoTurnTrackedSpawns(rows: readonly ChatTranscriptGroupedEnvelope[]): {
  trackedByRowKey: Map<string, Map<string, CtoTrackedChatInfo>>;
  suppressedSessionIdsByRowKey: Map<string, Set<string>>;
} {
  type TurnBucket = {
    startedIds: Set<string>;
    spawnRowKeys: string[];
    trackEntries: Array<{ rowKey: string; info: CtoTrackedChatInfo }>;
  };

  const buckets: TurnBucket[] = [];
  let current: TurnBucket | null = null;
  let currentTurnId: string | null = null;
  const ensureBucket = (): TurnBucket => {
    if (!current) {
      current = { startedIds: new Set(), spawnRowKeys: [], trackEntries: [] };
      buckets.push(current);
    }
    return current;
  };

  for (const row of rows) {
    const tid = rowTurnId(row);
    // Start a new turn bucket when an explicit turnId changes to a different turn.
    if (tid && currentTurnId && tid !== currentTurnId) {
      current = null;
      currentTurnId = null;
    }
    if (tid && !currentTurnId) currentTurnId = tid;

    const event = row.event;
    if (event.type === "subagent_spawn_anchor" || event.type === "subagent_result_card") {
      const sid = event.childSessionId?.trim();
      if (sid) {
        const bucket = ensureBucket();
        bucket.startedIds.add(sid);
        bucket.spawnRowKeys.push(row.key);
      }
    } else if (event.type === "subagent_card_grid") {
      for (const member of event.members) {
        const sid = member.event.childSessionId?.trim();
        if (sid) {
          const bucket = ensureBucket();
          bucket.startedIds.add(sid);
          bucket.spawnRowKeys.push(row.key);
          bucket.spawnRowKeys.push(member.key);
        }
      }
    } else if (event.type === "work_log_group") {
      for (const entry of event.entries) {
        const spawn = ctoRemoteSpawnForEntry(entry);
        if (spawn?.remote.sessionId) {
          const bucket = ensureBucket();
          bucket.startedIds.add(spawn.remote.sessionId);
          bucket.spawnRowKeys.push(row.key);
        }
        const info = ctoTrackedChatForEntry(entry);
        if (info) {
          ensureBucket().trackEntries.push({ rowKey: row.key, info });
        }
      }
    } else if (event.type === "done") {
      // Turn ends here; subsequent rows belong to the next turn.
      current = null;
      currentTurnId = null;
    }
  }

  const trackedByRowKey = new Map<string, Map<string, CtoTrackedChatInfo>>();
  const suppressedSessionIdsByRowKey = new Map<string, Set<string>>();

  for (const bucket of buckets) {
    if (!bucket.startedIds.size || !bucket.trackEntries.length) continue;
    const matchedInTurn = new Map<string, CtoTrackedChatInfo>();
    for (const { rowKey, info } of bucket.trackEntries) {
      if (!bucket.startedIds.has(info.sessionId)) continue;
      matchedInTurn.set(info.sessionId, info);
      let suppressed = suppressedSessionIdsByRowKey.get(rowKey);
      if (!suppressed) {
        suppressed = new Set<string>();
        suppressedSessionIdsByRowKey.set(rowKey, suppressed);
      }
      suppressed.add(info.sessionId);
    }
    if (!matchedInTurn.size) continue;
    for (const spawnKey of bucket.spawnRowKeys) {
      trackedByRowKey.set(spawnKey, matchedInTurn);
    }
  }
  return { trackedByRowKey, suppressedSessionIdsByRowKey };
}

const STALL_STEER_TOOLS = new Set([
  "messageChat",
  "sendToChat",
  "respondToChat",
  "steerChat",
  "approveChat",
]);

/**
 * Derives a concise quiet-turn outcome label for each `cto_stall_nudge` pill
 * (keyed by that user-message row's `key`).
 *
 * Only completed quiet turns receive a `"Checked · …"` label: running, failed,
 * or interrupted turns return nothing so a pill never falsely claims "Checked".
 */
export function deriveCtoStallNudgeOutcomes(
  rows: readonly ChatTranscriptGroupedEnvelope[],
): Map<string, string> {
  const outcomes = new Map<string, string>();
  for (let i = 0; i < rows.length; i += 1) {
    const start = rows[i]!;
    if (
      start.event.type !== "user_message"
      || start.event.metadata?.hostContinuation?.reason !== "cto_stall_nudge"
    ) {
      continue;
    }
    let completed = false;
    let repliedInWords = false;
    let flaggedForPerson = false;
    let sentFix = false;
    let startedTask = false;
    let checkedSomething = false;
    for (let j = i + 1; j < rows.length; j += 1) {
      const next = rows[j]!;
      const ev = next.event;
      if (ev.type === "user_message") break;
      if (ev.type === "done") {
        completed = ev.status === "completed";
        break;
      }
      if (ev.type === "text" && ev.text.trim().length > 0) {
        repliedInWords = true;
      } else if (ev.type === "subagent_spawn_anchor" || ev.type === "subagent_result_card" || ev.type === "subagent_card_grid" || ev.type === "subagent_started") {
        startedTask = true;
      } else if (ev.type === "work_log_group") {
        for (const entry of ev.entries) {
          if (entry.entryKind !== "tool" || entry.status === "running" || isFailedToolEntry(entry)) continue;
          const name = entryToolName(entry);
          if (name && name !== "noReply") checkedSomething = true;
          if (name === "setNeed") {
            const args = record(entry.args);
            if (typeof args?.line === "string" && args.line.trim().length > 0) flaggedForPerson = true;
          } else if (STALL_STEER_TOOLS.has(name)) {
            sentFix = true;
          } else if (name === "spawnChat") {
            startedTask = true;
          }
        }
      }
    }
    if (!completed || repliedInWords) continue;
    if (flaggedForPerson) outcomes.set(start.key, "Checked · flagged for you");
    else if (sentFix) outcomes.set(start.key, "Checked · sent it a fix");
    else if (startedTask) outcomes.set(start.key, "Checked · started a task");
    else if (checkedSomething) outcomes.set(start.key, "Checked · still working");
  }
  return outcomes;
}

/** True when a tool group has at least one finished state change to draw as a chip. */
export function drawsCtoChips(
  entries: readonly ChatWorkLogEntry[],
  suppressedTrackedSessionIds?: ReadonlySet<string>,
): boolean {
  return hasCtoChipEntries(entries) && ctoChipsForEntries(entries, suppressedTrackedSessionIds).length > 0;
}

/** A tool group in the CTO thread that draws chips: it stays visible under the turn fold. */
export function keepCtoChipRowsVisible(
  row: ChatTranscriptGroupedEnvelope,
  suppressedTrackedSessionIdsByRowKey?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (row.event.type !== "work_log_group") return false;
  return drawsCtoChips(row.event.entries, suppressedTrackedSessionIdsByRowKey?.get(row.key));
}

const FAILED_VERB: Record<CtoChipKind, string> = {
  scheduled: "Couldn't schedule",
  cancelled: "Couldn't cancel",
  paused: "Couldn't pause",
  resumed: "Couldn't resume",
  tracking: "Couldn't track",
  done: "Couldn't close to-do",
  started: "Couldn't start",
};

/**
 * The chip for one finished state-changing CTO call, or null while it runs
 * (the working line shows it then) and for every other tool.
 */
export function ctoChipForEntry(
  entry: ChatWorkLogEntry,
  suppressedTrackedSessionIds?: ReadonlySet<string>,
): CtoToolChip | null {
  if (!isCtoChipEntry(entry)) return null;
  if (entry.status === "running") return null;
  const name = entryToolName(entry);
  if (name === "spawnChat") {
    const spawn = ctoRemoteSpawnForEntry(entry);
    if (spawn) {
      return { id: entry.id, kind: "started", verb: "Started a new task", text: spawn.title ? clipWords(spawn.title) : null, failed: false, remote: spawn.remote };
    }
    // A local spawn that started draws its row from its subagent card. One
    // that failed, on any machine, says so in the thread.
    if (!isFailedToolEntry(entry)) return null;
    const title = spawnTitle(record(entry.args) ?? {}, ctoToolResultRecord(entry.result));
    return { id: entry.id, kind: "started", verb: FAILED_VERB.started, text: title ? clipWords(title) : null, failed: true };
  }
  if (name === "trackWork" && suppressedTrackedSessionIds?.size) {
    const tracked = ctoTrackedChatForEntry(entry);
    if (tracked && suppressedTrackedSessionIds.has(tracked.sessionId)) return null;
  }
  const args = record(entry.args) ?? {};
  const result = ctoToolResultRecord(entry.result);
  const payload = record(result?.result) ?? record(result?.item) ?? result;
  const failed = isFailedToolEntry(entry);
  // A declined confirm is not a failure of the call, but nothing changed.
  if (result?.declined === true || result?.cancelled === true) return null;

  let kind: CtoChipKind;
  let text: string | null = null;
  let detail: string | null = null;
  let tooltip: string | null = null;
  switch (name) {
    case "scheduleWork":
      kind = "scheduled";
      text = str(payload?.title) ?? str(args.reason) ?? str(args.prompt);
      break;
    case "cancelScheduledWork":
      kind = "cancelled";
      text = str(payload?.title) ?? str(payload?.reason) ?? str(payload?.prompt);
      break;
    case "setScheduledWorkPaused": {
      kind = args.paused === false ? "resumed" : "paused";
      text = str(payload?.title) ?? (args.scheduleId ? null : "every routine on that chat");
      break;
    }
    case "trackWork": {
      kind = "tracking";
      const title = str(payload?.title) ?? str(args.title);
      const description = str(args.text) ?? str(payload?.text);
      text = title ?? description;
      if (title && description && description !== title) {
        tooltip = `${failed ? FAILED_VERB.tracking : "Tracking"} · ${title}\n${description}`;
      } else if (text) {
        tooltip = `${failed ? FAILED_VERB.tracking : "Tracking"} · ${text}`;
      }
      break;
    }
    case "finishWork": {
      kind = "done";
      const title = str(payload?.title);
      const description = str(payload?.text);
      const outcome = str(payload?.outcome) ?? str(args.outcome);
      const primary = title ?? description;
      text = primary ?? outcome;
      detail = primary && outcome && outcome !== primary ? clipWords(outcome, 64) : null;
      const fullHead = `${failed ? FAILED_VERB.done : "Closed to-do"}${text ? ` · ${text}` : ""}`;
      const fullTail = primary && outcome && outcome !== primary ? ` — ${outcome}` : "";
      const extraDesc = title && description && description !== title ? `\n${description}` : "";
      tooltip = `${fullHead}${fullTail}${extraDesc}`;
      break;
    }
    default:
      return null;
  }
  const verbs: Record<CtoChipKind, string> = {
    scheduled: "Scheduled",
    cancelled: "Cancelled",
    paused: "Paused",
    resumed: "Resumed",
    tracking: "Tracking",
    done: "Closed to-do",
    started: "Started a new task",
  };
  const verb = failed ? FAILED_VERB[kind] : verbs[kind];
  const clipped = text ? clipWords(text) : null;
  return {
    id: entry.id,
    kind,
    verb,
    text: clipped,
    ...(detail ? { detail } : {}),
    ...(tooltip ? { tooltip } : {}),
    failed,
  };
}

export function ctoChipsForEntries(
  entries: readonly ChatWorkLogEntry[],
  suppressedTrackedSessionIds?: ReadonlySet<string>,
): CtoToolChip[] {
  const chips: CtoToolChip[] = [];
  for (const entry of entries) {
    const chip = ctoChipForEntry(entry, suppressedTrackedSessionIds);
    if (chip) chips.push(chip);
  }
  return chips;
}

/**
 * One running step in plain words: "Checking PR #12", "Reading a chat",
 * "Starting a chat on Codex". Null for a tool this does not know; the caller
 * falls back to the generic label.
 */
export function ctoStepWords(toolName: string, rawArgs: unknown): string | null {
  const name = ctoToolBaseName(toolName);
  const args = record(rawArgs) ?? {};
  const prNumber = typeof args.prNumber === "number" ? args.prNumber : typeof args.number === "number" ? args.number : null;
  const pr = prNumber != null ? `PR #${prNumber}` : "a PR";
  const sessionIds = Array.isArray(args.sessionIds) ? args.sessionIds.length : 0;
  switch (name) {
    case "spawnChat": {
      const provider = providerFromModelId(args.modelId);
      return provider ? `Starting a chat on ${provider}` : "Starting a chat";
    }
    case "listChats":
      return "Looking over the chats";
    case "getChatStatus":
    case "getSessionLifecycle":
      return "Checking on a chat";
    case "getChatTranscript":
      return "Reading a chat";
    case "waitForChats":
      return sessionIds > 1 ? `Waiting on ${sessionIds} chats` : "Waiting on a chat";
    case "sendChatMessage":
    case "steerChat":
      return "Messaging a chat";
    case "interruptChat":
      return "Stopping a chat";
    case "handoffChatToModel":
      return "Handing off a chat";
    case "listLanes":
    case "inspectLane":
      return "Looking at the lanes";
    case "createLane":
      return "Making a lane";
    case "listPullRequests":
      return "Checking the PRs";
    case "getPullRequestStatus":
    case "getPullRequestDiff":
    case "watchPullRequest":
      return `Checking ${pr}`;
    case "commentOnPullRequest":
      return `Commenting on ${pr}`;
    case "createPrFromLane":
      return "Opening a PR";
    case "landPullRequest":
      return `Landing ${pr}`;
    case "approvePullRequest":
      return `Approving ${pr}`;
    case "readWorkspaceFile":
      return "Reading a file";
    case "searchWorkspaceText":
    case "searchCodebase":
    case "searchProject":
      return "Searching the project";
    case "readHistory":
      return "Reading our history";
    case "replyNow":
      // A short visible reply mid-turn; it lands as an ordinary text row, never a chip.
      return "Replying";
    case "replyTo":
      return "Linking reply";
    case "noReply":
      return "Wrapping up";
    case "react":
      // The reaction itself lands on the person's bubble.
      return "Reacting";
    case "remember":
      return "Saving a note";
    case "forget":
      return "Dropping a note";
    case "addRule":
      return "Saving a rule";
    case "removeRule":
      return "Dropping a rule";
    case "saveSkill":
      return "Saving a skill";
    case "readSkill":
      return "Reading a skill";
    case "deleteSkill":
      return "Deleting a skill";
    case "searchMemory":
      return "Searching my archive";
    case "recallNote":
      return "Pinning a note again";
    case "trackWork":
      return "Noting open work";
    case "finishWork":
      return "Closing out open work";
    case "scheduleWork":
      return "Scheduling a check-in";
    case "listScheduledWork":
    case "getScheduledWorkState":
      return "Checking the schedule";
    case "cancelScheduledWork":
      return "Cancelling a routine";
    case "setScheduledWorkPaused":
      return args.paused === false ? "Resuming a routine" : "Pausing a routine";
    case "runTests":
      return "Running tests";
    case "listLinearIssues":
    case "getLinearIssue":
      return "Reading Linear";
    case "getUsageSnapshot":
    case "getUsageStats":
    case "getBudgetStatus":
      return "Checking usage";
    // Scout tools say `bot` in code; the words say scout (BRAND).
    case "listBots":
      return `Looking at your ${BRAND.BOTS_NOUN}`;
    case "askBot":
      return `Asking a ${BRAND.BOT_NOUN}`;
    case "createBot":
      return `Making a ${BRAND.BOT_NOUN}`;
    case "updateBot":
      return `Updating a ${BRAND.BOT_NOUN}`;
    case "listMachines":
      return "Looking at your machines";
    case "runMachineAction":
      return "Acting on a machine";
    case "listComputerUseArtifacts":
    case "getArtifactPreview":
    case "reviewArtifact":
      return "Looking at proof";
    case "captureProof":
      return "Filing proof";
    case "showMedia":
      return "Adding a picture";
    case "getChatProof":
      return "Getting a chat's proof";
    case "gitStatus":
    case "gitListRecentCommits":
    case "gitListBranches":
      return "Checking git";
    case "getProjectStatus":
      return "Checking the project";
    case "getRecentEvents":
    case "getProjectHealthSummary":
      return "Catching up on the project";
    case "listSubagents":
      return "Checking helpers";
    case "Bash":
    case "PowerShell": {
      // Claude writes a short plain description for each command ("Count
      // Linear issues by state"); it says more than "Running a command".
      const description = typeof args.description === "string" ? args.description.trim() : "";
      return description && description.length <= 80 ? description : "Running a command";
    }
    case "Read":
      return "Reading a file";
    case "Grep":
    case "Glob":
      return "Searching the project";
    case "ToolSearch":
    case "loadCtoTools":
      return "Finding the right tool";
    case "WebSearch":
    case "WebFetch":
      return "Searching the web";
    case "Task":
    case "Agent":
      return "Starting a helper";
    case "TodoWrite":
      return "Planning";
    default:
      return humanizeToolName(name);
  }
}

const TOOL_VERB_WORDS: Record<string, string> = {
  list: "Looking at",
  get: "Checking",
  read: "Reading",
  search: "Searching",
  find: "Finding",
  inspect: "Looking at",
  create: "Making",
  update: "Updating",
  set: "Setting",
  run: "Running",
  start: "Starting",
  send: "Sending",
  open: "Opening",
  check: "Checking",
  review: "Reviewing",
  fetch: "Fetching",
};

/**
 * A tool with no hand-written words still reads as a step: `listAutomationRules`
 * → "Looking at automation rules". Null when the name has no known verb, so
 * the caller falls back to "Working" rather than echoing a raw tool name.
 */
function humanizeToolName(name: string): string | null {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return null;
  const verb = TOOL_VERB_WORDS[words[0]!];
  if (!verb) return null;
  return `${verb} ${words.slice(1).join(" ")}`;
}

/** The newest running step of a live turn, in plain words; null when none is running or known. */
export function ctoLatestStepWords(entries: readonly ChatWorkLogEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.status !== "running" || entry.entryKind !== "tool" || !entry.toolName) continue;
    const words = ctoStepWords(entry.mcp?.tool ?? entry.toolName, entry.args);
    if (words) return words;
  }
  return null;
}

/** Every step of a live turn, oldest first, for the working line's expanded list. */
export function ctoStepList(entries: readonly ChatWorkLogEntry[]): Array<{ id: string; words: string; status: ChatWorkLogEntry["status"] }> {
  const steps: Array<{ id: string; words: string; status: ChatWorkLogEntry["status"] }> = [];
  for (const entry of entries) {
    let words: string | null = null;
    if (entry.entryKind === "tool" && entry.toolName) words = ctoStepWords(entry.mcp?.tool ?? entry.toolName, entry.args);
    if (!words && entry.entryKind === "command" && entry.command?.trim()) words = "Running a command";
    if (!words && entry.entryKind === "web_search") words = "Searching the web";
    if (!words) words = entry.label?.trim() || "Working";
    steps.push({ id: entry.id, words, status: entry.status });
  }
  return steps;
}
