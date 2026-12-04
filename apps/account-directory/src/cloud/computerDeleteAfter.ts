import { deleteSavedChatsForLaneEverywhere, deleteSavedDataForMachine } from "./chats";
import { deleteBackupsWithComputer } from "./laneBackups";
import { deleteMentionSnapshotsForMachineStatement } from "./mentionSnapshots";
import { reportCloudFailure, type CloudEnv, type ComputerRow } from "./store";

/** Another live, unmarked computer of the same account holding this `machine_key` or `lane_id`. */
function liveOtherComputerStatement(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id">,
  column: "machine_key" | "lane_id",
  value: string,
): D1PreparedStatement {
  return env.DB.prepare(
    `select 1 from cloud_computers where user_id = ? and ${column} = ? and instance_id <> ? and deleted_at is null and mac_delete_after_save_at is null limit 1`,
  ).bind(computer.user_id, value, computer.instance_id);
}

export type AfterDeleteOptions = { keepChats?: boolean; keepBackups?: boolean; botDeleted?: boolean };

/** What a computer delete keeps or purges, from its reason and any explicit flags on the request or mark. */
export function afterDeleteOptionsFor(
  reason: string | null | undefined,
  explicit: { keepChats?: unknown; keepBackups?: unknown; botDeleted?: unknown } = {},
): AfterDeleteOptions {
  const keepChats = explicit.keepChats === true || reason === "moved" || reason === "bot_moved";
  const keepBackups = explicit.keepBackups === true || reason === "bot_moved";
  const botDeleted = !keepChats && !keepBackups && (explicit.botDeleted === true || reason === "bot_deleted");
  return {
    ...(keepChats ? { keepChats: true } : {}),
    ...(keepBackups ? { keepBackups: true } : {}),
    ...(botDeleted ? { botDeleted: true } : {}),
  };
}

/**
 * What a delete that keeps no lane takes once the computer is gone: the
 * backups made on it (and the lane's own when the person deleted the lane:
 * `personDeletedLane`, unless `keepBackups` asked to keep them), its saved
 * chats, CLI/shell copies, fork capsules, Git summaries and `@` menus (unless
 * `keepChats` asked to keep its saved chats readable), when the person
 * deleted the lane any earlier computer's saved copies of that lane too, and
 * when a launched scout was deleted (`botDeleted`) any earlier deleted
 * launched computers' kept chats and backups for that same scout. Runs once,
 * after the provider's delete: right after it (`handleDelete`), or, for a
 * DAEX Cloud Mac whose delete waited on NoMac, after the sweep's delete
 * (`deleteOwedComputers`). True when every step went; a failed backup delete
 * throws, a failed saved-data/menu/earlier-scout delete is reported and
 * answers false, so the sweep tries again.
 */
export async function afterComputerDeleted(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
  personDeletedLane: boolean,
  options: AfterDeleteOptions = {},
): Promise<boolean> {
  // Only the person's delete takes the lane's backups. A failed create, a cancelled
  // launch, a move or a cleanup also keeps no lane, but the backup may be the lane's only copy.
  if (!options.keepBackups) {
    await deleteBackupsWithComputer(env, computer, personDeletedLane);
  }
  const dataOk = options.keepChats
    ? true
    : await deleteSavedDataWithComputer(env, computer, personDeletedLane);
  // The @ menu it saved lists its lane's files: it goes with a delete that keeps no lane.
  const menusOk = computer.machine_key ? await deleteMenusWithComputer(env, computer) : true;
  // When a launched scout is deleted, also purge saved chats and backups kept from earlier
  // `bot_moved` launched computers of the same scout (never legacy `ade_cto_home` rows).
  const earlierOk = options.botDeleted && !options.keepChats && !options.keepBackups
    ? await deleteEarlierScoutComputersData(env, computer)
    : true;
  return dataOk && menusOk && earlierOk;
}

/**
 * Purges backups, saved data and `@` menus kept for an already-deleted
 * computer (unless another live computer shares its `machine_key`). Never
 * throws: returns false when any step fails so a later sweep retries.
 */
