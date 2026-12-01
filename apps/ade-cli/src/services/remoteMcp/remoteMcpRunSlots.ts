/** Which run cap kept a call out: this machine's, or the app's own share. */
export type FullCap = "machine" | "connection";

/**
 * The run slots DAEX MCP calls share on this computer: at most `max` at once,
 * and at most `perConnection` of them for one app. A call over either cap
 * waits in line (oldest first) up to `waitMs`; at most `maxWaiters` wait at
 * once, and past that a call is refused at once.
 */
export function createRunSlots(limits: { max: number; perConnection: number; waitMs: number; maxWaiters: number }) {
  let activeRuns = 0;
  const runsByConnection = new Map<string, number>();
  /** Calls waiting for a run slot, oldest first. */
  const waiters: Array<{ connectionId: string; grant: () => void }> = [];

  const freeFor = (connectionId: string): boolean =>
    activeRuns < limits.max && (runsByConnection.get(connectionId) ?? 0) < limits.perConnection;

  const hold = (connectionId: string): void => {
    activeRuns += 1;
    runsByConnection.set(connectionId, (runsByConnection.get(connectionId) ?? 0) + 1);
  };

  const fullCap = (): FullCap => (activeRuns >= limits.max ? "machine" : "connection");

  /**
   * A run slot for one call: at once when one is free, else after waiting in
   * line up to `waitMs`. Null once the call holds a slot; otherwise the cap
   * that kept it out. A waiter is woken by a release, never by a poll, and its
   * one timer is cleared when it is. The timer does not keep the process alive.
   */
  const take = async (connectionId: string): Promise<FullCap | null> => {
    if (freeFor(connectionId)) {
      hold(connectionId);
      return null;
    }
    if (waiters.length >= limits.maxWaiters) return fullCap();
    return await new Promise<FullCap | null>((resolve) => {
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        resolve(fullCap());
      }, limits.waitMs);
      timer.unref?.();
      const waiter = {
        connectionId,
        grant: () => {
          clearTimeout(timer);
          resolve(null);
        },
      };
      waiters.push(waiter);
    });
  };

  /** Frees a slot and hands free slots to the oldest waiters that fit; one whose app is still at its cap keeps waiting. */
  const release = (connectionId: string): void => {
    activeRuns -= 1;
    const left = (runsByConnection.get(connectionId) ?? 1) - 1;
    if (left > 0) runsByConnection.set(connectionId, left);
    else runsByConnection.delete(connectionId);
    for (let index = 0; index < waiters.length && activeRuns < limits.max;) {
      const waiter = waiters[index]!;
      if (!freeFor(waiter.connectionId)) {
        index += 1;
        continue;
      }
      waiters.splice(index, 1);
      hold(waiter.connectionId);
      waiter.grant();
    }
  };

  return { take, release };
}
