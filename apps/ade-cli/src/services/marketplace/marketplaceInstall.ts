import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { loadNodeSqlite, openReadOnlyDatabase } from "../../../../desktop/src/main/services/projects/readOnlySqlite";
import { accountRepoScopeKey } from "../../../../desktop/src/shared/accountSettingsScope";
import { bundledAgentSkillNamed } from "../../../../desktop/src/shared/agentSkillRoots";
import { canonicalGitOriginUrl } from "../../../../desktop/src/main/services/github/githubSshAlias";
import { readGitConfigOriginUrl } from "../../../../desktop/src/main/services/projects/recentProjectSummary";
import { adeHomeDir } from "../../../../desktop/src/main/services/skills/cursorAgentSkillShim";
import { pathKey } from "../../../../desktop/src/main/services/shared/pathCompare";
import { gitCommonDirOf, readGitDirPointer } from "../projects/projectRoots";
import { WORK_PATH_FILE } from "../../../../desktop/src/shared/workPaths";
import type { MarketplaceItemPreview } from "./marketplaceCatalog";
import type { MarketplaceSource } from "./marketplaceGit";

export type MarketplaceDestination = "library" | "all" | "project";
type InstalledRevision = {
  source: MarketplaceSource;
  commit: string;
  digest: string;
  path: string;
  id: string;
  type: string;
  name: string;
  directory: string;
  primaryFile: string;
};
export type MarketplaceInstallation = {
  key: string;
  scope: string;
  enabled: boolean;
  current: InstalledRevision;
  previous: InstalledRevision | null;
};

type PinRow = { key: string; scope: string; enabled: number; current: string; previous: string | null };

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function marketplaceInstallRoot(env?: NodeJS.ProcessEnv): string {
  return path.join(adeHomeDir(env), "marketplace");
}

