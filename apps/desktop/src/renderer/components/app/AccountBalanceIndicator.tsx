import React from "react";
import { WarningCircle } from "@phosphor-icons/react";
import type { AccountBalanceIssue } from "../../../shared/types/usage";
import { SmartTooltip } from "../ui/SmartTooltip";
import { cn } from "../ui/cn";
import { settingsRouteFor } from "../settings/settingsManifest";
import { chatSettingsMachineId } from "../chat/chatDeeplinks";
import { useUsageSnapshot } from "../usage/useUsageSnapshot";

const WARNING = "#FBBF24";
const WARNING_TEXT = "#FCD34D";

/**
 * The provider's settings page: it holds the accounts (where a signed-out one
 * signs in again) and the smart balance switch, so every kind of issue opens it.
 */
function settingsEntryFor(issue: AccountBalanceIssue): string {
  return issue.provider === "claude" ? "agents.provider.claude" : "agents.provider.codex";
}

/**
 * Route to the provider's settings page on the active tab's machine, targeting
 * the signed-out account's card when an issue names one.
 */
export function accountBalanceIssueRoute(issue: AccountBalanceIssue, machineId: string): string {
  const base = settingsRouteFor(settingsEntryFor(issue), machineId);
  const targetInstanceId = issue.kind === "signed_out" ? issue.instanceIds?.[0]?.trim() : "";
  if (!targetInstanceId) return base;
  const [pathAndQuery, hash = ""] = base.split("#");
  const sep = pathAndQuery.includes("?") ? "&" : "?";
  return `${pathAndQuery}${sep}account=${encodeURIComponent(targetInstanceId)}${hash ? `#${hash}` : ""}`;
}

/**
 * The top-bar pill for signed-out accounts and smart balance problems.
 *
 * Smart balance fails quietly by nature: a chat that could not balance still
 * starts, on the default account. This pill is what makes that visible. It
 * shows while the host reports a `balanceIssues` entry and goes away on its
 * own when the next snapshot has none.
 */
export function AccountBalanceIndicator() {
  const { snapshot } = useUsageSnapshot();
  const issues = snapshot?.balanceIssues ?? [];
  const first = issues[0];
  if (!first) return null;

  const label = issues.length > 1 ? `${first.title} +${issues.length - 1}` : first.title;
  const description = issues.map((issue) => issue.detail).join("\n\n");
  const tooltipLabel = first.kind === "signed_out" ? "Account sign-in" : "Smart balance";

  return (
    <SmartTooltip
      forceEnabled
      side="bottom"
      content={{ label: tooltipLabel, description }}
      wrapperStyle={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      <button
        type="button"
        role="status"
        data-ade-account-balance-issue={first.kind}
        className={cn(
          "ade-shell-control shrink-0 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1",
          "text-[11px] font-medium transition-[background-color,box-shadow] duration-150",
        )}
        // Inline, not Tailwind: `.ade-shell-control` is unlayered CSS and wins
        // over utility colors, which turned the warning gray.
        style={{
          WebkitAppRegion: "no-drag",
          color: WARNING_TEXT,
          borderColor: `${WARNING}8c`,
          background: `${WARNING}38`,
          boxShadow: `0 0 18px ${WARNING}33`,
        } as React.CSSProperties}
        aria-label={`${label}. ${description}`}
        onClick={() => {
          // The snapshot, and so the problem, is the tab's own machine's.
          window.location.hash = `#${accountBalanceIssueRoute(first, chatSettingsMachineId({ pin: null }))}`;
        }}
      >
        <WarningCircle size={12} weight="fill" aria-hidden="true" />
        <span>{label}</span>
      </button>
    </SmartTooltip>
  );
}
