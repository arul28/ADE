/**
 * Muse Session Protocol view events → ADE chat events.
 *
 * Pure: the caller owns the state object and decides what to do with the
 * events (emit, persist, settle a turn). Turn lifecycle (`turn/started`,
 * `turn/completed`), approvals, questions and session-level changes (model,
 * effort, name) are handled by the runtime, which needs session context the
 * mapper does not have; this module covers the item stream and the
 * per-turn telemetry that maps one-to-one.
 *
 * MSP rules this follows (tdd SS4):
 *  - An item's identity is `itemId` for its whole life; `revision` only grows.
 *  - `item/delta` appends to a field (`text` by default, `summary.N`,
 *    `output`); concatenated deltas equal the completed value unless the
 *    surface saturated (`truncated`).
 *  - `item/completed` may arrive for an item never seen started.
 *  - Unknown kinds render generically from `fallbackText`.
 */
import type { AgentChatEvent, AgentChatSubagentTranscriptMessage } from "../../../shared/types";
import type {
  Item,
  ItemDeltaParams,
  SessionContextUsageParams,
  SessionTodoListChangedParams,
  SessionTokenUsageParams,
  TokenUsage,
  TurnModelRetryScheduledParams,
  TurnRetryScheduledParams,
} from "@muse-code/sdk/dist/src/msp.js";
import { BRAND } from "../../../shared/brand";
import { isRecord } from "../shared/utils";
import { liveContextUsageEvent } from "./liveContextUsageEvent";
import {
  isMuseKnownNotification,
  type MuseNotification,
} from "./museSdkHost";

type TodoEvent = Extract<AgentChatEvent, { type: "todo_update" }>;
type TextEvent = Extract<AgentChatEvent, { type: "text" }>;
type NoticeEvent = Extract<AgentChatEvent, { type: "system_notice" }>;
type DoneUsage = NonNullable<Extract<AgentChatEvent, { type: "done" }>["usage"]>;

type MuseItemKind = Item["kind"];

export type MuseEventMapperState = {
  /** Kind of every item seen this session (deltas carry only the id). */
  kindByItemId: Map<string, MuseItemKind>;
  /** Owning turn of every item seen (deltas carry no turn id). */
  turnByItemId: Map<string, string>;
  /** Text already streamed per item+field, so `item/completed` emits only what deltas did not. */
  streamedByItemField: Map<string, string>;
  /** Tool name per tool-call item, for its result. */
  toolByItemId: Map<string, string>;
  /** Tool-call item per provider call id, so later receipts find their row. */
  toolItemByCallId: Map<string, string>;
  /** Command text per shell tool-call item, so a later receipt keeps the row's command. */
  commandByItemId: Map<string, string>;
  /** Muse's narration-or-answer label per agent message (deltas carry only the id). */
  phaseByItemId: Map<string, NonNullable<TextEvent["phase"]>>;
  /** Items that already emitted their start event. */
  startedItemIds: Set<string>;
  /** Subagent items that already announced themselves. */
  announcedSubagents: Set<string>;
  /** This turn's usage, summed over its model completions, in ADE's convention. */
  turnUsage: MuseTurnUsage | null;
  /** Model that served the latest completion. */
  servedModelId: string | null;
  /** Last context window size Muse reported. */
  contextWindow: number | null;
  /** The "set up Muse's Windows sandbox" notice was already shown. */
  windowsSandboxSetupNoticed: boolean;
};

/**
 * Token counts in ADE's convention: `inputTokens` is uncached input only, with
 * cache reads and writes beside it. Muse's raw `inputTokens` follows the
 * provider's cache convention (`cachedTokens` may sit inside or beside it), so
 * the uncached part is derived from `promptTokens`, which MSP counts exactly
 * once (`SessionTokenUsageParams.promptTokens`).
 */
export type MuseTurnUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
};

export function museCompletionUsage(params: Pick<SessionTokenUsageParams, "promptTokens" | "usage">): MuseTurnUsage {
  const raw = params.usage;
  const cacheReadTokens = raw.cacheReadTokens ?? raw.cachedTokens ?? 0;
  const cacheWriteTokens = raw.cacheWriteTokens ?? 0;
  return {
    inputTokens: Math.max(0, params.promptTokens - cacheReadTokens - cacheWriteTokens),
    outputTokens: raw.outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: raw.reasoningTokens ?? 0,
  };
}

/**
 * A turn's aggregate usage from `turn/completed`, in ADE's convention. That
 * payload carries no counted-once `promptTokens`, so the provider's input count
 * stands in for it. The per-completion sum (`session/tokenUsage`) is exact and
 * stays the primary source whenever Muse reported completions.
 */
