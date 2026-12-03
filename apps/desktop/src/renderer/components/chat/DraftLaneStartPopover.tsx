import React from "react";
import * as Popover from "@radix-ui/react-popover";
import { CaretDown, SlidersHorizontal } from "@phosphor-icons/react";
import {
  LANE_START_ON_LABEL,
  isSavableDefaultLaneStart,
  laneStartRefLabel,
  sameLaneStart,
  type LaneStart,
} from "../../../shared/laneStart";
import { isSimpleLaneBranchPattern, renderLaneBranchPrefix } from "../../../shared/laneBranchName";
import type { NewLaneDefaultsSnapshot, OpenProjectBinding } from "../../../shared/types";
import { LaneBranchList } from "../lanes/LaneBranchList";
import { useLaneStartMenuData } from "../lanes/useLaneStartMenuData";
import {
  laneHolderLabel,
  laneHoldingBranch,
  startBranchItems,
  startFromPickerRef,
  startPickerRef,
  startSourceBranch,
} from "../lanes/laneStartOptions";
import { MenuSettingsFooter } from "../ui/MenuSettingsFooter";
import { usePortalContainer } from "../ui/portalContainer";
import { Z_LAYERS } from "../ui/zLayers";
import "../lanes/createLaneComposer.css";
import "./DraftLaneStartPopover.css";

/**
 * How a start reads in one short label: `origin/main` on the remote, `main
 * (local)` on this copy, `main (local + changes)` with uncommitted work. Empty
 * while the branch is not known yet.
 */
export function draftLaneStartLabel(start: LaneStart, snapshot: NewLaneDefaultsSnapshot | null): string {
  const source = startSourceBranch(start, snapshot);
  if (!source) return "";
  if (start.on === "remote") return laneStartRefLabel(start, source);
  return start.on === "uncommitted" ? `${source} (local + changes)` : `${source} (local)`;
}

/**
 * A new lane's branch as plain text beside the lane trigger, for a launch that
 * cannot change it (a lane that opens a branch that already exists).
 */
export function DraftLaneStartText({ label, title }: { label: string; title?: string }) {
  if (!label) return null;
  return (
    <span title={title ?? label} data-draft-lane-start-text>
      <span className="shrink-0 text-muted-fg/65">on</span>
      <span className="min-w-0 truncate text-fg/80">{label}</span>
    </span>
  );
}

export type DraftLaneStartPopoverProps = {
  /** The machine new lanes start on: its branches fill the list. Read only while open. */
  pin: OpenProjectBinding | null;
  /** The start this draft will use: its own pick, else the project's default. */
  start: LaneStart;
  snapshot: NewLaneDefaultsSnapshot | null;
  /** True when `start` is this draft's own pick rather than the project's default. */
  overridden: boolean;
  /** A pick for this draft only. Never writes the project's defaults. */
  onChange: (start: LaneStart) => void;
  /** Saves `start` as the project's default (Settings › Lanes › New lanes). */
  onMakeDefault?: () => void;
  /**
   * The lane starts on a cloud computer (DAEX Cloud, Cursor Cloud, Devin
   * Cloud): it can only check out what is pushed, so Local is locked.
   */
  remoteOnly?: boolean;
  /** Opens the full New lane dialog with this start chosen. */
  onMoreOptions: () => void;
  disabled?: boolean;
};

/**
 * The `from origin/main ▾` control beside the composer's lane trigger while
 * "New lane" is picked: where the new lane's branch starts, and a one-click
 * popover to change it for this draft (the ref list, Remote | Local, the
 * uncommitted-changes copy). Branches are read only while the popover is open.
 */
