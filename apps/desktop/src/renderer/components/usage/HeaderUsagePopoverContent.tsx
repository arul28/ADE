import { ArrowClockwise, ArrowSquareOut, X } from "@phosphor-icons/react";
import type { CloudAccountState } from "../../../shared/adeCloud";
import type { AiProviderConnections } from "../../../shared/types";
import { navigateToAppTarget } from "../../lib/openExternal";
import { useRecentStats } from "../projects/ProjectWelcomeHome";
import { cn } from "../ui/cn";
import { HeaderCloudPanel } from "./HeaderCloudMeter";
import { USAGE_NUMERIC_CLASS, USAGE_TEXT } from "./usageDesign";
import { UsageLimitsBand } from "./UsageLimitsBand";
import { UsageMonthCard } from "./UsageMonthCard";
import type { UsageSnapshotSource } from "./useUsageSnapshot";
import "./usagePopover.css";

export function HeaderUsagePopoverContent({
  cloudAccount,
  providerConnections,
  nowMs,
  usage,
  updatedAgo,
  warning,
  refreshing,
  onRefresh,
  onClose,
}: {
  cloudAccount: CloudAccountState | null;
  providerConnections: AiProviderConnections | null | undefined;
  nowMs: number;
  usage: UsageSnapshotSource;
  updatedAgo: string;
  warning: { warn: boolean; detail: string | null };
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const stats = useRecentStats();
  const monthStats = stats && stats !== "unavailable" ? stats : null;

  return (
    <div className="usage-cockpit">
      <div className="usage-cockpit-rail">
        <span className="usage-cockpit-title">Usage</span>

        <div className="usage-cockpit-tools">
          {updatedAgo ? (
            <span
              className={cn("usage-cockpit-age", USAGE_TEXT.micro, USAGE_NUMERIC_CLASS)}
              title={warning.warn ? warning.detail ?? "Some usage couldn't be refreshed" : "Usage is up to date"}
            >
              <span
                className="kit-dot"
                data-state={warning.warn ? "warn" : "ok"}
                aria-label={warning.warn ? warning.detail ?? "Some usage couldn't be refreshed" : undefined}
                aria-hidden={warning.warn ? undefined : true}
              />
              <span>{updatedAgo}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="usage-cockpit-icon-btn"
            onClick={onRefresh}
            disabled={refreshing}
            title="Refresh usage"
            aria-label="Refresh usage"
          >
            <ArrowClockwise size={13} weight="regular" className={cn(refreshing && "animate-spin")} />
          </button>
          <button
            type="button"
            className="usage-cockpit-icon-btn"
            onClick={onClose}
            title="Close usage"
            aria-label="Close usage"
          >
            <X size={13} weight="regular" />
          </button>
        </div>
      </div>

      <div className="usage-cockpit-body">
        {cloudAccount ? <HeaderCloudPanel state={cloudAccount} onNavigate={onClose} /> : null}
        <UsageLimitsBand
          nowMs={nowMs}
          usage={usage}
          providerConnections={providerConnections}
          onNavigate={onClose}
        />
        {monthStats ? <UsageMonthCard stats={monthStats} compact /> : null}
      </div>

      <button
        type="button"
        onClick={() => {
          onClose();
          navigateToAppTarget({ kind: "settings", tab: "stats", anchor: "ade-usage" });
        }}
        className="usage-popover-foot"
      >
        Open Usage
        <ArrowSquareOut size={12} weight="regular" />
      </button>
    </div>
  );
}
