import type { GitHubRepoRef, PrActionJob } from "../../../shared/types";
import { setBounded } from "../../../shared/boundedMap";
import { createKeyedPromiseCache } from "../../../shared/expiringPromiseCache";
import { githubAuthFailureKindOf } from "../github/githubRateLimit";
import type { Logger } from "../logging/logger";

/**
 * The GitHub answers the PR service keeps so that opening and refreshing a PR
 * does not ask GitHub the same thing twice. Every key starts with the repo,
 * so a write through ADE can drop that repo's answers in one sweep.
 */

/** `owner/name`, trimmed and lowercased: GitHub treats repo names case-insensitively. */
export function githubRepoKey(repo: GitHubRepoRef): string {
  return `${repo.owner.trim().toLowerCase()}/${repo.name.trim().toLowerCase()}`;
}

export type SettledCommitCheck = "success" | "failure" | "none";

/**
 * Shared reads: opening a PR asks for its status, checks and reviews
 * together, and each of those read the head's check-runs and combined status
 * (and the reviews) on its own: three check-runs reads and two of the rest
 * for one open. A read in flight is joined; a settled one is reused for 5 s,
 * the same window as the raw pull memo. Failures are never kept. Callers copy
 * what they get, so one that sorts or edits the result cannot change another's.
 */
const SHARED_READ_TTL_MS = 5_000;
const SHARED_READ_MAX_ENTRIES = 192;

/**
 * Quiet reuse: GraphQL is never a free `304`, and the detail refresh asked
 * for the merge box and the review threads every minute even when every REST
 * read beside them had just come back unchanged. The pull's own record is
 * read first anyway (and is a `304` when nothing moved), so its last update,
 * head, base and GitHub's merge state fingerprint the PR: an answer is reused
 * while that fingerprint holds, for at most 3 minutes.
 */
const QUIET_REUSE_MAX_AGE_MS = 3 * 60_000;
const QUIET_REUSE_MAX_ENTRIES = 128;

/**
 * Settled check results of a PR's older commits. Only the head commit's
 * checks move in practice, yet every open read check-runs for each of up to
 * 30 commits. A settled result (success, failure, or nothing ran) is kept for
 * 30 minutes; a pending one is never kept.
 */
const SETTLED_COMMIT_CHECKS_TTL_MS = 30 * 60_000;
const SETTLED_COMMIT_CHECKS_MAX_ENTRIES = 2_000;

/**
 * Jobs of finished runs, by run and attempt. A completed attempt's jobs never
 * change (a re-run is a new attempt, so a new key), yet every detail refresh
 * used to read them again.
 */
const FINISHED_RUN_JOBS_MAX_ENTRIES = 256;

function quietFingerprint(pull: any): string | null {
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const updatedAt = text(pull?.updated_at);
  const headSha = text(pull?.head?.sha);
  if (!updatedAt || !headSha) return null;
  return [updatedAt, headSha, text(pull?.base?.sha), text(pull?.mergeable_state), String(pull?.mergeable ?? "")].join("|");
}

function copyJobs(jobs: PrActionJob[]): PrActionJob[] {
  return jobs.map((job) => ({ ...job, steps: [...job.steps] }));
}

/**
 * The last answer of each PR read, served only while GitHub refuses for a
 * spent quota, so a PR on screen keeps its data instead of failing. Keyed by
 * repo and read, inside one cache: `clearLive` (a new token or account) drops
 * them all and `forgetRepo` (a write through ADE, an explicit Refresh) drops
 * the repo's, so a refusal is never answered with data read under another
 * credential or from before a write, and a Refresh that GitHub refuses fails
 * where the caller can see it.
 */
const LAST_ANSWERS_MAX_ENTRIES = 256;
/** One warning per read and minute: a refused quota repeats every read. */
const WARN_EVERY_MS = 60_000;
const WARNED_MAX_ENTRIES = 256;

