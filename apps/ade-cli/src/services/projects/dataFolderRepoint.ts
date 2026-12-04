import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ADE_DIR_NAME, currentProjectAdeDir, dataFolderNames, isRealDirectory } from "../../../../desktop/src/shared/adeDirNames";
import {
  ARTIFACT_METADATA_PATH_KEYS,
  KV_VALUE_PATH_KEYS,
  PATH_COLUMNS,
  type PathRewriteDb,
} from "./projectMove/moveDatabase";
import { foldsCase } from "../../../../desktop/src/shared/pathCase";
import { pathKey } from "../../../../desktop/src/main/services/shared/pathCompare";
import {
  applyAgentHistoryRenames,
  carryClaudeProjectSettings,
  carryCodexTrust,
  carryCopilotTrust,
  planAgentHistoryRenames,
} from "./projectMove/moveAgentHistory";

/**
 * After a data folder moved (`<project>/.ade` → `<project>/.daex`, or the
 * machine home `~/.ade` → `~/.daex`), the absolute paths stored under the old
 * name still work only through the `.ade` link, which goes when the window
 * ends. This pass points them at the new name, once, as the project opens:
 *
 * 1. The project database: every column the project move rewrites
 *    (`PATH_COLUMNS`: lane worktrees, terminal transcripts, test logs, ...),
 *    the path keys inside proof metadata and `kv` values, a deleted chat's
 *    working folder, and the relative proof URIs (`.ade/artifacts/...`,
 *    `ade-artifact://project/.ade/...`). Ids never change, so chats, PRs and
 *    synced rows stay attached. Rows sync to the person's devices as edits.
 * 2. This machine's `local.yaml`: an imported project icon stored as
 *    `iconPath: .ade/project-icons/...` now says `.daex/project-icons/...`.
 * 3. Each agent's history for the moved lanes, which most providers file
 *    under a folder named after the working folder: the same renames the
 *    project move does (`moveAgentHistory.ts`). Claude (DAEX's homes and
 *    `~/.claude`), Cursor, Droid, Qwen, Grok, Pi and OpenCode snapshots get
 *    their folder renamed to the new path's name, so a lane's chat resumes
 *    from its new working folder; folder trust carries over for Claude, Codex
 *    and Copilot. Codex, Copilot, Muse and OpenCode sessions resume by id.
 *
 * A marker file (`daex-repoint.json` in the project's data folder) is
 * written with the database change and removed after the history pass, so a
 * crash between them reruns the history pass at the next open;
 * `daex-repointed.json` beside it records the moves already done.
 *
 * DAEX-WINDOW: delete `repointMovedDataFolders`, `repointMovedHome` and their
 * calls when the window ends (after a last open of every project has run
 * them). `spellingsOf`, `repointDatabasePaths` and `carryAgentHistory` stay:
 * a renamed project folder uses them (`renamedFolder.ts`).
 */

export type RepointPair = { from: string[]; to: string };

export type RepointResult = {
  pairs: RepointPair[];
  rowsChanged: number;
  historyMoved: number;
  trustCarried: number;
  problems: string[];
};

type Logger = {
  info?: (event: string, data: Record<string, unknown>) => void;
  warn?: (event: string, data: Record<string, unknown>) => void;
};

const MARKER_FILE = "daex-repoint.json";
const DONE_FILE = "daex-repointed.json";

/** Extra columns that hold a path under the project and are not part of a project move. */
const EXTRA_PATH_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["deleted_chats", "cwd"],
];

const caseInsensitive = () => foldsCase(process.platform);

function realpathOrNull(value: string): string | null {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return null;
  }
}

/** Every spelling of `base` a stored path may start with: as given, its real path, and on Windows both separators. */
export function spellingsOf(base: string): string[] {
  const out = new Set<string>([path.resolve(base)]);
  const real = realpathOrNull(path.dirname(base));
  if (real) out.add(path.join(real, path.basename(base)));
  if (process.platform === "win32") {
    for (const spelling of [...out]) out.add(spelling.replace(/\\/g, "/"));
  }
  if (process.platform === "darwin") {
    for (const spelling of [...out]) {
      const aliased = spelling.match(/^\/private(\/(?:tmp|var|etc)(?:\/.*)?)$/u);
      if (aliased?.[1]) out.add(aliased[1]);
      else if (/^\/(?:tmp|var|etc)(?:\/|$)/u.test(spelling)) out.add(`/private${spelling}`);
    }
  }
  return [...out];
}

