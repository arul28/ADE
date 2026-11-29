/**
 * The ADE Cloud binding: a project tab that is bound to ADE Cloud, the one
 * machine every account always has.
 *
 * A project tab binds to an own computer's copy when one is online. When none
 * is, the tab binds to ADE Cloud with this binding. The tab then renders the
 * normal project tabs. Its lanes and chats come from the account (the saved
 * copies of each cloud lane), and every action on a lane still goes to that
 * lane's own computer through the lane's own pin.
 *
 * The binding is a `remote` binding with a reserved target id, not a new
 * binding kind, so every reader of `OpenProjectBinding` keeps working.
 */

import type { OpenProjectBinding, RemoteOpenProjectBinding } from "../types/core";
import { ADE_CLOUD_MACHINE_ID, ADE_CLOUD_NAME } from "../adeCloudMachine";
import { savedChatsMachineKey } from "../cloudSavedChats";
import { normalizeGitRemoteIdentity } from "../crossMachineHandoff";
import { remoteProjectBindingKey } from "../projectIdentity";

export { ADE_CLOUD_MACHINE_ID, ADE_CLOUD_NAME };

/** What the tab knows about the account project it shows. */
export type AdeCloudBindingProject = {
  /** The account project id (`ap_…`), or the repository's address before the account knows it. */
  accountProjectId: string;
  displayName: string;
  gitOriginUrl?: string | null;
  iconDataUrl?: string | null;
};

/** A remote binding whose machine is ADE Cloud itself. */
export type AdeCloudOpenProjectBinding = RemoteOpenProjectBinding & { targetId: typeof ADE_CLOUD_MACHINE_ID };

/** The folder value of an ADE Cloud binding. It names no folder on any machine. */
export function adeCloudBindingRoot(accountProjectId: string): string {
  return `remote:${accountProjectId}`;
}

const ADE_CLOUD_BINDING_KEY_PREFIX = remoteProjectBindingKey(ADE_CLOUD_MACHINE_ID, "");

/**
 * The account project id a DAEX Cloud tab id names. A tab saved before its
 * repository was known is keyed by its binding (`remote:__ade_cloud__:ap_…`),
 * and a restore that took that key for the id prefixed it once more. Every
 * copy of the prefix comes off, so such a tab heals on its next restore.
 */
export function adeCloudAccountProjectId(id: string): string {
  let rest = id.trim();
  while (rest.startsWith(ADE_CLOUD_BINDING_KEY_PREFIX)) rest = rest.slice(ADE_CLOUD_BINDING_KEY_PREFIX.length).trim();
  return rest;
}

/** The binding of a project tab that is bound to ADE Cloud. */
export function adeCloudBinding(project: AdeCloudBindingProject): AdeCloudOpenProjectBinding {
  const id = adeCloudAccountProjectId(project.accountProjectId);
  return {
    kind: "remote",
    key: remoteProjectBindingKey(ADE_CLOUD_MACHINE_ID, id),
    targetId: ADE_CLOUD_MACHINE_ID,
    runtimeName: ADE_CLOUD_NAME,
    transport: "paired",
    projectId: id,
    rootPath: adeCloudBindingRoot(id),
    displayName: project.displayName.trim() || id,
    gitOriginUrl: project.gitOriginUrl?.trim() || null,
    iconDataUrl: project.iconDataUrl ?? null,
  };
}

/** Whether this binding is a project tab bound to ADE Cloud (not a lane's own computer). */
export function isAdeCloudBinding(binding: OpenProjectBinding | null | undefined): binding is AdeCloudOpenProjectBinding {
  return binding?.kind === "remote" && binding.targetId === ADE_CLOUD_MACHINE_ID;
}

/** Whether a target id names ADE Cloud as a machine. */
export function isAdeCloudTargetId(targetId: string | null | undefined): boolean {
  return targetId === ADE_CLOUD_MACHINE_ID;
}

/**
 * Whether this pin is answered by the account and not by a computer: the ADE
 * Cloud tab binding, or a lane pin of a cloud computer this window has no
 * connection to (`cloud-saved:<machineKey>`). Reads of such a pin never wake
 * a computer.
 */
