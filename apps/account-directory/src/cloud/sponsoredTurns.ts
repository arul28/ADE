import type { CloudSponsoredAd, CloudSponsoredAdAnswer, CloudSponsoredFormat, CloudSponsoredNoAdReason } from "./contract";
import type { GravityEnv } from "./gravity";
import { reportCloudFailure } from "./store";

// Each reply's card answer (`cloud_sponsored_turns`), kept a day so every
// screen that opens the reply shows the same card. Gravity is asked once per
// reply, or twice when the ask sent with the message got no card: the reply's
// end then asks once more with the reply's own text (`claimRetry`). A card
// once kept is never replaced, and shows once: on the surface whose reply's-end
// ask reaches it first (`markTurnShown`), so a reply sent from the desktop and
// read on the phone shows the desktop's card there, never a second one.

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
  /** The card was asked for another placement, and no surface showed it yet (`markTurnShown`). */
  elsewhere?: true;
};

/**
 * The reply's saved answer, for a reader asking in `placementId` (and its
 * `format`). A card asked for another placement (the reply opened on another
 * surface) is this reader's only while no surface showed it (`shown_by` '':
 * `markTurnShown`) and only in the same format (the inline length limit), and
 * comes without Gravity's design, which was drawn for the asker's renderer:
 * the card is DAEX's own, with the same tracked links, which count for the
 * placement it was asked in. A card shown on another placement is no card
 * here, whatever placement asked for it. A row saved before `shown_by` was
 * (null) is its own placement's only, as is a reply's no card. A request
 * still out, or the send's no card, reads the same from any placement: the
 * send's no card may be asked about once more, for the asker's own placement.
 */
export async function readTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string, format: CloudSponsoredFormat, now: number): Promise<StoredTurn | null> {
  const row = await env.DB.prepare("select ad_json, reason, created_at, placement_id, format, shown_by from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ?")
    .bind(userId, chatId, turnId).first<{ ad_json: string | null; reason: string | null; created_at: number; placement_id: string | null; format: string | null; shown_by: string | null }>();
  if (!row || now - row.created_at > TURN_TTL_MS) return null;
  const claimedAt = row.created_at;
  const noFill: CloudSponsoredAdAnswer = { ad: null, reason: "no_fill" };
  if (!row.ad_json && row.reason === PENDING_TURN) return { answer: noFill, state: "pending", claimedAt };
  if (!row.ad_json && row.reason === PENDING_RETRY) return { answer: noFill, state: "retrying", claimedAt };
  if (!row.ad_json && row.reason === SEND_NO_FILL) return { answer: noFill, state: "send_no_fill", claimedAt };
  const here = row.placement_id === placementId;
  if (!row.ad_json) {
    return { answer: here ? { ad: null, reason: (row.reason || "no_fill") as CloudSponsoredNoAdReason } : noFill, state: "answer", claimedAt };
  }
  // Shown on another surface: seen once already.
  if (row.shown_by && row.shown_by !== placementId) return { answer: noFill, state: "answer", claimedAt };
  const elsewhere = !here;
  if (elsewhere && (row.shown_by == null || (row.format ?? "below_reply") !== format)) return { answer: noFill, state: "answer", claimedAt };
  let ad: CloudSponsoredAd;
  try {
    ad = JSON.parse(row.ad_json) as CloudSponsoredAd;
  } catch {
    reportCloudFailure("cloud.sponsored.turn_unreadable", {});
    return { answer: noFill, state: "answer", claimedAt };
  }
  if (!elsewhere) return { answer: { ad }, state: "answer", claimedAt };
  const { gravity: _design, ...plain } = ad;
  return { answer: { ad: plain }, state: "answer", claimedAt, elsewhere: true };
}

/**
 * The reply's kept card is drawn on `placementId` (its reply's-end ask, made
 * only while the card's place is on screen), in one statement: true when this
 * placement may show it, now marked as the one that did. Only a card no
 * surface showed yet (''), one this placement showed, or an older row's own
 * placement (null). Of two surfaces asking at once, one shows it. Bounded by
 * construction: it writes only a kept row, which only a counted request made.
 */
export async function markTurnShown(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string): Promise<boolean> {
  const marked = await env.DB.prepare(`
    update cloud_sponsored_turns set shown_by = ?
    where user_id = ? and chat_id = ? and turn_id = ? and ad_json is not null
      and (shown_by = '' or shown_by = ? or (shown_by is null and placement_id = ?))
  `).bind(placementId, userId, chatId, turnId, placementId, placementId).run();
  return (marked.meta?.changes ?? 0) === 1;
}

