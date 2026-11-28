import { describe, expect, it } from "vitest";
import type { GitHubRepoRef } from "../../../shared/types";
import { createPrGithubReadCache } from "./prGithubReadCache";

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
