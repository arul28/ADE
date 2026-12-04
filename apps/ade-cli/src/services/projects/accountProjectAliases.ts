import fs from "node:fs";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import {
  repositoryKeys,
  sameRepository,
  type RepositoryKeys,
  type RepositoryLookupFact,
} from "../../../../desktop/src/shared/repositoryAliases";
import { ACCOUNT_PROJECT_FRESH_PROOF_MS, accountProjectStatePath, readAccountProjectState } from "./accountProjectSync";
import { resolveMachineAdeLayout } from "./machineLayout";

/**
 * This computer's side of `shared/repositoryAliases.ts`: the account's
 * project list as this computer's brain last read it from the account server
 * (`account-projects.json`, written by `accountProjectSync.ts`), and the
 * GitHub lookups it made. Desktop main and the brain read it here.
 *
 * - The list counts only for the account it belongs to: a caller passes the
 *   account signed in now, and a list left by another account (or from
 *   before a sign-out) is not used.
 * - Offline, the last list read is the answer; a computer that never read
 *   one gets exact matching only, as before.
 */

type AccountProjectFacts = {
  /** The account the list belongs to. */
  userId: string | null;
  projects: AccountProjectView[] | null;
  lookups: ReadonlyMap<string, RepositoryLookupFact>;
  /** Project ids of this computer's main folder of each repository. */
  mainFolders: ReadonlySet<string>;
};
type AccountProjectFactsCache = { file: string; stamp: string; facts: AccountProjectFacts };
/** The list as last parsed, until its file changes: a read of every process env would parse it again. */
let factsCache: AccountProjectFactsCache | null = null;

/**
 * The list and lookups on this computer; null when there is no such file.
 * The file is rewritten by rename, so a new inode or change time marks every
 * write, whatever its size.
 */
