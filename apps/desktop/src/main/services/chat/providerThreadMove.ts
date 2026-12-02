import fs from "node:fs";
import path from "node:path";
import { findCodexRolloutPathBySessionId, findCodexRolloutPathBySessionIdAsync } from "../externalSessions/discoverCodex";
import { findCodexThreadRolloutPath, findCodexThreadRolloutPaths, uuidV7TimestampMs } from "./codexSubagentUsage";
import { isPathInside, pathsEqual } from "../shared/pathCompare";

/**
 * Copies one provider thread from one local account's config home to another,
 * so the same chat can resume the same thread on the other account.
 *
 * Claude and Codex keep a conversation as local files in the account's config
 * home, not on the provider's servers:
 *
 * - Claude: `<home>/projects/<cwd slug>/<session id>.jsonl`, plus an optional
 *   `<session id>/` folder beside it (subagent transcripts, large tool results).
 * - Codex: `<home>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`.
 *
 * A resume by id reads the file from the config home the CLI runs with. With
 * the file copied to the same relative path, the other account resumes the
 * same thread id. The source stays in place, so the old account can still
 * resume it later.
 *
 * The target is replaced when it exists: a chat that moved away and back
 * carries an older copy there, and the source is the newer one.
 */
export type ProviderThreadMoveArgs = {
  provider: "claude" | "codex";
  threadId: string;
  fromConfigHome: string;
  toConfigHome: string;
  /**
   * The exact Claude transcript to copy, inside `fromConfigHome`. One session
   * id can sit in several project folders (a session moved with `/cd`, an
   * earlier transplant); a caller that already chose one names it here instead
   * of taking the newest.
   */
  sourcePath?: string;
};

export type ProviderThreadMoveResult =
  /** `targetExisted` lets a caller that only needed a scratch copy remove the
   * copy it created without ever deleting a rollout/transcript that was
   * already there (Codex compacts to `.jsonl.zst`, so a name-based guess can
   * miss an existing copy). `skipped` means the destination already held a
   * NEWER copy of the same thread and was deliberately left alone. */
  | { ok: true; targetPath: string; targetExisted: boolean; skipped?: "destination_newer" }
  | { ok: false; reason: "same_home" | "thread_not_found" | "copy_failed"; message: string };

/**
 * Refuse to replace a destination copy that is newer than the source.
 *
 * A caller's source is the transcript it captured (often at discovery time);
 * the destination account may have continued the same thread since. Replacing
 * that newer copy would lose turns ADE cannot recover from the source.
 */
async function destinationIsNewer(sourcePath: string, targetPath: string): Promise<boolean> {
  const [source, target] = await Promise.all([
    fs.promises.stat(sourcePath).catch(() => null),
    fs.promises.stat(targetPath).catch(() => null),
  ]);
  return Boolean(source && target && target.mtimeMs > source.mtimeMs);
}

async function copyFileReplacing(sourcePath: string, targetPath: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  // Copy to a sibling first, then rename: a resume that starts during the
  // copy must never read half a transcript.
  const staging = `${targetPath}.ade-move-${process.pid}-${Date.now()}`;
  try {
    await fs.promises.copyFile(sourcePath, staging);
    await fs.promises.rename(staging, targetPath);
  } finally {
    await fs.promises.rm(staging, { force: true });
  }
}

/**
 * Where a Claude thread can live: `<home>/projects/<cwd slug>/<id>.jsonl`, one
 * candidate per project folder. The folder name is the CLI's own cwd slug.
 */
function claudeThreadCandidates(projectsDir: string, entries: readonly fs.Dirent[], sessionId: string): string[] {
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(projectsDir, entry.name, `${sessionId}.jsonl`));
}

async function findClaudeThreadFile(configHome: string, sessionId: string): Promise<string | null> {
  const projectsDir = path.join(configHome, "projects");
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  let newest: { filePath: string; mtimeMs: number } | null = null;
  for (const candidate of claudeThreadCandidates(projectsDir, entries, sessionId)) {
    try {
      const stat = await fs.promises.stat(candidate);
      if (!newest || stat.mtimeMs > newest.mtimeMs) newest = { filePath: candidate, mtimeMs: stat.mtimeMs };
    } catch {
      // Not in this project folder.
    }
  }
  return newest?.filePath ?? null;
}

/**
 * Whether one config home holds this thread, so a chat that never recorded its
 * account can be tied back to the account its conversation lives in.
 */
