import type { AgentChatSessionSummary, TerminalSessionSummary } from "./types";

type ChatRuntimeSource = Pick<
  AgentChatSessionSummary,
  | "awaitingInput"
  | "pendingInputItemId"
  | "status"
  | "turnAcceptedAt"
  | "idleSinceAt"
  | "completion"
  | "lastOutputPreview"
  | "lastTurnInterrupted"
>;

type ChatRowSource = Pick<
  TerminalSessionSummary,
  "pendingInputItemId" | "attentionSource" | "lastTurnFailedAt" | "lastOutputPreview"
>;

/** The row fields a chat's live state decides. */
export type ChatRuntimeStatusFields = Pick<
  TerminalSessionSummary,
  "runtimeState" | "chatIdleSinceAt" | "pendingInputItemId" | "attentionSource"
> & Partial<Pick<TerminalSessionSummary, "currentTurnStartedAt" | "awaitingFirstPrompt" | "lastTurnInterrupted">>;

/**
 * An open chat that has run no turn yet, for every provider: no turn ever
 * ended cleanly (`idleSinceAt`), failed, or left a reply, report or preview.
 * Its row reads "Ready", like a CLI's, not "Done": it has finished nothing.
 */
export function chatAwaitingFirstPrompt(session: Partial<ChatRowSource>, chat: ChatRuntimeSource): boolean {
  return chat.status === "idle"
    && !chat.turnAcceptedAt
    && !chat.idleSinceAt
    && !chat.completion
    && !session.lastTurnFailedAt
    && !session.lastOutputPreview?.trim()
    && !chat.lastOutputPreview?.trim();
}

/**
 * How a chat's live state reads on its row: working, waiting on the person,
 * or resting. The ONE mapping, used by the Work list's projection
 * (`projectChatOntoSession`) and by any surface that only has the chat summary
 * (the Lanes overview), so the two cannot disagree. Null for a status this
 * mapping does not know; the caller then treats the row as quiet.
 */
export function chatRuntimeStatusFields(
  session: Partial<ChatRowSource>,
  chat: ChatRuntimeSource,
): ChatRuntimeStatusFields | null {
  const attentionSource = session.attentionSource === "provider_structured" ? null : session.attentionSource;
  if (chat.awaitingInput) {
    const pendingInputItemId = chat.pendingInputItemId ?? session.pendingInputItemId ?? null;
    return {
      runtimeState: "waiting-input",
      chatIdleSinceAt: null,
      pendingInputItemId,
      // `provider_structured` is the claim "there is a structured card the
      // provider is blocked on", and `canonicalSessionState` treats it as a
      // needs-you trigger in its OWN right — independent of the item id. So
      // stamping it with a null item id manufactures a Needs you that names no
      // card: nothing to answer, and answering the card that just settled does
      // not clear it, because the answer clears the item id (and the attention
      // columns) while this source would be re-stamped on the next projection.
      // With no item id, leave whatever the row already declared alone.
      attentionSource: pendingInputItemId ? "provider_structured" : attentionSource,
    };
  }
  if (chat.status === "active") {
    return { runtimeState: "running", chatIdleSinceAt: null, pendingInputItemId: null, attentionSource };
  }
  // Accepted but not started: a lazily-started provider runtime is still coming
  // up, so the chat reads idle. The send already happened, so the turn is in
  // flight. Without this a just-sent chat is filed as resting ("Done") until the
  // turn starts.
  if (chat.status === "idle" && chat.turnAcceptedAt) {
    return {
      currentTurnStartedAt: chat.turnAcceptedAt,
      runtimeState: "running",
      chatIdleSinceAt: null,
      pendingInputItemId: null,
      attentionSource,
    };
  }
  if (chat.status === "idle" || chat.status === "ended") {
    return {
      runtimeState: "idle",
      chatIdleSinceAt: chat.idleSinceAt ?? null,
      pendingInputItemId: null,
      attentionSource,
      ...(chatAwaitingFirstPrompt(session, chat) ? { awaitingFirstPrompt: true } : {}),
      // Resting, idle or ended (a restart ends a resting chat's row): a
      // stopped last turn reads Stopped until the next turn starts.
      ...(chat.lastTurnInterrupted ? { lastTurnInterrupted: true } : {}),
    };
  }
  return null;
}
