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

import { createContext, useContext } from "react";
import { openIssueRef } from "../../lib/issueNavigation";
import { resolveProjectGitHubNumber } from "../issues/githubIssueStore";

import { githubRepoIdentityFromOrigin } from "../../../shared/accountProject";
import { captureError } from "../../../shared/sentry/capture";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { githubRepoSlugsEqual, type GithubRepoSlug } from "../../../shared/githubRemote";
import type { OpenProjectBinding } from "../../../shared/types";
import {
  canOpenUrlOnThisMachine,
  navigateToAppTarget,
  openExternalUrl,
} from "../../lib/openExternal";
import { readAccountProjectList, sameRepositoryNow } from "../../state/accountProjectListStore";
import { useAppStore } from "../../state/appStore";
import { originUrlForBinding, rememberedLocalOrigin } from "../lanes/laneMachines";
import { useChatPaneScope } from "./agentChatApi";

/**
 * True inside a scout's transcript (`persistent_identity`): a PR chip there
 * opens the PR on its project's PRs tab (`openPrInItsProject`).
 */
export const ChipPrOpensInProjectContext = createContext(false);

/**
 * True when the transcript is drawn on the Scouts tab, where no browser pane
 * is on screen: a chat with the bots scope, or a scout's started chat read
 * through its project's copy (`BotChildChatPage`, which provides it).
 */
export const OnScoutsTabContext = createContext(false);

/** How links in this transcript open: a scout's rules, and whether it is on the Scouts tab. */
export function useScoutTranscriptLinks(): { scout: boolean; onScoutsTab: boolean } {
  const scout = useContext(ChipPrOpensInProjectContext);
  const scoutsTab = useContext(OnScoutsTabContext);
  const paneScope = useChatPaneScope();
  return { scout, onScoutsTab: scoutsTab || paneScope?.kind === "bot" };
}

type Place =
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
  const front = state.projectBinding;
  const active = slugOfBinding(front);
  if (front && sameRepo(active, target)) {
    return front.kind === "remote"
      ? { kind: "remote", targetId: front.targetId, projectId: front.projectId, slug: active! }
      : { kind: "local", rootPath: front.rootPath, slug: active! };
  }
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
      captureError(error, { level: "warning", handled: true, fingerprint: ["scout-pr-open", "find-for-repo"] });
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
// Project switches from PR clicks run one after another, so an older click's
// switch can never land after a newer one's and leave its project in front.
let switchQueue: Promise<unknown> = Promise.resolve();

function pathKey(rootPath: string): string {
  const unified = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:\//i.test(unified) ? unified.toLowerCase() : unified;
}

/**
 * The project tab in front is `binding`'s copy: the same machine's project
 * for another machine, the same checkout (or the same repository) here.
 */
export function projectInFrontIs(binding: OpenProjectBinding): boolean {
  // The tab in front, on purpose: this asks which project the window shows.
  const state = useAppStore.getState();
  const front = state.projectBinding;
  if (!front || front.kind !== binding.kind) return false;
  if (front.kind === "remote" && binding.kind === "remote") {
    return front.targetId === binding.targetId && front.projectId === binding.projectId;
  }
  if (pathKey(front.rootPath) === pathKey(binding.rootPath)) return true;
  const wanted = slugOfBinding(binding);
  return wanted !== null && sameRepo(slugOfBinding(front), wanted);
}

/**
 * Opens PR `number` of `repo` on its project's PRs tab, switching to (or
 * opening) that project first. Resolves false, having done nothing, when
 * DAEX has no copy of the repository: the caller opens GitHub. A newer chip
 * click while this one is under way wins. The PRs route goes only to the
 * project it was meant for: when another one ends up in front (picked by the
 * person meanwhile), it resolves false and the PR opens on GitHub.
 */
