import type { AdeFreeModel } from "../../../desktop/src/shared/adeFreeModels";
import type { CloudWaitUntil } from "./analytics";
import { sendOwnerAlert } from "./blocks";
import { ALL, type GravityEnv } from "./gravity";
import { utcDay } from "./plans";
import { heldUnder, isCloudSettingValue, readCloudSettings, type CloudSettingValue, type CloudSettings } from "./settings";
import { logCloud, readTimeSetting, reportCloudFailure, writeSetting } from "./store";

/**
 * DAEX Free Models' paid fallback: a second upstream (OpenRouter's
 * OpenAI-compatible API) behind the same aliases, for a call that passed
 * every rule of `freeModels.ts` and that Gravity's capacity then refused
 * (Gravity's retry-safe `provider_rate_limited`, or DAEX's own minute for
 * every account together). The person sees the same model name and the same
 * ads; the call counts in the meter and the account's counts as any other.
 *
 * Money is bounded on the server, in integer micros, per UTC day: every
 * account together (`free_models_fallback_daily_usd`) and one account
 * (`free_models_fallback_account_daily_usd`). Before the call one statement
 * reserves the call's worst case against both and fails when either has no
 * room; when the call ends the reservation is corrected to its real cost,
 * and a call that never reached the upstream gives it all back. No room, or
 * the switch off: the call gets the answer it gets without the fallback.
 */

/**
 * Each alias on the fallback: OpenRouter's model id, and the highest price
 * per million tokens a host may charge (`provider.max_price`, dollars). The
 * ceiling also sets the call's worst case, and prices a call whose answer
 * carries no cost. An alias not listed never goes to the fallback: its calls
 * get the answer they get without it.
 */
export const FALLBACK_MODELS: Record<string, { model: string; prompt: number; completion: number }> = {
  "deepseek-v4.1-flash": { model: "deepseek/deepseek-v4.1-flash-1017", prompt: 0.15, completion: 0.6 },
};

/**
 * How OpenRouter picks the host, as a model id suffix: `:floor`, the lowest
 * price first (flex tiers included), the next cheapest when one is down.
 */
export const FALLBACK_ROUTING = ":floor";

const FALLBACK_BASE = "https://openrouter.ai/api/v1";
/** The largest request the fallback takes, in bytes as sent. A larger call gets the answer it gets without the fallback. */
export const FALLBACK_MAX_REQUEST_BYTES = 1024 * 1024;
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
export type FallbackReservation = { day: string; userId: string; micros: number; limits: FallbackLimits };

const usdMicros = (usd: string): number => Math.round(Number(usd) * 1_000_000);

/**
 * The day's two limits while the fallback is on (`on` or `only`), or null
 * while it is off: the `free_models_fallback` setting held under
 * `FREE_MODELS_FALLBACK`, the key set, and no refusal of the key in the last
 * `KEY_REFUSED_PAUSE_MS`.
 */
export async function fallbackLimits(env: GravityEnv, now: number, settings?: CloudSettings): Promise<FallbackLimits | null> {
  if (!env.OPENROUTER_FREE_MODELS_KEY?.trim()) return null;
  const read = settings ?? (await readCloudSettings(env));
  if (fallbackMode(env, read) === "off") return null;
  if (now - (await readTimeSetting(env, KEY_REFUSED_AT)) < KEY_REFUSED_PAUSE_MS) return null;
  return { allMicros: usdMicros(read.free_models_fallback_daily_usd), accountMicros: usdMicros(read.free_models_fallback_account_daily_usd) };
}

/** The switch in force: the setting held under its deploy variable (unset or `off`: a hard off). The key aside. */
export function fallbackMode(env: GravityEnv, settings: CloudSettings): CloudSettingValue<"free_models_fallback"> {
  const ceiling = env.FREE_MODELS_FALLBACK?.trim().toLowerCase();
  return heldUnder("free_models_fallback", settings.free_models_fallback, isCloudSettingValue("free_models_fallback", ceiling) ? ceiling : "off");
}

/**
 * The call's worst case in micros: the request's bytes as sent as its input
 * tokens (a token is at least one byte of the text sent) and the output limit
 * it carries, at the price ceiling (`max_price`, which no host above it may
 * serve). Its real cost is never above this unless the upstream charges past
 * `max_price`; then the settle adds the real cost all the same, and the day
 * can pass its limit by that one call's difference.
 */
