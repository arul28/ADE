import { ADE_FREE_MODELS, adeFreeModelByAlias, adeFreeModelById, type AdeFreeModel } from "../../../desktop/src/shared/adeFreeModels";
import { readBoundedBody } from "../sinkUtils";
import type { CloudWaitUntil } from "./analytics";
import {
  CLOUD_FREE_MODELS_CHAT_HEADER,
  CLOUD_FREE_MODELS_TERMS_VERSION,
  CLOUD_PATHS,
  type CloudFreeModelsErrorCode,
  type CloudFreeModelsState,
  type CloudSponsoredConsent,
} from "./contract";
import {
  ALL,
  accountEmailHash,
  clientIp,
  clientUa,
  countStatement,
  countUnder,
  gravitySessionId,
  hashedEmailFor,
  readDevice,
  sponsoredFormatOf,
  type GravityEnv,
} from "./gravity";
import {
  clearFreeViewers,
  FREE_MODELS_OLDEST_ANSWER_VERSION,
  freeYesHolds,
  honorFreeGpc,
  outsideInferenceCountries,
  readFreeConsent,
  shownFreeConsent,
  statedTermsVersion,
  yesNamesOtherProviders,
} from "./freeModelsConsent";
import { ROW_ID, UNREADABLE_REQUEST_MESSAGE, badRequest, json, readJson, shortString } from "./http";
import { utcDay } from "./plans";
import { readCloudSettings, type CloudSettings } from "./settings";
import { gpcOptsOut, sponsoredRequester, type SponsoredRequester } from "./sponsoredConsent";
import { inferenceReaches, inferenceSwitch, type InferenceSwitch } from "./sponsoredSwitch";
import { freeModelsHoldOf, freeModelsLockOf, settleForFreeModels, type FreeModelsLockFields } from "./freePlanGithub";
import { markThrottle, meterCallStatement, meterTokensStatement, readFreeModelMeter, throttleOf } from "./freeModelsMeter";
import {
  FALLBACK_STICKY_MS,
  fallbackFetch,
  fallbackLimits,
  fallbackMode,
  fallbackRequest,
  giveBackFallback,
  keyRefused,
  logFallback,
  noteFallbackRefused,
  realCostMicros,
  reserveFallback,
  settleFallback,
  worstCaseMicros,
  type FallbackLimits,
} from "./freeModelsFallback";
import { loadAccount, logCloud, reportCloudFailure, takeRequest, type AccountRow } from "./store";

/**
 * ADE Free Models: Gravity's hosted models (inference.trygravity.ai), paid
 * for by the sponsored cards in the chats that use them, on any plan and any
 * machine. OpenCode runs them through its OpenAI-compatible provider
 * `ade-free`, pointed here with the account's own sign-in; this Worker holds
 * Gravity's key, checks every rule on every call, and forwards the call with
 * what Gravity needs to pay for it: the chat's session (the same one its cards
 * use), the person's hashed email, and the address of the person watching
 * (never the address of the machine the chat runs on).
 *
 * A call goes only when all hold, in this order:
 * - the switch: the `gravity_inference` setting held under `GRAVITY_INFERENCE`,
 *   both keys set, and `all` reaching non-testers only while ads are live;
 * - the Free plan's GitHub rule (`freePlanGithub.ts` `freeModelsHoldOf`): a
 *   Free account with no card on file needs a GitHub account 30 days old, not
 *   used by another ADE account. Locked otherwise (`free_models_locked`); a
 *   card saved with no charge, or a paid plan, unlocks them;
 * - the account's yes to the ADE Free Models sheet, for the current terms;
 * - someone has the chat open in ADE (`POST /seen` from their device): a
 *   record no older than 10 minutes, or a turn still running (a call in the
 *   last 5 minutes) with a record no older than an hour. Automations,
 *   scheduled wakes and chats nobody watches get nothing;
 * - the watcher is in Gravity's countries (`GRAVITY_INFERENCE_COUNTRIES`);
 * - cards (`freeModelsMeter.ts`): an account that keeps calling with no card
 *   asked for in these chats is slowed to 2 calls a minute (a 429 with
 *   `retry-after`, which OpenCode waits out), then paused
 *   (`free_models_no_cards`) until its next card request;
 * - the account's minute, ADE's minute (both a 429 with `retry-after`, which
 *   OpenCode waits out), and the account's day (a refusal).
 *
 * A call that passed all of them and that Gravity's capacity refused (ADE's
 * minute, or Gravity's retry-safe busy answer) may go to the paid fallback
 * (`freeModelsFallback.ts`) instead, under its own dollar limits; a chat it
 * served stays there for a few minutes. With no room there, the call gets
 * the same answer it gets without it.
 *
 * Refusals are OpenAI-shaped errors with ADE's words and a
 * `CloudFreeModelsErrorCode`. Only Gravity's own retry-safe 429, a slowed
 * account's 429 and the two minute limits' 429s are 429s: OpenCode's client
 * retries 429 and 5xx answers, so everything else is a 4xx it shows at once.
 */

/** Gravity's own id for each ADE Free Model. A model can move here without an app release. */
const GRAVITY_MODELS: Record<string, string> = {
  "deepseek-v4.1-flash": "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
  "glm-5.3-flash": "@cf/zai-org/glm-5.3-flash",
};

const DEFAULT_INFERENCE_BASE = "https://inference.trygravity.ai/v1";
/** Gravity's request size limit. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
/** Gravity's output limit per call. */
const MAX_OUTPUT_TOKENS = 65_536;
/** Calls one account may make a UTC day: under the partner's limit for one person. */
const ACCOUNT_DAILY_REQUESTS = 2_900;
/** A person "has the chat open" when a device of theirs said so this recently. */
const VIEWER_FRESH_MS = 10 * 60_000;
/** A turn still running: its last call this recently, with the person's record no older than `RUNNING_VIEWER_MS`. */
const RUNNING_TURN_MS = 5 * 60_000;
const RUNNING_VIEWER_MS = 60 * 60_000;
/** A streamed line longer than this is never the usage line: it isn't kept to be read. */
const MAX_WATCHED_LINE_CHARS = 64_000;

