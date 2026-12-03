import { authenticate, type CallerTokenEnv } from "./callerToken";
import { CLOUD_INSTANCE_ID, CLOUD_MAC_WAKE_LEAD_MS, CLOUD_WAKE_LEAD_MS } from "./cloud/contract";
import { RETRIED_WAKE_OUTCOMES, type EventWakeOutcome } from "./cloud/eventWakes";
import { AWAKE_COMPUTER_CAP, isMacRow } from "./cloud/plans";
import { AWAKE_CAP_COUNT_SQL, PENDING_TIMEOUT_MS, logCloud, reportCloudFailure } from "./cloud/store";
import { readBoundedJson } from "./sinkUtils";

/**
 * Timed wakes for cloud machines (README, "the provider timed wakes").
 *
 * A sleeping cloud machine is frozen, so the timers ADE keeps on it (a
 * chat's scheduled wake-up, an automation's cron) can't fire. Before it lets
 * the machine sleep, the machine's ADE sends its next time here:
 *
 *   PUT    /cloud/wake  {instanceId, url, at}   account bearer
 *   DELETE /cloud/wake  {instanceId}            account bearer
 *
 * A Linux computer: the minute cron requests `url`, the machine's public
 * Agent 37 address, `CLOUD_WAKE_LEAD_MS` before `at`. Any request to that
 * address wakes the machine (Agent 37 counts it as traffic, even when nothing
 * listens), so no Agent 37 key is needed for it. The address must be an
 * `https://<slug>.agent37.app` origin, so a caller can't point the cron
 * anywhere else.
 *
 * A DAEX Cloud Mac has no such address: it sends no `url` (stored as `""`),
 * and the cron starts it through the computer provider (`wakeMac`, the same
 * checks as an event wake) `CLOUD_MAC_WAKE_LEAD_MS` before `at`, as a Mac
 * takes minutes to boot. Only a Mac row may leave `url` out.
 */

export const CLOUD_WAKE_PATH = "/cloud/wake";
/** A Linux computer is woken `CLOUD_WAKE_LEAD_MS` early (its DAEX is back in about 7 s); a Mac boots in 1 to 3 minutes, so `CLOUD_MAC_WAKE_LEAD_MS`. */
export { CLOUD_MAC_WAKE_LEAD_MS, CLOUD_WAKE_LEAD_MS };
/** The `wake_url` of a Mac's row: it has no address, the cron starts it through the provider. */
const MAC_WAKE_URL = "";
/** Further out than this is refused; the machine sends a nearer time when it next sleeps. */
const MAX_AHEAD_MS = 32 * 24 * 60 * 60_000;
/** One account can't fill the table. */
const MAX_PER_ACCOUNT = 50;
/** A wake not delivered by this long after its time is dropped (the machine was deleted). */
const GIVE_UP_AFTER_MS = 30 * 60_000;
const BATCH = 100;
const REQUEST_TIMEOUT_MS = 10_000;

const WAKE_URL = /^https:\/\/[a-z0-9-]{1,63}\.agent37\.app\/?$/i;

export type CloudWakeEnv = CallerTokenEnv & { DB: D1Database };