export function museTurnAggregateUsage(usage: TokenUsage): MuseTurnUsage {
  return museCompletionUsage({ promptTokens: usage.inputTokens, usage });
}

export function addUsage(total: MuseTurnUsage | null, next: MuseTurnUsage): MuseTurnUsage {
  if (!total) return next;
  return {
    inputTokens: total.inputTokens + next.inputTokens,
    outputTokens: total.outputTokens + next.outputTokens,
    cacheReadTokens: total.cacheReadTokens + next.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + next.cacheWriteTokens,
    reasoningTokens: total.reasoningTokens + next.reasoningTokens,
  };
}

export function createMuseEventMapperState(): MuseEventMapperState {
  return {
    kindByItemId: new Map(),
    turnByItemId: new Map(),
    streamedByItemField: new Map(),
    toolByItemId: new Map(),
    toolItemByCallId: new Map(),
    commandByItemId: new Map(),
    phaseByItemId: new Map(),
    startedItemIds: new Set(),
    announcedSubagents: new Set(),
    turnUsage: null,
    servedModelId: null,
    contextWindow: null,
    windowsSandboxSetupNoticed: false,
  };
}

/**
 * Muse on Windows runs commands as two sandbox accounts that a one-time setup
 * with administrator approval creates. Until then every command fails, at
 * every permission level (Muse 1.4.25 `serve`), and Muse tells the model to
 * report it instead of retrying. Say once what fixes it.
 */
const MUSE_WINDOWS_SANDBOX_SETUP_REQUIRED = /sandbox enforcement unavailable:\s*windows\S*\s+setup_required/i;

function windowsSandboxSetupNotice(state: MuseEventMapperState, output: string, turnId: string | undefined): NoticeEvent[] {
  if (state.windowsSandboxSetupNoticed || !MUSE_WINDOWS_SANDBOX_SETUP_REQUIRED.test(output)) return [];
  state.windowsSandboxSetupNoticed = true;
  return [{
    type: "system_notice",
    noticeKind: "provider_health",
    severity: "warning",
    message: "Muse can't run commands on this computer until its Windows sandbox is set up.",
    detail: `Muse runs commands as two standard Windows accounts that it creates once, with administrator approval. Open a Muse terminal in ${BRAND.NAME} and choose "Yes, set up the sandbox", then send your message again.`,
    ...(turnId ? { turnId } : {}),
  }];
}

/** Clear the per-turn fields at a turn boundary; item identity maps survive (late completions). */
export function resetMuseTurnState(state: MuseEventMapperState): void {
  state.turnUsage = null;
}

type MuseMapContext = {
  /** The turn ADE is running, used when an item carries none. */
  activeTurnId: string | null;
  cwd: string;
  modelLabel?: string | null;
};

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "exec_command",
  "exec_shell_command",
  "powershell",
  "run_shell",
  "shell_command",
]);
const EDIT_TOOLS = new Set([
  "edit_file",
  "write_file",
  "apply_patch",
  "create_file",
  "delete_file",
  "multi_edit",
  "str_replace",
]);
const READ_TOOLS = new Set(["read_file", "view_image", "list_dir", "file_glob_search", "glob", "grep"]);
const WEB_TOOLS = new Set(["web_search", "web_fetch"]);

function isMuseShellTool(tool: string): boolean {
  return SHELL_TOOLS.has(tool);
}

function isMuseEditTool(tool: string): boolean {
  return EDIT_TOOLS.has(tool);
}

function parseMuseToolArgs(raw: string | undefined): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // MSP passes model-authored args verbatim, which may be almost-JSON.
    return { raw };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function firstString(record: Record<string, unknown> | null, ...keys: string[]): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && value.every((part) => typeof part === "string") && value.length) {
      return value.join(" ");
    }
  }
  return null;
}

function museShellCommandText(args: unknown): string {
  const record = asRecord(args);
  return firstString(record, "command", "cmd", "script", "commandLine", "argv") ?? JSON.stringify(args ?? {});
}

function museEditPath(args: unknown): string | null {
  return firstString(asRecord(args), "path", "file_path", "filePath", "target", "file");
}

function itemTurnId(item: Item, context: MuseMapContext, state: MuseEventMapperState): string | undefined {
  const turnId = typeof item.turnId === "string" && item.turnId
    ? item.turnId
    : state.turnByItemId.get(item.itemId) ?? context.activeTurnId ?? undefined;
  return turnId ?? undefined;
}

function terminalStatus(status: string): "completed" | "failed" | "interrupted" | "running" {
  if (status === "inProgress") return "running";
  if (status === "completed") return "completed";
  if (status === "cancelled" || status === "interrupted") return "interrupted";
  return "failed";
}