/** An answer as an OpenAI error, which OpenCode shows as it is. */
const openAiError = (code: string, message: string, status: number, type = "invalid_request_error"): Response =>
  json({ error: { message, type, code } }, status);

const MESSAGES: Record<CloudFreeModelsErrorCode, string> = {
  free_models_off: "DAEX Free Models aren't available right now.",
  free_models_consent: "Turn on DAEX Free Models in DAEX first.",
  free_models_country: "DAEX Free Models are available only in the US and Canada for now.",
  free_models_not_watched: "DAEX Free Models run only while you have this chat open in DAEX. Open the chat to continue.",
  free_models_limit: "You've used DAEX Free Models a lot in a short time. Try again in a minute.",
  free_models_unknown_model: "That isn't one of the DAEX Free Models.",
  free_models_too_large: "This request is too large for DAEX Free Models (8 MB at most).",
  free_models_unavailable: "DAEX Free Models couldn't answer just now. Try again soon.",
  free_models_locked: "Add a card (no charge) in DAEX to unlock DAEX Free Models.",
  // Its opening words are how older apps know this refusal (`adeFreeModelsRefusal.ts`, the iPhone's `CloudSponsored.swift`): keep them.
  free_models_no_cards: "DAEX Free Models are paid for by the ads in your chats. They are paused because no ad was asked for during a long stretch of work. Send a message with this chat on screen in DAEX: the ad it asks for brings them back.",
};
const STATUS: Record<CloudFreeModelsErrorCode, number> = {
  free_models_off: 403,
  free_models_consent: 403,
  free_models_country: 403,
  free_models_not_watched: 403,
  free_models_limit: 403,
  free_models_unknown_model: 400,
  free_models_too_large: 413,
  // 424, never a 5xx: OpenCode would send the same call again.
  free_models_unavailable: 424,
  free_models_locked: 403,
  free_models_no_cards: 403,
};

/**
 * The 429s OpenCode waits out. Short sentences: the desktop's retry row shows
 * them with the wait after them ("… Next try in 37 s.").
 */
/** A slowed account's (`free_models_no_cards`). */
const SLOWED_MESSAGE = "DAEX Free Models are slowed because no ad was asked for during a long stretch of work. Keep this chat on screen in DAEX; after this reply, your next message there brings back full speed.";
/** The account's minute (`free_models`). */
const ACCOUNT_MINUTE_MESSAGE = "DAEX Free Models are at this account's limit for the minute.";
/** Every account's minute together (`free_models_all`). */
const BUSY_MESSAGE = "DAEX Free Models are busy.";

