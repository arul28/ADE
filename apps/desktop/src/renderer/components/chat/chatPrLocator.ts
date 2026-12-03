import type { LaneSummary, OpenProjectBinding, PrState, PrSummary, TerminalSessionSummary } from "../../../shared/types";
import { listPrsCoalesced } from "../../lib/prReadCache";
import { projectStateKeyForBinding, rootAppStoreApi } from "../../state/appStore";
import { buildAllMachineLanes, machineBlockedReason, routableMachines, type AllMachineLanes, type LaneMachine } from "../../state/laneMachineRouting";
import { buildPrMachineIndex } from "../prs/state/prMachines";
import { loadGitHubIssue, resolveProjectGitHubNumber } from "../issues/githubIssueStore";

/**
 * Where a pull request named in a chat can be read, beyond the chat's own
 * machine. A PR row lives in the database of the machine that owns its lane,
 * so a DAEX Cloud chat's PR is unknown to the laptop; the PR itself is
 * GitHub's, so when no reachable machine has its row it is read from GitHub.
 *
 * Everything here is about the chat's project. The account's machine union in
 * the store describes the project tab in front; it is used only when the
 * chat's own copy is one of its machines, so a chat in another project never
 * resolves against the front tab's repository or machines.
 */

export type PrLookupTarget = { number: number; owner: string | null; repo: string | null };

export type PrOnMachine = {
  pr: PrSummary;
  machine: LaneMachine;
  lane: LaneSummary | null;
  /** The lane's chats on that machine, newest activity first. */
  laneChats: TerminalSessionSummary[];
  /** Null when calls can go there now; else why they wait (offline, unreachable). */
  blockedReason: string | null;
};

function matches(pr: PrSummary, target: PrLookupTarget): boolean {
  if (pr.githubPrNumber !== target.number) return false;
  if (target.owner && pr.repoOwner.toLowerCase() !== target.owner.toLowerCase()) return false;
  if (target.repo && pr.repoName.toLowerCase() !== target.repo.toLowerCase()) return false;
  return true;
}

function newestFirst(a: TerminalSessionSummary, b: TerminalSessionSummary): number {
  return Date.parse(b.lastActivityAt ?? b.startedAt) - Date.parse(a.lastActivityAt ?? a.startedAt);
}

/** The project's machines, when the chat's copy (`chatBinding`) is one of them; else null. */
function chatProjectMachines(chatBinding: OpenProjectBinding | null): AllMachineLanes | null {
  if (!chatBinding) return null;
  const state = rootAppStoreApi.getState();
  const all = buildAllMachineLanes({
    activeBinding: state.projectBinding ?? null,
    activeLanes: state.lanes ?? [],
    machines: state.crossMachineLanesByMachineId ?? {},
  });
  return all.machines.some((machine) => machine.pin?.key === chatBinding.key) ? all : null;
}

/**
 * The PR's row on any machine of the chat's project other than the chat's own
 * (`chatBinding`, already asked). Owners come from the PRs page's own index
 * (`buildPrMachineIndex`), so both surfaces agree on who owns a PR and when it
 * is offline. A number with no repository resolves only when every candidate
 * is one repo's PR.
 */
