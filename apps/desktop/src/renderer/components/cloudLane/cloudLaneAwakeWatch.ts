import { useEffect, useRef } from "react";
import { refreshCloudMachines } from "../remoteTargets/useCloudMachines";

/**
 * A chat header that shows its lane's computer On must learn when the server
 * stops it with no click here (no credits left, the idle stop, another
 * device), or it says "On" while nothing answers.
 *
 * Cheapest signal first:
 * - The chat's live link to the computer drops: one read of the account's
 *   computers. With the link up, that drop is the signal, so nothing else runs.
 * - A send the server queues because the computer is stopped: the chat queue's
 *   own re-read reads the list (`adeCloudChatQueue.ts`).
 * - Only an On computer with no live link (DAEX Web's saved chat, a desktop
 *   that never connected) has no signal at all: the list is read once a
 *   minute while the window shows the chat, and not while it is hidden. One
 *   timer for the window, however many headers show it.
 */
export const CLOUD_AWAKE_REREAD_MS = 60_000;

let watchers = 0;
let timer: number | null = null;

function documentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function syncTimer(): void {
  const wanted = watchers > 0 && documentVisible();
  if (wanted && timer == null) timer = window.setInterval(refreshCloudMachines, CLOUD_AWAKE_REREAD_MS);
  else if (!wanted && timer != null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function watch(): () => void {
  watchers += 1;
  if (watchers === 1) document.addEventListener("visibilitychange", syncTimer);
  syncTimer();
  return () => {
    watchers -= 1;
    if (watchers === 0) document.removeEventListener("visibilitychange", syncTimer);
    syncTimer();
  };
}

/** `awake`: the header shows the computer On. `online`: the chat's live link to it is up. */
export function useCloudLaneAwakeWatch(awake: boolean, online: boolean): void {
  const wasOnline = useRef(online);
  useEffect(() => {
    if (wasOnline.current && !online) refreshCloudMachines();
    wasOnline.current = online;
  }, [online]);
  useEffect(() => (awake && !online ? watch() : undefined), [awake, online]);
}
