import { laneDisplayName } from "../../../../shared/laneDisplayName";
import React from "react";
import { CircleDashed, CircleNotch, DesktopTower, UsersThree } from "@phosphor-icons/react";
import type { LaneListSnapshot, LaneSummary, OpenProjectBinding } from "../../../../shared/types";
import { cn } from "../../ui/cn";
import { formatUpdatedAgo, relativeTimeCompact } from "../../../lib/format";
import { ToolLogo } from "../../terminals/ToolLogos";
import { BranchIcon, LaneIcon } from "../../ui/vcsIcons";
import { LinearMark, LinearStateIcon } from "../linearBrand";
import { getLaneAccent } from "../laneColorPalette";
import { COLORS, toneText } from "../laneDesignTokens";
import { useAppStore } from "../../../state/appStore";
import type { LaneAgent } from "../laneAgents";
import type { LaneTabPrTag } from "../lanePageModel";
import type { LaneRebaseLine } from "../laneRebaseNeeds";
import { LaneCatchUpButton, LaneCatchUpMenu, type LaneCatchUpTarget } from "../LaneCatchUpMenu";
import { laneHasCurrentPr } from "../laneCatchUp";
import { LaneSidebarPrChip } from "./LaneSidebarPrChip";
import { LaneMacDesktopPeek } from "../LaneMacDesktopPeek";
import { SessionHoverCard, useSessionHoverCard } from "../../terminals/SessionHoverCard";
import { LaneEmojiGlyph } from "../LaneEmojiGlyph";
import { LaneShareMark } from "../../laneShare/LaneShareMark";
import type { MachineChipModel } from "../../../state/laneMachineRouting";
import {
  laneAgentToolType,
  laneBranchLabel,
  laneLastActivityAt,
  laneSidebarAgentStatus,
} from "./laneSidebarModel";
import { BRAND } from "../../../../shared/brand";

const MAX_AVATARS = 3;
const AVATAR_SIZE = 14;
const ROW_PAD_X = 8;

type LaneRuntime = LaneListSnapshot["runtime"];

export type LaneSidebarRowProps = {
  lane: LaneSummary;
  fallbackColorIndex: number;
  selected: boolean;
  multiSelected: boolean;
  pulsing: boolean;
  runtime: LaneRuntime | null;
  agents: LaneAgent[];
  prs: LaneTabPrTag[] | undefined;
  /** The quiet "3 behind main" line, when the lane is behind its base. */
  rebaseLine: LaneRebaseLine | null;
  /**
   * Where the row's Catch up runs, by row key: the lane's id on its machine
   * and that machine's pin (refused while the machine is unreachable).
   */
  resolveCatchUpTarget: (laneKey: string) => LaneCatchUpTarget;
  /** Set while a delete runs; the row is inert and shows the step. */
  deleteStatusLabel: string | null;
  /** Set while the running delete can still stop; shows a Stop button. */
  onStopDelete?: (() => void) | null;
  creating: boolean;
  /** Why the lane needs the user (an agent waiting, a failing PR…), or null. */
  needsYouReason?: string | null;
  /**
   * The lane's machine, set when the project has lanes on more than one
   * machine. The hover card names it.
   */
  machine?: MachineChipModel | null;
  /**
   * The row also names `machine` after the lane's name, quietly. Set when a
   * row on a different machine has the same name (two main checkouts), so
   * the two rows do not look the same.
   */
  showMachine?: boolean;
  /**
   * Set when the lane's machine cannot be reached ("<Machine> is offline").
   * The row is dimmed, says why on hover, and offers no menu or drag.
   */
  disabledReason?: string | null;
  /**
   * The lane lives on a machine other than the tab's. Its `lane.id` is then a
   * row key, not a lane id, so nothing here may treat it as one outside the
   * page's own callbacks.
   */
  foreign?: boolean;
  /**
   * Another machine's lane from a list that is not confirmed yet (kept from
   * before, or its machine is redialing). Its status shows quietly, the way
   * this machine's unconfirmed status does, and the hover card says how old
   * the list is (`machine.staleUpdatedAtMs`).
   */
  stale?: boolean;
  /**
   * Where the lane's share mark reads: the lane's own id on its machine and
   * that machine's pin. Omitted for a local row (its id, no pin). A foreign
   * row without one shows no mark.
   */
  shareTarget?: { laneId: string; pin: OpenProjectBinding | null } | null;
  /** A quiet mark on line two ("Computer deleted", "Deleting soon"), with `noteTitle` on hover. */
  noteLabel?: string | null;
  noteTitle?: string | null;
  onSelect: (laneId: string, event: React.MouseEvent) => void;
  onContextMenu: (laneId: string, event: React.MouseEvent) => void;
  onOpenPr: (pr: LaneTabPrTag) => void;
  onOpenAgent: (agent: LaneAgent) => void;
};