function commandStatus(status: string): "running" | "completed" | "failed" {
  const mapped = terminalStatus(status);
  return mapped === "interrupted" ? "failed" : mapped;
}

/** Text a completed item holds beyond what its deltas already streamed. */
function unstreamedRemainder(state: MuseEventMapperState, itemId: string, field: string, full: string | undefined): string {
  if (!full) return "";
  const streamed = state.streamedByItemField.get(`${itemId}:${field}`) ?? "";
  if (!streamed) return full;
  if (full.startsWith(streamed)) return full.slice(streamed.length);
  // Saturated or rewritten surface: the deltas already showed what they could.
  return "";
}

function webSearchQuery(args: unknown): string {
  return firstString(asRecord(args), "query", "q", "url", "search") ?? "";
}

function subagentDescription(item: Item): string {
  return item.objective?.trim() || item.role?.trim() || item.fallbackText?.trim() || "Subagent";
}

function subagentResultStatus(status: string): "completed" | "failed" | "stopped" {
  if (status === "completed") return "completed";
  if (status === "cancelled" || status === "rejected" || status === "interrupted") return "stopped";
  return "failed";
}

/** Muse's `messagePhase` as ADE's text phase; null when Muse named none ADE knows. */
function museTextPhase(phase: unknown): NonNullable<TextEvent["phase"]> | null {
  if (phase === "commentary") return "commentary";
  if (phase === "finalAnswer") return "final_answer";
  return null;
}

/** What later events about an item need and cannot carry themselves. */
function noteItemFacts(item: Item, state: MuseEventMapperState): void {
  if (item.kind === "toolCall" && typeof item.callId === "string" && item.callId) {
    state.toolItemByCallId.set(item.callId, item.itemId);
  }
  if (item.kind === "agentMessage") {
    const phase = museTextPhase(item.messagePhase);
    if (phase) state.phaseByItemId.set(item.itemId, phase);
  }
}

function textPhaseOf(state: MuseEventMapperState, itemId: string): { phase?: NonNullable<TextEvent["phase"]> } {
  const phase = state.phaseByItemId.get(itemId);
  return phase ? { phase } : {};
}

/**
 * Kinds Muse added after 1.4.7. They are facts that settle at once (a
 * notice, a receipt, a delivered message), so ADE draws them when they
 * complete and never as a "working" line while they open.
 */
const MUSE_SETTLED_ONLY_KINDS: ReadonlySet<string> = new Set([
  "monitorFeed",
  "damagedRange",
  "scheduledFire",
  "backgroundTerminalCompletion",
  "overdueNotice",
  "earlierHistory",
  "peerMessage",
  "subagentInput",
  "subagentResult",
  "systemNotice",
  "bodyCompletion",
]);

function museNoticeSeverity(value: unknown): "info" | "warning" | "error" {
  return value === "warning" || value === "error" ? value : "info";
}

function museNotice(
  turnId: string | undefined,
  message: string,
  severity: "info" | "warning" | "error",
  detail?: string | null,
  noticeKind?: NoticeEvent["noticeKind"],
): NoticeEvent {
  return {
    type: "system_notice",
    noticeKind: noticeKind ?? severity,
    severity,
    message,
    ...(detail ? { detail } : {}),
    ...(turnId ? { turnId } : {}),
  };
}

function itemText(item: Item): string | null {
  return item.fallbackText?.trim() || (typeof item.text === "string" && item.text.trim()) || null;
}

/** The restored tail of a compacted chat, as one readable block. */
function earlierHistoryDetail(item: Item): string | null {
  const lines = (item.earlierHistory?.messages ?? []).flatMap((message) => {
    const who = message.role === "user" ? "You" : message.role === "assistant" ? "Muse" : null;
    const text = message.text?.trim();
    return who && text ? [`${who}: ${text}`] : [];
  });
  return lines.length ? lines.join("\n\n") : null;
}

/**
 * The settled facts Muse reports as items of their own. Null for every other
 * kind. A finished background command or tool body updates the row of the
 * call it belongs to when ADE saw that call; subagent inputs and results are
 * already on the subagent's own row, so they add nothing.
 */
