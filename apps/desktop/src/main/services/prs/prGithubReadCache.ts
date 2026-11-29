import type { GitHubRepoRef, PrActionJob } from "../../../shared/types";
import { setBounded } from "../../../shared/boundedMap";
import { createKeyedPromiseCache } from "../../../shared/expiringPromiseCache";
import { githubAuthFailureKindOf } from "../github/githubRateLimit";
import { knownSameGithubUser, type GithubCredentialKeys } from "../github/githubCredentialHealth";
import {
  githubRefusedBy,
  joinGithubRead,
  joinKeyedGithubRead,
  passGithubReadSeen,
  watchGithubRead,
  type GithubWatchedRead,
} from "../github/githubReadWatch";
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
 * the same window as the raw pull memo. Failures, and answers a refusal
 * degraded, are never kept. Callers copy what they get, so one that sorts or
 * edits the result cannot change another's.
 *
 * Keyed by repo and read, not by GitHub user: for those 5 s, a brain switched
 * to another user is answered with what the first one read. Accepted: ADE
 * keeps the `gh` token for 30 s (`GH_AUTH_TOKEN_CACHE_TTL_MS`), so a switch is
 * not seen sooner than that anyway, and the window predates the saved answers.
 */
const SHARED_READ_TTL_MS = 5_000;
const SHARED_READ_MAX_ENTRIES = 192;

/**
 * Quiet reuse: GraphQL is never a free `304`, and the detail refresh asked
 * for the merge box and the review threads every minute even when every REST
 * read beside them had just come back unchanged. The pull's own record is
 * read first anyway (and is a `304` when nothing moved), so its last update,
 * head, base and GitHub's merge state fingerprint the PR: an answer is reused
 * while that fingerprint holds, for at most 3 minutes. Not keyed by user
 * either, but reused only beside a pull record the caller just got: its own
 * read, or the 5 s pull memo. So a user who cannot read the PR gets one only
 * inside that same 5 s window.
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
 * The last good answer of each PR read, served only while GitHub refuses for
 * a spent quota, so a PR on screen keeps its data instead of failing.
 *
 * - Every PR read kept here (files, commits, action runs, status) depends on
 *   the PR's version, so each answer carries the version (head and base sha)
 *   it was read at, and is replayed only while the PR's last known version
 *   (`notePull`) is still that one. A pull read that succeeds at a new head
 *   while the files read is refused gets no files from the old head: the read
 *   fails as it did before, and no caller ever mixes two versions.
 * - An answer a refusal degraded (a best-effort step inside it read checks as
 *   empty or a status as unknown) is never kept; the caller gets the last good
 *   answer when one matches, else the degraded one.
 * - A saved answer belongs to the GitHub users who read it: each carries the
 *   credentials GitHub answered it for, and is replayed only when GitHub is
 *   refusing the same users now (`knownSameGithubUser`). After a switch to
 *   another user (`gh auth switch`, a new token, another DAEX account) whose
 *   quota is spent, the read fails; no saved answer of the first user is
 *   shown. This holds for every caller of this brain, pinned from another
 *   machine or not: they all read with this brain's credentials. (The 5 s
 *   shared reads and pull memo are not bound to the user; see above.)
 * - At most an hour old, GitHub's quota window: an older answer predates the
 *   whole refusal, and the read fails with the rate-limit notice instead of
 *   showing it as the PR's last known state.
 * - `forgetRepo` (a write through ADE, an explicit Refresh) drops the repo's,
 *   so a refusal is never answered with data from before a write, and a
 *   Refresh that GitHub refuses fails where the caller can see it.
 *
 * A refused read still asks the GitHub layer every time: a credential cooling
 * from a spent quota sends nothing there, and that is where the cache learns
 * who is asking.
 */
const LAST_ANSWERS_MAX_ENTRIES = 256;
const LAST_ANSWER_MAX_AGE_MS = 60 * 60_000;
const PULL_VERSIONS_MAX_ENTRIES = 512;

/** A PR read's answer and the PR version it was read at (null when not known). */
type VersionedAnswer<T> = { value: T; version: string | null };

