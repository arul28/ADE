import { deleteSavedChatsForLaneEverywhere, deleteSavedDataForMachine } from "./chats";
import { deleteBackupsWithComputer } from "./laneBackups";
import { deleteMentionSnapshotsForMachineStatement } from "./mentionSnapshots";
import { reportCloudFailure, type CloudEnv, type ComputerRow } from "./store";

/**
 * What a delete that keeps no lane takes once the computer is gone: the
 * backups made on it (and the lane's own when the person deleted the lane:
 * `personDeletedLane`), its saved chats, CLI/shell copies, fork capsules, Git
 * summaries and `@` menus (unless `keepChats` asked to keep its saved chats
 * readable), and—when the person deleted the lane—any earlier computer's saved
 * copies of that lane too. Runs once, after the provider's delete: right after
 * it (`handleDelete`), or, for a DAEX Cloud Mac whose delete waited on NoMac,
 * after the sweep's delete (`deleteOwedComputers`). True when every step went;
 * a failed backup delete throws, a failed saved-data/menu delete is reported
 * and answers false, so the sweep tries again.
 */
export async function afterComputerDeleted(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
  personDeletedLane: boolean,
  options: { keepChats?: boolean } = {},
): Promise<boolean> {
  // Only the person's delete takes the lane's backups. A failed create, a cancelled
  // launch, a move or a cleanup also keeps no lane, but the backup may be the lane's only copy.
  await deleteBackupsWithComputer(env, computer, personDeletedLane);
  const dataOk = options.keepChats
    ? true
    : await deleteSavedDataWithComputer(env, computer, personDeletedLane, { includeMentionSnapshots: false });
  // The @ menu it saved lists its lane's files: it goes with a delete that keeps no lane.
  const menusOk = computer.machine_key ? await deleteMenusWithComputer(env, computer) : true;
  return dataOk && menusOk;
}

/**
 * Deletes the deleted computer's saved chats, CLI/shell copies, capsules, Git
 * summaries (and optionally `@` menus) unless another live computer shares its
 * machine key, and when the person deleted its lane (and no live computer or
 * kept lane still holds that lane), every earlier computer's copies of that
 * lane too. Never throws: false when a step failed so the sweep tries again.
 */
export async function deleteSavedDataWithComputer(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
  personDeletedLane: boolean,
  options: { includeMentionSnapshots?: boolean } = {},
): Promise<boolean> {
  try {
    if (computer.machine_key) {
      const liveOther = await env.DB.prepare(
        "select 1 from cloud_computers where user_id = ? and machine_key = ? and instance_id <> ? and deleted_at is null and mac_delete_after_save_at is null limit 1",
      ).bind(computer.user_id, computer.machine_key, computer.instance_id).first();
      if (!liveOther) {
        await deleteSavedDataForMachine(env, computer.user_id, computer.machine_key, {
          allowMissingBucket: true,
          includeMentionSnapshots: options.includeMentionSnapshots,
        });
      }
    }
    if (personDeletedLane && computer.lane_id) {
      const [liveLane, keptLane] = await Promise.all([
        env.DB.prepare(
          "select 1 from cloud_computers where user_id = ? and lane_id = ? and instance_id <> ? and deleted_at is null and mac_delete_after_save_at is null limit 1",
        ).bind(computer.user_id, computer.lane_id, computer.instance_id).first(),
        env.DB.prepare(
          "select 1 from cloud_lanes_without_computer where user_id = ? and lane_id = ? limit 1",
        ).bind(computer.user_id, computer.lane_id).first(),
      ]);
      if (!liveLane && !keptLane) {
        await deleteSavedChatsForLaneEverywhere(env, computer.user_id, computer.lane_id, null, {
          allowMissingBucket: true,
          includeMentionSnapshots: options.includeMentionSnapshots,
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
    const liveOther = await env.DB.prepare("select 1 from cloud_computers where user_id = ? and machine_key = ? and instance_id <> ? and deleted_at is null limit 1")
      .bind(computer.user_id, computer.machine_key, computer.instance_id).first();
    if (!liveOther) await deleteMentionSnapshotsForMachineStatement(env, computer.user_id, computer.machine_key).run();
    return true;
  } catch (error) {
    reportCloudFailure("cloud.mention_snapshot_delete_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    return false;
  }
}
