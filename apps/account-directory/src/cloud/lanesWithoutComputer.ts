/**
 * Lanes whose ADE Cloud computer is gone while the lane stays (migration
 * 0021). The lane lived on its computer, so with the computer gone only this
 * row says the lane exists: every ADE (desktop, phone, web) reads it here
 * with no wake. The lane's chats stay readable from the saved copy
 * (`chats.ts`), filed under the old computer's machine key.
 *
 * A row comes to exist when a person frees the computer ("Keep the lane on a
 * fresh computer": the desktop pushed the work first), the idle cleanup
 * removes it (`idleCleanup.ts`: it rested with every lane's work saved on ADE
 * Cloud, `laneBackups.ts`; `inactive` rows are from the old 30-day rule), or a
 * cheaper plan's limits free it (`planCleanup.ts`: saved the same way). A new computer made for the same lane id ends it; so does the
 * person deleting the lane, which also deletes the lane's backups.
 */

import { CLOUD_LANE_METADATA, CLOUD_PATHS, type CloudLaneSizeId, type CloudLaneWithoutComputer } from "./contract";
import { cloudSizeFor } from "./plans";
import { ROW_ID, UNREADABLE_REQUEST_MESSAGE, fail, json, readJson } from "./http";
import type { CloudDb, ComputerRow } from "./store";

const LANE_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const MAX_TEXT = 300;

type LaneRow = {
  lane_id: string;
  lane_name: string;
  project_origin: string | null;
  branch_ref: string | null;
  reason: string;
  type: string;
  cpu: number;
  memory_gb: number;
  former_instance_id: string;
  former_machine_key: string | null;
  created_at: number;
};

function clip(value: string | null | undefined): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, MAX_TEXT) : null;
}

/** The lane a computer holds, as the server keeps it on the computer's row (migration 0021). */
export type CloudLaneFacts = {
  laneId: string | null;
  laneName: string | null;
  projectOrigin: string | null;
  branch: string | null;
};

type LaneColumns = Pick<ComputerRow, "lane_id" | "lane_name" | "lane_project_origin" | "lane_branch">;

/** The lane facts in an instance's metadata; each one null when missing or unreadable. */
export function laneFactsOf(metadata: Record<string, string> | null | undefined): CloudLaneFacts {
  const laneId = clip(metadata?.[CLOUD_LANE_METADATA.laneId]);
  return {
    laneId: laneId && LANE_ID.test(laneId) ? laneId : null,
    laneName: clip(metadata?.[CLOUD_LANE_METADATA.laneName]),
    projectOrigin: clip(metadata?.[CLOUD_LANE_METADATA.projectOrigin]),
    branch: clip(metadata?.[CLOUD_LANE_METADATA.branch]),
  };
}

/** The row's lane facts. */
export function laneFactsOfRow(computer: Partial<LaneColumns>): CloudLaneFacts {
  return {
    laneId: computer.lane_id ?? null,
    laneName: computer.lane_name ?? null,
    projectOrigin: computer.lane_project_origin ?? null,
    branch: computer.lane_branch ?? null,
  };
}

/** `first`'s facts, with `second` filling what `first` lacks. */
export function mergeLaneFacts(first: CloudLaneFacts, second: CloudLaneFacts): CloudLaneFacts {
  return {
    laneId: first.laneId ?? second.laneId,
    laneName: first.laneName ?? second.laneName,
    projectOrigin: first.projectOrigin ?? second.projectOrigin,
    branch: first.branch ?? second.branch,
  };
}

/** Whether the facts name a lane: the row a kept lane needs has an id and a name. */
export const namesLane = (facts: CloudLaneFacts): boolean => facts.laneId != null && facts.laneName != null;

/**
 * Brings the row's lane facts up to what the instance's metadata says, or null
 * when nothing would change. A fact the metadata lacks keeps the row's value
 * (a read that comes back without it never erases what the server knew).
 * Updates `computer` in place.
 */
