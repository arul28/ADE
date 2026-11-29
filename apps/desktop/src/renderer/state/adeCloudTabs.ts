/**
 * Repository tabs bound to ADE Cloud.
 *
 * A project tab binds to an own computer's copy when one is online. When none
 * is, the tab is bound to ADE Cloud (`shared/adeCloud/binding.ts`) and shows
 * the normal project tabs. When an own computer with a copy comes online, the
 * tab moves to that copy (`useAdeCloudTabFollowsCopy`), as a tab moves to
 * another copy when its computer leaves.
 */

import { useEffect, useRef } from "react";
import { githubRepoIdentityFromOrigin, type AccountProjectView } from "../../shared/accountProject";
import {
  adeCloudAccountProjectId,
  adeCloudBinding,
  isAdeCloudBinding,
  oneAdeCloudTabPerRepository,
  type AdeCloudBindingProject,
} from "../../shared/adeCloud/binding";
import { captureError } from "../../shared/sentry/capture";
import type { OpenProjectBinding, RemoteOpenProjectBinding } from "../../shared/types";
import { useAppStore } from "./appStore";
import { useActiveRepositoryCopies } from "./repositoryScope";
import { readAccountProjectList, useAccountProjectList } from "./useRepositoryCopies";

/** The GitHub address of an account project. */
function accountProjectOrigin(project: Pick<AccountProjectView, "host" | "owner" | "name">): string {
  return `https://${project.host || "github.com"}/${project.owner}/${project.name}`;
}

/** The ADE Cloud tab of an account project. */
export function adeCloudProjectOf(project: Pick<AccountProjectView, "id" | "host" | "owner" | "name">, displayName?: string | null): AdeCloudBindingProject {
  return {
    accountProjectId: project.id,
    displayName: displayName?.trim() || project.name,
    gitOriginUrl: accountProjectOrigin(project),
  };
}

/**
 * The ADE Cloud tab of a repository tab id: an account project id (`ap_…`),
 * or `repo:<host>/<owner>/<name>` before the account knows the repository.
 * A caller that knows the repository (`repositoryKey`, `host/owner/name`)
 * passes it, so the tab has its origin before the account list is read: a
 * tab with no origin lists no saved chats.
 */
export function adeCloudProjectForTabId(tabId: string, displayName: string, repositoryKey?: string | null): AdeCloudBindingProject {
  const id = adeCloudAccountProjectId(tabId);
  const list = readAccountProjectList();
  const project = list.state === "ready" ? list.projects.find((entry) => entry.id === id) : undefined;
  if (project) return adeCloudProjectOf(project, displayName);
  const address = id.startsWith("repo:") ? id.slice("repo:".length) : null;
  const named = repositoryKey ? githubRepoIdentityFromOrigin(repositoryKey) : null;
  return {
    accountProjectId: id,
    displayName,
    gitOriginUrl: address ? `https://${address}` : named ? accountProjectOrigin(named) : null,
  };
}

/**
 * A DAEX Cloud binding as a window saved it, healed: a doubled id loses its
 * extra prefix, and one saved with no origin takes it from the account list
 * when the list already names its project. Anything else comes back as it is.
 */
export function healedAdeCloudBinding(binding: RemoteOpenProjectBinding): RemoteOpenProjectBinding {
  if (!isAdeCloudBinding(binding)) return binding;
  const fromTab = adeCloudProjectForTabId(binding.projectId, binding.displayName);
  const healed = adeCloudBinding({
    ...fromTab,
    gitOriginUrl: binding.gitOriginUrl?.trim() || fromTab.gitOriginUrl,
    iconDataUrl: binding.iconDataUrl ?? null,
  });
  return healed.key === binding.key && healed.gitOriginUrl === (binding.gitOriginUrl ?? null) ? binding : healed;
}

const lacksOrigin = (binding: OpenProjectBinding | null): boolean => isAdeCloudBinding(binding) && !binding.gitOriginUrl?.trim();

/**
 * A DAEX Cloud tab built before the account list was read has no origin, so
 * it lists no saved chats. Once the list names its project, the tab takes
 * the project's origin. Nothing runs while every DAEX Cloud tab has one.
 */
