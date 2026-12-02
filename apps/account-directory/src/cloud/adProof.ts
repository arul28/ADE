import type { CloudWaitUntil } from "./analytics";
import { PERSON_START_PREFIX, UNSAVED_CHAT_WINDOW_MS, adContextFor, adsOnHere, cloudNetworkOf, computerRatesMilli, countAdProof, countStoredFirstProof, firstMessageRoom, messageTurnIds, noteCloudNetworkProof, noteUnverified, readFirstProof, repeatOfCountedMessage, type ProofAnswer } from "./adPrice";
import type { CloudAdProofAnswer } from "./contract";
import { blockedReason, freeModelAdGate, honorGpc, ownCloudComputer, ownLivePhone, type GravityEnv } from "./gravity";
import { ROW_ID, UNREADABLE_REQUEST_MESSAGE, badRequest, fail, json, knowsPricingV3, readJson, shortString } from "./http";
import { isMeteredStatus, type CloudSize, type V3Rate } from "./plans";
import { readCloudSettings } from "./settings";
import { readConsent, requestNetwork, sponsoredRequester } from "./sponsoredConsent";
import { adTerms, pricingV3Mode, pricingV3Reaches } from "./sponsoredSwitch";
import { loadAccount, reportCloudFailure, type AccountRow, type ComputerRow } from "./store";

export { UNSAVED_CHAT_PROOFS_A_DAY } from "./adPrice";

// Pricing v3's proof from a person's message (`adPrice.ts` has the price):
// `POST /cloud/sponsored/sent`, a message that wakes a computer at 0
// credits (`routes.ts`), a new computer's first message, and a person's
// press of Start, Wake or Try again (`POST /cloud/sponsored/started`). A proof is the
// app's word: the server never sees a cloud chat's messages. What bounds it:
// one proof per (account, chat, message); only the account's own computer or
// live phone; nothing from the network of the account's own cloud computers;
// a chat no computer saved yet holds the price with ads only briefly, a few
// times a day; and a card request behind it (`countAdProof`): a message on a
// computer or phone with a recent card request of its own counts, one soon
// after a counted proof there is covered, and one that opens a window counts
// only a few times ahead of that target's own card request, and a fixed few
// times a day for the whole account. All under `PROOFS_A_DAY`.

const notFound = () => fail("not_found", "That DAEX Cloud route doesn't exist.", 404);

/**
 * `POST /sent` is sent with every message on every device: the setting read
 * is kept in the isolate for a few seconds, so a caller Pricing v3 doesn't
 * reach costs one tester check at most, and nothing at `off`.
 */
let sentModeCache: { at: number; mode: Awaited<ReturnType<typeof pricingV3Mode>> } | null = null;
const SENT_MODE_CACHE_MS = 15_000;
async function v3ForSent(env: GravityEnv, userId: string, now: number): Promise<boolean> {
  if (!sentModeCache || now - sentModeCache.at > SENT_MODE_CACHE_MS || now < sentModeCache.at) sentModeCache = { at: now, mode: await pricingV3Mode(env) };
  return pricingV3Reaches(env, userId, sentModeCache.mode);
}

/**
 * Where a chat's saved copies are for one computer: `here` (a person's chat
 * it saved), `unsaved` (no copy anywhere yet: a first message, or a chat the
 * server has never seen), or `elsewhere` (another computer's, or a
 * subagent's). With no computer, `here` means saved on any of them.
 */
async function chatPlace(env: GravityEnv, userId: string, chatId: string, instanceId: string | null): Promise<"here" | "unsaved" | "elsewhere"> {
  const copies = await env.DB.prepare(`
    select count(*) as total, coalesce(max(parent_chat_id is not null), 0) as child, coalesce(max(? is null or instance_id = ?), 0) as here
    from cloud_chat_copies where user_id = ? and chat_id = ?
  `).bind(instanceId, instanceId, userId, chatId).first<{ total: number; child: number; here: number }>();
  if (!copies || copies.total === 0) return "unsaved";
  return copies.here && !copies.child ? "here" : "elsewhere";
}