/** `/cloud/free-models/*`, or null for any other path. */
export async function routeFreeModels(request: Request, path: string, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response | null> {
  if (path === CLOUD_PATHS.freeModelsChat) {
    if (request.method !== "POST") return openAiError("not_found", "Use POST for chat completions.", 404);
    return handleChat(request, env, userId, now, waitUntil);
  }
  if (path === CLOUD_PATHS.freeModelsModels) {
    if (request.method !== "GET") return openAiError("not_found", "Use GET for the model list.", 404);
    return handleModels(env, userId);
  }
  if (path === CLOUD_PATHS.freeModelsConsent || path === CLOUD_PATHS.freeModelsSeen) {
    const allowed = path === CLOUD_PATHS.freeModelsConsent ? "PUT" : "POST";
    if (request.method !== allowed) return null;
    if (!(await takeRequest(env, userId, "free_models_seen", now))) {
      return json({ error: { code: "rate_limited", message: "Too many requests from this account in the last minute. Try again in a minute." } }, 429);
    }
    return path === CLOUD_PATHS.freeModelsConsent ? handleConsent(request, env, userId, now, waitUntil) : handleSeen(request, env, userId, now, waitUntil);
  }
  return null;
}

/**
 * The account state's `freeModels`: undefined while the switch doesn't reach
 * this account (or a key is missing), so a client shows none of them.
 */
export async function freeModelsAccountState(env: GravityEnv, account: AccountRow, who: SponsoredRequester, now: number): Promise<CloudFreeModelsState | undefined> {
  // No key: no read at all (the account state is polled).
  if (!env.GRAVITY_INFERENCE_KEY?.trim() || !env.GRAVITY_API_KEY?.trim()) return undefined;
  const settings = await readCloudSettings(env);
  const inference = await inferenceSwitch(env, settings);
  if (!(await inferenceReaches(env, account.user_id, inference))) return undefined;
  return stateOf(env, account, who, now, inference, settings);
}

/**
 * The state every client reads. `locked` and `throttle` are the server's
 * answer: a client shows the rows locked, or a calm notice, and never
 * decides either itself.
 */
async function stateOf(env: GravityEnv, account: AccountRow, who: SponsoredRequester, now: number, inference: InferenceSwitch, settings: CloudSettings): Promise<CloudFreeModelsState> {
  const userId = account.user_id;
  // A browser's Global Privacy Control from the US opts the whole account out.
  const consent = await honorFreeGpc(env, userId, await readFreeConsent(env, userId), who, now);
  const outside = outsideInferenceCountries(env, who.country);
  const [locked, meter] = await Promise.all([freeModelsLockOf(env, account), readFreeModelMeter(env, userId)]);
  const throttle = throttleOf(meter, now);
  return {
    modelIds: ADE_FREE_MODELS.map((model) => model.id),
    available: !outside,
    ...(outside ? { reason: "country" as const } : {}),
    consent: shownFreeConsent(consent, who),
    // The cards in these chats show where the account's sponsored cards do: its A/B arm, the same on every machine.
    format: await sponsoredFormatOf(env, userId, settings, now, !outside),
    test: !inference.live,
    ...(locked ? { locked } : {}),
    ...(throttle ? { throttle } : {}),
  };
}

/**
 * The person's answer to the sheet, on every machine. A yes keeps the SHA-256
 * of the account's email now (Gravity needs it on every call) and the terms
 * it was given for; a no keeps nothing of it, and where the person watched
 * from goes in the same transaction. A yes saves only over the answer it
 * read: a no saved meanwhile, on another screen while the email was read,
 * holds. A no saves while the switch is off too.
 */
async function handleConsent(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const consent: CloudSponsoredConsent | null = body.consent === "granted" || body.consent === "declined" ? body.consent : null;
  if (!consent) return badRequest("Say granted or declined.");
  const settings = await readCloudSettings(env);
  const inference = await inferenceSwitch(env, settings);
  const reaches = await inferenceReaches(env, userId, inference);
  if (!reaches && consent === "granted") return refusal("free_models_off", 404);
  const who = sponsoredRequester(request);
  if (consent === "granted" && outsideInferenceCountries(env, who.country)) return refusal("free_models_country");
  const before = await readFreeConsent(env, userId);
  const emailHash = consent === "granted" ? await accountEmailHash(env, userId) : null;
  const guard = consent === "declined" ? "" : before ? " where cloud_free_model_consent.decided_at = ?" : " where 0";
  // A yes keeps the terms the app showed; one from an older app never lowers a newer yes. A no keeps none of it.
  const write = env.DB.prepare(`
    insert into cloud_free_model_consent (user_id, consent, email_hash, decided_at, country, region, gpc, terms_version) values (?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (user_id) do update set consent = excluded.consent, email_hash = excluded.email_hash, decided_at = excluded.decided_at,
      country = excluded.country, region = excluded.region, gpc = excluded.gpc,
      terms_version = case when excluded.consent = 'granted' and cloud_free_model_consent.consent = 'granted'
        then max(cloud_free_model_consent.terms_version, excluded.terms_version) else excluded.terms_version end${guard}
  `).bind(
    userId, consent, emailHash, now, who.country, who.region,
    // A yes from a browser that sends Global Privacy Control is the person's own choice: it holds there.
    consent === "granted" && gpcOptsOut(who) ? 1 : 0,
    consent === "granted" ? statedTermsVersion(body.termsVersion) : CLOUD_FREE_MODELS_TERMS_VERSION,
    ...(guard && before ? [before.decided_at] : []),
  );
  const [saved] = consent === "declined" ? await env.DB.batch([write, clearFreeViewers(env, userId)]) : [await write.run()];
  if (saved?.meta?.changes) logCloud("cloud.free_models.consent", { consent });
  if (!reaches) {
    return json({ modelIds: [], available: false, reason: "unavailable", consent: "declined", format: "below_reply", test: true } satisfies CloudFreeModelsState);
  }
  // Answered with the lock as it is now: the yes may come before or after the card.
  const account = await loadAccount(env, userId, now);
  await settleForFreeModels(env, account, { now, waitUntil: waitUntilOr(waitUntil) });
  return json(await stateOf(env, account, who, now, inference, settings));
}

const waitUntilOr = (waitUntil?: CloudWaitUntil): CloudWaitUntil => waitUntil ?? ((work) => { void work; });

/**
 * A person has this ADE Free Models chat open, on this device, from here.
 * Kept only while the account's yes holds: it is the address Gravity gets
 * with the chat's calls (the person's, never the chat machine's) and the
 * proof someone watches.
 */
async function handleSeen(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const chatId = shortString(body.chatId, 160);
  const device = readDevice(body.device);
  if (!chatId || !isChatId(chatId) || !device) return badRequest("Name the chat and the device.");
  const ip = clientIp(request);
  if (!ip || !(await inferenceReaches(env, userId, await inferenceSwitch(env)))) return json({ ok: false });
  const who = sponsoredRequester(request);
  // A browser's Global Privacy Control from the US opts the whole account out (and clears every record).
  const consent = await honorFreeGpc(env, userId, await readFreeConsent(env, userId), who, now);
  if (!freeYesHolds(consent, who)) return json({ ok: false });
  // Written only while the answer is still yes, in the same statement: a no that lands meanwhile wins.
  await env.DB.prepare(`
    insert into cloud_free_model_viewers (user_id, chat_id, ip, ua, device_type, os, os_version, tracking, country, region, seen_at)
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    where exists (select 1 from cloud_free_model_consent where user_id = ? and consent = 'granted' and terms_version >= ?)
    on conflict (user_id, chat_id) do update set ip = excluded.ip, ua = excluded.ua, device_type = excluded.device_type,
      os = excluded.os, os_version = excluded.os_version, tracking = excluded.tracking, country = excluded.country,
      region = excluded.region, seen_at = excluded.seen_at
  `).bind(
    userId, chatId, ip, clientUa(request, device), device.type, device.os, device.osVersion ?? null, device.tracking ?? null, who.country, who.region, now,
    userId, FREE_MODELS_OLDEST_ANSWER_VERSION,
  ).run();
  // The GitHub rule is settled here too, so an account that never read its state is held before its first call.
  await settleForFreeModels(env, await loadAccount(env, userId, now), { now, waitUntil: waitUntilOr(waitUntil) });
  return json({ ok: true });
}

/** `GET /v1/models`: the ADE Free Models by the names OpenCode calls them. */
async function handleModels(env: GravityEnv, userId: string): Promise<Response> {
  if (!(await inferenceReaches(env, userId, await inferenceSwitch(env)))) return refusal("free_models_off");
  return json({
    object: "list",
    data: ADE_FREE_MODELS.map((model) => ({ id: model.alias, object: "model", created: 0, owned_by: "ade-free" })),
  });
}

const refusal = (code: CloudFreeModelsErrorCode, status = STATUS[code], message = MESSAGES[code]): Response => openAiError(code, message, status);

type ViewerRow = { ip: string | null; ua: string | null; os: string | null; tracking: string | null; country: string | null; seen_at: number };
/** No request's Global Privacy Control is read here: the call comes from the chat's machine, and a record exists only after a yes that held on the person's device. */
const MACHINE: SponsoredRequester = { country: null, region: null, gpc: false };

/** One model call, checked in the order the module comment lists, then sent to Gravity. */
async function handleChat(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  // Counts after the answer: with no `waitUntil` (a test), the caller waits for them.
  const keep = (work: Promise<unknown>): Promise<unknown> => {
    const settled = work.catch((error: unknown) => reportCloudFailure("cloud.free_models.count_failed", { message: error instanceof Error ? error.message : "unknown" }));
    if (!waitUntil) return settled;
    waitUntil(settled);
    return Promise.resolve();
  };
  const refuse = (code: CloudFreeModelsErrorCode, message?: string, status = STATUS[code]): Response => {
    void keep(countStatement(env, utcDay(now), ALL, `fm_refused:${code}`).run());
    return refusal(code, status, message);
  };

  // One read of the switches for the call: DAEX Free Models' and their fallback's.
  const settings = await readCloudSettings(env);
  const inference = await inferenceSwitch(env, settings);
  if (!(await inferenceReaches(env, userId, inference))) return refuse("free_models_off");
  // The stored hold (settled at the account read and each `/seen`): no GitHub call here. No row yet: nothing settled.
  const lockFields = await env.DB.prepare("select plan, stripe_status, free_github_hold, free_card_unlocked_at, stripe_subscription_id from cloud_accounts where user_id = ?")
    .bind(userId).first<FreeModelsLockFields>();
  if (!lockFields || freeModelsHoldOf(lockFields)) return refuse("free_models_locked");
  const consent = await readFreeConsent(env, userId);
  if (!freeYesHolds(consent, MACHINE)) return refuse("free_models_consent");
  const chatId = shortString(request.headers.get(CLOUD_FREE_MODELS_CHAT_HEADER), 160);
  if (!chatId || !isChatId(chatId)) return refuse("free_models_not_watched", "DAEX Free Models run only in a DAEX chat.");
  const readViewer = () => env.DB.prepare("select ip, ua, os, tracking, country, seen_at from cloud_free_model_viewers where user_id = ? and chat_id = ?")
    .bind(userId, chatId).first<ViewerRow>();
  const [found, chat, meter] = await Promise.all([
    readViewer(),
    env.DB.prepare("select last_at, fallback_since from cloud_free_model_chats where user_id = ? and chat_id = ?").bind(userId, chatId).first<{ last_at: number; fallback_since: number | null }>(),
    readFreeModelMeter(env, userId),
  ]);
  // A chat nobody reported yet may be the one a person just launched on DAEX Cloud (`noteFreeModelLaunch`).
  // Read again after the claim, won or lost: a `/seen` for this chat may have landed meanwhile.
  let viewer = found;
  if (!viewer && !chat) {
    await claimLaunchViewer(env, userId, chatId, now);
    viewer = await readViewer();
  }
  if (!viewer?.ip || !watched(viewer, chat, now)) return refuse("free_models_not_watched");
  // The person's country, from their device: the chat's machine may be anywhere.
  if (outsideInferenceCountries(env, viewer.country)) return refuse("free_models_country");
  // Gravity needs the hashed email on every call. An iPhone without tracking allowed sends none (`hashedEmailFor`).
  const emailHash = hashedEmailFor(viewer, consent.email_hash);
  if (!emailHash) {
    return refuse("free_models_consent", consent.email_hash
      ? "DAEX Free Models need tracking allowed for DAEX on the iPhone watching this chat (iOS Settings > Privacy > Tracking)."
      : "DAEX couldn't read your account's email when you turned on DAEX Free Models. Turn them off and on again in DAEX.");
  }
  // No card asked for in too long: paused, or slowed to a few calls a minute across every chat.
  const throttle = throttleOf(meter, now);
  if (throttle) {
    void keep(markThrottle(env, userId, throttle, now).then((first) => (first ? countStatement(env, utcDay(now), ALL, `fm_${throttle}`).run() : null)));
    if (throttle === "paused") {
      // The refused reply still asks for its ad, and that request is what lifts the pause: the chat must
      // read as one these models serve today (`freeModelAdGate`), a new chat's first reply included, and
      // an old one whose last call was more than a day ago too.
      await env.DB.prepare(`
        insert into cloud_free_model_chats (user_id, chat_id, first_at, last_at, requests) values (?, ?, ?, ?, 0)
        on conflict (user_id, chat_id) do update set last_at = max(last_at, excluded.last_at)
      `).bind(userId, chatId, now, now).run();
      return refuse("free_models_no_cards");
    }
    if (!(await takeRequest(env, userId, "free_models_slowed", now))) return untilNextMinute(refuse("free_models_no_cards", SLOWED_MESSAGE, 429), now);
  }
  const day = utcDay(now);
  // The minute's limits wait, they don't fail the turn: a 429 OpenCode waits out until the window frees.
  if (!(await takeRequest(env, userId, "free_models", now))) return untilNextMinute(refuse("free_models_limit", ACCOUNT_MINUTE_MESSAGE, 429), now);
  // The paid fallback (`freeModelsFallback.ts`), never for an account the meter slowed or paused. Its day's
  // limits are read only for a call that may use it.
  let limits: FallbackLimits | null | undefined;
  // Only for a yes to terms that name other providers; an older yes keeps the call on Gravity.
  const fallbackOn = async (): Promise<FallbackLimits | null> =>
    (limits === undefined ? (limits = throttle || !yesNamesOtherProviders(consent) ? null : await fallbackLimits(env, now, settings)) : limits);
  // The fallback first, while there is room: at `only`, every call; otherwise a chat whose present stretch on the
  // fallback started in the last few minutes (a change of upstream loses the prompt cache). Past that, its next
  // call tries Gravity first.
  const only = Boolean(env.OPENROUTER_FREE_MODELS_KEY?.trim()) && fallbackMode(env, settings) === "only";
  const inStretch = chat?.fallback_since != null && now - chat.fallback_since <= FALLBACK_STICKY_MS;
  const sticky = (only || inStretch) && (await fallbackOn()) != null;
  const busy = () => untilNextMinute(refuse("free_models_limit", BUSY_MESSAGE, 429), now);
  // Every account's minute at Gravity. Once it is used, a call may still go to the fallback, after every other rule.
  const gravityFull = !sticky && !(await takeRequest(env, ALL, "free_models_all", now));
  if (gravityFull && !(await fallbackOn())) return busy();
  // The day's limit is a refusal: waiting would hold the turn until midnight.
  if (!(await countUnder(env, day, userId, "fm_request", ACCOUNT_DAILY_REQUESTS))) {
    return refuse("free_models_limit", "You've used today's DAEX Free Models. They come back at midnight UTC.");
  }
  /** A call that went to no upstream gives its place in the account's day back. */
  const giveBackDay = () => env.DB.prepare("update cloud_sponsored_days set count = count - 1 where day = ? and user_id = ? and kind = 'fm_request' and count > 0")
    .bind(day, userId).run();

  const read = await readBoundedBody(request, MAX_REQUEST_BYTES).catch(() => null);
  if (!read) return refuse("free_models_unavailable", UNREADABLE_REQUEST_MESSAGE, 400);
  if (!read.ok) return refuse("free_models_too_large");
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(read.text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return openAiError("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
  }
  const model = typeof body.model === "string" ? adeFreeModelByAlias(body.model) ?? adeFreeModelById(body.model) : null;
  const gravityModel = model ? GRAVITY_MODELS[model.alias] : undefined;
  if (!model || !gravityModel) return refuse("free_models_unknown_model");
  const outgoing = gravityBody(body, gravityModel, {
    session_id: await gravitySessionId(userId, chatId),
    email_hash: emailHash,
    user_ip: viewer.ip,
  });

  // Before the call, once whichever upstream it goes to: the chat's cards follow (`gravity.ts` `freeModelAdGate`),
  // and a turn that runs on keeps its window.
  let counted = false;
  const countCall = async (): Promise<void> => {
    if (counted) return;
    counted = true;
    await env.DB.batch([
      env.DB.prepare(`
        insert into cloud_free_model_chats (user_id, chat_id, first_at, last_at, requests, last_model) values (?, ?, ?, ?, 1, ?)
        on conflict (user_id, chat_id) do update set last_at = excluded.last_at, requests = requests + 1, last_model = excluded.last_model
      `).bind(userId, chatId, now, now, model.alias),
      countStatement(env, day, ALL, "fm_request"),
      meterCallStatement(env, userId, now),
    ]);
  };

  /**
   * The call on the paid fallback: its answer, or null when the fallback
   * can't take it (off, no room, a call it doesn't take, its upstream busy or
   * down), which leaves the call the answer it gets without the fallback.
   * Tried once per call at most.
   */
  let triedFallback = false;
  const viaFallback = async (): Promise<Response | null> => {
    if (triedFallback) return null;
    triedFallback = true;
    const on = await fallbackOn();
    const sent = on ? fallbackRequest(body, model) : null;
    const worst = sent ? worstCaseMicros(model.alias, sent) : null;
    if (!on || !sent || worst == null) return null;
    const reservation = await reserveFallback(env, userId, worst, on, now, waitUntilOr(waitUntil));
    if (!reservation) {
      logFallback("no_room");
      return null;
    }
    try {
      await countCall();
    } catch (error) {
      await keep(giveBackFallback(env, reservation));
      throw error;
    }
    let answer: Response;
    try {
      answer = await fallbackFetch(env, sent.json, sent.stream, request.signal);
    } catch (error) {
      // Never reached the upstream (or it never answered): the reservation goes back.
      await keep(giveBackFallback(env, reservation));
      if (request.signal?.aborted) return openAiError("cancelled", "The request was cancelled.", 499);
      reportCloudFailure("cloud.free_models.fallback_unreachable", { message: error instanceof Error ? error.message : "unknown" });
      return null;
    }
    if (!answer.ok) {
      // Refused before any work: nothing was spent.
      await keep(giveBackFallback(env, reservation));
      const refused = await readRefusal(answer);
      logFallback("refused", { status: refused.status, code: refused.code });
      // DAEX's key or credit refused: the owner's to fix, never the end of the person's turn. The call waits
      // for Gravity, like the calls of the pause that follows.
      if (keyRefused(refused.status, answer.headers)) {
        await keep(noteFallbackRefused(env, refused.status, refused.code, now, waitUntilOr(waitUntil)));
        return null;
      }
      // Busy or down there too: the call waits for Gravity as it would have.
      if (refused.status === 402 || refused.status === 408 || refused.status === 429 || refused.status >= 500) return null;
      return upstreamRefusal(refused, model, refuse, "cloud.free_models.fallback_refused");
    }
    // A new stretch starts only when none is running: the window counts from its first call, never its last.
    await env.DB.prepare(`
      update cloud_free_model_chats set fallback_requests = fallback_requests + 1,
        fallback_since = case when fallback_since is null or fallback_since < ? then ? else fallback_since end
      where user_id = ? and chat_id = ?
    `).bind(now - FALLBACK_STICKY_MS, now, userId, chatId).run();
    // The reservation becomes the call's real cost, and its tokens count as any call's. Its usage never rides on
    // the chat's next card: that is Gravity's own calls' usage only.
    const ended = (usage: Record<string, unknown> | null, answerBytes: number) => keep((async () => {
      const real = realCostMicros(model.alias, usage, { requestBytes: sent.bytes, answerBytes, reserved: reservation.micros });
      await settleFallback(env, reservation, real, Date.now(), waitUntilOr(waitUntil));
      if (usage) await recordUsage(env, userId, chatId, null, usage, Date.now());
    })());
    const headers = { "content-type": answer.headers.get("content-type") ?? "application/json", "cache-control": "no-store" };
    if (!answer.body || !/text\/event-stream/i.test(headers["content-type"])) {
      const text = await answer.text().catch(() => "");
      let usage: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (parsed.usage && typeof parsed.usage === "object") usage = parsed.usage as Record<string, unknown>;
      } catch {
        // Not JSON: passed on as it came.
      }
      await ended(usage, new TextEncoder().encode(text).byteLength);
      return new Response(text, { status: answer.status, headers });
    }
    return new Response(watchedStream(answer.body, ended), { status: answer.status, headers });
  };

  if (sticky || gravityFull) {
    const answer = await viaFallback();
    if (answer) return answer;
    // A call that went nowhere keeps no place in the day.
    if (gravityFull) {
      if (!counted) await giveBackDay();
      return busy();
    }
    // The fallback first (`only`, or a chat in its stretch) and it couldn't take the call: Gravity, under every account's minute.
    if (!(await takeRequest(env, ALL, "free_models_all", now))) {
      if (!counted) await giveBackDay();
      return busy();
    }
  }
  await countCall();

  let upstream: Response;
  try {
    upstream = await fetch(`${(env.GRAVITY_INFERENCE_BASE?.trim() || DEFAULT_INFERENCE_BASE).replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GRAVITY_INFERENCE_KEY!.trim()}`,
        "content-type": "application/json",
        accept: outgoing.stream === true ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify(outgoing),
      // The person stopped the turn: Gravity stops too.
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal?.aborted) return openAiError("cancelled", "The request was cancelled.", 499);
    reportCloudFailure("cloud.free_models.gravity_unreachable", { message: error instanceof Error ? error.message : "unknown" });
    return refuse("free_models_unavailable");
  }
  if (!upstream.ok) {
    const refused = await readRefusal(upstream);
    // Gravity's capacity refused it (its retry-safe busy answer): the fallback may take it.
    if (refused.status === 429 && refused.code === "provider_rate_limited") {
      const answer = await viaFallback();
      if (answer) return answer;
    }
    return upstreamRefusal(refused, model, refuse, "cloud.free_models.gravity_refused");
  }

  const record = (usage: Record<string, unknown>, answeredModel: unknown) =>
    keep(recordUsage(env, userId, chatId, typeof answeredModel === "string" ? answeredModel.slice(0, 120) : gravityModel, usage, Date.now()));
  const headers = { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" };
  if (!upstream.body || !/text\/event-stream/i.test(headers["content-type"])) {
    const text = await upstream.text();
    try {
      const answer = JSON.parse(text) as Record<string, unknown>;
      if (answer.usage && typeof answer.usage === "object") await record(answer.usage as Record<string, unknown>, answer.model);
    } catch {
      // Not JSON: passed on as it came.
    }
    return new Response(text, { status: upstream.status, headers });
  }
  return new Response(upstream.body.pipeThrough(usageWatcher(record)), { status: upstream.status, headers });
}

/**
 * A refusal as a 429 OpenCode waits out: `retry-after` is the seconds until
 * the next minute, when the minute's windows (`takeRequest`) start over, so
 * the turn goes on, slowly, while the person watches. For a slowed account
 * and the two minute limits.
 */
function untilNextMinute(refusal: Response, now: number): Response {
  const waitMs = Math.max(1_000, Math.floor(now / 60_000) * 60_000 + 60_000 - now);
  const headers = new Headers(refusal.headers);
  headers.set("retry-after", String(Math.ceil(waitMs / 1000)));
  headers.set("retry-after-ms", String(waitMs));
  return new Response(refusal.body, { status: 429, headers });
}

/** A chat's id, never a launch's stand-in record (`launch:<id>`, in any case: SQLite's `like` ignores it). */
const isChatId = (chatId: string): boolean => ROW_ID.test(chatId) && !chatId.toLowerCase().startsWith(LAUNCH_VIEWER_PREFIX);

/** The stand-in record a person's ADE Cloud launch leaves until its chat reports itself. */
const LAUNCH_VIEWER_PREFIX = "launch:";
/** The user agent the iPhone app reports itself with (`hashedEmailFor` in `gravity.ts`). */
const IOS_APP_UA_PREFIX = "DAEX-iOS/";
/**
 * How long a launch's stand-in waits for its chat's first call: a new DAEX
 * Cloud computer can take this long to start, clone and run the chat.
 */
const LAUNCH_CLAIM_MS = 30 * 60_000;

/**
 * A person launched a chat on an ADE Free Model on ADE Cloud (`launches.ts`):
 * its chat id is made on the new computer, so its first call can come before
 * any device says the chat is open. The launch is that say: a stand-in
 * record with the launching device's address, which the launch's first new
 * chat takes over (`claimLaunchViewer`). Only while the account's yes holds;
 * never for an automation's or an agent's launch.
 */
export async function noteFreeModelLaunch(env: GravityEnv, userId: string, request: Request, launchId: string, now: number): Promise<void> {
  const ip = clientIp(request);
  if (!ip || !(await inferenceReaches(env, userId, await inferenceSwitch(env)))) return;
  const who = sponsoredRequester(request);
  const ua = request.headers.get("user-agent")?.trim().slice(0, 512) || null;
  // The iPhone app (a native Apple client) says nothing of its tracking answer here: the
  // stand-in reads as that app with none, so no hashed email goes until the phone reports
  // the chat itself (`hashedEmailFor`).
  const iPhoneApp = /CFNetwork|Darwin/.test(ua ?? "");
  await env.DB.prepare(`
    insert into cloud_free_model_viewers (user_id, chat_id, ip, ua, os, tracking, country, region, seen_at)
    select ?, ?, ?, ?, ?, null, ?, ?, ?
    where exists (select 1 from cloud_free_model_consent where user_id = ? and consent = 'granted' and terms_version >= ?)
    on conflict (user_id, chat_id) do update set ip = excluded.ip, ua = excluded.ua, os = excluded.os, tracking = null,
      country = excluded.country, region = excluded.region, seen_at = excluded.seen_at
  `).bind(
    userId, `${LAUNCH_VIEWER_PREFIX}${launchId}`, ip, iPhoneApp ? `${IOS_APP_UA_PREFIX}launch` : ua, iPhoneApp ? "ios" : null, who.country, who.region, now,
    userId, FREE_MODELS_OLDEST_ANSWER_VERSION,
  ).run();
}

/**
 * Gives a chat nobody reported the newest launch stand-in of the account from
 * the last `LAUNCH_CLAIM_MS`, once: the record becomes the chat's, seen at the
 * claim, and no other chat can use it. True when this chat took one.
 */
async function claimLaunchViewer(env: GravityEnv, userId: string, chatId: string, now: number): Promise<boolean> {
  const launch = await env.DB.prepare(`
    select chat_id from cloud_free_model_viewers where user_id = ? and chat_id glob 'launch:*' and seen_at >= ? order by seen_at desc limit 1
  `).bind(userId, now - LAUNCH_CLAIM_MS).first<{ chat_id: string }>();
  if (!launch) return false;
  // From the claim on, the usual windows run: the chat's own reports keep it watched.
  const moved = await env.DB.prepare("update or ignore cloud_free_model_viewers set chat_id = ?, seen_at = ? where user_id = ? and chat_id = ?")
    .bind(chatId, now, userId, launch.chat_id).run();
  return (moved.meta?.changes ?? 0) > 0;
}

/** Whether someone has the chat open: a fresh record, or a running turn with a recent one. */
function watched(viewer: ViewerRow, chat: { last_at: number } | null, now: number): boolean {
  if (now - viewer.seen_at <= VIEWER_FRESH_MS) return true;
  return chat != null && now - chat.last_at <= RUNNING_TURN_MS && now - viewer.seen_at <= RUNNING_VIEWER_MS;
}

/**
 * The call as Gravity takes it: its own model id, what it requires in place
 * of anything the client sent for them, no `n` or audio (Gravity has
 * neither), the output limit held to Gravity's, and the usage asked for on a
 * stream (so the chat's next card can carry it).
 */
function gravityBody(body: Record<string, unknown>, gravityModel: string, required: { session_id: string; email_hash: string; user_ip: string }): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model: gravityModel };
  delete out.n;
  delete out.audio;
  if (Array.isArray(out.modalities) && out.modalities.includes("audio")) delete out.modalities;
  for (const field of ["max_tokens", "max_completion_tokens"] as const) {
    if (out[field] === undefined) continue;
    const value = out[field];
    if (typeof value === "number" && Number.isFinite(value)) out[field] = Math.min(MAX_OUTPUT_TOKENS, Math.max(1, Math.floor(value)));
    else delete out[field];
  }
  if (out.stream === true) {
    const options = out.stream_options && typeof out.stream_options === "object" && !Array.isArray(out.stream_options) ? out.stream_options as Record<string, unknown> : {};
    out.stream_options = { ...options, include_usage: true };
  } else {
    delete out.stream_options;
  }
  return { ...out, ...required };
}

