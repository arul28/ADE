/**
 * Live Limits — the provider bento deck inside the top-bar usage popover.
 *
 * Each connected provider renders as a compact, brand-tinted instrument tile in
 * a 2-column grid (`UsageProviderTile`). Clicking any tile opens an inline
 * full-width inspector tray (`UsageProviderTray`) right below its row with
 * every account, window bar, hover breakdown, and banked reset credit.
 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ArrowSquareOut, Gauge } from "@phosphor-icons/react";
import type {
  AiProviderConnectionStatus,
  AiProviderConnections,
  ExtraUsage,
  UsageProvider,
  UsageWindow,
} from "../../../shared/types";
import { USAGE_READ_ELSEWHERE, usageProviderAccountUrl } from "../../../shared/types";
import { formatCost } from "../../lib/format";
import { openExternalUrl } from "../../lib/openExternal";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { type ThemeId, useAppStore } from "../../state/appStore";
import { cn } from "../ui/cn";
import { providerColor } from "./providerColors";
import { ProviderMark } from "./UsageAccountRow";
import {
  USAGE_BAR_TRACK_CLASS,
  USAGE_CARD_CLASS,
  USAGE_NUMERIC_CLASS,
  USAGE_TEXT,
  usagePressureColor,
} from "./usageDesign";
import { poolAccounts, quotaPopoverProviders } from "./usageLimitModel";
import { humanizeProvider } from "./usageProviderNames";
import { ProviderBentoTile, ReadElsewhereRow } from "./UsageProviderTile";
import { ProviderDetailTray } from "./UsageProviderTray";
import type { UsageSnapshotSource } from "./useUsageSnapshot";
import "./usageSurfaces.css";

function providerConnection(
  connections: AiProviderConnections | null,
  provider: UsageProvider,
): AiProviderConnectionStatus | null {
  if (!connections || provider === "opencode") return null;
  return connections[provider] ?? null;
}

/**
 * @param nowMs The popover's clock, which ticks only while it is open.
 * @param usage The popover's snapshot subscription.
 * @param providerConnections Optional pre-loaded connections from `HeaderUsageControl`
 *   to avoid a duplicate `ai.getStatus()` IPC call and open flash.
 * @param onNavigate Called before navigating into Settings (closes the popover).
 */
