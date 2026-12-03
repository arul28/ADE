/**
 * One machine-level event stream (no project) on any brain connection: this
 * computer's or another machine's. `subscribeMethod` answers
 * `{ subscriptionId }`; notifications arrive as `runtime/event` with
 * `projectId: null` and that id. The returned close stops it with
 * `unsubscribeMethod`. `onEnded` runs once when the connection under a live
 * stream drops; a subscribe that fails rejects instead. `onEvent` gets each
 * event's `payload`, as the local pool's stream does. Events that arrive
 * before the subscribe answers are held, then delivered in order.
 *
 * The same contract as the local pool's own helper, for a remote connection
 * (`remoteConnectionPool.subscribeMachineEventsForTarget`).
 */

export type MachineEventClient = {
  call(method: string, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<unknown>;
  onNotification(method: string, callback: (params: unknown) => void): () => void;
  onDisconnect(callback: (error: Error) => void): () => void;
};

export type MachineEventRequest = { subscribeMethod: string; unsubscribeMethod: string; params?: Record<string, unknown> };

const SUBSCRIBE_TIMEOUT_MS = 15_000;

function readSubscriptionId(value: unknown): string {
  const id = value && typeof value === "object" && !Array.isArray(value) ? (value as { subscriptionId?: unknown }).subscriptionId : null;
  if (typeof id !== "string" || !id.trim()) throw new Error("The brain answered the subscribe without a subscription id.");
  return id;
}

export async function subscribeMachineEvents(
  client: MachineEventClient,
  request: MachineEventRequest,
  onEvent: (event: Record<string, unknown>) => void,
  onEnded: () => void,
): Promise<() => void> {
  const pending: Array<{ subscriptionId: string; event: Record<string, unknown> }> = [];
  let subscriptionId: string | null = null;
  let subscribed = false;
  let closed = false;

  const removeNotificationListener = client.onNotification("runtime/event", (params) => {
    if (closed || !params || typeof params !== "object" || Array.isArray(params)) return;
    const record = params as Record<string, unknown>;
    if (record.projectId != null) return;
    const id = typeof record.subscriptionId === "string" ? record.subscriptionId : null;
    const wrapped = record.event && typeof record.event === "object" && !Array.isArray(record.event) ? record.event as Record<string, unknown> : null;
    const event = wrapped?.payload && typeof wrapped.payload === "object" && !Array.isArray(wrapped.payload) ? wrapped.payload as Record<string, unknown> : null;
    if (!id || !event) return;
    if (subscriptionId == null) {
      pending.push({ subscriptionId: id, event });
      return;
    }
    if (id === subscriptionId) onEvent(event);
  });
  const removeDisconnectListener = client.onDisconnect(() => {
    if (closed) return;
    closed = true;
    removeNotificationListener();
    // Before the subscribe answers, its call fails with the connection and says so.
    if (subscribed) onEnded();
  });

  try {
    const value = await client.call(request.subscribeMethod, request.params ?? {}, { timeoutMs: SUBSCRIBE_TIMEOUT_MS });
    subscriptionId = readSubscriptionId(value);
    if (closed) throw new Error("The brain connection closed before the event stream started.");
    subscribed = true;
    for (const held of pending.splice(0)) {
      if (closed) break;
      if (held.subscriptionId === subscriptionId) onEvent(held.event);
    }
  } catch (error) {
    closed = true;
    removeNotificationListener();
    removeDisconnectListener();
    throw error;
  }

  return () => {
    if (closed) return;
    closed = true;
    removeNotificationListener();
    removeDisconnectListener();
    const id = subscriptionId;
    if (id != null) void client.call(request.unsubscribeMethod, { subscriptionId: id }).catch(() => {});
  };
}
