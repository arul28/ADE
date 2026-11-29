import type { ProjectInfo } from "../../../shared/types";
import type { SyncMobileProjectSummary } from "../../../shared/types/sync";
import type { AdapterInfra, AdeNamespace } from "./types";
import { projectInfoFromCatalog } from "./infra/projectState";
import { captureError } from "../../../shared/sentry/capture";

export function createProjectNamespace(infra: AdapterInfra): AdeNamespace<"project"> {
  const { client, events, localState, state } = infra;

  async function refreshCatalog(): Promise<SyncMobileProjectSummary[]> {
    const catalog = await client.getProjectCatalog().catch(() => ({ projects: state.getCatalogProjects() }));
    state.updateCatalog(catalog.projects);
    return catalog.projects;
  }

  async function listRecent() {
    const projects = await refreshCatalog();
    // The repository identity joins this machine's rows with the same
    // repository on other machines (S14). The federated proxy routes each
    // pinned read to its own machine's adapter, so the join no longer points
    // a read at the wrong machine.
    return projects.map((project) => ({
      gitOriginUrl: project.repoOwner && project.repoName
        ? `https://github.com/${project.repoOwner}/${project.repoName}`
        : null,
      rootPath: project.rootPath,
      displayName: project.displayName,
      baseRef: project.defaultBaseRef,
      lastOpenedAt: project.lastOpenedAt,
      // `exists` drives the desktop "missing project" (strikethrough) state. On
      // web the project "exists" when the machine is serving it — there is no
      // local filesystem to stat — so treat an available catalog entry as
      // present. (Omitting it read as undefined → missing → struck-through tab.)
      exists: project.isAvailable !== false,
      isAvailable: project.isAvailable,
      isCached: project.isCached,
      isOpen: project.isOpen,
      iconDataUrl: project.iconDataUrl ?? null,
    })) as never;
  }

  /**
   * The newest switch this page asked for. A switch answered after a later
   * press binds nothing and reports nothing: the page is the later tab's now,
   * as the desktop preload decides (`isSupersededProjectPush`).
   */
  let latestSwitch = 0;

  async function switchToProject(project: SyncMobileProjectSummary, switchSeq: number): Promise<ProjectInfo> {
    const result = await client.switchProject(project.id);
    if (!result.ok) {
      throw new Error(result.message?.trim() || `Could not switch to ${project.displayName}.`);
    }
    const nextProject =
      result.project
        ? {
            rootPath: result.project.rootPath ?? project.rootPath ?? "",
            displayName: result.project.displayName,
            baseRef: result.project.defaultBaseRef ?? project.defaultBaseRef ?? "main",
          }
        : projectInfoFromCatalog(project);
    if (switchSeq !== latestSwitch) return nextProject;
    state.bindProject(nextProject, result.project?.id ?? project.id);
    events.emit("projectChanged", nextProject);
    events.emit("projectBindingChanged", null);
    return nextProject;
  }

  function reportMissing(rootPath: string): ProjectInfo {
    events.emit("projectMissing", { rootPath });
    return state.getProject() ?? { rootPath, displayName: rootPath.split("/").pop() || rootPath, baseRef: "main" };
  }

  async function switchToPath(rootPath: string): Promise<ProjectInfo> {
    // A tab switch names a project the catalog this page already holds lists:
    // switch at once and refresh the catalog behind it, instead of waiting a
    // catalog round trip first. The switch itself asks the host, which
    // refuses a project it no longer serves; that refusal is checked against
    // a fresh catalog, so a project removed since reads as missing, as before.
    const switchSeq = ++latestSwitch;
    const known = state.getCatalogProjects().find((entry) => entry.rootPath === rootPath);
    if (known) {
      const refreshed = refreshCatalog();
      refreshed.catch(() => undefined);
      try {
        return await switchToProject(known, switchSeq);
      } catch (error) {
        // The switch's own error is the answer; a refresh that failed too only
        // means the catalog could not say whether the project is gone.
        const projects = await refreshed.catch((refreshError: unknown) => {
          captureError(refreshError, {
            level: "warning",
            handled: true,
            tags: { surface: "web_project_switch" },
            fingerprint: ["web-project-catalog-refresh-after-switch-failed"],
          });
          return null;
        });
        if (projects && !projects.some((entry) => entry.rootPath === rootPath)) return reportMissing(rootPath);
        throw error;
      }
    }
    const projects = await refreshCatalog();
    const project = projects.find((entry) => entry.rootPath === rootPath);
    if (!project) return reportMissing(rootPath);
    return await switchToProject(project, switchSeq);
  }

  const projectNamespace: Record<string, unknown> = {
    async listRecent() {
      return await listRecent();
    },
    async getCurrent() {
      return state.getProject();
    },
    async getProject() {
      return state.getProject();
    },
    switchToPath,
    /**
     * The project of a deep link's repository on the machine this web client
     * serves. The catalog carries each project's GitHub owner and name, so no
     * origin crosses here (see `listRecent`).
     */
    async findForRepo(args: { repoOwner: string; repoName: string }) {
      const owner = args.repoOwner.trim().toLowerCase();
      const name = args.repoName.trim().toLowerCase();
      if (!owner || !name) return null;
      const projects = await refreshCatalog();
      const match = projects.find((project) =>
        project.isAvailable !== false
        && Boolean(project.rootPath)
        && (project.repoOwner ?? "").toLowerCase() === owner
        && (project.repoName ?? "").replace(/\.git$/i, "").toLowerCase() === name
      );
      return match?.rootPath ? { rootPath: match.rootPath, displayName: match.displayName } : null;
    },
    async openRepo(args: string | { rootPath?: string | null } = {}) {
      const rootPath = typeof args === "string" ? args : args.rootPath;
      if (!rootPath) return state.getProject();
      return await switchToPath(rootPath);
    },
    async closeCurrent() {
      state.bindProject(null);
      events.emit("projectChanged", null);
      events.emit("projectBindingChanged", null);
    },
    async browseDirectories() {
      const projects = await refreshCatalog();
      return {
        inputPath: "",
        resolvedPath: "",
        directoryPath: "",
        parentPath: null,
        exactDirectoryPath: null,
        openableProjectRoot: null,
        entries: projects.map((project) => ({
          kind: "directory",
          path: project.rootPath ?? "",
          name: project.displayName,
          displayName: project.displayName,
        })),
      };
    },
    async getDetail(rootPath: string) {
      const project = state.getCatalogProjects().find((entry) => entry.rootPath === rootPath);
      return project
        ? {
            rootPath: project.rootPath ?? rootPath,
            isGitRepo: true,
            branchName: project.defaultBaseRef ?? null,
            dirtyCount: null,
            dirtyBreakdown: null,
            aheadBehind: null,
            lastCommit: null,
            readmeExcerpt: null,
            languages: [],
            laneCount: project.laneCount ?? null,
            lastOpenedAt: project.lastOpenedAt,
            subdirectoryCount: null,
          }
        : {
            rootPath,
            isGitRepo: false,
            branchName: null,
            dirtyCount: null,
            dirtyBreakdown: null,
            aheadBehind: null,
            lastCommit: null,
            readmeExcerpt: null,
            languages: [],
            laneCount: null,
            lastOpenedAt: null,
            subdirectoryCount: null,
          };
    },
    async resolveIcon(rootPath: string) {
      return {
        dataUrl: state.getCatalogProjects().find((entry) => entry.rootPath === rootPath)?.iconDataUrl ?? null,
        sourcePath: null,
        mimeType: null,
      };
    },
    async chooseDirectory() {
      return null;
    },
    async chooseIcon() {
      return null;
    },
    async saveIcon() {
      return { ok: false, error: "unsupported" };
    },
    async removeIcon() {
      return { dataUrl: null, sourcePath: null, mimeType: null };
    },
    async forget(rootPath: string) {
      localState.set(
        "forgottenProjects",
        Array.from(new Set([...localState.get<string[]>("forgottenProjects", []), rootPath]))
      );
      return await listRecent();
    },
    async setPinned(rootPath: string, pinned: boolean) {
      const pinnedProjects = new Set(localState.get<string[]>("pinnedProjects", []));
      if (pinned) pinnedProjects.add(rootPath);
      else pinnedProjects.delete(rootPath);
      localState.set("pinnedProjects", Array.from(pinnedProjects));
      return await listRecent();
    },
    async reorder(rootPaths: string[]) {
      localState.set("projectOrder", rootPaths);
      return await listRecent();
    },
    getDroppedPath() {
      return "";
    },
    onMissing(listener: (event: { rootPath: string }) => void) {
      return events.on("projectMissing", listener);
    },
    onStateEvent() {
      return () => {};
    },
  };
  return projectNamespace as AdeNamespace<"project">;
}
