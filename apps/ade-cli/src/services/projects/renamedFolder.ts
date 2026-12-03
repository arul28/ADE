import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import type { ProjectMoveRecord } from "../../../../desktop/src/shared/types/projectMove";
import { pathsEqual } from "../../../../desktop/src/main/services/shared/pathCompare";
import { runGit } from "../../../../desktop/src/main/services/git/git";
import { normalizeProjectRootPath } from "./projectRoots";
import { carryAgentHistory, repointDatabasePaths, spellingsOf } from "./dataFolderRepoint";
import { readSavedProjectRoots, rewritePathsInDatabase, type PathRewriteDb } from "./projectMove/moveDatabase";
import { listWorktreeLinks, relinkAbsoluteSymlinks, rewriteAbsoluteGitConfig } from "./projectMove/moveGitLinks";
import { findMoveInProgress, findMoveInto, listMoveRecords, resolveMovedProjectRoot, writeMoveRecord } from "./projectMove/moveJournal";
import { previousProjectRoots } from "./projectMove/movePreviousRoots";
import { rewriteAdeJsonFiles, rewriteSimulatorMarkers } from "./projectMove/projectMoveEngine";
import { readProjectFolderStates } from "./projectFolderPresence";
import { deriveProjectId, ProjectRegistry } from "./projectRegistry";

/**
 * A project folder renamed or moved by hand (Finder, Explorer, `mv`).
 *
 * A project's id is a hash of its folder, and its database saves absolute
 * paths, so a renamed folder looked like a new project with no lanes and no
 * chats. The folder's own database proves which project it is: it names the
 * folder it was in. `followRenamedProject` finds the pair, moves the
 * registration and records it as a finished move, so every caller that still
 * holds the old folder or id is sent on. `repairRenamedProject` then points
 * the saved paths, the lanes' git links and the agents' history at the new
 * folder, as the project opens.
 */

type Logger = {
  info?: (event: string, data: Record<string, unknown>) => void;
  warn?: (event: string, data: Record<string, unknown>) => void;
};

const databaseOf = (root: string): string => path.join(resolveProjectAdeDir(root), "ade.db");

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Gone while its drive is there. An unplugged drive is never a rename. */
async function isGone(root: string): Promise<boolean> {
  const [state] = await readProjectFolderStates([{ rootPath: root }], { fresh: true, budgetMs: 2_000 });
  return state === "gone";
}

/** The file number of `folder`'s database. It stays the same when the folder is renamed. */
const databaseFileOf = (folder: string): Promise<string | null> =>
  fs.promises.stat(databaseOf(folder), { bigint: true }).then((stat) => stat.ino.toString(), () => null);

/** Whether `folder`'s database is the very file this machine last opened for the project at `root`. */
async function holdsDatabaseOf(folder: string, root: string, registry: ProjectRegistry): Promise<boolean> {
  const identity = registry.readDatabaseIdentity(registry.findByRootPath(root)?.projectId ?? deriveProjectId(root));
  if (!identity) return false;
  // The file's number alone: a drive's own number changes when it is mounted again.
  return await databaseFileOf(folder) === identity.ino;
}

/** The folder beside `root` that now holds the same database file. */
async function renamedTo(root: string, registry: ProjectRegistry): Promise<string | null> {
  if (!registry.findByRootPath(root) || !await isGone(root)) return null;
  // Renamed again before it was opened: its database still names an earlier folder.
  const names = [root, ...previousProjectRoots(root)];
  const parent = path.dirname(root);
  const entries = await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(parent, entry.name);
    if (!await holdsDatabaseOf(candidate, root, registry)) continue;
    // Some file systems reuse a deleted file's number: the database must name the old folder itself.
    if (readSavedProjectRoots(databaseOf(candidate)).some((saved) => names.some((name) => pathsEqual(name, saved)))) return candidate;
  }
  return null;
}

/**
 * The folder `root`'s database was in before, when that folder is gone and the
 * database is the same file. A folder that only claims another project's path
 * (a download with its own database) never takes over its place or its trust.
 */
async function renamedFrom(root: string, registry: ProjectRegistry): Promise<string | null> {
  const own = normalizeProjectRootPath(root);
  for (const saved of readSavedProjectRoots(databaseOf(root))) {
    if (!saved || !path.isAbsolute(saved)) continue;
    const last = resolveMovedProjectRoot(saved);
    if (normalizeProjectRootPath(last) === own) continue;
    if (await holdsDatabaseOf(root, last, registry) && await isGone(last)) return last;
  }
  return null;
}

