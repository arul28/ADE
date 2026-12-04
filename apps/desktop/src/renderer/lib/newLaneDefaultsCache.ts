import { useEffect, useState } from "react";
import type { NewLaneDefaultsPatch, NewLaneDefaultsSnapshot, OpenProjectBinding, SetComputerBranchNamesArgs } from "../../shared/types";
import { cacheScopePin } from "./tabBindingKey";
import { requirePin } from "./requirePin";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

/**
 * The project's new-lane defaults, per machine, read once and shared by every
 * surface that shows them: the auto-create row in the lane picker, the chat
 * launch's predicted stages, Settings. Saving through {@link saveNewLaneDefaults}
 * updates every reader at once, and a change to the account's settings (another
 * computer or the phone saved them) re-reads what is cached; nothing polls.
 */

type ReadArgs = { projectRoot?: string | null; pin: OpenProjectBinding | null };

type Entry = {
  value?: NewLaneDefaultsSnapshot | null;
  promise?: Promise<NewLaneDefaultsSnapshot | null>;
  /** The last read failed (an older brain, a machine that went away). */
  failed?: boolean;
  /** What the entry was read with, so an account change can re-read it. */
  args?: ReadArgs;
  /** May be out of date (nobody was watching for account changes); the next read refreshes it. */
  stale?: boolean;
};

const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** How many mounted readers follow each cache key. */
const watchedKeys = new Map<string, number>();
let stopAccountSettingsWatch: (() => void) | null = null;

function cacheKey(projectRoot: string | null | undefined, rawPin: OpenProjectBinding | null | undefined): string {
  const root = projectRoot?.trim() || rawPin?.rootPath?.trim() || "__no_project__";
  const pin = cacheScopePin(rawPin);
  return pin?.key ? `${root}::pin:${pin.key}` : root;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function markAllStale(): void {
  for (const [key, entry] of cache) cache.set(key, { ...entry, stale: true });
}

/**
 * The account's settings changed (another computer or the phone saved them):
 * re-read what someone is looking at; anything else is read again on its next use.
 */
function refreshWatchedOrMarkStale(): void {
  for (const [key, entry] of cache) {
    if ((watchedKeys.get(key) ?? 0) > 0 && entry.args) void getNewLaneDefaultsCached({ ...entry.args, force: true });
    else cache.set(key, { ...entry, stale: true });
  }
}

function addListener(key: string, listener: () => void): () => void {
  listeners.add(listener);
  watchedKeys.set(key, (watchedKeys.get(key) ?? 0) + 1);
  if (!stopAccountSettingsWatch) {
    const onChanged = window.ade?.accountSettings?.onChanged;
    if (typeof onChanged === "function") stopAccountSettingsWatch = onChanged(refreshWatchedOrMarkStale);
  }
  return () => {
    listeners.delete(listener);
    const count = (watchedKeys.get(key) ?? 1) - 1;
    if (count > 0) watchedKeys.set(key, count);
    else watchedKeys.delete(key);
    if (listeners.size === 0 && stopAccountSettingsWatch) {
      stopAccountSettingsWatch();
      stopAccountSettingsWatch = null;
      // Changes made while nobody watched are not seen; read again next time.
      markAllStale();
    }
  };
}

export function getNewLaneDefaultsCached(args: {
  projectRoot?: string | null;
  /** The copy new lanes start on. Null: none is online, so nothing is read. */
  pin: OpenProjectBinding | null;
  force?: boolean;
}): Promise<NewLaneDefaultsSnapshot | null> {
  const key = cacheKey(args.projectRoot, args.pin);
  const existing = cache.get(key);
  if (!args.force) {
    if (existing?.promise) return existing.promise;
    if (existing?.value !== undefined) {
      // Show the last value at once and bring it up to date behind it.
      if (existing.stale) void getNewLaneDefaultsCached({ ...args, force: true });
      return Promise.resolve(existing.value);
    }
  }
  const readArgs: ReadArgs = { projectRoot: args.projectRoot, pin: args.pin };
  const read = window.ade?.lanes?.getNewLaneDefaults;
  if (typeof read !== "function") {
    cache.set(key, { failed: true, args: readArgs });
    notify();
    return Promise.resolve(null);
  }
  if (!args.pin) return Promise.resolve(null);
  const promise: Promise<NewLaneDefaultsSnapshot | null> = read(args.pin)
    .then((value) => {
      // A save or a newer read landed while this one was in flight; it wins.
      if (cache.get(key)?.promise !== promise) return cache.get(key)?.value ?? value;
      cache.set(key, { value, args: readArgs });
      notify();
      return value;
    })
    .catch((error) => {
      console.warn("new_lane_defaults.read_failed", { pinned: Boolean(args.pin), error });
      const current = cache.get(key);
      if (current?.promise === promise) cache.set(key, { value: current.value, failed: current.value === undefined, args: readArgs });
      notify();
      return current?.value ?? null;
    });
  cache.set(key, { ...existing, promise, args: readArgs });
  return promise;
}

/** The last read, without any IPC; null when nothing has been read yet. */
export function peekNewLaneDefaultsCached(args: {
  projectRoot?: string | null;
  pin?: OpenProjectBinding | null;
}): NewLaneDefaultsSnapshot | null {
  return cache.get(cacheKey(args.projectRoot, args.pin))?.value ?? null;
}

export async function saveNewLaneDefaults(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  /** Only the fields that change; the brain keeps the rest (null clears `branchVars` / `branchFallback`). */
  defaults: NewLaneDefaultsPatch;
}): Promise<NewLaneDefaultsSnapshot> {
  const value = await window.ade.lanes.setNewLaneDefaults({ defaults: args.defaults }, requirePin(args.pin));
  // The save may be for every project.
  markAllStale();
  cache.set(cacheKey(args.projectRoot, args.pin), { value, args: { projectRoot: args.projectRoot, pin: args.pin } });
  notify();
  return value;
}

