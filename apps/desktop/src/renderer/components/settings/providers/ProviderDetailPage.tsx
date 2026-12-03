/**
 * One provider's page, in the provider's own colors.
 *
 * A banner on top carries the logo, the name, the state and this machine's
 * 30-day usage (and a "Sign in" while the provider is not signed in). Its
 * accounts come next, full width: the provider's own sign-in, then each account
 * once with the computers it is on. (OpenCode and Pi sign in to many model
 * providers, so that list is its own card first.) Below them, the left column holds the state details, the
 * models and troubleshooting; the right column holds whatever else that
 * provider has (a bespoke body, compaction, API keys), then the initial
 * context window. With several computers, the provider's own page holds only
 * the accounts, models and API keys; the rest is on each computer's page
 * (`useProvidersPlace`). The page scrolls as one column; the model list scrolls
 * inside its card, so a provider with 83 models stays short.
 */
import React, { useCallback, useMemo, useRef, useState } from "react";
import { ArrowsClockwise, CaretRight, Cube, GearSix, MagnifyingGlass, Power, Pulse, SignIn, Star, Wrench } from "@phosphor-icons/react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  COLORS,
  SANS_FONT,
  outlineButton,
} from "../../lanes/laneDesignTokens";
import { settingsRouteFor } from "../settingsManifest";
import {
  CopyReportButton,
  PathLine,
  ProviderErrorRow,
  normalizeProviderVersion,
  providerStatusColor,
} from "./providerUi";
import { NOT_SIGNED_IN_LABEL, SIGNED_IN_LABEL, UNKNOWN_LABEL } from "./providerSignInView";
import type { AiProviderSignInCheck } from "../../../../shared/types";
import { ProviderHero } from "./ProviderHero";
import { ProviderContextPanel } from "./ProviderContextPanel";
import { providerBrand, providerThemeVars } from "./providerBrand";
import "./providerPage.css";
import { providerStatusFor } from "./descriptors";
import { ProviderAccountsPanel } from "./accounts/ProviderAccountsPanel";
import { CompactionSettings } from "./CompactionSettings";
import { ProviderMachineSettingsPanel } from "./ProviderMachineSettingsPanel";
import { ProjectConfigNote } from "./ProjectConfigNote";
import { ProviderApiKeysPanel } from "./keys/ProviderApiKeysPanel";
import { extraKeyProviders } from "./keys/providerKeySpecs";
import { persistOpenCodeProviderBlock } from "./keys/openCodeCustomProviders";
import { withProjectSettingsBound } from "../ProjectCopyScope";
import { formatProviderDiagnosticsReport } from "./providerDiagnosticsReport";
import type { AcpSettingsProviderId, ProviderDescriptor, ProvidersViewContext } from "./types";
import { isProviderInstanceProvider } from "../../../../shared/types/providerInstances";
import { isProviderLoginProvider } from "../../../../shared/types/providerLogins";
import { ProviderSignInsPanel } from "./cloud/ProviderSignInsPanel";
import { useProvidersPlace, useSettingsMachineScope } from "../SettingsMachineScope";
import { isWebClientMode } from "../../../lib/webClientMode";
import { usePinnedToolStatus } from "../../../hooks/usePinnedToolStatus";
import { PinnedToolStatusRow } from "./bodies/PinnedToolStatusRow";
import { signInMachineWords } from "./signInSheetParts";
import { ReportIssueButton } from "../../app/ReportIssueButton";
import { useSettingsMachines } from "../machines/settingsMachinesContext";
import { useComputerSignIns } from "./computers/useComputerSignIns";
import { providerAccounts, WHERE_PROVIDERS, type SignInComputer } from "./computers/computerSignInsModel";
import { useOpenOnComputer, type AccountsWhere } from "./computers/AccountPlaces";

/**
 * Whether the status payload already says this provider's runtime is on the
 * machine. It also counts a source checkout's `node_modules` copy and a
 * developer override, which the tools cache does not know about.
 */