/**
 * Passes a stream through untouched, reading only its lines that carry a
 * `usage` object (the last chunk, with `include_usage`). `done` gets the
 * last one when the stream ends.
 */
function usageWatcher(done: (usage: Record<string, unknown>, model: unknown) => Promise<unknown>): TransformStream<Uint8Array, Uint8Array> {
  const lines = usageLines();
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      lines.push(chunk);
    },
    async flush() {
      const last = lines.end();
      if (last) await done(last.usage, last.model);
    },
  });
}

/**
 * `usageWatcher` for the paid fallback: `ended` runs once however the stream
 * ends (done, broken, or stopped by the person), with the last usage seen (or
 * null) and the UTF-8 bytes of the text the model wrote (content, reasoning,
 * tool calls), never fewer than its tokens, so the call's reservation is
 * always settled.
 */
function watchedStream(source: ReadableStream<Uint8Array>, ended: (usage: Record<string, unknown> | null, textBytes: number) => Promise<unknown>): ReadableStream<Uint8Array> {
  const lines = usageLines(true);
  const reader = source.getReader();
  let over = false;
  const finish = async () => {
    if (over) return;
    over = true;
    await ended(lines.end()?.usage ?? null, lines.textBytes());
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        await finish();
        controller.error(error);
        return;
      }
      if (next.done) {
        await finish();
        controller.close();
        return;
      }
      lines.push(next.value);
      controller.enqueue(next.value);
    },
    async cancel(reason) {
      await finish();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

/** Reads a stream's lines for the last one that carries a `usage` object, keeping no long line. */
function usageLines(countText = false) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let skipping = false;
  let textBytes = 0;
  let found: { usage: Record<string, unknown>; model: unknown } | null = null;
  const readLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const usage = /"usage"\s*:\s*\{/.test(line);
    if (!usage && !(countText && line.includes('"delta"'))) return;
    try {
      const chunk = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
      if (usage && chunk.usage && typeof chunk.usage === "object") found = { usage: chunk.usage as Record<string, unknown>, model: chunk.model };
      if (countText && Array.isArray(chunk.choices)) for (const choice of chunk.choices) textBytes += deltaText(choice, encoder);
    } catch {
      // Not a JSON line: nothing to read.
    }
  };
  return {
    push(chunk: Uint8Array) {
      // A line too long to read whole counts as text in full.
      if (skipping && countText) textBytes += chunk.byteLength;
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (skipping) {
          skipping = false;
          continue;
        }
        readLine(line);
      }
      if (pending.length > MAX_WATCHED_LINE_CHARS) {
        if (countText) textBytes += encoder.encode(pending).byteLength;
        pending = "";
        skipping = true;
      }
    },
    end(): { usage: Record<string, unknown>; model: unknown } | null {
      if (!skipping) readLine(pending + decoder.decode());
      pending = "";
      skipping = true;
      return found as { usage: Record<string, unknown>; model: unknown } | null;
    },
    textBytes: () => textBytes,
  };
}