export function providerThreadIsInHome(
  provider: "claude" | "codex",
  threadId: string,
  configHome: string,
): boolean {
  const id = threadId.trim();
  if (!id || !configHome.trim()) return false;
  if (provider === "codex") {
    // A v7 thread id names its own day directory, so only that day is listed.
    // Only an older non-v7 id needs the full history walk.
    if (uuidV7TimestampMs(id) != null) return findCodexThreadRolloutPath(configHome, id) !== null;
    return findCodexRolloutPathBySessionId(id, { env: { CODEX_HOME: configHome } }) !== null;
  }
  const projectsDir = path.join(configHome, "projects");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return false;
  }
  return claudeThreadCandidates(projectsDir, entries, id).some((candidate) => fs.existsSync(candidate));
}

/** The account whose config home holds this thread: the default first, then the rest. */
export function findInstanceHoldingThread<T extends { configHome: string; isDefault: boolean }>(
  provider: "claude" | "codex",
  threadId: string,
  instances: readonly T[],
): T | null {
  const ordered = [...instances].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  return ordered.find((instance) => providerThreadIsInHome(provider, threadId, instance.configHome)) ?? null;
}

/**
 * The home holding the most recently written copy of a thread, and that copy.
 * A move leaves its source copy behind, so the first holder can be stale: a
 * removed account's home (homes are never deleted) can hold the real
 * conversation while the default holds a copy from days earlier. On a tie the
 * earlier home in `homes` wins.
 */
