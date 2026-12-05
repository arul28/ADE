/**
 * Runs `worker` across `items` with at most `limit` concurrent invocations.
 * Optional `shouldStop` lets callers short-circuit remaining items once a
 * failure or cap is hit without aborting already-started work.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  shouldStop?: () => boolean,
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < items.length && !shouldStop?.()) {
      const index = next;
      next += 1;
      await worker(items[index] as T, index);
    }
  }));
}