/**
 * Where a project went when its folder was renamed by hand, given either name:
 * the old one (a recent, a tab, a phone) or the new one (the person opened the
 * renamed folder). Moves its registration. Null when nothing was renamed.
 */
export async function followRenamedProject(folder: string): Promise<ProjectMoveRecord | null> {
  const root = path.resolve(folder);
  if (findMoveInProgress(root)) return null;
  const registry = new ProjectRegistry();
  // Only the saved rows matter here: no project's folder is read for them.
  registry.setFolderReadSkip(() => true);
  let from: string | null;
  let to: string | null;
  if (fs.existsSync(databaseOf(root))) {
    to = root;
    from = await renamedFrom(root, registry);
  } else if (fs.existsSync(root)) {
    return null;
  } else {
    // An earlier rename of it can be followed already, here or by another process.
    from = resolveMovedProjectRoot(root);
    const record = from !== root && fs.existsSync(from) ? findMoveInto(from) : null;
    if (record) {
      if (registry.findByRootPath(root)) registry.relocate(spellingsOf(root), from);
      return { ...record, sourceRoot: root, resume: { knownPaths: [], moveAgentHistory: true, outsideLanes: [], ...record.resume, sourceSpellings: spellingsOf(root) } };
    }
    to = await renamedTo(from, registry);
  }
  if (!from || !to) return null;
  const databaseFile = await databaseFileOf(to);
  if (!databaseFile) return null;
  const known = root === to ? [from] : [from, root];
  // The database can spell the old name in other letter case than the folder last had.
  const names = [...known, ...readSavedProjectRoots(databaseOf(to)).filter((saved) => known.some((name) => pathsEqual(name, saved)))];
  const now = Date.now();
  const record: ProjectMoveRecord = {
    moveId: randomUUID(),
    projectName: path.basename(to),
    sourceRoot: from,
    destinationRoot: normalizeProjectRootPath(to),
    originalParkedAt: null,
    originalBytes: 0,
    destinationVolumeUuid: null,
    destinationVolumeName: null,
    destinationInternal: true,
    startedAt: now,
    finishedAt: now,
    state: "done",
    cleanup: { choice: "deleted", deletedAt: now },
    followUps: [],
    problems: [],
    resume: { sourceSpellings: [...new Set(names.flatMap(spellingsOf))], knownPaths: [], moveAgentHistory: true, outsideLanes: [] },
    repair: { databaseFile, movedPaths: [] },
  };
  // The record first: a crash before the next line is followed again.
  writeMoveRecord(record);
  registry.relocate(spellingsOf(from), to);
  return record;
}

/**
 * Joins the project row an older DAEX made for a renamed folder with the row
 * the folder had before, so its earlier lanes and chats show again. Nothing is
 * deleted: the emptied row keeps a name that no folder has.
 */
function joinProjectRows(db: PathRewriteDb, keepId: string, staleId: string): void {
  const primaryOf = (projectId: string) =>
    db.all("select id from lanes where project_id = ? and lane_type = 'primary' limit 1", [projectId])[0]?.id as string | undefined;
  const keepPrimary = primaryOf(keepId);
  const stalePrimary = primaryOf(staleId);
  const tables = db.all("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%crsql%'")
    .map((row) => String(row.name));
  const repoint = (column: "project_id" | "lane_id", from: string, to: string) => {
    for (const table of tables) {
      if (!db.all(`pragma table_info("${table}")`).some((row) => row.name === column)) continue;
      const own = column === "project_id" && table === "lanes" && keepPrimary && stalePrimary ? stalePrimary : "";
      // Where both rows hold a setting only one may hold, the one in use stays.
      db.run(`update or ignore "${table}" set "${column}" = ? where "${column}" = ?${own ? " and id <> ?" : ""}`, own ? [to, from, own] : [to, from]);
    }
  };
  if (keepPrimary && stalePrimary) {
    repoint("lane_id", stalePrimary, keepPrimary);
    // Not the live folder's path either: no clean-up of archived lanes may ever reach it.
    db.run("update lanes set status = 'archived', worktree_path = worktree_path || ' (renamed)' where id = ?", [stalePrimary]);
  }
  repoint("project_id", staleId, keepId);
  db.run("update projects set root_path = root_path || ' (renamed)' where id = ?", [staleId]);
}

/**
 * Points a renamed project's saved paths, lane links and agent history at its
 * folder. Runs on the project's open database, before any service reads a
 * lane. One small query when the folder was not renamed.
 */
