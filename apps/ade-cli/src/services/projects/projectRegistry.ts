import { canonicalGitOriginUrl, resolveCanonicalGitOrigin } from "../../../../desktop/src/main/services/github/githubSshAlias";
import { normalizeGitRemoteIdentity } from "../../../../desktop/src/shared/crossMachineHandoff";
import { sameRepositoryHere, sameRepositoryOnThisComputer, withMainFoldersHere } from "./accountProjectAliases";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  readGitOriginUrl as readGitConfigOriginForIdentity,
  readGitOriginUrlFromConfigOrGit,
  readGitOriginUrlWithoutGit,
} from "../../../../desktop/src/main/services/projects/recentProjectSummary";
import {
  resolveMachineAdeLayout,
  type MachineAdeLayout,
} from "./machineLayout";
import { accountRepoScopeKey } from "../../../../desktop/src/shared/accountSettingsScope";
import { codedError } from "../../../../desktop/src/shared/codedError";
import { markExpected } from "../../../../desktop/src/shared/expectedError";
import { isFsAccessRefusal } from "../../../../desktop/src/shared/fsAccessRefusal";
import { writeFileAtomic } from "../../../../desktop/src/main/services/state/durableFile";
import { findMoveInProgress, readMovedMarker, type MovedMarker } from "./projectMove/moveJournal";
import { statIdentity } from "./fileIdentity";
import { isAdeInstallHome, normalizeProjectRootPath, realpathIfExists } from "./projectRoots";
import { pathsEqual } from "../../../../desktop/src/main/services/shared/pathCompare";
import { ExclusiveFileLockTimeoutError, withExclusiveFileLockSync } from "../../lib/exclusiveFileLock";
import { forwardLogToSentry } from "../../../../desktop/src/shared/sentry/logBridge";
import {
  journalRegistryWrite,
  registryJournalPath,
  reportChangedProjectIds,
  reportDroppedRecords,
  type ChangedProjectId,
  type DroppedProjectRecord,
} from "./projectRegistryJournal";
import { assertDevTestMachineMayOpenProject } from "../sync/devTestMachine";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { currentProjectAdeDir, pathKeyAcrossDataFolderMove, resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";

export type ProjectId = string;

export type ProjectCatalogVisibility = "recent" | "system";

export type ProjectRegistrationSource =
  | "desktop"
  | "mobile"
  | "cli-explicit"
  | "runtime-auto"
  | "test";

export type ProjectRegistrationIntent = {
  catalogVisibility: ProjectCatalogVisibility;
  registrationSource: ProjectRegistrationSource;
};

export const SYSTEM_PROJECT_REGISTRATION: ProjectRegistrationIntent = {
  catalogVisibility: "system",
  registrationSource: "runtime-auto",
};

/**
 * The source a registration leaves on a record. An automatic registration
 * (an `ade` command run in the folder) keeps how a project the person opened
 * got its place, as the visibility stays "recent": the account project sync
 * reads it to tell an opened project from a found one. A test mark always
 * wins.
 */
function keptRegistrationSource(existing: ProjectRecord | null, registration: ProjectRegistrationIntent): ProjectRegistrationSource {
  if (registration.registrationSource === "test") return "test";
  if (existing?.catalogVisibility === "recent" && registration.catalogVisibility !== "recent") return existing.registrationSource;
  return registration.registrationSource;
}

export type ProjectRecord = {
  projectId: ProjectId;
  rootPath: string;
  displayName: string;
  addedAt: number;
  lastOpenedAt: number;
  gitOriginUrl: string | null;
  catalogVisibility: ProjectCatalogVisibility;
  registrationSource: ProjectRegistrationSource;
  /**
   * GitHub's numeric id of the repository at `gitOriginUrl`, once a machine
   * credential (or GitHub's public API) could read it. Written by the account
   * project sync (`accountProjectSync.ts`); absent until then. A cache: an
   * older ADE that rewrites this file drops it, and the sync reads it again.
   */
  githubRepoId?: number;
  /**
   * The account project (`ap_…`) this folder is a copy of, and the account it
   * belongs to. `projectId` stays the copy's own id. Shown only while that
   * account is signed in here (`projects.list`).
   */
  accountProjectId?: string;
  accountProjectUserId?: string;
  /**
   * The CTO of this folder's repository lives here, when the computer has more
   * than one folder of it (`botHostRouter.claimCtoFolder`). It moves with the
   * folder, and goes when the folder is pointed at another repository.
   */
  holdsCto?: true;
};

/** What the account project sync writes on one record; null clears a field. */
export type ProjectAccountLink = {
  projectId: ProjectId;
  githubRepoId?: number | null;
  accountProjectId?: string | null;
  accountProjectUserId?: string | null;
  holdsCto?: boolean;
  /**
   * The origin these links were worked out for (the record's origin as
   * `list()` gave it). Saved with them, so a checkout that moved to another
   * repository keeps its new links: `list()` drops links whose saved origin
   * names another repository.
   */
  gitOriginUrl?: string | null;
};

type ProjectAccountFields = Pick<ProjectRecord, "githubRepoId" | "accountProjectId" | "accountProjectUserId" | "holdsCto">;

/** The account fields of a stored record, kept only when they have the right shape. */
function accountLinkFields(record: {
  githubRepoId?: unknown;
  accountProjectId?: unknown;
  accountProjectUserId?: unknown;
  holdsCto?: unknown;
}): ProjectAccountFields {
  const fields: ProjectAccountFields = {};
  if (record.holdsCto === true) fields.holdsCto = true;
  if (typeof record.githubRepoId === "number" && Number.isSafeInteger(record.githubRepoId) && record.githubRepoId > 0) {
    fields.githubRepoId = record.githubRepoId;
  }
  if (
    typeof record.accountProjectId === "string" && /^ap_[0-9a-f]{32}$/.test(record.accountProjectId)
    && typeof record.accountProjectUserId === "string" && record.accountProjectUserId.trim()
  ) {
    fields.accountProjectId = record.accountProjectId;
    fields.accountProjectUserId = record.accountProjectUserId.trim();
  }
  return fields;
}

/** The account fields of `existing`, carried onto a record that is built again. */
function carriedAccountLinks(existing: ProjectRecord | null | undefined): ProjectAccountFields {
  return existing ? accountLinkFields(existing) : {};
}

/** A database file's device and inode, as decimal strings. A move keeps both. */
export type ProjectDatabaseIdentity = { dev: string; ino: string };

type ProjectRegistryFile = {
  version: 2;
  projects: ProjectRecord[];
};

type ProjectRegistryOptions = {
  /** Desktop recents used only while upgrading a legacy v1 registry. */
  legacyRecentProjectRoots?: Iterable<string>;
};

function normalizeRoot(rootPath: string): string {
  return normalizeProjectRootPath(rootPath);
}

function isSamePath(left: string, right: string): boolean {
  return normalizeRoot(left) === normalizeRoot(right);
}

export function isDisallowedProjectRoot(
  rootPath: string,
  homeDir = os.homedir(),
  ownAdeDir?: string,
): boolean {
  const normalized = normalizeRoot(rootPath);
  if (homeDir && isSamePath(normalized, homeDir)) return true;
  if (normalized === path.parse(normalized).root) return true;
  return isAdeInstallHome(normalized, ownAdeDir);
}

export function deriveProjectId(rootPath: string): ProjectId {
  const normalized = normalizeRoot(rootPath);
  // Hashed under the pre-rename folder names, so a project under a moved
  // folder (`~/.ade/personal-chats/...` → `~/.daex/...`, a project inside
  // another one's `.ade`) keeps its id and its data.
  const digest = createHash("sha256")
    .update(pathKeyAcrossDataFolderMove(normalized))
    .digest("hex")
    .slice(0, 24);
  return `project_${digest}`;
}

function readGitOriginUrl(rootPath: string): string | null {
  // The identity form: an SSH alias of GitHub becomes `github.com`.
  return canonicalGitOriginUrl(readGitOriginUrlFromConfigOrGit(rootPath));
}

function ensureProjectAdeDir(rootPath: string): void {
  try {
    fs.mkdirSync(resolveProjectAdeDir(rootPath), { recursive: true });
  } catch (error) {
    if (!isFsAccessRefusal(error)) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    // A folder this account cannot write (owned by another user, read-only
    // media): the machine's setup, not a defect, and the user can fix it.
    throw markExpected(
      new Error(
        `${BRAND.NAME} can't create its data folder in ${rootPath}: this account can't write there (${code}). Give your user write access to the project folder, or open a copy of the project you own.`,
        { cause: error },
      ),
      "environment",
    );
  }
}

/**
 * How long a parsed registry may be reused while `projects.json` is unchanged.
 * Each read normalizes every root (realpath, stat, linked-worktree checks), and
 * hot paths call `get` once per project, so an uncached read is O(projects²)
 * synchronous filesystem work on the brain's event loop. The window bounds how
 * stale a root's normalization can get when the disk under it changes.
 */
const REGISTRY_READ_CACHE_MS = 5_000;

function cloneRegistryFile(file: ProjectRegistryFile): ProjectRegistryFile {
  return { version: 2, projects: file.projects.map((project) => ({ ...project })) };
}

function emptyFile(): ProjectRegistryFile {
  return { version: 2, projects: [] };
}

function isProjectRegistrationSource(
  value: unknown,
): value is ProjectRegistrationSource {
  return (
    value === "desktop" ||
    value === "mobile" ||
    value === "cli-explicit" ||
    value === "runtime-auto" ||
    value === "test"
  );
}

function isExistingGitRoot(rootPath: string): boolean {
  try {
    return (
      fs.statSync(rootPath).isDirectory() && fs.existsSync(path.join(rootPath, ".git"))
    );
  } catch {
    return false;
  }
}

function coerceRecord(
  value: unknown,
  registration: ProjectRegistrationIntent,
  ownAdeDir?: string,
): ProjectRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rootPath =
    typeof record.rootPath === "string" ? normalizeRoot(record.rootPath) : "";
  if (!rootPath) return null;
  if (isDisallowedProjectRoot(rootPath, os.homedir(), ownAdeDir)) return null;
  const projectId = deriveProjectId(rootPath);
  const now = Date.now();
  return {
    projectId,
    rootPath,
    displayName:
      typeof record.displayName === "string" && record.displayName.trim()
        ? record.displayName.trim()
        : path.basename(rootPath),
    addedAt:
      typeof record.addedAt === "number" && Number.isFinite(record.addedAt)
        ? record.addedAt
        : now,
    lastOpenedAt:
      typeof record.lastOpenedAt === "number" &&
      Number.isFinite(record.lastOpenedAt)
        ? record.lastOpenedAt
        : now,
    gitOriginUrl:
      typeof record.gitOriginUrl === "string" && record.gitOriginUrl.trim()
        ? record.gitOriginUrl.trim()
        : null,
    catalogVisibility: registration.catalogVisibility,
    registrationSource: registration.registrationSource,
    ...accountLinkFields(record),
  };
}

