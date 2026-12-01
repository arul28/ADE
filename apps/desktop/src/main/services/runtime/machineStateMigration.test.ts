import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { MachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { ProjectRegistry } from "../../../../../ade-cli/src/services/projects/projectRegistry";
import {
  MACHINE_STATE_MIGRATION_MARKER,
  markMachineStateMigrationComplete,
  readMachineRegistryRecentProjects,
  runMachineStateMigration,
} from "./machineStateMigration";
import {
  MACHINE_TRUST_RESET_MARKER,
  MACHINE_TRUST_RESET_PENDING_MARKER,
  markMachineTrustResetComplete,
  runMachineTrustResetMigration,
} from "./machineTrustResetMigration";

function makeLayout(root: string): MachineAdeLayout {
  return {
    adeDir: root,
    projectsPath: path.join(root, "projects.json"),
    secretsDir: path.join(root, "secrets"),
    sockDir: path.join(root, "sock"),
    socketPath: path.join(root, "sock", "ade.sock"),
    desktopBridgeSocketPath: path.join(root, "sock", "desktop-bridge.sock"),
    binDir: path.join(root, "bin"),
    runtimeDir: path.join(root, "runtime"),
  };
}

function makeProject(root: string, name: string): string {
  const projectRoot = path.join(root, name);
  fs.mkdirSync(path.join(projectRoot, ".ade", "secrets"), { recursive: true });
  return fs.realpathSync.native(projectRoot);
}

describe("machine state migration", () => {
  it("skips work when the migration marker already exists", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const layout = makeLayout(path.join(root, ".ade-home"));
    fs.mkdirSync(layout.adeDir, { recursive: true });
    fs.writeFileSync(path.join(layout.adeDir, MACHINE_STATE_MIGRATION_MARKER), "done\n", "utf8");
    const add = vi.fn();

    const result = runMachineStateMigration({
      layout,
      recentProjects: [{ rootPath: "/missing", displayName: "Missing", lastOpenedAt: "2026-05-10T00:00:00.000Z" }],
      projectRegistry: { add },
    });

    expect(result).toMatchObject({ didRun: false, shouldShowNotice: false });
    expect(add).not.toHaveBeenCalled();
  });

  it("merges legacy sync secrets and registers valid recent projects", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const layout = makeLayout(path.join(root, ".ade-home"));
    fs.mkdirSync(layout.secretsDir, { recursive: true });
    fs.writeFileSync(
      path.join(layout.secretsDir, "sync-paired-devices.json"),
      `${JSON.stringify({ existing: { name: "Machine" } })}\n`,
      "utf8",
    );
    const projectA = makeProject(root, "project-a");
    const projectB = makeProject(root, "project-b");
    const missingAdeProject = path.join(root, "missing-ade");
    fs.mkdirSync(missingAdeProject, { recursive: true });
    fs.writeFileSync(path.join(projectA, ".ade", "secrets", "sync-bootstrap-token"), "token-a", "utf8");
    fs.writeFileSync(path.join(projectB, ".ade", "secrets", "sync-bootstrap-token"), "token-b", "utf8");
    fs.writeFileSync(path.join(projectB, ".ade", "secrets", "sync-pin.json"), "{\"pin\":\"123456\"}", "utf8");
    fs.writeFileSync(
      path.join(projectA, ".ade", "secrets", "sync-paired-devices.json"),
      `${JSON.stringify({ existing: { name: "Legacy" }, phoneA: { name: "Phone A" } })}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(projectB, ".ade", "secrets", "sync-paired-devices.json"),
      `${JSON.stringify({ phoneB: { name: "Phone B" } })}\n`,
      "utf8",
    );
    const projectRegistry = new ProjectRegistry(layout);
    const add = vi.spyOn(projectRegistry, "add");

    const result = runMachineStateMigration({
      layout,
      recentProjects: [
        { rootPath: projectA, displayName: "A", lastOpenedAt: "2026-05-10T00:00:00.000Z" },
        { rootPath: projectB, displayName: "B", lastOpenedAt: "2026-05-10T00:00:01.000Z" },
        { rootPath: missingAdeProject, displayName: "Missing", lastOpenedAt: "2026-05-10T00:00:02.000Z" },
      ],
      projectRegistry,
    });

    expect(result).toMatchObject({ didRun: true, shouldShowNotice: true });
    expect(fs.readFileSync(path.join(layout.secretsDir, "sync-bootstrap-token"), "utf8")).toBe("token-a");
    expect(fs.readFileSync(path.join(layout.secretsDir, "sync-pin.json"), "utf8")).toBe("{\"pin\":\"123456\"}");
    expect(JSON.parse(fs.readFileSync(path.join(layout.secretsDir, "sync-paired-devices.json"), "utf8"))).toEqual({
      existing: { name: "Machine" },
      phoneA: { name: "Phone A" },
      phoneB: { name: "Phone B" },
    });
    expect(add).toHaveBeenCalledWith(projectA, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    expect(add).toHaveBeenCalledWith(projectB, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    expect(add).not.toHaveBeenCalledWith(missingAdeProject);
    expect(projectRegistry.listRecent()).toEqual([
      expect.objectContaining({
        rootPath: projectA,
        catalogVisibility: "recent",
        registrationSource: "desktop",
      }),
      expect.objectContaining({
        rootPath: projectB,
        catalogVisibility: "recent",
        registrationSource: "desktop",
      }),
    ]);
    expect(fs.existsSync(path.join(layout.adeDir, MACHINE_STATE_MIGRATION_MARKER))).toBe(false);
  });

  it("seeds channel registries from stable machine projects", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const stableLayout = makeLayout(path.join(root, ".ade"));
    const alphaLayout = makeLayout(path.join(root, ".ade-alpha"));
    const projectA = makeProject(root, "project-a");
    const projectB = makeProject(root, "project-b");
    fs.mkdirSync(path.join(projectA, ".git"));
    fs.mkdirSync(path.join(projectB, ".git"));
    fs.mkdirSync(stableLayout.adeDir, { recursive: true });
    fs.writeFileSync(
      stableLayout.projectsPath,
      `${JSON.stringify({
        version: 1,
        projects: [
          {
            projectId: "project_a",
            rootPath: projectA,
            displayName: "Project A",
            addedAt: Date.parse("2026-05-10T00:00:00.000Z"),
            lastOpenedAt: Date.parse("2026-05-10T00:00:00.000Z"),
          },
          {
            projectId: "project_b",
            rootPath: projectB,
            displayName: "Project B",
            addedAt: Date.parse("2026-05-10T00:00:01.000Z"),
            lastOpenedAt: Date.parse("2026-05-10T00:00:01.000Z"),
          },
        ],
      })}\n`,
      "utf8",
    );
    const add = vi.fn();

    const result = runMachineStateMigration({
      layout: alphaLayout,
      recentProjects: [],
      projectRegistry: { add },
    });

    expect(result).toMatchObject({ didRun: true, shouldShowNotice: true });
    expect(add).toHaveBeenCalledWith(projectA, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
    expect(add).toHaveBeenCalledWith(projectB, {
      catalogVisibility: "recent",
      registrationSource: "desktop",
    });
  });

  it("exposes machine registry projects as startup recents", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const layout = makeLayout(path.join(root, ".ade"));
    const projectRoot = makeProject(root, "project-a");
    fs.mkdirSync(path.join(projectRoot, ".git"));
    fs.mkdirSync(layout.adeDir, { recursive: true });
    fs.writeFileSync(
      layout.projectsPath,
      `${JSON.stringify({
        version: 1,
        projects: [
          {
            projectId: "project_a",
            rootPath: projectRoot,
            displayName: "Project A",
            addedAt: Date.parse("2026-05-10T00:00:00.000Z"),
            lastOpenedAt: Date.parse("2026-05-10T00:00:00.000Z"),
          },
        ],
      })}\n`,
      "utf8",
    );

    expect(readMachineRegistryRecentProjects(layout)).toEqual([
      {
        rootPath: projectRoot,
        displayName: "Project A",
        lastOpenedAt: "2026-05-10T00:00:00.000Z",
      },
    ]);
  });

  it("marks migration complete only when explicitly requested", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const layout = makeLayout(path.join(root, ".ade-home"));

    markMachineStateMigrationComplete({
      layout,
      completedAt: new Date("2026-05-10T12:00:00.000Z"),
    });

    expect(fs.readFileSync(path.join(layout.adeDir, MACHINE_STATE_MIGRATION_MARKER), "utf8")).toBe(
      "2026-05-10T12:00:00.000Z\n",
    );
  });

  it("treats malformed legacy pairing files as empty", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-machine-migration-"));
    const layout = makeLayout(path.join(root, ".ade-home"));
    const projectRoot = makeProject(root, "project-a");
    fs.writeFileSync(path.join(projectRoot, ".ade", "secrets", "sync-paired-devices.json"), "{not-json", "utf8");

    expect(() =>
      runMachineStateMigration({
        layout,
        recentProjects: [{ rootPath: projectRoot, displayName: "A", lastOpenedAt: "2026-05-10T00:00:00.000Z" }],
        projectRegistry: { add: vi.fn() },
      })
    ).not.toThrow();
    expect(JSON.parse(fs.readFileSync(path.join(layout.secretsDir, "sync-paired-devices.json"), "utf8"))).toEqual({});
  });
});

describe("machine trust reset migration", () => {
  const DESKTOP_HOME = { desktopUsedHomeBefore: true };

  it("clears only saved machine trust and preserves identity, account, PIN, and projects", () => {
    const adeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-trust-reset-"));
    const secretsDir = path.join(adeDir, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    for (const fileName of [
      "remote-machines.json",
      "desktop-paired-machines.json",
      "sync-paired-devices.json",
      "sync-paired-devices.json.runtime-host-grants",
    ]) {
      fs.writeFileSync(path.join(secretsDir, fileName), "{}\n", "utf8");
    }
    for (const fileName of [
      "account-session.v1.enc",
      "machine-identity.json",
      "machine-key.json",
      "sync-pin.json",
      "sync-bootstrap-token",
    ]) {
      fs.writeFileSync(path.join(secretsDir, fileName), `${fileName}\n`, "utf8");
    }
    fs.writeFileSync(path.join(adeDir, "projects.json"), "[]\n", "utf8");

    const result = runMachineTrustResetMigration({ adeDir, secretsDir }, DESKTOP_HOME);

    expect(result.didRun).toBe(true);
    expect(result.removedFiles).toEqual([
      "remote-machines.json",
      "desktop-paired-machines.json",
      "sync-paired-devices.json",
      "sync-paired-devices.json.runtime-host-grants",
    ]);
    expect(result.restartRequired).toBe(true);
    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_MARKER))).toBe(false);
    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_PENDING_MARKER))).toBe(true);
    expect(fs.existsSync(path.join(adeDir, "projects.json"))).toBe(true);
    expect(fs.readdirSync(secretsDir).sort()).toEqual([
      "account-session.v1.enc",
      "machine-identity.json",
      "machine-key.json",
      "sync-bootstrap-token",
      "sync-pin.json",
    ]);
  });

  it("keeps the pairings of a home only the CLI has used, marks it done and restarts nothing", () => {
    const adeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-trust-reset-"));
    const secretsDir = path.join(adeDir, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const pairing = `${JSON.stringify({ "mac-device": { secretHash: "h", accountOwnerUserId: "user_1" } })}\n`;
    fs.writeFileSync(path.join(secretsDir, "sync-paired-devices.json"), pairing, "utf8");
    fs.writeFileSync(path.join(secretsDir, "remote-machines.json"), "{}\n", "utf8");

    expect(runMachineTrustResetMigration({ adeDir, secretsDir }, { desktopUsedHomeBefore: false })).toMatchObject({
      didRun: true,
      restartRequired: false,
      removedFiles: [],
    });
    expect(fs.readFileSync(path.join(secretsDir, "sync-paired-devices.json"), "utf8")).toBe(pairing);
    expect(fs.existsSync(path.join(secretsDir, "remote-machines.json"))).toBe(true);
    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_MARKER))).toBe(true);
    // The next launch, now with desktop evidence, never erases them either.
    expect(runMachineTrustResetMigration({ adeDir, secretsDir }, DESKTOP_HOME).removedFiles).toEqual([]);
    expect(fs.readFileSync(path.join(secretsDir, "sync-paired-devices.json"), "utf8")).toBe(pairing);

    // A CLI-only home whose grant file was last written before the account
    // trust model shipped holds pre-account grants: that file still goes,
    // and the brain restarts so no process keeps honoring it.
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-trust-reset-"));
    const legacySecrets = path.join(legacyDir, "secrets");
    fs.mkdirSync(legacySecrets, { recursive: true });
    const legacyFile = path.join(legacySecrets, "sync-paired-devices.json");
    fs.writeFileSync(legacyFile, pairing, "utf8");
    const beforeTrustModel = new Date("2026-06-01T00:00:00Z");
    fs.utimesSync(legacyFile, beforeTrustModel, beforeTrustModel);
    fs.writeFileSync(path.join(legacySecrets, "remote-machines.json"), "{}\n", "utf8");
    expect(runMachineTrustResetMigration({ adeDir: legacyDir, secretsDir: legacySecrets }, { desktopUsedHomeBefore: false })).toMatchObject({
      didRun: true,
      restartRequired: true,
      removedFiles: ["sync-paired-devices.json"],
    });
    expect(fs.existsSync(legacyFile)).toBe(false);
    expect(fs.existsSync(path.join(legacySecrets, "remote-machines.json"))).toBe(true);
  });

  it("keeps restart pending across relaunch until service restart is confirmed", () => {
    const adeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-trust-reset-"));
    const secretsDir = path.join(adeDir, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(path.join(secretsDir, "desktop-paired-machines.json"), "{}\n", "utf8");

    expect(runMachineTrustResetMigration({ adeDir, secretsDir }, DESKTOP_HOME)).toMatchObject({
      didRun: true,
      restartRequired: true,
    });
    fs.writeFileSync(path.join(secretsDir, "remote-machines.json"), "{}\n", "utf8");

    expect(runMachineTrustResetMigration({ adeDir, secretsDir }, DESKTOP_HOME)).toMatchObject({
      didRun: false,
      restartRequired: true,
      removedFiles: [],
    });
    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_MARKER))).toBe(false);
    expect(fs.existsSync(path.join(secretsDir, "remote-machines.json"))).toBe(true);

    markMachineTrustResetComplete({ adeDir });

    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_PENDING_MARKER))).toBe(false);
    expect(fs.existsSync(path.join(adeDir, MACHINE_TRUST_RESET_MARKER))).toBe(true);
    expect(runMachineTrustResetMigration({ adeDir, secretsDir }, DESKTOP_HOME)).toMatchObject({
      didRun: false,
      restartRequired: false,
      removedFiles: [],
    });
    expect(fs.existsSync(path.join(secretsDir, "remote-machines.json"))).toBe(true);
  });
});
