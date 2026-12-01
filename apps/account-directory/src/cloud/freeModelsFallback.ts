import type { AdeFreeModel } from "../../../desktop/src/shared/adeFreeModels";
import type { CloudWaitUntil } from "./analytics";
import { sendOwnerAlert } from "./blocks";
import { ALL, type GravityEnv } from "./gravity";
import { utcDay } from "./plans";
import { heldUnder, isCloudSettingValue, readCloudSettings, type CloudSettingValue, type CloudSettings } from "./settings";
import { logCloud, readTimeSetting, reportCloudFailure, writeSetting } from "./store";
import { fallbackStream, readRefusal, relayHeaders, relayPlain, tokenCount, type UpstreamRefusal } from "./freeModelsStream";

/**
 * DAEX Free Models' paid fallback: a second upstream (OpenRouter's
 * OpenAI-compatible API) behind the same aliases, for a call that passed
 * every rule of `freeModels.ts` and that Gravity's capacity then refused
 * (Gravity's retry-safe `provider_rate_limited`, or DAEX's own minute for
 * every account together), or first (the switch at `only`, or a chat inside
 * its stretch here). The person sees the same model name and the same ads;
 * a call the fallback answered counts in the meter and the account's counts
 * as any other.
 *
 * Money is bounded on the server, in integer micros, per UTC day: every
 * account together (`free_models_fallback_daily_usd`) and one account
 * (`free_models_fallback_account_daily_usd`). Before the call one statement
 * reserves the call's worst case against both and fails when either has no
 * room; when the call ends the reservation is corrected to its real cost.
 * A call the upstream refused, or a stream that broke before its answer
 * began, gives it all back; a plain call whose answer was lost, or an
 * answered call that could not be counted, keeps it all (its work may have
 * been done). No room, or the switch off: the call gets the answer it gets
 * without the fallback.
 */

/**
 * Each alias on the fallback: OpenRouter's model id, and the highest price
 * per million tokens a host may charge (`provider.max_price`, dollars). The
 * ceiling also sets the call's worst case, and prices a call whose answer
 * carries no cost. An alias not listed never goes to the fallback: its calls
 * get the answer they get without it.
 */
type FallbackPrices = { model: string; prompt: number; completion: number };
const FALLBACK_MODELS: Record<string, FallbackPrices> = {
  "deepseek-v4.1-flash": { model: "deepseek/deepseek-v4.1-flash-1017", prompt: 0.15, completion: 0.6 },
};

/**
 * How OpenRouter picks the host, as a model id suffix: `:floor`, the lowest
 * price first (flex tiers included), the next cheapest when one is down.
 */
const FALLBACK_ROUTING = ":floor";

const FALLBACK_BASE = "https://openrouter.ai/api/v1";
/** The largest request the fallback takes, in bytes as sent. A larger call gets the answer it gets without the fallback. */
const FALLBACK_MAX_REQUEST_BYTES = 1024 * 1024;
/**
 * A chat the fallback served stays on it this long from the start of its
 * present stretch (its first fallback call since the last stretch ended),
 * while there is room; then its next call tries Gravity first, and only a new
 * refusal of Gravity's capacity starts a new stretch.
 */
export const FALLBACK_STICKY_MS = 10 * 60_000;
/** After the upstream refused DAEX's key or its credit, calls skip the fallback this long. */
const KEY_REFUSED_PAUSE_MS = 15 * 60_000;
const KEY_REFUSED_AT = "free_models_fallback_refused_at";
/** The request fields the fallback passes on; anything else the client sent stays here. */
const PASSED_FIELDS = [
  "messages", "tools", "tool_choice", "parallel_tool_calls", "temperature", "top_p", "top_k", "min_p", "stop", "seed",
  "frequency_penalty", "presence_penalty", "repetition_penalty", "response_format", "reasoning_effort", "include_reasoning",
] as const;

export type FallbackLimits = { allMicros: number; accountMicros: number };
type FallbackReservation = { day: string; userId: string; micros: number; limits: FallbackLimits };