export async function findNewestProviderThreadCopy<T extends { configHome: string }>(
  provider: "claude" | "codex",
  threadId: string,
  homes: readonly T[],
): Promise<{ home: T; filePath: string; mtimeMs: number } | null> {
  const id = threadId.trim();
  if (!id) return null;
  let newest: { home: T; filePath: string; mtimeMs: number } | null = null;
  for (const home of homes) {
    if (!home.configHome.trim()) continue;
    const filePath = provider === "claude"
      ? await findClaudeThreadFile(home.configHome, id)
      : await findCodexRollout(home.configHome, id);
    if (!filePath) continue;
    try {
      const { mtimeMs } = await fs.promises.stat(filePath);
      if (!newest || mtimeMs > newest.mtimeMs) newest = { home, filePath, mtimeMs };
    } catch (error) {
      // Removed between the lookup and the stat; anything else is a real fault.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }
  return newest;
}

/** The account holding the most recently written copy of a Claude thread. */
export async function findInstanceHoldingNewestClaudeThread<T extends { configHome: string }>(
  threadId: string,
  instances: readonly T[],
): Promise<T | null> {
  return (await findNewestProviderThreadCopy("claude", threadId, instances))?.home ?? null;
}

export type NewestProviderThreadMoveResult<T> =
  | (Extract<ProviderThreadMoveResult, { ok: true }> & {
    /** The home the copy came from; null when `toConfigHome` already held the newest copy. */
    source: T | null;
  })
  | Extract<ProviderThreadMoveResult, { ok: false }>;

/**
 * Puts the NEWEST copy of a thread, found in any of `homes`, into
 * `toConfigHome`. A switch between accounts must not trust the chat's
 * recorded account home: when that account was removed, the chat resolves to
 * the default, whose home can hold a stale copy of the same id, and copying
 * that one silently drops every turn since (2026-12-01). The destination
 * takes part in the search, so a destination that already holds the newest
 * copy is left alone, and `moveProviderThread` still never replaces a newer
 * destination copy.
 */
export async function moveNewestProviderThread<T extends { configHome: string }>(args: {
  provider: "claude" | "codex";
  threadId: string;
  homes: readonly T[];
  toConfigHome: string;
}): Promise<NewestProviderThreadMoveResult<T>> {
  const to = path.resolve(args.toConfigHome);
  let newest: { home: T | { configHome: string }; filePath: string; mtimeMs: number } | null;
  try {
    newest = await findNewestProviderThreadCopy<T | { configHome: string }>(args.provider, args.threadId, [
      { configHome: to },
      ...args.homes.filter((home) => !pathsEqual(path.resolve(home.configHome), to)),
    ]);
  } catch (error) {
    return { ok: false, reason: "copy_failed", message: error instanceof Error ? error.message : String(error) };
  }
  if (!newest) {
    const providerName = args.provider === "claude" ? "Claude" : "Codex";
    return {
      ok: false,
      reason: "thread_not_found",
      message: `${providerName} thread ${args.threadId} is not in any account folder on this computer.`,
    };
  }
  if (pathsEqual(path.resolve(newest.home.configHome), to)) {
    return { ok: true, targetPath: newest.filePath, targetExisted: true, source: null };
  }
  const moved = await moveProviderThread({
    provider: args.provider,
    threadId: args.threadId,
    fromConfigHome: newest.home.configHome,
    toConfigHome: to,
    ...(args.provider === "claude" ? { sourcePath: newest.filePath } : {}),
  });
  return moved.ok ? { ...moved, source: newest.home as T } : moved;
}

/**
 * A Codex rollout by thread id in one home. A v7 id names its creation day,
 * so only that day folder (and its neighbours) is listed; an older id needs
 * the full history walk. When one home holds more than one copy (a `.jsonl`
 * beside a `.jsonl.zst`), the newest one: a move must not copy the older.
 */
async function findCodexRollout(configHome: string, threadId: string): Promise<string | null> {
  const id = threadId.trim();
  if (uuidV7TimestampMs(id) == null) return await findCodexRolloutPathBySessionIdAsync(id, { env: { CODEX_HOME: configHome } });
  const candidates = findCodexThreadRolloutPaths(configHome, id);
  if (candidates.length <= 1) return candidates[0] ?? null;
  let newest: { filePath: string; mtimeMs: number } | null = null;
  for (const filePath of candidates) {
    const stat = await fs.promises.stat(filePath).catch(() => null);
    if (stat && (!newest || stat.mtimeMs > newest.mtimeMs)) newest = { filePath, mtimeMs: stat.mtimeMs };
  }
  return newest?.filePath ?? null;
}

async function moveClaudeThread(args: ProviderThreadMoveArgs): Promise<ProviderThreadMoveResult> {
  const named = args.sourcePath ? path.resolve(args.sourcePath) : null;
  const sourcePath = named
    ? (isPathInside(named, args.fromConfigHome) && fs.existsSync(named) ? named : null)
    : await findClaudeThreadFile(args.fromConfigHome, args.threadId);
  if (!sourcePath) {
    return {
      ok: false,
      reason: "thread_not_found",
      message: `Claude thread ${args.threadId} is not in ${args.fromConfigHome}.`,
    };
  }
  const relative = path.relative(args.fromConfigHome, sourcePath);
  const targetPath = path.join(args.toConfigHome, relative);
  // The destination may hold the thread in a different project folder; that
  // copy is what a resume reads, so the recency check must find it by id.
  const existingTarget = await findClaudeThreadFile(args.toConfigHome, args.threadId);
  const comparisonPath = existingTarget ?? targetPath;
  if (await destinationIsNewer(sourcePath, comparisonPath)) {
    return { ok: true, targetPath: comparisonPath, targetExisted: true, skipped: "destination_newer" };
  }
  const targetExisted = fs.existsSync(targetPath);
  await copyFileReplacing(sourcePath, targetPath);
  const sidecarSource = path.join(path.dirname(sourcePath), args.threadId);
  try {
    await fs.promises.cp(sidecarSource, path.join(path.dirname(targetPath), args.threadId), {
      recursive: true,
      force: true,
    });
  } catch (error) {
    // Most threads have no sidecar folder.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { ok: true, targetPath, targetExisted };
}

async function moveCodexThread(args: ProviderThreadMoveArgs): Promise<ProviderThreadMoveResult> {
  const sourcePath = await findCodexRollout(args.fromConfigHome, args.threadId);
  if (!sourcePath) {
    return {
      ok: false,
      reason: "thread_not_found",
      message: `Codex thread ${args.threadId} is not in ${args.fromConfigHome}.`,
    };
  }
  const targetPath = path.join(args.toConfigHome, path.relative(args.fromConfigHome, sourcePath));
  // Resolve the destination by thread id: a compacted copy lives at the same
  // name plus `.jsonl.zst`, so the plain derived path can name no file while
  // the home already holds a newer copy.
  const existingTarget = await findCodexRollout(args.toConfigHome, args.threadId);
  const comparisonPath = existingTarget ?? targetPath;
  if (await destinationIsNewer(sourcePath, comparisonPath)) {
    return { ok: true, targetPath: comparisonPath, targetExisted: true, skipped: "destination_newer" };
  }
  // Any copy already there counts as "existed": a caller that only wanted a
  // scratch copy must not delete the refreshed one afterwards.
  const targetExisted = existingTarget != null || fs.existsSync(targetPath);
  await copyFileReplacing(sourcePath, targetPath);
  if (existingTarget && !pathsEqual(existingTarget, targetPath)) {
    // Only after the replacement landed: a failed copy leaves the previous
    // transcript exactly where it was.
    await fs.promises.rm(existingTarget, { force: true }).catch(() => undefined);
  }
  return { ok: true, targetPath, targetExisted };
}

export async function moveProviderThread(args: ProviderThreadMoveArgs): Promise<ProviderThreadMoveResult> {
  const from = path.resolve(args.fromConfigHome);
  const to = path.resolve(args.toConfigHome);
  if (from === to) {
    return { ok: false, reason: "same_home", message: "Both accounts use the same config home." };
  }
  const resolved = { ...args, fromConfigHome: from, toConfigHome: to };
  try {
    return args.provider === "claude"
      ? await moveClaudeThread(resolved)
      : await moveCodexThread(resolved);
  } catch (error) {
    return {
      ok: false,
      reason: "copy_failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
