import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Funnel, ListBullets, MagnifyingGlass, Plus, Rows, X } from "@phosphor-icons/react";
import type { LaneDeleteProgress, LaneListSnapshot, OpenProjectBinding } from "../../../../shared/types";
import type { LaneRebaseLine } from "../laneRebaseNeeds";
import type { LaneCatchUpTarget } from "../LaneCatchUpMenu";
import type { CreatingIssuePlaceholder } from "../../../lib/launchedLanesHighlight";
import type { PendingLaneCreate } from "../../../lib/pendingLaneCreates";
import { getLaneDeleteStatusLabel, isLaneDeleteProgressActive } from "../../../lib/laneDeleteProgress";
import { COLORS } from "../laneDesignTokens";
import type { LaneAgent } from "../laneAgents";
import type { LaneTabPrTag } from "../lanePageModel";
import { SmartTooltip } from "../../ui/SmartTooltip";
import { cn } from "../../ui/cn";
import { LaneSidebarGroupHeader, LaneSidebarGroupMenu, laneGroupHasActions } from "./LaneSidebarGroupHeader";
import { LaneSidebarCreatingRow, LaneSidebarRow } from "./LaneSidebarRow";
import type { MachineChipModel, LaneMachineFilterEntry } from "../../../state/laneMachineRouting";
import { LANES_MACHINE_FILTER_ALL } from "../../../state/laneMachineFilterIds";
import { firstRowPerMachine } from "../../../state/crossMachineLaneMemory";
import { LaneFilterPanel } from "./LaneFilterPanel";
import { LANES_FILTER_INPUT_ATTRIBUTE } from "../../../lib/lanesFilterFocus";
import {
  laneStateGroupSectionId,
  type LaneGroupBulkAction,
  type LaneSidebarGroupBy,
  type LaneSidebarLayout,
  type LaneSidebarListRow,
  type LaneStateGroupId,
  laneIdsShowingMachine,
  laneSidebarLayoutLanes,
} from "./laneSidebarModel";

const GROUP_BY_OPTIONS: Array<{ value: LaneSidebarGroupBy; label: string; description: string; Icon: typeof Rows }> = [
  { value: "state", label: "State", description: "Group lanes by what they need: needs you, active, behind, done, stale.", Icon: Rows },
  { value: "list", label: "List", description: "Show every lane in one list, newest first.", Icon: ListBullets },
];

const EMPTY_AGENTS: LaneAgent[] = [];
const EMPTY_LANE_IDS: ReadonlySet<string> = new Set();
const EMPTY_MACHINE_FILTER_ENTRIES: readonly LaneMachineFilterEntry[] = [];

