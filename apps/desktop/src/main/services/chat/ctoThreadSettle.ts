import {
  getMachineProviderInstanceStore,
} from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import type { Logger } from "../logging/logger";
import { isPersonAuthoredUserMessage } from "./crossMachineHandoffSource";
import type {
  AgentChatEvent,
  AgentChatEventEnvelope,
  AgentChatLastTurnFailure,
  AgentChatSendArgs,
  AgentChatSession,
  AgentChatSwitchAccountArgs,
  AgentChatSwitchAccountResult,
} from "../../../shared/types/chat";
import type { CtoRefreshContextResult } from "../../../shared/types/cto";
import {
  defaultProviderInstanceId,
  isProviderInstanceProvider,
  type ProviderInstanceProvider,
} from "../../../shared/types/providerInstances";

/** Why the CTO gets a fresh provider thread. */
export type CtoProviderThreadRefreshReason = "occupancy" | "compaction" | "overflow" | "manual" | "cold_cache";

/**
 * Occupancy, in percent of the model's window, at which the CTO's provider
 * thread is replaced after a settled turn. Low on purpose: the CTO's turns are
 * short and its memory is injected, so a small thread is fast and cheap, and a
 * fresh one loses nothing the notes and the conversation tail do not carry.
 */
const CTO_REFRESH_OCCUPANCY_PCT = 55;

/** A failed CTO message ADE sends once more, as the person wrote it. */
export type CtoResendMessage = Pick<AgentChatSendArgs, "text" | "displayText" | "attachments" | "contextAttachments" | "metadata">;

/** See ManagedChatSession.ctoPendingSettledAction. */
export type CtoPendingSettledAction = {
  kind: "overflow";
  message: CtoResendMessage | null;
  /** `lastUserMessageSequence` when stored: a newer user message supersedes the resend. */
  userMessageSequence: number;
};

/** The parts of a chat-service session the CTO's settled-turn work reads and writes. */
export type CtoSettleSession = {
  session: AgentChatSession;
  closed: boolean;
  deleted: boolean;
  lastTurnFailure: AgentChatLastTurnFailure | null;
  lastUserMessageSequence?: number;
  ctoRefreshPending?: CtoProviderThreadRefreshReason | null;
  ctoAccountApplied?: string;
  ctoPendingSettledAction?: CtoPendingSettledAction | null;
  ctoMidTaskReplies?: { granted: number; posted: number } | null;
};

export type CtoThreadSettleDeps<M extends CtoSettleSession> = {
  logger: Logger;
  /** True while anything runs on the CTO's provider thread (see agentChatService). */
  ctoThreadIsBusy: (managed: M) => boolean;
  refreshCtoProviderThread: (
    managed: M,
    reason: CtoProviderThreadRefreshReason,
    options?: { notice?: boolean },
  ) => CtoRefreshContextResult;
  persistChatState: (managed: M) => unknown;
  readRecentTranscriptEnvelopes: (managed: M) => AgentChatEventEnvelope[];
  switchAccount: (args: AgentChatSwitchAccountArgs) => Promise<AgentChatSwitchAccountResult>;
  sendMessage: (args: AgentChatSendArgs) => Promise<unknown>;
};

/**
 * The CTO's thread housekeeping: the account picked in Settings, and the work
 * that waits for a turn to be over (an overflow's fresh thread and resend, a
 * refresh that is owed or due). Backup models at a usage limit are the CTO
 * chat's fallback chain (`chatFallbackChainEngine.ts`), as on any chat.
 */
