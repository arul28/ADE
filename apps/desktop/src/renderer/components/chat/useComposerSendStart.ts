import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { AgentChatEventEnvelope } from "../../../shared/types";
import { machineCloudComputerAwake } from "../../state/cloudRestingRows";
import {
  clearChatSendStart,
  noteChatSendMessageShown,
  peekChatSendStart,
  subscribeChatSendStarts,
} from "./chatSendStarts";
import { chatSendStartPhase, composerSendStarting, type ChatSendQueuedMessage } from "./chatTurnState";

/**
 * A send this window made whose turn the transcript does not show yet (a
 * slow remote machine, an ADE Cloud computer waking for it): the composer and
 * the transcript show the turn as starting, not idle. Real turn state takes
 * over at the send's first turn mark (`chatSendStartPhase`); its failure, a
 * Stop or its time limit drops it. Only the composer and the transcript read
 * it: everything else (sponsored cards among them) keeps the real
 * `turnActive`.
 */
export function useComposerSendStart(args: {
  composerSessionId: string | null;
  renderedSessionId: string | null;
  events: readonly AgentChatEventEnvelope[];
  /** The turn state the pane shows, after the resting rule. */
  turnActive: boolean;
  /** The turn state the pane holds for the composer's chat, before the resting rule. */
  turnActiveHeld: boolean;
  computerResting: boolean;
  computerGone: boolean;
  machineEntry: Parameters<typeof machineCloudComputerAwake>[0] | null;
  cloudLaneComputers: Parameters<typeof machineCloudComputerAwake>[1];
  /** The messages the account's queue still holds for the chat. */
  queuedOpen: readonly ChatSendQueuedMessage[];
}): { sendStarting: boolean; composerTurnActive: boolean } {
  const { composerSessionId, renderedSessionId, events } = args;
  const start = useSyncExternalStore(
    subscribeChatSendStarts,
    () => peekChatSendStart(composerSessionId),
    () => null,
  );
  const phase = useMemo(
    () => (start && composerSessionId === renderedSessionId ? chatSendStartPhase(events, start) : null),
    [start, composerSessionId, renderedSessionId, events],
  );
  useEffect(() => {
    if (!start) return;
    if (phase === "ended") clearChatSendStart(start.sessionId, start.attemptId);
    else if (phase === "starting") noteChatSendMessageShown(start.sessionId, start.attemptId);
  }, [start, phase]);
  // The account says the resting computer is on or waking, and the turn the
  // transcript shows is the one this window's send started: the resting rule
  // must not hide it while this window is not connected yet.
  const awakeSendTurnHeldAsResting = Boolean(
    composerSessionId
    && args.computerResting
    && !args.computerGone
    && phase === "running"
    && args.turnActiveHeld
    && args.machineEntry
    && machineCloudComputerAwake(args.machineEntry, args.cloudLaneComputers),
  );
  const sendStarting = composerSendStarting({
    turnActive: args.turnActive,
    hasSession: Boolean(composerSessionId),
    computerGone: args.computerGone,
    queuedOpen: args.queuedOpen,
    awakeSendTurnHeldAsResting,
    start,
    phase,
  });
  return { sendStarting, composerTurnActive: args.turnActive || sendStarting };
}
