import type { AccountProjectView } from "./accountProject";

/**
 * One repository under several addresses: a repository renamed or moved on
 * GitHub (arul28/ADE became arul28/DAEX) keeps its account project, and the
 * account server's project list (migration 0028) holds every address of it
 * (`AccountProjectView.aliases`), keyed by GitHub's repository id. Everything
 * DAEX files under a repository's address (a secret, a connection, a setting,
 * a kept lane, a machine's copy) asks here whether two addresses are one
 * repository, so the rule lives in one place.
 *
 * Pure: the caller hands in the list (and, for stored data, this computer's
 * own GitHub lookups); nothing here reads a file or the network. A caller with
 * no list (signed out, never read) gets exact matching only, as before.
 *
 * Addresses are compared as `repo:<host>/<owner>/<name>` (`accountRepoScopeKey`)
 * or `<host>/<owner>/<name>` (`normalizeGitRemoteIdentity`), case-insensitive;
 * the caller normalizes a raw remote URL first.
 */

/** An address without its `repo:` prefix, lowercased; null when empty. */
function addressOf(value: string | null | undefined): string | null {
  const text = value?.trim().toLowerCase();
  if (!text) return null;
  return text.startsWith("repo:") ? text.slice("repo:".length) : text;
}

/** A project that can join addresses: on the account (not removed, not merged away), with a repository id. */
function joins(project: AccountProjectView): boolean {
  return project.mergedInto === null && project.removedAt === null && project.repoId != null;
}

const addressIndexes = new WeakMap<readonly AccountProjectView[], Map<string, AccountProjectView[]>>();

/** The joining projects by each of their addresses, built once per list: callers compare every row of a screen. */
function projectsByAddress(projects: readonly AccountProjectView[]): Map<string, AccountProjectView[]> {
  let index = addressIndexes.get(projects);
  if (!index) {
    index = new Map();
    for (const project of projects) {
      if (!joins(project)) continue;
      for (const address of new Set([project.repoKey, ...project.aliases].map(addressOf))) {
        if (address) index.set(address, [...(index.get(address) ?? []), project]);
      }
    }
    addressIndexes.set(projects, index);
  }
  return index;
}

/**
 * Whether two addresses name one repository: the same address, or two
 * addresses one live account project with a repository id lists. A merged-away
 * or removed project, an address-only row (no repository id) and a fork (its
 * own project, its own id) never join. For a comparison (which machine holds
 * this repository, which kept lane is this project's); stored data that
 * another repository could reach uses `repositoryKeys`, which also needs
 * this computer's own proof of each address.
 */
export function sameRepository(
  left: string | null | undefined,
  right: string | null | undefined,
  projects: readonly AccountProjectView[] | null | undefined,
): boolean {
  const a = addressOf(left);
  const b = addressOf(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (!projects) return false;
  const index = projectsByAddress(projects);
  const named = index.get(b);
  return named !== undefined && (index.get(a) ?? []).some((project) => named.includes(project));
}

/** This computer's GitHub answer at one address: the repository id, and when GitHub last said so (null: never a found answer). */
export type RepositoryLookupFact = { repoId: number; foundAt: number | null };

export type RepositoryFacts = {
  /** By `repo:` address. */
  lookups: ReadonlyMap<string, RepositoryLookupFact>;
  /** Epoch ms. */
  now: number;
  /** How recent a found answer must be for an address that is not its project's current one. */
  freshProofMs: number;
};

/** Where data filed under one folder's repository address is read and written. */
export type RepositoryKeys = {
  /** This folder's own key (its origin's address). */
  own: string;
  /**
   * Where a new value is saved: the repository's current address when this
   * computer proved it, else `own`. A save never targets another address.
   */
  write: string;
  /**
   * The keys a read takes values from, the first winning: the repository's
   * current address (when proved), this folder's own key, then the
   * repository's other proved addresses. An old address can fill what an
   * earlier key lacks, never replace it, and every computer of the repository
   * orders the same keys the same way. Every one is proved here, so a delete
   * may clear them all.
   */
  read: readonly string[];
  /** The project's addresses this computer has not proved: never read, written or deleted here. */
  unproven: readonly string[];
  /**
   * False while this computer can't confirm the repository on the signed-in
   * account (signed out, the list not read yet, or this folder's repository
   * id not looked up, or too old for an old address): only `own` is used,
   * as before, and a caller that can says so.
   */
  aliasesKnown: boolean;
};

/**
 * The keys of data a folder whose own key is `own` files under its
 * repository. `projects` and `facts` are the signed-in account's list and
 * this computer's lookups (null: not read, or another account's). A `path:`
 * key never joins anything. A `repo:` key joins other addresses of an account
 * project only when all of these hold:
 *
 * - the project lists `own`, is on the account (not removed, not merged
 *   away) and has a GitHub repository id;
 * - this computer's lookup of `own` gives that id; when `own` is not the
 *   project's current address, that answer is recent (`freshProofMs`),
 *   since GitHub can give an old name to a new repository at any time;
 * - each other address joins only when this computer proved it the same way.
 *
 * A found answer stamped later than `now` (a clock that moved back) counts
 * as stale. The list alone never admits an address: it can still list an old
 * name that a new repository took.
 */
export function repositoryKeys(
  own: string,
  projects: readonly AccountProjectView[] | null,
  facts: RepositoryFacts | null,
): RepositoryKeys {
  const alone = (aliasesKnown: boolean, unproven: readonly string[] = []): RepositoryKeys =>
    ({ own, write: own, read: [own], unproven, aliasesKnown });
  if (!own.startsWith("repo:")) return alone(true);
  if (!projects || !facts) return alone(false);
  const ownLookup = facts.lookups.get(own);
  if (!ownLookup) return alone(false);
  const project = projects.find((row) => joins(row) && row.repoId === ownLookup.repoId && row.aliases.includes(own));
  if (!project) return alone(true);
  const fresh = (lookup: RepositoryLookupFact): boolean =>
    lookup.foundAt !== null && lookup.foundAt <= facts.now && lookup.foundAt > facts.now - facts.freshProofMs;
  const others = project.aliases.filter((alias) => alias !== own);
  // An old address whose answer is not recent proves nothing yet: the brain
  // asks GitHub again (`accountProjectSync`); until then, the own key only.
  if (own !== project.repoKey && !fresh(ownLookup)) return alone(false, others);
  const proved = (key: string): boolean => {
    const lookup = facts.lookups.get(key);
    if (!key.startsWith("repo:") || !lookup || lookup.repoId !== project.repoId) return false;
    return key === project.repoKey || fresh(lookup);
  };
  const write = project.aliases.includes(project.repoKey) && (project.repoKey === own || proved(project.repoKey)) ? project.repoKey : own;
  const read = [...new Set([write, own, ...others.filter((alias) => alias !== write && proved(alias)).sort()])];
  const unproven = others.filter((alias) => !read.includes(alias));
  return { own, write, read, unproven, aliasesKnown: true };
}
