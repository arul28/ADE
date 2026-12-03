import { useAccountProjectList } from "../../state/accountProjectListStore";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { remoteProjectBindingKey } from "../../../shared/projectIdentity";
import type {
  LaneSummary,
  OpenProjectBinding,
  RecentProjectSummary,
  RemoteRuntimeConnectionSnapshot,
} from "../../../shared/types";
import type { CrossMachineMachineLanes } from "../../state/appStore";
import { requestCrossMachineLanesForMachine } from "../../state/crossMachineLanes";
import { isAdeCloudLaneComputerMachine, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import {
  AUTO_CREATE_LANE_OPTION_ID,
  autoCreateLaneOptionId,
  isAutoCreateLaneOptionId,
  machineLaneFromOptionId,
  type LaneComboboxLane,
  type LaneComboboxMachine,
} from "../terminals/LaneCombobox";
import {
  canCreateLaneOnMachine,
  deriveLaneMachineOptions,
  type LaneMachineOption,
  type LaneMachineProjectRef,
} from "../lanes/laneMachines";

export const AUTO_CREATE_DRAFT_LANE_OPTION = {
  id: AUTO_CREATE_LANE_OPTION_ID,
  name: "New lane",
  color: null,
  branchRef: null,
};

const NO_LANES: readonly RoutedDraftLane[] = [];

/**
 * How long the composer may claim it is still reading a machine's lanes. The
 * union's foreign read lands well inside this; past it the catalog is not
 * coming — a machine the union never reads, or one whose reads keep failing —
 * and continuing to promise one is a lie the user cannot act on.
 */
const LANE_CATALOG_HOLD_MS = 12_000;
/** The shortest gap between two reads of one machine's projects (`refreshMachineProjects`). */
const PROJECTS_REREAD_MS = 5_000;

export type RoutedDraftLane = LaneComboboxLane & {
  laneType?: string | null;
  baseRef?: string | null;
  worktreePath?: string | null;
};

type DraftLaneInput = LaneComboboxLane & {
  laneType?: string | null;
};

/**
 * Lane ids are per-machine: every machine has its own Primary with its own id.
 * A machine switch therefore has to re-derive the selection by IDENTITY, not
 * carry the id across — carrying it is what produced a lane chip reading
 * "Primary (unavailable on selected machine)" next to that machine's own
 * Primary in the same list.
 */
export function isPrimaryDraftLane(lane: { laneType?: string | null; name: string }): boolean {
  // The name answers only for a lane whose type was not read: a worktree may be named "Primary".
  if (lane.laneType != null) return lane.laneType === "primary";
  return lane.name.trim().toLowerCase() === "primary";
}

/** `laneType` wins over a lane merely NAMED "Primary" — matches the auto-create rule. */
export function findPrimaryDraftLane<T extends { laneType?: string | null; name: string }>(
  lanes: readonly T[],
): T | null {
  return lanes.find((lane) => lane.laneType === "primary")
    ?? lanes.find((lane) => lane.name.trim().toLowerCase() === "primary")
    ?? null;
}

/**
 * The lane on `lanes` that means the same thing `previous` meant on the machine
 * it came from: the same lane if the id happens to exist there, else the
 * machine's own primary when the old lane was primary, else a same-named lane,
 * else that machine's primary. `null` only when the machine has no lanes at all.
 */
export function remapDraftLaneToMachine(
  previous: RoutedDraftLane | null,
  lanes: readonly RoutedDraftLane[],
): RoutedDraftLane | null {
  const primary = findPrimaryDraftLane(lanes);
  if (!previous) return primary;
  const sameId = lanes.find((candidate) => candidate.id === previous.id);
  if (sameId) return sameId;
  if (isPrimaryDraftLane(previous)) return primary;
  const sameName = lanes.find(
    (candidate) => candidate.name.trim().toLowerCase() === previous.name.trim().toLowerCase(),
  );
  return sameName ?? primary;
}

type UseDraftMachineRoutingInput = {
  enabled: boolean;
  projectBinding: OpenProjectBinding | null;
  openProjectTabRoots: readonly string[];
  crossMachineLanesByMachineId: Readonly<Record<string, CrossMachineMachineLanes>>;
  /**
   * The machine ids the union intends to READ, or `null`/empty while it has not
   * resolved that set yet. A machine the picker offers but the union will never
   * read has no catalog coming, which is what the lane-loading hold below turns
   * on.
   */
  crossMachineLaneIntendedMachineIds?: readonly string[] | null;
  lanes: readonly LaneSummary[];
  availableLanes?: readonly DraftLaneInput[];
  laneId: string | null;
  initialDraftMachineId: string | null;
  /**
   * "Start on" default for new work in this tab (`useActiveStartOn`): the
   * machine of its first available copy. A draft with no pick of its own
   * starts there. Null: the tab's machine.
   */
  startOnMachineId?: string | null;
  draftLaunchTargetIsAutoCreate: boolean;
  onDraftMachineChange?: (machineId: string | null) => void;
  onLaneChange?: (laneId: string) => void;
  setDraftLaunchTargetId: (targetId: string | null) => void;
  setError: (message: string | null) => void;
};

/**
 * Owns the draft-only machine and lane routing state.
 *
 * Selecting a machine here never rebinds the project tab. The returned binding
 * pins only the launch that consumes it, which lets a MacBook-bound Work tab
 * create a chat or lane on a connected Studio without moving Lanes/PRs/Files.
 */
export function useDraftMachineRouting({
  enabled,
  projectBinding,
  openProjectTabRoots,
  crossMachineLanesByMachineId,
  crossMachineLaneIntendedMachineIds = null,
  lanes,
  availableLanes,
  laneId,
  initialDraftMachineId,
  startOnMachineId = null,
  draftLaunchTargetIsAutoCreate,
  onDraftMachineChange,
  onLaneChange,
  setDraftLaunchTargetId,
  setError,
}: UseDraftMachineRoutingInput) {
  const [connectionSnapshot, setConnectionSnapshot] =
    useState<RemoteRuntimeConnectionSnapshot | null>(null);
  const [connectionCatalogResolved, setConnectionCatalogResolved] = useState(!enabled);
  const connectionCatalogResolvedRef = useRef(connectionCatalogResolved);
  const [knownLocalProjects, setKnownLocalProjects] = useState<RecentProjectSummary[]>([]);

  useEffect(() => {
    if (!enabled) {
      connectionCatalogResolvedRef.current = true;
      setConnectionCatalogResolved(true);
      return;
    }
    // Update the ref before the reconciliation effect runs so an enabled draft
    // cannot treat its previous disabled state as a resolved catalog.
    connectionCatalogResolvedRef.current = false;
    setConnectionCatalogResolved(false);
    const remoteRuntime = window.ade?.remoteRuntime;
    if (!remoteRuntime?.getConnectionSnapshot) {
      // A missing remote bridge is a resolved local-only catalog, not an
      // indefinitely loading one. This matters for a persisted remote choice:
      // the local machine must remain usable when the remote feature is absent.
      connectionCatalogResolvedRef.current = true;
      setConnectionCatalogResolved(true);
      return;
    }
    let cancelled = false;
    const apply = (snapshot: RemoteRuntimeConnectionSnapshot) => {
      if (cancelled) return;
      connectionCatalogResolvedRef.current = true;
      setConnectionCatalogResolved(true);
      setConnectionSnapshot((current) =>
        current && current.updatedAt > snapshot.updatedAt ? current : snapshot,
      );
    };
    void remoteRuntime.getConnectionSnapshot().then(apply).catch(() => {
      if (!cancelled) {
        setConnectionSnapshot(null);
        connectionCatalogResolvedRef.current = true;
        setConnectionCatalogResolved(true);
      }
    });
    const unsubscribe = remoteRuntime.onConnectionSnapshotChanged?.(apply) ?? (() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const projectApi = window.ade?.project;
    if (!projectApi?.listRecent) return;
    let cancelled = false;
    void projectApi.listRecent()
      .then((projects) => {
        if (!cancelled) {
          setKnownLocalProjects(projects.filter(
            (candidate) => candidate.kind !== "remote" && candidate.exists !== false,
          ));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // ADE Cloud computers are named by their lane, so the rows follow the index as it is read.
  const cloudIndex = useAdeCloudLaneComputers();
  // A machine's copy can be at another address of a renamed repository: the
  // rows follow the account's list, or they offer to clone what is there.
  const accountProjects = useAccountProjectList();
  /** Every connected machine, with or without this repository. */
  const derivedMachineOptions = useMemo<LaneMachineOption[]>(() => {
    if (!enabled) return [];
    const boundProject: LaneMachineProjectRef | null = projectBinding
      ? {
          matchedBy: "origin",
          projectId: projectBinding.kind === "remote" ? projectBinding.projectId : null,
          rootPath: projectBinding.rootPath,
          displayName: projectBinding.displayName,
        }
      : null;
    const boundTargetId = projectBinding?.kind === "remote" ? projectBinding.targetId : null;
    const boundConnection = boundTargetId
      ? connectionSnapshot?.connections.find(
        (candidate) => candidate.target.id === boundTargetId,
      )
      : null;
    const repoOriginUrl = projectBinding?.gitOriginUrl
      ?? (projectBinding?.kind === "remote"
        ? boundConnection?.projects.find(
          (candidate) => candidate.projectId === projectBinding.projectId,
        )?.gitOriginUrl
        : knownLocalProjects.find(
          (candidate) => candidate.rootPath === projectBinding?.rootPath,
        )?.gitOriginUrl)
      ?? null;
    const options = deriveLaneMachineOptions({
      connections: connectionSnapshot?.connections ?? [],
      boundTargetId,
      boundProject,
      repoOriginUrl,
      repoDisplayName: boundProject?.displayName ?? null,
      localProjectRoots: openProjectTabRoots,
      localProjects: knownLocalProjects,
      cloudIndex,
    });
    // The tab's machine is reconnecting: it stays in the list as the bound
    // machine, marked, so a draft does not move to This computer meanwhile. A
    // background redial publishes "connecting" with its recovery kept.
    if (
      boundConnection
      && (boundConnection.state === "error" || boundConnection.state === "connecting")
      && boundConnection.recovery === "reconnecting"
      && !options.some((option) => option.isBound)
    ) {
      options.push({
        id: boundConnection.target.id,
        name: boundConnection.target.name,
        targetId: boundConnection.target.id,
        hostname: boundConnection.target.hostname ?? null,
        transport: boundConnection.target.transport ?? "ssh",
        version: boundConnection.version ?? null,
        freeBytes: null,
        activeLaneCount: null,
        repoMatch: "matched",
        project: boundProject,
        isBound: true,
        machineKey: boundConnection.target.pairedMachine?.machineKey?.trim() || boundConnection.target.id,
        reconnecting: true,
      });
    }
    return [
      ...options.filter((option) => option.isBound),
      ...options.filter((option) => !option.isBound),
    ];
  }, [
    accountProjects,
    cloudIndex,
    connectionSnapshot,
    enabled,
    knownLocalProjects,
    openProjectTabRoots,
    projectBinding,
  ]);
  const machineOptions = useMemo(
    () => derivedMachineOptions.filter(canCreateLaneOnMachine),
    [derivedMachineOptions],
  );
  /** Connected machines without this repository: the picker offers to clone it there. */
  const cloneMachineOptions = useMemo(
    () => derivedMachineOptions.filter((option) => option.targetId != null && !canCreateLaneOnMachine(option)),
    [derivedMachineOptions],
  );
  const machineOrder = useMemo(() => derivedMachineOptions.map((option) => option.id), [derivedMachineOptions]);
  const connections = useMemo(
    () => (enabled ? connectionSnapshot?.connections ?? [] : []),
    [connectionSnapshot, enabled],
  );
  const machineKeyByTargetId = useMemo(() => {
    const map = new Map<string, string>();
    for (const connection of connections) {
      const key = connection.target.pairedMachine?.machineKey?.trim();
      if (key) map.set(connection.target.id, key);
    }
    return map;
  }, [connections]);
  /** Saved paired machines that are not connected now (an asleep cloud machine among them). */
  const offlineMachines = useMemo(
    () => (enabled ? connectionSnapshot?.connections ?? [] : [])
      .filter((connection) => connection.state !== "connected" && connection.target.transport === "paired")
      .map((connection) => ({
        targetId: connection.target.id,
        name: connection.target.name,
        machineKey: connection.target.pairedMachine?.machineKey?.trim() || null,
      })),
    [connectionSnapshot, enabled],
  );
  /**
   * Reads each connected machine's projects again (the connection reads them
   * once, at connect), so a repository cloned or opened there since shows up.
   * At most once in a few seconds per machine: it runs when the picker opens.
   */
  const projectsReadAtRef = useRef(new Map<string, number>());
  const refreshMachineProjects = useCallback(() => {
    const listProjects = window.ade?.remoteRuntime?.listProjects;
    if (!enabled || !listProjects) return;
    const now = Date.now();
    for (const option of derivedMachineOptions) {
      if (!option.targetId || option.isBound) continue;
      if (now - (projectsReadAtRef.current.get(option.targetId) ?? 0) < PROJECTS_REREAD_MS) continue;
      projectsReadAtRef.current.set(option.targetId, now);
      // A failed read leaves the last list; the connection reports its own errors.
      void listProjects(option.targetId).catch(() => {});
    }
  }, [derivedMachineOptions, enabled]);

  const selectorMachines = useMemo<LaneComboboxMachine[]>(
    () => machineOptions.length < 2
      ? []
      : machineOptions.map((option) => ({ id: option.id, name: option.name })),
    [machineOptions],
  );

  const boundMachineId = projectBinding?.kind === "remote"
    ? projectBinding.targetId
    : "this-mac";
  // A draft with no pick of its own starts where "Start on" says.
  const defaultMachineId = startOnMachineId?.trim() || boundMachineId;
  const desiredMachineId = initialDraftMachineId?.trim() || defaultMachineId;
  const routingInputKey = JSON.stringify([projectBinding?.key ?? null, desiredMachineId]);
  /**
   * Whether the BOUND machine's lane list has actually been read. That list is
   * handed in directly, so "no lanes" and "not read yet" are the same shape —
   * an explicit `availableLanes` (even empty) or any lane at all is the only
   * evidence of a read. The hook owns this predicate so no consumer has to
   * restate it.
   */
  const boundLaneCatalogLoaded = availableLanes !== undefined || lanes.length > 0;
  const lanesByMachineId = useMemo(() => {
    const byMachine = new Map<string, RoutedDraftLane[]>();
    byMachine.set(
      boundMachineId,
      (availableLanes ?? lanes).map((lane) => ({
        ...lane,
        machineId: boundMachineId,
      })),
    );
    for (const machine of Object.values(crossMachineLanesByMachineId)) {
      if (!machineOptions.some((option) => option.id === machine.machineId)) continue;
      byMachine.set(
        machine.machineId,
        machine.lanes.map((lane) => ({ ...lane, machineId: machine.machineId })),
      );
    }
    return byMachine;
  }, [
    availableLanes,
    boundMachineId,
    crossMachineLanesByMachineId,
    lanes,
    machineOptions,
  ]);

  const [machineId, setMachineId] = useState(() => desiredMachineId);
  const machineIdRef = useRef(machineId);
  machineIdRef.current = machineId;
  /**
   * The machine and lane a machine switch came FROM, set only when this hook
   * switches the machine itself (the user's pick, or the fallback off an
   * unavailable machine). Those switches carry no lane, so the lane has to be
   * re-derived on the new machine. A machine handed in through
   * `initialDraftMachineId` ("New chat in this lane", a PR's chat action)
   * arrives with its own lane, which is already right and must never be remapped:
   * the lane prop lands a render after the machine, so remapping there read the
   * PREVIOUS lane and replaced the requested one with the new machine's Primary.
   */
  const pendingLaneRemapRef = useRef<{ machineId: string; laneId: string | null } | null>(
    // "Start on" moved a new draft off the tab's machine. It names no lane, and
    // the pane's lane is the tab machine's, so re-derive it on the new machine.
    !initialDraftMachineId?.trim() && desiredMachineId !== boundMachineId
      ? { machineId: boundMachineId, laneId }
      : null,
  );
  const laneIdRef = useRef(laneId);
  laneIdRef.current = laneId;
  // Reconciliation tracks whether the latest project/persisted input was
  // applied. A user's machine choice inside that scope must remain ready even
  // before the parent echoes the persisted value back through props.
  const [reconciledRoutingInputKey, setReconciledRoutingInputKey] =
    useState(() => routingInputKey);
  const chooseMachine = useCallback((nextMachineId: string) => {
    const pending = pendingLaneRemapRef.current;
    if (pending && nextMachineId === pending.machineId) {
      // Back on the machine the lane came from: that lane is current again.
      pendingLaneRemapRef.current = null;
    } else if (nextMachineId !== machineId) {
      // Chained switches keep the first origin: the in-between machine never
      // resolved a lane of its own.
      pendingLaneRemapRef.current ??= { machineId, laneId };
    }
    setMachineId(nextMachineId);
    // The default is not saved as a pick, so the draft keeps following it.
    onDraftMachineChange?.(nextMachineId === defaultMachineId ? null : nextMachineId);
  }, [defaultMachineId, laneId, machineId, onDraftMachineChange]);

  const routedProjectKeyRef = useRef(projectBinding?.key ?? null);
  useEffect(() => {
    const projectKey = projectBinding?.key ?? null;
    const previousProjectKey = routedProjectKeyRef.current;
    routedProjectKeyRef.current = projectKey;
    // An outside machine change (not the echo of `chooseMachine`) brings its
    // own lane, so it supersedes any remap still waiting on a catalog. A move
    // by "Start on" (no machine handed in) brings no lane: remap from here.
    if (desiredMachineId !== machineIdRef.current) {
      pendingLaneRemapRef.current = initialDraftMachineId?.trim()
        ? null
        : pendingLaneRemapRef.current ?? { machineId: machineIdRef.current, laneId: laneIdRef.current };
    } else if (
      projectKey !== previousProjectKey
      && !initialDraftMachineId?.trim()
      && desiredMachineId !== boundMachineId
    ) {
      // The quick prompt moved this box to another project and "Start on" named
      // the same machine: the lane is the last project's. Its machine id is no
      // machine's, so a lane this project has too is kept, else its main checkout.
      pendingLaneRemapRef.current = { machineId: `project:${previousProjectKey ?? ""}`, laneId: laneIdRef.current };
    }
    setMachineId((currentMachineId) =>
      currentMachineId === desiredMachineId ? currentMachineId : desiredMachineId,
    );
    setReconciledRoutingInputKey(routingInputKey);
  }, [boundMachineId, desiredMachineId, initialDraftMachineId, projectBinding?.key, routingInputKey]);

  useEffect(() => {
    // A disabled draft has no catalog at all (`machineOptions` is empty by
    // construction), so falling back here would clear the user's persisted
    // machine every time the composer is replaced by a selected session.
    if (!enabled) return;
    if (machineOptions.some((option) => option.id === machineId)) return;
    // Preserve a persisted foreign choice only while the asynchronous catalog
    // is still loading. Once the catalog resolves (including a failed probe),
    // the local/bound machine is the safe fallback instead of leaving the
    // composer pinned to a machine that no longer exists in the options.
    if (
      !connectionCatalogResolvedRef.current
      && (initialDraftMachineId?.trim() === machineId || defaultMachineId === machineId)
    ) return;
    chooseMachine(
      machineOptions.find((option) => option.id === defaultMachineId)?.id
        ?? machineOptions.find((option) => option.isBound)?.id
        ?? machineOptions[0]?.id
        ?? boundMachineId,
    );
  }, [
    boundMachineId,
    chooseMachine,
    connectionCatalogResolved,
    defaultMachineId,
    enabled,
    initialDraftMachineId,
    machineId,
    machineOptions,
  ]);

  const executionLanes = lanesByMachineId.get(machineId) ?? NO_LANES;
  const machineIsKnown = machineOptions.some((option) => option.id === machineId);
  /**
   * Whether we have actually READ a lane list from the picked machine. A machine
   * that is merely known (it is in the picker) is not the same as a machine
   * whose catalog has landed: routing a selection against an empty, unread
   * catalog is what made "This computer" look like it had no Primary while the
   * tab was bound remotely.
   *
   * The clock has to be the LANE-specific one. `lastSyncedAtMs` advances on any
   * merge — including the sessions-only slice an optimistic foreign launch
   * writes — so reading it here declared an empty, never-read lane list "loaded":
   * that suppressed the pull-forward read below and remapped the selection
   * against nothing, surfacing "Selected lane is not available on the selected
   * machine" until the slow foreign cadence eventually landed.
   */
  const unionSlice = crossMachineLanesByMachineId[machineId];
  const executionLaneCatalogLoaded = machineId === boundMachineId
    ? boundLaneCatalogLoaded
    : unionSlice != null && (unionSlice.lanesSyncedAtMs != null || unionSlice.lanes.length > 0);
  /**
   * `null` means the union has not resolved its read set yet, so a catalog may
   * still be coming. Once it HAS resolved and this machine is not in it, no read
   * will ever arrive — claiming "loading" there would be a promise we cannot
   * keep, so fall back to the actionable unavailable message instead.
   *
   * An EMPTY list is the union's pre-resolution state at project open (the store
   * seeds the needle from an as-yet-empty slice map), not a resolved verdict, so
   * it must not be read as "this machine will never be read" — doing so makes the
   * composer flap to "unavailable" and back while the real read set resolves.
   */
  const unionWillReadMachine = crossMachineLaneIntendedMachineIds == null
    || crossMachineLaneIntendedMachineIds.length === 0
    || crossMachineLaneIntendedMachineIds.includes(machineId);
  /**
   * The union tried and failed. Retaining "still reading" past a recorded error
   * promises a catalog that is not coming; the unavailable message is at least
   * true and actionable.
   */
  const laneReadFailed = unionSlice != null && unionSlice.error != null && unionSlice.lanes.length === 0;
  /**
   * Whether holding the selection is warranted RIGHT NOW: a known foreign
   * machine is picked, its lanes have not been read, the union still intends to
   * read them, and no read has failed.
   *
   * This is deliberately the EXACT condition under which the pull-forward read
   * below can run. The hold timer, the loading flag and the request all derive
   * from this one expression so they cannot disagree — and every way they have
   * disagreed was the same defect: a hold started on weaker terms than the
   * request it waits for expires against a request that never fired, leaving
   * the composer reporting a machine unavailable while never asking for its
   * lanes. `machineIsKnown` is part of it for that reason, and the timer also
   * keys on `machineId` so two unread foreign machines get separate holds
   * rather than inheriting each other's expiry.
   */
  const laneCatalogUnresolved = Boolean(
    enabled
    && machineId !== boundMachineId
    && machineIsKnown
    && !executionLaneCatalogLoaded
    && unionWillReadMachine
    && !laneReadFailed,
  );
  const [laneCatalogHoldExpired, setLaneCatalogHoldExpired] = useState(false);
  useEffect(() => {
    setLaneCatalogHoldExpired(false);
    if (!laneCatalogUnresolved) return;
    const timer = setTimeout(() => setLaneCatalogHoldExpired(true), LANE_CATALOG_HOLD_MS);
    return () => clearTimeout(timer);
    // `machineId` is a dependency even though it is already folded into
    // `laneCatalogUnresolved`: switching straight from one UNREAD foreign
    // machine to another leaves that boolean true, so without it the effect
    // would not re-run and the first machine's expired hold would carry over —
    // the second machine would read as unavailable immediately and never get
    // its pull-forward read.
  }, [laneCatalogUnresolved, machineId]);
  /**
   * True while a machine OTHER than the tab's own has been picked and we have
   * never read its lanes. The selection is held UNRESOLVED for that window
   * rather than falling back to another machine's lane: showing a foreign lane
   * is what let a launch be attempted against a lane id that machine has never
   * heard of.
   *
   * Scoped to foreign machines on purpose. The bound machine's lane list is
   * handed in directly and a draft can legitimately arrive before it hydrates —
   * that case keeps its existing tolerant launch path.
   *
   * The hold is BOUNDED: it ends on a recorded read failure, and in any case
   * after `LANE_CATALOG_HOLD_MS`. A hold that can never end turns "Loading lanes
   * for X…" into a permanent state that refuses every launch on that machine,
   * which is strictly worse than the unavailable message it was replacing.
   */
  const laneCatalogLoading = laneCatalogUnresolved && !laneCatalogHoldExpired;
  /**
   * The picked machine is a lane's own ADE Cloud computer (ADE Web bound to
   * one, or the desktop sending there). Its main checkout is only the clone
   * the lane came from, so the list leaves it out, as the lane lists do
   * (`crossMachineLanes.ts`).
   */
  const machineIsCloudLaneComputer = useMemo(() => {
    const option = derivedMachineOptions.find((candidate) => candidate.id === machineId);
    return option
      ? isAdeCloudLaneComputerMachine({ hostname: option.hostname, machineKey: option.machineKey ?? null, targetId: option.targetId }, cloudIndex.computers, cloudIndex.cloudComputers)
      : false;
  }, [cloudIndex, derivedMachineOptions, machineId]);
  const selectorLanes = useMemo<RoutedDraftLane[]>(() => {
    if (!enabled) return (availableLanes ?? lanes) as RoutedDraftLane[];
    // Strictly the picked machine's lanes. A lane id from another machine is
    // not a row here — each machine has exactly one Primary, so preserving a
    // foreign one duplicated it in the list.
    const shown = machineIsCloudLaneComputer
      ? executionLanes.filter((lane) => !isPrimaryDraftLane(lane))
      : executionLanes;
    return [AUTO_CREATE_DRAFT_LANE_OPTION, ...shown];
  }, [availableLanes, enabled, executionLanes, lanes, machineIsCloudLaneComputer]);
  // On a lane's ADE Cloud computer the main checkout is not a choice: a draft
  // aimed at it moves to the computer's lane.
  useEffect(() => {
    if (!enabled || !machineIsCloudLaneComputer || !laneId) return;
    const current = executionLanes.find((lane) => lane.id === laneId);
    if (!current || !isPrimaryDraftLane(current)) return;
    const lane = executionLanes.find((candidate) => !isPrimaryDraftLane(candidate));
    if (lane) onLaneChange?.(lane.id);
  }, [enabled, executionLanes, laneId, machineIsCloudLaneComputer, onLaneChange]);

  /**
   * The lane catalog of a machine the union has not read yet is fetched on its
   * slow foreign cadence. Picking that machine in the composer is a direct
   * request for it, so pull the read forward instead of leaving the composer
   * without lanes for up to `FOREIGN_LANE_REFRESH_MS`.
   */
  useEffect(() => {
    // `laneCatalogLoading` already implies a foreign machine. Depend on the
    // boolean rather than on `machineOptions`, which is a fresh array on every
    // connection snapshot and would re-fire this expensive status-depth read.
    if (!laneCatalogLoading) return;
    requestCrossMachineLanesForMachine(machineId);
  }, [laneCatalogLoading, machineId]);

  /**
   * Re-resolve the selected lane against the machine that will run the launch.
   *
   * Only a machine change this hook made remaps (see `pendingLaneRemapRef`).
   * An unknown lane id on a machine that never changed is a genuinely
   * unavailable selection (a deleted lane, a deeplink into another checkout)
   * and must keep failing loudly rather than silently retargeting the user's
   * prompt at some other lane.
   */
  useEffect(() => {
    if (!enabled) return;
    const previous = pendingLaneRemapRef.current;
    if (!previous) return;
    // The fallback's switch has not rendered yet: wait for it.
    if (previous.machineId === machineId) return;
    // While a foreign machine's lanes load, nothing in the composer can move
    // the lane (its list is empty, and `WorkStartSurface` leaves foreign drafts
    // alone), so a new lane here is an outside request naming this machine's
    // lane. It is already right; remapping would overwrite it.
    if (machineId !== boundMachineId && laneId !== previous.laneId) {
      pendingLaneRemapRef.current = null;
      return;
    }
    // Hold the selection unresolved until the new machine's catalog lands;
    // remapping against an empty list would pick nothing and then look like the
    // dropdown had rejected the user's machine.
    if (!executionLaneCatalogLoaded) return;
    // Lane ids are per-machine, so the only list that can explain the previous
    // lane is the machine it came from — flattening every machine would match a
    // same-id lane somewhere else.
    const previousLane = previous.laneId
      ? lanesByMachineId.get(previous.machineId)?.find(
        (candidate) => candidate.id === previous.laneId,
      )
        // That machine was never read (a persisted machine that turned out to be
        // unavailable), so its lane is unknowable. The id is still the user's
        // selection: let the TARGET machine answer for it — the same answer the
        // remap's same-id branch would give — rather than forcing a primary.
        ?? executionLanes.find((candidate) => candidate.id === previous.laneId)
        ?? null
      : null;
    // A catalog with no main checkout (a lane's ADE Cloud computer lists its own lane) takes its first lane.
    const nextLane = remapDraftLaneToMachine(previousLane, executionLanes)
      ?? executionLanes.find((candidate) => !isPrimaryDraftLane(candidate))
      ?? null;
    // Nothing resolved (the catalog decoded to zero lanes): stay unresolved so
    // the remap runs again when that machine's real lane list lands. Committing
    // the remap would short-circuit this effect forever.
    if (!nextLane) return;
    pendingLaneRemapRef.current = null;
    if (nextLane.id !== laneId) onLaneChange?.(nextLane.id);
  }, [
    boundMachineId,
    enabled,
    executionLaneCatalogLoaded,
    executionLanes,
    laneId,
    lanesByMachineId,
    machineId,
    onLaneChange,
  ]);

  const selectedLane = executionLanes.find((candidate) => candidate.id === laneId) ?? null;
  const selectedLaneIsPrimary = selectedLane != null && isPrimaryDraftLane(selectedLane);
  const selectedMachine = machineOptions.find((candidate) => candidate.id === machineId) ?? null;
  const machineUnavailable = Boolean(
    enabled && machineId !== boundMachineId && !selectedMachine,
  );

  const executionBinding = useMemo<OpenProjectBinding | null>(() => {
    if (!selectedMachine) {
      return machineOptions.length === 0 ? projectBinding : null;
    }
    if (selectedMachine.isBound) return projectBinding;
    const unionBinding = crossMachineLanesByMachineId[selectedMachine.id]?.binding ?? null;
    if (unionBinding) return unionBinding;
    if (!selectedMachine.project) return null;
    if (!selectedMachine.targetId) {
      return {
        kind: "local",
        key: `local:${selectedMachine.project.rootPath}`,
        rootPath: selectedMachine.project.rootPath,
        displayName: selectedMachine.project.displayName,
        gitOriginUrl: projectBinding?.gitOriginUrl ?? null,
      };
    }
    const connection = connectionSnapshot?.connections.find(
      (candidate) => candidate.target.id === selectedMachine.targetId,
    );
    const remoteProject = connection?.projects.find(
      (candidate) => candidate.projectId === selectedMachine.project?.projectId,
    );
    if (!remoteProject || !connection) return null;
    return {
      kind: "remote",
      key: remoteProjectBindingKey(connection.target.id, remoteProject.projectId),
      targetId: connection.target.id,
      runtimeName: connection.target.name,
      hostname: connection.target.hostname,
      projectId: remoteProject.projectId,
      rootPath: remoteProject.rootPath,
      displayName: remoteProject.displayName,
      gitOriginUrl: remoteProject.gitOriginUrl,
      iconDataUrl: remoteProject.icon?.dataUrl ?? null,
    };
  }, [
    connectionSnapshot,
    crossMachineLanesByMachineId,
    machineOptions.length,
    projectBinding,
    selectedMachine,
  ]);

  const selectorValue = draftLaunchTargetIsAutoCreate
    ? autoCreateLaneOptionId(null)
    : (
      laneId && executionLanes.some((candidate) => candidate.id === laneId)
        ? laneId
        : ""
    );

  const handleMachineChange = useCallback((nextMachineId: string) => {
    const nextMachine = machineOptions.find((candidate) => candidate.id === nextMachineId);
    if (!nextMachine) return;
    setError(null);
    chooseMachine(nextMachineId);
  }, [
    chooseMachine,
    machineOptions,
    setError,
  ]);

  const handleLaneSelectionChange = useCallback((nextLaneId: string) => {
    if (isAutoCreateLaneOptionId(nextLaneId)) {
      setDraftLaunchTargetId(AUTO_CREATE_LANE_OPTION_ID);
      return;
    }
    const routed = machineLaneFromOptionId(nextLaneId);
    const actualLaneId = routed?.laneId ?? nextLaneId;
    if (routed?.machineId && routed.machineId !== machineId) return;
    const nextLane = lanesByMachineId.get(machineId)?.find(
      (candidate) => candidate.id === actualLaneId,
    );
    if (!nextLane) return;
    setDraftLaunchTargetId(null);
    onLaneChange?.(actualLaneId);
  }, [
    lanesByMachineId,
    machineId,
    onLaneChange,
    setDraftLaunchTargetId,
  ]);

  return {
    machineOptions,
    cloneMachineOptions,
    /** Every connected machine's id in list order, ready or not: the picker keeps a machine in its place when it changes group. */
    machineOrder,
    /** Account machine key by remote target id, for the connected and saved paired machines. */
    machineKeyByTargetId,
    /** The live connections, for a send that needs a machine's project binding. */
    connections,
    offlineMachines,
    refreshMachineProjects,
    selectorMachines,
    selectorLanes,
    boundMachineId,
    selectedMachineId: machineId,
    selectionReconciled: reconciledRoutingInputKey === routingInputKey,
    laneCatalogLoading,
    boundLaneCatalogLoaded,
    executionLanes,
    executionBinding,
    selectedMachine,
    selectedLaneIsPrimary,
    machineUnavailable,
    selectorValue,
    handleMachineChange,
    handleLaneSelectionChange,
  };
}
