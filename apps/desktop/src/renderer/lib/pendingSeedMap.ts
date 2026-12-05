/**
 * Coordinates sibling renderer caches with an in-flight `chat.openBundle` RPC
 * so concurrent cold-open reads await the bundle instead of firing duplicate
 * remote requests, then fall through if the bundle omits that field or fails.
 */
export interface PendingSeedMap {
  register(key: string, pending: Promise<void>): () => void;
  /** Synchronous lookup so callers never yield a microtask when no bundle is pending. */
  get(key: string): Promise<void> | undefined;
  clear(): void;
}

export function createPendingSeedMap(): PendingSeedMap {
  const pendingByKey = new Map<string, Promise<void>>();
  return {
    register(key: string, pending: Promise<void>): () => void {
      pendingByKey.set(key, pending);
      return () => {
        if (pendingByKey.get(key) === pending) {
          pendingByKey.delete(key);
        }
      };
    },
    get(key: string): Promise<void> | undefined {
      return pendingByKey.get(key);
    },
    clear(): void {
      pendingByKey.clear();
    },
  };
}