export type LaneSidebarListProps = {
  /** This page's lane filter field (the page's `/` and `Mod+F` focus it). */
  filterInputRef?: React.Ref<HTMLInputElement>;
  layout: LaneSidebarLayout;
  onGroupByChange: (next: LaneSidebarGroupBy) => void;
  /** Section ids of collapsed State groups. */
  collapsedGroupIds: ReadonlySet<string>;
  onToggleGroupCollapsed: (sectionId: string) => void;
  /** Bulk action from a group header menu. Opens a confirm step; never runs directly. */
  onGroupBulkAction: (action: LaneGroupBulkAction, laneIds: string[]) => void;
  colorIndexByLaneId: ReadonlyMap<string, number>;
  needsYouReasonByLaneId: ReadonlyMap<string, string>;
  selectedLaneId: string | null;
  multiSelectedLaneIds: ReadonlySet<string>;
  filter: string;
  onFilterChange: (next: string) => void;
  canCreateLane: boolean;
  onCreateLane: () => void;
  loading: boolean;
  /** Why the lane list could not be read; shown instead of "No lanes yet". */
  loadError?: string | null;
  totalLaneCount: number;
  laneRuntimeById: ReadonlyMap<string, LaneListSnapshot["runtime"]>;
  /** The quiet "3 behind main" line per row key, for lanes that need a rebase. */
  rebaseLineByLaneId: ReadonlyMap<string, LaneRebaseLine>;
  /** Where a row's Catch up runs, by row key (the lane's id and machine). */
  resolveCatchUpTarget: (laneKey: string) => LaneCatchUpTarget;
  agentsByLaneId: ReadonlyMap<string, LaneAgent[]>;
  lanePrTagsByLaneId: ReadonlyMap<string, LaneTabPrTag[]>;
  deleteProgressByLaneId: Record<string, LaneDeleteProgress>;
  /** Stops a running delete, by row key. */
  onStopDelete?: (laneId: string) => void;
  /** Rows of lanes whose setup still runs, by row key. */
  settingUpLaneIds: ReadonlySet<string>;
  pendingCreatingIssues: CreatingIssuePlaceholder[];
  /** Lanes a background create has not made yet. */
  pendingCreatingLanes: PendingLaneCreate[];
  /** Stops a running create, by its pending id. */
  onStopCreate: (pendingId: string) => void;
  pulsingLaneId: string | null;
  onSelectRow: (laneId: string, event: React.MouseEvent) => void;
  onStepSelection: (direction: -1 | 1) => void;
  /** Keybinding checks for "next lane" / "previous lane" while the list has focus. */
  isNextKey: (event: React.KeyboardEvent) => boolean;
  isPrevKey: (event: React.KeyboardEvent) => boolean;
  onContextMenu: (laneId: string, event: React.MouseEvent) => void;
  onOpenPr: (pr: LaneTabPrTag) => void;
  onOpenAgent: (agent: LaneAgent) => void;
  onClearMultiSelection: () => void;
  /** The machine per row key, for the row's hover card; absent on a single-machine project. */
  machineByLaneId?: ReadonlyMap<string, MachineChipModel>;
  /** Foreign rows: the lane's own id and its machine's pin, for the share mark. */
  shareTargetByLaneId?: ReadonlyMap<string, { laneId: string; pin: OpenProjectBinding | null }>;
  /** Why a row cannot be acted on (its machine is offline), per row key. */
  disabledReasonByLaneId?: ReadonlyMap<string, string>;
  /** Row keys of lanes on machines other than the tab's. */
  foreignLaneIds?: ReadonlySet<string>;
  /**
   * Row keys of other machines' lanes whose list is not confirmed yet: kept
   * from before (a project switch, the last launch) and not read again since,
   * or a machine that is redialing. They show quietly, as stale status does.
   */
  staleLaneIds?: ReadonlySet<string>;
  /**
   * The visible line for a machine being redialled ("Reconnecting… · updated
   * 3 min ago"), by machine id. It shows on that machine's first row on screen.
   */
  machineNoteByMachineId?: ReadonlyMap<string, { label: string; title: string }>;
  /** The machine of a row key (the tab's own for its lanes). */
  machineIdForLaneKey?: (laneKey: string) => string | null;
  /** Rendered between the filter row and the list (the ADE Cloud notices). */
  toolbar?: React.ReactNode;
  /** A quiet mark per row key ("Computer deleted", "Deleting soon") with its hover text. */
  noteByLaneId?: ReadonlyMap<string, { label: string; title: string }>;
  /** The Computer filter's entries; two or fewer means there is nothing to filter. */
  machineFilterEntries?: readonly LaneMachineFilterEntry[];
  /** `"all"`, a computer id, or ADE Cloud. */
  machineFilter?: string;
  onMachineFilterChange?: (next: string) => void;
  /** What "nothing here" says instead of "No lanes match" (a computer filter is on). */
  emptyMessage?: string;
};

/**
 * The Lanes tab's sidebar body: a filter, a Group by toggle, a New lane
 * button, and every lane. By State, Primary is pinned on top and the rest sit
 * in groups (Needs you, Active, Behind main, Done, Stale, Quiet); as a List,
 * every lane sits in one list, newest first.
 */
