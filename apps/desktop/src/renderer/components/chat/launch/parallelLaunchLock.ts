/**
 * One lane's parallel launches and the clean-up of an unfinished one, kept
 * apart across every DAEX window on this computer.
 *
 * A launch saves the lanes it has made, and any new-chat box that opens on the
 * same lane deletes the lanes of a launch that never finished. Only a lock can
 * tell "never finished" from "still running in another window" (the quick
 * prompt pop-up is one). The browser drops a lock when its window closes or
 * crashes, so a launch that really died is still cleaned up.
 */

const listeners = new Set<() => void>();
let running = 0;

function track(delta: 1 | -1): void {
  running += delta;
  for (const listener of listeners) listener();
}

/** Whether this window is launching, or cleaning up, parallel chats. */
export function isParallelLaunchRunning(): boolean {
  return running > 0;
}

export function subscribeParallelLaunchRunning(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const lockName = (laneId: string): string => `ade.parallel-launch:${laneId}`;

/** Marks a launch from this lane as running, after any clean-up there ends. Call the result when it is over. */
export async function beginParallelLaunch(laneId: string): Promise<() => void> {
  track(1);
  let release: () => void = () => undefined;
  const locks = window.navigator.locks;
  if (locks) {
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Shared: two launches from one lane do not wait for each other.
    await new Promise<void>((resolve) => {
      locks.request(lockName(laneId), { mode: "shared" }, () => {
        resolve();
        return held;
      }).catch(() => resolve());
    });
  }
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    release();
    track(-1);
  };
}

/** Runs a clean-up only when no window is launching from this lane. */
export async function whileNoParallelLaunch(laneId: string, cleanUp: () => Promise<void>): Promise<void> {
  const run = async () => {
    track(1);
    try {
      await cleanUp();
    } finally {
      track(-1);
    }
  };
  const locks = window.navigator.locks;
  if (!locks) return run();
  await locks.request(lockName(laneId), { ifAvailable: true }, (lock) => (lock ? run() : undefined));
}