/** How long a checkout's config-file origin stands before the file is read again. */
const FILE_ORIGIN_RECHECK_MS = 5_000;
/** How often registration may start git for a checkout whose config file can't settle its origin. */
const GIT_ORIGIN_RECHECK_MS = 10 * 60_000;
const ORIGIN_CACHE_LIMIT = 1_000;
const fileOriginChecks = new Map<string, { at: number; url: string | undefined }>();
const gitOriginCheckedAt = new Map<string, number>();

/**
 * The origin the checkout's own config file settles, in identity form; undefined
 * when only git can answer (an `[include]`, per-worktree config, a quoted value)
 * or the file names none. A file read, kept a few seconds; never a process.
 */
function selfContainedOrigin(rootPath: string): string | undefined {
  const now = Date.now();
  const cached = fileOriginChecks.get(rootPath);
  if (cached && now - cached.at < FILE_ORIGIN_RECHECK_MS) return cached.url;
  // An SSH alias host ssh has not resolved yet waits for no process here: it
  // reads as unsettled (the saved origin stands) while a background lookup
  // answers for the next read.
  const raw = readGitOriginUrlWithoutGit(rootPath);
  const canonical = raw ? resolveCanonicalGitOrigin(raw, { lookup: "cached" }) : null;
  const url = canonical && !canonical.lookupFailed ? canonical.url ?? undefined : undefined;
  if (fileOriginChecks.size >= ORIGIN_CACHE_LIMIT) fileOriginChecks.clear();
  fileOriginChecks.set(rootPath, { at: now, url });
  return url;
}

/**
 * The origin to save when a checkout registers: the config file's when it
 * settles it, else git's (which reads includes and per-worktree config), else
 * the one already saved. git blocks the brain's loop, so it runs at most once
 * per checkout every few minutes when an origin is already saved.
 */
