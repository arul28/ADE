import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useAutoDismiss } from "../../lib/useAutoDismiss";
import { useNavigate } from "react-router-dom";
import * as Popover from "@radix-ui/react-popover";
import {
  Graph,
  ListBullets,
  Table,
  MagnifyingGlass,
  GearSix,
  X,
  Circle,
  Funnel,
  GitBranch,
  GitCommit,
  Clock,
  Export,
} from "@phosphor-icons/react";
import type { ExportHistoryResult, GitConflictState, LaneSummary, OpenProjectBinding } from "../../../shared/types";

const EMPTY_TIMELINE_TOOLBAR_LANES: LaneSummary[] = [];
import { useTabCopyPin } from "../../state/repositoryScope";
import { useAppStore } from "../../state/appStore";
import {
  foreignLaneKey,
  machineBlockedReason,
  personMachineCount,
  shouldShowMachineChips,
  useAllMachineLanes,
} from "../../state/laneMachineRouting";
import { HistoryLanePicker, type HistoryLanePickerGroup } from "./HistoryLanePicker";
import { useMachineLabelForMachine } from "../cloudLane/useMachineLabelForMachine";
import { ADE_CLOUD_NAME, isAccountAnsweredPin } from "../../../shared/adeCloud/binding";
import { ADE_CLOUD_MACHINE_ID } from "../../../shared/adeCloudMachine";
import type { HistorySurface } from "./timelineTypes";
import { cn } from "../ui/cn";
import { Banner } from "../ui/notice";
import { Button } from "../ui/Button";
import { Chip } from "../ui/Chip";
import type { TimelineColumn, ViewMode, TimeRange } from "./timelineTypes";
import type { EventCategory } from "./eventTaxonomy";
import { CATEGORY_META } from "./eventTaxonomy";
import { useTimelineStore } from "./useTimelineStore";
import { PaneTooltip } from "../ui/PaneTooltip";
import { WORK_TOOL_CHROME_CHIP, WORK_TOOL_CHROME_FOCUS } from "../terminals/workToolChrome";
import { useCommitViewPrefs } from "./commitViewPrefs";
import {
  CommitColumnsMenu,
  CommitFetchButton,
  CommitFoldToggle,
  CommitScopeToggle,
  CommitSearchField,
  LaneDriftPill,
} from "./CommitToolbarControls";
import type { ScopeLevel } from "./useTimelineStore";
import { promptDialog } from "../ui/dialog/confirm";
import { Z_LAYERS } from "../ui/zLayers";
import {
  buildHistoryLaneActions,
  groupHistoryLaneActions,
  runHistoryLaneAction,
  type HistoryLaneActionId,
} from "./historyLaneActions";
import { extractError } from "../../lib/format";
import { BRAND } from "../../../shared/brand";
import { laneDisplayName } from "../../../shared/laneDisplayName";

/* ── Constants ──────────────────────────────────────────────── */

const VIEW_MODES: { mode: ViewMode; Icon: React.ElementType; tip: string }[] = [
  { mode: "graph", Icon: Graph, tip: "Graph" },
  { mode: "list", Icon: ListBullets, tip: "List" },
  { mode: "compact", Icon: Table, tip: "Compact" },
];

