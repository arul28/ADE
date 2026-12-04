import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccountSpendTotals } from "../../../../../account-directory/src/cloud/contract";
import type { BudgetCapConfig } from "../../../shared/types";
import {
  SPEND_CAP_PROVIDERS,
  SPEND_CAP_SETTING_KEY,
  canCap,
  deviceTimeZone,
  formatUsd,
  isDollarKind,
  normalizeSpendCapSettings,
  percentWindowOf,
  ruleSpent,
  spendCapFromLegacy,
  spendCapKindLabel,
  spendCapProviderLabel,
  spendPeriodStart,
  type CountedSpendCapRule,
  type SpendCapChoice,
  type SpendCapCounts,
  type SpendCapKind,
  type SpendCapSettings,
} from "../../../shared/spendCap";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { COLORS, SANS_FONT, recessedStyle } from "../lanes/laneDesignTokens";
import { ModernRow, ModernRows, ModernSection, SettingsNumber, SettingsSelect } from "./primitives";
import { ProjectCopyBlock, useSettingsProjectPin, withProjectSettingsBound } from "./ProjectCopyScope";
import { useSettingsMachineScope } from "./SettingsMachineScope";
import { InlineErrorNotice } from "../ui/notice";
import { BRAND } from "../../../shared/brand";
import { useActiveRepositoryTab } from "../../state/repositoryScope";
import { useAccountStatus } from "../../lib/account";
import { isWebClientMode } from "../../lib/webClientMode";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";

/**
 * The spend cap (ADE-233), Settings › Usage.
 *
 * A signed-in GitHub project keeps its cap on the account (the repository
 * row and the all-projects row of the account settings store), so it works
 * the same from any computer, the web and the phone, and every computer
 * checks it. Spend so far is the account server's count across computers.
 * A folder with no GitHub repository, or a desktop that is signed out, keeps
 * this computer's cap in `.ade/local.yaml` through the project's copy.
 *
 * Still a Save button: a half-typed rule saved on keystroke would block real
 * work on every computer.
 */

type CapDraft = CountedSpendCapRule & { rowId: string };

const KIND_OPTIONS: SpendCapKind[] = ["usd-per-week", "usd-per-day", "weekly-percent", "five-hour-percent", "monthly-percent"];
const CHOICE_OPTIONS: Array<{ value: SpendCapChoice; label: string }> = [
  { value: "block", label: "Block" },
  { value: "warn", label: "Warn" },
];

const fieldLabelStyle: React.CSSProperties = { fontFamily: SANS_FONT, fontSize: 11, color: COLORS.textMuted };
const noteStyle: React.CSSProperties = { fontFamily: SANS_FONT, fontSize: 11, color: COLORS.textDim, lineHeight: 1.5 };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 6, minWidth: 0 }}>
      <span style={fieldLabelStyle}>{label}</span>
      {children}
    </label>
  );
}

let draftSeq = 0;
function toDrafts(rules: CountedSpendCapRule[]): CapDraft[] {
  return rules.map((rule) => ({ ...rule, rowId: `cap-${draftSeq++}` }));
}

/** The same caps in any order, ignoring row and rule ids: another computer stored this very draft. */
function sameCaps(rules: readonly CountedSpendCapRule[], caps: readonly CountedSpendCapRule[]): boolean {
  const shapes = (list: readonly CountedSpendCapRule[]) =>
    list.map((cap) => [cap.kind, cap.provider, Number(cap.limit), cap.chats, cap.automations, cap.counts, cap.automationRuleId ?? "", cap.loginId ?? ""].join("\u0000")).sort().join("\n");
  return rules.length === caps.length && shapes(rules) === shapes(caps);
}

/** Providers a rule of `kind` can count, for its picker. */
function providerOptions(kind: SpendCapKind, current: string): Array<{ value: string; label: string }> {
  const rows = SPEND_CAP_PROVIDERS.filter((row) => canCap(kind, row.provider));
  const options = [{ value: "any", label: "Any provider" }, ...rows.map((row) => ({ value: row.provider, label: row.label }))];
  if (!options.some((option) => option.value === current)) options.push({ value: current, label: `${spendCapProviderLabel(current)} (not counted)` });
  return options;
}

