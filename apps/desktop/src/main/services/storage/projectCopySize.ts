/**
 * One project copy's size on this machine (Settings › Projects): the
 * checkout folder's own files, and the project's DAEX folder (its lanes,
 * chats and caches). Answered by the machine itself with no project open,
 * in its brain (`projects.copySize`, for this computer's `project.getCopySize`
 * and for another computer's), or in the desktop's main process for a
 * folder the brain does not list. Opening a project for this would start its
 * services (PR polling, auto-pull) and mark it used, so nothing here does.
 *
 * Each walk is bounded (entries and time), at most two folders are measured
 * at once, and the answer is kept a few minutes per folder, so opening a row
 * again does not walk again.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { isAdeDirName } from "../../../shared/adeDirNames";
import type { StorageCopySize } from "../../../shared/types/storage";
import { measureTree } from "./diskUsage";

const CACHE_MS = 5 * 60_000;
const MAX_CACHED_FOLDERS = 64;
/** Folders measured at once; more rows opened together wait their turn. */
const MAX_RUNNING_FOLDERS = 2;
/** One walk stops after this many entries or this long; the size then reads "at least". */
const ENTRY_LIMIT = 400_000;
const BUDGET_MS = 15_000;

type Part = { bytes: number; partial: boolean };

const cache = new Map<string, { at: number; size: StorageCopySize }>();
const running = new Map<string, Promise<StorageCopySize>>();
let activeFolders = 0;
const waitingFolders: Array<() => void> = [];

/**
 * Runs `work` when fewer than `MAX_RUNNING_FOLDERS` folders are being
 * measured. A finished walk hands its slot straight to the next waiter, so a
 * new caller can't slip in between.
 */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (activeFolders < MAX_RUNNING_FOLDERS) activeFolders += 1;
  else await new Promise<void>((resolve) => waitingFolders.push(resolve));
  try {
    return await work();
  } finally {
    const next = waitingFolders.shift();
    if (next) next();
    else activeFolders -= 1;
  }
}

/** The sizes of `paths`, in one shared budget. */
async function measurePaths(paths: readonly string[]): Promise<Part> {
  const deadline = Date.now() + BUDGET_MS;
  let entriesLeft = ENTRY_LIMIT;
  let bytes = 0;
  let partial = false;
  for (const target of paths) {
    if (entriesLeft <= 0 || Date.now() >= deadline) {
      partial = true;
      break;
    }
    const measured = await measureTree(target, { entryLimit: entriesLeft, deadline });
    bytes += measured.bytes;
    entriesLeft -= measured.entries;
    if (measured.truncated) partial = true;
  }
  return { bytes, partial };
}

/**
 * The project's DAEX folders, by the rules DAEX picks its data folder with
 * (`chooseAdeDirName`): a real folder is the data folder, and a link beside
 * it is ignored. Only with no real folder does a link count, where it leads
 * (another disk), once (`.ade` linked to `.daex` is one folder). A link that
 * leads nowhere counts nothing. Links inside the folder are never followed.
 */
async function daexFolders(rootPath: string, names: readonly string[]): Promise<string[]> {
  const entries = await Promise.all(names.map(async (name) => {
    const full = path.join(rootPath, name);
    return { full, stat: await fs.lstat(full).catch(() => null) };
  }));
  const real = entries.filter((entry) => entry.stat?.isDirectory()).map((entry) => entry.full);
  if (real.length) return real;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.stat?.isSymbolicLink()) continue;
    const target = await fs.realpath(entry.full).catch(() => null);
    if (target) seen.add(target);
  }
  return [...seen];
}

async function measure(rootPath: string): Promise<StorageCopySize> {
  // A folder that can't be read throws: the row says the size is not
  // available, and nothing is kept.
  const names = await fs.readdir(rootPath);
  const checkoutPaths = names.filter((name) => !isAdeDirName(name)).map((name) => path.join(rootPath, name));
  const [repo, daex] = await Promise.all([measurePaths(checkoutPaths), measurePaths(await daexFolders(rootPath, names.filter(isAdeDirName)))]);
  return {
    repoBytes: repo.bytes,
    repoPartial: repo.partial,
    adeBytes: daex.bytes,
    adePartial: daex.partial,
    platform: process.platform,
    measuredAt: new Date().toISOString(),
  };
}

/**
 * The size of the copy at `rootPath`. The caller has already checked that
 * the folder is a project this machine registered.
 */
export async function measureProjectCopySize(rootPath: string): Promise<StorageCopySize> {
  const key = path.resolve(rootPath);
  const held = cache.get(key);
  if (held && Date.now() - held.at < CACHE_MS) return held.size;
  const pending = running.get(key);
  if (pending) return pending;
  const run = inTurn(() => measure(key))
    .then((size) => {
      cache.delete(key);
      cache.set(key, { at: Date.now(), size });
      while (cache.size > MAX_CACHED_FOLDERS) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return size;
    })
    .finally(() => running.delete(key));
  running.set(key, run);
  return run;
}