const TIME_RANGES: { value: TimeRange; label: string }[] = [
  { value: "1h", label: "1 h" },
  { value: "today", label: "Today" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All" },
];

const STATUS_OPTIONS: {
  value: "running" | "succeeded" | "failed" | "canceled";
  label: string;
  color: string;
}[] = [
  { value: "running", label: "Running", color: "#F59E0B" },
  { value: "succeeded", label: "Passed", color: "#10B981" },
  { value: "failed", label: "Failed", color: "#EF4444" },
  { value: "canceled", label: "Canceled", color: "#6B7280" },
];

const SCOPE_OPTIONS: { value: ScopeLevel; label: string; tip: string }[] = [
  { value: "important", label: "Key",      tip: "Only high-impact events" },
  { value: "standard",  label: "Standard", tip: "High + medium events (default)" },
  { value: "detailed",  label: "Detailed", tip: "All except internal noise" },
  { value: "all",       label: "All",      tip: "Everything including tool calls" },
];

/* ── Component ──────────────────────────────────────────────── */

const SURFACE_OPTIONS: { value: HistorySurface; label: string; Icon: React.ElementType; tip: string }[] = [
  { value: "commits", label: "Commits", Icon: GitCommit, tip: "The git graph of your lanes" },
  { value: "activity", label: "Activity", Icon: Clock, tip: `What ${BRAND.NAME} and your agents did, over time` },
];

function isHistoryExportResult(value: unknown): value is ExportHistoryResult {
  return (
    typeof value === "object" &&
    value !== null &&
    ("cancelled" in value || "savedPath" in value)
  );
}

export function TimelineToolbar({
  onCommitGitActionComplete,
  commitListControls = true,
  lanePin = null,
}: {
  onCommitGitActionComplete?: () => void;
  /** The focused lane's machine. Null: the lane cannot be reached, so its git actions do nothing. */
  lanePin?: OpenProjectBinding | null;
  /** False while a commit's changes fill the page: search, scope, fold and columns do nothing there. */
  commitListControls?: boolean;
} = {}) {
  const lanes = useAppStore((s) => s.lanes ?? EMPTY_TIMELINE_TOOLBAR_LANES);
  const laneStatusStale = useAppStore((s) => s.laneStatusStale);
  // Export reads the tab machine's history.
  const tabPin = useTabCopyPin();
  const [exportNotice, setExportNotice] = useAutoDismiss<string | null>(null, 5000);
  /* ── Store ─────────────────────────────────────────────────── */
  const surface = useTimelineStore((s) => s.surface);
  const setSurface = useTimelineStore((s) => s.setSurface);
  const focusLaneId = useTimelineStore((s) => s.focusLaneId);
  const focusLaneMachineId = useTimelineStore((s) => s.focusLaneMachineId);
  const setFocusLane = useTimelineStore((s) => s.setFocusLane);
  const viewMode = useTimelineStore((s) => s.viewMode);
  const setViewMode = useTimelineStore((s) => s.setViewMode);
  const filters = useTimelineStore((s) => s.filters);
  const uniqueLanes = useTimelineStore((s) => s.uniqueLanes);
  const uniqueCategories = useTimelineStore((s) => s.uniqueCategories);
  const visibility = useTimelineStore((s) => s.visibility);
  const scope = useTimelineStore((s) => s.scope);
  const columns = useTimelineStore((s) => s.columns);
  const setScope = useTimelineStore((s) => s.setScope);
  const setSearchQuery = useTimelineStore((s) => s.setSearchQuery);
  const setCategoryFilter = useTimelineStore((s) => s.setCategoryFilter);
  const setStatusFilter = useTimelineStore((s) => s.setStatusFilter);
  const setTimeRange = useTimelineStore((s) => s.setTimeRange);
  const toggleLaneHidden = useTimelineStore((s) => s.toggleLaneHidden);
  const toggleLaneSolo = useTimelineStore((s) => s.toggleLaneSolo);
  const clearSolo = useTimelineStore((s) => s.clearSolo);
  const clearFilters = useTimelineStore((s) => s.clearFilters);
  const toggleColumn = useTimelineStore((s) => s.toggleColumn);
  const commitScope = useCommitViewPrefs((s) => s.scope);

  /* ── Handlers ──────────────────────────────────────────────── */
  const handleSearch = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value),
    [setSearchQuery],
  );

  const toggleCategory = useCallback(
    (cat: EventCategory) => {
      const active = filters.categories;
      const next = active.includes(cat)
        ? active.filter((c) => c !== cat)
        : [...active, cat];
      setCategoryFilter(next);
    },
    [filters.categories, setCategoryFilter],
  );

  const toggleStatus = useCallback(
    (status: "running" | "succeeded" | "failed" | "canceled") => {
      const active = filters.statuses;
      const next = active.includes(status)
        ? active.filter((s) => s !== status)
        : [...active, status];
      setStatusFilter(next);
    },
    [filters.statuses, setStatusFilter],
  );

  const hasActiveFilters =
    filters.categories.length > 0 ||
    filters.statuses.length > 0 ||
    filters.laneIds.length > 0 ||
    filters.searchQuery.length > 0 ||
    filters.timeRange !== "all" ||
    scope !== "standard";

  const hasSolo = visibility.soloedLaneIds.size > 0;

  const handleExport = useCallback(async () => {
    const exportFn = window.ade?.history?.exportOperations;
    if (typeof exportFn !== "function") {
      setExportNotice("Export unavailable (headless)");
      return;
    }
    if (!tabPin) {
      setExportNotice("No computer with this project is online.");
      return;
    }
    let chosenLimit = 500;
    const raw = await promptDialog({
      title: "Export how many rows? (1–10000, default 500)",
      defaultValue: "500",
      confirmLabel: "Export",
      allowEmpty: true,
    });
    if (raw == null) return; // user cancelled
    const trimmed = raw.trim();
    if (trimmed.length) {
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setExportNotice("Invalid export limit; must be a positive integer");
        return;
      }
      chosenLimit = Math.min(10000, Math.max(1, parsed));
    }
    try {
      const result = await exportFn({
        format: "json",
        limit: chosenLimit,
        // Export reads this machine's history; a lane on another machine is not in it.
        ...(focusLaneId && !focusLaneMachineId ? { laneId: focusLaneId } : {}),
        ...(filters.statuses.length === 1 ? { status: filters.statuses[0] } : {}),
      }, tabPin);
      if (!isHistoryExportResult(result)) {
        setExportNotice("Export unavailable (headless)");
        return;
      }
      if (result.cancelled) return;
      setExportNotice(`Exported ${result.rowCount} rows to ${result.savedPath}`);
    } catch (err) {
      setExportNotice(
        `Export failed: ${extractError(err)}`,
      );
    }
  }, [focusLaneId, focusLaneMachineId, filters.statuses, setExportNotice, tabPin]);

  /* ── Render ────────────────────────────────────────────────── */
  const showActivityControls = surface === "activity";
  // A lane on another machine is named by machine + id; its git actions are
  // not offered here (they would reach this machine's runtime).
  const focusLane = focusLaneMachineId
    ? null
    : lanes.find((lane) => lane.id === focusLaneId) ?? null;
  const focusLaneHasWorktree = Boolean(focusLane?.worktreePath?.trim());

  // Same lane dropdown as Files: every lane, under a heading per machine once
  // the project spans more than one. Option values are lane row keys — the
  // bare id on the tab's machine, `machineId:laneId` elsewhere.
  const allMachineLanes = useAllMachineLanes(surface === "commits");
  const multiMachine = shouldShowMachineChips(personMachineCount(allMachineLanes.machines));
  const hasMultipleUnderlyingMachines = allMachineLanes.machines.length > 1;
  const machineLabelFor = useMachineLabelForMachine();
  const laneGroups = useMemo<HistoryLanePickerGroup[]>(() => {
    if (!hasMultipleUnderlyingMachines) {
      return [{
        key: "current",
        machineName: "",
        disabledReason: null,
        options: lanes.map((lane) => ({ value: lane.id, lane })),
      }];
    }
    const groups: HistoryLanePickerGroup[] = [];
    for (const machine of allMachineLanes.machines) {
      const options = allMachineLanes.lanes
        .filter((row) => row.machineId === machine.machineId)
        .map((row) => ({ value: row.key, lane: row.lane }));
      if (options.length === 0) continue;
      const group: HistoryLanePickerGroup = {
        key: machine.machineId,
        machineName: machineLabelFor({ machineId: machine.machineId, binding: machine.binding, name: machine.machineName }),
        // A resting ADE Cloud lane reads from the account, so it is never blocked.
        disabledReason: machine.isActiveBinding || isAccountAnsweredPin(machine.pin) ? null : machineBlockedReason(machine),
        options,
      };
      // ADE Cloud is one machine: its lane computers share one group, decided
      // by the machine (`isAdeCloud`), never by its label. Readable lanes win:
      // a computer that can't be read now (redialling) only shows, blocked,
      // while no cloud lane can be read.
      if (!machine.isAdeCloud) {
        groups.push(group);
        continue;
      }
      const cloudGroup = groups.find((other) => other.key === ADE_CLOUD_MACHINE_ID);
      if (!cloudGroup) {
        groups.push({ ...group, key: ADE_CLOUD_MACHINE_ID, machineName: ADE_CLOUD_NAME });
      } else if (group.disabledReason == null && cloudGroup.disabledReason != null) {
        cloudGroup.disabledReason = null;
        cloudGroup.options = options;
      } else if ((group.disabledReason == null) === (cloudGroup.disabledReason == null)) {
        cloudGroup.options = [...cloudGroup.options, ...options];
      }
    }
    // Single person-machine (e.g. only DAEX Cloud lane computers): flat list, no heading.
    if (!multiMachine && groups.length === 1) {
      groups[0]!.machineName = "";
    }
    return groups;
  }, [allMachineLanes, hasMultipleUnderlyingMachines, lanes, machineLabelFor, multiMachine]);
  const laneSelectValue = focusLaneId
    ? focusLaneMachineId ? foreignLaneKey(focusLaneMachineId, focusLaneId) : focusLaneId
    : "";
  const pickLane = useCallback((value: string) => {
    if (!value) {
      setFocusLane(null, null);
      return;
    }
    const row = allMachineLanes.lanesByKey.get(value);
    if (row && !row.isActiveBinding) {
      setFocusLane(row.lane.id, row.machineId);
      return;
    }
    setFocusLane(row?.lane.id ?? value, null);
  }, [allMachineLanes.lanesByKey, setFocusLane]);

  return (
    <div className="flex shrink-0 flex-col">
      {/* ── Row 0: Surface + lane (commits). The page's top rail, the same
          height and hairline as the sidebar tab row. ── */}
      <div className="ade-page-rail gap-2 px-3">
        <div role="tablist" aria-label="History view" className="flex h-7 shrink-0 items-center rounded-[8px] bg-fg/[0.04] p-0.5">
          {SURFACE_OPTIONS.map(({ value, label, Icon, tip }) => (
            <PaneTooltip key={value} label={tip}>
              <button
                type="button"
                role="tab"
                aria-selected={surface === value}
                // A mouse press does not take focus, so no ring is left
                // behind; the keyboard still focuses and shows it.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setSurface(value)}
                className={cn(
                  "flex h-6 items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium transition-colors duration-100",
                  surface === value ? "bg-fg/[0.09] text-fg" : "text-muted-fg hover:text-fg",
                  WORK_TOOL_CHROME_FOCUS,
                )}
                data-testid={`history-surface-${value}`}
              >
                <Icon size={13} weight={surface === value ? "bold" : "regular"} />
                {label}
              </button>
            </PaneTooltip>
          ))}
        </div>
        {surface === "commits" ? (
          <>
            <HistoryLanePicker value={laneSelectValue} groups={laneGroups} onChange={pickLane} />
            {commitScope === "lane" ? <LaneDriftPill lane={focusLane} stale={laneStatusStale} /> : null}
            <span className="min-w-0 flex-1" />
            {commitListControls ? (
              <>
                <CommitSearchField />
                <CommitScopeToggle />
                <CommitFoldToggle />
                <CommitColumnsMenu />
              </>
            ) : null}
            <CommitFetchButton
              laneId={focusLaneMachineId ? null : focusLaneId}
              pin={lanePin}
              disabledReason={focusLaneMachineId ? "Fetch runs on the lane's own machine" : focusLane && !focusLaneHasWorktree ? "Lane worktree is missing" : null}
              onFetched={() => onCommitGitActionComplete?.()}
            />
            {focusLaneMachineId ? null : <LaneGitActionsMenu
              laneId={focusLaneId}
              pin={lanePin}
              laneName={focusLane ? laneDisplayName(focusLane) : null}
              laneHasWorktree={focusLaneHasWorktree}
              onComplete={onCommitGitActionComplete}
            />}
          </>
        ) : null}
      </div>

      {showActivityControls ? (
      <div className="flex flex-col gap-2 border-b border-fg/[0.06] px-3 py-2">
      {/* ── Row 1: View mode · Scope · Search · Gear ─────────── */}
      <div className="flex items-center gap-3">
        {/* View mode toggle */}
        <div className="flex items-center gap-0.5">
          {VIEW_MODES.map(({ mode, Icon, tip }) => (
            <button
              key={mode}
              title={tip}
              aria-label={tip}
              aria-pressed={viewMode === mode}
              onClick={() => setViewMode(mode)}
              className={cn(
                "flex h-7 w-7 items-center justify-center border transition-colors",
                "rounded-md font-mono text-[10px]",
                viewMode === mode
                  ? "border-[var(--color-accent)]/20 bg-[var(--color-accent)]/15 text-[var(--color-accent)]"
                  : "border-transparent text-[var(--color-muted-fg)] hover:bg-[var(--color-surface)]/60 hover:text-[var(--color-fg)]",
              )}
            >
              <Icon size={14} weight={viewMode === mode ? "fill" : "regular"} />
            </button>
          ))}
        </div>

        {/* Separator */}
        <div className="h-4 w-px bg-fg/[0.06]" />

        {/* Scope selector */}
        <div className="flex items-center gap-0.5">
          <Funnel size={12} weight="bold" className="mr-1 text-[var(--color-muted-fg)]/50" />
          {SCOPE_OPTIONS.map(({ value, label, tip }) => (
            <button
              key={value}
              title={tip}
              onClick={() => setScope(value)}
              className={cn(
                "flex h-6 items-center px-2 border transition-colors",
                "rounded-md font-mono text-[10px] font-bold uppercase tracking-[0.5px]",
                scope === value
                  ? "border-[var(--color-accent)]/20 bg-[var(--color-accent)]/15 text-[var(--color-accent)]"
                  : "border-transparent text-[var(--color-muted-fg)]/50 hover:text-[var(--color-muted-fg)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Separator */}
        <div className="h-4 w-px bg-fg/[0.06]" />

        {/* Search */}
        <div className="relative flex-1">
          <MagnifyingGlass
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted-fg)]/50"
          />
          <input
            type="text"
            placeholder="Search events…"
            value={filters.searchQuery}
            onChange={handleSearch}
            className={cn(
              "h-8 w-full rounded-md border border-fg/[0.06] bg-fg/[0.03]",
              "pl-7 pr-3 font-mono text-xs text-[var(--color-fg)]",
              "placeholder:text-[var(--color-muted-fg)]/50 focus:border-[var(--color-accent)]/40 focus:outline-none",
            )}
          />
        </div>

        {exportNotice ? (
          <span
            className="max-w-[200px] truncate font-mono text-[10px] text-accent"
            title={exportNotice}
          >
            {exportNotice}
          </span>
        ) : null}

        <button
          type="button"
          title="Export operations (JSON via save dialog; unavailable in headless)"
          aria-label="Export activity history"
          data-tour="history.export"
          onClick={() => void handleExport()}
          className={cn(
            "flex h-7 items-center gap-1 rounded-md border border-transparent px-2",
            "font-mono text-[10px] font-bold uppercase tracking-[0.5px] text-[var(--color-muted-fg)]",
            "transition-colors hover:bg-[var(--color-surface)]/60 hover:text-[var(--color-fg)]",
          )}
        >
          <Export size={14} />
          Export
        </button>

        <ColumnSettingsMenu columns={columns} onToggleColumn={toggleColumn} />
      </div>

      {/* ── Row 2: Category · Status · Time · Lanes ────────── */}
      <div className="flex flex-wrap items-center gap-1.5" data-tour="history.filter">
        {/* Section label */}
        <span className="mr-1 font-sans text-[10px] font-bold uppercase tracking-[1px] text-muted-fg/60">
          Filter
        </span>

        {/* Category chips */}
        {uniqueCategories.map((cat) => {
          const meta = CATEGORY_META[cat];
          const active = filters.categories.includes(cat);
          return (
            <Chip
              key={cat}
              role="button"
              tabIndex={0}
              onClick={() => toggleCategory(cat)}
              className={cn(
                "cursor-pointer select-none transition-colors",
                active
                  ? "border-transparent text-current"
                  : "text-muted-fg/60 hover:text-muted-fg",
              )}
              style={
                active
                  ? { backgroundColor: `${meta.color}26`, color: meta.color }
                  : undefined
              }
            >
              <span
                className="mr-1 inline-block h-1.5 w-1.5"
                style={{ backgroundColor: meta.color }}
              />
              {meta.label}
            </Chip>
          );
        })}

        {/* Divider dot */}
        {uniqueCategories.length > 0 && (
          <Circle size={3} weight="fill" className="mx-0.5 text-fg/[0.08]" />
        )}

        {/* Status chips */}
        {STATUS_OPTIONS.map(({ value, label, color }) => {
          const active = filters.statuses.includes(value);
          return (
            <Chip
              key={value}
              role="button"
              tabIndex={0}
              onClick={() => toggleStatus(value)}
              className={cn(
                "cursor-pointer select-none transition-colors",
                active
                  ? "border-transparent text-current"
                  : "text-muted-fg/60 hover:text-muted-fg",
              )}
              style={
                active
                  ? { backgroundColor: `${color}26`, color }
                  : undefined
              }
            >
              <span
                className="mr-1 inline-block h-1.5 w-1.5"
                style={{ backgroundColor: color }}
              />
              {label}
            </Chip>
          );
        })}

        {/* Divider dot */}
        <Circle size={3} weight="fill" className="mx-0.5 text-fg/[0.08]" />

        {/* Time range chips */}
        {TIME_RANGES.map(({ value, label }) => (
          <Chip
            key={value}
            role="button"
            tabIndex={0}
            onClick={() => setTimeRange(value)}
            className={cn(
              "cursor-pointer select-none transition-colors",
              filters.timeRange === value
                ? "border-accent/20 bg-accent/15 text-accent"
                : "text-muted-fg/60 hover:text-muted-fg",
            )}
          >
            {label}
          </Chip>
        ))}

        {/* Divider dot */}
        {uniqueLanes.length > 0 && (
          <Circle size={3} weight="fill" className="mx-0.5 text-fg/[0.08]" />
        )}

        {/* Lane chips */}
        {uniqueLanes.map((lane) => {
          const hidden = visibility.hiddenLaneIds.has(lane.id);
          const soloed = visibility.soloedLaneIds.has(lane.id);
          return (
            <Chip
              key={lane.id}
              role="button"
              tabIndex={0}
              onClick={() => toggleLaneHidden(lane.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                toggleLaneSolo(lane.id);
              }}
              title="Click to toggle · Right-click to solo"
              className={cn(
                "cursor-pointer select-none transition-colors",
                hidden
                  ? "text-muted-fg/30 line-through"
                  : soloed
                    ? "border-accent/20 bg-accent/15 text-accent"
                    : "text-muted-fg/60 hover:text-muted-fg",
              )}
            >
              {lane.name}
              {lane.machineName ? (
                <span className="ml-1 text-muted-fg/40">· {lane.machineName}</span>
              ) : null}
            </Chip>
          );
        })}

        {/* Solo clear */}
        {hasSolo && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearSolo}
            className="ml-0.5 h-5 px-1.5 font-mono text-[9px] font-bold uppercase tracking-[1px] text-accent"
          >
            Clear Solo
          </Button>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Clear all filters */}
        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearFilters}
            className="h-5 gap-1 px-1.5 font-mono text-[9px] font-bold uppercase tracking-[1px] text-muted-fg hover:text-fg"
          >
            <X size={10} />
            Clear
          </Button>
        )}
      </div>
      </div>
      ) : null}
    </div>
  );
}

