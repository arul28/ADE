import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CaretUpDown, Desktop, GitBranch, Plus, UserCircle } from "@phosphor-icons/react";
import { useSettingsMachineScope } from "./SettingsMachineScope";
import { ModernRow, ModernRows, ModernSection, SavedFlash, SettingsTextField, useSavedFlash } from "./primitives";
import { selectActiveProjectRoot, useAppStore } from "../../state/appStore";
import { saveComputerBranchNames, saveNewLaneDefaults, useNewLaneDefaultsState } from "../../lib/newLaneDefaultsCache";
import { Banner } from "../ui/notice";
import { laneStartSentence, sameLaneStart, type LaneStart } from "../../../shared/laneStart";
import {
  DEFAULT_LANE_BRANCH_PATTERN,
  LEGACY_LANE_BRANCH_PATTERN,
  extractCustomBranchVars,
  laneBranchPatternProblem,
  normalizeLaneBranchFallback,
  renderLaneBranchPrefix,
} from "../../../shared/laneBranchName";
import type {
  LaneBranchFallbackConfig,
  LaneBranchNaming,
  LaneBranchVarConfig,
  NewLaneDefaultsPatch,
  NewLaneDefaultsSnapshot,
  NewLaneSettingsScope,
} from "../../../shared/types";
import { SAMPLE_LANE_NAME, sampleBranchForPattern, sampleBranchPieces } from "../lanes/branchVarDisplay";
import { useBranchVarsAutosave } from "./useBranchVarsAutosave";
import { BranchPreviewBar, BranchVarsEditor } from "./BranchVarsEditor";
import { AddComputerException, ExceptionPlace, RemoveException, exceptionComputerId } from "./settingExceptions";
import { useIntegrationScopes } from "./integrations/useIntegrationScopes";
import { startSourceBranch } from "../lanes/laneStartOptions";
import { LaneStartBranchField, LaneStartOnSwitch } from "../lanes/LaneStartPicker";
import { ComposerPopover, PopItem } from "../lanes/createLaneComposerChips";
import { useLaneStartMenuData } from "../lanes/useLaneStartMenuData";
import { captureLaneSetupAnalytics } from "../../lib/laneSetupAnalytics";
import "./machineSettings.css";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/** Which kind of pattern a project chose, for analytics: never its text. */
function patternKind(pattern: string): "pattern_daex" | "pattern_ade" | "pattern_user" | "pattern_none" | "pattern_custom" {
  if (pattern === DEFAULT_LANE_BRANCH_PATTERN) return "pattern_daex";
  if (pattern === LEGACY_LANE_BRANCH_PATTERN) return "pattern_ade";
  if (pattern === "{user}/{slug}") return "pattern_user";
  if (pattern === "{slug}") return "pattern_none";
  return "pattern_custom";
}

/** The patterns most projects want; anything else is "Custom". `{user}` needs a git user name to show. */
function patternPresets(user: string | null): Array<{ value: string; label: string }> {
  return [
    { value: DEFAULT_LANE_BRANCH_PATTERN, label: "daex/ prefix" },
    // The default before the rename: projects that saved it keep it.
    { value: LEGACY_LANE_BRANCH_PATTERN, label: "ade/ prefix" },
    ...(user ? [{ value: "{user}/{slug}", label: "Your name" }] : []),
    { value: "{slug}", label: "No prefix" },
  ];
}

/** The branch a pattern gives `SAMPLE_LANE_NAME`, or null when the pattern can't be used. */
function examplePatternBranch(
  pattern: string,
  user: string | null,
  vars?: Record<string, LaneBranchVarConfig> | null,
): string | null {
  return laneBranchPatternProblem(pattern) ? null : sampleBranchForPattern({ pattern, user, vars });
}

/**
 * The quick "+ {name}" chips beside a custom pattern. Each goes in front of
 * `{slug}` with its separator, and starts with the config most teams want.
 */
