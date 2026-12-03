import { useCallback, useEffect, useRef, useState } from "react";
import { CaretUpDown, Desktop, GitBranch, Plus, UserCircle } from "@phosphor-icons/react";
import { useSettingsMachineScope } from "./SettingsMachineScope";
import { ModernRow, ModernRows, ModernSection, SavedFlash, SettingsTextField, useSavedFlash } from "./primitives";
import { selectActiveProjectRoot, useAppStore } from "../../state/appStore";
import { saveNewLaneDefaults, useNewLaneDefaultsState } from "../../lib/newLaneDefaultsCache";
import { Banner } from "../ui/notice";
import { laneStartSentence, sameLaneStart, type LaneStart } from "../../../shared/laneStart";
import {
  DEFAULT_LANE_BRANCH_PATTERN,
  LEGACY_LANE_BRANCH_PATTERN,
  extractCustomBranchVars,
  laneBranchPatternProblem,
  laneBranchVarsProblem,
  normalizeLaneBranchFallback,
  normalizeLaneBranchVarConfigs,
  renderLaneBranchPrefix,
} from "../../../shared/laneBranchName";
import type {
  LaneBranchFallbackConfig,
  LaneBranchVarConfig,
  NewLaneDefaultsSnapshot,
  NewLaneSettingsScope,
} from "../../../shared/types";
import { sampleBranchForPattern, sampleBranchPieces } from "../lanes/branchVarDisplay";
import { BranchPreviewBar, BranchVarsEditor } from "./BranchVarsEditor";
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

/** The branch a pattern gives "Fix login bug", or null when the pattern can't be used. */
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

/** How long typing in a variable's fields waits before it saves. */
const BRANCH_VARS_SAVE_DELAY_MS = 700;

/** The configs worth saving for a pattern: only its own variables. Null when there are none. */
function branchVarsToSave(
  pattern: string,
  draft: Record<string, LaneBranchVarConfig>,
): Record<string, LaneBranchVarConfig> | null {
  const out: Record<string, LaneBranchVarConfig> = {};
  for (const name of extractCustomBranchVars(pattern)) {
    if (draft[name]) out[name] = draft[name];
  }
  return Object.keys(out).length ? out : null;
}

/** A stable text for a config map as the brain stores it, to tell a real change from an echo. */
function branchVarsKey(value: Record<string, LaneBranchVarConfig> | null | undefined): string {
  return JSON.stringify(normalizeLaneBranchVarConfigs(value ?? {}));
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
          <BranchPatternRow snapshot={snapshot} flash={flash} fail={fail} />
        </ModernRows>
      </ModernSection>
    </>
  );
}

/**
 * Settings → Lanes → New lanes → Branch names: the pattern every new branch
 * follows, picked from a few common ones or typed as a custom pattern.
 */
