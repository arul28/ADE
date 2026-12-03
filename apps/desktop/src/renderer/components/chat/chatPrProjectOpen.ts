// A PR chip in a scout's chat (the Scouts tab's page, or the project's scout
// page at the bottom left) opens the PR where PRs live: its project's PRs tab,
// with that PR selected. A scout chat has no PR tool beside it, and the Scouts
// tab is not a project tab, so the Work page's "beside the chat" routes
// (`chipActions.openPullRequest`) have nowhere to show it; the in-app browser
// they fall back to is not on screen there either, so the click did nothing.
//
// The project is found by repository, not by the scout's machine: the tab in
// front, another open tab, then a copy this computer or another of its
// machines knows (`project.findForRepo`). A repository renamed on GitHub
// (arul28/ADE became arul28/DAEX) is one repository under both addresses
// (`sameRepository` and the account's project list). With no copy anywhere,
// the PR opens on GitHub: the click always lands somewhere.

import { createContext } from "react";

import { githubRepoIdentityFromOrigin } from "../../../shared/accountProject";
import { captureError } from "../../../shared/sentry/capture";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { githubRepoSlugsEqual, type GithubRepoSlug } from "../../../shared/githubRemote";
import type { OpenProjectBinding } from "../../../shared/types";
import {
  canOpenUrlOnThisMachine,
  navigateToAppTarget,
  openExternalUrl,
  openUrlInAdeBrowser,
} from "../../lib/openExternal";
import { readAccountProjectList, sameRepositoryNow } from "../../state/accountProjectListStore";
import { useAppStore } from "../../state/appStore";
import { originUrlForBinding, rememberedLocalOrigin } from "../lanes/laneMachines";

/**
 * True inside a scout's transcript (`persistent_identity`): a PR chip there
 * opens the PR on its project's PRs tab (`openPrInItsProject`).
 */
export const ChipPrOpensInProjectContext = createContext(false);

type Place =
  | { kind: "active"; slug: GithubRepoSlug }
  | { kind: "local"; rootPath: string; slug: GithubRepoSlug }
  | { kind: "remote"; targetId: string; projectId: string; slug: GithubRepoSlug };

function repoKeyOf(slug: GithubRepoSlug): string | null {
  return accountRepoScopeKey(`https://github.com/${slug.owner}/${slug.repo}`);
}

function slugOfOrigin(origin: string | null | undefined): GithubRepoSlug | null {
  const identity = githubRepoIdentityFromOrigin(origin);
  return identity && identity.host === "github.com" ? { owner: identity.owner, repo: identity.name } : null;
}

/** The repository a tab's copy belongs to, when it is a GitHub repository. */
function slugOfBinding(binding: OpenProjectBinding | null | undefined): GithubRepoSlug | null {
  return slugOfOrigin(originUrlForBinding(binding));
}

function sameRepo(candidate: GithubRepoSlug | null, target: GithubRepoSlug): boolean {
  if (!candidate) return false;
  if (githubRepoSlugsEqual(candidate, target)) return true;
  return sameRepositoryNow(repoKeyOf(candidate), repoKeyOf(target));
}

/**
 * Every github.com address of the target's repository: the link's own first,
 * then the other addresses the account's project list joins to it (a renamed
 * repository), so a copy registered under either one is found.
 */
function repositoryAddresses(target: GithubRepoSlug): GithubRepoSlug[] {
  const out: GithubRepoSlug[] = [target];
  const list = readAccountProjectList();
  if (list.state !== "ready") return out;
  const targetKey = repoKeyOf(target);
  for (const project of list.projects) {
    for (const key of [project.repoKey, ...project.aliases]) {
      const slug = slugOfOrigin(`https://${key.replace(/^repo:/i, "")}`);
      if (!slug || out.some((known) => githubRepoSlugsEqual(known, slug))) continue;
      if (sameRepositoryNow(repoKeyOf(slug), targetKey)) out.push(slug);
    }
  }
  return out;
}

/** An open tab of the repository: the one in front first. */
function openTabPlace(target: GithubRepoSlug): Place | null {
  const state = useAppStore.getState();
  const active = slugOfBinding(state.projectBinding);
  if (sameRepo(active, target)) return { kind: "active", slug: active! };
  for (const tab of state.openRemoteProjectTabs) {
    const slug = slugOfBinding(tab);
    if (sameRepo(slug, target)) return { kind: "remote", targetId: tab.targetId, projectId: tab.projectId, slug: slug! };
  }
  for (const rootPath of state.openProjectTabRoots) {
    const slug = slugOfOrigin(rememberedLocalOrigin(rootPath));
    if (sameRepo(slug, target)) return { kind: "local", rootPath, slug: slug! };
  }
  return null;
}