export function UsageLimitsBand({
  nowMs,
  usage,
  providerConnections: externalConnections,
  onNavigate,
}: {
  nowMs: number;
  usage: UsageSnapshotSource;
  providerConnections?: AiProviderConnections | null;
  onNavigate?: () => void;
}) {
  const { snapshot, bridgeMissing, bindingRevision, refreshNow } = usage;
  const [fetchedConnections, setFetchedConnections] = useState<AiProviderConnections | null>(null);
  const [expandedProvider, setExpandedProvider] = useState<UsageProvider | null>(null);
  const [dismissedStatuses, setDismissedStatuses] = useState<Partial<Record<UsageProvider, boolean>>>({});
  const [collapsedAlerts, setCollapsedAlerts] = useState<Partial<Record<UsageProvider, boolean>>>({});
  const trayIdPrefix = useId();
  const theme = useAppStore((state) => state.theme);
  const reducedMotion = usePrefersReducedMotion();

  const shouldFetchConnections = externalConnections === undefined;
  useEffect(() => {
    if (!shouldFetchConnections) return;
    let cancelled = false;
    if (!window.ade?.ai?.getStatus) return;
    window.ade.ai
      .getStatus()
      .then((status) => {
        if (!cancelled) setFetchedConnections(status.providerConnections ?? null);
      })
      .catch(() => {
        if (!cancelled) setFetchedConnections(null);
      });
    return () => {
      cancelled = true;
    };
  }, [bindingRevision, shouldFetchConnections]);

  const providerConnections = externalConnections !== undefined ? externalConnections : fetchedConnections;

  // Reset per-machine dismissals and alert collapses when switching machines/projects.
  useEffect(() => {
    setDismissedStatuses({});
    setCollapsedAlerts({});
  }, [bindingRevision]);

  const visibleProviders = useMemo<UsageProvider[]>(() => quotaPopoverProviders({
    connections: providerConnections,
    windows: snapshot?.windows,
    statuses: snapshot?.providerStatus,
  }), [providerConnections, snapshot?.windows, snapshot?.providerStatus]);

  const elsewhereProviders = useMemo(
    () => (Object.keys(USAGE_READ_ELSEWHERE) as UsageProvider[])
      .filter((provider) => !visibleProviders.includes(provider)
        && providerConnection(providerConnections, provider)?.authAvailable === true),
    [providerConnections, visibleProviders],
  );

  const windowsByProvider = useMemo(() => {
    const grouped: Partial<Record<UsageProvider, UsageWindow[]>> = {};
    for (const provider of visibleProviders) {
      grouped[provider] = snapshot?.windows.filter((window) => window.provider === provider) ?? [];
    }
    return grouped;
  }, [snapshot?.windows, visibleProviders]);

  const extraUsage = useMemo(
    () => (snapshot?.extraUsage ?? []).filter((extra) => extra.provider !== "cursor"),
    [snapshot?.extraUsage],
  );

  const accounts = useMemo(() => poolAccounts(snapshot?.accounts), [snapshot?.accounts]);

  const providerRows = useMemo(() => {
    const rows: UsageProvider[][] = [];
    for (let i = 0; i < visibleProviders.length; i += 2) {
      rows.push(visibleProviders.slice(i, i + 2));
    }
    return rows;
  }, [visibleProviders]);

  const hasActiveAlert = useCallback(
    (provider: UsageProvider): boolean => {
      if (provider === "codex" && snapshot?.spendControlReached === true) return true;
      const status = snapshot?.providerStatus?.[provider];
      return Boolean(status && status.state !== "ok" && !dismissedStatuses[provider]);
    },
    [snapshot?.providerStatus, snapshot?.spendControlReached, dismissedStatuses],
  );

  const dismissStatus = useCallback((provider: UsageProvider) => {
    setDismissedStatuses((prev) => ({ ...prev, [provider]: true }));
  }, []);

  const toggleProvider = useCallback(
    (provider: UsageProvider) => {
      const autoOpen = hasActiveAlert(provider) && !collapsedAlerts[provider];
      if (expandedProvider === provider || autoOpen) {
        if (expandedProvider === provider) setExpandedProvider(null);
        if (autoOpen) setCollapsedAlerts((prev) => ({ ...prev, [provider]: true }));
      } else {
        setExpandedProvider(provider);
      }
    },
    [collapsedAlerts, expandedProvider, hasActiveAlert],
  );

  if (bridgeMissing) {
    return (
      <div className={cn("rounded-lg px-3 py-6 text-center text-muted-fg", USAGE_TEXT.detail)}>
        Usage isn't available in this view.
      </div>
    );
  }

  const liveReadings = (window.ade?.usage as { liveReadings?: () => boolean } | undefined)?.liveReadings?.();
  if (liveReadings === false && !snapshot) {
    return (
      <section className="flex flex-col gap-3" data-usage-detail-host>
        <div className={cn(USAGE_CARD_CLASS, "px-3.5 py-3")} data-testid="usage-no-live-computer">
          <div className={cn(USAGE_TEXT.body, "font-semibold text-fg")}>Provider limits</div>
          <div className={cn(USAGE_TEXT.detail, "mt-1 max-w-[52ch] text-muted-fg")}>
            Claude, Codex and the other providers report their limits through one of your computers. They show here while one is on.
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-2.5" data-usage-detail-host>
      {visibleProviders.length === 0 && elsewhereProviders.length === 0 ? (
        <div className={cn(USAGE_CARD_CLASS, "flex flex-col items-center justify-center py-9 text-center")}>
          <Gauge size={30} weight="regular" className="mb-3 text-muted-fg" />
          <div className={cn(USAGE_TEXT.body, "font-semibold text-fg")}>No provider CLIs detected</div>
          <div className={cn(USAGE_TEXT.detail, "mt-1.5 max-w-[44ch] text-muted-fg")}>
            Sign in to Claude Code or Codex in Settings &gt; Providers to start tracking usage here.
          </div>
        </div>
      ) : (
        <div className="usage-bento-grid">
          {providerRows.flatMap((pair) => {
            const traysToShow = pair.filter(
              (provider) => expandedProvider === provider || (hasActiveAlert(provider) && !collapsedAlerts[provider]),
            );
            const soloWide = pair.length === 1;
            return [
              ...pair.map((provider) => {
                const status = snapshot?.providerStatus?.[provider] ?? null;
                const isExpanded = traysToShow.includes(provider);
                return (
                  <ProviderBentoTile
                    key={provider}
                    provider={provider}
                    trayId={`${trayIdPrefix}-${provider}`}
                    windows={windowsByProvider[provider] ?? []}
                    accounts={accounts}
                    connection={providerConnection(providerConnections, provider)}
                    status={status}
                    hasAlert={hasActiveAlert(provider)}
                    expanded={isExpanded}
                    wide={soloWide}
                    theme={theme}
                    nowMs={nowMs}
                    onToggle={() => toggleProvider(provider)}
                    onNavigate={onNavigate}
                  />
                );
              }),
              ...traysToShow.map((provider) => (
                <ProviderDetailTray
                  key={`${provider}:tray`}
                  id={`${trayIdPrefix}-${provider}`}
                  provider={provider}
                  windows={windowsByProvider[provider] ?? []}
                  accounts={accounts}
                  connection={providerConnection(providerConnections, provider)}
                  status={snapshot?.providerStatus?.[provider] ?? null}
                  dismissed={Boolean(dismissedStatuses[provider])}
                  messages={(snapshot?.providerMessages ?? []).filter((message) => message.provider === provider)}
                  spendControlReached={provider === "codex" && snapshot?.spendControlReached === true}
                  theme={theme}
                  nowMs={nowMs}
                  reducedMotion={reducedMotion}
                  onDismissStatus={() => dismissStatus(provider)}
                  onRefresh={refreshNow}
                  onNavigate={onNavigate}
                />
              )),
            ];
          })}
          {elsewhereProviders.map((provider) => (
            <ReadElsewhereRow key={provider} provider={provider} theme={theme} onNavigate={onNavigate} />
          ))}
        </div>
      )}

      {extraUsage.length > 0 ? (
        <div className="grid grid-cols-1 gap-2.5">
          {extraUsage.map((extra) => (
            <ExtraUsageCard
              key={extra.provider}
              extra={extra}
              theme={theme}
              reducedMotion={reducedMotion}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ProviderHeading({
  provider,
  label,
  usageUrl,
}: {
  provider: UsageProvider;
  label: string;
  usageUrl?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <ProviderMark provider={provider} size={16} />
      <span className={cn(USAGE_TEXT.body, "font-semibold tracking-[-0.01em] text-fg")}>{label}</span>
      {usageUrl ? (
        <button
          type="button"
          onClick={() => openExternalUrl(usageUrl)}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-fg hover:bg-muted hover:text-fg"
          aria-label={`Open ${label} usage in browser`}
          title={`Open ${label} usage in browser`}
        >
          <ArrowSquareOut size={12} weight="regular" />
        </button>
      ) : null}
    </div>
  );
}

// ── extra usage (monthly spend) ──────────────────────────────────

const ISO_4217 = /^[A-Za-z]{3}$/;

function ExtraUsageCard({
  extra,
  theme,
  reducedMotion,
}: {
  extra: ExtraUsage;
  theme: ThemeId;
  reducedMotion: boolean;
}) {
  if (!extra.isEnabled) return null;
  if (extra.provider === "cursor") return null;

  const providerLabel = humanizeProvider(extra.provider);
  const tone = providerColor(extra.provider, theme);
  const usedUsd = extra.usedCreditsUsd;
  const limitUsd = extra.monthlyLimitUsd;
  const percent = limitUsd > 0 ? Math.max(0, Math.min(100, (usedUsd / limitUsd) * 100)) : 0;
  const fillColor = usagePressureColor(percent, tone);
  const currency = ISO_4217.test(extra.currency) ? extra.currency.toUpperCase() : "USD";
  const formatUsd = (v: number) => formatCost(v, currency);

  return (
    <div className={cn(USAGE_CARD_CLASS, "px-3.5 py-3")}>
      <div className="flex items-center justify-between gap-3">
        <ProviderHeading
          provider={extra.provider}
          label={`${providerLabel} extra usage`}
          usageUrl={usageProviderAccountUrl(extra.provider)}
        />
        <span className={cn(USAGE_TEXT.detail, USAGE_NUMERIC_CLASS, "text-fg")}>
          {formatUsd(usedUsd)}
          {limitUsd > 0 ? <span className="text-muted-fg"> / {formatUsd(limitUsd)}</span> : null}
        </span>
      </div>

      {limitUsd > 0 ? (
        <div className={cn("mt-2 h-2 w-full", USAGE_BAR_TRACK_CLASS)}>
          <div
            className="h-full rounded-full"
            style={{
              width: `${percent}%`,
              background: fillColor,
              transition: reducedMotion ? undefined : "width 700ms cubic-bezier(0.22,1,0.36,1)",
            }}
          />
        </div>
      ) : (
        <div className={cn(USAGE_TEXT.micro, "mt-1.5 text-muted-fg")}>No monthly limit configured</div>
      )}
    </div>
  );
}