/** "Can't be capped" for a kind: the providers that report nothing for it, with why. */
function notCountedLine(kind: SpendCapKind): string | null {
  const window = percentWindowOf(kind);
  const missing = SPEND_CAP_PROVIDERS.filter((row) => !canCap(kind, row.provider));
  if (!missing.length) return null;
  const names = missing.map((row) => row.label).join(", ");
  return window
    ? `Can't be capped this way: ${names}. ${missing.length === 1 ? "It doesn't" : "They don't"} report a ${window === "five_hour" ? "5-hour" : window} plan window.`
    : `Can't be capped in dollars: ${names}. ${missing.length === 1 ? "It runs" : "They run"} on a plan or ${missing.length === 1 ? "doesn't" : "don't"} report what a turn costs.`;
}

/** Spend so far: the totals each row's rules count in (one zone per row, usually the same). */
type SpendView = { project: AccountSpendTotals["project"]; allProjects: AccountSpendTotals["allProjects"] | null } | null;

function spentLine(cap: CapDraft, spend: SpendView): string | null {
  if (!spend || !isDollarKind(cap.kind) || cap.kind === "usd-per-run") return null;
  const scope = cap.counts === "all-projects" ? spend.allProjects : spend.project;
  if (!scope) return null;
  const spent = ruleSpent(cap, { project: scope, allProjects: scope });
  if (!spent) return null;
  return `${formatUsd(spent.usd)} of ${formatUsd(Number(cap.limit) || 0)} spent ${cap.kind === "usd-per-day" ? "today" : "this week"}${spent.estimated ? " (estimated)" : ""}`;
}