const INSERTABLE_BRANCH_VARS: ReadonlyArray<{ name: string; separator: string; config?: LaneBranchVarConfig }> = [
  { name: "type", separator: "/", config: { source: "agent", allowedValues: ["feat", "fix", "chore", "docs", "test"] } },
  { name: "version", separator: "_" },
  { name: "issue", separator: "_", config: { source: "issue", issueField: "identifier" } },
  { name: "user", separator: "/" },
];

/** The pattern with `{name}` in front of `{slug}` (or at the end when there is none). */
function insertBranchVar(pattern: string, name: string, separator: string): string {
  const token = `{${name}}`;
  const at = pattern.indexOf("{slug}");
  return at < 0 ? `${pattern}${separator}${token}` : `${pattern.slice(0, at)}${token}${separator}${pattern.slice(at)}`;
}

/**
 * Settings → Lanes → New lanes: where every new lane starts, and what its
 * branch is called.
 *
 * Used everywhere a lane is made without a pick of its own: Auto-create lane,
 * `ade lanes create`, the phone, and the New lane dialog's first selection.
 * Saved to the account for this repository, so every computer that opens it
 * agrees (a project without a remote keeps it on this computer, and the chip
 * says so).
 */
export function NewLaneSettingsSection() {
  const { pin } = useSettingsMachineScope();
  const projectRoot = useAppStore(selectActiveProjectRoot);
  const { snapshot, failed, retry } = useNewLaneDefaultsState({ projectRoot, pin, revalidate: true });
  const { state: saveState, flash, fail } = useSavedFlash();
  const [pending, setPending] = useState<LaneStart | null>(null);
  const start = pending ?? snapshot?.defaults.start ?? null;

  // The branch menu's data, read the way the New lane dialog reads it.
  const { lanes, branches, branchesLoading, pullRequests, gitUserName } = useLaneStartMenuData(pin);

  const save = useCallback(async (next: LaneStart) => {
    if (!snapshot) return;
    setPending(next);
    try {
      // Only the start: the brain merges, so a template picked since this
      // snapshot was read is kept.
      await saveNewLaneDefaults({ projectRoot, pin, defaults: { start: next } });
      captureLaneSetupAnalytics({ action: "start_default_changed", outcome: `start_${next.from}` });
      flash();
    } catch (error) {
      fail(plainErrorText(error, `${BRAND.NAME} couldn't save the new lane setting.`));
    } finally {
      setPending(null);
    }
  }, [fail, flash, pin, projectRoot, snapshot]);

  const [menuOpen, setMenuOpen] = useState(false);
  const pick = (next: LaneStart) => {
    if (start && !sameLaneStart(next, start)) void save(next);
  };

  if (failed && !snapshot) {
    return (
      <Banner
        layout="inline"
        model={{
          id: "new-lane-defaults-error",
          tone: "error",
          title: `${BRAND.NAME} couldn't read this project's new-lane settings`,
          detail: `The machine that owns this project may need a newer ${BRAND.NAME}.`,
          actions: [{ label: "Try again", onClick: retry }],
        }}
      />
    );
  }
  if (!snapshot || !start) {
    return (
      <div className="ade-nl-loading" aria-busy="true">
        <span className="ade-st-shimmer" />
        <span className="ade-st-shimmer" />
      </div>
    );
  }

  const sourceBranch = startSourceBranch(start, snapshot);

  return (
    <>
      <div className="ade-nl-meta">
        <span>
          New lane and <code>daex lanes create</code> use these. You can change both when you make a lane.
        </span>
        <span className="ade-nl-meta-end">
          <SavedFlash state={saveState} />
          <ScopeChip scope={snapshot.scope} />
        </span>
      </div>

      <ModernSection size="step" group="New lanes" anchor="new-lane-start" title="Branch">
        <ModernRows>
          <ModernRow
            title="Start from"
            hint={sourceBranch ? laneStartSentence(start, sourceBranch, "New lanes") : undefined}
            control={(
              <div className="ade-nl-start">
                <LaneStartBranchField
                  start={start}
                  onChange={pick}
                  snapshot={snapshot}
                  branches={branches}
                  lanes={lanes}
                  pullRequests={pullRequests}
                  currentUserName={gitUserName}
                  loading={branchesLoading}
                  disabled={pending !== null}
                  open={menuOpen}
                  onOpenChange={setMenuOpen}
                />
                <LaneStartOnSwitch start={start} onChange={pick} disabled={pending !== null} />
              </div>
            )}
          >
            {sourceBranch ? null : (
              <Banner
                layout="inline"
                model={{
                  id: "new-lane-start-no-branch",
                  tone: "warning",
                  title: "The primary lane has no branch checked out.",
                  detail: "New lanes can't start from it until it's on a branch.",
                }}
              />
            )}
          </ModernRow>
          <BranchNameRows snapshot={snapshot} flash={flash} fail={fail} />
        </ModernRows>
      </ModernSection>
    </>
  );
}

