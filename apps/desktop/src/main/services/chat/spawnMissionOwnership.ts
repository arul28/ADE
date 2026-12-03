import { HOST_ONLY_CHAT_METADATA_KEYS } from "../../../shared/chatAutoResume";
import { steerReachedModel } from "../../../shared/chatTranscript";
import type { AgentChatEvent, AgentChatEventEnvelope, AgentChatEventMetadata } from "../../../shared/types/chat";

/**
 * Who a spawned child chat is currently working for.
 *
 * Wake vs quiet is decided by the child's persisted `spawnKind`, not by the
 * latest human message. A subagent always wakes its parent; a peer never does.
 * Taking over (demote to peer) is an explicit user action. A human message
 * while the child stays a subagent does not close the report channel — the
 * next wake names how many human messages landed in that turn so the parent
 * can read the transcript before following up.
 *
 * `isHumanChildMessage` counts those human messages. Parent dispatches,
 * scheduled wakes, relays, host continuations, and any agent-origin marker
 * are not human messages.
 *
 * Every host-authored marker is persisted host state. `spawnDispatch` is
 * stamped at the ADE RPC edge from the caller's bound session and the
 * target's persisted parent, with caller-supplied values deleted first, so a
 * child cannot manufacture ownership of itself.
 */
export const isHumanChildMessage = (
  event: Extract<AgentChatEvent, { type: "user_message" }>,
): boolean => {
  if (event.deliveryState === "queued") return false;
  const metadata: AgentChatEventMetadata | null | undefined = event.metadata;
  if (!metadata) return true;
  // A parent's dispatch, or the CTO's own message: the report goes back to
  // that parent, which must not read its own words as the user's.
  if (metadata.spawnDispatch || metadata.sentBy) return false;
  if (NON_DIRECTIVE_METADATA_KEYS.some((key) => metadata[key])) return false;
  if (metadata.kind === "continuity_recovery") return false;
  if (metadata.orchestrationOrigin) return false;
  return true;
};

export const countHumanChildMessagesForTurn = (
  history: readonly AgentChatEventEnvelope[],
  turnId: string,
): number => {
  let count = 0;
  // A steer's row is written once per lifecycle state (`accepted` then
  // `inline`, or `processed`); it is one message, counted on the row where the
  // model got it. An `accepted` row is not counted: a refused steer is sent
  // later, on another turn. A `failed` or `unprocessed` one never reached it.
  const countedSteerIds = new Set<string>();
  for (const envelope of history) {
    const event = envelope.event;
    if (event?.type !== "user_message") continue;
    if (event.turnId !== turnId) continue;
    if (!isHumanChildMessage(event)) continue;
    const steerId = event.steerId?.trim();
    if (steerId) {
      if (!steerReachedModel(event.deliveryState)) continue;
      if (countedSteerIds.has(steerId)) continue;
      countedSteerIds.add(steerId);
    }
    count += 1;
  }
  return count;
};

export const formatHumanChildMessageAnnotation = (count: number): string | null => {
  if (count <= 0) return null;
  if (count === 1) return "The user also sent 1 message to this chat.";
  return `The user also sent ${count} messages to this chat.`;
};

/**
 * The line a subagent's report carries while its own `ade chat ask` is still
 * up. The parent often answers that question itself; without this it never
 * learns the hand is raised, and the row keeps saying "Needs you" (holding its
 * lane out of Work's Focus fold) until the person opens the subagent.
 */
export const formatChildRaisedHandAnnotation = (child: {
  sessionId: string;
  attentionRequestedAt?: string | null;
  attentionSource?: string | null;
  attentionMessage?: string | null;
}): string | null => {
  if (!child.attentionRequestedAt || child.attentionSource !== "agent_explicit") return null;
  const question = child.attentionMessage?.replace(/\s+/g, " ").trim();
  return `It raised its hand to the user${question ? ` ("${question.slice(0, 200)}")` : ""}.`
    + ` If you answer or resolve that yourself, lower it: ade chat ask --clear --session ${child.sessionId}`;
};

/** Host-authored markers that are not human messages. Shared with the
 * untrusted-caller strip below. */
const NON_DIRECTIVE_METADATA_KEYS = [
  "scheduledWake",
  "spawnCompletion",
  "agentRelay",
  "hostContinuation",
  "prWatchWake",
  // An automation run's prompt: the rule wrote it, not a person. Stamped by
  // the automation service; a forged one would fold a person's message out of
  // sight, so it is stripped from callers with the rest.
  "automationRun",
  "terminalWatchWake",
] as const;

