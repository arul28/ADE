/**
 * The staged queue's ordering and its refusal, shared by the chat service, the
 * desktop pane and composer. iOS mirrors `applySteerOrder` by hand in
 * `derivePendingWorkSteers`.
 */

import { stripElectronErrorWrapper } from "./codedError";

/**
 * The chat service's answer when a queued message was already sent, edited
 * away or dropped by the time a person acts on it. The service also posts it
 * as the steer's notice, so every client and every reload drops the stale chip.
 */
export const STEER_NO_LONGER_QUEUED_MESSAGE = "This message is no longer queued.";

export function isSteerNoLongerQueuedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return stripElectronErrorWrapper(message) === STEER_NO_LONGER_QUEUED_MESSAGE;
}

/**
 * Whether a steer's notice takes it off the queue: cancelled, delivering, or
 * no longer queued. iOS mirrors it in `workSystemNoticeResolvesQueuedSteer`.
 */
export function steerNoticeResolvesSteer(message: string): boolean {
  return /\b(?:cancelled|delivering|no longer queued)\b/i.test(message);
}

/**
 * Whether a steer's notice is "Delivering your queued message…": the message
 * left the queue and is on its way as a turn of its own. iOS mirrors it in
 * `workIsQueuedDeliveryNotice`.
 */
export function isQueuedDeliveryNotice(message: string): boolean {
  return /^Delivering (?:your )?queued message\b/i.test(message.trim());
}

/**
 * `items` sorted to `order` (a list of ids). Items `order` does not name keep
 * their relative place after the named ones; ids with no item are skipped.
 */
export function applySteerOrder<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return items
    .map((item, index) => ({ item, key: rank.get(idOf(item)) ?? order.length + index }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

/**
 * `ids` with `id` moved to `toIndex` (clamped to the list), or null when `id`
 * is not in it.
 */
export function moveSteerId(ids: readonly string[], id: string, toIndex: number): string[] | null {
  const from = ids.indexOf(id);
  if (from === -1) return null;
  const next = ids.filter((candidate) => candidate !== id);
  const target = Math.max(0, Math.min(next.length, Number.isFinite(toIndex) ? Math.trunc(toIndex) : from));
  next.splice(target, 0, id);
  return next;
}