function currentOriginForSave(rootPath: string, saved: string | null): string | null {
  const fromFile = selfContainedOrigin(rootPath);
  if (fromFile) return fromFile;
  const now = Date.now();
  const lastGitRead = gitOriginCheckedAt.get(rootPath);
  // No fresh answer: null, so the write keeps whatever the file holds when it
  // takes the lock. Returning the origin read before the lock could put back
  // an older one another registration had just replaced.
  if (saved && lastGitRead != null && now - lastGitRead < GIT_ORIGIN_RECHECK_MS) return null;
  if (gitOriginCheckedAt.size >= ORIGIN_CACHE_LIMIT) gitOriginCheckedAt.clear();
  gitOriginCheckedAt.set(rootPath, now);
  return readGitOriginUrl(rootPath);
}

/**
 * Whether a record's account links (account project, GitHub repository id)
 * still name the repository at `nextOrigin`. Its origin changed to another
 * address of the same repository (a rename, which keeps GitHub's id) when
 * the signed-in account's list joins the two addresses; to another
 * repository otherwise, and the links go: account sync links the record
 * again from its new origin.
 */
function accountLinksStillApply(record: ProjectRecord, nextOrigin: string | null): boolean {
  const before = normalizeGitRemoteIdentity(record.gitOriginUrl);
  const after = normalizeGitRemoteIdentity(nextOrigin);
  if (!before || !after || before === after) return true;
  return sameRepositoryOnThisComputer(before, after, record.accountProjectUserId ?? null);
}

/** The record's account links when they still apply to `nextOrigin`, else none. */
function accountLinksFor(record: ProjectRecord | null | undefined, nextOrigin: string | null): ProjectAccountFields {
  return record && accountLinksStillApply(record, nextOrigin) ? carriedAccountLinks(record) : {};
}

/**
 * A record with its origin in identity form, as current as a read without git
 * can make it. Every other machine learns the repository from this list, and an
 * origin changes after it was saved: a repository renamed on GitHub (arul28/ADE
 * became arul28/DAEX) gets its new address in the config.
 *
 * - The config file settles the origin alone: that one, as it is now.
 * - Only git can settle it (includes, per-worktree config): the saved origin,
 *   which registration keeps current through git (`currentOriginForSave`). A
 *   file read that skips what git would read could name another repository.
 * - Nothing saved: the config file's origin, as before.
 *
 * `readFolder: false` (a folder the brain refuses to open) reads no file.
 */
function withCanonicalOrigin(record: ProjectRecord, options: { readFolder?: boolean } = {}): ProjectRecord {
  const readFolder = options.readFolder !== false;
  const saved = record.gitOriginUrl ? canonicalGitOriginUrl(record.gitOriginUrl) : null;
  const gitOriginUrl = (readFolder ? selfContainedOrigin(record.rootPath) : undefined)
    ?? saved
    ?? (readFolder ? readGitConfigOriginForIdentity(record.rootPath) : null);
  if (gitOriginUrl === record.gitOriginUrl) return record;
  // Another repository now (not a rename): its old account links would send
  // work meant for the old repository here, so they are left out.
  if (accountLinksStillApply(record, gitOriginUrl)) return { ...record, gitOriginUrl };
  const { githubRepoId: _repoId, accountProjectId: _projectId, accountProjectUserId: _userId, holdsCto: _holdsCto, ...unlinked } = record;
  return { ...unlinked, gitOriginUrl };
}

export class ProjectRegistry {
  private readonly layout: MachineAdeLayout;
  private readonly legacyRecentProjectRoots: Set<string>;
  /** `raw` is the file's text, normalized again without another read while `identity` holds. */
  private readCache: { identity: string; at: number; raw: string | null; file: ProjectRegistryFile } | null = null;
  /** Projects whose folder `list()` must not read (refused as too slow to open). */
  private folderReadSkip: (projectId: ProjectId, rootPath: string) => boolean = () => false;

  constructor(
    layout: MachineAdeLayout = resolveMachineAdeLayout(),
    options: ProjectRegistryOptions = {},
  ) {
    this.layout = layout;
    this.legacyRecentProjectRoots = new Set(
      [...(options.legacyRecentProjectRoots ?? [])]
        .map((rootPath) => {
          try {
            return normalizeRoot(rootPath);
          } catch {
            return "";
          }
        })
        .filter(Boolean),
    );
  }

  get path(): string {
    return this.layout.projectsPath;
  }

  list(): ProjectRecord[] {
    // Each record reads its origin from the project's git config (mtime-cached);
    // a refused project's folder is not read, and keeps its saved origin.
    return this.read().projects.map((record) =>
      withCanonicalOrigin(record, { readFolder: !this.folderReadSkip(record.projectId, record.rootPath) }));
  }

  /**
   * Name the projects whose folder `list()` must not read: the brain's open
   * refusals (`projectOpenStrikes.ts`), since `list()` runs on its thread.
   */
  setFolderReadSkip(skip: (projectId: ProjectId, rootPath: string) => boolean): void {
    this.folderReadSkip = skip;
  }

  listRecent(): ProjectRecord[] {
    return this.list().filter(
      (record) => record.catalogVisibility === "recent",
    );
  }

  get(projectId: ProjectId): ProjectRecord | null {
    return this.list().find((record) => record.projectId === projectId) ?? null;
  }

  findByRootPath(rootPath: string): ProjectRecord | null {
    const normalized = normalizeRoot(rootPath);
    return this.list().find((record) => record.rootPath === normalized) ?? null;
  }

  /**
   * The record registered at exactly `rootPath`, compared the way the OS
   * compares paths. Unlike `findByRootPath` it does not fold a lane worktree
   * into its project: a peer naming a root means that root.
   */
  findAtRootPath(rootPath: string): ProjectRecord | null {
    return this.findAtRootPaths([rootPath]).get(rootPath) ?? null;
  }

  /** `findAtRootPath` for several roots, from one read of the list. */
  findAtRootPaths(rootPaths: readonly string[]): Map<string, ProjectRecord | null> {
    const records = this.list();
    const found = new Map<string, ProjectRecord | null>();
    for (const rootPath of rootPaths) {
      // The registered root as given first: `realpath` reads the folder, which on
      // a hung or slow mount blocks this thread.
      const given = path.resolve(rootPath);
      const exact = records.find((record) => pathsEqual(record.rootPath, given));
      if (exact) {
        found.set(rootPath, exact);
        continue;
      }
      // Registered roots are real paths (`normalizeRoot`); a peer's may go
      // through a symlink (`/tmp` → `/private/tmp`).
      const resolved = realpathIfExists(given);
      found.set(rootPath, records.find((record) => pathsEqual(record.rootPath, resolved)) ?? null);
    }
    return found;
  }

