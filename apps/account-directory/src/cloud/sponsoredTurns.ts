import type { CloudSponsoredAd, CloudSponsoredAdAnswer, CloudSponsoredFormat, CloudSponsoredNoAdReason } from "./contract";
import type { GravityEnv } from "./gravity";
import { reportCloudFailure } from "./store";

// Each reply's card answer (`cloud_sponsored_turns`), kept a day so every
// screen that opens the reply shows the same card. Gravity is asked once per
// reply, or twice when the ask sent with the message gave the reply's end no
// card (none filled, or it was for another screen's placement): the reply's
// end then asks once more with the reply's own text (`claimRetry`).

/** How long a reply's answer is kept. */
export const TURN_TTL_MS = 24 * 60 * 60_000;

/** A reply's ask is being answered: the row is claimed, Gravity's answer not in yet. */
const PENDING_TURN = "pending";
/** The turn's second request (after the send's answered no card) is being answered. */
const PENDING_RETRY = "pending_retry";
/**
 * The ask sent with the turn's message (`phase: "send"`) got no card: the ask
 * at the reply's end may ask once more, with the reply's own text. Any other
 * reader takes it as no card.
 */
const SEND_NO_FILL = "no_fill_send";
/**
 * The ask sent with the turn's message got a card (`ad_json`), for its own
 * placement. The reply's end asked from another placement (another surface,
 * the iPhone at the reply's end) may ask once more, for its own.
 */
const SEND_FILLED = "filled_send";
/** A claim older than this was never answered (its Worker stopped): the turn may be asked once more. */
export const STALE_CLAIM_MS = 15_000;

/**
 * A reply's kept row: its answer, or that a request for it is still out
 * (`pending`: the first, `retrying`: the second), or that the send's request
 * gave this asker no card (`send_no_card`: none filled, or one for another
 * placement). `claimedAt`: when the open request began.
 */
export type StoredTurn = {
  answer: CloudSponsoredAdAnswer;
  state: "answer" | "pending" | "retrying" | "send_no_card";
  claimedAt: number;
};

/**
 * The reply's saved answer. One asked for another placement (the reply opened
 * on another surface, the format changed, or it was saved before placements
 * were) is no card here: its tracking links count for that placement, and
 * the inline length limit may not hold. Unless the send asked for it: then
 * this asker may ask for its own (`send_no_card`), and a request still out
 * for it is waited for as any.
 */
export async function readTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string, now: number): Promise<StoredTurn | null> {
  const row = await env.DB.prepare("select ad_json, reason, created_at, placement_id from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ?")
    .bind(userId, chatId, turnId).first<{ ad_json: string | null; reason: string | null; created_at: number; placement_id: string | null }>();
  if (!row || now - row.created_at > TURN_TTL_MS) return null;
  const claimedAt = row.created_at;
  const noFill: CloudSponsoredAdAnswer = { ad: null, reason: "no_fill" };
  if (!row.ad_json && row.reason === PENDING_TURN) return { answer: noFill, state: "pending", claimedAt };
  if (!row.ad_json && row.reason === PENDING_RETRY) return { answer: noFill, state: "retrying", claimedAt };
  if ((!row.ad_json && row.reason === SEND_NO_FILL) || (row.ad_json && row.reason === SEND_FILLED && row.placement_id !== placementId)) {
    return { answer: noFill, state: "send_no_card", claimedAt };
  }
  if (row.placement_id !== placementId) return { answer: noFill, state: "answer", claimedAt };
  if (!row.ad_json) {
    return { answer: { ad: null, reason: (row.reason || "no_fill") as CloudSponsoredNoAdReason }, state: "answer", claimedAt };
  }
  try {
    return { answer: { ad: JSON.parse(row.ad_json) as CloudSponsoredAd }, state: "answer", claimedAt };
  } catch {
    reportCloudFailure("cloud.sponsored.turn_unreadable", {});
    return { answer: noFill, state: "answer", claimedAt };
  }
}

/**
 * Claims a reply before Gravity is asked: of two screens asking at once, only
 * the one that wrote the row asks. False when another ask holds it.
 */
export async function claimTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, format: CloudSponsoredFormat, placementId: string, now: number): Promise<boolean> {
  const [, claim] = await env.DB.batch([
    env.DB.prepare("delete from cloud_sponsored_turns where created_at < ?").bind(now - TURN_TTL_MS),
    env.DB.prepare(`
      insert into cloud_sponsored_turns (user_id, chat_id, turn_id, ad_json, reason, created_at, format, placement_id) values (?, ?, ?, null, ?, ?, ?, ?)
      on conflict (user_id, chat_id, turn_id) do nothing
    `).bind(userId, chatId, turnId, PENDING_TURN, now, format, placementId),
  ]);
  return (claim?.meta?.changes ?? 0) === 1;
}

/**
 * Saves the answer of the request that claimed the row at `claimedAt` (its
 * `now`), only while that claim still holds it: a request whose claim was
 * taken over (`claimRetry`, after `STALE_CLAIM_MS`) never overwrites the
 * newer one. `fromSend`: the ask sent with the message, whose answer the
 * reply's end may ask about once more.
 */
export async function saveTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, claimedAt: number, answer: CloudSponsoredAdAnswer, { fromSend = false }: { fromSend?: boolean } = {}): Promise<void> {
  const reason = answer.ad ? (fromSend ? SEND_FILLED : null) : fromSend && (answer.reason ?? "no_fill") === "no_fill" ? SEND_NO_FILL : answer.reason ?? "no_fill";
  await env.DB.prepare(`
    update cloud_sponsored_turns set ad_json = ?, reason = ?
    where user_id = ? and chat_id = ? and turn_id = ? and created_at = ? and ad_json is null and reason in (?, ?)
  `).bind(answer.ad ? JSON.stringify(answer.ad) : null, reason, userId, chatId, turnId, claimedAt, PENDING_TURN, PENDING_RETRY).run();
}

/**
 * Takes the turn for its second and last request, in one statement: of
 * several asks at the reply's end, only the one that changed the row asks,
 * and the row becomes this asker's placement. Only after the send's request
 * answered no card, or a card for another placement, or a first claim that
 * was never answered (`STALE_CLAIM_MS`). Never a second retry.
 */
export async function claimRetry(env: GravityEnv, userId: string, chatId: string, turnId: string, format: CloudSponsoredFormat, placementId: string, now: number): Promise<boolean> {
  const claim = await env.DB.prepare(`
    update cloud_sponsored_turns set reason = ?, created_at = ?, ad_json = null, format = ?, placement_id = ?
    where user_id = ? and chat_id = ? and turn_id = ? and (
      (ad_json is null and reason = ?)
      or (ad_json is not null and reason = ? and placement_id <> ?)
      or (ad_json is null and reason = ? and created_at < ?)
    )
  `).bind(
    PENDING_RETRY, now, format, placementId,
    userId, chatId, turnId,
    SEND_NO_FILL,
    SEND_FILLED, placementId,
    PENDING_TURN, now - STALE_CLAIM_MS,
  ).run();
  return (claim.meta?.changes ?? 0) === 1;
}

/** Gravity didn't answer: the claim made at `claimedAt` goes, so a later ask for this reply may try again. */
export async function releaseTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, claimedAt: number): Promise<void> {
  await env.DB.prepare("delete from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ? and reason = ? and created_at = ?")
    .bind(userId, chatId, turnId, PENDING_TURN, claimedAt).run();
}
