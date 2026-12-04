/**
 * PR ↔ lane ↔ machine, across every machine that holds this project.
 *
 * The PR list itself stays GitHub-sourced (the tab machine's snapshot). What a
 * single machine cannot know is that a PR's lane lives on ANOTHER machine: the
 * PR row sits in the `.ade` database of the machine that owns the lane, so the
 * tab machine's snapshot reports it as unmapped. This module merges every other
 * machine's mapped PRs (`crossMachineLanesByMachineId[*].prs`, carried by the
 * union the Work tab already maintains) so the list can show that lane, with its
 * machine, and route "open lane" there.
 *
 * Invariant (the wrong-machine bug class): a foreign lane id is never written
 * into a snapshot item's `linkedLaneId` / `linkedPrId`. Those fields feed calls
 * that go to the tab machine; a foreign id there would address the wrong
 * machine. Foreign links travel only through `PrMachineIndex`.
 */

import { createContext, useContext, useMemo } from "react";
import type { GitHubPrListItem, LaneSummary, OpenProjectBinding, PrSummary } from "../../../../shared/types";
import { sameRepositoryNow } from "../../../state/accountProjectListStore";
import {
  machineBlockedReason,
  rowMachineChip,
  routableMachines,
  useAllMachineLanes,
  type AllMachineLanes,
  type LaneMachine,
  type MachineChipModel,
} from "../../../state/laneMachineRouting";

export type ForeignPrLink = {
  pr: PrSummary;
  lane: LaneSummary | null;
  /** The machine that owns the PR's lane. */
  machine: LaneMachine;
  /** Null when the project is on one machine. */
  chip: MachineChipModel | null;
  /** Non-null while the owning machine is unreachable. */
  offlineMessage: string | null;
};

export type PrMachineIndex = {
  /** The machines a PR call can be sent to, the tab's own first. */
  machines: readonly LaneMachine[];
  /** Each machine's lanes, by machine id. */
  lanesByMachineId: ReadonlyMap<string, readonly LaneSummary[]>;
  /** The machine the tab is bound to (the PR rows' machine while the tab has a copy). */
  boundMachine: LaneMachine | null;
  /** Chip for rows whose lane is on the tab's machine; null on a one-machine project. */
  boundChip: MachineChipModel | null;
  /** Coordinate key → the other machine that owns this PR's lane. */
  foreignByCoord: ReadonlyMap<string, ForeignPrLink>;
  /** Every machine's non-archived lanes, for "does this branch already have a lane anywhere". */
  allLanes: readonly LaneSummary[];
};

export function prCoordKey(pr: { repoOwner: string; repoName: string; githubPrNumber: number }): string {
  return `${pr.repoOwner.trim().toLowerCase()}/${pr.repoName.trim().toLowerCase()}#${Number(pr.githubPrNumber)}`;
}

const EMPTY_INDEX: PrMachineIndex = {
  machines: [],
  lanesByMachineId: new Map(),
  boundMachine: null,
  boundChip: null,
  foreignByCoord: new Map(),
  allLanes: [],
};

const NO_LANES: readonly LaneSummary[] = [];
const NO_PRS: readonly PrSummary[] = [];

