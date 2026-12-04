import type { ChatLaunchSnapshot } from "../../../shared/types";
import {
  getChatLaunchOriginClientId,
  useChatLaunchSelector,
  type ChatLaunchDismissal,
  type ChatLaunchEntry,
} from "../../state/chatLaunchStore";

/** The launches the slide-out shows, oldest first: this window's, not cancelled, dismissed or watched. */
export function selectSlideOutLaunches(
  entries: Record<string, ChatLaunchEntry>,
  dismissed: Record<string, ChatLaunchDismissal>,
  watched: Record<string, number>,
  originClientId: string,
): ChatLaunchSnapshot[] {
  return Object.values(entries)
    .map((entry) => entry.snapshot)
    .filter((launch) => launch.originClientId === originClientId
      && launch.phase !== "cancelled"
      && !dismissed[launch.launchId]
      && !watched[launch.launchId])
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** Cheap boolean for the app shell: is there anything for the slide-out to show? */
export function useChatLaunchSlideOutVisible(): boolean {
  return useChatLaunchSelector(
    (state) => selectSlideOutLaunches(state.entries, state.dismissed, state.watched, getChatLaunchOriginClientId()).length > 0,
    (a, b) => a === b,
  );
}
