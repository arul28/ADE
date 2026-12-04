import { useSyncExternalStore } from "react";

/**
 * Whether main wants to hear about chats now (the notch is on, and the person
 * is in another app). Pushed by main; asks nothing.
 */
let watching = false;
let subscribed = false;
const watchListeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  if (!subscribed) {
    subscribed = true;
    window.ade?.notch?.onStatus((status) => {
      if (status.watching === watching) return;
      watching = status.watching;
      for (const notify of watchListeners) notify();
    });
  }
  watchListeners.add(listener);
  return () => {
    watchListeners.delete(listener);
  };
}

export const notchWatching = (): boolean => watching;

export function useNotchWatching(): boolean {
  return useSyncExternalStore(subscribe, notchWatching, () => false);
}

/** Work's own page size, so the desk is worked out from the rows Work lists. */
export const DESK_SESSION_LIMIT = 500;

/**
 * The app-wide badge just read the tab copy's sessions
 * (`useAppWideSessionAttention`): the notch follows that read and its cache,
 * and holds no feed of its own for it.
 */
const readListeners = new Set<() => void>();

export function noteTabSessionsRead(): void {
  for (const notify of readListeners) notify();
}

export function onTabSessionsRead(listener: () => void): () => void {
  readListeners.add(listener);
  return () => {
    readListeners.delete(listener);
  };
}