function factsOnThisComputer(): AccountProjectFacts | null {
  const adeDir = resolveMachineAdeLayout().adeDir;
  const file = accountProjectStatePath(adeDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const cached = factsCache;
  if (cached && cached.file === file && cached.stamp === stamp) return cached.facts;
  const state = readAccountProjectState(adeDir);
  const lookups = new Map<string, RepositoryLookupFact>();
  for (const [key, lookup] of Object.entries(state.repoLookups)) {
    if (typeof lookup?.repoId !== "number" || !Number.isSafeInteger(lookup.repoId) || lookup.repoId <= 0) continue;
    lookups.set(key, { repoId: lookup.repoId, foundAt: typeof lookup.foundAt === "number" ? lookup.foundAt : null });
  }
  const facts: AccountProjectFacts = { userId: state.userId, projects: state.cursor === null ? null : Object.values(state.projects), lookups, mainFolders: new Set(state.mainCheckouts) };
  factsCache = { file, stamp, facts };
  return facts;
}

function factsFor(accountUserId: string | null | undefined): AccountProjectFacts | null {
  const account = accountUserId?.trim();
  if (!account) return null;
  const facts = factsOnThisComputer();
  return facts?.projects && facts.userId === account ? facts : null;
}

/** The signed-in account's project list on this computer, or null (signed out, not read, another account's). */
export function accountProjectsOnThisComputer(accountUserId: string | null | undefined): AccountProjectView[] | null {
  return factsFor(accountUserId)?.projects ?? null;
}

/**
 * The records with each repository's main folder marked (`isMain`), so a
 * caller that picks one of two folders (`pickLiveCheckout`) takes the one
 * Settings calls "Main". None is marked while signed out.
 */
export function withMainFolders<T extends { projectId: string }>(
  records: readonly T[],
  accountUserId: string | null | undefined,
): Array<T & { isMain?: true }> {
  const mains = factsFor(accountUserId)?.mainFolders;
  return records.map((record) => (mains?.has(record.projectId) ? { ...record, isMain: true } : record));
}

/** `withMainFolders` for the account this computer's project list belongs to. */
export function withMainFoldersHere<T extends { projectId: string }>(records: readonly T[]): Array<T & { isMain?: true }> {
  return withMainFolders(records, factsOnThisComputer()?.userId);
}

/** `sameRepository` with this computer's copy of the signed-in account's list. */
export function sameRepositoryOnThisComputer(
  left: string | null | undefined,
  right: string | null | undefined,
  accountUserId: string | null | undefined,
): boolean {
  return sameRepository(left, right, accountProjectsOnThisComputer(accountUserId));
}

/**
 * `sameRepositoryOnThisComputer` for the account this computer's project list
 * belongs to. To find a folder, a lane or a launch by its repository; stored
 * data that needs the signed-in account passes it.
 */
export function sameRepositoryHere(left: string | null | undefined, right: string | null | undefined): boolean {
  return sameRepository(left, right, factsOnThisComputer()?.projects ?? null);
}

/**
 * Like `sameRepositoryHere`, but requires locally proved `repositoryKeys`
 * (matching `repoId` and fresh proof on old addresses) so a reused old name
 * cannot alias another repository when routing work.
 */
export function sameProvedRepositoryHere(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = left?.trim().toLowerCase();
  const b = right?.trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  const leftKey = a.startsWith("repo:") ? a : `repo:${a}`;
  const rightKey = b.startsWith("repo:") ? b : `repo:${b}`;
  return repositoryKeysHere(leftKey).keys.read.includes(rightKey);
}

function liveAccountProjectForKey(key: string): AccountProjectView | undefined {
  const normalized = key.toLowerCase();
  return factsOnThisComputer()?.projects?.find((row) =>
    row.repoId != null
    && row.mergedInto === null
    && row.removedAt === null
    && (row.repoKey.toLowerCase() === normalized || row.aliases.some((alias) => alias.toLowerCase() === normalized)));
}

/** The repository's current address (`github.com/owner/name`) when the account's list knows it was renamed, else `identity` itself. */
export function currentRepositoryAddressHere(identity: string | null): string | null {
  const key = identity ? `repo:${identity.toLowerCase()}` : null;
  const project = key ? liveAccountProjectForKey(key) : undefined;
  return project?.repoKey.startsWith("repo:") ? project.repoKey.slice("repo:".length) : identity;
}

function parseGithubRepoKey(key: string): { owner: string; name: string } | null {
  if (!key.toLowerCase().startsWith("repo:github.com/")) return null;
  const parts = key.slice("repo:github.com/".length).split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  return { owner: parts[0]!, name: parts[1]! };
}

function repositoryKeysHere(own: string): { keys: RepositoryKeys; projects: AccountProjectView[] | null } {
  const facts = factsOnThisComputer();
  const keys = repositoryKeys(
    own,
    facts?.projects ?? null,
    facts ? { lookups: facts.lookups, now: Date.now(), freshProofMs: ACCOUNT_PROJECT_FRESH_PROOF_MS } : null,
  );
  return { keys, projects: facts?.projects ?? null };
}

function canonicalCasingForKey(
  key: string,
  projects: readonly AccountProjectView[] | null,
): { owner: string; name: string } | null {
  const normalized = key.toLowerCase();
  const project = projects?.find((row) =>
    row.repoId != null
    && row.mergedInto === null
    && row.removedAt === null
    && row.repoKey.toLowerCase() === normalized);
  if (project && project.host.toLowerCase() === "github.com" && project.owner && project.name) {
    return { owner: project.owner, name: project.name };
  }
  return parseGithubRepoKey(key);
}

/**
 * The current GitHub `owner/name` of `repo` when this computer's account project
 * list and fresh GitHub lookups prove the repository was renamed; else `repo`
 * itself. Preserves the current casing the account project carries.
 */
export function canonicalGithubRepoHere(repo: { owner: string; name: string }): { owner: string; name: string } {
  const ownKey = `repo:github.com/${repo.owner.trim().toLowerCase()}/${repo.name.trim().toLowerCase()}`;
  const { keys, projects } = repositoryKeysHere(ownKey);
  if (keys.write.toLowerCase() === ownKey) return repo;
  return canonicalCasingForKey(keys.write, projects) ?? repo;
}

/**
 * Every proved GitHub `owner/name` of `repo` on this computer's account project
 * list (current name first, then `repo`, then other proved aliases), deduplicated
 * case-insensitively. Unproven or stale aliases are excluded so a reused old name
 * cannot mix with this repository. Returns `[repo]` when no proved alias exists.
 */
export function githubRepoAliasesHere(repo: { owner: string; name: string }): Array<{ owner: string; name: string }> {
  const ownKey = `repo:github.com/${repo.owner.trim().toLowerCase()}/${repo.name.trim().toLowerCase()}`;
  const { keys, projects } = repositoryKeysHere(ownKey);
  if (keys.read.length <= 1) return [repo];
  const seen = new Set<string>();
  const out: Array<{ owner: string; name: string }> = [];
  const push = (ref: { owner: string; name: string } | null): void => {
    if (!ref?.owner || !ref?.name) return;
    const id = `${ref.owner.trim().toLowerCase()}/${ref.name.trim().toLowerCase()}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ owner: ref.owner.trim(), name: ref.name.trim() });
  };
  for (const key of keys.read) {
    if (key.toLowerCase() === ownKey) {
      push(repo);
    } else {
      push(canonicalCasingForKey(key, projects));
    }
  }
  return out.length > 0 ? out : [repo];
}

/** `repositoryKeys` with this computer's list and lookups for the signed-in account. */
export function repositoryKeysOnThisComputer(own: string, accountUserId: string | null | undefined): RepositoryKeys {
  const facts = factsFor(accountUserId);
  return repositoryKeys(own, facts?.projects ?? null, facts
    ? { lookups: facts.lookups, now: Date.now(), freshProofMs: ACCOUNT_PROJECT_FRESH_PROOF_MS }
    : null);
}