const usdMicros = (usd: string): number => Math.round(Number(usd) * 1_000_000);

/**
 * The day's two limits while the fallback is on (`on` or `only`), or null
 * while it is off (`fallbackMode`) or the key was refused in the last
 * `KEY_REFUSED_PAUSE_MS`.
 */
export async function fallbackLimits(env: GravityEnv, now: number, settings: CloudSettings): Promise<FallbackLimits | null> {
  if (fallbackMode(env, settings) === "off") return null;
  if (now - (await readTimeSetting(env, KEY_REFUSED_AT)) < KEY_REFUSED_PAUSE_MS) return null;
  return { allMicros: usdMicros(settings.free_models_fallback_daily_usd), accountMicros: usdMicros(settings.free_models_fallback_account_daily_usd) };
}

const keySet = (env: GravityEnv): boolean => Boolean(env.OPENROUTER_FREE_MODELS_KEY?.trim());

/**
 * The switch in force: the setting held under its deploy variable (unset or
 * `off`: a hard off), and `off` with no key.
 */
export function fallbackMode(env: GravityEnv, settings: CloudSettings): CloudSettingValue<"free_models_fallback"> {
  if (!keySet(env)) return "off";
  const ceiling = env.FREE_MODELS_FALLBACK?.trim().toLowerCase();
  return heldUnder("free_models_fallback", settings.free_models_fallback, isCloudSettingValue("free_models_fallback", ceiling) ? ceiling : "off");
}

/** For the owner page: the deploy variable's ceiling, or `off (no key)` with no key. */
export function fallbackCeilingLabel(env: GravityEnv): string {
  return keySet(env) ? env.FREE_MODELS_FALLBACK?.trim().toLowerCase() || "off" : "off (no key)";
}

/**
 * The call's worst case in micros: the request's bytes as sent as its input
 * tokens (a token is at least one byte of the text sent) and the output limit
 * it carries, at the price ceiling (`max_price`, which no host above it may
 * serve). Its real cost is never above this unless the upstream charges past
 * `max_price`; then the settle adds the real cost all the same, and the day
 * can pass its limit by that one call's difference.
 */
function worstCaseMicros(prices: FallbackPrices, sent: { bytes: number; maxTokens: number }): number {
  return Math.ceil(sent.bytes * prices.prompt + sent.maxTokens * prices.completion);
}

/**
 * Reserves `micros` against the account's day and every account's day in one
 * statement: both rows or neither, and only while both stay within their
 * limits after it. Two calls at once never both take the last room. A refusal
 * for every account's room tells the owner, after the call (`waitUntil`).
 */
async function reserveFallback(env: GravityEnv, userId: string, micros: number, limits: FallbackLimits, now: number, waitUntil: CloudWaitUntil): Promise<FallbackReservation | null> {
  const day = utcDay(now);
  const result = await env.DB.prepare(`
    insert into cloud_free_model_spend (day, user_id, micros, calls)
    select ?, who.id, ?, 1 from (select ? as id union all select ? as id) as who
    where coalesce((select micros from cloud_free_model_spend where day = ? and user_id = ?), 0) + ? <= ?
      and coalesce((select micros from cloud_free_model_spend where day = ? and user_id = ?), 0) + ? <= ?
    on conflict (day, user_id) do update set micros = micros + excluded.micros, calls = calls + 1
  `).bind(day, micros, userId, ALL, day, userId, micros, limits.accountMicros, day, ALL, micros, limits.allMicros).run();
  if ((result.meta?.changes ?? 0) > 0) return { day, userId, micros, limits };
  // Refused for every account's room: the owner hears of it once per day and limit, never in the call's time.
  const alert = (async () => {
    const all = await spentMicros(env, day, ALL);
    if (all + micros > limits.allMicros) await alertSpend(env, day, all, limits.allMicros, 100, now, waitUntil);
  })().catch((error: unknown) => {
    reportCloudFailure("cloud.free_models.fallback_alert_failed", { message: error instanceof Error ? error.message : "unknown" });
  });
  waitUntil?.(alert);
  return null;
}

