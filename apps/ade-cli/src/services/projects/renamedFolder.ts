import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import type { ProjectMoveRecord } from "../../../../desktop/src/shared/types/projectMove";
import { runGit } from "../../../../desktop/src/main/services/git/git";
import { normalizeProjectRootPath } from "./projectRoots";
import { carryAgentHistory, repointDatabasePaths, spellingsOf } from "./dataFolderRepoint";
import { readSavedProjectRoots, rewritePathsInDatabase, type PathRewriteDb } from "./projectMove/moveDatabase";
import { listWorktreeLinks, relinkAbsoluteSymlinks, rewriteAbsoluteGitConfig } from "./projectMove/moveGitLinks";
import { findMoveInProgress, listMoveRecords, resolveMovedProjectRoot, writeMoveRecord } from "./projectMove/moveJournal";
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

/** The folder beside `root` that now holds the same database file. */
async function renamedTo(root: string, registry: ProjectRegistry): Promise<string | null> {
  const record = registry.findByRootPath(root);
  const identity = record ? registry.readDatabaseIdentity(record.projectId) : null;
  if (!record || !identity || !await isGone(root)) return null;
  const parent = path.dirname(root);
  const entries = await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(parent, entry.name);
    const stat = await fs.promises.stat(databaseOf(candidate), { bigint: true }).catch(() => null);
    if (stat?.ino.toString() !== identity.ino) continue;
    // Some file systems reuse a deleted file's number: the database must name the old folder itself.
    if (readSavedProjectRoots(databaseOf(candidate)).includes(record.rootPath)) return candidate;
  }
  return null;
}

/** The folder `root`'s database was in before, when this computer opened it there and it is gone. */
async function renamedFrom(root: string, registry: ProjectRegistry): Promise<string | null> {
  const own = normalizeProjectRootPath(root);
  for (const saved of readSavedProjectRoots(databaseOf(root))) {
    if (!saved || !path.isAbsolute(saved) || normalizeProjectRootPath(saved) === own) continue;
    if (!registry.findByRootPath(saved) && !registry.readDatabaseIdentity(deriveProjectId(saved))) continue;
    if (await isGone(saved)) return saved;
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
    from = root;
    // Another process may have followed this rename already.
    const known = resolveMovedProjectRoot(root);
    const record = known === root ? undefined : listMoveRecords().find((move) => move.state === "done" && move.destinationRoot === known);
    if (record) return { ...record, sourceRoot: root, resume: { knownPaths: [], moveAgentHistory: true, outsideLanes: [], ...record.resume, sourceSpellings: spellingsOf(root) } };
    to = await renamedTo(root, registry);
  }
  if (!from || !to) return null;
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
    resume: { sourceSpellings: spellingsOf(from), knownPaths: [], moveAgentHistory: true, outsideLanes: [] },
  };
  registry.relocate(spellingsOf(from), to);
  writeMoveRecord(record);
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
      const info = db.all(`pragma table_info("${table}")`).find((row) => row.name === column);
      if (!info || Number(info.pk) > 0) continue;
      const own = column === "project_id" && table === "lanes" && keepPrimary && stalePrimary ? stalePrimary : "";
      try {
        db.run(`update "${table}" set "${column}" = ? where "${column}" = ?${own ? " and id <> ?" : ""}`, own ? [to, from, own] : [to, from]);
      } catch {
        // Both rows hold a setting only one may hold: the one in use stays.
      }
    }
  };
  if (keepPrimary && stalePrimary) {
    repoint("lane_id", stalePrimary, keepPrimary);
    db.run("update lanes set status = 'archived' where id = ?", [stalePrimary]);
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
  if (rows.every(isOwn)) return;
  await followRenamedProject(projectRoot);
  const oldSpellings = [...new Set(previousProjectRoots(own).flatMap(spellingsOf))];
  const stale = rows.filter((row) => !isOwn(row) && oldSpellings.includes(row.root));
  if (!stale.length) return;

  const links = listWorktreeLinks(projectRoot, oldSpellings);
  const pairs = [{ from: oldSpellings, to: own }];
  let rowsChanged = 0;
  let movedPaths: string[] = [];
  db.run("begin immediate");
  try {
    const keep = rows.find(isOwn) ?? stale[0]!;
    for (const row of stale) if (row.id !== keep.id) joinProjectRows(db, keep.id, row.id);
    ({ rowsChanged, movedPaths } = repointDatabasePaths(db, pairs, own));
    rowsChanged += rewritePathsInDatabase(db, oldSpellings, own, { keepExisting: true });
    db.run("commit");
  } catch (error) {
    db.run("rollback");
    throw error;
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