  add(
    rootPath: string,
    registration: ProjectRegistrationIntent = SYSTEM_PROJECT_REGISTRATION,
  ): ProjectRecord {
    const normalized = normalizeRoot(rootPath);
    if (isDisallowedProjectRoot(normalized, os.homedir(), this.layout.adeDir)) {
      throw new Error(
        `Refusing to register the user home directory or filesystem root as a ${BRAND.NAME} project. Choose a project folder.`,
      );
    }
    assertDevTestMachineMayOpenProject(normalized, this.layout.adeDir);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(normalized);
    } catch (error) {
      // A recent project whose folder was moved or deleted since.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`Project folder not found: ${normalized}. It may have been moved or deleted.`);
      }
      throw error;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Project root is not a directory: ${normalized}`);
    }

    assertProjectNotMovedAway(normalized);
    const projectId = deriveProjectId(normalized);
    const matches = (record: ProjectRecord) =>
      record.projectId === projectId || record.rootPath === normalized;
    // Checked before `.ade` is created below, which would hide missing data.
    const known = this.read().projects.find(matches) ?? null;
    this.assertProjectDataAvailable(known);
    ensureProjectAdeDir(normalized);
    this.recordDatabaseIfPresent(projectId, normalized);
    // Outside the lock: it can start git, which can take seconds. The folder's
    // origin replaces the saved one, so the file follows a changed origin.
    const gitOriginUrl = currentOriginForSave(normalized, known?.gitOriginUrl ?? null);
    return withCanonicalOrigin(this.mutate("add", { projectId, rootPath: normalized }, (file) => {
      const now = Date.now();
      const existingIndex = file.projects.findIndex(matches);
      const existing = existingIndex >= 0 ? file.projects[existingIndex] : null;
      const next: ProjectRecord = {
        projectId,
        rootPath: normalized,
        displayName: existing?.displayName ?? path.basename(normalized),
        addedAt: existing?.addedAt ?? now,
        lastOpenedAt: now,
        gitOriginUrl: gitOriginUrl ?? existing?.gitOriginUrl ?? null,
        catalogVisibility:
          existing?.catalogVisibility === "recent" ||
          registration.catalogVisibility === "recent"
            ? "recent"
            : "system",
        registrationSource: keptRegistrationSource(existing, registration),
        ...accountLinksFor(existing, gitOriginUrl ?? existing?.gitOriginUrl ?? null),
      };
      if (existingIndex >= 0) {
        file.projects[existingIndex] = next;
      } else {
        file.projects.push(next);
      }
      return { file, result: next };
    }));
  }

  setCatalogVisibilityByRootPath(
    rootPath: string,
    catalogVisibility: ProjectCatalogVisibility,
    registrationSource: ProjectRegistrationSource,
  ): ProjectRecord | null {
    const normalized = normalizeRoot(rootPath);
    const current = this.read().projects.find((record) => record.rootPath === normalized);
    if (!current) return null;
    if (
      current.catalogVisibility === catalogVisibility &&
      current.registrationSource === registrationSource
    ) {
      return withCanonicalOrigin(current);
    }
    const updated = this.mutate("set_visibility", { rootPath: normalized, catalogVisibility }, (file) => {
      const index = file.projects.findIndex((record) => record.rootPath === normalized);
      if (index < 0) return { file: null, result: null };
      const next: ProjectRecord = {
        ...file.projects[index]!,
        catalogVisibility,
        registrationSource,
      };
      file.projects[index] = next;
      return { file, result: next };
    });
    return updated ? withCanonicalOrigin(updated) : null;
  }

  /**
   * Write the account project sync's findings on many records in one locked
   * write. A record that is gone (removed or moved since the sync read the
   * list) is skipped. Writes nothing when nothing changes. Returns how many
   * records changed.
   */
  setAccountLinks(links: ProjectAccountLink[]): number {
    if (links.length === 0) return 0;
    const current = new Map(this.read().projects.map((record) => [record.projectId, record]));
    const differs = (record: ProjectRecord | undefined, link: ProjectAccountLink) => record !== undefined && (
      (link.githubRepoId !== undefined && (record.githubRepoId ?? null) !== link.githubRepoId)
      || (link.accountProjectId !== undefined && (record.accountProjectId ?? null) !== link.accountProjectId)
      || (link.accountProjectUserId !== undefined && (record.accountProjectUserId ?? null) !== link.accountProjectUserId)
      || (link.holdsCto !== undefined && (record.holdsCto === true) !== link.holdsCto)
      || (link.gitOriginUrl != null && record.gitOriginUrl !== link.gitOriginUrl)
    );
    if (!links.some((link) => differs(current.get(link.projectId), link))) return 0;
    return this.mutate("set_account_links", { count: links.length }, (file) => {
      let changed = 0;
      for (const link of links) {
        const index = file.projects.findIndex((record) => record.projectId === link.projectId);
        const record = index >= 0 ? file.projects[index] : undefined;
        if (!record || !differs(record, link)) continue;
        // Links worked out for an origin this checkout no longer has (a
        // registration saved a newer one after the sync read the list) are
        // skipped, not written over it: the next sync links it from the
        // origin it has now.
        if (link.gitOriginUrl != null) {
          // A folder the brain refuses to open (a hung drive) is not read here either.
          const now = normalizeGitRemoteIdentity(withCanonicalOrigin(record, { readFolder: !this.folderReadSkip(record.projectId, record.rootPath) }).gitOriginUrl);
          if (now && now !== normalizeGitRemoteIdentity(link.gitOriginUrl)) continue;
        }
        const next: ProjectRecord = { ...record };
        if (link.githubRepoId !== undefined) {
          if (link.githubRepoId === null) delete next.githubRepoId;
          else next.githubRepoId = link.githubRepoId;
        }
        if (link.accountProjectId !== undefined) {
          if (link.accountProjectId === null) delete next.accountProjectId;
          else next.accountProjectId = link.accountProjectId;
        }
        if (link.accountProjectUserId !== undefined) {
          if (link.accountProjectUserId === null) delete next.accountProjectUserId;
          else next.accountProjectUserId = link.accountProjectUserId;
        }
        if (link.holdsCto !== undefined) {
          if (link.holdsCto) next.holdsCto = true;
          else delete next.holdsCto;
        }
        if (link.gitOriginUrl != null) next.gitOriginUrl = link.gitOriginUrl;
        file.projects[index] = { ...next, ...accountLinkFields(next) };
        changed += 1;
      }
      return { file: changed > 0 ? file : null, result: changed };
    });
  }

  /**
   * The name ADE shows for a project, chosen by a person. The folder, the
   * project id and its lanes stay as they are. Null when the project is not
   * registered. `displayName` must already be normalized (trimmed, bounded).
   */
  setDisplayName(projectId: ProjectId, displayName: string): ProjectRecord | null {
    const updated = this.mutate("set_display_name", { projectId }, (file) => {
      const index = file.projects.findIndex((record) => record.projectId === projectId);
      if (index < 0) return { file: null, result: null };
      const current = file.projects[index]!;
      if (current.displayName === displayName) return { file: null, result: current };
      const next: ProjectRecord = { ...current, displayName };
      file.projects[index] = next;
      return { file, result: next };
    });
    return updated ? withCanonicalOrigin(updated) : null;
  }

  remove(projectId: ProjectId): boolean {
    const removed = this.mutate("remove", { projectId }, (file) => {
      const projects = file.projects.filter((record) => record.projectId !== projectId);
      if (projects.length === file.projects.length) return { file: null, result: false };
      return { file: { ...file, projects }, result: true };
    });
    if (removed) this.forgetDatabaseIdentity(projectId);
    return removed;
  }

  touch(projectId: ProjectId): ProjectRecord {
    const next = this.mutate("touch", { projectId }, (file) => {
      const index = file.projects.findIndex((record) => record.projectId === projectId);
      if (index < 0) throw new Error(`Unknown projectId: ${projectId}`);
      const touched: ProjectRecord = { ...file.projects[index]!, lastOpenedAt: Date.now() };
      file.projects[index] = touched;
      return { file, result: touched };
    });
    this.recordDatabaseIfPresent(projectId, next.rootPath);
    return withCanonicalOrigin(next);
  }

  /**
   * The identity (device and inode) of the database this machine opened for
   * the project; its presence means the project had data here. One file per
   * project beside the registry, not a field in projects.json: an older ADE
   * that rewrites projects.json drops fields it doesn't know, and with it the
   * protection against silently creating a replacement.
   */
  private databaseIdentityPath(projectId: ProjectId): string {
    return path.join(this.layout.adeDir, "project-data", `${projectId}.json`);
  }

  /**
   * Records the database file's identity. Moving a folder to the Trash keeps
   * it, so recovery can tell this project's trashed `.ade` from any other —
   * even before the database has a project row.
   */
  private recordDatabaseIfPresent(projectId: ProjectId, rootPath: string): void {
    let stat: fs.BigIntStats;
    try {
      stat = fs.statSync(path.join(resolveProjectAdeDir(rootPath), "ade.db"), { bigint: true });
    } catch {
      return;
    }
    const identity: ProjectDatabaseIdentity = { dev: stat.dev.toString(), ino: stat.ino.toString() };
    const known = this.readDatabaseIdentity(projectId);
    if (known?.dev === identity.dev && known.ino === identity.ino) return;
    const identityPath = this.databaseIdentityPath(projectId);
    fs.mkdirSync(path.dirname(identityPath), { recursive: true });
    fs.writeFileSync(identityPath, JSON.stringify(identity));
  }

  /** The device and inode of the database this machine last opened for the project. */
  readDatabaseIdentity(projectId: ProjectId): ProjectDatabaseIdentity | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.databaseIdentityPath(projectId), "utf8")) as { dev?: unknown; ino?: unknown };
      return typeof parsed.dev === "string" && typeof parsed.ino === "string" ? { dev: parsed.dev, ino: parsed.ino } : null;
    } catch {
      return null;
    }
  }

  /**
   * Forget that the database existed, so the next open creates a new one.
   * Only for an explicit "start fresh" or removing the project from ADE.
   */
  forgetDatabaseIdentity(projectId: ProjectId): void {
    fs.rmSync(this.databaseIdentityPath(projectId), { force: true });
  }

  /**
   * A project moved to a new folder. Its id is a hash of its path, so the
   * record is re-keyed; the old id is kept as an alias (in its own file, for
   * the same reason as the identity files) so links made before the move
   * still find the project. The database identity moves with it.
   */
  relocate(oldRoots: string[], newRoot: string): ProjectRecord {
    // The old folder is gone by now, so it can't be resolved to its real
    // path: match every spelling the caller knew (`/tmp` and `/private/tmp`).
    const oldCandidates = oldRoots.map((root) => path.resolve(root));
    const newNormalized = normalizeRoot(newRoot);
    const newId = deriveProjectId(newNormalized);
    const oldCandidateIds = oldCandidates.map((root) => deriveProjectId(root));
    const isOld = (record: ProjectRecord) =>
      oldCandidates.some((root) => pathsEqual(root, record.rootPath)) || oldCandidateIds.includes(record.projectId);
    // Outside the lock: it can start git, which can take seconds. The new
    // folder's origin first, as in `add`.
    const knownOrigin = currentOriginForSave(newNormalized, this.read().projects.find(isOld)?.gitOriginUrl ?? null);
    const { next, oldId } = this.mutate("relocate", { projectId: newId, rootPath: newNormalized }, (file) => {
      const index = file.projects.findIndex(isOld);
      const existing = index >= 0 ? file.projects[index]! : null;
      const relocated: ProjectRecord = {
        projectId: newId,
        rootPath: newNormalized,
        // A name that was just the folder's follows the folder (a rename);
        // a name the person chose stays.
        displayName: existing && !pathsEqual(existing.displayName, path.basename(existing.rootPath))
          ? existing.displayName
          : path.basename(newNormalized),
        addedAt: existing?.addedAt ?? Date.now(),
        lastOpenedAt: Date.now(),
        gitOriginUrl: knownOrigin ?? existing?.gitOriginUrl ?? null,
        catalogVisibility: existing?.catalogVisibility ?? "recent",
        registrationSource: existing?.registrationSource ?? "desktop",
        // Same repository, same account project: only the copy id changes.
        ...accountLinksFor(existing, knownOrigin ?? existing?.gitOriginUrl ?? null),
      };
      const projects = file.projects.filter(
        (record, i) => i !== index && record.projectId !== newId,
      );
      projects.splice(index >= 0 ? Math.min(index, projects.length) : projects.length, 0, relocated);
      return {
        file: { ...file, projects },
        result: { next: relocated, oldId: existing?.projectId ?? oldCandidateIds[0]! },
      };
    });
    this.forgetDatabaseIdentity(oldId);
    this.recordDatabaseIfPresent(newId, newNormalized);
    this.updateAliases((aliases) => {
      for (const [from, to] of Object.entries(aliases)) {
        if (to === oldId) aliases[from] = newId;
      }
      aliases[oldId] = newId;
      delete aliases[newId];
      return true;
    });
    return withCanonicalOrigin(next);
  }

  /** The current id of a project that was moved, given an id it had before. */
  resolveMovedProjectId(projectId: ProjectId): ProjectId | null {
    return this.readAliases()[projectId] ?? null;
  }

  /** The project with this id, or, for an id it had before a move, under its current id. */
  getFollowingMoves(projectId: ProjectId): ProjectRecord | null {
    const record = this.get(projectId);
    if (record) return record;
    const moved = this.resolveMovedProjectId(projectId);
    return moved ? this.get(moved) : null;
  }

  /**
   * The one registered project whose origin is the repository `ref` names
   * (`github.com/owner/repo`, the account's key for a project). A window that
   * knows a project only from the account, such as a saved ADE Cloud chat,
   * sends that key before it learns this machine's own id. Null when no
   * project or more than one project matches: never a guess between two
   * checkouts of one repository.
   */
  resolveRepositoryProjectId(ref: ProjectId): ProjectId | null {
    const matches = this.repositoryCheckouts(ref);
    return matches?.length === 1 ? matches[0]!.projectId : null;
  }

  /**
   * The registered checkouts of the repository `ref` names, or null when
   * `ref` is not a repository key (or is also a project id here). A renamed
   * repository answers to all its addresses, and when one of its folders is
   * this computer's main one, that folder is the answer.
   */
  repositoryCheckouts(ref: ProjectId): ProjectRecord[] | null {
    const repoKey = accountRepoScopeKey(ref);
    if (!repoKey) return null;
    const records = this.list();
    if (records.some((record) => record.projectId === ref)) return null;
    const checkouts = records.filter((record) => sameRepositoryHere(accountRepoScopeKey(record.gitOriginUrl), repoKey));
    const main = withMainFoldersHere(checkouts).find((record) => record.isMain);
    return main ? checkouts.filter((record) => record.projectId === main.projectId) : checkouts;
  }

  /**
   * Change `project-aliases.json` under the list's lock. A move and a read
   * that finds a changed id can both rewrite it, and without the lock one
   * erases the other's alias. `change` returns whether it changed anything.
   */
  private updateAliases(change: (aliases: Record<ProjectId, ProjectId>) => boolean): void {
    this.withRegistryLock("aliases", () => {
      const aliases = this.readAliases();
      if (!change(aliases)) return;
      fs.mkdirSync(path.dirname(this.aliasesPath()), { recursive: true });
      writeFileAtomic(this.aliasesPath(), `${JSON.stringify(aliases, null, 2)}\n`);
    });
  }

  private aliasesPath(): string {
    return path.join(this.layout.adeDir, "project-aliases.json");
  }

  private readAliases(): Record<ProjectId, ProjectId> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.aliasesPath(), "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } catch {
      return {};
    }
  }

  /** Called after a successful open; a no-op until the database file exists. */
  recordDatabaseIdentity(projectId: ProjectId): void {
    const record = this.get(projectId);
    if (record) this.recordDatabaseIfPresent(projectId, record.rootPath);
  }

  /**
   * Whether a registered project's ADE data is gone: its whole `.ade` folder
   * (registering a project creates one, so even a record from before identity
   * files existed had it), or a database this machine recorded opening. A
   * project folder that is itself gone counts too: opening it would recreate
   * the folder with empty data.
   */
  isProjectDataMissing(record: ProjectRecord | null): boolean {
    if (!record) return false;
    const adeDir = currentProjectAdeDir(record.rootPath);
    return !fs.existsSync(adeDir)
      || (fs.existsSync(this.databaseIdentityPath(record.projectId)) && !fs.existsSync(path.join(adeDir, "ade.db")));
  }

  /**
   * Why a project whose data is missing cannot open, in the words every surface
   * uses: its folder is gone, or only its `.ade` data is. `commandHints` adds
   * the command-line way to start fresh, for a person at a terminal.
   */
  projectDataMissingMessage(record: ProjectRecord, options: { commandHints: boolean }): string {
    const adeDir = currentProjectAdeDir(record.rootPath);
    if (!fs.existsSync(record.rootPath)) {
      return `The project folder ${record.rootPath} isn't there. Plug its drive in or move it back; ${BRAND.NAME} has not created a replacement.`;
    }
    const restore = `${BRAND.NAME}'s data for this project is missing from ${adeDir}. Open the project in the ${BRAND.NAME} app to restore it or start fresh`;
    return options.commandHints
      ? `${restore}, or put the data folder back from the Trash. To start fresh from the command line instead, run \`daex projects remove ${record.projectId}\` and then \`daex projects add ${JSON.stringify(record.rootPath)}\`. ${BRAND.NAME} has not created a replacement.`
      : `${restore}.`;
  }

  /** Check before creating directories or opening SQLite on any local entry point. */
  assertProjectDataAvailable(record: ProjectRecord | null): void {
    if (!record || !this.isProjectDataMissing(record)) return;
    // The person's own folder or `.ade` went missing (deleted, moved, a drive
    // unplugged): the message says how to restore it, and the open flow shows
    // the restore screen. An answer, not an ADE fault, wherever it is logged.
    throw markExpected(
      codedError(this.projectDataMissingMessage(record, { commandHints: true }), "project_data_missing"),
      "environment",
    );
  }

  private read(): ProjectRegistryFile {
    // Other processes (CLI, a second brain) rewrite this file by rename, so the
    // inode changes on every write; size and mtime cover in-place edits.
    let identity: string;
    try {
      const stat = fs.statSync(this.layout.projectsPath);
      identity = statIdentity(stat);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.readCache = null;
        return emptyFile();
      }
      throw error;
    }
    const now = Date.now();
    const cached = this.readCache?.identity === identity ? this.readCache : null;
    if (cached && now - cached.at < REGISTRY_READ_CACHE_MS) {
      return cloneRegistryFile(cached.file);
    }
    // An unchanged file holds the same text, so only the roots are normalized
    // again. Reading it again on the event loop held a Windows brain 2.7 s
    // while its disk stalled (2026-11-04).
    const read = this.readUncached(cached?.raw ?? undefined);
    this.readCache = { identity, at: now, raw: read.raw, file: cloneRegistryFile(read.file) };
    return read.file;
  }

  /** `raw` is null after a legacy upgrade (the file was rewritten, so its text is not the one parsed) or a missing file. */
  private readUncached(raw?: string): { raw: string | null; file: ProjectRegistryFile } {
    const read = this.readFromDisk(raw);
    this.noteReadFindings(read);
    if (read.isLegacy) return { raw: null, file: this.mutate("migrate_v1", {}, (fresh) => ({ file: fresh, result: fresh })) };
    return { raw: read.raw, file: read.file };
  }

  /**
   * Parse `projects.json`. A record's id is not trusted from the file: it is
   * the hash of the folder as this machine resolves it now. `changedIds`
   * lists records whose stored id differs from that, and `dropped` the ones
   * this read could not keep; `noteReadFindings` reports both.
   */
  private readFromDisk(knownRaw?: string): {
    /** Null when the file was missing. */
    raw: string | null;
    file: ProjectRegistryFile;
    isLegacy: boolean;
    changedIds: ChangedProjectId[];
    dropped: DroppedProjectRecord[];
  } {
    const changedIds: ChangedProjectId[] = [];
    const dropped: DroppedProjectRecord[] = [];
    let raw: string;
    if (knownRaw !== undefined) {
      raw = knownRaw;
    } else {
      try {
        raw = fs.readFileSync(this.layout.projectsPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { raw: null, file: emptyFile(), isLegacy: false, changedIds, dropped };
        throw error;
      }
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { raw, file: emptyFile(), isLegacy: false, changedIds, dropped };
    }
    const rawFile = parsed as { version?: unknown; projects?: unknown };
    const isLegacy = rawFile.version === 1;
    if (!isLegacy && rawFile.version !== 2) {
      throw new Error(
        `Unsupported project registry version: ${String(rawFile.version)}`,
      );
    }
    const records = Array.isArray(rawFile.projects) ? rawFile.projects : [];
    const projects: ProjectRecord[] = [];
    for (const value of records) {
      const stored = value && typeof value === "object" ? value as Record<string, unknown> : null;
      const storedId = typeof stored?.projectId === "string" ? stored.projectId : null;
      const storedRoot = typeof stored?.rootPath === "string" ? stored.rootPath : null;
      const record = coerceRecord(value, isLegacy
        ? this.legacyRegistration(storedRoot)
        : {
            catalogVisibility: stored?.catalogVisibility === "recent" ? "recent" : "system",
            registrationSource: isProjectRegistrationSource(stored?.registrationSource)
              ? stored.registrationSource
              : "runtime-auto",
          }, this.layout.adeDir);
      if (!record) {
        dropped.push({ storedId, storedRoot, reason: storedRoot ? "disallowed_or_unresolvable_root" : "no_root" });
        continue;
      }
      if (storedId && storedId !== record.projectId) {
        changedIds.push({ storedId, projectId: record.projectId, storedRoot: storedRoot ?? "", rootPath: record.rootPath });
      }
      projects.push(record);
    }
    const seen = new Set<string>();
    const file: ProjectRegistryFile = {
      version: 2,
      projects: projects.filter((project) => {
        if (!seen.has(project.rootPath)) {
          seen.add(project.rootPath);
          return true;
        }
        dropped.push({ storedId: project.projectId, storedRoot: project.rootPath, reason: "duplicate_root" });
        return false;
      }),
    };
    return { raw, file, isLegacy, changedIds, dropped };
  }

  /** How a v1 record is classified while upgrading it: recent when the desktop listed it or it is a git checkout. */
  private legacyRegistration(storedRoot: string | null): ProjectRegistrationIntent {
    const legacyRoot = storedRoot ? normalizeRoot(storedRoot) : "";
    const matchesDesktopRecents = legacyRoot.length > 0 && this.legacyRecentProjectRoots.has(legacyRoot);
    return {
      catalogVisibility: matchesDesktopRecents || isExistingGitRoot(legacyRoot) ? "recent" : "system",
      registrationSource: matchesDesktopRecents ? "desktop" : "runtime-auto",
    };
  }

  /**
   * Report what a read found, and keep a changed id working: the stored id
   * becomes an alias of the new one, so the brain still finds the project by
   * the id every window and phone holds. Each finding is reported once per
   * process (`projectRegistryJournal.ts`).
   */
  private noteReadFindings(read: { changedIds: ChangedProjectId[]; dropped: DroppedProjectRecord[] }): void {
    if (read.dropped.length > 0) reportDroppedRecords(read.dropped, this.layout.projectsPath);
    if (read.changedIds.length === 0) return;
    reportChangedProjectIds(read.changedIds, this.layout.projectsPath);
    // Until the next write stores the new ids, every read finds the same
    // changes; skip the lock when the aliases already say so.
    const known = this.readAliases();
    for (const change of read.changedIds) {
      try {
        fs.copyFileSync(this.databaseIdentityPath(change.storedId), this.databaseIdentityPath(change.projectId), fs.constants.COPYFILE_EXCL);
      } catch {
        // The project had no database here yet, or the new id already has its own.
      }
    }
    if (read.changedIds.every((change) => known[change.storedId] === change.projectId && known[change.projectId] === undefined)) return;
    try {
      this.updateAliases((aliases) => {
        let changed = false;
        for (const change of read.changedIds) {
          // The same edge rule `relocate` keeps: the new id never has an alias
          // of its own, so a folder that flips back and forth cannot make a cycle.
          if (aliases[change.storedId] !== change.projectId) {
            aliases[change.storedId] = change.projectId;
            changed = true;
          }
          if (aliases[change.projectId] !== undefined) {
            delete aliases[change.projectId];
            changed = true;
          }
        }
        return changed;
      });
    } catch (error) {
      forwardLogToSentry("warn", "project_registry.alias_write_failed", {
        code: (error as NodeJS.ErrnoException).code ?? null,
        error,
      });
    }
  }

  private journalPath(): string {
    return registryJournalPath(this.layout.projectsPath);
  }

  /**
   * Run `task` holding `projects.json.lock`. The desktop app, the brain, the
   * `ade` CLI and a project move all write the list, and each write is a
   * read, a change and a rename: without the lock, two writers that overlap
   * each keep their own copy, and the second rename erases what the first one
   * added. Re-entrant in this process (a write that finds a changed id
   * updates the aliases under the same lock). A lock older than 15 s is
   * abandoned, since a holder only reads and writes one file.
   */
  private withRegistryLock<T>(op: string, task: (lockWaitMs: number | null) => T): T {
    const lockPath = `${this.layout.projectsPath}.lock`;
    if (heldRegistryLocks.has(lockPath)) return task(0);
    const startedAt = Date.now();
    try {
      return withExclusiveFileLockSync(lockPath, () => {
        heldRegistryLocks.add(lockPath);
        try {
          return task(Date.now() - startedAt);
        } finally {
          heldRegistryLocks.delete(lockPath);
        }
      }, { waitMs: REGISTRY_LOCK_WAIT_MS, staleAfterMs: REGISTRY_LOCK_STALE_MS, label: `the ${BRAND.NAME} project list` });
    } catch (error) {
      if (!(error instanceof ExclusiveFileLockTimeoutError)) throw error;
      // A holder that never lets go must not stop ADE from opening projects:
      // write without the lock, as every ADE before this one did, and say so.
      forwardLogToSentry("warn", "project_registry.lock_timeout", { op, lockPath, waitedMs: Date.now() - startedAt });
      return task(null);
    }
  }

  /**
   * Every change to `projects.json` goes through here: under the lock, a
   * fresh read (never the cache), the change, the write, and a journal line.
   * Keep slow work (git) out of `change`; the lock is held while it runs.
   */
  private mutate<T>(
    op: string,
    detail: Record<string, unknown>,
    change: (file: ProjectRegistryFile) => { file: ProjectRegistryFile | null; result: T },
  ): T {
    return this.withRegistryLock(op, (lockWaitMs) => {
      const read = this.readFromDisk();
      this.noteReadFindings(read);
      const { file, result } = change(cloneRegistryFile(read.file));
      if (file) {
        this.write(file);
        try {
          journalRegistryWrite({ journalPath: this.journalPath(), op, detail, before: read.file.projects, after: file.projects, lockWaitMs });
        } catch {
          // The journal is diagnostics; the write it records already happened.
        }
      }
      return result;
    });
  }

  private write(file: ProjectRegistryFile): void {
    this.readCache = null;
    fs.mkdirSync(this.layout.adeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(this.layout.projectsPath), {
      recursive: true,
      mode: 0o700,
    });
    const payload = `${JSON.stringify({ version: 2, projects: file.projects }, null, 2)}\n`;
    // `writeFileAtomic` also gets past Windows refusing a rename over a file
    // another process has open (EPERM, EBUSY), which a plain rename does not.
    writeFileAtomic(this.layout.projectsPath, payload, { mode: 0o600 });
  }

  /** The files a report about the project list attaches (`projectRegistryDiagnosticAttachment`). */
  diagnosticPaths(): { projectsPath: string; aliasesPath: string } {
    return { projectsPath: this.layout.projectsPath, aliasesPath: this.aliasesPath() };
  }
}

