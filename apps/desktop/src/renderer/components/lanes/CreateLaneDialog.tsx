import React from "react";
import {
  ArrowSquareIn,
  CaretDown,
  Info,
  CaretUpDown,
  CircleNotch,
  GitBranch,
  Palette,
  Sparkle,
  X,
} from "@phosphor-icons/react";
import { Banner } from "../ui/notice/Banner";
import type {
  BranchPullRequest,
  LaneBranchVarConfig,
  LaneLinearIssue,
  LaneSummary,
  LaneTemplate,
  NewLaneDefaultsSnapshot,
} from "../../../shared/types";
import {
  isSavableDefaultLaneStart,
  laneStartSentence,
  plainLaneStartBranch,
  sameLaneStart,
  type LaneStart,
} from "../../../shared/laneStart";
import { stripRemotePrefix, type LaneBranchOption } from "./laneUtils";
import { LaneDialogShell } from "./LaneDialogShell";
import { LaneColorPicker } from "./LaneColorPicker";
import { LaneEmojiPicker } from "./LaneEmojiPicker";
import { colorsInUse, laneColorName, nextAvailableColor } from "./laneColorPalette";
import { LaneBranchList, type LaneBranchListItem } from "./LaneBranchList";
import { SmartTooltip } from "../ui/SmartTooltip";
import { findBranchPullRequest, formatRelativeTime, indexPullRequestsByBranch } from "./branchPickerSearch";
import { linearIssueLaneName, resolveLinearIssueBranchName } from "../../../shared/linearIssueBranch";
import { branchExistsForLinearIssue } from "./linearIssueDisplay";
import { LinearMark } from "./linearBrand";
import { LinearIssueSelectModal } from "../app/LinearIssueSelectModal";
import { laneHoldingBranch, startSourceBranch } from "./laneStartOptions";
import { isMacPlatform, modifierKeyLabel } from "../../lib/platform";
import type { LaneMachineOption } from "./laneMachines";
import { ComposerPopover, LaneCloudSizeChip, LaneMachineChip, LaneTemplateChip, PopItem } from "./createLaneComposerChips";
import type { AdeCloudLaneChoice } from "./useAdeCloudLaneTarget";
import type { CloudTier, CloudTierId } from "../../../shared/cloudTiers";
import type { CloudUnitWords } from "../../../shared/cloudUnitWords";
import type { CloudComputerOs, CloudMacOffer } from "../../../shared/cloudMac";
import { LaneStartBranchField, LaneStartOnSwitch } from "./LaneStartPicker";
import "./createLaneComposer.css";
import { isImeComposing } from "../../lib/imeComposition";
import { BRAND } from "../../../shared/brand";
import { isInParkedSurface } from "../../lib/parkedSurface";
import { MenuSettingsFooter } from "../ui/MenuSettingsFooter";
import {
  BRANCH_VAR_TONE_BADGE,
  BRANCH_VAR_TONE_ICON,
  branchVarPlaceholder,
  branchVarTone,
} from "./branchVarDisplay";

export type CreateLaneMode = "new" | "existing";

const MODE_LABEL: Record<CreateLaneMode, string> = {
  new: "Create new branch",
  existing: "Use existing branch",
};

const MODE_HELP: Record<CreateLaneMode, string> = {
  new: "Makes a fresh branch for this lane, starting from the branch you pick.",
  existing: "The lane works directly on a branch that already exists. No new branch is made.",
};

const MODE_ICON: Record<CreateLaneMode, typeof GitBranch> = {
  new: GitBranch,
  existing: ArrowSquareIn,
};

const MODE_TOUR: Record<CreateLaneMode, string> = {
  new: "lanes.createDialog.primaryTab",
  existing: "lanes.createDialog.branchTab",
};

const MODE_ORDER: readonly CreateLaneMode[] = ["new", "existing"];

/**
 * The new lane goes to ADE Cloud, or may: what the dialog needs to show it.
 * The size takes the machine's place when the place is fixed (the "+" of a
 * draft already bound for ADE Cloud).
 */
export type CreateLaneAdeCloud = {
  /** Listed in the machine chip; null where the place can't change. */
  choice: AdeCloudLaneChoice | null;
  /** ADE Cloud is the lane's place now. */
  picked: boolean;
  /** The place is ADE Cloud and can't change: no machine row. */
  fixed: boolean;
  tiers: readonly CloudTier[];
  tierId: CloudTierId;
  onChooseTier: (tier: CloudTierId) => void;
  /** The account's words. */
  words: CloudUnitWords;
  /** The DAEX Cloud Mac offer, or null: nothing about a Mac shows. */
  macOffer: CloudMacOffer | null;
  os: CloudComputerOs;
  onChooseOs: (os: CloudComputerOs) => void;
  /** Why the lane can't start on ADE Cloud now (a fact of the account), or null. */
  problem: string | null;
};

/** One custom `{variable}` of the project's branch pattern, as the dialog shows it. */
export type CreateLaneBranchVarField = {
  name: string;
  config?: LaneBranchVarConfig;
  /** What the field holds: the person's value, or the one the config and issue give. */
  value: string;
  /** True while the value comes from the config or the issue, not the person. */
  auto: boolean;
};

