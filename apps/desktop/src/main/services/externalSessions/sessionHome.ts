import path from "node:path";
import type { ExternalSessionHome, LaneSummary } from "../../../shared/types";
import { pathContains, realishPath } from "./discoveryUtils";
import { pathComparisonKey, pathsEqual } from "../shared/pathCompare";
import { ADE_DIR_NAMES } from "../../../shared/adeDirNames";

export type SessionHomeLane = Pick<LaneSummary, "id" | "name" | "branchRef" | "color" | "laneType" | "worktreePath"> & {
  attachedRootPath?: string | null;
};

type IndexedLane = { lane: SessionHomeLane; root: string };

export type SessionHomeResolver = (cwd: string | null | undefined) => ExternalSessionHome | null;

/** Whether `relative` starts with `.daex/worktrees` (or `.ade/worktrees`), by the case rule of the containment check that let it in. */
function startsWithWorktreesSegment(relative: string): boolean {
  const segments = relative.split(/[\\/]+/u).filter(Boolean);
  return segments.length >= 2
    && ADE_DIR_NAMES.some((name) => pathComparisonKey(segments[0]!) === pathComparisonKey(name))
    && pathComparisonKey(segments[1]!) === pathComparisonKey("worktrees");
}

/**
 * Maps a provider-recorded folder to the lane that owns it.
 *
 * The primary lane's worktree is the project root, which also contains every
 * other lane under `.ade/worktrees/`. A folder under `.ade/worktrees/` that no
 * live lane claims is a removed lane, not the primary lane, so the deepest
 * match wins and a primary-lane match through `.ade/worktrees/` is rejected.
 */
export function createSessionHomeResolver(lanes: readonly SessionHomeLane[]): SessionHomeResolver {
  // An attached lane may be known only by its attached root, so both count.
  const indexed: IndexedLane[] = lanes
    .flatMap((lane) => [lane.worktreePath, lane.attachedRootPath]
      .map((root) => root?.trim())
      .filter((root): root is string => Boolean(root))
      .map((root) => ({ lane, root: realishPath(root) })))
    .sort((left, right) => right.root.length - left.root.length);
  const memo = new Map<string, ExternalSessionHome | null>();

  return (cwd) => {
    const clean = cwd?.trim();
    if (!clean) return null;
    const cached = memo.get(clean);
    if (cached !== undefined) return cached;
    const resolved = realishPath(clean);
    let home: ExternalSessionHome = {
      kind: "outside",
      laneId: null,
      laneName: null,
      branchRef: null,
      color: null,
      laneType: null,
      atLaneRoot: false,
    };
    for (const { lane, root } of indexed) {
      if (!pathContains(root, resolved)) continue;
      const atLaneRoot = pathsEqual(root, resolved);
      if (!atLaneRoot && startsWithWorktreesSegment(path.relative(root, resolved))) {
        home = { ...home, kind: "removed-lane" };
        break;
      }
      home = {
        kind: "lane",
        laneId: lane.id,
        laneName: lane.name,
        branchRef: lane.branchRef ?? null,
        color: lane.color ?? null,
        laneType: lane.laneType ?? null,
        atLaneRoot,
      };
      break;
    }
    memo.set(clean, home);
    return home;
  };
}
