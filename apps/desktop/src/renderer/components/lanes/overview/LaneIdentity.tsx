import { laneDisplayName } from "../../../../shared/laneDisplayName";
import React from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CloudArrowUp,
  DotsThree,
  FileCode,
  FolderOpen,
  GitCommit,
  NotePencil,
} from "@phosphor-icons/react";
import type { GitUpstreamSyncStatus, LaneCreator, LaneSummary, OpenProjectBinding } from "../../../../shared/types";
import { BRAND } from "../../../../shared/brand";
import { plainLaneStartBranch } from "../../../../shared/laneStart";
import { relativeWhen } from "../../../lib/format";
import { revealLabel } from "../../../lib/platform";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { WorkToolChromeButton } from "../../terminals/workToolChrome";
import { cn } from "../../ui/cn";
import { LaneIcon } from "../../ui/vcsIcons";
import { LaneBranchSwitcher } from "../detail/LaneBranchSwitcher";
import { LinearIssueBadge } from "../LinearIssueBadge";
import { COLORS, toneText } from "../laneDesignTokens";
import type { LaneRebaseLine } from "../laneRebaseNeeds";
import { LaneCatchUpButton, LaneCatchUpMenu } from "../LaneCatchUpMenu";
import { providerDisplayName } from "./laneHistoryModel";
import { laneStatusItems, type LaneStatusItem, type LaneStatusTone } from "./laneOverviewModel";
import { cssZoomOf } from "../../../lib/webZoom";
import { LaneEmojiGlyph } from "../LaneEmojiGlyph";
import { LaneShareMark } from "../../laneShare/LaneShareMark";

function Sep() {
  return <span aria-hidden className="text-muted-fg/35">·</span>;
}

/**
 * About the lane menu's width in CSS pixels. The menu opens at the x it is
 * given, so the "…" button hands over a spot this far left of its own right
 * edge; the menu then opens down and to the left and stays inside the
 * overview column instead of covering the Git pane.
 */
// The lane menu's own width (LaneContextMenu minWidth plus room), so its right edge meets the button.
const LANE_MENU_WIDTH = 210;

/** The hosted web client zooms <body>; Electron zooms the whole frame (factor 1). */
const TONE_COLOR: Record<LaneStatusTone, string> = {
  muted: COLORS.textMuted,
  accent: "var(--ade-lane-violet, #B9A6F5)",
  warning: COLORS.warning,
  success: COLORS.success,
};

/**
 * A fact read off the lane's own git status (ahead/behind its base, uncommitted
 * work, and the "Up to date" that sums them), as opposed to the upstream
 * push/pull counts, which come from their own live read.
 */
function isLaneStatusFact(item: LaneStatusItem): boolean {
  return item.key !== "remote" || item.glyph === "check";
}

function StatusGlyph({ item }: { item: LaneStatusItem }) {
  const color = TONE_COLOR[item.tone];
  if (item.glyph === "up") return <ArrowUp size={12} weight="bold" style={{ color }} aria-hidden />;
  if (item.glyph === "down") return <ArrowDown size={12} weight="bold" style={{ color }} aria-hidden />;
  if (item.glyph === "cloud") return <CloudArrowUp size={13} weight="bold" style={{ color }} aria-hidden />;
  if (item.glyph === "check") return <Check size={12} weight="bold" style={{ color }} aria-hidden />;
  return <span aria-hidden className="inline-block h-[7px] w-[7px] rounded-full" style={{ background: color }} />;
}

/**
 * "by …" after "created …": who the lane's own record says made it
 * (`LaneSummary.createdBy`). Nothing for a lane with no record: one adopted
 * from a worktree made outside DAEX, one made before creators were recorded,
 * or one listed by an older host.
 */
