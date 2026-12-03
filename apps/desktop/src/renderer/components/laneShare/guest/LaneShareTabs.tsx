import React from "react";
import { UsersThree } from "@phosphor-icons/react";
import type { LaneShareReceivedEntry } from "../../../../shared/types/laneShare";
import { ShellNavTab } from "../../app/ShellNavTab";
import {
  closeLaneShareTab,
  loadLaneShareReceived,
  useLaneShareGuestLaneName,
  useLaneShareGuestStore,
} from "./laneShareGuestStore";
import { laneShareGuestPath } from "./laneShareGuestRoute";

/**
 * The top bar tabs of shares that have no project tab of their own: a lane
 * of a repository this account has no open copy of. Each tab is the share's
 * page (`/shared?grant=…`): the lane, its chats in the real chat pane, and
 * Clone this project. A share of a repository with an open tab opens in that
 * tab's Work view instead (`openLaneShare`).
 */
export function LaneShareTabs({
  activeGrantId,
  onBeforeActivate,
  onNavigate,
}: {
  /** The grant of the `/shared` page in front, else null. */
  activeGrantId: string | null;
  onBeforeActivate?: () => void;
  onNavigate?: (path: string, opts?: { replace?: boolean }) => void;
}) {
  const openTabs = useLaneShareGuestStore((state) => state.openTabs);
  const received = useLaneShareGuestStore((state) => state.received);
  const pendingInvitesUnavailable = useLaneShareGuestStore((state) => state.pendingInvitesUnavailable);
  const hasTabs = openTabs.length > 0;
  React.useEffect(() => {
    if (hasTabs) void loadLaneShareReceived();
  }, [hasTabs]);
  if (!hasTabs) return null;
  return (
    <>
      {openTabs.map((grantId) => {
        const entry = received?.find((candidate) => candidate.grantId === grantId) ?? null;
        // A share that ended (or another account's, after a sign-in) has no
        // tab. One missing from the list keeps its tab while pending invites
        // could not be read: it may be an invite the read left out.
        if (entry && entry.state !== "active" && entry.state !== "pending") return null;
        if (received && !entry && !pendingInvitesUnavailable) return null;
        return (
          <LaneShareTab
            key={grantId}
            grantId={grantId}
            entry={entry}
            active={activeGrantId === grantId}
            onBeforeActivate={onBeforeActivate}
            onNavigate={onNavigate}
          />
        );
      })}
    </>
  );
}

function LaneShareTab({
  grantId,
  entry,
  active,
  onBeforeActivate,
  onNavigate,
}: {
  grantId: string;
  entry: LaneShareReceivedEntry | null;
  active: boolean;
  onBeforeActivate?: () => void;
  onNavigate?: (path: string, opts?: { replace?: boolean }) => void;
}) {
  const laneName = useLaneShareGuestLaneName(entry ?? { grantId, laneLabel: null });
  const name = laneName ?? entry?.projectLabel ?? "Shared lane";
  const owner = entry?.giverLabel ?? null;
  return (
    <ShellNavTab
      active={active}
      label={owner ? `${name}, shared by ${owner}` : name}
      className="max-w-[220px]"
      onActivate={() => {
        onBeforeActivate?.();
        if (!active) onNavigate?.(laneShareGuestPath(grantId));
      }}
      onClose={() => {
        closeLaneShareTab(grantId);
        if (active) onNavigate?.("/work", { replace: true });
      }}
      closeTitle="Close the shared lane"
    >
      <UsersThree size={15} weight="duotone" className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-center text-[12px]" title={owner ? `${name}, shared by ${owner}` : name}>{name}</span>
    </ShellNavTab>
  );
}