export function BudgetCapEditor({
  rules,
  note,
  timeZone,
  allowAllProjects,
  spend,
  spendHint,
  className,
  saving = false,
  saveError = null,
  onSave,
}: {
  rules: CountedSpendCapRule[];
  note?: string | null;
  timeZone: string | null;
  /** False for this computer's cap: an all-projects cap belongs to the account. */
  allowAllProjects: boolean;
  spend: SpendView;
  /** One line about spend so far (loading, couldn't load, or why there is none). */
  spendHint?: string | null;
  className?: string;
  saving?: boolean;
  saveError?: string | null;
  onSave?: ((rules: CountedSpendCapRule[]) => Promise<void> | void) | null;
}) {
  const [caps, setCaps] = useState<CapDraft[]>(() => toDrafts(rules));
  const [dirty, setDirty] = useState(false);
  // The draft the last Save sent, while no edit has followed it. The store
  // keeps a cleaned copy (a zero limit dropped, a limit rounded), so the
  // saved caps can differ from it and still be this save.
  const submitted = useRef<CapDraft[] | null>(null);

  // The stored caps changed (a save here, or another computer, the phone or
  // the web): show them, unless this draft has edits the person has not saved.
  useEffect(() => {
    if (dirty && caps !== submitted.current && !sameCaps(rules, caps)) return;
    submitted.current = null;
    setCaps(toDrafts(rules));
    setDirty(false);
    // Only a new `rules` resets the draft; an edit must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules]);

  // A failed save leaves the draft unsaved: a later reload must not replace it.
  useEffect(() => {
    if (saveError) submitted.current = null;
  }, [saveError]);

  const updateCap = (rowId: string, patch: Partial<CapDraft>) => {
    setCaps((current) => current.map((cap) => {
      if (cap.rowId !== rowId) return cap;
      const next = { ...cap, ...patch };
      // A percent cap of more than 100 means nothing. A new kind the provider
      // can't count shows "any" in the picker; any other edit keeps the
      // provider as saved, even one marked "not counted".
      if (percentWindowOf(next.kind) && next.limit > 100) next.limit = 100;
      if (patch.kind !== undefined && next.provider !== "any" && !canCap(next.kind, next.provider)) next.provider = "any";
      return next;
    }));
    setDirty(true);
  };

  const zoneLine = timeZone
    ? `Days start at midnight and weeks on Monday, in ${timeZone}.`
    : `Days start at midnight and weeks on Monday, in each computer's own time zone until the cap is saved (then ${deviceTimeZone()}).`;

  const summary = rules.length === 0
    ? "No spend cap yet: agents run without one."
    : `${rules.length} cap${rules.length === 1 ? "" : "s"}.`;

  return (
    <div className={className}>
      <ModernSection
        group="Budget"
        anchor="budget-cap"
        title="Spend cap"
        hint="Warn or block agents once this project spends what you set: dollars for pay-per-use turns (an API key, or a turn routed away from a plan), or a percent of a plan's window."
      >
        <ModernRows>
          <ModernRow
            title="Caps"
            hint={spendHint ? `${summary} ${spendHint}` : summary}
            control={dirty ? <span className="kit-tag" data-tone="warn">Unsaved</span> : null}
          >
            <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
              {note ? <div style={noteStyle} data-testid="spend-cap-note">{note}</div> : null}
              {caps.map((cap) => {
                const spent = spentLine(cap, spend);
                const notCounted = notCountedLine(cap.kind);
                const kindOptions = [...KIND_OPTIONS, ...(KIND_OPTIONS.includes(cap.kind) ? [] : [cap.kind])];
                return (
                  <div key={cap.rowId} data-testid="spend-cap-rule" style={recessedStyle({ padding: 12, borderRadius: 10, display: "grid", gap: 12 })}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
                      {allowAllProjects ? (
                        <Field label="Counts">
                          <SettingsSelect
                            ariaLabel="What the cap counts"
                            value={cap.counts}
                            onChange={(next) => updateCap(cap.rowId, { counts: next as SpendCapCounts })}
                            options={[{ value: "project", label: "This project" }, { value: "all-projects", label: "All projects" }]}
                          />
                        </Field>
                      ) : null}
                      <Field label="Cap">
                        <SettingsSelect
                          ariaLabel="Cap kind"
                          value={cap.kind}
                          onChange={(next) => updateCap(cap.rowId, { kind: next as SpendCapKind })}
                          options={kindOptions.map((kind) => ({ value: kind as string, label: spendCapKindLabel(kind) }))}
                        />
                      </Field>
                      <Field label="Provider">
                        <SettingsSelect
                          ariaLabel="Cap provider"
                          value={cap.provider}
                          onChange={(next) => updateCap(cap.rowId, { provider: next })}
                          options={providerOptions(cap.kind, cap.provider)}
                        />
                      </Field>
                      <Field label={percentWindowOf(cap.kind) ? "Limit (%)" : "Limit ($)"}>
                        <SettingsNumber
                          ariaLabel="Cap limit"
                          value={Number(cap.limit)}
                          min={0}
                          max={percentWindowOf(cap.kind) ? 100 : undefined}
                          step={percentWindowOf(cap.kind) ? 1 : 0.5}
                          onChange={(next) => updateCap(cap.rowId, { limit: next })}
                        />
                      </Field>
                      <Field label="Your chats">
                        <SettingsSelect
                          ariaLabel="What your chats do at the cap"
                          value={cap.chats}
                          onChange={(next) => updateCap(cap.rowId, { chats: next as SpendCapChoice })}
                          options={CHOICE_OPTIONS}
                        />
                      </Field>
                      <Field label="Automations">
                        <SettingsSelect
                          ariaLabel="What automations do at the cap"
                          value={cap.automations}
                          onChange={(next) => updateCap(cap.rowId, { automations: next as SpendCapChoice })}
                          options={CHOICE_OPTIONS}
                        />
                      </Field>
                    </div>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                      <div style={{ display: "grid", gap: 4 }}>
                        {spent ? <span style={{ ...noteStyle, color: COLORS.textMuted }} data-testid="spend-cap-spent">{spent}</span> : null}
                        {cap.automationRuleId ? <span style={noteStyle}>Only the automation rule {cap.automationRuleId}.</span> : null}
                        {cap.kind === "usd-per-run" ? <span style={noteStyle}>Per-run caps aren't counted yet: {BRAND.NAME} doesn't track one run's dollars, so this cap never stops a run. New caps can't be per-run.</span> : null}
                        {cap.counts === "all-projects" && isDollarKind(cap.kind) ? <span style={noteStyle}>Counts projects on GitHub only: a folder with no GitHub repository doesn't report its dollars.</span> : null}
                        {notCounted ? <span style={noteStyle}>{notCounted}</span> : null}
                      </div>
                      <button
                        type="button"
                        className="ade-modern-btn"
                        onClick={() => {
                          setCaps((current) => current.filter((entry) => entry.rowId !== cap.rowId));
                          setDirty(true);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}

              <div style={noteStyle}>
                {allowAllProjects
                  ? `Counts every computer, ${BRAND.CLOUD_NAME} included. Two computers spending at once may go a little over: each checks before a turn, and a turn already running always finishes.`
                  : "Counts one computer's turns of this project. A turn already running always finishes."}
                {" "}CLI sessions are warned, not stopped, and {BRAND.NAME} can't see what a CLI turn costs. Local models are free and never capped. {zoneLine}
              </div>

              {saveError ? <InlineErrorNotice id="settings-budget-cap-save" message={saveError} /> : null}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <button
                  type="button"
                  className="ade-modern-btn"
                  onClick={() => {
                    setCaps((current) => [
                      ...current,
                      {
                        rowId: `new-${draftSeq++}`,
                        id: `cap-${Date.now().toString(36)}`,
                        counts: "project",
                        kind: "usd-per-week",
                        provider: "any",
                        limit: 20,
                        chats: "block",
                        automations: "block",
                      },
                    ]);
                    setDirty(true);
                  }}
                  disabled={!onSave}
                >
                  Add cap
                </button>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="ade-modern-btn"
                    onClick={() => {
                      setCaps(toDrafts(rules));
                      setDirty(false);
                    }}
                    disabled={saving || !dirty}
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    className="ade-modern-btn"
                    data-tone="primary"
                    onClick={() => {
                      submitted.current = caps;
                      void onSave?.(caps.map(({ rowId: _rowId, ...cap }) => ({ ...cap, limit: Number(cap.limit) })));
                    }}
                    disabled={!dirty || saving || !onSave}
                  >
                    {saving ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>
            </div>
          </ModernRow>
        </ModernRows>
      </ModernSection>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The settings row: where the cap is kept
// ---------------------------------------------------------------------------

type Loaded = {
  rules: CountedSpendCapRule[];
  note: string | null;
  /** The zone shown under the editor: the project row's, else the all-projects row's. */
  timeZone: string | null;
  /** Each row's own zone: its rules count days and weeks there. */
  projectZone: string | null;
  allZone: string | null;
};

function withCounts(settings: SpendCapSettings | null, counts: SpendCapCounts): CountedSpendCapRule[] {
  return (settings?.caps ?? []).map((rule) => ({ ...rule, counts }));
}

/** One row's rules as stored. A row keeps the zone it was saved in; a new row takes this device's. */
function settingsOf(rules: CountedSpendCapRule[], counts: SpendCapCounts, timeZone?: string | null): SpendCapSettings | null {
  const caps = rules.filter((rule) => rule.counts === counts).map(({ counts: _counts, ...rule }) => rule);
  if (!caps.length) return null;
  return normalizeSpendCapSettings({ v: 1, caps, timeZone: timeZone ?? deviceTimeZone() });
}

/**
 * The spend cap as a settings row. A signed-in GitHub project: the account's
 * rows, from any computer, the web or the phone. Otherwise this computer's
 * cap through the project's copy.
 */
export function BudgetCapSettings() {
  const tab = useActiveRepositoryTab();
  const repoKeys = tab?.kind === "account" ? tab.repoKeys : null;
  const web = isWebClientMode();
  const { status, loading } = useAccountStatus();
  const signedIn = web || status.signedIn;
  // Keyed on the repository: another project starts from its own caps, never this draft.
  if (repoKeys?.length && signedIn) return <AccountSpendCap key={repoKeys.join("\n")} repoKeys={repoKeys} />;
  // The web keeps no cap of its own: it edits the account's, for a GitHub project.
  if (web) return <BudgetSection hint={tab ? "This project has no GitHub repository, so its spend cap lives on the computer that has it. Set it there." : "Open a project to set its spend cap."} />;
  if (!tab) return <BudgetSection hint="Open a project to set its spend cap." />;
  if (loading && repoKeys?.length) return <BudgetSection hint="Loading the spend cap…" />;
  return <ComputerSpendCap reason={repoKeys?.length ? "signed_out" : "no_repository"} />;
}

/**
 * The account's spend so far for the rules' periods (Today, This week), read
 * from the account server in each row's own zone, and the line under the
 * editor that says where it comes from. Reads only when a dollar rule needs it.
 */
function useSpendSoFar(loaded: Loaded | null, writeKey: string, reloadNonce: number): { spend: SpendView; spendHint: string | null } {
  // "Today" and "this week" move on while the page stays open: read the clock
  // again whenever the window comes back, so a page left open past midnight
  // does not show yesterday.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "hidden") setNowMs(Date.now());
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  useEffect(() => setNowMs(Date.now()), [reloadNonce]);
  // Each row's rules count in that row's zone, as the check does (`budgetCapService.ts`).
  const device = deviceTimeZone();
  const projectZone = loaded?.projectZone ?? loaded?.allZone ?? device;
  const allZone = loaded?.allZone ?? loaded?.projectZone ?? device;
  const wantsDollars = (counts: SpendCapCounts) => Boolean(loaded?.rules.some((rule) => rule.counts === counts && (rule.kind === "usd-per-day" || rule.kind === "usd-per-week")));
  const projectPeriod = useMemo(() => ({ dayStart: spendPeriodStart("day", nowMs, projectZone), weekStart: spendPeriodStart("week", nowMs, projectZone) }), [nowMs, projectZone]);
  const allPeriod = useMemo(() => ({ dayStart: spendPeriodStart("day", nowMs, allZone), weekStart: spendPeriodStart("week", nowMs, allZone) }), [nowMs, allZone]);
  const sameZone = projectZone === allZone;
  const wantsProject = wantsDollars("project") || (sameZone && wantsDollars("all-projects"));
  const wantsAll = !sameZone && wantsDollars("all-projects");
  const { state: projectTotals } = useAdeCloudAccountRead(
    wantsProject ? { call: "spendTotals" as const, repoKey: writeKey, ...projectPeriod } : null,
  );
  const { state: allTotals } = useAdeCloudAccountRead(
    wantsAll ? { call: "spendTotals" as const, repoKey: writeKey, ...allPeriod } : null,
  );
  const allSource = sameZone ? projectTotals : allTotals;
  const spend: SpendView = projectTotals.status === "ready" || allSource.status === "ready"
    ? {
        project: projectTotals.status === "ready" ? projectTotals.data.project : null,
        allProjects: allSource.status === "ready" ? allSource.data.allProjects : null,
      }
    : null;
  const totals = wantsProject ? projectTotals : allTotals;
  const machines = totals.status === "ready" ? Math.max(1, totals.data.project?.week.machines ?? totals.data.allProjects.week.machines) : 0;
  const spendHint = !wantsProject && !wantsAll
    ? null
    : totals.status === "ready"
      ? `Spent so far across ${machines} computer${machines === 1 ? "" : "s"}.`
      : totals.status === "failed"
        ? `Couldn't read spend so far: ${totals.message}`
        : totals.status === "unsupported"
          ? "Spend so far shows once your account server counts it."
          : "Reading spend so far…";
  return { spend, spendHint };
}

function AccountSpendCap({ repoKeys }: { repoKeys: readonly string[] }) {
  const writeKey = repoKeys[0]!;
  const keysId = repoKeys.join("\n");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "unavailable">("loading");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const store = window.ade?.accountSettings;
    if (!store) {
      setStatus("failed");
      setError(`${BRAND.NAME} can't reach your account settings here.`);
      return;
    }
    let cancelled = false;
    setStatus((current) => (current === "ready" ? current : "loading"));
    void (async () => {
      try {
        let project: SpendCapSettings | null = null;
        for (const scope of keysId.split("\n")) {
          const answer = await store.get({ scope, key: SPEND_CAP_SETTING_KEY });
          // No account settings on this computer's brain (it runs without
          // account sync): its checks use this computer's cap, so this page does too.
          if (!answer.ok && "unavailable" in answer) {
            if (!cancelled) setStatus("unavailable");
            return;
          }
          if (!answer.ok) throw new Error(answer.message);
          if (answer.value !== undefined && answer.value !== null) {
            project = normalizeSpendCapSettings(answer.value);
            break;
          }
        }
        const all = await store.get({ scope: ACCOUNT_SCOPE_ALL, key: SPEND_CAP_SETTING_KEY });
        if (!all.ok) throw new Error(all.message);
        const everywhere = normalizeSpendCapSettings(all.value);
        if (cancelled) return;
        setLoaded({
          rules: [...withCounts(project, "project"), ...withCounts(everywhere, "all-projects")],
          note: project?.note ?? everywhere?.note ?? null,
          timeZone: project?.timeZone ?? everywhere?.timeZone ?? null,
          projectZone: project?.timeZone ?? null,
          allZone: everywhere?.timeZone ?? null,
        });
        setStatus("ready");
      } catch (caught) {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : `${BRAND.NAME} could not load the spend cap.`);
        setStatus("failed");
      }
    })();
    return () => { cancelled = true; };
  }, [keysId, reloadNonce]);

  // Another computer, the phone or the web changed it: read again.
  useEffect(() => {
    const off = window.ade?.accountSettings?.onChanged?.(() => setReloadNonce((value) => value + 1));
    return () => off?.();
  }, []);

  const { spend, spendHint } = useSpendSoFar(loaded, writeKey, reloadNonce);

  const onSave = useCallback(async (rules: CountedSpendCapRule[]) => {
    const store = window.ade?.accountSettings;
    if (!store || status !== "ready") return;
    setSaving(true);
    setError(null);
    try {
      const before = loaded?.rules ?? [];
      const rowsOf = (list: readonly CountedSpendCapRule[], counts: SpendCapCounts) => list.filter((rule) => rule.counts === counts);
      // Only a row the person changed is written: an untouched row keeps its
      // zone and any newer value another computer saved.
      const changed = (counts: SpendCapCounts) => !sameCaps(rowsOf(before, counts), rowsOf(rules, counts));
      const projectChanged = changed("project");
      for (const [scope, counts, zone] of [[writeKey, "project", loaded?.projectZone], [ACCOUNT_SCOPE_ALL, "all-projects", loaded?.allZone]] as const) {
        if (!changed(counts)) continue;
        const value = settingsOf(rules, counts, zone);
        const answer = value
          ? await store.set({ scope, key: SPEND_CAP_SETTING_KEY, value })
          : store.remove
            ? await store.remove({ scope, key: SPEND_CAP_SETTING_KEY })
            : await store.set({ scope, key: SPEND_CAP_SETTING_KEY, value: { v: 1, caps: [] } });
        if (!answer.ok) throw new Error(answer.message);
      }
      // Older addresses of a renamed repository hold no cap of their own any
      // more. One left behind comes back when the new address is empty, so a
      // failed removal fails the save, and Save tries again.
      for (const scope of projectChanged ? keysId.split("\n").slice(1) : []) {
        const removed = await store.remove?.({ scope, key: SPEND_CAP_SETTING_KEY });
        if (removed && !removed.ok) throw new Error(removed.message);
      }
      void store.sync?.();
      setReloadNonce((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `${BRAND.NAME} could not save the spend cap.`);
    } finally {
      setSaving(false);
    }
  }, [keysId, loaded, status, writeKey]);

  if (status === "unavailable") return <ComputerSpendCap reason="account_unavailable" />;
  if (status === "loading" && !loaded) return <BudgetSection hint="Loading the spend cap…" />;
  if (status === "failed" && !loaded) return <BudgetLoadFailed message={error} onRetry={() => setReloadNonce((value) => value + 1)} />;
  return (
    <BudgetCapEditor
      rules={loaded?.rules ?? []}
      note={loaded?.note ?? null}
      timeZone={loaded?.timeZone ?? null}
      allowAllProjects
      spend={spend}
      spendHint={spendHint}
      saving={saving}
      saveError={error}
      onSave={onSave}
    />
  );
}

type ComputerCapReason = "signed_out" | "no_repository" | "account_unavailable";

/** One computer's cap. Usage is not a project page, so it picks the project's copy here: the tab's, by default. */
function ComputerSpendCap({ reason }: { reason: ComputerCapReason }) {
  return <ProjectCopyBlock page="stats"><CopySpendCap reason={reason} /></ProjectCopyBlock>;
}

/** The copy's cap (`.ade/local.yaml`), read and written on the copy's computer. */
function CopySpendCap({ reason }: { reason: ComputerCapReason }) {
  const scope = useSettingsMachineScope();
  const projectPin = useSettingsProjectPin();
  const projectPinKey = projectPin?.key ?? null;
  const [config, setConfig] = useState<BudgetCapConfig | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!projectPin) {
      setConfig(null);
      setStatus("failed");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    setSaveError(null);
    withProjectSettingsBound(window.ade.usage.getBudgetConfig(projectPin), scope.machineName, scope.isThisMachine)
      .then((next) => {
        if (cancelled) return;
        setConfig(next);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSaveError(error instanceof Error ? error.message : `${BRAND.NAME} could not load the spend cap.`);
        setStatus("failed");
      });
    return () => { cancelled = true; };
    // The settings subtree remounts when the machine or project copy changes;
    // `projectPinKey` is this mount's copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPinKey, scope.machineName, scope.isThisMachine, reloadNonce]);

  const local = useMemo(() => spendCapFromLegacy(config), [config]);
  const rules = useMemo(() => withCounts(local, "project"), [local]);

  const onSave = useCallback(async (next: CountedSpendCapRule[]) => {
    // Never write after a failed load: an empty form must not replace a cap this page could not read.
    if (!projectPin || status !== "ready") return;
    setSaving(true);
    setSaveError(null);
    try {
      const spendCap = settingsOf(next, "project") ?? { v: 1 as const, caps: [], timeZone: deviceTimeZone() };
      setConfig(await withProjectSettingsBound(
        window.ade.usage.saveBudgetConfig({ ...(config ?? {}), spendCap }, projectPin),
        scope.machineName,
        scope.isThisMachine,
      ));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : `${BRAND.NAME} could not save the spend cap.`);
    } finally {
      setSaving(false);
    }
  }, [config, projectPin, scope.machineName, scope.isThisMachine, status]);

  const computer = scope.isThisMachine ? "this computer" : scope.machineName;
  const why = reason === "signed_out"
    ? `Sign in to ${BRAND.NAME} and this cap follows the project to every computer. Until then it is ${computer}'s, and counts ${computer}'s turns.`
    : reason === "account_unavailable"
      ? `${BRAND.NAME}'s background service here runs without your account's settings, so this cap is ${computer}'s and counts ${computer}'s turns.`
      : `This folder has no GitHub repository, so its spend cap stays on ${computer} and counts ${computer}'s turns.`;

  if (!projectPin) {
    return <BudgetSection hint={`${why} ${scope.online ? "Open this project on a computer to set it." : `${scope.machineName} is offline.`}`} />;
  }
  if (status === "loading") return <BudgetSection hint="Loading the spend cap…" />;
  if (status === "failed") return <BudgetLoadFailed message={saveError} onRetry={() => setReloadNonce((value) => value + 1)} />;
  return (
    <BudgetCapEditor
      rules={rules}
      note={local?.note ?? null}
      timeZone={local?.timeZone ?? null}
      allowAllProjects={false}
      spend={null}
      spendHint={why}
      saving={saving}
      saveError={saveError}
      onSave={onSave}
    />
  );
}

/** The spend cap's settings row, for the states before the editor can render. */
function BudgetSection({ hint, children }: { hint: string; children?: React.ReactNode }) {
  return (
    <ModernSection group="Budget" anchor="budget-cap" title="Spend cap" hint={hint}>
      {children ?? null}
    </ModernSection>
  );
}

/** The spend cap's settings row when its cap could not be read. */
function BudgetLoadFailed({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <BudgetSection hint="Couldn't load the spend cap.">
      <InlineErrorNotice id="settings-budget-cap-load" message={message ?? `${BRAND.NAME} could not load the spend cap.`} />
      <button type="button" className="ade-modern-btn" onClick={onRetry}>Try again</button>
    </BudgetSection>
  );
}