export function laneFactsStatement(
  env: CloudDb,
  instanceId: string,
  computer: Partial<LaneColumns>,
  metadata: Record<string, string> | null | undefined,
): D1PreparedStatement | null {
  const next = laneFactsOf(metadata);
  const changed = (next.laneId != null && next.laneId !== computer.lane_id)
    || (next.laneName != null && next.laneName !== computer.lane_name)
    || (next.projectOrigin != null && next.projectOrigin !== computer.lane_project_origin)
    || (next.branch != null && next.branch !== computer.lane_branch);
  if (!changed) return null;
  computer.lane_id = next.laneId ?? computer.lane_id ?? null;
  computer.lane_name = next.laneName ?? computer.lane_name ?? null;
  computer.lane_project_origin = next.projectOrigin ?? computer.lane_project_origin ?? null;
  computer.lane_branch = next.branch ?? computer.lane_branch ?? null;
  return env.DB.prepare(`
    update cloud_computers set lane_id = coalesce(?, lane_id), lane_name = coalesce(?, lane_name),
      lane_project_origin = coalesce(?, lane_project_origin), lane_branch = coalesce(?, lane_branch)
    where instance_id = ? and deleted_at is null
  `).bind(next.laneId, next.laneName, next.projectOrigin, next.branch, instanceId);
}

/**
 * Marks the computer's lane to be kept when its row closes, with the facts it
 * keeps (`facts`, already merged from the row and a live read). Written before
 * the provider's delete, so a close after a crash (the tick finding the
 * computer gone) still keeps the lane. Updates `computer` in place.
 */
export function markKeepLaneStatement(
  env: CloudDb,
  computer: Pick<ComputerRow, "instance_id"> & Partial<LaneColumns & Pick<ComputerRow, "lane_keep_reason">>,
  facts: CloudLaneFacts,
  reason: CloudLaneWithoutComputer["reason"],
): D1PreparedStatement {
  computer.lane_id = facts.laneId;
  computer.lane_name = facts.laneName;
  computer.lane_project_origin = facts.projectOrigin;
  computer.lane_branch = facts.branch;
  computer.lane_keep_reason = reason;
  return env.DB.prepare(`
    update cloud_computers set lane_id = ?, lane_name = ?, lane_project_origin = ?, lane_branch = ?, lane_keep_reason = ?
    where instance_id = ? and deleted_at is null
  `).bind(facts.laneId, facts.laneName, facts.projectOrigin, facts.branch, reason, computer.instance_id);
}

/** Takes the mark back after a delete that didn't happen. */
export function unmarkKeepLaneStatement(env: CloudDb, instanceId: string): D1PreparedStatement {
  return env.DB.prepare("update cloud_computers set lane_keep_reason = null where instance_id = ? and deleted_at is null").bind(instanceId);
}

/**
 * The statement that keeps a computer's lane as its row closes, from the row
 * itself: it writes only when the row was marked (`lane_keep_reason`) and
 * names a lane, and no other live computer of the account holds that lane (a
 * move's new computer does: then the lane still has a computer). It must run
 * before the close clears the row's lane facts. The machine it names is the
 * computer's own, or for a continue launch's computer that never finished
 * (`markContinuedLaneKept`) the continued chat's machine, where its chats are.
 */
export function keepLaneStatement(env: CloudDb, instanceId: string, now: number): D1PreparedStatement {
  return env.DB.prepare(`
    insert into cloud_lanes_without_computer
      (user_id, lane_id, lane_name, project_origin, branch_ref, reason, type, cpu, memory_gb, former_instance_id, former_machine_key, created_at)
    select c.user_id, c.lane_id, c.lane_name, c.lane_project_origin, c.lane_branch, c.lane_keep_reason,
      case when c.type in ('vm', 'mac') then c.type else 'default' end, c.cpu, c.memory_gb, c.instance_id,
      -- A continue's computer that never finished its launch never held the lane's chats: they stay filed under the chat's machine.
      coalesce((select l.continue_machine_key from cloud_launches l
        where l.launch_id = c.request_id and l.user_id = c.user_id and l.continue_chat_id is not null and l.state <> 'done'), c.machine_key), ?
    from cloud_computers c
    where c.instance_id = ? and c.deleted_at is null and c.lane_keep_reason in ('freed', 'inactive', 'idle_cleanup', 'plan_limit')
      and c.lane_id is not null and c.lane_name is not null
      and not exists (
        select 1 from cloud_computers o
        where o.user_id = c.user_id and o.lane_id = c.lane_id and o.deleted_at is null and o.instance_id <> c.instance_id
      )
    on conflict (user_id, lane_id) do update set
      lane_name = excluded.lane_name, project_origin = excluded.project_origin,
      branch_ref = coalesce(excluded.branch_ref, cloud_lanes_without_computer.branch_ref),
      reason = excluded.reason, type = excluded.type, cpu = excluded.cpu, memory_gb = excluded.memory_gb,
      former_instance_id = excluded.former_instance_id, former_machine_key = excluded.former_machine_key,
      created_at = excluded.created_at
  `).bind(now, instanceId);
}

