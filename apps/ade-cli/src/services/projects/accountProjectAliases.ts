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
  const facts: AccountProjectFacts = { userId: state.userId, projects: state.cursor === null ? null : Object.values(state.projects), lookups };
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

/** `sameRepository` with this computer's copy of the signed-in account's list. */
export function sameRepositoryOnThisComputer(
  left: string | null | undefined,
  right: string | null | undefined,
  accountUserId: string | null | undefined,
): boolean {
  return sameRepository(left, right, accountProjectsOnThisComputer(accountUserId));
}

/** `repositoryKeys` with this computer's list and lookups for the signed-in account. */
export function repositoryKeysOnThisComputer(own: string, accountUserId: string | null | undefined): RepositoryKeys {
  const facts = factsFor(accountUserId);
  return repositoryKeys(own, facts?.projects ?? null, facts
    ? { lookups: facts.lookups, now: Date.now(), freshProofMs: ACCOUNT_PROJECT_FRESH_PROOF_MS }
    : null);
}
