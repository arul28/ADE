import type { LaneSummary, PrState, PrSummary } from "../../shared/types";
import {
  laneIsOnBaseBranch,
  normalizeLanePrBranch,
  selectChatPrs,
  selectLanePrs,
} from "../components/lanes/lanePageModel";
import { buildPrsRouteSearch } from "../components/prs/prsRouteState";
import { COLORS } from "../components/lanes/laneDesignTokens";

/**
 * Rank used to choose the one PR that represents a lane in a dense list:
 * an open PR is the most actionable, then a draft, then terminal history.
 * Merged and closed PRs share the terminal rank so their activity timestamps
 * decide which history is most useful. Lower rank wins.
 */
// The ordering rule itself lives in `shared/primaryPr.ts` so the CLI and the
// other surfaces pick the same row as this badge. Re-exported here because these names
// were this module's API first, and every caller already imports them here.
import { pickPrimaryPr } from "../../shared/primaryPr";
export { pickPrimaryPr, primaryPrStateRank } from "../../shared/primaryPr";
export type { PrimaryPrComparable } from "../../shared/primaryPr";

/**
 * Choose the PR represented by a lane badge. The collapsed card should point
 * to the newest open work first; when no work is open, the latest draft or
 * terminal PR activity is the useful fallback. Attention remains an aggregate
 * signal on the badge, but it must not replace the user's current PR context.
 */
export function selectPrimaryLanePr(
  lane: Pick<LaneSummary, "id" | "laneType" | "branchRef" | "baseRef">,
  prs: PrSummary[],
): PrSummary | null {
  const lanePrs = selectLanePrs(lane, prs);
  if (lanePrs.length > 0) return pickPrimaryPr(lanePrs);
  // Older/remote bridges sometimes return a compact PR summary without branch
  // fields. Keep that single-value compatibility path usable when the lane
  // itself is also compact (so there is no branch to compare), but never let
  // it bypass the primary lane's base-branch suppression or a known old branch.
  if (laneIsOnBaseBranch(lane)) return null;
  const laneBranch = normalizeLanePrBranch(lane.branchRef);
  const candidates = prs.filter((pr) => (
    pr.laneId === lane.id
    && !pr.detached
    && (!laneBranch || !normalizeLanePrBranch(pr.headBranch))
  ));
  return pickPrimaryPr(candidates);
}

/**
 * A chat's PRs in its lane, from PR rows already scoped to the chat
 * (`selectPrsForChatInLane`): the current-branch rows and the ones linked to
 * the chat, and the one PR its header shows. A compact row with no branch
 * fields still counts as the single PR. Null when there is none.
 */
export function pickChatLanePrs(
  lane: Pick<LaneSummary, "id" | "laneType" | "branchRef" | "baseRef"> & { branchDrift?: LaneSummary["branchDrift"] },
  lanePrs: PrSummary[],
  sessionId?: string | null,
): { pr: PrSummary; prs: PrSummary[] } | null {
  const visible = selectChatPrs(lane, lanePrs, sessionId);
  const pr = pickPrimaryPr(visible) ?? selectPrimaryLanePr(lane, lanePrs);
  return pr ? { pr, prs: visible.length > 0 ? visible : [pr] } : null;
}

export type LanePrAttention = "danger" | "warning" | "active" | "success" | "muted";

export type LanePrAttentionInput = {
  state: PrState;
  checksStatus?: PrSummary["checksStatus"] | null;
  reviewStatus?: PrSummary["reviewStatus"] | null;
  mergeConflicts?: PrSummary["mergeConflicts"] | null;
  behindBaseBy?: PrSummary["behindBaseBy"] | null;
};