/** A computer for the lane again: its row here ends. Null when there is no lane. */
export function endLaneStatement(env: CloudDb, userId: string, laneId: string | null | undefined): D1PreparedStatement | null {
  if (!laneId) return null;
  return env.DB.prepare("delete from cloud_lanes_without_computer where user_id = ? and lane_id = ?").bind(userId, laneId);
}

/** What a Mac lane is called while the Mac switch doesn't reach the account: a plain lane at Medium's shape, nothing of the Mac. */
const HIDDEN_MAC_LANE = { type: "default", cpu: 4, memoryGb: 8 } as const;

/**
 * The size a lane's last computer had, as a message that continues its chats
 * makes it again (`CloudLaneWithoutComputer.sizeId`): one of the four sizes,
 * or `mac` while the Mac switch reaches the account (otherwise the plain lane
 * it reads as). Null for a size DAEX no longer offers.
 */
export function laneSizeIdOf(shape: { type: string; cpu: number; memory_gb: number }, macShown: boolean): CloudLaneSizeId | null {
  if (shape.type === "mac") return macShown ? "mac" : cloudSizeFor(HIDDEN_MAC_LANE.type, HIDDEN_MAC_LANE.cpu, HIDDEN_MAC_LANE.memoryGb)?.tier ?? null;
  return cloudSizeFor(shape.type, shape.cpu, shape.memory_gb)?.tier ?? null;
}

type LaneShape = { lane_id: string; type: string; cpu: number; memory_gb: number };

/**
 * Each lane's last size, as a message that continues one of its chats makes it
 * again (`chatMessages.ts` `laneFactsForChat`): its kept lane record's, else
 * its newest computer's (deleted ones included). A lane with neither is left
 * out. Two reads, whatever the number of lanes.
 */
export async function lastLaneSizeIds(env: { DB: CloudDb["DB"] }, userId: string, laneIds: readonly string[], macShown: () => Promise<boolean>): Promise<Map<string, CloudLaneSizeId | null>> {
  if (laneIds.length === 0) return new Map();
  const lanes = JSON.stringify([...new Set(laneIds)]);
  const [kept, computers] = await Promise.all([
    env.DB.prepare("select lane_id, type, cpu, memory_gb from cloud_lanes_without_computer where user_id = ? and lane_id in (select value from json_each(?))").bind(userId, lanes).all<LaneShape>(),
    env.DB.prepare("select lane_id, type, cpu, memory_gb from cloud_computers where user_id = ? and lane_id in (select value from json_each(?)) order by created_at desc").bind(userId, lanes).all<LaneShape>(),
  ]);
  const shapes = new Map<string, LaneShape>();
  // Kept records first, then each lane's newest computer (rows come newest first).
  for (const row of [...(kept.results ?? []), ...(computers.results ?? [])]) if (!shapes.has(row.lane_id)) shapes.set(row.lane_id, row);
  const mac = [...shapes.values()].some((shape) => shape.type === "mac") && await macShown();
  return new Map([...shapes].map(([laneId, shape]) => [laneId, laneSizeIdOf(shape, mac)]));
}