export function createPrGithubReadCache(
  now: () => number = Date.now,
  options: { logger?: Pick<Logger, "warn"> } = {},
) {
  const sharedReads = createKeyedPromiseCache<unknown>({
    ttlMs: SHARED_READ_TTL_MS,
    maxEntries: SHARED_READ_MAX_ENTRIES,
    now,
  });
  const quietReuse = new Map<string, { fingerprint: string; at: number; value: unknown }>();
  // In flight only: a settled read is kept by `quietReuse`, not here.
  const quietInFlight = createKeyedPromiseCache<unknown>({ ttlMs: 0, maxEntries: QUIET_REUSE_MAX_ENTRIES, now });
  const settledCommitChecks = new Map<string, { status: SettledCommitCheck; at: number }>();
  const finishedRunJobs = new Map<string, PrActionJob[]>();
  const lastAnswers = new Map<string, unknown>();
  const warnedAt = new Map<string, number>();
  /**
   * Bumped by every forget, so a read that started before a write cannot
   * store its pre-write answer after the write cleared the repo.
   */
  const generationByRepo = new Map<string, number>();
  let generation = 0;
  const generationOf = (repoKey: string): number => generation + (generationByRepo.get(repoKey) ?? 0);

  const warnOnce = (key: string, event: string, repo: GitHubRepoRef, what: string, error: unknown): void => {
    const last = warnedAt.get(key);
    if (last != null && now() - last < WARN_EVERY_MS) return;
    setBounded(warnedAt, key, now(), WARNED_MAX_ENTRIES);
    options.logger?.warn(event, {
      repo: githubRepoKey(repo),
      read: what,
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const answerFromSavedOnRefusal = async <T>(
    repo: GitHubRepoRef,
    what: string,
    read: () => Promise<T>,
  ): Promise<T> => {
    const repoKey = githubRepoKey(repo);
    const key = `${repoKey}|${what}`;
    const startedAt = generationOf(repoKey);
    try {
      const value = await read();
      if (generationOf(repoKey) === startedAt) {
        setBounded(lastAnswers, key, structuredClone(value), LAST_ANSWERS_MAX_ENTRIES);
      }
      return value;
    } catch (error) {
      if (githubAuthFailureKindOf(error) !== "rate_limited" || !lastAnswers.has(key)) throw error;
      warnOnce(`saved|${key}`, "prs.github_read_answered_from_saved", repo, what, error);
      return structuredClone(lastAnswers.get(key)) as T;
    }
  };

  /** Joins or reuses a read of `what` (for example `status:<sha>`) in `repo`. */
  const shared = <T>(repo: GitHubRepoRef, what: string, load: () => Promise<T>): Promise<T> =>
    sharedReads.read(`${githubRepoKey(repo)}|${what}`, load) as Promise<T>;

  /**
   * Reuses a GraphQL answer while `pull` is unchanged. `settled` says
   * whether an answer may be kept: one GitHub is still working out
   * (mergeability computing) is not.
   */
  const whileQuiet = async <T>(
    repo: GitHubRepoRef,
    what: string,
    pull: unknown,
    load: () => Promise<T>,
    settled: (value: T) => boolean = () => true,
    maxAgeMs: number = QUIET_REUSE_MAX_AGE_MS,
  ): Promise<T> => {
    const repoKey = githubRepoKey(repo);
    const key = `${repoKey}|${what}`;
    const fingerprint = quietFingerprint(pull);
    const known = quietReuse.get(key);
    if (fingerprint && known && known.fingerprint === fingerprint && now() - known.at < maxAgeMs) {
      return structuredClone(known.value) as T;
    }
    const startedAt = generationOf(repoKey);
    // Callers that ask for the same answer about the same pull while it is
    // being read join that read instead of starting their own.
    const value = await quietInFlight.read(`${key}|${fingerprint ?? ""}|${startedAt}`, async () => {
      const loaded = await load();
      if (generationOf(repoKey) !== startedAt) return loaded;
      if (fingerprint && loaded != null && settled(loaded as T)) {
        setBounded(quietReuse, key, { fingerprint, at: now(), value: structuredClone(loaded) }, QUIET_REUSE_MAX_ENTRIES);
      } else {
        quietReuse.delete(key);
      }
      return loaded;
    });
    return structuredClone(value) as T;
  };

  return {
    shared,
    whileQuiet,

    /**
     * One PR read shared by every caller (any window, pin or the web client):
     * joined while in flight, reused for 5 s. Each caller gets its own copy.
     */
    async readShared<T>(repo: GitHubRepoRef, what: string, load: () => Promise<T>): Promise<T> {
      return structuredClone(await answerFromSavedOnRefusal(repo, what, () => shared(repo, what, load)));
    },

    /**
     * A PR read that moves only when the pull's record does (its files, its
     * commit list): kept while `readPull` returns an unchanged record, shared
     * for 5 s when the record cannot be read.
     */
    async readWhilePullQuiet<T>(
      repo: GitHubRepoRef,
      what: string,
      readPull: () => Promise<unknown>,
      load: () => Promise<T>,
    ): Promise<T> {
      return await answerFromSavedOnRefusal(repo, what, async () => {
        const pull = await readPull().catch((error: unknown) => {
          warnOnce(`pull|${githubRepoKey(repo)}|${what}`, "prs.github_read_pull_unavailable", repo, what, error);
          return null;
        });
        return pull
          ? await whileQuiet(repo, what, pull, load)
          : await shared(repo, what, load);
      });
    },

    commitCheck(repo: GitHubRepoRef, sha: string): SettledCommitCheck | null {
      const settled = settledCommitChecks.get(`${githubRepoKey(repo)}|${sha}`);
      return settled && now() - settled.at < SETTLED_COMMIT_CHECKS_TTL_MS ? settled.status : null;
    },

    /** Keeps a commit's check result once it has settled; a pending one is ignored. */
    noteCommitCheck(repo: GitHubRepoRef, sha: string, status: SettledCommitCheck | "pending"): void {
      if (status === "pending") return;
      setBounded(settledCommitChecks, `${githubRepoKey(repo)}|${sha}`, { status, at: now() }, SETTLED_COMMIT_CHECKS_MAX_ENTRIES);
    },

    /** A copy of a finished run attempt's jobs, or null when not kept. */
    finishedJobs(repo: GitHubRepoRef, runId: number, attempt: number): PrActionJob[] | null {
      const jobs = finishedRunJobs.get(`${githubRepoKey(repo)}|${runId}|${attempt}`);
      return jobs ? copyJobs(jobs) : null;
    },

    /** Call only when the run and every one of its jobs have completed. */
    noteFinishedJobs(repo: GitHubRepoRef, runId: number, attempt: number, jobs: PrActionJob[]): void {
      setBounded(finishedRunJobs, `${githubRepoKey(repo)}|${runId}|${attempt}`, copyJobs(jobs), FINISHED_RUN_JOBS_MAX_ENTRIES);
    },

    /**
     * Drops a repo's shared, quiet and saved answers after a write that can
     * change them, or an explicit Refresh. Settled checks and finished jobs
     * cannot change, so they stay.
     */
    forgetRepo(repo: GitHubRepoRef): void {
      const repoKey = githubRepoKey(repo);
      setBounded(generationByRepo, repoKey, (generationByRepo.get(repoKey) ?? 0) + 1, QUIET_REUSE_MAX_ENTRIES);
      const prefix = `${repoKey}|`;
      sharedReads.forget((key) => key.startsWith(prefix));
      for (const map of [quietReuse, lastAnswers]) {
        for (const key of Array.from(map.keys())) {
          if (key.startsWith(prefix)) map.delete(key);
        }
      }
    },

    /** Drops every shared, quiet and saved answer (a new token or account). */
    clearLive(): void {
      generation += 1;
      sharedReads.clear();
      quietReuse.clear();
      lastAnswers.clear();
    },
  };
}

export type PrGithubReadCache = ReturnType<typeof createPrGithubReadCache>;
