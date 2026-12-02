/**
 * A message sent into a running ACP turn (`dialect.midTurnMessage`), in the
 * agent's own style:
 *
 * - `prompt` (agy, Devin): a concurrent `session/prompt`. The turn then ends
 *   only once every such prompt has answered (`followSteers`): agy answers the
 *   running prompt `end_turn` the moment a steer arrives and carries the rest
 *   of the turn on the steer's prompt (agy 1.5.20, checked live 2026-12-02),
 *   and Devin settles both with the turn, so waiting costs it nothing.
 * - `ext` (Grok): a vendor request that interjects.
 * - `drain` (Qwen): held until the agent asks for it at a safe point; one it
 *   never asks for goes back to the caller when the turn ends.
 *
 * The session owns the turn; this module reads its phase through `turn`.
 */
import type { Logger } from "../../logging/logger";
import { getErrorMessage } from "../../shared/utils";
import { AcpRpcError, type AcpConnection } from "./acpConnection";
import type { AcpDialect } from "./acpHostTypes";
import { ACP_METHOD, type AcpContentBlock, type AcpPromptResponse } from "./acpProtocolTypes";

export type AcpMidTurnArgs = {
  /** The message as text: what an `ext`-style send carries. */
  text: string;
  /** The message as prompt blocks (attachments included): what a `prompt`-style send carries. */
  blocks: AcpContentBlock[];
  /** True when the message carries attachments an `ext`-style send cannot. */
  hasAttachments: boolean;
  onLateRefusal?: (reason: string) => void;
  /**
   * A `drain`-style message the agent never asked for before a Stop ended the
   * turn. It reached no one: the caller re-stages it or reports it dropped.
   * Never runs for a `prompt` or `ext` send, which the agent already received.
   */
  onDropped?: () => void;
};

export type AcpMidTurnResult = { delivered: true } | { delivered: false; reason: string };

export type AcpMidTurnDelivery = {
  /** True when a message sent now could join the running turn. */
  readonly available: boolean;
  send(args: AcpMidTurnArgs): Promise<AcpMidTurnResult>;
  /** Wait out every `prompt`-style message sent into the turn; the last answer is the turn's. */
  followSteers(first: AcpPromptResponse): Promise<AcpPromptResponse>;
  /** A turn starts: nothing owed from an earlier one carries over. */
  beginTurn(): void;
  /** The turn ended: drop what is owed and hand undrained messages back. */
  endTurn(): void;
  /** The session closes: its held messages go with it. */
  close(): void;
  /** Remove the drain request handler. */
  dispose(): void;
};