/** The fields of a branch-names change; null clears one. */
type BranchNamesPatch = Pick<NewLaneDefaultsPatch, "branchPattern" | "branchVars" | "branchFallback">;

function applyBranchNamesPatch(naming: LaneBranchNaming, patch: BranchNamesPatch): LaneBranchNaming {
  const next = { ...naming };
  if (patch.branchPattern !== undefined) next.branchPattern = patch.branchPattern;
  if (patch.branchVars !== undefined) next.branchVars = patch.branchVars ?? undefined;
  if (patch.branchFallback !== undefined) next.branchFallback = patch.branchFallback ?? undefined;
  return next;
}

/**
 * Settings → Lanes → New lanes → Branch names: the project's pattern, then a
 * line for each computer that names its branches differently.
 */
function BranchNameRows({
  snapshot,
  flash,
  fail,
}: {
  snapshot: NewLaneDefaultsSnapshot;
  flash: () => void;
  fail: (message: string) => void;
}) {
  const { pin } = useSettingsMachineScope();
  const projectRoot = useAppStore(selectActiveProjectRoot);
  const { machines } = useIntegrationScopes();
  const computers = snapshot.branchNames?.computers ?? [];
  // `defaults` is what the machine we asked uses, which may be its own names.
  const everywhere = snapshot.branchNames?.everywhere ?? snapshot.defaults;
  const saveFor = (computer: string, naming: LaneBranchNaming | null) =>
    saveComputerBranchNames({ projectRoot, pin, change: { computer, naming } });
  const change = (computer: string, naming: LaneBranchNaming | null) => {
    void saveFor(computer, naming).then(flash, (error) => fail(plainErrorText(error, `${BRAND.NAME} couldn't save the branch names.`)));
  };

  return (
    <>
      <BranchPatternRow
        anchor="new-lane-branch-pattern"
        title="Branch names"
        label="Branch names"
        place={computers.length ? "Everywhere else" : null}
        naming={everywhere}
        user={snapshot.branchUser ?? null}
        // An older brain answers without `branchPrefix` and ignores a saved
        // pattern while reporting success, so the row can't be edited there.
        supported={snapshot.branchPrefix !== undefined}
        movedFromOldDefault={snapshot.branchPatternMovedFromOldDefault === true}
        save={async (patch) => {
          await saveNewLaneDefaults({ projectRoot, pin, defaults: patch });
        }}
        flash={flash}
        fail={fail}
        action={snapshot.branchNames ? (
          <AddComputerException
            setting="Branch names"
            machines={machines}
            taken={computers.map((entry) => entry.computer)}
            onAdd={(computer) => change(computer, everywhere)}
          />
        ) : null}
      />
      {computers.map(({ computer, naming }) => {
        const name = machines.find((machine) => exceptionComputerId(machine) === computer)?.name ?? "that computer";
        return (
          <BranchPatternRow
            key={computer}
            title={<ExceptionPlace computer={computer} machines={machines} />}
            label={`Branch names on ${name}`}
            naming={naming}
            user={snapshot.branchUser ?? null}
            supported
            movedFromOldDefault={false}
            save={async (patch) => {
              await saveFor(computer, applyBranchNamesPatch(naming, patch));
            }}
            flash={flash}
            fail={fail}
            action={<RemoveException place={name} onRemove={() => change(computer, null)} />}
          />
        );
      })}
    </>
  );
}

