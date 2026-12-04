import { useEffect, useRef } from "react";
import type { LaneSummary, OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import { buildHandoffLaunchJobsScopeKey, handoffJobLikelyMaterialized } from "../../lib/handoffLaunchJobs";
import { listSessionsCached } from "../../lib/sessionListCache";
import { adeCloudLaneComputersNow } from "../../state/adeCloudLaneIndex";
import { rootAppStoreApi, selectActiveProjectStateKey, useAppStore, workViewStoreForProject } from "../../state/appStore";
import { buildCrossMachineLaneRows, setCrossMachineReadWhileHidden, useCrossMachineLaneSync } from "../../state/crossMachineLanes";
import { useTabCopyPin } from "../../state/repositoryScope";
import { createDeskMemory, focusDesk } from "./notchFocusDesk";
import { notchEventFor } from "./notchEvents";
import { DESK_SESSION_LIMIT, onTabSessionsRead } from "./notchWatch";

const SETTLE_MS = 250;

type Roster = {
  machineKey: string;
  pin: OpenProjectBinding;
  sessions: readonly TerminalSessionSummary[];
  lanes: readonly Pick<LaneSummary, "id" | "color">[];
  /** The lane's id in this project's Work view (another machine's lanes carry the machine). */
  viewLaneId: (laneId: string) => string;
};

/**
 * While the person is in another app: works out Focus's top area for this
 * window's project, on every machine, and tells main which chats just entered
 * it. Mounted only while main asks for it (`useNotchWatching`).
 */
export function NotchDeskFeed(): null {
  const projectKey = useAppStore((state) => selectActiveProjectStateKey(state));
  const tabPin = useTabCopyPin();
  const tabPinRef = useRef(tabPin);
  tabPinRef.current = tabPin;
  const tabPinKey = tabPin?.key ?? null;

  // Before the sync joins, so its first read runs in a hidden window too.
  useEffect(() => setCrossMachineReadWhileHidden(), []);
  useCrossMachineLaneSync(true);

  useEffect(() => {
    const pin = tabPinRef.current;
    if (!projectKey) return undefined;
    const memory = createDeskMemory(Date.now());
    let tabSessions: readonly TerminalSessionSummary[] | null = null;
    let timer: number | null = null;
    let stopped = false;
    let first = true;
    /** What each chat on the desk was last reported as; gone once it left. */
    const onDesk = new Map<string, string>();

    const rosters = (): Roster[] => {
      const root = rootAppStoreApi.getState();
      const lanes = workViewStoreForProject(projectKey).getState().lanes;
      const found: Roster[] = pin && tabSessions
        ? [{ machineKey: pin.key, pin, sessions: tabSessions, lanes, viewLaneId: (laneId) => laneId }]
        : [];
      const rows = buildCrossMachineLaneRows({
        localLanes: [],
        machines: root.crossMachineLanesByMachineId,
        activeBinding: root.projectBinding,
        localSessionIds: new Set(tabSessions?.map((session) => session.id)),
        cloudLaneComputers: adeCloudLaneComputersNow(),
      });
      const byMachine = new Map<string, { pin: OpenProjectBinding; sessions: TerminalSessionSummary[]; lanes: LaneSummary[] }>();
      for (const row of rows) {
        // An offline machine's rows, and a sleeping cloud lane's saved copies, say nothing new.
        if (!row.online || !row.binding) {
          memory.lost(row.machineId);
          continue;
        }
        const machine = byMachine.get(row.machineId) ?? { pin: row.binding, sessions: [], lanes: [] };
        machine.sessions.push(...row.sessions);
        machine.lanes.push(row.lane);
        byMachine.set(row.machineId, machine);
      }
      for (const [machineId, machine] of byMachine) {
        found.push({ machineKey: machineId, ...machine, viewLaneId: (laneId) => `${machineId}:${laneId}` });
      }
      return found;
    };

    const compare = (): void => {
      timer = null;
      const state = rootAppStoreApi.getState();
      const view = workViewStoreForProject(projectKey).getState().workViewByProject[projectKey];
      const pinned = new Set(view?.workPinnedLaneIds);
      const jobs = state.handoffLaunchJobsByScope[
        buildHandoffLaunchJobsScopeKey({ projectBinding: state.projectBinding, projectRoot: state.project?.rootPath })
      ] ?? [];
      const nowMs = Date.now();
      const baseline = first;
      first = false;
      const left: string[] = [];
      for (const roster of rosters()) {
        const launching = new Map<string, number>();
        if (roster.pin === pin) {
          for (const job of jobs) {
            if (!roster.sessions.some((session) => handoffJobLikelyMaterialized(job, session))) {
              launching.set(job.laneId, (launching.get(job.laneId) ?? 0) + 1);
            }
          }
        }
        const area = focusDesk({
          sessions: roster.sessions,
          isPinned: (laneId) => pinned.has(laneId) || pinned.has(roster.viewLaneId(laneId)),
          seenAtBySessionId: view?.workSeenAtBySessionId ?? {},
          launching,
          nowMs,
        });
        const change = memory.observe(roster.machineKey, roster.sessions, area, baseline);
        left.push(...change.left);
        for (const id of change.left) onDesk.delete(id);
        for (const entry of change.entered) {
          const lane = roster.lanes.find((candidate) => candidate.id === entry.session.laneId) ?? null;
          onDesk.set(entry.session.id, entry.entry);
          void notchEventFor(entry, roster.pin, lane).then((event) => {
            // It may have left the desk while its details were read.
            if (!stopped && onDesk.get(entry.session.id) === entry.entry) window.ade.notch?.report({ entered: [event], left: [] });
          });
        }
      }
      if (left.length > 0) window.ade.notch?.report({ entered: [], left });
    };
    const schedule = (): void => {
      if (!stopped) timer ??= window.setTimeout(compare, SETTLE_MS);
    };
    const readTab = async (): Promise<void> => {
      if (!pin) return;
      try {
        const sessions = await listSessionsCached({ limit: DESK_SESSION_LIMIT }, undefined, pin);
        if (stopped) return;
        tabSessions = sessions.filter((session) => !session.archivedAt);
      } catch {
        return;
      }
      schedule();
    };

    const offTab = onTabSessionsRead(() => void readTab());
    const offUnion = rootAppStoreApi.subscribe((state, previous) => {
      if (state.crossMachineLanesByMachineId !== previous.crossMachineLanesByMachineId) schedule();
    });
    // The first look is what the person just left on screen.
    void readTab().finally(schedule);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      offTab();
      offUnion();
    };
  }, [projectKey, tabPinKey]);
  return null;
}