export function createAcpMidTurnDelivery(args: {
  dialect: AcpDialect;
  connection: AcpConnection;
  logger?: Logger | null;
  sessionId: () => string;
  /** Send a `session/prompt` on the session, with the session's prompt timeout. */
  sendPrompt: (blocks: AcpContentBlock[]) => Promise<AcpPromptResponse>;
  turn: {
    /** The turn's prompt is out with no answer yet. */
    prompting: () => boolean;
    cancelRequested: () => boolean;
    closed: () => boolean;
  };
}): AcpMidTurnDelivery {
  const { dialect, connection, turn } = args;
  const midTurn = dialect.midTurnMessage;
  /** Set once the agent refused a mid-turn message on this session. */
  let refused = false;
  const offered = (): boolean => Boolean(
    midTurn && !refused && midTurn.advertised(connection.initializeResult ?? null),
  );

  /** Answers still owed for `prompt`-style sends, oldest first. A refused one resolves null. */
  let steerAnswers: Array<Promise<AcpPromptResponse | null>> = [];

  /** Messages held for an agent that asks for them itself (`style: "drain"`), oldest first. */
  let drainWaiting: Array<{
    text: string;
    blocks: AcpContentBlock[];
    onLateRefusal?: (reason: string) => void;
    onDropped?: () => void;
  }> = [];

  /** The turn ended with messages the agent never asked for: hand them back to be sent after it. */
  const returnUndrained = (): void => {
    const left = drainWaiting;
    drainWaiting = [];
    // A closing session takes its messages with it.
    if (turn.closed()) return;
    // A Stop ends the turn the message was meant for, but unlike a
    // `prompt`-style send the agent never read it: the caller decides.
    if (turn.cancelRequested()) {
      for (const message of left) message.onDropped?.();
      return;
    }
    for (const message of left) message.onLateRefusal?.(`The turn ended before ${dialect.displayName} took the message.`);
  };

  // An agent that pulls mid-turn messages asks at each safe point of its turn
  // (Qwen's `craft/drainMidTurnQueue`, which it stops asking for after a
  // -32601). It gets what waits, and an empty list outside a running turn.
  const drain = midTurn?.style === "drain" ? midTurn : null;
  const unsubscribeDrain = drain
    ? connection.onRequest(
      drain.method,
      async () => {
        if (!turn.prompting() || turn.cancelRequested() || !drainWaiting.length) return drain.answer([]);
        const taken = drainWaiting;
        drainWaiting = [];
        return drain.answer(taken.map(({ text, blocks }) => ({ text, blocks })));
      },
      {
        matches: (params) => {
          if (!params || typeof params !== "object" || Array.isArray(params)) return false;
          const requestSessionId = (params as { sessionId?: unknown }).sessionId;
          return typeof requestSessionId === "string" && requestSessionId === args.sessionId();
        },
      },
    )
    : null;

  return {
    get available() {
      return offered() && turn.prompting() && !turn.cancelRequested();
    },

    send: async ({ text, blocks, hasAttachments, onLateRefusal, onDropped }) => {
      if (!midTurn || !offered()) {
        return { delivered: false, reason: `${dialect.displayName} does not take a message into the running turn.` };
      }
      // Only while the turn's prompt is out: once the agent has answered, a
      // second prompt would start a turn DAEX is not following.
      if (!turn.prompting() || turn.cancelRequested()) {
        return { delivered: false, reason: "The turn is ending." };
      }
      if (midTurn.style === "drain") {
        // Held until the agent asks; one it never asks for goes back at the turn's end.
        drainWaiting.push({
          text,
          blocks,
          ...(onLateRefusal ? { onLateRefusal } : {}),
          ...(onDropped ? { onDropped } : {}),
        });
        if (midTurn.sendNowMethod) {
          // Ask it to come for the message now. Best-effort: on a refusal the
          // message still waits for the next safe point.
          void connection.request(midTurn.sendNowMethod, { sessionId: args.sessionId() }, { timeoutMs: 10_000 }).catch((error: unknown) => {
            args.logger?.warn("agent_chat.acp_mid_turn_send_now_failed", {
              provider: dialect.providerId,
              method: midTurn.sendNowMethod,
              error: getErrorMessage(error),
            });
          });
        }
        return { delivered: true };
      }
      if (midTurn.style === "ext") {
        if (hasAttachments) return { delivered: false, reason: "Attachments can't join the running turn." };
        try {
          await connection.request(midTurn.method, midTurn.params({ sessionId: args.sessionId(), text }), { timeoutMs: 10_000 });
          return { delivered: true };
        } catch (error) {
          if (error instanceof AcpRpcError && error.isMethodNotFound) refused = true;
          args.logger?.warn("agent_chat.acp_mid_turn_refused", {
            provider: dialect.providerId,
            method: midTurn.method,
            error: getErrorMessage(error),
          });
          return { delivered: false, reason: getErrorMessage(error) };
        }
      }
      // A concurrent `session/prompt`: the agent folds it into the running
      // turn, and the turn now ends when this answers (`followSteers`). Not
      // awaited; written now, so a refusal the agent sends later is the only
      // failure left.
      steerAnswers.push(args.sendPrompt(blocks).catch((error: unknown) => {
        // A Stop ends the turn the message joined; nothing to restage.
        if (turn.cancelRequested()) return null;
        if (error instanceof AcpRpcError) refused = true;
        args.logger?.warn("agent_chat.acp_mid_turn_refused", {
          provider: dialect.providerId,
          method: ACP_METHOD.sessionPrompt,
          error: getErrorMessage(error),
        });
        onLateRefusal?.(getErrorMessage(error));
        return null;
      }));
      return { delivered: true };
    },

    followSteers: async (first) => {
      let response = first;
      while (steerAnswers.length) {
        const steered = await steerAnswers.shift()!;
        if (!steered) continue;
        // agy's superseded answer carries no usage and the steer's carries the
        // whole turn's, so the last report wins rather than adding up.
        response = { ...steered, usage: steered.usage ?? response.usage };
      }
      return response;
    },

    beginTurn: () => {
      steerAnswers = [];
    },

    endTurn: () => {
      steerAnswers = [];
      returnUndrained();
    },

    close: () => {
      drainWaiting = [];
    },

    dispose: () => {
      unsubscribeDrain?.();
    },
  };
}
