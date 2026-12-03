import type { DeeplinkTarget } from "../../../shared/deeplinks";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { navigateToAppTarget, openAdeDeeplink } from "../../lib/openExternal";
import { rootAppStoreApi } from "../../state/appStore";
import { machineEntryForBinding } from "../../state/crossMachineLanes";
import type { ChatRuntimeScope } from "./ChatRuntimeScope";
import { openIssueRef } from "../../lib/issueNavigation";
import { resolveProjectGitHubNumber } from "../issues/githubIssueStore";
import { isActiveBindingPin } from "../../lib/chatMachineRouting";

/**
 * Opening the `ade://` links that appear inside a chat — a chip in a reply, a
 * link in a scene — against that chat's lane and machine rather than the tab's.
 */

/**
 * The machine that holds the chat's lane, or null when the chat runs on the
 * tab's own copy (its pin names the tab's binding) or its machine is unknown.
 * Read on click, so a transcript of pills holds no extra store subscription.
 * Before the union has read that machine, the pin still names it: a remote pin
 * by its target id, a local pin as This computer.
 */
export function chatMachineId(scope: Pick<ChatRuntimeScope, "pin">): string | null {
  const pin = scope.pin;
  const state = rootAppStoreApi.getState();
  if (!pin || pin.key === state.projectBinding?.key) return null;
  return machineEntryForBinding(state, pin)?.machineId
    ?? (pin.kind === "remote" ? pin.targetId : THIS_MACHINE_ID);
}

/**
 * The machine whose Computer settings a chip in this chat should open: the
 * chat's machine, or — when the chat runs on the tab's own machine — the tab's
 * bound machine. Settings with no `?machine=` would open This computer, which
 * is wrong whenever the tab itself is bound to another computer.
 */
export function chatSettingsMachineId(scope: Pick<ChatRuntimeScope, "pin">): string {
  const chatMachine = chatMachineId(scope);
  if (chatMachine) return chatMachine;
  const state = rootAppStoreApi.getState();
  const binding = state.projectBinding;
  if (!binding) return THIS_MACHINE_ID;
  return machineEntryForBinding(state, binding)?.machineId
    ?? (binding.kind === "remote" ? binding.targetId : THIS_MACHINE_ID);
}

/**
 * Open an `ade://` link that appeared in a chat (a chip, a scene), resolved
 * against that chat's lane and machine rather than the tab's.
 */
export function openChatDeeplinkTarget(
  url: string,
  target: DeeplinkTarget,
  /** `rootPath`: the chat's project root on its machine, when the surface knows it. */
  scope: Pick<ChatRuntimeScope, "laneId" | "pin"> & { rootPath?: string | null },
): void {
  // A bare SHA in a reply names no lane. It is a commit of the lane this chat
  // works in, on the machine this chat runs on. Without that, the click has
  // nothing to open and shows the "lives on another machine" modal.
  if (target.kind === "commit" && !target.laneId && scope.laneId) {
    navigateToAppTarget({ kind: "commit", sha: target.sha, laneId: scope.laneId, machineId: chatMachineId(scope) });
    return;
  }
  if (target.kind === "session") {
    // The link names a chat, not this chat's lane; the app finds its lane and
    // machine itself (local first, then every connected machine).
    navigateToAppTarget({ kind: "chat", sessionId: target.sessionId });
    return;
  }
  // A commit that names its own lane (a chip carrying one) still belongs to the
  // chat's machine: the generic route would resolve the lane against the tab's,
  // where a same-id local lane could win before the chat's remote one.
  if (target.kind === "commit" && target.laneId) {
    navigateToAppTarget({
      kind: "commit",
      sha: target.sha,
      laneId: target.laneId,
      machineId: chatMachineId(scope),
      envelope: target.envelope ?? null,
    });
    return;
  }
  // `#1407` in an agent's reply names a PR with no repo. It is the project's
  // repository's `#1407`, and the PR route gets that repository with it: a
  // number alone leaves the PRs page with nothing to show until the PR turns
  // up in the list it happens to have loaded.
  //
  // GitHub numbers issues and pull requests from one sequence, so `#1407` may
  // be an issue: an issue opens in the issue viewer, where you are; anything
  // else takes the PR route. The chat's machine asks GitHub; with none known,
  // the PRs page still reads a number as its own repository's.
  if (target.kind === "pr" && !target.repoOwner) {
    const prNumber = target.prNumber;
    const openPr = (repo?: { owner: string; repo: string } | null) => navigateToAppTarget({
      kind: "pr",
      prNumber,
      ...(repo ? { repoOwner: repo.owner, repoName: repo.repo } : {}),
    });
    // The chat's project, asked through the chat's machine. A surface that
    // does not say its project root (a scene) only asks when the chat runs on
    // the tab's copy, whose root is the tab's.
    const state = rootAppStoreApi.getState();
    const tabRoot = state.projectBinding?.kind === "remote"
      ? state.projectBinding.rootPath ?? null
      : state.project?.rootPath ?? null;
    const chatPin = scope.pin;
    const projectRoot = scope.rootPath
      ?? (chatPin && isActiveBindingPin(chatPin, state.projectBinding) ? tabRoot : null);
    if (!chatPin || !projectRoot) {
      openPr();
      return;
    }
    void resolveProjectGitHubNumber(projectRoot, prNumber, chatPin)
      .then((resolved) => {
        if (resolved?.issue && !resolved.issue.isPullRequest) {
          openIssueRef({
            ref: { provider: "github", owner: resolved.owner, repo: resolved.repo, number: prNumber, url: resolved.issue.url },
            source: "chip",
            pin: scope.pin,
          });
          return;
        }
        openPr(resolved);
      })
      .catch(() => openPr());
    return;
  }
  // A lane id names a lane on the chat's machine; a pinned chat's lane is not
  // in the tab's own lane list.
  if (target.kind === "lane") {
    navigateToAppTarget({ kind: "lane", laneId: target.laneId, machineId: chatMachineId(scope), envelope: target.envelope ?? null });
    return;
  }
  openAdeDeeplink(url);
}