const REGISTRY_LOCK_WAIT_MS = 2_000;
const REGISTRY_LOCK_STALE_MS = 15_000;
const heldRegistryLocks = new Set<string>();

export function assertLocalProjectDataAvailable(projectRoot: string): void {
  assertProjectNotMovedAway(projectRoot);
  assertProjectNotBeingMoved(projectRoot);
  const registry = new ProjectRegistry();
  registry.assertProjectDataAvailable(registry.findByRootPath(projectRoot));
}

/**
 * While a move copies a project, nothing may open it: a write after the copy
 * would be lost. The move's journal (`<ADE_HOME>/project-moves/`) names the
 * project and the process running the move.
 */
export function assertProjectNotBeingMoved(projectRoot: string): void {
  // A move whose process is gone is settled by the next ADE start instead.
  if (!findMoveInProgress(path.resolve(projectRoot))) return;
  throw codedError("This project is being moved. It opens again when the move finishes.", "project_moving");
}

/**
 * A project's old folder is kept after a move until the person deletes it.
 * Opening it would register a second copy of the project and let agents work
 * in the stale one, so every open refuses it and names the new location.
 */
export function assertProjectNotMovedAway(projectRoot: string): void {
  // Any folder inside the old copy counts too: its lanes live there, and a
  // lane folder opened on its own would otherwise slip past.
  let marker: MovedMarker | null = null;
  for (let dir = path.resolve(projectRoot); !marker; dir = path.dirname(dir)) {
    marker = readMovedMarker(dir);
    if (path.dirname(dir) === dir) break;
  }
  if (!marker) return;
  const { movedTo } = marker;
  throw codedError(
    movedTo
      ? `This is the old copy of a project that moved to ${movedTo}. Open it there. ${BRAND.NAME} keeps this copy only until you delete it.`
      : "This is the old copy of a project that was moved. Open the project at its new location.",
    "project_moved",
  );
}

