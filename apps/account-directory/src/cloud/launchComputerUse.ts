import { reportCloudFailure, type CloudEnv } from "./store";

/**
 * Whether a launch's computer had use other than the launch's own, before
 * its chat started. The server never deletes a computer the person used for
 * them: a sign-in timeout, a Retry and the cleanup sweeps keep it
 * (`launches.ts`), and a cancel, the person's own act, says so first
 * (`computerInUse` on the launch record).
 */

/** The launch columns these read (migrations 0029, 0039, 0076, 0083). */
export type LaunchComputerRow = {
  launch_id: string;
  user_id: string;
  instance_id: string | null;
  continue_chat_id?: string | null;
  session_id: string | null;
  sign_in_used_at?: number | null;
  computer_used_at?: number | null;
  created_at: number;
};

/** The launch's agent stage (`AGENT_STAGE` in launches.ts): from its start, the work on the computer is the launch's own. */
export const LAUNCH_AGENT_STAGE = "agent";

/** The launch states whose computer's use is noted (`noteLaunchComputerUse`): its brain runs, and a sweep or a Retry could still delete it. */
const USE_NOTED_STATES = ["joined", "waiting_for_sign_in", "running", "failed"] as const;

/**
 * The brain's `/use`, or an activity report naming work (a terminal, a chat
 * or CLI turn, an outside agent's turn), on a launch's computer before its
 * chat started: the launch notes it, whatever the sign-in wait's free window
 * did. Once its agent's stage started, the launch's own chat or CLI is the
 * work the report names, so nothing is noted (and nothing deletes the
 * computer from then on). One indexed write; never fails the report.
 */
export async function noteLaunchComputerUse(env: CloudEnv, instanceId: string, now: number): Promise<void> {
  try {
    await env.DB.prepare(`
      update cloud_launches set computer_used_at = ? where instance_id = ? and computer_used_at is null
        and state in (select value from json_each(?))
        and not exists (
          select 1 from json_each(case when json_valid(stages_json) then stages_json else '[]' end)
          where json_extract(value, '$.id') = ? and coalesce(json_extract(value, '$.status'), 'pending') <> 'pending'
        )
    `).bind(now, instanceId, JSON.stringify(USE_NOTED_STATES), LAUNCH_AGENT_STAGE).run();
  } catch (error) {
    reportCloudFailure("cloud.launch_computer_use_note_failed", { instanceId, message: error instanceof Error ? error.name : "unknown" });
  }
}

/**
 * Whether this launch's computer had use other than the launch's own: the
 * server never deletes such a computer for the person (a sign-in timeout, a
 * Retry, a cleanup sweep). Use is a noted `/use` or work report
 * (`computer_used_at`, `sign_in_used_at`), another chat's saved copy or ad
 * proof on it, an outside agent's message or full-price work on it, agents
 * running in its last report, or an automation run sent to it after the
 * launch (its own run, an automation's launch, is not). A read that fails counts as use: when in doubt, it is kept. Found
 * use is noted on the launch, so later sweeps skip it and its record says so.
 */
export async function launchComputerInUse(env: CloudEnv, row: LaunchComputerRow, now: number): Promise<boolean> {
  if (!row.instance_id) return false;
  if (row.computer_used_at != null) return true;
  // The launch's own chat: its first message's proof and any copy of it are not other use. Another chat's ad
  // proof rows count with their markers (`adPrice.ts` `notMarkerSql`): a message refused for room (`ref:`) or a
  // turn's send ask (`ask:`) is still a message the person's app sent in that chat on this computer, so the
  // computer holds that chat. A meter mark (`fmr:`) names no computer.
  const ownChats = JSON.stringify([row.launch_id, row.continue_chat_id, row.session_id].filter((id): id is string => Boolean(id)));
  // Use in the sign-in wait's free window is use too: noted below like any found use, so the sweeps agree.
  let used = row.sign_in_used_at != null;
  if (!used) {
    try {
      const found = await env.DB.prepare(`
        select (
          exists (select 1 from cloud_chat_copies where user_id = ? and instance_id = ? and chat_id not in (select value from json_each(?)))
          or exists (select 1 from cloud_ad_proofs where user_id = ? and instance_id = ? and chat_id not in (select value from json_each(?)))
          or exists (select 1 from cloud_ad_targets where target = ? and user_id = ? and (outside_at is not null or full_work_at is not null))
          or exists (select 1 from cloud_computer_activity where instance_id = ? and running_agents > 0)
          or exists (select 1 from cloud_automation_runs where user_id = ? and instance_id = ? and run_id <> ? and created_at > ?)
        ) as used
      `).bind(
        row.user_id, row.instance_id, ownChats,
        row.user_id, row.instance_id, ownChats,
        row.instance_id, row.user_id,
        row.instance_id,
        row.user_id, row.instance_id, row.launch_id, row.created_at,
      ).first<{ used: number }>();
      used = Boolean(found?.used);
    } catch (error) {
      used = true;
      reportCloudFailure("cloud.launch_computer_use_read_failed", { launchId: row.launch_id, message: error instanceof Error ? error.name : "unknown" });
    }
  }
  if (!used) return false;
  try {
    await env.DB.prepare("update cloud_launches set computer_used_at = ? where launch_id = ? and computer_used_at is null").bind(now, row.launch_id).run();
    row.computer_used_at ??= now;
  } catch (error) {
    reportCloudFailure("cloud.launch_computer_use_note_failed", { launchId: row.launch_id, message: error instanceof Error ? error.name : "unknown" });
  }
  return true;
}
