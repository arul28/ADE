/**
 * `bots.subscribeChatEvents {botId}` / `bots.unsubscribeChatEvents
 * {subscriptionId}`: one scout's chat events, pushed on the machine-level
 * connection (no project), for a client watching that scout's page.
 *
 * - On the scout's HOME only: a scout hosted elsewhere answers
 *   `bot_not_hosted_here` (the client subscribes on the home, as it calls it).
 * - The same gate as a `bots.call` read: the caller is classified as
 *   `bots.call` classifies it and `botsCallRefusal("chat.streamEvents")`
 *   decides, so any caller that may read the scout's events may subscribe;
 *   nothing here acts.
 * - Notifications are the ordinary `runtime/event` shape with
 *   `projectId: null` and `scope: "bot-chat"`. Each event's `payload` is
 *   `BotChatPushPayload`: the chat envelope `chat.streamEvents` would have
 *   returned, with its buffer cursor and the buffer's epoch. The first is a
 *   mark (no envelope) saying where the stream starts. No replay: a client
 *   that reconnects reads what it missed with `chat.streamEvents` from its
 *   last cursor, and the pane reads history itself.
 * - The subscription is the connection's: it ends with the connection, or
 *   with `bots.unsubscribeChatEvents` (the brain's shared unsubscribe also
 *   takes its id).
 */
import { isBotId, type BotChatPushPayload, type BotId } from "../../../../desktop/src/shared/types/bots";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { botsCallRefusal, type BotsCallCaller } from "../../../../desktop/src/main/services/adeActions/actionPolicy";
import type { BufferedEvent } from "../../bootstrap";
import { BotCallError } from "./botHostRouter";

export const BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD = "bots.subscribeChatEvents";
export const BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD = "bots.unsubscribeChatEvents";
/** The `scope` of this stream's `runtime/event` notifications. */
export const BOT_CHAT_EVENT_SCOPE = "bot-chat";
/** The `bots.call` read this push stands in for: its policy is the push's. */
const STANDS_IN_FOR = "chat.streamEvents";

export type BotChatEventRpcContext = {
  subscribeChat: ((botId: BotId, listener: (event: BufferedEvent) => void) => Promise<{ stop: () => void; cursor: number; epoch: string }>) | null;
  /** Who is asking, classified as `bots.call` classifies it. */
  caller: BotsCallCaller;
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
  const refusal = botsCallRefusal(STANDS_IN_FOR, ctx.caller);
  if (refusal) throw new BotCallError(refusal.message, refusal.kind === "role" ? "role_required" : "policy_refused", refusal.kind);
  const subscriptionId = ctx.nextSubscriptionId();
  let epoch = "";
  const send = (event: Pick<BufferedEvent, "id" | "timestamp">, envelope: Record<string, unknown> | null) => {
    const payload: BotChatPushPayload = { cursor: event.id, epoch, envelope };
    ctx.notify({
      subscriptionId,
      projectId: null,
      scope: BOT_CHAT_EVENT_SCOPE,
      botId,
      event: { id: event.id, timestamp: event.timestamp, category: "runtime", payload },
      eventEpoch: ctx.eventEpoch,
    });
  };
  const held: BufferedEvent[] = [];
  let ready = false;
  const subscription = await ctx.subscribeChat(botId, (event) => {
    if (ready) send(event, event.payload);
    else held.push(event);
  });
  if (ctx.isDisposed()) {
    subscription.stop();
    throw new BotCallError("The connection closed before the chat stream was ready.", "unavailable");
  }
  epoch = subscription.epoch;
  ctx.register(subscriptionId, subscription.stop);
  // The mark first (the client's cursor before any event), then what came in meanwhile.
  send({ id: subscription.cursor, timestamp: new Date().toISOString() }, null);
  ready = true;
  for (const event of held.splice(0)) send(event, event.payload);
  return { subscriptionId, eventEpoch: ctx.eventEpoch };
}