/** The branch pattern's custom variables; null when the pattern has none (nothing shows). */
export type CreateLaneBranchVars = {
  fields: CreateLaneBranchVarField[];
  /** Variables with no value; the branch leaves them out (or uses the fallback). */
  missingVars: string[];
  /** Variables marked required that have no value. */
  requiredMissing: string[];
  onChange: (name: string, value: string) => void;
  /** "Auto-fill"; null when the lane's machine can't do it. */
  ai: {
    running: boolean;
    error: string | null;
    notes: string | null;
    /** No lane name or issue yet: ask what the lane is for first. */
    needsHint: boolean;
    onRun: (hint?: string) => void;
  } | null;
};

/** A branch the new computer can find: a remote branch, or a local one with a remote copy. */
function branchIsPushed(branchName: string, branches: LaneBranchOption[]): boolean {
  const branch = branches.find((candidate) => candidate.name === branchName);
  if (!branch) return true;
  if (branch.isRemote) return true;
  const plain = stripRemotePrefix(branch.name);
  return branches.some((candidate) => candidate.isRemote && stripRemotePrefix(candidate.name) === plain);
}

function defaultLaneNameForImportBranch(branchName: string, branches: LaneBranchOption[]): string {
  const branch = branches.find((candidate) => candidate.name === branchName);
  if (branch?.isRemote) return stripRemotePrefix(branch.name);
  return branchName;
}

function submitLabel(mode: CreateLaneMode, onAdeCloud: boolean): string {
  if (onAdeCloud) return `Create lane on ${BRAND.CLOUD_NAME}`;
  return mode === "existing" ? "Create lane on this branch" : "Create lane";
}

