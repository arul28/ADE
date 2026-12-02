import { isAutoResumeScheduledWork, isRestartResumeScheduleId } from "../../../../desktop/src/shared/chatAutoResume";
import type { AgentChatEventMetadata, AgentChatHostContinuationReason } from "../../../../desktop/src/shared/types/chat";

/**
 * What a chat's turn ends say about who started the turn, read from the
 * turn's first person-side message (`user_message` metadata). Pure: the hub
 * calls it once per message, a few field reads.
 *
 * - `person`: the person typed it (in DAEX, on the phone, by voice, a guest).
 * - `app`: an outside app sent it through DAEX MCP.
 * - `schedule`: a cron, a scheduled wake, a check-in, an automation run.
 * - `chat`: another chat or the CTO (a relay, a child's report, a wait it armed).
 * - `daex`: DAEX itself (recovery, a watch or a background job that ended).
 */
export const MCP_TURN_TRIGGERS = ["person", "app", "schedule", "chat", "daex"] as const;
export type McpTurnTrigger = (typeof MCP_TURN_TRIGGERS)[number];

/** Host continuations another chat caused; every other reason is DAEX's own, except the person's clicks below. */
const CHAT_CONTINUATIONS: ReadonlySet<AgentChatHostContinuationReason> = new Set<AgentChatHostContinuationReason>([
  "cto_child_report",
  "chat_wait",
  "subagent_question",
  "subagent_awaiting_user",
  "cto_stall_nudge",
  "cto_follow",
]);
/** Host continuations that carry the person's own click (Nudge, a plan decision, a card answer). */
const PERSON_CONTINUATIONS: ReadonlySet<AgentChatHostContinuationReason> = new Set<AgentChatHostContinuationReason>(["stall_nudge", "plan_followup", "card_answer"]);

const has = (value: unknown): boolean => Boolean(value) && typeof value === "object";

export function mcpTurnTriggerOf(metadata: AgentChatEventMetadata | null | undefined): McpTurnTrigger {
  if (!metadata) return "person";
  if (has(metadata.remoteMcp)) return "app";
  // The person's Resume now on a usage-limit pause.
  if (metadata.usageLimitResume === "manual") return "person";
  const wake = metadata.scheduledWake;
  if (wake && typeof wake === "object") {
    // The usage-limit resume and the resume after a restart are DAEX's own, not the person's schedule.
    const scheduleId = typeof wake.scheduleId === "string" ? wake.scheduleId : null;
    return isAutoResumeScheduledWork({ id: scheduleId }) || isRestartResumeScheduleId(scheduleId) ? "daex" : "schedule";
  }
  if (has(metadata.automationRun)) return "schedule";
  const reason = metadata.hostContinuation?.reason;
  if (reason) {
    if (CHAT_CONTINUATIONS.has(reason)) return "chat";
    if (PERSON_CONTINUATIONS.has(reason)) return "person";
    return "daex";
  }
  if (has(metadata.spawnCompletion) || has(metadata.agentRelay) || has(metadata.sentBy) || has(metadata.spawnDispatch) || has(metadata.sideChat)) {
    return "chat";
  }
  if (has(metadata.prWatchWake) || has(metadata.terminalWatchWake)) return "daex";
  return "person";
}

/**
 * The CTO's `noReply` tool, whatever namespace the provider wrapped it in
 * (`mcp__ade__noReply`, `ade.noReply`, `ade_cto/noReply`, `noReply`).
 */
export function isQuietEndingTool(toolName: unknown): boolean {
  return typeof toolName === "string" && /(?:^|__|[./:])noReply$/.test(toolName);
}
