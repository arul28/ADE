import React from "react";
import { Code, Key, TerminalWindow, WebhooksLogo } from "@phosphor-icons/react";
import type { GitHubCredentialState, GitHubStatus } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import {
  describeGithubAppCredentialBadge,
  formatGithubShortTime,
  GH_AUTH_LOGIN_COMMAND,
  type GithubAccountAppRowSummary,
  type GithubAccountAuthState,
} from "../../lib/githubIntegrationStatus";

export const GH_AUTH_REFRESH_COMMAND = "gh auth refresh -h github.com -s repo -s workflow";

/** Colour carries status only: ok, needs attention, or nothing to say. */
export type StatusTone = "ok" | "warn" | "neutral";

export type AccountLineAction = "remove-gh" | "share-gh" | "remove-pat";

export type AccountLinePresentation = {
  note: string;
  command?: string;
  action: AccountLineAction | null;
  /** Per-computer opt-out or opt-in button for an account-shared credential. */
  computerAction?: {
    kind: "gh" | "pat";
    enabled: boolean;
    label: string;
  } | null;
  /** Shown when a remote computer runs an older runtime that cannot change opt-out. */
  updateNotice?: string | null;
};

export function credentialSourceLabel(source: GitHubStatus["authSource"] | undefined): string {
  switch (source) {
    case "app":
      return `${BRAND.NAME} for GitHub`;
    case "gh":
      return "GitHub CLI";
    case "pat":
      return "Personal access token";
    case "account_gh":
      // Short enough for the hero's "Reads with" cell.
      return "GitHub CLI from account";
    case "account_app":
      return `${BRAND.NAME} for GitHub, from your ${BRAND.NAME} account`;
    case "environment":
      return "Environment token";
    default:
      return "Not connected";
  }
}

export function authSourceLabel(status: GitHubStatus | null): string {
  return credentialSourceLabel(status?.authSource);
}

/** Where a sign-in comes from, in a few words: one line beside the controls. */
export function credentialSourceDetail(
  source: GitHubCredentialState["source"],
  account: GitHubStatus["accountCredentials"] | undefined,
  accountApp?: GithubAccountAppRowSummary | null,
  /** GitHub CLI only: the app panel is not on the page to point at. */
  cliOnly = false,
  /** Whether the row has a usable credential on this machine. */
  credentialAvailable = true,
): string {
  switch (source) {
    case "app":
      return cliOnly ? "Reads only" : "Reads only · set up on the right";
    case "gh":
      return "Your gh auth login";
    case "pat":
      return account?.patFromAccount ? `From your ${BRAND.NAME} account` : `Saved in ${BRAND.NAME} on this machine`;
    case "account_gh":
      return "Signed in with gh on another computer";
    case "account_app": {
      if (accountApp?.state === "needs_reauth") {
        return cliOnly ? "Your GitHub connection ended." : "Your GitHub connection ended · reconnect on the right";
      }
      if (accountApp?.state === "not_connected" || (!credentialAvailable && !accountApp?.connected)) {
        return "Set up on the right";
      }
      const login = accountApp?.githubLogin ? ` as @${accountApp.githubLogin}` : "";
      const grant = accountApp?.repoGrant ?? null;
      // Writes go through it only where the installation on the owner accepted them.
      if (grant && grant.installed && !grant.canWrite) {
        return `Connected to your ${BRAND.NAME} account${login}. Reads only on ${grant.owner} until an owner approves the new permissions`;
      }
      return `Connected to your ${BRAND.NAME} account${login}`;
    }
    case "environment":
      return "GITHUB_TOKEN or GH_TOKEN variable";
    default:
      return "";
  }
}

/**
 * How a sign-in row relates to the ADE account, as a line under the row (it
 * wraps, so a fix is never cut off), with the one action that changes it and,
 * for a broken account copy, the command to run where it came from.
 * Null when the row has nothing to do with the account.
 */