export function LaneSidebarList(props: LaneSidebarListProps) {
  const {
    layout,
    onGroupByChange,
    collapsedGroupIds,
    onToggleGroupCollapsed,
    onGroupBulkAction,
    colorIndexByLaneId,
    needsYouReasonByLaneId,
    selectedLaneId,
    multiSelectedLaneIds,
    filter,
    onFilterChange,
    canCreateLane,
    onCreateLane,
    loading,
    loadError = null,
    totalLaneCount,
    laneRuntimeById,
    rebaseLineByLaneId,
    resolveCatchUpTarget,
    agentsByLaneId,
    lanePrTagsByLaneId,
    deleteProgressByLaneId,
    onStopDelete,
    settingUpLaneIds,
    pendingCreatingIssues,
    pendingCreatingLanes,
    onStopCreate,
    pulsingLaneId,
    onSelectRow,
    onStepSelection,
    isNextKey,
    isPrevKey,
    onContextMenu,
    onOpenPr,
    onOpenAgent,
    onClearMultiSelection,
    machineByLaneId,
    shareTargetByLaneId,
    disabledReasonByLaneId,
    foreignLaneIds,
    staleLaneIds,
    machineNoteByMachineId,
    machineIdForLaneKey,
    toolbar,
    noteByLaneId,
    machineFilterEntries = EMPTY_MACHINE_FILTER_ENTRIES,
    machineFilter = LANES_MACHINE_FILTER_ALL,
    onMachineFilterChange,
    emptyMessage,
    filterInputRef,
  } = props;
  const listRef = useRef<HTMLDivElement>(null);
  // Unique per page: a fixed id would repeat across the mounted Lanes pages.
  const filterPanelId = useId();
  const [groupMenu, setGroupMenu] = useState<{ groupId: LaneStateGroupId; laneIds: string[]; x: number; y: number } | null>(null);
  const closeGroupMenu = useCallback(() => setGroupMenu(null), []);
  // The filter panel is open while the person uses it; which computer it picked
  // is what persists, per project (LanesPage).
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  const machineFilterActive = machineFilter !== LANES_MACHINE_FILTER_ALL;
  // Nothing to filter on a project that lives on one computer, unless a filter
  // is already on (it must always be reachable to clear).
  const machineFilterOffered = machineFilterEntries.length > 2 || machineFilterActive;
  const groupBy = layout.groupBy;
  // Two rows of one name on two machines (two main checkouts) name their
  // machine on screen; else they look the same.
  const machineShownLaneIds = useMemo(
    () => machineByLaneId?.size
      ? laneIdsShowingMachine(laneSidebarLayoutLanes(layout), (laneId) => machineByLaneId.get(laneId)?.machineId ?? null)
      : EMPTY_LANE_IDS,
    [layout, machineByLaneId],
  );

  // A reconnecting machine says so once, on its first row in the order shown.
  const machineNoteByLaneId = useMemo(() => {
    const notes = new Map<string, { label: string; title: string }>();
    if (!machineNoteByMachineId?.size || !machineIdForLaneKey) return notes;
    const firstRows = firstRowPerMachine(laneSidebarLayoutLanes(layout), (lane) => machineIdForLaneKey(lane.id), (machineId) => machineNoteByMachineId.has(machineId));
    for (const [machineId, lane] of firstRows) notes.set(lane.id, machineNoteByMachineId.get(machineId)!);
    return notes;
  }, [layout, machineIdForLaneKey, machineNoteByMachineId]);

  // Keep the selected row on screen when the selection moves by keyboard or
  // by a deep link.
  useEffect(() => {
    if (!selectedLaneId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-lane-id="${CSS.escape(selectedLaneId)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selectedLaneId]);

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (isNextKey(event)) {
      event.preventDefault();
      onStepSelection(1);
    } else if (isPrevKey(event)) {
      event.preventDefault();
      onStepSelection(-1);
    } else if (event.key === "Escape" && multiSelectedLaneIds.size > 0) {
      event.preventDefault();
      onClearMultiSelection();
    }
  };

  const renderRow = (row: LaneSidebarListRow) => {
    const laneId = row.lane.id;
    const deleteProgress = deleteProgressByLaneId[laneId] ?? null;
    const deleting = isLaneDeleteProgressActive(deleteProgress);
    const note = noteByLaneId?.get(laneId) ?? machineNoteByLaneId.get(laneId) ?? null;
    return (
      <LaneSidebarRow
        key={laneId}
        lane={row.lane}
        fallbackColorIndex={colorIndexByLaneId.get(laneId) ?? 0}
        selected={selectedLaneId === laneId}
        multiSelected={multiSelectedLaneIds.has(laneId)}
        pulsing={pulsingLaneId === laneId}
        runtime={laneRuntimeById.get(laneId) ?? null}
        agents={agentsByLaneId.get(laneId) ?? EMPTY_AGENTS}
        prs={lanePrTagsByLaneId.get(laneId)}
        rebaseLine={rebaseLineByLaneId.get(laneId) ?? null}
        resolveCatchUpTarget={resolveCatchUpTarget}
        deleteStatusLabel={deleting ? getLaneDeleteStatusLabel(deleteProgress) : null}
        // Another machine's delete has no progress feed here, so its row
        // always offers Stop and that machine says whether it still can.
        onStopDelete={deleting && onStopDelete && (deleteProgress?.cancellable || foreignLaneIds?.has(laneId))
          ? () => onStopDelete(laneId)
          : null}
        creating={!deleting && settingUpLaneIds.has(laneId)}
        needsYouReason={needsYouReasonByLaneId.get(laneId) ?? null}
        machine={machineByLaneId?.get(laneId) ?? null}
        showMachine={machineShownLaneIds.has(laneId)}
        shareTarget={shareTargetByLaneId?.get(laneId) ?? null}
        disabledReason={disabledReasonByLaneId?.get(laneId) ?? null}
        foreign={foreignLaneIds?.has(laneId) ?? false}
        stale={staleLaneIds?.has(laneId) ?? false}
        noteLabel={note?.label ?? null}
        noteTitle={note?.title ?? null}
        onSelect={onSelectRow}
        onContextMenu={onContextMenu}
        onOpenPr={onOpenPr}
        onOpenAgent={onOpenAgent}
      />
    );
  };
  // Lanes still being created, by a batch launch or a background create. By
  // State they sit right under Primary, where a new lane is about to appear;
  // as a List, at the end.
  const creatingRows = [
    ...pendingCreatingIssues.map((placeholder) => (
      <LaneSidebarCreatingRow key={`creating:${placeholder.issueId}`} name={placeholder.name} />
    )),
    ...pendingCreatingLanes.map((entry) => (
      <LaneSidebarCreatingRow
        key={`creating-lane:${entry.id}`}
        name={entry.name}
        onStop={entry.canStop ? () => onStopCreate(entry.id) : undefined}
      />
    )),
  ];
  const rowCount = layout.groupBy === "list"
    ? layout.rows.length
    : layout.pinned.length + layout.groups.reduce((sum, group) => sum + group.rows.length, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="lane-sidebar-list">
      <div className="flex shrink-0 items-center gap-1.5 px-2 pb-2 pt-1">
        <div className="relative flex min-w-0 flex-1 items-center">
          <MagnifyingGlass
            size={12}
            className="pointer-events-none absolute left-2"
            style={{ color: COLORS.textDim }}
          />
          <input
            ref={filterInputRef}
            {...{ [LANES_FILTER_INPUT_ATTRIBUTE]: "" }}
            data-tour="lanes.filter"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                listRef.current?.focus();
                onStepSelection(1);
              }
            }}
            placeholder="Filter lanes"
            title="Filter lanes (is:dirty, is:clean, type:worktree)"
            aria-label="Filter lanes"
            className="h-7 w-full rounded-md bg-[color-mix(in_srgb,var(--color-fg)_4%,transparent)] pl-7 pr-7 text-[12px] outline-none transition-colors placeholder:text-muted-fg/60 focus:bg-[color-mix(in_srgb,var(--color-fg)_6%,transparent)]"
            style={{ color: COLORS.textPrimary, border: "1px solid transparent" }}
          />
          {filter.length > 0 ? (
            <button
              type="button"
              className="absolute right-1 inline-flex h-5 w-5 items-center justify-center rounded"
              style={{ color: COLORS.textMuted }}
              onClick={() => onFilterChange("")}
              aria-label="Clear filter"
            >
              <X size={11} />
            </button>
          ) : null}
        </div>
        <div className="ade-work-segmented shrink-0" role="group" aria-label="Group lanes by" data-testid="lane-sidebar-group-by">
          {GROUP_BY_OPTIONS.map(({ value, label, description, Icon }) => (
            <SmartTooltip key={value} content={{ label: `Group by ${label}`, description }}>
              <button
                type="button"
                className="ade-work-segmented-item"
                style={{ padding: "3px 6px" }}
                data-active={groupBy === value ? "true" : undefined}
                aria-pressed={groupBy === value}
                aria-label={`Group by ${label}`}
                data-testid={`lane-sidebar-group-by-${value}`}
                onClick={() => onGroupByChange(value)}
              >
                <Icon size={12} weight={groupBy === value ? "fill" : "regular"} aria-hidden />
              </button>
            </SmartTooltip>
          ))}
        </div>
        {machineFilterOffered ? (
          <SmartTooltip
            content={{
              label: "Filters",
              description: machineFilterActive
                ? "1 filter on. Some lanes are hidden."
                : "Choose which computer's lanes to show.",
            }}
          >
            <button
              type="button"
              className={cn(
                "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md transition-colors hover:bg-[color-mix(in_srgb,var(--color-fg)_7%,transparent)]",
                machineFilterActive ? "px-1.5" : "w-7",
              )}
              style={{ color: machineFilterActive ? COLORS.textPrimary : COLORS.textSecondary }}
              aria-expanded={filterPanelOpen}
              aria-controls={filterPanelId}
              aria-label={machineFilterActive ? "Filters, 1 on" : "Filters"}
              data-testid="lane-filter-toggle"
              onClick={() => setFilterPanelOpen((open) => !open)}
            >
              <Funnel size={13} weight={filterPanelOpen || machineFilterActive ? "fill" : "regular"} />
              {machineFilterActive ? (
                <span className="text-[10px] font-semibold tabular-nums text-accent">1</span>
              ) : null}
            </button>
          </SmartTooltip>
        ) : null}
        <button
          type="button"
          data-tour="lanes.newLane"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[color-mix(in_srgb,var(--color-fg)_7%,transparent)] disabled:opacity-40"
          style={{ color: COLORS.textSecondary }}
          disabled={!canCreateLane}
          onClick={onCreateLane}
          title="New lane"
          aria-label="New lane"
        >
          <Plus size={14} />
        </button>
      </div>

      {filterPanelOpen && machineFilterOffered && onMachineFilterChange ? (
        <LaneFilterPanel
          id={filterPanelId}
          entries={machineFilterEntries}
          value={machineFilter}
          onChange={onMachineFilterChange}
        />
      ) : null}

      {toolbar}
      <div
        ref={listRef}
        role="listbox"
        aria-label="Lanes"
        aria-multiselectable
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 pb-2 outline-none"
        onKeyDown={onListKeyDown}
      >
        {groupBy === "list" ? (
          <div className="flex flex-col gap-0.5">
            {layout.rows.map(renderRow)}
            {creatingRows}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {layout.pinned.length > 0 || creatingRows.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {layout.pinned.map(renderRow)}
                {creatingRows}
              </div>
            ) : null}
            {layout.groups.map((group) => {
              const sectionId = laneStateGroupSectionId(group.id);
              const collapsed = collapsedGroupIds.has(sectionId);
              const bulkLaneIds = group.rows
                .map((row) => row.lane.id)
                .filter((laneId) => !isLaneDeleteProgressActive(deleteProgressByLaneId[laneId] ?? null));
              const openMenu = laneGroupHasActions(group.id) && bulkLaneIds.length > 0
                ? (point: { x: number; y: number }) => setGroupMenu({ groupId: group.id, laneIds: bulkLaneIds, ...point })
                : null;
              return (
                <section key={group.id} className="flex flex-col gap-0.5" data-testid="lane-sidebar-group" data-group-id={group.id}>
                  <LaneSidebarGroupHeader
                    groupId={group.id}
                    count={group.rows.length}
                    collapsed={collapsed}
                    onToggleCollapsed={() => onToggleGroupCollapsed(sectionId)}
                    onOpenMenu={openMenu}
                  />
                  {collapsed ? null : group.rows.map(renderRow)}
                </section>
              );
            })}
          </div>
        )}
        {rowCount === 0 && creatingRows.length === 0 ? (
          <div className="px-2 py-6 text-center text-[12px]" style={{ color: COLORS.textMuted }}>
            {loading && totalLaneCount === 0
              ? "Loading lanes…"
              : totalLaneCount === 0
                ? (loadError ? `Couldn't load lanes. ${loadError}` : (emptyMessage ?? "No lanes yet"))
                : (emptyMessage ?? "No lanes match")}
          </div>
        ) : filter.trim().length === 0 && totalLaneCount === 1 && creatingRows.length === 0 ? (
          // Only the primary lane: the next step is a lane to work in.
          <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-[12px]" style={{ color: COLORS.textMuted }}>
            <span>Lanes keep each task on its own branch</span>
            <button
              type="button"
              className="rounded-md px-2 py-1 text-[12px] font-medium text-accent hover:bg-fg/[0.05]"
              onClick={onCreateLane}
            >
              New lane
            </button>
          </div>
        ) : null}
      </div>
      {groupMenu ? (
        <LaneSidebarGroupMenu menu={groupMenu} onClose={closeGroupMenu} onAction={onGroupBulkAction} />
      ) : null}
    </div>
  );
}