export function lanePrAttention(pr: LanePrAttentionInput): LanePrAttention {
  // Attention is intentionally evaluated before lifecycle state. A previous
  // PR with a failing check or requested changes must not disappear behind a
  // healthy current PR merely because GitHub has since marked it merged/closed.
  if (pr.mergeConflicts === true || pr.checksStatus === "failing" || pr.reviewStatus === "changes_requested") return "danger";
  if (pr.checksStatus === "pending" || pr.checksStatus === "not_run" || pr.reviewStatus === "requested" || (pr.behindBaseBy ?? 0) > 0) return "warning";
  if (pr.state === "open" || pr.state === "draft") {
    return "active";
  }
  return pr.state === "merged" ? "success" : "muted";
}

export function lanePrAttentionRank(pr: LanePrAttentionInput): number {
  switch (lanePrAttention(pr)) {
    case "danger": return 4;
    case "warning": return 3;
    case "active": return 2;
    case "success": return 1;
    default: return 0;
  }
}

export function lanePrAttentionColor(attention: LanePrAttention): string {
  switch (attention) {
    case "danger": return "#f87171";
    case "warning": return "#fbbf24";
    case "active": return "#60a5fa";
    case "success": return "#34d399";
    default: return "rgba(255,255,255,0.35)";
  }
}

export function lanePrAggregateAttention<T extends LanePrAttentionInput>(prs: readonly T[]): LanePrAttention {
  let best: T | null = null;
  for (const pr of prs) {
    if (!best || lanePrAttentionRank(pr) > lanePrAttentionRank(best)) best = pr;
  }
  return best ? lanePrAttention(best) : "muted";
}

/** One-word capsule copy for a PR state. */
export function lanePrStateLabel(state: PrState): string {
  switch (state) {
    case "open":
      return "Open";
    case "draft":
      return "Draft";
    case "merged":
      return "Merged";
    default:
      return "Closed";
  }
}

/** State-colored dot color, mirroring the PR-tab badge palette. */
export function lanePrStateColor(state: PrState): string {
  switch (state) {
    case "open":
      return COLORS.info;
    case "draft":
      return COLORS.accent;
    case "merged":
      return COLORS.success;
    default:
      return COLORS.textSecondary; // closed
  }
}

/** Deep link the PR chip opens, identical from every host so the target cannot drift. */
export function lanePrDeepLinkPath(pr: PrSummary): string {
  return `/prs${buildPrsRouteSearch({
    activeTab: "normal",
    selectedPrId: pr.id,
    selectedPrNumber: pr.githubPrNumber,
    repoOwner: pr.repoOwner,
    repoName: pr.repoName,
  })}`;
}

/**
 * Opens a lane's PR from any Work surface.
 *
 * The PRs tab reads the machine the project tab is bound to, and a PR id is only
 * resolvable on the machine that owns it — so deep-linking a PR that lives on
 * another machine lands on an empty tab. GitHub resolves identically from every
 * machine, so a foreign PR opens there instead of pretending to navigate.
 *
 * Canonical on purpose: the sidebar badge, the session card, and the chat PR
 * pane all answer "where does this PR open" the same way, and a fourth caller
 * getting it wrong is exactly how the foreign-PR dead end appeared twice.
 */
export function openLanePr(
  pr: PrSummary,
  options: {
    foreign?: boolean;
    navigate: (path: string) => void;
    /**
     * Overrides the in-app destination for the local case. The chat toolbar
     * uses a richer route that also selects the lane; everything else wants the
     * plain deep link.
     */
    localPath?: string;
  },
): void {
  if (!options.foreign) {
    options.navigate(options.localPath ?? lanePrDeepLinkPath(pr));
    return;
  }
  if (!pr.githubUrl) return;
  // `githubUrl` on a foreign row is data the paired machine sent us, so
  // `openExternal` can reject (the main process enforces an http/https/mailto
  // allowlist). Swallow it into the same in-app fallback the PR pane uses
  // rather than raising an unhandled rejection on a click handler.
  void window.ade.app.openExternal(pr.githubUrl).catch(() => {
    try {
      window.open(pr.githubUrl, "_blank", "noopener,noreferrer");
    } catch {
      /* nothing left to try */
    }
  });
}