/** Why ads don't hold for this request (the country, the plan, the person's answer: `adsOnHere`), or null when they do. */
async function adsOffHere(env: GravityEnv, request: Request, account: AccountRow, now: number): Promise<"no_ads_here" | "ads_off" | null> {
  const who = sponsoredRequester(request);
  const blocked = await blockedReason(env, account, who.country, undefined, true);
  if (blocked === "country") return "no_ads_here";
  if (blocked) return "ads_off";
  const consent = await honorGpc(env, account, await readConsent(env, account.user_id), who, now);
  return adsOnHere(env, consent, account, who, knowsPricingV3(request), now) ? null : "ads_off";
}

/**
 * One person's message as a proof for the computer its chat runs on and the
 * live phone it holds. Ads must hold here (`adsOnHere`: a yes with the notice
 * seen, or no answer yet where ads start on; a country with ads), except in
 * a DAEX Free Models chat, whose ad shows with ads off: its proof counts only
 * for a computer that saved the chat. A chat no
 * computer saved yet opens a short window, a few times a day.
 */
async function proveSent(
  env: GravityEnv,
  request: Request,
  account: AccountRow,
  input: { instanceId: unknown; phoneId: unknown; chatId: string; messageId: string },
  now: number,
  waitUntil?: CloudWaitUntil,
): Promise<ProofAnswer> {
  const refused = (reason: CloudAdProofAnswer["reason"]): ProofAnswer => ({ counted: false, reason });
  const userId = account.user_id;
  const who = sponsoredRequester(request);
  const free = await freeModelAdGate(env, userId, input.chatId, who, now);
  const freeModel = free != null && !("reason" in free);
  if (!freeModel) {
    const off = await adsOffHere(env, request, account, now);
    if (off) return refused(off);
  }
  const computer = await ownCloudComputer(env, userId, input.instanceId);
  const place = computer ? await chatPlace(env, userId, input.chatId, computer.instance_id) : null;
  const instanceId = computer && (place === "here" || (place === "unsaved" && !freeModel)) ? computer.instance_id : null;
  const phoneId = await ownLivePhone(env, userId, input.phoneId);
  if (!instanceId && !phoneId) return refused("not_cloud");
  const targets = { instanceId, phoneId };
  const asn = requestNetwork(request);
  const network = await cloudNetworkOf(env, userId, asn, now);
  if (network === "own") {
    await noteUnverified(env, account, targets, asn, now, waitUntil);
    return refused("unverified");
  }
  if (network === "cloud") await noteCloudNetworkProof(env, account, asn, now, waitUntil);
  const saved = instanceId ? place === "here" : (await chatPlace(env, userId, input.chatId, null)) === "here";
  // The new computer's own first message, sent by the app before the tick counted it: counted now as the
  // create priced it (its whole window from the create, `countStoredFirstProof`), so this is its repeat.
  if (computer && readFirstProof(computer.ad_first_proof)?.messageId === input.messageId) await countStoredFirstProof(env, account, computer, now);
  // A repeat (a second device, or a retry of a request cut short): its window set back if the cut lost it.
  if (await repeatOfCountedMessage(env, account, input.messageId, now)) return refused("repeat");
  if (saved) return countAdProof(env, account, { chatId: input.chatId, turnId: `msg:${input.messageId}`, kind: "sent", freeModel, messageId: input.messageId, message: { unsaved: false }, ...targets }, now);
  // A chat no computer saved yet: a proof whose window ends in a few minutes (never past the whole window's),
  // a few a day on each target (`UNSAVED_CHAT_PROOFS_A_DAY`), a chat on a computer that holds the phone
  // still counting for the phone once the computer's are used.
  const windowMs = adTerms(await readCloudSettings(env)).windowMinutes * 60_000;
  const targetAt = Math.min(now, now - windowMs + UNSAVED_CHAT_WINDOW_MS);
  return countAdProof(env, account, { chatId: input.chatId, turnId: `new:${input.messageId}`, kind: "sent", freeModel, targetAt, messageId: input.messageId, message: { unsaved: true }, ...targets }, now);
}

/**
 * Pricing v3: a person sent a message in a chat that uses DAEX Cloud (a chat on
 * one of the account's cloud computers, or one that holds its cloud iPhone).
 * The proof restarts that computer's or phone's ad window (`adPrice.ts`). Not
 * found while Pricing v3 doesn't reach the account: apps send it only while
 * the account state has `pricing`.
 */
