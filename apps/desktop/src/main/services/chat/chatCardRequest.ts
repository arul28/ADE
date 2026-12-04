/**
 * What the cards an agent raises in a chat share: the private secret card
 * (`projectSecretRequest.ts`), the connect card (`integrationConnectRequest.ts`)
 * and the MCP server card (`mcpServerRequest.ts`). Each one asks through
 * `requestChatInput`, waits as long as the person needs to go make a key, and
 * joins a second ask for the same card instead of raising another.
 */
import { AdeExpectedError } from "../../../shared/expectedError";
import type { PendingInputRequest } from "../../../shared/types/chat";

/** The `requestChatInput` call a card makes. `agentChatService` provides it. */
export type CardRequestChatInput = (args: {
  chatSessionId: string;
  title: string;
  body: string;
  timeoutMs?: number;
  allowsFreeform?: boolean;
  providerMetadata?: Record<string, unknown>;
  eventDescription?: string;
  questions?: Array<{
    id?: string;
    header?: string;
    question: string;
    options?: Array<{ label: string; value?: string; description?: string; recommended?: boolean }>;
    allowsFreeform?: boolean;
    isSecret?: boolean;
  }>;
  beforeAccept?: (answers: Record<string, string[]>) => void | Promise<void>;
}) => Promise<{ decision: string; answers: Record<string, string[]>; responseText: string | null; timedOut?: boolean }>;

/** The default wait: long enough to go make a key in another tab, not forever. */
export const CARD_REQUEST_DEFAULT_TIMEOUT_MS = 30 * 60_000;
const CARD_REQUEST_MAX_TIMEOUT_MS = 2 * 60 * 60_000;
const CARD_REQUEST_MIN_TIMEOUT_MS = 10_000;

/**
 * What a card's "answer from a saved item" call needs from the chat service:
 * the open cards of one chat, and the person's answer to one of DAEX's own
 * cards (`respondToDaexCard`: never a CLI's own prompt). The answer runs the
 * card's own `beforeAccept`, so a pick is checked and saved where a typed
 * value is.
 */
export type CardSavedAnswerChats = {
  listPendingInputs(args: { sessionId: string }): { requests: PendingInputRequest[] };
  respondToDaexCard(args: { sessionId: string; itemId: string; decision: "accept"; answers: Record<string, string[]> }): Promise<unknown>;
};

export type CardLogger = { warn(event: string, data?: Record<string, unknown>): void };

/** Note a saved pick in Activity. A failed note is logged; the card was still answered. */
export function notePickUse(logger: CardLogger, event: string, record: Promise<void>): void {
  void record.catch((error: unknown) => logger.warn(event, { error: error instanceof Error ? error.message : String(error) }));
}

/** The chat, the card and the saved item a pick names, or a clear refusal. */
export function readSavedAnswerArgs(raw: unknown): { args: Record<string, unknown>; sessionId: string; itemId: string; savedItemId: string } {
  const args = readCardArgs(raw);
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const sessionId = text(args.sessionId);
  const itemId = text(args.itemId);
  const savedItemId = text(args.savedItemId);
  if (!sessionId || !itemId || !savedItemId) throw new AdeExpectedError("Name the chat, the card and the saved item.", "user");
  return { args, sessionId, itemId, savedItemId };
}

/** The open card under `itemId` in this chat, or a clear refusal. */
export function findOpenCard(chats: Pick<CardSavedAnswerChats, "listPendingInputs">, sessionId: string, itemId: string): PendingInputRequest {
  const request = chats.listPendingInputs({ sessionId }).requests
    .find((candidate) => (candidate.itemId ?? candidate.requestId) === itemId);
  if (!request) throw new AdeExpectedError("This card was already answered or closed.", "user");
  return request;
}

/**
 * Hands a saved pick from the "answer with saved" call to the card's own
 * `beforeAccept`, which cannot be given extra arguments. One pick per card at
 * a time; it lives only while its answer is delivered, and the card takes it
 * only for the answer it belongs to (`matches`), so a typed answer from
 * another device in the same moment is never mistaken for it.
 */
export function createCardPicks<T>() {
  const picks = new Map<string, T>();
  return {
    async deliver(key: string, pick: T, respond: () => Promise<unknown>): Promise<void> {
      if (picks.has(key)) throw new AdeExpectedError("Another answer to this card is being saved.", "user");
      picks.set(key, pick);
      try {
        await respond();
      } finally {
        if (picks.get(key) === pick) picks.delete(key);
      }
    },
    take(key: string, matches: (pick: T) => boolean): T | null {
      const pick = picks.get(key);
      if (pick === undefined || !matches(pick)) return null;
      picks.delete(key);
      return pick;
    },
  };
}

export function readCardArgs(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

export function firstAnswer(answers: Record<string, string[]>, id: string): string {
  return answers[id]?.[0] ?? "";
}

/** The asked wait (`timeoutMs`), held between ten seconds and two hours. */
export function cardTimeoutMs(args: Record<string, unknown>): number {
  const requested = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
    ? Math.floor(args.timeoutMs)
    : CARD_REQUEST_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(requested, CARD_REQUEST_MIN_TIMEOUT_MS), CARD_REQUEST_MAX_TIMEOUT_MS);
}

/** The person said no, closed the card, or it ended with no answer. */
export function cardWasDeclined(response: { decision: string }): boolean {
  return response.decision === "decline" || response.decision === "cancel" || response.decision === "none";
}

/**
 * Runs `ask` once per key: an agent that runs the command again while the
 * card is open gets the same answer instead of a second card.
 */
export async function joinInFlight<T>(
  inFlight: Map<string, Promise<T>>,
  key: string,
  ask: () => Promise<T>,
): Promise<T> {
  const pending = inFlight.get(key);
  if (pending) return await pending;
  const started = ask();
  inFlight.set(key, started);
  try {
    return await started;
  } finally {
    if (inFlight.get(key) === started) inFlight.delete(key);
  }
}
