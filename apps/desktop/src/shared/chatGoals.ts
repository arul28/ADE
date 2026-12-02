import type { AgentChatEvent, ClaudeActiveGoal, CodexThreadGoal } from "./types/chat";
import type { ProviderChatProfile } from "./providerCapabilities";

/*
 * Chat goals: one concept for every provider that has one.
 *
 * DAEX owns the concept, the record and the card; the vendor's goal mechanism
 * is the engine (Codex `thread/goal/*`, Muse MSP `goal/*`, Claude's and
 * Copilot's `/goal`, the `/goal` command of OpenCode's goal plugin (status
 * from its `opencode.goal` RPC) and of the ACP agents,
 * Cursor's model-owned `create_goal` / `update_goal` tools, asked by prompt).
 * What a provider can do is its profile's `goals` row
 * (`shared/providerCapabilities.ts`); this module is the record and its
 * readers.
 *
 * The concept events are `goal_updated` / `goal_cleared`. Codex, Claude and
 * Copilot still write their own `codex_goal_*` / `claude_goal_*` events (the
 * iPhone and older desktops read those), and saved transcripts hold them
 * forever, so every reader goes through `reduceChatGoalEvent`, which reads all
 * of them.
 */

/** Where a goal stands. `cleared` exists only on the wire; readers show no goal for it. */
export type ChatGoalStatus = "active" | "paused" | "reached" | "blocked" | "cleared";

export type ChatGoal = {
  objective: string;
  status: ChatGoalStatus;
  /** Epoch milliseconds of the last change DAEX saw. */
  updatedAt: number;
  /**
   * False when the provider reports no goal status back (Grok, Antigravity),
   * or before Qwen's and Devin's goal reads answer: the record
   * is what DAEX sent, and the card says the status isn't reported.
   */
  statusReported: boolean;
  // Provider extras: each is shown when present and never invented.
  /** Codex: tokens the goal has used. */
  tokensUsed?: number | null;
  /** Codex: seconds the goal has run. */
  timeUsedSeconds?: number | null;
  /** Claude: how many times its Stop hook checked the goal. */
  checks?: number | null;
  /** Claude: why the last check said "not yet". */
  lastReason?: string | null;
  /** Muse: percent complete, verbatim. */
  percentComplete?: number | null;
  /** Muse: what the agent is working on for it. */
  currentWork?: string | null;
  /** The provider's own status word when it is not one of ours (`usage_limited`, a Muse string). */
  providerStatus?: string | null;
};

/** The five things a person can do to a goal. One runtime action each (`chat.setGoal` …). */
export type ChatGoalOp = "set" | "edit" | "pause" | "resume" | "clear";

/** Whether a provider's goal row offers `op`. Set needs only a supported row. */
export function goalOpAllowed(goals: ProviderChatProfile["goals"], op: ChatGoalOp): boolean {
  if (goals.level === "none") return false;
  switch (op) {
    case "set":
      return true;
    case "edit":
      return goals.edit;
    case "pause":
    case "resume":
      return goals.pauseResume;
    case "clear":
      return goals.clear;
  }
}

/** True while the goal is still in play: shown on the card and the Work row. */
export function chatGoalIsLive(goal: ChatGoal | null | undefined): goal is ChatGoal {
  return Boolean(goal && goal.objective.trim() && goal.status !== "cleared");
}

/**
 * Our status word for a provider's. Codex and Muse send free strings (Muse by
 * design); anything unknown reads as active, with the word kept in
 * `providerStatus`.
 */
export function chatGoalStatusFromProvider(status: string | null | undefined): ChatGoalStatus {
  const word = String(status ?? "").trim().toLowerCase();
  if (/^(?:complete|completed|done|achieved|reached|succeeded|success|met)$/.test(word)) return "reached";
  if (/^(?:blocked|failed|stuck)$/.test(word)) return "blocked";
  if (/^(?:paused|usage_limited|suspended|interrupted)$/.test(word)) return "paused";
  if (/^(?:cancelled|canceled|cleared)$/.test(word)) return "cleared";
  return "active";
}