export function DraftLaneStartPopover(props: DraftLaneStartPopoverProps) {
  const { start, snapshot, overridden, disabled } = props;
  const [open, setOpen] = React.useState(false);
  const portalContainer = usePortalContainer();
  const label = draftLaneStartLabel(start, snapshot) || "the default branch";
  return (
    <Popover.Root open={open} onOpenChange={(next) => setOpen(next && !disabled)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`New lane starts from ${label}. Change where it starts`}
          title={overridden ? `${label} (this chat only)` : label}
          data-draft-lane-start
          data-override={overridden ? "true" : undefined}
          className="group"
        >
          {/* "from" carries the meaning, so no branch icon: a muted word, then the ref. */}
          <span className="shrink-0 text-muted-fg/65">from</span>
          <span className="min-w-0 truncate text-fg/80 group-hover:text-fg/90">{label}</span>
          {overridden ? <span className="ade-draft-start-dot" aria-hidden /> : null}
          <CaretDown
            size={9}
            weight="bold"
            className="shrink-0 text-muted-fg/65 transition-transform duration-150 group-data-[state=open]:rotate-180"
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          className="cl-pop ade-draft-start-pop"
          style={{ zIndex: Z_LAYERS.composerMenu }}
          // Keep a list's Enter from reaching the composer's send shortcut.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation();
          }}
        >
          <DraftLaneStartMenu {...props} close={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * How new branches are named, for the menu's footer: a pattern with custom
 * variables in full, else its prefix and `…`. Null before the defaults load.
 */
function branchPatternPreview(snapshot: NewLaneDefaultsSnapshot | null): string | null {
  if (!snapshot) return null;
  const pattern = snapshot.defaults.branchPattern;
  if (!isSimpleLaneBranchPattern(pattern)) return pattern;
  const prefix = snapshot.branchPrefix ?? renderLaneBranchPrefix(pattern, snapshot.branchUser);
  return prefix ? `${prefix}…` : "{slug}";
}

/** Mounted only while the popover is open, so the branch read waits for a click. */
function DraftLaneStartMenu({
  pin,
  start,
  snapshot,
  onChange,
  onMakeDefault,
  remoteOnly = false,
  onMoreOptions,
  close,
}: DraftLaneStartPopoverProps & { close: () => void }) {
  const { lanes, branches, branchesLoading, pullRequests, gitUserName } = useLaneStartMenuData(pin);
  const items = React.useMemo(() => startBranchItems({ branches, lanes, snapshot }), [branches, lanes, snapshot]);
  const source = startSourceBranch(start, snapshot);
  // Only a branch open in a lane here has uncommitted changes to bring.
  const holder = remoteOnly ? null : laneHoldingBranch(source, lanes);
  const isDefault = snapshot ? sameLaneStart(start, snapshot.defaults.start) : true;
  const patternPreview = branchPatternPreview(snapshot);
  const holderLabel = holder ? laneHolderLabel(holder) : null;

  const pickOn = (on: LaneStart["on"]) => {
    if (on === start.on || (on === "local" && start.on === "uncommitted")) return;
    onChange({ ...start, on });
  };

  return (
    <div className="ade-draft-start-menu">
      <LaneBranchList
        items={items}
        pullRequests={pullRequests}
        currentUserName={gitUserName}
        selectedRef={startPickerRef(start)}
        loading={branchesLoading}
        emptyLabel="No branches found in this repo."
        ariaLabel="Start from"
        onSelect={(ref) => {
          // A copy of uncommitted work belongs to one folder; a new branch drops back to its local copy.
          const on = remoteOnly ? "remote" : start.on === "uncommitted" ? "local" : start.on;
          onChange(startFromPickerRef(ref, on));
          close();
        }}
      />
      <div className="cl-pop-rule" />
      <div className="ade-draft-start-row">
        <span className="ade-draft-start-row-label">On</span>
        <div className="kit-seg cl-on ade-draft-start-on" data-case="sentence" role="radiogroup" aria-label="On">
          {(["remote", "local"] as const).map((on) => {
            const active = start.on === on || (on === "local" && start.on === "uncommitted");
            const locked = remoteOnly && on === "local";
            return (
              <button
                key={on}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={locked}
                title={locked ? "A cloud lane starts from the pushed copy." : undefined}
                onClick={() => pickOn(on)}
              >
                {LANE_START_ON_LABEL[on]}
              </button>
            );
          })}
        </div>
      </div>
      {holder && start.on !== "remote" ? (
        <label className="cl-check ade-draft-start-check">
          <input
            type="checkbox"
            checked={start.on === "uncommitted"}
            onChange={(event) => onChange({ ...start, on: event.target.checked ? "uncommitted" : "local" })}
          />
          <span className="truncate">
            Bring uncommitted changes from {holderLabel?.isLaneName ? <b>{holderLabel.text}</b> : holderLabel?.text}
          </span>
        </label>
      ) : null}
      <div className="ade-draft-start-row ade-draft-start-meta">
        <span className="ade-draft-start-pattern" title="New branches are named with the project's branch pattern.">
          {patternPreview != null ? (
            <>
              New branch <span className="ade-draft-start-mono">{patternPreview}</span>
            </>
          ) : null}
        </span>
        {isDefault ? (
          <span className="ade-draft-start-default">Project default</span>
        ) : onMakeDefault && isSavableDefaultLaneStart(start) && source ? (
          <button
            type="button"
            className="ade-draft-start-default"
            data-action="true"
            title="Start every new lane this way. Saved for this repository."
            onClick={onMakeDefault}
          >
            Make default
          </button>
        ) : (
          <span className="ade-draft-start-default">This chat only</span>
        )}
      </div>
      <div role="separator" className="cl-pop-rule" />
      <div className="ade-draft-start-foot">
        <button
          type="button"
          className="ade-draft-start-foot-btn"
          onClick={() => {
            close();
            onMoreOptions();
          }}
        >
          <SlidersHorizontal size={12} className="shrink-0" aria-hidden />
          More options…
        </button>
        <MenuSettingsFooter
          entryId="lanes-git.new-lane-start"
          label="New lane defaults…"
          pin={pin}
          variant="inline"
          className="ade-draft-start-foot-btn"
          onBeforeNavigate={close}
        />
      </div>
    </div>
  );
}