export function CreateLaneDialog({
  open,
  onOpenChange,
  createLaneName,
  setCreateLaneName,
  createBranchName,
  setCreateBranchName,
  createBranchProblem,
  createMode,
  setCreateMode,
  createStart,
  setCreateStart,
  newLaneDefaults,
  onMakeStartDefault,
  createImportBranch,
  setCreateImportBranch,
  projectRoot,
  createBranches,
  lanes,
  onSubmit,
  error,
  submitLabelOverride,
  templates,
  selectedTemplateId,
  setSelectedTemplateId,
  onNavigateToTemplates,
  onOpenLinearSettings,
  selectedColor,
  setSelectedColor,
  selectedEmoji,
  setSelectedEmoji,
  suggestedEmoji,
  onAcceptSuggestedEmoji,
  showEmojiControl = true,
  selectedLinearIssue,
  setSelectedLinearIssue,
  branchPullRequests,
  currentGitUserName,
  loadingBranches,
  machines,
  selectedMachineId,
  onSelectMachine,
  onConnectMachine,
  machineRequired = false,
  adeCloud = null,
  branchVars = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  createLaneName: string;
  setCreateLaneName: (v: string) => void;
  /** New branch: its name. Follows the lane name (or the issue) until the user edits it. */
  createBranchName: string;
  setCreateBranchName: (v: string) => void;
  /** Why the branch name can't be used, from the lane's machine; null when fine. */
  createBranchProblem?: string | null;
  createMode: CreateLaneMode;
  setCreateMode: (v: CreateLaneMode) => void;
  /** New branch: where it starts and what it brings. */
  createStart: LaneStart;
  setCreateStart: (start: LaneStart) => void;
  /** The project's saved new-lane defaults on the lane's machine; null while loading. */
  newLaneDefaults: NewLaneDefaultsSnapshot | null;
  /** Save the current start as the project's default (every new lane, auto-create included). */
  onMakeStartDefault?: () => void;
  createImportBranch: string;
  setCreateImportBranch: (v: string) => void;
  /** Project scope for shared Linear issue browser cache/filter persistence. */
  projectRoot?: string | null;
  createBranches: LaneBranchOption[];
  lanes: LaneSummary[];
  onSubmit: () => void;
  error?: string | null;
  /** Overrides the primary CTA label (e.g. "Use this setup" when configuring a draft). */
  submitLabelOverride?: string | null;
  templates: LaneTemplate[];
  selectedTemplateId: string;
  setSelectedTemplateId: (id: string) => void;
  onNavigateToTemplates?: () => void;
  onOpenLinearSettings?: () => void;
  selectedColor: string | null;
  setSelectedColor: (c: string | null) => void;
  selectedEmoji: string | null;
  setSelectedEmoji: (emoji: string | null) => void;
  suggestedEmoji?: string | null;
  onAcceptSuggestedEmoji?: () => void;
  showEmojiControl?: boolean;
  selectedLinearIssue: LaneLinearIssue | null;
  setSelectedLinearIssue: (issue: LaneLinearIssue | null) => void;
  /** Open PRs in the project's GitHub repo, keyed by head branch. */
  branchPullRequests?: BranchPullRequest[];
  /** Local git user.name — used by the picker to resolve `mine` / `author:me`. */
  currentGitUserName?: string;
  loadingBranches?: boolean;
  /**
   * Connected machines a lane can be created on. A lane owns its machine, so
   * this is the only place one is picked. Rendered only when there is more than
   * one machine to choose from; a single-machine setup shows no selector.
   */
  machines?: LaneMachineOption[];
  /** "" (or omitted) while no machine is chosen. Never defaulted here. */
  selectedMachineId?: string;
  onSelectMachine?: (machineId: string) => void;
  onConnectMachine?: () => void;
  /**
   * The lane is really created, so the machine must be chosen before submit.
   * The host pre-selects the only eligible machine; otherwise the user picks.
   */
  machineRequired?: boolean;
  /** ADE Cloud as the lane's place (picked, or fixed by the draft); null without access. */
  adeCloud?: CreateLaneAdeCloud | null;
  /** The branch pattern's custom variables; null (the usual case) shows nothing extra. */
  branchVars?: CreateLaneBranchVars | null;
}) {
  const usedColors = React.useMemo(() => colorsInUse(lanes), [lanes]);
  const usedColorOwners = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const candidate of lanes) {
      if (candidate.archivedAt || !candidate.color) continue;
      map.set(candidate.color.toLowerCase(), candidate.name);
    }
    return map;
  }, [lanes]);

  // One machine and no ADE Cloud: no selector, no extra chrome. A place fixed
  // to ADE Cloud shows its size instead.
  const machineOptions = machines ?? [];
  const onAdeCloud = adeCloud?.picked === true;
  const cloudChoice = adeCloud?.fixed ? null : adeCloud?.choice ?? null;
  const showMachineSelector = !adeCloud?.fixed
    && (machineOptions.length > 1 || (machineOptions.length > 0 && cloudChoice != null))
    && !!onSelectMachine;

  const [issuePickerOpen, setIssuePickerOpen] = React.useState(false);
  const importBranchAutoNameRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setIssuePickerOpen(false);
      importBranchAutoNameRef.current = null;
    }
  }, [open]);

  React.useEffect(() => {
    if (selectedLinearIssue && createMode === "existing") {
      setCreateMode("new");
      setCreateImportBranch("");
    }
  }, [createMode, selectedLinearIssue, setCreateImportBranch, setCreateMode]);

  const handleSetCreateLaneName = React.useCallback((value: string) => {
    importBranchAutoNameRef.current = null;
    setCreateLaneName(value);
  }, [setCreateLaneName]);

  const handleSelectImportBranch = React.useCallback((branchName: string) => {
    setCreateImportBranch(branchName);

    const nextName = defaultLaneNameForImportBranch(branchName, createBranches);
    const previousAutoName = importBranchAutoNameRef.current;
    const trimmedCurrentName = createLaneName.trim();
    if (!trimmedCurrentName || (previousAutoName && trimmedCurrentName === previousAutoName)) {
      importBranchAutoNameRef.current = nextName;
      setCreateLaneName(nextName);
      return;
    }

    importBranchAutoNameRef.current = null;
  }, [createBranches, createLaneName, setCreateImportBranch, setCreateLaneName]);

  React.useEffect(() => {
    if (!selectedLinearIssue) return;
    const previousAutoName = importBranchAutoNameRef.current;
    if (previousAutoName && createLaneName.trim() === previousAutoName) {
      setCreateLaneName(linearIssueLaneName(selectedLinearIssue));
    }
    importBranchAutoNameRef.current = null;
  }, [createLaneName, selectedLinearIssue, setCreateLaneName]);

  const prByBranch = React.useMemo(() => indexPullRequestsByBranch(branchPullRequests), [branchPullRequests]);

  const selectedBranchMeta = React.useMemo<{
    branch: LaneBranchOption | null;
    pr: BranchPullRequest | null;
  }>(() => {
    const branch = createBranches.find((b) => b.name === createImportBranch) ?? null;
    if (!branch) return { branch: null, pr: null };
    return { branch, pr: findBranchPullRequest(prByBranch, branch) };
  }, [createBranches, createImportBranch, prByBranch]);

  // New branch: where it starts.
  const startSource = startSourceBranch(createStart, newLaneDefaults);
  // The folder whose uncommitted changes "Local + uncommitted" copies.
  const startHolder = laneHoldingBranch(startSource, lanes);
  const startMissing = createStart.from === "primary" && newLaneDefaults !== null && !newLaneDefaults.primaryBranch;
  // A named branch must be picked. Default and Primary are the brain's to
  // resolve, so an unread (or failed) defaults read does not block them.
  const startBranchMissing = createStart.from === "branch" ? !startSource : newLaneDefaults !== null && !startSource;
  const uncommittedBlocked = !startHolder;
  // The copy is offered only for a branch open in a lane; a new source without
  // one drops back to its local copy instead of leaving a hidden choice set.
  // A lane on ADE Cloud starts from the pushed copy: uncommitted changes stay here.
  React.useEffect(() => {
    if (createMode !== "new" || createStart.on !== "uncommitted") return;
    if (onAdeCloud || (uncommittedBlocked && lanes.length > 0)) {
      setCreateStart({ ...createStart, on: "local" });
    }
  }, [createMode, createStart, lanes.length, onAdeCloud, setCreateStart, uncommittedBlocked]);
  const startIsDefault = newLaneDefaults ? sameLaneStart(createStart, newLaneDefaults.defaults.start) : false;

  // Existing branch: a branch already open in a lane here is that lane. A
  // new ADE Cloud computer checks out its own copy, so a lane here holds nothing.
  const importHolder = createMode === "existing" && createImportBranch && !onAdeCloud
    ? laneHoldingBranch(plainLaneStartBranch(createImportBranch), lanes)
    : null;

  let branchPickerPlaceholder: string;
  if (loadingBranches) branchPickerPlaceholder = "Loading branches…";
  else if (createBranches.length === 0) branchPickerPlaceholder = "No branches found";
  else branchPickerPlaceholder = "Pick a branch…";

  // A pattern with custom variables names the branch even with an issue
  // attached; the lane's machine makes that name unique.
  const patternNamesIssueBranch = Boolean(branchVars?.fields.length);
  const selectedLinearBranchName = selectedLinearIssue
    ? (patternNamesIssueBranch ? createBranchName : resolveLinearIssueBranchName(selectedLinearIssue))
    : "";
  const selectedLinearBranchConflict = selectedLinearIssue && !patternNamesIssueBranch
    ? branchExistsForLinearIssue(selectedLinearBranchName, createBranches)
    : false;
  React.useEffect(() => {
    if (open && selectedColor === null) setSelectedColor(nextAvailableColor(lanes));
  }, [open, lanes, selectedColor, setSelectedColor]);

  // An existing branch the new computer can't fetch: it was never pushed.
  const cloudBranchUnpushed = onAdeCloud && createMode === "existing" && Boolean(createImportBranch)
    && !branchIsPushed(createImportBranch, createBranches);
  const cloudProblem = onAdeCloud ? adeCloud?.problem ?? null : null;
  const machineMissing = Boolean(machineRequired) && !selectedMachineId && !onAdeCloud;
  const machineHint = !machineMissing
    ? null
    : showMachineSelector
      ? "Choose the machine this lane will live on."
      : "No connected machine has this repository open.";
  // The computer the lane starts on, named next to the create button.
  const startsOnName = !onAdeCloud && selectedMachineId
    ? machineOptions.find((option) => option.id === selectedMachineId)?.name ?? null
    : null;
  const isSubmitDisabled = machineMissing
    || Boolean(cloudProblem)
    || cloudBranchUnpushed
    || !createLaneName.trim()
    || (createMode === "new" && (startBranchMissing || startMissing || (createStart.on === "uncommitted" && uncommittedBlocked) || Boolean(createBranchProblem)))
    || (createMode === "existing" && (!createImportBranch || Boolean(importHolder)))
    || selectedLinearBranchConflict;

  // One popover open at a time: a chip's name, or `var:<name>` for a variable's values.
  const [openChip, setOpenChip] = React.useState<string | null>(null);
  // The open branch picker's search text. Kept here, outside the dialog's
  // body (dropped while its page is parked), so a project switch keeps it;
  // it lives as long as its popover, as before.
  const [pickerQuery, setPickerQuery] = React.useState("");
  const chipProps = (chip: string) => ({
    open: openChip === chip,
    mode: createMode,
    onOpenChange: (next: boolean) => {
      setOpenChip(next ? chip : null);
      setPickerQuery("");
    },
  });
  React.useEffect(() => {
    if (!open) {
      setOpenChip(null);
      setPickerQuery("");
    }
  }, [open]);

  const submit = React.useCallback(() => {
    if (!isSubmitDisabled) onSubmit();
  }, [isSubmitDisabled, onSubmit]);

  const chooseMode = (mode: CreateLaneMode) => setCreateMode(mode);

  // Existing branches: the checked-out one first, then most recently touched.
  const importListItems = React.useMemo<LaneBranchListItem[]>(() => {
    const time = (branch: LaneBranchOption) => (branch.lastCommitDate ? Date.parse(branch.lastCommitDate) || 0 : 0);
    return [...createBranches]
      .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || time(b) - time(a))
      .map((branch) => ({ ref: branch.name, branch }));
  }, [createBranches]);

  const ModeIcon = MODE_ICON[createMode];

  return (
    <>
    <LaneDialogShell
      open={open && !issuePickerOpen}
      onOpenChange={onOpenChange}
      title="New lane"
      width="min(580px, calc(100vw - 24px))"
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        // The shown page's control: kept Lanes pages of other projects stay
        // mounted with the same controls, parked.
        const target = [...document.querySelectorAll<HTMLElement>(
          '[data-tour="lanes.laneTab"], [data-tour="lanes.newLane"]',
        )].find((candidate) => !isInParkedSurface(candidate));
        target?.focus?.();
      }}
      footer={(
        <div className="flex w-full flex-col gap-3">
          {error ? (
            <Banner model={{ id: "create-lane-error", tone: "error", title: error }} layout="inline" />
          ) : null}
          <div className="cl-foot">
            {cloudProblem ? (
              <span className="cl-foot-hint" data-tone="warn" data-testid="create-lane-cloud-hint" title={cloudProblem}>
                {cloudProblem}
              </span>
            ) : machineHint ? (
              <span className="cl-foot-hint" data-tone="warn" data-testid="create-lane-machine-hint" title={machineHint}>
                {showMachineSelector ? "Pick a machine first" : "No machine has this repo open"}
              </span>
            ) : (
              <span className="cl-foot-hint">
                {startsOnName ? (
                  <span className="cl-foot-starts-on" data-testid="create-lane-starts-on" title={`The lane starts on ${startsOnName}`}>
                    Starts on {startsOnName}&nbsp;·&nbsp;
                  </span>
                ) : null}
                <kbd>{isMacPlatform() ? "⌘" : modifierKeyLabel}</kbd><kbd>↵</kbd>&nbsp;to create
              </span>
            )}
            <div className="cl-foot-actions">
              <button
                type="button"
                className="kit-btn kit-btn-ghost"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cl-create"
                data-tour="lanes.createDialog.create"
                disabled={isSubmitDisabled}
                onClick={submit}
              >
                {submitLabelOverride ?? submitLabel(createMode, onAdeCloud)}
              </button>
            </div>
          </div>
        </div>
      )}
    >
      <div
        className="cl-composer"
        data-mode={createMode}
        data-tour="lanes.createDialog"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
        }}
      >
        {/* Emoji slot and lane colour control sit inside the name field. */}
        <div
          className="cl-name"
          data-colored={selectedColor ? "true" : undefined}
          style={selectedColor ? ({ "--cl-lane": selectedColor } as React.CSSProperties) : undefined}
        >
          {showEmojiControl && !onAdeCloud ? (
            <LaneEmojiPicker
              value={selectedEmoji}
              onChange={setSelectedEmoji}
              label="Lane emoji"
              trigger={(
                <button
                  type="button"
                  className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-base transition hover:bg-fg/[0.08] focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent disabled:opacity-45 ${suggestedEmoji && !selectedEmoji ? "text-fg/40" : "text-fg"}`}
                  aria-label={selectedEmoji ? `Change lane emoji, current ${selectedEmoji}` : suggestedEmoji ? `Accept Jev's suggested emoji ${suggestedEmoji} and open picker` : "Choose lane emoji"}
                  title={suggestedEmoji && !selectedEmoji ? "Suggested by Jev · click to accept and choose" : "Choose lane emoji"}
                  onClick={() => {
                    if (suggestedEmoji && !selectedEmoji) onAcceptSuggestedEmoji?.();
                  }}
                >
                  {selectedEmoji || suggestedEmoji || <span className="text-sm text-muted-fg">＋</span>}
                </button>
              )}
            />
          ) : null}
          <input
            value={createLaneName}
            onChange={(e) => handleSetCreateLaneName(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Tab" && suggestedEmoji && !selectedEmoji) {
                event.preventDefault();
                onAcceptSuggestedEmoji?.();
                return;
              }
              if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !isImeComposing(event)) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder="Name this lane"
            aria-label="Lane name"
            spellCheck={false}
            autoFocus
            data-tour="lanes.createDialog.name"
          />
          <ComposerPopover
            {...chipProps("color")}
            fit="content"
            trigger={(
              <button
                type="button"
                className="cl-dot"
                aria-label={selectedColor ? `Lane colour: ${laneColorName(selectedColor) ?? selectedColor}` : "Lane colour: none"}
                title="Lane colour"
              >
                {selectedColor
                  ? <i style={{ background: selectedColor }} />
                  : <Palette size={15} className="text-muted-fg" />}
              </button>
            )}
          >
            <div className="cl-colors">
              <LaneColorPicker
                value={selectedColor}
                onChange={(color) => {
                  setSelectedColor(color);
                  setOpenChip(null);
                }}
                usedColors={usedColors}
                usedColorOwners={usedColorOwners}
              />
            </div>
          </ComposerPopover>
        </div>

        {/* How the lane starts */}
        <div className="cl-modes" role="radiogroup" aria-label="Start from" data-tour="lanes.createDialog.tabs">
          {MODE_ORDER.map((mode) => {
            const Icon = MODE_ICON[mode];
            const blockedByIssue = Boolean(selectedLinearIssue && mode === "existing");
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                className="cl-mode"
                data-mode={mode}
                aria-checked={createMode === mode}
                disabled={blockedByIssue}
                title={blockedByIssue ? "Detach the Linear issue before using an existing branch." : undefined}
                data-tour={MODE_TOUR[mode]}
                onClick={() => chooseMode(mode)}
              >
                <Icon size={14} weight="bold" />
                {MODE_LABEL[mode]}
                <SmartTooltip content={{ label: MODE_LABEL[mode], description: MODE_HELP[mode] }} forceEnabled side="bottom">
                  <span className="cl-mode-info" aria-label={MODE_HELP[mode]}>
                    <Info size={12} weight="bold" />
                  </span>
                </SmartTooltip>
              </button>
            );
          })}
        </div>

        <div className="cl-rows">
          {/* New branch: its name (with the pattern's variables), and where it starts */}
          {createMode === "new" ? (
            <>
              <span className="cl-label">Branch</span>
              <div className="cl-cell">
                <label className="cl-field cl-branch" data-tone={createBranchProblem ? "warn" : undefined}>
                  <span className="cl-tile" data-tone="mode"><GitBranch size={13} weight="bold" /></span>
                  <input
                    value={createBranchName}
                    onChange={(event) => setCreateBranchName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !isImeComposing(event)) {
                        event.preventDefault();
                        submit();
                      }
                    }}
                    placeholder="Named after the lane"
                    aria-label="Branch name"
                    aria-invalid={createBranchProblem ? true : undefined}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    data-tour="lanes.createDialog.branchName"
                  />
                </label>
                {branchVars && branchVars.fields.length > 0 ? (
                  <div className="cl-vars" role="group" aria-label="Branch variables">
                    {branchVars.fields.map((field) => (
                      <BranchVarToken
                        key={field.name}
                        field={field}
                        required={branchVars.requiredMissing.includes(field.name)}
                        onChange={branchVars.onChange}
                        popover={chipProps(`var:${field.name}`)}
                        onPicked={() => setOpenChip(null)}
                      />
                    ))}
                    {branchVars.ai ? (
                      <AutoFillButton
                        ai={branchVars.ai}
                        popover={chipProps("ai")}
                        onDone={() => setOpenChip(null)}
                      />
                    ) : null}
                  </div>
                ) : null}
                <div className="cl-hint-row">
                  {createBranchProblem ? (
                    <span className="cl-hint" data-tone="warn">{createBranchProblem}</span>
                  ) : branchVars && branchVars.fields.length > 0 ? (
                    <span
                      className="cl-hint"
                      data-tone={branchVars.ai?.error || branchVars.requiredMissing.length ? "warn" : undefined}
                      aria-live="polite"
                    >
                      {branchVarsHint(branchVars)}
                    </span>
                  ) : <span />}
                  <MenuSettingsFooter
                    variant="inline"
                    entryId="lanes-git.new-lane-branch-pattern"
                    label="Change naming pattern…"
                    onBeforeNavigate={() => onOpenChange(false)}
                    className="cl-pattern-link"
                  />
                </div>
              </div>

              <span className="cl-label">Start from</span>
              <div className="cl-cell">
                <div className="cl-start">
                  <LaneStartBranchField
                    {...chipProps("source")}
                    start={createStart}
                    onChange={setCreateStart}
                    snapshot={newLaneDefaults}
                    branches={createBranches}
                    lanes={lanes}
                    pullRequests={branchPullRequests}
                    currentUserName={currentGitUserName}
                    loading={loadingBranches}
                    query={pickerQuery}
                    onQueryChange={setPickerQuery}
                  />
                  <LaneStartOnSwitch start={createStart} onChange={setCreateStart} />
                </div>
                <div className="cl-hint-row">
                  <span className="cl-hint" data-tone={createStart.on === "uncommitted" && uncommittedBlocked ? "warn" : undefined}>
                    {createStart.on === "uncommitted" && uncommittedBlocked
                      ? `${startSource || "This branch"} isn't open in any lane, so there are no uncommitted changes to copy.`
                      : startSource ? laneStartSentence(createStart, startSource) : null}
                  </span>
                  {newLaneDefaults && startIsDefault ? (
                    <span className="cl-default" title="New lane and daex lanes create start this way too. Change it in Settings › Lanes › New lanes.">
                      Project default
                    </span>
                  ) : newLaneDefaults && onMakeStartDefault && startSource && isSavableDefaultLaneStart(createStart) ? (
                    <button
                      type="button"
                      className="cl-default"
                      data-action="true"
                      title="Start every new lane this way, including New lane. Saved to your account for this repository."
                      onClick={onMakeStartDefault}
                    >
                      Make default
                    </button>
                  ) : null}
                </div>
                {startHolder && !onAdeCloud ? (
                  // Only a branch open in a lane has uncommitted changes to bring;
                  // a new ADE Cloud computer starts from the pushed copy.
                  <label className="cl-check">
                    <input
                      type="checkbox"
                      checked={createStart.on === "uncommitted"}
                      onChange={(event) => setCreateStart({ ...createStart, on: event.target.checked ? "uncommitted" : "local" })}
                    />
                    <span>
                      Bring my uncommitted changes from {startHolder.laneType === "primary" ? "the main checkout" : <b>{startHolder.name}</b>}
                    </span>
                  </label>
                ) : null}
              </div>
            </>
          ) : null}

          {/* Existing branch: the lane works on that branch itself */}
          {createMode === "existing" ? (
            <>
              <span className="cl-label">Branch</span>
              <div className="cl-cell">
                <ComposerPopover
                  {...chipProps("source")}
                  trigger={(
                    <button
                      type="button"
                      className="cl-field"
                      disabled={loadingBranches && createBranches.length === 0}
                      data-empty={selectedBranchMeta.branch ? undefined : "true"}
                      aria-label="Existing branch"
                      data-tone={importHolder ? "warn" : undefined}
                      data-tour="lanes.createDialog.branchPickerOpen"
                    >
                      <span className="cl-tile" data-tone="mode"><ModeIcon size={13} weight="bold" /></span>
                      <span className="cl-field-text">{selectedBranchMeta.branch?.name ?? branchPickerPlaceholder}</span>
                      {selectedBranchMeta.pr ? <span className="cl-tag" data-tone="ok">#{selectedBranchMeta.pr.prNumber}</span> : null}
                      {selectedBranchMeta.branch ? (
                        <span className="cl-field-meta">
                          {[selectedBranchMeta.branch.isRemote ? "Remote" : "Local", formatRelativeTime(selectedBranchMeta.branch.lastCommitDate)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      ) : null}
                      <CaretUpDown size={12} className="cl-field-caret" />
                    </button>
                  )}
                >
                  <LaneBranchList
                    items={importListItems}
                    pullRequests={branchPullRequests}
                    currentUserName={currentGitUserName}
                    selectedRef={createImportBranch}
                    loading={loadingBranches}
                    emptyLabel="No branches found in this repo."
                    ariaLabel="Existing branch"
                    query={pickerQuery}
                    onQueryChange={setPickerQuery}
                    onSelect={(ref) => {
                      handleSelectImportBranch(ref);
                      setOpenChip(null);
                      setPickerQuery("");
                    }}
                  />
                </ComposerPopover>
                {cloudBranchUnpushed ? (
                  <span className="cl-hint" data-tone="warn">
                    <b>{plainLaneStartBranch(createImportBranch)}</b> is only on this computer. Push it first: the new {BRAND.CLOUD_NAME} computer gets the branch from GitHub.
                  </span>
                ) : importHolder ? (
                  <span className="cl-hint" data-tone="warn">
                    <b>{createImportBranch}</b> is already open in {importHolder.laneType === "primary" ? "the main checkout" : <b>{importHolder.name}</b>}.
                    {" "}A branch can only be open in one lane at a time.
                  </span>
                ) : createImportBranch ? (
                  <span className="cl-hint">
                    This lane will use the existing branch <b>{plainLaneStartBranch(createImportBranch)}</b>. No new branch is made.
                  </span>
                ) : (
                  <span className="cl-hint">This lane will use the branch you pick. No new branch is made.</span>
                )}
              </div>
            </>
          ) : null}

          {/* ADE Cloud: the size of the lane's new computer */}
          {onAdeCloud && adeCloud ? (
            <>
              <span className="cl-label">{adeCloud.macOffer ? "Computer" : "Size"}</span>
              <div className="cl-cell">
                <LaneCloudSizeChip
                  popover={chipProps("size")}
                  tiers={adeCloud.tiers}
                  tierId={adeCloud.tierId}
                  onChoose={adeCloud.onChooseTier}
                  words={adeCloud.words}
                  macOffer={adeCloud.macOffer}
                  os={adeCloud.os}
                  onChooseOs={adeCloud.onChooseOs}
                />
                <span className="cl-hint">
                  {adeCloud.fixed
                    ? `The lane gets its own ${BRAND.CLOUD_NAME} computer when you send.`
                    : `The lane gets its own ${BRAND.CLOUD_NAME} computer. It starts from the pushed copy of its branch.`}
                </span>
              </div>
            </>
          ) : null}
        </div>

        {/* Extras: attach a Linear issue, use a template, and the machine when there is more than one */}
        <div className="cl-extras">
          {selectedLinearIssue ? (
            <div className="cl-extra" data-set="true" data-wide="true" title={selectedLinearIssue.title}>
              <span className="cl-tile" data-tone="linear"><LinearMark size={12} /></span>
              <button
                type="button"
                className="cl-extra-text"
                onClick={() => setIssuePickerOpen(true)}
                aria-label="Change Linear issue"
              >
                <span className="cl-extra-title">
                  <span className="cl-extra-id">{selectedLinearIssue.identifier}</span>&nbsp; {selectedLinearIssue.title}
                </span>
                <span className="cl-extra-sub" style={selectedLinearBranchConflict ? { color: "var(--kit-warn)" } : undefined}>
                  {selectedLinearBranchConflict
                    ? `Branch ${selectedLinearBranchName} already exists`
                    : `Branch ${selectedLinearBranchName}`}
                </span>
              </button>
              <button
                type="button"
                className="cl-x"
                onClick={() => setSelectedLinearIssue(null)}
                aria-label="Detach Linear issue"
                title="Detach Linear issue"
              >
                <X size={11} weight="bold" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="cl-extra"
              onClick={() => setIssuePickerOpen(true)}
              title="Names the branch after the issue and links the lane to it"
            >
              <span className="cl-tile" data-tone="linear"><LinearMark size={12} /></span>
              <span className="cl-extra-text">
                <span className="cl-extra-title">Attach Linear issue</span>
              </span>
            </button>
          )}

          {templates.length > 0 || onNavigateToTemplates ? (
            <LaneTemplateChip
              popover={chipProps("template")}
              templates={templates}
              selectedTemplateId={selectedTemplateId}
              onSelectTemplate={setSelectedTemplateId}
              onManageTemplates={onNavigateToTemplates
                ? () => {
                  onOpenChange(false);
                  onNavigateToTemplates();
                }
                : undefined}
            />
          ) : null}

          {showMachineSelector && onSelectMachine ? (
            <LaneMachineChip
              popover={chipProps("machine")}
              machines={machineOptions}
              selectedMachineId={selectedMachineId ?? ""}
              onSelectMachine={onSelectMachine}
              onConnectMachine={onConnectMachine}
              adeCloud={cloudChoice}
            />
          ) : null}
        </div>

      </div>
    </LaneDialogShell>
    <LinearIssueSelectModal
      open={issuePickerOpen}
      ariaLabel="Attach Linear issue"
      projectRoot={projectRoot}
      selectedIssue={selectedLinearIssue}
      actionLabel="Attach issue"
      actionBusyLabel="Attaching issue"
      onOpenChange={setIssuePickerOpen}
      onSelectIssue={setSelectedLinearIssue}
      onOpenLinearSettings={onOpenLinearSettings}
    />
    </>
  );
}

/** One line under the variables: Auto-fill's note or failure, else what is still empty. */
function branchVarsHint(branchVars: CreateLaneBranchVars): string | null {
  if (branchVars.ai?.error) return branchVars.ai.error;
  if (branchVars.ai?.running) return "Auto-filling…";
  if (branchVars.requiredMissing.length) {
    return `${branchVars.requiredMissing.map((name) => `{${name}}`).join(", ")} ${branchVars.requiredMissing.length === 1 ? "is" : "are"} required.`;
  }
  if (branchVars.ai?.notes) return branchVars.ai.notes;
  if (branchVars.missingVars.length) {
    const names = branchVars.missingVars.map((name) => `{${name}}`).join(", ");
    return `${names} ${branchVars.missingVars.length === 1 ? "has" : "have"} no value yet.`;
  }
  return null;
}

/**
 * One `{variable}` as a token in its source's tint: a list of allowed values
 * opens as a one-click menu; any other value is typed in place, and the token
 * grows with it.
 */
function BranchVarToken({
  field,
  required,
  onChange,
  popover,
  onPicked,
}: {
  field: CreateLaneBranchVarField;
  required: boolean;
  onChange: (name: string, value: string) => void;
  popover: { open: boolean; mode: CreateLaneMode; onOpenChange: (next: boolean) => void };
  onPicked: () => void;
}) {
  const allowed = field.config?.allowedValues ?? [];
  const tone = branchVarTone(field.config);
  const Icon = BRANCH_VAR_TONE_ICON[tone];
  const label = `{${field.name}}`;
  const title = `${label} · ${BRANCH_VAR_TONE_BADGE[tone]} · ${branchVarPlaceholder(field.config)}`;
  if (allowed.length > 0) {
    const current = allowed.find((value) => value.toLowerCase() === field.value.toLowerCase()) ?? "";
    const pick = (value: string) => {
      onChange(field.name, value);
      onPicked();
    };
    return (
      <ComposerPopover
        {...popover}
        fit="content"
        restoreFocus
        trigger={(
          <button
            type="button"
            className="cl-var"
            data-bv-tone={tone}
            data-auto={field.auto ? "true" : undefined}
            data-tone={required ? "warn" : undefined}
            aria-label={`${label}: ${current || "none"}`}
            title={title}
          >
            <Icon size={11} weight="fill" aria-hidden />
            {current || <span className="cl-var-empty">{field.name}</span>}
            <CaretDown size={9} weight="bold" className="cl-var-caret" aria-hidden />
          </button>
        )}
      >
        <div role="radiogroup" aria-label={label}>
          {allowed.map((value) => (
            <PopItem key={value} radio title={<span className="font-mono">{value}</span>} selected={value === current} onSelect={() => pick(value)} />
          ))}
          {current ? (
            <>
              <div className="cl-pop-rule" />
              <PopItem title="None" muted onSelect={() => pick("")} />
            </>
          ) : null}
        </div>
      </ComposerPopover>
    );
  }
  return (
    <label
      className="cl-var"
      data-bv-tone={tone}
      data-auto={field.auto ? "true" : undefined}
      data-tone={required ? "warn" : undefined}
      title={title}
    >
      <Icon size={11} weight="fill" aria-hidden />
      <input
        value={field.value}
        onChange={(event) => onChange(field.name, event.target.value)}
        placeholder={field.name}
        aria-label={label}
        size={Math.max(3, (field.value || field.name).length)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        maxLength={80}
      />
    </label>
  );
}

/**
 * "Auto-fill": runs at once from the lane name or issue; with neither yet,
 * it first asks in one line what the lane is for.
 */
function AutoFillButton({
  ai,
  popover,
  onDone,
}: {
  ai: NonNullable<CreateLaneBranchVars["ai"]>;
  popover: { open: boolean; mode: CreateLaneMode; onOpenChange: (next: boolean) => void };
  onDone: () => void;
}) {
  const [hint, setHint] = React.useState("");
  const run = (text?: string) => {
    onDone();
    ai.onRun(text);
  };
  return (
    <ComposerPopover
      open={popover.open}
      mode={popover.mode}
      fit="content"
      onOpenChange={(next) => {
        if (next && ai.running) return;
        if (next && !ai.needsHint) {
          run();
          return;
        }
        popover.onOpenChange(next);
      }}
      trigger={(
        <button
          type="button"
          className="cl-ai"
          aria-busy={ai.running || undefined}
          disabled={ai.running}
          title="Fill the variables from the lane name, the issue and each variable's instruction"
        >
          {ai.running
            ? <CircleNotch size={11} weight="bold" className="cl-ai-spin" />
            : <Sparkle size={11} weight="fill" />}
          {ai.running ? "Filling…" : "Auto-fill"}
        </button>
      )}
    >
      <form
        className="cl-ai-ask"
        onSubmit={(event) => {
          event.preventDefault();
          if (hint.trim()) run(hint);
        }}
      >
        <input
          className="kit-input"
          data-size="sm"
          value={hint}
          onChange={(event) => setHint(event.target.value)}
          placeholder="What is this lane for?"
          aria-label="What is this lane for?"
          autoFocus
          spellCheck
        />
        <button type="submit" className="kit-btn kit-btn-primary" data-size="sm" disabled={!hint.trim()}>
          Fill
        </button>
      </form>
    </ComposerPopover>
  );
}