/** The call ended: its reservation becomes `realMicros`. The owner hears once when the day passes half its limit. */
async function settleFallback(env: GravityEnv, reservation: FallbackReservation, realMicros: number, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  const delta = Math.max(0, Math.ceil(realMicros)) - reservation.micros;
  await env.DB.prepare("update cloud_free_model_spend set micros = max(0, micros + ?) where day = ? and user_id in (?, ?)")
    .bind(delta, reservation.day, reservation.userId, ALL).run();
  const all = await spentMicros(env, reservation.day, ALL);
  const limit = reservation.limits.allMicros;
  if (all * 2 >= limit && all < limit) await alertSpend(env, reservation.day, all, limit, 50, now, waitUntil);
}

/** The upstream refused the call, or a stream broke before its answer began: no work was done, so the reservation and its call go back. */
async function giveBackFallback(env: GravityEnv, reservation: FallbackReservation): Promise<void> {
  await env.DB.prepare("update cloud_free_model_spend set micros = max(0, micros - ?), calls = max(0, calls - 1) where day = ? and user_id in (?, ?)")
    .bind(reservation.micros, reservation.day, reservation.userId, ALL).run();
}

async function spentMicros(env: GravityEnv, day: string, userId: string): Promise<number> {
  const row = await env.DB.prepare("select micros from cloud_free_model_spend where day = ? and user_id = ?").bind(day, userId).first<{ micros: number }>();
  return row?.micros ?? 0;
}

const dollars = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

/** One email per day, step and limit: a raised limit alerts again. */
async function alertSpend(env: GravityEnv, day: string, micros: number, limitMicros: number, percent: 50 | 100, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  await sendOwnerAlert(env, {
    key: `free_models_fallback_spend:${day}:${limitMicros}:${percent}`,
    kind: "free_models_fallback_spend",
    userId: null,
    subject: percent === 100
      ? "DAEX Free Models: the paid fallback has no room left today"
      : "DAEX Free Models: the paid fallback passed half of today's limit",
    reason: percent === 100
      ? "Today's limit for every account together has no room for the next call on the paid fallback. Calls Gravity's capacity refuses wait for Gravity again until midnight UTC (or a higher `free_models_fallback_daily_usd`)."
      : "The paid fallback for DAEX Free Models has spent half of today's limit for every account together.",
    counts: { Day: day, Spent: dollars(micros), Limit: dollars(limitMicros) },
  }, now, waitUntil);
}

/**
 * The upstream refused DAEX's key or its credit: Sentry, one owner email a
 * day per status, and the fallback is skipped for `KEY_REFUSED_PAUSE_MS`.
 */
async function noteFallbackRefused(env: GravityEnv, status: number, code: string, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  reportCloudFailure("cloud.free_models.fallback_refused", { status, code: code || `http_${status}` });
  await writeSetting(env, KEY_REFUSED_AT, String(now), now);
  await sendOwnerAlert(env, {
    key: `free_models_fallback_key:${utcDay(now)}:${status}`,
    kind: "free_models_fallback_key",
    userId: null,
    subject: status === 402
      ? "DAEX Free Models: the paid fallback is out of credit"
      : "DAEX Free Models: the paid fallback's key was refused",
    reason: `OpenRouter answered ${status}${code ? ` (${code})` : ""} to DAEX's key. Calls Gravity's capacity refuses wait for Gravity again; the fallback is tried again after ${KEY_REFUSED_PAUSE_MS / 60_000} minutes.`,
    counts: { Status: status },
  }, now, waitUntil);
}

/** Whether every message is text only: the aliases take no images, audio or files on either upstream. */
function textOnly(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.every((message) => {
    if (!message || typeof message !== "object") return false;
    const content = (message as Record<string, unknown>).content;
    if (content == null || typeof content === "string") return true;
    return Array.isArray(content) && content.every((part) => part && typeof part === "object" && (part as Record<string, unknown>).type === "text");
  });
}