export function isCloudWakeRequest(url: URL): boolean {
  return url.pathname.replace(/\/+$/, "") === CLOUD_WAKE_PATH;
}

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function handleCloudWakeRequest(
  request: Request,
  env: CloudWakeEnv,
  now = Date.now(),
  parsedBody?: Record<string, unknown> | null,
): Promise<Response> {
  if (request.method !== "PUT" && request.method !== "DELETE") return json({ error: "method_not_allowed" }, 405);
  const caller = await authenticate(request, env);
  if (!caller.ok) return json({ error: "unauthorized" }, 401);
  // The route reads the body once so the ownership check and this handler
  // share it; a cloned request would tee the stream and can wait on cancel.
  const body = parsedBody !== undefined ? parsedBody : await readBoundedJson(request, 4096);
  const instanceId = typeof body?.instanceId === "string" ? body.instanceId.trim() : "";
  if (!CLOUD_INSTANCE_ID.test(instanceId)) return json({ error: "bad_request" }, 400);

  if (request.method === "DELETE") {
    await env.DB.prepare("delete from cloud_wakes where user_id = ? and instance_id = ?").bind(caller.userId, instanceId).run();
    return json({ ok: true }, 200);
  }

  const url = typeof body?.url === "string" ? body.url.trim() : body?.url == null ? MAC_WAKE_URL : null;
  const at = typeof body?.at === "number" && Number.isFinite(body.at) ? Math.round(body.at) : Number.NaN;
  if (url === null || !Number.isFinite(at) || at < now - 60_000 || at > now + MAX_AHEAD_MS) {
    return json({ error: "bad_request" }, 400);
  }
  // A Mac wakes with no address and a Linux computer only with its own: never the other way round.
  const owned = await env.DB.prepare("select provider from cloud_computers where user_id = ? and instance_id = ? and deleted_at is null")
    .bind(caller.userId, instanceId).first<{ provider: string | null }>();
  const mac = isMacRow(owned);
  if (mac ? url !== MAC_WAKE_URL : !WAKE_URL.test(url)) return json({ error: "bad_request" }, 400);
  const count = await env.DB.prepare("select count(*) as n from cloud_wakes where user_id = ? and instance_id != ?")
    .bind(caller.userId, instanceId).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_PER_ACCOUNT) return json({ error: "too_many" }, 429);
  await env.DB.prepare(`
    insert into cloud_wakes (user_id, instance_id, wake_url, wake_at, updated_at)
    values (?, ?, ?, ?, ?)
    on conflict (user_id, instance_id) do update set wake_url = excluded.wake_url, wake_at = excluded.wake_at, updated_at = excluded.updated_at
  `).bind(caller.userId, instanceId, url, at, now).run();
  return json({ ok: true, wakeAt: at - (mac ? CLOUD_MAC_WAKE_LEAD_MS : CLOUD_WAKE_LEAD_MS) }, 200);
}

/** What the tick did with one timed wake, as the power log keeps it (`timed_wake`). */
export type TimedWakeOutcome = "woke" | "awake" | "gave_up_capped" | "gave_up_unreachable" | "gave_up_refused";

/**
 * What starting a Mac for a timed wake did (`routes.ts` `macTimedWake`): an
 * `EventWakeOutcome`, or `gone` (no such Mac).
 */
export type MacTimedWakeOutcome = EventWakeOutcome | "gone";
export type MacTimedWake = (row: { user_id: string; instance_id: string }, now: number) => Promise<MacTimedWakeOutcome>;

/**
 * How a Mac's timed wake settles, or null to try again next tick. A wake that
 * can pass (`RETRIED_WAKE_OUTCOMES`) is tried each minute until `pastTime`
 * (`GIVE_UP_AFTER_MS` past its time); any other refusal (gone, blocked, out
 * of credits, deleting, the Mac switch off) can't do better on a later tick.
 */
export function macWakeSettlement(outcome: MacTimedWakeOutcome, pastTime: boolean): TimedWakeOutcome | null {
  if (outcome === "woken") return "woke";
  if (outcome === "awake") return "awake";
  if (RETRIED_WAKE_OUTCOMES.has(outcome)) {
    if (!pastTime) return null;
    return outcome === "refused:too_many_awake" ? "gave_up_capped" : "gave_up_unreachable";
  }
  return outcome === "gone" ? "gave_up_unreachable" : "gave_up_refused";
}

/**
 * One `cloud_power_log` row per timed wake the tick settled, so a wake for a
 * scheduled check can be told from the provider's own. `timed_wake` is not a
 * power change (the daily count reads only wake, sleep, stop and start): the
 * tick still logs the wake itself when it sees the computer running. A failed
 * write never holds a wake back.
 */