export async function handleSent(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  if (!(await v3ForSent(env, userId, now))) return notFound();
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const ids = proofIds(body.chatId, body.messageId);
  if (!ids) return badRequest("Name the chat and the message.");
  const account = await loadAccount(env, userId, now);
  const { noRoom: _noRoom, ...answer } = await proveSent(env, request, account, { instanceId: body.instanceId, phoneId: body.phoneId, ...ids }, now, waitUntil);
  return json(answer satisfies CloudAdProofAnswer);
}

/**
 * A person's start this long after its computer woke still counts: the app
 * sends it before the start, and a slow request can land just after.
 */
export const PERSON_START_GRACE_MS = 2 * 60_000;

/**
 * Pricing v3: a person pressed Start, Wake or Try again on one of the
 * account's cloud computers (`CloudAdStartedRequest`), before the app starts
 * it. It counts as a message the person sent there (`countAdProof`, by the
 * same rule: backed, covered, or opening a window while there is room), with
 * the whole window from now, so the wake that follows, or a Mac's first
 * minute on, has the price with ads. Ads must hold here, as for `/sent`;
 * nothing from the network of the account's own cloud computers; never for a
 * computer awake longer than `PERSON_START_GRACE_MS`. Not found while Pricing
 * v3 doesn't reach the account. A CLI, an agent, an automation and every
 * server-side wake never send it, so they keep the full price until a
 * person's message.
 */
export async function handleStarted(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  // A press is rare (never one per message): the setting is read fresh, not from `/sent`'s isolate copy.
  if (!(await pricingV3Reaches(env, userId, await pricingV3Mode(env)))) return notFound();
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const startId = shortString(body.startId, 120);
  if (!startId || !ROW_ID.test(startId) || typeof body.instanceId !== "string" || !body.instanceId) return badRequest("Name the computer and the start.");
  const account = await loadAccount(env, userId, now);
  const answer = (value: CloudAdProofAnswer) => json(value satisfies CloudAdProofAnswer);
  const off = await adsOffHere(env, request, account, now);
  if (off) return answer({ counted: false, reason: off });
  const computer = await ownCloudComputer(env, userId, body.instanceId);
  if (!computer) return answer({ counted: false, reason: "not_cloud" });
  // Awake a while already: no start of the person's (an agent's or an automation's wake, another device's earlier).
  if (computer.awake_since != null && isMeteredStatus(computer.status) && now - computer.status_changed_at > PERSON_START_GRACE_MS) {
    return answer({ counted: false, reason: "awake" });
  }
  const targets = { instanceId: computer.instance_id, phoneId: null };
  const asn = requestNetwork(request);
  const network = await cloudNetworkOf(env, userId, asn, now);
  if (network === "own") {
    await noteUnverified(env, account, targets, asn, now, waitUntil);
    return answer({ counted: false, reason: "unverified" });
  }
  if (network === "cloud") await noteCloudNetworkProof(env, account, asn, now, waitUntil);
  const messageId = `${PERSON_START_PREFIX}${startId}`;
  const { noRoom: _noRoom, ...counted } = await countAdProof(env, account, {
    chatId: `start:${computer.instance_id}`, turnId: `msg:${messageId}`, kind: "sent", freeModel: false, messageId,
    message: { unsaved: false, start: true }, ...targets,
  }, now);
  return answer(counted);
}

/**
 * One message counts once, whatever chat id it came under: a chat saved after
 * it came (`new:` then `msg:`), covered or not (`cov:`), or a new lane's first message, counted at its
 * launch under the launch id, then sent again by the app under its chat's.
 */
async function messageCounted(env: GravityEnv, userId: string, messageId: string): Promise<boolean> {
  const hit = await env.DB.prepare("select 1 as hit from cloud_ad_proofs where user_id = ? and turn_id in (?, ?, ?) limit 1")
    .bind(userId, ...messageTurnIds(messageId)).first<{ hit: number }>();
  return hit != null;
}

/** A person's first message that makes a new computer (`routes.ts` `createComputer`): its proof, before the computer exists. */
export type FirstMessageProof = { request: Request; chatId: string; messageId: string };