export async function openPrInItsProject(repo: GithubRepoSlug, number: number): Promise<boolean> {
  const seq = ++openSeq;
  const place = openTabPlace(repo) ?? await knownCopyPlace(repo);
  if (seq !== openSeq) return true;
  if (!place) return false;
  const switched = switchQueue.catch(() => undefined).then(async () => {
    if (seq !== openSeq) return;
    const state = useAppStore.getState();
    // Read at run time: a switch queued before this click may have moved the
    // window off the repository that was in front when it was clicked.
    if (sameRepo(slugOfBinding(state.projectBinding), place.slug)) return;
    if (place.kind === "local") await state.switchProjectToPath(place.rootPath);
    else await state.switchRemoteProject(place.targetId, place.projectId);
  });
  switchQueue = switched;
  try {
    await switched;
  } catch (error) {
    // A newer click owns the window: no GitHub page for this one.
    if (seq !== openSeq) return true;
    console.warn("[chips] could not open the PR's project; opening GitHub", error);
    captureError(error, { level: "warning", handled: true, fingerprint: ["scout-pr-open", "switch-project"] });
    return false;
  }
  if (seq !== openSeq) return true;
  const now = useAppStore.getState();
  // Another project ended up in front (the person picked one meanwhile, or
  // the switch did not land): the PR still opens, on GitHub.
  if (!sameRepo(slugOfBinding(now.projectBinding), place.slug)) return false;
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

/**
 * A bare `#123` (or `ade://pr/123`) in a scout's transcript: a number of the
 * chat's own project, which may be an issue. Asked of GitHub through the
 * chat's machine first: an issue opens as one, a PR on its project's PRs tab
 * (else GitHub). False when the chat names no project: the caller's route.
 */
export function openBareNumberOfChatProject(
  number: number,
  scope: { binding: OpenProjectBinding | null; pin: OpenProjectBinding | null; rootPath: string | null },
): boolean {
  const repo = slugOfBinding(scope.binding);
  const pin = scope.pin;
  const projectRoot = scope.rootPath ?? pin?.rootPath ?? null;
  if (!repo || !pin || !projectRoot) return false;
  void resolveProjectGitHubNumber(projectRoot, number, pin)
    .catch((error: unknown) => {
      // Still opens, as a PR of the chat's project.
      console.warn("[chips] GitHub lookup of a bare number failed; opening it as a PR", error);
      return null;
    })
    .then((resolved) => {
      if (resolved?.issue && !resolved.issue.isPullRequest) {
        openIssueRef({
          ref: { provider: "github", owner: resolved.owner, repo: resolved.repo, number, url: resolved.issue.url },
          source: "chip",
          pin,
        });
        return;
      }
      openPrInProjectOrGitHub(resolved ? { owner: resolved.owner, repo: resolved.repo } : repo, number);
    });
  return true;
}

/** The repository and number of a `https://github.com/<owner>/<repo>/pull/<n>` link. */
export function githubPullFromUrl(url: string | null | undefined): { repo: GithubRepoSlug; number: number } | null {
  const match = url?.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
  if (!match) return null;
  return { repo: { owner: match[1]!, repo: match[2]!.replace(/\.git$/i, "") }, number: Number(match[3]) };
}

/**
 * A link clicked in a scout's transcript, when the scout's rules own it: a
 * PR opens on its project's PRs tab; on the Scouts tab (`onScoutsTab`) no
 * browser pane is on screen, so any other web page opens in the system
 * browser. Returns false for everything else (a link only the chat's machine
 * can reach, any link off the Scouts tab): the caller opens it its usual way,
 * which keeps the person's link setting.
 */
export function openScoutTranscriptLink(
  url: string,
  options: { onScoutsTab: boolean; runtimePin: OpenProjectBinding | null },
): boolean {
  const pr = githubPullFromUrl(url);
  if (pr) {
    openPrInProjectOrGitHub(pr.repo, pr.number);
    return true;
  }
  if (options.onScoutsTab && canOpenUrlOnThisMachine(url, { runtimePin: options.runtimePin })) {
    openExternalUrl(url);
    return true;
  }
  return false;
}

