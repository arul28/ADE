import { ArrowSquareOut } from "@phosphor-icons/react";
import type { CloudAccountState } from "../../../shared/adeCloud";
import { navigateToAppTarget } from "../../lib/openExternal";
import { useRecentStats } from "../projects/ProjectWelcomeHome";
import { HeaderCloudPanel } from "./HeaderCloudMeter";
import { UsageLimitsBand } from "./UsageLimitsBand";
import { UsageMonthCard } from "./UsageMonthCard";
import type { UsageSnapshotSource } from "./useUsageSnapshot";

/**
 * This month across every machine, from the account-wide stats Home reads
 * too (one cached read in main). Mounted only while the popover is open.
 */
function HeaderMonthRecap() {
  const stats = useRecentStats();
  if (!stats || stats === "unavailable") return null;
  return <UsageMonthCard stats={stats} compact />;
}

export function HeaderUsagePopoverContent({
  cloudAccount,
  nowMs,
  usage,
  onClose,
}: {
  cloudAccount: CloudAccountState | null;
  nowMs: number;
  usage: UsageSnapshotSource;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 px-3 pb-3 pt-2">
      {cloudAccount ? <HeaderCloudPanel state={cloudAccount} onNavigate={onClose} /> : null}
      <HeaderMonthRecap />
      <UsageLimitsBand nowMs={nowMs} usage={usage} />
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
