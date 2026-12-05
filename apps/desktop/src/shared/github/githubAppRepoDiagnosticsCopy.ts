import type { GithubAppRepoPermissionIssue, GithubDirectError } from "../types";
import { BRAND } from "../brand";

const PERMISSION_LABELS: Record<string, string> = {
  contents: "Contents",
  pull_requests: "Pull requests",
  issues: "Issues",
  metadata: "Metadata",
};

function formatMissingPermissions(missing: readonly string[]): string {
  const labels = missing
    .filter((name) => name !== "metadata")
    .map((name) => PERMISSION_LABELS[name] ?? name);
  const list = labels.length > 0 ? labels : missing.map((name) => PERMISSION_LABELS[name] ?? name);
  if (list.length === 0) return "write permissions";
  if (list.length === 1) return list[0]!;
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, and ${list[list.length - 1]}`;
}

export type RepoPermissionIssuePresentation = {
  reason: string;
  actionLabel: string;
  fixUrl: string;
  fallbackNote: string | null;
};

/**
 * Plain-word explanation, GitHub fix link label, and optional fallback note for
 * one repository the DAEX GitHub App cannot work with.
 */
export function describeRepoPermissionIssue(
  issue: GithubAppRepoPermissionIssue,
  fallbackSignIn: "gh" | "token" | null = null,
): RepoPermissionIssuePresentation {
  const fallbackNote = fallbackSignIn === "gh"
    ? "Your GitHub CLI sign-in may still cover this repository."
    : fallbackSignIn === "token"
      ? "Your personal access token may still cover this repository."
      : null;

  switch (issue.cause) {
    case "app_not_installed":
      return {
        reason: `The ${BRAND.NAME} GitHub App isn't installed on ${issue.owner}.`,
        actionLabel: "Install on GitHub",
        fixUrl: issue.fixUrl,
        fallbackNote,
      };
    case "repo_not_selected":
      return {
        reason: `Not in the repositories selected for ${BRAND.NAME} for GitHub on ${issue.owner}.`,
        actionLabel: "Select on GitHub",
        fixUrl: issue.fixUrl,
        fallbackNote,
      };
    case "installation_suspended":
      return {
        reason: `The ${BRAND.NAME} GitHub App installation on ${issue.owner} is suspended.`,
        actionLabel: "Review on GitHub",
        fixUrl: issue.fixUrl,
        fallbackNote,
      };
    case "org_approval_pending":
      return {
        reason: `An organization admin on ${issue.owner} hasn't approved the App's permissions (${formatMissingPermissions(issue.missingPermissions)}).`,
        actionLabel: "Approve on GitHub",
        fixUrl: issue.fixUrl,
        fallbackNote,
      };
    case "missing_permissions":
      return {
        reason: `Read-only on ${issue.owner} — missing write access for ${formatMissingPermissions(issue.missingPermissions)}.`,
        actionLabel: "Update permissions",
        fixUrl: issue.fixUrl,
        fallbackNote,
      };
  }
}

/** Honest error text when repository permissions could not be checked (never "all fine"). */
export function describeRepoDiagnosticsFailure(
  error: GithubDirectError,
  formatTime?: (epochMs: number) => string,
): { title: string; detail: string } {
  if (error.kind === "rate_limited") {
    const until = error.retryAt && formatTime ? ` Try again after ${formatTime(error.retryAt)}.` : " Try again in a few minutes.";
    return {
      title: `${BRAND.NAME} couldn't check repository permissions`,
      detail: `GitHub's rate limit paused the check.${until}`,
    };
  }
  if (error.kind === "sign_in_expired") {
    return {
      title: `${BRAND.NAME} couldn't check repository permissions`,
      detail: "Your GitHub App connection ended. Reconnect GitHub above, then try again.",
    };
  }
  return {
    title: `${BRAND.NAME} couldn't check repository permissions`,
    detail: "GitHub didn't answer right now. Try again in a moment.",
  };
}