function pinnedRuntimeReady(id: string, ctx: ProvidersViewContext): boolean {
  if (id === "claude") return ctx.status?.availableProviders?.claude?.binary.present === true;
  if (id === "opencode") return ctx.status?.opencodeBinaryInstalled === true;
  const connections = ctx.status?.providerConnections as Record<string, { runtimeDetected?: boolean } | undefined> | undefined;
  return connections?.[id]?.runtimeDetected === true;
}

/**
 * The model list body: a search field and an internally-scrolling list. Used
 * inside the left info card, so it never grows the page — the list scrolls.
 */
function ModelsListBody({
  descriptor,
  ctx,
  models,
}: {
  descriptor: ProviderDescriptor;
  ctx: ProvidersViewContext;
  /** `descriptor.models(ctx)`, computed once by the page. */
  models: ReturnType<ProviderDescriptor["models"]>;
}) {
  const [query, setQuery] = useState("");
  const status = providerStatusFor(descriptor, ctx);
  const modelsNote = descriptor.modelsNote?.(ctx) ?? null;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((model) => model.id.toLowerCase().includes(q) || model.label.toLowerCase().includes(q));
  }, [models, query]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 auto", minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, height: 28, border: `1px solid ${COLORS.border}`, borderRadius: 8, background: COLORS.cardBg, padding: "0 9px" }}>
        <MagnifyingGlass size={12} style={{ color: COLORS.textMuted, flexShrink: 0 }} />
        <input
          aria-label={`Search ${descriptor.label} models`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search models"
          style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", outline: "none", fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textPrimary }}
        />
      </div>
      {/* The model list IS the health check: an enumerate that failed says so
          here, in place of a Verify button that would only ask again. */}
      {status.errorLine && status.errorLine !== status.message ? <ProviderErrorRow message={status.errorLine} /> : null}
      {modelsNote ? (
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.45 }}>{modelsNote}</div>
      ) : null}
      {filtered.length === 0 ? (
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textDim }}>
          {status.state === "checking"
            ? "Checking…"
            : models.length === 0
              ? "No models reported yet."
              : "No models match your search."}
        </div>
      ) : (
        <div
          tabIndex={0}
          role="group"
          aria-label={`${descriptor.label} models`}
          // A max-height keeps the list scrolling inside the card even when the
          // page is not height-locked, so a provider with 83 models cannot grow
          // the card and push the bottom actions below the fold.
          style={{ display: "flex", flexDirection: "column", overflowY: "auto", flex: "1 1 auto", minHeight: 0, maxHeight: 264, outline: "none" }}
        >
          {filtered.map((model) => (
            <div
              key={model.id}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderTop: `1px solid ${COLORS.borderMuted}`, minWidth: 0 }}
            >
              {model.isDefault ? (
                <Star size={11} weight="fill" style={{ color: COLORS.accent, flexShrink: 0 }} />
              ) : (
                <span style={{ width: 11, flexShrink: 0 }} />
              )}
              <span style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textPrimary, minWidth: 0, overflowWrap: "anywhere" }}>
                {model.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const CHECK_WORDS: Record<AiProviderSignInCheck["state"], { label: string; tone: "connected" | "sign-in" | "unknown" }> = {
  "signed-in": { label: SIGNED_IN_LABEL, tone: "connected" },
  "signed-out": { label: NOT_SIGNED_IN_LABEL, tone: "sign-in" },
  unknown: { label: UNKNOWN_LABEL, tone: "unknown" },
};

/**
 * "Checked just now: Signed in as dev@example.com." Worked out at render, so
 * no timer runs for it; past a minute it names the time instead.
 */
function signInCheckLine(check: AiProviderSignInCheck): string {
  const checkedAt = Date.parse(check.checkedAt);
  const fresh = Number.isFinite(checkedAt) && Date.now() - checkedAt < 60_000;
  const when = fresh || !Number.isFinite(checkedAt)
    ? "just now"
    : `at ${new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const words = CHECK_WORDS[check.state] ?? CHECK_WORDS.unknown;
  const account = check.state === "signed-in" && check.account ? ` as ${check.account}` : "";
  const reason = check.reason ? ` ${check.reason}` : "";
  return `Checked ${when}: ${words.label}${account}.${reason}`;
}

/**
 * "Add account" on another computer's page opens its sheet once (`?add=1`),
 * and leaves the link without it, so Back or a reload never opens it again.
 */
function useAddAccountLink(): (() => void) | null {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const asked = params.get("add") === "1";
  return useMemo(() => {
    if (!asked) return null;
    return () => {
      const next = new URLSearchParams(location.search);
      next.delete("add");
      navigate({ pathname: location.pathname, search: `?${next.toString()}`, hash: location.hash }, { replace: true });
    };
  }, [asked, location.hash, location.pathname, location.search, navigate]);
}

/** Models of a provider that isn't set up on this computer: where it is. */
function ModelsElsewhere({ label, computers, openOn }: {
  label: string;
  computers: readonly SignInComputer[];
  openOn: ReturnType<typeof useOpenOnComputer>;
}) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 12, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.45 }}>
      <span style={{ flexBasis: "100%" }}>{label} isn't set up on this computer. Its models are on:</span>
      {computers.map((computer) => (
        <button key={computer.id} type="button" className="kit-btn" data-size="sm" data-ph-mask="" onClick={openOn(computer) ?? undefined}>{computer.name}</button>
      ))}
    </div>
  );
}

export function ProviderDetailPage({
  descriptor,
  ctx,
}: {
  descriptor: ProviderDescriptor;
  ctx: ProvidersViewContext;
}) {
  const { machineId, pin, isThisMachine, machineName } = useSettingsMachineScope();
  const place = useProvidersPlace();
  // Every computer's accounts, and nothing that belongs to one computer.
  const everywhere = place === "everywhere";
  const onAddOpened = useAddAccountLink();
  const status = providerStatusFor(descriptor, ctx);
  const disabled = ctx.disabledProviders.has(descriptor.id);
  const version = normalizeProviderVersion(descriptor.version?.(ctx));
  const facts = descriptor.facts?.(ctx) ?? [];
  const AuthActions = descriptor.AuthActions;
  const Diagnostics = descriptor.Diagnostics;
  const Body = descriptor.Body;
  const connected = status.state === "connected";
  // Claude and Codex are the only providers that can hold more than one local
  // login, so they are the only ones with an Accounts panel.
  const multiAccountProvider = isProviderInstanceProvider(descriptor.id) ? descriptor.id : null;
  const signInsProvider = !multiAccountProvider && descriptor.id !== "claude" && isProviderLoginProvider(descriptor.id) ? descriptor.id : null;
  // Where each account of this provider is, on every computer of the account
  // (read-only). One read per computer on open and on Refresh; never DAEX Cloud's.
  const whereProvider = isProviderLoginProvider(descriptor.id) && WHERE_PROVIDERS.includes(descriptor.id) ? descriptor.id : null;
  // One of several computers' own page names only what that computer has.
  const computerSignIns = useComputerSignIns({ accounts: multiAccountProvider != null, enabled: whereProvider != null && place !== "computer" });
  const { computers, reads, account: signInAccount, names: signInNames } = computerSignIns;
  const { refresh: askComputers, refreshing: askingComputers } = computerSignIns;
  const pageComputerId = computers.find((computer) => computer.id === machineId || (isThisMachine && computer.kind === "this"))?.id ?? null;
  // With one computer there is nothing to tell apart; a cloud computer's page shows that computer's own sign-ins only.
  const showWhere = whereProvider != null && place !== "computer" && computerSignIns.available && pageComputerId != null && computers.length > 1;
  const accountsWhere = useMemo(
    () => (whereProvider && showWhere
      ? providerAccounts({ provider: whereProvider, computers, reads, account: signInAccount, names: signInNames, now: Date.now() })
      : null),
    [computers, reads, showWhere, signInAccount, signInNames, whereProvider],
  );
  const where: AccountsWhere | null = accountsWhere && pageComputerId && whereProvider
    ? { ...accountsWhere, provider: whereProvider, computers, computerId: pageComputerId, refreshing: askingComputers, refresh: askComputers }
    : null;
  const openOn = useOpenOnComputer(whereProvider ?? "claude");
  // The sign-in below acts on the page's computer: say which one when the account has more than one.
  const { machines, openMachine } = useSettingsMachines();
  const namesSignInMachine = machines.filter((machine) => !machine.isAdeCloud).length > 1;
  // ADE's pinned copy of this provider on the page's machine. Muse keeps its
  // own download row (MuseAuthActions), so it is not read twice. Opening the
  // page is an ask (`open`): a missing copy the machine shows signs of using
  // (its sign-in landed there) starts now. Not for Cursor, whose chat needs
  // no download; its copy here is the terminal's CLI.
  const refreshStatus = ctx.actions.refreshStatus;
  const pinnedTool = usePinnedToolStatus(descriptor.id === "muse" ? null : descriptor.id, pin, {
    onReady: () => void refreshStatus({ force: true, silent: true }),
    open: descriptor.id !== "cursor",
  });
  const runtimeReady = pinnedRuntimeReady(descriptor.id, ctx);
  // The pinned line says why a not-downloaded provider is not ready, and says
  // it better; the status sentence would only repeat it.
  const showStatusMessage = !connected && Boolean(status.message)
    && !(status.state === "not-installed" && pinnedTool.status);
  const diagnosticReport = formatProviderDiagnosticsReport({
    label: descriptor.label,
    status,
    version,
    facts,
    acp: ctx.acpDiagnostics[descriptor.id as AcpSettingsProviderId] ?? null,
  });

  const brand = providerBrand(descriptor.id);
  const models = useMemo(() => descriptor.models(ctx), [descriptor, ctx]);
  const modelLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const model of models) {
      labels.set(model.id, model.label);
      const bare = model.id.includes("/") ? model.id.slice(model.id.indexOf("/") + 1) : model.id;
      if (!labels.has(bare)) labels.set(bare, model.label);
    }
    return labels;
  }, [models]);
  const modelLabel = useCallback((id: string) => modelLabels.get(id) ?? id, [modelLabels]);
  // Cursor also owns its OAuth sign-out action after connection.
  const showAuthActions = Boolean(AuthActions) && (!connected || descriptor.id === "cursor");
  const SignInExtra = descriptor.SignInExtra;
  const SignInList = descriptor.SignIn;
  const signInCheck = ctx.signInChecks[descriptor.id] ?? null;
  const checkingSignIn = ctx.signInCheckBusy === descriptor.id;
  const hasStatusDetails = showStatusMessage || Boolean(pinnedTool.status) || facts.length > 0;

  // Not set up here, but on another computer: neither "Not signed in" nor a push to sign in is true of the provider.
  const notHere = status.state === "sign-in" || status.state === "unknown" || status.state === "not-installed";
  const otherComputers = everywhere && notHere && where
    ? computers.filter((computer) => computer.id !== where.computerId && computer.kind !== "cloud"
      && where.accounts.some((account) => account.places.some((entry) => entry.computer.id === computer.id)))
    : [];
  const setUpElsewhere = otherComputers.length > 0;
  const askingElsewhere = everywhere && notHere && !setUpElsewhere && where?.gaps.some((gap) => gap.label === "Checking") === true;
  const heroStatus: typeof status = setUpElsewhere
    ? { ...status, state: "connected", label: `Signed in on ${otherComputers.length === 1 ? otherComputers[0]!.name : `${otherComputers.length} computers`}`, account: undefined }
    : askingElsewhere
      ? { ...status, state: "checking", label: "Checking…", account: undefined }
      : everywhere ? { ...status, account: undefined } : status;

  // The provider's own sign-in leads the page, so a short window still shows
  // it. Not signed in also covers OpenCode's "Ready": it runs, with no sign-in.
  // "Unknown" is no sign-in either: the read could not tell, so the button
  // says both things it may turn out to be.
  const hasSignIn = Boolean(SignInList) || showAuthActions || Boolean(SignInExtra);
  const signInUnknown = status.state === "unknown";
  const needsSignIn = status.state === "sign-in"
    || signInUnknown
    || (status.state === "connected" && status.label !== SIGNED_IN_LABEL);
  const signInRef = useRef<HTMLElement | null>(null);
  const goToSignIn = useCallback(() => {
    const section = signInRef.current;
    if (!section) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    section.scrollIntoView?.({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    // The section, not its first control: that can be a refresh or a search.
    section.focus({ preventScroll: true });
  }, []);

  // The provider's own sign-in. One account: part of the accounts list. A list
  // of model providers (OpenCode, Pi): its own card. Hidden while what it holds
  // renders nothing (the first status read).
  const signInTitle = descriptor.signInTitle ?? (connected ? `${descriptor.label} account` : `Sign in to ${descriptor.label}`);
  const ownSignInCard = Boolean(SignInList) || !(multiAccountProvider || signInsProvider);
  const signInWords = connected ? "Account" : "Sign in";
  const signIn = hasSignIn ? (
    <section
      ref={signInRef}
      tabIndex={-1}
      className={ownSignInCard ? "kit-card ade-pv-signin" : "ade-pv-signin ade-pv-signin-strip"}
      aria-label={signInTitle}
      data-testid="provider-sign-in"
    >
      {ownSignInCard ? (
        <header className="kit-card-head">
          <SignIn size={14} />
          {signInTitle}
          {namesSignInMachine ? (
            <span className="kit-tag" title={`Sign-in and sign-out here act on ${signInMachineWords(isThisMachine, machineName)}`} data-ph-mask="">
              {isThisMachine ? "This computer" : machineName}
            </span>
          ) : null}
        </header>
      ) : (
        <span className="ade-pv-signin-words" data-ph-mask="">
          {namesSignInMachine ? `${signInWords} on ${signInMachineWords(isThisMachine, machineName)}` : signInWords}
        </span>
      )}
      <div className={ownSignInCard ? "kit-card-body ade-pv-signin-body" : "ade-pv-signin-body"}>
        {SignInList ? <SignInList ctx={ctx} /> : null}
        {AuthActions && showAuthActions ? <AuthActions ctx={ctx} /> : null}
        {SignInExtra ? <SignInExtra ctx={ctx} /> : null}
      </div>
    </section>
  ) : null;

  return (
    <div className="ade-pv-provider" style={providerThemeVars(brand)}>
      <ProviderHero
        descriptor={descriptor}
        status={heroStatus}
        version={everywhere ? null : version}
        pin={pin}
        modelLabel={modelLabel}
        action={hasSignIn && needsSignIn && !setUpElsewhere && !askingElsewhere ? (
          <button type="button" className="ade-pv-hero-signin" onClick={goToSignIn}>
            <SignIn size={14} weight="bold" />
            {signInUnknown ? "Sign in or re-check" : "Sign in"}
          </button>
        ) : null}
      />

      {ownSignInCard ? signIn : null}
      {multiAccountProvider ? (
        <ProviderAccountsPanel provider={multiAccountProvider} providerLabel={descriptor.label} signIn={ownSignInCard ? null : signIn} where={where} onAddOpened={onAddOpened} />
      ) : signInsProvider ? (
        <ProviderSignInsPanel provider={signInsProvider} providerLabel={descriptor.label} signIn={ownSignInCard ? null : signIn} where={where} />
      ) : null}

      <div className="ade-pv-provider-body">
        {/* ── Left: state, models, troubleshooting ── */}
        <div className="ade-pv-provider-col">
          {hasStatusDetails && !everywhere ? (
            <section className="kit-card">
              <header className="kit-card-head">
                <Pulse size={14} />
                Status
              </header>
              <div className="kit-card-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {/* One short line, only when there is something to say beyond "Signed in". */}
                {showStatusMessage ? (
                  <div style={{ fontSize: 12, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.45 }}>
                    {status.message}
                  </div>
                ) : null}

                <PinnedToolStatusRow handle={pinnedTool} runtimeReady={runtimeReady} machineName={signInMachineWords(isThisMachine, machineName)} />

                {facts.map((fact) => (
                  <div key={`${fact.label}:${fact.value}`} style={{ display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
                    {fact.icon ? (
                      <span style={{ color: COLORS.textMuted, flexShrink: 0, marginTop: 1, display: "inline-flex" }}>{fact.icon}</span>
                    ) : null}
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                      {fact.mono ? (
                        <PathLine value={fact.value} />
                      ) : (
                        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textSecondary, overflowWrap: "anywhere" }}>
                          {fact.value}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="kit-card">
            <header className="kit-card-head">
              <Cube size={14} />
              Models
              {setUpElsewhere ? null : <span className="kit-card-head-count">{models.length}</span>}
              {everywhere && !setUpElsewhere ? <span className="kit-tag">This computer</span> : null}
            </header>
            <div className="kit-card-body">
              {setUpElsewhere
                ? <ModelsElsewhere label={descriptor.label} computers={otherComputers} openOn={openOn} />
                : <ModelsListBody descriptor={descriptor} ctx={ctx} models={models} />}
            </div>
          </section>

          {everywhere ? null : <section className="kit-card">
            <header className="kit-card-head">
              <Wrench size={14} />
              Troubleshooting
            </header>
            <div className="kit-card-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {/* Asks the provider itself (its CLI, agent or SDK) on the page's
                    machine, up to 20 s. The status above only reads what is saved. */}
                <button
                  type="button"
                  style={{ ...outlineButton({ height: 26 }), display: "inline-flex", alignItems: "center", gap: 5 }}
                  disabled={checkingSignIn}
                  aria-busy={checkingSignIn}
                  onClick={() => void ctx.actions.verifySignIn(descriptor.id)}
                >
                  <ArrowsClockwise size={12} weight="bold" />
                  {checkingSignIn ? "Checking…" : "Re-check"}
                </button>
                {ctx.projectConfigEditable ? (
                  <button
                    type="button"
                    aria-pressed={disabled}
                    style={{ ...outlineButton({ height: 26 }), display: "inline-flex", alignItems: "center", gap: 5 }}
                    disabled={ctx.savingDisabledFor === descriptor.id}
                    onClick={() => void ctx.actions.setProviderDisabled(descriptor.id, !disabled)}
                  >
                    <Power size={12} weight="bold" />
                    {ctx.savingDisabledFor === descriptor.id
                      ? "Saving…"
                      : disabled
                        ? `Enable ${descriptor.label}`
                        : `Disable ${descriptor.label}`}
                  </button>
                ) : null}
              </div>
              {ctx.projectConfigEditable ? null : (
                <ProjectConfigNote machineName={ctx.machineName} sentence={`Turning ${descriptor.label} off is saved per project.`} />
              )}
              {signInCheck && !checkingSignIn ? (
                <div role="status" style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textSecondary, lineHeight: 1.45 }}>
                  <i
                    aria-hidden
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      marginTop: 5,
                      flexShrink: 0,
                      background: providerStatusColor((CHECK_WORDS[signInCheck.state] ?? CHECK_WORDS.unknown).tone),
                    }}
                  />
                  <span style={{ overflowWrap: "anywhere" }}>{signInCheckLine(signInCheck)}</span>
                </div>
              ) : null}
              {Diagnostics ? <Diagnostics ctx={ctx} /> : null}
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <CopyReportButton report={diagnosticReport} label="Copy diagnostics" />
                <ReportIssueButton
                  context={{ surface: "provider_settings", headline: `${descriptor.label} provider`, code: `provider_${descriptor.id}`, technicalDetail: diagnosticReport }}
                />
              </div>
              <Link
                to={settingsRouteFor("storage.diagnostics")}
                style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.accent, textDecoration: "none" }}
              >
                Open diagnostics
              </Link>
            </div>
          </section>}
        </div>

        {/* ── Right: this provider's own settings, then the starting context ── */}
        <div className="ade-pv-provider-col">
          {/* The provider's bespoke extra (e.g. Devin Cloud) sits above the API
              keys: it is what makes this provider different, keys are generic.
              Hidden when it renders nothing. */}
          {Body && !everywhere ? (
            <section className="kit-card ade-pv-provider-extra" style={{ padding: 14 }}>
              <Body ctx={ctx} />
            </section>
          ) : null}
          {/* How this provider behaves on the page's machine (Claude, Pi). */}
          {everywhere ? null : <ProviderMachineSettingsPanel providerId={descriptor.id} />}
          {/* Compaction is saved per project copy; the machine route has none. */}
          {ctx.projectConfigEditable && !everywhere ? (
            <CompactionSettings provider={descriptor.id} value={ctx.projectConfigSnapshot?.effective.ai?.compaction?.[descriptor.id]}
              onChange={async (value) => {
                await withProjectSettingsBound(
                  window.ade.ai.updateConfig({ compaction: { [descriptor.id]: value ?? {} } }, ctx.projectPin ?? pin),
                  ctx.machineName,
                  isThisMachine,
                );
                await ctx.actions.refreshStatus();
              }} />
          ) : null}
          <ProviderApiKeysPanel
            provider={descriptor.id}
            providerLabel={descriptor.label}
            additionalProviders={extraKeyProviders(descriptor.id, ctx.status?.customProviders)}
            onAfterSave={
              // The provider block is project config; with no copy of the
              // repository there, the key is stored and the block is not.
              descriptor.id === "opencode" && ctx.projectConfigEditable
                ? async (draft) => {
                    // OpenCode needs a provider block as well as a key: the key
                    // alone gives its config nothing to attach the endpoint and
                    // the model ids to.
                    await withProjectSettingsBound(
                      persistOpenCodeProviderBlock(ctx.status?.customProviders ?? [], draft, ctx.projectPin ?? pin),
                      ctx.machineName,
                      isThisMachine,
                    );
                    await ctx.actions.refreshStatus({ force: true, refreshOpenCodeInventory: true });
                  }
                : undefined
            }
          />
          {everywhere ? (
            <button
              type="button"
              className="kit-card ade-pv-computer-settings"
              onClick={() => openMachine(machineId, "agents", { provider: descriptor.id, from: "provider" })}
            >
              <GearSix size={18} aria-hidden />
              <span>
                <b>Settings on this computer</b>
                <span data-tone={status.state === "attention" ? "warn" : undefined}>
                  {status.state === "attention" && status.message ? status.message : "Version, troubleshooting, compaction and more"}
                </span>
              </span>
              <CaretRight size={12} weight="bold" aria-hidden />
            </button>
          ) : null}
          {/* Last: the starting context is long and read-only, so it never
              pushes a control down. It lists the project's files, so it is
              read from this repository's copy there when there is one
              (bounded: its drive can stop answering), else from the machine.
              Its paths open on This computer only. */}
          {everywhere ? null : (
            <ProviderContextPanel providerId={descriptor.id} providerLabel={descriptor.label} providerLogo={descriptor.logo(14)} pin={ctx.projectPin ?? pin}
              canReveal={isThisMachine && (!pin || pin.kind === "local") && !isWebClientMode()} />
          )}
        </div>
      </div>
    </div>
  );
}
