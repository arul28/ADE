/**
 * `bots.subscribeChatEvents {botId}` / `bots.unsubscribeChatEvents
 * {subscriptionId}`: one scout's chat events, pushed on the machine-level
 * connection (no project), for a client watching that scout's page.
 *
 * - On the scout's HOME only: a scout hosted elsewhere answers
 *   `bot_not_hosted_here` (the client subscribes on the home, as it calls it).
 * - A read, like `chat.streamEvents` (`BOTS_CALL_READ_METHODS`): any caller
 *   that may read the scout may subscribe; nothing here acts.
 * - Notifications are the ordinary `runtime/event` shape with
 *   `projectId: null` and `scope: "bot-chat"`, the event as the scout's runtime
 *   buffered it (`payload` is the chat event `chat.streamEvents` would have
 *   returned). No replay: the client reads history itself.
 * - The subscription is the connection's: it ends with the connection, or
 *   with `bots.unsubscribeChatEvents` (the brain's shared unsubscribe also
 *   takes its id).
 */
import { isBotId, type BotId } from "../../../../desktop/src/shared/types/bots";
import { BRAND } from "../../../../desktop/src/shared/brand";
import type { BufferedEvent } from "../../bootstrap";
import { BotCallError } from "./botHostRouter";

export const BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD = "bots.subscribeChatEvents";
export const BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD = "bots.unsubscribeChatEvents";
/** The `scope` of this stream's `runtime/event` notifications. */
export const BOT_CHAT_EVENT_SCOPE = "bot-chat";

export type BotChatEventRpcContext = {
  subscribeChat: ((botId: BotId, listener: (event: BufferedEvent) => void) => Promise<() => void>) | null;
  /** A fresh id for the connection's subscription map. */
  nextSubscriptionId: () => string;
  /** Sends one `runtime/event` notification on this connection. */
  notify: (params: Record<string, unknown>) => void;
  /** Keeps the subscription with the connection's others, so its close and `*.unsubscribeEvents` stop it. */
  register: (subscriptionId: string, unsubscribe: () => void) => void;
  /** The connection closed (while the subscribe was in flight). */
  isDisposed: () => boolean;
  /** The event epoch of this brain process. */
  eventEpoch: string;
};

/** Answers `bots.subscribeChatEvents`. Throws `BotCallError` with a plain sentence. */
export async function subscribeBotChatEvents(
  params: Record<string, unknown>,
  ctx: BotChatEventRpcContext,
): Promise<{ subscriptionId: string; eventEpoch: string }> {
  if (!ctx.subscribeChat) throw new BotCallError(`${BRAND.BOTS_NAME} aren't available on this runtime.`, "unavailable");
  const botId = typeof params.botId === "string" ? params.botId.trim() : "";
  if (!isBotId(botId)) throw new BotCallError(`That isn't a ${BRAND.BOT_NOUN}'s id.`, "invalid_params", "params");
  const subscriptionId = ctx.nextSubscriptionId();
  const stop = await ctx.subscribeChat(botId, (event) => {
    ctx.notify({
      subscriptionId,
      projectId: null,
      scope: BOT_CHAT_EVENT_SCOPE,
      botId,
      event,
      eventEpoch: ctx.eventEpoch,
    });
  });
  if (ctx.isDisposed()) {
    stop();
    throw new BotCallError("The connection closed before the chat stream was ready.", "unavailable");
  }
  ctx.register(subscriptionId, stop);
  return { subscriptionId, eventEpoch: ctx.eventEpoch };
}