/**
 * The call as the fallback takes it, or null when the fallback can't take
 * it (an alias it doesn't serve, content that isn't text, a request past
 * `FALLBACK_MAX_REQUEST_BYTES`). Only the listed fields pass; the output limit
 * is held to the alias's and always sent; hosts that keep or train on
 * prompts are refused, and no host above the price ceiling is used. Nothing
 * of the account or the person goes. A stream asks for its usage
 * (`stream_options.include_usage`), as Gravity's does.
 */
function fallbackRequest(body: Record<string, unknown>, model: AdeFreeModel, prices: FallbackPrices): { json: string; bytes: number; stream: boolean; maxTokens: number } | null {
  if (!textOnly(body.messages)) return null;
  const out: Record<string, unknown> = {};
  for (const field of PASSED_FIELDS) if (body[field] !== undefined) out[field] = body[field];
  const reasoning = body.reasoning && typeof body.reasoning === "object" ? (body.reasoning as Record<string, unknown>).effort : undefined;
  if (typeof reasoning === "string") out.reasoning = { effort: reasoning };
  const asked = [body.max_completion_tokens, body.max_tokens].find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined;
  const maxTokens = Math.min(model.maxOutputTokens, Math.max(1, Math.floor(asked ?? model.maxOutputTokens)));
  out.max_tokens = maxTokens;
  const stream = body.stream === true;
  out.stream = stream;
  if (stream) out.stream_options = { include_usage: true };
  out.model = `${prices.model}${FALLBACK_ROUTING}`;
  out.provider = { data_collection: "deny", max_price: { prompt: prices.prompt, completion: prices.completion } };
  const json = JSON.stringify(out);
  const bytes = new TextEncoder().encode(json).byteLength;
  return bytes > FALLBACK_MAX_REQUEST_BYTES ? null : { json, bytes, stream, maxTokens };
}

/** The fallback's chat completions endpoint and headers. */
function fallbackFetch(env: GravityEnv, json: string, stream: boolean, signal: AbortSignal | undefined): Promise<Response> {
  return fetch(`${FALLBACK_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.OPENROUTER_FREE_MODELS_KEY!.trim()}`,
      "content-type": "application/json",
      accept: stream ? "text/event-stream" : "application/json",
    },
    body: json,
    signal,
  });
}

/**
 * A call's real cost in micros: the cost the upstream reported in its usage
 * (`usage.cost`, dollars), or with none its tokens at the price ceiling.
 * With no usage at all (a stream stopped or broken): the request's bytes as
 * input tokens and the answer's text bytes (a stream's content, reasoning
 * and tool calls; a plain answer's whole body) as output tokens, at the
 * ceiling, never more than the reservation.
 */
function realCostMicros(prices: FallbackPrices, usage: Record<string, unknown> | null, sent: { requestBytes: number; answerBytes: number; reserved: number }): number {
  if (usage && typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) return Math.ceil(Math.round(usage.cost * 1e9) / 1_000);
  if (usage) return Math.ceil(tokenCount(usage.prompt_tokens ?? usage.input_tokens) * prices.prompt + tokenCount(usage.completion_tokens ?? usage.output_tokens) * prices.completion);
  return Math.min(sent.reserved, Math.ceil(sent.requestBytes * prices.prompt + sent.answerBytes * prices.completion));
}

/** The upstream's key or credit refused (`noteFallbackRefused`); a 402 with a wait is its own short limit, not the credit. */
function keyRefused(status: number, headers: Headers): boolean {
  return status === 401 || (status === 402 && !headers.get("retry-after"));
}