export function accountLine(
  credential: GitHubCredentialState,
  account: GitHubStatus["accountCredentials"] | null,
  patTokenStored: boolean,
  /** The active credential's scopes lack what ADE needs. */
  missingScopes: boolean,
  /** The computer this Settings page is showing. */
  scope: { isThisMachine?: boolean; machineName?: string | null } = {},
): AccountLinePresentation | null {
  if (!account) return null;
  const isThisMachine = scope.isThisMachine !== false;
  const where = isThisMachine ? "this computer" : (scope.machineName?.trim() || "this computer");
  const isCloud = account.isCloudComputer === true;
  const offLabel = `Don't use on ${where}`;
  const onLabel = `Use on ${where}`;
  const updateNotice = `Update ${BRAND.NAME} there to change this.`;

  switch (credential.source) {
    case "gh":
      if (account.ghSharedFromHere) {
        return {
          note: `Shared with your ${BRAND.NAME} account, so your other computers and ${BRAND.CLOUD_NAME} can use it.`,
          action: "remove-gh",
        };
      }
      if (account.ghRemovedFromAccount && credential.available) {
        return { note: `Not shared with your ${BRAND.NAME} account.`, action: "share-gh" };
      }
      return null;
    case "pat":
      if (patTokenStored && account.patFromAccount) {
        const supportsOptOut = account.patOffHere !== undefined;
        return {
          note: isCloud
            ? `Pasted on another computer. ${BRAND.CLOUD_NAME} computers always use it.`
            : "Pasted on another computer.",
          action: "remove-pat",
          computerAction: !isCloud && supportsOptOut ? { kind: "pat", enabled: false, label: offLabel } : null,
          updateNotice: !isCloud && !supportsOptOut && !isThisMachine ? updateNotice : null,
        };
      }
      if (!account.patFromAccount && account.patOffHere && account.patAvailableInAccount && !isCloud) {
        return {
          note: patTokenStored
            ? `Using your token on ${where}; your account's shared token is turned off here.`
            : `${BRAND.NAME} doesn't use your account's token on ${where}.`,
          action: null,
          computerAction: { kind: "pat", enabled: true, label: onLabel },
        };
      }
      return null;
    case "account_gh": {
      if (!account.ghFromAccount && account.ghOffHere && account.ghAvailableInAccount && !isCloud) {
        return {
          note: `${BRAND.NAME} doesn't use your account's GitHub CLI sign-in on ${where}.`,
          action: "remove-gh",
          computerAction: { kind: "gh", enabled: true, label: onLabel },
        };
      }
      const supportsOptOut = account.ghOffHere !== undefined;
      const computerAction = !isCloud && supportsOptOut ? { kind: "gh" as const, enabled: false, label: offLabel } : null;
      const notice = !isCloud && !supportsOptOut && !isThisMachine ? updateNotice : null;
      // The fix for this copy is on the computer it came from, not here.
      if (credential.failure?.kind === "invalid_token") {
        return {
          note: "GitHub refused it. Sign in with gh again on the computer it came from:",
          command: GH_AUTH_LOGIN_COMMAND,
          action: "remove-gh",
          computerAction,
          updateNotice: notice,
        };
      }
      if (credential.failure?.kind === "permission_denied" || (missingScopes && credential.activeFor.length > 0)) {
        return {
          note: `It is missing scopes ${BRAND.NAME} needs. Add them on the computer it came from:`,
          command: GH_AUTH_REFRESH_COMMAND,
          action: "remove-gh",
          computerAction,
          updateNotice: notice,
        };
      }
      return {
        note: isCloud
          ? `Shared through your ${BRAND.NAME} account. ${BRAND.CLOUD_NAME} computers always use it.`
          : `Shared with ${where} through your ${BRAND.NAME} account.`,
        action: "remove-gh",
        computerAction,
        updateNotice: notice,
      };
    }
    default:
      return null;
  }
}

export function credentialSourceIcon(source: GitHubStatus["authSource"] | undefined) {
  switch (source) {
    case "app":
    case "account_app":
      return <WebhooksLogo size={15} weight="duotone" />;
    case "gh":
    case "account_gh":
      return <TerminalWindow size={15} weight="duotone" />;
    case "pat":
      return <Key size={15} weight="duotone" />;
    default:
      return <Code size={15} weight="bold" />;
  }
}

/**
 * One badge per credential row. Label and color are derived together because
 * they switch on the same states — deriving them apart let the cooldown branch
 * drift between the two.
 */