function providerStatusExtra(status: string | null | undefined, mapped: ChatGoalStatus): string | null {
  const word = String(status ?? "").trim();
  if (!word || word === mapped || word === "unknown" || word === "budget_limited") return null;
  if (mapped === "reached" && /^complete$/i.test(word)) return null;
  return word;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timeOf(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const CHAT_GOAL_STATUSES: ReadonlySet<string> = new Set(["active", "paused", "reached", "blocked", "cleared"]);

/** A stored or received goal record, checked field by field; null when it is not one. */
export function normalizeChatGoal(value: unknown): ChatGoal | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const objective = typeof record.objective === "string" ? record.objective.trim() : "";
  const status = typeof record.status === "string" && CHAT_GOAL_STATUSES.has(record.status)
    ? record.status as ChatGoalStatus
    : null;
  if (!objective || !status) return null;
  const text = (key: string): string | null => {
    const field = record[key];
    return typeof field === "string" && field.trim() ? field.trim() : null;
  };
  const extras: Partial<ChatGoal> = {};
  for (const key of ["tokensUsed", "timeUsedSeconds", "checks", "percentComplete"] as const) {
    const number = finite(record[key]);
    if (number != null) extras[key] = number;
  }
  for (const key of ["lastReason", "currentWork", "providerStatus"] as const) {
    const field = text(key);
    if (field) extras[key] = field;
  }
  return {
    objective,
    status,
    updatedAt: finite(record.updatedAt) ?? 0,
    statusReported: record.statusReported !== false,
    ...extras,
  };
}

/** A Codex `thread/goal` (also Muse's, from older brains) as the shared record. */
export function chatGoalFromCodexGoal(goal: CodexThreadGoal | null | undefined): ChatGoal | null {
  const objective = goal?.objective?.trim();
  if (!goal || !objective) return null;
  const status = chatGoalStatusFromProvider(goal.status ?? "active");
  const providerStatus = providerStatusExtra(goal.status, status);
  return {
    objective,
    status,
    updatedAt: timeOf(goal.updatedAt) ?? timeOf(goal.createdAt) ?? 0,
    statusReported: true,
    ...(finite(goal.tokensUsed) != null ? { tokensUsed: goal.tokensUsed } : {}),
    ...(finite(goal.timeUsedSeconds) != null ? { timeUsedSeconds: goal.timeUsedSeconds } : {}),
    ...(providerStatus ? { providerStatus } : {}),
  };
}

/** Claude's (and Copilot's) `/goal` state as the shared record. Live while it exists. */
export function chatGoalFromClaudeGoal(goal: ClaudeActiveGoal | null | undefined): ChatGoal | null {
  const objective = goal?.condition?.trim();
  if (!goal || !objective) return null;
  const lastReason = goal.lastReason?.trim();
  return {
    objective,
    status: "active",
    updatedAt: finite(goal.updatedAt) ?? finite(goal.setAt) ?? 0,
    statusReported: true,
    ...(goal.iterations > 0 ? { checks: goal.iterations } : {}),
    ...(lastReason ? { lastReason } : {}),
  };
}

/**
 * OpenCode 2.4's goal plugin state (`Goal.State`: `{ id, objective, status:
 * active|paused|complete, reason?, rounds, … }`, from `opencode.goal` `get`
 * and its `changed` event) as the shared record. Null for no goal; undefined
 * for a shape DAEX does not know, which leaves the record as it is.
 * `complete` is reached; `reason` is the reviewer's last word or what paused
 * it; `rounds` are the plugin's reviewed continuations.
 */
export function chatGoalFromOpenCodeGoal(goal: unknown): ChatGoal | null | undefined {
  if (goal === null) return null;
  if (!goal || typeof goal !== "object") return undefined;
  const record = goal as Record<string, unknown>;
  const objective = typeof record.objective === "string" ? record.objective.trim() : "";
  const status: ChatGoalStatus | null = record.status === "active"
    ? "active"
    : record.status === "paused"
      ? "paused"
      : record.status === "complete"
        ? "reached"
        : null;
  if (!objective || !status) return undefined;
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  const rounds = finite(record.rounds);
  return {
    objective,
    status,
    updatedAt: finite(record.updatedAt) ?? 0,
    statusReported: true,
    ...(rounds != null && rounds > 0 ? { checks: rounds } : {}),
    ...(reason ? { lastReason: reason } : {}),
  };
}

/**
 * The goal after `event`, or `undefined` when the event says nothing about
 * goals. Reads the concept events and every older provider-named one.
 */
export function reduceChatGoalEvent(event: AgentChatEvent): ChatGoal | null | undefined {
  switch (event.type) {
    case "goal_updated":
      return chatGoalIsLive(event.goal) ? event.goal : null;
    case "goal_cleared":
    case "codex_goal_cleared":
    case "claude_goal_cleared":
      return null;
    case "codex_goal_updated":
      return chatGoalFromCodexGoal(event.goal);
    case "claude_goal_updated":
      return chatGoalFromClaudeGoal(event.goal);
    default:
      return undefined;
  }
}

/** The goal a chat's snapshot carries: the concept record, else an older provider-named one. */
export function chatGoalFromSnapshot(snapshot: {
  chatGoal?: ChatGoal | null;
  codexGoal?: CodexThreadGoal | null;
  claudeGoal?: ClaudeActiveGoal | null;
} | null | undefined): ChatGoal | null {
  if (!snapshot) return null;
  if (snapshot.chatGoal !== undefined) return chatGoalIsLive(snapshot.chatGoal) ? snapshot.chatGoal : null;
  return chatGoalFromCodexGoal(snapshot.codexGoal) ?? chatGoalFromClaudeGoal(snapshot.claudeGoal);
}

/**
 * The chat's current goal: the latest goal event wins, else the snapshot (a
 * transcript page that holds no goal event says nothing about the goal).
 */
export function chatGoalFromEvents(
  events: ReadonlyArray<{ event: AgentChatEvent }>,
  snapshot: Parameters<typeof chatGoalFromSnapshot>[0],
): ChatGoal | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const next = reduceChatGoalEvent(events[index]!.event);
    if (next !== undefined) return next;
  }
  return chatGoalFromSnapshot(snapshot);
}