function AgentCluster({
  lane,
  agents,
  runtime,
  needsYouReason,
  onOpenAgent,
}: {
  lane: LaneSummary;
  agents: LaneAgent[];
  runtime: LaneRuntime | null;
  needsYouReason: string | null;
  onOpenAgent: (agent: LaneAgent) => void;
}) {
  const agentStatus = laneSidebarAgentStatus(agents, runtime);
  // A lane can need the user without any agent asking (a failing PR, a broken
  // rebase). It still gets the amber dot, with the reason as its tooltip.
  const status = agentStatus
    ?? (needsYouReason ? { tone: "attention" as const, agents: [] as LaneAgent[], label: needsYouReason } : null);
  if (!status) return null;
  const shown = status.agents.slice(0, MAX_AVATARS);
  const hidden = status.agents.length - shown.length;
  const attention = status.tone === "attention" || needsYouReason != null;
  const label = needsYouReason && status.tone !== "attention" ? `${status.label} · ${needsYouReason}` : status.label;
  return (
    <span
      className="flex shrink-0 items-center gap-1"
      data-testid="lane-sidebar-agent-status"
      data-tone={attention ? "attention" : status.tone}
      title={`${laneDisplayName(lane)}: ${label}`}
    >
      {shown.length > 0 ? (
        <span className="flex items-center">
          {shown.map((agent, index) => (
            <button
              key={agent.sessionId}
              type="button"
              tabIndex={-1}
              className="relative inline-flex items-center justify-center rounded-full bg-bg ring-2 ring-bg transition-transform hover:z-10 hover:scale-110"
              style={{ width: AVATAR_SIZE, height: AVATAR_SIZE, marginLeft: index === 0 ? 0 : -4, zIndex: MAX_AVATARS - index }}
              title={`${agent.name} · ${agent.providerLabel}${agent.activity === "awaiting-input" ? " · waiting for you" : ""}`}
              aria-label={`Open ${agent.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenAgent(agent);
              }}
            >
              <ToolLogo toolType={laneAgentToolType(agent)} size={AVATAR_SIZE} className="block shrink-0" />
            </button>
          ))}
          {hidden > 0 ? (
            <span className="ml-1 text-[10px] tabular-nums" style={{ color: COLORS.textDim }}>+{hidden}</span>
          ) : null}
        </span>
      ) : null}
      {/* Same status marks as the Work list: a filled amber dot when it is
          your move, the dashed "working" circle otherwise. The spin sits on an
          HTML wrapper, not the SVG: Chromium repaints an animated SVG every
          frame on the main thread. 60 steps over 3 s is a 6° turn 20 times a
          second, on the work beat (lib/workBeat.ts), where a smooth spin ticks
          at the display's rate. */}
      {attention ? (
        <span aria-hidden className="inline-block h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: COLORS.warning }} />
      ) : (
        <span aria-hidden className="inline-flex shrink-0 motion-safe:animate-[spin_3s_steps(60)_infinite]">
          <CircleDashed size={12} weight="bold" className="text-sky-400" />
        </span>
      )}
    </span>
  );
}

/**
 * "3 behind main · Catch up": one quiet line, a warn dot and a small menu
 * button. The menu opens without selecting the row.
 */
function RebaseLineHint({
  lane,
  line,
  foreign = false,
  hasPr,
  resolveCatchUpTarget,
}: {
  lane: LaneSummary;
  line: LaneRebaseLine;
  foreign?: boolean;
  hasPr: boolean;
  resolveCatchUpTarget: (laneKey: string) => LaneCatchUpTarget;
}) {
  // While this machine's lane status is unconfirmed (a read is out, or
  // failed), the count shows quietly rather than as current. (Another
  // machine's unconfirmed list dims the whole second line instead.)
  const statusStale = useAppStore((s) => s.laneStatusStale) && !foreign;
  return (
    <span
      className={cn("inline-flex min-w-0 shrink items-center gap-1 transition-opacity duration-150", statusStale && "opacity-50")}
      title={line.title}
      data-testid="lane-sidebar-rebase-line"
      data-kind={line.kind}
      data-stale={statusStale || undefined}
    >
      <span aria-hidden className="kit-dot" data-state="warn" />
      <span className="min-w-0 truncate tabular-nums">{line.text}</span>
      {/* The same menu as the lane's overview (LaneIdentity), in the row's inline size. */}
      <LaneCatchUpMenu
        lane={lane}
        line={line}
        target={resolveCatchUpTarget(lane.id)}
        hasPr={hasPr}
        placement="bottom-end"
        trigger={(state) => <LaneCatchUpButton state={state} size="xs" ghost testId="lane-sidebar-catch-up" />}
      />
    </span>
  );
}

function devicePresenceTitle(devicesOpen: NonNullable<LaneSummary["devicesOpen"]>): string {
  const names = devicesOpen.map((device) => device.displayName.trim()).filter(Boolean);
  if (names.length === 0) return "Open on another device";
  if (names.length === 1) return `Open on ${names[0]}`;
  return `Open on ${names.length} devices: ${names.join(", ")}`;
}

/**
 * One lane in the sidebar list, drawn like a lane card in the Work list.
 * Line one: the lane glyph and name in the lane's color, then live agents, the
 * PR chip and the time since anything happened. Line two, muted, only when it
 * has something: a branch that differs from the name, git hints, chips.
 */
export const LaneSidebarRow = React.memo(function LaneSidebarRow(props: LaneSidebarRowProps) {
  const {
    lane,
    fallbackColorIndex,
    selected,
    multiSelected,
    pulsing,
    runtime,
    agents,
    prs,
    rebaseLine,
    resolveCatchUpTarget,
    deleteStatusLabel,
    onStopDelete = null,
    creating,
    needsYouReason = null,
    machine = null,
    showMachine = false,
    disabledReason = null,
    foreign = false,
    stale = false,
    shareTarget = null,
    noteLabel = null,
    noteTitle = null,
    onSelect,
    onContextMenu,
    onOpenPr,
    onOpenAgent,
  } = props;
  const share = shareTarget ?? (foreign ? null : { laneId: lane.id, pin: null });
  const deleting = deleteStatusLabel != null;
  const unreachable = disabledReason != null;
  const branch = laneBranchLabel(lane.branchRef);
  // The branch is context; when it only repeats the lane name it is noise.
  const showBranch = Boolean(branch) && branch !== lane.name;
  // Nothing left for line two: the row is one line rather than an empty band.
  const secondLineEmpty = !deleting && !creating && !showBranch && !rebaseLine
    && !lane.linearIssue && (lane.devicesOpen ?? []).length === 0 && !noteLabel;
  const lastActivityAt = laneLastActivityAt(lane, agents);
  const devicesOpen = lane.devicesOpen ?? [];
  // The lane color lives on the name only, as in the Work list.
  const accent = getLaneAccent(lane, fallbackColorIndex);
  // The hover card names the machine. The row names it too only when another
  // row of the same name is on a different machine (`showMachine`).
  const machineOnRow = showMachine && machine ? machine : null;
  const hoverCard = useSessionHoverCard({ disabled: !machine, rowId: `lane-row:${lane.id}` });

  return (
    <div
      role="option"
      aria-selected={selected}
      // A row on an unreachable (or reconnecting) machine is still selectable,
      // as it is with the pointer: its last-known detail opens. Only its
      // actions are inert (no menu, no drag; each says why). A row being
      // deleted is inert as a whole.
      aria-disabled={deleting || undefined}
      aria-description={!deleting && disabledReason ? `${disabledReason}. Its actions are unavailable.` : undefined}
      data-lane-id={lane.id}
      data-machine-id={machine?.machineId}
      {...hoverCard.triggerProps}
      title={disabledReason ?? undefined}
      data-testid="lane-sidebar-row"
      data-stale={stale || undefined}
      data-tour={selected && lane.laneType !== "primary" && !deleting ? "lanes.laneTab" : undefined}
      tabIndex={-1}
      // Dragging a row out of ADE drops an "Open in ADE" link into chat apps.
      // A foreign row's id is a row key; an ade:// link built from it would
      // name no lane, so those rows are not draggable.
      draggable={!deleting && !foreign}
      onDragStart={(event) => {
        // Shift-click is range-select, not a deeplink drag. Starting a drag on
        // the same gesture can swallow the click, which made Shift-select feel
        // broken on rows that are draggable.
        if (deleting || foreign || event.shiftKey) {
          event.preventDefault();
          return;
        }
        const url = `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://lane/${encodeURIComponent(lane.id)}`;
        const title = (laneDisplayName(lane) || `${BRAND.NAME} lane`)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        event.dataTransfer.effectAllowed = "copyLink";
        event.dataTransfer.setData("text/uri-list", url);
        event.dataTransfer.setData("text/plain", url);
        event.dataTransfer.setData("text/html", `<a href="${url}">${title}</a>`);
      }}
      // Surface is for interaction only, as in the Work list: a neutral fill
      // on hover and a slightly stronger one when selected.
      className={cn(
        "group relative flex cursor-pointer select-none flex-col gap-1 rounded-md py-[7px] transition-colors duration-100",
        selected
          ? "bg-fg/[0.07]"
          : multiSelected
            ? "bg-fg/[0.05] ring-1 ring-inset ring-accent/35"
            : "hover:bg-fg/[0.045]",
        deleting && "cursor-not-allowed opacity-55",
        !deleting && unreachable && "opacity-45",
        pulsing && "ade-lane-row-pulse",
      )}
      style={{ paddingLeft: ROW_PAD_X, paddingRight: ROW_PAD_X }}
      onClick={(event) => {
        if (deleting) return;
        onSelect(lane.id, event);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (deleting || unreachable) return;
        // One floating panel next to the row at a time.
        hoverCard.close();
        onContextMenu(lane.id, event);
      }}
    >
      {foreign ? null : <LaneMacDesktopPeek laneId={lane.id} />}

      <div className="flex h-4 min-w-0 items-center gap-1.5">
        <span
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] font-semibold leading-4"
          style={{ color: toneText(accent) }}
          title={laneDisplayName(lane)}
        >
          <LaneEmojiGlyph
            emoji={lane.emoji}
            icon={lane.icon}
            className="shrink-0 text-[11px] leading-none"
            fallback={<LaneIcon size={12} />}
          />
          <span className="min-w-0 truncate">{laneDisplayName(lane)}</span>
          {/* Read out with the row's name, so a screen reader tells lanes of
              the same name apart. On screen the machine shows only when a
              row of the same name is on another machine. */}
          {machine && !machineOnRow ? <span className="sr-only">, on {machine.machineName}</span> : null}
          {machineOnRow ? (
            <span
              className="flex min-w-0 shrink items-center gap-1 text-[11px] font-normal"
              style={{ color: "var(--kit-text-3)" }}
              data-testid="lane-sidebar-row-machine"
            >
              <DesktopTower size={11} weight="duotone" aria-hidden className="shrink-0" />
              <span className="sr-only">, on </span>
              <span className="min-w-0 truncate">{machineOnRow.machineName}</span>
            </span>
          ) : null}
        </span>
        {share && !deleting ? <LaneShareMark laneId={share.laneId} laneName={laneDisplayName(lane)} pin={share.pin} /> : null}
        {deleting || creating ? (
          <CircleNotch size={12} className="shrink-0 animate-spin" style={{ color: deleting ? COLORS.textMuted : COLORS.accent }} />
        ) : (
          <>
            <AgentCluster
              lane={lane}
              agents={agents}
              runtime={runtime}
              needsYouReason={needsYouReason}
              onOpenAgent={onOpenAgent}
            />
            {/* The PR chip rides on line 1 beside the time, so a lane whose only
                extra is its PR keeps the same one-line height as its neighbours. */}
            {prs && prs.length > 0 ? <LaneSidebarPrChip prs={prs} onOpenPr={onOpenPr} /> : null}
            {lastActivityAt ? (
              <span className={cn("shrink-0 text-[11px] tabular-nums leading-4 text-muted-fg/60", stale && "opacity-50")}>
                {relativeTimeCompact(lastActivityAt)}
              </span>
            ) : null}
          </>
        )}
      </div>

      {secondLineEmpty ? null : (
      <div
        className={cn(
          "flex h-4 min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-fg/70 transition-opacity duration-150",
          // The list is from before: its status line reads quietly, never as a
          // spinner. A row already dimmed as unreachable is not dimmed twice
          // (its "Reconnecting…" line must stay readable).
          stale && !unreachable && "opacity-50",
        )}
      >
        {deleting ? (
          <>
            <span className="truncate">{deleteStatusLabel}</span>
            {onStopDelete ? (
              <SidebarStopButton
                title="Stop the delete. The lane stays, and part of its folder may already be gone."
                testId="lane-sidebar-stop-delete"
                onStop={onStopDelete}
              />
            ) : null}
          </>
        ) : creating ? (
          <span className="truncate">Setting up…</span>
        ) : (
          <>
            {showBranch ? (
              <span className="flex min-w-0 shrink items-center gap-1" title={branch}>
                <BranchIcon size={11} className="opacity-60" />
                <span className="min-w-0 truncate">{branch}</span>
              </span>
            ) : null}
            <span className="min-w-0 flex-1" />
            {rebaseLine ? (
              <RebaseLineHint
                lane={lane}
                line={rebaseLine}
                foreign={foreign}
                hasPr={laneHasCurrentPr(prs)}
                resolveCatchUpTarget={resolveCatchUpTarget}
              />
            ) : null}
            {noteLabel ? (
              <span className="shrink-0 text-[10px] font-medium text-muted-fg/55" title={noteTitle ?? undefined} data-testid="lane-sidebar-note">
                {noteLabel}
              </span>
            ) : null}
            {lane.linearIssue ? <LaneLinearChip issue={lane.linearIssue} /> : null}
            {devicesOpen.length > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 text-[10px] tabular-nums"
                title={devicePresenceTitle(devicesOpen)}
              >
                <UsersThree size={11} />
                {devicesOpen.length > 1 ? devicesOpen.length : null}
              </span>
            ) : null}
          </>
        )}
      </div>
      )}
      {hoverCard.anchor && machine ? (
        <SessionHoverCard
          anchor={hoverCard.anchor}
          title={laneDisplayName(lane)}
          rows={[{
            id: "machine",
            icon: <DesktopTower size={13} weight="duotone" className="text-amber-400/85" />,
            value: machine.online ? machine.machineName : `${machine.machineName}, offline`,
            testId: "lane-hover-machine",
          }, ...(machine.staleUpdatedAtMs !== undefined ? [{
            id: "updated",
            icon: <CircleDashed size={13} className="text-muted-fg/70" />,
            // Worked out when the card opens; nothing ticks.
            value: formatUpdatedAgo(machine.staleUpdatedAtMs),
            testId: "lane-hover-updated",
          }] : [])]}
          cardProps={hoverCard.cardProps}
        />
      ) : null}
    </div>
  );
});

/** Stops the delete or the create a row shows. Clickable inside an inert row. */
function SidebarStopButton({ title, testId, onStop }: { title: string; testId: string; onStop: () => void }) {
  return (
    <button
      type="button"
      className="pointer-events-auto ml-auto shrink-0 rounded px-1 text-fg/85 hover:bg-fg/[0.08]"
      title={title}
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation();
        onStop();
      }}
    >
      Stop
    </button>
  );
}