/** A pull's version: its head and base sha, or null when the record names neither. */
function pullVersion(pull: unknown): string | null {
  const shaOf = (side: "head" | "base"): string => {
    const ref = pull && typeof pull === "object" ? (pull as Record<string, unknown>)[side] : null;
    const sha = ref && typeof ref === "object" ? (ref as Record<string, unknown>).sha : null;
    return typeof sha === "string" ? sha : "";
  };
  const head = shaOf("head");
  return head ? `${head}|${shaOf("base")}` : null;
}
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
  const quietReuse = new Map<string, {
    fingerprint: string;
    at: number;
    value: unknown;
    answeredBy: GithubCredentialKeys[];
  }>();
  // In flight only: a settled read is kept by `quietReuse`, not here.
  const quietInFlight = createKeyedPromiseCache<unknown>({ ttlMs: 0, maxEntries: QUIET_REUSE_MAX_ENTRIES, now });
  const settledCommitChecks = new Map<string, { status: SettledCommitCheck; at: number }>();
  const finishedRunJobs = new Map<string, PrActionJob[]>();
  const lastAnswers = new Map<string, {
    version: string | null;
    at: number;
    answeredBy: GithubCredentialKeys[];
    value: unknown;
  }>();
  const pullVersions = new Map<string, string>();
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

  /**
   * Runs one PR read and keeps its answer when it was good; answers a refused
   * (or refusal-degraded) read with the saved one when it is of the PR's
   * current version, under an hour old, and was read by the GitHub users
   * GitHub is refusing now.
   *
   * `read` names the version its answer was read at: the one known when the
   * underlying read started (carried through a shared read and its 5 s window),
   * or the pull record it read. An answer is kept only while that is still the
   * PR's current version: one read under an older head is never filed under a
   * newer one.
   */
  const answerFromSavedOnRefusal = async <T>(
    repo: GitHubRepoRef,
    prNumber: number,
    what: string,
    read: () => Promise<VersionedAnswer<T>>,
  ): Promise<T> => {
    const repoKey = githubRepoKey(repo);
    const key = `${repoKey}|${what}`;
    const versionKey = `${repoKey}#${prNumber}`;
    const startedAt = generationOf(repoKey);
    const replayable = (refusedBy: readonly GithubCredentialKeys[]): { value: unknown } | null => {
      const saved = lastAnswers.get(key);
      if (!saved || saved.version == null || saved.version !== pullVersions.get(versionKey)) return null;
      if (now() - saved.at > LAST_ANSWER_MAX_AGE_MS) return null;
      const readBySameUsers = saved.answeredBy.length > 0
        && saved.answeredBy.every((reader) => refusedBy.some((asker) => knownSameGithubUser(reader, asker)));
      return readBySameUsers ? saved : null;
    };
    let outcome: GithubWatchedRead<VersionedAnswer<T>>;
    try {
      outcome = await watchGithubRead(read);
    } catch (error) {
      if (githubAuthFailureKindOf(error) !== "rate_limited") throw error;
      const saved = replayable(githubRefusedBy(error));
      if (!saved) throw error;
      warnOnce(`saved|${key}`, "prs.github_read_answered_from_saved", repo, what, error);
      return structuredClone(saved.value) as T;
    }
    const { value: { value, version }, seen } = outcome;
    if (seen.refusals.length > 0) {
      // Resolved, but a refusal degraded it inside: never kept.
      const saved = replayable(seen.refusedBy);
      if (saved) {
        warnOnce(`saved|${key}`, "prs.github_read_answered_from_saved", repo, what, seen.refusals[0]);
        return structuredClone(saved.value) as T;
      }
      return value;
    }
    if (generationOf(repoKey) === startedAt && version != null && version === pullVersions.get(versionKey)) {
      setBounded(lastAnswers, key, {
        version,
        at: now(),
        answeredBy: seen.answeredBy,
        value: structuredClone(value),
      }, LAST_ANSWERS_MAX_ENTRIES);
    }
    return value;
  };

  /**
   * Joins or reuses a read of `what` (for example `status:<sha>`) in `repo`.
   * A joiner gets what the read saw (its refusals and credentials) as if it
   * had run it; a read a refusal degraded is not reused.
   */
  const shared = <T>(repo: GitHubRepoRef, what: string, load: () => Promise<T>): Promise<T> =>
    joinKeyedGithubRead<T>(sharedReads, `${githubRepoKey(repo)}|${what}`, load);

  /**
   * A shared PR read with the version known when it started: a caller that
   * joins it, or reuses it within the 5 s, gets that version, not the one
   * known by then. A PR's first read starts with none known and reads the
   * pull itself (commits, runs and status need the head), so it takes the one
   * known when it ended: a head that moves during that first read is the one
   * case this cannot tell apart.
   */
  const sharedVersioned = <T>(
    repo: GitHubRepoRef,
    prNumber: number,
    what: string,
    load: () => Promise<T>,
  ): Promise<VersionedAnswer<T>> => shared(repo, what, async () => {
    const versionKey = `${githubRepoKey(repo)}#${prNumber}`;
    const versionAtStart = pullVersions.get(versionKey) ?? null;
    const value = await load();
    return { value, version: versionAtStart ?? pullVersions.get(versionKey) ?? null };
  });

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
      // Hands on who read it, so an answer saved from this one names them.
      passGithubReadSeen({ refusals: [], answeredBy: known.answeredBy, refusedBy: [] });
      return structuredClone(known.value) as T;
    }
    const startedAt = generationOf(repoKey);
    // Callers that ask for the same answer about the same pull while it is
    // being read join that read instead of starting their own.
    const value = await joinGithubRead((start) => quietInFlight.read(`${key}|${fingerprint ?? ""}|${startedAt}`, async () => {
      const watched = await start();
      if (generationOf(repoKey) !== startedAt) return watched;
      const { value: loaded, seen } = watched;
      if (fingerprint && loaded != null && seen.refusals.length === 0 && settled(loaded)) {
        setBounded(quietReuse, key, {
          fingerprint,
          at: now(),
          value: structuredClone(loaded),
          answeredBy: seen.answeredBy,
        }, QUIET_REUSE_MAX_ENTRIES);
      } else {
        quietReuse.delete(key);
      }
      return watched;
    }) as Promise<GithubWatchedRead<T>>, load);
    return structuredClone(value) as T;
  };

  return {
    shared,
    whileQuiet,

    /** The PR's current version, from every pull record the service reads. */
    notePull(repo: GitHubRepoRef, prNumber: number, pull: unknown): void {
      const version = pullVersion(pull);
      if (version) setBounded(pullVersions, `${githubRepoKey(repo)}#${prNumber}`, version, PULL_VERSIONS_MAX_ENTRIES);
    },

    /**
     * One PR read shared by every caller (any window, pin or the web client):
     * joined while in flight, reused for 5 s. Each caller gets its own copy.
     */
    async readShared<T>(repo: GitHubRepoRef, prNumber: number, what: string, load: () => Promise<T>): Promise<T> {
      const key = `${what}:${prNumber}`;
      return structuredClone(await answerFromSavedOnRefusal(repo, prNumber, key, () => sharedVersioned(repo, prNumber, key, load)));
    },

    /**
     * A PR read that moves only when the pull's record does (its files, its
     * commit list): kept while `readPull` returns an unchanged record, shared
     * for 5 s when the record cannot be read for another reason. A refused
     * pull read sends nothing more: the saved answer answers, or the refusal.
     */
    async readWhilePullQuiet<T>(
      repo: GitHubRepoRef,
      prNumber: number,
      what: string,
      readPull: () => Promise<unknown>,
      load: () => Promise<T>,
    ): Promise<T> {
      const key = `${what}:${prNumber}`;
      return await answerFromSavedOnRefusal(repo, prNumber, key, async () => {
        const pull = await readPull().catch((error: unknown) => {
          if (githubAuthFailureKindOf(error) === "rate_limited") throw error;
          warnOnce(`pull|${githubRepoKey(repo)}|${key}`, "prs.github_read_pull_unavailable", repo, key, error);
          return null;
        });
        // Kept while the pull's record holds, so the answer is of that record's version.
        return pull
          ? { value: await whileQuiet(repo, key, pull, load), version: pullVersion(pull) }
          : await sharedVersioned(repo, prNumber, key, load);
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

    /**
     * Drops every shared, quiet and saved answer: a PR write or a snapshot
     * invalidation. A GitHub sign-in change needs no call: saved answers are
     * bound to the users who read them (see above).
     */
    clearLive(): void {
      generation += 1;
      sharedReads.clear();
      quietReuse.clear();
      lastAnswers.clear();
    },
  };
}

export type PrGithubReadCache = ReturnType<typeof createPrGithubReadCache>;
