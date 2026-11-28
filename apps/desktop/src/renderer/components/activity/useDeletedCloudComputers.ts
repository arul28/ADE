import { useEffect, useMemo, useSyncExternalStore } from "react";

/**
 * Which offline Activity machines are deleted ADE Cloud computers, so their
 * rows say so (the chats are saved) instead of "last-known state from an
 * offline machine". The account answers from a machine's saved chats (a
 * read, never a wake): one row is enough, since the computer's state is the
 * machine's. Every answer is asked again after a while, "deleted" too: a
 * lane that moved keeps its machine key, and a live computer with that key
 * wins on the server.
 */

const ASK_AGAIN_MS = 5 * 60_000;
/** How often mounted rows look for an answer that has grown old (an ask only goes out for one). */
const LOOK_AGAIN_MS = 60_000;

const answers = new Map<string, { deleted: boolean; atMs: number }>();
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
  const known = answers.get(key);
  if (known && Date.now() - known.atMs < ASK_AGAIN_MS) return;
  asking.add(key);
  void list({ machineKey, limit: 1 })
    .then((page) => {
      // Null is "couldn't ask": keep what was known.
      if (page) answers.set(key, { deleted: page.chats[0]?.computer?.state === "deleted", atMs: Date.now() });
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
  useEffect(() => {
    if (!signature) return;
    const askAll = () => { for (const key of signature.split("\n")) ask(key); };
    askAll();
    // While rows show, each answer is asked again once it is old.
    const timer = window.setInterval(askAll, LOOK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [signature]);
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