/**
 * The moves this project's stored paths need: its own data folder, and the
 * machine home (and the Alpha home) when it moved. A pair applies only once
 * its new folder is a real folder and the old name is not.
 */
function dataFolderRepointPairs(projectRoot: string, homeDir: string = os.homedir()): RepointPair[] {
  const pairs: RepointPair[] = [];
  const add = (parent: string, legacy: string, current: string) => {
    const legacyPath = path.join(parent, legacy);
    const currentPath = path.join(parent, current);
    if (!isRealDirectory(currentPath) || isRealDirectory(legacyPath)) return;
    pairs.push({ from: spellingsOf(legacyPath), to: currentPath });
  };
  const project = dataFolderNames("project");
  const stableHome = dataFolderNames("home");
  const alphaHome = dataFolderNames("home", "alpha");
  add(projectRoot, project.legacy, project.current);
  add(homeDir, stableHome.legacy, stableHome.current);
  add(homeDir, alphaHome.legacy, alphaHome.current);
  return pairs;
}

/** `value` moved from under one of `from` to under `to`, keeping its own separator; null when it was not under them. */
function remapUnderPrefix(value: string, from: string[], to: string): string | null {
  for (const old of from) {
    const head = value.slice(0, old.length);
    const same = caseInsensitive() ? head.toLowerCase() === old.toLowerCase() : head === old;
    if (!same) continue;
    if (value.length === old.length) return to;
    const sep = value[old.length];
    if (sep !== "/" && sep !== "\\") continue;
    const target = sep === "/" ? to.replace(/\\/g, "/") : to;
    return `${target}${value.slice(old.length)}`;
  }
  return null;
}

function columnExists(db: PathRewriteDb, table: string, column: string): boolean {
  if (db.all("select 1 as present from sqlite_master where type = 'table' and name = ? limit 1", [table]).length === 0) return false;
  return db.all(`pragma table_info("${table}")`).some((row) => row.name === column);
}

/**
 * A parsed JSON value with its paths moved. `keys` limits the rewrite to the
 * string values of those keys (a database blob, where other strings are free
 * text); without it every string value and every key that is a path moves (a
 * DAEX-owned settings file, where Claude's `projects["<path>"]` is a key).
 */
function remapJsonPaths(parsed: unknown, pairs: RepointPair[], keys?: readonly string[]): { value: unknown; changed: boolean } {
  let changed = false;
  const remap = (text: string): string => {
    const next = remapAny(text, pairs);
    if (next === null || next === text) return text;
    changed = true;
    return next;
  };
  const visit = (value: unknown, key: string | null): unknown => {
    if (typeof value === "string") return !keys || (key !== null && keys.includes(key)) ? remap(value) : value;
    if (Array.isArray(value)) return value.map((item) => visit(item, keys ? null : key));
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [innerKey, inner] of Object.entries(value)) out[keys ? innerKey : remap(innerKey)] = visit(inner, innerKey);
    return out;
  };
  const value = visit(parsed, null);
  return { value, changed };
}

function rewriteJsonValue(json: string, pairs: RepointPair[], keys: readonly string[]): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }
  const result = remapJsonPaths(parsed, pairs, keys);
  return result.changed ? JSON.stringify(result.value) : json;
}

/**
 * `value` after every move that applies, chained: a project inside the moved
 * home (personal chats) has its own `.ade` too, so `~/.ade/.../state/.ade/x`
 * becomes `~/.daex/.../state/.daex/x`. Null when no move applies.
 */
function remapAny(value: string, pairs: RepointPair[]): string | null {
  let current = value;
  let changed = false;
  for (let round = 0; round < pairs.length + 1; round += 1) {
    let progressed = false;
    for (const pair of pairs) {
      const next = remapUnderPrefix(current, pair.from, pair.to);
      if (next !== null && next !== current) {
        current = next;
        progressed = true;
        changed = true;
      }
    }
    if (!progressed) break;
  }
  return changed ? current : null;
}

/**
 * Points every stored path under a moved folder at its new name. The caller
 * owns the transaction. Returns the old lane paths that moved (for the
 * history pass) and how many values changed.
 */