/** The UTF-8 bytes of the text one streamed choice adds: content, reasoning and tool calls. */
function deltaText(choice: unknown, encoder: TextEncoder): number {
  const delta = choice && typeof choice === "object" ? (choice as Record<string, unknown>).delta : null;
  if (!delta || typeof delta !== "object") return 0;
  const d = delta as Record<string, unknown>;
  const parts: unknown[] = [d.content, d.reasoning ?? d.reasoning_content, d.refusal];
  if (d.reasoning == null && d.reasoning_content == null && Array.isArray(d.reasoning_details)) {
    for (const detail of d.reasoning_details) if (detail && typeof detail === "object") parts.push((detail as Record<string, unknown>).text, (detail as Record<string, unknown>).summary);
  }
  if (Array.isArray(d.tool_calls)) {
    for (const call of d.tool_calls) {
      const fn = call && typeof call === "object" ? (call as Record<string, unknown>).function : null;
      if (fn && typeof fn === "object") parts.push((fn as Record<string, unknown>).name, (fn as Record<string, unknown>).arguments);
    }
  }
  let total = 0;
  for (const part of parts) if (typeof part === "string") total += encoder.encode(part).byteLength;
  return total;
}

const tokenCount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/**
 * A call's tokens on the chat's row, and its usage in Gravity's ad `usage`
 * shape for the chat's next card (a Gravity call's only: `model` null for a
 * fallback call); the day's totals for the owner's report.
 */