/** Lines for the owner's daily report: the day's fallback spend, calls, accounts and the accounts that spent the most, and the UTC month's spend so far. */
export async function fallbackReportLines(env: GravityEnv, day: string): Promise<string[]> {
  const settings = await readCloudSettings(env);
  const mode = fallbackMode(env, settings);
  const [all, accounts, top, month] = await Promise.all([
    env.DB.prepare("select micros, calls from cloud_free_model_spend where day = ? and user_id = ?").bind(day, ALL).first<{ micros: number; calls: number }>(),
    env.DB.prepare("select count(*) as total from cloud_free_model_spend where day = ? and user_id <> ? and calls > 0").bind(day, ALL).first<{ total: number }>(),
    env.DB.prepare("select user_id, micros, calls from cloud_free_model_spend where day = ? and user_id <> ? and micros > 0 order by micros desc limit 5")
      .bind(day, ALL).all<{ user_id: string; micros: number; calls: number }>(),
    env.DB.prepare("select coalesce(sum(micros), 0) as micros from cloud_free_model_spend where user_id = ? and day >= ? and day <= ?")
      .bind(ALL, `${day.slice(0, 7)}-01`, day).first<{ micros: number }>(),
  ]);
  if (mode === "off" && !all?.calls) return [];
  const topLine = (top.results ?? []).map((row) => `${row.user_id} ${dollars(row.micros)} (${row.calls} calls)`).join(", ");
  return [
    `DAEX Free Models fallback (${mode}; limits ${dollars(usdMicros(settings.free_models_fallback_daily_usd))} a day, ${dollars(usdMicros(settings.free_models_fallback_account_daily_usd))} per account): `
    + `${dollars(all?.micros ?? 0)} on ${all?.calls ?? 0} calls from ${accounts?.total ?? 0} accounts${topLine ? `; most: ${topLine}` : ""}; `
    + `${dollars(month?.micros ?? 0)} this month (UTC) so far.`,
  ];
}

/** For the logs: a fallback call's outcome, never its content. */
function logFallback(outcome: string, meta: Record<string, unknown> = {}): void {
  logCloud("cloud.free_models.fallback", { outcome, ...meta });
}

/** One call on the fallback, with what it needs from `freeModels.ts` `handleChat`. */
export type FallbackCall = {
  env: GravityEnv;
  userId: string;
  chatId: string;
  body: Record<string, unknown>;
  model: AdeFreeModel;
  limits: FallbackLimits;
  now: number;
  /** The person's request: stopping it stops the call. */
  signal: AbortSignal | undefined;
  /**
   * `first`: tried before Gravity (the switch at `only`, or a chat inside its
   * stretch). `after_gravity`: Gravity's capacity already refused the call.
   */
  tried: "first" | "after_gravity";
  /** Counts the call (meter, days, the chat's row), once the fallback answered; a no-op when Gravity counted it. */
  count: () => Promise<void>;
  /** The call's tokens, counted as any call's. */
  recordTokens: (usage: Record<string, unknown>) => Promise<void>;
  /** Work after the answer (give-backs, the settle, owner alerts): `waitUntil`, or awaited with none. */
  keep: (work: Promise<unknown>) => Promise<unknown>;
};

/**
 * What the fallback did with a call: its answer; the person stopped it
 * (`cancelled`); its plain answer was lost after the call was counted
 * (`unavailable`); or, after Gravity's capacity refused the call, a refusal
 * of the request itself (400, 413, 422) for the person. Null: it couldn't
 * take the call.
 */
export type FallbackResult =
  | { kind: "answer"; response: Response }
  | { kind: "cancelled" }
  | { kind: "unavailable" }
  | { kind: "refused"; refusal: UpstreamRefusal }
  | null;

/**
 * The call on the paid fallback: its answer, or null when the fallback can't
 * take it (an alias it doesn't serve, a call it doesn't take, no room, its
 * key refused, its upstream busy, down, or refusing the call), which leaves
 * the call the answer it gets without the fallback. Tried first, any refusal
 * is null, so the call goes on to Gravity. After Gravity's capacity refused
 * it, only a refusal of the request itself (400, 413, 422) is the person's
 * answer. A call that wasn't answered is never counted. Its reservation
 * goes back when no work was done (a refusal, or a stream that broke before
 * its answer began) and stays spent when a plain call's answer was lost, or
 * when the upstream answered and the call could not be counted.
 */