function mapSettledOnlyItem(
  item: Item,
  context: MuseMapContext,
  state: MuseEventMapperState,
  turnId: string | undefined,
): AgentChatEvent[] | null {
  if (!MUSE_SETTLED_ONLY_KINDS.has(item.kind)) return null;
  const turn = turnId ? { turnId } : {};
  const fallback = (): AgentChatEvent[] => {
    const text = itemText(item);
    return text ? [museNotice(turnId, text, "info")] : [];
  };
  switch (item.kind) {
    case "subagentInput":
    case "subagentResult":
      return [];
    case "systemNotice": {
      const text = itemText(item);
      if (!text) return [];
      const severity = museNoticeSeverity(item.noticeSeverity);
      return [museNotice(turnId, text, severity, null, item.noticeOrigin === "hook" ? "hook" : undefined)];
    }
    case "earlierHistory":
      return [museNotice(turnId, "Earlier conversation restored from a saved checkpoint.", "info", earlierHistoryDetail(item))];
    case "peerMessage": {
      const message = item.peerMessage;
      if (!message?.body?.trim()) return fallback();
      return [museNotice(turnId, `Message from ${message.senderLabel?.trim() || "another session"}`, "info", message.body)];
    }
    case "monitorFeed": {
      const description = item.monitorDescription?.trim();
      const text = typeof item.text === "string" ? item.text.trim() : "";
      if (!description && !text) return fallback();
      return [museNotice(turnId, description ? `Monitor: ${description}` : "Monitor event", "info", text || null)];
    }
    case "scheduledFire":
      return [museNotice(turnId, itemText(item) ?? "A scheduled task ran.", "info")];
    case "overdueNotice":
      return [museNotice(turnId, itemText(item) ?? "A background task is taking longer than expected.", "warning")];
    case "damagedRange": {
      const range = item.damagedRange;
      const detail = range
        ? `${range.missingRecords} saved records are missing and ${range.unreadableLines} lines could not be read.`
        : null;
      return [museNotice(turnId, "Part of this chat's saved history could not be read.", "warning", detail)];
    }
    case "backgroundTerminalCompletion": {
      const done = item.backgroundTerminalCompletion;
      if (!done) return fallback();
      const target = state.toolItemByCallId.get(done.toolCallId);
      const tool = target ? state.toolByItemId.get(target) : undefined;
      if (target && tool && !isMuseShellTool(tool)) {
        const status = terminalStatus(done.terminalStatus);
        return [{
          type: "tool_result",
          tool,
          result: done.output,
          itemId: target,
          ...turn,
          status: status === "running" ? "completed" : status,
        }];
      }
      return [{
        type: "command",
        command: (target ? state.commandByItemId.get(target) : undefined) ?? done.command,
        cwd: context.cwd,
        output: done.output,
        itemId: target ?? item.itemId,
        ...turn,
        status: commandStatus(done.terminalStatus),
        exitCode: typeof done.exitCode === "number" ? done.exitCode : null,
      }];
    }
    case "bodyCompletion": {
      const body = item.bodyCompletion;
      const target = body?.originCallId ? state.toolItemByCallId.get(body.originCallId) : undefined;
      if (!body || !target) return fallback();
      const tool = state.toolByItemId.get(target) ?? "tool";
      if (isMuseShellTool(tool)) {
        return [{
          type: "command",
          command: state.commandByItemId.get(target) ?? "",
          cwd: context.cwd,
          output: body.resultSummary,
          itemId: target,
          ...turn,
          status: commandStatus(body.status),
        }];
      }
      const status = terminalStatus(body.status);
      return [{
        type: "tool_result",
        tool,
        result: body.resultSummary,
        itemId: target,
        ...turn,
        status: status === "running" ? "completed" : status,
      }];
    }
    default:
      return fallback();
  }
}

