import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCachedMcpRegistry } from "./mcpRegistryCache";
import {
  mcpRegistryToCallerServers,
  nextUniqueMcpServerName,
  type McpRegistryServer,
} from "../../../shared/mcpRegistry";
import { defaultProjectScopeForMcpCatalogue, mcpCatalogueEntry } from "../../../shared/mcpCatalogue";
import { defaultProjectScopeForComposioApp } from "../../../shared/composioConnections";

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

describe("Vendor MCP multi-account naming and Computers/Projects scoping", () => {
  it("generates unique registry names and filters servers by computer, project, and personal chat scope", () => {
    const workSentry: McpRegistryServer = {
      name: "sentry",
      label: "Work Sentry",
      catalogueId: "sentry",
      transport: "http",
      url: "https://mcp.sentry.dev/mcp",
      envNames: [],
      headerNames: [],
      enabled: true,
      where: { mode: "only", machines: ["mac-work"] },
      projects: { mode: "only", projects: [OLD], personalChats: false },
    };
    const personalSentry: McpRegistryServer = {
      name: nextUniqueMcpServerName("sentry", "Personal", [workSentry.name]),
      label: "Personal Sentry",
      catalogueId: "sentry",
      transport: "http",
      url: "https://mcp.sentry.dev/mcp",
      envNames: [],
      headerNames: [],
      enabled: true,
      where: { mode: "only", machines: ["mac-home"] },
      projects: { mode: "all", projects: [], personalChats: true },
    };
    expect(personalSentry.name).toBe("sentry-personal");

    // Work computer in renamed repo matches Work Sentry via alias, never Personal Sentry.
    const workLaunch = mcpRegistryToCallerServers(
      [workSentry, personalSentry],
      { machine: [], project: [] },
      () => null,
      Date.now(),
      { machineKey: "mac-work", projectKeys: [NEW, OLD], isPersonalChat: false },
    );
    expect(Object.keys(workLaunch.servers ?? {})).toEqual(["sentry"]);

    // Work computer in a different project gets neither Sentry instance.
    const otherProjectLaunch = mcpRegistryToCallerServers(
      [workSentry, personalSentry],
      { machine: [], project: [] },
      () => null,
      Date.now(),
      { machineKey: "mac-work", projectKeys: ["repo:github.com/acme/other"], isPersonalChat: false },
    );
    expect(otherProjectLaunch.servers).toBeNull();

    // Home computer in a personal chat gets Personal Sentry only.
    const homePersonalLaunch = mcpRegistryToCallerServers(
      [workSentry, personalSentry],
      { machine: [], project: [] },
      () => null,
      Date.now(),
      { machineKey: "mac-home", projectKeys: [], isPersonalChat: true },
    );
    expect(Object.keys(homePersonalLaunch.servers ?? {})).toEqual(["sentry-personal"]);

    // Smart per-project defaults: Sentry & Asana default to current_project; Gmail & Notion default to all_projects.
    expect(defaultProjectScopeForMcpCatalogue(mcpCatalogueEntry("sentry")!)).toBe("current_project");
    expect(defaultProjectScopeForMcpCatalogue(mcpCatalogueEntry("notion")!)).toBe("all_projects");
    expect(defaultProjectScopeForComposioApp("asana")).toBe("current_project");
    expect(defaultProjectScopeForComposioApp("gmail")).toBe("all_projects");
  });
});