/** A copy that is not open: this computer's recents, then another machine of the account. */
async function knownCopyPlace(target: GithubRepoSlug): Promise<Place | null> {
  const find = window.ade?.project?.findForRepo;
  if (typeof find !== "function") return null;
  for (const slug of repositoryAddresses(target)) {
    const match = await Promise.resolve(find({ repoOwner: slug.owner, repoName: slug.repo })).catch((error: unknown) => {
      console.warn("[chips] project lookup for the PR's repository failed", error);
      return null;
    });
    if (!match?.rootPath) continue;
    return match.remote
      ? { kind: "remote", targetId: match.remote.targetId, projectId: match.remote.projectId, slug }
      : { kind: "local", rootPath: match.rootPath, slug };
  }
  return null;
}

let openSeq = 0;

/**
 * Opens PR `number` of `repo` on its project's PRs tab, switching to (or
 * opening) that project first. Resolves false, having done nothing, when
 * DAEX has no copy of the repository: the caller opens GitHub. A newer chip
 * click while this one looks up the project wins.
 */
export async function openPrInItsProject(repo: GithubRepoSlug, number: number): Promise<boolean> {
  const seq = ++openSeq;
  const place = openTabPlace(repo) ?? await knownCopyPlace(repo);
  if (seq !== openSeq) return true;
  if (!place) return false;
  const state = useAppStore.getState();
  try {
    if (place.kind === "local") await state.switchProjectToPath(place.rootPath);
    else if (place.kind === "remote") await state.switchRemoteProject(place.targetId, place.projectId);
  } catch (error) {
    console.warn("[chips] could not open the PR's project; opening GitHub", error);
    captureError(error, { level: "warning", handled: true, fingerprint: ["scout-pr-open", "switch-project"] });
    return false;
  }
  if (seq !== openSeq) return true;
  const now = useAppStore.getState();
  // Home (New Tab) covers the tab in front.
  if (now.isNewTabOpen) now.cancelNewTab();
  // The project's own address of the repository, so its PR rows match the
  // route even when the link used the repository's old name.
  navigateToAppTarget({ kind: "pr", prNumber: number, repoOwner: place.slug.owner, repoName: place.slug.repo });
  return true;
}

/** The PR on GitHub, in the system browser (a scout's page has no browser beside it). */
export function openPrOnGitHub(repo: GithubRepoSlug, number: number): void {
  openExternalUrl(`https://github.com/${repo.owner}/${repo.repo}/pull/${number}`);
}

/** PR `number` of `repo` on its project's PRs tab, else on GitHub. */
export function openPrInProjectOrGitHub(repo: GithubRepoSlug, number: number): void {
  void openPrInItsProject(repo, number)
    .catch((error: unknown) => {
      captureError(error, { level: "warning", handled: true, fingerprint: ["scout-pr-open", "find-project"] });
      return false;
    })
    .then((opened) => {
      if (!opened) openPrOnGitHub(repo, number);
    });
}

/** The repository and number of a `https://github.com/<owner>/<repo>/pull/<n>` link. */
export function githubPullFromUrl(url: string | null | undefined): { repo: GithubRepoSlug; number: number } | null {
  const match = url?.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
  if (!match) return null;
  return { repo: { owner: match[1]!, repo: match[2]!.replace(/\.git$/i, "") }, number: Number(match[3]) };
}

/**
 * A link clicked in a scout's transcript. A PR opens on its project's PRs
 * tab. On the Scouts tab (`onScoutsTab`) no browser pane is on screen, so any
 * other web page opens in the system browser; a link only the chat's machine
 * can reach (its `localhost`) still goes to DAEX's browser.
 */
export function openScoutTranscriptLink(
  url: string,
  options: { onScoutsTab: boolean; runtimePin: OpenProjectBinding | null },
): void {
  const pr = githubPullFromUrl(url);
  if (pr) {
    openPrInProjectOrGitHub(pr.repo, pr.number);
    return;
  }
  if (options.onScoutsTab && canOpenUrlOnThisMachine(url, { runtimePin: options.runtimePin })) {
    openExternalUrl(url);
    return;
  }
  openUrlInAdeBrowser(url, { runtimePin: options.runtimePin });
}

/** The scout's own project's repository, for a bare `#123` that names none. */
export function repoOfChatBinding(binding: OpenProjectBinding | null | undefined): GithubRepoSlug | null {
  return slugOfBinding(binding);
}
