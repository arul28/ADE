import type { LaneSummary, OpenProjectBinding, PrState, PrSummary, TerminalSessionSummary } from "../../../shared/types";
import { listPrsCoalesced } from "../../lib/prReadCache";
import { projectStateKeyForBinding, rootAppStoreApi } from "../../state/appStore";
import { buildAllMachineLanes, machineBlockedReason, routableMachines, type LaneMachine } from "../../state/laneMachineRouting";
import { loadGitHubIssue, resolveProjectGitHubNumber } from "../issues/githubIssueStore";

/**
 * Where a pull request named in a chat can be read, beyond the chat's own
 * machine. A PR row lives in the database of the machine that owns its lane,
 * so a DAEX Cloud chat's PR is unknown to the laptop; the PR itself is
 * GitHub's, so when no reachable machine has its row it is read from GitHub.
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

/** The project tab's root on its machine: the key its GitHub caches use. */
export function activeProjectRoot(): string | null {
  const state = rootAppStoreApi.getState();
  return state.projectBinding?.kind === "remote"
    ? state.projectBinding.rootPath ?? null
    : state.project?.rootPath ?? null;
}

function matches(pr: PrSummary, target: PrLookupTarget): boolean {
  if (pr.githubPrNumber !== target.number) return false;
  if (target.owner && pr.repoOwner.toLowerCase() !== target.owner.toLowerCase()) return false;
  if (target.repo && pr.repoName.toLowerCase() !== target.repo.toLowerCase()) return false;
  return true;
}

function newestFirst(a: TerminalSessionSummary, b: TerminalSessionSummary): number {
  return Date.parse(b.lastActivityAt ?? b.startedAt) - Date.parse(a.lastActivityAt ?? a.startedAt);
}

/**
 * The PR's row on any machine of this project other than `skipPinKey` (the
 * chat's machine, already asked). A reachable owner beats an offline copy. A
 * number with no repository resolves only when every candidate is one repo's PR.
 */
export async function findPrOnOtherMachines(
  target: PrLookupTarget,
  skipPinKey: string | null,
): Promise<PrOnMachine | null> {
  const state = rootAppStoreApi.getState();
  const all = buildAllMachineLanes({
    activeBinding: state.projectBinding ?? null,
    activeLanes: state.lanes ?? [],
    machines: state.crossMachineLanesByMachineId ?? {},
  });
  const candidates: PrOnMachine[] = [];
  // The machines the PRs page links rows to, so both surfaces agree on owners.
  for (const machine of routableMachines(all.machines)) {
    if (machine.pin && machine.pin.key === skipPinKey) continue;
    // The tab's machine keeps its rows in its own list, not in the union.
    const rows = machine.isActiveBinding
      ? await listPrsCoalesced({ pin: machine.pin, projectRoot: state.project?.rootPath ?? null }).catch((error: unknown) => {
        console.warn("[chips] PR lookup on the tab's machine failed", error);
        return [];
      })
      : all.prsByMachineId.get(machine.machineId) ?? [];
    for (const pr of rows) {
      if (!pr.laneId || pr.unmapped || !matches(pr, target)) continue;
      const lanes = all.lanesByMachineId.get(machine.machineId) ?? [];
      const sessions = machine.isActiveBinding
        ? (machine.pin ? state.sessionsCacheByProject[projectStateKeyForBinding(machine.pin)] ?? [] : [])
        : all.sessionsByMachineId.get(machine.machineId) ?? [];
      candidates.push({
        pr,
        machine,
        lane: lanes.find((lane) => lane.id === pr.laneId) ?? null,
        laneChats: sessions.filter((row) => row.laneId === pr.laneId && !row.ptyId).sort(newestFirst),
        blockedReason: machineBlockedReason(machine),
      });
    }
  }
  if (!target.owner || !target.repo) {
    const repos = new Set(candidates.map(({ pr }) => `${pr.repoOwner}/${pr.repoName}`.toLowerCase()));
    if (repos.size > 1) return null;
  }
  return candidates.find((candidate) => !candidate.blockedReason) ?? candidates[0] ?? null;
}

/** `title` and `state` are null when GitHub did not answer (the coordinates still hold). */
export type GitHubPrFacts = { owner: string; repo: string; title: string | null; state: PrState | null };

/**
 * What GitHub says the PR is: its repository (the chip's, else the project's),
 * title and state. Null when GitHub did not answer, or `#number` is an issue.
 */
export async function readGitHubPr(
  target: PrLookupTarget,
  /** The machine that asks GitHub (the chat's binding); any copy gives the same answer. */
  pin: OpenProjectBinding | null,
): Promise<GitHubPrFacts | null> {
  const projectRoot = activeProjectRoot();
  const askPin = pin;
  if (target.owner && target.repo) {
    // A failed read is in the issue cache's entry; the coordinates still open the PR.
    const issue = await loadGitHubIssue(projectRoot, target.owner, target.repo, target.number, { pin: askPin }).catch(() => null);
    if (issue && !issue.isPullRequest) return null;
    return { owner: target.owner, repo: target.repo, title: issue?.title ?? null, state: githubPrState(issue) };
  }
  const resolved = await resolveProjectGitHubNumber(projectRoot, target.number, askPin).catch((error: unknown) => {
    console.warn("[chips] GitHub lookup of a PR number failed", error);
    return null;
  });
  if (!resolved?.issue?.isPullRequest) return null;
  return { owner: resolved.owner, repo: resolved.repo, title: resolved.issue.title, state: githubPrState(resolved.issue) };
}

function githubPrState(issue: { state: "open" | "closed"; mergedAt?: string | null } | null): PrState | null {
  if (!issue) return null;
  if (issue.mergedAt) return "merged";
  return issue.state === "closed" ? "closed" : "open";
}