export function worstCaseMicros(alias: string, sent: { bytes: number; maxTokens: number }): number | null {
  const prices = FALLBACK_MODELS[alias];
  if (!prices) return null;
  return Math.ceil(sent.bytes * prices.prompt + sent.maxTokens * prices.completion);
}

/**
 * Reserves `micros` against the account's day and every account's day in one
 * statement: both rows or neither, and only while both stay within their
 * limits after it. Two calls at once never both take the last room.
 */
export async function reserveFallback(env: GravityEnv, userId: string, micros: number, limits: FallbackLimits, now: number, waitUntil: CloudWaitUntil): Promise<FallbackReservation | null> {
  const day = utcDay(now);
  const result = await env.DB.prepare(`
    insert into cloud_free_model_spend (day, user_id, micros, calls)
    select ?, who.id, ?, 1 from (select ? as id union all select ? as id) as who
    where coalesce((select micros from cloud_free_model_spend where day = ? and user_id = ?), 0) + ? <= ?
      and coalesce((select micros from cloud_free_model_spend where day = ? and user_id = ?), 0) + ? <= ?
    on conflict (day, user_id) do update set micros = micros + excluded.micros, calls = calls + 1
  `).bind(day, micros, userId, ALL, day, userId, micros, limits.accountMicros, day, ALL, micros, limits.allMicros).run();
  if ((result.meta?.changes ?? 0) > 0) return { day, userId, micros, limits };
  // Refused for every account's room: the day is full, and the owner hears of it once per limit.
  const all = await spentMicros(env, day, ALL);
  if (all + micros > limits.allMicros) await alertSpend(env, day, all, limits.allMicros, 100, now, waitUntil);
  return null;
}

/** The call ended: its reservation becomes `realMicros`. The owner hears once when the day passes half its limit. */
export async function settleFallback(env: GravityEnv, reservation: FallbackReservation, realMicros: number, now: number, waitUntil: CloudWaitUntil): Promise<void> {
  const delta = Math.max(0, Math.ceil(realMicros)) - reservation.micros;
  await env.DB.prepare("update cloud_free_model_spend set micros = max(0, micros + ?) where day = ? and user_id in (?, ?)")
    .bind(delta, reservation.day, reservation.userId, ALL).run();
  const all = await spentMicros(env, reservation.day, ALL);
  const limit = reservation.limits.allMicros;
  if (all >= limit) await alertSpend(env, reservation.day, all, limit, 100, now, waitUntil);
  else if (all * 2 >= limit) await alertSpend(env, reservation.day, all, limit, 50, now, waitUntil);
}

/** The call never reached the upstream, or the upstream refused it before any work: the reservation and its call go back. */
export async function giveBackFallback(env: GravityEnv, reservation: FallbackReservation): Promise<void> {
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
      ? "DAEX Free Models: the paid fallback reached today's limit"
      : "DAEX Free Models: the paid fallback passed half of today's limit",
    reason: percent === 100
      ? "Calls Gravity's capacity refuses wait for Gravity again until midnight UTC (or a higher `free_models_fallback_daily_usd`)."
      : "The paid fallback for DAEX Free Models has spent half of today's limit for every account together.",
    counts: { Day: day, Spent: dollars(micros), Limit: dollars(limitMicros) },
  }, now, waitUntil);
}

/**
 * The upstream refused DAEX's key or its credit: Sentry, one owner email a
 * day per status, and the fallback is skipped for `KEY_REFUSED_PAUSE_MS`.
 */
