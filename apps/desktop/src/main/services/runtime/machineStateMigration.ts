import fs from "node:fs";
import path from "node:path";

import type { MachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { ProjectRegistry, type ProjectRegistry as ProjectRegistryType } from "../../../../../ade-cli/src/services/projects/projectRegistry";
import type { RecentProject } from "../state/globalState";
import { defaultHomeSpellings, resolveDefaultAdeHome, resolveProjectAdeDir } from "../../../shared/adeDirNames";

export const MACHINE_STATE_MIGRATION_MARKER = ".migrated-v2";

export type MachineStateMigrationResult = {
  didRun: boolean;
  shouldShowNotice: boolean;
  markerPath: string;
};

type MachineStateMigrationArgs = {
  layout: MachineAdeLayout;
  recentProjects: RecentProject[];
  projectRegistry?: Pick<ProjectRegistryType, "add">;
};

function buildMachineLayout(adeDir: string): MachineAdeLayout {
  const secretsDir = path.join(adeDir, "secrets");
  const sockDir = path.join(adeDir, "sock");
  return {
    adeDir,
    projectsPath: path.join(adeDir, "projects.json"),
    secretsDir,
    sockDir,
    socketPath: path.join(sockDir, "ade.sock"),
    desktopBridgeSocketPath: path.join(sockDir, "desktop-bridge.sock"),
    binDir: path.join(adeDir, "bin"),
    runtimeDir: path.join(adeDir, "runtime"),
  };
}

function stableLayoutForChannelHome(layout: MachineAdeLayout): MachineAdeLayout | null {
  const homeName = path.basename(layout.adeDir);
  if (!defaultHomeSpellings("alpha", path.dirname(layout.adeDir)).some((home) => path.basename(home) === homeName)) return null;
  const stableAdeDir = resolveDefaultAdeHome(null, path.dirname(layout.adeDir));
  if (path.resolve(stableAdeDir) === path.resolve(layout.adeDir)) return null;
  return buildMachineLayout(stableAdeDir);
}

function readObjectFile(filePath: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function markerPath(layout: MachineAdeLayout): string {
  return path.join(layout.adeDir, MACHINE_STATE_MIGRATION_MARKER);
}

function copyFirstLegacySecret(args: {
  layout: MachineAdeLayout;
  recentProjects: RecentProject[];
  fileName: string;
}): void {
  const target = path.join(args.layout.secretsDir, args.fileName);
  if (fs.existsSync(target)) return;
  for (const project of args.recentProjects) {
    const source = path.join(resolveProjectAdeDir(project.rootPath), "secrets", args.fileName);
    if (!fs.existsSync(source)) continue;
    try {
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(target, 0o600);
    } catch {
      // Best effort migration; the project-local copy remains for rollback.
    }
    return;
  }
}

function mergePairedDevices(args: {
  layout: MachineAdeLayout;
  recentProjects: RecentProject[];
}): void {
  const pairedDevicesPath = path.join(args.layout.secretsDir, "sync-paired-devices.json");
  const pairedDevices = fs.existsSync(pairedDevicesPath)
    ? readObjectFile(pairedDevicesPath)
    : {};
  let pairedDevicesChanged = false;
  for (const project of args.recentProjects) {
    const source = path.join(resolveProjectAdeDir(project.rootPath), "secrets", "sync-paired-devices.json");
    if (!fs.existsSync(source)) continue;
    const legacy = readObjectFile(source);
    for (const [deviceId, record] of Object.entries(legacy)) {
      if (!deviceId.trim() || Object.prototype.hasOwnProperty.call(pairedDevices, deviceId)) continue;
      pairedDevices[deviceId] = record;
      pairedDevicesChanged = true;
    }
  }
  if (pairedDevicesChanged || !fs.existsSync(pairedDevicesPath)) {
    fs.writeFileSync(pairedDevicesPath, `${JSON.stringify(pairedDevices, null, 2)}\n`, { mode: 0o600 });
  }
}

function stableRegistryProjectsForChannelHome(layout: MachineAdeLayout): RecentProject[] {
  const stableLayout = stableLayoutForChannelHome(layout);
  if (!stableLayout || !fs.existsSync(stableLayout.projectsPath)) return [];
  try {
    return new ProjectRegistry(stableLayout).listRecent().map((project) => ({
      rootPath: project.rootPath,
      displayName: project.displayName,
      lastOpenedAt: new Date(project.lastOpenedAt).toISOString(),
    }));
  } catch {
    return [];
  }
}

export function readMachineRegistryRecentProjects(
  layout: MachineAdeLayout,
  legacyRecentProjects: RecentProject[] = [],
): RecentProject[] {
  const projects = [
    ...registryProjectsAsRecent(layout, legacyRecentProjects),
    ...stableRegistryProjectsForChannelHome(layout),
  ];
  return uniqueProjects(projects);
}

function registryProjectsAsRecent(
  layout: MachineAdeLayout,
  legacyRecentProjects: RecentProject[],
): RecentProject[] {
  try {
    const registry = new ProjectRegistry(layout, {
      legacyRecentProjectRoots: legacyRecentProjects
        .filter((project) => !project.remote)
        .map((project) => project.rootPath),
    });
    registry.list();
    for (const project of legacyRecentProjects) {
      if (project.remote) continue;
      const existing = registry.findByRootPath(project.rootPath);
      if (existing) {
        registry.setCatalogVisibilityByRootPath(
          project.rootPath,
          "recent",
          "desktop",
        );
        continue;
      }
      if (!fs.existsSync(path.join(project.rootPath, ".git"))) continue;
      registry.add(project.rootPath, {
        catalogVisibility: "recent",
        registrationSource: "desktop",
      });
    }
    return registry.listRecent().map((project) => ({
      rootPath: project.rootPath,
      displayName: project.displayName,
      lastOpenedAt: new Date(project.lastOpenedAt).toISOString(),
    }));
  } catch {
    return [];
  }
}

function uniqueProjects(projects: RecentProject[]): RecentProject[] {
  const seen = new Set<string>();
  const unique: RecentProject[] = [];
  for (const project of projects) {
    const rootPath = path.resolve(project.rootPath);
    if (seen.has(rootPath)) continue;
    seen.add(rootPath);
    unique.push({ ...project, rootPath });
  }
  return unique;
}

export function runMachineStateMigration(args: MachineStateMigrationArgs): MachineStateMigrationResult {
  const marker = markerPath(args.layout);
  if (fs.existsSync(marker)) {
    return { didRun: false, shouldShowNotice: false, markerPath: marker };
  }

  // Only this computer's projects. A recent project on another computer keeps
  // that computer's folder, which can exist here too (the same path on two
  // Macs, a shared disk): it is not this computer's project.
  const migrationProjects = uniqueProjects([
    ...args.recentProjects.filter((project) => !project.remote),
    ...readMachineRegistryRecentProjects(args.layout, args.recentProjects),
  ]);
  const hadExistingUserState =
    migrationProjects.length > 0 || fs.existsSync(args.layout.secretsDir);
  fs.mkdirSync(args.layout.secretsDir, { recursive: true, mode: 0o700 });

  copyFirstLegacySecret({ layout: args.layout, recentProjects: migrationProjects, fileName: "sync-bootstrap-token" });
  copyFirstLegacySecret({ layout: args.layout, recentProjects: migrationProjects, fileName: "sync-pin.json" });
  mergePairedDevices({ layout: args.layout, recentProjects: migrationProjects });

  const projectRegistry = args.projectRegistry ?? new ProjectRegistry(args.layout);
  for (const project of migrationProjects) {
    if (!fs.existsSync(resolveProjectAdeDir(project.rootPath))) continue;
    try {
      projectRegistry.add(project.rootPath, {
        catalogVisibility: "recent",
        registrationSource: "desktop",
      });
    } catch {
      // Ignore projects that disappeared or became unreadable during startup.
    }
  }

  return { didRun: true, shouldShowNotice: hadExistingUserState, markerPath: marker };
}

export function markMachineStateMigrationComplete(args: {
  layout: MachineAdeLayout;
  completedAt?: Date;
}): void {
  const marker = markerPath(args.layout);
  fs.mkdirSync(args.layout.adeDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(marker, `${(args.completedAt ?? new Date()).toISOString()}\n`, { mode: 0o600 });
}