async function recordUsage(env: GravityEnv, userId: string, chatId: string, model: string | null, usage: Record<string, unknown>, now: number): Promise<void> {
  const details = (usage.prompt_tokens_details ?? usage.input_tokens_details) as Record<string, unknown> | undefined;
  const inputTokens = tokenCount(usage.prompt_tokens ?? usage.input_tokens);
  const cachedInputTokens = Math.min(inputTokens, tokenCount(details?.cached_tokens ?? usage.cached_tokens));
  const outputTokens = tokenCount(usage.completion_tokens ?? usage.output_tokens);
  const day = utcDay(now);
  const add = (kind: string, amount: number) => env.DB.prepare(`
    insert into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, ?, ?)
    on conflict (day, user_id, kind) do update set count = count + excluded.count
  `).bind(day, ALL, kind, amount);
  await env.DB.batch([
    model == null
      ? env.DB.prepare(`
        update cloud_free_model_chats set input_tokens = input_tokens + ?, cached_input_tokens = cached_input_tokens + ?, output_tokens = output_tokens + ?
        where user_id = ? and chat_id = ?
      `).bind(inputTokens, cachedInputTokens, outputTokens, userId, chatId)
      : env.DB.prepare(`
        update cloud_free_model_chats set input_tokens = input_tokens + ?, cached_input_tokens = cached_input_tokens + ?, output_tokens = output_tokens + ?,
          last_usage_json = ?, last_usage_at = ?
        where user_id = ? and chat_id = ?
      `).bind(inputTokens, cachedInputTokens, outputTokens, JSON.stringify({ model, inputTokens, cachedInputTokens, outputTokens }), now, userId, chatId),
    meterTokensStatement(env, userId, inputTokens, now),
    add("fm_input_tokens", inputTokens),
    add("fm_cached_input_tokens", cachedInputTokens),
    add("fm_output_tokens", outputTokens),
  ]);
}

