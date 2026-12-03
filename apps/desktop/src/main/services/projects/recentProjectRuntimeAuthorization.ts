import fs from "node:fs";
import path from "node:path";
import { gitRemoteIdentity, isSameGitRepository } from "../github/githubSshAlias";
import { readGitConfigOriginUrl } from "./recentProjectSummary";
import type { RecentProjectSummary } from "../../../shared/types";

/** A local checkout a window may reach: its root and the origin something recorded for it. */
type RuntimeRootCandidate = { rootPath: string; gitOriginUrl: string | null };

/**
 * This machine's registered project at a root, with the repository links the
 * account project sync wrote on it. A renamed repository keeps its GitHub id
 * and its account project, so these join its old and new addresses.
 */
export type RegisteredRuntimeRoot = RuntimeRootCandidate & {
  githubRepoId?: number;
  accountProjectId?: string;
  accountProjectUserId?: string;
};

/** The repository links of the window's tab when it is on another machine (its copy there). */
export type PeerRepositoryLinks = { githubRepoId?: number | null; accountProjectId?: string | null };

function runtimeRootKey(rootPath: string): string {
  const resolved = path.resolve(rootPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * A local runtime root a window may reach beyond the ones it shows: a local
 * project of the same repository as the window's binding (local or another
 * machine's). It is one of this app's recent projects, or else a project this
 * machine's ADE has registered (`findRegisteredProject`): a chat's work copy
 * here, made for a chat on another machine, lives in such a project, which
 * this window never opened. Either way the root must exist here and carry the
 * same git origin, so a window still reaches only its own repository.
 *
 * A repository renamed on its host (arul28/ADE became arul28/DAEX) has two
 * origins, and two checkouts of it can each hold one. Those join through the
 * links this machine's registry keeps for both folders (`sameRegisteredRepository`),
 * the same join the Work tab makes through the account's project list.
 */
export function authorizeRecentProjectRuntimeRoot(args: {
  requestedRootPath: string;
  activeGitOriginUrl: string | null | undefined;
  /** The active origin came from another machine's binding, not this disk. */
  activeOriginIsPeer?: boolean;
  /** The window's local tab folder, for its registry links. Unused for a peer binding. */
  activeRootPath?: string | null;
  /** A peer binding's copy links (`activeOriginIsPeer`), as its machine reported them. */
  activePeerLinks?: PeerRepositoryLinks | null;
  localRecentProjects: RecentProjectSummary[];
  /** This machine's registered ADE project at exactly that root, when there is one. */
  findRegisteredProject?: (rootPath: string) => RegisteredRuntimeRoot | null;
  /** Hears a registry read that failed (the root is then refused). */
  logger?: { warn(event: string, data?: Record<string, unknown>): void };
}): string | null {
  const requestedKey = runtimeRootKey(args.requestedRootPath);
  const recent = args.localRecentProjects.find((entry) =>
    entry.kind !== "remote" &&
    entry.exists &&
    runtimeRootKey(entry.rootPath) === requestedKey
  );
  const candidate = recent
    ? { rootPath: recent.rootPath, gitOriginUrl: recent.gitOriginUrl ?? null }
    : registeredCandidate(args.requestedRootPath, requestedKey, args.findRegisteredProject, args.logger);
  if (!candidate) return null;
  // The origin on disk now, over the one recorded: a checkout whose origin
  // changed since must not pass as the old repository.
  const originOnDisk = readGitConfigOriginUrl(candidate.rootPath);
  const candidateOrigin = originOnDisk ?? candidate.gitOriginUrl;
  const requestedIdentity = gitRemoteIdentity(candidateOrigin);
  if (!requestedIdentity) return null;
  const sameOrigin = args.activeOriginIsPeer
    // Another machine's alias belongs to its ssh config, so it never resolves
    // here. The raw origin on disk still matches an older peer that sends the
    // same alias as written.
    ? isSameGitRepository(candidateOrigin, args.activeGitOriginUrl)
    : requestedIdentity === gitRemoteIdentity(args.activeGitOriginUrl);
  if (sameOrigin) return candidate.rootPath;
  // The registry links join only a folder whose origin is read from disk: a
  // recorded origin would vouch for its own link.
  return sameRegisteredRepository(candidate.rootPath, originOnDisk, args) ? candidate.rootPath : null;
}

/**
 * True when the registry links one repository to both the requested folder and
 * the window's tab although their origins differ: the same GitHub repository
 * id, or the same account project of the same account. A link counts only
 * while its folder still has the origin it was recorded for, so a checkout
 * pointed at another repository since never passes on an old link.
 */
function sameRegisteredRepository(
  candidateRootPath: string,
  candidateOriginOnDisk: string | null,
  args: Parameters<typeof authorizeRecentProjectRuntimeRoot>[0],
): boolean {
  const candidate = currentRegisteredLinks(candidateRootPath, candidateOriginOnDisk, args);
  if (!candidate) return false;
  if (args.activeOriginIsPeer) {
    const peer = args.activePeerLinks;
    if (!peer) return false;
    if (candidate.githubRepoId && peer.githubRepoId === candidate.githubRepoId) return true;
    return Boolean(candidate.accountProjectId && peer.accountProjectId === candidate.accountProjectId);
  }
  const activeRootPath = args.activeRootPath?.trim();
  if (!activeRootPath) return false;
  const active = currentRegisteredLinks(activeRootPath, readGitConfigOriginUrl(activeRootPath), args);
  if (!active) return false;
  if (candidate.githubRepoId && active.githubRepoId === candidate.githubRepoId) return true;
  return Boolean(
    candidate.accountProjectId
    && active.accountProjectId === candidate.accountProjectId
    && candidate.accountProjectUserId
    && active.accountProjectUserId === candidate.accountProjectUserId,
  );
}

/** The registry's record at exactly `rootPath`, when it was recorded for the origin the folder has now. */
function currentRegisteredLinks(
  rootPath: string,
  originOnDisk: string | null,
  args: Parameters<typeof authorizeRecentProjectRuntimeRoot>[0],
): RegisteredRuntimeRoot | null {
  if (!args.findRegisteredProject) return null;
  let record: RegisteredRuntimeRoot | null = null;
  try {
    record = args.findRegisteredProject(rootPath);
  } catch (error) {
    args.logger?.warn("project.runtime_root_registry_read_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!record || runtimeRootKey(record.rootPath) !== runtimeRootKey(rootPath)) return null;
  const recorded = gitRemoteIdentity(record.gitOriginUrl);
  return recorded && recorded === gitRemoteIdentity(originOnDisk) ? record : null;
}

function registeredCandidate(
  requestedRootPath: string,
  requestedKey: string,
  findRegisteredProject: ((rootPath: string) => RuntimeRootCandidate | null) | undefined,
  logger: { warn(event: string, data?: Record<string, unknown>): void } | undefined,
): RuntimeRootCandidate | null {
  if (!findRegisteredProject) return null;
  let registered: RuntimeRootCandidate | null = null;
  try {
    registered = findRegisteredProject(requestedRootPath);
  } catch (error) {
    // Refused, as with no registered project: the window reaches only what it can prove.
    logger?.warn("project.runtime_root_registry_read_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!registered || runtimeRootKey(registered.rootPath) !== requestedKey) return null;
  return fs.existsSync(registered.rootPath) ? registered : null;
}
