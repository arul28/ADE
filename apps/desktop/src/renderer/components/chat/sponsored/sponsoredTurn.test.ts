import { describe, expect, it } from "vitest";
import type { AgentChatEventEnvelope } from "../../../../shared/types";
import { lastFinishedTurn, sentTurn } from "./sponsoredTurn";

const at = "2026-11-28T10:00:00.000Z";
const env = (event: Record<string, unknown>): AgentChatEventEnvelope =>
  ({ sessionId: "chat-1", timestamp: at, event }) as unknown as AgentChatEventEnvelope;

const ask = env({ type: "user_message", text: "Fix the login bug" });
const reply = env({ type: "text", text: "Fixed it.", turnId: "t1" });
// The event the brain emits for the account server's 403 (`classifyOpenCodeError`): its sentence, its code as the detail.
const noCards = env({
  type: "error",
  turnId: "t1",
  message: "DAEX Free Models are paid for by the ads in your chats. Open this chat in DAEX and let an ad show to keep going.",
  detail: "free_models_no_cards",
  errorInfo: { category: "unknown", provider: "opencode", model: "DeepSeek V4.1 Flash" },
});
const otherError = env({ type: "error", turnId: "t1", message: "Connection reset" });
const done = (status: string) => env({ type: "done", turnId: "t1", status });

describe("lastFinishedTurn", () => {
  // A paused ADE Free Models chat must still ask for a card, or it never runs again.
  it.each([
    ["a finished reply", [ask, reply, done("completed")], false, ["user", "assistant"]],
    ["a no-cards refusal in a free-model chat", [ask, noCards, done("failed")], true, ["user"]],
    ["a no-cards refusal outside a free-model chat", [ask, noCards, done("failed")], false, null],
    ["another failure in a free-model chat", [ask, otherError, done("failed")], true, null],
    ["a new message after the refusal", [ask, noCards, done("failed"), ask], true, null],
  ])("%s", (_name, events, pausedRecovery, roles) => {
    const turn = lastFinishedTurn(events as AgentChatEventEnvelope[], { pausedRecovery: pausedRecovery as boolean });
    expect(turn?.messages.map((message) => message.role) ?? null).toEqual(roles);
    if (turn) expect(turn.turnId).toBe("t1");
  });
});

describe("sentTurn", () => {
  // The send's ask goes under the id its reply's end asks under (the turn's `done`), on every provider: most name
  // the turn on its first message; Codex's chat starts the turn with no id, and its app server names it in a second
  // start before any item.
  const message = (turnId?: string) => env({ type: "user_message", text: "Fix the login bug", ...(turnId ? { turnId } : {}) });
  const started = (turnId?: string) => env({ type: "status", turnStatus: "started", ...(turnId ? { turnId } : {}) });
  const activity = env({ type: "activity", activity: "thinking" });
  const text = (turnId?: string) => env({ type: "text", text: "Looking.", ...(turnId ? { turnId } : {}) });
  const now = Date.parse(at);
  it.each([
    ["a message that names its turn", [message("t1")], { turnId: "t1", index: 0 }],
    ["a message with no id, before its turn starts", [message()], null],
    ["a message with no id, then the turn's start that names it", [message(), started("codex-turn"), activity], { turnId: "codex-turn", index: 0 }],
    ["Codex: the chat's start with no id, then the app server's start that names the turn", [message(), started(), activity, started("codex-turn")], { turnId: "codex-turn", index: 0 }],
    ["Codex: the chat's start with no id, before the app server names the turn", [message(), started(), activity], null],
    ["Codex: the named start, then the reply", [message(), started(), activity, started("codex-turn"), text("codex-turn")], { turnId: "codex-turn", index: 0 }],
    ["an unnamed start, then an item that names the turn: its start is still to come", [message(), started(), activity, text("codex-turn")], null],
    ["an unnamed start, then an item with no id: the turn was never named", [message(), started(), activity, text()], { turnId: null, index: 0 }],
    ["a start before the message names nothing for it", [done("completed"), started("old"), message(), activity], { turnId: null, index: 2 }],
    ["a start after an earlier one in the same turn", [started("old"), message(), started("codex-turn"), started("later")], { turnId: "codex-turn", index: 1 }],
    ["a turn that went on with no start named", [message(), activity], { turnId: null, index: 0 }],
  ])("%s", (_name, events, expected) => {
    expect(sentTurn(events as AgentChatEventEnvelope[], now)).toEqual(expected);
  });
});
