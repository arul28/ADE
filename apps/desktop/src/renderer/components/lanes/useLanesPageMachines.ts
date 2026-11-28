import { useCallback, useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import type { LaneSummary, OpenProjectBinding } from "../../../shared/types";
import { useRootAppStore } from "../../state/appStore";
import { useTabCopyPin } from "../../state/repositoryScope";
import {
  buildLaneMachineFilterEntries,
  createLaneMachineRouter,
  foreignLaneKey,
  laneFilterEntryId,
  machineBlockedReason,
  machineChipFor,
  shouldShowMachineChips,
  useAllMachineLanes,
  type MachineChipModel,
  type MachineLane,
  updatedAgoLabel,
} from "../../state/laneMachineRouting";
import { LANES_MACHINE_FILTER_ALL } from "../../state/laneMachineFilterIds";
import { SAVED_CHATS_MACHINE_PREFIX } from "../../../shared/cloudSavedChats";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { ADE_CLOUD_MACHINE_ID, ADE_CLOUD_NAME } from "../../../shared/adeCloudMachine";
import { useMachineLabelForMachine } from "../cloudLane/useMachineLabelForMachine";
import { machineIsCloudResting } from "../../state/cloudRestingRows";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { useCloudViewOnScreen } from "../../state/crossMachineLanes";
import { sliceUnconfirmed, useCrossMachineFreshness } from "../../state/crossMachineLaneMemory";
import { isCloudConnectionTarget, isSavedChatsMachineId } from "../../state/cloudSavedChats";
import {
  COMPUTER_DELETED_ROW_NOTE,
  keptLaneSummary,
  useCloudLaneRowNotes,
  useCloudLanesWithoutComputerRows,
  type CloudLaneRowNote,
  type CloudLaneWithoutComputerRow,
} from "../cloudLane/cloudLanesWithoutComputer";
import { BRAND } from "../../../shared/brand";

/**
 * The machine id of every ADE Cloud lane whose computer was deleted, in the
 * page's row keys (`ade-cloud-deleted:<laneId>`). No machine has this id, so
 * no call can be routed to it: `resolveLaneTarget` refuses these rows.
 */
export const DELETED_CLOUD_COMPUTER_MACHINE_ID = "ade-cloud-deleted";
const DELETED_CLOUD_COMPUTER_REASON = `This lane's ${BRAND.CLOUD_NAME} computer was deleted.`;

/**
 * A lane on another machine is selected here, never in the store's
 * `selectedLaneId`: other tabs read that id as a lane on the tab's machine, and
 * a foreign row key (or a foreign lane id that happens to exist here too) must
 * not leak into them. Kept per project across remounts of the route, and
 * shared with History, which shows the lane the Lanes list has selected.
 */
const NO_LANES: LaneSummary[] = [];

const useForeignLaneSelectionStore = create<{ byProject: Record<string, string | null> }>(() => ({ byProject: {} }));

/** The foreign row key (`machineId:laneId`) the Lanes list has selected, or null. */
export function useForeignLaneSelection(projectStateKey: string | null): string | null {
  return useForeignLaneSelectionStore((state) => state.byProject[projectStateKey ?? ""] ?? null);
}

export function readForeignLaneSelection(projectStateKey: string | null): string | null {
  return useForeignLaneSelectionStore.getState().byProject[projectStateKey ?? ""] ?? null;
}

export function setForeignLaneSelection(projectStateKey: string | null, key: string | null): void {
  const projectKey = projectStateKey ?? "";
  if (readForeignLaneSelection(projectStateKey) === key) return;
  useForeignLaneSelectionStore.setState((state) => ({ byProject: { ...state.byProject, [projectKey]: key } }));
}

/** Where one row's lane lives: its real id on its machine, and the pin to use. */
export type LaneTarget =
  /**
   * `pin` addresses the lane's copy, the tab's own included. `machineId` is
   * null for the tab's own machine: only another machine's rows carry one.
   */
  | { ok: true; laneId: string; pin: OpenProjectBinding; machineId: string | null; name: string }
  | { ok: false; reason: string };

export type ForeignLaneModel = {
  /** Row key (`machineId:laneId`) → the machine's lane. */
  rowByKey: ReadonlyMap<string, MachineLane>;
  /** Foreign lanes as page rows: `id` is the row key. */
  viewLanes: LaneSummary[];
  /** Each other machine's own lane records, real ids. */
  realLanesByMachineId: ReadonlyMap<string, LaneSummary[]>;
};

/**
 * The Lanes tab's view of every machine: one flat list of rows across
 * machines, the page's selection (which may be a lane on another machine),
 * the machine filter chips, and the one resolver every lane action goes
 * through (`resolveLaneTarget`).
 *
 * Foreign lanes enter the page's lane model as copies whose `id` is the row
 * key (`machineId:laneId`). A row key is never a lane id on any machine, so a code path that forgets to
 * route one fails as "lane not found" instead of hitting a same-id lane on the
 * tab's machine. Every real call for a foreign row goes through
 * `resolveLaneTarget` → the lane's real id + its machine's pin.
 */
export function useLanesPageMachines({
  active,
  projectStateKey,
  localLanes,
  storeSelectedLaneId,
  storeSelectLane,
}: {
  active: boolean;
  projectStateKey: string | null;
  /** The tab machine's lanes, deduped by id. */
  localLanes: LaneSummary[];
  storeSelectedLaneId: string | null;
  storeSelectLane: (laneId: string | null) => void;
}) {
  // Mounting this while the tab is visible keeps the shared cross-machine union
  // refreshing (ref-counted, no new loop).
  // `buildAllMachineLanes` leaves out the computers that are gone from the account.
  const allMachineLanes = useAllMachineLanes(active);
  const allMachineLanesRef = useRef(allMachineLanes);
  allMachineLanesRef.current = allMachineLanes;
  // ADE Cloud computers the account no longer has (`computerGone`, decided by
  // the account's computer list) are no machine: their lanes are listed below
  // as rows of their own (`deletedLanes`), never as a machine or a chip.
  const crossMachineEntries = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  const goneMachineKey = useMemo(
    () => Object.values(crossMachineEntries ?? {}).filter((entry) => entry.computerGone === true).map((entry) => entry.machineId).sort().join("\u0000"),
    [crossMachineEntries],
  );
  const goneMachineIds = useMemo(() => new Set(goneMachineKey ? goneMachineKey.split("\u0000") : []), [goneMachineKey]);
  // ADE Cloud computers that are only asleep: their lanes are listed as normal
  // rows, and opening one wakes the computer. Any other machine that is
  // offline after its short reconnect window is not listed at all.
  const cloudIndex = useAdeCloudLaneComputers();
  const cloudLaneComputers = cloudIndex.computers;
  const restingMachineKey = useMemo(
    () => Object.values(crossMachineEntries ?? {})
      .filter((entry) => machineIsCloudResting(entry, cloudLaneComputers))
      .map((entry) => entry.machineId).sort().join("\u0000"),
    [cloudLaneComputers, crossMachineEntries],
  );
  const restingMachineIds = useMemo(() => new Set(restingMachineKey ? restingMachineKey.split("\u0000") : []), [restingMachineKey]);

  // Machines whose list is not confirmed: kept from before (a project switch,
  // the last launch) and not read again yet, or redialing. Their rows show
  // quietly, with when the list was last read; nothing ticks.
  const { restoredAtByMachineId, reconnectingMachineIds } = useCrossMachineFreshness();
  // A machine being redialled is not offline: its rows stay (dimmed, with a
  // "Reconnecting…" line) until it is back or given up (`applyReachability`).
  const reconnectingIdSet = useMemo(() => new Set(reconnectingMachineIds), [reconnectingMachineIds]);
  const staleUpdatedAtByMachineId = useMemo(() => {
    const map = new Map<string, number | null>();
    const freshness = { restoredAtByMachineId, reconnectingMachineIds };
    for (const entry of Object.values(crossMachineEntries ?? {})) {
      if (!sliceUnconfirmed(entry, freshness)) continue;
      map.set(entry.machineId, entry.lanesSyncedAtMs ?? entry.lastSyncedAtMs ?? null);
    }
    return map;
  }, [crossMachineEntries, reconnectingMachineIds, restoredAtByMachineId]);

  // This project's ADE Cloud lanes whose computer was deleted (its chats kept,
  // or the lane kept by the server). They list among the ADE Cloud lanes and
  // look like an asleep one's, with one "Computer deleted" mark. Their rows
  // name a machine nothing routes to, so every lane action refuses them.
  const deletedCloudLanes = useCloudLanesWithoutComputerRows();
  const { deletedByLaneId, deletingSoonByLaneId } = useCloudLaneRowNotes(deletedCloudLanes);

  const activeMachine = allMachineLanes.machines[0] ?? null;
  const activeMachineId = activeMachine?.machineId ?? null;
  // The union carries no slice for the tab's own machine, so its `online`
  // stays true after that machine drops. The tab's copy pin follows the
  // connection, and is null while that machine is offline. An offline own
  // computer is hidden, as in Work: its lanes leave the list and the page
  // says so in one line. An ADE Cloud computer that is asleep is not offline.
  const tabCopyPin = useTabCopyPin();
  const isCloudMachine = useCallback(
    (machine: { hostname: string | null; machineId: string }) => isAdeCloudComputer({ hostname: machine.hostname, machineKey: machine.machineId }, cloudIndex),
    [cloudIndex],
  );
  const tabMachineOffline = activeMachine?.binding?.kind === "remote" && tabCopyPin == null
    && !isCloudMachine(activeMachine);
  // The tab machine's own lanes leave the list while it is offline.
  const shownLocalLanes = tabMachineOffline ? NO_LANES : localLanes;

  const foreignLanes = useMemo<ForeignLaneModel & { deletedLaneByKey: ReadonlyMap<string, CloudLaneWithoutComputerRow> }>(() => {
    const rowByKey = new Map<string, MachineLane>();
    const viewLanes: LaneSummary[] = [];
    const realLanesByMachineId = new Map<string, LaneSummary[]>();
    const deletedLaneByKey = new Map<string, CloudLaneWithoutComputerRow>();
    for (const row of allMachineLanes.lanes) {
      if (row.isActiveBinding) continue;
      if (goneMachineIds.has(row.machineId)) continue;
      if (!row.online && !restingMachineIds.has(row.machineId) && !reconnectingIdSet.has(row.machineId)) continue;
      rowByKey.set(row.key, row);
      const machineLanes = realLanesByMachineId.get(row.machineId);
      if (machineLanes) machineLanes.push(row.lane);
      else realLanesByMachineId.set(row.machineId, [row.lane]);
    }
    // A lane that a computer lists again (another device started it) is that computer's row.
    // Only the rows the list shows count: the tab's own lanes leave it while that machine is offline.
    const listedLaneIds = new Set([...shownLocalLanes.map((lane) => lane.id), ...[...rowByKey.values()].map((row) => row.lane.id)]);
    for (const deleted of deletedCloudLanes) {
      if (listedLaneIds.has(deleted.laneId)) continue;
      const base = deleted.lane ?? (deleted.kept ? keptLaneSummary(deleted.kept) : null);
      if (!base) continue;
      const key = foreignLaneKey(DELETED_CLOUD_COMPUTER_MACHINE_ID, deleted.laneId);
      const kept = deleted.kept ? keptLaneSummary(deleted.kept) : null;
      // The kept record knows the lane's branch; its saved chats do not.
      const lane: LaneSummary = { ...base, name: deleted.laneName, branchRef: base.branchRef || kept?.branchRef || "" };
      deletedLaneByKey.set(key, deleted);
      rowByKey.set(key, {
        key,
        lane,
        machineId: DELETED_CLOUD_COMPUTER_MACHINE_ID,
        machineName: ADE_CLOUD_NAME,
        online: false,
        isThisMachine: false,
        isActiveBinding: false,
        binding: null,
        pin: null,
        address: null,
        routable: false,
        hasRepo: false,
        deviceId: null,
        hostname: null,
        version: null,
      });
    }
    for (const row of rowByKey.values()) {
      viewLanes.push({ ...row.lane, id: row.key });
    }
    return { rowByKey, viewLanes, realLanesByMachineId, deletedLaneByKey };
  }, [allMachineLanes, deletedCloudLanes, goneMachineIds, reconnectingIdSet, restingMachineIds, shownLocalLanes]);
  const deletedLaneByKey = foreignLanes.deletedLaneByKey;
  const deletedLaneByKeyRef = useRef(deletedLaneByKey);
  deletedLaneByKeyRef.current = deletedLaneByKey;
  const foreignRowByKey = foreignLanes.rowByKey;
  const staleLaneKeys = useMemo(() => {
    const keys = new Set<string>();
    if (staleUpdatedAtByMachineId.size === 0) return keys;
    for (const row of foreignRowByKey.values()) {
      if (staleUpdatedAtByMachineId.has(row.machineId)) keys.add(row.key);
    }
    return keys;
  }, [foreignRowByKey, staleUpdatedAtByMachineId]);
  // The page's ADE Cloud lanes are watched for their computer's sleep and wake.
  useCloudViewOnScreen(active && [...foreignLanes.realLanesByMachineId.keys()].some(
    (machineId) => isCloudConnectionTarget(machineId) || isSavedChatsMachineId(machineId),
  ));
  const foreignRowByKeyRef = useRef(foreignRowByKey);
  foreignRowByKeyRef.current = foreignRowByKey;
  /**
   * The pin of the tab's own lanes (the rows from the tab's copy): that
   * machine's address from the router. Null while the copy is offline or no
   * project is open; then nothing is sent for those rows.
   */
  const tabLanePin = activeMachine?.routable && activeMachine.online && tabCopyPin != null ? activeMachine.pin : null;

  // The shared router over the same union the list renders. Every action on a
  // row resolves through it, so a lane on another machine is only ever sent
  // pinned to the machine that reports it.
  const laneRouter = useMemo(() => createLaneMachineRouter(allMachineLanes), [allMachineLanes]);
  const laneRouterRef = useRef(laneRouter);
  laneRouterRef.current = laneRouter;
  /**
   * Resolve a row key for an action. A foreign row routes to its own machine
   * (refused while offline/unavailable); a local key must be a lane the tab's
   * machine actually lists. Anything else is refused rather than sent unpinned.
   */
  const resolveLaneTarget = useCallback((key: string): LaneTarget => {
    // A deleted computer's lane has nothing to act on; its chat makes a new computer.
    if (deletedLaneByKeyRef.current.has(key)) return { ok: false, reason: DELETED_CLOUD_COMPUTER_REASON };
    const router = laneRouterRef.current;
    const foreignRow = foreignRowByKeyRef.current.get(key);
    if (foreignRow) {
      const route = router.route(foreignRow.lane.id, foreignRow.machineId);
      if (route.kind !== "pinned") {
        return { ok: false, reason: `${foreignRow.machineName} is unavailable` };
      }
      const blocked = machineBlockedReason(route.machine);
      if (blocked) return { ok: false, reason: blocked };
      return { ok: true, laneId: foreignRow.lane.id, pin: route.pin, machineId: foreignRow.machineId, name: foreignRow.lane.name };
    }
    const local = allMachineLanesRef.current.lanesByKey.get(key) ?? null;
    const route = router.route(key, allMachineLanesRef.current.machines[0]?.machineId ?? null);
    if (route.kind !== "pinned" || !route.machine.isActiveBinding || !local?.isActiveBinding) {
      return { ok: false, reason: "That lane is no longer listed." };
    }
    return { ok: true, laneId: key, pin: route.pin, machineId: null, name: local.lane.name };
  }, []);
  // The machines whose lanes are listed: the tab's own while it is on, the
  // online ones, and ADE Cloud computers that are only asleep.
  const liveMachines = useMemo(
    () => allMachineLanes.machines.filter((machine) => !goneMachineIds.has(machine.machineId)
      && (machine.isActiveBinding
        ? !tabMachineOffline
        : machine.online || restingMachineIds.has(machine.machineId) || reconnectingIdSet.has(machine.machineId))),
    [allMachineLanes.machines, goneMachineIds, reconnectingIdSet, restingMachineIds, tabMachineOffline],
  );
  // ADE Cloud is one machine: its computers, and its lanes whose computer was
  // deleted, count once for the chips.
  const hasDeletedCloudLanes = deletedLaneByKey.size > 0;
  const machineCount = useMemo(() => {
    const own = liveMachines.filter((machine) => !isCloudMachine(machine)).length;
    return own + (own < liveMachines.length || hasDeletedCloudLanes ? 1 : 0);
  }, [hasDeletedCloudLanes, isCloudMachine, liveMachines]);
  const multiMachine = shouldShowMachineChips(machineCount);
  /** The tab's own computer while it is offline (its lanes are hidden), for the page's one line. */
  const offlineTabMachineName = tabMachineOffline ? activeMachine?.machineName ?? null : null;

  /* ---- Selection ---- */

  const foreignSelectedKey = useForeignLaneSelection(projectStateKey);
  const setForeignSelectedKey = useCallback((key: string | null) => {
    setForeignLaneSelection(projectStateKey, key);
  }, [projectStateKey]);
  // A resting ADE Cloud lane is listed under its saved-chats id until its
  // computer connects, then under the connection's id; a deleted computer's
  // lane under `ade-cloud-deleted` until its new computer lists it. The lane
  // the person opened stays selected across that move (lane ids are unique
  // per lane).
  const movedForeignKey = useMemo(() => {
    if (!foreignSelectedKey || foreignRowByKey.has(foreignSelectedKey)) return null;
    if (!foreignSelectedKey.startsWith(SAVED_CHATS_MACHINE_PREFIX) && !foreignSelectedKey.startsWith(`${DELETED_CLOUD_COMPUTER_MACHINE_ID}:`)) return null;
    const laneId = foreignSelectedKey.slice(foreignSelectedKey.lastIndexOf(":") + 1);
    const matches = [...foreignRowByKey].filter(([, row]) => row.lane.id === laneId);
    return matches.length === 1 ? matches[0]![0] : null;
  }, [foreignRowByKey, foreignSelectedKey]);
  useEffect(() => {
    if (movedForeignKey) setForeignSelectedKey(movedForeignKey);
  }, [movedForeignKey, setForeignSelectedKey]);
  // The page's selection: a foreign row when one is picked and still listed,
  // otherwise the store's lane on the tab's machine.
  const selectedLaneId = foreignSelectedKey && foreignRowByKey.has(foreignSelectedKey)
    ? foreignSelectedKey
    : movedForeignKey ?? storeSelectedLaneId;
  /**
   * Select a row key: foreign rows stay in page state, local ids go to the
   * store. Opening a lane of an ADE Cloud computer that is asleep reads it
   * from the account and wakes nothing (`RestingCloudLaneDetail`).
   */
  const selectLane = useCallback((key: string | null) => {
    const foreignRow = key ? foreignRowByKeyRef.current.get(key) : undefined;
    if (key && foreignRow) {
      setForeignSelectedKey(key);
      return;
    }
    setForeignSelectedKey(null);
    storeSelectLane(key);
  }, [setForeignSelectedKey, storeSelectLane]);
  /** Drop a foreign selection (the lane is gone from its machine). */
  const clearForeignSelection = useCallback((key: string) => {
    if (foreignSelectedKey === key) {
      setForeignSelectedKey(null);
    }
  }, [foreignSelectedKey, setForeignSelectedKey]);

  const machineIdForKey = useCallback(
    (key: string) => foreignRowByKey.get(key)?.machineId ?? activeMachineId,
    [activeMachineId, foreignRowByKey],
  );

  /* ---- Rows ---- */

  const allViewLanes = useMemo(
    () => (foreignLanes.viewLanes.length === 0 ? shownLocalLanes : [...shownLocalLanes, ...foreignLanes.viewLanes]),
    [foreignLanes.viewLanes, shownLocalLanes],
  );
  /* ---- Machines ---- */

  // The machine of each row, for its hover card. Rows show no machine; the
  // hover card names it while the project has lanes on more than one machine.
  // An ADE Cloud lane's computer reads "ADE Cloud".
  const cloudMachineLabel = useMachineLabelForMachine();
  const machineByLaneId = useMemo(() => {
    if (!multiMachine) return undefined;
    const byMachineId = new Map<string, MachineChipModel>();
    for (const machine of liveMachines) {
      const chip = machineChipFor(machine);
      byMachineId.set(machine.machineId, {
        ...chip,
        ...(staleUpdatedAtByMachineId.has(chip.machineId)
          ? { staleUpdatedAtMs: staleUpdatedAtByMachineId.get(chip.machineId) ?? null }
          : {}),
        // An asleep ADE Cloud computer is not offline: opening wakes it.
        online: chip.online || restingMachineIds.has(chip.machineId),
        machineName: chip.isThisMachine
          ? THIS_MACHINE_NAME
          : cloudMachineLabel({ machineId: chip.machineId, name: chip.machineName }),
      });
    }
    // A deleted computer's lane is still an ADE Cloud lane, as an asleep one's is.
    byMachineId.set(DELETED_CLOUD_COMPUTER_MACHINE_ID, {
      machineId: DELETED_CLOUD_COMPUTER_MACHINE_ID,
      machineName: ADE_CLOUD_NAME,
      online: true,
      isThisMachine: false,
    });
    const map = new Map<string, MachineChipModel>();
    for (const lane of allViewLanes) {
      const machineId = machineIdForKey(lane.id);
      const machine = machineId ? byMachineId.get(machineId) : undefined;
      if (machine) map.set(lane.id, machine);
    }
    return map.size > 0 ? map : undefined;
  }, [allViewLanes, cloudMachineLabel, liveMachines, machineIdForKey, multiMachine, restingMachineIds, staleUpdatedAtByMachineId]);
  /** Why a row on an unreachable machine can't be acted on, by row key. */
  const disabledReasonByLaneId = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of foreignRowByKey.values()) {
      // An asleep ADE Cloud computer's lane opens normally; opening wakes it.
      // A deleted one's opens too: its chat, or what happened to its computer.
      if (restingMachineIds.has(row.machineId) || row.machineId === DELETED_CLOUD_COMPUTER_MACHINE_ID) continue;
      const reason = machineBlockedReason(row);
      // Not offline: being redialled. The row stays inert until it is back.
      if (reason) map.set(row.key, !row.online && reconnectingIdSet.has(row.machineId) ? `Reconnecting to ${row.machineName}…` : reason);
    }
    return map;
  }, [foreignRowByKey, reconnectingIdSet, restingMachineIds]);
  const foreignLaneIdSet = useMemo(() => new Set(foreignRowByKey.keys()), [foreignRowByKey]);

  /* ---- The Computer filter ---- */

  // Lanes per listed machine, from the rows already on screen: one pass, no
  // request. A machine with no lanes here adds nothing to pick.
  const laneCountByMachineId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const lane of allViewLanes) {
      const machineId = machineIdForKey(lane.id);
      if (machineId) counts.set(machineId, (counts.get(machineId) ?? 0) + 1);
    }
    return counts;
  }, [allViewLanes, machineIdForKey]);
  // One entry per computer the person owns, and one for every ADE Cloud
  // computer, the deleted ones' lanes included. `isCloudMachine` is the same
  // rule the rows and Work's filter use.
  const machineFilterEntries = useMemo(
    () => buildLaneMachineFilterEntries({
      machines: [...liveMachines.map((machine) => ({
        entryId: laneFilterEntryId(machine.machineId, isCloudMachine(machine)),
        // Every ADE Cloud computer is one machine to the person: never the
        // disambiguated per-computer label ("ADE Cloud (instance-a)") the
        // machine list builds when cloud names collide.
        name: machine.isThisMachine
          ? THIS_MACHINE_NAME
          : isCloudMachine(machine) ? ADE_CLOUD_NAME : machine.machineName,
        isCloud: isCloudMachine(machine),
        isThisMachine: machine.isThisMachine,
        laneCount: laneCountByMachineId.get(machine.machineId) ?? 0,
        ...(staleUpdatedAtByMachineId.has(machine.machineId)
          ? { staleUpdatedAtMs: staleUpdatedAtByMachineId.get(machine.machineId) ?? null }
          : {}),
      })), {
        entryId: ADE_CLOUD_MACHINE_ID,
        name: ADE_CLOUD_NAME,
        isCloud: true,
        isThisMachine: false,
        laneCount: laneCountByMachineId.get(DELETED_CLOUD_COMPUTER_MACHINE_ID) ?? 0,
      }],
    }),
    [isCloudMachine, laneCountByMachineId, liveMachines, staleUpdatedAtByMachineId],
  );
  // The entry a row's machine belongs to, so the filter never has to re-derive
  // cloud-ness or slots per row.
  const entryIdByMachineId = useMemo(() => {
    const map = new Map<string, string>();
    for (const machine of liveMachines) {
      map.set(machine.machineId, laneFilterEntryId(machine.machineId, isCloudMachine(machine)));
    }
    map.set(DELETED_CLOUD_COMPUTER_MACHINE_ID, ADE_CLOUD_MACHINE_ID);
    return map;
  }, [isCloudMachine, liveMachines]);
  const machineFilterIdForKey = useCallback((key: string): string => {
    const machineId = machineIdForKey(key);
    return (machineId ? entryIdByMachineId.get(machineId) : null) ?? LANES_MACHINE_FILTER_ALL;
  }, [entryIdByMachineId, machineIdForKey]);

  /* ---- Quiet marks ---- */

  // "Computer deleted" on a deleted computer's lane, "Deleting soon" on a lane
  // whose computer the idle cleanup warned about; by row key, from the lists
  // already read (no read per row).
  const noteByLaneKey = useMemo(() => {
    const map = new Map<string, CloudLaneRowNote>();
    for (const [key, deleted] of deletedLaneByKey) map.set(key, deletedByLaneId.get(deleted.laneId) ?? COMPUTER_DELETED_ROW_NOTE);
    if (deletingSoonByLaneId.size > 0) {
      for (const lane of allViewLanes) {
        const realLaneId = foreignRowByKey.get(lane.id)?.lane.id ?? lane.id;
        const note = map.has(lane.id) ? null : deletingSoonByLaneId.get(realLaneId);
        if (note) map.set(lane.id, note);
      }
    }
    return map;
  }, [allViewLanes, deletedByLaneId, deletedLaneByKey, deletingSoonByLaneId, foreignRowByKey]);

  // The one visible line for a machine being redialled, shown on its first row
  // (`LaneSidebarList`): when its list was last read, worked out now (nothing
  // ticks; the next connection snapshot or read renders it again).
  const reconnectNoteByMachineId = useMemo(() => {
    const notes = new Map<string, { label: string; title: string }>();
    for (const machineId of reconnectingIdSet) {
      const entry = crossMachineEntries?.[machineId];
      if (!entry) continue;
      const updated = updatedAgoLabel(entry.lanesSyncedAtMs ?? entry.lastSyncedAtMs ?? null);
      notes.set(machineId, {
        label: `Reconnecting… · ${updated.charAt(0).toLowerCase()}${updated.slice(1)}`,
        title: `Reconnecting to ${cloudMachineLabel({ machineId, name: entry.machineName })}. These lanes are as it last sent them; actions on them wait until it is back.`,
      });
    }
    return notes;
  }, [cloudMachineLabel, crossMachineEntries, reconnectingIdSet]);

  return {
    allMachineLanes,
    tabLanePin,
    foreignLanes,
    foreignRowByKey,
    foreignRowByKeyRef,
    activeMachineId,
    resolveLaneTarget,
    multiMachine,
    selectedLaneId,
    selectLane,
    clearForeignSelection,
    machineIdForKey,
    allViewLanes,
    machineByLaneId,
    disabledReasonByLaneId,
    foreignLaneIdSet,
    restingMachineIds,
    offlineTabMachineName,
    machineFilterEntries,
    machineFilterIdForKey,
    deletedLaneByKey,
    noteByLaneKey,
    staleLaneKeys,
    reconnectNoteByMachineId,
  };
}