function LaneGitActionsMenu({
  laneId,
  pin,
  laneName,
  laneHasWorktree,
  onComplete,
}: {
  laneId: string | null;
  pin: OpenProjectBinding | null;
  laneName: string | null;
  laneHasWorktree: boolean;
  onComplete?: () => void;
}) {
  const navigate = useNavigate();
  const [runningAction, setRunningAction] = useState<HistoryLaneActionId | null>(null);
  const [conflictState, setConflictState] = useState<GitConflictState | null>(null);
  const [notice, setNotice] = useAutoDismiss<string | null>(null, 3500);
  const [error, setError] = useAutoDismiss<string | null>(null, 5000);
  const actions = buildHistoryLaneActions({ hasLane: Boolean(laneId) && laneHasWorktree, conflictState });

  const refreshConflictState = useCallback(async () => {
    if (!laneId || !pin) {
      setConflictState(null);
      return;
    }
    try {
      setConflictState(await window.ade.git.getConflictState(laneId, pin));
    } catch {
      setConflictState(null);
    }
  }, [laneId, pin]);

  useEffect(() => {
    void refreshConflictState();
  }, [refreshConflictState]);

  const handleComplete = useCallback(() => {
    onComplete?.();
    void refreshConflictState();
  }, [onComplete, refreshConflictState]);

  const run = useCallback(
    async (actionId: HistoryLaneActionId) => {
      if (!laneId || !pin) return;
      setRunningAction(actionId);
      setError(null);
      try {
        await runHistoryLaneAction({
          actionId,
          laneId,
          pin,
          laneName,
          onNotice: (message) => {
            setNotice(message);
          },
          onError: (message) => {
            setError(message);
          },
          onComplete: handleComplete,
          navigate: (path) => navigate(path),
        });
      } catch (err) {
        const message = extractError(err);
        setError(message);
      } finally {
        setRunningAction(null);
      }
    },
    [handleComplete, laneId, laneName, navigate, pin, setError, setNotice],
  );
  const actionGroups = groupHistoryLaneActions(actions);

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={!laneId}
          title={laneId ? "Fetch, pull, push, undo and more for this lane" : "Select a lane first"}
          className={cn(WORK_TOOL_CHROME_CHIP, "shrink-0")}
          data-testid="history-git-actions"
        >
          <GitBranch size={14} />
          Git
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="outline-none"
          style={{ zIndex: Z_LAYERS.popover }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="flex max-h-[min(70vh,620px)] min-w-[260px] flex-col overflow-y-auto rounded-md border border-fg/[0.08] bg-[var(--color-card)] p-1 shadow-xl">
            {actionGroups.map((group, groupIndex) => (
              <div
                key={group.id}
                className={cn(groupIndex > 0 ? "border-t border-fg/[0.06] pt-1" : undefined)}
              >
                <div className="px-2 py-1 font-sans text-[10px] font-semibold text-muted-fg">
                  {group.label}
                </div>
                {group.actions.map((action) => {
                  const busy = runningAction === action.id;
                  return (
                    <button
                      key={action.id}
                      type="button"
                      disabled={action.disabled || runningAction != null}
                      title={action.disabledReason}
                      onClick={() => void run(action.id)}
                      className={cn(
                        "flex w-full flex-col rounded px-2 py-1.5 text-left outline-none transition-colors",
                        "hover:bg-fg/[0.05] disabled:cursor-not-allowed disabled:opacity-40",
                      )}
                    >
                      <span
                        className={cn(
                          "font-sans text-[12px] text-fg",
                          action.destructive ? "text-red-200" : undefined,
                        )}
                      >
                        {busy ? "Running…" : action.label}
                      </span>
                      <span className="font-mono text-[10px] text-muted-fg">
                        {action.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
            {notice ? (
              <div className="truncate border-t border-fg/[0.06] px-2 py-1 font-mono text-[10px] text-accent" title={notice}>
                {notice}
              </div>
            ) : null}
            {error ? (
              <Banner
                layout="inline"
                style={{ margin: 4 }}
                model={{
                  id: "timeline-toolbar-error",
                  tone: "error",
                  title: error,
                  report: { surface: "history_timeline_toolbar" },
                  dismiss: { onDismiss: () => setError(null) },
                }}
              />
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ColumnSettingsMenu({
  columns,
  onToggleColumn,
}: {
  columns: Array<{ id: TimelineColumn; label: string; visible: boolean }>;
  onToggleColumn: (columnId: TimelineColumn) => void;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          title="Column settings"
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-md border border-transparent",
            "text-[var(--color-muted-fg)] transition-colors hover:bg-[var(--color-surface)]/60 hover:text-[var(--color-fg)]",
          )}
        >
          <GearSix size={14} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="outline-none"
          style={{ zIndex: Z_LAYERS.popover }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="flex min-w-[190px] flex-col gap-1 rounded-md border border-fg/[0.08] bg-[var(--color-card)] p-1 shadow-xl">
            <div className="px-2 py-1 font-sans text-[11px] font-medium text-muted-fg">
              Columns
            </div>
            {columns.map((column) => (
              <label
                key={column.id}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5",
                  "font-sans text-[12px] text-fg hover:bg-fg/[0.04]",
                )}
              >
                <input
                  type="checkbox"
                  checked={column.visible}
                  onChange={() => onToggleColumn(column.id)}
                  className="h-3 w-3 accent-[var(--color-accent)]"
                />
                <span>{column.label}</span>
              </label>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
