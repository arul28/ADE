import {
  CLOUD_OVERVIEW_MAX_LANES,
  type CloudComputerState,
  type CloudComputerTruth,
  type CloudLaneOverview,
  type CloudProjectOverview,
} from "./contract";
import { listSavedChats } from "./chats";
import { laneWorkOfRow, lastActiveAtOf } from "./diskUsage";
import { countsOf, listGitSummaries } from "./gitSummaries";
import { fail, jsonWithEtag } from "./http";
import { projectKeysOf } from "./repositoryAddresses";
import { laneSizeIdOf } from "./lanesWithoutComputer";
import { githubOriginOf } from "./launches";
import { macReaches } from "./macSwitch";
import { userKeys } from "./seal";
import { listSessionRows } from "./sessionCopies";
import type { CloudEnv, ComputerRow } from "./store";

/**
 * `GET /cloud/projects/overview?origin=`: one project's whole ADE Cloud view
 * with no computer awake, for the web, the phone and a desktop with no
 * computer. One fixed set of indexed reads (computers, lanes without a
 * computer, the first page of chats, sessions and Git summaries); no
 * provider call and no call per row, so it never wakes anything and costs
 * the same for one lane or two hundred. A computer's state comes from the
 * server's own row, the truth every client reads.
 */

const OVERVIEW_CHATS = 50;
const OVERVIEW_SESSIONS = 100;

/** A computer's state from its own row. A delete the idle cleanup claimed outranks the status. */
export function computerStateOf(computer: Pick<ComputerRow, "status" | "idle_deleting_at">): CloudComputerState {
  if (computer.idle_deleting_at != null) return "deleting";
  switch (computer.status) {
    case "running":
    case "restarting":
      return "awake";
    case "waking":
    case "starting":
    case "provisioning":
      return "waking";
    case "updating":
      return "updating";
    case "sleeping":
      return "asleep";
    default:
      return "stopped";
  }
}

export function computerTruthOf(computer: ComputerRow): CloudComputerTruth {
  return {
    instanceId: computer.instance_id,
    machineKey: computer.machine_key,
    laneId: computer.lane_id ?? null,
    state: computerStateOf(computer),
    stateAt: computer.status_changed_at,
    idleSaving: computer.idle_claimed_at != null,
    lastActiveAt: lastActiveAtOf(computer),
  };
}

/** The project identity every saved row uses (`github.com/owner/repo`, lower case). */
function projectKeyOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return githubOriginOf(raw) ?? (raw.trim().toLowerCase() || null);
}