/** Placeholder for a lane that is still being created. `onStop` adds a Stop button. */
export function LaneSidebarCreatingRow({ name, onStop }: { name: string; onStop?: () => void }) {
  return (
    <div
      aria-disabled
      data-testid="lane-sidebar-creating-row"
      className="pointer-events-none flex flex-col gap-1 rounded-md py-[7px] opacity-80"
      style={{ paddingLeft: ROW_PAD_X, paddingRight: ROW_PAD_X }}
      title={`Creating ${name}…`}
    >
      <div className="flex h-4 min-w-0 items-center gap-1.5 text-[12px] font-semibold text-fg/75">
        <CircleNotch size={12} className="shrink-0 animate-spin" style={{ color: COLORS.accent }} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
      </div>
      <div className="flex h-4 min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-fg/70">
        <span className="truncate">Creating…</span>
        {onStop ? (
          <SidebarStopButton title="Stop creating this lane." testId="lane-sidebar-stop-create" onStop={onStop} />
        ) : null}
      </div>
    </div>
  );
}

/** A change someone else made in Linear that the lane owner should notice. */
const LINEAR_ALERT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

function LaneLinearChip({ issue }: { issue: NonNullable<LaneSummary["linearIssue"]> }) {
  const change = issue.remoteChange ?? null;
  const recent = change ? Date.now() - Date.parse(change.at) < LINEAR_ALERT_WINDOW_MS : false;
  const alert = recent && (change?.kind === "moved_back" || change?.kind === "canceled");
  const changeLine = change && recent
    ? `\n${change.by ?? "Someone"} ${change.kind === "assigned" ? `assigned it to ${change.to}` : `moved it ${change.from ? `from ${change.from} ` : ""}to ${change.to}`} · ${relativeTimeCompact(change.at)}`
    : "";
  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center gap-0.5", alert ? "opacity-100" : "opacity-70")}
      title={`${issue.identifier} · ${issue.title}\n${issue.stateName} in Linear${changeLine}`}
      data-testid="lane-sidebar-linear-chip"
    >
      <LinearMark size={10} />
      <LinearStateIcon stateType={issue.stateType} size={10} />
      {alert ? (
        <span
          aria-label="Changed in Linear"
          className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-[color:var(--color-warning)]"
        />
      ) : null}
    </span>
  );
}