function toLane(row: LaneRow, macShown: boolean): CloudLaneWithoutComputer {
  if (row.type === "mac" && !macShown) return { ...toLane({ ...row, type: "default" }, false), ...HIDDEN_MAC_LANE, sizeId: laneSizeIdOf(row, false) };
  return {
    laneId: row.lane_id,
    laneName: row.lane_name,
    projectOrigin: row.project_origin,
    branchRef: row.branch_ref,
    reason: row.reason === "inactive" || row.reason === "idle_cleanup" || row.reason === "plan_limit" ? row.reason : "freed",
    type: row.type === "vm" || row.type === "mac" ? row.type : "default",
    cpu: row.cpu,
    memoryGb: row.memory_gb,
    sizeId: laneSizeIdOf(row, macShown),
    formerInstanceId: row.former_instance_id,
    formerMachineKey: row.former_machine_key,
    since: row.created_at,
  };
}

export async function listLanesWithoutComputer(env: CloudDb, userId: string, macShown = false): Promise<CloudLaneWithoutComputer[]> {
  const rows = await env.DB.prepare(
    "select * from cloud_lanes_without_computer where user_id = ? order by created_at desc limit 200",
  ).bind(userId).all<LaneRow>();
  return (rows.results ?? []).map((row) => toLane(row, macShown));
}

/** What a forget deletes with the record: everything, or (a lane moved to the person's machine) all but what moved there. */
export type KeptLaneDataDelete = (laneId: string, keep?: { machineKey: string; backups: boolean }) => Promise<unknown>;

/**
 * `GET /cloud/lanes/without-computer`, `DELETE /cloud/lanes/without-computer/:lane`
 * and `POST /cloud/lanes/without-computer/:lane/moved` (`CloudLaneMovedRequest`).
 * Needs no provider.
 *
 * `moved` is the forget of a lane that came back on the person's own machine:
 * the chats and CLI copies that moved to its machine key stay, and with
 * `keepBackups` (the lane there has other work than its backup) so do the
 * backups. A new route rather than a flag on the delete, so an older server
 * answers 404 and deletes nothing.
 */
export async function routeLanesWithoutComputer(request: Request, path: string, env: CloudDb, userId: string, deleteLaneData?: KeptLaneDataDelete, macShown?: () => Promise<boolean>): Promise<Response> {
  const rest = path.slice(CLOUD_PATHS.lanesWithoutComputer.length).split("/").filter(Boolean);
  if (rest.length === 0) {
    return request.method === "GET" ? json({ lanes: await listLanesWithoutComputer(env, userId, macShown ? await macShown() : false) }) : notFound();
  }
  let laneId = "";
  try {
    laneId = decodeURIComponent(rest[0] ?? "");
  } catch {
    laneId = "";
  }
  const moved = rest.length === 2 && rest[1] === "moved" && request.method === "POST";
  if (!LANE_ID.test(laneId) || !(moved || (rest.length === 1 && request.method === "DELETE"))) return notFound();
  let keep: { machineKey: string; backups: boolean } | undefined;
  if (moved) {
    const body = await readJson(request);
    const machineKey = typeof body?.toMachineKey === "string" ? body.toMachineKey.trim() : "";
    if (!ROW_ID.test(machineKey) || typeof body?.keepBackups !== "boolean") return fail("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
    keep = { machineKey, backups: body.keepBackups };
  }
  // A lane a computer still holds is not a lane without one: its saved work stays with it.
  const live = await env.DB.prepare("select 1 as n from cloud_computers where user_id = ? and lane_id = ? and deleted_at is null limit 1").bind(userId, laneId).first<{ n: number }>();
  if (live) return fail("lane_has_computer", "This lane has a computer on DAEX Cloud. Delete the lane instead.", 409);
  // The lane is gone from ADE Cloud, so its saved work and its chats on every computer go with it
  // (all but what moved to the person's machine). First, and the record last: a delete that fails
  // part way keeps the record, so the same forget again finishes it (each delete finds only what is left).
  await deleteLaneData?.(laneId, keep);
  const result = await env.DB.prepare("delete from cloud_lanes_without_computer where user_id = ? and lane_id = ?").bind(userId, laneId).run();
  return json({ forgotten: (result.meta?.changes ?? 0) > 0 });
}

function notFound(): Response {
  return fail("not_found", "DAEX Cloud has no such lane.", 404);
}