export function useAdeCloudTabsTakeTheirOrigin(): void {
  const list = useAccountProjectList();
  const needed = useAppStore((state) => lacksOrigin(state.projectBinding) || state.openRemoteProjectTabs.some(lacksOrigin));
  useEffect(() => {
    if (!needed || list.state !== "ready") return;
    const originOf = (binding: OpenProjectBinding | null): string | null => {
      if (!binding || !lacksOrigin(binding) || binding.kind !== "remote") return null;
      const project = list.projects.find((entry) => entry.id === binding.projectId);
      return project ? accountProjectOrigin(project) : null;
    };
    useAppStore.setState((prev) => {
      let changed = false;
      const openRemoteProjectTabs = prev.openRemoteProjectTabs.map((entry) => {
        const origin = originOf(entry);
        if (!origin) return entry;
        changed = true;
        return { ...entry, gitOriginUrl: origin };
      });
      const bindingOrigin = originOf(prev.projectBinding);
      if (!changed && !bindingOrigin) return {};
      return {
        openRemoteProjectTabs: changed ? openRemoteProjectTabs : prev.openRemoteProjectTabs,
        ...(bindingOrigin && prev.projectBinding ? { projectBinding: { ...prev.projectBinding, gitOriginUrl: bindingOrigin } } : {}),
      };
    });
  }, [list, needed]);
}

/**
 * One DAEX Cloud tab per repository. A tab saved as `repo:<address>` before
 * the account knew the repository and its account project's tab are the
 * same repository: whenever both are open (a window restored with both, or
 * an older build opened the second), the one in front stays and the other
 * closes. Two account projects' tabs never join (see
 * `oneAdeCloudTabPerRepository`). Runs only when the open tabs change.
 */
export function useOneAdeCloudTabPerRepository(): void {
  const tabs = useAppStore((state) => state.openRemoteProjectTabs);
  const frontKey = useAppStore((state) => state.projectBinding?.key ?? null);
  useEffect(() => {
    const kept = oneAdeCloudTabPerRepository(tabs, frontKey);
    if (kept.length === tabs.length) return;
    const store = useAppStore.getState();
    const keptKeys = new Set(kept.map((entry) => entry.key));
    const dropped = tabs.filter((entry) => !keptKeys.has(entry.key)).map((entry) => entry.key);
    store.setOpenRemoteProjectTabs((current) => current.filter((entry) => !dropped.includes(entry.key)));
    for (const key of dropped) store.evictProjectState(key);
  }, [frontKey, tabs]);
}

/**
 * While the tab in front is bound to ADE Cloud, an own computer with a copy
 * of its repository that comes online takes the tab. The page the person is
 * on stays (`carryWorkView`). A lane's own ADE Cloud computer never takes a
 * tab: ADE Cloud is already the tab's machine. One try per copy while it
 * stays online, so a copy that refuses the open does not loop. A copy that
 * goes offline is forgotten, so its next return tries again.
 */
export function useAdeCloudTabFollowsCopy(): void {
  const binding = useAppStore((state) => state.projectBinding);
  const busy = useAppStore((state) => state.projectTransition != null);
  const onAdeCloud = isAdeCloudBinding(binding);
  const copies = useActiveRepositoryCopies(onAdeCloud);
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const online = new Set(copies.flatMap((entry) => (entry.online && entry.address ? [entry.address.key] : [])));
    for (const key of tried.current) {
      if (!online.has(key)) tried.current.delete(key);
    }
    if (!onAdeCloud || busy) return;
    const copy = copies.find((entry) => (
      entry.online && entry.address && !entry.isAdeCloud && !isAdeCloudBinding(entry.address) && !tried.current.has(entry.address.key)
    ));
    const address = copy?.address;
    if (!address) return;
    tried.current.add(address.key);
    const store = useAppStore.getState();
    const open = address.kind === "local"
      ? store.switchProjectToPath(address.rootPath, { carryWorkView: true })
      : store.switchRemoteProject(address.targetId, address.projectId, { carryWorkView: true });
    void Promise.resolve(open).catch((error: unknown) => {
      captureError(error, { fingerprint: ["repository-tabs", "ade-cloud-follow-copy"], level: "warning", handled: true });
    });
  }, [busy, copies, onAdeCloud]);
}