/**
 * Provenance ADE authors itself and never accepts from a caller. Untrusted
 * entry points (the ADE RPC edge, the automation action bridge) delete these
 * before the message reaches the chat service, so mission ownership is always
 * derived from what the host observed rather than what a caller asserted.
 */
export const HOST_AUTHORED_MESSAGE_PROVENANCE_KEYS = [
  "spawnDispatch",
  // Written in-process only, never accepted from a chat caller. Any
  // agent-origin marker is excluded from the human-message
  // count above.
  "orchestrationOrigin",
  // Stamped by `session.moveOnBoard` from the column the row was actually in
  // and the one it was dropped on. A caller-supplied `boardMove` would let a
  // rule (or an agent) forge "the user moved this card", which the renderer
  // renders as a user act and which clears the attention markers.
  "boardMove",
  // The CTO's mid-task wrapper and resend markers: the host sets them on a
  // person's message; a caller asserting one would mislabel its own words.
  "ctoMidTask",
  "ctoResend",
  // A scout's answer in the chat that asked it: stamped in-process when the
  // relay delivers it (`botAskRelay`). A caller asserting one would draw its
  // own words with a scout's name and look, as that scout's reply.
  "botReply",
  ...NON_DIRECTIVE_METADATA_KEYS,
  // Host-only dispatch markers are host-authored provenance too, and they are
  // the load-bearing kind: each one exempts its message from the auto-resume
  // cancel sweep, so a caller that could assert one would leave a chat's
  // resume armed through real activity and have it fire unattended later.
  // Spread rather than listed, so this set can never drift from the one the
  // dispatch commit points honour. `scheduledWake` appears in both lists; the
  // strip is a delete loop, so the overlap costs nothing.
  ...HOST_ONLY_CHAT_METADATA_KEYS,
] as const;

export const stripHostAuthoredMessageProvenance = (metadata: Record<string, unknown>): void => {
  for (const key of HOST_AUTHORED_MESSAGE_PROVENANCE_KEYS) delete metadata[key];
  // `sentBy` is the CTO's own label (`ctoSentByMetadata`), which its tools
  // send through these entry points, so kind "cto" stays. Kinds "bot" and
  // "chat" mark a scout's ask or answer and are stamped in-process only
  // (`acceptBotAsk`, the relay's delivery): a caller asserting one would pass
  // its words off as another scout's or chat's question.
  const sentBy = metadata.sentBy;
  if (sentBy !== undefined && !(sentBy && typeof sentBy === "object" && (sentBy as { kind?: unknown }).kind === "cto")) {
    delete metadata.sentBy;
  }
};

/**
 * Metadata that marks a message as one the HOST wrote on the agent's behalf,
 * rather than one a person sent.
 *
 * Only a person engaging with a chat may clear its lifecycle markers (the
 * settle / attention / turn-failure columns). A host-authored delivery must
 * not: a subagent reporting in (`spawnCompletion`), a continuation or repair
 * prompt ADE composed itself (`hostContinuation`), or a durable scheduler
 * firing (`scheduledWake`) would otherwise wipe a real "Needs you" the user
 * has not seen — the child's report masks the parent's raised hand, and the
 * row goes quiet with a question still open. A message another bound agent
 * sent (`agentRelay`: a grandchild reporting in, a sibling) is the same case:
 * an agent wrote it, so it is not the user answering.
 */
const HOST_AUTHORED_NON_USER_ACTIVITY_KEYS = [
  "scheduledWake",
  "spawnCompletion",
  "hostContinuation",
  "agentRelay",
  // PR Watch telling the agent about its PR: the watch wrote it, not the user.
  "prWatchWake",
  // An automation run's prompt.
  "automationRun",
  // A terminal watch relaying new output: the watch wrote it, not the user.
  "terminalWatchWake",
] as const;

/**
 * Whether delivering this message counts as the user engaging with the chat,
 * and so may clear the attention/settle markers.
 *
 * A board move is host-authored in provenance (ADE writes the text, and
 * `stripHostAuthoredMessageProvenance` refuses the marker from a caller) but
 * it is a human ACT: the user dragged the card. So it clears — except a move
 * INTO Needs you, whose entire point is the attention write it would
 * otherwise erase in the same breath.
 */
export const messageClearsAttentionMarkers = (
  metadata: AgentChatEventMetadata | null | undefined,
): boolean => {
  if (!metadata) return true;
  // A board move into Needs you is the user parking the chat for their input,
  // so it must not count as agent activity. Every other target does.
  if (metadata.boardMove) return metadata.boardMove.to !== "needs_you";
  // A scout's or a chat's ask (or a scout's answer) is another agent's words:
  // it must not lower the hand a scout raised to the person.
  if (metadata.sentBy?.kind === "bot" || metadata.sentBy?.kind === "chat") return false;
  return !HOST_AUTHORED_NON_USER_ACTIVITY_KEYS.some((key) => metadata[key]);
};

