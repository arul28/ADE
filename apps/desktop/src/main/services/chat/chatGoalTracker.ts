import {
  chatGoalFromOpenCodeGoal,
  chatGoalIsLive,
  chatGoalStatusFromProvider,
  parseGoalCommand,
  type ChatGoal,
  type ChatGoalOp,
} from "../../../shared/chatGoals";
import { chatProfileFor } from "../../../shared/providerCapabilities";
import { BRAND } from "../../../shared/brand";
import { isAcpChatProvider, type AgentChatEvent, type AgentChatProvider } from "../../../shared/types";
import type { Logger } from "../logging/logger";
import type { OpenCodeSessionHandle } from "../opencode/openCodeSession";
import { OPENCODE_GOAL_RPC_ID } from "../pty/cliTurnSignals";
import { acpDialectFor, type AcpGoalReading, type AcpRuntimeState } from "./acpHost";
import { antigravityGoalOutcome } from "./acpHost/acpDialects/antigravity";
import { claudeSetGoalCondition } from "./claudeMachineLaunch";
import type { CursorSdkGoalReading } from "./cursorSdkProtocol";

/**
 * DAEX's own goal record (`session.chatGoal`) for the providers that keep no
 * goal record of their own: Muse, OpenCode, Cursor's SDK and the ACP agents.
 * Codex, Claude and Copilot keep their own records (`codexGoal`, `claudeGoal`)
 * and events; readers fold all of them (`shared/chatGoals.ts`). The chat
 * service owns the chat, its events and its saved state, and hands those in.
 */

/** What the tracker reads and writes on a chat. */
export type GoalTrackedChat = {
  session: { id: string; provider: AgentChatProvider; chatGoal?: ChatGoal | null };
  closed: boolean;
  runtime: unknown;
  goalPromptPending?: ChatGoalOp | null;
  antigravityGoalOutcome?: { turnId: string | undefined; outcome: "reached" | "cancelled" } | null;
  recentConversationEntries: ReadonlyArray<{ role: "user" | "assistant"; text: string; turnId?: string }>;
};

type AcpGoalRuntime = Pick<AcpRuntimeState, "dialect" | "session" | "activeTurnId">;
type OpenCodeGoalRuntime = { handle: OpenCodeSessionHandle; activeTurnId: string | null };

export type ChatGoalTrackerDeps<TChat extends GoalTrackedChat> = {
  logger: Pick<Logger, "debug">;
  emitChatEvent: (chat: TChat, event: AgentChatEvent) => void;
  persistChatState: (chat: TChat) => unknown;
  /** The "Goal reached" / "Goal blocked" notice and the person's alert. */
  reportGoalEnded: (chat: TChat, objective: string | null | undefined, outcome: "reached" | "blocked") => void;
  /** Claude's own goal record (`claudeGoal`), for a goal its model set itself. */
  applyClaudeActiveGoal: (chat: TChat, value: unknown) => void;
};