/**
 * Pricing v3: the rates a new computer of `size` starts at when `proof` (a
 * person's first message: a launch's, or an app's create with `adProof`) will
 * count for it: it runs at the ad rate from its first minute. No rates when it
 * won't (Pricing v3 or ads not reaching the account, ads off, no ads here, the
 * network of the account's own computers, a message already counted, no room
 * for another window-opening message, `noRoom`, or the day's proofs used,
 * `dayFull`, `firstMessageRoom`, so a refusal can say which), and the create
 * checks hours at the full rate as before. The reservation checks that room
 * again in its own write. Never fails the create.
 */
export async function firstMessageRate(env: GravityEnv, account: AccountRow, size: CloudSize, proof: FirstMessageProof, now: number, waitUntil?: CloudWaitUntil): Promise<{ rates: V3Rate | null; noRoom?: true; dayFull?: true }> {
  const none = { rates: null };
  try {
    const settings = await readCloudSettings(env);
    if ((await pricingV3Mode(env, settings)) === "off") return none;
    const { ctx } = await adContextFor(env, account);
    if (!ctx.v3) return none;
    const who = sponsoredRequester(proof.request);
    if (await blockedReason(env, account, who.country, undefined, true)) return none;
    const consent = await honorGpc(env, account, await readConsent(env, account.user_id), who, now);
    if (!adsOnHere(env, consent, account, who, knowsPricingV3(proof.request), now)) return none;
    if (await messageCounted(env, account.user_id, proof.messageId)) return none;
    // The day's proofs used is no want of room: only the account's window-opening messages are (`noRoom`).
    const { day, room } = firstMessageRoom(account.user_id, now);
    const read = await env.DB.prepare(`select (${day.sql}) as day, (${room.sql}) as room`).bind(...day.binds, ...room.binds).first<{ day: number; room: number }>();
    if (!read) return none;
    if (!read.day) return { rates: null, dayFull: true };
    if (!read.room) return { rates: null, noRoom: true };
    const asn = requestNetwork(proof.request);
    const network = await cloudNetworkOf(env, account.user_id, asn, now);
    if (network === "own") {
      await noteUnverified(env, account, { instanceId: null, phoneId: null }, asn, now, waitUntil);
      return none;
    }
    if (network === "cloud") await noteCloudNetworkProof(env, account, asn, now, waitUntil);
    return { rates: computerRatesMilli({ type: size.type, cpu: size.cpu, memory_gb: size.memoryGb, multiplier_milli: size.multiplierMilli, ad_full_milli: null }, ctx) };
  } catch (error) {
    reportCloudFailure("cloud.ad_price.first_message_failed", { message: error instanceof Error ? error.message : "unknown" });
    return none;
  }
}

export const proofIds = (chatValue: unknown, messageValue: unknown): { chatId: string; messageId: string } | null => {
  const chatId = shortString(chatValue, 160);
  const messageId = shortString(messageValue, 150);
  // A person's start's id (`handleStarted`) is never a message's.
  return chatId && ROW_ID.test(chatId) && messageId && ROW_ID.test(messageId) && !messageId.toLowerCase().startsWith(PERSON_START_PREFIX) ? { chatId, messageId } : null;
};

/**
 * A person's message that wakes `computer` while the account has no credits
 * (`routes.ts`: `/start` with `adProof`, and the chat queue): counted first as
 * that message's proof, so a Small on Free with ads on wakes at the price with
 * ads. The caller checks the wake again after, and says so when the message
 * was refused only for want of room (`noRoom`). Never fails the wake.
 */
export async function proveWakeMessage(env: GravityEnv, request: Request, account: AccountRow, computer: Pick<ComputerRow, "instance_id">, chatValue: unknown, messageValue: unknown, now: number, waitUntil?: CloudWaitUntil): Promise<ProofAnswer | null> {
  const ids = proofIds(chatValue, messageValue);
  if (!ids) return null;
  try {
    if (!(await pricingV3Reaches(env, account.user_id, await pricingV3Mode(env)))) return null;
    return await proveSent(env, request, account, { instanceId: computer.instance_id, phoneId: null, ...ids }, now, waitUntil);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.wake_proof_failed", { message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}
