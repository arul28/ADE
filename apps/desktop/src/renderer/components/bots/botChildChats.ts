import type { AgentChatSessionSummary } from "../../../shared/types";
import type { BotId } from "../../../shared/types/bots";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";

/**
 * The chats a scout started, as its Activity tab last listed them. A chat
 * opened from there (`BotChildChatPage`) draws its title and transcript from
 * this summary at once, instead of a blank pane until its own read answers.
 * Memory only, the account's: a sign-out or a change of account drops it.
 */
const childrenByBot = new Map<BotId, readonly AgentChatSessionSummary[]>();

registerAccountOwnedCache("botChildChats", () => {
  childrenByBot.clear();
});

export function rememberBotChildren(botId: BotId, children: readonly AgentChatSessionSummary[]): void {
  childrenByBot.set(botId, children);
}

export function readBotChild(botId: BotId, sessionId: string): AgentChatSessionSummary | null {
  return childrenByBot.get(botId)?.find((child) => child.sessionId === sessionId) ?? null;
}