export async function findPrOnOtherMachines(
  target: PrLookupTarget,
  chatBinding: OpenProjectBinding | null,
): Promise<PrOnMachine | null> {
  const all = chatProjectMachines(chatBinding);
  if (!all) return null;
  const state = rootAppStoreApi.getState();
  const index = buildPrMachineIndex(all);
  const candidates: PrOnMachine[] = [];
  const chatsOf = (pr: PrSummary, sessions: readonly TerminalSessionSummary[]) =>
    sessions.filter((row) => row.laneId === pr.laneId && !row.ptyId).sort(newestFirst);

  // The tab's machine keeps its rows in its own list, not in the index.
  const bound = index.boundMachine;
  if (bound?.pin && bound.pin.key !== chatBinding?.key) {
    const rows = await listPrsCoalesced({ pin: bound.pin, projectRoot: bound.pin.rootPath })
      .catch((error: unknown) => {
        console.warn("[chips] PR lookup on the tab's machine failed", error);
        return [] as PrSummary[];
      });
    const sessions = state.sessionsCacheByProject[projectStateKeyForBinding(bound.pin)] ?? [];
    for (const pr of rows) {
      if (!pr.laneId || pr.unmapped || !matches(pr, target)) continue;
      candidates.push({
        pr,
        machine: bound,
        lane: (index.lanesByMachineId.get(bound.machineId) ?? []).find((lane) => lane.id === pr.laneId) ?? null,
        laneChats: chatsOf(pr, sessions),
        blockedReason: machineBlockedReason(bound),
      });
    }
  }
  for (const link of index.foreignByCoord.values()) {
    if (link.machine.pin?.key === chatBinding?.key || !matches(link.pr, target)) continue;
    candidates.push({
      pr: link.pr,
      machine: link.machine,
      lane: link.lane,
      laneChats: chatsOf(link.pr, all.sessionsByMachineId.get(link.machine.machineId) ?? []),
      blockedReason: link.offlineMessage,
    });
  }
  if (!target.owner || !target.repo) {
    const repos = new Set(candidates.map(({ pr }) => `${pr.repoOwner}/${pr.repoName}`.toLowerCase()));
    if (repos.size > 1) return null;
  }
  return candidates.find((candidate) => !candidate.blockedReason) ?? candidates[0] ?? null;
}

/**
 * The copies that may ask GitHub for the chat's project, reachable ones only:
 * the chat's own when its machine is online, then the project's other online
 * machines. A sleeping computer is not asked (a read must not wake it).
 */
export function githubReaderPins(chatBinding: OpenProjectBinding | null): OpenProjectBinding[] {
  if (!chatBinding) return [];
  const all = chatProjectMachines(chatBinding);
  if (!all) return [chatBinding];
  const online = routableMachines(all.machines).filter((machine) => machine.online && machine.pin);
  const chatMachine = online.find((machine) => machine.pin?.key === chatBinding.key) ?? null;
  return [chatMachine, ...online.filter((machine) => machine !== chatMachine)]
    .flatMap((machine) => (machine?.pin ? [machine.pin] : []));
}

/** `title` and `state` are null when GitHub did not answer (the coordinates still hold). */
export type GitHubPrFacts = {
  owner: string;
  repo: string;
  title: string | null;
  state: PrState | null;
  /** The copy that answered; null when none did. */
  readerKey: string | null;
};

/**
 * What GitHub says the PR is: its repository (the chip's, else the project's),
 * title and state, asked through the first of `pins` that answers. Null when
 * `#number` is an issue, or no copy answered and the repository is unknown.
 */
export async function readGitHubPr(
  target: PrLookupTarget,
  /** The chat's project root: the key the GitHub caches use. */
  projectRoot: string | null,
  pins: readonly OpenProjectBinding[],
  options: { force?: boolean } = {},
): Promise<GitHubPrFacts | null> {
  for (const pin of pins) {
    if (target.owner && target.repo) {
      const issue = await loadGitHubIssue(projectRoot, target.owner, target.repo, target.number, { pin, force: options.force })
        .catch((error: unknown) => {
          console.warn("[chips] GitHub read of a PR failed", error);
          return null;
        });
      if (!issue) continue;
      if (!issue.isPullRequest) return null;
      return { owner: target.owner, repo: target.repo, title: issue.title, state: githubPrState(issue), readerKey: pin.key };
    }
    const resolved = await resolveProjectGitHubNumber(projectRoot, target.number, pin).catch((error: unknown) => {
      console.warn("[chips] GitHub lookup of a PR number failed", error);
      return null;
    });
    if (!resolved?.issue) continue;
    if (!resolved.issue.isPullRequest) return null;
    return { owner: resolved.owner, repo: resolved.repo, title: resolved.issue.title, state: githubPrState(resolved.issue), readerKey: pin.key };
  }
  // No copy answered: a known repository still opens the PR by its coordinates.
  return target.owner && target.repo ? { owner: target.owner, repo: target.repo, title: null, state: null, readerKey: null } : null;
}

function githubPrState(issue: { state: "open" | "closed"; mergedAt?: string | null }): PrState {
  if (issue.mergedAt) return "merged";
  return issue.state === "closed" ? "closed" : "open";
}
