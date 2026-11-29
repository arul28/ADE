import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { sameMachineKey } from "../../../shared/machineAddress";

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
 *
 * A chat continued on a new computer moves its saved copy to that computer's
 * machine key, so the old key lists nothing. When a caller names one of the
 * machine's chats, an empty list asks that chat itself (one more read, which
 * follows the move): a copy under another key means the computer was
 * replaced, and its chats are saved there. It counts as deleted.
 */

const ASK_AGAIN_MS = 5 * 60_000;

/** `chatUnasked`: the list was empty and no chat was named, so a later caller that names one asks again. */
const answers = new Map<string, { deleted: boolean; movedTo: string | null; chatUnasked: boolean }>();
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

/** Where a chat of a machine whose list is empty lives now: its copy's machine key when it moved, else null. */
async function movedTo(machineKey: string, chatId: string | null): Promise<string | null> {
  const read = window.ade?.cloud?.savedChats?.read;
  if (!read || !chatId) return null;
  const page = await read({ machineKey, chatId, limit: 1 }).catch(() => null);
  const where = page?.chat.machineKey ?? null;
  return where && !sameMachineKey(where, machineKey) ? where : null;
}

function ask(machineKey: string, chatId: string | null): void {
  const list = window.ade?.cloud?.savedChats?.list;
  const key = machineKey.toLowerCase();
  if (!list || asking.has(key)) return;
  const askedAt = askedAtMs.get(key);
  if (askedAt != null && Date.now() - askedAt < ASK_AGAIN_MS && !(chatId && answers.get(key)?.chatUnasked)) return;
  asking.add(key);
  askedAtMs.set(key, Date.now());
  void list({ machineKey, limit: 1 })
    .then(async (page) => {
      // Null is "couldn't ask": keep what was known.
      if (!page) return;
      const moved = page.chats.length === 0 ? await movedTo(machineKey, chatId) : null;
      answers.set(key, {
        deleted: moved != null || page.chats[0]?.computer?.state === "deleted",
        movedTo: moved,
        chatUnasked: page.chats.length === 0 && !chatId,
      });
    })
    .catch(() => undefined)
    .finally(() => {
      asking.delete(key);
      version += 1;
      for (const listener of listeners) listener();
    });
}

/** An Activity machine to ask about: its account key, and one of its chats when known. */
export type CloudComputerAsk = string | null | undefined | { machineKey: string | null | undefined; chatId?: string | null };

/**
 * The account machine keys (lowercase) of `machines` whose ADE Cloud computer
 * was deleted, or replaced by a new computer its chats moved to.
 */
export function useDeletedCloudComputers(machines: readonly CloudComputerAsk[]): ReadonlySet<string> {
  const chatIdOf = new Map<string, string>();
  const keys = [...new Set(machines.map((entry) => {
    const key = (typeof entry === "object" && entry ? entry.machineKey : entry)?.trim() ?? "";
    const chatId = typeof entry === "object" && entry ? entry.chatId?.trim() : null;
    if (key && chatId && !chatIdOf.has(key)) chatIdOf.set(key, chatId);
    return key;
  }).filter(Boolean))].sort();
  const signature = keys.join("\n");
  const chats = keys.map((key) => chatIdOf.get(key) ?? "").join("\n");
  const seen = useSyncExternalStore(subscribe, readVersion);
  // A timer that fired runs the effect again, which sets the next one.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!signature) return;
    const shown = signature.split("\n");
    const chatIds = chats.split("\n");
    shown.forEach((key, index) => ask(key, chatIds[index] || null));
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
  }, [signature, chats, seen, tick]);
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

/** The machine key a replaced computer's chats moved to, from {@link useDeletedCloudComputers}'s answers; null otherwise. */
export function cloudComputerMovedTo(accountMachineKey: string | null | undefined): string | null {
  const key = accountMachineKey?.trim().toLowerCase();
  return key ? answers.get(key)?.movedTo ?? null : null;
}