export async function repairRenamedProject(args: { db: PathRewriteDb; projectRoot: string; logger?: Logger | null }): Promise<void> {
  const { db, projectRoot, logger } = args;
  const own = normalizeProjectRootPath(projectRoot);
  const rows = db.all("select id, root_path as root from projects order by last_opened_at desc")
    .map((row) => ({ id: String(row.id), root: String(row.root) }));
  const isOwn = (row: { root: string }) => row.root === projectRoot || normalizeProjectRootPath(row.root) === own;
  const databaseFile = await databaseFileOf(own);
  const unfinished = () => listMoveRecords().find((move) =>
    move.repair?.databaseFile === databaseFile && move.state === "done" && move.destinationRoot === own);
  if (rows.every(isOwn) && !unfinished()) return;
  if (!rows.every(isOwn)) await followRenamedProject(projectRoot);
  const record = unfinished();
  if (!record?.repair) return;
  // A stop right after the record was saved left the registration at the old folder.
  const registry = new ProjectRegistry();
  const sources = record.resume?.sourceSpellings ?? [record.sourceRoot];
  if (!fs.existsSync(record.sourceRoot) && registry.list().some((entry) => sources.some((source) => pathsEqual(source, entry.rootPath)))) {
    registry.relocate(sources, own);
  }
  const oldSpellings = [...new Set([...previousProjectRoots(own).flatMap(spellingsOf), ...sources])];
  const stale = rows.filter((row) => !isOwn(row) && oldSpellings.includes(row.root));

  const links = listWorktreeLinks(projectRoot, oldSpellings);
  const pairs = [{ from: oldSpellings, to: own }];
  let rowsChanged = 0;
  let movedPaths = record.repair.movedPaths;
  if (stale.length) {
    db.run("begin immediate");
    try {
      const keep = rows.find(isOwn) ?? stale[0]!;
      for (const row of stale) if (row.id !== keep.id) joinProjectRows(db, keep.id, row.id);
      const repointed = repointDatabasePaths(db, pairs, own);
      rowsChanged = repointed.rowsChanged + rewritePathsInDatabase(db, oldSpellings, own, { keepExisting: true });
      movedPaths = [...new Set([...movedPaths, ...repointed.movedPaths])];
      // Saved before the database stops naming them, for a repair that is cut off below.
      writeMoveRecord({ ...record, repair: { ...record.repair, movedPaths } });
      db.run("commit");
    } catch (error) {
      db.run("rollback");
      throw error;
    }
  }

  const problems: string[] = [];
  const attempt = async (what: string, work: () => unknown): Promise<void> => {
    try {
      await work();
    } catch (error) {
      problems.push(`${what}: ${errorText(error)}`);
    }
  };
  await attempt("lane links", async () => {
    // The old folder is gone, so every worktree git can reach is this project's.
    const moved = links.filter((link) => link.relativePath !== null && link.exists).map((link) => path.join(own, link.relativePath!));
    const result = await runGit(["worktree", "repair", ...moved], { cwd: own, timeoutMs: 60_000 });
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git exited ${result.exitCode}`);
  });
  await attempt("git settings", () => rewriteAbsoluteGitConfig({ copyRoot: own, finalRoot: own, oldSpellings }));
  await attempt("saved files", () => rewriteAdeJsonFiles(own, oldSpellings, own));
  if (process.platform === "darwin") await attempt("lane simulators", () => rewriteSimulatorMarkers(oldSpellings, own));
  const history = carryAgentHistory(pairs, [...new Set([...movedPaths, ...oldSpellings])]);
  problems.push(...history.problems);
  // One more try at the next open. Project health shows what is still wrong after that.
  writeMoveRecord({ ...record, repair: problems.length && !record.repair.lastTry ? { ...record.repair, movedPaths, lastTry: true } : undefined });
  (problems.length ? logger?.warn : logger?.info)?.("project.renamed_folder_repaired", {
    projectRoot: own,
    from: stale.map((row) => row.root),
    rowsChanged,
    lanes: links.length,
    historyMoved: history.moved,
    problems,
  });
  // Reads the whole folder, so the project doesn't wait for it.
  if (process.platform !== "win32") {
    void relinkAbsoluteSymlinks({ copyRoot: own, finalRoot: own, oldSpellings }).catch((error: unknown) => {
      logger?.warn?.("project.renamed_folder_links_failed", { projectRoot: own, error: errorText(error) });
    });
  }
}