async function logTimedWake(env: CloudWakeEnv, row: { user_id: string; instance_id: string }, outcome: TimedWakeOutcome, now: number): Promise<void> {
  await env.DB.prepare("insert into cloud_power_log (instance_id, user_id, action, reason, created_at) values (?, ?, 'timed_wake', ?, ?)")
    .bind(row.instance_id, row.user_id, outcome, now).run()
    .catch((error: unknown) => reportCloudFailure("cloud.timed_wake_log_failed", { instanceId: row.instance_id, message: error instanceof Error ? error.message : "unknown" }));
}

/**
 * The minute cron: wakes every machine whose time is within the lead (a Mac's
 * lead is longer), and forgets each once woken. One that doesn't answer is
 * tried each minute until `GIVE_UP_AFTER_MS` past its time.
 *
 * The awake cap holds for timed wakes too, counted as the create and wake
 * routes count it (awake computers and recent reservations,
 * `AWAKE_CAP_COUNT_SQL`): a computer whose account is at it waits for a later
 * tick, and is given up on (reported) once `GIVE_UP_AFTER_MS` passes. Rows of
 * an account at the cap are left out of the read, so they never fill the
 * batch and hold back other accounts' wakes. A computer already awake (one of
 * the caller's own, by its record) takes no slot.
 *
 * A Mac (`wake_url` is `""`) is started through `wakeMac`, which makes the
 * checks of a person's wake (account block, credits, the Mac switch, a delete
 * that holds it). A refusal that can't pass (no credits, blocked, deleted)
 * drops the wake at once; with no `wakeMac` (or no provider key) it waits
 * until it is given up on.
 */
