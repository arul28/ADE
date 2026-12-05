/**
 * Coordinates sibling renderer caches with an in-flight `chat.openBundle` RPC
 * so concurrent cold-open reads await the bundle instead of firing duplicate
 * remote requests, then fall through if the bundle omits that field or fails.
 */
export interface PendingSeedMap {
  register(key: string, pending: Promise<void>): () => void;
  waitFor(key: string): Promise<boolean>;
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
    async waitFor(key: string): Promise<boolean> {
      const pending = pendingByKey.get(key);
      if (!pending) return false;
      try {
        await pending;
      } catch {
        // The caller will fall through to its normal fetch if the bundle failed.
      }
      return true;
    },
    clear(): void {
      pendingByKey.clear();
    },
  };
}