export async function callFallback(call: FallbackCall): Promise<FallbackResult> {
  const { env, model, now } = call;
  // The one way work waits past the answer, for the alerts too.
  const defer: CloudWaitUntil = (work) => {
    void call.keep(work);
  };
  const prices = FALLBACK_MODELS[model.alias];
  const sent = prices ? fallbackRequest(call.body, model, prices) : null;
  if (!prices || !sent) return null;
  const reservation = await reserveFallback(env, call.userId, worstCaseMicros(prices, sent), call.limits, now, defer);
  if (!reservation) {
    logFallback("no_room");
    return null;
  }
  let answer: Response;
  try {
    answer = await fallbackFetch(env, sent.json, sent.stream, call.signal);
  } catch (error) {
    // A stream's headers come before its work: one that broke here did nothing, and the reservation goes back.
    // A plain call may have done its work before its answer was lost: the reservation stays spent.
    if (sent.stream) await call.keep(giveBackFallback(env, reservation));
    if (call.signal?.aborted) return { kind: "cancelled" };
    reportCloudFailure("cloud.free_models.fallback_unreachable", { message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
  if (!answer.ok) {
    // Refused before any work: nothing was spent.
    await call.keep(giveBackFallback(env, reservation));
    const refused = await readRefusal(answer);
    logFallback("refused", { status: refused.status, code: refused.code, tried: call.tried });
    // DAEX's key or credit refused: the owner's to fix, never the end of the person's turn.
    if (keyRefused(refused.status, answer.headers)) {
      await call.keep(noteFallbackRefused(env, refused.status, refused.code, now, defer));
      return null;
    }
    if (call.tried === "after_gravity" && (refused.status === 400 || refused.status === 413 || refused.status === 422)) return { kind: "refused", refusal: refused };
    return null;
  }
  try {
    await call.count();
  } catch (error) {
    // The upstream already answered: its work is done or under way, so the reservation stays spent.
    await answer.body?.cancel().catch(() => undefined);
    throw error;
  }
  // A new stretch starts only when none is running: the window counts from its first call, never its last.
  // The call is counted and its answer is paid for: a failed write here never costs the person the answer.
  await env.DB.prepare(`
    update cloud_free_model_chats set fallback_requests = fallback_requests + 1,
      fallback_since = case when fallback_since is null or fallback_since < ? then ? else fallback_since end
    where user_id = ? and chat_id = ?
  `).bind(now - FALLBACK_STICKY_MS, now, call.userId, call.chatId).run().catch((error: unknown) => {
    reportCloudFailure("cloud.free_models.fallback_stretch_failed", { message: error instanceof Error ? error.message : "unknown" });
  });
  // The reservation becomes the call's real cost, and its tokens count as any call's. Its usage never rides on
  // the chat's next card: that is Gravity's own calls' usage only.
  const ended = (usage: Record<string, unknown> | null, answerBytes: number) => call.keep((async () => {
    await settleFallback(env, reservation, realCostMicros(prices, usage, { requestBytes: sent.bytes, answerBytes, reserved: reservation.micros }), Date.now(), defer);
    if (usage) await call.recordTokens(usage);
  })());
  const { headers, streams } = relayHeaders(answer);
  if (streams) return { kind: "answer", response: new Response(fallbackStream(answer.body!, ended), { status: answer.status, headers }) };
  let text: string;
  try {
    text = await answer.text();
  } catch (error) {
    // The work was done and its answer lost: the reservation stays spent. The person stopped it, or hears it failed.
    if (call.signal?.aborted) return { kind: "cancelled" };
    reportCloudFailure("cloud.free_models.fallback_body_failed", { message: error instanceof Error ? error.message : "unknown" });
    return { kind: "unavailable" };
  }
  const relayed = relayPlain(text, answer.status, headers);
  await ended(relayed.usage, new TextEncoder().encode(text).byteLength);
  return { kind: "answer", response: relayed.response };
}