export function credentialStateBadge(
  state: GitHubCredentialState,
  outage: boolean,
  /** The account axis, which knows why the App credential is idle. */
  appAccount: { state: GithubAccountAuthState; blockedUntil: string | null } | null,
  /** The DAEX account's GitHub App sign-in state for the `account_app` row. */
  accountApp?: GithubAccountAppRowSummary | null,
  /** Per-computer opt-out state for `account_gh` / `pat` rows. */
  account?: GitHubStatus["accountCredentials"] | null,
): { label: string; tone: StatusTone } {
  if (state.activeFor.length === 2) return { label: "Reads & writes", tone: "ok" };
  if (state.activeFor[0] === "read") return { label: "Reads", tone: "ok" };
  if (state.activeFor[0] === "write") return { label: "Writes", tone: "ok" };
  if (state.source === "account_gh" && !state.available && account?.ghOffHere && account?.ghAvailableInAccount && !account.isCloudComputer) {
    return { label: "Off here", tone: "neutral" };
  }
  if (state.source === "pat" && !state.available && account?.patOffHere && account?.patAvailableInAccount && !account.isCloudComputer) {
    return { label: "Off here", tone: "neutral" };
  }
  // The App's own credential state outranks the generic ladder states: it is
  // the only place that can tell a paused renewal from a dead authorization,
  // and only the dead one may ask the user to re-authorize. It says nothing
  // about the other rows, so the row decides here rather than at the call site.
  if (appAccount && state.source === "app") {
    const badge = describeGithubAppCredentialBadge(appAccount.state, appAccount.blockedUntil);
    if (badge) return { label: badge.label, tone: badge.tone === "ok" ? "ok" : badge.tone === "warn" ? "warn" : "neutral" };
  }
  if (state.source === "account_app") {
    if (accountApp?.state === "needs_reauth") return { label: "Reconnect needed", tone: "warn" };
    if (accountApp?.state === "not_connected") return { label: "Not set up", tone: "neutral" };
  }
  if (state.state === "cooldown") {
    // During a GitHub outage a cooldown says nothing about the credential —
    // it only records that GitHub failed to answer. "Reconnect needed" here
    // would be an outright false accusation.
    if (outage) return { label: "Waiting on GitHub", tone: "neutral" };
    const retryAt = formatGithubShortTime(state.failure?.retryAt);
    if (state.failure?.kind === "rate_limited") {
      return { label: retryAt ? `Paused until ${retryAt}` : "Paused", tone: "warn" };
    }
    if (state.failure?.kind === "invalid_token") return { label: "Reconnect needed", tone: "warn" };
    if (state.failure?.kind === "permission_denied") return { label: "Access unavailable", tone: "warn" };
    return { label: "Temporarily unavailable", tone: "warn" };
  }
  if (state.source === "account_app" && !state.available && accountApp?.connected) {
    return { label: "Connected", tone: "neutral" };
  }
  return { label: state.available ? "Fallback" : "Not set up", tone: "neutral" };
}

/**
 * Selects which credential rows appear in Settings › GitHub › Your sign-in:
 * - `account_gh` appears only while this machine holds a copy.
 * - While the machine uses the DAEX account's GitHub App sign-in (`accountFlowActive`)
 *   and its runtime knows the `account_app` slot, hide the obsolete unavailable
 *   legacy `app` row and keep `account_app` visible in its real precedence slot.
 */
export function selectGithubSignInRows(
  rows: readonly GitHubCredentialState[],
  accountFlowActive: boolean,
  account?: GitHubStatus["accountCredentials"] | null,
): GitHubCredentialState[] {
  const hasAccountAppRow = rows.some((credential) => credential.source === "account_app");
  const useAccountSlot = accountFlowActive && hasAccountAppRow;
  const showOptedOutGh = Boolean(account?.ghOffHere && account?.ghAvailableInAccount && !account?.isCloudComputer);
  return rows.filter((credential) => {
    if (credential.source === "account_gh") return credential.available || showOptedOutGh;
    if (credential.source === "app") {
      return !(useAccountSlot && !credential.available && credential.activeFor.length === 0);
    }
    if (credential.source === "account_app") {
      return credential.available || useAccountSlot;
    }
    return true;
  });
}
