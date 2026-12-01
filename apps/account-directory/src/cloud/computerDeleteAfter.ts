import { deleteBackupsWithComputer } from "./laneBackups";
import { deleteMentionSnapshotsForMachineStatement } from "./mentionSnapshots";
import { reportCloudFailure, type CloudEnv, type ComputerRow } from "./store";

/**
 * What a delete that keeps no lane takes once the computer is gone: the
 * backups made on it (and the lane's own when the person deleted the lane:
 * `personDeletedLane`), and the @ menus it saved. Runs once, after the
 * provider's delete: right after it (`handleDelete`), or, for a DAEX Cloud
 * Mac whose delete waited on NoMac, after the sweep's delete
 * (`deleteOwedComputers`). True when every step went; a failed backup
 * delete throws, a failed menu delete is reported and answers false, so the
 * sweep tries again.
 */
export async function afterComputerDeleted(
  env: CloudEnv,
  computer: Pick<ComputerRow, "user_id" | "instance_id" | "machine_key" | "lane_id">,
  personDeletedLane: boolean,
): Promise<boolean> {
  // Only the person's delete takes the lane's backups. A failed create, a cancelled
  // launch, a move or a cleanup also keeps no lane, but the backup may be the lane's only copy.
  await deleteBackupsWithComputer(env, computer, personDeletedLane);
  // The @ menu it saved lists its lane's files: it goes with a delete that keeps no lane.
  return computer.machine_key ? await deleteMenusWithComputer(env, computer) : true;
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