type LaneKeptRow = {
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

export async function handleProjectOverview(url: URL, env: CloudEnv, userId: string, now: number, request?: Request): Promise<Response> {
  const origin = projectKeyOf(url.searchParams.get("origin"));
  if (!origin) return fail("bad_request", "Name the project's repository as `origin`.", 400);
  const keys = await userKeys(env, userId, now);
  if (!keys) return fail("unavailable", "DAEX Cloud can't read this project right now. Try again soon.", 503);
  // A lane or computer kept under another address of the repository (before a rename, or from a machine that reads the other name) is this project's.
  const addressList = await projectKeysOf(env.DB, userId, origin);
  const addresses = new Set(addressList);
  const ofProject = (raw: string | null | undefined): boolean => { const key = projectKeyOf(raw); return key != null && addresses.has(key); };

  // Both lists are the account's own, indexed by user (`idx_cloud_computers_user`) and bounded.
  // Pass `addressList` down so chats, sessions, and git summaries don't each re-query `projectKeysOf`.
  const [computers, kept, chats, sessions, git, macShown] = await Promise.all([
    env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null and mac_delete_after_save_at is null order by created_at desc limit 500").bind(userId).all<ComputerRow>(),
    env.DB.prepare("select * from cloud_lanes_without_computer where user_id = ? order by created_at desc limit 500").bind(userId).all<LaneKeptRow>(),
    listSavedChats(env, keys, userId, { project: origin, projectKeys: addressList, limit: OVERVIEW_CHATS }),
    listSessionRows(env, keys, userId, { project: origin, projectKeys: addressList, limit: OVERVIEW_SESSIONS }),
    listGitSummaries(env, keys, userId, origin, addressList),
    macReaches(env, userId),
  ]);

  // Exclude orphaned shell/CLI copies and Git summaries left behind by computers that were
  // already deleted without keeping the lane or any saved chats.
  const liveMachineKeys = new Set<string>();
  for (const computer of computers.results ?? []) {
    if (computer.machine_key) liveMachineKeys.add(computer.machine_key.toLowerCase());
  }
  const keptLaneIds = new Set<string>();
  const keptMachineKeys = new Set<string>();
  for (const lane of kept.results ?? []) {
    keptLaneIds.add(lane.lane_id);
    if (lane.former_machine_key) keptMachineKeys.add(lane.former_machine_key.toLowerCase());
  }
  const chatMachineKeys = new Set<string>();
  for (const chat of chats.chats) {
    if (chat.machineKey) chatMachineKeys.add(chat.machineKey.toLowerCase());
  }
  // When the first chat page was truncated, check whether any candidate orphaned machine still has older saved chats.
  const candidateOrphanKeys = new Set<string>();
  const isCandidateOrphan = (row: { machineKey: string; laneId: string | null; instanceId: string | null }): boolean => {
    if (!row.instanceId) return false;
    const key = row.machineKey.toLowerCase();
    return !liveMachineKeys.has(key)
      && !keptMachineKeys.has(key)
      && !(row.laneId != null && keptLaneIds.has(row.laneId))
      && !chatMachineKeys.has(key);
  };
  if (chats.nextCursor != null) {
    for (const row of [...sessions.sessions, ...git]) {
      if (isCandidateOrphan(row)) candidateOrphanKeys.add(row.machineKey.toLowerCase());
    }
    if (candidateOrphanKeys.size > 0) {
      const present = await env.DB.prepare(
        "select distinct lower(machine_key) as mk from cloud_chat_copies where user_id = ? and lower(machine_key) in (select value from json_each(?)) and project_key in (select value from json_each(?))",
      ).bind(userId, JSON.stringify([...candidateOrphanKeys]), JSON.stringify([...addresses])).all<{ mk: string }>();
      for (const row of present.results ?? []) chatMachineKeys.add(row.mk);
    }
  }
  const visibleSessions = sessions.sessions.filter((row) => !isCandidateOrphan(row));
  const visibleGit = git.filter((row) => !isCandidateOrphan(row));

  // A lane's color is what the newest of its saved chats and copies in this answer carries: no extra read.
  const colorAt = new Map<string, { color: string; at: number }>();
  for (const row of [...chats.chats, ...visibleSessions]) {
    if (!row.laneId || !row.laneColor) continue;
    const held = colorAt.get(row.laneId);
    if (!held || row.updatedAt > held.at) colorAt.set(row.laneId, { color: row.laneColor, at: row.updatedAt });
  }
  const laneColors = new Map([...colorAt].map(([laneId, { color }]) => [laneId, color]));
  const lanes: CloudLaneOverview[] = [];
  const seen = new Set<string>();
  for (const computer of computers.results ?? []) {
    if (!computer.lane_id || !ofProject(computer.lane_project_origin) || seen.has(computer.lane_id)) continue;
    seen.add(computer.lane_id);
    lanes.push({
      laneId: computer.lane_id,
      laneName: computer.lane_name ?? null,
      laneColor: laneColors.get(computer.lane_id) ?? null,
      branch: computer.lane_branch ?? null,
      machineKey: computer.machine_key,
      computer: computerTruthOf(computer),
      withoutComputer: null,
      prState: laneWorkOfRow(computer)?.prState ?? null,
    });
  }
  for (const lane of kept.results ?? []) {
    if (!ofProject(lane.project_origin) || seen.has(lane.lane_id)) continue;
    seen.add(lane.lane_id);
    lanes.push({
      laneId: lane.lane_id,
      laneName: lane.lane_name,
      laneColor: laneColors.get(lane.lane_id) ?? null,
      branch: lane.branch_ref,
      machineKey: lane.former_machine_key,
      computer: null,
      withoutComputer: {
        reason: lane.reason === "inactive" || lane.reason === "idle_cleanup" || lane.reason === "plan_limit" ? lane.reason : "freed",
        since: lane.created_at,
        formerInstanceId: lane.former_instance_id,
        sizeId: laneSizeIdOf(lane, macShown),
      },
      prState: null,
    });
  }

  const deletingSoon = (computers.results ?? [])
    .filter((computer) => computer.idle_warned_at != null && computer.idle_deletes_at != null && ofProject(computer.lane_project_origin))
    .map((computer) => ({ instanceId: computer.instance_id, laneId: computer.lane_id ?? null, deletesAt: computer.idle_deletes_at! }))
    .sort((a, b) => a.deletesAt - b.deletesAt);

  const stableOverview = {
    origin,
    lanes: lanes.slice(0, CLOUD_OVERVIEW_MAX_LANES),
    truncated: lanes.length > CLOUD_OVERVIEW_MAX_LANES,
    chats: chats.chats,
    nextChatCursor: chats.nextCursor,
    sessions: visibleSessions,
    git: visibleGit.map(countsOf),
    deletingSoon,
  };
  return await jsonWithEtag(request, {
    ...stableOverview,
    checkedAt: now,
  } satisfies CloudProjectOverview, 200, stableOverview);
}
