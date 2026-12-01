import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCachedMcpRegistry } from "./mcpRegistryCache";

const OLD = "repo:github.com/acme/project";
const NEW = "repo:github.com/acme/renamed";
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/**
 * MCP servers switched off for one project are filed under its repository's
 * address. After a rename (acme/project became acme/renamed) a checkout of the
 * renamed repository still has them off: they must not start in its chats.
 */
describe("MCP servers switched off for a project", () => {
  it.each([
    { label: "with the account's list, a renamed checkout keeps them off", list: true, off: ["github"] },
    { label: "without a list, only the checkout's own address counts (as before)", list: false, off: [] },
  ])("$label", ({ list, off }) => {
    const home = tempDir("ade-mcp-off-home-");
    vi.stubEnv("ADE_HOME", home);
    fs.writeFileSync(path.join(home, "account-settings.json"), JSON.stringify({
      accountUserId: "user_a",
      settings: { [`${OLD}\u0000mcp.off`]: { scope: OLD, key: "mcp.off", value: ["github"], updatedAt: "2026-11-01T00:00:00.000Z" } },
    }));
    if (list) {
      const found = { status: "found", repoId: 42, checkedAt: Date.now() - 60_000, foundAt: Date.now() - 60_000, failures: 0, nextAt: Date.now() + 3_600_000 };
      fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
        version: 1, userId: "user_a", cursor: 1,
        projects: { ap_1: { id: "ap_1", host: "github.com", repoId: 42, repoKey: NEW, owner: "acme", name: "renamed", defaultBranch: null, addedAt: 0, removedAt: null, mergedInto: null, aliases: [OLD, NEW], copies: [] } },
        firstFill: null, fills: {}, published: null, publishFailures: null, mainCheckouts: [], repoLookups: { [NEW]: found },
      }));
    }
    const projectRoot = tempDir("ade-mcp-off-project-");
    fs.mkdirSync(path.join(projectRoot, ".git"));
    fs.writeFileSync(path.join(projectRoot, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/acme/renamed.git\n');

    const registry = readCachedMcpRegistry(home, projectRoot);
    expect(registry.cached?.off.project).toEqual(off);
    // A change here is saved to the repository's current address.
    expect(registry.repoScope).toBe(NEW);
  });
});