export function createChatGoalTracker<TChat extends GoalTrackedChat>(deps: ChatGoalTrackerDeps<TChat>) {
  const { logger, emitChatEvent, persistChatState, reportGoalEnded } = deps;

  /**
   * The goal record of a provider with no goal record of its own (Muse,
   * OpenCode, the ACP agents): keep it on the session, write the concept
   * event, and tell the person when it reaches or blocks. `null` clears it.
   */
  const applyChatGoal = (
    managed: TChat,
    goal: ChatGoal | null,
    turnId?: string,
  ): void => {
    const previous = chatGoalIsLive(managed.session.chatGoal) ? managed.session.chatGoal : null;
    const next = chatGoalIsLive(goal) ? goal : null;
    const resolvedTurnId = turnId ? { turnId } : {};
    if (!next) {
      if (!previous) return;
      managed.session.chatGoal = null;
      emitChatEvent(managed, { type: "goal_cleared", ...resolvedTurnId });
      persistChatState(managed);
      return;
    }
    const comparable = (value: ChatGoal) => JSON.stringify({ ...value, updatedAt: 0 });
    if (previous && comparable(previous) === comparable(next)) return;
    // The end is said once: the notice (which also alerts the phone), not a
    // chip beside it.
    const announced = Boolean(previous && previous.status !== next.status && (next.status === "reached" || next.status === "blocked"));
    if (announced && (next.status === "reached" || next.status === "blocked")) {
      reportGoalEnded(managed, next.objective, next.status);
    }
    managed.session.chatGoal = next;
    emitChatEvent(managed, { type: "goal_updated", goal: next, ...resolvedTurnId, ...(announced ? { announced: true } : {}) });
    persistChatState(managed);
  };

  /**
   * Read an ACP chat's goal back from its agent (`AcpDialect.goalStatus`:
   * Qwen's `goal/get`, Devin's `_cognition.ai/goal/get`) and put the agent's
   * status on the card. Runs on the agent's "goal changed" notification and
   * after a turn while a goal is live; never on a timer. An answer the dialect
   * cannot read, or a failed read, leaves the record as it is.
   */
  const refreshAcpGoal = async (managed: TChat, runtime: AcpGoalRuntime): Promise<void> => {
    const reader = runtime.dialect.goalStatus;
    if (!reader || managed.closed || managed.runtime !== runtime) return;
    let reading: AcpGoalReading | undefined;
    try {
      reading = reader.read(await runtime.session.connection.request(
        reader.method,
        reader.params({ sessionId: runtime.session.sessionId }),
        { timeoutMs: 10_000 },
      ));
    } catch (error) {
      logger.debug("agent_chat.acp_goal_read_failed", {
        sessionId: managed.session.id,
        provider: runtime.dialect.providerId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (reading === undefined || managed.closed || managed.runtime !== runtime) return;
    const turnId = runtime.activeTurnId ?? undefined;
    if (reading === null) {
      applyChatGoal(managed, null, turnId);
      return;
    }
    const status = chatGoalStatusFromProvider(reading.status);
    if (status === "cleared") {
      applyChatGoal(managed, null, turnId);
      return;
    }
    const word = reading.status.trim();
    applyChatGoal(managed, {
      objective: reading.objective,
      status,
      updatedAt: reading.updatedAtMs ?? Date.now(),
      statusReported: true,
      ...(reading.lastReason ? { lastReason: reading.lastReason } : {}),
      ...(word && word.toLowerCase() !== status && !(status === "reached" && /^complete$/i.test(word)) ? { providerStatus: word } : {}),
    }, turnId);
  };

  /**
   * An OpenCode chat's goal as its goal plugin holds it (OpenCode 2.4,
   * `opencode.goal`): from its `rpc.opencode.goal.changed` event, or from a
   * `get` after a gap. OpenCode keeps a finished goal until it is cleared, so a
   * read shows a reached goal only while DAEX still has that goal on record;
   * `applyChatGoal` says "Goal reached" once, on the change.
   */
  const applyOpenCodeGoal = (
    managed: TChat,
    runtime: OpenCodeGoalRuntime,
    goal: unknown,
    source: "event" | "read",
  ): void => {
    if (managed.closed || managed.runtime !== runtime) return;
    const next = chatGoalFromOpenCodeGoal(goal);
    if (next === undefined) return;
    if (next?.status === "reached" && source === "read") {
      const current = chatGoalIsLive(managed.session.chatGoal) ? managed.session.chatGoal : null;
      if (!current || current.objective !== next.objective) return;
    }
    applyChatGoal(managed, next, runtime.activeTurnId ?? undefined);
  };

  /**
   * One `opencode.goal` `get` for the chat's session: when a resumed chat
   * starts and after a gap in the event stream, never on a timer. A server
   * without the plugin answers with an error, which leaves the record alone.
   */
  const readOpenCodeGoal = async (managed: TChat, runtime: OpenCodeGoalRuntime): Promise<void> => {
    try {
      const answer = await runtime.handle.client.rpc.call({
        rpcID: OPENCODE_GOAL_RPC_ID,
        method: "get",
        input: { sessionID: runtime.handle.sessionId },
        location: { directory: runtime.handle.directory },
      });
      applyOpenCodeGoal(managed, runtime, answer?.output ?? null, "read");
    } catch (error) {
      logger.debug("agent_chat.opencode_goal_read_failed", {
        sessionId: managed.session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * A local Cursor run ended: put the goal its model holds
   * (`CursorSdkGoalReading`, read from the agent's checkpoint) on the card.
   * Cursor keeps a finished goal in its state, so a reached goal shows only
   * while DAEX still has one on record or just asked for one. No goal after
   * DAEX asked for one means Cursor's goal tools are off for the account
   * (server gate `agent_goal_continuation`): the record stays "sent", and the
   * chat says so once.
   */
  const applyCursorSdkGoal = (managed: TChat, reading: CursorSdkGoalReading | null): void => {
    const pending = managed.goalPromptPending ?? null;
    managed.goalPromptPending = null;
    const current = chatGoalIsLive(managed.session.chatGoal) ? managed.session.chatGoal : null;
    const live = reading && reading.status !== "cleared" ? reading : null;
    if (live && (live.status !== "complete" || current || pending === "set" || pending === "edit")) {
      const seconds = live.activeDurationMs != null && live.activeDurationMs > 0 ? live.activeDurationMs / 1000 : null;
      applyChatGoal(managed, {
        objective: live.objective,
        status: chatGoalStatusFromProvider(live.status === "unspecified" ? "active" : live.status),
        updatedAt: Date.now(),
        statusReported: true,
        ...(seconds != null ? { timeUsedSeconds: seconds } : {}),
      });
      return;
    }
    if (!current) return;
    if (current.statusReported || pending === "clear") {
      applyChatGoal(managed, null);
      return;
    }
    if (pending === "set" || pending === "edit") {
      emitChatEvent(managed, {
        type: "system_notice",
        noticeKind: "info",
        message:
          `Cursor didn't create a goal for this chat. Its goal tools are on only where Cursor turns on goals `
          + `(\`agent_goal_continuation\`) for the account, so ${BRAND.NAME} shows this goal as sent, and Cursor `
          + "won't keep working on it after a turn.",
      });
    }
  };

  /**
   * agy ends a `/goal` by writing `<!-- GOAL_COMPLETE -->` or
   * `<!-- GOAL_CANCELLED -->` in its reply (`antigravityGoalOutcome`), so the
   * turn's reply text is agy's goal status: reached, or dropped. A turn
   * without either leaves the goal as DAEX recorded it.
   */
  const settleAntigravityGoalOnTurnEnd = (managed: TChat, turnId: string | undefined): void => {
    if (managed.session.provider !== "antigravity") return;
    // The markers never reach the reply text (`emitChatEvent` takes them out
    // as they stream); what they said is kept for this turn's end.
    const marked = managed.antigravityGoalOutcome;
    managed.antigravityGoalOutcome = null;
    const current = chatGoalIsLive(managed.session.chatGoal) ? managed.session.chatGoal : null;
    if (!current || current.status === "reached") return;
    const entries = managed.recentConversationEntries;
    const lastUser = entries.map((entry) => entry.role).lastIndexOf("user");
    const reply = entries
      .filter((entry, index) => entry.role === "assistant" && (turnId ? entry.turnId === turnId : index > lastUser))
      .map((entry) => entry.text)
      .join("\n");
    const outcome = marked && (!turnId || !marked.turnId || marked.turnId === turnId)
      ? marked.outcome
      : antigravityGoalOutcome(reply);
    if (outcome === "reached") {
      applyChatGoal(managed, { ...current, status: "reached", statusReported: true, updatedAt: Date.now() }, turnId);
    } else if (outcome === "cancelled") {
      applyChatGoal(managed, null, turnId);
    }
  };

  /**
   * A provider that reports no goal status (its profile's goals row says
   * `status: "sent"`: the ACP agents) runs the `/goal ...`
   * message it is sent, so that message is DAEX's record of the goal. Typed
   * in the composer or sent by the goal card, it is the same message.
   */
  const noteSentGoalCommand = (managed: TChat, text: string, turnId?: string): void => {
    const provider = managed.session.provider;
    const goals = chatProfileFor(provider).goals;
    // An ACP agent that reports its status when asked (`AcpDialect.goalStatus`)
    // also starts from the command DAEX sent; `refreshAcpGoal` then refines it.
    const readsBack = isAcpChatProvider(provider) && Boolean(acpDialectFor(provider).goalStatus);
    if (goals.level === "none" || (goals.status !== "sent" && !readsBack)) return;
    const command = parseGoalCommand(text);
    if (!command || command.kind === "show") return;
    if (command.kind === "clear") {
      applyChatGoal(managed, null, turnId);
      return;
    }
    const current = chatGoalIsLive(managed.session.chatGoal) ? managed.session.chatGoal : null;
    if (command.kind === "pause" || command.kind === "resume") {
      if (current) applyChatGoal(managed, { ...current, status: command.kind === "pause" ? "paused" : "active", updatedAt: Date.now() }, turnId);
      return;
    }
    applyChatGoal(managed, { objective: command.objective, status: "active", updatedAt: Date.now(), statusReported: false }, turnId);
  };

  /** A goal Claude's model set itself (SetGoal, set directly): the goal card shows it. */
  const noteClaudeModelSetGoal = (managed: TChat, toolInput: unknown, toolResponse: unknown): void => {
    if (managed.session.provider !== "claude") return;
    const condition = claudeSetGoalCondition(toolInput, toolResponse);
    if (!condition) return;
    deps.applyClaudeActiveGoal(managed, { condition, iterations: 0, set_at: Date.now(), tokens_at_start: 0 });
  };

  return {
    applyChatGoal,
    refreshAcpGoal,
    applyOpenCodeGoal,
    readOpenCodeGoal,
    applyCursorSdkGoal,
    settleAntigravityGoalOnTurnEnd,
    noteSentGoalCommand,
    noteClaudeModelSetGoal,
  };
}
