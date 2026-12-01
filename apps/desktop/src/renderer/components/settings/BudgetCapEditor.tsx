import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  spendCapFromLegacy,
  spendCapKindLabel,
  spendCapProviderLabel,
  spendPeriodStart,
  type SpendCapChoice,
  type SpendCapCounts,
  type SpendCapKind,
  type SpendCapRule,
  type SpendCapSettings,
} from "../../../shared/spendCap";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { COLORS, SANS_FONT, recessedStyle } from "../lanes/laneDesignTokens";
import { ModernRow, ModernRows, ModernSection, SettingsNumber, SettingsSelect } from "./primitives";
import { useSettingsProjectPin, withProjectSettingsBound } from "./ProjectCopyScope";
import { useSettingsMachineScope } from "./SettingsMachineScope";
import { InlineErrorNotice } from "../ui/notice";
import { BRAND } from "../../../shared/brand";
import { useActiveRepositoryTab } from "../../state/repositoryScope";
import { useAccountStatus } from "../../lib/account";
import { isWebClientMode } from "../../lib/webClientMode";
import { useAdeCloudAccountRead } from "../../lib/adeCloudAccountRead";

/**
 * The spend cap (ADE-233), Settings › Project › Agents.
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

type CapDraft = SpendCapRule & { counts: SpendCapCounts; rowId: string };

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
function toDrafts(rules: Array<SpendCapRule & { counts: SpendCapCounts }>): CapDraft[] {
  return rules.map((rule) => ({ ...rule, rowId: `cap-${draftSeq++}` }));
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

type SpendView = { project: AccountSpendTotals["project"]; allProjects: AccountSpendTotals["allProjects"] } | null;

function spentLine(cap: CapDraft, spend: SpendView): string | null {
  if (!spend || !isDollarKind(cap.kind) || cap.kind === "usd-per-run") return null;
  const scope = cap.counts === "all-projects" ? spend.allProjects : spend.project;
  if (!scope) return null;
  const sums = cap.kind === "usd-per-day" ? scope.day : scope.week;
  const usd = cap.provider === "any" ? sums.usd : sums.byProvider[cap.provider]?.usd ?? 0;
  const estimated = cap.provider === "any" ? sums.estimated : sums.byProvider[cap.provider]?.estimated ?? false;
  return `${formatUsd(usd)} of ${formatUsd(Number(cap.limit) || 0)} spent ${cap.kind === "usd-per-day" ? "today" : "this week"}${estimated ? " (estimated)" : ""}`;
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
  rules: Array<SpendCapRule & { counts: SpendCapCounts }>;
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
  onSave?: ((rules: Array<SpendCapRule & { counts: SpendCapCounts }>) => Promise<void> | void) | null;
}) {
  const [caps, setCaps] = useState<CapDraft[]>(() => toDrafts(rules));
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setCaps(toDrafts(rules));
    setDirty(false);
  }, [rules]);

  const updateCap = (rowId: string, patch: Partial<CapDraft>) => {
    setCaps((current) => current.map((cap) => {
      if (cap.rowId !== rowId) return cap;
      const next = { ...cap, ...patch };
      // A percent cap of more than 100 means nothing; a provider that can't count the new kind goes back to "any".
      if (percentWindowOf(next.kind) && next.limit > 100) next.limit = 100;
      if (next.provider !== "any" && !canCap(next.kind, next.provider)) next.provider = "any";
      return next;
    }));
    setDirty(true);
  };

  const zoneLine = timeZone
    ? `Days start at midnight and weeks on Monday, in ${timeZone}.`
    : `Days start at midnight and weeks on Monday, in each computer's own time zone until the cap is saved (then ${deviceTimeZone()}).`;

  const summary = rules.length === 0
    ? "No spend cap yet."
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
              {caps.length === 0 ? (
                <div style={noteStyle}>No caps set. Agents run without a spend cap.</div>
              ) : caps.map((cap) => {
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
                  : "Counts this computer's turns of this project. A turn already running always finishes."}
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
                    onClick={() => void onSave?.(caps.map(({ rowId: _rowId, ...cap }) => ({ ...cap, limit: Number(cap.limit) })))}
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
  rules: Array<SpendCapRule & { counts: SpendCapCounts }>;
  note: string | null;
  timeZone: string | null;
};

function withCounts(settings: SpendCapSettings | null, counts: SpendCapCounts): Array<SpendCapRule & { counts: SpendCapCounts }> {
  return (settings?.caps ?? []).map((rule) => ({ ...rule, counts }));
}

function settingsOf(rules: Array<SpendCapRule & { counts: SpendCapCounts }>, counts: SpendCapCounts): SpendCapSettings | null {
  const caps = rules.filter((rule) => rule.counts === counts).map(({ counts: _counts, ...rule }) => rule);
  if (!caps.length) return null;
  return normalizeSpendCapSettings({ v: 1, caps, timeZone: deviceTimeZone() });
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
  if (repoKeys?.length && signedIn) return <AccountSpendCap repoKeys={repoKeys} />;
  // The web keeps no cap of its own: it edits the account's, for a GitHub project.
  if (web) return <BudgetSection hint={tab ? "This project has no GitHub repository, so its spend cap lives on the computer that has it. Set it there." : "Open a project to set its spend cap."} />;
  if (!web && loading && repoKeys?.length) return <BudgetSection hint="Loading the spend cap…" />;
  return <ComputerSpendCap reason={repoKeys?.length ? "signed_out" : "no_repository"} />;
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

  const zone = loaded?.timeZone ?? deviceTimeZone();
  const [nowMs] = useState(() => Date.now());
  const dayStart = useMemo(() => spendPeriodStart("day", nowMs, zone), [nowMs, zone]);
  const weekStart = useMemo(() => spendPeriodStart("week", nowMs, zone), [nowMs, zone]);
  const wantsTotals = Boolean(loaded?.rules.some((rule) => rule.kind === "usd-per-day" || rule.kind === "usd-per-week"));
  const { state: totals } = useAdeCloudAccountRead(
    wantsTotals ? { call: "spendTotals" as const, repoKey: writeKey, dayStart, weekStart } : null,
  );
  const spend: SpendView = totals.status === "ready" ? { project: totals.data.project, allProjects: totals.data.allProjects } : null;
  const spendHint = !wantsTotals
    ? null
    : totals.status === "ready"
      ? `Spent so far across ${Math.max(1, totals.data.project?.week.machines ?? totals.data.allProjects.week.machines)} computer${(totals.data.project?.week.machines ?? 0) === 1 ? "" : "s"}.`
      : totals.status === "failed"
        ? `Couldn't read spend so far: ${totals.message}`
        : totals.status === "unsupported"
          ? "Spend so far shows once your account server counts it."
          : "Reading spend so far…";

  const onSave = useCallback(async (rules: Array<SpendCapRule & { counts: SpendCapCounts }>) => {
    const store = window.ade?.accountSettings;
    if (!store || status !== "ready") return;
    setSaving(true);
    setError(null);
    try {
      for (const [scope, counts] of [[writeKey, "project"], [ACCOUNT_SCOPE_ALL, "all-projects"]] as const) {
        const value = settingsOf(rules, counts);
        const answer = value
          ? await store.set({ scope, key: SPEND_CAP_SETTING_KEY, value })
          : store.remove
            ? await store.remove({ scope, key: SPEND_CAP_SETTING_KEY })
            : await store.set({ scope, key: SPEND_CAP_SETTING_KEY, value: { v: 1, caps: [] } });
        if (!answer.ok) throw new Error(answer.message);
      }
      // Older addresses of a renamed repository hold no cap of their own any more.
      for (const scope of keysId.split("\n").slice(1)) {
        await store.remove?.({ scope, key: SPEND_CAP_SETTING_KEY }).catch(() => undefined);
      }
      void store.sync?.();
      setReloadNonce((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `${BRAND.NAME} could not save the spend cap.`);
    } finally {
      setSaving(false);
    }
  }, [keysId, status, writeKey]);

  if (status === "unavailable") return <ComputerSpendCap reason="account_unavailable" />;
  if (status === "loading" && !loaded) return <BudgetSection hint="Loading the spend cap…" />;
  if (status === "failed" && !loaded) {
    return (
      <BudgetSection hint="Couldn't load the spend cap.">
        <InlineErrorNotice id="settings-budget-cap-load" message={error ?? `${BRAND.NAME} could not load the spend cap.`} />
        <button type="button" className="ade-modern-btn" onClick={() => setReloadNonce((value) => value + 1)}>Try again</button>
      </BudgetSection>
    );
  }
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

/** This computer's cap (`.ade/local.yaml`), read and written through the project's copy. */
function ComputerSpendCap({ reason }: { reason: "signed_out" | "no_repository" | "account_unavailable" }) {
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

  const onSave = useCallback(async (next: Array<SpendCapRule & { counts: SpendCapCounts }>) => {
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

  const why = reason === "signed_out"
    ? `Sign in to ${BRAND.NAME} and this cap follows the project to every computer. Until then it is this computer's, and counts this computer's turns.`
    : reason === "account_unavailable"
      ? `${BRAND.NAME}'s background service here runs without your account's settings, so this computer uses its own cap and counts its own turns.`
      : "This folder has no GitHub repository, so its spend cap stays on this computer and counts this computer's turns.";

  if (!projectPin) {
    return <BudgetSection hint={`${why} ${scope.online ? "Open this project on a computer to set it." : `${scope.machineName} is offline.`}`} />;
  }
  if (status === "loading") return <BudgetSection hint="Loading the spend cap…" />;
  if (status === "failed") {
    return (
      <BudgetSection hint="Couldn't load the spend cap.">
        <InlineErrorNotice id="settings-budget-cap-load" message={saveError ?? `${BRAND.NAME} could not load the spend cap.`} />
        <button type="button" className="ade-modern-btn" onClick={() => setReloadNonce((value) => value + 1)}>Try again</button>
      </BudgetSection>
    );
  }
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