function mapItemStarted(item: Item, context: MuseMapContext, state: MuseEventMapperState): AgentChatEvent[] {
  noteItemFacts(item, state);
  if (MUSE_SETTLED_ONLY_KINDS.has(item.kind)) return [];
  const turnId = itemTurnId(item, context, state);
  const itemId = item.itemId;
  switch (item.kind) {
    case "userMessage":
    case "agentMessage":
    case "reasoning":
      return [];
    case "toolCall": {
      const tool = item.tool ?? "tool";
      state.toolByItemId.set(itemId, tool);
      const args = parseMuseToolArgs(item.args);
      if (isMuseShellTool(tool)) {
        const command = museShellCommandText(args);
        state.commandByItemId.set(itemId, command);
        return [
          // Muse's short title for the command, when it sends one, reads better than the raw text.
          { type: "activity", activity: "running_command", detail: item.bashTitle?.trim() || command, ...(turnId ? { turnId } : {}) },
          {
            type: "command",
            command,
            cwd: context.cwd,
            output: item.visibleOutput ?? "",
            itemId,
            ...(turnId ? { turnId } : {}),
            status: "running",
          },
        ];
      }
      if (tool === "web_search") {
        return [{ type: "web_search", query: webSearchQuery(args), itemId, ...(turnId ? { turnId } : {}), status: "running" }];
      }
      const activity = isMuseEditTool(tool)
        ? "editing_file" as const
        : READ_TOOLS.has(tool)
          ? "reading" as const
          : WEB_TOOLS.has(tool)
            ? "web_searching" as const
            : "tool_calling" as const;
      return [
        { type: "activity", activity, detail: item.displayLabel?.active?.trim() || museEditPath(args) || tool, ...(turnId ? { turnId } : {}) },
        { type: "tool_call", tool, args, itemId, ...(turnId ? { turnId } : {}) },
      ];
    }
    case "webSearch":
      return [{
        type: "web_search",
        query: item.fallbackText ?? "",
        itemId,
        ...(turnId ? { turnId } : {}),
        status: "running",
      }];
    case "userShell":
      return [{
        type: "command",
        command: item.commandText ?? "",
        cwd: context.cwd,
        output: item.visibleOutput ?? "",
        itemId,
        ...(turnId ? { turnId } : {}),
        status: "running",
        source: "userShell",
      }];
    case "subagent":
    case "workflow": {
      state.announcedSubagents.add(itemId);
      return [{
        type: "subagent_started",
        taskId: itemId,
        ...(item.subagentId ? { agentId: item.subagentId } : {}),
        provider: "muse",
        ...(item.childSessionId ? { providerSessionId: item.childSessionId } : {}),
        ...(item.role ? { agentType: item.role } : {}),
        description: subagentDescription(item),
        ...(typeof item.depth === "number" ? { spawnDepth: item.depth } : {}),
        taskType: item.kind === "workflow" ? "local_workflow" : "subagent",
        ...(item.kind === "workflow" && item.scriptId ? { workflowName: item.scriptId } : {}),
        background: item.background === true,
        ...(turnId ? { turnId } : {}),
      }];
    }
    case "compaction":
      return [{
        type: "context_compact",
        trigger: item.trigger === "manual" ? "manual" : "auto",
        provider: "muse",
        compactionId: itemId,
        state: "started",
        ...(typeof item.tokensBefore === "number" ? { preTokens: item.tokensBefore } : {}),
        ...(turnId ? { turnId } : {}),
      } as AgentChatEvent];
    case "reminderChild":
    case "hookRun":
    case "sideChat":
      // Muse's own background reminders, hooks and side chats: shown when they
      // settle (failures, blocks), never as noise while they run.
      return [];
    default:
      return item.fallbackText
        ? [{ type: "activity", activity: "working", detail: item.fallbackText, ...(turnId ? { turnId } : {}) }]
        : [];
  }
}

/**
 * The ADE events one completed item produces. Callers that hold a completed
 * item without a notification (a page of a child session's items) use this
 * directly; `item/completed` routes here as well.
 */