export function isAccountAnsweredPin(pin: OpenProjectBinding | null | undefined): boolean {
  return pin?.kind === "remote" && (pin.targetId === ADE_CLOUD_MACHINE_ID || savedChatsMachineKey(pin.targetId) != null);
}

/**
 * The repository a DAEX Cloud tab shows: its origin, or the address in a
 * `repo:<host>/<owner>/<name>` id. Null for any other tab.
 */
function adeCloudTabRepository(binding: OpenProjectBinding): string | null {
  if (!isAdeCloudBinding(binding)) return null;
  const id = adeCloudAccountProjectId(binding.projectId);
  return normalizeGitRemoteIdentity(binding.gitOriginUrl ?? null)
    ?? (id.startsWith("repo:") ? normalizeGitRemoteIdentity(id.slice("repo:".length)) : null);
}

const isAccountProjectTab = (binding: OpenProjectBinding): boolean =>
  isAdeCloudBinding(binding) && adeCloudAccountProjectId(binding.projectId).startsWith("ap_");

/*
 * Only a tab keyed `repo:<address>` joins another tab of its repository; two
 * account project tabs never join. The account server keeps one project per
 * address (account_project_aliases' primary key is the account and the
 * address), but a project keeps its own address after another project takes
 * it: a repository deleted and created again under the same name has a new
 * repository id, so it gets a new project and the address moves to it
 * (`resolveIdentity` in apps/account-directory/src/accountProjects/store.ts),
 * while the old project, still live, shows the same origin.
 */

/**
 * The project of the DAEX Cloud tab already open for `project`'s repository,
 * so one repository has one DAEX Cloud tab: a tab keyed `repo:<address>`
 * before the account knew the repository and one keyed by its account
 * project id are the same repository. `project` itself when none is open, or
 * when more than one account project's tab shows that repository.
 */
export function openAdeCloudTabFor(
  tabs: readonly RemoteOpenProjectBinding[],
  project: AdeCloudBindingProject,
): AdeCloudBindingProject {
  const requested = adeCloudBinding(project);
  if (tabs.some((entry) => entry.key === requested.key)) return project;
  const repository = adeCloudTabRepository(requested);
  if (!repository) return project;
  const same = tabs.filter((entry) => adeCloudTabRepository(entry) === repository);
  const accountTabs = same.filter(isAccountProjectTab);
  const open = isAccountProjectTab(requested)
    ? same.find((entry) => !isAccountProjectTab(entry))
    : accountTabs.length > 1 ? undefined : accountTabs[0] ?? same[0];
  if (!open) return project;
  return {
    accountProjectId: open.projectId,
    displayName: open.displayName,
    gitOriginUrl: open.gitOriginUrl?.trim() || project.gitOriginUrl || null,
    iconDataUrl: open.iconDataUrl ?? project.iconDataUrl ?? null,
  };
}

/**
 * Saved tabs with one DAEX Cloud tab per repository: a window that saved a
 * `repo:` tab and an account project's tab for one repository restores one.
 * The tab in front stays, else the account project's. When two account
 * projects show one repository, every account project tab stays and a
 * `repo:` tab stays too (it can't tell which one it is). Other tabs are kept.
 */
export function oneAdeCloudTabPerRepository<T extends OpenProjectBinding>(tabs: readonly T[], frontKey: string | null): T[] {
  const groups = new Map<string, T[]>();
  for (const entry of tabs) {
    const repository = adeCloudTabRepository(entry);
    if (repository) groups.set(repository, [...(groups.get(repository) ?? []), entry]);
  }
  const dropped = new Set<T>();
  const rank = (binding: T) => (binding.key === frontKey ? 2 : isAccountProjectTab(binding) ? 1 : 0);
  for (const group of groups.values()) {
    const addressTabs = group.filter((entry) => !isAccountProjectTab(entry));
    const accountTabs = group.filter(isAccountProjectTab);
    const candidates = accountTabs.length > 1 ? addressTabs : group;
    const keep = candidates.reduce<T | null>((best, entry) => (!best || rank(entry) > rank(best) ? entry : best), null);
    for (const entry of candidates) if (entry !== keep) dropped.add(entry);
  }
  return tabs.filter((entry) => !dropped.has(entry));
}
