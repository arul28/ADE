import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProjectRegistry,
  deriveProjectId,
  isDisallowedProjectRoot,
  recordLocalProjectDatabaseIdentity,
} from "./projectRegistry";
import { createTestDirectoryLink, removeTestTree } from "../../test/filesystem";

const spawnSyncMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawnSync: spawnSyncMock,
}));

const tempRoots = new Set<string>();

function makeTempRoot(prefix = "ade-project-registry-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.add(root);
  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of tempRoots) {
    await removeTestTree(root);
  }
  tempRoots.clear();
});

describe("ProjectRegistry", () => {
  beforeEach(() => {
    spawnSyncMock.mockReset();
    spawnSyncMock.mockReturnValue({ status: 1, stdout: "" });
  });

  it.each([
    ["folder", "brain", false],
    ["database", "brain", false],
    ["folder", "desktop", false],
    ["database", "desktop", false],
    // An older ADE on the same machine rewrites projects.json with only the
    // fields it knows; the record that the database existed must survive.
    ["database", "brain", true],
  ] as const)("blocks recreating initialized project data after losing its %s (%s, older ADE rewrote projects.json: %s) and accepts restoration", (missing, opener, olderAdeRewrites) => {
    const root = makeTempRoot();
    const projectRoot = path.join(root, "project");
    fs.mkdirSync(projectRoot);
    const registryDir = path.join(root, "machine");
    const layout = { adeDir: registryDir, projectsPath: path.join(registryDir, "projects.json") } as any;
    const registry = new ProjectRegistry(layout);
    const record = registry.add(projectRoot);
    const adeDir = path.join(projectRoot, ".daex");
    const dbPath = path.join(adeDir, "ade.db");
    fs.writeFileSync(dbPath, "fixture");
    if (opener === "desktop") {
      vi.stubEnv("ADE_HOME", registryDir);
      recordLocalProjectDatabaseIdentity(projectRoot);
    } else {
      registry.touch(record.projectId);
    }
    if (olderAdeRewrites) {
      const file = JSON.parse(fs.readFileSync(layout.projectsPath, "utf8"));
      file.projects = file.projects.map((project: Record<string, unknown>) => ({
        projectId: project.projectId,
        rootPath: project.rootPath,
        displayName: project.displayName,
        addedAt: project.addedAt,
        lastOpenedAt: project.lastOpenedAt,
        gitOriginUrl: project.gitOriginUrl,
        catalogVisibility: project.catalogVisibility,
        registrationSource: project.registrationSource,
      }));
      fs.writeFileSync(layout.projectsPath, JSON.stringify(file));
    }
    const source = missing === "folder" ? adeDir : dbPath;
    const saved = path.join(root, "saved");
    fs.renameSync(source, saved);
    // Re-read from disk as a restarted brain would.
    const restarted = new ProjectRegistry(layout);
    expect(() => restarted.assertProjectDataAvailable(restarted.get(record.projectId))).toThrowError(expect.objectContaining({ code: "project_data_missing" }));
    expect(() => restarted.add(projectRoot)).toThrowError(expect.objectContaining({ code: "project_data_missing" }));
    expect(fs.existsSync(source)).toBe(false);
    fs.renameSync(saved, source);
    expect(() => restarted.add(projectRoot)).not.toThrow();
    expect(fs.readFileSync(dbPath, "utf8")).toBe("fixture");
  });

  it("migrates v1 records by desktop membership or Git-root existence", () => {
    const homeDir = makeTempRoot("ade-project-registry-v2-");
    const registryDir = path.join(homeDir, ".ade-runtime");
    const desktopRecentRoot = path.join(homeDir, "offline-recent");
    const gitRoot = path.join(homeDir, "smoke");
    const nonGitRoot = path.join(homeDir, "important-project");
    const missingRoot = path.join(homeDir, "missing-project");
    fs.mkdirSync(path.join(gitRoot, ".git"), { recursive: true });
    fs.mkdirSync(nonGitRoot, { recursive: true });
    fs.mkdirSync(registryDir, { recursive: true });
    const projectsPath = path.join(registryDir, "projects.json");
    fs.writeFileSync(
      projectsPath,
      `${JSON.stringify({
        version: 1,
        projects: [desktopRecentRoot, gitRoot, nonGitRoot, missingRoot].map(
          (rootPath, index) => ({
            projectId: `legacy-${index}`,
            rootPath,
            displayName: path.basename(rootPath),
            addedAt: index + 1,
            lastOpenedAt: index + 10,
            gitOriginUrl: null,
          }),
        ),
      })}\n`,
      "utf8",
    );
    const registry = new ProjectRegistry(
      {
        adeDir: registryDir,
        projectsPath,
        secretsDir: path.join(registryDir, "secrets"),
        sockDir: path.join(registryDir, "sock"),
        socketPath: path.join(registryDir, "sock", "ade.sock"),
        desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
        binDir: path.join(registryDir, "bin"),
        runtimeDir: path.join(registryDir, "runtime"),
      },
      { legacyRecentProjectRoots: [desktopRecentRoot] },
    );

    registry.list();

    expect(registry.findByRootPath(desktopRecentRoot)).toMatchObject({
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    expect(registry.findByRootPath(gitRoot)).toMatchObject({
      catalogVisibility: "recent",
      registrationSource: "runtime-auto",
    });
    expect(registry.findByRootPath(nonGitRoot)).toMatchObject({
      catalogVisibility: "system",
    });
    expect(registry.findByRootPath(missingRoot)).toMatchObject({
      catalogVisibility: "system",
    });
    expect(JSON.parse(fs.readFileSync(projectsPath, "utf8"))).toMatchObject({
      version: 2,
    });
  });

  it("rejects an unknown registry version without rewriting it", () => {
    const homeDir = makeTempRoot("ade-project-registry-future-");
    const registryDir = path.join(homeDir, ".ade-runtime");
    const projectsPath = path.join(registryDir, "projects.json");
    fs.mkdirSync(registryDir, { recursive: true });
    const futureRegistry = `${JSON.stringify({
      version: 3,
      projects: [{ rootPath: "/future", futureMetadata: "preserve-me" }],
    })}\n`;
    fs.writeFileSync(projectsPath, futureRegistry, "utf8");
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath,
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });

    expect(() => registry.list()).toThrow("Unsupported project registry version: 3");
    expect(fs.readFileSync(projectsPath, "utf8")).toBe(futureRegistry);
  });

  it("does not resurrect a forgotten project during system registration", () => {
    const homeDir = makeTempRoot("ade-project-registry-forget-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    fs.mkdirSync(projectRoot, { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    const visible = registry.add(projectRoot, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    // An automatic registration (an `ade` command in the folder) keeps how
    // an opened project got its place; the account project sync reads it.
    expect(registry.add(projectRoot, { catalogVisibility: "system", registrationSource: "runtime-auto" }))
      .toMatchObject({ catalogVisibility: "recent", registrationSource: "desktop" });
    registry.setCatalogVisibilityByRootPath(projectRoot, "system", "desktop");

    const automatic = registry.add(projectRoot, {
      catalogVisibility: "system",
      registrationSource: "runtime-auto",
    });

    expect(visible.catalogVisibility).toBe("recent");
    expect(automatic).toMatchObject({
      catalogVisibility: "system",
      registrationSource: "runtime-auto",
    });
    expect(registry.listRecent()).toEqual([]);
  });

  it("does not rewrite the registry when catalog metadata already matches", () => {
    const homeDir = makeTempRoot("ade-project-registry-noop-visibility-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    fs.mkdirSync(projectRoot, { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    const registered = registry.add(projectRoot, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    const writeFileSync = vi.spyOn(fs, "writeFileSync");

    const unchanged = registry.setCatalogVisibilityByRootPath(
      projectRoot,
      "recent",
      "desktop",
    );

    expect(unchanged).toEqual(registered);
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("rejects registering the user home directory", () => {
    const homeDir = makeTempRoot("ade-project-registry-home-");
    vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    const registry = new ProjectRegistry({
      adeDir: path.join(homeDir, ".ade-runtime"),
      projectsPath: path.join(homeDir, ".ade-runtime", "projects.json"),
      secretsDir: path.join(homeDir, ".ade-runtime", "secrets"),
      sockDir: path.join(homeDir, ".ade-runtime", "sock"),
      socketPath: path.join(homeDir, ".ade-runtime", "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(homeDir, ".ade-runtime", "sock", "desktop-bridge.sock"),
      binDir: path.join(homeDir, ".ade-runtime", "bin"),
      runtimeDir: path.join(homeDir, ".ade-runtime", "runtime"),
    });

    expect(isDisallowedProjectRoot(homeDir)).toBe(true);
    expect(() => registry.add(homeDir)).toThrow(/Refusing to register/);

    // A Windows profile seen from WSL looks like a project with a `.ade` folder.
    const otherInstall = path.join(path.dirname(homeDir), `${path.basename(homeDir)}-windows-profile`);
    fs.mkdirSync(path.join(otherInstall, ".ade"), { recursive: true });
    fs.writeFileSync(path.join(otherInstall, ".ade", "projects.json"), "{}\n");
    expect(() => registry.add(otherInstall)).toThrow(/Refusing to register/);
    expect(fs.readdirSync(path.join(otherInstall, ".ade"))).toEqual(["projects.json"]);

    // A DAEX Cloud Mac drive root (`~/drive`) holds template scripts in `.daex/{boot,env}.sh`
    // and the machine's own `ADE_HOME` at `.ade` — never a project root.
    const cloudDrive = path.join(path.dirname(homeDir), `${path.basename(homeDir)}-cloud-drive`);
    try {
      fs.mkdirSync(path.join(cloudDrive, ".daex"), { recursive: true });
      fs.writeFileSync(path.join(cloudDrive, ".daex", "boot.sh"), "#!/bin/bash\n");
      fs.writeFileSync(path.join(cloudDrive, ".daex", "env.sh"), "# env\n");
      expect(isDisallowedProjectRoot(cloudDrive)).toBe(true);
      expect(() => registry.add(cloudDrive)).toThrow(/Refusing to register/);
    } finally {
      fs.rmSync(otherInstall, { recursive: true, force: true });
      fs.rmSync(cloudDrive, { recursive: true, force: true });
    }
  });

  // Two brains with different device ids writing one project database corrupt
  // it, so a dev test machine's home (marked by its launcher) stays out of
  // every project the installed ADE serves, and out when it can't tell.
  it.each([
    { refused: "the installed ADE's project", target: ["work", "repo"], damageInstalledRegistry: false, error: /already uses/ },
    { refused: "a folder inside it", target: ["work", "repo", "packages", "web"], damageInstalledRegistry: false, error: /already uses/ },
    { refused: "any project while the installed registry is unreadable", target: ["work", "another-clone"], damageInstalledRegistry: true, error: /cannot check which projects/ },
  ])("a dev test machine refuses $refused and keeps it out of its registry", ({ target, damageInstalledRegistry, error }) => {
    // `.native`: on Windows the temp folder can come back in 8.3 form
    // (RUNNER~1) from `realpathSync` but long from the registry's own
    // normalization; the native resolver gives the one the registry stores.
    const homeDir = fs.realpathSync.native(makeTempRoot("ade-dev-test-machine-home-"));
    vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    const installedProject = path.join(homeDir, "work", "repo");
    const clone = path.join(homeDir, "work", "repo-dev-clone");
    fs.mkdirSync(path.join(installedProject, "packages", "web"), { recursive: true });
    fs.mkdirSync(clone, { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".ade"), { recursive: true });
    const installedProjects = JSON.stringify({ version: 2, projects: [{ projectId: "installed", rootPath: installedProject }] });
    fs.writeFileSync(path.join(homeDir, ".ade", "projects.json"), installedProjects);
    const adeDir = path.join(homeDir, ".ade-dev-machine-dev");
    fs.mkdirSync(adeDir, { recursive: true });
    fs.writeFileSync(path.join(adeDir, "dev-test-machine.json"), "{}\n");
    const registry = new ProjectRegistry({ adeDir, projectsPath: path.join(adeDir, "projects.json") } as any);

    // Its own clone is fine while the installed list can be read.
    expect(registry.add(clone).rootPath).toBe(clone);
    if (damageInstalledRegistry) fs.writeFileSync(path.join(homeDir, ".ade", "projects.json"), "{\"projects\": [");
    const refusedRoot = path.join(homeDir, ...target);
    fs.mkdirSync(refusedRoot, { recursive: true });

    expect(() => registry.add(refusedRoot)).toThrow(error);
    expect(registry.list().map((record) => record.rootPath)).toEqual([clone]);
    expect(fs.existsSync(path.join(refusedRoot, ".ade"))).toBe(false);
  });

  it("filters already-persisted user home entries from project lists", () => {
    const homeDir = makeTempRoot("ade-project-registry-home-");
    const rawProjectRoot = path.join(homeDir, "Projects", "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    fs.mkdirSync(rawProjectRoot, { recursive: true });
    const projectRoot = fs.realpathSync.native(rawProjectRoot);
    fs.mkdirSync(registryDir, { recursive: true });
    vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    const projectsPath = path.join(registryDir, "projects.json");
    fs.writeFileSync(
      projectsPath,
      `${JSON.stringify({
        version: 1,
        projects: [
          {
            projectId: deriveProjectId(homeDir),
            rootPath: homeDir,
            displayName: "admin",
          },
          {
            projectId: deriveProjectId(projectRoot),
            rootPath: projectRoot,
            displayName: "ADE",
          },
        ],
      })}\n`,
      "utf8",
    );
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath,
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });

    expect(registry.list().map((project) => project.rootPath)).toEqual([
      projectRoot,
    ]);
  });

  it("registers an ADE-managed lane worktree as the parent project", () => {
    const homeDir = makeTempRoot("ade-project-registry-worktree-");
    const rawProjectRoot = path.join(homeDir, "ADE");
    fs.mkdirSync(path.join(rawProjectRoot, ".ade"), { recursive: true });
    const projectRoot = fs.realpathSync.native(rawProjectRoot);
    const worktreeRoot = path.join(projectRoot, ".ade", "worktrees", "feature-a");
    fs.mkdirSync(path.join(worktreeRoot, "apps", "desktop"), { recursive: true });
    const registryDir = path.join(homeDir, ".ade-runtime");
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });

    const registered = registry.add(path.join(worktreeRoot, "apps", "desktop"));

    expect(registered.rootPath).toBe(projectRoot);
    expect(registered.projectId).toBe(deriveProjectId(projectRoot));
    expect(fs.existsSync(path.join(worktreeRoot, ".ade"))).toBe(false);
  });

  it("derives the same project id for symlink aliases", () => {
    const homeDir = makeTempRoot("ade-project-registry-alias-");
    const rawProjectRoot = path.join(homeDir, "ADE");
    const aliasRoot = path.join(homeDir, "ADE-link");
    fs.mkdirSync(rawProjectRoot, { recursive: true });
    const projectRoot = fs.realpathSync.native(rawProjectRoot);
    createTestDirectoryLink(projectRoot, aliasRoot);

    expect(deriveProjectId(aliasRoot)).toBe(deriveProjectId(projectRoot));
  });

  it("does not refresh git origin while touching a registered project", () => {
    const homeDir = makeTempRoot("ade-project-registry-touch-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    // A checkout: the origin read starts git only inside one.
    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    spawnSyncMock.mockReturnValueOnce({
      status: 0,
      stdout: "git@github.com:arul28/ADE.git\n",
    });
    const registered = registry.add(projectRoot);
    spawnSyncMock.mockClear();

    const touched = registry.touch(registered.projectId);

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(touched.gitOriginUrl).toBe("git@github.com:arul28/ADE.git");
  });

  it("preserves git origin when an already-registered project is added again", () => {
    const homeDir = makeTempRoot("ade-project-registry-readd-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    // A checkout: the origin read starts git only inside one.
    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    spawnSyncMock.mockReturnValueOnce({
      status: 0,
      stdout: "git@github.com:arul28/ADE.git\n",
    });
    registry.add(projectRoot);
    spawnSyncMock.mockClear();

    const updated = registry.add(projectRoot);

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(updated.gitOriginUrl).toBe("git@github.com:arul28/ADE.git");
  });

  it("backfills git origin on re-add once the checkout's git config changes", () => {
    const homeDir = makeTempRoot("ade-project-registry-readd-null-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    // A checkout: the origin read starts git only inside one.
    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    registry.add(projectRoot);
    // git's answer stands until a config file it reads changes; this one gains
    // a config (no origin in it, so git is asked again).
    fs.writeFileSync(path.join(projectRoot, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    spawnSyncMock.mockClear();
    spawnSyncMock.mockReturnValueOnce({
      status: 0,
      stdout: "git@github.com:arul28/ADE.git\n",
    });

    const updated = registry.add(projectRoot);

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    expect(updated.gitOriginUrl).toBe("git@github.com:arul28/ADE.git");
  });

  it("lists the origin from the config file alone, for a project saved without one or with an origin that changed since", () => {
    // Other machines learn which repository a project is from this list, so a
    // record saved before the origin existed must not answer "none" forever.
    const homeDir = makeTempRoot("ade-project-registry-list-origin-");
    const projectRoot = path.join(homeDir, "ADE");
    const registryDir = path.join(homeDir, ".ade-runtime");
    fs.mkdirSync(projectRoot, { recursive: true });
    const registry = new ProjectRegistry({
      adeDir: registryDir,
      projectsPath: path.join(registryDir, "projects.json"),
      secretsDir: path.join(registryDir, "secrets"),
      sockDir: path.join(registryDir, "sock"),
      socketPath: path.join(registryDir, "sock", "ade.sock"),
      desktopBridgeSocketPath: path.join(registryDir, "sock", "desktop-bridge.sock"),
      binDir: path.join(registryDir, "bin"),
      runtimeDir: path.join(registryDir, "runtime"),
    });
    const registered = registry.add(projectRoot);
    expect(registry.get(registered.projectId)?.gitOriginUrl ?? null).toBeNull();

    fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, ".git", "config"), [
      "[core]",
      "\trepositoryformatversion = 0",
      "[remote \"origin\"]",
      "\turl = https://github.com/arul28/ADE.git",
      "[extensions]",
      "\tworktreeConfig = true",
      "",
    ].join("\n"));
    spawnSyncMock.mockClear();

    expect(registry.get(registered.projectId)?.gitOriginUrl).toBe("https://github.com/arul28/ADE.git");
    expect(spawnSyncMock).not.toHaveBeenCalled();

    // Saved with that origin, then the repository is renamed on GitHub and the
    // config gets the new address. This config has per-worktree config, which
    // can override the origin, so only git can settle it: the list keeps the
    // saved origin (it never starts git), and the next registration asks git
    // (at most once per checkout every 10 minutes) and saves its answer.
    spawnSyncMock.mockReturnValue({ status: 0, stdout: "https://github.com/arul28/ADE.git\n" });
    registry.add(projectRoot);
    const configPath = path.join(projectRoot, ".git", "config");
    fs.writeFileSync(configPath, fs.readFileSync(configPath, "utf8").replace("arul28/ADE.git", "arul28/DAEX.git"));
    spawnSyncMock.mockReturnValue({ status: 0, stdout: "https://github.com/arul28/DAEX.git\n" });
    spawnSyncMock.mockClear();
    const startMs = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(startMs + 60_000);
    expect(registry.get(registered.projectId)?.gitOriginUrl).toBe("https://github.com/arul28/ADE.git");
    expect(spawnSyncMock).not.toHaveBeenCalled();

    clock.mockReturnValue(startMs + 11 * 60_000);
    registry.add(projectRoot);
    const savedOrigin = () => (JSON.parse(fs.readFileSync(path.join(registryDir, "projects.json"), "utf8")) as {
      projects: Array<{ projectId: string; gitOriginUrl: string | null }>;
    }).projects.find((record) => record.projectId === registered.projectId)?.gitOriginUrl;
    expect(savedOrigin()).toBe("https://github.com/arul28/DAEX.git");
    expect(registry.get(registered.projectId)?.gitOriginUrl).toBe("https://github.com/arul28/DAEX.git");

    // A config file that settles the origin alone is listed as it is now,
    // before any registration, with no git.
    fs.writeFileSync(configPath, "[remote \"origin\"]\n\turl = https://github.com/arul28/Renamed.git\n");
    spawnSyncMock.mockClear();
    clock.mockReturnValue(startMs + 12 * 60_000);
    expect(registry.get(registered.projectId)?.gitOriginUrl).toBe("https://github.com/arul28/Renamed.git");
    expect(spawnSyncMock).not.toHaveBeenCalled();

    // Account links follow the checkout only while its origin names the same
    // repository: a case-only change keeps them; another repository (which no
    // account list joins) drops them, so work meant for the old one can't land here.
    const registryPath = path.join(registryDir, "projects.json");
    const link = (origin: string) => {
      const file = JSON.parse(fs.readFileSync(registryPath, "utf8")) as { projects: Array<Record<string, unknown>> };
      for (const record of file.projects) {
        if (record.projectId !== registered.projectId) continue;
        Object.assign(record, {
          gitOriginUrl: origin,
          githubRepoId: 42,
          accountProjectId: `ap_${"a".repeat(32)}`,
          accountProjectUserId: "user-1",
        });
      }
      fs.writeFileSync(registryPath, JSON.stringify(file));
    };
    link("https://github.com/arul28/renamed.git");
    clock.mockReturnValue(startMs + 13 * 60_000);
    expect(registry.get(registered.projectId)).toMatchObject({ accountProjectId: `ap_${"a".repeat(32)}`, githubRepoId: 42 });

    link("https://github.com/someone-else/other.git");
    clock.mockReturnValue(startMs + 14 * 60_000);
    const moved = registry.get(registered.projectId);
    expect(moved?.gitOriginUrl).toBe("https://github.com/arul28/Renamed.git");
    expect(moved?.accountProjectId).toBeUndefined();
    expect(moved?.githubRepoId).toBeUndefined();

    // Account sync then links the checkout to its new repository, saving the
    // origin it worked the links out for: they show from then on.
    registry.setAccountLinks([{
      projectId: registered.projectId,
      githubRepoId: 77,
      accountProjectId: `ap_${"b".repeat(32)}`,
      accountProjectUserId: "user-1",
      gitOriginUrl: moved!.gitOriginUrl,
    }]);
    clock.mockReturnValue(startMs + 15 * 60_000);
    expect(registry.get(registered.projectId)).toMatchObject({ accountProjectId: `ap_${"b".repeat(32)}`, githubRepoId: 77 });

    // A sync that read the list before the origin changed brings links worked
    // out for the old origin: they are skipped, and the origin is not put back.
    registry.setAccountLinks([{
      projectId: registered.projectId,
      githubRepoId: 9,
      accountProjectId: `ap_${"d".repeat(32)}`,
      accountProjectUserId: "user-1",
      gitOriginUrl: "https://github.com/someone-else/other.git",
    }]);
    clock.mockReturnValue(startMs + 16 * 60_000);
    expect(registry.get(registered.projectId)).toMatchObject({
      gitOriginUrl: "https://github.com/arul28/Renamed.git",
      accountProjectId: `ap_${"b".repeat(32)}`,
      githubRepoId: 77,
    });
  });

  it("sends a repository key to this machine's one checkout of it, and never guesses between two", () => {
    const root = makeTempRoot();
    const registryDir = path.join(root, "machine");
    const layout = { adeDir: registryDir, projectsPath: path.join(registryDir, "projects.json") } as any;
    const registry = new ProjectRegistry(layout);
    const checkout = (name: string, origin: string) => {
      const projectRoot = path.join(root, name);
      fs.mkdirSync(path.join(projectRoot, ".git"), { recursive: true });
      fs.writeFileSync(path.join(projectRoot, ".git", "config"), `[remote "origin"]\n\turl = ${origin}\n`);
      return registry.add(projectRoot).projectId;
    };
    const only = checkout("only", "git@github.com:Owner/Only.git");
    const first = checkout("twice-a", "https://github.com/owner/twice.git");
    checkout("twice-b", "https://github.com/owner/twice");

    expect([
      registry.resolveRepositoryProjectId("github.com/owner/only"),
      registry.resolveRepositoryProjectId("github.com/owner/twice"),
      registry.resolveRepositoryProjectId("github.com/owner/missing"),
      registry.resolveRepositoryProjectId(first),
    ]).toEqual([only, null, null, null]);
  });

  describe("writers in other processes", () => {
    function makeRegistry(prefix: string) {
      const root = makeTempRoot(prefix);
      const registryDir = path.join(root, "machine");
      fs.mkdirSync(registryDir, { recursive: true });
      const layout = { adeDir: registryDir, projectsPath: path.join(registryDir, "projects.json") } as any;
      const makeProject = (name: string) => {
        const dir = path.join(root, name);
        fs.mkdirSync(dir);
        // `.native` expands Windows short names (RUNNER~1), as the registry does.
        return fs.realpathSync.native(dir);
      };
      return { layout, registry: new ProjectRegistry(layout), makeProject };
    }

    it("keeps a project another process added while this one waited for the list", async () => {
      const { layout, registry, makeProject } = makeRegistry("ade-project-registry-race-");
      const theirs = makeProject("theirs");
      const ours = makeProject("ours");
      // Another ADE process (the CLI, a second brain) mid-write: it holds the
      // lock, has read the list, and writes its copy plus its project a moment
      // later. Before the lock, this process wrote over it, or it over us.
      const { spawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
      const childScript = `
        const fs = require("node:fs");
        const [projectsPath, rootPath, projectId] = process.argv.slice(1);
        const lockPath = projectsPath + ".lock";
        const fd = fs.openSync(lockPath, "wx");
        fs.writeFileSync(fd, JSON.stringify({ id: "child", pid: process.pid }));
        let copy = { version: 2, projects: [] };
        try { copy = JSON.parse(fs.readFileSync(projectsPath, "utf8")); } catch {}
        process.stdout.write("locked\\n");
        setTimeout(() => {
          copy.projects.push({ projectId, rootPath, displayName: "theirs", addedAt: 1, lastOpenedAt: 1,
            gitOriginUrl: null, catalogVisibility: "recent", registrationSource: "cli-explicit" });
          fs.writeFileSync(projectsPath, JSON.stringify(copy));
          fs.closeSync(fd);
          fs.unlinkSync(lockPath);
          process.exit(0);
        }, 300);
      `;
      const child = spawn(process.execPath, ["-e", childScript, layout.projectsPath, theirs, deriveProjectId(theirs)], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      await new Promise<void>((resolve, reject) => {
        child.stdout!.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("locked")) resolve();
        });
        child.once("exit", () => reject(new Error("the writer exited before it took the lock")));
      });

      registry.add(ours);
      expect(await exited).toBe(0);

      const roots = new ProjectRegistry(layout).list().map((record) => record.rootPath).sort();
      expect(roots).toEqual([ours, theirs].sort());
      expect(fs.existsSync(`${layout.projectsPath}.lock`)).toBe(false);
    });

    it("takes over a lock left by a crashed writer whose pid now belongs to a live process", () => {
      const { layout, registry, makeProject } = makeRegistry("ade-project-registry-stale-lock-");
      const project = makeProject("project");
      const lockPath = `${layout.projectsPath}.lock`;
      // The pid is alive (it is this test), so only the lock's age shows it is abandoned.
      fs.writeFileSync(lockPath, JSON.stringify({ id: "crashed-writer", pid: process.pid }));
      const minuteAgo = new Date(Date.now() - 60_000);
      fs.utimesSync(lockPath, minuteAgo, minuteAgo);

      const record = registry.add(project);

      expect(fs.existsSync(lockPath)).toBe(false);
      expect(new ProjectRegistry(layout).get(record.projectId)?.rootPath).toBe(project);
      const journal = fs.readFileSync(path.join(path.dirname(layout.projectsPath), "projects.journal.jsonl"), "utf8");
      expect(journal).toContain('"op":"add"');
      expect(journal).not.toContain('"lockWaitMs":null');
    });

    it("keeps an old project id working after the folder resolves to a new one", () => {
      const { layout, makeProject } = makeRegistry("ade-project-registry-id-change-");
      const project = makeProject("project");
      // A window or phone holds the id the list stored. The folder now
      // resolves differently, so its id is a different hash.
      const heldId = "project_000000000000000000c0ffee";
      fs.writeFileSync(layout.projectsPath, JSON.stringify({
        version: 2,
        projects: [{ projectId: heldId, rootPath: project, displayName: "project", addedAt: 1, lastOpenedAt: 1,
          gitOriginUrl: null, catalogVisibility: "recent", registrationSource: "desktop" }],
      }));
      const registry = new ProjectRegistry(layout);

      const [record] = registry.list();

      expect(record?.projectId).toBe(deriveProjectId(project));
      expect(record?.projectId).not.toBe(heldId);
      expect(registry.resolveMovedProjectId(heldId)).toBe(record?.projectId);
      // The next write stores the new id; the alias still answers for the old one.
      registry.touch(record!.projectId);
      expect(new ProjectRegistry(layout).resolveMovedProjectId(heldId)).toBe(record?.projectId);
    });
  });
});
