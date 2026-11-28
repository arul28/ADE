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

/** Why an idle sleep waited, as its power log row says (`idle_refused_busy`). */
export type IdleBusyCause = "launch" | "queued_message" | "recent_use";

/** The power log action of a refused idle sleep; its reason is the cause. */
export const IDLE_REFUSED_ACTION = "idle_refused_busy";

type IdleBusyRead = { launch: number; queued: number; recent_use: number; refusals: number };

/**
 * Whether the computer's idle sleep waits now, and why; null when it sleeps.
 * One read on indexed columns: a launch for it still before its chat
 * (`cloud_launches`, not ended), a chat message queued for it and not
 * delivered (`cloud_chat_messages`), and a person's use in the last minute (a
 * wake or start, a message or reply proof, a launch's use of it, a queued
 * message). Refusals count in a row: since the last other power change and the
 * last use, within {@link IDLE_BUSY_RECENT_MS}; at {@link IDLE_REFUSALS_IN_A_ROW}
 * it sleeps anyway.
 */
export async function idleSleepBusy(env: CloudEnv, computer: Pick<ComputerRow, "instance_id">, now: number): Promise<IdleBusyCause | null> {
  const recent = now - IDLE_BUSY_RECENT_MS;
  const row = await env.DB.prepare(`
    with uses (at) as (
      select max(created_at) from cloud_power_log where instance_id = ?1 and action in ('start', 'wake') and created_at >= ?2
      union all select max(at) from cloud_ad_proofs where instance_id = ?1 and at >= ?2
      union all select max(computer_used_at) from cloud_launches where instance_id = ?1 and computer_used_at >= ?2
      union all select max(created_at) from cloud_chat_messages where instance_id = ?1 and created_at >= ?2
    )
    select
      exists (select 1 from cloud_launches where instance_id = ?1 and state not in ('draft', 'done', 'failed', 'cancelled', 'retrying') and updated_at >= ?2) as launch,
      exists (select 1 from cloud_chat_messages where instance_id = ?1 and state in ('queued', 'sending', 'waiting_for_sign_in') and updated_at >= ?2) as queued,
      coalesce((select max(at) from uses), 0) >= ?3 as recent_use,
      (select count(*) from cloud_power_log where instance_id = ?1 and action = '${IDLE_REFUSED_ACTION}' and created_at > max(
        ?2,
        coalesce((select max(at) from uses), 0),
        coalesce((select max(created_at) from cloud_power_log where instance_id = ?1 and created_at >= ?2 and action <> '${IDLE_REFUSED_ACTION}'), 0)
      )) as refusals
  `).bind(computer.instance_id, recent, now - IDLE_RECENT_USE_MS).first<IdleBusyRead>();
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