/** A context error, in any of the ways a provider says it. */
const CONTEXT_ERROR = /context[\s_-]*(length|window)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? the (model'?s? )?(context|token) (limit|window)/i;

/**
 * An upstream's refusal, read once: its status, and its OpenAI-shaped
 * error's code and message when it sent one.
 */
type UpstreamRefusal = { status: number; code: string; message: string };

async function readRefusal(upstream: Response): Promise<UpstreamRefusal> {
  const text = (await upstream.text().catch(() => "")).slice(0, 4_000);
  let error: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (parsed.error && typeof parsed.error === "object") error = parsed.error as Record<string, unknown>;
  } catch {
    // Not JSON: the status decides.
  }
  return {
    status: upstream.status,
    code: typeof error.code === "string" ? error.code.slice(0, 64) : "",
    message: typeof error.message === "string" ? error.message : "",
  };
}

/**
 * An upstream's refusal as ADE's. Only Gravity's retry-safe 429 stays a 429;
 * a context error becomes OpenAI's `context_length_exceeded`, which OpenCode
 * compacts on; anything about ADE's key or account there is the owner's to
 * fix (Sentry, as `failure`) and reads as unavailable. Gravity's own words
 * pass only for a request it found wrong, never for a key; the fallback's
 * never do.
 */