let branchNamesSave: Promise<unknown> = Promise.resolve();

/**
 * Changes the branch names of every computer at once. One save at a time, each
 * from what the one before it left, so two quick changes both stay.
 */
export function saveBranchNames(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  change: (current: SetComputerBranchNamesArgs) => SetComputerBranchNamesArgs;
}): Promise<void> {
  const save = branchNamesSave.then(async () => {
    const key = cacheKey(args.projectRoot, args.pin);
    const current = cache.get(key)?.value?.branchNames;
    if (!current) throw new Error("The branch names aren't loaded yet. Try again.");
    const value = await window.ade.lanes.setComputerBranchNames(args.change(current), requirePin(args.pin));
    markAllStale();
    cache.set(key, { value, args: { projectRoot: args.projectRoot, pin: args.pin } });
    notify();
  });
  branchNamesSave = save.catch(() => undefined);
  return save;
}

/** Reads the defaults on mount (once per machine) and follows later saves. */
export function useNewLaneDefaults(args: {
  projectRoot?: string | null;
  /** The copy new lanes start on (the Start-on copy). Null: none is online. */
  pin: OpenProjectBinding | null;
  enabled?: boolean;
}): NewLaneDefaultsSnapshot | null {
  return useNewLaneDefaultsState(args).snapshot;
}

/** {@link useNewLaneDefaults} plus whether the read failed, and a retry. */
export function useNewLaneDefaultsState(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  enabled?: boolean;
  /** Read again on mount even when cached (the CLI or a phone may have changed them). */
  revalidate?: boolean;
}): { snapshot: NewLaneDefaultsSnapshot | null; failed: boolean; retry: () => void } {
  const enabled = args.enabled !== false;
  const key = cacheKey(args.projectRoot, args.pin);
  const read = () => {
    const entry = cache.get(key);
    return { snapshot: entry?.value ?? null, failed: entry?.failed === true };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    if (!enabled) return;
    const sync = () => setState(read());
    const stop = addListener(key, sync);
    sync();
    void getNewLaneDefaultsCached({ ...args, force: args.revalidate === true });
    return stop;
    // Keyed on the cache key (project root + `pin?.key`), not the pin object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  return {
    ...state,
    retry: () => {
      void getNewLaneDefaultsCached({ ...args, force: true });
    },
  };
}

/**
 * A sign-out or another account: every entry goes, this computer's own too
 * (the keys mix folders and pins; one extra read is all that costs). A view
 * still watching a key shows it as not read yet and reads it again at once,
 * under the new account; a read on its way writes only while its own entry
 * stands, so it cannot refill one.
 */
registerAccountOwnedCache("newLaneDefaultsCache", () => {
  const readAgain: ReadArgs[] = [];
  for (const [key, entry] of cache) {
    if ((watchedKeys.get(key) ?? 0) > 0 && entry.args) readAgain.push(entry.args);
  }
  cache.clear();
  notify();
  for (const args of readAgain) void getNewLaneDefaultsCached({ ...args, force: true });
});