export function mapItemCompleted(item: Item, context: MuseMapContext, state: MuseEventMapperState): AgentChatEvent[] {
  noteItemFacts(item, state);
  const turnId = itemTurnId(item, context, state);
  const itemId = item.itemId;
  const settled = mapSettledOnlyItem(item, context, state, turnId);
  if (settled) return settled;
  switch (item.kind) {
    case "userMessage":
      return [];
    case "agentMessage": {
      const events: AgentChatEvent[] = [];
      const rest = unstreamedRemainder(state, itemId, "text", item.text);
      if (rest) events.push({ type: "text", text: rest, itemId, ...textPhaseOf(state, itemId), ...(turnId ? { turnId } : {}) });
      if (item.cutOff) {
        events.push({
          type: "system_notice",
          noticeKind: "provider_health",
          severity: "warning",
          message: "Muse's reply was cut off when the model stream ended early.",
          ...(turnId ? { turnId } : {}),
        });
      }
      return events;
    }
    case "reasoning": {
      const events: AgentChatEvent[] = [];
      (item.summary ?? []).forEach((part, index) => {
        const rest = unstreamedRemainder(state, itemId, `summary.${index}`, part);
        if (rest) events.push({ type: "reasoning", text: rest, itemId, summaryIndex: index, ...(turnId ? { turnId } : {}) });
      });
      if (!events.length && item.text) {
        const rest = unstreamedRemainder(state, itemId, "text", item.text);
        if (rest) events.push({ type: "reasoning", text: rest, itemId, ...(turnId ? { turnId } : {}) });
      }
      return events;
    }
    case "toolCall": {
      const tool = item.tool ?? state.toolByItemId.get(itemId) ?? "tool";
      const args = parseMuseToolArgs(item.args);
      const started = state.startedItemIds.has(itemId) ? [] : mapItemStarted(item, context, state)
        .filter((event) => event.type !== "activity");
      const status = terminalStatus(item.status);
      const output = item.visibleOutput ?? "";
      const failure = item.failureReason ? `${output ? `${output}\n` : ""}${item.failureReason}` : output;
      if (isMuseShellTool(tool)) {
        return [{
          type: "command",
          command: museShellCommandText(args),
          cwd: context.cwd,
          output: failure,
          itemId,
          ...(turnId ? { turnId } : {}),
          status: commandStatus(item.status),
          ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
        }, ...(status === "failed" ? windowsSandboxSetupNotice(state, failure, turnId) : [])];
      }
      if (tool === "web_search") {
        return [{
          type: "web_search",
          query: webSearchQuery(args),
          itemId,
          ...(turnId ? { turnId } : {}),
          status: commandStatus(item.status),
        }];
      }
      return [
        ...started,
        {
          type: "tool_result",
          tool,
          result: failure,
          itemId,
          ...(turnId ? { turnId } : {}),
          status: status === "running" ? "completed" : status,
          ...(item.toolReceipt ? { structured: item.toolReceipt } : {}),
          ...(item.patchSummary ? { toolResultMeta: { patchSummary: item.patchSummary } } : {}),
        },
      ];
    }
    case "webSearch":
      return [{
        type: "web_search",
        query: item.fallbackText ?? "",
        itemId,
        ...(turnId ? { turnId } : {}),
        status: commandStatus(item.status),
      }];
    case "userShell":
      return [{
        type: "command",
        command: item.commandText ?? "",
        cwd: context.cwd,
        output: item.visibleOutput ?? "",
        itemId,
        ...(turnId ? { turnId } : {}),
        status: commandStatus(item.status),
        exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
        source: "userShell",
      }, ...(item.status === "failed" ? windowsSandboxSetupNotice(state, item.visibleOutput ?? "", turnId) : [])];
    case "subagent":
    case "workflow": {
      const events: AgentChatEvent[] = [];
      if (!state.announcedSubagents.has(itemId)) events.push(...mapItemStarted(item, context, state));
      const summary = item.kind === "workflow"
        ? item.finalSummary ?? item.message ?? item.fallbackText ?? ""
        : item.result?.summary ?? item.result?.text ?? item.failureReason ?? item.fallbackText ?? "";
      const total = item.usage
        ? (item.usage.inputTokens ?? 0) + (item.usage.outputTokens ?? 0)
        : undefined;
      events.push({
        type: "subagent_result",
        taskId: itemId,
        ...(item.subagentId ? { agentId: item.subagentId } : {}),
        provider: "muse",
        ...(item.role ? { agentType: item.role } : {}),
        status: subagentResultStatus(item.status),
        summary,
        ...(item.result?.text && item.result.text !== summary ? { finalSummary: item.result.text } : {}),
        ...(item.failureReason && item.status !== "completed" ? { stopReason: item.failureReason } : {}),
        taskType: item.kind === "workflow" ? "local_workflow" : "subagent",
        ...(item.kind === "workflow" && item.scriptId ? { workflowName: item.scriptId } : {}),
        ...(total !== undefined ? { totalTokens: total } : {}),
        ...(typeof item.depth === "number" ? { spawnDepth: item.depth } : {}),
        ...(turnId ? { turnId } : {}),
      });
      return events;
    }
    case "compaction": {
      const ok = item.status === "completed";
      return [{
        type: "context_compact",
        trigger: item.trigger === "manual" ? "manual" : "auto",
        provider: "muse",
        compactionId: itemId,
        state: ok ? "completed" : "failed",
        ...(typeof item.tokensBefore === "number" ? { preTokens: item.tokensBefore } : {}),
        ...(typeof item.tokensAfter === "number" ? { postTokens: item.tokensAfter } : {}),
        ...(typeof item.tokensBefore === "number" && typeof item.tokensAfter === "number"
          ? { tokensRemoved: Math.max(0, item.tokensBefore - item.tokensAfter) }
          : {}),
        ...(!ok ? { failReason: "provider_error", ...(item.reason ? { failDetail: item.reason } : {}) } : {}),
        ...(turnId ? { turnId } : {}),
      } as AgentChatEvent];
    }
    case "hookRun": {
      if (item.runStatus !== "blocked" && item.status === "completed") return [];
      return [{
        type: "system_notice",
        noticeKind: "hook",
        severity: item.runStatus === "blocked" ? "warning" : "error",
        message: `Muse hook ${item.label ?? item.event ?? item.hookKey ?? ""} ${item.runStatus === "blocked" ? "blocked this step" : "failed"}`.replace(/\s+/g, " ").trim(),
        ...(item.reason ? { detail: item.reason } : {}),
        ...(turnId ? { turnId } : {}),
      }];
    }
    case "reminderChild":
      // Muse's own background checks (skill, goal, verify reminders). Their
      // outcome reaches the transcript through the turn itself; a check that
      // could not run is Muse housekeeping, not something the user acts on.
    case "sideChat":
      return [];
    default:
      return item.fallbackText
        ? [{ type: "system_notice", noticeKind: "info", severity: "info", message: item.fallbackText, ...(turnId ? { turnId } : {}) }]
        : [];
  }
}