function upstreamRefusal(
  { status, code, message }: UpstreamRefusal,
  model: AdeFreeModel,
  refuse: (code: CloudFreeModelsErrorCode, message?: string, status?: number) => Response,
  failure: "cloud.free_models.gravity_refused" | "cloud.free_models.fallback_refused",
): Response {
  if (status === 429 && code === "provider_rate_limited") {
    return openAiError("provider_rate_limited", "The model's provider is busy. Try again in a moment.", 429, "rate_limit_error");
  }
  if (status === 429) return refuse("free_models_limit", "You've reached DAEX Free Models' limit for now. Try again later.");
  if (status === 403 && code === "unsupported_country_region_territory") return refuse("free_models_country");
  if (status === 413) return refuse("free_models_too_large");
  if ((status === 400 || status === 422) && CONTEXT_ERROR.test(`${code} ${message}`)) {
    return openAiError(
      "context_length_exceeded",
      `This model's maximum context length is ${model.contextWindow} tokens. However, your messages resulted in more tokens. Please reduce the length of the messages.`,
      400,
    );
  }
  // A field ADE should have sent is ADE's to fix; so is any status but a request Gravity found wrong
  // (a key refused, the account suspended, 424's do-not-retry, Gravity down).
  const ours = /^(session_id|email_hash|user_ip)_required$/.test(code);
  if (ours || (status !== 400 && status !== 422)) {
    reportCloudFailure(failure, { status, code: code || `http_${status}` });
    return refuse("free_models_unavailable");
  }
  if (failure === "cloud.free_models.fallback_refused") return refuse("free_models_unavailable", undefined, 400);
  // A request Gravity found wrong (a tool's schema, a parameter): its words help, with anything key-like cut out.
  const words = message.replace(/gr_inf_[A-Za-z0-9_-]+/g, "[key]").replace(/\s+/g, " ").trim().slice(0, 300);
  return refuse("free_models_unavailable", words ? `DAEX Free Models couldn't run this request: ${words}` : MESSAGES.free_models_unavailable, 400);
}