/**
 * The child turn a `spawn_completion_delivery_failed` notice was written for,
 * trimmed; `undefined` for any other event or a notice without one.
 */
export const spawnDeliveryFailedChildTurnId = (event: AgentChatEvent): string | undefined => {
  if (event.type !== "system_notice" || event.status !== "spawn_completion_delivery_failed") return undefined;
  const detail = typeof event.detail === "object" ? event.detail : undefined;
  return detail?.spawnCompletionDeliveryFailure?.childTurnId?.trim() || undefined;
};

/**
 * The child turn a spawn-ended report is filed under when the end event
 * carried no turn id (a delete, or a done event that lost its id), or `null`
 * when there is nothing left to report.
 *
 * The id is the report's dedupe key, so it anchors on the child's latest real
 * turn. Recent conversation entries are not enough on their own: Codex emits
 * the user message before the server assigns a turn id, so a child that never
 * streamed text has no turn id there. The lifecycle events (`status` /
 * `done`) do.
 *
 * A done event without an id (`source: "done"`) is itself the report, so it
 * never skips: it takes the latest own turn that started and has no done yet,
 * or `fallbackId` (the caller passes this done event's own sequence) when
 * there is none. Picking an earlier finished turn would dedupe the new
 * completion away. The rules below are for a delete (`source: "delete"`).
 *
 * - Idle, and the latest turn has a done event: that done path already
 *   reported it, so skip. The parent's transcript cannot be the only guard —
 *   compaction, the transcript cap, or a restart can lose the earlier report,
 *   and the parent would hear "Stopped before finishing" for an old turn. The
 *   exception is a turn whose delivery failed (the child carries a
 *   `spawn_completion_delivery_failed` notice for it): that report still
 *   lands.
 * - Mid-turn after a reported turn: that turn's id would dedupe this report
 *   away, so it takes the live turn's id, or `fallbackId` when it has none.
 * - No turn ever got an id: no done event could have reported it, so
 *   `fallbackId` cannot double-report, and the parent still hears once that a
 *   child it is waiting on was stopped before its first turn.
 */
export const resolveSpawnEndedTurnId = (args: {
  history: readonly AgentChatEventEnvelope[];
  childMidTurn: boolean;
  liveTurnId: string | null | undefined;
  recentEntryTurnId: string | null | undefined;
  fallbackId: string;
  source: "done" | "delete";
}): string | null => {
  let latestLifecycleTurnId: string | null = null;
  const startedTurnIds: string[] = [];
  const doneTurnIds = new Set<string>();
  const deliveryFailedTurnIds = new Set<string>();
  for (const envelope of args.history) {
    const event = envelope.event;
    if (event.type === "system_notice" && event.status === "spawn_completion_delivery_failed") {
      const failedTurnId = spawnDeliveryFailedChildTurnId(event);
      if (failedTurnId) deliveryFailedTurnIds.add(failedTurnId);
      continue;
    }
    // A Codex subagent thread's lifecycle is not the child chat's own.
    if (envelope.provenance?.targetKind === "codex_subagent") continue;
    if (event.type !== "status" && event.type !== "done") continue;
    const lifecycleTurnId = event.turnId?.trim();
    if (!lifecycleTurnId) continue;
    latestLifecycleTurnId = lifecycleTurnId;
    if (event.type === "done") doneTurnIds.add(lifecycleTurnId);
    else if (event.turnStatus === "started") startedTurnIds.push(lifecycleTurnId);
  }
  // A done with no id ends the newest turn only. An older turn that still looks
  // open may have ended through an idless done that was already reported.
  if (args.source === "done") {
    const newestTurnId = startedTurnIds.at(-1);
    return newestTurnId && newestTurnId === latestLifecycleTurnId && !doneTurnIds.has(newestTurnId)
      ? newestTurnId
      : args.fallbackId;
  }
  const liveTurnId = args.liveTurnId?.trim();
  if (!latestLifecycleTurnId || !doneTurnIds.has(latestLifecycleTurnId)) {
    return liveTurnId || latestLifecycleTurnId || args.recentEntryTurnId?.trim() || args.fallbackId;
  }
  if (args.childMidTurn) return liveTurnId || args.fallbackId;
  if (deliveryFailedTurnIds.has(latestLifecycleTurnId)) return latestLifecycleTurnId;
  return null;
};