export function createCtoThreadSettle<M extends CtoSettleSession>(deps: CtoThreadSettleDeps<M>) {
  const {
    logger,
    ctoThreadIsBusy,
    refreshCtoProviderThread,
    persistChatState,
    readRecentTranscriptEnvelopes,
    switchAccount,
    sendMessage,
  } = deps;

  /**
   * Settled-turn work waits for the turn to be fully over: `done` is committed
   * a moment before the session reads idle, and a refresh must never tear
   * down a runtime still finishing a turn. Bounded; past it the work is kept
   * whole on `ctoPendingSettledAction` (see `deferCtoSettledAction`).
   */
  const whenCtoThreadIdle = async (managed: M): Promise<boolean> => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (managed.closed || managed.deleted) return false;
      if (!ctoThreadIsBusy(managed)) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return !ctoThreadIsBusy(managed);
  };

  /**
   * The message of the turn that just failed, when the person wrote it. A
   * scheduled wake, a child report or ADE's own prompt is never re-sent: its
   * delivery metadata belongs to the turn that failed. A mid-task message is
   * re-sent as the person typed it, never as the quick-reply wrapper.
   */
  const readCtoFailedPersonMessage = (
    managed: M,
    failedTurnId: string | null,
  ): CtoResendMessage | null => {
    const userMessages = readRecentTranscriptEnvelopes(managed)
      .map((envelope) => envelope.event)
      .filter((event): event is Extract<AgentChatEvent, { type: "user_message" }> => event.type === "user_message");
    const last = userMessages.at(-1);
    if (!last || !last.text.trim()) return null;
    if (failedTurnId && last.turnId && last.turnId !== failedTurnId) return null;
    if (!isPersonAuthoredUserMessage(last.metadata)) return null;
    // DAEX's own resend that overflowed again is not sent once more: each
    // message is re-sent at most once (by the message, not its words).
    if (last.metadata?.ctoResend) return null;
    const shown = last.displayText?.trim() || null;
    const text = last.metadata?.ctoMidTask === true && shown ? shown : last.text.trim();
    const { ctoMidTask: _midTask, ctoResend: _resend, ...metadata } = last.metadata ?? {};
    return {
      text,
      ...(shown && shown !== text ? { displayText: shown } : {}),
      ...(last.attachments?.length ? { attachments: last.attachments } : {}),
      ...(last.contextAttachments?.length ? { contextAttachments: last.contextAttachments } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    };
  };

  /**
   * After an overflow: a fresh thread, then the person's failed message once
   * more, marked as ADE's resend (`metadata.ctoResend`), with its words,
   * display text, attachments and metadata as they were. Each message is
   * re-sent at most once for an overflow.
   */
  const refreshAndResend = async (managed: M, message: CtoResendMessage | null, stillCurrent = true): Promise<CtoRefreshContextResult> => {
    const result = refreshCtoProviderThread(managed, "overflow");
    if (result.refreshed && stillCurrent && message) {
      await sendMessage({
        sessionId: managed.session.id,
        ...message,
        metadata: { ...(message.metadata ?? {}), ctoResend: { reason: "overflow" } },
      });
    }
    return result;
  };

  /** The account a CTO choice names; none named is the machine's default account for that provider. */
  const ctoWantedAccountId = (provider: ProviderInstanceProvider, instanceId: string | null | undefined): string => {
    const named = instanceId?.trim();
    if (named) return named;
    try {
      return getMachineProviderInstanceStore().resolve(provider, undefined).instance.id;
    } catch {
      return defaultProviderInstanceId(provider);
    }
  };

  /**
   * Move the CTO thread to the account picked in Settings (null: the
   * provider's default), keeping the thread. Applied once per change of the
   * pick (ctoAccountApplied), so a usage-limit move to another account is
   * not undone by the next ensure.
   */
  const applyCtoAccountChoice = async (managed: M, instanceId: string | null | undefined): Promise<void> => {
    const wanted = instanceId?.trim() ?? "";
    if (wanted === (managed.ctoAccountApplied ?? "")) return;
    const provider = managed.session.provider;
    if (!isProviderInstanceProvider(provider)) {
      managed.ctoAccountApplied = wanted;
      persistChatState(managed);
      return;
    }
    const result = await switchAccount({
      sessionId: managed.session.id,
      instanceId: ctoWantedAccountId(provider, wanted),
    }).catch((error): AgentChatSwitchAccountResult => ({
      ok: false,
      reason: "failed",
      message: error instanceof Error ? error.message : String(error),
    }));
    if (!result.ok) {
      logger.warn("agent_chat.cto_account_apply_failed", { sessionId: managed.session.id, instanceId: wanted, reason: result.reason });
      return;
    }
    managed.ctoAccountApplied = wanted;
    persistChatState(managed);
  };

  /**
   * Run an overflow the thread was too busy for. A newer user message means
   * the conversation moved on: the overflow still gets its fresh thread, but
   * no old message is sent again. Returns what the refresh did, or null with nothing pending.
   */
  const runCtoPendingSettledAction = async (managed: M): Promise<CtoRefreshContextResult | null> => {
    const pending = managed.ctoPendingSettledAction;
    if (!pending) return null;
    managed.ctoPendingSettledAction = null;
    const stillCurrent = (managed.lastUserMessageSequence ?? 0) === pending.userMessageSequence;
    const result = await refreshAndResend(managed, pending.message, stillCurrent);
    // A refusal that can pass (busy, a refresh already running, a write that
    // failed) keeps the action, whichever path ran it: the deferred timer
    // (within its bound) or the next settled turn tries again.
    if (!result.refreshed && result.retryable && managed.ctoPendingSettledAction === null
      && !managed.closed && !managed.deleted) {
      managed.ctoPendingSettledAction = pending;
      persistChatState(managed);
    }
    return result;
  };

  /**
   * The thread stayed busy past the settle wait: keep the whole action (the
   * resend, not only the refresh) and try again every few seconds for two
   * minutes; the next settled turn runs it too, whichever comes first.
   */
  const deferCtoSettledAction = (managed: M, action: CtoPendingSettledAction): void => {
    managed.ctoPendingSettledAction = action;
    let attempts = 0;
    const retry = (): void => {
      attempts += 1;
      void (async () => {
        if (managed.ctoPendingSettledAction !== action || managed.closed || managed.deleted) return;
        if (ctoThreadIsBusy(managed)) {
          if (attempts < 24) setTimeout(retry, 5_000).unref?.();
          return;
        }
        await runCtoPendingSettledAction(managed);
        // Kept after a refusal that can pass: try again, within the same bound.
        if (managed.ctoPendingSettledAction === action && attempts < 24) setTimeout(retry, 5_000).unref?.();
      })().catch((error) => {
        logger.warn("agent_chat.cto_turn_settled_action_failed", {
          sessionId: managed.session.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    };
    setTimeout(retry, 5_000).unref?.();
  };

  /**
   * What the CTO does when one of its turns settles, called from the `done`
   * commit (the one place every provider agrees a turn is over):
   * - overflow: a fresh thread, then the failed message once more;
   * - an overflow an earlier turn could not run because the thread stayed busy;
   * - otherwise a refresh that is owed (a compaction, a manual request) or
   *   due (the thread is past `CTO_REFRESH_OCCUPANCY_PCT`).
   * A person's Stop is not a failure and triggers nothing but an owed refresh.
   * A usage limit is the fallback chain's, as on any chat.
   */
  const onCtoTurnSettled = (
    managed: M,
    done: Extract<AgentChatEvent, { type: "done" }>,
    input: { occupancyPct: number | null },
  ): void => {
    // Quick replies belong to the turn that got the mid-task message.
    managed.ctoMidTaskReplies = null;
    const thisTurnOverflowed = done.status === "failed"
      && managed.lastTurnFailure?.kind === "context_overflow"
      && (!done.turnId || managed.lastTurnFailure.turnId === done.turnId);
    const sessionId = managed.session.id;
    // A Stop is not a reason to refresh; only a turn that ran its course is.
    const dueForOccupancy = done.status === "completed"
      && input.occupancyPct != null
      && input.occupancyPct >= CTO_REFRESH_OCCUPANCY_PCT;
    if (
      !thisTurnOverflowed
      && !managed.ctoRefreshPending
      && !dueForOccupancy
      && !managed.ctoPendingSettledAction
    ) {
      return;
    }
    const failedTurnId = done.turnId ?? null;
    // Read before the wait: a message the person sends meanwhile is newer
    // than the overflow and must not be taken for it, nor sent again.
    const failedMessage = thisTurnOverflowed ? readCtoFailedPersonMessage(managed, failedTurnId) : null;
    const sequenceAtFailure = managed.lastUserMessageSequence ?? 0;
    void (async () => {
      if (!(await whenCtoThreadIdle(managed))) {
        if (thisTurnOverflowed) managed.ctoRefreshPending ??= "overflow";
        else if (dueForOccupancy) managed.ctoRefreshPending ??= "occupancy";
        if (thisTurnOverflowed) {
          deferCtoSettledAction(managed, {
            kind: "overflow",
            message: failedMessage,
            userMessageSequence: sequenceAtFailure,
          });
        }
        persistChatState(managed);
        return;
      }
      try {
        // This turn's own overflow supersedes one an earlier turn left behind.
        if (thisTurnOverflowed) managed.ctoPendingSettledAction = null;
        // Done, or kept for its own retry (which refreshes too): nothing more here.
        else if ((await runCtoPendingSettledAction(managed))?.refreshed || managed.ctoPendingSettledAction) return;
        if (thisTurnOverflowed) {
          const result = await refreshAndResend(managed, failedMessage, (managed.lastUserMessageSequence ?? 0) === sequenceAtFailure);
          // A refusal that can pass keeps the whole action (the resend too), as the busy path does.
          if (!result.refreshed && result.retryable && !managed.ctoPendingSettledAction && !managed.closed && !managed.deleted) {
            deferCtoSettledAction(managed, { kind: "overflow", message: failedMessage, userMessageSequence: sequenceAtFailure });
            persistChatState(managed);
          }
          return;
        }
        const reason = managed.ctoRefreshPending ?? (dueForOccupancy ? "occupancy" : null);
        if (reason) refreshCtoProviderThread(managed, reason);
      } catch (error) {
        logger.warn("agent_chat.cto_turn_settled_action_failed", {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  };

  return {
    applyCtoAccountChoice,
    onCtoTurnSettled,
  };
}