export function isLocalProjectDataMissing(projectRoot: string): boolean {
  const registry = new ProjectRegistry();
  return registry.isProjectDataMissing(registry.findByRootPath(projectRoot));
}

export function readLocalProjectDatabaseIdentity(projectRoot: string): ProjectDatabaseIdentity | null {
  return new ProjectRegistry().readDatabaseIdentity(deriveProjectId(normalizeRoot(projectRoot)));
}

/** Let the next open of this project create new ADE data. */
export function forgetLocalProjectDatabaseIdentity(projectRoot: string): void {
  new ProjectRegistry().forgetDatabaseIdentity(deriveProjectId(normalizeRoot(projectRoot)));
}

/**
 * Remember that this machine opened the project's database, so a later open
 * that finds it missing asks for restoration. Desktop opens it in-process and
 * its brain mirror is best-effort, so it records this itself.
 */
export function recordLocalProjectDatabaseIdentity(
  projectRoot: string,
  logger?: { warn: (event: string, data: Record<string, unknown>) => void },
): void {
  try {
    const registry = new ProjectRegistry();
    const record = registry.findByRootPath(projectRoot);
    if (record) registry.recordDatabaseIdentity(record.projectId);
  } catch (error) {
    logger?.warn("project.database_identity_record_failed", {
      projectRoot,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