export async function purgeDeletedComputerSavedData(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
): Promise<boolean> {
  let ok = true;
  try {
    await deleteBackupsWithComputer(env, computer, false);
  } catch (error) {
    reportCloudFailure("cloud.backup_delete_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    ok = false;
  }
  if (!await deleteSavedDataWithComputer(env, computer, false)) ok = false;
  if (!await deleteMenusWithComputer(env, computer)) ok = false;
  return ok;
}

/**
 * Purges saved chats, backups and `@` menus kept on earlier deleted launched
 * computers of the same scout when that scout is deleted (`bot_deleted`).
 * Never touches legacy `ade_cto_home` computers (`launched = 0`) or any
 * `machine_key` still shared by a live computer. Never throws.
 */
async function deleteEarlierScoutComputersData(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key">,
): Promise<boolean> {
  try {
    const link = await env.DB.prepare(
      "select bot_id from cloud_bot_computers where instance_id = ? and user_id = ? and launched = 1",
    ).bind(computer.instance_id, computer.user_id).first<{ bot_id: string }>();
    if (!link) return true;
    const earlier = (await env.DB.prepare(`
      select c.instance_id, c.machine_key, c.lane_id
      from cloud_bot_computers b
      join cloud_computers c on c.instance_id = b.instance_id and c.user_id = b.user_id
      where b.user_id = ? and b.bot_id = ? and b.launched = 1
        and c.instance_id <> ? and c.deleted_at is not null and c.machine_key is not null
    `).bind(computer.user_id, link.bot_id, computer.instance_id).all<Pick<ComputerRow, "instance_id" | "machine_key" | "lane_id">>()).results ?? [];
    // `computer.machine_key` was already cleaned up by `afterComputerDeleted` above.
    const seenKeys = new Set<string>(computer.machine_key ? [computer.machine_key.toLowerCase()] : []);
    let ok = true;
    for (const prior of earlier) {
      if (!prior.machine_key) continue;
      const key = prior.machine_key.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const target = { user_id: computer.user_id, instance_id: prior.instance_id, machine_key: prior.machine_key, lane_id: prior.lane_id };
      if (!await purgeDeletedComputerSavedData(env, target)) ok = false;
    }
    return ok;
  } catch (error) {
    reportCloudFailure("cloud.earlier_scout_data_delete_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    return false;
  }
}

/**
 * Deletes the deleted computer's saved chats, CLI/shell copies, capsules and Git
 * summaries unless another live computer shares its machine key, and when the
 * person deleted its lane (and no live computer or kept lane still holds that
 * lane), every earlier computer's copies of that lane too (`@` menus wait for
 * `deleteMenusWithComputer`). Never throws: false when a step failed so the
 * sweep tries again.
 */
export async function deleteSavedDataWithComputer(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
  personDeletedLane: boolean,
): Promise<boolean> {
  try {
    if (computer.machine_key) {
      const liveOther = await liveOtherComputerStatement(env, computer, "machine_key", computer.machine_key).first();
      if (!liveOther) {
        await deleteSavedDataForMachine(env, computer.user_id, computer.machine_key);
      }
    }
    if (personDeletedLane && computer.lane_id) {
      const [liveLane, keptLane] = await Promise.all([
        liveOtherComputerStatement(env, computer, "lane_id", computer.lane_id).first(),
        env.DB.prepare(
          "select 1 from cloud_lanes_without_computer where user_id = ? and lane_id = ? limit 1",
        ).bind(computer.user_id, computer.lane_id).first(),
      ]);
      if (!liveLane && !keptLane) {
        await deleteSavedChatsForLaneEverywhere(env, computer.user_id, computer.lane_id, null, {
          allowMissingBucket: true,
          includeMentionSnapshots: false,
        });
      }
    }
    return true;
  } catch (error) {
    reportCloudFailure("cloud.saved_data_delete_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    return false;
  }
}

/** A deleted computer's saved @ menus, unless another live computer answers to its machine key. Never throws: false when it failed. */
async function deleteMenusWithComputer(env: CloudEnv, computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key">): Promise<boolean> {
  if (!computer.machine_key) return true;
  try {
    const liveOther = await liveOtherComputerStatement(env, computer, "machine_key", computer.machine_key).first();
    if (!liveOther) await deleteMentionSnapshotsForMachineStatement(env, computer.user_id, computer.machine_key).run();
    return true;
  } catch (error) {
    reportCloudFailure("cloud.mention_snapshot_delete_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    return false;
  }
}