export async function runCloudWakes(
  env: CloudWakeEnv,
  options: { now?: number; fetchImpl?: typeof fetch; wakeMac?: MacTimedWake } = {},
): Promise<{ woken: number; failed: number }> {
  const now = options.now ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const cutoff = now - PENDING_TIMEOUT_MS;
  const due = await env.DB.prepare(`
    select w.user_id, w.instance_id, w.wake_url, w.wake_at from cloud_wakes w
    where w.wake_at <= ? and (w.wake_url = '' or w.wake_at <= ?)
      and (w.wake_at < ?
        or exists (select 1 from cloud_computers c where c.instance_id = w.instance_id and c.user_id = w.user_id and c.deleted_at is null and c.status in ('running', 'restarting', 'updating'))
        or (select count(*) from cloud_computers c where c.user_id = w.user_id and c.deleted_at is null and ${AWAKE_CAP_COUNT_SQL}) < ?)
    order by w.wake_at limit ?
  `).bind(now + CLOUD_MAC_WAKE_LEAD_MS, now + CLOUD_WAKE_LEAD_MS, now - GIVE_UP_AFTER_MS, cutoff, AWAKE_COMPUTER_CAP, BATCH)
    .all<{ user_id: string; instance_id: string; wake_url: string; wake_at: number }>();
  let woken = 0;
  let failed = 0;
  const rows = due.results ?? [];
  const userIds = [...new Set(rows.map((row) => row.user_id))];
  const counted = userIds.length ? await env.DB.prepare(`
    select user_id, instance_id, status from cloud_computers
    where deleted_at is null and ${AWAKE_CAP_COUNT_SQL} and user_id in (select value from json_each(?))
  `).bind(cutoff, JSON.stringify(userIds)).all<{ user_id: string; instance_id: string; status: string }>() : { results: [] };
  // Awake already, by the account's own record: the wake takes no slot.
  const awakeKey = (userId: string, instanceId: string) => `${userId}\n${instanceId}`;
  const awakeIds = new Set((counted.results ?? []).filter((row) => row.status !== "provisioning").map((row) => awakeKey(row.user_id, row.instance_id)));
  const awakeByUser = new Map<string, number>();
  for (const row of counted.results ?? []) awakeByUser.set(row.user_id, (awakeByUser.get(row.user_id) ?? 0) + 1);
  const givenUp: typeof rows = [];
  const allowed = rows.filter((row) => {
    if (awakeIds.has(awakeKey(row.user_id, row.instance_id))) return true;
    const awake = awakeByUser.get(row.user_id) ?? 0;
    if (awake < AWAKE_COMPUTER_CAP) {
      awakeByUser.set(row.user_id, awake + 1);
      return true;
    }
    if (now - row.wake_at > GIVE_UP_AFTER_MS) {
      reportCloudFailure("cloud.timed_wake_capped", { userId: row.user_id, instanceId: row.instance_id, awake });
      givenUp.push(row);
    } else logCloud("cloud.timed_wake_waits_for_cap", { userId: row.user_id, instanceId: row.instance_id, awake });
    return false;
  });
  // Only the row this tick read: a newer time the machine sent meanwhile stays.
  const settle = async (row: (typeof rows)[number], outcome: TimedWakeOutcome) => {
    await env.DB.prepare("delete from cloud_wakes where user_id = ? and instance_id = ? and wake_at = ?")
      .bind(row.user_id, row.instance_id, row.wake_at).run();
    // Logged once the wake is settled: a failed delete leaves it pending, and its next tick logs it.
    await logTimedWake(env, row, outcome, now);
  };
  await Promise.all(givenUp.map((row) => settle(row, "gave_up_capped")));
  failed += givenUp.length;
  await Promise.all(allowed.map(async (row) => {
    if (row.wake_url === MAC_WAKE_URL) {
      const outcome = await wakeMacRow(row, now, options.wakeMac);
      if (outcome === "woken") woken += 1;
      else if (outcome !== "awake") failed += 1;
      const settlement = macWakeSettlement(outcome, now - row.wake_at > GIVE_UP_AFTER_MS);
      if (settlement === "gave_up_refused" || (settlement === "gave_up_unreachable" && outcome === "gone")) {
        logCloud("cloud.timed_wake_refused", { userId: row.user_id, instanceId: row.instance_id, outcome });
      }
      if (settlement) await settle(row, settlement);
      return;
    }
    let reached = false;
    let outcome: TimedWakeOutcome | null = null;
    if (WAKE_URL.test(row.wake_url)) {
      try {
        // Any answer, a 502 included, means the request reached the machine.
        await fetchImpl(row.wake_url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        reached = true;
      } catch {
        reached = false;
      }
    }
    if (reached) {
      woken += 1;
      // The request wakes it: the row says so at once, so the awake cap and every client read it as waking (the tick reads the provider next).
      const slept = await env.DB.prepare(`
        update cloud_computers set status = 'waking', status_changed_at = ?
        where instance_id = ? and user_id = ? and deleted_at is null and status = 'sleeping'
      `).bind(now, row.instance_id, row.user_id).run()
        .then((result) => (result.meta?.changes ?? 0) > 0, (error: unknown) => {
          reportCloudFailure("cloud.timed_wake_record_failed", { instanceId: row.instance_id, message: error instanceof Error ? error.message : "unknown" });
          // Unknown: the request reached it, so it is read as woken.
          return true;
        });
      if (slept) logCloud("cloud.timed_wake_recorded", { userId: row.user_id, instanceId: row.instance_id });
      outcome = slept ? "woke" : "awake";
    } else failed += 1;
    const givingUp = !reached && (!WAKE_URL.test(row.wake_url) || now - row.wake_at > GIVE_UP_AFTER_MS);
    if (givingUp) outcome = "gave_up_unreachable";
    if (outcome) await settle(row, outcome);
  }));
  return { woken, failed };
}

/** A Mac's timed wake through `wakeMac`; a throw is a failure the next tick tries again. */
async function wakeMacRow(row: { user_id: string; instance_id: string }, now: number, wakeMac: MacTimedWake | undefined): Promise<MacTimedWakeOutcome> {
  if (!wakeMac) return "failed";
  try {
    return await wakeMac(row, now);
  } catch (error) {
    reportCloudFailure("cloud.timed_wake_mac_failed", { instanceId: row.instance_id, error: error instanceof Error ? error.name : "unknown" });
    return "failed";
  }
}