export function buildPrMachineIndex(all: AllMachineLanes): PrMachineIndex {
  const machines = routableMachines(all.machines);
  const chipFor = (machine: LaneMachine | null) => rowMachineChip(machine);
  const boundMachine = machines.find((machine) => machine.isActiveBinding) ?? null;
  const foreignByCoord = new Map<string, ForeignPrLink>();
  const allLanes: LaneSummary[] = [];
  for (const machine of machines) {
    const lanes = all.lanesByMachineId.get(machine.machineId) ?? NO_LANES;
    for (const lane of lanes) {
      if (!lane.archivedAt) allLanes.push(lane);
    }
    // The tab's own PRs come from PrsContext, never from here.
    if (machine.isActiveBinding) continue;
    const chip = chipFor(machine);
    for (const pr of all.prsByMachineId.get(machine.machineId) ?? NO_PRS) {
      if (!pr.laneId || pr.unmapped) continue;
      const key = prCoordKey(pr);
      // First machine wins; an online owner beats a stale offline copy.
      const existing = foreignByCoord.get(key);
      if (existing && (existing.machine.online || !machine.online)) continue;
      foreignByCoord.set(key, {
        pr,
        lane: lanes.find((lane) => lane.id === pr.laneId) ?? null,
        machine,
        chip,
        offlineMessage: machine.online ? null : machineBlockedReason(machine),
      });
    }
  }
  return {
    machines,
    lanesByMachineId: all.lanesByMachineId,
    boundMachine,
    boundChip: chipFor(boundMachine),
    foreignByCoord,
    allLanes,
  };
}

export function usePrMachineIndex(active: boolean): PrMachineIndex {
  const all = useAllMachineLanes(active);
  return useMemo(() => buildPrMachineIndex(all), [all]);
}

/**
 * The foreign owner of a GitHub row, or null when the tab machine owns it (or
 * nobody does). A row the tab machine has linked is never foreign, whatever a
 * stale copy elsewhere says.
 */
export function foreignLinkForItem(
  index: PrMachineIndex,
  item: Pick<GitHubPrListItem, "repoOwner" | "repoName" | "githubPrNumber" | "linkedPrId" | "linkedLaneId">,
  hasLocalPr: boolean,
): ForeignPrLink | null {
  if (hasLocalPr) return null;
  // A link id this machine can resolve is this machine's. One it can't (a
  // stale or replicated id) defers to the machine that actually owns the lane.
  const boundLanes = index.boundMachine ? index.lanesByMachineId.get(index.boundMachine.machineId) ?? NO_LANES : NO_LANES;
  if (item.linkedLaneId && boundLanes.some((lane) => lane.id === item.linkedLaneId)) return null;
  if (index.foreignByCoord.size === 0) return null;
  const exact = index.foreignByCoord.get(prCoordKey(item));
  if (exact) return exact;
  // A foreign machine whose linked PR row predates a repository rename files
  // it under the old owner/name; match only when both addresses belong to the
  // same account repository (never a same-numbered PR on a fork or other repo).
  const targetRepo = `github.com/${item.repoOwner.trim().toLowerCase()}/${item.repoName.trim().toLowerCase()}`;
  for (const link of index.foreignByCoord.values()) {
    if (Number(link.pr.githubPrNumber) !== Number(item.githubPrNumber)) continue;
    const linkRepo = `github.com/${link.pr.repoOwner.trim().toLowerCase()}/${link.pr.repoName.trim().toLowerCase()}`;
    if (sameRepositoryNow(linkRepo, targetRepo)) return link;
  }
  return null;
}

const PrMachineIndexContext = createContext<PrMachineIndex>(EMPTY_INDEX);

export const PrMachineIndexProvider = PrMachineIndexContext.Provider;

export function usePrMachineIndexContext(): PrMachineIndex {
  return useContext(PrMachineIndexContext);
}

// ── Runtime pin for one PR's calls ───────────────────────────────────────────

/**
 * The machine every call about the PR in this subtree must reach. `PrsProvider`
 * sets it to the machine that holds the surface's PR rows (the repository
 * reader); the detail pane and a foreign row's menu set it to the lane owner's
 * binding, so land/sync/resolve/manage-lane run where the lane and its PR row
 * live. Null only outside a provider, or when no machine is online: then a
 * control must not call at all.
 */
const PrRuntimePinContext = createContext<OpenProjectBinding | null>(null);

export const PrRuntimePinProvider = PrRuntimePinContext.Provider;

export function usePrRuntimePin(): OpenProjectBinding | null {
  return useContext(PrRuntimePinContext);
}
