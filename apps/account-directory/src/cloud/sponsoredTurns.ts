import type { CloudSponsoredAd, CloudSponsoredAdAnswer, CloudSponsoredFormat, CloudSponsoredNoAdReason } from "./contract";
import type { GravityEnv } from "./gravity";
import { reportCloudFailure } from "./store";

// Each reply's card answer (`cloud_sponsored_turns`), kept a day so every
// screen that opens the reply shows the same card. Gravity is asked once per
// reply, or twice when the ask sent with the message got no card: the reply's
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
/** A claim older than this was never answered (its Worker stopped): the turn may be asked once more. */
export const STALE_CLAIM_MS = 15_000;

/**
 * A reply's kept row: its answer, or that a request for it is still out
 * (`pending`: the first, `retrying`: the second), or that the send's request
 * answered no card (`send_no_fill`). `claimedAt`: when the open request began.
 */
export type StoredTurn = {
  answer: CloudSponsoredAdAnswer;
  state: "answer" | "pending" | "retrying" | "send_no_fill";
  claimedAt: number;
};

/**
 * The reply's saved answer. One asked for another placement (the reply opened
 * on another surface, the format changed, or it was saved before placements
 * were) is no card here: its tracking links count for that placement, and
 * the inline length limit may not hold.
 */
export async function readTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string, now: number): Promise<StoredTurn | null> {
  const row = await env.DB.prepare("select ad_json, reason, created_at, placement_id from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ?")
    .bind(userId, chatId, turnId).first<{ ad_json: string | null; reason: string | null; created_at: number; placement_id: string | null }>();
  if (!row || now - row.created_at > TURN_TTL_MS) return null;
  const claimedAt = row.created_at;
  const noFill: CloudSponsoredAdAnswer = { ad: null, reason: "no_fill" };
  if (row.placement_id !== placementId) return { answer: noFill, state: "answer", claimedAt };
  if (!row.ad_json) {
    if (row.reason === PENDING_TURN) return { answer: noFill, state: "pending", claimedAt };
    if (row.reason === PENDING_RETRY) return { answer: noFill, state: "retrying", claimedAt };
    if (row.reason === SEND_NO_FILL) return { answer: noFill, state: "send_no_fill", claimedAt };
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

/** Saves the answer. `fromSend`: the ask sent with the message, whose no card the reply's end may ask about once more. */
export async function saveTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, answer: CloudSponsoredAdAnswer, { fromSend = false }: { fromSend?: boolean } = {}): Promise<void> {
  const reason = answer.ad ? null : answer.reason ?? "no_fill";
  await env.DB.prepare("update cloud_sponsored_turns set ad_json = ?, reason = ? where user_id = ? and chat_id = ? and turn_id = ?")
    .bind(answer.ad ? JSON.stringify(answer.ad) : null, fromSend && reason === "no_fill" ? SEND_NO_FILL : reason, userId, chatId, turnId).run();
}

/**
 * Takes the turn for its second and last request, in one statement: of
 * several asks at the reply's end, only the one that changed the row asks.
 * Only after the send's request answered no card, or a first claim that was
 * never answered (`STALE_CLAIM_MS`). Never a second retry.
 */
export async function claimRetry(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string, now: number): Promise<boolean> {
  const claim = await env.DB.prepare(`
    update cloud_sponsored_turns set reason = ?, created_at = ?
    where user_id = ? and chat_id = ? and turn_id = ? and placement_id = ? and ad_json is null
      and (reason = ? or (reason = ? and created_at < ?))
  `).bind(PENDING_RETRY, now, userId, chatId, turnId, placementId, SEND_NO_FILL, PENDING_TURN, now - STALE_CLAIM_MS).run();
  return (claim.meta?.changes ?? 0) === 1;
}

/** Gravity didn't answer: the claim goes, so a later ask for this reply may try again. */
export async function releaseTurn(env: GravityEnv, userId: string, chatId: string, turnId: string): Promise<void> {
  await env.DB.prepare("delete from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ? and reason = ?")
    .bind(userId, chatId, turnId, PENDING_TURN).run();
}