/** One place's pattern, picked from a few common ones or typed as a custom pattern. */
function BranchPatternRow({
  anchor,
  title,
  label,
  place,
  naming,
  user,
  supported,
  movedFromOldDefault,
  save,
  flash,
  fail,
  action,
}: {
  anchor?: string;
  title: ReactNode;
  /** What the control is called; `title` may be a computer. */
  label: string;
  /** Where this value applies, when other places differ. */
  place?: string | null;
  naming: LaneBranchNaming;
  user: string | null;
  supported: boolean;
  movedFromOldDefault: boolean;
  save: (patch: BranchNamesPatch) => Promise<void>;
  flash: () => void;
  fail: (message: string) => void;
  action?: ReactNode;
}) {
  // A brain from before patterns sends none; it names branches `ade/`.
  const saved = naming.branchPattern ?? LEGACY_LANE_BRANCH_PATTERN;
  const presets = patternPresets(user);
  const savedIsPreset = presets.some((preset) => preset.value === saved);
  const [custom, setCustom] = useState(!savedIsPreset);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Enter saves, and the blur that follows would save again before `saving`
  // renders: one save at a time. A pattern asked for meanwhile (an insert
  // chip right after a blur) saves when the current one ends.
  const savingRef = useRef(false);
  const queuedPatternRef = useRef<{ pattern: string; vars?: Record<string, LaneBranchVarConfig> } | null>(null);
  // The variable whose tab is open; a click on its token in the preview opens it too.
  const [selectedVar, setSelectedVar] = useState<string | null>(null);
  useEffect(() => {
    setDraft(saved);
    setError(null);
  }, [saved]);

  // The variables' configs as edited here (see `useBranchVarsAutosave`).
  const savedVars = naming.branchVars;
  const {
    varsDraft,
    varsProblem,
    changeVar: changeVarFor,
    preparePatternVarsPatch,
    markVarsSaved,
  } = useBranchVarsAutosave({
    savedVars,
    save: (branchVars) => save({ branchVars }),
    flash,
    fail,
  });
  const fallback = normalizeLaneBranchFallback(naming.branchFallback);

  const shown = custom ? draft.trim() : saved;
  const problem = laneBranchPatternProblem(shown);
  const customVarNames = problem ? [] : extractCustomBranchVars(shown);
  const example = problem ? null : examplePatternBranch(shown, user, varsDraft);
  const previewPieces = custom && !problem ? sampleBranchPieces({ pattern: shown, user, vars: varsDraft }) : null;
  const selectedPreset = custom ? null : presets.find((preset) => preset.value === saved) ?? null;
  const savedCustomExample = savedIsPreset ? null : examplePatternBranch(saved, user, savedVars);

  const persist = async (pattern: string, vars?: Record<string, LaneBranchVarConfig>) => {
    // The `daex/` preset is already in effect after the move from `ade/`; a
    // pick of it still saves, so it is kept as a choice and the note goes.
    if (!supported) return;
    if (savingRef.current) {
      queuedPatternRef.current = { pattern, vars };
      return;
    }
    const varsPatch = preparePatternVarsPatch(pattern, vars);
    const patternUnchanged = pattern === saved && !movedFromOldDefault;
    if (patternUnchanged && !varsPatch) return;
    const invalid = laneBranchPatternProblem(pattern);
    if (invalid) {
      setError(invalid);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      // One atomic patch: if the machine refuses the pattern (e.g. prefix clash),
      // neither `branchPattern` nor `branchVars` changes.
      await save({
        branchPattern: pattern,
        ...(varsPatch ? { branchVars: varsPatch.branchVars } : {}),
      });
      if (varsPatch) markVarsSaved(varsPatch.key);
      if (!patternUnchanged) {
        captureLaneSetupAnalytics({ action: "branch_pattern_changed", outcome: patternKind(pattern) });
      }
      setError(null);
      flash();
    } catch (err) {
      if (!savedIsPreset) setCustom(true);
      const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(err);
      setError(message);
      fail(message);
    } finally {
      savingRef.current = false;
      setSaving(false);
      const queued = queuedPatternRef.current;
      queuedPatternRef.current = null;
      if (queued !== null && (queued.pattern !== pattern || queued.vars !== undefined)) {
        void persist(queued.pattern, queued.vars);
      }
    }
  };

  const changeVar = (name: string, config: LaneBranchVarConfig) => changeVarFor(shown, name, config);
  const changeFallback = async (next: LaneBranchFallbackConfig) => {
    try {
      await save({ branchFallback: next.mode === "omit" ? null : next });
      flash();
    } catch (err) {
      fail(plainErrorText(err, `${BRAND.NAME} couldn't save the fallback.`));
    }
  };
  const persistPatternAndVars = (pattern: string, vars?: Record<string, LaneBranchVarConfig>) => {
    void persist(pattern, vars);
  };
  const insertVar = (name: string, separator: string, config?: LaneBranchVarConfig) => {
    const next = insertBranchVar(draft.trim(), name, separator);
    if (laneBranchPatternProblem(next)) return;
    const nextVars = config && !varsDraft[name] ? { ...varsDraft, [name]: config } : varsDraft;
    setDraft(next);
    setError(null);
    if (name !== "user") setSelectedVar(name);
    persistPatternAndVars(next, nextVars !== varsDraft ? nextVars : undefined);
  };
  const insertable = INSERTABLE_BRANCH_VARS.filter((entry) => !draft.includes(`{${entry.name}}`));

  return (
    <ModernRow
      anchor={anchor}
      title={(
        <span className="ade-nl-title">
          {title}
          {place ? <span className="ade-nl-place">{place}</span> : null}
          {action}
        </span>
      )}
      hint={!supported
        ? `The machine that owns this project needs a newer ${BRAND.NAME} to change branch names.`
        : error || (custom && problem)
        ? <span className="ade-nl-warn">{error ?? problem}</span>
        : <>
          {custom ? (
            <>
              <code className="ade-nl-code">{"{slug}"}</code> is the lane name, <code className="ade-nl-code">{"{user}"}</code> your git name. Any other <code className="ade-nl-code">{"{name}"}</code> is your own variable.
            </>
          ) : (
            <>“{SAMPLE_LANE_NAME}” becomes <code className="ade-nl-code">{example}</code></>
          )}
          {movedFromOldDefault ? (
            <span className="block">
              New lanes start with {renderLaneBranchPrefix(DEFAULT_LANE_BRANCH_PATTERN, null)}. Choose the {renderLaneBranchPrefix(LEGACY_LANE_BRANCH_PATTERN, null)} preset to keep the old names.
            </span>
          ) : null}
        </>}
      control={(
        <div className="ade-nl-pattern">
          <ComposerPopover
            open={menuOpen}
            restoreFocus
            mode="new"
            onOpenChange={(next) => setMenuOpen(next && !saving && supported)}
            trigger={(
              <button
                type="button"
                className="cl-field"
                data-mode="new"
                disabled={!supported}
                aria-disabled={saving || !supported}
                aria-label={label}
              >
                <span className="cl-tile" data-tone="mode"><GitBranch size={13} weight="bold" /></span>
                <span className="cl-field-text">{selectedPreset?.label ?? "Custom"}</span>
                <span className="cl-field-meta ade-nl-mono">{custom ? draft.trim() || saved : saved}</span>
                <CaretUpDown size={12} className="cl-field-caret" />
              </button>
            )}
          >
            <div role="radiogroup" aria-label={label} onKeyDown={(event) => {
              let direction = 0;
              if (["ArrowDown", "ArrowRight"].includes(event.key)) direction = 1;
              if (["ArrowUp", "ArrowLeft"].includes(event.key)) direction = -1;
              if (!direction && event.key !== "Home" && event.key !== "End") return;
              const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)'));
              if (!(event.target instanceof HTMLButtonElement)) return;
              const current = options.indexOf(event.target);
              if (current < 0 || !options.length) return;
              event.preventDefault();
              let index = (current + direction + options.length) % options.length;
              if (event.key === "Home") index = 0;
              if (event.key === "End") index = options.length - 1;
              options[index].focus();
              options[index].click();
            }}>
              {presets.map((preset) => (
                <PopItem
                  key={preset.value}
                  radio
                  title={preset.label}
                  sub={<span className="ade-nl-mono">{examplePatternBranch(preset.value, user)}</span>}
                  selected={!custom && preset.value === saved}
                  onSelect={() => {
                    setMenuOpen(false);
                    setError(null);
                    setCustom(false);
                    void persist(preset.value);
                  }}
                />
              ))}
              <div className="cl-pop-rule" />
              <PopItem
                radio
                title="Custom…"
                sub={savedCustomExample
                  ? <span className="ade-nl-mono">{savedCustomExample}</span>
                  : "Your own pattern, with {slug} and any {variable}"}
                selected={custom}
                onSelect={() => {
                  setMenuOpen(false);
                  setError(null);
                  setDraft(saved);
                  setCustom(true);
                }}
              />
            </div>
          </ComposerPopover>
        </div>
      )}
    >
      {custom && supported ? (
        <div className="ade-nl-custom-stack">
          <div className="ade-nl-pattern-line">
            <SettingsTextField
              value={draft}
              onChange={(value) => {
                setDraft(value);
                setError(null);
              }}
              onBlur={() => persistPatternAndVars(draft.trim())}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  persistPatternAndVars(draft.trim());
                }
                if (event.key === "Escape") {
                  setDraft(saved);
                  setError(null);
                }
              }}
              ariaLabel={`${label}: pattern`}
              placeholder="feature/{version}_{slug}"
              mono
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              disabled={saving}
            />
            {insertable.length ? (
              <div className="ade-nl-insert" role="group" aria-label="Insert a variable">
                {insertable.map((entry) => (
                  <button
                    key={entry.name}
                    type="button"
                    className="ade-nl-insert-chip"
                    title={`Add {${entry.name}} to the pattern`}
                    // Keep the pattern field's focus: its blur would save the old text first.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertVar(entry.name, entry.separator, entry.config)}
                  >
                    <Plus size={9} weight="bold" aria-hidden />
                    {`{${entry.name}}`}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {previewPieces && example ? (
            <BranchPreviewBar
              pieces={previewPieces}
              branch={example}
              selectedVar={customVarNames.length ? (selectedVar && customVarNames.includes(selectedVar) ? selectedVar : customVarNames[0]) : null}
              onPickVar={setSelectedVar}
              missing={customVarNames.length ? {
                fallback,
                onChange: (next) => void changeFallback(next),
                omitExample: sampleBranchForPattern({ pattern: shown, user, fallback: { mode: "omit" }, allMissing: true }),
                fallbackExample: sampleBranchForPattern({ pattern: shown, user, fallback, allMissing: true }),
                disabled: saving,
              } : null}
            />
          ) : null}
          {customVarNames.length ? (
            <>
              <BranchVarsEditor
                names={customVarNames}
                configs={varsDraft}
                selected={selectedVar}
                onSelect={setSelectedVar}
                onChange={changeVar}
                disabled={saving}
              />
              {varsProblem ? <span className="ade-nl-warn ade-nl-vars-problem">{varsProblem}</span> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </ModernRow>
  );
}

/** Who the setting follows: the account (per repository) or only this computer. */
function ScopeChip({ scope }: { scope: NewLaneSettingsScope }) {
  const account = scope.kind === "account-repo";
  return (
    <span
      className="kit-tag gap-[5px]"
      title={account
        ? `Saved to your ${BRAND.NAME} account for ${scope.repo}. Every computer and phone that opens this repository uses it.`
        : "This project has no remote, so these settings are saved on this computer only."}
    >
      {account ? <UserCircle size={12} weight="duotone" /> : <Desktop size={12} weight="duotone" />}
      {account ? "Your account" : "This computer"}
      {account && scope.repo ? <span className="ade-nl-scope-repo">{scope.repo.replace(/^github\.com\//, "")}</span> : null}
    </span>
  );
}
