import { accountRepoScopeKey } from "../../../../shared/accountSettingsScope";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { LaneShareReceivedEntry } from "../../../../shared/types/laneShare";
import { useAppStore } from "../../../state/appStore";
import { originUrlForBinding, rememberedLocalOrigin } from "../../lanes/laneMachines";
import { closeLaneShareTab, openLaneShareTab, selectLaneShareInWork } from "./laneShareGuestStore";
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

/** The place for a share, from the open tabs. Pure apart from the origin memory. */
export function laneShareOpenPlace(
  entry: Pick<LaneShareReceivedEntry, "state" | "repoKey">,
  tabs: TabState,
): LaneShareOpenPlace {
  const repoKey = entry.repoKey;
  if (entry.state !== "active" || !repoKey) return { kind: "share_tab" };
  if (repoKeyOfBinding(tabs.projectBinding) === repoKey) return { kind: "active_tab" };
  const remote = tabs.openRemoteProjectTabs.find((tab) => repoKeyOfBinding(tab) === repoKey);
  if (remote) return { kind: "remote_tab", targetId: remote.targetId, projectId: remote.projectId };
  const root = tabs.openProjectTabRoots.find((rootPath) => accountRepoScopeKey(rememberedLocalOrigin(rootPath)) === repoKey);
  if (root) return { kind: "local_tab", rootPath: root };
  return { kind: "share_tab" };
}

/** True when the project tab in front holds the repository of this share. */
export function laneShareMatchesBinding(entry: Pick<LaneShareReceivedEntry, "repoKey">, binding: OpenProjectBinding | null): boolean {
  return Boolean(entry.repoKey) && repoKeyOfBinding(binding) === entry.repoKey;
}

/** Opens a share where it belongs (see `laneShareOpenPlace`). */
export async function openLaneShare(
  entry: Pick<LaneShareReceivedEntry, "grantId" | "state" | "repoKey">,
  navigate: (path: string) => void,
  sessionId: string | null = null,
): Promise<void> {
  const state = useAppStore.getState();
  const place = laneShareOpenPlace(entry, state);
  if (place.kind === "share_tab") {
    openLaneShareTab(entry.grantId);
    navigate(laneShareGuestPath(entry.grantId, sessionId));
    return;
  }
  try {
    if (place.kind === "remote_tab") await state.switchRemoteProject(place.targetId, place.projectId);
    else if (place.kind === "local_tab") await state.switchProjectToPath(place.rootPath);
  } catch {
    // The tab did not open: the share's own tab still shows the lane.
    openLaneShareTab(entry.grantId);
    navigate(laneShareGuestPath(entry.grantId, sessionId));
    return;
  }
  // The project tab shows it now: its own tab would be a second place for it.
  closeLaneShareTab(entry.grantId);
  selectLaneShareInWork(entry.grantId, sessionId);
  navigate("/work");
}
