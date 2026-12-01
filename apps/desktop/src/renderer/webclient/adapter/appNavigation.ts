import type { AppNavigationRequest } from "../../../shared/types";

/**
 * Routes ADE Web asks of its own app, whichever machine's adapter is shown:
 * a chat's saved copy, from an Activity row or from a link that opens while
 * the page boots. `app.onNavigate` listens here too. A route asked before the
 * app listens waits for it, as the desktop preload holds early navigations;
 * each one goes to every listener on the next task, so the app shell and the
 * banners that subscribe in the same pass all see it.
 */

type Listener = (request: AppNavigationRequest) => void;

const listeners = new Set<Listener>();
let waiting: AppNavigationRequest[] = [];
let flush: ReturnType<typeof setTimeout> | null = null;

function scheduleFlush(): void {
  if (flush || listeners.size === 0 || waiting.length === 0) return;
  flush = setTimeout(() => {
    flush = null;
    if (listeners.size === 0) return;
    const requests = waiting;
    waiting = [];
    for (const request of requests) {
      for (const listener of Array.from(listeners)) listener(request);
    }
  }, 0);
}

export function requestWebAppNavigation(request: AppNavigationRequest): void {
  waiting.push(request);
  scheduleFlush();
}

export function onWebAppNavigation(listener: Listener): () => void {
  // Its own entry: one callback that subscribes twice (two machines' adapters
  // in turn) must not lose both at the first unsubscribe.
  const entry: Listener = (request) => listener(request);
  listeners.add(entry);
  scheduleFlush();
  return () => {
    listeners.delete(entry);
  };
}

/**
 * A route belongs to the account that asked for it: a tab that changes
 * account drops what the last one asked and its app never took.
 */
export function clearWebAppNavigation(): void {
  waiting = [];
  if (flush) clearTimeout(flush);
  flush = null;
}
