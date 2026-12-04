import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalGithubRepoHere,
  githubRepoAliasesHere,
  sameRepositoryOnThisComputer,
} from "../../../ade-cli/src/services/projects/accountProjectAliases";
import type { AccountProjectView } from "./accountProject";
import { sameRepository } from "./repositoryAliases";

const OLD = "repo:github.com/acme/project";
const NEW = "repo:github.com/acme/renamed";
const FORK = "repo:github.com/someone/project";

function project(fields: Partial<AccountProjectView> & Pick<AccountProjectView, "id" | "repoKey" | "aliases">): AccountProjectView {
  return {
    host: "github.com", repoId: 42, owner: "acme", name: "renamed", defaultBranch: null, addedAt: 0,
    removedAt: null, mergedInto: null, copies: [], ...fields,
  };
}

const renamed = project({ id: "ap_1", repoKey: NEW, aliases: [OLD, NEW] });

/**
 * Two addresses are one repository only when one live account project with a
 * repository id lists both: everything filed under a repository's address (a
 * kept lane, a machine's copy, a share) joins across a rename by this rule,
 * and nothing else may join.
 */
describe("sameRepository", () => {
  it.each([
    { label: "the same address, in either form", left: "github.com/acme/project", right: OLD, projects: [], same: true },
    { label: "two addresses of one repository id", left: "github.com/acme/project", right: "github.com/acme/renamed", projects: [renamed], same: true },
    { label: "a fork with the same name", left: FORK, right: OLD, projects: [renamed, project({ id: "ap_2", repoId: 99, repoKey: FORK, aliases: [FORK] })], same: false },
    { label: "an address-only row (no repository id)", left: OLD, right: NEW, projects: [project({ id: "ap_1", repoId: null, repoKey: NEW, aliases: [OLD, NEW] })], same: false },
    { label: "a project merged away", left: OLD, right: NEW, projects: [project({ id: "ap_1", repoKey: NEW, aliases: [OLD, NEW], mergedInto: "ap_9" })], same: false },
    { label: "a project removed from the account", left: OLD, right: NEW, projects: [project({ id: "ap_1", repoKey: NEW, aliases: [OLD, NEW], removedAt: 1 })], same: false },
    { label: "no list (signed out, never read)", left: OLD, right: NEW, projects: null, same: false },
  ])("$label: $same", ({ left, right, projects, same }) => {
    expect(sameRepository(left, right, projects)).toBe(same);
    expect(sameRepository(right, left, projects)).toBe(same);
  });

  describe("with this computer's copy of the list", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      { label: "the signed-in account's list", owner: "user_a", same: true },
      { label: "a list another account left on this computer", owner: "user_b", same: false },
    ])("$label: $same", ({ owner, same }) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-repo-aliases-"));
      vi.stubEnv("ADE_HOME", home);
      fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
        version: 1, userId: owner, cursor: 3, projects: { ap_1: renamed },
        firstFill: null, fills: {}, published: null, publishFailures: null, mainCheckouts: [], repoLookups: {},
      }));
      try {
        expect(sameRepositoryOnThisComputer(OLD, NEW, "user_a")).toBe(same);
        expect(sameRepositoryOnThisComputer(OLD, NEW, null)).toBe(false);
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    });

    it("resolves canonical and alias GitHub repos only when lookups prove matching repoId with fresh proof", () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-repo-aliases-proof-"));
      vi.stubEnv("ADE_HOME", home);
      const now = Date.now();
      const writeState = (repoLookups: Record<string, { repoId: number; foundAt: number | null }>) => {
        fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
          version: 1,
          userId: "user_a",
          cursor: 3,
          projects: { ap_1: project({ id: "ap_1", repoKey: NEW, owner: "Acme", name: "Renamed", aliases: [OLD, NEW] }) },
          firstFill: null,
          fills: {},
          published: null,
          publishFailures: null,
          mainCheckouts: [],
          repoLookups,
        }));
      };
      try {
        // Without proof lookups, an old name does not join (prevents mixing with a reused old repo name).
        writeState({});
        expect(canonicalGithubRepoHere({ owner: "acme", name: "project" })).toEqual({ owner: "acme", name: "project" });
        expect(githubRepoAliasesHere({ owner: "acme", name: "project" })).toEqual([{ owner: "acme", name: "project" }]);

        // A stale proof or mismatched repoId on the old name also stays isolated.
        writeState({
          [NEW]: { repoId: 42, foundAt: now - 1000 },
          [OLD]: { repoId: 999, foundAt: now - 1000 },
        });
        expect(canonicalGithubRepoHere({ owner: "acme", name: "project" })).toEqual({ owner: "acme", name: "project" });
        expect(githubRepoAliasesHere({ owner: "acme", name: "renamed" })).toEqual([{ owner: "acme", name: "renamed" }]);

        // With matching repoId and fresh proof on the old address, both resolve cleanly.
        writeState({
          [NEW]: { repoId: 42, foundAt: now - 1000 },
          [OLD]: { repoId: 42, foundAt: now - 1000 },
        });
        expect(canonicalGithubRepoHere({ owner: "acme", name: "project" })).toEqual({ owner: "Acme", name: "Renamed" });
        expect(githubRepoAliasesHere({ owner: "acme", name: "project" })).toEqual([
          { owner: "Acme", name: "Renamed" },
          { owner: "acme", name: "project" },
        ]);
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    });
  });
});