/**
 * A `/goal` message, in the forms the command-driven providers share:
 * `/goal <objective>`, `/goal pause|resume|clear`, and a bare `/goal` (or
 * `/goal status`) that only shows it.
 */
export type GoalCommand =
  | { kind: "show" }
  | { kind: "clear" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "set"; objective: string };

export function parseGoalCommand(text: string): GoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const argument = (match[1] ?? "").trim();
  if (!argument || /^(?:show|status)$/i.test(argument)) return { kind: "show" };
  if (/^(?:clear|stop|off|reset|none|cancel)$/i.test(argument)) return { kind: "clear" };
  if (/^pause$/i.test(argument)) return { kind: "pause" };
  if (/^resume$/i.test(argument)) return { kind: "resume" };
  return { kind: "set", objective: argument };
}

/** The `/goal …` text that asks a command-driven provider for `op`. */
export function goalCommandText(op: ChatGoalOp, objective?: string | null): string {
  switch (op) {
    case "set":
    case "edit":
      return `/goal ${normalizeGoalObjective(objective)}`;
    case "pause":
      return "/goal pause";
    case "resume":
      return "/goal resume";
    case "clear":
      return "/goal clear";
  }
}

/**
 * The prompt that asks a provider whose model owns the goal (profile
 * `goals.askModel`: Cursor's `create_goal` / `update_goal` tools) for `op`.
 * The model makes the change; the provider's goal read reports it back.
 */
export function goalRequestPrompt(op: ChatGoalOp, objective?: string | null): string {
  const text = normalizeGoalObjective(objective);
  switch (op) {
    case "set":
      return `Set this as the goal of this chat with your create_goal tool, then work toward it until it is reached:\n\n${text}`;
    case "edit":
      return "Replace the goal of this chat: mark the current goal CLEARED with your update_goal tool, then create the new "
        + `goal with your create_goal tool and work toward it until it is reached:\n\n${text}`;
    case "pause":
      return "Pause the goal of this chat: set its status to PAUSED with your update_goal tool, then stop working on it.";
    case "resume":
      return "Resume the goal of this chat: set its status to ACTIVE with your update_goal tool, then keep working toward it.";
    case "clear":
      return "Drop the goal of this chat: set its status to CLEARED with your update_goal tool, then stop working on it.";
  }
}

/** One line, trimmed: what every engine is sent as an objective. */
export function normalizeGoalObjective(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/**
 * What a `/goal` message asks Claude for. DAEX reads the command it sends
 * because Claude's CLI does not always report the goal back. Claude has no
 * pause, so `pause` is a condition there.
 */
export type ClaudeGoalCommand =
  | { kind: "show" }
  | { kind: "clear" }
  | { kind: "set"; condition: string };

export function parseClaudeGoalCommand(text: string): ClaudeGoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const argument = (match[1] ?? "").trim();
  if (!argument) return { kind: "show" };
  if (/^(?:clear|stop|off|reset|none|cancel)$/i.test(argument)) return { kind: "clear" };
  return { kind: "set", condition: argument };
}

/** `system_notice.status` when a chat's goal ends: the phone alert keys on it. */
export const GOAL_REACHED_NOTICE_STATUS = "goal_reached";
export const GOAL_BLOCKED_NOTICE_STATUS = "goal_blocked";