function LaneCreatorMark({ creator }: { creator: LaneCreator | null | undefined }) {
  if (!creator) return null;
  if (creator.kind === "agent") {
    const title = creator.label ? `Made by the chat “${creator.label}”` : "Made by an agent";
    return (
      <span className="inline-flex items-center gap-1" title={title} data-testid="lane-created-by">
        {" "}by {creator.provider ? <ProviderLogo family={creator.provider} size={12} /> : null}
        <span className="text-fg/80">{creator.provider ? providerDisplayName(creator.provider) : "an agent"}</span>
      </span>
    );
  }
  if (creator.kind === "automation") {
    return (
      <span className="inline-flex items-center gap-1" title="Made by an automation" data-testid="lane-created-by">
        {" "}by <span className="text-fg/80">{creator.label ?? "an automation"}</span>
      </span>
    );
  }
  if (creator.kind === "cli") {
    return (
      <span className="inline-flex items-center gap-1" title={`Made with ${BRAND.CLI} in a terminal`} data-testid="lane-created-by">
        {" "}with <span className="text-fg/80">{BRAND.CLI}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1" data-testid="lane-created-by">
      {" "}by <span className="text-fg/80">you</span>
    </span>
  );
}

/** The small "Catch up" button after the status line's behind fact, with its menu. */
function CatchUpAction({
  lane,
  line,
  pin,
  machineId,
  hasPr,
}: {
  lane: LaneSummary;
  line: LaneRebaseLine;
  pin: OpenProjectBinding;
  machineId: string | null;
  hasPr: boolean;
}) {
  return (
    <LaneCatchUpMenu
      lane={lane}
      line={line}
      target={{ ok: true, laneId: lane.id, pin, machineId }}
      hasPr={hasPr}
      trigger={(state) => <LaneCatchUpButton state={state} title={line.title} testId="lane-catch-up-action" />}
    />
  );
}

/**
 * The top of the lane overview: the lane's name and branch, where it came
 * from, a few actions, and its git state in one line. No card: the name is
 * the heading of the page, marked with the lane glyph in the lane's color
 * like the sidebar row.
 */
export function LaneIdentity({
  lane,
  accent,
  compareBase,
  rebaseLine,
  hasPr = false,
  upstream,
  active,
  pin,
  machineId = null,
  canReveal,
  revealUnavailableReason = null,
  onStartChat,
  onOpenFiles,
  onOpenHistory,
  onReveal,
  onOpenMenu,
  statusStale = false,
}: {
  lane: LaneSummary;
  accent: string;
  /** The branch ahead/behind is measured against: the open PR's base, else the lane's base. */
  compareBase: string;
  /** The quiet "behind" line, when the lane needs one; adds the Catch up menu. */
  rebaseLine: LaneRebaseLine | null;
  /** The lane has a pull request, so its branch is pushed (no "Rebase now"). */
  hasPr?: boolean;
  upstream: GitUpstreamSyncStatus | null;
  active: boolean;
  /** The lane's machine; the branch picker and Catch up act there. */
  pin: OpenProjectBinding;
  /** That machine's id, for refreshing its lane list. */
  machineId?: string | null;
  canReveal: boolean;
  /**
   * Why reveal is shown but disabled ("On Mac Studio"): the lane's folder is on
   * another machine, and reveal only opens this Mac's Finder.
   */
  revealUnavailableReason?: string | null;
  onStartChat: (() => void) | null;
  onOpenFiles: () => void;
  /** History's commit graph, focused on this lane. */
  onOpenHistory?: () => void;
  onReveal: () => void;
  onOpenMenu: (anchor: DOMRect) => void;
  /**
   * The lane's git status was not measured within the freshness window (a read
   * is out, or failed): its facts render quietly, never as current.
   */
  statusStale?: boolean;
}) {
  const isPrimary = lane.laneType === "primary";
  const fromLabel = plainLaneStartBranch(lane.baseRef) || "base";
  // "Up to date" would contradict a lane that still needs a rebase.
  const status = laneStatusItems({ lane, baseLabel: compareBase, upstream })
    .filter((item) => !(rebaseLine && item.glyph === "check"));
  // "3 behind main" is already a status fact; the rebase line adds Catch up
  // after it. "Built on work now in main" has no status fact, so it is its own.
  const behindShown = status.some((item) => item.key === "behind");
  const menuRef = React.useRef<HTMLSpanElement>(null);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="lane-identity">
      <div className="flex min-w-0 flex-col gap-1">
        <div
          className="flex min-w-0 items-center gap-3"
          // Right-click on the header opens the lane menu (share options included) at the cursor.
          onContextMenu={(event) => {
            event.preventDefault();
            onOpenMenu(new DOMRect(event.clientX, event.clientY - 4, 0, 0));
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="flex shrink-0" style={{ color: toneText(accent) }}>
              <LaneEmojiGlyph
                emoji={lane.emoji}
                icon={lane.icon}
                className="text-sm leading-none"
                fallback={<LaneIcon size={16} />}
              />
            </span>
            <h1 className="m-0 truncate text-[16px] font-semibold leading-[24px] tracking-[-0.01em] text-fg" title={laneDisplayName(lane)}>
              {laneDisplayName(lane)}
            </h1>
            <LaneShareMark laneId={lane.id} laneName={lane.name} pin={pin} size={14} />
          </div>
          <div className="-mr-1.5 flex shrink-0 items-center gap-0.5" data-testid="lane-identity-actions">
            {onStartChat ? (
              <WorkToolChromeButton label="New chat in this lane" onClick={onStartChat} testId="lane-new-chat">
                <NotePencil size={16} />
              </WorkToolChromeButton>
            ) : null}
            <WorkToolChromeButton label="Open in Files" onClick={onOpenFiles} testId="lane-open-files">
              <FileCode size={16} />
            </WorkToolChromeButton>
            {onOpenHistory ? (
              <WorkToolChromeButton label="Commit history" onClick={onOpenHistory} testId="lane-open-history">
                <GitCommit size={16} />
              </WorkToolChromeButton>
            ) : null}
            {canReveal ? (
              <WorkToolChromeButton label={revealLabel} onClick={onReveal} testId="lane-reveal">
                <FolderOpen size={16} />
              </WorkToolChromeButton>
            ) : revealUnavailableReason ? (
              <WorkToolChromeButton
                label={`${revealLabel} · ${revealUnavailableReason}`}
                onClick={() => {}}
                disabled
                testId="lane-reveal"
              >
                <FolderOpen size={16} />
              </WorkToolChromeButton>
            ) : null}
            <span ref={menuRef} className="inline-flex">
              <WorkToolChromeButton
                label="More lane actions"
                onClick={() => {
                  const rect = menuRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  // Screen px throughout: the consumer converts a rect into its frame.
                  // The layout width and the 8px gutter are scaled to screen px here.
                  const zoom = cssZoomOf();
                  const right = rect.right;
                  const left = Math.max(8 * zoom, right - LANE_MENU_WIDTH * zoom);
                  onOpenMenu(new DOMRect(left, rect.top, right - left, rect.height));
                }}
                testId="lane-more"
              >
                <DotsThree size={16} weight="bold" />
              </WorkToolChromeButton>
            </span>
          </div>
        </div>
        {/* One line that never wraps: the branch gives way first. */}
        <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[12px] text-muted-fg" data-testid="lane-identity-meta">
          <span className="-ml-2 -mr-1 flex min-w-0 shrink">
            <LaneBranchSwitcher lane={lane} active={active} pin={pin} machineId={machineId} />
          </span>
          <Sep />
          {isPrimary ? (
            <span className="shrink-0">Project folder</span>
          ) : (
            <span className="shrink-0">from <span className="text-fg/80">{fromLabel}</span></span>
          )}
          {!isPrimary && lane.createdAt ? (
            <>
              <Sep />
              <span className="inline-flex shrink-0 items-center gap-1" title={new Date(lane.createdAt).toLocaleString()}>
                created {relativeWhen(lane.createdAt)}
                <LaneCreatorMark creator={lane.createdBy} />
              </span>
            </>
          ) : null}
          {lane.linearIssue ? (
            <>
              <Sep />
              <span className="flex min-w-0 shrink">
                <LinearIssueBadge issue={lane.linearIssue} />
              </span>
            </>
          ) : null}
        </div>
      </div>

      {/* Each fact stays whole; a narrow column wraps them onto a second line instead of cutting one off. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-fg/75" data-testid="lane-status-line">
        {rebaseLine && (rebaseLine.kind === "built_on_merged" || !behindShown) ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap" title={rebaseLine.title} data-status="rebase">
            <span aria-hidden className="kit-dot" data-state="warn" />
            {rebaseLine.text}
            <CatchUpAction lane={lane} line={rebaseLine} pin={pin} machineId={machineId} hasPr={hasPr} />
          </span>
        ) : null}
        {status.map((item) => (
          <span
            key={item.key}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums transition-opacity duration-150",
              statusStale && isLaneStatusFact(item) && "opacity-50",
            )}
            title={item.title}
            data-status={item.key}
            data-stale={(statusStale && isLaneStatusFact(item)) || undefined}
          >
            <StatusGlyph item={item} />
            {item.text}
            {item.key === "behind" && rebaseLine?.kind === "behind" ? (
              <CatchUpAction lane={lane} line={rebaseLine} pin={pin} machineId={machineId} hasPr={hasPr} />
            ) : null}
          </span>
        ))}
      </div>
    </div>
  );
}
