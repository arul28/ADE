import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

/**
 * Which offline Activity machines are deleted ADE Cloud computers, so their
 * rows say so (the chats are saved) instead of "last-known state from an
 * offline machine". The account answers from a machine's saved chats (a
 * read, never a wake): one row is enough, since the computer's state is the
 * machine's.
 *
 * Every answer is asked again once it is 5 minutes old, "deleted" too: a lane
 * that moved keeps its machine key, and a live computer with that key wins on
 * the server. Only a mounted caller asks, and the callers are the Activity
 * surfaces that unmount when closed (the header popover, the Activity pane,
 * the detail sheet), for their offline machines' rows. With none open, or no
 * offline rows, nothing runs. While one shows, a single timer waits for the
 * oldest ask to turn 5 minutes old; each run is one `limit: 1` saved-chats
 * read per machine whose ask is that old.
 */

const ASK_AGAIN_MS = 5 * 60_000;

const answers = new Map<string, { deleted: boolean }>();
/** When each machine was last asked, answered or not: a failed read waits as long as an answer. */
const askedAtMs = new Map<string, number>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const readVersion = () => version;

function ask(machineKey: string): void {
  const list = window.ade?.cloud?.savedChats?.list;
  const key = machineKey.toLowerCase();
  if (!list || asking.has(key)) return;
  const askedAt = askedAtMs.get(key);
  if (askedAt != null && Date.now() - askedAt < ASK_AGAIN_MS) return;
  asking.add(key);
  askedAtMs.set(key, Date.now());
  void list({ machineKey, limit: 1 })
    .then((page) => {
      // Null is "couldn't ask": keep what was known.
      if (page) answers.set(key, { deleted: page.chats[0]?.computer?.state === "deleted" });
    })
    .catch(() => undefined)
    .finally(() => {
      asking.delete(key);
      version += 1;
      for (const listener of listeners) listener();
    });
}

/** The account machine keys (lowercase) of `machineKeys` whose ADE Cloud computer was deleted. */
export function useDeletedCloudComputers(machineKeys: readonly (string | null | undefined)[]): ReadonlySet<string> {
  const keys = [...new Set(machineKeys.map((key) => key?.trim() ?? "").filter(Boolean))].sort();
  const signature = keys.join("\n");
  const seen = useSyncExternalStore(subscribe, readVersion);
  // A timer that fired runs the effect again, which sets the next one.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!signature) return;
    const shown = signature.split("\n");
    for (const key of shown) ask(key);
    // One timer, for the oldest ask among the shown machines. An ask still
    // out sets none: its answer changes `seen`, which runs this again.
    let dueAtMs = Number.POSITIVE_INFINITY;
    for (const key of shown) {
      const askedAt = askedAtMs.get(key.toLowerCase());
      if (askedAt != null && !asking.has(key.toLowerCase())) dueAtMs = Math.min(dueAtMs, askedAt + ASK_AGAIN_MS);
    }
    if (!Number.isFinite(dueAtMs)) return;
    const timer = window.setTimeout(() => setTick((value) => value + 1), Math.max(0, dueAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [signature, seen, tick]);
  return useMemo(() => {
    void seen;
    const deleted = new Set<string>();
    for (const key of signature ? signature.split("\n") : []) {
      if (answers.get(key.toLowerCase())?.deleted) deleted.add(key.toLowerCase());
    }
    return deleted;
  }, [seen, signature]);
}

/** Whether an Activity machine is one of `deleted` (from {@link useDeletedCloudComputers}). */
export function isDeletedCloudComputer(
  deleted: ReadonlySet<string>,
  accountMachineKey: string | null | undefined,
): boolean {
  const key = accountMachineKey?.trim().toLowerCase();
  return Boolean(key && deleted.has(key));
}
