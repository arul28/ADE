/**
 * Shared Computers + Projects scope data for Settings › Integrations:
 * - Every computer on the account (with platform, keptSeparate flag, and
 *   DAEX Cloud as one computer), plus explicit error/retry state so a failed
 *   load never pretends DAEX Cloud is the only computer.
 * - Every project on the account (keyed by canonical `repo:<host>/<owner>/<repo>`
 *   plus rename aliases), with the currently open project marked and sorted first.
 * - Smart defaults for new connections (per-project tools default to the open
 *   project; general tools default to All projects; keptSeparate computers
 *   default to Only this computer).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DAEX_CLOUD_WHERE_KEY,
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  normalizeLocalProjectKey,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsAllowsProject,
  projectsScopeAllowsPersonalChats,
  whereAllowsMachine,
  type DefaultAppProjectScope,
  type ProjectScopeOption,
  type ProjectsScope,
  type WhereMachineOption,
  type WhereScope,
} from "../../../../shared/whereScope";
import { BRAND } from "../../../../shared/brand";
import { accountRepoScopeKey } from "../../../../shared/accountSettingsScope";
import { captureError } from "../../../../shared/sentry/capture";
import { subscribeAccountStatus } from "../../../lib/account";
import { useAppStore } from "../../../state/appStore";
import { useAccountProjectList, useThisMachineKey } from "../../../state/useRepositoryCopies";
import { accountProjectForOrigin } from "../../projects/useHomeAccountProjects";
import { machinePlatform } from "../../remoteTargets/MachineIdentity";

export type IntegrationScopesState = {
  machines: WhereMachineOption[];
  machinesLoading: boolean;
  machinesError: string | null;
  retryMachines: () => void;
  thisMachineKey: string | null;
  thisComputerKeptSeparate: boolean;
  projects: ProjectScopeOption[];
  projectsLoading: boolean;
  projectsError: string | null;
  currentProject: ProjectScopeOption | null;
  currentProjectKeys: string[];
  defaultWhereForNewConnection: () => WhereScope;
  defaultProjectsForApp: (kind: DefaultAppProjectScope) => ProjectsScope;
};

function unnamedComputerLabel(platform: WhereMachineOption["platform"]): string {
  if (platform === "mac") return "Unnamed Mac";
  if (platform === "windows") return "Unnamed Windows PC";
  if (platform === "linux") return "Unnamed Linux computer";
  return "Unnamed computer";
}

export function whereScopeHint(where: WhereScope): string {
  return where.mode === "only" ? "New computers don't get it." : "New computers get it.";
}

export function projectsScopeHint(projects: ProjectsScope, defaultKind?: DefaultAppProjectScope, appName?: string): string {
  if (projects.mode === "only") return "New projects don't get it.";
  if (defaultKind === "current_project" && appName) {
    return `${appName} usually fits one project. New projects get it.`;
  }
  return "New projects get it.";
}

/**
 * Describe where two accounts of the same app overlap (same computer AND same
 * project/personal-chats context), or null when they are cleanly separated.
 */
export function describeScopeOverlap(
  first: { where: WhereScope; projects: ProjectsScope },
  second: { where: WhereScope; projects: ProjectsScope },
  machines: readonly WhereMachineOption[],
  projects: readonly ProjectScopeOption[],
): string | null {
  const overlappingMachines = machines.filter((m) => {
    const isCloud = m.key === DAEX_CLOUD_WHERE_KEY;
    const keptSeparate = Boolean(m.keptSeparate);
    return (
      whereAllowsMachine(first.where, m.key, isCloud, keptSeparate)
      && whereAllowsMachine(second.where, m.key, isCloud, keptSeparate)
    );
  });
  if (overlappingMachines.length === 0) return null;

  const overlappingProjects = projects.filter((p) => {
    const keys = [p.key, ...(p.aliases ?? [])];
    return (
      projectsAllowsProject(first.projects, keys, false)
      && projectsAllowsProject(second.projects, keys, false)
    );
  });
  const overlapPersonal =
    projectsScopeAllowsPersonalChats(first.projects)
    && projectsScopeAllowsPersonalChats(second.projects);

  if (overlappingProjects.length === 0 && !overlapPersonal) return null;

  const machinePart =
    overlappingMachines.length === machines.length && machines.length > 1
      ? "all computers"
      : overlappingMachines.length === 1
        ? overlappingMachines[0]!.name
        : `${overlappingMachines.length} computers`;

  let projectPart: string;
  if (projects.length > 0 && overlappingProjects.length === projects.length) {
    projectPart = "all projects";
  } else if (overlappingProjects.length === 1) {
    projectPart = `in ${overlappingProjects[0]!.name}`;
  } else if (overlappingProjects.length > 1) {
    projectPart = `in ${overlappingProjects.length} projects`;
  } else {
    projectPart = "in personal chats";
  }

  return `${machinePart}, ${projectPart}`;
}

