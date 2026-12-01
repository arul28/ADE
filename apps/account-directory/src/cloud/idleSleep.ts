import { notMarkerSql } from "./adPrice";
import { MOVE_HOLDS_MESSAGES_SQL } from "./moves";
import { logCloud, powerLogStatement, type CloudEnv, type ComputerRow } from "./store";

/**
 * A computer's own idle sleep (`POST /cloud/instances/:id/idle`, its brain's
 * ask after its idle wait) waits while a person just started something for
 * it: a sleep then freezes the computer under the request, which dies, and the
 * person sees a failure. The brain reads any refusal as a wake and asks again
 * after its whole idle wait, never sooner (every image since 2026-11-09).
 * Never for the person's Sleep, the server's own sleeps or stops, or a delete.
 */

/** Only what happened this recently can hold a computer awake: a stuck row never does. */
export const IDLE_BUSY_RECENT_MS = 10 * 60_000;
/** A person's wake or use this recent means the computer is about to get work. */
export const IDLE_RECENT_USE_MS = 60_000;
/** The money guard: after this many refusals in a row, the next ask sleeps the computer anyway. */
export const IDLE_REFUSALS_IN_A_ROW = 2;
/**
 * How far back refusals in a row are read. Far longer than any idle wait (3
 * minutes on Linux, a Mac's idleMinutes, 5 by default), so asks far apart
 * still count in a row; it only bounds the read.
 */
export const IDLE_REFUSAL_STREAK_MS = 2 * 60 * 60_000;

/** Why an idle sleep waited, as its power log row says (`idle_refused_busy`). */
export type IdleBusyCause = "launch" | "queued_message" | "recent_use";

/** The power log action of a refused idle sleep; its reason is the cause. */
export const IDLE_REFUSED_ACTION = "idle_refused_busy";

type IdleBusyRead = { launch: number; queued: number; recent_use: number; refusals: number };

/**
 * Whether the computer's idle sleep waits now, and why; null when it sleeps.
 * One read on indexed columns:
 * - a launch for it still before its chat (`cloud_launches`, not ended);
 * - a chat message queued for it and not delivered (`cloud_chat_messages`);
 * - a person's act in the last minute: a start or wake, a message proof
 *   (`kind` sent; a refused or released message's row is none, `notMarkerSql`),
 *   a chat message queued for it.
 * A launch or message row counts only within {@link IDLE_BUSY_RECENT_MS}.
 * Refusals count in a row since the last power change (start, wake, sleep,
 * stop) and the person's last act, read back {@link IDLE_REFUSAL_STREAK_MS};
 * at {@link IDLE_REFUSALS_IN_A_ROW} it sleeps anyway. A launch's own reports
 * (its stages, the brain's use) are not a person's act and never reset it.
 */
export async function idleSleepBusy(env: CloudEnv, computer: Pick<ComputerRow, "instance_id">, now: number): Promise<IdleBusyCause | null> {
  const row = await env.DB.prepare(`
    with
      streak (since) as (select max(?2, coalesce((
        select max(created_at) from cloud_power_log where instance_id = ?1 and created_at >= ?2 and action in ('start', 'wake', 'sleep', 'stop')
      ), 0))),
      floor (at) as (select min(?4, coalesce((
        select min(created_at) from cloud_power_log where instance_id = ?1 and action = '${IDLE_REFUSED_ACTION}' and created_at > (select since from streak)
      ), ?4))),
      acts (at) as (
        select max(created_at) from cloud_power_log where instance_id = ?1 and action in ('start', 'wake') and created_at >= (select at from floor)
        union all select max(at) from cloud_ad_proofs where instance_id = ?1 and at >= (select at from floor) and kind = 'sent' and ${notMarkerSql()}
        union all select max(created_at) from cloud_chat_messages where instance_id = ?1 and created_at >= (select at from floor)
      ),
      last_act (at) as (select coalesce(max(at), 0) from acts)
    select
      exists (select 1 from cloud_launches where instance_id = ?1 and state not in ('draft', 'done', 'failed', 'cancelled', 'retrying') and updated_at >= ?3) as launch,
      exists (select 1 from cloud_chat_messages where instance_id = ?1 and state in ('queued', 'sending', 'waiting_for_sign_in') and updated_at >= ?3) as queued,
      (select at from last_act) >= ?4 as recent_use,
      (select count(*) from cloud_power_log where instance_id = ?1 and action = '${IDLE_REFUSED_ACTION}'
        and created_at > max((select since from streak), (select at from last_act))) as refusals
  `).bind(computer.instance_id, now - IDLE_REFUSAL_STREAK_MS, now - IDLE_BUSY_RECENT_MS, now - IDLE_RECENT_USE_MS).first<IdleBusyRead>();
  const cause: IdleBusyCause | null = !row ? null : row.launch ? "launch" : row.queued ? "queued_message" : row.recent_use ? "recent_use" : null;
  if (cause && row!.refusals >= IDLE_REFUSALS_IN_A_ROW) {
    logCloud("cloud.idle_sleep_busy_cap", { instanceId: computer.instance_id, cause, refusals: row!.refusals });
    return null;
  }
  return cause;
}

/** The power log row of a refused idle sleep, so support can read why the computer stayed awake. */
export async function noteIdleRefused(env: CloudEnv, computer: Pick<ComputerRow, "instance_id" | "user_id">, cause: IdleBusyCause, now: number): Promise<void> {
  logCloud("cloud.idle_sleep_refused_busy", { instanceId: computer.instance_id, cause });
  await powerLogStatement(env, computer, IDLE_REFUSED_ACTION, cause, now).run();
}

/** The power log action of an idle sleep the server woke again for a message; its reason is the message id. */
export const IDLE_REWOKEN_ACTION = "idle_sleep_rewoken";

/**
 * A message queued for the computer while the server was putting it to sleep
 * for its idle ask, which nothing would deliver until a later wake: its id,
 * else null. Only a message that came in the minute before the ask or during
 * it (one from before the busy read would have refused the sleep), still
 * queued (a claimed one is the computer's own to finish), and never one that
 * woke this computer already: each message wakes it again at most once, and
 * then follows the queue's own rules. A chat's queued message
 * (`cloud_chat_messages`, not one a move holds), or a message the person added
 * to a launch for this computer (`cloud_launch_messages` after its first).
 */
export async function queuedDuringIdleSleep(env: CloudEnv, computer: Pick<ComputerRow, "instance_id" | "user_id">, now: number): Promise<string | null> {
  const row = await env.DB.prepare(`
    select message_id from (
      select message_id, created_at from cloud_chat_messages
      where instance_id = ?1 and user_id = ?2 and via_launch = 0 and state = 'queued' and created_at >= ?3
        and not ${MOVE_HOLDS_MESSAGES_SQL}
      union all
      select lm.message_id, lm.created_at from cloud_launch_messages lm join cloud_launches l on l.launch_id = lm.launch_id
      where l.instance_id = ?1 and lm.user_id = ?2 and lm.seq > 1 and lm.state = 'queued' and lm.created_at >= ?3
    ) as m
    where not exists (select 1 from cloud_power_log p where p.instance_id = ?1 and p.action = '${IDLE_REWOKEN_ACTION}' and p.reason = m.message_id and p.created_at >= ?3)
    order by created_at limit 1
  `).bind(computer.instance_id, computer.user_id, now - IDLE_RECENT_USE_MS).first<{ message_id: string }>();
  return row?.message_id ?? null;
}

