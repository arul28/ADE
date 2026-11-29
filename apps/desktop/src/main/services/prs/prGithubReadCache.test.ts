import { describe, expect, it, vi } from "vitest";
import type { GitHubRepoRef } from "../../../shared/types";
import { createPrGithubReadCache } from "./prGithubReadCache";
import { GitHubRateLimitError } from "../github/githubRateLimit";
import { recordGithubCredentialSuccess, recordGithubOperationFailure } from "../github/githubCredentialHealth";

const REPO: GitHubRepoRef = { owner: "acme", name: "app" };

/** A settled pull: it fingerprints the quiet reuse without hiding it. */
const PULL = {
  updated_at: "2026-01-02T00:00:00Z",
  head: { sha: "head-sha" },
  base: { sha: "base-sha" },
  mergeable: true,
  mergeable_state: "clean",
};

describe("createPrGithubReadCache quiet reuse", () => {
  it("does not keep a read that started before a write cleared its repo", async () => {
    const cache = createPrGithubReadCache(() => 1_000);
    let answer: (value: { mergeStateStatus: string }) => void = () => {};
    const loaded = new Promise<{ mergeStateStatus: string }>((resolve) => {
      answer = resolve;
    });
    const inFlight = cache.whileQuiet(REPO, "merge:42", PULL, () => loaded);

    // A write lands while GitHub is still answering a read that began before it.
    cache.forgetRepo(REPO);
    answer({ mergeStateStatus: "STALE" });
    // The read that was already on the wire still answers its caller.
    await expect(inFlight).resolves.toEqual({ mergeStateStatus: "STALE" });

    // ...but its pre-write answer must not be kept: the next read asks GitHub.
    let loads = 0;
    const fresh = await cache.whileQuiet(REPO, "merge:42", PULL, async () => {
      loads += 1;
      return { mergeStateStatus: "FRESH" };
    });
    expect(loads).toBe(1);
    expect(fresh).toEqual({ mergeStateStatus: "FRESH" });
  });

  /** Two GitHub users signed in on this brain, one after the other. */
  type User = { source: "pat" | "gh"; token: string; capabilities: ["read"]; userLogin: string; id: number };
  const ALICE: User = { source: "pat", token: "read-cache-alice", capabilities: ["read"], userLogin: "alice", id: 1 };
  const BOB: User = { source: "gh", token: "read-cache-bob", capabilities: ["read"], userLogin: "bob", id: 2 };
  /** A read GitHub answers for `user`, as the GitHub service records it. */
  const answeredAs = <T,>(user: User, value: T) => async () => {
    recordGithubCredentialSuccess(user, new Headers());
    return value;
  };
  /** A read GitHub refuses for `user`'s spent quota, as the GitHub service records and throws it. */
  const refusal = (user: User) => {
    const message = `API rate limit exceeded for user ID ${user.id}.`;
    recordGithubOperationFailure(user, { kind: "rate_limited", message, retryAt: null }, null);
    return new GitHubRateLimitError(message, null);
  };
  /** A pull record at `head`: its head and base are the PR's version. */
  const pullAt = (head: string) => ({ ...PULL, head: { sha: head }, base: { sha: "base-sha" } });
  type Cache = ReturnType<typeof createPrGithubReadCache>;

  it.each<{ name: string; during?: (cache: Cache) => void; forget: (cache: Cache) => void; laterMs: number; answered: boolean }>([
    { name: "keeps the last answer", forget: () => {}, laterMs: 60_000, answered: true },
    { name: "never across a PR write or snapshot invalidation", forget: (cache: Cache) => cache.clearLive(), laterMs: 60_000, answered: false },
    { name: "never across a write or a Refresh of the repo", forget: (cache: Cache) => cache.forgetRepo(REPO), laterMs: 60_000, answered: false },
    { name: "never once the PR has a new head", forget: (cache: Cache) => cache.notePull(REPO, 42, pullAt("head-2")), laterMs: 60_000, answered: false },
    { name: "never once it is over an hour old", forget: () => {}, laterMs: 61 * 60_000, answered: false },
    // Another read learns of a new head while this one is still reading the old one.
    { name: "never under a head the read did not see", during: (cache: Cache) => cache.notePull(REPO, 42, pullAt("head-2")), forget: () => {}, laterMs: 60_000, answered: false },
  ])("answers a refused read from saved state: $name", async ({ during, forget, laterMs, answered }) => {
    let nowMs = 1_000;
    const warn = vi.fn();
    const cache = createPrGithubReadCache(() => nowMs, { logger: { warn } });
    cache.notePull(REPO, 42, pullAt("head-1"));
    await cache.readShared(REPO, 42, "files", async () => {
      const answer = await answeredAs(ALICE, ["a.ts"])();
      during?.(cache);
      return answer;
    });
    forget(cache);
    nowMs += laterMs;

    const read = cache.readShared(REPO, 42, "files", async () => { throw refusal(ALICE); });
    if (answered) {
      await expect(read).resolves.toEqual(["a.ts"]);
      expect(warn).toHaveBeenCalledWith("prs.github_read_answered_from_saved", expect.objectContaining({ read: "files:42" }));
    } else {
      await expect(read).rejects.toThrow(/rate limit/);
    }
  });

  it("never replays one GitHub user's answer to another", async () => {
    let nowMs = 1_000;
    const cache = createPrGithubReadCache(() => nowMs);
    cache.notePull(REPO, 42, pullAt("head-1"));
    await cache.readShared(REPO, 42, "files", answeredAs(ALICE, ["private.ts"]));
    nowMs += 60_000;

    // The person switched to Bob, whose quota is spent: Alice's answer stays hers.
    await expect(cache.readShared(REPO, 42, "files", async () => { throw refusal(BOB); })).rejects.toThrow(/user ID 2/);
    // Back on Alice, refused again: her own last answer stands.
    await expect(cache.readShared(REPO, 42, "files", async () => { throw refusal(ALICE); })).resolves.toEqual(["private.ts"]);
  });

  it("never keeps an answer a refusal degraded", async () => {
    let nowMs = 1_000;
    const cache = createPrGithubReadCache(() => nowMs);
    cache.notePull(REPO, 42, pullAt("head-1"));
    await cache.readShared(REPO, 42, "commits", answeredAs(ALICE, [{ sha: "c1", checkStatus: "success" }]));
    nowMs += 60_000;

    // Resolves, but a best-effort step inside it was refused and read the checks as "none".
    const degraded = await cache.readShared(REPO, 42, "commits", async () => {
      void refusal(ALICE);
      return [{ sha: "c1", checkStatus: "none" }];
    });
    expect(degraded).toEqual([{ sha: "c1", checkStatus: "success" }]);

    // Refused outright later: the last good answer stands, not the degraded one.
    nowMs += 6_000;
    const later = await cache.readShared(REPO, 42, "commits", async () => { throw refusal(ALICE); });
    expect(later).toEqual([{ sha: "c1", checkStatus: "success" }]);
  });

  it("sends one read for callers that ask about the same pull while it is in flight", async () => {
    const cache = createPrGithubReadCache(() => 1_000);
    let loads = 0;
    let answer: (value: string[]) => void = () => {};
    const load = () => {
      loads += 1;
      return new Promise<string[]>((resolve) => { answer = resolve; });
    };
    // A pane that mounts again and again while GitHub is answering the first read.
    const callers = Array.from({ length: 5 }, () => cache.whileQuiet(REPO, "files:42", PULL, load));
    answer(["a.ts"]);
    const answers = await Promise.all(callers);

    expect(loads).toBe(1);
    expect(answers).toEqual(Array.from({ length: 5 }, () => ["a.ts"]));
    // Every caller gets its own copy.
    answers[0]!.push("changed.ts");
    expect(answers[1]).toEqual(["a.ts"]);
  });
});