/**
 * Claims a reply before Gravity is asked: of two screens asking at once, only
 * the one that wrote the row asks. False when another ask holds it.
 */
export async function claimTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, format: CloudSponsoredFormat, placementId: string, now: number): Promise<boolean> {
  const [, claim] = await env.DB.batch([
    env.DB.prepare("delete from cloud_sponsored_turns where created_at < ?").bind(now - TURN_TTL_MS),
    env.DB.prepare(`
      insert into cloud_sponsored_turns (user_id, chat_id, turn_id, ad_json, reason, created_at, format, placement_id, shown_by) values (?, ?, ?, null, ?, ?, ?, ?, '')
      on conflict (user_id, chat_id, turn_id) do nothing
    `).bind(userId, chatId, turnId, PENDING_TURN, now, format, placementId),
  ]);
  return (claim?.meta?.changes ?? 0) === 1;
}

/**
 * Saves the answer of the request that claimed the row at `claimedAt` (its
 * `now`), only while that claim still holds it: a request whose claim was
 * taken over (`claimRetry`, after `STALE_CLAIM_MS`) never overwrites the
 * newer one. False when it didn't save. `fromSend`: the ask sent with the
 * message, whose no card the reply's end may ask about once more.
 */
export async function saveTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, claimedAt: number, answer: CloudSponsoredAdAnswer, { fromSend = false }: { fromSend?: boolean } = {}): Promise<boolean> {
  const reason = answer.ad ? null : fromSend && (answer.reason ?? "no_fill") === "no_fill" ? SEND_NO_FILL : answer.reason ?? "no_fill";
  const saved = await env.DB.prepare(`
    update cloud_sponsored_turns set ad_json = ?, reason = ?
    where user_id = ? and chat_id = ? and turn_id = ? and created_at = ? and ad_json is null and reason in (?, ?)
  `).bind(answer.ad ? JSON.stringify(answer.ad) : null, reason, userId, chatId, turnId, claimedAt, PENDING_TURN, PENDING_RETRY).run();
  return (saved.meta?.changes ?? 0) === 1;
}

/**
 * Takes the turn for its second and last request, in one statement: of
 * several asks at the reply's end, only the one that changed the row asks,
 * and the row becomes this asker's placement, with nothing of an older answer
 * left (`hidden_at`, `shown_by`). Only a row with no card, in the state the asker read
 * (`from`): after the send's request answered none (`send_no_fill`), or a
 * first claim that was never answered (`pending`, `STALE_CLAIM_MS`). A first
 * claim that saved the send's no card meanwhile is never taken as a dead one.
 * Never a second retry.
 */
export async function claimRetry(env: GravityEnv, userId: string, chatId: string, turnId: string, format: CloudSponsoredFormat, placementId: string, now: number, from: "send_no_fill" | "pending"): Promise<boolean> {
  const claim = await env.DB.prepare(`
    update cloud_sponsored_turns set reason = ?, created_at = ?, format = ?, placement_id = ?, hidden_at = null, shown_by = ''
    where user_id = ? and chat_id = ? and turn_id = ? and ad_json is null
      and ${from === "send_no_fill" ? "reason = ?" : "reason = ? and created_at < ?"}
  `).bind(
    PENDING_RETRY, now, format, placementId,
    userId, chatId, turnId,
    ...(from === "send_no_fill" ? [SEND_NO_FILL] : [PENDING_TURN, now - STALE_CLAIM_MS]),
  ).run();
  return (claim.meta?.changes ?? 0) === 1;
}

/**
 * Gravity didn't answer, or no request went: the claim made at `claimedAt`
 * goes, so a later ask for this reply may try again. `retry`: the claim was a
 * takeover of a dead first claim (`claimRetry` from `pending`) that the day's
 * limits refused, so the turn keeps no answer that a later read could take
 * for a request that went.
 */
export async function releaseTurn(env: GravityEnv, userId: string, chatId: string, turnId: string, claimedAt: number, { retry = false }: { retry?: boolean } = {}): Promise<void> {
  await env.DB.prepare("delete from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ? and reason = ? and created_at = ?")
    .bind(userId, chatId, turnId, retry ? PENDING_RETRY : PENDING_TURN, claimedAt).run();
}