function mapDelta(params: ItemDeltaParams, context: MuseMapContext, state: MuseEventMapperState): AgentChatEvent[] {
  const itemId = params.itemId;
  const field = params.field ?? "text";
  const kind = state.kindByItemId.get(itemId);
  const key = `${itemId}:${field}`;
  state.streamedByItemField.set(key, `${state.streamedByItemField.get(key) ?? ""}${params.delta}`);
  const turnId = state.turnByItemId.get(itemId) ?? context.activeTurnId ?? undefined;
  if (!params.delta) return [];
  if (kind === "agentMessage" && field === "text") {
    return [{ type: "text", text: params.delta, itemId, ...textPhaseOf(state, itemId), ...(turnId ? { turnId } : {}) }];
  }
  if (kind === "reasoning") {
    const match = /^summary\.(\d+)$/.exec(field);
    return [{
      type: "reasoning",
      text: params.delta,
      itemId,
      ...(match ? { summaryIndex: Number(match[1]) } : {}),
      ...(turnId ? { turnId } : {}),
    }];
  }
  if ((kind === "toolCall" || kind === "userShell") && field === "output") {
    const tool = state.toolByItemId.get(itemId) ?? "";
    if (kind === "userShell" || isMuseShellTool(tool)) {
      return [{
        type: "command",
        command: "",
        cwd: context.cwd,
        output: state.streamedByItemField.get(key) ?? params.delta,
        itemId,
        ...(turnId ? { turnId } : {}),
        status: "running",
        ...(kind === "userShell" ? { source: "userShell" as const } : {}),
      }];
    }
  }
  if ((kind === "subagent" || kind === "workflow") && params.delta.trim()) {
    return [{
      type: "subagent_progress",
      taskId: itemId,
      provider: "muse",
      summary: params.delta,
      ...(turnId ? { turnId } : {}),
    }];
  }
  return [];
}

function todoStatus(status: string): TodoEvent["items"][number]["status"] {
  if (status === "completed" || status === "cancelled") return "completed";
  if (status === "inProgress") return "in_progress";
  return "pending";
}

function mapMuseTodoList(params: SessionTodoListChangedParams, turnId: string | null): TodoEvent {
  return {
    type: "todo_update",
    items: params.items.map((todo, index) => ({
      id: `muse-todo-${index}`,
      description: todo.text,
      status: todoStatus(todo.status),
      ...(todo.activeForm ? { activeForm: todo.activeForm } : {}),
      ...(todo.status === "cancelled" ? { cancelled: true as const } : {}),
    })),
    ...(turnId ? { turnId } : {}),
  };
}

export function museUsageToDoneUsage(usage: MuseTurnUsage | null | undefined, contextWindow?: number | null): DoneUsage | undefined {
  if (!usage) return undefined;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens,
    ...(contextWindow ? { contextWindow } : {}),
  };
}

/**
 * Map one view notification. Returns the ADE events it produces; methods the
 * runtime owns (turn lifecycle, approvals, questions, session settings) map to
 * nothing here.
 */