function projectScope(start: string | null): string | null {
  if (!start) return null;
  let folder = path.resolve(start);
  for (;;) {
    const pointer = gitCommonDirOf(folder) ?? readGitDirPointer(folder);
    const gitDir = pointer && fs.statSync(path.join(pointer, "HEAD"), { throwIfNoEntry: false })?.isFile() ? pointer : null;
    if (gitDir) {
      const origin = accountRepoScopeKey(canonicalGitOriginUrl(readGitConfigOriginUrl(folder)));
      return origin ?? `local:${hash(pathKey(fs.realpathSync.native(gitDir)))}`;
    }
    const parent = path.dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

export function marketplaceInstallScope(destination: MarketplaceDestination, cwd: string | null): string {
  if (destination !== "project") return destination;
  const scope = projectScope(cwd);
  if (!scope) throw new Error("Choose a Git project for this marketplace installation.");
  return scope;
}

function readPin(row: PinRow): MarketplaceInstallation {
  return {
    key: row.key,
    scope: row.scope,
    enabled: row.enabled === 1,
    current: JSON.parse(row.current) as InstalledRevision,
    previous: row.previous ? JSON.parse(row.previous) as InstalledRevision : null,
  };
}

function openDb(root: string, readOnly: boolean): DatabaseSync | null {
  const file = path.join(root, "library.sqlite");
  if (readOnly && !fs.existsSync(file)) return null;
  if (!readOnly) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = readOnly ? openReadOnlyDatabase(file) : new (loadNodeSqlite().DatabaseSync)(file);
  try {
    db.exec("PRAGMA busy_timeout = 3000");
    if (!readOnly) db.exec(`CREATE TABLE IF NOT EXISTS pins (
      key TEXT NOT NULL, scope TEXT NOT NULL, enabled INTEGER NOT NULL,
      current TEXT NOT NULL, previous TEXT, PRIMARY KEY (key, scope)
    );
    CREATE TABLE IF NOT EXISTS install_reviews (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function lookup(db: DatabaseSync, key: string, scope: string): MarketplaceInstallation | null {
  const result = db.prepare("SELECT * FROM pins WHERE key = ? AND scope = ?").get(key, scope) as PinRow | undefined;
  return result ? readPin(result) : null;
}

function write(db: DatabaseSync, pin: MarketplaceInstallation): void {
  db.prepare("INSERT OR REPLACE INTO pins (key, scope, enabled, current, previous) VALUES (?, ?, ?, ?, ?)")
    .run(pin.key, pin.scope, Number(pin.enabled), JSON.stringify(pin.current), pin.previous ? JSON.stringify(pin.previous) : null);
}

function transaction<T>(root: string, work: (db: DatabaseSync) => T): T {
  const db = openDb(root, false)!;
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

export function marketplaceInstallations(root: string, cwd: string | null): MarketplaceInstallation[] {
  const db = openDb(root, true);
  if (!db) return [];
  try {
    const scope = projectScope(cwd);
    return (db.prepare("SELECT * FROM pins WHERE scope IN (?, ?, 'library') ORDER BY key, scope")
      .all(scope ?? "", "all") as PinRow[]).map(readPin);
  } finally {
    db.close();
  }
}

function effectivePins(root: string, cwd: string | null): Map<string, MarketplaceInstallation> {
  const result = new Map<string, MarketplaceInstallation>();
  if (!cwd || !fs.existsSync(path.join(root, "library.sqlite")) || !projectScope(cwd)) return result;
  for (const pin of marketplaceInstallations(root, cwd)) {
    if (pin.scope !== "library") result.set(pin.key, pin);
  }
  return result;
}

export function installedMarketplaceSkillRoots(root: string, cwd: string): string[] {
  const result: string[] = [];
  for (const { enabled, current } of effectivePins(root, cwd).values()) {
    if (enabled && current.type === "skill" && !bundledAgentSkillNamed(current.name)) result.push(path.join(root, "versions", current.directory));
  }
  return result;
}

/**
 * The enabled Marketplace Path folders for this machine and this project, each
 * the folder that holds `path.yml`. The Path definition loader reads them. A
 * project's own pin wins over one enabled for all projects when two installs
 * share a Path ID; otherwise the first by installation key wins.
 */
export function installedMarketplacePaths(root: string, projectRoot: string | null): Array<{ id: string; directory: string }> {
  const byId = new Map<string, { id: string; directory: string; project: boolean }>();
  for (const { enabled, current, scope } of effectivePins(root, projectRoot).values()) {
    if (!enabled || current.type !== "path") continue;
    const project = scope !== "all";
    const existing = byId.get(current.id);
    if (existing && (existing.project || !project)) continue;
    byId.set(current.id, { id: current.id, directory: path.join(root, "versions", current.directory), project });
  }
  return [...byId.values()].map(({ id, directory }) => ({ id, directory }));
}

export function readInstalledMarketplaceItem(root: string, cwd: string | null, key: string, scope?: string): { pin: MarketplaceInstallation; content: Buffer } {
  const pins = marketplaceInstallations(root, cwd);
  const pin = scope == null
    ? effectivePins(root, cwd).get(key) ?? pins.find((item) => item.key === key && item.scope === "library")
    : pins.find((item) => item.key === key && item.scope === scope);
  if (!pin?.enabled) throw new Error("This marketplace item is not installed and enabled here.");
  const { directory, primaryFile, type, name } = pin.current;
  const itemDir = path.join(root, "versions", directory);
  return { pin, content: fs.readFileSync(path.join(itemDir, type === "skill" ? name : "", primaryFile)) };
}

export function reviewMarketplaceInstall(args: {
  root: string;
  source: MarketplaceSource;
  commit: string;
  item: MarketplaceItemPreview;
  scope: string;
}) {
  const { root, source, commit, item, scope } = args;
  if (item.item.type === "skill" && bundledAgentSkillNamed(item.name)) throw new Error("This item uses a reserved DAEX skill name.");
  const key = hash([source.url, source.folder, item.item.id]);
  const db = openDb(root, true);
  let installed: MarketplaceInstallation | null = null;
  try {
    if (db) installed = lookup(db, key, scope);
  } finally {
    db?.close();
  }
  const fingerprint = hash([source, commit, item.item, item.digest, scope, installed]);
  return { key, source, commit, item, scope, installed, fingerprint };
}

type ReviewedInstall = ReturnType<typeof reviewMarketplaceInstall>;

export function issueMarketplaceReview(root: string, { fingerprint }: ReviewedInstall): string {
  const id = randomUUID();
  transaction(root, (db) => {
    db.prepare("DELETE FROM install_reviews WHERE expires_at <= ?").run(Date.now());
    db.prepare("INSERT INTO install_reviews (id, fingerprint, expires_at) VALUES (?, ?, ?)")
      .run(id, fingerprint, Date.now() + 15 * 60_000);
    db.exec("DELETE FROM install_reviews WHERE id IN (SELECT id FROM install_reviews ORDER BY expires_at DESC LIMIT -1 OFFSET 64)");
  });
  return id;
}

function validApproval(db: DatabaseSync, review: ReviewedInstall, approval: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM install_reviews WHERE id = ? AND fingerprint = ? AND expires_at > ?")
    .get(approval, review.fingerprint, Date.now()));
}

const VERSION_DIR = /^item-(?:(\d+)-)?[a-zA-Z0-9]{6}$/;

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function reclaimInterruptedInstalls(root: string, versions: string): void {
  const inactive: string[] = [];
  for (const entry of fs.readdirSync(versions, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = VERSION_DIR.exec(entry.name);
    if (!match) continue;
    const pid = match[1] ? Number(match[1]) : null;
    if (pid === null) {
      const stat = fs.statSync(path.join(versions, entry.name), { throwIfNoEntry: false });
      if (!stat || Date.now() - stat.mtimeMs < 15 * 60_000) continue;
    } else if (processIsRunning(pid)) {
      continue;
    }
    inactive.push(entry.name);
  }
  removeUnusedVersions(root, inactive);
}

function removeUnusedVersions(root: string, directories: (string | undefined)[]): void {
  if (directories.every((directory) => !directory)) return;
  try {
    transaction(root, (db) => {
      const reference = db.prepare(`SELECT 1 FROM pins
        WHERE json_extract(current, '$.directory') = ? OR json_extract(previous, '$.directory') = ? LIMIT 1`);
      for (const directory of directories) {
        if (!directory || !VERSION_DIR.test(directory) || reference.get(directory, directory)) continue;
        fs.rmSync(path.join(root, "versions", directory), { recursive: true, force: true });
      }
    });
  } catch {
    // A file held open by a skill reader may still be reclaimed later.
  }
}

export async function applyMarketplaceInstall(root: string, review: ReviewedInstall, contents: Map<string, Buffer>, approval: string) {
  if (review.source.privateGithub) throw new Error("Private marketplace content is available for inspection only.");
  const approvalError = "The install review expired, was used, or the item or destination changed. Review it again before applying it.";
  const readDb = openDb(root, true);
  try {
    if (!readDb || !validApproval(readDb, review, approval)) throw new Error(approvalError);
  } finally {
    readDb?.close();
  }
  const { key, source, commit, item, scope } = review;
  const versions = path.join(root, "versions");
  await fs.promises.mkdir(versions, { recursive: true, mode: 0o700 });
  reclaimInterruptedInstalls(root, versions);
  const staging = await fs.promises.mkdtemp(path.join(versions, `item-${process.pid}-`));
  const skill = item.item.type === "skill";
  const itemDir = skill ? path.join(staging, item.name) : staging;
  let retained = false;
  let replaced = false;
  try {
    for (const [relative, bytes] of contents) {
      const file = path.join(itemDir, relative);
      await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
    }
    const pin = transaction(root, (db) => {
      if (!validApproval(db, review, approval)) throw new Error(approvalError);
      const previous = lookup(db, key, scope);
      if (JSON.stringify(previous) !== JSON.stringify(review.installed)) {
        throw new Error("The installed revision changed. Review it again before applying an update.");
      }
      db.prepare("DELETE FROM install_reviews WHERE id = ?").run(approval);
      if (previous?.current.commit === commit && previous.current.digest === item.digest) return previous;
      const current: InstalledRevision = {
        source, commit, digest: item.digest, path: item.item.path, id: item.item.id, type: item.item.type, name: item.name,
        directory: path.basename(staging), primaryFile: skill ? "SKILL.md" : item.item.type === "path" ? WORK_PATH_FILE : path.posix.basename(item.item.path),
      };
      const next = { key, scope, enabled: previous?.enabled ?? true, current, previous: previous?.current ?? null };
      write(db, next);
      replaced = true;
      return next;
    });
    retained = replaced;
    if (replaced) removeUnusedVersions(root, [review.installed?.previous?.directory]);
    return pin;
  } finally {
    if (!retained) await fs.promises.rm(staging, { recursive: true, force: true });
  }
}

export function changeMarketplaceInstall(
  root: string, key: string, scope: string, operation: "enable" | "disable" | "rollback" | "uninstall",
  libraryVersion?: string, transfer?: { expectedVersion: string; publish: () => void },
): MarketplaceInstallation | null {
  if (!fs.existsSync(path.join(root, "library.sqlite"))) throw new Error("No marketplace items are installed.");
  const { result, unused } = transaction(root, (db) => {
    const ownPin = lookup(db, key, scope);
    if (transfer && ownPin?.current.directory !== transfer.expectedVersion) throw new Error("The installed revision changed. The original pin was kept.");
    const inherited = scope.startsWith("repo:") || scope.startsWith("local:") ? lookup(db, key, "all") : null;
    const library = operation === "enable" && scope !== "library" ? lookup(db, key, "library") : null;
    if (libraryVersion != null && (!library?.enabled || library.current.directory !== libraryVersion)) {
      throw new Error("The library revision changed. Refresh the library and choose it again.");
    }
    const existing = (libraryVersion != null ? library : null) ?? ownPin ?? inherited ?? library;
    if (!existing) throw new Error("No installation matches that key and destination.");
    if (operation === "uninstall") {
      if (!ownPin) throw new Error("This item is inherited from all projects. Disable it here to opt out.");
      db.prepare("DELETE FROM pins WHERE key = ? AND scope = ?").run(key, scope);
      transfer?.publish();
      return { result: null, unused: [ownPin.current.directory, ownPin.previous?.directory] };
    }
    if (operation === "rollback" && (!ownPin || !ownPin.previous)) throw new Error("There is no previous revision for this destination.");
    const replacesPin = libraryVersion != null && ownPin && ownPin.current.directory !== libraryVersion;
    const next = operation === "rollback" && ownPin?.previous
      ? { ...ownPin, current: ownPin.previous, previous: ownPin.current }
      : { ...existing, scope, enabled: operation === "enable", previous: replacesPin ? ownPin.current : ownPin?.previous ?? null };
    write(db, next);
    return { result: next, unused: replacesPin ? [ownPin.previous?.directory] : [] };
  });
  removeUnusedVersions(root, unused);
  return result;
}
