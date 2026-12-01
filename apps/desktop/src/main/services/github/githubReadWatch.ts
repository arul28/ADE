import { AsyncLocalStorage } from "node:async_hooks";
import type { GithubCredentialKeys } from "./githubCredentialHealth";
import type { GitHubRateLimitError } from "./githubRateLimit";

/**
 * What GitHub did during one read made of several requests: the refusals it
 * met, and which credentials GitHub answered or refused. A read that met a
 * refusal returned a degraded answer even when it resolved, so the PR read
 * cache must not keep it as the last good one; and a saved answer is replayed
 * only to the GitHub users who read it.
 *
 * The GitHub layer reports into the read in progress: the credential health
 * record for every answer and refusal, and `GitHubRateLimitError` for itself
 * (`noteGithubRefusal`). A read shared by several callers runs once, so each
 * caller that joins it must be handed what it saw: `joinGithubRead`.
 */
export type GithubReadSeen = {
  /** Refusals, including the ones a best-effort step inside the read swallowed. */
  refusals: GitHubRateLimitError[];
  /** The credentials whose requests GitHub answered. */
  answeredBy: GithubCredentialKeys[];
  /** The credentials GitHub refused, or that were cooling from a refusal when asked. */
  refusedBy: GithubCredentialKeys[];
};

export type GithubWatchedRead<T> = { value: T; seen: GithubReadSeen };

const readWatch = new AsyncLocalStorage<GithubReadSeen>();
/** Who GitHub was refusing when each refusal was thrown: a joiner of a refused read gets the same error. */
const refusedByOfRefusal = new WeakMap<object, readonly GithubCredentialKeys[]>();

function addCredential(list: GithubCredentialKeys[], keys: GithubCredentialKeys): void {
  if (keys.length > 0 && !list.some((known) => known.length === keys.length && known.every((key, index) => key === keys[index]))) {
    list.push(keys);
  }
}

/** Called by the credential health record for every answer. */
export function noteGithubCredentialAnswered(keys: GithubCredentialKeys): void {
  const watch = readWatch.getStore();
  if (watch) addCredential(watch.answeredBy, keys);
}

/** Called by the credential health record for every refusal, and every credential skipped as cooling from one. */
export function noteGithubCredentialRefused(keys: GithubCredentialKeys): void {
  const watch = readWatch.getStore();
  if (watch) addCredential(watch.refusedBy, keys);
}

/** Called by `GitHubRateLimitError` as it is made. */
export function noteGithubRefusal(refusal: GitHubRateLimitError): void {
  const watch = readWatch.getStore();
  refusedByOfRefusal.set(refusal, watch ? [...watch.refusedBy] : []);
  if (watch && !watch.refusals.includes(refusal)) watch.refusals.push(refusal);
}

/** The credentials GitHub was refusing when `error` was thrown; empty for any other error or outside a read. */
export function githubRefusedBy(error: unknown): readonly GithubCredentialKeys[] {
  return error !== null && typeof error === "object" ? refusedByOfRefusal.get(error) ?? [] : [];
}

export async function watchGithubRead<T>(read: () => Promise<T>): Promise<GithubWatchedRead<T>> {
  const seen: GithubReadSeen = { refusals: [], answeredBy: [], refusedBy: [] };
  const value = await readWatch.run(seen, read);
  return { value, seen };
}

/** Hands what another caller's read saw to the current read, as if it had run it. */
export function passGithubReadSeen(seen: GithubReadSeen): void {
  const watch = readWatch.getStore();
  if (!watch) return;
  for (const refusal of seen.refusals) if (!watch.refusals.includes(refusal)) watch.refusals.push(refusal);
  for (const keys of seen.answeredBy) addCredential(watch.answeredBy, keys);
  for (const keys of seen.refusedBy) addCredential(watch.refusedBy, keys);
}

/**
 * One caller's turn at a read that may be shared. `share` either starts the
 * read (`start` runs `read` inside its own watch) or returns the watched read
 * already in flight or kept; either way this caller is handed what it saw, or
 * on failure the refusal it threw.
 */
export async function joinGithubRead<T>(
  share: (start: () => Promise<GithubWatchedRead<T>>) => Promise<GithubWatchedRead<T>>,
  read: () => Promise<T>,
): Promise<T> {
  let watched: GithubWatchedRead<T>;
  try {
    watched = await share(() => watchGithubRead(read));
  } catch (error) {
    // Only a `GitHubRateLimitError` was noted (`noteGithubRefusal`).
    if (error !== null && typeof error === "object" && refusedByOfRefusal.has(error)) {
      passGithubReadSeen({ refusals: [error as GitHubRateLimitError], answeredBy: [], refusedBy: [...githubRefusedBy(error)] });
    }
    throw error;
  }
  passGithubReadSeen(watched.seen);
  return watched.value;
}

/**
 * `joinGithubRead` over a keyed promise cache (`createKeyedPromiseCache`):
 * one read per key in flight or kept, and an answer a refusal degraded is
 * forgotten once read (callers already waiting still get it, with its refusals).
 */
export function joinKeyedGithubRead<T>(
  cache: {
    read(key: string, load: () => Promise<GithubWatchedRead<T>>): Promise<unknown>;
    delete(key: string): void;
  },
  key: string,
  read: () => Promise<T>,
): Promise<T> {
  return joinGithubRead((start) => cache.read(key, async () => {
    const watched = await start();
    if (watched.seen.refusals.length > 0) cache.delete(key);
    return watched;
  }) as Promise<GithubWatchedRead<T>>, read);
}