export async function noteFallbackRefused(env: GravityEnv, status: number, code: string, now: number, waitUntil: CloudWaitUntil): Promise<void> {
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
 * of the account or the person goes.
 */
export function fallbackRequest(body: Record<string, unknown>, model: AdeFreeModel): { json: string; bytes: number; stream: boolean; maxTokens: number } | null {
  const prices = FALLBACK_MODELS[model.alias];
  if (!prices || !textOnly(body.messages)) return null;
  const out: Record<string, unknown> = {};
  for (const field of PASSED_FIELDS) if (body[field] !== undefined) out[field] = body[field];
  const reasoning = body.reasoning && typeof body.reasoning === "object" ? (body.reasoning as Record<string, unknown>).effort : undefined;
  if (typeof reasoning === "string") out.reasoning = { effort: reasoning };
  const asked = [body.max_completion_tokens, body.max_tokens].find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined;
  const maxTokens = Math.min(model.maxOutputTokens, Math.max(1, Math.floor(asked ?? model.maxOutputTokens)));
  out.max_tokens = maxTokens;
  const stream = body.stream === true;
  out.stream = stream;
  out.model = `${prices.model}${FALLBACK_ROUTING}`;
  out.provider = { data_collection: "deny", max_price: { prompt: prices.prompt, completion: prices.completion } };
  const json = JSON.stringify(out);
  const bytes = new TextEncoder().encode(json).byteLength;
  return bytes > FALLBACK_MAX_REQUEST_BYTES ? null : { json, bytes, stream, maxTokens };
}

/** The fallback's chat completions endpoint and headers. */
export function fallbackFetch(env: GravityEnv, json: string, stream: boolean, signal: AbortSignal | undefined): Promise<Response> {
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

const tokens = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/**
 * A call's real cost in micros: the cost the upstream reported in its usage
 * (`usage.cost`, dollars), or with none its tokens at the price ceiling.
 * With no usage at all (a stream stopped or broken): the request's bytes as
 * input tokens and the answer's text bytes (a stream's content, reasoning
 * and tool calls; a plain answer's whole body) as output tokens, at the
 * ceiling, never more than the reservation.
 */
export function realCostMicros(alias: string, usage: Record<string, unknown> | null, sent: { requestBytes: number; answerBytes: number; reserved: number }): number {
  const prices = FALLBACK_MODELS[alias];
  if (usage && typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) return Math.ceil(Math.round(usage.cost * 1e9) / 1_000);
  if (!prices) return sent.reserved;
  if (usage) return Math.ceil(tokens(usage.prompt_tokens ?? usage.input_tokens) * prices.prompt + tokens(usage.completion_tokens ?? usage.output_tokens) * prices.completion);
  return Math.min(sent.reserved, Math.ceil(sent.requestBytes * prices.prompt + sent.answerBytes * prices.completion));
}

/** The upstream's key or credit refused (`noteFallbackRefused`); a 402 with a wait is its own short limit, not the credit. */
export function keyRefused(status: number, headers: Headers): boolean {
  return status === 401 || (status === 402 && !headers.get("retry-after"));
}

/** Lines for the owner's daily report: the day's fallback spend, calls, accounts and the accounts that spent the most, and the UTC month's spend so far. */
export async function fallbackReportLines(env: GravityEnv, day: string): Promise<string[]> {
  const settings = await readCloudSettings(env);
  const mode = env.OPENROUTER_FREE_MODELS_KEY?.trim() ? fallbackMode(env, settings) : "off (no key)";
  const [all, accounts, top, month] = await Promise.all([
    env.DB.prepare("select micros, calls from cloud_free_model_spend where day = ? and user_id = ?").bind(day, ALL).first<{ micros: number; calls: number }>(),
    env.DB.prepare("select count(*) as total from cloud_free_model_spend where day = ? and user_id <> ? and calls > 0").bind(day, ALL).first<{ total: number }>(),
    env.DB.prepare("select user_id, micros, calls from cloud_free_model_spend where day = ? and user_id <> ? and micros > 0 order by micros desc limit 5")
      .bind(day, ALL).all<{ user_id: string; micros: number; calls: number }>(),
    env.DB.prepare("select coalesce(sum(micros), 0) as micros from cloud_free_model_spend where user_id = ? and day >= ? and day <= ?")
      .bind(ALL, `${day.slice(0, 7)}-01`, day).first<{ micros: number }>(),
  ]);
  if ((mode === "off" || mode === "off (no key)") && !all?.calls) return [];
  const topLine = (top.results ?? []).map((row) => `${row.user_id} ${dollars(row.micros)} (${row.calls} calls)`).join(", ");
  return [
    `DAEX Free Models fallback (${mode}; limits ${dollars(usdMicros(settings.free_models_fallback_daily_usd))} a day, ${dollars(usdMicros(settings.free_models_fallback_account_daily_usd))} per account): `
    + `${dollars(all?.micros ?? 0)} on ${all?.calls ?? 0} calls from ${accounts?.total ?? 0} accounts${topLine ? `; most: ${topLine}` : ""}; `
    + `${dollars(month?.micros ?? 0)} this month (UTC) so far.`,
  ];
}

/** For the logs: a fallback call's outcome, never its content. */
export function logFallback(outcome: string, meta: Record<string, unknown> = {}): void {
  logCloud("cloud.free_models.fallback", { outcome, ...meta });
}
