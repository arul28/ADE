import { accountRepoScopeKey } from "../../../../shared/accountSettingsScope";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { LaneShareReceivedEntry } from "../../../../shared/types/laneShare";
import { logRendererDebugEvent } from "../../../lib/debugLog";
import { useAppStore } from "../../../state/appStore";
import { sameRepositoryNow } from "../../../state/useRepositoryCopies";
import { originUrlForBinding, rememberedLocalOrigin } from "../../lanes/laneMachines";
import {
  closeLaneShareTab,
  loadLaneShareReceived,
  openLaneShareTab,
  selectLaneShareInWork,
  useLaneShareGuestStore,
} from "./laneShareGuestStore";
import { laneShareGuestPath } from "./laneShareGuestRoute";

/**
 * Where a lane shared with me opens: the Work tab of my own project when I
 * have the same repository (the tab in front, else another open tab of it),
 * else the share's own tab (`/shared?grant=…`), which works with no project.
 * An invite that is not accepted yet always opens its own tab: the Accept
 * strip lives there.
 */
export type LaneShareOpenPlace =
  | { kind: "active_tab" }
  | { kind: "local_tab"; rootPath: string }
  | { kind: "remote_tab"; targetId: string; projectId: string }
  | { kind: "share_tab" };

type TabState = {
  projectBinding: OpenProjectBinding | null;
  openProjectTabRoots: readonly string[];
  openRemoteProjectTabs: readonly Extract<OpenProjectBinding, { kind: "remote" }>[];
};

function repoKeyOfBinding(binding: OpenProjectBinding | null): string | null {
  return binding ? accountRepoScopeKey(originUrlForBinding(binding)) : null;
}

function matchesShareRepo(candidateRepoKey: string | null, shareRepoKey: string): boolean {
  return sameRepositoryNow(candidateRepoKey, shareRepoKey);
}

/** The place for a share, from the open tabs. Pure apart from the origin memory and account repo aliases. */
export function laneShareOpenPlace(
  entry: Pick<LaneShareReceivedEntry, "state" | "repoKey">,
  tabs: TabState,
): LaneShareOpenPlace {
  const repoKey = entry.repoKey;
  if (entry.state !== "active" || !repoKey) return { kind: "share_tab" };
  if (matchesShareRepo(repoKeyOfBinding(tabs.projectBinding), repoKey)) return { kind: "active_tab" };
  const remote = tabs.openRemoteProjectTabs.find((tab) => matchesShareRepo(repoKeyOfBinding(tab), repoKey));
  if (remote) return { kind: "remote_tab", targetId: remote.targetId, projectId: remote.projectId };
  const root = tabs.openProjectTabRoots.find((rootPath) => matchesShareRepo(accountRepoScopeKey(rememberedLocalOrigin(rootPath)), repoKey));
  if (root) return { kind: "local_tab", rootPath: root };
  return { kind: "share_tab" };
}

let openSeq = 0;

/** The router's history position: a page the person opens (or Back/Forward) moves it; a replace keeps it. */
function historyIndex(): unknown {
  if (typeof window === "undefined") return null;
  const state = window.history.state as { idx?: unknown } | null;
  return state?.idx ?? null;
}

/**
 * One share open at a time: the newest open wins, and a page the person opens
 * meanwhile stops it. A project switch restores that tab's own page with a
 * replace, which keeps the history position, so it does not count.
 */
function beginOpen(): () => boolean {
  const seq = ++openSeq;
  const startIndex = historyIndex();
  return () => seq === openSeq && historyIndex() === startIndex;
}

function bindingIsPlace(binding: OpenProjectBinding | null, place: LaneShareOpenPlace): boolean {
  if (!binding) return false;
  if (place.kind === "local_tab") return binding.kind === "local" && binding.rootPath === place.rootPath;
  if (place.kind === "remote_tab") {
    return binding.kind === "remote" && binding.targetId === place.targetId && binding.projectId === place.projectId;
  }
  return false;
}

/** Opens a share where it belongs (see `laneShareOpenPlace`). */
export async function openLaneShare(
  entry: Pick<LaneShareReceivedEntry, "grantId" | "state" | "repoKey">,
  navigate: (path: string) => void,
  sessionId: string | null = null,
): Promise<void> {
  await openLaneShareGuarded(entry, navigate, sessionId, beginOpen());
}

async function openLaneShareGuarded(
  entry: Pick<LaneShareReceivedEntry, "grantId" | "state" | "repoKey">,
  navigate: (path: string) => void,
  sessionId: string | null,
  stillCurrent: () => boolean,
): Promise<void> {
  const state = useAppStore.getState();
  const startBindingKey = state.projectBinding?.key ?? null;
  const place = laneShareOpenPlace(entry, state);
  if (place.kind === "share_tab") {
    openLaneShareTab(entry.grantId);
    navigate(laneShareGuestPath(entry.grantId, sessionId));
    return;
  }
  try {
    if (place.kind === "remote_tab") await state.switchRemoteProject(place.targetId, place.projectId);
    else if (place.kind === "local_tab") await state.switchProjectToPath(place.rootPath);
  } catch (error) {
    if (!stillCurrent()) return;
    // A tab the person pressed meanwhile stands.
    const binding = useAppStore.getState().projectBinding;
    if ((binding?.key ?? null) !== startBindingKey && !bindingIsPlace(binding, place)) return;
    // The tab did not open: the share's own tab still shows the lane.
    logRendererDebugEvent("lane_share.open_project_switch_failed", {
      grantId: entry.grantId,
      place: place.kind,
      error: error instanceof Error ? error.message : String(error),
    });
    openLaneShareTab(entry.grantId);
    navigate(laneShareGuestPath(entry.grantId, sessionId));
    return;
  }
  if (!stillCurrent()) return;
  // A tab the person pressed meanwhile (even one of the same repository)
  // supersedes the switch without an error: that choice stands.
  if (place.kind !== "active_tab" && !bindingIsPlace(useAppStore.getState().projectBinding, place)) {
    logRendererDebugEvent("lane_share.open_superseded", { grantId: entry.grantId, place: place.kind });
    return;
  }
  // The project tab shows it now: its own tab would be a second place for it.
  // Home (New Tab) covers the tab in front, so leave it first.
  const now = useAppStore.getState();
  if (now.isNewTabOpen) now.cancelNewTab();
  closeLaneShareTab(entry.grantId);
  selectLaneShareInWork(entry.grantId, sessionId);
  navigate("/work");
}

/**
 * Opens a share from a deeplink (`daex://lane-share/<grant>`): loads the
 * received list first when it is not cached yet so an already-accepted share
 * still lands in its open project tab's Work view instead of a duplicate
 * `/shared` tab.
 */
export async function openLaneShareByGrantId(
  grantId: string,
  navigate: (path: string) => void,
): Promise<void> {
  const stillCurrent = beginOpen();
  if (useLaneShareGuestStore.getState().received == null) {
    await loadLaneShareReceived();
    if (!stillCurrent()) return;
  }
  const known = useLaneShareGuestStore.getState().received?.find((entry) => entry.grantId === grantId) ?? null;
  if (known?.state === "active") {
    await openLaneShareGuarded(known, navigate, null, stillCurrent);
    return;
  }
  navigate(laneShareGuestPath(grantId));
}