export function repointDatabasePaths(db: PathRewriteDb, pairs: RepointPair[], projectRoot: string): { rowsChanged: number; movedPaths: string[] } {
  let rowsChanged = 0;
  const movedPaths = new Set<string>();
  for (const [table, column] of [...PATH_COLUMNS, ...EXTRA_PATH_COLUMNS]) {
    if (!columnExists(db, table, column)) continue;
    const rows = db.all(`select rowid as rid, "${column}" as value from "${table}" where "${column}" is not null`);
    for (const row of rows) {
      const value = String(row.value);
      const next = remapAny(value, pairs);
      if (next === null || next === value) continue;
      rowsChanged += db.run(`update "${table}" set "${column}" = ? where rowid = ?`, [next, Number(row.rid)]);
      if (table === "lanes" && column === "worktree_path") movedPaths.add(value);
    }
  }
  if (columnExists(db, "computer_use_artifacts", "metadata_json")) {
    for (const row of db.all("select rowid as rid, metadata_json as json from computer_use_artifacts where metadata_json is not null")) {
      const json = String(row.json);
      const next = rewriteJsonValue(json, pairs, ARTIFACT_METADATA_PATH_KEYS);
      if (next !== json) rowsChanged += db.run("update computer_use_artifacts set metadata_json = ? where rowid = ?", [next, Number(row.rid)]);
    }
  }
  // Relative proof URIs name the project's own data folder.
  const projectMoved = pairs.some((pair) => pair.to === path.join(projectRoot, ADE_DIR_NAME));
  if (projectMoved && columnExists(db, "computer_use_artifacts", "uri")) {
    for (const row of db.all("select rowid as rid, uri from computer_use_artifacts where uri like '.ade/%' or uri like 'ade-artifact://project/.ade/%'")) {
      const uri = String(row.uri);
      const next = uri.startsWith(".ade/")
        ? `.daex/${uri.slice(".ade/".length)}`
        : uri.replace(/^ade-artifact:\/\/project\/\.ade\//u, "ade-artifact://project/.daex/");
      if (next !== uri) rowsChanged += db.run("update computer_use_artifacts set uri = ? where rowid = ?", [next, Number(row.rid)]);
    }
  }
  if (columnExists(db, "kv", "value")) {
    for (const row of db.all("select key, value from kv where value is not null")) {
      const value = String(row.value);
      if (!pairs.some((pair) => pair.from.some((old) => value.includes(old) || value.includes(old.replace(/\\/g, "\\\\"))))) continue;
      const next = rewriteJsonValue(value, pairs, KV_VALUE_PATH_KEYS);
      if (next !== value) rowsChanged += db.run("update kv set value = ? where key = ?", [next, String(row.key)]);
    }
  }
  return { rowsChanged, movedPaths: [...movedPaths] };
}

/** Renames each agent's history for the moved paths and carries folder trust. */
export function carryAgentHistory(pairs: RepointPair[], movedPaths: string[]): { moved: number; trust: number; problems: string[] } {
  let moved = 0;
  let trust = 0;
  const problems: string[] = [];
  for (const pair of pairs) {
    const known = movedPaths.filter((candidate) => remapUnderPrefix(candidate, pair.from, pair.to) !== null);
    // A lane folder's own spelling is the one each tool saw; both separators on Windows.
    const knownPaths = [...new Set(known.flatMap((candidate) => process.platform === "win32"
      ? [path.resolve(candidate)]
      : [candidate]))];
    const oldSpellings = [...new Set(pair.from.map((spelling) => path.resolve(spelling)))];
    try {
      const plans = planAgentHistoryRenames({ oldSpellings, newRoot: pair.to, knownPaths });
      const applied = applyAgentHistoryRenames(plans);
      moved += applied.moved;
      problems.push(...applied.problems);
    } catch (error) {
      problems.push(`agent history: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      trust += carryClaudeProjectSettings({ oldSpellings, newRoot: pair.to });
      trust += carryCopilotTrust({ oldSpellings, newRoot: pair.to });
      trust += carryCodexTrust({ oldSpellings, newRoot: pair.to, includeNested: true }) ? 1 : 0;
    } catch (error) {
      problems.push(`folder trust: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { moved, trust, problems };
}

/**
 * Points an imported icon stored under the old folder name in the project's
 * `local.yaml` at the new one (`.ade/project-icons/x.png` →
 * `.daex/project-icons/x.png`). Edits only that line, so the rest of the file
 * keeps its formatting. Whether the file changed.
 */
function repointLocalIconPath(dataDir: string): boolean {
  const file = path.join(dataDir, "local.yaml");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const next = text.replace(/^(\s*iconPath:\s*["']?)\.ade[\\/]project-icons[\\/]/mu, `$1${ADE_DIR_NAME}/project-icons/`);
  if (next === text) return false;
  const temp = `${file}.daex-repoint-${process.pid}`;
  fs.writeFileSync(temp, next, { mode: 0o600 });
  fs.renameSync(temp, file);
  return true;
}

/**
 * Where this pass keeps its two records: the project's data folder as it is
 * now (`.daex`, or `.ade` for a project that did not move), never a `.daex`
 * it would have to create.
 */
function recordsDir(projectRoot: string): string {
  return currentProjectAdeDir(projectRoot);
}

/**
 * The whole pass for one project, on its open database (`db` must have the
 * sync extension loaded, as the brain's connection does). Cheap when there is
 * nothing to do: it returns before touching the database unless a folder
 * moved.
 */
export function repointMovedDataFolders(args: {
  db: PathRewriteDb;
  projectRoot: string;
  homeDir?: string;
  logger?: Logger | null;
}): RepointResult | null {
  // Each move is repointed once per project: the pass scans whole tables, so
  // it must not run on every open. `daex-repointed.json` in the data folder
  // lists the moves already done.
  const dataDir = recordsDir(args.projectRoot);
  const donePath = path.join(dataDir, DONE_FILE);
  const doneKey = (to: string) => pathKey(to);
  let done: string[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(donePath, "utf8")) as { done?: unknown };
    done = Array.isArray(parsed.done) ? parsed.done.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    done = [];
  }
  const pairs = dataFolderRepointPairs(args.projectRoot, args.homeDir).filter((pair) => !done.includes(doneKey(pair.to)));
  const marker = path.join(dataDir, MARKER_FILE);
  let pending: { movedPaths: string[]; pairs: RepointPair[] } | null = null;
  try {
    pending = JSON.parse(fs.readFileSync(marker, "utf8")) as { movedPaths: string[]; pairs: RepointPair[] };
  } catch {
    pending = null;
  }
  if (pairs.length === 0 && !pending) return null;

  let rowsChanged = 0;
  let movedPaths: string[] = pending?.movedPaths ?? [];
  const effectivePairs = pending?.pairs?.length ? pending.pairs : pairs;
  if (pairs.length > 0) {
    args.db.run("begin immediate");
    try {
      const result = repointDatabasePaths(args.db, pairs, args.projectRoot);
      rowsChanged = result.rowsChanged;
      movedPaths = [...new Set([...movedPaths, ...result.movedPaths])];
      if ((result.movedPaths.length > 0 || pending) && isRealDirectory(dataDir)) {
        fs.writeFileSync(marker, JSON.stringify({ movedPaths, pairs }));
      }
      args.db.run("commit");
    } catch (error) {
      args.db.run("rollback");
      throw error;
    }
    if (pairs.some((pair) => pair.to === path.join(args.projectRoot, ADE_DIR_NAME))) {
      try {
        if (repointLocalIconPath(dataDir)) args.logger?.info?.("daex_dir.icon_path_repointed", { projectRoot: args.projectRoot });
      } catch (error) {
        // Not fatal: the icon still loads from the new folder (`projectIconResolver.ts`).
        args.logger?.warn?.("daex_dir.icon_path_repoint_failed", { projectRoot: args.projectRoot, error: error instanceof Error ? error.message : String(error) });
      }
    }
    try {
      if (isRealDirectory(dataDir)) fs.writeFileSync(donePath, JSON.stringify({ done: [...new Set([...done, ...pairs.map((pair) => doneKey(pair.to))])] }));
    } catch (error) {
      // Not fatal: the next open repoints again and finds nothing to change.
      args.logger?.warn?.("daex_dir.repoint_record_failed", { projectRoot: args.projectRoot, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (movedPaths.length === 0) {
    fs.rmSync(marker, { force: true });
    if (rowsChanged > 0) args.logger?.info?.("daex_dir.paths_repointed", { projectRoot: args.projectRoot, rowsChanged });
    return rowsChanged > 0 ? { pairs, rowsChanged, historyMoved: 0, trustCarried: 0, problems: [] } : null;
  }
  // Only the project's own folder here: the home's move carries its own
  // history once, at the brain start that moved it (`repointMovedHome`).
  const projectDataFolder = path.join(args.projectRoot, ADE_DIR_NAME);
  const history = carryAgentHistory(effectivePairs.filter((pair) => pair.to === projectDataFolder), movedPaths);
  // Done either way: a clash stays where it is and is reported, not retried.
  fs.rmSync(marker, { force: true });
  const result: RepointResult = {
    pairs: effectivePairs,
    rowsChanged,
    historyMoved: history.moved,
    trustCarried: history.trust,
    problems: history.problems,
  };
  (history.problems.length ? args.logger?.warn : args.logger?.info)?.("daex_dir.paths_repointed", {
    projectRoot: args.projectRoot,
    rowsChanged,
    historyMoved: history.moved,
    trustCarried: history.trust,
    problems: history.problems,
  });
  return result;
}

const HOME_MARKER_FILE = "daex-home-repoint.json";
const HOME_JSON_MAX_BYTES = 4 * 1024 * 1024;

/** DAEX-owned JSON files in a home that may name absolute paths inside it. */
function homeJsonFiles(home: string): string[] {
  const out: string[] = [];
  const add = (dir: string, depth: number, maxDepth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      // `projects.json` is the registry's, written under its lock; it re-reads
      // each root through its real path, so it needs no rewrite here.
      if (entry.isFile() && entry.name.endsWith(".json") && entry.name !== "projects.json") out.push(full);
      else if (entry.isDirectory() && !entry.isSymbolicLink() && depth < maxDepth && entry.name !== "node_modules") add(full, depth + 1, maxDepth);
    }
  };
  add(home, 1, 1); // provider-instances.json, account and cache files
  add(path.join(home, "secrets"), 1, 1);
  add(path.join(home, "provider-task-homes"), 1, 5);
  return out;
}

function rewriteJsonFile(file: string, pairs: RepointPair[]): boolean {
  let text: string;
  try {
    if (fs.statSync(file).size > HOME_JSON_MAX_BYTES) return false;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  if (!pairs.some((pair) => pair.from.some((old) => text.includes(old) || text.includes(old.replace(/\\/g, "\\\\"))))) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  const { value: next, changed } = remapJsonPaths(parsed, pairs);
  if (!changed) return false;
  const indent = /^\{\s*\n(\s+)"/u.exec(text)?.[1]?.length ?? 0;
  const temp = `${file}.daex-repoint-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, indent || undefined)}${text.endsWith("\n") ? "\n" : ""}`, { mode: fs.statSync(file).mode & 0o777 });
  fs.renameSync(temp, file);
  return true;
}

/** Whether `repointMovedHome` still has work to do for this moved home. */
export function hasHomeRepointPending(args: { legacyHome: string; currentHome: string }): boolean {
  if (!isRealDirectory(args.currentHome) || isRealDirectory(args.legacyHome)) return false;
  return !fs.existsSync(path.join(args.currentHome, "cache", HOME_MARKER_FILE));
}

/**
 * After the machine home moved (`~/.ade` → `~/.daex`): the absolute paths
 * DAEX keeps in the home's own JSON files (provider account homes in
 * `provider-instances.json`, report paths, helper hook files) are pointed at
 * the new name, and each agent's history filed under a folder inside the home
 * (personal chats' working folders) is renamed to the new path's name, the
 * same renames a lane gets, so those chats keep resuming. Once per home: a
 * marker in its cache folder records the pass. Project databases under the
 * home are repointed when each opens.
 *
 * DAEX-WINDOW: delete with the rest of this module.
 */
export function repointMovedHome(args: { legacyHome: string; currentHome: string; logger?: Logger | null }): {
  filesChanged: string[];
  historyMoved: number;
  trustCarried: number;
  problems: string[];
} | null {
  if (!isRealDirectory(args.currentHome) || isRealDirectory(args.legacyHome)) return null;
  const marker = path.join(args.currentHome, "cache", HOME_MARKER_FILE);
  if (fs.existsSync(marker)) return null;
  const pair: RepointPair = { from: spellingsOf(args.legacyHome), to: args.currentHome };
  const filesChanged: string[] = [];
  const problems: string[] = [];
  for (const file of homeJsonFiles(args.currentHome)) {
    try {
      if (rewriteJsonFile(file, [pair])) filesChanged.push(path.relative(args.currentHome, file));
    } catch (error) {
      problems.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const history = carryAgentHistory([pair], []);
  problems.push(...history.problems);
  // Done only when nothing failed that a later start could finish (a file
  // another process held, a rename that errored). A name that already existed
  // at the new location stays where it is and is not retried.
  const retryable = problems.filter((problem) => !problem.includes("already existed at the new location"));
  if (retryable.length === 0) {
    try {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), from: pair.from, to: pair.to }));
    } catch (error) {
      problems.push(`marker: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const historyMoved = history.moved;
  const trustCarried = history.trust;
  if (filesChanged.length || historyMoved || trustCarried || problems.length) {
    args.logger?.info?.("daex_dir.home_repointed", { filesChanged, historyMoved, trustCarried, problems });
  }
  return { filesChanged, historyMoved, trustCarried, problems };
}