export function useIntegrationScopes(): IntegrationScopesState {
  const thisMachineKey = useThisMachineKey(true);
  const accountProjectsState = useAccountProjectList();
  const openProject = useAppStore((s) => s.project);
  const openProjectOrigin = useAppStore((s) => s.projectBinding?.gitOriginUrl ?? null);
  const openProjectRoot = openProject?.rootPath ?? null;
  const openProjectName = openProject?.displayName?.trim() || null;

  const [rawMachines, setRawMachines] = useState<WhereMachineOption[]>([]);
  const [machinesLoading, setMachinesLoading] = useState(true);
  const [machinesError, setMachinesError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const retryMachines = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const load = () => {
      const listMachines = window.ade?.account?.listMachines;
      if (typeof listMachines !== "function") {
        setRawMachines([]);
        setMachinesLoading(false);
        setMachinesError(null);
        return;
      }
      setMachinesLoading(true);
      void listMachines()
        .then((res) => {
          if (!active) return;
          if (!res || res.state !== "ok") {
            setRawMachines([]);
            setMachinesError(res?.state === "signed_out" ? null : "Couldn't load your computers.");
            setMachinesLoading(false);
            return;
          }
          const own: WhereMachineOption[] = (res.machines ?? [])
            .filter((m) => m.deviceType !== "cloud" && m.machineKey)
            .map((m) => {
              const platform = machinePlatform(m.platform);
              const rawName = m.customName?.trim() || m.name?.trim() || "";
              return {
                key: m.machineKey,
                deviceId: m.deviceId ?? null,
                name: rawName || unnamedComputerLabel(platform),
                platform,
              };
            });
          setRawMachines(own);
          setMachinesError(null);
          setMachinesLoading(false);
        })
        .catch((err: unknown) => {
          if (!active) return;
          captureError(err, {
            tags: { feature: "integrations_scopes", action: "list_machines" },
            fingerprint: ["integrations_scopes", "list_machines"],
            handled: true,
          });
          setMachinesError("Couldn't load your computers.");
          setMachinesLoading(false);
        });
    };
    load();
    const unsub = subscribeAccountStatus(() => {
      if (active) load();
    });
    return () => {
      active = false;
      unsub();
    };
  }, [retryTick]);

  const machines = useMemo<WhereMachineOption[]>(() => {
    const tagged = rawMachines.map((m) => ({
      ...m,
      isThisMachine: Boolean(thisMachineKey && m.key === thisMachineKey),
    }));
    // This computer first, then the rest alphabetically, then DAEX Cloud.
    tagged.sort((a, b) => {
      if (a.isThisMachine !== b.isThisMachine) return a.isThisMachine ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return [...tagged, { key: DAEX_CLOUD_WHERE_KEY, name: BRAND.CLOUD_NAME, platform: "cloud" }];
  }, [rawMachines, thisMachineKey]);

  const thisComputerKeptSeparate = useMemo(
    () => machines.some((m) => m.isThisMachine && m.keptSeparate),
    [machines],
  );

  const { projects, currentProject, currentProjectKeys } = useMemo(() => {
    const accountList = accountProjectsState.state === "ready" ? accountProjectsState.projects : [];
    const matchedOpen = openProjectOrigin ? accountProjectForOrigin(accountList, openProjectOrigin) : null;
    const openRepoKey = openProjectOrigin ? accountRepoScopeKey(openProjectOrigin)?.toLowerCase() ?? null : null;
    const seen = new Set<string>();
    const options: ProjectScopeOption[] = [];

    for (const proj of accountList) {
      const key = proj.repoKey.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const aliases = (proj.aliases ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
      const isCurrent = Boolean(
        (matchedOpen && matchedOpen.repoKey === proj.repoKey)
        || (openRepoKey && (key === openRepoKey || aliases.includes(openRepoKey))),
      );
      options.push({
        key,
        name: proj.name?.trim() || proj.repoKey.replace(/^repo:/, ""),
        subtitle: proj.repoKey.replace(/^repo:/, ""),
        aliases,
        isCurrent,
      });
    }

    // If an open project has a git remote not yet in the account list, or is local-only, still include it!
    let current = options.find((p) => p.isCurrent) ?? null;
    if (!current && openProjectName) {
      const fallbackKey = openRepoKey ?? normalizeLocalProjectKey(openProjectRoot);
      if (fallbackKey && !seen.has(fallbackKey)) {
        current = {
          key: fallbackKey,
          name: openProjectName,
          subtitle: openRepoKey ? openRepoKey.replace(/^repo:/, "") : "This computer only",
          aliases: [],
          isCurrent: true,
        };
        options.unshift(current);
      }
    }

    options.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const keys = current
      ? [...new Set([current.key, ...(current.aliases ?? []), ...(openRepoKey ? [openRepoKey] : [])])]
      : openRepoKey
        ? [openRepoKey]
        : [];

    return { projects: options, currentProject: current, currentProjectKeys: keys };
  }, [accountProjectsState, openProjectName, openProjectOrigin, openProjectRoot]);

  const defaultWhereForNewConnection = useCallback((): WhereScope => {
    if (thisComputerKeptSeparate && thisMachineKey) {
      return normalizeWhereScope({ mode: "only", machines: [thisMachineKey] });
    }
    return DEFAULT_WHERE_SCOPE;
  }, [thisComputerKeptSeparate, thisMachineKey]);

  const defaultProjectsForApp = useCallback((kind: DefaultAppProjectScope): ProjectsScope => {
    if (kind === "current_project" && currentProject) {
      return normalizeProjectsScope({
        mode: "only",
        projects: [currentProject.key],
        personalChats: false,
      });
    }
    return DEFAULT_PROJECTS_SCOPE;
  }, [currentProject]);

  const projectsLoading = accountProjectsState.state === "unknown";
  const projectsError = accountProjectsState.state === "signed_out"
    ? "Sign in to load your projects."
    : null;

  return useMemo(() => ({
    machines,
    machinesLoading,
    machinesError,
    retryMachines,
    thisMachineKey,
    thisComputerKeptSeparate,
    projects,
    projectsLoading,
    projectsError,
    currentProject,
    currentProjectKeys,
    defaultWhereForNewConnection,
    defaultProjectsForApp,
  }), [
    currentProject,
    currentProjectKeys,
    defaultProjectsForApp,
    defaultWhereForNewConnection,
    machines,
    machinesError,
    machinesLoading,
    projects,
    projectsError,
    projectsLoading,
    retryMachines,
    thisComputerKeptSeparate,
    thisMachineKey,
  ]);
}