function BranchPatternRow({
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
  const user = snapshot.branchUser ?? null;
  // A brain from before patterns sends none; it names branches `ade/`.
  const saved = snapshot.defaults.branchPattern ?? LEGACY_LANE_BRANCH_PATTERN;
  const presets = patternPresets(user);
  // An older brain answers without `branchPrefix` and ignores a saved
  // pattern while reporting success, so the row can't be edited there.
  const supported = snapshot.branchPrefix !== undefined;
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
  const queuedPatternRef = useRef<string | null>(null);
  // The variable whose tab is open; a click on its token in the preview opens it too.
  const [selectedVar, setSelectedVar] = useState<string | null>(null);
  useEffect(() => {
    setDraft(saved);
    setError(null);
  }, [saved]);

  // The variables' configs as edited here. Saved after a short pause; a
  // change saved elsewhere (another computer, the CLI) replaces the draft.
  const savedVars = snapshot.defaults.branchVars;
  const savedVarsKey = branchVarsKey(savedVars);
  const [varsDraft, setVarsDraft] = useState<Record<string, LaneBranchVarConfig>>(() => savedVars ?? {});
  const [varsProblem, setVarsProblem] = useState<string | null>(null);
  const lastSentVarsKeyRef = useRef(savedVarsKey);
  useEffect(() => {
    if (savedVarsKey === lastSentVarsKeyRef.current) return;
    lastSentVarsKeyRef.current = savedVarsKey;
    setVarsDraft(savedVars ?? {});
    setVarsProblem(null);
    // `savedVarsKey` carries the content of `savedVars`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedVarsKey]);
  const fallback = normalizeLaneBranchFallback(snapshot.defaults.branchFallback);

  const shown = custom ? draft.trim() : saved;
  const problem = laneBranchPatternProblem(shown);
  const customVarNames = problem ? [] : extractCustomBranchVars(shown);
  const example = problem ? null : examplePatternBranch(shown, user, varsDraft);
  const previewPieces = custom && !problem ? sampleBranchPieces({ pattern: shown, user, vars: varsDraft }) : null;
  const selectedPreset = custom ? null : presets.find((preset) => preset.value === saved) ?? null;
  const savedCustomExample = savedIsPreset ? null : examplePatternBranch(saved, user, savedVars);

  const persist = async (pattern: string) => {
    // The `daex/` preset is already in effect after the move from `ade/`; a
    // pick of it still saves, so it is kept as a choice and the note goes.
    if (!supported) return;
    if (savingRef.current) {
      queuedPatternRef.current = pattern;
      return;
    }
    if (pattern === saved && !snapshot.branchPatternMovedFromOldDefault) return;
    const invalid = laneBranchPatternProblem(pattern);
    if (invalid) {
      setError(invalid);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      // The lane's machine also refuses a prefix that clashes with a branch it has.
      await saveNewLaneDefaults({ projectRoot, pin, defaults: { branchPattern: pattern } });
      captureLaneSetupAnalytics({ action: "branch_pattern_changed", outcome: patternKind(pattern) });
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
      if (queued !== null && queued !== pattern) void persist(queued);
    }
  };

  // Variables save on their own, a moment after the last keystroke, and only
  // the configs of variables the pattern uses.
  const saveVarsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingVarsRef = useRef<Record<string, LaneBranchVarConfig> | null>(null);
  const saveVars = useCallback(async (next: Record<string, LaneBranchVarConfig> | null) => {
    const key = branchVarsKey(next);
    if (key === lastSentVarsKeyRef.current) return;
    const invalid = laneBranchVarsProblem(next);
    setVarsProblem(invalid);
    if (invalid) return;
    lastSentVarsKeyRef.current = key;
    try {
      await saveNewLaneDefaults({ projectRoot, pin, defaults: { branchVars: next } });
      flash();
    } catch (err) {
      lastSentVarsKeyRef.current = "";
      fail(plainErrorText(err, `${BRAND.NAME} couldn't save the branch variables.`));
    }
  }, [fail, flash, pin, projectRoot]);
  const flushVars = useCallback(() => {
    if (saveVarsTimerRef.current) clearTimeout(saveVarsTimerRef.current);
    saveVarsTimerRef.current = null;
    if (pendingVarsRef.current === null) return;
    const next = pendingVarsRef.current;
    pendingVarsRef.current = null;
    void saveVars(Object.keys(next).length ? next : null);
  }, [saveVars]);
  // Leaving the page saves what was typed.
  const flushVarsRef = useRef(flushVars);
  flushVarsRef.current = flushVars;
  useEffect(() => () => flushVarsRef.current(), []);
  const changeVar = (name: string, config: LaneBranchVarConfig) => {
    const nextDraft = { ...varsDraft, [name]: config };
    setVarsDraft(nextDraft);
    setVarsProblem(null);
    pendingVarsRef.current = branchVarsToSave(shown, nextDraft) ?? {};
    if (saveVarsTimerRef.current) clearTimeout(saveVarsTimerRef.current);
    saveVarsTimerRef.current = setTimeout(flushVars, BRANCH_VARS_SAVE_DELAY_MS);
  };
  const changeFallback = async (next: LaneBranchFallbackConfig) => {
    try {
      await saveNewLaneDefaults({ projectRoot, pin, defaults: { branchFallback: next.mode === "omit" ? null : next } });
      flash();
    } catch (err) {
      fail(plainErrorText(err, `${BRAND.NAME} couldn't save the fallback.`));
    }
  };
  const persistPatternAndVars = (pattern: string, vars: Record<string, LaneBranchVarConfig> = varsDraft) => {
    void persist(pattern);
    // The variables follow the pattern: drop the configs of ones it no longer uses.
    if (!laneBranchPatternProblem(pattern)) {
      const next = branchVarsToSave(pattern, vars);
      if (branchVarsKey(next) !== lastSentVarsKeyRef.current) {
        pendingVarsRef.current = next ?? {};
        flushVars();
      }
    }
  };
  const insertVar = (name: string, separator: string, config?: LaneBranchVarConfig) => {
    const next = insertBranchVar(draft.trim(), name, separator);
    if (laneBranchPatternProblem(next)) return;
    const nextVars = config && !varsDraft[name] ? { ...varsDraft, [name]: config } : varsDraft;
    setDraft(next);
    setError(null);
    if (nextVars !== varsDraft) setVarsDraft(nextVars);
    if (name !== "user") setSelectedVar(name);
    persistPatternAndVars(next, nextVars);
  };
  const insertable = INSERTABLE_BRANCH_VARS.filter((entry) => !draft.includes(`{${entry.name}}`));

  return (
    <ModernRow
      anchor="new-lane-branch-pattern"
      title="Branch names"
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
            <>“Fix login bug” becomes <code className="ade-nl-code">{example}</code></>
          )}
          {snapshot.branchPatternMovedFromOldDefault ? (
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
                aria-label="Branch names"
              >
                <span className="cl-tile" data-tone="mode"><GitBranch size={13} weight="bold" /></span>
                <span className="cl-field-text">{selectedPreset?.label ?? "Custom"}</span>
                <span className="cl-field-meta ade-nl-mono">{custom ? draft.trim() || saved : saved}</span>
                <CaretUpDown size={12} className="cl-field-caret" />
              </button>
            )}
          >
            <div role="radiogroup" aria-label="Branch names" onKeyDown={(event) => {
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
              ariaLabel="Branch name pattern"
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