export function mapMuseNotification(
  notification: MuseNotification,
  context: MuseMapContext,
  state: MuseEventMapperState,
): AgentChatEvent[] {
  if (!isMuseKnownNotification(notification)) return [];
  switch (notification.method) {
    case "item/started":
    case "item/updated": {
      const item = notification.params.item;
      if (!item?.itemId) return [];
      state.kindByItemId.set(item.itemId, item.kind);
      if (typeof item.turnId === "string" && item.turnId) state.turnByItemId.set(item.itemId, item.turnId);
      if (item.kind === "toolCall" && item.tool) state.toolByItemId.set(item.itemId, item.tool);
      noteItemFacts(item, state);
      if (notification.method === "item/updated" || state.startedItemIds.has(item.itemId)) {
        if ((item.kind === "subagent" || item.kind === "workflow") && item.statusLine) {
          return [{
            type: "subagent_progress",
            taskId: item.itemId,
            provider: "muse",
            summary: item.statusLine,
            ...(item.turnId ? { turnId: item.turnId } : {}),
          }];
        }
        return [];
      }
      state.startedItemIds.add(item.itemId);
      return mapItemStarted(item, context, state);
    }
    case "item/delta":
      return mapDelta(notification.params, context, state);
    case "item/completed": {
      const item = notification.params.item;
      if (!item?.itemId) return [];
      state.kindByItemId.set(item.itemId, item.kind);
      if (typeof item.turnId === "string" && item.turnId) state.turnByItemId.set(item.itemId, item.turnId);
      const events = mapItemCompleted(item, context, state);
      state.startedItemIds.add(item.itemId);
      return events;
    }
    case "session/tokenUsage": {
      const usage: SessionTokenUsageParams = notification.params;
      const completion = museCompletionUsage(usage);
      state.turnUsage = addUsage(state.turnUsage, completion);
      if (usage.modelId) state.servedModelId = usage.modelId;
      return [{
        type: "tokens",
        turnId: usage.turnId,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
        ...(completion.cacheReadTokens ? { cacheReadTokens: completion.cacheReadTokens } : {}),
        ...(completion.cacheWriteTokens ? { cacheWriteTokens: completion.cacheWriteTokens } : {}),
        ...(completion.reasoningTokens ? { reasoningTokens: completion.reasoningTokens } : {}),
        ...(state.contextWindow ? { contextWindow: state.contextWindow } : {}),
      }];
    }
    case "session/contextUsage": {
      const usage: SessionContextUsageParams = notification.params;
      if (!usage.windowTokens) return [];
      state.contextWindow = usage.windowTokens;
      return [liveContextUsageEvent({
        used: usage.usedTokens,
        max: usage.windowTokens,
        turnId: context.activeTurnId,
        model: context.modelLabel ?? null,
      })];
    }
    case "session/todoListChanged":
      return [mapMuseTodoList(notification.params, context.activeTurnId)];
    case "turn/retryScheduled": {
      const retry: TurnRetryScheduledParams = notification.params;
      return [{
        type: "activity",
        activity: "thinking",
        detail: `Retrying (${retry.nextAttempt}/${retry.maxAttempts}): ${retry.reason}`,
        providerRetry: true,
        turnId: retry.turnId,
      }];
    }
    case "turn/modelRetryScheduled": {
      // The model call itself is retried inside the turn (1.4.25 rides out a
      // brief outage this way); Muse sends no reason words for it.
      const retry: TurnModelRetryScheduledParams = notification.params;
      const seconds = Math.max(1, Math.round(retry.retryDelayMs / 1000));
      return [{
        type: "activity",
        activity: "thinking",
        detail: `Model unavailable, retrying in ${seconds}s (${retry.nextAttempt}/${retry.maxAttempts})`,
        providerRetry: true,
        turnId: retry.turnId,
      }];
    }
    case "turn/modelAttemptStarted":
      return [{ type: "activity", activity: "thinking", turnId: notification.params.turnId }];
    case "approval/reviewing": {
      // Muse's own reviewer holds the approval; a card follows only if it hands it over.
      const tool = notification.params.toolName?.trim();
      return [{
        type: "activity",
        activity: "working",
        detail: tool ? `Muse is reviewing ${tool}` : "Muse is reviewing an action",
        showDetail: true,
        ...(notification.params.turnId ? { turnId: notification.params.turnId } : {}),
      }];
    }
    default:
      return [];
  }
}


/**
 * A Muse child session's items (a subagent's own session, read with
 * `session/read` or paged with `view/page`) as subagent transcript rows. Each
 * row carries the ADE event the live stream would have produced, so the
 * takeover view renders a child exactly like the parent.
 */
export function mapMuseItemsToTranscript(
  sessionId: string,
  items: readonly Item[],
  cwd: string,
): AgentChatSubagentTranscriptMessage[] {
  const state = createMuseEventMapperState();
  const rows: AgentChatSubagentTranscriptMessage[] = [];
  for (const item of items) {
    if (!item?.itemId) continue;
    const timestamp = typeof item.recordedAt === "string" ? item.recordedAt : null;
    if (item.kind === "userMessage") {
      if (item.retracted) continue;
      const text = item.displayText ?? item.text ?? "";
      if (!text.trim()) continue;
      rows.push({
        type: "user",
        uuid: item.itemId,
        sessionId,
        parentToolUseId: null,
        message: { type: "user_message", text, messageId: item.itemId },
        text,
        ...(timestamp ? { timestamp } : {}),
      });
      continue;
    }
    const events = mapItemCompleted(item, {
      activeTurnId: typeof item.turnId === "string" ? item.turnId : null,
      cwd,
    }, state);
    state.startedItemIds.add(item.itemId);
    events.forEach((event, index) => {
      const text = event.type === "text" || event.type === "reasoning" ? event.text : undefined;
      rows.push({
        type: event.type === "system_notice" ? "system" : "assistant",
        uuid: `${item.itemId}:${index}`,
        sessionId,
        parentToolUseId: null,
        message: event,
        ...(text ? { text } : {}),
        ...(timestamp ? { timestamp } : {}),
      });
    });
  }
  return rows;
}
