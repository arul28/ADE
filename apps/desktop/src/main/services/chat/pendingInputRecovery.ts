import type { AgentChatEventEnvelope, PendingInputRequest } from "../../../shared/types/chat";
import { readPendingInputRequest } from "../../../shared/pendingInputRequest";
import { BRAND } from "../../../shared/brand";
import { readMcpServerRequestCard } from "../../../shared/mcpServerRequest";

export type PendingInputRecord = {
  request: PendingInputRequest | null;
  resolvedAs: "accepted" | "declined" | "cancelled" | null;
};

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * The durable record of one card, read back from the transcript.
 *
 * A card is durable (it is an `approval_request` event, and the renderer
 * rebuilds it from that event after a restart) while its waiter is
 * process-local. So "the card is on screen" and "something is waiting for
 * the answer" are two different facts, and this reads the first one when the
 * second is already false.
 *
 * `resolvedAs` is the other half. An `accepted` receipt means this card was
 * already answered and delivered, so a second response for it must change
 * nothing — overwriting it with a `cancelled` receipt is how an answered
 * question came to read "unanswered". A `cancelled` one carries no such
 * claim: nothing was delivered, so a late answer is still worth saving.
 *
 * A request record that does not read as a `PendingInputRequest` is dropped,
 * the same as an event that carries none.
 */
export function readPendingInputRecord(
  events: readonly AgentChatEventEnvelope[],
  itemId: string,
): PendingInputRecord {
  let request: PendingInputRequest | null = null;
  let resolvedAs: PendingInputRecord["resolvedAs"] = null;
  for (const envelope of events) {
    const event = envelope.event;
    if (event.type === "approval_request") {
      const recorded = readRecord(readRecord(event.detail)?.request);
      const recordedItemId = typeof recorded?.itemId === "string" && recorded.itemId.trim().length
        ? recorded.itemId.trim()
        : event.itemId;
      if (recordedItemId !== itemId) continue;
      // A re-raised card supersedes its own earlier receipt.
      request = readPendingInputRequest(recorded) ?? request;
      resolvedAs = null;
      continue;
    }
    if (event.type === "pending_input_resolved" && event.itemId === itemId) {
      resolvedAs = event.resolution;
    }
  }
  return { request, resolvedAs };
}

/**
 * Whether nothing ran in the chat since this card: no message and no turn. An
 * old card in a chat that went on must never start it again.
 */
export function pendingInputIsLatestWork(events: readonly AgentChatEventEnvelope[], itemId: string): boolean {
  let latest = false;
  for (const { event } of events) {
    if (event.type === "approval_request") {
      const recorded = readRecord(readRecord(event.detail)?.request);
      if (event.itemId === itemId || recorded?.itemId === itemId) latest = true;
    } else if (event.type === "user_message" || (event.type === "status" && event.turnStatus === "started")) {
      latest = false;
    }
  }
  return latest;
}

/**
 * Whether the options picked on an approval card allow it. A phone answers
 * with `accept` plus the option it chose, which can be Deny, and each provider
 * names its own options. An option this does not know allows nothing.
 */
export function pickedOptionsAllow(
  request: PendingInputRequest,
  answers: Readonly<Record<string, string | string[]>> | null | undefined,
): boolean {
  const options = [...(request.options ?? []), ...(request.questions ?? []).flatMap((question) => question.options ?? [])];
  return Object.values(answers ?? {}).flat().every((picked) => {
    const option = options.find((candidate) => candidate.value === picked || candidate.label === picked);
    return /^(always )?(allow|accept|approve|proceed|yes)/i.test(option?.label ?? "");
  });
}

/**
 * What the agent is told when the person answers a card its restart cut off.
 * Never holds a typed answer: it may be a secret.
 * - `signed_in`: the card's browser sign-in finished on its own.
 * - `not_saved`: only the card's asker saves the answer, and it is gone.
 */
export function answerAfterRestartMessage(
  request: PendingInputRequest,
  outcome: "allowed" | "declined" | "signed_in" | "not_saved",
): string {
  const restarted = `${BRAND.NAME} restarted before my answer reached you.`;
  if (outcome === "allowed") return `I allowed what you asked for, but ${restarted} Run it again and go on.`;
  const title = request.title?.trim();
  const card = title ? `your "${title}" card` : "your last card";
  if (outcome === "signed_in") return `I finished ${card}, but ${restarted} Go on.`;
  if (outcome === "not_saved") return `I answered ${card}, but ${restarted} Nothing was saved. Ask again if you still need it, and go on.`;
  return isQuestionShapedPendingInput(request)
    ? `I closed ${card} without an answer. Don't pick one for me: say in plain text what you need and why, then wait for my reply.`
    : `I said no to ${card}. Don't ask for it again; go on without it.`;
}

/**
 * Question shapes whose answer is prose a model can simply read.
 *
 * A secret question is excluded even though it is a question: its answer
 * reaches the provider over the request it was asked on and is deliberately
 * kept out of the durable transcript (`sanitizeAnswersForTranscript` drops
 * it). Re-routing one as a `user_message` would write the credential into
 * the transcript and sync it to every paired device, so a secret whose
 * asker is gone is a dead card rather than a message.
 */
export function isQuestionShapedPendingInput(request: PendingInputRequest | null): boolean {
  if (request?.kind !== "question" && request?.kind !== "structured_question") return false;
  // The MCP server card's answer is an approval only its asker's host acts on;
  // as a message it would read as "added" for a server nobody added.
  if (readMcpServerRequestCard(request)) return false;
  return !(request.questions ?? []).some((question) => question.isSecret === true);
}
